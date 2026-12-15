//! Profiles, groups and settings persistence.
use crate::db::Missing;
use crate::paths::Paths;
use anyhow::{anyhow, bail, Result};
use rand::Rng;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const SEED_MIN: i64 = 10000;
pub const SEED_MAX: i64 = 99999;

/// Browser engines a profile can run on. Only CloakBrowser needs a license key.
pub const ENGINE_CLOAK: &str = "cloak";
pub const ENGINE_CHROMIUM: &str = "aliasmode-chromium";
pub const ENGINE_FIREFOX: &str = "aliasmode-firefox";
/// Licensed builds only: needs the Clearcote key from Settings.
pub const ENGINE_CLEARCOTE: &str = "clearcote";

pub fn random_seed() -> i64 {
    rand::thread_rng().gen_range(SEED_MIN..=SEED_MAX)
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Tag {
    pub tag: String,
    pub color: String,
}

/// Everything the user edits. Missing fields fall back to `Default` when loading.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ProfileFields {
    pub name: String,
    /// `cloak` (CloakBrowser), `aliasmode-chromium`, `aliasmode-firefox` or `clearcote`.
    pub engine: String,
    pub group_id: Option<String>,
    pub fingerprint_seed: i64,
    pub proxy: String,
    pub timezone: String,
    pub locale: String,
    pub geoip: bool,
    pub screen_w: i64,
    pub screen_h: i64,
    pub gpu_mode: String,
    pub gpu_vendor: String,
    pub gpu_renderer: String,
    pub humanize: bool,
    pub human_preset: String,
    pub auto_launch: bool,
    pub capture_preview: bool,
    pub restore_tabs: bool,
    pub allow_3p_cookies: bool,
    pub transparent_proxy: bool,
    pub portable_cookies: bool,
    pub search_engine: String,
    pub tags: Vec<Tag>,
    pub extension_paths: Vec<String>,
    pub launch_args: Vec<String>,
    pub start_urls: Vec<String>,
    pub notes: String,
}

impl Default for ProfileFields {
    fn default() -> Self {
        ProfileFields {
            name: "New Profile".into(),
            engine: ENGINE_CLOAK.into(),
            group_id: None,
            fingerprint_seed: random_seed(),
            proxy: String::new(),
            timezone: String::new(),
            locale: String::new(),
            geoip: true,
            screen_w: 1920,
            screen_h: 1080,
            gpu_mode: "auto".into(),
            gpu_vendor: String::new(),
            gpu_renderer: String::new(),
            humanize: false,
            human_preset: "default".into(),
            auto_launch: false,
            capture_preview: true,
            restore_tabs: true,
            allow_3p_cookies: true,
            transparent_proxy: false,
            portable_cookies: false,
            search_engine: "google".into(),
            tags: vec![],
            extension_paths: vec![],
            launch_args: vec![],
            start_urls: vec![],
            notes: String::new(),
        }
    }
}

impl ProfileFields {
    pub fn needs_license(&self) -> bool {
        self.engine == ENGINE_CLOAK
    }

    fn validate(&mut self) -> Result<()> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            bail!("Profile name is required");
        }
        if !(SEED_MIN..=SEED_MAX).contains(&self.fingerprint_seed) {
            bail!("Fingerprint seed must be between {SEED_MIN} and {SEED_MAX}");
        }
        if !(320..=7680).contains(&self.screen_w) || !(240..=4320).contains(&self.screen_h) {
            bail!("Screen resolution is out of range");
        }
        if !matches!(self.gpu_mode.as_str(), "auto" | "custom") {
            bail!("Unknown GPU mode");
        }
        if !matches!(self.engine.as_str(), ENGINE_CLOAK | ENGINE_CHROMIUM | ENGINE_FIREFOX | ENGINE_CLEARCOTE) {
            bail!("Unknown browser engine");
        }
        if !matches!(self.human_preset.as_str(), "default" | "careful") {
            bail!("Unknown human preset");
        }
        self.proxy = self.proxy.trim().to_string();
        check_proxy(&self.proxy)?;
        Ok(())
    }
}

/// A proxy address the runner can use: `scheme://user:pass@host:port`, or `host:port` for an HTTP one. Refused here,
/// where every save, bulk create and Change Proxy passes, rather than at each launch. The address itself is never in
/// the message: it may hold a password.
pub fn check_proxy(proxy: &str) -> Result<()> {
    if proxy.is_empty() {
        return Ok(());
    }
    let (scheme, rest) = proxy.split_once("://").unwrap_or(("http", proxy));
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https" | "socks5" | "socks5h" | "socks4") {
        // Only a real scheme is repeated: with none written, what stands before a "://" can be the login.
        if scheme.len() <= 12 && scheme.bytes().all(|b| b.is_ascii_alphanumeric()) {
            bail!("Masq can't use a {scheme}:// proxy. Use http://, https://, socks5:// or socks4://.");
        }
        bail!("Masq can't use this kind of proxy. Use http://, https://, socks5:// or socks4://.");
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if !authority.contains('@') && rest[authority.len()..].contains('@') {
        // The login was cut short at one of those characters, as the browser would cut it too.
        bail!("The proxy's user name or password has a /, ? or # in it. Write them as %2F, %3F and %23.");
    }
    let host_port = authority.rsplit_once('@').map_or(authority, |(_, hp)| hp);
    let (host, port) = if let Some(v6) = host_port.strip_prefix('[') {
        let (h, after) = v6.split_once(']').ok_or_else(|| anyhow!("The proxy's address isn't complete (a ] is missing)."))?;
        if !after.is_empty() && !after.starts_with(':') {
            bail!("The proxy's address has something after the ] that isn't a port.");
        }
        (h, after.strip_prefix(':'))
    } else if host_port.matches(':').count() > 1 {
        bail!("This proxy looks like host:port:user:pass. Write it as http://user:pass@host:port (or socks5://user:pass@host:port).");
    } else {
        match host_port.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (host_port, None),
        }
    };
    if host.is_empty() {
        bail!("The proxy has no host. Write it as scheme://user:pass@host:port.");
    }
    if let Some(p) = port {
        if p.parse::<u16>().map_or(true, |n| n == 0) {
            bail!("The proxy's port isn't a number from 1 to 65535.");
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Profile {
    pub id: String,
    pub user_data_dir: String,
    pub created_at: String,
    pub updated_at: String,
    pub last_launched_at: Option<String>,
    /// When a flow or a warm-up last started in this profile, and its name ("Warm-up" for a warm-up session).
    #[serde(default)]
    pub last_run_at: Option<String>,
    #[serde(default)]
    pub last_run_name: Option<String>,
    #[serde(flatten)]
    pub fields: ProfileFields,
}

fn row_to_profile(r: &rusqlite::Row) -> rusqlite::Result<Profile> {
    let data: String = r.get(1)?;
    let fields = serde_json::from_str(&data)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(1, rusqlite::types::Type::Text, Box::new(e)))?;
    Ok(Profile {
        id: r.get(0)?,
        user_data_dir: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
        last_launched_at: r.get(5)?,
        last_run_at: r.get(6)?,
        last_run_name: r.get(7)?,
        fields,
    })
}

const SELECT: &str = "SELECT id, data, user_data_dir, created_at, updated_at, last_launched_at, last_run_at, last_run_name FROM profiles";

pub fn list(conn: &Connection) -> Result<Vec<Profile>> {
    let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY created_at, id"))?;
    let rows = stmt.query_map([], row_to_profile)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Profile> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], row_to_profile)
        .optional()?
        .ok_or_else(|| Missing("Profile not found").into())
}

pub fn create(conn: &Connection, paths: &Paths, fields: ProfileFields) -> Result<Profile> {
    create_as(conn, paths, &uuid::Uuid::new_v4().to_string(), fields)
}

/// `create` with the id chosen beforehand: a restore writes down the ids it is about to make before it makes them.
pub fn create_as(conn: &Connection, paths: &Paths, id: &str, mut fields: ProfileFields) -> Result<Profile> {
    fields.validate()?;
    check_group(conn, fields.group_id.as_deref())?;
    let udd = paths.profile_dir(id).to_string_lossy().into_owned();
    let ts = now();
    conn.execute(
        "INSERT INTO profiles (id, data, user_data_dir, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, serde_json::to_string(&fields)?, udd, ts],
    )?;
    get(conn, id)
}

/// The tag a finished warm-up gives its profile.
pub const WARMED_TAG: &str = "Warmed";

/// Points each profile at its folder under today's profiles folder. A profile's folder is always named by its id,
/// but the stored path is absolute, so a home folder that moved (Migration Assistant, a new account name) would
/// otherwise leave every profile refused as "outside the app's profiles folder".
pub fn rehome(conn: &Connection, paths: &Paths) -> Result<usize> {
    let rows: Vec<(String, String)> = conn.prepare("SELECT id, user_data_dir FROM profiles")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut moved = 0;
    for (id, udd) in rows {
        let here = paths.profile_dir(&id);
        // By either slash: a backup of a Windows Masq, restored on a Mac, brings paths this system doesn't split.
        let ours = udd.rsplit(['/', '\\']).next() == Some(id.as_str());
        if ours && std::path::Path::new(&udd) != here {
            conn.execute("UPDATE profiles SET user_data_dir = ?2 WHERE id = ?1", params![id, here.to_string_lossy()])?;
            moved += 1;
        }
    }
    Ok(moved)
}

pub fn update(conn: &Connection, id: &str, mut fields: ProfileFields) -> Result<Profile> {
    fields.validate()?;
    check_group(conn, fields.group_id.as_deref())?;
    store(conn, id, &fields)
}

/// Writes a profile's settings as they are. For changes that touch nothing `validate` looks at (its group, its
/// seed, a tag): a profile saved by an older Masq with a proxy written a way that is refused today can still be
/// moved, reseeded and tagged, and says what is wrong only when it is edited or launched.
pub fn store(conn: &Connection, id: &str, fields: &ProfileFields) -> Result<Profile> {
    let n = conn.execute(
        "UPDATE profiles SET data = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, serde_json::to_string(fields)?, now()],
    )?;
    if n == 0 {
        bail!(Missing("Profile not found"));
    }
    get(conn, id)
}

/// Removes the row. The caller owns moving the profile's files to the Trash.
pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM profiles WHERE id = ?1", [id])?;
    Ok(())
}

pub fn mark_launched(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("UPDATE profiles SET last_launched_at = ?2 WHERE id = ?1", params![id, now()])?;
    Ok(())
}

/// `name`: the flow's name, or "Warm-up".
pub fn mark_run(conn: &Connection, id: &str, name: &str) -> Result<()> {
    conn.execute("UPDATE profiles SET last_run_at = ?2, last_run_name = ?3 WHERE id = ?1", params![id, now(), name])?;
    Ok(())
}

/// Copies settings with a fresh fingerprint; browser data is not copied.
pub fn clone(conn: &Connection, paths: &Paths, id: &str) -> Result<Profile> {
    let mut fields = get(conn, id)?.fields;
    fields.name = format!("{} (copy)", fields.name);
    fields.fingerprint_seed = random_seed();
    fields.tags.retain(|t| t.tag != WARMED_TAG); // the copy starts with no browsing history
    create(conn, paths, fields)
}

#[derive(Deserialize, Debug)]
pub struct BulkSpec {
    pub count: usize,
    pub name_prefix: String,
    /// One proxy per entry, assigned round-robin.
    pub proxies: Vec<String>,
    pub group_id: Option<String>,
    /// Profile whose settings are used as the template (seed is always fresh).
    pub template_id: Option<String>,
    /// How many profiles get each engine, in this order (Profile 1.. take the first entry). Their counts add up to
    /// `count`. Empty: every profile keeps the template's engine.
    #[serde(default)]
    pub engines: Vec<EngineCount>,
}

#[derive(Deserialize, Debug)]
pub struct EngineCount {
    pub engine: String,
    pub count: usize,
}

pub fn bulk_create(conn: &Connection, paths: &Paths, spec: BulkSpec) -> Result<Vec<Profile>> {
    if spec.count == 0 || spec.count > 500 {
        bail!("Count must be between 1 and 500");
    }
    let prefix = spec.name_prefix.trim();
    let prefix = if prefix.is_empty() { "Profile" } else { prefix };
    if !spec.engines.is_empty() && spec.engines.iter().map(|e| e.count).sum::<usize>() != spec.count {
        bail!("The browser counts must add up to {}", spec.count);
    }
    // One engine per profile, in order; the engine itself is checked when each profile is saved.
    let engines: Vec<&str> = spec.engines.iter().flat_map(|e| std::iter::repeat_n(e.engine.as_str(), e.count)).collect();
    let proxies: Vec<&str> = spec.proxies.iter().map(|p| p.trim()).filter(|p| !p.is_empty()).collect();
    let mut template = match &spec.template_id {
        Some(id) => get(conn, id)?.fields,
        None => ProfileFields::default(),
    };
    template.tags.retain(|t| t.tag != WARMED_TAG); // new profiles have no browsing history
    let tx = conn.unchecked_transaction()?;
    let mut out = Vec::with_capacity(spec.count);
    for i in 0..spec.count {
        let mut fields = template.clone();
        fields.name = format!("{prefix} {}", i + 1);
        fields.fingerprint_seed = random_seed();
        fields.group_id = spec.group_id.clone();
        if let Some(engine) = engines.get(i) {
            fields.engine = (*engine).to_string();
        }
        if !proxies.is_empty() {
            fields.proxy = proxies[i % proxies.len()].to_string();
        }
        out.push(create(&tx, paths, fields)?);
    }
    tx.commit()?;
    Ok(out)
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub color: String,
}

fn check_group(conn: &Connection, group_id: Option<&str>) -> Result<()> {
    if let Some(g) = group_id {
        let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM groups WHERE id = ?1)", [g], |r| r.get(0))?;
        if !exists {
            bail!(Missing("Group not found"));
        }
    }
    Ok(())
}

pub fn list_groups(conn: &Connection) -> Result<Vec<Group>> {
    let mut stmt = conn.prepare("SELECT id, name, color FROM groups ORDER BY name COLLATE NOCASE")?;
    let rows = stmt.query_map([], |r| Ok(Group { id: r.get(0)?, name: r.get(1)?, color: r.get(2)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn save_group(conn: &Connection, id: Option<String>, name: &str, color: &str) -> Result<Group> {
    let name = name.trim();
    if name.is_empty() {
        bail!("Group name is required");
    }
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    conn.execute(
        "INSERT INTO groups (id, name, color) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color",
        params![id, name, color],
    )?;
    Ok(Group { id, name: name.into(), color: color.into() })
}

/// Deletes the group; its profiles become ungrouped.
pub fn delete_group(conn: &Connection, id: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let members: Vec<String> = list(&tx)?
        .into_iter()
        .filter(|p| p.fields.group_id.as_deref() == Some(id))
        .map(|p| p.id)
        .collect();
    move_to_group(&tx, &members, None)?;
    tx.execute("DELETE FROM groups WHERE id = ?1", [id])?;
    tx.commit()?;
    Ok(())
}

/// Moves profiles into a group, or out of any with None. All of them move, or none.
pub fn set_group(conn: &Connection, ids: &[String], group_id: Option<String>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    move_to_group(&tx, ids, group_id)?;
    tx.commit()?;
    Ok(())
}

fn move_to_group(conn: &Connection, ids: &[String], group_id: Option<String>) -> Result<()> {
    check_group(conn, group_id.as_deref())?;
    for id in ids {
        let mut fields = get(conn, id)?.fields;
        fields.group_id = group_id.clone();
        store(conn, id, &fields)?;
    }
    Ok(())
}

/// Gives each profile a new fingerprint seed, never the one it had. All of them change, or none.
pub fn reseed(conn: &Connection, ids: &[String]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        let mut fields = get(&tx, id)?.fields;
        let old = fields.fingerprint_seed;
        while fields.fingerprint_seed == old {
            fields.fingerprint_seed = random_seed();
        }
        store(&tx, id, &fields)?;
    }
    tx.commit()?;
    Ok(())
}

/// Takes an extension folder out of every profile that loads it, and answers which ones did.
pub fn drop_extension(conn: &Connection, path: &str) -> Result<Vec<String>> {
    let tx = conn.unchecked_transaction()?;
    let mut changed = vec![];
    for mut p in list(&tx)? {
        let before = p.fields.extension_paths.len();
        p.fields.extension_paths.retain(|x| x != path);
        if p.fields.extension_paths.len() != before {
            store(&tx, &p.id, &p.fields)?;
            changed.push(p.id);
        }
    }
    tx.commit()?;
    Ok(changed)
}

/// Gives each listed profile the proxy beside it; an empty one means a direct connection. All of them change, or none.
pub fn set_proxies(conn: &Connection, proxies: &[(String, String)]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (id, proxy) in proxies {
        let mut fields = get(&tx, id)?.fields;
        fields.proxy = proxy.clone();
        update(&tx, id, fields)?;
    }
    tx.commit()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    /// CloakBrowser keys. Each running profile holds one, so this is also the parallel-launch limit.
    pub license_keys: Vec<String>,
    /// Single key from older versions; read once and moved into `license_keys`.
    #[serde(skip_serializing)]
    pub license_key: String,
    pub release_channel: String,
    /// Clearcote keys (`cc_lic_…`). Each admits its plan's number of browsers (one on a free key).
    pub clearcote_keys: Vec<String>,
    /// Single Clearcote key from the previous version; read once and moved into `clearcote_keys`.
    #[serde(skip_serializing)]
    pub clearcote_key: String,
    pub python_path: String,
    pub api_enabled: bool,
    pub api_port: u16,
    pub api_token: String,
    /// Values every flow can read as `globals.name`.
    pub global_vars: std::collections::BTreeMap<String, String>,
    /// The person's own Mobilerun API key (`dr_sk_…`), for cloud phones. Empty: no phones.
    pub mobilerun_key: String,
    /// The person's own Clearcote API key (`cc_live_…`), for cloud browsers. Not a license key. Empty: none.
    pub clearcote_api_key: String,
    /// The person's own Claude API key (`sk-ant-…`), for the AI flow maker and Ask AI steps. Empty: no AI.
    pub claude_api_key: String,
    /// The Claude model the AI uses.
    pub ai_model: String,
    /// How much it thinks before it answers: low, medium, high, xhigh or max.
    pub ai_effort: String,
    /// The most one AI chat may spend, in US dollars, before it stops to ask. 0: no limit.
    pub ai_budget: f64,
    /// The AI asks before it does anything in a browser (presses, types, runs a flow).
    pub ai_ask_first: bool,
    /// The person's own Telegram bot answers the accounts they linked (see telegram.rs).
    pub telegram_enabled: bool,
    /// Its token from @BotFather. Empty: no bot.
    pub telegram_token: String,
    /// Tell the linked accounts how every run ended (and when one waits on a bot check), not only runs started there.
    pub telegram_notify: bool,
    /// The person's own captcha service for Solve captcha steps (captcha.rs): 2captcha, anticaptcha, capsolver; empty: none.
    pub captcha_provider: String,
    pub captcha_key: String,
    /// The most service solves one run may pay for (each profile's run counts on its own). 0: none.
    pub captcha_max_paid: u32,
    /// 2Captcha only: it solves through the profile's own proxy, so it is given that proxy's address and login.
    pub captcha_share_proxy: bool,
    /// Solve captchas while I browse: in profiles the person opens, a reCAPTCHA or Turnstile that shows is solved
    /// at once, and again after a mis-click closes it (runner/captcha.py Watcher). Never in warm-up or a flow's launch.
    pub captcha_auto: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            license_keys: Vec::new(),
            license_key: String::new(),
            release_channel: "stable".into(),
            clearcote_keys: Vec::new(),
            clearcote_key: String::new(),
            python_path: "python3".into(),
            api_enabled: false,
            api_port: 35100,
            api_token: new_token(),
            global_vars: Default::default(),
            mobilerun_key: String::new(),
            clearcote_api_key: String::new(),
            claude_api_key: String::new(),
            ai_model: AI_MODELS[0].into(),
            ai_effort: "high".into(),
            ai_budget: 5.0,
            ai_ask_first: true,
            telegram_enabled: false,
            telegram_token: String::new(),
            telegram_notify: true,
            captcha_provider: String::new(),
            captcha_key: String::new(),
            captcha_max_paid: crate::captcha::DEFAULT_MAX_PAID,
            captcha_share_proxy: false,
            captcha_auto: false,
        }
    }
}

/// The Claude models the AI offers, the default first.
pub const AI_MODELS: [&str; 4] = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5"];
const AI_EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// Checks the AI settings before a save: a Claude key looks like one, the model and effort are ones Masq knows.
pub fn check_ai(s: &mut Settings) -> Result<()> {
    s.claude_api_key = s.claude_api_key.trim().to_string();
    if !s.claude_api_key.is_empty() && (!s.claude_api_key.starts_with("sk-ant-") || s.claude_api_key.chars().any(char::is_whitespace)) {
        bail!("A Claude API key starts with sk-ant-. Make one at platform.claude.com under API Keys.");
    }
    if !AI_MODELS.contains(&s.ai_model.as_str()) {
        s.ai_model = AI_MODELS[0].into();
    }
    if !AI_EFFORTS.contains(&s.ai_effort.as_str()) {
        s.ai_effort = "high".into();
    }
    if !s.ai_budget.is_finite() || s.ai_budget < 0.0 {
        bail!("The most a chat may spend can't be below 0.");
    }
    Ok(())
}

pub fn new_token() -> String {
    let bytes: [u8; 24] = rand::thread_rng().gen();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn load_settings(conn: &Connection) -> Result<Settings> {
    let raw: Option<String> =
        conn.query_row("SELECT value FROM settings WHERE key = 'settings'", [], |r| r.get(0)).optional()?;
    match raw {
        Some(s) => {
            let mut s: Settings = serde_json::from_str(&s)?;
            let legacy = std::mem::take(&mut s.license_key);
            if !legacy.trim().is_empty() && !s.license_keys.iter().any(|k| k == legacy.trim()) {
                s.license_keys.insert(0, legacy.trim().to_string());
            }
            let legacy = std::mem::take(&mut s.clearcote_key);
            if !legacy.trim().is_empty() && !s.clearcote_keys.iter().any(|k| k == legacy.trim()) {
                s.clearcote_keys.insert(0, legacy.trim().to_string());
            }
            Ok(s)
        }
        None => {
            let s = Settings::default();
            save_settings(conn, &s)?; // persist the generated API token
            Ok(s)
        }
    }
}

/// Trims keys, drops blanks and duplicates (keeping order), and rejects malformed ones.
pub fn normalize_keys(keys: &[String]) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for k in keys.iter().map(|k| k.trim()).filter(|k| !k.is_empty()) {
        if k.chars().any(char::is_whitespace) {
            bail!("A license key can't contain spaces");
        }
        if !out.iter().any(|x| x == k) {
            out.push(k.to_string());
        }
    }
    Ok(out)
}

pub fn save_settings(conn: &Connection, s: &Settings) -> Result<()> {
    if !matches!(s.release_channel.as_str(), "stable" | "preview") {
        bail!("Release channel must be stable or preview");
    }
    if s.api_token.len() < 16 {
        bail!("API token is too short");
    }
    if s.api_port == 0 {
        bail!("The Automation API's port must be a number from 1 to 65535");
    }
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('settings', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [serde_json::to_string(s)?],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> Paths {
        Paths::new("/data".into(), "/cache".into())
    }

    #[test]
    fn proxies_the_runner_cant_use_are_refused_when_saved() {
        for ok in ["", "http://u:p@h:8080", "socks5h://u:p%40x@h:1080", "h:3128", "https://h", "http://[::1]:8080", "socks5://h:1080/"] {
            assert!(check_proxy(ok).is_ok(), "{ok}");
        }
        let provider = check_proxy("1.2.3.4:8000:user:secret").unwrap_err().to_string();
        assert!(provider.contains("host:port:user:pass") && !provider.contains("secret"), "{provider}");
        assert!(check_proxy("http://u:p@h:99999").is_err() && check_proxy("ftp://h:21").is_err() && check_proxy("http://u:p@:80").is_err());
        // A login the browser would cut short says so, and never repeats itself.
        for cut in ["http://user:se/cret@h:80", "http://user:se?cret@h:80", "user:se#cret@h:80"] {
            let said = check_proxy(cut).unwrap_err().to_string();
            assert!(said.contains("%2F") && !said.contains("cret") && !said.contains("user:"), "{said}");
        }
        assert!(check_proxy("http://[::1]junk").is_err() && check_proxy("http://[::1]").is_ok());
        // The scheme is named only when it is one: what stands before a "://" can be a login.
        assert!(check_proxy("ftp://h:21").unwrap_err().to_string().contains("ftp://"));
        let login_first = check_proxy("user:secret@socks5://1.2.3.4:1080").unwrap_err().to_string();
        assert!(!login_first.contains("secret") && !login_first.contains("user"), "{login_first}");
    }

    #[test]
    fn a_profile_saved_with_a_proxy_refused_today_can_still_be_moved_and_reseeded() {
        let conn = crate::db::memory();
        let g = save_group(&conn, None, "G", "#fff").unwrap();
        let p = create(&conn, &paths(), ProfileFields { name: "Old".into(), ..Default::default() }).unwrap();
        let old = store(&conn, &p.id, &ProfileFields { proxy: "1.2.3.4:8000:user:secret".into(), ..p.fields.clone() }).unwrap();
        set_group(&conn, std::slice::from_ref(&p.id), Some(g.id.clone())).unwrap();
        reseed(&conn, std::slice::from_ref(&p.id)).unwrap();
        let now = get(&conn, &p.id).unwrap().fields;
        assert_eq!((now.group_id.as_deref(), now.proxy.as_str()), (Some(g.id.as_str()), "1.2.3.4:8000:user:secret"));
        assert_ne!(now.fingerprint_seed, old.fields.fingerprint_seed);
        assert!(update(&conn, &p.id, now).is_err(), "editing it still says what is wrong");
    }

    #[test]
    fn the_last_run_is_kept_per_profile_and_a_clone_starts_without_one() {
        let conn = crate::db::memory();
        let p = create(&conn, &paths(), ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
        assert_eq!((p.last_run_at.as_deref(), p.last_run_name.as_deref()), (None, None));
        mark_run(&conn, &p.id, "Check orders").unwrap();
        mark_run(&conn, &p.id, "Warm-up").unwrap();
        let got = get(&conn, &p.id).unwrap();
        assert_eq!(got.last_run_name.as_deref(), Some("Warm-up"), "the latest one wins");
        assert!(got.last_run_at.is_some() && got.last_launched_at.is_none(), "a run is not a launch");
        let wire = serde_json::to_value(&got).unwrap();
        assert_eq!(wire["last_run_name"], "Warm-up", "the app reads it at the top level");
        let copy = clone(&conn, &paths(), &p.id).unwrap();
        assert_eq!((copy.last_run_at, copy.last_run_name), (None, None));
    }

    #[test]
    fn profiles_move_to_a_group_all_or_none() {
        let conn = crate::db::memory();
        let g = save_group(&conn, None, "G", "#fff").unwrap();
        let p = create(&conn, &paths(), ProfileFields::default()).unwrap();
        let gone = set_group(&conn, &[p.id.clone(), "missing".into()], Some(g.id.clone())).unwrap_err();
        assert!(gone.downcast_ref::<Missing>().is_some());
        assert_eq!(get(&conn, &p.id).unwrap().fields.group_id, None);
        assert!(set_group(&conn, std::slice::from_ref(&p.id), Some("nope".into())).is_err());
    }

    #[test]
    fn create_update_roundtrip() {
        let conn = crate::db::memory();
        let p = create(&conn, &paths(), ProfileFields { name: " A ".into(), ..Default::default() }).unwrap();
        assert_eq!(p.fields.name, "A");
        assert_eq!(std::path::Path::new(&p.user_data_dir), std::path::Path::new(&format!("/data/Masq/profiles/{}", p.id)));
        let mut f = p.fields.clone();
        f.proxy = " socks5://h:1 ".into();
        let u = update(&conn, &p.id, f).unwrap();
        assert_eq!(u.fields.proxy, "socks5://h:1");
        assert!(update(&conn, &p.id, ProfileFields { fingerprint_seed: 5, ..Default::default() }).is_err());
    }

    #[test]
    fn clone_gets_new_seed_and_dir() {
        let conn = crate::db::memory();
        let p = create(&conn, &paths(), ProfileFields { fingerprint_seed: 12345, ..Default::default() }).unwrap();
        let c = clone(&conn, &paths(), &p.id).unwrap();
        assert_ne!(c.id, p.id);
        assert_ne!(c.user_data_dir, p.user_data_dir);
        assert_eq!(c.fields.name, "New Profile (copy)");
        assert_eq!(c.fields.screen_w, p.fields.screen_w);
    }

    #[test]
    fn a_copy_is_not_warmed_and_a_moved_home_finds_its_profiles() {
        let conn = crate::db::memory();
        let tags = vec![Tag { tag: WARMED_TAG.into(), color: "#5fb85f".into() }, Tag { tag: "shop".into(), color: "#000000".into() }];
        let p = create(&conn, &paths(), ProfileFields { tags, ..Default::default() }).unwrap();
        let c = clone(&conn, &paths(), &p.id).unwrap();
        assert_eq!(c.fields.tags.iter().map(|t| t.tag.as_str()).collect::<Vec<_>>(), ["shop"]);
        let many = bulk_create(&conn, &paths(), BulkSpec { count: 2, name_prefix: "B".into(), proxies: vec![], group_id: None, template_id: Some(p.id.clone()), engines: vec![] }).unwrap();
        assert!(many.iter().all(|b| b.fields.tags.iter().all(|t| t.tag != WARMED_TAG)));

        // The same data in a home folder with another name: every profile is pointed at its folder there.
        let moved = Paths::new("/Users/new/Library/Application Support".into(), "/cache".into());
        assert_eq!(rehome(&conn, &moved).unwrap(), 4);
        let again = get(&conn, &p.id).unwrap();
        assert_eq!(std::path::Path::new(&again.user_data_dir), std::path::Path::new(&format!("/Users/new/Library/Application Support/Masq/profiles/{}", p.id)));
        assert!(moved.owns_profile_dir(std::path::Path::new(&again.user_data_dir)));
        assert_eq!(rehome(&conn, &moved).unwrap(), 0, "nothing to do the second time");

        // A path a Windows Masq wrote, in a backup restored here.
        conn.execute("UPDATE profiles SET user_data_dir = ?2 WHERE id = ?1", params![p.id, format!(r"C:\Users\ann\AppData\Roaming\Masq\profiles\{}", p.id)]).unwrap();
        assert_eq!(rehome(&conn, &moved).unwrap(), 1);
        assert!(moved.owns_profile_dir(std::path::Path::new(&get(&conn, &p.id).unwrap().user_data_dir)));
    }

    #[test]
    fn reseed_changes_only_the_seed_and_all_or_none() {
        let conn = crate::db::memory();
        let a = create(&conn, &paths(), ProfileFields { name: "A".into(), fingerprint_seed: 12345, proxy: "http://h:1".into(), ..Default::default() }).unwrap();
        let b = create(&conn, &paths(), ProfileFields { name: "B".into(), fingerprint_seed: 23456, ..Default::default() }).unwrap();
        reseed(&conn, &[a.id.clone(), b.id.clone()]).unwrap();
        let (a2, b2) = (get(&conn, &a.id).unwrap(), get(&conn, &b.id).unwrap());
        assert_ne!(a2.fields.fingerprint_seed, 12345);
        assert_ne!(b2.fields.fingerprint_seed, 23456);
        assert!((SEED_MIN..=SEED_MAX).contains(&a2.fields.fingerprint_seed));
        assert_eq!(ProfileFields { fingerprint_seed: 12345, ..a2.fields.clone() }, a.fields);
        assert_eq!(a2.user_data_dir, a.user_data_dir);

        assert!(reseed(&conn, &[a.id.clone(), "missing".into()]).is_err());
        assert_eq!(get(&conn, &a.id).unwrap().fields.fingerprint_seed, a2.fields.fingerprint_seed);
    }

    #[test]
    fn set_proxies_changes_only_the_proxy_and_all_or_none() {
        let conn = crate::db::memory();
        let a = create(&conn, &paths(), ProfileFields { name: "A".into(), fingerprint_seed: 12345, proxy: "http://h:1".into(), ..Default::default() }).unwrap();
        let b = create(&conn, &paths(), ProfileFields { name: "B".into(), fingerprint_seed: 23456, ..Default::default() }).unwrap();
        set_proxies(&conn, &[(a.id.clone(), " socks5://u:p@h:2 ".into()), (b.id.clone(), String::new())]).unwrap();
        let a2 = get(&conn, &a.id).unwrap();
        assert_eq!(a2.fields.proxy, "socks5://u:p@h:2");
        assert_eq!(ProfileFields { proxy: "http://h:1".into(), ..a2.fields.clone() }, a.fields);
        assert_eq!(get(&conn, &b.id).unwrap().fields, b.fields);

        assert!(set_proxies(&conn, &[(a.id.clone(), "http://h:3".into()), ("missing".into(), "http://h:4".into())]).is_err());
        assert_eq!(get(&conn, &a.id).unwrap().fields.proxy, "socks5://u:p@h:2");
    }

    #[test]
    fn bulk_create_assigns_proxies_round_robin() {
        let conn = crate::db::memory();
        let g = save_group(&conn, None, "Ads", "#fff").unwrap();
        let spec = BulkSpec {
            count: 3,
            name_prefix: "Acc".into(),
            proxies: vec!["p1".into(), " ".into(), "p2".into()],
            group_id: Some(g.id.clone()),
            template_id: None,
            engines: vec![],
        };
        let out = bulk_create(&conn, &paths(), spec).unwrap();
        let got: Vec<_> = out.iter().map(|p| (p.fields.name.as_str(), p.fields.proxy.as_str())).collect();
        assert_eq!(got, vec![("Acc 1", "p1"), ("Acc 2", "p2"), ("Acc 3", "p1")]);
        assert!(out.iter().all(|p| p.fields.group_id.as_deref() == Some(g.id.as_str())));
    }

    #[test]
    fn bulk_create_splits_engines_in_order() {
        let conn = crate::db::memory();
        let engines = vec![
            EngineCount { engine: ENGINE_CLEARCOTE.into(), count: 2 },
            EngineCount { engine: ENGINE_FIREFOX.into(), count: 0 },
            EngineCount { engine: ENGINE_CLOAK.into(), count: 1 },
        ];
        let spec = BulkSpec { count: 3, name_prefix: "M".into(), proxies: vec!["http://h:1".into()], group_id: None, template_id: None, engines };
        let out = bulk_create(&conn, &paths(), spec).unwrap();
        let got: Vec<_> = out.iter().map(|p| (p.fields.name.as_str(), p.fields.engine.as_str(), p.fields.proxy.as_str())).collect();
        assert_eq!(got, vec![("M 1", ENGINE_CLEARCOTE, "http://h:1"), ("M 2", ENGINE_CLEARCOTE, "http://h:1"), ("M 3", ENGINE_CLOAK, "http://h:1")]);

        // Counts that don't add up, or an unknown engine, make nothing.
        let short = BulkSpec { count: 3, name_prefix: "X".into(), proxies: vec![], group_id: None, template_id: None, engines: vec![EngineCount { engine: ENGINE_CLOAK.into(), count: 2 }] };
        assert!(bulk_create(&conn, &paths(), short).is_err());
        let bad = BulkSpec { count: 2, name_prefix: "Y".into(), proxies: vec![], group_id: None, template_id: None, engines: vec![EngineCount { engine: ENGINE_CLOAK.into(), count: 1 }, EngineCount { engine: "netscape".into(), count: 1 }] };
        assert!(bulk_create(&conn, &paths(), bad).is_err());
        assert_eq!(list(&conn).unwrap().len(), 3);
    }

    #[test]
    fn deleting_group_ungroups_members() {
        let conn = crate::db::memory();
        let g = save_group(&conn, None, "G", "#fff").unwrap();
        let p = create(&conn, &paths(), ProfileFields { group_id: Some(g.id.clone()), ..Default::default() }).unwrap();
        delete_group(&conn, &g.id).unwrap();
        assert_eq!(get(&conn, &p.id).unwrap().fields.group_id, None);
        assert!(create(&conn, &paths(), ProfileFields { group_id: Some("nope".into()), ..Default::default() }).is_err());
    }

    #[test]
    fn single_key_from_older_versions_moves_into_the_list() {
        let conn = crate::db::memory();
        conn.execute("INSERT INTO settings (key, value) VALUES ('settings', ?1)",
            [r#"{"license_key":" cb_old_key_123456 ","release_channel":"stable","api_token":"0123456789abcdef0123"}"#]).unwrap();
        let s = load_settings(&conn).unwrap();
        assert_eq!(s.license_keys, vec!["cb_old_key_123456".to_string()]);
        assert!(save_settings(&conn, &Settings { api_port: 0, ..s.clone() }).is_err(), "port 0 is no port to tell anyone");
        save_settings(&conn, &s).unwrap();
        let raw: String = conn.query_row("SELECT value FROM settings", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("\"license_key\""), "{raw}");
        assert_eq!(load_settings(&conn).unwrap().license_keys.len(), 1);
    }

    #[test]
    fn a_single_clearcote_key_moves_into_the_list() {
        let conn = crate::db::memory();
        conn.execute("INSERT INTO settings (key, value) VALUES ('settings', ?1)",
            [r#"{"clearcote_key":" cc_lic_old ","release_channel":"stable","api_token":"0123456789abcdef0123"}"#]).unwrap();
        let s = load_settings(&conn).unwrap();
        assert_eq!(s.clearcote_keys, vec!["cc_lic_old".to_string()]);
        save_settings(&conn, &s).unwrap();
        let raw: String = conn.query_row("SELECT value FROM settings", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("\"clearcote_key\""), "{raw}");
    }

    #[test]
    fn older_profiles_load_as_cloakbrowser_and_only_it_needs_a_key() {
        let old: ProfileFields = serde_json::from_str(r#"{"name":"Old","fingerprint_seed":12345}"#).unwrap();
        assert_eq!(old.engine, ENGINE_CLOAK);
        assert!(old.needs_license());
        for engine in [ENGINE_CHROMIUM, ENGINE_FIREFOX] {
            let mut f = ProfileFields { engine: engine.into(), ..ProfileFields::default() };
            assert!(!f.needs_license());
            f.validate().unwrap();
        }
        let mut bad = ProfileFields { engine: "netscape".into(), ..ProfileFields::default() };
        assert!(bad.validate().is_err());
    }

    #[test]
    fn normalize_keys_trims_and_dedupes() {
        let k = normalize_keys(&[" a1 ".into(), "".into(), "b2".into(), "a1".into()]).unwrap();
        assert_eq!(k, vec!["a1", "b2"]);
        assert!(normalize_keys(&["a b".into()]).is_err());
    }

    #[test]
    fn settings_default_persists_token() {
        let conn = crate::db::memory();
        let a = load_settings(&conn).unwrap();
        let b = load_settings(&conn).unwrap();
        assert_eq!(a.api_token, b.api_token);
        assert!(!a.api_enabled);
    }
}
