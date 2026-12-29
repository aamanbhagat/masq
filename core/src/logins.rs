//! Saved logins: for each profile, a site's username, password and 2FA (TOTP) secret. The app shows the live 2FA
//! code and lets flows type them in (`{{ logins["example.com"].password }}`).
//!
//! What is secret (the password and the 2FA secret) is stored encrypted, with XChaCha20-Poly1305 under a key that is
//! not in the data folder: macOS keeps it in the Keychain and Windows in its Credential Manager, so a copy of the
//! data folder (a backup, a synced folder) carries no readable password. Linux has no keychain Masq can count on,
//! so there the key is a file beside the database that only this account can read. The key is made with the first
//! saved login: someone who never saves one is never asked about the keychain.
use crate::core::Core;
use crate::db::Missing;
use anyhow::{anyhow, bail, Context, Result};
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::XChaCha20Poly1305;
use hmac::{Hmac, Mac};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// A login as the app lists it: never the password or the 2FA secret themselves.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Login {
    pub id: String,
    pub profile_id: String,
    /// The site's address without scheme, path or "www." (example.com): what flows look it up by.
    pub site: String,
    pub username: String,
    pub note: String,
    pub has_password: bool,
    pub has_totp: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// The parts stored encrypted.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Secret {
    pub password: String,
    pub totp: Option<Totp>,
}

/// A 2FA secret, as authenticator apps keep it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Totp {
    /// Base32, upper case, no spaces or padding.
    pub secret: String,
    pub digits: u32,
    pub period: u64,
    /// SHA1 (nearly every site), SHA256 or SHA512.
    pub algorithm: String,
}

/// What the app sends to save a login. A password or 2FA secret left out (None) keeps the stored one; an empty one
/// removes it.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct LoginInput {
    pub id: Option<String>,
    pub profile_id: String,
    pub site: String,
    pub username: String,
    pub note: String,
    pub password: Option<String>,
    pub totp: Option<String>,
}

// ---------------------------------------------------------------------------
// Sites and 2FA secrets
// ---------------------------------------------------------------------------

/// The site part of what was typed: `https://www.Example.com/login` is `example.com`.
pub fn site_key(s: &str) -> Result<String> {
    let mut s = s.trim().to_ascii_lowercase();
    if let Some((_, rest)) = s.split_once("://") {
        s = rest.to_string();
    }
    let s = s.split(['/', '?', '#']).next().unwrap_or("");
    let s = s.rsplit('@').next().unwrap_or("");
    let s = match s.rsplit_once(':') {
        Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) => host,
        _ => s,
    };
    let s = s.strip_prefix("www.").unwrap_or(s).trim_end_matches('.');
    if s.is_empty() || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        bail!("Write the site as its address, like example.com.");
    }
    Ok(s.to_string())
}

fn base32(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'2'..=b'7' => c - b'2' + 26,
            _ => return None,
        };
        buf = (buf << 5) | v as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

fn unescape(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => match std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                Some(v) => {
                    out.push(v);
                    i += 3;
                    continue;
                }
                None => out.push(b'%'),
            },
            b'+' => out.push(b' '),
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A 2FA secret as a site shows it under "can't scan the code?" (letters and digits, often in groups), or the
/// otpauth:// link inside the QR code. Empty means none.
pub fn parse_totp(input: &str) -> Result<Option<Totp>> {
    let input = input.trim();
    if input.is_empty() {
        return Ok(None);
    }
    let mut t = Totp { secret: String::new(), digits: 6, period: 30, algorithm: "SHA1".into() };
    let raw = if let Some(rest) = input.strip_prefix("otpauth://") {
        let (kind, query) = rest.split_once('/').map(|(k, r)| (k, r.split_once('?').map(|x| x.1).unwrap_or(""))).unwrap_or((rest, ""));
        if !kind.eq_ignore_ascii_case("totp") {
            bail!("That link is for codes that count up each time (HOTP). Masq makes the time-based codes (TOTP) nearly every site uses.");
        }
        let mut secret = None;
        for pair in query.split('&') {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let v = unescape(v);
            match k.to_ascii_lowercase().as_str() {
                "secret" => secret = Some(v),
                "digits" => t.digits = v.parse().map_err(|_| anyhow!("The link's number of digits isn't a number."))?,
                "period" => t.period = v.parse().map_err(|_| anyhow!("The link's period isn't a number of seconds."))?,
                "algorithm" => t.algorithm = v.to_ascii_uppercase(),
                _ => {}
            }
        }
        secret.ok_or_else(|| anyhow!("That otpauth:// link has no secret in it."))?
    } else {
        input.to_string()
    };
    t.secret = raw.chars().filter(|c| !c.is_whitespace() && *c != '-' && *c != '=').collect::<String>().to_ascii_uppercase();
    match base32(&t.secret) {
        Some(bytes) if bytes.len() >= 5 => {}
        _ => bail!("That isn't a 2FA secret: it is a line of letters A–Z and digits 2–7, which the site shows when you choose to type the code in instead of scanning it."),
    }
    if !(6..=8).contains(&t.digits) {
        bail!("A 2FA code has 6 to 8 digits.");
    }
    if !(1..=300).contains(&t.period) {
        bail!("A 2FA code lasts between 1 and 300 seconds.");
    }
    if !matches!(t.algorithm.as_str(), "SHA1" | "SHA256" | "SHA512") {
        bail!("Masq makes 2FA codes with SHA1, SHA256 or SHA512, not {}.", t.algorithm);
    }
    Ok(Some(t))
}

/// The code at a moment (seconds since 1970), RFC 6238.
pub fn code_at(t: &Totp, unix: u64) -> String {
    let key = base32(&t.secret).unwrap_or_default();
    let counter = (unix / t.period.max(1)).to_be_bytes();
    fn mac<M: Mac + KeyInit>(key: &[u8], msg: &[u8]) -> Vec<u8> {
        let mut m = <M as Mac>::new_from_slice(key).expect("HMAC takes a key of any length");
        m.update(msg);
        m.finalize().into_bytes().to_vec()
    }
    let h = match t.algorithm.as_str() {
        "SHA256" => mac::<Hmac<sha2::Sha256>>(&key, &counter),
        "SHA512" => mac::<Hmac<sha2::Sha512>>(&key, &counter),
        _ => mac::<Hmac<sha1::Sha1>>(&key, &counter),
    };
    let o = (h[h.len() - 1] & 0x0f) as usize;
    let n = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]) as u64;
    format!("{:0width$}", n % 10u64.pow(t.digits), width = t.digits as usize)
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Locking and unlocking
// ---------------------------------------------------------------------------

pub type Key = [u8; 32];

pub(crate) fn seal_bytes(key: &Key, id: &str, plain: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    // Bound to the entry's id: a locked secret can't be moved onto another row.
    let sealed = cipher.encrypt(&nonce, Payload { msg: plain, aad: id.as_bytes() }).map_err(|_| anyhow!("The secret couldn't be locked."))?;
    Ok([nonce.as_slice(), &sealed].concat())
}

pub(crate) fn open_bytes(key: &Key, id: &str, blob: &[u8]) -> Result<Vec<u8>> {
    if blob.len() < 24 {
        bail!("A saved login or passkey is damaged.");
    }
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(blob[..24].into(), Payload { msg: &blob[24..], aad: id.as_bytes() })
        .map_err(|_| anyhow!("A saved login or passkey can't be unlocked with this computer's key. It was saved by another Masq, or the key was replaced."))
}

pub fn seal(key: &Key, id: &str, secret: &Secret) -> Result<Vec<u8>> {
    seal_bytes(key, id, &serde_json::to_vec(secret)?)
}

pub fn open(key: &Key, id: &str, blob: &[u8]) -> Result<Secret> {
    Ok(serde_json::from_slice(&open_bytes(key, id, blob)?)?)
}

/// Where the key lives, as recorded in the settings table when it was made.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "place", rename_all = "lowercase")]
enum Place {
    /// In the system keychain, under this account name (one per data folder, so two never share or replace a key).
    Keychain { account: String },
    /// `logins.key` beside the database.
    File,
}

#[cfg_attr(not(all(any(target_os = "macos", target_os = "windows"), not(test))), allow(dead_code))]
const KEYCHAIN_SERVICE: &str = "Masq saved logins";

fn recorded(conn: &Connection) -> Result<Option<Place>> {
    let raw: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = 'logins_key'", [], |r| r.get(0)).optional()?;
    raw.map(|r| serde_json::from_str(&r).context("The record of where the logins key is kept is damaged.")).transpose()
}

fn record(conn: &Connection, place: &Place) -> Result<()> {
    conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('logins_key', ?1)", params![serde_json::to_string(place)?])?;
    Ok(())
}

fn read_file(path: &std::path::Path) -> Result<Key> {
    let bytes = std::fs::read(path).with_context(|| format!("The key for saved logins ({}) couldn't be read", path.display()))?;
    bytes.try_into().map_err(|_| anyhow!("The key for saved logins ({}) is damaged.", path.display()))
}

fn write_file(path: &std::path::Path, key: &Key) -> Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path).with_context(|| format!("The key for saved logins couldn't be written to {}", path.display()))?;
    f.write_all(key)?;
    f.sync_all()?;
    Ok(())
}

// The real keychain only in the app itself: tests keep their key in their own temporary folder.
#[cfg(all(any(target_os = "macos", target_os = "windows"), not(test)))]
mod keychain {
    use super::{Key, KEYCHAIN_SERVICE};
    use anyhow::{anyhow, Result};

    pub const AVAILABLE: bool = true;

    pub fn read(account: &str) -> Result<Key> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, account)?;
        let bytes = entry.get_secret().map_err(|e| match e {
            keyring::Error::NoEntry => anyhow!("The key for saved logins is missing from this computer's keychain, so they can't be unlocked."),
            e => anyhow!("The key for saved logins couldn't be read from this computer's keychain: {e}. If the system asked whether Masq may use it, choose Always Allow."),
        })?;
        bytes.try_into().map_err(|_| anyhow!("The key for saved logins in this computer's keychain is damaged."))
    }

    pub fn write(account: &str, key: &Key) -> Result<()> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, account)?;
        entry.set_secret(key)?;
        // Read back: a keychain that took it but can't give it back is no place to keep it.
        if read(account)? != *key {
            anyhow::bail!("the keychain gave back another key");
        }
        Ok(())
    }
}

#[cfg(not(all(any(target_os = "macos", target_os = "windows"), not(test))))]
mod keychain {
    use super::Key;
    use anyhow::{bail, Result};

    pub const AVAILABLE: bool = false;

    pub fn read(_: &str) -> Result<Key> {
        bail!("This computer has no keychain Masq can use, and the saved logins' key was kept in one.")
    }

    pub fn write(_: &str, _: &Key) -> Result<()> {
        bail!("no keychain")
    }
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

fn row(r: &rusqlite::Row) -> rusqlite::Result<(String, Vec<u8>)> {
    Ok((r.get(0)?, r.get(1)?))
}

fn parse(data: &str) -> Result<Login> {
    Ok(serde_json::from_str(data)?)
}

pub fn list(conn: &Connection, profile_id: &str) -> Result<Vec<Login>> {
    let mut st = conn.prepare("SELECT data, secret FROM logins WHERE profile_id = ?1")?;
    let mut out = st.query_map(params![profile_id], row)?.map(|r| parse(&r?.0)).collect::<Result<Vec<_>>>()?;
    out.sort_by(|a, b| a.site.cmp(&b.site).then_with(|| a.username.cmp(&b.username)));
    Ok(out)
}

fn get(conn: &Connection, id: &str) -> Result<(Login, Vec<u8>)> {
    let (data, secret) = conn
        .query_row("SELECT data, secret FROM logins WHERE id = ?1", params![id], row)
        .optional()?
        .ok_or_else(|| anyhow!(Missing("Login not found")))?;
    Ok((parse(&data)?, secret))
}

fn put(conn: &Connection, login: &Login, sealed: &[u8]) -> Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO logins (id, profile_id, data, secret) VALUES (?1, ?2, ?3, ?4)",
        params![login.id, login.profile_id, serde_json::to_string(login)?, sealed],
    )?;
    Ok(())
}

fn count(conn: &Connection, profile_id: &str) -> Result<usize> {
    Ok(conn.query_row("SELECT COUNT(*) FROM logins WHERE profile_id = ?1", params![profile_id], |r| r.get::<_, i64>(0))? as usize)
}

/// Puts logins carried by a backup in the store, each under a new id and locked with this computer's key; with
/// `onto`, all on that profile, else each on the profile it names.
pub(crate) fn import(conn: &Connection, key: &Key, logins: Vec<(Login, Secret)>, onto: Option<&str>) -> Result<()> {
    for (mut login, secret) in logins {
        // What typing one in would refuse (`parse_totp`): a code can't be worked out from it.
        if secret.totp.as_ref().is_some_and(|t| !(6..=8).contains(&t.digits) || !(1..=300).contains(&t.period)) {
            bail!("The backup is damaged: it holds a 2FA secret Masq can't use.");
        }
        login.id = uuid::Uuid::new_v4().to_string();
        if let Some(p) = onto {
            login.profile_id = p.to_string();
        }
        put(conn, &login, &seal(key, &login.id, &secret)?)?;
    }
    Ok(())
}

pub fn delete_profile(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute("DELETE FROM logins WHERE profile_id = ?1", params![profile_id])?;
    Ok(())
}

impl Core {
    /// The key that locks saved logins; with `make`, made (and kept in the keychain or a file) if there is none yet.
    pub(crate) fn logins_key(&self, make: bool) -> Result<Option<Key>> {
        let mut held = self.logins_key.lock().unwrap();
        if let Some(k) = *held {
            return Ok(Some(k));
        }
        let file = self.paths.root.join("logins.key");
        let key = match self.with_db(recorded)? {
            Some(Place::File) => read_file(&file)?,
            Some(Place::Keychain { account }) => keychain::read(&account)?,
            None if !make => return Ok(None),
            None => {
                let key: Key = XChaCha20Poly1305::generate_key(&mut OsRng).into();
                let account = uuid::Uuid::new_v4().to_string();
                let place = if keychain::AVAILABLE && keychain::write(&account, &key).is_ok() {
                    Place::Keychain { account }
                } else {
                    // A key file left by a data folder that was reset: its logins are gone, and so is its use.
                    let _ = std::fs::remove_file(&file);
                    write_file(&file, &key)?;
                    Place::File
                };
                self.with_db(|c| record(c, &place))?;
                key
            }
        };
        *held = Some(key);
        Ok(Some(key))
    }

    fn unlock(&self, id: &str) -> Result<(Login, Secret)> {
        let (login, sealed) = self.with_db(|c| get(c, id))?;
        let key = self.logins_key(false)?.ok_or_else(|| anyhow!("The key for saved logins is missing, so they can't be unlocked."))?;
        Ok((login, open(&key, id, &sealed)?))
    }

    pub fn logins(&self, profile_id: &str) -> Result<Vec<Login>> {
        self.with_db(|c| list(c, profile_id))
    }

    pub fn login_save(&self, input: LoginInput) -> Result<Login> {
        let profile = self.get(&input.profile_id)?;
        let site = site_key(&input.site)?;
        let totp = input.totp.as_deref().map(parse_totp).transpose()?;
        let now = chrono::Utc::now().to_rfc3339();
        let (mut login, old) = match input.id.as_deref() {
            Some(id) => {
                let (login, old) = self.unlock(id)?;
                if login.profile_id != input.profile_id {
                    bail!(Missing("Login not found"));
                }
                (login, old)
            }
            None => (Login { id: uuid::Uuid::new_v4().to_string(), profile_id: input.profile_id.clone(), created_at: now.clone(), ..Default::default() }, Secret::default()),
        };
        let others = self.logins(&input.profile_id)?;
        if others.iter().any(|o| o.id != login.id && o.site == site) {
            bail!("{} already has a login for {site}. Edit that one instead.", profile.fields.name);
        }
        let secret = Secret { password: input.password.unwrap_or(old.password), totp: totp.unwrap_or(old.totp) };
        login.site = site;
        login.username = input.username.trim().to_string();
        login.note = input.note.trim().to_string();
        login.has_password = !secret.password.is_empty();
        login.has_totp = secret.totp.is_some();
        login.updated_at = now;
        if login.username.is_empty() && !login.has_password && !login.has_totp {
            bail!("A login needs a username, a password or a 2FA secret.");
        }
        let key = self.logins_key(true)?.expect("made when missing");
        let sealed = seal(&key, &login.id, &secret)?;
        self.with_db(|c| put(c, &login, &sealed))?;
        Ok(login)
    }

    pub fn login_delete(&self, id: &str) -> Result<()> {
        self.with_db(|c| {
            get(c, id)?;
            c.execute("DELETE FROM logins WHERE id = ?1", params![id])?;
            Ok(())
        })
    }

    /// The password and 2FA secret, for Show and Copy.
    pub fn login_reveal(&self, id: &str) -> Result<Value> {
        let (_, s) = self.unlock(id)?;
        Ok(json!({ "password": s.password, "totp": s.totp.map(|t| t.secret) }))
    }

    /// The 2FA code now, and the seconds it is good for.
    pub fn login_code(&self, id: &str) -> Result<Value> {
        let (_, s) = self.unlock(id)?;
        let t = s.totp.ok_or_else(|| anyhow!("This login has no 2FA secret."))?;
        let now = unix_now();
        let period = t.period.max(1);
        Ok(json!({ "code": code_at(&t, now), "left": period - now % period, "period": period }))
    }

    /// A profile's logins as a flow gets them, by site. Errors only when there are logins that can't be unlocked.
    pub(crate) fn logins_for_flow(&self, profile_id: &str) -> Result<Value> {
        if self.with_db(|c| count(c, profile_id))? == 0 {
            return Ok(json!({}));
        }
        let mut out = serde_json::Map::new();
        for (login, s) in self.logins_with_secrets(profile_id)? {
            out.insert(login.site, json!({ "username": login.username, "password": s.password, "totp": s.totp }));
        }
        Ok(Value::Object(out))
    }

    /// Every login of a profile, unlocked: for flows and for a backup.
    pub(crate) fn logins_with_secrets(&self, profile_id: &str) -> Result<Vec<(Login, Secret)>> {
        let rows: Vec<(String, Vec<u8>)> = self.with_db(|c| {
            let mut st = c.prepare("SELECT data, secret FROM logins WHERE profile_id = ?1")?;
            let rows = st.query_map(params![profile_id], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })?;
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        let key = self.logins_key(false)?.ok_or_else(|| anyhow!("The key for saved logins is missing, so they can't be unlocked."))?;
        rows.into_iter()
            .map(|(data, sealed)| {
                let login = parse(&data)?;
                let s = open(&key, &login.id, &sealed)?;
                Ok((login, s))
            })
            .collect()
    }

    /// Puts logins (from a backup) on a profile, each under a new id.
    pub(crate) fn logins_import(&self, profile_id: &str, logins: Vec<(Login, Secret)>) -> Result<usize> {
        if logins.is_empty() {
            return Ok(0);
        }
        let key = self.logins_key(true)?.expect("made when missing");
        let n = logins.len();
        self.with_db(|c| {
            let tx = c.unchecked_transaction()?;
            import(&tx, &key, logins, Some(profile_id))?;
            tx.commit()?;
            Ok(())
        })?;
        Ok(n)
    }

    /// Imports logins from an Apple Passwords / iCloud Keychain, Chrome, Bitwarden, or generic CSV.
    /// When `dry_run` is true, returns the parsed preview without saving anything or touching the keychain.
    pub fn logins_import_csv(&self, profile_id: &str, csv_text: &str, on_exists: &str, dry_run: bool) -> Result<Value> {
        self.get(profile_id)?;
        let update_existing = match on_exists {
            "skip" | "" => false,
            "update" => true,
            other => bail!("Unknown import option: {other}"),
        };
        let parsed = parse_logins_csv(csv_text)?;
        let existing = self.logins(profile_id)?;
        let by_site: std::collections::HashMap<String, Login> = existing.into_iter().map(|l| (l.site.clone(), l)).collect();

        let (mut added, mut updated, mut skipped, mut failed) = (0usize, 0usize, parsed.skipped, parsed.failed);
        let mut warnings = parsed.warnings;
        let mut preview = Vec::new();
        let mut seen_in_file = std::collections::HashSet::new();

        for row in parsed.rows {
            let site_already_in_file = !seen_in_file.insert(row.site.clone());
            let exists = by_site.get(&row.site);
            let status = if site_already_in_file {
                "duplicate_in_file"
            } else if exists.is_some() {
                if update_existing { "update" } else { "skip" }
            } else {
                "add"
            };
            if preview.len() < 100 {
                preview.push(json!({
                    "site": row.site,
                    "username": row.username,
                    "has_password": !row.password.is_empty(),
                    "has_totp": row.totp.is_some(),
                    "status": status,
                }));
            }
            if site_already_in_file || (exists.is_some() && !update_existing) {
                skipped += 1;
                continue;
            }
            if dry_run {
                if exists.is_some() { updated += 1; } else { added += 1; }
                continue;
            }
            let input = if let Some(old) = exists {
                LoginInput {
                    id: Some(old.id.clone()),
                    profile_id: profile_id.to_string(),
                    site: row.site.clone(),
                    username: if row.username.is_empty() { old.username.clone() } else { row.username.clone() },
                    note: if row.note.is_empty() { old.note.clone() } else { row.note.clone() },
                    password: if row.password.is_empty() { None } else { Some(row.password) },
                    totp: row.totp_raw,
                }
            } else {
                LoginInput {
                    id: None,
                    profile_id: profile_id.to_string(),
                    site: row.site.clone(),
                    username: row.username,
                    note: row.note,
                    password: Some(row.password),
                    totp: row.totp_raw,
                }
            };
            match self.login_save(input) {
                Ok(_) => {
                    if exists.is_some() { updated += 1; } else { added += 1; }
                }
                Err(e) => {
                    failed += 1;
                    if warnings.len() < 50 {
                        warnings.push(format!("{}: {e:#}", row.site));
                    }
                }
            }
        }
        Ok(json!({
            "format": parsed.format,
            "added": added,
            "updated": updated,
            "skipped": skipped,
            "failed": failed,
            "warnings": warnings,
            "preview": preview,
        }))
    }

    /// Exports a profile's saved logins as CSV in Apple Passwords / iCloud format (default) or Chrome format.
    pub fn logins_export_csv(&self, profile_id: &str, format: &str) -> Result<Value> {
        let profile = self.get(profile_id)?;
        let items = self.logins_with_secrets(profile_id)?;
        let (csv, fmt_name) = format_logins_csv(&items, format);
        let safe: String = profile.fields.name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
        let safe = safe.trim_matches('-');
        let filename = format!("masq-passwords-{}-{fmt_name}.csv", if safe.is_empty() { "profile" } else { safe });
        Ok(json!({ "csv": csv, "count": items.len(), "format": fmt_name, "filename": filename }))
    }
}

// ---------------------------------------------------------------------------
// CSV import / export (Apple / iCloud Passwords, Chrome, Bitwarden, generic)
// ---------------------------------------------------------------------------

#[derive(Debug)]
struct CsvLoginRow {
    site: String,
    username: String,
    password: String,
    note: String,
    totp: Option<Totp>,
    totp_raw: Option<String>,
}

struct ParsedCsvLogins {
    format: &'static str,
    rows: Vec<CsvLoginRow>,
    skipped: usize,
    failed: usize,
    warnings: Vec<String>,
}

/// Minimal RFC 4180 CSV parser handling BOM, CRLF/LF, quoted fields, doubled quotes, and multiline values.
fn parse_csv_records(input: &str) -> Vec<Vec<String>> {
    let text = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut records = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;
    let mut started_field = false;

    while let Some(c) = chars.next() {
        if in_quotes {
            match c {
                '"' => {
                    if chars.peek() == Some(&'"') {
                        chars.next();
                        field.push('"');
                    } else {
                        in_quotes = false;
                    }
                }
                _ => field.push(c),
            }
        } else {
            match c {
                '"' if field.is_empty() && !started_field => {
                    in_quotes = true;
                    started_field = true;
                }
                ',' => {
                    row.push(std::mem::take(&mut field));
                    started_field = false;
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    row.push(std::mem::take(&mut field));
                    if row.iter().any(|f| !f.is_empty()) {
                        records.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                    started_field = false;
                }
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    if row.iter().any(|f| !f.is_empty()) {
                        records.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                    started_field = false;
                }
                _ => {
                    field.push(c);
                    started_field = true;
                }
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if row.iter().any(|f| !f.is_empty()) {
            records.push(row);
        }
    }
    records
}

fn find_col(headers: &[String], names: &[&str]) -> Option<usize> {
    headers.iter().position(|h| names.contains(&h.as_str()))
}

fn cell(row: &[String], idx: Option<usize>) -> &str {
    idx.and_then(|i| row.get(i)).map(|s| s.as_str()).unwrap_or("")
}

fn parse_logins_csv(csv_text: &str) -> Result<ParsedCsvLogins> {
    let records = parse_csv_records(csv_text);
    if records.is_empty() {
        bail!("That CSV is empty.");
    }
    let headers: Vec<String> = records[0].iter().map(|h| h.trim().to_ascii_lowercase()).collect();

    let url_col = find_col(&headers, &["url", "login_uri", "website", "uri", "origin", "site"]);
    let user_col = find_col(&headers, &["username", "login_username", "user", "email", "account"]);
    let pass_col = find_col(&headers, &["password", "login_password", "pass"]);
    let note_col = find_col(&headers, &["notes", "note", "comments", "comment"]);
    let totp_col = find_col(&headers, &["otpauth", "login_totp", "totp", "otp", "2fa"]);
    let type_col = find_col(&headers, &["type"]);
    let title_col = find_col(&headers, &["title", "name"]);

    if url_col.is_none() || (user_col.is_none() && pass_col.is_none()) {
        bail!("Couldn't recognize this CSV's columns. Export from Apple Passwords (Title,URL,Username,Password,Notes,OTPAuth), Chrome, or Bitwarden.");
    }

    let format = if headers.iter().any(|h| h == "otpauth") && headers.iter().any(|h| h == "title") {
        "apple"
    } else if headers.iter().any(|h| h == "login_uri" || h == "login_username") {
        "bitwarden"
    } else if headers.iter().any(|h| h == "url") && headers.iter().any(|h| h == "name") && headers.iter().any(|h| h == "note") {
        "chrome"
    } else {
        "csv"
    };

    let mut rows = Vec::new();
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut warnings = Vec::new();

    for (i, rec) in records.iter().enumerate().skip(1) {
        let line_no = i + 1;
        if let Some(tc) = type_col {
            let kind = cell(rec, Some(tc)).trim().to_ascii_lowercase();
            if !kind.is_empty() && kind != "login" {
                skipped += 1;
                continue;
            }
        }
        let raw_url = cell(rec, url_col).trim();
        let fallback_title = cell(rec, title_col).trim();
        let site = match site_key(if raw_url.is_empty() { fallback_title } else { raw_url }) {
            Ok(s) => s,
            Err(_) => {
                failed += 1;
                if warnings.len() < 50 {
                    warnings.push(format!("Line {line_no}: skipped (missing or invalid site address)."));
                }
                continue;
            }
        };
        let username = cell(rec, user_col).trim().to_string();
        let password = cell(rec, pass_col).to_string();
        let note = cell(rec, note_col).trim().to_string();
        let totp_text = cell(rec, totp_col).trim();
        let (totp, totp_raw) = if totp_text.is_empty() {
            (None, None)
        } else {
            match parse_totp(totp_text) {
                Ok(t) => (t, Some(totp_text.to_string())),
                Err(e) => {
                    if warnings.len() < 50 {
                        warnings.push(format!("Line {line_no} ({site}): 2FA secret skipped — {e:#}"));
                    }
                    (None, None)
                }
            }
        };
        if username.is_empty() && password.is_empty() && totp.is_none() {
            skipped += 1;
            continue;
        }
        rows.push(CsvLoginRow { site, username, password, note, totp, totp_raw });
    }
    Ok(ParsedCsvLogins { format, rows, skipped, failed, warnings })
}

fn csv_escape(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn totp_uri(site: &str, username: &str, t: &Totp) -> String {
    let label = if username.is_empty() { site.to_string() } else { format!("{site}:{username}") };
    let enc_label: String = label.bytes().map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b':' => (b as char).to_string(),
        _ => format!("%{b:02X}"),
    }).collect();
    format!("otpauth://totp/{enc_label}?secret={}&algorithm={}&digits={}&period={}", t.secret, t.algorithm, t.digits, t.period)
}

fn format_logins_csv(items: &[(Login, Secret)], format: &str) -> (String, &'static str) {
    let mut sorted: Vec<&(Login, Secret)> = items.iter().collect();
    sorted.sort_by(|a, b| a.0.site.cmp(&b.0.site).then_with(|| a.0.username.cmp(&b.0.username)));
    if format.eq_ignore_ascii_case("chrome") {
        let mut out = String::from("name,url,username,password,note\n");
        for (login, secret) in sorted {
            let url = format!("https://{}", login.site);
            let cols = [login.site.as_str(), url.as_str(), login.username.as_str(), secret.password.as_str(), login.note.as_str()];
            out.push_str(&cols.into_iter().map(csv_escape).collect::<Vec<_>>().join(","));
            out.push('\n');
        }
        (out, "chrome")
    } else {
        let mut out = String::from("Title,URL,Username,Password,Notes,OTPAuth\n");
        for (login, secret) in sorted {
            let url = format!("https://{}", login.site);
            let otp = secret.totp.as_ref().map(|t| totp_uri(&login.site, &login.username, t)).unwrap_or_default();
            let cols = [login.site.as_str(), url.as_str(), login.username.as_str(), secret.password.as_str(), login.note.as_str(), otp.as_str()];
            out.push_str(&cols.into_iter().map(csv_escape).collect::<Vec<_>>().join(","));
            out.push('\n');
        }
        (out, "apple")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn totp(secret: &[u8], algorithm: &str) -> Totp {
        // base32 of the RFC's ASCII test secrets
        let mut s = String::new();
        let (mut buf, mut bits) = (0u64, 0);
        for &b in secret {
            buf = (buf << 8) | b as u64;
            bits += 8;
            while bits >= 5 {
                bits -= 5;
                s.push(b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[((buf >> bits) & 31) as usize] as char);
            }
        }
        if bits > 0 {
            s.push(b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[((buf << (5 - bits)) & 31) as usize] as char);
        }
        Totp { secret: s, digits: 8, period: 30, algorithm: algorithm.into() }
    }

    #[test]
    fn codes_match_the_rfc_6238_examples() {
        let sha1 = totp(b"12345678901234567890", "SHA1");
        let sha256 = totp(b"12345678901234567890123456789012", "SHA256");
        let sha512 = totp(b"1234567890123456789012345678901234567890123456789012345678901234", "SHA512");
        for (t, a, b, c) in [(59, "94287082", "46119246", "90693936"), (1111111109, "07081804", "68084774", "25091201"), (20000000000, "65353130", "77737706", "47863826")] {
            assert_eq!((code_at(&sha1, t).as_str(), code_at(&sha256, t).as_str(), code_at(&sha512, t).as_str()), (a, b, c), "at {t}");
        }
    }

    #[test]
    fn a_secret_is_read_as_a_site_shows_it_or_from_its_link() {
        let t = parse_totp("jbsw y3dp ehpk 3pxp").unwrap().unwrap();
        assert_eq!((t.secret.as_str(), t.digits, t.period, t.algorithm.as_str()), ("JBSWY3DPEHPK3PXP", 6, 30, "SHA1"));
        let t = parse_totp("otpauth://totp/Example:alice%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&digits=8&period=60&algorithm=sha256").unwrap().unwrap();
        assert_eq!((t.secret.as_str(), t.digits, t.period, t.algorithm.as_str()), ("JBSWY3DPEHPK3PXP", 8, 60, "SHA256"));
        assert!(parse_totp("  ").unwrap().is_none());
        assert!(parse_totp("hunter2!").unwrap_err().to_string().contains("A–Z"));
        assert!(parse_totp("otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1").unwrap_err().to_string().contains("HOTP"));
        assert!(parse_totp("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5").is_err());
        assert_eq!(unescape("a%40b+c%2"), "a@b c%2");
    }

    #[test]
    fn a_site_is_kept_as_its_address() {
        for (typed, want) in [("example.com", "example.com"), ("https://www.Example.com/login?x=1", "example.com"), ("accounts.google.com:443", "accounts.google.com"),
            ("http://user@shop.example.co.uk/", "shop.example.co.uk"), ("WWW.Site.org.", "site.org")] {
            assert_eq!(site_key(typed).unwrap(), want, "{typed}");
        }
        assert!(site_key("  ").is_err());
        assert!(site_key("my bank").is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn logins_are_saved_locked_edited_and_go_with_their_profile() {
        use crate::paths::Paths;
        use crate::profiles::ProfileFields;
        use crate::runner::StatusInfo;
        use std::sync::Arc;
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
            Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "Shop A".into(), ..Default::default() }).unwrap();
        let other = core.create(ProfileFields { name: "Shop B".into(), ..Default::default() }).unwrap();
        assert_eq!(core.logins_for_flow(&p.id).unwrap(), json!({}));
        assert!(core.logins_key(false).unwrap().is_none(), "no key until a login is saved");

        let input = |site: &str| LoginInput { profile_id: p.id.clone(), site: site.into(), username: " ann@example.com ".into(),
            password: Some("pa55word".into()), totp: Some("JBSWY3DPEHPK3PXP".into()), ..Default::default() };
        let saved = core.login_save(input("https://www.example.com/login")).unwrap();
        assert_eq!((saved.site.as_str(), saved.username.as_str(), saved.has_password, saved.has_totp), ("example.com", "ann@example.com", true, true));
        let key_file = core.paths.root.join("logins.key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&key_file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let raw: Vec<u8> = core.with_db(|c| Ok(c.query_row("SELECT secret FROM logins", [], |r| r.get(0))?)).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("pa55word"), "stored locked");
        assert!(core.login_save(input("example.com")).unwrap_err().to_string().contains("already has a login for example.com"));

        // Editing without a password or 2FA secret keeps the stored ones; an empty one removes it.
        let edited = core.login_save(LoginInput { id: Some(saved.id.clone()), profile_id: p.id.clone(), site: "example.com".into(), username: "ann".into(),
            totp: Some(String::new()), ..Default::default() }).unwrap();
        assert!(edited.has_password && !edited.has_totp);
        assert_eq!(core.login_reveal(&saved.id).unwrap(), json!({"password": "pa55word", "totp": null}));
        assert!(core.login_code(&saved.id).unwrap_err().to_string().contains("no 2FA"));
        core.login_save(LoginInput { id: Some(saved.id.clone()), profile_id: p.id.clone(), site: "example.com".into(), username: "ann".into(),
            totp: Some("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP".into()), ..Default::default() }).unwrap();
        let code = core.login_code(&saved.id).unwrap();
        assert_eq!(code["code"].as_str().unwrap().len(), 6);
        assert!((1..=30).contains(&code["left"].as_u64().unwrap()));
        // Not another profile's to edit.
        assert!(core.login_save(LoginInput { id: Some(saved.id.clone()), profile_id: other.id.clone(), site: "x.com".into(), username: "x".into(), ..Default::default() }).is_err());
        assert!(core.login_save(LoginInput { profile_id: p.id.clone(), site: "empty.com".into(), ..Default::default() }).unwrap_err().to_string().contains("needs a username"));

        let flow = core.logins_for_flow(&p.id).unwrap();
        assert_eq!(flow["example.com"]["password"], "pa55word");
        assert_eq!(flow["example.com"]["totp"]["secret"], "JBSWY3DPEHPK3PXP");

        // A new session reads the same key back.
        drop(core);
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
            Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        assert_eq!(core.login_reveal(&saved.id).unwrap()["password"], "pa55word");
        core.logins_import(&other.id, core.logins_with_secrets(&p.id).unwrap()).unwrap();
        assert_eq!(core.logins(&other.id).unwrap()[0].site, "example.com");
        assert_ne!(core.logins(&other.id).unwrap()[0].id, saved.id);
        // A backup someone else made can say anything: a 2FA secret no code can come from is refused, not kept.
        for (digits, period) in [(64, 30), (6, 0)] {
            let mut odd = core.logins_with_secrets(&p.id).unwrap();
            let t = odd[0].1.totp.as_mut().unwrap();
            (t.digits, t.period) = (digits, period);
            assert!(core.logins_import(&other.id, odd).unwrap_err().to_string().contains("2FA secret"));
        }
        assert_eq!(core.logins(&other.id).unwrap().len(), 1);

        core.delete(std::slice::from_ref(&p.id)).await.unwrap();
        assert!(core.logins(&p.id).unwrap().is_empty());
        assert_eq!(core.logins(&other.id).unwrap().len(), 1);
        core.login_delete(&core.logins(&other.id).unwrap()[0].id).unwrap();
        assert!(core.logins(&other.id).unwrap().is_empty());
    }

    #[test]
    fn a_locked_secret_opens_only_with_its_key_and_its_login() {
        let key = [7u8; 32];
        let s = Secret { password: "pa55word".into(), totp: parse_totp("JBSWY3DPEHPK3PXP").unwrap() };
        let sealed = seal(&key, "a", &s).unwrap();
        assert!(!String::from_utf8_lossy(&sealed).contains("pa55word"));
        assert_eq!(open(&key, "a", &sealed).unwrap(), s);
        assert!(open(&key, "b", &sealed).is_err(), "moved onto another login");
        assert!(open(&[8u8; 32], "a", &sealed).is_err(), "another key");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn csv_import_handles_apple_icloud_chrome_bitwarden_and_exports_apple_format() {
        use crate::paths::Paths;
        use crate::profiles::ProfileFields;
        use crate::runner::StatusInfo;
        use std::sync::Arc;
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(
            Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(|_: &str, _: Value| {}),
        )
        .unwrap();
        let p = core.create(ProfileFields { name: "Import Test".into(), ..Default::default() }).unwrap();

        // Apple Passwords / iCloud CSV with UTF-8 BOM, CRLF, quoted multiline note, and otpauth URI.
        let apple_csv = "\u{feff}Title,URL,Username,Password,Notes,OTPAuth\r\n\
GitHub,https://www.github.com/login,alice@example.com,\"p@ss,word\"\"1\",\"line 1\nline 2\",otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP&algorithm=SHA1&digits=6&period=30\r\n\
Example,https://example.com/,bob,secret123,,\r\n";

        // Dry run doesn't save or create keychain key.
        let dry = core.logins_import_csv(&p.id, apple_csv, "skip", true).unwrap();
        assert_eq!(dry["format"], "apple");
        assert_eq!(dry["added"], 2);
        assert!(core.logins(&p.id).unwrap().is_empty());
        assert!(core.logins_key(false).unwrap().is_none());

        let res = core.logins_import_csv(&p.id, apple_csv, "skip", false).unwrap();
        assert_eq!((res["added"].as_u64(), res["updated"].as_u64(), res["skipped"].as_u64()), (Some(2), Some(0), Some(0)));
        let list = core.logins(&p.id).unwrap();
        assert_eq!(list.len(), 2);
        let gh = list.iter().find(|l| l.site == "github.com").unwrap();
        assert_eq!(gh.username, "alice@example.com");
        assert_eq!(gh.note, "line 1\nline 2");
        assert!(gh.has_password && gh.has_totp);
        assert_eq!(core.login_reveal(&gh.id).unwrap()["password"], "p@ss,word\"1");

        // Re-importing in skip mode skips both; in update mode updates password.
        let skipped = core.logins_import_csv(&p.id, apple_csv, "skip", false).unwrap();
        assert_eq!((skipped["added"].as_u64(), skipped["skipped"].as_u64()), (Some(0), Some(2)));
        let update_csv = "name,url,username,password,note\nExample,https://example.com,bob,new-pass,updated note\n";
        let upd = core.logins_import_csv(&p.id, update_csv, "update", false).unwrap();
        assert_eq!(upd["format"], "chrome");
        assert_eq!(upd["updated"], 1);
        let ex = core.logins(&p.id).unwrap().into_iter().find(|l| l.site == "example.com").unwrap();
        assert_eq!(core.login_reveal(&ex.id).unwrap()["password"], "new-pass");
        assert_eq!(ex.note, "updated note");

        // Bitwarden CSV skips non-login entries.
        let bw_csv = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
,0,note,Secret Note,hi,,,,,,\n\
,0,login,Mail,my mail,,,https://mail.example.org/,carol,mailpass,JBSWY3DPEHPK3PXP\n";
        let bw = core.logins_import_csv(&p.id, bw_csv, "skip", false).unwrap();
        assert_eq!(bw["format"], "bitwarden");
        assert_eq!((bw["added"].as_u64(), bw["skipped"].as_u64()), (Some(1), Some(1)));

        // Export Apple format round-trips cleanly.
        let exp = core.logins_export_csv(&p.id, "apple").unwrap();
        assert_eq!(exp["count"], 3);
        let csv_out = exp["csv"].as_str().unwrap();
        assert!(csv_out.starts_with("Title,URL,Username,Password,Notes,OTPAuth\n"));
        assert!(csv_out.contains("otpauth://totp/"));
        let p2 = core.create(ProfileFields { name: "Roundtrip".into(), ..Default::default() }).unwrap();
        let rt = core.logins_import_csv(&p2.id, csv_out, "skip", false).unwrap();
        assert_eq!(rt["added"], 3);
        let gh2 = core.logins(&p2.id).unwrap().into_iter().find(|l| l.site == "github.com").unwrap();
        assert_eq!(core.login_reveal(&gh2.id).unwrap()["password"], "p@ss,word\"1");
        assert!(gh2.has_totp);
    }
}
