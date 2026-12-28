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
        // Two at once could hand the same spare to two profiles.
        static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _turn = ONE_AT_A_TIME.lock().await;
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
}
