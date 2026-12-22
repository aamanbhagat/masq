//! On-demand connection to the user's RustProxy Mobile phone (e.g. Vivo V21e 5G) through the
//! lightweight Cloudflare Worker broker. Masq asks for a SIM/Wi-Fi proxy, Airplane-Mode rotation,
//! or release (standby); the phone replies with its live SOCKS5/HTTP/HTTPS URL and exit IP.
use crate::core::Core;
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct RustProxyStatus {
    pub ok: bool,
    pub online: bool,
    pub seconds_since_seen: Option<u64>,
    pub running: bool,
    pub status: String,
    pub mode: String,
    pub network: String,
    pub exit_ip: String,
    pub socks5h_url: String,
    pub http_url: String,
    pub https_url: String,
    pub battery_pct: i32,
    pub shizuku_status: String,
    pub error: String,
}

#[derive(Deserialize)]
struct EnqueueResponse {
    ok: bool,
    request_id: Option<String>,
    phone_online: Option<bool>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct PollResponse {
    state: String,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    online: bool,
    #[serde(default)]
    running: bool,
    #[serde(default)]
    status: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    network: String,
    #[serde(default)]
    exit_ip: String,
    #[serde(default)]
    socks5h_url: String,
    #[serde(default)]
    http_url: String,
    #[serde(default)]
    https_url: String,
    #[serde(default)]
    battery_pct: i32,
    #[serde(default)]
    shizuku_status: String,
    #[serde(default)]
    error: String,
}

pub fn check_worker_url(url: &mut String) -> Result<()> {
    let trimmed = url.trim().trim_end_matches('/').to_string();
    if !trimmed.is_empty() && !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        bail!("RustProxy Worker URL must start with https:// or http://");
    }
    if trimmed.chars().any(char::is_whitespace) {
        bail!("RustProxy Worker URL cannot contain spaces");
    }
    *url = trimmed;
    Ok(())
}

fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("masq-rustproxy/1")
        .build()
        .map_err(|e| anyhow!("HTTP client error: {e}"))
}

impl Core {
    fn rustproxy_creds(&self) -> Result<(String, String)> {
        let s = self.settings()?;
        let url = s.rustproxy_worker_url.trim().trim_end_matches('/').to_string();
        let key = s.rustproxy_api_key.trim().to_string();
        if url.is_empty() || key.is_empty() {
            bail!("Add your RustProxy Worker URL and API key in Settings → Licenses.");
        }
        Ok((url, key))
    }

    pub async fn rustproxy_status(&self) -> Result<RustProxyStatus> {
        let (base, key) = self.rustproxy_creds()?;
        let resp = client()?
            .get(format!("{base}/status"))
            .bearer_auth(&key)
            .send()
            .await
            .map_err(|e| anyhow!("Could not reach RustProxy Worker: {e}"))?;
        let code = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !code.is_success() {
            bail!("RustProxy Worker returned HTTP {code}: {}", text.trim());
        }
        serde_json::from_str(&text).map_err(|e| anyhow!("Invalid Worker response: {e}"))
    }

    pub async fn rustproxy_request(&self, network: &str, rotate: bool, airplane_secs: Option<u32>) -> Result<RustProxyStatus> {
        let (base, key) = self.rustproxy_creds()?;
        let http = client()?;
        let net = match network.trim().to_ascii_lowercase().as_str() {
            "sim" => "sim",
            "wifi" => "wifi",
            _ => "keep",
        };
        let payload = serde_json::json!({
            "network": net,
            "rotate": rotate,
            "airplane_secs": airplane_secs.unwrap_or(8).clamp(3, 60),
        });
        let resp = http
            .post(format!("{base}/request"))
            .bearer_auth(&key)
            .json(&payload)
            .send()
            .await
            .map_err(|e| anyhow!("Could not reach RustProxy Worker: {e}"))?;
        let code = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !code.is_success() {
            bail!("RustProxy Worker returned HTTP {code}: {}", body.trim());
        }
        let queued: EnqueueResponse = serde_json::from_str(&body).map_err(|e| anyhow!("Invalid Worker response: {e}"))?;
        if !queued.ok {
            bail!("{}", queued.error.unwrap_or_else(|| "Worker rejected request".into()));
        }
        if queued.phone_online == Some(false) {
            // Still wait briefly in case the phone is waking between polls, with a clear timeout message.
        }
        let req_id = queued.request_id.ok_or_else(|| anyhow!("Worker did not return request_id"))?;
        poll_request_result(&http, &base, &key, &req_id, Duration::from_secs(90), true).await
    }

    pub async fn rustproxy_release(&self) -> Result<RustProxyStatus> {
        let (base, key) = self.rustproxy_creds()?;
        let http = client()?;
        let resp = http
            .post(format!("{base}/release"))
            .bearer_auth(&key)
            .send()
            .await
            .map_err(|e| anyhow!("Could not reach RustProxy Worker: {e}"))?;
        let code = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !code.is_success() {
            bail!("RustProxy Worker returned HTTP {code}: {}", body.trim());
        }
        let queued: EnqueueResponse = serde_json::from_str(&body).map_err(|e| anyhow!("Invalid Worker response: {e}"))?;
        let req_id = queued.request_id.ok_or_else(|| anyhow!("Worker did not return request_id"))?;
        poll_request_result(&http, &base, &key, &req_id, Duration::from_secs(30), false).await
    }
}

async fn poll_request_result(
    http: &reqwest::Client,
    base: &str,
    key: &str,
    req_id: &str,
    timeout: Duration,
    require_url: bool,
) -> Result<RustProxyStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        if Instant::now() >= deadline {
            bail!("Timed out waiting for RustProxy Mobile phone to respond (check that the app & Shizuku are running).");
        }
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let resp = http
            .get(format!("{base}/request/{req_id}"))
            .bearer_auth(key)
            .send()
            .await
            .map_err(|e| anyhow!("Worker poll error: {e}"))?;
        let code = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !code.is_success() {
            bail!("RustProxy Worker returned HTTP {code}: {}", body.trim());
        }
        let polled: PollResponse = serde_json::from_str(&body).map_err(|e| anyhow!("Invalid Worker poll response: {e}"))?;
        if polled.state == "done" {
            if !polled.ok {
                bail!("{}", if polled.error.is_empty() { "Phone failed to handle request".into() } else { polled.error });
            }
            if require_url && polled.socks5h_url.trim().is_empty() {
                bail!("Phone answered without a proxy URL (status: {}).", polled.status);
            }
            return Ok(RustProxyStatus {
                ok: polled.ok,
                online: polled.online,
                seconds_since_seen: Some(0),
                running: polled.running,
                status: polled.status,
                mode: polled.mode,
                network: polled.network,
                exit_ip: polled.exit_ip,
                socks5h_url: polled.socks5h_url,
                http_url: polled.http_url,
                https_url: polled.https_url,
                battery_pct: polled.battery_pct,
                shizuku_status: polled.shizuku_status,
                error: polled.error,
            });
        }
        if polled.state == "unknown" {
            bail!("{}", if polled.error.is_empty() { "Request expired".into() } else { polled.error });
        }
    }
}
