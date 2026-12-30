//! Every request the app can make of the core, by name. Arguments and results are JSON.
use crate::clear::Category;
use crate::core::Core;
use anyhow::{anyhow, bail, Result};
use serde::de::DeserializeOwned;
use serde_json::{json, Map, Value};
use std::sync::Arc;

fn arg<T: DeserializeOwned>(params: &Value, key: &str) -> Result<T> {
    serde_json::from_value(params.get(key).cloned().unwrap_or(Value::Null)).map_err(|e| anyhow!("Bad value for {key}: {e}"))
}

/// Writes a file only its owner can read (on macOS and Linux): exported cookies are sign-ins in plain text. It is
/// written whole beside the target, then renamed over it, so a file of that name already there (readable by
/// others) is replaced rather than written into, and a write cut off never takes the name.
pub(crate) fn write_private(path: &std::path::Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let name = path.file_name().ok_or_else(|| anyhow!("Choose a file to save to"))?;
    let part = path.with_file_name(format!(".{}.{}.part", name.to_string_lossy(), uuid::Uuid::new_v4()));
    let written = (|| -> std::io::Result<()> {
        let mut open = std::fs::OpenOptions::new();
        open.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
        let mut f = open.open(&part)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&part, path)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&part);
        return Err(anyhow!("{} couldn't be saved: {e}", path.display()));
    }
    Ok(())
}

/// The names `dispatch` answers, so the app's side can be checked against them.
pub const METHODS: &[&str] = &[
    "list_profiles", "create_profile", "update_profile", "clone_profile", "bulk_create", "list_templates", "save_template", "delete_template", "create_from_template", "delete_profiles", "default_profile", "new_seed",
    "reseed_profiles", "set_proxies",
    "list_groups", "save_group", "delete_group", "set_group", "statuses", "start_profiles", "stop_profiles", "stop_all", "clear_data",
    "export_cookies", "import_cookies", "test_proxy", "runtime_info", "browser_updates", "setup", "list_engines", "install_engine", "list_extensions", "add_extension", "update_extension", "remove_extension", "check_extensions", "get_preview",
    "get_settings", "save_settings", "captcha_balance", "regenerate_token", "mcp_tunnel_status", "mcp_tunnel_start", "mcp_tunnel_stop", "mcp_tunnel_login", "mcp_tunnel_install_deps", "mcp_update_check", "mcp_update_install", "mcp_update_reset", "mcp_regenerate_token", "telegram_state", "telegram_link_code", "telegram_unlink", "list_warmups", "warmup_start", "warmup_pause", "warmup_resume", "warmup_stop", "warmup_set_upkeep", "warmup_set_follow_ip", "warmup_set_socials", "warmup_set_pack", "list_personas", "save_persona", "delete_persona",
    "warmup_delete", "warmup_run_now", "sync_state", "sync_start", "sync_stop", "sync_set_follower", "sync_align", "arrange_windows", "list_flows", "save_flow",
    "delete_flow", "check_flow", "ai_try", "ai_stop", "ai_look", "flow_inputs", "save_flow_inputs", "run_flow", "control_run", "stop_run", "list_runs", "get_run",
    "list_schedules", "save_schedule", "delete_schedule", "list_search_events", "clear_search_events", "list_search_proxy_health", "search_queue_seed", "search_queue_claim", "search_queue_complete", "search_queue_status", "search_queue_reset", "list_plans", "save_plan", "delete_plan", "start_plan", "stop_plan", "list_plan_runs", "record_start", "record_stop", "record_pause", "pick_element", "pick_point", "pick_cancel",
    "test_element", "scrape_pick", "scrape_preview", "scrape_detect",
    "check_profile", "google_status", "google_check", "list_proxy_pool", "add_pool_proxies", "delete_pool_proxies", "set_proxy_change_url", "set_proxy_phone", "list_android_phones", "check_pool_proxies", "change_proxy_ip",
    "get_proxy_watch", "set_proxy_watch", "replace_dead_proxies", "run_failures", "adopt_proxies",
    "list_profile_traffic", "reset_profile_traffic",
    "list_flow_versions", "get_flow_version", "restore_flow_version", "list_flow_trash", "restore_deleted_flow", "purge_deleted_flow", "empty_flow_trash", "retry_failed_run", "preflight_run", "flow_health", "flows_health",
    "rustproxy_status", "rustproxy_request", "rustproxy_release",
    "list_logins", "save_login", "delete_login", "reveal_login", "login_code", "import_logins_csv", "export_logins_csv", "list_passkeys", "delete_passkey", "backup_profiles", "backup_app", "restore_backup", "restore_stop",
    "list_phones", "create_phone", "start_phone", "stop_phone", "delete_phone", "phone_stream_token", "phone_details", "phone_countries",
    "mobilerun_proxies", "mobilerun_proxy_create", "mobilerun_proxy_take", "phone_link", "phone_link_take", "phone_profile_ip", "phone_set_network", "phone_set_idle_timeout", "phone_screen", "phone_warmups", "phone_warmup_start", "phone_warmup_op",
    "cloud_list", "cloud_get", "cloud_create", "cloud_stop", "cloud_label", "cloud_attach", "cloud_inspect_url", "cloud_live_start", "cloud_live_send", "cloud_live_stop",
    "cloud_tabs", "cloud_tab", "cloud_share", "cloud_events", "cloud_save_recording", "cloud_profiles", "cloud_profile_delete",
    "cloud_import_cookies", "cloud_cookies_to_profile", "cloud_runs", "cloud_run_create", "cloud_run_get", "cloud_run_cancel", "cloud_handoff_done",
    "list_accounts", "delete_account", "account_password", "export_accounts", "signup_start", "signup_sites_start", "account_check_start", "login_start",
    "signup_routes", "signup_route_delete", "run_answer", "claude_check_key", "claude_stream", "claude_stream_stop", "ai_test", "ai_models", "ai_ask", "ai_chat", "ollama_state", "ollama_set",
    "cleanup_scan", "cleanup_delete",
];

pub async fn dispatch(core: &Arc<Core>, method: &str, p: Value) -> Result<Value> {
    Ok(match method {
        // ----- profiles and groups -----
        "list_profiles" => json!(core.list()?),
        "create_profile" => json!(core.create(arg(&p, "fields")?)?),
        "update_profile" => json!(core.update(&arg::<String>(&p, "id")?, arg(&p, "fields")?)?),
        "clone_profile" => json!(core.clone_profile(&arg::<String>(&p, "id")?)?),
        "bulk_create" => json!(core.bulk_create(arg(&p, "spec")?)?),
        "list_templates" => json!(core.templates()?),
        "save_template" => json!(core.save_template(arg(&p, "template")?)?),
        "delete_template" => json!(core.delete_template(&arg::<String>(&p, "id")?)?),
        "create_from_template" => json!(core.create_from_template(arg(&p, "spec")?)?),
        "delete_profiles" => json!(core.delete(&arg::<Vec<String>>(&p, "ids")?).await?),
        "default_profile" => json!(crate::profiles::ProfileFields::default()),
        "new_seed" => json!(crate::profiles::random_seed()),
        "reseed_profiles" => json!(core.reseed(&arg::<Vec<String>>(&p, "ids")?)?),
        "set_proxies" => json!(core.set_proxies(&arg::<Vec<(String, String)>>(&p, "proxies")?)?),
        "list_groups" => json!(core.groups()?),
        "save_group" => json!(core.save_group(arg(&p, "id")?, &arg::<String>(&p, "name")?, &arg::<String>(&p, "color")?)?),
        "delete_group" => json!(core.delete_group(&arg::<String>(&p, "id")?)?),
        "set_group" => json!(core.set_group(&arg::<Vec<String>>(&p, "ids")?, arg(&p, "group_id")?)?),
        // ----- the proxy pool -----
        "list_proxy_pool" => json!(core.proxy_pool()?),
        "add_pool_proxies" => json!(core.proxies_add(&arg::<Vec<String>>(&p, "lines")?)?),
        "delete_pool_proxies" => json!(core.proxies_delete(&arg::<Vec<String>>(&p, "ids")?)?),
        "set_proxy_change_url" => json!(core.proxy_set_change_url(&arg::<String>(&p, "id")?, &arg::<String>(&p, "url")?)?),
        "set_proxy_phone" => json!(core.proxy_set_phone(&arg::<String>(&p, "id")?, arg(&p, "phone")?)?),
        "list_android_phones" => core.android_phones().await?,
        "check_pool_proxies" => json!(core.proxies_check(arg(&p, "ids")?).await?),
        "change_proxy_ip" => core.proxy_change_ip(&arg::<String>(&p, "id")?).await?,
        "get_proxy_watch" => json!(core.proxy_watch()?),
        "set_proxy_watch" => json!(core.set_proxy_watch(arg(&p, "watch")?)?),
        "replace_dead_proxies" => json!(core.replace_dead_proxies(&arg::<Vec<String>>(&p, "ids")?).await?),
        "run_failures" => json!(core.run_failures()?),
        "adopt_proxies" => json!(core.proxies_adopt(&arg::<String>(&p, "name")?, &arg::<Vec<crate::proxies::Tested>>(&p, "items")?)?),
        "list_profile_traffic" => core.profile_traffic_map()?,
        "reset_profile_traffic" => json!(core.reset_profile_traffic(&arg::<String>(&p, "id")?)?),
        "rustproxy_status" => json!(core.rustproxy_status().await?),
        "rustproxy_request" => json!(
            core.rustproxy_request(
                &arg::<Option<String>>(&p, "network")?.unwrap_or_else(|| "keep".into()),
                arg::<Option<bool>>(&p, "rotate")?.unwrap_or(false),
                arg::<Option<u32>>(&p, "airplane_secs")?,
            )
            .await?
        ),
        "rustproxy_release" => json!(core.rustproxy_release().await?),
        // ----- saved logins (the keychain may ask the person first: off the async threads) -----
        "list_logins" => json!(core.logins(&arg::<String>(&p, "profile_id")?)?),
        "save_login" => {
            let (core, input) = (core.clone(), arg(&p, "login")?);
            json!(tokio::task::spawn_blocking(move || core.login_save(input)).await??)
        }
        // ----- backups (long file work: off the async threads) -----
        // Locked cookies are read out of their browsers first (a few seconds each), so a short password is told before.
        "backup_profiles" => {
            let (core, ids, path, password) = (core.clone(), arg::<Vec<String>>(&p, "ids")?, arg::<String>(&p, "path")?, arg::<String>(&p, "password")?);
            crate::backup::check_password(&password)?;
            let carried = core.carry_cookies(&ids).await;
            tokio::task::spawn_blocking(move || core.backup(&ids, &path, &password, &carried)).await??
        }
        "backup_app" => {
            let (core, path, password) = (core.clone(), arg::<String>(&p, "path")?, arg::<String>(&p, "password")?);
            crate::backup::check_password(&password)?;
            let ids: Vec<String> = core.list()?.into_iter().map(|p| p.id).collect();
            let carried = core.carry_cookies(&ids).await;
            tokio::task::spawn_blocking(move || core.backup_app(&path, &password, &carried)).await??
        }
        "restore_backup" => {
            let (c, path, password) = (core.clone(), arg::<String>(&p, "path")?, arg::<String>(&p, "password")?);
            let mut got = tokio::task::spawn_blocking(move || c.restore(&path, &password)).await??;
            if got["app"] == json!(true) {
                // The restored settings may turn the Automation API on, or move it to another port.
                if let Err(e) = core.restart_api().await {
                    got["api_error"] = json!(e.to_string());
                }
                // And the Telegram bot as the settings now say (a restored one comes in turned off): a bot running
                // here keeps neither an old token nor an old list of linked accounts until the next start.
                core.restart_telegram().await;
            }
            got
        }
        // Quitting from the window while a restore runs: the window waits for it, or asks it to stop and undo itself.
        "restore_stop" => json!(core.restore.stop()),
        "delete_login" => json!(core.login_delete(&arg::<String>(&p, "id")?)?),
        "reveal_login" => {
            let (core, id) = (core.clone(), arg::<String>(&p, "id")?);
            tokio::task::spawn_blocking(move || core.login_reveal(&id)).await??
        }
        "login_code" => {
            let (core, id) = (core.clone(), arg::<String>(&p, "id")?);
            tokio::task::spawn_blocking(move || core.login_code(&id)).await??
        }
        "import_logins_csv" => {
            let (core, pid, csv) = (core.clone(), arg::<String>(&p, "profile_id")?, arg::<String>(&p, "csv")?);
            let on_exists = arg::<Option<String>>(&p, "on_exists")?.unwrap_or_else(|| "skip".into());
            let dry_run = arg::<Option<bool>>(&p, "dry_run")?.unwrap_or(false);
            tokio::task::spawn_blocking(move || core.logins_import_csv(&pid, &csv, &on_exists, dry_run)).await??
        }
        "export_logins_csv" => {
            let (core, pid) = (core.clone(), arg::<String>(&p, "profile_id")?);
            let format = arg::<Option<String>>(&p, "format")?.unwrap_or_else(|| "apple".into());
            tokio::task::spawn_blocking(move || core.logins_export_csv(&pid, &format)).await??
        }
        "list_passkeys" => json!(core.passkeys(&arg::<String>(&p, "profile_id")?)?),
        "delete_passkey" => json!(core.passkey_delete(&arg::<String>(&p, "id")?)?),
        // ----- browsers -----
        "statuses" => json!(core.sup.statuses()),
        "start_profiles" => json!(core.start_many(arg(&p, "ids")?).await),
        "stop_profiles" => json!(core.sup.stop_many(&arg::<Vec<String>>(&p, "ids")?).await),
        "stop_all" => json!(core.sup.stop_all().await),
        "clear_data" => {
            let (ids, categories): (Vec<String>, Vec<Category>) = (arg(&p, "ids")?, arg(&p, "categories")?);
            if categories.is_empty() {
                bail!("Choose at least one kind of data to clear");
            }
            core.sup.stop_many(&ids).await;
            // Each profile on its own: one that can't be cleared now (starting, or its files in use) doesn't leave
            // the ones after it as they were.
            let (mut total, mut failed) = (0, Vec::new());
            for id in &ids {
                match core.clear_data(id, &categories).await {
                    Ok(n) => total += n,
                    Err(e) => failed.push(format!("{e:#}")),
                }
            }
            match failed.len() {
                0 => json!(total),
                n if n == ids.len() => bail!("{}", failed[0]),
                n => bail!("{n} of {} profiles couldn't be cleared: {}", ids.len(), failed[0]),
            }
        }
        "export_cookies" => {
            let (id, format, path): (String, String, String) = (arg(&p, "id")?, arg(&p, "format")?, arg(&p, "path")?);
            if !matches!(format.as_str(), "json" | "netscape") {
                bail!("Unknown cookie format");
            }
            let v = core.cookies(&id, "cookies_export", json!({ "format": format })).await?;
            write_private(std::path::Path::new(&path), v.as_str().unwrap_or_default().as_bytes())?;
            Value::Null
        }
        "import_cookies" => {
            let path = arg::<String>(&p, "path")?;
            let data = std::fs::read_to_string(&path).map_err(|e| match e.kind() {
                std::io::ErrorKind::InvalidData => anyhow!("{path} isn't a cookie file Masq can read. Export the cookies as JSON or as cookies.txt."),
                _ => anyhow!("Couldn't read {path}: {e}"),
            })?;
            // Without the mark some Windows editors put at the start of a file: with it, JSON isn't seen as JSON.
            let data = data.trim_start_matches('\u{feff}');
            core.cookies(&arg::<String>(&p, "id")?, "cookies_import", json!({ "data": data })).await?
        }
        "test_proxy" => core.test_proxy(&arg::<String>(&p, "proxy")?).await?,
        "check_profile" => core.profile_check(&arg::<String>(&p, "id")?).await?,
        // Copies every profile's cookie file (the app asks at each change to the list): off the async threads.
        "google_status" => {
            let (core, ids) = (core.clone(), arg::<Option<Vec<String>>>(&p, "ids")?);
            json!(tokio::task::spawn_blocking(move || core.google_status(ids)).await??)
        }
        "google_check" => json!(core.google_check(&arg::<String>(&p, "id")?).await?),
        "runtime_info" => core.info().await?,
        "browser_updates" => json!(core.browser_updates()),
        "setup" => core.setup().await?,
        "list_engines" => core.engines().await?,
        "cleanup_scan" => core.cleanup_scan(arg::<i64>(&p, "days")?).await?,
        "cleanup_delete" => json!(core.cleanup_delete(arg(&p, "items")?).await?),
        "install_engine" => json!(core.engine_install(&arg::<String>(&p, "engine")?).await?),
        "list_extensions" => json!(core.extensions()?),
        "add_extension" => json!(core.extension_add(&arg::<String>(&p, "link")?).await?),
        "update_extension" => json!(core.extension_update(&arg::<String>(&p, "id")?).await?),
        "remove_extension" => json!(core.extension_remove(&arg::<String>(&p, "id")?)?),
        "check_extensions" => json!(core.extension_check().await?),
        "get_preview" => json!(core.preview(&arg::<String>(&p, "id")?)),
        "get_settings" => json!(core.settings()?),
        "save_settings" => json!(core.save_settings(arg(&p, "settings")?).await?),
        "captcha_balance" => {
            let s = core.settings()?;
            json!(crate::captcha::balance(&s.captcha_provider, &s.captcha_key).await?)
        }
        "regenerate_token" => json!(crate::profiles::new_token()),
        "telegram_state" => core.telegram_state()?,
        "telegram_link_code" => core.telegram_link_code()?,
        "telegram_unlink" => json!(core.telegram_unlink(arg::<i64>(&p, "id")?)?),
        // ----- warm-up -----
        "list_warmups" => json!(core.warmups()?),
        "warmup_start" => {
            let days: u32 = arg(&p, "days")?;
            if !(1..=21).contains(&days) {
                bail!("A warm-up's build lasts 1 to 21 days");
            }
            // Upkeep is on unless it is turned off.
            let upkeep = p.get("upkeep").and_then(Value::as_bool).unwrap_or(true);
            let socials: Vec<String> = if p.get("socials").is_some_and(|v| !v.is_null()) { arg(&p, "socials")? } else { Vec::new() };
            let pack: Option<String> = if p.get("pack").is_some() { arg(&p, "pack")? } else { None };
            json!(core.warmup_start(&arg::<Vec<String>>(&p, "ids")?, days, upkeep, arg(&p, "targets")?, socials, pack).await)
        }
        "warmup_pause" => json!(core.warmup_pause(&arg::<String>(&p, "id")?)?),
        "warmup_resume" => json!(core.warmup_resume(&arg::<String>(&p, "id")?)?),
        "warmup_stop" => json!(core.warmup_stop(&arg::<String>(&p, "id")?).await?),
        "warmup_set_upkeep" => json!(core.warmup_set_upkeep(&arg::<String>(&p, "id")?, arg(&p, "on")?)?),
        "warmup_set_follow_ip" => json!(core.warmup_set_follow_ip(&arg::<String>(&p, "id")?, arg(&p, "on")?)?),
        "warmup_set_socials" => json!(core.warmup_set_socials(&arg::<String>(&p, "id")?, arg(&p, "socials")?)?),
        "warmup_set_pack" => json!(core.warmup_set_pack(&arg::<String>(&p, "id")?, arg(&p, "pack")?)?),
        "warmup_delete" => json!(core.warmup_delete(&arg::<String>(&p, "id")?)?),
        // ----- persona packs -----
        "list_personas" => json!(core.personas()?),
        "save_persona" => core.persona_save(arg(&p, "persona")?).await?,
        "delete_persona" => json!(core.persona_delete(&arg::<String>(&p, "id")?)?),
        "warmup_run_now" => json!(core.warmup_run_now(&arg::<String>(&p, "id")?)?),
        // ----- sync -----
        "sync_state" => json!(core.sup.sync_state()),
        "sync_start" => json!(core.sync_start(arg(&p, "leader")?, arg(&p, "followers")?).await?),
        "sync_stop" => json!(core.sync_stop().await),
        "sync_set_follower" => json!(core.sync_follower(&arg::<String>(&p, "id")?, arg(&p, "active")?).await?),
        "sync_align" => json!(core.sync_align().await?),
        // ----- phones (Mobilerun) -----
        "list_phones" => json!(core.phones().await?),
        "create_phone" => json!(core.phone_create(arg(&p, "phone")?).await?),
        "start_phone" => json!(core.phone_start(&arg::<String>(&p, "id")?).await?),
        "stop_phone" => json!(core.phone_stop(&arg::<String>(&p, "id")?).await?),
        "delete_phone" => json!(core.phone_delete(&arg::<String>(&p, "id")?).await?),
        "phone_stream_token" => json!(core.phone_stream_token(&arg::<String>(&p, "id")?).await?),
        "phone_details" => json!(core.phone_details(&arg::<String>(&p, "id")?).await?),
        "phone_countries" => json!(core.phone_countries().await?),
        "mobilerun_proxies" => json!(core.mobilerun_proxies().await?),
        "mobilerun_proxy_create" => json!(core.mobilerun_proxy_create(&arg::<String>(&p, "country")?, &arg::<String>(&p, "kind")?, arg::<Option<usize>>(&p, "account_index")?).await?),
        "mobilerun_proxy_take" => json!(core.mobilerun_proxy_take(&arg::<String>(&p, "id")?, arg::<Option<u64>>(&p, "wait_seconds")?.unwrap_or(0)).await?),
        "phone_link" => json!(core.phone_link(&arg::<String>(&p, "id")?).await?),
        "phone_link_take" => json!(core.phone_link_take(&arg::<String>(&p, "id")?, arg::<Option<String>>(&p, "proxy_id")?.as_deref(), arg::<Option<String>>(&p, "pool_id")?.as_deref()).await?),
        "phone_profile_ip" => json!(core.phone_profile_ip(&arg::<String>(&p, "id")?, &arg::<String>(&p, "country")?, arg::<Option<usize>>(&p, "account_index")?).await?),
        "phone_set_network" => json!(core.phone_set_network(&arg::<String>(&p, "id")?, &arg::<Option<String>>(&p, "country")?.unwrap_or_default(), arg::<Option<String>>(&p, "proxy_id")?.as_deref()).await?),
        "phone_set_idle_timeout" => {
            // Asked for in so many words: a missing `minutes` mustn't quietly put the phone back on the default.
            if p.get("minutes").is_none() {
                bail!("Say how many minutes, 0 for off, or null for Mobilerun's default");
            }
            json!(core.phone_set_idle_timeout(&arg::<String>(&p, "id")?, arg::<Option<u32>>(&p, "minutes")?).await?)
        }
        "phone_screen" => core.phone_screen(&arg::<String>(&p, "id")?).await?,
        "phone_warmups" => json!(core.phone_warmups()?),
        "phone_warmup_start" => json!(core.phone_warmup_start(&arg::<String>(&p, "id")?, arg::<Option<bool>>(&p, "upkeep")?.unwrap_or(true)).await?),
        "phone_warmup_op" => json!(core.phone_warmup_op(&arg::<String>(&p, "id")?, &arg::<String>(&p, "op")?)?),
        // ----- cloud browsers (Clearcote) -----
        "cloud_list" => core.cloud_list().await?,
        "cloud_get" => core.cloud_get(&arg::<String>(&p, "id")?).await?,
        "cloud_create" => json!(core.cloud_create(arg(&p, "browser")?).await?),
        "cloud_stop" => json!(core.cloud_stop(&arg::<String>(&p, "id")?).await?),
        "cloud_label" => core.cloud_label(&arg::<String>(&p, "id")?, &arg::<String>(&p, "name")?).await?,
        "cloud_attach" => json!(core.cloud_attach(&arg::<String>(&p, "id")?).await?),
        "cloud_inspect_url" => core.cloud_inspect_url(&arg::<String>(&p, "id")?).await?,
        "cloud_live_start" => core.cloud_live_start(&arg::<String>(&p, "id")?, arg(&p, "control")?).await?,
        "cloud_live_send" => json!(core.cloud_live_send(&arg::<String>(&p, "id")?, &arg::<Vec<Value>>(&p, "messages")?)?),
        "cloud_live_stop" => json!(core.cloud_live_stop(&arg::<String>(&p, "id")?)),
        "cloud_tabs" => core.cloud_tabs(&arg::<String>(&p, "id")?).await?,
        "cloud_tab" => json!(core.cloud_tab(&arg::<String>(&p, "id")?, &arg::<String>(&p, "op")?,
                                            &arg::<Option<String>>(&p, "tab")?.unwrap_or_default(), &arg::<Option<String>>(&p, "url")?.unwrap_or_default()).await?),
        "cloud_share" => core.cloud_share(&arg::<String>(&p, "id")?, arg::<Option<bool>>(&p, "control")?.unwrap_or(false),
                                          arg::<Option<u32>>(&p, "minutes")?.unwrap_or(30), arg::<Option<bool>>(&p, "recording")?.unwrap_or(false)).await?,
        "cloud_events" => core.cloud_events(&arg::<String>(&p, "id")?).await?,
        "cloud_save_recording" => json!(core.cloud_save_recording(&arg::<String>(&p, "id")?, &arg::<String>(&p, "path")?).await?),
        "cloud_profiles" => core.cloud_profiles().await?,
        "cloud_profile_delete" => json!(core.cloud_profile_delete(&arg::<String>(&p, "name")?).await?),
        "cloud_import_cookies" => core.cloud_import_cookies(&arg::<String>(&p, "name")?, arg(&p, "profile_id")?, arg(&p, "file")?,
                                                            arg::<Option<Vec<String>>>(&p, "sites")?.unwrap_or_default(), arg::<Option<bool>>(&p, "replace")?.unwrap_or(false)).await?,
        "cloud_cookies_to_profile" => core.cloud_cookies_to_profile(&arg::<String>(&p, "id")?, &arg::<String>(&p, "profile_id")?).await?,
        "cloud_runs" => core.cloud_runs().await?,
        "cloud_run_create" => core.cloud_run_create(arg(&p, "run")?).await?,
        "cloud_run_get" => core.cloud_run_get(&arg::<String>(&p, "id")?).await?,
        "cloud_run_cancel" => json!(core.cloud_run_cancel(&arg::<String>(&p, "id")?).await?),
        "cloud_handoff_done" => json!(core.cloud_handoff_done(&arg::<String>(&p, "id")?).await?),
        "arrange_windows" => json!(core.arrange_windows(arg(&p, "ids")?, arg(&p, "layout")?, arg(&p, "area")?).await?),
        // ----- automations -----
        "list_flows" => json!(core.flows()?),
        "save_flow" => core.save_flow(arg(&p, "flow")?)?,
        "delete_flow" => json!(core.delete_flow(&arg::<String>(&p, "id")?)?),
        "list_flow_versions" => json!(core.flow_versions(&arg::<String>(&p, "flow_id")?)?),
        "get_flow_version" => json!(core.flow_version(&arg::<String>(&p, "id")?)?),
        "restore_flow_version" => core.restore_flow_version(arg::<Option<String>>(&p, "flow_id")?.as_deref(), &arg::<String>(&p, "id")?)?,
        "list_flow_trash" => json!(core.flow_trash()?),
        "restore_deleted_flow" => core.restore_deleted_flow(&arg::<String>(&p, "id")?)?,
        "purge_deleted_flow" => json!(core.purge_deleted_flow(&arg::<String>(&p, "id")?)?),
        "empty_flow_trash" => json!(core.empty_flow_trash()?),
        "retry_failed_run" => json!(core.run_retry_failed(&arg::<String>(&p, "id")?, Some("manual")).await?),
        "preflight_run" => json!(core.run_preflight(arg(&p, "request")?).await?),
        "flow_health" => json!(core.flow_health(&arg::<String>(&p, "flow_id")?)?),
        "flows_health" => json!(core.flows_health()?),
        "check_flow" => core.flow_check(arg(&p, "flow")?, Vec::new(), &arg::<Option<Vec<Value>>>(&p, "flows")?.unwrap_or_default()).await?,
        "ai_try" => core.ai_try(&arg::<String>(&p, "profile_id")?, &arg::<String>(&p, "run_id")?, arg(&p, "flow")?,
                                arg::<Option<Map<String, Value>>>(&p, "vars")?.unwrap_or_default(), arg::<Option<Vec<Value>>>(&p, "flows")?.unwrap_or_default()).await?,
        "ai_stop" => json!(core.ai_stop(&arg::<String>(&p, "profile_id")?, &arg::<String>(&p, "run_id")?).await?),
        "ai_look" => core.ai_look(&arg::<String>(&p, "profile_id")?, arg::<Option<bool>>(&p, "shot")?.unwrap_or(true)).await?,
        "flow_inputs" => json!(core.flow_inputs(&arg::<String>(&p, "flow_id")?)?),
        "save_flow_inputs" => json!(core.save_flow_inputs(&arg::<String>(&p, "flow_id")?, arg(&p, "rows")?)?),
        "run_flow" => json!(core.run_start(arg(&p, "request")?).await?),
        "control_run" => json!(core.run_ctl(&arg::<String>(&p, "run_id")?, &arg::<String>(&p, "profile_id")?, &arg::<String>(&p, "op")?).await?),
        "stop_run" => json!(core.run_stop(&arg::<String>(&p, "run_id")?).await?),
        "list_runs" => json!(core.runs(arg::<Option<String>>(&p, "flow_id")?.as_deref())?),
        "get_run" => json!(core.run(&arg::<String>(&p, "id")?)?),
        "list_search_events" => json!(core.list_search_events(arg::<Option<String>>(&p, "flow_id")?.as_deref(), arg::<Option<usize>>(&p, "limit")?)?),
        "clear_search_events" => json!(core.clear_search_events(arg::<Option<String>>(&p, "flow_id")?.as_deref())?),
        "list_search_proxy_health" => json!(core.list_search_proxy_health()?),
        "search_queue_seed" => core.search_queue_seed(&arg::<String>(&p, "flow_id")?, &arg::<Vec<String>>(&p, "keywords")?)?,
        "search_queue_claim" => json!(core.search_queue_claim(&arg::<String>(&p, "flow_id")?, &arg::<String>(&p, "owner")?, arg::<Option<i64>>(&p, "lease_sec")?)?),
        "search_queue_complete" => json!(core.search_queue_complete(&arg::<String>(&p, "flow_id")?, &arg::<String>(&p, "keyword")?, arg::<Option<bool>>(&p, "done")?)?),
        "search_queue_status" => core.search_queue_status(&arg::<String>(&p, "flow_id")?)?,
        "search_queue_reset" => json!(core.search_queue_reset(&arg::<String>(&p, "flow_id")?)?),
        "list_schedules" => json!(core.schedules()?),
        "save_schedule" => json!(core.save_schedule(arg(&p, "schedule")?)?),
        "delete_schedule" => json!(core.delete_schedule(&arg::<String>(&p, "id")?)?),
        "list_plans" => json!(core.plans()?),
        "save_plan" => json!(core.save_plan(arg(&p, "plan")?)?),
        "delete_plan" => json!(core.delete_plan(&arg::<String>(&p, "id")?)?),
        "start_plan" => json!(core.plan_start(&arg::<String>(&p, "id")?, "manual", None).await?),
        "stop_plan" => json!(core.plan_stop(&arg::<String>(&p, "run_id")?).await?),
        "list_plan_runs" => json!(core.plan_runs(arg::<Option<String>>(&p, "plan_id")?.as_deref())?),
        "record_start" => core.record_start(&arg::<String>(&p, "profile_id")?, arg::<Option<Vec<String>>>(&p, "taken")?.unwrap_or_default(),
                                            arg::<Option<bool>>(&p, "adaptive")?.unwrap_or(false)).await?,
        "record_stop" => json!(core.record_stop(&arg::<String>(&p, "profile_id")?).await?),
        "record_pause" => core.record_pause(&arg::<String>(&p, "profile_id")?, arg::<bool>(&p, "on")?).await?,
        "pick_point" => core.pick_point(&arg::<String>(&p, "profile_id")?, &arg::<String>(&p, "mode")?).await?,
        "pick_element" => core.pick_element(&arg::<String>(&p, "profile_id")?, arg::<Option<bool>>(&p, "image")?.unwrap_or(false)).await?,
        "pick_cancel" => json!(core.pick_cancel(&arg::<String>(&p, "profile_id")?).await?),
        "test_element" => core.test_element(&arg::<String>(&p, "profile_id")?, arg(&p, "target")?).await?,
        "scrape_pick" => core.scrape_pick(
            &arg::<String>(&p, "profile_id")?, &arg::<String>(&p, "mode")?, &arg::<Option<String>>(&p, "within")?.unwrap_or_default(),
            arg::<Option<Vec<String>>>(&p, "taken")?.unwrap_or_default(),
        ).await?,
        "scrape_preview" => core.scrape_look(&arg::<String>(&p, "profile_id")?, arg(&p, "scraper")?, false).await?,
        "scrape_detect" => core.scrape_look(&arg::<String>(&p, "profile_id")?, Value::Null, true).await?,
        // ----- sign-ups and accounts (accounts.rs) -----
        "list_accounts" => json!(core.accounts(arg::<Option<String>>(&p, "profile")?.as_deref(), arg::<Option<String>>(&p, "site")?.as_deref())?),
        "delete_account" => json!(core.account_delete(&arg::<String>(&p, "id")?)?),
        // The keychain may ask the person first: off the async threads.
        "account_password" => {
            let (core, id) = (core.clone(), arg::<String>(&p, "id")?);
            tokio::task::spawn_blocking(move || core.account_password(&id)).await??
        }
        "export_accounts" => {
            let (core, path, ids) = (core.clone(), arg::<String>(&p, "path")?, arg::<Option<Vec<String>>>(&p, "ids")?);
            tokio::task::spawn_blocking(move || core.export_accounts(&path, ids)).await??
        }
        "signup_start" => json!(core.signup_start(&arg::<String>(&p, "profile")?, &arg::<String>(&p, "url")?,
                                                  arg::<Option<Value>>(&p, "options")?.unwrap_or(Value::Null), "manual").await?),
        "signup_sites_start" => json!(core.signup_sites_start(&arg::<String>(&p, "profile")?, &arg::<Vec<String>>(&p, "urls")?,
                                                              arg::<Option<Value>>(&p, "options")?.unwrap_or(Value::Null), "manual").await?),
        "account_check_start" => json!(core.account_check_start(&arg::<String>(&p, "id")?, "manual").await?),
        "login_start" => json!(core.login_start(&arg::<String>(&p, "id")?, "manual").await?),
        "signup_routes" => json!(core.signup_routes()?),
        "signup_route_delete" => json!(core.signup_route_delete(&arg::<String>(&p, "site")?)?),
        "run_answer" => json!(core.run_answer(&arg::<String>(&p, "run")?, &arg::<String>(&p, "profile")?, &arg::<String>(&p, "value")?).await?),
        "claude_check_key" => core.claude_check_key(&arg::<String>(&p, "key")?, &arg::<String>(&p, "model")?).await?,
        "claude_stream" => core.claude_stream(
            &arg::<String>(&p, "stream_id")?,
            p.get("body").cloned().unwrap_or(Value::Null),
            arg::<Option<Vec<String>>>(&p, "betas")?.unwrap_or_default(),
        ).await?,
        "claude_stream_stop" => {
            core.claude_stream_stop(&arg::<String>(&p, "stream_id")?);
            json!({ "ok": true })
        }
        "ai_test" | "ai_models" => core.ai_connection(method, &arg::<Value>(&p, "connection")?).await?,
        "ai_ask" => core.ai_ask(p).await?,
        "ai_chat" => core.ai_chat(&arg::<String>(&p, "connection_id")?, p.get("body").cloned().unwrap_or(Value::Null)).await?,
        "ollama_state" => crate::ollama::state(&core.settings()?).await,
        "ollama_set" => crate::ollama::set(&core.settings()?, arg::<bool>(&p, "on")?).await?,
        "mcp_tunnel_status" => json!(core.mcp_tunnel_status()),
        "mcp_tunnel_install_deps" => json!(core.mcp_tunnel_install_deps().await?),
        "mcp_tunnel_start" => json!(core.mcp_tunnel_start(arg::<Option<String>>(&p, "mode")?.as_deref()).await?),
        "mcp_tunnel_stop" => json!(core.mcp_tunnel_stop()),
        "mcp_tunnel_login" => json!(core.mcp_tunnel_login()?),
        "mcp_update_check" => json!(core.mcp_update_check().await?),
        "mcp_update_install" => json!(core.mcp_update_install().await?),
        "mcp_update_reset" => json!(core.mcp_update_reset().await?),
        "mcp_regenerate_token" => json!(core.mcp_regenerate_token()?),
        other => bail!("The core doesn't know the request {other:?}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::runner::StatusInfo;
    use std::path::PathBuf;

    #[tokio::test]
    async fn a_cookie_file_that_is_not_text_is_refused_in_plain_words() {
        let t = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(t.path().join("a"), t.path().join("ac")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let file = t.path().join("cookies.json");
        std::fs::write(&file, [0xff, 0xfe, b'[', 0, b']', 0]).unwrap(); // as PowerShell's > writes it
        let said = dispatch(&core, "import_cookies", json!({ "id": "p", "path": file })).await.unwrap_err().to_string();
        assert!(said.contains("isn't a cookie file Masq can read") && !said.contains("stream"), "{said}");
        let said = dispatch(&core, "import_cookies", json!({ "id": "p", "path": t.path().join("gone.json") })).await.unwrap_err().to_string();
        assert!(said.starts_with("Couldn't read "), "{said}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_whole_app_restore_puts_the_telegram_bot_in_step_with_the_restored_settings() {
        let t = tempfile::tempdir().unwrap();
        let file = t.path().join("all.masqbackup");
        {
            let here = Core::open(Paths::new(t.path().join("a"), t.path().join("ac")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                                  Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
            let mut s = here.settings().unwrap();
            (s.telegram_enabled, s.telegram_token) = (true, "123456:bot-token".into());
            here.with_db(|c| crate::profiles::save_settings(c, &s)).unwrap();
            here.create(crate::profiles::ProfileFields { name: "Shop".into(), ..Default::default() }).unwrap();
            here.backup_app(file.to_str().unwrap(), "correct horse", &Default::default()).unwrap();
        }
        let told: Arc<std::sync::Mutex<Vec<String>>> = Default::default();
        let sink = told.clone();
        let there = Core::open(Paths::new(t.path().join("b"), t.path().join("bc")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                               Arc::new(|_| {}), Arc::new(move |name: &str, _: Value| sink.lock().unwrap().push(name.into()))).unwrap();
        let got = dispatch(&there, "restore_backup", json!({ "path": file, "password": "correct horse" })).await.unwrap();
        assert_eq!(got["telegram_off"], true);
        assert!(told.lock().unwrap().iter().any(|n| n == "telegram-changed"), "the bot was started again from the restored settings");
        assert_eq!(there.telegram_state().unwrap()["enabled"], false);
    }

    #[test]
    fn exported_cookies_are_written_for_the_owner_only_and_whole() {
        let t = tempfile::tempdir().unwrap();
        let file = t.path().join("cookies.json");
        std::fs::write(&file, b"an older, longer file anyone could read").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        write_private(&file, b"[sid]").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"[sid]");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // A place it can't go (a folder has the name): refused, and nothing left beside it.
        let folder = t.path().join("taken");
        std::fs::create_dir(&folder).unwrap();
        assert!(write_private(&folder, b"x").unwrap_err().to_string().contains("couldn't be saved"));
        let left: Vec<_> = std::fs::read_dir(t.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(left.len(), 2, "{left:?}");
    }

    #[tokio::test]
    async fn clearing_goes_on_past_a_profile_that_can_t_be_cleared_now() {
        let t = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::new(t.path().join("data"), t.path().join("cache")), Arc::new(|_: &StatusInfo| {}), Arc::new(|_: &str| {}),
                              Arc::new(|_| {}), Arc::new(|_: &str, _: Value| {})).unwrap();
        let mk = |name: &str| {
            let p = core.create(crate::profiles::ProfileFields { name: name.into(), ..Default::default() }).unwrap();
            std::fs::create_dir_all(PathBuf::from(&p.user_data_dir).join("Default")).unwrap();
            std::fs::write(PathBuf::from(&p.user_data_dir).join("Default/History"), b"rows").unwrap();
            p
        };
        let (a, b) = (mk("A"), mk("B"));
        let held = core.begin_launch(&a.id, "A is starting.").unwrap();
        let said = dispatch(&core, "clear_data", json!({ "ids": [a.id, b.id], "categories": ["history"] })).await.unwrap_err().to_string();
        assert!(said.contains("1 of 2") && said.contains("starting"), "{said}");
        assert!(PathBuf::from(&a.user_data_dir).join("Default/History").exists() && !PathBuf::from(&b.user_data_dir).join("Default/History").exists());
        drop(held);
        assert_eq!(dispatch(&core, "clear_data", json!({ "ids": [a.id], "categories": ["history"] })).await.unwrap(), json!(1));
    }
}
