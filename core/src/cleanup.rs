//! Clean up: what Masq keeps that nothing uses, found on request and deleted only as the person ticks it.
//!
//! `scan` lists, by kind: downloaded browsers no profile uses, each profile's browser cache, profiles not opened
//! for a while, flows not run for a while that nothing else starts, schedules with nothing left to do, proxies on
//! no profile, extensions no profile loads, empty groups, and files left from deleted profiles. Nothing is ticked
//! for the person and nothing goes without their asking: `delete` takes the picks, checks each again (it may be in
//! use by now), and does what the app's own Delete buttons do. Profiles and leftover folders go to the Trash; caches,
//! browsers and the rest are deleted for good. A browser taken away is remembered (`REMOVED_KEY`), so the next start
//! doesn't download it again while no profile uses it.
use crate::automation::Schedule;
use crate::clear::{self, Category, ProfileDirs};
use crate::core::{Core, Extension};
use crate::plans::Plan;
use crate::profiles::{self, Group, Profile};
use crate::proxies::PoolEntry;
use crate::runner;
use crate::warmup::{self, Warmup};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The settings row that lists the browsers Clean up took away (engine names, as a profile's `engine` says them).
pub const REMOVED_KEY: &str = "removed_browsers";
/// A cache smaller than this isn't worth a row.
const SMALL_CACHE: u64 = 1_000_000;
/// A folder changed this recently may belong to a profile being made or restored right now: not a leftover yet.
const SETTLED: std::time::Duration = std::time::Duration::from_secs(3600);
/// CloakBrowser's first download spools here (runner.py `cloak_download`); a broken one leaves it behind.
const CLOAK_SPOOL: &str = ".cloakbrowser-download";
const LEFTOVER_PROFILE: &str = "profile:";
const LEFTOVER_DOWNLOAD: &str = "download:cloakbrowser";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Browser,
    Cache,
    Profile,
    Flow,
    Schedule,
    Proxy,
    Extension,
    Group,
    Leftover,
}

/// One thing Clean up offers to delete.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub kind: Kind,
    pub id: String,
    pub name: String,
    /// Why it counts as unused, as the person reads it.
    pub why: String,
    /// The room it takes on disk, where that is worth saying.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Pick {
    pub kind: Kind,
    pub id: String,
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Cleaned {
    pub deleted: usize,
    /// Bytes deleted for good.
    pub freed: u64,
    /// Bytes moved to the Trash: freed once the Trash is emptied.
    pub trashed: u64,
    pub failed: Vec<String>,
}

/// "today", "yesterday", "12 days ago", "3 months ago".
pub fn ago(now: DateTime<Utc>, then: DateTime<Utc>) -> String {
    let days = (now - then).num_days().max(0);
    match days {
        0 => "today".into(),
        1 => "yesterday".into(),
        2..=59 => format!("{days} days ago"),
        60..=729 => format!("{} months ago", days / 30),
        _ => format!("{} years ago", days / 365),
    }
}

fn when(s: Option<&str>) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s?).ok().map(|d| d.with_timezone(&Utc))
}

/// What the store holds, as one look saw it, and what is in use right now.
pub struct World<'a> {
    pub now: DateTime<Utc>,
    /// Not used for this long counts as unused.
    pub days: i64,
    pub profiles: &'a [Profile],
    /// Profiles open, starting or being driven, or waiting their turn in a run.
    pub busy: &'a HashSet<String>,
    pub warmups: &'a [Warmup],
    pub schedules: &'a [Schedule],
    pub plans: &'a [Plan],
    pub flows: &'a [Value],
    /// When each flow last started a run, as the history still has it.
    pub last_runs: &'a HashMap<String, DateTime<Utc>>,
    /// Flows with a run going on.
    pub running_flows: &'a HashSet<String>,
    pub pool: &'a [PoolEntry],
    pub groups: &'a [Group],
    pub extensions: &'a [Extension],
    /// Saved accounts and logins per profile, which go with it.
    pub accounts: &'a HashMap<String, usize>,
    pub logins: &'a HashMap<String, usize>,
}

impl World<'_> {
    fn old(&self, t: DateTime<Utc>) -> bool {
        self.now - t >= Duration::days(self.days)
    }

    /// Profiles a schedule or a run plan names, or a warm-up is going on in (paused counts: it carries on).
    fn profiles_needed(&self) -> HashSet<&str> {
        let mut out: HashSet<&str> = self.schedules.iter().flat_map(|s| s.profile_ids.iter().map(String::as_str)).collect();
        out.extend(self.plans.iter().flat_map(|p| p.stages.iter()).flat_map(|s| s.profile_ids.iter().map(String::as_str)));
        out.extend(self.warmups.iter().filter(|w| matches!(w.state, warmup::State::Active | warmup::State::Paused)).map(|w| w.profile_id.as_str()));
        out
    }

    /// Profiles not opened and not run in for `days`, and not made in that time either.
    pub fn profiles(&self) -> Vec<Item> {
        let needed = self.profiles_needed();
        let mut out = Vec::new();
        for p in self.profiles.iter().filter(|p| !self.busy.contains(&p.id) && !needed.contains(p.id.as_str())) {
            let opened = when(p.last_launched_at.as_deref());
            let ran = when(p.last_run_at.as_deref());
            let last = opened.max(ran);
            let made = when(Some(p.created_at.as_str())).unwrap_or(self.now);
            if !self.old(last.unwrap_or(made)) {
                continue;
            }
            let mut why = match last {
                Some(t) => format!("Last used {}", ago(self.now, t)),
                None => format!("Never opened, made {}", ago(self.now, made)),
            };
            let (a, l) = (self.accounts.get(&p.id).copied().unwrap_or(0), self.logins.get(&p.id).copied().unwrap_or(0));
            if a > 0 {
                why += &format!(", has {}", plural(a, "saved account", "saved accounts"));
            }
            if l > 0 {
                why += &format!("{} {}", if a > 0 { " and" } else { ", has" }, plural(l, "saved login", "saved logins"));
            }
            out.push(Item { kind: Kind::Profile, id: p.id.clone(), name: p.fields.name.clone(), why, bytes: None });
        }
        out
    }

    /// Flows nothing starts (no schedule, run plan or other flow) that haven't run or been changed for `days`.
    pub fn flows(&self) -> Vec<Item> {
        let mut needed: HashSet<String> = self.schedules.iter().map(|s| s.flow_id.clone()).collect();
        needed.extend(self.plans.iter().flat_map(|p| p.stages.iter()).map(|s| s.flow_id.clone()));
        let mut called = HashSet::new();
        for f in self.flows {
            let me = f["id"].as_str().unwrap_or("");
            steps_of(f, "call", &mut |p| {
                if let Some(id) = p["flow"].as_str().filter(|id| *id != me) {
                    called.insert(id.to_string());
                }
            });
        }
        let mut out = Vec::new();
        for f in self.flows {
            let Some(id) = f["id"].as_str() else { continue };
            if needed.contains(id) || called.contains(id) || self.running_flows.contains(id) {
                continue;
            }
            let changed = when(f["updated_at"].as_str());
            let ran = self.last_runs.get(id).copied();
            if !self.old(changed.max(ran).unwrap_or(self.now - Duration::days(self.days))) {
                continue;
            }
            let why = match (ran, changed) {
                (Some(r), _) => format!("Last run {}", ago(self.now, r)),
                (None, Some(c)) => format!("Never run, last changed {}", ago(self.now, c)),
                (None, None) => "Never run".into(),
            };
            out.push(Item { kind: Kind::Flow, id: id.into(), name: f["name"].as_str().unwrap_or("Flow").into(), why, bytes: None });
        }
        out
    }

    /// Schedules that won't run again: a one-off that is past, its flow, plan or profiles all gone, or turned off and
    /// not run for `days`.
    pub fn schedules(&self) -> Vec<Item> {
        let flows: HashMap<&str, &str> = self.flows.iter().filter_map(|f| Some((f["id"].as_str()?, f["name"].as_str().unwrap_or("Flow")))).collect();
        let plans: HashMap<&str, &str> = self.plans.iter().map(|p| (p.id.as_str(), p.name.as_str())).collect();
        let profiles: HashSet<&str> = self.profiles.iter().map(|p| p.id.as_str()).collect();
        let mut out = Vec::new();
        for s in self.schedules {
            let what = match &s.plan_id {
                Some(id) => plans.get(id.as_str()).map(|n| format!("Run plan {n}")),
                None => flows.get(s.flow_id.as_str()).map(|n| n.to_string()),
            };
            let why = if what.is_none() {
                Some(if s.plan_id.is_some() { "Its run plan was deleted" } else { "Its flow was deleted" }.to_string())
            } else if s.plan_id.is_none() && s.phone_ids.is_empty() && !s.profile_ids.iter().any(|id| profiles.contains(id.as_str())) {
                Some("Its profiles were all deleted".into())
            } else if s.next.is_none() && matches!(s.rule, crate::automation::Rule::Once { at } if at <= self.now) {
                Some(match s.last_run {
                    Some(t) => format!("Ran once {}, nothing left to run", ago(self.now, t)),
                    None => "Its one time is past".into(),
                })
            } else if !s.enabled && s.last_run.is_none_or(|t| self.old(t)) {
                Some(match s.last_run {
                    Some(t) => format!("Turned off, last ran {}", ago(self.now, t)),
                    None => "Turned off, never ran".into(),
                })
            } else {
                None
            };
            if let Some(why) = why {
                let name = what.map(|w| format!("Schedule for {w}")).unwrap_or_else(|| "Schedule".into());
                out.push(Item { kind: Kind::Schedule, id: s.id.clone(), name, why, bytes: None });
            }
        }
        out
    }

    /// Proxies in the list that no profile uses, no phone goes online through and no flow step names, that failed
    /// their last check or were added `days` ago or more. When a flow's Change proxy step picks from the list at
    /// random, the unused ones are its choice: then only those that failed their check.
    pub fn proxies(&self) -> Vec<Item> {
        let mut named = HashSet::new();
        let mut random = false;
        for f in self.flows {
            steps_of(f, "set_proxy", &mut |p| match p["use"].as_str().unwrap_or("random") {
                "pool" => {
                    named.insert(p["proxy"].as_str().unwrap_or("").to_string());
                }
                "random" | "" => random = true,
                _ => {}
            });
        }
        let mut out = Vec::new();
        for e in self.pool.iter().filter(|e| e.used_by.is_empty()) {
            let p = &e.proxy;
            if p.phone.is_some() || !p.phone_id.is_empty() || named.contains(&p.id) {
                continue;
            }
            let failed = p.check.as_ref().is_some_and(|c| !c.ok);
            let added = when(Some(p.created_at.as_str()));
            if !(failed || (!random && added.is_some_and(|t| self.old(t)))) {
                continue;
            }
            let why = if failed {
                "On no profile, its last check failed".to_string()
            } else {
                format!("On no profile, added {}", ago(self.now, added.unwrap_or(self.now)))
            };
            let name = if p.name.is_empty() { crate::identity::shown(p) } else { p.name.clone() };
            out.push(Item { kind: Kind::Proxy, id: p.id.clone(), name, why, bytes: None });
        }
        out
    }

    pub fn extensions(&self) -> Vec<Item> {
        self.extensions
            .iter()
            .filter(|e| !self.profiles.iter().any(|p| p.fields.extension_paths.contains(&e.path)))
            .map(|e| Item { kind: Kind::Extension, id: e.id.clone(), name: e.name.clone(), why: "No profile loads it".into(), bytes: None })
            .collect()
    }

    pub fn groups(&self) -> Vec<Item> {
        self.groups
            .iter()
            .filter(|g| !self.profiles.iter().any(|p| p.fields.group_id.as_deref() == Some(g.id.as_str())))
            .map(|g| Item { kind: Kind::Group, id: g.id.clone(), name: g.name.clone(), why: "No profiles in it".into(), bytes: None })
            .collect()
    }
}

fn plural(n: usize, one: &str, many: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {many}") }
}

/// Calls `f` with the settings (`p`) of every step of `kind` in a flow, however deep in blocks and branches.
fn steps_of(v: &Value, kind: &str, f: &mut impl FnMut(&Value)) {
    match v {
        Value::Object(o) => {
            if o.get("type").and_then(Value::as_str) == Some(kind) {
                f(o.get("p").unwrap_or(&Value::Null));
            }
            for x in o.values() {
                steps_of(x, kind, f);
            }
        }
        Value::Array(a) => a.iter().for_each(|x| steps_of(x, kind, f)),
        _ => {}
    }
}

/// Bytes in a folder or file, links not followed.
pub fn size_of(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0 };
    if !meta.is_dir() {
        return meta.len();
    }
    let mut total = 0;
    let mut todo = vec![path.to_path_buf()];
    while let Some(dir) = todo.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let Ok(m) = e.metadata() else { continue }; // DirEntry::metadata doesn't follow links
            if m.is_dir() {
                todo.push(e.path());
            } else {
                total += m.len();
            }
        }
    }
    total
}

/// Changed in the last hour: may be a profile being made or restored right now.
fn fresh(path: &Path) -> bool {
    std::fs::symlink_metadata(path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_none_or(|age| age < SETTLED)
}

/// A folder name that can only name something directly inside its parent.
fn plain_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\']) && !name.starts_with('.')
}

pub fn removed_browsers(conn: &Connection) -> Result<Vec<String>> {
    let raw: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = ?1", [REMOVED_KEY], |r| r.get(0)).optional()?;
    Ok(raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default())
}

pub fn set_removed(conn: &Connection, engine: &str, removed: bool) -> Result<()> {
    let mut list = removed_browsers(conn)?;
    list.retain(|e| e != engine);
    if removed {
        list.push(engine.to_string());
    }
    conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", [REMOVED_KEY, &serde_json::to_string(&list)?])?;
    Ok(())
}

pub fn browser_name(engine: &str) -> &'static str {
    match engine {
        profiles::ENGINE_CHROMIUM => "AliasMode Chromium",
        profiles::ENGINE_FIREFOX => "AliasMode Firefox",
        profiles::ENGINE_CLOAK => "CloakBrowser",
        profiles::ENGINE_CLEARCOTE => "Clearcote",
        _ => "Browser",
    }
}

impl Core {
    /// Browsers Clean up took away that no profile uses now: the start's download leaves them out.
    pub(crate) fn skipped_browsers(&self) -> Result<Vec<String>> {
        let used: HashSet<String> = self.list()?.into_iter().map(|p| p.fields.engine).collect();
        Ok(self.with_db(removed_browsers)?.into_iter().filter(|e| !used.contains(e)).collect())
    }

    /// Everything that counts as unused when not used for `days`.
    pub async fn cleanup_scan(self: &Arc<Self>, days: i64) -> Result<Value> {
        if !(1..=3650).contains(&days) {
            bail!("Choose how long something must go unused: 1 day to 10 years.");
        }
        let s = self.settings()?;
        let payload = json!({ "settings": runner::settings_payload(&s, None, false), "engines_dir": self.paths.engines() });
        let browsers = runner::oneshot(&s, &self.paths.engines(), "cleanup_browsers", payload, &self.paths.root).await;
        let core = self.clone();
        let mut items = tokio::task::spawn_blocking(move || core.scan_store(days)).await??;
        match browsers {
            Ok(found) => {
                let used: HashSet<String> = self.list()?.into_iter().map(|p| p.fields.engine).collect();
                let mut b: Vec<Item> = found
                    .as_object()
                    .into_iter()
                    .flatten()
                    .filter(|(engine, _)| !used.contains(*engine))
                    .map(|(engine, bytes)| Item {
                        kind: Kind::Browser,
                        id: engine.clone(),
                        name: browser_name(engine).into(),
                        why: "No profile uses it".into(),
                        bytes: bytes.as_u64(),
                    })
                    .collect();
                b.sort_by(|x, y| x.name.cmp(&y.name));
                b.extend(items);
                items = b;
                Ok(json!({ "items": items }))
            }
            Err(e) => Ok(json!({ "items": items, "browsers_error": format!("{e:#}") })),
        }
    }

    /// In use now, or still to have its turn in a run going on (a run in groups can wait for days).
    fn in_use_or_queued(&self, id: &str) -> bool {
        self.in_use_now(id) || self.active.lock().unwrap().values().any(|r| r.items.iter().any(|i| i.profile_id == id && !i.status.finished()))
    }

    fn scan_store(&self, days: i64) -> Result<Vec<Item>> {
        let profiles = self.list()?;
        let busy: HashSet<String> = profiles.iter().filter(|p| self.in_use_or_queued(&p.id)).map(|p| p.id.clone()).collect();
        let warmups = self.with_db(warmup::list)?;
        let schedules = self.schedules()?;
        let plans = self.plans()?;
        let flows = self.flows()?;
        let last_runs = self.with_db(|c| {
            let mut st = c.prepare("SELECT flow_id, started_at FROM runs")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            let mut out: HashMap<String, DateTime<Utc>> = HashMap::new();
            for (flow, at) in rows.flatten() {
                if let Some(t) = when(Some(at.as_str())) {
                    let e = out.entry(flow).or_insert(t);
                    *e = (*e).max(t);
                }
            }
            Ok(out)
        })?;
        let running_flows: HashSet<String> = self.active.lock().unwrap().values().map(|r| r.flow_id.clone()).collect();
        let pool = self.proxy_pool()?;
        let groups = self.groups()?;
        let extensions = self.extensions()?;
        let count = |sql: &str| -> Result<HashMap<String, usize>> {
            self.with_db(|c| {
                let mut st = c.prepare(sql)?;
                let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as usize)))?;
                Ok(rows.flatten().collect())
            })
        };
        let accounts = count("SELECT profile_id, COUNT(*) FROM accounts GROUP BY profile_id")?;
        let logins = count("SELECT profile_id, COUNT(*) FROM logins GROUP BY profile_id")?;
        let w = World {
            now: Utc::now(), days, profiles: &profiles, busy: &busy, warmups: &warmups, schedules: &schedules, plans: &plans,
            flows: &flows, last_runs: &last_runs, running_flows: &running_flows, pool: &pool, groups: &groups,
            extensions: &extensions, accounts: &accounts, logins: &logins,
        };

        let mut items = Vec::new();
        // Each profile's browser cache, biggest first: the browser makes it again as it goes.
        let mut caches = Vec::new();
        for p in profiles.iter().filter(|p| !busy.contains(&p.id)) {
            let Ok((udd, cache, state)) = self.dirs(p) else { continue };
            let dirs = ProfileDirs { udd: &udd, cache: cache.as_deref(), state: &state, firefox: p.fields.engine == profiles::ENGINE_FIREFOX };
            let bytes: u64 = clear::targets(&dirs, &[Category::Cache]).unwrap_or_default().iter().map(|t| size_of(t)).sum();
            if bytes >= SMALL_CACHE {
                let last = when(p.last_launched_at.as_deref()).max(when(p.last_run_at.as_deref()));
                let why = last.map(|t| format!("Last used {}", ago(w.now, t))).unwrap_or_else(|| "Never opened".into());
                caches.push(Item { kind: Kind::Cache, id: p.id.clone(), name: p.fields.name.clone(), why, bytes: Some(bytes) });
            }
        }
        caches.sort_by_key(|c| std::cmp::Reverse(c.bytes));
        items.extend(caches);
        for mut item in w.profiles() {
            if let Some(p) = profiles.iter().find(|p| p.id == item.id) {
                if let Ok((udd, cache, state)) = self.dirs(p) {
                    item.bytes = Some(size_of(&udd) + cache.as_deref().map(size_of).unwrap_or(0) + size_of(&state));
                }
            }
            items.push(item);
        }
        items.extend(w.flows());
        items.extend(w.schedules());
        items.extend(w.proxies());
        for mut item in w.extensions() {
            if let Some(e) = extensions.iter().find(|e| e.id == item.id) {
                item.bytes = Some(size_of(Path::new(&e.path)));
            }
            items.push(item);
        }
        items.extend(w.groups());
        items.extend(self.leftovers(&profiles)?);
        Ok(items)
    }

    /// The three places a profile keeps files, for a folder name.
    fn leftover_places(&self, name: &str) -> Vec<PathBuf> {
        let udd = self.paths.profile_dir(name);
        let mut out = vec![self.paths.state_dir(name)];
        out.extend(self.paths.cache_dir_for(&udd));
        out.insert(0, udd);
        out
    }

    /// Folders of profiles that are no longer in Masq, and a CloakBrowser download that broke off.
    fn leftovers(&self, profiles: &[Profile]) -> Result<Vec<Item>> {
        let known: HashSet<String> = profiles
            .iter()
            .flat_map(|p| [p.id.clone(), Path::new(&p.user_data_dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()])
            .collect();
        let mut names: Vec<String> = Vec::new();
        let mut roots = vec![self.paths.profiles.clone(), self.paths.state.clone()];
        roots.extend(self.paths.cache_dir_for(&self.paths.profile_dir("x")).and_then(|c| c.parent().map(Path::to_path_buf)));
        for (i, root) in roots.iter().enumerate() {
            let Ok(entries) = std::fs::read_dir(root) else { continue };
            for e in entries.flatten() {
                let Some(name) = e.file_name().to_str().map(String::from) else { continue };
                // The state folder also holds phones/, cloud/ and logs: only a profile's id there is a profile's.
                if i == 1 && uuid::Uuid::parse_str(&name).is_err() {
                    continue;
                }
                if plain_name(&name) && !known.contains(&name) && e.file_type().is_ok_and(|t| t.is_dir()) && !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        let mut out = Vec::new();
        for name in names {
            let places: Vec<PathBuf> = self.leftover_places(&name).into_iter().filter(|p| p.exists()).collect();
            if places.iter().any(|p| fresh(p)) {
                continue;
            }
            let bytes = places.iter().map(|p| size_of(p)).sum();
            let short: String = name.chars().take(8).collect();
            out.push(Item {
                kind: Kind::Leftover,
                id: format!("{LEFTOVER_PROFILE}{name}"),
                name: format!("Files of a deleted profile ({short})"),
                why: "No profile in Masq has these files".into(),
                bytes: Some(bytes),
            });
        }
        let spool = self.paths.engines().join(CLOAK_SPOOL);
        if spool.is_dir() && !fresh(&spool) {
            out.push(Item {
                kind: Kind::Leftover,
                id: LEFTOVER_DOWNLOAD.into(),
                name: "Unfinished CloakBrowser download".into(),
                why: "Left by a download that stopped".into(),
                bytes: Some(size_of(&spool)),
            });
        }
        Ok(out)
    }

    /// Deletes what the person ticked, each on its own: one that can't go now doesn't keep the others.
    pub async fn cleanup_delete(self: &Arc<Self>, picks: Vec<Pick>) -> Result<Cleaned> {
        if self.quitting() {
            bail!("Masq is closing.");
        }
        if self.restore.running() || self.restore.backing_up() {
            bail!("A backup or a restore is going on. Clean up once it is done.");
        }
        let mut out = Cleaned::default();
        // Caches before profiles (a profile ticked too takes its cache with it), browsers last.
        let order = [Kind::Cache, Kind::Profile, Kind::Leftover, Kind::Flow, Kind::Schedule, Kind::Proxy, Kind::Extension, Kind::Group, Kind::Browser];
        let mut changed: HashSet<Kind> = HashSet::new();
        for kind in order {
            for pick in picks.iter().filter(|p| p.kind == kind) {
                match self.delete_pick(pick).await {
                    Ok((freed, trashed)) => {
                        out.deleted += 1;
                        out.freed += freed;
                        out.trashed += trashed;
                        changed.insert(kind);
                    }
                    Err(e) => out.failed.push(format!("{e:#}")),
                }
            }
        }
        if changed.contains(&Kind::Group) || changed.contains(&Kind::Profile) {
            (self.notify)("profiles-changed", Value::Null);
        }
        Ok(out)
    }

    /// Answers the bytes deleted for good and those moved to the Trash.
    async fn delete_pick(self: &Arc<Self>, pick: &Pick) -> Result<(u64, u64)> {
        let id = pick.id.as_str();
        match pick.kind {
            Kind::Cache => {
                let p = self.get(id)?;
                let (udd, cache, state) = self.dirs(&p)?;
                let dirs = ProfileDirs { udd: &udd, cache: cache.as_deref(), state: &state, firefox: p.fields.engine == profiles::ENGINE_FIREFOX };
                let bytes: u64 = clear::targets(&dirs, &[Category::Cache])?.iter().map(|t| size_of(t)).sum();
                self.clear_data(id, &[Category::Cache]).await.map_err(|e| anyhow!("{}'s cache: {e:#}", p.fields.name))?;
                Ok((bytes, 0))
            }
            Kind::Profile => {
                let p = self.get(id)?;
                if self.in_use_or_queued(id) {
                    bail!("{} is open or busy now, so it was kept.", p.fields.name);
                }
                let (udd, cache, state) = self.dirs(&p)?;
                let bytes = size_of(&udd) + cache.as_deref().map(size_of).unwrap_or(0) + size_of(&state);
                self.delete(&[id.to_string()]).await?;
                Ok((0, bytes))
            }
            Kind::Leftover if id == LEFTOVER_DOWNLOAD => {
                let spool = self.paths.engines().join(CLOAK_SPOOL);
                let bytes = size_of(&spool);
                std::fs::remove_dir_all(&spool).map_err(|e| anyhow!("Couldn't delete the unfinished CloakBrowser download: {e}"))?;
                Ok((bytes, 0))
            }
            Kind::Leftover => {
                let name = id.strip_prefix(LEFTOVER_PROFILE).filter(|n| plain_name(n)).ok_or_else(|| anyhow!("That isn't a leftover Clean up knows."))?;
                if self.list()?.iter().any(|p| p.id == name || Path::new(&p.user_data_dir).file_name().is_some_and(|n| n == name)) {
                    bail!("These files belong to a profile again, so they were kept.");
                }
                let places: Vec<PathBuf> = self.leftover_places(name).into_iter().filter(|p| p.exists()).collect();
                let bytes = places.iter().map(|p| size_of(p)).sum();
                if !places.is_empty() {
                    trash::delete_all(&places).map_err(|e| anyhow!("Couldn't move a deleted profile's files to the Trash: {e}"))?;
                }
                Ok((0, bytes))
            }
            Kind::Flow => {
                self.delete_flow(id)?;
                Ok((0, 0))
            }
            Kind::Schedule => {
                self.delete_schedule(id)?;
                Ok((0, 0))
            }
            Kind::Proxy => {
                if self.proxy_pool()?.iter().any(|e| e.proxy.id == id && !e.used_by.is_empty()) {
                    bail!("A profile uses that proxy now, so it was kept.");
                }
                self.proxies_delete(&[id.to_string()])?;
                Ok((0, 0))
            }
            Kind::Extension => {
                let bytes = self.extensions()?.iter().find(|e| e.id == id).map(|e| size_of(Path::new(&e.path))).unwrap_or(0);
                self.extension_remove(id)?;
                (self.notify)("extensions-changed", Value::Null);
                Ok((bytes, 0))
            }
            Kind::Group => {
                self.delete_group(id)?;
                Ok((0, 0))
            }
            Kind::Browser => self.remove_browser(id).await,
        }
    }

    async fn remove_browser(&self, engine: &str) -> Result<(u64, u64)> {
        let name = browser_name(engine);
        if ![profiles::ENGINE_CHROMIUM, profiles::ENGINE_FIREFOX, profiles::ENGINE_CLOAK, profiles::ENGINE_CLEARCOTE].contains(&engine) {
            bail!("Unknown browser");
        }
        if self.list()?.iter().any(|p| p.fields.engine == engine) {
            bail!("A profile uses {name} now, so it was kept.");
        }
        if self.browser_updates().is_none() {
            bail!("Masq is still checking for browser updates. Delete {name} once that is done, in a minute or two.");
        }
        let s = self.settings()?;
        let payload = json!({ "settings": runner::settings_payload(&s, None, false), "engines_dir": self.paths.engines(), "engine": engine });
        let v = runner::oneshot_within(&s, &self.paths.engines(), "cleanup_remove_browser", payload, &self.paths.root, runner::INSTALL_TIMEOUT)
            .await
            .map_err(|e| anyhow!("{name}: {e:#}"))?;
        self.with_db(|c| set_removed(c, engine, true))?;
        let freed = v["freed"].as_u64().unwrap_or(0);
        if v["kept"].as_array().is_some_and(|k| !k.is_empty()) {
            bail!("A browser that is still running uses part of {name}. Close it and clean up again.");
        }
        Ok((freed, 0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automation::Rule;
    use crate::plans::Stage;
    use crate::profiles::ProfileFields;
    use crate::proxies::{Check, PoolProxy};

    fn day(n: i64) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-12-16T12:00:00Z").unwrap().with_timezone(&Utc) - Duration::days(n)
    }

    fn profile(id: &str, made: i64, opened: Option<i64>) -> Profile {
        Profile {
            id: id.into(),
            user_data_dir: format!("/p/{id}"),
            created_at: day(made).to_rfc3339(),
            updated_at: day(made).to_rfc3339(),
            last_launched_at: opened.map(|d| day(d).to_rfc3339()),
            last_run_at: None,
            last_run_name: None,
            fields: ProfileFields { name: id.to_uppercase(), ..Default::default() },
        }
    }

    struct Store {
        profiles: Vec<Profile>,
        busy: HashSet<String>,
        warmups: Vec<Warmup>,
        schedules: Vec<Schedule>,
        plans: Vec<Plan>,
        flows: Vec<Value>,
        last_runs: HashMap<String, DateTime<Utc>>,
        running: HashSet<String>,
        pool: Vec<PoolEntry>,
        groups: Vec<Group>,
        extensions: Vec<Extension>,
        accounts: HashMap<String, usize>,
        logins: HashMap<String, usize>,
    }

    impl Store {
        fn new() -> Self {
            Store {
                profiles: vec![], busy: HashSet::new(), warmups: vec![], schedules: vec![], plans: vec![], flows: vec![],
                last_runs: HashMap::new(), running: HashSet::new(), pool: vec![], groups: vec![], extensions: vec![],
                accounts: HashMap::new(), logins: HashMap::new(),
            }
        }

        fn world(&self) -> World<'_> {
            World {
                now: day(0), days: 30, profiles: &self.profiles, busy: &self.busy, warmups: &self.warmups, schedules: &self.schedules,
                plans: &self.plans, flows: &self.flows, last_runs: &self.last_runs, running_flows: &self.running, pool: &self.pool,
                groups: &self.groups, extensions: &self.extensions, accounts: &self.accounts, logins: &self.logins,
            }
        }
    }

    fn ids(items: &[Item]) -> Vec<&str> {
        items.iter().map(|i| i.id.as_str()).collect()
    }

    #[test]
    fn a_profile_is_unused_once_nothing_opened_it_for_the_time_chosen() {
        let mut s = Store::new();
        s.profiles = vec![profile("old", 90, Some(45)), profile("recent", 90, Some(3)), profile("new", 5, None), profile("never", 60, None),
                          profile("open", 90, Some(45)), profile("scheduled", 90, Some(45)), profile("planned", 90, Some(45))];
        s.busy.insert("open".into());
        s.schedules.push(Schedule { profile_ids: vec!["scheduled".into()], ..Default::default() });
        s.plans.push(Plan { stages: vec![Stage { profile_ids: vec!["planned".into()], ..serde_json::from_value(json!({})).unwrap() }], ..serde_json::from_value(json!({})).unwrap() });
        s.accounts.insert("old".into(), 2);
        s.logins.insert("old".into(), 1);
        let got = s.world().profiles();
        assert_eq!(ids(&got), ["old", "never"]);
        assert_eq!(got[0].why, "Last used 45 days ago, has 2 saved accounts and 1 saved login");
        assert_eq!(got[1].why, "Never opened, made 2 months ago");
    }

    #[test]
    fn a_profile_warming_up_is_in_use_even_when_paused() {
        let mut s = Store::new();
        s.profiles = vec![profile("warm", 90, Some(45))];
        let mut w: Warmup = serde_json::from_value(json!({
            "profile_id": "warm", "state": "paused", "days": 14, "created_at": day(40), "timezone": "", "locale": "", "lang": "", "country": "",
            "persona": null, "sessions": []
        })).unwrap();
        s.warmups.push(w.clone());
        assert!(s.world().profiles().is_empty());
        w.state = warmup::State::Done;
        s.warmups = vec![w];
        assert_eq!(ids(&s.world().profiles()), ["warm"]);
    }

    #[test]
    fn a_flow_something_starts_is_kept() {
        let mut s = Store::new();
        let flow = |id: &str, changed: i64, steps: Value| json!({ "id": id, "name": id, "updated_at": day(changed), "steps": steps });
        s.flows = vec![
            flow("idle", 50, json!([])),
            flow("ran", 50, json!([])),
            flow("fresh", 2, json!([])),
            flow("scheduled", 50, json!([])),
            flow("staged", 50, json!([])),
            flow("caller", 1, json!([{ "type": "if", "p": {}, "then": [{ "type": "call", "p": { "flow": "callee" } }] }])),
            flow("callee", 50, json!([])),
            flow("running", 50, json!([])),
        ];
        s.last_runs.insert("ran".into(), day(2));
        s.last_runs.insert("idle".into(), day(40));
        s.schedules.push(Schedule { flow_id: "scheduled".into(), ..Default::default() });
        s.plans.push(Plan { stages: vec![serde_json::from_value(json!({ "flow_id": "staged" })).unwrap()], ..serde_json::from_value(json!({})).unwrap() });
        s.running.insert("running".into());
        let got = s.world().flows();
        assert_eq!(ids(&got), ["idle"]);
        assert_eq!(got[0].why, "Last run 40 days ago");
    }

    #[test]
    fn schedules_that_wont_run_again() {
        let mut s = Store::new();
        s.profiles = vec![profile("p", 1, None)];
        s.flows = vec![json!({ "id": "f", "name": "Daily check" })];
        let every = Rule::Every { minutes: 60 };
        let sched = |id: &str| Schedule { id: id.into(), flow_id: "f".into(), profile_ids: vec!["p".into()], rule: every.clone(), next: Some(day(-1)), enabled: true, ..Default::default() };
        s.schedules = vec![
            sched("fine"),
            Schedule { flow_id: "gone".into(), ..sched("no-flow") },
            Schedule { profile_ids: vec!["deleted".into()], ..sched("no-profiles") },
            Schedule { rule: Rule::Once { at: day(3) }, next: None, last_run: Some(day(3)), ..sched("past") },
            Schedule { enabled: false, last_run: Some(day(40)), ..sched("off") },
            Schedule { enabled: false, last_run: Some(day(2)), ..sched("off-recently") },
            Schedule { rule: Rule::Once { at: day(-5) }, next: None, enabled: false, ..sched("off-before-its-time") },
        ];
        let got = s.world().schedules();
        assert_eq!(ids(&got), ["no-flow", "no-profiles", "past", "off", "off-before-its-time"]);
        assert_eq!(got[4].why, "Turned off, never ran", "its time is still to come");
        assert_eq!(got[2].why, "Ran once 3 days ago, nothing left to run");
        assert_eq!(got[3].name, "Schedule for Daily check");
    }

    fn pool(id: &str, added: i64, ok: Option<bool>) -> PoolEntry {
        PoolEntry {
            proxy: PoolProxy {
                id: id.into(),
                address: format!("http://{id}.example:8000"),
                created_at: day(added).to_rfc3339(),
                check: ok.map(|ok| serde_json::from_value::<Check>(json!({ "at": day(added), "ok": ok })).unwrap()),
                ..Default::default()
            },
            used_by: vec![],
        }
    }

    #[test]
    fn proxies_on_no_profile_that_failed_or_sat_unused() {
        let mut s = Store::new();
        s.pool = vec![pool("dead", 1, Some(false)), pool("old", 40, Some(true)), pool("new", 2, Some(true)), pool("used", 40, Some(false)),
                      pool("named", 40, Some(false)), pool("phone", 40, Some(false))];
        s.pool[3].used_by = vec!["p".into()];
        s.pool[5].proxy.phone_id = "m1".into();
        s.flows = vec![json!({ "id": "f", "steps": [{ "type": "set_proxy", "p": { "use": "pool", "proxy": "named" } }] })];
        let got = s.world().proxies();
        assert_eq!(ids(&got), ["dead", "old"]);
        assert_eq!(got[0].why, "On no profile, its last check failed");
        // A flow that picks a free proxy at random needs the spare ones: only the dead go.
        s.flows.push(json!({ "id": "g", "steps": [{ "type": "set_proxy", "p": {} }] }));
        assert_eq!(ids(&s.world().proxies()), ["dead"]);
    }

    #[test]
    fn extensions_and_groups_nothing_uses() {
        let mut s = Store::new();
        let mut p = profile("p", 1, None);
        p.fields.extension_paths = vec!["/ext/a".into()];
        p.fields.group_id = Some("g1".into());
        s.profiles = vec![p];
        s.extensions = ["a", "b"].iter().map(|id| Extension { id: (*id).into(), name: id.to_uppercase(), version: "1".into(), path: format!("/ext/{id}"), newer: None }).collect();
        s.groups = ["g1", "g2"].iter().map(|id| Group { id: (*id).into(), name: (*id).into(), color: "blue".into() }).collect();
        assert_eq!(ids(&s.world().extensions()), ["b"]);
        assert_eq!(ids(&s.world().groups()), ["g2"]);
    }

    #[test]
    fn ages_read_as_people_say_them() {
        assert_eq!(ago(day(0), day(0)), "today");
        assert_eq!(ago(day(0), day(1)), "yesterday");
        assert_eq!(ago(day(0), day(59)), "59 days ago");
        assert_eq!(ago(day(0), day(95)), "3 months ago");
        assert_eq!(ago(day(0), day(800)), "2 years ago");
    }

    #[test]
    fn a_removed_browser_is_remembered_and_forgotten_again() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").unwrap();
        assert!(removed_browsers(&conn).unwrap().is_empty());
        set_removed(&conn, "aliasmode-firefox", true).unwrap();
        set_removed(&conn, "cloak", true).unwrap();
        set_removed(&conn, "cloak", true).unwrap();
        assert_eq!(removed_browsers(&conn).unwrap(), ["aliasmode-firefox", "cloak"]);
        set_removed(&conn, "aliasmode-firefox", false).unwrap();
        assert_eq!(removed_browsers(&conn).unwrap(), ["cloak"]);
    }

    fn aged(path: &Path) {
        let two_hours_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
        // Windows opens a folder only with backup semantics, and setting its time needs the write-attributes right.
        let mut open = std::fs::OpenOptions::new();
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            open.access_mode(0x0100).custom_flags(0x0200_0000); // FILE_WRITE_ATTRIBUTES, FILE_FLAG_BACKUP_SEMANTICS
        }
        #[cfg(not(windows))]
        open.read(true);
        open.open(path).unwrap().set_modified(two_hours_ago).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_real_store_finds_caches_and_leftovers_and_clears_a_cache() {
        use crate::paths::Paths;
        use crate::runner::StatusInfo;
        let t = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(t.path().join("data"), t.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let p = core.create(ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        let (udd, cache, _) = core.dirs(&p).unwrap();
        let cache = cache.unwrap();
        std::fs::create_dir_all(udd.join("Default/Cache")).unwrap();
        std::fs::write(udd.join("Default/Cache/data_1"), vec![0u8; 1_500_000]).unwrap();
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::write(cache.join("f_0001"), vec![0u8; 600_000]).unwrap();
        std::fs::write(udd.join("Default/Cookies"), b"keep").unwrap();
        // A profile deleted long ago left its folder; one just made (a restore going on) is not a leftover yet.
        let gone = core.paths.profile_dir("0b6d3c1e-0000-4000-8000-000000000001");
        std::fs::create_dir_all(&gone).unwrap();
        std::fs::write(gone.join("Preferences"), vec![0u8; 2000]).unwrap();
        aged(&gone);
        std::fs::create_dir_all(core.paths.profile_dir("restoring-now")).unwrap();

        let scan = core.cleanup_scan(30).await.unwrap();
        let items: Vec<Value> = serde_json::from_value(scan["items"].clone()).unwrap();
        let cache_item = items.iter().find(|i| i["kind"] == "cache").expect("the cache is offered");
        assert_eq!((cache_item["id"].as_str(), cache_item["bytes"].as_u64()), (Some(p.id.as_str()), Some(2_100_000)));
        let left: Vec<&str> = items.iter().filter(|i| i["kind"] == "leftover").filter_map(|i| i["id"].as_str()).collect();
        assert_eq!(left, ["profile:0b6d3c1e-0000-4000-8000-000000000001"]);
        assert!(!items.iter().any(|i| i["kind"] == "profile"), "a profile made today isn't unused");

        let done = core.cleanup_delete(vec![Pick { kind: Kind::Cache, id: p.id.clone() }, Pick { kind: Kind::Browser, id: "aliasmode-firefox".into() }])
            .await
            .unwrap();
        assert_eq!((done.deleted, done.freed, done.trashed), (1, 2_100_000, 0));
        assert!(done.failed[0].contains("still checking for browser updates"), "{:?}", done.failed);
        assert!(!udd.join("Default/Cache").exists() && !cache.exists() && udd.join("Default/Cookies").exists(), "sign-ins stay");
        assert!(core.with_db(removed_browsers).unwrap().is_empty());
    }

    /// A run in groups can take days: a profile still to have its turn is in use, though nothing is open in it yet.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_profile_waiting_its_turn_in_a_run_is_kept() {
        use crate::automation::{ItemStatus, RunItem};
        use crate::paths::Paths;
        use crate::runner::StatusInfo;
        let t = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(t.path().join("data"), t.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mk = |name: &str| core.create(ProfileFields { name: name.into(), ..Default::default() }).unwrap().id;
        let (waiting, done) = (mk("Waiting"), mk("Done"));
        core.with_db(|c| Ok(c.execute("UPDATE profiles SET created_at = '2026-01-01T00:00:00+00:00'", [])?)).unwrap();
        let mut items = vec![RunItem::new(&waiting, "Waiting"), RunItem::new(&done, "Done")];
        items[1].status = ItemStatus::Ok;
        let run = serde_json::from_value(json!({ "id": "r", "flow_id": "f", "flow_name": "F", "trigger": "manual", "started_at": Utc::now(), "concurrency": 1,
                                                 "status": "running", "items": items, "flow": {} })).unwrap();
        core.active.lock().unwrap().insert("r".into(), run);
        let offered = core.scan_store(30).unwrap();
        let offered: Vec<&str> = offered.iter().filter(|i| i.kind == Kind::Profile).map(|i| i.id.as_str()).collect();
        assert_eq!(offered, [done.as_str()]);
        let got = core.cleanup_delete(vec![Pick { kind: Kind::Profile, id: waiting.clone() }]).await.unwrap();
        assert!(got.deleted == 0 && got.failed[0].contains("so it was kept"), "{:?}", got.failed);
        assert!(core.get(&waiting).is_ok());
    }

    #[test]
    fn steps_are_found_however_deep() {
        let flow = json!({ "steps": [{ "type": "loop", "p": {}, "steps": [{ "type": "define", "steps": [{ "type": "call", "p": { "flow": "x" } }] }] }] });
        let mut seen = vec![];
        steps_of(&flow, "call", &mut |p| seen.push(p["flow"].clone()));
        assert_eq!(seen, [json!("x")]);
    }
}
