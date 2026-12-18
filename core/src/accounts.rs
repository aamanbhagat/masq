//! Accounts the Sign up step made, or found already there: one per profile and site. With them, the way through each
//! site's sign-up the runner learned (its "route", shared by every profile), and the mails whose code or link was
//! used, so the same mail is never read twice.
//!
//! An account here never holds its password or 2FA secret: those go into the profile's saved logins for the site
//! (logins.rs, locked with this computer's key), where flows and the Logins tab find them. The runner streams what
//! it does as raw `{"event":"signup",…}` lines (not flow events, which are redacted and logged); they are handled
//! here, and nothing of them is ever written to a log.
use crate::core::Core;
use crate::db::Missing;
use crate::logins::{site_key, LoginInput};
use anyhow::{anyhow, bail, Result};
use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Component, Path};

/// What an account can be at: being made, made, its mail confirmed, waiting on the person, given up, one the
/// profile had before, or one the site said already exists.
pub const STATUSES: [&str; 7] = ["working", "created", "verified", "needs_you", "failed", "existing", "already"];
/// What the last Check account found ("" before any check).
pub const HEALTHS: [&str; 5] = ["", "logged_in", "logged_out", "needs_verification", "locked"];
/// A route is the runner's own notes on a site: kept as it sends it, up to this size.
const ROUTE_MAX: usize = 64 * 1024;
/// How many routes, and how many used mails per profile, go to a run.
const ROUTES_SENT: usize = 500;
const MAILS_SENT: usize = 1000;
/// The most screens and pictures one account keeps a record of.
const TRAIL_MAX: usize = 100;
const SHOTS_MAX: usize = 200;

/// A time as accounts store it: always the same width (seconds, UTC), so the store can compare them as text.
fn stamp_at(t: chrono::DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn stamp() -> String {
    stamp_at(Utc::now())
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Account {
    pub id: String,
    pub profile_id: String,
    /// The site's address as saved logins key it (example.com).
    pub site: String,
    pub url: String,
    pub email: String,
    pub username: String,
    /// One of `STATUSES`.
    pub status: String,
    /// Why it stopped, or what it waits on, in plain words.
    pub note: String,
    /// The kind of screen it stopped on; empty once done.
    pub screen: String,
    /// The AI's last idea when it stopped.
    pub suggestion: String,
    /// The exit IP's country (ISO 3166 alpha-2) when it was made.
    pub country: String,
    /// The kinds of screen it passed, in order.
    pub trail: Vec<String>,
    /// One of `HEALTHS`.
    pub health: String,
    pub checked_at: String,
    pub verified_at: String,
    pub has_totp: bool,
    /// Pictures of each screen, under the profile's state folder (runs/signup/).
    pub shots: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

fn parse(data: &str) -> Result<Account> {
    Ok(serde_json::from_str(data)?)
}

fn put(conn: &Connection, a: &Account) -> Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO accounts (id, profile_id, site, data, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![a.id, a.profile_id, a.site, serde_json::to_string(a)?, a.created_at, a.updated_at],
    )?;
    Ok(())
}

pub fn get(conn: &Connection, id: &str) -> Result<Account> {
    let data: Option<String> = conn.query_row("SELECT data FROM accounts WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    parse(&data.ok_or(Missing("Account not found"))?)
}

/// A profile's account on a site, if it has one.
pub fn by_site(conn: &Connection, profile_id: &str, site: &str) -> Result<Option<Account>> {
    let data: Option<String> = conn
        .query_row("SELECT data FROM accounts WHERE profile_id = ?1 AND site = ?2 ORDER BY created_at LIMIT 1", params![profile_id, site], |r| r.get(0))
        .optional()?;
    data.map(|d| parse(&d)).transpose()
}

/// Accounts, newest change first: one profile's, one site's, or all.
pub fn list(conn: &Connection, profile_id: Option<&str>, site: Option<&str>) -> Result<Vec<Account>> {
    let mut st = conn.prepare("SELECT data FROM accounts WHERE (?1 IS NULL OR profile_id = ?1) AND (?2 IS NULL OR site = ?2) ORDER BY updated_at DESC, id")?;
    let rows = st.query_map(params![profile_id, site], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.iter().map(|d| parse(d)).collect()
}

/// Takes what the runner said about an account into the store: onto the profile's account for the site when there
/// is one (what it didn't say stays as it was), else as a new one. An account has no place for a password or a 2FA
/// secret, so one sent inside it by mistake is dropped here, never stored.
pub fn upsert(conn: &Connection, profile_id: &str, incoming: &Value) -> Result<Account> {
    let named = incoming["site"].as_str().filter(|s| !s.trim().is_empty()).or_else(|| incoming["url"].as_str()).unwrap_or("");
    let site = site_key(named)?;
    let old = by_site(conn, profile_id, &site)?;
    let mut merged = match &old {
        Some(a) => serde_json::to_value(a)?,
        None => json!({}),
    };
    for (k, v) in incoming.as_object().into_iter().flatten() {
        if v.is_null() || matches!(k.as_str(), "id" | "profile_id" | "site" | "created_at" | "updated_at") {
            continue;
        }
        merged[k] = v.clone();
    }
    let mut a: Account = serde_json::from_value(merged).map_err(|e| anyhow!("The runner sent an account Masq can't read ({e})."))?;
    let now = stamp();
    a.id = old.as_ref().map(|o| o.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    a.profile_id = profile_id.to_string();
    a.site = site;
    // One that failed and is being tried again is made now, and counts towards today's limit (`site_counts`).
    let made = old.as_ref().filter(|o| !(o.status == "failed" && a.status == "working"));
    a.created_at = made.map(|o| o.created_at.clone()).unwrap_or_else(|| now.clone());
    a.updated_at = now;
    if !STATUSES.contains(&a.status.as_str()) {
        a.status = old.as_ref().map(|o| o.status.clone()).filter(|s| STATUSES.contains(&s.as_str())).unwrap_or_else(|| "working".into());
    }
    if !HEALTHS.contains(&a.health.as_str()) {
        a.health = String::new();
    }
    if a.trail.len() > TRAIL_MAX {
        a.trail.drain(..a.trail.len() - TRAIL_MAX);
    }
    if a.shots.len() > SHOTS_MAX {
        a.shots.drain(..a.shots.len() - SHOTS_MAX);
    }
    put(conn, &a)?;
    Ok(a)
}

/// Accounts still marked as being made (one profile's, or all) when nothing is making them any more: the browser or
/// Masq closed before the runner could say how it went. One whose password is saved can be finished by the person.
pub fn cut_off(conn: &Connection, profile_id: Option<&str>, note: &str) -> Result<usize> {
    Ok(conn.execute(
        "UPDATE accounts SET updated_at = ?3, data = json_set(data, '$.note', ?2, '$.updated_at', ?3, '$.status', CASE WHEN EXISTS
         (SELECT 1 FROM logins l WHERE l.profile_id = accounts.profile_id AND json_extract(l.data, '$.site') = accounts.site) THEN 'needs_you' ELSE 'failed' END)
         WHERE json_extract(data, '$.status') = 'working' AND (?1 IS NULL OR profile_id = ?1)",
        params![profile_id, note, stamp()],
    )?)
}

pub fn delete(conn: &Connection, id: &str) -> Result<Account> {
    let a = get(conn, id)?;
    conn.execute("DELETE FROM accounts WHERE id = ?1", [id])?;
    Ok(a)
}

/// A profile deleted takes its accounts and its used mails with it. (Its logins go in logins.rs.)
pub fn delete_profile(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute("DELETE FROM accounts WHERE profile_id = ?1", [profile_id])?;
    conn.execute("DELETE FROM used_mails WHERE profile_id = ?1", [profile_id])?;
    Ok(())
}

/// Accounts made on each site since `since`, every profile counted: what the limit of new accounts per site a day
/// goes by. Accounts the profile had before (existing, already) weren't made.
pub fn site_counts(conn: &Connection, since: chrono::DateTime<Utc>) -> Result<Map<String, Value>> {
    let mut st = conn.prepare(
        "SELECT site, COUNT(*) FROM accounts WHERE created_at >= ?1
         AND coalesce(json_extract(data, '$.status'), '') NOT IN ('existing', 'already') GROUP BY site",
    )?;
    let rows = st.query_map([stamp_at(since)], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    let mut out = Map::new();
    for r in rows {
        let (site, n) = r?;
        out.insert(site, json!(n));
    }
    Ok(out)
}

/// Keeps what the runner learned about a site's sign-up, in place of what it knew before.
pub fn route_save(conn: &Connection, site: &str, route: &Value) -> Result<()> {
    let site = site_key(site)?;
    if !route.is_object() {
        bail!("A sign-up route is an object.");
    }
    let mut route = route.clone();
    let now = stamp();
    route["site"] = json!(site);
    route["updated_at"] = json!(now);
    let data = serde_json::to_string(&route)?;
    if data.len() > ROUTE_MAX {
        bail!("The sign-up route for {site} is too big to keep.");
    }
    conn.execute("INSERT OR REPLACE INTO signup_routes (site, data, updated_at) VALUES (?1, ?2, ?3)", params![site, data, now])?;
    Ok(())
}

/// The routes, newest first, at most `limit`.
pub fn routes(conn: &Connection, limit: usize) -> Result<Vec<Value>> {
    let mut st = conn.prepare("SELECT data FROM signup_routes ORDER BY updated_at DESC, site LIMIT ?1")?;
    let rows = st.query_map([limit as i64], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.iter().filter_map(|d| serde_json::from_str(d).ok()).collect())
}

pub fn route_delete(conn: &Connection, site: &str) -> Result<()> {
    let site = site_key(site)?;
    if conn.execute("DELETE FROM signup_routes WHERE site = ?1", [&site])? == 0 {
        bail!(Missing("There is no saved route for that site."));
    }
    Ok(())
}

/// Notes that a mail's code or link was used. A mail noted twice keeps its first note.
pub fn mail_used(conn: &Connection, profile_id: &str, key: &str, site: &str) -> Result<()> {
    let key = key.trim();
    if key.is_empty() || key.len() > 1024 {
        bail!("A used mail needs its id.");
    }
    conn.execute(
        "INSERT OR IGNORE INTO used_mails (profile_id, key, site, used_at) VALUES (?1, ?2, ?3, ?4)",
        params![profile_id, key, site.trim(), stamp()],
    )?;
    Ok(())
}

/// A profile's used mails, newest first, at most `limit`.
pub fn used_mails(conn: &Connection, profile_id: &str, limit: usize) -> Result<Vec<String>> {
    let mut st = conn.prepare("SELECT key FROM used_mails WHERE profile_id = ?1 ORDER BY used_at DESC, key LIMIT ?2")?;
    let rows = st.query_map(params![profile_id, limit as i64], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// What a profile backup carries of a profile's sign-ups: its accounts, its used mails (key, site, when), and the
/// routes of the sites it has accounts on.
#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Carried {
    pub accounts: Vec<Account>,
    pub used_mails: Vec<(String, String, String)>,
    pub routes: Vec<Value>,
}

pub fn carry(conn: &Connection, profile_id: &str) -> Result<Carried> {
    let accounts = list(conn, Some(profile_id), None)?;
    let used_mails = conn
        .prepare("SELECT key, site, used_at FROM used_mails WHERE profile_id = ?1")?
        .query_map([profile_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut routes = Vec::new();
    for a in &accounts {
        let data: Option<String> = conn.query_row("SELECT data FROM signup_routes WHERE site = ?1", [&a.site], |r| r.get(0)).optional()?;
        if let Some(r) = data.and_then(|d| serde_json::from_str::<Value>(&d).ok()) {
            if !routes.contains(&r) {
                routes.push(r);
            }
        }
    }
    Ok(Carried { accounts, used_mails, routes })
}

/// Puts what a profile backup carried onto a restored profile: its accounts under new ids, its used mails, and the
/// routes of sites this Masq has none for yet (one learned here is kept).
pub fn adopt(conn: &Connection, profile_id: &str, c: &Carried) -> Result<()> {
    for a in &c.accounts {
        let site = site_key(&a.site)?;
        let a = Account { id: uuid::Uuid::new_v4().to_string(), profile_id: profile_id.to_string(), site, shots: Vec::new(), ..a.clone() };
        put(conn, &a)?;
    }
    for (key, site, used_at) in &c.used_mails {
        conn.execute("INSERT OR IGNORE INTO used_mails (profile_id, key, site, used_at) VALUES (?1, ?2, ?3, ?4)", params![profile_id, key, site, used_at])?;
    }
    for r in &c.routes {
        let Some(site) = r["site"].as_str().and_then(|s| site_key(s).ok()) else { continue };
        let have: bool = conn.query_row("SELECT COUNT(*) FROM signup_routes WHERE site = ?1", [&site], |r| r.get::<_, i64>(0))? > 0;
        if !have {
            route_save(conn, &site, r)?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/// One cell. A cell a spreadsheet would take for a formula (=, +, -, @ first) gets a ' in front, except the password,
/// which must stay exactly as it is.
fn cell(s: &str, raw: bool) -> String {
    let s = if !raw && s.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{s}") } else { s.to_string() };
    if s.contains([',', '"', '\n', '\r']) || s.starts_with(' ') || s.ends_with(' ') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s
    }
}

/// The accounts as CSV, a row each: (profile name, account, password).
pub fn csv(rows: &[(String, Account, String)]) -> String {
    let mut out = String::from("profile,site,email,username,password,status,health,country,created,verified\r\n");
    for (profile, a, password) in rows {
        let cells = [
            cell(profile, false), cell(&a.site, false), cell(&a.email, false), cell(&a.username, false), cell(password, true),
            cell(&a.status, false), cell(&a.health, false), cell(&a.country, false), cell(&a.created_at, false), cell(&a.verified_at, false),
        ];
        out += &cells.join(",");
        out += "\r\n";
    }
    out
}

// ---------------------------------------------------------------------------
// What the runner streams
// ---------------------------------------------------------------------------

/// A 2FA secret as the runner sends it, in the form saved logins read (an otpauth:// link).
fn totp_link(t: &Value) -> Result<String> {
    let secret: String = t["secret"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    if secret.is_empty() {
        bail!("The 2FA secret the runner sent is empty.");
    }
    let digits = t["digits"].as_u64().unwrap_or(6);
    let period = t["period"].as_u64().unwrap_or(30);
    let algorithm: String = t["algorithm"].as_str().unwrap_or("SHA1").chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    Ok(format!("otpauth://totp/masq?secret={secret}&digits={digits}&period={period}&algorithm={algorithm}"))
}

/// A picture path the runner sent, kept only when it is under the profile's own runs/signup/ folder.
fn own_shot(state_dir: &Path, shot: &str) -> bool {
    let p = Path::new(shot);
    p.starts_with(state_dir.join("runs").join("signup")) && p.components().all(|c| matches!(c, Component::Normal(_) | Component::RootDir | Component::Prefix(_)))
}

/// Deletes the sign-up pictures of `state_dir` that `gone` picks, by file name and when each was taken.
fn delete_shots(state_dir: &Path, gone: impl Fn(&str, std::time::SystemTime) -> bool) {
    let Ok(files) = std::fs::read_dir(state_dir.join("runs").join("signup")) else { return };
    for f in files.flatten() {
        let name = f.file_name().to_string_lossy().into_owned();
        let taken = f.metadata().and_then(|m| m.modified()).unwrap_or_else(|_| std::time::SystemTime::now());
        if name.ends_with(".jpg") && gone(&name, taken) {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

/// A sign-up picture of this site: "<site>-20261218-093000-01-form.jpg" (signup.py `shot`).
fn shot_of(name: &str, site: &str) -> bool {
    name.strip_prefix(site).and_then(|rest| rest.strip_prefix('-')).is_some_and(|rest| rest.len() > 9 && rest.as_bytes()[..8].iter().all(u8::is_ascii_digit) && rest.as_bytes()[8] == b'-')
}

/// Deletes every profile's sign-up pictures older than Settings → Sign up keeps them for. A sign-up clears its own
/// profile's old ones too, but most profiles never sign up again.
pub(crate) fn sweep_shots(paths: &crate::paths::Paths, days: u32) {
    let keep = std::time::Duration::from_secs(u64::from(days) * 86400);
    let Ok(profiles) = std::fs::read_dir(&paths.state) else { return };
    for dir in profiles.flatten() {
        delete_shots(&dir.path(), |_, taken| taken.elapsed().is_ok_and(|age| age >= keep));
    }
}

impl Core {
    /// Accounts with their profile's name: one profile's, one site's, or all.
    pub fn accounts(&self, profile_id: Option<&str>, site: Option<&str>) -> Result<Vec<Value>> {
        let site = site.map(site_key).transpose()?;
        let found = self.with_db(|c| list(c, profile_id, site.as_deref()))?;
        let names: std::collections::HashMap<String, String> = self.list()?.into_iter().map(|p| (p.id, p.fields.name)).collect();
        Ok(found
            .into_iter()
            .map(|a| {
                let mut v = serde_json::to_value(&a).unwrap_or_default();
                v["profile_name"] = json!(names.get(&a.profile_id).cloned().unwrap_or_default());
                v
            })
            .collect())
    }

    /// Forgets an account. Its saved login stays (the app asks about that on its own).
    pub fn account_delete(&self, id: &str) -> Result<()> {
        let a = self.with_db(|c| delete(c, id))?;
        delete_shots(&self.paths.state_dir(&a.profile_id), |name, _| shot_of(name, &a.site));
        (self.notify)("accounts-changed", json!({ "profile": a.profile_id }));
        Ok(())
    }

    /// The saved login for an account's site: the name it signs in with, the password, and the 2FA code now when it
    /// has a 2FA secret. A password of null: none is saved (an account the profile had before).
    pub fn account_password(&self, id: &str) -> Result<Value> {
        let a = self.with_db(|c| get(c, id))?;
        let Some(login) = self.logins(&a.profile_id)?.into_iter().find(|l| l.site == a.site) else {
            let name = if a.email.is_empty() { &a.username } else { &a.email };
            return Ok(json!({ "username": name, "password": null }));
        };
        let secret = self.login_reveal(&login.id)?;
        let mut out = json!({ "username": login.username, "password": secret["password"] });
        if login.has_totp {
            out["code"] = self.login_code(&login.id)?["code"].clone();
        }
        Ok(out)
    }

    /// Writes accounts (those named, or all) as CSV with their passwords, readable only by this account, whole or
    /// not at all. Answers how many were written.
    pub fn export_accounts(&self, path: &str, ids: Option<Vec<String>>) -> Result<Value> {
        let all = self.with_db(|c| list(c, None, None))?;
        let chosen: Vec<Account> = match &ids {
            Some(ids) => {
                let found: Vec<Account> = all.into_iter().filter(|a| ids.contains(&a.id)).collect();
                if found.len() < ids.iter().collect::<std::collections::HashSet<_>>().len() {
                    bail!(Missing("One of those accounts isn't there any more."));
                }
                found
            }
            None => all,
        };
        if chosen.is_empty() {
            bail!("There are no accounts to export.");
        }
        let names: std::collections::HashMap<String, String> = self.list()?.into_iter().map(|p| (p.id, p.fields.name)).collect();
        let mut passwords: std::collections::HashMap<String, std::collections::HashMap<String, String>> = Default::default();
        let mut rows = Vec::new();
        for a in chosen {
            if !passwords.contains_key(&a.profile_id) {
                let of = self.logins_with_secrets(&a.profile_id)?.into_iter().map(|(l, s)| (l.site, s.password)).collect();
                passwords.insert(a.profile_id.clone(), of);
            }
            let password = passwords[&a.profile_id].get(&a.site).cloned().unwrap_or_default();
            rows.push((names.get(&a.profile_id).cloned().unwrap_or_default(), a, password));
        }
        crate::rpc::write_private(Path::new(path), csv(&rows).as_bytes())?;
        Ok(json!({ "accounts": rows.len() }))
    }

    pub fn signup_routes(&self) -> Result<Vec<Value>> {
        self.with_db(|c| routes(c, usize::MAX >> 1))
    }

    pub fn signup_route_delete(&self, site: &str) -> Result<()> {
        self.with_db(|c| route_delete(c, site))
    }

    /// `msg.signup` for a run in a profile: Settings → Sign up, the profile's details (with the Google account's
    /// address), its accounts and used mails, every route, and how many accounts each site had made in the last day.
    pub(crate) fn signup_payload(&self, profile_id: &str, settings: &crate::profiles::Settings) -> Result<Value> {
        let p = self.get(profile_id)?;
        let mut details = serde_json::to_value(&p.fields.signup)?;
        details["google_email"] = json!(crate::google::read_live(&self.paths.state_dir(profile_id)).map(|l| l.email).unwrap_or_default());
        self.with_db(|c| {
            let routes: Map<String, Value> = routes(c, ROUTES_SENT)?
                .into_iter()
                .filter_map(|r| r["site"].as_str().map(String::from).map(|s| (s, r)))
                .collect();
            Ok(json!({
                "settings": settings.signup,
                "details": details,
                "accounts": list(c, Some(profile_id), None)?,
                "routes": routes,
                "site_counts": site_counts(c, Utc::now() - chrono::Duration::hours(24))?,
                "used_mails": used_mails(c, profile_id, MAILS_SENT)?,
            }))
        })
    }

    /// A `{"event":"signup",…}` line from a profile's runner. Its own profile only: a phone's or a cloud browser's
    /// runner has no profile to keep accounts or logins on. Nothing here is logged: the line may hold a password.
    pub(crate) fn signup_event(&self, runner_id: &str, ev: &Value) {
        if crate::runner::is_remote(runner_id) || ev["profile"].as_str().is_some_and(|p| p != runner_id) {
            return;
        }
        let pid = runner_id;
        let run = ev["run"].as_str().map(|r| r.split(':').next().unwrap_or(r).to_string());
        match ev["kind"].as_str() {
            Some("account") => {
                let acct = &ev["account"];
                let site = acct["site"].as_str().filter(|s| !s.trim().is_empty()).or_else(|| acct["url"].as_str()).unwrap_or("");
                let Ok(site) = site_key(site) else { return };
                // The login first: should anything after this fail, the password is already where flows find it.
                let mut acct = acct.clone();
                let password = ev["password"].as_str().filter(|p| !p.is_empty());
                let totp = ev["totp"].as_object().map(|_| &ev["totp"]);
                if password.is_some() || totp.is_some() {
                    let name = ev["login_name"].as_str().filter(|n| !n.trim().is_empty())
                        .or_else(|| acct["email"].as_str().filter(|e| !e.is_empty()))
                        .or_else(|| acct["username"].as_str())
                        .unwrap_or("");
                    match self.save_signup_login(pid, &site, name, password, totp) {
                        Ok(has_totp) => acct["has_totp"] = json!(has_totp),
                        Err(e) => (self.notify)("signup-error", json!({ "profile": pid, "site": site,
                            "error": format!("The password for {site} couldn't be saved in the profile's logins: {e:#}") })),
                    }
                }
                if let Some(shots) = acct["shots"].as_array_mut() {
                    let dir = self.paths.state_dir(pid);
                    shots.retain(|s| s.as_str().is_some_and(|s| own_shot(&dir, s)));
                }
                acct["site"] = json!(site);
                match self.with_db(|c| upsert(c, pid, &acct)) {
                    Ok(_) => (self.notify)("accounts-changed", json!({ "profile": pid })),
                    Err(e) => (self.notify)("signup-error", json!({ "profile": pid, "site": site, "error": format!("{e:#}") })),
                }
            }
            Some("route") => {
                let _ = self.with_db(|c| route_save(c, ev["site"].as_str().unwrap_or(""), &ev["route"]));
            }
            Some("mail_used") => {
                let _ = self.with_db(|c| mail_used(c, pid, ev["key"].as_str().unwrap_or(""), ev["site"].as_str().unwrap_or("")));
            }
            Some("details") => {
                if self.fill_details(pid, ev).unwrap_or(false) {
                    (self.notify)("profiles-changed", json!(pid));
                }
            }
            Some("needs_you") => {
                let name = self.get(pid).map(|p| p.fields.name).unwrap_or_default();
                let text = |k: &str| ev[k].as_str().unwrap_or("").to_string();
                (self.notify)("signup-needs-you", json!({
                    "profile": pid, "profile_name": name, "run": run, "site": text("site"), "screen": text("screen"),
                    "reason": text("reason"), "suggestion": text("suggestion"),
                }));
                self.telegram_needs_you(run.as_deref(), &name, &text("site"), &text("reason"), &text("suggestion"));
            }
            _ => {}
        }
    }

    /// Saves (or adds to) the profile's login for the site. Answers whether it now has a 2FA secret.
    fn save_signup_login(&self, pid: &str, site: &str, name: &str, password: Option<&str>, totp: Option<&Value>) -> Result<bool> {
        let existing = self.logins(pid)?.into_iter().find(|l| l.site == site);
        let username = if name.trim().is_empty() { existing.as_ref().map(|l| l.username.clone()).unwrap_or_default() } else { name.trim().to_string() };
        let input = LoginInput {
            id: existing.as_ref().map(|l| l.id.clone()),
            profile_id: pid.to_string(),
            site: site.to_string(),
            username,
            note: existing.as_ref().map(|l| l.note.clone()).unwrap_or_else(|| "Made by Sign up".into()),
            password: password.map(String::from),
            totp: totp.map(totp_link).transpose()?,
        };
        Ok(self.login_save(input)?.has_totp)
    }

    /// Puts the name and address the runner read from the Google account into the profile's sign-up details, only
    /// where those are still empty. Answers whether anything changed.
    fn fill_details(&self, pid: &str, ev: &Value) -> Result<bool> {
        let mut p = self.get(pid)?;
        let d = &mut p.fields.signup;
        let mut changed = false;
        for (field, key) in [(&mut d.first_name, "first_name"), (&mut d.last_name, "last_name"), (&mut d.address, "email")] {
            let Some(v) = ev[key].as_str().map(str::trim).filter(|v| !v.is_empty() && v.chars().count() <= 200) else { continue };
            if key == "email" && (!v.contains('@') || v.chars().any(char::is_whitespace)) {
                continue;
            }
            if field.trim().is_empty() {
                *field = v.to_string();
                changed = true;
            }
        }
        if changed {
            self.with_db(|c| crate::profiles::store(c, pid, &p.fields))?;
        }
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::profiles::ProfileFields;
    use crate::runner::StatusInfo;
    use std::sync::{Arc, Mutex};

    #[test]
    fn an_account_is_one_per_profile_and_site_and_keeps_what_isn_t_said_again() {
        let conn = crate::db::memory();
        let a = upsert(&conn, "p1", &json!({ "site": "https://www.Example.com/signup", "email": "ann@x.com", "status": "working", "trail": ["email"] })).unwrap();
        assert_eq!((a.site.as_str(), a.status.as_str()), ("example.com", "working"));
        let b = upsert(&conn, "p1", &json!({ "url": "https://example.com/welcome", "status": "created", "trail": ["email", "password"], "password": "nope" })).unwrap();
        assert_eq!(b.id, a.id, "the same account");
        assert_eq!((b.email.as_str(), b.status.as_str(), b.created_at.as_str()), ("ann@x.com", "created", a.created_at.as_str()));
        assert_eq!(b.trail, vec!["email", "password"]);
        let raw: String = conn.query_row("SELECT data FROM accounts", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("nope") && !raw.contains("\"password\":"), "{raw}");
        let odd = upsert(&conn, "p1", &json!({ "site": "example.com", "status": "made-up", "health": "odd" })).unwrap();
        assert_eq!((odd.status.as_str(), odd.health.as_str()), ("created", ""));
        upsert(&conn, "p2", &json!({ "site": "example.com", "status": "existing" })).unwrap();
        upsert(&conn, "p1", &json!({ "site": "other.org", "status": "failed" })).unwrap();
        assert_eq!(list(&conn, Some("p1"), None).unwrap().len(), 2);
        assert_eq!(list(&conn, None, Some("example.com")).unwrap().len(), 2);
        assert_eq!(list(&conn, None, None).unwrap().len(), 3);
        assert!(upsert(&conn, "p1", &json!({ "site": "" })).is_err());

        delete(&conn, &a.id).unwrap();
        assert!(delete(&conn, &a.id).unwrap_err().downcast_ref::<Missing>().is_some());
        mail_used(&conn, "p1", "m1", "other.org").unwrap();
        mail_used(&conn, "p1", "m1", "other.org").unwrap();
        mail_used(&conn, "p2", "m9", "example.com").unwrap();
        assert_eq!(used_mails(&conn, "p1", 10).unwrap(), vec!["m1"]);
        delete_profile(&conn, "p1").unwrap();
        assert!(list(&conn, Some("p1"), None).unwrap().is_empty() && used_mails(&conn, "p1", 10).unwrap().is_empty());
        assert_eq!((list(&conn, Some("p2"), None).unwrap().len(), used_mails(&conn, "p2", 10).unwrap().len()), (1, 1));
    }

    #[test]
    fn sites_count_the_accounts_made_in_the_last_day_only() {
        let conn = crate::db::memory();
        for (p, status) in [("p1", "created"), ("p2", "failed"), ("p3", "existing"), ("p4", "already")] {
            upsert(&conn, p, &json!({ "site": "shop.com", "status": status })).unwrap();
        }
        let old = upsert(&conn, "p5", &json!({ "site": "shop.com", "status": "created" })).unwrap();
        let day_ago = stamp_at(Utc::now() - chrono::Duration::hours(25));
        conn.execute("UPDATE accounts SET created_at = ?1 WHERE id = ?2", params![day_ago, old.id]).unwrap();
        upsert(&conn, "p1", &json!({ "site": "news.org", "status": "verified" })).unwrap();
        let counts = site_counts(&conn, Utc::now() - chrono::Duration::hours(24)).unwrap();
        assert_eq!(Value::Object(counts), json!({ "shop.com": 2, "news.org": 1 }));
    }

    /// One that failed days ago and is tried again today is today's: it must count towards the day's limit.
    #[test]
    fn a_failed_sign_up_tried_again_counts_from_the_new_try() {
        let conn = crate::db::memory();
        let failed = upsert(&conn, "p1", &json!({ "site": "shop.com", "status": "failed" })).unwrap();
        let days_ago = stamp_at(Utc::now() - chrono::Duration::days(3));
        put(&conn, &Account { created_at: days_ago.clone(), ..failed }).unwrap();
        let day = || site_counts(&conn, Utc::now() - chrono::Duration::hours(24)).unwrap().get("shop.com").cloned();
        assert_eq!(upsert(&conn, "p1", &json!({ "site": "shop.com", "health": "logged_out" })).unwrap().created_at, days_ago, "a look at it is no new try");
        assert_eq!(day(), None);
        upsert(&conn, "p1", &json!({ "site": "shop.com", "status": "working" })).unwrap();
        assert_eq!(upsert(&conn, "p1", &json!({ "site": "shop.com", "status": "created" })).unwrap().status, "created");
        assert_eq!(day(), Some(json!(1)));
    }

    /// Masq quit, or the browser was closed, in the middle of a sign-up: the runner can't say how it ended any more.
    #[tokio::test]
    async fn a_sign_up_cut_off_doesn_t_stay_at_work() {
        let t = tempfile::tempdir().unwrap();
        let first = core(t.path(), Default::default());
        let p = first.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        for (site, status) in [("a.com", "working"), ("b.com", "working"), ("c.com", "verified")] {
            first.with_db(|c| upsert(c, &p.id, &json!({ "site": site, "status": status }))).unwrap();
        }
        first.login_save(LoginInput { profile_id: p.id.clone(), site: "b.com".into(), username: "ann".into(), password: Some("pa55word".into()), ..Default::default() }).unwrap();
        assert_eq!(first.with_db(|c| cut_off(c, Some("another"), "x")).unwrap(), 0);
        drop(first);
        let core = core(t.path(), Default::default());
        let at = |site: &str| core.with_db(|c| by_site(c, &p.id, site)).unwrap().unwrap();
        assert_eq!((at("a.com").status.as_str(), at("a.com").note.as_str()), ("failed", "Masq closed during the sign-up."));
        assert_eq!(at("b.com").status, "needs_you", "its password is saved, so it can be finished");
        assert_eq!((at("c.com").status.as_str(), at("c.com").note.as_str()), ("verified", ""));
    }

    /// Pictures of sign-up screens go after the days Settings keeps them, in every profile, and with their account.
    #[tokio::test]
    async fn sign_up_pictures_go_with_their_account_and_after_their_days() {
        let t = tempfile::tempdir().unwrap();
        let first = core(t.path(), Default::default());
        let p = first.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        let dir = first.paths.state_dir(&p.id).join("runs").join("signup");
        std::fs::create_dir_all(&dir).unwrap();
        let put = |name: &str, days: u64| {
            let f = std::fs::File::create(dir.join(name)).unwrap();
            f.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(days * 86400)).unwrap();
        };
        put("a.com-20261210-093000-01-form.jpg", 8);
        put("a.com-20261216-093000-01-form.jpg", 2);
        put("a.com-b.net-20261216-093000-01-form.jpg", 2);
        let left = || {
            let mut l: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|f| f.unwrap().file_name().to_string_lossy().into_owned()).collect();
            l.sort();
            l
        };
        drop(first);
        let core = core(t.path(), Default::default()); // 7 days, the setting's own default
        assert_eq!(left(), ["a.com-20261216-093000-01-form.jpg", "a.com-b.net-20261216-093000-01-form.jpg"]);
        let a = core.with_db(|c| upsert(c, &p.id, &json!({ "site": "a.com", "status": "created" }))).unwrap();
        core.account_delete(&a.id).unwrap();
        assert_eq!(left(), ["a.com-b.net-20261216-093000-01-form.jpg"], "another site's stay");
    }

    #[test]
    fn routes_are_kept_per_site_and_only_up_to_their_size() {
        let conn = crate::db::memory();
        route_save(&conn, "https://Example.com/join", &json!({ "screens": ["email"], "site": "lies.com" })).unwrap();
        route_save(&conn, "example.com", &json!({ "screens": ["email", "password"] })).unwrap();
        let all = routes(&conn, 10).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!((all[0]["site"].as_str(), all[0]["screens"].as_array().map(Vec::len)), (Some("example.com"), Some(2)));
        assert!(route_save(&conn, "big.com", &json!({ "x": "y".repeat(70_000) })).is_err());
        assert!(route_save(&conn, "a.com", &json!([1])).is_err());
        route_delete(&conn, "example.com").unwrap();
        assert!(route_delete(&conn, "example.com").unwrap_err().downcast_ref::<Missing>().is_some());
    }

    #[test]
    fn the_csv_quotes_what_needs_it_and_keeps_formulas_out_but_not_from_the_password() {
        let a = Account { site: "example.com".into(), email: "ann@x.com".into(), username: "=cmd|calc".into(), status: "created".into(),
                          country: "DE".into(), created_at: "2026-12-16T10:00:00Z".into(), ..Default::default() };
        let text = csv(&[("Shop, \"A\"".into(), a, "=pa,ss".into())]);
        let lines: Vec<&str> = text.split("\r\n").collect();
        assert_eq!(lines[0], "profile,site,email,username,password,status,health,country,created,verified");
        assert_eq!(lines[1], "\"Shop, \"\"A\"\"\",example.com,ann@x.com,'=cmd|calc,\"=pa,ss\",created,,DE,2026-12-16T10:00:00Z,");
        assert_eq!(lines.len(), 3);
    }

    fn core(dir: &Path, told: Arc<Mutex<Vec<(String, Value)>>>) -> Arc<Core> {
        Core::open(Paths::new(dir.join("data"), dir.join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
                   Arc::new(move |name: &str, v: Value| told.lock().unwrap().push((name.to_string(), v)))).unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_signup_event_saves_the_password_in_logins_and_never_in_the_account() {
        let t = tempfile::tempdir().unwrap();
        let told: Arc<Mutex<Vec<(String, Value)>>> = Default::default();
        let core = core(t.path(), told.clone());
        let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        let shot_ok = core.paths.state_dir(&p.id).join("runs").join("signup").join("1.jpg").to_string_lossy().into_owned();
        core.signup_event(&p.id, &json!({ "event": "signup", "profile": p.id, "run": format!("r1:{}", p.id), "kind": "account",
            "account": { "site": "example.com", "url": "https://example.com/signup", "email": "ann@x.com", "status": "working",
                         "shots": [shot_ok, "/etc/passwd", format!("{}/../x.jpg", core.paths.state_dir(&p.id).join("runs/signup").display())] },
            "password": "S3cret-pa55", "totp": { "secret": "JBSWY3DPEHPK3PXP", "digits": 6, "period": 30, "algorithm": "SHA1" }, "login_name": "ann@x.com" }));
        let login = core.logins(&p.id).unwrap().pop().unwrap();
        assert_eq!((login.site.as_str(), login.username.as_str(), login.has_password, login.has_totp), ("example.com", "ann@x.com", true, true));
        assert_eq!(core.logins_for_flow(&p.id).unwrap()["example.com"]["password"], "S3cret-pa55");
        let raw: Vec<String> = core.with_db(|c| Ok(c.prepare("SELECT data FROM accounts")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)).unwrap();
        assert_eq!(raw.len(), 1);
        assert!(!raw[0].contains("S3cret") && !raw[0].contains("JBSWY3DP"), "{}", raw[0]);
        let acct = &core.accounts(Some(&p.id), None).unwrap()[0];
        assert_eq!((acct["has_totp"].as_bool(), acct["profile_name"].as_str(), acct["shots"].as_array().map(Vec::len)), (Some(true), Some("Shop"), Some(1)));
        assert!(told.lock().unwrap().iter().any(|(n, v)| n == "accounts-changed" && v["profile"] == p.id.as_str()));

        // Revealed and exported from the login, not the account.
        let id = acct["id"].as_str().unwrap().to_string();
        let pw = core.account_password(&id).unwrap();
        assert_eq!((pw["username"].as_str(), pw["password"].as_str(), pw["code"].as_str().map(str::len)), (Some("ann@x.com"), Some("S3cret-pa55"), Some(6)));
        let out = t.path().join("accounts.csv");
        assert_eq!(core.export_accounts(out.to_str().unwrap(), None).unwrap()["accounts"], 1);
        let text = std::fs::read_to_string(&out).unwrap();
        assert!(text.lines().nth(1).unwrap().starts_with("Shop,example.com,ann@x.com,,S3cret-pa55,working,"), "{text}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&out).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(core.export_accounts(out.to_str().unwrap(), Some(vec!["gone".into()])).is_err());

        // A later screen without a password keeps the login; a new password replaces it.
        core.signup_event(&p.id, &json!({ "event": "signup", "kind": "account", "account": { "site": "example.com", "status": "verified" }, "password": null, "totp": null }));
        assert_eq!(core.logins_for_flow(&p.id).unwrap()["example.com"]["password"], "S3cret-pa55");
        assert_eq!(core.accounts(Some(&p.id), None).unwrap()[0]["status"], "verified");
        core.signup_event(&p.id, &json!({ "event": "signup", "kind": "account", "account": { "site": "example.com" }, "password": "N3w-one" }));
        assert_eq!(core.logins_for_flow(&p.id).unwrap()["example.com"]["password"], "N3w-one");
        assert_eq!(core.logins(&p.id).unwrap().len(), 1);

        // Another profile's line, or a phone's, is ignored.
        core.signup_event(&p.id, &json!({ "event": "signup", "profile": "someone-else", "kind": "account", "account": { "site": "a.com" } }));
        core.signup_event("phone:x", &json!({ "event": "signup", "kind": "account", "account": { "site": "a.com" } }));
        assert_eq!(core.accounts(None, None).unwrap().len(), 1);

        // Routes, used mails, details (only where empty) and a needs-you notice.
        core.signup_event(&p.id, &json!({ "event": "signup", "kind": "route", "site": "example.com", "route": { "screens": ["email"] } }));
        core.signup_event(&p.id, &json!({ "event": "signup", "kind": "mail_used", "site": "example.com", "key": "gmail:abc" }));
        let mut f = core.get(&p.id).unwrap().fields;
        f.signup.last_name = "Kept".into();
        core.update(&p.id, f).unwrap();
        core.signup_event(&p.id, &json!({ "event": "signup", "kind": "details", "first_name": "Ann", "last_name": "Other", "email": "ann@gmail.com" }));
        let d = core.get(&p.id).unwrap().fields.signup;
        assert_eq!((d.first_name.as_str(), d.last_name.as_str(), d.address.as_str()), ("Ann", "Kept", "ann@gmail.com"));
        core.signup_event(&p.id, &json!({ "event": "signup", "run": format!("r1:{}", p.id), "kind": "needs_you", "site": "example.com", "screen": "phone", "reason": "It asks for a phone number.", "suggestion": "" }));
        let notice = told.lock().unwrap().iter().find(|(n, _)| n == "signup-needs-you").cloned().unwrap().1;
        assert_eq!((notice["run"].as_str(), notice["profile_name"].as_str(), notice["screen"].as_str()), (Some("r1"), Some("Shop"), Some("phone")));

        let s = core.settings().unwrap();
        let payload = core.signup_payload(&p.id, &s).unwrap();
        assert_eq!(payload["routes"]["example.com"]["screens"], json!(["email"]));
        assert_eq!(payload["used_mails"], json!(["gmail:abc"]));
        assert_eq!(payload["site_counts"]["example.com"], 1);
        assert_eq!(payload["details"]["first_name"], "Ann");
        assert_eq!(payload["details"]["google_email"], "");
        assert_eq!(payload["settings"]["rescue"], "auto");
        assert_eq!(payload["accounts"].as_array().unwrap().len(), 1);
        assert!(!payload.to_string().contains("N3w-one"));

        // Deleting the account keeps its login; deleting the profile takes everything.
        core.account_delete(&id).unwrap();
        assert_eq!(core.logins(&p.id).unwrap().len(), 1);
        core.signup_event(&p.id, &json!({ "event": "signup", "kind": "account", "account": { "site": "example.com", "status": "created" } }));
        core.delete(std::slice::from_ref(&p.id)).await.unwrap();
        assert!(core.accounts(None, None).unwrap().is_empty());
        assert_eq!(core.with_db(|c| Ok(c.query_row("SELECT COUNT(*) FROM used_mails", [], |r| r.get::<_, i64>(0))?)).unwrap(), 0);
    }
}
