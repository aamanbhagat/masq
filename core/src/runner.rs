//! Spawns and supervises one Python runner per running profile (JSON-lines over stdio).
use crate::keys::{mask, Lease};
use crate::profiles::{Profile, Settings};
use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, watch};

/// How long a starting browser may go without a word. Each progress report (a first launch downloading its
/// engine) starts the wait again, so a slow download isn't cut off.
const READY_TIMEOUT: Duration = Duration::from_secs(300);
const STOP_TIMEOUT: Duration = Duration::from_secs(15);
/// How long every browser together gets to close when Masq quits.
const QUIT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the ones that didn't close in that time get to end once they are told to.
const QUIT_LATE: Duration = Duration::from_secs(5);
/// The longest closing every browser takes at quit.
#[cfg(test)]
pub(crate) const QUIT_WORST: Duration = Duration::from_secs(QUIT_TIMEOUT.as_secs() + QUIT_LATE.as_secs());
const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);
const ONESHOT_TIMEOUT: Duration = Duration::from_secs(180);
/// Downloading an engine (~150 MB) on a slow connection.
pub const INSTALL_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// Setup's downloads together (the AliasMode engines are about 300 MB, Clearcote about 800 MB) on a slow connection.
/// An AliasMode download cut off here carries on where it stopped the next time.
pub const SETUP_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
const DEV_RUNNER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../runner/runner.py");

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Starting,
    Running,
    Stopping,
    Stopped,
    Error,
}

#[derive(Serialize, Clone, Debug)]
pub struct StatusInfo {
    pub id: String,
    pub status: Status,
    pub cdp_ws: Option<String>,
    pub cdp_http: Option<String>,
    pub error: Option<String>,
    /// Masked license key this browser is using, if keys are configured.
    pub license_key: Option<String>,
    /// What a starting browser is doing, such as downloading its engine.
    pub progress: Option<String>,
}

impl StatusInfo {
    fn stopped(id: &str, error: Option<String>) -> Self {
        StatusInfo {
            id: id.into(),
            status: if error.is_some() { Status::Error } else { Status::Stopped },
            cdp_ws: None,
            cdp_http: None,
            error,
            license_key: None,
            progress: None,
        }
    }
}

type Reply = std::result::Result<Value, String>;
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

/// Why a runner is killed rather than asked to stop.
#[derive(Clone, Copy, PartialEq)]
enum Kill {
    /// It was asked to stop and didn't in time, or was stopped while still starting: that is no error.
    Stopped,
    /// It never said it was ready.
    NeverReady,
}

struct Proc {
    info: StatusInfo,
    stdin: mpsc::UnboundedSender<String>,
    pending: Pending,
    alive: watch::Receiver<bool>,
    kill: Option<oneshot::Sender<Kill>>,
    /// Held for the browser's lifetime; dropping the Proc returns the key to the pool.
    _lease: Option<Lease>,
}

pub type Emit = Arc<dyn Fn(&StatusInfo) + Send + Sync>;

/// One synchronized group: everything you do in `leader` is replayed in the active followers.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SyncState {
    pub leader: String,
    pub followers: Vec<SyncFollower>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SyncFollower {
    pub id: String,
    /// false: paused for this profile; it can be used on its own meanwhile.
    pub active: bool,
}

impl SyncState {
    /// Who receives an action captured in profile `from`.
    pub fn targets(&self, from: &str) -> Vec<String> {
        if from != self.leader {
            return Vec::new();
        }
        self.followers.iter().filter(|f| f.active).map(|f| f.id.clone()).collect()
    }
}

/// A profile closed: the group ends if it was the main one or the last follower.
/// Returns whether the group changed.
pub fn sync_drop(state: &mut Option<SyncState>, id: &str) -> bool {
    let Some(s) = state.as_mut() else { return false };
    if s.leader == id {
        *state = None;
        return true;
    }
    let before = s.followers.len();
    s.followers.retain(|f| f.id != id);
    if s.followers.is_empty() {
        *state = None;
        return true;
    }
    s.followers.len() != before
}

pub type SyncEmit = Arc<dyn Fn(Option<&SyncState>) + Send + Sync>;
/// Where a runner's streamed events (a flow's steps, recorded steps) go: (profile id, event).
pub type RunnerEvents = mpsc::UnboundedSender<(String, Value)>;

/// Why a browser is being opened.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Purpose {
    /// The person opened it.
    User,
    /// A warm-up session, which always uses the engine's human-like input.
    Warmup,
    /// A flow: its window stays out of the way, and Masq's own input drives it.
    Flow,
}

pub struct Supervisor {
    procs: Arc<Mutex<HashMap<String, Proc>>>,
    next_id: AtomicU64,
    emit: Emit,
    sync: Arc<Mutex<Option<SyncState>>>,
    on_sync: SyncEmit,
    /// Where the AliasMode engines are installed.
    engines_dir: PathBuf,
    events: RunnerEvents,
}

/// The bundled runner. The app's shell says where it put it (`MASQ_RUNNER`: Windows and Linux keep it among the
/// app's resources); otherwise it is `Contents/Resources/masq-runner/masq-runner` inside a Mac .app.
fn bundled_runner() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("MASQ_RUNNER").map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    let exe = std::env::current_exe().ok()?;
    let bin = exe.parent()?.parent()?.join("Resources/masq-runner/masq-runner");
    bin.is_file().then_some(bin)
}

/// `engines_dir` tells the runner where the AliasMode engines and an updated CloakBrowser wrapper live.
fn runner_command(settings: &Settings, engines_dir: &Path, args: &[&str]) -> Result<Command> {
    let mut cmd = match bundled_runner() {
        Some(bin) => Command::new(bin),
        None => {
            // No bundled runner: a development build runs the source. An installed copy that lost its runner has no
            // such file (the path is the build machine's) and says so, instead of a Python error nobody can act on.
            if !Path::new(DEV_RUNNER).is_file() {
                bail!("Masq's browser runner is missing. Install Masq again.");
            }
            let python = match settings.python_path.trim() {
                // "python3" is the setting's default; Python's own Windows installer has no program of that name.
                "" | "python3" if cfg!(windows) => "python",
                "" => "python3",
                p => p,
            };
            let mut c = Command::new(python);
            c.arg(DEV_RUNNER);
            c
        }
    };
    cmd.args(args).env("MASQ_ENGINES_DIR", engines_dir).stdin(Stdio::piped()).stdout(Stdio::piped());
    // The runner is a console program; on Windows it would otherwise open a console window of its own.
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    Ok(cmd)
}

/// A runner.log past this size starts again, with the one before it kept beside it as runner.old.log.
const LOG_LIMIT: u64 = 4 * 1024 * 1024;

fn log_file(state_dir: &Path) -> Stdio {
    let log = state_dir.join("runner.log");
    if std::fs::metadata(&log).is_ok_and(|m| m.len() > LOG_LIMIT) {
        let _ = std::fs::rename(&log, state_dir.join("runner.old.log"));
    }
    std::fs::create_dir_all(state_dir)
        .ok()
        .and_then(|_| std::fs::OpenOptions::new().create(true).append(true).open(log).ok())
        .map(Stdio::from)
        .unwrap_or_else(Stdio::null)
}

/// Settings sent to the runner. `key` is the key leased for this launch: a CloakBrowser key (empty
/// means the wrapper's own lookup, ~/.cloakbrowser/license.key or CLOAKBROWSER_LICENSE_KEY), or a
/// Clearcote key when `clearcote` is set.
pub fn settings_payload(s: &Settings, key: Option<&str>, clearcote: bool) -> Value {
    json!({
        "license_key": if clearcote { "" } else { key.unwrap_or("") },
        "license_keys": s.license_keys, "release_channel": s.release_channel,
        "clearcote_key": if clearcote { key.unwrap_or("") } else { "" },
        "clearcote_keys": s.clearcote_keys,
    })
}

/// Why a browser didn't start. `code` is set when its license key was the reason:
/// `key_busy` (no seat free on it right now) or `key_invalid`.
#[derive(Debug)]
pub struct LaunchFailure {
    pub message: String,
    pub code: Option<String>,
}

impl std::fmt::Display for LaunchFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for LaunchFailure {}

impl Supervisor {
    pub fn new(emit: Emit, on_sync: SyncEmit, engines_dir: PathBuf, events: RunnerEvents) -> Self {
        Supervisor { procs: Default::default(), next_id: AtomicU64::new(1), emit, sync: Default::default(), on_sync, engines_dir, events }
    }

    pub fn sync_state(&self) -> Option<SyncState> {
        self.sync.lock().unwrap().clone()
    }

    pub fn sync_set(&self, state: Option<SyncState>) {
        *self.sync.lock().unwrap() = state;
        (self.on_sync)(self.sync.lock().unwrap().as_ref());
    }

    /// Pauses or resumes mirroring into one follower.
    pub fn sync_toggle(&self, id: &str, active: bool) -> Result<()> {
        {
            let mut g = self.sync.lock().unwrap();
            let s = g.as_mut().ok_or_else(|| anyhow!("Nothing is synchronized"))?;
            let f = s.followers.iter_mut().find(|f| f.id == id).ok_or_else(|| anyhow!("That profile isn't in the sync"))?;
            f.active = active;
        }
        (self.on_sync)(self.sync.lock().unwrap().as_ref());
        Ok(())
    }

    pub fn status(&self, id: &str) -> StatusInfo {
        self.procs.lock().unwrap().get(id).map(|p| p.info.clone()).unwrap_or_else(|| StatusInfo::stopped(id, None))
    }

    /// The profiles' browsers (a phone's or a cloud browser's flow runner isn't one).
    pub fn statuses(&self) -> Vec<StatusInfo> {
        self.procs.lock().unwrap().iter().filter(|(id, _)| !is_remote(id)).map(|(_, p)| p.info.clone()).collect()
    }

    pub fn is_active(&self, id: &str) -> bool {
        self.procs.lock().unwrap().contains_key(id)
    }

    pub fn running_ids(&self) -> Vec<String> {
        self.procs.lock().unwrap().keys().cloned().collect()
    }

    fn set_status(&self, id: &str, f: impl FnOnce(&mut StatusInfo)) {
        let mut procs = self.procs.lock().unwrap();
        let Some(p) = procs.get_mut(id) else { return };
        f(&mut p.info);
        // Told while it is still held here: a browser that ends by itself right now is told of after this, not before.
        (self.emit)(&p.info);
    }

    /// The profile's browser if it is open; an error while it is starting or closing; None when there is none.
    pub fn open_or_busy(&self, id: &str) -> Result<Option<StatusInfo>> {
        let Some(info) = self.procs.lock().unwrap().get(id).map(|p| p.info.clone()) else { return Ok(None) };
        match info.status {
            Status::Running => Ok(Some(info)),
            Status::Starting => bail!("This profile is already starting"),
            _ => bail!("This profile is still closing. Try again in a moment."),
        }
    }

    /// Launches the profile and waits until the browser is up.
    pub async fn start(&self, profile: &Profile, settings: &Settings, lease: Option<Lease>, state_dir: PathBuf, cdp: bool, purpose: Purpose, passkeys: Value) -> Result<StatusInfo> {
        if let Some(info) = self.open_or_busy(&profile.id)? {
            return Ok(info);
        }
        let config = json!({
            "profile": profile,
            "settings": settings_payload(settings, lease.as_ref().map(|l| l.key()), profile.fields.engine == crate::profiles::ENGINE_CLEARCOTE),
            "state_dir": state_dir,
            "cdp": cdp,
            "warmup": purpose == Purpose::Warmup,
            "automation": purpose == Purpose::Flow,
            // Only in a browser the person opened: warm-up never solves, and a flow has its own setting.
            "captcha_watch": if purpose == Purpose::User { crate::captcha::watch(settings) } else { Value::Null },
            "passkeys": passkeys,
            "engines_dir": self.engines_dir,
        });
        self.spawn(&profile.id, "launch", config, settings, lease, state_dir).await
    }

    /// A runner for flows on something that isn't a profile's own browser, with `id` its run id: `mode` "phone" for a
    /// Mobilerun phone ("phone:<id>", `config` carries the phone and the key: runner.py `run_phone`), "cloud" for a
    /// cloud browser ("cloud:<id>", `config` carries the core's relay to it: runner.py `run_cloud`).
    pub async fn start_remote(&self, id: &str, mode: &str, settings: &Settings, config: Value, state_dir: PathBuf) -> Result<StatusInfo> {
        if let Some(info) = self.open_or_busy(id)? {
            return Ok(info);
        }
        self.spawn(id, mode, config, settings, None, state_dir).await
    }

    /// Starts `runner <mode>` with `config` and waits until it says it is ready.
    async fn spawn(&self, id: &str, mode: &str, config: Value, settings: &Settings, lease: Option<Lease>, state_dir: PathBuf) -> Result<StatusInfo> {
        let id = id.to_string();
        let mut child = runner_command(settings, &self.engines_dir, &[mode])?
            .stderr(log_file(&state_dir))
            .spawn()
            .context("Could not start the browser runner (is Python with cloakbrowser installed?)")?;
        let mut child_stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        stdin_tx.send(config.to_string()).ok();
        tokio::spawn(async move {
            while let Some(line) = stdin_rx.recv().await {
                if child_stdin.write_all(format!("{line}\n").as_bytes()).await.is_err() {
                    break;
                }
                let _ = child_stdin.flush().await;
            }
            // Dropping stdin tells the runner to shut down.
        });

        let (alive_tx, alive_rx) = watch::channel(true);
        let (kill_tx, mut kill_rx) = oneshot::channel::<Kill>();
        let (ready_tx, mut ready_rx) = oneshot::channel::<std::result::Result<(), LaunchFailure>>();
        let (progress_tx, mut progress_rx) = watch::channel(());
        let pending: Pending = Default::default();
        let info = StatusInfo {
            status: Status::Starting,
            license_key: lease.as_ref().map(|l| mask(l.key())),
            ..StatusInfo::stopped(&id, None)
        };
        self.procs.lock().unwrap().insert(
            id.clone(),
            Proc { info: info.clone(), stdin: stdin_tx, pending: pending.clone(), alive: alive_rx, kill: Some(kill_tx), _lease: lease },
        );
        (self.emit)(&info);

        // Monitor: reads events until the runner exits, then cleans up.
        let procs = self.procs.clone();
        let emit = self.emit.clone();
        let sync = self.sync.clone();
        let on_sync = self.on_sync.clone();
        let events = self.events.clone();
        let mid = id.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let mut ready_tx = Some(ready_tx);
            let mut last_error: Option<String> = None;
            let mut last_code: Option<String> = None;
            // A runner that ends by itself says "closed" first; one that goes without it crashed or was killed.
            let (mut closed, mut killed) = (false, None::<Kill>);
            loop {
                tokio::select! {
                    line = lines.next_line() => {
                        let Ok(Some(line)) = line else { break };
                        let Ok(ev) = serde_json::from_str::<Value>(&line) else { continue };
                        match ev["event"].as_str() {
                            Some("ready") => {
                                let info = {
                                    let mut map = procs.lock().unwrap();
                                    map.get_mut(&mid).map(|p| {
                                        if p.info.status == Status::Starting {
                                            p.info.status = Status::Running; // not when a stop was asked for meanwhile
                                        }
                                        p.info.progress = None;
                                        p.info.cdp_ws = ev["cdp_ws"].as_str().map(String::from);
                                        p.info.cdp_http = ev["cdp_http"].as_str().map(String::from);
                                        p.info.clone()
                                    })
                                };
                                if let Some(info) = info { emit(&info); }
                                if let Some(tx) = ready_tx.take() { let _ = tx.send(Ok(())); }
                            }
                            Some("reply") => {
                                let rid = ev["id"].as_u64().unwrap_or(0);
                                if let Some(tx) = pending.lock().unwrap().remove(&rid) {
                                    let reply = if ev["ok"].as_bool() == Some(true) {
                                        Ok(ev["data"].clone())
                                    } else {
                                        Err(ev["error"].as_str().unwrap_or("runner error").to_string())
                                    };
                                    let _ = tx.send(reply);
                                }
                            }
                            Some("sync") => {
                                // Captured input from the main profile: forward it as-is, in order.
                                let targets = sync.lock().unwrap().as_ref().map(|s| s.targets(&mid)).unwrap_or_default();
                                if !targets.is_empty() {
                                    let line = json!({ "cmd": "sync_apply", "action": ev["action"] }).to_string();
                                    let map = procs.lock().unwrap();
                                    for t in targets {
                                        if let Some(p) = map.get(&t) {
                                            let _ = p.stdin.send(line.clone());
                                        }
                                    }
                                }
                            }
                            Some("flow") | Some("record") | Some("captcha") | Some("signup") | Some("ask") => {
                                let _ = events.send((mid.clone(), ev));
                            }
                            Some("progress") => {
                                let _ = progress_tx.send(());
                                let info = {
                                    let mut map = procs.lock().unwrap();
                                    map.get_mut(&mid).map(|p| {
                                        p.info.progress = ev["message"].as_str().map(String::from);
                                        p.info.clone()
                                    })
                                };
                                if let Some(info) = info { emit(&info); }
                            }
                            Some("error") => {
                                last_error = ev["message"].as_str().map(String::from);
                                last_code = ev["code"].as_str().map(String::from);
                            }
                            Some("closed") => closed = true,
                            _ => {}
                        }
                    }
                    why = &mut kill_rx => { killed = Some(why.unwrap_or(Kill::Stopped)); let _ = child.start_kill(); break; }
                }
            }
            let status = child.wait().await;
            if killed == Some(Kill::Stopped) {
                // The person stopped it (while it was starting, or it was slow to close): stopped, not failed.
                last_error = None;
            } else if killed == Some(Kill::NeverReady) {
                last_error = Some("Timed out waiting for the browser to start".into());
            } else if last_error.is_none() && ready_tx.is_some() {
                last_error = Some(match status {
                    Ok(s) => format!("Browser exited before it was ready ({s}). See runner.log."),
                    Err(e) => e.to_string(),
                });
            } else if last_error.is_none() && !closed {
                last_error = Some(match status {
                    Ok(s) => format!("The browser stopped unexpectedly ({s}). See runner.log."),
                    Err(e) => e.to_string(),
                });
            }
            let msg = last_error.clone().unwrap_or_else(|| if ready_tx.is_some() { "Stopped while starting" } else { "Browser closed" }.into());
            procs.lock().unwrap().remove(&mid);
            let (changed, ended) = {
                let mut g = sync.lock().unwrap();
                let before = g.clone();
                let changed = sync_drop(&mut g, &mid);
                (changed, before.filter(|_| g.is_none()))
            };
            if let Some(group) = ended {
                // The group ended with this profile: the ones still open stop capturing and replaying.
                let map = procs.lock().unwrap();
                let lines = std::iter::once((group.leader.clone(), json!({ "id": 0, "cmd": "sync_capture", "on": false })))
                    .chain(group.followers.iter().map(|f| (f.id.clone(), json!({ "id": 0, "cmd": "sync_release" }))));
                for (id, line) in lines.filter(|(id, _)| *id != mid) {
                    if let Some(p) = map.get(&id) {
                        let _ = p.stdin.send(line.to_string());
                    }
                }
            }
            if changed {
                on_sync(sync.lock().unwrap().as_ref());
            }
            emit(&StatusInfo::stopped(&mid, last_error));
            // Whoever waits for the end is told last: they may start it again at once (the next license key, a flow
            // opening it afresh), and must find nothing of this one, nor have its "stopped" arrive over their own.
            if let Some(tx) = ready_tx.take() { let _ = tx.send(Err(LaunchFailure { message: msg.clone(), code: last_code })); }
            for (_, tx) in pending.lock().unwrap().drain() { let _ = tx.send(Err(msg.clone())); }
            let _ = alive_tx.send(false);
        });

        let ready = async {
            loop {
                tokio::select! {
                    r = &mut ready_rx => return Some(r),
                    moved = progress_rx.changed() => if moved.is_err() {
                        return tokio::time::timeout(READY_TIMEOUT, &mut ready_rx).await.ok();
                    },
                    _ = tokio::time::sleep(READY_TIMEOUT) => return None,
                }
            }
        };
        match ready.await {
            Some(Ok(Ok(_))) => Ok(self.status(&id)),
            Some(Ok(Err(e))) => Err(anyhow::Error::new(e)),
            Some(Err(_)) => Err(anyhow!("Runner exited unexpectedly")),
            None => {
                self.kill(&id, Kill::NeverReady);
                Err(anyhow!("Timed out waiting for the browser to start"))
            }
        }
    }

    fn kill(&self, id: &str, why: Kill) {
        if let Some(tx) = self.procs.lock().unwrap().get_mut(id).and_then(|p| p.kill.take()) {
            let _ = tx.send(why);
        }
    }

    /// Graceful stop (saves tabs + preview), force-killed after a timeout.
    pub async fn stop(&self, id: &str) -> Result<()> {
        self.stop_many(&[id.to_string()]).await;
        Ok(())
    }

    /// Asks every runner to stop at once, then waits for each (killing stragglers).
    pub async fn stop_many(&self, ids: &[String]) {
        self.stop_within(ids, STOP_TIMEOUT).await;
    }

    /// `patience` is for all of them together, not each: they were asked at the same moment.
    async fn stop_within(&self, ids: &[String], patience: Duration) {
        let alive: Vec<(String, watch::Receiver<bool>, bool)> = {
            let procs = self.procs.lock().unwrap();
            ids.iter().filter_map(|id| procs.get(id).map(|p| (id.clone(), p.alive.clone(), p.info.status == Status::Starting))).collect()
        };
        for (id, _, starting) in &alive {
            self.set_status(id, |i| i.status = Status::Stopping);
            if *starting {
                // A runner reads its commands only once the browser is up: one still starting (a slow proxy, an
                // engine download) would not hear "stop" for a long while, so it is ended now.
                self.kill(id, Kill::Stopped);
            } else {
                let _ = self.send(id, json!({ "cmd": "stop" }));
            }
        }
        let deadline = tokio::time::Instant::now() + patience;
        let mut late = Vec::new();
        for (id, mut a, _) in alive {
            if tokio::time::timeout_at(deadline, a.wait_for(|v| !*v)).await.is_err() {
                self.kill(&id, Kill::Stopped);
                late.push(a);
            }
        }
        let deadline = tokio::time::Instant::now() + QUIT_LATE;
        for mut a in late {
            let _ = tokio::time::timeout_at(deadline, a.wait_for(|v| !*v)).await;
        }
    }

    /// Stop All: every open browser, with the patience any stop has. A flow running on a phone or a cloud browser goes on.
    pub async fn stop_all(&self) {
        let ids: Vec<String> = self.running_ids().into_iter().filter(|id| !is_remote(id)).collect();
        self.stop_many(&ids).await;
    }

    /// At quit. The app's shell ends the core some seconds after closing its input (`QUIT_PATIENCE` there, which is
    /// longer than this takes at its worst), so browsers that don't close by themselves in less are ended here,
    /// where their runners can still be reached.
    pub async fn quit(&self) {
        self.stop_within(&self.running_ids(), QUIT_TIMEOUT).await;
    }

    fn send(&self, id: &str, mut msg: Value) -> Result<oneshot::Receiver<Reply>> {
        let rid = self.next_id.fetch_add(1, Ordering::Relaxed);
        msg["id"] = json!(rid);
        let procs = self.procs.lock().unwrap();
        let p = procs.get(id).ok_or_else(|| anyhow!("Profile is not running"))?;
        let (tx, rx) = oneshot::channel();
        p.pending.lock().unwrap().insert(rid, tx);
        p.stdin.send(msg.to_string()).map_err(|_| anyhow!("Runner is not accepting commands"))?;
        Ok(rx)
    }

    /// Sends a line to a runner without waiting for anything back (the answer to its own `ask`).
    pub fn post(&self, id: &str, msg: Value) -> Result<()> {
        let procs = self.procs.lock().unwrap();
        let p = procs.get(id).ok_or_else(|| anyhow!("Profile is not running"))?;
        p.stdin.send(msg.to_string()).map_err(|_| anyhow!("Runner is not accepting commands"))
    }

    /// Sends a command to a running profile's runner and waits for its reply.
    pub async fn command(&self, id: &str, msg: Value) -> Result<Value> {
        self.command_within(id, msg, COMMAND_TIMEOUT).await
    }

    pub async fn command_within(&self, id: &str, msg: Value, timeout: Duration) -> Result<Value> {
        if self.status(id).status != Status::Running {
            bail!("Profile is not running");
        }
        let rx = self.send(id, msg)?;
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(r)) => r.map_err(|e| anyhow!(e)),
            Ok(Err(_)) => bail!("Runner exited"),
            Err(_) => bail!("Runner did not reply in time"),
        }
    }
}

/// A phone's run id ("phone:<Mobilerun id>"), which stands where a profile id does in runs and runners.
pub fn is_phone(id: &str) -> bool {
    id.starts_with("phone:")
}

/// A cloud browser's run id ("cloud:<Clearcote id>"), likewise.
pub fn is_cloud(id: &str) -> bool {
    id.starts_with("cloud:")
}

/// A runner that drives something other than a profile's own browser: a phone or a cloud browser.
pub fn is_remote(id: &str) -> bool {
    is_phone(id) || is_cloud(id)
}

/// Runs `runner.py oneshot <cmd>` and returns its `data`.
pub async fn oneshot(settings: &Settings, engines_dir: &Path, cmd: &str, payload: Value, log_dir: &Path) -> Result<Value> {
    oneshot_within(settings, engines_dir, cmd, payload, log_dir, ONESHOT_TIMEOUT).await
}

pub async fn oneshot_within(settings: &Settings, engines_dir: &Path, cmd: &str, payload: Value, log_dir: &Path, timeout: Duration) -> Result<Value> {
    oneshot_events(settings, engines_dir, cmd, payload, log_dir, timeout, |_| {}).await
}

/// `oneshot_within` for a job that reports as it goes: each `{"event": …}` line it prints goes to `on_event`
/// as it arrives. The answer is the last line that isn't one.
pub async fn oneshot_events(settings: &Settings, engines_dir: &Path, cmd: &str, payload: Value, log_dir: &Path, timeout: Duration, on_event: impl Fn(Value)) -> Result<Value> {
    let mut child = runner_command(settings, engines_dir, &["oneshot", cmd])?
        .stderr(log_file(log_dir))
        .kill_on_drop(true)
        .spawn()
        .context("Could not start the browser runner (is Python with cloakbrowser installed?)")?;
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(format!("{payload}\n").as_bytes()).await?;
    drop(stdin);
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut answer = None;
    let read = async {
        while let Some(line) = lines.next_line().await? {
            if line.trim().is_empty() {
                continue;
            }
            match serde_json::from_str::<Value>(&line) {
                Ok(v) if v.get("event").is_some() => on_event(v),
                _ => answer = Some(line),
            }
        }
        child.wait().await
    };
    tokio::time::timeout(timeout, read).await.map_err(|_| anyhow!("Runner timed out"))??;
    let v: Value = serde_json::from_str(&answer.ok_or_else(|| anyhow!("Runner returned nothing"))?)?;
    if v["ok"].as_bool() == Some(true) {
        Ok(v["data"].clone())
    } else {
        bail!("{}", v["error"].as_str().unwrap_or("runner error"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group() -> Option<SyncState> {
        Some(SyncState {
            leader: "main".into(),
            followers: vec![SyncFollower { id: "a".into(), active: true }, SyncFollower { id: "b".into(), active: false }],
        })
    }

    #[test]
    fn only_the_main_profile_is_mirrored_and_only_to_active_followers() {
        let s = group().unwrap();
        assert_eq!(s.targets("main"), vec!["a".to_string()]);
        assert!(s.targets("a").is_empty(), "followers never echo back");
    }

    #[test]
    fn closing_profiles_shrinks_or_ends_the_group() {
        let mut s = group();
        assert!(!sync_drop(&mut s, "stranger"));
        assert!(sync_drop(&mut s, "a"));
        assert_eq!(s.as_ref().unwrap().followers.len(), 1);
        assert!(sync_drop(&mut s, "b"));
        assert!(s.is_none(), "no followers left ends the sync");
        let mut s = group();
        assert!(sync_drop(&mut s, "main"));
        assert!(s.is_none(), "closing the main profile ends the sync");
    }
}
