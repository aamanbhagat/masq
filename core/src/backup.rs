//! Backing profiles up into one file and restoring them, on this computer or another: each profile's settings
//! (fingerprint, proxy, notes, tags, group), its browser data (cookies, sign-ins, history, site data; not caches), its
//! saved logins and its warm-up.
//!
//! The file is locked with a password: a backup carries sign-ins and passwords. The password makes a key with
//! Argon2id; the data, a gzipped tar, is sealed with XChaCha20-Poly1305 in 64 KiB pieces (the STREAM construction),
//! so a wrong password, a changed byte or a file cut short is found and nothing half-read is used.
//!
//!   "MASQBK01" | Argon2 memory KiB, passes, lanes (u32 BE each) | salt (16) | stream nonce (19) | sealed pieces
//!
//! Inside: `manifest.json` first (settings, logins, warm-ups), then `p<N>/udd/…` and `p<N>/state/…` per profile.
use crate::core::Core;
use crate::logins::{Login, Secret};
use crate::profiles::{self, ProfileFields};
use crate::warmup;
use anyhow::{anyhow, bail, Context, Result};
use chacha20poly1305::aead::stream::{DecryptorBE32, EncryptorBE32};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

const MAGIC: &[u8; 8] = b"MASQBK01";
const PIECE: usize = 64 * 1024;
const TAG: usize = 16;
// Argon2id: 64 MiB and 3 passes, about half a second; tests use less so they stay quick. The file says which.
const MEMORY_KIB: u32 = if cfg!(test) { 1024 } else { 64 * 1024 };
const PASSES: u32 = 3;
/// A backup carries sign-ins: its password has to be more than a word.
pub const MIN_PASSWORD: usize = 8;

/// Browser files that are rebuilt on their own and only make a backup bigger, or that belong to the running browser.
fn skipped(name: &str) -> bool {
    const OTHER: &[&str] = &[
        "SingletonLock", "SingletonSocket", "SingletonCookie", "lockfile", "parent.lock", ".parentlock", "lock", "Crashpad",
        "BrowserMetrics", "component_crx_cache", "extensions_crx_cache", "optimization_guide_model_store", "Safe Browsing",
        "CacheStorage", "ScriptCache", "runner.log",
    ];
    crate::clear::CACHE_DEFAULT.contains(&name) || crate::clear::CACHE_ROOT.contains(&name) || crate::clear::FF_CACHE.contains(&name) || OTHER.contains(&name)
}

// ---------------------------------------------------------------------------
// The locked stream
// ---------------------------------------------------------------------------

fn derive(password: &str, salt: &[u8], memory: u32, passes: u32, lanes: u32) -> Result<[u8; 32]> {
    let params = argon2::Params::new(memory, passes, lanes, Some(32)).map_err(|e| anyhow!("The backup's lock settings are unusable: {e}"))?;
    let mut key = [0u8; 32];
    argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| anyhow!("The password couldn't be turned into a key: {e}"))?;
    Ok(key)
}

/// Seals what is written to it, piece by piece. `finish` seals the last piece; without it the file is unreadable.
struct Sealer {
    out: File,
    buf: Vec<u8>,
    stream: Option<EncryptorBE32<XChaCha20Poly1305>>,
    written: u64,
}

impl Sealer {
    fn new(mut out: File, password: &str) -> Result<Self> {
        let mut salt = [0u8; 16];
        let mut nonce = [0u8; 19];
        rand::rngs::OsRng.fill_bytes(&mut salt);
        rand::rngs::OsRng.fill_bytes(&mut nonce);
        let key = derive(password, &salt, MEMORY_KIB, PASSES, 1)?;
        out.write_all(MAGIC)?;
        for n in [MEMORY_KIB, PASSES, 1] {
            out.write_all(&n.to_be_bytes())?;
        }
        out.write_all(&salt)?;
        out.write_all(&nonce)?;
        let stream = EncryptorBE32::from_aead(XChaCha20Poly1305::new(&key.into()), nonce.as_slice().into());
        Ok(Sealer { out, buf: Vec::with_capacity(PIECE * 2), stream: Some(stream), written: 0 })
    }

    fn finish(mut self) -> io::Result<u64> {
        let stream = self.stream.take().expect("finished once");
        let sealed = stream.encrypt_last(self.buf.as_slice()).map_err(|_| io::Error::other("the backup couldn't be sealed"))?;
        self.out.write_all(&sealed)?;
        self.out.sync_all()?;
        Ok(self.written + sealed.len() as u64)
    }
}

impl Write for Sealer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        // A piece is sealed only once more follows it: the last one, whatever its size, is sealed as the last.
        while self.buf.len() > PIECE {
            let stream = self.stream.as_mut().expect("not finished");
            let sealed = stream.encrypt_next(&self.buf[..PIECE]).map_err(|_| io::Error::other("the backup couldn't be sealed"))?;
            self.out.write_all(&sealed)?;
            self.written += sealed.len() as u64;
            self.buf.drain(..PIECE);
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Opens what a Sealer wrote. The first piece is opened at once, so a wrong password is told before anything else.
struct Opener {
    input: File,
    stream: Option<DecryptorBE32<XChaCha20Poly1305>>,
    next: Vec<u8>,
    plain: Vec<u8>,
    at: usize,
}

fn read_up_to(f: &mut File, n: usize) -> io::Result<Vec<u8>> {
    let mut out = Vec::with_capacity(n);
    f.take(n as u64).read_to_end(&mut out)?;
    Ok(out)
}

impl Opener {
    fn new(mut input: File, password: &str) -> Result<Self> {
        let mut head = [0u8; 8 + 12 + 16 + 19];
        input.read_exact(&mut head).map_err(|_| anyhow!("This isn't a Masq backup."))?;
        if &head[..8] != MAGIC {
            bail!("This isn't a Masq backup.");
        }
        let n = |i: usize| u32::from_be_bytes(head[8 + i * 4..12 + i * 4].try_into().unwrap());
        let (memory, passes, lanes) = (n(0), n(1), n(2));
        if memory > 4 * 1024 * 1024 || passes > 64 || lanes > 64 {
            bail!("This backup asks for more memory or time to unlock than Masq gives it.");
        }
        let key = derive(password, &head[20..36], memory, passes, lanes)?;
        let stream = DecryptorBE32::from_aead(XChaCha20Poly1305::new(&key.into()), head[36..].into());
        let next = read_up_to(&mut input, PIECE + TAG)?;
        let mut me = Opener { input, stream: Some(stream), next, plain: Vec::new(), at: 0 };
        me.open_piece().map_err(|_| anyhow!("The password is wrong, or the backup is damaged."))?;
        Ok(me)
    }

    /// Opens the piece read ahead; false at the end.
    fn open_piece(&mut self) -> io::Result<bool> {
        if self.stream.is_none() {
            return Ok(false);
        }
        let piece = std::mem::take(&mut self.next);
        let last = piece.len() < PIECE + TAG || {
            self.next = read_up_to(&mut self.input, PIECE + TAG)?;
            self.next.is_empty()
        };
        let damaged = || io::Error::new(io::ErrorKind::InvalidData, "the backup is damaged or cut short");
        self.plain = if last {
            self.stream.take().unwrap().decrypt_last(piece.as_slice()).map_err(|_| damaged())?
        } else {
            self.stream.as_mut().unwrap().decrypt_next(piece.as_slice()).map_err(|_| damaged())?
        };
        self.at = 0;
        Ok(true)
    }
}

impl Read for Opener {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        while self.at == self.plain.len() {
            if !self.open_piece()? {
                return Ok(0);
            }
        }
        let n = out.len().min(self.plain.len() - self.at);
        out[..n].copy_from_slice(&self.plain[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

// ---------------------------------------------------------------------------
// What is in it
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u32,
    made_at: String,
    masq: String,
    profiles: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    fields: ProfileFields,
    created_at: String,
    /// Its group's name and colour: matched by name where it is restored, or made.
    group: Option<(String, String)>,
    /// Its extensions by name, with the library id of those from the Chrome Web Store.
    extensions: Vec<Ext>,
    warmup: Option<Value>,
    logins: Vec<(Login, Secret)>,
}

#[derive(Serialize, Deserialize)]
struct Ext {
    path: String,
    name: String,
    store_id: Option<String>,
}

fn add_tree<W: Write>(tar: &mut tar::Builder<W>, dir: &Path, name: &str) -> Result<()> {
    let mut stack = vec![(dir.to_path_buf(), PathBuf::from(name))];
    while let Some((from, to)) = stack.pop() {
        let list = match std::fs::read_dir(&from) {
            Ok(l) => l,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e).with_context(|| format!("{} couldn't be read", from.display())),
        };
        for item in list {
            let item = item?;
            let file_name = item.file_name();
            if skipped(&file_name.to_string_lossy()) {
                continue;
            }
            let path = item.path();
            // Never follows a link: only what is in the profile's own folder goes in.
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            let inside = to.join(&file_name);
            if meta.is_dir() {
                tar.append_dir(&inside, &path)?;
                stack.push((path, inside));
            } else if meta.is_file() {
                let mut f = match File::open(&path) {
                    Ok(f) => f,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(e).with_context(|| format!("{} couldn't be read", path.display())),
                };
                tar.append_file(&inside, &mut f).with_context(|| format!("{} couldn't be added", path.display()))?;
            }
        }
    }
    Ok(())
}

/// The part of an archive path under `p<N>/udd/` or `p<N>/state/`, only if every part of it is a plain name.
fn place(path: &Path) -> Option<(usize, bool, PathBuf)> {
    let mut parts = path.components();
    let Some(Component::Normal(top)) = parts.next() else { return None };
    let index: usize = top.to_str()?.strip_prefix('p')?.parse().ok()?;
    let udd = match parts.next() {
        Some(Component::Normal(k)) if k == "udd" => true,
        Some(Component::Normal(k)) if k == "state" => false,
        _ => return None,
    };
    let rest = parts.as_path().to_path_buf();
    rest.components().all(|c| matches!(c, Component::Normal(_))).then_some((index, udd, rest))
}

fn check_password(password: &str) -> Result<()> {
    if password.chars().count() < MIN_PASSWORD {
        bail!("Use a password of at least {MIN_PASSWORD} characters: the backup holds the profiles' sign-ins.");
    }
    Ok(())
}

impl Core {
    /// Writes the profiles into one locked file at `path`. They must be closed. Answers what was written and what
    /// won't carry over to another computer.
    pub fn backup(&self, ids: &[String], path: &str, password: &str) -> Result<Value> {
        check_password(password)?;
        if ids.is_empty() {
            bail!("Choose the profiles to back up.");
        }
        let library = self.extensions().unwrap_or_default();
        let groups = self.groups()?;
        let mut held = Vec::new();
        let mut entries = Vec::new();
        let mut dirs = Vec::new();
        let mut locked_cookies = Vec::new();
        for id in ids {
            let p = self.get(id)?;
            if self.sup.is_active(id) {
                bail!("Close {} first: its files change while it is open.", p.fields.name);
            }
            // Nothing may open it until its files are in the backup.
            held.push(self.begin_launch(id, "A profile being backed up is starting. Back it up once it is closed.")?);
            let (udd, _, state) = self.dirs(&p)?;
            if p.fields.engine != profiles::ENGINE_FIREFOX && !p.fields.portable_cookies {
                locked_cookies.push(p.fields.name.clone());
            }
            let extensions = p.fields.extension_paths.iter().map(|path| {
                let from_store = library.iter().find(|e| &e.path == path);
                Ext {
                    path: path.clone(),
                    name: from_store.map(|e| e.name.clone()).unwrap_or_else(|| Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()),
                    store_id: from_store.map(|e| e.id.clone()),
                }
            }).collect();
            entries.push(Entry {
                group: p.fields.group_id.as_ref().and_then(|g| groups.iter().find(|x| &x.id == g)).map(|g| (g.name.clone(), g.color.clone())),
                warmup: self.with_db(|c| warmup::get(c, id))?.map(serde_json::to_value).transpose()?,
                logins: self.logins_with_secrets(id)?,
                created_at: p.created_at.clone(),
                fields: p.fields,
                extensions,
            });
            dirs.push((udd, state));
        }
        let manifest = serde_json::to_vec(&Manifest { version: 1, made_at: chrono::Utc::now().to_rfc3339(), masq: env!("CARGO_PKG_VERSION").into(), profiles: entries })?;

        let target = PathBuf::from(path);
        let partial = target.with_file_name(format!(".{}.partial", target.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()));
        let write = || -> Result<u64> {
            let sealer = Sealer::new(File::create(&partial).with_context(|| format!("{} couldn't be written", target.display()))?, password)?;
            let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(sealer, flate2::Compression::fast()));
            tar.mode(tar::HeaderMode::Deterministic);
            let mut head = tar::Header::new_gnu();
            head.set_size(manifest.len() as u64);
            head.set_mode(0o600);
            head.set_cksum();
            tar.append_data(&mut head, "manifest.json", manifest.as_slice())?;
            for (i, (udd, state)) in dirs.iter().enumerate() {
                add_tree(&mut tar, udd, &format!("p{i}/udd"))?;
                add_tree(&mut tar, state, &format!("p{i}/state"))?;
            }
            Ok(tar.into_inner()?.finish()?.finish()?)
        };
        let bytes = match write() {
            Ok(b) => b,
            Err(e) => {
                let _ = std::fs::remove_file(&partial);
                return Err(e);
            }
        };
        std::fs::rename(&partial, &target).with_context(|| format!("{} couldn't be written", target.display()))?;
        drop(held);
        Ok(json!({ "profiles": ids.len(), "bytes": bytes, "locked_cookies": locked_cookies }))
    }

    /// Makes new profiles from a backup file. Answers their ids, and the extensions that aren't on this computer.
    pub fn restore(&self, path: &str, password: &str) -> Result<Value> {
        let file = File::open(path).with_context(|| format!("{path} couldn't be opened"))?;
        let opener = Opener::new(file, password)?;
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(opener));
        let mut items = archive.entries().map_err(damaged)?;
        let manifest: Manifest = {
            let mut first = items.next().ok_or_else(|| anyhow!("The backup is empty."))?.map_err(damaged)?;
            if first.path().map_err(damaged)?.as_ref() != Path::new("manifest.json") {
                bail!("The backup is damaged: it doesn't start with its list of profiles.");
            }
            let mut raw = Vec::new();
            (&mut first).take(256 << 20).read_to_end(&mut raw).map_err(damaged)?;
            serde_json::from_slice(&raw).context("The backup's list of profiles can't be read")?
        };
        if manifest.version != 1 {
            bail!("This backup was made by a newer Masq ({}). Update Masq to restore it.", manifest.masq);
        }

        let mut made: Vec<String> = Vec::new();
        let result = (|| -> Result<Value> {
            let mut missing: Vec<String> = Vec::new();
            let mut paused = 0;
            let names: Vec<String> = self.list()?.into_iter().map(|p| p.fields.name).collect();
            for entry in &manifest.profiles {
                let mut fields = entry.fields.clone();
                fields.group_id = match &entry.group {
                    Some((name, color)) => Some(match self.groups()?.into_iter().find(|g| g.name.eq_ignore_ascii_case(name)) {
                        Some(g) => g.id,
                        None => self.save_group(None, name, color)?.id,
                    }),
                    None => None,
                };
                fields.extension_paths = entry.extensions.iter().filter_map(|e| {
                    let here = match &e.store_id {
                        Some(id) => self.paths.extensions().join(id),
                        None => PathBuf::from(&e.path),
                    };
                    if here.is_dir() {
                        Some(here.to_string_lossy().into_owned())
                    } else {
                        if !missing.contains(&e.name) {
                            missing.push(e.name.clone());
                        }
                        None
                    }
                }).collect();
                if names.contains(&fields.name) {
                    fields.name = format!("{} (restored)", fields.name);
                }
                let p = self.with_db(|c| profiles::create(c, &self.paths, fields.clone()))
                    .with_context(|| format!("{} couldn't be restored", entry.fields.name))?;
                made.push(p.id.clone());
                self.logins_import(&p.id, entry.logins.clone())?;
                if let Some(w) = &entry.warmup {
                    let mut w: warmup::Warmup = serde_json::from_value(w.clone())?;
                    w.profile_id = p.id.clone();
                    if w.state == warmup::State::Active {
                        w.state = warmup::State::Paused;
                        w.reason = Some("Restored from a backup. Resume it once the profile's proxy works on this computer.".into());
                        paused += 1;
                    }
                    self.with_db(|c| warmup::save(c, &w))?;
                }
            }
            for item in items {
                let mut item = item.map_err(damaged)?;
                let kind = item.header().entry_type();
                let Some((index, udd, rest)) = place(&item.path().map_err(damaged)?) else { continue };
                let Some(id) = made.get(index) else { continue };
                let base = if udd { self.paths.profile_dir(id) } else { self.paths.state_dir(id) };
                let dest = base.join(&rest);
                if kind.is_dir() {
                    std::fs::create_dir_all(&dest)?;
                } else if kind.is_file() {
                    if let Some(parent) = dest.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    item.unpack(&dest).map_err(damaged)?;
                } // links and anything else are never made
            }
            Ok(json!({ "ids": made, "missing_extensions": missing, "paused_warmups": paused }))
        })();
        match result {
            Ok(v) => {
                (self.notify)("profiles-changed", Value::Null);
                Ok(v)
            }
            Err(e) => {
                // Nothing half-restored is left behind.
                for id in &made {
                    let _ = self.with_db(|c| {
                        profiles::delete(c, id)?;
                        warmup::delete(c, id)?;
                        crate::logins::delete_profile(c, id)
                    });
                    let _ = std::fs::remove_dir_all(self.paths.profile_dir(id));
                    let _ = std::fs::remove_dir_all(self.paths.state_dir(id));
                }
                Err(e)
            }
        }
    }
}

fn damaged(e: io::Error) -> anyhow::Error {
    anyhow!("The backup is damaged or cut short ({e}).")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logins::LoginInput;
    use crate::paths::Paths;
    use crate::runner::StatusInfo;
    use std::sync::Arc;

    fn open(dir: &Path) -> Arc<Core> {
        Core::open(Paths::new(dir.join("data"), dir.join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}), Arc::new(|_| {}),
            Arc::new(|_: &str, _: Value| {})).unwrap()
    }

    #[test]
    fn the_locked_stream_gives_back_what_went_in_and_refuses_anything_else() {
        let tmp = tempfile::tempdir().unwrap();
        for size in [0, 1, PIECE - 1, PIECE, PIECE + 1, 3 * PIECE, 3 * PIECE + 77] {
            let data: Vec<u8> = (0..size).map(|i| (i * 31 % 251) as u8).collect();
            let path = tmp.path().join(format!("s{size}"));
            let mut s = Sealer::new(File::create(&path).unwrap(), "correct horse").unwrap();
            for part in data.chunks(10_000) {
                s.write_all(part).unwrap();
            }
            s.finish().unwrap();
            let mut back = Vec::new();
            Opener::new(File::open(&path).unwrap(), "correct horse").unwrap().read_to_end(&mut back).unwrap();
            assert_eq!(back, data, "size {size}");
            assert!(Opener::new(File::open(&path).unwrap(), "wrong horse").err().unwrap().to_string().contains("password is wrong"));
            if size > PIECE {
                // Cut short at a piece's edge: the end is missing, and that is found.
                let raw = std::fs::read(&path).unwrap();
                std::fs::write(&path, &raw[..8 + 12 + 16 + 19 + PIECE + TAG]).unwrap();
                let opened = Opener::new(File::open(&path).unwrap(), "correct horse");
                assert!(opened.map(|mut o| o.read_to_end(&mut Vec::new()).is_err()).unwrap_or(true), "size {size}");
            }
        }
        std::fs::write(tmp.path().join("x"), b"PK\x03\x04 a zip file, not a backup at all......................").unwrap();
        assert!(Opener::new(File::open(tmp.path().join("x")).unwrap(), "pw").err().unwrap().to_string().contains("isn't a Masq backup"));
    }

    #[test]
    fn only_plain_paths_inside_a_profile_are_restored() {
        assert_eq!(place(Path::new("p2/udd/Default/Cookies")), Some((2, true, PathBuf::from("Default/Cookies"))));
        assert_eq!(place(Path::new("p0/state/tabs.json")), Some((0, false, PathBuf::from("tabs.json"))));
        assert_eq!(place(Path::new("p0/udd/../../escape")), None);
        assert_eq!(place(Path::new("/etc/p0/udd/x")), None);
        assert_eq!(place(Path::new("p0/other/x")), None);
        assert_eq!(place(Path::new("manifest.json")), None);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_profile_moves_to_another_masq_with_its_data_logins_and_warmup() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let here = open(a.path());
        let g = here.save_group(None, "Shops", "blue").unwrap();
        let p = here.create(ProfileFields { name: "Shop A".into(), group_id: Some(g.id.clone()), notes: "main store".into(), proxy: "socks5://u:p@gr.example:1080".into(),
            extension_paths: vec!["/nowhere/order-helper".into()], ..Default::default() }).unwrap();
        let udd = PathBuf::from(&p.user_data_dir);
        std::fs::create_dir_all(udd.join("Default/Cache")).unwrap();
        std::fs::write(udd.join("Default/Cookies"), b"cookie rows").unwrap();
        std::fs::write(udd.join("Default/Cache/data_0"), b"cache").unwrap();
        std::fs::write(udd.join("SingletonLock"), b"").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", udd.join("Default/link")).unwrap();
        std::fs::create_dir_all(here.paths.state_dir(&p.id)).unwrap();
        std::fs::write(here.paths.state_dir(&p.id).join("tabs.json"), b"[]").unwrap();
        std::fs::write(here.paths.state_dir(&p.id).join("runner.log"), b"log").unwrap();
        here.login_save(LoginInput { profile_id: p.id.clone(), site: "example.com".into(), username: "ann".into(), password: Some("pa55word".into()), ..Default::default() }).unwrap();
        let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {}, "sessions": [{"at": "2026-12-06T10:00:00Z", "minutes": 10}]});
        let w = warmup::Warmup::from_plan(&p.id, 14, true, vec![], &plan).unwrap();
        here.with_db(|c| warmup::save(c, &w)).unwrap();

        let file = a.path().join("shop.masqbackup");
        assert!(here.backup(std::slice::from_ref(&p.id), file.to_str().unwrap(), "short").unwrap_err().to_string().contains("at least 8"));
        let said = here.backup(std::slice::from_ref(&p.id), file.to_str().unwrap(), "correct horse").unwrap();
        assert_eq!(said["locked_cookies"], json!(["Shop A"]));
        let raw = std::fs::read(&file).unwrap();
        assert!(!raw.windows(8).any(|w| w == b"pa55word") && !raw.windows(11).any(|w| w == b"cookie rows"));

        let there = open(b.path());
        assert!(there.restore(file.to_str().unwrap(), "wrong horse").unwrap_err().to_string().contains("password is wrong"));
        assert!(there.list().unwrap().is_empty());
        let got = there.restore(file.to_str().unwrap(), "correct horse").unwrap();
        assert_eq!(got["missing_extensions"], json!(["order-helper"]));
        assert_eq!(got["paused_warmups"], 1);
        let q = there.get(got["ids"][0].as_str().unwrap()).unwrap();
        assert_ne!(q.id, p.id);
        assert_eq!((q.fields.name.as_str(), q.fields.notes.as_str(), q.fields.proxy.as_str(), q.fields.fingerprint_seed), ("Shop A", "main store", "socks5://u:p@gr.example:1080", p.fields.fingerprint_seed));
        assert!(q.fields.extension_paths.is_empty());
        assert_eq!(there.groups().unwrap()[0].name, "Shops");
        let udd2 = PathBuf::from(&q.user_data_dir);
        assert_eq!(std::fs::read(udd2.join("Default/Cookies")).unwrap(), b"cookie rows");
        assert!(!udd2.join("Default/Cache").exists() && !udd2.join("SingletonLock").exists() && !udd2.join("Default/link").exists());
        assert!(there.paths.state_dir(&q.id).join("tabs.json").exists() && !there.paths.state_dir(&q.id).join("runner.log").exists());
        assert_eq!(there.login_reveal(&there.logins(&q.id).unwrap()[0].id).unwrap()["password"], "pa55word");
        let w2 = there.with_db(|c| warmup::get(c, &q.id)).unwrap().unwrap();
        assert_eq!(w2.state, warmup::State::Paused);

        // Restored again beside itself: a second profile, told apart by its name.
        let again = there.restore(file.to_str().unwrap(), "correct horse").unwrap();
        assert_eq!(there.get(again["ids"][0].as_str().unwrap()).unwrap().fields.name, "Shop A (restored)");
        assert_eq!(there.groups().unwrap().len(), 1);

        // A file cut short leaves nothing behind.
        std::fs::write(&file, &raw[..raw.len() - 40]).unwrap();
        let before = there.list().unwrap().len();
        assert!(there.restore(file.to_str().unwrap(), "correct horse").is_err());
        assert_eq!(there.list().unwrap().len(), before);
    }
}
