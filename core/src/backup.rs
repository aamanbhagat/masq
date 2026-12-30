//! Backing profiles up into one file and restoring them, on this computer or another: each profile's settings
//! (fingerprint, proxy, notes, tags, group), its browser data (cookies, sign-ins, history, site data; not caches), its
//! saved logins and its warm-up. A whole-app backup holds everything in this Masq instead, to move it to a new
//! computer: the database (profiles, groups, flows, schedules, run history, proxies, warm-ups, settings), every
//! profile's browser data, the extension library and the saved logins.
//!
//! The file is locked with a password: a backup carries sign-ins and passwords. The password makes a key with
//! Argon2id; the data, a gzipped tar, is sealed with XChaCha20-Poly1305 in 64 KiB pieces (the STREAM construction),
//! so a wrong password, a changed byte or a file cut short is found and nothing half-read is used.
//!
//!   "MASQBK01" | Argon2 memory KiB, passes, lanes (u32 BE each) | salt (16) | stream nonce (19) | sealed pieces
//!
//! Inside a profile backup (version 1): `manifest.json` first (settings, logins, warm-ups), then `p<N>/udd/…` and
//! `p<N>/state/…` per profile. Inside a whole-app backup (version 2): `manifest.json` (where it came from, the
//! logins), `masq.db`, then `profiles/<id>/…`, `state/…` and `extensions/…` as they are in the data folder.
//!
//! A Chromium-based browser locks its cookies with a key this computer keeps, which another computer doesn't have.
//! So the cookies of such profiles are read out of their browsers first and carried in plain form (inside the locked
//! file), as `carried-cookies.json` in each one's state folder: the runner puts them back at its next launch.
use crate::core::Core;
use crate::logins::{Login, Secret};
use crate::passkeys::{Passkey, PasskeySecret};
use crate::paths::Paths;
use crate::profiles::{self, Profile, ProfileFields};
use crate::{automation, warmup};
use anyhow::{anyhow, bail, Context, Result};
use chacha20poly1305::aead::stream::{DecryptorBE32, EncryptorBE32};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305};
use rand::RngCore;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

const MAGIC: &[u8; 8] = b"MASQBK01";
const PIECE: usize = 64 * 1024;
const TAG: usize = 16;
// Argon2id: 64 MiB and 3 passes, about half a second; tests use less so they stay quick. The file says which.
const MEMORY_KIB: u32 = if cfg!(test) { 1024 } else { 64 * 1024 };
const PASSES: u32 = 3;
/// The most memory a backup may ask for to be unlocked: 1 GiB, sixteen times what Masq uses.
const MOST_MEMORY_KIB: u32 = 1024 * 1024;
/// A backup carries sign-ins: its password has to be more than a word.
pub const MIN_PASSWORD: usize = 8;

/// Browser files that are rebuilt on their own and only make a backup bigger, or that belong to the running browser.
fn skipped(name: &str) -> bool {
    const OTHER: &[&str] = &[
        "SingletonLock", "SingletonSocket", "SingletonCookie", "lockfile", "parent.lock", ".parentlock", "lock", "Crashpad",
        "BrowserMetrics", "component_crx_cache", "extensions_crx_cache", "optimization_guide_model_store", "Safe Browsing",
        "CacheStorage", "ScriptCache", "runner.log", "runner.old.log",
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
        // Masq writes 64 MiB and 3 passes. A file asking for far more (4 GiB would stall or end Masq on a computer
        // with 8 GB) is refused before any of it is spent.
        if memory > MOST_MEMORY_KIB || passes > 16 || lanes > 16 {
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
    /// 1: profiles. 2: a whole Masq (`app`).
    version: u32,
    made_at: String,
    masq: String,
    #[serde(default)]
    profiles: Vec<Entry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    app: Option<AppPart>,
}

/// What a whole-app backup holds besides its copy of the database, which has no saved logins in it.
#[derive(Serialize, Deserialize)]
struct AppPart {
    /// The data folder it was made from: profiles' extension paths under it are moved to this computer's.
    root: String,
    /// Every saved login, unlocked: the key that locked them stays on the computer they came from.
    logins: Vec<(Login, Secret)>,
    /// Every saved passkey, unlocked (empty in backups made before passkeys existed).
    #[serde(default)]
    passkeys: Vec<(Passkey, PasskeySecret)>,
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
    /// Its saved passkeys, unlocked (empty in backups made before passkeys existed).
    #[serde(default)]
    passkeys: Vec<(Passkey, PasskeySecret)>,
    /// Its sign-up accounts, used mails and the routes of their sites (none in a backup from before them).
    #[serde(default)]
    signup: crate::accounts::Carried,
}

#[derive(Serialize, Deserialize)]
struct Ext {
    path: String,
    name: String,
    store_id: Option<String>,
}

/// Cookies read out of their browsers before a backup is written, by profile id: those locked to this computer.
#[derive(Default)]
pub struct Carried {
    cookies: HashMap<String, String>,
}

/// Where carried cookies wait, in a profile's state folder, for its next launch. The runner knows this name too.
pub(crate) const CARRIED_COOKIES: &str = "carried-cookies.json";

/// A Chromium-based browser locks its cookies with a key this computer keeps; Portable cookies uses one that travels.
fn locks_cookies(p: &Profile) -> bool {
    p.fields.engine != profiles::ENGINE_FIREFOX && !p.fields.portable_cookies
}

/// Whether the browser has saved any cookies yet (a profile never opened has none to read).
fn has_cookies(udd: &Path) -> bool {
    ["Default/Cookies", "Default/Network/Cookies"].iter().any(|f| udd.join(f).is_file())
}

/// Removes a file or folder when dropped: a database copy or a restore's unpacked files, whatever happens.
struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = if self.0.is_dir() { std::fs::remove_dir_all(&self.0) } else { std::fs::remove_file(&self.0) };
    }
}

type Archive = tar::Builder<flate2::write::GzEncoder<Sealer>>;

/// Writes a locked backup at `path`: `manifest.json`, then what `fill` adds. It is written beside the target and
/// renamed into place once whole, so a backup cut off halfway never takes the name. Answers its size.
fn write_sealed(path: &str, password: &str, manifest: &[u8], fill: impl FnOnce(&mut Archive) -> Result<()>) -> Result<u64> {
    let target = PathBuf::from(path);
    let partial = target.with_file_name(format!(".{}.partial", target.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()));
    let write = || -> Result<u64> {
        let sealer = Sealer::new(File::create(&partial).with_context(|| format!("{} couldn't be written", target.display()))?, password)?;
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(sealer, flate2::Compression::fast()));
        tar.mode(tar::HeaderMode::Deterministic);
        add_bytes(&mut tar, "manifest.json", manifest)?;
        fill(&mut tar)?;
        Ok(tar.into_inner()?.finish()?.finish()?)
    };
    let bytes = match write() {
        Ok(b) => b,
        Err(e) => {
            let _ = std::fs::remove_file(&partial);
            return Err(e);
        }
    };
    // Refused (on Windows, another program has a file of that name open): the whole backup beside it goes too.
    if let Err(e) = std::fs::rename(&partial, &target) {
        let _ = std::fs::remove_file(&partial);
        return Err(e).with_context(|| format!("{} couldn't be written", target.display()));
    }
    Ok(bytes)
}

fn add_bytes<W: Write>(tar: &mut tar::Builder<W>, name: &str, data: &[u8]) -> Result<()> {
    let mut head = tar::Header::new_gnu();
    head.set_size(data.len() as u64);
    head.set_mode(0o600);
    head.set_cksum();
    tar.append_data(&mut head, name, data)?;
    Ok(())
}

/// `whole`: every file goes in. Otherwise the caches and locks of a browser's folder are left out (`skipped`).
/// `go_on` is asked before each folder: it ends the backup when Masq is closing.
fn add_tree<W: Write>(tar: &mut tar::Builder<W>, dir: &Path, name: &str, whole: bool, go_on: &dyn Fn() -> Result<()>) -> Result<()> {
    let mut stack = vec![(dir.to_path_buf(), PathBuf::from(name))];
    while let Some((from, to)) = stack.pop() {
        go_on()?;
        let list = match std::fs::read_dir(&from) {
            Ok(l) => l,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e).with_context(|| format!("{} couldn't be read", from.display())),
        };
        for item in list {
            let item = item?;
            let file_name = item.file_name();
            if !whole && skipped(&file_name.to_string_lossy()) {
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
                go_on()?;
                let mut f = match File::open(&path) {
                    Ok(f) => f,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(e).with_context(|| format!("{} couldn't be read", path.display())),
                };
                let added = f.metadata().and_then(|meta| {
                    let mut head = tar::Header::new_gnu();
                    head.set_metadata_in_mode(&meta, tar::HeaderMode::Deterministic);
                    tar.append_data(&mut head, &inside, Piecewise { inner: &mut f, left: meta.len(), go_on })
                });
                added.with_context(|| format!("{} couldn't be added", path.display()))?;
            }
        }
    }
    Ok(())
}

/// A file as it goes into a backup: exactly as long as its header says (one that grew or shrank since would
/// otherwise break the archive from there on: what it lost is made up with zeros), and `go_on` asked before each
/// piece, so a quit stops the backup in the middle of a big file too.
struct Piecewise<'a, R> {
    inner: R,
    left: u64,
    go_on: &'a dyn Fn() -> Result<()>,
}

impl<R: Read> Read for Piecewise<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.left == 0 || buf.is_empty() {
            return Ok(0);
        }
        (self.go_on)().map_err(|e| io::Error::other(format!("{e:#}")))?;
        let want = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let n = match self.inner.read(&mut buf[..want])? {
            0 => {
                buf[..want].fill(0);
                want
            }
            n => n,
        };
        self.left -= n as u64;
        Ok(n)
    }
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

/// Where a whole-app archive path goes under the restore's staging folder: the database, or something inside the
/// profiles, state or extensions folder, only if every part of it is a plain name.
fn app_place(path: &Path) -> Option<PathBuf> {
    let parts: Vec<Component> = path.components().collect();
    if !parts.iter().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let top = parts.first()?.as_os_str();
    let ok = if top == "masq.db" { parts.len() == 1 } else { ["profiles", "state", "extensions"].iter().any(|t| top == *t) && parts.len() > 1 };
    ok.then(|| path.to_path_buf())
}

/// The folders a whole-app restore moves from the staging folder into the data folder. Something already there is
/// kept (an extension this Masq has too), so it is never in the list.
fn plan_moves(staging: &Path, paths: &Paths) -> Result<Vec<(PathBuf, PathBuf)>> {
    let mut plan = Vec::new();
    for (part, home) in [("profiles", paths.profiles.clone()), ("state", paths.state.clone()), ("extensions", paths.extensions())] {
        let Ok(list) = std::fs::read_dir(staging.join(part)) else { continue };
        for item in list {
            let from = item?.path();
            let to = home.join(from.file_name().expect("listed"));
            if !to.exists() {
                plan.push((from, to));
            }
        }
    }
    Ok(plan)
}

/// Makes the planned moves. One that finds its place taken after all is left in the staging folder, as the plan
/// would have; the undo (`undo_moves`) tells a move that happened by where the folder is now.
fn make_moves(plan: &[(PathBuf, PathBuf)]) -> Result<()> {
    for (i, (from, to)) in plan.iter().enumerate() {
        if i == 1 {
            point("moving")?;
        }
        if to.exists() {
            continue;
        }
        if let Some(home) = to.parent() {
            std::fs::create_dir_all(home)?;
        }
        rename_patiently(from, to).with_context(|| format!("{} couldn't be put in place", to.display()))?;
    }
    Ok(())
}

/// A rename that is tried again for a few seconds when it is refused: on Windows a virus scanner or the indexer may
/// still have a just-unpacked file open, and one refusal would undo the whole restore.
fn rename_patiently(from: &Path, to: &Path) -> io::Result<()> {
    let mut tries = 0;
    loop {
        match std::fs::rename(from, to) {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && tries < 10 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
            done => return done,
        }
    }
}

/// Puts back in the staging folder what a whole-app restore moved out of it. A move happened when its folder is no
/// longer in the staging folder and is in its place; anything else in the data folder is never touched.
fn undo_moves(plan: &[(PathBuf, PathBuf)], staging: &Path, paths: &Paths) -> Result<()> {
    let homes = [paths.profiles.clone(), paths.state.clone(), paths.extensions()];
    for (from, to) in plan.iter().rev() {
        // Only paths a restore makes: a damaged journal mustn't move anything else.
        let ours = from.starts_with(staging) && homes.iter().any(|h| to.parent() == Some(h.as_path())) && to.file_name().is_some();
        if !ours || from.exists() || !to.exists() {
            continue;
        }
        if let Some(back) = from.parent() {
            std::fs::create_dir_all(back)?;
        }
        rename_patiently(to, from).with_context(|| format!("{} couldn't be taken back out", to.display()))?;
    }
    Ok(())
}

pub(crate) fn check_password(password: &str) -> Result<()> {
    if password.chars().count() < MIN_PASSWORD {
        bail!("Use a password of at least {MIN_PASSWORD} characters: the backup holds the profiles' sign-ins.");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// A restore that is stopped part-way
// ---------------------------------------------------------------------------

/// What a restore is about to change, written to disk before it changes anything and removed once it is whole. If
/// Masq ends part-way (a force quit, a crash, the power going), the next start finds it and undoes what was done.
const JOURNAL: &str = "restore-journal.json";
/// Written in the same transaction that finishes a whole-app restore, with the journal's token: a journal still there
/// beside it is of a restore that finished, not one to undo.
const DONE_KEY: &str = "restore_done";
/// Told once, at the next start, after a restore was undone.
pub(crate) const UNDONE: &str = "A restore was stopped part-way and was undone. Run it again.";
const STOPPED: &str = "Masq is closing, so the restore was stopped and what it had done was undone. Run it again.";

#[derive(Serialize, Deserialize, Default, Clone)]
struct Journal {
    /// "profiles" (a profile backup) or "app" (a whole Masq).
    kind: String,
    token: String,
    /// The profiles a profile restore makes, by the ids chosen for them before any was made.
    #[serde(default)]
    profiles: Vec<String>,
    /// The groups it makes (those in the backup that this Masq has no group of that name for).
    #[serde(default)]
    groups: Vec<String>,
    /// The folders a whole-app restore moves out of its staging folder, written down before the first one moves.
    #[serde(default)]
    moves: Vec<(PathBuf, PathBuf)>,
}

impl Journal {
    fn new(kind: &str) -> Self {
        Journal { kind: kind.into(), token: uuid::Uuid::new_v4().to_string(), ..Default::default() }
    }

    /// Written whole beside the old one and renamed over it, then flushed to the disk: whatever happens next, the
    /// next start reads either this or the one before it, never half of one.
    fn write(&self, root: &Path) -> Result<()> {
        let part = root.join(format!("{JOURNAL}.part"));
        let mut f = File::create(&part)?;
        f.write_all(&serde_json::to_vec(self)?)?;
        f.sync_all()?;
        std::fs::rename(&part, root.join(JOURNAL))?;
        sync_dir(root);
        Ok(())
    }

    fn read(root: &Path) -> Result<Option<Journal>> {
        match std::fs::read(root.join(JOURNAL)) {
            Ok(raw) => Ok(Some(serde_json::from_slice(&raw).context("A restore's notes about what it changed can't be read")?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn remove(root: &Path) -> Result<()> {
        match std::fs::remove_file(root.join(JOURNAL)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
        sync_dir(root);
        Ok(())
    }
}

/// Makes a rename or removal in the folder stick before the next change is made.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// An id Masq makes (a UUID): only such a name is ever made into a folder path to remove.
fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn remove_tree(dir: &Path) -> Result<()> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e).with_context(|| format!("{} couldn't be removed", dir.display())),
        _ => Ok(()),
    }
}

/// Takes out of the database what a profile restore put in: its profiles (with their logins and warm-ups) and the
/// groups it made, those no profile is in. Nothing it didn't make is named in the journal.
fn undo_profile_rows(c: &Connection, j: &Journal) -> Result<()> {
    let tx = c.unchecked_transaction()?;
    for id in j.profiles.iter().filter(|id| plain_id(id)) {
        profiles::delete(&tx, id)?;
        warmup::delete(&tx, id)?;
        crate::logins::delete_profile(&tx, id)?;
        crate::passkeys::delete_profile(&tx, id)?;
        crate::accounts::delete_profile(&tx, id)?;
    }
    let all = profiles::list(&tx)?;
    for g in &j.groups {
        if !all.iter().any(|p| p.fields.group_id.as_deref() == Some(g.as_str())) {
            tx.execute("DELETE FROM groups WHERE id = ?1", [g])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Removes the folders of the profiles a profile restore made: they are named by ids chosen for this restore.
fn undo_profile_files(paths: &Paths, j: &Journal) -> Result<()> {
    for id in j.profiles.iter().filter(|id| plain_id(id)) {
        remove_tree(&paths.profile_dir(id))?;
        remove_tree(&paths.state_dir(id))?;
    }
    Ok(())
}

/// Puts the folders a whole-app restore moved back and removes its staging folder. Its database changes were all in
/// one transaction, which either finished (then this isn't called) or left nothing.
fn undo_app_files(paths: &Paths, j: &Journal) -> Result<()> {
    let staging = paths.root.join(".restoring");
    undo_moves(&j.moves, &staging, paths)?;
    remove_tree(&staging)
}

fn done_mark(c: &Connection) -> Result<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(c.query_row("SELECT value FROM settings WHERE key = ?1", [DONE_KEY], |r| r.get(0)).optional()?)
}

/// At start, before anything else uses the data: finishes with a restore an earlier Masq left part-way. One that had
/// finished is only tidied up; anything else it did is undone. Answers what to tell the person, once.
pub(crate) fn recover(c: &Connection, paths: &Paths) -> Result<Option<String>> {
    let Some(j) = Journal::read(&paths.root)? else {
        c.execute("DELETE FROM settings WHERE key = ?1", [DONE_KEY])?; // a finished restore's mark, left by a crash
        return Ok(None);
    };
    let finished = j.kind == "app" && done_mark(c)?.as_deref() == Some(j.token.as_str());
    let told = if finished {
        remove_tree(&paths.root.join(".restoring"))?;
        None
    } else {
        match j.kind.as_str() {
            "profiles" => {
                undo_profile_rows(c, &j)?;
                undo_profile_files(paths, &j)?;
            }
            "app" => undo_app_files(paths, &j)?,
            _ => {} // a kind a later Masq wrote: nothing this one knows how to undo
        }
        Some(UNDONE.to_string())
    };
    Journal::remove(&paths.root)?;
    c.execute("DELETE FROM settings WHERE key = ?1", [DONE_KEY])?;
    Ok(told)
}

/// At start: removes the copies of the database a whole-app backup makes (`.backup-<id>.db`) that an earlier Masq
/// left behind, ended in the middle of one. Each holds the profiles, the proxies with their logins and the license
/// keys, and nothing would ever take it away.
pub(crate) fn sweep(paths: &Paths) {
    let Ok(list) = std::fs::read_dir(&paths.root) else { return };
    for item in list.flatten() {
        let name = item.file_name();
        let name = name.to_string_lossy();
        let ours = name.strip_prefix(".backup-").is_some_and(|rest| ["", "-wal", "-shm", "-journal"].iter().any(|side| rest.ends_with(&format!(".db{side}"))));
        if ours && item.file_type().is_ok_and(|t| t.is_file()) {
            let _ = std::fs::remove_file(item.path());
        }
    }
}

/// One restore at a time, and a way to stop it when Masq quits.
#[derive(Default)]
pub(crate) struct RestoreGate {
    running: AtomicBool,
    stop: AtomicBool,
    /// What the start told about a restore it undid, for the window to say once.
    pub(crate) undone: Mutex<Option<String>>,
    /// Backups being written: at quit, Masq waits for them to stop and take their unfinished files away.
    backups: AtomicUsize,
}

/// Held while a restore runs.
struct Running<'a>(&'a RestoreGate);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.running.store(false, Ordering::SeqCst);
    }
}

/// Held while a backup is written.
pub(crate) struct Backing<'a>(&'a RestoreGate);

impl Drop for Backing<'_> {
    fn drop(&mut self) {
        self.0.backups.fetch_sub(1, Ordering::SeqCst);
    }
}

impl RestoreGate {
    pub(crate) fn backing(&self) -> Backing<'_> {
        self.backups.fetch_add(1, Ordering::SeqCst);
        Backing(self)
    }

    /// A backup is being written.
    pub(crate) fn backing_up(&self) -> bool {
        self.backups.load(Ordering::SeqCst) > 0
    }

    fn begin(&self, quitting: impl Fn() -> bool) -> Result<Running<'_>> {
        if self.running.swap(true, Ordering::SeqCst) {
            bail!("A restore is already going on. Wait for it to finish.");
        }
        let held = Running(self);
        self.stop.store(false, Ordering::SeqCst);
        // Asked after the stop was cleared: a quit that began meanwhile has set it again by now, or is seen here.
        if quitting() {
            bail!("Masq is closing.");
        }
        Ok(held)
    }

    /// Asks the restore going on to stop and undo itself, if it hasn't gone too far to (a whole-app restore's last
    /// part takes seconds and finishes). Answers whether one is going on.
    pub(crate) fn stop(&self) -> bool {
        self.stop.store(true, Ordering::SeqCst);
        self.running.load(Ordering::SeqCst)
    }

    pub(crate) fn running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    fn check(&self) -> Result<()> {
        #[cfg(test)]
        if QUIT.with(|q| q.replace(false)) {
            self.stop();
        }
        if self.stop.load(Ordering::SeqCst) {
            bail!(STOPPED);
        }
        Ok(())
    }
}

/// In tests, a restore can be made to end at a named point as if the process had died there: nothing after it runs,
/// no undo and no clean-up, so the next start meets what a real death leaves.
#[derive(Debug)]
struct Died;

impl std::fmt::Display for Died {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("died (test)")
    }
}

impl std::error::Error for Died {}

#[cfg(test)]
thread_local! {
    static DIE_AT: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
thread_local! {
    /// Where a test has Masq quit: from there on the restore's own checks see the stop.
    static QUIT_AT: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
    static QUIT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn point(_name: &'static str) -> Result<()> {
    #[cfg(test)]
    {
        if DIE_AT.with(|d| d.get()) == Some(_name) {
            return Err(Died.into());
        }
        if QUIT_AT.with(|d| d.get()) == Some(_name) {
            QUIT.with(|q| q.set(true));
        }
    }
    Ok(())
}

fn died(e: &anyhow::Error) -> bool {
    e.is::<Died>()
}

impl Core {
    /// Writes the profiles into one locked file at `path`. They must be closed. Answers what was written and what
    /// won't carry over to another computer.
    pub fn backup(&self, ids: &[String], path: &str, password: &str, carried: &Carried) -> Result<Value> {
        check_password(password)?;
        // Each profile once: named twice it would be restored twice, and its second hold below would be refused.
        let mut unique: Vec<&String> = Vec::new();
        for id in ids {
            if !unique.contains(&id) {
                unique.push(id);
            }
        }
        if unique.is_empty() {
            bail!("Choose the profiles to back up.");
        }
        let _writing = self.restore.backing();
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let library = self.extensions().unwrap_or_default();
        let groups = self.groups()?;
        let mut held = Vec::new();
        let mut entries = Vec::new();
        let mut dirs = Vec::new();
        let mut locked_cookies = Vec::new();
        for &id in &unique {
            let p = self.get(id)?;
            // Nothing may open it until its files are in the backup. Taken before it is asked whether it is open: a
            // launch holds the same place until its browser is up, so one can't slip in between.
            held.push(self.hold_blocking(id, "A profile being backed up is starting. Back it up once it is closed.")?);
            if self.sup.is_active(id) {
                bail!("Close {} first: its files change while it is open.", p.fields.name);
            }
            let (udd, _, state) = self.dirs(&p)?;
            if locks_cookies(&p) && has_cookies(&udd) && !carried.cookies.contains_key(id) {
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
                passkeys: self.passkeys_with_secrets(id)?,
                signup: self.with_db(|c| crate::accounts::carry(c, id))?,
                created_at: p.created_at.clone(),
                fields: p.fields,
                extensions,
            });
            dirs.push((id, udd, state));
        }
        let manifest = serde_json::to_vec(&Manifest { version: 1, made_at: chrono::Utc::now().to_rfc3339(), masq: env!("CARGO_PKG_VERSION").into(), profiles: entries, app: None })?;
        let go_on = || self.backup_goes_on();
        let bytes = write_sealed(path, password, &manifest, |tar| {
            for (i, (id, udd, state)) in dirs.iter().enumerate() {
                add_tree(tar, udd, &format!("p{i}/udd"), false, &go_on)?;
                add_tree(tar, state, &format!("p{i}/state"), false, &go_on)?;
                if let Some(cookies) = carried.cookies.get(*id) {
                    add_bytes(tar, &format!("p{i}/state/{CARRIED_COOKIES}"), cookies.as_bytes())?;
                }
            }
            Ok(())
        })?;
        drop(held);
        Ok(json!({ "profiles": unique.len(), "bytes": bytes, "locked_cookies": locked_cookies }))
    }

    /// Whether a backup being written may go on: not once Masq is closing. Stopped, it takes its unfinished file
    /// and its copy of the database away; left to the end of the process, both would stay behind.
    fn backup_goes_on(&self) -> Result<()> {
        if self.quitting() {
            bail!("Masq is closing, so the backup was stopped. Make it again.");
        }
        Ok(())
    }

    /// Reads the cookies of the profiles whose browser locks them to this computer, each with a short hidden browser
    /// that can reach nothing. One that can't be read here (its browser or license key is missing) is left out: the
    /// backup names it. Done before the backup, which holds the profiles closed while it writes.
    pub async fn carry_cookies(&self, ids: &[String]) -> Carried {
        let mut out = Carried::default();
        for id in ids {
            let Ok(p) = self.get(id) else { continue };
            if !locks_cookies(&p) || !has_cookies(Path::new(&p.user_data_dir)) || self.sup.is_active(id) {
                continue;
            }
            if let Ok(Value::String(cookies)) = self.cookies(id, "cookies_export", json!({ "format": "json" })).await {
                out.cookies.insert(id.clone(), cookies);
            }
        }
        out
    }

    /// Writes everything in this Masq into one locked file at `path`, to move it to another computer. Every profile
    /// must be closed. Answers what was written and whose cookies won't carry over.
    pub fn backup_app(&self, path: &str, password: &str, carried: &Carried) -> Result<Value> {
        check_password(password)?;
        let _writing = self.restore.backing();
        if self.quitting() {
            bail!("Masq is closing.");
        }
        let all = self.list()?;
        let mut held = Vec::new();
        let mut dirs = Vec::new();
        let mut logins = Vec::new();
        let mut passkeys = Vec::new();
        let mut locked_cookies = Vec::new();
        for p in &all {
            // Held first, then asked whether it is open (as in `backup`).
            held.push(self.hold_blocking(&p.id, "A profile is starting. Back up once every profile is closed.")?);
            if self.sup.is_active(&p.id) {
                bail!("Close every profile first ({} is open): a browser changes its files while it is open.", p.fields.name);
            }
            let (udd, _, _) = self.dirs(p)?;
            if locks_cookies(p) && has_cookies(&udd) && !carried.cookies.contains_key(&p.id) {
                locked_cookies.push(p.fields.name.clone());
            }
            logins.extend(self.logins_with_secrets(&p.id)?);
            passkeys.extend(self.passkeys_with_secrets(&p.id)?);
            dirs.push((&p.id, udd));
        }
        // A copy of the database as it is now, without the saved logins or passkeys: those are locked with this
        // computer's key and go in the manifest unlocked instead. Settings are written unsealed inside the backup
        // (which is itself Argon2id + XChaCha20-Poly1305 encrypted) so they restore cleanly on another computer.
        let plain_settings = self.settings()?;
        let copy = self.paths.root.join(format!(".backup-{}.db", uuid::Uuid::new_v4()));
        let _copy_gone = Cleanup(copy.clone());
        self.with_db(|c| Ok(c.execute("VACUUM INTO ?1", [copy.to_string_lossy()])?))?;
        let copy_conn = Connection::open(&copy)?;
        copy_conn.execute_batch("DELETE FROM logins; DELETE FROM passkeys; DELETE FROM settings WHERE key IN ('logins_key', 'settings_secrets');")?;
        profiles::save_settings(&copy_conn, &plain_settings)?;
        drop(copy_conn);

        let app = AppPart { root: self.paths.root.to_string_lossy().into_owned(), logins, passkeys };
        let manifest = serde_json::to_vec(&Manifest { version: 2, made_at: chrono::Utc::now().to_rfc3339(), masq: env!("CARGO_PKG_VERSION").into(), profiles: Vec::new(), app: Some(app) })?;
        let go_on = || self.backup_goes_on();
        let bytes = write_sealed(path, password, &manifest, |tar| {
            tar.append_file("masq.db", &mut File::open(&copy)?)?;
            for (id, udd) in &dirs {
                add_tree(tar, udd, &format!("profiles/{id}"), false, &go_on)?;
            }
            add_tree(tar, &self.paths.state, "state", false, &go_on)?;
            // After the state folders: a restore unpacks in order, and what comes last stays. The cookies just read
            // out of the browser win over an older file of carried cookies still waiting in a state folder.
            for (id, _) in &dirs {
                if let Some(cookies) = carried.cookies.get(*id) {
                    add_bytes(tar, &format!("state/{id}/{CARRIED_COOKIES}"), cookies.as_bytes())?;
                }
            }
            // An extension's own files, whatever they are called (one may well have a folder named "Cache").
            add_tree(tar, &self.paths.extensions(), "extensions", true, &go_on)
        })?;
        drop(held);
        Ok(json!({ "profiles": all.len(), "bytes": bytes, "locked_cookies": locked_cookies }))
    }

    /// Makes new profiles from a profile backup, or everything in a whole-app backup. Answers what was made, and the
    /// extensions that aren't on this computer. Stopped part-way (Masq quitting, a damaged file), it undoes itself;
    /// ended part-way (a crash), the next start undoes it (`recover`).
    pub fn restore(&self, path: &str, password: &str) -> Result<Value> {
        let _one = self.restore.begin(|| self.quitting())?;
        // A restore an earlier start couldn't undo (a folder it couldn't remove) is undone before another begins.
        if Journal::read(&self.paths.root)?.is_some() {
            self.with_db(|c| recover(c, &self.paths)).context("An earlier restore that was stopped part-way couldn't be undone")?;
        }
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
        if manifest.version > 2 {
            bail!("This backup was made by a newer Masq ({}). Update Masq to restore it.", manifest.masq);
        }
        if let Some(app) = manifest.app {
            return self.restore_app(app, items);
        }

        // Every id this restore makes is chosen, and written down, before the first is made.
        let mut journal = Journal::new("profiles");
        let groups = self.groups()?;
        let mut new_groups: Vec<(String, String, String)> = Vec::new(); // id, name, colour
        let mut group_ids: Vec<Option<String>> = Vec::new();
        for entry in &manifest.profiles {
            group_ids.push(entry.group.as_ref().map(|(name, color)| {
                if let Some(g) = groups.iter().find(|g| g.name.eq_ignore_ascii_case(name)) {
                    return g.id.clone();
                }
                if let Some((id, _, _)) = new_groups.iter().find(|(_, n, _)| n.eq_ignore_ascii_case(name)) {
                    return id.clone();
                }
                let id = uuid::Uuid::new_v4().to_string();
                new_groups.push((id.clone(), name.clone(), color.clone()));
                id
            }));
            journal.profiles.push(uuid::Uuid::new_v4().to_string());
        }
        journal.groups = new_groups.iter().map(|(id, _, _)| id.clone()).collect();
        journal.write(&self.paths.root)?;

        let result = (|| -> Result<Value> {
            point("journal")?;
            let mut missing: Vec<String> = Vec::new();
            let mut paused = 0;
            let mut without_args = 0;
            let names: Vec<String> = self.list()?.into_iter().map(|p| p.fields.name).collect();
            // Nothing may open one of them until its files are all there: held from before each is made (the
            // Automation API or the Telegram bot could start one as soon as it is in the list).
            let _held = journal.profiles.iter().map(|id| self.begin_launch(id, "A profile being restored is starting.")).collect::<Result<Vec<_>>>()?;
            for (id, name, color) in &new_groups {
                self.save_group(Some(id.clone()), name, color)?;
            }
            for ((entry, id), group_id) in manifest.profiles.iter().zip(&journal.profiles).zip(group_ids) {
                self.restore.check()?;
                let mut fields = entry.fields.clone();
                fields.group_id = group_id;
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
                // Launch arguments go on the browser's command line, and some of them run a program: a backup, which
                // may come from someone else, doesn't bring its own. The person adds them again if they want them.
                if !std::mem::take(&mut fields.launch_args).is_empty() {
                    without_args += 1;
                }
                // A proxy written a way that is refused today (an older Masq took it) comes back as it was, as
                // `profiles::store` keeps one: it mustn't stop the whole backup from being restored.
                let old_proxy = profiles::check_proxy(fields.proxy.trim()).is_err().then(|| std::mem::take(&mut fields.proxy));
                let mut p = self.with_db(|c| profiles::create_as(c, &self.paths, id, fields.clone()))
                    .with_context(|| format!("{} couldn't be restored", entry.fields.name))?;
                if let Some(proxy) = old_proxy {
                    p = self.with_db(|c| profiles::store(c, &p.id, &ProfileFields { proxy, ..p.fields.clone() }))?;
                }
                self.logins_import(&p.id, entry.logins.clone())?;
                self.passkeys_import(&p.id, entry.passkeys.clone())?;
                self.with_db(|c| crate::accounts::adopt(c, &p.id, &entry.signup))?;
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
                point("profile")?;
            }
            let made = &journal.profiles;
            let mut files = 0;
            for item in items {
                self.restore.check()?;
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
                    files += 1;
                    if files == 1 {
                        point("files")?;
                    }
                } // links and anything else are never made
            }
            point("unpacked")?;
            Ok(json!({ "ids": made, "missing_extensions": missing, "paused_warmups": paused, "without_launch_args": without_args }))
        })();
        match result {
            Ok(v) => {
                Journal::remove(&self.paths.root)?;
                (self.notify)("profiles-changed", Value::Null);
                // Their warm-ups and sign-up accounts came with them.
                (self.notify)("accounts-changed", Value::Null);
                for id in &journal.profiles {
                    self.warmup_changed(id);
                }
                Ok(v)
            }
            Err(e) if died(&e) => Err(e),
            Err(e) => {
                // Nothing half-restored is left behind. What can't be undone now is undone at the next start.
                let undone = self.with_db(|c| undo_profile_rows(c, &journal)).and_then(|_| undo_profile_files(&self.paths, &journal));
                if undone.is_ok() {
                    let _ = Journal::remove(&self.paths.root);
                }
                (self.notify)("profiles-changed", Value::Null);
                Err(e)
            }
        }
    }
}

impl Core {
    /// Restores a whole-app backup into this Masq, which must have nothing in it yet. Everything keeps its id, so
    /// flows, schedules and warm-ups still point at their profiles. Warm-ups and schedules are paused: the same
    /// accounts must not be driven from two computers at once. Nothing is left half-restored.
    fn restore_app<R: Read>(&self, app: AppPart, items: tar::Entries<'_, R>) -> Result<Value> {
        let in_use: i64 = self.with_db(|c| {
            Ok(c.query_row(
                "SELECT (SELECT COUNT(*) FROM profiles) + (SELECT COUNT(*) FROM groups) + (SELECT COUNT(*) FROM flows)
                      + (SELECT COUNT(*) FROM schedules) + (SELECT COUNT(*) FROM proxies) + (SELECT COUNT(*) FROM plans)",
                [],
                |r| r.get(0),
            )?)
        })?;
        if in_use > 0 {
            bail!("This is a backup of a whole Masq. It can only be restored into a Masq with nothing in it yet, such as a new install on the new computer: this one already has profiles, groups, flows, run plans, schedules or proxies.");
        }
        let staging = self.paths.root.join(".restoring");
        let mut journal = Journal::new("app");
        journal.write(&self.paths.root)?;
        let result = self.unpack_and_adopt(app, items, &staging, &mut journal);
        match result {
            Ok(v) => {
                Journal::remove(&self.paths.root)?;
                let _ = self.with_db(|c| Ok(c.execute("DELETE FROM settings WHERE key = ?1", [DONE_KEY])?));
                let _ = remove_tree(&staging); // what wasn't moved (an extension this Masq has too)
                for event in ["profiles-changed", "flows-changed", "plans-changed", "schedules-changed", "runs-changed", "proxies-changed", "extensions-changed", "warmup-changed",
                              "phone-warmup-changed", "accounts-changed"] {
                    (self.notify)(event, Value::Null);
                }
                Ok(v)
            }
            Err(e) if died(&e) => Err(e),
            Err(e) => {
                if undo_app_files(&self.paths, &journal).is_ok() {
                    let _ = Journal::remove(&self.paths.root);
                }
                Err(e)
            }
        }
    }

    /// The work of a whole-app restore: unpacks into the staging folder, moves the folders in, and copies the
    /// database's rows in one transaction. The journal is written down before the folders move.
    fn unpack_and_adopt<R: Read>(&self, app: AppPart, items: tar::Entries<'_, R>, staging: &Path, journal: &mut Journal) -> Result<Value> {
        point("journal")?;
        remove_tree(staging)?; // Masq's own scratch folder: what is in it is from no restore going on now
        std::fs::create_dir_all(staging)?;
        let mut files = 0;
        for item in items {
            self.restore.check()?;
            let mut item = item.map_err(damaged)?;
            let kind = item.header().entry_type();
            let Some(rel) = app_place(&item.path().map_err(damaged)?) else { continue };
            let dest = staging.join(rel);
            if kind.is_dir() {
                std::fs::create_dir_all(&dest)?;
            } else if kind.is_file() {
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                item.unpack(&dest).map_err(damaged)?;
                files += 1;
                if files == 1 {
                    point("files")?;
                }
            } // links and anything else are never made
        }

        let db = staging.join("masq.db");
        if !db.is_file() {
            bail!("The backup is damaged: it has no database in it.");
        }
        let theirs = {
            let conn = Connection::open(&db).context("The backup's database can't be opened")?;
            let version: usize = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
            if version > crate::db::MIGRATIONS.len() {
                bail!("This backup was made by a newer Masq. Update Masq to restore it.");
            }
            crate::db::migrate(&conn)?; // one made by an older Masq gets today's tables
            profiles::load_settings(&conn)?
        };
        // Made (in the keychain) before the database is changed: the keychain may ask the person first.
        let our_key = self.logins_key(false)?;
        let need_key = !app.logins.is_empty() || !app.passkeys.is_empty() || profiles::has_secret_settings(&theirs);
        let key = if need_key { self.logins_key(true)? } else { our_key };
        // The last moment to stop: from here it is renames and one transaction, seconds even for many profiles.
        self.restore.check()?;
        journal.moves = plan_moves(staging, &self.paths)?;
        journal.write(&self.paths.root)?;
        point("planned")?;
        make_moves(&journal.moves)?;
        point("moved")?;
        let token = journal.token.clone();
        self.with_db(|c| {
            c.execute("ATTACH DATABASE ?1 AS backup", [db.to_string_lossy()])?;
            let r = self.adopt(c, theirs, &app, our_key.as_ref(), key.as_ref(), &token);
            let _ = c.execute("DETACH DATABASE backup", []);
            r
        })
        .and_then(|v| point("committed").map(|_| v))
    }

    /// Copies everything from the attached `backup` database into this one, in one transaction, and fits it to this
    /// computer: folders, extension paths, settings that belong to this computer, paused warm-ups and schedules.
    /// The transaction also marks the restore (`token`) as finished, for `recover`.
    fn adopt(
        &self,
        c: &Connection,
        theirs: profiles::Settings,
        app: &AppPart,
        our_key: Option<&crate::logins::Key>,
        key: Option<&crate::logins::Key>,
        token: &str,
    ) -> Result<Value> {
        let tx = c.unchecked_transaction()?;
        let tables: Vec<String> = tx
            .prepare("SELECT name FROM backup.sqlite_master WHERE type = 'table' AND name NOT IN ('settings', 'logins', 'passkeys') AND name NOT LIKE 'sqlite_%'")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for t in &tables {
            if !t.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') {
                bail!("The backup's database is damaged.");
            }
            // OR REPLACE: a Masq that was emptied still has its run history (kept on purpose), and a backup restored
            // into it twice would otherwise be refused over a run both hold.
            tx.execute(&format!("INSERT OR REPLACE INTO main.\"{t}\" SELECT * FROM backup.\"{t}\""), [])?;
        }

        // Their settings, but this computer's Python, and the license keys of both.
        let ours = profiles::load_settings_with_key(&tx, our_key)?;
        let mut s = theirs;
        s.python_path = ours.python_path;
        for k in ours.license_keys {
            if !s.license_keys.contains(&k) {
                s.license_keys.push(k);
            }
        }
        for k in ours.clearcote_keys {
            if !s.clearcote_keys.contains(&k) {
                s.clearcote_keys.push(k);
            }
        }
        for k in ours.mobilerun_keys {
            if !s.mobilerun_keys.contains(&k) {
                s.mobilerun_keys.push(k);
            }
        }
        if s.mobilerun_keys.is_empty() && !ours.mobilerun_key.is_empty() {
            s.mobilerun_keys.push(ours.mobilerun_key);
        }
        s.mobilerun_key = s.mobilerun_keys.first().cloned().unwrap_or_default();
        if s.clearcote_api_key.is_empty() {
            s.clearcote_api_key = ours.clearcote_api_key;
        }
        if s.brightdata_username.is_empty() && s.brightdata_password.is_empty() {
            s.brightdata_username = ours.brightdata_username;
            s.brightdata_password = ours.brightdata_password;
            if s.brightdata_host.is_empty() {
                s.brightdata_host = ours.brightdata_host;
            }
        }
        if s.claude_api_key.is_empty() {
            s.claude_api_key = ours.claude_api_key;
        }
        merge_ai(&mut s, ours.ai_connections);
        if s.captcha_key.is_empty() {
            (s.captcha_provider, s.captcha_key, s.captcha_share_proxy) = (ours.captcha_provider, ours.captcha_key, ours.captcha_share_proxy);
        }
        // Their Telegram bot comes over turned off, with its token and linked accounts, as their schedules do: the
        // old computer may still answer with it, and two Masqs asking for one bot's messages make Telegram refuse
        // both. A bot this Masq already runs stays as it is.
        let telegram_off = s.telegram_enabled && !ours.telegram_enabled;
        if ours.telegram_enabled {
            (s.telegram_enabled, s.telegram_token, s.telegram_notify) = (true, ours.telegram_token, ours.telegram_notify);
        } else {
            s.telegram_enabled = false;
            tx.execute("INSERT OR REPLACE INTO main.settings (key, value) SELECT key, value FROM backup.settings WHERE key = 'telegram_users'", [])?;
        }
        profiles::save_settings_with_key(&tx, &s, key)?;

        // A profile's id names its folders: one that isn't an id Masq makes would be a path of the backup's choosing.
        if profiles::list(&tx)?.iter().any(|p| p.id.is_empty() || !p.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')) {
            bail!("The backup's database is damaged.");
        }
        profiles::rehome(&tx, &self.paths)?;
        // Paths the old computer wrote, split at either slash: a Windows backup restored on a Mac has backslashes,
        // which this system wouldn't take for separators.
        fn parts(path: &str) -> Vec<&str> {
            path.split(['/', '\\']).filter(|s| !s.is_empty()).collect()
        }
        let mut library = parts(&app.root);
        library.push("extensions");
        let mut missing: Vec<String> = Vec::new();
        let mut moved_here = |theirs_paths: &[String]| -> Vec<String> {
            theirs_paths.iter().filter_map(|e| {
                let theirs = parts(e);
                let inside = theirs.strip_prefix(library.as_slice()).filter(|rest| !rest.is_empty() && rest.iter().all(|s| *s != ".." && *s != "."));
                let here = inside.map_or_else(|| PathBuf::from(e), |rest| rest.iter().fold(self.paths.extensions(), |at, s| at.join(s)));
                if here.is_dir() {
                    return Some(here.to_string_lossy().into_owned());
                }
                let name = theirs.last().map(|n| n.to_string()).unwrap_or_default();
                if !missing.contains(&name) {
                    missing.push(name);
                }
                None
            }).collect()
        };
        for p in profiles::list(&tx)? {
            let paths = moved_here(&p.fields.extension_paths);
            if paths != p.fields.extension_paths {
                profiles::store(&tx, &p.id, &ProfileFields { extension_paths: paths, ..p.fields })?;
            }
        }
        crate::templates::map_extensions(&tx, &mut moved_here)?;
        // The pictures of failed runs came over with the state folders: the history points at them here.
        let root = parts(&app.root);
        for mut run in automation::list_runs(&tx, None, usize::MAX >> 1)? {
            let mut moved = false;
            for shot in run.items.iter_mut().filter_map(|i| i.screenshot.as_mut()) {
                if let Some(rest) = parts(shot).strip_prefix(root.as_slice()).filter(|rest| rest.iter().all(|s| *s != ".." && *s != ".")) {
                    *shot = rest.iter().fold(self.paths.root.clone(), |at, s| at.join(s)).to_string_lossy().into_owned();
                    moved = true;
                }
            }
            if moved {
                automation::save_run(&tx, &run)?;
            }
        }

        let mut paused_warmups = 0;
        for mut w in warmup::list(&tx)? {
            if w.state == warmup::State::Active {
                w.state = warmup::State::Paused;
                w.reason = Some("Restored from a backup. Resume it once the profile's proxy works on this computer.".into());
                warmup::save(&tx, &w)?;
                paused_warmups += 1;
            }
        }
        for mut w in crate::phone_warmup::list(&tx)? {
            if w.state == crate::phone_warmup::State::Active {
                (w.state, w.next_at, w.forced) = (crate::phone_warmup::State::Paused, None, false);
                w.note = Some("Restored from a backup. Resume it once the old computer no longer runs it.".into());
                crate::phone_warmup::save(&tx, &w)?;
                paused_warmups += 1;
            }
        }
        let paused_schedules = tx.execute(
            "UPDATE schedules SET data = json_set(data, '$.enabled', json('false'), '$.note', ?1) WHERE coalesce(json_extract(data, '$.enabled'), 1)",
            ["Restored from a backup and turned off. Turn it on once the profiles' proxies work on this computer, and once the old computer no longer runs it."],
        )?;
        automation::interrupt_stale(&tx)?; // runs that were going on the old computer when it was backed up
        crate::plans::interrupt_stale(&tx)?;
        if let Some(key) = key {
            crate::logins::import(&tx, key, app.logins.clone(), None)?;
            crate::passkeys::import(&tx, key, app.passkeys.clone(), None)?;
        }
        crate::accounts::cut_off(&tx, None, "Masq closed during the sign-up.")?; // after the logins: it asks which have a password
        let profiles: i64 = tx.query_row("SELECT COUNT(*) FROM profiles", [], |r| r.get(0))?;
        let flows: i64 = tx.query_row("SELECT COUNT(*) FROM flows", [], |r| r.get(0))?;
        tx.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", [DONE_KEY, token])?;
        point("adopting")?; // the transaction is dropped unfinished, as a death leaves it
        tx.commit()?;
        Ok(json!({ "app": true, "profiles": profiles, "flows": flows, "missing_extensions": missing, "paused_warmups": paused_warmups,
            "paused_schedules": paused_schedules, "telegram_off": telegram_off }))
    }
}

/// The backup's AI connections, each without a key given ours for the same connection; and ours that it doesn't
/// have added after them. Jobs and backups stay as the backup set them.
fn merge_ai(s: &mut profiles::Settings, ours: Vec<profiles::AiConnection>) {
    for c in s.ai_connections.iter_mut().filter(|c| c.key.is_empty()) {
        if let Some(o) = ours.iter().find(|o| o.id == c.id && !o.key.is_empty()) {
            c.key = o.key.clone();
        }
    }
    for o in ours {
        if !s.ai_connections.iter().any(|c| c.id == o.id) {
            s.ai_connections.push(o);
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

    /// Drops `core` and waits until every background task holding a strong reference (and `masq.lock`) has let go.
    async fn close(core: Arc<Core>) {
        let weak = Arc::downgrade(&core);
        drop(core);
        while weak.strong_count() > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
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
        std::fs::write(here.paths.state_dir(&p.id).join("runner.old.log"), b"older log").unwrap();
        here.login_save(LoginInput { profile_id: p.id.clone(), site: "example.com".into(), username: "ann".into(), password: Some("pa55word".into()), ..Default::default() }).unwrap();
        here.with_db(|c| {
            crate::accounts::upsert(c, &p.id, &json!({ "site": "example.com", "email": "ann@x.com", "status": "created" }))?;
            crate::accounts::route_save(c, "example.com", &json!({ "screens": ["email", "password"] }))?;
            crate::accounts::mail_used(c, &p.id, "gmail:1", "example.com")
        }).unwrap();
        let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {}, "sessions": [{"at": "2026-12-06T10:00:00Z", "minutes": 10}]});
        let w = warmup::Warmup::from_plan(&p.id, 14, true, vec![], &[], &plan).unwrap();
        here.with_db(|c| warmup::save(c, &w)).unwrap();

        let file = a.path().join("shop.masqbackup");
        assert!(here.backup(std::slice::from_ref(&p.id), file.to_str().unwrap(), "short", &Carried::default()).unwrap_err().to_string().contains("at least 8"));
        let said = here.backup(std::slice::from_ref(&p.id), file.to_str().unwrap(), "correct horse", &Carried::default()).unwrap();
        assert_eq!(said["locked_cookies"], json!(["Shop A"]));
        let raw = std::fs::read(&file).unwrap();
        assert!(!raw.windows(8).any(|w| w == b"pa55word") && !raw.windows(11).any(|w| w == b"cookie rows"));

        let told: Arc<Mutex<Vec<String>>> = Default::default();
        let (t1, t2) = (told.clone(), told.clone());
        let there = Core::open(Paths::new(b.path().join("data"), b.path().join("cache")), Arc::new(|_: &StatusInfo| {}),
            Arc::new(move |id: &str| t1.lock().unwrap().push(format!("warmup {id}"))), Arc::new(|_| {}), Arc::new(move |name: &str, _: Value| t2.lock().unwrap().push(name.into()))).unwrap();
        assert!(there.restore(file.to_str().unwrap(), "wrong horse").unwrap_err().to_string().contains("password is wrong"));
        assert!(there.list().unwrap().is_empty());
        let got = there.restore(file.to_str().unwrap(), "correct horse").unwrap();
        assert_eq!(got["missing_extensions"], json!(["order-helper"]));
        assert_eq!(got["paused_warmups"], 1);
        let q = there.get(got["ids"][0].as_str().unwrap()).unwrap();
        assert_ne!(q.id, p.id);
        for said in ["profiles-changed".to_string(), "accounts-changed".into(), format!("warmup {}", q.id)] {
            assert!(told.lock().unwrap().contains(&said), "the app is told: {said}");
        }
        assert_eq!((q.fields.name.as_str(), q.fields.notes.as_str(), q.fields.proxy.as_str(), q.fields.fingerprint_seed), ("Shop A", "main store", "socks5://u:p@gr.example:1080", p.fields.fingerprint_seed));
        assert!(q.fields.extension_paths.is_empty());
        assert_eq!(there.groups().unwrap()[0].name, "Shops");
        let udd2 = PathBuf::from(&q.user_data_dir);
        assert_eq!(std::fs::read(udd2.join("Default/Cookies")).unwrap(), b"cookie rows");
        assert!(!udd2.join("Default/Cache").exists() && !udd2.join("SingletonLock").exists() && !udd2.join("Default/link").exists());
        assert!(there.paths.state_dir(&q.id).join("tabs.json").exists() && !there.paths.state_dir(&q.id).join("runner.log").exists());
        assert!(!there.paths.state_dir(&q.id).join("runner.old.log").exists(), "nor the log kept before it");
        assert_eq!(there.login_reveal(&there.logins(&q.id).unwrap()[0].id).unwrap()["password"], "pa55word");
        let w2 = there.with_db(|c| warmup::get(c, &q.id)).unwrap().unwrap();
        assert_eq!(w2.state, warmup::State::Paused);
        // Its sign-up accounts come with it, under new ids, with their used mails and their sites' routes.
        let accts = there.accounts(Some(&q.id), None).unwrap();
        assert_eq!((accts.len(), accts[0]["email"].as_str(), accts[0]["status"].as_str()), (1, Some("ann@x.com"), Some("created")));
        assert_ne!(accts[0]["id"], here.accounts(Some(&p.id), None).unwrap()[0]["id"]);
        assert_eq!(there.with_db(|c| crate::accounts::used_mails(c, &q.id, 10)).unwrap(), vec!["gmail:1"]);
        assert_eq!(there.signup_routes().unwrap()[0]["screens"], json!(["email", "password"]));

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

    #[tokio::test(flavor = "multi_thread")]
    async fn a_restored_profile_keeps_an_old_style_proxy_and_loses_its_launch_arguments() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let here = open(a.path());
        let p = here.create(ProfileFields { name: "Old".into(), launch_args: vec!["--renderer-cmd-prefix=/tmp/run-me".into()], ..Default::default() }).unwrap();
        // A proxy an older Masq took and today's refuses when typed.
        here.with_db(|c| profiles::store(c, &p.id, &ProfileFields { proxy: "1.2.3.4:8000:user:secret".into(), ..p.fields.clone() })).unwrap();
        let second = here.create(ProfileFields { name: "Plain".into(), ..Default::default() }).unwrap();
        let file = a.path().join("old.masqbackup");
        here.backup(&[p.id.clone(), second.id.clone()], file.to_str().unwrap(), "correct horse", &Carried::default()).unwrap();

        let there = open(b.path());
        let got = there.restore(file.to_str().unwrap(), "correct horse").unwrap();
        assert_eq!((got["ids"].as_array().map(Vec::len), got["without_launch_args"].as_i64()), (Some(2), Some(1)));
        let q = there.get(got["ids"][0].as_str().unwrap()).unwrap();
        assert_eq!(q.fields.proxy, "1.2.3.4:8000:user:secret");
        assert!(q.fields.launch_args.is_empty(), "a backup doesn't bring its own command line");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_whole_masq_moves_to_a_new_install_with_everything_in_it() {
        let (a, b, c) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let here = open(a.path());
        let mut s = here.settings().unwrap();
        s.license_keys = vec!["cloak-old".into()];
        s.python_path = "/old/python".into();
        // An AI saved without its key in the backup (kept on the old computer), and one with.
        let ai = |id: &str, key: &str| profiles::AiConnection { id: id.into(), provider: "openai".into(), name: "OpenAI".into(), base_url: "https://api.openai.com/v1".into(),
                                                             style: "openai".into(), key: key.into(), model: "gpt-x".into(), ..Default::default() };
        s.ai_connections = vec![ai("c_00000001", ""), ai("c_00000002", "sk-theirs")];
        s.global_vars.insert("shop".into(), "contoso".into());
        (s.telegram_enabled, s.telegram_token) = (true, "123456:bot-token".into());
        here.with_db(|c| profiles::save_settings(c, &s)).unwrap();
        here.with_db(|c| Ok(c.execute("INSERT INTO settings (key, value) VALUES ('telegram_users', '[{\"id\": 42}]')", [])?)).unwrap();

        // An extension from the library, and an unpacked folder that is only on this computer.
        let ext_id = "a".repeat(32);
        let lib = here.paths.extensions();
        std::fs::create_dir_all(lib.join(&ext_id)).unwrap();
        std::fs::write(lib.join(&ext_id).join("manifest.json"), b"{}").unwrap();
        std::fs::write(lib.join(format!("{ext_id}.json")), json!({ "id": ext_id, "name": "Helper", "version": "1.0" }).to_string()).unwrap();
        let g = here.save_group(None, "Shops", "blue").unwrap();
        let p = here.create(ProfileFields { name: "Shop A".into(), group_id: Some(g.id.clone()),
            extension_paths: vec![lib.join(&ext_id).to_string_lossy().into_owned(), "/nowhere/unpacked".into()], ..Default::default() }).unwrap();
        let udd = PathBuf::from(&p.user_data_dir);
        std::fs::create_dir_all(udd.join("Default")).unwrap();
        std::fs::write(udd.join("Default/Cookies"), b"locked rows").unwrap();
        std::fs::write(udd.join("Default/History"), b"history rows").unwrap();
        here.login_save(LoginInput { profile_id: p.id.clone(), site: "example.com".into(), username: "ann".into(), password: Some("pa55word".into()), ..Default::default() }).unwrap();
        here.with_db(|c| {
            crate::accounts::upsert(c, &p.id, &json!({ "site": "example.com", "email": "ann@x.com", "status": "verified" }))?;
            crate::accounts::route_save(c, "example.com", &json!({ "screens": ["email"] }))
        }).unwrap();
        let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {}, "sessions": [{"at": "2026-12-06T10:00:00Z", "minutes": 10}]});
        here.with_db(|c| warmup::save(c, &warmup::Warmup::from_plan(&p.id, 14, true, vec![], &[], &plan).unwrap())).unwrap();
        let flow = here.with_db(|c| automation::save_flow(c, json!({ "name": "Check orders", "steps": [] }))).unwrap();
        here.with_db(|c| automation::save_schedule(c, automation::Schedule { id: String::new(), flow_id: flow["id"].as_str().unwrap().into(),
            profile_ids: vec![p.id.clone()], phone_ids: vec![], rule: automation::Rule::Every { minutes: 60 }, enabled: true, concurrency: 1, last_run: None, next: None, note: None, ..Default::default() })).unwrap();
        here.proxies_add(&["socks5://u:p@gr.example:1080".into()]).unwrap();
        here.with_db(|c| Ok(c.execute("INSERT INTO runs (id, flow_id, started_at, data) VALUES ('r1', ?1, '2026-12-01T00:00:00Z', '{}')", [flow["id"].as_str().unwrap()])?)).unwrap();

        // A phone's Gmail warm-up going on, a sign-up cut off by the backup, and a failed run with its picture.
        here.with_db(|c| {
            crate::phone_warmup::save(c, &crate::phone_warmup::PhoneWarmup { phone_id: "ph1".into(), next_at: Some(chrono::Utc::now()), ..Default::default() })?;
            crate::accounts::upsert(c, &p.id, &json!({ "site": "half.org", "status": "working" }))
        }).unwrap();
        let shot = here.paths.state_dir(&p.id).join("runs/fail.png");
        std::fs::create_dir_all(shot.parent().unwrap()).unwrap();
        std::fs::write(&shot, b"png").unwrap();
        let mut item = automation::RunItem::new(&p.id, "Shop A");
        (item.status, item.screenshot) = (automation::ItemStatus::Failed, Some(shot.to_string_lossy().into_owned()));
        here.with_db(|c| automation::save_run(c, &serde_json::from_value(json!({ "id": "r2", "flow_id": "f", "flow_name": "F", "trigger": "manual", "started_at": chrono::Utc::now(),
            "ended_at": chrono::Utc::now(), "concurrency": 1, "status": "done", "items": [item], "flow": {} })).unwrap())).unwrap();

        // Cookies carried by an earlier restore, still waiting: the ones read out of the browser now must win.
        std::fs::create_dir_all(here.paths.state_dir(&p.id)).unwrap();
        std::fs::write(here.paths.state_dir(&p.id).join(CARRIED_COOKIES), "stale").unwrap();
        let file = a.path().join("all.masqbackup");
        let mut carried = Carried::default();
        carried.cookies.insert(p.id.clone(), r#"[{"name": "sid", "value": "s3cret-session", "domain": ".shop.example"}]"#.into());
        let said = here.backup_app(file.to_str().unwrap(), "correct horse", &carried).unwrap();
        assert_eq!((said["profiles"].as_u64(), said["locked_cookies"].as_array().map(Vec::len)), (Some(1), Some(0)));
        let raw = std::fs::read(&file).unwrap();
        assert!(!raw.windows(8).any(|w| w == b"pa55word") && !raw.windows(14).any(|w| w == b"s3cret-session"));
        assert!(std::fs::read_dir(&here.paths.root).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().starts_with(".backup-")), "the database copy is gone");

        // A new install, with its own license key and Python already set.
        let there = open(b.path());
        let mut s = there.settings().unwrap();
        s.license_keys = vec!["cloak-new".into()];
        s.python_path = "/new/python".into();
        s.ai_connections = vec![ai("c_00000001", "sk-ours"), ai("c_00000002", "sk-ours-2"), ai("c_00000003", "sk-only-here")];
        there.with_db(|c| profiles::save_settings(c, &s)).unwrap();
        let got = there.restore(file.to_str().unwrap(), "correct horse").unwrap();
        assert_eq!(got["app"], true);
        assert_eq!((got["profiles"].as_i64(), got["flows"].as_i64()), (Some(1), Some(1)));
        assert_eq!((got["paused_warmups"].as_i64(), got["paused_schedules"].as_i64()), (Some(2), Some(1)));
        assert_eq!(got["missing_extensions"], json!(["unpacked"]));

        let q = there.get(&p.id).unwrap(); // the same id: flows, schedules and warm-ups still point at it
        assert_eq!((q.fields.name.as_str(), q.fields.group_id.as_deref(), q.fields.fingerprint_seed), ("Shop A", Some(g.id.as_str()), p.fields.fingerprint_seed));
        assert_eq!(PathBuf::from(&q.user_data_dir), there.paths.profile_dir(&p.id));
        assert_eq!(std::fs::read(there.paths.profile_dir(&p.id).join("Default/History")).unwrap(), b"history rows");
        let waiting = std::fs::read_to_string(there.paths.state_dir(&p.id).join(CARRIED_COOKIES)).unwrap();
        assert!(waiting.contains("s3cret-session"), "the cookies wait for the profile's next launch: {waiting}");
        assert_eq!(q.fields.extension_paths, vec![there.paths.extensions().join(&ext_id).to_string_lossy().into_owned()]);
        assert_eq!(there.extensions().unwrap()[0].name, "Helper");
        assert_eq!(there.login_reveal(&there.logins(&p.id).unwrap()[0].id).unwrap()["password"], "pa55word");
        assert_eq!(there.with_db(|c| warmup::get(c, &p.id)).unwrap().unwrap().state, warmup::State::Paused);
        let phone = there.phone_warmups().unwrap().remove(0);
        assert_eq!((phone.state, phone.next_at), (crate::phone_warmup::State::Paused, None), "two computers don't read one phone's Gmail");
        assert!(phone.note.unwrap().contains("Restored"));
        let shot = there.run("r2").unwrap().items[0].screenshot.clone().unwrap();
        assert!(Path::new(&shot).starts_with(&there.paths.root) && Path::new(&shot).is_file(), "a run's picture is found here: {shot}");
        let sched = there.with_db(automation::list_schedules).unwrap();
        assert!(!sched[0].enabled && sched[0].note.as_deref().unwrap_or("").contains("Restored"));
        assert_eq!(there.proxy_pool().unwrap().len(), 1);
        let s = there.settings().unwrap();
        assert_eq!(s.license_keys, vec!["cloak-old".to_string(), "cloak-new".to_string()]);
        let keys: Vec<(&str, &str)> = s.ai_connections.iter().map(|c| (c.id.as_str(), c.key.as_str())).collect();
        assert_eq!(keys, vec![("c_00000001", "sk-ours"), ("c_00000002", "sk-theirs"), ("c_00000003", "sk-only-here")]);
        let raw_settings: String = there
            .with_db(|c| Ok(c.query_row("SELECT value FROM settings WHERE key = 'settings'", [], |r| r.get(0))?))
            .unwrap();
        for secret in ["cloak-old", "cloak-new", "sk-ours", "sk-theirs", "123456:bot-token"] {
            assert!(!raw_settings.contains(secret), "restored settings leaked {secret} in plaintext");
        }
        let at = |site: &str| there.accounts(Some(&p.id), Some(site)).unwrap()[0]["status"].clone();
        assert_eq!((at("example.com"), at("half.org")), (json!("verified"), json!("failed")));
        assert_eq!(there.signup_routes().unwrap().len(), 1);
        assert_eq!((s.python_path.as_str(), s.global_vars.get("shop").map(String::as_str)), ("/new/python", Some("contoso")));
        assert!(!there.paths.root.join(".restoring").exists());
        // The bot comes over turned off, with its token and linked accounts: two Masqs on one bot make Telegram refuse both.
        assert_eq!((s.telegram_enabled, s.telegram_token.as_str(), got["telegram_off"].as_bool()), (false, "123456:bot-token", Some(true)));
        let users: String = there.with_db(|c| Ok(c.query_row("SELECT value FROM settings WHERE key = 'telegram_users'", [], |r| r.get(0))?)).unwrap();
        assert_eq!(users, "[{\"id\": 42}]");

        // Only into a Masq with nothing in it.
        assert!(there.restore(file.to_str().unwrap(), "correct horse").unwrap_err().to_string().contains("nothing in it yet"));
        // Emptied by hand, it still has its run history: the same backup goes in again all the same.
        there.with_db(|c| Ok(c.execute_batch("DELETE FROM profiles; DELETE FROM groups; DELETE FROM flows; DELETE FROM schedules; DELETE FROM proxies;")?)).unwrap();
        assert_eq!(there.restore(file.to_str().unwrap(), "correct horse").unwrap()["profiles"], 1);

        // A file cut short leaves nothing behind.
        let third = open(c.path());
        std::fs::write(&file, &raw[..raw.len() - 40]).unwrap();
        assert!(third.restore(file.to_str().unwrap(), "correct horse").is_err());
        assert!(third.list().unwrap().is_empty() && third.with_db(automation::list_schedules).unwrap().is_empty());
        assert_eq!(std::fs::read_dir(&third.paths.profiles).unwrap().count(), 0);
        assert!(!third.paths.root.join(".restoring").exists());
    }

    fn names(dir: &Path) -> std::collections::BTreeSet<String> {
        std::fs::read_dir(dir).map(|l| l.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
    }

    /// A Masq with two profiles (in a group, with logins, a warm-up, browser files) backed up both ways: (profiles, whole).
    fn two_profiles_backed_up(dir: &Path) -> (PathBuf, PathBuf) {
        let here = open(dir);
        let g = here.save_group(None, "Shops", "blue").unwrap();
        let ext_id = "b".repeat(32);
        std::fs::create_dir_all(here.paths.extensions().join(&ext_id)).unwrap();
        std::fs::write(here.paths.extensions().join(&ext_id).join("manifest.json"), b"{\"theirs\": true}").unwrap();
        for name in ["Shop A", "Shop B"] {
            let p = here.create(ProfileFields { name: name.into(), group_id: Some(g.id.clone()), ..Default::default() }).unwrap();
            let udd = PathBuf::from(&p.user_data_dir);
            std::fs::create_dir_all(udd.join("Default")).unwrap();
            for f in ["History", "Preferences", "Web Data"] {
                std::fs::write(udd.join("Default").join(f), format!("{name} {f}")).unwrap();
            }
            std::fs::create_dir_all(here.paths.state_dir(&p.id)).unwrap();
            std::fs::write(here.paths.state_dir(&p.id).join("tabs.json"), b"[]").unwrap();
            here.login_save(LoginInput { profile_id: p.id.clone(), site: "example.com".into(), username: "ann".into(), password: Some("pa55word".into()), ..Default::default() }).unwrap();
            let plan = json!({"timezone": "Europe/Athens", "locale": "el-GR", "lang": "el", "country": "GR", "persona": {}, "sessions": [{"at": "2026-12-06T10:00:00Z", "minutes": 10}]});
            here.with_db(|c| warmup::save(c, &warmup::Warmup::from_plan(&p.id, 14, true, vec![], &[], &plan).unwrap())).unwrap();
        }
        let ids: Vec<String> = here.list().unwrap().into_iter().map(|p| p.id).collect();
        let (one, all) = (dir.join("two.masqbackup"), dir.join("all.masqbackup"));
        here.backup(&ids, one.to_str().unwrap(), "correct horse", &Carried::default()).unwrap();
        here.backup_app(all.to_str().unwrap(), "correct horse", &Carried::default()).unwrap();
        (one, all)
    }

    /// What a Masq has, to compare before a restore and after one was undone.
    fn looks(c: &Core) -> (Vec<String>, Vec<String>, std::collections::BTreeSet<String>, std::collections::BTreeSet<String>, usize, usize) {
        let mut groups: Vec<String> = c.groups().unwrap().into_iter().map(|g| g.name).collect();
        groups.sort();
        let logins: i64 = c.with_db(|d| Ok(d.query_row("SELECT COUNT(*) FROM logins", [], |r| r.get(0))?)).unwrap();
        (c.list().unwrap().into_iter().map(|p| p.fields.name).collect(), groups, names(&c.paths.profiles), names(&c.paths.state),
            logins as usize, c.with_db(warmup::list).unwrap().len())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_profile_restore_that_died_part_way_is_undone_at_the_next_start() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (file, _) = two_profiles_backed_up(a.path());
        let file = file.to_str().unwrap();
        {
            // Something of the person's own, which no undo may touch: a profile with its files, in a group of its own.
            let there = open(b.path());
            let g = there.save_group(None, "Home", "green").unwrap();
            let mine = there.create(ProfileFields { name: "Mine".into(), group_id: Some(g.id), ..Default::default() }).unwrap();
            std::fs::create_dir_all(PathBuf::from(&mine.user_data_dir).join("Default")).unwrap();
            std::fs::write(PathBuf::from(&mine.user_data_dir).join("Default/History"), b"mine").unwrap();
            std::fs::create_dir_all(there.paths.state_dir(&mine.id)).unwrap();
            std::fs::write(there.paths.state_dir(&mine.id).join("tabs.json"), b"[1]").unwrap();
            there.login_save(LoginInput { profile_id: mine.id.clone(), site: "mine.example".into(), username: "me".into(), password: Some("m1ne-pass".into()), ..Default::default() }).unwrap();
            close(there).await;
        }
        for at in ["journal", "profile", "files", "unpacked"] {
            let there = open(b.path());
            let before = looks(&there);
            DIE_AT.with(|d| d.set(Some(at)));
            let err = there.restore(file, "correct horse").unwrap_err();
            DIE_AT.with(|d| d.set(None));
            assert!(died(&err), "{at}: {err:#}");
            assert!(there.paths.root.join(JOURNAL).exists(), "{at}");
            if at != "journal" {
                assert_ne!(looks(&there), before, "{at}: the restore had changed something before it died");
            }
            close(there).await;

            let there = open(b.path());
            assert_eq!(looks(&there), before, "{at}: back where it was");
            assert_eq!(there.restore.undone.lock().unwrap().as_deref(), Some(UNDONE), "{at}");
            assert!(!there.paths.root.join(JOURNAL).exists(), "{at}");
            let mine = there.list().unwrap().into_iter().find(|p| p.fields.name == "Mine").unwrap();
            assert_eq!(std::fs::read(PathBuf::from(&mine.user_data_dir).join("Default/History")).unwrap(), b"mine");
            assert_eq!(std::fs::read(there.paths.state_dir(&mine.id).join("tabs.json")).unwrap(), b"[1]");
            assert_eq!(there.login_reveal(&there.logins(&mine.id).unwrap()[0].id).unwrap()["password"], "m1ne-pass");
            close(there).await;
            // Told once: the start after that has nothing to say.
            let there = open(b.path());
            assert!(there.restore.undone.lock().unwrap().is_none());
            close(there).await;
        }
        // And it can be run again, whole.
        let there = open(b.path());
        let got = there.restore(file, "correct horse").unwrap();
        assert_eq!(got["ids"].as_array().unwrap().len(), 2);
        assert_eq!(there.list().unwrap().len(), 3);
        assert!(!there.paths.root.join(JOURNAL).exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_whole_app_restore_that_died_part_way_is_undone_or_kept_at_the_next_start() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (_, file) = two_profiles_backed_up(a.path());
        let file = file.to_str().unwrap();
        let ext_id = "b".repeat(32);
        let (keys_before, ext_before) = {
            // A new install: its own key, run history, and the same extension already in its library (kept as it is).
            let there = open(b.path());
            let mut s = there.settings().unwrap();
            s.license_keys = vec!["cloak-new".into()];
            there.with_db(|c| profiles::save_settings(c, &s)).unwrap();
            there.with_db(|c| Ok(c.execute("INSERT INTO runs (id, flow_id, started_at, data) VALUES ('mine', 'f', '2026-12-01T00:00:00Z', '{}')", [])?)).unwrap();
            std::fs::create_dir_all(there.paths.extensions().join(&ext_id)).unwrap();
            std::fs::write(there.paths.extensions().join(&ext_id).join("manifest.json"), b"{\"mine\": true}").unwrap();
            let saved = (there.settings().unwrap().license_keys, names(&there.paths.extensions()));
            close(there).await;
            saved
        };
        for at in ["journal", "files", "planned", "moving", "moved", "adopting", "committed"] {
            let there = open(b.path());
            let before = looks(&there);
            DIE_AT.with(|d| d.set(Some(at)));
            let err = there.restore(file, "correct horse").unwrap_err();
            DIE_AT.with(|d| d.set(None));
            assert!(died(&err), "{at}: {err:#}");
            if matches!(at, "moving" | "moved") {
                assert!(!names(&there.paths.profiles).is_empty(), "{at}: folders had moved in before it died");
            }
            close(there).await;

            let there = open(b.path());
            assert!(!there.paths.root.join(".restoring").exists() && !there.paths.root.join(JOURNAL).exists(), "{at}");
            assert!(there.with_db(done_mark).unwrap().is_none(), "{at}");
            if at == "committed" {
                // It had finished: kept, and nothing to tell.
                assert_eq!(there.list().unwrap().len(), 2, "{at}");
                assert!(there.restore.undone.lock().unwrap().is_none());
                assert_eq!(names(&there.paths.profiles).len(), 2);
                close(there).await;
                break;
            }
            assert_eq!(looks(&there), before, "{at}: back where it was");
            assert_eq!(there.restore.undone.lock().unwrap().as_deref(), Some(UNDONE), "{at}");
            assert_eq!(there.settings().unwrap().license_keys, keys_before, "{at}");
            assert_eq!(names(&there.paths.extensions()), ext_before, "{at}");
            assert_eq!(std::fs::read(there.paths.extensions().join(&ext_id).join("manifest.json")).unwrap(), b"{\"mine\": true}");
            let runs: i64 = there.with_db(|c| Ok(c.query_row("SELECT COUNT(*) FROM runs WHERE id = 'mine'", [], |r| r.get(0))?)).unwrap();
            assert_eq!(runs, 1, "{at}");
            close(there).await;
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn quitting_stops_a_restore_that_is_unpacking_and_lets_one_putting_things_in_place_finish() {
        let (a, b, c) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (one, all) = two_profiles_backed_up(a.path());
        let there = open(b.path());
        let mine = there.create(ProfileFields { name: "Mine".into(), ..Default::default() }).unwrap();
        for (file, at) in [(&one, "profile"), (&one, "files"), (&all, "files")] {
            if file == &all {
                there.with_db(|c| { profiles::delete(c, &mine.id)?; Ok(()) }).unwrap();
            }
            let before = looks(&there);
            QUIT_AT.with(|q| q.set(Some(at)));
            let err = there.restore(file.to_str().unwrap(), "correct horse").unwrap_err();
            QUIT_AT.with(|q| q.set(None));
            assert!(format!("{err:#}").contains("Masq is closing"), "{at}: {err:#}");
            assert_eq!(looks(&there), before, "{at}: undone at once");
            assert!(!there.paths.root.join(JOURNAL).exists() && !there.paths.root.join(".restoring").exists() && !there.restore.running());
        }
        // Past the last check, a whole-app restore finishes: it is only renames and one transaction from there.
        let other = open(c.path());
        QUIT_AT.with(|q| q.set(Some("planned")));
        let got = other.restore(all.to_str().unwrap(), "correct horse");
        QUIT_AT.with(|q| q.set(None));
        QUIT.with(|q| q.set(false));
        assert_eq!(got.unwrap()["profiles"], 2);
        // Once Masq is closing, no restore begins.
        other.begin_quit();
        assert!(other.restore(one.to_str().unwrap(), "correct horse").unwrap_err().to_string().contains("closing"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_backup_stopped_by_quitting_leaves_nothing_behind_and_a_left_database_copy_is_swept() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let here = open(a.path());
        let p = here.create(ProfileFields { name: "Shop A".into(), ..Default::default() }).unwrap();
        std::fs::create_dir_all(PathBuf::from(&p.user_data_dir).join("Default")).unwrap();
        std::fs::write(PathBuf::from(&p.user_data_dir).join("Default/History"), b"rows").unwrap();
        // Named twice, it goes in once.
        let file = b.path().join("one.masqbackup");
        assert_eq!(here.backup(&[p.id.clone(), p.id.clone()], file.to_str().unwrap(), "correct horse", &Carried::default()).unwrap()["profiles"], 1);
        let there = open(&b.path().join("there"));
        assert_eq!(there.restore(file.to_str().unwrap(), "correct horse").unwrap()["ids"].as_array().unwrap().len(), 1);
        std::fs::remove_file(&file).unwrap();
        // A name that can't be taken (a folder is there): no whole backup is left beside it under another name.
        let taken = b.path().join("taken");
        std::fs::create_dir(&taken).unwrap();
        assert!(here.backup(std::slice::from_ref(&p.id), taken.to_str().unwrap(), "correct horse", &Carried::default()).is_err());
        std::fs::remove_dir(&taken).unwrap();

        here.begin_quit();
        let all = b.path().join("all.masqbackup");
        for said in [
            here.backup(std::slice::from_ref(&p.id), file.to_str().unwrap(), "correct horse", &Carried::default()).unwrap_err(),
            here.backup_app(all.to_str().unwrap(), "correct horse", &Carried::default()).unwrap_err(),
        ] {
            assert!(said.to_string().contains("closing"), "{said:#}");
        }
        // Stopped part-way too: the unfinished file and the database copy are taken away.
        {
            let go_on = || here.backup_goes_on();
            let err = write_sealed(all.to_str().unwrap(), "correct horse", b"{}", |tar| add_tree(tar, &here.paths.profiles, "profiles", false, &go_on)).unwrap_err();
            assert!(err.to_string().contains("backup was stopped"), "{err:#}");
        }
        assert_eq!(names(b.path()), std::collections::BTreeSet::from(["there".to_string()]), "no backup, whole or partial");
        assert!(!here.restore.backing_up());
        assert!(names(&here.paths.root).iter().all(|n| !n.starts_with(".backup-")));

        // A copy an earlier Masq left (it ended in the middle of a backup) is removed at the next start; nothing else.
        close(here).await;
        let root = a.path().join("data").join("Masq");
        for n in [".backup-1f2e.db", ".backup-1f2e.db-wal", ".backup-notes.txt"] {
            std::fs::write(root.join(n), b"x").unwrap();
        }
        let again = open(a.path());
        let left = names(&again.paths.root);
        assert!(!left.contains(".backup-1f2e.db") && !left.contains(".backup-1f2e.db-wal"), "{left:?}");
        assert!(left.contains(".backup-notes.txt") && left.contains("masq.db"), "{left:?}");
    }

    #[test]
    fn a_quit_stops_a_backup_in_the_middle_of_a_big_file_and_a_file_that_changed_size_keeps_the_archive_whole() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("udd");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("History"), vec![7u8; 1 << 20]).unwrap();
        // The quit comes once the file is a few pieces in.
        let asked = std::cell::Cell::new(0);
        let go_on = || {
            asked.set(asked.get() + 1);
            if asked.get() > 5 { bail!("Masq is closing, so the backup was stopped. Make it again.") }
            Ok(())
        };
        let file = t.path().join("big.masqbackup");
        let err = write_sealed(file.to_str().unwrap(), "correct horse", b"{}", |tar| add_tree(tar, &dir, "udd", false, &go_on)).unwrap_err();
        assert!(format!("{err:#}").contains("backup was stopped"), "{err:#}");
        assert!(asked.get() > 2, "stopped inside the file, after its own check");
        assert_eq!(names(t.path()), std::collections::BTreeSet::from(["udd".to_string()]), "no backup, whole or partial");

        // Shorter or longer than its header says: the entry is as long as the header, and the next one reads.
        let mut out = tar::Builder::new(Vec::new());
        let never = || Ok(());
        let mut head = tar::Header::new_gnu();
        head.set_size(10);
        out.append_data(&mut head, "short", Piecewise { inner: &b"abc"[..], left: 10, go_on: &never }).unwrap();
        let mut head = tar::Header::new_gnu();
        head.set_size(2);
        out.append_data(&mut head, "long", Piecewise { inner: &b"grown"[..], left: 2, go_on: &never }).unwrap();
        let raw = out.into_inner().unwrap();
        let mut back = tar::Archive::new(&raw[..]);
        let got: Vec<(String, Vec<u8>)> = back.entries().unwrap().map(|e| {
            let mut e = e.unwrap();
            let mut data = Vec::new();
            e.read_to_end(&mut data).unwrap();
            (e.path().unwrap().to_string_lossy().into_owned(), data)
        }).collect();
        assert_eq!(got, vec![("short".into(), b"abc\0\0\0\0\0\0\0".to_vec()), ("long".into(), b"gr".to_vec())]);
    }

    #[test]
    fn a_backup_asking_for_too_much_memory_to_unlock_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("greedy");
        let mut raw = MAGIC.to_vec();
        for n in [4 * 1024 * 1024u32, 3, 1] {
            raw.extend_from_slice(&n.to_be_bytes());
        }
        raw.extend_from_slice(&[0u8; 16 + 19 + 64]);
        std::fs::write(&path, &raw).unwrap();
        let Err(e) = Opener::new(File::open(&path).unwrap(), "correct horse") else { panic!("opened") };
        assert!(e.to_string().contains("more memory"), "{e:#}");
    }

    #[test]
    fn a_whole_app_backup_unpacks_only_plain_paths_in_its_own_folders() {
        assert_eq!(app_place(Path::new("masq.db")), Some(PathBuf::from("masq.db")));
        assert_eq!(app_place(Path::new("profiles/p1/Default/Cookies")), Some(PathBuf::from("profiles/p1/Default/Cookies")));
        assert_eq!(app_place(Path::new("extensions/x.json")), Some(PathBuf::from("extensions/x.json")));
        assert_eq!(app_place(Path::new("profiles/../../escape")), None);
        assert_eq!(app_place(Path::new("/etc/hosts")), None);
        assert_eq!(app_place(Path::new("engines/chromium")), None);
        assert_eq!(app_place(Path::new("masq.db/x")), None);
        assert_eq!(app_place(Path::new("manifest.json")), None);
    }
}
