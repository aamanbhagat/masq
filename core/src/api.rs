//! Local Automation API (127.0.0.1 only, bearer token). Make, change and delete profiles; start one, get its CDP
//! endpoint, then drive it with Playwright `connect_over_cdp` or Puppeteer `connect`.
use crate::automation;
use crate::core::Core;
use crate::runs::RunRequest;
use axum::body::Bytes;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Clone)]
struct Ctx {
    core: Arc<Core>,
    token: Arc<String>,
}

struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

/// 404 for a profile, flow or run that isn't there; 409 for everything else Masq wouldn't do as things stand.
fn bad(e: anyhow::Error) -> ApiError {
    let code = if e.downcast_ref::<crate::db::Missing>().is_some() { StatusCode::NOT_FOUND } else { StatusCode::CONFLICT };
    ApiError(code, format!("{e:#}"))
}

/// Constant-time comparison so the token can't be probed byte by byte.
fn token_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn auth(State(ctx): State<Ctx>, req: Request, next: Next) -> Response {
    let ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|t| token_eq(t.as_bytes(), ctx.token.as_bytes()));
    if ok {
        next.run(req).await
    } else {
        ApiError(StatusCode::UNAUTHORIZED, "missing or invalid bearer token".into()).into_response()
    }
}

fn summary(core: &Core, p: &crate::profiles::Profile) -> Value {
    let st = core.sup.status(&p.id);
    json!({
        "id": p.id, "name": p.fields.name, "group_id": p.fields.group_id,
        "tags": p.fields.tags, "status": st.status, "cdp_ws": st.cdp_ws, "cdp_http": st.cdp_http,
    })
}

/// A profile with every setting, as it is made and changed here.
fn full(core: &Core, p: &crate::profiles::Profile) -> Value {
    let mut v = summary(core, p);
    v["fields"] = json!(p.fields);
    v["created_at"] = json!(p.created_at);
    v["updated_at"] = json!(p.updated_at);
    v["last_launched_at"] = json!(p.last_launched_at);
    v["last_run_at"] = json!(p.last_run_at);
    v["last_run_name"] = json!(p.last_run_name);
    v
}

/// `changes` laid over `base`: only the settings named in it change. A name that isn't a setting is refused rather
/// than ignored, so a misspelt one is found at once.
fn with_changes(base: &crate::profiles::ProfileFields, changes: Value) -> Result<crate::profiles::ProfileFields, ApiError> {
    let Value::Object(changes) = changes else {
        return Err(ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object of profile settings".into()));
    };
    let mut merged = json!(base);
    for (k, v) in changes {
        if k == "id" || merged.get(&k).is_none() {
            return Err(ApiError(StatusCode::BAD_REQUEST, format!("{k:?} isn't a profile setting")));
        }
        merged[&k] = v;
    }
    serde_json::from_value(merged).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("bad profile setting: {e}")))
}

/// The body as JSON whatever its Content-Type says (`curl -d` sends a form's), and an empty one as `{}`.
fn body(b: &[u8]) -> Result<Value, ApiError> {
    if b.iter().all(u8::is_ascii_whitespace) {
        return Ok(json!({}));
    }
    serde_json::from_slice(b).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("the body isn't JSON: {e}")))
}

/// Body: the settings to give it, e.g. `{"name": "Shop 4", "proxy": "socks5://u:p@h:1080"}`. Anything left out is
/// what a new profile gets in the app, with a fresh fingerprint seed.
async fn create(State(ctx): State<Ctx>, b: Bytes) -> Result<(StatusCode, Json<Value>), ApiError> {
    let fields = with_changes(&crate::profiles::ProfileFields::default(), body(&b)?)?;
    let p = ctx.core.create(fields).map_err(bad)?;
    (ctx.core.notify)("profiles-changed", json!(p.id));
    Ok((StatusCode::CREATED, Json(full(&ctx.core, &p))))
}

/// Body: only the settings to change. An open browser uses them from its next launch.
async fn change(State(ctx): State<Ctx>, Path(id): Path<String>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let changes = body(&b)?;
    let current = ctx.core.get(&id).map_err(bad)?;
    let p = ctx.core.update(&id, with_changes(&current.fields, changes)?).map_err(bad)?;
    (ctx.core.notify)("profiles-changed", json!(id));
    Ok(Json(full(&ctx.core, &p)))
}

/// Closes its browser if it is open; its data goes to the Trash (Recycle Bin), as when it is deleted in the app.
async fn remove(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    ctx.core.get(&id).map_err(bad)?;
    ctx.core.delete(std::slice::from_ref(&id)).await.map_err(bad)?;
    (ctx.core.notify)("profiles-changed", json!(id));
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn list(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let ps = ctx.core.list().map_err(bad)?;
    Ok(Json(Value::Array(ps.iter().map(|p| summary(&ctx.core, p)).collect())))
}

async fn one(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let p = ctx.core.get(&id).map_err(bad)?;
    Ok(Json(full(&ctx.core, &p)))
}

async fn start(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let firefox = ctx.core.get(&id).map_err(bad)?.fields.engine == crate::profiles::ENGINE_FIREFOX;
    let info = ctx.core.start(&id).await.map_err(bad)?;
    if firefox {
        // Firefox has no CDP at all: it is open, which is what was asked.
        let mut v = json!(info);
        v["note"] = json!("AliasMode Firefox profiles have no CDP endpoint; run Masq flows in them instead.");
        return Ok(Json(v));
    }
    if info.cdp_ws.is_none() {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "the browser is open without a CDP endpoint (it was opened before the API was turned on, or the endpoint didn't come up); stop it and start it again".into(),
        ));
    }
    Ok(Json(json!(info)))
}

async fn stop(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    ctx.core.get(&id).map_err(bad)?;
    ctx.core.sup.stop(&id).await.map_err(bad)?;
    Ok(Json(json!({ "id": id, "status": "stopped" })))
}

/// Runs Check Profile in a hidden throwaway copy and returns its report.
async fn check_profile(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let report = ctx.core.profile_check(&id).await.map_err(bad)?;
    Ok(Json(report))
}

/// Saved proxy pool entries, with each entry's last check and the profiles using it.
async fn list_proxies(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let pool = ctx.core.proxy_pool().map_err(bad)?;
    Ok(Json(json!(pool)))
}

/// Saved flows, without secret values.
async fn flows(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let all = ctx.core.flows().map_err(bad)?;
    Ok(Json(Value::Array(all.iter().map(|f| {
        let f = automation::public_flow(f);
        json!({ "id": f["id"], "name": f["name"], "inputs": f["inputs"], "outputs": f["outputs"], "vars": f["vars"], "updated_at": f["updated_at"] })
    }).collect())))
}

#[derive(Deserialize)]
struct RunsQuery {
    flow_id: Option<String>,
}

/// One saved flow, without secret values.
async fn one_flow(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let f = ctx.core.with_db(|c| automation::get_flow(c, &id)).map_err(bad)?;
    Ok(Json(automation::public_flow(&f)))
}

/// Creates a new flow and tells the app's UI.
async fn create_flow(State(ctx): State<Ctx>, b: Bytes) -> Result<(StatusCode, Json<Value>), ApiError> {
    let mut flow = body(&b)?;
    let obj = flow.as_object_mut().ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object representing a flow".into()))?;
    obj.remove("id"); // always assign a fresh id on create
    let saved = ctx.core.save_flow(flow).map_err(bad)?;
    Ok((StatusCode::CREATED, Json(automation::public_flow(&saved))))
}

/// Replaces an existing flow by id and tells the app's UI.
async fn update_flow(State(ctx): State<Ctx>, Path(id): Path<String>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let _existing = ctx.core.with_db(|c| automation::get_flow(c, &id)).map_err(bad)?;
    let mut flow = body(&b)?;
    let obj = flow.as_object_mut().ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object representing a flow".into()))?;
    obj.insert("id".into(), json!(id));
    let saved = ctx.core.save_flow(flow).map_err(bad)?;
    Ok(Json(automation::public_flow(&saved)))
}

/// Deletes a flow (moves it to Trash; refuses if it is currently running).
async fn remove_flow(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    ctx.core.with_db(|c| automation::get_flow(c, &id)).map_err(bad)?;
    ctx.core.delete_flow(&id).map_err(bad)?;
    Ok(Json(json!({ "id": id, "deleted": true, "trashed": true })))
}

async fn flow_versions(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let list = ctx.core.flow_versions(&id).map_err(bad)?;
    Ok(Json(json!(list)))
}

async fn restore_flow_version(State(ctx): State<Ctx>, Path((id, version_id)): Path<(String, String)>) -> Result<Json<Value>, ApiError> {
    let saved = ctx.core.restore_flow_version(Some(&id), &version_id).map_err(bad)?;
    Ok(Json(automation::public_flow(&saved)))
}

async fn flow_trash(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let list = ctx.core.flow_trash().map_err(bad)?;
    Ok(Json(json!(list)))
}

async fn restore_deleted_flow(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let restored = ctx.core.restore_deleted_flow(&id).map_err(bad)?;
    Ok(Json(automation::public_flow(&restored)))
}

async fn purge_deleted_flow(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    ctx.core.purge_deleted_flow(&id).map_err(bad)?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn retry_failed_run(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let run_id = ctx.core.run_retry_failed(&id, Some("api")).await.map_err(bad)?;
    Ok(Json(json!({ "run_id": run_id })))
}

async fn preflight_run(State(ctx): State<Ctx>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let req: RunRequest = serde_json::from_value(body(&b)?).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("the body isn't a run: {e}")))?;
    if req.flow_id.is_none() && req.flow.is_none() {
        return Err(ApiError(StatusCode::BAD_REQUEST, "provide either flow_id or an inline flow object".into()));
    }
    let report = ctx.core.run_preflight(req).await.map_err(bad)?;
    Ok(Json(json!(report)))
}

async fn preflight_flow(State(ctx): State<Ctx>, Path(id): Path<String>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let mut req: RunRequest = serde_json::from_value(body(&b)?).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("the body isn't a run: {e}")))?;
    req.flow_id = Some(id);
    req.flow = None;
    let report = ctx.core.run_preflight(req).await.map_err(bad)?;
    Ok(Json(json!(report)))
}

async fn all_flows_health(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let list = ctx.core.flows_health().map_err(bad)?;
    Ok(Json(json!(list)))
}

async fn one_flow_health(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let health = ctx.core.flow_health(&id).map_err(bad)?;
    Ok(Json(json!(health)))
}

async fn profile_traffic(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let map = ctx.core.profile_traffic_map().map_err(bad)?;
    Ok(Json(map))
}

/// Checks a flow JSON for problems before saving or running it.
async fn check_flow(State(ctx): State<Ctx>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let flow = body(&b)?;
    if !flow.is_object() {
        return Err(ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object representing a flow".into()));
    }
    let result = ctx.core.flow_check(flow, vec![], &[]).await.map_err(bad)?;
    Ok(Json(result))
}

/// Recent runs, newest first, without full logs. Optionally filtered by `?flow_id=<id>`.
async fn list_runs(State(ctx): State<Ctx>, Query(q): Query<RunsQuery>) -> Result<Json<Value>, ApiError> {
    let runs = ctx.core.runs(q.flow_id.as_deref()).map_err(bad)?;
    Ok(Json(Value::Array(runs)))
}

/// Starts a run for either a saved `flow_id` or an inline draft `flow` object.
async fn start_run(State(ctx): State<Ctx>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let mut req: RunRequest = serde_json::from_value(body(&b)?).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("the body isn't a run: {e}")))?;
    if req.flow_id.is_none() && req.flow.is_none() {
        return Err(ApiError(StatusCode::BAD_REQUEST, "provide either flow_id or an inline flow object".into()));
    }
    req.trigger = Some("api".into());
    let run_id = ctx.core.run_start(req).await.map_err(bad)?;
    Ok(Json(json!({ "run_id": run_id })))
}

/// Body: `{"profile_ids": [...], "vars": {...}, "rows": {"<profile id>": {...}}, "concurrency": 3}`.
/// Answers at once with the run's id; ask `/v1/runs/{id}` how it is going.
async fn run_flow(State(ctx): State<Ctx>, Path(id): Path<String>, b: Bytes) -> Result<Json<Value>, ApiError> {
    // Read as every other body here is: JSON, whatever the request's Content-Type says (curl's own says a form).
    let mut req: RunRequest = serde_json::from_value(body(&b)?).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("the body isn't a run: {e}")))?;
    req.flow_id = Some(id);
    req.flow = None; // the API runs saved flows only
    req.trigger = Some("api".into());
    let run_id = ctx.core.run_start(req).await.map_err(bad)?;
    Ok(Json(json!({ "run_id": run_id })))
}

async fn run(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    Ok(Json(ctx.core.run(&id).map_err(bad)?.public()))
}

async fn stop_run(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    ctx.core.run_stop(&id).await.map_err(bad)?;
    Ok(Json(json!({ "run_id": id, "status": "stopping" })))
}

async fn pending_questions(State(ctx): State<Ctx>) -> Json<Value> {
    Json(Value::Array(ctx.core.pending_questions()))
}

async fn answer_question(
    State(ctx): State<Ctx>,
    Path((run_id, profile_id)): Path<(String, String)>,
    b: Bytes,
) -> Result<Json<Value>, ApiError> {
    let payload = body(&b)?;
    let answer = payload.get("answer").cloned().ok_or_else(|| {
        ApiError(StatusCode::BAD_REQUEST, "body must include an \"answer\" field".into())
    })?;
    ctx.core.run_question_answer(&run_id, &profile_id, answer).await.map_err(bad)?;
    Ok(Json(json!({ "run_id": run_id, "profile_id": profile_id, "answered": true })))
}

const SCHEDULE_FIELDS: &[&str] = &[
    "flow_id", "plan_id", "profile_ids", "phone_ids",
    "rule", "enabled", "concurrency", "spread_minutes", "missed",
];

fn find_schedule(core: &Core, id: &str) -> Result<automation::Schedule, ApiError> {
    core.schedules()
        .map_err(bad)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| bad(crate::db::Missing("That schedule no longer exists").into()))
}

fn with_schedule_changes(base: &automation::Schedule, changes: Value) -> Result<automation::Schedule, ApiError> {
    let Value::Object(changes) = changes else {
        return Err(ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object of schedule settings".into()));
    };
    let mut merged = serde_json::to_value(base)
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("couldn't read schedule: {e}")))?;
    for (k, v) in changes {
        if !SCHEDULE_FIELDS.contains(&k.as_str()) {
            return Err(ApiError(StatusCode::BAD_REQUEST, format!("{k:?} isn't an editable schedule setting")));
        }
        merged[&k] = v;
    }
    serde_json::from_value(merged).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("bad schedule setting: {e}")))
}

async fn list_schedules(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let all = ctx.core.schedules().map_err(bad)?;
    Ok(Json(json!(all)))
}

async fn one_schedule(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let s = find_schedule(&ctx.core, &id)?;
    Ok(Json(json!(s)))
}

async fn create_schedule(State(ctx): State<Ctx>, b: Bytes) -> Result<(StatusCode, Json<Value>), ApiError> {
    let mut raw = body(&b)?;
    let obj = raw.as_object_mut().ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object representing a schedule".into()))?;
    obj.remove("id"); // always assign a fresh id on create
    let sched: automation::Schedule = serde_json::from_value(raw)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("bad schedule: {e}")))?;
    let saved = ctx.core.save_schedule(sched).map_err(bad)?;
    Ok((StatusCode::CREATED, Json(json!(saved))))
}

async fn update_schedule(State(ctx): State<Ctx>, Path(id): Path<String>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let _existing = find_schedule(&ctx.core, &id)?;
    let mut raw = body(&b)?;
    let obj = raw.as_object_mut().ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "the body must be a JSON object representing a schedule".into()))?;
    obj.insert("id".into(), json!(id));
    let sched: automation::Schedule = serde_json::from_value(raw)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("bad schedule: {e}")))?;
    let saved = ctx.core.save_schedule(sched).map_err(bad)?;
    Ok(Json(json!(saved)))
}

async fn patch_schedule(State(ctx): State<Ctx>, Path(id): Path<String>, b: Bytes) -> Result<Json<Value>, ApiError> {
    let existing = find_schedule(&ctx.core, &id)?;
    let next = with_schedule_changes(&existing, body(&b)?)?;
    let saved = ctx.core.save_schedule(next).map_err(bad)?;
    Ok(Json(json!(saved)))
}

async fn remove_schedule(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let _existing = find_schedule(&ctx.core, &id)?;
    ctx.core.delete_schedule(&id).map_err(bad)?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn list_warmups(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let all = ctx.core.warmups().map_err(bad)?;
    Ok(Json(json!(all)))
}

async fn one_warmup(State(ctx): State<Ctx>, Path(profile_id): Path<String>) -> Result<Json<Value>, ApiError> {
    let w = ctx
        .core
        .with_db(|c| crate::warmup::get(c, &profile_id))
        .map_err(bad)?
        .ok_or_else(|| bad(crate::db::Missing("This profile has no warm-up").into()))?;
    Ok(Json(json!(w)))
}

/// Explicit allowlist of RPC methods reachable over HTTP `/v1/rpc`. Using an allowlist (instead of a denylist)
/// ensures new RPC methods stay inaccessible over HTTP/remote MCP until explicitly reviewed and added here.
/// Secrets, raw settings, tunnel controls, saved logins/passkeys, backups, Telegram, AI provider calls, and
/// arbitrary local file cookie import/export are intentionally excluded.
pub const RPC_ALLOWLIST: &[&str] = &[
    // Profiles, groups & templates
    "list_profiles", "create_profile", "update_profile", "clone_profile", "bulk_create",
    "delete_profiles", "default_profile", "new_seed", "reseed_profiles", "set_proxies",
    "list_groups", "save_group", "delete_group", "set_group",
    "list_templates", "save_template", "delete_template", "create_from_template",
    "statuses", "start_profiles", "stop_profiles", "stop_all", "clear_data",
    "list_profile_traffic", "reset_profile_traffic", "get_preview",
    // Proxies & proxy watch
    "list_proxy_pool", "add_pool_proxies", "delete_pool_proxies", "check_pool_proxies",
    "test_proxy", "change_proxy_ip", "set_proxy_change_url", "set_proxy_phone",
    "replace_dead_proxies", "get_proxy_watch", "set_proxy_watch", "run_failures", "adopt_proxies",
    "check_profile", "google_status", "google_check",
    // Flows, inputs, versions, trash, runs & health
    "list_flows", "save_flow", "delete_flow", "check_flow", "flow_inputs", "save_flow_inputs",
    "list_flow_versions", "get_flow_version", "restore_flow_version",
    "list_flow_trash", "restore_deleted_flow", "purge_deleted_flow", "empty_flow_trash",
    "run_flow", "control_run", "stop_run", "list_runs", "get_run", "retry_failed_run",
    "preflight_run", "flow_health", "flows_health", "run_answer",
    // Schedules & run plans
    "list_schedules", "save_schedule", "delete_schedule",
    "list_plans", "save_plan", "delete_plan", "start_plan", "stop_plan", "list_plan_runs",
    // Search Traffic SQLite ledger & queue
    "list_search_events", "clear_search_events", "list_search_proxy_health",
    "search_queue_seed", "search_queue_claim", "search_queue_complete", "search_queue_status", "search_queue_reset",
    // Warm-up & personas
    "list_warmups", "warmup_start", "warmup_pause", "warmup_resume", "warmup_stop",
    "warmup_set_upkeep", "warmup_set_follow_ip", "warmup_set_socials", "warmup_set_pack",
    "warmup_delete", "warmup_run_now", "list_personas",
    // Synchronizer & windows
    "sync_state", "sync_start", "sync_stop", "sync_set_follower", "sync_align", "arrange_windows",
    // Accounts metadata (no passwords/export), system status, cleanup, phones & cloud browsers
    "list_accounts", "runtime_info", "captcha_balance", "list_engines", "list_extensions", "check_extensions",
    "cleanup_scan", "cleanup_delete",
    "list_android_phones", "list_phones", "start_phone", "stop_phone", "phone_details", "phone_countries", "phone_warmups",
    "cloud_list", "cloud_get", "cloud_stop", "cloud_label",
];

async fn rpc_bridge(State(ctx): State<Ctx>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let method = body["method"].as_str().unwrap_or("").trim().to_string();
    if method.is_empty() {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Provide { \"method\": \"...\", \"params\": { ... } }.".into()));
    }
    if !crate::rpc::METHODS.contains(&method.as_str()) {
        return Err(ApiError(StatusCode::NOT_FOUND, format!("Unknown RPC method {method:?}.")));
    }
    if !RPC_ALLOWLIST.contains(&method.as_str()) {
        return Err(ApiError(StatusCode::FORBIDDEN, format!("RPC method {method:?} is blocked over the HTTP Automation API for security.")));
    }
    let params = body.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = crate::rpc::dispatch(&ctx.core, &method, params).await.map_err(bad)?;
    Ok(Json(json!({ "ok": true, "method": method, "result": result })))
}

pub fn router(core: Arc<Core>, token: String) -> Router {
    let ctx = Ctx { core, token: Arc::new(token) };
    Router::new()
        .route("/v1/profiles", get(list).post(create))
        .route("/v1/profiles/{id}", get(one).patch(change).delete(remove))
        .route("/v1/profiles/{id}/start", post(start))
        .route("/v1/profiles/{id}/stop", post(stop))
        .route("/v1/profiles/{id}/check", post(check_profile))
        .route("/v1/proxies", get(list_proxies))
        .route("/v1/traffic", get(profile_traffic))
        .route("/v1/flows", get(flows).post(create_flow))
        .route("/v1/flows/check", post(check_flow))
        .route("/v1/flows/health", get(all_flows_health))
        .route("/v1/flows/trash", get(flow_trash))
        .route("/v1/flows/trash/{id}", axum::routing::delete(purge_deleted_flow))
        .route("/v1/flows/trash/{id}/restore", post(restore_deleted_flow))
        .route("/v1/flows/{id}", get(one_flow).put(update_flow).delete(remove_flow))
        .route("/v1/flows/{id}/health", get(one_flow_health))
        .route("/v1/flows/{id}/preflight", post(preflight_flow))
        .route("/v1/flows/{id}/versions", get(flow_versions))
        .route("/v1/flows/{id}/versions/{version_id}/restore", post(restore_flow_version))
        .route("/v1/flows/{id}/run", post(run_flow))
        .route("/v1/runs", get(list_runs).post(start_run))
        .route("/v1/runs/preflight", post(preflight_run))
        .route("/v1/runs/{id}", get(run))
        .route("/v1/runs/{id}/stop", post(stop_run))
        .route("/v1/runs/{id}/retry-failed", post(retry_failed_run))
        .route("/v1/runs/{run_id}/profiles/{profile_id}/answer", post(answer_question))
        .route("/v1/questions", get(pending_questions))
        .route("/v1/schedules", get(list_schedules).post(create_schedule))
        .route("/v1/schedules/{id}", get(one_schedule).put(update_schedule).patch(patch_schedule).delete(remove_schedule))
        .route("/v1/warmups", get(list_warmups))
        .route("/v1/warmups/{profile_id}", get(one_warmup))
        .route("/v1/rpc", post(rpc_bridge))
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "no such endpoint".into()) })
        .method_not_allowed_fallback(|| async { ApiError(StatusCode::METHOD_NOT_ALLOWED, "this endpoint doesn't take that method".into()) })
        .layer(middleware::from_fn_with_state(ctx.clone(), auth))
        .with_state(ctx)
}

pub async fn serve(core: Arc<Core>, listener: std::net::TcpListener, token: String) {
    let listener = match tokio::net::TcpListener::from_std(listener) {
        Ok(l) => l,
        Err(e) => return eprintln!("automation API: {e}"),
    };
    if let Err(e) = axum::serve(listener, router(core, token)).await {
        eprintln!("automation API stopped: {e}");
    }
}

#[cfg(test)]
mod tests {
    use crate::core::Core;
    use crate::paths::Paths;
    use crate::runner::StatusInfo;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};
    use tower::ServiceExt;

    async fn call(app: &axum::Router, method: &str, uri: &str, token: &str, body: Option<Value>) -> (StatusCode, Value) {
        let req = Request::builder().method(method).uri(uri).header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string()))).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn profiles_are_made_changed_and_deleted_and_the_app_is_told() {
        let tmp = tempfile::tempdir().unwrap();
        let told: Arc<Mutex<Vec<String>>> = Default::default();
        let t = told.clone();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(move |name: &str, _: Value| t.lock().unwrap().push(name.into()))).unwrap();
        let token = "t0k3n-for-the-test-only";
        let app = super::router(core.clone(), token.into());

        // Made with only what is given; everything else as a new profile in the app, with a seed of its own.
        let (st, made) = call(&app, "POST", "/v1/profiles", token, Some(json!({ "name": "Shop 4", "proxy": "socks5://u:p@h:1080", "screen_w": 1440, "screen_h": 900 }))).await;
        assert_eq!(st, StatusCode::CREATED, "{made}");
        let id = made["id"].as_str().unwrap().to_string();
        assert_eq!((made["name"].as_str(), made["fields"]["proxy"].as_str(), made["fields"]["screen_w"].as_i64()), (Some("Shop 4"), Some("socks5://u:p@h:1080"), Some(1440)));
        assert_eq!(made["fields"]["engine"], "cloak");
        assert_eq!(made["status"], "stopped");
        // Changed: only what is named.
        let (st, changed) = call(&app, "PATCH", &format!("/v1/profiles/{id}"), token, Some(json!({ "proxy": "", "notes": "from a script" }))).await;
        assert_eq!(st, StatusCode::OK, "{changed}");
        assert_eq!((changed["fields"]["proxy"].as_str(), changed["fields"]["notes"].as_str(), changed["fields"]["screen_w"].as_i64()), (Some(""), Some("from a script"), Some(1440)));
        let (_, one) = call(&app, "GET", &format!("/v1/profiles/{id}"), token, None).await;
        assert_eq!(one["fields"]["notes"], "from a script");
        // A misspelt setting, a bad value and a value Masq refuses are each answered, and nothing changes.
        let (st, said) = call(&app, "PATCH", &format!("/v1/profiles/{id}"), token, Some(json!({ "proxi": "x" }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(said["error"].as_str().unwrap().contains("proxi"), "{said}");
        assert_eq!(call(&app, "PATCH", &format!("/v1/profiles/{id}"), token, Some(json!({ "screen_w": "wide" }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(call(&app, "POST", "/v1/profiles", token, Some(json!(["not", "an", "object"]))).await.0, StatusCode::BAD_REQUEST);
        // As `curl -d` sends it: a form's Content-Type, JSON inside.
        let req = Request::builder().method("PATCH").uri(format!("/v1/profiles/{id}")).header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/x-www-form-urlencoded").body(Body::from(r#"{"tags": [{"tag": "api", "color": "blue"}]}"#)).unwrap();
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), StatusCode::OK);
        assert_eq!(core.get(&id).unwrap().fields.tags[0].tag, "api");
        let (st, said) = call(&app, "PATCH", &format!("/v1/profiles/{id}"), token, Some(json!({ "proxy": "1.2.3.4:80:user:secret" }))).await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert!(!said["error"].as_str().unwrap().contains("secret"), "{said}");
        assert_eq!(core.get(&id).unwrap().fields.notes, "from a script");
        assert_eq!(call(&app, "PATCH", "/v1/profiles/nope", token, Some(json!({ "notes": "x" }))).await.0, StatusCode::NOT_FOUND);
        // A run's body is read the same way: the answer is about the flow that isn't there, not about the header.
        let req = Request::builder().method("POST").uri("/v1/flows/nope/run").header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/x-www-form-urlencoded").body(Body::from(json!({ "profile_ids": [id] }).to_string())).unwrap();
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), StatusCode::NOT_FOUND);
        assert_eq!(call(&app, "POST", "/v1/flows/nope/run", token, Some(json!({ "profile_ids": "x" }))).await.0, StatusCode::BAD_REQUEST);
        // Deleted.
        let (st, _) = call(&app, "DELETE", &format!("/v1/profiles/{id}"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert!(core.list().unwrap().is_empty());
        assert_eq!(call(&app, "DELETE", &format!("/v1/profiles/{id}"), token, None).await.0, StatusCode::NOT_FOUND);
        assert_eq!(told.lock().unwrap().iter().filter(|n| *n == "profiles-changed").count(), 4, "the app's list is told each time");
        // And none of it without the token.
        assert_eq!(call(&app, "POST", "/v1/profiles", "wrong", Some(json!({}))).await.0, StatusCode::UNAUTHORIZED);
        assert!(core.list().unwrap().is_empty());
    }

    #[tokio::test]
    async fn flows_can_be_created_read_updated_deleted_and_runs_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let told: Arc<Mutex<Vec<String>>> = Default::default();
        let t = told.clone();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(move |name: &str, _: Value| t.lock().unwrap().push(name.into()))).unwrap();
        let token = "t0k3n-for-the-test-only";
        let app = super::router(core.clone(), token.into());

        // Create flow
        let (st, made) = call(&app, "POST", "/v1/flows", token, Some(json!({
            "name": "Demo Flow",
            "vars": [{ "name": "secret_key", "type": "secret", "default": "super-secret" }],
            "steps": [{ "id": "s1", "type": "goto", "p": { "url": "https://example.com" } }]
        }))).await;
        assert_eq!(st, StatusCode::CREATED, "{made}");
        let id = made["id"].as_str().unwrap().to_string();
        assert_eq!(made["name"], "Demo Flow");
        assert!(made["vars"][0].get("default").is_none(), "secret default must be stripped");

        // Read flow
        let (st, one) = call(&app, "GET", &format!("/v1/flows/{id}"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(one["steps"][0]["type"], "goto");

        // Update flow
        let (st, upd) = call(&app, "PUT", &format!("/v1/flows/{id}"), token, Some(json!({
            "name": "Demo Flow v2",
            "steps": []
        }))).await;
        assert_eq!(st, StatusCode::OK, "{upd}");
        assert_eq!(upd["name"], "Demo Flow v2");

        // List runs (empty)
        let (st, runs) = call(&app, "GET", "/v1/runs", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(runs, json!([]));

        // Delete flow
        let (st, del) = call(&app, "DELETE", &format!("/v1/flows/{id}"), token, None).await;
        assert_eq!(st, StatusCode::OK, "{del}");
        assert_eq!(call(&app, "GET", &format!("/v1/flows/{id}"), token, None).await.0, StatusCode::NOT_FOUND);
        assert_eq!(told.lock().unwrap().iter().filter(|n| *n == "flows-changed").count(), 3);
    }

    #[tokio::test]
    async fn pending_questions_can_be_listed_and_validated() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let token = "t0k3n-for-the-test-only";
        let app = super::router(core.clone(), token.into());

        // Initially empty.
        let (st, qs) = call(&app, "GET", "/v1/questions", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(qs, json!([]));

        // Simulate a paused Ask AI (chat) step in an active run.
        let mut item = crate::automation::RunItem::new("p1", "Profile 1");
        item.apply(&json!({
            "t": "paused",
            "reason": "chat_question",
            "step": "ai_1",
            "message": json!({ "question": "Is it in stock?", "answer": "yesno", "page_url": "https://example.com" }).to_string(),
        }));
        let run = crate::automation::Run {
            id: "r1".into(), flow_id: "f1".into(), flow_name: "Check Stock".into(), trigger: "api".into(),
            started_at: chrono::Utc::now(), ended_at: None, concurrency: 1, status: "running".into(),
            items: vec![item], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
        };
        core.active.lock().unwrap().insert("r1".into(), run);

        let (st, qs) = call(&app, "GET", "/v1/questions", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(qs.as_array().unwrap().len(), 1);
        assert_eq!(qs[0]["run_id"], "r1");
        assert_eq!(qs[0]["profile_id"], "p1");
        assert_eq!(qs[0]["question"]["question"], "Is it in stock?");

        // Missing answer field -> 400.
        assert_eq!(call(&app, "POST", "/v1/runs/r1/profiles/p1/answer", token, Some(json!({}))).await.0, StatusCode::BAD_REQUEST);
        // Valid request reaches runner dispatch (not running in unit test -> 409).
        let (st, err) = call(&app, "POST", "/v1/runs/r1/profiles/p1/answer", token, Some(json!({ "answer": true }))).await;
        assert_eq!(st, StatusCode::CONFLICT, "{err}");
    }

    #[tokio::test]
    async fn proxies_check_schedules_and_warmups_endpoints() {
        let tmp = tempfile::tempdir().unwrap();
        let told: Arc<Mutex<Vec<String>>> = Default::default();
        let t = told.clone();
        let core = Core::open(
            Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(move |name: &str, _: Value| t.lock().unwrap().push(name.into())),
        ).unwrap();
        let token = "t0k3n-for-the-test-only";
        let app = super::router(core.clone(), token.into());

        // Auth required on all new routes.
        for (m, uri) in [
            ("GET", "/v1/proxies"),
            ("POST", "/v1/profiles/p1/check"),
            ("GET", "/v1/schedules"),
            ("GET", "/v1/warmups"),
        ] {
            assert_eq!(call(&app, m, uri, "wrong", None).await.0, StatusCode::UNAUTHORIZED, "{m} {uri}");
        }

        // Proxy pool: empty, then populated and linked to a profile.
        let (st, pool) = call(&app, "GET", "/v1/proxies", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(pool, json!([]));
        let profile = core.create(crate::profiles::ProfileFields {
            name: "Shop 1".into(),
            proxy: "http://u:p@1.2.3.4:8080".into(),
            ..Default::default()
        }).unwrap();
        core.proxies_add(&["http://u:p@1.2.3.4:8080".into(), "socks5://5.6.7.8:1080".into()]).unwrap();
        let (st, pool) = call(&app, "GET", "/v1/proxies", token, None).await;
        assert_eq!(st, StatusCode::OK);
        let arr = pool.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        let linked = arr.iter().find(|e| e["address"] == "http://u:p@1.2.3.4:8080").unwrap();
        assert_eq!(linked["used_by"], json!([profile.id]));

        // Check Profile: missing profile -> 404; closing -> 409.
        assert_eq!(call(&app, "POST", "/v1/profiles/nope/check", token, None).await.0, StatusCode::NOT_FOUND);

        // Schedules: create, list, get, patch, put, validation errors, delete.
        let flow = core.save_flow(json!({ "name": "Daily Check", "steps": [] })).unwrap();
        let flow_id = flow["id"].as_str().unwrap().to_string();

        let (st, list) = call(&app, "GET", "/v1/schedules", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list, json!([]));

        let (st, made) = call(&app, "POST", "/v1/schedules", token, Some(json!({
            "flow_id": flow_id,
            "profile_ids": [profile.id],
            "rule": { "kind": "every", "minutes": 45 },
            "spread_minutes": 10,
            "missed": "skip"
        }))).await;
        assert_eq!(st, StatusCode::CREATED, "{made}");
        let sid = made["id"].as_str().unwrap().to_string();
        assert_eq!(made["enabled"], true);
        assert_eq!(made["concurrency"], 3);
        assert!(made["next"].is_string());

        let (st, one) = call(&app, "GET", &format!("/v1/schedules/{sid}"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(one["rule"]["minutes"], 45);
        assert_eq!(call(&app, "GET", "/v1/schedules/nope", token, None).await.0, StatusCode::NOT_FOUND);

        // PATCH updates only named fields; rejects unknown fields.
        let (st, patched) = call(&app, "PATCH", &format!("/v1/schedules/{sid}"), token, Some(json!({
            "enabled": false,
            "concurrency": 2
        }))).await;
        assert_eq!(st, StatusCode::OK, "{patched}");
        assert_eq!(patched["enabled"], false);
        assert!(patched["next"].is_null());
        assert_eq!(patched["concurrency"], 2);
        assert_eq!(patched["rule"]["minutes"], 45);
        let (st, err) = call(&app, "PATCH", &format!("/v1/schedules/{sid}"), token, Some(json!({ "enbled": true }))).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(err["error"].as_str().unwrap().contains("enbled"));

        // PUT replaces full schedule (and accepts read-only fields like next/last_run/note).
        let mut full = patched.clone();
        full["enabled"] = json!(true);
        full["rule"] = json!({ "kind": "daily", "time": "09:30", "days": [0, 2, 4] });
        let (st, replaced) = call(&app, "PUT", &format!("/v1/schedules/{sid}"), token, Some(full)).await;
        assert_eq!(st, StatusCode::OK, "{replaced}");
        assert_eq!(replaced["enabled"], true);
        assert_eq!(replaced["rule"]["kind"], "daily");
        assert!(replaced["next"].is_string());

        // Bad flow_id -> 404; invalid rule -> 409; invalid JSON type -> 400.
        assert_eq!(call(&app, "POST", "/v1/schedules", token, Some(json!({
            "flow_id": "missing",
            "profile_ids": [profile.id],
            "rule": { "kind": "every", "minutes": 30 }
        }))).await.0, StatusCode::NOT_FOUND);
        assert_eq!(call(&app, "POST", "/v1/schedules", token, Some(json!({
            "flow_id": flow_id,
            "profile_ids": [profile.id],
            "rule": { "kind": "every", "minutes": 0 }
        }))).await.0, StatusCode::CONFLICT);
        assert_eq!(call(&app, "POST", "/v1/schedules", token, Some(json!({ "rule": "bad" }))).await.0, StatusCode::BAD_REQUEST);

        // Delete.
        let (st, del) = call(&app, "DELETE", &format!("/v1/schedules/{sid}"), token, None).await;
        assert_eq!(st, StatusCode::OK, "{del}");
        assert_eq!(del["deleted"], true);
        assert_eq!(call(&app, "DELETE", &format!("/v1/schedules/{sid}"), token, None).await.0, StatusCode::NOT_FOUND);
        assert_eq!(told.lock().unwrap().iter().filter(|n| *n == "schedules-changed").count(), 4);

        // Warm-ups: empty, then one record read via list and by profile_id.
        let (st, ws) = call(&app, "GET", "/v1/warmups", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ws, json!([]));
        assert_eq!(call(&app, "GET", &format!("/v1/warmups/{}", profile.id), token, None).await.0, StatusCode::NOT_FOUND);

        let w = crate::warmup::Warmup::from_plan(
            &profile.id, 7, true, vec![], &[],
            &json!({
                "timezone": "UTC", "locale": "en-US", "lang": "en-US", "country": "US",
                "persona": {},
                "sessions": [{ "at": chrono::Utc::now().to_rfc3339(), "minutes": 8.0, "day": 1 }]
            }),
        ).unwrap();
        core.with_db(|c| crate::warmup::save(c, &w)).unwrap();

        let (st, ws) = call(&app, "GET", "/v1/warmups", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ws.as_array().unwrap().len(), 1);
        assert_eq!(ws[0]["profile_id"], profile.id);
        let (st, one_w) = call(&app, "GET", &format!("/v1/warmups/{}", profile.id), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(one_w["days"], 7);
        assert_eq!(one_w["country"], "US");
        assert!(one_w["report"]["goals"].is_array());
        assert!(one_w["report"]["warmed_at"].is_null());

        // Check Profile while closing -> 409.
        core.begin_quit();
        assert_eq!(call(&app, "POST", &format!("/v1/profiles/{}/check", profile.id), token, None).await.0, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn flow_versions_trash_and_traffic_endpoints() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(
            Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {}),
        ).unwrap();
        let token = "t0k3n-for-the-test-only";
        let app = super::router(core.clone(), token.into());

        let (_, made) = call(&app, "POST", "/v1/flows", token, Some(json!({
            "name": "F1",
            "vars": [{ "name": "pw", "type": "secret", "default": "top-secret" }],
            "steps": []
        }))).await;
        let id = made["id"].as_str().unwrap().to_string();
        call(&app, "PUT", &format!("/v1/flows/{id}"), token, Some(json!({ "name": "F2", "steps": [] }))).await;
        let (st, vers) = call(&app, "GET", &format!("/v1/flows/{id}/versions"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(vers.as_array().unwrap().len(), 1);
        let vid = vers[0]["id"].as_str().unwrap().to_string();
        assert_eq!(vers[0]["name"], "F1");

        let (st, back) = call(&app, "POST", &format!("/v1/flows/{id}/versions/{vid}/restore"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(back["name"], "F1");
        assert!(back["vars"][0].get("default").is_none(), "secret default stripped on restore response");

        let (st, del) = call(&app, "DELETE", &format!("/v1/flows/{id}"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del["trashed"], true);
        let (st, trash) = call(&app, "GET", "/v1/flows/trash", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(trash.as_array().unwrap().len(), 1);
        let (st, restored) = call(&app, "POST", &format!("/v1/flows/trash/{id}/restore"), token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(restored["name"], "F1");

        // Traffic meter map.
        core.add_traffic("p1", 1_500_000, 12);
        let (st, traffic) = call(&app, "GET", "/v1/traffic", token, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(traffic["p1"]["bytes"], 1_500_000);
        assert_eq!(traffic["p1"]["blocked"], 12);
    }

    #[test]
    fn token_compare() {
        assert!(super::token_eq(b"abc", b"abc"));
        assert!(!super::token_eq(b"abc", b"abd"));
        assert!(!super::token_eq(b"abc", b"ab"));
    }

    #[tokio::test]
    async fn rpc_bridge_allows_automation_and_blocks_secrets() {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(
            Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(|_, _| {}),
        )
        .unwrap();
        let token = "test-bearer-token-123456";
        let app = super::router(core, token.into());

        let (st_ok, body_ok) = call(&app, "POST", "/v1/rpc", token, Some(json!({ "method": "list_groups", "params": {} }))).await;
        assert_eq!(st_ok, StatusCode::OK);
        assert_eq!(body_ok["ok"], json!(true));
        assert!(body_ok["result"].is_array());

        for denied in [
            "get_settings", "save_settings", "reveal_login", "account_password", "mcp_tunnel_start",
            "backup_app", "export_cookies", "import_cookies", "cloud_import_cookies", "ollama_set",
            "list_logins", "delete_passkey", "telegram_state", "phone_stream_token", "ai_chat", "claude_check_key", "claude_stream", "claude_stream_stop", "mcp_tunnel_install_deps", "mcp_update_check", "mcp_update_install", "mcp_update_reset",
        ] {
            let (st, _) = call(&app, "POST", "/v1/rpc", token, Some(json!({ "method": denied, "params": {} }))).await;
            assert_eq!(st, StatusCode::FORBIDDEN, "expected 403 for {denied}");
        }

        // Every allowlisted method must exist in core::rpc::METHODS.
        for allowed in super::RPC_ALLOWLIST {
            assert!(crate::rpc::METHODS.contains(allowed), "allowlist entry {allowed:?} missing from rpc::METHODS");
        }

        let (st_404, _) = call(&app, "POST", "/v1/rpc", token, Some(json!({ "method": "no_such_method", "params": {} }))).await;
        assert_eq!(st_404, StatusCode::NOT_FOUND);
    }
}
