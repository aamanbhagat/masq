//! Warm-up plans: a multi-day schedule of automated, human-paced browsing sessions per profile.
//!
//! The runner works out the region and schedule (`warmup_plan`) and runs each session
//! (`warmup_session`); this module stores the plan and decides what is due. `Core` drives it.
use anyhow::{anyhow, Result};
use chrono::{DateTime, Duration, Utc};
use rand::seq::SliceRandom;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// A session more than this late (app closed, no free key for hours) is skipped, not run at an odd hour.
pub const MISSED_AFTER: Duration = Duration::hours(3);
const LOG_CAP: usize = 400;
const VISITED_CAP: usize = 60;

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
    /// Exit IP seen when the warm-up began; a different one pauses it.
    pub ip: Option<String>,
    pub persona: Value,
    pub sessions: Vec<Planned>,
    #[serde(default)]
    pub targets: Vec<String>,
    #[serde(default)]
    pub visited: Vec<String>,
    #[serde(default)]
    pub log: Vec<Value>,
    /// Why it is paused or stopped, shown to the user.
    #[serde(default)]
    pub reason: Option<String>,
}

impl Warmup {
    /// Builds a warm-up from the runner's `warmup_plan` result.
    pub fn from_plan(profile_id: &str, days: u32, targets: Vec<String>, plan: &Value) -> Result<Self> {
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
            persona: plan["persona"].clone(),
            sessions,
            targets: targets.into_iter().map(|t| t.trim().to_string()).filter(|t| t.starts_with("http")).collect(),
            visited: Vec::new(),
            log: Vec::new(),
            reason: None,
        })
    }

    pub fn is_open(&self) -> bool {
        matches!(self.state, State::Active | State::Paused)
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

    /// Ends the warm-up once no session is left to run: done when at least one ran, stopped (and saying why)
    /// when none did, so a week with Masq closed or a dead proxy doesn't leave a profile called warmed.
    /// Returns true when it just ended.
    pub fn finish_if_complete(&mut self) -> bool {
        if self.state != State::Active || self.next().is_some() {
            return false;
        }
        if self.sessions.iter().any(|s| s.state == SessionState::Done) {
            self.state = State::Done;
        } else {
            self.state = State::Stopped;
            self.reason = Some("None of the sessions could run, so the profile isn't warmed up. Start a new warm-up to try again.".into());
        }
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
            "lang": self.lang,
            "country": self.country,
            "persona": self.persona,
            "expected_ip": self.ip,
            "revisit": revisit,
            // Sites the user wants visited (logged out), from day 3, once the profile has some history.
            "targets": if s.day >= 3 { self.targets.clone() } else { Vec::new() },
        })
    }

    /// Stores a finished session's result.
    pub fn record(&mut self, i: usize, result: &Value) {
        if self.ip.is_none() {
            self.ip = result["ip"].as_str().map(String::from);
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

    #[test]
    fn due_missed_and_done() {
        let mut w = Warmup::from_plan("p1", 3, vec![], &plan(&["2026-11-27T08:00:00Z", "2026-11-27T12:00:00Z", "2026-11-28T09:00:00Z"])).unwrap();
        let t = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
        assert_eq!(w.due(t("2026-11-27T07:59:00Z")), None);
        assert_eq!(w.due(t("2026-11-27T08:01:00Z")), Some(0));
        w.record(0, &json!({"ip": "1.2.3.4", "log": [{"kind": "visit"}], "visited": ["https://a.example/x"]}));
        // Second session never ran; 4 hours later it is missed, not run at an odd hour.
        assert!(w.mark_missed(t("2026-11-27T16:30:00Z")));
        assert_eq!(w.sessions[1].state, SessionState::Missed);
        assert_eq!(w.due(t("2026-11-27T16:30:00Z")), None);
        assert!(!w.finish_if_complete());
        assert_eq!(w.due(t("2026-11-28T09:05:00Z")), Some(2));
        w.record(2, &json!({"log": [], "visited": []}));
        assert!(w.finish_if_complete());
        assert_eq!(w.state, State::Done);
        assert_eq!(w.visited, vec!["https://a.example/x"]);
    }

    #[test]
    fn a_warm_up_where_no_session_ran_ends_stopped_not_done() {
        let mut w = Warmup::from_plan("p1", 2, vec![], &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z"])).unwrap();
        assert!(w.mark_missed("2026-12-05T08:00:00Z".parse().unwrap()), "Masq was closed all week");
        assert!(w.finish_if_complete());
        assert_eq!(w.state, State::Stopped, "nothing was browsed, so it isn't warmed");
        assert!(w.reason.is_some());
        assert!(!w.finish_if_complete(), "it ends once");
    }

    #[test]
    fn a_postponed_session_is_still_missed_counting_from_its_planned_time() {
        let mut w = Warmup::from_plan("p1", 1, vec![], &plan(&["2026-11-27T10:00:00Z"])).unwrap();
        let t = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
        assert_eq!(w.due(t("2026-11-27T10:01:00Z")), Some(0));
        w.sessions[0].retry_at = Some(t("2026-11-27T10:21:00Z")); // the profile was open
        assert_eq!(w.due(t("2026-11-27T10:10:00Z")), None, "not before the retry");
        assert_eq!(w.due(t("2026-11-27T10:22:00Z")), Some(0));
        assert!(!w.mark_missed(t("2026-11-27T12:59:00Z")));
        w.sessions[0].retry_at = Some(t("2026-11-27T13:20:00Z"));
        assert!(w.mark_missed(t("2026-11-27T13:01:00Z")), "three hours after 10:00 it is skipped, however often it was put off");
    }

    #[test]
    fn paused_runs_nothing_and_targets_wait_for_day_three() {
        let mut w = Warmup::from_plan("p1", 3, vec!["https://target.example".into(), "not a url".into()],
            &plan(&["2026-11-27T08:00:00Z", "2026-11-28T08:00:00Z", "2026-11-29T08:00:00Z"])).unwrap();
        assert_eq!(w.targets, vec!["https://target.example"]);
        assert!(w.plan_for(0)["targets"].as_array().unwrap().is_empty());
        assert_eq!(w.plan_for(2)["targets"][0], "https://target.example");
        assert_eq!(w.plan_for(1)["expected_ip"], "1.2.3.4");
        w.state = State::Paused;
        assert_eq!(w.due("2026-11-29T09:00:00Z".parse().unwrap()), None);
    }

    #[test]
    fn storage_roundtrip() {
        let conn = crate::db::memory();
        let w = Warmup::from_plan("p1", 1, vec![], &plan(&["2026-11-27T08:00:00Z"])).unwrap();
        save(&conn, &w).unwrap();
        assert_eq!(get(&conn, "p1").unwrap().unwrap().country, "DE");
        assert_eq!(list(&conn).unwrap().len(), 1);
        delete(&conn, "p1").unwrap();
        assert!(get(&conn, "p1").unwrap().is_none());
    }
}
