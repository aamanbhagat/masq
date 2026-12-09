//! Every request the app can make of the core, by name. Arguments and results are JSON.
use crate::clear::Category;
use crate::core::Core;
use anyhow::{anyhow, bail, Result};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::sync::Arc;

fn arg<T: DeserializeOwned>(params: &Value, key: &str) -> Result<T> {
    serde_json::from_value(params.get(key).cloned().unwrap_or(Value::Null)).map_err(|e| anyhow!("Bad value for {key}: {e}"))
}

/// The names `dispatch` answers, so the app's side can be checked against them.
pub const METHODS: &[&str] = &[
    "list_profiles", "create_profile", "update_profile", "clone_profile", "bulk_create", "delete_profiles", "default_profile", "new_seed",
    "reseed_profiles", "set_proxies",
    "list_groups", "save_group", "delete_group", "set_group", "statuses", "start_profiles", "stop_profiles", "stop_all", "clear_data",
    "export_cookies", "import_cookies", "test_proxy", "runtime_info", "browser_updates", "setup", "list_engines", "install_engine", "list_extensions", "add_extension", "update_extension", "remove_extension", "check_extensions", "get_preview",
    "get_settings", "save_settings", "regenerate_token", "list_warmups", "warmup_start", "warmup_pause", "warmup_resume", "warmup_stop", "warmup_set_upkeep",
    "warmup_delete", "warmup_run_now", "sync_state", "sync_start", "sync_stop", "sync_set_follower", "sync_align", "arrange_windows", "list_flows", "save_flow",
    "delete_flow", "check_flow", "flow_inputs", "save_flow_inputs", "run_flow", "control_run", "stop_run", "list_runs", "get_run",
    "list_schedules", "save_schedule", "delete_schedule", "record_start", "record_stop", "record_pause", "pick_element", "pick_point", "pick_cancel",
    "test_element", "scrape_pick", "scrape_preview", "scrape_detect",
    "check_profile", "list_proxy_pool", "add_pool_proxies", "delete_pool_proxies", "set_proxy_change_url", "check_pool_proxies", "change_proxy_ip",
    "list_logins", "save_login", "delete_login", "reveal_login", "login_code", "backup_profiles", "backup_app", "restore_backup",
    "list_phones", "create_phone", "start_phone", "stop_phone", "delete_phone", "phone_stream_token", "phone_details", "phone_countries",
];

pub async fn dispatch(core: &Arc<Core>, method: &str, p: Value) -> Result<Value> {
    Ok(match method {
        // ----- profiles and groups -----
        "list_profiles" => json!(core.list()?),
        "create_profile" => json!(core.create(arg(&p, "fields")?)?),
        "update_profile" => json!(core.update(&arg::<String>(&p, "id")?, arg(&p, "fields")?)?),
        "clone_profile" => json!(core.clone_profile(&arg::<String>(&p, "id")?)?),
        "bulk_create" => json!(core.bulk_create(arg(&p, "spec")?)?),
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
        "check_pool_proxies" => json!(core.proxies_check(arg(&p, "ids")?).await?),
        "change_proxy_ip" => core.proxy_change_ip(&arg::<String>(&p, "id")?).await?,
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
            }
            got
        }
        "delete_login" => json!(core.login_delete(&arg::<String>(&p, "id")?)?),
        "reveal_login" => {
            let (core, id) = (core.clone(), arg::<String>(&p, "id")?);
            tokio::task::spawn_blocking(move || core.login_reveal(&id)).await??
        }
        "login_code" => {
            let (core, id) = (core.clone(), arg::<String>(&p, "id")?);
            tokio::task::spawn_blocking(move || core.login_code(&id)).await??
        }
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
            let mut total = 0;
            for id in &ids {
                total += core.clear_data(id, &categories)?;
            }
            json!(total)
        }
        "export_cookies" => {
            let (id, format, path): (String, String, String) = (arg(&p, "id")?, arg(&p, "format")?, arg(&p, "path")?);
            if !matches!(format.as_str(), "json" | "netscape") {
                bail!("Unknown cookie format");
            }
            let v = core.cookies(&id, "cookies_export", json!({ "format": format })).await?;
            std::fs::write(&path, v.as_str().unwrap_or_default())?;
            Value::Null
        }
        "import_cookies" => {
            let data = std::fs::read_to_string(arg::<String>(&p, "path")?)?;
            core.cookies(&arg::<String>(&p, "id")?, "cookies_import", json!({ "data": data })).await?
        }
        "test_proxy" => core.test_proxy(&arg::<String>(&p, "proxy")?).await?,
        "check_profile" => core.profile_check(&arg::<String>(&p, "id")?).await?,
        "runtime_info" => core.info().await?,
        "browser_updates" => json!(core.browser_updates()),
        "setup" => core.setup().await?,
        "list_engines" => core.engines().await?,
        "install_engine" => json!(core.engine_install(&arg::<String>(&p, "engine")?).await?),
        "list_extensions" => json!(core.extensions()?),
        "add_extension" => json!(core.extension_add(&arg::<String>(&p, "link")?).await?),
        "update_extension" => json!(core.extension_update(&arg::<String>(&p, "id")?).await?),
        "remove_extension" => json!(core.extension_remove(&arg::<String>(&p, "id")?)?),
        "check_extensions" => json!(core.extension_check().await?),
        "get_preview" => json!(core.preview(&arg::<String>(&p, "id")?)),
        "get_settings" => json!(core.settings()?),
        "save_settings" => json!(core.save_settings(arg(&p, "settings")?).await?),
        "regenerate_token" => json!(crate::profiles::new_token()),
        // ----- warm-up -----
        "list_warmups" => json!(core.warmups()?),
        "warmup_start" => {
            let days: u32 = arg(&p, "days")?;
            if !(1..=21).contains(&days) {
                bail!("A warm-up's build lasts 1 to 21 days");
            }
            // Upkeep is on unless it is turned off.
            let upkeep = p.get("upkeep").and_then(Value::as_bool).unwrap_or(true);
            json!(core.warmup_start(&arg::<Vec<String>>(&p, "ids")?, days, upkeep, arg(&p, "targets")?).await)
        }
        "warmup_pause" => json!(core.warmup_pause(&arg::<String>(&p, "id")?)?),
        "warmup_resume" => json!(core.warmup_resume(&arg::<String>(&p, "id")?)?),
        "warmup_stop" => json!(core.warmup_stop(&arg::<String>(&p, "id")?).await?),
        "warmup_set_upkeep" => json!(core.warmup_set_upkeep(&arg::<String>(&p, "id")?, arg(&p, "on")?)?),
        "warmup_delete" => json!(core.warmup_delete(&arg::<String>(&p, "id")?)?),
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
        "arrange_windows" => json!(core.arrange_windows(arg(&p, "ids")?, arg(&p, "layout")?, arg(&p, "area")?).await?),
        // ----- automations -----
        "list_flows" => json!(core.flows()?),
        "save_flow" => core.save_flow(arg(&p, "flow")?)?,
        "delete_flow" => json!(core.delete_flow(&arg::<String>(&p, "id")?)?),
        "check_flow" => core.flow_check(arg(&p, "flow")?, Vec::new()).await?,
        "flow_inputs" => json!(core.flow_inputs(&arg::<String>(&p, "flow_id")?)?),
        "save_flow_inputs" => json!(core.save_flow_inputs(&arg::<String>(&p, "flow_id")?, arg(&p, "rows")?)?),
        "run_flow" => json!(core.run_start(arg(&p, "request")?).await?),
        "control_run" => json!(core.run_ctl(&arg::<String>(&p, "run_id")?, &arg::<String>(&p, "profile_id")?, &arg::<String>(&p, "op")?).await?),
        "stop_run" => json!(core.run_stop(&arg::<String>(&p, "run_id")?).await?),
        "list_runs" => json!(core.runs(arg::<Option<String>>(&p, "flow_id")?.as_deref())?),
        "get_run" => json!(core.run(&arg::<String>(&p, "id")?)?),
        "list_schedules" => json!(core.schedules()?),
        "save_schedule" => json!(core.save_schedule(arg(&p, "schedule")?)?),
        "delete_schedule" => json!(core.delete_schedule(&arg::<String>(&p, "id")?)?),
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
        other => bail!("The core doesn't know the request {other:?}"),
    })
}
