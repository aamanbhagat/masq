import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface Tag { tag: string; color: string }

/** CloakBrowser needs a license key per open profile; the AliasMode engines are free and open source. */
export type Engine = "cloak" | "aliasmode-chromium" | "aliasmode-firefox" | "clearcote";
/** The engines Masq downloads and pins itself (Settings → Browser engines). */
export type AliasEngine = "aliasmode-chromium" | "aliasmode-firefox";
export const ENGINES: { id: Engine; name: string; family: "Chromium" | "Firefox"; short: string }[] = [
  { id: "cloak", name: "CloakBrowser", family: "Chromium", short: "CloakBrowser" },
  { id: "aliasmode-chromium", name: "AliasMode Chromium", family: "Chromium", short: "AM Chromium" },
  { id: "aliasmode-firefox", name: "AliasMode Firefox", family: "Firefox", short: "AM Firefox" },
  { id: "clearcote", name: "Clearcote", family: "Chromium", short: "Clearcote" },
];
export const engineName = (e: Engine) => ENGINES.find((x) => x.id === e)?.name ?? e;

/** What the update check at app start did for one browser. */
export interface BrowserUpdate { status: "updated" | "current" | "skipped" | "failed"; version?: string | null; from?: string | null; message?: string }
export type BrowserUpdates = Partial<Record<Engine, BrowserUpdate>> & { cloak_wrapper?: BrowserUpdate; clearcote_sdk?: BrowserUpdate; error?: string };

/** Notice lines for an update check: installed updates, and checks that failed. */
export function updateNotice(u: BrowserUpdates): { text: string; error: boolean } | null {
  if (u.error) return { text: `Couldn't check for browser updates: ${u.error}`, error: true };
  const items: [string, BrowserUpdate | undefined][] = [
    ["CloakBrowser wrapper", u.cloak_wrapper], ["Clearcote SDK", u.clearcote_sdk], ...ENGINES.map((e) => [e.name, u[e.id]] as [string, BrowserUpdate | undefined]),
  ];
  const done = items.filter(([, x]) => x?.status === "updated").map(([n, x]) => `${n} updated to ${x!.version}.`);
  const failed = items.filter(([, x]) => x?.status === "failed").map(([n, x]) => `${n}: ${x!.message}`);
  if (!done.length && !failed.length) return null;
  return { text: [...done, ...failed].join("\n"), error: failed.length > 0 };
}

/** An AliasMode engine's install state on this Mac. */
export interface EngineInfo { label: string; version: string; release: string; size: number; supported: boolean; installed: boolean }

export interface ProfileFields {
  name: string;
  engine: Engine;
  group_id: string | null;
  fingerprint_seed: number;
  proxy: string;
  timezone: string;
  locale: string;
  geoip: boolean;
  screen_w: number;
  screen_h: number;
  gpu_mode: "auto" | "custom";
  gpu_vendor: string;
  gpu_renderer: string;
  humanize: boolean;
  human_preset: "default" | "careful";
  auto_launch: boolean;
  capture_preview: boolean;
  restore_tabs: boolean;
  allow_3p_cookies: boolean;
  transparent_proxy: boolean;
  portable_cookies: boolean;
  search_engine: string;
  tags: Tag[];
  extension_paths: string[];
  launch_args: string[];
  start_urls: string[];
  notes: string;
}

export interface Profile extends ProfileFields {
  id: string;
  user_data_dir: string;
  created_at: string;
  updated_at: string;
  last_launched_at: string | null;
}

export interface Group { id: string; name: string; color: string }

export type Status = "starting" | "running" | "stopping" | "stopped" | "error";
export interface StatusInfo {
  id: string; status: Status; cdp_ws: string | null; cdp_http: string | null; error: string | null;
  /** Masked license key the running browser holds. */
  license_key: string | null;
  /** What a starting browser is doing, such as downloading its engine. */
  progress: string | null;
}

export interface Settings {
  /** Each running profile uses one key, so this is also how many can run at once. */
  license_keys: string[];
  release_channel: "stable" | "preview";
  /** Clearcote keys (cc_lic_…). Each admits its plan's number of Clearcote browsers (one on a free key). */
  clearcote_keys: string[];
  python_path: string;
  api_enabled: boolean;
  api_port: number;
  api_token: string;
  /** Values every flow can read as `globals.name`. */
  global_vars: Record<string, string>;
}

export interface RuntimeInfo {
  wrapper_version: string;
  binary_version: string | null;
  binary_installed: boolean;
  license_plan: string;
  license_valid: boolean;
  /** One entry per configured key, in Settings order. Absent when no keys are configured. */
  licenses?: KeyStatus[];
  /** One entry per Clearcote key, in Settings order: plan and seats in use on any computer. */
  clearcote_licenses?: KeyStatus[];
}

/** One license key's check. `valid` is null when it couldn't be checked; `used`/`limit` are a
 * Clearcote key's seats (limit null: no limit). `in_use_by` lists the profiles here holding it. */
export interface KeyStatus {
  key: string; plan: string | null; valid: boolean | null; in_use_by: string | string[] | null;
  used?: number | null; limit?: number | null; reason?: string | null;
}

const ACTIVE_STATES = ["starting", "running", "stopping"];

/** Free Clearcote seats: what the valid keys admit, less the Clearcote profiles open here. */
export function ccKeyUsage(info: RuntimeInfo | null, statuses: Record<string, StatusInfo>, profiles: Profile[]) {
  if (!info?.clearcote_licenses) return null;
  const valid = info.clearcote_licenses.filter((l) => l.valid !== false);
  const capacity = valid.reduce((n, l) => n + (l.limit ?? (l.valid ? 1000 : 1)), 0);
  const ids = new Set(profiles.filter((p) => p.engine === "clearcote").map((p) => p.id));
  const used = Object.values(statuses).filter((s) => ids.has(s.id) && ACTIVE_STATES.includes(s.status)).length;
  return { total: info.clearcote_licenses.length, valid: valid.length, capacity, used, free: Math.max(0, capacity - used) };
}

/** `cb_1097e728…8ebb`, matching the app's masking. */
export function maskKey(key: string): string {
  const k = [...key];
  if (k.length <= 12) return "•".repeat(Math.max(4, k.length));
  return `${k.slice(0, 7).join("")}…${k.slice(-4).join("")}`;
}

/** How many keys are usable and how many browsers hold one right now. */
export function keyUsage(info: RuntimeInfo | null, statuses: Record<string, StatusInfo>) {
  if (!info?.licenses) return null;
  const valid = info.licenses.filter((l) => l.valid).length;
  // Clearcote browsers hold Clearcote keys, which have their own pool (ccKeyUsage).
  const used = Object.values(statuses).filter((s) => s.license_key && !s.license_key.startsWith("cc_lic") && ACTIVE_STATES.includes(s.status)).length;
  return { total: info.licenses.length, valid, used, free: Math.max(0, valid - used) };
}

export interface ProxyResult { ip: string; timezone: string | null; locale: string | null; latency_ms: number }

export type ClearCategory = "history" | "cookies" | "cache" | "passwords" | "session" | "everything";

export function fieldsOf(p: Profile): ProfileFields {
  const { id: _i, user_data_dir: _u, created_at: _c, updated_at: _up, last_launched_at: _l, ...fields } = p;
  return fields;
}

export const api = {
  listProfiles: () => invoke<Profile[]>("list_profiles"),
  defaultProfile: () => invoke<ProfileFields>("default_profile"),
  createProfile: (fields: ProfileFields) => invoke<Profile>("create_profile", { fields }),
  updateProfile: (id: string, fields: ProfileFields) => invoke<Profile>("update_profile", { id, fields }),
  cloneProfile: (id: string) => invoke<Profile>("clone_profile", { id }),
  bulkCreate: (spec: { count: number; name_prefix: string; proxies: string[]; group_id: string | null; template_id: string | null }) =>
    invoke<Profile[]>("bulk_create", { spec }),
  deleteProfiles: (ids: string[]) => invoke<void>("delete_profiles", { ids }),
  newSeed: () => invoke<number>("new_seed"),
  browserUpdates: () => invoke<BrowserUpdates | null>("browser_updates"),
  onBrowsersUpdated: (cb: (u: BrowserUpdates) => void) => listen<BrowserUpdates>("browsers-updated", (e) => cb(e.payload)),
  listEngines: () => invoke<Record<AliasEngine, EngineInfo>>("list_engines"),
  installEngine: (engine: AliasEngine) => invoke<void>("install_engine", { engine }),
  listGroups: () => invoke<Group[]>("list_groups"),
  saveGroup: (id: string | null, name: string, color: string) => invoke<Group>("save_group", { id, name, color }),
  deleteGroup: (id: string) => invoke<void>("delete_group", { id }),
  setGroup: (ids: string[], groupId: string | null) => invoke<void>("set_group", { ids, groupId }),
  statuses: () => invoke<StatusInfo[]>("statuses"),
  start: (ids: string[]) => invoke<[string, string][]>("start_profiles", { ids }),
  stop: (ids: string[]) => invoke<void>("stop_profiles", { ids }),
  stopAll: () => invoke<void>("stop_all"),
  clearData: (ids: string[], categories: ClearCategory[]) => invoke<number>("clear_data", { ids, categories }),
  exportCookies: (id: string, format: "json" | "netscape", path: string) => invoke<void>("export_cookies", { id, format, path }),
  importCookies: (id: string, path: string) => invoke<{ imported: number }>("import_cookies", { id, path }),
  testProxy: (proxy: string) => invoke<ProxyResult>("test_proxy", { proxy }),
  runtimeInfo: () => invoke<RuntimeInfo>("runtime_info"),
  preview: (id: string) => invoke<string | null>("get_preview", { id }),
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  regenerateToken: () => invoke<string>("regenerate_token"),
  onStatus: (cb: (s: StatusInfo) => void) => listen<StatusInfo>("profile-status", (e) => cb(e.payload)),
};

export const TAG_COLORS = ["#7c6cf6", "#5fb85f", "#d9a63a", "#d0624f", "#6aaed6", "#9b5de5", "#e08a3c", "#d3649b"];

// ----- warm-up -------------------------------------------------------------

export type WarmupState = "active" | "paused" | "done" | "stopped";
export type WarmupSessionState = "pending" | "running" | "done" | "missed" | "failed";
export interface WarmupSession { at: string; minutes: number; day: number; state: WarmupSessionState; note: string | null }
export interface WarmupLogEntry { t: string; kind: string; url?: string; title?: string; detail?: string }
export interface Warmup {
  profile_id: string;
  state: WarmupState;
  days: number;
  created_at: string;
  timezone: string;
  locale: string;
  lang: string;
  country: string;
  ip: string | null;
  persona: { chronotype?: string; wpm?: number; active_hours?: [number, number] };
  sessions: WarmupSession[];
  targets: string[];
  visited: string[];
  log: WarmupLogEntry[];
  reason: string | null;
}

export const warmupApi = {
  list: () => invoke<Warmup[]>("list_warmups"),
  start: (ids: string[], days: number, targets: string[]) => invoke<[string, string][]>("warmup_start", { ids, days, targets }),
  pause: (id: string) => invoke<Warmup>("warmup_pause", { id }),
  resume: (id: string) => invoke<Warmup>("warmup_resume", { id }),
  stop: (id: string) => invoke<Warmup>("warmup_stop", { id }),
  remove: (id: string) => invoke<void>("warmup_delete", { id }),
  runNow: (id: string) => invoke<Warmup>("warmup_run_now", { id }),
  onChange: (cb: (id: string) => void) => listen<string>("warmup-changed", (e) => cb(e.payload)),
};

export const isWarming = (w?: Warmup | null) => !!w && (w.state === "active" || w.state === "paused");

// ----- synchronizer --------------------------------------------------------

export interface SyncState { leader: string; followers: { id: string; active: boolean }[] }

export const syncApi = {
  state: () => invoke<SyncState | null>("sync_state"),
  start: (leader: string, followers: string[]) => invoke<[string, string][]>("sync_start", { leader, followers }),
  stop: () => invoke<void>("sync_stop"),
  setFollower: (id: string, active: boolean) => invoke<void>("sync_set_follower", { id, active }),
  align: () => invoke<[string, string][]>("sync_align"),
  onChange: (cb: (s: SyncState | null) => void) => listen<SyncState | null>("sync-changed", (e) => cb(e.payload)),
};

// ----- automations ---------------------------------------------------------

import type { Flow, Step, Target } from "./flow/tree";

export type ItemStatus = "queued" | "starting" | "running" | "paused" | "ok" | "failed" | "stopped";
export interface RunError { type: string; message: string; step: string | null }
export interface RunLogLine { at: string; level: string; message: string; step: string | null }
export interface RunItem {
  profile_id: string; profile_name: string; status: ItemStatus; note: string | null; error: RunError | null;
  started_at: string | null; ended_at: string | null; step: string | null; steps_run: number; log: RunLogLine[];
  outputs: Record<string, unknown> | null; screenshot: string | null;
}
export type RunStatus = "running" | "done" | "stopped" | "interrupted";
export interface Run { id: string; flow_id: string; flow_name: string; trigger: string; started_at: string; ended_at: string | null; concurrency: number; status: RunStatus; items: RunItem[]; flow: Flow }
export interface RunSummary {
  id: string; flow_id: string; flow_name: string; trigger: string; started_at: string; ended_at: string | null; status: RunStatus; concurrency: number;
  items: { profile_id: string; profile_name: string; status: ItemStatus; note: string | null; step: string | null; error: string | null }[];
}
export type Rule = { kind: "once"; at: string } | { kind: "every"; minutes: number } | { kind: "daily"; time: string; days: number[] };
export interface Schedule { id: string; flow_id: string; profile_ids: string[]; rule: Rule; enabled: boolean; concurrency: number; last_run: string | null; next: string | null; note: string | null }
/** One thing a running flow reported, for one profile of one run. */
export interface FlowEvent {
  run: string; profile: string;
  event: { t: "step_start" | "step_end" | "log" | "vars" | "paused" | "resumed" | "done"; step?: string; kind?: string; status?: string; ms?: number; round?: number;
           error?: string; level?: string; message?: string; reason?: string; changed?: Record<string, string>; attempt?: number };
}
export interface RecordedEdit { profile: string; event: { op: "add" | "update" | "remove" | "var"; step?: Step; id?: string; p?: Record<string, unknown>; var?: { name: string; type: "secret"; default: string } } }
export interface RunRequest { flow_id?: string; flow?: Flow; profile_ids: string[]; vars?: Record<string, unknown>; concurrency?: number; from_step?: string; mode?: "step"; keep_open?: boolean }
export interface FlowProblem { step: string | null; message: string }
export interface ProfileFlowData { vars: Record<string, unknown>; store: Record<string, unknown> }

export const flowApi = {
  list: () => invoke<Flow[]>("list_flows"),
  save: (flow: Flow) => invoke<Flow>("save_flow", { flow }),
  remove: (id: string) => invoke<void>("delete_flow", { id }),
  check: (flow: Flow) => invoke<FlowProblem[]>("check_flow", { flow }),
  inputs: (flowId: string) => invoke<Record<string, ProfileFlowData>>("flow_inputs", { flowId }),
  saveInputs: (flowId: string, rows: Record<string, Record<string, unknown>>) => invoke<void>("save_flow_inputs", { flowId, rows }),
  run: (request: RunRequest) => invoke<string>("run_flow", { request }),
  control: (runId: string, profileId: string, op: "pause" | "resume" | "step" | "stop") => invoke<void>("control_run", { runId, profileId, op }),
  stop: (runId: string) => invoke<void>("stop_run", { runId }),
  runs: (flowId?: string) => invoke<RunSummary[]>("list_runs", { flowId: flowId ?? null }),
  getRun: (id: string) => invoke<Run>("get_run", { id }),
  schedules: () => invoke<Schedule[]>("list_schedules"),
  saveSchedule: (schedule: Schedule) => invoke<Schedule>("save_schedule", { schedule }),
  removeSchedule: (id: string) => invoke<void>("delete_schedule", { id }),
  recordStart: (profileId: string) => invoke<{ recording: boolean; url: string | null }>("record_start", { profileId }),
  recordStop: (profileId: string) => invoke<void>("record_stop", { profileId }),
  pick: (profileId: string) => invoke<Target | null>("pick_element", { profileId }),
  pickCancel: (profileId: string) => invoke<void>("pick_cancel", { profileId }),
  onEvent: (cb: (e: FlowEvent) => void) => listen<FlowEvent>("flow-event", (e) => cb(e.payload)),
  onRuns: (cb: (runId: string) => void) => listen<string>("runs-changed", (e) => cb(e.payload)),
  onFlows: (cb: () => void) => listen("flows-changed", () => cb()),
  onSchedules: (cb: () => void) => listen("schedules-changed", () => cb()),
  onRecorded: (cb: (e: RecordedEdit) => void) => listen<RecordedEdit>("flow-recorded", (e) => cb(e.payload)),
};
