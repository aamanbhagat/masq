//! Phones: Android cloud phones on the person's own Mobilerun account (mobilerun.ai), made, started, stopped and
//! deleted from Masq, and shown live in its window.
//!
//! Mobilerun keeps the phones; Masq keeps only the API key (Settings, like the browser keys) and asks Mobilerun for the
//! list each time. The key never leaves the core: the page's live view gets a stream token for one phone, which
//! Mobilerun lets it use once and for a minute.
use crate::core::Core;
use crate::proxies;
use anyhow::{anyhow, bail, Result};
use std::time::{Duration, Instant};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const API_BASE: &str = "https://api.mobilerun.ai/v1";

/// How often a start looks whether the phone is up, and how long it waits for that.
const WAKE_LOOK: Duration = Duration::from_secs(3);
const WAKE_WAIT: Duration = Duration::from_secs(240);
/// A phone still "stopped" this long after a start, never having shown it was waking, didn't start.
const WAKE_NOTICE: Duration = Duration::from_secs(60);
/// A new phone's auto-stop, when Mobilerun doesn't take it at once: tried again this often, this many times (while
/// the phone is still being made, Mobilerun may not know yet that it can be stopped).
const IDLE_LOOK: Duration = Duration::from_secs(15);
const IDLE_TRIES: usize = 16;

/// Where Mobilerun is: its API, or in a test a fake one (`TEST_BASE`), which a phone's flow runner is told too.
pub fn api_base() -> &'static str {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.get() {
        return base;
    }
    API_BASE
}

#[cfg(test)]
pub static TEST_BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
/// A stream token is good for one connection; the live view asks for a new one each time it connects.
const STREAM_TOKEN_SECONDS: u32 = 60;
/// Pages of phones read at most (100 a page), so a broken answer can't keep the list loading forever.
pub(crate) const MAX_PAGES: u32 = 50;

/// A phone as the app shows it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Phone {
    pub id: String,
    pub name: String,
    /// creating, assigned, ready, rebooting, migrating, resetting, maintenance, stopped, terminated or unknown.
    pub state: String,
    pub state_message: String,
    pub platform: String,
    pub device_type: String,
    pub stream_url: String,
    pub created_at: String,
    /// When Mobilerun deletes the phone by itself, if it will.
    pub terminates_at: Option<String>,
    /// Minutes without use after which Mobilerun stops the phone; None when nothing stops it.
    pub idle_timeout_minutes: Option<u32>,
    /// The last use the idle timer counts from (tracked only while the timer is on).
    pub last_activity_at: Option<String>,
    /// Why a stopped phone stopped, as Mobilerun says it ("IDLE_TIMEOUT").
    pub stop_reason: Option<String>,
    /// Whose auto-stop applies: "device" (this phone's own, which may be off), "workspace" (the account's) or
    /// "default" (Mobilerun's). None when no auto-stop can apply.
    pub idle_timeout_source: Option<String>,
    /// The auto-stop this phone would have without its own setting; None when that would be none.
    pub idle_timeout_default_minutes: Option<u32>,
    /// Masked label of the Mobilerun API key that owns this phone (e.g. "Key 1 · …m7q2").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_label: Option<String>,
}

/// A field Mobilerun sends as `null` (a stopped phone's stream, a proxy not set up yet) reads as its empty value,
/// like one it leaves out: one such field mustn't make the whole answer unreadable.
pub(crate) fn null_default<'de, D: serde::Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> std::result::Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

/// Mobilerun's DeviceInfo, as much of it as Masq reads. Everything has a default so a field they add, drop or
/// leave null doesn't break the list.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DeviceInfo {
    #[serde(deserialize_with = "null_default")]
    id: String,
    #[serde(deserialize_with = "null_default")]
    name: String,
    #[serde(deserialize_with = "null_default")]
    state: String,
    #[serde(deserialize_with = "null_default")]
    state_message: String,
    #[serde(deserialize_with = "null_default")]
    platform: String,
    #[serde(rename = "type", deserialize_with = "null_default")]
    device_type: String,
    #[serde(deserialize_with = "null_default")]
    stream_url: String,
    #[serde(deserialize_with = "null_default")]
    created_at: String,
    terminates_at: Option<String>,
    idle_timeout_minutes: Option<u32>,
    last_activity_at: Option<String>,
    stop_reason: Option<String>,
    idle_timeout_source: Option<String>,
    idle_timeout_default_minutes: Option<u32>,
}

impl From<DeviceInfo> for Phone {
    fn from(d: DeviceInfo) -> Self {
        Phone {
            id: d.id,
            name: d.name,
            state: d.state,
            state_message: d.state_message,
            platform: d.platform,
            device_type: d.device_type,
            stream_url: d.stream_url,
            created_at: d.created_at,
            terminates_at: d.terminates_at,
            idle_timeout_minutes: d.idle_timeout_minutes,
            last_activity_at: d.last_activity_at,
            stop_reason: d.stop_reason,
            idle_timeout_source: d.idle_timeout_source,
            idle_timeout_default_minutes: d.idle_timeout_default_minutes,
            key_label: None,
        }
    }
}

/// What the New Phone sheet asks for.
#[derive(Deserialize, Debug, Default)]
#[serde(default)]
pub struct NewPhone {
    pub name: String,
    /// "android" (a cloud Android phone) or "ios" (an iPhone, which Mobilerun can't stop: it runs until deleted).
    pub platform: String,
    /// Two letters: the phone goes online through a Mobilerun residential IP in that country. Empty: through
    /// Mobilerun's own data-centre connection, or the pool proxy.
    pub country: String,
    /// A SOCKS5 proxy from Masq's pool. Its exit decides the country, so it doesn't go with `country`.
    pub proxy_id: Option<String>,
    /// Its auto-stop, set once it is made (Mobilerun's create doesn't take one): minutes unused, 0 for off.
    /// None: Mobilerun's default, so nothing is sent.
    pub idle_timeout: Option<u32>,
    /// Optional 0-based index into `Settings.mobilerun_keys`. None picks automatically with failover.
    pub account_index: Option<usize>,
}

/// What the phone's page shows beside the screen: what apps on it see, and its proxy.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct PhoneDetails {
    pub brand: String,
    pub model: String,
    pub android: String,
    pub screen: String,
    pub carrier: String,
    pub sim_country: String,
    pub proxy_connected: bool,
    pub proxy_name: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Country {
    pub code: String,
    pub name: String,
}

/// One Mobilerun account, by its API key.
pub struct Client<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    pub key: &'a str,
}

impl Client<'_> {
    pub(crate) fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base.trim_end_matches('/'))
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<reqwest::Response> {
        self.answer(req).await?.map_err(|(status, body)| failure(status, &body))
    }

    /// The answer when it is a success; otherwise its status and body. Err: Mobilerun couldn't be reached.
    pub(crate) async fn answer(&self, req: reqwest::RequestBuilder) -> Result<std::result::Result<reqwest::Response, (u16, String)>> {
        let res = req.bearer_auth(self.key).send().await.map_err(|e| anyhow!("Couldn't reach Mobilerun: {}", reach_error(e)))?;
        if res.status().is_success() {
            return Ok(Ok(res));
        }
        let status = res.status().as_u16();
        Ok(Err((status, res.text().await.unwrap_or_default())))
    }

    pub(crate) async fn json<T: serde::de::DeserializeOwned>(&self, req: reqwest::RequestBuilder) -> Result<T> {
        let res = self.send(req).await?;
        res.json::<T>().await.map_err(|e| anyhow!("Mobilerun's answer couldn't be read: {e}"))
    }

    /// Every phone on the account that isn't deleted, newest first.
    pub async fn list(&self) -> Result<Vec<Phone>> {
        #[derive(Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct Page {
            items: Vec<DeviceInfo>,
            pagination: Meta,
        }
        #[derive(Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct Meta {
            has_next: bool,
        }
        let mut out = Vec::new();
        for page in 1..=MAX_PAGES {
            let req = self.http.get(self.url("/devices")).query(&[("page", page.to_string()), ("pageSize", "100".into())]);
            let p: Page = self.json(req).await?;
            out.extend(p.items.into_iter().map(Phone::from).filter(|p| p.state != "terminated"));
            if !p.pagination.has_next {
                break;
            }
        }
        Ok(out)
    }

    /// Asks for a new Android cloud phone. It comes back at once, still being made ("creating").
    /// No `country` query: Mobilerun hosts its cloud Android phones in Europe whatever it says, and the IP (which
    /// is what sites and apps go by) comes from the proxy in the spec.
    pub async fn create(&self, spec: &Value, device_type: &str, once: &str) -> Result<Phone> {
        let req = self.http.post(self.url("/devices")).query(&[("deviceType", device_type)]).header("Idempotency-Key", once).json(spec);
        Ok(self.json::<DeviceInfo>(req).await?.into())
    }

    /// One phone, as Mobilerun has it now.
    pub async fn get(&self, id: &str) -> Result<Phone> {
        Ok(self.json::<DeviceInfo>(self.http.get(self.url(&format!("/devices/{}", path_id(id)?)))).await?.into())
    }

    pub async fn stop(&self, id: &str) -> Result<()> {
        self.send(self.http.post(self.url(&format!("/devices/{}/stop", path_id(id)?)))).await.map(drop)
    }

    pub async fn resume(&self, id: &str) -> Result<()> {
        self.send(self.http.post(self.url(&format!("/devices/{}/resume", path_id(id)?)))).await.map(drop)
    }

    /// Uses the phone once, by reading its screen. Mobilerun's auto-stop counts only use (a tool call, the live
    /// screen), not reading the phone's state, so this is what tells it the phone is wanted now.
    pub async fn touch(&self, id: &str) -> Result<()> {
        self.send(self.http.get(self.url(&format!("/devices/{}/ui-state", path_id(id)?)))).await.map(drop)
    }

    /// What the phone shows now, as Mobilerun reads it: its accessibility tree (`a11y_tree`), the app in front
    /// (`phone_state`) and the screen's size (`device_context`). The phone recorder uses it to name what was tapped.
    pub async fn screen(&self, id: &str) -> Result<Value> {
        self.json(self.http.get(self.url(&format!("/devices/{}/ui-state", path_id(id)?)))).await
    }

    /// Starts a stopped phone and comes back once it is up and has been used once. Without that use a phone
    /// started from the list (where nothing connects to it) still had its last use from before it stopped, and
    /// Mobilerun's auto-stop stopped it again at once; from its page the live screen connected and kept it on.
    pub async fn wake(&self, id: &str, look: Duration, patience: Duration) -> Result<()> {
        self.resume(id).await?;
        let started = Instant::now();
        let mut woke = false;
        loop {
            tokio::time::sleep(look).await;
            match self.get(id).await?.state.as_str() {
                "ready" => {
                    // Best effort: the phone is on either way, and the next use resets the timer too.
                    let _ = self.touch(id).await;
                    return Ok(());
                }
                // Mobilerun reports "assigned" while it wakes; "stopped" can show for a moment before that.
                "assigned" | "creating" | "rebooting" | "migrating" | "resetting" => woke = true,
                "stopped" if woke => bail!("Mobilerun stopped the phone again while it was starting. Try once more."),
                "stopped" if started.elapsed() > WAKE_NOTICE => bail!("Mobilerun didn't start the phone. Try once more."),
                "stopped" => {}
                "maintenance" => bail!("Mobilerun has put the phone in maintenance. Only their team can release it."),
                "terminated" => bail!("Mobilerun doesn't have that phone any more. It may have been deleted."),
                _ => return Ok(()),
            }
            if started.elapsed() > patience {
                return Ok(()); // still on its way: the list goes on showing how it is doing
            }
        }
    }

    /// Sets how long the phone may sit unused before Mobilerun stops it: 5 to 240 minutes, 0 for never, None to
    /// go back to the account's (or Mobilerun's) default. Answers the phone as it is then.
    pub async fn set_idle_timeout(&self, id: &str, minutes: Option<u32>) -> Result<Phone> {
        check_idle(minutes)?;
        let req = self.http.put(self.url(&format!("/devices/{}/idle-timeout", path_id(id)?))).json(&json!({ "minutes": minutes }));
        match self.answer(req).await? {
            Ok(res) => Ok(res.json::<DeviceInfo>().await.map_err(|e| anyhow!("Mobilerun's answer couldn't be read: {e}"))?.into()),
            // Mobilerun takes a number of minutes only for a phone it can stop: not an iPhone.
            Err((409, _)) if minutes.is_some_and(|m| m > 0) => bail!("Mobilerun can't stop this phone, so it can't stop it after a time unused either."),
            Err((status, body)) => Err(failure(status, &body)),
        }
    }

    /// Puts a running phone on a proxy (Mobilerun's proxy settings, as `network_of` makes them), in place of the one
    /// it goes online through now.
    pub async fn set_proxy(&self, id: &str, network: &Value) -> Result<()> {
        self.send(self.http.post(self.url(&format!("/devices/{}/proxy", path_id(id)?))).json(network)).await.map(drop)
    }

    /// Ends the phone for good: Mobilerun erases it.
    pub async fn delete(&self, id: &str) -> Result<()> {
        self.send(self.http.delete(self.url(&format!("/devices/{}", path_id(id)?)))).await.map(drop)
    }

    /// A token that lets the live view connect to this one phone, once.
    pub async fn stream_token(&self, id: &str) -> Result<String> {
        #[derive(Deserialize)]
        struct Key {
            key: String,
        }
        let req = self.http.post(self.url("/identity/stream-keys")).json(&json!({ "deviceId": id, "ttlSeconds": STREAM_TOKEN_SECONDS }));
        Ok(self.json::<Key>(req).await?.key)
    }

    pub async fn details(&self, id: &str) -> Result<PhoneDetails> {
        let id = path_id(id)?;
        // A phone without a fingerprint to read (an iPhone) says so: what apps see is then left blank.
        let print: Value = match self.answer(self.http.get(self.url(&format!("/devices/{id}/fingerprint")))).await? {
            Ok(res) => res.json().await.map_err(|e| anyhow!("Mobilerun's answer couldn't be read: {e}"))?,
            Err((400, body)) if body.contains("DEVICE_TOOL_UNSUPPORTED") => Value::Null,
            Err((status, body)) => return Err(failure(status, &body)),
        };
        let proxy: Value = self.json(self.http.get(self.url(&format!("/devices/{id}/proxy")))).await?;
        let s = |v: &Value| v.as_str().unwrap_or("").trim().to_string();
        let (w, h) = (print["display"]["width"].as_i64().unwrap_or(0), print["display"]["height"].as_i64().unwrap_or(0));
        Ok(PhoneDetails {
            brand: s(&print["model"]["brand"]),
            model: s(&print["model"]["model"]),
            android: s(&print["model"]["aospVersion"]),
            screen: if w > 0 && h > 0 { format!("{w} × {h}") } else { String::new() },
            carrier: s(&print["carrier"]["GsmSimOperatorAlpha"]),
            sim_country: s(&print["carrier"]["GsmSimOperatorIsoCountry"]).to_lowercase(),
            proxy_connected: proxy["connected"].as_bool().unwrap_or(false),
            proxy_name: s(&proxy["name"]),
        })
    }

    /// Countries Mobilerun has residential IPs in.
    pub async fn countries(&self) -> Result<Vec<Country>> {
        #[derive(Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct Page {
            items: Vec<Item>,
            pagination: Meta,
        }
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Item {
            code: String,
            name: String,
        }
        #[derive(Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct Meta {
            has_next: bool,
        }
        let mut out: Vec<Country> = Vec::new();
        for page in 1..=MAX_PAGES {
            let req = self.http.get(self.url("/connect/countries")).query(&[("page", page.to_string()), ("pageSize", "100".into())]);
            let p: Page = self.json(req).await?;
            for c in p.items {
                let code = c.code.to_lowercase();
                if code.len() == 2 && !out.iter().any(|o| o.code == code) {
                    out.push(Country { code, name: c.name });
                }
            }
            if !p.pagination.has_next {
                break;
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }
}

/// The auto-stop Mobilerun takes: 0 (off) or 5 to 240 minutes; None is its default.
pub(crate) fn check_idle(minutes: Option<u32>) -> Result<()> {
    match minutes {
        Some(m) if m != 0 && !(5..=240).contains(&m) => bail!("Mobilerun stops a phone after 5 to 240 minutes unused, or never (Off)."),
        _ => Ok(()),
    }
}

/// A phone's id as it goes into an address: only what Mobilerun's ids are made of, so it can't reach another path.
pub(crate) fn path_id(id: &str) -> Result<&str> {
    if id.is_empty() || id.len() > 100 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("That isn't a phone Masq knows");
    }
    Ok(id)
}

/// Why a request didn't go through, without the address's query or anything else that isn't needed.
fn reach_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "it didn't answer in time".into()
    } else if e.is_connect() {
        "no connection (check this computer's internet)".into()
    } else {
        e.without_url().to_string()
    }
}

/// Mobilerun's refusal, in words a person can act on. Its own text is kept where it says what is wrong; the key is
/// never part of it (it is only ever sent in a header).
pub(crate) fn failure(status: u16, body: &str) -> anyhow::Error {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let code = v["code"].as_str().unwrap_or("");
    let said: String = [&v["detail"], &v["message"], &v["title"]]
        .iter()
        .filter_map(|x| x.as_str())
        .map(str::trim)
        .find(|x| !x.is_empty())
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    let with = |base: &str| if said.is_empty() { base.to_string() } else { format!("{base} ({said})") };
    anyhow!(match status {
        401 => "Mobilerun didn't accept the API key. Check it in Settings → Licenses.".to_string(),
        403 => with("Your Mobilerun API key isn't allowed to do this. Make a key with access to devices and stream keys"),
        402 if code == "MINUTE_BALANCE_EXHAUSTED" || said.contains("MINUTE_BALANCE_EXHAUSTED") =>
            "Your Mobilerun account has no phone minutes left. Add credits or change plan at cloud.mobilerun.ai.".to_string(),
        402 if code == "SUBSCRIPTION_REQUIRED" || said.contains("SUBSCRIPTION_REQUIRED") =>
            "This needs a Mobilerun subscription. Choose a plan at cloud.mobilerun.ai.".to_string(),
        402 => with("Mobilerun wants payment or a bigger plan for this. Check your account at cloud.mobilerun.ai"),
        404 => "Mobilerun doesn't have that phone any more. It may have been deleted.".to_string(),
        422 if code == "DEVICE_TYPE_UNAVAILABLE" || said.contains("DEVICE_TYPE_UNAVAILABLE") =>
            "Mobilerun doesn't offer this kind of phone on your account. Check what your plan includes at cloud.mobilerun.ai.".to_string(),
        400 if code == "DEVICE_TOOL_UNSUPPORTED" || said.contains("DEVICE_TOOL_UNSUPPORTED") =>
            "Mobilerun can't do that on this phone.".to_string(),
        409 if code == "DEVICE_PARKING" || said.contains("DEVICE_PARKING") =>
            "The phone is still stopping. Start it again once it shows Stopped.".to_string(),
        409 if code == "DEVICE_IN_MAINTENANCE" || said.contains("DEVICE_IN_MAINTENANCE") =>
            "Mobilerun has put the phone in maintenance. Only their team can release it.".to_string(),
        429 => "Mobilerun is getting too many requests. Try again in a moment.".to_string(),
        _ if said.is_empty() => format!("Mobilerun answered with error {status}."),
        _ => format!("Mobilerun: {said}"),
    })
}

/// A pool proxy as Mobilerun takes it: SOCKS5 with a login, at creation.
pub(crate) fn socks5_of_pub(address: &str) -> Result<Value> {
    socks5_of(address)
}

fn socks5_of(address: &str) -> Result<Value> {
    let label = label(address);
    let (scheme, rest) = address.split_once("://").unwrap_or(("http", address));
    if !scheme.eq_ignore_ascii_case("socks5") && !scheme.eq_ignore_ascii_case("socks5h") {
        bail!("Mobilerun phones only take SOCKS5 proxies, and {label} is {}. Choose a socks5:// proxy.", scheme.to_ascii_uppercase());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let Some((login, host_port)) = authority.rsplit_once('@') else {
        bail!("{label} has no user name and password, and Mobilerun needs them for a phone's proxy.");
    };
    let (user, password) = login.split_once(':').unwrap_or((login, ""));
    let (host, port) = match host_port.strip_prefix('[') {
        Some(v6) => {
            let (h, after) = v6.split_once(']').ok_or_else(|| anyhow!("{label} isn't a complete address"))?;
            (h, after.strip_prefix(':').unwrap_or("1080"))
        }
        None => host_port.rsplit_once(':').unwrap_or((host_port, "1080")),
    };
    let port: u16 = port.parse().ok().filter(|p| *p > 0).ok_or_else(|| anyhow!("{label} has no usable port"))?;
    Ok(json!({ "host": host, "port": port, "user": decode(user), "password": decode(password) }))
}

/// A proxy by its host and port only: never its login.
pub(crate) fn label(address: &str) -> String {
    let rest = address.split_once("://").map_or(address, |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    authority.rsplit_once('@').map_or(authority, |(_, hp)| hp).to_string()
}

/// `%40` and the like back into the characters they stand for.
fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Mobilerun's DeviceSpec for a new phone. No `androidVersion`: Mobilerun doesn't say which it takes, and a phone
/// asked for Android 14 came with 15 and no word about it.
fn spec_of(new: &NewPhone, proxy: Option<(Value, String)>) -> Value {
    let mut spec = json!({});
    if !new.name.trim().is_empty() {
        spec["name"] = json!(new.name.trim());
    }
    // smartIp: the phone's GPS, time zone, language and (without an eSIM) carrier follow where the proxy comes out,
    // as a profile's do. Without a proxy the phone keeps Mobilerun's defaults: New York time on a European IP.
    if let Some(network) = network_of(&new.country, proxy) {
        spec["proxy"] = network;
    }
    spec
}

/// Where a phone goes online, as Mobilerun's proxy settings: a pool proxy (SOCKS5 with its login), or else a Mobilerun
/// residential IP in `country`. None: neither, so Mobilerun's own connection.
fn network_of(country: &str, proxy: Option<(Value, String)>) -> Option<Value> {
    match proxy {
        Some((socks5, name)) => Some(json!({ "socks5": socks5, "name": name, "smartIp": true })),
        None if !country.is_empty() => Some(json!({ "connect": { "country": country }, "smartIp": true })),
        None => None,
    }
}

pub(crate) fn check_key(key: &str) -> Result<String> {
    let key = key.trim();
    if !key.is_empty() && !key.starts_with("dr_sk_") {
        bail!("A Mobilerun API key starts with dr_sk_. Make one under API Keys at cloud.mobilerun.ai.");
    }
    Ok(key.to_string())
}

#[derive(Default)]
pub(crate) struct MobilerunOwners {
    pub phones: std::collections::HashMap<String, String>,
    pub proxies: std::collections::HashMap<String, String>,
}

/// Masked human-readable label for a Mobilerun API key (never reveals the full secret).
pub(crate) fn key_label(index: usize, key: &str) -> String {
    let tail: String = key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    if tail.is_empty() {
        format!("Key {}", index + 1)
    } else {
        format!("Key {} · …{tail}", index + 1)
    }
}

/// Whether an error means *this* Mobilerun account is out of credits/quota, unauthorized, or rate-limited,
/// so an auto-routed create call can safely try the next configured key.
pub(crate) fn is_account_exhausted(err: &anyhow::Error) -> bool {
    let s = format!("{err:#}").to_ascii_lowercase();
    [
        "didn't accept the api key",
        "isn't allowed",
        "no phone minutes left",
        "subscription",
        "wants payment",
        "doesn't offer this kind of phone",
        "too many requests",
        "quota",
        "balance",
        "credit",
        "insufficient",
        "allowance",
        "limit reached",
        "limit exceeded",
        "expired",
    ]
    .iter()
    .any(|needle| s.contains(needle))
}

/// Whether an error on an existing device/proxy ID means another configured key may own it.
pub(crate) fn is_wrong_account(err: &anyhow::Error) -> bool {
    let s = format!("{err:#}").to_ascii_lowercase();
    s.contains("didn't accept the api key")
        || s.contains("isn't allowed")
        || s.contains("doesn't have that phone")
        || s.contains("doesn't have that proxy")
        || s.contains("not found")
        || s.contains("404")
}

impl Core {
    /// All configured Mobilerun API keys, in order (migrated from legacy `mobilerun_key` when loaded).
    pub(crate) fn mobilerun_keys(&self) -> Result<Vec<String>> {
        let s = self.settings()?;
        let mut keys: Vec<String> = s.mobilerun_keys.into_iter().map(|k| k.trim().to_string()).filter(|k| !k.is_empty()).collect();
        if keys.is_empty() && !s.mobilerun_key.trim().is_empty() {
            keys.push(s.mobilerun_key.trim().to_string());
        }
        if keys.is_empty() {
            bail!("Add a Mobilerun API key in Settings → Licenses to use phones.");
        }
        Ok(keys)
    }

    /// Selected key (when `account_index` is Some), or all keys in order (when None).
    pub(crate) fn mobilerun_key_candidates(&self, account_index: Option<usize>) -> Result<Vec<(usize, String)>> {
        let keys = self.mobilerun_keys()?;
        match account_index {
            Some(i) => match keys.get(i) {
                Some(k) => Ok(vec![(i, k.clone())]),
                None => bail!("Mobilerun key #{} doesn't exist. Choose an account from the list.", i + 1),
            },
            None => Ok(keys.into_iter().enumerate().collect()),
        }
    }

    pub(crate) fn remember_phone_key(&self, phone_id: &str, key: &str) {
        self.mobilerun_owners.lock().unwrap().phones.insert(phone_id.to_string(), key.to_string());
    }

    pub(crate) fn remember_proxy_key(&self, proxy_id: &str, key: &str) {
        self.mobilerun_owners.lock().unwrap().proxies.insert(proxy_id.to_string(), key.to_string());
    }

    /// Keys ordered with the cached owner of `phone_id` first, followed by the rest.
    pub(crate) fn ordered_phone_keys(&self, phone_id: &str) -> Result<Vec<(usize, String)>> {
        let keys = self.mobilerun_keys()?;
        let cached = self.mobilerun_owners.lock().unwrap().phones.get(phone_id).cloned();
        let mut out: Vec<(usize, String)> = keys.into_iter().enumerate().collect();
        if let Some(c) = cached {
            out.sort_by_key(|(_, k)| if *k == c { 0 } else { 1 });
        }
        Ok(out)
    }

    /// Keys ordered with the cached owner of `proxy_id` first, followed by the rest.
    pub(crate) fn ordered_proxy_keys(&self, proxy_id: &str) -> Result<Vec<(usize, String)>> {
        let keys = self.mobilerun_keys()?;
        let cached = self.mobilerun_owners.lock().unwrap().proxies.get(proxy_id).cloned();
        let mut out: Vec<(usize, String)> = keys.into_iter().enumerate().collect();
        if let Some(c) = cached {
            out.sort_by_key(|(_, k)| if *k == c { 0 } else { 1 });
        }
        Ok(out)
    }

    /// Resolves the API key that owns `phone_id` (using cache when valid, otherwise probing all keys).
    pub(crate) async fn mobilerun_key_for_phone(&self, phone_id: &str) -> Result<String> {
        let candidates = self.ordered_phone_keys(phone_id)?;
        if candidates.len() == 1 {
            return Ok(candidates[0].1.clone());
        }
        if let Some(cached) = self.mobilerun_owners.lock().unwrap().phones.get(phone_id).cloned() {
            if candidates.iter().any(|(_, k)| k == &cached) {
                return Ok(cached);
            }
        }
        let mut last_err = None;
        for (_, key) in candidates {
            match (Client { http: &self.http, base: api_base(), key: &key }).get(phone_id).await {
                Ok(_) => {
                    self.remember_phone_key(phone_id, &key);
                    return Ok(key);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone on any configured API key.")))
    }

    pub async fn phones(&self) -> Result<Vec<Phone>> {
        let keys = self.mobilerun_keys()?;
        let futs = keys.iter().enumerate().map(|(idx, key)| {
            let http = self.http.clone();
            let key = key.clone();
            async move {
                let res = Client { http: &http, base: api_base(), key: &key }.list().await;
                (idx, key, res)
            }
        });
        let results = futures_util::future::join_all(futs).await;
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut first_err: Option<anyhow::Error> = None;
        let mut ok_count = 0usize;
        for (idx, key, res) in results {
            match res {
                Ok(list) => {
                    ok_count += 1;
                    let label = key_label(idx, &key);
                    for mut phone in list {
                        if seen.insert(phone.id.clone()) {
                            self.remember_phone_key(&phone.id, &key);
                            phone.key_label = Some(label.clone());
                            out.push(phone);
                        }
                    }
                }
                Err(e) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
            }
        }
        if ok_count == 0 {
            return Err(first_err.unwrap_or_else(|| anyhow!("Couldn't reach Mobilerun.")));
        }
        Ok(out)
    }

    /// A phone's country and pool proxy as asked for, checked: the country in lower case, and the pool proxy as
    /// Mobilerun takes it (SOCKS5 with its login) with its name.
    fn phone_network(&self, country: &str, proxy_id: Option<&str>) -> Result<(String, Option<(Value, String)>)> {
        let country = country.trim().to_lowercase();
        if !country.is_empty() && (country.len() != 2 || !country.chars().all(|c| c.is_ascii_lowercase())) {
            bail!("Choose a country from the list");
        }
        let proxy = match proxy_id.filter(|id| !id.is_empty()) {
            Some(_) if !country.is_empty() => bail!("Choose a country or a proxy, not both: the proxy decides the country"),
            Some(id) => {
                let p = self.with_db(|c| proxies::get(c, id))?;
                Some((socks5_of(&p.address)?, label(&p.address)))
            }
            None => None,
        };
        Ok((country, proxy))
    }

    pub async fn phone_create(&self, new: NewPhone) -> Result<Phone> {
        let candidates = self.mobilerun_key_candidates(new.account_index)?;
        let (country, proxy) = self.phone_network(&new.country, new.proxy_id.as_deref())?;
        let device_type = match new.platform.as_str() {
            "" | "android" => "android_cloud_phone",
            "ios" => "ios_phone",
            other => bail!("Masq doesn't know the phone kind “{other}”"),
        };
        check_idle(new.idle_timeout)?;
        if device_type == "ios_phone" && new.idle_timeout.is_some_and(|m| m > 0) {
            bail!("Mobilerun can't stop an iPhone, so it has no auto-stop.");
        }
        let idle = new.idle_timeout;
        let auto = new.account_index.is_none();
        let spec = spec_of(&NewPhone { country, ..new }, proxy);
        let once = uuid::Uuid::new_v4().to_string();
        let mut last_err: Option<anyhow::Error> = None;
        let (chosen_idx, key, mut phone) = {
            let mut found = None;
            for (idx, key) in candidates {
                let client = Client { http: &self.http, base: api_base(), key: &key };
                match client.create(&spec, device_type, &once).await {
                    Ok(p) => {
                        found = Some((idx, key, p));
                        break;
                    }
                    Err(e) if auto && is_account_exhausted(&e) => {
                        last_err = Some(e);
                    }
                    Err(e) => return Err(e),
                }
            }
            found.ok_or_else(|| last_err.unwrap_or_else(|| anyhow!("No Mobilerun API key could create this phone.")))?
        };
        self.remember_phone_key(&phone.id, &key);
        let label = key_label(chosen_idx, &key);
        phone.key_label = Some(label.clone());
        let client = Client { http: &self.http, base: api_base(), key: &key };
        let Some(minutes) = idle else { return Ok(phone) };
        // The phone is made (and paid for) by now, so a refused auto-stop doesn't undo it: it is tried again while
        // the phone comes up, and the person is told if it never takes.
        if let Ok(set) = client.set_idle_timeout(&phone.id, Some(minutes)).await {
            return Ok(Phone { state: phone.state, state_message: phone.state_message, key_label: Some(label), ..set });
        }
        let (http, id, name) = (self.http.clone(), phone.id.clone(), phone.name.clone());
        let notify = self.notify.clone();
        tokio::spawn(async move {
            let client = Client { http: &http, base: api_base(), key: &key };
            let mut said = String::new();
            for _ in 0..IDLE_TRIES {
                tokio::time::sleep(IDLE_LOOK).await;
                match client.set_idle_timeout(&id, Some(minutes)).await {
                    Ok(_) => {
                        notify("phones-changed", json!({ "id": id }));
                        return;
                    }
                    Err(e) => said = format!("{e:#}"),
                }
            }
            let name = if name.trim().is_empty() { "the new phone".to_string() } else { format!("“{}”", name.trim()) };
            notify("phone-notice", json!({ "text": format!("Masq couldn't set the auto-stop of {name}: {said} Set it on the phone's page."), "error": true }));
        });
        Ok(phone)
    }

    /// Sets a phone's auto-stop (see Client::set_idle_timeout); answers the phone as Mobilerun has it then.
    pub async fn phone_set_idle_timeout(&self, id: &str, minutes: Option<u32>) -> Result<Phone> {
        let mut last_err = None;
        for (idx, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).set_idle_timeout(id, minutes).await {
                Ok(mut p) => {
                    self.remember_phone_key(id, &key);
                    p.key_label = Some(key_label(idx, &key));
                    return Ok(p);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    pub async fn phone_get(&self, id: &str) -> Result<Phone> {
        let mut last_err = None;
        for (idx, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).get(id).await {
                Ok(mut p) => {
                    self.remember_phone_key(id, &key);
                    p.key_label = Some(key_label(idx, &key));
                    return Ok(p);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    /// Asks Mobilerun to start a stopped phone, and answers at once: for a run, which waits for the phone itself
    /// (and stops waiting when the run is stopped), and then uses it.
    pub(crate) async fn phone_resume(&self, id: &str) -> Result<()> {
        let mut last_err = None;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).resume(id).await {
                Ok(()) => {
                    self.remember_phone_key(id, &key);
                    return Ok(());
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    /// Starts a stopped phone; answers once it is up (or still on its way after WAKE_WAIT).
    pub async fn phone_start(&self, id: &str) -> Result<()> {
        let mut last_err = None;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).wake(id, WAKE_LOOK, WAKE_WAIT).await {
                Ok(()) => {
                    self.remember_phone_key(id, &key);
                    return Ok(());
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    pub async fn phone_stop(&self, id: &str) -> Result<()> {
        let mut last_err = None;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).stop(id).await {
                Ok(()) => {
                    self.remember_phone_key(id, &key);
                    return Ok(());
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    pub async fn phone_delete(&self, id: &str) -> Result<()> {
        let mut last_err = None;
        let mut deleted = false;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).delete(id).await {
                Ok(()) => {
                    self.mobilerun_owners.lock().unwrap().phones.remove(id);
                    deleted = true;
                    break;
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        if !deleted {
            return Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")));
        }
        // Its Gmail warm-up has nothing left to warm, and its schedules nothing to run on.
        self.phone_warmup_forget(id);
        if self.with_db(|c| crate::automation::forget_phone(c, id)).unwrap_or(false) {
            (self.notify)("schedules-changed", Value::Null);
        }
        // The pool proxy it went online through is free for another phone again.
        if self.with_db(|c| crate::proxies::unlink_phone(c, id)).unwrap_or(false) {
            (self.notify)("proxies-changed", Value::Null);
        }
        Ok(())
    }

    /// Puts a running phone that goes online through Mobilerun's own connection on a proxy: a Mobilerun residential
    /// IP in `country`, or a pool proxy. Its time zone and language then follow the new IP (smartIp), and a browser
    /// profile can share that IP (New Profile on This IP).
    pub async fn phone_set_network(&self, id: &str, country: &str, proxy_id: Option<&str>) -> Result<()> {
        let (country, proxy) = self.phone_network(country, proxy_id)?;
        let network = network_of(&country, proxy).ok_or_else(|| anyhow!("Choose a country or a proxy"))?;
        let key = self.mobilerun_key_for_phone(id).await?;
        let client = Client { http: &self.http, base: api_base(), key: &key };
        if client.get(id).await?.state != "ready" {
            bail!("Start the phone first: Mobilerun changes a phone's network only while it runs.");
        }
        client.set_proxy(id, &network).await?;
        // The pool proxy it goes online through now is marked as its own; the one it was marked with before is free
        // for another phone (a Mobilerun IP in a country is no pool proxy: then none is its own).
        let marked = match proxy_id.filter(|p| !p.is_empty()) {
            Some(pool_id) => self.with_db(|c| crate::proxies::link_phone(c, pool_id, id)).is_ok(),
            None => self.with_db(|c| crate::proxies::unlink_phone(c, id)).unwrap_or(false),
        };
        if marked {
            (self.notify)("proxies-changed", Value::Null);
        }
        Ok(())
    }

    /// The phone's screen as its accessibility tree, for the phone recorder.
    pub async fn phone_screen(&self, id: &str) -> Result<Value> {
        let mut last_err = None;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).screen(id).await {
                Ok(v) => {
                    self.remember_phone_key(id, &key);
                    return Ok(v);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    pub async fn phone_stream_token(&self, id: &str) -> Result<String> {
        let mut last_err = None;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).stream_token(id).await {
                Ok(t) => {
                    self.remember_phone_key(id, &key);
                    return Ok(t);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    pub async fn phone_details(&self, id: &str) -> Result<PhoneDetails> {
        let mut last_err = None;
        for (_, key) in self.ordered_phone_keys(id)? {
            match (Client { http: &self.http, base: api_base(), key: &key }).details(id).await {
                Ok(d) => {
                    self.remember_phone_key(id, &key);
                    return Ok(d);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that phone any more.")))
    }

    pub async fn phone_countries(&self) -> Result<Vec<Country>> {
        let mut last_err = None;
        for key in self.mobilerun_keys()? {
            match (Client { http: &self.http, base: api_base(), key: &key }).countries().await {
                Ok(c) => return Ok(c),
                Err(e) => last_err = Some(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Couldn't reach Mobilerun.")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::{Path, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::{delete, get, post, put};
    use axum::{Json, Router};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    const KEY: &str = "dr_sk_test_123";

    /// What the fake Mobilerun was asked: method, path with query, the Idempotency-Key and the body.
    type Seen = Arc<Mutex<Vec<(String, Option<String>, Value)>>>;

    fn authed(h: &HeaderMap) -> bool {
        h.get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {KEY}"))
    }

    fn device(id: &str, state: &str) -> Value {
        json!({ "id": id, "name": format!("Phone {id}"), "state": state, "stateMessage": "", "streamUrl": format!("wss://x/v1/devices/{id}/stream"),
                "type": "android_cloud_phone", "platform": "android", "createdAt": "2026-12-05T10:00:00Z", "updatedAt": "2026-12-05T10:00:00Z",
                "assignedAt": null, "terminatesAt": null, "taskCount": 0, "activeTaskId": "", "newFieldTheyAdded": 1 })
    }

    async fn fake() -> (String, Seen) {
        let seen: Seen = Arc::default();
        let app = Router::new()
            .route("/v1/devices", get(|h: HeaderMap, Query(q): Query<HashMap<String, String>>| async move {
                if !authed(&h) {
                    return (StatusCode::UNAUTHORIZED, Json(json!({ "title": "Unauthorized", "status": 401 })));
                }
                let page = q.get("page").map(String::as_str).unwrap_or("1");
                let mut a1 = device("a1", "ready");
                a1["idleTimeoutMinutes"] = json!(30);
                a1["lastActivityAt"] = json!("2026-12-05T10:05:00Z");
                a1["idleTimeoutSource"] = json!("default");
                let mut b2 = device("b2", "stopped");
                b2["stopReason"] = json!("IDLE_TIMEOUT");
                let items = if page == "1" { vec![a1, device("gone", "terminated")] } else { vec![b2] };
                (StatusCode::OK, Json(json!({ "items": items, "pagination": { "hasNext": page == "1", "page": 1, "pageSize": 100, "total": 3, "pages": 2, "hasPrev": false } })))
            }).post(|State(seen): State<Seen>, h: HeaderMap, Query(q): Query<HashMap<String, String>>, Json(body): Json<Value>| async move {
                let once = h.get("idempotency-key").and_then(|v| v.to_str().ok()).map(String::from);
                let mut query: Vec<_> = q.iter().map(|(k, v)| format!("{k}={v}")).collect();
                query.sort();
                let pay = body["proxy"]["connect"]["country"] == "zz";
                if body["name"] == "no-ios" {
                    return (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "title": "Unprocessable Entity", "status": 422, "detail": "DEVICE_TYPE_UNAVAILABLE: ios_phone is not available" })));
                }
                seen.lock().unwrap().push((format!("POST /devices?{}", query.join("&")), once, body));
                if pay {
                    return (StatusCode::PAYMENT_REQUIRED, Json(json!({ "type": "about:blank", "title": "Payment Required", "status": 402, "detail": "PAYMENT_REQUIRED: concurrency limit reached" })));
                }
                (StatusCode::OK, Json(device("new1", "creating")))
            }))
            .route("/v1/devices/{id}/stop", post(|Path(id): Path<String>| async move {
                if id == "used" { return StatusCode::PAYMENT_REQUIRED; }
                StatusCode::NO_CONTENT
            }))
            .route("/v1/devices/{id}/resume", post(|State(seen): State<Seen>| async move {
                seen.lock().unwrap().push(("POST resume".into(), None, Value::Null));
                StatusCode::NO_CONTENT
            }))
            .route("/v1/devices/{id}", delete(|Path(id): Path<String>| async move {
                if id == "missing" {
                    return (StatusCode::NOT_FOUND, Json(json!({ "code": "NOT_FOUND", "message": "device not found" })));
                }
                (StatusCode::NO_CONTENT, Json(Value::Null))
            }))
            .route("/v1/identity/stream-keys", post(|State(seen): State<Seen>, Json(body): Json<Value>| async move {
                seen.lock().unwrap().push(("POST stream-keys".into(), None, body));
                (StatusCode::CREATED, Json(json!({ "key": "dr_st_once", "keyId": "k1", "expiresAt": "2026-12-05T10:01:00Z" })))
            }))
            .route("/v1/devices/{id}/fingerprint", get(|Path(id): Path<String>| async move {
                if id == "ios1" {
                    return (StatusCode::BAD_REQUEST, Json(json!({ "title": "Bad Request", "status": 400, "detail": "DEVICE_TOOL_UNSUPPORTED: fingerprint" })));
                }
                (StatusCode::OK, Json(json!({ "model": { "brand": "samsung", "model": "SM-S918B", "aospVersion": "14" }, "display": { "width": 1080, "height": 2340, "densityDpi": 480 },
                             "carrier": { "GsmSimOperatorAlpha": "T-Mobile", "GsmSimOperatorIsoCountry": "US" }, "identifiers": {} })))
            }))
            .route("/v1/devices/{id}/proxy", get(|| async { Json(json!({ "connected": true, "protocol": "socks5", "name": "gate.example.net:1080" })) })
                .post(|State(seen): State<Seen>, Path(id): Path<String>, Json(body): Json<Value>| async move {
                    seen.lock().unwrap().push((format!("POST /devices/{id}/proxy"), None, body));
                    StatusCode::NO_CONTENT
                }))
            .route("/v1/devices/{id}/idle-timeout", put(|State(seen): State<Seen>, Path(id): Path<String>, Json(body): Json<Value>| async move {
                seen.lock().unwrap().push((format!("PUT /devices/{id}/idle-timeout"), None, body.clone()));
                let minutes = &body["minutes"];
                if id == "ios1" && minutes.as_u64().unwrap_or(0) > 0 {
                    return (StatusCode::CONFLICT, Json(json!({ "title": "Conflict", "status": 409, "detail": "custom idle timeout requires stop capability" })));
                }
                if minutes.as_u64().is_some_and(|m| (1..5).contains(&m) || m > 240) {
                    return (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "title": "Unprocessable Entity", "status": 422, "detail": "minutes out of range" })));
                }
                // As Mobilerun answers: the minutes only while a timer applies, and whose setting it is.
                let mut d = device(&id, "ready");
                match minutes.as_u64() {
                    Some(0) => { d["idleTimeoutSource"] = json!("device"); d["idleTimeoutDefaultMinutes"] = json!(30); }
                    Some(m) => { d["idleTimeoutMinutes"] = json!(m); d["idleTimeoutSource"] = json!("device"); d["idleTimeoutDefaultMinutes"] = json!(30); }
                    None => { d["idleTimeoutMinutes"] = json!(30); d["idleTimeoutSource"] = json!("default"); }
                }
                (StatusCode::OK, Json(d))
            }))
            .route("/v1/connect/countries", get(|Query(q): Query<HashMap<String, String>>| async move {
                let items = if q.get("page").map(String::as_str) == Some("2") {
                    json!([{ "code": "de", "name": "Germany", "proxyTypes": ["residential"] }])
                } else {
                    json!([{ "code": "us", "name": "United States", "proxyTypes": ["residential"] }, { "code": "DE", "name": "Germany", "proxyTypes": [] }])
                };
                Json(json!({ "items": items, "pagination": { "hasNext": q.get("page").map(String::as_str) != Some("2") } }))
            }))
            .with_state(seen.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (base, seen)
    }

    #[tokio::test]
    async fn a_running_phone_is_put_on_a_proxy_with_its_settings_following_the_new_ip() {
        let (base, seen) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let country = network_of("in", None).unwrap();
        client.set_proxy("a1", &country).await.unwrap();
        let pool = network_of("", Some((socks5_of("socks5://u:p@gate.example.net:1080").unwrap(), "gate.example.net:1080".into()))).unwrap();
        client.set_proxy("a1", &pool).await.unwrap();
        {
            let seen = seen.lock().unwrap();
            assert_eq!(seen[0], ("POST /devices/a1/proxy".into(), None, json!({ "connect": { "country": "in" }, "smartIp": true })));
            assert_eq!(seen[1].2, json!({ "socks5": { "host": "gate.example.net", "port": 1080, "user": "u", "password": "p" }, "name": "gate.example.net:1080", "smartIp": true }));
        }
        assert_eq!(network_of("", None), None, "neither: nothing to put it on");
        assert!(client.set_proxy("../x", &country).await.is_err(), "an id can't reach another path");
    }

    #[tokio::test]
    async fn the_list_reads_every_page_and_leaves_out_deleted_phones() {
        let (base, _) = fake().await;
        let http = reqwest::Client::new();
        let phones = Client { http: &http, base: &base, key: KEY }.list().await.unwrap();
        assert_eq!(phones.iter().map(|p| (p.id.as_str(), p.state.as_str())).collect::<Vec<_>>(), vec![("a1", "ready"), ("b2", "stopped")]);
        assert_eq!(phones[0].stream_url, "wss://x/v1/devices/a1/stream");
        // The idle timer: what the list shows as time left.
        assert_eq!((phones[0].idle_timeout_minutes, phones[0].last_activity_at.as_deref()), (Some(30), Some("2026-12-05T10:05:00Z")));
        assert_eq!((phones[1].idle_timeout_minutes, phones[1].stop_reason.as_deref()), (None, Some("IDLE_TIMEOUT")));
        let said = Client { http: &http, base: &base, key: "dr_sk_wrong" }.list().await.unwrap_err().to_string();
        assert!(said.contains("didn't accept the API key") && !said.contains("dr_sk_wrong"), "{said}");
    }

    #[tokio::test]
    async fn a_new_phone_goes_online_in_its_country_or_through_its_proxy_and_is_asked_for_once() {
        let (base, seen) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let proxy = (socks5_of("socks5://user%40x:p%3Ass@gate.example.net:1080").unwrap(), "gate.example.net:1080".to_string());
        let new = NewPhone { name: " Shop phone ".into(), proxy_id: Some("p1".into()), ..Default::default() };
        let phone = client.create(&spec_of(&new, Some(proxy)), "android_cloud_phone", "once-1").await.unwrap();
        assert_eq!((phone.id.as_str(), phone.state.as_str()), ("new1", "creating"));
        let (what, once, body) = seen.lock().unwrap()[0].clone();
        assert_eq!(what, "POST /devices?deviceType=android_cloud_phone", "no country query: it doesn't set the IP");
        assert_eq!(once.as_deref(), Some("once-1"), "a retried request can't make a second phone");
        assert_eq!(body, json!({ "name": "Shop phone",
            "proxy": { "socks5": { "host": "gate.example.net", "port": 1080, "user": "user@x", "password": "p:ss" }, "name": "gate.example.net:1080", "smartIp": true } }));
        // A country: a Mobilerun residential IP there, and the phone's time zone and language to match.
        let india = NewPhone { country: "in".into(), ..Default::default() };
        assert_eq!(spec_of(&india, None), json!({ "proxy": { "connect": { "country": "in" }, "smartIp": true } }));
        assert_eq!(spec_of(&NewPhone::default(), None), json!({}), "neither: Mobilerun's own connection");
        let zz = NewPhone { country: "zz".into(), ..Default::default() };
        let pay = client.create(&spec_of(&zz, None), "android_cloud_phone", "once-2").await.unwrap_err().to_string();
        assert!(pay.contains("payment") && pay.contains("concurrency limit reached"), "{pay}");
        // An iPhone is asked for by its device type; an account without them is told so plainly.
        client.create(&json!({}), "ios_phone", "once-3").await.unwrap();
        assert_eq!(seen.lock().unwrap()[2].0, "POST /devices?deviceType=ios_phone");
        let none = client.create(&json!({ "name": "no-ios" }), "ios_phone", "once-4").await.unwrap_err().to_string();
        assert!(none.contains("doesn't offer this kind of phone"), "{none}");
    }

    /// A Mobilerun whose phones go through the given states, one per read after a start, the last one staying.
    async fn waking(script: &[(&str, &[&str])]) -> (String, Seen) {
        type States = Arc<Mutex<HashMap<String, Vec<String>>>>;
        let states: States = Arc::new(Mutex::new(
            script.iter().map(|(id, s)| (id.to_string(), s.iter().map(|x| x.to_string()).collect())).collect(),
        ));
        let seen: Seen = Arc::default();
        let (s1, s2, s3) = (seen.clone(), seen.clone(), states.clone());
        let app = Router::new()
            .route("/v1/devices/{id}/resume", post(move |Path(id): Path<String>| async move {
                s1.lock().unwrap().push((format!("resume {id}"), None, Value::Null));
                StatusCode::NO_CONTENT
            }))
            .route("/v1/devices/{id}", get(move |Path(id): Path<String>| async move {
                let mut all = s3.lock().unwrap();
                let left = all.get_mut(&id).unwrap();
                let state = if left.len() > 1 { left.remove(0) } else { left[0].clone() };
                Json(device(&id, &state))
            }))
            .route("/v1/devices/{id}/ui-state", get(move |Path(id): Path<String>| async move {
                s2.lock().unwrap().push((format!("used {id}"), None, Value::Null));
                Json(json!({ "a11y_tree": [] }))
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (base, seen)
    }

    #[tokio::test]
    async fn a_started_phone_is_used_once_it_is_up_so_the_auto_stop_counts_from_then() {
        let (base, seen) = waking(&[
            ("up", &["stopped", "assigned", "assigned", "ready"]),
            ("again", &["assigned", "stopped"]),
            ("never", &["stopped"]),
        ]).await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let fast = Duration::from_millis(5);
        client.wake("up", fast, Duration::from_secs(5)).await.unwrap();
        let said: Vec<String> = seen.lock().unwrap().iter().map(|s| s.0.clone()).collect();
        assert_eq!(said, vec!["resume up", "used up"], "used only once it is up");
        let again = client.wake("again", fast, Duration::from_secs(5)).await.unwrap_err().to_string();
        assert!(again.contains("stopped the phone again"), "{again}");
        assert!(seen.lock().unwrap().iter().all(|s| s.0 != "used again"));
        // Still "stopped" and never waking: past the patience, the start answers and the list goes on showing it.
        client.wake("never", fast, Duration::from_millis(50)).await.unwrap();
    }

    #[tokio::test]
    async fn start_stop_delete_stream_details_and_countries() {
        let (base, seen) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        client.stop("a1").await.unwrap();
        client.resume("a1").await.unwrap();
        client.delete("a1").await.unwrap();
        assert!(client.delete("missing").await.unwrap_err().to_string().contains("doesn't have that phone"));
        assert!(client.stop("used").await.unwrap_err().to_string().contains("plan"));
        assert!(client.stop("../identity/stream-keys").await.unwrap_err().to_string().contains("isn't a phone"), "no other path");
        assert_eq!(client.stream_token("a1").await.unwrap(), "dr_st_once");
        assert_eq!(seen.lock().unwrap().last().unwrap().2, json!({ "deviceId": "a1", "ttlSeconds": 60 }));
        assert_eq!(client.details("a1").await.unwrap(), PhoneDetails {
            brand: "samsung".into(), model: "SM-S918B".into(), android: "14".into(), screen: "1080 × 2340".into(),
            carrier: "T-Mobile".into(), sim_country: "us".into(), proxy_connected: true, proxy_name: "gate.example.net:1080".into(),
        });
        // An iPhone has no fingerprint to read: its proxy still shows.
        assert_eq!(client.details("ios1").await.unwrap(), PhoneDetails {
            proxy_connected: true, proxy_name: "gate.example.net:1080".into(), ..Default::default()
        });
        assert_eq!(client.countries().await.unwrap(), vec![
            Country { code: "de".into(), name: "Germany".into() },
            Country { code: "us".into(), name: "United States".into() },
        ]);
    }

    #[tokio::test]
    async fn the_auto_stop_is_set_to_minutes_off_or_back_to_the_default() {
        let (base, seen) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let p = client.set_idle_timeout("a1", Some(45)).await.unwrap();
        assert_eq!((p.idle_timeout_minutes, p.idle_timeout_source.as_deref(), p.idle_timeout_default_minutes), (Some(45), Some("device"), Some(30)));
        let off = client.set_idle_timeout("a1", Some(0)).await.unwrap();
        assert_eq!((off.idle_timeout_minutes, off.idle_timeout_source.as_deref()), (None, Some("device")), "off: no minutes, the phone's own setting");
        let back = client.set_idle_timeout("a1", None).await.unwrap();
        assert_eq!((back.idle_timeout_minutes, back.idle_timeout_source.as_deref()), (Some(30), Some("default")));
        let bodies: Vec<Value> = seen.lock().unwrap().iter().map(|s| s.2.clone()).collect();
        assert_eq!(bodies, vec![json!({ "minutes": 45 }), json!({ "minutes": 0 }), json!({ "minutes": null })], "null is sent, not left out");
        // Mobilerun's own range is checked before anything is sent.
        for bad in [1, 4, 241] {
            assert!(client.set_idle_timeout("a1", Some(bad)).await.unwrap_err().to_string().contains("5 to 240"));
        }
        assert_eq!(seen.lock().unwrap().len(), 3);
        let ios = client.set_idle_timeout("ios1", Some(30)).await.unwrap_err().to_string();
        assert!(ios.contains("can't stop this phone"), "{ios}");
        assert!(client.set_idle_timeout("ios1", Some(0)).await.is_ok(), "off is always taken");
        assert!(client.set_idle_timeout("../x", Some(0)).await.is_err());
    }

    #[test]
    fn a_phone_with_empty_fields_still_reads() {
        // A stopped phone has no stream, and a new one no message yet: null, not left out.
        let v = json!({ "id": "d1", "name": null, "state": "stopped", "stateMessage": null, "streamUrl": null, "platform": "android", "type": null, "createdAt": null });
        let d: DeviceInfo = serde_json::from_value(v).unwrap();
        assert_eq!((d.id.as_str(), d.state.as_str(), d.stream_url.as_str(), d.name.as_str()), ("d1", "stopped", "", ""));
    }

    #[test]
    fn only_a_socks5_proxy_with_a_login_goes_to_a_phone() {
        assert!(socks5_of("http://u:p@h:8080").unwrap_err().to_string().contains("only take SOCKS5"));
        assert!(socks5_of("h:3128").unwrap_err().to_string().contains("only take SOCKS5"));
        assert!(socks5_of("socks5://h:1080").unwrap_err().to_string().contains("no user name"));
        assert_eq!(socks5_of("socks5h://u:p@[::1]:9050").unwrap(), json!({ "host": "::1", "port": 9050, "user": "u", "password": "p" }));
        assert_eq!(socks5_of("socks5://u:p@h").unwrap()["port"], 1080);
        assert_eq!(decode("a%2Fb%zz%4"), "a/b%zz%4");
        assert_eq!(label("socks5://user:secret@gate.example.net:1080"), "gate.example.net:1080");
    }

    #[test]
    fn refusals_say_what_to_do_and_never_carry_the_key() {
        assert!(failure(402, r#"{"code":"MINUTE_BALANCE_EXHAUSTED","message":"x"}"#).to_string().contains("no phone minutes left"));
        assert!(failure(403, r#"{"code":"api_key_scope_denied","message":"Scoped API key is not permitted here"}"#).to_string().contains("isn't allowed"));
        assert_eq!(failure(500, "").to_string(), "Mobilerun answered with error 500.");
        assert_eq!(failure(422, r#"{"title":"Unprocessable","detail":"androidVersion 9 is not available"}"#).to_string(), "Mobilerun: androidVersion 9 is not available");
        assert!(check_key("sk-other").is_err());
        assert_eq!(check_key("  dr_sk_abc ").unwrap(), "dr_sk_abc");
        assert_eq!(check_key("").unwrap(), "");
    }

    /// A flow run on two phones, end to end: the core, the Python runner in its phone mode and phone.py, against a
    /// fake Mobilerun. The stopped phone is started for the run and stopped again after it; the ready one is left
    /// as it was. Needs the runner's Python packages (httpx): `cargo test -- --ignored phone_flow_e2e`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn phone_flow_e2e() {
        use crate::automation::ItemStatus;
        use crate::paths::Paths;
        use crate::profiles::Settings;
        use crate::runs::RunRequest;

        type Phones = Arc<Mutex<HashMap<String, String>>>;
        let states: Phones = Arc::new(Mutex::new(HashMap::from([("p1".into(), "ready".into()), ("p2".into(), "stopped".into())])));
        let asked: Seen = Arc::default();
        let dev = |id: &str, states: &Phones| {
            let mut d = device(id, &states.lock().unwrap()[id]);
            d["name"] = json!(if id == "p1" { "Shop phone" } else { "Spare phone" });
            d
        };
        let screen = json!({ "a11y_tree": { "text": "", "boundsInScreen": { "left": 0, "top": 0, "right": 1080, "bottom": 2400 }, "children": [
            { "text": "Login", "boundsInScreen": { "left": 100, "top": 1000, "right": 500, "bottom": 1100 }, "children": [] }] },
            "device_context": { "screen_bounds": { "width": 1080, "height": 2400 } }, "phone_state": { "packageName": "com.example" } });
        let app = Router::new()
            .route("/v1/devices", get({ let st = states.clone(); move || async move {
                Json(json!({ "items": [dev("p1", &st), dev("p2", &st)], "pagination": { "hasNext": false } })) } }))
            .route("/v1/devices/{id}", get({ let st = states.clone(); move |Path(id): Path<String>| async move {
                // A phone deleted at Mobilerun: not found.
                if !st.lock().unwrap().contains_key(&id) {
                    return (StatusCode::NOT_FOUND, Json(json!({ "title": "Not Found", "status": 404, "detail": "device not found" })));
                }
                (StatusCode::OK, Json(dev(&id, &st))) } }).delete(|| async { StatusCode::NO_CONTENT }))
            .route("/v1/devices/{id}/{what}", post({ let (st, asked) = (states.clone(), asked.clone());
                move |Path((id, what)): Path<(String, String)>, body: Option<Json<Value>>| async move {
                    asked.lock().unwrap().push((format!("{what} {id}"), None, body.map(|b| b.0).unwrap_or(Value::Null)));
                    match what.as_str() {
                        "resume" => { st.lock().unwrap().insert(id, "ready".into()); }
                        "stop" => { st.lock().unwrap().insert(id, "stopped".into()); }
                        _ => {}
                    }
                    StatusCode::NO_CONTENT } }))
            .route("/v1/devices/{id}/ui-state", get(move || { let s = screen.clone(); async move { Json(s) } }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        TEST_BASE.set(base).unwrap();

        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        let core = crate::core::Core::open(paths, Arc::new(|_: &crate::runner::StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
                                           Arc::new(|_: &str, _: Value| {})).unwrap();
        core.save_settings(Settings { mobilerun_key: KEY.into(), ..core.settings().unwrap() }).await.unwrap();
        let step = |id: &str, kind: &str, p: Value| json!({ "id": id, "type": kind, "p": p });
        let flow = core.save_flow(json!({ "name": "Log in on the phone", "outputs": ["seen", "who"],
            "steps": [step("s1", "phone_tap", json!({ "text": "Login" })), step("s2", "phone_type", json!({ "text": "ana" })),
                      step("s3", "phone_read", json!({ "what": "text", "into": "seen" })), step("s4", "set", json!({ "name": "who", "value": "{{ profile.name }}" }))] })).unwrap();
        let run_id = core.run_start(RunRequest { flow_id: flow["id"].as_str().map(String::from), phone_ids: vec!["p1".into(), "p2".into()],
                                                 ..Default::default() }).await.unwrap();
        let run = loop {
            let run = core.run(&run_id).unwrap();
            if !run.active() { break run; }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        };
        for item in &run.items {
            assert_eq!(item.status, ItemStatus::Ok, "{} {:?} {:?}", item.profile_name, item.error, item.note);
            assert_eq!(item.outputs["seen"], "Login");
        }
        let names: Vec<_> = run.items.iter().map(|i| (i.profile_id.as_str(), i.outputs["who"].as_str().unwrap_or(""))).collect();
        assert_eq!(names, vec![("phone:p1", "Shop phone"), ("phone:p2", "Spare phone")]);
        let said: Vec<String> = asked.lock().unwrap().iter().map(|a| a.0.clone()).collect();
        assert_eq!(said.iter().filter(|a| a.starts_with("tap ")).count(), 2, "{said:?}");
        assert!(said.contains(&"resume p2".to_string()) && said.contains(&"stop p2".to_string()), "{said:?}");
        assert!(!said.iter().any(|a| a == "resume p1" || a == "stop p1"), "a phone that was running is left running: {said:?}");
        assert_eq!(states.lock().unwrap()["p2"], "stopped");

        // A schedule on a phone and on one deleted at Mobilerun since it was chosen: the schedule runs, the phone that
        // is there does the flow, the deleted one's part fails and says why.
        use crate::automation::{self, Rule, Schedule};
        let fid = flow["id"].as_str().unwrap().to_string();
        let sched = core.save_schedule(Schedule { id: String::new(), flow_id: fid.clone(), profile_ids: vec![], phone_ids: vec!["p2".into(), "gone".into()],
                                                  rule: Rule::Every { minutes: 30 }, enabled: true, concurrency: 2, last_run: None, next: None, note: None, ..Default::default() }).unwrap();
        let mut due = sched.clone();
        due.next = Some(chrono::Utc::now() - chrono::Duration::seconds(5));
        core.with_db(|c| automation::save_schedule(c, due)).unwrap();
        core.automation_tick().await;
        let started = core.runs(Some(&fid)).unwrap();
        assert_eq!(started[0]["trigger"], "schedule");
        let run_id = started[0]["id"].as_str().unwrap().to_string();
        let run = loop {
            let run = core.run(&run_id).unwrap();
            if !run.active() { break run; }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        };
        let by: HashMap<&str, &crate::automation::RunItem> = run.items.iter().map(|i| (i.profile_id.as_str(), i)).collect();
        assert_eq!(by["phone:p2"].status, ItemStatus::Ok, "{:?}", by["phone:p2"].error);
        let gone = by["phone:gone"];
        assert_eq!((gone.status, gone.profile_name.as_str()), (ItemStatus::Failed, "Phone gone"));
        assert!(gone.error.as_ref().map(|e| e.to_string()).unwrap_or_default().contains("doesn't have that phone"), "{:?}", gone.error);
        let after = core.schedules().unwrap().remove(0);
        assert!(after.note.is_none() && after.last_run.is_some(), "{after:?}");
        assert_eq!(states.lock().unwrap()["p2"], "stopped", "started for the scheduled run and stopped again");
        // Deleted from Masq: the schedule has nothing left to run on and turns off, and the pool proxy it went online
        // through is offered to other phones again.
        let pool = core.proxies_add(&["h1:1080".into()]).unwrap().added.remove(0);
        core.with_db(|c| crate::proxies::link_phone(c, &pool, "p2")).unwrap();
        core.phone_delete("p2").await.unwrap();
        assert_eq!(core.with_db(|c| crate::proxies::get(c, &pool)).unwrap().phone_id, "");
        let after = core.with_db(|c| automation::forget_phone(c, "gone")).and_then(|_| core.schedules()).unwrap().remove(0);
        assert!(!after.enabled && after.phone_ids.is_empty(), "{after:?}");

        // A Gmail warm-up session cut short (Masq ended in the middle of it) left p1 on: the next tick stops it,
        // whatever the warm-up's state.
        use crate::phone_warmup::{self as pw, PhoneWarmup};
        let left = PhoneWarmup { phone_id: "p1".into(), state: pw::State::Paused, woke: true, ..Default::default() };
        core.with_db(|c| pw::save(c, &left)).unwrap();
        core.phone_warmup_tick().await;
        assert!(asked.lock().unwrap().iter().any(|a| a.0 == "stop p1"));
        let w = core.with_db(|c| pw::get(c, "p1")).unwrap().unwrap();
        assert!(!w.woke && w.note.as_deref().unwrap_or("").contains("cut short"), "{w:?}");
        assert_eq!(states.lock().unwrap()["p1"], "stopped");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn multiple_mobilerun_keys_are_migrated_labeled_ordered_and_classified() {
        use crate::paths::Paths;
        use crate::profiles::Settings;
        use crate::runner::StatusInfo;
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(
            Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(|_: &str, _: Value| {}),
        )
        .unwrap();

        assert_eq!(key_label(0, "dr_sk_aaaa1111"), "Key 1 · …1111");
        assert_eq!(key_label(1, "dr_sk_bbbb2222"), "Key 2 · …2222");
        assert!(is_account_exhausted(&anyhow!("Your Mobilerun account has no phone minutes left.")));
        assert!(is_account_exhausted(&anyhow!("Mobilerun is getting too many requests. Try again in a moment.")));
        assert!(!is_account_exhausted(&anyhow!("Choose a country from the list")));
        assert!(is_wrong_account(&anyhow!("Mobilerun doesn't have that phone any more.")));

        // Saving legacy single key migrates cleanly into mobilerun_keys.
        core.save_settings(Settings { mobilerun_key: "dr_sk_first111".into(), ..core.settings().unwrap() }).await.unwrap();
        let s = core.settings().unwrap();
        assert_eq!(s.mobilerun_keys, vec!["dr_sk_first111"]);
        assert_eq!(s.mobilerun_key, "dr_sk_first111");

        // Saving multiple keys deduplicates and mirrors the first key to mobilerun_key.
        core.save_settings(Settings {
            mobilerun_keys: vec![" dr_sk_aaaa1111 ".into(), "dr_sk_bbbb2222".into(), "dr_sk_aaaa1111".into()],
            ..core.settings().unwrap()
        }).await.unwrap();
        let s = core.settings().unwrap();
        assert_eq!(s.mobilerun_keys, vec!["dr_sk_aaaa1111", "dr_sk_bbbb2222"]);
        assert_eq!(s.mobilerun_key, "dr_sk_aaaa1111");

        // Explicit account index vs auto candidates.
        assert_eq!(core.mobilerun_key_candidates(Some(1)).unwrap(), vec![(1, "dr_sk_bbbb2222".into())]);
        assert!(core.mobilerun_key_candidates(Some(2)).is_err());
        assert_eq!(core.mobilerun_key_candidates(None).unwrap().len(), 2);

        // Cached owner moves to front of ordered keys.
        core.remember_phone_key("dev-2", "dr_sk_bbbb2222");
        assert_eq!(core.ordered_phone_keys("dev-2").unwrap()[0].1, "dr_sk_bbbb2222");
        core.remember_proxy_key("px-2", "dr_sk_bbbb2222");
        assert_eq!(core.ordered_proxy_keys("px-2").unwrap()[0].1, "dr_sk_bbbb2222");

        // Rejects invalid key prefix in mobilerun_keys.
        let err = core.save_settings(Settings {
            mobilerun_keys: vec!["dr_sk_aaaa1111".into(), "bad_prefix_123".into()],
            ..core.settings().unwrap()
        }).await.unwrap_err();
        assert!(err.to_string().contains("dr_sk_"), "{err}");
    }
}
