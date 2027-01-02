use std::path::{Path, PathBuf};

/// On-disk layout:
///   <data>/Masq/masq.db
///   <data>/Masq/profiles/<id>/   Chromium user-data-dir
///   <data>/Masq/state/<id>/      tabs.json, preview.jpg, runner.log, firefox.json
///   <data>/Masq/engines/         AliasMode Chromium and Firefox, downloaded on first use
///   <data>/Masq/extensions/      Chrome Web Store extensions any profile can load: <id>/ unpacked, <id>.json its entry
///   <data>/Masq/tools/           Managed helper binaries (cloudflared, Node.js 22) downloaded without Homebrew/sudo
///   <cache>/Masq/profiles/<id>/  Chromium's disk cache (macOS mirrors the udd path under ~/Library/Caches)
#[derive(Clone, Debug)]
pub struct Paths {
    pub root: PathBuf,
    pub profiles: PathBuf,
    pub state: PathBuf,
    data_base: PathBuf,
    cache_base: PathBuf,
}

impl Paths {
    pub fn new(data_base: PathBuf, cache_base: PathBuf) -> Self {
        let root = data_base.join("Masq");
        Paths { profiles: root.join("profiles"), state: root.join("state"), root, data_base, cache_base }
    }

    /// Uses an explicit root directory (keeping caches beside profiles so the folder is portable).
    pub fn at_root(root: PathBuf) -> anyhow::Result<Self> {
        if root.to_str().is_none() {
            anyhow::bail!("Masq can't use this data folder: its path has characters that aren't valid text ({}).", root.to_string_lossy());
        }
        Ok(Paths {
            profiles: root.join("profiles"),
            state: root.join("state"),
            data_base: root.clone(),
            cache_base: root.clone(),
            root,
        })
    }

    /// The local data folder, not the roaming one: on a Windows domain a roaming folder is copied to the server at
    /// every sign-out, browsers and all. (macOS and Linux have one data folder; it is the same as before there.)
    /// If `MASQ_DATA_DIR` is set, Masq stores all data directly inside that folder instead.
    pub fn system() -> anyhow::Result<Self> {
        if let Some(custom) = std::env::var_os("MASQ_DATA_DIR").filter(|v| !v.is_empty()) {
            return Self::at_root(PathBuf::from(custom));
        }
        let data = dirs::data_local_dir().ok_or_else(|| anyhow::anyhow!("This account has no folder for application data."))?;
        let cache = dirs::cache_dir().ok_or_else(|| anyhow::anyhow!("This account has no folder for caches."))?;
        // Paths go to the runner and the page as JSON text, which can't carry any other kind of name.
        if data.to_str().is_none() || cache.to_str().is_none() {
            anyhow::bail!("Masq can't use this account's data folder: its path has characters that aren't valid text ({}).", data.to_string_lossy());
        }
        Ok(Self::new(data, cache))
    }

    pub fn db(&self) -> PathBuf {
        self.root.join("masq.db")
    }

    pub fn engines(&self) -> PathBuf {
        self.root.join("engines")
    }

    pub fn extensions(&self) -> PathBuf {
        self.root.join("extensions")
    }

    pub fn tools(&self) -> PathBuf {
        self.root.join("tools")
    }

    pub fn profile_dir(&self, id: &str) -> PathBuf {
        self.profiles.join(id)
    }

    pub fn state_dir(&self, id: &str) -> PathBuf {
        self.state.join(id)
    }

    /// Where Chromium puts this user-data-dir's disk cache, when that is a folder of its own. (On Windows data and
    /// caches share one base, the cache is inside the user-data-dir, and there is no second folder to speak of:
    /// answering the profile's own folder here would have "clear the cache" delete the profile.)
    pub fn cache_dir_for(&self, udd: &Path) -> Option<PathBuf> {
        udd.strip_prefix(&self.data_base).ok().map(|rel| self.cache_base.join(rel)).filter(|cache| cache != udd)
    }

    /// A stored user-data-dir is trusted only if it is a direct child of our profiles dir.
    pub fn owns_profile_dir(&self, udd: &Path) -> bool {
        udd.parent() == Some(self.profiles.as_path())
            && udd.file_name().is_some_and(|n| n != "." && n != "..")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cache_folder_is_named_only_when_it_is_a_folder_of_its_own() {
        let mac = Paths::new("/Users/a/Library/Application Support".into(), "/Users/a/Library/Caches".into());
        assert_eq!(mac.cache_dir_for(&mac.profile_dir("p1")), Some(PathBuf::from("/Users/a/Library/Caches/Masq/profiles/p1")));
        // Windows keeps data and caches under one base: the "cache folder" would be the profile itself.
        let win = Paths::new("/Users/a/AppData/Local".into(), "/Users/a/AppData/Local".into());
        assert_eq!(win.cache_dir_for(&win.profile_dir("p1")), None);
        assert_eq!(mac.cache_dir_for(Path::new("/elsewhere/p1")), None);

        let portable = Paths::at_root("/workspaces/.masq-data".into()).unwrap();
        assert_eq!(portable.db(), PathBuf::from("/workspaces/.masq-data/masq.db"));
        assert_eq!(portable.profile_dir("p1"), PathBuf::from("/workspaces/.masq-data/profiles/p1"));
        assert_eq!(portable.cache_dir_for(&portable.profile_dir("p1")), None);
    }
}
