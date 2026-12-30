//! Profiles, groups and settings persistence.
use crate::db::Missing;
use crate::paths::Paths;
use anyhow::{anyhow, bail, Context, Result};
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
    /// Block images and video to save proxy bandwidth (off by default: can break picture steps and some sites).
    pub data_saver: bool,
    /// Enable Masq's built-in per-profile WebAuthn passkeys authenticator (Chromium engines only).
    pub passkeys: bool,
    pub search_engine: String,
    pub tags: Vec<Tag>,
    pub extension_paths: Vec<String>,
    pub launch_args: Vec<String>,
    pub start_urls: Vec<String>,
    pub notes: String,
    /// What the Sign up step uses for this profile: the name, birthday, preferred username and mailbox.
    pub signup: SignupDetails,
}

/// A profile's sign-up details. Everything empty is allowed: the Sign up step fills the name from the Google account
/// when it can, and says what is missing when it can't.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct SignupDetails {
    pub first_name: String,
    pub last_name: String,
    /// "YYYY-MM-DD", or empty.
    pub birthday: String,
    /// The username to ask for; empty: one is made from the name.
    pub username: String,
    /// Where the site's mails are read: "gmail" (the profile's Gmail, in its own browser) or "imap".
    pub mail: String,
    /// The email address to sign up with; empty: the Google account's (as the Google check found it).
    pub address: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub imap_user: String,
    pub imap_password: String,
    /// IMAP goes through the profile's proxy.
    pub imap_proxy: bool,
}

impl Default for SignupDetails {
    fn default() -> Self {
        SignupDetails {
            first_name: String::new(),
            last_name: String::new(),
            birthday: String::new(),
            username: String::new(),
            mail: "gmail".into(),
            address: String::new(),
            imap_host: String::new(),
            imap_port: 993,
            imap_user: String::new(),
            imap_password: String::new(),
            imap_proxy: true,
        }
    }
}

impl SignupDetails {
    fn validate(&mut self) -> Result<()> {
        for f in [&mut self.first_name, &mut self.last_name, &mut self.username, &mut self.address, &mut self.imap_host, &mut self.imap_user] {
            *f = f.trim().to_string();
        }
        self.birthday = self.birthday.trim().to_string();
        if self.mail.trim().is_empty() {
            self.mail = "gmail".into();
        }
        if !matches!(self.mail.as_str(), "gmail" | "imap") {
            bail!("Sign-up details: the mail is read from Gmail or an IMAP mailbox.");
        }
        if !self.birthday.is_empty() {
            let day = chrono::NaiveDate::parse_from_str(&self.birthday, "%Y-%m-%d")
                .map_err(|_| anyhow!("Sign-up details: write the birthday as YYYY-MM-DD, like 1994-07-21."))?;
            if day > chrono::Local::now().date_naive() {
                bail!("Sign-up details: the birthday is in the future.");
            }
        }
        if !self.address.is_empty() && (!self.address.contains('@') || self.address.chars().any(char::is_whitespace)) {
            bail!("Sign-up details: the email address isn't one, like name@example.com.");
        }
        if self.imap_port == 0 {
            self.imap_port = 993;
        }
        if self.mail == "imap" && self.imap_host.is_empty() {
            bail!("Sign-up details: add the IMAP server (like imap.example.com), or read the mail from Gmail.");
        }
        Ok(())
    }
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
            data_saver: false,
            passkeys: false,
            search_engine: "google".into(),
            tags: vec![],
            extension_paths: vec![],
            launch_args: vec![],
            start_urls: vec![],
            notes: String::new(),
            signup: SignupDetails::default(),
        }
    }
}

impl ProfileFields {
    pub fn needs_license(&self) -> bool {
        self.engine == ENGINE_CLOAK
    }

    pub(crate) fn validate(&mut self) -> Result<()> {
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
        self.signup.validate()?;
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
    conn.execute("DELETE FROM profile_traffic WHERE profile_id = ?1", [id])?;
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
    /// Local port for Streamable HTTP MCP server (`scripts/masq-mcp/server.mjs --http`) behind Cloudflare Tunnel.
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    /// Dedicated Bearer token protecting remote `/mcp` requests (separate from `api_token`).
    #[serde(default = "new_token")]
    pub mcp_token: String,
    /// Expose only read/inspect MCP tools over the remote tunnel when enabled.
    #[serde(default)]
    pub mcp_read_only: bool,
    /// "quick" (temporary trycloudflare.com, no login) or "named" (permanent tunnel, free Cloudflare login / token).
    #[serde(default = "default_mcp_tunnel_mode")]
    pub mcp_tunnel_mode: String,
    /// Named tunnel identifier for local CLI-created Cloudflare tunnels (`cloudflared tunnel run <name>`).
    #[serde(default)]
    pub mcp_tunnel_name: String,
    /// Fixed hostname mapped to the permanent tunnel (e.g. `mcp.yourdomain.com`).
    #[serde(default)]
    pub mcp_tunnel_hostname: String,
    /// Optional Cloudflare Zero Trust dashboard tunnel token (`cloudflared tunnel run --token …`).
    #[serde(default)]
    pub mcp_tunnel_token: String,
    /// Values every flow can read as `globals.name`.
    pub global_vars: std::collections::BTreeMap<String, String>,
    /// The person's Mobilerun API keys (`dr_sk_…`), for cloud phones and Connect proxies across multiple accounts.
    pub mobilerun_keys: Vec<String>,
    /// Single Mobilerun key from older versions; read once and moved into `mobilerun_keys`, and mirrored to the first key.
    pub mobilerun_key: String,
    /// The person's own Clearcote API key (`cc_live_…`), for cloud browsers. Not a license key. Empty: none.
    pub clearcote_api_key: String,
    /// Bright Data Browser API credentials (`brd-customer-<id>-zone-<zone>` and password). Empty: not configured.
    pub brightdata_username: String,
    pub brightdata_password: String,
    /// Optional host:port override for Bright Data Browser API. Empty uses `brd.superproxy.io:9222`.
    pub brightdata_host: String,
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
    /// Other AIs besides Claude (whose key and model are `claude_api_key` and `ai_model`, id "claude").
    pub ai_connections: Vec<AiConnection>,
    /// Which AI does which job.
    pub ai_jobs: AiJobs,
    /// AIs tried in this order when a job's own one fails (a refused key, a rate limit, an outage).
    pub ai_backup: Vec<String>,
    /// How the Sign up step behaves.
    pub signup: SignupSettings,
    /// Delete a profile's disk cache each time its browser closes (autoclear.rs). Cookies and sign-ins stay.
    pub clear_cache_on_close: bool,
    /// Cloudflare Worker URL for on-demand RustProxy Mobile control (empty: disabled).
    pub rustproxy_worker_url: String,
    /// Shared secret API key for the RustProxy Mobile Cloudflare Worker.
    pub rustproxy_api_key: String,
}

/// An AI the person added: a known provider's, or any address that speaks OpenAI's or Anthropic's way.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct AiConnection {
    /// "c_" and 8 hex digits; never "claude".
    pub id: String,
    /// openai, gemini, xai, deepseek, mistral, groq, openrouter, ollama, lmstudio or custom.
    pub provider: String,
    pub name: String,
    pub base_url: String,
    /// "openai" or "anthropic": how it is spoken to.
    pub style: String,
    /// May be empty for ollama, lmstudio and custom.
    pub key: String,
    pub model: String,
    /// Extra request headers (for custom gateways).
    pub headers: std::collections::BTreeMap<String, String>,
    /// US dollars per million tokens in and out; 0: not known.
    pub price_in: f64,
    pub price_out: f64,
    /// How it gives JSON, as Test found: "schema", "object", "text", or "" when not tested.
    pub json_mode: String,
    /// It reads pictures, as Test found.
    pub vision: bool,
    pub tested_at: String,
}

/// The connection id doing each job; "" or "claude": Claude.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct AiJobs {
    pub signup: String,
    pub ask: String,
    pub persona: String,
    /// The AI flow maker: Claude, or an AI that speaks like OpenAI.
    pub flow: String,
}

/// Settings → Sign up.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct SignupSettings {
    /// When the engine is stuck: "auto" (the AI's idea is tried), "ask" (the person says first) or "off".
    pub rescue: String,
    /// The most times one run asks the AI for help.
    pub max_rescues: u32,
    /// US dollars one run may spend on AI calls; 0: no limit.
    pub rescue_budget: f64,
    /// Never show a mail's text to the AI, even when the rules can't find the code in it.
    pub never_send_mail: bool,
    /// Use "Continue with Google" where a site offers it.
    pub google_button: bool,
    /// A short look round the site before signing up.
    pub browse_first: bool,
    /// Seconds to wait for a mail.
    pub mail_wait: u32,
    /// The person's own words for the buttons, besides the built-in ones.
    pub extra_words: SignupWords,
    /// Sites never signed up on (example.com).
    pub block_list: Vec<String>,
    /// Days the per-screen pictures are kept.
    pub shots_days: u32,
    /// Mark used mails read and archive them.
    pub tidy_mail: bool,
}

impl Default for SignupSettings {
    fn default() -> Self {
        SignupSettings {
            rescue: "auto".into(),
            max_rescues: 8,
            rescue_budget: 0.20,
            never_send_mail: false,
            google_button: true,
            browse_first: true,
            mail_wait: 300,
            extra_words: SignupWords::default(),
            block_list: Vec::new(),
            shots_days: 7,
            tidy_mail: true,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct SignupWords {
    pub create: Vec<String>,
    pub next: Vec<String>,
    pub skip: Vec<String>,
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
            mcp_port: default_mcp_port(),
            mcp_token: new_token(),
            mcp_read_only: false,
            mcp_tunnel_mode: default_mcp_tunnel_mode(),
            mcp_tunnel_name: String::new(),
            mcp_tunnel_hostname: String::new(),
            mcp_tunnel_token: String::new(),
            global_vars: Default::default(),
            mobilerun_keys: Vec::new(),
            mobilerun_key: String::new(),
            clearcote_api_key: String::new(),
            brightdata_username: String::new(),
            brightdata_password: String::new(),
            brightdata_host: String::new(),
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
            ai_connections: Vec::new(),
            ai_jobs: AiJobs::default(),
            ai_backup: Vec::new(),
            signup: SignupSettings::default(),
            clear_cache_on_close: false,
            rustproxy_worker_url: String::new(),
            rustproxy_api_key: String::new(),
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
    check_connections(s)?;
    check_signup(&mut s.signup)?;
    Ok(())
}

/// The AI providers Masq knows: (id, shown name, address used when none is typed). Custom has none.
pub const AI_PROVIDERS: [(&str, &str, &str); 10] = [
    ("openai", "OpenAI", "https://api.openai.com/v1"),
    ("gemini", "Gemini", "https://generativelanguage.googleapis.com/v1beta/openai"),
    ("xai", "Grok", "https://api.x.ai/v1"),
    ("deepseek", "DeepSeek", "https://api.deepseek.com/v1"),
    ("mistral", "Mistral", "https://api.mistral.ai/v1"),
    ("groq", "Groq", "https://api.groq.com/openai/v1"),
    ("openrouter", "OpenRouter", "https://openrouter.ai/api/v1"),
    ("ollama", "Ollama", "http://localhost:11434/v1"),
    ("lmstudio", "LM Studio", "http://localhost:1234/v1"),
    ("custom", "Custom", ""),
];

/// A header name as HTTP allows one (RFC 9110 token characters).
fn header_name_ok(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// A connection id Masq made: "c_" and 8 hex digits.
fn connection_id_ok(id: &str) -> bool {
    id.len() == 10 && id.starts_with("c_") && id[2..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn new_connection_id() -> String {
    format!("c_{:08x}", rand::thread_rng().gen::<u32>())
}

/// Checks the other AIs before a save, and points jobs and backups only at AIs that are there.
fn check_connections(s: &mut Settings) -> Result<()> {
    let mut seen: Vec<String> = Vec::new();
    for c in &mut s.ai_connections {
        c.provider = c.provider.trim().to_ascii_lowercase();
        let Some(&(_, shown, base)) = AI_PROVIDERS.iter().find(|(id, _, _)| *id == c.provider) else {
            bail!("Masq doesn't know the AI provider {:?}. Choose one from the list, or Custom.", c.provider);
        };
        c.id = c.id.trim().to_string();
        if !connection_id_ok(&c.id) || seen.contains(&c.id) {
            c.id = loop {
                let id = new_connection_id();
                if !seen.contains(&id) {
                    break id;
                }
            };
        }
        seen.push(c.id.clone());
        c.name = c.name.trim().to_string();
        if c.name.is_empty() {
            c.name = shown.to_string();
        }
        c.style = c.style.trim().to_ascii_lowercase();
        if c.style.is_empty() {
            c.style = "openai".into();
        }
        if !matches!(c.style.as_str(), "openai" | "anthropic") {
            bail!("{}: it speaks either OpenAI's way or Anthropic's.", c.name);
        }
        c.base_url = c.base_url.trim().trim_end_matches('/').to_string();
        if c.base_url.is_empty() {
            c.base_url = base.to_string();
        }
        if c.base_url.is_empty() {
            bail!("{}: type the address of its API, like https://ai.example.com/v1.", c.name);
        }
        let lower = c.base_url.to_ascii_lowercase();
        let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://"));
        if rest.is_none_or(|r| r.is_empty() || r.starts_with('/')) || c.base_url.chars().any(char::is_whitespace) {
            bail!("{}: its address starts with https:// (or http:// for one on this computer).", c.name);
        }
        c.key = c.key.trim().to_string();
        if c.key.chars().any(char::is_whitespace) {
            bail!("{}: an API key has no spaces in it.", c.name);
        }
        c.model = c.model.trim().to_string();
        if c.model.is_empty() {
            bail!("{}: choose a model.", c.name);
        }
        for (k, v) in &c.headers {
            if !header_name_ok(k) {
                bail!("{}: {k:?} can't be a header name. Use letters, digits and - only.", c.name);
            }
            if v.contains(['\r', '\n']) {
                bail!("{}: the header {k} has a line break in its value.", c.name);
            }
        }
        if !c.price_in.is_finite() || !c.price_out.is_finite() || c.price_in < 0.0 || c.price_out < 0.0 {
            bail!("{}: a price can't be below 0.", c.name);
        }
        if !matches!(c.json_mode.as_str(), "schema" | "object" | "text" | "") {
            c.json_mode = String::new();
        }
    }
    let known = |id: &str| id == "claude" || s.ai_connections.iter().any(|c| c.id == id);
    for (job, can_chat) in [(&mut s.ai_jobs.signup, true), (&mut s.ai_jobs.ask, true), (&mut s.ai_jobs.persona, false), (&mut s.ai_jobs.flow, false)] {
        *job = job.trim().to_string();
        if !(known(job) || (can_chat && job == "chat")) {
            job.clear(); // an AI that was removed: the job goes back to Claude
        }
    }
    let mut backup: Vec<String> = Vec::new();
    for id in s.ai_backup.iter().map(|i| i.trim()) {
        if known(id) && !backup.iter().any(|b| b == id) {
            backup.push(id.to_string());
        }
    }
    s.ai_backup = backup;
    Ok(())
}

/// Words typed one per entry: trimmed, empties and repeats (any case) dropped.
fn tidy_words(words: &mut Vec<String>) {
    let mut out: Vec<String> = Vec::new();
    for w in words.iter().map(|w| w.trim()).filter(|w| !w.is_empty()) {
        if !out.iter().any(|o| o.eq_ignore_ascii_case(w)) {
            out.push(w.to_string());
        }
    }
    *words = out;
}

/// Checks Settings → Sign up before a save.
fn check_signup(g: &mut SignupSettings) -> Result<()> {
    g.rescue = g.rescue.trim().to_ascii_lowercase();
    if g.rescue.is_empty() {
        g.rescue = "auto".into();
    }
    if !matches!(g.rescue.as_str(), "auto" | "ask" | "off") {
        bail!("When a sign-up is stuck, the AI tries its idea, asks you first, or isn't asked.");
    }
    if !g.rescue_budget.is_finite() || g.rescue_budget < 0.0 {
        bail!("The most a sign-up may spend on AI can't be below 0.");
    }
    if g.max_rescues > 50 {
        bail!("A sign-up asks the AI for help at most 50 times.");
    }
    if g.mail_wait == 0 {
        g.mail_wait = 300;
    }
    if !(30..=3600).contains(&g.mail_wait) {
        bail!("Wait for a mail between 30 seconds and an hour.");
    }
    g.shots_days = g.shots_days.min(365);
    tidy_words(&mut g.extra_words.create);
    tidy_words(&mut g.extra_words.next);
    tidy_words(&mut g.extra_words.skip);
    let mut sites: Vec<String> = Vec::new();
    for entry in g.block_list.iter().map(|e| e.trim()).filter(|e| !e.is_empty()) {
        let site = crate::logins::site_key(entry).map_err(|_| anyhow!("{entry:?} in the block list isn't a site's address, like example.com."))?;
        if !sites.contains(&site) {
            sites.push(site);
        }
    }
    g.block_list = sites;
    Ok(())
}

fn default_mcp_port() -> u16 {
    35101
}

fn default_mcp_tunnel_mode() -> String {
    "quick".into()
}

pub fn new_token() -> String {
    let bytes: [u8; 24] = rand::thread_rng().gen();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub const SETTINGS_SECRETS_KEY: &str = "settings_secrets";
const SETTINGS_SECRETS_AAD: &str = "settings_secrets";

/// Sensitive fields split out of the `settings` JSON row and encrypted with XChaCha20-Poly1305 under the
/// same OS keychain (or Linux 0600 file) key used by `logins.rs`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
struct SettingsSecrets {
    license_keys: Vec<String>,
    clearcote_keys: Vec<String>,
    api_token: String,
    mcp_token: String,
    mcp_tunnel_token: String,
    mobilerun_keys: Vec<String>,
    mobilerun_key: String,
    clearcote_api_key: String,
    brightdata_password: String,
    claude_api_key: String,
    telegram_token: String,
    captcha_key: String,
    rustproxy_api_key: String,
    ai_connection_keys: std::collections::BTreeMap<String, String>,
    ai_connection_headers: std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>,
}

/// True when `s` holds any user-configured secret (or turns on the Automation API, which exposes `api_token`).
/// Default first-launch settings keep this false so Masq never prompts for the OS keychain until needed.
pub fn has_secret_settings(s: &Settings) -> bool {
    s.api_enabled
        || !s.license_keys.is_empty()
        || !s.clearcote_keys.is_empty()
        || !s.mcp_tunnel_token.trim().is_empty()
        || !s.mobilerun_keys.is_empty()
        || !s.mobilerun_key.trim().is_empty()
        || !s.clearcote_api_key.trim().is_empty()
        || !s.brightdata_password.trim().is_empty()
        || !s.claude_api_key.trim().is_empty()
        || !s.telegram_token.trim().is_empty()
        || !s.captcha_key.trim().is_empty()
        || !s.rustproxy_api_key.trim().is_empty()
        || s.ai_connections.iter().any(|c| !c.key.trim().is_empty() || !c.headers.is_empty())
}

fn split_settings_secrets(s: &Settings) -> (Settings, SettingsSecrets) {
    let mut public = s.clone();
    let mut sec = SettingsSecrets {
        license_keys: std::mem::take(&mut public.license_keys),
        clearcote_keys: std::mem::take(&mut public.clearcote_keys),
        api_token: std::mem::take(&mut public.api_token),
        mcp_token: std::mem::take(&mut public.mcp_token),
        mcp_tunnel_token: std::mem::take(&mut public.mcp_tunnel_token),
        mobilerun_keys: std::mem::take(&mut public.mobilerun_keys),
        mobilerun_key: std::mem::take(&mut public.mobilerun_key),
        clearcote_api_key: std::mem::take(&mut public.clearcote_api_key),
        brightdata_password: std::mem::take(&mut public.brightdata_password),
        claude_api_key: std::mem::take(&mut public.claude_api_key),
        telegram_token: std::mem::take(&mut public.telegram_token),
        captcha_key: std::mem::take(&mut public.captcha_key),
        rustproxy_api_key: std::mem::take(&mut public.rustproxy_api_key),
        ai_connection_keys: std::collections::BTreeMap::new(),
        ai_connection_headers: std::collections::BTreeMap::new(),
    };
    for c in &mut public.ai_connections {
        if !c.key.is_empty() {
            sec.ai_connection_keys.insert(c.id.clone(), std::mem::take(&mut c.key));
        }
        if !c.headers.is_empty() {
            sec.ai_connection_headers.insert(c.id.clone(), std::mem::take(&mut c.headers));
        }
    }
    (public, sec)
}

fn merge_settings_secrets(s: &mut Settings, sec: SettingsSecrets) {
    s.license_keys = sec.license_keys;
    s.clearcote_keys = sec.clearcote_keys;
    s.api_token = sec.api_token;
    s.mcp_token = sec.mcp_token;
    s.mcp_tunnel_token = sec.mcp_tunnel_token;
    s.mobilerun_keys = sec.mobilerun_keys;
    s.mobilerun_key = sec.mobilerun_key;
    s.clearcote_api_key = sec.clearcote_api_key;
    s.brightdata_password = sec.brightdata_password;
    s.claude_api_key = sec.claude_api_key;
    s.telegram_token = sec.telegram_token;
    s.captcha_key = sec.captcha_key;
    s.rustproxy_api_key = sec.rustproxy_api_key;
    for c in &mut s.ai_connections {
        if let Some(k) = sec.ai_connection_keys.get(&c.id) {
            c.key = k.clone();
        }
        if let Some(h) = sec.ai_connection_headers.get(&c.id) {
            c.headers = h.clone();
        }
    }
}

fn finish_loaded_settings(mut s: Settings) -> Settings {
    let legacy = std::mem::take(&mut s.license_key);
    if !legacy.trim().is_empty() && !s.license_keys.iter().any(|k| k == legacy.trim()) {
        s.license_keys.insert(0, legacy.trim().to_string());
    }
    let legacy = std::mem::take(&mut s.clearcote_key);
    if !legacy.trim().is_empty() && !s.clearcote_keys.iter().any(|k| k == legacy.trim()) {
        s.clearcote_keys.insert(0, legacy.trim().to_string());
    }
    if !s.mobilerun_key.trim().is_empty() && !s.mobilerun_keys.iter().any(|k| k == s.mobilerun_key.trim()) {
        s.mobilerun_keys.insert(0, s.mobilerun_key.trim().to_string());
    }
    s.mobilerun_key = s.mobilerun_keys.first().cloned().unwrap_or_default();
    if s.mcp_port == 0 {
        s.mcp_port = default_mcp_port();
    }
    if s.mcp_token.len() < 16 {
        s.mcp_token = new_token();
    }
    if !matches!(s.mcp_tunnel_mode.as_str(), "quick" | "named") {
        s.mcp_tunnel_mode = default_mcp_tunnel_mode();
    }
    s
}

/// Reads non-secret settings fields at startup without accessing the OS keychain.
pub fn load_settings_public(conn: &Connection) -> Result<Settings> {
    let raw: Option<String> =
        conn.query_row("SELECT value FROM settings WHERE key = 'settings'", [], |r| r.get(0)).optional()?;
    match raw {
        Some(raw) => Ok(finish_loaded_settings(serde_json::from_str(&raw)?)),
        None => Ok(Settings::default()),
    }
}

pub fn load_settings(conn: &Connection) -> Result<Settings> {
    load_settings_with_key(conn, None)
}

pub fn load_settings_with_key(conn: &Connection, key: Option<&crate::logins::Key>) -> Result<Settings> {
    let raw: Option<String> =
        conn.query_row("SELECT value FROM settings WHERE key = 'settings'", [], |r| r.get(0)).optional()?;
    match raw {
        Some(raw) => {
            let mut s: Settings = serde_json::from_str(&raw)?;
            let sealed: Option<String> = conn
                .query_row("SELECT value FROM settings WHERE key = ?1", [SETTINGS_SECRETS_KEY], |r| r.get(0))
                .optional()?;
            if let Some(b64) = sealed {
                let key = key.ok_or_else(|| anyhow!("The key for Masq's saved settings is missing, so they can't be unlocked."))?;
                let blob = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64.trim())
                    .context("Masq's saved settings secrets are damaged.")?;
                let plain = crate::logins::open_bytes(key, SETTINGS_SECRETS_AAD, &blob)
                    .map_err(|_| anyhow!("Masq's saved settings can't be unlocked with this computer's key. They were saved by another Masq, or the key was replaced."))?;
                let sec: SettingsSecrets = serde_json::from_slice(&plain).context("Masq's saved settings secrets are damaged.")?;
                merge_settings_secrets(&mut s, sec);
            }
            Ok(finish_loaded_settings(s))
        }
        None => {
            let s = Settings::default();
            save_settings_with_key(conn, &s, key)?; // persist the generated API token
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
    save_settings_with_key(conn, s, None)
}

pub fn save_settings_with_key(conn: &Connection, s: &Settings, key: Option<&crate::logins::Key>) -> Result<()> {
    if !matches!(s.release_channel.as_str(), "stable" | "preview") {
        bail!("Release channel must be stable or preview");
    }
    if s.api_token.len() < 16 {
        bail!("API token is too short");
    }
    if s.api_port == 0 {
        bail!("The Automation API's port must be a number from 1 to 65535");
    }
    if s.mcp_port == 0 {
        bail!("The Remote MCP port must be a number from 1 to 65535");
    }
    if !s.mcp_token.is_empty() && s.mcp_token.len() < 16 {
        bail!("Remote MCP token is too short (minimum 16 characters)");
    }
    if !matches!(s.mcp_tunnel_mode.as_str(), "quick" | "named") {
        bail!("MCP tunnel mode must be quick or named");
    }
    let write = |c: &Connection| -> Result<()> {
        if let Some(k) = key {
            let (public, sec) = split_settings_secrets(s);
            let blob = crate::logins::seal_bytes(k, SETTINGS_SECRETS_AAD, &serde_json::to_vec(&sec)?)?;
            let encoded = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, blob);
            c.execute(
                "INSERT INTO settings (key, value) VALUES ('settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [serde_json::to_string(&public)?],
            )?;
            c.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [SETTINGS_SECRETS_KEY, encoded.as_str()],
            )?;
        } else {
            c.execute(
                "INSERT INTO settings (key, value) VALUES ('settings', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [serde_json::to_string(s)?],
            )?;
            c.execute("DELETE FROM settings WHERE key = ?1", [SETTINGS_SECRETS_KEY])?;
        }
        Ok(())
    };
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        write(&tx)?;
        tx.commit()?;
    } else {
        write(conn)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> Paths {
        Paths::new("/data".into(), "/cache".into())
    }

    #[test]
    fn settings_from_before_other_ais_load_with_claude_alone_and_sign_up_defaults() {
        let conn = crate::db::memory();
        let old = json_old_settings();
        conn.execute("INSERT INTO settings (key, value) VALUES ('settings', ?1)", [old]).unwrap();
        let s = load_settings(&conn).unwrap();
        assert_eq!(s.claude_api_key, "sk-ant-old");
        assert!(s.ai_connections.is_empty() && s.ai_backup.is_empty());
        assert_eq!(s.ai_jobs, AiJobs::default());
        assert_eq!(s.signup, SignupSettings::default());
        assert_eq!((s.signup.rescue.as_str(), s.signup.max_rescues, s.signup.mail_wait, s.signup.google_button), ("auto", 8, 300, true));
        let mut s = s;
        check_ai(&mut s).unwrap();
        let ai = crate::runs::ai_config(&s);
        assert_eq!((ai["key"].as_str(), ai["connections"][0]["id"].as_str(), ai["jobs"]["ask"].as_str()), (Some("sk-ant-old"), Some("claude"), Some("claude")));
        assert_eq!(ai["connections"].as_array().map(Vec::len), Some(1));
    }

    fn json_old_settings() -> String {
        serde_json::json!({ "license_keys": [], "release_channel": "stable", "python_path": "python3", "api_enabled": false, "api_port": 35100,
                            "api_token": "0123456789abcdef0123", "claude_api_key": "sk-ant-old", "ai_model": AI_MODELS[0] }).to_string()
    }

    fn conn_of(provider: &str) -> AiConnection {
        AiConnection { provider: provider.into(), model: "m-1".into(), ..Default::default() }
    }

    #[test]
    fn other_ais_are_checked_given_ids_and_jobs_point_only_at_ais_that_are_there() {
        let mut s = Settings::default();
        let mut custom = conn_of("custom");
        custom.base_url = "https://gw.example.com/v1/".into();
        custom.headers.insert("X-Team".into(), "masq".into());
        custom.json_mode = "weird".into();
        s.ai_connections = vec![AiConnection { id: "c_0000000a".into(), ..conn_of(" OpenAI ") }, AiConnection { id: "claude".into(), ..conn_of("ollama") }, custom];
        s.ai_jobs = AiJobs { signup: "c_0000000a".into(), ask: "c_gone".into(), persona: "claude".into(), flow: "c_gone".into() };
        s.ai_backup = vec!["claude".into(), "c_gone".into(), "c_0000000a".into(), "claude".into()];
        check_ai(&mut s).unwrap();
        let [a, b, c] = &s.ai_connections[..] else { panic!() };
        assert_eq!((a.id.as_str(), a.provider.as_str(), a.name.as_str(), a.base_url.as_str(), a.style.as_str()), ("c_0000000a", "openai", "OpenAI", "https://api.openai.com/v1", "openai"));
        assert!(connection_id_ok(&b.id) && b.id != "claude" && b.base_url == "http://localhost:11434/v1");
        assert!(connection_id_ok(&c.id) && c.id != b.id);
        assert_eq!((c.base_url.as_str(), c.name.as_str(), c.json_mode.as_str()), ("https://gw.example.com/v1", "Custom", ""));
        assert_eq!(s.ai_jobs, AiJobs { signup: "c_0000000a".into(), ask: String::new(), persona: "claude".into(), flow: String::new() });
        assert_eq!(s.ai_backup, vec!["claude".to_string(), "c_0000000a".to_string()]);
        s.ai_jobs = AiJobs { signup: "chat".into(), ask: "chat".into(), persona: "chat".into(), flow: "chat".into() };
        s.ai_backup = vec!["chat".into(), "claude".into()];
        check_ai(&mut s).unwrap();
        assert_eq!(s.ai_jobs, AiJobs { signup: "chat".into(), ask: "chat".into(), persona: String::new(), flow: String::new() });
        assert_eq!(s.ai_backup, vec!["claude".to_string()]);

        let refused = |f: &dyn Fn(&mut AiConnection)| {
            let mut s = Settings::default();
            let mut c = conn_of("openai");
            f(&mut c);
            s.ai_connections = vec![c];
            check_ai(&mut s).unwrap_err().to_string()
        };
        assert!(refused(&|c| c.provider = "skynet".into()).contains("skynet"));
        assert!(refused(&|c| c.style = "grpc".into()).contains("OpenAI's way"));
        assert!(refused(&|c| c.base_url = "ftp://x".into()).contains("https://"));
        assert!(refused(&|c| c.base_url = "https://".into()).contains("https://"));
        assert!(refused(&|c| c.provider = "custom".into()).contains("address of its API"));
        assert!(refused(&|c| c.model = " ".into()).contains("choose a model"));
        assert!(refused(&|c| c.key = "sk two".into()).contains("no spaces"));
        assert!(refused(&|c| { c.headers.insert("Bad Header".into(), "x".into()); }).contains("header name"));
        assert!(refused(&|c| { c.headers.insert("X-Ok".into(), "a\r\nInjected: 1".into()); }).contains("line break"));
        assert!(refused(&|c| c.price_in = -1.0).contains("below 0"));
        assert!(refused(&|c| c.price_out = f64::NAN).contains("below 0"));
    }

    #[test]
    fn sign_up_settings_are_tidied_and_checked() {
        let mut s = Settings::default();
        s.signup.rescue = " ASK ".into();
        s.signup.mail_wait = 0;
        s.signup.shots_days = 9999;
        s.signup.extra_words.create = vec![" Join us ".into(), "join US".into(), "".into(), "Get started".into()];
        s.signup.block_list = vec!["https://www.Facebook.com/".into(), "facebook.com".into(), " ".into()];
        check_ai(&mut s).unwrap();
        assert_eq!((s.signup.rescue.as_str(), s.signup.mail_wait, s.signup.shots_days), ("ask", 300, 365));
        assert_eq!(s.signup.extra_words.create, vec!["Join us".to_string(), "Get started".to_string()]);
        assert_eq!(s.signup.block_list, vec!["facebook.com".to_string()]);
        for (f, said) in [
            (Box::new(|g: &mut SignupSettings| g.rescue = "always".into()) as Box<dyn Fn(&mut SignupSettings)>, "asks you first"),
            (Box::new(|g: &mut SignupSettings| g.rescue_budget = -0.5), "below 0"),
            (Box::new(|g: &mut SignupSettings| g.mail_wait = 5), "30 seconds"),
            (Box::new(|g: &mut SignupSettings| g.max_rescues = 51), "50 times"),
            (Box::new(|g: &mut SignupSettings| g.block_list = vec!["my bank".into()]), "block list"),
        ] {
            let mut s = Settings::default();
            f(&mut s.signup);
            assert!(check_ai(&mut s).unwrap_err().to_string().contains(said), "{said}");
        }
    }

    #[test]
    fn a_profile_s_sign_up_details_are_checked_and_old_profiles_have_them_empty() {
        let conn = crate::db::memory();
        let p = create(&conn, &paths(), ProfileFields { name: "Old".into(), ..Default::default() }).unwrap();
        // A profile saved before sign-up details: none in its data.
        let mut raw: serde_json::Value = serde_json::to_value(&p.fields).unwrap();
        raw.as_object_mut().unwrap().remove("signup");
        conn.execute("UPDATE profiles SET data = ?2 WHERE id = ?1", params![p.id, raw.to_string()]).unwrap();
        let d = get(&conn, &p.id).unwrap().fields.signup;
        assert_eq!((d.mail.as_str(), d.imap_port, d.imap_proxy, d.birthday.as_str()), ("gmail", 993, true, ""));

        let with = |f: &dyn Fn(&mut SignupDetails)| {
            let mut fields = ProfileFields { name: "S".into(), ..Default::default() };
            f(&mut fields.signup);
            update(&conn, &p.id, fields)
        };
        let ok = with(&|d| { d.first_name = " Ann ".into(); d.birthday = "1994-07-21".into(); d.address = "ann@example.com".into(); d.imap_port = 0; }).unwrap();
        assert_eq!((ok.fields.signup.first_name.as_str(), ok.fields.signup.imap_port), ("Ann", 993));
        assert!(with(&|d| d.birthday = "21/07/1994".into()).unwrap_err().to_string().contains("YYYY-MM-DD"));
        assert!(with(&|d| d.birthday = "2999-01-01".into()).unwrap_err().to_string().contains("future"));
        assert!(with(&|d| d.mail = "pop3".into()).is_err());
        assert!(with(&|d| d.mail = "imap".into()).unwrap_err().to_string().contains("IMAP server"));
        assert!(with(&|d| d.address = "not an address".into()).is_err());
        assert!(with(&|d| { d.mail = "imap".into(); d.imap_host = "imap.example.com".into(); }).is_ok());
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
        assert!(!has_secret_settings(&a));
    }

    #[test]
    fn settings_secrets_are_sealed_out_of_plaintext_row() {
        let conn = crate::db::memory();
        let key: crate::logins::Key = [7u8; 32];
        let wrong_key: crate::logins::Key = [9u8; 32];
        let mut s = Settings::default();
        s.license_keys = vec!["cloak-secret-1".into()];
        s.clearcote_keys = vec!["cc_lic_secret".into()];
        s.clearcote_api_key = "cc_live_secret".into();
        s.mobilerun_keys = vec!["dr_sk_secret".into()];
        s.mobilerun_key = "dr_sk_secret".into();
        s.brightdata_password = "brd-password-secret".into();
        s.claude_api_key = "sk-ant-secret".into();
        s.telegram_token = "123456:tg-secret".into();
        s.captcha_key = "cap-secret".into();
        s.mcp_tunnel_token = "cf-tunnel-secret".into();
        s.rustproxy_api_key = "rp-secret".into();
        s.ai_connections = vec![AiConnection {
            id: "c_11111111".into(),
            provider: "openai".into(),
            name: "OpenAI".into(),
            key: "sk-openai-secret".into(),
            headers: std::collections::BTreeMap::from([("Authorization".into(), "Bearer hdr-secret".into())]),
            ..Default::default()
        }];
        assert!(has_secret_settings(&s));
        save_settings_with_key(&conn, &s, Some(&key)).unwrap();

        let raw: String = conn.query_row("SELECT value FROM settings WHERE key = 'settings'", [], |r| r.get(0)).unwrap();
        for needle in [
            "cloak-secret-1", "cc_lic_secret", "cc_live_secret", "dr_sk_secret",
            "brd-password-secret", "sk-ant-secret", "123456:tg-secret", "cap-secret",
            "cf-tunnel-secret", "rp-secret", "sk-openai-secret", "hdr-secret",
            s.api_token.as_str(), s.mcp_token.as_str(),
        ] {
            assert!(!raw.contains(needle), "plaintext row leaked {needle}");
        }
        assert!(load_settings_with_key(&conn, None).is_err(), "missing key must fail loudly");
        assert!(load_settings_with_key(&conn, Some(&wrong_key)).is_err(), "wrong key must fail loudly");
        let loaded = load_settings_with_key(&conn, Some(&key)).unwrap();
        assert_eq!(loaded.claude_api_key, "sk-ant-secret");
        assert_eq!(loaded.api_token, s.api_token);
        assert_eq!(loaded.mcp_token, s.mcp_token);
        assert_eq!(loaded.mcp_tunnel_token, "cf-tunnel-secret");
        assert_eq!(loaded.rustproxy_api_key, "rp-secret");
        assert_eq!(loaded.ai_connections[0].key, "sk-openai-secret");
        assert_eq!(loaded.ai_connections[0].headers.get("Authorization").map(String::as_str), Some("Bearer hdr-secret"));
    }
}
