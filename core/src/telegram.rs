//! Masq from Telegram: the person's own bot, made with @BotFather, answers only the Telegram accounts they linked.
//! From a chat they open and close profiles, get a screenshot of what a browser shows, change and delete profiles,
//! and run, change and delete flows, schedules and warm-ups. Masq asks Telegram for new messages itself (long
//! polling), so nothing has to reach this computer from outside, and it works for as long as Masq is open.
//!
//! Linking: Settings shows a one-time code (and a t.me link that sends it); whoever sends it to the bot within ten
//! minutes is linked. Anyone else is answered only with how to link, and five wrong codes void the code.
use crate::automation::{self, Rule, Schedule};
use crate::core::Core;
use crate::db::Missing;
use crate::profiles::{Profile, ProfileFields, Tag};
use crate::runner::Status;
use crate::runs::RunRequest;
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use chrono::{DateTime, Local, NaiveDate, NaiveTime, TimeZone, Utc};
use rand::Rng;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const API: &str = "https://api.telegram.org";
const PAGE: usize = 8;
const LINK_TIME: Duration = Duration::from_secs(600);
const LINK_TRIES: u32 = 5;

/// A Telegram account allowed to use the bot.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Linked {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub username: String,
    pub linked_at: DateTime<Utc>,
}

#[derive(Default, Clone, Serialize)]
struct BotStatus {
    /// Telegram answered and the bot is reading messages.
    connected: bool,
    /// The bot's @name, once Telegram said it.
    bot: Option<String>,
    error: Option<String>,
}

struct LinkCode {
    code: String,
    until: Instant,
    wrong: u32,
}

/// What a chat is in the middle of: the next text it sends is a value for this.
#[derive(Clone, Debug, PartialEq)]
enum Awaiting {
    Field { id: String, field: String },
    NewProfile,
    FlowName(String),
    FlowDescription(String),
    FlowVar { flow: String, index: usize },
    RunValues,
    ScheduleRule,
}

#[derive(Clone, Debug, Default)]
struct Draft {
    flow: Option<String>,
    profiles: Vec<String>,
    vars: Map<String, Value>,
    page: usize,
}

#[derive(Default)]
struct Chat {
    awaiting: Option<Awaiting>,
    draft: Option<Draft>,
    /// The button that asked "are you sure?": only its own "yes" does it.
    confirm: Option<String>,
}

/// Held by the core: the bot's task, how it is doing, and each chat's state.
#[derive(Default)]
pub struct Telegram {
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// Telegram's address; tests point it at a stand-in.
    pub(crate) base: Mutex<Option<String>>,
    status: Mutex<BotStatus>,
    link: Mutex<Option<LinkCode>>,
    chats: Mutex<HashMap<i64, Chat>>,
    /// Runs started from a chat, so that chat hears how each ended.
    started: Mutex<HashMap<String, i64>>,
    /// Sign-ups that stopped for the person, waiting for the next look at the runs: (run id, message).
    notices: Mutex<Vec<(Option<String>, View)>>,
}

#[cfg(test)]
impl Telegram {
    pub(crate) fn queued_notice_texts(&self) -> Vec<String> {
        self.notices.lock().unwrap().iter().map(|(_, v)| v.text.clone()).collect()
    }
}

/// The most needs-you notices kept for the bot to send; more are dropped (the app shows them all).
const NOTICES_KEPT: usize = 20;

/// How many of the newest runs `watch` follows.
const WATCHED: usize = 40;

/// What `watch` remembers between its looks at the runs.
#[derive(Default)]
struct Watcher {
    /// Each run's status at the last look.
    last: HashMap<String, String>,
    /// Runs whose end was told (or ended before the bot started), and `run:profile` bot checks told.
    told: HashSet<String>,
    looked: bool,
}

impl Watcher {
    /// What to tell after a look at the newest runs, each with the chat its run was started from, if one was.
    /// `since`: when the bot started; a run that started after that and ended between two looks is told too.
    fn scan(&mut self, runs: &[Value], since: DateTime<Utc>, started: &Mutex<HashMap<String, i64>>) -> Vec<(Option<i64>, View)> {
        let first = !self.looked;
        self.looked = true;
        let mut out = Vec::new();
        for r in runs {
            let id = r["id"].as_str().unwrap_or("").to_string();
            let status = r["status"].as_str().unwrap_or("").to_string();
            let running = status == "running";
            let before = self.last.insert(id.clone(), status.clone());
            if first && !running {
                self.told.insert(id); // ended before the bot was there to see it
                continue;
            }
            let mine = started.lock().unwrap().get(&id).copied();
            let new_here = !first && before.is_none()
                && r["started_at"].as_str().and_then(|t| DateTime::parse_from_rfc3339(t).ok()).is_some_and(|t| t >= since);
            if !running && !self.told.contains(&id) && (before.as_deref() == Some("running") || mine.is_some() || new_here) {
                self.told.insert(id.clone());
                started.lock().unwrap().remove(&id);
                out.push((mine, run_ended(r)));
            }
            if running {
                for (i, it) in r["items"].as_array().into_iter().flatten().enumerate() {
                    let pid = it["profile_id"].as_str().unwrap_or("");
                    // A sign-up asking what to do on a screen it is stuck on: told once per question, with the answers.
                    let rescue = &it["rescue"];
                    if it["status"] == "paused" && rescue.is_object() && self.told.insert(format!("{id}:{pid}:r:{rescue}")) && !first {
                        out.push((mine, rescue_view(r, &id, i, it)));
                    }
                    let check = it["status"] == "paused" && it["note"].as_str().is_some_and(|n| n.starts_with("A bot check"));
                    // One already waiting when the bot started was told by the bot before it, if by any.
                    if check && self.told.insert(format!("{id}:{pid}")) && !first {
                        let text = format!("⏸ <b>{}</b> is waiting in <b>{}</b>: a bot check needs you.\nSolve it in the browser on your computer, then continue the run.",
                            esc(r["flow_name"].as_str().unwrap_or("")), esc(it["profile_name"].as_str().unwrap_or("")));
                        let row = shot_button(pid).into_iter().chain([b("Run details", format!("r:{id}"))]).collect();
                        out.push((mine, view(text, vec![row])));
                    }
                }
            }
        }
        // Runs only grow older: one gone from the newest is never seen again.
        let live: HashSet<&str> = runs.iter().filter_map(|r| r["id"].as_str()).collect();
        self.last.retain(|k, _| live.contains(k.as_str()));
        self.told.retain(|k| live.contains(k.split(':').next().unwrap_or("")));
        out
    }
}

// ---------------------------------------------------------------------------
// Settings and linked accounts
// ---------------------------------------------------------------------------

/// A bot token as @BotFather gives it (`123456789:AA…`), trimmed; empty is allowed (no bot).
pub fn check_token(token: &str) -> Result<String> {
    let t = token.trim();
    if t.is_empty() {
        return Ok(String::new());
    }
    let ok = t.split_once(':').is_some_and(|(id, secret)| {
        !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) && secret.len() >= 30
            && secret.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    });
    if !ok {
        bail!("That doesn't look like a Telegram bot token. @BotFather gives one like 123456789:AAH…");
    }
    Ok(t.to_string())
}

pub fn load_linked(c: &Connection) -> Result<Vec<Linked>> {
    let raw: Option<String> = c.query_row("SELECT value FROM settings WHERE key = 'telegram_users'", [], |r| r.get(0)).optional()?;
    Ok(raw.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
}

fn save_linked(c: &Connection, users: &[Linked]) -> Result<()> {
    c.execute(
        "INSERT INTO settings (key, value) VALUES ('telegram_users', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [serde_json::to_string(users)?],
    )?;
    Ok(())
}

impl Core {
    /// Stops the bot and starts it again with the settings as saved.
    pub async fn restart_telegram(self: &Arc<Self>) {
        let old = self.telegram.task.lock().unwrap().take();
        if let Some(h) = old {
            h.abort();
            let _ = h.await;
        }
        *self.telegram.status.lock().unwrap() = BotStatus::default();
        let Ok(s) = self.settings() else { return };
        if s.telegram_enabled && !s.telegram_token.is_empty() && !self.quitting() {
            let base = self.telegram.base.lock().unwrap().clone().unwrap_or_else(|| API.into());
            let bot = Arc::new(Bot { core: self.clone(), url: format!("{base}/bot{}", s.telegram_token), started: Utc::now() });
            let task = tokio::spawn(bot.run());
            // Two restarts at once (Masq starting while Settings is saved): the one that got here first had its bot
            // replaced, not left reading beside this one, where each would cut the other's reading short (409).
            if let Some(other) = self.telegram.task.lock().unwrap().replace(task) {
                other.abort();
            }
        }
        (self.notify)("telegram-changed", Value::Null);
    }

    /// For Settings: how the bot is doing, who is linked, and the link code if one is waiting.
    pub fn telegram_state(&self) -> Result<Value> {
        let s = self.settings()?;
        let status = self.telegram.status.lock().unwrap().clone();
        let link = self.telegram.link.lock().unwrap().as_ref().filter(|l| l.until > Instant::now())
            .map(|l| json!({ "code": l.code, "seconds_left": l.until.saturating_duration_since(Instant::now()).as_secs() }));
        Ok(json!({
            "enabled": s.telegram_enabled && !s.telegram_token.is_empty(),
            "connected": status.connected, "bot": status.bot, "error": status.error,
            "users": self.with_db(load_linked)?, "link": link,
        }))
    }

    /// A new one-time code; the one before stops working.
    pub fn telegram_link_code(&self) -> Result<Value> {
        let s = self.settings()?;
        if !s.telegram_enabled || s.telegram_token.is_empty() {
            bail!("Turn on the Telegram bot and save first.");
        }
        let code = format!("{:06}", rand::thread_rng().gen_range(0..1_000_000));
        *self.telegram.link.lock().unwrap() = Some(LinkCode { code: code.clone(), until: Instant::now() + LINK_TIME, wrong: 0 });
        (self.notify)("telegram-changed", Value::Null);
        self.telegram_state()
    }

    pub fn telegram_unlink(&self, id: i64) -> Result<()> {
        self.with_db(|c| {
            let mut users = load_linked(c)?;
            users.retain(|u| u.id != id);
            save_linked(c, &users)
        })?;
        self.telegram.chats.lock().unwrap().remove(&id);
        (self.notify)("telegram-changed", Value::Null);
        Ok(())
    }

    fn telegram_linked(&self, id: i64) -> bool {
        self.with_db(load_linked).map(|u| u.iter().any(|u| u.id == id)).unwrap_or(false)
    }

    /// A sign-up that stopped for the person (a phone number, a card, an ID check, or a screen nothing got past),
    /// for the chats: the one its run was started from, else everyone linked when Settings says to tell every run.
    /// Sent at the bot's next look at the runs.
    pub(crate) fn telegram_needs_you(&self, run: Option<&str>, profile: &str, site: &str, reason: &str, suggestion: &str) {
        if !self.settings().is_ok_and(|s| s.telegram_enabled) {
            return;
        }
        let mut t = format!("🙋 The sign-up on <b>{}</b> in <b>{}</b> needs you.", esc(site), esc(profile));
        if !reason.trim().is_empty() {
            t += &format!("\n{}", esc(&clip(reason.trim(), 400)));
        }
        if !suggestion.trim().is_empty() {
            t += &format!("\n\nThe AI suggests: {}", esc(&clip(suggestion.trim(), 400)));
        }
        let kb = run.map(|r| vec![vec![b("Run details", format!("r:{r}"))]]).unwrap_or_default();
        let mut q = self.telegram.notices.lock().unwrap();
        if q.len() < NOTICES_KEPT {
            q.push((run.map(String::from), view(t, kb)));
        }
    }

    /// Sends a Search Traffic alert emitted by a flow (`[telegram_alert] ...`) via the linked Telegram bot.
    pub(crate) fn telegram_search_alert(&self, run: Option<&str>, profile: &str, message: &str) {
        if !self.settings().is_ok_and(|s| s.telegram_enabled) {
            return;
        }
        let body = message.trim();
        if body.is_empty() {
            return;
        }
        let text = format!("🔎 <b>Search Traffic</b> ({})\n{}", esc(profile), esc(&clip(body, 600)));
        let kb = run.map(|r| vec![vec![b("Run details", format!("r:{r}"))]]).unwrap_or_default();
        let mut q = self.telegram.notices.lock().unwrap();
        if q.len() < NOTICES_KEPT {
            q.push((run.map(String::from), view(text, kb)));
        }
    }
}

// ---------------------------------------------------------------------------
// Talking to Telegram
// ---------------------------------------------------------------------------

/// Telegram said no. `code` is its HTTP-like error code (401 bad token, 409 someone else reads the updates).
#[derive(Debug)]
struct TgError {
    code: i64,
    text: String,
}

impl std::fmt::Display for TgError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Telegram: {}", self.text)
    }
}

impl std::error::Error for TgError {}

/// reqwest's errors name the address, which holds the bot token: never shown or kept.
fn net(e: reqwest::Error) -> anyhow::Error {
    anyhow!("Can't reach Telegram: {}", e.without_url())
}

type Kb = Vec<Vec<(String, String)>>;

struct View {
    text: String,
    kb: Kb,
}

fn view(text: impl Into<String>, kb: Kb) -> View {
    View { text: text.into(), kb }
}

fn b(label: impl Into<String>, data: impl Into<String>) -> (String, String) {
    (label.into(), data.into())
}

/// Telegram refuses a whole message over one bad button: an empty row (a pager with one page), an empty label, or
/// callback data over 64 bytes (an id longer than Masq makes, from a flow saved through the API). Those are left out.
fn markup(kb: &Kb) -> Value {
    let rows: Vec<Vec<Value>> = kb.iter()
        .map(|row| row.iter().filter(|(_, d)| !d.is_empty() && d.len() <= 64)
            .map(|(t, d)| json!({ "text": if t.trim().is_empty() { "(no name)" } else { t.as_str() }, "callback_data": d })).collect::<Vec<_>>())
        .filter(|row| !row.is_empty())
        .collect();
    json!({ "inline_keyboard": rows })
}

/// A Screenshot button for a part of a run, when it is a profile's: a phone or a cloud browser has none here.
fn shot_button(profile_id: &str) -> Option<(String, String)> {
    (!profile_id.is_empty() && !profile_id.contains(':')).then(|| b("Screenshot", format!("pv:{profile_id}")))
}

/// Where an answer goes: a chat, and the message to change in place when a button on it was pressed.
#[derive(Clone, Copy)]
struct Where {
    chat: i64,
    edit: Option<i64>,
}

struct Bot {
    core: Arc<Core>,
    /// Telegram's address with the token in it.
    url: String,
    started: DateTime<Utc>,
}

impl Bot {
    fn tg(&self) -> &Telegram {
        &self.core.telegram
    }

    fn set_status(&self, f: impl FnOnce(&mut BotStatus)) {
        let before = self.tg().status.lock().unwrap().clone();
        let mut st = self.tg().status.lock().unwrap();
        f(&mut st);
        let changed = st.connected != before.connected || st.error != before.error || st.bot != before.bot;
        drop(st);
        if changed {
            (self.core.notify)("telegram-changed", Value::Null);
        }
    }

    async fn call(&self, method: &str, body: Value, wait: Duration) -> Result<Value> {
        for attempt in 0..2 {
            let res = self.core.http.post(format!("{}/{method}", self.url)).json(&body).timeout(wait).send().await.map_err(net)?;
            let v: Value = res.json().await.map_err(net)?;
            if v["ok"] == true {
                return Ok(v["result"].clone());
            }
            if let Some(after) = v["parameters"]["retry_after"].as_u64().filter(|_| attempt == 0) {
                tokio::time::sleep(Duration::from_secs(after.min(30))).await;
                continue;
            }
            return Err(TgError { code: v["error_code"].as_i64().unwrap_or(0), text: v["description"].as_str().unwrap_or("it refused").to_string() }.into());
        }
        unreachable!()
    }

    async fn api(&self, method: &str, body: Value) -> Result<Value> {
        self.call(method, body, Duration::from_secs(30)).await
    }

    async fn send(&self, chat: i64, v: View) -> Result<()> {
        let mut body = json!({ "chat_id": chat, "text": fit(&v.text), "parse_mode": "HTML", "link_preview_options": { "is_disabled": true } });
        if !v.kb.is_empty() {
            body["reply_markup"] = markup(&v.kb);
        }
        self.api("sendMessage", body).await.map(|_| ())
    }

    /// Changes the message a button was on into `v`, or sends `v` when there is none (or it can't be changed).
    async fn show(&self, w: Where, v: View) -> Result<()> {
        if let Some(id) = w.edit {
            let body = json!({ "chat_id": w.chat, "message_id": id, "text": fit(&v.text), "parse_mode": "HTML",
                               "link_preview_options": { "is_disabled": true }, "reply_markup": markup(&v.kb) });
            match self.api("editMessageText", body).await {
                Ok(_) => return Ok(()),
                Err(e) if e.to_string().contains("not modified") => return Ok(()),
                Err(_) => {} // a photo's caption, or a message too old to change: a new one instead
            }
        }
        self.send(w.chat, v).await
    }

    async fn say(&self, chat: i64, text: impl Into<String>) {
        let _ = self.send(chat, view(text, vec![])).await;
    }

    async fn photo(&self, chat: i64, bytes: Vec<u8>, name: &str, caption: String, kb: Kb) -> Result<()> {
        let mime = if name.ends_with(".png") { "image/png" } else { "image/jpeg" };
        let form = |field: &str| -> Result<reqwest::multipart::Form> {
            let mut form = reqwest::multipart::Form::new()
                .text("chat_id", chat.to_string())
                .text("caption", fit_caption(&caption))
                .text("parse_mode", "HTML");
            if !kb.is_empty() {
                form = form.text("reply_markup", markup(&kb).to_string());
            }
            Ok(form.part(field.to_string(), reqwest::multipart::Part::bytes(bytes.clone()).file_name(name.to_string()).mime_str(mime)?))
        };
        for (method, field) in [("sendPhoto", "photo"), ("sendDocument", "document")] {
            // A picture Telegram won't take as a photo (too tall, too big) still arrives, as a file.
            let res = self.core.http.post(format!("{}/{method}", self.url)).multipart(form(field)?).timeout(Duration::from_secs(90)).send().await.map_err(net)?;
            let v: Value = res.json().await.map_err(net)?;
            if v["ok"] == true {
                return Ok(());
            }
            if method == "sendDocument" {
                bail!("Telegram didn't take the picture: {}", v["description"].as_str().unwrap_or("no reason given"));
            }
        }
        Ok(())
    }

    // ----- the loop ---------------------------------------------------------

    async fn run(self: Arc<Self>) {
        let me = loop {
            match self.api("getMe", json!({})).await {
                Ok(me) => break me,
                Err(e) => {
                    let refused = e.downcast_ref::<TgError>().is_some_and(|t| matches!(t.code, 401 | 404));
                    self.set_status(|s| {
                        s.connected = false;
                        s.error = Some(if refused { "Telegram didn't accept the bot token. Copy it again from @BotFather.".into() } else { format!("{e:#}") });
                    });
                    if refused {
                        return;
                    }
                    tokio::time::sleep(Duration::from_secs(20)).await;
                }
            }
        };
        let name = me["username"].as_str().unwrap_or("").to_string();
        self.set_status(|s| s.bot = Some(name));
        let _ = self.api("setMyCommands", json!({ "commands": COMMANDS.iter().map(|(c, d)| json!({ "command": c, "description": d })).collect::<Vec<_>>() })).await;
        // Reading stops for good only on a token Telegram refuses; then nothing more is told either.
        tokio::select! {
            _ = self.clone().poll() => {}
            _ = self.clone().watch() => {}
        }
    }

    async fn poll(self: Arc<Self>) {
        let mut offset: i64 = 0;
        let mut first = true;
        let mut pause = 5;
        loop {
            if self.core.quitting() {
                // Masq is closing: nothing more is taken. What came meanwhile is never confirmed to Telegram (that
                // takes the next ask), so the next start finds it, and says so if it waited long.
                return std::future::pending().await;
            }
            // The first ask takes what waited while Masq was closed, without waiting for more.
            let timeout = if first { 0 } else { 50 };
            let got = self.call("getUpdates", json!({ "offset": offset, "timeout": timeout, "allowed_updates": ["message", "callback_query"] }), Duration::from_secs(timeout + 20)).await;
            match got {
                Ok(_) if self.core.quitting() => {}
                Ok(updates) => {
                    pause = 5;
                    self.set_status(|s| {
                        s.connected = true;
                        s.error = None;
                    });
                    let updates = updates.as_array().cloned().unwrap_or_default();
                    for u in &updates {
                        offset = offset.max(u["update_id"].as_i64().unwrap_or(0) + 1);
                        let (bot, u, stale) = (self.clone(), u.clone(), first);
                        tokio::spawn(async move { bot.update(u, stale).await });
                    }
                    // Telegram gives at most 100 at a time: a full batch means more waited while Masq was closed.
                    first = first && updates.len() >= 100;
                }
                Err(e) => {
                    let code = e.downcast_ref::<TgError>().map(|t| t.code);
                    self.set_status(|s| {
                        s.connected = false;
                        s.error = Some(match code {
                            Some(401 | 404) => "Telegram didn't accept the bot token. Copy it again from @BotFather.".into(),
                            Some(409) => "Another program is reading this bot's messages (another Masq, or a webhook). Make a bot just for this Masq.".into(),
                            _ => format!("{e:#}"),
                        });
                    });
                    if matches!(code, Some(401 | 404)) {
                        return;
                    }
                    tokio::time::sleep(Duration::from_secs(pause)).await;
                    pause = (pause * 2).min(60);
                }
            }
        }
    }

    /// Tells chats how runs ended: a run started from a chat to that chat, others to everyone linked when Settings
    /// says so. A part of a run waiting on a bot check is told once, the same way.
    async fn watch(self: Arc<Self>) {
        let mut w = Watcher::default();
        loop {
            if let Ok(runs) = self.recent_runs() {
                for (chat, v) in w.scan(&runs, self.started, &self.tg().started) {
                    self.tell(chat, v).await;
                }
            }
            let queued: Vec<(Option<String>, View)> = std::mem::take(&mut *self.tg().notices.lock().unwrap());
            for (run, v) in queued {
                let chat = run.and_then(|r| self.tg().started.lock().unwrap().get(&r).copied());
                self.tell(chat, v).await;
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    }

    /// The newest runs as the list shows them, those in progress as they are now: only as many as are watched (a
    /// look every five seconds that read the hundred kept, logs and all, was mostly wasted).
    fn recent_runs(&self) -> Result<Vec<Value>> {
        let stored = self.core.with_db(|c| automation::list_runs(c, None, WATCHED))?;
        let live = self.core.active.lock().unwrap();
        Ok(stored.iter().map(|r| live.get(&r.id).unwrap_or(r).summary()).collect())
    }

    /// Who hears something: the chat a run was started from while it is still linked, else everyone linked when
    /// Settings says so.
    fn recipients(&self, chat: Option<i64>) -> Vec<i64> {
        let linked: Vec<i64> = self.core.with_db(load_linked).unwrap_or_default().iter().map(|u| u.id).collect();
        match chat {
            Some(c) => linked.into_iter().filter(|u| *u == c).collect(),
            None if self.core.settings().map(|s| s.telegram_notify).unwrap_or(false) => linked,
            None => vec![],
        }
    }

    async fn tell(&self, chat: Option<i64>, v: View) {
        for c in self.recipients(chat) {
            let _ = self.send(c, view(v.text.clone(), v.kb.clone())).await;
        }
    }

    // ----- one update -------------------------------------------------------

    async fn update(self: Arc<Self>, u: Value, stale: bool) {
        if let Some(msg) = u.get("message") {
            let (chat, from) = (msg["chat"]["id"].as_i64().unwrap_or(0), &msg["from"]);
            if msg["chat"]["type"] != "private" || chat == 0 {
                return; // groups and channels: never, whoever is in them
            }
            let user = from["id"].as_i64().unwrap_or(0);
            let text = msg["text"].as_str().unwrap_or("").trim().to_string();
            if !self.core.telegram_linked(user) {
                return self.unlinked(chat, from, &text).await;
            }
            let sent = msg["date"].as_i64().and_then(|t| Utc.timestamp_opt(t, 0).single()).unwrap_or_else(Utc::now);
            if stale && sent < self.started - chrono::Duration::seconds(90) {
                return self.say(chat, format!("Masq was closed when you sent “{}”. Send it again now that it's open.", esc(&clip(&text, 60)))).await;
            }
            if let Err(e) = self.text(chat, &text).await {
                if e.downcast_ref::<Missing>().is_some() {
                    // What it was asked for is gone (deleted in Masq meanwhile): the next text isn't taken for it.
                    self.chat(chat, |c| c.awaiting = None);
                }
                self.say(chat, format!("⚠️ {}", esc(&format!("{e:#}")))).await;
            }
        } else if let Some(q) = u.get("callback_query") {
            let user = q["from"]["id"].as_i64().unwrap_or(0);
            let chat = q["message"]["chat"]["id"].as_i64().unwrap_or(user);
            let data = q["data"].as_str().unwrap_or("").to_string();
            let linked = self.core.telegram_linked(user);
            let note = if !linked { "This Telegram account isn't linked to Masq." } else if stale { "Masq was closed when you pressed that. Press it again." } else { "" };
            let _ = self.api("answerCallbackQuery", json!({ "callback_query_id": q["id"], "text": note })).await;
            if !linked || stale || q["message"]["chat"]["type"] != "private" {
                return;
            }
            let w = Where { chat, edit: q["message"]["message_id"].as_i64() };
            if let Err(e) = self.button(w, &data).await {
                self.say(chat, format!("⚠️ {}", esc(&format!("{e:#}")))).await;
            }
        }
    }

    /// Someone not linked: a right code links them, anything else gets how to.
    async fn unlinked(&self, chat: i64, from: &Value, text: &str) {
        let code: String = text.trim_start_matches("/start").trim_start_matches("/link").trim().chars().filter(|c| !c.is_whitespace()).collect();
        if code.is_empty() || !code.bytes().all(|b| b.is_ascii_digit()) {
            return self.say(chat, "This bot belongs to a Masq app. To use it, open Masq → Settings → Telegram, press <b>Link a Telegram Account</b>, and send the code it shows here.").await;
        }
        let ok = {
            let mut link = self.tg().link.lock().unwrap();
            match link.as_mut() {
                Some(l) if l.until > Instant::now() && token_eq(l.code.as_bytes(), code.as_bytes()) => {
                    *link = None;
                    true
                }
                Some(l) => {
                    l.wrong += 1;
                    if l.wrong >= LINK_TRIES {
                        *link = None; // too many guesses: a new code has to be made in Masq
                    }
                    false
                }
                None => false,
            }
        };
        if !ok {
            return self.say(chat, "That code isn't right, or it has run out. Make a new one in Masq → Settings → Telegram.").await;
        }
        let name = [from["first_name"].as_str().unwrap_or(""), from["last_name"].as_str().unwrap_or("")].join(" ").trim().to_string();
        let user = Linked { id: from["id"].as_i64().unwrap_or(0), name, username: from["username"].as_str().unwrap_or("").into(), linked_at: Utc::now() };
        let saved = self.core.with_db(|c| {
            let mut users = load_linked(c)?;
            users.retain(|u| u.id != user.id);
            users.push(user);
            save_linked(c, &users)
        });
        (self.core.notify)("telegram-changed", Value::Null);
        if let Err(e) = saved {
            return self.say(chat, format!("⚠️ Masq couldn't save that: {}", esc(&format!("{e:#}")))).await;
        }
        self.say(chat, "✅ Linked. This chat can now run your Masq. Send /help to see what it can do.").await;
        let _ = self.send(chat, self.menu()).await;
    }

    fn chat<T>(&self, chat: i64, f: impl FnOnce(&mut Chat) -> T) -> T {
        f(self.tg().chats.lock().unwrap().entry(chat).or_default())
    }

    // ----- typed messages ---------------------------------------------------

    async fn text(&self, chat: i64, text: &str) -> Result<()> {
        let here = Where { chat, edit: None };
        if let Some(rest) = text.strip_prefix('/') {
            let (cmd, arg) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            let cmd = cmd.split('@').next().unwrap_or("").to_lowercase();
            let arg = arg.trim();
            if cmd != "cancel" {
                self.chat(chat, |c| c.awaiting = None);
            }
            return match cmd.as_str() {
                "start" | "menu" => self.show(here, self.menu()).await,
                "help" => self.show(here, help()).await,
                "profiles" if !arg.is_empty() => self.show(here, self.search(arg)?).await,
                "profiles" => self.show(here, self.profiles(0)?).await,
                "flows" => self.show(here, self.flows(0)?).await,
                "runs" => self.show(here, self.runs(0)?).await,
                "schedules" => self.show(here, self.schedules(None)?).await,
                "warmups" => self.show(here, self.warmups()?).await,
                "profile" | "open" | "close" | "shot" => self.by_name(chat, &cmd, arg).await,
                "flow" => match self.find_flow(arg)? {
                    Found::One(id) => self.show(here, self.flow(&id)?).await,
                    other => self.show(here, self.choose(other, "flow", "f")).await,
                },
                "new" if !arg.is_empty() => self.new_profile(chat, arg).await,
                "new" => self.ask(chat, Awaiting::NewProfile, "Send a name for the new profile. Put a proxy on a second line if it needs one.").await,
                "run" => self.quick_run(chat, arg).await,
                "signup" => self.signup(chat, arg).await,
                "accounts" if arg.is_empty() => self.show(here, self.accounts(None)?).await,
                "accounts" => match self.find_profile(arg)? {
                    Found::One(id) => self.show(here, self.accounts(Some(&id))?).await,
                    other => self.show(here, self.choose(other, "profile", "ac")).await,
                },
                "cancel" => {
                    let had = self.chat(chat, |c| c.awaiting.take().is_some());
                    self.say(chat, if had { "Left as it was." } else { "Nothing to cancel." }).await;
                    Ok(())
                }
                "unlink" => {
                    self.core.telegram_unlink(chat)?;
                    self.say(chat, "Unlinked. This chat can't use Masq any more until it is linked again from Settings.").await;
                    Ok(())
                }
                _ => self.show(here, view("I don't know that command.", vec![vec![b("Help", "h"), b("Menu", "m")]])).await,
            };
        }
        let awaiting = self.chat(chat, |c| c.awaiting.clone());
        match awaiting {
            Some(a) => self.answer(chat, a, text).await,
            None if text.is_empty() => self.show(here, self.menu()).await,
            None => self.show(here, self.search(text)?).await,
        }
    }

    async fn ask(&self, chat: i64, a: Awaiting, text: impl Into<String>) -> Result<()> {
        self.chat(chat, |c| c.awaiting = Some(a));
        self.send(chat, view(format!("{}\n\nSend /cancel to leave it.", text.into()), vec![])).await
    }

    async fn by_name(&self, chat: i64, cmd: &str, arg: &str) -> Result<()> {
        let here = Where { chat, edit: None };
        if arg.is_empty() {
            return self.show(here, self.profiles(0)?).await;
        }
        if cmd == "shot" && arg.eq_ignore_ascii_case("all") {
            return self.shots_of_all(chat).await;
        }
        let id = match self.find_profile(arg)? {
            Found::One(id) => id,
            other => {
                let prefix = match cmd { "open" => "po", "close" => "px", "shot" => "pv", _ => "p" };
                return self.show(here, self.choose(other, "profile", prefix)).await;
            }
        };
        match cmd {
            "open" => self.open(here, &id).await,
            "close" => self.close(here, &id).await,
            "shot" => self.shot(chat, &id).await,
            _ => self.show(here, self.profile(&id)?).await,
        }
    }

    /// A value the chat was asked for.
    async fn answer(&self, chat: i64, a: Awaiting, text: &str) -> Result<()> {
        let here = Where { chat, edit: None };
        let done = |c: &mut Chat| c.awaiting = None;
        match a {
            Awaiting::Field { id, field } => {
                let p = self.core.get(&id)?;
                let fields = set_field(&p, &field, text)?;
                self.core.update(&id, fields)?;
                (self.core.notify)("profiles-changed", json!(id));
                self.chat(chat, done);
                self.say(chat, format!("Saved {} for <b>{}</b>.{}", field_name(&field), esc(&self.core.get(&id)?.fields.name), open_note(&self.core, &id))).await;
                self.show(here, self.edit_profile(&id)?).await
            }
            Awaiting::NewProfile => {
                self.chat(chat, done);
                self.new_profile(chat, text).await
            }
            Awaiting::FlowName(fid) => {
                let name = text.trim();
                if name.is_empty() {
                    bail!("Send a name with some letters in it.");
                }
                self.change_flow(&fid, |f| {
                    f["name"] = json!(name);
                    Ok(())
                })?;
                self.chat(chat, done);
                self.show(here, self.flow(&fid)?).await
            }
            Awaiting::FlowDescription(fid) => {
                let d = if text.trim() == "-" { "" } else { text.trim() };
                self.change_flow(&fid, |f| {
                    f["description"] = json!(d);
                    Ok(())
                })?;
                self.chat(chat, done);
                self.show(here, self.flow(&fid)?).await
            }
            Awaiting::FlowVar { flow, index } => {
                self.change_flow(&flow, |f| {
                    let var = f["vars"].get_mut(index).ok_or(Missing("That value is gone from the flow."))?;
                    if var["type"] == "secret" {
                        bail!("Secret values are set in Masq, not here.");
                    }
                    var["default"] = typed(var["type"].as_str().unwrap_or("text"), text)?;
                    Ok(())
                })?;
                self.chat(chat, done);
                self.show(here, self.flow_values(&flow)?).await
            }
            Awaiting::RunValues => {
                let flow = self.chat(chat, |c| c.draft.as_ref().and_then(|d| d.flow.clone())).ok_or(Missing("Choose a flow first."))?;
                let f = self.flow_of(&flow)?;
                let mut got = Map::new();
                for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
                    let (name, value) = line.split_once('=').ok_or_else(|| anyhow!("Send each value as name = value, one per line."))?;
                    let name = name.trim();
                    let var = f["vars"].as_array().into_iter().flatten().find(|v| v["name"] == name)
                        .ok_or_else(|| anyhow!("{name:?} isn't a value of this flow."))?;
                    if var["type"] == "secret" {
                        bail!("{name} is secret: Masq uses the one saved in it. Change it in Masq.");
                    }
                    got.insert(name.to_string(), typed(var["type"].as_str().unwrap_or("text"), value.trim())?);
                }
                self.chat(chat, |c| {
                    c.awaiting = None;
                    if let Some(d) = c.draft.as_mut() {
                        d.vars.extend(got);
                    }
                });
                self.show(here, self.draft(chat)?).await
            }
            Awaiting::ScheduleRule => {
                let rule = parse_rule(text)?;
                let d = self.chat(chat, |c| c.draft.clone()).ok_or(Missing("Choose a flow and profiles first."))?;
                let flow = d.flow.ok_or(Missing("Choose a flow first."))?;
                let s = self.core.save_schedule(Schedule {
                    id: String::new(), flow_id: flow.clone(), profile_ids: d.profiles, phone_ids: vec![], rule, enabled: true, concurrency: 3,
                    last_run: None, next: None, note: None, ..Default::default()
                })?;
                self.chat(chat, |c| {
                    c.awaiting = None;
                    c.draft = None;
                });
                self.say(chat, format!("✅ Scheduled: {}. Next run {}.", esc(&rule_text(&s.rule)), s.next.map(when).unwrap_or_else(|| "not set".into()))).await;
                self.show(here, self.schedules(Some(&flow))?).await
            }
        }
    }

    async fn new_profile(&self, chat: i64, text: &str) -> Result<()> {
        let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
        let name = lines.next().unwrap_or("").to_string();
        if name.is_empty() {
            bail!("Send a name for the new profile.");
        }
        let proxy = lines.next().unwrap_or("").to_string();
        let p = self.core.create(ProfileFields { name, proxy, ..Default::default() })?;
        (self.core.notify)("profiles-changed", json!(p.id));
        self.say(chat, format!("✅ Made <b>{}</b>.", esc(&p.fields.name))).await;
        self.show(Where { chat, edit: None }, self.profile(&p.id)?).await
    }

    /// `/run Flow on Shop 1, Shop 2`: the run's screen with those chosen, to press Run on.
    async fn quick_run(&self, chat: i64, arg: &str) -> Result<()> {
        let here = Where { chat, edit: None };
        if arg.is_empty() {
            return self.show(here, self.flows(0)?).await;
        }
        // A flow's own name may have " on " in it (Check on stock): all of it is tried as the flow first.
        let (flow_q, profiles_q) = match arg.rfind(" on ") {
            Some(i) if !matches!(self.find_flow(arg.trim())?, Found::One(_)) => (&arg[..i], &arg[i + 4..]),
            _ => (arg, ""),
        };
        let flow = match self.find_flow(flow_q.trim())? {
            Found::One(id) => id,
            other => return self.show(here, self.choose(other, "flow", "fr")).await,
        };
        let mut chosen = Vec::new();
        for q in profiles_q.split(',').map(str::trim).filter(|q| !q.is_empty()) {
            match self.find_profile(q)? {
                Found::One(id) => chosen.push(id),
                Found::None => bail!("No profile is called {q:?}."),
                Found::Many(_) => bail!("More than one profile matches {q:?}. Use its whole name."),
            }
        }
        self.chat(chat, |c| c.draft = Some(Draft { flow: Some(flow), profiles: chosen, ..Default::default() }));
        self.show(here, self.draft(chat)?).await
    }

    /// `/signup site.com Shop 1`: signs the profile up on the site, and tells this chat how it went. Several sites
    /// go with commas and no spaces: `/signup a.com,b.org Shop 1`.
    async fn signup(&self, chat: i64, arg: &str) -> Result<()> {
        let Some((site, name)) = arg.split_once(char::is_whitespace).map(|(s, n)| (s.trim(), n.trim())).filter(|(_, n)| !n.is_empty()) else {
            bail!("Send the site and the profile, like /signup example.com Shop 1.");
        };
        let sites: Vec<String> = site.split(',').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
        let id = match self.find_profile(name)? {
            Found::One(id) => id,
            Found::None => bail!("No profile is called {name:?}."),
            Found::Many(_) => bail!("More than one profile matches {name:?}. Use its whole name."),
        };
        let run = self.core.signup_sites_start(&id, &sites, Value::Null, "telegram").await?;
        self.tg().started.lock().unwrap().insert(run.clone(), chat);
        let p = self.core.get(&id)?;
        self.show(Where { chat, edit: None }, view(format!("▶️ Signing <b>{}</b> up on <b>{}</b>. I'll tell you here when it ends, or if it needs you.", esc(&p.fields.name), esc(&sites.join(", "))),
                                                  vec![vec![b("Run details", format!("r:{run}")), b("Menu", "m")]])).await
    }

    // ----- buttons ----------------------------------------------------------

    async fn button(&self, w: Where, data: &str) -> Result<()> {
        let mut parts = data.splitn(3, ':');
        let (op, a, c) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let page = || a.parse::<usize>().unwrap_or(0);
        // A "yes" works only right after its own question.
        let asked = |key: String| self.chat(w.chat, |ch| ch.confirm.take() == Some(key));
        if !matches!(op, "pD" | "fX" | "sX") {
            self.chat(w.chat, |ch| ch.confirm = None);
        }
        match op {
            "m" => self.show(w, self.menu()).await,
            "h" => self.show(w, help()).await,
            "pl" => self.show(w, self.profiles(page())?).await,
            "p" => self.show(w, self.profile(a)?).await,
            "po" => self.open(w, a).await,
            "px" => self.close(w, a).await,
            "pv" => self.shot(w.chat, a).await,
            "sa" => self.shots_of_all(w.chat).await,
            "pe" => self.show(w, self.edit_profile(a)?).await,
            "pf" => {
                let p = self.core.get(a)?;
                self.ask(w.chat, Awaiting::Field { id: a.into(), field: c.into() }, field_prompt(&p, c)).await
            }
            "pt" => {
                let p = self.core.get(a)?;
                let mut f = p.fields.clone();
                match c {
                    "humanize" => f.humanize = !f.humanize,
                    "auto_launch" => f.auto_launch = !f.auto_launch,
                    "geoip" => f.geoip = !f.geoip,
                    "restore_tabs" => f.restore_tabs = !f.restore_tabs,
                    _ => bail!("That can't be switched here."),
                }
                self.core.update(a, f)?;
                (self.core.notify)("profiles-changed", json!(a));
                self.show(w, self.edit_profile(a)?).await
            }
            "pg" => self.show(w, self.groups(a)?).await,
            "pG" => {
                let p = self.core.get(a)?;
                let groups = self.core.groups()?;
                // The button holds the start of the group's id (all of it with the profile's is over 64 bytes): a
                // place in the list would pick another group once one is added or deleted in Masq meanwhile.
                let gid = if c == "n" { None } else {
                    let found: Vec<_> = groups.iter().filter(|g| !c.is_empty() && g.id.starts_with(c)).collect();
                    match found.as_slice() {
                        [g] => Some(g.id.clone()),
                        _ => bail!(Missing("That group is gone. Open Group again.")),
                    }
                };
                self.core.set_group(std::slice::from_ref(&p.id), gid)?;
                (self.core.notify)("profiles-changed", json!(a));
                self.show(w, self.edit_profile(a)?).await
            }
            "pd" => {
                let p = self.core.get(a)?;
                self.chat(w.chat, |ch| ch.confirm = Some(format!("pd:{a}")));
                let open = if self.is_open(a) { " Its browser is open and will be closed." } else { "" };
                self.show(w, view(format!("Delete <b>{}</b>?{open}\nIts browser data goes to the Trash on your computer.", esc(&p.fields.name)),
                                  vec![vec![b("Yes, delete it", format!("pD:{a}")), b("Cancel", format!("p:{a}"))]])).await
            }
            "pD" => {
                if !asked(format!("pd:{a}")) {
                    bail!("That button has run out. Open the profile and press Delete again.");
                }
                let name = self.core.get(a)?.fields.name;
                self.core.delete(&[a.to_string()]).await?;
                (self.core.notify)("profiles-changed", json!(a));
                self.show(w, view(format!("🗑 Deleted <b>{}</b>.", esc(&name)), vec![vec![b("« Profiles", "pl:0")]])).await
            }
            "pk" => {
                let p = self.core.clone_profile(a)?;
                (self.core.notify)("profiles-changed", json!(p.id));
                self.show(Where { chat: w.chat, edit: None }, self.profile(&p.id)?).await
            }
            "pn" => self.ask(w.chat, Awaiting::NewProfile, "Send a name for the new profile. Put a proxy on a second line if it needs one.").await,
            "pr" => {
                self.core.get(a)?;
                self.chat(w.chat, |ch| ch.draft = Some(Draft { profiles: vec![a.to_string()], ..Default::default() }));
                self.show(w, self.pick_flow(0)?).await
            }
            "pq" => self.show(w, self.pick_flow(page())?).await,
            "rq" => {
                self.core.flows()?.iter().find(|f| f["id"] == a).ok_or_else(|| anyhow!("That flow no longer exists."))?;
                self.chat(w.chat, |ch| ch.draft.get_or_insert_with(Draft::default).flow = Some(a.to_string()));
                self.show(w, self.draft(w.chat)?).await
            }
            "fl" => self.show(w, self.flows(page())?).await,
            "f" => self.show(w, self.flow(a)?).await,
            "fr" => {
                self.flow_of(a)?;
                self.chat(w.chat, |ch| ch.draft = Some(Draft { flow: Some(a.to_string()), ..Default::default() }));
                self.show(w, self.draft(w.chat)?).await
            }
            "fe" => self.show(w, self.edit_flow(a)?).await,
            "fn" => self.ask(w.chat, Awaiting::FlowName(a.into()), format!("Send a new name for <b>{}</b>.", esc(self.flow_of(a)?["name"].as_str().unwrap_or("")))).await,
            "fd" => self.ask(w.chat, Awaiting::FlowDescription(a.into()), "Send a new description, or - for none.").await,
            "fv" => self.show(w, self.flow_values(a)?).await,
            "fV" => {
                let f = self.flow_of(a)?;
                let i = c.parse::<usize>().unwrap_or(usize::MAX);
                let var = f["vars"].get(i).ok_or_else(|| anyhow!("That value is gone from the flow."))?;
                if var["type"] == "secret" {
                    bail!("Secret values are set in Masq, not here.");
                }
                let now = var.get("default").map(show_value).unwrap_or_else(|| "nothing".into());
                self.ask(w.chat, Awaiting::FlowVar { flow: a.into(), index: i },
                         format!("Send the value for <b>{}</b> ({}). Now: {}", esc(var["name"].as_str().unwrap_or("")), type_hint(var["type"].as_str().unwrap_or("text")), esc(&now))).await
            }
            "fs" => self.show(w, self.flow_steps(a, c.parse().unwrap_or(0))?).await,
            "fT" => {
                let i = c.parse::<usize>().unwrap_or(usize::MAX);
                self.change_flow(a, |f| {
                    let step = f["steps"].get_mut(i).ok_or_else(|| anyhow!("That step is gone from the flow."))?;
                    let off = step["disabled"].as_bool().unwrap_or(false);
                    step["disabled"] = json!(!off);
                    Ok(())
                })?;
                self.show(w, self.flow_steps(a, i / 10)?).await
            }
            "fp" | "fo" => {
                self.change_flow(a, |f| {
                    if !f["settings"].is_object() {
                        f["settings"] = json!({});
                    }
                    if op == "fp" {
                        let next = match f["settings"]["pace"].as_str().unwrap_or("normal") { "careful" => "normal", "normal" => "quick", "quick" => "distracted", _ => "careful" };
                        f["settings"]["pace"] = json!(next);
                    } else {
                        let next = if f["settings"]["on_error"].as_str().unwrap_or("stop") == "stop" { "continue" } else { "stop" };
                        f["settings"]["on_error"] = json!(next);
                    }
                    Ok(())
                })?;
                self.show(w, self.edit_flow(a)?).await
            }
            "fS" => self.show(w, self.schedules(Some(a))?).await,
            "fR" => self.show(w, self.runs_of(Some(a), c.parse().unwrap_or(0))?).await,
            "fc" => {
                let mut f = self.flow_of(a)?;
                f["id"] = json!("");
                f["name"] = json!(format!("{} copy", f["name"].as_str().unwrap_or("Flow")));
                let saved = self.core.save_flow(f)?;
                self.show(Where { chat: w.chat, edit: None }, self.flow(saved["id"].as_str().unwrap_or(""))?).await
            }
            "fx" => {
                let f = self.flow_of(a)?;
                self.chat(w.chat, |ch| ch.confirm = Some(format!("fx:{a}")));
                self.show(w, view(format!("Delete the flow <b>{}</b>, with its schedules and each profile's values for it? Past runs stay in the history.", esc(f["name"].as_str().unwrap_or(""))),
                                  vec![vec![b("Yes, delete it", format!("fX:{a}")), b("Cancel", format!("f:{a}"))]])).await
            }
            "fX" => {
                if !asked(format!("fx:{a}")) {
                    bail!("That button has run out. Open the flow and press Delete again.");
                }
                let name = self.flow_of(a)?["name"].as_str().unwrap_or("").to_string();
                self.core.delete_flow(a)?;
                self.show(w, view(format!("🗑 Deleted the flow <b>{}</b>.", esc(&name)), vec![vec![b("« Flows", "fl:0")]])).await
            }
            "d" => self.show(w, self.draft(w.chat)?).await,
            "dp" => {
                self.chat(w.chat, |ch| ch.draft.get_or_insert_with(Draft::default).page = page());
                self.show(w, self.draft_profiles(w.chat)?).await
            }
            "dt" => {
                self.core.get(a)?;
                self.chat(w.chat, |ch| {
                    let d = ch.draft.get_or_insert_with(Draft::default);
                    if let Some(i) = d.profiles.iter().position(|p| p == a) {
                        d.profiles.remove(i);
                    } else {
                        d.profiles.push(a.to_string());
                    }
                });
                self.show(w, self.draft_profiles(w.chat)?).await
            }
            "da" | "dn" => {
                let all: Vec<String> = if op == "da" { self.core.list()?.into_iter().map(|p| p.id).collect() } else { vec![] };
                self.chat(w.chat, |ch| ch.draft.get_or_insert_with(Draft::default).profiles = all);
                self.show(w, self.draft_profiles(w.chat)?).await
            }
            "dv" => {
                let flow = self.chat(w.chat, |ch| ch.draft.as_ref().and_then(|d| d.flow.clone())).ok_or_else(|| anyhow!("Choose a flow first."))?;
                let f = self.flow_of(&flow)?;
                let names: Vec<String> = f["vars"].as_array().into_iter().flatten().filter(|v| v["type"] != "secret")
                    .map(|v| format!("{} ({})", v["name"].as_str().unwrap_or(""), type_hint(v["type"].as_str().unwrap_or("text")))).collect();
                if names.is_empty() {
                    bail!("This flow has no values to set.");
                }
                self.ask(w.chat, Awaiting::RunValues, format!("Send values for this run, one per line, like\n<code>name = value</code>\n\nThis flow has: {}", esc(&names.join(", ")))).await
            }
            "ds" => {
                let ready = self.chat(w.chat, |ch| ch.draft.as_ref().is_some_and(|d| d.flow.is_some() && !d.profiles.is_empty()));
                if !ready {
                    bail!("Choose the flow and at least one profile first.");
                }
                self.ask(w.chat, Awaiting::ScheduleRule, "When should it run? Send one of:\n<code>daily 09:30</code>\n<code>weekdays 18:00</code>\n<code>mon,wed,fri 07:15</code>\n<code>every 90</code> (minutes) or <code>every 2 hours</code>\n<code>once 2026-12-24 10:00</code>\n\nTimes are your computer's.").await
            }
            "dg" => {
                let d = self.chat(w.chat, |ch| ch.draft.clone()).ok_or_else(|| anyhow!("That run was already started or dropped."))?;
                let flow = d.flow.clone().ok_or_else(|| anyhow!("Choose a flow first."))?;
                if d.profiles.is_empty() {
                    bail!("Choose at least one profile.");
                }
                let req = RunRequest { flow_id: Some(flow), profile_ids: d.profiles.clone(), vars: d.vars, trigger: Some("telegram".into()), ..Default::default() };
                let id = self.core.run_start(req).await?;
                self.tg().started.lock().unwrap().insert(id.clone(), w.chat);
                self.chat(w.chat, |ch| ch.draft = None);
                self.show(w, view(format!("▶️ Started on {}. I'll tell you here when it ends.", plural(d.profiles.len(), "profile")),
                                  vec![vec![b("Run details", format!("r:{id}")), b("Menu", "m")]])).await
            }
            "rl" => self.show(w, self.runs(page())?).await,
            "r" => self.show(w, self.run_view(a)?).await,
            "rx" => {
                self.core.run_stop(a).await?;
                tokio::time::sleep(Duration::from_millis(600)).await;
                self.show(w, self.run_view(a)?).await
            }
            "rk" => {
                let run = self.core.run(a)?;
                let it = run.items.get(c.parse::<usize>().unwrap_or(usize::MAX)).ok_or_else(|| anyhow!("That part of the run is gone."))?;
                self.core.run_ctl(a, &it.profile_id, "resume").await?;
                tokio::time::sleep(Duration::from_millis(600)).await;
                self.show(w, self.run_view(a)?).await
            }
            "ri" => self.run_pictures(w.chat, a).await,
            "ra" => {
                // "ra:<run>:<item><d|s|x>": an answer to a sign-up waiting on a stuck screen.
                let Some(last) = c.chars().last() else { bail!("That button is from an older Masq. Send /menu.") };
                let value = match last { 'd' => "do", 's' => "self", 'x' => "stop", _ => bail!("That button is from an older Masq. Send /menu.") };
                let run = self.core.run(a)?;
                let it = run.items.get(c[..c.len() - 1].parse::<usize>().unwrap_or(usize::MAX)).ok_or_else(|| anyhow!("That part of the run is gone."))?;
                if !run.active() || it.rescue.is_none() {
                    bail!("That sign-up isn't waiting for an answer any more.");
                }
                self.core.run_answer(a, &it.profile_id, value).await?;
                tokio::time::sleep(Duration::from_millis(600)).await;
                self.show(w, self.run_view(a)?).await
            }
            "al" => self.show(w, self.accounts(None)?).await,
            "ac" => self.show(w, self.accounts(Some(a))?).await,
            "sl" => self.show(w, self.schedules(None)?).await,
            "st" => {
                let mut s = self.schedule_of(a)?;
                s.enabled = !s.enabled;
                let flow = s.flow_id.clone();
                self.core.save_schedule(s)?;
                self.show(w, self.schedules(if c == "f" { Some(&flow) } else { None })?).await
            }
            "sx" => {
                let s = self.schedule_of(a)?;
                self.chat(w.chat, |ch| ch.confirm = Some(format!("sx:{a}")));
                // From a flow's schedules ("sx:<id>:f"), Cancel and the list after go back to that flow's.
                let (yes, back) = if c == "f" { (format!("sX:{a}:f"), format!("fS:{}", s.flow_id)) } else { (format!("sX:{a}"), "sl".to_string()) };
                self.show(w, view(format!("Delete the schedule “{}” of <b>{}</b>?", esc(&rule_text(&s.rule)), esc(&self.schedule_name(&s))),
                                  vec![vec![b("Yes, delete it", yes), b("Cancel", back)]])).await
            }
            "sX" => {
                if !asked(format!("sx:{a}")) {
                    bail!("That button has run out. Press Delete again.");
                }
                let flow = self.schedule_of(a)?.flow_id;
                self.core.delete_schedule(a)?;
                self.show(w, self.schedules(if c == "f" { Some(&flow) } else { None })?).await
            }
            "wl" => self.show(w, self.warmups()?).await,
            "w" => self.show(w, self.warmup(a)?).await,
            "wp" | "wr" | "wn" => {
                match op {
                    "wp" => self.core.warmup_pause(a)?,
                    "wr" => self.core.warmup_resume(a)?,
                    _ => self.core.warmup_run_now(a)?,
                };
                self.show(w, self.warmup(a)?).await
            }
            _ => bail!("That button is from an older Masq. Send /menu."),
        }
    }

    // ----- doing things -----------------------------------------------------

    fn is_open(&self, id: &str) -> bool {
        matches!(self.core.sup.status(id).status, Status::Running | Status::Starting)
    }

    async fn open(&self, w: Where, id: &str) -> Result<()> {
        let p = self.core.get(id)?;
        if self.core.sup.status(id).status == Status::Running {
            return self.show(w, self.profile(id)?).await;
        }
        self.say(w.chat, format!("Opening <b>{}</b>…", esc(&p.fields.name))).await;
        self.core.start(id).await.map_err(|e| anyhow!("Couldn't open {}: {e:#}", p.fields.name))?;
        self.show(Where { chat: w.chat, edit: None }, self.profile(id)?).await
    }

    async fn close(&self, w: Where, id: &str) -> Result<()> {
        let p = self.core.get(id)?;
        self.core.sup.stop(id).await.map_err(|e| anyhow!("Couldn't close {}: {e:#}", p.fields.name))?;
        self.show(w, self.profile(id)?).await
    }

    /// What the browser shows now, or how it looked when it was last closed.
    async fn shot(&self, chat: i64, id: &str) -> Result<()> {
        let p = self.core.get(id)?;
        let again = vec![vec![b("Screenshot again", format!("pv:{id}")), b("Profile", format!("p:{id}"))]];
        if self.core.sup.status(id).status == Status::Starting {
            bail!("{} is still opening. Ask for a screenshot again in a moment.", p.fields.name);
        }
        if self.core.sup.status(id).status == Status::Running {
            let look = self.core.ai_look(id, true).await.map_err(|e| anyhow!("Couldn't take a screenshot of {}: {e:#}", p.fields.name))?;
            let Some(shot) = look["shot"].as_str() else {
                bail!("{}", look["shot_note"].as_str().or(look["note"].as_str()).unwrap_or("The window couldn't be captured."));
            };
            let bytes = base64::engine::general_purpose::STANDARD.decode(shot)?;
            let tabs = look["tabs"].as_array().map_or(0, Vec::len);
            let caption = format!("<b>{}</b>\n{}\n{}{}", esc(&p.fields.name), esc(&clip(look["title"].as_str().unwrap_or(""), 120)), esc(&clip(look["url"].as_str().unwrap_or(""), 300)),
                                  if tabs > 1 { format!("\n{tabs} tabs open; this is the one in front.") } else { String::new() });
            return self.photo(chat, bytes, "screenshot.jpg", caption, again).await;
        }
        let Some(data) = self.core.preview(id) else {
            return self.send(chat, view(format!("<b>{}</b> is closed and has no picture yet. Open it to take a screenshot.", esc(&p.fields.name)),
                                        vec![vec![b("Open", format!("po:{id}"))]])).await;
        };
        let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim_start_matches("data:image/jpeg;base64,"))?;
        let caption = format!("<b>{}</b> is closed. This is how it looked when it was last closed.", esc(&p.fields.name));
        self.photo(chat, bytes, "preview.jpg", caption, vec![vec![b("Open", format!("po:{id}")), b("Profile", format!("p:{id}"))]]).await
    }

    async fn shots_of_all(&self, chat: i64) -> Result<()> {
        let open: Vec<Profile> = self.core.list()?.into_iter().filter(|p| self.core.sup.status(&p.id).status == Status::Running).collect();
        if open.is_empty() {
            return self.send(chat, view("No profile is open.", vec![vec![b("Profiles", "pl:0")]])).await;
        }
        for p in open.iter().take(10) {
            if let Err(e) = self.shot(chat, &p.id).await {
                self.say(chat, format!("⚠️ {}", esc(&format!("{e:#}")))).await;
            }
        }
        if open.len() > 10 {
            self.say(chat, format!("{} more are open. Ask for each by name: /shot name", open.len() - 10)).await;
        }
        Ok(())
    }

    async fn run_pictures(&self, chat: i64, id: &str) -> Result<()> {
        let run = self.core.run(id)?;
        let shots: Vec<_> = run.items.iter().filter_map(|i| i.screenshot.as_ref().map(|s| (i.profile_name.clone(), s.clone()))).collect();
        if shots.is_empty() {
            bail!("This run has no pictures: Masq takes one only where a step fails.");
        }
        for (name, path) in shots.iter().take(8) {
            let Ok(bytes) = std::fs::read(path) else { continue };
            let file = if path.ends_with(".png") { "failed.png" } else { "failed.jpg" };
            self.photo(chat, bytes, file, format!("<b>{}</b> where it failed", esc(name)), vec![]).await?;
        }
        Ok(())
    }

    fn change_flow(&self, id: &str, f: impl FnOnce(&mut Value) -> Result<()>) -> Result<()> {
        if self.core.active.lock().unwrap().values().any(|r| r.flow_id == id) {
            bail!("This flow is running. Change it once the run ends.");
        }
        let mut flow = self.flow_of(id)?;
        f(&mut flow)?;
        self.core.save_flow(flow)?;
        Ok(())
    }

    fn flow_of(&self, id: &str) -> Result<Value> {
        self.core.with_db(|c| automation::get_flow(c, id))
    }

    fn flow_name(&self, id: &str) -> String {
        self.flow_of(id).ok().and_then(|f| f["name"].as_str().map(String::from)).unwrap_or_else(|| "a deleted flow".into())
    }

    /// What a schedule runs: its flow, or its run plan.
    fn schedule_name(&self, s: &Schedule) -> String {
        match s.plan_id.as_deref() {
            Some(plan) => match self.core.plans().ok().and_then(|ps| ps.into_iter().find(|p| p.id == plan)) {
                Some(p) => format!("Run plan: {}", p.name),
                None => "a deleted run plan".into(),
            },
            None => self.flow_name(&s.flow_id),
        }
    }

    fn schedule_of(&self, id: &str) -> Result<Schedule> {
        self.core.schedules()?.into_iter().find(|s| s.id == id).ok_or_else(|| anyhow!("That schedule no longer exists."))
    }

    fn find_profile(&self, q: &str) -> Result<Found> {
        let all = self.core.list()?;
        Ok(find(all.iter().map(|p| (p.id.clone(), p.fields.name.clone())).collect(), q))
    }

    fn find_flow(&self, q: &str) -> Result<Found> {
        let all = self.core.flows()?;
        Ok(find(all.iter().map(|f| (f["id"].as_str().unwrap_or("").to_string(), f["name"].as_str().unwrap_or("").to_string())).collect(), q))
    }

    fn choose(&self, found: Found, what: &str, prefix: &str) -> View {
        match found {
            Found::None => view(format!("No {what} has that name."), vec![vec![b("Menu", "m")]]),
            Found::One(id) => view("", vec![vec![b("Open", format!("{prefix}:{id}"))]]),
            Found::Many(list) => {
                let more = if list.len() > 12 { "\nNot all are shown: send more of the name." } else { "" };
                let mut kb: Kb = list.into_iter().take(12).map(|(id, name)| vec![b(name, format!("{prefix}:{id}"))]).collect();
                kb.push(vec![b("Menu", "m")]);
                view(format!("Which {what}?{more}"), kb)
            }
        }
    }

    // ----- screens ----------------------------------------------------------

    fn menu(&self) -> View {
        let ps = self.core.list().unwrap_or_default();
        let open = ps.iter().filter(|p| self.core.sup.status(&p.id).status == Status::Running).count();
        let flows = self.core.flows().map(|f| f.len()).unwrap_or(0);
        let going = self.core.active.lock().unwrap().len();
        let text = format!("<b>Masq</b>\n{}, {open} open\n{}\n{}", plural(ps.len(), "profile"), plural(flows, "flow"),
                           if going == 0 { "No run going".to_string() } else { format!("{} going", plural(going, "run")) });
        view(text, vec![
            vec![b("Profiles", "pl:0"), b("Flows", "fl:0")],
            vec![b("Runs", "rl:0"), b("Schedules", "sl")],
            vec![b("Warm-ups", "wl"), b("Accounts", "al")],
            vec![b("Screenshot open profiles", "sa")],
            vec![b("New profile", "pn"), b("Help", "h")],
        ])
    }

    fn profiles(&self, page: usize) -> Result<View> {
        let ps = self.core.list()?;
        if ps.is_empty() {
            return Ok(view("No profiles yet.", vec![vec![b("New profile", "pn"), b("Menu", "m")]]));
        }
        let pages = ps.len().div_ceil(PAGE);
        let page = page.min(pages - 1);
        let open = ps.iter().filter(|p| self.core.sup.status(&p.id).status == Status::Running).count();
        let mut kb: Kb = ps.iter().skip(page * PAGE).take(PAGE).map(|p| vec![b(format!("{} {}", dot(self.core.sup.status(&p.id).status), p.fields.name), format!("p:{}", p.id))]).collect();
        kb.push(pager("pl", page, pages));
        kb.push(vec![b("New profile", "pn"), b("Menu", "m")]);
        Ok(view(format!("<b>Profiles</b>: {}, {open} open{}", ps.len(), if pages > 1 { format!("\nPage {} of {pages}", page + 1) } else { String::new() }), kb))
    }

    fn search(&self, q: &str) -> Result<View> {
        let ql = q.to_lowercase();
        let ps: Vec<Profile> = self.core.list()?.into_iter().filter(|p| p.fields.name.to_lowercase().contains(&ql)).collect();
        let fs: Vec<Value> = self.core.flows()?.into_iter().filter(|f| f["name"].as_str().unwrap_or("").to_lowercase().contains(&ql)).collect();
        if ps.is_empty() && fs.is_empty() {
            return Ok(view(format!("Nothing is called “{}”. Send /help to see what I can do.", esc(q)), vec![vec![b("Menu", "m"), b("Help", "h")]]));
        }
        let mut kb: Kb = ps.iter().take(10).map(|p| vec![b(format!("{} {}", dot(self.core.sup.status(&p.id).status), p.fields.name), format!("p:{}", p.id))]).collect();
        kb.extend(fs.iter().take(6).map(|f| vec![b(format!("Flow: {}", f["name"].as_str().unwrap_or("")), format!("f:{}", f["id"].as_str().unwrap_or("")))]));
        kb.push(vec![b("Menu", "m")]);
        let more = if ps.len() > 10 || fs.len() > 6 { "\nNot all are shown: send more of the name." } else { "" };
        Ok(view(format!("Found for “{}”:{more}", esc(q)), kb))
    }

    fn profile(&self, id: &str) -> Result<View> {
        let p = self.core.get(id)?;
        let f = &p.fields;
        let st = self.core.sup.status(id);
        let mut t = format!("<b>{}</b>\n{} {}", esc(&f.name), dot(st.status), status_word(st.status));
        if let Some(e) = st.error.as_deref().filter(|_| st.status == Status::Error) {
            t += &format!(": {}", esc(&clip(e, 200)));
        }
        t += &format!("\nBrowser: {}", esc(engine_name(&f.engine)));
        t += &format!("\nProxy: {}", if f.proxy.trim().is_empty() { "none".into() } else { esc(&proxy_label(&f.proxy)) });
        if let Some(g) = f.group_id.as_ref().and_then(|g| self.core.groups().ok()?.into_iter().find(|x| &x.id == g)) {
            t += &format!("\nGroup: {}", esc(&g.name));
        }
        if !f.tags.is_empty() {
            t += &format!("\nTags: {}", esc(&f.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>().join(", ")));
        }
        if let Some(at) = p.last_launched_at.as_deref() {
            t += &format!("\nLast opened: {}", stamp(at));
        }
        if let (Some(at), Some(name)) = (p.last_run_at.as_deref(), p.last_run_name.as_deref()) {
            t += &format!("\nLast run: {} ({})", esc(name), stamp(at));
        }
        if let Some(w) = self.core.warmups()?.into_iter().find(|w| w.profile_id == id) {
            t += &format!("\nWarm-up: {}", warmup_line(&w));
        }
        if !f.notes.trim().is_empty() {
            t += &format!("\nNotes: {}", esc(&clip(&f.notes, 300)));
        }
        let open = matches!(st.status, Status::Running | Status::Starting);
        Ok(view(t, vec![
            vec![if open { b("Close", format!("px:{id}")) } else { b("Open", format!("po:{id}")) }, b("Screenshot", format!("pv:{id}"))],
            vec![b("Run a flow", format!("pr:{id}")), b("Edit", format!("pe:{id}"))],
            vec![b("Clone", format!("pk:{id}")), b("Delete", format!("pd:{id}"))],
            vec![b("Refresh", format!("p:{id}")), b("« Profiles", "pl:0")],
        ]))
    }

    fn edit_profile(&self, id: &str) -> Result<View> {
        let p = self.core.get(id)?;
        let f = &p.fields;
        let on = |x: bool| if x { "on" } else { "off" };
        let pf = |label: &str, field: &str| b(label, format!("pf:{id}:{field}"));
        let pt = |label: &str, field: &str, x: bool| b(format!("{label}: {}", on(x)), format!("pt:{id}:{field}"));
        Ok(view(format!("Edit <b>{}</b>: choose what to change.{}", esc(&f.name), open_note(&self.core, id)), vec![
            vec![pf("Name", "name"), pf("Proxy", "proxy")],
            vec![pf("Notes", "notes"), pf("Tags", "tags")],
            vec![pf("Start pages", "start_urls"), pf("Screen size", "screen")],
            vec![pf("Time zone", "timezone"), pf("Language", "locale")],
            vec![b("Group", format!("pg:{id}")), pf("Other setting", "other")],
            vec![pt("Human typing and mouse", "humanize", f.humanize), pt("Zone from IP", "geoip", f.geoip)],
            vec![pt("Open with Masq", "auto_launch", f.auto_launch), pt("Reopen last tabs", "restore_tabs", f.restore_tabs)],
            vec![b("« Back", format!("p:{id}"))],
        ]))
    }

    fn groups(&self, id: &str) -> Result<View> {
        let p = self.core.get(id)?;
        let groups = self.core.groups()?;
        let mut kb: Kb = groups.iter().map(|g| {
            let mark = if p.fields.group_id.as_deref() == Some(g.id.as_str()) { "✓ " } else { "" };
            vec![b(format!("{mark}{}", g.name), format!("pG:{id}:{}", g.id.chars().take(20).collect::<String>()))]
        }).collect();
        kb.push(vec![b(if p.fields.group_id.is_none() { "✓ No group" } else { "No group" }, format!("pG:{id}:n"))]);
        kb.push(vec![b("« Back", format!("pe:{id}"))]);
        Ok(view(format!("Group for <b>{}</b>:", esc(&p.fields.name)), kb))
    }

    fn flows(&self, page: usize) -> Result<View> {
        let fs = self.core.flows()?;
        if fs.is_empty() {
            return Ok(view("No flows yet. Make flows in Masq; then run and change them here.", vec![vec![b("Menu", "m")]]));
        }
        let pages = fs.len().div_ceil(PAGE);
        let page = page.min(pages - 1);
        let mut kb: Kb = fs.iter().skip(page * PAGE).take(PAGE).map(|f| vec![b(flow_label(f), format!("f:{}", f["id"].as_str().unwrap_or("")))]).collect();
        kb.push(pager("fl", page, pages));
        kb.push(vec![b("Runs", "rl:0"), b("Menu", "m")]);
        Ok(view(format!("<b>Flows</b>: {}{}", fs.len(), if pages > 1 { format!("\nPage {} of {pages}", page + 1) } else { String::new() }), kb))
    }

    /// Flows to run in the profile(s) chosen already.
    fn pick_flow(&self, page: usize) -> Result<View> {
        let fs = self.core.flows()?;
        if fs.is_empty() {
            return Ok(view("No flows yet. Make one in Masq first.", vec![vec![b("Menu", "m")]]));
        }
        let pages = fs.len().div_ceil(PAGE);
        let page = page.min(pages - 1);
        let mut kb: Kb = fs.iter().skip(page * PAGE).take(PAGE).map(|f| vec![b(flow_label(f), format!("rq:{}", f["id"].as_str().unwrap_or("")))]).collect();
        kb.push(pager("pq", page, pages));
        kb.push(vec![b("Cancel", "m")]);
        Ok(view("Which flow should run?", kb))
    }

    fn flow(&self, id: &str) -> Result<View> {
        let f = self.flow_of(id)?;
        let steps = f["steps"].as_array().map_or(0, Vec::len);
        let off = f["steps"].as_array().into_iter().flatten().filter(|s| s["disabled"] == true).count();
        let mut t = format!("<b>{}</b>{}", esc(f["name"].as_str().unwrap_or("")), if f["kind"] == "scraper" { " (scraper)" } else { "" });
        if let Some(d) = f["description"].as_str().filter(|d| !d.trim().is_empty()) {
            t += &format!("\n{}", esc(&clip(d, 300)));
        }
        t += &format!("\n{}{}", plural(steps, "step"), if off > 0 { format!(", {off} turned off") } else { String::new() });
        let vars: Vec<String> = f["vars"].as_array().into_iter().flatten().map(|v| {
            let name = v["name"].as_str().unwrap_or("");
            if v["type"] == "secret" { format!("{name} (secret)") }
            else if v["per_profile"] == true { format!("{name} (each profile's own)") }
            else { format!("{name} = {}", v.get("default").map(show_value).unwrap_or_default()) }
        }).collect();
        if !vars.is_empty() {
            t += &format!("\nValues: {}", esc(&clip(&vars.join(", "), 500)));
        }
        let set = &f["settings"];
        t += &format!("\nPace: {}, on a failed step: {}", esc(set["pace"].as_str().unwrap_or("normal")), if set["on_error"] == "continue" { "go on" } else { "stop" });
        let sch: Vec<Schedule> = self.core.schedules()?.into_iter().filter(|s| s.flow_id == id).collect();
        if !sch.is_empty() {
            t += &format!("\nSchedules: {}, {} on", sch.len(), sch.iter().filter(|s| s.enabled).count());
        }
        if let Some(r) = self.core.runs(Some(id))?.first() {
            t += &format!("\nLast run: {}", run_line(r));
        }
        Ok(view(t, vec![
            vec![b("Run…", format!("fr:{id}")), b("Edit", format!("fe:{id}"))],
            vec![b("Schedules", format!("fS:{id}")), b("Runs", format!("fR:{id}"))],
            vec![b("Duplicate", format!("fc:{id}")), b("Delete", format!("fx:{id}"))],
            vec![b("« Flows", "fl:0")],
        ]))
    }

    fn edit_flow(&self, id: &str) -> Result<View> {
        let f = self.flow_of(id)?;
        let set = &f["settings"];
        Ok(view(format!("Edit <b>{}</b>. Steps themselves are changed in Masq's flow editor; here you can rename it, set its values, turn steps on or off, and choose how it runs.", esc(f["name"].as_str().unwrap_or(""))), vec![
            vec![b("Rename", format!("fn:{id}")), b("Description", format!("fd:{id}"))],
            vec![b("Values", format!("fv:{id}")), b("Steps on or off", format!("fs:{id}:0"))],
            vec![b(format!("Pace: {}", set["pace"].as_str().unwrap_or("normal")), format!("fp:{id}")),
                 b(format!("Failed step: {}", if set["on_error"] == "continue" { "go on" } else { "stop" }), format!("fo:{id}"))],
            vec![b("« Back", format!("f:{id}"))],
        ]))
    }

    fn flow_values(&self, id: &str) -> Result<View> {
        let f = self.flow_of(id)?;
        let vars = f["vars"].as_array().cloned().unwrap_or_default();
        if vars.is_empty() {
            return Ok(view("This flow has no values.", vec![vec![b("« Back", format!("fe:{id}"))]]));
        }
        let mut kb: Kb = vars.iter().enumerate().filter(|(_, v)| v["type"] != "secret").map(|(i, v)| {
            vec![b(clip(&format!("{} = {}", v["name"].as_str().unwrap_or(""), v.get("default").map(show_value).unwrap_or_default()), 60), format!("fV:{id}:{i}"))]
        }).collect();
        kb.push(vec![b("« Back", format!("fe:{id}"))]);
        let secret = vars.iter().filter(|v| v["type"] == "secret").count();
        Ok(view(format!("Values of <b>{}</b>, as a run starts with them. Tap one to change it.{}", esc(f["name"].as_str().unwrap_or("")),
                        if secret > 0 { format!("\n{} secret: set in Masq.", plural(secret, "value")) } else { String::new() }), kb))
    }

    fn flow_steps(&self, id: &str, page: usize) -> Result<View> {
        let f = self.flow_of(id)?;
        let steps = f["steps"].as_array().cloned().unwrap_or_default();
        if steps.is_empty() {
            return Ok(view("This flow has no steps.", vec![vec![b("« Back", format!("fe:{id}"))]]));
        }
        let per = 10;
        let pages = steps.len().div_ceil(per);
        let page = page.min(pages - 1);
        let mut kb: Kb = steps.iter().enumerate().skip(page * per).take(per).map(|(i, s)| {
            let mark = if s["disabled"] == true { "○" } else { "●" };
            vec![b(clip(&format!("{mark} {}. {}", i + 1, step_label(s)), 60), format!("fT:{id}:{i}"))]
        }).collect();
        let mut nav = Vec::new();
        if page > 0 {
            nav.push(b("‹ Back", format!("fs:{id}:{}", page - 1)));
        }
        if page + 1 < pages {
            nav.push(b("More ›", format!("fs:{id}:{}", page + 1)));
        }
        if !nav.is_empty() {
            kb.push(nav);
        }
        kb.push(vec![b("Done", format!("fe:{id}"))]);
        Ok(view(format!("Steps of <b>{}</b>. ● runs, ○ is turned off. Tap a step to switch it.", esc(f["name"].as_str().unwrap_or(""))), kb))
    }

    fn draft(&self, chat: i64) -> Result<View> {
        let d = self.chat(chat, |c| c.draft.clone()).ok_or_else(|| anyhow!("Nothing is being set up to run. Choose a flow first."))?;
        let Some(flow) = d.flow.as_deref() else { return self.pick_flow(0) };
        let f = self.flow_of(flow)?;
        let names: Vec<String> = d.profiles.iter().filter_map(|id| self.core.get(id).ok().map(|p| p.fields.name)).collect();
        let mut t = format!("Run <b>{}</b>\nIn: {}", esc(f["name"].as_str().unwrap_or("")),
                            if names.is_empty() { "no profile chosen yet".into() } else { esc(&clip(&names.join(", "), 600)) });
        if !d.vars.is_empty() {
            t += &format!("\nValues: {}", esc(&d.vars.iter().map(|(k, v)| format!("{k} = {}", show_value(v))).collect::<Vec<_>>().join(", ")));
        }
        let mut kb: Kb = vec![vec![b(format!("Choose profiles ({})", d.profiles.len()), "dp:0"), b("Set values", "dv")]];
        if !d.profiles.is_empty() {
            kb.push(vec![b("▶️ Run now", "dg"), b("Schedule…", "ds")]);
        }
        kb.push(vec![b("Cancel", "m")]);
        Ok(view(t, kb))
    }

    fn draft_profiles(&self, chat: i64) -> Result<View> {
        let d = self.chat(chat, |c| c.draft.clone()).unwrap_or_default();
        let ps = self.core.list()?;
        if ps.is_empty() {
            return Ok(view("No profiles yet.", vec![vec![b("Menu", "m")]]));
        }
        let pages = ps.len().div_ceil(PAGE);
        let page = d.page.min(pages - 1);
        let mut kb: Kb = ps.iter().skip(page * PAGE).take(PAGE).map(|p| {
            let mark = if d.profiles.contains(&p.id) { "☑" } else { "☐" };
            vec![b(format!("{mark} {}", p.fields.name), format!("dt:{}", p.id))]
        }).collect();
        kb.push(pager("dp", page, pages));
        kb.push(vec![b("All", "da"), b("None", "dn"), b("Done", "d")]);
        Ok(view(format!("Tap profiles to choose them: {} chosen.", d.profiles.len()), kb))
    }

    fn runs(&self, page: usize) -> Result<View> {
        self.runs_of(None, page)
    }

    fn runs_of(&self, flow: Option<&str>, page: usize) -> Result<View> {
        let rs = self.core.runs(flow)?;
        let back = match flow { Some(f) => b("« Flow", format!("f:{f}")), None => b("Menu", "m") };
        if rs.is_empty() {
            return Ok(view("No runs yet.", vec![vec![back]]));
        }
        let pages = rs.len().min(WATCHED).div_ceil(PAGE);
        let page = page.min(pages - 1);
        let mut kb: Kb = rs.iter().skip(page * PAGE).take(PAGE).map(|r| {
            vec![b(clip(&format!("{} {} {}", run_icon(r), r["flow_name"].as_str().unwrap_or(""), short_time(&r["started_at"])), 60), format!("r:{}", r["id"].as_str().unwrap_or("")))]
        }).collect();
        // A flow's runs page too: "fR:<flow>:<page>".
        kb.push(pager(&flow.map_or_else(|| "rl".to_string(), |f| format!("fR:{f}")), page, pages));
        kb.push(vec![back]);
        Ok(view(format!("<b>Runs</b>, newest first{}", if pages > 1 { format!("\nPage {} of {pages}", page + 1) } else { String::new() }), kb))
    }

    fn run_view(&self, id: &str) -> Result<View> {
        let run = self.core.run(id)?;
        let public = run.public();
        let mut t = format!("<b>{}</b>\n{}", esc(&run.flow_name), run_line(&run.summary()));
        let mut kb: Kb = Vec::new();
        for (i, it) in run.items.iter().enumerate().take(25) {
            let st = serde_json::to_value(it.status).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
            t += &format!("\n{} <b>{}</b>: {}", item_icon(&st), esc(&it.profile_name), esc(&item_word(&st)));
            if let Some(n) = it.note.as_deref() {
                t += &format!(" ({})", esc(n));
            } else if st == "running" {
                if let Some(s) = it.step.as_deref() {
                    t += &format!(", step {}", esc(s));
                }
            }
            if let Some(e) = it.error.as_ref().and_then(|e| e["message"].as_str()) {
                t += &format!("\n    {}", esc(&clip(e, 200)));
            }
            if let Some(out) = public["items"][i]["outputs"].as_object().filter(|o| !o.is_empty()) {
                let shown: Vec<String> = out.iter().take(6).map(|(k, v)| format!("{k} = {}", clip(&show_value(v), 80))).collect();
                t += &format!("\n    {}", esc(&shown.join(", ")));
            }
            if st == "paused" && run.active() && it.rescue.is_some() {
                kb.push(rescue_row(id, i));
            } else if st == "paused" && run.active() {
                kb.push([b(clip(&format!("Continue {}", it.profile_name), 40), format!("rk:{id}:{i}"))].into_iter().chain(shot_button(&it.profile_id)).collect());
            }
        }
        if run.items.len() > 25 {
            t += &format!("\n…and {} more", run.items.len() - 25);
        }
        let mut row = vec![b("Refresh", format!("r:{id}"))];
        if run.active() {
            row.insert(0, b("Stop run", format!("rx:{id}")));
        }
        if run.items.iter().any(|i| i.screenshot.is_some()) {
            row.push(b("Failure pictures", format!("ri:{id}")));
        }
        kb.push(row);
        let mut row = vec![b("« Runs", "rl:0")];
        // A sign-up has no flow, and a flow may have been deleted since.
        if self.flow_of(&run.flow_id).is_ok() {
            row.push(b("Flow", format!("f:{}", run.flow_id)));
        }
        kb.push(row);
        Ok(view(t, kb))
    }

    fn schedules(&self, flow: Option<&str>) -> Result<View> {
        let all: Vec<Schedule> = self.core.schedules()?.into_iter().filter(|s| flow.is_none_or(|f| s.flow_id == f)).collect();
        let back = match flow { Some(f) => b("« Flow", format!("f:{f}")), None => b("Menu", "m") };
        let new = flow.map(|f| b("New schedule", format!("fr:{f}")));
        if all.is_empty() {
            let mut row = vec![back];
            row.extend(new);
            return Ok(view(if flow.is_some() { "This flow has no schedules. To make one, press New schedule, choose profiles, then Schedule…" } else { "No schedules yet. Open a flow, press Run…, choose profiles, then Schedule…" }, vec![row]));
        }
        let mut t = String::from("<b>Schedules</b>");
        let mut kb: Kb = Vec::new();
        for (n, s) in all.iter().enumerate().take(15) {
            let who = if s.plan_id.is_some() {
                "the plan's profiles".to_string()
            } else {
                let mut who = Vec::new();
                if !s.profile_ids.is_empty() || s.phone_ids.is_empty() {
                    who.push(plural(s.profile_ids.len(), "profile"));
                }
                if !s.phone_ids.is_empty() {
                    who.push(plural(s.phone_ids.len(), "phone"));
                }
                who.join(" and ")
            };
            t += &format!("\n\n{}. <b>{}</b>, {}\n{} in {who}. {}", n + 1, esc(&self.schedule_name(s)), esc(&rule_text(&s.rule)),
                          if s.enabled { "On" } else { "Off" }, match (s.enabled, s.next) { (true, Some(at)) => format!("Next: {}", when(at)), _ => String::new() });
            if let Some(note) = &s.note {
                t += &format!("\n{}", esc(note));
            }
            let from = if flow.is_some() { ":f" } else { "" };
            kb.push(vec![b(format!("{}. {}", n + 1, if s.enabled { "Turn off" } else { "Turn on" }), format!("st:{}{from}", s.id)), b(format!("{}. Delete", n + 1), format!("sx:{}{from}", s.id))]);
        }
        if all.len() > 15 {
            t += &format!("

…and {} more: see them all in Masq.", all.len() - 15);
        }
        let mut row = vec![back];
        row.extend(new);
        kb.push(row);
        Ok(view(t, kb))
    }

    /// Accounts Sign up made: all of them, or one profile's. Never a password.
    fn accounts(&self, profile: Option<&str>) -> Result<View> {
        let all = self.core.accounts(profile, None)?;
        let whose = match profile {
            Some(id) => format!(" of <b>{}</b>", esc(&self.core.get(id)?.fields.name)),
            None => String::new(),
        };
        if all.is_empty() {
            return Ok(view(format!("No accounts{whose} yet. Send <code>/signup example.com Profile name</code> to make one."), vec![vec![b("Menu", "m")]]));
        }
        let mut t = format!("<b>Accounts</b>{whose}: {}", all.len());
        for a in all.iter().take(30) {
            let text = |k: &str| a[k].as_str().unwrap_or("").to_string();
            let who = if text("email").is_empty() { text("username") } else { text("email") };
            t += &format!("\n{} <b>{}</b>", account_icon(&text("status")), esc(&text("site")));
            if profile.is_none() {
                t += &format!(" · {}", esc(&text("profile_name")));
            }
            if !who.is_empty() {
                t += &format!(" · {}", esc(&who));
            }
            t += &format!(" · {}", esc(&account_word(&text("status"), &text("health"))));
        }
        if all.len() > 30 {
            t += &format!("\n…and {} more. The Accounts page in Masq has them all.", all.len() - 30);
        }
        Ok(view(t, vec![vec![b("Refresh", profile.map(|p| format!("ac:{p}")).unwrap_or_else(|| "al".into())), b("Menu", "m")]]))
    }

    fn warmups(&self) -> Result<View> {
        let ws = self.core.warmups()?;
        if ws.is_empty() {
            return Ok(view("No warm-ups. Start them in Masq.", vec![vec![b("Menu", "m")]]));
        }
        let names: HashMap<String, String> = self.core.list()?.into_iter().map(|p| (p.id, p.fields.name)).collect();
        let mut kb: Kb = ws.iter().take(30).map(|w| {
            let name = names.get(&w.profile_id).cloned().unwrap_or_else(|| "?".into());
            vec![b(clip(&format!("{name}: {}", warmup_line(w)), 60), format!("w:{}", w.profile_id))]
        }).collect();
        kb.push(vec![b("Menu", "m")]);
        Ok(view(format!("<b>Warm-ups</b>{}", if ws.len() > 30 { format!("\nThe first 30 of {}: find the others by the profile's name.", ws.len()) } else { String::new() }), kb))
    }

    fn warmup(&self, id: &str) -> Result<View> {
        let p = self.core.get(id)?;
        let w = self.core.warmups()?.into_iter().find(|w| w.profile_id == id).ok_or_else(|| anyhow!("{} has no warm-up.", p.fields.name))?;
        let mut t = format!("Warm-up of <b>{}</b>\n{}", esc(&p.fields.name), warmup_line(&w));
        if let Some(r) = &w.reason {
            t += &format!("\n{}", esc(r));
        }
        let done = w.sessions.iter().filter(|s| s.state == crate::warmup::SessionState::Done).count();
        t += &format!("\n{done} of {} sessions done", w.sessions.len());
        let mut row = Vec::new();
        match w.state {
            crate::warmup::State::Active => {
                row.push(b("Pause", format!("wp:{id}")));
                row.push(b("Run a session now", format!("wn:{id}")));
            }
            crate::warmup::State::Paused => row.push(b("Resume", format!("wr:{id}"))),
            _ => {}
        }
        let mut kb = vec![];
        if !row.is_empty() {
            kb.push(row);
        }
        kb.push(vec![b("Profile", format!("p:{id}")), b("« Warm-ups", "wl")]);
        Ok(view(t, kb))
    }
}

const COMMANDS: &[(&str, &str)] = &[
    ("menu", "Everything Masq can do from here"),
    ("profiles", "Your profiles (add a name to search)"),
    ("flows", "Your flows"),
    ("runs", "Recent runs"),
    ("schedules", "Schedules"),
    ("warmups", "Warm-ups"),
    ("shot", "Screenshot: /shot name, or /shot all"),
    ("open", "Open a profile: /open name"),
    ("close", "Close a profile: /close name"),
    ("run", "Run a flow: /run Flow on Profile 1, Profile 2"),
    ("signup", "Sign up on sites: /signup example.com,other.org Profile name"),
    ("accounts", "Accounts made by Sign up: /accounts, or /accounts Profile name"),
    ("new", "New profile: /new name"),
    ("cancel", "Stop what I asked for"),
    ("unlink", "Stop this Telegram account using Masq"),
    ("help", "How to use this bot"),
];

fn help() -> View {
    let mut t = String::from("<b>Masq on Telegram</b>\nTap the buttons, or send a command:\n");
    for (c, d) in COMMANDS {
        t += &format!("\n/{c}: {}", esc(d));
    }
    t += "\n\nSend any other text to find a profile or flow by its name.\nScreenshots and what you send here go through Telegram's servers. Masq answers only while it is open on your computer.";
    view(t, vec![vec![b("Menu", "m")]])
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/// Text Telegram's HTML mode shows as it is.
pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    format!("{}…", s.chars().take(n.saturating_sub(1)).collect::<String>())
}

/// A message's text: Telegram takes at most 4096 characters, and none is no message.
fn fit(s: &str) -> String {
    if s.is_empty() { "…".into() } else { cut_html(s, 4096) }
}

/// A picture's caption: at most 1024 characters.
fn fit_caption(s: &str) -> String {
    cut_html(s, 1024)
}

/// HTML for Telegram cut to `max` characters as Telegram counts them (UTF-16 units; counted here with the tags and
/// `&…;` in, so never more than Telegram finds). It is cut at a line when there is one in the second half; else in
/// the line, but never inside a tag or an `&…;`, and the tags left open are closed, which Telegram insists on.
fn cut_html(s: &str, max: usize) -> String {
    if s.encode_utf16().count() <= max {
        return s.to_string();
    }
    let budget = max.saturating_sub(2); // "\n…"
    let mut end = 0;
    let mut units = 0;
    for (i, ch) in s.char_indices() {
        units += ch.len_utf16();
        if units > budget {
            break;
        }
        end = i + ch.len_utf8();
    }
    let mut cut = &s[..end];
    let at_line = cut.rfind('\n').filter(|&i| i >= end / 2);
    if let Some(i) = at_line {
        cut = &cut[..i];
    }
    if let Some(lt) = cut.rfind('<').filter(|&lt| cut.rfind('>').is_none_or(|gt| gt < lt)) {
        cut = &cut[..lt];
    }
    if let Some(amp) = cut.rfind('&').filter(|&amp| !cut[amp..].contains(';')) {
        cut = &cut[..amp];
    }
    let mut open: Vec<&str> = Vec::new();
    let mut rest = cut;
    while let Some(i) = rest.find('<') {
        let Some(j) = rest[i..].find('>') else { break };
        let tag = &rest[i + 1..i + j];
        let name = tag.trim_start_matches('/').split(|c: char| c.is_whitespace()).next().unwrap_or("");
        if tag.starts_with('/') {
            if let Some(k) = open.iter().rposition(|t| *t == name) {
                open.truncate(k);
            }
        } else if !name.is_empty() {
            open.push(name);
        }
        rest = &rest[i + j + 1..];
    }
    let closers: String = open.iter().rev().map(|t| format!("</{t}>")).collect();
    format!("{cut}{closers}{}", if at_line.is_some() { "\n…" } else { "…" })
}

fn token_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn plural(n: usize, word: &str) -> String {
    if n == 1 { format!("1 {word}") } else { format!("{n} {word}s") }
}

fn pager(op: &str, page: usize, pages: usize) -> Vec<(String, String)> {
    let mut row = Vec::new();
    if page > 0 {
        row.push(b("‹ Back", format!("{op}:{}", page - 1)));
    }
    if page + 1 < pages {
        row.push(b("More ›", format!("{op}:{}", page + 1)));
    }
    row
}

enum Found {
    None,
    One(String),
    Many(Vec<(String, String)>),
}

/// By name: the one with exactly that name (any case), else the only one whose name has it in it.
fn find(items: Vec<(String, String)>, q: &str) -> Found {
    let q = q.trim().to_lowercase();
    if q.is_empty() {
        return Found::None;
    }
    let exact: Vec<_> = items.iter().filter(|(_, n)| n.to_lowercase() == q).cloned().collect();
    if exact.len() == 1 {
        return Found::One(exact[0].0.clone());
    }
    let near: Vec<_> = if exact.is_empty() { items.into_iter().filter(|(_, n)| n.to_lowercase().contains(&q)).collect() } else { exact };
    match near.len() {
        0 => Found::None,
        1 => Found::One(near[0].0.clone()),
        _ => Found::Many(near),
    }
}

fn dot(s: Status) -> &'static str {
    match s {
        Status::Running => "🟢",
        Status::Starting | Status::Stopping => "🟡",
        Status::Error => "🔴",
        Status::Stopped => "⚪",
    }
}

fn status_word(s: Status) -> &'static str {
    match s {
        Status::Running => "Open",
        Status::Starting => "Opening",
        Status::Stopping => "Closing",
        Status::Error => "Problem",
        Status::Stopped => "Closed",
    }
}

fn engine_name(e: &str) -> &str {
    match e {
        "cloak" => "CloakBrowser",
        "aliasmode-chromium" => "AliasMode Chromium",
        "aliasmode-firefox" => "AliasMode Firefox",
        "clearcote" => "Clearcote",
        other => other,
    }
}

/// A proxy without its login: `socks5://host:1080`.
pub fn proxy_label(p: &str) -> String {
    let p = p.trim();
    let (scheme, rest) = match p.split_once("://") {
        Some((s, r)) => (format!("{s}://"), r),
        None => (String::new(), p),
    };
    if let Some(i) = rest.rfind('@') {
        return format!("{scheme}{}", &rest[i + 1..]);
    }
    let parts: Vec<&str> = rest.split(':').collect();
    if parts.len() >= 4 && !rest.starts_with('[') {
        return format!("{scheme}{}:{}", parts[0], parts[1]); // host:port:user:password, the password may have a ':'
    }
    format!("{scheme}{rest}")
}

fn open_note(core: &Core, id: &str) -> &'static str {
    if matches!(core.sup.status(id).status, Status::Running | Status::Starting) {
        "\nIts browser is open: changes take effect the next time it opens."
    } else {
        ""
    }
}

fn stamp(at: &str) -> String {
    DateTime::parse_from_rfc3339(at).map(|t| when(t.with_timezone(&Utc))).unwrap_or_else(|_| at.to_string())
}

fn when(at: DateTime<Utc>) -> String {
    let local = at.with_timezone(&Local);
    if local.date_naive() == Local::now().date_naive() {
        local.format("today %H:%M").to_string()
    } else {
        local.format("%-d %b %H:%M").to_string()
    }
}

fn short_time(v: &Value) -> String {
    v.as_str().map(stamp).unwrap_or_default()
}

fn show_value(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "nothing".into(),
        other => other.to_string(),
    }
}

fn type_hint(t: &str) -> &str {
    match t {
        "number" => "a number",
        "bool" => "yes or no",
        "list" => "one item per line",
        "object" => "JSON",
        _ => "text",
    }
}

/// A value as a flow variable of this type holds it.
fn typed(t: &str, text: &str) -> Result<Value> {
    let s = text.trim();
    Ok(match t {
        "number" => {
            // "inf" and "NaN" parse, but JSON has no such number: they would be saved as nothing.
            let n: f64 = s.parse().ok().filter(|n: &f64| n.is_finite()).ok_or_else(|| anyhow!("Send a number."))?;
            if n.fract() == 0.0 && n.abs() < 9e15 { json!(n as i64) } else { json!(n) }
        }
        "bool" => match s.to_lowercase().as_str() {
            "yes" | "true" | "on" | "1" => json!(true),
            "no" | "false" | "off" | "0" => json!(false),
            _ => bail!("Send yes or no."),
        },
        "list" => match serde_json::from_str::<Value>(s) {
            Ok(v @ Value::Array(_)) => v,
            _ => json!(text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>()),
        },
        "object" => match serde_json::from_str::<Value>(s) {
            Ok(v @ Value::Object(_)) => v,
            _ => bail!("Send a JSON object, like {{\"a\": 1}}."),
        },
        _ => json!(text),
    })
}

fn field_name(field: &str) -> &str {
    match field {
        "start_urls" => "the start pages",
        "screen" => "the screen size",
        "timezone" => "the time zone",
        "locale" => "the language",
        "other" => "the setting",
        "name" => "the name",
        "proxy" => "the proxy",
        "notes" => "the notes",
        "tags" => "the tags",
        other => other,
    }
}

fn field_prompt(p: &Profile, field: &str) -> String {
    let f = &p.fields;
    let name = esc(&f.name);
    let now = |v: String| if v.is_empty() { "nothing".to_string() } else { esc(&clip(&v, 300)) };
    match field {
        "name" => format!("Send a new name for <b>{name}</b>."),
        "proxy" => format!("Send the proxy for <b>{name}</b>, like <code>socks5://user:pass@host:1080</code>, <code>http://user:pass@host:8080</code> or <code>host:8080</code>. Send <code>none</code> for no proxy.\nNow: {}",
                           if f.proxy.trim().is_empty() { "none".into() } else { esc(&proxy_label(&f.proxy)) }),
        "notes" => format!("Send the notes for <b>{name}</b>, or - for none.\nNow: {}", now(f.notes.clone())),
        "tags" => format!("Send the tags for <b>{name}</b>, with commas between them, or - for none.\nNow: {}", now(f.tags.iter().map(|t| t.tag.clone()).collect::<Vec<_>>().join(", "))),
        "start_urls" => format!("Send the pages <b>{name}</b> opens with, one per line, or - for none.\nNow: {}", now(f.start_urls.join("\n"))),
        "screen" => format!("Send the screen size for <b>{name}</b>, like <code>1920x1080</code>.\nNow: {}x{}", f.screen_w, f.screen_h),
        "timezone" => format!("Send a time zone for <b>{name}</b>, like <code>Europe/Berlin</code>, or <code>auto</code> to follow the proxy.\nNow: {}", if f.timezone.is_empty() { "auto".into() } else { esc(&f.timezone) }),
        "locale" => format!("Send a language for <b>{name}</b>, like <code>en-US</code>, or <code>auto</code> to follow the proxy.\nNow: {}", if f.locale.is_empty() { "auto".into() } else { esc(&f.locale) }),
        _ => {
            format!("Send any setting of <b>{name}</b> as <code>name = value</code>, as the Automation API names them, for example <code>search_engine = bing</code> or <code>capture_preview = false</code>.")
        }
    }
}

/// The profile's settings with one changed from what was sent.
fn set_field(p: &Profile, field: &str, text: &str) -> Result<ProfileFields> {
    let mut f = p.fields.clone();
    let t = text.trim();
    let clear = t == "-" || t.eq_ignore_ascii_case("none");
    match field {
        "name" => {
            if t.is_empty() {
                bail!("Send a name with some letters in it.");
            }
            f.name = t.into();
        }
        "proxy" => f.proxy = if clear { String::new() } else { t.into() },
        "notes" => f.notes = if clear { String::new() } else { text.trim().into() },
        "tags" => {
            let old = f.tags.clone();
            f.tags = if clear { vec![] } else {
                t.split(',').map(str::trim).filter(|s| !s.is_empty()).enumerate().map(|(i, tag)| {
                    old.iter().find(|o| o.tag.eq_ignore_ascii_case(tag)).cloned()
                        .unwrap_or_else(|| Tag { tag: tag.into(), color: TAG_COLORS[(old.len() + i) % TAG_COLORS.len()].into() })
                }).collect()
            };
        }
        "start_urls" => f.start_urls = if clear { vec![] } else { t.split(['\n', ' ']).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect() },
        "screen" => {
            let (w, h) = t.to_lowercase().replace(' ', "").replace('×', "x").split_once('x').and_then(|(w, h)| Some((w.trim().parse::<i64>().ok()?, h.trim().parse::<i64>().ok()?)))
                .ok_or_else(|| anyhow!("Send the size as width x height, like 1920x1080."))?;
            if !(320..=7680).contains(&w) || !(240..=4320).contains(&h) {
                bail!("That size is out of range.");
            }
            (f.screen_w, f.screen_h) = (w, h);
        }
        "timezone" => f.timezone = if clear || t.eq_ignore_ascii_case("auto") { String::new() } else { t.into() },
        "locale" => f.locale = if clear || t.eq_ignore_ascii_case("auto") { String::new() } else { t.into() },
        "other" => {
            let (k, v) = t.split_once('=').ok_or_else(|| anyhow!("Send it as name = value."))?;
            let (k, v) = (k.trim(), v.trim());
            let mut merged = json!(f);
            if k == "id" || merged.get(k).is_none() {
                bail!("{k:?} isn't a profile setting.");
            }
            // What the browser is started with, or loads into itself, can run anything on this computer: a chat
            // that was taken over must not reach that far.
            if matches!(k, "launch_args" | "extension_paths") {
                bail!("{k} is changed in Masq, not here.");
            }
            // A text setting takes what was sent as text, even when it looks like a number (notes = 2024).
            merged[k] = match (&merged[k], serde_json::from_str::<Value>(v)) {
                (Value::String(_), Ok(Value::String(s))) => json!(s),
                (Value::String(_), _) => json!(v),
                (_, Ok(parsed)) => parsed,
                (_, Err(_)) => json!(v),
            };
            f = serde_json::from_value(merged).map_err(|e| anyhow!("Bad value for {k}: {e}"))?;
        }
        _ => bail!("That can't be changed here."),
    }
    Ok(f)
}

/// Tag colours as the app picks them.
const TAG_COLORS: [&str; 8] = ["#7c6cf6", "#5fb85f", "#d9a63a", "#d0624f", "#6aaed6", "#9b5de5", "#e08a3c", "#d3649b"];

fn flow_label(f: &Value) -> String {
    format!("{}{}", f["name"].as_str().unwrap_or(""), if f["kind"] == "scraper" { " (scraper)" } else { "" })
}

fn step_label(s: &Value) -> String {
    let kind = s["type"].as_str().unwrap_or("step").replace('_', " ");
    let mut kind = kind.chars();
    let kind = kind.next().map(|c| c.to_uppercase().collect::<String>() + kind.as_str()).unwrap_or_default();
    if let Some(n) = s["note"].as_str().filter(|n| !n.trim().is_empty()) {
        return format!("{kind}: {n}");
    }
    for key in ["url", "text", "name", "label", "value", "keys", "flow_name", "seconds"] {
        match &s["p"][key] {
            Value::String(v) if !v.trim().is_empty() => return format!("{kind} {v}"),
            Value::Number(n) => return format!("{kind} {n}"),
            _ => {}
        }
    }
    kind
}

/// A sign-up waiting on a stuck screen, as a message: what it is stuck on, the AI's idea, and the three answers.
fn rescue_view(r: &Value, run: &str, index: usize, it: &Value) -> View {
    let q = &it["rescue"];
    let text = |k: &str| q[k].as_str().unwrap_or("").trim().to_string();
    let mut t = format!("🙋 <b>{}</b> needs you in <b>{}</b>.", esc(r["flow_name"].as_str().unwrap_or("")), esc(it["profile_name"].as_str().unwrap_or("")));
    if !text("why").is_empty() {
        t += &format!("\n{}", esc(&clip(&text("why"), 400)));
    }
    if !text("suggestion").is_empty() {
        t += &format!("\n\nThe AI suggests: {}", esc(&clip(&text("suggestion"), 400)));
    }
    t += "\n\n<b>Do it</b>: carry that out. <b>I'll do it</b>: you finish this screen in the browser, then continue the run. <b>Stop</b>: leave this sign-up for later.";
    let pid = it["profile_id"].as_str().unwrap_or("");
    view(t, vec![rescue_row(run, index), shot_button(pid).into_iter().chain([b("Run details", format!("r:{run}"))]).collect()])
}

fn rescue_row(run: &str, index: usize) -> Vec<(String, String)> {
    vec![b("Do it", format!("ra:{run}:{index}d")), b("I'll do it", format!("ra:{run}:{index}s")), b("Stop", format!("ra:{run}:{index}x"))]
}

fn account_icon(status: &str) -> &'static str {
    match status {
        "created" | "verified" => "✅",
        "working" => "⏳",
        "needs_you" => "🙋",
        "failed" => "❌",
        _ => "ℹ️",
    }
}

fn account_word(status: &str, health: &str) -> String {
    let s = match status {
        "working" => "being made",
        "created" => "made",
        "verified" => "made and confirmed",
        "needs_you" => "needs you",
        "failed" => "failed",
        "existing" => "had one already",
        "already" => "the site says it exists",
        other => other,
    };
    match health {
        "logged_in" => format!("{s}, logged in"),
        "logged_out" => format!("{s}, logged out"),
        "needs_verification" => format!("{s}, wants verification"),
        "locked" => format!("{s}, locked"),
        _ => s.to_string(),
    }
}

fn run_icon(r: &Value) -> &'static str {
    let items = r["items"].as_array().cloned().unwrap_or_default();
    match r["status"].as_str() {
        Some("running") => "▶️",
        Some("stopped") | Some("interrupted") => "⏹",
        _ if items.iter().any(|i| i["status"] == "failed") => "⚠️",
        _ => "✅",
    }
}

fn run_line(r: &Value) -> String {
    let items = r["items"].as_array().cloned().unwrap_or_default();
    let count = |s: &str| items.iter().filter(|i| i["status"] == s).count();
    let state = match r["status"].as_str() {
        Some("running") => "going",
        Some("stopped") => "stopped",
        Some("interrupted") => "cut off when Masq closed",
        _ => "done",
    };
    let by = match r["trigger"].as_str() {
        Some("schedule") => ", by schedule",
        Some("api") => ", from the API",
        Some("telegram") => ", from Telegram",
        Some("plan") => ", by a run plan",
        _ => "",
    };
    let mut parts = vec![format!("{} {state}{by}, {}", run_icon(r), short_time(&r["started_at"]))];
    let (ok, failed) = (count("ok"), count("failed"));
    parts.push(format!("{ok} of {} done{}", items.len(), if failed > 0 { format!(", {failed} failed") } else { String::new() }));
    parts.join(". ")
}

fn run_ended(r: &Value) -> View {
    let id = r["id"].as_str().unwrap_or("");
    let items = r["items"].as_array().cloned().unwrap_or_default();
    let failed: Vec<String> = items.iter().filter(|i| i["status"] == "failed")
        .map(|i| format!("{}: {}", i["profile_name"].as_str().unwrap_or(""), clip(i["error"].as_str().unwrap_or("failed"), 120))).collect();
    let mut t = format!("<b>{}</b> ended.\n{}", esc(r["flow_name"].as_str().unwrap_or("")), esc(&run_line(r)));
    for f in failed.iter().take(5) {
        t += &format!("\n❌ {}", esc(f));
    }
    view(t, vec![vec![b("Run details", format!("r:{id}"))]])
}

fn item_icon(st: &str) -> &'static str {
    match st {
        "ok" => "✅",
        "failed" => "❌",
        "stopped" => "⏹",
        "paused" => "⏸",
        "running" | "starting" => "▶️",
        _ => "…",
    }
}

fn item_word(st: &str) -> String {
    match st {
        "ok" => "done".into(),
        "queued" => "waiting".into(),
        other => other.to_string(),
    }
}

fn warmup_line(w: &crate::warmup::Warmup) -> String {
    let day = (Utc::now() - w.created_at).num_days() + 1;
    let state = match w.state {
        crate::warmup::State::Active => "on",
        crate::warmup::State::Paused => "paused",
        crate::warmup::State::Done => "done",
        crate::warmup::State::Stopped => "stopped",
    };
    if matches!(w.state, crate::warmup::State::Active | crate::warmup::State::Paused) && day <= w.days as i64 {
        format!("{state}, day {day} of {}", w.days)
    } else if w.upkeep && w.state == crate::warmup::State::Active {
        "on, upkeep".into()
    } else {
        state.into()
    }
}

/// `daily 09:30`, `weekdays 18:00`, `mon,wed 07:15`, `every 90`, `every 2 hours`, `once 2026-12-24 10:00`.
fn parse_rule(text: &str) -> Result<Rule> {
    let t = text.trim().to_lowercase();
    let words: Vec<&str> = t.split_whitespace().collect();
    let bad = || anyhow!("I didn't understand that. Send, for example, daily 09:30, every 90 or once 2026-12-24 10:00.");
    let time = |s: &str| -> Result<String> {
        let tm = NaiveTime::parse_from_str(s, "%H:%M").map_err(|_| anyhow!("Give the time as HH:MM, for example 09:30."))?;
        Ok(tm.format("%H:%M").to_string())
    };
    match words.as_slice() {
        ["every", n] | ["every", n, "minutes" | "minute" | "min" | "mins" | "m"] => {
            let m: u32 = n.parse().map_err(|_| bad())?;
            if m == 0 { bail!("Every 0 minutes isn't a schedule.") }
            Ok(Rule::Every { minutes: m })
        }
        ["every", n, "hours" | "hour" | "h"] => {
            let h: u32 = n.parse().map_err(|_| bad())?;
            if h == 0 { bail!("Every 0 hours isn't a schedule.") }
            Ok(Rule::Every { minutes: h.checked_mul(60).ok_or_else(bad)? })
        }
        ["daily", tm] | ["every", "day", tm] => Ok(Rule::Daily { time: time(tm)?, days: vec![] }),
        ["weekdays", tm] => Ok(Rule::Daily { time: time(tm)?, days: vec![0, 1, 2, 3, 4] }),
        ["weekends", tm] => Ok(Rule::Daily { time: time(tm)?, days: vec![5, 6] }),
        ["once", d, tm] => {
            let date = NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| anyhow!("Give the date as YYYY-MM-DD."))?;
            let tm = NaiveTime::parse_from_str(tm, "%H:%M").map_err(|_| anyhow!("Give the time as HH:MM."))?;
            let at = Local.from_local_datetime(&date.and_time(tm)).earliest().ok_or_else(bad)?;
            Ok(Rule::Once { at: at.with_timezone(&Utc) })
        }
        [days, tm] => {
            // mon, monday, tues…; and a run of days, mon-fri (fri-mon goes over the weekend).
            const NAMES: [&str; 7] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
            let day = |d: &str| -> Result<usize> {
                NAMES.iter().position(|n| d.len() >= 3 && n.starts_with(d)).ok_or_else(bad)
            };
            let mut out = Vec::new();
            for d in days.split(',').map(str::trim).filter(|d| !d.is_empty()) {
                let (from, to) = match d.split_once('-') {
                    Some((a, z)) => (day(a)?, day(z)?),
                    None => (day(d)?, day(d)?),
                };
                let mut i = from;
                loop {
                    if !out.contains(&(i as u8)) {
                        out.push(i as u8);
                    }
                    if i == to {
                        break;
                    }
                    i = (i + 1) % 7;
                }
            }
            if out.is_empty() {
                return Err(bad());
            }
            out.sort();
            Ok(Rule::Daily { time: time(tm)?, days: out })
        }
        _ => Err(bad()),
    }
}

fn rule_text(r: &Rule) -> String {
    match r {
        Rule::Once { at } => format!("once, {}", when(*at)),
        Rule::Every { minutes } if minutes % 60 == 0 => format!("every {}", plural((*minutes / 60) as usize, "hour")),
        Rule::Every { minutes } => format!("every {}", plural(*minutes as usize, "minute")),
        Rule::Daily { time, days } => {
            const NAMES: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
            let on = match days.as_slice() {
                [] => "every day".to_string(),
                [0, 1, 2, 3, 4] => "weekdays".to_string(),
                [5, 6] => "weekends".to_string(),
                d => d.iter().filter_map(|i| NAMES.get(*i as usize)).copied().collect::<Vec<_>>().join(", "),
            };
            format!("{on} at {time}")
        }
    }
}

#[cfg(test)]
mod tests;
