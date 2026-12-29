//! Built-in per-profile passkeys (WebAuthn virtual authenticator credentials for Chromium engines).
//!
//! Each passkey's private key and user metadata are stored encrypted with XChaCha20-Poly1305 under the same
//! key that locks saved logins (`Core::logins_key`), bound to the passkey's id as AAD. No keychain entry is
//! created until the user saves a login or creates a passkey.
use crate::core::Core;
use crate::db::Missing;
use crate::logins::{open_bytes, seal_bytes, Key};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Public metadata for a saved passkey: never the private key itself.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Passkey {
    pub id: String,
    pub profile_id: String,
    pub rp_id: String,
    /// Standard base64 credential ID as Chromium's CDP WebAuthn emits and expects it.
    pub credential_id: String,
    /// Display name / email when the site provided one during registration.
    pub user_name: String,
    pub sign_count: u32,
    pub is_resident: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// Encrypted payload for a passkey.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct PasskeySecret {
    /// Standard base64 PKCS#8 DER private key as Chromium's CDP WebAuthn emits and expects it.
    pub private_key: String,
    /// Standard base64 user handle (may be empty for non-resident credentials).
    pub user_handle: String,
    pub user_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_eligible: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_state: Option<bool>,
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<(String, Vec<u8>)> {
    Ok((r.get(0)?, r.get(1)?))
}

fn parse(data: &str) -> Result<Passkey> {
    Ok(serde_json::from_str(data)?)
}

pub fn list(conn: &Connection, profile_id: &str) -> Result<Vec<Passkey>> {
    let mut st = conn.prepare("SELECT data, secret FROM passkeys WHERE profile_id = ?1")?;
    let mut out = st.query_map(params![profile_id], row)?.map(|r| parse(&r?.0)).collect::<Result<Vec<_>>>()?;
    out.sort_by(|a, b| a.rp_id.cmp(&b.rp_id).then_with(|| a.user_name.cmp(&b.user_name)).then_with(|| a.credential_id.cmp(&b.credential_id)));
    Ok(out)
}

fn get(conn: &Connection, id: &str) -> Result<(Passkey, Vec<u8>)> {
    let (data, secret) = conn
        .query_row("SELECT data, secret FROM passkeys WHERE id = ?1", params![id], row)
        .optional()?
        .ok_or_else(|| anyhow!(Missing("Passkey not found")))?;
    Ok((parse(&data)?, secret))
}

fn get_by_cred(conn: &Connection, profile_id: &str, rp_id: &str, credential_id: &str) -> Result<Option<(Passkey, Vec<u8>)>> {
    let found = conn
        .query_row(
            "SELECT data, secret FROM passkeys WHERE profile_id = ?1 AND rp_id = ?2 AND credential_id = ?3",
            params![profile_id, rp_id, credential_id],
            row,
        )
        .optional()?;
    match found {
        Some((data, secret)) => Ok(Some((parse(&data)?, secret))),
        None => Ok(None),
    }
}

fn put(conn: &Connection, p: &Passkey, sealed: &[u8]) -> Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO passkeys (id, profile_id, rp_id, credential_id, data, secret) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![p.id, p.profile_id, p.rp_id, p.credential_id, serde_json::to_string(p)?, sealed],
    )?;
    Ok(())
}

pub fn delete_profile(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute("DELETE FROM passkeys WHERE profile_id = ?1", params![profile_id])?;
    Ok(())
}

fn seal(key: &Key, id: &str, secret: &PasskeySecret) -> Result<Vec<u8>> {
    seal_bytes(key, id, &serde_json::to_vec(secret)?)
}

fn open(key: &Key, id: &str, blob: &[u8]) -> Result<PasskeySecret> {
    Ok(serde_json::from_slice(&open_bytes(key, id, blob)?)?)
}

/// Inserts backed-up passkeys locked under this computer's key; with `onto`, assigns all to that profile.
pub(crate) fn import(conn: &Connection, key: &Key, items: Vec<(Passkey, PasskeySecret)>, onto: Option<&str>) -> Result<()> {
    for (mut p, secret) in items {
        if p.rp_id.trim().is_empty() || p.credential_id.trim().is_empty() || secret.private_key.trim().is_empty() {
            bail!("The backup is damaged: it holds an incomplete passkey.");
        }
        p.id = uuid::Uuid::new_v4().to_string();
        if let Some(pid) = onto {
            p.profile_id = pid.to_string();
        }
        put(conn, &p, &seal(key, &p.id, &secret)?)?;
    }
    Ok(())
}

/// Best-effort human-readable label from a WebAuthn `userName` or base64-encoded UTF-8 `userHandle`.
fn decode_user_hint(cred: &Value) -> String {
    if let Some(s) = cred["userName"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return s.to_string();
    }
    if let Some(s) = cred["userDisplayName"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return s.to_string();
    }
    use base64::Engine;
    if let Some(h) = cred["userHandle"].as_str().filter(|s| !s.is_empty()) {
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(h) {
            if let Ok(text) = std::str::from_utf8(&bytes) {
                let t = text.trim();
                if !t.is_empty() && t.len() <= 128 && t.chars().all(|c| !c.is_control()) {
                    return t.to_string();
                }
            }
        }
    }
    String::new()
}

fn to_cdp(p: &Passkey, s: &PasskeySecret) -> Value {
    let mut obj = json!({
        "credentialId": p.credential_id,
        "isResidentCredential": p.is_resident,
        "rpId": p.rp_id,
        "privateKey": s.private_key,
        "userHandle": s.user_handle,
        "signCount": p.sign_count,
    });
    if let Some(v) = s.backup_eligible {
        obj["backupEligibility"] = json!(v);
    }
    if let Some(v) = s.backup_state {
        obj["backupState"] = json!(v);
    }
    obj
}

impl Core {
    pub fn passkeys(&self, profile_id: &str) -> Result<Vec<Passkey>> {
        self.with_db(|c| list(c, profile_id))
    }

    /// Unlocked passkeys in CDP `WebAuthn.addCredential` format for the runner on launch.
    /// Returns an empty list if the profile has passkeys disabled or runs on Firefox.
    pub(crate) fn passkeys_for_runner(&self, profile_id: &str) -> Value {
        let Ok(p) = self.get(profile_id) else {
            return json!([]);
        };
        if !p.fields.passkeys || p.fields.engine == crate::profiles::ENGINE_FIREFOX {
            return json!([]);
        }
        match self.passkeys_with_secrets(profile_id) {
            Ok(items) => Value::Array(items.iter().map(|(pk, s)| to_cdp(pk, s)).collect()),
            Err(e) => {
                eprintln!("Couldn't unlock passkeys for {profile_id}: {e:#}");
                json!([])
            }
        }
    }

    pub(crate) fn passkeys_with_secrets(&self, profile_id: &str) -> Result<Vec<(Passkey, PasskeySecret)>> {
        let rows: Vec<(String, Vec<u8>)> = self.with_db(|c| {
            let mut st = c.prepare("SELECT data, secret FROM passkeys WHERE profile_id = ?1")?;
            let out = st.query_map(params![profile_id], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(out)
        })?;
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        let key = self.logins_key(false)?.ok_or_else(|| anyhow!("The key for saved logins and passkeys is missing."))?;
        rows.into_iter()
            .map(|(data, sealed)| {
                let p = parse(&data)?;
                let s = open(&key, &p.id, &sealed)?;
                Ok((p, s))
            })
            .collect()
    }

    pub(crate) fn passkeys_import(&self, profile_id: &str, items: Vec<(Passkey, PasskeySecret)>) -> Result<usize> {
        if items.is_empty() {
            return Ok(0);
        }
        let key = self.logins_key(true)?.expect("made when missing");
        let n = items.len();
        self.with_db(|c| {
            let tx = c.unchecked_transaction()?;
            import(&tx, &key, items, Some(profile_id))?;
            tx.commit()?;
            Ok(())
        })?;
        (self.notify)("passkeys-changed", json!({ "profile_id": profile_id }));
        Ok(n)
    }

    /// Saves or updates a passkey reported by the runner's CDP `WebAuthn.credentialAdded` event.
    pub(crate) fn passkey_save(&self, profile_id: &str, cred: &Value) -> Result<Passkey> {
        self.get(profile_id)?;
        let rp_id = cred["rpId"].as_str().unwrap_or("").trim().to_ascii_lowercase();
        let credential_id = cred["credentialId"].as_str().unwrap_or("").trim().to_string();
        let private_key = cred["privateKey"].as_str().unwrap_or("").trim().to_string();
        if rp_id.is_empty() || credential_id.is_empty() || private_key.is_empty() {
            bail!("Passkey credential is missing rpId, credentialId or privateKey.");
        }
        let user_handle = cred["userHandle"].as_str().unwrap_or("").to_string();
        let is_resident = cred["isResidentCredential"].as_bool().unwrap_or(true);
        let sign_count = cred["signCount"].as_u64().unwrap_or(0).min(u32::MAX as u64) as u32;
        let user_hint = decode_user_hint(cred);
        let now = chrono::Utc::now().to_rfc3339();
        let existing = self.with_db(|c| get_by_cred(c, profile_id, &rp_id, &credential_id))?;
        let (p, secret) = match existing {
            Some((mut old, old_blob)) => {
                let key = self.logins_key(false)?.ok_or_else(|| anyhow!("The key for saved logins and passkeys is missing."))?;
                let old_s = open(&key, &old.id, &old_blob)?;
                old.sign_count = old.sign_count.max(sign_count);
                old.is_resident = is_resident;
                if !user_hint.is_empty() && old.user_name.is_empty() {
                    old.user_name = user_hint.clone();
                }
                old.updated_at = now;
                let s = PasskeySecret {
                    private_key,
                    user_handle: if user_handle.is_empty() { old_s.user_handle } else { user_handle },
                    user_name: if user_hint.is_empty() { old_s.user_name } else { user_hint },
                    backup_eligible: cred["backupEligibility"].as_bool().or(old_s.backup_eligible),
                    backup_state: cred["backupState"].as_bool().or(old_s.backup_state),
                };
                (old, s)
            }
            None => {
                let p = Passkey {
                    id: uuid::Uuid::new_v4().to_string(),
                    profile_id: profile_id.to_string(),
                    rp_id,
                    credential_id,
                    user_name: user_hint.clone(),
                    sign_count,
                    is_resident,
                    created_at: now.clone(),
                    updated_at: now,
                };
                let s = PasskeySecret {
                    private_key,
                    user_handle,
                    user_name: user_hint,
                    backup_eligible: cred["backupEligibility"].as_bool(),
                    backup_state: cred["backupState"].as_bool(),
                };
                (p, s)
            }
        };
        let key = self.logins_key(true)?.expect("made when missing");
        let sealed = seal(&key, &p.id, &secret)?;
        self.with_db(|c| put(c, &p, &sealed))?;
        (self.notify)("passkeys-changed", json!({ "profile_id": profile_id }));
        Ok(p)
    }

    /// Persists an updated `signCount` after a site asserts a passkey.
    pub(crate) fn passkey_asserted(&self, profile_id: &str, rp_id: &str, credential_id: &str, sign_count: u32) -> Result<()> {
        let rp_id = rp_id.trim().to_ascii_lowercase();
        let credential_id = credential_id.trim();
        let Some((mut p, sealed)) = self.with_db(|c| get_by_cred(c, profile_id, &rp_id, credential_id))? else {
            return Ok(());
        };
        if sign_count <= p.sign_count {
            return Ok(());
        }
        p.sign_count = sign_count;
        p.updated_at = chrono::Utc::now().to_rfc3339();
        self.with_db(|c| put(c, &p, &sealed))?;
        (self.notify)("passkeys-changed", json!({ "profile_id": profile_id }));
        Ok(())
    }

    pub fn passkey_delete(&self, id: &str) -> Result<()> {
        let (p, _) = self.with_db(|c| {
            let item = get(c, id)?;
            c.execute("DELETE FROM passkeys WHERE id = ?1", params![id])?;
            Ok(item)
        })?;
        // Remove live from the open browser if running.
        let _ = self.sup.post(
            &p.profile_id,
            json!({ "cmd": "passkey_remove", "rp_id": p.rp_id, "credential_id": p.credential_id }),
        );
        (self.notify)("passkeys-changed", json!({ "profile_id": p.profile_id }));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread")]
    async fn passkeys_are_saved_encrypted_updated_and_deleted_with_profile() {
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
        let p = core.create(ProfileFields { name: "Passkey Test".into(), passkeys: true, ..Default::default() }).unwrap();
        assert!(core.passkeys(&p.id).unwrap().is_empty());
        assert_eq!(core.passkeys_for_runner(&p.id), json!([]));

        let cred = json!({
            "credentialId": "Y3JlZDE=",
            "isResidentCredential": true,
            "rpId": "Example.COM",
            "privateKey": "cHJpdi1rZXktbWF0ZXJpYWw=",
            "userHandle": "YWxpY2VAZXhhbXBsZS5jb20=",
            "signCount": 1,
            "backupEligibility": true,
            "backupState": true,
        });
        let saved = core.passkey_save(&p.id, &cred).unwrap();
        assert_eq!(saved.rp_id, "example.com");
        assert_eq!(saved.credential_id, "Y3JlZDE=");
        assert_eq!(saved.user_name, "alice@example.com");
        assert_eq!(saved.sign_count, 1);

        let raw: Vec<u8> = core.with_db(|c| Ok(c.query_row("SELECT secret FROM passkeys", [], |r| r.get(0))?)).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("cHJpdi1rZXktbWF0ZXJpYWw="), "stored encrypted");

        let runner_creds = core.passkeys_for_runner(&p.id);
        assert_eq!(runner_creds.as_array().unwrap().len(), 1);
        assert_eq!(runner_creds[0]["privateKey"], "cHJpdi1rZXktbWF0ZXJpYWw=");
        assert_eq!(runner_creds[0]["rpId"], "example.com");

        core.passkey_asserted(&p.id, "example.com", "Y3JlZDE=", 4).unwrap();
        assert_eq!(core.passkeys(&p.id).unwrap()[0].sign_count, 4);
        // Never goes backwards.
        core.passkey_asserted(&p.id, "example.com", "Y3JlZDE=", 2).unwrap();
        assert_eq!(core.passkeys(&p.id).unwrap()[0].sign_count, 4);

        // Disabled profile returns empty array to runner.
        let mut f = p.fields.clone();
        f.passkeys = false;
        core.update(&p.id, f).unwrap();
        assert_eq!(core.passkeys_for_runner(&p.id), json!([]));

        // Deleted cleanly with profile.
        core.delete(std::slice::from_ref(&p.id)).await.unwrap();
        assert!(core.passkeys(&p.id).unwrap().is_empty());
    }
}
