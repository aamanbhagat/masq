//! Masq's window on macOS, Windows and Linux. The shell starts the core (`masq-core`, bundled beside this
//! program) as a child process and passes the page's requests to it: JSON, one object per line, over its
//! stdin and stdout (see core/src/lib.rs). Every event line the core prints goes to the page as `core-event`.
//! When the app ends, the core's stdin is closed, which makes it close every browser properly and leave.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tokio::sync::oneshot;

type Reply = Result<Value, String>;

#[derive(Default)]
struct Core {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    next_id: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Reply>>>,
    /// Why the core isn't there, when it isn't: it couldn't be started, or it ended by itself.
    failure: Mutex<Option<String>>,
}

/// How long the core gets to close every browser at quit before it is ended. More than the core's own patience
/// with its browsers (core/src/runner.rs: `QUIT_TIMEOUT`, then a few seconds for the ones it has to end), so that
/// it is the core that ends a browser that won't close, never this shell that ends the core over it.
const QUIT_PATIENCE: Duration = Duration::from_secs(18);

fn exe_name(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// The core to start, and whether it is one built from the source tree rather than the bundled one.
/// An installed Masq has its core beside this program. A window run from source (`npx tauri dev`, a debug build)
/// has a copy of the last bundled core there as well, put by Tauri's build step, so it looks first for the one
/// `cd core && cargo build` made: that is the core being worked on.
fn locate_core() -> Option<(PathBuf, bool)> {
    let from_source = cfg!(debug_assertions);
    if let Some(p) = std::env::var_os("MASQ_CORE") {
        return Some((p.into(), from_source));
    }
    let built = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../core/target/debug").join(exe_name("masq-core"));
    if from_source && built.is_file() {
        return Some((built, true));
    }
    let sibling = std::env::current_exe().ok()?.parent()?.join(exe_name("masq-core"));
    sibling.is_file().then_some((sibling, false))
}

/// The bundled browser runner among the app's resources, if this is an installed copy.
fn locate_runner(app: &AppHandle) -> Option<PathBuf> {
    let bin = app.path().resource_dir().ok()?.join("masq-runner").join(exe_name("masq-runner"));
    bin.is_file().then_some(bin)
}

/// The bundled Remote MCP server script among the app's resources, if this is an installed copy.
fn locate_mcp_server(app: &AppHandle) -> Option<PathBuf> {
    let script = app.path().resource_dir().ok()?.join("masq-mcp").join("server.mjs");
    script.is_file().then_some(script)
}

fn start_core(app: &AppHandle, core: &Arc<Core>) -> Result<(), String> {
    let (path, from_source) = locate_core().ok_or("Masq's background service is missing from the app. Install Masq again.")?;
    let mut cmd = Command::new(&path);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
    // A core from the source tree runs runner/runner.py, the runner being worked on, when it is told of no other.
    if let Some(runner) = locate_runner(app).filter(|_| !from_source) {
        cmd.env("MASQ_RUNNER", runner);
    }
    if let Some(mcp) = locate_mcp_server(app).filter(|_| !from_source) {
        cmd.env("MASQ_MCP_SERVER", mcp);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: the core is a console program
    }
    let mut child = cmd.spawn().map_err(|e| format!("Masq's background service couldn't start: {e}"))?;
    let stdout = child.stdout.take().unwrap();
    *core.stdin.lock().unwrap() = child.stdin.take();
    *core.child.lock().unwrap() = Some(child);

    let (core, app) = (core.clone(), app.clone());
    std::thread::spawn(move || {
        let mut why = None;
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(name) = msg.get("event").and_then(Value::as_str) {
                if name == "core-failed" {
                    // Its last word before leaving (core/src/main.rs): why it couldn't carry on.
                    why = msg.get("payload").and_then(Value::as_str).map(String::from);
                    continue;
                }
                let _ = app.emit("core-event", json!({ "event": name, "payload": msg.get("payload").cloned().unwrap_or(Value::Null) }));
            } else if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                if let Some(tx) = core.waiting.lock().unwrap().remove(&id) {
                    let reply = if msg.get("ok").and_then(Value::as_bool) == Some(true) {
                        Ok(msg.get("result").cloned().unwrap_or(Value::Null))
                    } else {
                        Err(msg.get("error").and_then(Value::as_str).unwrap_or("The request failed.").to_string())
                    };
                    let _ = tx.send(reply);
                }
            }
        }
        // The core is gone: nothing waiting will be answered.
        let stopped = core.stdin.lock().unwrap().take().is_none();
        for (_, tx) in core.waiting.lock().unwrap().drain() {
            let _ = tx.send(Err("Masq's background service stopped.".into()));
        }
        if !stopped {
            // Kept as well as announced: a page that wasn't listening yet (the core ended as the window opened)
            // asks `core_failure` once it is.
            let why = why.unwrap_or_else(|| "Masq's background service stopped.".into());
            *core.failure.lock().unwrap() = Some(why.clone());
            let _ = app.emit("core-event", json!({ "event": "core-exit", "payload": why }));
        }
    });
    Ok(())
}

#[tauri::command]
async fn core_call(core: State<'_, Arc<Core>>, method: String, params: Value) -> Reply {
    if let Some(why) = core.failure.lock().unwrap().clone() {
        return Err(why);
    }
    let id = core.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = oneshot::channel();
    core.waiting.lock().unwrap().insert(id, tx);
    let line = json!({ "id": id, "method": method, "params": params }).to_string() + "\n";
    let sent = match core.stdin.lock().unwrap().as_mut() {
        Some(stdin) => stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()).is_ok(),
        None => false,
    };
    if !sent {
        core.waiting.lock().unwrap().remove(&id);
        return Err("Masq's background service isn't running.".into());
    }
    rx.await.unwrap_or_else(|_| Err("Masq's background service stopped.".into()))
}

/// Why the core couldn't start or ended by itself, for the page to show; null when it is running.
#[tauri::command]
fn core_failure(core: State<'_, Arc<Core>>) -> Option<String> {
    core.failure.lock().unwrap().clone()
}

/// The page can't touch files itself; these read and write the ones the person chose in a file dialog
/// (flow import and export, a step's picture). Files bigger than this are refused rather than loaded whole.
const FILE_LIMIT: u64 = 64 * 1024 * 1024;

fn read_limited(path: &str) -> Result<Vec<u8>, String> {
    let size = std::fs::metadata(path).map_err(|e| format!("Couldn't open {path}: {e}"))?.len();
    if size > FILE_LIMIT {
        return Err(format!("{path} is too big to open ({} MB).", size / (1024 * 1024)));
    }
    std::fs::read(path).map_err(|e| format!("Couldn't open {path}: {e}"))
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let text = String::from_utf8(read_limited(&path)?).map_err(|_| format!("{path} isn't a text file."))?;
    // Without the mark some Windows editors put at the start of a file: a flow file with it isn't read as JSON.
    Ok(text.strip_prefix('\u{feff}').map(String::from).unwrap_or(text))
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("Couldn't save {path}: {e}"))
}

#[tauri::command]
fn read_file_base64(path: String) -> Result<String, String> {
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(read_limited(&path)?))
}

/// `~` at the start of a path the person typed (a scraper's output folder) means their home folder.
fn expand_home(app: &AppHandle, path: &str) -> PathBuf {
    match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => match app.path().home_dir() {
            Ok(home) => home.join(rest.trim_start_matches(['/', '\\'])),
            Err(_) => PathBuf::from(path),
        },
        _ => PathBuf::from(path),
    }
}

/// Makes a folder (and the ones above it) if it isn't there, and answers its full path, `~` expanded.
#[tauri::command]
fn make_folder(app: AppHandle, path: String) -> Result<String, String> {
    let full = expand_home(&app, &path);
    std::fs::create_dir_all(&full).map_err(|e| format!("Couldn't make {}: {e}", full.display()))?;
    Ok(full.to_string_lossy().into_owned())
}

/// Which of these files are there, in the same order.
#[tauri::command]
fn files_exist(app: AppHandle, paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| expand_home(&app, p).exists()).collect()
}

/// Closes the core's stdin, which makes it close every browser (saving tabs and previews) and leave;
/// waits for that, and ends it if it takes too long.
fn shutdown(core: &Core) {
    drop(core.stdin.lock().unwrap().take());
    let Some(mut child) = core.child.lock().unwrap().take() else { return };
    let deadline = Instant::now() + QUIT_PATIENCE;
    while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The Mac's menu bar. As the one Tauri makes by itself, but for Quit: the ready-made Quit ends the app at once,
/// so unsaved changes were lost without a question. This one closes the window, which asks first (native.ts
/// `guardClose`), and the app ends when its window is gone. The Edit menu is what gives text fields their Cut,
/// Copy, Paste and Undo keys on a Mac.
#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id(QUIT, "Quit Masq").accelerator("Cmd+Q").build(app)?;
    let masq = SubmenuBuilder::new(app, "Masq").about(None).separator().services().separator().hide().hide_others().show_all().separator().item(&quit).build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().separator().close_window().build()?;
    MenuBuilder::new(app).items(&[&masq, &edit, &window]).build()
}

#[cfg(target_os = "macos")]
const QUIT: &str = "quit";

/// The Dock's Quit (and any other `terminate:`) ends a Tauri app at once: its window layer has no
/// `applicationShouldTerminate:`, so unsaved changes were lost without a question. This gives its app delegate one
/// that closes the window instead, as Quit in the menu does; the app ends when the window is gone. Logging out,
/// restarting or shutting down still quits straight away, so the Mac is never held up.
#[cfg(target_os = "macos")]
mod dock_quit {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, ffi, msg_send, sel};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager};

    static APP: OnceLock<AppHandle> = OnceLock::new();
    const CANCEL: usize = 0; // NSTerminateCancel
    const NOW: usize = 1; // NSTerminateNow

    /// Whether the quit comes from the Mac logging out, restarting or shutting down (the Apple event's quit reason).
    fn system_ending() -> bool {
        const WHY: u32 = u32::from_be_bytes(*b"why?");
        unsafe {
            let manager: *mut AnyObject = msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            let event: *mut AnyObject = if manager.is_null() { std::ptr::null_mut() } else { msg_send![manager, currentAppleEvent] };
            if event.is_null() {
                return false;
            }
            let why: *mut AnyObject = msg_send![event, attributeDescriptorForKeyword: WHY];
            if why.is_null() {
                return false;
            }
            let code: u32 = msg_send![why, enumCodeValue];
            [*b"logo", *b"rlgo", *b"rrst", *b"rsdn", *b"rest", *b"shut"].iter().any(|c| u32::from_be_bytes(*c) == code)
        }
    }

    extern "C-unwind" fn should_terminate(_this: &AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> usize {
        if system_ending() {
            return NOW;
        }
        match APP.get().and_then(|app| app.get_webview_window("main")) {
            Some(window) => {
                let _ = window.close(); // asks about unsaved changes first
                CANCEL
            }
            None => NOW,
        }
    }

    pub fn install(app: &AppHandle) {
        let _ = APP.set(app.clone());
        // The class of the app's own delegate (tao's), whatever it is called.
        let delegate: &AnyClass = unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let object: *mut AnyObject = if ns_app.is_null() { std::ptr::null_mut() } else { msg_send![ns_app, delegate] };
            match object.as_ref() {
                Some(object) => object.class(),
                None => return,
            }
        };
        let imp: Imp = unsafe { std::mem::transmute(should_terminate as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize) };
        // "Q@:@": returns an NSUInteger, takes self, the selector and the sender. Does nothing if one is there already.
        unsafe { ffi::class_addMethod(delegate as *const AnyClass as *mut AnyClass, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr()) };
    }
}

fn main() {
    let core = Arc::new(Core::default());
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, event| {
        if event.id() == QUIT {
            match app.get_webview_window("main") {
                Some(window) => drop(window.close()), // asks about unsaved changes first
                None => app.exit(0),
            }
        }
    });
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(core.clone())
        .setup({
            let core = core.clone();
            move |app| {
                #[cfg(target_os = "macos")]
                dock_quit::install(app.handle());
                if let Err(why) = start_core(app.handle(), &core) {
                    *core.failure.lock().unwrap() = Some(why);
                }
                Ok(())
            }
        })
        .invoke_handler(tauri::generate_handler![core_call, core_failure, read_text_file, write_text_file, read_file_base64, make_folder, files_exist])
        .build(tauri::generate_context!())
        .expect("Masq couldn't open its window");
    app.run(move |_, event| {
        if let RunEvent::Exit = event {
            shutdown(&core);
        }
    });
}
