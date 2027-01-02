//! Masq's core as a background process. The app starts it and talks to it over its standard input and
//! output, one JSON object per line:
//!
//!   in   {"id": 7, "method": "list_profiles", "params": {}}
//!   out  {"id": 7, "ok": true, "result": [...]}        or  {"id": 7, "ok": false, "error": "..."}
//!   out  {"event": "profile-status", "payload": {...}}  whenever something changes
//!
//! When the input closes (the app quit), every browser is closed properly and the process ends.
mod accounts;
mod api;
mod autoclear;
mod automation;
mod backup;
mod captcha;
mod checkup;
mod claude;
mod cleanup;
mod clear;
mod cloud;
mod connect;
mod core;
mod db;
mod google;
mod identity;
mod keys;
mod logins;
mod mcp_tunnel;
mod ollama;
mod passkeys;
mod paths;
mod personas;
mod phone_warmup;
mod phones;
mod plans;
mod profiles;
mod proxies;
mod rpc;
mod runner;
mod runs;
mod rustproxy;
mod search_ledger;
mod telegram;
mod templates;
mod warmup;
mod watch;
pub mod web;
mod windows;

pub use web::WebConfig;

use serde_json::{json, Value};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

fn start_background_tasks<F>(core: &Arc<core::Core>, event: F)
where
    F: Fn(&str, Value) + Send + Sync + Clone + 'static,
{
    let starter = core.clone();
    tokio::spawn(async move {
        if let Err(e) = starter.restart_api().await {
            eprintln!("{e:#}");
        }
        starter.ensure_mcp_deps_if_enabled();
        starter.restart_telegram().await;
        starter.autolaunch().await;
    });
    let (updater, updated) = (core.clone(), event);
    tokio::spawn(async move {
        let result = updater.update_browsers().await;
        updated("browsers-updated", result);
    });
    // The extension library's update check: at start, then every six hours for as long as Masq is open.
    let checker = core.clone();
    tokio::spawn(async move {
        loop {
            if let Err(e) = checker.extension_check().await {
                eprintln!("Extension update check: {e:#}");
            }
            tokio::time::sleep(std::time::Duration::from_secs(6 * 3600)).await;
        }
    });
    tokio::spawn(core.clone().proxy_watch_loop());
    let ticker = core.clone();
    tokio::spawn(async move {
        loop {
            ticker.warmup_tick().await;
            ticker.phone_warmup_tick().await;
            ticker.automation_tick().await;
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        }
    });
}

async fn shutdown_core(core: &core::Core) {
    // Close browsers gracefully so tabs and previews are saved; cloud browsers Masq started end with it, and so do phones
    // a Gmail warm-up session started. Nothing new starts meanwhile, and a run gets a moment to wind down. All of it
    // ends well inside the app shell's patience: the core ends its browsers, never the shell
    // the core.
    let closing = tokio::time::Instant::now();
    core.begin_quit();
    tokio::join!(core.sup.quit(), core.cloud_quit(), core.phone_warmup_quit());
    // A restore stopped by the quit undoes itself before the core ends, or finishes if it was putting things in place;
    // a backup stopped by it takes its unfinished file away.
    let _ = tokio::time::timeout_at(closing + WIND_DOWN, async { tokio::join!(core.runs_ended(), core.restore_ended()) }).await;
}

pub async fn serve() -> anyhow::Result<()> {
    // One writer, so lines from different tasks never interleave.
    let (out, mut lines) = mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(line) = lines.recv().await {
            if line.is_empty() {
                break; // the end, said by `serve`: the channel itself stays open as long as any task holds the core
            }
            if stdout.write_all(line.as_bytes()).await.is_err() || stdout.write_all(b"\n").await.is_err() || stdout.flush().await.is_err() {
                break;
            }
        }
    });
    let event = {
        let out = out.clone();
        move |name: &str, payload: Value| {
            let _ = out.send(json!({ "event": name, "payload": payload }).to_string());
        }
    };

    let (e1, e2, e3, e4) = (event.clone(), event.clone(), event.clone(), event.clone());
    let core = core::Core::open(
        paths::Paths::system()?,
        Arc::new(move |info| e1("profile-status", json!(info))),
        Arc::new(move |id| e2("warmup-changed", json!(id))),
        Arc::new(move |state| e3("sync-changed", json!(state))),
        Arc::new(move |name, payload| e4(name, payload)),
    )?;

    start_background_tasks(&core, event.clone());
    event("ready", json!({ "version": env!("CARGO_PKG_VERSION"), "methods": rpc::METHODS }));

    let mut input = BufReader::new(tokio::io::stdin()).lines();
    let terminated = terminated()?;
    tokio::pin!(terminated);
    loop {
        let line = tokio::select! {
            line = input.next_line() => match line { Ok(Some(l)) => l, _ => break },   // the app went away
            _ = &mut terminated => break,
        };
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        let (core, out) = (core.clone(), out.clone());
        tokio::spawn(async move {
            let id = req["id"].clone();
            let (method, params) = (req["method"].as_str().unwrap_or("").to_string(), req["params"].clone());
            // In a task of its own: a request that panics still gets its answer, instead of leaving the app waiting.
            let work = tokio::spawn(async move { rpc::dispatch(&core, &method, params).await });
            let reply = match work.await {
                Ok(Ok(result)) => json!({ "id": id, "ok": true, "result": result }),
                Ok(Err(e)) => json!({ "id": id, "ok": false, "error": format!("{e:#}") }),
                Err(_) => json!({ "id": id, "ok": false, "error": "Masq ran into a problem with that. Try it again." }),
            };
            let _ = out.send(reply.to_string());
        });
    }
    shutdown_core(&core).await;
    let _ = out.send(String::new());
    let _ = tokio::time::timeout(FLUSH, writer).await;
    Ok(())
}

/// Runs Masq's core in web server mode: serves the built UI (`desktop/dist`) and exposes the full RPC + event stream
/// over an authenticated WebSocket (`/ws`). Used in GitHub Codespaces and remote browser control.
pub async fn serve_web(cfg: web::WebConfig) -> anyhow::Result<()> {
    let bus = web::new_event_bus();
    let event = {
        let bus = bus.clone();
        move |name: &str, payload: Value| {
            let _ = bus.send(json!({ "event": name, "payload": payload }).to_string());
        }
    };

    let (e1, e2, e3, e4) = (event.clone(), event.clone(), event.clone(), event.clone());
    let paths = paths::Paths::system()?;
    let core = core::Core::open(
        paths,
        Arc::new(move |info| e1("profile-status", json!(info))),
        Arc::new(move |id| e2("warmup-changed", json!(id))),
        Arc::new(move |state| e3("sync-changed", json!(state))),
        Arc::new(move |name, payload| e4(name, payload)),
    )?;

    start_background_tasks(&core, event);
    let shutdown = async {
        #[cfg(unix)]
        {
            let term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate());
            match term {
                Ok(mut t) => {
                    tokio::select! {
                        _ = tokio::signal::ctrl_c() => {}
                        _ = t.recv() => {}
                    }
                }
                Err(_) => {
                    let _ = tokio::signal::ctrl_c().await;
                }
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
        }
    };
    let result = web::run_server(core.clone(), bus, &cfg, shutdown).await;
    shutdown_core(&core).await;
    result
}

/// From the quit, how long runs, a restore and a backup get to wind down (browsers closing count in it).
const WIND_DOWN: std::time::Duration = std::time::Duration::from_secs(14);
/// The last lines out to the app.
const FLUSH: std::time::Duration = std::time::Duration::from_secs(1);


/// Resolves when the system asks the core to end: SIGTERM on macOS and Linux, Ctrl+Break or the console
/// closing on Windows. Either way the browsers are closed properly first.
#[cfg(unix)]
fn terminated() -> std::io::Result<impl std::future::Future<Output = ()>> {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    Ok(async move {
        term.recv().await;
    })
}

#[cfg(windows)]
fn terminated() -> std::io::Result<impl std::future::Future<Output = ()>> {
    let mut brk = tokio::signal::windows::ctrl_break()?;
    let mut close = tokio::signal::windows::ctrl_close()?;
    Ok(async move {
        tokio::select! { _ = brk.recv() => {}, _ = close.recv() => {} }
    })
}

#[cfg(test)]
mod quit_tests {
    use super::*;

    /// The app shell's patience with the core at quit (desktop/src-tauri/src/main.rs `QUIT_PATIENCE`): it ends the
    /// core after this.
    const SHELL_PATIENCE: std::time::Duration = std::time::Duration::from_secs(18);

    #[test]
    fn the_core_ends_well_inside_the_shell_s_patience() {
        // Browsers, cloud browsers and phones close in parallel (each bounded), or the wind-down if that is longer,
        // then the last flush; with a second to spare at least (the shell's clock started before the core read the
        // end of its input).
        let worst = runner::QUIT_WORST.max(cloud::QUIT_WAIT).max(phone_warmup::QUIT_WAIT).max(WIND_DOWN) + FLUSH;
        assert!(worst + std::time::Duration::from_secs(1) < SHELL_PATIENCE, "{worst:?}");
    }
}
