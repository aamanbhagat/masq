//! Google sign-in, per profile. Two answers:
//! - at once, for every profile: whether its cookie file holds a Google sign-in. Only cookie names and dates are read
//!   (they aren't encrypted; the values are), from a copy of the file, so an open browser isn't disturbed (where it
//!   holds the file shut, as Chromium does on Windows, the last answer read stands);
//! - on asking (`google_check`): a hidden browser opens the profile, on its own proxy, and goes to Gmail
//!   (runner/googlecheck.py). Whether the account works, wants verification or is disabled is only known that way.
//!   The last answer is kept in the profile's state folder and shown with its time.
use crate::core::Core;
use crate::profiles;
use crate::runner;
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// The last live check, in the profile's state folder.
pub const LIVE_FILE: &str = "google.json";
/// The cookies Google's sign-in leaves on .google.com (as runner/googlecheck.py SIGNIN).
const SIGNIN: [&str; 3] = ["SID", "__Secure-1PSID", "__Secure-3PSID"];
/// Seconds from 1601-01-01 (Chromium's clock) to 1970-01-01.
const WINDOWS_EPOCH: i64 = 11_644_473_600;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Live {
    /// working | verify | disabled | signed_out | none
    pub state: String,
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub email: String,
    pub checked_at: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct GoogleInfo {
    pub id: String,
    /// The cookie file holds a Google sign-in that hasn't run out.
    pub signed_in: bool,
    /// When that sign-in was made (RFC 3339), if known.
    pub since: Option<String>,
    pub live: Option<Live>,
}

/// The profile's cookie file, whichever engine made it: Chromium's (newer builds keep it under Network/) or Firefox's.
fn cookie_file(udd: &Path) -> Option<(PathBuf, bool)> {
    [(udd.join("Default").join("Network").join("Cookies"), false), (udd.join("Default").join("Cookies"), false), (udd.join("cookies.sqlite"), true)]
        .into_iter()
        .find(|(p, _)| p.is_file())
}

/// When the newest Google sign-in in the profile's cookie file was made (Unix seconds), if it holds one that hasn't
/// run out at `now`. The file is copied first, with its journal: a running browser holds it locked, and Firefox keeps
/// its newest cookies in the journal until it closes.
pub fn signin_since(udd: &Path, now: i64) -> Result<Option<i64>> {
    let Some((file, firefox)) = cookie_file(udd) else { return Ok(None) };
    let tmp = std::env::temp_dir().join(format!("masq-google-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp)?;
    let got = (|| -> Result<Option<i64>> {
        let copy = tmp.join("cookies.db");
        std::fs::copy(&file, &copy)?;
        for side in ["-wal", "-journal"] {
            let mut from = file.clone().into_os_string();
            from.push(side);
            let from = PathBuf::from(from);
            if from.is_file() {
                std::fs::copy(&from, tmp.join(format!("cookies.db{side}")))?;
            }
        }
        let conn = rusqlite::Connection::open(&copy)?;
        let names = SIGNIN.iter().map(|n| format!("'{n}'")).collect::<Vec<_>>().join(",");
        let sql = if firefox {
            format!("SELECT creationTime, expiry FROM moz_cookies WHERE name IN ({names}) AND (host = '.google.com' OR host = 'google.com' OR host LIKE '%.google.com')")
        } else {
            format!("SELECT creation_utc, CASE WHEN has_expires = 0 THEN 0 ELSE expires_utc END FROM cookies WHERE name IN ({names}) AND (host_key = '.google.com' OR host_key = 'google.com' OR host_key LIKE '%.google.com')")
        };
        let rows = conn.prepare(&sql)?.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut best: Option<i64> = None;
        for (made, expires) in rows {
            // Chromium: microseconds since 1601. Firefox: made in microseconds since 1970; runs out in seconds, or in
            // milliseconds in newer builds. 0 = a session cookie, good while the browser is open.
            let (made, expires) = if firefox {
                (made / 1_000_000, if expires > 100_000_000_000 { expires / 1000 } else { expires })
            } else {
                (made / 1_000_000 - WINDOWS_EPOCH, if expires == 0 { 0 } else { expires / 1_000_000 - WINDOWS_EPOCH })
            };
            if expires == 0 || expires > now {
                best = Some(best.map_or(made, |b| b.max(made)));
            }
        }
        Ok(best)
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    got
}

/// `signin_since`, or, when the cookie file can't be read now, what it said the last time it could. On Windows a
/// running Chromium holds its cookie file shut to every other program, so an open profile would otherwise show as
/// signed out for as long as it is open.
fn signin_or_last(udd: &Path, now: i64) -> Option<i64> {
    static LAST: std::sync::Mutex<Option<std::collections::HashMap<PathBuf, Option<i64>>>> = std::sync::Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let last = last.get_or_insert_with(Default::default);
    match signin_since(udd, now) {
        Ok(since) => {
            last.insert(udd.to_path_buf(), since);
            since
        }
        Err(_) => last.get(udd).copied().flatten(),
    }
}

/// What a live check found, timed so that it wins over every sign-in cookie in the profile when it ended (`since`,
/// read right after it): the app shows the cookies' "Signed in" instead only for a sign-in made after the check
/// (since > checked_at). The check's end is its time, and never earlier than those cookies, should the clock have
/// been set back meanwhile.
fn live_of(got: &Value, since: Option<i64>, now: chrono::DateTime<chrono::Utc>) -> Live {
    let at = since.and_then(|s| chrono::DateTime::from_timestamp(s, 0)).map_or(now, |s| s.max(now));
    Live {
        state: got["state"].as_str().unwrap_or("none").to_string(),
        title: got["title"].as_str().unwrap_or_default().to_string(),
        detail: got["detail"].as_str().unwrap_or_default().to_string(),
        email: got["email"].as_str().unwrap_or_default().to_string(),
        checked_at: at.to_rfc3339(),
    }
}

fn rfc3339(secs: i64) -> Option<String> {
    chrono::DateTime::from_timestamp(secs, 0).map(|t| t.to_rfc3339())
}

pub fn read_live(state_dir: &Path) -> Option<Live> {
    serde_json::from_str(&std::fs::read_to_string(state_dir.join(LIVE_FILE)).ok()?).ok()
}

impl Core {
    /// The quick answer for each profile asked for (all of them when `ids` is None). A cookie file that can't be read
    /// counts as no sign-in.
    pub fn google_status(&self, ids: Option<Vec<String>>) -> Result<Vec<GoogleInfo>> {
        let all = self.list()?;
        let now = chrono::Utc::now().timestamp();
        Ok(all
            .into_iter()
            .filter(|p| ids.as_ref().is_none_or(|ids| ids.contains(&p.id)))
            .map(|p| {
                let since = self.dirs(&p).ok().and_then(|(udd, _, _)| signin_or_last(&udd, now));
                GoogleInfo {
                    signed_in: since.is_some(),
                    since: since.and_then(rfc3339),
                    live: read_live(&self.paths.state_dir(&p.id)),
                    id: p.id,
                }
            })
            .collect())
    }

    /// The live answer: a hidden browser on the profile's own folder and proxy goes to Gmail and says what it found.
    /// The profile must be closed (its own browser holds the folder).
    pub async fn google_check(&self, id: &str) -> Result<GoogleInfo> {
        if self.quitting() {
            bail!("Masq is closing."); // a hidden browser started now would be left running when the core ends
        }
        let p = self.get(id)?;
        self.dirs(&p)?;
        let s = self.settings()?;
        // The hidden browser opens the profile's own folder: nothing else may start on it meanwhile. Held before it
        // is asked whether the profile is open: a launch holds the same place until its browser is up.
        let _done = self.hold_for_launch(id, "This profile is starting. Try again once it is closed.").await?;
        if self.sup.is_active(id) {
            bail!("This profile is open. Close it to check its Google sign-in, or look at Gmail in its window.");
        }
        let clearcote = p.fields.engine == profiles::ENGINE_CLEARCOTE;
        if clearcote && s.clearcote_keys.is_empty() {
            bail!("Add a Clearcote license key in Settings to check this profile.");
        }
        let lease = if clearcote {
            self.cc_keys.lease(&s.clearcote_keys, id)?
        } else if p.fields.needs_license() {
            self.keys.lease(&s.license_keys, id)?
        } else {
            None
        };
        let msg = json!({
            "profile": p,
            "state_dir": self.paths.state_dir(id),
            "engines_dir": self.paths.engines(),
            "settings": runner::settings_payload(&s, lease.as_ref().map(|l| l.key()), clearcote),
        });
        let got: Value = runner::oneshot(&s, &self.paths.engines(), "google_check", msg, &self.paths.state_dir(id)).await?;
        // The cookies as the check left them (its browser has closed): Google may have set its sign-in cookies again
        // while it looked, and those are no sign-in made after the check.
        let now = chrono::Utc::now();
        let since = signin_or_last(&PathBuf::from(&p.user_data_dir), now.timestamp());
        let live = live_of(&got, since, now);
        let dir = self.paths.state_dir(id);
        std::fs::create_dir_all(&dir)?;
        std::fs::write(dir.join(LIVE_FILE), serde_json::to_vec_pretty(&live)?)?;
        let info = GoogleInfo { id: id.to_string(), signed_in: since.is_some(), since: since.and_then(rfc3339), live: Some(live) };
        (self.notify)("google-changed", serde_json::to_value(&info)?);
        Ok(info)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chromium(dir: &Path, rows: &[(&str, &str, i64, i64, i64)]) {
        let db = dir.join("Default").join("Cookies");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch("CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, expires_utc INTEGER, has_expires INTEGER)").unwrap();
        for (host, name, made, expires, has) in rows {
            let to = |s: i64| (s + WINDOWS_EPOCH) * 1_000_000;
            c.execute("INSERT INTO cookies VALUES (?1, ?2, ?3, '', x'00', ?4, ?5)", rusqlite::params![to(*made), host, name, if *has == 0 { 0 } else { to(*expires) }, has]).unwrap();
        }
    }

    #[test]
    fn a_google_sign_in_is_read_from_chromium_s_cookie_names() {
        let t = tempfile::tempdir().unwrap();
        let now = 1_800_000_000;
        assert_eq!(signin_since(t.path(), now).unwrap(), None, "no cookie file: no sign-in");
        chromium(t.path(), &[(".youtube.com", "SID", now - 50, now + 999, 1), (".google.com", "NID", now - 10, now + 999, 1)]);
        assert_eq!(signin_since(t.path(), now).unwrap(), None, "SID elsewhere, or other Google cookies, aren't a sign-in");
        let t = tempfile::tempdir().unwrap();
        chromium(t.path(), &[(".google.com", "SID", now - 500, now - 1, 1), (".google.com", "__Secure-1PSID", now - 100, now + 999, 1)]);
        assert_eq!(signin_since(t.path(), now).unwrap(), Some(now - 100), "the one still valid counts");
        let t = tempfile::tempdir().unwrap();
        chromium(t.path(), &[(".google.com", "SID", now - 500, now - 1, 1)]);
        assert_eq!(signin_since(t.path(), now).unwrap(), None, "run out");
        let t = tempfile::tempdir().unwrap();
        chromium(t.path(), &[(".google.com", "__Secure-3PSID", now - 7, 0, 0)]);
        assert_eq!(signin_since(t.path(), now).unwrap(), Some(now - 7), "a session cookie counts");
    }

    #[test]
    fn a_live_check_wins_over_the_sign_in_cookies_it_left_behind() {
        let parse = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp();
        let now = chrono::DateTime::from_timestamp(1_800_000_000, 500_000_000).unwrap();
        let got = json!({ "state": "working", "title": "Signed in and working", "email": "a@example.com" });
        // Set again by Google during the check: older than its end, so the check stands.
        let live = live_of(&got, Some(now.timestamp()), now);
        assert!(parse(&live.checked_at) >= now.timestamp() && live.state == "working" && live.email == "a@example.com");
        // The clock set back meanwhile: the check is still no older than the cookies.
        assert_eq!(parse(&live_of(&got, Some(now.timestamp() + 90), now).checked_at), now.timestamp() + 90);
        assert_eq!(live_of(&json!({}), None, now).state, "none");
    }

    #[test]
    fn a_cookie_file_that_can_t_be_read_now_keeps_the_last_answer() {
        let t = tempfile::tempdir().unwrap();
        let now = 1_800_000_000;
        chromium(t.path(), &[(".google.com", "SID", now - 50, now + 999, 1)]);
        assert_eq!(signin_or_last(t.path(), now), Some(now - 50));
        // Held shut by the running browser (as on Windows), here a file that isn't a database: the last answer.
        let db = t.path().join("Default").join("Cookies");
        std::fs::write(&db, b"not a database").unwrap();
        assert!(signin_since(t.path(), now).is_err());
        assert_eq!(signin_or_last(t.path(), now), Some(now - 50));
        // Read again once it can be: what it says now.
        std::fs::remove_file(&db).unwrap();
        chromium(t.path(), &[(".google.com", "NID", now - 5, now + 999, 1)]);
        assert_eq!(signin_or_last(t.path(), now), None);
        std::fs::write(&db, b"not a database").unwrap();
        assert_eq!(signin_or_last(t.path(), now), None);
    }

    #[test]
    fn firefox_s_cookie_file_is_read_too_with_its_journal() {
        let t = tempfile::tempdir().unwrap();
        let now = 1_800_000_000;
        let db = t.path().join("cookies.sqlite");
        let c = rusqlite::Connection::open(&db).unwrap();
        c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE moz_cookies (host TEXT, name TEXT, creationTime INTEGER, expiry INTEGER)").unwrap();
        // Expiry in milliseconds, as newer Firefox writes it; still only in the journal while "the browser" is open.
        c.execute("INSERT INTO moz_cookies VALUES ('.google.com', '__Secure-1PSID', ?1, ?2)", rusqlite::params![(now - 30) * 1_000_000, (now + 999) * 1000]).unwrap();
        assert!(t.path().join("cookies.sqlite-wal").is_file());
        assert_eq!(signin_since(t.path(), now).unwrap(), Some(now - 30));
        drop(c);
    }

    #[tokio::test]
    async fn no_hidden_browser_starts_once_masq_is_closing_or_while_the_profile_is_starting() {
        use crate::paths::Paths;
        use crate::runner::StatusInfo;
        use std::sync::Arc;
        let t = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(t.path().join("data"), t.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(profiles::ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        // Starting: refused before anything is launched (the hold is taken before the look at whether it is open).
        let held = core.begin_launch(&p.id, "x").unwrap();
        assert!(core.google_check(&p.id).await.unwrap_err().to_string().contains("starting"));
        assert!(core.cookies(&p.id, "cookies_export", json!({})).await.unwrap_err().to_string().contains("starting"));
        drop(held);
        core.begin_quit();
        assert!(core.google_check(&p.id).await.unwrap_err().to_string().contains("closing"));
        assert!(core.cookies(&p.id, "cookies_export", json!({})).await.unwrap_err().to_string().contains("closing"));
    }

    #[test]
    fn the_last_live_answer_is_read_back_and_a_bad_file_is_none() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(read_live(t.path()), None);
        std::fs::write(t.path().join(LIVE_FILE), "{").unwrap();
        assert_eq!(read_live(t.path()), None);
        let live = Live { state: "verify".into(), title: "Google wants verification".into(), detail: "x".into(), email: "".into(), checked_at: "2026-12-14T00:00:00+00:00".into() };
        std::fs::write(t.path().join(LIVE_FILE), serde_json::to_vec(&live).unwrap()).unwrap();
        assert_eq!(read_live(t.path()), Some(live));
    }
}
