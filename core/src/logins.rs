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

pub fn seal(key: &Key, id: &str, secret: &Secret) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let plain = serde_json::to_vec(secret)?;
    // Bound to the login's id: a locked password can't be moved onto another login.
    let sealed = cipher.encrypt(&nonce, Payload { msg: &plain, aad: id.as_bytes() }).map_err(|_| anyhow!("The password couldn't be locked."))?;
    Ok([nonce.as_slice(), &sealed].concat())
}

pub fn open(key: &Key, id: &str, blob: &[u8]) -> Result<Secret> {
    if blob.len() < 24 {
        bail!("A saved login is damaged.");
    }
    let cipher = XChaCha20Poly1305::new(key.into());
    let plain = cipher
        .decrypt(blob[..24].into(), Payload { msg: &blob[24..], aad: id.as_bytes() })
        .map_err(|_| anyhow!("A saved login can't be unlocked with this computer's key. It was saved by another Masq, or the key was replaced."))?;
    Ok(serde_json::from_slice(&plain)?)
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
}
