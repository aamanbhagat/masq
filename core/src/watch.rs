//! Proxy watch: the pool is checked again on a timer, so a proxy that died is known before the next launch, and a
//! profile on a dead one can be moved to a working, unused proxy of the same country. Also what the profile list's
//! filters need from the run history.
use crate::automation::{self, ItemStatus};
use crate::core::Core;
use crate::proxies::{self, same_address, PoolEntry};
use anyhow::{bail, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;

/// Shared lock so concurrent pool replacements (watch, manual, and launch retry) never grab the same spare.
static POOL_REPLACE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Whether a launch error looks like a proxy connection/timeout failure that retrying with a fresh session or spare may fix.
pub(crate) fn is_proxy_connect_error(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    [
        "the proxy didn't connect",
        "the proxy didn't answer",
        "proxy did not respond",
        "can't connect to the proxy",
        "can't find the proxy host",
        "the proxy at ",
        "err_proxy_connection_failed",
        "err_tunnel_connection_failed",
        "err_socks_connection_failed",
    ]
    .iter()
    .any(|needle| m.contains(needle))
}

fn find_session_range(proxy: &str) -> Option<(usize, usize)> {
    let scheme_end = proxy.find("://").map(|i| i + 3).unwrap_or(0);
    let rest = &proxy[scheme_end..];
    let at_rel = rest.rfind('@')?;
    let auth = &rest[..at_rel];
    let (user, pass_opt) = match auth.find(':') {
        Some(colon) => (&auth[..colon], Some((scheme_end + colon + 1, &auth[colon + 1..]))),
        None => (auth, None),
    };
    fn find_token(hay: &str, keys: &[&str], prefixes: &[u8], allow_start: bool) -> Option<(usize, usize)> {
        let bytes = hay.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let boundary = (allow_start && i == 0) || (i > 0 && prefixes.contains(&bytes[i - 1]));
            if boundary {
                for key in keys {
                    if hay[i..].starts_with(key) {
                        let after_key = i + key.len();
                        if after_key < bytes.len() && matches!(bytes[after_key], b'-' | b'_') {
                            let val_start = after_key + 1;
                            let mut val_end = val_start;
                            while val_end < bytes.len() && bytes[val_end].is_ascii_alphanumeric() {
                                val_end += 1;
                            }
                            if val_end > val_start {
                                return Some((val_start, val_end));
                            }
                        }
                    }
                }
            }
            i += 1;
        }
        None
    }
    // Username tokens (Oxylabs, Bright Data, Decodo, custom): `sessid-`, `session-`, `sid-` / `_`.
    if let Some((s, e)) = find_token(user, &["sessid", "session", "sid"], b"-_", true) {
        return Some((scheme_end + s, scheme_end + e));
    }
    // IPRoyal encodes sticky sessions in the password specifically as `_session-<id>`.
    if let Some((pass_off, pass)) = pass_opt {
        if let Some((s, e)) = find_token(pass, &["session"], b"_", false) {
            return Some((pass_off + s, pass_off + e));
        }
    }
    None
}

/// Returns `proxy` with a fresh sticky session ID of the same length and character kind, or `None` if it has no sticky session.
pub fn with_new_proxy_session(proxy: &str) -> Option<String> {
    let p = proxy.trim();
    let (start, end) = find_session_range(p)?;
    let old = &p[start..end];
    let digits = old.bytes().all(|b| b.is_ascii_digit());
    let chars: &[u8] = if digits { b"0123456789" } else { b"abcdefghijklmnopqrstuvwxyz0123456789" };
    let mut rng = rand::thread_rng();
    use rand::Rng;
    let mut next = String::with_capacity(old.len());
    for _attempt in 0..8 {
        next.clear();
        for i in 0..old.len() {
            let mut c = chars[rng.gen_range(0..chars.len())] as char;
            if digits && i == 0 && c == '0' {
                c = '1';
            }
            next.push(c);
        }
        if next != old {
            break;
        }
    }
    if next == old {
        return None;
    }
    Some(format!("{}{}{}", &p[..start], next, &p[end..]))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Watch {
    /// How often the pool is checked; 0: never.
    pub minutes: u32,
    /// Closed profiles on a dead proxy are moved to a spare one without asking.
    pub auto_replace: bool,
}

impl Default for Watch {
    fn default() -> Self {
        Watch { minutes: 30, auto_replace: false }
    }
}

/// What Replace from Pool did for one profile.
#[derive(Serialize, Clone, Debug)]
pub struct Replaced {
    pub profile_id: String,
    pub replaced: bool,
    pub message: String,
}

fn load(conn: &Connection) -> Result<Watch> {
    let raw: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = 'proxy_watch'", [], |r| r.get(0)).optional()?;
    Ok(match raw {
        Some(s) => serde_json::from_str(&s)?,
        None => Watch::default(),
    })
}

fn store(conn: &Connection, w: &Watch) -> Result<()> {
    if w.minutes != 0 && !(5..=1440).contains(&w.minutes) {
        bail!("Check the proxies every 5 minutes to 24 hours, or turn the watch off.");
    }
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('proxy_watch', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [serde_json::to_string(w)?],
    )?;
    Ok(())
}

fn failing(e: &PoolEntry) -> bool {
    e.proxy.check.as_ref().is_some_and(|c| !c.ok)
}

/// The pool proxy a profile is on, when its last check failed.
fn dead_proxy<'a>(pool: &'a [PoolEntry], profile_id: &str) -> Option<&'a PoolEntry> {
    pool.iter().find(|e| failing(e) && e.used_by.iter().any(|u| u == profile_id))
}

/// Working proxies of that country that no profile or phone uses, the fastest first.
fn spares<'a>(pool: &'a [PoolEntry], country: &str) -> Vec<&'a PoolEntry> {
    let mut out: Vec<&PoolEntry> = pool
        .iter()
        .filter(|e| e.used_by.is_empty() && e.proxy.phone_id.is_empty())
        .filter(|e| e.proxy.check.as_ref().is_some_and(|c| c.ok && c.country.as_deref() == Some(country)))
        .collect();
    out.sort_by_key(|e| e.proxy.check.as_ref().and_then(|c| c.latency_ms).unwrap_or(u64::MAX));
    out
}

impl Core {
    pub fn proxy_watch(&self) -> Result<Watch> {
        self.with_db(load)
    }

    pub fn set_proxy_watch(&self, w: Watch) -> Result<Watch> {
        self.with_db(|c| store(c, &w))?;
        Ok(w)
    }

    /// Moves each of these profiles off its dead proxy. Every profile gets its own answer.
    pub async fn replace_dead_proxies(self: &Arc<Self>, ids: &[String]) -> Result<Vec<Replaced>> {
        let _turn = POOL_REPLACE_LOCK.lock().await;
        let mut out = Vec::new();
        for id in ids {
            let (replaced, message) = match self.replace_one(id).await {
                Ok(m) => (true, m),
                Err(e) => (false, format!("{e:#}")),
            };
            out.push(Replaced { profile_id: id.clone(), replaced, message });
        }
        (self.notify)("profiles-changed", Value::Null);
        (self.notify)("proxies-changed", Value::Null);
        Ok(out)
    }
}

/// Outcome of `fix_dead_proxy_for_launch`, keeping the IP change explicit for logs and UI.
#[derive(Serialize, Clone, Debug)]
pub(crate) struct ProxyRecovery {
    pub way: &'static str,
    pub old_ip: Option<String>,
    pub new_ip: Option<String>,
    pub country: Option<String>,
    pub message: String,
}

fn format_ip_change(old_ip: Option<&str>, new_ip: Option<&str>, country: Option<&str>) -> String {
    let place = country.filter(|c| !c.is_empty()).map(|c| format!(" ({c})")).unwrap_or_default();
    match (old_ip.filter(|s| !s.is_empty()), new_ip.filter(|s| !s.is_empty())) {
        (Some(old), Some(new)) => format!("IP changed from {old} to {new}{place}."),
        (None, Some(new)) => format!("Previous IP unknown → new IP {new}{place}."),
        (Some(old), None) => format!("Previous IP {old} → new IP unknown{place}."),
        (None, None) => format!("IP change verified{place}."),
    }
}

impl Core {
    pub(crate) async fn fix_dead_proxy_for_launch(self: &Arc<Self>, id: &str, err_msg: &str) -> Result<ProxyRecovery> {
        let profile = self.get(id)?;
        let current = profile.fields.proxy.trim().to_string();
        if current.is_empty() {
            bail!("This profile isn't using a proxy.");
        }
        if self.quitting() {
            bail!("Masq is closing.");
        }
        // Check if this proxy is paired with a Mobilerun phone: never auto-rotate/swap a phone-shared proxy.
        let pool_before = self.proxy_pool()?;
        if pool_before.iter().any(|e| !e.proxy.phone_id.is_empty() && same_address(&e.proxy.address, &current)) {
            bail!("Skipped auto-fix: this proxy is shared with a Mobilerun phone.");
        }
        // Capture the previous exit IP before recording the failed check so recovery can log old → new IP.
        let old_ip = pool_before
            .iter()
            .find(|e| same_address(&e.proxy.address, &current) || e.used_by.iter().any(|u| u == id))
            .and_then(|e| e.proxy.check.as_ref()?.ip.clone());
        // Record the failure on the pool entry if present so watch/UI know it died.
        if let Some(entry) = pool_before.iter().find(|e| same_address(&e.proxy.address, &current)) {
            let failed = proxies::Check {
                at: chrono::Utc::now().to_rfc3339(),
                ok: false,
                error: Some(err_msg.to_string()),
                ..Default::default()
            };
            let _ = self.with_db(|c| proxies::record(c, &entry.proxy.id, failed));
            (self.notify)("proxies-changed", Value::Null);
        }

        // 1) Try a new sticky session ID first (keeps provider, geo targeting, and ISP).
        if let Some(next_proxy) = with_new_proxy_session(&current) {
            let check = self.probe(&next_proxy).await;
            if check.ok {
                let new_ip = check.ip.clone();
                let country = check.country.clone();
                self.set_proxies(&[(id.to_string(), next_proxy)])?;
                (self.notify)("profiles-changed", json!(id));
                let ip_note = format_ip_change(old_ip.as_deref(), new_ip.as_deref(), country.as_deref());
                return Ok(ProxyRecovery {
                    way: "session",
                    old_ip,
                    new_ip,
                    country,
                    message: format!("Started a new sticky proxy session: {ip_note}"),
                });
            }
        }

        // 2) Fall back to an unused, live-probed same-country spare from the pool.
        let _turn = POOL_REPLACE_LOCK.lock().await;
        let pool = self.proxy_pool()?;
        let entry = pool
            .iter()
            .find(|e| same_address(&e.proxy.address, &current) || e.used_by.iter().any(|u| u == id));
        let country = entry
            .map(|e| e.proxy.last_country.clone())
            .filter(|c| !c.is_empty())
            .or_else(|| entry.and_then(|e| e.proxy.check.as_ref()?.country.clone()))
            .unwrap_or_default();
        if country.is_empty() {
            bail!("Couldn't start a working session, and no country is known for this proxy to pick a pool spare.");
        }
        for spare in spares(&pool, &country) {
            if self.quitting() {
                bail!("Masq is closing.");
            }
            let check = self.probe(&spare.proxy.address).await;
            let good = check.ok && check.country.as_deref() == Some(country.as_str());
            let new_ip = check.ip.clone();
            let _ = self.with_db(|c| proxies::record(c, &spare.proxy.id, check));
            if !good {
                continue;
            }
            if !same_address(&self.get(id)?.fields.proxy, &current) {
                bail!("Its proxy was changed meanwhile.");
            }
            if self.proxy_pool()?.iter().any(|e| e.proxy.id == spare.proxy.id && !e.used_by.is_empty()) {
                continue;
            }
            self.set_proxies(&[(id.to_string(), spare.proxy.address.clone())])?;
            (self.notify)("profiles-changed", json!(id));
            (self.notify)("proxies-changed", Value::Null);
            let ip_note = format_ip_change(old_ip.as_deref(), new_ip.as_deref(), Some(&country));
            return Ok(ProxyRecovery {
                way: "pool",
                old_ip,
                new_ip,
                country: Some(country.clone()),
                message: format!("Switched to a working {country} spare proxy from the pool: {ip_note}"),
            });
        }
        bail!("Couldn't start a working session, and no unused working {country} spare is left in the pool.")
    }

    async fn replace_one(&self, id: &str) -> Result<String> {
        let pool = self.proxy_pool()?;
        let Some(dead) = dead_proxy(&pool, id) else { bail!("Its proxy isn't failing.") };
        let country = dead.proxy.last_country.clone();
        if country.is_empty() {
            bail!("The old proxy never passed a check, so its country isn't known. Pick one with Change Proxy.");
        }
        for spare in spares(&pool, &country) {
            if self.quitting() {
                bail!("Masq is closing.");
            }
            // Working at the last check isn't enough: it is asked again before a profile is put on it.
            let check = self.probe(&spare.proxy.address).await;
            let good = check.ok && check.country.as_deref() == Some(country.as_str());
            let _ = self.with_db(|c| proxies::record(c, &spare.proxy.id, check));
            if !good {
                continue;
            }
            // The check took a while: the profile may have another proxy by now, or the spare another profile.
            if !same_address(&self.get(id)?.fields.proxy, &dead.proxy.address) {
                bail!("Its proxy was changed meanwhile.");
            }
            if self.proxy_pool()?.iter().any(|e| e.proxy.id == spare.proxy.id && !e.used_by.is_empty()) {
                continue;
            }
            self.set_proxies(&[(id.to_string(), spare.proxy.address.clone())])?;
            return Ok(format!("Now on a working {country} proxy."));
        }
        bail!("No unused, working {country} proxy is left in the pool.")
    }

    /// One round of the watch: check the whole pool (the spares too, so they are known to work), tell the person
    /// about profiles whose proxy has just died, and replace those if asked to.
    async fn proxy_watch_pass(self: &Arc<Self>) -> Result<()> {
        let before = self.proxy_pool()?;
        if before.is_empty() {
            return Ok(());
        }
        self.proxies_check_with(before.iter().map(|e| e.proxy.id.clone()).collect(), true).await?;
        let after = self.proxy_pool()?;
        // Nothing at all answering is this computer being offline far more often than every proxy dying at once.
        if after.len() > 1 && after.iter().all(failing) {
            (self.notify)("proxy-notice", json!({ "text": "Proxy watch: no proxy answered. Check this computer's internet connection.", "error": true }));
            return Ok(());
        }
        let was_failing: HashSet<&str> = before.iter().filter(|e| failing(e)).map(|e| e.proxy.id.as_str()).collect();
        let newly: usize = after.iter().filter(|e| failing(e) && !was_failing.contains(e.proxy.id.as_str())).map(|e| e.used_by.len()).sum();
        let mut moved = 0;
        if self.proxy_watch()?.auto_replace {
            // An open browser keeps the proxy it started with, so only closed profiles are moved.
            let ids: Vec<String> = after
                .iter()
                // A proxy shared with a phone stays: moving the profile would part it from the phone's IP.
                .filter(|e| failing(e) && e.proxy.phone_id.is_empty())
                .flat_map(|e| e.used_by.iter())
                .filter(|id| !self.sup.is_active(id))
                .cloned()
                .collect();
            if !ids.is_empty() {
                moved = self.replace_dead_proxies(&ids).await?.iter().filter(|r| r.replaced).count();
            }
        }
        if newly > 0 || moved > 0 {
            let mut text = format!("Proxy watch: {newly} profile(s) lost their proxy.");
            if moved > 0 {
                text.push_str(&format!(" {moved} moved to a spare from the pool."));
            }
            (self.notify)("proxy-notice", json!({ "text": text, "error": moved < newly }));
        }
        Ok(())
    }

    /// Runs the watch for as long as Masq is open: a first round shortly after start, then as often as set.
    pub async fn proxy_watch_loop(self: Arc<Self>) {
        // Wall-clock time, so that a computer waking from sleep checks at once.
        let mut last: Option<chrono::DateTime<chrono::Utc>> = None;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            if self.quitting() {
                return;
            }
            let Ok(w) = self.proxy_watch() else { continue };
            let now = chrono::Utc::now();
            if w.minutes == 0 || last.is_some_and(|t| now - t < chrono::Duration::minutes(w.minutes.into())) {
                continue;
            }
            last = Some(now);
            if let Err(e) = self.proxy_watch_pass().await {
                eprintln!("Proxy watch: {e:#}");
            }
        }
    }

    /// Profiles whose latest finished part of a flow run failed (a part the person stopped doesn't count).
    pub fn run_failures(&self) -> Result<Vec<String>> {
        let runs = self.with_db(|c| automation::list_runs(c, None, 10_000))?;
        let mut seen = HashSet::new();
        let mut failed = Vec::new();
        for item in runs.iter().flat_map(|r| &r.items) {
            if matches!(item.status, ItemStatus::Ok | ItemStatus::Failed) && seen.insert(item.profile_id.clone()) && item.status == ItemStatus::Failed {
                failed.push(item.profile_id.clone());
            }
        }
        Ok(failed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxies::{Check, PoolProxy};

    fn entry(id: &str, ok: bool, country: &str, latency: u64, used_by: &[&str]) -> PoolEntry {
        let check = Check { ok, country: ok.then(|| country.to_string()), latency_ms: Some(latency), ..Default::default() };
        PoolEntry {
            proxy: PoolProxy { id: id.into(), check: Some(check), ..Default::default() },
            used_by: used_by.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn spares_are_working_unused_of_the_country_and_fastest_first() {
        let pool = vec![
            entry("slow", true, "IN", 900, &[]),
            entry("used", true, "IN", 10, &["p2"]),
            entry("dead", false, "IN", 10, &["p1"]),
            entry("other", true, "US", 10, &[]),
            entry("fast", true, "IN", 100, &[]),
        ];
        let ids: Vec<&str> = spares(&pool, "IN").iter().map(|e| e.proxy.id.as_str()).collect();
        assert_eq!(ids, ["fast", "slow"]);
        assert_eq!(dead_proxy(&pool, "p1").unwrap().proxy.id, "dead");
        assert!(dead_proxy(&pool, "p2").is_none());
    }

    #[test]
    fn the_watch_defaults_to_half_an_hour_and_refuses_a_busy_loop() {
        let conn = crate::db::memory();
        assert_eq!(load(&conn).unwrap(), Watch::default());
        assert!(store(&conn, &Watch { minutes: 1, auto_replace: false }).is_err());
        store(&conn, &Watch { minutes: 0, auto_replace: true }).unwrap();
        assert_eq!(load(&conn).unwrap(), Watch { minutes: 0, auto_replace: true });
    }

    #[test]
    fn sticky_proxy_sessions_rotate_and_errors_are_recognized() {
        let oxy = "http://customer-me-cc-us-sessid-abc12345-sesstime-30:pw@pr.oxylabs.io:7777";
        let oxy_next = with_new_proxy_session(oxy).unwrap();
        assert_ne!(oxy_next, oxy);
        assert!(oxy_next.starts_with("http://customer-me-cc-us-sessid-") && oxy_next.ends_with("-sesstime-30:pw@pr.oxylabs.io:7777"));

        let brd = "http://brd-customer-c1-zone-res-country-in-session-987654:pw@brd.superproxy.io:33335";
        let brd_next = with_new_proxy_session(brd).unwrap();
        assert_ne!(brd_next, brd);
        assert!(brd_next.contains("-session-"));

        let ipr = "socks5://user:basepw_country-us_session-a1b2c3d4_lifetime-30m@geo.iproyal.com:32325";
        let ipr_next = with_new_proxy_session(ipr).unwrap();
        assert_ne!(ipr_next, ipr);
        assert!(ipr_next.starts_with("socks5://user:basepw_country-us_session-") && ipr_next.ends_with("_lifetime-30m@geo.iproyal.com:32325"));

        // Plain passwords or proxies without sticky sessions are untouched.
        assert!(with_new_proxy_session("http://user:session-abc@host:8080").is_none());
        assert!(with_new_proxy_session("socks5://u:p@host:1080").is_none());

        assert!(is_proxy_connect_error("Couldn't open the browser: The proxy didn't connect within 60 seconds (timeout)."));
        assert!(is_proxy_connect_error("The proxy at 1.2.3.4:1080 didn't answer within 5 s. The profile wasn't opened."));
        assert!(!is_proxy_connect_error("No license key is free right now."));
        assert_eq!(format_ip_change(Some("1.2.3.4"), Some("5.6.7.8"), Some("US")), "IP changed from 1.2.3.4 to 5.6.7.8 (US).");
        assert_eq!(format_ip_change(None, Some("5.6.7.8"), Some("DE")), "Previous IP unknown → new IP 5.6.7.8 (DE).");
    }
}
