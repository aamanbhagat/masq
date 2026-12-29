//! Persona packs: who a warmed-up profile is beyond where it lives. A pack names a few interests, each with what
//! someone into it searches for, watches and reads; a warm-up that uses one (`Warmup::pack`) spends part of each
//! session on them (runner/warmup.py `hobby_pack`) and the rest on the ordinary life of its country.
//!
//! A pack is made once, by Claude from the person's description or by hand, in the app, and saved here as a
//! template many warm-ups can use: no AI runs while a warm-up does.
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const MAX_INTERESTS: usize = 8;
pub const MAX_WORDS: usize = 40;
pub const MAX_SITES: usize = 15;
pub const DEFAULT_FOCUS: f64 = 0.55;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Interest {
    pub name: String,
    /// How much of the persona's time goes to it, 1 to 3.
    pub weight: u32,
    pub searches: Vec<String>,
    /// What they look up on YouTube.
    pub videos: Vec<String>,
    /// Sites they go to, by host ("example.com").
    pub sites: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Persona {
    pub id: String,
    pub name: String,
    /// What the person asked for, in their words (what Claude was told).
    pub brief: String,
    /// Who it is, in a sentence.
    pub about: String,
    /// The language its searches are in (a code such as "en").
    pub lang: String,
    /// The share of a session that goes to its interests, 0.2 to 0.9.
    pub focus: f64,
    pub interests: Vec<Interest>,
    pub created_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
}

/// "https://www.Example.com/a" → "example.com"; what isn't a web address → None. A port is kept.
pub fn host_of(text: &str) -> Option<String> {
    let t = text.trim();
    let rest = match t.split_once("://") {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") => rest,
        Some(_) => return None,
        None => t,
    };
    let host = rest.split(['/', '?', '#']).next()?.rsplit('@').next()?.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let name = host.split(':').next().unwrap_or("");
    let ok = name.contains('.')
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && host.split(':').nth(1).is_none_or(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    ok.then_some(host)
}

/// Words as a list: each trimmed and on one line, none empty or twice (case aside), at most `most`.
fn tidy(words: &[String], most: usize, longest: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in words {
        let w = w.split_whitespace().collect::<Vec<_>>().join(" ");
        if w.is_empty() || w.chars().count() > longest || out.iter().any(|x| x.to_lowercase() == w.to_lowercase()) {
            continue;
        }
        out.push(w);
        if out.len() >= most {
            break;
        }
    }
    out
}

impl Persona {
    /// The pack as it is kept: names and lists tidied, sites as hosts, the focus in range. Fails, saying why, when
    /// there is nothing a warm-up could use.
    pub fn tidied(mut self) -> Result<Self> {
        self.name = self.name.split_whitespace().collect::<Vec<_>>().join(" ");
        if self.name.is_empty() {
            bail!("Give the persona a name");
        }
        self.name = self.name.chars().take(80).collect();
        self.brief = self.brief.trim().chars().take(2000).collect();
        self.about = self.about.trim().chars().take(400).collect();
        self.lang = self.lang.trim().to_lowercase().chars().take(12).collect();
        self.focus = if self.focus.is_finite() && self.focus > 0.0 { self.focus.clamp(0.2, 0.9) } else { DEFAULT_FOCUS };
        let mut kept: Vec<Interest> = Vec::new();
        for it in std::mem::take(&mut self.interests) {
            let mut sites: Vec<String> = Vec::new();
            for h in it.sites.iter().filter_map(|s| host_of(s)) {
                if !sites.contains(&h) && sites.len() < MAX_SITES {
                    sites.push(h);
                }
            }
            let it = Interest {
                name: it.name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect(),
                weight: it.weight.clamp(1, 3),
                searches: tidy(&it.searches, MAX_WORDS, 120),
                videos: tidy(&it.videos, MAX_WORDS, 120),
                sites,
            };
            if it.searches.is_empty() && it.videos.is_empty() && it.sites.is_empty() {
                continue;
            }
            if it.name.is_empty() {
                bail!("Each interest needs a name");
            }
            kept.push(it);
        }
        if kept.is_empty() {
            bail!("Add at least one interest with something to search for, watch or visit");
        }
        if kept.len() > MAX_INTERESTS {
            bail!("A persona has at most {MAX_INTERESTS} interests");
        }
        self.interests = kept;
        Ok(self)
    }

    pub fn sites(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for s in self.interests.iter().flat_map(|i| &i.sites) {
            if !out.contains(s) {
                out.push(s.clone());
            }
        }
        out
    }
}

/// The sites whose names don't resolve: made up, or gone. Looked up in DNS only (nothing is sent to the sites, so
/// no visit from this computer's own IP); a lookup that times out counts as fine, the warm-up finds out for sure.
pub async fn unknown_sites(sites: &[String]) -> Vec<String> {
    let checks = sites.iter().map(|s| {
        let s = s.clone();
        async move {
            let host = s.split(':').next().unwrap_or("").to_string();
            let found = tokio::time::timeout(Duration::from_secs(6), tokio::net::lookup_host((host.as_str(), 443))).await;
            unknown_lookup_result(s, found)
        }
    });
    futures_util::future::join_all(checks).await.into_iter().flatten().collect()
}

fn unknown_lookup_result<I: Iterator>(
    site: String,
    result: Result<std::io::Result<I>, tokio::time::error::Elapsed>,
) -> Option<String> {
    match result {
        Ok(Ok(addrs)) => (addrs.count() == 0).then_some(site),
        Ok(Err(_)) => Some(site),
        // A slow DNS response is inconclusive; the warm-up checks it when it visits.
        Err(_) => None,
    }
}

// ----- storage -------------------------------------------------------------

pub fn list(conn: &Connection) -> Result<Vec<Persona>> {
    let mut stmt = conn.prepare("SELECT data FROM personas")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut out: Vec<Persona> = rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect::<Result<_>>()?;
    out.sort_by_key(|p| p.name.to_lowercase());
    Ok(out)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Persona>> {
    let raw: Option<String> = conn.query_row("SELECT data FROM personas WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    raw.map(|r| serde_json::from_str(&r).map_err(Into::into)).transpose()
}

/// Saves a pack (a new one gets an id), tidied, and returns it as kept.
pub fn save(conn: &Connection, p: Persona) -> Result<Persona> {
    let mut p = p.tidied()?;
    let now = Utc::now();
    if p.id.is_empty() {
        p.id = uuid::Uuid::new_v4().to_string();
        p.created_at = Some(now);
    } else if let Some(old) = get(conn, &p.id)? {
        p.created_at = old.created_at;
    } else {
        return Err(anyhow!("That persona was deleted"));
    }
    p.updated_at = Some(now);
    if list(conn)?.iter().any(|o| o.id != p.id && o.name.to_lowercase() == p.name.to_lowercase()) {
        bail!("There is already a persona called {:?}", p.name);
    }
    conn.execute(
        "INSERT INTO personas (id, data) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        [&p.id, &serde_json::to_string(&p)?],
    )?;
    Ok(p)
}

pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM personas WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(w: &[&str]) -> Vec<String> {
        w.iter().map(|s| s.to_string()).collect()
    }

    fn pack() -> Persona {
        Persona {
            name: "  Bass   fishing fan ".into(),
            focus: 3.0,
            interests: vec![
                Interest { name: "Bass fishing".into(), weight: 9, searches: words(&["best lures", " Best  lures", "", "Рыбалка", "рыбалка", "lake report"]),
                           videos: vec![], sites: words(&["https://www.Bassmaster.com/news", "bassmaster.com", "ftp://x.com", "not a site", "localhost", "a.com:8080"]) },
                Interest { name: "Empty".into(), ..Default::default() },
            ],
            ..Default::default()
        }
    }

    #[test]
    fn a_pack_is_kept_tidy() {
        let p = pack().tidied().unwrap();
        assert_eq!((p.name.as_str(), p.focus, p.interests.len()), ("Bass fishing fan", 0.9, 1));
        let it = &p.interests[0];
        assert_eq!(it.weight, 3);
        assert_eq!(it.searches, ["best lures", "Рыбалка", "lake report"]);
        assert_eq!(it.sites, ["bassmaster.com", "a.com:8080"]);
        assert_eq!(Persona { focus: f64::NAN, ..pack() }.tidied().unwrap().focus, DEFAULT_FOCUS);
        assert!(Persona { name: " ".into(), ..pack() }.tidied().unwrap_err().to_string().contains("name"));
        assert!(Persona { interests: vec![], ..pack() }.tidied().unwrap_err().to_string().contains("at least one"));
        let unnamed = Interest { name: "".into(), searches: words(&["x"]), ..Default::default() };
        assert!(Persona { interests: vec![unnamed], ..pack() }.tidied().is_err());
    }

    #[test]
    fn hosts() {
        assert_eq!(host_of("HTTPS://www.Example.co.uk/path?q=1").as_deref(), Some("example.co.uk"));
        assert_eq!(host_of("user@shop.example").as_deref(), Some("shop.example"));
        for bad in ["", "example", ".example.com", "example.com.", "javascript:alert(1)", "exa mple.com", "a.com:", "a.com:x"] {
            assert_eq!(host_of(bad), None, "{bad}");
        }
    }

    #[test]
    fn storage() {
        let conn = crate::db::memory();
        let a = save(&conn, pack()).unwrap();
        assert!(!a.id.is_empty() && a.created_at.is_some());
        assert!(save(&conn, Persona { id: String::new(), name: "BASS FISHING FAN".into(), ..pack() }).unwrap_err().to_string().contains("already"));
        let b = save(&conn, Persona { about: "Texan".into(), ..a.clone() }).unwrap();
        assert_eq!((b.id.as_str(), b.created_at, b.about.as_str()), (a.id.as_str(), a.created_at, "Texan"));
        assert_eq!(list(&conn).unwrap().len(), 1);
        delete(&conn, &a.id).unwrap();
        assert!(get(&conn, &a.id).unwrap().is_none());
        assert!(save(&conn, b).unwrap_err().to_string().contains("deleted"));
    }

    #[test]
    fn unknown_site_lookup_results_are_classified_without_network_access() {
        use std::net::SocketAddr;
        let no_addresses: std::iter::Empty<SocketAddr> = std::iter::empty();
        assert_eq!(unknown_lookup_result("gone.example".into(), Ok(Ok(no_addresses))), Some("gone.example".into()));

        let addresses: [SocketAddr; 1] = ["127.0.0.1:443".parse().unwrap()];
        assert_eq!(unknown_lookup_result("live.example".into(), Ok(Ok(addresses.into_iter()))), None);

        let failed: std::io::Result<std::iter::Empty<SocketAddr>> = Err(std::io::Error::other("NXDOMAIN"));
        assert_eq!(unknown_lookup_result("missing.example".into(), Ok(failed)), Some("missing.example".into()));
    }
}
