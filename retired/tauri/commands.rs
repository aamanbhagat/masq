//! Thin #[tauri::command] wrappers over `Core`; errors become strings for the UI.
use crate::clear::Category;
use crate::core::Core;
use crate::profiles::{BulkSpec, Group, Profile, ProfileFields, Settings};
use crate::runner::{StatusInfo, SyncState};
use crate::automation::{ProfileData, Run, Schedule};
use crate::runs::RunRequest;
use crate::warmup::Warmup;
use serde_json::Map;
use std::collections::HashMap;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::State;

type Res<T> = Result<T, String>;
type CoreState<'a> = State<'a, Arc<Core>>;

fn e(err: anyhow::Error) -> String {
    format!("{err:#}")
}

#[tauri::command]
pub fn list_profiles(core: CoreState) -> Res<Vec<Profile>> {
    core.list().map_err(e)
}

#[tauri::command]
pub fn create_profile(core: CoreState, fields: ProfileFields) -> Res<Profile> {
    core.create(fields).map_err(e)
}

#[tauri::command]
pub fn update_profile(core: CoreState, id: String, fields: ProfileFields) -> Res<Profile> {
    core.update(&id, fields).map_err(e)
}

#[tauri::command]
pub fn clone_profile(core: CoreState, id: String) -> Res<Profile> {
    core.clone_profile(&id).map_err(e)
}

#[tauri::command]
pub fn bulk_create(core: CoreState, spec: BulkSpec) -> Res<Vec<Profile>> {
    core.bulk_create(spec).map_err(e)
}

#[tauri::command]
pub async fn delete_profiles(core: CoreState<'_>, ids: Vec<String>) -> Res<()> {
    core.delete(&ids).await.map_err(e)
}

#[tauri::command]
pub fn default_profile() -> ProfileFields {
    ProfileFields::default()
}

#[tauri::command]
pub fn new_seed() -> i64 {
    crate::profiles::random_seed()
}

#[tauri::command]
pub fn list_groups(core: CoreState) -> Res<Vec<Group>> {
    core.groups().map_err(e)
}

#[tauri::command]
pub fn save_group(core: CoreState, id: Option<String>, name: String, color: String) -> Res<Group> {
    core.save_group(id, &name, &color).map_err(e)
}

#[tauri::command]
pub fn delete_group(core: CoreState, id: String) -> Res<()> {
    core.delete_group(&id).map_err(e)
}

#[tauri::command]
pub fn set_group(core: CoreState, ids: Vec<String>, group_id: Option<String>) -> Res<()> {
    core.set_group(&ids, group_id).map_err(e)
}

#[tauri::command]
pub fn statuses(core: CoreState) -> Vec<StatusInfo> {
    core.sup.statuses()
}

#[tauri::command]
pub async fn start_profiles(core: CoreState<'_>, ids: Vec<String>) -> Res<Vec<(String, String)>> {
    Ok(core.start_many(ids).await)
}

#[tauri::command]
pub async fn stop_profiles(core: CoreState<'_>, ids: Vec<String>) -> Res<()> {
    core.sup.stop_many(&ids).await;
    Ok(())
}

#[tauri::command]
pub async fn stop_all(core: CoreState<'_>) -> Res<()> {
    core.sup.stop_all().await;
    Ok(())
}

/// Stops (if running) then clears each profile. Returns the number of removed items.
#[tauri::command]
pub async fn clear_data(core: CoreState<'_>, ids: Vec<String>, categories: Vec<Category>) -> Res<usize> {
    if categories.is_empty() {
        return Err("Choose at least one kind of data to clear".into());
    }
    core.sup.stop_many(&ids).await;
    let mut total = 0;
    for id in &ids {
        total += core.clear_data(id, &categories).map_err(e)?;
    }
    Ok(total)
}

/// Writes the profile's cookies to `path` (chosen by the user in a save dialog).
#[tauri::command]
pub async fn export_cookies(core: CoreState<'_>, id: String, format: String, path: String) -> Res<()> {
    if !matches!(format.as_str(), "json" | "netscape") {
        return Err("Unknown cookie format".into());
    }
    let v = core.cookies(&id, "cookies_export", json!({ "format": format })).await.map_err(e)?;
    std::fs::write(&path, v.as_str().unwrap_or_default()).map_err(|err| err.to_string())
}

/// Reads cookies (JSON or Netscape) from `path` into the profile.
#[tauri::command]
pub async fn import_cookies(core: CoreState<'_>, id: String, path: String) -> Res<Value> {
    let data = std::fs::read_to_string(&path).map_err(|err| err.to_string())?;
    core.cookies(&id, "cookies_import", json!({ "data": data })).await.map_err(e)
}

#[tauri::command]
pub async fn test_proxy(core: CoreState<'_>, proxy: String) -> Res<Value> {
    core.test_proxy(&proxy).await.map_err(e)
}

#[tauri::command]
pub async fn runtime_info(core: CoreState<'_>) -> Res<Value> {
    core.info().await.map_err(e)
}

#[tauri::command]
pub fn browser_updates(core: CoreState) -> Option<Value> {
    core.browser_updates()
}

#[tauri::command]
pub async fn list_engines(core: CoreState<'_>) -> Res<Value> {
    core.engines().await.map_err(e)
}

#[tauri::command]
pub async fn install_engine(core: CoreState<'_>, engine: String) -> Res<()> {
    core.engine_install(&engine).await.map_err(e)
}

#[tauri::command]
pub fn get_preview(core: CoreState, id: String) -> Option<String> {
    core.preview(&id)
}

#[tauri::command]
pub fn get_settings(core: CoreState) -> Res<Settings> {
    core.settings().map_err(e)
}

#[tauri::command]
pub async fn save_settings(core: CoreState<'_>, settings: Settings) -> Res<Settings> {
    core.inner().save_settings(settings).await.map_err(e)
}

#[tauri::command]
pub fn regenerate_token() -> String {
    crate::profiles::new_token()
}

#[tauri::command]
pub fn list_warmups(core: CoreState) -> Res<Vec<Warmup>> {
    core.warmups().map_err(e)
}

#[tauri::command]
pub async fn warmup_start(core: CoreState<'_>, ids: Vec<String>, days: u32, targets: Vec<String>) -> Res<Vec<(String, String)>> {
    if !(1..=14).contains(&days) {
        return Err("A warm-up lasts 1 to 14 days".into());
    }
    Ok(core.warmup_start(&ids, days, targets).await)
}

#[tauri::command]
pub fn warmup_pause(core: CoreState, id: String) -> Res<Warmup> {
    core.warmup_pause(&id).map_err(e)
}

#[tauri::command]
pub fn warmup_resume(core: CoreState, id: String) -> Res<Warmup> {
    core.warmup_resume(&id).map_err(e)
}

#[tauri::command]
pub async fn warmup_stop(core: CoreState<'_>, id: String) -> Res<Warmup> {
    core.warmup_stop(&id).await.map_err(e)
}

#[tauri::command]
pub fn warmup_delete(core: CoreState, id: String) -> Res<()> {
    core.warmup_delete(&id).map_err(e)
}

#[tauri::command]
pub fn warmup_run_now(core: CoreState, id: String) -> Res<Warmup> {
    core.warmup_run_now(&id).map_err(e)
}

#[tauri::command]
pub fn sync_state(core: CoreState) -> Option<SyncState> {
    core.sup.sync_state()
}

#[tauri::command]
pub async fn sync_start(core: CoreState<'_>, leader: String, followers: Vec<String>) -> Res<Vec<(String, String)>> {
    core.inner().sync_start(leader, followers).await.map_err(e)
}

#[tauri::command]
pub async fn sync_stop(core: CoreState<'_>) -> Res<()> {
    core.sync_stop().await;
    Ok(())
}

#[tauri::command]
pub async fn sync_set_follower(core: CoreState<'_>, id: String, active: bool) -> Res<()> {
    core.inner().sync_follower(&id, active).await.map_err(e)
}

#[tauri::command]
pub async fn sync_align(core: CoreState<'_>) -> Res<Vec<(String, String)>> {
    core.inner().sync_align().await.map_err(e)
}

// ----- automations ----------------------------------------------------------

#[tauri::command]
pub fn list_flows(core: CoreState) -> Res<Vec<Value>> {
    core.flows().map_err(e)
}

#[tauri::command]
pub fn save_flow(core: CoreState, flow: Value) -> Res<Value> {
    core.save_flow(flow).map_err(e)
}

#[tauri::command]
pub fn delete_flow(core: CoreState, id: String) -> Res<()> {
    core.delete_flow(&id).map_err(e)
}

/// Problems that would stop the flow from running: `[{step, message}]`.
#[tauri::command]
pub async fn check_flow(core: CoreState<'_>, flow: Value) -> Res<Value> {
    core.flow_check(flow, Vec::new()).await.map_err(e)
}

#[tauri::command]
pub fn flow_inputs(core: CoreState, flow_id: String) -> Res<HashMap<String, ProfileData>> {
    core.flow_inputs(&flow_id).map_err(e)
}

#[tauri::command]
pub fn save_flow_inputs(core: CoreState, flow_id: String, rows: HashMap<String, Map<String, Value>>) -> Res<()> {
    core.save_flow_inputs(&flow_id, rows).map_err(e)
}

/// Starts a run and returns its id; progress arrives as `flow-event` and `runs-changed`.
#[tauri::command]
pub async fn run_flow(core: CoreState<'_>, request: RunRequest) -> Res<String> {
    core.inner().run_start(request).await.map_err(e)
}

#[tauri::command]
pub async fn control_run(core: CoreState<'_>, run_id: String, profile_id: String, op: String) -> Res<()> {
    core.run_ctl(&run_id, &profile_id, &op).await.map_err(e)
}

#[tauri::command]
pub async fn stop_run(core: CoreState<'_>, run_id: String) -> Res<()> {
    core.run_stop(&run_id).await.map_err(e)
}

#[tauri::command]
pub fn list_runs(core: CoreState, flow_id: Option<String>) -> Res<Vec<Value>> {
    core.runs(flow_id.as_deref()).map_err(e)
}

#[tauri::command]
pub fn get_run(core: CoreState, id: String) -> Res<Run> {
    core.run(&id).map_err(e)
}

#[tauri::command]
pub fn list_schedules(core: CoreState) -> Res<Vec<Schedule>> {
    core.schedules().map_err(e)
}

#[tauri::command]
pub fn save_schedule(core: CoreState, schedule: Schedule) -> Res<Schedule> {
    core.save_schedule(schedule).map_err(e)
}

#[tauri::command]
pub fn delete_schedule(core: CoreState, id: String) -> Res<()> {
    core.delete_schedule(&id).map_err(e)
}

#[tauri::command]
pub async fn record_start(core: CoreState<'_>, profile_id: String) -> Res<Value> {
    core.inner().record_start(&profile_id).await.map_err(e)
}

#[tauri::command]
pub async fn record_stop(core: CoreState<'_>, profile_id: String) -> Res<()> {
    core.record_stop(&profile_id).await.map_err(e)
}

#[tauri::command]
pub async fn pick_element(core: CoreState<'_>, profile_id: String) -> Res<Value> {
    core.pick_element(&profile_id).await.map_err(e)
}

#[tauri::command]
pub async fn pick_cancel(core: CoreState<'_>, profile_id: String) -> Res<()> {
    core.pick_cancel(&profile_id).await.map_err(e)
}
