//! Cloud browsers: Clearcote's hosted browsers on the person's own Clearcote account (clearcotelabs.com), started,
//! watched, driven and stopped from Masq. Clearcote bills the account €1 per GB of traffic (time is free) and needs
//! €0.50 on it to start one.
//!
//! Clearcote keeps the browsers, the saved sign-ins (its "profiles") and the agent runs; Masq keeps only the API key
//! (Settings, like the other keys) and asks Clearcote each time. The key never leaves the core:
//! - the live screen is relayed by the core: it opens the live connection, sends the page each picture as a
//!   `cloud-frame` event, and passes the person's mouse and keys back (`live_send`), checked first;
//! - a browser started here is "held": the core stays connected to it over CDP (as a script would), which is what
//!   keeps it running. It ends when it is stopped, when its time or the balance runs out, or when Masq closes (but for
//!   one started with Keep running, which Masq can pick up again).
//! - a flow runs on a held browser through that same connection: a cloud browser takes one connection at a time, so
//!   the core opens a local door (`cloud_relay`) that the flow's runner connects to, and passes its CDP messages on.
use crate::core::Core;
use crate::proxies;
use anyhow::{anyhow, bail, Context, Result};
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

pub const API_BASE: &str = "https://www.clearcotelabs.com";

pub fn api_base() -> &'static str {
    #[cfg(test)]
    if let Some(base) = TEST_BASE.get() {
        return base;
    }
    API_BASE
}

#[cfg(test)]
pub static TEST_BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// The longest the quit waits for Clearcote to stop the cloud browsers Masq started.
pub(crate) const QUIT_WAIT: Duration = Duration::from_secs(5);
/// How often a held browser is sent a CDP command: without one it closes at Clearcote's idle limit (5 minutes by
/// default).
const KEEP_AWAKE: Duration = Duration::from_secs(60);
/// How long the hold waits for the browser to answer its connection: a browser with a country can take over 30 s.
const CONNECT_PATIENCE: Duration = Duration::from_secs(120);
/// How long the live screen waits for a browser's screen to come up. Clearcote shows it only once a client is
/// connected to the browser (Masq's hold), and until then answers "not running": measured 10 to 30 s after starting.
const SCREEN_PATIENCE: Duration = Duration::from_secs(60);
/// How many times a browser whose launch failed on Clearcote's side is started again (measured: 3 of 8 launches
/// failed so on 2026-12-11, at no charge).
const RELAUNCHES: u8 = 2;
/// A CDP request through the hold gives up after this.
const CDP_PATIENCE: Duration = Duration::from_secs(30);
/// What one New Cloud Browser may start at once.
pub const MAX_AT_ONCE: u32 = 20;

// ── the sheet's request ────────────────────────────────────────────────────────────────────────────

/// What the New Cloud Browser sheet asks for. Empty strings and `None` leave Clearcote's default.
#[derive(Deserialize, Debug, Default, Clone)]
#[serde(default)]
pub struct NewBrowser {
    /// The label Clearcote keeps with it ("note"); the list shows it as the name.
    pub name: String,
    /// The page it opens first.
    pub url: String,
    /// Where its home-internet IP is: two letters, then a state and a city in it.
    pub country: String,
    pub state: String,
    pub city: String,
    /// Same label, same IP for 24 hours ("proxySession").
    pub sticky: String,
    /// A proxy from Masq's pool instead of Clearcote's IPs (HTTP or SOCKS5).
    pub proxy_id: Option<String>,
    /// The device: the same name gives the same fingerprint every time ("fingerprint").
    pub device: String,
    /// Chrome, Edge, Opera or Vivaldi.
    pub brand: String,
    pub timezone: String,
    pub locale: String,
    /// A cloud login (Clearcote "profile") to start signed in with, and whether to save the cookies back at the end.
    pub login: String,
    pub save_login: bool,
    pub block_ads: bool,
    /// The free solvers (sliders and press-and-hold) are on unless turned off.
    pub solvers: Option<bool>,
    /// Clearcote's own clicking of "verify you are human" boxes (reCAPTCHA's, Turnstile's): off unless asked for.
    /// Masq's flows press those boxes themselves (Solve captcha), and two clickers on one box undo each other: on an
    /// open reCAPTCHA challenge the box still reads "not ticked", so Clearcote clicks it again (up to three times a
    /// page) and shuts the challenge Masq is answering, until the captcha expires (seen live 2026-12-17).
    pub box_clicks: bool,
    pub record: bool,
    pub keep_running: bool,
    /// Ends after this many minutes (Clearcote: at most 4 hours).
    pub minutes: Option<u32>,
    /// Ends after this many minutes with nothing done in it (1 to 30).
    pub idle_minutes: Option<u32>,
    /// Stops once it has used this many GB.
    pub max_gb: Option<f64>,
    /// How many to start (each its own browser and IP).
    pub count: Option<u32>,
}

/// The request body for POST /api/v1/browsers. `proxy` is the pool proxy already read: `{server, username, password}`.
pub fn browser_body(new: &NewBrowser, proxy: Option<Value>, nth: u32) -> Result<Value> {
    let mut b = Map::new();
    let name = new.name.trim();
    if name.chars().count() > 240 {
        bail!("Keep the name under 240 characters");
    }
    let count = new.count.unwrap_or(1).max(1);
    if !name.is_empty() {
        b.insert("note".into(), json!(if count > 1 { format!("{name} {nth}") } else { name.to_string() }));
    }
    let url = new.url.trim();
    if !url.is_empty() {
        b.insert("url".into(), json!(web_address(url)?));
    }
    let country = new.country.trim().to_lowercase();
    if proxy.is_some() && (!country.is_empty() || !new.sticky.trim().is_empty()) {
        bail!("Choose a country or a proxy, not both: the proxy decides where the browser is");
    }
    if let Some(p) = proxy {
        b.insert("proxy".into(), p);
    } else if !country.is_empty() {
        if country.len() != 2 || !country.chars().all(|c| c.is_ascii_lowercase()) {
            bail!("Choose a country from the list");
        }
        b.insert("country".into(), json!(country));
        let (state, city) = (new.state.trim(), new.city.trim());
        if !state.is_empty() {
            b.insert("state".into(), json!(state));
        }
        if !city.is_empty() {
            if state.is_empty() {
                bail!("Give the state or region too: Clearcote finds a city within one");
            }
            b.insert("city".into(), json!(city));
        }
    } else if !new.state.trim().is_empty() || !new.city.trim().is_empty() {
        bail!("Choose the country first: a state and a city are within one");
    }
    let sticky = new.sticky.trim();
    if !sticky.is_empty() {
        // Several browsers on one label would share one IP: each gets its own number.
        b.insert("proxySession".into(), json!(if count > 1 { format!("{sticky}-{nth}") } else { sticky.to_string() }));
    }
    let device = new.device.trim();
    if !device.is_empty() {
        b.insert("fingerprint".into(), json!(if count > 1 { format!("{device}-{nth}") } else { device.to_string() }));
    }
    match new.brand.trim() {
        "" => {}
        b2 @ ("Chrome" | "Edge" | "Opera" | "Vivaldi") => {
            b.insert("brand".into(), json!(b2));
        }
        other => bail!("Clearcote has no browser brand “{other}”"),
    }
    for (key, value) in [("timezone", &new.timezone), ("locale", &new.locale)] {
        if !value.trim().is_empty() {
            b.insert(key.into(), json!(value.trim()));
        }
    }
    let login = new.login.trim();
    if !login.is_empty() {
        check_login_name(login)?;
        if count > 1 && new.save_login {
            bail!("Only one browser at a time can save to a cloud login. Start one, or turn off saving.");
        }
        b.insert("profile".into(), if new.save_login { json!({ "name": login, "persist": true }) } else { json!(login) });
    } else if new.save_login {
        bail!("Choose the cloud login to save the sign-ins to");
    }
    if new.block_ads {
        b.insert("adblock".into(), json!(true));
    }
    if new.solvers == Some(false) {
        for key in ["solveSliders", "solvePressHold"] {
            b.insert(key.into(), json!(false));
        }
    }
    b.insert("solveCheckboxes".into(), json!(new.box_clicks && new.solvers != Some(false)));
    if new.record {
        b.insert("record".into(), json!(true));
    }
    if new.keep_running {
        b.insert("keepAlive".into(), json!(true));
    }
    if let Some(m) = new.minutes {
        if !(1..=240).contains(&m) {
            bail!("A cloud browser runs for 1 to 240 minutes");
        }
        b.insert("timeoutSec".into(), json!(m * 60));
    }
    if let Some(m) = new.idle_minutes {
        if !(1..=30).contains(&m) {
            bail!("Choose 1 to 30 minutes unused before it ends");
        }
        b.insert("idleTimeoutSec".into(), json!(m * 60));
    }
    if let Some(gb) = new.max_gb {
        if !(0.001..=1000.0).contains(&gb) {
            bail!("The data limit is 0.001 to 1000 GB");
        }
        b.insert("maxGb".into(), json!(gb));
    }
    // Masq's flows move the mouse and type like a person themselves (runner/hands.py). Clearcote's own humanizing
    // would add a second, slower layer on top (about a second more per click) and change the movements Masq made.
    b.insert("humanize".into(), json!(false));
    Ok(Value::Object(b))
}

/// An address a person typed, as the browser goes to it: https:// is added to a bare host.
pub fn web_address(s: &str) -> Result<String> {
    let s = s.trim();
    // A "://" further in (example.com/?next=https://…) is no scheme of its own.
    let schemed = s.split_once("://").is_some_and(|(scheme, _)| !scheme.is_empty() && scheme.chars().all(|c| c.is_ascii_alphanumeric()));
    let full = if schemed { s.to_string() } else { format!("https://{s}") };
    let scheme = full.split("://").next().unwrap_or("").to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        bail!("Cloud browsers only open web addresses (http:// or https://)");
    }
    let parsed = reqwest::Url::parse(&full).ok().filter(|u| u.host_str().is_some_and(|h| !h.is_empty()));
    if full.len() > 2048 || full.chars().any(char::is_whitespace) || parsed.is_none() {
        bail!("That isn't a web address");
    }
    Ok(full)
}

/// A cloud login's name as Clearcote takes it in an address: plain letters, numbers, dashes and dots.
pub fn check_login_name(name: &str) -> Result<()> {
    // Dots alone ("..") would be read as a step in the address it goes into, not as a name.
    if name.is_empty() || name.len() > 64 || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) || name.chars().all(|c| c == '.') {
        bail!("A cloud login's name is up to 64 letters, numbers, dashes, dots or underscores");
    }
    Ok(())
}

/// A pool proxy as Clearcote takes it: `{server, username, password}`, with the login out of the address (Clearcote
/// refuses `user:pass@` inside it). HTTP, SOCKS5, or SOCKS5 with names looked up by the proxy.
pub fn proxy_of(address: &str) -> Result<Value> {
    let (scheme, rest) = address.split_once("://").unwrap_or(("http", address));
    let scheme = scheme.to_ascii_lowercase();
    let label = rest.rsplit_once('@').map_or(rest, |(_, hp)| hp).trim_end_matches('/');
    if !matches!(scheme.as_str(), "http" | "socks5" | "socks5h") {
        bail!("Cloud browsers take HTTP or SOCKS5 proxies, and {label} is {}", scheme.to_ascii_uppercase());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let (login, host_port) = match authority.rsplit_once('@') {
        Some((l, hp)) => (Some(l), hp),
        None => (None, authority),
    };
    if host_port.is_empty() {
        bail!("{label} isn't a complete proxy address");
    }
    let mut out = json!({ "server": format!("{scheme}://{host_port}") });
    if let Some(login) = login {
        let (user, password) = login.split_once(':').unwrap_or((login, ""));
        let (user, password) = (decode(user), decode(password));
        if user.len() > 255 || password.len() > 255 {
            bail!("{label}'s user name or password is longer than Clearcote takes (255 bytes)");
        }
        out["username"] = json!(user);
        if !password.is_empty() {
            out["password"] = json!(password);
        }
    }
    Ok(out)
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

/// What the New Agent Run sheet asks for.
#[derive(Deserialize, Debug, Default)]
#[serde(default)]
pub struct NewRun {
    pub task: String,
    pub url: String,
    /// The JSON Schema of the answer, as text; empty: the agent answers in its own words.
    pub schema: String,
    pub secrets: Vec<Secret>,
    pub max_steps: Option<u32>,
    /// The agent stops and asks a person when it is stuck (a sign-in, a code).
    pub ask_me: bool,
    pub record: bool,
    pub country: String,
    pub login: String,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
pub struct Secret {
    pub name: String,
    /// "value" or "totp" (a two-factor key the agent makes codes from).
    pub kind: String,
    pub value: String,
    /// Sites it may be typed on, comma separated; empty: the start page's.
    pub sites: String,
}

pub fn run_body(new: &NewRun) -> Result<Value> {
    let task = new.task.trim();
    if task.is_empty() {
        bail!("Say what the agent should do");
    }
    if task.chars().count() > 4000 {
        bail!("Keep the task under 4,000 characters");
    }
    let mut b = json!({ "task": task });
    if !new.url.trim().is_empty() {
        b["url"] = json!(web_address(&new.url)?);
    }
    let schema = new.schema.trim();
    if !schema.is_empty() {
        let v: Value = serde_json::from_str(schema).map_err(|e| anyhow!("The answer's shape isn't valid JSON: {e}"))?;
        if !matches!(v["type"].as_str(), Some("object" | "array")) {
            bail!("The answer's shape must be a JSON Schema of an object or a list");
        }
        if schema.len() > 16 * 1024 {
            bail!("The answer's shape is over 16 KB");
        }
        b["schema"] = v;
    }
    if new.secrets.len() > 20 {
        bail!("A run takes at most 20 secrets");
    }
    if !new.secrets.is_empty() {
        let mut secrets = Map::new();
        for s in &new.secrets {
            let name = s.name.trim();
            if name.is_empty() || name.len() > 32 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                bail!("A secret's name is up to 32 letters, numbers or underscores");
            }
            if !task.contains(&format!("{{{{{name}}}}}")) {
                bail!("The task doesn't use the secret {name}: write {{{{{name}}}}} where it goes");
            }
            let value = s.value.trim();
            let mut one = match s.kind.as_str() {
                "totp" => {
                    let key: String = value.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_uppercase();
                    if key.is_empty() || key.len() > 128 || !key.chars().all(|c| c.is_ascii_uppercase() || ('2'..='7').contains(&c) || c == '=') {
                        bail!("{name}'s two-factor key isn't a base32 key (letters A–Z and digits 2–7)");
                    }
                    json!({ "totp": key })
                }
                _ => {
                    if s.value.is_empty() || s.value.chars().count() > 1024 {
                        bail!("{name} needs a value of up to 1,024 characters");
                    }
                    json!({ "value": s.value })
                }
            };
            let sites: Vec<&str> = s.sites.split([',', ' ', '\n']).map(str::trim).filter(|x| !x.is_empty()).collect();
            if sites.len() > 10 {
                bail!("{name} can be limited to at most 10 sites");
            }
            if !sites.is_empty() {
                one["domains"] = json!(sites);
            }
            secrets.insert(name.to_string(), one);
        }
        b["secrets"] = Value::Object(secrets);
    }
    if let Some(n) = new.max_steps {
        if !(1..=100).contains(&n) {
            bail!("An agent takes 1 to 100 steps");
        }
        b["maxSteps"] = json!(n);
    }
    if new.ask_me {
        b["handoff"] = json!(true);
    }
    if new.record {
        b["record"] = json!(true);
    }
    let country = new.country.trim().to_lowercase();
    if !country.is_empty() {
        if country.len() != 2 {
            bail!("Choose a country from the list");
        }
        b["country"] = json!(country);
    }
    if !new.login.trim().is_empty() {
        check_login_name(new.login.trim())?;
        b["profile"] = json!(new.login.trim());
    }
    Ok(b)
}

/// One message of the person's mouse or keys for the live screen, checked: only the kinds Clearcote's live control
/// takes, with their own fields, so nothing else reaches the connection.
pub fn live_message(msg: &Value) -> Result<Value> {
    let num = |k: &str| msg[k].as_f64().filter(|n| n.is_finite());
    let frac = |k: &str| num(k).map(|n| n.clamp(0.0, 1.0)).ok_or_else(|| anyhow!("no {k}"));
    Ok(match msg["t"].as_str().unwrap_or("") {
        "mouse" => {
            let e = msg["e"].as_str().filter(|e| matches!(*e, "down" | "up" | "move")).ok_or_else(|| anyhow!("bad mouse event"))?;
            let mut out = json!({ "t": "mouse", "e": e, "x": frac("x")?, "y": frac("y")?, "m": (num("m").unwrap_or(0.0) as u8) & 15 });
            if e != "move" {
                out["b"] = json!(msg["b"].as_str().filter(|b| matches!(*b, "left" | "middle" | "right")).unwrap_or("left"));
                out["n"] = json!(num("n").unwrap_or(1.0).clamp(1.0, 3.0) as u8);
            }
            out
        }
        "wheel" => json!({ "t": "wheel", "x": frac("x")?, "y": frac("y")?,
                           "dx": num("dx").unwrap_or(0.0).clamp(-5000.0, 5000.0), "dy": num("dy").unwrap_or(0.0).clamp(-5000.0, 5000.0) }),
        "key" => {
            let e = msg["e"].as_str().filter(|e| matches!(*e, "down" | "up")).ok_or_else(|| anyhow!("bad key event"))?;
            let key = msg["key"].as_str().filter(|k| !k.is_empty() && k.chars().count() <= 32).ok_or_else(|| anyhow!("bad key"))?;
            let mut out = json!({ "t": "key", "e": e, "key": key, "code": msg["code"].as_str().unwrap_or("").chars().take(32).collect::<String>(),
                                  "kc": num("kc").unwrap_or(0.0).clamp(0.0, 255.0) as u8, "m": (num("m").unwrap_or(0.0) as u8) & 15 });
            if let Some(text) = msg["text"].as_str().filter(|t| !t.is_empty() && t.chars().count() <= 4) {
                out["text"] = json!(text);
            }
            out
        }
        "text" => {
            let text = msg["text"].as_str().unwrap_or("");
            if text.is_empty() || text.chars().count() > 5000 {
                bail!("Paste up to 5,000 characters at a time");
            }
            json!({ "t": "text", "text": text })
        }
        "nav" => match msg["a"].as_str().unwrap_or("") {
            a @ ("back" | "forward" | "reload") => json!({ "t": "nav", "a": a }),
            "go" => json!({ "t": "nav", "a": "go", "url": web_address(msg["url"].as_str().unwrap_or(""))? }),
            _ => bail!("bad navigation"),
        },
        _ => bail!("Masq doesn't send that to a cloud browser"),
    })
}

/// Cookies as Clearcote's import takes them, from what Masq or a file has: Playwright, CDP or EditThisCookie JSON
/// (a list, or `{cookies: [...]}` as a storage state has), or a Netscape cookies.txt.
pub fn cookies_from(text: &str) -> Result<Vec<Value>> {
    // Without the mark some Windows editors put at the start of a file: with it, JSON isn't seen as JSON.
    let text = text.trim_start_matches('\u{feff}').trim();
    let raw: Vec<Value> = if text.starts_with('[') || text.starts_with('{') {
        match serde_json::from_str::<Value>(text).context("The cookie file isn't valid JSON")? {
            Value::Array(a) => a,
            Value::Object(o) => o.get("cookies").and_then(Value::as_array).cloned().unwrap_or_default(),
            _ => Vec::new(),
        }
    } else {
        text.lines()
            .filter_map(|line| {
                let (http_only, line) = match line.strip_prefix("#HttpOnly_") {
                    Some(l) => (true, l),
                    None => (false, line),
                };
                if line.trim().is_empty() || line.starts_with('#') {
                    return None;
                }
                let p: Vec<&str> = line.split('\t').collect();
                (p.len() >= 7).then(|| {
                    let exp = p[4].trim().parse::<i64>().unwrap_or(0);
                    json!({ "domain": p[0], "path": p[2], "secure": p[3].eq_ignore_ascii_case("TRUE"), "expires": if exp > 0 { exp } else { -1 },
                            "name": p[5], "value": p[6], "httpOnly": http_only })
                })
            })
            .collect()
    };
    let out: Vec<Value> = raw.iter().filter_map(|c| {
        let name = c["name"].as_str().filter(|n| !n.is_empty())?;
        let domain = c["domain"].as_str().or(c["host"].as_str()).filter(|d| !d.is_empty())?;
        let mut o = json!({ "name": name, "value": c["value"].as_str().unwrap_or(""), "domain": domain, "path": c["path"].as_str().unwrap_or("/"),
                            "secure": c["secure"].as_bool().unwrap_or(false), "httpOnly": c["httpOnly"].as_bool().unwrap_or(false) });
        let expires = c["expires"].as_f64().or(c["expirationDate"].as_f64());
        if let Some(e) = expires.filter(|e| *e > 0.0) {
            o["expires"] = json!(e.floor() as i64);
        }
        let same = match c["sameSite"].as_str().unwrap_or("").to_ascii_lowercase().as_str() {
            "strict" => Some("Strict"),
            "lax" => Some("Lax"),
            "none" | "no_restriction" => Some("None"),
            _ => None,
        };
        if let Some(s) = same {
            o["sameSite"] = json!(s);
        }
        Some(o)
    }).collect();
    Ok(out)
}

/// Whether a cookie is one a browser sends to any of these sites (its own, a subdomain's or a parent domain's).
pub fn cookie_for(cookie: &Value, sites: &[String]) -> bool {
    let d = cookie["domain"].as_str().unwrap_or("").trim_start_matches('.').to_ascii_lowercase();
    sites.iter().any(|s| {
        let s = s.trim().trim_start_matches('.').to_ascii_lowercase();
        !s.is_empty() && (d == s || d.ends_with(&format!(".{s}")) || s.ends_with(&format!(".{d}")))
    })
}

// ── the API ────────────────────────────────────────────────────────────────────────────────────────

/// One Clearcote account, by its API key.
pub struct Client<'a> {
    pub http: &'a reqwest::Client,
    pub base: &'a str,
    pub key: &'a str,
}

/// Where the live screen is: a link Clearcote handed out for it, or the API's own address (with the key).
#[derive(Debug, PartialEq)]
pub enum LiveAt {
    Link(String),
    Direct(String),
}

impl Client<'_> {
    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base.trim_end_matches('/'))
    }

    async fn answer(&self, req: reqwest::RequestBuilder) -> Result<reqwest::Response> {
        let res = req.bearer_auth(self.key).header("Accept", "application/json").send().await
            .map_err(|e| anyhow!("Couldn't reach Clearcote: {}", reach_error(e)))?;
        if res.status().is_success() || res.status().is_redirection() {
            return Ok(res);
        }
        let status = res.status().as_u16();
        Err(failure(status, &res.text().await.unwrap_or_default()))
    }

    async fn json(&self, req: reqwest::RequestBuilder) -> Result<Value> {
        let res = self.answer(req).await?;
        let text = res.text().await.map_err(|e| anyhow!("Clearcote's answer couldn't be read: {}", reach_error(e)))?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|_| anyhow!("Clearcote's answer couldn't be read"))
    }

    /// `{balanceEur, sessions}`, newest first.
    pub async fn list(&self) -> Result<Value> {
        self.json(self.http.get(self.url("/api/v1/browsers")).query(&[("limit", "100")])).await
    }

    pub async fn create(&self, body: &Value) -> Result<Value> {
        self.json(self.http.post(self.url("/api/v1/browsers")).json(body)).await
    }

    pub async fn get(&self, id: &str) -> Result<Value> {
        self.json(self.http.get(self.url(&format!("/api/v1/browsers/{}", path_id(id)?)))).await
    }

    pub async fn stop(&self, id: &str) -> Result<()> {
        match self.json(self.http.delete(self.url(&format!("/api/v1/browsers/{}", path_id(id)?)))).await {
            Ok(_) => Ok(()),
            // Already over: what Stop wanted.
            Err(e) if e.to_string().contains(ENDED) => Ok(()),
            Err(e) => Err(e),
        }
    }

    pub async fn label(&self, id: &str, note: &str) -> Result<Value> {
        let note = note.trim();
        if note.chars().count() > 256 {
            bail!("Keep the name under 256 characters");
        }
        let body = if note.is_empty() { json!({ "note": null }) } else { json!({ "note": note }) };
        self.json(self.http.patch(self.url(&format!("/api/v1/browsers/{}", path_id(id)?))).json(&body)).await
    }

    /// A new connection link for a browser started with Keep running.
    pub async fn reconnect(&self, id: &str) -> Result<String> {
        let v = self.json(self.http.post(self.url(&format!("/api/v1/browsers/{}/connect", path_id(id)?))).json(&json!({}))).await?;
        connect_url(&v)
    }

    /// Where to open the live screen. Clearcote answers with a link for it (one minute to open it), or, for a client
    /// that asks the address itself, takes the connection there.
    pub async fn live(&self, id: &str, control: bool) -> Result<(LiveAt, bool)> {
        let path = format!("/api/v1/browsers/{}/live{}", path_id(id)?, if control { "?control=1" } else { "" });
        let res = self.http.get(self.url(&path)).bearer_auth(self.key).header("Accept", "application/json").send().await
            .map_err(|e| anyhow!("Couldn't reach Clearcote: {}", reach_error(e)))?;
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        let direct = || LiveAt::Direct(ws_of(&self.url(&path)));
        if status == 426 || (status == 400 && text.to_ascii_lowercase().contains("websocket")) {
            return Ok((direct(), control));
        }
        if status == 409 && text.contains("NOT_RUNNING") {
            return Err(NotYet.into());
        }
        if !(200..300).contains(&status) {
            return Err(failure(status, &text));
        }
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let interactive = v["interactive"].as_bool().or(v["control"].as_bool()).unwrap_or(control);
        Ok((link_in(&v).map(LiveAt::Link).unwrap_or_else(direct), interactive))
    }

    pub async fn share(&self, id: &str, control: bool, minutes: u32, recording: bool) -> Result<Value> {
        if !(1..=240).contains(&minutes) {
            bail!("A link lasts 1 to 240 minutes");
        }
        let body = if recording { json!({ "recording": true, "minutes": minutes }) } else { json!({ "control": control, "minutes": minutes }) };
        self.json(self.http.post(self.url(&format!("/api/v1/browsers/{}/share", path_id(id)?))).json(&body)).await
    }

    pub async fn events(&self, id: &str) -> Result<Value> {
        let mut all = Vec::new();
        let mut after = json!(0);
        for _ in 0..10 {
            let after_s = match &after { Value::String(s) => s.clone(), v => v.to_string() };
            let v = self.json(self.http.get(self.url(&format!("/api/v1/browsers/{}/events", path_id(id)?))).query(&[("after", after_s.as_str()), ("limit", "500")])).await?;
            all.extend(v["events"].as_array().cloned().unwrap_or_default());
            match &v["next"] {
                Value::Null => break,
                n => after = n.clone(),
            }
        }
        Ok(json!(all))
    }

    /// The video's short-lived storage link. Not followed here: the key must not go to the storage host.
    pub async fn recording_link(&self, id: &str) -> Result<String> {
        let once = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(60)).build()?;
        let req = once.get(self.url(&format!("/api/v1/browsers/{}/recording", path_id(id)?)));
        let res = self.answer(req).await?;
        if let Some(to) = res.headers().get("location").and_then(|v| v.to_str().ok()) {
            let to = reqwest::Url::parse(&self.url("/")).and_then(|b| b.join(to)).map_err(|_| anyhow!("Clearcote gave no usable video link"))?;
            return web_link(to.as_str());
        }
        let v: Value = res.json().await.unwrap_or(Value::Null);
        web_link(v["url"].as_str().unwrap_or(""))
    }

    pub async fn profiles(&self) -> Result<Value> {
        let v = self.json(self.http.get(self.url("/api/v1/browsers/profiles"))).await?;
        Ok(match v {
            Value::Array(_) => v,
            v => v["profiles"].clone(),
        })
    }

    pub async fn profile_delete(&self, name: &str) -> Result<()> {
        check_login_name(name)?;
        self.json(self.http.delete(self.url(&format!("/api/v1/browsers/profiles/{name}")))).await.map(drop)
    }

    pub async fn import_cookies(&self, name: &str, cookies: &[Value], replace: bool) -> Result<Value> {
        check_login_name(name)?;
        if cookies.is_empty() {
            bail!("No cookies to copy");
        }
        if cookies.len() > 5000 {
            bail!("Clearcote takes at most 5,000 cookies in a cloud login; this has {}", cookies.len());
        }
        let body = json!({ "mode": if replace { "replace" } else { "merge" }, "cookies": cookies });
        self.json(self.http.put(self.url(&format!("/api/v1/browsers/profiles/{name}/cookies"))).json(&body)).await
    }

    pub async fn runs(&self) -> Result<Value> {
        let v = self.json(self.http.get(self.url("/api/v1/runs")).query(&[("limit", "100")])).await?;
        Ok(match v {
            Value::Array(_) => v,
            v => v["runs"].clone(),
        })
    }

    pub async fn run_create(&self, body: &Value) -> Result<Value> {
        self.json(self.http.post(self.url("/api/v1/runs")).json(body)).await
    }

    pub async fn run_get(&self, id: &str) -> Result<Value> {
        self.json(self.http.get(self.url(&format!("/api/v1/runs/{}", path_id(id)?)))).await
    }

    pub async fn run_cancel(&self, id: &str) -> Result<()> {
        self.json(self.http.delete(self.url(&format!("/api/v1/runs/{}", path_id(id)?)))).await.map(drop)
    }

    pub async fn handoff_done(&self, id: &str) -> Result<()> {
        self.json(self.http.post(self.url(&format!("/api/v1/browsers/{}/handoff/done", path_id(id)?))).json(&json!({}))).await.map(drop)
    }
}

const ENDED: &str = "has already ended";

/// The connection link in a create or reconnect answer.
fn connect_url(v: &Value) -> Result<String> {
    let url = v["connectUrl"].as_str().or(v["connect_url"].as_str()).unwrap_or("");
    if !(url.starts_with("wss://") || (cfg!(test) && url.starts_with("ws://"))) {
        bail!("Clearcote didn't give a connection for the browser");
    }
    Ok(url.to_string())
}

/// The live-screen link in Clearcote's answer, whatever the field is called: only a wss:// one.
fn link_in(v: &Value) -> Option<String> {
    let ok = |s: &str| s.starts_with("wss://") || (cfg!(test) && s.starts_with("ws://"));
    for key in ["viewUrl", "url", "wsUrl", "ws", "liveUrl", "websocketUrl", "connectUrl"] {
        if let Some(s) = v[key].as_str().filter(|s| ok(s)) {
            return Some(s.to_string());
        }
    }
    v.as_object()?.values().filter_map(Value::as_str).find(|s| ok(s)).map(String::from)
}

/// The API's https:// address as the WebSocket one.
fn ws_of(url: &str) -> String {
    if let Some(rest) = url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        url.to_string()
    }
}

/// Only a web link (a file:// one would open a file on this computer).
fn web_link(url: &str) -> Result<String> {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        Ok(url.to_string())
    } else {
        bail!("Clearcote gave no usable link")
    }
}

/// An id as it goes into an address: only what Clearcote's ids are made of, so it can't reach another path.
fn path_id(id: &str) -> Result<&str> {
    if id.is_empty() || id.len() > 100 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("That isn't a cloud browser Masq knows");
    }
    Ok(id)
}

fn reach_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "it didn't answer in time".into()
    } else if e.is_connect() {
        "no connection (check this computer's internet)".into()
    } else {
        e.without_url().to_string()
    }
}

/// Clearcote's refusal (`{error, code}`), in words a person can act on. Never carries the key (it only goes in a header).
pub fn failure(status: u16, body: &str) -> anyhow::Error {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let (said, code) = match &v["error"] {
        Value::Object(o) => (o.get("message").and_then(Value::as_str).unwrap_or(""), o.get("code").and_then(Value::as_str).or(v["code"].as_str()).unwrap_or("")),
        e => (e.as_str().or(v["message"].as_str()).unwrap_or(""), v["code"].as_str().unwrap_or("")),
    };
    let said: String = said.trim().chars().take(300).collect();
    let with = |base: &str| if said.is_empty() { base.to_string() } else { format!("{base} ({said})") };
    anyhow!(match (status, code) {
        (401, "INVALID_LINK") => "That link has expired. Open it again.".to_string(),
        (401, _) => "Clearcote didn't accept the API key. Check it in Settings → Licenses (a cloud key starts with cc_live_).".to_string(),
        (402, "INSUFFICIENT_BALANCE") | (402, "") =>
            "Your Clearcote balance is too low: a cloud browser needs €0.50 to start. Add money with Add Funds.".to_string(),
        (402, "CHALLENGE_LIMIT") => with("The paid challenge solver reached its spending limit"),
        (403, "SUSPENDED") => "Clearcote has suspended this account. Write to support@clearcotelabs.com.".to_string(),
        (403, "NOT_CONTROL") => "This live view can only watch. Take control first.".to_string(),
        (404, _) => "Clearcote doesn't have that any more.".to_string(),
        (409, "PROFILE_IN_USE") => "Another browser is saving to that cloud login right now. Wait for it to end.".to_string(),
        (409, "NOT_RUNNING") => "That browser isn't running.".to_string(),
        (409, "NOT_KEEPALIVE") => "Only a browser started with Keep running can be connected to again.".to_string(),
        (409, "NOT_READY") => "The video isn't ready yet. Try again in a minute.".to_string(),
        (409, "NO_HANDOFF") | (409, "HANDOFF_EXPIRED") => "Nobody is being asked to take over right now.".to_string(),
        (410, _) => format!("That browser {ENDED}."),
        (413, _) => "That's more than a cloud login holds (3.5 MB). Copy the cookies of fewer sites.".to_string(),
        (422, c) if c.starts_with("GEO") => with("The location doesn't fit the proxy's IP, so Clearcote didn't start it (no charge)"),
        (429, "CONCURRENCY_LIMIT") => "You have as many cloud browsers running as Clearcote allows (75). Stop one first.".to_string(),
        (429, _) => "Clearcote is getting too many requests. Try again in a moment.".to_string(),
        (503, "NO_CAPACITY") | (503, "NO_WORKER") => "Clearcote has no free browser right now. Try again in a few seconds.".to_string(),
        (_, _) if said.is_empty() => format!("Clearcote answered with error {status}."),
        _ => format!("Clearcote: {said}"),
    })
}

pub(crate) fn check_key(key: &str) -> Result<String> {
    let key = key.trim();
    if key.starts_with("cc_lic_") {
        bail!("That's a Clearcote license key. Cloud browsers need an API key: make one at clearcotelabs.com under Dashboard → API keys (it starts with cc_live_).");
    }
    if key.chars().any(char::is_whitespace) {
        bail!("A Clearcote API key has no spaces in it");
    }
    Ok(key.to_string())
}

// ── held browsers and the live screen ──────────────────────────────────────────────────────────────

/// What a held browser's connection is asked to do.
enum Ask {
    /// One CDP request of the core's own.
    Call(String, Value, oneshot::Sender<Result<Value>>),
    /// A flow's runner came in through relay `n`: the browser's events, and the answers to what it sends, go to it.
    Join(u64, mpsc::UnboundedSender<String>),
    /// A CDP message from relay `n`'s runner, passed on.
    Up(u64, Value),
    /// Relay `n`'s runner left.
    Leave(u64),
}

/// A browser Masq started and stays connected to.
struct Held {
    calls: mpsc::UnboundedSender<Ask>,
    keep_alive: bool,
    connected: bool,
    /// The API key it was started (or picked up) with: the one that can end it, whatever Settings holds by then.
    key: String,
    task: tokio::task::JoinHandle<()>,
}

/// The live screen of one browser, while its page shows.
struct Live {
    out: mpsc::UnboundedSender<Message>,
    generation: u64,
    task: tokio::task::JoinHandle<()>,
}

/// A flow's way into a held browser (`Core::cloud_relay`): its runner connects to `url`. Dropped, it closes.
pub(crate) struct Relay {
    pub url: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Tells the hold its relay's runner has gone, however the relay ended (closed, failed or aborted).
struct Leave(mpsc::UnboundedSender<Ask>, u64);

impl Drop for Leave {
    fn drop(&mut self) {
        let _ = self.0.send(Ask::Leave(self.1));
    }
}

#[derive(Default)]
pub struct CloudState {
    held: Mutex<HashMap<String, Held>>,
    live: Mutex<HashMap<String, Live>>,
    /// The live screen being opened for each browser (its generation), while it waits for the screen to come up:
    /// closing it, or opening another, takes it away, and it gives up.
    opening: Mutex<HashMap<String, u64>>,
    /// Held by the one connecting again to a browser: a second asker (its page and a flow at once) waits and finds
    /// it held, instead of opening a second connection that pushes out the first.
    attaching: tokio::sync::Mutex<()>,
    next: AtomicU64,
}

/// Clearcote's "not running" for a browser's screen: the browser is still starting, or no client is connected to it
/// yet (the screen shows only then).
#[derive(Debug)]
struct NotYet;

impl std::fmt::Display for NotYet {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The cloud browser's screen didn't come up. Try Show It Again in a moment.")
    }
}

impl std::error::Error for NotYet {}

/// Clearcote turned a connection away, with this HTTP status.
#[derive(Debug)]
struct Refused(u16);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.0 {
            401 => f.write_str("The connection link expired before Masq could use it. Try again."),
            409 => f.write_str("Something else is connected to this browser already."),
            503 => f.write_str("Clearcote couldn't start the browser just now (its servers said they were busy). Start it again in a moment."),
            s => write!(f, "Clearcote refused the connection (error {s})"),
        }
    }
}

impl std::error::Error for Refused {}

/// A browser's status says it is over.
fn over(session: &Value) -> bool {
    matches!(session["status"].as_str().unwrap_or("").to_ascii_lowercase().as_str(),
             "ended" | "stopped" | "closed" | "expired" | "failed" | "error" | "crashed" | "terminated")
}

/// A whole page's picture or text comes as one CDP answer, larger than a WebSocket allows by default (16 MiB a
/// frame): as much room as Playwright's own connection to a browser gives.
fn roomy() -> tokio_tungstenite::tungstenite::protocol::WebSocketConfig {
    tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(256 << 20)).max_frame_size(Some(256 << 20))
}

/// Opens a WebSocket: to a link as given, or to the API's own address with the key in the handshake.
async fn open_socket(at: &str, key: Option<&str>) -> Result<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>> {
    let mut req = at.into_client_request().map_err(|_| anyhow!("Clearcote gave a connection Masq can't open"))?;
    if let Some(key) = key {
        req.headers_mut().insert("Authorization", format!("Bearer {key}").parse().map_err(|_| anyhow!("The API key has characters it can't have"))?);
    }
    let (ws, _) = tokio::time::timeout(CONNECT_PATIENCE, tokio_tungstenite::connect_async_with_config(req, Some(roomy()), false))
        .await
        .map_err(|_| anyhow!("The cloud browser didn't answer in time"))?
        .map_err(|e| match e {
            tokio_tungstenite::tungstenite::Error::Http(r) => Refused(r.status().as_u16()).into(),
            other => anyhow!("Couldn't connect to the cloud browser: {other}"),
        })?;
    Ok(ws)
}

impl Core {
    pub(crate) fn cloud_key(&self) -> Result<String> {
        let key = self.settings()?.clearcote_api_key;
        if key.trim().is_empty() {
            bail!("Add your Clearcote API key in Settings → Licenses to use cloud browsers.");
        }
        Ok(key)
    }

    /// The account's browsers (`{balanceEur, sessions}`), each with `masq_held` when Masq is connected to it.
    pub async fn cloud_list(&self) -> Result<Value> {
        let key = self.cloud_key()?;
        let mut v = Client { http: &self.http, base: api_base(), key: &key }.list().await?;
        let held = self.cloud.held.lock().unwrap();
        if let Some(list) = v["sessions"].as_array_mut() {
            for s in list {
                if let Some(h) = s["id"].as_str().and_then(|id| held.get(id)) {
                    s["masq_held"] = json!(if h.connected { "connected" } else { "connecting" });
                }
            }
        }
        Ok(v)
    }

    pub async fn cloud_get(&self, id: &str) -> Result<Value> {
        let key = self.cloud_key()?;
        let mut v = Client { http: &self.http, base: api_base(), key: &key }.get(id).await?;
        if let Some(h) = self.cloud.held.lock().unwrap().get(id) {
            v["masq_held"] = json!(if h.connected { "connected" } else { "connecting" });
        }
        Ok(v)
    }

    /// Starts browsers as the sheet asked, and holds each. Answers with what Clearcote made, at once: each browser
    /// connects in the background and a `cloud-changed` event says when it is up (or why it isn't).
    pub async fn cloud_create(self: &std::sync::Arc<Self>, new: NewBrowser) -> Result<Vec<Value>> {
        let key = self.cloud_key()?;
        let count = new.count.unwrap_or(1);
        if !(1..=MAX_AT_ONCE).contains(&count) {
            bail!("Start 1 to {MAX_AT_ONCE} browsers at a time");
        }
        let proxy = match new.proxy_id.as_deref().filter(|id| !id.is_empty()) {
            Some(id) => Some(proxy_of(&self.with_db(|c| proxies::get(c, id))?.address)?),
            None => None,
        };
        // All checked before the first is started: a mistake doesn't leave half of them running.
        let bodies: Vec<Value> = (1..=count).map(|n| browser_body(&new, proxy.clone(), n)).collect::<Result<_>>()?;
        let client = Client { http: &self.http, base: api_base(), key: &key };
        let mut made = Vec::new();
        for body in bodies {
            let created = match client.create(&body).await {
                Ok(c) => c,
                Err(e) if made.is_empty() => return Err(e),
                Err(e) => {
                    (self.notify)("cloud-notice", json!({ "error": true, "text": format!("Started {} of {count}: {e:#}", made.len()) }));
                    break;
                }
            };
            let id = created["id"].as_str().unwrap_or("").to_string();
            path_id(&id)?;
            self.cloud_remember(&id, &body);
            let url = connect_url(&created)?;
            self.cloud_hold(&id, url, new.keep_running, new.idle_minutes.is_some(), key.clone(), Some((body, RELAUNCHES)));
            made.push(created);
        }
        Ok(made)
    }

    /// Notes what Clearcote was asked for that it doesn't tell again (its browser view has no options): whether its
    /// own box clicker is on, which a flow's Solve captcha needs to know (`cloud_box_clicks`).
    fn cloud_remember(&self, id: &str, body: &Value) {
        let dir = self.paths.state.join("cloud").join(id);
        let facts = json!({ "solveCheckboxes": body.get("solveCheckboxes") != Some(&json!(false)) });
        if std::fs::create_dir_all(&dir).is_ok() {
            let _ = std::fs::write(dir.join("clearcote.json"), facts.to_string());
        }
    }

    /// Whether Clearcote clicks "verify you are human" boxes in this browser by itself: Some(false) only for one Masq
    /// started with that off. None: not known (started elsewhere, or by an older Masq), which is Clearcote's default, on.
    pub(crate) fn cloud_box_clicks(&self, id: &str) -> Option<bool> {
        let text = std::fs::read_to_string(self.paths.state.join("cloud").join(id).join("clearcote.json")).ok()?;
        serde_json::from_str::<Value>(&text).ok()?.get("solveCheckboxes")?.as_bool()
    }

    /// Connects to a browser and keeps it awake for as long as Masq is open. `relaunch` is what it was started with,
    /// and how many more times it may be started again if Clearcote's own launch of it fails.
    /// `idle_limit`: it was started with "Ends unused". Masq then keeps it awake only while it is in use (its live
    /// screen is open, or a flow drives it), so Clearcote's own idle limit can end it when nobody is; without one, an
    /// unwatched browser would end at Clearcote's default of 5 minutes, which "Ends after" alone doesn't ask for.
    fn cloud_hold(self: &std::sync::Arc<Self>, id: &str, connect: String, keep_alive: bool, idle_limit: bool, key: String, relaunch: Option<(Value, u8)>) {
        let (calls, mut incoming) = mpsc::unbounded_channel::<Ask>();
        let core = std::sync::Arc::downgrade(self);
        let sid = id.to_string();
        // Started here, or one that was running already (Keep running) and is only being connected to again.
        let started_here = relaunch.is_some();
        let held_key = key.clone();
        // Locked until it is registered: the task looks itself up once it is connected.
        let mut held = self.cloud.held.lock().unwrap();
        let task = tokio::spawn(async move {
            let ended = |why: Option<String>| {
                if let Some(core) = core.upgrade() {
                    core.cloud.held.lock().unwrap().remove(&sid);
                    (core.notify)("cloud-changed", json!({ "id": sid, "error": why }));
                }
            };
            let ws = match open_socket(&connect, None).await {
                Ok(ws) => ws,
                Err(e) => {
                    let Some(core) = core.upgrade() else { return };
                    let client = Client { http: &core.http, base: api_base(), key: &key };
                    // Clearcote's own launch failed (it happens: "launch_failed", nothing billed): the same browser
                    // again, a new one in its place, which the page follows.
                    if let Some((body, left)) = relaunch.filter(|(_, left)| *left > 0) {
                        let failed = client.get(&sid).await.is_ok_and(|s| s["endReason"].as_str() == Some("launch_failed"));
                        if failed {
                            match client.create(&body).await {
                                Ok(created) => {
                                    if let (Some(new_id), Ok(url)) = (created["id"].as_str().filter(|i| path_id(i).is_ok()), connect_url(&created)) {
                                        core.cloud_remember(new_id, &body);
                                        core.cloud.held.lock().unwrap().remove(&sid);
                                        core.cloud_hold(new_id, url, keep_alive, idle_limit, key.clone(), Some((body, left - 1)));
                                        (core.notify)("cloud-changed", json!({ "id": sid, "replaced_by": created }));
                                        return;
                                    }
                                }
                                Err(again) => return ended(Some(format!("{e:#} Starting it again didn't work either: {again:#}"))),
                            }
                        }
                    }
                    if !started_here {
                        // It was running before Masq asked, and goes on: only Masq's connection to it failed.
                        core.cloud.held.lock().unwrap().remove(&sid);
                        (core.notify)("cloud-changed", json!({ "id": sid, "error": format!("{e:#}"), "attach": true }));
                        return;
                    }
                    // Not connected, it would sit there billed until it timed out: stop it.
                    let _ = client.stop(&sid).await;
                    return ended(Some(format!("{e:#}")));
                }
            };
            if let Some(core) = core.upgrade() {
                if let Some(h) = core.cloud.held.lock().unwrap().get_mut(&sid) {
                    h.connected = true;
                }
                (core.notify)("cloud-changed", json!({ "id": sid }));
            }
            let (mut tx, mut rx) = ws.split();
            let mut waiting: HashMap<u64, oneshot::Sender<Result<Value>>> = HashMap::new();
            let mut n: u64 = 0;
            // A flow's runner driving it through a relay: which relay, where its messages go, the ids its requests
            // had (by the ids they went up with), and the page sessions it attached to.
            let mut runner: Option<(u64, mpsc::UnboundedSender<String>)> = None;
            let mut routed: HashMap<u64, Value> = HashMap::new();
            let mut sessions: HashSet<String> = HashSet::new();
            let mut awake = tokio::time::interval(KEEP_AWAKE);
            awake.tick().await;
            loop {
                tokio::select! {
                    _ = awake.tick() => {
                        // Unused (no flow, no live screen): left to Clearcote's idle limit, which counts from the last
                        // command it got. Watching the live screen counts as using it, though nothing is pressed.
                        if idle_limit && runner.is_none() && !core.upgrade().is_some_and(|c| c.cloud.live.lock().unwrap().contains_key(&sid)) {
                            continue;
                        }
                        n += 1;
                        if tx.send(Message::text(json!({ "id": n, "method": "Browser.getVersion" }).to_string())).await.is_err() { break }
                    }
                    ask = incoming.recv() => match ask {
                        None => break,
                        Some(Ask::Call(method, params, reply)) => {
                            n += 1;
                            let msg = json!({ "id": n, "method": method, "params": params }).to_string();
                            if tx.send(Message::text(msg)).await.is_err() {
                                let _ = reply.send(Err(anyhow!("The connection to the cloud browser closed")));
                                break;
                            }
                            waiting.insert(n, reply);
                        }
                        Some(Ask::Join(r, to)) => {
                            runner = Some((r, to));
                            routed.clear();
                            sessions.clear();
                        }
                        Some(Ask::Up(r, mut v)) => {
                            let Some((_, to)) = runner.as_ref().filter(|(at, _)| *at == r) else { continue };
                            // Ending the browser is the core's to do (a Close the browser step asks it): to the
                            // runner it is done, and the browser goes on.
                            if v["method"] == "Browser.close" {
                                let _ = to.send(json!({ "id": v["id"], "result": {} }).to_string());
                                continue;
                            }
                            n += 1;
                            routed.insert(n, v["id"].take());
                            v["id"] = json!(n);
                            if tx.send(Message::text(v.to_string())).await.is_err() { break }
                        }
                        Some(Ask::Leave(r)) => {
                            if runner.as_ref().map(|(at, _)| *at) != Some(r) { continue }
                            runner = None;
                            routed.clear();
                            // What it set up on this connection outlives it: tabs opened from now on would wait for
                            // it to let them start, and its pages would go on sending it their events.
                            let mut undo = vec![
                                json!({ "method": "Target.setAutoAttach", "params": { "autoAttach": false, "waitForDebuggerOnStart": false, "flatten": true } }),
                                json!({ "method": "Target.setDiscoverTargets", "params": { "discover": false } }),
                            ];
                            undo.extend(sessions.drain().map(|sid| json!({ "method": "Target.detachFromTarget", "params": { "sessionId": sid } })));
                            for mut m in undo {
                                n += 1;
                                m["id"] = json!(n);
                                let _ = tx.send(Message::text(m.to_string())).await;
                            }
                        }
                    },
                    msg = rx.next() => match msg {
                        Some(Ok(Message::Text(t))) => {
                            let v: Value = serde_json::from_str(t.as_str()).unwrap_or(Value::Null);
                            if let Some(i) = v["id"].as_u64() {
                                if let Some(reply) = waiting.remove(&i) {
                                    let _ = reply.send(if v["error"].is_null() { Ok(v["result"].clone()) }
                                                       else { Err(anyhow!("The browser said: {}", v["error"]["message"].as_str().unwrap_or("no"))) });
                                } else if let (Some(theirs), Some((_, to))) = (routed.remove(&i), runner.as_ref()) {
                                    let mut v = v;
                                    v["id"] = theirs;
                                    let _ = to.send(v.to_string());
                                }
                            } else if let Some((_, to)) = runner.as_ref() {
                                // An event: the core asks for none, so every one is the runner's.
                                let sid = || v["params"]["sessionId"].as_str().map(String::from);
                                match v["method"].as_str() {
                                    Some("Target.attachedToTarget") => sessions.extend(sid()),
                                    Some("Target.detachedFromTarget") => { if let Some(id) = sid() { sessions.remove(&id); } }
                                    _ => {}
                                }
                                let _ = to.send(t.as_str().to_string());
                            }
                        }
                        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                        _ => {}
                    }
                }
            }
            for (_, reply) in waiting {
                let _ = reply.send(Err(anyhow!("The cloud browser ended")));
            }
            ended(None);
        });
        let old = held.insert(id.to_string(), Held { calls, keep_alive, connected: false, key: held_key, task });
        if let Some(old) = old {
            old.task.abort();
        }
    }

    /// Connects again to a browser started with Keep running (after Masq was closed).
    pub async fn cloud_attach(self: &std::sync::Arc<Self>, id: &str) -> Result<()> {
        let _one = self.cloud.attaching.lock().await;
        if self.cloud.held.lock().unwrap().contains_key(id) {
            return Ok(());
        }
        let key = self.cloud_key()?;
        let url = Client { http: &self.http, base: api_base(), key: &key }.reconnect(id).await?;
        // How long it may sit unused isn't kept: held awake, as before Masq closed.
        self.cloud_hold(id, url, true, false, key, None);
        Ok(())
    }

    /// One CDP request through the browser's held connection.
    async fn cloud_cdp(&self, id: &str, method: &str, params: Value) -> Result<Value> {
        let (reply, answer) = oneshot::channel();
        {
            let held = self.cloud.held.lock().unwrap();
            let h = held.get(id).filter(|h| h.connected).ok_or_else(|| anyhow!("Masq isn't connected to this browser (it was started elsewhere, or is still starting)"))?;
            h.calls.send(Ask::Call(method.to_string(), params, reply)).map_err(|_| anyhow!("The cloud browser ended"))?;
        }
        tokio::time::timeout(CDP_PATIENCE, answer).await.map_err(|_| anyhow!("The cloud browser didn't answer in time"))?
            .map_err(|_| anyhow!("The cloud browser ended"))?
    }

    /// Waits until Masq holds a browser and is connected to it, for a flow to run on: one started with Keep running
    /// that Masq isn't connected to (Masq was closed since) is picked up again.
    pub(crate) async fn cloud_ready(self: &std::sync::Arc<Self>, id: &str) -> Result<()> {
        path_id(id)?;
        if !self.cloud.held.lock().unwrap().contains_key(id) {
            self.cloud_attach(id).await.map_err(|e| {
                anyhow!("Masq can't connect to this cloud browser: {e:#}. Flows run on cloud browsers started from Masq, or started anywhere with Keep running.")
            })?;
        }
        let until = tokio::time::Instant::now() + CONNECT_PATIENCE + Duration::from_secs(5);
        loop {
            match self.cloud.held.lock().unwrap().get(id).map(|h| h.connected) {
                Some(true) => return Ok(()),
                Some(false) => {}
                None => bail!("The cloud browser ended before the flow could start"),
            }
            if tokio::time::Instant::now() > until {
                bail!("The cloud browser didn't answer in time");
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }

    /// Opens a door for a flow's runner into a held browser: `ws://127.0.0.1:<port>/<secret>`, which Playwright
    /// connects to as it would to any browser. What the runner sends goes through Masq's own connection, so the
    /// browser goes on (and stays held) when the runner leaves. One connection; closed when the relay is dropped,
    /// and when the browser ends.
    pub(crate) async fn cloud_relay(&self, id: &str) -> Result<Relay> {
        use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
        use tokio_tungstenite::tungstenite::http::StatusCode;
        let calls = {
            let held = self.cloud.held.lock().unwrap();
            held.get(id).filter(|h| h.connected).map(|h| h.calls.clone()).ok_or_else(|| anyhow!("Masq isn't connected to this cloud browser"))?
        };
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.context("Couldn't open a local connection for the flow")?;
        let port = listener.local_addr()?.port();
        let path = format!("/{}", uuid::Uuid::new_v4().simple());
        let url = format!("ws://127.0.0.1:{port}{path}");
        let r = self.cloud.next.fetch_add(1, Ordering::Relaxed);
        let task = tokio::spawn(async move {
            // Only the runner was given the path. A web page can't reach it either: browsers send an Origin, and
            // Playwright doesn't.
            let ws = loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                #[allow(clippy::result_large_err)] // tungstenite's handshake callback is this shape
                let door = |req: &Request, resp: Response| -> std::result::Result<Response, ErrorResponse> {
                    if req.uri().path() == path && !req.headers().contains_key("origin") {
                        return Ok(resp);
                    }
                    let mut no = ErrorResponse::new(None);
                    *no.status_mut() = StatusCode::NOT_FOUND;
                    Err(no)
                };
                if let Ok(ws) = tokio_tungstenite::accept_hdr_async_with_config(stream, door, Some(roomy())).await {
                    break ws;
                }
            };
            drop(listener);
            let (to_runner, mut down) = mpsc::unbounded_channel::<String>();
            if calls.send(Ask::Join(r, to_runner)).is_err() {
                return;
            }
            let _leave = Leave(calls.clone(), r);
            let (mut tx, mut rx) = ws.split();
            loop {
                tokio::select! {
                    out = down.recv() => match out {
                        Some(t) => if tx.send(Message::text(t)).await.is_err() { break },
                        None => break, // the browser ended
                    },
                    msg = rx.next() => match msg {
                        Some(Ok(Message::Text(t))) => {
                            if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) {
                                if calls.send(Ask::Up(r, v)).is_err() { break }
                            }
                        }
                        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                        _ => {}
                    }
                }
            }
            let _ = tx.close().await;
        });
        Ok(Relay { url, task })
    }

    pub async fn cloud_stop(&self, id: &str) -> Result<()> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.stop(id).await?;
        if let Some(h) = self.cloud.held.lock().unwrap().remove(id) {
            h.task.abort();
        }
        self.cloud_live_stop(id);
        Ok(())
    }

    pub async fn cloud_label(&self, id: &str, name: &str) -> Result<Value> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.label(id, name).await
    }

    /// Opens the live screen of a browser: its pictures come as `cloud-frame` events (`{id, generation, jpeg}`), what
    /// it shows as `cloud-live` (`{id, generation, info}`), and `cloud-live-ended` when it closes. Answers whether the
    /// person may drive it (`interactive`).
    pub async fn cloud_live_start(self: &std::sync::Arc<Self>, id: &str, control: bool) -> Result<Value> {
        let key = self.cloud_key()?;
        path_id(id)?;
        self.cloud_live_stop(id);
        let generation = self.cloud.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.cloud.opening.lock().unwrap().insert(id.to_string(), generation);
        let wanted = || self.cloud.opening.lock().unwrap().get(id) == Some(&generation);
        let forget = || {
            let mut opening = self.cloud.opening.lock().unwrap();
            if opening.get(id) == Some(&generation) {
                opening.remove(id);
            }
        };
        let client = Client { http: &self.http, base: api_base(), key: &key };
        let since = tokio::time::Instant::now();
        // A browser that has just started shows its screen only once Masq's hold is connected to it: until then,
        // Clearcote says it isn't running, and the screen waits (while the browser is still on, and still wanted).
        let (ws, interactive) = loop {
            let tried = async {
                let (at, interactive) = client.live(id, control).await?;
                let ws = match &at {
                    LiveAt::Link(url) => open_socket(url, None).await,
                    LiveAt::Direct(url) => open_socket(url, Some(&key)).await,
                };
                // The screen's socket says 404 ("session is not running") until the browser's screen is up.
                let ws = ws.map_err(|e| if e.downcast_ref::<Refused>().is_some_and(|r| r.0 == 404) { NotYet.into() } else { e })?;
                Ok::<_, anyhow::Error>((ws, interactive))
            }
            .await;
            match tried {
                Ok(got) => break got,
                Err(e) if e.is::<NotYet>() && since.elapsed() < SCREEN_PATIENCE && wanted() => {
                    if client.get(id).await.is_ok_and(|s| over(&s)) {
                        forget();
                        bail!("That browser {ENDED}.");
                    }
                    tokio::time::sleep(Duration::from_millis(if cfg!(test) { 50 } else { 1500 })).await;
                    if !wanted() {
                        bail!("The live screen was closed");
                    }
                }
                Err(e) => {
                    forget();
                    return Err(e);
                }
            }
        };
        let (out, mut outgoing) = mpsc::unbounded_channel::<Message>();
        let (mut tx, mut rx) = ws.split();
        let core = std::sync::Arc::downgrade(self);
        let sid = id.to_string();
        let mut lives = self.cloud.live.lock().unwrap();
        // Closed, or opened again, while it connected: this one isn't wanted (its socket closes as it goes).
        {
            let mut opening = self.cloud.opening.lock().unwrap();
            if opening.get(id) != Some(&generation) {
                bail!("The live screen was closed");
            }
            opening.remove(id);
        }
        let task = tokio::spawn(async move {
            let notify = |name: &str, payload: Value| {
                if let Some(core) = core.upgrade() {
                    (core.notify)(name, payload);
                }
            };
            let why = loop {
                tokio::select! {
                    m = outgoing.recv() => match m {
                        Some(m) => if tx.send(m).await.is_err() { break "The live connection closed".to_string() },
                        None => { let _ = tx.close().await; return; }
                    },
                    m = rx.next() => match m {
                        Some(Ok(Message::Binary(b))) => notify("cloud-frame", json!({ "id": sid, "generation": generation,
                            "jpeg": base64::engine::general_purpose::STANDARD.encode(&b) })),
                        Some(Ok(Message::Text(t))) => {
                            let info: Value = serde_json::from_str(t.as_str()).unwrap_or(Value::Null);
                            notify("cloud-live", json!({ "id": sid, "generation": generation, "info": info }));
                        }
                        Some(Ok(Message::Close(frame))) => break frame.map(|f| f.reason.to_string()).filter(|r| !r.is_empty()).unwrap_or_else(|| "The browser ended".into()),
                        None => break "The browser ended".into(),
                        Some(Err(e)) => break format!("The live connection dropped: {e}"),
                        _ => {}
                    }
                }
            };
            if let Some(core) = core.upgrade() {
                let mut live = core.cloud.live.lock().unwrap();
                if live.get(&sid).map(|l| l.generation) == Some(generation) {
                    live.remove(&sid);
                }
            }
            notify("cloud-live-ended", json!({ "id": sid, "generation": generation, "reason": why }));
        });
        lives.insert(id.to_string(), Live { out, generation, task });
        drop(lives);
        Ok(json!({ "generation": generation, "interactive": interactive }))
    }

    /// The person's mouse, keys, pasted text or navigation, to the live screen.
    pub fn cloud_live_send(&self, id: &str, msgs: &[Value]) -> Result<()> {
        let checked: Vec<Value> = msgs.iter().map(live_message).collect::<Result<_>>()?;
        let live = self.cloud.live.lock().unwrap();
        let l = live.get(id).ok_or_else(|| anyhow!("The live screen isn't open"))?;
        for m in checked {
            l.out.send(Message::text(m.to_string())).map_err(|_| anyhow!("The live connection closed"))?;
        }
        Ok(())
    }

    pub fn cloud_live_stop(&self, id: &str) {
        self.cloud.opening.lock().unwrap().remove(id);
        if let Some(l) = self.cloud.live.lock().unwrap().remove(id) {
            drop(l.out); // the task closes the socket once its queue is done
            let task = l.task;
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                task.abort();
            });
        }
    }

    /// The browser's tabs, through the held connection: `[{id, title, url}]`.
    pub async fn cloud_tabs(&self, id: &str) -> Result<Value> {
        let v = self.cloud_cdp(id, "Target.getTargets", json!({})).await?;
        let tabs: Vec<Value> = v["targetInfos"].as_array().into_iter().flatten()
            .filter(|t| t["type"] == "page")
            .map(|t| json!({ "id": t["targetId"], "title": t["title"], "url": t["url"] }))
            .collect();
        Ok(json!(tabs))
    }

    /// Opens, brings forward or closes a tab.
    pub async fn cloud_tab(&self, id: &str, op: &str, tab: &str, url: &str) -> Result<()> {
        match op {
            "new" => {
                let url = if url.trim().is_empty() { "about:blank".to_string() } else { web_address(url)? };
                self.cloud_cdp(id, "Target.createTarget", json!({ "url": url })).await?;
            }
            "show" => {
                self.cloud_cdp(id, "Target.activateTarget", json!({ "targetId": tab })).await?;
            }
            "close" => {
                self.cloud_cdp(id, "Target.closeTarget", json!({ "targetId": tab })).await?;
            }
            _ => bail!("Masq doesn't know the tab action “{op}”"),
        }
        Ok(())
    }

    pub async fn cloud_share(&self, id: &str, control: bool, minutes: u32, recording: bool) -> Result<Value> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.share(id, control, minutes, recording).await
    }

    pub async fn cloud_events(&self, id: &str) -> Result<Value> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.events(id).await
    }

    /// Saves the browser's video to `path`. The storage link is fetched without the key.
    pub async fn cloud_save_recording(&self, id: &str, path: &str) -> Result<u64> {
        let key = self.cloud_key()?;
        let link = Client { http: &self.http, base: api_base(), key: &key }.recording_link(id).await?;
        let mut res = reqwest::Client::builder().timeout(Duration::from_secs(600)).build()?.get(&link).send().await
            .map_err(|e| anyhow!("Couldn't download the video: {}", reach_error(e)))?;
        if !res.status().is_success() {
            bail!("Couldn't download the video (error {})", res.status().as_u16());
        }
        let part = format!("{path}.part");
        let mut file = tokio::fs::File::create(&part).await.with_context(|| format!("Couldn't write {path}"))?;
        let mut total = 0u64;
        use tokio::io::AsyncWriteExt;
        let result: Result<()> = async {
            while let Some(chunk) = res.chunk().await.map_err(|e| anyhow!("The download stopped: {}", reach_error(e)))? {
                total += chunk.len() as u64;
                file.write_all(&chunk).await?;
            }
            file.flush().await?;
            Ok(())
        }.await;
        drop(file);
        if let Err(e) = result {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(e);
        }
        tokio::fs::rename(&part, path).await?;
        Ok(total)
    }

    pub async fn cloud_profiles(&self) -> Result<Value> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.profiles().await
    }

    pub async fn cloud_profile_delete(&self, name: &str) -> Result<()> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.profile_delete(name).await
    }

    /// Copies sign-ins into a cloud login: from a Masq profile (its cookies, read as an export reads them) or from a
    /// cookie file. `sites` narrows them to those sites' cookies; empty: all.
    pub async fn cloud_import_cookies(&self, name: &str, profile_id: Option<String>, file: Option<String>, sites: Vec<String>, replace: bool) -> Result<Value> {
        let key = self.cloud_key()?;
        check_login_name(name)?;
        let text = match (profile_id.filter(|p| !p.is_empty()), file.filter(|f| !f.is_empty())) {
            (Some(p), None) => self.cookies(&p, "cookies_export", json!({ "format": "json" })).await?.as_str().unwrap_or("[]").to_string(),
            (None, Some(f)) => std::fs::read_to_string(&f).with_context(|| format!("Couldn't read {f}"))?,
            _ => bail!("Choose a profile or a cookie file to copy from"),
        };
        let sites: Vec<String> = sites.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        let cookies: Vec<Value> = cookies_from(&text)?.into_iter().filter(|c| sites.is_empty() || cookie_for(c, &sites)).collect();
        if cookies.is_empty() {
            bail!(if sites.is_empty() { "There are no cookies to copy".to_string() } else { format!("There are no cookies for {}", sites.join(", ")) });
        }
        Client { http: &self.http, base: api_base(), key: &key }.import_cookies(name, &cookies, replace).await
    }

    /// Copies a running cloud browser's cookies into a Masq profile.
    pub async fn cloud_cookies_to_profile(&self, id: &str, profile_id: &str) -> Result<Value> {
        let v = self.cloud_cdp(id, "Storage.getCookies", json!({})).await?;
        let cookies = v["cookies"].as_array().cloned().unwrap_or_default();
        if cookies.is_empty() {
            bail!("The cloud browser has no cookies yet");
        }
        self.cookies(profile_id, "cookies_import", json!({ "data": Value::Array(cookies).to_string() })).await
    }

    pub async fn cloud_runs(&self) -> Result<Value> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.runs().await
    }

    pub async fn cloud_run_create(&self, new: NewRun) -> Result<Value> {
        let key = self.cloud_key()?;
        let body = run_body(&new)?;
        Client { http: &self.http, base: api_base(), key: &key }.run_create(&body).await
    }

    pub async fn cloud_run_get(&self, id: &str) -> Result<Value> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.run_get(id).await
    }

    pub async fn cloud_run_cancel(&self, id: &str) -> Result<()> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.run_cancel(id).await
    }

    pub async fn cloud_handoff_done(&self, id: &str) -> Result<()> {
        let key = self.cloud_key()?;
        Client { http: &self.http, base: api_base(), key: &key }.handoff_done(id).await
    }

    /// When Masq closes, or its Clearcote API key changes: the browsers it holds end with it (but for Keep running
    /// ones), said out loud rather than left for Clearcote to notice the connection went. Each with the key it was
    /// started with, which Settings may no longer hold.
    pub async fn cloud_quit(&self) {
        let ending: Vec<(String, String)> = {
            let mut held = self.cloud.held.lock().unwrap();
            held.drain()
                .filter_map(|(id, h)| {
                    h.task.abort();
                    (!h.keep_alive).then_some((id, h.key))
                })
                .collect()
        };
        for (_, l) in self.cloud.live.lock().unwrap().drain() {
            l.task.abort();
        }
        let stops = ending.iter().map(|(id, key)| async move { Client { http: &self.http, base: api_base(), key }.stop(id).await });
        let _ = tokio::time::timeout(QUIT_WAIT, futures_util::future::join_all(stops)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::ws::{Message as AxMessage, WebSocketUpgrade};
    use axum::extract::{Path, Query, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::IntoResponse;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use std::sync::Arc;

    const KEY: &str = "cc_live_test_123";
    type Seen = Arc<Mutex<Vec<(String, Value)>>>;

    fn authed(h: &HeaderMap) -> bool {
        h.get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {KEY}"))
    }

    #[derive(Clone)]
    struct Fake {
        seen: Seen,
        base: Arc<Mutex<String>>,
    }

    async fn fake() -> (String, Seen) {
        let seen: Seen = Arc::default();
        let base: Arc<Mutex<String>> = Arc::default();
        let app = Router::new()
            .route("/api/v1/browsers", get(|h: HeaderMap| async move {
                if !authed(&h) {
                    return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "invalid API key" })));
                }
                (StatusCode::OK, Json(json!({ "balanceEur": 4.62, "sessions": [{ "id": "bs_a1", "status": "running" }, { "id": "bs_b2", "status": "ended" }] })))
            }).post(|State(f): State<Fake>, Json(body): Json<Value>| async move {
                f.seen.lock().unwrap().push(("create".into(), body.clone()));
                if body["note"] == "broke" {
                    return (StatusCode::PAYMENT_REQUIRED, Json(json!({ "error": "balance below €0.50", "code": "INSUFFICIENT_BALANCE" })));
                }
                let n = f.seen.lock().unwrap().len();
                let base = f.base.lock().unwrap().clone();
                // As Clearcote's launch now and then fails: the first browser named "flaky" can't be connected to.
                let flaky = body["note"] == "flaky" && f.seen.lock().unwrap().iter().filter(|s| s.0 == "create" && s.1["note"] == "flaky").count() == 1;
                if flaky {
                    return (StatusCode::CREATED, Json(json!({ "id": "bs_flaky1", "connectUrl": format!("{}/dead", base.replace("http://", "ws://")), "expiresAt": "x" })));
                }
                (StatusCode::CREATED, Json(json!({ "id": format!("bs_n{n}"), "connectUrl": format!("{}/cdp?token=t", base.replace("http://", "ws://")),
                    "expiresAt": "x", "pricing": { "eurPerGb": 1, "eurPerHour": 0 } })))
            }))
            .route("/api/v1/browsers/{id}", get(|Path(id): Path<String>| async move {
                if id == "gone" { return (StatusCode::GONE, Json(json!({ "error": "ended", "code": "ENDED" }))); }
                if id == "over" { return (StatusCode::OK, Json(json!({ "id": id, "status": "ended" }))); }
                if id == "bs_flaky1" { return (StatusCode::OK, Json(json!({ "id": id, "status": "ended", "endReason": "launch_failed" }))); }
                (StatusCode::OK, Json(json!({ "id": id, "status": "running", "costEur": 0.01 })))
            }).delete(|State(f): State<Fake>, Path(id): Path<String>| async move {
                f.seen.lock().unwrap().push((format!("stop {id}"), Value::Null));
                if id == "gone" { return (StatusCode::GONE, Json(json!({ "error": "ended", "code": "ENDED" }))); }
                (StatusCode::OK, Json(json!({ "id": id, "status": "stopping" })))
            }))
            .route("/api/v1/browsers/{id}/live", get(|State(f): State<Fake>, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>| async move {
                if id == "direct" { return (StatusCode::UPGRADE_REQUIRED, "use a websocket").into_response(); }
                // As Clearcote does: "not running" while the browser starts and until a client is connected to it
                // (the API twice, then its screen's socket once); for good once it has ended.
                let asked = { let mut s = f.seen.lock().unwrap(); s.push((format!("ask {id}"), Value::Null)); s.iter().filter(|x| x.0 == format!("ask {id}")).count() };
                if id == "over" || id == "never" || (id == "slow" && asked <= 2) {
                    return (StatusCode::CONFLICT, Json(json!({ "error": "session is not running", "code": "NOT_RUNNING" }))).into_response();
                }
                let base = f.base.lock().unwrap().replace("http://", "ws://");
                Json(json!({ "viewUrl": format!("{base}/screen?t={id}"), "expiresAt": "x", "interactive": q.contains_key("control") })).into_response()
            }))
            .route("/api/v1/browsers/{id}/connect", post(|State(f): State<Fake>, Path(id): Path<String>| async move {
                f.seen.lock().unwrap().push((format!("connect {id}"), Value::Null));
                let base = f.base.lock().unwrap().replace("http://", "ws://");
                // "bs_keptdead": a browser left running whose connection can't be opened just now.
                Json(json!({ "connectUrl": if id == "bs_keptdead" { format!("{base}/dead") } else { format!("{base}/cdp?token=t") }, "expiresAt": "x" }))
            }))
            .route("/screen", get(|ws: WebSocketUpgrade, State(f): State<Fake>, Query(q): Query<HashMap<String, String>>| async move {
                let first = { let mut s = f.seen.lock().unwrap(); let n = s.iter().filter(|x| x.0 == "screen slow").count(); if q.get("t").map(String::as_str) == Some("slow") { s.push(("screen slow".into(), Value::Null)); } n == 0 };
                if q.get("t").map(String::as_str) == Some("slow") && first {
                    return (StatusCode::NOT_FOUND, Json(json!({ "error": "session is not running" }))).into_response();
                }
                ws.on_upgrade(move |mut s| async move {
                    s.send(AxMessage::Binary(vec![0xff, 0xd8, 0xff].into())).await.unwrap();
                    s.send(AxMessage::Text(r#"{"url":"https://example.com/","title":"Example","tabs":1}"#.into())).await.unwrap();
                    while let Some(Ok(AxMessage::Text(t))) = s.recv().await {
                        f.seen.lock().unwrap().push(("live".into(), serde_json::from_str(t.as_str()).unwrap()));
                    }
                }).into_response()
            }))
            .route("/cdp", get(|ws: WebSocketUpgrade| async move {
                ws.on_upgrade(|mut s| async move {
                    while let Some(Ok(AxMessage::Text(t))) = s.recv().await {
                        let v: Value = serde_json::from_str(t.as_str()).unwrap();
                        let result = match v["method"].as_str().unwrap() {
                            "Target.getTargets" => json!({ "targetInfos": [{ "targetId": "T1", "type": "page", "title": "Example", "url": "https://example.com/" },
                                                                           { "targetId": "W1", "type": "service_worker", "title": "", "url": "" }] }),
                            "Storage.getCookies" => json!({ "cookies": [{ "name": "sid", "value": "1", "domain": ".example.com", "path": "/" }] }),
                            _ => json!({}),
                        };
                        s.send(AxMessage::Text(json!({ "id": v["id"], "result": result }).to_string().into())).await.unwrap();
                    }
                })
            }))
            .route("/dead", get(|| async { (StatusCode::SERVICE_UNAVAILABLE, "launch failed") }))
            .route("/api/v1/browsers/{id}/recording", get(|Path(id): Path<String>| async move {
                if id == "notyet" { return (StatusCode::CONFLICT, Json(json!({ "error": "processing", "code": "NOT_READY" }))).into_response(); }
                (StatusCode::FOUND, [("location", "https://storage.example/v.mp4?sig=1")]).into_response()
            }))
            .route("/api/v1/browsers/profiles/{name}/cookies", axum::routing::put(|State(f): State<Fake>, Json(body): Json<Value>| async move {
                f.seen.lock().unwrap().push(("cookies".into(), body.clone()));
                Json(json!({ "imported": body["cookies"].as_array().unwrap().len() }))
            }))
            .route("/api/v1/runs", post(|State(f): State<Fake>, Json(body): Json<Value>| async move {
                f.seen.lock().unwrap().push(("run".into(), body));
                (StatusCode::CREATED, Json(json!({ "id": "run_1", "status": "queued" })))
            }))
            .with_state(Fake { seen: seen.clone(), base: base.clone() });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        *base.lock().unwrap() = url.clone();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, seen)
    }

    #[tokio::test]
    async fn the_list_create_stop_and_refusals_say_what_to_do() {
        let (base, seen) = fake().await;
        let http = reqwest::Client::new();
        let c = Client { http: &http, base: &base, key: KEY };
        let list = c.list().await.unwrap();
        assert_eq!(list["balanceEur"], 4.62);
        let said = Client { http: &http, base: &base, key: "cc_live_wrong" }.list().await.unwrap_err().to_string();
        assert!(said.contains("didn't accept the API key") && !said.contains("cc_live_wrong"), "{said}");
        let made = c.create(&json!({ "note": "a" })).await.unwrap();
        assert!(connect_url(&made).unwrap().starts_with("ws://"));
        let broke = c.create(&json!({ "note": "broke" })).await.unwrap_err().to_string();
        assert!(broke.contains("€0.50"), "{broke}");
        c.stop("bs_a1").await.unwrap();
        c.stop("gone").await.unwrap(); // already over: what Stop wanted
        assert!(c.stop("../profiles").await.unwrap_err().to_string().contains("isn't a cloud browser"));
        assert!(seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_a1"));
    }

    #[test]
    fn a_new_browser_asks_clearcote_for_what_the_sheet_says() {
        let new = NewBrowser { name: " Shop ".into(), url: "example.com".into(), country: "DE".into(), state: "Bavaria".into(), city: "Munich".into(),
            sticky: "shop".into(), device: "shop-1".into(), brand: "Edge".into(), login: "shop-a".into(), save_login: true, block_ads: true,
            solvers: Some(false), record: true, keep_running: true, minutes: Some(30), idle_minutes: Some(10), max_gb: Some(0.5), ..Default::default() };
        assert_eq!(browser_body(&new, None, 1).unwrap(), json!({
            "note": "Shop", "url": "https://example.com", "country": "de", "state": "Bavaria", "city": "Munich", "proxySession": "shop",
            "fingerprint": "shop-1", "brand": "Edge", "profile": { "name": "shop-a", "persist": true }, "adblock": true,
            "solveSliders": false, "solvePressHold": false, "solveCheckboxes": false, "record": true, "keepAlive": true,
            "timeoutSec": 1800, "idleTimeoutSec": 600, "maxGb": 0.5, "humanize": false }));
        assert_eq!(browser_body(&NewBrowser::default(), None, 1).unwrap(), json!({ "solveCheckboxes": false, "humanize": false }),
                   "nothing asked: Clearcote's defaults, but for its humanizing and its box clicking (Masq's flows do their own)");
        assert_eq!(browser_body(&NewBrowser { box_clicks: true, ..Default::default() }, None, 1).unwrap()["solveCheckboxes"], json!(true));
        assert_eq!(browser_body(&NewBrowser { box_clicks: true, solvers: Some(false), ..Default::default() }, None, 1).unwrap()["solveCheckboxes"], json!(false),
                   "all the free solvers off: the box clicker too");
        // Several at once: each its own name, IP label and device.
        let many = NewBrowser { name: "Shop".into(), sticky: "s".into(), device: "d".into(), count: Some(3), ..Default::default() };
        assert_eq!(browser_body(&many, None, 2).unwrap(), json!({ "note": "Shop 2", "proxySession": "s-2", "fingerprint": "d-2", "solveCheckboxes": false, "humanize": false }));
        let save_many = NewBrowser { login: "x".into(), save_login: true, count: Some(2), ..Default::default() };
        assert!(browser_body(&save_many, None, 1).unwrap_err().to_string().contains("Only one browser"));
        let proxy = proxy_of("socks5://us%40er:p%3As@gate.example.net:1080").unwrap();
        assert_eq!(proxy, json!({ "server": "socks5://gate.example.net:1080", "username": "us@er", "password": "p:s" }));
        assert_eq!(browser_body(&NewBrowser::default(), Some(proxy.clone()), 1).unwrap(), json!({ "proxy": proxy, "solveCheckboxes": false, "humanize": false }));
        let both = NewBrowser { country: "us".into(), ..Default::default() };
        assert!(browser_body(&both, Some(proxy), 1).unwrap_err().to_string().contains("not both"));
        assert!(proxy_of("socks4://h:1").unwrap_err().to_string().contains("HTTP or SOCKS5"));
        assert_eq!(proxy_of("h:3128").unwrap(), json!({ "server": "http://h:3128" }));
        assert!(browser_body(&NewBrowser { city: "Paris".into(), ..Default::default() }, None, 1).is_err());
        assert!(browser_body(&NewBrowser { url: "file:///etc/passwd".into(), ..Default::default() }, None, 1).is_err());
        assert!(browser_body(&NewBrowser { minutes: Some(500), ..Default::default() }, None, 1).is_err());
        assert!(browser_body(&NewBrowser { login: "../x".into(), ..Default::default() }, None, 1).is_err());
        assert!(check_login_name("..").is_err() && check_login_name(".").is_err(), "a step in the address, not a name");
        assert!(check_login_name("shop.a").is_ok() && check_login_name(".shop").is_ok());
    }

    #[test]
    fn a_run_carries_its_secrets_and_the_shape_of_its_answer() {
        let new = NewRun { task: "Sign in as {{user}} with {{pass}} and {{code}}, then read the plan".into(), url: "app.example.com".into(),
            schema: r#"{"type":"object","properties":{"plan":{"type":"string"}}}"#.into(),
            secrets: vec![Secret { name: "user".into(), value: "ana".into(), ..Default::default() },
                          Secret { name: "pass".into(), value: "p w".into(), sites: "example.com, login.example.com".into(), ..Default::default() },
                          Secret { name: "code".into(), kind: "totp".into(), value: "jbsw y3dp".into(), ..Default::default() }],
            max_steps: Some(30), ask_me: true, ..Default::default() };
        assert_eq!(run_body(&new).unwrap(), json!({ "task": new.task, "url": "https://app.example.com",
            "schema": { "type": "object", "properties": { "plan": { "type": "string" } } },
            "secrets": { "user": { "value": "ana" }, "pass": { "value": "p w", "domains": ["example.com", "login.example.com"] }, "code": { "totp": "JBSWY3DP" } },
            "maxSteps": 30, "handoff": true }));
        let unused = NewRun { task: "x".into(), secrets: vec![Secret { name: "pw".into(), value: "1".into(), ..Default::default() }], ..Default::default() };
        assert!(run_body(&unused).unwrap_err().to_string().contains("{{pw}}"));
        assert!(run_body(&NewRun { task: "x".into(), schema: "[1]".into(), ..Default::default() }).is_err());
        assert!(run_body(&NewRun::default()).is_err());
    }

    #[test]
    fn only_mouse_keys_text_and_navigation_reach_the_live_screen() {
        assert_eq!(live_message(&json!({ "t": "mouse", "e": "down", "x": 1.5, "y": 0.25, "b": "right", "n": 2, "m": 2, "extra": 1 })).unwrap(),
                   json!({ "t": "mouse", "e": "down", "x": 1.0, "y": 0.25, "b": "right", "n": 2, "m": 2 }));
        assert_eq!(live_message(&json!({ "t": "mouse", "e": "move", "x": 0.5, "y": 0.5 })).unwrap(), json!({ "t": "mouse", "e": "move", "x": 0.5, "y": 0.5, "m": 0 }));
        assert_eq!(live_message(&json!({ "t": "key", "e": "down", "key": "a", "code": "KeyA", "kc": 65, "text": "a" })).unwrap(),
                   json!({ "t": "key", "e": "down", "key": "a", "code": "KeyA", "kc": 65, "m": 0, "text": "a" }));
        // The modifiers held go with the key (Ctrl+A is "a" with Ctrl's bit; a held Control key isn't counted).
        assert_eq!(live_message(&json!({ "t": "key", "e": "down", "key": "a", "code": "KeyA", "kc": 65, "m": 2 })).unwrap()["m"], 2);
        assert_eq!(live_message(&json!({ "t": "key", "e": "up", "key": "a", "m": 99 })).unwrap()["m"], 99 & 15);
        assert_eq!(live_message(&json!({ "t": "nav", "a": "go", "url": "example.com" })).unwrap(), json!({ "t": "nav", "a": "go", "url": "https://example.com" }));
        assert!(live_message(&json!({ "t": "nav", "a": "go", "url": "javascript:alert(1)" })).is_err());
        assert!(live_message(&json!({ "t": "eval", "code": "1" })).is_err());
        assert!(live_message(&json!({ "t": "text", "text": "x".repeat(5001) })).is_err());
    }

    #[test]
    fn a_typed_address_gets_https_unless_it_has_its_own_scheme() {
        assert_eq!(web_address(" example.com/a ").unwrap(), "https://example.com/a");
        assert_eq!(web_address("http://example.com").unwrap(), "http://example.com");
        assert_eq!(web_address("example.com/go?next=https://shop.example/").unwrap(), "https://example.com/go?next=https://shop.example/");
        for bad in ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "two words.com", ""] {
            assert!(web_address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn cookies_come_from_any_file_masq_reads_and_narrow_to_sites() {
        let json_list = r#"[{"name":"sid","value":"1","domain":".shop.example","path":"/","expires":1999999999.5,"httpOnly":true,"secure":true,"sameSite":"no_restriction"},
                            {"name":"x","value":"2","domain":"other.example"},{"value":"no name"}]"#;
        let c = cookies_from(json_list).unwrap();
        assert_eq!(c.len(), 2);
        assert_eq!(c[0], json!({ "name": "sid", "value": "1", "domain": ".shop.example", "path": "/", "secure": true, "httpOnly": true, "expires": 1999999999, "sameSite": "None" }));
        let state = r#"{"cookies":[{"name":"a","value":"b","domain":"x.example","path":"/","expires":-1}],"origins":[]}"#;
        assert!(cookies_from(state).unwrap()[0].get("expires").is_none(), "a session cookie has no expiry");
        assert_eq!(cookies_from(&format!("\u{feff}{state}")).unwrap().len(), 1, "a file saved with a byte-order mark");
        let txt = "# Netscape HTTP Cookie File\n#HttpOnly_.shop.example\tTRUE\t/\tTRUE\t0\tsid\tv\n";
        assert_eq!(cookies_from(txt).unwrap()[0]["httpOnly"], true);
        let sites = vec!["www.shop.example".to_string()];
        assert!(cookie_for(&c[0], &sites), "a parent domain's cookie goes to the site");
        assert!(!cookie_for(&c[1], &sites));
    }

    #[test]
    fn refusals_say_what_to_do() {
        assert!(failure(402, r#"{"error":"x","code":"INSUFFICIENT_BALANCE"}"#).to_string().contains("Add Funds"));
        assert!(failure(429, r#"{"error":"x","code":"CONCURRENCY_LIMIT"}"#).to_string().contains("75"));
        assert!(failure(422, r#"{"error":"timezone mismatch","code":"GEO_TIMEZONE"}"#).to_string().contains("no charge"));
        assert_eq!(failure(500, "").to_string(), "Clearcote answered with error 500.");
        assert_eq!(failure(400, r#"{"error":"brand must be one of Chrome, Edge"}"#).to_string(), "Clearcote: brand must be one of Chrome, Edge");
        assert!(check_key("cc_lic_abc").unwrap_err().to_string().contains("license key"));
        assert_eq!(check_key(" cc_live_abc ").unwrap(), "cc_live_abc");
        assert_eq!(check_key("").unwrap(), "");
    }

    #[test]
    fn the_live_link_is_found_whatever_clearcote_calls_it() {
        assert_eq!(link_in(&json!({ "url": "wss://w1.example/live?t=1" })), Some("wss://w1.example/live?t=1".into()));
        assert_eq!(link_in(&json!({ "liveSocket": "wss://w2.example/x", "expiresAt": "soon" })), Some("wss://w2.example/x".into()));
        assert_eq!(link_in(&json!({ "url": "https://www.example/watch#t=1" })), None, "a page link isn't the socket");
        assert_eq!(ws_of("https://www.clearcotelabs.com/api/v1/browsers/a/live?control=1"), "wss://www.clearcotelabs.com/api/v1/browsers/a/live?control=1");
    }

    /// A flow on a held browser, through the relay, by the real runner. A local Chromium stands in for Clearcote's
    /// (it speaks the same CDP). `MASQ_E2E_CHROME=<a Chromium binary> MASQ_E2E_PYTHON=<python with the runner's
    /// packages> cargo test --lib -- --ignored a_flow_runs_on_a_held_browser`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn a_flow_runs_on_a_held_browser_through_the_relay() {
        use crate::paths::Paths;
        use crate::profiles::Settings;
        let chrome = std::env::var("MASQ_E2E_CHROME").expect("set MASQ_E2E_CHROME");
        let python = std::env::var("MASQ_E2E_PYTHON").expect("set MASQ_E2E_PYTHON");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        let core = Core::open(paths, Arc::new(|_: &crate::runner::StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        core.save_settings(Settings { python_path: python, ..core.settings().unwrap() }).await.unwrap();

        let profile = tmp.path().join("chrome");
        let mut browser = std::process::Command::new(chrome)
            .args(["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "about:blank"])
            .arg(format!("--user-data-dir={}", profile.display()))
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
            .spawn().unwrap();
        let mut ws = String::new();
        for _ in 0..150 {
            if let Ok(t) = std::fs::read_to_string(profile.join("DevToolsActivePort")) {
                let mut lines = t.lines();
                if let (Some(port), Some(path)) = (lines.next(), lines.next()) {
                    ws = format!("ws://127.0.0.1:{port}{path}");
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(!ws.is_empty(), "the browser didn't start");
        let id = "bs_e2e";
        core.cloud_hold(id, ws, true, false, "cc_live_unused".into(), None);
        core.cloud_ready(id).await.unwrap();

        let pid = "cloud:bs_e2e";
        let page = "data:text/html,<title>start</title><button id=b onclick=\"document.title='clicked'\">Go</button>";
        let step = |id: &str, kind: &str, p: Value| json!({ "id": id, "type": kind, "p": p });
        let flow = json!({ "name": "On the cloud", "outputs": ["title", "who"], "settings": { "pace": "quick" },
            "steps": [step("s1", "goto", json!({ "url": page })), step("s2", "click", json!({ "target": "#b" })),
                      step("s3", "page_info", json!({ "what": "title", "into": "title" })),
                      step("s4", "set", json!({ "name": "who", "value": "{{ profile.name }}" }))] });
        // Twice: the second runner comes in after the first has gone, as the next run would. The first is stopped;
        // the second has its connection cut under it, as a crash would.
        for round in 1..=2 {
            let relay = core.cloud_relay(id).await.unwrap();
            let state = tmp.path().join("state");
            let config = json!({ "endpoint": relay.url, "id": pid, "name": "Shop", "state_dir": state });
            core.sup.start_remote(pid, "cloud", &core.settings().unwrap(), config, state.clone()).await.unwrap();
            let msg = json!({ "cmd": "flow_run", "run_id": format!("r{round}:{pid}"), "flow": flow, "flows": {}, "vars": {}, "store": {},
                              "globals": {}, "logins": {}, "logins_error": "none", "share": { "index": 0, "of": 1 } });
            let result = core.sup.command_within(pid, msg, Duration::from_secs(120)).await.unwrap();
            assert_eq!((result["status"].clone(), result["outputs"].clone()), (json!("ok"), json!({ "title": "clicked", "who": "Shop" })), "round {round}: {result}");
            if round == 1 {
                core.sup.stop(pid).await.unwrap();
                drop(relay);
            } else {
                drop(relay);
                tokio::time::sleep(Duration::from_millis(300)).await;
                let _ = core.sup.stop(pid).await;
            }
        }
        // Nothing of the runner's stays attached to the pages (its sessions would go on reporting to Masq's
        // connection, with what it switched on left on).
        tokio::time::sleep(Duration::from_millis(300)).await;
        let targets = core.cloud_cdp(id, "Target.getTargets", json!({})).await.unwrap();
        let attached: Vec<&Value> = targets["targetInfos"].as_array().unwrap().iter().filter(|t| t["type"] == "page" && t["attached"] == true).collect();
        assert!(attached.is_empty(), "still attached: {attached:?}");
        // The browser goes on, held: a tab opened now runs without waiting for anyone.
        core.cloud_cdp(id, "Target.createTarget", json!({ "url": "data:text/html,<script>document.title='ran'</script>" })).await.unwrap();
        let mut loaded = false;
        for _ in 0..50 {
            let targets = core.cloud_cdp(id, "Target.getTargets", json!({})).await.unwrap();
            if targets["targetInfos"].as_array().unwrap().iter().any(|t| t["title"] == "ran") {
                loaded = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(loaded, "a new tab waited for the runner that left");
        let _ = browser.kill();
        let _ = browser.wait();
    }

    /// Start, hold, live screen with control, tabs, cookies to a profile's import, recording link: the core against a
    /// fake Clearcote.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_browser_is_held_watched_and_driven() {
        use crate::paths::Paths;
        use crate::profiles::Settings;
        let (base, seen) = fake().await;
        TEST_BASE.set(base.clone()).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let ev = events.clone();
        let core = Core::open(paths, Arc::new(|_: &crate::runner::StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
                              Arc::new(move |n: &str, v: Value| ev.lock().unwrap().push((n.to_string(), v)))).unwrap();
        assert!(core.cloud_list().await.unwrap_err().to_string().contains("Add your Clearcote API key"));
        core.save_settings(Settings { clearcote_api_key: KEY.into(), ..core.settings().unwrap() }).await.unwrap();

        let made = core.cloud_create(NewBrowser { name: "Shop".into(), count: Some(2), ..Default::default() }).await.unwrap();
        assert_eq!(made.len(), 2);
        let id = made[0]["id"].as_str().unwrap().to_string();
        let wait = |what: &'static str| {
            let events = events.clone();
            async move {
                for _ in 0..100 {
                    if events.lock().unwrap().iter().any(|(n, _)| n == what) { return; }
                    tokio::time::sleep(Duration::from_millis(30)).await;
                }
                panic!("no {what}");
            }
        };
        wait("cloud-changed").await;
        for _ in 0..100 {
            if core.cloud.held.lock().unwrap().get(&id).map(|h| h.connected) == Some(true) { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let tabs = core.cloud_tabs(&id).await.unwrap();
        assert_eq!(tabs, json!([{ "id": "T1", "title": "Example", "url": "https://example.com/" }]));

        let live = core.cloud_live_start(&id, true).await.unwrap();
        assert_eq!(live["interactive"], true);
        wait("cloud-frame").await;
        wait("cloud-live").await;
        let frame = events.lock().unwrap().iter().find(|(n, _)| n == "cloud-frame").unwrap().1.clone();
        assert_eq!(frame["jpeg"], "/9j/", "the picture's bytes, as base64");
        core.cloud_live_send(&id, &[json!({ "t": "mouse", "e": "down", "x": 0.5, "y": 0.5, "b": "left", "n": 1 }), json!({ "t": "text", "text": "hi" })]).unwrap();
        assert!(core.cloud_live_send(&id, &[json!({ "t": "eval" })]).is_err());
        for _ in 0..100 {
            if seen.lock().unwrap().iter().filter(|s| s.0 == "live").count() == 2 { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(seen.lock().unwrap().iter().filter(|s| s.0 == "live").map(|s| s.1["t"].clone()).collect::<Vec<_>>(), vec![json!("mouse"), json!("text")]);
        // A browser that has just started: its screen waits until Clearcote shows it.
        let slow = core.cloud_live_start("slow", true).await.unwrap();
        assert_eq!(slow["interactive"], true);
        assert_eq!(seen.lock().unwrap().iter().filter(|s| s.0 == "ask slow").count(), 4, "asked again while not running, and after its socket's 404");
        core.cloud_live_stop("slow");
        // One that has ended: no waiting.
        let since = std::time::Instant::now();
        let said = core.cloud_live_start("over", false).await.unwrap_err().to_string();
        assert!(said.contains("has already ended") && since.elapsed() < Duration::from_secs(5), "{said}");
        // Closed while it waits: it gives up, and nothing is left open.
        let waiting = { let core = core.clone(); tokio::spawn(async move { core.cloud_live_start("never", false).await }) };
        tokio::time::sleep(Duration::from_millis(200)).await;
        core.cloud_live_stop("never");
        let said = waiting.await.unwrap().unwrap_err().to_string();
        assert!(said.contains("closed"), "{said}");
        assert!(!core.cloud.live.lock().unwrap().contains_key("never") && !core.cloud.opening.lock().unwrap().contains_key("never"));
        // A live screen at the API's own address: the key goes in the handshake.
        let direct = Client { http: &core.http, base: &base, key: KEY }.live("direct", false).await.unwrap();
        assert!(matches!(direct.0, LiveAt::Direct(ref u) if u.ends_with("/api/v1/browsers/direct/live")), "{direct:?}");

        let link = Client { http: &core.http, base: &base, key: KEY }.recording_link("bs_a1").await.unwrap();
        assert_eq!(link, "https://storage.example/v.mp4?sig=1", "not followed: the key stays here");
        assert!(Client { http: &core.http, base: &base, key: KEY }.recording_link("notyet").await.unwrap_err().to_string().contains("isn't ready"));

        core.cloud_stop(&id).await.unwrap();
        assert!(!core.cloud.held.lock().unwrap().contains_key(&id));
        core.cloud_quit().await;
        let stops: Vec<String> = seen.lock().unwrap().iter().filter(|s| s.0.starts_with("stop ")).map(|s| s.0.clone()).collect();
        assert_eq!(stops, vec![format!("stop {id}"), format!("stop {}", made[1]["id"].as_str().unwrap())], "Masq closing ends what it held");

        // Clearcote's own launch fails: the same browser is started again, held, and the page told to follow it.
        let made = core.cloud_create(NewBrowser { name: "flaky".into(), ..Default::default() }).await.unwrap();
        assert_eq!(made[0]["id"], "bs_flaky1");
        let mut replaced = Value::Null;
        for _ in 0..100 {
            if let Some((_, v)) = events.lock().unwrap().iter().find(|(n, v)| n == "cloud-changed" && v["id"] == "bs_flaky1") { replaced = v.clone(); break; }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        let new_id = replaced["replaced_by"]["id"].as_str().unwrap_or_else(|| panic!("not started again: {replaced}")).to_string();
        let creates: Vec<Value> = seen.lock().unwrap().iter().filter(|s| s.0 == "create" && s.1["note"] == "flaky").map(|s| s.1.clone()).collect();
        assert_eq!(creates.len(), 2, "started once more");
        assert_eq!(creates[0], creates[1], "with the same settings");
        assert!(!seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_flaky1"), "nothing to stop: Clearcote ended it");
        for _ in 0..100 {
            if core.cloud.held.lock().unwrap().get(&new_id).map(|h| h.connected) == Some(true) { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(core.cloud.held.lock().unwrap().get(&new_id).is_some_and(|h| h.connected) && !core.cloud.held.lock().unwrap().contains_key("bs_flaky1"));
        core.cloud_quit().await;

        // A browser left running (Keep running) that Masq can't connect to again: it isn't Masq's to end. It goes on
        // running, and its page is told the connection failed.
        core.cloud_attach("bs_keptdead").await.unwrap();
        let mut told = Value::Null;
        for _ in 0..100 {
            if let Some((_, v)) = events.lock().unwrap().iter().find(|(n, v)| n == "cloud-changed" && v["id"] == "bs_keptdead") { told = v.clone(); break; }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        assert!(told["attach"] == true && told["error"].is_string(), "{told}");
        assert!(!seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_keptdead"), "not stopped: it was running before Masq asked");
        assert!(!core.cloud.held.lock().unwrap().contains_key("bs_keptdead"));
        // Asked for twice at once (its page and a flow): connected to once.
        let (a, b) = tokio::join!(core.cloud_attach("bs_kept"), core.cloud_attach("bs_kept"));
        a.unwrap();
        b.unwrap();
        assert_eq!(seen.lock().unwrap().iter().filter(|s| s.0 == "connect bs_kept").count(), 1);
        // Another API key saved: the browsers held with the old one are let go of, Keep running ones left running.
        let mut s = core.settings().unwrap();
        s.clearcote_api_key = "cc_live_other_456".into();
        core.save_settings(s).await.unwrap();
        assert!(core.cloud.held.lock().unwrap().is_empty());
        assert!(!seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_kept"));
    }
}
