//! Check a profile: the runner opens a hidden, throwaway copy of it (same engine, fingerprint and proxy, an empty
//! data folder) and reports what sites see and whether anything gives this computer away. The profile itself may be
//! open meanwhile; its data isn't touched.
use crate::core::Core;
use crate::profiles;
use crate::runner;
use anyhow::{bail, Result};
use serde_json::{json, Value};

impl Core {
    pub async fn profile_check(&self, id: &str) -> Result<Value> {
        let p = self.get(id)?;
        let s = self.settings()?;
        // The copy is a browser of its own, so it holds a key of its own while it runs.
        let holder = format!("{id}:check");
        let clearcote = p.fields.engine == profiles::ENGINE_CLEARCOTE;
        if clearcote && s.clearcote_keys.is_empty() {
            bail!("Add a Clearcote license key in Settings to check this profile.");
        }
        let lease = if clearcote {
            self.cc_keys.lease(&s.clearcote_keys, &holder)?
        } else if p.fields.needs_license() {
            self.keys.lease(&s.license_keys, &holder)?
        } else {
            None
        };
        let msg = json!({
            "profile": p,
            "engines_dir": self.paths.engines(),
            "settings": runner::settings_payload(&s, lease.as_ref().map(|l| l.key()), clearcote),
        });
        runner::oneshot(&s, &self.paths.engines(), "profile_check", msg, &self.paths.state_dir(id)).await
    }
}
