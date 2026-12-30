//! Persistent SQLite ledger for Search Traffic campaigns.
//! Captures structured `[search_event] {...}` lines emitted by `search_boost` flows across all parallel
//! profiles so Analytics works live without manual CSV merging.
use anyhow::Result;
use chrono::Utc;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::core::Core;

pub(crate) const MAX_SEARCH_EVENTS_QUERY: usize = 5000;

pub(crate) fn insert_event(c: &Connection, flow_id: &str, run_id: &str, profile_id: &str, mut obj: Value) -> Result<()> {
    let ts = obj["timestamp"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d %H:%M:%S").to_string());
    if let Some(map) = obj.as_object_mut() {
        map.entry("flow_id".to_string()).or_insert_with(|| json!(flow_id));
        map.entry("profile_id".to_string()).or_insert_with(|| json!(profile_id));
        if map.get("run_id").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
            map.insert("run_id".to_string(), json!(run_id));
        }
        map.entry("timestamp".to_string()).or_insert_with(|| json!(ts));
    }
    let data = serde_json::to_string(&obj)?;
    c.execute(
        "INSERT INTO search_events (flow_id, run_id, profile_id, timestamp, data) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![flow_id, run_id, profile_id, ts, data],
    )?;
    Ok(())
}

pub(crate) fn list_events(c: &Connection, flow_id: Option<&str>, limit: usize) -> Result<Vec<Value>> {
    let cap = limit.clamp(1, MAX_SEARCH_EVENTS_QUERY) as i64;
    let rows: Vec<String> = match flow_id.filter(|s| !s.trim().is_empty()) {
        Some(fid) => {
            let mut stmt = c.prepare("SELECT data FROM search_events WHERE flow_id = ?1 ORDER BY id DESC LIMIT ?2")?;
            let iter = stmt.query_map(params![fid, cap], |r| r.get(0))?;
            iter.collect::<rusqlite::Result<Vec<_>>>()?
        }
        None => {
            let mut stmt = c.prepare("SELECT data FROM search_events ORDER BY id DESC LIMIT ?1")?;
            let iter = stmt.query_map(params![cap], |r| r.get(0))?;
            iter.collect::<rusqlite::Result<Vec<_>>>()?
        }
    };
    Ok(rows.into_iter().filter_map(|raw| serde_json::from_str::<Value>(&raw).ok()).collect())
}

pub(crate) fn clear_events(c: &Connection, flow_id: Option<&str>) -> Result<usize> {
    let n = match flow_id.filter(|s| !s.trim().is_empty()) {
        Some(fid) => c.execute("DELETE FROM search_events WHERE flow_id = ?1", params![fid])?,
        None => c.execute("DELETE FROM search_events", [])?,
    };
    Ok(n)
}

impl Core {
    /// Stores a structured `[search_event] {...}` log line emitted by a running Search Traffic flow.
    pub(crate) fn record_search_event(&self, flow_id: &str, run_id: &str, profile_id: &str, raw_json: &str) {
        let Ok(obj) = serde_json::from_str::<Value>(raw_json.trim()) else {
            return;
        };
        if !obj.is_object() {
            return;
        }
        if self.with_db(|c| insert_event(c, flow_id, run_id, profile_id, obj.clone())).is_ok() {
            (self.notify)(
                "search-event",
                json!({ "flow_id": flow_id, "run_id": run_id, "profile_id": profile_id, "event": obj }),
            );
        }
    }

    /// Lists persisted Search Traffic events (newest first), optionally scoped to one campaign `flow_id`.
    pub fn list_search_events(&self, flow_id: Option<&str>, limit: Option<usize>) -> Result<Vec<Value>> {
        let cap = limit.unwrap_or(2000);
        self.with_db(|c| list_events(c, flow_id, cap))
    }

    /// Deletes persisted Search Traffic events for one campaign `flow_id` (or all campaigns when `None`).
    pub fn clear_search_events(&self, flow_id: Option<&str>) -> Result<usize> {
        self.with_db(|c| clear_events(c, flow_id))
    }

    /// Idempotently seeds keywords into a campaign's SQLite claim/lease queue.
    pub fn search_queue_seed(&self, flow_id: &str, keywords: &[String]) -> Result<Value> {
        let now = Utc::now().timestamp();
        self.with_db(|c| queue_seed(c, flow_id, keywords, now))
    }

    /// Atomically claims the next pending (or expired-lease) keyword for `owner`.
    pub fn search_queue_claim(&self, flow_id: &str, owner: &str, lease_sec: Option<i64>) -> Result<Option<Value>> {
        let now = Utc::now().timestamp();
        let ttl = lease_sec.unwrap_or(300).clamp(30, 3600);
        self.with_db(|c| queue_claim(c, flow_id, owner, ttl, now))
    }

    /// Marks a leased keyword as `done` (default) or releases it back to `pending` when `done == false`.
    pub fn search_queue_complete(&self, flow_id: &str, keyword: &str, done: Option<bool>) -> Result<bool> {
        let now = Utc::now().timestamp();
        self.with_db(|c| queue_complete(c, flow_id, keyword, done.unwrap_or(true), now))
    }

    /// Returns `{ total, pending, leased, done }` counts for a campaign's keyword queue.
    pub fn search_queue_status(&self, flow_id: &str) -> Result<Value> {
        let now = Utc::now().timestamp();
        self.with_db(|c| queue_status(c, flow_id, now))
    }

    /// Resets every keyword in a campaign's queue back to `pending` for a fresh round.
    pub fn search_queue_reset(&self, flow_id: &str) -> Result<usize> {
        let now = Utc::now().timestamp();
        self.with_db(|c| queue_reset(c, flow_id, now))
    }

    /// Returns persistent cross-run proxy block counts and active cooldown states.
    pub fn list_search_proxy_health(&self) -> Result<Vec<Value>> {
        let now = Utc::now().timestamp();
        self.with_db(|c| proxy_health_list(c, now))
    }

    /// Resolves the active `(flow_id, run_id)` for a running profile, falling back to empty strings.
    pub(crate) fn active_flow_and_run_for_profile(&self, profile_id: &str) -> (String, String) {
        self.active
            .lock()
            .unwrap()
            .values()
            .find(|r| r.items.iter().any(|i| i.profile_id == profile_id && matches!(i.status, crate::automation::ItemStatus::Starting | crate::automation::ItemStatus::Running | crate::automation::ItemStatus::Paused)))
            .map(|r| (r.flow_id.clone(), r.id.clone()))
            .unwrap_or_default()
    }

    /// Answers a runner's `ask("search_ledger", ...)` request directly against SQLite.
    pub(crate) fn handle_search_ledger_ask(&self, profile_id: &str, payload: &Value) -> Result<Value> {
        let op = payload["op"].as_str().unwrap_or("").trim();
        let req_fid = payload["flow_id"].as_str().unwrap_or("").trim();
        let (flow_id, run_id) = if req_fid.is_empty() {
            self.active_flow_and_run_for_profile(profile_id)
        } else {
            (req_fid.to_string(), String::new())
        };
        let round_opt = payload.get("round").and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())));
        let queue_scope = match (run_id.is_empty(), round_opt) {
            (false, Some(r)) => format!("{flow_id}:{run_id}:r{r}"),
            (false, None) => format!("{flow_id}:{run_id}"),
            (true, Some(r)) => format!("{flow_id}:r{r}"),
            (true, None) => flow_id.clone(),
        };
        let now = Utc::now().timestamp();
        match op {
            "queue_seed" => {
                let kws: Vec<String> = payload["keywords"]
                    .as_array()
                    .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                let mut res = self.with_db(|c| queue_seed(c, &queue_scope, &kws, now))?;
                if let Some(m) = res.as_object_mut() {
                    m.insert("available".into(), json!(true));
                }
                Ok(res)
            }
            "queue_claim" => {
                let owner = payload["owner"].as_str().filter(|s| !s.is_empty()).unwrap_or(profile_id);
                let ttl = payload["lease_sec"].as_i64().unwrap_or(300).clamp(30, 3600);
                let got = self.with_db(|c| queue_claim(c, &queue_scope, owner, ttl, now))?;
                match got {
                    Some(mut v) => {
                        if let Some(m) = v.as_object_mut() {
                            m.insert("available".into(), json!(true));
                            m.insert("claimed".into(), json!(true));
                        }
                        Ok(v)
                    }
                    None => Ok(json!({ "available": true, "claimed": false, "keyword": "" })),
                }
            }
            "queue_complete" => {
                let kw = payload["keyword"].as_str().unwrap_or("");
                let done = payload["done"].as_bool().unwrap_or(true);
                let ok = self.with_db(|c| queue_complete(c, &queue_scope, kw, done, now))?;
                Ok(json!({ "available": true, "updated": ok }))
            }
            "queue_status" => {
                let mut res = self.with_db(|c| queue_status(c, &queue_scope, now))?;
                if let Some(m) = res.as_object_mut() {
                    m.insert("available".into(), json!(true));
                }
                Ok(res)
            }
            "queue_reset" => {
                let n = self.with_db(|c| queue_reset(c, &queue_scope, now))?;
                Ok(json!({ "available": true, "reset": n }))
            }
            "click_count" => {
                let kw = payload["keyword"].as_str().unwrap_or("");
                let day = payload["date"].as_str().filter(|s| !s.trim().is_empty()).map(str::to_string)
                    .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
                let mut res = self.with_db(|c| click_count_for_day(c, &flow_id, kw, &day))?;
                if let Some(m) = res.as_object_mut() {
                    m.insert("available".into(), json!(true));
                }
                Ok(res)
            }
            "cooldown_check" => {
                let proxy = payload["proxy"].as_str().unwrap_or("");
                let mut res = self.with_db(|c| cooldown_check(c, proxy, now))?;
                if let Some(m) = res.as_object_mut() {
                    m.insert("available".into(), json!(true));
                }
                Ok(res)
            }
            "cooldown_mark" => {
                let proxy = payload["proxy"].as_str().unwrap_or("");
                let mins = payload["cooldown_min"].as_i64().unwrap_or(30).clamp(0, 1440);
                let reason = payload["reason"].as_str().unwrap_or("captcha");
                let mut res = self.with_db(|c| cooldown_mark(c, proxy, mins, reason, now))?;
                if let Some(m) = res.as_object_mut() {
                    m.insert("available".into(), json!(true));
                }
                Ok(res)
            }
            "proxy_health" => {
                let items = self.with_db(|c| proxy_health_list(c, now))?;
                Ok(json!({ "available": true, "items": items }))
            }
            _ => anyhow::bail!("Unknown search_ledger operation: {op}"),
        }
    }
}

pub(crate) fn click_count_for_day(c: &Connection, flow_id: &str, keyword: &str, day: &str) -> Result<Value> {
    let kw_low = keyword.trim().to_lowercase();
    let day_prefix = format!("{day}%");
    let (kw_clicks, total_today): (i64, i64) = c.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN lower(trim(json_extract(data, '$.keyword'))) = ?2 THEN 1 ELSE 0 END), 0),
            COUNT(*)
         FROM search_events
         WHERE flow_id = ?1
           AND timestamp LIKE ?3
           AND json_extract(data, '$.clicked') IN (1, 'true')",
        params![flow_id, kw_low, day_prefix],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let first_ts: Option<String> = c
        .query_row(
            "SELECT MIN(timestamp) FROM search_events WHERE flow_id = ?1",
            params![flow_id],
            |r| r.get(0),
        )
        .ok()
        .flatten();
    let campaign_days = first_ts
        .and_then(|ts| chrono::NaiveDate::parse_from_str(&ts.chars().take(10).collect::<String>(), "%Y-%m-%d").ok())
        .zip(chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").ok())
        .map(|(start, cur)| (cur - start).num_days().max(0) + 1)
        .unwrap_or(1);
    Ok(json!({
        "count": kw_clicks,
        "total_today": total_today,
        "campaign_days": campaign_days,
    }))
}

pub(crate) fn cooldown_check(c: &Connection, proxy: &str, now: i64) -> Result<Value> {
    let p = proxy.trim();
    if p.is_empty() {
        return Ok(json!({ "cooling": false, "until_ts": 0, "blocks": 0, "reason": "" }));
    }
    let row: Option<(i64, String, i64)> = c
        .query_row(
            "SELECT until_ts, reason, blocks FROM search_proxy_cooldowns WHERE proxy = ?1",
            params![p],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    match row {
        Some((until_ts, reason, blocks)) => Ok(json!({
            "cooling": until_ts > now,
            "until_ts": until_ts,
            "blocks": blocks,
            "reason": reason,
        })),
        None => Ok(json!({ "cooling": false, "until_ts": 0, "blocks": 0, "reason": "" })),
    }
}

pub(crate) fn cooldown_mark(c: &Connection, proxy: &str, cooldown_min: i64, reason: &str, now: i64) -> Result<Value> {
    let p = proxy.trim();
    if p.is_empty() || p.eq_ignore_ascii_case("direct") {
        return Ok(json!({ "marked": false }));
    }
    let until_ts = now + cooldown_min.max(0) * 60;
    c.execute(
        "INSERT INTO search_proxy_cooldowns (proxy, until_ts, reason, blocks, updated_at)
         VALUES (?1, ?2, ?3, 1, ?4)
         ON CONFLICT(proxy) DO UPDATE SET
           until_ts = MAX(until_ts, excluded.until_ts),
           reason = excluded.reason,
           blocks = blocks + 1,
           updated_at = excluded.updated_at",
        params![p, until_ts, reason, now],
    )?;
    Ok(json!({ "marked": true, "until_ts": until_ts }))
}

pub(crate) fn proxy_health_list(c: &Connection, now: i64) -> Result<Vec<Value>> {
    let mut stmt = c.prepare(
        "SELECT proxy, until_ts, reason, blocks, updated_at FROM search_proxy_cooldowns ORDER BY blocks DESC, updated_at DESC LIMIT 200",
    )?;
    let iter = stmt.query_map([], |r| {
        let until_ts: i64 = r.get(1)?;
        Ok(json!({
            "proxy": r.get::<_, String>(0)?,
            "until_ts": until_ts,
            "cooling": until_ts > now,
            "reason": r.get::<_, String>(2)?,
            "blocks": r.get::<_, i64>(3)?,
            "updated_at": r.get::<_, i64>(4)?,
        }))
    })?;
    Ok(iter.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(crate) fn queue_seed(c: &Connection, flow_id: &str, keywords: &[String], now: i64) -> Result<Value> {
    let mut added = 0usize;
    for raw in keywords {
        let kw = raw.trim();
        if kw.is_empty() {
            continue;
        }
        let key = kw.to_lowercase();
        let changed = c.execute(
            "INSERT OR IGNORE INTO search_leases (flow_id, keyword_key, keyword, owner, status, leased_until, attempts, updated_at)
             VALUES (?1, ?2, ?3, '', 'pending', 0, 0, ?4)",
            params![flow_id, key, kw, now],
        )?;
        added += changed;
    }
    let mut status = queue_status(c, flow_id, now)?;
    if let Some(m) = status.as_object_mut() {
        m.insert("added".to_string(), json!(added));
    }
    Ok(status)
}

pub(crate) fn queue_claim(c: &Connection, flow_id: &str, owner: &str, lease_sec: i64, now: i64) -> Result<Option<Value>> {
    let tx = c.unchecked_transaction()?;
    let picked: Option<(String, String, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT keyword_key, keyword, attempts FROM search_leases
             WHERE flow_id = ?1 AND (status = 'pending' OR (status = 'leased' AND leased_until < ?2))
             ORDER BY attempts ASC, updated_at ASC, keyword_key ASC
             LIMIT 1",
        )?;
        let mut rows = stmt.query(params![flow_id, now])?;
        if let Some(r) = rows.next()? {
            Some((r.get(0)?, r.get(1)?, r.get(2)?))
        } else {
            None
        }
    };
    let Some((key, keyword, attempts)) = picked else {
        tx.commit()?;
        return Ok(None);
    };
    let until = now + lease_sec;
    tx.execute(
        "UPDATE search_leases SET owner = ?1, status = 'leased', leased_until = ?2, attempts = ?3, updated_at = ?4
         WHERE flow_id = ?5 AND keyword_key = ?6",
        params![owner, until, attempts + 1, now, flow_id, key],
    )?;
    tx.commit()?;
    Ok(Some(json!({
        "keyword": keyword,
        "owner": owner,
        "leased_until": until,
        "attempts": attempts + 1,
    })))
}

pub(crate) fn queue_complete(c: &Connection, flow_id: &str, keyword: &str, done: bool, now: i64) -> Result<bool> {
    let key = keyword.trim().to_lowercase();
    let status = if done { "done" } else { "pending" };
    let changed = c.execute(
        "UPDATE search_leases SET status = ?1, owner = '', leased_until = 0, updated_at = ?2
         WHERE flow_id = ?3 AND keyword_key = ?4",
        params![status, now, flow_id, key],
    )?;
    Ok(changed > 0)
}

pub(crate) fn queue_status(c: &Connection, flow_id: &str, now: i64) -> Result<Value> {
    let (total, pending, leased, done): (i64, i64, i64, i64) = c.query_row(
        "SELECT
            COUNT(*),
            COALESCE(SUM(CASE WHEN status = 'pending' OR (status = 'leased' AND leased_until < ?2) THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'leased' AND leased_until >= ?2 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0)
         FROM search_leases WHERE flow_id = ?1",
        params![flow_id, now],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    Ok(json!({ "total": total, "pending": pending, "leased": leased, "done": done }))
}

pub(crate) fn queue_reset(c: &Connection, flow_id: &str, now: i64) -> Result<usize> {
    Ok(c.execute(
        "UPDATE search_leases SET status = 'pending', owner = '', leased_until = 0, updated_at = ?1 WHERE flow_id = ?2",
        params![now, flow_id],
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn records_filters_limits_and_clears_search_events() {
        let c = db::memory();
        insert_event(
            &c,
            "flow-a",
            "run-1",
            "p1",
            json!({ "timestamp": "2026-12-30 12:00:00", "keyword": "seo tool", "engine": "google", "clicked": true, "click_method": "human", "status": "clicked" }),
        )
        .unwrap();
        insert_event(
            &c,
            "flow-a",
            "run-1",
            "p2",
            json!({ "timestamp": "2026-12-30 12:01:00", "keyword": "rank tracker", "engine": "bing", "clicked": false, "status": "not_found" }),
        )
        .unwrap();
        insert_event(
            &c,
            "flow-b",
            "run-2",
            "p3",
            json!({ "timestamp": "2026-12-30 12:02:00", "keyword": "other", "engine": "yahoo", "clicked": false, "status": "captcha_blocked" }),
        )
        .unwrap();

        let all = list_events(&c, None, 10).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0]["keyword"], "other");
        assert_eq!(all[0]["profile_id"], "p3");

        let only_a = list_events(&c, Some("flow-a"), 10).unwrap();
        assert_eq!(only_a.len(), 2);
        assert_eq!(only_a[0]["keyword"], "rank tracker");

        let limited = list_events(&c, Some("flow-a"), 1).unwrap();
        assert_eq!(limited.len(), 1);

        let cleared_a = clear_events(&c, Some("flow-a")).unwrap();
        assert_eq!(cleared_a, 2);
        assert_eq!(list_events(&c, None, 10).unwrap().len(), 1);

        let cleared_all = clear_events(&c, None).unwrap();
        assert_eq!(cleared_all, 1);
        assert!(list_events(&c, None, 10).unwrap().is_empty());
    }

    #[tokio::test]
    async fn runner_event_persists_search_event_and_queues_telegram_alert() {
        use crate::paths::Paths;
        use crate::runner::StatusInfo;
        use std::sync::Arc;

        let dir = tempfile::tempdir().unwrap();
        let core = Core::open(
            Paths::new(dir.path().join("data"), dir.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(|_: &str, _: Value| {}),
        )
        .unwrap();

        let mut s = core.settings().unwrap();
        s.telegram_enabled = true;
        s.telegram_token = "123456789:AAHfake_token_for_test".into();
        core.with_db(|c| crate::profiles::save_settings(c, &s)).unwrap();

        core.runner_event(
            "p1",
            json!({
                "event": "flow",
                "run": "r1:p1",
                "t": "log",
                "level": "info",
                "message": "[search_event] {\"keyword\":\"masq test\",\"engine\":\"google\",\"found\":true,\"clicked\":true,\"click_method\":\"human\",\"status\":\"clicked\"}"
            }),
        );
        core.runner_event(
            "p1",
            json!({
                "event": "flow",
                "run": "r1:p1",
                "t": "log",
                "level": "info",
                "message": "[search_event] not-valid-json"
            }),
        );
        core.runner_event(
            "p1",
            json!({
                "event": "flow",
                "run": "r1:p1",
                "t": "log",
                "level": "info",
                "message": "[telegram_alert] circuit_breaker | example.com | 5 consecutive blocks"
            }),
        );

        let events = core.list_search_events(None, Some(10)).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["keyword"], "masq test");
        assert_eq!(events[0]["click_method"], "human");

        let notices = core.telegram.queued_notice_texts();
        assert_eq!(notices.len(), 1);
        assert!(notices[0].contains("circuit_breaker"));
    }

    #[test]
    fn search_queue_leases_prevent_duplicates_recover_expired_and_reset() {
        let c = db::memory();
        let t0 = 1_700_000_000;

        let seeded = queue_seed(&c, "flow-1", &["Alpha".into(), "alpha".into(), "Beta".into(), "  ".into()], t0).unwrap();
        assert_eq!(seeded["added"], 2);
        assert_eq!(seeded["total"], 2);
        assert_eq!(seeded["pending"], 2);

        // Two parallel profiles claim distinct keywords
        let c1 = queue_claim(&c, "flow-1", "p1", 300, t0).unwrap().unwrap();
        let c2 = queue_claim(&c, "flow-1", "p2", 300, t0).unwrap().unwrap();
        assert_ne!(c1["keyword"], c2["keyword"]);
        assert!(queue_claim(&c, "flow-1", "p3", 300, t0).unwrap().is_none());

        let mid = queue_status(&c, "flow-1", t0).unwrap();
        assert_eq!(mid["leased"], 2);
        assert_eq!(mid["pending"], 0);

        // Complete p1's keyword; p2 crashes and its lease expires
        assert!(queue_complete(&c, "flow-1", c1["keyword"].as_str().unwrap(), true, t0 + 10).unwrap());
        let reclaimed = queue_claim(&c, "flow-1", "p3", 300, t0 + 301).unwrap().unwrap();
        assert_eq!(reclaimed["keyword"], c2["keyword"]);
        assert_eq!(reclaimed["attempts"], 2);

        // Complete reclaimed keyword -> queue empty
        assert!(queue_complete(&c, "flow-1", reclaimed["keyword"].as_str().unwrap(), true, t0 + 310).unwrap());
        assert_eq!(queue_status(&c, "flow-1", t0 + 310).unwrap()["done"], 2);
        assert!(queue_claim(&c, "flow-1", "p4", 300, t0 + 320).unwrap().is_none());

        // Reset restores all keywords for the next round
        assert_eq!(queue_reset(&c, "flow-1", t0 + 400).unwrap(), 2);
        assert_eq!(queue_status(&c, "flow-1", t0 + 400).unwrap()["pending"], 2);
    }

    #[tokio::test]
    async fn handle_search_ledger_ask_covers_click_caps_ramp_days_cooldowns_and_queue() {
        use crate::paths::Paths;
        use crate::runner::StatusInfo;
        use std::sync::Arc;

        let dir = tempfile::tempdir().unwrap();
        let core = Core::open(
            Paths::new(dir.path().join("data"), dir.path().join("cache")),
            Arc::new(|_: &StatusInfo| {}),
            Arc::new(|_: &str| {}),
            Arc::new(|_| {}),
            Arc::new(|_: &str, _: Value| {}),
        )
        .unwrap();

        // Seed two days of events to verify keyword cap, campaign total, and campaign_days ramp calculation
        core.with_db(|c| {
            insert_event(c, "camp-1", "r1", "p1", json!({ "timestamp": "2026-12-28 10:00:00", "keyword": "alpha", "clicked": true }))?;
            insert_event(c, "camp-1", "r2", "p1", json!({ "timestamp": "2026-12-30 10:00:00", "keyword": "alpha", "clicked": true }))?;
            insert_event(c, "camp-1", "r2", "p2", json!({ "timestamp": "2026-12-30 11:00:00", "keyword": "beta", "clicked": true }))?;
            insert_event(c, "camp-1", "r2", "p2", json!({ "timestamp": "2026-12-30 11:05:00", "keyword": "beta", "clicked": false }))?;
            Ok(())
        })
        .unwrap();

        let cc = core
            .handle_search_ledger_ask("p1", &json!({ "op": "click_count", "flow_id": "camp-1", "keyword": "alpha", "date": "2026-12-30" }))
            .unwrap();
        assert_eq!(cc["available"], true);
        assert_eq!(cc["count"], 1);
        assert_eq!(cc["total_today"], 2);
        assert_eq!(cc["campaign_days"], 3);

        // Cooldown mark/check & persistent proxy health
        let cm = core
            .handle_search_ledger_ask("p1", &json!({ "op": "cooldown_mark", "proxy": "http://1.2.3.4:8080", "cooldown_min": 30, "reason": "captcha" }))
            .unwrap();
        assert_eq!(cm["marked"], true);
        let chk = core
            .handle_search_ledger_ask("p1", &json!({ "op": "cooldown_check", "proxy": "http://1.2.3.4:8080" }))
            .unwrap();
        assert_eq!(chk["cooling"], true);
        assert_eq!(chk["blocks"], 1);
        let health = core.list_search_proxy_health().unwrap();
        assert_eq!(health.len(), 1);
        assert_eq!(health[0]["proxy"], "http://1.2.3.4:8080");

        // Shared queue ops via ask bridge
        let seeded = core
            .handle_search_ledger_ask("p1", &json!({ "op": "queue_seed", "flow_id": "camp-1", "keywords": ["k1", "k2"] }))
            .unwrap();
        assert_eq!(seeded["available"], true);
        assert_eq!(seeded["total"], 2);
        let cl = core.handle_search_ledger_ask("p1", &json!({ "op": "queue_claim", "flow_id": "camp-1", "owner": "p1" })).unwrap();
        assert_eq!(cl["claimed"], true);
        assert_eq!(cl["keyword"], "k1");
        let done = core.handle_search_ledger_ask("p1", &json!({ "op": "queue_complete", "flow_id": "camp-1", "keyword": "k1", "done": true })).unwrap();
        assert_eq!(done["updated"], true);

        // Distinct rounds get isolated queue scopes so round 2 never collides with or wipes round 1
        let r0 = core.handle_search_ledger_ask("p1", &json!({ "op": "queue_seed", "flow_id": "camp-1", "round": 0, "keywords": ["a"] })).unwrap();
        assert_eq!(r0["pending"], 1);
        let c0 = core.handle_search_ledger_ask("p1", &json!({ "op": "queue_claim", "flow_id": "camp-1", "round": 0, "owner": "p1" })).unwrap();
        assert_eq!(c0["claimed"], true);
        core.handle_search_ledger_ask("p1", &json!({ "op": "queue_complete", "flow_id": "camp-1", "round": 0, "keyword": "a", "done": true })).unwrap();
        assert_eq!(core.handle_search_ledger_ask("p1", &json!({ "op": "queue_claim", "flow_id": "camp-1", "round": 0, "owner": "p2" })).unwrap()["claimed"], false);

        let r1 = core.handle_search_ledger_ask("p1", &json!({ "op": "queue_seed", "flow_id": "camp-1", "round": 1, "keywords": ["a"] })).unwrap();
        assert_eq!(r1["pending"], 1);
        let c1 = core.handle_search_ledger_ask("p1", &json!({ "op": "queue_claim", "flow_id": "camp-1", "round": 1, "owner": "p2" })).unwrap();
        assert_eq!(c1["claimed"], true);
    }
}
