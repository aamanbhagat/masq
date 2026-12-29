//! Gmail warm-up on a Mobilerun phone: the account's owner opening the Gmail app once a day for a few minutes, as
//! the warm-up does for a profile's Gmail (runner/gmail.py), on the phone the account was made on.
//!
//! A session starts the phone (it is stopped between sessions, as a running phone uses Mobilerun minutes), has the
//! runner open the Gmail app, look down the inbox and read a mail or two (runner/phone_gmail.py), and stops the phone
//! again. One session a day for the build's 14 days, at a time in the phone's own morning to evening; then, with
//! upkeep on, one every two to four days. The rules are the profile warm-up's:
//!
//!   - passive only: the runner never sends, replies, deletes, archives, stars or labels, never types and never
//!     signs in;
//!   - a page that wants the person (signed out, "Verify it's you", a disabled account, no Gmail app) holds the
//!     warm-up until they press Try Again;
//!   - a phone that is on when its session comes is left alone (someone may be using it) and asked again later;
//!   - at most `AT_ONCE` phones are in a session at a time;
//!   - a phone a session started is stopped again, also when Masq quits in the middle of the session (or, if Masq was
//!     ended without a chance to, as soon as it starts again).
use std::sync::Arc;

use anyhow::{bail, Result};
use chrono::{DateTime, Duration, FixedOffset, TimeZone, Timelike, Utc};
use rand::Rng;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::core::Core;

/// The build's days, as the profile warm-up's.
pub const DAYS: u32 = 14;
/// Phones in a session at once.
pub const AT_ONCE: usize = 2;
/// The phone's waking day, in minutes after its midnight: sessions fall between these.
const WAKE_FROM: u32 = 9 * 60;
const WAKE_TO: u32 = 21 * 60 + 30;
/// A session later than this (Masq was closed, the computer slept) is moved, not run at an odd hour.
const LATE_HOURS: i64 = 3;
/// Sessions in a row that couldn't run before the warm-up pauses.
const FAILURES: u32 = 3;
/// What the visit list keeps.
const KEEP: usize = 30;
/// How long the runner has for one session: the longest visit (6 min) and the phone's slow moments, with room.
const SESSION_LIMIT: std::time::Duration = std::time::Duration::from_secs(20 * 60);
/// How long a session waits for a stopped phone to be ready.
const START_WAIT: std::time::Duration = std::time::Duration::from_secs(8 * 60);
/// The longest the quit waits for Mobilerun to stop the phones warm-up sessions woke (the app ends the core at 18 s).
pub(crate) const QUIT_WAIT: std::time::Duration = std::time::Duration::from_secs(8);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    Active,
    Paused,
    Stopped,
    /// The build is over and upkeep is off.
    Done,
}

/// One session, as it went.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Visit {
    pub at: DateTime<Utc>,
    /// "ok", or what stopped it: "out", "check", "disabled", "no_app", "error".
    pub state: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub mails: u32,
    #[serde(default)]
    pub seconds: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct PhoneWarmup {
    pub phone_id: String,
    pub started_at: DateTime<Utc>,
    pub days: u32,
    pub upkeep: bool,
    pub state: State,
    pub next_at: Option<DateTime<Utc>>,
    /// Run Now: the next session goes ahead even when the phone is on.
    pub forced: bool,
    /// The phone's offset from UTC in minutes, as its last session read it; until then this computer's.
    pub offset: Option<i32>,
    /// What holds it until the person acts: "out", "check", "disabled" or "no_app".
    pub held: Option<String>,
    /// The latest thing to tell the person.
    pub note: Option<String>,
    pub failures: u32,
    /// Newest last.
    pub visits: Vec<Visit>,
    pub sessions: u32,
    pub mails: u32,
    pub seconds: u64,
    /// A session started the phone and it hasn't been stopped since: Masq quit or was ended in the middle of the
    /// session, or stopping it failed. Such a phone is stopped as soon as no session is running on it, so it doesn't
    /// go on using Mobilerun minutes (and isn't taken for a phone someone turned on).
    pub woke: bool,
    /// In a session now. Never stored: the list answers it.
    #[serde(skip_deserializing)]
    pub running: bool,
}

impl Default for PhoneWarmup {
    fn default() -> Self {
        PhoneWarmup {
            phone_id: String::new(),
            started_at: DateTime::<Utc>::UNIX_EPOCH,
            days: DAYS,
            upkeep: true,
            state: State::Active,
            next_at: None,
            forced: false,
            offset: None,
            held: None,
            note: None,
            failures: 0,
            visits: Vec::new(),
            sessions: 0,
            mails: 0,
            seconds: 0,
            woke: false,
            running: false,
        }
    }
}

fn local_offset() -> i32 {
    chrono::Local::now().offset().local_minus_utc() / 60
}

impl PhoneWarmup {
    /// A new warm-up, its first session a few minutes away (or in the phone's next morning).
    pub fn new(phone_id: &str, upkeep: bool, now: DateTime<Utc>, rng: &mut impl Rng) -> Self {
        let mut w = PhoneWarmup { phone_id: phone_id.to_string(), started_at: now, upkeep, ..Default::default() };
        w.next_at = Some(w.soon(now, rng));
        w
    }

    fn zone(&self) -> FixedOffset {
        let minutes = self.offset.unwrap_or_else(local_offset).clamp(-14 * 60, 14 * 60);
        FixedOffset::east_opt(minutes * 60).unwrap_or_else(|| FixedOffset::east_opt(0).unwrap())
    }

    /// The build's day `now` falls on: 1 on the day it started.
    pub fn day(&self, now: DateTime<Utc>) -> u32 {
        u32::try_from((now - self.started_at).num_hours().max(0) / 24).unwrap_or(u32::MAX - 1) + 1
    }

    /// A time in the phone's morning to evening `ahead` days after `after`'s (the day after, if that one's is past).
    pub fn slot(&self, after: DateTime<Utc>, ahead: i64, rng: &mut impl Rng) -> DateTime<Utc> {
        let tz = self.zone();
        let mut ahead = ahead;
        loop {
            let day = after.with_timezone(&tz).date_naive() + Duration::days(ahead);
            let minute = rng.gen_range(WAKE_FROM..WAKE_TO);
            let at = day.and_hms_opt(minute / 60, minute % 60, rng.gen_range(0..60)).and_then(|t| tz.from_local_datetime(&t).single());
            match at.map(|t| t.with_timezone(&Utc)) {
                Some(at) if at > after + Duration::minutes(10) => return at,
                _ => ahead += 1,
            }
        }
    }

    /// In a few minutes while the phone's day is on; otherwise in its next morning to evening.
    pub fn soon(&self, now: DateTime<Utc>, rng: &mut impl Rng) -> DateTime<Utc> {
        let local = now.with_timezone(&self.zone());
        let minute = local.hour() * 60 + local.minute();
        if (WAKE_FROM..WAKE_TO - 15).contains(&minute) {
            now + Duration::minutes(rng.gen_range(1..5))
        } else {
            self.slot(now, i64::from(minute >= WAKE_FROM), rng)
        }
    }

    pub fn is_open(&self) -> bool {
        matches!(self.state, State::Active | State::Paused)
    }

    pub fn due(&self, now: DateTime<Utc>) -> bool {
        self.state == State::Active && self.held.is_none() && self.next_at.is_some_and(|t| t <= now)
    }

    /// The session after a good one: tomorrow during the build, then every two to four days with upkeep; done
    /// without it.
    fn plan_next(&mut self, now: DateTime<Utc>, rng: &mut impl Rng) {
        if self.day(now) < self.days {
            self.next_at = Some(self.slot(now, 1, rng));
        } else if self.upkeep {
            let ahead = rng.gen_range(2..=4);
            self.next_at = Some(self.slot(now, ahead, rng));
        } else {
            self.state = State::Done;
            self.next_at = None;
            self.note = Some(format!("The {}-day build is done.", self.days));
        }
    }

    /// A session long past its time (Masq was closed, the computer slept): moved to soon, not run late at night.
    pub fn catch_up(&mut self, now: DateTime<Utc>, rng: &mut impl Rng) -> bool {
        match self.next_at {
            Some(t) if self.state == State::Active && !self.forced && t < now - Duration::hours(LATE_HOURS) => {
                self.next_at = Some(self.soon(now, rng));
                self.note = Some("A session was missed while Masq was closed; the next one is moved.".into());
                true
            }
            _ => false,
        }
    }

    pub fn postpone(&mut self, now: DateTime<Utc>, minutes: i64, why: &str) {
        self.next_at = Some(now + Duration::minutes(minutes));
        self.note = Some(why.to_string());
    }

    /// A session that couldn't run: tried again in an hour or two, and the warm-up paused after `FAILURES` in a row.
    pub fn failed(&mut self, detail: &str, now: DateTime<Utc>, rng: &mut impl Rng) {
        self.push(Visit { at: now, state: "error".into(), detail: detail.to_string(), mails: 0, seconds: 0 });
        self.failures += 1;
        self.forced = false;
        if self.failures >= FAILURES {
            self.state = State::Paused;
            self.next_at = None;
            self.note = Some(format!("Paused: {FAILURES} sessions in a row couldn't run. The last one: {detail}"));
        } else {
            let later = now + Duration::minutes(rng.gen_range(60..120));
            self.next_at = Some(self.soon(later, rng));
            self.note = Some(format!("A session couldn't run, and is tried again later: {detail}"));
        }
    }

    /// What a session did (the runner's answer). A page that wants the person holds the warm-up.
    pub fn record(&mut self, result: &Value, now: DateTime<Utc>, rng: &mut impl Rng) {
        let state = result["state"].as_str().unwrap_or("error").to_string();
        let detail = result["detail"].as_str().unwrap_or("").to_string();
        if let Some(o) = result["offset"].as_i64().and_then(|o| i32::try_from(o).ok()) {
            self.offset = Some(o);
        }
        match state.as_str() {
            "ok" => {
                let mails = u32::try_from(result["mails"].as_u64().unwrap_or(0)).unwrap_or(0);
                let seconds = u32::try_from(result["seconds"].as_u64().unwrap_or(0)).unwrap_or(0);
                self.push(Visit { at: now, state, detail, mails, seconds });
                self.failures = 0;
                self.forced = false;
                self.sessions += 1;
                self.mails += mails;
                self.seconds += u64::from(seconds);
                self.note = None;
                self.plan_next(now, rng);
            }
            "out" | "check" | "disabled" | "no_app" => {
                self.push(Visit { at: now, state: state.clone(), detail: detail.clone(), mails: 0, seconds: 0 });
                self.failures = 0;
                self.forced = false;
                self.held = Some(state);
                self.state = State::Paused;
                self.next_at = None;
                self.note = Some(detail);
            }
            _ => self.failed(if detail.is_empty() { "the session ended without saying why" } else { &detail }, now, rng),
        }
    }

    /// Resume, or Try Again after a hold: on again, the next session soon.
    pub fn resume(&mut self, now: DateTime<Utc>, rng: &mut impl Rng) {
        self.held = None;
        self.failures = 0;
        self.state = State::Active;
        self.note = None;
        if self.next_at.is_none_or(|t| t < now) {
            self.next_at = Some(self.soon(now, rng));
        }
    }

    fn push(&mut self, v: Visit) {
        self.visits.push(v);
        if self.visits.len() > KEEP {
            self.visits.drain(..self.visits.len() - KEEP);
        }
    }
}

// ----- storage -------------------------------------------------------------

pub fn get(conn: &Connection, phone_id: &str) -> Result<Option<PhoneWarmup>> {
    let raw: Option<String> = conn.query_row("SELECT data FROM phone_warmups WHERE phone_id = ?1", [phone_id], |r| r.get(0)).optional()?;
    raw.map(|r| serde_json::from_str(&r).map_err(Into::into)).transpose()
}

pub fn list(conn: &Connection) -> Result<Vec<PhoneWarmup>> {
    let mut stmt = conn.prepare("SELECT data FROM phone_warmups")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
}

pub fn save(conn: &Connection, w: &PhoneWarmup) -> Result<()> {
    conn.execute(
        "INSERT INTO phone_warmups (phone_id, data) VALUES (?1, ?2) ON CONFLICT(phone_id) DO UPDATE SET data = excluded.data",
        [&w.phone_id, &serde_json::to_string(w)?],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, phone_id: &str) -> Result<()> {
    conn.execute("DELETE FROM phone_warmups WHERE phone_id = ?1", [phone_id])?;
    Ok(())
}

// ----- running it ----------------------------------------------------------

/// A phone stands for itself in `Core::warming` (and so in `busy_with`) as it does in a run: "phone:<its id>".
fn key(id: &str) -> String {
    format!("phone:{id}")
}

/// How a session's try ended, before it is written down.
enum Outcome {
    /// The runner's answer.
    Ran(Value),
    /// Not now: try again in this many minutes, for this reason.
    Later(i64, &'static str),
    /// The phone is gone: the warm-up stops.
    Gone(String),
}

/// A phone in a session; dropped when the session ends however it ends, so the phone never stays "in a session".
struct InSession(Arc<Core>, String);

impl Drop for InSession {
    fn drop(&mut self) {
        if let Ok(mut warming) = self.0.warming.lock() {
            warming.remove(&key(&self.1));
        }
        self.0.phone_warmup_changed(&self.1);
    }
}

impl Core {
    fn phone_warmup_changed(&self, id: &str) {
        (self.notify)("phone-warmup-changed", json!({ "id": id }));
    }

    pub fn phone_warmups(&self) -> Result<Vec<PhoneWarmup>> {
        let mut all = self.with_db(list)?;
        let warming = self.warming.lock().unwrap();
        for w in &mut all {
            w.running = warming.contains(&key(&w.phone_id));
        }
        Ok(all)
    }

    pub async fn phone_warmup_start(&self, id: &str, upkeep: bool) -> Result<PhoneWarmup> {
        let phone = self.phone_get(id).await?;
        if phone.platform == "ios" {
            bail!("Gmail warm-up works on Android phones: Mobilerun can't stop an iPhone between sessions, so it would use minutes all day.");
        }
        let w = self.with_db(|c| {
            let old = get(c, id)?;
            if old.as_ref().is_some_and(|w| w.is_open()) {
                bail!("This phone is already warming up.");
            }
            let mut w = PhoneWarmup::new(id, upkeep, Utc::now(), &mut rand::thread_rng());
            // A phone the last one left on is still to be stopped.
            w.woke = old.is_some_and(|o| o.woke);
            save(c, &w)?;
            Ok(w)
        })?;
        self.phone_warmup_changed(id);
        Ok(w)
    }

    /// Pause, resume (also Try Again after a hold), run now, stop, upkeep on or off, or delete (forget it).
    pub fn phone_warmup_op(&self, id: &str, op: &str) -> Result<Option<PhoneWarmup>> {
        let now = Utc::now();
        if op == "delete" {
            if self.warming.lock().unwrap().contains(&key(id)) {
                bail!("A session is running on this phone. Remove the warm-up once it ends.");
            }
            self.with_db(|c| delete(c, id))?;
            self.phone_warmup_changed(id);
            return Ok(None);
        }
        let w = self.with_db(|c| {
            let mut w = get(c, id)?.ok_or_else(|| anyhow::anyhow!("This phone has no Gmail warm-up"))?;
            let mut rng = rand::thread_rng();
            match op {
                "pause" if w.state == State::Active => {
                    w.state = State::Paused;
                    w.note = Some("Paused by you.".into());
                }
                "resume" if w.is_open() => w.resume(now, &mut rng),
                "run_now" if w.is_open() => {
                    w.resume(now, &mut rng);
                    w.forced = true;
                    w.next_at = Some(now);
                }
                "stop" => {
                    w.state = State::Stopped;
                    w.next_at = None;
                    w.forced = false;
                }
                "upkeep_on" | "upkeep_off" => {
                    w.upkeep = op == "upkeep_on";
                    if w.upkeep && w.state == State::Done {
                        w.state = State::Active;
                        w.note = None;
                        w.next_at = Some(w.soon(now, &mut rng));
                    }
                }
                "pause" | "resume" | "run_now" => bail!("This warm-up has ended. Start a new one."),
                other => bail!("Masq doesn't know the warm-up action “{other}”"),
            }
            save(c, &w)?;
            Ok(w)
        })?;
        self.phone_warmup_changed(id);
        Ok(Some(w))
    }

    /// Forgets a deleted phone's warm-up.
    pub(crate) fn phone_warmup_forget(&self, id: &str) {
        if self.with_db(|c| delete(c, id)).is_ok() {
            self.phone_warmup_changed(id);
        }
    }

    /// Starts the sessions that are due, at most `AT_ONCE` at a time. Called every few seconds with the other ticks.
    pub async fn phone_warmup_tick(self: &Arc<Self>) {
        if self.quitting() {
            return;
        }
        let now = Utc::now();
        let Ok(all) = self.with_db(list) else { return };
        // Phones a session started and nobody stopped (whatever the warm-up's state now): stopped before anything else.
        let leftover: Vec<String> = {
            let warming = self.warming.lock().unwrap();
            all.iter().filter(|w| w.woke && !warming.contains(&key(&w.phone_id))).map(|w| w.phone_id.clone()).collect()
        };
        for id in &leftover {
            self.phone_warmup_put_away(id, "Masq stopped the phone it had started for a session that was cut short.").await;
        }
        let mut running = {
            let warming = self.warming.lock().unwrap();
            all.iter().filter(|w| warming.contains(&key(&w.phone_id))).count()
        };
        for id in all.into_iter().filter(|w| w.state == State::Active).map(|w| w.phone_id) {
            let k = key(&id);
            if leftover.contains(&id) || self.warming.lock().unwrap().contains(&k) {
                continue;
            }
            let busy = self.busy_with(&k).is_some();
            let full = running >= AT_ONCE;
            // Read and saved in one step: the person may pause or stop it at any moment.
            let step = self.with_db(|c| {
                let Some(mut w) = get(c, &id)?.filter(|w| w.state == State::Active) else { return Ok(None) };
                let mut rng = rand::thread_rng();
                let mut changed = w.catch_up(now, &mut rng);
                let mut start = None;
                if w.due(now) {
                    if busy {
                        w.postpone(now, 20, "Postponed: a flow was running on the phone.");
                        changed = true;
                    } else if full {
                        w.postpone(now, 20, "Postponed: 2 other phones were warming up.");
                        changed = true;
                    } else {
                        let day = w.day(now);
                        start = Some((w.forced, day, day > w.days));
                    }
                }
                if changed {
                    save(c, &w)?;
                }
                Ok(Some((changed, start)))
            });
            let Ok(Some((changed, start))) = step else { continue };
            if changed {
                self.phone_warmup_changed(&id);
            }
            if let Some((forced, day, upkeep)) = start {
                running += 1;
                self.warming.lock().unwrap().insert(k);
                let in_session = InSession(self.clone(), id);
                tokio::spawn(async move {
                    in_session.0.phone_warmup_session(&in_session.1, forced, day, upkeep).await;
                });
            }
        }
    }

    async fn phone_warmup_session(&self, id: &str, forced: bool, day: u32, upkeep: bool) {
        self.phone_warmup_changed(id); // "in a session" shows
        let (outcome, stop_failed) = self.phone_warmup_visit(id, forced, day, upkeep).await;
        let now = Utc::now();
        let _ = self.with_db(|c| {
            let Some(mut w) = get(c, id)? else { return Ok(()) }; // removed while it ran
            let mut rng = rand::thread_rng();
            let active = w.state == State::Active;
            match outcome {
                Ok(Outcome::Ran(r)) if active => w.record(&r, now, &mut rng),
                Ok(Outcome::Ran(r)) => {
                    // Paused or stopped while it ran: what it did is kept, the person's choice stands.
                    let (state, next) = (w.state, w.next_at);
                    w.record(&r, now, &mut rng);
                    (w.state, w.next_at) = (state, next);
                }
                Ok(Outcome::Later(minutes, why)) if active => w.postpone(now, minutes, why),
                Ok(Outcome::Gone(why)) => {
                    w.state = State::Stopped;
                    w.next_at = None;
                    w.note = Some(why);
                }
                Err(e) if active => w.failed(&format!("{e:#}"), now, &mut rng),
                _ => {}
            }
            if let Some(e) = &stop_failed {
                w.note = Some(format!("Masq started the phone for the session and couldn't stop it again, so it may still be using minutes. Masq keeps trying: {e}"));
            }
            save(c, &w)
        });
    }

    /// One session: the phone made ready (a stopped one started), the runner's visit to the Gmail app, and a phone
    /// this started stopped again. Also says when stopping it failed.
    async fn phone_warmup_visit(&self, id: &str, forced: bool, day: u32, upkeep: bool) -> (Result<Outcome>, Option<String>) {
        let phone = match self.phone_get(id).await {
            Ok(p) => p,
            Err(e) if format!("{e:#}").contains("doesn't have that phone") => {
                return (Ok(Outcome::Gone("Stopped: the phone was deleted at Mobilerun.".into())), None);
            }
            Err(e) => return (Err(e), None),
        };
        match phone.state.as_str() {
            "ready" if !forced => return (Ok(Outcome::Later(30, "Postponed: the phone was on, so someone may be using it.")), None),
            "ready" => {}
            "stopped" => {
                // Written down before the phone is started: if Masq ends in the middle, it is stopped later.
                if let Err(e) = self.phone_warmup_set_woke(id, true) {
                    return (Err(e), None);
                }
                let result = match self.phone_warmup_wake(id).await {
                    // It may have come up after all: it mustn't go on using minutes.
                    Err(e) => Err(e),
                    Ok(()) => self.phone_warmup_run(&phone, day, upkeep).await.map(Outcome::Ran),
                };
                let stop = self.phone_stop(id).await.err().map(|e| format!("{e:#}"));
                if stop.is_none() {
                    let _ = self.phone_warmup_set_woke(id, false);
                }
                return (result, stop);
            }
            "terminated" => return (Ok(Outcome::Gone("Stopped: the phone was deleted at Mobilerun.".into())), None),
            "maintenance" => return (Ok(Outcome::Later(60, "Postponed: Mobilerun has the phone in maintenance.")), None),
            _ => return (Ok(Outcome::Later(10, "Postponed: the phone was starting or stopping.")), None),
        }
        // On already, and Run Now asked: it is left on afterwards, as it was.
        (self.phone_warmup_run(&phone, day, upkeep).await.map(Outcome::Ran), None)
    }

    fn phone_warmup_set_woke(&self, id: &str, woke: bool) -> Result<()> {
        self.with_db(|c| {
            if let Some(mut w) = get(c, id)? {
                w.woke = woke;
                save(c, &w)?;
            }
            Ok(())
        })
    }

    /// Stops a phone a session started and left on; once it is stopped (or gone), it is no longer the warm-up's to
    /// stop. A failure is tried again at the next tick.
    async fn phone_warmup_put_away(&self, id: &str, note: &str) {
        let stopped = match self.phone_stop(id).await {
            Ok(()) => true,
            // Refused, perhaps because it is off already (Mobilerun's auto-stop) or gone: then there's nothing to do.
            Err(e) => {
                format!("{e:#}").contains("doesn't have that phone")
                    || self.phone_get(id).await.is_ok_and(|p| matches!(p.state.as_str(), "stopped" | "terminated"))
            }
        };
        if !stopped {
            return;
        }
        let _ = self.with_db(|c| {
            let Some(mut w) = get(c, id)? else { return Ok(()) };
            w.woke = false;
            w.note = Some(note.to_string());
            save(c, &w)
        });
        self.phone_warmup_changed(id);
    }

    /// At quit: stops the phones sessions started, also those in the middle of a session (its runner ends with Masq).
    /// Waits at most `QUIT_WAIT`: Mobilerun slow to answer (each request may take a minute) mustn't hold the quit up
    /// past the moment the app ends the core, before runs have written themselves to the history. A phone left
    /// woken is stopped at the next start's tick, as one is after a crash.
    pub async fn phone_warmup_quit(&self) {
        let Ok(all) = self.with_db(list) else { return };
        let woke = all.into_iter().filter(|w| w.woke).map(|w| w.phone_id);
        let all = futures_util::future::join_all(woke.map(|id| async move {
            self.phone_warmup_put_away(&id, "Masq stopped the phone when it quit, in the middle of a session.").await;
        }));
        let _ = tokio::time::timeout(QUIT_WAIT, all).await;
    }

    /// Starts a stopped phone and waits until Mobilerun has it ready.
    async fn phone_warmup_wake(&self, id: &str) -> Result<()> {
        self.phone_resume(id).await?;
        let until = tokio::time::Instant::now() + START_WAIT;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(4)).await;
            match self.phone_get(id).await?.state.as_str() {
                "ready" => return Ok(()),
                "terminated" => bail!("Mobilerun doesn't have that phone any more."),
                "maintenance" => bail!("Mobilerun has put the phone in maintenance."),
                _ => {}
            }
            if tokio::time::Instant::now() > until {
                bail!("The phone wasn't ready after {} minutes.", START_WAIT.as_secs() / 60);
            }
        }
    }

    async fn phone_warmup_run(&self, phone: &crate::phones::Phone, day: u32, upkeep: bool) -> Result<Value> {
        let settings = self.settings()?;
        let key = self.mobilerun_key_for_phone(&phone.id).await?;
        let dir = self.paths.state.join("phones").join(&phone.id);
        std::fs::create_dir_all(&dir)?;
        let payload = json!({
            "phone": { "id": phone.id, "name": phone.name, "platform": phone.platform },
            "key": key, "base": crate::phones::api_base(), "day": day, "upkeep": upkeep,
        });
        crate::runner::oneshot_within(&settings, &self.paths.engines(), "phone_gmail", payload, &dir, SESSION_LIMIT).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::rngs::StdRng;
    use rand::SeedableRng;

    fn t(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    fn local(w: &PhoneWarmup, at: DateTime<Utc>) -> u32 {
        let l = at.with_timezone(&w.zone());
        l.hour() * 60 + l.minute()
    }

    #[test]
    fn sessions_fall_in_the_phones_own_day_once_a_day_then_every_few_days() {
        let mut rng = StdRng::seed_from_u64(7);
        // India (+5:30): 10:00 there is 04:30 UTC.
        let mut w = PhoneWarmup { offset: Some(330), ..PhoneWarmup::new("p1", true, t("2026-12-11T04:30:00Z"), &mut rng) };
        w.next_at = Some(w.soon(t("2026-12-11T04:30:00Z"), &mut rng));
        let first = w.next_at.unwrap();
        assert!(first > t("2026-12-11T04:30:00Z") && first < t("2026-12-11T04:36:00Z"), "in its morning: soon, {first}");
        // At 23:00 there it waits for the next morning.
        let late = w.soon(t("2026-12-11T17:30:00Z"), &mut rng);
        assert!((WAKE_FROM..WAKE_TO).contains(&local(&w, late)) && late > t("2026-12-12T03:00:00Z"), "{late}");
        // A good session: the next one tomorrow, in its waking hours.
        w.record(&json!({ "state": "ok", "mails": 2, "seconds": 190, "offset": 330 }), t("2026-12-11T05:00:00Z"), &mut rng);
        let next = w.next_at.unwrap();
        assert_eq!(next.with_timezone(&w.zone()).date_naive().to_string(), "2026-12-12");
        assert!((WAKE_FROM..WAKE_TO).contains(&local(&w, next)));
        assert_eq!((w.sessions, w.mails, w.seconds, w.visits.len()), (1, 2, 190, 1));
        // After the build: every two to four days with upkeep.
        let day15 = t("2026-12-25T06:00:00Z");
        assert_eq!(w.day(day15), 15);
        w.record(&json!({ "state": "ok", "mails": 1, "seconds": 120 }), day15, &mut rng);
        let gap = w.next_at.unwrap().with_timezone(&w.zone()).date_naive() - day15.with_timezone(&w.zone()).date_naive();
        assert!((2..=4).contains(&gap.num_days()), "{gap}");
        // Without upkeep it ends.
        w.upkeep = false;
        w.record(&json!({ "state": "ok" }), day15, &mut rng);
        assert_eq!((w.state, w.next_at), (State::Done, None));
    }

    #[test]
    fn a_page_that_wants_the_person_holds_it_until_try_again() {
        let mut rng = StdRng::seed_from_u64(1);
        let now = t("2026-12-11T10:00:00Z");
        let mut w = PhoneWarmup { offset: Some(0), ..PhoneWarmup::new("p1", true, now, &mut rng) };
        for held in ["out", "check", "disabled", "no_app"] {
            w.record(&json!({ "state": held, "detail": "Google wants you" }), now, &mut rng);
            assert_eq!((w.state, w.held.as_deref(), w.next_at, w.note.as_deref()), (State::Paused, Some(held), None, Some("Google wants you")));
            assert!(!w.due(now + Duration::days(3)));
            w.resume(now, &mut rng);
            assert_eq!((w.state, w.held.as_deref()), (State::Active, None));
            assert!(w.next_at.unwrap() <= now + Duration::minutes(5), "Try Again runs soon");
        }
    }

    #[test]
    fn sessions_that_cannot_run_are_retried_then_pause_it() {
        let mut rng = StdRng::seed_from_u64(2);
        let now = t("2026-12-11T10:00:00Z");
        let mut w = PhoneWarmup { offset: Some(0), ..PhoneWarmup::new("p1", true, now, &mut rng) };
        w.failed("no minutes left", now, &mut rng);
        assert!(w.state == State::Active && w.next_at.unwrap() >= now + Duration::minutes(60));
        w.record(&json!({ "state": "error", "detail": "Mobilerun is busy" }), now, &mut rng);
        assert_eq!(w.state, State::Active);
        w.failed("no minutes left", now, &mut rng);
        assert_eq!((w.state, w.next_at), (State::Paused, None));
        assert!(w.note.as_deref().unwrap().contains("3 sessions in a row") && w.note.as_deref().unwrap().contains("no minutes left"));
        // A good one in between resets the count.
        let mut v = PhoneWarmup { offset: Some(0), ..PhoneWarmup::new("p2", true, now, &mut rng) };
        v.failed("x", now, &mut rng);
        v.record(&json!({ "state": "ok" }), now, &mut rng);
        assert_eq!(v.failures, 0);
    }

    #[test]
    fn a_session_missed_while_masq_was_closed_is_moved_not_run_at_night() {
        let mut rng = StdRng::seed_from_u64(3);
        let mut w = PhoneWarmup { offset: Some(0), next_at: Some(t("2026-12-11T10:00:00Z")), ..Default::default() };
        assert!(!w.catch_up(t("2026-12-11T12:00:00Z"), &mut rng), "two hours late still runs");
        assert!(w.catch_up(t("2026-12-11T23:30:00Z"), &mut rng));
        let moved = w.next_at.unwrap();
        assert!(moved > t("2026-12-12T09:00:00Z") && (WAKE_FROM..WAKE_TO).contains(&local(&w, moved)), "{moved}");
        // Run Now isn't moved.
        w.forced = true;
        w.next_at = Some(t("2026-12-11T10:00:00Z"));
        assert!(!w.catch_up(t("2026-12-11T23:30:00Z"), &mut rng));
    }

    #[test]
    fn storage_roundtrip_and_the_visit_list_stays_short() {
        let conn = crate::db::memory();
        let mut rng = StdRng::seed_from_u64(4);
        let now = t("2026-12-11T10:00:00Z");
        let mut w = PhoneWarmup::new("p1", false, now, &mut rng);
        for _ in 0..40 {
            w.push(Visit { at: now, state: "ok".into(), detail: String::new(), mails: 1, seconds: 60 });
        }
        w.running = true;
        save(&conn, &w).unwrap();
        let back = get(&conn, "p1").unwrap().unwrap();
        assert_eq!((back.visits.len(), back.upkeep, back.running, back.next_at), (KEEP, false, false, w.next_at));
        assert_eq!(list(&conn).unwrap().len(), 1);
        delete(&conn, "p1").unwrap();
        assert!(get(&conn, "p1").unwrap().is_none());
        // One stored before a field existed still loads.
        conn.execute("INSERT INTO phone_warmups (phone_id, data) VALUES ('old', '{\"phone_id\":\"old\",\"state\":\"paused\"}')", []).unwrap();
        assert_eq!(get(&conn, "old").unwrap().unwrap().state, State::Paused);
    }
}
