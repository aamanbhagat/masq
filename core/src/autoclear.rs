//! "Delete the cache when a profile closes" (Settings → Browsers). When a profile's browser closes, its disk cache
//! (the same files as Clear history & data → Cache: pictures, scripts, compiled shaders) is deleted. Cookies,
//! sign-ins, history and everything else stay.
//!
//! A cache that couldn't be deleted when its browser closed (Masq quit with it open, or crashed) is deleted when
//! Masq next starts. A launch that comes while a cache is being deleted waits for it, rather than failing, and so does
//! whatever else needs the profile's folder to itself (deleting it, clearing its data, a backup, a cookie read).
use crate::clear::{self, Category, ProfileDirs};
use crate::core::{Core, Launching};
use crate::profiles;
use anyhow::Result;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// After the browser has gone, a moment for its helper processes to end and stop writing to the cache.
const SETTLE: Duration = Duration::from_secs(2);
/// Between tries while something else holds the profile's folder (a backup, a cookie read, a Google check).
const RETRY_EVERY: Duration = Duration::from_secs(3);
const TRIES: u32 = 40;
/// The longest a launch waits for a cache being deleted.
const LAUNCH_WAIT: Duration = Duration::from_secs(120);

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    /// Deleted (or there was none): how many folders and files went.
    Cleared(usize),
    /// Open again, or no longer a profile: nothing to do.
    Skipped,
    /// Something else is using its folder right now.
    Busy,
}

/// Takes the profile's place in `clearing` until dropped.
struct Clearing<'a>(&'a Core, &'a str);

impl Drop for Clearing<'_> {
    fn drop(&mut self) {
        self.0.clearing.lock().unwrap().remove(self.1);
    }
}

impl Core {
    fn clear_on_close(&self) -> bool {
        self.settings().is_ok_and(|s| s.clear_cache_on_close)
    }

    /// Deletes a closed profile's cache now, if nothing is using its folder.
    pub(crate) fn clear_cache_now(&self, id: &str) -> Result<Outcome> {
        // Marked before the hold is taken: a launch that finds the hold taken waits while this mark is there. Marked
        // already, another delete is at it, and the mark is that one's to take away.
        if !self.clearing.lock().unwrap().insert(id.to_string()) {
            return Ok(Outcome::Busy);
        }
        let _mark = Clearing(self, id);
        let Ok(_idle) = self.begin_launch(id, "") else { return Ok(Outcome::Busy) };
        if self.sup.is_active(id) {
            return Ok(Outcome::Skipped);
        }
        let Ok(p) = self.get(id) else { return Ok(Outcome::Skipped) }; // deleted meanwhile
        let (udd, cache, state) = self.dirs(&p)?;
        let dirs = ProfileDirs { udd: &udd, cache: cache.as_deref(), state: &state, firefox: p.fields.engine == profiles::ENGINE_FIREFOX };
        Ok(Outcome::Cleared(clear::clear(&dirs, &[Category::Cache])?.len()))
    }

    /// A profile's browser closed: its cache is deleted, when the setting is on.
    pub(crate) async fn closed(self: Arc<Self>, id: String) {
        if !self.clear_on_close() {
            return;
        }
        tokio::time::sleep(SETTLE).await;
        for _ in 0..TRIES {
            // Quitting: the browsers are closing, and Masq may end part-way through a delete. The next start does it.
            if self.quitting() || !self.clear_on_close() {
                return;
            }
            let core = self.clone();
            let who = id.clone();
            match tokio::task::spawn_blocking(move || core.clear_cache_now(&who)).await {
                Ok(Ok(Outcome::Busy)) => tokio::time::sleep(RETRY_EVERY).await,
                Ok(Ok(_)) => return,
                Ok(Err(e)) => {
                    // A file still held open by a browser process that is ending: once more after a moment.
                    eprintln!("Couldn't delete the cache of profile {id}: {e:#}");
                    tokio::time::sleep(RETRY_EVERY).await;
                }
                Err(_) => return,
            }
        }
    }

    /// At start: caches left by profiles that were open when Masq last quit or crashed.
    pub(crate) async fn clear_left_caches(self: Arc<Self>) {
        if !self.clear_on_close() {
            return;
        }
        let ids: Vec<String> = self.list().unwrap_or_default().into_iter().map(|p| p.id).collect();
        for id in ids {
            if self.quitting() {
                return;
            }
            let core = self.clone();
            if let Ok(Err(e)) = tokio::task::spawn_blocking(move || core.clear_cache_now(&id).map_err(|e| (id, e))).await {
                eprintln!("Couldn't delete the cache of profile {}: {:#}", e.0, e.1);
            }
        }
    }

    /// `begin_launch` for a browser about to open (or a delete, a cookie read): while the profile's cache is being
    /// deleted, it waits for that.
    pub(crate) async fn hold_for_launch<'a>(&'a self, id: &'a str, taken: &str) -> Result<Launching<'a>> {
        let deadline = Instant::now() + LAUNCH_WAIT;
        loop {
            if let Some(held) = self.try_hold(id, taken, deadline) {
                return held;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// The same on a thread that may block (a backup).
    pub(crate) fn hold_blocking<'a>(&'a self, id: &'a str, taken: &str) -> Result<Launching<'a>> {
        let deadline = Instant::now() + LAUNCH_WAIT;
        loop {
            if let Some(held) = self.try_hold(id, taken, deadline) {
                return held;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// One try for `hold_for_launch`: None when it should wait and try again.
    fn try_hold<'a>(&'a self, id: &'a str, taken: &str, deadline: Instant) -> Option<Result<Launching<'a>>> {
        // Looked at before the hold is tried as well: the delete may end, mark and all, right after the try.
        let clearing = || self.clearing.lock().unwrap().contains(id);
        let before = clearing();
        match self.begin_launch(id, taken) {
            Err(_) if (before || clearing()) && Instant::now() < deadline => None,
            held => Some(held),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::profiles::ProfileFields;
    use crate::runner::StatusInfo;
    use serde_json::Value;
    use std::fs;

    fn open_core() -> (tempfile::TempDir, Arc<Core>) {
        let t = tempfile::tempdir().unwrap();
        let paths = Paths::new(t.path().join("data"), t.path().join("cache"));
        let core = Core::open(paths, Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        (t, core)
    }

    fn touch(p: &std::path::Path) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"x").unwrap();
    }

    #[tokio::test]
    async fn closing_deletes_only_the_cache_when_on() {
        let (_t, core) = open_core();
        let p = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let (udd, cache, _) = core.dirs(&p).unwrap();
        let cached = udd.join("Default/Cache/Cache_Data/a");
        let kept = [udd.join("Default/Cookies"), udd.join("Default/History"), udd.join("Local State")];
        touch(&cached);
        kept.iter().for_each(|k| touch(k));
        if let Some(c) = &cache {
            touch(&c.join("Default/Cache/Cache_Data/b"));
        }

        // Off (the default): nothing is deleted.
        core.clone().closed(p.id.clone()).await;
        assert!(cached.exists());

        let mut s = core.settings().unwrap();
        s.clear_cache_on_close = true;
        core.save_settings(s).await.unwrap();
        core.clone().closed(p.id.clone()).await;
        assert!(!cached.exists() && !udd.join("Default/Cache").exists());
        assert!(cache.is_none_or(|c| !c.exists()));
        for k in &kept {
            assert!(k.exists(), "{} was kept", k.display());
        }
    }

    #[tokio::test]
    async fn busy_folder_waits_and_launch_waits_for_a_clear() {
        let (_t, core) = open_core();
        let p = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let (udd, _, _) = core.dirs(&p).unwrap();
        touch(&udd.join("Default/Cache/x"));
        {
            let _reading = core.begin_launch(&p.id, "x").unwrap(); // a cookie read, say
            assert_eq!(core.clear_cache_now(&p.id).unwrap(), Outcome::Busy);
            assert!(udd.join("Default/Cache/x").exists());
            assert!(core.clearing.lock().unwrap().is_empty(), "the mark goes with the try");
        }
        // While a cache is being deleted (marked and held), a launch's hold waits for it instead of failing.
        core.clearing.lock().unwrap().insert(p.id.clone());
        let held = core.begin_launch(&p.id, "x").unwrap();
        let c2 = core.clone();
        let id = p.id.clone();
        let waiting = tokio::spawn(async move { c2.hold_for_launch(&id, "already starting").await.map(|_| ()) });
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(!waiting.is_finished());
        drop(held);
        core.clearing.lock().unwrap().clear();
        waiting.await.unwrap().unwrap();
        // Without a delete going on, a taken hold is refused at once, as before.
        let _starting = core.begin_launch(&p.id, "x").unwrap();
        let e = core.hold_for_launch(&p.id, "already starting").await.err().unwrap();
        assert_eq!(e.to_string(), "already starting");
    }

    /// A second try at a profile's cache while the first is still deleting it leaves the first one's mark alone.
    #[tokio::test]
    async fn a_second_clear_of_one_profile_leaves_the_first_one_s_mark() {
        let (_t, core) = open_core();
        let p = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        core.clearing.lock().unwrap().insert(p.id.clone());
        let _held = core.begin_launch(&p.id, "x").unwrap();
        assert_eq!(core.clear_cache_now(&p.id).unwrap(), Outcome::Busy);
        assert!(core.clearing.lock().unwrap().contains(&p.id), "a launch still has to wait for the first");
    }

    /// Profiles closed and then deleted, cleared or backed up in one go: each waits for its cache to be deleted,
    /// and isn't refused as one that is starting.
    #[tokio::test(flavor = "multi_thread")]
    async fn deleting_clearing_and_backing_up_wait_for_a_clear() {
        let (t, core) = open_core();
        let p = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let file = t.path().join("a.masqbackup").display().to_string();
        let ids = serde_json::json!([p.id]);
        for (what, args) in [
            ("clear_data", serde_json::json!({ "ids": ids, "categories": ["history"] })),
            ("backup_profiles", serde_json::json!({ "ids": ids, "path": file, "password": "correct horse" })),
            ("backup_app", serde_json::json!({ "path": file, "password": "correct horse" })),
            ("delete_profiles", serde_json::json!({ "ids": ids })),
        ] {
            core.clearing.lock().unwrap().insert(p.id.clone());
            let held = core.begin_launch(&p.id, "x").unwrap();
            let c2 = core.clone();
            let going = tokio::spawn(async move { crate::rpc::dispatch(&c2, what, args).await });
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert!(!going.is_finished(), "{what}: {:?}", going.await.unwrap());
            drop(held);
            core.clearing.lock().unwrap().clear();
            going.await.unwrap().unwrap_or_else(|e| panic!("{what}: {e:#}"));
        }
        assert!(core.list().unwrap().is_empty());
    }

    /// The whole way: a browser closes through the supervisor (a stand-in runner that says it is ready, then closed
    /// when told to stop), and its cache goes by itself; a launch right after waits for the delete, then opens.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_closed_browser_loses_its_cache_and_can_open_again() {
        use std::os::unix::fs::PermissionsExt;
        let (t, core) = open_core();
        let fake = t.path().join("fake-runner.sh");
        fs::write(&fake, "#!/bin/sh\nread config\necho '{\"event\":\"ready\"}'\n\
            while read line; do case \"$line\" in *'\"stop\"'*) echo '{\"event\":\"closed\"}'; exit 0;; esac; done\n").unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
        let mut s = core.settings().unwrap();
        s.python_path = fake.display().to_string();
        s.clear_cache_on_close = true;
        core.save_settings(s).await.unwrap();
        let p = core.create(ProfileFields { name: "A".into(), engine: profiles::ENGINE_CHROMIUM.into(), ..Default::default() }).unwrap();
        let (udd, _, _) = core.dirs(&p).unwrap();

        core.start(&p.id).await.unwrap();
        let cached = udd.join("Default/Cache/Cache_Data/a");
        touch(&cached);
        touch(&udd.join("Default/Cookies"));
        core.sup.stop(&p.id).await.unwrap();
        assert!(cached.exists(), "not before the browser has settled");
        let deadline = Instant::now() + Duration::from_secs(15);
        while cached.exists() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!cached.exists(), "the cache went after the close");
        assert!(udd.join("Default/Cookies").exists());

        // Opened again, closed, and opened at once while a delete holds the folder: the launch waits, then opens.
        core.start(&p.id).await.unwrap();
        core.sup.stop(&p.id).await.unwrap();
        core.clearing.lock().unwrap().insert(p.id.clone());
        let held = core.begin_launch(&p.id, "x").unwrap();
        let c2 = core.clone();
        let id = p.id.clone();
        let opening = tokio::spawn(async move { c2.start(&id).await.map(|i| i.status) });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!opening.is_finished());
        drop(held);
        core.clearing.lock().unwrap().remove(&p.id);
        assert_eq!(opening.await.unwrap().unwrap(), crate::runner::Status::Running);
        core.sup.stop(&p.id).await.unwrap();
    }

    #[tokio::test]
    async fn left_caches_are_deleted_at_start_when_on() {
        let (_t, core) = open_core();
        let a = core.create(ProfileFields { name: "A".into(), ..Default::default() }).unwrap();
        let b = core.create(ProfileFields { name: "B".into(), ..Default::default() }).unwrap();
        let ca = core.dirs(&a).unwrap().0.join("GPUPersistentCache/x");
        let cb = core.dirs(&b).unwrap().0.join("Default/Code Cache/y");
        touch(&ca);
        touch(&cb);
        core.clone().clear_left_caches().await;
        assert!(ca.exists() && cb.exists(), "off: kept");
        let mut s = core.settings().unwrap();
        s.clear_cache_on_close = true;
        core.save_settings(s).await.unwrap();
        core.clone().clear_left_caches().await;
        // The sweep Masq started with may have taken one of them meanwhile, and be finishing it.
        for _ in 0..100 {
            if !ca.exists() && !cb.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!ca.exists() && !cb.exists());
    }
}
