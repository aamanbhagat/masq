//! Local Automation API (127.0.0.1 only, bearer token). Start a profile, get its CDP
//! endpoint, then drive it with Playwright `connect_over_cdp` or Puppeteer `connect`.
use crate::automation;
use crate::core::Core;
use crate::runs::RunRequest;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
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

async fn list(State(ctx): State<Ctx>) -> Result<Json<Value>, ApiError> {
    let ps = ctx.core.list().map_err(bad)?;
    Ok(Json(Value::Array(ps.iter().map(|p| summary(&ctx.core, p)).collect())))
}

async fn one(State(ctx): State<Ctx>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let p = ctx.core.get(&id).map_err(bad)?;
    Ok(Json(summary(&ctx.core, &p)))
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

/// Body: `{"profile_ids": [...], "vars": {...}, "rows": {"<profile id>": {...}}, "concurrency": 3}`.
/// Answers at once with the run's id; ask `/v1/runs/{id}` how it is going.
async fn run_flow(State(ctx): State<Ctx>, Path(id): Path<String>, body: Result<Json<RunRequest>, JsonRejection>) -> Result<Json<Value>, ApiError> {
    // A body that can't be read is answered in the API's own shape, not in the web framework's plain text.
    let Json(mut req) = body.map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.body_text()))?;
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

pub fn router(core: Arc<Core>, token: String) -> Router {
    let ctx = Ctx { core, token: Arc::new(token) };
    Router::new()
        .route("/v1/profiles", get(list))
        .route("/v1/profiles/{id}", get(one))
        .route("/v1/profiles/{id}/start", post(start))
        .route("/v1/profiles/{id}/stop", post(stop))
        .route("/v1/flows", get(flows))
        .route("/v1/flows/{id}/run", post(run_flow))
        .route("/v1/runs/{id}", get(run))
        .route("/v1/runs/{id}/stop", post(stop_run))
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
    #[test]
    fn token_compare() {
        assert!(super::token_eq(b"abc", b"abc"));
        assert!(!super::token_eq(b"abc", b"abd"));
        assert!(!super::token_eq(b"abc", b"ab"));
    }
}
