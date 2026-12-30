//! Remote MCP over the internet via Cloudflare Tunnels (no router port forwarding):
//!   - Temporary Quick Tunnel (`mode = "quick"`): NO login or Cloudflare account needed; spawns
//!     `cloudflared tunnel --url http://127.0.0.1:<mcp_port>` and parses `https://<random>.trycloudflare.com`.
//!   - Permanent Named Tunnel (`mode = "named"`): free Cloudflare login (`cloudflared tunnel login` →
//!     `~/.cloudflared/cert.pem`) or a Zero Trust dashboard tunnel token, exposing a fixed `https://<host>/mcp`.
//!
//! In both modes, the local Streamable HTTP MCP server (`scripts/masq-mcp/server.mjs --http`) binds strictly
//! to 127.0.0.1 and enforces a dedicated Bearer `mcp_token` (constant-time comparison, rate limiting, optional
//! read-only tool filtering). Secrets are never written into status messages or logs.
use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

#[derive(Clone, Debug, Default, Serialize)]
pub struct McpTunnelStatus {
    /// "stopped" | "starting" | "live" | "error"
    pub state: String,
    /// "quick" | "named" | ""
    pub mode: String,
    /// Full HTTPS MCP endpoint (e.g. "https://abc.trycloudflare.com/mcp" or "https://mcp.example.com/mcp").
    pub public_url: String,
    /// Local Streamable HTTP endpoint ("http://127.0.0.1:35101/mcp").
    pub local_url: String,
    pub cloudflared_installed: bool,
    pub cloudflared_path: String,
    pub node_installed: bool,
    pub server_script_found: bool,
    pub cloudflare_logged_in: bool,
    pub login_running: bool,
    pub login_url: String,
    pub read_only: bool,
    pub note: String,
    pub error: String,
}

struct Running {
    mcp_child: Option<Child>,
    cf_child: Option<Child>,
    login_child: Option<Child>,
    status: McpTunnelStatus,
}

impl Default for Running {
    fn default() -> Self {
        Self {
            mcp_child: None,
            cf_child: None,
            login_child: None,
            status: McpTunnelStatus { state: "stopped".into(), ..Default::default() },
        }
    }
}

#[derive(Clone, Default)]
pub struct McpTunnel {
    inner: Arc<Mutex<Running>>,
}

/// Checks common binary locations in addition to `PATH` so GUI launches find Homebrew/Program Files installs.
fn find_bin(name: &str, extra: &[&str]) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let p = dir.join(&exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    for cand in extra {
        let p = PathBuf::from(cand);
        if p.is_file() {
            return Some(p);
        }
    }
    if cfg!(windows) {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let p = PathBuf::from(local).join(name).join(&exe_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn find_cloudflared() -> Option<PathBuf> {
    find_bin(
        "cloudflared",
        &[
            "/opt/homebrew/bin/cloudflared",
            "/usr/local/bin/cloudflared",
            "/usr/bin/cloudflared",
            r"C:\Program Files\cloudflared\cloudflared.exe",
            r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
        ],
    )
}

fn find_node() -> Option<PathBuf> {
    find_bin(
        "node",
        &[
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            r"C:\Program Files\nodejs\node.exe",
        ],
    )
}

fn find_server_script() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("MASQ_MCP_SERVER") {
        let path = PathBuf::from(p);
        if path.is_file() {
            return Some(path);
        }
    }
    let rels = [
        Path::new("masq-mcp/server.mjs"),
        Path::new("../Resources/masq-mcp/server.mjs"),
        Path::new("scripts/masq-mcp/server.mjs"),
        Path::new("../scripts/masq-mcp/server.mjs"),
        Path::new("../../scripts/masq-mcp/server.mjs"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for r in rels {
                let p = dir.join(r);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for anc in cwd.ancestors().take(4) {
            for r in [Path::new("scripts/masq-mcp/server.mjs"), Path::new("masq-mcp/server.mjs")] {
                let p = anc.join(r);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/masq-mcp/server.mjs");
    if dev.is_file() {
        return Some(dev);
    }
    None
}

fn cloudflared_cert_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(PathBuf::from(home).join(".cloudflared").join("cert.pem"))
}

fn is_cloudflare_logged_in() -> bool {
    cloudflared_cert_path().is_some_and(|p| p.is_file())
}

/// Normalizes a hostname like "https://mcp.example.com/mcp" or "mcp.example.com" → "mcp.example.com".
pub(crate) fn clean_hostname(raw: &str) -> String {
    let mut s = raw.trim().to_lowercase();
    for pfx in ["https://", "http://"] {
        if let Some(rest) = s.strip_prefix(pfx) {
            s = rest.to_string();
        }
    }
    if let Some((host, _)) = s.split_once('/') {
        s = host.to_string();
    }
    s.trim_end_matches('.').to_string()
}

/// Extracts the first `https://<sub-domain>.trycloudflare.com` URL from a cloudflared log line.
pub(crate) fn parse_trycloudflare_url(line: &str) -> Option<String> {
    let idx = line.find("https://")?;
    let tail = &line[idx..];
    let url: String = tail.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '/' | '.' | '-')).collect();
    if url.contains(".trycloudflare.com") {
        let trimmed = url.trim_end_matches(|c| matches!(c, '.' | '/' | ':' | '-'));
        let host = trimmed.strip_prefix("https://")?;
        if host.ends_with(".trycloudflare.com") && host.len() > ".trycloudflare.com".len() {
            return Some(format!("https://{host}"));
        }
    }
    None
}

fn parse_login_url(line: &str) -> Option<String> {
    let idx = line.find("https://dash.cloudflare.com/")?;
    let tail = &line[idx..];
    let url: String = tail.chars().take_while(|c| !c.is_whitespace()).collect();
    if url.len() > "https://dash.cloudflare.com/".len() {
        Some(url)
    } else {
        None
    }
}

fn redact(line: &str, secrets: &[String]) -> String {
    let mut out = line.to_string();
    for sec in secrets {
        if !sec.is_empty() {
            out = out.replace(sec, "…");
        }
    }
    out
}

fn kill_child_sync(child: &mut Option<Child>) {
    if let Some(mut c) = child.take() {
        let _ = c.start_kill();
    }
}

impl McpTunnel {
    pub fn status(&self) -> McpTunnelStatus {
        let cf = find_cloudflared();
        let node = find_node();
        let script = find_server_script();
        let logged_in = is_cloudflare_logged_in();

        let mut st = self.inner.lock().unwrap();
        // Clear exited login helper cleanly.
        if let Some(child) = st.login_child.as_mut() {
            if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
                st.login_child = None;
                st.status.login_running = false;
                if logged_in {
                    st.status.login_url.clear();
                }
            }
        }
        // Check if either tunnel process exited unexpectedly.
        let mcp_dead = st.mcp_child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(Some(_)) | Err(_)));
        let cf_dead = st.cf_child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(Some(_)) | Err(_)));
        if (mcp_dead || cf_dead) && matches!(st.status.state.as_str(), "starting" | "live") {
            let which = if mcp_dead { "Local MCP server stopped unexpectedly." } else { "Cloudflare Tunnel stopped unexpectedly." };
            kill_child_sync(&mut st.cf_child);
            kill_child_sync(&mut st.mcp_child);
            st.status.state = "error".into();
            if st.status.error.is_empty() {
                st.status.error = which.into();
            }
            st.status.public_url.clear();
        }
        st.status.cloudflared_installed = cf.is_some();
        st.status.cloudflared_path = cf.map(|p| p.display().to_string()).unwrap_or_default();
        st.status.node_installed = node.is_some();
        st.status.server_script_found = script.is_some();
        st.status.cloudflare_logged_in = logged_in;
        st.status.clone()
    }

    pub fn stop_sync(&self) {
        let mut st = self.inner.lock().unwrap();
        kill_child_sync(&mut st.cf_child);
        kill_child_sync(&mut st.mcp_child);
        kill_child_sync(&mut st.login_child);
        st.status.state = "stopped".into();
        st.status.public_url.clear();
        st.status.local_url.clear();
        st.status.login_running = false;
        st.status.note.clear();
        st.status.error.clear();
    }

    pub fn start_login(&self) -> Result<McpTunnelStatus> {
        let cf = find_cloudflared().ok_or_else(|| anyhow!("cloudflared isn't installed yet. Install it first (e.g. `brew install cloudflared` on macOS, `winget install Cloudflare.cloudflared` on Windows, or Cloudflare's package on Linux)."))?;
        {
            let mut st = self.inner.lock().unwrap();
            kill_child_sync(&mut st.login_child);
            let mut cmd = Command::new(&cf);
            cmd.args(["tunnel", "login"]).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
            let mut child = cmd.spawn().context("Could not start `cloudflared tunnel login`")?;
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            st.login_child = Some(child);
            st.status.login_running = true;
            st.status.login_url.clear();
            st.status.error.clear();
            st.status.note = "Complete the Cloudflare login in your browser to enable Permanent Tunnels.".into();

            let inner = self.inner.clone();
            let pump = |pipe: Option<tokio::process::ChildStderr>, inner: Arc<Mutex<Running>>| {
                if let Some(p) = pipe {
                    tokio::spawn(async move {
                        let mut lines = BufReader::new(p).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            if let Some(url) = parse_login_url(&line) {
                                let mut s = inner.lock().unwrap();
                                s.status.login_url = url;
                            }
                        }
                    });
                }
            };
            pump(stderr, inner.clone());
            if let Some(out) = stdout {
                tokio::spawn(async move {
                    let mut lines = BufReader::new(out).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        if let Some(url) = parse_login_url(&line) {
                            let mut s = inner.lock().unwrap();
                            s.status.login_url = url;
                        }
                    }
                });
            }
        }
        Ok(self.status())
    }

    pub async fn start(&self, settings: &crate::profiles::Settings, mode_override: Option<&str>) -> Result<McpTunnelStatus> {
        if !settings.api_enabled {
            bail!("Turn on the local Automation API above and save settings first (the remote MCP server talks to it on 127.0.0.1).");
        }
        let mode = mode_override.unwrap_or(&settings.mcp_tunnel_mode).trim().to_lowercase();
        let mode = if mode == "named" { "named" } else { "quick" };
        if settings.mcp_port == 0 {
            bail!("The MCP port must be a number from 1 to 65535.");
        }
        if settings.mcp_port == settings.api_port {
            bail!("Choose a different port for Remote MCP than the Automation API port ({}).", settings.api_port);
        }
        if settings.mcp_token.len() < 16 {
            bail!("MCP access token is too short (minimum 16 characters). Regenerate it first.");
        }

        let cf = find_cloudflared().ok_or_else(|| anyhow!("cloudflared isn't installed. Install it (`brew install cloudflared` / `winget install Cloudflare.cloudflared` / Linux package) and try again."))?;
        let node = find_node().ok_or_else(|| anyhow!("Node.js 22+ is required to run Masq's MCP server (`scripts/masq-mcp/server.mjs`), and `node` wasn't found in PATH."))?;
        let script = find_server_script().ok_or_else(|| anyhow!("Could not locate `scripts/masq-mcp/server.mjs`."))?;

        let hostname = clean_hostname(&settings.mcp_tunnel_hostname);
        let tunnel_name = settings.mcp_tunnel_name.trim().to_string();
        let tunnel_token = settings.mcp_tunnel_token.trim().to_string();

        if mode == "named" {
            if tunnel_token.is_empty() && tunnel_name.is_empty() {
                bail!("For a Permanent Tunnel, enter either your Cloudflare Zero Trust tunnel token, or a tunnel name (created after `cloudflared tunnel login`).");
            }
            if tunnel_token.is_empty() && !is_cloudflare_logged_in() {
                bail!("Not logged in to Cloudflare yet. Click Login to Cloudflare first (free account), or paste a Zero Trust tunnel token.");
            }
        }

        // Stop any existing tunnel first.
        self.stop_sync();

        let local_url = format!("http://127.0.0.1:{}/mcp", settings.mcp_port);
        let secrets = vec![settings.api_token.clone(), settings.mcp_token.clone(), tunnel_token.clone()];

        // 1. Spawn the local Streamable HTTP MCP server bound strictly to 127.0.0.1.
        let mut mcp_cmd = Command::new(&node);
        mcp_cmd
            .arg(&script)
            .arg("--http")
            .env("MASQ_API_URL", format!("http://127.0.0.1:{}", settings.api_port))
            .env("MASQ_API_TOKEN", &settings.api_token)
            .env("MCP_HOST", "127.0.0.1")
            .env("MCP_PORT", settings.mcp_port.to_string())
            .env("MCP_AUTH_TOKEN", &settings.mcp_token)
            .env("MCP_READ_ONLY", if settings.mcp_read_only { "1" } else { "0" })
            .env("MCP_TRUST_PROXY", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut mcp_child = mcp_cmd.spawn().context("Could not start Masq MCP HTTP server")?;
        let mcp_err = mcp_child.stderr.take();

        // 2. Spawn cloudflared (Quick = no login, Named = free login or Zero Trust token).
        let mut cf_cmd = Command::new(&cf);
        cf_cmd.arg("tunnel").arg("--no-autoupdate");
        if mode == "quick" {
            cf_cmd.args(["--url", &format!("http://127.0.0.1:{}", settings.mcp_port)]);
        } else if !tunnel_token.is_empty() {
            // Pass Zero Trust token via env var instead of CLI argv so it isn't exposed in process listings.
            cf_cmd.arg("run").env("TUNNEL_TOKEN", &tunnel_token);
        } else {
            cf_cmd.args(["run", "--url", &format!("http://127.0.0.1:{}", settings.mcp_port), &tunnel_name]);
        }
        cf_cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut cf_child = match cf_cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = mcp_child.start_kill();
                return Err(anyhow!("Could not start cloudflared: {e}"));
            }
        };
        let cf_out = cf_child.stdout.take();
        let cf_err = cf_child.stderr.take();

        let initial_url = if mode == "named" && !hostname.is_empty() {
            format!("https://{hostname}/mcp")
        } else {
            String::new()
        };
        {
            let mut st = self.inner.lock().unwrap();
            st.mcp_child = Some(mcp_child);
            st.cf_child = Some(cf_child);
            st.status.state = "starting".into();
            st.status.mode = mode.into();
            st.status.local_url = local_url;
            st.status.public_url = initial_url;
            st.status.read_only = settings.mcp_read_only;
            st.status.error.clear();
            st.status.note = if mode == "quick" {
                "Starting temporary Cloudflare Quick Tunnel (no login required)…".into()
            } else {
                "Connecting permanent Cloudflare Tunnel…".into()
            };
        }

        // Monitor MCP stderr for startup/errors.
        if let Some(err) = mcp_err {
            let inner = self.inner.clone();
            let secs = secrets.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let clean = redact(&line, &secs);
                    let low = clean.to_lowercase();
                    if low.contains("eaddrinuse") || low.contains("refusing") || low.contains("invalid") || low.contains("error") {
                        let mut st = inner.lock().unwrap();
                        if st.status.error.is_empty() {
                            st.status.error = clean.chars().take(300).collect();
                        }
                    }
                }
            });
        }

        // Monitor cloudflared stdout/stderr for the assigned URL & connection registration.
        let handle_cf_line = |line: &str, inner: &Arc<Mutex<Running>>, secs: &[String], mode: &str, hostname: &str| {
            let clean = redact(line, secs);
            let mut st = inner.lock().unwrap();
            if mode == "quick" {
                if let Some(base) = parse_trycloudflare_url(&clean) {
                    st.status.public_url = format!("{base}/mcp");
                    st.status.state = "live".into();
                    st.status.note = "Temporary URL active (no login). URL changes when restarted; Bearer token protects /mcp.".into();
                    return;
                }
            }
            let low = clean.to_lowercase();
            if low.contains("registered tunnel connection") {
                st.status.state = "live".into();
                if mode == "named" {
                    st.status.note = if !hostname.is_empty() {
                        "Permanent Cloudflare Tunnel connected.".into()
                    } else {
                        "Permanent tunnel connected. Enter your configured hostname above to copy the full /mcp URL.".into()
                    };
                }
            } else if low.contains(" err ") || low.contains("failed to ") || low.contains("tunnel not found") || low.contains("unauthorized") {
                if st.status.state != "live" {
                    st.status.error = clean.chars().take(300).collect();
                }
            }
        };

        if let Some(err) = cf_err {
            let inner = self.inner.clone();
            let secs = secrets.clone();
            let mode_s = mode.to_string();
            let host_s = hostname.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    handle_cf_line(&line, &inner, &secs, &mode_s, &host_s);
                }
            });
        }
        if let Some(out) = cf_out {
            let inner = self.inner.clone();
            let secs = secrets;
            let mode_s = mode.to_string();
            let host_s = hostname;
            tokio::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    handle_cf_line(&line, &inner, &secs, &mode_s, &host_s);
                }
            });
        }

        // Wait briefly so quick failures or instant URLs surface in the first response.
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        Ok(self.status())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quick_tunnel_url_and_cleans_hostnames() {
        let line = "2026-12-30T14:12:00Z INF |  https://quiet-river-42.trycloudflare.com  |";
        assert_eq!(parse_trycloudflare_url(line).as_deref(), Some("https://quiet-river-42.trycloudflare.com"));
        assert_eq!(parse_trycloudflare_url("https://trycloudflare.com/"), None);
        assert_eq!(clean_hostname("https://MCP.Example.COM/mcp/"), "mcp.example.com");
        assert_eq!(clean_hostname("mcp.example.com."), "mcp.example.com");
    }

    #[test]
    fn redacts_secrets_from_log_lines() {
        let got = redact("error connecting with secret123 and tok456", &["secret123".into(), "tok456".into()]);
        assert!(!got.contains("secret123") && !got.contains("tok456"));
    }
}
