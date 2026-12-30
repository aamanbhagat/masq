// Port of the `API` struct in MasqKit/CoreClient.swift: the core's requests by name, with their arguments and answers
// typed. (CoreProcess, the child process, is the Tauri shell's job now: see backend.ts.) Every method throws what the
// core said went wrong (a CoreError from backend.ts); show it with `errorText(e)` from format.ts.
import type { Cleaned, CleanupItem, CleanupScan } from "./cleanup.ts";
import type { Backend } from "../backend.ts";
import { decodeFlow, type Flow } from "./flowTree.ts";
import { cloneJSON, isJSONObject, member, asInt, type JSONObject, type JSONValue } from "./json.ts";
import {
  decodeSchedule, decodePlan, decodePlanRun, type Plan, type PlanRun, profileFields, type AppSettings, type TelegramState, type BulkSpec, type FromTemplate, type ProfileTemplate, type ClearCategory, type ElementTest, type Engine, type EngineInfo, type ExtensionInfo,
  type FlowHealth, type FlowProblem, type FlowVersionSummary, type Group, type Login, type LoginCode, type LoginCsvExportResult, type LoginCsvImportResult, type LoginInput, type Passkey, type AdbPhone, type AndroidPhone, type PoolProxy,
  type PreflightReport, type ProfileTraffic, type ProxyReplaced, type TrashedFlowSummary,
  type ProxyWatch, type ProfileCheck, type ProxyCheck, type Profile, type ProfileFields, type ProfileFlowData, type ProxyResult, type Run, type RunRequest,
  type RunSummary, type RuntimeInfo, type Schedule, type ScreenArea, type StatusInfo, type SyncState, type Warmup, type WindowLayout,
  withSettingsDefaults, type AccountItem, type AccountSecret, type AiAnswer, type AiConnection, type AiTestResult, type OllamaState, type SignupOptions, type SignupRoute,
  type MobilerunProxy, type MobilerunProxyKind, type NewPhone, type Phone, type PhoneCountry, type PhoneDetails, type PhoneLink, type PhoneWarmup, type Persona,
  type RustProxyStatus, type McpTunnelStatus,
} from "./models.ts";
import type { GoogleInfo } from "./google.ts";
import type { CloudList, CloudLogin, CloudObject, CloudRun, CloudSession, LiveMessage, NewCloudBrowser, NewCloudRun } from "./cloud.ts";
import { decodeScrapeDetected, type ScrapeDetected, type ScrapePicked, type ScrapePreview, type ScraperSpec } from "./scraper.ts";

/** A plain copy for the wire: no proxies, no undefined keys. */
function wire<T>(v: T): T {
  return cloneJSON(v);
}


/** What a backup wrote. `locked_cookies`: profiles whose cookies couldn't be read here, so they stay on this computer. */
export interface BackupResult {
  profiles: number;
  bytes: number;
  locked_cookies: string[];
}

/** What a restore made: the profiles of a profile backup (`ids`), or everything in a whole-app backup (`app`). */
export interface RestoreResult {
  ids?: string[];
  app?: boolean;
  profiles?: number;
  flows?: number;
  missing_extensions: string[];
  paused_warmups: number;
  paused_schedules?: number;
  /** Profiles of a profile backup that came back without their launch arguments: a backup doesn't bring its own. */
  without_launch_args?: number;
  /** A whole-app restore turned the Automation API on, and it couldn't start (its port is taken). */
  api_error?: string;
  /** A whole-app restore brought a Telegram bot and left it turned off (two computers can't read one bot). */
  telegram_off?: boolean;
}

export class API {
  readonly backend: Backend;
  constructor(backend: Backend) {
    this.backend = backend;
  }

  private async get<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return (await this.backend.call(method, params)) as T;
  }
  private async run(method: string, params: Record<string, unknown> = {}): Promise<void> {
    await this.backend.call(method, params);
  }
  /** A list of `[profile id, what went wrong]` pairs, as several requests answer. */
  private async failures(method: string, params: Record<string, unknown>): Promise<{ id: string; error: string }[]> {
    const pairs = await this.get<string[][]>(method, params);
    return (pairs ?? []).filter((p) => p.length === 2).map((p) => ({ id: p[0], error: p[1] }));
  }

  // Profiles and groups
  listProfiles(): Promise<Profile[]> {
    return this.get("list_profiles");
  }
  defaultProfile(): Promise<ProfileFields> {
    return this.get("default_profile");
  }
  createProfile(fields: ProfileFields): Promise<Profile> {
    return this.get("create_profile", { fields: profileFields(fields) });
  }
  updateProfile(id: string, fields: ProfileFields): Promise<Profile> {
    return this.get("update_profile", { id, fields: profileFields(fields) });
  }
  cloneProfile(id: string): Promise<Profile> {
    return this.get("clone_profile", { id });
  }
  bulkCreate(spec: BulkSpec): Promise<Profile[]> {
    return this.get("bulk_create", { spec: wire(spec) });
  }
  listTemplates(): Promise<ProfileTemplate[]> {
    return this.get("list_templates");
  }
  saveTemplate(template: ProfileTemplate): Promise<ProfileTemplate> {
    return this.get("save_template", { template: wire(template) });
  }
  deleteTemplate(id: string): Promise<void> {
    return this.run("delete_template", { id });
  }
  createFromTemplate(spec: FromTemplate): Promise<Profile[]> {
    return this.get("create_from_template", { spec: wire(spec) });
  }
  deleteProfiles(ids: string[]): Promise<void> {
    return this.run("delete_profiles", { ids: wire(ids) });
  }
  newSeed(): Promise<number> {
    return this.get("new_seed");
  }
  /** Gives each profile the proxy beside its id; an empty one means a direct connection. */
  setProxies(proxies: { id: string; proxy: string }[]): Promise<void> {
    return this.run("set_proxies", { proxies: proxies.map((p) => [p.id, p.proxy]) });
  }
  /** Gives each of these profiles a new fingerprint seed. */
  reseed(ids: string[]): Promise<void> {
    return this.run("reseed_profiles", { ids: wire(ids) });
  }
  listGroups(): Promise<Group[]> {
    return this.get("list_groups");
  }
  saveGroup(id: string | undefined, name: string, color: string): Promise<Group> {
    return this.get("save_group", { id: id ?? null, name, color });
  }
  deleteGroup(id: string): Promise<void> {
    return this.run("delete_group", { id });
  }
  setGroup(ids: string[], groupId: string | undefined): Promise<void> {
    return this.run("set_group", { ids: wire(ids), group_id: groupId ?? null });
  }

  // Browsers and their data
  statuses(): Promise<StatusInfo[]> {
    return this.get("statuses");
  }
  start(ids: string[]): Promise<{ id: string; error: string }[]> {
    return this.failures("start_profiles", { ids: wire(ids) });
  }
  stop(ids: string[]): Promise<void> {
    return this.run("stop_profiles", { ids: wire(ids) });
  }
  stopAll(): Promise<void> {
    return this.run("stop_all");
  }
  clearData(ids: string[], categories: ClearCategory[]): Promise<number> {
    return this.get("clear_data", { ids: wire(ids), categories: wire(categories) });
  }
  exportCookies(id: string, format: string, path: string): Promise<void> {
    return this.run("export_cookies", { id, format, path });
  }
  /** How many cookies went in, and how many of those last only while the browser is open (session cookies, which a
   *  closed profile's browser forgets as it closes). */
  async importCookies(id: string, path: string): Promise<{ imported: number; session: number }> {
    const got = (await this.backend.call("import_cookies", { id, path })) as JSONValue;
    return { imported: asInt(member(got, "imported")) ?? 0, session: asInt(member(got, "session")) ?? 0 };
  }
  testProxy(proxy: string): Promise<ProxyResult> {
    return this.get("test_proxy", { proxy });
  }

  /** Opens a hidden, throwaway copy of the profile and checks what sites see. Takes up to a minute. */
  checkProfile(id: string): Promise<ProfileCheck> {
    return this.get("check_profile", { id });
  }
  /** Whether each profile's cookies hold a Google sign-in, with its last live check. Read from files: quick. */
  googleStatus(ids?: string[]): Promise<GoogleInfo[]> {
    return this.get("google_status", { ids: ids ? wire(ids) : null });
  }
  /** Opens the closed profile hidden, on its own proxy, and goes to Gmail: whether the account works, wants
   *  verification, is disabled or signed out. Takes up to a minute. */
  googleCheck(id: string): Promise<GoogleInfo> {
    return this.get("google_check", { id });
  }

  // The proxy pool
  getProxyWatch(): Promise<ProxyWatch> {
    return this.get("get_proxy_watch");
  }
  setProxyWatch(watch: ProxyWatch): Promise<ProxyWatch> {
    return this.get("set_proxy_watch", { watch: wire(watch) });
  }
  /** Keeps tested proxies in the pool and puts each named profile on its own, with Match the exit IP on. */
  adoptProxies(name: string, items: { address: string; check: ProxyCheck; profile_id?: string }[]): Promise<void> {
    return this.run("adopt_proxies", { name, items: wire(items) });
  }
  replaceDeadProxies(ids: string[]): Promise<ProxyReplaced[]> {
    return this.get("replace_dead_proxies", { ids: wire(ids) });
  }
  /** Profiles whose latest part of a flow run failed. */
  runFailures(): Promise<string[]> {
    return this.get("run_failures");
  }
  listProfileTraffic(): Promise<Record<string, ProfileTraffic>> {
    return this.get("list_profile_traffic");
  }
  resetProfileTraffic(id: string): Promise<void> {
    return this.run("reset_profile_traffic", { id });
  }
  listProxyPool(): Promise<PoolProxy[]> {
    return this.get("list_proxy_pool");
  }
  /** One proxy per line. Answers the ids added and how many were in the pool already. */
  addPoolProxies(lines: string[]): Promise<{ added: string[]; duplicates: number }> {
    return this.get("add_pool_proxies", { lines: wire(lines) });
  }
  deletePoolProxies(ids: string[]): Promise<void> {
    return this.run("delete_pool_proxies", { ids: wire(ids) });
  }
  setProxyChangeUrl(id: string, url: string): Promise<void> {
    return this.run("set_proxy_change_url", { id, url });
  }
  /** Sets or clears the Android phone a pool proxy runs on. */
  setProxyPhone(id: string, phone: AndroidPhone | null): Promise<void> {
    return this.run("set_proxy_phone", { id, phone });
  }
  /** The phones this computer reaches over adb, and what to do on the phone to let it. Fetches adb the first time. */
  listAndroidPhones(): Promise<{ phones: AdbPhone[]; steps: string }> {
    return this.get("list_android_phones");
  }
  /** Checks them, a few at a time ("proxies-changed" comes as each is done). Answers how many answered. */
  checkPoolProxies(ids: string[]): Promise<number> {
    return this.get("check_pool_proxies", { ids: wire(ids) });
  }
  /** Opens its change-IP link and checks it again: the IP it had, and what the check found. */
  /** `way` is how it was changed: "link", "airplane", or "data" (also an older Android asked for airplane mode). */
  changeProxyIp(id: string): Promise<{ before?: string | null; check: ProxyCheck; way: "link" | "airplane" | "data" }> {
    return this.get("change_proxy_ip", { id });
  }
  // RustProxy Mobile on-demand control via Cloudflare Worker
  rustproxyStatus(): Promise<RustProxyStatus> {
    return this.get("rustproxy_status");
  }
  rustproxyRequest(network: "sim" | "wifi" | "keep", rotate: boolean, airplaneSecs?: number): Promise<RustProxyStatus> {
    return this.get("rustproxy_request", { network, rotate, airplane_secs: airplaneSecs ?? null });
  }
  rustproxyRelease(): Promise<RustProxyStatus> {
    return this.get("rustproxy_release");
  }
  // Backups
  /** Writes the profiles into one password-locked file. `locked_cookies`: those whose sign-ins stay on this computer. */
  backupProfiles(ids: string[], path: string, password: string): Promise<BackupResult> {
    return this.get("backup_profiles", { ids: wire(ids), path, password });
  }
  /** Writes everything in this Masq into one password-locked file, to move it to another computer. */
  backupApp(path: string, password: string): Promise<BackupResult> {
    return this.get("backup_app", { path, password });
  }
  restoreBackup(path: string, password: string): Promise<RestoreResult> {
    return this.get("restore_backup", { path, password });
  }
  /** Asks the restore going on to stop and undo itself. Answers whether one was going on. */
  stopRestore(): Promise<boolean> {
    return this.get("restore_stop", {});
  }

  // Saved logins
  listLogins(profileId: string): Promise<Login[]> {
    return this.get("list_logins", { profile_id: profileId });
  }
  saveLogin(login: LoginInput): Promise<Login> {
    return this.get("save_login", { login: wire(login) });
  }
  deleteLogin(id: string): Promise<void> {
    return this.run("delete_login", { id });
  }
  /** The password and the 2FA secret, for Show and Copy. */
  revealLogin(id: string): Promise<{ password: string; totp: string | null }> {
    return this.get("reveal_login", { id });
  }
  loginCode(id: string): Promise<LoginCode> {
    return this.get("login_code", { id });
  }
  importLoginsCsv(profileId: string, csv: string, onExists: "skip" | "update" = "skip", dryRun = false): Promise<LoginCsvImportResult> {
    return this.get("import_logins_csv", { profile_id: profileId, csv, on_exists: onExists, dry_run: dryRun });
  }
  exportLoginsCsv(profileId: string, format: "apple" | "chrome" = "apple"): Promise<LoginCsvExportResult> {
    return this.get("export_logins_csv", { profile_id: profileId, format });
  }
  listPasskeys(profileId: string): Promise<Passkey[]> {
    return this.get("list_passkeys", { profile_id: profileId });
  }
  deletePasskey(id: string): Promise<void> {
    return this.run("delete_passkey", { id });
  }
  /** The last preview screenshot, as a `data:` address. */
  async preview(id: string): Promise<string | undefined> {
    return (await this.get<string | null>("get_preview", { id })) ?? undefined;
  }

  // Runtime and settings
  runtimeInfo(): Promise<RuntimeInfo> {
    return this.get("runtime_info");
  }
  async browserUpdates(): Promise<JSONValue> {
    return ((await this.backend.call("browser_updates", {})) ?? null) as JSONValue;
  }
  /** Downloads the browsers this computer is missing, reporting `setup-progress` events; answers at once when none are. */
  async setup(): Promise<JSONValue> {
    return ((await this.backend.call("setup", {})) ?? null) as JSONValue;
  }
  listEngines(): Promise<Record<string, EngineInfo>> {
    return this.get("list_engines");
  }
  installEngine(engine: Engine): Promise<void> {
    return this.run("install_engine", { engine });
  }
  /** What nothing has used for `days` (see core/src/cleanup.rs). Reads sizes on disk: can take a few seconds. */
  cleanupScan(days: number): Promise<CleanupScan> {
    return this.get("cleanup_scan", { days });
  }
  /** Deletes the items given, each on its own; what couldn't go is in `failed`. */
  cleanupDelete(items: Pick<CleanupItem, "kind" | "id">[]): Promise<Cleaned> {
    return this.get("cleanup_delete", { items: items.map((i) => ({ kind: i.kind, id: i.id })) });
  }
  listExtensions(): Promise<ExtensionInfo[]> {
    return this.get("list_extensions");
  }
  /** Puts the extension a store link (or ID) names in the library, downloading it only if it isn't there yet. */
  addExtension(link: string): Promise<ExtensionInfo> {
    return this.get("add_extension", { link });
  }
  /** Downloads the store's current build into the extension's folder, if it is newer than the one there. */
  updateExtension(id: string): Promise<ExtensionInfo> {
    return this.get("update_extension", { id });
  }
  /** Asks the store which library extensions have a newer build (nothing is downloaded) and lists the library. */
  checkExtensions(): Promise<ExtensionInfo[]> {
    return this.get("check_extensions");
  }
  /** Deletes it from the library and from every profile that loads it. */
  removeExtension(id: string): Promise<void> {
    return this.run("remove_extension", { id });
  }
  async getSettings(): Promise<AppSettings> {
    return withSettingsDefaults(await this.get<AppSettings>("get_settings"));
  }
  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    return withSettingsDefaults(await this.get<AppSettings>("save_settings", { settings: wire(settings) }));
  }
  /** The saved captcha service's balance in US dollars (a free call). */
  captchaBalance(): Promise<number> {
    return this.get("captcha_balance");
  }
  regenerateToken(): Promise<string> {
    return this.get("regenerate_token");
  }
  mcpTunnelStatus(): Promise<McpTunnelStatus> {
    return this.get("mcp_tunnel_status");
  }
  mcpTunnelStart(mode?: "quick" | "named"): Promise<McpTunnelStatus> {
    return this.get("mcp_tunnel_start", mode ? { mode } : {});
  }
  mcpTunnelStop(): Promise<McpTunnelStatus> {
    return this.get("mcp_tunnel_stop");
  }
  mcpTunnelLogin(): Promise<McpTunnelStatus> {
    return this.get("mcp_tunnel_login");
  }
  mcpTunnelInstallDeps(): Promise<McpTunnelStatus> {
    return this.get("mcp_tunnel_install_deps");
  }
  mcpUpdateCheck(): Promise<import("./models").McpUpdateInfo> {
    return this.get("mcp_update_check");
  }
  mcpUpdateInstall(): Promise<McpTunnelStatus> {
    return this.get("mcp_update_install");
  }
  mcpUpdateReset(): Promise<McpTunnelStatus> {
    return this.get("mcp_update_reset");
  }
  mcpRegenerateToken(): Promise<string> {
    return this.get("mcp_regenerate_token");
  }
  telegramState(): Promise<TelegramState> {
    return this.get("telegram_state");
  }
  /** A new one-time code for linking a Telegram account; the one before stops working. */
  telegramLinkCode(): Promise<TelegramState> {
    return this.get("telegram_link_code");
  }
  telegramUnlink(id: number): Promise<void> {
    return this.run("telegram_unlink", { id });
  }

  // Warm-up
  listWarmups(): Promise<Warmup[]> {
    return this.get("list_warmups");
  }
  warmupStart(ids: string[], days: number, upkeep: boolean, targets: string[], socials: string[] = [], pack: string | null = null): Promise<{ id: string; error: string }[]> {
    return this.failures("warmup_start", { ids: wire(ids), days, upkeep, targets: wire(targets), socials: wire(socials), pack });
  }
  /** The social accounts a warm-up visits, from its next session. */
  warmupSetSocials(id: string, socials: string[]): Promise<void> {
    return this.run("warmup_set_socials", { id, socials: wire(socials) });
  }
  /** Uses persona pack `pack` (an id), or none, from the warm-up's next session. */
  warmupSetPack(id: string, pack: string | null): Promise<void> {
    return this.run("warmup_set_pack", { id, pack });
  }
  listPersonas(): Promise<Persona[]> {
    return this.get("list_personas");
  }
  /** Saves a persona pack; also says which of its sites don't exist (their names don't resolve). */
  savePersona(persona: Persona): Promise<{ persona: Persona; unknown_sites: string[] }> {
    return this.get("save_persona", { persona: wire(persona) });
  }
  deletePersona(id: string): Promise<void> {
    return this.run("delete_persona", { id });
  }
  warmupSetUpkeep(id: string, on: boolean): Promise<void> {
    return this.run("warmup_set_upkeep", { id, on });
  }
  /** Whether a new exit IP in the profile's country is taken on (on) or pauses the warm-up (off). */
  warmupSetFollowIp(id: string, on: boolean): Promise<void> {
    return this.run("warmup_set_follow_ip", { id, on });
  }
  warmupPause(id: string): Promise<void> {
    return this.run("warmup_pause", { id });
  }
  warmupResume(id: string): Promise<void> {
    return this.run("warmup_resume", { id });
  }
  warmupStop(id: string): Promise<void> {
    return this.run("warmup_stop", { id });
  }
  warmupDelete(id: string): Promise<void> {
    return this.run("warmup_delete", { id });
  }
  warmupRunNow(id: string): Promise<void> {
    return this.run("warmup_run_now", { id });
  }

  // Sync
  async syncState(): Promise<SyncState | undefined> {
    return (await this.get<SyncState | null>("sync_state")) ?? undefined;
  }
  syncStart(leader: string, followers: string[]): Promise<{ id: string; error: string }[]> {
    return this.failures("sync_start", { leader, followers: wire(followers) });
  }
  syncStop(): Promise<void> {
    return this.run("sync_stop");
  }
  syncSetFollower(id: string, active: boolean): Promise<void> {
    return this.run("sync_set_follower", { id, active });
  }
  syncAlign(): Promise<{ id: string; error: string }[]> {
    return this.failures("sync_align", {});
  }
  // Cloud browsers (Clearcote)
  cloudList(): Promise<CloudList> {
    return this.get("cloud_list");
  }
  cloudGet(id: string): Promise<CloudSession> {
    return this.get("cloud_get", { id });
  }
  cloudCreate(browser: NewCloudBrowser): Promise<CloudSession[]> {
    return this.get("cloud_create", { browser: wire(browser) });
  }
  cloudStop(id: string): Promise<void> {
    return this.run("cloud_stop", { id });
  }
  cloudLabel(id: string, name: string): Promise<CloudSession> {
    return this.get("cloud_label", { id, name });
  }
  /** Connects again to a browser started with Keep running. */
  cloudAttach(id: string): Promise<void> {
    return this.run("cloud_attach", { id });
  }
  /** Bright Data's live Chrome DevTools debugger URL via CDP `Page.inspect`. */
  cloudInspectUrl(id: string): Promise<{ url: string }> {
    return this.get("cloud_inspect_url", { id });
  }
  /** Opens the live screen: its pictures come as `cloud-frame` events of this generation. */
  cloudLiveStart(id: string, control: boolean): Promise<{ generation: number; interactive: boolean }> {
    return this.get("cloud_live_start", { id, control });
  }
  cloudLiveSend(id: string, messages: LiveMessage[]): Promise<void> {
    return this.run("cloud_live_send", { id, messages });
  }
  cloudLiveStop(id: string): Promise<void> {
    return this.run("cloud_live_stop", { id });
  }
  cloudTabs(id: string): Promise<{ id: string; title: string; url: string }[]> {
    return this.get("cloud_tabs", { id });
  }
  cloudTab(id: string, op: "new" | "show" | "close", tab = "", url = ""): Promise<void> {
    return this.run("cloud_tab", { id, op, tab, url });
  }
  cloudShare(id: string, opts: { control?: boolean; minutes: number; recording?: boolean }): Promise<{ url?: string; expiresAt?: string }> {
    return this.get("cloud_share", { id, control: opts.control ?? false, minutes: opts.minutes, recording: opts.recording ?? false });
  }
  cloudEvents(id: string): Promise<CloudObject[]> {
    return this.get("cloud_events", { id });
  }
  /** Saves the browser's video to `path`; answers its size in bytes. */
  cloudSaveRecording(id: string, path: string): Promise<number> {
    return this.get("cloud_save_recording", { id, path });
  }
  cloudLogins(): Promise<CloudLogin[]> {
    return this.get("cloud_profiles");
  }
  cloudLoginDelete(name: string): Promise<void> {
    return this.run("cloud_profile_delete", { name });
  }
  /** Copies cookies into a cloud login from a Masq profile or a cookie file, narrowed to `sites` when given. */
  cloudImportCookies(name: string, from: { profile_id?: string; file?: string }, sites: string[], replace: boolean): Promise<CloudObject> {
    return this.get("cloud_import_cookies", { name, profile_id: from.profile_id ?? null, file: from.file ?? null, sites, replace });
  }
  cloudCookiesToProfile(id: string, profileId: string): Promise<CloudObject> {
    return this.get("cloud_cookies_to_profile", { id, profile_id: profileId });
  }
  cloudRuns(): Promise<CloudRun[]> {
    return this.get("cloud_runs");
  }
  cloudRunCreate(run: NewCloudRun): Promise<CloudRun> {
    return this.get("cloud_run_create", { run: wire(run) });
  }
  cloudRunGet(id: string): Promise<CloudRun> {
    return this.get("cloud_run_get", { id });
  }
  cloudRunCancel(id: string): Promise<void> {
    return this.run("cloud_run_cancel", { id });
  }
  cloudHandoffDone(id: string): Promise<void> {
    return this.run("cloud_handoff_done", { id });
  }

  // Phones (Mobilerun)
  listPhones(): Promise<Phone[]> {
    return this.get("list_phones");
  }
  createPhone(phone: NewPhone): Promise<Phone> {
    return this.get("create_phone", { phone: { ...phone } });
  }
  startPhone(id: string): Promise<void> {
    return this.run("start_phone", { id });
  }
  stopPhone(id: string): Promise<void> {
    return this.run("stop_phone", { id });
  }
  deletePhone(id: string): Promise<void> {
    return this.run("delete_phone", { id });
  }
  /** A token the live view uses to connect to this phone, once. */
  phoneStreamToken(id: string): Promise<string> {
    return this.get("phone_stream_token", { id });
  }
  phoneDetails(id: string): Promise<PhoneDetails> {
    return this.get("phone_details", { id });
  }
  phoneCountries(): Promise<PhoneCountry[]> {
    return this.get("phone_countries");
  }

  // Mobilerun Connect proxies
  /** The proxies on the Mobilerun account, each with its pool proxy once it is in the pool. */
  mobilerunProxies(): Promise<MobilerunProxy[]> {
    return this.get("mobilerun_proxies");
  }
  /** Asks Mobilerun for a new proxy; a dedicated one comes back waiting for its payment, with the page that takes it. */
  createMobilerunProxy(country: string, kind: MobilerunProxyKind, accountIndex?: number | null): Promise<MobilerunProxy> {
    return this.get("mobilerun_proxy_create", { country, kind, account_index: accountIndex ?? null });
  }
  /** Puts it into the pool once it is usable, waiting up to `waitSeconds` for Mobilerun to set it up or be paid. */
  takeMobilerunProxy(id: string, waitSeconds = 0): Promise<Omit<PoolProxy, "used_by">> {
    return this.get("mobilerun_proxy_take", { id, wait_seconds: waitSeconds });
  }

  /** Puts a running phone on Mobilerun's own connection onto a proxy: a Mobilerun IP in a country, or a pool proxy. */
  setPhoneNetwork(id: string, choice: { country?: string; proxyId?: string }): Promise<void> {
    return this.run("phone_set_network", { id, country: choice.country ?? null, proxy_id: choice.proxyId ?? null });
  }
  /** Sets how long phone `id` may sit unused before Mobilerun stops it: minutes (5 to 240), 0 for never, null for
   *  Mobilerun's default. Answers the phone as Mobilerun has it then. */
  setPhoneIdleTimeout(id: string, minutes: number | null): Promise<Phone> {
    return this.get("phone_set_idle_timeout", { id, minutes });
  }
  /** What phone `id` shows now, as its accessibility tree (Mobilerun's ui-state), for the phone recorder. */
  phoneScreen(id: string): Promise<JSONValue> {
    return this.get("phone_screen", { id });
  }
  phoneWarmups(): Promise<PhoneWarmup[]> {
    return this.get("phone_warmups");
  }
  startPhoneWarmup(id: string, upkeep: boolean): Promise<PhoneWarmup> {
    return this.get("phone_warmup_start", { id, upkeep });
  }
  /** Pause, resume (also Try Again), run_now, stop, upkeep_on, upkeep_off, or delete. */
  phoneWarmupOp(id: string, op: string): Promise<PhoneWarmup | null> {
    return this.get("phone_warmup_op", { id, op });
  }
  /** Which proxy phone `id` goes online through, for a profile to share its IP. */
  phoneLink(id: string): Promise<PhoneLink> {
    return this.get("phone_link", { id });
  }
  /** Puts that proxy (a Mobilerun one, or one already in the pool) into the pool, marked as the phone's. */
  takePhoneLink(id: string, choice: { proxyId?: string; poolId?: string }): Promise<Omit<PoolProxy, "used_by">> {
    return this.get("phone_link_take", { id, proxy_id: choice.proxyId ?? null, pool_id: choice.poolId ?? null });
  }
  /** For a running phone on Mobilerun's own connection: a new Mobilerun proxy in `country`, the phone put on it, and
   *  the proxy in the pool marked as the phone's, for a profile to share the phone's IP. */
  phoneProfileIp(id: string, country: string, accountIndex?: number | null): Promise<Omit<PoolProxy, "used_by">> {
    return this.get("phone_profile_ip", { id, country, account_index: accountIndex ?? null });
  }

  /** Lays out the open windows of `ids` (in that order) in `area` of the screen; the ones it couldn't move, and why. */
  arrangeWindows(ids: string[], layout: WindowLayout, area: ScreenArea): Promise<{ id: string; error: string }[]> {
    return this.failures("arrange_windows", { ids: wire(ids), layout, area: { ...area } });
  }

  // Automations
  async listFlows(): Promise<Flow[]> {
    return ((await this.get<unknown[]>("list_flows")) ?? []).map(decodeFlow);
  }
  async saveFlow(flow: Flow): Promise<Flow> {
    return decodeFlow(await this.get<unknown>("save_flow", { flow: wire(flow) }));
  }
  deleteFlow(id: string): Promise<void> {
    return this.run("delete_flow", { id });
  }
  listFlowVersions(flowId: string): Promise<FlowVersionSummary[]> {
    return this.get("list_flow_versions", { flow_id: flowId });
  }
  async restoreFlowVersion(flowId: string, versionId: string): Promise<Flow> {
    return decodeFlow(await this.get<unknown>("restore_flow_version", { flow_id: flowId, id: versionId }));
  }
  listFlowTrash(): Promise<TrashedFlowSummary[]> {
    return this.get("list_flow_trash");
  }
  async restoreDeletedFlow(id: string): Promise<Flow> {
    return decodeFlow(await this.get<unknown>("restore_deleted_flow", { id }));
  }
  purgeDeletedFlow(id: string): Promise<void> {
    return this.run("purge_deleted_flow", { id });
  }
  emptyFlowTrash(): Promise<number> {
    return this.get("empty_flow_trash");
  }
  retryFailedRun(id: string): Promise<string> {
    return this.get("retry_failed_run", { id });
  }
  preflightRun(request: RunRequest): Promise<PreflightReport> {
    return this.get("preflight_run", { request: wire(request) });
  }
  flowHealth(flowId: string): Promise<FlowHealth> {
    return this.get("flow_health", { flow_id: flowId });
  }
  flowsHealth(): Promise<FlowHealth[]> {
    return this.get("flows_health");
  }
  /** Problems that would stop a run. `extra`: flows not saved yet that it may run (sub-flows the AI made or changed). */
  checkFlow(flow: Flow, extra: Flow[] = []): Promise<FlowProblem[]> {
    return this.get("check_flow", extra.length > 0 ? { flow: wire(flow), flows: wire(extra) } : { flow: wire(flow) });
  }
  flowInputs(flowId: string): Promise<Record<string, ProfileFlowData>> {
    return this.get("flow_inputs", { flow_id: flowId });
  }
  saveFlowInputs(flowId: string, rows: Record<string, Record<string, string>>): Promise<void> {
    return this.run("save_flow_inputs", { flow_id: flowId, rows: wire(rows) });
  }
  /** Starts a run and returns its id. */
  runFlow(request: RunRequest): Promise<string> {
    return this.get("run_flow", { request: wire(request) });
  }
  controlRun(runId: string, profileId: string, op: string): Promise<void> {
    return this.run("control_run", { run_id: runId, profile_id: profileId, op });
  }
  stopRun(runId: string): Promise<void> {
    return this.run("stop_run", { run_id: runId });
  }
  listRuns(flowId?: string): Promise<RunSummary[]> {
    return this.get("list_runs", { flow_id: flowId ?? null });
  }
  listSearchEvents(flowId?: string, limit = 2000): Promise<Record<string, unknown>[]> {
    return this.get("list_search_events", { flow_id: flowId ?? null, limit });
  }
  clearSearchEvents(flowId?: string): Promise<number> {
    return this.get("clear_search_events", { flow_id: flowId ?? null });
  }
  listSearchProxyHealth(): Promise<{ proxy: string; until_ts: number; cooling: boolean; reason: string; blocks: number; updated_at: number }[]> {
    return this.get("list_search_proxy_health");
  }
  searchQueueSeed(flowId: string, keywords: string[]): Promise<{ total: number; pending: number; leased: number; done: number; added: number }> {
    return this.get("search_queue_seed", { flow_id: flowId, keywords });
  }
  searchQueueClaim(flowId: string, owner: string, leaseSec = 300): Promise<{ keyword: string; owner: string; leased_until: number; attempts: number } | null> {
    return this.get("search_queue_claim", { flow_id: flowId, owner, lease_sec: leaseSec });
  }
  searchQueueComplete(flowId: string, keyword: string, done = true): Promise<boolean> {
    return this.get("search_queue_complete", { flow_id: flowId, keyword, done });
  }
  searchQueueStatus(flowId: string): Promise<{ total: number; pending: number; leased: number; done: number }> {
    return this.get("search_queue_status", { flow_id: flowId });
  }
  searchQueueReset(flowId: string): Promise<number> {
    return this.get("search_queue_reset", { flow_id: flowId });
  }
  getRun(id: string): Promise<Run> {
    return this.get("get_run", { id });
  }
  async listSchedules(): Promise<Schedule[]> {
    return ((await this.get<unknown[]>("list_schedules")) ?? []).map(decodeSchedule);
  }
  saveSchedule(schedule: Schedule): Promise<void> {
    return this.run("save_schedule", { schedule: wire(schedule) });
  }
  deleteSchedule(id: string): Promise<void> {
    return this.run("delete_schedule", { id });
  }
  async listPlans(): Promise<Plan[]> {
    return ((await this.get<unknown[]>("list_plans")) ?? []).map(decodePlan);
  }
  async savePlan(plan: Plan): Promise<Plan> {
    return decodePlan(await this.get<unknown>("save_plan", { plan: wire(plan) }));
  }
  deletePlan(id: string): Promise<void> {
    return this.run("delete_plan", { id });
  }
  async startPlan(id: string): Promise<string> {
    return (await this.get<string>("start_plan", { id })) ?? "";
  }
  stopPlan(runId: string): Promise<void> {
    return this.run("stop_plan", { run_id: runId });
  }
  async listPlanRuns(planId?: string): Promise<PlanRun[]> {
    return ((await this.get<unknown[]>("list_plan_runs", { plan_id: planId ?? null })) ?? []).map(decodePlanRun);
  }
  /** `taken`: the flow's variable names, so a password recorded now gets a name none of them has.
   *  `adaptive`: the Adaptive Recorder, which keeps nothing a site made up for one visit (tokens, ids, row order). */
  recordStart(profileId: string, taken: string[] = [], adaptive = false): Promise<void> {
    return this.run("record_start", { profile_id: profileId, taken: wire(taken), adaptive });
  }
  recordStop(profileId: string): Promise<void> {
    return this.run("record_stop", { profile_id: profileId });
  }
  /** Pauses (`on`) or resumes a recording: while paused, nothing done in the browser becomes a step. */
  recordPause(profileId: string, on: boolean): Promise<void> {
    return this.run("record_pause", { profile_id: profileId, on });
  }
  /** The person points at a place in the profile's browser window (`keys`: hover, then Shift with ⌘ or Ctrl;
   *  `click`: click it, the click not reaching the page). Pixels of the page area; undefined when cancelled. */
  async pickPoint(profileId: string, mode: "keys" | "click"): Promise<{ x: number; y: number } | undefined> {
    const got = (await this.backend.call("pick_point", { profile_id: profileId, mode })) as unknown;
    return isJSONObject(got) && typeof got.x === "number" && typeof got.y === "number" ? { x: got.x, y: got.y } : undefined;
  }
  /** Waits for a click in the profile's browser and returns the element clicked (with `image`, a picture of it, as
   *  StepPicture JSON); undefined when picking was cancelled. */
  async pickElement(profileId: string, image = false): Promise<JSONValue | undefined> {
    const got = (await this.backend.call("pick_element", { profile_id: profileId, image })) as JSONValue | undefined;
    return got === null || got === undefined ? undefined : got;
  }
  pickCancel(profileId: string): Promise<void> {
    return this.run("pick_cancel", { profile_id: profileId });
  }
  /** For a scraper: the person clicks an element; a selector for it (`items`: every element like it, `field`: the
   *  element inside an item matching `within`, `one`: just it). undefined when cancelled. */
  async scrapePick(profileId: string, mode: string, within = "", taken: string[] = []): Promise<ScrapePicked | undefined> {
    const got = (await this.backend.call("scrape_pick", { profile_id: profileId, mode, within, taken: wire(taken) })) as unknown;
    return isJSONObject(got) ? (got as ScrapePicked) : undefined;
  }
  /** What a scraper would collect from the page in front of an open profile. */
  scrapePreview(profileId: string, scraper: ScraperSpec): Promise<ScrapePreview> {
    return this.get("scrape_preview", { profile_id: profileId, scraper: wire(scraper) });
  }
  /** The repeating items on the page in front, with the fields inside them, best first. */
  async scrapeDetect(profileId: string): Promise<ScrapeDetected> {
    return decodeScrapeDetected(await this.get<unknown>("scrape_detect", { profile_id: profileId }));
  }
  /** Looks for a step's element in an open profile's browser and outlines it there. */
  testElement(profileId: string, target: JSONValue): Promise<ElementTest> {
    return this.get("test_element", { profile_id: profileId, target: wire(target) });
  }

  // The AI flow maker
  /** What the tab in front of an open profile shows: address, tabs, usable elements with ways to find them, text, and
   *  (with `shot`) a JPEG of the window. */
  aiLook(profileId: string, shot: boolean): Promise<AiLook> {
    return this.get("ai_look", { profile_id: profileId, shot });
  }
  /** Runs a flow in an open profile's front tab now, outside the run history; `runId` names it in the flow events. */
  aiTry(profileId: string, runId: string, flow: Flow, vars: JSONObject, extra: Flow[]): Promise<AiTryResult> {
    return this.get("ai_try", { profile_id: profileId, run_id: runId, flow: wire(flow), vars: wire(vars), flows: wire(extra) });
  }
  aiStop(profileId: string, runId: string): Promise<void> {
    return this.run("ai_stop", { profile_id: profileId, run_id: runId });
  }

  // Other AIs (docs/dev/signup-engine.md §4.4): the connection as it is on the page, saved or not.
  async claudeCheckKey(key: string, model: string): Promise<string | undefined> {
    const got = await this.get<{ problem?: unknown }>("claude_check_key", { key, model });
    return typeof got?.problem === "string" && got.problem !== "" ? got.problem : undefined;
  }
  claudeStream(streamId: string, body: JSONObject, betas: string[]): Promise<{ ok: boolean; status?: number; error_type?: string; message?: string; aborted?: boolean; connection_error?: boolean }> {
    return this.get("claude_stream", { stream_id: streamId, body, betas });
  }
  claudeStreamStop(streamId: string): Promise<void> {
    return this.run("claude_stream_stop", { stream_id: streamId });
  }
  aiTest(connection: AiConnection): Promise<AiTestResult> {
    return this.get("ai_test", { connection: wire(connection) });
  }
  async aiModelList(connection: AiConnection): Promise<string[]> {
    const got = await this.get<{ models?: unknown }>("ai_models", { connection: wire(connection) });
    return Array.isArray(got?.models) ? got.models.filter((m): m is string => typeof m === "string") : [];
  }
  /** One request of the AI flow maker to an AI that speaks like OpenAI, through the core (its key and address stay
   *  there): an OpenAI-style /chat/completions body; the reply comes back whole. */
  aiChat(connectionId: string, body: JSONObject): Promise<JSONObject> {
    return this.get("ai_chat", { connection_id: connectionId, body });
  }
  /** Ollama on this computer: on or off, and what it has loaded. */
  ollamaState(): Promise<OllamaState> {
    return this.get("ollama_state");
  }
  /** Turns Ollama on or off (as it was installed) and answers once it has: its new state. */
  ollamaSet(on: boolean): Promise<OllamaState> {
    return this.get("ollama_set", { on });
  }
  /** One question to the AI a job uses (with its backups): `schema` makes `value` the parsed answer. */
  aiAsk(ask: { job: string; system: string; prompt: string; schema?: JSONObject; max_tokens: number; connection_ids?: string[] }): Promise<AiAnswer> {
    return this.get("ai_ask", wire(ask) as unknown as Record<string, unknown>);
  }

  // Accounts the sign-up engine made (docs/dev/signup-engine.md §5)
  listAccounts(filter: { profile?: string; site?: string } = {}): Promise<AccountItem[]> {
    return this.get("list_accounts", wire(filter) as unknown as Record<string, unknown>);
  }
  /** Takes the account off the list. Its saved login stays (the page asks about that separately). */
  deleteAccount(id: string): Promise<void> {
    return this.run("delete_account", { id });
  }
  /** Its username, password and 2FA code now, from the saved login. */
  accountPassword(id: string): Promise<AccountSecret> {
    return this.get("account_password", { id });
  }
  /** Writes a CSV (with passwords) to `path`; `ids` left out: every account. */
  exportAccounts(path: string, ids?: string[]): Promise<void> {
    return this.run("export_accounts", ids === undefined ? { path } : { path, ids: wire(ids) });
  }
  /** Starts a run of one Sign up step in one profile. Answers the run's id. */
  signupStart(profile: string, url: string, options: SignupOptions): Promise<string> {
    return this.get("signup_start", { profile, url, options: wire(options) });
  }
  signupSitesStart(profile: string, urls: string[], options: SignupOptions): Promise<string> {
    return this.get("signup_sites_start", { profile, urls, options: wire(options) });
  }
  accountCheckStart(id: string): Promise<string> {
    return this.get("account_check_start", { id });
  }
  loginStart(id: string): Promise<string> {
    return this.get("login_start", { id });
  }
  signupRoutes(): Promise<SignupRoute[]> {
    return this.get("signup_routes", {});
  }
  signupRouteDelete(site: string): Promise<void> {
    return this.run("signup_route_delete", { site });
  }
  /** Answers a run waiting on the AI's idea: "do" it, "self" (the person finishes the screen, then Resume), or "stop". */
  runAnswer(run: string, profile: string, value: "do" | "self" | "stop"): Promise<void> {
    return this.run("run_answer", { run, profile, value });
  }
}

/** One element `aiLook` found. `box`: x, y, width, height in the window's CSS pixels. */
export interface AiLookItem {
  target: JSONObject;
  tag: string;
  role?: string;
  type?: string;
  field?: boolean;
  secret?: boolean;
  box: number[];
  value?: string;
  option?: string;
  options?: string[];
  checked?: boolean;
  disabled?: boolean;
  href?: string;
}

export interface AiLook {
  url: string;
  title: string;
  tabs: { number: number; title: string; url: string; front: boolean }[];
  items: AiLookItem[];
  more?: number;
  text: string;
  view?: number[];
  scroll?: number[];
  shot?: string;
  shot_width?: number;
  note?: string;
  shot_note?: string;
}

export interface AiTryResult {
  status: string;
  error?: { type?: string; message: string; step?: string | null } | null;
  outputs?: JSONObject | null;
  steps_run?: number;
  screenshot?: string | null;
  close?: boolean;
}
