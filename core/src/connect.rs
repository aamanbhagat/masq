//! Mobilerun Connect proxies: the residential (and dedicated) proxies on the person's own Mobilerun account, put into
//! Masq's proxy pool so profiles can use them. Measured 2026-12-11: they answer from any computer as SOCKS5 with a
//! login at connect.mobilerun.ai, not only from Mobilerun's phones.
//!
//! Mobilerun keeps the proxies; the pool keeps their address (with the password Mobilerun gives for one proxy at a
//! time) and which Mobilerun proxy each is. Taking one out of the pool doesn't cancel it at Mobilerun.
use crate::core::Core;
use crate::phones::{api_base, failure, is_account_exhausted, is_wrong_account, key_label, label, null_default, path_id, Client, MAX_PAGES};
use crate::proxies::{self, PoolProxy};
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

/// How often a new proxy is looked at while Mobilerun sets it up (or waits for its payment).
const READY_LOOK: Duration = Duration::from_secs(3);
/// The longest anyone waits for one: long enough to pay for a dedicated IP in the browser.
const MOST_WAIT: u64 = 30 * 60;
/// How long a phone's own new proxy may take to be set up before Masq gives up on making the profile.
const PHONE_WAIT: Duration = Duration::from_secs(3 * 60);

/// The kinds Masq asks Mobilerun for. "mobile" proxies are sold by contract, so they are only ever taken, not made.
pub const KINDS: &[&str] = &["residential", "dedicated_residential"];

/// A Mobilerun proxy as the app shows it: never with its password.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct ConnectProxy {
    pub id: String,
    pub name: String,
    pub country: String,
    /// residential, dedicated_residential or mobile.
    pub kind: String,
    /// checking, pending_payment, provisioning, active, cancelling, ended or error.
    pub status: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    /// The page that takes the payment, while the proxy waits for it.
    pub payment_url: Option<String>,
    /// The pool proxy it is, once it is in the pool.
    pub pool_id: Option<String>,
    /// Masked label of the Mobilerun API key that owns this proxy (e.g. "Key 1 · …m7q2").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_label: Option<String>,
}

/// Mobilerun's Proxy (and ProxyWithSecret), as much of it as Masq reads.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Info {
    #[serde(deserialize_with = "null_default")]
    id: String,
    #[serde(deserialize_with = "null_default")]
    name: String,
    #[serde(deserialize_with = "null_default")]
    country: String,
    #[serde(rename = "type", deserialize_with = "null_default")]
    kind: String,
    #[serde(deserialize_with = "null_default")]
    status: String,
    // Null until Mobilerun has set the proxy up (one waiting for its payment has no address yet).
    #[serde(deserialize_with = "null_default")]
    host: String,
    #[serde(deserialize_with = "null_default")]
    port: u16,
    #[serde(deserialize_with = "null_default")]
    username: String,
    password: Option<String>,
    payment_url: Option<String>,
}

/// Without the password, so it can't end up in a log.
impl std::fmt::Debug for Info {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Info").field("id", &self.id).field("status", &self.status).field("host", &self.host).finish_non_exhaustive()
    }
}

impl From<Info> for ConnectProxy {
    fn from(i: Info) -> Self {
        ConnectProxy {
            id: i.id,
            name: i.name,
            country: i.country,
            kind: i.kind,
            status: i.status,
            host: i.host,
            port: i.port,
            username: i.username,
            payment_url: i.payment_url.filter(|u| u.starts_with("https://")),
            pool_id: None,
            key_label: None,
        }
    }
}

/// Which proxy a Mobilerun phone goes online through, so a profile can go online through the same one and have the
/// phone's IP. A Connect proxy keeps one sticky session for everyone using its login: the phone and a profile on it
/// come out at the same IP, and if Mobilerun moves the proxy to a new session they move to the new IP together.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct PhoneLink {
    /// What Mobilerun calls the phone's proxy; empty when it has none (Mobilerun's own data-centre connection, an IP
    /// no profile can have).
    pub name: String,
    pub connected: bool,
    /// The Mobilerun Connect proxy it is, when Masq can tell.
    pub proxy: Option<ConnectProxy>,
    /// The pool proxy it is, when the phone was made through one of the pool's own proxies.
    pub pool_id: Option<String>,
    /// When Masq can't tell: the account's usable proxies, for the person to say which one the phone uses.
    pub choices: Vec<ConnectProxy>,
}

/// Works out which proxy phone `phone_id` uses from what Mobilerun calls it (`name`). In order: a pool proxy the
/// phone was made through (Masq names those by host and port), the one Connect proxy whose name or id it is, then
/// the one the person said before (the pool proxy marked as this phone's).
fn link_of(phone_id: &str, name: &str, connected: bool, all: Vec<ConnectProxy>, pool: &[PoolProxy]) -> PhoneLink {
    let name = name.trim();
    let mut link = PhoneLink { name: name.to_string(), connected, ..Default::default() };
    if name.is_empty() {
        return link;
    }
    if let Some(p) = pool.iter().find(|p| p.mobilerun_id.is_empty() && label(&p.address) == name) {
        link.pool_id = Some(p.id.clone());
        return link;
    }
    let mut all: Vec<ConnectProxy> = all.into_iter().filter(|p| usable(&p.status)).collect();
    for p in &mut all {
        p.pool_id = pool.iter().find(|x| x.mobilerun_id == p.id).map(|x| x.id.clone());
    }
    let named: Vec<&ConnectProxy> = all.iter().filter(|p| p.name.trim() == name || p.id == name || (p.id.len() >= 6 && name.contains(&p.id))).collect();
    let before = pool.iter().find(|p| p.phone_id == phone_id && !p.mobilerun_id.is_empty()).map(|p| p.mobilerun_id.as_str());
    link.proxy = match named.as_slice() {
        [one] => Some((*one).clone()),
        _ => all.iter().find(|p| Some(p.id.as_str()) == before).cloned(),
    };
    if link.proxy.is_none() {
        link.choices = all;
    }
    link
}

/// Still on its way: Mobilerun is setting it up, or waiting to be paid.
fn waiting(status: &str) -> bool {
    matches!(status, "checking" | "provisioning" | "pending_payment")
}

/// Usable: running, or running until the end of what was paid.
fn usable(status: &str) -> bool {
    matches!(status, "active" | "cancelling")
}

/// A proxy's id as it goes into an address: only what Mobilerun's ids are made of.
fn proxy_id(id: &str) -> Result<&str> {
    if id.is_empty() || id.len() > 100 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("That isn't a Mobilerun proxy Masq knows");
    }
    Ok(id)
}

/// Everything but letters, digits and -._~ written as %XX, so a login can't end the address early.
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// The proxy's address as a profile uses it. Mobilerun's gateway speaks SOCKS5 (HTTP on the same port doesn't answer).
fn address_of(i: &Info) -> Result<String> {
    let password = i.password.as_deref().filter(|p| !p.is_empty()).ok_or_else(|| anyhow!("Mobilerun didn't give this proxy's password"))?;
    if i.host.is_empty() || i.port == 0 || i.username.is_empty() {
        bail!("Mobilerun didn't give this proxy's address");
    }
    let host = if i.host.contains(':') { format!("[{}]", i.host) } else { i.host.clone() };
    Ok(format!("socks5://{}:{}@{host}:{}", encode(&i.username), encode(password), i.port))
}

/// Mobilerun's refusal of a proxy request, in words about proxies.
fn proxy_failure(status: u16, body: &str) -> anyhow::Error {
    match status {
        404 => anyhow!("Mobilerun doesn't have that proxy any more."),
        409 => anyhow!("Mobilerun has no free proxies of that kind in that country right now. Try another country, or again later."),
        _ => failure(status, body),
    }
}

impl Client<'_> {
    /// Every Connect proxy on the account, without passwords (Mobilerun leaves them out of the list).
    async fn connect_proxies(&self) -> Result<Vec<ConnectProxy>> {
        #[derive(Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct Page {
            items: Vec<Info>,
            pagination: Meta,
        }
        #[derive(Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct Meta {
            has_next: bool,
        }
        let mut out = Vec::new();
        for page in 1..=MAX_PAGES {
            let req = self.http.get(self.url("/connect/proxies")).query(&[("page", page.to_string()), ("pageSize", "100".into())]);
            let p: Page = self.json(req).await?;
            out.extend(p.items.into_iter().map(ConnectProxy::from));
            if !p.pagination.has_next {
                break;
            }
        }
        Ok(out)
    }

    /// What Mobilerun says about the proxy phone `id` goes online through: its name, and whether it is connected.
    async fn device_proxy(&self, id: &str) -> Result<(String, bool)> {
        let v: Value = self.json(self.http.get(self.url(&format!("/devices/{}/proxy", path_id(id)?)))).await?;
        Ok((v["name"].as_str().unwrap_or("").to_string(), v["connected"].as_bool().unwrap_or(false)))
    }

    /// One proxy, with its password. The inner error is Mobilerun's refusal (its status and what it said); the outer
    /// one, that Mobilerun couldn't be reached or its answer read.
    async fn connect_proxy(&self, id: &str) -> Result<std::result::Result<Info, (u16, String)>> {
        let req = self.http.get(self.url(&format!("/connect/proxies/{}", proxy_id(id)?)));
        match self.answer(req).await? {
            Ok(res) => Ok(Ok(res.json::<Info>().await.map_err(|e| anyhow!("Mobilerun's answer couldn't be read: {e}"))?)),
            Err(refused) => Ok(Err(refused)),
        }
    }

    /// Asks for a new proxy. It comes back being set up, or waiting for its payment (`payment_url`).
    async fn connect_create(&self, country: &str, kind: &str, once: &str) -> Result<ConnectProxy> {
        let req = self.http.post(self.url("/connect/proxies")).header("Idempotency-Key", once).json(&json!({ "country": country, "type": kind }));
        let res = self.answer(req).await?.map_err(|(status, body)| proxy_failure(status, &body))?;
        Ok(res.json::<Info>().await.map_err(|e| anyhow!("Mobilerun's answer couldn't be read: {e}"))?.into())
    }

    /// The proxy once it is usable, with its password: looked at every `look` while it is on its way, for `wait` at
    /// most.
    async fn connect_ready(&self, id: &str, look: Duration, wait: Duration) -> Result<Info> {
        let since = Instant::now();
        loop {
            let info = match self.connect_proxy(id).await {
                Ok(Ok(info)) => info,
                // Mobilerun out of reach, or busy for a moment (429, 5xx): one failed look doesn't end a wait that a
                // payment may be half-way through. Any other refusal (the key, a proxy that is gone) ends it at once.
                Err(_) | Ok(Err((429 | 500..=599, _))) if since.elapsed() < wait => {
                    tokio::time::sleep(look).await;
                    continue;
                }
                Err(e) => return Err(e),
                Ok(Err((status, body))) => return Err(proxy_failure(status, &body)),
            };
            if usable(&info.status) {
                return Ok(info);
            }
            if !waiting(&info.status) {
                bail!(match info.status.as_str() {
                    "ended" => "This Mobilerun proxy has ended. Make a new one.".to_string(),
                    "error" => "Mobilerun couldn't set up this proxy. Make a new one, or try another country.".to_string(),
                    other => format!("This Mobilerun proxy can't be used now (it is “{other}”)."),
                });
            }
            if since.elapsed() >= wait {
                bail!(if info.status == "pending_payment" {
                    "Mobilerun is still waiting for this proxy's payment. Finish paying in the page that opened, then add it from the Proxies page (Add from Mobilerun)."
                } else {
                    "Mobilerun is still setting up this proxy. Add it from the Proxies page (Add from Mobilerun) in a minute."
                });
            }
            tokio::time::sleep(look).await;
        }
    }

    /// A new residential proxy in `country` for phone `id`, once it is usable (with its password). Only for a running
    /// phone on Mobilerun's own connection: a phone on a proxy already has an IP a profile can share.
    async fn phone_new_connect(&self, id: &str, country: &str, once: &str, look: Duration, wait: Duration) -> Result<Info> {
        if self.get(id).await?.state != "ready" {
            bail!("Start the phone first: Mobilerun changes a phone's network only while it runs.");
        }
        let (name, _) = self.device_proxy(id).await?;
        if !name.trim().is_empty() {
            bail!("This phone already goes online through a proxy (“{}”): use New Profile on This IP.", name.trim());
        }
        let made = self.connect_create(country, "residential", once).await?;
        self.connect_ready(&made.id, look, wait).await
    }
}

/// A country as Mobilerun takes it: two lower-case letters.
fn country_of(country: &str) -> Result<String> {
    let country = country.trim().to_lowercase();
    if country.len() != 2 || !country.chars().all(|c| c.is_ascii_lowercase()) {
        bail!("Choose a country from the list");
    }
    Ok(country)
}

impl Core {
    fn mobilerun_all(&self) -> Result<Vec<String>> {
        self.mobilerun_keys().map_err(|_| anyhow!("Add a Mobilerun API key in Settings → Licenses to use Mobilerun proxies."))
    }

    /// The proxies across all configured Mobilerun accounts, each with the pool proxy it is, if it is in the pool.
    pub async fn mobilerun_proxies(&self) -> Result<Vec<ConnectProxy>> {
        let keys = self.mobilerun_all()?;
        let pool = self.with_db(proxies::list)?;
        let futs = keys.iter().enumerate().map(|(idx, key)| {
            let http = self.http.clone();
            let key = key.clone();
            async move {
                let res = Client { http: &http, base: api_base(), key: &key }.connect_proxies().await;
                (idx, key, res)
            }
        });
        let results = futures_util::future::join_all(futs).await;
        let mut all = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut first_err: Option<anyhow::Error> = None;
        let mut ok_count = 0usize;
        for (idx, key, res) in results {
            match res {
                Ok(list) => {
                    ok_count += 1;
                    let label = key_label(idx, &key);
                    for mut p in list {
                        if seen.insert(p.id.clone()) {
                            self.remember_proxy_key(&p.id, &key);
                            p.pool_id = pool.iter().find(|x| x.mobilerun_id == p.id).map(|x| x.id.clone());
                            p.key_label = Some(label.clone());
                            all.push(p);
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
        Ok(all)
    }

    /// Asks Mobilerun for a new proxy in `country` (two letters). A dedicated one comes back waiting for its payment,
    /// with the page that takes it. When `account_index` is None, tries keys in order with failover on quota/auth errors.
    pub async fn mobilerun_proxy_create(&self, country: &str, kind: &str, account_index: Option<usize>) -> Result<ConnectProxy> {
        let country = country_of(country)?;
        if !KINDS.contains(&kind) {
            bail!("Masq doesn't make Mobilerun proxies of the kind “{kind}”");
        }
        let candidates = self.mobilerun_key_candidates(account_index)
            .map_err(|e| if account_index.is_some() { e } else { anyhow!("Add a Mobilerun API key in Settings → Licenses to use Mobilerun proxies.") })?;
        let auto = account_index.is_none();
        let once = uuid::Uuid::new_v4().to_string();
        let mut last_err: Option<anyhow::Error> = None;
        for (idx, key) in candidates {
            match (Client { http: &self.http, base: api_base(), key: &key }).connect_create(&country, kind, &once).await {
                Ok(mut p) => {
                    self.remember_proxy_key(&p.id, &key);
                    p.key_label = Some(key_label(idx, &key));
                    return Ok(p);
                }
                Err(e) if auto && is_account_exhausted(&e) => {
                    last_err = Some(e);
                }
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("No Mobilerun API key could create this proxy.")))
    }

    /// Puts a Mobilerun proxy into the pool once it is usable, waiting up to `wait_seconds` for Mobilerun to set it
    /// up or for its payment. Answers the pool proxy, which a profile can then use by its address.
    pub async fn mobilerun_proxy_take(&self, id: &str, wait_seconds: u64) -> Result<PoolProxy> {
        let wait = Duration::from_secs(wait_seconds.min(MOST_WAIT));
        let mut last_err = None;
        for (_, key) in self.ordered_proxy_keys(id).map_err(|_| anyhow!("Add a Mobilerun API key in Settings → Licenses to use Mobilerun proxies."))? {
            match (Client { http: &self.http, base: api_base(), key: &key }).connect_ready(id, READY_LOOK, wait).await {
                Ok(info) => {
                    self.remember_proxy_key(id, &key);
                    let p = self.keep_connect(&info)?;
                    (self.notify)("proxies-changed", Value::Null);
                    return Ok(p);
                }
                Err(e) if is_wrong_account(&e) => last_err = Some(e),
                Err(e) => return Err(e),
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow!("Mobilerun doesn't have that proxy on any configured API key.")))
    }

    /// A usable Mobilerun proxy into the pool (or the pool proxy it already is, brought up to date).
    fn keep_connect(&self, info: &Info) -> Result<PoolProxy> {
        let address = address_of(info)?;
        let name = if info.name.trim().is_empty() { format!("{} · {}", info.country.to_uppercase(), info.kind) } else { info.name.trim().to_string() };
        self.with_db(|c| proxies::keep(c, &address, &name, &info.id))
    }

    /// For a running phone on Mobilerun's own connection, in one go: a new Mobilerun residential proxy in `country`,
    /// the phone put on it, and the proxy in the pool marked as the phone's. A profile on that pool proxy then shares
    /// the phone's IP: both use the one login, and Mobilerun keeps one sticky IP per login. Answers the pool proxy.
    /// When `proxy_account_index` is given, creates the proxy on that Mobilerun key instead of the phone's own key.
    pub async fn phone_profile_ip(&self, phone_id: &str, country: &str, proxy_account_index: Option<usize>) -> Result<PoolProxy> {
        path_id(phone_id)?;
        let country = country_of(country)?;
        let phone_key = self.mobilerun_key_for_phone(phone_id).await?;
        let (proxy_key, info) = match proxy_account_index {
            Some(idx) => {
                let candidates = self.mobilerun_key_candidates(Some(idx))?;
                let key = candidates[0].1.clone();
                let proxy_client = Client { http: &self.http, base: api_base(), key: &key };
                let once = uuid::Uuid::new_v4().to_string();
                let made = proxy_client.connect_create(&country, "residential", &once).await?;
                let ready = proxy_client.connect_ready(&made.id, READY_LOOK, PHONE_WAIT).await?;
                (key, ready)
            }
            None => {
                let client = Client { http: &self.http, base: api_base(), key: &phone_key };
                let once = uuid::Uuid::new_v4().to_string();
                let info = client.phone_new_connect(phone_id, &country, &once, READY_LOOK, PHONE_WAIT).await?;
                (phone_key.clone(), info)
            }
        };
        self.remember_proxy_key(&info.id, &proxy_key);
        let p = self.keep_connect(&info)?;
        (self.notify)("proxies-changed", Value::Null);
        let phone_client = Client { http: &self.http, base: api_base(), key: &phone_key };
        let set_spec = if proxy_key == phone_key {
            json!({ "connect": { "id": info.id }, "name": p.name, "smartIp": true })
        } else {
            let addr = address_of(&info)?;
            json!({ "socks5": crate::phones::socks5_of_pub(&addr)?, "name": p.name, "smartIp": true })
        };
        phone_client.set_proxy(phone_id, &set_spec).await.map_err(|e| {
            anyhow!("Masq made the Mobilerun proxy “{}” and put it in your proxy pool, but Mobilerun didn't put the phone on it: {e:#} Try Put This Phone on a Proxy with that proxy.", p.name)
        })?;
        let p = self.with_db(|c| proxies::link_phone(c, &p.id, phone_id))?;
        (self.notify)("proxies-changed", Value::Null);
        Ok(p)
    }

    /// Which proxy phone `id` goes online through, as far as Masq can tell (`PhoneLink`).
    pub async fn phone_link(&self, id: &str) -> Result<PhoneLink> {
        let key = self.mobilerun_key_for_phone(id).await?;
        let client = Client { http: &self.http, base: api_base(), key: &key };
        let (name, connected) = client.device_proxy(id).await?;
        let all = if name.trim().is_empty() {
            Vec::new()
        } else {
            let mut list = client.connect_proxies().await.unwrap_or_default();
            for p in &list {
                self.remember_proxy_key(&p.id, &key);
            }
            if list.iter().all(|p| p.name != name) {
                if let Ok(others) = self.mobilerun_proxies().await {
                    list = others;
                }
            }
            list
        };
        let pool = self.with_db(proxies::list)?;
        Ok(link_of(id, &name, connected, all, &pool))
    }

    /// Puts the proxy phone `phone_id` goes online through into the pool, marked as that phone's, for a profile to
    /// share its IP: a Mobilerun Connect proxy (`proxy_id`), or a proxy already in the pool (`pool_id`).
    pub async fn phone_link_take(&self, phone_id: &str, proxy_id: Option<&str>, pool_id: Option<&str>) -> Result<PoolProxy> {
        path_id(phone_id)?;
        let p = match (proxy_id.filter(|s| !s.is_empty()), pool_id.filter(|s| !s.is_empty())) {
            (Some(id), _) => self.mobilerun_proxy_take(id, 0).await?,
            (None, Some(id)) => self.with_db(|c| proxies::get(c, id))?,
            (None, None) => bail!("Choose the proxy this phone goes online through"),
        };
        let p = self.with_db(|c| proxies::link_phone(c, &p.id, phone_id))?;
        (self.notify)("proxies-changed", Value::Null);
        Ok(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::{Path, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::get;
    use axum::{Json, Router};
    use std::sync::{Arc, Mutex};

    const KEY: &str = "dr_sk_test_123";

    fn proxy(id: &str, status: &str) -> Value {
        json!({ "id": id, "name": format!("🇮🇳 India · Residential · {id}"), "country": "in", "type": "residential", "status": status,
                "host": "connect.mobilerun.ai", "port": 11080, "username": format!("u_{id}"), "createdAt": "2026-12-05T19:20:07Z",
                "billingMode": "included", "somethingNew": 1 })
    }

    /// What the fake was asked to make: the Idempotency-Key and the body.
    type Made = Arc<Mutex<Vec<(Option<String>, Value)>>>;

    /// A Mobilerun whose proxy "slow" is set up on the third look, "unpaid" waits for payment for ever.
    async fn fake() -> (String, Made) {
        let made: Made = Arc::default();
        let looks = Arc::new(Mutex::new(0));
        let app = Router::new()
            .route("/v1/connect/proxies", get(|h: HeaderMap| async move {
                if h.get("authorization").and_then(|v| v.to_str().ok()) != Some(&format!("Bearer {KEY}")) {
                    return (StatusCode::UNAUTHORIZED, Json(json!({ "title": "Unauthorized", "status": 401 })));
                }
                (StatusCode::OK, Json(json!({ "items": [proxy("p1", "active"), proxy("p2", "ended")], "pagination": { "hasNext": false } })))
            }).post(|State(made): State<Made>, h: HeaderMap, Json(body): Json<Value>| async move {
                let once = h.get("idempotency-key").and_then(|v| v.to_str().ok()).map(String::from);
                made.lock().unwrap().push((once, body.clone()));
                if body["country"] == "zz" {
                    return (StatusCode::CONFLICT, Json(json!({ "title": "Conflict", "status": 409, "detail": "no capacity" })));
                }
                let mut p = proxy("new", if body["type"] == "dedicated_residential" { "pending_payment" } else { "provisioning" });
                p["type"] = body["type"].clone();
                p["password"] = json!("s3cr/t@x");
                if body["type"] == "dedicated_residential" {
                    p["paymentUrl"] = json!("https://checkout.example.com/pay/1");
                }
                (StatusCode::CREATED, Json(p))
            }))
            .route("/v1/connect/proxies/{id}", get(move |Path(id): Path<String>| {
                let looks = looks.clone();
                async move {
                    let status = match id.as_str() {
                        "slow" => {
                            let mut n = looks.lock().unwrap();
                            *n += 1;
                            if *n >= 3 { "active" } else { "provisioning" }
                        }
                        "unpaid" => "pending_payment",
                        "p2" => "ended",
                        "missing" => return (StatusCode::NOT_FOUND, Json(json!({ "title": "Not Found", "status": 404 }))),
                        _ => "active",
                    };
                    let mut p = proxy(&id, status);
                    p["password"] = json!("s3cr/t@x");
                    (StatusCode::OK, Json(p))
                }
            }))
            // Phone "ph1" goes online through Connect proxy p1, "ph0" through Mobilerun's own connection.
            .route("/v1/devices/{id}/proxy", get(|Path(id): Path<String>| async move {
                Json(match id.as_str() {
                    "ph1" => json!({ "connected": true, "protocol": "socks5", "name": "🇮🇳 India · Residential · p1" }),
                    _ => json!({ "connected": false, "protocol": null, "name": null }),
                })
            }))
            // "off" is stopped; the others run.
            .route("/v1/devices/{id}", get(|Path(id): Path<String>| async move {
                Json(json!({ "id": id, "name": "Phone", "state": if id == "off" { "stopped" } else { "ready" }, "stateMessage": "",
                             "streamUrl": "", "type": "android_cloud_phone", "platform": "android", "createdAt": "2026-12-05T10:00:00Z",
                             "updatedAt": "2026-12-05T10:00:00Z", "assignedAt": null, "terminatesAt": null, "taskCount": 0, "activeTaskId": "" }))
            }))
            .with_state(made.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (base, made)
    }

    #[tokio::test]
    async fn the_account_s_proxies_are_listed_without_passwords_and_made_once() {
        let (base, made) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let all = client.connect_proxies().await.unwrap();
        assert_eq!(all.iter().map(|p| (p.id.as_str(), p.status.as_str(), p.kind.as_str())).collect::<Vec<_>>(),
                   vec![("p1", "active", "residential"), ("p2", "ended", "residential")]);
        assert_eq!((all[0].host.as_str(), all[0].port, all[0].username.as_str()), ("connect.mobilerun.ai", 11080, "u_p1"));
        let wrong = Client { http: &http, base: &base, key: "dr_sk_wrong" }.connect_proxies().await.unwrap_err().to_string();
        assert!(wrong.contains("didn't accept the API key") && !wrong.contains("dr_sk_wrong"), "{wrong}");

        let new = client.connect_create("in", "residential", "once-1").await.unwrap();
        assert_eq!((new.status.as_str(), new.payment_url.as_deref()), ("provisioning", None));
        assert_eq!(made.lock().unwrap()[0], (Some("once-1".into()), json!({ "country": "in", "type": "residential" })), "a retry can't buy twice");
        let paid = client.connect_create("in", "dedicated_residential", "once-2").await.unwrap();
        assert_eq!((paid.status.as_str(), paid.payment_url.as_deref()), ("pending_payment", Some("https://checkout.example.com/pay/1")));
        let none = client.connect_create("zz", "residential", "once-3").await.unwrap_err().to_string();
        assert!(none.contains("no free proxies"), "{none}");
    }

    #[tokio::test]
    async fn a_proxy_is_taken_once_it_is_up_with_its_password_written_safely() {
        let (base, _) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let fast = Duration::from_millis(5);
        let up = client.connect_ready("slow", fast, Duration::from_secs(5)).await.unwrap();
        assert_eq!(up.status, "active");
        assert_eq!(address_of(&up).unwrap(), "socks5://u_slow:s3cr%2Ft%40x@connect.mobilerun.ai:11080");
        crate::profiles::check_proxy(&address_of(&up).unwrap()).unwrap();
        let unpaid = client.connect_ready("unpaid", fast, Duration::from_millis(30)).await.unwrap_err().to_string();
        assert!(unpaid.contains("waiting for this proxy's payment"), "{unpaid}");
        assert!(client.connect_ready("p2", fast, Duration::from_secs(5)).await.unwrap_err().to_string().contains("has ended"));
        assert!(client.connect_ready("missing", fast, Duration::from_secs(5)).await.unwrap_err().to_string().contains("doesn't have that proxy"));
        assert!(client.connect_ready("../devices", fast, Duration::from_secs(5)).await.unwrap_err().to_string().contains("isn't a Mobilerun proxy"), "no other path");
    }

    #[tokio::test]
    async fn a_phone_s_proxy_is_found_by_what_mobilerun_calls_it() {
        let (base, _) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let (name, connected) = client.device_proxy("ph1").await.unwrap();
        let link = link_of("ph1", &name, connected, client.connect_proxies().await.unwrap(), &[]);
        assert_eq!((link.proxy.as_ref().map(|p| p.id.as_str()), link.connected, link.choices.len()), (Some("p1"), true, 0));
        let (name, connected) = client.device_proxy("ph0").await.unwrap();
        assert_eq!(link_of("ph0", &name, connected, client.connect_proxies().await.unwrap(), &[]), PhoneLink::default(),
                   "Mobilerun's own connection: no IP a profile can share");
        assert!(client.device_proxy("../connect/proxies").await.is_err(), "no other path");
    }

    #[tokio::test]
    async fn a_phone_on_mobilerun_s_own_connection_gets_a_new_proxy_of_its_own() {
        let (base, made) = fake().await;
        let http = reqwest::Client::new();
        let client = Client { http: &http, base: &base, key: KEY };
        let fast = Duration::from_millis(5);
        let info = client.phone_new_connect("ph0", "in", "once-ph0", fast, Duration::from_secs(5)).await.unwrap();
        assert_eq!((info.id.as_str(), info.status.as_str()), ("new", "active"));
        assert_eq!(address_of(&info).unwrap(), "socks5://u_new:s3cr%2Ft%40x@connect.mobilerun.ai:11080", "with its password, for the profile");
        assert_eq!(made.lock().unwrap().as_slice(), [(Some("once-ph0".into()), json!({ "country": "in", "type": "residential" }))]);

        let on = client.phone_new_connect("ph1", "in", "once-ph1", fast, Duration::from_secs(5)).await.unwrap_err().to_string();
        assert!(on.contains("already goes online through a proxy") && on.contains("New Profile on This IP"), "{on}");
        let off = client.phone_new_connect("off", "in", "once-off", fast, Duration::from_secs(5)).await.unwrap_err().to_string();
        assert!(off.contains("Start the phone first"), "{off}");
        assert_eq!(made.lock().unwrap().len(), 1, "no proxy made for a phone on a proxy or a stopped one");
        assert!(country_of("India").is_err() && country_of(" IN ").unwrap() == "in");
    }

    #[test]
    fn a_phone_s_proxy_is_the_pool_one_it_was_made_through_or_the_one_the_person_chose() {
        let cp = |id: &str, name: &str, status: &str| ConnectProxy { id: id.into(), name: name.into(), status: status.into(), ..Default::default() };
        let pool = |id: &str, address: &str, mobilerun_id: &str, phone_id: &str| PoolProxy {
            id: id.into(), address: address.into(), mobilerun_id: mobilerun_id.into(), phone_id: phone_id.into(), ..Default::default() };
        let all = vec![cp("aaaaaaaa", "India · Residential", "active"), cp("bbbbbbbb", "India · Residential", "active"), cp("cccccccc", "Old", "ended")];

        let own = link_of("ph", "gate.example.net:1080", true, all.clone(), &[pool("q1", "socks5://u:p@gate.example.net:1080", "", "")]);
        assert_eq!((own.pool_id.as_deref(), own.proxy.is_none()), (Some("q1"), true), "made through a pool proxy: that one");

        let unsure = link_of("ph", "India · Residential", true, all.clone(), &[]);
        assert!(unsure.proxy.is_none(), "two proxies by that name: not guessed");
        assert_eq!(unsure.choices.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["aaaaaaaa", "bbbbbbbb"], "the usable ones, to choose from");

        let chosen = link_of("ph", "India · Residential", true, all.clone(), &[pool("q2", "socks5://x", "bbbbbbbb", "ph")]);
        assert_eq!(chosen.proxy.map(|p| (p.id, p.pool_id)), Some(("bbbbbbbb".into(), Some("q2".into()))), "what the person said before");

        let by_id = link_of("ph", "Residential · aaaaaaaa", true, all.clone(), &[pool("q2", "socks5://x", "bbbbbbbb", "ph")]);
        assert_eq!(by_id.proxy.map(|p| p.id), Some("aaaaaaaa".into()), "what Mobilerun says now beats an old choice");
        assert!(link_of("ph", "Old", true, all, &[]).proxy.is_none(), "an ended proxy is no use");
    }

    #[test]
    fn a_proxy_without_its_password_or_address_isn_t_taken() {
        let info = Info { host: "h".into(), port: 1, username: "u".into(), ..Default::default() };
        assert!(address_of(&info).unwrap_err().to_string().contains("password"));
        let v6 = Info { host: "::1".into(), port: 11080, username: "u".into(), password: Some("p".into()), ..Default::default() };
        assert_eq!(address_of(&v6).unwrap(), "socks5://u:p@[::1]:11080");
        assert_eq!(encode("a b~é"), "a%20b~%C3%A9");
    }

    #[test]
    fn a_proxy_not_set_up_yet_reads_with_its_address_empty() {
        // Before it is paid for and set up, Mobilerun has no address for it: null, not left out.
        let v = json!({ "id": "p1", "name": null, "country": "in", "type": "dedicated_residential", "status": "pending_payment",
                        "host": null, "port": null, "username": null, "password": null, "paymentUrl": "https://pay.example/1" });
        let info: Info = serde_json::from_value(v).unwrap();
        assert_eq!((info.status.as_str(), info.host.as_str(), info.port, info.payment_url.as_deref()), ("pending_payment", "", 0, Some("https://pay.example/1")));
        assert!(address_of(&info).is_err());
    }
}
