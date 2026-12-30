//! SQLite store. Profile settings live in a JSON `data` column so new fields only
//! need a serde default, not a schema migration.
use anyhow::Result;
use rusqlite::Connection;
use std::path::Path;

pub(crate) const MIGRATIONS: &[&str] = &[r#"
    CREATE TABLE profiles (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        user_data_dir TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_launched_at TEXT
    );
    CREATE TABLE groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL
    );
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE warmups (
        profile_id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE flows (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
    CREATE TABLE flow_data (
        flow_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (flow_id, profile_id)
    );
    CREATE TABLE schedules (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
    CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        flow_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        data TEXT NOT NULL
    );
    CREATE INDEX runs_by_time ON runs (started_at);
"#, r#"
    CREATE TABLE proxies (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE logins (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        data TEXT NOT NULL,
        secret BLOB NOT NULL
    );
    CREATE INDEX logins_by_profile ON logins (profile_id);
"#, r#"
    ALTER TABLE profiles ADD COLUMN last_run_at TEXT;
    ALTER TABLE profiles ADD COLUMN last_run_name TEXT;
"#, r#"
    CREATE TABLE phone_warmups (
        phone_id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE personas (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE plans (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
    CREATE TABLE plan_runs (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        data TEXT NOT NULL
    );
    CREATE INDEX plan_runs_by_plan ON plan_runs (plan_id, started_at);
"#, r#"
    CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        site TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX accounts_by_profile ON accounts (profile_id);
    CREATE INDEX accounts_by_site ON accounts (site, created_at);
    CREATE TABLE signup_routes (
        site TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE used_mails (
        profile_id TEXT NOT NULL,
        key TEXT NOT NULL,
        site TEXT NOT NULL,
        used_at TEXT NOT NULL,
        PRIMARY KEY (profile_id, key)
    );
"#, r#"
    CREATE TABLE profile_templates (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE flow_versions (
        id TEXT PRIMARY KEY,
        flow_id TEXT NOT NULL,
        saved_at TEXT NOT NULL,
        name TEXT NOT NULL,
        data TEXT NOT NULL
    );
    CREATE INDEX flow_versions_by_flow ON flow_versions (flow_id, saved_at DESC);
    CREATE TABLE flow_trash (
        id TEXT PRIMARY KEY,
        deleted_at TEXT NOT NULL,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        flow_data TEXT NOT NULL,
        schedules TEXT NOT NULL
    );
    CREATE TABLE profile_traffic (
        profile_id TEXT PRIMARY KEY,
        bytes INTEGER NOT NULL DEFAULT 0,
        blocked INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
    );
"#, r#"
    CREATE TABLE passkeys (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        credential_id TEXT NOT NULL,
        data TEXT NOT NULL,
        secret BLOB NOT NULL
    );
    CREATE INDEX passkeys_by_profile ON passkeys (profile_id);
    CREATE UNIQUE INDEX passkeys_unique ON passkeys (profile_id, rp_id, credential_id);
"#, r#"
    CREATE TABLE search_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        flow_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        data TEXT NOT NULL
    );
    CREATE INDEX search_events_by_flow ON search_events (flow_id, id DESC);
    CREATE INDEX search_events_by_run ON search_events (run_id);
"#, r#"
    CREATE TABLE search_leases (
        flow_id TEXT NOT NULL,
        keyword_key TEXT NOT NULL,
        keyword TEXT NOT NULL,
        owner TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        leased_until INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (flow_id, keyword_key)
    );
    CREATE INDEX search_leases_by_state ON search_leases (flow_id, status, leased_until);
"#, r#"
    CREATE TABLE search_proxy_cooldowns (
        proxy TEXT PRIMARY KEY,
        until_ts INTEGER NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        blocks INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL DEFAULT 0
    );
"#];

/// Something asked for by id that isn't in the store (a profile, group, flow or run). Its text is what the person
/// reads; the type is how the Automation API knows to answer 404.
#[derive(Debug)]
pub struct Missing(pub &'static str);

impl std::fmt::Display for Missing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Missing {}

pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    #[cfg(unix)]
    {
        // Holds proxy credentials and the license key.
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    migrate(&conn)?;
    Ok(conn)
}

pub fn migrate(conn: &Connection) -> Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    let version: usize = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i + 1)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
pub fn memory() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    conn
}

#[cfg(test)]
mod tests {
    #[test]
    fn migrations_are_idempotent() {
        let conn = super::memory();
        super::migrate(&conn).unwrap();
        let v: usize = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(v, super::MIGRATIONS.len());
    }
}
