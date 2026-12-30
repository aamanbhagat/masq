//! Application service shared by the UI commands and the Automation API.
use crate::clear::{self, Category, ProfileDirs};
use crate::keys::{mask, KeyPool};
use crate::paths::Paths;
use crate::profiles::{self, BulkSpec, Group, Profile, ProfileFields, Settings};
use crate::automation;
use crate::runner::{self, Emit, Purpose, Status, StatusInfo, Supervisor, SyncEmit, SyncFollower, SyncState};
use crate::windows::{self, Layout, Rect};
use crate::warmup::{self, SessionState, Warmup};
use anyhow::{anyhow, bail, Context, Result};
use base64::Engine;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Tells the UI something changed: (event name, payload).
pub type Notify = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// A launch that failed only because every license key or seat is taken right now, so it can wait for one:
/// all of Masq's keys are busy here, or Clearcote has no seat free on any of them.
pub(crate) fn no_free_key(e: &anyhow::Error) -> bool {
    e.downcast_ref::<crate::keys::AllInUse>().is_some()
        || e.downcast_ref::<runner::LaunchFailure>().is_some_and(|f| f.code.as_deref() == Some("key_busy"))
}

/// Returned by `Core::claim` when a profile, phone, or cloud browser is already held by another job,
/// so flow runs can wait for it to become free instead of failing right away.
#[derive(Debug)]
pub(crate) struct Busy {
    pub what: &'static str,
    pub message: String,
}

impl std::fmt::Display for Busy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Busy {}

/// A profile's place in `Core::launching`, given back when dropped.
pub(crate) struct Launching<'a>(&'a Mutex<HashSet<String>>, &'a str);

impl Drop for Launching<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap().remove(self.1);
    }
}

/// What a flow or a recording is doing with a profile, so nothing else drives it meanwhile.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Role {
    Flow,
    Record,
}

/// An extension in Masq's library (`<data>/Masq/extensions/`, written by the runner's extensions.py).
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
pub struct Extension {
    pub id: String,
    pub name: String,
    pub version: String,
    /// The unpacked folder, as a profile's `extension_paths` names it.
    pub path: String,
    /// The store's newer version, when the last check found one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub newer: Option<String>,
}

impl Extension {
    /// The entry `<id>.json` holds, if it is one: its own id, and the folder beside it is whole.
    fn read(dir: &Path, id: &str, entry: &str) -> Option<Self> {
        if id.len() != 32 || !id.bytes().all(|b| (b'a'..=b'p').contains(&b)) {
            return None;
        }
        let v: Value = serde_json::from_str(entry).ok()?;
        let folder = dir.join(id);
        if v["id"].as_str() != Some(id) || !folder.join("manifest.json").is_file() {
            return None;
        }
        let text = |k: &str| v[k].as_str().unwrap_or_default().to_owned();
        Some(Extension { id: id.to_owned(), name: text("name"), version: text("version"), path: folder.to_str()?.to_owned(), newer: None })
    }
}

/// Held while a flow uses a profile; dropping it frees the profile.
pub struct Claim {
    core: Arc<Core>,
    id: String,
    role: Role,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let mut claims = self.core.claims.lock().unwrap();
        if claims.get(&self.id) == Some(&self.role) {
            claims.remove(&self.id);
        }
    }
}

pub struct Core {
    /// Held for as long as this Masq is open; the system lets go of it when the process ends, however it ends.
    _lock: std::fs::File,
    db: Mutex<Connection>,
    pub paths: Paths,
    pub sup: Supervisor,
    pub keys: Arc<KeyPool>,
    /// Clearcote keys; each admits its plan's number of Clearcote browsers.
    pub cc_keys: Arc<KeyPool>,
    /// Profiles between "launch requested" and "runner registered", so a double click
    /// can't start the same profile twice (and take two keys).
    launching: Mutex<HashSet<String>>,
    /// Profiles whose cache is being deleted after their browser closed (autoclear.rs): a launch waits for it.
    pub(crate) clearing: Mutex<HashSet<String>>,
    /// Profiles a warm-up session is running in right now.
    pub(crate) warming: Mutex<HashSet<String>>,
    /// Profiles whose active warm-up session was paused temporarily for a flow run (so aborting it isn't recorded as a failure).
    pub(crate) paused_for_run: Mutex<HashSet<String>>,
    /// Tells the UI a profile's warm-up changed.
    on_warmup: Arc<dyn Fn(&str) + Send + Sync>,
    api: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// Why the Automation API isn't answering though it is turned on (its port is taken), for `info`.
    api_error: Mutex<Option<String>>,
    /// Masq is closing: nothing new is started.
    quitting: std::sync::atomic::AtomicBool,
    /// What the update check at startup did, per browser; None while it runs.
    updates: Mutex<Option<Value>>,
    /// Library extensions the store has a newer build of (id -> its version), as the last check found.
    ext_newer: Mutex<HashMap<String, String>>,
    /// Profiles a flow or a recording is using. A recording's claim ends with its browser.
    pub(crate) claims: Arc<Mutex<HashMap<String, Role>>>,
    /// Runs in progress, by id.
    pub(crate) active: Mutex<HashMap<String, automation::Run>>,
    /// Runs that were asked to stop.
    pub(crate) stopping: Mutex<HashSet<String>>,
    /// Run plans going on, and those asked to stop.
    pub(crate) plan_state: crate::plans::PlanState,
    pub(crate) notify: Notify,
    /// The key that locks saved logins, once read (the keychain is asked once a session).
    pub(crate) logins_key: Mutex<Option<crate::logins::Key>>,
    /// For Mobilerun's phone API and Clearcote's cloud one: one client, so its connections are reused.
    pub(crate) http: reqwest::Client,
    /// Maps Mobilerun device IDs and Connect proxy IDs to the API key that owns them.
    pub(crate) mobilerun_owners: Mutex<crate::phones::MobilerunOwners>,
    /// Cloud browsers Masq is connected to, and their live screens.
    pub(crate) cloud: crate::cloud::CloudState,
    /// The restore going on, if any: one at a time, stopped and undone when Masq quits early enough.
    pub(crate) restore: crate::backup::RestoreGate,
    /// The Telegram bot, when one is set up.
    pub(crate) telegram: crate::telegram::Telegram,
    /// Remote MCP Streamable HTTP server + Cloudflare Quick / Permanent Tunnel manager.
    pub(crate) mcp_tunnel: crate::mcp_tunnel::McpTunnel,
    /// Active Anthropic SSE streams so Stop and quit cancel in-flight HTTP reads immediately.
    pub(crate) claude_streams: crate::claude::ClaudeStreams,
}

impl Core {
    pub fn open(paths: Paths, emit: Emit, on_warmup: Arc<dyn Fn(&str) + Send + Sync>, on_sync: SyncEmit, notify: Notify) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&paths.profiles)?;
        std::fs::create_dir_all(&paths.state)?;
        #[cfg(unix)]
        {
            // Cookies, sign-ins, proxy logins and license keys are all under here.
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&paths.root, std::fs::Permissions::from_mode(0o700));
        }
        // One Masq per data folder: a second one would start the same schedules and warm-ups again, hand out the
        // same license keys twice, and mark the first one's runs as cut off.
        let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(paths.root.join("masq.lock"))?;
        // A closing instance (or a child process between fork and exec in parallel tests) may still be letting go of
        // the file lock for a few milliseconds.
        for attempt in 0..15 {
            match lock.try_lock() {
                Err(std::fs::TryLockError::WouldBlock) if attempt < 14 => std::thread::sleep(std::time::Duration::from_millis(20)),
                Err(std::fs::TryLockError::WouldBlock) => bail!("Masq is already open. Use the window that is open, or quit it first."),
                _ => break, // Ok, or a disk that can't lock files, which is no reason not to start
            }
        }
        let db = crate::db::open(&paths.db())?;
        // A restore that an earlier Masq began and didn't finish (force quit, crash, power cut) is undone before
        // anything else reads the profiles. If it can't be, Masq still starts: the next restore or start tries again.
        let restore = crate::backup::RestoreGate::default();
        match crate::backup::recover(&db, &paths) {
            Ok(told) => *restore.undone.lock().unwrap() = told,
            Err(e) => {
                eprintln!("Undoing a restore that was stopped part-way: {e:#}");
                *restore.undone.lock().unwrap() =
                    Some(format!("A restore was stopped part-way, and Masq couldn't undo all of it yet ({e:#}). It tries again at the next start."));
            }
        }
        crate::backup::sweep(&paths);
        profiles::rehome(&db, &paths)?;
        automation::interrupt_stale(&db)?;
        crate::plans::interrupt_stale(&db)?;
        crate::accounts::cut_off(&db, None, "Masq closed during the sign-up.")?;
        let clear_left = if let Ok(s) = profiles::load_settings_public(&db) {
            crate::accounts::sweep_shots(&paths, s.signup.shots_days);
            s.clear_cache_on_close
        } else {
            false
        };
        let engines = paths.engines();
        let (events, mut incoming) = tokio::sync::mpsc::unbounded_channel::<(String, Value)>();
        let claims: Arc<Mutex<HashMap<String, Role>>> = Default::default();
        let (closed_tx, mut closed_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let emit: Emit = {
            let claims = claims.clone();
            Arc::new(move |info: &StatusInfo| {
                if matches!(info.status, runner::Status::Stopped | runner::Status::Error) {
                    let mut c = claims.lock().unwrap();
                    if c.get(&info.id) == Some(&Role::Record) {
                        c.remove(&info.id); // the browser being recorded closed
                    }
                    if !runner::is_remote(&info.id) {
                        let _ = closed_tx.send(info.id.clone()); // its cache may be deleted now (autoclear.rs)
                    }
                }
                // The runner of a phone or a cloud browser isn't a profile's browser: the app would count it among
                // the running profiles. What it does is told through its run.
                if !runner::is_remote(&info.id) {
                    emit(info)
                }
            })
        };
        let core = Arc::new(Core {
            _lock: lock,
            db: Mutex::new(db),
            paths,
            sup: Supervisor::new(emit, on_sync, engines, events),
            keys: Default::default(),
            cc_keys: Arc::new(KeyPool::new("Clearcote key")),
            launching: Default::default(),
            clearing: Default::default(),
            warming: Default::default(),
            paused_for_run: Default::default(),
            on_warmup,
            api: Mutex::new(None),
            api_error: Mutex::new(None),
            quitting: Default::default(),
            updates: Mutex::new(None),
            ext_newer: Mutex::new(HashMap::new()),
            claims,
            active: Default::default(),
            stopping: Default::default(),
            plan_state: Default::default(),
            notify,
            logins_key: Mutex::new(None),
            http: reqwest::Client::builder()
                .user_agent(concat!("Masq/", env!("CARGO_PKG_VERSION")))
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(60))
                .build()?,
            mobilerun_owners: Default::default(),
            cloud: Default::default(),
            restore,
            telegram: Default::default(),
            mcp_tunnel: Default::default(),
            claude_streams: Default::default(),
        });
        let closer = Arc::downgrade(&core);
        tokio::spawn(async move {
            while let Some(id) = closed_rx.recv().await {
                let Some(core) = closer.upgrade() else { break };
                tokio::spawn(core.closed(id));
            }
        });
        if clear_left {
            // Held weakly until it runs: a core dropped before then (its data folder opened again) isn't kept alive.
            let sweeper = Arc::downgrade(&core);
            tokio::spawn(async move {
                if let Some(core) = sweeper.upgrade() {
                    core.clear_left_caches().await;
                }
            });
        }
        let listener = Arc::downgrade(&core);
        tokio::spawn(async move {
            while let Some((profile_id, ev)) = incoming.recv().await {
                let Some(core) = listener.upgrade() else { break };
                if ev["event"] == "ask" {
                    // A flow asking for its profile to be changed: answered on its own, the events go on meanwhile.
                    tokio::spawn(async move { core.answer_ask(&profile_id, ev).await });
                    continue;
                }
                if ev["event"] == "signup" {
                    // Saving a sign-up's password may wait on the system keychain: off the async threads, and still
                    // in order, so a later line about the same account never lands before an earlier one.
                    let _ = tokio::task::spawn_blocking(move || core.runner_event(&profile_id, ev)).await;
                } else {
                    core.runner_event(&profile_id, ev);
                }
            }
        });
        Ok(core)
    }

    /// What is driving a profile right now, if anything is.
    pub(crate) fn busy_with(&self, id: &str) -> Option<&'static str> {
        if self.warming.lock().unwrap().contains(id) {
            return Some("a warm-up session");
        }
        if self.sup.sync_state().map(|s| s.leader == id || s.followers.iter().any(|f| f.id == id)).unwrap_or(false) {
            return Some("a sync");
        }
        match self.claims.lock().unwrap().get(id) {
            Some(Role::Flow) => Some("an automation"),
            Some(Role::Record) => Some("a recording"),
            None => None,
        }
    }

    /// The profile's browser is open or starting, or something is driving it.
    pub(crate) fn in_use_now(&self, id: &str) -> bool {
        self.sup.is_active(id) || self.launching.lock().unwrap().contains(id) || self.busy_with(id).is_some()
    }

    /// Takes a profile for a flow or a recording, or says what already has it.
    pub(crate) fn claim(self: &Arc<Self>, id: &str, role: Role) -> Result<Claim> {
        if let Some(what) = self.busy_with(id) {
            let fallback = if crate::runner::is_phone(id) { "That phone" } else { "That profile" };
            let message = format!("{} is busy with {what}.", self.get(id).map(|p| p.fields.name).unwrap_or_else(|_| fallback.into()));
            return Err(Busy { what, message }.into());
        }
        let mut claims = self.claims.lock().unwrap();
        if claims.contains_key(id) {
            return Err(Busy { what: "another automation", message: "That profile is busy with another automation.".into() }.into());
        }
        claims.insert(id.to_string(), role);
        Ok(Claim { core: self.clone(), id: id.to_string(), role })
    }

    /// Adds network bytes/blocked media counts reported by a profile's runner.
    pub(crate) fn add_traffic(&self, profile_id: &str, bytes: u64, blocked: u64) {
        if bytes == 0 && blocked == 0 {
            return;
        }
        let now = chrono::Utc::now().to_rfc3339();
        let ok = self.with_db(|c| {
            c.execute(
                "INSERT INTO profile_traffic (profile_id, bytes, blocked, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(profile_id) DO UPDATE SET
                   bytes = profile_traffic.bytes + excluded.bytes,
                   blocked = profile_traffic.blocked + excluded.blocked,
                   updated_at = excluded.updated_at",
                rusqlite::params![profile_id, bytes as i64, blocked as i64, now],
            )?;
            Ok(())
        });
        if ok.is_ok() {
            (self.notify)("traffic-changed", json!(profile_id));
        }
    }

    pub fn profile_traffic_map(&self) -> Result<Value> {
        let mut out = serde_json::Map::new();
        self.with_db(|c| {
            let mut st = c.prepare("SELECT profile_id, bytes, blocked, updated_at FROM profile_traffic")?;
            let rows = st.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?;
            for row in rows.flatten() {
                out.insert(
                    row.0,
                    json!({ "bytes": row.1.max(0), "blocked": row.2.max(0), "updated_at": row.3 }),
                );
            }
            Ok(())
        })?;
        Ok(Value::Object(out))
    }

    pub fn reset_profile_traffic(&self, profile_id: &str) -> Result<()> {
        self.with_db(|c| {
            c.execute("DELETE FROM profile_traffic WHERE profile_id = ?1", [profile_id])?;
            Ok(())
        })?;
        (self.notify)("traffic-changed", json!(profile_id));
        Ok(())
    }

    pub(crate) fn with_db<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        // A panic in one request must not take every later one down with it: the connection itself is still sound
        // (an unfinished transaction was rolled back when it unwound).
        f(&self.db.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
    }

    /// Waits out a browser that is starting or stopping, then says whether it is open. Something that drives a
    /// profile decides by this whether to launch it, so it never meets a browser halfway up or down.
    pub(crate) async fn open_now(&self, id: &str) -> bool {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(20 * 60);
        loop {
            let starting = self.launching.lock().unwrap().contains(id);
            match self.sup.status(id).status {
                runner::Status::Running => return true,
                runner::Status::Starting | runner::Status::Stopping => {}
                _ if !starting => return false,
                _ => {}
            }
            if tokio::time::Instant::now() >= deadline {
                return self.sup.status(id).status == runner::Status::Running;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    }

    // ----- profiles -------------------------------------------------------

    pub fn list(&self) -> Result<Vec<Profile>> {
        self.with_db(profiles::list)
    }

    pub fn get(&self, id: &str) -> Result<Profile> {
        self.with_db(|c| profiles::get(c, id))
    }

    pub fn create(&self, fields: ProfileFields) -> Result<Profile> {
        self.with_db(|c| profiles::create(c, &self.paths, fields))
    }

    pub fn update(&self, id: &str, fields: ProfileFields) -> Result<Profile> {
        self.with_db(|c| profiles::update(c, id, fields))
    }

    pub fn clone_profile(&self, id: &str) -> Result<Profile> {
        self.with_db(|c| profiles::clone(c, &self.paths, id))
    }

    pub fn bulk_create(&self, spec: BulkSpec) -> Result<Vec<Profile>> {
        self.with_db(|c| profiles::bulk_create(c, &self.paths, spec))
    }

    /// Deletes profiles. Their browser data goes to the macOS Trash, not permanent deletion.
    pub async fn delete(&self, ids: &[String]) -> Result<()> {
        self.sup.stop_many(ids).await;
        // Each profile on its own: one that can't be deleted doesn't leave the ones after it behind, and whatever
        // was deleted is told to the lists either way.
        let mut failed: Vec<String> = Vec::new();
        for id in ids {
            if let Err(e) = self.delete_one(id).await {
                failed.push(format!("{e:#}"));
            }
        }
        (self.notify)("schedules-changed", Value::Null);
        (self.notify)("plans-changed", Value::Null); // it leaves the stages it was in
        match failed.len() {
            0 => Ok(()),
            n if n == ids.len() => bail!("{}", failed[0]),
            n => bail!("{n} of {} profiles couldn't be deleted: {}", ids.len(), failed[0]),
        }
    }

    async fn delete_one(&self, id: &str) -> Result<()> {
        let p = self.get(id)?;
        // Not while a browser is starting on its folder, or a backup or a hidden browser (cookies, Google check) is
        // reading it: the folder would go to the Trash under it, and a backup would quietly lack its files.
        let _idle = self.hold_for_launch(id, "is starting, or its files are being read (a backup, cookies, a Google check). Delete it once that is done.")
            .await.map_err(|e| anyhow!("{} {e}", p.fields.name))?;
        if self.sup.is_active(id) {
            // Opened again while the profiles before it were deleted, or its browser couldn't be closed.
            bail!("{} is open. Close it, then delete it.", p.fields.name);
        }
        let dirs = self.dirs(&p)?;
        let trash: Vec<&Path> = [Some(dirs.0.as_path()), dirs.1.as_deref(), Some(dirs.2.as_path())]
            .into_iter()
            .flatten()
            .filter(|p| p.exists())
            .collect();
        if !trash.is_empty() {
            trash::delete_all(trash)?;
        }
        self.with_db(|c| profiles::delete(c, id))?;
        self.with_db(|c| warmup::delete(c, id))?;
        self.with_db(|c| automation::forget_profile(c, id))?;
        self.with_db(|c| crate::logins::delete_profile(c, id))?;
        self.with_db(|c| crate::passkeys::delete_profile(c, id))?;
        self.with_db(|c| crate::accounts::delete_profile(c, id))?;
        (self.notify)("accounts-changed", json!({ "profile": id }));
        self.warmup_changed(id);
        Ok(())
    }

    pub fn groups(&self) -> Result<Vec<Group>> {
        self.with_db(profiles::list_groups)
    }

    pub fn save_group(&self, id: Option<String>, name: &str, color: &str) -> Result<Group> {
        self.with_db(|c| profiles::save_group(c, id, name, color))
    }

    pub fn delete_group(&self, id: &str) -> Result<()> {
        self.with_db(|c| profiles::delete_group(c, id))
    }

    pub fn set_group(&self, ids: &[String], group_id: Option<String>) -> Result<()> {
        self.with_db(|c| profiles::set_group(c, ids, group_id))
    }

    /// New proxies for several profiles at once. A browser that is open keeps the one it started with until its next launch.
    pub fn set_proxies(&self, proxies: &[(String, String)]) -> Result<()> {
        self.with_db(|c| profiles::set_proxies(c, proxies))
    }

    /// New fingerprint seeds. A browser that is open keeps the one it started with until its next launch.
    pub fn reseed(&self, ids: &[String]) -> Result<()> {
        self.with_db(|c| profiles::reseed(c, ids))
    }

    // ----- settings -------------------------------------------------------

    pub fn settings(&self) -> Result<Settings> {
        let key = self.logins_key(false)?;
        self.with_db(|c| profiles::load_settings_with_key(c, key.as_ref()))
    }

    pub async fn save_settings(self: &Arc<Self>, mut s: Settings) -> Result<Settings> {
        s.license_keys = profiles::normalize_keys(&s.license_keys)?;
        s.clearcote_keys = profiles::normalize_keys(&s.clearcote_keys)?;
        let before = self.settings()?;
        // Backwards compatibility: if a caller sent only `mobilerun_key` without updating `mobilerun_keys`.
        if s.mobilerun_keys.is_empty() && !s.mobilerun_key.trim().is_empty() {
            s.mobilerun_keys = vec![s.mobilerun_key.clone()];
        } else if s.mobilerun_keys == before.mobilerun_keys && s.mobilerun_key != before.mobilerun_key {
            let trimmed = s.mobilerun_key.trim().to_string();
            s.mobilerun_keys = if trimmed.is_empty() { Vec::new() } else { vec![trimmed] };
        }
        s.mobilerun_keys = profiles::normalize_keys(&s.mobilerun_keys)?;
        for k in &s.mobilerun_keys {
            crate::phones::check_key(k)?;
        }
        s.mobilerun_key = s.mobilerun_keys.first().cloned().unwrap_or_default();
        s.clearcote_api_key = crate::cloud::check_key(&s.clearcote_api_key)?;
        crate::cloud::check_brightdata(&mut s.brightdata_username, &mut s.brightdata_password, &mut s.brightdata_host)?;
        crate::rustproxy::check_worker_url(&mut s.rustproxy_worker_url)?;
        s.rustproxy_api_key = s.rustproxy_api_key.trim().to_string();
        profiles::check_ai(&mut s)?;
        crate::captcha::check(&mut s)?;
        s.telegram_token = crate::telegram::check_token(&s.telegram_token)?;
        if s.telegram_enabled && s.telegram_token.is_empty() {
            bail!("Paste your bot's token from @BotFather to turn on Telegram.");
        }
        if !s.captcha_provider.is_empty() && (before.captcha_provider != s.captcha_provider || before.captcha_key != s.captcha_key) {
            crate::captcha::balance(&s.captcha_provider, &s.captcha_key).await?;   // a new key is checked once: the call is free
        }
        let key = self.logins_key(profiles::has_secret_settings(&s))?;
        self.with_db(|c| profiles::save_settings_with_key(c, &s, key.as_ref()))?;
        if s.mobilerun_keys != before.mobilerun_keys {
            *self.mobilerun_owners.lock().unwrap() = Default::default();
        }
        if let Err(e) = self.restart_api().await {
            // The port is taken: nothing was saved, and the API goes on as it was, rather than stored settings
            // that say it is on while nothing listens.
            let old_key = self.logins_key(profiles::has_secret_settings(&before)).ok().flatten();
            let _ = self.with_db(|c| profiles::save_settings_with_key(c, &before, old_key.as_ref()));
            let _ = self.restart_api().await;
            return Err(e);
        }
        if !before.api_enabled && s.api_enabled {
            self.mcp_tunnel.spawn_ensure_deps(self.paths.tools());
        }
        if (before.telegram_enabled, &before.telegram_token) != (s.telegram_enabled, &s.telegram_token) {
            self.restart_telegram().await;
        }
        let watch = crate::captcha::watch(&s);
        if crate::captcha::watch(&before) != watch {
            // Open profiles take the switch (and the service) at once. Each runner keeps it to a browser the person
            // opened: one opened for a warm-up or a flow ignores it.
            for id in self.sup.running_ids().into_iter().filter(|id| !crate::runner::is_remote(id)) {
                let core = self.clone();
                let msg = json!({ "cmd": "captcha_watch", "watch": watch.clone() });
                tokio::spawn(async move {
                    let _ = core.sup.command_within(&id, msg, std::time::Duration::from_secs(10)).await;
                });
            }
        }
        if before.clearcote_api_key != s.clearcote_api_key {
            // Another key may be another account: Masq lets go of the Clearcote browsers it held with the old one,
            // as when it closes, rather than keeping them awake where no list shows them.
            self.cloud_quit_provider(crate::cloud::Provider::Clearcote).await;
        }
        if (before.brightdata_username != s.brightdata_username)
            || (before.brightdata_password != s.brightdata_password)
            || (before.brightdata_host != s.brightdata_host)
        {
            self.cloud_quit_provider(crate::cloud::Provider::BrightData).await;
        }
        Ok(s)
    }

    /// (Re)binds the API so a busy port is reported to the caller.
    pub async fn restart_api(self: &Arc<Self>) -> Result<()> {
        let s = self.settings()?;
        let old = self.api.lock().unwrap().take();
        if let Some(h) = old {
            h.abort();
            let _ = h.await; // wait until the old listener is dropped
        }
        *self.api_error.lock().unwrap() = None;
        if s.api_enabled {
            let listener = std::net::TcpListener::bind(("127.0.0.1", s.api_port))
                .and_then(|l| l.set_nonblocking(true).map(|_| l))
                .with_context(|| format!("Automation API could not use port {}", s.api_port));
            let listener = match listener {
                Ok(l) => l,
                Err(e) => {
                    // Kept for `info`: at start nobody is there to be told, and Settings would show the API as on.
                    *self.api_error.lock().unwrap() = Some(format!("{e:#}"));
                    return Err(e);
                }
            };
            let task = tokio::spawn(crate::api::serve(self.clone(), listener, s.api_token));
            *self.api.lock().unwrap() = Some(task);
        }
        Ok(())
    }

    /// Masq is closing. Nothing is started from here on, and every run stops where it is: a browser opened or a phone
    /// started after this would be left behind, running, when the core ends.
    pub fn begin_quit(&self) {
        self.quitting.store(true, std::sync::atomic::Ordering::SeqCst);
        self.mcp_tunnel.stop_sync();
        self.claude_streams.stop_all();
        // A restore still unpacking stops and undoes itself; one that is putting things in place finishes (seconds).
        self.restore.stop();
        let going: Vec<String> = self.active.lock().unwrap().keys().cloned().collect();
        self.stopping.lock().unwrap().extend(going);
    }

    pub fn ensure_mcp_deps_if_enabled(&self) {
        if self.quitting() {
            return;
        }
        if self.settings().is_ok_and(|s| s.api_enabled) {
            self.mcp_tunnel.spawn_ensure_deps(self.paths.tools());
        }
    }

    pub fn mcp_tunnel_status(&self) -> crate::mcp_tunnel::McpTunnelStatus {
        self.mcp_tunnel.status(&self.paths.tools())
    }

    pub async fn mcp_tunnel_install_deps(&self) -> Result<crate::mcp_tunnel::McpTunnelStatus> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        self.mcp_tunnel.ensure_deps(&self.paths.tools()).await
    }

    pub async fn mcp_tunnel_start(&self, mode: Option<&str>) -> Result<crate::mcp_tunnel::McpTunnelStatus> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let s = self.settings()?;
        self.mcp_tunnel.start(&s, &self.paths.tools(), mode).await
    }

    pub fn mcp_tunnel_stop(&self) -> crate::mcp_tunnel::McpTunnelStatus {
        self.mcp_tunnel.stop_sync();
        self.mcp_tunnel.status(&self.paths.tools())
    }

    pub fn mcp_tunnel_login(&self) -> Result<crate::mcp_tunnel::McpTunnelStatus> {
        self.mcp_tunnel.start_login(&self.paths.tools())
    }

    pub async fn mcp_update_check(&self) -> Result<crate::mcp_tunnel::McpUpdateInfo> {
        self.mcp_tunnel.check_mcp_update(&self.paths.tools()).await
    }

    pub async fn mcp_update_install(&self) -> Result<crate::mcp_tunnel::McpTunnelStatus> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let s = self.settings()?;
        self.mcp_tunnel.install_mcp_update(&s, &self.paths.tools()).await
    }

    pub async fn mcp_update_reset(&self) -> Result<crate::mcp_tunnel::McpTunnelStatus> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let s = self.settings()?;
        self.mcp_tunnel.reset_mcp_update(&s, &self.paths.tools()).await
    }

    pub fn mcp_regenerate_token(&self) -> Result<String> {
        let mut s = self.settings()?;
        s.mcp_token = profiles::new_token();
        let key = self.logins_key(profiles::has_secret_settings(&s))?;
        self.with_db(|c| profiles::save_settings_with_key(c, &s, key.as_ref()))?;
        Ok(s.mcp_token)
    }

    pub(crate) fn quitting(&self) -> bool {
        self.quitting.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Resolves once no restore and no backup is going on: at quit, a restore that was stopped has undone itself by
    /// then, and a backup that was stopped has taken its unfinished file away.
    pub async fn restore_ended(&self) {
        while self.restore.running() || self.restore.backing_up() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    /// Resolves once no run is in progress: at quit, a run winds down after its browsers close (it stops a phone it
    /// started, and writes itself to the history).
    pub async fn runs_ended(&self) {
        while !self.active.lock().unwrap().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    // ----- lifecycle ------------------------------------------------------

    pub(crate) fn dirs(&self, p: &Profile) -> Result<(PathBuf, Option<PathBuf>, PathBuf)> {
        let udd = PathBuf::from(&p.user_data_dir);
        if !self.paths.owns_profile_dir(&udd) {
            bail!("Profile data directory is outside the app's profiles folder");
        }
        let cache = self.paths.cache_dir_for(&udd);
        Ok((udd, cache, self.paths.state_dir(&p.id)))
    }

    pub async fn start(&self, id: &str) -> Result<StatusInfo> {
        self.launch(id, Purpose::User).await
    }

    pub(crate) async fn launch(&self, id: &str, warmup: Purpose) -> Result<StatusInfo> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let p = self.get(id)?;
        self.dirs(&p)?;
        let s = self.settings()?;
        // Already open: nothing to start. (Asked of the supervisor in one look, so a browser that closes right now
        // is started below with its key, never through a second path without one.)
        if let Some(info) = self.sup.open_or_busy(id)? {
            return Ok(info);
        }
        let taken = if self.restore.backing_up() {
            "A backup is reading this profile's files. Open it once the backup is done."
        } else {
            "This profile is already starting, or its files are being read (cookies, a Google check). Try again in a moment."
        };
        let _done = self.hold_for_launch(id, taken).await?;
        self.launch_held(&p, &s, warmup).await
    }

    /// Launches a profile whose place in `launching` the caller holds already. Never answers with a browser that is
    /// open: one opened before the hold was taken is refused (a warm-up must not drive the person's own window).
    async fn launch_held(&self, p: &Profile, s: &Settings, warmup: Purpose) -> Result<StatusInfo> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let id = p.id.as_str();
        self.dirs(p)?; // its folder must be inside Masq's profiles folder, whichever way it is launched
        if self.sup.open_or_busy(id)?.is_some() {
            bail!("This profile was opened meanwhile.");
        }
        let info = if p.fields.engine == profiles::ENGINE_CLEARCOTE {
            self.launch_clearcote(p, s, warmup).await?
        } else {
            // One key per running CloakBrowser; refused when every key is taken. AliasMode engines need none.
            let lease = if p.fields.needs_license() { self.keys.lease(&s.license_keys, id)? } else { None };
            // CDP is only exposed while the Automation API is on.
            let passkeys = self.passkeys_for_runner(id);
            self.sup.start(p, s, lease, self.paths.state_dir(id), s.api_enabled, warmup, passkeys).await?
        };
        self.with_db(|c| profiles::mark_launched(c, id))?;
        Ok(info)
    }

    /// Notes that a flow or a warm-up (`name`) started in this profile, for the list's "Last run".
    pub(crate) fn mark_run(&self, id: &str, name: &str) {
        if self.with_db(|c| profiles::mark_run(c, id, name)).is_ok() {
            (self.notify)("profiles-changed", json!(id));
        }
    }

    /// Takes a free Clearcote key and launches with it. When Clearcote says that key has no seat
    /// free (in use on another computer) or rejects it, the launch moves on to the next key.
    async fn launch_clearcote(&self, p: &Profile, s: &Settings, warmup: Purpose) -> Result<StatusInfo> {
        if s.clearcote_keys.is_empty() {
            bail!("Add a Clearcote license key in Settings to launch Clearcote profiles.");
        }
        let mut tried: Vec<String> = Vec::new();
        let mut last: Option<anyhow::Error> = None;
        loop {
            let left: Vec<String> = s.clearcote_keys.iter().filter(|k| !tried.contains(k)).cloned().collect();
            let lease = match self.cc_keys.lease(&left, &p.id) {
                Ok(Some(l)) => l,
                Ok(None) => return Err(last.unwrap_or_else(|| anyhow!("No Clearcote key could start this profile"))),
                Err(e) => return Err(last.unwrap_or(e)),
            };
            let key = lease.key().to_string();
            let passkeys = self.passkeys_for_runner(&p.id);
            match self.sup.start(p, s, Some(lease), self.paths.state_dir(&p.id), s.api_enabled, warmup, passkeys).await {
                Ok(info) => return Ok(info),
                Err(e) => {
                    let code = e.downcast_ref::<runner::LaunchFailure>().and_then(|f| f.code.clone());
                    match code.as_deref() {
                        Some("key_invalid") => self.cc_keys.set_validity(&[(key.clone(), false)]),
                        Some("key_busy") => {}
                        _ => return Err(e),
                    }
                    tried.push(key);
                    last = Some(e);
                }
            }
        }
    }

    /// Takes the profile's place in `launching` until the guard is dropped: one browser on a data folder at a time,
    /// whether the person's, a flow's or the short hidden one that reads a stopped profile's cookies.
    pub(crate) fn begin_launch<'a>(&'a self, id: &'a str, taken: &str) -> Result<Launching<'a>> {
        if !self.launching.lock().unwrap().insert(id.to_string()) {
            bail!("{taken}");
        }
        Ok(Launching(&self.launching, id))
    }

    pub async fn start_many(self: &Arc<Self>, ids: Vec<String>) -> Vec<(String, String)> {
        let handles: Vec<_> = ids
            .into_iter()
            .map(|id| {
                let core = self.clone();
                tokio::spawn(async move {
                    let r = core.start(&id).await;
                    (id, r.err().map(|e| e.to_string()))
                })
            })
            .collect();
        let mut errors = Vec::new();
        for h in handles {
            if let Ok((id, Some(e))) = h.await {
                errors.push((id, e));
            }
        }
        errors
    }

    pub async fn autolaunch(self: &Arc<Self>) {
        let auto: Vec<Profile> = self.list().unwrap_or_default().into_iter().filter(|p| p.fields.auto_launch).collect();
        // How many browsers a Clearcote key admits is learnt from Clearcote (`info`), which the app asks for a moment
        // after this: until then every key counts for one seat, and only one of several Clearcote profiles would open.
        if auto.iter().filter(|p| p.fields.engine == profiles::ENGINE_CLEARCOTE).count() > 1 {
            let _ = self.info().await;
        }
        // Nobody asked, so nobody is answered: one that couldn't open (no license key free, say) goes to the log.
        for (id, e) in self.start_many(auto.into_iter().map(|p| p.id).collect()).await {
            eprintln!("Couldn't open profile {id} at start: {e}");
        }
    }

    // ----- data -----------------------------------------------------------

    pub async fn clear_data(&self, id: &str, cats: &[Category]) -> Result<usize> {
        // Starting, or its cookies are being read by the hidden browser: its files are in use. Taken before it is
        // asked whether it is open: a launch holds the same place until its browser is up.
        let _idle = self.hold_for_launch(id, "This profile is starting. Clear its data once it is stopped.").await?;
        if self.sup.is_active(id) {
            bail!("Stop the profile before clearing its data");
        }
        let p = self.get(id)?;
        let (udd, cache, state) = self.dirs(&p)?;
        let dirs = ProfileDirs { udd: &udd, cache: cache.as_deref(), state: &state, firefox: p.fields.engine == profiles::ENGINE_FIREFOX };
        Ok(clear::clear(&dirs, cats)?.len())
    }

    pub async fn cookies(&self, id: &str, cmd: &str, extra: Value) -> Result<Value> {
        let mut msg = json!({ "cmd": cmd });
        for (k, v) in extra.as_object().into_iter().flatten() {
            msg[k] = v.clone();
        }
        if self.sup.is_active(id) {
            return self.sup.command(id, msg).await;
        }
        if self.quitting() {
            bail!("Masq is closing."); // a hidden browser started now would be left running when the core ends
        }
        let p = self.get(id)?;
        self.dirs(&p)?;
        let s = self.settings()?;
        // The hidden browser below opens the profile's own folder: nothing else may start on it meanwhile.
        let _done = self.hold_for_launch(id, "This profile is starting. Try again once it is open.").await?;
        if self.sup.is_active(id) {
            bail!("This profile has just opened. Try again."); // between the look above and the hold
        }
        // A stopped profile's cookies are read by a short headless browser; CloakBrowser and Clearcote need a key.
        let clearcote = p.fields.engine == profiles::ENGINE_CLEARCOTE;
        if clearcote && s.clearcote_keys.is_empty() {
            bail!("Add a Clearcote license key in Settings to open this profile's cookies.");
        }
        let lease = if clearcote {
            self.cc_keys.lease(&s.clearcote_keys, id)?
        } else if p.fields.needs_license() {
            self.keys.lease(&s.license_keys, id)?
        } else {
            None
        };
        msg["profile"] = serde_json::to_value(&p)?;
        msg["state_dir"] = json!(self.paths.state_dir(id));
        msg["engines_dir"] = json!(self.paths.engines());
        msg["settings"] = runner::settings_payload(&s, lease.as_ref().map(|l| l.key()), clearcote);
        runner::oneshot(&s, &self.paths.engines(), cmd, msg, &self.paths.state_dir(id)).await
    }

    pub async fn test_proxy(&self, proxy: &str) -> Result<Value> {
        let s = self.settings()?;
        runner::oneshot(&s, &self.paths.engines(), "test_proxy", json!({ "proxy": proxy }), &self.paths.root).await
    }

    /// Browser and license status. With keys configured, `licenses` has one entry per key
    /// (in Settings order) with its plan, validity, and the profile currently using it.
    pub async fn info(&self) -> Result<Value> {
        let s = self.settings()?;
        let mut info = runner::oneshot(&s, &self.paths.engines(), "info", json!({ "settings": runner::settings_payload(&s, None, false) }), &self.paths.root).await?;
        // Clearcote keys: plan, seats in use (on any computer) and seat limit, plus who here holds them.
        if let Some(list) = info["clearcote_licenses"].as_array_mut() {
            let (mut validity, mut caps) = (Vec::new(), Vec::new());
            for (entry, key) in list.iter_mut().zip(&s.clearcote_keys) {
                if let Some(v) = entry["valid"].as_bool() {
                    validity.push((key.clone(), v)); // a key that couldn't be checked stays usable
                }
                if let Some(n) = entry["limit"].as_u64() {
                    caps.push((key.clone(), n as usize));
                } else if entry["valid"].as_bool() == Some(true) && entry["limit"].is_null() {
                    caps.push((key.clone(), 1000)); // no seat limit
                }
                entry["key"] = json!(mask(key));
                entry["in_use_by"] = json!(self.cc_keys.holders(key));
            }
            self.cc_keys.set_validity(&validity);
            self.cc_keys.set_capacity(&caps);
        }
        if let Some(list) = info["licenses"].as_array_mut() {
            let mut validity = Vec::new();
            for (entry, key) in list.iter_mut().zip(&s.license_keys) {
                if let Some(v) = entry["valid"].as_bool() {
                    validity.push((key.clone(), v)); // a key that couldn't be checked stays usable
                }
                entry["key"] = json!(mask(key));
                entry["in_use_by"] = json!(self.keys.holder(key));
            }
            self.keys.set_validity(&validity);
        }
        if let Some(e) = self.api_error.lock().unwrap().clone() {
            info["api_error"] = json!(e);
        }
        if let Some(told) = self.restore.undone.lock().unwrap().clone() {
            info["restore_undone"] = json!(told);
        }
        Ok(info)
    }

    /// Updates CloakBrowser and both AliasMode engines, without asking. Run at every app start.
    /// A new build is only switched to after it opens cleanly; profiles that are open keep running.
    pub async fn update_browsers(&self) -> Value {
        let result = async {
            let s = self.settings()?;
            let payload = json!({ "settings": runner::settings_payload(&s, None, false), "engines_dir": self.paths.engines() });
            runner::oneshot_within(&s, &self.paths.engines(), "update_browsers", payload, &self.paths.root, runner::INSTALL_TIMEOUT).await
        }
        .await
        .unwrap_or_else(|e| json!({ "error": e.to_string() }));
        *self.updates.lock().unwrap() = Some(result.clone());
        result
    }

    pub fn browser_updates(&self) -> Option<Value> {
        self.updates.lock().unwrap().clone()
    }

    /// Which AliasMode engines are installed on this Mac.
    pub async fn engines(&self) -> Result<Value> {
        let s = self.settings()?;
        runner::oneshot(&s, &self.paths.engines(), "engines", json!({ "engines_dir": self.paths.engines() }), &self.paths.root).await
    }

    /// Downloads each browser this Mac can have but doesn't yet: on a new Mac's first start, the AliasMode engines;
    /// once a license key is in Settings, CloakBrowser or Clearcote. Tells the app how far it got with
    /// `setup-progress` events (`done` of `total` bytes, `estimated` when a server gave no size, `labels`).
    /// Returns at once when there is nothing to fetch.
    pub async fn setup(&self) -> Result<Value> {
        let s = self.settings()?;
        let notify = self.notify.clone();
        let payload = json!({ "settings": runner::settings_payload(&s, None, false), "engines_dir": self.paths.engines(),
                              "skip": self.skipped_browsers()? });
        runner::oneshot_events(&s, &self.paths.engines(), "setup", payload, &self.paths.root, runner::SETUP_TIMEOUT, move |ev| {
            notify("setup-progress", json!({ "done": ev["done"], "total": ev["total"], "estimated": ev["estimated"], "labels": ev["labels"] }))
        })
        .await
    }

    /// Downloads and verifies an AliasMode engine ahead of its first launch.
    pub async fn engine_install(&self, engine: &str) -> Result<()> {
        if ![profiles::ENGINE_CHROMIUM, profiles::ENGINE_FIREFOX].contains(&engine) {
            bail!("Unknown browser engine");
        }
        let s = self.settings()?;
        let payload = json!({ "engines_dir": self.paths.engines(), "engine": engine });
        runner::oneshot_within(&s, &self.paths.engines(), "engine_install", payload, &self.paths.root, runner::INSTALL_TIMEOUT).await?;
        // Downloaded by hand: the start downloads it again if it goes missing, as before Clean up took it away.
        self.with_db(|c| crate::cleanup::set_removed(c, engine, false))?;
        Ok(())
    }

    /// The Chrome Web Store extensions in Masq's library, by name. A profile loads one by naming its `path`.
    pub fn extensions(&self) -> Result<Vec<Extension>> {
        let dir = self.paths.extensions();
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(e).context("Couldn't read the extensions folder"),
        };
        let mut out: Vec<Extension> = entries
            .flatten()
            .filter_map(|e| {
                let stem = e.file_name().to_str()?.strip_suffix(".json")?.to_owned();
                Extension::read(&dir, &stem, &std::fs::read_to_string(e.path()).ok()?)
            })
            .collect();
        let newer = self.ext_newer.lock().unwrap();
        for e in &mut out {
            e.newer = newer.get(&e.id).filter(|v| **v != e.version).cloned();
        }
        out.sort_by_key(|x| (x.name.to_lowercase(), x.id.clone()));
        Ok(out)
    }

    /// Adds the extension a store link names to the library (downloading it only if it isn't there yet).
    pub async fn extension_add(&self, link: &str) -> Result<Extension> {
        let s = self.settings()?;
        let dir = self.paths.extensions();
        let payload = json!({ "dir": dir, "link": link });
        let v = runner::oneshot_within(&s, &self.paths.engines(), "extension_install", payload, &self.paths.root, runner::INSTALL_TIMEOUT).await?;
        let id = v["id"].as_str().unwrap_or_default();
        Extension::read(&dir, id, &v.to_string()).ok_or_else(|| anyhow!("The extension couldn't be added to the library"))
    }

    /// Downloads the store's current build of a library extension into its folder, if it is newer.
    pub async fn extension_update(&self, id: &str) -> Result<Extension> {
        let ext = self.library_entry(id)?;
        self.extension_idle(&ext)?;
        let s = self.settings()?;
        let dir = self.paths.extensions();
        let payload = json!({ "dir": dir, "link": ext.id, "update": true });
        let v = runner::oneshot_within(&s, &self.paths.engines(), "extension_install", payload, &self.paths.root, runner::INSTALL_TIMEOUT).await?;
        let now = Extension::read(&dir, &ext.id, &v.to_string()).ok_or_else(|| anyhow!("The extension couldn't be updated"))?;
        self.ext_newer.lock().unwrap().remove(&ext.id); // it has the store's current build now
        Ok(now)
    }

    /// Asks the Chrome Web Store which library extensions have a newer build (one small request, no download) and
    /// lists the library with what it found. Nothing is updated: an update can ask for new permissions, which the
    /// person should see first, and an extension in use can't be replaced. Run at start and every few hours.
    pub async fn extension_check(&self) -> Result<Vec<Extension>> {
        let have = self.extensions()?;
        if have.is_empty() {
            return Ok(have); // nothing to ask about: no request at all
        }
        let s = self.settings()?;
        let payload = json!({ "have": have.iter().map(|e| json!({ "id": e.id, "version": e.version })).collect::<Vec<_>>() });
        let v = runner::oneshot(&s, &self.paths.engines(), "extension_check", payload, &self.paths.root).await?;
        let found: HashMap<String, String> = serde_json::from_value(v).context("The update check gave an answer Masq can't read")?;
        let changed = {
            let mut newer = self.ext_newer.lock().unwrap();
            let changed = *newer != found;
            *newer = found;
            changed
        };
        if changed {
            (self.notify)("extensions-changed", Value::Null);
        }
        self.extensions()
    }

    /// Deletes an extension from the library and from every profile that loads it.
    pub fn extension_remove(&self, id: &str) -> Result<()> {
        let ext = self.library_entry(id)?;
        self.extension_idle(&ext)?;
        let dir = self.paths.extensions();
        // The entry goes first: without it the folder is no longer in the library, whatever happens next.
        std::fs::remove_file(dir.join(format!("{}.json", ext.id))).context("Couldn't remove the extension")?;
        self.with_db(|c| crate::templates::drop_extension(c, &ext.path))?;
        if !self.with_db(|c| profiles::drop_extension(c, &ext.path))?.is_empty() {
            (self.notify)("profiles-changed", Value::Null);
        }
        // A folder left behind (a file another program holds open on Windows) is an unfinished download to the
        // library: adding the extension again replaces it.
        let _ = std::fs::remove_dir_all(&ext.path);
        Ok(())
    }

    fn library_entry(&self, id: &str) -> Result<Extension> {
        self.extensions()?.into_iter().find(|e| e.id == id).ok_or_else(|| anyhow!("That extension isn't in the library any more"))
    }

    /// Refuses while a browser that loads the extension is open or opening: its files are in use.
    fn extension_idle(&self, ext: &Extension) -> Result<()> {
        let busy: Vec<String> = self
            .list()?
            .into_iter()
            .filter(|p| p.fields.extension_paths.contains(&ext.path))
            .filter(|p| self.sup.is_active(&p.id) || self.launching.lock().unwrap().contains(&p.id))
            .map(|p| p.fields.name)
            .collect();
        match busy.as_slice() {
            [] => Ok(()),
            [one] => bail!("Close {one} first: its browser is using {}.", ext.name),
            many => bail!("Close these profiles first, their browsers are using {}: {}.", ext.name, many.join(", ")),
        }
    }

    pub fn preview(&self, id: &str) -> Option<String> {
        let bytes = std::fs::read(self.paths.state_dir(id).join("preview.jpg")).ok()?;
        Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
    }

    // ----- synchronizer ---------------------------------------------------

    /// Launches the profiles that aren't open, then mirrors `leader` into `followers`.
    /// Returns (id, error) for profiles that couldn't join.
    pub async fn sync_start(self: &Arc<Self>, leader: String, followers: Vec<String>) -> Result<Vec<(String, String)>> {
        let mut seen = HashSet::new();
        let followers: Vec<String> = followers.into_iter().filter(|f| *f != leader && seen.insert(f.clone())).collect();
        if followers.is_empty() {
            bail!("Choose at least one other profile to synchronize with");
        }
        if self.sup.sync_state().is_some() {
            bail!("A sync is already running. Stop it first");
        }
        // Every engine can lead or follow, AliasMode Firefox too (without CDP: the runner's sync.py has a Firefox side).
        let all: Vec<String> = std::iter::once(leader.clone()).chain(followers.iter().cloned()).collect();
        if let Some((id, what)) = all.iter().find_map(|id| self.busy_with(id).map(|w| (id, w))) {
            bail!("{} is busy with {what} right now", self.get(id).map(|p| p.fields.name).unwrap_or_default());
        }
        let mut closed = Vec::new();
        for id in &all {
            if !self.open_now(id).await {
                closed.push(id.clone());
            }
        }
        let mut errors = self.start_many(closed).await;
        if let Some((_, e)) = errors.iter().find(|(id, _)| *id == leader) {
            bail!("The main profile didn't open: {e}");
        }
        let joined: Vec<String> = followers.into_iter().filter(|f| !errors.iter().any(|(id, _)| id == f)).collect();
        if joined.is_empty() {
            bail!("None of the other profiles could open: {}", errors.iter().map(|(_, e)| e.as_str()).collect::<Vec<_>>().join("; "));
        }
        let state = self.sup.command(&leader, json!({ "cmd": "sync_capture", "on": true })).await?;
        self.sup.sync_set(Some(SyncState {
            leader: leader.clone(),
            followers: joined.iter().map(|id| SyncFollower { id: id.clone(), active: true }).collect(),
        }));
        errors.extend(self.sync_align_ids(&joined, &state).await);
        Ok(errors)
    }

    /// Makes followers match the main profile's tabs, addresses and window size, all at once.
    async fn sync_align_ids(self: &Arc<Self>, ids: &[String], state: &Value) -> Vec<(String, String)> {
        let handles: Vec<_> = ids
            .iter()
            .map(|id| {
                let (core, id, state) = (self.clone(), id.clone(), state.clone());
                tokio::spawn(async move {
                    let r = core.sup.command_within(&id, json!({ "cmd": "sync_align", "state": state }), std::time::Duration::from_secs(90)).await;
                    (id, r.err().map(|e| format!("couldn't match the main window: {e:#}")))
                })
            })
            .collect();
        let mut errors = Vec::new();
        for h in handles {
            if let Ok((id, Some(e))) = h.await {
                errors.push((id, e));
            }
        }
        errors
    }

    pub async fn sync_align(self: &Arc<Self>) -> Result<Vec<(String, String)>> {
        let s = self.sup.sync_state().ok_or_else(|| anyhow::anyhow!("Nothing is synchronized"))?;
        let state = self.sup.command(&s.leader, json!({ "cmd": "sync_capture", "on": true })).await?;
        let ids: Vec<String> = s.followers.iter().filter(|f| f.active).map(|f| f.id.clone()).collect();
        Ok(self.sync_align_ids(&ids, &state).await)
    }

    /// Pauses or resumes one follower; a resumed follower is brought back in line first.
    pub async fn sync_follower(self: &Arc<Self>, id: &str, active: bool) -> Result<()> {
        if active {
            let s = self.sup.sync_state().ok_or_else(|| anyhow::anyhow!("Nothing is synchronized"))?;
            if !s.followers.iter().any(|f| f.id == id) {
                bail!("That profile isn't in the sync");
            }
            let state = self.sup.command(&s.leader, json!({ "cmd": "sync_capture", "on": true })).await?;
            if let Some((_, e)) = self.sync_align_ids(&[id.to_string()], &state).await.into_iter().next() {
                bail!(e);
            }
        }
        self.sup.sync_toggle(id, active)
    }

    /// Ends the sync. Every profile stays open and can be used on its own.
    pub async fn sync_stop(&self) {
        let Some(s) = self.sup.sync_state() else { return };
        self.sup.sync_set(None);
        let _ = self.sup.command(&s.leader, json!({ "cmd": "sync_capture", "on": false })).await;
        for f in s.followers {
            let _ = self.sup.command(&f.id, json!({ "cmd": "sync_release" })).await;
        }
    }

    // ----- arrange windows ------------------------------------------------

    /// Lays out the open windows of `ids` (in that order, the sync's main window first) in `area` of the screen.
    /// A window a flow, a recording or a warm-up is using stays where it is: resizing it would move what it is about
    /// to press. Returns (id, error) for each window that wasn't moved.
    pub async fn arrange_windows(self: &Arc<Self>, ids: Vec<String>, kind: Layout, area: Rect) -> Result<Vec<(String, String)>> {
        if area.width < 200 || area.height < 200 {
            bail!("Masq couldn't tell how big the screen is, so the windows weren't moved");
        }
        let sync = self.sup.sync_state();
        let synced = |id: &str| sync.as_ref().is_some_and(|s| s.leader == id || s.followers.iter().any(|f| f.id == id));
        let mut seen = HashSet::new();
        let mut order: Vec<String> = ids.into_iter().filter(|id| seen.insert(id.clone())).collect();
        if let Some(lead) = sync.as_ref().and_then(|s| order.iter().position(|id| *id == s.leader)) {
            let id = order.remove(lead);
            order.insert(0, id);
        }
        let mut errors = Vec::new();
        let mut moving = Vec::new();
        for id in order {
            if self.sup.status(&id).status != Status::Running {
                continue; // closed meanwhile, or still opening
            }
            let Ok(p) = self.get(&id) else { continue };
            if p.fields.engine == profiles::ENGINE_FIREFOX {
                errors.push((id, "AliasMode Firefox windows can't be moved by Masq".to_string()));
            } else if let Some(what) = self.busy_with(&id).filter(|_| !synced(&id)) {
                errors.push((id, format!("busy with {what}, so its window was left where it is")));
            } else {
                moving.push(id);
            }
        }
        if moving.is_empty() && errors.is_empty() {
            bail!("No profile windows are open");
        }
        let places = windows::layout(kind, moving.len(), area);
        let handles: Vec<_> = moving
            .into_iter()
            .zip(places)
            .map(|(id, at)| {
                let core = self.clone();
                tokio::spawn(async move {
                    let r = core.sup.command_within(&id, json!({ "cmd": "window_place", "bounds": at }), std::time::Duration::from_secs(20)).await;
                    (id, r.err().map(|e| format!("couldn't move its window: {e:#}")))
                })
            })
            .collect();
        for h in handles {
            if let Ok((id, Some(e))) = h.await {
                errors.push((id, e));
            }
        }
        Ok(errors)
    }

    // ----- warm-up --------------------------------------------------------

    pub(crate) fn warmup_changed(&self, id: &str) {
        (self.on_warmup)(id);
    }

    pub fn warmups(&self) -> Result<Vec<Warmup>> {
        self.with_db(warmup::list)
    }

    /// Plans and starts a warm-up for each profile: a build of `days` days and, with `upkeep`, a few short sessions
    /// a week after it until it is stopped; `socials`: the social accounts to use too. Returns (id, error) for those
    /// that failed.
    pub async fn warmup_start(&self, ids: &[String], days: u32, upkeep: bool, targets: Vec<String>, socials: Vec<String>, pack: Option<String>) -> Vec<(String, String)> {
        let mut errors = Vec::new();
        if let Err(e) = warmup::socials_of(&socials) {
            return ids.iter().map(|id| (id.clone(), format!("{e:#}"))).collect();
        }
        // `pack`: the id of a persona pack, copied into each warm-up.
        let pack = match pack.filter(|p| !p.is_empty()).map(|id| self.persona(&id)).transpose() {
            Ok(p) => p,
            Err(e) => return ids.iter().map(|id| (id.clone(), format!("{e:#}"))).collect(),
        };
        for id in ids {
            let r: Result<()> = async {
                if self.with_db(|c| warmup::get(c, id))?.is_some_and(|w| w.is_open()) {
                    bail!("This profile is already warming up");
                }
                if self.warming.lock().unwrap().contains(id) {
                    bail!("The last warm-up session is still closing. Try again in a moment.");
                }
                let p = self.get(id)?;
                let s = self.settings()?;
                let plan = runner::oneshot(&s, &self.paths.engines(), "warmup_plan", json!({ "profile": p, "days": days }), &self.paths.state_dir(id)).await?;
                let mut w = Warmup::from_plan(id, days, upkeep, targets.clone(), &socials, &plan)?;
                w.note("plan", &format!("{} sessions over {days} days{}, {} time, lives in {} ({}){}", w.sessions.len(),
                    if upkeep { ", then upkeep" } else { "" }, w.timezone, w.country, w.locale,
                    pack.as_ref().map(|p| format!(", persona {}", p.name)).unwrap_or_default()));
                w.pack = pack.clone();
                self.with_db(|c| warmup::save(c, &w))?;
                Ok(())
            }
            .await;
            if let Err(e) = r {
                errors.push((id.clone(), format!("{e:#}")));
            }
            self.warmup_changed(id);
        }
        errors
    }

    fn update_warmup(&self, id: &str, f: impl FnOnce(&mut Warmup) -> Result<()>) -> Result<Warmup> {
        let w = self.with_db(|c| {
            let mut w = warmup::get(c, id)?.ok_or_else(|| anyhow::anyhow!("This profile has no warm-up"))?;
            f(&mut w)?;
            warmup::save(c, &w)?;
            Ok(w)
        })?;
        self.warmup_changed(id);
        Ok(w)
    }

    pub fn warmup_pause(&self, id: &str) -> Result<Warmup> {
        self.update_warmup(id, |w| {
            if w.state == warmup::State::Active {
                w.state = warmup::State::Paused;
                w.reason = Some("Paused by you".into());
            }
            Ok(())
        })
    }

    pub fn warmup_resume(&self, id: &str) -> Result<Warmup> {
        self.update_warmup(id, |w| {
            w.resume(chrono::Utc::now());
            Ok(())
        })
    }

    /// Reason written on a warm-up when a flow run pauses it temporarily, so only those warm-ups auto-resume.
    pub(crate) const PAUSED_FOR_RUN_REASON: &'static str = "Paused for a flow run (will resume afterwards)";

    /// Pauses an active warm-up so a flow run can use the profile right away, stopping its running session cleanly
    /// without marking that session failed. Returns `true` when this call paused an active warm-up that should resume later.
    pub(crate) async fn warmup_pause_for_run(&self, id: &str) -> Result<bool> {
        if crate::runner::is_remote(id) {
            return Ok(false);
        }
        let paused = self.with_db(|c| {
            let Some(mut w) = warmup::get(c, id)? else { return Ok(false) };
            if w.state != warmup::State::Active {
                return Ok(false);
            }
            w.state = warmup::State::Paused;
            w.reason = Some(Self::PAUSED_FOR_RUN_REASON.into());
            w.note("pause", "Paused temporarily for a flow run");
            warmup::save(c, &w)?;
            Ok(true)
        })?;
        if !paused {
            return Ok(false);
        }
        self.warmup_changed(id);
        let in_session = self.warming.lock().unwrap().contains(id);
        if in_session {
            self.paused_for_run.lock().unwrap().insert(id.to_string());
            let _ = self.sup.stop(id).await;
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
            while self.warming.lock().unwrap().contains(id) && tokio::time::Instant::now() < deadline {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            // Clear the flag if the session already exited before consuming it.
            self.paused_for_run.lock().unwrap().remove(id);
        }
        Ok(true)
    }

    /// Resumes a warm-up that was paused specifically for a flow run, leaving manually paused/stopped warm-ups untouched.
    pub(crate) fn warmup_resume_after_run(&self, id: &str) -> bool {
        let resumed = self.with_db(|c| {
            let Some(mut w) = warmup::get(c, id)? else { return Ok(false) };
            if w.state != warmup::State::Paused || w.reason.as_deref() != Some(Self::PAUSED_FOR_RUN_REASON) {
                return Ok(false);
            }
            w.resume(chrono::Utc::now());
            w.note("resume", "Resumed after the flow run finished");
            warmup::save(c, &w)?;
            Ok(true)
        }).unwrap_or(false);
        if resumed {
            self.warmup_changed(id);
        }
        resumed
    }

    /// Whether a new exit IP in the profile's country is taken on (on) or pauses the warm-up (off).
    pub fn warmup_set_follow_ip(&self, id: &str, on: bool) -> Result<Warmup> {
        self.update_warmup(id, |w| {
            if w.state == warmup::State::Stopped {
                bail!("This warm-up was stopped. Start a new one.");
            }
            w.follow_ip = on;
            Ok(())
        })
    }

    /// Turns upkeep on or off for a warm-up that is planned, running or finished.
    pub fn warmup_set_upkeep(&self, id: &str, on: bool) -> Result<Warmup> {
        self.update_warmup(id, |w| {
            if w.state == warmup::State::Stopped {
                bail!("This warm-up was stopped. Start a new one.");
            }
            w.set_upkeep(on);
            Ok(())
        })
    }

    /// Changes the social accounts a warm-up visits, from its next session (the person may sign in to one later). Saving
    /// it also lets a held Gmail (a check, or a disabled account) be tried again.
    pub fn warmup_set_socials(&self, id: &str, socials: Vec<String>) -> Result<Warmup> {
        let socials = warmup::socials_of(&socials)?;
        self.update_warmup(id, |w| {
            if w.state == warmup::State::Stopped {
                bail!("This warm-up was stopped. Start a new one.");
            }
            let names = |l: &[String]| if l.is_empty() { "none".to_string() } else { l.join(", ") };
            if w.socials != socials {
                w.note("plan", &format!("Social accounts: {}", names(&socials)));
            }
            w.socials = socials;
            // Saving the list again is how the person says they have dealt with what held Gmail.
            w.retry_held();
            Ok(())
        })
    }

    /// Uses a persona pack (by id), or none, in a warm-up's sessions from the next one on.
    pub fn warmup_set_pack(&self, id: &str, pack: Option<String>) -> Result<Warmup> {
        let pack = pack.filter(|p| !p.is_empty()).map(|p| self.persona(&p)).transpose()?;
        self.update_warmup(id, |w| {
            if w.state == warmup::State::Stopped {
                bail!("This warm-up was stopped. Start a new one.");
            }
            w.set_pack(pack);
            Ok(())
        })
    }

    // ----- persona packs ----------------------------------------------------

    pub fn personas(&self) -> Result<Vec<crate::personas::Persona>> {
        self.with_db(crate::personas::list)
    }

    fn persona(&self, id: &str) -> Result<crate::personas::Persona> {
        self.with_db(|c| crate::personas::get(c, id))?.ok_or_else(|| anyhow::anyhow!("That persona was deleted. Choose another one."))
    }

    /// Saves a persona pack, and says which of its sites don't exist (their names don't resolve), so the person can
    /// take them out. The pack is saved either way.
    pub async fn persona_save(&self, p: crate::personas::Persona) -> Result<Value> {
        let saved = self.with_db(|c| crate::personas::save(c, p))?;
        let unknown = crate::personas::unknown_sites(&saved.sites()).await;
        Ok(json!({ "persona": saved, "unknown_sites": unknown }))
    }

    pub fn persona_delete(&self, id: &str) -> Result<()> {
        self.with_db(|c| crate::personas::delete(c, id))
    }

    pub async fn warmup_stop(&self, id: &str) -> Result<Warmup> {
        let w = self.update_warmup(id, |w| {
            if w.is_open() {
                w.state = warmup::State::Stopped;
                w.reason = Some("Stopped by you".into());
            }
            Ok(())
        })?;
        if self.warming.lock().unwrap().contains(id) {
            self.sup.stop(id).await?; // cancels the running session
        }
        Ok(w)
    }

    /// Removes the warm-up record so the profile can be warmed up again from scratch.
    pub fn warmup_delete(&self, id: &str) -> Result<()> {
        if self.warming.lock().unwrap().contains(id) {
            bail!("A warm-up session is running; stop it first");
        }
        self.with_db(|c| warmup::delete(c, id))?;
        self.warmup_changed(id);
        Ok(())
    }

    /// Moves the next pending session to now (it starts on the next tick).
    pub fn warmup_run_now(&self, id: &str) -> Result<Warmup> {
        self.update_warmup(id, |w| {
            if w.state != warmup::State::Active {
                bail!("Resume the warm-up first");
            }
            let s = w.sessions.iter_mut().find(|s| s.state == SessionState::Pending)
                .ok_or_else(|| anyhow::anyhow!("No sessions left to run"))?;
            s.at = chrono::Utc::now();
            s.retry_at = None;
            Ok(())
        })
    }

    /// Called every few seconds: skips late sessions, finishes complete warm-ups, plans the next weeks of upkeep
    /// for those that have run out of sessions, and starts whatever is due.
    pub async fn warmup_tick(self: &Arc<Self>) {
        let now = chrono::Utc::now();
        if self.quitting() {
            return;
        }
        let Ok(all) = self.warmups() else { return };
        // Profiles warming up a Gmail account that are in a session now: at most GMAIL_AT_ONCE of them at a time.
        let mut gmail_now = {
            let warming = self.warming.lock().unwrap();
            all.iter().filter(|w| w.uses_gmail() && warming.contains(&w.profile_id)).count()
        };
        let mut upkeep = Vec::new();
        for id in all.into_iter().filter(|w| w.state == warmup::State::Active).map(|w| w.profile_id) {
            // Who is in a session is asked before its warm-up is read: a session that ends in between has already
            // written its result, and a copy read before that must not be saved over it.
            if self.warming.lock().unwrap().contains(&id) {
                continue;
            }
            let open = self.sup.is_active(&id) || self.launching.lock().unwrap().contains(&id);
            let busy = open || self.busy_with(&id).is_some();
            let gmail_full = gmail_now >= warmup::GMAIL_AT_ONCE;
            // Read and saved in one step, each warm-up on its own: the person may pause, stop or replace one at any
            // moment, and a copy read earlier in this pass would be saved over what they did.
            let step = self.with_db(|c| {
                let Some(mut w) = warmup::get(c, &id)?.filter(|w| w.state == warmup::State::Active) else { return Ok(None) };
                let mut changed = false;
                for s in w.sessions.iter_mut().filter(|s| s.state == SessionState::Running) {
                    // Nothing is running it (Masq quit mid-session): count it as interrupted.
                    s.state = SessionState::Failed;
                    s.note = Some(warmup::INTERRUPTED.into());
                    changed = true;
                }
                changed |= w.mark_missed(now);
                changed |= w.finish_if_complete();
                let mut start = None;
                if let Some(i) = w.due(now) {
                    if busy {
                        // The user has this profile open, or a flow or recording has it: don't drive it. Try again
                        // later, still counting lateness from the planned time, so it is skipped rather than run at
                        // an odd hour.
                        w.sessions[i].retry_at = Some(now + chrono::Duration::minutes(20));
                        w.sessions[i].note = Some(if open { "postponed: the profile was open" } else { "postponed: the profile was in use" }.into());
                        changed = true;
                    } else if gmail_full && w.uses_gmail() {
                        w.sessions[i].retry_at = Some(now + chrono::Duration::minutes(20));
                        w.sessions[i].note = Some(format!("postponed: {} other Gmail accounts were warming up", warmup::GMAIL_AT_ONCE));
                        changed = true;
                    } else {
                        start = Some(i);
                    }
                }
                // Saved before the session starts: the session writes its own progress, which this copy would undo.
                if changed {
                    warmup::save(c, &w)?;
                }
                Ok(Some((changed, start, w.wants_upkeep(), w.uses_gmail())))
            });
            let Ok(Some((changed, start, wants_upkeep, gmail))) = step else { continue };
            if changed {
                self.warmup_changed(&id);
            }
            if wants_upkeep {
                upkeep.push(id.clone());
            }
            if let Some(i) = start {
                gmail_now += usize::from(gmail);
                self.warming.lock().unwrap().insert(id.clone());
                // Dropped when the session ends, however it ends: a profile left "in a session" could never be
                // warmed, opened by a flow or given a new warm-up until Masq was started again.
                let in_session = InSession(self.clone(), id);
                tokio::spawn(async move {
                    in_session.0.warmup_session(&in_session.1, i).await;
                });
            }
        }
        // Planning asks the runner and takes a while: last, so that nothing above waits on it.
        for id in upkeep {
            self.warmup_extend(&id).await;
        }
    }

    /// Plans the next weeks of upkeep for a warm-up that has run every session it had. The warm-up is read again
    /// before the new sessions are added: planning takes a moment, and it may have been paused or stopped in it.
    async fn warmup_extend(&self, id: &str) {
        let plan: Result<Value> = async {
            let (p, s) = (self.get(id)?, self.settings()?);
            let w = self.with_db(|c| warmup::get(c, id))?.ok_or_else(|| anyhow::anyhow!("This profile has no warm-up"))?;
            let ask = json!({ "profile": p, "timezone": w.timezone, "country": w.country, "born": w.created_at });
            runner::oneshot(&s, &self.paths.engines(), "warmup_upkeep", ask, &self.paths.state_dir(id)).await
        }
        .await;
        let _ = self.update_warmup(id, |w| {
            if !w.wants_upkeep() {
                return Ok(());
            }
            if let Err(e) = plan.and_then(|p| w.extend(&p)) {
                w.state = warmup::State::Paused;
                w.reason = Some(format!("Couldn't plan the next upkeep sessions: {e:#}. Resume to try again."));
            }
            Ok(())
        });
    }

    async fn warmup_session(self: &Arc<Self>, id: &str, i: usize) {
        let set = |f: &dyn Fn(&mut Warmup)| {
            let _ = self.with_db(|c| {
                if let Some(mut w) = warmup::get(c, id)?.filter(|w| i < w.sessions.len()) {
                    f(&mut w);
                    warmup::save(c, &w)?;
                }
                Ok(())
            });
            self.warmup_changed(id);
        };
        // The warm-up as it is now, not as the tick saw it: paused, stopped or replaced since, the session isn't run.
        // Nor is it when the person has opened the profile since: their browser would be driven, then closed. The
        // profile's place in `launching` is taken first, then it is asked whether it is open: a launch holds the same
        // place until its browser is up, so the person can't open it in between, and the hold is kept until this
        // session's browser is up.
        let hold = self.hold_for_launch(id, "starting").await;
        let open = hold.is_err() || self.sup.is_active(id);
        let ready = self.with_db(|c| {
            let Some(mut w) = warmup::get(c, id)? else { return Ok(None) };
            if w.state != warmup::State::Active || w.sessions.get(i).is_none_or(|s| s.state != SessionState::Pending) {
                return Ok(None);
            }
            if open {
                w.sessions[i].retry_at = Some(chrono::Utc::now() + chrono::Duration::minutes(20));
                w.sessions[i].note = Some("postponed: the profile was open".into());
                warmup::save(c, &w)?;
                return Ok(None);
            }
            let ready = (w.plan_for(i), w.sessions[i].minutes);
            w.sessions[i].state = SessionState::Running;
            warmup::save(c, &w)?;
            Ok(Some(ready))
        });
        let Ok(Some((plan, minutes))) = ready else { return };
        self.warmup_changed(id);

        let launched = match self.get(id).and_then(|p| Ok((p, self.settings()?))) {
            Ok((p, s)) => self.launch_held(&p, &s, Purpose::Warmup).await,
            Err(e) => Err(e),
        };
        drop(hold);
        if let Err(e) = launched {
            let msg = format!("{e:#}");
            let wait = no_free_key(&e);
            set(&|w| {
                if wait {
                    // Wait for a key instead of failing; it's skipped if this drags on for hours. Asked again in a
                    // few minutes, not on every tick: each try for a Clearcote seat starts a runner and asks its server.
                    w.sessions[i].state = SessionState::Pending;
                    w.sessions[i].retry_at = Some(chrono::Utc::now() + chrono::Duration::minutes(3));
                    w.sessions[i].note = Some("waiting for a free license key".into());
                } else if self.quitting() {
                    w.sessions[i].state = SessionState::Pending; // Masq closed while it was opening: nothing was browsed yet
                } else {
                    w.sessions[i].state = SessionState::Failed;
                    w.sessions[i].note = Some(format!("couldn't open the browser: {msg}"));
                    w.note("error", &format!("A session couldn't open the browser: {msg}"));
                    w.pause_if_failing();
                }
            });
            return;
        }
        self.mark_run(id, "Warm-up");
        let timeout = std::time::Duration::from_secs_f64(minutes * 60.0 + 300.0);
        let result = self.sup.command_within(id, json!({ "cmd": "warmup_session", "plan": plan }), timeout).await;
        let _ = self.sup.stop(id).await;
        let paused_by_run = self.paused_for_run.lock().unwrap().remove(id);
        set(&|w| match &result {
            _ if paused_by_run => {
                w.sessions[i].state = SessionState::Pending;
                w.sessions[i].retry_at = None;
                w.sessions[i].note = Some("paused for a flow run — resumes afterwards".into());
            }
            Ok(r) if r["aborted"] == "ip_changed" => w.pause_for_ip(i, r),
            Ok(r) => w.record(i, r, chrono::Utc::now()),
            Err(_) if self.quitting() => {
                w.sessions[i].state = SessionState::Failed;
                w.sessions[i].note = Some(warmup::INTERRUPTED.into());
            }
            Err(e) => {
                w.sessions[i].state = SessionState::Failed;
                w.sessions[i].note = Some(format!("{e:#}"));
                w.note("error", &format!("A session ended early: {e:#}"));
                w.pause_if_failing();
            }
        });
        let Ok(Some(mut w)) = self.with_db(|c| warmup::get(c, id)) else { return };
        if w.finish_if_complete() {
            let _ = self.with_db(|c| warmup::save(c, &w));
        }
        self.tag_if_warmed(&w);
    }

    /// Tags the profile "Warmed" so it's easy to find, once its report says it is: the days, sites and return visits
    /// are there (`warmup::Report`). Running out of planned sessions earns nothing by itself.
    fn tag_if_warmed(&self, w: &Warmup) {
        if !w.report.warmed() {
            return;
        }
        if let Ok(mut p) = self.get(&w.profile_id) {
            if !p.fields.tags.iter().any(|t| t.tag == profiles::WARMED_TAG) {
                p.fields.tags.push(profiles::Tag { tag: profiles::WARMED_TAG.into(), color: "#5fb85f".into() });
                if self.update(&w.profile_id, p.fields).is_ok() {
                    (self.notify)("profiles-changed", json!(w.profile_id));
                }
            }
        }
    }
}

/// A profile's place among those in a warm-up session, given up when this is dropped.
struct InSession(Arc<Core>, String);

impl Drop for InSession {
    fn drop(&mut self) {
        if let Ok(mut warming) = self.0.warming.lock() {
            warming.remove(&self.1);
        }
        self.0.warmup_changed(&self.1);
    }
}

/// Real launches through the whole stack (runner, cloakbrowser, browser). Needs network and a
/// valid key: `MASQ_E2E_KEY=cb_… cargo test -- --ignored key_pool_e2e --nocapture`
#[cfg(test)]
mod e2e {
    use super::*;

    #[tokio::test]
    async fn a_second_masq_on_the_same_data_is_refused_until_the_first_ends() {
        let tmp = tempfile::tempdir().unwrap();
        let open = || Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                                 Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {}));
        let first = open().unwrap();
        let said = open().err().expect("the data is in use").to_string();
        assert!(said.contains("already open"), "{said}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&first.paths.root).unwrap().permissions().mode() & 0o777, 0o700);
        }
        drop(first);
        open().unwrap();
    }

    #[tokio::test]
    async fn a_warm_up_session_never_starts_on_a_profile_that_is_starting_or_open() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {}, "sessions": [{"at": "2026-12-06T10:00:00Z", "minutes": 10}]});
        core.with_db(|c| warmup::save(c, &Warmup::from_plan(&p.id, 3, false, vec![], &[], &plan).unwrap())).unwrap();
        // The person's own launch holds the profile: the session is put off, and its hold is left alone.
        let held = core.begin_launch(&p.id, "x").unwrap();
        core.warmup_session(&p.id, 0).await;
        let w = core.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap();
        assert_eq!((w.sessions[0].state, w.sessions[0].note.as_deref()), (SessionState::Pending, Some("postponed: the profile was open")));
        assert!(w.sessions[0].retry_at.is_some() && core.launching.lock().unwrap().contains(&p.id));
        drop(held);
    }

    #[tokio::test]
    async fn a_stored_schedule_every_0_minutes_is_turned_off_at_its_next_tick() {
        use crate::automation::{self, Rule, Schedule};
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let flow = core.with_db(|c| automation::save_flow(c, json!({ "name": "Check", "steps": [] }))).unwrap();
        let fid = flow["id"].as_str().unwrap().to_string();
        let mk = |minutes| Schedule { id: String::new(), flow_id: fid.clone(), profile_ids: vec!["gone".into()], phone_ids: vec![], rule: Rule::Every { minutes },
                                      enabled: true, concurrency: 1, last_run: None, next: None, note: None, ..Default::default() };
        assert!(core.save_schedule(mk(0)).unwrap_err().to_string().contains("1 minute or more"));
        // As an older Masq could save it: written as it is, and due.
        let mut old = core.save_schedule(mk(5)).unwrap();
        (old.rule, old.next) = (Rule::Every { minutes: 0 }, Some(chrono::Utc::now() - chrono::Duration::seconds(5)));
        core.with_db(|c| Ok(c.execute("UPDATE schedules SET data = ?2 WHERE id = ?1", rusqlite::params![old.id, serde_json::to_string(&old)?])?)).unwrap();
        core.automation_tick().await;
        let after = core.schedules().unwrap().remove(0);
        assert!(!after.enabled && after.next.is_none() && after.note.as_deref().unwrap_or("").contains("1 minute or more"), "{after:?}");
    }

    #[tokio::test]
    async fn a_profile_whose_files_are_in_use_is_not_deleted() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let (a, b) = (core.create(ProfileFields { name: "Shop A".into(), ..Default::default() }).unwrap(),
                      core.create(ProfileFields { name: "Shop B".into(), ..Default::default() }).unwrap());
        let held = core.begin_launch(&a.id, "x").unwrap();
        let said = core.delete(&[a.id.clone(), b.id.clone()]).await.unwrap_err().to_string();
        assert!(said.contains("1 of 2") && said.contains("Shop A is starting"), "{said}");
        assert_eq!(core.list().unwrap().iter().map(|p| p.id.clone()).collect::<Vec<_>>(), vec![a.id.clone()], "the other one goes");
        drop(held);
        core.delete(std::slice::from_ref(&a.id)).await.unwrap();
        assert!(core.list().unwrap().is_empty());
    }

    /// A core in `dir` whose browsers are a stand-in runner: it reads its config, then does `body` (shell).
    #[cfg(unix)]
    async fn with_runner(dir: &Path, body: &str) -> Arc<Core> {
        use std::os::unix::fs::PermissionsExt;
        let core = Core::open(Paths::new(dir.join("data"), dir.join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        std::fs::create_dir_all(dir).unwrap();
        let fake = dir.join("fake-runner.sh");
        std::fs::write(&fake, format!("#!/bin/sh\nread config\n{body}\n")).unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut s = core.settings().unwrap();
        s.python_path = fake.display().to_string();
        core.save_settings(s).await.unwrap();
        core
    }

    /// Says it is ready, then that it closed when told to stop.
    #[cfg(unix)]
    const OPENS: &str = "echo '{\"event\":\"ready\"}'\n\
        while read line; do case \"$line\" in *'\"stop\"'*) echo '{\"event\":\"closed\"}'; exit 0;; esac; done";

    /// The person opens a profile while the ones before it are being deleted: its folder stays where it is.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_profile_opened_again_before_its_turn_is_not_deleted_under_its_browser() {
        let tmp = tempfile::tempdir().unwrap();
        let core = with_runner(tmp.path(), OPENS).await;
        let p = core.create(ProfileFields { name: "Shop A".into(), engine: profiles::ENGINE_CHROMIUM.into(), ..Default::default() }).unwrap();
        core.start(&p.id).await.unwrap();
        let said = core.delete_one(&p.id).await.unwrap_err().to_string();
        assert!(said.contains("Shop A is open"), "{said}");
        assert!(core.get(&p.id).is_ok());
        core.sup.stop(&p.id).await.unwrap();
    }

    /// Whoever waits for a browser to end may open it again at once: the app has been told of the end by then, and
    /// nothing of the old one is left in the way (a late "stopped" would hide the new one).
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_app_hears_that_a_browser_ended_before_whoever_waits_for_it_goes_on() {
        let tmp = tempfile::tempdir().unwrap();
        let told: Arc<Mutex<Vec<runner::Status>>> = Default::default();
        for (body, last) in [(OPENS, runner::Status::Stopped), ("exit 1", runner::Status::Error)] {
            let seen = told.clone();
            let sup = Supervisor::new(Arc::new(move |i: &StatusInfo| {
                std::thread::sleep(std::time::Duration::from_millis(50)); // a busy app
                seen.lock().unwrap().push(i.status);
            }), Arc::new(|_| {}), tmp.path().join("engines"), tokio::sync::mpsc::unbounded_channel().0);
            let core = with_runner(&tmp.path().join(if body == OPENS { "opens" } else { "fails" }), body).await;
            let p = core.create(ProfileFields { name: "Shop".into(), engine: profiles::ENGINE_CHROMIUM.into(), ..Default::default() }).unwrap();
            let s = core.settings().unwrap();
            for _ in 0..2 {
                let up = sup.start(&p, &s, None, tmp.path().join("state"), false, Purpose::User, json!([])).await;
                if last == runner::Status::Stopped {
                    up.unwrap();
                    sup.stop(&p.id).await.unwrap();
                } else {
                    let said = up.unwrap_err().to_string();
                    assert!(said.contains("exited before it was ready"), "{said}");
                }
                assert_eq!(told.lock().unwrap().last(), Some(&last));
            }
        }
    }

    /// Quitting isn't a session failing: one that was running is called interrupted, one whose browser was still
    /// starting goes back to waiting, and neither counts towards the failures that pause a warm-up.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_warm_up_session_cut_off_by_quitting_is_not_a_failure() {
        let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {}, "sessions":
            [{"at": "2026-12-06T10:00:00Z", "minutes": 10}, {"at": "2026-12-07T10:00:00Z", "minutes": 10}, {"at": "2026-12-08T10:00:00Z", "minutes": 10},
             {"at": "2099-12-09T10:00:00Z", "minutes": 10}]});
        for (body, up, state, note) in [(OPENS, runner::Status::Running, SessionState::Failed, Some("interrupted: Masq closed during the session")),
                                        ("sleep 60", runner::Status::Starting, SessionState::Pending, None)] {
            let tmp = tempfile::tempdir().unwrap();
            let core = with_runner(tmp.path(), body).await;
            let p = core.create(ProfileFields { name: "Shop".into(), engine: profiles::ENGINE_CHROMIUM.into(), ..Default::default() }).unwrap();
            let mut w = Warmup::from_plan(&p.id, 3, false, vec![], &[], &plan).unwrap();
            for s in &mut w.sessions[..2] {
                (s.state, s.note) = (SessionState::Failed, Some("proxy refused".into()));
            }
            core.with_db(|c| warmup::save(c, &w)).unwrap();
            let (c2, id) = (core.clone(), p.id.clone());
            let session = tokio::spawn(async move { c2.warmup_session(&id, 2).await });
            for _ in 0..200 {
                if core.sup.status(&p.id).status == up {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await; // the session is asked for
            core.begin_quit();
            core.sup.quit().await;
            session.await.unwrap();
            let w = core.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap();
            assert_eq!((w.sessions[2].state, w.sessions[2].note.as_deref()), (state, note));
            assert_eq!(w.state, warmup::State::Active, "{:?}", w.reason);
        }
    }

    #[tokio::test]
    async fn opening_a_profile_whose_files_are_being_read_says_so() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        let _held = core.begin_launch(&p.id, "x").unwrap();
        let said = core.start(&p.id).await.unwrap_err().to_string();
        assert!(said.contains("cookies, a Google check"), "{said}");
        let _backup = core.restore.backing();
        let said = core.start(&p.id).await.unwrap_err().to_string();
        assert!(said.contains("A backup is reading"), "{said}");
    }

    #[tokio::test]
    async fn arranging_needs_the_screen_and_an_open_window() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        let screen = Rect { left: 0, top: 25, width: 1512, height: 920 };
        let none = core.arrange_windows(vec![p.id.clone()], Layout::Grid, screen).await.unwrap_err().to_string();
        assert!(none.contains("No profile windows are open"), "a closed profile is passed over: {none}");
        let tiny = Rect { width: 0, ..screen };
        assert!(core.arrange_windows(vec![p.id], Layout::Grid, tiny).await.unwrap_err().to_string().contains("how big the screen is"));
    }

    #[tokio::test]
    async fn the_extension_library_lists_only_whole_entries_by_name() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        assert_eq!(core.extensions().unwrap(), vec![]);
        let dir = core.paths.extensions();
        let put = |id: &str, name: &str, manifest: bool| {
            std::fs::create_dir_all(dir.join(id)).unwrap();
            if manifest {
                std::fs::write(dir.join(id).join("manifest.json"), "{}").unwrap();
            }
            std::fs::write(dir.join(format!("{id}.json")), json!({ "id": id, "name": name, "version": "1.0" }).to_string()).unwrap();
        };
        let (a, b) = ("a".repeat(32), "b".repeat(32));
        put(&b, "zebra", true);
        put(&a, "Alpha", true);
        put(&"c".repeat(32), "no manifest", false);
        put("not-an-id", "bad", true);
        std::fs::write(dir.join(format!("{}.json", "d".repeat(32))), json!({ "id": a, "name": "lies" }).to_string()).unwrap();
        std::fs::create_dir_all(dir.join("d".repeat(32)).join("x")).unwrap();
        let got = core.extensions().unwrap();
        assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["Alpha", "zebra"]);
        assert_eq!(got[0], Extension { id: a.clone(), name: "Alpha".into(), version: "1.0".into(), path: dir.join(&a).to_str().unwrap().into(), newer: None });

        // What the last update check found shows on the entry, until the library has that build.
        *core.ext_newer.lock().unwrap() = HashMap::from([(a.clone(), "2.0".to_owned()), (b.clone(), "1.0".to_owned())]);
        let got = core.extensions().unwrap();
        assert_eq!((got[0].newer.as_deref(), got[1].newer.as_deref()), (Some("2.0"), None), "zebra already has 1.0");
        assert!(!serde_json::to_string(&got[1]).unwrap().contains("newer"), "nothing found sends no field");
    }

    #[tokio::test]
    async fn removing_an_extension_takes_it_out_of_the_library_and_every_profile_but_never_from_an_open_browser() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                              Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let dir = core.paths.extensions();
        let id = "a".repeat(32);
        std::fs::create_dir_all(dir.join(&id).join("js")).unwrap();
        std::fs::write(dir.join(&id).join("manifest.json"), "{}").unwrap();
        std::fs::write(dir.join(format!("{id}.json")), json!({ "id": id, "name": "Blocker", "version": "1" }).to_string()).unwrap();
        let path = core.extensions().unwrap()[0].path.clone();
        let mk = |n: &str, paths: Vec<String>| core.create(ProfileFields { name: n.into(), extension_paths: paths, ..Default::default() }).unwrap();
        let a = mk("Shop A", vec!["/mine/tool".into(), path.clone()]);
        let b = mk("Shop B", vec![path.clone()]);
        let c = mk("Other", vec!["/mine/tool".into()]);

        core.launching.lock().unwrap().insert(b.id.clone());
        let said = core.extension_remove(&id).unwrap_err().to_string();
        assert!(said.contains("Close Shop B first") && said.contains("Blocker"), "{said}");
        assert_eq!(core.extensions().unwrap().len(), 1, "nothing removed");
        core.launching.lock().unwrap().clear();

        core.extension_remove(&id).unwrap();
        assert!(core.extensions().unwrap().is_empty() && !dir.join(&id).exists());
        assert_eq!(core.get(&a.id).unwrap().fields.extension_paths, ["/mine/tool"]);
        assert!(core.get(&b.id).unwrap().fields.extension_paths.is_empty());
        assert_eq!(core.get(&c.id).unwrap().fields.extension_paths, ["/mine/tool"]);
        assert!(core.extension_remove(&id).unwrap_err().to_string().contains("isn't in the library"));
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn key_pool_e2e() {
        let key = std::env::var("MASQ_E2E_KEY").expect("set MASQ_E2E_KEY");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mut s = core.settings().unwrap();
        s.license_keys = vec![key, "cb_0000000000000000000000000000dead".into()];
        core.save_settings(s).await.unwrap();

        let info = core.info().await.unwrap();
        let valid: Vec<bool> = info["licenses"].as_array().unwrap().iter().map(|l| l["valid"].as_bool().unwrap()).collect();
        println!("key validity: {valid:?}");
        assert_eq!(valid, vec![true, false]);

        let mk = |n: &str| core.create(ProfileFields { name: n.into(), geoip: false, capture_preview: false, ..Default::default() }).unwrap();
        let (a, b) = (mk("A"), mk("B"));

        let ia = core.start(&a.id).await.expect("A launches with the valid key");
        println!("A: {:?} key={:?}", ia.status, ia.license_key);
        assert!(ia.license_key.is_some());

        let err = core.start(&b.id).await.expect_err("B must be refused while A holds the only valid key").to_string();
        println!("B refused: {err}");
        assert!(err.contains("Your license key is in use"), "{err}");

        core.sup.stop(&a.id).await.unwrap();
        let ib = core.start(&b.id).await.expect("B launches once A released its key");
        println!("B after A stopped: {:?} key={:?}", ib.status, ib.license_key);
        assert_eq!(ib.license_key, ia.license_key);
        core.sup.stop_all().await;
    }

    /// A Clearcote key Clearcote rejects is skipped and the next one launches the profile.
    /// `MASQ_E2E_CC_KEY=<a real key> MASQ_E2E_ENGINES=<engines dir> cargo test -- --ignored clearcote_failover_e2e`
    #[cfg(unix)] // makes a symlink
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn clearcote_failover_e2e() {
        let real = std::env::var("MASQ_E2E_CC_KEY").expect("set MASQ_E2E_CC_KEY");
        let engines = std::env::var("MASQ_E2E_ENGINES").expect("set MASQ_E2E_ENGINES");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        std::os::unix::fs::symlink(&engines, paths.engines()).unwrap();
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mut s = core.settings().unwrap();
        let fake = "cc_lic_0000000000000000000000000000000000000000000".to_string();
        s.clearcote_keys = vec![fake.clone(), real.clone()];
        core.save_settings(s).await.unwrap();
        let p = core.create(ProfileFields {
            name: "cc".into(), engine: profiles::ENGINE_CLEARCOTE.into(), geoip: false, timezone: "UTC".into(),
            capture_preview: false, ..Default::default()
        }).unwrap();
        let info = core.start(&p.id).await.expect("the second key launches it");
        println!("launched: {:?} with {:?}", info.status, info.license_key);
        assert_eq!(info.license_key, Some(mask(&real)));
        let Err(err) = core.cc_keys.lease(std::slice::from_ref(&fake), "x") else { panic!("the rejected key is skipped from now on") };
        let err = err.to_string();
        assert!(err.contains("None of your Clearcote keys are valid"), "{err}");
        core.sup.stop_all().await;
    }

    /// Flows through the whole stack on two AliasMode Chromium profiles (no key needed), in hidden windows:
    /// a queue of one at a time, each profile's own data, values stored between runs, a failing flow,
    /// stop, and a schedule coming due.
    /// `MASQ_E2E_ENGINES=<dir with the engines installed> cargo test -- --ignored flow_run_e2e --nocapture`
    #[cfg(unix)] // makes a symlink
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn flow_run_e2e() {
        use crate::automation::{self, ItemStatus, Rule, Schedule};
        use crate::runs::RunRequest;
        let engines = std::env::var("MASQ_E2E_ENGINES").expect("set MASQ_E2E_ENGINES");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        std::os::unix::fs::symlink(&engines, paths.engines()).unwrap();
        let seen: Arc<Mutex<Vec<(String, Value)>>> = Default::default();
        let sink = seen.clone();
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
                              Arc::new(move |name: &str, v: Value| sink.lock().unwrap().push((name.to_string(), v)))).unwrap();
        let mut ids = Vec::new();
        for name in ["One", "Two"] {
            ids.push(core.create(ProfileFields { name: name.into(), engine: profiles::ENGINE_CHROMIUM.into(), geoip: false, timezone: "Europe/Lisbon".into(),
                                               locale: "en-US".into(), launch_args: vec!["--headless=new".into()], ..Default::default() }).unwrap().id);
        }
        let step = |id: &str, kind: &str, p: Value| json!({ "id": id, "type": kind, "p": p });
        let double = core.save_flow(json!({ "name": "Double", "vars": [{ "name": "n" }], "inputs": ["n"], "outputs": ["out"],
            "steps": [step("d1", "return", json!({ "values": { "out": "{{ n * 2 }}" } }))] })).unwrap();
        let page = "data:text/html,<title>start</title><button id=b onclick=\"document.title='clicked'\">Go</button>";
        let flow = core.save_flow(json!({ "name": "Press and count", "vars": [{ "name": "n", "per_profile": true }, { "name": "pw", "type": "secret", "default": "hunter2" }],
            "outputs": ["title", "doubled", "visits", "who"], "settings": { "pace": "quick" },
            "steps": [step("s1", "goto", json!({ "url": page })), step("s2", "click", json!({ "target": "#b" })),
                      step("s3", "page_info", json!({ "what": "title", "into": "title" })),
                      step("s4", "call", json!({ "flow": double["id"], "args": { "n": "{{ n }}" }, "into": { "out": "doubled" } })),
                      step("s5", "recall", json!({ "key": "visits", "into": "visits", "default": "{{ 0 }}" })),
                      step("s6", "set", json!({ "name": "visits", "value": "{{ visits + 1 }}" })),
                      step("s7", "store", json!({ "key": "visits", "value": "{{ visits }}" })),
                      step("s8", "set", json!({ "name": "who", "value": "{{ profile.name }}" }))] })).unwrap();
        let fid = flow["id"].as_str().unwrap().to_string();
        core.save_flow_inputs(&fid, HashMap::from([(ids[0].clone(), json!({ "n": 3 }).as_object().unwrap().clone()),
                                                   (ids[1].clone(), json!({ "n": 5 }).as_object().unwrap().clone())])).unwrap();

        async fn finished(core: &Arc<Core>, run_id: &str) -> automation::Run {
            for _ in 0..1200 {
                let run = core.run(run_id).unwrap();
                if !run.active() { return run; }
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
            panic!("the run didn't finish");
        }
        let req = |flow_id: &str| RunRequest { flow_id: Some(flow_id.to_string()), profile_ids: ids.clone(), concurrency: Some(1), ..Default::default() };
        let run_id = core.run_start(req(&fid)).await.unwrap();
        // One at a time, watched over the whole run (a fast launch may finish the first in a second or two): never
        // both going at once, and the second waiting while the first goes. A profile in a run can't be taken meanwhile.
        let (mut waited, mut held) = (false, false);
        loop {
            let r = core.run(&run_id).unwrap();
            let going = r.items.iter().filter(|i| matches!(i.status, ItemStatus::Starting | ItemStatus::Running)).count();
            assert!(going <= 1, "one at a time ({:?})", r.items.iter().map(|i| i.status).collect::<Vec<_>>());
            if going == 1 && r.items.iter().any(|i| i.status == ItemStatus::Queued) {
                waited = true;
                held |= core.claim(&ids[0], Role::Record).is_err() || core.claim(&ids[1], Role::Record).is_err();
            }
            if !r.active() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        }
        assert!(waited, "the second profile waited for the first");
        assert!(held, "a profile in a run can't be taken");
        let run = finished(&core, &run_id).await;
        println!("first run: {}", run.summary());
        assert_eq!(run.status, "done");
        for (item, n) in run.items.iter().zip([3, 5]) {
            assert_eq!(item.status, ItemStatus::Ok, "{:?}", item.error);
            assert_eq!(item.outputs, json!({ "title": "clicked", "doubled": n * 2, "visits": 1, "who": item.profile_name }));
        }
        assert!(core.claims.lock().unwrap().is_empty() && !core.sup.is_active(&ids[0]) && !core.sup.is_active(&ids[1]), "profiles are freed and closed");
        let events = seen.lock().unwrap().clone();
        assert!(events.iter().any(|(n, v)| n == "flow-event" && v["event"]["t"] == "step_start" && v["profile"] == ids[1].as_str()));
        assert!(events.iter().any(|(n, _)| n == "runs-changed") && events.iter().any(|(n, _)| n == "flows-changed"));
        assert!(!format!("{events:?}").contains("hunter2") && !run.public().to_string().contains("hunter2"));

        // Values stored by the first run are there for the second; this run's own values win over the saved rows.
        let mut again = req(&fid);
        again.rows = HashMap::from([(ids[0].clone(), json!({ "n": 10 }).as_object().unwrap().clone())]);
        again.concurrency = Some(2);
        let run = finished(&core, &core.run_start(again).await.unwrap()).await;
        assert_eq!(run.items[0].outputs["visits"], 2);
        assert_eq!((run.items[0].outputs["doubled"].clone(), run.items[1].outputs["doubled"].clone()), (json!(20), json!(10)));

        // A flow that can't find its element fails for that profile with a picture of the page.
        let broken = core.save_flow(json!({ "name": "Broken", "settings": { "step_timeout": 1 },
            "steps": [step("b1", "goto", json!({ "url": page })), step("b2", "click", json!({ "target": { "by": [{ "css": "#nope" }], "name": "the Buy button" } }))] })).unwrap();
        let mut one = req(broken["id"].as_str().unwrap());
        one.profile_ids.truncate(1);
        let run = finished(&core, &core.run_start(one).await.unwrap()).await;
        let item = &run.items[0];
        assert_eq!(item.status, ItemStatus::Failed);
        assert_eq!(item.error.as_ref().unwrap()["message"], "Waited 1 seconds for the Buy button to appear.");
        assert!(std::path::Path::new(item.screenshot.as_deref().unwrap()).is_file());
        assert!(core.run_start(RunRequest { flow: Some(json!({ "name": "Bad", "steps": [step("x", "break", json!({}))] })), profile_ids: ids.clone(), ..Default::default() })
            .await.unwrap_err().to_string().contains("only for inside a loop"), "a flow with a problem doesn't start");

        // A scraper in both profiles, sharing out its addresses: each reads its own page and saves its own file.
        let site = tmp.path().join("site");
        std::fs::create_dir_all(&site).unwrap();
        for (n, names) in [(1, ["Lamp", "Desk"]), (2, ["Rug", "Vase"])] {
            let cards: String = names.iter().map(|t| format!("<li class=card><h3>{t}</h3><span class=price>${n}0.50</span></li>")).collect();
            std::fs::write(site.join(format!("p{n}.html")), format!("<title>List {n}</title><ul>{cards}</ul>")).unwrap();
        }
        let out = tmp.path().join("scrapes");
        let scraper = core.save_flow(json!({ "name": "Shop list", "kind": "scraper", "outputs": ["scrape"], "steps": [step("sc", "scrape", json!({
            "urls": format!("file://{}/p{{1-2}}.html", site.display()), "split": true, "items": "li.card", "pace": "0.1",
            "fields": [{ "name": "title", "sel": "h3" }, { "name": "price", "sel": ".price", "number": true }],
            "output": { "formats": ["csv", "json"], "folder": out.display().to_string(), "name": "{scraper}" } }))] })).unwrap();
        let mut both = req(scraper["id"].as_str().unwrap());
        both.concurrency = Some(2);
        let run = finished(&core, &core.run_start(both).await.unwrap()).await;
        let mut titles = Vec::new();
        for item in &run.items {
            assert_eq!(item.status, ItemStatus::Ok, "{:?} {:?}", item.error, item.log);
            let got = &item.outputs["scrape"];
            assert_eq!((got["rows"].as_u64(), got["pages"].as_u64()), (Some(2), Some(1)), "each profile takes one of the two pages");
            let json_file = got["files"].as_array().unwrap().iter().filter_map(|f| f.as_str()).find(|f| f.ends_with(".json")).unwrap().to_string();
            assert!(json_file.contains(&item.profile_name), "with several profiles each file carries the profile's name: {json_file}");
            let rows: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&json_file).unwrap()).unwrap();
            titles.extend(rows.iter().map(|r| r["title"].as_str().unwrap().to_string()));
        }
        titles.sort();
        assert_eq!(titles, ["Desk", "Lamp", "Rug", "Vase"], "between them they read every page once");

        // Stop: the running profile stops, the waiting one never starts.
        let endless = core.save_flow(json!({ "name": "Endless", "steps": [step("e1", "goto", json!({ "url": page })),
            { "id": "e2", "type": "loop", "p": { "mode": "times", "count": "100000" }, "branches": [{ "k": "body", "steps": [step("e3", "hover", json!({ "target": "#b", "dwell": "0.2" }))] }] }] })).unwrap();
        let run_id = core.run_start(req(endless["id"].as_str().unwrap())).await.unwrap();
        for _ in 0..200 {
            if core.run(&run_id).unwrap().items.iter().any(|i| i.status == ItemStatus::Running && i.steps_run > 2) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        assert!(core.delete_flow(endless["id"].as_str().unwrap()).is_err(), "a running flow can't be deleted");
        core.run_stop(&run_id).await.unwrap();
        let run = finished(&core, &run_id).await;
        assert_eq!(run.status, "stopped");
        assert!(run.items.iter().all(|i| i.status == ItemStatus::Stopped), "{}", run.summary());

        // A schedule that has come due starts a run and moves on to its next time.
        let sched = core.save_schedule(Schedule { id: String::new(), flow_id: fid.clone(), profile_ids: vec![ids[1].clone()], phone_ids: vec![], rule: Rule::Every { minutes: 30 },
                                                  enabled: true, concurrency: 1, last_run: None, next: None, note: None, ..Default::default() }).unwrap();
        let mut due = sched.clone();
        due.next = Some(chrono::Utc::now() - chrono::Duration::seconds(5));
        core.with_db(|c| automation::save_schedule(c, due)).unwrap();
        core.automation_tick().await;
        let started = core.runs(Some(&fid)).unwrap();
        assert_eq!(started[0]["trigger"], "schedule");
        let run = finished(&core, started[0]["id"].as_str().unwrap()).await;
        assert_eq!((run.items[0].status, run.items[0].outputs["visits"].clone()), (ItemStatus::Ok, json!(3)));
        let after = core.schedules().unwrap().remove(0);
        assert!(after.last_run.is_some() && after.next.unwrap() > chrono::Utc::now() + chrono::Duration::minutes(25));
        assert_eq!(core.runs(None).unwrap().len(), 6);

        // A browser the person opened stays open after a run, and a step's element can be looked for in it.
        core.start(&ids[0]).await.unwrap();
        let look = core.save_flow(json!({ "name": "Look", "steps": [step("k1", "goto", json!({ "url": page }))] })).unwrap();
        let mut one = req(look["id"].as_str().unwrap());
        one.profile_ids.truncate(1);
        let run = finished(&core, &core.run_start(one).await.unwrap()).await;
        assert_eq!(run.items[0].status, ItemStatus::Ok, "{:?}", run.items[0].error);
        assert!(core.sup.is_active(&ids[0]), "it was open before the run, so it stays open");
        let found = core.test_element(&ids[0], json!({ "by": [{ "css": "#b" }] })).await.unwrap();
        assert_eq!((found["found"].clone(), found["matches"].clone(), found["title"].clone()), (json!(true), json!(1), json!("start")), "{found}");
        assert_eq!(core.test_element(&ids[0], json!({ "by": [{ "css": "#nope" }] })).await.unwrap()["found"], false);
        assert!(core.test_element(&ids[1], json!({ "by": [{ "css": "#b" }] })).await.unwrap_err().to_string().contains("Open Two first"));

        // The Adaptive Recorder, asked for through the core, records the page it starts on without the token the
        // site put in its address for this visit. The profile is the recording's until it stops.
        let start_page = tmp.path().join("start.html");
        std::fs::write(&start_page, "<title>rec</title><button id=b>Go</button>").unwrap();
        let there = core.save_flow(json!({ "name": "There", "steps": [step("t1", "goto", json!({ "url": format!("file://{}?id=3&__cf_chl_tk=Ab1.cD2", start_page.display()) }))] })).unwrap();
        let mut one = req(there["id"].as_str().unwrap());
        one.profile_ids.truncate(1);
        assert_eq!(finished(&core, &core.run_start(one).await.unwrap()).await.items[0].status, ItemStatus::Ok);
        let started = core.record_start(&ids[0], vec![], true).await.unwrap();
        assert_eq!(started["recording"], true, "{started}");
        assert!(core.claim(&ids[0], Role::Flow).is_err(), "a recording holds its profile");
        let mut recorded = None;
        for _ in 0..40 {
            recorded = seen.lock().unwrap().iter().rev().find(|(n, v)| n == "flow-recorded" && v["profile"] == ids[0].as_str()).map(|(_, v)| v["event"].clone());
            if recorded.is_some() { break; }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let recorded = recorded.expect("a recorded step");
        assert_eq!((recorded["op"].clone(), recorded["step"]["type"].clone()), (json!("add"), json!("goto")), "{recorded}");
        assert_eq!(recorded["step"]["p"]["url"], format!("file://{}?id=3", start_page.display()));
        core.record_stop(&ids[0]).await.unwrap();
        assert!(core.claim(&ids[0], Role::Flow).is_ok(), "and lets it go when it stops");

        // A Close the browser step ends the flow there and closes the browser, even one that was open before the run.
        let close = core.save_flow(json!({ "name": "Close", "steps": [step("c1", "goto", json!({ "url": page })), step("c2", "close_browser", json!({})),
                                                                     step("c3", "click", json!({ "target": "#nope" }))] })).unwrap();
        let mut one = req(close["id"].as_str().unwrap());
        one.profile_ids.truncate(1);
        let run = finished(&core, &core.run_start(one).await.unwrap()).await;
        assert_eq!(run.items[0].status, ItemStatus::Ok, "{:?}", run.items[0].error);
        for _ in 0..40 {
            if !core.sup.is_active(&ids[0]) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        assert!(!core.sup.is_active(&ids[0]), "the step closed a browser that was open before the run");
        core.sup.stop_all().await;
    }

    /// A run plan in real hidden browsers: stage 1 in waves of 2 with a wait, each profile given a new fingerprint
    /// mid-flow (the browser opened again, the flow carrying on), one failing on purpose; stage 2 rolling, on the
    /// ones that passed. Then schedules on a plan: a missed time skipped, a due one started.
    /// `MASQ_E2E_ENGINES=<dir with the engines installed> cargo test -- --ignored plan_e2e --nocapture`
    #[cfg(unix)] // makes a symlink
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn plan_e2e() {
        use crate::automation::{self, Missed, Rule, Schedule};
        use crate::plans::{GroupMode, Groups, OnFail, Plan, Stage, Who};
        let engines = std::env::var("MASQ_E2E_ENGINES").expect("set MASQ_E2E_ENGINES");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        std::os::unix::fs::symlink(&engines, paths.engines()).unwrap();
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mut ids = Vec::new();
        for name in ["One", "Two", "Three"] {
            ids.push(core.create(ProfileFields { name: name.into(), engine: profiles::ENGINE_CHROMIUM.into(), geoip: false, timezone: "Europe/Lisbon".into(),
                                               locale: "en-US".into(), launch_args: vec!["--headless=new".into()], ..Default::default() }).unwrap().id);
        }
        let seeds_before: Vec<i64> = ids.iter().map(|id| core.get(id).unwrap().fields.fingerprint_seed).collect();
        let step = |id: &str, kind: &str, p: Value| json!({ "id": id, "type": kind, "p": p });
        let page = "data:text/html,<title>here</title>";
        let two_fails = json!({ "id": "c1", "type": "if", "p": {}, "branches": [{ "k": "then", "steps": [step("c2", "fail", json!({ "message": "Two fails on purpose" }))],
                                "cond": { "any": false, "rows": [{ "left": "{{ profile.name }}", "op": "eq", "right": "Two" }] } }] });
        let reseed = core.save_flow(json!({ "name": "Reseed", "outputs": ["seed", "title"], "settings": { "pace": "quick" },
            "steps": [step("a1", "goto", json!({ "url": page })), step("a2", "new_seed", json!({ "into": "seed" })),
                      step("a3", "goto", json!({ "url": page })), step("a4", "page_info", json!({ "what": "title", "into": "title" })), two_fails] })).unwrap();
        let after = core.save_flow(json!({ "name": "After", "settings": { "pace": "quick" }, "steps": [step("b1", "goto", json!({ "url": page }))] })).unwrap();
        let fid = |f: &Value| f["id"].as_str().unwrap().to_string();
        let plan = core.save_plan(Plan { id: String::new(), name: "Round".into(), stages: vec![
            Stage { flow_id: fid(&reseed), who: Who::Chosen, profile_ids: ids.clone(), groups: Groups { mode: GroupMode::Waves, size: 2, gap_min: 2, gap_max: 2 },
                    after_min: 1, after_max: 1, on_fail: OnFail::GoOn },
            Stage { flow_id: fid(&after), who: Who::Passed, profile_ids: vec![], groups: Groups { mode: GroupMode::Rolling, size: 1, gap_min: 1, gap_max: 1 },
                    ..Default::default() },
        ] }).unwrap();

        async fn plan_done(core: &Arc<Core>, id: &str) -> crate::plans::PlanRun {
            for _ in 0..2400 {
                let r = core.plan_runs(None).unwrap().into_iter().find(|r| r.id == id).unwrap();
                if r.status != "running" { return r; }
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
            panic!("the plan didn't finish");
        }
        let started = std::time::Instant::now();
        let pr = core.plan_start(&plan.id, "manual", None).await.unwrap();
        assert!(core.plan_start(&plan.id, "manual", None).await.is_err(), "a plan runs once at a time");
        let r = plan_done(&core, &pr).await;
        println!("plan: {} in {:?}", serde_json::to_string(&r).unwrap(), started.elapsed());
        assert_eq!(r.status, "done", "{:?}", r.note);
        assert_eq!(r.stages[0].passed, [ids[0].clone(), ids[2].clone()]);
        assert_eq!(r.stages[0].failed, [ids[1].clone()]);
        assert_eq!(r.stages[1].ids, [ids[0].clone(), ids[2].clone()], "stage 2 runs on the ones that passed");
        assert_eq!(r.stages[1].passed.len(), 2);

        // Stage 1: two at once, then the third after the group ended and the wait; each browser opened again with a new seed.
        let one = core.run(r.stages[0].run_id.as_deref().unwrap()).unwrap();
        assert_eq!((one.trigger.as_str(), one.plan_run_id.as_deref()), ("plan", Some(pr.as_str())));
        let at = |i: usize| one.items[i].started_at.unwrap();
        let end = |i: usize| one.items[i].ended_at.unwrap();
        assert!(at(2) >= end(0).max(end(1)) + chrono::Duration::milliseconds(1900), "the second group waits for the first and the gap");
        for (i, id) in ids.iter().enumerate() {
            let now = core.get(id).unwrap().fields.fingerprint_seed;
            assert_ne!(now, seeds_before[i], "every profile got a new seed, the failing one too");
            if i != 1 {
                assert_eq!(one.items[i].outputs["seed"], json!(now), "the flow saw the seed it was given");
                assert_eq!(one.items[i].outputs["title"], json!("here"), "the reopened browser loads pages");
            }
        }
        assert!(one.items[1].error.as_ref().unwrap()["message"].as_str().unwrap().contains("on purpose"));
        // Stage 2, rolling with one at once: the second starts a second after the first ends.
        let two = core.run(r.stages[1].run_id.as_deref().unwrap()).unwrap();
        assert!(two.items[1].started_at.unwrap() >= two.items[0].ended_at.unwrap() + chrono::Duration::milliseconds(900));
        assert!(core.claims.lock().unwrap().is_empty() && ids.iter().all(|id| !core.sup.is_active(id)), "profiles are freed and closed");

        // A profile not in a flow can't be changed by an ask.
        assert!(core.profile_change(&ids[0], &json!({ "kind": "seed" })).await.unwrap_err().to_string().contains("Only a flow"));

        // Schedules on a plan: a time missed long ago is skipped when asked, a due one starts the plan.
        let small = core.save_plan(Plan { id: String::new(), name: "Small".into(), stages: vec![
            Stage { flow_id: fid(&after), who: Who::Chosen, profile_ids: vec![ids[0].clone()], ..Default::default() }] }).unwrap();
        let s = core.save_schedule(Schedule { plan_id: Some(small.id.clone()), rule: Rule::Every { minutes: 30 }, enabled: true, missed: Missed::Skip,
                                             spread_minutes: 10, ..Default::default() }).unwrap();
        let next = s.next.unwrap() - chrono::Utc::now();
        assert!(next >= chrono::Duration::minutes(29) && next <= chrono::Duration::minutes(41), "every 30 spread 10: {next}");
        let set_next = |mins: i64, missed: Missed| {
            let mut cur = core.schedules().unwrap().into_iter().find(|x| x.id == s.id).unwrap();
            cur.next = Some(chrono::Utc::now() - chrono::Duration::minutes(mins));
            cur.missed = missed;
            core.with_db(|c| automation::save_schedule(c, cur)).unwrap();
        };
        set_next(60, Missed::Skip);
        core.automation_tick().await;
        let cur = core.schedules().unwrap().into_iter().find(|x| x.id == s.id).unwrap();
        assert!(cur.note.as_deref().unwrap_or("").starts_with("Skipped the run due"), "{:?}", cur.note);
        assert!(cur.last_run.is_none() && cur.next.unwrap() > chrono::Utc::now());
        assert!(core.plan_runs(Some(&small.id)).unwrap().is_empty());
        set_next(60, Missed::Run);
        core.automation_tick().await;
        let runs = core.plan_runs(Some(&small.id)).unwrap();
        assert_eq!(runs.len(), 1, "run when Masq can");
        assert_eq!(runs[0].trigger, "schedule");
        let r = plan_done(&core, &runs[0].id).await;
        assert_eq!(r.status, "done", "{:?}", r.note);
        core.delete_plan(&small.id).unwrap();
        assert!(core.schedules().unwrap().iter().all(|x| x.id != s.id), "a plan's schedules go with it");
        core.sup.stop_all().await;
    }

    /// Both AliasMode engines launch while every license key is taken, since they hold none.
    /// `MASQ_E2E_ENGINES=<dir with the engines installed> cargo test -- --ignored aliasmode_e2e --nocapture`
    #[cfg(unix)] // makes a symlink
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn aliasmode_e2e() {
        let engines = std::env::var("MASQ_E2E_ENGINES").expect("set MASQ_E2E_ENGINES");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        std::os::unix::fs::symlink(&engines, paths.engines()).unwrap(); // reuse the downloads
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mut s = core.settings().unwrap();
        s.license_keys = vec!["cb_00000000000000000000000000000001".into()];
        core.save_settings(s.clone()).await.unwrap();
        let _held = core.keys.lease(&s.license_keys, "someone else").unwrap(); // every key is in use

        let cloak = core.create(ProfileFields { name: "Cloak".into(), ..Default::default() }).unwrap();
        let err = core.start(&cloak.id).await.expect_err("CloakBrowser needs a free key").to_string();
        assert!(err.contains("in use"), "{err}");

        let mut ids = Vec::new();
        for engine in [profiles::ENGINE_CHROMIUM, profiles::ENGINE_FIREFOX] {
            let p = core.create(ProfileFields {
                name: engine.into(), engine: engine.into(), geoip: false, timezone: "Asia/Tokyo".into(), locale: "ja-JP".into(),
                start_urls: vec!["https://example.com".into()], ..Default::default()
            }).unwrap();
            let info = core.start(&p.id).await.unwrap_or_else(|e| panic!("{engine} launches without a key: {e}"));
            println!("{engine}: {:?} key={:?} cdp={:?}", info.status, info.license_key, info.cdp_ws.is_some());
            assert_eq!(info.status, runner::Status::Running);
            assert!(info.license_key.is_none());
            ids.push(p.id);
        }
        core.sup.stop_all().await;
        // A stopped Firefox profile's cookies are read by a short headless launch.
        let out = core.cookies(&ids[1], "cookies_export", json!({ "format": "json" })).await.unwrap();
        println!("firefox cookies after stop: {} bytes", out.as_str().map(str::len).unwrap_or(0));
        assert!(out.is_string());
        // Sync opens both again, Firefox as the main window and Chromium following it, and ends with both still open.
        let errors = core.sync_start(ids[1].clone(), vec![ids[0].clone()]).await.unwrap();
        assert!(errors.is_empty(), "{errors:?}");
        let state = core.sup.sync_state().expect("a sync is running");
        assert_eq!(state.leader, ids[1]);
        assert_eq!(state.followers.iter().map(|f| f.id.clone()).collect::<Vec<_>>(), vec![ids[0].clone()]);
        core.sync_stop().await;
        assert!(core.sup.sync_state().is_none() && core.sup.is_active(&ids[0]) && core.sup.is_active(&ids[1]));
        core.sup.stop_all().await;
    }

    /// A profile check and a pool check through the whole stack, all in hidden browsers and short processes, on this
    /// computer's own connection: `MASQ_E2E_ENGINES=~/Library/Application\ Support/Masq/engines cargo test -- --ignored
    /// check_and_pool_e2e --nocapture`
    #[cfg(unix)] // makes a symlink
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn check_and_pool_e2e() {
        let engines = std::env::var("MASQ_E2E_ENGINES").expect("set MASQ_E2E_ENGINES");
        let tmp = tempfile::tempdir().unwrap();
        let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
        std::fs::create_dir_all(&paths.root).unwrap();
        std::os::unix::fs::symlink(&engines, paths.engines()).unwrap();
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();

        // Set to Tokyo by hand, browsing from wherever this computer is: the time zone doesn't fit the IP.
        let p = core.create(ProfileFields {
            name: "Tokyo".into(), engine: profiles::ENGINE_CHROMIUM.into(), geoip: false, timezone: "Asia/Tokyo".into(), locale: "ja-JP".into(),
            ..Default::default()
        }).unwrap();
        let got = core.profile_check(&p.id).await.unwrap();
        let states: Vec<(String, String)> = got["checks"].as_array().unwrap().iter()
            .map(|c| (c["key"].as_str().unwrap().to_string(), c["state"].as_str().unwrap().to_string())).collect();
        println!("{states:?}");
        assert_eq!(states.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["proxy", "ip", "timezone", "language", "webrtc", "dns"]);
        assert_eq!(states[0].1, "warn", "no proxy");
        assert_eq!(states[2].1, "bad", "Tokyo time on a non-Japanese IP");
        assert!(!p.user_data_dir.is_empty() && !std::path::Path::new(&p.user_data_dir).exists(), "the profile's own folder isn't made or touched");

        // A proxy that doesn't answer: the check stops at it, and the pool says so.
        let dead = "socks5://u:p@127.0.0.1:9";
        core.update(&p.id, ProfileFields { proxy: dead.into(), ..core.get(&p.id).unwrap().fields }).unwrap();
        let got = core.profile_check(&p.id).await.unwrap();
        assert_eq!(got["checks"].as_array().unwrap().len(), 1);
        assert_eq!(got["checks"][0]["state"], "bad");
        let added = core.proxies_add(&[dead.into()]).unwrap();
        assert_eq!(core.proxies_check(added.added.clone()).await.unwrap(), 0);
        let pool = core.proxy_pool().unwrap();
        assert_eq!(pool[0].used_by, vec![p.id.clone()]);
        let check = pool[0].proxy.check.clone().unwrap();
        assert!(!check.ok && check.error.as_deref().is_some_and(|e| e.contains("127.0.0.1:9") && !e.contains("u:p")), "{check:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_taken_api_port_is_remembered_and_nothing_starts_once_masq_is_closing() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        assert!(core.run_stop("no-such-run").await.unwrap_err().downcast_ref::<crate::db::Missing>().is_some(), "not found, rather than finished");

        // The API's port in use by another program when Masq starts: `info` has it to tell, until the API is up.
        let taken = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut s = core.settings().unwrap();
        (s.api_enabled, s.api_port) = (true, taken.local_addr().unwrap().port());
        core.with_db(|c| profiles::save_settings(c, &s)).unwrap();
        assert!(core.restart_api().await.is_err());
        assert!(core.api_error.lock().unwrap().as_deref().is_some_and(|e| e.contains("could not use port")));
        drop(taken);
        core.restart_api().await.unwrap();
        assert!(core.api_error.lock().unwrap().is_none());

        core.begin_quit();
        assert!(core.start(&p.id).await.unwrap_err().to_string().contains("closing"));
        let run = crate::runs::RunRequest { flow: Some(json!({ "name": "F", "steps": [] })), profile_ids: vec![p.id.clone()], ..Default::default() };
        assert!(core.run_start(run).await.unwrap_err().to_string().contains("closing"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_warmup_session_runs_only_on_the_warmup_as_it_is_now() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "W".into(), ..Default::default() }).unwrap();
        let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {},
            "sessions": [{"at": chrono::Utc::now() + chrono::Duration::days(1), "minutes": 10}]});
        core.with_db(|c| warmup::save(c, &Warmup::from_plan(&p.id, 14, false, vec![], &[], &plan).unwrap())).unwrap();
        let read = || core.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap();

        // A session chosen from an older copy: one the warm-up no longer has, or of a warm-up paused since.
        core.warmup_session(&p.id, 99).await;
        core.warmup_pause(&p.id).unwrap();
        core.warmup_session(&p.id, 0).await;
        assert_eq!((read().state, read().sessions[0].state), (warmup::State::Paused, SessionState::Pending));
        assert!(!core.sup.is_active(&p.id), "nothing was opened");

        // Opened by the person since the scheduler looked: the session waits, and their browser is left alone.
        core.warmup_resume(&p.id).unwrap();
        {
            let _starting = core.begin_launch(&p.id, "taken").unwrap();
            core.warmup_session(&p.id, 0).await;
        }
        let s = read().sessions[0].clone();
        assert_eq!((s.state, s.note.as_deref()), (SessionState::Pending, Some("postponed: the profile was open")));
        assert!(s.retry_at.is_some());
        core.warmup_pause(&p.id).unwrap();

        // The scheduler leaves a paused warm-up as it is, and counts a session nothing is running as interrupted.
        core.update_warmup(&p.id, |w| { w.sessions[0].state = SessionState::Running; Ok(()) }).unwrap();
        core.warmup_tick().await;
        assert_eq!(read().sessions[0].state, SessionState::Running);
        core.warmup_resume(&p.id).unwrap();
        core.warmup_tick().await;
        assert_eq!(read().sessions[0].state, SessionState::Failed);

        // A session's place is given up however it ends.
        core.warming.lock().unwrap().insert(p.id.clone());
        drop(InSession(core.clone(), p.id.clone()));
        assert!(core.busy_with(&p.id).is_none());
    }

    /// One real warm-up session through scheduler, key pool, runner and browser, then the
    /// IP-change pause. `MASQ_E2E_KEY=… MASQ_E2E_PROXY=… cargo test -- --ignored warmup_e2e --nocapture`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn warmup_e2e() {
        let key = std::env::var("MASQ_E2E_KEY").expect("set MASQ_E2E_KEY");
        let proxy = std::env::var("MASQ_E2E_PROXY").unwrap_or_default();
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mut s = core.settings().unwrap();
        s.license_keys = vec![key];
        core.save_settings(s).await.unwrap();
        let p = core.create(ProfileFields { name: "W".into(), proxy, capture_preview: false, humanize: false, ..Default::default() }).unwrap();

        let errors = core.warmup_start(std::slice::from_ref(&p.id), 3, false, vec![], vec![], None).await;
        assert!(errors.is_empty(), "{errors:?}");
        let w = core.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap();
        println!("planned: {} sessions, {} {} ip={:?}", w.sessions.len(), w.timezone, w.locale, w.ip);
        core.update_warmup(&p.id, |w| { w.sessions[0].minutes = 3.0; Ok(()) }).unwrap();
        core.warmup_run_now(&p.id).unwrap();

        core.warmup_tick().await;
        assert!(core.warming.lock().unwrap().contains(&p.id), "session should have started");
        while core.warming.lock().unwrap().contains(&p.id) {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
        let w = core.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap();
        println!("session 1: {:?} ({:?}); log entries: {}; visited: {}", w.sessions[0].state, w.sessions[0].note, w.log.len(), w.visited.len());
        for e in &w.log { println!("   {} {} {}", e["kind"], e["title"].as_str().or(e["detail"].as_str()).unwrap_or(""), e["url"].as_str().unwrap_or("")); }
        assert_eq!(w.sessions[0].state, SessionState::Done);
        assert!(!w.visited.is_empty());
        assert!(!core.sup.is_active(&p.id), "browser closes after the session");

        // With Keep going on a new IP off, a different exit IP must pause the warm-up instead of browsing.
        core.update_warmup(&p.id, |w| { w.ip = Some("203.0.113.7".into()); w.follow_ip = false; Ok(()) }).unwrap();
        core.warmup_run_now(&p.id).unwrap();
        core.warmup_tick().await;
        while core.warming.lock().unwrap().contains(&p.id) {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        }
        let w = core.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap();
        println!("after IP change: {:?}: {:?}", w.state, w.reason);
        assert_eq!(w.state, warmup::State::Paused);
        assert!(w.reason.unwrap().contains("exit IP"));
        // Resume takes the new IP on.
        let seen = w.new_ip.clone().expect("the new IP is kept for Resume");
        let w = core.warmup_resume(&p.id).unwrap();
        assert_eq!((w.state, w.ip.as_deref()), (warmup::State::Active, Some(seen.as_str())));
    }

}

