//! "Clear history & data": maps user-facing categories to files inside a stopped profile.
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const SEED_FILE: &str = ".cloakbrowser-seed";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    History,
    Cookies,
    Cache,
    Passwords,
    Session,
    Everything,
}

/// SQLite side files Chromium keeps next to its databases.
const SUFFIXES: &[&str] = &["", "-journal", "-wal", "-shm"];

const HISTORY: &[&str] = &[
    "History", "Visited Links", "Top Sites", "Shortcuts", "Favicons", "Network Action Predictor",
];
const COOKIES: &[&str] = &[
    "Cookies", "Network/Cookies", "Extension Cookies", "Local Storage", "Session Storage", "IndexedDB",
    "Service Worker", "WebStorage", "File System", "blob_storage", "Shared Dictionary", "Trust Tokens",
    "Network/Trust Tokens", "DIPS", "MediaDeviceSalts",
];
pub(crate) const CACHE_DEFAULT: &[&str] = &["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"];
pub(crate) const CACHE_ROOT: &[&str] = &["GPUPersistentCache", "GraphiteDawnCache", "ShaderCache", "GrShaderCache"];
const PASSWORDS: &[&str] = &[
    "Login Data", "Login Data For Account", "Web Data", "Account Web Data", "Affiliation Database",
];
const STATE_SESSION: &[&str] = &["tabs.json", "preview.jpg"];

// Firefox keeps everything in the profile folder itself. History and bookmarks share places.sqlite.
const FF_HISTORY: &[&str] = &["places.sqlite", "favicons.sqlite"];
const FF_COOKIES: &[&str] = &["cookies.sqlite", "webappsstore.sqlite", "storage.sqlite", "storage"];
pub(crate) const FF_CACHE: &[&str] = &["cache2", "startupCache", "thumbnails", "shader-cache", "jumpListCache"];
const FF_PASSWORDS: &[&str] = &["logins.json", "logins-backup.json", "key4.db", "formhistory.sqlite", "autofill-profiles.json"];
const FF_SESSION: &[&str] = &["sessionstore.jsonlz4", "sessionstore-backups", "sessionCheckpoints.json"];

pub struct ProfileDirs<'a> {
    pub udd: &'a Path,
    pub cache: Option<&'a Path>,
    pub state: &'a Path,
    /// The folder holds an AliasMode Firefox profile rather than a Chromium one.
    pub firefox: bool,
}

fn push_db(out: &mut Vec<PathBuf>, dir: &Path, names: &[&str]) {
    for name in names {
        for s in SUFFIXES {
            out.push(dir.join(format!("{name}{s}")));
        }
    }
}

/// Every candidate path for the categories (existing or not).
pub fn targets(dirs: &ProfileDirs, cats: &[Category]) -> Result<Vec<PathBuf>> {
    let default = dirs.udd.join("Default");
    let mut out = Vec::new();
    for cat in cats {
        if matches!(cat, Category::Cookies | Category::Everything) {
            // Cookies a restore brought along, waiting for the next launch to be put back: cleared with the rest.
            out.push(dirs.state.join(crate::backup::CARRIED_COOKIES));
        }
        match cat {
            Category::Everything => {}
            _ if dirs.firefox => {
                let (names, state): (&[&str], &[&str]) = match cat {
                    Category::History => (FF_HISTORY, &[]),
                    Category::Cookies => (FF_COOKIES, &[]),
                    Category::Cache => (FF_CACHE, &[]),
                    Category::Passwords => (FF_PASSWORDS, &[]),
                    _ => (FF_SESSION, STATE_SESSION),
                };
                push_db(&mut out, dirs.udd, names);
                out.extend(state.iter().map(|n| dirs.state.join(n)));
                if *cat == Category::Cache {
                    out.extend(dirs.cache.map(Path::to_path_buf));
                }
                continue;
            }
            _ => {}
        }
        match cat {
            Category::History => push_db(&mut out, &default, HISTORY),
            Category::Cookies => push_db(&mut out, &default, COOKIES),
            Category::Cache => {
                out.extend(CACHE_DEFAULT.iter().map(|n| default.join(n)));
                out.extend(CACHE_ROOT.iter().map(|n| dirs.udd.join(n)));
                out.extend(dirs.cache.map(Path::to_path_buf));
            }
            Category::Passwords => push_db(&mut out, &default, PASSWORDS),
            Category::Session => {
                out.push(default.join("Sessions"));
                out.extend(STATE_SESSION.iter().map(|n| dirs.state.join(n)));
            }
            Category::Everything => {
                if dirs.udd.exists() {
                    for entry in std::fs::read_dir(dirs.udd)? {
                        let entry = entry?;
                        if entry.file_name() != SEED_FILE {
                            out.push(entry.path());
                        }
                    }
                }
                out.extend(dirs.cache.map(Path::to_path_buf));
                out.extend(STATE_SESSION.iter().map(|n| dirs.state.join(n)));
            }
        }
    }
    out.sort();
    out.dedup();
    Ok(out)
}

/// True if `p` is strictly inside `root`, or is the cache root itself.
fn contained(p: &Path, root: &Path) -> bool {
    p.starts_with(root) && p.components().all(|c| !matches!(c, std::path::Component::ParentDir))
}

/// Deletes the categories' files. Returns the paths that existed and were removed.
pub fn clear(dirs: &ProfileDirs, cats: &[Category]) -> Result<Vec<PathBuf>> {
    let mut removed = Vec::new();
    for path in targets(dirs, cats)? {
        let inside = (contained(&path, dirs.udd) && path != dirs.udd)
            || dirs.cache.is_some_and(|c| contained(&path, c))
            || (contained(&path, dirs.state) && path != dirs.state);
        if !inside {
            bail!("Refusing to delete {} (outside the profile)", path.display());
        }
        // symlink_metadata: never follow a link out of the profile.
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() {
            std::fs::remove_dir_all(&path)?;
        } else {
            std::fs::remove_file(&path)?;
        }
        removed.push(path);
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(p: &Path) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"x").unwrap();
    }

    struct Fx {
        _t: tempfile::TempDir,
        udd: PathBuf,
        cache: PathBuf,
        state: PathBuf,
    }

    fn fixture() -> Fx {
        let t = tempfile::tempdir().unwrap();
        let udd = t.path().join("profiles/p1");
        let cache = t.path().join("cache/profiles/p1");
        let state = t.path().join("state/p1");
        for f in ["Default/History", "Default/History-journal", "Default/Cookies", "Default/Login Data",
                  "Default/Preferences", "Default/Local Storage/leveldb/1.log", "Default/Sessions/s1",
                  "GPUPersistentCache/x", SEED_FILE, "Local State"] {
            touch(&udd.join(f));
        }
        touch(&cache.join("Default/Cache/Cache_Data/a"));
        touch(&state.join("tabs.json"));
        touch(&state.join("runner.log"));
        Fx { _t: t, udd, cache, state }
    }

    fn dirs(f: &Fx) -> ProfileDirs<'_> {
        ProfileDirs { udd: &f.udd, cache: Some(&f.cache), state: &f.state, firefox: false }
    }

    #[test]
    fn firefox_categories_use_firefox_files() {
        let f = fixture();
        for n in ["places.sqlite", "places.sqlite-wal", "cookies.sqlite", "storage/default/x", "logins.json", "key4.db", "prefs.js", "sessionstore.jsonlz4"] {
            touch(&f.udd.join(n));
        }
        let d = ProfileDirs { firefox: true, ..dirs(&f) };
        clear(&d, &[Category::History]).unwrap();
        assert!(!f.udd.join("places.sqlite").exists() && !f.udd.join("places.sqlite-wal").exists());
        assert!(f.udd.join("cookies.sqlite").exists() && f.udd.join("Default/History").exists(), "only Firefox history");
        clear(&d, &[Category::Cookies, Category::Passwords, Category::Session]).unwrap();
        for gone in ["cookies.sqlite", "storage", "logins.json", "key4.db", "sessionstore.jsonlz4"] {
            assert!(!f.udd.join(gone).exists(), "{gone}");
        }
        assert!(f.udd.join("prefs.js").exists());
        assert!(!f.state.join("tabs.json").exists());
    }

    #[test]
    fn history_only_keeps_logins() {
        let f = fixture();
        clear(&dirs(&f), &[Category::History]).unwrap();
        assert!(!f.udd.join("Default/History").exists());
        assert!(!f.udd.join("Default/History-journal").exists());
        assert!(f.udd.join("Default/Cookies").exists());
        assert!(f.udd.join("Default/Login Data").exists());
    }

    #[test]
    fn cookies_and_cache() {
        let f = fixture();
        touch(&f.state.join(crate::backup::CARRIED_COOKIES)); // cookies a backup carried, waiting for the next launch
        clear(&dirs(&f), &[Category::Cache]).unwrap();
        assert!(f.state.join(crate::backup::CARRIED_COOKIES).exists());
        clear(&dirs(&f), &[Category::Cookies, Category::Cache]).unwrap();
        assert!(!f.state.join(crate::backup::CARRIED_COOKIES).exists(), "cleared cookies must not come back at the next launch");
        assert!(!f.udd.join("Default/Cookies").exists());
        assert!(!f.udd.join("Default/Local Storage").exists());
        assert!(!f.udd.join("GPUPersistentCache").exists());
        assert!(!f.cache.exists());
        assert!(f.udd.join("Default/History").exists());
        assert!(f.udd.join("Default/Preferences").exists());
    }

    #[test]
    fn everything_keeps_seed_and_log() {
        let f = fixture();
        clear(&dirs(&f), &[Category::Everything]).unwrap();
        let left: Vec<_> = fs::read_dir(&f.udd).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, vec![std::ffi::OsString::from(SEED_FILE)]);
        assert!(!f.state.join("tabs.json").exists());
        assert!(f.state.join("runner.log").exists());
    }

    #[test]
    fn rejects_paths_outside_profile() {
        assert!(!contained(Path::new("/a/p1/../other"), Path::new("/a/p1")));
        assert!(contained(Path::new("/a/p1/Default"), Path::new("/a/p1")));
        assert!(!contained(Path::new("/a/p10"), Path::new("/a/p1")));
    }

    #[cfg(unix)] // makes a symlink
    #[cfg(unix)]
    #[test]
    fn does_not_follow_symlinks() {
        let f = fixture();
        let outside = f._t.path().join("outside");
        touch(&outside.join("keep"));
        std::os::unix::fs::symlink(&outside, f.udd.join("Default/IndexedDB")).unwrap();
        clear(&dirs(&f), &[Category::Cookies]).unwrap();
        assert!(outside.join("keep").exists());
        assert!(!f.udd.join("Default/IndexedDB").exists());
    }
}
