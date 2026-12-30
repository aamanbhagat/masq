//! Running flows: in one profile or many at once, by hand, on a schedule or from the API.
//!
//! A run has one item per profile (or phone, or cloud browser). Each item claims its profile, attaches to the open browser (in a
//! new tab) or opens it, hands the flow to the runner and follows the events it streams back. A
//! limit keeps only so many going at once; a profile whose license key or seat isn't free waits.
use crate::automation::{self, ItemStatus, OnBusy, ProfileData, Rule, Run, RunItem, Schedule};
use crate::core::{Core, Role};
use crate::plans::{GroupMode, Groups};
use crate::runner::{self, Purpose};
use anyhow::{anyhow, bail, Result};
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

/// A flow may pause for the person for as long as they like, so its command has no real time limit.
const NO_LIMIT: Duration = Duration::from_secs(14 * 24 * 3600);
const KEY_WAIT: Duration = Duration::from_secs(10);
/// How long a profile waits for a free key or seat before its part of the run fails.
const KEY_WAIT_ROUNDS: usize = 720;
/// How often a run checks whether a busy profile (warm-up, sync, another run, recording) has become free.
const BUSY_WAIT: Duration = Duration::from_secs(2);
/// How long a profile waits when busy before its part of the run fails.
const BUSY_WAIT_LIMIT: Duration = Duration::from_secs(20 * 60);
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
    /// What to do when a chosen profile is busy (defaults to the flow's setting, or `wait`).
    #[serde(default)]
    pub on_busy: Option<OnBusy>,
    /// Opt-in dead-proxy recovery: start a new sticky session or pick a same-country spare, retry once, and log IP change.
    /// Defaults to the flow's setting, or `false`.
    #[serde(default)]
    pub proxy_recovery: Option<bool>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PreflightStatus {
    Ok,
    Warn,
    Fail,
    Skip,
}

#[derive(Serialize, Clone, Debug)]
pub struct PreflightItem {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_name: Option<String>,
    pub status: PreflightStatus,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy_with: Option<String>,
    #[serde(default)]
    pub is_warmup: bool,
    /// True when the error would stop `run_start` itself (e.g. static flow_check problem or invalid literal URL).
    #[serde(default)]
    pub blocking: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct PreflightReport {
    pub ok: bool,
    pub has_warnings: bool,
    pub checked_at: String,
    pub on_busy: OnBusy,
    pub proxy_recovery: bool,
    pub profiles: Vec<PreflightItem>,
    pub proxies: Vec<PreflightItem>,
    pub ai: Vec<PreflightItem>,
    pub urls: Vec<PreflightItem>,
}

struct PausedWarmup {
    core: Arc<Core>,
    run_id: String,
    profile_id: String,
}

impl Drop for PausedWarmup {
    fn drop(&mut self) {
        if self.core.warmup_resume_after_run(&self.profile_id) {
            let name = self.core.get(&self.profile_id).map(|p| p.fields.name).unwrap_or_else(|_| self.profile_id.clone());
            let line = format!("Resumed warm-up for {name}.");
            self.core.item(&self.run_id, &self.profile_id, |i| i.add_log("info", &line));
            (self.core.notify)("flow-event", json!({ "run": self.run_id, "profile": self.profile_id, "event": { "t": "log", "level": "info", "message": line } }));
        }
    }
}

fn effective_on_busy(req: &RunRequest, flow: &Value) -> OnBusy {
    if let Some(policy) = req.on_busy {
        return policy;
    }
    match flow["settings"]["on_busy"].as_str() {
        Some("pause_warmup") => OnBusy::PauseWarmup,
        Some("fail") => OnBusy::Fail,
        _ => OnBusy::Wait,
    }
}

fn effective_proxy_recovery(req: &RunRequest, flow: &Value) -> bool {
    req.proxy_recovery
        .unwrap_or_else(|| flow["settings"]["proxy_recovery"].as_bool().unwrap_or(false))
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
    /// The flow has a sign-up step: each profile is sent its `msg.signup` (accounts.rs), made when its part starts.
    signup: bool,
    settings: crate::profiles::Settings,
    on_busy: OnBusy,
    proxy_recovery: bool,
}

/// Step types that ask an AI: Ask AI, and the account steps (a stuck sign-up asks one for help).
const AI_STEPS: [&str; 7] = ["ai", "signup", "signup_sites", "login", "email_code", "totp_code", "account_check"];
/// Step types that need the profile's sign-up details, accounts and routes (`msg.signup`).
const SIGNUP_STEPS: [&str; 6] = ["signup", "signup_sites", "login", "email_code", "totp_code", "account_check"];

/// Does a flow, or a flow it may run, have a step of one of these types?
fn uses_step(flow: &Value, flows: &Value, types: &[&str]) -> bool {
    fn has(v: &Value, types: &[&str]) -> bool {
        match v {
            Value::Object(o) => o.get("type").and_then(Value::as_str).is_some_and(|t| types.contains(&t)) || o.values().any(|v| has(v, types)),
            Value::Array(a) => a.iter().any(|v| has(v, types)),
            _ => false,
        }
    }
    has(&flow["steps"], types) || flows.as_object().map(|m| m.values().any(|f| has(&f["steps"], types))).unwrap_or(false)
}

/// Does a flow, or a flow it may run, have an Ask AI step (or another that may ask an AI)?
fn uses_ai(flow: &Value, flows: &Value) -> bool {
    uses_step(flow, flows, &AI_STEPS)
}

fn uses_signup(flow: &Value, flows: &Value) -> bool {
    uses_step(flow, flows, &SIGNUP_STEPS)
}

/// Unique `(job, choice)` AI requirements across enabled steps reachable from `flow`.
/// Skips `ai: "chat"` steps (handled over MCP rather than an API key).
fn reaches_ai_jobs(flow: &Value, flows: &Value) -> Vec<(String, String)> {
    fn choice_of(step_p: &Value, flow_settings: &Value) -> String {
        let own = step_p["ai"].as_str().unwrap_or("").trim();
        if !own.is_empty() && own != "flow" {
            return own.to_string();
        }
        let flow_ai = flow_settings["ai"].as_str().unwrap_or("").trim();
        if matches!(flow_ai, "" | "flow" | "settings") {
            String::new()
        } else {
            flow_ai.to_string()
        }
    }
    fn walk(cur: &Value, flows: &Value, seen_flows: &mut HashSet<String>, out: &mut Vec<(String, String)>) {
        let fid = cur["id"].as_str().unwrap_or("");
        if !fid.is_empty() && !seen_flows.insert(fid.to_string()) {
            return;
        }
        let settings = &cur["settings"];
        fn walk_steps(steps: &Value, settings: &Value, flows: &Value, seen_flows: &mut HashSet<String>, out: &mut Vec<(String, String)>) {
            for s in steps.as_array().into_iter().flatten() {
                if s["disabled"].as_bool() == Some(true) {
                    continue;
                }
                let kind = s["type"].as_str().unwrap_or("");
                let p = &s["p"];
                if kind == "ai" {
                    let choice = choice_of(p, settings);
                    if choice != "chat" {
                        let pair = ("ask".to_string(), choice);
                        if !out.contains(&pair) {
                            out.push(pair);
                        }
                    }
                } else if SIGNUP_STEPS.contains(&kind) {
                    let choice = choice_of(p, settings);
                    if choice != "chat" {
                        let pair = ("signup".to_string(), choice);
                        if !out.contains(&pair) {
                            out.push(pair);
                        }
                    }
                } else if kind == "call" {
                    if let Some(target_id) = p["flow"].as_str().filter(|id| !id.is_empty()) {
                        if let Some(sub) = flows.get(target_id) {
                            walk(sub, flows, seen_flows, out);
                        }
                    }
                }
                for b in s["branches"].as_array().into_iter().flatten() {
                    walk_steps(&b["steps"], settings, flows, seen_flows, out);
                }
            }
        }
        walk_steps(&cur["steps"], settings, flows, seen_flows, out);
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    walk(flow, flows, &mut seen, &mut out);
    out
}

/// Does the flow itself, or a flow one of its Run a flow steps calls (and so on), have a Sign up step that is
/// turned on? Only flows it really calls count: a Sign up step in some other saved flow is no reason to refuse.
fn reaches_signup(flow: &Value, flows: &Value) -> bool {
    fn walk<'a>(v: &'a Value, flows: &'a Value, seen: &mut Vec<String>) -> bool {
        match v {
            Value::Object(o) => {
                if o.get("disabled").and_then(Value::as_bool) == Some(true) && o.contains_key("type") {
                    return false;
                }
                match o.get("type").and_then(Value::as_str) {
                    Some("signup") | Some("signup_sites") => return true,
                    Some("call") => {
                        if let Some(id) = o.get("p").and_then(|p| p["flow"].as_str()) {
                            if !seen.iter().any(|s| s == id) {
                                seen.push(id.to_string());
                                if flows.get(id).is_some_and(|f| walk(&f["steps"], flows, seen)) {
                                    return true;
                                }
                            }
                        }
                    }
                    _ => {}
                }
                o.values().any(|v| walk(v, flows, seen))
            }
            Value::Array(a) => a.iter().any(|v| walk(v, flows, seen)),
            _ => false,
        }
    }
    let mut seen: Vec<String> = flow["id"].as_str().map(String::from).into_iter().collect();
    walk(&flow["steps"], flows, &mut seen)
}

/// What a runner needs to ask an AI, from the settings: Claude's key and model (as Ask AI always had them), every
/// AI connection with a model chosen (Claude first when it has a key), which one does each job and the backups.
/// Null when there is no AI at all (the keys go nowhere they aren't needed).
pub(crate) fn ai_config(s: &crate::profiles::Settings) -> Value {
    let mut connections: Vec<Value> = Vec::new();
    if !s.claude_api_key.trim().is_empty() {
        connections.push(json!({
            "id": "claude", "provider": "anthropic", "name": "Claude", "base_url": "https://api.anthropic.com", "style": "anthropic",
            "key": s.claude_api_key, "model": s.ai_model, "headers": {}, "price_in": 0.0, "price_out": 0.0, "json_mode": "schema", "vision": true,
        }));
    }
    for c in s.ai_connections.iter().filter(|c| !c.model.trim().is_empty()) {
        connections.push(json!({
            "id": c.id, "provider": c.provider, "name": c.name, "base_url": c.base_url, "style": c.style, "key": c.key, "model": c.model,
            "headers": c.headers, "price_in": c.price_in, "price_out": c.price_out, "json_mode": c.json_mode, "vision": c.vision,
        }));
    }
    if connections.is_empty() {
        return Value::Null;
    }
    let job = |id: &str| if id.is_empty() { "claude".to_string() } else { id.to_string() };
    json!({
        "key": s.claude_api_key, "model": s.ai_model, "connections": connections,
        "jobs": { "signup": job(&s.ai_jobs.signup), "ask": job(&s.ai_jobs.ask), "persona": job(&s.ai_jobs.persona) },
        "backup": s.ai_backup,
    })
}

/// `ai_chat`'s request to one connection.
async fn chat_with(c: &crate::profiles::AiConnection, mut body: Value, limit: Duration) -> Result<Value> {
    let name = if c.name.trim().is_empty() { "The AI" } else { c.name.trim() };
    if c.style != "openai" {
        bail!("{name} speaks like Anthropic. The flow maker can use Claude itself, or an AI that speaks like OpenAI.");
    }
    if c.model.trim().is_empty() {
        bail!("Choose a model for {name} in Settings → AI.");
    }
    if !body.is_object() {
        bail!("Send {name} a chat request.");
    }
    body["model"] = json!(c.model.trim());
    let base = c.base_url.trim().trim_end_matches('/');
    let local = matches!(c.provider.as_str(), "ollama" | "lmstudio");
    let http = reqwest::Client::builder().timeout(limit).connect_timeout(Duration::from_secs(15)).build()?;
    let mut req = http.post(format!("{base}/chat/completions")).json(&body);
    let key = c.key.trim();
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    for (k, v) in &c.headers {
        req = req.header(k.as_str(), v.as_str());
    }
    let res = req.send().await.map_err(|e| {
        if e.is_timeout() {
            anyhow!("{name} didn't answer within {} minutes.", limit.as_secs() / 60)
        } else if e.is_connect() && local {
            if c.provider == "ollama" {
                anyhow!("Couldn't reach {name} at {base}. Is Ollama on? Turn it on in Settings → AI (Ollama on this computer).")
            } else {
                anyhow!("Couldn't reach {name} at {base}. Is it running? (LM Studio: start its server.)")
            }
        } else {
            anyhow!("Couldn't reach {name}: {}", e.without_url())
        }
    })?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    let data: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !status.is_success() {
        let said = data["error"]["message"].as_str().or_else(|| data["error"].as_str()).map(String::from)
            .unwrap_or_else(|| text.chars().take(300).collect());
        let said = if key.is_empty() { said } else { said.replace(key, "…") };
        bail!("{name} refused the request ({}): {}", status.as_u16(), said.trim());
    }
    if !data["choices"].is_array() {
        bail!("{name} sent back something that isn't an answer.");
    }
    Ok(data)
}

/// One connection for Test or the model list: one from Settings as the app sends it (perhaps not saved yet), or
/// Claude's by its id "claude", with the saved key when the app sent none.
fn connection_for(s: &crate::profiles::Settings, conn: &Value) -> Result<Value> {
    if !conn.is_object() {
        bail!("Choose an AI connection.");
    }
    if conn["id"] == "claude" && conn["base_url"].as_str().is_none_or(str::is_empty) {
        let key = conn["key"].as_str().filter(|k| !k.trim().is_empty()).map(String::from).unwrap_or_else(|| s.claude_api_key.clone());
        let model = conn["model"].as_str().filter(|m| !m.is_empty()).map(String::from).unwrap_or_else(|| s.ai_model.clone());
        return Ok(json!({
            "id": "claude", "provider": "anthropic", "name": "Claude", "base_url": "https://api.anthropic.com", "style": "anthropic",
            "key": key, "model": model, "headers": {}, "price_in": 0.0, "price_out": 0.0, "json_mode": "schema", "vision": true,
        }));
    }
    let mut c = conn.clone();
    if c["key"].as_str().is_none_or(|k| k.trim().is_empty()) {
        if let Some(saved) = s.ai_connections.iter().find(|x| Some(x.id.as_str()) == conn["id"].as_str()) {
            c["key"] = json!(saved.key);
        }
    }
    Ok(c)
}

/// The most one Ask AI job (`ai_ask`) may take, the AI's thinking included.
const AI_ASK_LIMIT: Duration = Duration::from_secs(10 * 60);
/// One request of the AI flow maker on another AI: a model on this computer can take minutes over a long chat.
const AI_CHAT_LIMIT: Duration = Duration::from_secs(15 * 60);

/// An inline flow of one step, run like any other (it shows in the run history): Sign up, Check account, Log in.
fn one_step_flow(name: &str, kind: &str, p: Value) -> Value {
    json!({ "id": "", "name": name, "vars": [], "settings": {}, "steps": [{ "id": "s1", "type": kind, "p": p }] })
}

/// A site's address as typed, made into a page to open: https:// in front when it has no scheme.
fn site_url(typed: &str) -> Result<(String, String)> {
    let typed = typed.trim();
    let url = if typed.contains("://") { typed.to_string() } else { format!("https://{typed}") };
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        bail!("Write the site as its address, like example.com or https://example.com/signup.");
    }
    let site = crate::logins::site_key(&url)?;
    if !site.contains('.') && site != "localhost" {
        bail!("Write the site as its address, like example.com.");
    }
    Ok((url, site))
}

/// At most this many new accounts on one site in a day, every profile counted (a rule, not a setting).
pub const SIGNUPS_PER_SITE_A_DAY: i64 = 3;

/// At most this many sites in one "sign up on these sites" run.
pub const SIGNUP_SITES_A_RUN: usize = 20;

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

    pub fn flow_versions(&self, flow_id: &str) -> Result<Vec<automation::FlowVersionSummary>> {
        self.with_db(|c| automation::list_flow_versions(c, flow_id))
    }

    pub fn flow_version(&self, version_id: &str) -> Result<Value> {
        self.with_db(|c| automation::get_flow_version(c, version_id))
    }

    pub fn restore_flow_version(&self, flow_id: Option<&str>, version_id: &str) -> Result<Value> {
        if let Some(id) = flow_id {
            if self.active.lock().unwrap().values().any(|r| r.flow_id == id) {
                bail!("This flow is running. Stop the run first.");
            }
        }
        let saved = self.with_db(|c| automation::restore_flow_version(c, flow_id, version_id))?;
        (self.notify)("flows-changed", saved["id"].clone());
        Ok(saved)
    }

    pub fn flow_trash(&self) -> Result<Vec<automation::TrashedFlowSummary>> {
        self.with_db(automation::list_flow_trash)
    }

    pub fn restore_deleted_flow(&self, id: &str) -> Result<Value> {
        let restored = self.with_db(|c| automation::restore_deleted_flow(c, id))?;
        (self.notify)("flows-changed", json!(id));
        (self.notify)("schedules-changed", Value::Null);
        Ok(restored)
    }

    pub fn purge_deleted_flow(&self, id: &str) -> Result<()> {
        self.with_db(|c| automation::purge_deleted_flow(c, id))
    }

    pub fn empty_flow_trash(&self) -> Result<usize> {
        self.with_db(automation::empty_flow_trash)
    }

    pub fn flow_health(&self, flow_id: &str) -> Result<automation::FlowHealth> {
        self.with_db(|c| {
            let flow = automation::get_flow(c, flow_id).ok();
            let runs = automation::list_runs(c, Some(flow_id), automation::RUNS_KEPT)?;
            if flow.is_none() && runs.is_empty() {
                return Err(crate::db::Missing("That flow no longer exists").into());
            }
            Ok(automation::compute_flow_health(flow_id, flow.as_ref(), &runs))
        })
    }

    pub fn flows_health(&self) -> Result<Vec<automation::FlowHealth>> {
        self.with_db(|c| {
            let flows = automation::list_flows(c)?;
            let runs = automation::list_runs(c, None, automation::RUNS_KEPT)?;
            Ok(automation::compute_all_flows_health(&flows, &runs))
        })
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
        // Saved again with the same times (other profiles, say), it keeps the start it has: a new one is counted from
        // now, which loses today's run when the rule's time is past and its spread isn't. When it last ran is Masq's
        // to say, not the app's copy's.
        let old = self.schedules()?.into_iter().find(|o| o.id == s.id);
        if let Some(o) = &old {
            s.last_run = o.last_run;
        }
        let same = old.filter(|o| o.enabled && o.rule == s.rule && o.spread_minutes == s.spread_minutes).and_then(|o| o.next).filter(|n| *n > Utc::now());
        s.next = if s.enabled { same.or_else(|| automation::next_for(&s, Local::now(), automation::chance())) } else { None };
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
                (false, Some(format!("Skipped the run due {due}: Masq wasn't open, or the computer was asleep.")))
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
            if !started && self.quitting() {
                return; // Masq began to close meanwhile: the schedule stays due, as above
            }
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
        let mut flows = self.flow_map(&req.extra_flows)?;
        if !flow_id.is_empty() {
            flows[flow_id.as_str()] = flow.clone();
        }
        // One account per site per profile, and a sign-up that may stop for the person: never many at once.
        if items.len() > 1 && reaches_signup(&flow, &flows) {
            bail!("A Sign up step runs on one profile at a time.");
        }
        let known: Vec<String> = req.vars.keys().cloned().chain(req.rows.values().flat_map(|r| r.keys().cloned())).collect();
        let problems = self.flow_check(flow.clone(), known, &req.extra_flows).await?;
        if let Some(list) = problems.as_array().filter(|l| !l.is_empty()) {
            let more = if list.len() > 1 { format!(" (and {} more)", list.len() - 1) } else { String::new() };
            bail!("This flow can't run yet. {}{more}", list[0]["message"].as_str().unwrap_or("It has a problem."));
        }
        if self.quitting() {
            bail!("Masq is closing."); // asked again: the checks above take a moment
        }
        let on_busy = effective_on_busy(&req, &flow);
        let proxy_recovery = effective_proxy_recovery(&req, &flow);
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
            inputs: Some(automation::RunInputs {
                vars: req.vars.clone(),
                rows: req.rows.clone(),
                from_step: req.from_step.clone(),
                mode: req.mode.clone(),
                keep_open: req.keep_open,
                on_busy: Some(on_busy),
                proxy_recovery: Some(proxy_recovery),
            }),
        };
        // Everything that can fail comes before the run is shown as going, so a failure never leaves one "running".
        let data = if flow_id.is_empty() { HashMap::new() } else { self.flow_inputs(&flow_id).unwrap_or_default() };
        let settings = self.settings()?;
        let globals = serde_json::to_value(&settings.global_vars).unwrap_or_default();
        let ai = if uses_ai(&flow, &flows) { ai_config(&settings) } else { Value::Null };
        let captcha = if crate::captcha::used_by(&flow, &flows) { crate::captcha::config(&settings) } else { Value::Null };
        let signup = uses_signup(&flow, &flows);
        self.with_db(|c| automation::save_run(c, &run))?;
        let run_id = run.id.clone();
        let limit = run.concurrency;
        self.active.lock().unwrap().insert(run_id.clone(), run);
        self.runs_changed(&run_id);

        let shared = Arc::new(Shared { flow, flows, req, data, globals, ai, captcha, signup, settings, on_busy, proxy_recovery });
        let core = self.clone();
        let id = run_id.clone();
        tokio::spawn(async move { core.drive(id, ids, limit, shared).await });
        Ok(run_id)
    }

    /// Re-runs only the failed profiles/phones/cloud browsers from a finished run, keeping the same inputs and per-profile data.
    pub async fn run_retry_failed(self: &Arc<Self>, run_id: &str, trigger: Option<&str>) -> Result<String> {
        let old = self.run(run_id)?;
        if old.active() {
            bail!("This run is still going. Wait for it to finish or stop it first.");
        }
        let mut profile_ids = Vec::new();
        let mut phone_ids = Vec::new();
        let mut cloud_ids = Vec::new();
        let mut failed_keys = std::collections::HashSet::new();
        for item in old.items.iter().filter(|i| i.status == ItemStatus::Failed) {
            failed_keys.insert(item.profile_id.clone());
            if let Some(id) = item.profile_id.strip_prefix("phone:") {
                phone_ids.push(id.to_string());
            } else if let Some(id) = item.profile_id.strip_prefix("cloud:") {
                cloud_ids.push(id.to_string());
            } else {
                profile_ids.push(item.profile_id.clone());
            }
        }
        if failed_keys.is_empty() {
            bail!("No profiles failed in that run.");
        }
        let inputs = old.inputs.unwrap_or_default();
        let rows: HashMap<String, Map<String, Value>> = inputs
            .rows
            .into_iter()
            .filter(|(k, _)| failed_keys.contains(k))
            .collect();
        // Use the current saved flow if it still exists (so fixes apply while keeping its Data tab);
        // otherwise fall back to the snapshot that ran.
        let use_saved = !old.flow_id.is_empty()
            && self.with_db(|c| automation::get_flow(c, &old.flow_id)).is_ok();
        let req = RunRequest {
            flow_id: use_saved.then(|| old.flow_id.clone()),
            flow: (!use_saved).then(|| old.flow.clone()),
            profile_ids,
            phone_ids,
            cloud_ids,
            vars: inputs.vars,
            rows,
            concurrency: Some(old.concurrency),
            from_step: inputs.from_step,
            mode: inputs.mode,
            keep_open: inputs.keep_open,
            trigger: trigger.map(String::from).or_else(|| Some("manual".into())),
            groups: old.groups,
            on_busy: inputs.on_busy,
            proxy_recovery: inputs.proxy_recovery,
            ..Default::default()
        };
        self.run_start(req).await
    }

    /// Runs pre-run checks without opening any browser: profile availability, proxy reachability, AI key/credit, and URL validity.
    pub async fn run_preflight(self: &Arc<Self>, req: RunRequest) -> Result<PreflightReport> {
        let flow = match (&req.flow, &req.flow_id) {
            (Some(f), _) => f.clone(),
            (None, Some(id)) => self.with_db(|c| automation::get_flow(c, id))?,
            _ => bail!("Choose a flow to check."),
        };
        let on_busy = effective_on_busy(&req, &flow);
        let proxy_recovery = effective_proxy_recovery(&req, &flow);
        let flow_id = flow["id"].as_str().unwrap_or("").to_string();
        let mut flows = self.flow_map(&req.extra_flows)?;
        if !flow_id.is_empty() {
            flows[flow_id.as_str()] = flow.clone();
        }
        let data = if flow_id.is_empty() { HashMap::new() } else { self.flow_inputs(&flow_id).unwrap_or_default() };
        let settings = self.settings()?;
        let globals = serde_json::to_value(&settings.global_vars).unwrap_or_default();

        let mut profile_ids = Vec::new();
        for id in &req.profile_ids {
            if !profile_ids.contains(id) {
                profile_ids.push(id.clone());
            }
        }
        let profiles: Vec<_> = profile_ids.iter().filter_map(|id| self.get(id).ok()).collect();

        // Build rendered variable bags for URL preflight (flow defaults + saved row + run vars + per-profile row).
        let mut url_profiles: Vec<Value> = Vec::new();
        let mut flow_defaults = Map::new();
        for v in flow["vars"].as_array().into_iter().flatten() {
            if let (Some(name), Some(def)) = (v["name"].as_str(), v.get("default")) {
                if !def.is_null() {
                    flow_defaults.insert(name.to_string(), def.clone());
                }
            }
        }
        for p in &profiles {
            let mut vars = flow_defaults.clone();
            vars.extend(automation::run_vars(&flow, data.get(&p.id), &req.vars, req.rows.get(&p.id)));
            url_profiles.push(json!({
                "id": p.id,
                "name": p.fields.name,
                "vars": vars,
                "fixed": { "globals": globals },
            }));
        }

        // 1) Profiles availability (fast, local state + remote state if phones/clouds selected).
        let mut profile_checks: Vec<PreflightItem> = Vec::new();
        for id in &profile_ids {
            let Ok(p) = self.get(id) else {
                profile_checks.push(PreflightItem {
                    kind: "profile".into(), target_id: Some(id.clone()), target_name: None,
                    status: PreflightStatus::Fail, summary: "Profile not found".into(),
                    detail: None, step: None, busy_with: None, is_warmup: false, blocking: true,
                });
                continue;
            };
            if let Some(what) = self.busy_with(id) {
                let is_warmup = what == "a warm-up session";
                let (status, summary) = match on_busy {
                    OnBusy::Fail => (PreflightStatus::Fail, format!("{} is busy with {what}", p.fields.name)),
                    OnBusy::PauseWarmup if is_warmup => (PreflightStatus::Warn, format!("{} is in a warm-up (will pause & resume)", p.fields.name)),
                    _ => (PreflightStatus::Warn, format!("{} is busy with {what} (will wait in queue)", p.fields.name)),
                };
                profile_checks.push(PreflightItem {
                    kind: "profile".into(), target_id: Some(p.id), target_name: Some(p.fields.name),
                    status, summary, detail: None, step: None, busy_with: Some(what.into()), is_warmup, blocking: false,
                });
            } else {
                let open_note = self.sup.is_active(id).then(|| "Already open — flow will run in a new tab.".to_string());
                profile_checks.push(PreflightItem {
                    kind: "profile".into(), target_id: Some(p.id), target_name: Some(p.fields.name.clone()),
                    status: PreflightStatus::Ok, summary: format!("{} is free", p.fields.name),
                    detail: open_note, step: None, busy_with: None, is_warmup: false, blocking: false,
                });
            }
        }
        if !req.phone_ids.is_empty() {
            let phones = self.phones().await.unwrap_or_default();
            for pid in &req.phone_ids {
                let key = format!("phone:{pid}");
                let name = phones.iter().find(|x| &x.id == pid).map(|x| x.name.clone()).unwrap_or_else(|| pid.clone());
                if let Some(what) = self.busy_with(&key) {
                    let status = if on_busy == OnBusy::Fail { PreflightStatus::Fail } else { PreflightStatus::Warn };
                    profile_checks.push(PreflightItem {
                        kind: "profile".into(), target_id: Some(key), target_name: Some(name.clone()),
                        status, summary: format!("{name} is busy with {what}"),
                        detail: None, step: None, busy_with: Some(what.into()), is_warmup: false, blocking: false,
                    });
                } else {
                    profile_checks.push(PreflightItem {
                        kind: "profile".into(), target_id: Some(key), target_name: Some(name.clone()),
                        status: PreflightStatus::Ok, summary: format!("{name} is free"),
                        detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                    });
                }
            }
        }
        if !req.cloud_ids.is_empty() {
            let sessions = self.cloud_list().await.ok().and_then(|v| v["sessions"].as_array().cloned()).unwrap_or_default();
            for cid in &req.cloud_ids {
                let key = format!("cloud:{cid}");
                let session = sessions.iter().find(|s| s["id"].as_str() == Some(cid.as_str()));
                let name = session
                    .and_then(|s| s["note"].as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("Cloud browser {}", cid.chars().take(8).collect::<String>()));
                if session.is_none() {
                    profile_checks.push(PreflightItem {
                        kind: "profile".into(), target_id: Some(key), target_name: Some(name.clone()),
                        status: PreflightStatus::Fail, summary: format!("{name} has ended"),
                        detail: Some("Start a new cloud browser before running.".into()), step: None,
                        busy_with: None, is_warmup: false, blocking: true,
                    });
                } else if let Some(what) = self.busy_with(&key) {
                    let status = if on_busy == OnBusy::Fail { PreflightStatus::Fail } else { PreflightStatus::Warn };
                    profile_checks.push(PreflightItem {
                        kind: "profile".into(), target_id: Some(key), target_name: Some(name.clone()),
                        status, summary: format!("{name} is busy with {what}"),
                        detail: None, step: None, busy_with: Some(what.into()), is_warmup: false, blocking: false,
                    });
                } else {
                    profile_checks.push(PreflightItem {
                        kind: "profile".into(), target_id: Some(key), target_name: Some(name.clone()),
                        status: PreflightStatus::Ok, summary: format!("{name} is ready"),
                        detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                    });
                }
            }
        }

        // 2) URL checks (static flow_check + rendered per-profile URL validation).
        let known: Vec<String> = req.vars.keys().cloned().chain(req.rows.values().flat_map(|r| r.keys().cloned())).collect();
        let url_fut = async {
            let mut items = Vec::new();
            match self.flow_check(flow.clone(), known, &req.extra_flows).await {
                Ok(Value::Array(list)) => {
                    for p in list {
                        items.push(PreflightItem {
                            kind: "urls".into(), target_id: None, target_name: None,
                            status: PreflightStatus::Fail,
                            summary: p["message"].as_str().unwrap_or("Flow problem").to_string(),
                            detail: None,
                            step: p["step"].as_str().map(String::from),
                            busy_with: None, is_warmup: false, blocking: true,
                        });
                    }
                }
                Ok(_) => {}
                Err(e) => items.push(PreflightItem {
                    kind: "urls".into(), target_id: None, target_name: None,
                    status: PreflightStatus::Fail, summary: format!("Couldn't check flow: {e:#}"),
                    detail: None, step: None, busy_with: None, is_warmup: false, blocking: true,
                }),
            }
            if !url_profiles.is_empty() {
                if let Ok(Value::Array(list)) = runner::oneshot(
                    &settings,
                    &self.paths.engines(),
                    "flow_preflight_urls",
                    json!({ "flow": flow, "flows": flows, "profiles": url_profiles }),
                    &self.paths.state,
                ).await {
                    for p in list {
                        let pid = p["profile_id"].as_str().map(String::from);
                        let pname = p["profile_name"].as_str().map(String::from);
                        let msg = p["message"].as_str().unwrap_or("Invalid URL").to_string();
                        if pid.is_none() && items.iter().any(|x| x.summary == msg && x.step.as_deref() == p["step"].as_str()) {
                            continue;
                        }
                        let summary = match &pname {
                            Some(n) => format!("{n}: {msg}"),
                            None => msg,
                        };
                        items.push(PreflightItem {
                            kind: "urls".into(), target_id: pid, target_name: pname,
                            status: PreflightStatus::Fail, summary, detail: None,
                            step: p["step"].as_str().map(String::from),
                            busy_with: None, is_warmup: false, blocking: true,
                        });
                    }
                }
            }
            if items.is_empty() {
                items.push(PreflightItem {
                    kind: "urls".into(), target_id: None, target_name: None,
                    status: PreflightStatus::Ok, summary: "All URLs look valid".into(),
                    detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                });
            }
            items
        };

        // 3) Proxy checks (deduplicated by proxy address, concurrent up to 6).
        let proxy_fut = async {
            let mut unique: Vec<String> = Vec::new();
            for p in &profiles {
                let addr = p.fields.proxy.trim();
                if !addr.is_empty() && !unique.iter().any(|x| crate::proxies::same_address(x, addr)) {
                    unique.push(addr.to_string());
                }
            }
            let pool_snapshot = self.proxy_pool().unwrap_or_default();
            let gate = Arc::new(tokio::sync::Semaphore::new(6));
            let mut results: Vec<(String, crate::proxies::Check)> = Vec::new();
            let mut tasks = tokio::task::JoinSet::new();
            for addr in unique {
                let (core, gate) = (self.clone(), gate.clone());
                tasks.spawn(async move {
                    let _permit = gate.acquire_owned().await;
                    let check = core.probe(&addr).await;
                    (addr, check)
                });
            }
            while let Some(res) = tasks.join_next().await {
                if let Ok((addr, check)) = res {
                    if let Some(entry) = pool_snapshot.iter().find(|e| crate::proxies::same_address(&e.proxy.address, &addr)) {
                        let _ = self.with_db(|c| crate::proxies::record(c, &entry.proxy.id, check.clone()));
                        (self.notify)("proxies-changed", json!(entry.proxy.id));
                    }
                    results.push((addr, check));
                }
            }
            let mut items = Vec::new();
            for p in &profiles {
                let addr = p.fields.proxy.trim();
                if addr.is_empty() {
                    items.push(PreflightItem {
                        kind: "proxy".into(), target_id: Some(p.id.clone()), target_name: Some(p.fields.name.clone()),
                        status: PreflightStatus::Skip, summary: format!("{}: direct connection (no proxy)", p.fields.name),
                        detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                    });
                    continue;
                }
                let Some((_, check)) = results.iter().find(|(a, _)| crate::proxies::same_address(a, addr)) else { continue };
                if check.ok {
                    let ip = check.ip.as_deref().unwrap_or("unknown IP");
                    let cc = check.country.as_deref().map(|c| format!(" ({c})")).unwrap_or_default();
                    let ms = check.latency_ms.map(|m| format!(" · {m} ms")).unwrap_or_default();
                    items.push(PreflightItem {
                        kind: "proxy".into(), target_id: Some(p.id.clone()), target_name: Some(p.fields.name.clone()),
                        status: PreflightStatus::Ok, summary: format!("{}: {ip}{cc}{ms}", p.fields.name),
                        detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                    });
                } else {
                    let err = check.error.clone().unwrap_or_else(|| "Proxy did not answer.".into());
                    let (status, detail) = if proxy_recovery {
                        (PreflightStatus::Warn, format!("{err} Proxy recovery is on and will try a new session or same-country spare."))
                    } else {
                        (PreflightStatus::Fail, format!("{err} Turn on Proxy recovery to try a new session or same-country spare automatically."))
                    };
                    items.push(PreflightItem {
                        kind: "proxy".into(), target_id: Some(p.id.clone()), target_name: Some(p.fields.name.clone()),
                        status, summary: format!("{}: proxy didn't answer", p.fields.name),
                        detail: Some(detail), step: None, busy_with: None, is_warmup: false, blocking: false,
                    });
                }
            }
            items
        };

        // 4) AI key & credit check (only when the flow has enabled reachable AI steps, skipping ai: "chat").
        let ai_jobs = reaches_ai_jobs(&flow, &flows);
        let ai_cfg = ai_config(&settings);
        let ai_fut = async {
            if ai_jobs.is_empty() {
                return vec![PreflightItem {
                    kind: "ai".into(), target_id: None, target_name: None,
                    status: PreflightStatus::Skip, summary: "This flow doesn't call an AI API".into(),
                    detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                }];
            }
            let checks_json: Vec<Value> = ai_jobs.iter().map(|(job, choice)| json!({ "job": job, "choice": choice })).collect();
            match runner::oneshot(
                &settings,
                &self.paths.engines(),
                "ai_preflight",
                json!({ "ai": ai_cfg, "checks": checks_json }),
                &self.paths.state,
            ).await {
                Ok(res) => {
                    let mut items = Vec::new();
                    for c in res["checks"].as_array().into_iter().flatten() {
                        let status = match c["status"].as_str() {
                            Some("ok") => PreflightStatus::Ok,
                            Some("warn") => PreflightStatus::Warn,
                            _ => PreflightStatus::Fail,
                        };
                        let name = c["name"].as_str().unwrap_or("AI").to_string();
                        let msg = c["message"].as_str().unwrap_or("").to_string();
                        items.push(PreflightItem {
                            kind: "ai".into(),
                            target_id: c["choice"].as_str().filter(|s| !s.is_empty()).map(String::from),
                            target_name: Some(name),
                            status,
                            summary: msg,
                            detail: None,
                            step: None,
                            busy_with: None,
                            is_warmup: false,
                            blocking: false,
                        });
                    }
                    if items.is_empty() {
                        items.push(PreflightItem {
                            kind: "ai".into(), target_id: None, target_name: None,
                            status: PreflightStatus::Ok, summary: "AI ready".into(),
                            detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                        });
                    }
                    items
                }
                Err(e) => vec![PreflightItem {
                    kind: "ai".into(), target_id: None, target_name: None,
                    status: PreflightStatus::Fail, summary: format!("Couldn't verify AI key: {e:#}"),
                    detail: None, step: None, busy_with: None, is_warmup: false, blocking: false,
                }],
            }
        };

        let (urls, proxies, ai) = tokio::join!(url_fut, proxy_fut, ai_fut);
        let all = profile_checks.iter().chain(&proxies).chain(&ai).chain(&urls);
        let ok = all.clone().all(|item| item.status != PreflightStatus::Fail);
        let has_warnings = all.clone().any(|item| item.status == PreflightStatus::Warn);

        Ok(PreflightReport {
            ok,
            has_warnings,
            checked_at: Utc::now().to_rfc3339(),
            on_busy,
            proxy_recovery,
            profiles: profile_checks,
            proxies,
            ai,
            urls,
        })
    }

    /// Waits for a busy profile/phone/cloud browser according to `policy`:
    /// - `Fail`: returns an error immediately if busy;
    /// - `PauseWarmup`: pauses an active warm-up session (resumed via the returned `PausedWarmup` guard), queues otherwise;
    /// - `Wait`: queues until free (up to `limit`).
    /// Returns `None` when stopped/quitting while waiting.
    async fn claim_when_free_within(
        self: &Arc<Self>,
        run_id: &str,
        pid: &str,
        limit: Duration,
        poll: Duration,
        policy: OnBusy,
    ) -> Option<Result<(crate::core::Claim, Option<PausedWarmup>)>> {
        let started = tokio::time::Instant::now();
        let mut waiting = false;
        let mut paused_guard: Option<PausedWarmup> = None;
        let mut logged_wait = false;
        loop {
            if self.stop_asked(run_id) || self.quitting() {
                return None;
            }
            match self.claim(pid, Role::Flow) {
                Ok(c) => {
                    if waiting {
                        self.item(run_id, pid, |i| i.note = None);
                    }
                    return Some(Ok((c, paused_guard)));
                }
                Err(e) => {
                    let Some(busy) = e.downcast_ref::<crate::core::Busy>() else {
                        return Some(Err(e));
                    };
                    if policy == OnBusy::Fail {
                        return Some(Err(e));
                    }
                    if policy == OnBusy::PauseWarmup && busy.what == "a warm-up session" && paused_guard.is_none() {
                        let name = self.get(pid).map(|p| p.fields.name).unwrap_or_else(|_| pid.to_string());
                        let note = format!("Pausing warm-up for {name} (resumes afterwards)");
                        self.item(run_id, pid, |i| {
                            i.status = ItemStatus::Queued;
                            i.note = Some(note.clone());
                            i.add_log("info", &note);
                        });
                        (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "info", "message": note } }));
                        match self.warmup_pause_for_run(pid).await {
                            Ok(true) => {
                                paused_guard = Some(PausedWarmup { core: self.clone(), run_id: run_id.to_string(), profile_id: pid.to_string() });
                                let line = format!("Paused warm-up for {name}; it will resume when this run finishes.");
                                self.item(run_id, pid, |i| i.add_log("info", &line));
                                (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "info", "message": line } }));
                                continue;
                            }
                            Ok(false) => {}
                            Err(pe) => {
                                let line = format!("Couldn't pause warm-up for {name}: {pe:#}. Waiting in queue instead.");
                                self.item(run_id, pid, |i| i.add_log("warn", &line));
                                (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "warn", "message": line } }));
                            }
                        }
                    }
                    if started.elapsed() >= limit {
                        let mins = (limit.as_secs() / 60).max(1);
                        let name = self.get(pid).map(|p| p.fields.name).unwrap_or_else(|_| pid.to_string());
                        return Some(Err(anyhow!("{name} was still busy with {} after {mins} min.", busy.what)));
                    }
                    if !logged_wait {
                        logged_wait = true;
                        let name = self.get(pid).map(|p| p.fields.name).unwrap_or_else(|_| pid.to_string());
                        let line = format!("{name} is busy with {}; waiting in queue…", busy.what);
                        self.item(run_id, pid, |i| i.add_log("info", &line));
                        (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "info", "message": line } }));
                    }
                    waiting = true;
                    let note = format!("Waiting for {} to finish", busy.what);
                    self.item(run_id, pid, |i| {
                        i.status = ItemStatus::Queued;
                        i.note = Some(note);
                    });
                    let slice = Duration::from_millis(250).min(poll);
                    let mut slept = Duration::ZERO;
                    while slept < poll {
                        if self.stop_asked(run_id) || self.quitting() {
                            return None;
                        }
                        tokio::time::sleep(slice).await;
                        slept += slice;
                    }
                }
            }
        }
    }

    async fn claim_when_free(
        self: &Arc<Self>,
        run_id: &str,
        pid: &str,
        policy: OnBusy,
    ) -> Option<Result<(crate::core::Claim, Option<PausedWarmup>)>> {
        self.claim_when_free_within(run_id, pid, BUSY_WAIT_LIMIT, BUSY_WAIT, policy).await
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
        let at = until.with_timezone(&Local);
        let note = format!("{what} at {}", at.format(if at.date_naive() == Local::now().date_naive() { "%H:%M:%S" } else { "%H:%M on %-d %b" }));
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
        let (_paused_warmup, _claim) = match self.claim_when_free(run_id, pid, sh.on_busy).await {
            Some(Ok((c, pw))) => (pw, c),
            Some(Err(e)) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
            None => return self.item(run_id, pid, stopped),
        };
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Starting;
            i.note = None;
            i.started_at = Some(Utc::now());
        });
        // A browser on its way up or down is waited for, so it is never driven half open.
        // A stop ends that wait: it can be as long as a backup takes.
        let was_open = tokio::select! {
            open = self.open_now(pid) => open,
            _ = async { while !self.stop_asked(run_id) { tokio::time::sleep(Duration::from_millis(250)).await } } => return self.item(run_id, pid, stopped),
        };
        let keep = sh.req.keep_open || sh.flow["settings"]["keep_open"] == true;
        if !was_open {
            let mut rounds = 0;
            let mut proxy_retried = false;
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
                // Dead proxy at launch (opt-in): roll a new sticky session or take a same-country spare, retry once, and log IP change.
                if sh.proxy_recovery && !proxy_retried && crate::watch::is_proxy_connect_error(&err) && !self.stop_asked(run_id) {
                    proxy_retried = true;
                    let trying = "Proxy didn't connect. Trying a new session or same-country spare from the pool…";
                    self.item(run_id, pid, |i| {
                        i.status = ItemStatus::Starting;
                        i.note = Some(trying.into());
                        i.add_log("warn", trying);
                    });
                    (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "warn", "message": trying } }));
                    match self.fix_dead_proxy_for_launch(pid, &err).await {
                        Ok(recovery) => {
                            let line = format!("{} Retrying launch once.", recovery.message);
                            self.item(run_id, pid, |i| {
                                i.note = Some(line.clone());
                                i.add_log("info", &line);
                            });
                            (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "info", "message": line } }));
                            continue;
                        }
                        Err(fix_err) => {
                            let line = format!("Proxy recovery couldn't replace the proxy: {fix_err:#}");
                            self.item(run_id, pid, |i| i.add_log("warn", &line));
                            (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": { "t": "log", "level": "warn", "message": line } }));
                        }
                    }
                }
                if self.stop_asked(run_id) {
                    return self.item(run_id, pid, stopped);
                }
                let hint = if !sh.proxy_recovery && crate::watch::is_proxy_connect_error(&err) {
                    " (Proxy recovery is off for this run.)"
                } else {
                    ""
                };
                return self.item(run_id, pid, |i| i.fail(&format!("Couldn't open the browser: {err}{hint}")));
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
        let signup = if sh.signup { self.signup_payload(pid, &sh.settings).unwrap_or(Value::Null) } else { Value::Null };
        let msg = json!({
            "cmd": "flow_run", "run_id": format!("{run_id}:{pid}"), "flow": sh.flow, "flows": sh.flows,
            "vars": automation::run_vars(&sh.flow, data, &sh.req.vars, sh.req.rows.get(pid)),
            "store": data.map(|d| d.store.clone()).unwrap_or_default(), "globals": sh.globals,
            "logins": logins, "logins_error": logins_error, "ai": sh.ai, "captcha": sh.captcha, "signup": signup,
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
        // A sign-up whose browser was closed under it never said how it ended.
        if sh.signup && self.with_db(|c| crate::accounts::cut_off(c, Some(pid), "Stopped before it finished.")).is_ok_and(|n| n > 0) {
            (self.notify)("accounts-changed", json!({ "profile": pid }));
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
        let (_paused_warmup, _claim) = match self.claim_when_free(run_id, pid, sh.on_busy).await {
            Some(Ok((c, pw))) => (pw, c),
            Some(Err(e)) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
            None => return self.item(run_id, pid, item_stopped),
        };
        self.item(run_id, pid, |i| {
            i.status = ItemStatus::Starting;
            i.note = None;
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
        let result = match (self.settings(), self.mobilerun_key_for_phone(device).await) {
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
        let (_paused_warmup, _claim) = match self.claim_when_free(run_id, pid, sh.on_busy).await {
            Some(Ok((c, pw))) => (pw, c),
            Some(Err(e)) => return self.item(run_id, pid, |i| i.fail(&format!("{e:#}"))),
            None => return self.item(run_id, pid, item_stopped),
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
        // Whether Clearcote's own box clicker is on there (null: not known): a flow's Solve captcha keeps off its boxes then.
        let config = json!({ "endpoint": relay.url, "id": pid, "name": name, "state_dir": state_dir,
                             "provider": self.cloud_provider(id), "box_clicks": self.cloud_box_clicks(id) });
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
            // A phone or a cloud browser has no profile to sign up with: account steps there say so.
            "logins": {}, "logins_error": no_logins, "ai": sh.ai, "captcha": sh.captcha, "signup": Value::Null,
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

    /// The person's answer to a sign-up waiting on a stuck screen (an item paused for "rescue"): `do` carries out the
    /// AI's idea, `self` leaves the screen to the person (who then presses Resume), `stop` ends the sign-up for them.
    pub async fn run_answer(&self, run_id: &str, profile_id: &str, value: &str) -> Result<()> {
        if !matches!(value, "do" | "self" | "stop") {
            bail!("Answer do, self or stop.");
        }
        let waiting = self.active.lock().unwrap().get(run_id).and_then(|r| r.items.iter().find(|i| i.profile_id == profile_id).map(|i| i.rescue.is_some()));
        match waiting {
            None => {
                self.run(run_id)?;
                bail!("That run has already finished.");
            }
            Some(false) => bail!("That sign-up isn't waiting for an answer any more."),
            Some(true) => {}
        }
        self.sup.command(profile_id, json!({ "cmd": "flow_ctl", "run_id": format!("{run_id}:{profile_id}"), "op": "answer", "value": value })).await?;
        Ok(())
    }

    /// Pending Ask AI (chat) decision questions across all active runs.
    pub fn pending_questions(&self) -> Vec<Value> {
        let mut out = Vec::new();
        for run in self.active.lock().unwrap().values() {
            for item in &run.items {
                if let Some(q) = &item.question {
                    out.push(json!({
                        "run_id": run.id,
                        "flow_id": run.flow_id,
                        "flow_name": run.flow_name,
                        "profile_id": item.profile_id,
                        "profile_name": item.profile_name,
                        "step": item.step,
                        "question": q,
                    }));
                }
            }
        }
        out
    }

    /// Answers an active Ask AI (chat) decision question and resumes the paused profile's run.
    pub async fn run_question_answer(&self, run_id: &str, profile_id: &str, value: Value) -> Result<()> {
        let waiting = self.active.lock().unwrap().get(run_id).and_then(|r| {
            r.items.iter().find(|i| i.profile_id == profile_id).map(|i| i.question.is_some())
        });
        match waiting {
            None => {
                self.run(run_id)?;
                bail!("That run has already finished.");
            }
            Some(false) => bail!("That profile isn't waiting for a chat answer right now."),
            Some(true) => {}
        }
        let encoded = match value {
            Value::String(s) => s,
            other => other.to_string(),
        };
        self.sup.command(profile_id, json!({
            "cmd": "flow_ctl",
            "run_id": format!("{run_id}:{profile_id}"),
            "op": "answer",
            "value": encoded,
        })).await?;
        Ok(())
    }

    /// Signs a profile up on a site, in a run of its own (a one-step flow). `options`: the Sign up step's other
    /// fields (catalog.json), as the step takes them.
    pub async fn signup_start(self: &Arc<Self>, profile_id: &str, url: &str, options: Value, trigger: &str) -> Result<String> {
        self.signup_sites_start(profile_id, &[url.to_string()], options, trigger).await
    }

    /// Signs one profile up on several sites in one run, one after another with a pause between them. A site that
    /// fails or needs the person doesn't stop the others; a site the profile already has an account on is skipped
    /// unless the options say otherwise.
    pub async fn signup_sites_start(self: &Arc<Self>, profile_id: &str, urls: &[String], options: Value, trigger: &str) -> Result<String> {
        self.get(profile_id)?;
        let typed: Vec<&str> = urls.iter().map(|u| u.trim()).filter(|u| !u.is_empty()).collect();
        if typed.is_empty() {
            bail!("Write the site to sign up on, like example.com.");
        }
        if typed.len() > SIGNUP_SITES_A_RUN {
            bail!("One run signs up on at most {SIGNUP_SITES_A_RUN} sites. Split the list.");
        }
        let settings = self.settings()?;
        let made = self.with_db(|c| crate::accounts::site_counts(c, Utc::now() - chrono::Duration::hours(24)))?;
        let base = match options {
            Value::Object(o) => Value::Object(o),
            Value::Null => json!({}),
            _ => bail!("The sign-up's options are a set of named values."),
        };
        let mut sites: Vec<String> = Vec::new();
        let mut steps: Vec<Value> = Vec::new();
        for t in &typed {
            let (url, site) = site_url(t)?;
            if settings.signup.block_list.iter().any(|b| *b == site || site.ends_with(&format!(".{b}"))) {
                bail!("{site} is on your block list (Settings → Sign up).");
            }
            // Finishing the account the profile has there makes no new one (the runner counts the same way).
            let has = self.with_db(|c| crate::accounts::by_site(c, profile_id, &site))?.is_some_and(|a| a.status != "failed");
            if !has && made.get(&site).and_then(Value::as_i64).unwrap_or(0) >= SIGNUPS_PER_SITE_A_DAY {
                bail!("Masq has made {SIGNUPS_PER_SITE_A_DAY} accounts on {site} in the last 24 hours. Try again tomorrow.");
            }
            if sites.contains(&site) {
                bail!("{site} is in the list twice.");
            }
            let mut step = base.clone();
            step["url"] = json!(url);
            if typed.len() > 1 && step.get("exists").is_none() {
                step["exists"] = json!("skip");
            }
            if !steps.is_empty() {
                steps.push(json!({ "id": format!("w{}", steps.len() + 1), "type": "wait", "p": { "seconds": "30-90" } }));
            }
            steps.push(json!({ "id": format!("s{}", steps.len() + 1), "type": "signup", "p": step }));
            sites.push(site);
        }
        let flow = if sites.len() == 1 {
            json!({ "id": "", "name": format!("Sign up on {}", sites[0]), "vars": [], "settings": {}, "steps": steps })
        } else {
            json!({ "id": "", "name": format!("Sign up on {} sites", sites.len()), "vars": [], "settings": { "on_error": "continue" }, "steps": steps })
        };
        self.run_start(RunRequest { flow: Some(flow), profile_ids: vec![profile_id.to_string()], concurrency: Some(1), trigger: Some(trigger.into()), ..Default::default() }).await
    }

    /// Checks an account (is the profile still logged in there?) in a run of its own.
    pub async fn account_check_start(self: &Arc<Self>, account_id: &str, trigger: &str) -> Result<String> {
        self.account_run(account_id, "account_check", "Check account on", trigger).await
    }

    /// Logs the profile in to an account's site with its saved login, in a run of its own.
    pub async fn login_start(self: &Arc<Self>, account_id: &str, trigger: &str) -> Result<String> {
        self.account_run(account_id, "login", "Log in to", trigger).await
    }

    async fn account_run(self: &Arc<Self>, account_id: &str, kind: &str, what: &str, trigger: &str) -> Result<String> {
        let a = self.with_db(|c| crate::accounts::get(c, account_id))?;
        let url = if a.url.trim().is_empty() { format!("https://{}", a.site) } else { a.url.clone() };
        let flow = one_step_flow(&format!("{what} {}", a.site), kind, json!({ "url": url }));
        self.run_start(RunRequest { flow: Some(flow), profile_ids: vec![a.profile_id], concurrency: Some(1), trigger: Some(trigger.into()), ..Default::default() }).await
    }

    /// Asks a runner job about an AI: `ai_test` (does it answer, how it gives JSON, does it read pictures, its
    /// models) or `ai_models`. `connection` as Settings → AI has it, saved or not.
    pub async fn ai_connection(&self, cmd: &str, connection: &Value) -> Result<Value> {
        let s = self.settings()?;
        let conn = connection_for(&s, connection)?;
        runner::oneshot(&s, &self.paths.engines(), cmd, json!({ "connection": conn }), &self.paths.state).await
    }

    /// One question to an AI for a job (the persona maker's, when that job isn't Claude's): the request as the app
    /// sends it, with the AIs from Settings added.
    pub async fn ai_ask(&self, mut req: Value) -> Result<Value> {
        let s = self.settings()?;
        if !req.is_object() {
            bail!("Ask the AI something.");
        }
        let ai = ai_config(&s);
        if ai.is_null() {
            bail!("Add an AI in Settings → AI first.");
        }
        req["ai"] = ai;
        runner::oneshot_within(&s, &self.paths.engines(), "ai_ask", req, &self.paths.state, AI_ASK_LIMIT).await
    }

    /// One request of the AI flow maker on an AI that isn't Claude: an OpenAI-style /chat/completions body, sent to the
    /// connection as Settings → AI has it (its address, key, headers and model), the reply handed back whole. Here,
    /// not in the app's window, so a model on this computer answers without its own browser-access settings.
    pub async fn ai_chat(&self, connection_id: &str, body: Value) -> Result<Value> {
        let s = self.settings()?;
        let c = s.ai_connections.iter().find(|c| c.id == connection_id).ok_or_else(|| anyhow!("That AI isn't in Settings → AI any more. Choose another."))?;
        chat_with(c, body, AI_CHAT_LIMIT).await
    }

    /// Validates a Claude API key (and optional model ID) directly in `masq-core`.
    pub async fn claude_check_key(&self, key: &str, model: &str) -> Result<Value> {
        crate::claude::check_key(key, model).await
    }

    pub async fn claude_stream(&self, stream_id: &str, body: Value, betas: Vec<String>) -> Result<Value> {
        let key = self.settings()?.claude_api_key;
        crate::claude::stream_messages(&self.notify, &self.claude_streams, &key, stream_id, body, betas).await
    }

    pub fn claude_stream_stop(&self, stream_id: &str) {
        self.claude_streams.stop(stream_id);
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
        let signup = if uses_signup(&flow, &flows) { self.signup_payload(id, &settings)? } else { Value::Null };
        let msg = json!({
            "cmd": "flow_run", "run_id": format!("{run_id}:{id}"), "flow": flow, "flows": flows,
            "vars": automation::run_vars(&flow, data.as_ref(), &vars, None),
            "store": data.as_ref().map(|d| d.store.clone()).unwrap_or_default(),
            "globals": serde_json::to_value(&settings.global_vars).unwrap_or_default(),
            "logins": logins, "logins_error": logins_error, "ai": ai, "captcha": captcha, "signup": signup,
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

    /// Something a profile's runner streamed: a flow's step or log line, a recorded step, or what a sign-up did.
    pub(crate) fn runner_event(&self, profile_id: &str, ev: Value) {
        match ev["event"].as_str() {
            Some("flow") => {
                let Some((run_id, pid)) = ev["run"].as_str().and_then(|r| r.split_once(':')) else { return };
                let turned = matches!(ev["t"].as_str(), Some("paused") | Some("resumed"));
                let mut flow_id = String::new();
                let mut profile_name = pid.to_string();
                if let Some(run) = self.active.lock().unwrap().get_mut(run_id) {
                    flow_id = run.flow_id.clone();
                    if let Some(i) = run.item_mut(pid) {
                        profile_name = i.profile_name.clone();
                        i.apply(&ev);
                    }
                }
                if ev["t"].as_str() == Some("log") {
                    if let Some(msg) = ev["message"].as_str() {
                        if let Some(raw_json) = msg.strip_prefix("[search_event] ") {
                            self.record_search_event(&flow_id, run_id, pid, raw_json);
                        } else if let Some(alert) = msg.strip_prefix("[telegram_alert] ") {
                            self.telegram_search_alert(Some(run_id), &profile_name, alert);
                        }
                    }
                }
                (self.notify)("flow-event", json!({ "run": run_id, "profile": pid, "event": ev }));
                if turned {
                    self.runs_changed(run_id);
                }
            }
            Some("record") => (self.notify)("flow-recorded", json!({ "profile": profile_id, "event": ev })),
            // Solve captchas while I browse: what it did, for a notice.
            Some("captcha") => (self.notify)("captcha-notice", json!({ "profile": profile_id, "text": ev["text"], "error": ev["error"] })),
            // What a sign-up made or learned (accounts.rs). May hold a password: never logged.
            Some("signup") => self.signup_event(profile_id, &ev),
            // Network bytes and blocked image/video count reported by the runner's DataMeter.
            Some("traffic") => {
                if !crate::runner::is_remote(profile_id) {
                    let bytes = ev["bytes"].as_u64().unwrap_or(0);
                    let blocked = ev["blocked"].as_u64().unwrap_or(0);
                    self.add_traffic(profile_id, bytes, blocked);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::profiles::{AiConnection, ProfileFields};
    use crate::runner::StatusInfo;

    fn core(dir: &std::path::Path) -> Arc<Core> {
        Core::open(Paths::new(dir.join("data"), dir.join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
                   Arc::new(|_: &str, _: Value| {})).unwrap()
    }

    #[tokio::test]
    async fn the_flow_maker_s_request_reaches_the_connection_with_its_key_model_and_headers() {
        use axum::http::HeaderMap;
        use axum::routing::post;
        use axum::{Json, Router};
        let app = Router::new().route("/v1/chat/completions", post(|h: HeaderMap, Json(body): Json<Value>| async move {
            if h.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer sk-right") {
                return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({ "error": { "message": "Incorrect API key sk-wrong" } })));
            }
            (axum::http::StatusCode::OK, Json(json!({ "choices": [{ "message": { "role": "assistant", "content": "ok" } }],
                                                      "model": body["model"], "extra": h.get("x-extra").and_then(|v| v.to_str().ok()),
                                                      "tools": body["tools"] })))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1/", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut c = AiConnection { id: "c_00000001".into(), provider: "custom".into(), name: "Box".into(), base_url: base, style: "openai".into(),
                                   key: "sk-right".into(), model: "qwen3.5:9b-64k".into(), ..Default::default() };
        c.headers.insert("X-Extra".into(), "yes".into());
        let body = json!({ "model": "whatever", "messages": [{ "role": "user", "content": "hi" }], "tools": [{ "type": "function" }] });
        let got = chat_with(&c, body.clone(), Duration::from_secs(10)).await.unwrap();
        assert_eq!((got["model"].as_str(), got["extra"].as_str(), got["tools"][0]["type"].as_str()), (Some("qwen3.5:9b-64k"), Some("yes"), Some("function")));
        c.key = "sk-wrong".into();
        let said = chat_with(&c, body.clone(), Duration::from_secs(10)).await.unwrap_err().to_string();
        assert!(said.contains("Box refused the request (401)") && !said.contains("sk-wrong"), "{said}");
        c.style = "anthropic".into();
        assert!(chat_with(&c, body.clone(), Duration::from_secs(10)).await.unwrap_err().to_string().contains("speaks like Anthropic"));
        let gone = AiConnection { id: "c_2".into(), provider: "ollama".into(), name: "Ollama".into(), base_url: "http://127.0.0.1:9/v1".into(),
                                  style: "openai".into(), model: "m".into(), ..Default::default() };
        let said = chat_with(&gone, body, Duration::from_secs(10)).await.unwrap_err().to_string();
        assert!(said.contains("Is Ollama on? Turn it on in Settings → AI"), "{said}");
    }

    #[test]
    fn only_a_sign_up_step_the_flow_really_reaches_counts() {
        let flows = json!({
            "sub": { "id": "sub", "steps": [{ "type": "if", "branches": [{ "steps": [{ "type": "signup", "p": {} }] }] }] },
            "loop": { "id": "loop", "steps": [{ "type": "call", "p": { "flow": "loop" } }] },
            "other": { "id": "other", "steps": [{ "type": "signup", "p": {} }] },
        });
        assert!(reaches_signup(&json!({ "steps": [{ "type": "signup", "p": {} }] }), &flows));
        assert!(reaches_signup(&json!({ "steps": [{ "type": "call", "p": { "flow": "sub" } }] }), &flows), "through a flow it runs");
        assert!(!reaches_signup(&json!({ "steps": [{ "type": "goto", "p": {} }] }), &flows), "a Sign up step in a flow it never runs doesn't count");
        assert!(!reaches_signup(&json!({ "steps": [{ "type": "signup", "disabled": true, "p": {} }] }), &flows), "nor one turned off");
        assert!(!reaches_signup(&json!({ "id": "loop", "steps": [{ "type": "call", "p": { "flow": "loop" } }] }), &flows), "a flow calling itself ends");
        assert!(uses_signup(&json!({ "steps": [{ "type": "email_code", "p": {} }] }), &json!({})));
        assert!(uses_ai(&json!({ "steps": [{ "type": "account_check", "p": {} }] }), &json!({})));
        assert!(!uses_signup(&json!({ "steps": [{ "type": "ai", "p": {} }] }), &json!({})));
    }

    #[test]
    fn the_runner_is_sent_every_ai_with_a_model_claude_first_and_the_jobs() {
        let mut s = crate::profiles::Settings::default();
        assert!(ai_config(&s).is_null(), "no AI at all");
        s.ai_connections = vec![
            AiConnection { id: "c_00000001".into(), provider: "groq".into(), name: "Groq".into(), base_url: "https://api.groq.com/openai/v1".into(),
                           style: "openai".into(), key: "gsk".into(), model: "llama".into(), ..Default::default() },
            AiConnection { id: "c_00000002".into(), provider: "openai".into(), model: String::new(), ..Default::default() },
        ];
        s.ai_jobs.signup = "c_00000001".into();
        s.ai_backup = vec!["claude".into()];
        let ai = ai_config(&s);
        assert_eq!(ai["connections"].as_array().map(Vec::len), Some(1), "one without a model can't be used");
        assert_eq!((ai["key"].as_str(), ai["jobs"]["signup"].as_str(), ai["jobs"]["ask"].as_str()), (Some(""), Some("c_00000001"), Some("claude")));
        s.claude_api_key = "sk-ant-x".into();
        let ai = ai_config(&s);
        assert_eq!((ai["connections"][0]["id"].as_str(), ai["connections"][0]["style"].as_str(), ai["connections"][1]["key"].as_str()), (Some("claude"), Some("anthropic"), Some("gsk")));
        assert_eq!(ai["backup"], json!(["claude"]));
        // Test with Claude's own key when the app sends none; another's saved key for one sent without it.
        assert_eq!(connection_for(&s, &json!({ "id": "claude" })).unwrap()["key"], "sk-ant-x");
        assert_eq!(connection_for(&s, &json!({ "id": "c_00000001", "provider": "groq", "base_url": "https://x/v1", "model": "m" })).unwrap()["key"], "gsk");
        assert!(connection_for(&s, &json!("claude")).is_err());
    }

    /// Daily at 09:00 with a spread, due at 10:30 and edited at 09:30: today's run still comes.
    #[tokio::test]
    async fn a_schedule_saved_again_with_the_same_times_keeps_its_next_start() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        let a = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let flow = core.save_flow(json!({ "name": "F", "steps": [] })).unwrap();
        let sent = core.save_schedule(Schedule { flow_id: flow["id"].as_str().unwrap().into(), profile_ids: vec![a.id.clone()], rule: Rule::Every { minutes: 60 },
                                                 enabled: true, spread_minutes: 30, ..Default::default() }).unwrap();
        // Since the app read it, it ran, and is due again in 5 minutes.
        let (ran, due) = (Utc::now() - chrono::Duration::minutes(70), Utc::now() + chrono::Duration::minutes(5));
        core.with_db(|c| automation::save_schedule(c, Schedule { last_run: Some(ran), next: Some(due), ..sent.clone() })).unwrap();
        let saved = core.save_schedule(Schedule { concurrency: 2, ..sent.clone() }).unwrap();
        assert_eq!((saved.next, saved.last_run, saved.concurrency), (Some(due), Some(ran), 2));
        let moved = core.save_schedule(Schedule { rule: Rule::Every { minutes: 120 }, ..sent.clone() }).unwrap();
        assert!(moved.next.unwrap() > Utc::now() + chrono::Duration::minutes(119), "other times start from now");
        let off = core.save_schedule(Schedule { enabled: false, ..moved.clone() }).unwrap();
        assert_eq!(off.next, None);
        assert!(core.save_schedule(Schedule { enabled: true, ..off }).unwrap().next.unwrap() > Utc::now() + chrono::Duration::minutes(119));
    }

    /// A profile whose folder is in use (a backup of many GB, say) keeps its turn waiting; Stop ends that wait too.
    #[tokio::test(flavor = "multi_thread")]
    async fn stop_ends_a_turn_that_waits_for_its_profile() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        let p = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let run = serde_json::from_value(json!({ "id": "r", "flow_id": "f", "flow_name": "F", "trigger": "manual", "started_at": Utc::now(), "concurrency": 1,
                                                 "status": "running", "items": [RunItem::new(&p.id, "A")], "flow": {} })).unwrap();
        core.active.lock().unwrap().insert("r".into(), run);
        let shared = Shared { flow: json!({}), flows: json!({}), req: RunRequest::default(), data: HashMap::new(), globals: json!({}), ai: Value::Null,
                              captcha: Value::Null, signup: false, settings: core.settings().unwrap(), on_busy: OnBusy::Wait, proxy_recovery: false };
        let _held = core.begin_launch(&p.id, "x").unwrap();
        let (c2, pid) = (core.clone(), p.id.clone());
        let turn = tokio::spawn(async move { c2.run_item("r", &pid, (0, 1), &shared).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!turn.is_finished());
        core.run_stop("r").await.unwrap();
        tokio::time::timeout(Duration::from_secs(3), turn).await.expect("it stops at once").unwrap();
        assert_eq!(core.run("r").unwrap().items[0].status, ItemStatus::Stopped);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_sign_up_runs_on_one_profile_at_a_time_and_within_the_site_limit() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        let a = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let b = core.create(ProfileFields { name: "B".into(), ..Default::default() }).unwrap();
        let sub = core.save_flow(json!({ "name": "Join", "steps": [{ "id": "s1", "type": "signup", "p": { "url": "https://example.com" } }] })).unwrap();
        let caller = json!({ "name": "Main", "steps": [{ "id": "s1", "type": "call", "p": { "flow": sub["id"] } }] });
        let req = |flow: Value, ids: Vec<String>| RunRequest { flow: Some(flow), profile_ids: ids, ..Default::default() };
        let said = core.run_start(req(caller, vec![a.id.clone(), b.id.clone()])).await.unwrap_err().to_string();
        assert_eq!(said, "A Sign up step runs on one profile at a time.");
        let several = json!({ "name": "Many", "steps": [{ "id": "s1", "type": "signup_sites", "p": { "sites": "a.com, b.com" } }] });
        let said = core.run_start(req(several, vec![a.id.clone(), b.id.clone()])).await.unwrap_err().to_string();
        assert_eq!(said, "A Sign up step runs on one profile at a time.");
        let said = core.run_start(RunRequest { flow_id: sub["id"].as_str().map(String::from), profile_ids: vec![a.id.clone(), b.id.clone()], ..Default::default() })
            .await.unwrap_err().to_string();
        assert_eq!(said, "A Sign up step runs on one profile at a time.");

        let mut s = core.settings().unwrap();
        s.signup.block_list = vec!["blocked.com".into()];
        core.with_db(|c| crate::profiles::save_settings(c, &s)).unwrap();
        assert!(core.signup_start(&a.id, "shop.blocked.com", Value::Null, "manual").await.unwrap_err().to_string().contains("block list"));
        assert!(core.signup_start(&a.id, "ftp://x.com", Value::Null, "manual").await.is_err());
        assert!(core.signup_start(&a.id, "nodots", Value::Null, "manual").await.is_err());
        assert!(core.signup_start(&a.id, "x.com", json!("fast"), "manual").await.is_err());
        assert!(core.signup_start("no-such-profile", "x.com", Value::Null, "manual").await.unwrap_err().downcast_ref::<crate::db::Missing>().is_some());
        let list = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(core.signup_sites_start(&a.id, &list(&["a.com", "shop.blocked.com"]), Value::Null, "manual").await.unwrap_err().to_string().contains("block list"));
        assert!(core.signup_sites_start(&a.id, &list(&["a.com", "https://www.a.com/join"]), Value::Null, "manual").await.unwrap_err().to_string().contains("twice"));
        assert!(core.signup_sites_start(&a.id, &list(&["", " "]), Value::Null, "manual").await.is_err());
        let many: Vec<String> = (0..21).map(|i| format!("site{i}.com")).collect();
        assert!(core.signup_sites_start(&a.id, &many, Value::Null, "manual").await.unwrap_err().to_string().contains("at most 20"));
        core.with_db(|c| {
            for p in ["p1", "p2", "p3"] {
                crate::accounts::upsert(c, p, &json!({ "site": "busy.com", "status": "created" }))?;
            }
            Ok(())
        }).unwrap();
        assert!(core.signup_start(&a.id, "https://busy.com/join", Value::Null, "manual").await.unwrap_err().to_string().contains("3 accounts on busy.com"));
        // One of the three is this profile's own, left half made: finishing it makes no new account. (No Python, so it goes no further.)
        s.python_path = t.path().join("no-python").display().to_string();
        core.with_db(|c| crate::profiles::save_settings(c, &s)).unwrap();
        let finish = |status: &'static str| {
            core.with_db(|c| crate::accounts::upsert(c, &a.id, &json!({ "site": "busy.com", "status": status }))).unwrap();
            core.signup_start(&a.id, "busy.com", Value::Null, "manual")
        };
        let said = finish("needs_you").await.unwrap_err().to_string();
        assert!(!said.contains("3 accounts"), "{said}");
        assert!(finish("failed").await.unwrap_err().to_string().contains("3 accounts on busy.com"), "one that failed starts again as a new one");
        assert!(core.account_check_start("gone", "manual").await.unwrap_err().downcast_ref::<crate::db::Missing>().is_some());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_answer_goes_only_to_a_sign_up_that_is_waiting_for_one() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        assert!(core.run_answer("r", "p", "maybe").await.unwrap_err().to_string().contains("do, self or stop"));
        assert!(core.run_answer("r", "p", "do").await.unwrap_err().downcast_ref::<crate::db::Missing>().is_some());
        let mut run = Run { id: "r".into(), flow_id: String::new(), flow_name: "Sign up on x.com".into(), trigger: "manual".into(), started_at: Utc::now(),
                            ended_at: None, concurrency: 1, status: "running".into(), items: vec![RunItem::new("p", "P")], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None };
        run.items[0].apply(&json!({ "t": "paused", "reason": "challenge" }));
        core.active.lock().unwrap().insert("r".into(), run);
        assert!(core.run_answer("r", "p", "do").await.unwrap_err().to_string().contains("isn't waiting"));
        core.active.lock().unwrap().get_mut("r").unwrap().items[0].apply(&json!({ "t": "paused", "reason": "rescue",
            "message": json!({ "screen": "survey", "why": "Nothing on this screen moves it on.", "suggestion": "Press Skip", "action": {} }).to_string() }));
        let item = core.run("r").unwrap().items[0].clone();
        assert_eq!(item.note.as_deref(), Some("The sign-up needs you: Nothing on this screen moves it on."));
        assert_eq!(item.rescue.as_ref().unwrap()["suggestion"], "Press Skip");
        assert_eq!(core.run("r").unwrap().summary()["items"][0]["rescue"]["screen"], "survey");
        // Waiting, so it is sent on: here no runner is there to take it.
        assert!(core.run_answer("r", "p", "self").await.unwrap_err().to_string().contains("not running"));
        core.active.lock().unwrap().get_mut("r").unwrap().items[0].apply(&json!({ "t": "resumed" }));
        assert!(core.run("r").unwrap().items[0].rescue.is_none());
    }

    #[test]
    fn a_close_the_browser_step_closes_it_whatever_the_run_was_told() {
        assert!(closes_after(false, false, false), "a browser the run opened is closed when the flow is done");
        assert!(!closes_after(false, false, true), "unless the run or the flow keeps it open");
        assert!(!closes_after(false, true, false), "and one that was open before stays open");
        assert!(closes_after(true, true, false) && closes_after(true, false, true) && closes_after(true, true, true), "the step closes it in every case");
    }

    #[tokio::test]
    async fn claim_when_free_waits_for_busy_profile_and_times_out() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        let p = core.create(ProfileFields { name: "Shop 2".into(), ..Default::default() }).unwrap();
        let run = Run {
            id: "r_busy".into(), flow_id: "f1".into(), flow_name: "Wait test".into(), trigger: "manual".into(),
            started_at: Utc::now(), ended_at: None, concurrency: 1, status: "running".into(),
            items: vec![RunItem::new(&p.id, &p.fields.name)], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
        };
        core.active.lock().unwrap().insert("r_busy".into(), run);

        // Simulate a warm-up ending shortly after the run starts waiting.
        core.warming.lock().unwrap().insert(p.id.clone());
        let c2 = core.clone();
        let pid = p.id.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(60)).await;
            c2.warming.lock().unwrap().remove(&pid);
        });
        let got = core.claim_when_free_within("r_busy", &p.id, Duration::from_secs(2), Duration::from_millis(20), OnBusy::Wait).await;
        assert!(matches!(got, Some(Ok(_))), "wait succeeds once warm-up finishes");

        // OnBusy::Fail returns immediately with a clear error.
        core.warming.lock().unwrap().insert(p.id.clone());
        let failed = core.claim_when_free_within("r_busy", &p.id, Duration::from_secs(2), Duration::from_millis(20), OnBusy::Fail).await;
        let err = failed.unwrap().err().unwrap().to_string();
        assert!(err.contains("Shop 2") && err.contains("a warm-up session"), "{err}");

        // Keep it busy past the timeout: returns a clear error naming the profile and reason.
        let timed = core.claim_when_free_within("r_busy", &p.id, Duration::from_millis(50), Duration::from_millis(15), OnBusy::Wait).await;
        let err = timed.unwrap().err().unwrap().to_string();
        assert!(err.contains("Shop 2") && err.contains("a warm-up session"), "{err}");
        core.warming.lock().unwrap().remove(&p.id);
    }

    #[tokio::test]
    async fn pause_warmup_policy_pauses_before_claim_and_resumes_after_drop() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        let p = core.create(ProfileFields { name: "Shop 2".into(), ..Default::default() }).unwrap();
        let w = crate::warmup::Warmup::from_plan(
            &p.id,
            2,
            false,
            vec![],
            &[],
            &json!({
                "timezone": "UTC", "locale": "en-US", "lang": "en", "country": "US", "ip": "1.2.3.4",
                "persona": {},
                "sessions": [{ "at": (Utc::now() + chrono::Duration::hours(2)).to_rfc3339(), "minutes": 5.0, "day": 1 }]
            }),
        ).unwrap();
        core.with_db(|c| crate::warmup::save(c, &w)).unwrap();

        let run = Run {
            id: "r_pw".into(), flow_id: "f1".into(), flow_name: "Pause test".into(), trigger: "manual".into(),
            started_at: Utc::now(), ended_at: None, concurrency: 1, status: "running".into(),
            items: vec![RunItem::new(&p.id, &p.fields.name)], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
        };
        core.active.lock().unwrap().insert("r_pw".into(), run);

        // Mark warming so `busy_with` sees a warm-up session, then clear shortly after pause is requested.
        core.warming.lock().unwrap().insert(p.id.clone());
        let c2 = core.clone();
        let pid = p.id.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            c2.warming.lock().unwrap().remove(&pid);
        });
        let (claim, guard) = core.claim_when_free_within("r_pw", &p.id, Duration::from_secs(2), Duration::from_millis(20), OnBusy::PauseWarmup).await.unwrap().unwrap();
        assert!(guard.is_some(), "paused warm-up guard returned");
        let mid = core.with_db(|c| crate::warmup::get(c, &p.id)).unwrap().unwrap();
        assert_eq!(mid.state, crate::warmup::State::Paused);
        drop(claim);
        drop(guard);
        let after = core.with_db(|c| crate::warmup::get(c, &p.id)).unwrap().unwrap();
        assert_eq!(after.state, crate::warmup::State::Active, "warm-up resumed automatically after run ended");
    }

    #[test]
    fn reaches_ai_jobs_skips_chat_and_disabled_steps() {
        let flow = json!({
            "id": "f1",
            "settings": { "ai": "openai-1" },
            "steps": [
                { "id": "s1", "type": "ai", "p": { "ai": "chat" } },
                { "id": "s2", "type": "ai", "disabled": true, "p": { "ai": "claude" } },
                { "id": "s3", "type": "ai", "p": {} },
                { "id": "s4", "type": "login", "p": { "url": "https://example.com" } }
            ]
        });
        let jobs = reaches_ai_jobs(&flow, &json!({}));
        assert_eq!(jobs, vec![("ask".into(), "openai-1".into()), ("signup".into(), "openai-1".into())]);
    }

    #[tokio::test]
    async fn retry_failed_keeps_inputs_and_selects_only_failed_profiles() {
        let t = tempfile::tempdir().unwrap();
        let core = core(t.path());
        let p1 = core.create(ProfileFields { name: "One".into(), ..Default::default() }).unwrap();
        let p2 = core.create(ProfileFields { name: "Two".into(), ..Default::default() }).unwrap();
        let mut ok_item = RunItem::new(&p1.id, "One");
        ok_item.status = ItemStatus::Ok;
        let mut bad_item = RunItem::new(&p2.id, "Two");
        bad_item.status = ItemStatus::Failed;
        let flow = core.save_flow(json!({ "name": "Replay", "vars": [{ "name": "q" }], "steps": [] })).unwrap();
        let fid = flow["id"].as_str().unwrap().to_string();
        let old = Run {
            id: "r_old".into(), flow_id: fid, flow_name: "Replay".into(), trigger: "manual".into(),
            started_at: Utc::now(), ended_at: Some(Utc::now()), concurrency: 2, status: "done".into(),
            items: vec![ok_item, bad_item], flow: flow.clone(), schedule_id: None, groups: None, plan_run_id: None,
            inputs: Some(automation::RunInputs {
                vars: json!({ "q": "shoes" }).as_object().unwrap().clone(),
                rows: HashMap::from([
                    (p1.id.clone(), json!({ "city": "LA" }).as_object().unwrap().clone()),
                    (p2.id.clone(), json!({ "city": "NYC" }).as_object().unwrap().clone()),
                ]),
                from_step: None, mode: None, keep_open: true, on_busy: Some(OnBusy::PauseWarmup), proxy_recovery: Some(true),
            }),
        };
        core.with_db(|c| automation::save_run(c, &old)).unwrap();
        let new_id = core.run_retry_failed("r_old", Some("api")).await.unwrap();
        let started = core.run(&new_id).unwrap();
        assert_eq!(started.items.len(), 1);
        assert_eq!(started.items[0].profile_id, p2.id);
        let ins = started.inputs.unwrap();
        assert_eq!(ins.vars["q"], "shoes");
        assert_eq!(ins.rows.len(), 1);
        assert_eq!(ins.rows[&p2.id]["city"], "NYC");
        assert!(ins.keep_open);
        assert_eq!(ins.on_busy, Some(OnBusy::PauseWarmup));
        assert_eq!(ins.proxy_recovery, Some(true));
        core.run_stop(&new_id).await.ok();
        core.runs_ended().await;
    }
}
