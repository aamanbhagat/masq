//! Running flows: in one profile or many at once, by hand, on a schedule or from the API.
//!
//! A run has one item per profile (or phone, or cloud browser). Each item claims its profile, attaches to the open browser (in a
//! new tab) or opens it, hands the flow to the runner and follows the events it streams back. A
//! limit keeps only so many going at once; a profile whose license key or seat isn't free waits.
use crate::automation::{self, ItemStatus, ProfileData, Rule, Run, RunItem, Schedule};
use crate::core::{Core, Role};
use crate::plans::{GroupMode, Groups};
use crate::runner::{self, Purpose};
use anyhow::{anyhow, bail, Result};
use chrono::{Local, Utc};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

/// A flow may pause for the person for as long as they like, so its command has no real time limit.
const NO_LIMIT: Duration = Duration::from_secs(14 * 24 * 3600);
const KEY_WAIT: Duration = Duration::from_secs(10);
/// How long a profile waits for a free key or seat before its part of the run fails.
const KEY_WAIT_ROUNDS: usize = 720;
/// How long a run waits for a phone to be ready (started, made, rebooted) before its part fails.
const PHONE_WAIT: Duration = Duration::from_secs(8 * 60);
const PHONE_LOOK: Duration = Duration::from_secs(4);

#[derive(Deserialize, Default, Debug, Clone)]
pub struct RunRequest {
    #[serde(default)]
    pub flow_id: Option<String>,
    /// A flow to run as given (the builder's unsaved draft), instead of the saved one.
    #[serde(default)]
    pub flow: Option<Value>,
    #[serde(default)]
    pub profile_ids: Vec<String>,
    /// Mobilerun phones to run the flow on, by their Mobilerun id.
    #[serde(default)]
    pub phone_ids: Vec<String>,
    /// Clearcote cloud browsers to run the flow on, by their Clearcote id. Each must be running already.
    #[serde(default)]
    pub cloud_ids: Vec<String>,
    /// Values for this run, for every profile.
    #[serde(default)]
    pub vars: Map<String, Value>,
    /// Values for this run, per profile.
    #[serde(default)]
    pub rows: HashMap<String, Map<String, Value>>,
    #[serde(default)]
    pub concurrency: Option<usize>,
    #[serde(default)]
    pub from_step: Option<String>,
    /// "step": pause after every step.
    #[serde(default)]
    pub mode: Option<String>,
    /// Leave a browser this run opened open afterwards (the builder does, so you can look).
    #[serde(default)]
    pub keep_open: bool,
    #[serde(default)]
    pub trigger: Option<String>,
    /// Flows not saved yet that this one runs (sub-flows the AI made or changed), by their ids.
    #[serde(default)]
    pub extra_flows: Vec<Value>,
    /// The schedule starting it, so that schedule (and only it) waits for this run to end before its next.
    #[serde(skip)]
    pub schedule_id: Option<String>,
    /// Profiles taken in groups, with waits between (a run plan's stage). Without it, `concurrency` keep going.
    #[serde(default)]
    pub groups: Option<Groups>,
    /// The run plan this run is a stage of.
    #[serde(skip)]
    pub plan_run: Option<String>,
}

struct Shared {
    flow: Value,
    flows: Value,
    req: RunRequest,
    data: HashMap<String, ProfileData>,
    globals: Value,
    /// The Claude key and model for the flow's Ask AI steps; null when it has none (the key goes nowhere it isn't needed).
    ai: Value,
    /// The captcha service, when the flow can solve a captcha (captcha.rs); null otherwise.
    captcha: Value,
}

/// Does a flow, or a flow it may run, have an Ask AI step?
fn uses_ai(flow: &Value, flows: &Value) -> bool {
    fn has(v: &Value) -> bool {
        match v {
            Value::Object(o) => o.get("type").and_then(Value::as_str) == Some("ai") || o.values().any(has),
            Value::Array(a) => a.iter().any(has),
            _ => false,
        }
    }
    has(&flow["steps"]) || flows.as_object().map(|m| m.values().any(|f| has(&f["steps"]))).unwrap_or(false)
}

/// What a runner needs for Ask AI steps, from the settings: the key and the model, or null without a key.
pub(crate) fn ai_config(s: &crate::profiles::Settings) -> Value {
    if s.claude_api_key.trim().is_empty() {
        Value::Null
    } else {
        json!({ "key": s.claude_api_key, "model": s.ai_model })
    }
}

fn item_stopped(i: &mut RunItem) {
    i.status = ItemStatus::Stopped;
    i.note = None;
    i.ended_at = Some(Utc::now());
}

/// Is a profile's browser closed when its part of a run ends? A browser the run opened is, unless the run or
/// the flow says to keep it. A Close the browser step closes it whatever else holds: one that was open before the
/// run, one the run was told to keep.
fn closes_after(asked_to_close: bool, was_open: bool, keep_open: bool) -> bool {
    asked_to_close || (!was_open && !keep_open)
}

impl Core {
    // ----- flows ------------------------------------------------------------

    pub fn flows(&self) -> Result<Vec<Value>> {
        self.with_db(automation::list_flows)
    }

    pub fn save_flow(&self, flow: Value) -> Result<Value> {
        let saved = self.with_db(|c| automation::save_flow(c, flow))?;
        (self.notify)("flows-changed", saved["id"].clone());
        Ok(saved)
    }

    pub fn delete_flow(&self, id: &str) -> Result<()> {
        if self.active.lock().unwrap().values().any(|r| r.flow_id == id) {
            bail!("This flow is running. Stop the run first.");
        }
        self.with_db(|c| automation::delete_flow(c, id))?;
        (self.notify)("flows-changed", json!(id));
        (self.notify)("schedules-changed", Value::Null);
        Ok(())
    }

    /// Every saved flow by id, with `extra` (flows not saved yet, such as sub-flows the AI made) in place of the saved ones.
    fn flow_map(&self, extra: &[Value]) -> Result<Value> {
        let mut map: Map<String, Value> = self.flows()?.into_iter().filter_map(|f| f["id"].as_str().map(String::from).map(|id| (id, f))).collect();
        for f in extra {
            if let Some(id) = f["id"].as_str().filter(|s| !s.is_empty()) {
                map.insert(id.to_string(), f.clone());
            }
        }
        Ok(Value::Object(map))
    }

    /// Problems that would stop the flow from running, each with the step it is in. `extra`: flows not saved yet that
    /// it may run.
    pub async fn flow_check(&self, flow: Value, known: Vec<String>, extra: &[Value]) -> Result<Value> {
        let mut flows = self.flow_map(extra)?;
        if let Some(id) = flow["id"].as_str().filter(|s| !s.is_empty()) {
            flows[id] = flow.clone();
        }
        let s = self.settings()?;
        runner::oneshot(&s, &self.paths.engines(), "flow_check", json!({ "flow": flow, "flows": flows, "known": known }), &self.paths.state).await
    }

    pub fn flow_inputs(&self, flow_id: &str) -> Result<HashMap<String, ProfileData>> {
        self.with_db(|c| automation::flow_data(c, flow_id))
    }

    pub fn save_flow_inputs(&self, flow_id: &str, rows: HashMap<String, Map<String, Value>>) -> Result<()> {
        self.with_db(|c| automation::save_inputs(c, flow_id, &rows))
    }

    // ----- schedules --------------------------------------------------------

    pub fn schedules(&self) -> Result<Vec<Schedule>> {
        self.with_db(automation::list_schedules)
    }

    pub fn save_schedule(&self, mut s: Schedule) -> Result<Schedule> {
        match s.plan_id.as_deref() {
            Some(plan) => {
                self.with_db(|c| crate::plans::get(c, plan))?;
                s.flow_id.clear();
                s.profile_ids.clear();
                s.phone_ids.clear();
            }
            None => {
                self.with_db(|c| automation::get_flow(c, &s.flow_id))?;
            }
        }
        automation::check_rule(&s.rule)?;
        s.next = if s.enabled { automation::next_for(&s, Local::now(), automation::chance()) } else { None };
        if s.enabled && s.next.is_none() {
            bail!("That time has already passed.");
        }
        s.note = None;
        let saved = self.with_db(|c| automation::save_schedule(c, s))?;
        (self.notify)("schedules-changed", Value::Null);
        Ok(saved)
    }

    pub fn delete_schedule(&self, id: &str) -> Result<()> {
        self.with_db(|c| automation::delete_schedule(c, id))?;
        (self.notify)("schedules-changed", Value::Null);
        Ok(())
    }

    /// Called with the warm-up tick: starts whatever a schedule says is due.
    pub async fn automation_tick(self: &Arc<Self>) {
        let now = Utc::now();
        if self.quitting() {
            return; // a schedule due now is found late at the next start, as any is that came due while Masq was closed
        }
        let Ok(all) = self.schedules() else { return };
        for s in all.into_iter().filter(|s| s.enabled && s.next.map(|n| n <= now).unwrap_or(false)) {
            let still_going = self.active.lock().unwrap().values().any(|r| r.schedule_id.as_deref() == Some(s.id.as_str())) || self.plan_going(&s.id);
            let missed = s.missed == automation::Missed::Skip && s.next.map(|n| now - n > automation::MISSED_AFTER).unwrap_or(false);
            let (started, note) = if missed {
                let due = s.next.map(|n| n.with_timezone(&Local).format("%-d %b %H:%M").to_string()).unwrap_or_default();
                (false, Some(format!("Skipped the run due {due}: Masq wasn't open then.")))
            } else if still_going {
                (false, Some("Skipped a run: the one before it was still going.".to_string()))
            } else if let Some(plan) = s.plan_id.as_deref() {
                match self.plan_start(plan, "schedule", Some(s.id.clone())).await {
                    Ok(_) => (true, None),
                    Err(e) => (false, Some(format!("Didn't run: {e:#}"))),
                }
            } else {
                let req = RunRequest {
                    flow_id: Some(s.flow_id.clone()), profile_ids: s.profile_ids.clone(), phone_ids: s.phone_ids.clone(), concurrency: Some(s.concurrency),
                    trigger: Some("schedule".into()), schedule_id: Some(s.id.clone()), ..Default::default()
                };
                match self.run_start(req).await {
                    Ok(_) => (true, None),
                    Err(e) => (false, Some(format!("Didn't run: {e:#}"))),
                }
            };
            // Starting a run takes a moment (the flow is checked first), so this changes only what the tick decided,
            // on the schedule as it is now: one deleted or saved again meanwhile keeps what the person did.
            let _ = self.with_db(|c| {
                let Some(mut cur) = automation::list_schedules(c)?.into_iter().find(|x| x.id == s.id) else { return Ok(()) };
                if started {
                    cur.last_run = Some(now);
                }
                cur.note = note;
                if let Err(e) = automation::check_rule(&cur.rule) {
                    return automation::turn_off(c, cur, &format!("{e:#}"));
                }
                if cur.next == s.next {
                    cur.next = automation::next_for(&cur, Local::now(), automation::chance());
                    if matches!(cur.rule, Rule::Once { .. }) {
                        cur.enabled = false;
                        cur.next = None;
                    }
                }
                automation::save_schedule(c, cur).map(|_| ())
            });
            (self.notify)("schedules-changed", Value::Null);
        }
    }

    // ----- runs -------------------------------------------------------------

    /// Recent runs, newest first, without logs. Runs in progress are shown as they are right now.
    pub fn runs(&self, flow_id: Option<&str>) -> Result<Vec<Value>> {
        let live = self.active.lock().unwrap().clone();
        let stored = self.with_db(|c| automation::list_runs(c, flow_id, 100))?;
        Ok(stored.iter().map(|r| live.get(&r.id).unwrap_or(r).summary()).collect())
    }

    pub fn run(&self, id: &str) -> Result<Run> {
        if let Some(r) = self.active.lock().unwrap().get(id) {
            return Ok(r.clone());
        }
        self.with_db(|c| automation::get_run(c, id))
    }

    fn runs_changed(&self, run_id: &str) {
        (self.notify)("runs-changed", json!(run_id));
    }

    /// Changes one profile's part of a run in progress and tells the UI.
    fn item(&self, run_id: &str, profile_id: &str, f: impl FnOnce(&mut RunItem)) {
        if let Some(i) = self.active.lock().unwrap().get_mut(run_id).and_then(|r| r.item_mut(profile_id)) {
            f(i);
        }
        self.runs_changed(run_id);
    }

    fn stop_asked(&self, run_id: &str) -> bool {
        self.stopping.lock().unwrap().contains(run_id)
    }

    /// Starts a run and returns its id at once; progress arrives as events.
    pub async fn run_start(self: &Arc<Self>, req: RunRequest) -> Result<String> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let flow = match (&req.flow, &req.flow_id) {
            (Some(f), _) => f.clone(),
            (None, Some(id)) => self.with_db(|c| automation::get_flow(c, id))?,
            _ => bail!("Choose a flow to run."),
        };
        let mut ids: Vec<String> = Vec::new();
        for id in &req.profile_ids {
            if !ids.contains(id) {
                ids.push(id.clone());
            }
        }
        let mut phone_ids: Vec<String> = Vec::new();
        for id in &req.phone_ids {
            if !phone_ids.contains(id) {
                phone_ids.push(id.clone());
            }
        }
        let mut cloud_ids: Vec<String> = Vec::new();
        for id in &req.cloud_ids {
            if !cloud_ids.contains(id) {
                cloud_ids.push(id.clone());
            }
        }
        if ids.is_empty() && phone_ids.is_empty() && cloud_ids.is_empty() {
            bail!("Choose at least one profile, phone or cloud browser to run the flow in.");
        }
        let profiles = ids.iter().map(|id| self.get(id)).collect::<Result<Vec<_>>>()?;
        // A phone stands in the run as "phone:<its Mobilerun id>", where a profile's id would.
        let mut items: Vec<RunItem> = profiles.iter().map(|p| RunItem::new(&p.id, &p.fields.name)).collect();
        if !phone_ids.is_empty() {
            // A phone that can't be found now (deleted at Mobilerun since a schedule chose it, or Mobilerun out of
            // reach) still gets its part: that part fails with the reason when it starts (phone_ready), and the
            // profiles and other phones of the run go on.
            let have = self.phones().await.unwrap_or_default();
            for id in &phone_ids {
                crate::phones::path_id(id)?;
                let name = match have.iter().find(|p| &p.id == id) {
                    Some(p) if !p.name.trim().is_empty() => p.name.clone(),
                    Some(_) => "Unnamed phone".into(),
                    None => format!("Phone {}", id.chars().take(8).collect::<String>()),
                };
                items.push(RunItem::new(&format!("phone:{id}"), &name));
                ids.push(format!("phone:{id}"));
            }
        }
        // A cloud browser stands in it as "cloud:<its Clearcote id>".
        if !cloud_ids.is_empty() {
            let have = self.cloud_list().await?;
            let sessions = have["sessions"].as_array().cloned().unwrap_or_default();
            for id in &cloud_ids {
                let s = sessions.iter().find(|s| s["id"].as_str() == Some(id.as_str()))
                    .ok_or_else(|| anyhow!("One of the cloud browsers has ended. Start a new one, then run the flow."))?;
                let name = s["note"].as_str().map(str::trim).filter(|n| !n.is_empty()).map(String::from)
                    .unwrap_or_else(|| format!("Cloud browser {}", id.chars().take(8).collect::<String>()));
                items.push(RunItem::new(&format!("cloud:{id}"), &name));
                ids.push(format!("cloud:{id}"));
            }
        }
        let flow_id = flow["id"].as_str().unwrap_or("").to_string();
        let known: Vec<String> = req.vars.keys().cloned().chain(req.rows.values().flat_map(|r| r.keys().cloned())).collect();
        let problems = self.flow_check(flow.clone(), known, &req.extra_flows).await?;
        if let Some(list) = problems.as_array().filter(|l| !l.is_empty()) {
            let more = if list.len() > 1 { format!(" (and {} more)", list.len() - 1) } else { String::new() };
            bail!("This flow can't run yet. {}{more}", list[0]["message"].as_str().unwrap_or("It has a problem."));
        }
        let mut flows = self.flow_map(&req.extra_flows)?;
        if !flow_id.is_empty() {
            flows[flow_id.as_str()] = flow.clone();
        }
        let run = Run {
            id: uuid::Uuid::new_v4().to_string(),
            flow_id: flow_id.clone(),
            flow_name: flow["name"].as_str().unwrap_or("Untitled flow").to_string(),
            trigger: req.trigger.clone().unwrap_or_else(|| "manual".into()),
            started_at: Utc::now(),
            ended_at: None,
            concurrency: req.groups.as_ref().map(|g| g.size).or(req.concurrency).unwrap_or(3).clamp(1, 20),
            status: "running".into(),
            items,
            flow: flow.clone(),
            schedule_id: req.schedule_id.clone(),
            groups: req.groups.clone(),
            plan_run_id: req.plan_run.clone(),
        };
        // Everything that can fail comes before the run is shown as going, so a failure never leaves one "running".
        let data = if flow_id.is_empty() { HashMap::new() } else { self.flow_inputs(&flow_id).unwrap_or_default() };
        let settings = self.settings()?;
        let globals = serde_json::to_value(&settings.global_vars).unwrap_or_default();
        let ai = if uses_ai(&flow, &flows) { ai_config(&settings) } else { Value::Null };
        let captcha = if crate::captcha::used_by(&flow, &flows) { crate::captcha::config(&settings) } else { Value::Null };
        self.with_db(|c| automation::save_run(c, &run))?;
        let run_id = run.id.clone();
        let limit = run.concurrency;
        self.active.lock().unwrap().insert(run_id.clone(), run);
        self.runs_changed(&run_id);

        let shared = Arc::new(Shared { flow, flows, req, data, globals, ai, captcha });
        let core = self.clone();
        let id = run_id.clone();
        tokio::spawn(async move { core.drive(id, ids, limit, shared).await });
        Ok(run_id)
    }

    async fn drive(self: Arc<Self>, run_id: String, ids: Vec<String>, limit: usize, shared: Arc<Shared>) {
        let gate = Arc::new(tokio::sync::Semaphore::new(limit));
        let scheduled = shared.req.trigger.as_deref() == Some("schedule");
        let of = ids.len();
        let groups = shared.req.groups.clone();
        // Each profile holds a place (`slot`) for as long as its part runs.
        let spawn = |index: usize, pid: String, slot: Option<tokio::sync::OwnedSemaphorePermit>| {
            let (core, shared, run_id) = (self.clone(), shared.clone(), run_id.clone());
            tokio::spawn(async move {
                let _slot = slot;
                if scheduled {
                    // Profiles on one schedule don't all start in the same second.
                    let jitter = (uuid::Uuid::new_v4().as_u128() % 25_000) as u64;
                    tokio::time::sleep(Duration::from_millis(jitter)).await;
                }
                core.run_item(&run_id, &pid, (index, of), &shared).await;
                core.persist(&run_id);
            })
        };
        match groups.as_ref().filter(|g| g.mode == GroupMode::Waves) {
            // Waves: a whole group ends, then the wait, then the next group.
            Some(g) => {
                let size = g.size.clamp(1, 20);
                for (n, group) in ids.chunks(size).enumerate() {
                    if n > 0 {
                        self.gap(&run_id, &ids[n * size..], g.gap(automation::chance()), "Next group starts").await;
                    }
                    let tasks: Vec<_> = group.iter().enumerate().map(|(k, pid)| spawn(n * size + k, pid.clone(), None)).collect();
                    for t in tasks {
                        let _ = t.await;
                    }
                }
            }
            None => {
                // Places are taken here, in the order the profiles were given, so they start in that order.
                let rolling = groups.filter(|g| g.mode == GroupMode::Rolling);
                let mut tasks = Vec::new();
                for (index, pid) in ids.iter().enumerate() {
                    let Ok(slot) = gate.clone().acquire_owned().await else { break };
                    // Rolling groups: past the first few, each waits its gap once a place is free.
                    if let Some(g) = rolling.as_ref().filter(|g| index >= g.size) {
                        self.gap(&run_id, &ids[index..], g.gap(automation::chance()), "Next one starts").await;
                    }
                    tasks.push(spawn(index, pid.clone(), Some(slot)));
                }
                for t in tasks {
                    let _ = t.await;
                }
            }
        }
        let stopped = self.stopping.lock().unwrap().remove(&run_id);
        let done = self.active.lock().unwrap().remove(&run_id).map(|mut run| {
            run.status = if stopped { "stopped" } else { "done" }.into();
            run.ended_at = Some(Utc::now());
            run
        });
        if let Some(run) = done {
            let old_shots = self.with_db(|c| {
                automation::save_run(c, &run)?;
                automation::prune_runs(c)
            });
            // Only ever a file of Masq's own: the path came back from a runner, and is checked like anything from one.
            for shot in old_shots.unwrap_or_default().iter().map(std::path::Path::new).filter(|p| p.starts_with(&self.paths.state)) {
                let _ = std::fs::remove_file(shot);
            }
        }
        self.runs_changed(&run_id);
    }

    /// Waits `secs` between groups, or less when the run is stopped, with a note on the profiles waiting.
    async fn gap(&self, run_id: &str, waiting: &[String], secs: u64, what: &str) {
        if secs == 0 || self.stop_asked(run_id) {
            return;
        }
        let until = Utc::now() + chrono::Duration::seconds(secs as i64);
        let note = format!("{what} at {}", until.with_timezone(&Local).format("%H:%M:%S"));
        for pid in waiting {
            self.item(run_id, pid, |i| i.note = Some(note.clone()));
        }
        while Utc::now() < until && !self.stop_asked(run_id) && !self.quitting() {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        for pid in waiting {
            self.item(run_id, pid, |i| {
                if i.note.as_deref() == Some(note.as_str()) {
                    i.note = None;
                }
            });
        }
    }

    fn persist(&self, run_id: &str) {
        let copy = self.active.lock().unwrap().get(run_id).cloned();
        if let Some(run) = copy {
            let _ = self.with_db(|c| automation::save_run(c, &run));
        }
    }

    /// `place`: this profile's position among the run's profiles and how many there are, so a flow can share
    /// out work between them (a scraper's addresses).
    async fn run_item(self: &Arc<Self>, run_id: &str, pid: &str, place: (usize, usize), sh: &Shared) {
        if runner::is_phone(pid) {
            return self.run_phone_item(run_id, pid, place, sh).await;
        }
        if runner::is_cloud(pid) {
            return self.run_cloud_item(run_id, pid, place, sh).await;
        }
        let stopped = item_stopped;
        if self.stop_asked(run_id) {
            return self.item(run_id, pid, stopped);
        }
        let _claim = match self.claim(pid, Role::Flow) {
            Ok(c) => c,
            Err(e) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
        };
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Starting;
            i.started_at = Some(Utc::now());
        });
        // A browser on its way up or down is waited for, so it is never driven half open.
        let was_open = self.open_now(pid).await;
        let keep = sh.req.keep_open || sh.flow["settings"]["keep_open"] == true;
        if !was_open {
            let mut rounds = 0;
            loop {
                if self.stop_asked(run_id) {
                    return self.item(run_id, pid, stopped);
                }
                let e = match self.launch(pid, Purpose::Flow).await {
                    Ok(_) => break,
                    Err(e) => e,
                };
                let err = format!("{e:#}");
                // Every license key or seat is taken (other profiles of this run hold them): wait for one.
                if crate::core::no_free_key(&e) && rounds < KEY_WAIT_ROUNDS && !self.stop_asked(run_id) {
                    rounds += 1;
                    self.item(run_id, pid, |i| {
                        i.status = ItemStatus::Queued;
                        i.note = Some("Waiting for a free license key".into());
                    });
                    tokio::time::sleep(KEY_WAIT).await;
                    continue;
                }
                if self.stop_asked(run_id) {
                    return self.item(run_id, pid, stopped);
                }
                return self.item(run_id, pid, |i| i.fail(&format!("Couldn't open the browser: {err}")));
            }
        }
        let flow_id = sh.flow["id"].as_str().unwrap_or("");
        let data = sh.data.get(pid);
        // The profile's saved logins, unlocked for this run only; a flow that reads one when they couldn't be
        // unlocked is told why.
        let (logins, logins_error) = {
            let (core, pid) = (self.clone(), pid.to_string());
            match tokio::task::spawn_blocking(move || core.logins_for_flow(&pid)).await {
                Ok(Ok(l)) => (l, Value::Null),
                Ok(Err(e)) => (json!({}), json!(format!("{e:#}"))),
                Err(e) => (json!({}), json!(e.to_string())),
            }
        };
        let msg = json!({
            "cmd": "flow_run", "run_id": format!("{run_id}:{pid}"), "flow": sh.flow, "flows": sh.flows,
            "vars": automation::run_vars(&sh.flow, data, &sh.req.vars, sh.req.rows.get(pid)),
            "store": data.map(|d| d.store.clone()).unwrap_or_default(), "globals": sh.globals,
            "logins": logins, "logins_error": logins_error, "ai": sh.ai, "captcha": sh.captcha,
            "from_step": sh.req.from_step, "mode": sh.req.mode,
            "share": { "index": place.0, "of": place.1 },
        });
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Running;
            i.note = None;
        });
        // Stopped while its browser was opening: the flow never starts, and a browser opened for it closes again.
        // (Checked after Running is shown: a stop from now on is sent to the runner, which keeps it if it comes early.)
        if self.stop_asked(run_id) {
            if closes_after(false, was_open, keep) {
                let _ = self.sup.stop(pid).await;
            }
            return self.item(run_id, pid, stopped);
        }
        self.mark_run(pid, sh.flow["name"].as_str().filter(|n| !n.trim().is_empty()).unwrap_or("Untitled flow"));
        let mut asked_to_close = false;
        match self.sup.command_within(pid, msg, NO_LIMIT).await {
            Ok(result) => {
                if let (Some(store), false) = (result["store"].as_object(), flow_id.is_empty()) {
                    let _ = self.with_db(|c| automation::save_store(c, flow_id, pid, store.clone()));
                }
                asked_to_close = result["close"] == true;
                self.item(run_id, pid, |i| i.finish(&result));
            }
            Err(_) if self.stop_asked(run_id) => self.item(run_id, pid, stopped),
            Err(e) => self.item(run_id, pid, |i| i.fail(&format!("The browser closed before the flow finished ({e:#})."))),
        }
        if closes_after(asked_to_close, was_open, keep) {
            let _ = self.sup.stop(pid).await;
        }
    }

    /// A phone's part of a run: the phone made ready at Mobilerun (a stopped one started, one on its way waited for),
    /// a runner of its own for the flow, and afterwards the runner ended and a phone the run started stopped again.
    async fn run_phone_item(self: &Arc<Self>, run_id: &str, pid: &str, place: (usize, usize), sh: &Shared) {
        if self.stop_asked(run_id) {
            return self.item(run_id, pid, item_stopped);
        }
        let _claim = match self.claim(pid, Role::Flow) {
            Ok(c) => c,
            Err(e) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
        };
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Starting;
            i.started_at = Some(Utc::now());
        });
        let device = pid.trim_start_matches("phone:");
        let keep = sh.req.keep_open || sh.flow["settings"]["keep_open"] == true;
        let mut started = false;
        let phone = match self.phone_ready(run_id, pid, device, &mut started).await {
            Ok(Some(phone)) => phone,
            gave_up => {
                // Started for this run, which won't happen now (stopped, or the phone never came up): it mustn't go
                // on using minutes either.
                let left_on = if started && !keep { self.phone_stop(device).await.err() } else { None };
                match gave_up {
                    Err(e) => self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
                    _ => self.item(run_id, pid, item_stopped),
                }
                if let Some(e) = left_on {
                    self.item(run_id, pid, |i| i.note = Some(format!("The run started this phone and couldn't stop it again: {e:#}")));
                }
                return;
            }
        };
        let result = match (self.settings(), self.mobilerun_key()) {
            (Ok(settings), Ok(key)) => {
                let state_dir = self.paths.state.join("phones").join(&phone.id);
                let config = json!({
                    "phone": { "id": phone.id, "name": phone.name, "platform": phone.platform },
                    "key": key, "base": crate::phones::api_base(), "state_dir": state_dir,
                });
                self.run_remote(run_id, pid, place, sh, ("phone", "phone's", "Saved logins belong to profiles: a phone has none."), &settings, config, state_dir).await
            }
            (Err(e), _) | (_, Err(e)) => Err(e),
        };
        let _ = self.sup.stop(pid).await; // the runner ends with the run: there is no window to keep
        if started && !keep {
            // Started for this run only: it mustn't go on using minutes.
            if let Err(e) = self.phone_stop(device).await {
                self.item(run_id, pid, |i| i.note = Some(format!("The run started this phone and couldn't stop it again: {e:#}")));
            }
        }
        match result {
            Ok(Some(result)) => self.item(run_id, pid, |i| i.finish(&result)),
            Ok(None) => self.item(run_id, pid, item_stopped),
            Err(e) => self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
        }
    }

    /// Waits until Mobilerun has the phone running. None: the run was stopped. `started` is set once this has started
    /// the phone, however the wait then ends.
    async fn phone_ready(&self, run_id: &str, pid: &str, device: &str, started: &mut bool) -> Result<Option<crate::phones::Phone>> {
        let until = tokio::time::Instant::now() + PHONE_WAIT;
        loop {
            if self.stop_asked(run_id) {
                return Ok(None);
            }
            let phone = self.phone_get(device).await?;
            match phone.state.as_str() {
                "ready" => return Ok(Some(phone)),
                "stopped" if phone.platform == "ios" => bail!("Mobilerun has this iPhone stopped, and can't start it again."),
                "stopped" if !*started => {
                    self.item(run_id, pid, |i| i.note = Some("Starting the phone".into()));
                    self.phone_resume(device).await?;
                    *started = true;
                }
                "creating" | "assigned" | "rebooting" | "migrating" | "resetting" | "stopping" | "stopped" => {
                    if !*started {
                        self.item(run_id, pid, |i| i.note = Some("Waiting for the phone to be ready".into()));
                    }
                }
                "terminated" => bail!("This phone was deleted at Mobilerun."),
                other => bail!("Mobilerun says the phone is {}. Try again later.", if other == "maintenance" { "in maintenance" } else { "in an unknown state" }),
            }
            if tokio::time::Instant::now() > until {
                bail!("The phone wasn't ready after {} minutes.", PHONE_WAIT.as_secs() / 60);
            }
            tokio::time::sleep(PHONE_LOOK).await;
        }
    }

    /// A cloud browser's part of a run: Masq's connection to it made sure of (one with Keep running is picked up
    /// again), a runner of its own that drives it through the core (`cloud_relay`), and afterwards the runner ended.
    /// The browser goes on running, as it was before the run, unless the flow's Close the browser step ends it.
    async fn run_cloud_item(self: &Arc<Self>, run_id: &str, pid: &str, place: (usize, usize), sh: &Shared) {
        if self.stop_asked(run_id) {
            return self.item(run_id, pid, item_stopped);
        }
        let _claim = match self.claim(pid, Role::Flow) {
            Ok(c) => c,
            Err(e) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
        };
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Starting;
            i.started_at = Some(Utc::now());
            i.note = Some("Connecting to the cloud browser".into());
        });
        let id = pid.trim_start_matches("cloud:");
        let ready = async {
            self.cloud_ready(id).await?;
            let relay = self.cloud_relay(id).await?;
            Ok::<_, anyhow::Error>((relay, self.settings()?))
        };
        let (relay, settings) = match ready.await {
            Ok(r) => r,
            Err(_) if self.stop_asked(run_id) => return self.item(run_id, pid, item_stopped),
            Err(e) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
        };
        let name = self.active.lock().unwrap().get(run_id).and_then(|r| r.items.iter().find(|i| i.profile_id == pid).map(|i| i.profile_name.clone()));
        let state_dir = self.paths.state.join("cloud").join(id);
        let config = json!({ "endpoint": relay.url, "id": pid, "name": name, "state_dir": state_dir });
        let what = ("cloud", "cloud browser's", "Saved logins belong to profiles: a cloud browser has none.");
        let result = self.run_remote(run_id, pid, place, sh, what, &settings, config, state_dir).await;
        let _ = self.sup.stop(pid).await;
        drop(relay);
        let close = matches!(&result, Ok(Some(r)) if r["close"] == true);
        match result {
            Ok(Some(result)) => self.item(run_id, pid, |i| i.finish(&result)),
            Ok(None) => self.item(run_id, pid, item_stopped),
            Err(e) => self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
        }
        if close {
            if let Err(e) = self.cloud_stop(id).await {
                self.item(run_id, pid, |i| i.note = Some(format!("The flow asked to close the cloud browser, and it couldn't be stopped: {e:#}")));
            }
            (self.notify)("cloud-changed", json!({ "id": id }));
        }
    }

    /// The flow in a runner of its own on a phone or a cloud browser, once that is ready. `what`: the runner's mode,
    /// what to call it in a message ("phone's"), and why the flow has no saved logins. Some(result); None: stopped
    /// before or while it ran.
    #[allow(clippy::too_many_arguments)]
    async fn run_remote(&self, run_id: &str, pid: &str, place: (usize, usize), sh: &Shared, what: (&str, &str, &str),
                        settings: &crate::profiles::Settings, config: Value, state_dir: std::path::PathBuf) -> Result<Option<Value>> {
        let (mode, whose, no_logins) = what;
        self.sup.start_remote(pid, mode, settings, config, state_dir).await.map_err(|e| anyhow!("Couldn't start the {whose} runner: {e:#}"))?;
        let flow_id = sh.flow["id"].as_str().unwrap_or("");
        let data = sh.data.get(pid);
        let msg = json!({
            "cmd": "flow_run", "run_id": format!("{run_id}:{pid}"), "flow": sh.flow, "flows": sh.flows,
            "vars": automation::run_vars(&sh.flow, data, &sh.req.vars, sh.req.rows.get(pid)),
            "store": data.map(|d| d.store.clone()).unwrap_or_default(), "globals": sh.globals,
            "logins": {}, "logins_error": no_logins, "ai": sh.ai, "captcha": sh.captcha,
            "from_step": sh.req.from_step, "mode": sh.req.mode,
            "share": { "index": place.0, "of": place.1 },
        });
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Running;
            i.note = None;
        });
        if self.stop_asked(run_id) {
            return Ok(None);
        }
        match self.sup.command_within(pid, msg, NO_LIMIT).await {
            Ok(result) => {
                if let (Some(store), false) = (result["store"].as_object(), flow_id.is_empty()) {
                    let _ = self.with_db(|c| automation::save_store(c, flow_id, pid, store.clone()));
                }
                Ok(Some(result))
            }
            Err(_) if self.stop_asked(run_id) => Ok(None),
            Err(e) => Err(anyhow!("The {whose} runner ended before the flow finished ({e:#}).")),
        }
    }

    /// Pause, resume, step or stop one profile's part of a run.
    pub async fn run_ctl(&self, run_id: &str, profile_id: &str, op: &str) -> Result<()> {
        if !matches!(op, "pause" | "resume" | "step" | "stop") {
            bail!("Unknown control {op:?}");
        }
        self.sup.command(profile_id, json!({ "cmd": "flow_ctl", "run_id": format!("{run_id}:{profile_id}"), "op": op })).await?;
        Ok(())
    }

    /// Stops a whole run: running parts are told to stop, waiting parts never start.
    pub async fn run_stop(&self, run_id: &str) -> Result<()> {
        if !self.active.lock().unwrap().contains_key(run_id) {
            self.run(run_id)?; // not one Masq has at all: not found, rather than finished
            bail!("That run has already finished");
        }
        // Marked first: a part that turns Running after this sees the mark itself, one already Running is told below.
        self.stopping.lock().unwrap().insert(run_id.to_string());
        let going: Vec<String> = {
            let active = self.active.lock().unwrap();
            let run = active.get(run_id).ok_or_else(|| anyhow!("That run has already finished"))?;
            run.items.iter().filter(|i| matches!(i.status, ItemStatus::Running | ItemStatus::Paused)).map(|i| i.profile_id.clone()).collect()
        };
        for pid in going {
            let _ = self.run_ctl(run_id, &pid, "stop").await;
        }
        self.runs_changed(run_id);
        Ok(())
    }

    // ----- recording and picking -------------------------------------------

    /// Starts recording what the person does in a profile; steps arrive as `flow-recorded` events.
    /// Opens the profile if it is closed.
    /// `taken`: the variable names the flow already has, so a recorded password gets a name of its own.
    /// `adaptive`: the Adaptive Recorder (runner/adaptive.py), which keeps nothing a site made up for one visit.
    pub async fn record_start(self: &Arc<Self>, id: &str, taken: Vec<String>, adaptive: bool) -> Result<Value> {
        let p = self.get(id)?;
        // Every engine records: Firefox's capture runs in Playwright's sandbox there (runner/record.py).
        // Taken before anything is awaited, so a flow can't claim the profile while its browser opens.
        if let Some(what) = self.busy_with(id) {
            bail!("{} is busy with {what}.", p.fields.name);
        }
        {
            let mut claims = self.claims.lock().unwrap();
            if claims.contains_key(id) {
                bail!("{} is busy with another automation.", p.fields.name);
            }
            claims.insert(id.to_string(), Role::Record);
        }
        let started = async {
            if !self.open_now(id).await {
                // A browser that was still closing has ended by now, and its end let go of the claim (a recording's
                // claim ends with its browser). Taken again before the new browser starts.
                match self.claims.lock().unwrap().entry(id.to_string()) {
                    std::collections::hash_map::Entry::Occupied(e) if *e.get() != Role::Record => bail!("{} is busy with another automation.", p.fields.name),
                    std::collections::hash_map::Entry::Occupied(_) => {}
                    std::collections::hash_map::Entry::Vacant(e) => {
                        e.insert(Role::Record);
                    }
                }
                self.launch(id, Purpose::User).await?;
            }
            self.sup.command(id, json!({ "cmd": "record_start", "taken": taken, "adaptive": adaptive })).await
        }
        .await;
        if started.is_err() {
            self.claims.lock().unwrap().retain(|k, role| !(k == id && *role == Role::Record));
        }
        started
    }

    pub async fn record_stop(&self, id: &str) -> Result<()> {
        self.claims.lock().unwrap().retain(|k, role| !(k == id && *role == Role::Record));
        if self.sup.is_active(id) {
            self.sup.command(id, json!({ "cmd": "record_stop" })).await?;
        }
        Ok(())
    }

    /// Pauses (`on`) or resumes a recording: while paused, nothing done in the browser becomes a step.
    pub async fn record_pause(&self, id: &str, on: bool) -> Result<Value> {
        if !self.sup.is_active(id) {
            bail!("The browser being recorded in is closed.");
        }
        self.sup.command(id, json!({ "cmd": "record_pause", "on": on })).await
    }

    /// Lets the person point at a place in the window of the profile's browser: `mode` is `keys` (hover, then press
    /// Shift with ⌘ or Ctrl) or `click`. Returns `{x, y}` in CSS pixels of the page area, or null if none was chosen.
    /// Every engine picks: Firefox's pick runs in Playwright's sandbox there, as recording does (runner/record.py).
    pub async fn pick_point(&self, id: &str, mode: &str) -> Result<Value> {
        let p = self.get(id)?;
        if !matches!(mode, "keys" | "click") {
            bail!("Unknown way to choose a place {mode:?}");
        }
        if !self.sup.is_active(id) {
            bail!("Open {} first, and go to the page.", p.fields.name);
        }
        self.sup.command_within(id, json!({ "cmd": "pick_point", "mode": mode, "timeout": 120 }), Duration::from_secs(135)).await
    }

    /// Lets the person click one element in the profile's browser and returns how a flow can find it
    /// (with `image`, a picture of it instead), or null if they didn't pick one in time.
    pub async fn pick_element(&self, id: &str, image: bool) -> Result<Value> {
        let p = self.get(id)?;
        if !self.sup.is_active(id) {
            bail!("Open {} first, and go to the page with the element.", p.fields.name);
        }
        self.sup.command_within(id, json!({ "cmd": "pick", "timeout": 120, "image": image }), Duration::from_secs(135)).await
    }

    /// Looks for a step's element in a profile's open browser, as a run would, and outlines it there.
    pub async fn test_element(&self, id: &str, target: Value) -> Result<Value> {
        let p = self.get(id)?;
        if !self.sup.is_active(id) {
            bail!("Open {} first, and go to the page with the element.", p.fields.name);
        }
        self.sup.command_within(id, json!({ "cmd": "find", "target": target }), Duration::from_secs(20)).await
    }

    /// For a scraper: lets the person click an element and returns a CSS selector for it. `mode` is `items`
    /// (every element like it), `field` (the element inside an item matching `within`) or `one`.
    pub async fn scrape_pick(&self, id: &str, mode: &str, within: &str, taken: Vec<String>) -> Result<Value> {
        let p = self.get(id)?;
        if !matches!(mode, "items" | "field" | "one") {
            bail!("Unknown way to pick {mode:?}");
        }
        if !self.sup.is_active(id) {
            bail!("Open {} first, and go to the page you want to scrape.", p.fields.name);
        }
        let cmd = json!({ "cmd": "scrape_pick", "mode": mode, "within": within, "taken": taken, "timeout": 120 });
        self.sup.command_within(id, cmd, Duration::from_secs(135)).await
    }

    /// For a scraper: what it would collect from the page in front (`detect`: the repeating items found there).
    pub async fn scrape_look(&self, id: &str, scraper: Value, detect: bool) -> Result<Value> {
        let p = self.get(id)?;
        if !self.sup.is_active(id) {
            bail!("Open {} first, and go to the page you want to scrape.", p.fields.name);
        }
        let cmd = if detect { json!({ "cmd": "scrape_detect" }) } else { json!({ "cmd": "scrape_preview", "scraper": scraper }) };
        self.sup.command_within(id, cmd, Duration::from_secs(45)).await
    }

    /// For the AI flow maker: runs some steps in a profile's open browser now, in the tab in front, and returns how it
    /// went. Not a run: nothing is kept in the history. `run_id` names it in the flow events that stream out (the AI
    /// reads its log from them) and lets `ai_stop` end it.
    pub async fn ai_try(self: &Arc<Self>, id: &str, run_id: &str, flow: Value, vars: Map<String, Value>, extra: Vec<Value>) -> Result<Value> {
        let p = self.get(id)?;
        if !self.sup.is_active(id) {
            bail!("{} isn't open.", p.fields.name);
        }
        if run_id.is_empty() || run_id.contains(':') {
            bail!("A try needs a name without a colon.");
        }
        let _claim = self.claim(id, Role::Flow)?;
        let mut flows = self.flow_map(&extra)?;
        if let Some(fid) = flow["id"].as_str().filter(|s| !s.is_empty()) {
            flows[fid] = flow.clone();
        }
        let flow_id = flow["id"].as_str().unwrap_or("").to_string();
        let data = if flow_id.is_empty() { None } else { self.flow_inputs(&flow_id).ok().and_then(|mut d| d.remove(id)) };
        let settings = self.settings()?;
        let (logins, logins_error) = {
            let (core, pid) = (self.clone(), id.to_string());
            match tokio::task::spawn_blocking(move || core.logins_for_flow(&pid)).await {
                Ok(Ok(l)) => (l, Value::Null),
                Ok(Err(e)) => (json!({}), json!(format!("{e:#}"))),
                Err(e) => (json!({}), json!(e.to_string())),
            }
        };
        let ai = if uses_ai(&flow, &flows) { ai_config(&settings) } else { Value::Null };
        let captcha = if crate::captcha::used_by(&flow, &flows) { crate::captcha::config(&settings) } else { Value::Null };
        let msg = json!({
            "cmd": "flow_run", "run_id": format!("{run_id}:{id}"), "flow": flow, "flows": flows,
            "vars": automation::run_vars(&flow, data.as_ref(), &vars, None),
            "store": data.as_ref().map(|d| d.store.clone()).unwrap_or_default(),
            "globals": serde_json::to_value(&settings.global_vars).unwrap_or_default(),
            "logins": logins, "logins_error": logins_error, "ai": ai, "captcha": captcha,
        });
        self.sup.command_within(id, msg, Duration::from_secs(15 * 60)).await
    }

    /// Ends an AI try that is still going.
    pub async fn ai_stop(&self, id: &str, run_id: &str) -> Result<()> {
        if self.sup.is_active(id) {
            self.sup.command(id, json!({ "cmd": "flow_ctl", "run_id": format!("{run_id}:{id}"), "op": "stop" })).await?;
        }
        Ok(())
    }

    /// For the AI flow maker: what the tab in front of a profile's browser shows. Its address and title, the other
    /// tabs, the elements a flow can use (each with a way to find it again), the page's text, and a picture of it.
    pub async fn ai_look(&self, id: &str, shot: bool) -> Result<Value> {
        let p = self.get(id)?;
        if !self.sup.is_active(id) {
            bail!("{} isn't open.", p.fields.name);
        }
        self.sup.command_within(id, json!({ "cmd": "ai_look", "shot": shot }), Duration::from_secs(45)).await
    }

    pub async fn pick_cancel(&self, id: &str) -> Result<()> {
        if self.sup.is_active(id) {
            self.sup.command(id, json!({ "cmd": "pick_cancel" })).await?;
        }
        Ok(())
    }

    /// Something a profile's runner streamed: a flow's step or log line, or a recorded step.
    pub(crate) fn runner_event(&self, profile_id: &str, ev: Value) {
        match ev["event"].as_str() {
            Some("flow") => {
                let Some((run_id, pid)) = ev["run"].as_str().and_then(|r| r.split_once(':')) else { return };
                let turned = matches!(ev["t"].as_str(), Some("paused") | Some("resumed"));
                if let Some(i) = self.active.lock().unwrap().get_mut(run_id).and_then(|r| r.item_mut(pid)) {
                    i.apply(&ev);
                }
                (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": ev }));
                if turned {
                    self.runs_changed(run_id);
                }
            }
            Some("record") => (self.notify)("flow-recorded", json!({ "profile": profile_id, "event": ev })),
            // Solve captchas while I browse: what it did, for a notice.
            Some("captcha") => (self.notify)("captcha-notice", json!({ "profile": profile_id, "text": ev["text"], "error": ev["error"] })),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::closes_after;

    #[test]
    fn a_close_the_browser_step_closes_it_whatever_the_run_was_told() {
        assert!(closes_after(false, false, false), "a browser the run opened is closed when the flow is done");
        assert!(!closes_after(false, false, true), "unless the run or the flow keeps it open");
        assert!(!closes_after(false, true, false), "and one that was open before stays open");
        assert!(closes_after(true, true, false) && closes_after(true, false, true) && closes_after(true, true, true), "the step closes it in every case");
    }
}
