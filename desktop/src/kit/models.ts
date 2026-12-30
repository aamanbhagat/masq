// Port of MasqKit/Models.swift: the core's data, as it travels between the core and the app. Field names are the
// wire's own (snake_case), so what the core sends is used as it is. Swift's computed properties are functions next
// to their type (`engineName(e)`, `browserStateIsActive(s)`). Swift nil is `undefined` (or `null` where the core
// sends null; check with `== null`).
import type { GeoProxyConfig } from "./proxyGeo";
import { decodeStep, type Flow, type FlowVar, type Step } from "./flowTree.ts";
import { asString, isJSONObject, member, type JSONObject, type JSONValue } from "./json.ts";
import { parseRescue } from "./accounts.ts";

/** The browser a profile runs on. CloakBrowser and Clearcote need license keys; the AliasMode engines are free.
 *  Swift's cases: .cloak, .aliasChromium, .aliasFirefox, .clearcote; here their raw values. */
export type Engine = "cloak" | "aliasmode-chromium" | "aliasmode-firefox" | "clearcote";
/** Swift `Engine.allCases`. */
export const engineCases: Engine[] = ["cloak", "aliasmode-chromium", "aliasmode-firefox", "clearcote"];

export function engineName(e: Engine): string {
  switch (e) {
    case "cloak": return "CloakBrowser";
    case "aliasmode-chromium": return "AliasMode Chromium";
    case "aliasmode-firefox": return "AliasMode Firefox";
    case "clearcote": return "Clearcote";
  }
}
export function engineShort(e: Engine): string {
  switch (e) {
    case "cloak": return "CloakBrowser";
    case "aliasmode-chromium": return "AM Chromium";
    case "aliasmode-firefox": return "AM Firefox";
    case "clearcote": return "Clearcote";
  }
}
export function engineFamily(e: Engine): string {
  return e === "aliasmode-firefox" ? "Firefox" : "Chromium";
}
/** Masq downloads this engine itself (Settings, Browsers). */
export function engineIsAliasMode(e: Engine): boolean {
  return e === "aliasmode-chromium" || e === "aliasmode-firefox";
}
/** Picking an element or a place by clicking it works in every engine: in Firefox it runs in Playwright's sandbox of
 *  each frame, as recording does (runner/record.py), only without the highlight under the pointer. */
export function canPick(_e: Engine): boolean {
  return true;
}
/** Clearcote takes the screen from the seed, so a profile's own screen size does nothing there. */
export function engineScreenFromSeed(e: Engine): boolean {
  return e === "clearcote";
}

export interface Tag {
  tag: string;
  color: string;
}

export type GPUMode = "auto" | "custom";
/** Swift's cases .normal ("default") and .careful. */
export type HumanPreset = "default" | "careful";

/** What a profile is set to. `Profile` adds what the core keeps about it. */
export interface ProfileFields {
  name: string;
  engine: Engine;
  /** No group: no key (or null, as the core sends it). */
  group_id?: string | null;
  fingerprint_seed: number;
  proxy: string;
  timezone: string;
  locale: string;
  geoip: boolean;
  screen_w: number;
  screen_h: number;
  gpu_mode: GPUMode;
  gpu_vendor: string;
  gpu_renderer: string;
  humanize: boolean;
  human_preset: HumanPreset;
  auto_launch: boolean;
  capture_preview: boolean;
  restore_tabs: boolean;
  allow_3p_cookies: boolean;
  transparent_proxy: boolean;
  portable_cookies: boolean;
  /** Block images and video to save proxy bandwidth (off by default). */
  data_saver?: boolean;
  /** Enable Masq's built-in per-profile WebAuthn passkeys authenticator (Chromium engines only). */
  passkeys?: boolean;
  search_engine: string;
  tags: Tag[];
  extension_paths: string[];
  launch_args: string[];
  start_urls: string[];
  notes: string;
  /** What the Sign up step fills in for this profile (docs/dev/signup-engine.md §2). Absent: none set yet. */
  signup?: SignupDetails;
}

/** A profile's sign-up details: who the accounts it makes are for, and where their mail is read. */
export interface SignupDetails {
  first_name: string;
  last_name: string;
  /** "YYYY-MM-DD" or "". */
  birthday: string;
  /** The preferred username; "" makes one from the name. */
  username: string;
  /** "gmail": the profile's Gmail, read in its own browser. "imap": an IMAP mailbox. */
  mail: "gmail" | "imap";
  /** The email address; "" = the Google account's (from the Google check). */
  address: string;
  imap_host: string;
  imap_port: number;
  imap_user: string;
  imap_password: string;
  /** IMAP goes through the profile's proxy. */
  imap_proxy: boolean;
}

export function emptySignupDetails(): SignupDetails {
  return { first_name: "", last_name: "", birthday: "", username: "", mail: "gmail", address: "", imap_host: "", imap_port: 993, imap_user: "", imap_password: "", imap_proxy: true };
}

/** Every key of ProfileFields, as Swift's CodingKeys listed them. */
export const profileFieldKeys: (keyof ProfileFields)[] = [
  "name", "engine", "group_id", "fingerprint_seed", "proxy", "timezone", "locale", "geoip", "screen_w", "screen_h", "gpu_mode",
  "gpu_vendor", "gpu_renderer", "humanize", "human_preset", "auto_launch", "capture_preview", "restore_tabs", "allow_3p_cookies",
  "transparent_proxy", "portable_cookies", "data_saver", "passkeys", "search_engine", "tags", "extension_paths", "launch_args", "start_urls", "notes", "signup",
];

export function seedValid(f: ProfileFields): boolean {
  return f.fingerprint_seed >= 10000 && f.fingerprint_seed <= 99999;
}
/** CloakBrowser's transparent proxy mode only works through an http:// proxy with a login. */
export function transparentProxyValid(f: ProfileFields): boolean {
  return f.engine !== "cloak" || !f.transparent_proxy || (f.proxy.trim().toLowerCase().startsWith("http://") && f.proxy.includes("@"));
}

/** A profile as the core sends it: its fields at the top level (Swift reached them through `profile.fields` or
 *  directly: `p.name` works the same here), and what the core keeps about it. */
export interface Profile extends ProfileFields {
  id: string;
  user_data_dir: string;
  /** When it was made. */
  created_at?: string;
  last_launched_at?: string | null;
  /** When a flow or a warm-up last started in it, and which ("Warm-up" for a warm-up). */
  last_run_at?: string | null;
  last_run_name?: string | null;
}

/** A cloud phone on the person's Mobilerun account, as the core reads it from Mobilerun. */
export interface Phone {
  id: string;
  name: string;
  /** creating, assigned, ready, rebooting, migrating, resetting, maintenance, stopped, terminated or unknown. */
  state: string;
  state_message: string;
  platform: string;
  device_type: string;
  stream_url: string;
  created_at: string;
  /** When Mobilerun deletes it by itself, if it will. */
  terminates_at?: string | null;
  /** Minutes without use after which Mobilerun stops it; null when nothing stops it. */
  idle_timeout_minutes?: number | null;
  /** The last use the idle timer counts from (kept only while the timer is on). */
  last_activity_at?: string | null;
  /** Why it stopped, as Mobilerun says: "IDLE_TIMEOUT" when it sat unused. */
  stop_reason?: string | null;
  /** Whose auto-stop applies: "device" (the phone's own, which may be off), "workspace" (the account's) or
   *  "default" (Mobilerun's); null when none can apply. */
  idle_timeout_source?: string | null;
  /** The auto-stop the phone would have without its own setting. */
  idle_timeout_default_minutes?: number | null;
  /** Masked label of the Mobilerun API key that owns this phone. */
  key_label?: string | null;
}

/** Masked account options for Mobilerun dropdowns (never exposes full API keys). */
export function mobilerunKeyOptions(settings?: Pick<AppSettings, "mobilerun_keys" | "mobilerun_key">): { index: number; label: string }[] {
  const keys = settings?.mobilerun_keys?.length
    ? settings.mobilerun_keys
    : settings?.mobilerun_key?.trim()
      ? [settings.mobilerun_key.trim()]
      : [];
  return keys.map((k, index) => {
    const t = k.trim();
    const tail = t.slice(-4);
    return { index, label: tail ? `Key ${index + 1} · …${tail}` : `Key ${index + 1}` };
  });
}

/** A phone's auto-stop as the person chooses it: never, Mobilerun's default (or the account's), or after some
 *  minutes unused (5 to 240). */
export type AutoStop = { kind: "off" } | { kind: "default" } | { kind: "minutes"; minutes: number };

/** The auto-stop phone `p` has now, and what Mobilerun's default would be (null: none). */
export function phoneAutoStop(p: Phone): { choice: AutoStop; defaultMinutes: number | null } {
  const own = p.idle_timeout_source === "device";
  const defaultMinutes = (own ? p.idle_timeout_default_minutes : p.idle_timeout_minutes) ?? null;
  if (!own) return { choice: { kind: "default" }, defaultMinutes };
  return { choice: p.idle_timeout_minutes ? { kind: "minutes", minutes: p.idle_timeout_minutes } : { kind: "off" }, defaultMinutes };
}

/** What Mobilerun is sent for a choice: minutes, 0 for off, null for the default. */
export function autoStopMinutes(c: AutoStop): number | null {
  return c.kind === "off" ? 0 : c.kind === "default" ? null : c.minutes;
}

/** Why Mobilerun won't take these minutes, or null when it will. */
export function autoStopProblem(c: AutoStop): string | null {
  if (c.kind !== "minutes") return null;
  return Number.isInteger(c.minutes) && c.minutes >= 5 && c.minutes <= 240 ? null : "Choose 5 to 240 minutes.";
}

/** What the New Phone sheet sends. */
export interface NewPhone {
  name: string;
  /** "android", or "ios" for an iPhone (which Mobilerun can't stop: it runs until deleted). */
  platform: "android" | "ios";
  /** Two lower-case letters: a Mobilerun home-internet IP there. "": none (Mobilerun's own connection, or the proxy). */
  country: string;
  /** A SOCKS5 proxy from the pool, or null for none. It decides the country, so `country` is then "". */
  proxy_id: string | null;
  /** Its auto-stop, set once it is made: minutes unused, 0 for off; null leaves Mobilerun's default. */
  idle_timeout?: number | null;
  /** Optional 0-based index into `Settings.mobilerun_keys`. */
  account_index?: number | null;
}

/** What apps on a phone see, and its proxy. Empty strings are what Mobilerun didn't say. */
export interface PhoneDetails {
  brand: string;
  model: string;
  android: string;
  screen: string;
  carrier: string;
  sim_country: string;
  proxy_connected: boolean;
  proxy_name: string;
}

export interface PhoneCountry {
  code: string;
  name: string;
}

/** What the person reads for a phone's state. */
export function phoneStateLabel(state: string): string {
  switch (state) {
    case "ready": return "Running";
    case "stopped": return "Stopped";
    case "stopping": return "Stopping";
    case "creating": case "assigned": return "Starting";
    case "rebooting": return "Restarting";
    case "resetting": return "Resetting";
    case "migrating": return "Moving";
    case "maintenance": return "Maintenance";
    case "terminated": return "Deleted";
    default: return "Unknown";
  }
}

/** Why a flow can't run on this phone now, or null when it can (a stopped Android phone is started for the run). */
export function phoneCantRun(phone: Phone): string | null {
  // The run waits for one that is on its way up (the core's phone_ready), so only these turn it away.
  if (phone.state === "stopped") return phoneCanStop(phone) ? null : "Stopped";
  return ["terminated", "maintenance", "unknown"].includes(phone.state) ? phoneStateLabel(phone.state) : null;
}

/** Mobilerun can stop and start Android phones; an iPhone only runs, until it is deleted. */
export function phoneCanStop(phone: { platform: string }): boolean {
  return phone.platform !== "ios";
}

/** A phone on its way somewhere: the list is read again soon, and its buttons wait. */
export function phoneIsChanging(state: string): boolean {
  return ["creating", "assigned", "rebooting", "migrating", "resetting", "stopping", "maintenance"].includes(state);
}

/** What ends a phone's running time first: Mobilerun stopping it after it sits unused ("idle"), or deleting it
 *  ("ends"), and the whole minutes left until then (0 when it is due). */
export interface PhoneTimeLeft {
  kind: "idle" | "ends";
  minutes: number;
}

/** The soonest of a phone's two clocks, or null when neither runs. The idle clock runs only while the phone is
 *  on and Mobilerun has a last use for it; any use (a step, the live screen) starts it again. */
export function phoneTimeLeft(phone: Phone, now: number = Date.now()): PhoneTimeLeft | null {
  const left = (at: number) => Math.max(0, Math.ceil((at - now) / 60_000));
  const clocks: PhoneTimeLeft[] = [];
  const ends = phone.terminates_at ? Date.parse(phone.terminates_at) : NaN;
  if (phone.state !== "terminated" && Number.isFinite(ends)) clocks.push({ kind: "ends", minutes: left(ends) });
  const last = phone.last_activity_at ? Date.parse(phone.last_activity_at) : NaN;
  if (phone.state === "ready" && phone.idle_timeout_minutes && Number.isFinite(last)) {
    clocks.push({ kind: "idle", minutes: left(last + phone.idle_timeout_minutes * 60_000) });
  }
  return clocks.reduce<PhoneTimeLeft | null>((soonest, c) => (soonest === null || c.minutes < soonest.minutes ? c : soonest), null);
}

/** Minutes as a person says them: "12 min", "1 h 5 min", "2 days". */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
  }
  return `${Math.floor(minutes / (24 * 60))} days`;
}

/** The pool proxies a phone can take: SOCKS5 with a login. */
export function phoneProxies(pool: PoolProxy[]): PoolProxy[] {
  return pool.filter((p) => /^socks5h?:\/\/[^/?#]*@/i.test(p.address.trim()));
}

/** How Arrange Windows lays out the open profile windows. */
export type WindowLayout = "grid" | "side_by_side" | "cascade";

/** Part of the screen, in screen points (the same as CSS pixels), as the browser's window calls take it. */
export interface ScreenArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The list with profiles the core just answered with (made, copied, saved): each takes its row's place, or goes last
 *  if it has none. A profile a read of the list already brought is not listed twice. */
export function withProfiles(list: Profile[], got: Profile[]): Profile[] {
  const byId = new Map(got.map((p) => [p.id, p]));
  const have = new Set(list.map((p) => p.id));
  return [...list.map((p) => byId.get(p.id) ?? p), ...got.filter((p) => !have.has(p.id))];
}

/** Swift `profile.fields`, and `JSONValue(encoding: fields)`: just the fields, a fresh copy, with no group as no key
 *  at all (which the core reads as none). Use it for anything sent to the core or kept as a draft. */
export function profileFields(p: ProfileFields): ProfileFields {
  const out: Record<string, unknown> = {};
  for (const k of profileFieldKeys) {
    const v = (p as unknown as Record<string, unknown>)[k];
    if (v === undefined || v === null) continue;
    out[k] = JSON.parse(JSON.stringify(v));
  }
  return out as unknown as ProfileFields;
}

/** A group of profiles (Swift `Group`, which the screens called ProfileGroup). */
export interface Group {
  id: string;
  name: string;
  color: string;
}
export type ProfileGroup = Group;

export type BrowserState = "starting" | "running" | "stopping" | "stopped" | "error";
/** Open, or on its way to or from being open. */
export function browserStateIsActive(s: BrowserState): boolean {
  return s === "starting" || s === "running" || s === "stopping";
}
export function browserStateLabel(s: BrowserState): string {
  switch (s) {
    case "starting": return "Starting";
    case "running": return "Running";
    case "stopping": return "Stopping";
    case "stopped": return "Not running";
    case "error": return "Failed to start";
  }
}

export interface StatusInfo {
  id: string;
  status: BrowserState;
  cdp_ws?: string | null;
  error?: string | null;
  /** The masked license key the running browser holds. */
  license_key?: string | null;
  /** What a starting browser is doing, such as downloading its engine. */
  progress?: string | null;
}

export interface AppSettings {
  /** Each open CloakBrowser profile uses one key, so this is also how many can run at once. */
  license_keys: string[];
  release_channel: string;
  clearcote_keys: string[];
  python_path: string;
  api_enabled: boolean;
  api_port: number;
  api_token: string;
  mcp_port: number;
  mcp_token: string;
  mcp_read_only: boolean;
  mcp_tunnel_mode: "quick" | "named";
  mcp_tunnel_name: string;
  mcp_tunnel_hostname: string;
  mcp_tunnel_token: string;
  /** Values every flow can read as `globals.name`. */
  global_vars: Record<string, string>;
  /** The person's own Mobilerun API key (`dr_sk_…`), for cloud phones. Empty: no phones. */
  /** Mobilerun API keys (`dr_sk_…`) for cloud phones and Connect proxies across multiple accounts. */
  mobilerun_keys: string[];
  /** Legacy single Mobilerun key (mirrored to the first key in `mobilerun_keys`). */
  mobilerun_key: string;
  /** The person's own Clearcote API key (`cc_live_…`), for cloud browsers. Not a license key. Empty: none. */
  clearcote_api_key: string;
  /** Bright Data Browser API credentials (`brd-customer-<id>-zone-<zone>` and password). Empty: not configured. */
  brightdata_username: string;
  brightdata_password: string;
  /** Optional host:port override for Bright Data Browser API. Empty uses `brd.superproxy.io:9222`. */
  brightdata_host: string;
  /** The person's own Claude API key (`sk-ant-…`), for the AI flow maker and Ask AI steps. Empty: no AI. */
  claude_api_key: string;
  /** The Claude model the AI uses (one of `aiModels`). */
  ai_model: string;
  /** low, medium, high, xhigh or max. */
  ai_effort: string;
  /** The most one AI chat may spend, in US dollars, before it stops to ask. 0: no limit. */
  ai_budget: number;
  /** The AI asks before it does anything in a browser. */
  ai_ask_first: boolean;
  /** The person's own Telegram bot answers the accounts they linked. */
  telegram_enabled: boolean;
  /** Its token from @BotFather. Empty: no bot. */
  telegram_token: string;
  /** Tell linked accounts how every run ended, not only runs started from Telegram. */
  telegram_notify: boolean;
  /** The person's own captcha service for Solve captcha steps: one of `captchaServices`' ids, or "" for none. */
  captcha_provider: string;
  captcha_key: string;
  /** The most service solves one profile's run may pay for. 0: none. */
  captcha_max_paid: number;
  /** 2Captcha only: it solves through the profile's own proxy (and is given its login). */
  captcha_share_proxy: boolean;
  /** Solve captchas while I browse: in profiles the person opens, a captcha that shows is solved at once (runner/captcha.py Watcher). */
  captcha_auto: boolean;
  /** Other AIs besides Claude (whose key and model are above). */
  ai_connections: AiConnection[];
  /** Which AI does each job: a connection's id, or "" / "claude" for Claude. */
  ai_jobs: AiJobs;
  /** Connection ids tried in order when a job's own AI fails (a refused key, a rate limit, an outage). */
  ai_backup: string[];
  /** The Sign up step's settings. */
  signup: SignupSettings;
  /** Delete a profile's disk cache each time its browser closes (core/src/autoclear.rs). Cookies and sign-ins stay. */
  clear_cache_on_close: boolean;
  /** Cloudflare Worker URL for on-demand RustProxy Mobile control (empty: disabled). */
  rustproxy_worker_url: string;
  /** Shared secret API key for the RustProxy Mobile Cloudflare Worker. */
  rustproxy_api_key: string;
}

export interface RustProxyStatus {
  ok: boolean;
  online: boolean;
  seconds_since_seen?: number | null;
  running: boolean;
  status: string;
  mode: string;
  network: string;
  exit_ip: string;
  socks5h_url: string;
  http_url: string;
  https_url: string;
  battery_pct: number;
  shizuku_status: string;
  error: string;
}

/** An AI other than the built-in Claude (docs/dev/signup-engine.md §1). */
export interface AiConnection {
  /** "c_" + 8 hex; never "claude". */
  id: string;
  provider: AiProvider;
  name: string;
  base_url: string;
  style: "openai" | "anthropic";
  key: string;
  model: string;
  /** Extra request headers, for custom gateways. */
  headers: Record<string, string>;
  /** US dollars per million tokens; 0 = not known. */
  price_in: number;
  price_out: number;
  /** What Test found: "schema" | "object" | "text", or "" before a test. */
  json_mode: string;
  vision: boolean;
  /** RFC 3339, or "" before a test. */
  tested_at: string;
}

export type AiProvider = "openai" | "gemini" | "xai" | "deepseek" | "mistral" | "groq" | "openrouter" | "ollama" | "lmstudio" | "custom";

export interface AiJobs {
  signup: string;
  ask: string;
  persona: string;
  /** The AI flow maker: "" for Claude, or an AI that speaks like OpenAI. */
  flow: string;
}

export interface SignupWords {
  create: string[];
  next: string[];
  skip: string[];
}

export interface SignupSettings {
  /** "auto": the AI's idea is carried out; "ask": the run waits for you; "off": no AI, it stops for you. */
  rescue: "auto" | "ask" | "off";
  max_rescues: number;
  /** US dollars per run; 0 = no limit. */
  rescue_budget: number;
  never_send_mail: boolean;
  google_button: boolean;
  browse_first: boolean;
  /** Seconds. */
  mail_wait: number;
  extra_words: SignupWords;
  block_list: string[];
  shots_days: number;
  tidy_mail: boolean;
}

export function defaultSignupSettings(): SignupSettings {
  return {
    rescue: "auto", max_rescues: 8, rescue_budget: 0.2, never_send_mail: false, google_button: true, browse_first: true, mail_wait: 300,
    extra_words: { create: [], next: [], skip: [] }, block_list: [], shots_days: 7, tidy_mail: true,
  };
}

/** The settings with every sign-up and AI part there, whatever an older core sent: what is missing takes its default. */
export function withSettingsDefaults(s: AppSettings): AppSettings {
  const raw = s as Partial<AppSettings>;
  const d = defaultSignupSettings();
  const got = (isJSONObject(raw.signup as unknown as JSONValue) ? raw.signup : {}) as Partial<SignupSettings>;
  const words = (isJSONObject(got.extra_words as unknown as JSONValue) ? got.extra_words : {}) as Partial<SignupWords>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const jobs = (isJSONObject(raw.ai_jobs as unknown as JSONValue) ? raw.ai_jobs : {}) as Partial<AiJobs>;
  const conns = Array.isArray(raw.ai_connections) ? raw.ai_connections : [];
  return {
    ...s,
    ai_connections: conns.map((c) => ({
      id: c.id ?? "", provider: c.provider ?? "custom", name: c.name ?? "", base_url: c.base_url ?? "", style: c.style === "anthropic" ? "anthropic" : "openai",
      key: c.key ?? "", model: c.model ?? "", headers: isJSONObject(c.headers as unknown as JSONValue) ? { ...c.headers } : {},
      price_in: typeof c.price_in === "number" ? c.price_in : 0, price_out: typeof c.price_out === "number" ? c.price_out : 0,
      json_mode: c.json_mode ?? "", vision: c.vision === true, tested_at: c.tested_at ?? "",
    })),
    ai_jobs: { signup: jobs.signup ?? "", ask: jobs.ask ?? "", persona: jobs.persona ?? "", flow: jobs.flow ?? "" },
    ai_backup: list(raw.ai_backup),
    mobilerun_keys: list(raw.mobilerun_keys).length > 0
      ? list(raw.mobilerun_keys)
      : typeof raw.mobilerun_key === "string" && raw.mobilerun_key.trim() !== ""
        ? [raw.mobilerun_key.trim()]
        : [],
    mobilerun_key: typeof raw.mobilerun_key === "string" && raw.mobilerun_key.trim() !== ""
      ? raw.mobilerun_key.trim()
      : (list(raw.mobilerun_keys)[0] ?? ""),
    clear_cache_on_close: raw.clear_cache_on_close === true,
    mcp_port: typeof raw.mcp_port === "number" && raw.mcp_port > 0 ? raw.mcp_port : 35101,
    mcp_token: typeof raw.mcp_token === "string" ? raw.mcp_token : "",
    mcp_read_only: raw.mcp_read_only === true,
    mcp_tunnel_mode: raw.mcp_tunnel_mode === "named" ? "named" : "quick",
    mcp_tunnel_name: typeof raw.mcp_tunnel_name === "string" ? raw.mcp_tunnel_name : "",
    mcp_tunnel_hostname: typeof raw.mcp_tunnel_hostname === "string" ? raw.mcp_tunnel_hostname : "",
    mcp_tunnel_token: typeof raw.mcp_tunnel_token === "string" ? raw.mcp_tunnel_token : "",
    rustproxy_worker_url: typeof raw.rustproxy_worker_url === "string" ? raw.rustproxy_worker_url : "",
    rustproxy_api_key: typeof raw.rustproxy_api_key === "string" ? raw.rustproxy_api_key : "",
    signup: {
      rescue: got.rescue === "ask" || got.rescue === "off" ? got.rescue : "auto",
      max_rescues: typeof got.max_rescues === "number" ? got.max_rescues : d.max_rescues,
      rescue_budget: typeof got.rescue_budget === "number" ? got.rescue_budget : d.rescue_budget,
      never_send_mail: typeof got.never_send_mail === "boolean" ? got.never_send_mail : d.never_send_mail,
      google_button: typeof got.google_button === "boolean" ? got.google_button : d.google_button,
      browse_first: typeof got.browse_first === "boolean" ? got.browse_first : d.browse_first,
      mail_wait: typeof got.mail_wait === "number" ? got.mail_wait : d.mail_wait,
      extra_words: { create: list(words.create), next: list(words.next), skip: list(words.skip) },
      block_list: list(got.block_list),
      shots_days: typeof got.shots_days === "number" ? got.shots_days : d.shots_days,
      tidy_mail: typeof got.tidy_mail === "boolean" ? got.tidy_mail : d.tidy_mail,
    },
  };
}

/** The captcha services Masq can use (core/src/captcha.rs has the same list). */
export const captchaServices = [
  { id: "2captcha", name: "2Captcha", site: "https://2captcha.com" },
  { id: "anticaptcha", name: "Anti-Captcha", site: "https://anti-captcha.com" },
  { id: "capsolver", name: "CapSolver", site: "https://www.capsolver.com" },
] as const;

/** A Telegram account that may use the bot. */
export interface TelegramUser {
  id: number;
  name: string;
  username: string;
  linked_at: string;
}

/** How the Telegram bot is doing, as the core sees it now. */
export interface TelegramState {
  /** On and has a token, as saved. */
  enabled: boolean;
  connected: boolean;
  /** The bot's @name, once Telegram said it. */
  bot: string | null;
  error: string | null;
  users: TelegramUser[];
  /** The one-time code that links an account, while it lasts. */
  link: { code: string; seconds_left: number } | null;
}

/** The Claude models the AI offers, the default first, with what each costs per million tokens (US dollars). */
export const aiModels: { id: string; name: string; note: string; input: number; output: number; cacheRead: number }[] = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", note: "Best for most flows, and for hard sites", input: 4, output: 20, cacheRead: 0.2 },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", note: "As good as Opus on everyday flows in our tests, for about a third of the cost", input: 2, output: 10, cacheRead: 0.1 },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", note: "Most capable, costs twice as much", input: 8, output: 40, cacheRead: 0.2 },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", note: "Cheapest: fine for Ask AI steps and simple flows, misses things on harder ones", input: 0.1, output: 0.5, cacheRead: 0.01 },
];

export const aiEfforts: { value: string; label: string }[] = [
  { value: "low", label: "Quick" }, { value: "medium", label: "Normal" }, { value: "high", label: "Careful" },
  { value: "xhigh", label: "Very careful" }, { value: "max", label: "As careful as it can be" },
];

/** One license key's check. `valid` is null when it couldn't be checked; `used` and `limit` are a Clearcote key's seats. */
export interface KeyStatus {
  plan?: string | null;
  valid?: boolean | null;
  used?: number | null;
  limit?: number | null;
  reason?: string | null;
}

export interface RuntimeInfo {
  wrapper_version?: string | null;
  binary_version?: string | null;
  license_plan?: string | null;
  license_valid?: boolean | null;
  /** One entry per saved CloakBrowser key, in Settings order. Absent when none are saved. */
  licenses?: KeyStatus[] | null;
  clearcote_licenses?: KeyStatus[] | null;
  /** The Automation API is turned on and isn't answering: why (its port is in use by another program). */
  api_error?: string | null;
  /** This start undid a restore that a force quit or a crash had stopped part-way: what to tell, once. */
  restore_undone?: string | null;
}

/** An AliasMode engine's install state on this computer. */
export interface EngineInfo {
  version: string;
  size: number;
  supported: boolean;
  installed: boolean;
  /** The only screen sizes this engine can show to sites, as [width, height]; null when it takes any size. */
  screens?: number[][] | null;
}

/** A Chrome Web Store extension in Masq's library, downloaded once for every profile. */
export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  /** Its unpacked folder: a profile loads it by having this in `extension_paths`. */
  path: string;
  /** The store's newer version, when the last update check found one. */
  newer?: string;
}

export interface ProxyResult {
  ip: string;
  timezone?: string | null;
  locale?: string | null;
  /** ISO code of the exit IP's country. */
  country?: string | null;
  latency_ms: number;
}

/** One line of a profile check: what was found, and how it stands. */
export interface ProfileCheckItem {
  key: "proxy" | "ip" | "timezone" | "language" | "webrtc" | "dns";
  state: "ok" | "warn" | "bad";
  title: string;
  detail: string;
}

/** What a profile check found: its lines, and the facts beside them. */
export interface ProfileCheck {
  checks: ProfileCheckItem[];
  facts: {
    real_ip?: string | null;
    real_country?: string | null;
    exit_ip?: string | null;
    exit_country?: string | null;
    browser_ip?: string | null;
    browser_tz?: string | null;
    browser_langs?: string[] | null;
    webrtc?: string[] | null;
    dns_ip?: string | null;
    dns_country?: string | null;
  };
}

/** What the last check of a pool proxy found. */
export interface ProxyCheck {
  at: string;
  ok: boolean;
  ip?: string | null;
  country?: string | null;
  timezone?: string | null;
  latency_ms?: number | null;
  error?: string | null;
}

/** A saved login of a profile, as the app lists it: never the password or the 2FA secret themselves. */
export interface Login {
  id: string;
  profile_id: string;
  /** The site's address, like example.com: what flows look it up by (`logins["example.com"]`). */
  site: string;
  username: string;
  note: string;
  has_password: boolean;
  has_totp: boolean;
  created_at: string;
  updated_at: string;
}

// MARK: Accounts the Sign up step made

export type AccountStatus = "working" | "created" | "verified" | "needs_you" | "failed" | "existing" | "already";
export type AccountHealth = "" | "logged_in" | "logged_out" | "needs_verification" | "locked";

/** An account the sign-up engine made or found (docs/dev/signup-engine.md §3). Its password is in the profile's saved
 *  logins, never here. */
export interface Account {
  id: string;
  profile_id: string;
  /** The registrable domain, as saved logins key it ("example.com"). */
  site: string;
  url: string;
  email: string;
  username: string;
  status: AccountStatus;
  /** Why it stopped, or what it waits on. */
  note: string;
  /** The kind of screen it stopped on; "" when done. */
  screen: string;
  /** The AI's last idea when it stopped. */
  suggestion: string;
  /** ISO 3166 alpha-2 of the exit IP used. */
  country: string;
  trail: string[];
  health: AccountHealth;
  checked_at: string;
  verified_at: string;
  has_totp: boolean;
  shots: string[];
  created_at: string;
  updated_at: string;
}

/** As `list_accounts` answers: with the profile's name. */
export interface AccountItem extends Account {
  profile_name: string;
}

/** What `account_password` answers (from the saved login). */
export interface AccountSecret {
  username: string;
  /** null when no login is saved for the account's site. */
  password: string | null;
  code?: string | null;
}

/** What `signup_start` is given beside the profile and site: the Sign up step's own fields. */
export interface SignupOptions {
  mail: "profile" | "imap";
  exists: "resume" | "fail" | "skip";
  google: boolean;
  browse: boolean;
  tutorials: boolean;
  /** Seconds, as text ("" = the setting). */
  wait: string;
  /** Which AI helps when stuck or reading a mail: "" (Settings → AI), "chat" (Claude chat via MCP), "local", "online" or a connection id. */
  ai?: string;
}

/** A site's saved way through its sign-up (opaque to the core; shown as it is). */
export interface SignupRoute {
  site: string;
  screens: string[];
  words?: { create?: string[]; next?: string[] };
  fixes?: { sig: string; action: string }[];
  closed?: string[];
  updated_at?: string;
}

/** What Test on an AI connection found (`ai_test`). */
export interface AiTestResult {
  ok: boolean;
  error?: string | null;
  json_mode?: string | null;
  vision?: boolean | null;
  models?: string[] | null;
  reply_ms?: number | null;
}

/** Ollama on this computer (`ollama_state`, `ollama_set`): whether it answers, what it has loaded, how it is installed. */
export interface OllamaState {
  /** Its Ollama AI is on another computer: not Masq's to switch. */
  remote?: boolean;
  address?: string;
  installed: boolean;
  how?: "brew" | "app" | "systemd" | "cli" | null;
  on: boolean;
  version?: string | null;
  loaded?: { name: string; bytes: number }[];
  /** A Homebrew service: whether it starts at login. */
  at_login?: boolean | null;
}

/** What `mcp_tunnel_status` answers. */
export interface McpTunnelStatus {
  state: "stopped" | "starting" | "live" | "error";
  mode: string;
  public_url: string;
  local_url: string;
  cloudflared_installed: boolean;
  cloudflared_path: string;
  node_installed: boolean;
  node_version: string;
  server_script_found: boolean;
  mcp_version: string;
  mcp_source: "live" | "bundled" | "missing" | string;
  mcp_updating: boolean;
  mcp_update_note: string;
  mcp_update_error: string;
  installing_deps: boolean;
  install_note: string;
  install_error: string;
  cloudflare_logged_in: boolean;
  login_running: boolean;
  login_url: string;
  read_only: boolean;
  note: string;
  error: string;
}

/** What `mcp_update_check` answers. */
export interface McpUpdateInfo {
  configured: boolean;
  available: boolean;
  current_version: string;
  latest_version: string;
  source: string;
  notes: string;
  url: string;
  sha256: string;
  note: string;
}

/** What `ai_ask` answers. */
export interface AiAnswer {
  value?: JSONValue;
  text: string;
  provider: string;
  model: string;
  cost?: number | null;
}

/** What Save sends. A password or 2FA secret left out keeps the stored one; an empty one removes it. */
export interface LoginInput {
  id?: string;
  profile_id: string;
  site: string;
  username: string;
  note: string;
  password?: string;
  totp?: string;
}

export interface LoginCode {
  code: string;
  /** Seconds it is good for. */
  left: number;
  period: number;
}

/** A built-in per-profile passkey (never carries the private key). */
export interface Passkey {
  id: string;
  profile_id: string;
  rp_id: string;
  credential_id: string;
  user_name: string;
  sign_count: number;
  is_resident: boolean;
  created_at: string;
  updated_at: string;
}

export interface LoginCsvPreviewRow {
  site: string;
  username: string;
  has_password: boolean;
  has_totp: boolean;
  status: "add" | "update" | "skip" | "duplicate_in_file";
}

export interface LoginCsvImportResult {
  format: "apple" | "chrome" | "bitwarden" | "csv";
  added: number;
  updated: number;
  skipped: number;
  failed: number;
  warnings: string[];
  preview: LoginCsvPreviewRow[];
}

export interface LoginCsvExportResult {
  csv: string;
  count: number;
  format: "apple" | "chrome";
  filename: string;
}

/** A proxy in the pool, with the profiles whose address is its own. */
export interface PoolProxy {
  id: string;
  address: string;
  /** The provider's link that gives it a new exit IP (mobile proxies); empty if none. */
  change_url: string;
  /** The Android phone it runs on, switched over adb for a new IP. A proxy has this or a link, not both. */
  phone?: AndroidPhone | null;
  created_at: string;
  check?: ProxyCheck | null;
  used_by: string[];
  /** What the provider calls it, for a proxy taken from the person's Mobilerun account; empty if pasted. */
  name: string;
  /** The Mobilerun Connect proxy it is; empty if it wasn't taken from Mobilerun. */
  mobilerun_id: string;
  /** The Mobilerun phone that goes online through it too (a profile on it shares that phone's IP); empty if none. */
  phone_id?: string;
  /** The country of its last check that answered. */
  last_country?: string;
}

/** How often the pool is checked (0: never), and whether closed profiles on a dead proxy are moved without asking. */
export interface ProxyWatch {
  minutes: number;
  auto_replace: boolean;
}

/** What Replace from Pool did for one profile. */
export interface ProxyReplaced {
  profile_id: string;
  replaced: boolean;
  message: string;
}

/** Which proxy a Mobilerun phone goes online through, so a profile can share the phone's IP. `name`: what Mobilerun
 * calls it, empty when the phone uses Mobilerun's own connection. `proxy` (a Connect proxy) or `pool_id` (a pool
 * proxy the phone was made through) when Masq can tell; otherwise `choices`, for the person to say which. */
export interface PhoneLink {
  name: string;
  connected: boolean;
  proxy?: MobilerunProxy | null;
  pool_id?: string | null;
  choices: MobilerunProxy[];
}

/** One Gmail warm-up session on a phone. `state`: "ok", or what ended it ("out", "check", "disabled", "no_app",
 *  "error"). */
export interface PhoneWarmupVisit {
  at: string;
  state: string;
  detail: string;
  mails: number;
  seconds: number;
}

/** Gmail warm-up on a Mobilerun phone (core/src/phone_warmup.rs): a session a day for `days`, then every few days
 *  with upkeep. `held`: what stopped it until the person presses Try Again. */
export interface PhoneWarmup {
  phone_id: string;
  started_at: string;
  days: number;
  upkeep: boolean;
  state: "active" | "paused" | "stopped" | "done";
  next_at: string | null;
  forced: boolean;
  offset: number | null;
  held: "out" | "check" | "disabled" | "no_app" | null;
  note: string | null;
  failures: number;
  visits: PhoneWarmupVisit[];
  sessions: number;
  mails: number;
  seconds: number;
  running: boolean;
}

/** The build's day `now` falls on (1 on the day it started), as the core counts it. */
export function phoneWarmupDay(w: PhoneWarmup, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(w.started_at)) / 86_400_000)) + 1;
}

/** A proxy on the person's Mobilerun account (Mobilerun Connect), without its password. */
export interface MobilerunProxy {
  id: string;
  name: string;
  /** Two letters, lowercase. */
  country: string;
  kind: string;
  /** checking, pending_payment, provisioning, active, cancelling, ended or error. */
  status: string;
  host: string;
  port: number;
  username: string;
  /** The page that takes the payment, while the proxy waits for it. */
  payment_url?: string | null;
  /** The pool proxy it is, once it is in the pool. */
  pool_id?: string | null;
  /** Masked label of the Mobilerun API key that owns this proxy. */
  key_label?: string | null;
}

/** The kinds of proxy Masq asks Mobilerun for. */
export type MobilerunProxyKind = "residential" | "dedicated_residential";

/** A Mobilerun proxy a profile can use now: running, or running until the end of what was paid. */
export function mobilerunProxyUsable(p: MobilerunProxy): boolean {
  return p.status === "active" || p.status === "cancelling";
}

/** What the person reads for a Mobilerun proxy's kind. */
export function mobilerunKindLabel(kind: string): string {
  switch (kind) {
    case "residential": return "Residential";
    case "dedicated_residential": return "Dedicated home IP";
    case "mobile": return "Mobile";
    default: return kind;
  }
}

/** What the person reads for a Mobilerun proxy's status. */
export function mobilerunStatusLabel(status: string): string {
  switch (status) {
    case "active": return "Active";
    case "cancelling": return "Ends soon";
    case "checking":
    case "provisioning": return "Being set up";
    case "pending_payment": return "Waiting for payment";
    case "ended": return "Ended";
    case "error": return "Failed";
    default: return status;
  }
}

/** How a phone gets a new IP: airplane mode off and on, or only its mobile data (which keeps its hotspot on). */
export type PhoneWay = "airplane" | "data";

export interface AndroidPhone {
  /** adb's serial for it. */
  serial: string;
  model: string;
  way: PhoneWay;
}

/** A phone adb sees: `state` is "device" when it can be used ("unauthorized" until the phone allows this computer). */
export interface AdbPhone {
  serial: string;
  state: string;
  model: string;
  /** adb reaches it over Wi-Fi, which airplane mode would cut. */
  wifi: boolean;
}

/** Whether a pool proxy's IP can be changed from Masq: it has a change-IP link or a phone. */
export function canChangeIp(p: PoolProxy): boolean {
  return p.change_url !== "" || !!p.phone;
}

/** The pool proxies a set of profiles can be given: answering, used by none of the other profiles, in `country`
 *  when one is named (an ISO code), the fastest first. `mine` are the profiles being given them, whose own proxies
 *  are free for them to take again. */
export function freePoolProxies(pool: PoolProxy[], mine: string[], country?: string): PoolProxy[] {
  return pool
    .filter((p) => p.check?.ok === true && p.used_by.every((id) => mine.includes(id)))
    .filter((p) => !country || p.check?.country === country)
    .sort((a, b) => (a.check?.latency_ms ?? 1e9) - (b.check?.latency_ms ?? 1e9));
}

/** The same proxy however it was written, as the core decides it: no scheme means http, and the scheme's case doesn't
 *  matter. */
export function sameProxyAddress(a: string, b: string): boolean {
  const norm = (s: string): string => {
    const t = s.trim();
    const i = t.indexOf("://");
    return i >= 0 ? t.slice(0, i).toLowerCase() + t.slice(i) : t === "" ? "" : "http://" + t;
  };
  return a.trim() !== "" && norm(a) === norm(b);
}

/** A country's flag from its ISO code (two regional-indicator letters), or "" for none. */
export function countryFlag(code?: string | null): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...code.toUpperCase().split("").map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

export type ClearCategory = "history" | "cookies" | "cache" | "passwords" | "session" | "everything";
/** Swift `ClearCategory.allCases`. */
export const clearCategoryCases: ClearCategory[] = ["history", "cookies", "cache", "passwords", "session", "everything"];

export interface BulkSpec {
  count: number;
  name_prefix: string;
  proxies: string[];
  group_id?: string;
  template_id?: string;
  /** How many profiles get each engine, in order; the counts add up to `count`. None: the template's engine. */
  engines?: { engine: Engine; count: number }[];
}

// MARK: Profile templates

export interface ProfileTemplate {
  /** "" for one not saved yet. */
  id: string;
  name: string;
  fields: ProfileFields;
  /** The location builder's choices; null: profiles get no proxy. */
  location: GeoProxyConfig | null;
  warmup: { pack: string | null; days: number; upkeep: boolean } | null;
}

export interface FromTemplate {
  template_id: string;
  count: number;
  name_prefix: string;
  group_id?: string;
  /** Tested proxies, for a template with a location. */
  sessions: { address: string; check: ProxyCheck }[];
}

// MARK: Warm-up

export type WarmupState = "active" | "paused" | "done" | "stopped";
export function warmupStateLabel(s: WarmupState): string {
  switch (s) {
    case "active": return "Warming up";
    case "paused": return "Paused";
    case "done": return "Finished";
    case "stopped": return "Stopped";
  }
}

/** Swift `WarmupSession.State`. */
export type WarmupSessionState = "pending" | "running" | "done" | "missed" | "failed";
export function warmupSessionStateLabel(s: WarmupSessionState): string {
  switch (s) {
    case "pending": return "Planned";
    case "running": return "Running now";
    case "done": return "Done";
    case "missed": return "Skipped";
    case "failed": return "Didn't finish";
  }
}

export interface WarmupSession {
  at: string;
  minutes: number;
  day: number;
  state: WarmupSessionState;
  note?: string | null;
  /** One of the short sessions that keep the profile up after its build. */
  upkeep?: boolean;
}

export interface WarmupLogEntry {
  t: string;
  kind: string;
  url?: string | null;
  title?: string | null;
  detail?: string | null;
}

/** Who the profile is: its habits come from its seed, its tastes from its seed and the country it lives in. A
 *  warm-up planned before personas had tastes holds only the first two. */
export interface WarmupPersona {
  chronotype?: string | null;
  wpm?: number | null;
  max_sessions_per_day?: number | null;
  langs?: string[] | null;
  engine?: string | null;
  interests?: string[] | null;
  shops?: string[] | null;
  city?: string | null;
  upkeep_per_week?: number | null;
}

/** One of a persona pack's interests: what someone into it searches for, watches on YouTube and reads. */
export interface PersonaInterest {
  name: string;
  /** How much of their time it takes, 1 to 3. */
  weight: number;
  searches: string[];
  videos: string[];
  /** By host: "example.com". */
  sites: string[];
}

/** A persona pack: who a warmed-up profile is beyond where it lives. Made once (by Claude or by hand), kept as a
 *  template for any number of warm-ups. */
export interface Persona {
  /** "" for one not saved yet. */
  id: string;
  name: string;
  /** What the person asked Claude for. */
  brief: string;
  /** Who it is, in a sentence. */
  about: string;
  /** The language its searches are in. */
  lang: string;
  /** The share of a session that goes to its interests, 0.2 to 0.9. */
  focus: number;
  interests: PersonaInterest[];
  created_at?: string | null;
  updated_at?: string | null;
}

/** How much of each session a persona's interests take. */
export const personaFocus: { value: number; label: string; note: string }[] = [
  { value: 0.35, label: "Light", note: "About a third of each session; the rest is ordinary local browsing" },
  { value: 0.55, label: "Balanced", note: "About half of each session" },
  { value: 0.75, label: "Strong", note: "Most of each session" },
];

/** A site the profile keeps going back to. */
export interface WarmupHome {
  url: string;
  name?: string | null;
  topic?: string | null;
}

/** One of the things a profile needs before it is called warmed. `key`: days, span, sites, returns or searches. */
export interface WarmupGoal {
  key: string;
  has: number;
  needs: number;
}

/** The social sites warm-up can visit (runner/social.py), each signed in to by the person in the profile. */
export const SOCIAL_SITES: { key: string; name: string }[] = [
  { key: "gmail", name: "Gmail" },
  { key: "facebook", name: "Facebook" },
  { key: "instagram", name: "Instagram" },
  { key: "x", name: "X" },
  { key: "tiktok", name: "TikTok" },
  { key: "youtube", name: "YouTube" },
  { key: "linkedin", name: "LinkedIn" },
  { key: "reddit", name: "Reddit" },
  { key: "pinterest", name: "Pinterest" },
  { key: "threads", name: "Threads" },
];

export function socialName(key: string): string {
  return SOCIAL_SITES.find((s) => s.key === key)?.name ?? key;
}

/** How warm-up's visits to one social account have gone. `state`: how the latest found it; Gmail may also be
 * "disabled", and "retry" once the person asked to try a held Gmail again. */
export interface WarmupSocial {
  visits: number;
  minutes: number;
  last?: string | null;
  state: "ok" | "signed_out" | "check" | "disabled" | "retry" | string;
}

/** Gmail is held (not opened again) after a check that wants the person, or a disabled account, until they ask again. */
export function warmupGmailHeld(w: Warmup): boolean {
  const state = w.report.socials?.gmail?.state;
  return (w.socials ?? []).includes("gmail") && (state === "check" || state === "disabled");
}

/** What the sessions have built so far. */
export interface WarmupReport {
  days: string[];
  sites: Record<string, number>;
  returns: number;
  pages: number;
  sessions: number;
  searches: number;
  search_refused: number;
  refused: number;
  challenges: number;
  videos: number;
  cookies: string[];
  cookie_sites: number;
  warmed_at?: string | null;
  goals: WarmupGoal[];
  /** Said when the proxy's IP, not the warm-up, is what is failing. */
  warning?: string | null;
  /** Each social account it visits, by site. Missing in a warm-up from before social accounts. */
  socials?: Record<string, WarmupSocial>;
}

export interface Warmup {
  profile_id: string;
  state: WarmupState;
  /** The length of the build. */
  days: number;
  timezone: string;
  locale: string;
  country: string;
  ip?: string | null;
  /** Takes on a new exit IP in the profile's country and carries on, instead of pausing. */
  follow_ip: boolean;
  /** The new exit IP it is paused for: Resume takes it on. */
  new_ip?: string | null;
  persona: WarmupPersona;
  sessions: WarmupSession[];
  /** Carries on after the build with a few short sessions a week. */
  upkeep: boolean;
  homes: WarmupHome[];
  /** The social accounts it visits (SOCIAL_SITES keys). Missing in a warm-up from before social accounts. */
  socials?: string[];
  report: WarmupReport;
  log: WarmupLogEntry[];
  reason?: string | null;
  /** The persona pack it uses (a copy of the one chosen), if any. */
  pack?: Persona | null;
  /** The pack's sites that wouldn't open, and how often: one that failed twice is left out. */
  pack_failed?: Record<string, number> | null;
}
/** Still has sessions to run. */
export function warmupIsOpen(w: Warmup): boolean {
  return w.state === "active" || w.state === "paused";
}
/** The session that is running, or the next one planned. */
export function warmupNext(w: Warmup): WarmupSession | undefined {
  return w.sessions.find((s) => s.state === "pending" || s.state === "running");
}
/** The build is over and the warm-up is keeping the profile up. */
export function warmupInUpkeep(w: Warmup): boolean {
  return w.upkeep && !w.sessions.some((s) => s.upkeep !== true && (s.state === "pending" || s.state === "running"));
}
/** Where an open warm-up stands, in a word or two. */
export function warmupStanding(w: Warmup): string {
  if (w.state === "paused") return "Paused";
  if (warmupInUpkeep(w)) return "Upkeep";
  return `Day ${warmupNext(w)?.day ?? w.days} of ${w.days}`;
}

// MARK: Sync

/** Swift `SyncState.Follower`. */
export interface SyncFollower {
  id: string;
  active: boolean;
}
export interface SyncState {
  leader: string;
  followers: SyncFollower[];
}

// MARK: Runs and schedules

export type ItemStatus = "queued" | "starting" | "running" | "paused" | "ok" | "failed" | "stopped";
export function itemStatusLabel(s: ItemStatus): string {
  switch (s) {
    case "queued": return "Waiting";
    case "starting": return "Opening";
    case "running": return "Running";
    case "paused": return "Paused";
    case "ok": return "Done";
    case "failed": return "Failed";
    case "stopped": return "Stopped";
  }
}
export function itemStatusIsOver(s: ItemStatus): boolean {
  return s === "ok" || s === "failed" || s === "stopped";
}

export type RunStatus = "running" | "done" | "stopped" | "interrupted";

export interface RunError {
  message: string;
  step?: string | null;
}

export interface RunLogLine {
  at: string;
  level: string;
  message: string;
  step?: string | null;
}

export interface RunItem {
  profile_id: string;
  profile_name: string;
  status: ItemStatus;
  note?: string | null;
  rescue?: unknown;
  error?: RunError | null;
  started_at?: string | null;
  step?: string | null;
  steps_run: number;
  log: RunLogLine[];
  outputs?: JSONObject | null;
  screenshot?: string | null;
  traffic_bytes?: number;
  traffic_blocked?: number;
}

export interface Run {
  id: string;
  status: RunStatus;
  items: RunItem[];
}

/** What looking for a step's element in an open browser found. */
export interface ElementTest {
  found: boolean;
  matches?: number | null;
  hidden?: boolean | null;
  /** Which way of finding it worked, from 1, out of `ways`. */
  way?: number | null;
  ways?: number | null;
  title?: string | null;
  url?: string | null;
  reason?: string | null;
  /** Found (or looked for) by a picture: every place it matched as [x, y, w, h] in the window's CSS pixels, in reading
   *  order, which of them a run uses (from 1), and a small copy of the window (`shot`, JPEG) `view` wide. */
  picture?: boolean | null;
  boxes?: number[][] | null;
  chosen?: number | null;
  shot?: string | null;
  view?: number[] | null;
  message?: string | null;
}

/** Swift `ElementTest.Level`. */
export type ElementTestLevel = "good" | "caution" | "bad";

/** Swift `test.verdict`: the result in a sentence or two, and how good the news is. */
export function elementTestVerdict(t: ElementTest): { text: string; level: ElementTestLevel } {
  if (!t.found) {
    switch (t.reason) {
      case "variable": return { text: "This element uses a variable, which has a value only while the flow runs.", level: "caution" };
      case "no_page": return { text: "That browser has no page open.", level: "bad" };
      case "empty": return { text: "Say how to find the element first.", level: "caution" };
      case "picture": return { text: t.message ?? "The picture can't be used.", level: "bad" };
      case "nth": {
        const m = t.matches ?? 0;
        return { text: `Only ${m} ${t.matches === 1 ? "place looks" : "places look"} like the picture, but number ${t.chosen ?? 1} is chosen. Choose one below.`, level: "bad" };
      }
      default: {
        const page = [t.title, t.url].find((x): x is string => typeof x === "string" && x !== "") ?? "the page in front";
        const chars = Array.from(page);
        return { text: `Not found on ${chars.length > 60 ? chars.slice(0, 57).join("") + "…" : page}.`, level: "bad" };
      }
    }
  }
  const n = t.matches ?? 1, first = t.way ?? 1;
  if (t.picture === true) {
    let text = n === 1 ? "Found by its picture. It is outlined in the browser for a few seconds."
      : `${n} places look like the picture; a run uses number ${t.chosen ?? 1}, outlined in the browser. Click another below to use it instead.`;
    if (first > 1) text += " The ways before it found nothing.";
    return { text, level: n > 1 || first > 1 ? "caution" : "good" };
  }
  let text = t.hidden === true ? "It is in the page, but it isn't showing right now."
    : n === 1 ? "Found. It is outlined in the browser for a few seconds."
    : `${n} elements match, and a run uses the first. That one is outlined in the browser.`;
  if (first > 1) text += ` Way ${first} of finding it worked; ${first === 2 ? "the first found" : "the ones before it found"} nothing.`;
  return { text, level: t.hidden === true || n > 1 || first > 1 ? "caution" : "good" };
}

/** Something to tell the person about a run while they are elsewhere. */
export interface RunNews {
  id: string;
  title: string;
  body: string;
}

/** Works out the news from one look at the runs to the next: a run seen in progress that has since ended by itself,
 *  and a profile's part of a run that has stopped for the person (a bot check, or a Pause step with a message).
 *  A run the person stopped, a pause they pressed, and runs that had ended before the first look are not news. */
export class RunWatch {
  private running = new Set<string>();
  private told = new Set<string>(); // ended runs and waiting parts already reported

  news(runs: RunSummary[]): RunNews[] {
    const out: RunNews[] = [];
    for (const run of runs) {
      const name = run.flow_name ? run.flow_name : "A flow";
      if (run.status === "running") {
        if (!this.told.has(run.id)) this.running.add(run.id);
        for (const item of run.items) {
          const key = `${run.id}:${item.profile_id}`, note = item.note ?? "";
          if (item.status === "paused" && (item.rescue || note.startsWith("A bot check") || note.startsWith("Paused: "))) {
            if (!this.told.has(key)) {
              this.told.add(key);
              const rescue = parseRescue(item.rescue ?? note);
              const said = rescue ? `${rescue.why || "a sign-up is stuck"}${rescue.suggestion ? ` The AI suggests: ${rescue.suggestion}` : ""}` : note;
              out.push({ id: key, title: `${name} is waiting for you`, body: `${item.profile_name}: ${said}` });
            }
          } else {
            this.told.delete(key);
          }
        }
      } else if (this.running.delete(run.id) && run.status === "done" && !this.told.has(run.id)) {
        this.told.add(run.id);
        const failed = run.items.filter((i) => i.status === "failed"), done = run.items.filter((i) => i.status === "ok").length;
        if (failed.length === 0) {
          // Phones and cloud browsers are named as what they are, and one that was stopped doesn't count as done.
          const kinds = runTargets(run.items);
          const body = run.items.length === 1
            ? `${run.items[0].profile_name}: ${done === 1 ? "done" : "stopped"}.`
            : done < run.items.length ? `${done} of ${run.items.length} done.` : kinds.includes(" and ") ? `All done: ${kinds}.` : `All ${kinds} done.`;
          out.push({ id: run.id, title: `${name} finished`, body });
        } else {
          const first = `${failed[0].profile_name}: ${failed[0].error ?? "it failed."}`;
          out.push({
            id: run.id,
            title: `${name} finished with ${failed.length === 1 ? "a failure" : `${failed.length} failures`}`,
            body: run.items.length === 1 ? first : `${done} of ${run.items.length} done. ${first}`,
          });
        }
      }
    }
    return out;
  }
}

/** Swift `RunSummary.Item`. */
export interface RunSummaryItem {
  profile_id: string;
  profile_name: string;
  status: ItemStatus;
  note?: string | null;
  rescue?: unknown;
  error?: string | null;
  traffic_bytes?: number;
  traffic_blocked?: number;
}

export interface ProfileTraffic {
  bytes: number;
  blocked: number;
  updated_at?: string;
}

export interface FlowVersionSummary {
  id: string;
  flow_id: string;
  saved_at: string;
  name: string;
  steps_count: number;
  vars_count: number;
}

export interface TrashedFlowSummary {
  id: string;
  name: string;
  deleted_at: string;
  steps_count: number;
  vars_count: number;
  schedules_count: number;
  kind?: string | null;
}

export interface RunSummary {
  id: string;
  flow_name?: string | null;
  trigger: string;
  started_at: string;
  status: RunStatus;
  items: RunSummaryItem[];
}

/** When a schedule starts its flow (Swift `enum Rule`; this is also its shape on the wire). `days` are 0 (Monday) to
 *  6; none means every day. */
export type Rule =
  | { kind: "once"; at: string }
  | { kind: "every"; minutes: number }
  | { kind: "daily"; time: string; days: number[] };

export function decodeRule(raw: unknown): Rule {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (r.kind === "once") return { kind: "once", at: String(r.at ?? "") };
  if (r.kind === "every") return { kind: "every", minutes: Number(r.minutes ?? 0) };
  return { kind: "daily", time: String(r.time ?? ""), days: Array.isArray(r.days) ? (r.days as number[]) : [] };
}

export interface Schedule {
  id: string;
  /** The flow it runs; empty when it starts a run plan. */
  flow_id: string;
  /** The run plan it starts instead of a flow: its profiles come from the plan. */
  plan_id?: string | null;
  profile_ids: string[];
  /** Mobilerun phones it runs on too, by their Mobilerun ids. */
  phone_ids: string[];
  rule: Rule;
  enabled: boolean;
  concurrency: number;
  last_run?: string | null;
  next?: string | null;
  note?: string | null;
  /** Each time starts at a random moment up to this many minutes after the rule's time. */
  spread_minutes: number;
  /** A time that came while Masq was closed: run it as soon as Masq can, or skip it. */
  missed: "run" | "skip";
}

/** Swift `Schedule(flowId:)`. */
export function newSchedule(flowId: string): Schedule {
  return { id: "", flow_id: flowId, profile_ids: [], phone_ids: [], rule: { kind: "daily", time: "09:00", days: [] }, enabled: true, concurrency: 3, spread_minutes: 0, missed: "run" };
}

// MARK: Run plans

export type GroupMode = "waves" | "rolling";

/** How a stage takes its profiles: so many at once, with a wait (seconds, a random time in the range) between. */
export interface Groups {
  mode: GroupMode;
  size: number;
  gap_min: number;
  gap_max: number;
}

/** Which profiles a stage runs on: its own, or those of the stage before (all, the ones that passed, or that failed). */
export type StageWho = "chosen" | "same" | "passed" | "failed";

export interface Stage {
  flow_id: string;
  who: StageWho;
  profile_ids: string[];
  groups: Groups;
  /** Seconds to wait after this stage, before the next: a random time in the range. */
  after_min: number;
  after_max: number;
  /** "stop": the plan ends after this stage if any profile failed it. */
  on_fail: "go_on" | "stop";
}

export interface Plan {
  id: string;
  name: string;
  stages: Stage[];
}

export interface StageRun {
  flow_id: string;
  flow_name: string;
  /** waiting, running, done, skipped, stopped or failed. */
  status: string;
  run_id?: string | null;
  ids: string[];
  passed: string[];
  failed: string[];
  note?: string | null;
}

export interface PlanRun {
  id: string;
  plan_id: string;
  plan_name: string;
  trigger: string;
  schedule_id?: string | null;
  started_at: string;
  ended_at?: string | null;
  /** running, done, stopped, failed or interrupted. */
  status: string;
  stage: number;
  stages: StageRun[];
  waiting_until?: string | null;
  note?: string | null;
}

export function newStage(first: boolean): Stage {
  return { flow_id: "", who: first ? "chosen" : "passed", profile_ids: [], groups: { mode: "waves", size: 3, gap_min: 0, gap_max: 0 }, after_min: 0, after_max: 0, on_fail: "go_on" };
}

/** The first stage has no stage before it, so it runs on profiles of its own: those of the stage that was first. */
function withFirstChosen(stages: Stage[], wasFirst: Stage): Stage[] {
  if (stages.length === 0 || stages[0].who === "chosen") return stages;
  return [{ ...stages[0], who: "chosen", profile_ids: wasFirst.profile_ids }, ...stages.slice(1)];
}

/** A plan's stages with stage `i` moved up (-1) or down (1). */
export function moveStage(stages: Stage[], i: number, by: number): Stage[] {
  const out = [...stages];
  const [s] = out.splice(i, 1);
  out.splice(i + by, 0, s);
  return withFirstChosen(out, stages[0]);
}

/** A plan's stages without stage `i`. */
export function removeStage(stages: Stage[], i: number): Stage[] {
  return withFirstChosen(stages.filter((_, k) => k !== i), stages[0]);
}

export function newPlan(): Plan {
  return { id: "", name: "", stages: [newStage(true)] };
}

export function decodePlan(raw: unknown): Plan {
  const p = (raw ?? {}) as Partial<Plan>;
  return {
    id: String(p.id ?? ""),
    name: String(p.name ?? ""),
    stages: (p.stages ?? []).map((s, i) => {
      const d = newStage(i === 0);
      return { ...d, ...s, profile_ids: s.profile_ids ?? [], groups: { ...d.groups, ...(s.groups ?? {}) } };
    }),
  };
}

export function decodePlanRun(raw: unknown): PlanRun {
  const r = raw as PlanRun;
  return { ...r, stages: (r.stages ?? []).map((s) => ({ ...s, ids: s.ids ?? [], passed: s.passed ?? [], failed: s.failed ?? [] })) };
}

/** A wait in seconds as people say it: "2 min", "1 h 30 min", "45 s". */
export function waitText(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
  const all = Math.round(s / 60), h = Math.floor(all / 60), m = all % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** A wait between two times: "no wait", "5 min", "5 to 10 min". */
export function rangeText(min: number, max: number): string {
  if (max <= 0) return "no wait";
  if (min === max) return waitText(min);
  if (Math.min(min, max) <= 0) return `up to ${waitText(Math.max(min, max))}`;
  return `${waitText(Math.min(min, max))} to ${waitText(Math.max(min, max))}`;
}

/** What a stage's groups do: "3 at a time, 5 to 10 min between groups". */
export function groupsText(g: Groups): string {
  const at = g.mode === "waves" ? `${g.size} at a time` : `${g.size} going at once`;
  const between = g.gap_max <= 0 ? "" : g.mode === "waves" ? `, ${rangeText(g.gap_min, g.gap_max)} between groups` : `, ${rangeText(g.gap_min, g.gap_max)} before each next one`;
  return at + between;
}

export function whoText(s: Stage): string {
  switch (s.who) {
    case "chosen":
      return s.profile_ids.length === 1 ? "1 profile" : `${s.profile_ids.length} profiles`;
    case "same":
      return "the same profiles as the stage before";
    case "passed":
      return "the profiles that passed the stage before";
    case "failed":
      return "the profiles that failed the stage before";
  }
}

/** A new schedule that starts run plan `planId`. */
export function newPlanSchedule(planId: string): Schedule {
  return { ...newSchedule(""), plan_id: planId };
}

export function decodeSchedule(raw: unknown): Schedule {
  const s = raw as Schedule;
  return {
    ...s,
    flow_id: s.flow_id ?? "",
    profile_ids: s.profile_ids ?? [],
    phone_ids: s.phone_ids ?? [],
    rule: decodeRule(s.rule),
    spread_minutes: Number(s.spread_minutes ?? 0),
    missed: s.missed === "skip" ? "skip" : "run",
  };
}

/** When a schedule runs, with its spread: "Every day between 09:00 and 11:00", "Every 60 to 90 minutes". */
export function scheduleWhen(s: Schedule, ruleText: (r: Rule) => string): string {
  const spread = s.spread_minutes;
  if (spread <= 0) return ruleText(s.rule);
  const r = s.rule;
  if (r.kind === "every") return `Every ${r.minutes} to ${r.minutes + spread} minutes`;
  if (r.kind === "daily") {
    const [h, m] = r.time.split(":").map((x) => parseInt(x, 10));
    const end = (Number.isNaN(h) ? 9 : h) * 60 + (Number.isNaN(m) ? 0 : m) + spread;
    const p = (n: number) => String(n).padStart(2, "0");
    const later = Math.floor(end / (24 * 60));
    const until = `${p(Math.floor(end / 60) % 24)}:${p(end % 60)}${later === 0 ? "" : later === 1 ? " the next day" : ` ${later} days later`}`;
    return ruleText(r).replace(/ at (\S+)$/, ` between $1 and ${until}`);
  }
  return `${ruleText(r)}, or up to ${spread} minutes later`;
}

/** What a schedule runs in: "2 profiles", "1 phone", "2 profiles and 1 phone". */
export function scheduleTargets(s: Schedule): string {
  if (s.plan_id) return "the plan's profiles";
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts = [s.profile_ids.length > 0 ? n(s.profile_ids.length, "profile", "profiles") : "", s.phone_ids.length > 0 ? n(s.phone_ids.length, "phone", "phones") : ""];
  return parts.filter((x) => x !== "").join(" and ") || "nothing";
}

/** What a run ran in, by its items' ids ("phone:…" a phone, "cloud:…" a cloud browser, else a profile):
 *  "3 profiles", "1 phone", "2 profiles and 1 cloud browser". */
export function runTargets(items: { profile_id: string }[]): string {
  const phones = items.filter((i) => i.profile_id.startsWith("phone:")).length;
  const clouds = items.filter((i) => i.profile_id.startsWith("cloud:")).length;
  const profiles = items.length - phones - clouds;
  const n = (k: number, one: string, many: string) => (k > 0 ? `${k} ${k === 1 ? one : many}` : "");
  const parts = [n(profiles, "profile", "profiles"), n(phones, "phone", "phones"), n(clouds, "cloud browser", "cloud browsers")].filter((x) => x !== "");
  if (parts.length === 0) return "0 profiles";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Swift `FlowEvent.Body`. */
export interface FlowEventBody {
  t: string;
  step?: string;
  status?: string;
  /** What went wrong: a step's message, or for a whole run (`done`) its error's message (the runner sends that one as
   *  an object with a type, a message and a step). */
  error?: string;
  level?: string;
  message?: string;
  reason?: string;
  changed?: JSONObject;
}

/** One thing a running flow reported, for one profile of one run. */
export interface FlowEvent {
  run: string;
  profile: string;
  event: FlowEventBody;
}

export function decodeFlowEvent(raw: unknown): FlowEvent {
  const r = raw as Record<string, unknown>;
  const e = r?.event as Record<string, unknown> | undefined;
  if (!e || typeof e.t !== "string" || typeof r.run !== "string" || typeof r.profile !== "string") throw new Error("Not a flow event.");
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const body: FlowEventBody = { t: e.t };
  const step = str(e.step), status = str(e.status), level = str(e.level), message = str(e.message), reason = str(e.reason);
  const error = str(e.error) ?? asString(member(e.error as JSONValue, "message"));
  if (step !== undefined) body.step = step;
  if (status !== undefined) body.status = status;
  if (error !== undefined) body.error = error;
  if (level !== undefined) body.level = level;
  if (message !== undefined) body.message = message;
  if (reason !== undefined) body.reason = reason;
  if (isJSONObject(e.changed)) body.changed = e.changed;
  return { run: r.run, profile: r.profile, event: body };
}

/** Swift `RecordedEdit.Body`. */
export interface RecordedEditBody {
  op: string;
  step?: Step;
  id?: string;
  p?: JSONObject;
  var?: FlowVar;
}

/** One edit the recorder made to the steps being recorded. */
export interface RecordedEdit {
  profile: string;
  event: RecordedEditBody;
}

export function decodeRecordedEdit(raw: unknown): RecordedEdit {
  const r = raw as Record<string, unknown>;
  const e = r?.event as Record<string, unknown> | undefined;
  if (!e || typeof e.op !== "string" || typeof r.profile !== "string") throw new Error("Not a recorded edit.");
  const body: RecordedEditBody = { op: e.op };
  if (e.step !== undefined && e.step !== null) body.step = decodeStep(e.step);
  if (typeof e.id === "string") body.id = e.id;
  if (isJSONObject(e.p)) body.p = e.p;
  if (isJSONObject(e.var)) {
    const v = e.var as unknown as FlowVar;
    body.var = { name: v.name, type: v.type };
    if (v.default !== undefined && v.default !== null) body.var.default = v.default;
  }
  return { profile: r.profile, event: body };
}

export type OnBusy = "wait" | "pause_warmup" | "fail";

export type PreflightStatus = "ok" | "warn" | "fail" | "skip";

export interface PreflightItem {
  kind: string;
  target_id?: string | null;
  target_name?: string | null;
  status: PreflightStatus;
  summary: string;
  detail?: string | null;
  step?: string | null;
  busy_with?: string | null;
  is_warmup?: boolean;
  blocking?: boolean;
}

export interface PreflightReport {
  ok: boolean;
  has_warnings: boolean;
  checked_at: string;
  on_busy: OnBusy;
  proxy_recovery: boolean;
  profiles: PreflightItem[];
  proxies: PreflightItem[];
  ai: PreflightItem[];
  urls: PreflightItem[];
}

export interface StepHealth {
  step_id: string;
  label: string;
  step_type: string;
  failures: number;
  retries: number;
  backup_warnings: number;
  about_to_break: boolean;
  last_failed_at?: string | null;
  last_error?: string | null;
  last_backup_at?: string | null;
  last_backup_message?: string | null;
}

export interface RecentOutcome {
  run_id: string;
  profile_id: string;
  profile_name: string;
  status: string;
  at?: string | null;
  step?: string | null;
  error?: string | null;
}

export interface FlowHealth {
  flow_id: string;
  flow_name: string;
  total_runs: number;
  total_items: number;
  passed_items: number;
  failed_items: number;
  stopped_items: number;
  pass_rate?: number | null;
  top_failing_step?: StepHealth | null;
  fragile_steps: StepHealth[];
  unattributed_backup_warnings: number;
  last_unattributed_backup_at?: string | null;
  last_unattributed_backup_message?: string | null;
  steps: StepHealth[];
  recent: RecentOutcome[];
  last_run_at?: string | null;
}

export interface RunRequest {
  flow: Flow;
  profile_ids: string[];
  /** Mobilerun phones to run it on too (their Mobilerun ids). */
  phone_ids: string[];
  /** Clearcote cloud browsers to run it on too (their Clearcote ids), each running already. */
  cloud_ids: string[];
  concurrency: number;
  from_step?: string;
  mode?: string;
  keep_open: boolean;
  /** Who started it: "ai" for the AI flow maker's test runs. */
  trigger?: string;
  /** Flows not saved yet that this one runs (sub-flows the AI made or changed). */
  extra_flows?: Flow[];
  on_busy?: OnBusy;
  proxy_recovery?: boolean;
}

/** Swift `RunRequest(flow:profileIds:concurrency:fromStep:stepMode:keepOpen:)`. */
export function runRequest(
  flow: Flow,
  profileIds: string[],
  concurrency: number,
  fromStep: string | undefined,
  stepMode: boolean,
  keepOpen: boolean,
  phoneIds: string[] = [],
  cloudIds: string[] = [],
  opts?: { onBusy?: OnBusy; proxyRecovery?: boolean },
): RunRequest {
  const r: RunRequest = { flow, profile_ids: profileIds, phone_ids: phoneIds, cloud_ids: cloudIds, concurrency, keep_open: keepOpen };
  if (fromStep !== undefined) r.from_step = fromStep;
  if (stepMode) r.mode = "step";
  if (opts?.onBusy !== undefined) r.on_busy = opts.onBusy;
  if (opts?.proxyRecovery !== undefined) r.proxy_recovery = opts.proxyRecovery;
  return r;
}

export interface FlowProblem {
  step?: string | null;
  message: string;
}

/** What one profile holds for a flow: its row on the Data tab, and values the flow stored on earlier runs. */
export interface ProfileFlowData {
  vars: JSONObject;
  store: JSONObject;
}

export const tagColors = ["#7c6cf6", "#5fb85f", "#d9a63a", "#d0624f", "#6aaed6", "#9b5de5", "#e08a3c", "#d3649b"];

