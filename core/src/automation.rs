//! Saved flows, each profile's data for them, schedules, and the history of runs.
//!
//! A flow is a JSON document the runner understands (steps, variables, settings); here it is stored
//! and passed along as is. What this file knows about is everything around it: who gets which
//! values, when it runs, and what happened.
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Datelike, Duration, NaiveTime, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// Finished runs kept in the history.
pub const RUNS_KEPT: usize = 200;
/// Log lines kept per profile in a run.
pub const LOG_CAP: usize = 300;
/// Previous saved versions kept per flow.
pub const FLOW_VERSIONS_KEPT: usize = 20;

/// Metadata for one saved version of a flow.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FlowVersionSummary {
    pub id: String,
    pub flow_id: String,
    pub saved_at: String,
    pub name: String,
    pub steps_count: usize,
    pub vars_count: usize,
}

/// Metadata for one deleted flow sitting in Trash.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TrashedFlowSummary {
    pub id: String,
    pub name: String,
    pub deleted_at: String,
    pub steps_count: usize,
    pub vars_count: usize,
    pub schedules_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

fn flow_without_timestamp(flow: &Value) -> Value {
    let mut copy = flow.clone();
    if let Some(obj) = copy.as_object_mut() {
        obj.remove("updated_at");
    }
    copy
}

fn flow_step_count(flow: &Value) -> usize {
    fn count(steps: &Value) -> usize {
        steps
            .as_array()
            .into_iter()
            .flatten()
            .map(|s| {
                let nested: usize = s["branches"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|b| count(&b["steps"]))
                    .sum();
                1 + nested
            })
            .sum()
    }
    count(&flow["steps"])
}

fn flow_var_count(flow: &Value) -> usize {
    flow["vars"].as_array().map(|a| a.len()).unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Flows
// ---------------------------------------------------------------------------

pub fn list_flows(conn: &Connection) -> Result<Vec<Value>> {
    let mut st = conn.prepare("SELECT data FROM flows")?;
    let mut flows: Vec<Value> = st
        .query_map([], |r| r.get::<_, String>(0))?
        .filter_map(|s| s.ok().and_then(|s| serde_json::from_str(&s).ok()))
        .collect();
    flows.sort_by_key(|f| f["name"].as_str().unwrap_or("").to_lowercase());
    Ok(flows)
}

pub fn get_flow(conn: &Connection, id: &str) -> Result<Value> {
    let data: Option<String> = conn.query_row("SELECT data FROM flows WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    Ok(serde_json::from_str(&data.ok_or(crate::db::Missing("That flow no longer exists"))?)?)
}

/// Stores a flow, giving a new one its id. Returns it as stored.
pub fn save_flow(conn: &Connection, mut flow: Value) -> Result<Value> {
    let obj = flow.as_object_mut().ok_or_else(|| anyhow!("A flow must be an object"))?;
    if obj.get("id").and_then(Value::as_str).unwrap_or("").is_empty() {
        obj.insert("id".into(), json!(uuid::Uuid::new_v4().to_string()));
    }
    let name = obj.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if name.is_empty() {
        bail!("Give the flow a name.");
    }
    obj.insert("name".into(), json!(name));
    if !obj.get("steps").map(Value::is_array).unwrap_or(false) {
        obj.insert("steps".into(), json!([]));
    }
    obj.insert("updated_at".into(), json!(Utc::now()));
    let id = obj["id"].as_str().unwrap().to_string();
    // A per-profile variable renamed since the flow was last saved says so (`was`, which isn't kept): its profiles'
    // values on the Data tab, which are held by name, move to the new name with it.
    let mut renamed: Vec<(String, String)> = Vec::new();
    for var in obj.get_mut("vars").and_then(Value::as_array_mut).into_iter().flatten().filter_map(Value::as_object_mut) {
        if let (Some(Value::String(was)), Some(name)) = (var.remove("was"), var.get("name").and_then(Value::as_str)) {
            if !name.is_empty() && name != was {
                renamed.push((was, name.to_string()));
            }
        }
    }
    let tx = conn.unchecked_transaction()?;
    // Keep the previous saved copy in version history whenever the flow actually changed.
    if let Some(prev_raw) = tx.query_row("SELECT data FROM flows WHERE id = ?1", [&id], |r| r.get::<_, String>(0)).optional()? {
        if let Ok(prev) = serde_json::from_str::<Value>(&prev_raw) {
            if flow_without_timestamp(&prev) != flow_without_timestamp(&flow) {
                let prev_name = prev["name"].as_str().unwrap_or("Untitled flow").to_string();
                let ver_id = uuid::Uuid::new_v4().to_string();
                let saved_at = Utc::now().to_rfc3339();
                tx.execute(
                    "INSERT INTO flow_versions (id, flow_id, saved_at, name, data) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![ver_id, id, saved_at, prev_name, prev_raw],
                )?;
                tx.execute(
                    "DELETE FROM flow_versions WHERE flow_id = ?1 AND id NOT IN (
                        SELECT id FROM flow_versions WHERE flow_id = ?1 ORDER BY saved_at DESC, rowid DESC LIMIT ?2
                    )",
                    params![id, FLOW_VERSIONS_KEPT as i64],
                )?;
            }
        }
    }
    if !renamed.is_empty() {
        let ids: Vec<String> = flow_data(&tx, &id)?.into_keys().collect();
        for profile_id in ids {
            put_data(&tx, &id, &profile_id, |d| {
                // All taken out first, so that two variables that swapped names each get the other's values.
                let old: Vec<Option<Value>> = renamed.iter().map(|(was, _)| d.vars.remove(was)).collect();
                for ((_, name), value) in renamed.iter().zip(old) {
                    if let Some(value) = value.filter(|_| !d.vars.contains_key(name)) {
                        d.vars.insert(name.clone(), value);
                    }
                }
            })?;
        }
    }
    tx.execute(
        "INSERT INTO flows (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![id, flow.to_string()],
    )?;
    tx.commit()?;
    Ok(flow)
}

/// Moves a flow to Trash along with its per-profile data and schedules. Past runs stay in the history,
/// and version history stays linked so restoring brings everything back.
pub fn delete_flow(conn: &Connection, id: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let raw: String = tx
        .query_row("SELECT data FROM flows WHERE id = ?1", [id], |r| r.get(0))
        .optional()?
        .ok_or(crate::db::Missing("That flow no longer exists"))?;
    let flow: Value = serde_json::from_str(&raw)?;
    let name = flow["name"].as_str().unwrap_or("Untitled flow").to_string();
    let mut st = tx.prepare("SELECT profile_id, data FROM flow_data WHERE flow_id = ?1")?;
    let data_rows: Vec<(String, String)> = st
        .query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .filter_map(|r| r.ok())
        .collect();
    drop(st);
    let data_json = serde_json::to_string(&data_rows)?;
    let schedules: Vec<Schedule> = list_schedules(&tx)?.into_iter().filter(|s| s.flow_id == id).collect();
    let schedules_json = serde_json::to_string(&schedules)?;
    let deleted_at = Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO flow_trash (id, deleted_at, name, data, flow_data, schedules) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at, name = excluded.name,
         data = excluded.data, flow_data = excluded.flow_data, schedules = excluded.schedules",
        params![id, deleted_at, name, raw, data_json, schedules_json],
    )?;
    tx.execute("DELETE FROM flows WHERE id = ?1", [id])?;
    tx.execute("DELETE FROM flow_data WHERE flow_id = ?1", [id])?;
    for s in &schedules {
        tx.execute("DELETE FROM schedules WHERE id = ?1", [&s.id])?;
    }
    tx.commit()?;
    Ok(())
}

pub fn list_flow_versions(conn: &Connection, flow_id: &str) -> Result<Vec<FlowVersionSummary>> {
    let mut st = conn.prepare(
        "SELECT id, flow_id, saved_at, name, data FROM flow_versions WHERE flow_id = ?1 ORDER BY saved_at DESC, rowid DESC",
    )?;
    let rows = st.query_map([flow_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (id, flow_id, saved_at, name, raw) = row;
        let flow: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        out.push(FlowVersionSummary {
            id,
            flow_id,
            saved_at,
            name,
            steps_count: flow_step_count(&flow),
            vars_count: flow_var_count(&flow),
        });
    }
    Ok(out)
}

pub fn get_flow_version(conn: &Connection, version_id: &str) -> Result<Value> {
    let raw: Option<String> = conn
        .query_row("SELECT data FROM flow_versions WHERE id = ?1", [version_id], |r| r.get(0))
        .optional()?;
    Ok(serde_json::from_str(
        &raw.ok_or(crate::db::Missing("That flow version no longer exists"))?,
    )?)
}

/// Restores a saved version back over its flow. Calls `save_flow`, so the current flow is saved as a new version first.
pub fn restore_flow_version(conn: &Connection, flow_id: Option<&str>, version_id: &str) -> Result<Value> {
    let (owner_id, raw): (String, String) = conn
        .query_row("SELECT flow_id, data FROM flow_versions WHERE id = ?1", [version_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or(crate::db::Missing("That flow version no longer exists"))?;
    if let Some(expected) = flow_id {
        if owner_id != expected {
            return Err(crate::db::Missing("That flow version doesn't belong to this flow").into());
        }
    }
    let mut flow: Value = serde_json::from_str(&raw)?;
    if let Some(obj) = flow.as_object_mut() {
        obj.insert("id".into(), json!(owner_id));
    }
    save_flow(conn, flow)
}

pub fn list_flow_trash(conn: &Connection) -> Result<Vec<TrashedFlowSummary>> {
    let mut st = conn.prepare("SELECT id, deleted_at, name, data, schedules FROM flow_trash ORDER BY deleted_at DESC, rowid DESC")?;
    let rows = st.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (id, deleted_at, name, raw, sched_raw) = row;
        let flow: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
        let scheds: Vec<Schedule> = serde_json::from_str(&sched_raw).unwrap_or_default();
        let kind = flow["kind"].as_str().map(String::from);
        out.push(TrashedFlowSummary {
            id,
            name,
            deleted_at,
            steps_count: flow_step_count(&flow),
            vars_count: flow_var_count(&flow),
            schedules_count: scheds.len(),
            kind,
        });
    }
    Ok(out)
}

/// Restores a deleted flow from Trash along with its per-profile data and schedules (schedules come back disabled).
pub fn restore_deleted_flow(conn: &Connection, id: &str) -> Result<Value> {
    let tx = conn.unchecked_transaction()?;
    let (raw, data_raw, sched_raw): (String, String, String) = tx
        .query_row(
            "SELECT data, flow_data, schedules FROM flow_trash WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or(crate::db::Missing("That flow isn't in the Trash"))?;
    let mut flow: Value = serde_json::from_str(&raw)?;
    if let Some(obj) = flow.as_object_mut() {
        obj.insert("id".into(), json!(id));
        obj.insert("updated_at".into(), json!(Utc::now()));
    }
    tx.execute(
        "INSERT INTO flows (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![id, flow.to_string()],
    )?;
    let data_rows: Vec<(String, String)> = serde_json::from_str(&data_raw).unwrap_or_default();
    for (profile_id, data) in data_rows {
        tx.execute(
            "INSERT INTO flow_data (flow_id, profile_id, data) VALUES (?1, ?2, ?3)
             ON CONFLICT(flow_id, profile_id) DO UPDATE SET data = excluded.data",
            params![id, profile_id, data],
        )?;
    }
    let schedules: Vec<Schedule> = serde_json::from_str(&sched_raw).unwrap_or_default();
    for mut s in schedules {
        s.enabled = false;
        s.next = None;
        s.note = Some("Restored from Trash — turn on when ready.".into());
        tx.execute(
            "INSERT INTO schedules (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
            params![s.id, serde_json::to_string(&s)?],
        )?;
    }
    tx.execute("DELETE FROM flow_trash WHERE id = ?1", [id])?;
    tx.commit()?;
    Ok(flow)
}

/// Permanently deletes one flow from Trash along with its version history.
pub fn purge_deleted_flow(conn: &Connection, id: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let gone = tx.execute("DELETE FROM flow_trash WHERE id = ?1", [id])?;
    if gone == 0 {
        return Err(crate::db::Missing("That flow isn't in the Trash").into());
    }
    tx.execute("DELETE FROM flow_versions WHERE flow_id = ?1", [id])?;
    tx.execute("DELETE FROM search_events WHERE flow_id = ?1", [id])?;
    let lease_prefix = format!("{id}:%");
    tx.execute("DELETE FROM search_leases WHERE flow_id = ?1 OR flow_id LIKE ?2", rusqlite::params![id, lease_prefix])?;
    tx.commit()?;
    Ok(())
}

/// Permanently deletes every flow in Trash along with their version histories.
pub fn empty_flow_trash(conn: &Connection) -> Result<usize> {
    let tx = conn.unchecked_transaction()?;
    let ids: Vec<String> = tx
        .prepare("SELECT id FROM flow_trash")?
        .query_map([], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .collect();
    for id in &ids {
        tx.execute("DELETE FROM flow_versions WHERE flow_id = ?1", [id])?;
        tx.execute("DELETE FROM search_events WHERE flow_id = ?1", [id])?;
        let lease_prefix = format!("{id}:%");
        tx.execute("DELETE FROM search_leases WHERE flow_id = ?1 OR flow_id LIKE ?2", rusqlite::params![id, lease_prefix])?;
    }
    tx.execute("DELETE FROM flow_trash", [])?;
    tx.commit()?;
    Ok(ids.len())
}

/// A flow as the API may show it: secret values are left out.
pub fn public_flow(flow: &Value) -> Value {
    let mut out = flow.clone();
    if let Some(vars) = out.get_mut("vars").and_then(Value::as_array_mut) {
        for v in vars.iter_mut().filter(|v| v["type"] == "secret") {
            if let Some(o) = v.as_object_mut() {
                o.remove("default");
            }
        }
    }
    out
}

fn secret_names(flow: &Value) -> Vec<String> {
    flow["vars"].as_array().into_iter().flatten().filter(|v| v["type"] == "secret")
        .filter_map(|v| v["name"].as_str().map(String::from)).collect()
}

// ---------------------------------------------------------------------------
// Each profile's values for a flow
// ---------------------------------------------------------------------------

/// What one profile brings to a flow: its own values for the flow's variables (the Data tab), and
/// what the flow stored there on earlier runs (a counter, the last item handled).
#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
pub struct ProfileData {
    #[serde(default)]
    pub vars: Map<String, Value>,
    #[serde(default)]
    pub store: Map<String, Value>,
}

pub fn flow_data(conn: &Connection, flow_id: &str) -> Result<HashMap<String, ProfileData>> {
    let mut st = conn.prepare("SELECT profile_id, data FROM flow_data WHERE flow_id = ?1")?;
    let rows = st.query_map([flow_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    Ok(rows.filter_map(|r| r.ok()).filter_map(|(id, d)| serde_json::from_str(&d).ok().map(|d| (id, d))).collect())
}

fn put_data(conn: &Connection, flow_id: &str, profile_id: &str, f: impl FnOnce(&mut ProfileData)) -> Result<()> {
    let mut data = flow_data(conn, flow_id)?.remove(profile_id).unwrap_or_default();
    f(&mut data);
    if data.vars.is_empty() && data.store.is_empty() {
        conn.execute("DELETE FROM flow_data WHERE flow_id = ?1 AND profile_id = ?2", [flow_id, profile_id])?;
    } else {
        conn.execute(
            "INSERT INTO flow_data (flow_id, profile_id, data) VALUES (?1, ?2, ?3)
             ON CONFLICT(flow_id, profile_id) DO UPDATE SET data = excluded.data",
            params![flow_id, profile_id, serde_json::to_string(&data)?],
        )?;
    }
    Ok(())
}

/// Replaces the Data tab's rows: one set of values per profile. Stored values are kept.
pub fn save_inputs(conn: &Connection, flow_id: &str, rows: &HashMap<String, Map<String, Value>>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in flow_data(&tx, flow_id)?.keys().filter(|id| !rows.contains_key(*id)) {
        put_data(&tx, flow_id, id, |d| d.vars.clear())?;
    }
    for (id, vars) in rows {
        let vars: Map<String, Value> = vars.iter().filter(|(_, v)| !v.is_null() && v.as_str() != Some("")).map(|(k, v)| (k.clone(), v.clone())).collect();
        put_data(&tx, flow_id, id, |d| d.vars = vars)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn save_store(conn: &Connection, flow_id: &str, profile_id: &str, store: Map<String, Value>) -> Result<()> {
    put_data(conn, flow_id, profile_id, |d| d.store = store)
}

/// A deleted profile leaves every flow's data, every run plan and every schedule. A schedule left with no profile is
/// turned off, since it can't run, and says why.
pub fn forget_profile(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute("DELETE FROM flow_data WHERE profile_id = ?1", [profile_id])?;
    for mut s in list_schedules(conn)?.into_iter().filter(|s| s.profile_ids.iter().any(|p| p == profile_id)) {
        s.profile_ids.retain(|p| p != profile_id);
        if s.profile_ids.is_empty() && s.phone_ids.is_empty() {
            s.enabled = false;
            s.next = None;
            s.note = Some("Turned off: its profiles were deleted.".into());
        }
        conn.execute("UPDATE schedules SET data = ?2 WHERE id = ?1", params![s.id, serde_json::to_string(&s)?])?;
    }
    crate::plans::forget_profile(conn, profile_id)
}

/// A phone deleted from Masq leaves every schedule; one left with nothing to run on is turned off, like one whose
/// profiles were deleted. (A phone deleted at Mobilerun itself stays: its part of each run fails and says why.)
pub fn forget_phone(conn: &Connection, phone_id: &str) -> Result<bool> {
    let mut changed = false;
    for mut s in list_schedules(conn)?.into_iter().filter(|s| s.phone_ids.iter().any(|p| p == phone_id)) {
        s.phone_ids.retain(|p| p != phone_id);
        if s.profile_ids.is_empty() && s.phone_ids.is_empty() {
            s.enabled = false;
            s.next = None;
            s.note = Some("Turned off: its phones were deleted.".into());
        }
        conn.execute("UPDATE schedules SET data = ?2 WHERE id = ?1", params![s.id, serde_json::to_string(&s)?])?;
        changed = true;
    }
    Ok(changed)
}

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Rule {
    /// One run at a moment.
    Once { at: DateTime<Utc> },
    /// Again and again, this many minutes after the last run started.
    Every { minutes: u32 },
    /// At a time of day (HH:MM, this computer's clock) on some weekdays (0 is Monday); none listed means every day.
    Daily {
        time: String,
        #[serde(default)]
        days: Vec<u8>,
    },
}

impl Default for Rule {
    fn default() -> Self {
        Rule::Every { minutes: 60 }
    }
}

/// What a schedule does about a time that came and went while Masq was closed (or the computer asleep).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Missed {
    /// Runs as soon as Masq can.
    #[default]
    Run,
    /// Leaves it, and waits for the next time.
    Skip,
}

/// A time is missed when it is found this late: the scheduler looks every 20 seconds while Masq is open.
pub const MISSED_AFTER: Duration = Duration::minutes(5);

fn yes() -> bool {
    true
}

fn three() -> usize {
    3
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Schedule {
    #[serde(default)]
    pub id: String,
    /// The flow it runs; empty when it runs a plan.
    #[serde(default)]
    pub flow_id: String,
    /// The run plan it starts instead of a flow (plans.rs). Its profiles come from the plan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_id: Option<String>,
    #[serde(default)]
    pub profile_ids: Vec<String>,
    /// Mobilerun phones it runs on too, by their Mobilerun id: each runs as a manual run's phone does.
    #[serde(default)]
    pub phone_ids: Vec<String>,
    pub rule: Rule,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default = "three")]
    pub concurrency: usize,
    #[serde(default)]
    pub last_run: Option<DateTime<Utc>>,
    /// When it runs next; None when it has nothing left to do.
    #[serde(default)]
    pub next: Option<DateTime<Utc>>,
    /// Why the last attempt didn't run (the profiles were busy, the flow has a problem).
    #[serde(default)]
    pub note: Option<String>,
    /// Each time starts at a random moment up to this many minutes after the rule's time, so runs don't start on
    /// the dot: daily 09:00 with 120 is between 09:00 and 11:00, every 60 minutes with 30 is 60 to 90 minutes apart.
    #[serde(default)]
    pub spread_minutes: u32,
    #[serde(default)]
    pub missed: Missed,
}

/// A number in [0, 1) for a schedule's spread.
pub fn chance() -> f64 {
    (uuid::Uuid::new_v4().as_u128() % 1_000_000) as f64 / 1_000_000.0
}

/// When the schedule runs next after `after`: the rule's time, plus `pick` (0 to 1) of its spread.
pub fn next_for<Tz: TimeZone>(s: &Schedule, after: DateTime<Tz>, pick: f64) -> Option<DateTime<Utc>> {
    let spread = (s.spread_minutes.min(MAX_SPREAD) as f64 * 60.0 * pick.clamp(0.0, 1.0)) as i64;
    next_due(&s.rule, after).map(|t| t + Duration::seconds(spread))
}

/// A week, in minutes: more would let one time run past the next.
pub const MAX_SPREAD: u32 = 7 * 24 * 60;

/// The first time after `after` the rule asks for, or None when a one-off is past.
pub fn next_due<Tz: TimeZone>(rule: &Rule, after: DateTime<Tz>) -> Option<DateTime<Utc>> {
    match rule {
        Rule::Once { at } => (*at > after.with_timezone(&Utc)).then_some(*at),
        Rule::Every { minutes } => Some(after.with_timezone(&Utc) + Duration::minutes((*minutes).max(1) as i64)),
        Rule::Daily { time, days } => {
            let time = NaiveTime::parse_from_str(time.trim(), "%H:%M").ok()?;
            let tz = after.timezone();
            (0..9).find_map(|d| {
                let date = after.date_naive() + Duration::days(d);
                if !days.is_empty() && !days.contains(&(date.weekday().num_days_from_monday() as u8)) {
                    return None;
                }
                // A time the clocks skip in spring doesn't exist that day: use the same time an hour later.
                let local = tz.from_local_datetime(&date.and_time(time)).earliest()
                    .or_else(|| tz.from_local_datetime(&(date.and_time(time) + Duration::hours(1))).earliest())?;
                (local > after).then(|| local.with_timezone(&Utc))
            })
        }
    }
}

pub fn list_schedules(conn: &Connection) -> Result<Vec<Schedule>> {
    let mut st = conn.prepare("SELECT data FROM schedules")?;
    let mut out: Vec<Schedule> = st.query_map([], |r| r.get::<_, String>(0))?
        .filter_map(|s| s.ok().and_then(|s| serde_json::from_str(&s).ok())).collect();
    // What runs next first; one that is off (no next run) comes after them, not before.
    out.sort_by(|a, b| a.next.is_none().cmp(&b.next.is_none()).then(a.next.cmp(&b.next)).then(a.id.cmp(&b.id)));
    Ok(out)
}

/// What is wrong with a rule as the person wrote it, if anything.
pub fn check_rule(rule: &Rule) -> Result<()> {
    if let Rule::Every { minutes: 0 } = rule {
        bail!("Run it every 1 minute or more.");
    }
    if let Rule::Daily { time, days } = rule {
        if NaiveTime::parse_from_str(time.trim(), "%H:%M").is_err() {
            bail!("Give the time as HH:MM, for example 09:30.");
        }
        if days.iter().any(|d| *d > 6) {
            bail!("Weekdays go from 0 (Monday) to 6 (Sunday).");
        }
    }
    Ok(())
}

/// Turns off a stored schedule whose rule is refused today (saved before that rule was checked), saying why. It is
/// written as it is: `save_schedule` would refuse it, and a schedule that can't be moved on to its next time would
/// come due again at every tick.
pub fn turn_off(conn: &Connection, mut s: Schedule, why: &str) -> Result<()> {
    s.enabled = false;
    s.next = None;
    s.note = Some(format!("Turned off: {why}"));
    conn.execute("UPDATE schedules SET data = ?2 WHERE id = ?1", params![s.id, serde_json::to_string(&s)?])?;
    Ok(())
}

pub fn save_schedule(conn: &Connection, mut s: Schedule) -> Result<Schedule> {
    if s.id.is_empty() {
        s.id = uuid::Uuid::new_v4().to_string();
    }
    if s.plan_id.is_none() && s.profile_ids.is_empty() && s.phone_ids.is_empty() {
        bail!("Choose at least one profile or phone for the schedule.");
    }
    check_rule(&s.rule)?;
    if s.spread_minutes > MAX_SPREAD {
        bail!("Spread the start over a week at most.");
    }
    s.concurrency = s.concurrency.clamp(1, 20);
    conn.execute(
        "INSERT INTO schedules (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![s.id, serde_json::to_string(&s)?],
    )?;
    Ok(s)
}

pub fn delete_schedule(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM schedules WHERE id = ?1", [id])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ItemStatus {
    Queued,
    Starting,
    Running,
    Paused,
    Ok,
    Failed,
    Stopped,
}

impl ItemStatus {
    pub fn finished(self) -> bool {
        matches!(self, ItemStatus::Ok | ItemStatus::Failed | ItemStatus::Stopped)
    }
}

/// One profile's part of a run.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RunItem {
    pub profile_id: String,
    pub profile_name: String,
    pub status: ItemStatus,
    /// Why it is waiting or paused, in a few words.
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub error: Option<Value>,
    #[serde(default)]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub ended_at: Option<DateTime<Utc>>,
    /// The step it is on.
    #[serde(default)]
    pub step: Option<String>,
    #[serde(default)]
    pub steps_run: u64,
    #[serde(default)]
    pub log: Vec<Value>,
    #[serde(default)]
    pub outputs: Value,
    #[serde(default)]
    pub screenshot: Option<String>,
    /// While a sign-up waits for the person to say what to do on a screen it is stuck on (Settings → Sign up, ask
    /// first): the screen, why, and the AI's idea (`{screen, why, suggestion, action}`), for Do it / I'll do it / Stop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rescue: Option<Value>,
    /// While an Ask AI (chat) step waits for an active MCP chat client (e.g. Claude Desktop) to answer a decision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<Value>,
    /// Network bytes transferred through the browser during this profile's part of the run.
    #[serde(default)]
    pub traffic_bytes: u64,
    /// Image/video requests blocked by Data saver during this profile's part of the run.
    #[serde(default)]
    pub traffic_blocked: u64,
}

impl RunItem {
    pub fn new(profile_id: &str, profile_name: &str) -> Self {
        RunItem {
            profile_id: profile_id.into(), profile_name: profile_name.into(), status: ItemStatus::Queued, note: None, error: None,
            started_at: None, ended_at: None, step: None, steps_run: 0, log: Vec::new(), outputs: Value::Null, screenshot: None, rescue: None, question: None,
            traffic_bytes: 0, traffic_blocked: 0,
        }
    }

    pub fn add_log(&mut self, level: &str, message: &str) {
        self.line(level, message, None, None);
    }

    fn line(&mut self, level: &str, message: &str, step: Option<&str>, warn_kind: Option<&str>) {
        let mut entry = json!({ "at": Utc::now(), "level": level, "message": message, "step": step });
        if let Some(k) = warn_kind.filter(|s| !s.is_empty()) {
            entry["kind"] = json!(k);
        }
        self.log.push(entry);
        if self.log.len() > LOG_CAP {
            let extra = self.log.len() - LOG_CAP;
            self.log.drain(..extra);
        }
    }

    /// Takes in one event the runner streamed for this profile's run.
    pub fn apply(&mut self, ev: &Value) {
        let step = ev["step"].as_str();
        // The runner's last events can arrive after its final word (they come by another way). They may still add
        // their lines to the log, but a part that has ended is never shown running or paused again.
        let over = self.status.finished();
        match ev["t"].as_str() {
            Some("step_start") if !over => {
                self.step = step.map(String::from);
                self.steps_run += 1;
                if self.status != ItemStatus::Paused {
                    self.status = ItemStatus::Running;
                }
            }
            Some("step_end") => match ev["status"].as_str() {
                Some("failed") => self.line("error", ev["error"].as_str().unwrap_or("The step failed."), step, None),
                Some("retry") => {
                    // A Fail step's own message may end without a full stop.
                    let why = ev["error"].as_str().unwrap_or("The step failed.").trim_end();
                    let stop = if why.ends_with(['.', '!', '?', '…', ':']) { "" } else { "." };
                    self.line("warn", &format!("{why}{stop} Trying again."), step, None)
                }
                _ => {}
            },
            Some("log") => self.line(ev["level"].as_str().unwrap_or("info"), ev["message"].as_str().unwrap_or(""), step, ev["warn_kind"].as_str()),
            Some("paused") if !over && ev["reason"] == "rescue" => {
                // The message is the question as JSON, sent as an object or as text.
                let q = match &ev["message"] {
                    Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({ "why": s })),
                    Value::Object(_) => ev["message"].clone(),
                    _ => json!({}),
                };
                self.status = ItemStatus::Paused;
                self.note = Some(match q["why"].as_str().filter(|w| !w.is_empty()) {
                    Some(why) => format!("The sign-up needs you: {why}"),
                    None => "The sign-up needs you".to_string(),
                });
                self.rescue = Some(q);
            }
            Some("paused") if !over && ev["reason"] == "chat_question" => {
                let q = match &ev["message"] {
                    Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({ "question": s })),
                    Value::Object(_) => ev["message"].clone(),
                    _ => json!({}),
                };
                self.status = ItemStatus::Paused;
                self.rescue = None;
                self.note = Some(match q["question"].as_str().filter(|w| !w.is_empty()) {
                    Some(text) => format!("Waiting for chat answer: {text}"),
                    None => "Waiting for chat answer".to_string(),
                });
                self.question = Some(q);
            }
            Some("paused") if !over => {
                self.status = ItemStatus::Paused;
                self.rescue = None;
                self.question = None;
                let reason = match ev["reason"].as_str() {
                    Some("challenge") => "A bot check needs you",
                    Some("breakpoint") => "At a breakpoint",
                    Some("step") => "Stepping",
                    _ => "Paused",
                };
                self.note = Some(match ev["message"].as_str().filter(|m| !m.is_empty()) {
                    Some(m) => format!("{reason}: {m}"),
                    None => reason.to_string(),
                });
            }
            Some("resumed") if !over => {
                self.status = ItemStatus::Running;
                self.note = None;
                self.rescue = None;
                self.question = None;
            }
            Some("traffic") => {
                if let Some(b) = ev["bytes"].as_u64() {
                    self.traffic_bytes = self.traffic_bytes.max(b);
                }
                if let Some(blk) = ev["blocked"].as_u64() {
                    self.traffic_blocked = self.traffic_blocked.max(blk);
                }
            }
            _ => {}
        }
    }

    /// The runner's final word on this profile's run.
    pub fn finish(&mut self, result: &Value) {
        self.status = match result["status"].as_str() {
            Some("ok") => ItemStatus::Ok,
            Some("stopped") => ItemStatus::Stopped,
            _ => ItemStatus::Failed,
        };
        self.error = (!result["error"].is_null()).then(|| result["error"].clone());
        self.outputs = result["outputs"].clone();
        self.screenshot = result["screenshot"].as_str().map(String::from);
        self.steps_run = result["steps_run"].as_u64().unwrap_or(self.steps_run);
        if let Some(b) = result["traffic_bytes"].as_u64() {
            self.traffic_bytes = self.traffic_bytes.max(b);
        }
        if let Some(blk) = result["traffic_blocked"].as_u64() {
            self.traffic_blocked = self.traffic_blocked.max(blk);
        }
        self.note = None;
        self.rescue = None;
        self.question = None;
        self.ended_at = Some(Utc::now());
    }

    pub fn fail(&mut self, message: &str) {
        self.status = ItemStatus::Failed;
        self.error = Some(json!({ "type": "launch", "message": message, "step": null }));
        self.line("error", message, None, None);
        self.note = None;
        self.rescue = None;
        self.question = None;
        self.ended_at = Some(Utc::now());
    }
}

/// What a run does when a chosen profile is currently busy (warm-up, sync, another run, recording).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum OnBusy {
    /// Wait in a queue until the profile becomes free (up to 20 min).
    #[default]
    Wait,
    /// If the profile is in a warm-up session, pause the warm-up for the run and resume it afterwards.
    /// Other busy reasons still queue and wait.
    PauseWarmup,
    /// Fail immediately instead of waiting.
    Fail,
}

/// The inputs given when a run started, so "Run Failed Again" can replay them on just the failed profiles.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct RunInputs {
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub vars: Map<String, Value>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub rows: HashMap<String, Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_step: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default)]
    pub keep_open: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_busy: Option<OnBusy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_recovery: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Run {
    pub id: String,
    pub flow_id: String,
    pub flow_name: String,
    /// manual, schedule or api.
    pub trigger: String,
    pub started_at: DateTime<Utc>,
    #[serde(default)]
    pub ended_at: Option<DateTime<Utc>>,
    pub concurrency: usize,
    /// running, done, stopped or interrupted.
    pub status: String,
    pub items: Vec<RunItem>,
    /// The flow exactly as it was run.
    #[serde(default)]
    pub flow: Value,
    /// The schedule that started it, if one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_id: Option<String>,
    /// How it took its profiles in groups, when it did (a run plan's stage).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub groups: Option<crate::plans::Groups>,
    /// The run plan it is a stage of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_run_id: Option<String>,
    /// Inputs passed for this run (kept so failed profiles can be run again with the same data).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs: Option<RunInputs>,
}

impl Run {
    pub fn item_mut(&mut self, profile_id: &str) -> Option<&mut RunItem> {
        self.items.iter_mut().find(|i| i.profile_id == profile_id)
    }

    pub fn active(&self) -> bool {
        self.status == "running"
    }

    /// Without the flow copy and the logs: what a list of runs shows.
    pub fn summary(&self) -> Value {
        json!({
            "id": self.id, "flow_id": self.flow_id, "flow_name": self.flow_name, "trigger": self.trigger, "started_at": self.started_at,
            "ended_at": self.ended_at, "status": self.status, "concurrency": self.concurrency, "plan_run_id": self.plan_run_id,
            "items": self.items.iter().map(|i| json!({
                "profile_id": i.profile_id, "profile_name": i.profile_name, "status": i.status, "note": i.note, "step": i.step,
                "error": i.error.as_ref().map(|e| e["message"].clone()), "rescue": i.rescue, "question": i.question,
                "traffic_bytes": i.traffic_bytes, "traffic_blocked": i.traffic_blocked,
            })).collect::<Vec<_>>(),
        })
    }

    /// For the API: no secret values, in the flow copy, outputs, or saved run inputs.
    pub fn public(&self) -> Value {
        let mut v = serde_json::to_value(self).unwrap_or_default();
        v["flow"] = public_flow(&self.flow);
        let secrets = secret_names(&self.flow);
        for item in v["items"].as_array_mut().into_iter().flatten() {
            if let Some(out) = item["outputs"].as_object_mut() {
                for name in &secrets {
                    out.remove(name);
                }
            }
        }
        if let Some(inputs) = v.get_mut("inputs").and_then(Value::as_object_mut) {
            if let Some(vars) = inputs.get_mut("vars").and_then(Value::as_object_mut) {
                for name in &secrets {
                    vars.remove(name);
                }
            }
            if let Some(rows) = inputs.get_mut("rows").and_then(Value::as_object_mut) {
                for row in rows.values_mut().filter_map(Value::as_object_mut) {
                    for name in &secrets {
                        row.remove(name);
                    }
                }
            }
        }
        v
    }
}

pub fn save_run(conn: &Connection, run: &Run) -> Result<()> {
    conn.execute(
        "INSERT INTO runs (id, flow_id, started_at, data) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![run.id, run.flow_id, run.started_at.to_rfc3339(), serde_json::to_string(run)?],
    )?;
    Ok(())
}

pub fn get_run(conn: &Connection, id: &str) -> Result<Run> {
    let data: Option<String> = conn.query_row("SELECT data FROM runs WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    Ok(serde_json::from_str(&data.ok_or(crate::db::Missing("That run isn't in the history any more"))?)?)
}

/// Newest first; one flow's runs, or all.
pub fn list_runs(conn: &Connection, flow_id: Option<&str>, limit: usize) -> Result<Vec<Run>> {
    let mut st = conn.prepare("SELECT data FROM runs WHERE (?1 IS NULL OR flow_id = ?1) ORDER BY started_at DESC LIMIT ?2")?;
    let rows = st.query_map(params![flow_id, limit as i64], |r| r.get::<_, String>(0))?;
    Ok(rows.filter_map(|s| s.ok().and_then(|s| serde_json::from_str(&s).ok())).collect())
}

/// Forgets the runs past the number kept, and answers the failure screenshots they leave behind (files the caller
/// deletes: they are kept only for a run that can still be looked at).
pub fn prune_runs(conn: &Connection) -> Result<Vec<String>> {
    // A run still going is never pruned, however old it is.
    const OLD: &str = "id NOT IN (SELECT id FROM runs ORDER BY started_at DESC LIMIT ?1) AND json_extract(data, '$.status') != 'running'";
    let shots = conn
        .prepare(&format!("SELECT data FROM runs WHERE {OLD}"))?
        .query_map([RUNS_KEPT as i64], |r| r.get::<_, String>(0))?
        .filter_map(|s| s.ok().and_then(|s| serde_json::from_str::<Run>(&s).ok()))
        .flat_map(|run| run.items.into_iter().filter_map(|i| i.screenshot))
        .collect();
    conn.execute(&format!("DELETE FROM runs WHERE {OLD}"), [RUNS_KEPT as i64])?;
    Ok(shots)
}

/// At startup nothing is running: a run still marked so was cut off when Masq closed.
pub fn interrupt_stale(conn: &Connection) -> Result<()> {
    let mut st = conn.prepare("SELECT data FROM runs WHERE json_extract(data, '$.status') = 'running'")?;
    let stale: Vec<Run> = st.query_map([], |r| r.get::<_, String>(0))?.filter_map(|s| s.ok().and_then(|s| serde_json::from_str(&s).ok())).collect();
    for mut run in stale.into_iter().filter(|r| r.active()) {
        run.status = "interrupted".into();
        run.ended_at = Some(Utc::now());
        for item in run.items.iter_mut().filter(|i| !i.status.finished()) {
            item.status = ItemStatus::Stopped;
            item.note = Some("Masq closed during the run".into());
        }
        save_run(conn, &run)?;
    }
    Ok(())
}

/// The values a profile's run starts with: its own row from the Data tab, then anything given for this run. Of the
/// row, only what the flow's per-profile variables are named today: a value left from a variable that was deleted,
/// or is no longer per profile, isn't on the Data tab any more and must not be used unseen. A variable renamed in a
/// flow run before it is saved (`was`) still finds its values.
pub fn run_vars(flow: &Value, data: Option<&ProfileData>, given: &Map<String, Value>, row: Option<&Map<String, Value>>) -> Map<String, Value> {
    let mut vars = Map::new();
    for var in flow["vars"].as_array().into_iter().flatten().filter(|v| v["per_profile"] == true) {
        let Some(name) = var["name"].as_str() else { continue };
        let stored = data.and_then(|d| d.vars.get(name).or_else(|| d.vars.get(var["was"].as_str()?)));
        if let Some(value) = stored {
            vars.insert(name.to_string(), value.clone());
        }
    }
    vars.extend(given.iter().map(|(k, v)| (k.clone(), v.clone())));
    if let Some(row) = row {
        vars.extend(row.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    vars
}

// ---------------------------------------------------------------------------
// Flow health
// ---------------------------------------------------------------------------

/// Whether a warning log line came from a backup selector or picture fallback.
pub fn is_backup_selector_warning(message: &str) -> bool {
    let low = message.to_ascii_lowercase();
    low.contains("by a fallback way of finding it")
        || low.contains("by its picture: the other ways of finding it found nothing")
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StepHealth {
    pub step_id: String,
    pub label: String,
    pub step_type: String,
    pub failures: u64,
    pub retries: u64,
    pub backup_warnings: u64,
    pub about_to_break: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_failed_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_backup_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_backup_message: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RecentOutcome {
    pub run_id: String,
    pub profile_id: String,
    pub profile_name: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FlowHealth {
    pub flow_id: String,
    pub flow_name: String,
    pub total_runs: u64,
    pub total_items: u64,
    pub passed_items: u64,
    pub failed_items: u64,
    pub stopped_items: u64,
    pub pass_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_failing_step: Option<StepHealth>,
    pub fragile_steps: Vec<StepHealth>,
    pub unattributed_backup_warnings: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_unattributed_backup_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_unattributed_backup_message: Option<String>,
    pub steps: Vec<StepHealth>,
    pub recent: Vec<RecentOutcome>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<String>,
}

fn index_flow_steps(flow: &Value, out: &mut HashMap<String, (String, String)>) {
    fn walk(steps: &Value, out: &mut HashMap<String, (String, String)>) {
        for s in steps.as_array().into_iter().flatten() {
            if let Some(id) = s["id"].as_str().filter(|x| !x.is_empty()) {
                let kind = s["type"].as_str().unwrap_or("step").to_string();
                let note = s["note"].as_str().unwrap_or("").trim().to_string();
                let label = if !note.is_empty() {
                    note
                } else {
                    kind.replace('_', " ")
                };
                out.entry(id.to_string()).or_insert((kind, label));
            }
            for b in s["branches"].as_array().into_iter().flatten() {
                walk(&b["steps"], out);
            }
        }
    }
    walk(&flow["steps"], out);
}

/// Computes health metrics for one flow from stored runs (pass rate, most-failing step, and backup-selector warnings).
pub fn compute_flow_health(flow_id: &str, current_flow: Option<&Value>, runs: &[Run]) -> FlowHealth {
    let mut matching: Vec<&Run> = runs.iter().filter(|r| r.flow_id == flow_id).collect();
    matching.sort_by_key(|r| r.started_at);

    let flow_name = current_flow
        .and_then(|f| f["name"].as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| matching.last().map(|r| r.flow_name.as_str()))
        .unwrap_or("Untitled flow")
        .to_string();

    let mut step_meta: HashMap<String, (String, String)> = HashMap::new();
    if let Some(f) = current_flow {
        index_flow_steps(f, &mut step_meta);
    }
    for r in matching.iter().rev() {
        index_flow_steps(&r.flow, &mut step_meta);
    }

    let mut total_runs = 0u64;
    let mut passed_items = 0u64;
    let mut failed_items = 0u64;
    let mut stopped_items = 0u64;
    let mut unattributed_backup_warnings = 0u64;
    let mut last_unattributed_backup_at: Option<String> = None;
    let mut last_unattributed_backup_message: Option<String> = None;
    let mut last_run_at: Option<String> = None;
    let mut recent: Vec<RecentOutcome> = Vec::new();
    let mut by_step: HashMap<String, StepHealth> = HashMap::new();

    fn get_step<'a>(
        map: &'a mut HashMap<String, StepHealth>,
        meta: &HashMap<String, (String, String)>,
        step_id: &str,
    ) -> &'a mut StepHealth {
        map.entry(step_id.to_string()).or_insert_with(|| {
            let (step_type, label) = meta
                .get(step_id)
                .cloned()
                .unwrap_or_else(|| ("step".to_string(), step_id.to_string()));
            StepHealth {
                step_id: step_id.to_string(),
                label,
                step_type,
                failures: 0,
                retries: 0,
                backup_warnings: 0,
                about_to_break: false,
                last_failed_at: None,
                last_error: None,
                last_backup_at: None,
                last_backup_message: None,
            }
        })
    }

    for run in matching {
        total_runs += 1;
        last_run_at = Some(run.started_at.to_rfc3339());
        for item in &run.items {
            let item_at = item.ended_at.or(item.started_at).unwrap_or(run.started_at).to_rfc3339();
            match item.status {
                ItemStatus::Ok => {
                    passed_items += 1;
                    recent.push(RecentOutcome {
                        run_id: run.id.clone(),
                        profile_id: item.profile_id.clone(),
                        profile_name: item.profile_name.clone(),
                        status: "ok".into(),
                        at: Some(item_at.clone()),
                        step: None,
                        error: None,
                    });
                }
                ItemStatus::Failed => {
                    failed_items += 1;
                    recent.push(RecentOutcome {
                        run_id: run.id.clone(),
                        profile_id: item.profile_id.clone(),
                        profile_name: item.profile_name.clone(),
                        status: "failed".into(),
                        at: Some(item_at.clone()),
                        step: item.error.as_ref().and_then(|e| e["step"].as_str()).map(String::from),
                        error: item.error.as_ref().and_then(|e| e["message"].as_str()).map(String::from),
                    });
                }
                ItemStatus::Stopped => {
                    stopped_items += 1;
                }
                _ => continue,
            }

            let mut logged_error_steps = std::collections::HashSet::new();
            for line in &item.log {
                let level = line["level"].as_str().unwrap_or("");
                let msg = line["message"].as_str().unwrap_or("");
                let step = line["step"].as_str().filter(|s| !s.is_empty());
                let at = line["at"].as_str().map(String::from).unwrap_or_else(|| item_at.clone());
                let kind = line["kind"].as_str().unwrap_or("");

                if level == "error" {
                    if let Some(sid) = step {
                        logged_error_steps.insert(sid.to_string());
                        let entry = get_step(&mut by_step, &step_meta, sid);
                        entry.failures += 1;
                        entry.last_failed_at = Some(at);
                        entry.last_error = Some(msg.to_string());
                    }
                } else if level == "warn" {
                    if kind == "backup_selector" || is_backup_selector_warning(msg) {
                        if let Some(sid) = step {
                            let entry = get_step(&mut by_step, &step_meta, sid);
                            entry.backup_warnings += 1;
                            entry.about_to_break = true;
                            entry.last_backup_at = Some(at);
                            entry.last_backup_message = Some(msg.to_string());
                        } else {
                            unattributed_backup_warnings += 1;
                            last_unattributed_backup_at = Some(at);
                            last_unattributed_backup_message = Some(msg.to_string());
                        }
                    } else if msg.ends_with("Trying again.") {
                        if let Some(sid) = step {
                            let entry = get_step(&mut by_step, &step_meta, sid);
                            entry.retries += 1;
                        }
                    }
                }
            }

            if item.status == ItemStatus::Failed {
                if let Some(err_obj) = item.error.as_ref() {
                    if let Some(sid) = err_obj["step"].as_str().filter(|s| !s.is_empty()) {
                        if !logged_error_steps.contains(sid) {
                            let entry = get_step(&mut by_step, &step_meta, sid);
                            entry.failures += 1;
                            entry.last_failed_at = Some(item_at);
                            entry.last_error = err_obj["message"].as_str().map(String::from);
                        }
                    }
                }
            }
        }
    }

    if recent.len() > 20 {
        let extra = recent.len() - 20;
        recent.drain(..extra);
    }

    let total_items = passed_items + failed_items;
    let pass_rate = (total_items > 0).then(|| ((passed_items as f64 / total_items as f64) * 1000.0).round() / 10.0);

    let mut steps: Vec<StepHealth> = by_step.into_values().collect();
    steps.sort_by(|a, b| {
        b.failures
            .cmp(&a.failures)
            .then_with(|| b.backup_warnings.cmp(&a.backup_warnings))
            .then_with(|| b.retries.cmp(&a.retries))
            .then_with(|| b.last_failed_at.cmp(&a.last_failed_at))
    });

    let top_failing_step = steps
        .iter()
        .filter(|s| s.failures > 0)
        .max_by(|a, b| {
            a.failures
                .cmp(&b.failures)
                .then_with(|| a.last_failed_at.cmp(&b.last_failed_at))
        })
        .cloned();

    let mut fragile_steps: Vec<StepHealth> = steps.iter().filter(|s| s.about_to_break).cloned().collect();
    fragile_steps.sort_by(|a, b| {
        b.backup_warnings
            .cmp(&a.backup_warnings)
            .then_with(|| b.last_backup_at.cmp(&a.last_backup_at))
    });

    FlowHealth {
        flow_id: flow_id.to_string(),
        flow_name,
        total_runs,
        total_items,
        passed_items,
        failed_items,
        stopped_items,
        pass_rate,
        top_failing_step,
        fragile_steps,
        unattributed_backup_warnings,
        last_unattributed_backup_at,
        last_unattributed_backup_message,
        steps,
        recent,
        last_run_at,
    }
}

pub fn compute_all_flows_health(flows: &[Value], runs: &[Run]) -> Vec<FlowHealth> {
    flows
        .iter()
        .filter_map(|f| {
            let id = f["id"].as_str()?;
            Some(compute_flow_health(id, Some(f), runs))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn flow(name: &str) -> Value {
        json!({ "name": name, "vars": [{ "name": "q" }, { "name": "pw", "type": "secret", "default": "hunter2" }], "steps": [{ "id": "s1", "type": "goto", "p": { "url": "https://example.com" } }] })
    }

    #[test]
    fn a_deleted_profile_leaves_its_schedules_and_one_left_empty_turns_off() {
        let conn = crate::db::memory();
        let id = save_flow(&conn, flow("Search")).unwrap()["id"].as_str().unwrap().to_string();
        let mk = |ids: &[&str]| Schedule { id: String::new(), flow_id: id.clone(), profile_ids: ids.iter().map(|s| s.to_string()).collect(), phone_ids: vec![],
                                           rule: Rule::Every { minutes: 30 }, enabled: true, concurrency: 3, last_run: None, next: Some(Utc::now()), note: None, ..Default::default() };
        let both = save_schedule(&conn, mk(&["p1", "p2"])).unwrap();
        let alone = save_schedule(&conn, mk(&["p2"])).unwrap();
        forget_profile(&conn, "p2").unwrap();
        let after: HashMap<String, Schedule> = list_schedules(&conn).unwrap().into_iter().map(|s| (s.id.clone(), s)).collect();
        assert_eq!(after[&both.id].profile_ids, ["p1"]);
        assert!(after[&both.id].enabled);
        assert!(after[&alone.id].profile_ids.is_empty() && !after[&alone.id].enabled && after[&alone.id].next.is_none());
        assert!(after[&alone.id].note.as_deref().unwrap_or("").contains("deleted"));
        let bad_day = Rule::Daily { time: "09:30".into(), days: vec![7] };
        assert!(check_rule(&bad_day).unwrap_err().to_string().contains("Weekdays"), "a bad weekday isn't called a bad time");
        assert!(check_rule(&Rule::Daily { time: "9am".into(), days: vec![] }).unwrap_err().to_string().contains("HH:MM"));
    }

    #[test]
    fn a_schedule_can_run_on_phones_and_a_phone_deleted_here_leaves_it() {
        let conn = crate::db::memory();
        let id = save_flow(&conn, flow("Search")).unwrap()["id"].as_str().unwrap().to_string();
        let mk = |profiles: &[&str], phones: &[&str]| Schedule { id: String::new(), flow_id: id.clone(),
            profile_ids: profiles.iter().map(|s| s.to_string()).collect(), phone_ids: phones.iter().map(|s| s.to_string()).collect(),
            rule: Rule::Every { minutes: 30 }, enabled: true, concurrency: 3, last_run: None, next: Some(Utc::now()), note: None, ..Default::default() };
        assert!(save_schedule(&conn, mk(&[], &[])).unwrap_err().to_string().contains("profile or phone"));
        let phones = save_schedule(&conn, mk(&[], &["ph1"])).unwrap();
        let mixed = save_schedule(&conn, mk(&["p1"], &["ph1", "ph2"])).unwrap();
        // One saved before phones could be chosen reads with none.
        let old: Schedule = serde_json::from_value(json!({ "flow_id": id, "profile_ids": ["p1"], "rule": { "kind": "every", "minutes": 5 } })).unwrap();
        assert!(old.phone_ids.is_empty());
        assert!(forget_phone(&conn, "ph1").unwrap());
        assert!(!forget_phone(&conn, "nowhere").unwrap());
        let after: HashMap<String, Schedule> = list_schedules(&conn).unwrap().into_iter().map(|s| (s.id.clone(), s)).collect();
        assert_eq!((after[&mixed.id].profile_ids.clone(), after[&mixed.id].phone_ids.clone(), after[&mixed.id].enabled), (vec!["p1".to_string()], vec!["ph2".to_string()], true));
        let left = &after[&phones.id];
        assert!(left.phone_ids.is_empty() && !left.enabled && left.next.is_none() && left.note.as_deref().unwrap_or("").contains("phones were deleted"));
        // A profile deleted from a schedule that still has a phone keeps it on.
        forget_profile(&conn, "p1").unwrap();
        assert!(list_schedules(&conn).unwrap().into_iter().find(|s| s.id == mixed.id).unwrap().enabled);
    }

    #[test]
    fn flows_roundtrip_and_delete_takes_their_data_and_schedules() {
        let conn = crate::db::memory();
        let a = save_flow(&conn, flow("Search")).unwrap();
        let id = a["id"].as_str().unwrap().to_string();
        assert!(!id.is_empty() && a["updated_at"].is_string());
        let mut edited = a.clone();
        edited["name"] = json!("  Search v2 ");
        save_flow(&conn, edited).unwrap();
        save_flow(&conn, flow("alpha")).unwrap();
        let names: Vec<String> = list_flows(&conn).unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["alpha", "Search v2"], "one row per id, sorted by name whatever the case");
        assert!(save_flow(&conn, json!({ "name": "  " })).unwrap_err().to_string().contains("name"));

        save_inputs(&conn, &id, &HashMap::from([("p1".to_string(), json!({ "q": "shoes" }).as_object().unwrap().clone())])).unwrap();
        save_schedule(&conn, Schedule { id: String::new(), flow_id: id.clone(), profile_ids: vec!["p1".into()], phone_ids: vec![], rule: Rule::Every { minutes: 30 },
                                        enabled: true, concurrency: 3, last_run: None, next: None, note: None, ..Default::default() }).unwrap();
        delete_flow(&conn, &id).unwrap();
        assert!(get_flow(&conn, &id).is_err() && flow_data(&conn, &id).unwrap().is_empty() && list_schedules(&conn).unwrap().is_empty());
    }

    #[test]
    fn a_renamed_per_profile_variable_takes_its_values_along() {
        let conn = crate::db::memory();
        let row = |v: Value| v.as_object().unwrap().clone();
        let saved = save_flow(&conn, json!({ "name": "F", "vars": [{ "name": "a", "per_profile": true }, { "name": "b", "per_profile": true }, { "name": "c", "per_profile": true }] })).unwrap();
        let id = saved["id"].as_str().unwrap().to_string();
        save_inputs(&conn, &id, &HashMap::from([("p1".to_string(), row(json!({ "a": "1", "b": "2", "c": "3" }))), ("p2".to_string(), row(json!({ "c": "30", "mail": "typed since" })))])).unwrap();
        save_store(&conn, &id, "p1", row(json!({ "last": 7 }))).unwrap();
        // a and b swap names, c becomes "mail": said by `was`, which the saved flow doesn't keep.
        let mut edited = saved.clone();
        edited["vars"] = json!([{ "name": "b", "per_profile": true, "was": "a" }, { "name": "a", "per_profile": true, "was": "b" }, { "name": "mail", "per_profile": true, "was": "c" }]);
        let again = save_flow(&conn, edited).unwrap();
        assert!(again["vars"].as_array().unwrap().iter().all(|v| v.get("was").is_none()));
        let data = flow_data(&conn, &id).unwrap();
        assert_eq!(data["p1"], ProfileData { vars: row(json!({ "a": "2", "b": "1", "mail": "3" })), store: row(json!({ "last": 7 })) });
        assert_eq!(Value::Object(data["p2"].vars.clone()), json!({ "mail": "typed since" }), "a value typed under the new name is the one kept");
    }

    #[test]
    fn a_profiles_rows_and_stored_values_are_kept_apart() {
        let conn = crate::db::memory();
        let row = |v: Value| v.as_object().unwrap().clone();
        save_inputs(&conn, "f", &HashMap::from([("p1".to_string(), row(json!({ "q": "shoes", "empty": "" }))), ("p2".to_string(), row(json!({ "q": "hats" })))])).unwrap();
        save_store(&conn, "f", "p1", row(json!({ "last": 7 }))).unwrap();
        // The Data tab is saved again without p2 and with a new value for p1: p1's stored counter survives.
        save_inputs(&conn, "f", &HashMap::from([("p1".to_string(), row(json!({ "q": "boots" })))])).unwrap();
        let data = flow_data(&conn, "f").unwrap();
        assert_eq!(data.len(), 1);
        assert_eq!(data["p1"], ProfileData { vars: row(json!({ "q": "boots" })), store: row(json!({ "last": 7 })) });
        let flow = json!({ "vars": [{ "name": "q", "per_profile": true }, { "name": "n" }] });
        let vars = run_vars(&flow, data.get("p1"), &row(json!({ "q": "given", "n": 2 })), Some(&row(json!({ "n": 3 }))));
        assert_eq!(Value::Object(vars), json!({ "q": "given", "n": 3 }), "this run's values win over the saved row");
        assert_eq!(Value::Object(run_vars(&flow, data.get("p1"), &Map::new(), None)), json!({ "q": "boots" }));
        // No longer per profile: the row's value isn't on the Data tab any more, and isn't used unseen.
        assert!(run_vars(&json!({ "vars": [{ "name": "q" }] }), data.get("p1"), &Map::new(), None).is_empty());
        // Renamed in a flow that is run before it is saved: the values are still found.
        let renamed = json!({ "vars": [{ "name": "term", "per_profile": true, "was": "q" }] });
        assert_eq!(Value::Object(run_vars(&renamed, data.get("p1"), &Map::new(), None)), json!({ "term": "boots" }));
        forget_profile(&conn, "p1").unwrap();
        assert!(flow_data(&conn, "f").unwrap().is_empty());
    }

    #[test]
    fn next_due_follows_each_rule() {
        let tz = FixedOffset::east_opt(3600).unwrap();
        let at = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&tz);
        let utc = |s: &str| Some(DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc));
        // 2026-11-30 is a Monday.
        let monday_ten = at("2026-11-30T10:00:00+01:00");
        assert_eq!(next_due(&Rule::Every { minutes: 45 }, monday_ten), utc("2026-11-30T10:45:00+01:00"));
        let once = Rule::Once { at: utc("2026-12-01T08:00:00+01:00").unwrap() };
        assert_eq!(next_due(&once, monday_ten), utc("2026-12-01T08:00:00+01:00"));
        assert_eq!(next_due(&once, at("2026-12-01T08:00:01+01:00")), None, "a one-off that has passed has nothing left");
        let daily = |time: &str, days: &[u8]| Rule::Daily { time: time.into(), days: days.to_vec() };
        assert_eq!(next_due(&daily("09:30", &[]), monday_ten), utc("2026-12-01T09:30:00+01:00"), "today's time has passed");
        assert_eq!(next_due(&daily("18:05", &[]), monday_ten), utc("2026-11-30T18:05:00+01:00"));
        assert_eq!(next_due(&daily("09:30", &[2, 4]), monday_ten), utc("2026-12-02T09:30:00+01:00"), "Wednesday and Friday only");
        assert_eq!(next_due(&daily("10:00", &[0]), monday_ten), utc("2026-12-07T10:00:00+01:00"), "exactly now doesn't count: next Monday");
        assert_eq!(next_due(&daily("25:99", &[]), monday_ten), None);
    }

    #[test]
    fn a_spread_moves_each_time_later_by_up_to_its_minutes() {
        let tz = FixedOffset::east_opt(3600).unwrap();
        let monday_ten = DateTime::parse_from_rfc3339("2026-11-30T10:00:00+01:00").unwrap().with_timezone(&tz);
        let utc = |s: &str| Some(DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc));
        let daily = Schedule { rule: Rule::Daily { time: "09:00".into(), days: vec![] }, spread_minutes: 120, ..Default::default() };
        assert_eq!(next_for(&daily, monday_ten, 0.0), utc("2026-12-01T09:00:00+01:00"));
        assert_eq!(next_for(&daily, monday_ten, 0.5), utc("2026-12-01T10:00:00+01:00"), "daily 09:00 spread 2 h: between 09:00 and 11:00");
        // Run at 10:30 inside today's window: the next is tomorrow's window, never again today.
        let after_run = DateTime::parse_from_rfc3339("2026-12-01T10:30:00+01:00").unwrap().with_timezone(&tz);
        assert_eq!(next_for(&daily, after_run, 0.0), utc("2026-12-02T09:00:00+01:00"));
        let every = Schedule { rule: Rule::Every { minutes: 60 }, spread_minutes: 30, ..Default::default() };
        assert_eq!(next_for(&every, monday_ten, 0.999_999), utc("2026-11-30T11:29:59+01:00"), "every 60 spread 30: 60 to 90 minutes apart");
        assert_eq!(next_for(&Schedule { spread_minutes: MAX_SPREAD * 9, ..every.clone() }, monday_ten, 1.0), next_for(&Schedule { spread_minutes: MAX_SPREAD, ..every }, monday_ten, 1.0));
        // An old stored schedule, without the new fields, reads as no spread and run-when-missed.
        let old: Schedule = serde_json::from_value(json!({ "flow_id": "f", "rule": { "kind": "every", "minutes": 5 } })).unwrap();
        assert_eq!((old.spread_minutes, old.missed, old.plan_id), (0, Missed::Run, None));
        let conn = crate::db::memory();
        assert!(save_schedule(&conn, Schedule { flow_id: "f".into(), profile_ids: vec!["p".into()], spread_minutes: MAX_SPREAD + 1, ..Default::default() }).is_err());
        assert!(save_schedule(&conn, Schedule { plan_id: Some("plan".into()), ..Default::default() }).is_ok(), "a plan's schedule takes its profiles from the plan");
    }

    #[test]
    fn schedules_are_checked_and_listed_by_what_runs_next() {
        let conn = crate::db::memory();
        let mk = |minutes, next: Option<&str>| Schedule {
            id: String::new(), flow_id: "f".into(), profile_ids: vec!["p".into()], phone_ids: vec![], rule: Rule::Every { minutes }, enabled: true, concurrency: 99,
            last_run: None, next: next.map(|s| DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)), note: None, ..Default::default()
        };
        let later = save_schedule(&conn, mk(60, Some("2026-12-02T00:00:00Z"))).unwrap();
        let sooner = save_schedule(&conn, mk(5, Some("2026-12-01T00:00:00Z"))).unwrap();
        assert_eq!(later.concurrency, 20);
        assert_eq!(list_schedules(&conn).unwrap().iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [sooner.id.clone(), later.id.clone()]);
        // One that is off has no next run: it is listed after those that have.
        let off = save_schedule(&conn, Schedule { enabled: false, ..mk(5, None) }).unwrap();
        assert_eq!(off.next, None);
        assert_eq!(list_schedules(&conn).unwrap().iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [sooner.id.clone(), later.id.clone(), off.id.clone()]);
        delete_schedule(&conn, &off.id).unwrap();
        // Every 0 minutes would run at every tick: refused, as a 409, not a "not found".
        let said = save_schedule(&conn, mk(0, None)).unwrap_err();
        assert!(said.to_string().contains("1 minute or more") && said.downcast_ref::<crate::db::Missing>().is_none(), "{said}");
        let mut none = mk(5, None);
        none.profile_ids.clear();
        assert!(save_schedule(&conn, none).is_err());
        let mut bad = mk(5, None);
        bad.rule = Rule::Daily { time: "9am".into(), days: vec![] };
        assert!(save_schedule(&conn, bad).unwrap_err().to_string().contains("HH:MM"));
        delete_schedule(&conn, &sooner.id).unwrap();
        assert_eq!(list_schedules(&conn).unwrap().len(), 1);
    }

    #[test]
    fn a_run_item_follows_the_runners_events() {
        let mut item = RunItem::new("p1", "Profile 1");
        item.apply(&json!({ "t": "step_start", "step": "s1", "kind": "goto" }));
        assert_eq!((item.status, item.step.as_deref(), item.steps_run), (ItemStatus::Running, Some("s1"), 1));
        item.apply(&json!({ "t": "log", "level": "warn", "message": "Found it by a fallback", "step": "s1" }));
        item.apply(&json!({ "t": "step_end", "step": "s1", "status": "retry", "error": "Not yet." }));
        item.apply(&json!({ "t": "step_end", "step": "s1", "status": "retry", "error": "not yet" }));
        let said: Vec<&str> = item.log.iter().rev().take(2).filter_map(|l| l["message"].as_str()).collect();
        assert_eq!(said, ["not yet. Trying again.", "Not yet. Trying again."]);
        item.apply(&json!({ "t": "paused", "reason": "challenge", "message": "Cloudflare" }));
        assert_eq!((item.status, item.note.as_deref()), (ItemStatus::Paused, Some("A bot check needs you: Cloudflare")));
        item.apply(&json!({ "t": "step_start", "step": "s2" }));
        assert_eq!(item.status, ItemStatus::Paused, "a step starting doesn't end a pause; resuming does");
        item.apply(&json!({ "t": "resumed" }));
        assert_eq!((item.status, item.note.clone()), (ItemStatus::Running, None));
        assert_eq!(item.log.iter().map(|l| l["message"].as_str().unwrap()).collect::<Vec<_>>(), ["Found it by a fallback", "Not yet. Trying again.", "not yet. Trying again."]);
        for n in 0..LOG_CAP + 40 {
            item.apply(&json!({ "t": "log", "message": format!("line {n}") }));
        }
        assert_eq!(item.log.len(), LOG_CAP);
        item.finish(&json!({ "status": "failed", "error": { "type": "not_found", "message": "Waited 30 seconds for Buy to appear.", "step": "s2" },
                             "outputs": { "total": 3 }, "steps_run": 9, "screenshot": "/tmp/x.png" }));
        assert_eq!((item.status, item.steps_run, item.screenshot.as_deref()), (ItemStatus::Failed, 9, Some("/tmp/x.png")));
        assert!(item.ended_at.is_some() && item.status.finished());
        // The runner's last events can arrive after its final word: they add to the log and change nothing else.
        for late in [json!({ "t": "step_start", "step": "s3" }), json!({ "t": "paused", "reason": "pause" }), json!({ "t": "resumed" }),
                     json!({ "t": "log", "message": "late line" })] {
            item.apply(&late);
        }
        assert_eq!((item.status, item.step.as_deref()), (ItemStatus::Failed, Some("s2")));
        assert_eq!(item.log.last().unwrap()["message"], "late line");
    }

    #[test]
    fn runs_are_stored_listed_pruned_and_interrupted_ones_marked() {
        let conn = crate::db::memory();
        let mk = |n: i64, flow_id: &str, status: &str| Run {
            id: format!("r{n}"), flow_id: flow_id.into(), flow_name: "Search".into(), trigger: "manual".into(),
            started_at: DateTime::parse_from_rfc3339("2026-11-29T00:00:00Z").unwrap().with_timezone(&Utc) + Duration::minutes(n), ended_at: None,
            concurrency: 3, status: status.into(), items: vec![RunItem::new("p1", "One")], flow: flow("Search"), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
        };
        for n in 0..(RUNS_KEPT as i64 + 5) {
            save_run(&conn, &mk(n, if n % 2 == 0 { "f" } else { "g" }, "done")).unwrap();
        }
        save_run(&conn, &mk(900, "f", "running")).unwrap();
        save_run(&conn, &mk(-1, "f", "running")).unwrap();
        let mut failed = mk(1, "g", "done");
        failed.items[0].screenshot = Some("/state/p1/runs/r1.png".into());
        save_run(&conn, &failed).unwrap();
        assert_eq!(prune_runs(&conn).unwrap(), ["/state/p1/runs/r1.png"], "a forgotten run's screenshot is handed back to be deleted");
        assert!(prune_runs(&conn).unwrap().is_empty());
        assert_eq!(list_runs(&conn, None, 1000).unwrap().len(), RUNS_KEPT + 1);
        assert!(get_run(&conn, "r0").is_err(), "the oldest are dropped");
        assert!(get_run(&conn, "r-1").is_ok(), "but never one still going, however old");
        let mine = list_runs(&conn, Some("g"), 3).unwrap();
        assert_eq!(mine.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["r203", "r201", "r199"], "newest first, one flow's only");
        interrupt_stale(&conn).unwrap();
        let cut = get_run(&conn, "r900").unwrap();
        assert_eq!((cut.status.as_str(), cut.items[0].status), ("interrupted", ItemStatus::Stopped));
        assert_eq!(get_run(&conn, "r-1").unwrap().status, "interrupted", "an old one cut off is found too");
        assert!(cut.ended_at.is_some());
    }

    #[test]
    fn the_api_never_shows_secret_values() {
        let mut run = Run { id: "r".into(), flow_id: "f".into(), flow_name: "S".into(), trigger: "api".into(), started_at: Utc::now(), ended_at: None,
                            concurrency: 1, status: "done".into(), items: vec![RunItem::new("p1", "One")], flow: flow("S"), schedule_id: None, groups: None, plan_run_id: None, inputs: None };
        run.items[0].outputs = json!({ "pw": "hunter2", "total": 3 });
        run.inputs = Some(RunInputs {
            vars: json!({ "pw": "hunter2", "q": "shoes" }).as_object().unwrap().clone(),
            rows: HashMap::from([("p1".into(), json!({ "pw": "hunter2", "city": "NYC" }).as_object().unwrap().clone())]),
            ..Default::default()
        });
        let shown = run.public().to_string();
        assert!(!shown.contains("hunter2") && shown.contains("\"total\":3") && shown.contains("\"q\":\"shoes\"") && shown.contains("\"city\":\"NYC\""));
        assert!(!run.summary().to_string().contains("hunter2"));
        assert_eq!(public_flow(&flow("S"))["vars"][0]["name"], "q");
    }

    #[test]
    fn flow_versions_keep_last_20_and_restore_saves_current() {
        let conn = crate::db::memory();
        let saved = save_flow(&conn, flow("V0")).unwrap();
        let id = saved["id"].as_str().unwrap().to_string();
        // Saving again with identical contents (only timestamp changes) creates no version.
        save_flow(&conn, saved.clone()).unwrap();
        assert!(list_flow_versions(&conn, &id).unwrap().is_empty());

        for i in 1..=25 {
            let mut next = get_flow(&conn, &id).unwrap();
            next["name"] = json!(format!("V{i}"));
            save_flow(&conn, next).unwrap();
        }
        let vers = list_flow_versions(&conn, &id).unwrap();
        assert_eq!(vers.len(), FLOW_VERSIONS_KEPT);
        assert_eq!(vers[0].name, "V24");
        assert_eq!(vers.last().unwrap().name, "V5");

        let restored = restore_flow_version(&conn, Some(&id), &vers[0].id).unwrap();
        assert_eq!(restored["name"], "V24");
        let after = list_flow_versions(&conn, &id).unwrap();
        assert_eq!(after.len(), FLOW_VERSIONS_KEPT);
        assert_eq!(after[0].name, "V25", "restoring saves the replaced flow first");
    }

    #[test]
    fn deleting_a_flow_moves_it_to_trash_and_restore_brings_it_back() {
        let conn = crate::db::memory();
        let saved = save_flow(&conn, flow("Important")).unwrap();
        let id = saved["id"].as_str().unwrap().to_string();
        let mut edited = saved.clone();
        edited["name"] = json!("Important v2");
        save_flow(&conn, edited).unwrap();
        save_inputs(&conn, &id, &HashMap::from([("p1".into(), json!({ "q": "hats" }).as_object().unwrap().clone())])).unwrap();
        save_schedule(&conn, Schedule {
            id: String::new(), flow_id: id.clone(), profile_ids: vec!["p1".into()], rule: Rule::Every { minutes: 30 },
            enabled: true, next: Some(Utc::now()), ..Default::default()
        }).unwrap();

        delete_flow(&conn, &id).unwrap();
        assert!(get_flow(&conn, &id).is_err());
        assert!(flow_data(&conn, &id).unwrap().is_empty());
        assert!(list_schedules(&conn).unwrap().is_empty());
        let trash = list_flow_trash(&conn).unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!(trash[0].name, "Important v2");
        assert_eq!(trash[0].schedules_count, 1);

        let back = restore_deleted_flow(&conn, &id).unwrap();
        assert_eq!(back["name"], "Important v2");
        assert_eq!(flow_data(&conn, &id).unwrap()["p1"].vars["q"], "hats");
        let scheds = list_schedules(&conn).unwrap();
        assert_eq!(scheds.len(), 1);
        assert!(!scheds[0].enabled && scheds[0].next.is_none(), "restored schedules start disabled");
        assert_eq!(list_flow_versions(&conn, &id).unwrap().len(), 1, "version history survived trash");
        assert!(list_flow_trash(&conn).unwrap().is_empty());

        delete_flow(&conn, &id).unwrap();
        purge_deleted_flow(&conn, &id).unwrap();
        assert!(list_flow_trash(&conn).unwrap().is_empty());
        assert!(list_flow_versions(&conn, &id).unwrap().is_empty());
        assert!(purge_deleted_flow(&conn, &id).is_err());
    }

    #[test]
    fn flow_health_tracks_pass_rate_top_failing_step_and_backup_selectors() {
        let f = json!({
            "id": "f1",
            "name": "Checkout",
            "steps": [
                { "id": "s1", "type": "goto", "p": { "url": "https://example.com" } },
                { "id": "s2", "type": "click", "note": "Buy button", "p": {} },
                { "id": "s3", "type": "click", "note": "Submit", "p": {} }
            ]
        });

        let mut ok_item = RunItem::new("p1", "One");
        ok_item.status = ItemStatus::Ok;
        ok_item.apply(&json!({
            "t": "log",
            "level": "warn",
            "step": "s2",
            "warn_kind": "backup_selector",
            "message": "Found Buy button by a fallback way of finding it (number 2). The page may have changed."
        }));

        let mut fail_item = RunItem::new("p2", "Two");
        fail_item.status = ItemStatus::Failed;
        fail_item.error = Some(json!({ "type": "not_found", "message": "Timed out", "step": "s3" }));
        fail_item.apply(&json!({
            "t": "step_end",
            "step": "s3",
            "status": "retry",
            "error": "Busy"
        }));
        fail_item.apply(&json!({
            "t": "step_end",
            "step": "s3",
            "status": "failed",
            "error": "Timed out"
        }));
        // Older log without step id still gets surfaced as unattributed backup warning.
        fail_item.apply(&json!({
            "t": "log",
            "level": "warn",
            "message": "Found Submit by its picture: the other ways of finding it found nothing. The page may have changed."
        }));

        let mut stopped_item = RunItem::new("p3", "Three");
        stopped_item.status = ItemStatus::Stopped;

        let run = Run {
            id: "r1".into(),
            flow_id: "f1".into(),
            flow_name: "Checkout".into(),
            trigger: "manual".into(),
            started_at: Utc::now(),
            ended_at: Some(Utc::now()),
            concurrency: 3,
            status: "done".into(),
            items: vec![ok_item, fail_item, stopped_item],
            flow: f.clone(),
            schedule_id: None,
            groups: None,
            plan_run_id: None,
            inputs: None,
        };

        let health = compute_flow_health("f1", Some(&f), &[run]);
        assert_eq!(health.total_items, 2, "stopped item excluded from pass rate");
        assert_eq!(health.passed_items, 1);
        assert_eq!(health.failed_items, 1);
        assert_eq!(health.stopped_items, 1);
        assert_eq!(health.pass_rate, Some(50.0));
        assert_eq!(health.top_failing_step.as_ref().unwrap().step_id, "s3");
        assert_eq!(health.top_failing_step.as_ref().unwrap().failures, 1);
        assert_eq!(health.top_failing_step.as_ref().unwrap().retries, 1);
        assert_eq!(health.fragile_steps.len(), 1);
        assert_eq!(health.fragile_steps[0].step_id, "s2");
        assert_eq!(health.fragile_steps[0].label, "Buy button");
        assert!(health.fragile_steps[0].about_to_break);
        assert_eq!(health.unattributed_backup_warnings, 1);
    }
}
