//! Profile templates: the settings, location and warm-up that new profiles start with. A clone copies one profile;
//! a template is kept apart from any profile and makes many, each with a fresh seed and, where the template has a
//! location, a tested proxy of its own.
//!
//! The app builds and tests the proxy addresses (the location builder lives there); this module checks what it is
//! given and makes the profiles. The warm-up is started by the app afterwards, as for any profile.
use crate::core::Core;
use crate::db::Missing;
use crate::paths::Paths;
use crate::profiles::{self, Profile, ProfileFields, SignupDetails, WARMED_TAG};
use crate::proxies::{self, Tested};
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

/// The most profiles one go makes: as many as "Create Several", and with a location as many as it tests sessions.
const MOST: usize = 500;
const MOST_WITH_LOCATION: usize = 200;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TemplateWarmup {
    /// A persona's id; none: warm-up picks who the profile is from where it lives.
    #[serde(default)]
    pub pack: Option<String>,
    pub days: u32,
    pub upkeep: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Template {
    pub id: String,
    pub name: String,
    /// The settings each new profile starts with. Its name, proxy, group, seed and sign-up details aren't used.
    pub fields: ProfileFields,
    /// The location builder's choices (`GeoProxyConfig`, kit/proxyGeo.ts), kept as written; the core reads `country`.
    /// It holds the provider's password, as a profile's proxy address does. None: no proxy.
    pub location: Option<Map<String, Value>>,
    pub warmup: Option<TemplateWarmup>,
}

#[derive(Deserialize, Debug)]
pub struct FromTemplate {
    pub template_id: String,
    pub count: usize,
    pub name_prefix: String,
    #[serde(default)]
    pub group_id: Option<String>,
    /// Tested proxies, for a template with a location: the first `count` go one to a profile, the rest to the pool.
    #[serde(default)]
    pub sessions: Vec<Tested>,
}

pub fn list(conn: &Connection) -> Result<Vec<Template>> {
    let rows: Vec<String> = conn.prepare("SELECT data FROM profile_templates")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut out = rows.iter().map(|r| serde_json::from_str::<Template>(r)).collect::<serde_json::Result<Vec<_>>>()?;
    out.sort_by_key(|t| t.name.to_lowercase());
    Ok(out)
}

pub fn get(conn: &Connection, id: &str) -> Result<Template> {
    let raw: Option<String> = conn.query_row("SELECT data FROM profile_templates WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    let Some(raw) = raw else { bail!(Missing("That template was deleted")) };
    Ok(serde_json::from_str(&raw)?)
}

fn write(conn: &Connection, t: &Template) -> Result<()> {
    conn.execute(
        "INSERT INTO profile_templates (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        params![t.id, serde_json::to_string(t)?],
    )?;
    Ok(())
}

fn check_persona(conn: &Connection, warmup: Option<&TemplateWarmup>) -> Result<()> {
    if let Some(id) = warmup.and_then(|w| w.pack.as_deref()) {
        if crate::personas::get(conn, id)?.is_none() {
            bail!("The template's persona was deleted. Edit the template and choose another.");
        }
    }
    Ok(())
}

/// Saves a template (a new one gets an id), without what belongs to one profile only.
pub fn save(conn: &Connection, mut t: Template) -> Result<Template> {
    t.name = t.name.trim().to_string();
    if t.name.is_empty() {
        bail!("Give the template a name.");
    }
    if t.id.is_empty() {
        t.id = uuid::Uuid::new_v4().to_string();
    } else {
        get(conn, &t.id)?;
    }
    if list(conn)?.iter().any(|o| o.id != t.id && o.name.to_lowercase() == t.name.to_lowercase()) {
        bail!("There is already a template called {:?}", t.name);
    }
    let f = &mut t.fields;
    f.name = "Template".into();
    f.group_id = None;
    f.proxy = String::new();
    f.signup = SignupDetails::default();
    f.tags.retain(|x| x.tag != WARMED_TAG);
    f.start_urls = f.start_urls.iter().map(|u| u.trim().to_string()).filter(|u| !u.is_empty()).collect();
    if let Some(location) = &t.location {
        let text = |k: &str| location.get(k).and_then(Value::as_str).unwrap_or("").trim();
        if text("host").is_empty() || text("username").is_empty() {
            bail!("The location needs the proxy provider's host and username.");
        }
        if text("sessionMode") != "sticky" {
            bail!("A template's location uses sticky sessions, one for each profile.");
        }
        // The exit IP decides the time zone and language.
        f.geoip = true;
        f.timezone.clear();
        f.locale.clear();
    }
    f.validate()?;
    if let Some(w) = &mut t.warmup {
        if !(1..=21).contains(&w.days) {
            bail!("A warm-up's build lasts 1 to 21 days");
        }
        w.pack = w.pack.take().filter(|p| !p.is_empty());
    }
    check_persona(conn, t.warmup.as_ref())?;
    write(conn, &t)?;
    Ok(t)
}

pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM profile_templates WHERE id = ?1", [id])?;
    Ok(())
}

/// Takes an extension folder out of every template that loads it.
pub fn drop_extension(conn: &Connection, path: &str) -> Result<()> {
    for mut t in list(conn)? {
        let before = t.fields.extension_paths.len();
        t.fields.extension_paths.retain(|x| x != path);
        if t.fields.extension_paths.len() != before {
            write(conn, &t)?;
        }
    }
    Ok(())
}

/// Rewrites every template's extension paths (a restore moves the library to this computer's folder).
pub fn map_extensions(conn: &Connection, mut to: impl FnMut(&[String]) -> Vec<String>) -> Result<()> {
    for mut t in list(conn)? {
        let paths = to(&t.fields.extension_paths);
        if paths != t.fields.extension_paths {
            t.fields.extension_paths = paths;
            write(conn, &t)?;
        }
    }
    Ok(())
}

/// Makes `count` profiles from a template, named "<prefix> 1" and on, or on from the highest number there is: a
/// template is used again and again. All of them, or none.
pub fn create_from(conn: &Connection, paths: &Paths, spec: FromTemplate) -> Result<Vec<Profile>> {
    let t = get(conn, &spec.template_id)?;
    let most = if t.location.is_some() { MOST_WITH_LOCATION } else { MOST };
    if spec.count == 0 || spec.count > most {
        bail!("Count must be between 1 and {most}");
    }
    check_persona(conn, t.warmup.as_ref())?;
    if t.fields.extension_paths.iter().any(|p| !std::path::Path::new(p).is_dir()) {
        bail!("An extension this template loads is missing. Edit the template.");
    }
    let sessions: &[Tested] = match &t.location {
        None => &[],
        Some(location) => {
            if spec.sessions.len() < spec.count {
                bail!("Each profile needs its own tested proxy: {} of {} passed.", spec.sessions.len(), spec.count);
            }
            let country = location.get("country").and_then(Value::as_str).unwrap_or("");
            // Exit IPs profiles browse from today, by what the pool's last checks found.
            let have = profiles::list(conn)?;
            let mut taken: HashSet<String> = proxies::list(conn)?.into_iter()
                .filter(|x| have.iter().any(|p| !p.fields.proxy.is_empty() && p.fields.proxy == x.address))
                .filter_map(|x| x.check.and_then(|c| c.ip))
                .collect();
            for s in &spec.sessions {
                if s.address.trim().is_empty() || !s.check.ok {
                    bail!("Only a proxy that passed its check can be assigned.");
                }
                if !country.is_empty() && !s.check.country.as_deref().is_some_and(|c| c.eq_ignore_ascii_case(country)) {
                    bail!("A tested proxy doesn't exit in {}. Test the sessions again.", country.to_uppercase());
                }
                let Some(ip) = s.check.ip.clone() else { bail!("A tested proxy has no exit IP. Test the sessions again.") };
                if !taken.insert(ip.clone()) {
                    bail!("The exit IP {ip} is already in use. Test the sessions again.");
                }
            }
            &spec.sessions
        }
    };
    let prefix = spec.name_prefix.trim();
    let prefix = if prefix.is_empty() { t.name.as_str() } else { prefix };
    let last = profiles::list(conn)?.iter()
        .filter_map(|p| p.fields.name.strip_prefix(prefix)?.strip_prefix(' ')?.parse::<u32>().ok())
        .max().unwrap_or(0) as usize;
    let tx = conn.unchecked_transaction()?;
    let mut out = Vec::with_capacity(spec.count);
    for i in 0..spec.count {
        let mut fields = t.fields.clone();
        fields.name = format!("{prefix} {}", last + i + 1);
        fields.fingerprint_seed = profiles::random_seed();
        fields.group_id = spec.group_id.clone();
        if let Some(s) = sessions.get(i) {
            fields.proxy = s.address.trim().to_string();
            fields.geoip = true;
        }
        out.push(profiles::create(&tx, paths, fields)?);
    }
    for s in sessions {
        let kept = proxies::keep(&tx, s.address.trim(), &t.name, "")?;
        proxies::record(&tx, &kept.id, s.check.clone())?;
    }
    tx.commit()?;
    Ok(out)
}

impl Core {
    pub fn templates(&self) -> Result<Vec<Template>> {
        self.with_db(|c| list(c))
    }

    pub fn save_template(&self, t: Template) -> Result<Template> {
        self.with_db(|c| save(c, t))
    }

    pub fn delete_template(&self, id: &str) -> Result<()> {
        self.with_db(|c| delete(c, id))
    }

    pub fn create_from_template(&self, spec: FromTemplate) -> Result<Vec<Profile>> {
        let made = self.with_db(|c| create_from(c, &self.paths, spec))?;
        (self.notify)("profiles-changed", Value::Null);
        (self.notify)("proxies-changed", Value::Null);
        Ok(made)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxies::Check;

    fn paths() -> Paths {
        Paths::new(std::env::temp_dir().join("masq-templates-test"), std::env::temp_dir().join("masq-templates-test-cache"))
    }

    fn location() -> Map<String, Value> {
        serde_json::json!({ "host": "gate.example", "username": "u", "password": "p", "country": "us", "sessionMode": "sticky" })
            .as_object().unwrap().clone()
    }

    fn template() -> Template {
        Template {
            name: " US shoppers ".into(),
            fields: ProfileFields {
                engine: profiles::ENGINE_CHROMIUM.into(),
                proxy: "http://old:1".into(),
                timezone: "Asia/Kolkata".into(),
                start_urls: vec![" https://example.com ".into(), "".into()],
                ..Default::default()
            },
            location: Some(location()),
            ..Default::default()
        }
    }

    fn tested(n: u8, country: &str) -> Tested {
        Tested {
            address: format!("http://u{n}:p@gate.example:80"),
            check: Check { ok: true, ip: Some(format!("10.0.0.{n}")), country: Some(country.into()), ..Default::default() },
            profile_id: None,
        }
    }

    fn spec(id: &str, count: usize, sessions: Vec<Tested>) -> FromTemplate {
        FromTemplate { template_id: id.into(), count, name_prefix: "US".into(), group_id: None, sessions }
    }

    #[test]
    fn saving_keeps_only_what_profiles_share() {
        let conn = crate::db::memory();
        let t = save(&conn, template()).unwrap();
        assert_eq!((t.name.as_str(), t.fields.proxy.as_str(), t.fields.timezone.as_str()), ("US shoppers", "", ""));
        assert_eq!(t.fields.start_urls, ["https://example.com"]);
        assert!(save(&conn, template()).unwrap_err().to_string().contains("already"));
        let gone = Template { name: "x".into(), warmup: Some(TemplateWarmup { pack: Some("nope".into()), days: 14, upkeep: true }), ..template() };
        assert!(save(&conn, gone).unwrap_err().to_string().contains("persona"));
    }

    #[test]
    fn each_profile_gets_its_own_proxy_and_seed() {
        let conn = crate::db::memory();
        let t = save(&conn, template()).unwrap();
        let made = create_from(&conn, &paths(), spec(&t.id, 2, vec![tested(1, "US"), tested(2, "us"), tested(3, "US")])).unwrap();
        assert_eq!(made.iter().map(|p| p.fields.name.as_str()).collect::<Vec<_>>(), ["US 1", "US 2"]);
        assert_ne!(made[0].fields.proxy, made[1].fields.proxy);
        assert!(made.iter().all(|p| p.fields.geoip && p.fields.engine == profiles::ENGINE_CHROMIUM));
        assert_eq!(proxies::list(&conn).unwrap().len(), 3); // the third is a spare
        let more = create_from(&conn, &paths(), spec(&t.id, 1, vec![tested(4, "US")])).unwrap();
        assert_eq!(more[0].fields.name, "US 3");
        // The first one's exit IP is spoken for now.
        assert!(create_from(&conn, &paths(), spec(&t.id, 1, vec![tested(1, "US")])).unwrap_err().to_string().contains("in use"));
    }

    #[test]
    fn nothing_is_made_without_a_good_proxy_for_each() {
        let conn = crate::db::memory();
        let t = save(&conn, template()).unwrap();
        for bad in [vec![tested(1, "US")], vec![tested(1, "US"), tested(2, "IN")], vec![tested(1, "US"), tested(1, "US")]] {
            assert!(create_from(&conn, &paths(), spec(&t.id, 2, bad)).is_err());
        }
        assert!(profiles::list(&conn).unwrap().is_empty());
    }
}
