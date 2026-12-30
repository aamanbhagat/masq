//! Anthropic Claude API bridge run inside `masq-core` so `claude_api_key` never leaves the core process
//! for key checks, AI flow maker streaming, or persona generation. None of these RPCs are exposed over
//! the HTTP Automation API (`api.rs::RPC_ALLOWLIST`).
use crate::core::Notify;
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::watch;

const ANTHROPIC_BASE: &str = "https://api.anthropic.com";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
const STREAM_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// Tracks in-flight Claude SSE streams so Stop or app shutdown cancels the HTTP read immediately.
#[derive(Default)]
pub(crate) struct ClaudeStreams {
    active: Mutex<HashMap<String, watch::Sender<bool>>>,
}

impl ClaudeStreams {
    pub fn register(&self, id: &str) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        if let Some(old) = self.active.lock().unwrap().insert(id.to_string(), tx) {
            let _ = old.send(true);
        }
        rx
    }

    pub fn stop(&self, id: &str) {
        if let Some(tx) = self.active.lock().unwrap().get(id) {
            let _ = tx.send(true);
        }
    }

    pub fn remove(&self, id: &str) {
        self.active.lock().unwrap().remove(id);
    }

    pub fn stop_all(&self) {
        for tx in self.active.lock().unwrap().values() {
            let _ = tx.send(true);
        }
    }
}

struct StreamGuard<'a> {
    streams: &'a ClaudeStreams,
    id: &'a str,
}

impl Drop for StreamGuard<'_> {
    fn drop(&mut self) {
        self.streams.remove(self.id);
    }
}

fn redact_key(msg: &str, key: &str) -> String {
    if key.is_empty() {
        msg.to_string()
    } else {
        msg.replace(key, "…")
    }
}

/// Validates a Claude API key (and optional model id) without exposing the key to the webview.
pub async fn check_key(key: &str, model: &str) -> Result<Value> {
    check_key_at(ANTHROPIC_BASE, key, model).await
}

async fn check_key_at(base: &str, key: &str, model: &str) -> Result<Value> {
    let key = key.trim();
    if key.is_empty() {
        return Ok(json!({ "problem": Value::Null }));
    }
    let http = reqwest::Client::builder()
        .timeout(CHECK_TIMEOUT)
        .connect_timeout(Duration::from_secs(10))
        .build()?;
    let url = format!("{}/v1/models?limit=1000", base.trim_end_matches('/'));
    let res = match http
        .get(&url)
        .header("x-api-key", key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return Ok(json!({ "problem": Value::Null })),
    };
    let status = res.status().as_u16();
    if status == 401 {
        return Ok(json!({
            "problem": "Claude didn't accept this API key: it may have expired or been deleted. Make a new one at platform.claude.com under API Keys, and paste all of it."
        }));
    }
    if status == 403 {
        return Ok(json!({
            "problem": "This API key isn't allowed to use Claude's models. Check the key's workspace at platform.claude.com."
        }));
    }
    if !res.status().is_success() {
        return Ok(json!({ "problem": Value::Null }));
    }
    let page: Value = match res.json().await {
        Ok(v) => v,
        Err(_) => return Ok(json!({ "problem": Value::Null })),
    };
    let has_more = page["has_more"].as_bool().unwrap_or(false);
    let ids: Vec<&str> = page["data"]
        .as_array()
        .map(|arr| arr.iter().filter_map(|m| m["id"].as_str()).collect())
        .unwrap_or_default();
    let model = model.trim();
    if !has_more && !model.is_empty() && !ids.is_empty() && !ids.contains(&model) {
        return Ok(json!({
            "problem": format!("This API key can't use {model}. Pick another model, or check the key's workspace at platform.claude.com.")
        }));
    }
    Ok(json!({ "problem": Value::Null }))
}

/// Streams a Claude `/v1/messages` SSE response, emitting each JSON frame as a `claude-stream` event
/// `{ "id": stream_id, "event": <parsed Anthropic SSE event> }`.
pub async fn stream_messages(
    notify: &Notify,
    streams: &ClaudeStreams,
    api_key: &str,
    stream_id: &str,
    body: Value,
    betas: Vec<String>,
) -> Result<Value> {
    stream_messages_at(ANTHROPIC_BASE, notify, streams, api_key, stream_id, body, betas).await
}

async fn stream_messages_at(
    base: &str,
    notify: &Notify,
    streams: &ClaudeStreams,
    api_key: &str,
    stream_id: &str,
    mut body: Value,
    betas: Vec<String>,
) -> Result<Value> {
    let key = api_key.trim();
    if key.is_empty() {
        bail!("Add your Claude API key in Settings → AI first.");
    }
    let Some(obj) = body.as_object_mut() else {
        bail!("Claude request body must be a JSON object.");
    };
    obj.insert("stream".into(), json!(true));
    obj.remove("betas");

    let mut stop_rx = streams.register(stream_id);
    let _guard = StreamGuard { streams, id: stream_id };

    let http = reqwest::Client::builder()
        .timeout(STREAM_TIMEOUT)
        .connect_timeout(Duration::from_secs(15))
        .build()?;
    let url = format!("{}/v1/messages", base.trim_end_matches('/'));
    let mut req = http
        .post(&url)
        .header("x-api-key", key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .json(&body);
    let clean_betas: Vec<&str> = betas.iter().map(|b| b.trim()).filter(|b| !b.is_empty()).collect();
    if !clean_betas.is_empty() {
        req = req.header("anthropic-beta", clean_betas.join(","));
    }

    let mut res = tokio::select! {
        changed = stop_rx.changed() => {
            if changed.is_ok() && *stop_rx.borrow() {
                return Ok(json!({ "ok": false, "aborted": true }));
            }
            return Ok(json!({ "ok": false, "aborted": true }));
        }
        sent = req.send() => match sent {
            Ok(r) => r,
            Err(e) => {
                return Ok(json!({
                    "ok": false,
                    "connection_error": true,
                    "message": redact_key(&e.to_string(), key),
                }));
            }
        }
    };

    let status = res.status().as_u16();
    if !res.status().is_success() {
        let text = res.text().await.unwrap_or_default();
        let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let error_type = parsed["error"]["type"].as_str().unwrap_or("").to_string();
        let raw_msg = parsed["error"]["message"].as_str().unwrap_or(&text);
        let message = redact_key(raw_msg, key);
        return Ok(json!({
            "ok": false,
            "status": status,
            "error_type": error_type,
            "message": message,
        }));
    }

    let mut buf: Vec<u8> = Vec::new();
    let emit_line = |line: &[u8]| {
        let Ok(s) = std::str::from_utf8(line) else { return };
        let s = s.trim_end_matches('\r');
        let Some(data) = s.strip_prefix("data:") else { return };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            return;
        }
        if let Ok(ev) = serde_json::from_str::<Value>(data) {
            notify("claude-stream", json!({ "id": stream_id, "event": ev }));
        }
    };

    loop {
        let chunk = tokio::select! {
            changed = stop_rx.changed() => {
                if changed.is_ok() && *stop_rx.borrow() {
                    return Ok(json!({ "ok": false, "aborted": true }));
                }
                continue;
            }
            next = res.chunk() => match next {
                Ok(Some(c)) => c,
                Ok(None) => break,
                Err(e) => {
                    return Ok(json!({
                        "ok": false,
                        "connection_error": true,
                        "message": redact_key(&e.to_string(), key),
                    }));
                }
            }
        };
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            emit_line(&line[..line.len() - 1]);
        }
    }
    if !buf.is_empty() {
        emit_line(&buf);
    }
    Ok(json!({ "ok": true, "status": status }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::extract::Query;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::Response;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use std::sync::Arc;

    #[tokio::test]
    async fn check_key_reports_auth_and_model_problems_without_leaking_key() {
        let app = Router::new().route(
            "/v1/models",
            get(|headers: HeaderMap, Query(_q): Query<HashMap<String, String>>| async move {
                let key = headers.get("x-api-key").and_then(|v| v.to_str().ok()).unwrap_or("");
                match key {
                    "sk-ant-bad" => (StatusCode::UNAUTHORIZED, Json(json!({ "error": { "message": "invalid" } }))),
                    "sk-ant-denied" => (StatusCode::FORBIDDEN, Json(json!({ "error": { "message": "denied" } }))),
                    _ => (StatusCode::OK, Json(json!({ "data": [{ "id": "claude-sonnet-4-5" }], "has_more": false }))),
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.ok() });

        let bad = check_key_at(&base, "sk-ant-bad", "claude-sonnet-4-5").await.unwrap();
        let bad_msg = bad["problem"].as_str().unwrap();
        assert!(bad_msg.contains("didn't accept") && !bad_msg.contains("sk-ant-bad"));

        let denied = check_key_at(&base, "sk-ant-denied", "claude-sonnet-4-5").await.unwrap();
        assert!(denied["problem"].as_str().unwrap().contains("isn't allowed"));

        let missing_model = check_key_at(&base, "sk-ant-good", "claude-opus-99").await.unwrap();
        assert!(missing_model["problem"].as_str().unwrap().contains("claude-opus-99"));

        let ok = check_key_at(&base, "sk-ant-good", "claude-sonnet-4-5").await.unwrap();
        assert!(ok["problem"].is_null());

        srv.abort();
    }

    #[tokio::test]
    async fn stream_messages_handles_split_utf8_chunks_and_redacts_errors() {
        let app = Router::new().route(
            "/v1/messages",
            post(|headers: HeaderMap| async move {
                let key = headers.get("x-api-key").and_then(|v| v.to_str().ok()).unwrap_or("");
                let beta = headers.get("anthropic-beta").and_then(|v| v.to_str().ok()).unwrap_or("");
                if key == "sk-ant-bad" {
                    return Response::builder()
                        .status(StatusCode::UNAUTHORIZED)
                        .header("content-type", "application/json")
                        .body(Body::from(json!({ "error": { "type": "authentication_error", "message": "bad key sk-ant-bad" } }).to_string()))
                        .unwrap();
                }
                assert_eq!(beta, "beta-a,beta-b");
                let line1 = format!("data: {}\n\n", json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "hi 🚀" } }));
                let line2 = format!("data: {}\n\n", json!({ "type": "message_stop" }));
                let full = format!("{line1}{line2}").into_bytes();
                // Split directly inside the 4-byte rocket emoji to confirm raw-byte buffering preserves UTF-8.
                let rocket_pos = full.windows(4).position(|w| w == "🚀".as_bytes()).unwrap();
                let (part1, part2) = full.split_at(rocket_pos + 2);
                let chunks = vec![Ok::<_, std::io::Error>(part1.to_vec()), Ok(part2.to_vec())];
                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "text/event-stream")
                    .body(Body::from_stream(futures_util::stream::iter(chunks)))
                    .unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.ok() });

        let seen: Arc<Mutex<Vec<Value>>> = Default::default();
        let seen_c = seen.clone();
        let notify: Notify = Arc::new(move |name, payload| {
            if name == "claude-stream" {
                seen_c.lock().unwrap().push(payload);
            }
        });
        let streams = ClaudeStreams::default();

        let err = stream_messages_at(&base, &notify, &streams, "sk-ant-bad", "s1", json!({}), vec![]).await.unwrap();
        assert_eq!(err["ok"], false);
        assert_eq!(err["status"], 401);
        assert_eq!(err["error_type"], "authentication_error");
        assert!(!err["message"].as_str().unwrap().contains("sk-ant-bad"));

        let ok = stream_messages_at(
            &base,
            &notify,
            &streams,
            "sk-ant-good",
            "s2",
            json!({ "model": "claude-sonnet-4-5", "messages": [] }),
            vec!["beta-a".into(), "beta-b".into()],
        )
        .await
        .unwrap();
        assert_eq!(ok["ok"], true);
        let events = seen.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["id"], "s2");
        assert_eq!(events[0]["event"]["delta"]["text"], "hi 🚀");
        assert_eq!(events[1]["event"]["type"], "message_stop");

        srv.abort();
    }
}
