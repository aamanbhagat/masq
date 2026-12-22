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

/// Deletes a flow (refuses if it is currently running).
async fn remove_flow(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    ctx.core.with_db(|c| automation::get_flow(c, &id)).map_err(bad)?;
    ctx.core.delete_flow(&id).map_err(bad)?;
    Ok(Json(json!({ "id": id, "deleted": true })))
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

pub fn router(core: Arc<Core>, token: String) -> Router {
    let ctx = Ctx { core, token: Arc::new(token) };
    Router::new()
        .route("/v1/profiles", get(list).post(create))
        .route("/v1/profiles/{id}", get(one).patch(change).delete(remove))
        .route("/v1/profiles/{id}/start", post(start))
        .route("/v1/profiles/{id}/stop", post(stop))
        .route("/v1/flows", get(flows).post(create_flow))
        .route("/v1/flows/check", post(check_flow))
        .route("/v1/flows/{id}", get(one_flow).put(update_flow).delete(remove_flow))
        .route("/v1/flows/{id}/run", post(run_flow))
        .route("/v1/runs", get(list_runs).post(start_run))
        .route("/v1/runs/{id}", get(run))
        .route("/v1/runs/{id}/stop", post(stop_run))
        .route("/v1/runs/{run_id}/profiles/{profile_id}/answer", post(answer_question))
        .route("/v1/questions", get(pending_questions))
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
            items: vec![item], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None,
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

    #[test]
    fn token_compare() {
        assert!(super::token_eq(b"abc", b"abc"));
        assert!(!super::token_eq(b"abc", b"abd"));
        assert!(!super::token_eq(b"abc", b"ab"));
    }
}
