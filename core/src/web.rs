//! Web server mode for running Masq's full UI and core from any browser (including GitHub Codespaces).
//!
//! Serves the built React UI (`desktop/dist`) over HTTP, exposes `GET /healthz` (unauthenticated status), and upgrades
//! `GET /ws` to an authenticated WebSocket speaking the exact same JSON RPC/event protocol as stdio mode.
use crate::core::Core;
use crate::rpc;
use anyhow::{anyhow, Context, Result};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{OriginalUri, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc};

pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 35200;
const AUTH_TIMEOUT: Duration = Duration::from_secs(15);
const PING_INTERVAL: Duration = Duration::from_secs(25);
const EVENT_BUFFER: usize = 1024;

#[derive(Clone, Debug)]
pub struct WebConfig {
    pub host: String,
    pub port: u16,
    pub static_dir: PathBuf,
    pub token: String,
    pub vnc_url: Option<String>,
}

impl Default for WebConfig {
    fn default() -> Self {
        Self {
            host: DEFAULT_HOST.into(),
            port: DEFAULT_PORT,
            static_dir: default_static_dir(),
            token: generate_token(),
            vnc_url: None,
        }
    }
}

pub fn generate_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn default_static_dir() -> PathBuf {
    let candidates = [
        PathBuf::from("desktop/dist"),
        PathBuf::from("../desktop/dist"),
        PathBuf::from("dist"),
    ];
    for c in candidates {
        if c.join("index.html").is_file() {
            return c;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(root) = exe.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
            let p = root.join("desktop/dist");
            if p.join("index.html").is_file() {
                return p;
            }
        }
    }
    PathBuf::from("desktop/dist")
}

/// Constant-time comparison so the token can't be probed byte by byte.
fn token_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[derive(Clone)]
struct WebState {
    core: Arc<Core>,
    events: broadcast::Sender<String>,
    token: Arc<String>,
    static_root: Option<PathBuf>,
    vnc_url: Option<String>,
}

pub fn new_event_bus() -> broadcast::Sender<String> {
    let (tx, _) = broadcast::channel(EVENT_BUFFER);
    tx
}

pub fn router(
    core: Arc<Core>,
    events: broadcast::Sender<String>,
    static_dir: &Path,
    token: String,
    vnc_url: Option<String>,
) -> Router {
    let static_root = std::fs::canonicalize(static_dir).ok().filter(|p| p.is_dir());
    let state = WebState {
        core,
        events,
        token: Arc::new(token),
        static_root,
        vnc_url,
    };
    Router::new()
        .route("/healthz", get(healthz))
        .route("/ws", get(ws_upgrade))
        .fallback(serve_static)
        .with_state(state)
}

async fn healthz(State(state): State<WebState>) -> Json<Value> {
    let has_ui = state
        .static_root
        .as_ref()
        .is_some_and(|r| r.join("index.html").is_file());
    Json(json!({
        "ok": true,
        "mode": "web",
        "version": env!("CARGO_PKG_VERSION"),
        "has_ui": has_ui,
        "vnc_url": state.vnc_url,
    }))
}

async fn ws_upgrade(State(state): State<WebState>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| handle_ws(state, socket))
}

async fn handle_ws(state: WebState, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();

    // Require an explicit auth frame before subscribing to events or dispatching RPCs.
    let authed = match tokio::time::timeout(AUTH_TIMEOUT, stream.next()).await {
        Ok(Some(Ok(Message::Text(text)))) => {
            if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                let candidate = msg["token"].as_str().unwrap_or("");
                msg["type"].as_str() == Some("auth")
                    && !candidate.is_empty()
                    && token_eq(candidate.as_bytes(), state.token.as_bytes())
            } else {
                false
            }
        }
        _ => false,
    };

    if !authed {
        let err = json!({ "event": "auth-error", "payload": "Invalid or missing access token." }).to_string();
        let _ = sink.send(Message::Text(err.into())).await;
        let _ = sink.close().await;
        return;
    }

    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(PING_INTERVAL);
        ping.tick().await;
        loop {
            tokio::select! {
                line = rx.recv() => {
                    match line {
                        Some(text) => {
                            if sink.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
                _ = ping.tick() => {
                    if sink.send(Message::Ping(Vec::new().into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    let _ = tx.send(
        json!({
            "event": "auth-ok",
            "payload": { "mode": "web", "vnc_url": state.vnc_url }
        })
        .to_string(),
    );

    let mut events_rx = state.events.subscribe();
    let _ = tx.send(
        json!({
            "event": "ready",
            "payload": {
                "version": env!("CARGO_PKG_VERSION"),
                "methods": rpc::METHODS,
                "mode": "web",
                "vnc_url": state.vnc_url,
            }
        })
        .to_string(),
    );

    loop {
        tokio::select! {
            ev = events_rx.recv() => {
                match ev {
                    Ok(line) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(req) = serde_json::from_str::<Value>(&text) else { continue };
                        let Some(method) = req["method"].as_str().map(String::from) else { continue };
                        let id = req["id"].clone();
                        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
                        let (core, tx) = (state.core.clone(), tx.clone());
                        tokio::spawn(async move {
                            let work = tokio::spawn(async move { rpc::dispatch(&core, &method, params).await });
                            let reply = match work.await {
                                Ok(Ok(result)) => json!({ "id": id, "ok": true, "result": result }),
                                Ok(Err(e)) => json!({ "id": id, "ok": false, "error": format!("{e:#}") }),
                                Err(_) => json!({ "id": id, "ok": false, "error": "Masq ran into a problem with that. Try it again." }),
                            };
                            let _ = tx.send(reply.to_string());
                        });
                    }
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => continue,
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(Message::Binary(_))) => continue,
                }
            }
        }
    }

    drop(tx);
    let _ = writer.await;
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "map" => "application/json; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn inject_web_marker(html: Vec<u8>, vnc_url: &Option<String>) -> Vec<u8> {
    let Ok(text) = String::from_utf8(html) else {
        return Vec::new();
    };
    let meta = json!({
        "ok": true,
        "mode": "web",
        "version": env!("CARGO_PKG_VERSION"),
        "vnc_url": vnc_url,
    })
    .to_string()
    .replace("</", "<\\/");
    let snippet = format!("<script>window.__MASQ_WEB__={meta};</script>");
    if let Some(idx) = text.find("</head>") {
        let mut out = String::with_capacity(text.len() + snippet.len());
        out.push_str(&text[..idx]);
        out.push_str(&snippet);
        out.push_str(&text[idx..]);
        out.into_bytes()
    } else {
        format!("{snippet}{text}").into_bytes()
    }
}

fn resolve_safe(root: &Path, req_path: &str) -> Option<PathBuf> {
    if req_path.contains('\0') || req_path.contains('\\') {
        return None;
    }
    let trimmed = req_path.trim_start_matches('/');
    let rel = Path::new(trimmed);
    for comp in rel.components() {
        if !matches!(comp, Component::Normal(_)) {
            return None;
        }
    }
    let candidate = if trimmed.is_empty() {
        root.join("index.html")
    } else {
        root.join(rel)
    };
    let canon = std::fs::canonicalize(&candidate).ok()?;
    if !canon.starts_with(root) || !canon.is_file() {
        return None;
    }
    Some(canon)
}

async fn serve_static(State(state): State<WebState>, OriginalUri(uri): OriginalUri) -> Response {
    let raw_path = uri.path();
    let Some(root) = state.static_root.as_ref() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            "<!doctype html><html><body style='font-family:system-ui;padding:40px'><h2>Masq Web UI isn't built yet</h2><p>Run <code>cd desktop &amp;&amp; npm run build</code> and restart <code>masq-core --web</code>.</p></body></html>",
        )
            .into_response();
    };

    if raw_path.contains("..") || raw_path.contains('\0') || raw_path.contains('\\') {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    let decoded_path = percent_decode(raw_path);
    if decoded_path.contains("..") || decoded_path.contains('\0') || decoded_path.contains('\\') {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    let target = resolve_safe(root, &decoded_path).or_else(|| {
        // SPA fallback only for extension-less routes (not missing .js/.css/.png assets).
        if !Path::new(&decoded_path).extension().is_some() && !decoded_path.starts_with("/ws") {
            let idx = root.join("index.html");
            idx.is_file().then_some(idx)
        } else {
            None
        }
    });

    let Some(file) = target else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };

    match tokio::fs::read(&file).await {
        Ok(raw_bytes) => {
            let ctype = content_type(&file);
            let is_html = ctype.starts_with("text/html");
            let bytes = if is_html {
                let injected = inject_web_marker(raw_bytes.clone(), &state.vnc_url);
                if injected.is_empty() { raw_bytes } else { injected }
            } else {
                raw_bytes
            };
            let cache = if is_html {
                "no-store"
            } else if decoded_path.starts_with("/assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, ctype),
                    (header::CACHE_CONTROL, cache),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                ],
                bytes,
            )
                .into_response()
        }
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file").into_response(),
    }
}

fn percent_decode(input: &str) -> String {
    let b = input.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = ((b[i + 1] as char).to_digit(16), (b[i + 2] as char).to_digit(16)) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub async fn bind(host: &str, port: u16) -> Result<tokio::net::TcpListener> {
    let addr = format!("{host}:{port}");
    tokio::net::TcpListener::bind(&addr)
        .await
        .with_context(|| format!("Couldn't listen on {addr}. Is another Masq web server already running?"))
}

pub async fn run_server(
    core: Arc<Core>,
    events: broadcast::Sender<String>,
    cfg: &WebConfig,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> Result<()> {
    if cfg.token.trim().is_empty() {
        return Err(anyhow!("Web mode requires a non-empty access token."));
    }
    let listener = bind(&cfg.host, cfg.port).await?;
    let app = router(core, events, &cfg.static_dir, cfg.token.clone(), cfg.vnc_url.clone());
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await
        .context("Masq web server stopped with an error")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::runner::StatusInfo;
    use axum::body::Body;
    use axum::http::Request;
    use tokio_tungstenite::tungstenite::Message as TMessage;
    use tower::ServiceExt;

    fn test_core(tmp: &tempfile::TempDir) -> Arc<Core> {
        Core::open(
            Paths::at_root(tmp.path().join("masq-data")).unwrap(),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(|_, _| {}),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn healthz_and_static_serving_with_traversal_guard() {
        let tmp = tempfile::tempdir().unwrap();
        let dist = tmp.path().join("dist");
        std::fs::create_dir_all(dist.join("assets")).unwrap();
        std::fs::write(dist.join("index.html"), "<html>masq</html>").unwrap();
        std::fs::write(dist.join("assets/app.js"), "console.log(1);").unwrap();
        std::fs::write(tmp.path().join("secret.txt"), "top-secret").unwrap();

        let core = test_core(&tmp);
        let events = new_event_bus();
        let app = router(core, events, &dist, "tok123".into(), Some("https://vnc.example".into()));

        // /healthz exposes mode/version/vnc_url without leaking the token.
        let res = app.clone().oneshot(Request::builder().uri("/healthz").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), 1 << 16).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["ok"], true);
        assert_eq!(json["mode"], "web");
        assert_eq!(json["has_ui"], true);
        assert_eq!(json["vnc_url"], "https://vnc.example");
        assert!(!String::from_utf8_lossy(&body).contains("tok123"));

        // Asset is served with JS content-type.
        let res = app.clone().oneshot(Request::builder().uri("/assets/app.js").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert!(res.headers().get(header::CONTENT_TYPE).unwrap().to_str().unwrap().contains("javascript"));

        // SPA fallback works for extensionless route and injects __MASQ_WEB__ marker.
        let res = app.clone().oneshot(Request::builder().uri("/profiles/123").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers().get(header::CACHE_CONTROL).unwrap(), "no-store");
        let body = axum::body::to_bytes(res.into_body(), 1 << 16).await.unwrap();
        let html = String::from_utf8_lossy(&body);
        assert!(html.contains("window.__MASQ_WEB__="), "expected __MASQ_WEB__ marker in {html}");
        assert!(html.contains("https://vnc.example"));
        assert!(html.contains("<html>masq</html>"));

        // Missing static asset returns 404 (not index.html).
        let res = app.clone().oneshot(Request::builder().uri("/missing.js").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);

        // Path traversal is blocked.
        let res = app.clone().oneshot(Request::builder().uri("/../secret.txt").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
        let res = app.clone().oneshot(Request::builder().uri("/%2e%2e/secret.txt").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn ws_enforces_token_and_dispatches_full_rpc_and_events() {
        let tmp = tempfile::tempdir().unwrap();
        let dist = tmp.path().join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(dist.join("index.html"), "<html>ok</html>").unwrap();

        let core = test_core(&tmp);
        let events = new_event_bus();
        let app = router(core, events.clone(), &dist, "super-secret-token".into(), None);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let ws_url = format!("ws://{addr}/ws");

        // Bad token is rejected.
        let (mut bad_ws, _) = tokio_tungstenite::connect_async(&ws_url).await.unwrap();
        bad_ws.send(TMessage::Text(json!({ "type": "auth", "token": "wrong" }).to_string().into())).await.unwrap();
        let msg = bad_ws.next().await.unwrap().unwrap().into_text().unwrap();
        let v: Value = serde_json::from_str(&msg).unwrap();
        assert_eq!(v["event"], "auth-error");

        // Valid token receives auth-ok, ready, RPC replies, and broadcast events.
        let (mut ws, _) = tokio_tungstenite::connect_async(&ws_url).await.unwrap();
        ws.send(TMessage::Text(json!({ "type": "auth", "token": "super-secret-token" }).to_string().into())).await.unwrap();

        let auth_ok: Value = serde_json::from_str(&ws.next().await.unwrap().unwrap().into_text().unwrap()).unwrap();
        assert_eq!(auth_ok["event"], "auth-ok");

        let ready: Value = serde_json::from_str(&ws.next().await.unwrap().unwrap().into_text().unwrap()).unwrap();
        assert_eq!(ready["event"], "ready");
        assert_eq!(ready["payload"]["mode"], "web");

        // RPC call works (including settings/full surface unavailable on HTTP /v1/rpc).
        ws.send(TMessage::Text(json!({ "id": 42, "method": "list_groups", "params": {} }).to_string().into())).await.unwrap();
        let reply: Value = serde_json::from_str(&ws.next().await.unwrap().unwrap().into_text().unwrap()).unwrap();
        assert_eq!(reply["id"], 42);
        assert_eq!(reply["ok"], true);
        assert!(reply["result"].is_array());

        // Broadcast event arrives live.
        let _ = events.send(json!({ "event": "profiles-changed", "payload": "p1" }).to_string());
        let ev: Value = serde_json::from_str(&ws.next().await.unwrap().unwrap().into_text().unwrap()).unwrap();
        assert_eq!(ev["event"], "profiles-changed");
        assert_eq!(ev["payload"], "p1");

        server.abort();
    }
}
