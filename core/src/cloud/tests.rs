use super::*;
use axum::extract::ws::{Message as AxMessage, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use std::sync::Arc;

const KEY: &str = "cc_live_test_123";
type Seen = Arc<Mutex<Vec<(String, Value)>>>;

fn authed(h: &HeaderMap) -> bool {
    h.get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {KEY}"))
}

#[derive(Clone)]
struct Fake {
    seen: Seen,
    base: Arc<Mutex<String>>,
}

async fn fake() -> (String, Seen) {
    let seen: Seen = Arc::default();
    let base: Arc<Mutex<String>> = Arc::default();
    let app = Router::new()
        .route("/api/v1/browsers", get(|h: HeaderMap| async move {
            if !authed(&h) {
                return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "invalid API key" })));
            }
            (StatusCode::OK, Json(json!({ "balanceEur": 4.62, "sessions": [{ "id": "bs_a1", "status": "running" }, { "id": "bs_b2", "status": "ended" }] })))
        }).post(|State(f): State<Fake>, Json(body): Json<Value>| async move {
            f.seen.lock().unwrap().push(("create".into(), body.clone()));
            if body["note"] == "broke" {
                return (StatusCode::PAYMENT_REQUIRED, Json(json!({ "error": "balance below €0.50", "code": "INSUFFICIENT_BALANCE" })));
            }
            let n = f.seen.lock().unwrap().len();
            let base = f.base.lock().unwrap().clone();
            // As Clearcote's launch now and then fails: the first browser named "flaky" can't be connected to.
            let flaky = body["note"] == "flaky" && f.seen.lock().unwrap().iter().filter(|s| s.0 == "create" && s.1["note"] == "flaky").count() == 1;
            if flaky {
                return (StatusCode::CREATED, Json(json!({ "id": "bs_flaky1", "connectUrl": format!("{}/dead", base.replace("http://", "ws://")), "expiresAt": "x" })));
            }
            (StatusCode::CREATED, Json(json!({ "id": format!("bs_n{n}"), "connectUrl": format!("{}/cdp?token=t", base.replace("http://", "ws://")),
                "expiresAt": "x", "pricing": { "eurPerGb": 1, "eurPerHour": 0 } })))
        }))
        .route("/api/v1/browsers/{id}", get(|Path(id): Path<String>| async move {
            if id == "gone" { return (StatusCode::GONE, Json(json!({ "error": "ended", "code": "ENDED" }))); }
            if id == "over" { return (StatusCode::OK, Json(json!({ "id": id, "status": "ended" }))); }
            if id == "bs_flaky1" { return (StatusCode::OK, Json(json!({ "id": id, "status": "ended", "endReason": "launch_failed" }))); }
            (StatusCode::OK, Json(json!({ "id": id, "status": "running", "costEur": 0.01 })))
        }).delete(|State(f): State<Fake>, Path(id): Path<String>| async move {
            f.seen.lock().unwrap().push((format!("stop {id}"), Value::Null));
            if id == "gone" { return (StatusCode::GONE, Json(json!({ "error": "ended", "code": "ENDED" }))); }
            (StatusCode::OK, Json(json!({ "id": id, "status": "stopping" })))
        }))
        .route("/api/v1/browsers/{id}/live", get(|State(f): State<Fake>, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>| async move {
            if id == "direct" { return (StatusCode::UPGRADE_REQUIRED, "use a websocket").into_response(); }
            // As Clearcote does: "not running" while the browser starts and until a client is connected to it
            // (the API twice, then its screen's socket once); for good once it has ended.
            let asked = { let mut s = f.seen.lock().unwrap(); s.push((format!("ask {id}"), Value::Null)); s.iter().filter(|x| x.0 == format!("ask {id}")).count() };
            if id == "over" || id == "never" || (id == "slow" && asked <= 2) {
                return (StatusCode::CONFLICT, Json(json!({ "error": "session is not running", "code": "NOT_RUNNING" }))).into_response();
            }
            let base = f.base.lock().unwrap().replace("http://", "ws://");
            Json(json!({ "viewUrl": format!("{base}/screen?t={id}"), "expiresAt": "x", "interactive": q.contains_key("control") })).into_response()
        }))
        .route("/api/v1/browsers/{id}/connect", post(|State(f): State<Fake>, Path(id): Path<String>| async move {
            f.seen.lock().unwrap().push((format!("connect {id}"), Value::Null));
            let base = f.base.lock().unwrap().replace("http://", "ws://");
            // "bs_keptdead": a browser left running whose connection can't be opened just now.
            Json(json!({ "connectUrl": if id == "bs_keptdead" { format!("{base}/dead") } else { format!("{base}/cdp?token=t") }, "expiresAt": "x" }))
        }))
        .route("/screen", get(|ws: WebSocketUpgrade, State(f): State<Fake>, Query(q): Query<HashMap<String, String>>| async move {
            let first = { let mut s = f.seen.lock().unwrap(); let n = s.iter().filter(|x| x.0 == "screen slow").count(); if q.get("t").map(String::as_str) == Some("slow") { s.push(("screen slow".into(), Value::Null)); } n == 0 };
            if q.get("t").map(String::as_str) == Some("slow") && first {
                return (StatusCode::NOT_FOUND, Json(json!({ "error": "session is not running" }))).into_response();
            }
            ws.on_upgrade(move |mut s| async move {
                s.send(AxMessage::Binary(vec![0xff, 0xd8, 0xff].into())).await.unwrap();
                s.send(AxMessage::Text(r#"{"url":"https://example.com/","title":"Example","tabs":1}"#.into())).await.unwrap();
                while let Some(Ok(AxMessage::Text(t))) = s.recv().await {
                    f.seen.lock().unwrap().push(("live".into(), serde_json::from_str(t.as_str()).unwrap()));
                }
            }).into_response()
        }))
        .route("/cdp", get(|ws: WebSocketUpgrade| async move {
            ws.on_upgrade(|mut s| async move {
                while let Some(Ok(AxMessage::Text(t))) = s.recv().await {
                    let v: Value = serde_json::from_str(t.as_str()).unwrap();
                    let result = match v["method"].as_str().unwrap() {
                        "Target.getTargets" => json!({ "targetInfos": [{ "targetId": "T1", "type": "page", "title": "Example", "url": "https://example.com/" },
                                                                       { "targetId": "W1", "type": "service_worker", "title": "", "url": "" }] }),
                        "Storage.getCookies" => json!({ "cookies": [{ "name": "sid", "value": "1", "domain": ".example.com", "path": "/" }] }),
                        _ => json!({}),
                    };
                    s.send(AxMessage::Text(json!({ "id": v["id"], "result": result }).to_string().into())).await.unwrap();
                }
            })
        }))
        .route("/dead", get(|| async { (StatusCode::SERVICE_UNAVAILABLE, "launch failed") }))
        .route("/api/v1/browsers/{id}/recording", get(|Path(id): Path<String>| async move {
            if id == "notyet" { return (StatusCode::CONFLICT, Json(json!({ "error": "processing", "code": "NOT_READY" }))).into_response(); }
            (StatusCode::FOUND, [("location", "https://storage.example/v.mp4?sig=1")]).into_response()
        }))
        .route("/api/v1/browsers/profiles/{name}/cookies", axum::routing::put(|State(f): State<Fake>, Json(body): Json<Value>| async move {
            f.seen.lock().unwrap().push(("cookies".into(), body.clone()));
            Json(json!({ "imported": body["cookies"].as_array().unwrap().len() }))
        }))
        .route("/api/v1/runs", post(|State(f): State<Fake>, Json(body): Json<Value>| async move {
            f.seen.lock().unwrap().push(("run".into(), body));
            (StatusCode::CREATED, Json(json!({ "id": "run_1", "status": "queued" })))
        }))
        .with_state(Fake { seen: seen.clone(), base: base.clone() });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    *base.lock().unwrap() = url.clone();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

#[tokio::test]
async fn the_list_create_stop_and_refusals_say_what_to_do() {
    let (base, seen) = fake().await;
    let http = reqwest::Client::new();
    let c = Client { http: &http, base: &base, key: KEY };
    let list = c.list().await.unwrap();
    assert_eq!(list["balanceEur"], 4.62);
    let said = Client { http: &http, base: &base, key: "cc_live_wrong" }.list().await.unwrap_err().to_string();
    assert!(said.contains("didn't accept the API key") && !said.contains("cc_live_wrong"), "{said}");
    let made = c.create(&json!({ "note": "a" })).await.unwrap();
    assert!(connect_url(&made).unwrap().starts_with("ws://"));
    let broke = c.create(&json!({ "note": "broke" })).await.unwrap_err().to_string();
    assert!(broke.contains("€0.50"), "{broke}");
    c.stop("bs_a1").await.unwrap();
    c.stop("gone").await.unwrap(); // already over: what Stop wanted
    assert!(c.stop("../profiles").await.unwrap_err().to_string().contains("isn't a cloud browser"));
    assert!(seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_a1"));
}

#[test]
fn a_new_browser_asks_clearcote_for_what_the_sheet_says() {
    let new = NewBrowser { name: " Shop ".into(), url: "example.com".into(), country: "DE".into(), state: "Bavaria".into(), city: "Munich".into(),
        sticky: "shop".into(), device: "shop-1".into(), brand: "Edge".into(), login: "shop-a".into(), save_login: true, block_ads: true,
        solvers: Some(false), record: true, keep_running: true, minutes: Some(30), idle_minutes: Some(10), max_gb: Some(0.5), ..Default::default() };
    assert_eq!(browser_body(&new, None, 1).unwrap(), json!({
        "note": "Shop", "url": "https://example.com", "country": "de", "state": "Bavaria", "city": "Munich", "proxySession": "shop",
        "fingerprint": "shop-1", "brand": "Edge", "profile": { "name": "shop-a", "persist": true }, "adblock": true,
        "solveSliders": false, "solvePressHold": false, "solveCheckboxes": false, "record": true, "keepAlive": true,
        "timeoutSec": 1800, "idleTimeoutSec": 600, "maxGb": 0.5, "humanize": false }));
    assert_eq!(browser_body(&NewBrowser::default(), None, 1).unwrap(), json!({ "solveCheckboxes": false, "humanize": false }),
               "nothing asked: Clearcote's defaults, but for its humanizing and its box clicking (Masq's flows do their own)");
    assert_eq!(browser_body(&NewBrowser { box_clicks: true, ..Default::default() }, None, 1).unwrap()["solveCheckboxes"], json!(true));
    assert_eq!(browser_body(&NewBrowser { box_clicks: true, solvers: Some(false), ..Default::default() }, None, 1).unwrap()["solveCheckboxes"], json!(false),
               "all the free solvers off: the box clicker too");
    // Several at once: each its own name, IP label and device.
    let many = NewBrowser { name: "Shop".into(), sticky: "s".into(), device: "d".into(), count: Some(3), ..Default::default() };
    assert_eq!(browser_body(&many, None, 2).unwrap(), json!({ "note": "Shop 2", "proxySession": "s-2", "fingerprint": "d-2", "solveCheckboxes": false, "humanize": false }));
    let save_many = NewBrowser { login: "x".into(), save_login: true, count: Some(2), ..Default::default() };
    assert!(browser_body(&save_many, None, 1).unwrap_err().to_string().contains("Only one browser"));
    let proxy = proxy_of("socks5://us%40er:p%3As@gate.example.net:1080").unwrap();
    assert_eq!(proxy, json!({ "server": "socks5://gate.example.net:1080", "username": "us@er", "password": "p:s" }));
    assert_eq!(browser_body(&NewBrowser::default(), Some(proxy.clone()), 1).unwrap(), json!({ "proxy": proxy, "solveCheckboxes": false, "humanize": false }));
    let both = NewBrowser { country: "us".into(), ..Default::default() };
    assert!(browser_body(&both, Some(proxy), 1).unwrap_err().to_string().contains("not both"));
    assert!(proxy_of("socks4://h:1").unwrap_err().to_string().contains("HTTP or SOCKS5"));
    assert_eq!(proxy_of("h:3128").unwrap(), json!({ "server": "http://h:3128" }));
    assert!(browser_body(&NewBrowser { city: "Paris".into(), ..Default::default() }, None, 1).is_err());
    assert!(browser_body(&NewBrowser { url: "file:///etc/passwd".into(), ..Default::default() }, None, 1).is_err());
    assert!(browser_body(&NewBrowser { minutes: Some(500), ..Default::default() }, None, 1).is_err());
    assert!(browser_body(&NewBrowser { login: "../x".into(), ..Default::default() }, None, 1).is_err());
    assert!(check_login_name("..").is_err() && check_login_name(".").is_err(), "a step in the address, not a name");
    assert!(check_login_name("shop.a").is_ok() && check_login_name(".shop").is_ok());
}

#[test]
fn a_run_carries_its_secrets_and_the_shape_of_its_answer() {
    let new = NewRun { task: "Sign in as {{user}} with {{pass}} and {{code}}, then read the plan".into(), url: "app.example.com".into(),
        schema: r#"{"type":"object","properties":{"plan":{"type":"string"}}}"#.into(),
        secrets: vec![Secret { name: "user".into(), value: "ana".into(), ..Default::default() },
                      Secret { name: "pass".into(), value: "p w".into(), sites: "example.com, login.example.com".into(), ..Default::default() },
                      Secret { name: "code".into(), kind: "totp".into(), value: "jbsw y3dp".into(), ..Default::default() }],
        max_steps: Some(30), ask_me: true, ..Default::default() };
    assert_eq!(run_body(&new).unwrap(), json!({ "task": new.task, "url": "https://app.example.com",
        "schema": { "type": "object", "properties": { "plan": { "type": "string" } } },
        "secrets": { "user": { "value": "ana" }, "pass": { "value": "p w", "domains": ["example.com", "login.example.com"] }, "code": { "totp": "JBSWY3DP" } },
        "maxSteps": 30, "handoff": true }));
    let unused = NewRun { task: "x".into(), secrets: vec![Secret { name: "pw".into(), value: "1".into(), ..Default::default() }], ..Default::default() };
    assert!(run_body(&unused).unwrap_err().to_string().contains("{{pw}}"));
    assert!(run_body(&NewRun { task: "x".into(), schema: "[1]".into(), ..Default::default() }).is_err());
    assert!(run_body(&NewRun::default()).is_err());
}

#[test]
fn only_mouse_keys_text_and_navigation_reach_the_live_screen() {
    assert_eq!(live_message(&json!({ "t": "mouse", "e": "down", "x": 1.5, "y": 0.25, "b": "right", "n": 2, "m": 2, "extra": 1 })).unwrap(),
               json!({ "t": "mouse", "e": "down", "x": 1.0, "y": 0.25, "b": "right", "n": 2, "m": 2 }));
    assert_eq!(live_message(&json!({ "t": "mouse", "e": "move", "x": 0.5, "y": 0.5 })).unwrap(), json!({ "t": "mouse", "e": "move", "x": 0.5, "y": 0.5, "m": 0 }));
    assert_eq!(live_message(&json!({ "t": "key", "e": "down", "key": "a", "code": "KeyA", "kc": 65, "text": "a" })).unwrap(),
               json!({ "t": "key", "e": "down", "key": "a", "code": "KeyA", "kc": 65, "m": 0, "text": "a" }));
    // The modifiers held go with the key (Ctrl+A is "a" with Ctrl's bit; a held Control key isn't counted).
    assert_eq!(live_message(&json!({ "t": "key", "e": "down", "key": "a", "code": "KeyA", "kc": 65, "m": 2 })).unwrap()["m"], 2);
    assert_eq!(live_message(&json!({ "t": "key", "e": "up", "key": "a", "m": 99 })).unwrap()["m"], 99 & 15);
    assert_eq!(live_message(&json!({ "t": "nav", "a": "go", "url": "example.com" })).unwrap(), json!({ "t": "nav", "a": "go", "url": "https://example.com" }));
    assert!(live_message(&json!({ "t": "nav", "a": "go", "url": "javascript:alert(1)" })).is_err());
    assert!(live_message(&json!({ "t": "eval", "code": "1" })).is_err());
    assert!(live_message(&json!({ "t": "text", "text": "x".repeat(5001) })).is_err());
}

#[test]
fn a_typed_address_gets_https_unless_it_has_its_own_scheme() {
    assert_eq!(web_address(" example.com/a ").unwrap(), "https://example.com/a");
    assert_eq!(web_address("http://example.com").unwrap(), "http://example.com");
    assert_eq!(web_address("example.com/go?next=https://shop.example/").unwrap(), "https://example.com/go?next=https://shop.example/");
    for bad in ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "two words.com", ""] {
        assert!(web_address(bad).is_err(), "{bad}");
    }
}

#[test]
fn cookies_come_from_any_file_masq_reads_and_narrow_to_sites() {
    let json_list = r#"[{"name":"sid","value":"1","domain":".shop.example","path":"/","expires":1999999999.5,"httpOnly":true,"secure":true,"sameSite":"no_restriction"},
                        {"name":"x","value":"2","domain":"other.example"},{"value":"no name"}]"#;
    let c = cookies_from(json_list).unwrap();
    assert_eq!(c.len(), 2);
    assert_eq!(c[0], json!({ "name": "sid", "value": "1", "domain": ".shop.example", "path": "/", "secure": true, "httpOnly": true, "expires": 1999999999, "sameSite": "None" }));
    let state = r#"{"cookies":[{"name":"a","value":"b","domain":"x.example","path":"/","expires":-1}],"origins":[]}"#;
    assert!(cookies_from(state).unwrap()[0].get("expires").is_none(), "a session cookie has no expiry");
    assert_eq!(cookies_from(&format!("\u{feff}{state}")).unwrap().len(), 1, "a file saved with a byte-order mark");
    let txt = "# Netscape HTTP Cookie File\n#HttpOnly_.shop.example\tTRUE\t/\tTRUE\t0\tsid\tv\n";
    assert_eq!(cookies_from(txt).unwrap()[0]["httpOnly"], true);
    let sites = vec!["www.shop.example".to_string()];
    assert!(cookie_for(&c[0], &sites), "a parent domain's cookie goes to the site");
    assert!(!cookie_for(&c[1], &sites));
}

#[test]
fn refusals_say_what_to_do() {
    assert!(failure(402, r#"{"error":"x","code":"INSUFFICIENT_BALANCE"}"#).to_string().contains("Add Funds"));
    assert!(failure(429, r#"{"error":"x","code":"CONCURRENCY_LIMIT"}"#).to_string().contains("75"));
    assert!(failure(422, r#"{"error":"timezone mismatch","code":"GEO_TIMEZONE"}"#).to_string().contains("no charge"));
    assert_eq!(failure(500, "").to_string(), "Clearcote answered with error 500.");
    assert_eq!(failure(400, r#"{"error":"brand must be one of Chrome, Edge"}"#).to_string(), "Clearcote: brand must be one of Chrome, Edge");
    assert!(check_key("cc_lic_abc").unwrap_err().to_string().contains("license key"));
    assert_eq!(check_key(" cc_live_abc ").unwrap(), "cc_live_abc");
    assert_eq!(check_key("").unwrap(), "");
}

#[test]
fn the_live_link_is_found_whatever_clearcote_calls_it() {
    assert_eq!(link_in(&json!({ "url": "wss://w1.example/live?t=1" })), Some("wss://w1.example/live?t=1".into()));
    assert_eq!(link_in(&json!({ "liveSocket": "wss://w2.example/x", "expiresAt": "soon" })), Some("wss://w2.example/x".into()));
    assert_eq!(link_in(&json!({ "url": "https://www.example/watch#t=1" })), None, "a page link isn't the socket");
    assert_eq!(ws_of("https://www.clearcotelabs.com/api/v1/browsers/a/live?control=1"), "wss://www.clearcotelabs.com/api/v1/browsers/a/live?control=1");
}

/// A flow on a held browser, through the relay, by the real runner. A local Chromium stands in for Clearcote's
/// (it speaks the same CDP). `MASQ_E2E_CHROME=<a Chromium binary> MASQ_E2E_PYTHON=<python with the runner's
/// packages> cargo test --lib -- --ignored a_flow_runs_on_a_held_browser`
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn a_flow_runs_on_a_held_browser_through_the_relay() {
    use crate::paths::Paths;
    use crate::profiles::Settings;
    let chrome = std::env::var("MASQ_E2E_CHROME").expect("set MASQ_E2E_CHROME");
    let python = std::env::var("MASQ_E2E_PYTHON").expect("set MASQ_E2E_PYTHON");
    let tmp = tempfile::tempdir().unwrap();
    let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
    std::fs::create_dir_all(&paths.root).unwrap();
    let core = Core::open(paths, Arc::new(|_: &crate::runner::StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
    core.save_settings(Settings { python_path: python, ..core.settings().unwrap() }).await.unwrap();

    let profile = tmp.path().join("chrome");
    let mut browser = std::process::Command::new(chrome)
        .args(["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "about:blank"])
        .arg(format!("--user-data-dir={}", profile.display()))
        .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
        .spawn().unwrap();
    let mut ws = String::new();
    for _ in 0..150 {
        if let Ok(t) = std::fs::read_to_string(profile.join("DevToolsActivePort")) {
            let mut lines = t.lines();
            if let (Some(port), Some(path)) = (lines.next(), lines.next()) {
                ws = format!("ws://127.0.0.1:{port}{path}");
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!ws.is_empty(), "the browser didn't start");
    let id = "bs_e2e";
    core.cloud_hold(Provider::Clearcote, id, ws, true, false, "cc_live_unused".into(), None, None, None);
    core.cloud_ready(id).await.unwrap();

    let pid = "cloud:bs_e2e";
    let page = "data:text/html,<title>start</title><button id=b onclick=\"document.title='clicked'\">Go</button>";
    let step = |id: &str, kind: &str, p: Value| json!({ "id": id, "type": kind, "p": p });
    let flow = json!({ "name": "On the cloud", "outputs": ["title", "who"], "settings": { "pace": "quick" },
        "steps": [step("s1", "goto", json!({ "url": page })), step("s2", "click", json!({ "target": "#b" })),
                  step("s3", "page_info", json!({ "what": "title", "into": "title" })),
                  step("s4", "set", json!({ "name": "who", "value": "{{ profile.name }}" }))] });
    // Twice: the second runner comes in after the first has gone, as the next run would. The first is stopped;
    // the second has its connection cut under it, as a crash would.
    for round in 1..=2 {
        let relay = core.cloud_relay(id).await.unwrap();
        let state = tmp.path().join("state");
        let config = json!({ "endpoint": relay.url, "id": pid, "name": "Shop", "state_dir": state });
        core.sup.start_remote(pid, "cloud", &core.settings().unwrap(), config, state.clone()).await.unwrap();
        let msg = json!({ "cmd": "flow_run", "run_id": format!("r{round}:{pid}"), "flow": flow, "flows": {}, "vars": {}, "store": {},
                          "globals": {}, "logins": {}, "logins_error": "none", "share": { "index": 0, "of": 1 } });
        let result = core.sup.command_within(pid, msg, Duration::from_secs(120)).await.unwrap();
        assert_eq!((result["status"].clone(), result["outputs"].clone()), (json!("ok"), json!({ "title": "clicked", "who": "Shop" })), "round {round}: {result}");
        if round == 1 {
            core.sup.stop(pid).await.unwrap();
            drop(relay);
        } else {
            drop(relay);
            tokio::time::sleep(Duration::from_millis(300)).await;
            let _ = core.sup.stop(pid).await;
        }
    }
    // Nothing of the runner's stays attached to the pages (its sessions would go on reporting to Masq's
    // connection, with what it switched on left on).
    tokio::time::sleep(Duration::from_millis(300)).await;
    let targets = core.cloud_cdp(id, "Target.getTargets", json!({})).await.unwrap();
    let attached: Vec<&Value> = targets["targetInfos"].as_array().unwrap().iter().filter(|t| t["type"] == "page" && t["attached"] == true).collect();
    assert!(attached.is_empty(), "still attached: {attached:?}");
    // The browser goes on, held: a tab opened now runs without waiting for anyone.
    core.cloud_cdp(id, "Target.createTarget", json!({ "url": "data:text/html,<script>document.title='ran'</script>" })).await.unwrap();
    let mut loaded = false;
    for _ in 0..50 {
        let targets = core.cloud_cdp(id, "Target.getTargets", json!({})).await.unwrap();
        if targets["targetInfos"].as_array().unwrap().iter().any(|t| t["title"] == "ran") {
            loaded = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(loaded, "a new tab waited for the runner that left");
    let _ = browser.kill();
    let _ = browser.wait();
}

/// Start, hold, live screen with control, tabs, cookies to a profile's import, recording link: the core against a
/// fake Clearcote.
#[tokio::test(flavor = "multi_thread")]
async fn a_browser_is_held_watched_and_driven() {
    use crate::paths::Paths;
    use crate::profiles::Settings;
    let (base, seen) = fake().await;
    TEST_BASE.set(base.clone()).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
    std::fs::create_dir_all(&paths.root).unwrap();
    let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let ev = events.clone();
    let core = Core::open(paths, Arc::new(|_: &crate::runner::StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
                          Arc::new(move |n: &str, v: Value| ev.lock().unwrap().push((n.to_string(), v)))).unwrap();
    assert!(core.cloud_list().await.unwrap_err().to_string().contains("Settings → Licenses"));
    core.save_settings(Settings { clearcote_api_key: KEY.into(), ..core.settings().unwrap() }).await.unwrap();

    let made = core.cloud_create(NewBrowser { name: "Shop".into(), count: Some(2), ..Default::default() }).await.unwrap();
    assert_eq!(made.len(), 2);
    let id = made[0]["id"].as_str().unwrap().to_string();
    let wait = |what: &'static str| {
        let events = events.clone();
        async move {
            for _ in 0..100 {
                if events.lock().unwrap().iter().any(|(n, _)| n == what) { return; }
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
            panic!("no {what}");
        }
    };
    wait("cloud-changed").await;
    for _ in 0..100 {
        if core.cloud.held.lock().unwrap().get(&id).map(|h| h.connected) == Some(true) { break; }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let tabs = core.cloud_tabs(&id).await.unwrap();
    assert_eq!(tabs, json!([{ "id": "T1", "title": "Example", "url": "https://example.com/" }]));

    let live = core.cloud_live_start(&id, true).await.unwrap();
    assert_eq!(live["interactive"], true);
    wait("cloud-frame").await;
    wait("cloud-live").await;
    let frame = events.lock().unwrap().iter().find(|(n, _)| n == "cloud-frame").unwrap().1.clone();
    assert_eq!(frame["jpeg"], "/9j/", "the picture's bytes, as base64");
    core.cloud_live_send(&id, &[json!({ "t": "mouse", "e": "down", "x": 0.5, "y": 0.5, "b": "left", "n": 1 }), json!({ "t": "text", "text": "hi" })]).unwrap();
    assert!(core.cloud_live_send(&id, &[json!({ "t": "eval" })]).is_err());
    for _ in 0..100 {
        if seen.lock().unwrap().iter().filter(|s| s.0 == "live").count() == 2 { break; }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(seen.lock().unwrap().iter().filter(|s| s.0 == "live").map(|s| s.1["t"].clone()).collect::<Vec<_>>(), vec![json!("mouse"), json!("text")]);
    // A browser that has just started: its screen waits until Clearcote shows it.
    let slow = core.cloud_live_start("slow", true).await.unwrap();
    assert_eq!(slow["interactive"], true);
    assert_eq!(seen.lock().unwrap().iter().filter(|s| s.0 == "ask slow").count(), 4, "asked again while not running, and after its socket's 404");
    core.cloud_live_stop("slow");
    // One that has ended: no waiting.
    let since = std::time::Instant::now();
    let said = core.cloud_live_start("over", false).await.unwrap_err().to_string();
    assert!(said.contains("has already ended") && since.elapsed() < Duration::from_secs(5), "{said}");
    // Closed while it waits: it gives up, and nothing is left open.
    let waiting = { let core = core.clone(); tokio::spawn(async move { core.cloud_live_start("never", false).await }) };
    tokio::time::sleep(Duration::from_millis(200)).await;
    core.cloud_live_stop("never");
    let said = waiting.await.unwrap().unwrap_err().to_string();
    assert!(said.contains("closed"), "{said}");
    assert!(!core.cloud.live.lock().unwrap().contains_key("never") && !core.cloud.opening.lock().unwrap().contains_key("never"));
    // A live screen at the API's own address: the key goes in the handshake.
    let direct = Client { http: &core.http, base: &base, key: KEY }.live("direct", false).await.unwrap();
    assert!(matches!(direct.0, LiveAt::Direct(ref u) if u.ends_with("/api/v1/browsers/direct/live")), "{direct:?}");

    let link = Client { http: &core.http, base: &base, key: KEY }.recording_link("bs_a1").await.unwrap();
    assert_eq!(link, "https://storage.example/v.mp4?sig=1", "not followed: the key stays here");
    assert!(Client { http: &core.http, base: &base, key: KEY }.recording_link("notyet").await.unwrap_err().to_string().contains("isn't ready"));

    core.cloud_stop(&id).await.unwrap();
    assert!(!core.cloud.held.lock().unwrap().contains_key(&id));
    core.cloud_quit().await;
    let stops: Vec<String> = seen.lock().unwrap().iter().filter(|s| s.0.starts_with("stop ")).map(|s| s.0.clone()).collect();
    assert_eq!(stops, vec![format!("stop {id}"), format!("stop {}", made[1]["id"].as_str().unwrap())], "Masq closing ends what it held");

    // Clearcote's own launch fails: the same browser is started again, held, and the page told to follow it.
    let made = core.cloud_create(NewBrowser { name: "flaky".into(), ..Default::default() }).await.unwrap();
    assert_eq!(made[0]["id"], "bs_flaky1");
    let mut replaced = Value::Null;
    for _ in 0..100 {
        if let Some((_, v)) = events.lock().unwrap().iter().find(|(n, v)| n == "cloud-changed" && v["id"] == "bs_flaky1") { replaced = v.clone(); break; }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    let new_id = replaced["replaced_by"]["id"].as_str().unwrap_or_else(|| panic!("not started again: {replaced}")).to_string();
    let creates: Vec<Value> = seen.lock().unwrap().iter().filter(|s| s.0 == "create" && s.1["note"] == "flaky").map(|s| s.1.clone()).collect();
    assert_eq!(creates.len(), 2, "started once more");
    assert_eq!(creates[0], creates[1], "with the same settings");
    assert!(!seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_flaky1"), "nothing to stop: Clearcote ended it");
    for _ in 0..100 {
        if core.cloud.held.lock().unwrap().get(&new_id).map(|h| h.connected) == Some(true) { break; }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(core.cloud.held.lock().unwrap().get(&new_id).is_some_and(|h| h.connected) && !core.cloud.held.lock().unwrap().contains_key("bs_flaky1"));
    core.cloud_quit().await;

    // A browser left running (Keep running) that Masq can't connect to again: it isn't Masq's to end. It goes on
    // running, and its page is told the connection failed.
    core.cloud_attach("bs_keptdead").await.unwrap();
    let mut told = Value::Null;
    for _ in 0..100 {
        if let Some((_, v)) = events.lock().unwrap().iter().find(|(n, v)| n == "cloud-changed" && v["id"] == "bs_keptdead") { told = v.clone(); break; }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(told["attach"] == true && told["error"].is_string(), "{told}");
    assert!(!seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_keptdead"), "not stopped: it was running before Masq asked");
    assert!(!core.cloud.held.lock().unwrap().contains_key("bs_keptdead"));
    // Asked for twice at once (its page and a flow): connected to once.
    let (a, b) = tokio::join!(core.cloud_attach("bs_kept"), core.cloud_attach("bs_kept"));
    a.unwrap();
    b.unwrap();
    assert_eq!(seen.lock().unwrap().iter().filter(|s| s.0 == "connect bs_kept").count(), 1);
    // Another API key saved: the browsers held with the old one are let go of, Keep running ones left running.
    let mut s = core.settings().unwrap();
    s.clearcote_api_key = "cc_live_other_456".into();
    core.save_settings(s).await.unwrap();
    assert!(core.cloud.held.lock().unwrap().is_empty());
    assert!(!seen.lock().unwrap().iter().any(|s| s.0 == "stop bs_kept"));
}

#[test]
fn brightdata_settings_and_ws_url_are_validated_and_encoded() {
    let (mut u, mut p, mut h) = ("  ".to_string(), "".to_string(), "".to_string());
    assert!(check_brightdata(&mut u, &mut p, &mut h).is_ok());

    let (mut u, mut p, mut h) = ("brd-customer-1-zone-b".to_string(), "".to_string(), "".to_string());
    assert!(check_brightdata(&mut u, &mut p, &mut h).is_err());

    let (mut u, mut p, mut h) = ("brd-customer-1-zone-b".to_string(), "p@ss:w/rd!".to_string(), "wss://brd.superproxy.io:9222/".to_string());
    assert!(check_brightdata(&mut u, &mut p, &mut h).is_ok());
    assert_eq!(h, "brd.superproxy.io:9222");

    let (mut u, mut p, mut h) = ("brd-customer-1-zone-b".to_string(), "pw".to_string(), "evil.com@brd.superproxy.io:9222".to_string());
    assert!(check_brightdata(&mut u, &mut p, &mut h).is_err());

    let ws = brightdata_ws_url("brd-customer-1-zone-b", "p@ss:1", "brd.superproxy.io:9222", "US").unwrap();
    assert_eq!(ws, "wss://brd-customer-1-zone-b-country-us:p%40ss%3A1@brd.superproxy.io:9222");

    let ws2 = brightdata_ws_url("brd-customer-1-zone-b-country-de", "pw", "", "us").unwrap();
    assert_eq!(ws2, "wss://brd-customer-1-zone-b-country-de:pw@brd.superproxy.io:9222", "keeps explicit country in username");

    assert!(brightdata_ws_url("u", "p", "", "usa").is_err());

    let geo = BrightDataGeo {
        country: "US".into(),
        state: "NY".into(),
        city: "New York".into(),
        zip: "10001".into(),
        asn: "15169".into(),
        sticky: "shop-a".into(),
    };
    let ws3 = brightdata_ws_url_with_geo("brd-customer-1-zone-b", "pw", "", &geo).unwrap();
    assert_eq!(
        ws3,
        "wss://brd-customer-1-zone-b-country-us-state-ny-city-new_york-zip-10001-asn-15169-session-shop-a:pw@brd.superproxy.io:9222"
    );
    assert!(brightdata_ws_url_with_geo("u", "p", "", &BrightDataGeo { city: "london".into(), ..Default::default() }).is_err());
    assert!(brightdata_ws_url_with_geo("u", "p", "", &BrightDataGeo { asn: "abc".into(), ..Default::default() }).is_err());

    assert!(resolve_bd_device("").unwrap().is_none());
    assert_eq!(resolve_bd_device("iphone-15-pro").unwrap().unwrap().mobile, true);
    assert!(resolve_bd_device("random").unwrap().is_some());
    assert!(resolve_bd_device("unknown-device").is_err());

    let (clean, auth) = split_ws_basic_auth("wss://brd-customer-1-zone-b:p%40ss%3A1@brd.superproxy.io:9222");
    assert_eq!(clean, "wss://brd.superproxy.io:9222");
    assert_eq!(auth.as_deref(), Some("Basic YnJkLWN1c3RvbWVyLTEtem9uZS1iOnBAc3M6MQ=="));
    let (clean2, auth2) = split_ws_basic_auth("wss://clearcote.example/ws");
    assert_eq!(clean2, "wss://clearcote.example/ws");
    assert!(auth2.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn brightdata_session_live_screencast_input_inspect_and_relay() {
    use crate::paths::Paths;
    use crate::profiles::Settings;

    let calls_seen: Arc<Mutex<Vec<Value>>> = Arc::default();
    let cs = calls_seen.clone();
    let fail_screencast = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let fs_flag = fail_screencast.clone();

    let app = Router::new().route("/", get(move |ws: WebSocketUpgrade| {
        let cs = cs.clone();
        let fs_flag = fs_flag.clone();
        async move {
            ws.on_upgrade(move |mut s| async move {
                while let Some(Ok(AxMessage::Text(t))) = s.recv().await {
                    let v: Value = serde_json::from_str(t.as_str()).unwrap();
                    cs.lock().unwrap().push(v.clone());
                    let method = v["method"].as_str().unwrap_or("");
                    let sid = v.get("sessionId").cloned();
                    let reply = |id: Value, result: Value| {
                        let mut m = json!({ "id": id, "result": result });
                        if let Some(ref x) = sid {
                            m["sessionId"] = x.clone();
                        }
                        m
                    };
                    match method {
                        "Target.getTargets" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({
                                "targetInfos": [{ "targetId": "T1", "type": "page", "title": "BD Home", "url": "https://example.com/" }]
                            })).to_string().into())).await;
                        }
                        "Target.attachToTarget" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({ "sessionId": "S1" })).to_string().into())).await;
                        }
                        "Page.getLayoutMetrics" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({
                                "layoutViewport": { "clientWidth": 1000, "clientHeight": 500 }
                            })).to_string().into())).await;
                        }
                        "Page.startScreencast" => {
                            if fs_flag.load(Ordering::Relaxed) {
                                let _ = s.send(AxMessage::Text(json!({ "id": v["id"], "error": { "message": "not supported" } }).to_string().into())).await;
                            } else {
                                let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({})).to_string().into())).await;
                                let _ = s.send(AxMessage::Text(json!({
                                    "method": "Page.screencastFrame",
                                    "params": {
                                        "sessionId": 42,
                                        "data": "/9j/",
                                        "metadata": { "deviceWidth": 1000, "deviceHeight": 500 }
                                    }
                                }).to_string().into())).await;
                            }
                        }
                        "Page.captureScreenshot" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({ "data": "/9j/fb" })).to_string().into())).await;
                        }
                        "Page.getFrameTree" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({
                                "frameTree": { "frame": { "id": "F1" } }
                            })).to_string().into())).await;
                        }
                        "Page.inspect" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({
                                "url": "https://devtools.brightdata.example/inspect/F1"
                            })).to_string().into())).await;
                        }
                        "Storage.getCookies" => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({
                                "cookies": [{ "name": "bd", "value": "1", "domain": ".example.com", "path": "/" }]
                            })).to_string().into())).await;
                        }
                        _ => {
                            let _ = s.send(AxMessage::Text(reply(v["id"].clone(), json!({})).to_string().into())).await;
                        }
                    }
                }
            })
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempfile::tempdir().unwrap();
    let paths = Paths::new(tmp.path().join("data"), tmp.path().join("cache"));
    std::fs::create_dir_all(&paths.root).unwrap();
    let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let ev = events.clone();
    let core = Core::open(
        paths,
        Arc::new(|_: &crate::runner::StatusInfo| {}),
        Arc::new(|_: &str| {}),
        Arc::new(|_| {}),
        Arc::new(move |n: &str, v: Value| ev.lock().unwrap().push((n.to_string(), v))),
    ).unwrap();

    core.save_settings(Settings {
        brightdata_username: "brd-customer-1-zone-test".into(),
        brightdata_password: "secret".into(),
        brightdata_host: host,
        ..core.settings().unwrap()
    }).await.unwrap();

    let made = core.cloud_create(NewBrowser {
        provider: "brightdata".into(),
        name: "BD Test".into(),
        url: "https://example.com".into(),
        country: "us".into(),
        minutes: Some(30),
        ..Default::default()
    }).await.unwrap();
    let id = made[0]["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("bd_"));
    assert_eq!(core.cloud_box_clicks(&id), Some(false));
    assert_eq!(core.cloud_provider(&id), "brightdata");

    core.cloud_ready(&id).await.unwrap();
    let listed = core.cloud_list().await.unwrap();
    assert_eq!(listed["providers"], json!({ "clearcote": false, "brightdata": true }));
    assert_eq!(listed["sessions"][0]["id"], id);

    let renamed = core.cloud_label(&id, "Renamed BD").await.unwrap();
    assert_eq!(renamed["note"], "Renamed BD");

    // Live screen via Page.startScreencast + ack.
    let live = core.cloud_live_start(&id, true).await.unwrap();
    assert_eq!(live["interactive"], true);
    let mut got_frame = false;
    for _ in 0..100 {
        if events.lock().unwrap().iter().any(|(n, v)| n == "cloud-frame" && v["id"] == id) {
            got_frame = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(got_frame, "expected screencast frame");

    // Relay coexistence: a flow runner connects and must NOT receive Page.screencastFrame.
    let relay = core.cloud_relay(&id).await.unwrap();
    let (mut rws, _) = tokio_tungstenite::connect_async(&relay.url).await.unwrap();
    let _ = rws.send(Message::text(json!({ "id": 9, "method": "Browser.getVersion" }).to_string())).await;
    let reply_msg = tokio::time::timeout(Duration::from_secs(3), rws.next()).await.unwrap().unwrap().unwrap();
    let reply_v: Value = serde_json::from_str(reply_msg.to_text().unwrap()).unwrap();
    assert_eq!(reply_v["id"], 9);
    assert_ne!(reply_v["method"], "Page.screencastFrame");
    drop(rws);
    drop(relay);

    // Input forwarding + coordinate scaling (1000 x 500 viewport).
    core.cloud_live_send(&id, &[
        json!({ "t": "mouse", "e": "down", "x": 0.5, "y": 0.2, "b": "left", "n": 1 }),
        json!({ "t": "text", "text": "hello" }),
        json!({ "t": "nav", "a": "go", "url": "https://example.com/next" }),
    ]).unwrap();
    for _ in 0..100 {
        if calls_seen.lock().unwrap().iter().any(|c| c["method"] == "Input.dispatchMouseEvent")
            && calls_seen.lock().unwrap().iter().any(|c| c["method"] == "Input.insertText")
            && calls_seen.lock().unwrap().iter().any(|c| c["method"] == "Page.screencastFrameAck")
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let seen = calls_seen.lock().unwrap().clone();
    let mouse = seen.iter().find(|c| c["method"] == "Input.dispatchMouseEvent").unwrap();
    assert_eq!(mouse["params"]["x"], 500.0);
    assert_eq!(mouse["params"]["y"], 100.0);
    assert!(seen.iter().any(|c| c["method"] == "Page.screencastFrameAck" && c["params"]["sessionId"] == 42));

    // Inspect URL.
    let insp = core.cloud_inspect_url(&id).await.unwrap();
    assert_eq!(insp["url"], "https://devtools.brightdata.example/inspect/F1");

    // Screencast unsupported fallback -> captureScreenshot.
    core.cloud_live_stop(&id);
    fail_screencast.store(true, Ordering::Relaxed);
    core.cloud_live_start(&id, false).await.unwrap();
    let mut got_fb = false;
    for _ in 0..100 {
        if events.lock().unwrap().iter().any(|(n, v)| n == "cloud-frame" && v["jpeg"] == "/9j/fb") {
            got_fb = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(got_fb, "expected captureScreenshot fallback frame");

    // Clearcote-only change must NOT stop Bright Data session.
    let mut s = core.settings().unwrap();
    s.clearcote_api_key = "cc_live_other".into();
    core.save_settings(s).await.unwrap();
    assert!(core.cloud.held.lock().unwrap().contains_key(&id));

    // Changing Bright Data credentials disconnects Bright Data session.
    let mut s = core.settings().unwrap();
    s.brightdata_password = "new_secret".into();
    core.save_settings(s).await.unwrap();
    assert!(!core.cloud.held.lock().unwrap().contains_key(&id));
}
