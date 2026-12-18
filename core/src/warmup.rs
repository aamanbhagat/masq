//! Warm-up plans: a schedule of automated, human-paced browsing sessions per profile. First the build (one to
//! three weeks), then, if asked for, upkeep: a few short sessions a week for as long as it is left on.
//!
//! The runner works out who the profile is and where it lives, and the schedule (`warmup_plan`, `warmup_upkeep`),
//! and runs each session (`warmup_session`); this module stores the plan, decides what is due, and keeps the
//! report of what the sessions built: a profile is "warmed" by what is in that report, not by the plan running out.
//! `Core` drives it.
use anyhow::{anyhow, Result};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use rand::seq::SliceRandom;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

use crate::personas::Persona;

/// A session more than this late (app closed, no free key for hours) is skipped, not run at an odd hour.
pub const MISSED_AFTER: Duration = Duration::hours(3);
const LOG_CAP: usize = 400;
const VISITED_CAP: usize = 60;
/// Finished sessions kept in the schedule once upkeep has begun (the report keeps the count of all of them).
const KEPT_SESSIONS: usize = 30;
const SITES_CAP: usize = 400;

// What "warmed" means: enough days browsed on, enough days between the first of them and the latest, enough sites,
// some of them gone back to, and at least one search that a search engine answered.
pub const WARM_DAYS: u32 = 4;
pub const WARM_SPAN_DAYS: u32 = 5;
pub const WARM_SITES: u32 = 12;
pub const WARM_RETURNS: u32 = 4;
/// This many sessions running that couldn't run pauses the warm-up: upkeep has no end, and a proxy that has
/// expired would otherwise fail unseen for months.
pub const FAILING: usize = 3;
/// The note of a session Masq was closed in the middle of.
pub const INTERRUPTED: &str = "interrupted: Masq closed during the session";

fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Active,
    Paused,
    Done,
    Stopped,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    Pending,
    Running,
    Done,
    Missed,
    Failed,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Planned {
    pub at: DateTime<Utc>,
    pub minutes: f64,
    pub day: u32,
    pub state: SessionState,
    #[serde(default)]
    pub note: Option<String>,
    /// When a postponed session is tried again. `at` stays the planned time, which lateness is counted from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<DateTime<Utc>>,
    /// One of the short sessions that keep the profile alive after its build.
    #[serde(default)]
    pub upkeep: bool,
}

/// The social sites warm-up can visit (runner/social.py `SITES`, and Gmail: runner/gmail.py), each the person signs in
/// to in the profile themselves.
pub const SOCIALS: [&str; 10] = ["gmail", "facebook", "instagram", "x", "tiktok", "youtube", "linkedin", "reddit", "pinterest", "threads"];
/// At most this many profiles warming up a Gmail account are in a session at once: Google sees accounts that are
/// always used together, and a household doesn't read nine inboxes at the same moment.
pub const GMAIL_AT_ONCE: usize = 2;

/// The social accounts a warm-up visits, as asked: known ones only, each once, in the order given.
pub fn socials_of(asked: &[String]) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for s in asked.iter().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()) {
        if !SOCIALS.contains(&s.as_str()) {
            return Err(anyhow!("Warm-up can't visit the social site {s:?}"));
        }
        if !out.contains(&s) {
            out.push(s);
        }
    }
    Ok(out)
}

/// How warm-up's visits to one social account have gone.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct SocialSeen {
    /// Visits in which it used the site (not those stopped at a sign-in page or a check).
    pub visits: u32,
    pub minutes: f64,
    pub last: Option<DateTime<Utc>>,
    /// How the latest visit found it: "ok", "signed_out" (sign in to it in the profile) or "check" (it wants the
    /// person to confirm the account); for Gmail also "disabled" (Google shows the account disabled) and "retry"
    /// (held after a check or a disabled account, and asked by the person to try again).
    pub state: String,
}

/// One of the things a profile needs before it is called warmed: how much of it there is, and how much is needed.
/// `key`: days, span, sites, returns or searches.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Goal {
    pub key: String,
    pub has: u32,
    pub needs: u32,
}

/// What the sessions have built so far, from what each one reported.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Report {
    /// The first and the latest page it read.
    pub first: Option<DateTime<Utc>>,
    pub last: Option<DateTime<Utc>>,
    /// The days (in the profile's own time zone) it browsed on, oldest first.
    pub days: Vec<String>,
    /// Each site it has been to, and in how many sessions.
    pub sites: BTreeMap<String, u32>,
    /// Visits to a site it had been to in an earlier session.
    pub returns: u32,
    pub pages: u32,
    pub sessions: u32,
    pub searches: u32,
    pub search_refused: u32,
    pub refused: u32,
    pub challenges: u32,
    pub videos: u32,
    /// The kinds of cookie the profile held when its last session ended, and how many sites had set any.
    pub cookies: Vec<String>,
    pub cookie_sites: u32,
    /// The last few sessions: pages read, times refused or checked, searches answered, search engines that refused.
    pub recent: Vec<[u32; 4]>,
    pub warmed_at: Option<DateTime<Utc>>,
    /// How far each thing "warmed" needs has got.
    pub goals: Vec<Goal>,
    /// Said when the proxy's IP, not the warm-up, is what is failing.
    pub warning: Option<String>,
    /// Each social account it visits, by site.
    pub socials: BTreeMap<String, SocialSeen>,
}

impl Report {
    /// Nothing built yet, with the goals set out.
    fn new() -> Self {
        let mut r = Report::default();
        r.judge(Utc::now());
        r
    }

    fn add(&mut self, result: &Value, now: DateTime<Utc>) {
        let stats = &result["stats"];
        let n = |k: &str| stats[k].as_u64().unwrap_or(0) as u32;
        let pages = n("pages").max(result["visited"].as_array().map(|v| v.len() as u32).unwrap_or(0));
        self.sessions += 1;
        self.pages += pages;
        self.searches += n("searches");
        self.search_refused += n("search_refused");
        self.refused += n("refused");
        self.challenges += n("challenges");
        self.videos += n("videos");
        if pages > 0 {
            self.first.get_or_insert(now);
            self.last = Some(now);
            let day = stats["date"].as_str().map(String::from).unwrap_or_else(|| now.format("%Y-%m-%d").to_string());
            if !self.days.contains(&day) {
                self.days.push(day);
            }
        }
        for site in stats["sites"].as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
            if let Some(seen) = self.sites.get_mut(site) {
                *seen += 1;
                self.returns += 1;
            } else if self.sites.len() < SITES_CAP {
                self.sites.insert(site.to_string(), 1);
            }
        }
        if let Some(kinds) = stats["cookies"].as_array() {
            self.cookies = kinds.iter().filter_map(|v| v.as_str().map(String::from)).collect();
            self.cookie_sites = n("cookie_sites");
        }
        for v in result["social"].as_array().into_iter().flatten() {
            let (Some(site), Some(state)) = (v["site"].as_str(), v["state"].as_str()) else { continue };
            if !SOCIALS.contains(&site) || !matches!(state, "ok" | "signed_out" | "check" | "disabled") {
                continue; // skipped for want of time, or left at a bot check: nothing learnt about the account
            }
            let seen = self.socials.entry(site.to_string()).or_default();
            seen.state = state.to_string();
            seen.last = Some(now);
            if state == "ok" {
                seen.visits += 1;
                seen.minutes += v["seconds"].as_f64().unwrap_or(0.0) / 60.0;
            }
        }
        self.recent.push([pages, n("refused") + n("challenges"), n("searches"), n("search_refused")]);
        let excess = self.recent.len().saturating_sub(3);
        self.recent.drain(..excess);
        self.judge(now);
    }

    /// Works out how far each goal has got, whether the IP is the trouble, and notes the moment it became warmed.
    fn judge(&mut self, now: DateTime<Utc>) {
        let goal = |key: &str, has: usize, needs: u32| Goal { key: key.into(), has: has as u32, needs };
        self.goals = vec![
            goal("days", self.days.len(), WARM_DAYS),
            goal("span", self.span_days() as usize, WARM_SPAN_DAYS),
            goal("sites", self.sites.len(), WARM_SITES),
            goal("returns", self.returns as usize, WARM_RETURNS),
            goal("searches", self.searches as usize, 1),
        ];
        if self.warmed_at.is_none() && self.goals.iter().all(|g| g.has >= g.needs) {
            self.warmed_at = Some(now);
        }
        let sum = |i: usize| self.recent.iter().map(|r| r[i]).sum::<u32>();
        self.warning = if self.recent.len() < 2 {
            None
        } else if sum(1) >= 4 && sum(1) >= sum(0) {
            Some(format!(
                "In the last {} sessions sites refused this proxy's IP or put a bot check in front of it {} times, against {} pages read. \
                 The IP's reputation is the problem, and warm-up can't mend that: try another proxy.", self.recent.len(), sum(1), sum(0)))
        } else if sum(2) == 0 && sum(3) >= 2 {
            Some("No search engine has accepted this proxy's IP in the last sessions, so nothing was searched for. Try another proxy.".into())
        } else {
            None
        };
    }

    pub fn warmed(&self) -> bool {
        self.warmed_at.is_some()
    }

    /// Calendar days from the first day it browsed on to the latest: how old its oldest traces are.
    pub fn span_days(&self) -> i64 {
        let day = |d: Option<&String>| d.and_then(|d| d.parse::<NaiveDate>().ok());
        match (day(self.days.first()), day(self.days.last())) {
            (Some(a), Some(b)) => (b - a).num_days().max(0),
            _ => 0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Warmup {
    pub profile_id: String,
    pub state: State,
    pub days: u32,
    pub created_at: DateTime<Utc>,
    pub timezone: String,
    pub locale: String,
    pub lang: String,
    pub country: String,
    /// The exit IP the warm-up browses from: the one seen when it began, or the latest it carried on with.
    pub ip: Option<String>,
    /// Whether a new exit IP in the profile's own country (a rotating or mobile proxy's) is taken on and the
    /// warm-up carries on, instead of pausing. A new IP in another country pauses it either way.
    #[serde(default = "yes")]
    pub follow_ip: bool,
    /// The new exit IP a session found and wasn't run on, while the warm-up is paused for it: Resume takes it on.
    #[serde(default)]
    pub new_ip: Option<String>,
    pub persona: Value,
    pub sessions: Vec<Planned>,
    /// Whether it carries on after the build with a few short sessions a week, until it is stopped.
    #[serde(default)]
    pub upkeep: bool,
    #[serde(default)]
    pub targets: Vec<String>,
    /// Social accounts (`SOCIALS`) the person signed in to in the profile, visited from the first day.
    #[serde(default)]
    pub socials: Vec<String>,
    /// The sites the profile's person keeps going back to, chosen by the first sessions.
    #[serde(default)]
    pub homes: Vec<Value>,
    #[serde(default)]
    pub visited: Vec<String>,
    #[serde(default)]
    pub report: Report,
    #[serde(default)]
    pub log: Vec<Value>,
    /// Why it is paused or stopped, shown to the user.
    #[serde(default)]
    pub reason: Option<String>,
    /// The persona pack it uses (a copy, taken when it was chosen: changing or deleting the template doesn't change
    /// a warm-up that is running), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack: Option<Persona>,
    /// The pack's sites that wouldn't open (refused the proxy, put up a bot check, didn't answer), and how often.
    /// One that has failed `PACK_FAILS` times is left out of its sessions.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub pack_failed: BTreeMap<String, u32>,
}

/// Times a persona site may fail before the warm-up leaves it out.
pub const PACK_FAILS: u32 = 2;

impl Warmup {
    /// Builds a warm-up from the runner's `warmup_plan` result.
    pub fn from_plan(profile_id: &str, days: u32, upkeep: bool, targets: Vec<String>, socials: &[String], plan: &Value) -> Result<Self> {
        let s = |k: &str| plan[k].as_str().map(String::from).ok_or_else(|| anyhow!("warm-up plan is missing {k}"));
        let sessions: Vec<Planned> = plan["sessions"]
            .as_array()
            .ok_or_else(|| anyhow!("warm-up plan has no sessions"))?
            .iter()
            .map(|x| -> Result<Planned> {
                Ok(Planned {
                    at: x["at"].as_str().ok_or_else(|| anyhow!("session without a time"))?.parse()?,
                    minutes: x["minutes"].as_f64().unwrap_or(10.0),
                    day: x["day"].as_u64().unwrap_or(1) as u32,
                    state: SessionState::Pending,
                    note: None,
                    retry_at: None,
                    upkeep: x["upkeep"].as_bool().unwrap_or(false),
                })
            })
            .collect::<Result<_>>()?;
        if sessions.is_empty() {
            return Err(anyhow!("warm-up plan has no sessions"));
        }
        Ok(Warmup {
            profile_id: profile_id.into(),
            state: State::Active,
            days,
            created_at: Utc::now(),
            timezone: s("timezone")?,
            locale: s("locale")?,
            lang: s("lang")?,
            country: s("country")?,
            ip: plan["ip"].as_str().map(String::from),
            follow_ip: true,
            new_ip: None,
            persona: plan["persona"].clone(),
            sessions,
            upkeep,
            // "example.com" is how people write a site: it is the one at https://. What isn't a web address is left out.
            targets: targets.iter().map(|t| t.trim()).filter_map(|t| {
                if t.starts_with("http://") || t.starts_with("https://") {
                    Some(t.to_string())
                } else {
                    (t.contains('.') && !t.contains("://") && !t.contains(char::is_whitespace)).then(|| format!("https://{t}"))
                }
            }).collect(),
            socials: socials_of(socials)?,
            homes: Vec::new(),
            visited: Vec::new(),
            report: Report::new(),
            log: Vec::new(),
            reason: None,
            pack: None,
            pack_failed: BTreeMap::new(),
        })
    }

    /// Uses persona pack `pack` from the next session on, or none.
    pub fn set_pack(&mut self, pack: Option<Persona>) {
        let was = self.pack.as_ref().map(|p| p.name.clone());
        let now = pack.as_ref().map(|p| p.name.clone());
        self.pack = pack;
        self.pack_failed.clear();
        match (was, now) {
            (_, Some(n)) => self.note("plan", &format!("Persona: {n}, from the next session")),
            (Some(_), None) => self.note("plan", "No persona from the next session: only the ordinary life of its country"),
            (None, None) => {}
        }
    }

    /// The pack's sites left out for having failed too often.
    pub fn pack_skip(&self) -> Vec<&String> {
        self.pack_failed.iter().filter(|(_, n)| **n >= PACK_FAILS).map(|(s, _)| s).collect()
    }

    pub fn is_open(&self) -> bool {
        matches!(self.state, State::Active | State::Paused)
    }

    /// Whether it warms up a Gmail account.
    pub fn has_gmail(&self) -> bool {
        self.socials.iter().any(|s| s == "gmail")
    }

    /// Whether its Gmail is held: the last visit found a check that wants the person, or the account disabled.
    /// Visiting again would only show Google the same page from a script; the person clears it, then asks to try
    /// again (`retry_held`).
    pub fn gmail_held(&self) -> bool {
        self.report.socials.get("gmail").is_some_and(|g| matches!(g.state.as_str(), "check" | "disabled"))
    }

    /// Whether its Gmail is used in sessions now.
    pub fn uses_gmail(&self) -> bool {
        self.has_gmail() && !self.gmail_held()
    }

    /// Lets a held Gmail be visited again from the next session.
    pub fn retry_held(&mut self) {
        if self.has_gmail() && self.gmail_held() {
            if let Some(g) = self.report.socials.get_mut("gmail") {
                g.state = "retry".into();
            }
            self.note("plan", "Gmail: trying again at the next session");
        }
    }

    /// Marks sessions that are too late to run as missed. Returns whether anything changed.
    pub fn mark_missed(&mut self, now: DateTime<Utc>) -> bool {
        let mut changed = false;
        for s in &mut self.sessions {
            if s.state == SessionState::Pending && s.at + MISSED_AFTER < now {
                s.state = SessionState::Missed;
                s.note = Some("skipped: too late to run at a natural time".into());
                changed = true;
            }
        }
        changed
    }

    /// Index of the session that should run now, if any.
    pub fn due(&self, now: DateTime<Utc>) -> Option<usize> {
        if self.state != State::Active {
            return None;
        }
        self.sessions.iter().position(|s| s.state == SessionState::Pending && s.retry_at.unwrap_or(s.at) <= now)
    }

    pub fn next(&self) -> Option<&Planned> {
        self.sessions.iter().find(|s| matches!(s.state, SessionState::Pending | SessionState::Running))
    }

    fn ran(&self) -> bool {
        self.report.sessions > 0 || self.sessions.iter().any(|s| s.state == SessionState::Done)
    }

    /// With upkeep on, an active warm-up that has run out of planned sessions wants its next weeks planned.
    pub fn wants_upkeep(&self) -> bool {
        self.state == State::Active && self.upkeep && self.next().is_none() && self.ran()
    }

    /// Ends the warm-up once no session is left to run: stopped (and saying why) when none ever ran, so a week with
    /// Masq closed or a dead proxy doesn't leave a profile called warmed; done otherwise, saying what is still
    /// short if the report doesn't call it warmed. With upkeep on it doesn't end: see `wants_upkeep`.
    /// Returns true when it just ended.
    pub fn finish_if_complete(&mut self) -> bool {
        if self.state != State::Active || self.next().is_some() {
            return false;
        }
        if !self.ran() {
            self.state = State::Stopped;
            self.reason = Some("None of the sessions could run, so the profile isn't warmed up. Start a new warm-up to try again.".into());
            return true;
        }
        if self.upkeep {
            return false;
        }
        self.state = State::Done;
        if !self.report.warmed() {
            self.reason = Some("The sessions are over, but the profile isn't warmed yet: the report shows what is still short. Turn on upkeep to carry on from here.".into());
        }
        true
    }

    /// Pauses at session `i`, which wasn't run because the proxy's exit IP changed (the runner's `aborted:
    /// ip_changed` result: the new IP and its country, if known), saying why and what to do. A new IP the profile
    /// could live on (its own country, or one that can't be told) is kept for Resume to take on.
    pub fn pause_for_ip(&mut self, i: usize, result: &Value) {
        let old = self.ip.clone().unwrap_or_else(|| "unknown".into());
        let seen = result["ip"].as_str().unwrap_or("unknown");
        let there = result["country"].as_str().filter(|c| !c.is_empty());
        self.sessions[i].state = SessionState::Pending;
        if self.state == State::Stopped {
            return; // the person stopped it while the session was ending
        }
        self.state = State::Paused;
        self.new_ip = None;
        self.reason = Some(match there {
            Some(c) if !c.eq_ignore_ascii_case(&self.country) => format!(
                "The proxy's exit IP moved from {old} ({here}) to {seen} ({c}). This profile's sites, language and clock are {here}'s, so the warm-up is paused. Give it a proxy in {here} and resume, or start a new warm-up for {c}.",
                here = self.country),
            _ => {
                self.new_ip = (seen != "unknown").then(|| seen.to_string());
                let why = match there {
                    None => format!(" Couldn't tell which country {seen} is in, so it's paused."),
                    Some(_) if self.has_gmail() => " This profile warms up a Gmail account, so any new network pauses it: Google would see the account jump from one network to another (switching Wi-Fi does this).".into(),
                    Some(_) if !self.follow_ip => " It's paused because Keep going on a new IP is off.".into(),
                    Some(_) => " It's paused.".into(),
                };
                let what = if self.has_gmail() {
                    " If this is now the profile's usual network, resume to carry on with it; if not, go back to the usual network first."
                } else {
                    " Resume to carry on with the new IP, or fix the proxy first."
                };
                format!("The exit IP changed from {old} to {seen}.{why}{what}")
            }
        });
        for e in result["log"].as_array().into_iter().flatten() {
            self.log.push(e.clone());
        }
    }

    /// Resumes a paused warm-up, on the new exit IP it was paused for, if any.
    pub fn resume(&mut self, now: DateTime<Utc>) {
        if self.state != State::Paused {
            return;
        }
        if let Some(ip) = self.new_ip.take() {
            self.note("new_ip", &format!("Carrying on with the new exit IP {ip}"));
            self.ip = Some(ip);
        }
        self.state = State::Active;
        self.reason = None;
        self.mark_missed(now);
        self.finish_if_complete();
    }

    /// Turns upkeep on or off. On, a warm-up whose build has ended carries on from where it is; off, the upkeep
    /// sessions still planned are dropped, and it ends once its build has.
    pub fn set_upkeep(&mut self, on: bool) {
        self.upkeep = on;
        if on {
            if self.state == State::Done {
                self.state = State::Active;
                self.reason = None;
            }
        } else {
            self.sessions.retain(|s| !(s.upkeep && s.state == SessionState::Pending));
            self.finish_if_complete();
        }
    }

    /// Adds the next weeks of upkeep. The oldest finished sessions drop off the schedule, which would otherwise grow
    /// for as long as upkeep runs; the report has counted them.
    pub fn extend(&mut self, plan: &Value) -> Result<usize> {
        let more: Vec<Planned> = plan["sessions"]
            .as_array()
            .ok_or_else(|| anyhow!("upkeep plan has no sessions"))?
            .iter()
            .map(|x| -> Result<Planned> {
                Ok(Planned {
                    at: x["at"].as_str().ok_or_else(|| anyhow!("session without a time"))?.parse()?,
                    minutes: x["minutes"].as_f64().unwrap_or(8.0),
                    day: x["day"].as_u64().unwrap_or(1) as u32,
                    state: SessionState::Pending,
                    note: None,
                    retry_at: None,
                    upkeep: true,
                })
            })
            .collect::<Result<_>>()?;
        if more.is_empty() {
            return Err(anyhow!("upkeep plan has no sessions"));
        }
        let excess = self.sessions.len().saturating_sub(KEPT_SESSIONS);
        self.sessions.drain(..excess);
        let (n, last) = (more.len(), more.iter().map(|s| s.at).max().unwrap_or_else(Utc::now));
        let begins = !self.sessions.iter().any(|s| s.upkeep);
        self.sessions.extend(more);
        let until = last.format("%-d %B");
        self.note("plan", &if begins {
            format!("The build is over. Upkeep begins: {n} short sessions until {until}, and more after that for as long as it is left on")
        } else {
            format!("Upkeep: {n} more short sessions until {until}")
        });
        Ok(n)
    }

    /// Pauses a warm-up whose last `FAILING` sessions all failed to run (missed ones aside), saying why.
    /// Returns whether it paused.
    pub fn pause_if_failing(&mut self) -> bool {
        let ended: Vec<&Planned> = self.sessions.iter().rev()
            .filter(|s| matches!(s.state, SessionState::Done | SessionState::Failed))
            .take(FAILING).collect();
        if self.state != State::Active || ended.len() < FAILING || ended.iter().any(|s| s.state != SessionState::Failed) {
            return false;
        }
        let why = ended[0].note.clone().unwrap_or_default();
        self.state = State::Paused;
        self.reason = Some(format!("The last {FAILING} sessions couldn't run ({why}). Fix that, then resume."));
        true
    }

    /// What the runner needs for session `i`.
    pub fn plan_for(&self, i: usize) -> Value {
        let s = &self.sessions[i];
        let mut revisit = self.visited.clone();
        revisit.shuffle(&mut rand::thread_rng());
        revisit.truncate(6);
        json!({
            "day": s.day,
            "minutes": s.minutes,
            "upkeep": s.upkeep,
            "timezone": self.timezone,
            "lang": self.lang,
            "country": self.country,
            "persona": self.persona,
            "expected_ip": self.ip,
            // With Gmail, any new network pauses it, whatever the setting.
            "follow_ip": self.follow_ip && !self.has_gmail(),
            "homes": self.homes,
            "revisit": revisit,
            // Sites the user wants visited (logged out), from day 3, once the profile has some history.
            "targets": if s.day >= 3 { self.targets.clone() } else { Vec::new() },
            // Signed in to by the person, so visited from the first day: a new account is used from its first day.
            "socials": self.socials.iter().filter(|s| *s != "gmail" || !self.gmail_held()).collect::<Vec<_>>(),
            "pack": self.pack,
            "pack_skip": self.pack_skip(),
        })
    }

    /// Stores a finished session's result, and adds it to the report.
    pub fn record(&mut self, i: usize, result: &Value, now: DateTime<Utc>) {
        // The IP it browsed from: a new one when the session carried on with it (`follow_ip`).
        if let Some(ip) = result["ip"].as_str() {
            self.ip = Some(ip.to_string());
        }
        for e in result["log"].as_array().into_iter().flatten() {
            self.log.push(e.clone());
        }
        let excess = self.log.len().saturating_sub(LOG_CAP);
        self.log.drain(..excess);
        for u in result["visited"].as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
            if !self.visited.iter().any(|x| x == u) {
                self.visited.push(u.to_string());
            }
        }
        let excess = self.visited.len().saturating_sub(VISITED_CAP);
        self.visited.drain(..excess);
        if let Some(homes) = result["homes"].as_array().filter(|h| !h.is_empty()) {
            self.homes = homes.clone();
        }
        if let Some(sites) = self.pack.as_ref().map(|p| p.sites()) {
            for f in result["pack_failed"].as_array().into_iter().flatten() {
                let Some(site) = f["site"].as_str().filter(|s| sites.iter().any(|x| x == s)) else { continue };
                let n = self.pack_failed.entry(site.to_string()).or_insert(0);
                *n += 1;
                if *n == PACK_FAILS {
                    let why = f["why"].as_str().unwrap_or("it didn't open");
                    self.note("pack_drop", &format!("Leaving out {site}: it failed {PACK_FAILS} times (last: {why})"));
                }
            }
        }
        let was = self.report.warmed();
        self.report.add(result, now);
        if !was && self.report.warmed() {
            let r = &self.report;
            let detail = format!("{} days of browsing over {} days, {} sites, {} visits back to sites it knows", r.days.len(), r.span_days() + 1, r.sites.len(), r.returns);
            self.note("warmed", &detail);
        }
        let pages = result["visited"].as_array().map(|v| v.len()).unwrap_or(0);
        self.sessions[i].state = SessionState::Done;
        self.sessions[i].note = Some(format!("{pages} page{}", if pages == 1 { "" } else { "s" }));
    }

    pub fn note(&mut self, kind: &str, detail: &str) {
        self.log.push(json!({ "t": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true), "kind": kind, "detail": detail }));
    }
}

// ----- storage -------------------------------------------------------------

pub fn get(conn: &Connection, profile_id: &str) -> Result<Option<Warmup>> {
    let raw: Option<String> = conn
        .query_row("SELECT data FROM warmups WHERE profile_id = ?1", [profile_id], |r| r.get(0))
        .optional()?;
    raw.map(|r| serde_json::from_str(&r).map_err(Into::into)).transpose()
}

pub fn list(conn: &Connection) -> Result<Vec<Warmup>> {
    let mut stmt = conn.prepare("SELECT data FROM warmups")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
}

pub fn save(conn: &Connection, w: &Warmup) -> Result<()> {
    conn.execute(
        "INSERT INTO warmups (profile_id, data) VALUES (?1, ?2)
         ON CONFLICT(profile_id) DO UPDATE SET data = excluded.data",
        [&w.profile_id, &serde_json::to_string(w)?],
    )?;
    Ok(())
}

pub fn delete(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute("DELETE FROM warmups WHERE profile_id = ?1", [profile_id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(times: &[&str]) -> Value {
        json!({
            "timezone": "Europe/Berlin", "locale": "de-DE", "lang": "de", "country": "DE", "ip": "1.2.3.4",
            "persona": {"wpm": 220},
            "sessions": times.iter().enumerate().map(|(i, t)| json!({"at": t, "minutes": 8.5, "day": i as u32 + 1})).collect::<Vec<_>>(),
        })
    }

    fn t(s: &str) -> DateTime<Utc> {
        s.parse().unwrap()
    }

    /// What a session reports: the day it browsed on, the sites it went to, and whether it could search.
    fn session(date: &str, sites: &[&str], searches: u32) -> Value {
        json!({
            "ip": "1.2.3.4", "log": [], "visited": sites.iter().map(|s| format!("https://{s}/a")).collect::<Vec<_>>(),
            "homes": [{"site": "zeit.de", "url": "https://www.zeit.de/"}],
            "stats": {"date": date, "pages": sites.len(), "sites": sites, "searches": searches, "search_refused": 0, "refused": 0, "challenges": 0,
                      "videos": 1, "cookies": ["google", "youtube"], "cookie_sites": 9},
        })
    }

    #[test]
    fn due_missed_and_done() {
        let mut w = Warmup::from_plan("p1", 3, false, vec![], &[], &plan(&["2026-11-27T08:00:00Z", "2026-11-27T12:00:00Z", "2026-11-28T09:00:00Z"])).unwrap();
        assert_eq!(w.due(t("2026-11-27T07:59:00Z")), None);
        assert_eq!(w.due(t("2026-11-27T08:01:00Z")), Some(0));
        w.record(0, &json!({"ip": "1.2.3.4", "log": [{"kind": "visit"}], "visited": ["https://a.example/x"]}), t("2026-11-27T08:10:00Z"));
        // Second session never ran; 4 hours later it is missed, not run at an odd hour.
        assert!(w.mark_missed(t("2026-11-27T16:30:00Z")));
        assert_eq!(w.sessions[1].state, SessionState::Missed);
        assert_eq!(w.due(t("2026-11-27T16:30:00Z")), None);
        assert!(!w.finish_if_complete());
        assert_eq!(w.due(t("2026-11-28T09:05:00Z")), Some(2));
        w.record(2, &json!({"log": [], "visited": []}), t("2026-11-28T09:15:00Z"));
        assert!(w.finish_if_complete());
        assert_eq!(w.state, State::Done);
        assert_eq!(w.visited, vec!["https://a.example/x"]);
        assert!(!w.report.warmed(), "two sessions on one site are not a history");
        assert!(w.reason.as_deref().unwrap().contains("isn't warmed yet"), "{:?}", w.reason);
        // Upkeep turned on afterwards carries on from here; turned off again, it is over.
        w.set_upkeep(true);
        assert!(w.state == State::Active && w.reason.is_none() && w.wants_upkeep());
        w.extend(&json!({"sessions": [{"at": "2026-11-30T09:00:00Z", "minutes": 6.0, "day": 4, "upkeep": true}]})).unwrap();
        w.set_upkeep(false);
        assert_eq!((w.state, w.sessions.len()), (State::Done, 3), "the upkeep session still planned is dropped");
    }

    #[test]
    fn a_new_exit_ip_is_taken_on_in_the_profiles_country_and_pauses_it_elsewhere() {
        let times = ["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z"];
        let mut w = Warmup::from_plan("p1", 2, false, vec![], &[], &plan(&times)).unwrap();
        assert_eq!((w.plan_for(0)["expected_ip"].as_str(), w.plan_for(0)["follow_ip"].as_bool()), (Some("1.2.3.4"), Some(true)));
        // A session that carried on with a rotated IP: the next one expects that one.
        w.record(0, &json!({"ip": "1.2.3.9", "log": [], "visited": []}), t("2026-11-27T08:10:00Z"));
        assert_eq!(w.plan_for(1)["expected_ip"], "1.2.3.9");
        // A session that couldn't look the IP up says nothing about it.
        w.record(0, &json!({"ip": null, "log": [], "visited": []}), t("2026-11-27T08:10:00Z"));
        assert_eq!(w.ip.as_deref(), Some("1.2.3.9"));

        // Another country: paused, and Resume doesn't take that IP on.
        w.pause_for_ip(1, &json!({"aborted": "ip_changed", "ip": "8.8.8.8", "country": "US", "log": [{"kind": "ip"}]}));
        assert_eq!((w.state, w.sessions[1].state, w.new_ip.as_deref()), (State::Paused, SessionState::Pending, None));
        let why = w.reason.clone().unwrap();
        assert!(why.contains("8.8.8.8 (US)") && why.contains("proxy in DE"), "{why}");
        assert_eq!(w.log.last().unwrap()["kind"], "ip");
        w.resume(t("2026-11-28T08:01:00Z"));
        assert_eq!((w.state, w.ip.as_deref(), w.reason.as_deref()), (State::Active, Some("1.2.3.9"), None));

        // The same country with Keep going off, or a country that can't be told: Resume takes the new IP on.
        for (country, says) in [(json!("de"), "Keep going on a new IP is off"), (Value::Null, "Couldn't tell which country")] {
            w.follow_ip = country.is_null();
            w.pause_for_ip(1, &json!({"aborted": "ip_changed", "ip": "5.6.7.8", "country": country, "log": []}));
            assert!(w.reason.as_deref().unwrap().contains(says), "{:?}", w.reason);
            assert_eq!(w.new_ip.as_deref(), Some("5.6.7.8"));
            w.resume(t("2026-11-28T08:02:00Z"));
            assert_eq!((w.state, w.ip.as_deref(), w.new_ip.as_deref()), (State::Active, Some("5.6.7.8"), None));
            assert!(w.log.last().unwrap()["detail"].as_str().unwrap().contains("5.6.7.8"));
            w.ip = Some("1.2.3.9".into());
        }

        // Stopped by the person while the session was ending: it stays stopped.
        let mut ended = w.clone();
        ended.state = State::Stopped;
        ended.pause_for_ip(1, &json!({"aborted": "ip_changed", "ip": "8.8.8.8", "country": "US", "log": []}));
        assert_eq!((ended.state, ended.sessions[1].state), (State::Stopped, SessionState::Pending));

        // A warm-up saved before this setting keeps going on a new IP too.
        let mut old = serde_json::to_value(&w).unwrap();
        old.as_object_mut().unwrap().remove("follow_ip");
        old.as_object_mut().unwrap().remove("new_ip");
        let old: Warmup = serde_json::from_value(old).unwrap();
        assert!(old.follow_ip && old.new_ip.is_none());
    }

    #[test]
    fn a_warm_up_where_no_session_ran_ends_stopped_not_done() {
        for upkeep in [false, true] {
            let mut w = Warmup::from_plan("p1", 2, upkeep, vec![], &[], &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z"])).unwrap();
            assert!(w.mark_missed(t("2026-12-05T08:00:00Z")), "Masq was closed all week");
            assert!(!w.wants_upkeep(), "nothing was built, so there is nothing to keep up");
            assert!(w.finish_if_complete());
            assert_eq!(w.state, State::Stopped, "nothing was browsed, so it isn't warmed");
            assert!(w.reason.is_some());
            assert!(!w.finish_if_complete(), "it ends once");
        }
    }

    #[test]
    fn a_postponed_session_is_still_missed_counting_from_its_planned_time() {
        // The person's own sites, as people write them: one without https:// gets it, what isn't a site is left out.
        let own = ["https://shop.example/a", " news.example ", "httpbin.example", "", "not a site", "ftp://files.example"].map(String::from).to_vec();
        let w = Warmup::from_plan("p1", 1, false, own, &[], &plan(&["2026-11-27T10:00:00Z"])).unwrap();
        assert_eq!(w.targets, ["https://shop.example/a", "https://news.example", "https://httpbin.example"]);
        let mut w = Warmup::from_plan("p1", 1, false, vec![], &[], &plan(&["2026-11-27T10:00:00Z"])).unwrap();
        assert_eq!(w.due(t("2026-11-27T10:01:00Z")), Some(0));
        w.sessions[0].retry_at = Some(t("2026-11-27T10:21:00Z")); // the profile was open
        assert_eq!(w.due(t("2026-11-27T10:10:00Z")), None, "not before the retry");
        assert_eq!(w.due(t("2026-11-27T10:22:00Z")), Some(0));
        assert!(!w.mark_missed(t("2026-11-27T12:59:00Z")));
        w.sessions[0].retry_at = Some(t("2026-11-27T13:20:00Z"));
        assert!(w.mark_missed(t("2026-11-27T13:01:00Z")), "three hours after 10:00 it is skipped, however often it was put off");
    }

    #[test]
    fn social_accounts_are_visited_from_day_one_and_reported_one_by_one() {
        assert!(socials_of(&["myspace".into()]).unwrap_err().to_string().contains("myspace"));
        assert_eq!(socials_of(&[" Instagram".into(), "x".into(), "instagram".into(), "".into()]).unwrap(), vec!["instagram", "x"]);
        let mut w = Warmup::from_plan("p1", 2, false, vec![], &["instagram".into(), "reddit".into()], &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z"])).unwrap();
        assert_eq!(w.plan_for(0)["socials"], json!(["instagram", "reddit"]), "unlike targets, from the first day");
        let now = Utc::now();
        let session = |social: Value| json!({ "visited": ["https://news.example/a"], "stats": { "pages": 1, "sites": ["news.example"] }, "social": social });
        w.record(0, &session(json!([{ "site": "instagram", "state": "ok", "seconds": 240 }, { "site": "reddit", "state": "signed_out", "seconds": 4 }])), now);
        w.record(1, &session(json!([{ "site": "instagram", "state": "ok", "seconds": 120 }, { "site": "reddit", "state": "skipped", "seconds": 0 },
                                     { "site": "tiktok", "state": "challenge", "seconds": 0 }])), now);
        let ig = &w.report.socials["instagram"];
        assert_eq!((ig.visits, ig.minutes, ig.state.as_str()), (2, 6.0, "ok"));
        assert_eq!(w.report.socials["reddit"].state, "signed_out", "a skipped visit doesn't hide that it was signed out");
        assert_eq!(w.report.socials["reddit"].visits, 0);
        assert!(!w.report.socials.contains_key("tiktok"), "a bot check says nothing about the account");
    }

    #[test]
    fn gmail_pauses_on_any_new_network_and_is_held_after_a_check_until_asked_again() {
        let times = ["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z", "2026-11-29T08:00:00Z", "2026-11-30T08:00:00Z"];
        let mut w = Warmup::from_plan("p1", 4, false, vec![], &["gmail".into(), "youtube".into()], &plan(&times)).unwrap();
        assert!(w.follow_ip && w.uses_gmail());
        assert_eq!(w.plan_for(0)["follow_ip"], false, "with Gmail, a new IP in the same country pauses it too");
        assert_eq!(w.plan_for(0)["socials"], json!(["gmail", "youtube"]));

        w.pause_for_ip(0, &json!({"aborted": "ip_changed", "ip": "5.6.7.8", "country": "DE", "log": []}));
        assert!(w.reason.as_deref().unwrap().contains("Gmail"), "{:?}", w.reason);
        assert_eq!(w.new_ip.as_deref(), Some("5.6.7.8"), "Resume takes the new network on");
        w.resume(t("2026-11-27T08:01:00Z"));
        w.pause_for_ip(0, &json!({"aborted": "ip_changed", "ip": "9.9.9.9", "country": "", "log": []}));
        let reason = w.reason.clone().unwrap();
        assert!(reason.contains("so it's paused. If this is now the profile's usual network, resume"), "{reason}");
        w.resume(t("2026-11-27T08:01:00Z"));

        let session = |state: &str| json!({ "visited": ["https://news.example/a"], "stats": { "pages": 1, "sites": ["news.example"] },
                                            "social": [{ "site": "gmail", "state": state, "seconds": 150 }] });
        w.record(0, &session("ok"), Utc::now());
        assert_eq!(w.report.socials["gmail"].visits, 1);
        for held in ["check", "disabled"] {
            w.record(1, &session(held), Utc::now());
            assert!(w.gmail_held() && !w.uses_gmail(), "{held}");
            assert_eq!(w.plan_for(2)["socials"], json!(["youtube"]), "a held Gmail isn't opened again: {held}");
            w.retry_held();
            assert_eq!(w.report.socials["gmail"].state, "retry");
            assert_eq!(w.plan_for(2)["socials"], json!(["gmail", "youtube"]));
        }
    }

    #[test]
    fn paused_runs_nothing_and_targets_wait_for_day_three() {
        let mut w = Warmup::from_plan("p1", 3, false, vec!["https://target.example".into(), "not a url".into()], &[],
            &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z", "2026-11-29T08:00:00Z"])).unwrap();
        assert_eq!(w.targets, vec!["https://target.example"]);
        assert!(w.plan_for(0)["targets"].as_array().unwrap().is_empty());
        assert_eq!(w.plan_for(2)["targets"][0], "https://target.example");
        assert_eq!(w.plan_for(1)["expected_ip"], "1.2.3.4");
        assert_eq!(w.plan_for(1)["timezone"], "Europe/Berlin", "a session browses by the profile's own clock");
        w.state = State::Paused;
        assert_eq!(w.due(t("2026-11-29T09:00:00Z")), None);
    }

    #[test]
    fn a_persona_goes_to_each_session_and_a_site_that_keeps_failing_is_left_out() {
        use crate::personas::Interest;
        let times = ["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z", "2026-11-29T08:00:00Z"];
        let mut w = Warmup::from_plan("p1", 3, false, vec![], &[], &plan(&times)).unwrap();
        assert!(w.plan_for(0)["pack"].is_null() && w.plan_for(0)["pack_skip"] == json!([]));
        let pack = Persona { name: "Angler".into(), focus: 0.6, interests: vec![Interest { name: "Fishing".into(), weight: 2,
            searches: vec!["bass lures".into()], videos: vec![], sites: vec!["bassmaster.com".into(), "wired2fish.com".into()] }], ..Default::default() };
        w.set_pack(Some(pack));
        assert_eq!(w.plan_for(0)["pack"]["interests"][0]["sites"][1], "wired2fish.com");
        assert!(w.log.last().unwrap()["detail"].as_str().unwrap().contains("Angler"));
        let failed = |site: &str| json!({ "visited": [], "stats": { "pages": 0, "sites": [] },
            "pack_failed": [{ "site": site, "why": "the site refused this proxy IP (HTTP 403)" }, { "site": "elsewhere.com", "why": "x" }] });
        w.record(0, &failed("bassmaster.com"), Utc::now());
        assert_eq!(w.plan_for(1)["pack_skip"], json!([]), "once is bad luck");
        w.record(1, &failed("bassmaster.com"), Utc::now());
        assert_eq!(w.plan_for(2)["pack_skip"], json!(["bassmaster.com"]));
        assert!(!w.pack_failed.contains_key("elsewhere.com"), "only the pack's own sites are counted");
        assert!(w.log.iter().any(|e| e["kind"] == "pack_drop" && e["detail"].as_str().unwrap().contains("HTTP 403")));
        // A warm-up saved before personas loads without one; taking the persona away clears what it learnt.
        let mut old = serde_json::to_value(&w).unwrap();
        old.as_object_mut().unwrap().remove("pack");
        old.as_object_mut().unwrap().remove("pack_failed");
        let old: Warmup = serde_json::from_value(old).unwrap();
        assert!(old.pack.is_none() && old.pack_failed.is_empty());
        w.set_pack(None);
        assert!(w.pack.is_none() && w.pack_failed.is_empty() && w.plan_for(2)["pack"].is_null());
    }

    #[test]
    fn storage_roundtrip() {
        let conn = crate::db::memory();
        let mut w = Warmup::from_plan("p1", 1, true, vec![], &[], &plan(&["2026-11-27T08:00:00Z"])).unwrap();
        w.record(0, &session("2026-11-27", &["zeit.de", "spiegel.de"], 1), t("2026-11-27T08:20:00Z"));
        save(&conn, &w).unwrap();
        let back = get(&conn, "p1").unwrap().unwrap();
        assert_eq!(back.country, "DE");
        assert!(back.upkeep);
        assert_eq!(back.report.sites.len(), 2);
        assert_eq!(back.homes[0]["site"], "zeit.de");
        assert_eq!(list(&conn).unwrap().len(), 1);
        delete(&conn, "p1").unwrap();
        assert!(get(&conn, "p1").unwrap().is_none());
    }

    #[test]
    fn a_warm_up_stored_before_reports_existed_still_loads() {
        let mut old = serde_json::to_value(Warmup::from_plan("p1", 1, false, vec![], &[], &plan(&["2026-11-27T08:00:00Z"])).unwrap()).unwrap();
        for k in ["upkeep", "homes", "report"] {
            old.as_object_mut().unwrap().remove(k);
        }
        old["sessions"][0].as_object_mut().unwrap().remove("upkeep");
        let w: Warmup = serde_json::from_value(old).unwrap();
        assert!(!w.upkeep && w.homes.is_empty() && w.report.sessions == 0 && !w.sessions[0].upkeep);
    }

    #[test]
    fn warmed_is_earned_by_what_was_built_not_by_the_days_running_out() {
        let days = ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"];
        let times: Vec<String> = days.iter().map(|d| format!("{d}T08:00:00Z")).collect();
        let mut w = Warmup::from_plan("p1", 6, false, vec![], &[], &plan(&times.iter().map(String::as_str).collect::<Vec<_>>())).unwrap();
        let sites = [
            vec!["zeit.de", "spiegel.de", "google.com", "youtube.com"],
            vec!["zeit.de", "kicker.de", "wikipedia.org", "chefkoch.de"],
            vec!["spiegel.de", "otto.de", "heise.de"],
            vec!["zeit.de", "faz.net", "tagesschau.de"],
            vec!["kicker.de", "welt.de", "google.com"],
            vec!["zeit.de", "sueddeutsche.de"],
        ];
        for (i, (day, sites)) in days.iter().zip(&sites).enumerate() {
            assert!(!w.report.warmed(), "not warmed after {i} days: {:?}", w.report.goals);
            w.record(i, &session(day, sites, 1), t(&format!("{day}T08:20:00Z")));
        }
        let r = &w.report;
        assert_eq!((r.days.len(), r.span_days(), r.sites.len(), r.sessions, r.videos), (6, 5, 13, 6, 6));
        assert_eq!(r.returns, 6, "zeit.de three times; spiegel.de, kicker.de and google.com once each: {:?}", r.sites);
        assert_eq!(r.sites["zeit.de"], 4);
        assert!(r.warmed() && r.goals.iter().all(|g| g.has >= g.needs) && r.warning.is_none());
        assert_eq!(r.cookies, vec!["google", "youtube"]);
        assert!(w.log.iter().any(|e| e["kind"] == "warmed"));
        assert!(w.finish_if_complete());
        assert_eq!((w.state, w.reason.clone()), (State::Done, None));
    }

    #[test]
    fn each_goal_says_how_far_it_has_got() {
        let mut w = Warmup::from_plan("p1", 2, false, vec![], &[], &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z"])).unwrap();
        let goals = |w: &Warmup| w.report.goals.iter().map(|g| (g.key.clone(), g.has, g.needs)).collect::<Vec<_>>();
        let g = |k: &str, has: u32, needs: u32| (k.to_string(), has, needs);
        assert_eq!(goals(&w), vec![g("days", 0, 4), g("span", 0, 5), g("sites", 0, 12), g("returns", 0, 4), g("searches", 0, 1)], "set out before anything ran");
        w.record(0, &session("2026-11-27", &["zeit.de"], 0), t("2026-11-27T08:20:00Z"));
        assert_eq!(goals(&w), vec![g("days", 1, 4), g("span", 0, 5), g("sites", 1, 12), g("returns", 0, 4), g("searches", 0, 1)]);
        // A session that read nothing adds no day and no site.
        w.record(1, &json!({"log": [], "visited": [], "stats": {"date": "2026-11-28", "pages": 0, "sites": [], "searches": 0}}), t("2026-11-28T08:20:00Z"));
        assert_eq!((w.report.days.len(), w.report.sessions), (1, 2));
    }

    #[test]
    fn a_failing_ip_is_named_as_the_problem() {
        let times = ["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z", "2026-11-29T08:00:00Z"];
        let refused = |date: &str, pages: u32, refused: u32, challenges: u32, searches: u32, search_refused: u32| {
            json!({"log": [], "visited": [], "stats": {"date": date, "pages": pages, "sites": [], "searches": searches, "search_refused": search_refused,
                   "refused": refused, "challenges": challenges}})
        };
        let mut w = Warmup::from_plan("p1", 3, false, vec![], &[], &plan(&times)).unwrap();
        w.record(0, &refused("2026-11-27", 1, 2, 1, 0, 0), t(times[0]));
        assert!(w.report.warning.is_none(), "one session is not a pattern");
        w.record(1, &refused("2026-11-28", 1, 1, 2, 0, 0), t(times[1]));
        assert!(w.report.warning.as_deref().unwrap().contains("another proxy"), "{:?}", w.report.warning);

        let mut w = Warmup::from_plan("p1", 3, false, vec![], &[], &plan(&times)).unwrap();
        w.record(0, &refused("2026-11-27", 6, 0, 0, 0, 1), t(times[0]));
        w.record(1, &refused("2026-11-28", 5, 0, 0, 0, 2), t(times[1]));
        assert!(w.report.warning.as_deref().unwrap().contains("No search engine"), "{:?}", w.report.warning);
        w.record(2, &refused("2026-11-29", 5, 0, 1, 2, 0), t(times[2]));
        assert!(w.report.warning.is_none(), "it searched again, and one bot check is ordinary");
    }

    #[test]
    fn upkeep_carries_on_after_the_build_and_the_schedule_does_not_grow_for_ever() {
        let mut w = Warmup::from_plan("p1", 2, true, vec![], &[], &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z"])).unwrap();
        assert!(!w.wants_upkeep());
        w.record(0, &session("2026-11-27", &["zeit.de"], 1), t("2026-11-27T08:20:00Z"));
        w.record(1, &session("2026-11-28", &["zeit.de"], 1), t("2026-11-28T08:20:00Z"));
        assert!(!w.finish_if_complete(), "with upkeep on, the end of the build is not the end");
        assert_eq!(w.state, State::Active);
        assert!(w.wants_upkeep());

        let more = |from: u32, n: u32| json!({"sessions": (0..n).map(|i| json!({
            "at": (t("2026-11-30T09:00:00Z") + Duration::days((from + i) as i64)).to_rfc3339(), "minutes": 6.0, "day": from + i + 3, "upkeep": true})).collect::<Vec<_>>()});
        assert_eq!(w.extend(&more(1, 10)).unwrap(), 10);
        assert!(!w.wants_upkeep());
        assert!(w.sessions[2].upkeep && w.plan_for(2)["upkeep"] == true);
        assert!(w.log.last().unwrap()["detail"].as_str().unwrap().starts_with("The build is over"));
        assert!(w.extend(&json!({"sessions": []})).is_err());

        // Paused or stopped, it asks for nothing.
        for s in &mut w.sessions[2..12] {
            s.state = SessionState::Missed;
        }
        assert!(w.wants_upkeep(), "a month with Masq closed: it picks up again, since the build did run");
        w.state = State::Paused;
        assert!(!w.wants_upkeep());
        w.state = State::Active;
        for from in [11, 21, 31, 41] {
            for s in &mut w.sessions {
                s.state = SessionState::Done;
            }
            w.extend(&more(from, 10)).unwrap();
        }
        assert_eq!(w.sessions.len(), KEPT_SESSIONS + 10, "the oldest finished sessions drop off");
        assert_eq!(w.sessions.iter().filter(|s| s.state == SessionState::Pending).count(), 10);
        assert_eq!(w.report.sessions, 2, "and the report still counts what ran");
    }

    #[test]
    fn three_sessions_running_that_could_not_run_pause_it() {
        let times = ["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z", "2026-11-29T08:00:00Z", "2026-11-30T08:00:00Z", "2026-12-01T08:00:00Z"];
        let mut w = Warmup::from_plan("p1", 5, true, vec![], &[], &plan(&times)).unwrap();
        w.record(0, &session("2026-11-27", &["zeit.de"], 1), t(times[0]));
        let fail = |w: &mut Warmup, i: usize| {
            w.sessions[i].state = SessionState::Failed;
            w.sessions[i].note = Some("couldn't open the browser: proxy refused".into());
        };
        fail(&mut w, 1);
        w.sessions[2].state = SessionState::Missed;
        fail(&mut w, 3);
        assert!(!w.pause_if_failing(), "two so far; the missed one says nothing either way");
        fail(&mut w, 4);
        assert!(w.pause_if_failing());
        assert_eq!(w.state, State::Paused);
        assert!(w.reason.as_deref().unwrap().contains("proxy refused"));
        assert!(!w.pause_if_failing(), "it pauses once");
    }
}
