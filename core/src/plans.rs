//! Run plans: flows run on many profiles in stages, each stage in groups with waits between, by hand or on a schedule.
//!
//! A stage is one flow on some profiles: the ones chosen, or those of the stage before (all of them, the ones it
//! passed, or the ones it failed). Its profiles go in groups: a whole group ends before the next starts ("waves"),
//! or so many keep going and the next starts when one ends ("rolling"); either way after a wait. Each stage is an
//! ordinary run (runs.rs), so its logs and results are in the flow's Runs like any other. Between stages the plan
//! waits again.
use crate::automation::{self, ItemStatus};
use crate::core::Core;
use crate::runs::RunRequest;
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Duration, Local, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

/// A wait is a week at most, in seconds.
pub const MAX_WAIT: u64 = 7 * 24 * 3600;
/// Profiles going at once in a group, at most (as a run's "at the same time").
pub const MAX_AT_ONCE: usize = 20;
/// Finished plan runs kept in the history.
pub const PLAN_RUNS_KEPT: usize = 100;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum GroupMode {
    /// A whole group ends, then the wait, then the next group.
    #[default]
    Waves,
    /// `size` keep going: when one ends, the next starts after the wait.
    Rolling,
}

fn three() -> usize {
    3
}

/// How a run takes its profiles: how many at once, and how long it waits between.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Groups {
    #[serde(default)]
    pub mode: GroupMode,
    #[serde(default = "three")]
    pub size: usize,
    /// Seconds between groups (waves) or before each next profile (rolling): a random time in this range.
    #[serde(default)]
    pub gap_min: u64,
    #[serde(default)]
    pub gap_max: u64,
}

impl Default for Groups {
    fn default() -> Self {
        Groups { mode: GroupMode::Waves, size: 3, gap_min: 0, gap_max: 0 }
    }
}

/// A random time in [min, max] for `pick` in [0, 1).
pub fn between(min: u64, max: u64, pick: f64) -> u64 {
    let (lo, hi) = (min.min(max), min.max(max));
    lo + ((hi - lo) as f64 * pick.clamp(0.0, 1.0)).round() as u64
}

impl Groups {
    pub fn gap(&self, pick: f64) -> u64 {
        between(self.gap_min, self.gap_max, pick)
    }

    fn check(&mut self) -> Result<()> {
        if self.size == 0 || self.size > MAX_AT_ONCE {
            bail!("Run 1 to {MAX_AT_ONCE} profiles at once.");
        }
        check_wait(&mut self.gap_min, &mut self.gap_max)
    }
}

fn check_wait(min: &mut u64, max: &mut u64) -> Result<()> {
    if *min > *max {
        std::mem::swap(min, max);
    }
    if *max > MAX_WAIT {
        bail!("Wait a week at most.");
    }
    Ok(())
}

/// Which profiles a stage runs on.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Who {
    /// The stage's own `profile_ids`.
    #[default]
    Chosen,
    /// Every profile the stage before ran on.
    Same,
    /// Those the flow of the stage before finished for.
    Passed,
    /// Those it failed for.
    Failed,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum OnFail {
    /// The plan goes on.
    #[default]
    GoOn,
    /// The plan ends after a stage in which any profile failed.
    Stop,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Stage {
    #[serde(default)]
    pub flow_id: String,
    #[serde(default)]
    pub who: Who,
    #[serde(default)]
    pub profile_ids: Vec<String>,
    #[serde(default)]
    pub groups: Groups,
    /// Seconds the plan waits after this stage before the next: a random time in this range.
    #[serde(default)]
    pub after_min: u64,
    #[serde(default)]
    pub after_max: u64,
    #[serde(default)]
    pub on_fail: OnFail,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Plan {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub stages: Vec<Stage>,
}

/// Checks a plan as the person wrote it, tidying what can be (a name, waits written backwards).
pub fn check(plan: &mut Plan) -> Result<()> {
    plan.name = plan.name.trim().to_string();
    if plan.name.is_empty() {
        plan.name = "Untitled plan".into();
    }
    if plan.stages.is_empty() {
        bail!("Add a stage: a flow and the profiles it runs on.");
    }
    for (i, s) in plan.stages.iter_mut().enumerate() {
        let n = i + 1;
        if s.flow_id.trim().is_empty() {
            bail!("Choose a flow for stage {n}.");
        }
        if i == 0 && s.who != Who::Chosen {
            bail!("Stage 1 has no stage before it: choose its profiles.");
        }
        let mut seen = HashSet::new();
        s.profile_ids.retain(|id| seen.insert(id.clone()));
        if s.who == Who::Chosen && s.profile_ids.is_empty() {
            bail!("Choose the profiles for stage {n}.");
        }
        s.groups.check().map_err(|e| anyhow!("Stage {n}: {e}"))?;
        check_wait(&mut s.after_min, &mut s.after_max).map_err(|e| anyhow!("Stage {n}: {e}"))?;
    }
    Ok(())
}

pub fn list(conn: &Connection) -> Result<Vec<Plan>> {
    let mut st = conn.prepare("SELECT data FROM plans")?;
    let mut out: Vec<Plan> = st.query_map([], |r| r.get::<_, String>(0))?.filter_map(|s| s.ok().and_then(|s| serde_json::from_str(&s).ok())).collect();
    out.sort_by_key(|p| p.name.to_lowercase());
    Ok(out)
}

pub fn get(conn: &Connection, id: &str) -> Result<Plan> {
    let data: Option<String> = conn.query_row("SELECT data FROM plans WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    Ok(serde_json::from_str(&data.ok_or(crate::db::Missing("That run plan no longer exists"))?)?)
}

pub fn save(conn: &Connection, mut plan: Plan) -> Result<Plan> {
    check(&mut plan)?;
    if plan.id.is_empty() {
        plan.id = uuid::Uuid::new_v4().to_string();
    }
    conn.execute(
        "INSERT INTO plans (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![plan.id, serde_json::to_string(&plan)?],
    )?;
    Ok(plan)
}

/// Deletes a plan and its schedules. Its past runs stay in the history.
pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for s in automation::list_schedules(&tx)?.into_iter().filter(|s| s.plan_id.as_deref() == Some(id)) {
        automation::delete_schedule(&tx, &s.id)?;
    }
    tx.execute("DELETE FROM plans WHERE id = ?1", [id])?;
    tx.commit()?;
    Ok(())
}

/// A deleted profile leaves the stages that have others. One it was alone in keeps its name, so the plan still runs
/// the rest, skips that stage and says why.
pub fn forget_profile(conn: &Connection, profile_id: &str) -> Result<()> {
    for mut p in list(conn)? {
        let mut left = false;
        for s in p.stages.iter_mut().filter(|s| s.profile_ids.len() > 1 && s.profile_ids.iter().any(|id| id == profile_id)) {
            s.profile_ids.retain(|id| id != profile_id);
            left = true;
        }
        if left {
            conn.execute("UPDATE plans SET data = ?2 WHERE id = ?1", params![p.id, serde_json::to_string(&p)?])?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Plan runs
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct StageRun {
    pub flow_id: String,
    pub flow_name: String,
    /// waiting, running, done, skipped, stopped or failed.
    pub status: String,
    /// The flow run of this stage, once it started.
    #[serde(default)]
    pub run_id: Option<String>,
    /// The profiles it ran on, and how each ended.
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub passed: Vec<String>,
    #[serde(default)]
    pub failed: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PlanRun {
    pub id: String,
    pub plan_id: String,
    pub plan_name: String,
    /// manual or schedule.
    pub trigger: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_id: Option<String>,
    pub started_at: DateTime<Utc>,
    #[serde(default)]
    pub ended_at: Option<DateTime<Utc>>,
    /// running, done, stopped, failed or interrupted.
    pub status: String,
    /// The stage going on (from 0).
    pub stage: usize,
    pub stages: Vec<StageRun>,
    /// While it waits before the next stage: until when.
    #[serde(default)]
    pub waiting_until: Option<DateTime<Utc>>,
    #[serde(default)]
    pub note: Option<String>,
}

/// The profiles stage `i` runs on, given what the stages before it did.
pub fn who_for(stage: &Stage, before: Option<&StageRun>) -> Vec<String> {
    match (stage.who, before) {
        (Who::Chosen, _) => stage.profile_ids.clone(),
        (_, None) => vec![],
        (Who::Same, Some(b)) => b.ids.clone(),
        (Who::Passed, Some(b)) => b.passed.clone(),
        (Who::Failed, Some(b)) => b.failed.clone(),
    }
}

pub fn save_run(conn: &Connection, run: &PlanRun) -> Result<()> {
    conn.execute(
        "INSERT INTO plan_runs (id, plan_id, started_at, data) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![run.id, run.plan_id, run.started_at.to_rfc3339(), serde_json::to_string(run)?],
    )?;
    conn.execute(
        "DELETE FROM plan_runs WHERE id NOT IN (SELECT id FROM plan_runs ORDER BY started_at DESC LIMIT ?1) AND json_extract(data, '$.status') != 'running'",
        [PLAN_RUNS_KEPT as i64],
    )?;
    Ok(())
}

/// Newest first; one plan's runs, or all: the last 50, and any still going however old (a plan can wait for days).
pub fn list_runs(conn: &Connection, plan_id: Option<&str>) -> Result<Vec<PlanRun>> {
    let mut st = conn.prepare(
        "SELECT data FROM plan_runs WHERE (?1 IS NULL OR plan_id = ?1) AND (json_extract(data, '$.status') = 'running'
         OR id IN (SELECT id FROM plan_runs WHERE ?1 IS NULL OR plan_id = ?1 ORDER BY started_at DESC LIMIT 50)) ORDER BY started_at DESC",
    )?;
    let rows = st.query_map(params![plan_id], |r| r.get::<_, String>(0))?;
    Ok(rows.filter_map(|s| s.ok().and_then(|s| serde_json::from_str(&s).ok())).collect())
}

/// At startup nothing is running: a plan run still marked so was cut off when Masq closed.
pub fn interrupt_stale(conn: &Connection) -> Result<()> {
    for mut r in list_runs(conn, None)?.into_iter().filter(|r| r.status == "running") {
        r.status = "interrupted".into();
        r.ended_at = Some(Utc::now());
        r.waiting_until = None;
        r.note = Some("Masq closed during the plan.".into());
        for s in r.stages.iter_mut().filter(|s| matches!(s.status.as_str(), "waiting" | "running")) {
            s.status = "stopped".into();
        }
        save_run(conn, &r)?;
    }
    Ok(())
}

/// Plans running now, and those asked to stop.
#[derive(Default)]
pub struct PlanState {
    active: Mutex<HashMap<String, PlanRun>>,
    stopping: Mutex<HashSet<String>>,
}

/// The time of day, with the day when it isn't today (a wait can be a week).
fn clock(t: DateTime<Utc>) -> String {
    let t = t.with_timezone(&Local);
    t.format(if t.date_naive() == Local::now().date_naive() { "%H:%M" } else { "%-d %b %H:%M" }).to_string()
}

impl Core {
    pub fn plans(&self) -> Result<Vec<Plan>> {
        self.with_db(list)
    }

    pub fn save_plan(&self, plan: Plan) -> Result<Plan> {
        for s in &plan.stages {
            if !s.flow_id.is_empty() {
                self.with_db(|c| automation::get_flow(c, &s.flow_id))?;
            }
        }
        let saved = self.with_db(|c| save(c, plan))?;
        (self.notify)("plans-changed", Value::Null);
        Ok(saved)
    }

    pub fn delete_plan(&self, id: &str) -> Result<()> {
        if self.plan_state.active.lock().unwrap().values().any(|r| r.plan_id == id) {
            bail!("This plan is running. Stop it first.");
        }
        self.with_db(|c| delete(c, id))?;
        (self.notify)("plans-changed", Value::Null);
        (self.notify)("schedules-changed", Value::Null);
        Ok(())
    }

    /// Recent plan runs, newest first; those going on as they are right now.
    pub fn plan_runs(&self, plan_id: Option<&str>) -> Result<Vec<PlanRun>> {
        let live = self.plan_state.active.lock().unwrap().clone();
        let stored = self.with_db(|c| list_runs(c, plan_id))?;
        Ok(stored.into_iter().map(|r| live.get(&r.id).cloned().unwrap_or(r)).collect())
    }

    pub(crate) fn plan_going(&self, schedule_id: &str) -> bool {
        self.plan_state.active.lock().unwrap().values().any(|r| r.schedule_id.as_deref() == Some(schedule_id))
    }

    fn plan_changed(&self, id: &str) {
        let copy = self.plan_state.active.lock().unwrap().get(id).cloned();
        if let Some(r) = copy {
            let _ = self.with_db(|c| save_run(c, &r));
        }
        (self.notify)("plans-changed", json!(id));
    }

    fn plan_edit(&self, id: &str, f: impl FnOnce(&mut PlanRun)) {
        if let Some(r) = self.plan_state.active.lock().unwrap().get_mut(id) {
            f(r);
        }
        self.plan_changed(id);
    }

    fn plan_stop_asked(&self, id: &str) -> bool {
        self.plan_state.stopping.lock().unwrap().contains(id)
    }

    /// Starts a plan and returns its run's id at once.
    pub async fn plan_start(self: &Arc<Self>, plan_id: &str, trigger: &str, schedule_id: Option<String>) -> Result<String> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let mut plan = self.with_db(|c| get(c, plan_id))?;
        check(&mut plan)?;
        let mut stages = Vec::new();
        for (i, s) in plan.stages.iter().enumerate() {
            let flow = self.with_db(|c| automation::get_flow(c, &s.flow_id)).map_err(|_| anyhow!("The flow of stage {} was deleted. Choose another.", i + 1))?;
            stages.push(StageRun {
                flow_id: s.flow_id.clone(),
                flow_name: flow["name"].as_str().unwrap_or("Untitled flow").to_string(),
                status: "waiting".into(),
                ..Default::default()
            });
        }
        let id = uuid::Uuid::new_v4().to_string();
        let run = {
            // Looked for and added under one lock: started twice at the same moment, it runs once.
            let mut active = self.plan_state.active.lock().unwrap();
            if active.values().any(|r| r.plan_id == plan.id) {
                bail!("This plan is running already.");
            }
            let run = PlanRun {
                id: id.clone(),
                plan_id: plan.id.clone(),
                plan_name: plan.name.clone(),
                trigger: trigger.into(),
                schedule_id,
                started_at: Utc::now(),
                ended_at: None,
                status: "running".into(),
                stage: 0,
                stages,
                waiting_until: None,
                note: None,
            };
            active.insert(id.clone(), run.clone());
            run
        };
        if let Err(e) = self.with_db(|c| save_run(c, &run)) {
            self.plan_state.active.lock().unwrap().remove(&id);
            return Err(e);
        }
        (self.notify)("plans-changed", json!(id));
        let core = self.clone();
        let rid = id.clone();
        tokio::spawn(async move { core.drive_plan(rid, plan).await });
        Ok(id)
    }

    pub async fn plan_stop(&self, id: &str) -> Result<()> {
        let current = {
            let active = self.plan_state.active.lock().unwrap();
            let r = active.get(id).ok_or(crate::db::Missing("That plan isn't running"))?;
            r.stages.get(r.stage).and_then(|s| s.run_id.clone())
        };
        self.plan_state.stopping.lock().unwrap().insert(id.to_string());
        if let Some(run_id) = current {
            let _ = self.run_stop(&run_id).await;
        }
        self.plan_edit(id, |r| r.note = Some("Stopping…".into()));
        Ok(())
    }

    /// Waits `secs`, or less when the plan is stopped. False when it was.
    async fn plan_wait(&self, id: &str, secs: u64) -> bool {
        let until = Utc::now() + Duration::seconds(secs as i64);
        if secs > 0 {
            self.plan_edit(id, |r| {
                r.waiting_until = Some(until);
                r.note = Some(format!("Waiting until {} before the next stage.", clock(until)));
            });
        }
        while Utc::now() < until && !self.plan_stop_asked(id) && !self.quitting() {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
        self.plan_edit(id, |r| {
            r.waiting_until = None;
            r.note = None;
        });
        !self.plan_stop_asked(id)
    }

    async fn drive_plan(self: Arc<Self>, id: String, plan: Plan) {
        let (status, note) = self.plan_stages(&id, &plan).await;
        let stopped = self.plan_state.stopping.lock().unwrap().remove(&id);
        // Cut off by a quit, it says what one found cut off at the next start says (`interrupt_stale`).
        let quit = !stopped && status != "done" && self.quitting();
        let (status, note) = if quit {
            ("interrupted".to_string(), Some("Masq closed during the plan.".to_string()))
        } else {
            (if stopped { "stopped".to_string() } else { status }, note)
        };
        self.plan_edit(&id, |r| {
            r.status = status;
            r.ended_at = Some(Utc::now());
            r.waiting_until = None;
            r.note = note;
            for s in r.stages.iter_mut().filter(|s| s.status == "waiting") {
                s.status = if stopped || quit { "stopped" } else { "skipped" }.into();
            }
        });
        self.plan_state.active.lock().unwrap().remove(&id);
        (self.notify)("plans-changed", json!(id));
    }

    /// Runs the stages in turn: how the plan ended, and why.
    async fn plan_stages(self: &Arc<Self>, id: &str, plan: &Plan) -> (String, Option<String>) {
        let mut before: Option<StageRun> = None;
        for (i, stage) in plan.stages.iter().enumerate() {
            if self.plan_stop_asked(id) || self.quitting() {
                return ("stopped".into(), None);
            }
            // Asked at each stage: a profile can be deleted while the plan waits, or while a stage before runs.
            let known: HashSet<String> = self.list().unwrap_or_default().into_iter().map(|p| p.id).collect();
            let mut ids = who_for(stage, before.as_ref());
            let gone = ids.len();
            ids.retain(|p| known.contains(p));
            let gone = gone - ids.len();
            self.plan_edit(id, |r| {
                r.stage = i;
                r.stages[i].ids = ids.clone();
            });
            if ids.is_empty() {
                let why = match stage.who {
                    Who::Passed => "No profile passed the stage before.",
                    Who::Failed => "No profile failed the stage before.",
                    _ if gone > 0 => "Its profiles were deleted.",
                    _ => "It had no profiles to run on.",
                };
                self.plan_edit(id, |r| {
                    r.stages[i].status = "skipped".into();
                    r.stages[i].note = Some(why.into());
                });
                before = self.plan_state.active.lock().unwrap().get(id).map(|r| r.stages[i].clone());
                continue;
            }
            let req = RunRequest {
                flow_id: Some(stage.flow_id.clone()),
                profile_ids: ids.clone(),
                concurrency: Some(stage.groups.size),
                groups: Some(stage.groups.clone()),
                trigger: Some(if plan_scheduled(self, id) { "schedule" } else { "plan" }.into()),
                plan_run: Some(id.to_string()),
                ..Default::default()
            };
            let run_id = match self.run_start(req).await {
                Ok(r) => r,
                Err(e) => {
                    let msg = format!("{e:#}");
                    self.plan_edit(id, |r| {
                        r.stages[i].status = "failed".into();
                        r.stages[i].note = Some(msg.clone());
                    });
                    return ("failed".into(), Some(format!("Stage {} couldn't start: {msg}", i + 1)));
                }
            };
            self.plan_edit(id, |r| {
                r.stages[i].status = "running".into();
                r.stages[i].run_id = Some(run_id.clone());
                r.stages[i].note = (gone > 0).then(|| format!("{gone} of its profiles were deleted and are left out."));
            });
            // Asked to stop between the check above and the run being known: stop it now.
            if self.plan_stop_asked(id) {
                let _ = self.run_stop(&run_id).await;
            }
            while self.active.lock().unwrap().contains_key(&run_id) {
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
            let Ok(run) = self.run(&run_id) else { return ("failed".into(), Some("The stage's run went missing.".into())) };
            let passed: Vec<String> = run.items.iter().filter(|x| x.status == ItemStatus::Ok).map(|x| x.profile_id.clone()).collect();
            let failed: Vec<String> = run.items.iter().filter(|x| x.status == ItemStatus::Failed).map(|x| x.profile_id.clone()).collect();
            let run_stopped = run.status != "done";
            self.plan_edit(id, |r| {
                let s = &mut r.stages[i];
                s.status = if run_stopped { "stopped" } else if !failed.is_empty() && passed.is_empty() { "failed" } else { "done" }.into();
                s.passed = passed.clone();
                s.failed = failed.clone();
            });
            before = self.plan_state.active.lock().unwrap().get(id).map(|r| r.stages[i].clone());
            if run_stopped {
                return ("stopped".into(), Some(format!("Stage {}'s run was stopped.", i + 1)));
            }
            if stage.on_fail == OnFail::Stop && !failed.is_empty() {
                let n = failed.len();
                return ("failed".into(), Some(format!("Ended after stage {}: {n} profile{} failed.", i + 1, if n == 1 { "" } else { "s" })));
            }
            if i + 1 < plan.stages.len() && !self.plan_wait(id, between(stage.after_min, stage.after_max, automation::chance())).await {
                return ("stopped".into(), None);
            }
        }
        ("done".into(), None)
    }
}

fn plan_scheduled(core: &Core, id: &str) -> bool {
    core.plan_state.active.lock().unwrap().get(id).map(|r| r.trigger == "schedule").unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stage(who: Who, ids: &[&str]) -> Stage {
        Stage { flow_id: "f".into(), who, profile_ids: ids.iter().map(|s| s.to_string()).collect(), ..Default::default() }
    }

    #[test]
    fn a_plan_is_checked_and_tidied() {
        let mut p = Plan { name: "  ".into(), ..Default::default() };
        assert!(check(&mut p).unwrap_err().to_string().contains("Add a stage"));
        p.stages = vec![stage(Who::Same, &[])];
        assert!(check(&mut p).unwrap_err().to_string().contains("Stage 1 has no stage before"));
        p.stages = vec![stage(Who::Chosen, &[])];
        assert!(check(&mut p).unwrap_err().to_string().contains("Choose the profiles for stage 1"));
        p.stages = vec![stage(Who::Chosen, &["a", "b", "a"]), Stage { flow_id: String::new(), ..stage(Who::Passed, &[]) }];
        assert!(check(&mut p).unwrap_err().to_string().contains("Choose a flow for stage 2"));
        p.stages[1].flow_id = "g".into();
        p.stages[1].groups.size = 0;
        assert!(check(&mut p).unwrap_err().to_string().contains("Stage 2: Run 1 to 20"));
        p.stages[1].groups = Groups { mode: GroupMode::Rolling, size: 2, gap_min: 600, gap_max: 60 };
        p.stages[0].after_max = MAX_WAIT + 1;
        assert!(check(&mut p).unwrap_err().to_string().contains("a week at most"));
        p.stages[0].after_max = 300;
        check(&mut p).unwrap();
        assert_eq!(p.name, "Untitled plan");
        assert_eq!(p.stages[0].profile_ids, ["a", "b"], "a profile chosen twice runs once");
        assert_eq!((p.stages[1].groups.gap_min, p.stages[1].groups.gap_max), (60, 600), "a wait written backwards is turned round");
    }

    #[test]
    fn each_stage_runs_on_the_profiles_it_asks_for() {
        let before = StageRun { ids: vec!["a".into(), "b".into(), "c".into()], passed: vec!["a".into()], failed: vec!["b".into()], ..Default::default() };
        assert_eq!(who_for(&stage(Who::Chosen, &["x"]), Some(&before)), ["x"]);
        assert_eq!(who_for(&stage(Who::Same, &["x"]), Some(&before)), ["a", "b", "c"]);
        assert_eq!(who_for(&stage(Who::Passed, &[]), Some(&before)), ["a"]);
        assert_eq!(who_for(&stage(Who::Failed, &[]), Some(&before)), ["b"]);
        assert!(who_for(&stage(Who::Passed, &[]), None).is_empty());
        assert_eq!(between(60, 120, 0.0), 60);
        assert_eq!(between(120, 60, 0.999), 120);
        assert_eq!(between(30, 30, 0.5), 30);
    }

    #[test]
    fn plans_are_stored_and_take_their_schedules_when_deleted() {
        let conn = crate::db::memory();
        let p = save(&conn, Plan { name: "Day".into(), stages: vec![stage(Who::Chosen, &["a"])], ..Default::default() }).unwrap();
        assert_eq!(get(&conn, &p.id).unwrap().name, "Day");
        let sched = automation::save_schedule(&conn, automation::Schedule { plan_id: Some(p.id.clone()), ..Default::default() }).unwrap();
        let other = automation::save_schedule(&conn, automation::Schedule { flow_id: "f".into(), profile_ids: vec!["a".into()], ..Default::default() }).unwrap();
        delete(&conn, &p.id).unwrap();
        assert!(get(&conn, &p.id).is_err());
        let left: Vec<String> = automation::list_schedules(&conn).unwrap().into_iter().map(|s| s.id).collect();
        assert_eq!(left, [other.id], "only the plan's schedule goes: {}", sched.id);
    }

    #[test]
    fn a_deleted_profile_leaves_the_plans_that_have_others() {
        let conn = crate::db::memory();
        let p = save(&conn, Plan { name: "Day".into(), stages: vec![stage(Who::Chosen, &["a", "b"]), stage(Who::Chosen, &["a"]), stage(Who::Passed, &[])], ..Default::default() }).unwrap();
        automation::forget_profile(&conn, "a").unwrap();
        let left: Vec<Vec<String>> = get(&conn, &p.id).unwrap().stages.into_iter().map(|s| s.profile_ids).collect();
        assert_eq!(left, [vec!["b".to_string()], vec!["a".into()], vec![]], "a stage with nobody else is still skipped, saying why, and the rest of the plan runs");
    }

    #[test]
    fn plan_runs_cut_off_by_a_quit_are_marked() {
        let conn = crate::db::memory();
        let run = PlanRun {
            id: "r".into(), plan_id: "p".into(), plan_name: "P".into(), trigger: "manual".into(), schedule_id: None, started_at: Utc::now(),
            ended_at: None, status: "running".into(), stage: 0, waiting_until: None, note: None,
            stages: vec![StageRun { status: "running".into(), ..Default::default() }, StageRun { status: "waiting".into(), ..Default::default() }],
        };
        save_run(&conn, &run).unwrap();
        interrupt_stale(&conn).unwrap();
        let r = &list_runs(&conn, Some("p")).unwrap()[0];
        assert_eq!(r.status, "interrupted");
        assert!(r.stages.iter().all(|s| s.status == "stopped"));
    }

    fn plan_run(id: &str, plan: &str, at: i64, status: &str) -> PlanRun {
        PlanRun {
            id: id.into(), plan_id: plan.into(), plan_name: "P".into(), trigger: "manual".into(), schedule_id: None, started_at: DateTime::from_timestamp(at, 0).unwrap(),
            ended_at: None, status: status.into(), stage: 0, stages: vec![StageRun { status: status.into(), ..Default::default() }], waiting_until: None, note: None,
        }
    }

    /// A plan may wait a week between stages: many newer runs don't push it off the list, nor past the mark for a quit.
    #[test]
    fn a_plan_still_going_stays_listed_however_many_ran_since() {
        let conn = crate::db::memory();
        save_run(&conn, &plan_run("long", "p", 1000, "running")).unwrap();
        for i in 0..60 {
            save_run(&conn, &plan_run(&format!("r{i}"), "q", 2000 + i, "done")).unwrap();
        }
        let runs = list_runs(&conn, None).unwrap();
        assert_eq!((runs.len(), runs[0].id.as_str(), runs[50].id.as_str()), (51, "r59", "long"));
        assert_eq!(list_runs(&conn, Some("q")).unwrap().len(), 50);
        interrupt_stale(&conn).unwrap();
        assert_eq!(list_runs(&conn, Some("p")).unwrap()[0].status, "interrupted");
    }

    #[test]
    fn a_wait_past_today_says_which_day() {
        let now = Local::now();
        assert_eq!(clock(now.with_timezone(&Utc)), now.format("%H:%M").to_string());
        let later = now + Duration::days(3);
        assert_eq!(clock(later.with_timezone(&Utc)), later.format("%-d %b %H:%M").to_string());
    }

    fn core(tmp: &tempfile::TempDir) -> Arc<Core> {
        Core::open(crate::paths::Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
                   Arc::new(|_| {}), Arc::new(|_| {}), Arc::new(|_| {}), Arc::new(|_, _| {})).unwrap()
    }

    /// Two clicks on Run, or a click as its schedule comes due: one of them starts the plan.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_plan_asked_for_twice_at_once_starts_once() {
        let tmp = tempfile::tempdir().unwrap();
        let core = core(&tmp);
        let flow = core.save_flow(json!({ "name": "F", "steps": [] })).unwrap();
        let mut s = stage(Who::Chosen, &["gone"]);
        s.flow_id = flow["id"].as_str().unwrap().into();
        for _ in 0..20 {
            let plan = core.save_plan(Plan { name: "P".into(), stages: vec![s.clone(); 8], ..Default::default() }).unwrap();
            let go = |core: Arc<Core>, id: String| tokio::spawn(async move { core.plan_start(&id, "manual", None).await });
            let (a, b) = (go(core.clone(), plan.id.clone()), go(core.clone(), plan.id.clone()));
            let (a, b) = (a.await.unwrap(), b.await.unwrap());
            // Its profile is gone, so it ends at once: a second start after that is a new run, not one beside it.
            let mut runs = core.plan_runs(Some(&plan.id)).unwrap();
            while runs.iter().any(|r| r.status == "running") {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                runs = core.plan_runs(Some(&plan.id)).unwrap();
            }
            assert!(a.is_ok() || b.is_ok());
            if let [x, y] = &runs[..] {
                assert!(x.started_at >= y.ended_at.unwrap(), "two runs of one plan at the same time");
            }
        }
    }

    #[tokio::test]
    async fn a_plan_cut_off_by_closing_masq_says_so() {
        let tmp = tempfile::tempdir().unwrap();
        let core = core(&tmp);
        let plan = Plan { id: "p".into(), name: "P".into(), stages: vec![stage(Who::Chosen, &["a"])] };
        let mut run = plan_run("r", "p", 1000, "running");
        run.stages[0].status = "waiting".into();
        core.plan_state.active.lock().unwrap().insert("r".into(), run);
        core.begin_quit();
        core.clone().drive_plan("r".into(), plan).await;
        let r = &core.plan_runs(Some("p")).unwrap()[0];
        assert_eq!((r.status.as_str(), r.note.as_deref()), ("interrupted", Some("Masq closed during the plan.")));
        assert_eq!(r.stages[0].status, "stopped");
    }
}
