//! The proxy pool: proxies kept apart from any profile, each with what its last check found (does it answer, its
//! exit IP and country, how fast) and, for a mobile proxy, how it gets a new IP: the provider's link, or the Android
//! phone it runs on, whose airplane mode Masq turns on and off over adb. A profile uses one by having its address;
//! the pool hands out the healthy ones nobody uses.
use crate::db::Missing;
use crate::profiles::{check_proxy, Profile};
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// What the last check of a proxy found.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Check {
    pub at: String,
    pub ok: bool,
    pub ip: Option<String>,
    /// ISO code of the exit IP's country (GR, US, …).
    pub country: Option<String>,
    pub timezone: Option<String>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct PoolProxy {
    pub id: String,
    pub address: String,
    /// The provider's link that gives this proxy a new exit IP when it is opened (mobile proxies); empty if none.
    pub change_url: String,
    /// The Android phone this proxy runs on, switched over adb for a new IP. A proxy has this or a link, not both.
    pub phone: Option<AndroidPhone>,
    pub created_at: String,
    pub check: Option<Check>,
    /// What the provider calls it, for a proxy Masq took from the provider's account; empty if pasted.
    pub name: String,
    /// The Mobilerun Connect proxy it is, when it was taken from the person's Mobilerun account; empty if not.
    pub mobilerun_id: String,
    /// The Mobilerun phone that goes online through it too, when it was taken for a profile to share that phone's IP;
    /// empty if not.
    pub phone_id: String,
    /// The country of its last check that answered: a dead proxy's replacement is matched by it.
    pub last_country: String,
}

/// An Android phone connected to this computer by adb, and how it gets a new IP.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct AndroidPhone {
    /// adb's serial for it.
    pub serial: String,
    pub model: String,
    pub way: PhoneWay,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PhoneWay {
    /// Airplane mode on, then off: the most reliable new IP, but it also turns off the phone's hotspot and Wi-Fi.
    #[default]
    Airplane,
    /// Only mobile data off, then on: keeps a hotspot the computer reaches the proxy through.
    Data,
}

/// A pool proxy as the app shows it: with the profiles that use it.
#[derive(Serialize, Clone, Debug)]
pub struct PoolEntry {
    #[serde(flatten)]
    pub proxy: PoolProxy,
    pub used_by: Vec<String>,
}

/// The same proxy, however it was written: no scheme means http, and the scheme's case doesn't matter.
pub fn same_address(a: &str, b: &str) -> bool {
    fn norm(s: &str) -> String {
        let s = s.trim();
        match s.split_once("://") {
            Some((scheme, rest)) => format!("{}://{rest}", scheme.to_ascii_lowercase()),
            None if !s.is_empty() => format!("http://{s}"),
            None => String::new(),
        }
    }
    !a.trim().is_empty() && norm(a) == norm(b)
}

/// A change link must be a web address: it is opened, never run.
pub fn check_change_url(url: &str) -> Result<()> {
    let u = url.trim();
    if !u.is_empty() && !(u.starts_with("https://") || u.starts_with("http://")) || u.chars().any(char::is_whitespace) {
        bail!("A change-IP link is a web address starting with https:// or http://.");
    }
    Ok(())
}

fn save(conn: &Connection, p: &PoolProxy) -> Result<()> {
    conn.execute(
        "INSERT INTO proxies (id, data, created_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![p.id, serde_json::to_string(p)?, p.created_at],
    )?;
    Ok(())
}

pub fn list(conn: &Connection) -> Result<Vec<PoolProxy>> {
    let mut stmt = conn.prepare("SELECT data FROM proxies ORDER BY created_at, id")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for data in rows {
        out.push(serde_json::from_str(&data?)?);
    }
    Ok(out)
}

pub fn get(conn: &Connection, id: &str) -> Result<PoolProxy> {
    let data: Option<String> = conn.query_row("SELECT data FROM proxies WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    match data {
        Some(d) => Ok(serde_json::from_str(&d)?),
        None => bail!(Missing("Proxy not found")),
    }
}

/// The pool, each proxy with the profiles whose address is its own.
pub fn entries(conn: &Connection, profiles: &[Profile]) -> Result<Vec<PoolEntry>> {
    Ok(list(conn)?
        .into_iter()
        .map(|proxy| {
            let used_by = profiles.iter().filter(|p| same_address(&p.fields.proxy, &proxy.address)).map(|p| p.id.clone()).collect();
            PoolEntry { proxy, used_by }
        })
        .collect())
}

/// What adding some lines did.
#[derive(Serialize, Debug, PartialEq)]
pub struct Added {
    pub added: Vec<String>,
    /// Already in the pool.
    pub duplicates: usize,
}

/// Adds one proxy per line; blank lines are skipped and one already in the pool isn't added twice. A line Masq
/// can't use refuses the lot, naming its line, so nothing is half added.
pub fn add(conn: &Connection, lines: &[String]) -> Result<Added> {
    let mut have = list(conn)?;
    let tx = conn.unchecked_transaction()?;
    let mut out = Added { added: vec![], duplicates: 0 };
    for (i, line) in lines.iter().enumerate() {
        let address = line.trim();
        if address.is_empty() {
            continue;
        }
        if let Err(e) = check_proxy(address) {
            bail!("Line {}: {e}", i + 1);
        }
        if have.iter().any(|p| same_address(&p.address, address)) {
            out.duplicates += 1;
            continue;
        }
        let p = PoolProxy {
            id: uuid::Uuid::new_v4().to_string(),
            address: address.to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
            ..Default::default()
        };
        save(&tx, &p)?;
        out.added.push(p.id.clone());
        have.push(p);
    }
    tx.commit()?;
    Ok(out)
}

/// Puts a proxy taken from a provider's account into the pool, or, when it is there already (by its id there or its
/// address), brings that one up to date. Answers the pool proxy.
pub fn keep(conn: &Connection, address: &str, name: &str, mobilerun_id: &str) -> Result<PoolProxy> {
    check_proxy(address)?;
    let have = list(conn)?;
    let mut p = match have.into_iter().find(|p| (!mobilerun_id.is_empty() && p.mobilerun_id == mobilerun_id) || same_address(&p.address, address)) {
        Some(p) => p,
        None => PoolProxy { id: uuid::Uuid::new_v4().to_string(), created_at: chrono::Utc::now().to_rfc3339(), ..Default::default() },
    };
    if !same_address(&p.address, address) {
        p.check = None; // another address: what the last check found was about the old one
        p.last_country.clear();
    }
    p.address = address.to_string();
    p.name = name.to_string();
    p.mobilerun_id = mobilerun_id.to_string();
    save(conn, &p)?;
    Ok(p)
}

/// Notes that phone `phone_id` goes online through pool proxy `id` (the one a profile shares that phone's IP by).
/// A phone goes online through one proxy at a time: the one it was marked with before is no longer its own.
pub fn link_phone(conn: &Connection, id: &str, phone_id: &str) -> Result<PoolProxy> {
    let mut p = get(conn, id)?;
    unlink_phone(conn, phone_id)?;
    p.phone_id = phone_id.to_string();
    save(conn, &p)?;
    Ok(p)
}

/// Clears the mark of phone `phone_id` from the pool (the phone was deleted, or put on another network): a proxy
/// marked as a phone's is offered to no other phone. Answers whether any had it.
pub fn unlink_phone(conn: &Connection, phone_id: &str) -> Result<bool> {
    let mut changed = false;
    for mut p in list(conn)?.into_iter().filter(|p| !phone_id.is_empty() && p.phone_id == phone_id) {
        p.phone_id.clear();
        save(conn, &p)?;
        changed = true;
    }
    Ok(changed)
}

/// Sets or clears the proxy's change-IP link; a link takes the place of a phone.
pub fn set_change_url(conn: &Connection, id: &str, url: &str) -> Result<PoolProxy> {
    check_change_url(url)?;
    let mut p = get(conn, id)?;
    p.change_url = url.trim().to_string();
    if !p.change_url.is_empty() {
        p.phone = None;
    }
    save(conn, &p)?;
    Ok(p)
}

/// Sets or clears the phone the proxy runs on; a phone takes the place of a link.
pub fn set_phone(conn: &Connection, id: &str, phone: Option<AndroidPhone>) -> Result<PoolProxy> {
    if let Some(ph) = &phone {
        let s = ph.serial.trim();
        if s.is_empty() || s.starts_with('-') || s.chars().any(char::is_whitespace) {
            bail!("Choose a phone from the list.");
        }
    }
    let mut p = get(conn, id)?;
    if phone.is_some() {
        p.change_url.clear();
    }
    p.phone = phone;
    save(conn, &p)?;
    Ok(p)
}

pub fn record(conn: &Connection, id: &str, check: Check) -> Result<()> {
    let mut p = get(conn, id)?;
    // A failed check finds no country, so the one it was last seen in is kept.
    if let Some(c) = check.country.clone().or_else(|| p.check.as_ref().and_then(|old| old.country.clone())) {
        p.last_country = c;
    }
    p.check = Some(check);
    save(conn, &p)
}

/// A proxy that has just passed its check, and the profile to put on it; none: it stays in the pool as a spare.
#[derive(Deserialize, Clone, Debug)]
pub struct Tested {
    pub address: String,
    pub check: Check,
    #[serde(default)]
    pub profile_id: Option<String>,
}

/// Keeps tested proxies in the pool with what their check found, and puts each named profile on its own with Match
/// the exit IP on. All of it happens, or none.
pub fn adopt(conn: &Connection, name: &str, items: &[Tested]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for item in items {
        if !item.check.ok {
            bail!("Only a proxy that passed its check can be assigned.");
        }
        let p = keep(&tx, item.address.trim(), name, "")?;
        record(&tx, &p.id, item.check.clone())?;
        if let Some(id) = &item.profile_id {
            let mut fields = crate::profiles::get(&tx, id)?.fields;
            fields.proxy = p.address;
            fields.geoip = true;
            crate::profiles::update(&tx, id, fields)?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Takes proxies out of the pool. Profiles that use one keep its address.
pub fn delete(conn: &Connection, ids: &[String]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        tx.execute("DELETE FROM proxies WHERE id = ?1", [id])?;
    }
    tx.commit()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// What the app asks of the pool
// ---------------------------------------------------------------------------

use crate::core::Core;
use serde_json::{json, Value};
use std::sync::Arc;

/// How many proxies are checked at the same time.
const CHECKS_AT_ONCE: usize = 6;

impl Core {
    pub fn proxy_pool(&self) -> Result<Vec<PoolEntry>> {
        let profiles = self.list()?;
        self.with_db(|c| entries(c, &profiles))
    }

    pub fn proxies_add(&self, lines: &[String]) -> Result<Added> {
        let added = self.with_db(|c| add(c, lines))?;
        (self.notify)("proxies-changed", Value::Null);
        Ok(added)
    }

    pub fn proxies_adopt(&self, name: &str, items: &[Tested]) -> Result<()> {
        self.with_db(|c| adopt(c, name, items))?;
        (self.notify)("profiles-changed", Value::Null);
        (self.notify)("proxies-changed", Value::Null);
        Ok(())
    }

    pub fn proxies_delete(&self, ids: &[String]) -> Result<()> {
        self.with_db(|c| delete(c, ids))?;
        (self.notify)("proxies-changed", Value::Null);
        Ok(())
    }

    pub fn proxy_set_change_url(&self, id: &str, url: &str) -> Result<PoolProxy> {
        let p = self.with_db(|c| set_change_url(c, id, url))?;
        (self.notify)("proxies-changed", Value::Null);
        Ok(p)
    }

    pub fn proxy_set_phone(&self, id: &str, phone: Option<AndroidPhone>) -> Result<PoolProxy> {
        let p = self.with_db(|c| set_phone(c, id, phone))?;
        (self.notify)("proxies-changed", Value::Null);
        Ok(p)
    }

    /// The Android phones this computer reaches over adb (fetching adb the first time it has none).
    pub async fn android_phones(&self) -> Result<Value> {
        let s = self.settings()?;
        crate::runner::oneshot(&s, &self.paths.engines(), "android_phones", Value::Null, &self.paths.root).await
    }

    /// Asks one address for its exit (through it), as Test Proxy does, and says what it found.
    pub(crate) async fn probe(&self, address: &str) -> Check {
        let at = chrono::Utc::now().to_rfc3339();
        match self.test_proxy(address).await {
            Ok(v) => Check {
                at,
                ok: true,
                ip: v["ip"].as_str().map(str::to_string),
                country: v["country"].as_str().map(str::to_string),
                timezone: v["timezone"].as_str().map(str::to_string),
                latency_ms: v["latency_ms"].as_u64(),
                error: None,
            },
            Err(e) => Check { at, ok: false, error: Some(format!("{e:#}")), ..Default::default() },
        }
    }

    /// Checks these pool proxies, a few at a time; the app is told as each one is done. Answers how many answered.
    pub async fn proxies_check(self: &Arc<Self>, ids: Vec<String>) -> Result<usize> {
        self.proxies_check_with(ids, false).await
    }

    /// `proxies_check`; with `twice`, a proxy that worked before is asked again before it is called dead.
    pub(crate) async fn proxies_check_with(self: &Arc<Self>, ids: Vec<String>, twice: bool) -> Result<usize> {
        let pool = self.with_db(list)?;
        let todo: Vec<PoolProxy> = ids.iter().filter_map(|id| pool.iter().find(|p| &p.id == id).cloned()).collect();
        if todo.len() != ids.len() {
            bail!(Missing("Proxy not found"));
        }
        let gate = Arc::new(tokio::sync::Semaphore::new(CHECKS_AT_ONCE));
        let mut jobs = tokio::task::JoinSet::new();
        for p in todo {
            let (core, gate) = (self.clone(), gate.clone());
            jobs.spawn(async move {
                let _turn = gate.acquire_owned().await;
                let mut check = core.probe(&p.address).await;
                if twice && !check.ok && p.check.as_ref().is_some_and(|c| c.ok) {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    check = core.probe(&p.address).await;
                }
                let ok = check.ok;
                // Taken out of the pool meanwhile: nothing to record.
                if core.with_db(|c| record(c, &p.id, check)).is_ok() {
                    (core.notify)("proxies-changed", json!(p.id));
                }
                ok
            });
        }
        let mut answered = 0;
        while let Some(done) = jobs.join_next().await {
            answered += usize::from(done.unwrap_or(false));
        }
        Ok(answered)
    }

    /// Opens the proxy's change-IP link, or switches the phone it runs on, waits for it to move, and checks it
    /// again. Answers the IP it had before, what the check found now, and the way it was changed (link, airplane,
    /// data: an older Android has no airplane-mode command, and gets its mobile data switched instead).
    pub async fn proxy_change_ip(&self, id: &str) -> Result<Value> {
        let p = self.with_db(|c| get(c, id))?;
        if p.change_url.is_empty() && p.phone.is_none() {
            bail!("This proxy has no way to change its IP. Add your provider's change-IP link, or the Android phone it runs on.");
        }
        let before = match p.check.as_ref().and_then(|c| c.ip.clone()) {
            Some(ip) => Some(ip),
            None => self.probe(&p.address).await.ip,
        };
        let s = self.settings()?;
        let way = match &p.phone {
            Some(ph) => {
                let done = crate::runner::oneshot(&s, &self.paths.engines(), "android_new_ip", json!({ "serial": ph.serial, "way": ph.way }), &self.paths.root).await?;
                done["way"].as_str().unwrap_or("airplane").to_string()
            }
            None => {
                crate::runner::oneshot(&s, &self.paths.engines(), "proxy_change_ip", json!({ "url": p.change_url }), &self.paths.root).await?;
                "link".to_string()
            }
        };
        // A mobile proxy takes a few seconds to come back on its new IP.
        let mut check = Check::default();
        for wait in [5, 10] {
            tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
            check = self.probe(&p.address).await;
            if check.ok && check.ip != before {
                break;
            }
        }
        self.with_db(|c| record(c, id, check.clone()))?;
        (self.notify)("proxies-changed", json!(id));
        Ok(json!({ "before": before, "check": check, "way": way }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::profiles::{self, ProfileFields};

    #[test]
    fn proxies_are_added_once_each_and_a_bad_line_adds_none() {
        let conn = crate::db::memory();
        let got = add(&conn, &["socks5://u:p@h1:1080".into(), "".into(), "  h2:3128 ".into(), "SOCKS5://u:p@h1:1080".into()]).unwrap();
        assert_eq!((got.added.len(), got.duplicates), (2, 1));
        assert_eq!(list(&conn).unwrap()[1].address, "h2:3128");
        assert_eq!(add(&conn, &["http://h2:3128".into()]).unwrap().duplicates, 1, "no scheme is http");
        let said = add(&conn, &["h3:80".into(), "1.2.3.4:8000:user:secret".into()]).unwrap_err().to_string();
        assert!(said.starts_with("Line 2:") && !said.contains("secret"), "{said}");
        assert_eq!(list(&conn).unwrap().len(), 2, "nothing of a refused paste is kept");
    }

    #[test]
    fn tested_proxies_are_assigned_with_match_the_exit_ip_or_not_at_all() {
        let t = tempfile::tempdir().unwrap();
        let paths = Paths::new(t.path().join("data"), t.path().join("cache"));
        let conn = crate::db::memory();
        let p = profiles::create(&conn, &paths, ProfileFields { geoip: false, ..Default::default() }).unwrap();
        let ok = Check { ok: true, country: Some("IN".into()), ..Default::default() };
        let item = |address: &str, profile_id: Option<&str>| Tested { address: address.into(), check: ok.clone(), profile_id: profile_id.map(str::to_string) };
        assert!(adopt(&conn, "India", &[item("h1:80", Some(&p.id)), item("h2:80", Some("gone"))]).is_err());
        assert!(list(&conn).unwrap().is_empty() && profiles::get(&conn, &p.id).unwrap().fields.proxy.is_empty());
        adopt(&conn, "India", &[item("h1:80", Some(&p.id)), item("h2:80", None)]).unwrap();
        let fields = profiles::get(&conn, &p.id).unwrap().fields;
        assert_eq!((fields.proxy.as_str(), fields.geoip), ("h1:80", true));
        assert_eq!(list(&conn).unwrap().len(), 2);
        assert_eq!(list(&conn).unwrap().iter().filter(|x| x.last_country == "IN").count(), 2);
    }

    #[test]
    fn a_proxy_from_mobilerun_is_kept_once_and_follows_its_new_address() {
        let conn = crate::db::memory();
        add(&conn, &["socks5://u1:old@connect.mobilerun.ai:11080".into()]).unwrap();
        let pasted = list(&conn).unwrap()[0].clone();
        record(&conn, &pasted.id, Check { ok: true, ..Default::default() }).unwrap();
        // The same address, pasted before: it is that one, now named and known by its Mobilerun id, still checked.
        let a = keep(&conn, "socks5://u1:old@connect.mobilerun.ai:11080", "India · Residential", "m1").unwrap();
        assert_eq!((a.id.as_str(), a.name.as_str(), a.mobilerun_id.as_str(), a.check.is_some()), (pasted.id.as_str(), "India · Residential", "m1", true));
        // A new password at Mobilerun: the same pool proxy, on its new address, to be checked again.
        let b = keep(&conn, "socks5://u1:new@connect.mobilerun.ai:11080", "India · Residential", "m1").unwrap();
        assert_eq!((b.id.as_str(), b.address.as_str(), b.check.is_none()), (pasted.id.as_str(), "socks5://u1:new@connect.mobilerun.ai:11080", true));
        let c = keep(&conn, "socks5://u2:x@connect.mobilerun.ai:11080", "US · Residential", "m2").unwrap();
        assert_ne!(c.id, b.id);
        assert_eq!(list(&conn).unwrap().len(), 2);
        assert!(keep(&conn, "ftp://h:1", "x", "m3").is_err());
    }

    #[test]
    fn a_proxy_knows_its_profiles_its_check_and_its_change_link() {
        let conn = crate::db::memory();
        let paths = Paths::new("/data".into(), "/cache".into());
        let id = add(&conn, &["socks5://u:p@h1:1080".into(), "h2:3128".into()]).unwrap().added[0].clone();
        let a = profiles::create(&conn, &paths, ProfileFields { proxy: "socks5://u:p@h1:1080".into(), ..Default::default() }).unwrap();
        profiles::create(&conn, &paths, ProfileFields { proxy: "h9:1".into(), ..Default::default() }).unwrap();
        let all = entries(&conn, &profiles::list(&conn).unwrap()).unwrap();
        assert_eq!((all[0].used_by.clone(), all[1].used_by.len()), (vec![a.id.clone()], 0));

        record(&conn, &id, Check { ok: true, ip: Some("5.6.7.8".into()), country: Some("GR".into()), ..Default::default() }).unwrap();
        assert_eq!(get(&conn, &id).unwrap().check.unwrap().country.as_deref(), Some("GR"));
        assert!(set_change_url(&conn, &id, "javascript:alert(1)").is_err() && set_change_url(&conn, &id, "https://x y").is_err());
        assert_eq!(set_change_url(&conn, &id, " https://api.provider.example/rotate?key=k ").unwrap().change_url, "https://api.provider.example/rotate?key=k");
        assert!(same_address("socks5://u:p@h1:1080", "SOCKS5://u:p@h1:1080 ") && !same_address("", "") && !same_address("h:1", "h:2"));

        // A phone takes the place of the link, and a link the place of a phone; a stored one reads back the same.
        let phone = AndroidPhone { serial: "R58M12345XY".into(), model: "SM G973F".into(), way: PhoneWay::Data };
        let got = set_phone(&conn, &id, Some(phone.clone())).unwrap();
        assert_eq!((got.change_url.as_str(), get(&conn, &id).unwrap().phone), ("", Some(phone.clone())));
        assert_eq!(serde_json::to_value(&phone).unwrap()["way"], "data");
        for bad in ["", "-s", "a b"] {
            assert!(set_phone(&conn, &id, Some(AndroidPhone { serial: bad.into(), ..Default::default() })).is_err(), "{bad:?}");
        }
        assert_eq!(set_change_url(&conn, &id, "https://p.example/rotate").unwrap().phone, None);
        set_phone(&conn, &id, Some(phone)).unwrap();
        assert_eq!(set_change_url(&conn, &id, "").unwrap().phone.map(|p| p.way), Some(PhoneWay::Data), "clearing a link keeps the phone");
        assert_eq!(set_phone(&conn, &id, None).unwrap().phone, None);

        delete(&conn, std::slice::from_ref(&id)).unwrap();
        assert!(get(&conn, &id).unwrap_err().downcast_ref::<Missing>().is_some());
        assert_eq!(profiles::get(&conn, &a.id).unwrap().fields.proxy, "socks5://u:p@h1:1080", "a profile keeps its address");
    }

    #[test]
    fn a_phone_is_marked_on_one_proxy_at_a_time_and_its_mark_goes_with_it() {
        let conn = crate::db::memory();
        let ids = add(&conn, &["h1:1".into(), "h2:2".into(), "h3:3".into()]).unwrap().added;
        let phone = |id: &str| get(&conn, id).unwrap().phone_id;
        link_phone(&conn, &ids[0], "ph1").unwrap();
        link_phone(&conn, &ids[2], "ph2").unwrap();
        // Put on another proxy: the first is free for another phone again, and the other phone's stays.
        link_phone(&conn, &ids[1], "ph1").unwrap();
        assert_eq!((phone(&ids[0]), phone(&ids[1]), phone(&ids[2])), ("".into(), "ph1".into(), "ph2".into()));
        // Deleted, or put on a Mobilerun IP in a country: no pool proxy is its own.
        assert!(unlink_phone(&conn, "ph1").unwrap());
        assert!(!unlink_phone(&conn, "ph1").unwrap() && !unlink_phone(&conn, "").unwrap());
        assert_eq!((phone(&ids[1]), phone(&ids[2])), ("".into(), "ph2".into()));
    }
}
