//! Remote MCP over the internet via Cloudflare Tunnels (no router port forwarding):
//!   - Temporary Quick Tunnel (`mode = "quick"`): NO login or Cloudflare account needed; spawns
//!     `cloudflared tunnel --url http://127.0.0.1:<mcp_port>` and parses `https://<random>.trycloudflare.com`.
//!   - Permanent Named Tunnel (`mode = "named"`): free Cloudflare login (`cloudflared tunnel login` →
//!     `~/.cloudflared/cert.pem`) or a Zero Trust dashboard tunnel token, exposing a fixed `https://<host>/mcp`.
//!
//! When the Automation API is enabled in Settings (or when starting a tunnel), Masq automatically downloads any
//! missing `cloudflared` or Node.js 22+ binaries directly from their official release servers into
//! `<data>/Masq/tools/` with SHA-256 verification. It never uses Homebrew on macOS and never requires admin/sudo.
//!
//! In both modes, the local Streamable HTTP MCP server (`scripts/masq-mcp/server.mjs --http`) binds strictly
//! to 127.0.0.1 and enforces a dedicated Bearer `mcp_token` (constant-time comparison, rate limiting, optional
//! read-only tool filtering). Secrets are never written into status messages or logs.
use anyhow::{anyhow, bail, Context, Result};
use flate2::read::GzDecoder;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tar::Archive;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

const CLOUDFLARED_API_URL: &str = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest";
const CLOUDFLARED_DOWNLOAD_PREFIX: &str = "https://github.com/cloudflare/cloudflared/releases/download/";
const NODE_DIST_BASE: &str = "https://nodejs.org/dist/latest-v22.x";
const MIN_NODE_MAJOR: u32 = 22;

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
    pub node_version: String,
    pub server_script_found: bool,
    pub installing_deps: bool,
    pub install_note: String,
    pub install_error: String,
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
    install_lock: Arc<tokio::sync::Mutex<()>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NodeAsset {
    TarGz { suffix: &'static str },
    RawExe { rel_path: &'static str },
}

fn is_executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn managed_cloudflared_path(tools_dir: &Path) -> PathBuf {
    let exe = if cfg!(windows) { "cloudflared.exe" } else { "cloudflared" };
    tools_dir.join("cloudflared").join(exe)
}

fn managed_node_path(tools_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        tools_dir.join("node").join("node.exe")
    } else {
        tools_dir.join("node").join("bin").join("node")
    }
}

/// Checks `PATH`, common install locations, and Masq's managed tools directory so GUI launches find binaries
/// regardless of shell PATH inheritance or package managers.
fn find_bin_candidates(name: &str, extra: &[&str], managed: Option<PathBuf>) -> Vec<PathBuf> {
    let exe_name = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let mut out = Vec::new();
    if let Some(m) = managed {
        if is_executable_file(&m) {
            out.push(m);
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let p = dir.join(&exe_name);
            if is_executable_file(&p) && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    for cand in extra {
        let p = PathBuf::from(cand);
        if is_executable_file(&p) && !out.contains(&p) {
            out.push(p);
        }
    }
    if cfg!(windows) {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let p = PathBuf::from(local).join(name).join(&exe_name);
            if is_executable_file(&p) && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

fn find_cloudflared(tools_dir: &Path) -> Option<PathBuf> {
    find_bin_candidates(
        "cloudflared",
        &[
            "/opt/homebrew/bin/cloudflared",
            "/usr/local/bin/cloudflared",
            "/usr/bin/cloudflared",
            r"C:\Program Files\cloudflared\cloudflared.exe",
            r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
        ],
        Some(managed_cloudflared_path(tools_dir)),
    )
    .into_iter()
    .next()
}

fn parse_node_major(version_output: &str) -> Option<u32> {
    let trimmed = version_output.trim();
    let rest = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let major = rest.split('.').next()?;
    major.parse::<u32>().ok()
}

type NodeCacheKey = (PathBuf, u64, Option<SystemTime>);

fn probe_node_version(path: &Path) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<NodeCacheKey, Option<String>>>> = OnceLock::new();
    let meta = std::fs::metadata(path).ok()?;
    let key = (path.to_path_buf(), meta.len(), meta.modified().ok());
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(hit) = cache.lock().unwrap().get(&key).cloned() {
        return hit;
    }
    let mut cmd = std::process::Command::new(path);
    cmd.arg("-v").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let ver = cmd
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());
    cache.lock().unwrap().insert(key, ver.clone());
    ver
}

/// Returns `(usable_v22_plus_path, display_version)`. If only an older Node (< 22) is installed, returns
/// `(None, "v18.x (need 22+)")` so the auto-installer fetches a managed Node.js 22 LTS alongside it.
fn find_node(tools_dir: &Path) -> (Option<PathBuf>, String) {
    let candidates = find_bin_candidates(
        "node",
        &[
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            r"C:\Program Files\nodejs\node.exe",
        ],
        Some(managed_node_path(tools_dir)),
    );
    let mut oldest_seen = String::new();
    for cand in candidates {
        if let Some(ver) = probe_node_version(&cand) {
            if parse_node_major(&ver).is_some_and(|m| m >= MIN_NODE_MAJOR) {
                return (Some(cand), ver);
            }
            if oldest_seen.is_empty() {
                oldest_seen = format!("{ver} (need {MIN_NODE_MAJOR}+)");
            }
        }
    }
    (None, oldest_seen)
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
        Path::new("../lib/Masq/masq-mcp/server.mjs"),
        Path::new("../lib/masq/masq-mcp/server.mjs"),
        Path::new("../share/masq/masq-mcp/server.mjs"),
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

fn cloudflared_asset_name(os: &str, arch: &str) -> Result<(&'static str, bool)> {
    match (os, arch) {
        ("macos", "aarch64") => Ok(("cloudflared-darwin-arm64.tgz", true)),
        ("macos", "x86_64") => Ok(("cloudflared-darwin-amd64.tgz", true)),
        ("linux", "x86_64") => Ok(("cloudflared-linux-amd64", false)),
        ("linux", "aarch64") => Ok(("cloudflared-linux-arm64", false)),
        ("linux", "arm") => Ok(("cloudflared-linux-arm", false)),
        ("linux", "x86") => Ok(("cloudflared-linux-386", false)),
        ("windows", "x86_64" | "aarch64") => Ok(("cloudflared-windows-amd64.exe", false)),
        ("windows", "x86") => Ok(("cloudflared-windows-386.exe", false)),
        _ => bail!("Automatic cloudflared download isn't available for {os}/{arch}."),
    }
}

fn node_asset_spec(os: &str, arch: &str) -> Result<NodeAsset> {
    match (os, arch) {
        ("macos", "aarch64") => Ok(NodeAsset::TarGz { suffix: "darwin-arm64.tar.gz" }),
        ("macos", "x86_64") => Ok(NodeAsset::TarGz { suffix: "darwin-x64.tar.gz" }),
        ("linux", "x86_64") => Ok(NodeAsset::TarGz { suffix: "linux-x64.tar.gz" }),
        ("linux", "aarch64") => Ok(NodeAsset::TarGz { suffix: "linux-arm64.tar.gz" }),
        ("linux", "arm") => Ok(NodeAsset::TarGz { suffix: "linux-armv7l.tar.gz" }),
        ("windows", "x86_64") => Ok(NodeAsset::RawExe { rel_path: "win-x64/node.exe" }),
        ("windows", "aarch64") => Ok(NodeAsset::RawExe { rel_path: "win-arm64/node.exe" }),
        ("windows", "x86") => Ok(NodeAsset::RawExe { rel_path: "win-x86/node.exe" }),
        _ => bail!("Automatic Node.js 22 download isn't available for {os}/{arch}."),
    }
}

fn parse_node_shasum(shasums: &str, spec: NodeAsset) -> Option<(String, String)> {
    for line in shasums.lines() {
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else { continue };
        let Some(file) = parts.next() else { continue };
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let matches = match spec {
            NodeAsset::TarGz { suffix } => file.starts_with("node-v22.") && file.ends_with(&format!("-{suffix}")),
            NodeAsset::RawExe { rel_path } => file == rel_path,
        };
        if matches {
            return Some((file.to_string(), hash.to_lowercase()));
        }
    }
    None
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn verify_sha256(bytes: &[u8], expected_hex: &str, label: &str) -> Result<()> {
    let actual = sha256_hex(bytes);
    if !actual.eq_ignore_ascii_case(expected_hex) {
        bail!("SHA-256 verification failed for {label} (expected {expected_hex}, got {actual}).");
    }
    Ok(())
}

fn extract_tar_gz_entry<F>(tar_gz_bytes: &[u8], matcher: F, label: &str) -> Result<Vec<u8>>
where
    F: Fn(&Path) -> bool,
{
    let gz = GzDecoder::new(tar_gz_bytes);
    let mut archive = Archive::new(gz);
    for entry in archive.entries().with_context(|| format!("Could not read {label} archive"))? {
        let mut entry = entry.with_context(|| format!("Corrupt entry in {label} archive"))?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path().with_context(|| format!("Invalid path in {label} archive"))?;
        if matcher(&path) {
            let mut out = Vec::new();
            entry.read_to_end(&mut out).with_context(|| format!("Could not extract {label}"))?;
            return Ok(out);
        }
    }
    bail!("Expected binary not found inside {label} archive.")
}

fn matches_node_bin(path: &Path) -> bool {
    let parts: Vec<&OsStr> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s),
            Component::CurDir => None,
            _ => Some(OsStr::new("\0")),
        })
        .collect();
    parts.len() == 3 && parts[0] != OsStr::new("\0") && parts[1] == OsStr::new("bin") && parts[2] == OsStr::new("node")
}

fn write_atomic_executable(dest: &Path, bytes: &[u8]) -> Result<()> {
    let parent = dest.parent().ok_or_else(|| anyhow!("Invalid destination path: {}", dest.display()))?;
    std::fs::create_dir_all(parent).with_context(|| format!("Could not create {}", parent.display()))?;
    let part = parent.join(format!(
        ".{}.part",
        dest.file_name().and_then(OsStr::to_str).unwrap_or("bin")
    ));
    let write_res = (|| -> Result<()> {
        std::fs::write(&part, bytes).with_context(|| format!("Could not write {}", part.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o755))
                .with_context(|| format!("Could not mark {} executable", part.display()))?;
        }
        #[cfg(windows)]
        if dest.exists() {
            let _ = std::fs::remove_file(dest);
        }
        std::fs::rename(&part, dest).with_context(|| format!("Could not install {}", dest.display()))?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    write_res
}

fn download_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("Masq/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .context("Could not initialize HTTPS downloader")
}

async fn install_cloudflared(tools_dir: &Path, inner: &Arc<Mutex<Running>>) -> Result<PathBuf> {
    let (asset_name, is_tgz) = cloudflared_asset_name(std::env::consts::OS, std::env::consts::ARCH)?;
    {
        let mut st = inner.lock().unwrap();
        st.status.install_note = "Checking latest official cloudflared release…".into();
    }
    let http = download_client()?;
    let release: Value = http
        .get(CLOUDFLARED_API_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("Could not reach GitHub Releases for cloudflared")?
        .error_for_status()
        .context("GitHub Releases returned an error for cloudflared")?
        .json()
        .await
        .context("Could not parse cloudflared release metadata")?;

    let tag = release["tag_name"].as_str().unwrap_or("latest");
    let asset = release["assets"]
        .as_array()
        .and_then(|arr| arr.iter().find(|a| a["name"].as_str() == Some(asset_name)))
        .ok_or_else(|| anyhow!("cloudflared release {tag} did not include {asset_name}."))?;
    let url = asset["browser_download_url"]
        .as_str()
        .filter(|u| u.starts_with(CLOUDFLARED_DOWNLOAD_PREFIX))
        .ok_or_else(|| anyhow!("Unexpected cloudflared download URL for {asset_name}."))?;
    let expected_sha256 = asset["digest"]
        .as_str()
        .and_then(|d| d.strip_prefix("sha256:"))
        .map(str::to_string);

    {
        let mut st = inner.lock().unwrap();
        st.status.install_note = format!("Downloading cloudflared ({tag})…");
    }
    let bytes = http
        .get(url)
        .send()
        .await
        .with_context(|| format!("Could not download {asset_name}"))?
        .error_for_status()
        .with_context(|| format!("Download failed for {asset_name}"))?
        .bytes()
        .await
        .with_context(|| format!("Interrupted while downloading {asset_name}"))?;

    if let Some(expected) = expected_sha256.as_deref() {
        verify_sha256(&bytes, expected, asset_name)?;
    }

    let bin = if is_tgz {
        {
            let mut st = inner.lock().unwrap();
            st.status.install_note = format!("Extracting cloudflared ({tag})…");
        }
        let raw = bytes.to_vec();
        tokio::task::spawn_blocking(move || {
            extract_tar_gz_entry(
                &raw,
                |p| p.file_name() == Some(OsStr::new("cloudflared")),
                "cloudflared",
            )
        })
        .await
        .context("cloudflared extraction task failed")??
    } else {
        bytes.to_vec()
    };

    let dest = managed_cloudflared_path(tools_dir);
    let dest_write = dest.clone();
    tokio::task::spawn_blocking(move || write_atomic_executable(&dest_write, &bin))
        .await
        .context("cloudflared install task failed")??;
    Ok(dest)
}

async fn install_node(tools_dir: &Path, inner: &Arc<Mutex<Running>>) -> Result<PathBuf> {
    let spec = node_asset_spec(std::env::consts::OS, std::env::consts::ARCH)?;
    {
        let mut st = inner.lock().unwrap();
        st.status.install_note = "Checking latest official Node.js 22 release…".into();
    }
    let http = download_client()?;
    let shasums = http
        .get(format!("{NODE_DIST_BASE}/SHASUMS256.txt"))
        .send()
        .await
        .context("Could not reach nodejs.org for Node.js 22 checksums")?
        .error_for_status()
        .context("nodejs.org returned an error for SHASUMS256.txt")?
        .text()
        .await
        .context("Could not read Node.js 22 checksums")?;

    let (filename, expected_sha256) = parse_node_shasum(&shasums, spec)
        .ok_or_else(|| anyhow!("Could not find a matching Node.js 22 download for {}/{}.", std::env::consts::OS, std::env::consts::ARCH))?;

    let label = filename
        .strip_prefix("node-")
        .and_then(|s| s.split('-').next())
        .filter(|s| s.starts_with('v'))
        .unwrap_or("22");
    {
        let mut st = inner.lock().unwrap();
        st.status.install_note = format!("Downloading Node.js ({label})…");
    }
    let bytes = http
        .get(format!("{NODE_DIST_BASE}/{filename}"))
        .send()
        .await
        .with_context(|| format!("Could not download {filename}"))?
        .error_for_status()
        .with_context(|| format!("Download failed for {filename}"))?
        .bytes()
        .await
        .with_context(|| format!("Interrupted while downloading {filename}"))?;

    verify_sha256(&bytes, &expected_sha256, &filename)?;

    let bin = match spec {
        NodeAsset::TarGz { .. } => {
            {
                let mut st = inner.lock().unwrap();
                st.status.install_note = format!("Extracting Node.js ({label})…");
            }
            let raw = bytes.to_vec();
            tokio::task::spawn_blocking(move || extract_tar_gz_entry(&raw, matches_node_bin, "Node.js 22"))
                .await
                .context("Node.js extraction task failed")??
        }
        NodeAsset::RawExe { .. } => bytes.to_vec(),
    };

    let dest = managed_node_path(tools_dir);
    let dest_write = dest.clone();
    tokio::task::spawn_blocking(move || write_atomic_executable(&dest_write, &bin))
        .await
        .context("Node.js install task failed")??;
    Ok(dest)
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
    pub fn deps_ready(&self, tools_dir: &Path) -> bool {
        find_cloudflared(tools_dir).is_some() && find_node(tools_dir).0.is_some()
    }

    pub fn status(&self, tools_dir: &Path) -> McpTunnelStatus {
        let cf = find_cloudflared(tools_dir);
        let (node, node_version) = find_node(tools_dir);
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
        st.status.node_version = node_version;
        st.status.server_script_found = script.is_some();
        st.status.cloudflare_logged_in = logged_in;
        st.status.clone()
    }

    pub fn spawn_ensure_deps(&self, tools_dir: PathBuf) {
        if self.deps_ready(&tools_dir) {
            return;
        }
        {
            let st = self.inner.lock().unwrap();
            if st.status.installing_deps {
                return;
            }
        }
        let me = self.clone();
        tokio::spawn(async move {
            let _ = me.ensure_deps(&tools_dir).await;
        });
    }

    pub async fn ensure_deps(&self, tools_dir: &Path) -> Result<McpTunnelStatus> {
        let _guard = self.install_lock.lock().await;
        let need_cf = find_cloudflared(tools_dir).is_none();
        let need_node = find_node(tools_dir).0.is_none();
        if !need_cf && !need_node {
            let mut st = self.inner.lock().unwrap();
            st.status.installing_deps = false;
            st.status.install_error.clear();
            st.status.install_note.clear();
            drop(st);
            return Ok(self.status(tools_dir));
        }

        {
            let mut st = self.inner.lock().unwrap();
            st.status.installing_deps = true;
            st.status.install_error.clear();
            st.status.install_note = "Preparing Remote MCP requirements…".into();
        }

        let res: Result<()> = async {
            if need_cf {
                install_cloudflared(tools_dir, &self.inner).await?;
            }
            if need_node {
                install_node(tools_dir, &self.inner).await?;
            }
            Ok(())
        }
        .await;

        {
            let mut st = self.inner.lock().unwrap();
            st.status.installing_deps = false;
            match &res {
                Ok(()) => {
                    st.status.install_error.clear();
                    st.status.install_note = "Remote MCP requirements installed.".into();
                }
                Err(e) => {
                    st.status.install_note.clear();
                    st.status.install_error = format!("{e:#}");
                }
            }
        }
        res?;
        Ok(self.status(tools_dir))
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

    pub fn start_login(&self, tools_dir: &Path) -> Result<McpTunnelStatus> {
        let cf = find_cloudflared(tools_dir).ok_or_else(|| anyhow!("cloudflared isn't installed yet. Wait for automatic installation to finish or click Install Requirements."))?;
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
        Ok(self.status(tools_dir))
    }

    pub async fn start(&self, settings: &crate::profiles::Settings, tools_dir: &Path, mode_override: Option<&str>) -> Result<McpTunnelStatus> {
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

        let script = find_server_script().ok_or_else(|| anyhow!("Could not locate the bundled MCP server (`masq-mcp/server.mjs`). Reinstall Masq or run from the source repo."))?;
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

        if !self.deps_ready(tools_dir) {
            self.ensure_deps(tools_dir).await?;
        }
        let cf = find_cloudflared(tools_dir).ok_or_else(|| anyhow!("cloudflared could not be installed automatically. Check your internet connection and click Install Requirements."))?;
        let (node, _) = find_node(tools_dir);
        let node = node.ok_or_else(|| anyhow!("Node.js 22+ could not be installed automatically. Check your internet connection and click Install Requirements."))?;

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
            .env("MCP_TRUST_PROXY", "1");
        if mode == "named" && !hostname.is_empty() {
            mcp_cmd.env("MCP_PUBLIC_URL", format!("https://{hostname}/mcp"));
        }
        mcp_cmd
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
                    st.status.note = "Temporary URL active (no login). URL changes when restarted; Bearer token & OAuth 2.1 protect /mcp.".into();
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
        Ok(self.status(tools_dir))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use tar::Builder;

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

    #[test]
    fn selects_direct_assets_without_brew() {
        assert_eq!(cloudflared_asset_name("macos", "aarch64").unwrap(), ("cloudflared-darwin-arm64.tgz", true));
        assert_eq!(cloudflared_asset_name("macos", "x86_64").unwrap(), ("cloudflared-darwin-amd64.tgz", true));
        assert_eq!(cloudflared_asset_name("linux", "x86_64").unwrap(), ("cloudflared-linux-amd64", false));
        assert_eq!(cloudflared_asset_name("linux", "aarch64").unwrap(), ("cloudflared-linux-arm64", false));
        assert_eq!(cloudflared_asset_name("windows", "x86_64").unwrap(), ("cloudflared-windows-amd64.exe", false));
        assert_eq!(cloudflared_asset_name("windows", "aarch64").unwrap(), ("cloudflared-windows-amd64.exe", false));

        assert_eq!(node_asset_spec("macos", "aarch64").unwrap(), NodeAsset::TarGz { suffix: "darwin-arm64.tar.gz" });
        assert_eq!(node_asset_spec("macos", "x86_64").unwrap(), NodeAsset::TarGz { suffix: "darwin-x64.tar.gz" });
        assert_eq!(node_asset_spec("linux", "x86_64").unwrap(), NodeAsset::TarGz { suffix: "linux-x64.tar.gz" });
        assert_eq!(node_asset_spec("windows", "x86_64").unwrap(), NodeAsset::RawExe { rel_path: "win-x64/node.exe" });
        assert_eq!(node_asset_spec("windows", "aarch64").unwrap(), NodeAsset::RawExe { rel_path: "win-arm64/node.exe" });
    }

    #[test]
    fn parses_node_shasums_and_versions() {
        let sample = "\
3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b  node-v22.24.0-darwin-arm64.tar.gz
041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463  node-v22.24.0-linux-x64.tar.gz
f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825  win-x64/node.exe
";
        assert_eq!(
            parse_node_shasum(sample, NodeAsset::TarGz { suffix: "darwin-arm64.tar.gz" }),
            Some((
                "node-v22.24.0-darwin-arm64.tar.gz".into(),
                "3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b".into(),
            ))
        );
        assert_eq!(
            parse_node_shasum(sample, NodeAsset::RawExe { rel_path: "win-x64/node.exe" }),
            Some((
                "win-x64/node.exe".into(),
                "f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825".into(),
            ))
        );
        assert_eq!(parse_node_shasum(sample, NodeAsset::TarGz { suffix: "freebsd-x64.tar.gz" }), None);
        assert_eq!(parse_node_major("v22.24.0\n"), Some(22));
        assert_eq!(parse_node_major("v20.19.0"), Some(20));
        assert_eq!(parse_node_major("unknown"), None);
    }

    #[test]
    fn verifies_sha256_and_extracts_archives_atomically() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(verify_sha256(b"abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "test").is_ok());
        assert!(verify_sha256(b"xyz", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "test").is_err());

        let make_tgz = |entry_path: &str, data: &[u8]| -> Vec<u8> {
            let enc = GzEncoder::new(Vec::new(), Compression::default());
            let mut tar = Builder::new(enc);
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar.append_data(&mut header, entry_path, data).unwrap();
            tar.into_inner().unwrap().finish().unwrap()
        };

        let cf_tgz = make_tgz("cloudflared", b"fake-cf");
        let cf_got = extract_tar_gz_entry(&cf_tgz, |p| p.file_name() == Some(OsStr::new("cloudflared")), "cloudflared").unwrap();
        assert_eq!(cf_got, b"fake-cf");

        let node_tgz = make_tgz("./node-v22.24.0-darwin-arm64/bin/node", b"fake-node");
        let node_got = extract_tar_gz_entry(&node_tgz, matches_node_bin, "Node.js 22").unwrap();
        assert_eq!(node_got, b"fake-node");

        let bad_tgz = make_tgz("node-v22.24.0-darwin-arm64/share/doc/node", b"not-a-bin");
        assert!(extract_tar_gz_entry(&bad_tgz, matches_node_bin, "Node.js 22").is_err());

        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("node/bin/node");
        write_atomic_executable(&dest, b"#!/bin/sh\necho ok\n").unwrap();
        assert!(is_executable_file(&dest));
        assert!(!dest.parent().unwrap().join(".node.part").exists());
    }

    #[test]
    fn locates_repo_server_script() {
        assert!(find_server_script().is_some());
    }
}
