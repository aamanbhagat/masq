//! Ollama on this computer, switched on and off from Settings → AI. Ollama frees a model's memory by itself 5 minutes
//! after its last question; Off stops the server too (and, for a Homebrew service, its start at login), so nothing of
//! it runs until On. Masq starts and stops it the way it was installed:
//!   brew    `brew services start|stop ollama` (Mac, Linux with Homebrew)
//!   app     the Ollama app: opened, or quit (Mac, Windows)
//!   systemd the Linux install script's system service, through `pkexec` (asks for the password)
//!   cli     only the `ollama` program: `ollama serve` started on its own, or stopped
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::profiles::Settings;

const DEFAULT: &str = "http://localhost:11434";

/// Where Ollama answers: the first Ollama AI in Settings → AI at an address on this computer, without its "/v1".
/// None when every Ollama AI is on another computer (that one isn't Masq's to switch).
pub fn address(s: &Settings) -> Option<String> {
    let ours: Vec<&str> = s.ai_connections.iter().filter(|c| c.provider == "ollama").map(|c| c.base_url.trim()).collect();
    if ours.is_empty() {
        return Some(DEFAULT.into());
    }
    ours.into_iter().find(|u| is_local(u)).map(|u| {
        let u = u.trim_end_matches('/');
        u.strip_suffix("/v1").unwrap_or(u).to_string()
    })
}

fn is_local(url: &str) -> bool {
    let rest = url.split("://").nth(1).unwrap_or(url);
    let host = rest.split(['/', '?']).next().unwrap_or("");
    let host = if host.starts_with('[') { host.split(']').next().unwrap_or("").trim_start_matches('[') } else { host.rsplit_once(':').map_or(host, |(h, _)| h) };
    matches!(host, "localhost" | "::1" | "0.0.0.0") || host.starts_with("127.")
}

#[derive(Debug, Clone, PartialEq)]
enum How {
    Brew(PathBuf),
    App(PathBuf),
    Systemd,
    Cli(PathBuf),
}

impl How {
    fn name(&self) -> &'static str {
        match self {
            How::Brew(_) => "brew",
            How::App(_) => "app",
            How::Systemd => "systemd",
            How::Cli(_) => "cli",
        }
    }
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_default()
}

fn first(paths: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    paths.into_iter().find(|p| p.exists())
}

/// How Ollama is installed here. A Homebrew service that is set up wins over the app (it is what runs at login).
fn how() -> Option<How> {
    let h = home();
    let brew = first(["/opt/homebrew/bin/brew", "/usr/local/bin/brew", "/home/linuxbrew/.linuxbrew/bin/brew"].map(PathBuf::from))
        .filter(|b| b.parent().and_then(Path::parent).is_some_and(|prefix| prefix.join("opt/ollama/bin/ollama").exists()));
    let service = ["homebrew.mxcl.ollama.plist", "sh.brew.ollama.plist"].iter().any(|f| h.join("Library/LaunchAgents").join(f).exists());
    let app = if cfg!(windows) {
        first([dirs::data_local_dir().unwrap_or_default().join("Programs/Ollama/ollama app.exe")])
    } else if cfg!(target_os = "macos") {
        first([PathBuf::from("/Applications/Ollama.app"), h.join("Applications/Ollama.app")])
    } else {
        None
    };
    if let Some(b) = &brew {
        if service || app.is_none() {
            return Some(How::Brew(b.clone()));
        }
    }
    if let Some(a) = app {
        return Some(How::App(a));
    }
    if cfg!(target_os = "linux") && first(["/etc/systemd/system/ollama.service", "/usr/lib/systemd/system/ollama.service", "/lib/systemd/system/ollama.service"].map(PathBuf::from)).is_some() {
        return Some(How::Systemd);
    }
    let exe = if cfg!(windows) { "ollama.exe" } else { "ollama" };
    let mut places = vec![PathBuf::from("/usr/local/bin"), PathBuf::from("/usr/bin"), PathBuf::from("/opt/homebrew/bin"), h.join(".local/bin")];
    if cfg!(windows) {
        places.insert(0, dirs::data_local_dir().unwrap_or_default().join("Programs/Ollama"));
    }
    places.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()));
    first(places.into_iter().map(|d| d.join(exe))).map(How::Cli)
}

fn http(limit: Duration) -> reqwest::Client {
    reqwest::Client::builder().timeout(limit).no_proxy().build().unwrap_or_default()
}

/// Its version when it answers at `base`.
async fn version(base: &str) -> Option<String> {
    let r = http(Duration::from_millis(1500)).get(format!("{base}/api/version")).send().await.ok()?;
    let v: Value = r.json().await.ok()?;
    Some(v["version"].as_str().unwrap_or("").to_string())
}

/// What Settings → AI shows: {"address", "installed", "how", "on", "version", "loaded": [{"name", "bytes"}],
/// "at_login" (a Homebrew service only)}; "remote": true when its Ollama is on another computer.
pub async fn state(s: &Settings) -> Value {
    let Some(base) = address(s) else {
        return json!({ "remote": true, "installed": false, "on": false });
    };
    let how = how();
    let on = version(&base).await;
    let mut loaded = vec![];
    if on.is_some() {
        if let Ok(r) = http(Duration::from_secs(2)).get(format!("{base}/api/ps")).send().await {
            let v: Value = r.json().await.unwrap_or(Value::Null);
            for m in v["models"].as_array().into_iter().flatten() {
                loaded.push(json!({ "name": m["name"], "bytes": m["size"].as_u64().unwrap_or(0) }));
            }
        }
    }
    let at_login = matches!(how, Some(How::Brew(_))).then(|| {
        ["homebrew.mxcl.ollama.plist", "sh.brew.ollama.plist"].iter().any(|f| home().join("Library/LaunchAgents").join(f).exists())
    });
    json!({
        "address": base, "installed": how.is_some() || on.is_some(), "how": how.as_ref().map(How::name),
        "on": on.is_some(), "version": on, "loaded": loaded, "at_login": at_login,
    })
}

async fn run(program: &Path, args: &[&str]) -> Result<()> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).env("HOMEBREW_NO_AUTO_UPDATE", "1").stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(Duration::from_secs(90), cmd.output()).await
        .map_err(|_| anyhow!("{} didn't finish within 90 seconds.", program.display()))??;
    if !out.status.success() {
        let said = String::from_utf8_lossy(&out.stderr).trim().lines().last().unwrap_or("").to_string();
        bail!("{} {} failed{}", program.file_name().unwrap_or_default().to_string_lossy(), args.join(" "),
              if said.is_empty() { ".".to_string() } else { format!(": {said}") });
    }
    Ok(())
}

/// `ollama serve` on its own, outliving Masq (it is the person's program, not a part of Masq).
fn serve(exe: &Path) -> Result<()> {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("serve").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000 | 0x0000_0008); // CREATE_NO_WINDOW | DETACHED_PROCESS
    }
    cmd.spawn().map_err(|e| anyhow!("Couldn't start {}: {e}", exe.display()))?;
    Ok(())
}

/// Every Ollama process: the server and the models it has loaded.
async fn stop_all() -> Result<()> {
    if cfg!(windows) {
        let tk = PathBuf::from("taskkill");
        let _ = run(&tk, &["/IM", "ollama app.exe", "/T", "/F"]).await;
        let _ = run(&tk, &["/IM", "ollama.exe", "/T", "/F"]).await;
    } else {
        let _ = run(Path::new("pkill"), &["-x", "ollama"]).await; // none left: pkill says so with a failure
    }
    Ok(())
}

/// Turns Ollama on or off and waits until it answers (or stops answering): the new state, as `state` gives it.
pub async fn set(s: &Settings, on: bool) -> Result<Value> {
    let Some(base) = address(s) else {
        bail!("Your Ollama AI is on another computer. Turn it on or off there.");
    };
    let how = how();
    let running = version(&base).await.is_some();
    if running != on {
        match (&how, on) {
            (None, _) if on => bail!("Ollama isn't installed on this computer. Get it from ollama.com (or `brew install ollama` on a Mac)."),
            (None, _) => stop_all().await?,
            (Some(How::Brew(brew)), _) => {
                run(brew, &["services", if on { "start" } else { "stop" }, "ollama"]).await?;
                if !on {
                    stop_all().await?; // an `ollama serve` started by hand besides the service
                }
            }
            (Some(How::App(app)), true) => {
                if cfg!(target_os = "macos") {
                    run(Path::new("/usr/bin/open"), &["-g", "-a", &app.to_string_lossy()]).await?;
                } else {
                    serve_app(app)?;
                }
            }
            (Some(How::App(_)), false) => {
                if cfg!(target_os = "macos") {
                    let _ = run(Path::new("/usr/bin/osascript"), &["-e", "quit app \"Ollama\""]).await;
                    wait(&base, false, Duration::from_secs(5)).await;
                }
                stop_all().await?;
            }
            (Some(How::Systemd), _) => {
                run(Path::new("pkexec"), &["systemctl", if on { "start" } else { "stop" }, "ollama"]).await.map_err(|e| {
                    anyhow!("{e} Ollama runs as a system service here: `sudo systemctl {} ollama` does it too.", if on { "start" } else { "stop" })
                })?;
            }
            (Some(How::Cli(exe)), true) => serve(exe)?,
            (Some(How::Cli(_)), false) => stop_all().await?,
        }
        if !wait(&base, on, Duration::from_secs(if on { 30 } else { 15 })).await {
            bail!(if on { "Ollama didn't start answering within 30 seconds. Try the Ollama app, or `ollama serve` in a terminal." }
                  else { "Ollama is still answering. Quit it from its menu-bar icon, or stop `ollama serve`." });
        }
    }
    Ok(state(s).await)
}

fn serve_app(app: &Path) -> Result<()> {
    let mut cmd = std::process::Command::new(app);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0000_0008); // DETACHED_PROCESS
    }
    cmd.spawn().map_err(|e| anyhow!("Couldn't open the Ollama app: {e}"))?;
    Ok(())
}

/// True once Ollama's answering matches `on`.
async fn wait(base: &str, on: bool, limit: Duration) -> bool {
    let start = Instant::now();
    loop {
        if version(base).await.is_some() == on {
            return true;
        }
        if start.elapsed() > limit {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::AiConnection;

    fn with(urls: &[(&str, &str)]) -> Settings {
        let mut s = Settings::default();
        for (i, (provider, url)) in urls.iter().enumerate() {
            s.ai_connections.push(AiConnection { id: format!("c_0000000{i}"), provider: (*provider).into(), base_url: (*url).into(), ..Default::default() });
        }
        s
    }

    #[test]
    fn the_address_is_the_first_ollama_ai_on_this_computer() {
        assert_eq!(address(&with(&[])).as_deref(), Some("http://localhost:11434"));
        assert_eq!(address(&with(&[("openai", "https://api.openai.com/v1"), ("ollama", "http://127.0.0.1:11500/v1/")])).as_deref(), Some("http://127.0.0.1:11500"));
        assert_eq!(address(&with(&[("ollama", "http://192.168.1.9:11434/v1"), ("ollama", "http://localhost:11434/v1")])).as_deref(), Some("http://localhost:11434"));
        assert_eq!(address(&with(&[("ollama", "http://192.168.1.9:11434/v1")])), None);
        assert!(is_local("http://[::1]:11434/v1") && !is_local("http://ollama.example.com/v1"));
    }

    #[tokio::test]
    async fn the_state_reads_the_version_and_the_loaded_models() {
        use axum::routing::get;
        use axum::{Json, Router};
        let app = Router::new()
            .route("/api/version", get(|| async { Json(json!({ "version": "0.40.22" })) }))
            .route("/api/ps", get(|| async { Json(json!({ "models": [{ "name": "qwen3.5:9b-64k", "size": 8_200_000_000u64 }] })) }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let st = state(&with(&[("ollama", &url)])).await;
        assert_eq!((st["on"].as_bool(), st["version"].as_str(), st["loaded"][0]["name"].as_str(), st["loaded"][0]["bytes"].as_u64()),
                   (Some(true), Some("0.40.22"), Some("qwen3.5:9b-64k"), Some(8_200_000_000)));
        // Nothing answers: off, and a model listed as loaded from before isn't.
        let st = state(&with(&[("ollama", "http://127.0.0.1:9/v1")])).await;
        assert_eq!((st["on"].as_bool(), st["loaded"].as_array().map(Vec::len)), (Some(false), Some(0)));
        assert_eq!(state(&with(&[("ollama", "http://10.0.0.5:11434/v1")])).await["remote"], true);
    }
}
