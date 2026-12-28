use super::*;
use crate::paths::Paths;
use crate::runner::StatusInfo;
use axum::extract::{Path as UrlPath, State as Ax};
use axum::routing::post;
use std::collections::VecDeque;

const TOKEN: &str = "123456789:AAH-test_token_for_masq_only_0123456789";

#[derive(Default)]
struct Fake {
    updates: Mutex<VecDeque<Value>>,
    /// Every call the bot made but getUpdates: (method, body; a photo's body is left out).
    calls: Mutex<Vec<(String, Value)>>,
    next: Mutex<i64>,
    /// getUpdates asks in progress now, and the most there were at once since `most` was last reset.
    polling: std::sync::atomic::AtomicUsize,
    most: std::sync::atomic::AtomicUsize,
}

async fn fake(Ax(f): Ax<Arc<Fake>>, UrlPath((bot, method)): UrlPath<(String, String)>, body: axum::body::Bytes) -> axum::Json<Value> {
    assert_eq!(bot, format!("bot{TOKEN}"));
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    match method.as_str() {
        "getMe" => axum::Json(json!({ "ok": true, "result": { "id": 1, "is_bot": true, "username": "masq_test_bot" } })),
        "getUpdates" => {
            use std::sync::atomic::Ordering::SeqCst;
            /// Counts the ask out however it ends: the server drops it when a bot that asked is stopped.
            struct Asking<'a>(&'a Fake);
            impl Drop for Asking<'_> {
                fn drop(&mut self) {
                    self.0.polling.fetch_sub(1, SeqCst);
                }
            }
            let now = f.polling.fetch_add(1, SeqCst) + 1;
            let _asking = Asking(&f);
            f.most.fetch_max(now, SeqCst);
            let got: Vec<Value> = f.updates.lock().unwrap().drain(..).collect();
            if got.is_empty() {
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
            axum::Json(json!({ "ok": true, "result": got }))
        }
        _ => {
            f.calls.lock().unwrap().push((method, body));
            let mut n = f.next.lock().unwrap();
            *n += 1;
            axum::Json(json!({ "ok": true, "result": { "message_id": *n } }))
        }
    }
}

struct World {
    core: Arc<Core>,
    fake: Arc<Fake>,
    id: Mutex<i64>,
    _tmp: tempfile::TempDir,
}

const ME: i64 = 4242;
const STRANGER: i64 = 999;

impl World {
    async fn new() -> World {
        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let fake: Arc<Fake> = Default::default();
        let app = axum::Router::new().route("/{bot}/{method}", post(fake_route)).with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        *core.telegram.base.lock().unwrap() = Some(format!("http://{addr}"));
        let mut s = core.settings().unwrap();
        (s.telegram_enabled, s.telegram_token) = (true, TOKEN.into());
        core.save_settings(s).await.unwrap();
        let w = World { core, fake, id: Mutex::new(100), _tmp: tmp };
        w.until(|w| w.core.telegram_state().unwrap()["connected"] == true, "the bot to connect").await;
        assert_eq!(w.core.telegram_state().unwrap()["bot"], "masq_test_bot");
        w
    }

    async fn until(&self, ok: impl Fn(&World) -> bool, what: &str) {
        for _ in 0..200 {
            if ok(self) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("waited for {what}; calls: {:#?}", self.fake.calls.lock().unwrap());
    }

    fn next_id(&self) -> i64 {
        let mut id = self.id.lock().unwrap();
        *id += 1;
        *id
    }

    fn texts(&self) -> Vec<String> {
        self.fake.calls.lock().unwrap().iter().filter_map(|(_, b)| b["text"].as_str().map(String::from)).collect()
    }

    fn buttons(&self) -> Vec<String> {
        let calls = self.fake.calls.lock().unwrap();
        let Some((_, last)) = calls.iter().rev().find(|(_, b)| b.get("reply_markup").is_some()) else { return vec![] };
        last["reply_markup"]["inline_keyboard"].as_array().into_iter().flatten().flat_map(|r| r.as_array().cloned().unwrap_or_default())
            .filter_map(|b| b["callback_data"].as_str().map(String::from)).collect()
    }

    /// Sends a message and waits for an answer with `want` in it.
    async fn say(&self, from: i64, text: &str, want: &str) -> String {
        let before = self.fake.calls.lock().unwrap().len();
        self.fake.updates.lock().unwrap().push_back(json!({ "update_id": self.next_id(), "message": {
            "message_id": 1, "date": Utc::now().timestamp(), "text": text,
            "chat": { "id": from, "type": "private" }, "from": { "id": from, "first_name": "Aman", "username": "aman" } } }));
        self.answer_after(before, want).await
    }

    async fn press(&self, from: i64, data: &str, want: &str) -> String {
        let before = self.fake.calls.lock().unwrap().len();
        self.fake.updates.lock().unwrap().push_back(json!({ "update_id": self.next_id(), "callback_query": {
            "id": format!("q{}", self.next_id()), "data": data, "from": { "id": from },
            "message": { "message_id": 77, "date": Utc::now().timestamp(), "chat": { "id": from, "type": "private" } } } }));
        self.answer_after(before, want).await
    }

    async fn answer_after(&self, before: usize, want: &str) -> String {
        // In the text or on a button.
        let find = |w: &World| w.fake.calls.lock().unwrap()[before..].iter().filter(|(_, b)| b.to_string().contains(want))
            .find_map(|(_, b)| b["text"].as_str().map(String::from));
        self.until(|w| find(w).is_some(), want).await;
        find(self).unwrap()
    }
}

async fn fake_route(state: Ax<Arc<Fake>>, path: UrlPath<(String, String)>, body: axum::body::Bytes) -> axum::Json<Value> {
    fake(state, path, body).await
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_linked_account_can_use_the_bot_and_it_manages_profiles() {
    let w = World::new().await;
    let core = &w.core;

    // Not linked: only how to link, and nothing happens.
    w.say(STRANGER, "/profiles", "Link a Telegram Account").await;
    w.press(STRANGER, "pn", "").await;
    w.until(|w| w.fake.calls.lock().unwrap().iter().any(|(m, b)| m == "answerCallbackQuery" && b["text"].as_str().is_some_and(|t| t.contains("isn't linked"))), "refusal").await;
    assert!(core.list().unwrap().is_empty());

    // Linking: a wrong code doesn't, the right one does, once.
    let code = core.telegram_link_code().unwrap()["link"]["code"].as_str().unwrap().to_string();
    let wrong = if code == "000000" { "111111" } else { "000000" };
    w.say(ME, &format!("/start {wrong}"), "isn't right").await;
    w.say(ME, &format!("/start {code}"), "Linked").await;
    let users = core.telegram_state().unwrap()["users"].clone();
    assert_eq!((users[0]["id"].as_i64(), users[0]["username"].as_str()), (Some(ME), Some("aman")));
    assert!(core.telegram_state().unwrap()["link"].is_null(), "a code is used once");
    w.say(STRANGER, &format!("/link {code}"), "isn't right").await;

    // A group is never answered, even for a linked account.
    let before = w.fake.calls.lock().unwrap().len();
    w.fake.updates.lock().unwrap().push_back(json!({ "update_id": w.next_id(), "message": { "message_id": 1, "date": Utc::now().timestamp(), "text": "/menu",
        "chat": { "id": -5, "type": "group" }, "from": { "id": ME } } }));
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(w.fake.calls.lock().unwrap().len(), before);

    // Making a profile; its proxy is shown without the login.
    let card = w.say(ME, "/new Shop 1\nsocks5://user:secret@10.1.2.3:1080", "Proxy:").await;
    assert!(card.contains("socks5://10.1.2.3:1080") && !card.contains("secret"), "{card}");
    let p = core.list().unwrap().remove(0);
    assert_eq!((p.fields.name.as_str(), p.fields.proxy.as_str()), ("Shop 1", "socks5://user:secret@10.1.2.3:1080"));
    assert!(w.buttons().contains(&format!("po:{}", p.id)));

    // Editing: a field asked for, then sent; a switch; any setting by name.
    w.press(ME, &format!("pf:{}:name", p.id), "Send a new name").await;
    w.say(ME, "Shop One", "Saved the name").await;
    w.press(ME, &format!("pf:{}:tags", p.id), "Send the tags").await;
    w.say(ME, "ads, uk", "Saved the tags").await;
    w.press(ME, &format!("pf:{}:screen", p.id), "screen size").await;
    w.say(ME, "1440 x 900", "Saved the screen size").await;
    let humanize = core.get(&p.id).unwrap().fields.humanize;
    w.press(ME, &format!("pt:{}:humanize", p.id), "Edit <b>Shop One</b>").await;
    w.press(ME, &format!("pf:{}:other", p.id), "name = value").await;
    w.say(ME, "search_engine = bing", "Saved the setting").await;
    let f = core.get(&p.id).unwrap().fields;
    assert_eq!((f.name.as_str(), f.screen_w, f.screen_h, f.humanize, f.search_engine.as_str()), ("Shop One", 1440, 900, !humanize, "bing"));
    assert_eq!(f.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(), ["ads", "uk"]);
    w.press(ME, &format!("pf:{}:other", p.id), "name = value").await;
    w.say(ME, "proxi = x", "isn't a profile setting").await;
    w.say(ME, "/cancel", "Left as it was").await;

    // Found by name with a typed command.
    w.say(ME, "/profile shop one", "<b>Shop One</b>").await;
    w.say(ME, "one", "Found for").await;
    w.say(ME, "/shot shop one", "has no picture yet").await;

    // Deleting needs its own "yes", right after the question.
    w.press(ME, &format!("pD:{}", p.id), "run out").await;
    assert_eq!(core.list().unwrap().len(), 1);
    w.press(ME, &format!("pd:{}", p.id), "Delete <b>Shop One</b>?").await;
    w.press(ME, &format!("pD:{}", p.id), "Deleted").await;
    assert!(core.list().unwrap().is_empty());

    // Unlinked from Settings: refused again.
    core.telegram_unlink(ME).unwrap();
    w.say(ME, "/menu", "Link a Telegram Account").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn flows_are_changed_scheduled_and_deleted_from_a_chat() {
    let w = World::new().await;
    let core = &w.core;
    core.telegram_link_code().unwrap();
    let code = core.telegram_state().unwrap()["link"]["code"].as_str().unwrap().to_string();
    w.say(ME, &code, "Linked").await;
    let p = core.create(ProfileFields { name: "Shop 2".into(), ..Default::default() }).unwrap();
    let flow = core.save_flow(json!({ "name": "Login", "steps": [{ "id": "s1", "type": "open_url", "p": { "url": "https://example.com" } }, { "id": "s2", "type": "wait", "p": { "seconds": 3 } }],
        "vars": [{ "name": "count", "type": "number", "default": 1 }, { "name": "password", "type": "secret", "default": "hunter2" }], "settings": {} })).unwrap();
    let fid = flow["id"].as_str().unwrap().to_string();

    let card = w.say(ME, "/flow login", "<b>Login</b>").await;
    assert!(card.contains("2 steps") && card.contains("count = 1") && card.contains("password (secret)") && !card.contains("hunter2"), "{card}");
    // A step turned off and on; pace changed; a value set, typed as the variable is.
    w.press(ME, &format!("fs:{fid}:0"), "Open url https://example.com").await;
    w.press(ME, &format!("fT:{fid}:1"), "○ 2. Wait 3").await;
    assert_eq!(core.with_db(|c| automation::get_flow(c, &fid)).unwrap()["steps"][1]["disabled"], true);
    w.press(ME, &format!("fp:{fid}"), "Pace: quick").await;
    w.press(ME, &format!("fV:{fid}:0"), "a number").await;
    w.say(ME, "lots", "Send a number").await;
    w.say(ME, "5", "count = 5").await;
    w.press(ME, &format!("fV:{fid}:1"), "set in Masq").await;
    let saved = core.with_db(|c| automation::get_flow(c, &fid)).unwrap();
    assert_eq!((saved["vars"][0]["default"].clone(), saved["vars"][1]["default"].clone(), saved["settings"]["pace"].clone()), (json!(5), json!("hunter2"), json!("quick")));
    w.press(ME, &format!("fn:{fid}"), "new name").await;
    w.say(ME, "Log in", "<b>Log in</b>").await;

    // A run set up, then scheduled instead.
    // A typed run: the flow, then " on " and the profiles; a flow with " on " in its own name is still found.
    w.say(ME, "/run log in on shop 2", "In: Shop 2").await;
    let stock = core.save_flow(json!({ "name": "Check on stock", "steps": [] })).unwrap();
    w.say(ME, "/run check on stock", "Run <b>Check on stock</b>").await;
    let both = w.say(ME, "/run check on stock on shop 2", "In: Shop 2").await;
    assert!(both.contains("Run <b>Check on stock</b>"), "{both}");
    core.delete_flow(stock["id"].as_str().unwrap()).unwrap();
    w.press(ME, &format!("fr:{fid}"), "no profile chosen").await;
    w.press(ME, "dp:0", "0 chosen").await;
    w.press(ME, &format!("dt:{}", p.id), "1 chosen").await;
    w.press(ME, "d", "In: Shop 2").await;
    assert!(w.buttons().contains(&"dg".to_string()));
    w.press(ME, "ds", "When should it run").await;
    w.say(ME, "sometimes", "didn't understand").await;
    w.say(ME, "weekdays 09:30", "Scheduled: weekdays at 09:30").await;
    let s = core.schedules().unwrap().remove(0);
    assert_eq!((s.profile_ids.clone(), s.rule.clone(), s.enabled), (vec![p.id.clone()], Rule::Daily { time: "09:30".into(), days: vec![0, 1, 2, 3, 4] }, true));
    w.press(ME, &format!("st:{}", s.id), "Turn on").await;
    assert!(!core.schedules().unwrap()[0].enabled);
    w.press(ME, &format!("sx:{}", s.id), "Delete the schedule").await;
    w.press(ME, &format!("sX:{}", s.id), "No schedules yet").await;

    // Duplicated, then deleted after its own "yes".
    w.press(ME, &format!("fc:{fid}"), "Log in copy").await;
    assert_eq!(core.flows().unwrap().len(), 2);
    w.press(ME, &format!("fx:{fid}"), "Delete the flow").await;
    w.press(ME, "m", "<b>Masq</b>").await;
    w.press(ME, &format!("fX:{fid}"), "run out").await;
    w.press(ME, &format!("fx:{fid}"), "Delete the flow").await;
    w.press(ME, &format!("fX:{fid}"), "Deleted the flow").await;
    assert_eq!(core.flows().unwrap().len(), 1);
    let texts = w.texts().join("\n");
    assert!(!texts.contains("hunter2") && !texts.contains(TOKEN));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_token_is_refused_and_said() {
    let tmp = tempfile::tempdir().unwrap();
    let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
        Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
    let mut s = core.settings().unwrap();
    s.telegram_enabled = true;
    assert!(core.save_settings(s.clone()).await.unwrap_err().to_string().contains("@BotFather"));
    s.telegram_token = "not a token".into();
    assert!(core.save_settings(s.clone()).await.unwrap_err().to_string().contains("doesn't look like"));
    assert!(core.telegram_link_code().is_err(), "no code without a bot");

    // Telegram says the token is wrong: Settings is told, and the token never shows up in it.
    let app = axum::Router::new().route("/{bot}/{method}", post(|| async { (axum::http::StatusCode::UNAUTHORIZED, axum::Json(json!({ "ok": false, "error_code": 401, "description": "Unauthorized" }))) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    *core.telegram.base.lock().unwrap() = Some(format!("http://{addr}"));
    s.telegram_token = TOKEN.into();
    core.save_settings(s).await.unwrap();
    for _ in 0..100 {
        if !core.telegram_state().unwrap()["error"].is_null() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let st = core.telegram_state().unwrap();
    assert!(st["error"].as_str().unwrap().contains("didn't accept"), "{st}");
    assert!(!st.to_string().contains(TOKEN));
}

#[test]
fn small_parts() {
    assert_eq!(check_token(" 1:abcdefghijklmnopqrstuvwxyz0123456789 ").unwrap(), "1:abcdefghijklmnopqrstuvwxyz0123456789");
    assert!(check_token("1:short").is_err() && check_token("x:abcdefghijklmnopqrstuvwxyz0123456789").is_err());
    assert_eq!(check_token("").unwrap(), "");
    assert_eq!(proxy_label("socks5://u:p@h:1080"), "socks5://h:1080");
    assert_eq!(proxy_label("http://a@b:c@h:80"), "http://h:80");
    assert_eq!(proxy_label("1.2.3.4:80:user:pass"), "1.2.3.4:80");
    assert_eq!(proxy_label("h:8080"), "h:8080");
    assert_eq!(parse_rule("every 2 hours").unwrap(), Rule::Every { minutes: 120 });
    assert_eq!(parse_rule("Every 45").unwrap(), Rule::Every { minutes: 45 });
    assert_eq!(parse_rule("every day 7:05").unwrap(), Rule::Daily { time: "07:05".into(), days: vec![] });
    assert_eq!(parse_rule("fri,mon 18:00").unwrap(), Rule::Daily { time: "18:00".into(), days: vec![0, 4] });
    assert!(matches!(parse_rule("once 2030-01-02 03:04").unwrap(), Rule::Once { .. }));
    assert!(parse_rule("every 0").is_err() && parse_rule("daily 25:00").is_err() && parse_rule("blah 10:00").is_err());
    assert_eq!(rule_text(&Rule::Daily { time: "09:30".into(), days: vec![0, 1, 2, 3, 4] }), "weekdays at 09:30");
    assert_eq!(rule_text(&Rule::Every { minutes: 90 }), "every 90 minutes");
    let items = vec![("1".to_string(), "Shop 1".to_string()), ("2".into(), "Shop 10".into()), ("3".into(), "Home".into())];
    assert!(matches!(find(items.clone(), "shop 1"), Found::One(id) if id == "1"));
    assert!(matches!(find(items.clone(), "shop"), Found::Many(v) if v.len() == 2));
    assert!(matches!(find(items.clone(), "hom"), Found::One(id) if id == "3"));
    assert!(matches!(find(items, "x"), Found::None));
    assert_eq!(typed("bool", "Yes").unwrap(), json!(true));
    assert_eq!(typed("list", "a\nb").unwrap(), json!(["a", "b"]));
    assert_eq!(typed("number", "2.5").unwrap(), json!(2.5));
    let long = "line\n".repeat(2000);
    assert!(fit(&long).chars().count() <= 4096 && fit(&long).ends_with('…'));
    assert_eq!(esc("<a & b>"), "&lt;a &amp; b&gt;");
}

#[tokio::test(flavor = "multi_thread")]
async fn linked_chats_hear_when_a_run_waits_on_a_bot_check_and_when_it_ends() {
    let w = World::new().await;
    let core = &w.core;
    core.telegram_link_code().unwrap();
    let code = core.telegram_state().unwrap()["link"]["code"].as_str().unwrap().to_string();
    w.say(ME, &code, "Linked").await;
    let mut item = automation::RunItem::new("p1", "Shop 3");
    item.status = automation::ItemStatus::Paused;
    item.note = Some("A bot check needs you".into());
    let mut run = automation::Run {
        id: "run-1".into(), flow_id: "f1".into(), flow_name: "Checkout".into(), trigger: "schedule".into(), started_at: Utc::now(), ended_at: None,
        concurrency: 1, status: "running".into(), items: vec![item], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
    };
    core.with_db(|c| automation::save_run(c, &run)).unwrap();
    let said = w.answer_after(0, "a bot check needs you").await;
    assert!(said.contains("Checkout") && said.contains("Shop 3"), "{said}");
    run.status = "done".into();
    run.items[0].status = automation::ItemStatus::Failed;
    run.items[0].error = Some(json!({ "message": "No button called Pay" }));
    core.with_db(|c| automation::save_run(c, &run)).unwrap();
    for _ in 0..3 {
        if w.texts().iter().any(|t| t.contains("ended")) {
            break;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    let said = w.answer_after(0, "ended").await;
    assert!(said.contains("0 of 1 done, 1 failed") && said.contains("No button called Pay") && said.contains("by schedule"), "{said}");
}

fn bare() -> (Arc<Core>, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let core = Core::open(Paths::new(tmp.path().join("data"), tmp.path().join("cache")),
        Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
    (core, tmp)
}

/// A bot that is never started: for its screens and who it tells, without Telegram.
fn idle_bot(core: &Arc<Core>) -> Bot {
    Bot { core: core.clone(), url: "http://127.0.0.1:9/botX".into(), started: Utc::now() }
}

fn link(core: &Core, id: i64) {
    core.with_db(|c| save_linked(c, &[Linked { id, name: "A".into(), username: String::new(), linked_at: Utc::now() }])).unwrap();
}

async fn linked_world() -> World {
    let w = World::new().await;
    w.core.telegram_link_code().unwrap();
    let code = w.core.telegram_state().unwrap()["link"]["code"].as_str().unwrap().to_string();
    w.say(ME, &code, "Linked").await;
    w
}

/// Telegram's rules for an HTML text: every tag closed, no `&` without its `;`, at most `max` UTF-16 units.
fn telegram_takes(s: &str, max: usize) -> bool {
    let mut open: Vec<String> = Vec::new();
    let mut rest = s;
    while let Some(i) = rest.find('<') {
        let Some(j) = rest[i..].find('>') else { return false };
        let tag = &rest[i + 1..i + j];
        match tag.strip_prefix('/') {
            Some(name) if open.last().map(String::as_str) == Some(name) => { open.pop(); }
            Some(_) => return false,
            None => open.push(tag.split(' ').next().unwrap().to_string()),
        }
        rest = &rest[i + j + 1..];
    }
    let amps_ok = s.match_indices('&').all(|(i, _)| s[i..].find(';').is_some_and(|k| !s[i + 1..i + k].contains('&')));
    // Telegram counts what shows: no tags, an entity as one character.
    let mut shown = String::new();
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => shown.push(ch),
            _ => {}
        }
    }
    let shown = shown.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">");
    open.is_empty() && amps_ok && shown.encode_utf16().count() <= max
}

#[test]
fn long_texts_are_cut_where_telegram_still_takes_them() {
    // One long line (a search for a pasted text, values of a run): no line to cut at, entities and a tag open.
    let one_line = format!("<b>{}</b>", esc(&"a&b<c ".repeat(1200)));
    let cut = fit(&one_line);
    assert!(telegram_takes(&cut, 4096) && cut.ends_with('…'), "{}", &cut[cut.len() - 40..]);
    // Emoji count twice for Telegram.
    let emoji = "😀".repeat(3000);
    assert!(telegram_takes(&fit(&emoji), 4096) && fit(&emoji).chars().count() < 2100);
    // A caption with a long name in bold.
    let caption = format!("<b>{}</b>\nhttps://example.com", esc(&"Shop & co ".repeat(150)));
    assert!(telegram_takes(&fit_caption(&caption), 1024));
    // Lines: cut at one, as before.
    let lines = "<code>x = 1</code>\n".repeat(400);
    let cut = fit(&lines);
    assert!(telegram_takes(&cut, 4096) && cut.ends_with("</code>\n…"), "{}", &cut[cut.len() - 40..]);
    assert_eq!(fit("short <b>one</b>"), "short <b>one</b>");
    assert_eq!(fit(""), "…");
}

#[test]
fn a_keyboard_never_has_what_telegram_refuses() {
    let long = format!("f:{}", "x".repeat(70));
    let kb: Kb = vec![vec![b("A", "a")], pager("pl", 0, 1), vec![b("", "e"), b("Too long", long)], vec![b("Gone", "")]];
    let m = markup(&kb);
    assert_eq!(m, json!({ "inline_keyboard": [[{ "text": "A", "callback_data": "a" }], [{ "text": "(no name)", "callback_data": "e" }]] }));
    assert_eq!(shot_button("p1"), Some(b("Screenshot", "pv:p1")));
    assert_eq!((shot_button("phone:abc"), shot_button("cloud:x")), (None, None));
}

#[tokio::test]
async fn values_and_rules_sent_in_a_chat_are_read_right() {
    // A password with a ':' in it is still left out.
    assert_eq!(proxy_label("1.2.3.4:80:user:pa:ss"), "1.2.3.4:80");
    assert_eq!(proxy_label("[2001:db8::1]:8080"), "[2001:db8::1]:8080");
    // Hours that don't fit in minutes: refused, not a panic or a wrapped number.
    assert!(parse_rule("every 99999999 hours").is_err());
    assert_eq!(parse_rule("mon-fri 07:15").unwrap(), Rule::Daily { time: "07:15".into(), days: vec![0, 1, 2, 3, 4] });
    assert_eq!(parse_rule("fri-mon 07:15").unwrap(), Rule::Daily { time: "07:15".into(), days: vec![0, 4, 5, 6] });
    assert_eq!(parse_rule("Tuesday,thurs 08:00").unwrap(), Rule::Daily { time: "08:00".into(), days: vec![1, 3] });
    assert!(parse_rule("monkey 08:00").is_err() && parse_rule("m 08:00").is_err() && parse_rule(", 08:00").is_err());
    assert!(typed("number", "inf").is_err() && typed("number", "NaN").is_err());

    let (core, _tmp) = bare();
    let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
    let f = set_field(&p, "other", "notes = 2024").unwrap();
    assert_eq!(f.notes, "2024", "a text setting keeps a number as text");
    assert_eq!(set_field(&p, "other", "search_engine = \"bing\"").unwrap().search_engine, "bing");
    assert!(!set_field(&p, "other", "capture_preview = false").unwrap().capture_preview);
    for k in ["launch_args", "extension_paths"] {
        let e = set_field(&p, "other", &format!("{k} = [\"--renderer-cmd-prefix=/bin/sh\"]")).unwrap_err();
        assert!(e.to_string().contains("in Masq"), "{e}");
    }
}

fn summary(id: &str, status: &str, started: DateTime<Utc>, items: Value) -> Value {
    json!({ "id": id, "flow_name": "Checkout", "status": status, "trigger": "schedule", "started_at": started, "items": items })
}

#[test]
fn runs_are_told_once_each_including_quick_ones_and_ones_going_when_the_bot_started() {
    let since = Utc::now();
    let started: Mutex<HashMap<String, i64>> = Default::default();
    let old = since - chrono::Duration::hours(1);
    let mut w = Watcher::default();
    let ok = json!([{ "profile_id": "p1", "profile_name": "Shop", "status": "ok" }]);
    // At the first look: one ended long ago (never told), one going (told when it ends).
    let first = vec![summary("old", "done", old, ok.clone()), summary("going", "running", old, json!([]))];
    assert!(w.scan(&first, since, &started).is_empty());
    // A scheduled run that started and failed between two looks, and the one going ended.
    let failed = json!([{ "profile_id": "p1", "profile_name": "Shop", "status": "failed", "error": "Proxy refused" }]);
    let second = vec![summary("quick", "done", since + chrono::Duration::seconds(1), failed), summary("going", "done", old, ok.clone()), summary("old", "done", old, ok.clone())];
    let told = w.scan(&second, since, &started);
    let texts: Vec<&str> = told.iter().map(|(_, v)| v.text.as_str()).collect();
    assert_eq!(texts.len(), 2, "{texts:?}");
    assert!(texts[0].contains("Proxy refused") && texts.iter().all(|t| t.contains("ended")));
    assert!(w.scan(&second, since, &started).is_empty(), "told once");
    // An old run that shows up only now (a restore put it back) is not news.
    let mut third = second.clone();
    third.push(summary("restored", "done", old, ok.clone()));
    assert!(w.scan(&third, since, &started).is_empty());
    // A run started from a chat is told to that chat; a phone waiting on a bot check has no Screenshot button.
    started.lock().unwrap().insert("mine".into(), ME);
    let check = json!([{ "profile_id": "phone:abc", "profile_name": "Pixel", "status": "paused", "note": "A bot check needs you" }]);
    let told = w.scan(&[summary("mine", "running", since, check)], since, &started);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].0, Some(ME));
    assert!(told[0].1.kb.iter().flatten().all(|(_, d)| !d.starts_with("pv:")), "{:?}", told[0].1.kb);
    let told = w.scan(&[summary("mine", "stopped", since, json!([]))], since, &started);
    assert_eq!((told.len(), told[0].0), (1, Some(ME)));
    assert!(started.lock().unwrap().is_empty());
    // Runs gone from the newest are forgotten.
    assert!(w.told.iter().all(|k| k.starts_with("mine")) && w.last.len() == 1);
}

#[tokio::test]
async fn a_chat_unlinked_since_it_started_a_run_hears_nothing_more() {
    let (core, _tmp) = bare();
    link(&core, ME);
    let bot = idle_bot(&core);
    assert_eq!(bot.recipients(Some(ME)), vec![ME]);
    assert_eq!(bot.recipients(None), vec![ME], "notify is on by default");
    core.telegram_unlink(ME).unwrap();
    assert!(bot.recipients(Some(ME)).is_empty() && bot.recipients(None).is_empty());
    link(&core, STRANGER);
    let mut s = core.settings().unwrap();
    s.telegram_notify = false;
    core.with_db(|c| crate::profiles::save_settings(c, &s)).unwrap();
    assert!(bot.recipients(None).is_empty());
    assert_eq!(bot.recipients(Some(STRANGER)), vec![STRANGER]);
}

#[tokio::test]
async fn a_flows_runs_page_and_a_phone_in_a_run_has_no_screenshot_button() {
    let (core, _tmp) = bare();
    let bot = idle_bot(&core);
    let flow = core.save_flow(json!({ "name": "Login", "steps": [] })).unwrap();
    let fid = flow["id"].as_str().unwrap();
    for n in 0..10 {
        let mut item = automation::RunItem::new("phone:abc", "Pixel");
        item.status = automation::ItemStatus::Paused;
        let run = automation::Run {
            id: format!("run-{n}"), flow_id: fid.into(), flow_name: "Login".into(), trigger: "manual".into(), started_at: Utc::now() - chrono::Duration::minutes(n),
            ended_at: None, concurrency: 1, status: "running".into(), items: vec![item], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
        };
        core.with_db(|c| automation::save_run(c, &run)).unwrap();
    }
    let datas = |v: &View| v.kb.iter().flatten().map(|(_, d)| d.clone()).collect::<Vec<_>>();
    let page = bot.runs_of(Some(fid), 0).unwrap();
    assert!(datas(&page).contains(&format!("fR:{fid}:1")), "{:?}", datas(&page));
    let page2 = bot.runs_of(Some(fid), 1).unwrap();
    assert_eq!(page2.kb.iter().flatten().filter(|(_, d)| d.starts_with("r:")).count(), 2);
    assert!(datas(&page2).contains(&format!("fR:{fid}:0")));
    let run = bot.run_view("run-0").unwrap();
    assert!(datas(&run).iter().any(|d| d.starts_with("rk:")) && !datas(&run).iter().any(|d| d.starts_with("pv:")), "{:?}", datas(&run));
    assert!(datas(&run).contains(&format!("f:{fid}")));
    // A run with no flow to go back to (a sign-up, or its flow was deleted since) has no Flow button.
    let mut signup = core.run("run-0").unwrap();
    (signup.id, signup.flow_id) = ("run-s".into(), String::new());
    core.with_db(|c| automation::save_run(c, &signup)).unwrap();
    assert!(datas(&bot.run_view("run-s").unwrap()).iter().all(|d| !d.starts_with("f:")));

    // A schedule on phones says phones.
    let mk = |profile_ids: Vec<String>, phone_ids: Vec<String>| core.save_schedule(Schedule { flow_id: fid.into(), profile_ids, phone_ids, rule: Rule::Every { minutes: 60 },
                                                                                    enabled: true, concurrency: 1, ..Default::default() }).unwrap();
    mk(vec![], vec!["abc".into(), "def".into()]);
    mk(vec!["p1".into()], vec!["abc".into()]);
    let said = bot.schedules(None).unwrap().text;
    assert!(said.contains("On in 2 phones.") && said.contains("On in 1 profile and 1 phone."), "{said}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closing_masq_takes_no_more_messages() {
    let w = linked_world().await;
    w.core.begin_quit();
    tokio::time::sleep(Duration::from_millis(200)).await; // the ask in progress ends
    let before = w.fake.calls.lock().unwrap().len();
    w.fake.updates.lock().unwrap().push_back(json!({ "update_id": w.next_id(), "message": { "message_id": 1, "date": Utc::now().timestamp(), "text": "/new Late",
        "chat": { "id": ME, "type": "private" }, "from": { "id": ME } } }));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(w.fake.updates.lock().unwrap().len(), 1, "left at Telegram for the next start");
    assert_eq!(w.fake.calls.lock().unwrap().len(), before);
    assert!(w.core.list().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn two_restarts_at_once_leave_one_bot_reading() {
    use std::sync::atomic::Ordering::SeqCst;
    let w = World::new().await;
    tokio::join!(w.core.restart_telegram(), w.core.restart_telegram());
    tokio::time::sleep(Duration::from_millis(200)).await;
    w.fake.most.store(w.fake.polling.load(SeqCst), SeqCst);
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(w.fake.most.load(SeqCst), 1, "only one bot asks Telegram for messages");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_value_asked_for_a_profile_deleted_meanwhile_doesnt_keep_the_chat_stuck() {
    let w = linked_world().await;
    let p = w.core.create(ProfileFields { name: "Shop 4".into(), ..Default::default() }).unwrap();
    w.press(ME, &format!("pf:{}:notes", p.id), "Send the notes").await;
    w.core.delete(std::slice::from_ref(&p.id)).await.unwrap();
    w.say(ME, "remember the milk", "not found").await;
    w.say(ME, "zebra", "Nothing is called").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_button_picks_its_own_group_after_the_list_changed() {
    let w = linked_world().await;
    let p = w.core.create(ProfileFields { name: "Shop 5".into(), ..Default::default() }).unwrap();
    let (a, b) = (w.core.save_group(None, "Ads", "#fff").unwrap(), w.core.save_group(None, "Buyers", "#fff").unwrap());
    w.press(ME, &format!("pg:{}", p.id), "Group for").await;
    let pick = w.buttons().into_iter().find(|d| d.starts_with("pG:") && b.id.starts_with(d.rsplit(':').next().unwrap())).unwrap();
    assert!(w.buttons().iter().all(|d| d.len() <= 64));
    w.core.delete_group(&a.id).unwrap();
    w.core.save_group(None, "Aardvarks", "#fff").unwrap();
    w.press(ME, &pick, "Edit <b>Shop 5</b>").await;
    assert_eq!(w.core.get(&p.id).unwrap().fields.group_id, Some(b.id.clone()));
    w.press(ME, &format!("pG:{}:n", p.id), "Edit <b>Shop 5</b>").await;
    assert_eq!(w.core.get(&p.id).unwrap().fields.group_id, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn sign_ups_are_started_listed_and_answered_from_a_chat() {
    let w = linked_world().await;
    let core = &w.core;
    let p = core.create(ProfileFields { name: "Shop 1".into(), ..Default::default() }).unwrap();
    core.with_db(|c| crate::accounts::upsert(c, &p.id, &json!({ "site": "example.com", "email": "ann@x.com", "status": "verified", "health": "logged_in" }))).unwrap();
    core.login_save(crate::logins::LoginInput { profile_id: p.id.clone(), site: "example.com".into(), username: "ann@x.com".into(),
                                                 password: Some("Pw-secret-1".into()), ..Default::default() }).unwrap();

    let list = w.say(ME, "/accounts", "<b>Accounts</b>").await;
    assert!(list.contains("example.com") && list.contains("ann@x.com") && list.contains("Shop 1") && list.contains("logged in"), "{list}");
    assert!(!w.texts().iter().any(|t| t.contains("Pw-secret-1")), "never a password");
    w.say(ME, "/accounts shop 1", "of <b>Shop 1</b>").await;
    let how = w.say(ME, "/signup example.com", "the site and the profile").await;
    assert!(!how.contains("code"), "no tags shown as text: {how}");
    w.say(ME, "/signup example.com Nobody", "No profile is called").await;

    // A sign-up asking what to do: the question, the AI's idea and the three answers.
    let mut item = automation::RunItem::new(&p.id, "Shop 1");
    item.status = automation::ItemStatus::Running;
    item.apply(&json!({ "t": "paused", "reason": "rescue", "message": { "screen": "survey", "why": "A survey with no Skip.", "suggestion": "Answer “Other”", "action": {} } }));
    let run = automation::Run {
        id: "run-r".into(), flow_id: String::new(), flow_name: "Sign up on example.com".into(), trigger: "manual".into(), started_at: Utc::now(), ended_at: None,
        concurrency: 1, status: "running".into(), items: vec![item], flow: json!({}), schedule_id: None, groups: None, plan_run_id: None, inputs: None,
    };
    core.with_db(|c| automation::save_run(c, &run)).unwrap();
    for _ in 0..4 {
        if w.texts().iter().any(|t| t.contains("needs you in")) {
            break;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    let asked = w.answer_after(0, "needs you in").await;
    assert!(asked.contains("A survey with no Skip.") && asked.contains("The AI suggests: Answer “Other”"), "{asked}");
    let calls = w.fake.calls.lock().unwrap().clone();
    let kb = calls.iter().rev().find(|(_, b)| b["text"].as_str().is_some_and(|t| t.contains("needs you in"))).unwrap().1["reply_markup"].to_string();
    assert!(kb.contains("ra:run-r:0d") && kb.contains("ra:run-r:0s") && kb.contains("ra:run-r:0x"), "{kb}");
    // This run isn't going in this Masq (only stored as going): the answer says so rather than going nowhere.
    w.press(ME, "ra:run-r:0d", "already finished").await;

    // A sign-up that stopped for the person is told to the linked chats.
    core.signup_event(&p.id, &json!({ "event": "signup", "run": format!("run-r:{}", p.id), "kind": "needs_you", "site": "example.com",
                                     "screen": "phone", "reason": "It asks for a phone number.", "suggestion": "" }));
    for _ in 0..4 {
        if w.texts().iter().any(|t| t.contains("The sign-up on")) {
            break;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    let told = w.answer_after(0, "The sign-up on").await;
    assert!(told.contains("<b>example.com</b> in <b>Shop 1</b>") && told.contains("phone number"), "{told}");
}
