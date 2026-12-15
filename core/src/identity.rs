//! A flow changing its own profile while it runs: a new fingerprint seed, another proxy, a new IP on the same proxy,
//! or a new Mobilerun proxy. The runner asks (an `ask` event on its output), the core changes the stored profile and
//! answers with it on the runner's input, and the runner opens the browser again with it if the step says so
//! (runner.py `Session.reopen`). Only a profile that a flow is running in may ask.
use crate::core::{Core, Role};
use crate::profiles;
use crate::proxies::{self, PoolEntry};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::sync::Arc;

/// How long a step waits, at most, for Mobilerun to set up a new proxy.
const MOBILERUN_WAIT: u64 = 300;

/// What a random pick from the pool may take.
#[derive(Default, Debug)]
pub struct Want<'a> {
    /// Not on any profile but this one.
    pub unused: bool,
    /// Its last check passed.
    pub working: bool,
    /// Its last check's exit country (two letters); empty for any.
    pub country: &'a str,
}

/// The pool proxies a random pick for `profile_id` may choose from: never the one it has now.
pub fn candidates<'a>(pool: &'a [PoolEntry], profile_id: &str, current: &str, want: &Want) -> Vec<&'a PoolEntry> {
    pool.iter()
        .filter(|e| current.trim().is_empty() || !proxies::same_address(&e.proxy.address, current))
        .filter(|e| !want.unused || e.used_by.iter().all(|p| p == profile_id))
        .filter(|e| !want.working || e.proxy.check.as_ref().map(|c| c.ok).unwrap_or(false))
        .filter(|e| {
            want.country.trim().is_empty()
                || e.proxy.check.as_ref().and_then(|c| c.country.as_deref()).map(|c| c.eq_ignore_ascii_case(want.country.trim())).unwrap_or(false)
        })
        .collect()
}

/// What a step may show of a proxy: its name, or where it is, never its login.
pub fn shown(p: &proxies::PoolProxy) -> String {
    if !p.name.trim().is_empty() {
        return p.name.trim().to_string();
    }
    let rest = p.address.split_once("://").map(|(_, r)| r).unwrap_or(&p.address);
    rest.rsplit_once('@').map(|(_, h)| h).unwrap_or(rest).to_string()
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("").trim()
}

impl Core {
    /// Answers a runner's `ask` event, on its input.
    pub(crate) async fn answer_ask(self: &Arc<Self>, profile_id: &str, ev: Value) {
        let result = match ev["what"].as_str() {
            Some("profile_change") => self.profile_change(profile_id, &ev["change"]).await,
            _ => Err(anyhow!("Masq doesn't know that question.")),
        };
        let line = match result {
            Ok(data) => json!({ "cmd": "answer", "id": ev["id"], "ok": true, "data": data }),
            Err(e) => json!({ "cmd": "answer", "id": ev["id"], "ok": false, "error": format!("{e:#}") }),
        };
        let _ = self.sup.post(profile_id, line);
    }

    /// Changes a profile a flow is running in, as a step asked. Answers the profile as a launch gives it to the runner,
    /// and what was done (`proxy`: the proxy now on it, as it may be shown; `ip`: a new IP's check).
    pub(crate) async fn profile_change(self: &Arc<Self>, id: &str, change: &Value) -> Result<Value> {
        if crate::runner::is_remote(id) {
            bail!("Only a profile's own browser can change its fingerprint or proxy.");
        }
        if self.claims.lock().unwrap().get(id) != Some(&Role::Flow) {
            bail!("Only a flow running in this profile can change it.");
        }
        let current = self.get(id)?.fields.proxy;
        let mut said = json!({});
        match text(change, "kind") {
            "seed" => self.reseed(&[id.to_string()])?,
            "proxy" => {
                let address = match text(change, "use") {
                    "pool" => {
                        let pid = text(change, "proxy_id");
                        if pid.is_empty() {
                            bail!("Choose the proxy from your list.");
                        }
                        let p = self.with_db(|c| proxies::get(c, pid)).map_err(|_| anyhow!("That proxy isn't in your list any more."))?;
                        said["proxy"] = json!(shown(&p));
                        p.address
                    }
                    "random" => {
                        let pool = self.proxy_pool()?;
                        let want = Want { unused: change["unused"] != false, working: change["working"] == true, country: text(change, "country") };
                        let fits = candidates(&pool, id, &current, &want);
                        if fits.is_empty() {
                            let mut why = vec![];
                            if want.unused { why.push("not on another profile".to_string()) }
                            if want.working { why.push("passed its last check".to_string()) }
                            if !want.country.is_empty() { why.push(format!("in {}", want.country.to_uppercase())) }
                            bail!("No other proxy in your list {}.", if why.is_empty() { "to change to".into() } else { format!("is {}", why.join(" and ")) });
                        }
                        let p = &fits[(uuid::Uuid::new_v4().as_u128() % fits.len() as u128) as usize].proxy;
                        said["proxy"] = json!(shown(p));
                        p.address.clone()
                    }
                    "address" => {
                        let a = text(change, "address");
                        if a.is_empty() {
                            bail!("Give the proxy's address.");
                        }
                        said["proxy"] = json!(shown(&proxies::PoolProxy { address: a.into(), ..Default::default() }));
                        a.to_string()
                    }
                    "none" => String::new(),
                    "ip" => {
                        if current.trim().is_empty() {
                            bail!("This profile has no proxy to get a new IP on.");
                        }
                        let pool = self.with_db(proxies::list)?;
                        let p = pool.iter().find(|p| proxies::same_address(&p.address, &current))
                            .ok_or_else(|| anyhow!("This profile's proxy isn't in your list under Proxies, so Masq doesn't know how to change its IP. Add it there with its change-IP link."))?;
                        said = self.proxy_change_ip(&p.id).await?;
                        said["proxy"] = json!(shown(p));
                        current.clone()
                    }
                    other => bail!("Masq doesn't change a proxy to “{other}”."),
                };
                if !proxies::same_address(&address, &current) || address.trim().is_empty() != current.trim().is_empty() {
                    // `update` checks the address as the editor does: one it refuses never reaches the browser.
                    self.with_db(|c| profiles::set_proxies(c, &[(id.to_string(), address)]))?;
                }
            }
            "mobilerun" => {
                let country = text(change, "country");
                if country.is_empty() {
                    bail!("Choose the country for the Mobilerun proxy.");
                }
                let made = self.mobilerun_proxy_create(country, "residential").await?;
                let wait = change["wait"].as_u64().unwrap_or(120).clamp(10, MOBILERUN_WAIT);
                let p = self.mobilerun_proxy_take(&made.id, wait).await?;
                said["proxy"] = json!(shown(&p));
                said["country"] = json!(made.country.to_uppercase());
                if change["use"] != false {
                    self.with_db(|c| profiles::set_proxies(c, &[(id.to_string(), p.address.clone())]))?;
                }
            }
            other => bail!("Masq doesn't make the change “{other}”."),
        }
        (self.notify)("profiles-changed", json!(id));
        let p = self.get(id)?;
        said["profile"] = serde_json::to_value(&p)?;
        said["seed"] = json!(p.fields.fingerprint_seed);
        Ok(said)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxies::{Check, PoolProxy};

    fn entry(id: &str, address: &str, used_by: &[&str], ok: Option<(bool, &str)>) -> PoolEntry {
        PoolEntry {
            proxy: PoolProxy {
                id: id.into(),
                address: address.into(),
                check: ok.map(|(ok, c)| Check { ok, country: Some(c.into()), ..Default::default() }),
                ..Default::default()
            },
            used_by: used_by.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn a_random_proxy_is_picked_only_from_those_that_fit() {
        let pool = vec![
            entry("now", "http://a:1", &["me"], Some((true, "US"))),
            entry("taken", "http://b:1", &["other"], Some((true, "US"))),
            entry("free-de", "http://c:1", &[], Some((true, "DE"))),
            entry("free-bad", "http://d:1", &[], Some((false, "US"))),
            entry("unchecked", "socks5://u:p@e:1", &[], None),
        ];
        let ids = |w: Want| candidates(&pool, "me", "HTTP://a:1", &w).iter().map(|e| e.proxy.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(Want::default()), ["taken", "free-de", "free-bad", "unchecked"], "never the one it has");
        assert_eq!(ids(Want { unused: true, ..Default::default() }), ["free-de", "free-bad", "unchecked"]);
        assert_eq!(ids(Want { unused: true, working: true, ..Default::default() }), ["free-de"]);
        assert_eq!(ids(Want { country: "us", ..Default::default() }), ["taken", "free-bad"]);
        assert!(ids(Want { unused: true, working: true, country: "US" }).is_empty());
    }

    #[test]
    fn a_proxy_is_shown_without_its_login() {
        assert_eq!(shown(&PoolProxy { address: "socks5://user:pa@ss@host.io:1080".into(), ..Default::default() }), "host.io:1080");
        assert_eq!(shown(&PoolProxy { address: "h:8080".into(), ..Default::default() }), "h:8080");
        assert_eq!(shown(&PoolProxy { address: "http://u:p@h:1".into(), name: " US · residential ".into(), ..Default::default() }), "US · residential");
    }
}
