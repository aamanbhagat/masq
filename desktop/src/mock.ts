// A stand-in core with made-up data, so every screen can be drawn in a plain browser without the core (MasqShots's
// MockBackend and its data, app/Sources/MasqShots/main.swift). It keeps what it is told (a saved profile, a new
// flow, a started browser), so the screens can be used, not only looked at.
//
// `#screen=<name>` in the address sets up one of MasqShots's named screens once the app has loaded:
//   profiles                  the list (the default)
//   profiles-several          three rows ticked, sorted by name
//   profiles-narrow           a group, one row ticked
//   profiles-nomatch          a search that finds nothing
//   profiles-none             no profiles, groups or flows at all
//   profiles-sync             a sync running, and an error notice
//   profiles-google-checking  three profiles' Google sign-in being checked
//   profile-<tab>             a profile's settings on a tab: identity, network, hardware, behavior, compatibility,
//                             extensions, warmup, data
//   profile-hardware-firefox, profile-hardware-clearcote   a screen size the browser can't show / the seed decides
//   first-setup, first-setup-keys, first-setup-failed      the download screen
//   sheet-clear, sheet-bulk, sheet-group, sheet-group-new, sheet-warmup, sheet-proxy-one, sheet-proxy-several, sheet-sync
//   alert-delete, alert-delete-several, alert-reseed, alert-unsaved, alert-settings, alert-core-stopped
//   settings, settings-licenses, settings-browsers, settings-browsers-unsupported, settings-ai, settings-api, settings-backup, settings-unsaved
//   settings-telegram, settings-telegram-linked, settings-telegram-code
//   flow-ai-empty, flow-ai, flow-ai-question   the AI flow maker's chat: empty, at work (an approval waiting), asking
//   backup-all, backup-all-running, backup-all-locked, restore-all   backing up everything, restoring a whole Masq
//   restore-quitting, restore-undone   quitting during a restore; a restore undone at the start
//   flows                     the list of flows
//   flow-steps                a flow open on its steps
//   flow-step                 a step with a problem chosen, the flow edited
//   flow-condition, flow-call, flow-browse, flow-scroll, flow-loop     a step of each kind chosen
//   flow-running              a run being followed: step marks, the log, variables, a drag over the list
//   flow-variables, flow-data, flow-schedule, flow-runs              the flow's other tabs
//   flow-run, flow-record     the Run and Record sheets
//   flows-import, flow-variety                                       blocks that make runs differ
//   flow-random-1 … flow-random-7                                    counting, random values, lists
//   flow-scraper-1 … flow-scraper-3, flow-scraper-sheet              the Scraper action in a flow
//   flow-hold-1 … flow-hold-4                                        click and hold, a click on a place, a stop point
//   flow-recording, flow-recording-paused, flow-picture-big          recording (paused), a step's picture shown large
//   flow-picture-1 … flow-picture-5                                  pictures (4, 5: scrolling to look for one)
//   flow-blocks-1 … flow-blocks-4                                    named blocks
//   scrapers, scraper, scraper-runs, scrapers-none, scraper-pages
//   sheet-autostop, sheet-autostop-off   a phone's Auto-Stop sheet (Mobilerun's default; off, with its warning)
//   phone-recording, sheet-saverecording   recording on the phone page, and saving what was recorded
//   flow-record-phone, flow-recording-phone   the Record sheet with a phone, and the builder recording on one
//   flow-schedule-phones      the Schedule sheet with phones chosen
//   flow-run-cloud            the Run sheet with cloud browsers to choose
//   profile-warmup-new, profile-mobilerun-proxy, profile-check, profile-check-running
//   persona-new, persona-edit                 the persona editor over the warm-up sheet
//   logins, logins-none, logins-add, logins-edit                  a profile's saved logins
//   backup, backup-several, backup-running, restore   backing up profiles (and at work), restoring a backup
//   proxies, proxies-none, proxies-add, proxies-link, proxies-phone, proxies-phone-looking, proxies-phone-none,
//   proxies-mobilerun, proxies-mobilerun-nokey, proxies-mobilerun-new, proxy-sheet-pool
//   phones, phones-nokey, phone, phone-stopped, phone-own, phone-iphone, sheet-newphone, sheet-phonesameip,
//   sheet-phonenetwork
//   cloud, cloud-nokey, cloud-browser, cloud-control, cloud-ended, cloud-runs, cloud-run, cloud-run-waiting,
//   cloud-logins, sheet-newcloud, sheet-newrun, sheet-cloudlogin, sheet-cloudshare
//   accounts, accounts-none, accounts-rescue, accounts-signup, accounts-login, accounts-delete   the Accounts page
//   settings-signup, settings-ai-new, settings-ai-test   Settings → Sign up; a new Custom AI; an AI tested
//   details-signup            a profile's Sign-up details (Logins tab); details-signup-imap with an IMAP mailbox
//   flow-rescue               a run waiting on the AI's idea (Do it / I'll do it / Stop)
//   flow-accounts-1 … flow-accounts-6   the Accounts steps, each chosen
//   cleanup, cleanup-empty, cleanup-chosen, cleanup-ask       the Clean Up page
//   plans, plans-none, plans-new, plans-edit, schedules, schedule-new, schedule-plan   Run Plans and Schedules
//   flow-identity-proxy, flow-identity-seed, flow-identity-mobilerun, flow-identity-random   the identity steps
//   flow-ai-local, flow-ai-step, settings-captcha             the flow maker on a local AI, an Ask AI step, Settings → Captchas
import type { AppModel } from "./app/AppModel";
import type { Backend, CoreEvent } from "./backend";
import { Catalog } from "./kit/catalog";
import { isoString, proxyLabel } from "./kit/format";
import { newFlow, type Branch, type Flow, type Step } from "./kit/flowTree";
import { cloneJSON, type JSONObject, type JSONValue } from "./kit/json";
import {
  countryFlag, emptySignupDetails, newSchedule, sameProxyAddress, tagColors, type AccountItem, type AiConnection, type BulkSpec, type Engine, type Login, type LoginInput, type PoolProxy, type AppSettings, type TelegramState, type TelegramUser, type EngineInfo, type ExtensionInfo, type Group, type Profile, type ProfileFields, type ProfileFlowData, type Run,
  type RecordedEditBody, type RunSummary, type RuntimeInfo, type Schedule, type Plan, type PlanRun, type StatusInfo, type SyncState, type Warmup, type NewPhone, type ProfileTemplate, type FromTemplate, type Phone, type PhoneDetails, type PhoneLink, type PhoneWarmup, type MobilerunProxy, type Persona,
} from "./kit/models";
import { flowScraper, newScrapeField, newScraperFlow, setFlowScraper, stepScraperSpec, setStepScraperSpec } from "./kit/scraper";
import { StepPicture } from "./kit/picture";
import { BD_DEVICE_PRESETS, pickRandomBdDevice, type CloudLogin, type CloudRun, type CloudSession, type NewCloudBrowser, type NewCloudRun } from "./kit/cloud";
import { browserDialogs } from "./native";
import type { CleanupItem } from "./kit/cleanup";
import { openSettingsAt } from "./views/SettingsView";
import { personaScreen } from "./views/Personas";
import { emptyPersona } from "./kit/persona";
import { newConnection } from "./kit/aiConnections";

/** The screen the address asks for (`#screen=<name>`), or "profiles". */
export function hasScreenParam(): boolean {
  return /(?:^#|&)screen=([^&]+)/.test(location.hash);
}

export function screenName(): string {
  const m = /(?:^#|&)screen=([^&]+)/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : "profiles";
}

const ago = (seconds: number) => isoString(new Date(Date.now() - seconds * 1000));
const at = (seconds: number) => isoString(new Date(Date.now() + seconds * 1000));
/** The next time a daily rule ("HH:MM", on weekdays 0 = Monday … 6, or every day) comes round, here. */
function nextDaily(time: string, days: number[]): string {
  const [h, m] = time.split(":").map(Number);
  const now = new Date();
  for (let i = 0; i < 8; i++) {
    const c = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, m);
    if (c > now && (days.length === 0 || days.includes((c.getDay() + 6) % 7))) return isoString(c);
  }
  return at(86400);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Ollama on this computer in the demo: on until the switch turns it off. */
let mockOllamaOn = true;

// MARK: Profiles and the rest of the core's state

function profile(
  id: string,
  name: string,
  o: { engine?: ProfileFields["engine"]; group?: string; proxy?: string; tags?: [string, number][]; seed: number; launched?: string; notes?: string; ran?: [string, string] },
): Profile {
  return {
    id, user_data_dir: `/Users/you/Library/Application Support/Masq/profiles/${id}`, last_launched_at: o.launched ?? null,
    last_run_at: o.ran?.[1] ?? null, last_run_name: o.ran?.[0] ?? null,
    name, engine: o.engine ?? "cloak", group_id: o.group ?? null, fingerprint_seed: o.seed, proxy: o.proxy ?? "", timezone: "",
    locale: "", geoip: true, screen_w: 1512, screen_h: 982, gpu_mode: "auto", gpu_vendor: "", gpu_renderer: "", humanize: true,
    human_preset: "default", auto_launch: false, capture_preview: true, restore_tabs: true, allow_3p_cookies: true,
    transparent_proxy: false, portable_cookies: false, data_saver: false, passkeys: false, search_engine: "google",
    tags: (o.tags ?? []).map(([tag, c]) => ({ tag, color: tagColors[c] })), extension_paths: [], launch_args: [],
    start_urls: ["https://example.com"], notes: o.notes ?? "",
  };
}

function profiles(): Profile[] {
  return [
    profile("p1", "Shop A", { group: "g1", proxy: "socks5://user:pass@gate.example.net:1080", tags: [["Warmed", 1], ["VIP", 0]], seed: 48213, launched: ago(7200), notes: "Main storefront account.", ran: ["Warm-up", ago(7000)] }),
    profile("p2", "Shop B", { engine: "aliasmode-chromium", group: "g1", proxy: "http://user:pass@pr.example.com:7777", tags: [["New", 4]], seed: 71590, launched: ago(86400 * 3), ran: ["Check orders and reply to every new message", ago(86400 * 3)] }),
    profile("p3", "Research", { engine: "aliasmode-firefox", seed: 30377 }),
    profile("p4", "Client Northwind", { engine: "clearcote", group: "g2", proxy: "http://user:pass@res.example.org:8000", seed: 55210, launched: ago(600) }),
    profile("p5", "Client Contoso", { group: "g2", proxy: "socks5://user:pass@gate.example.net:1081", tags: [["Paused", 3]], seed: 19384, launched: ago(86400 * 9) }),
    profile("p6", "Scratch", { engine: "aliasmode-chromium", seed: 90215 }),
  ].map((p) => (p.id === "p5" ? { ...p, extension_paths: [libraryPath("ddkjiahejlhfcafbddmgiahcphecmpfh"), "/Users/you/Extensions/order-helper"] } : p))
    .map((p) => {
      if (p.id === "p1") return { ...p, signup: { ...emptySignupDetails(), first_name: "Maria", last_name: "Keller", birthday: "1991-04-17", username: "mariak" } };
      if (p.id === "p5") {
        return {
          ...p, signup: {
            ...emptySignupDetails(), first_name: "Dana", last_name: "Ortiz", birthday: "1987-09-02", mail: "imap" as const, address: "ops@contoso.example",
            imap_host: "imap.contoso.example", imap_user: "ops@contoso.example", imap_password: "app-password-demo",
          },
        };
      }
      return p;
    });
}

const libraryPath = (id: string) => `/Users/you/Library/Application Support/Masq/extensions/${id}`;

function extensionLibrary(): ExtensionInfo[] {
  return [
    { id: "nngceckbapebfimnlniiiahkandclblb", name: "Bitwarden Password Manager", version: "2026.11.0" },
    { id: "aapbdbdomjkkjkaonfhkkikfgjllcleb", name: "Google Translate", version: "2.0.18" },
    { id: "ddkjiahejlhfcafbddmgiahcphecmpfh", name: "uBlock Origin Lite", version: "2026.1127.1828", newer: "2026.1204.2038" },
  ].map((e) => ({ ...e, path: libraryPath(e.id) }));
}

type MockPoolProxy = Omit<PoolProxy, "used_by">;

function proxyPool(): MockPoolProxy[] {
  const ok = (ip: string, country: string, timezone: string, ms: number, secondsAgo = 1800) => ({ at: ago(secondsAgo), ok: true, ip, country, timezone, latency_ms: ms });
  const pasted: Omit<MockPoolProxy, "name" | "mobilerun_id">[] = [
    { id: "x1", address: "socks5://user:pass@gate.example.net:1080", change_url: "", created_at: ago(86400 * 20), check: ok("203.0.113.24", "US", "America/Chicago", 412) },
    { id: "x2", address: "socks5://user:pass@gate.example.net:1081", change_url: "", created_at: ago(86400 * 20), check: ok("203.0.113.77", "US", "America/New_York", 388) },
    { id: "x3", address: "http://user:pass@pr.example.com:7777", change_url: "", created_at: ago(86400 * 12), check: ok("198.51.100.14", "GR", "Europe/Athens", 640) },
    { id: "x4", address: "http://user:pass@mobile.example.io:9000", change_url: "https://mobile.example.io/api/rotate?key=demo", created_at: ago(86400 * 6), check: ok("192.0.2.140", "DE", "Europe/Berlin", 1350, 600) },
    { id: "x8", address: "socks5://user:pass@192.168.43.1:1080", change_url: "", phone: { serial: "R58M12345XY", model: "SM G973F", way: "airplane" }, created_at: ago(86400 * 2), check: ok("100.64.12.9", "GR", "Europe/Athens", 820) },
    { id: "x5", address: "socks5://user:pass@gr-res.example.org:1080", change_url: "", created_at: ago(86400 * 6), check: ok("198.51.100.92", "GR", "Europe/Athens", 702) },
    { id: "x6", address: "socks5://user:pass@gr-res.example.org:1081", change_url: "", created_at: ago(86400 * 6), check: { at: ago(900), ok: false, error: "The proxy at gr-res.example.org:1081 didn't answer within 5 s." } },
    { id: "x7", address: "http://user:pass@uk.example.net:3128", change_url: "", created_at: ago(300), check: null },
  ];
  return [
    ...pasted.map((x) => ({ ...x, name: "", mobilerun_id: "" })),
    { id: "x9", address: "socks5://u_35f05bb26103ded3:demo@connect.mobilerun.ai:11080", change_url: "", created_at: ago(120), check: ok("106.51.218.98", "IN", "Asia/Kolkata", 820, 60),
      name: "🇮🇳 India · Residential · 1d639ab6", mobilerun_id: "1d639ab6-8420-4832-89d7-9f91dc2eab26" },
  ];
}

/** Proxies on a Mobilerun account (Mobilerun Connect). */
function mobilerunProxies(): MobilerunProxy[] {
  const p = (id: string, country: string, kind: string, status: string, user: string, name: string): MobilerunProxy =>
    ({ id, name, country, kind, status, host: "connect.mobilerun.ai", port: 11080, username: user, payment_url: null, pool_id: null });
  return [
    p("1d639ab6-8420-4832-89d7-9f91dc2eab26", "in", "residential", "active", "u_35f05bb26103ded3", "🇮🇳 India · Residential · 1d639ab6"),
    p("6aeb3e72-28e5-4314-b29c-62de930640e4", "us", "residential", "active", "u_13051f3276bb0626", "🇺🇸 United States · Residential · 6aeb3e72"),
    p("71ffdca3-3931-4d24-823b-d76f832cb09a", "co", "residential", "active", "u_8bf21527607f948c", "🇨🇴 Colombia · Residential · 71ffdca3"),
    p("a0d1e2f3-0000-4000-8000-00000000ae01", "ae", "dedicated_residential", "pending_payment", "u_ae0000000000demo", "🇦🇪 United Arab Emirates · Dedicated · a0d1e2f3"),
    p("b0d1e2f3-0000-4000-8000-000000000002", "in", "residential", "ended", "u_ended00000000000", "🇮🇳 India · Residential · b0d1e2f3"),
  ];
}

/** Cloud phones on a Mobilerun account. The live screen needs Mobilerun itself, so here it never connects. */
function phones(): Phone[] {
  const phone = (id: string, name: string, state: string, secondsAgo: number, platform = "android"): Phone => ({
    id, name, state, state_message: "", platform, device_type: platform === "ios" ? "ios_phone" : "android_cloud_phone",
    stream_url: `wss://api.mobilerun.ai/v1/devices/${id}/stream`, created_at: ago(secondsAgo), terminates_at: null,
  });
  // Time left: Shop A stops after 30 unused minutes (used 8 minutes ago); Contoso stopped that way; the iPhone is
  // deleted in 4 minutes (as a phone on a time-limited plan is).
  return [
    { ...phone("7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61", "Shop A phone", "ready", 3600 * 5), idle_timeout_minutes: 30, last_activity_at: ago(8 * 60), idle_timeout_source: "default" },
    { ...phone("2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19", "Client Contoso", "stopped", 86400 * 4), idle_timeout_minutes: 30, stop_reason: "IDLE_TIMEOUT", idle_timeout_source: "default" },
    phone("9f8e7d6c-1a2b-4c3d-8e9f-0a1b2c3d4e5f", "", "creating", 40),
    { ...phone("4d3c2b1a-9e8f-4a7b-8c6d-5e4f3a2b1c0d", "App review iPhone", "ready", 1800, "ios"), terminates_at: at(4 * 60 - 10) },
  ];
}

/** Cloud browsers on a Clearcote account: one running and held by Masq, one starting, two ended. */
function cloudSessions(): CloudSession[] {
  return [
    { id: "bs_7Qm2kX9aLp", status: "running", note: "Shop A checkout", country: "de", city: "Munich", state: "Bavaria", createdAt: ago(42 * 60),
      usage: { bytes: 184_300_000 }, costEur: 0.1843, keepAlive: false, masq_held: "connected", record: true,
      recording: { status: "recording", bytes: null, durationSec: null, expiresAt: null },
      traffic: [{ host: "shop.example.com", bytes: 96_000_000 }, { host: "cdn.example.net", bytes: 61_200_000 }, { host: "fonts.gstatic.com", bytes: 9_800_000 },
        { host: "www.google-analytics.com", bytes: 4_100_000 }] },
    { id: "bs_3Hn8pW1cTe", status: "queued", note: "Price check US", country: "us", createdAt: ago(5), masq_held: "connecting" },
    { id: "bs_9Lk4vB2dQr", status: "ended", note: "Login warm-up", country: "gb", city: "London", createdAt: ago(86400 + 3600), endedAt: ago(86400),
      usage: { bytes: 512_000_000 }, costEur: 0.512, reason: "client_disconnected",
      recording: { status: "ready", bytes: 48_000_000, durationSec: 3480, expiresAt: at(86400 * 13) } },
    { id: "bs_1Zx7yU5eWs", status: "ended", createdAt: ago(86400 * 3), endedAt: ago(86400 * 3 - 600), usage: { bytes: 12_400_000 }, costEur: 0.0124, reason: "idle" },
  ];
}

function cloudLogins(): CloudLogin[] {
  return [
    { name: "shop-a", cookies: 214, domains: ["shop.example.com", "accounts.example.com", "pay.example.com", "cdn.example.net"], bytes: 48_000, updatedAt: ago(3600 * 6) },
    { name: "contoso-admin", cookies: 37, domains: ["admin.contoso.example"], bytes: 9_200, updatedAt: ago(86400 * 2) },
  ];
}

function cloudRuns(): CloudRun[] {
  return [
    { id: "run_8Dq2", status: "succeeded", task: "Open shop.example.com, search for “trail shoes” and bring back the first 5 products with name, price and rating",
      createdAt: ago(3600 * 2), usage: { costEur: 0.031 },
      result: { status: "done", output: { items: [
        { name: "Ridge Runner 2", price: 129.0, rating: 4.6 }, { name: "Pathfinder GTX", price: 149.5, rating: 4.4 }, { name: "Summit Lite", price: 99.0, rating: 4.1 },
        { name: "Canyon Trail", price: 112.0, rating: 4.3 }, { name: "Alpine Grip", price: 139.0, rating: 4.7 }] },
        steps: [{ summary: "Opened shop.example.com", url: "https://shop.example.com/" }, { summary: "Typed “trail shoes” in the search box" },
          { summary: "Read the first five results", url: "https://shop.example.com/search?q=trail+shoes" }] } },
    { id: "run_5Kp7", status: "waiting_for_human", task: "Sign in as {{user}} with {{password}} and read the plan on the Billing page", createdAt: ago(240),
      handoff: { state: "waiting", reason: "The site asks for a code sent by text message.", liveUrl: "https://www.clearcotelabs.com/live/bs_5Kp7#t=demo" },
      browserId: "bs_7Qm2kX9aLp" },
    { id: "run_2Fz9", status: "failed", task: "Read the order status of order 10442", createdAt: ago(86400), result: { status: "blocked", outputError: "The site showed an access-denied page." } },
  ];
}

/** A cloud browser's screen, drawn here (Clearcote sends JPEG pictures; a PNG decodes the same way). */
async function fakeScreen(url: string, frame: number): Promise<string> {
  const c = new OffscreenCanvas(1280, 800);
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 1280, 800);
  g.fillStyle = "#1f2937";
  g.fillRect(0, 0, 1280, 64);
  g.fillStyle = "#ffffff";
  g.font = "600 22px system-ui";
  g.fillText("Example Shop", 32, 40);
  g.fillStyle = "#111827";
  g.font = "600 34px system-ui";
  g.fillText("Trail shoes for every path", 32, 140);
  g.font = "16px system-ui";
  g.fillStyle = "#6b7280";
  g.fillText(url, 32, 172);
  for (let i = 0; i < 4; i++) {
    g.fillStyle = ["#e0e7ff", "#fde68a", "#bbf7d0", "#fecaca"][i];
    g.fillRect(32 + i * 305, 220, 285, 220);
    g.fillStyle = "#111827";
    g.font = "500 18px system-ui";
    g.fillText(["Ridge Runner 2", "Pathfinder GTX", "Summit Lite", "Canyon Trail"][i], 32 + i * 305, 470);
    g.fillStyle = "#4b5563";
    g.fillText(["€129.00", "€149.50", "€99.00", "€112.00"][i], 32 + i * 305, 496);
  }
  g.fillStyle = "#4f5bea";
  g.beginPath();
  g.arc(640 + Math.sin(frame / 3) * 200, 640, 10, 0, Math.PI * 2);
  g.fill();
  const blob = await c.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function statuses(): Record<string, StatusInfo> {
  return {
    p1: { id: "p1", status: "running", cdp_ws: "ws://127.0.0.1:52144/devtools/browser/0d6b8e0e-7a9c-4a50-9a55-1d2f3c4b5a69", error: null, license_key: "cb_demo…a1b2", progress: null },
    p4: { id: "p4", status: "starting", cdp_ws: null, error: null, license_key: "cc_lic_…9xk2", progress: "Checking the proxy…" },
    p5: { id: "p5", status: "error", cdp_ws: null, error: "The proxy didn't connect: the exit node went offline (session ended).", license_key: null, progress: null },
  };
}

const runtimeInfo: RuntimeInfo = {
  wrapper_version: "0.9.4", binary_version: "146.0.7680.80", license_plan: "pro", license_valid: true,
  licenses: [{ plan: "pro", valid: true }, { plan: "pro", valid: true }, { plan: null, valid: false }],
  clearcote_licenses: [{ plan: "free", valid: true, used: 1, limit: 1 }],
};

function settings(): AppSettings {
  return {
    license_keys: ["cb_demo0000000000000000a1b2", "cb_demo0000000000000000c3d4", "cb_demo0000000000000000e5f6"], release_channel: "stable",
    clearcote_keys: ["cc_lic_demo00000000000009xk2"], python_path: "python3", api_enabled: true, api_port: 35100,
    api_token: "demo-token-7f3a9c1e5b2d4f6a8c0e",
    mcp_port: 35101, mcp_token: "demo-mcp-9a4b7c2d1e8f0a3b5c6d", mcp_read_only: false,
    mcp_tunnel_mode: "quick", mcp_tunnel_name: "", mcp_tunnel_hostname: "", mcp_tunnel_token: "",
    global_vars: { site: "https://shop.example.com", team: "growth" },
    mobilerun_keys: ["dr_sk_demo000000000000000000m7q2"], mobilerun_key: "dr_sk_demo000000000000000000m7q2", clearcote_api_key: "cc_live_demo0000000000000000k4v8",
    brightdata_username: "", brightdata_password: "", brightdata_host: "",
    rustproxy_worker_url: "", rustproxy_api_key: "",
    claude_api_key: "", ai_model: "claude-opus-5-5", ai_effort: "high", ai_budget: 5, ai_ask_first: true,
    telegram_enabled: false, telegram_token: "", telegram_notify: true,
    captcha_provider: "2captcha", captcha_key: "demo0000000000000000000000c4p7", captcha_max_paid: 10, captcha_share_proxy: false, captcha_auto: true,
    ai_connections: [
      {
        id: "c_3fa91b20", provider: "gemini", name: "Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", style: "openai",
        key: "AIzaSyDemo000000000000000000000000k9", model: "gemini-flash-latest", headers: {}, price_in: 0.3, price_out: 2.5, json_mode: "schema", vision: true,
        tested_at: ago(3 * 86400),
      },
      {
        id: "c_8d02e7aa", provider: "ollama", name: "Ollama", base_url: "http://localhost:11434/v1", style: "openai", key: "", model: "qwen3.5:9b-16k",
        headers: {}, price_in: 0, price_out: 0, json_mode: "", vision: false, tested_at: "",
      },
    ],
    ai_jobs: { signup: "c_3fa91b20", ask: "", persona: "", flow: "" },
    ai_backup: ["c_8d02e7aa"],
    clear_cache_on_close: false,
    signup: {
      rescue: "auto", max_rescues: 8, rescue_budget: 0.2, never_send_mail: false, google_button: true, browse_first: true, mail_wait: 300,
      extra_words: { create: ["Get started free"], next: ["Weiter"], skip: [] }, block_list: ["bank.example.com"], shots_days: 7, tidy_mail: true,
    },
  };
}

/** Accounts the sign-up engine made in the demo profiles. Their passwords are in `accountSecrets`. */
function accounts(): AccountItem[] {
  const a = (id: string, profile_id: string, profile_name: string, site: string, o: Partial<AccountItem>): AccountItem => ({
    id, profile_id, profile_name, site, url: `https://${site}/`, email: "", username: "", status: "created", note: "", screen: "", suggestion: "", country: "US",
    trail: [], health: "", checked_at: "", verified_at: "", has_totp: false, shots: [], created_at: ago(86400), updated_at: ago(86400), ...o,
  });
  return [
    a("a1", "p1", "Shop A", "notes.example", {
      email: "maria.k.shop@gmail.com", username: "mariak", status: "verified", health: "logged_in", country: "DE", trail: ["email", "code", "details", "onboarding"],
      created_at: ago(5 * 86400), verified_at: ago(5 * 86400 - 120), checked_at: ago(7200), has_totp: true,
    }),
    a("a2", "p1", "Shop A", "sketchpad.example", {
      email: "maria.k.shop@gmail.com", status: "created", health: "", country: "DE", trail: ["email", "password", "link"], created_at: ago(2 * 86400),
    }),
    a("a3", "p2", "Shop B", "forum.example.org", {
      email: "shop.b.orders@outlook.example", username: "shopb_orders", status: "needs_you", country: "US", screen: "phone",
      note: "The site wants a phone number to finish. Masq never gives one: add it yourself, or leave the account.", trail: ["email", "password", "details", "phone"],
      suggestion: "", created_at: ago(3 * 3600),
    }),
    a("a4", "p4", "Client Northwind", "crm.example.io", {
      email: "ops@northwind.example", status: "needs_you", country: "GB", screen: "details", trail: ["email", "details"],
      note: "Two buttons both say Continue and the first did nothing.", suggestion: "Press the blue Continue under the form, not the one in the cookie bar.", created_at: ago(1800),
    }),
    a("a5", "p5", "Client Contoso", "shop.example.net", {
      email: "contoso.ops@gmail.com", status: "failed", country: "US", screen: "email", note: "The site said this address can't be used.", trail: ["email"], created_at: ago(4 * 86400),
    }),
    a("a6", "p5", "Client Contoso", "learn.example.com", {
      email: "contoso.ops@gmail.com", username: "contoso_ops", status: "verified", health: "needs_verification", country: "US", trail: ["email", "password", "code", "terms"],
      created_at: ago(9 * 86400), verified_at: ago(9 * 86400 - 300), checked_at: ago(86400),
    }),
    a("a7", "p1", "Shop A", "tasks.example.app", {
      email: "maria.k.shop@gmail.com", status: "working", country: "DE", trail: ["email"], note: "Waiting for the code mail", created_at: ago(40), updated_at: ago(5),
    }),
    a("a8", "p6", "Scratch", "news.example", {
      email: "scratch.box@gmail.com", status: "existing", health: "logged_out", country: "FR", trail: ["email", "magic"], created_at: ago(12 * 86400), checked_at: ago(3 * 86400),
    }),
  ];
}

/** AliasMode builds for Windows x64, Linux x64 and Macs; the core reports others (Arm Windows or Linux) as not supported. */
function engines(supported = true): Record<string, EngineInfo> {
  return {
    "aliasmode-chromium": { version: "155.0.1", size: 182_000_000, supported, installed: supported },
    "aliasmode-firefox": {
      version: "135.0.1", size: 96_000_000, supported, installed: false,
      screens: [[1440, 900], [1512, 982], [1728, 1117], [1920, 1080], [2560, 1440], [3440, 1440]],
    },
  };
}

const ANGLER: Persona = {
  id: "pk1", name: "Texan bass angler and F1 fan", brief: "A 28-year-old in Austin, Texas, into bass fishing and Formula 1. Drives a pickup, cooks barbecue at weekends.",
  about: "A 28-year-old in Austin who fishes Texas lakes most weekends, follows every F1 race and smokes brisket for friends.", lang: "en", focus: 0.55,
  interests: [
    { name: "Bass fishing", weight: 3, searches: ["lake travis fishing report", "best crankbaits for fall bass", "texas bass tournaments 2027", "how to fish a drop shot", "bass pro shops austin hours", "lake fork lunker program", "spinnerbait vs chatterbait"],
      videos: ["drop shot fishing tips", "lake fork bass fishing", "how to skip a jig under docks"], sites: ["bassmaster.com", "wired2fish.com", "texasfishingforum.com", "tpwd.texas.gov", "bassresource.com"] },
    { name: "Formula 1", weight: 2, searches: ["f1 standings", "cota tickets 2027", "f1 qualifying results", "f1 tv schedule"], videos: ["f1 race highlights", "onboard lap circuit of the americas"], sites: ["formula1.com", "the-race.com", "racefans.net"] },
    { name: "Barbecue", weight: 1, searches: ["smoked brisket temperature", "best wood for smoking ribs", "franklin bbq line wait"], videos: ["aaron franklin brisket"], sites: ["amazingribs.com", "texasmonthly.com"] },
  ],
  created_at: ago(9 * 86400), updated_at: ago(2 * 86400),
};

const THESSALONIKI: Persona = {
  id: "pk2", name: "Thessaloniki foodie and basketball fan", brief: "Ένας 35χρονος στη Θεσσαλονίκη, λατρεύει το μπάσκετ και τη μαγειρική.",
  about: "A 35-year-old in Thessaloniki who cooks at home most nights and never misses a EuroLeague game.", lang: "el", focus: 0.55,
  interests: [
    { name: "Μπάσκετ", weight: 3, searches: ["βαθμολογία ευρωλίγκα", "πρόγραμμα ευρωλίγκα", "άρης μπάσκετ μεταγραφές"], videos: ["ευρωλίγκα highlights"], sites: ["eurohoops.net", "sport24.gr", "basket.gr"] },
    { name: "Μαγειρική", weight: 2, searches: ["συνταγή μουσακάς", "παστίτσιο εύκολο", "τι να μαγειρέψω σήμερα"], videos: ["συνταγή γεμιστά"], sites: ["argiro.gr", "sintagespareas.gr"] },
  ],
  created_at: ago(20 * 86400), updated_at: ago(20 * 86400),
};

function warmups(): Warmup[] {
  const day = 86400;
  const date = (daysAgo: number) => ago(daysAgo * day).slice(0, 10);
  return [{
    profile_id: "p2", state: "active", days: 14, upkeep: true, follow_ip: true, timezone: "Europe/Athens", locale: "el-GR", country: "GR", ip: "203.0.113.24",
    persona: {
      chronotype: "evening", wpm: 238, max_sessions_per_day: 2, langs: ["el", "en"], engine: "google",
      interests: ["nation", "sports", "entertainment", "cooking"], shops: ["skroutz.gr", "public.gr"], city: "Θεσσαλονίκη", upkeep_per_week: 2,
    },
    reason: null,
    pack: cloneJSON(THESSALONIKI),
    pack_failed: { "basket.gr": 2, "argiro.gr": 1 },
    homes: [
      { url: "https://www.kathimerini.gr", name: "Η Καθημερινή", topic: "nation" }, { url: "https://www.gazzetta.gr", name: "Gazzetta", topic: "sports" },
      { url: "https://www.in.gr", name: "in.gr", topic: "nation" }, { url: "https://www.sport24.gr", name: "Sport24", topic: "sports" },
      { url: "https://www.protothema.gr", name: "Πρώτο Θέμα", topic: "entertainment" },
    ],
    report: {
      days: [date(5), date(4), date(3), date(1), date(0)], returns: 9, pages: 61, sessions: 7, searches: 11, search_refused: 0, refused: 1, challenges: 2, videos: 5,
      sites: { "kathimerini.gr": 4, "gazzetta.gr": 3, "in.gr": 3, "sport24.gr": 2, "protothema.gr": 2, "youtube.com": 4, "el.wikipedia.org": 2, "skroutz.gr": 1, "akispetretzikis.com": 1, "meteo.gr": 1 },
      cookies: ["search", "video", "advertising", "shopping"], cookie_sites: 34, warmed_at: null, warning: null,
      goals: [{ key: "days", has: 5, needs: 4 }, { key: "span", has: 5, needs: 5 }, { key: "sites", has: 10, needs: 12 }, { key: "returns", has: 9, needs: 4 }, { key: "searches", has: 11, needs: 1 }],
      socials: {
        instagram: { visits: 6, minutes: 31.4, last: ago(8300), state: "ok" },
        tiktok: { visits: 4, minutes: 22.8, last: ago(day), state: "ok" },
        reddit: { visits: 0, minutes: 0, last: ago(day + 6000), state: "signed_out" },
      },
    },
    socials: ["instagram", "tiktok", "reddit"],
    sessions: [
      { at: ago(5 * day), minutes: 7, day: 1, state: "done", note: "6 pages" }, { at: ago(4 * day), minutes: 8, day: 2, state: "done", note: "7 pages" },
      { at: ago(3 * day + 9000), minutes: 13, day: 3, state: "done", note: "11 pages" }, { at: ago(3 * day), minutes: 10, day: 3, state: "done", note: "9 pages" },
      { at: ago(2 * day), minutes: 12, day: 4, state: "missed", note: "skipped: too late to run at a natural time" },
      { at: ago(day + 7000), minutes: 14, day: 5, state: "done", note: "12 pages" }, { at: ago(day), minutes: 9, day: 5, state: "done", note: "8 pages" },
      { at: ago(9000), minutes: 11, day: 6, state: "done", note: "8 pages" }, { at: at(5400), minutes: 16, day: 6, state: "pending", note: null },
      { at: at(day + 3000), minutes: 12, day: 7, state: "pending", note: null }, { at: at(2 * day + 9000), minutes: 18, day: 8, state: "pending", note: null },
      { at: at(3 * day), minutes: 9, day: 9, state: "pending", note: null }, { at: at(3 * day + 12000), minutes: 13, day: 9, state: "pending", note: null },
      { at: at(5 * day), minutes: 11, day: 11, state: "pending", note: null },
    ],
    log: [
      { t: ago(5 * day), kind: "plan", detail: "24 sessions over 14 days, then upkeep, Europe/Athens time, lives in GR (el-GR)" },
      { t: ago(5 * day - 60), kind: "homes", detail: "reads kathimerini.gr, gazzetta.gr, in.gr, sport24.gr, protothema.gr" },
      { t: ago(9000), kind: "start", detail: "day 6, an evening, about 11 min, exit IP 203.0.113.24, GR, reads el and en" },
      { t: ago(8950), kind: "home", url: "https://www.gazzetta.gr", title: "Gazzetta: αθλητικά νέα" },
      { t: ago(8900), kind: "link", url: "https://www.gazzetta.gr/basketball", title: "Ευρωλίγκα: η δωδεκάδα για το ντέρμπι" },
      { t: ago(8700), kind: "search", url: "https://www.google.com/search", detail: "Google: καιρός θεσσαλονίκη" },
      { t: ago(8650), kind: "tab", url: "https://www.meteo.gr", title: "Πρόγνωση καιρού για Θεσσαλονίκη" },
      { t: ago(8500), kind: "challenge", url: "https://tickets.example.org", detail: "Just a moment…; left the site" },
      { t: ago(8400), kind: "video", url: "https://www.youtube.com/watch", title: "Light, Hawk: Αστέρια", detail: "watching about 140 s" },
      { t: ago(8300), kind: "social", url: "https://www.instagram.com/", title: "Instagram", detail: "5 min: scrolled 14×, watched 3×, opened a post 2×, hovered 4×" },
      { t: ago(8200), kind: "shop", url: "https://www.skroutz.gr", title: "Skroutz: σύγκριση τιμών" },
      { t: ago(8150), kind: "hobby", url: "https://www.eurohoops.net/el/", title: "Eurohoops: ειδήσεις μπάσκετ" },
      { t: ago(8100), kind: "pack_drop", detail: "Leaving out basket.gr: it failed 2 times (last: the site refused this proxy IP (HTTP 403))" },
      { t: ago(8050), kind: "done", detail: "8 pages" },
    ],
  }];
}

// MARK: Flows

const c = Catalog.shared;
const step = (type: string, p: JSONObject = {}, id?: string): Step => {
  const s = c.newStep(type, p);
  if (id !== undefined) s.id = id;
  return s;
};
const by = (...ways: JSONObject[]): JSONObject => ({ by: ways });
const branch = (k: string, steps: Step[]): Branch => ({ k, steps });
function flowOf(id: string, name: string, steps: Step[]): Flow {
  const f = newFlow(name);
  f.id = id;
  f.steps = steps;
  return f;
}

function restockFlows(): Flow[] {
  const login = flowOf("f2", "Log in", [step("goto", { url: "https://shop.example.com/login" }), step("type", { target: by({ label: "Email" }), text: "{{ user }}" })]);
  login.vars = [{ name: "user", type: "text", default: "" }, { name: "password", type: "secret", default: "" }];
  login.inputs = ["user", "password"];

  const check = step("if", {}, "sIf");
  check.branches![0].cond = { rows: [{ left: "{{ price }}", op: "lt", right: "{{ limit }}" }] };
  const buy = step("click", { target: { ...by({ role: "button", name: "Add to cart" }), name: "Add to cart" } }, "sBuy");
  check.branches![0].steps = [buy, step("wait_element", { target: by({ text: "Added to your cart" }) })];
  check.branches!.push(branch("else", [step("log", { message: "{{ item.name }} is over the limit" })]));
  const loop = step("loop", { mode: "each", list: "{{ products }}", as: "item" }, "sLoop");
  loop.branches![0].steps = [step("goto", { url: "{{ globals.site }}/p/{{ item.id }}" }, "sOpen"), step("read_text", { target: by({ css: ".price" }), into: "price" }, "sRead"), check];
  const retry = step("retry", { attempts: 3 });
  retry.branches![0].steps = [step("click", { target: by({ text: "Checkout" }), expects_nav: true })];
  const attempt = step("try");
  attempt.branches![0].steps = [retry];
  attempt.branches!.push(branch("catch", [step("screenshot"), step("fail", { message: "Checkout didn't open: {{ error.message }}" })]));
  const first = step("call", { flow: "f2", args: { user: "{{ account }}", password: "{{ secret }}" } }, "sCall");
  const noted = step("wait", { seconds: "2-5" });
  noted.note = "let the page settle";
  const missing = step("type", { target: by({ placeholder: "Search" }) }, "sMissing");
  const look = step("browse", { site: "article", seconds: "60-120", do: ["scroll", "select"] }, "sBrowse");
  const down = step("scroll", { mode: "end", limit: "40" }, "sScroll");

  const flow = flowOf("f1", "Restock check", [first, noted, missing, loop, attempt, look, step("mouse_move"), down]);
  flow.vars = [
    { name: "products", type: "list", default: "[]" }, { name: "limit", type: "number", default: "40" },
    { name: "account", type: "text", default: "", per_profile: true }, { name: "secret", type: "secret", default: "hunter2", per_profile: true },
  ];
  flow.outputs = ["limit"];
  return [flow, login];
}

function varietyFlows(): Flow[] {
  const some = step("sometimes", { percent: "30" });
  some.branches![0].steps = [step("consent")];
  const pick = step("one_of");
  pick.branches![0].steps = [step("mouse_move")];
  pick.branches![1].steps = [step("close_tab", { which: "others" })];
  const timed = step("loop", { mode: "time", seconds: "45-90" });
  timed.branches![0].steps = [step("browse", { site: "feed" })];
  return [flowOf("f9", "Evening visit", [step("goto", { url: "https://example.com" }), some, pick, timed, step("close_browser")])];
}

function scraperFlows(): Flow[] {
  const shop = newScraperFlow("Furniture prices");
  shop.id = "sc1";
  const spec = flowScraper(shop);
  spec.urls = "https://shop.example.com/catalog?page={1-12}\nhttps://shop.example.com/sale";
  spec.items = "#grid > li.card";
  const price = newScrapeField("price", ".price", "text");
  price.number = true;
  const stock = newScrapeField("stock", "#stock");
  stock.number = true;
  spec.fields = [newScrapeField("title", "h3"), price, newScrapeField("link", "a.title", "link"), newScrapeField("image", "img", "image")];
  spec.next.how = "click";
  spec.next.sel = "a.next";
  spec.follow.field = "link";
  spec.follow.fields = [stock];
  spec.output.formats = ["csv", "xlsx", "json"];
  spec.output.images = true;
  spec.dedupe = "link";
  setFlowScraper(shop, spec);

  const blog = newScraperFlow("Blog archive");
  blog.id = "sc2";
  const b2 = flowScraper(blog);
  b2.urls = "https://blog.example.org";
  b2.collect = "page";
  b2.page = ["meta", "markdown", "links"];
  b2.crawl.on = true;
  b2.output.formats = ["jsonl", "md"];
  setFlowScraper(blog, b2);
  return [shop, blog];
}

/** A made-up picture of a 110 × 44 badge at 2x, as Take would give. */
function badge(colour: string): JSONObject {
  const canvas = document.createElement("canvas");
  canvas.width = 220;
  canvas.height = 88;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.roundRect(0, 0, 220, 88, 18);
    ctx.fill();
    ctx.fillStyle = "rgb(255, 209, 74)";
    ctx.fillRect(16, 16, 20, 56);
    ctx.fillStyle = "#fff";
    ctx.fillRect(90, 30, 60, 28);
  }
  const url = canvas.toDataURL("image/png");
  return { png: url.slice(url.indexOf(",") + 1), scale: 2, w: 110, h: 44 };
}

// MARK: Runs

interface MockRun {
  flowId: string;
  summary: RunSummary;
  run?: Run;
}

function restockRuns(): MockRun[] {
  const log = [
    { at: ago(85990), level: "info", message: "Opened https://shop.example.com/p/118", step: "sOpen" },
    { at: ago(85980), level: "warn", message: "Used the second way of finding “Price”.", step: "sRead" },
    { at: ago(85970), level: "error", message: "The element “Add to cart” wasn't found.", step: "sBuy" },
  ];
  return [
    {
      flowId: "f1",
      summary: {
        id: "r2", flow_name: "Restock check", trigger: "manual", started_at: ago(90), status: "running",
        items: [
          { profile_id: "p1", profile_name: "Shop A", status: "running", note: null, error: null },
          { profile_id: "p2", profile_name: "Shop B", status: "paused", note: "A bot check is showing", error: null },
          { profile_id: "p6", profile_name: "Scratch", status: "queued", note: null, error: null },
        ],
      },
      run: {
        id: "r2", status: "running",
        items: [
          { profile_id: "p1", profile_name: "Shop A", status: "running", note: null, error: null, started_at: ago(90), step: "sRead", steps_run: 6, log: [], outputs: null, screenshot: null },
          { profile_id: "p2", profile_name: "Shop B", status: "paused", note: "A bot check is showing", error: null, started_at: ago(80), step: "sOpen", steps_run: 3, log: [], outputs: null, screenshot: null },
          { profile_id: "p6", profile_name: "Scratch", status: "queued", note: null, error: null, started_at: null, step: null, steps_run: 0, log: [], outputs: null, screenshot: null },
        ],
      },
    },
    {
      flowId: "f1",
      summary: {
        id: "r1", flow_name: "Restock check", trigger: "schedule", started_at: ago(86400), status: "done",
        items: [
          { profile_id: "p1", profile_name: "Shop A", status: "ok", note: null, error: null },
          { profile_id: "p5", profile_name: "Client Contoso", status: "failed", note: null, error: "The element “Add to cart” wasn't found." },
        ],
      },
      run: {
        id: "r1", status: "done",
        items: [
          { profile_id: "p1", profile_name: "Shop A", status: "ok", note: null, error: null, started_at: ago(86400), step: null, steps_run: 23, log, outputs: { limit: 40 }, screenshot: null },
          {
            profile_id: "p5", profile_name: "Client Contoso", status: "failed", note: null, error: { message: "The element “Add to cart” wasn't found.", step: "sBuy" },
            started_at: ago(86300), step: "sBuy", steps_run: 11, log, outputs: null, screenshot: "/Users/you/Library/Application Support/Masq/runs/r1-p5.png",
          },
        ],
      },
    },
  ];
}

function scraperRuns(): MockRun[] {
  const summary: JSONObject = {
    rows: 214, new: 214, total: 214, pages: 12, failed: 1, folder: "/Users/you/Documents/Masq Scrapes",
    files: ["/Users/you/Documents/Masq Scrapes/Furniture prices 2026-11-30 09-00-04.csv", "/Users/you/Documents/Masq Scrapes/Furniture prices 2026-11-30 09-00-04.xlsx"],
  };
  return [{
    flowId: "sc1",
    summary: { id: "r9", flow_name: "Furniture prices", trigger: "schedule", started_at: ago(4000), status: "done", items: [{ profile_id: "p1", profile_name: "Shop A", status: "ok", note: null, error: null }] },
    run: {
      id: "r9", status: "done",
      items: [{
        profile_id: "p1", profile_name: "Shop A", status: "ok", note: null, error: null, started_at: ago(4000), step: null, steps_run: 1,
        log: [{ at: ago(3990), level: "info", message: "Page 1 of shop.example.com: 24 new rows (24 in all).", step: null }], outputs: { scrape: summary }, screenshot: null,
      }],
    },
  }];
}

function schedules(): Schedule[] {
  return [
    { id: "s1", flow_id: "f1", profile_ids: ["p1", "p2", "p5"], phone_ids: [], rule: { kind: "daily", time: "09:00", days: [0, 1, 2, 3, 4] }, enabled: true, concurrency: 2, last_run: ago(86400), next: nextDaily("09:00", [0, 1, 2, 3, 4]), note: null, spread_minutes: 90, missed: "skip" },
    { id: "s2", flow_id: "f1", profile_ids: ["p1"], phone_ids: [], rule: { kind: "every", minutes: 180 }, enabled: false, concurrency: 3, last_run: null, next: null, note: null, spread_minutes: 0, missed: "run" },
    { id: "s3", flow_id: "f1", profile_ids: ["p2"], phone_ids: ["7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61", "2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19"], rule: { kind: "daily", time: "20:30", days: [] }, enabled: true, concurrency: 3, last_run: ago(3600 * 15), next: nextDaily("20:30", []), note: null, spread_minutes: 0, missed: "run" },
    { id: "s4", flow_id: "", plan_id: "pl1", profile_ids: [], phone_ids: [], rule: { kind: "daily", time: "08:00", days: [0, 1, 2, 3, 4, 5] }, enabled: true, concurrency: 3, last_run: ago(3600 * 26), next: nextDaily("08:00", [0, 1, 2, 3, 4, 5]), note: null, spread_minutes: 120, missed: "skip" },
  ];
}

function plans(): Plan[] {
  return [
    {
      id: "pl1", name: "Morning restock round", stages: [
        { flow_id: "f1", who: "chosen", profile_ids: ["p1", "p2", "p3", "p5", "p6"], groups: { mode: "waves", size: 2, gap_min: 300, gap_max: 600 }, after_min: 1800, after_max: 1800, on_fail: "go_on" },
        { flow_id: "f2", who: "passed", profile_ids: [], groups: { mode: "rolling", size: 1, gap_min: 60, gap_max: 120 }, after_min: 0, after_max: 0, on_fail: "go_on" },
      ],
    },
    { id: "pl2", name: "Weekend sign-ins", stages: [{ flow_id: "f2", who: "chosen", profile_ids: ["p1", "p2"], groups: { mode: "waves", size: 1, gap_min: 0, gap_max: 0 }, after_min: 0, after_max: 0, on_fail: "stop" }] },
  ];
}

function planRuns(): PlanRun[] {
  return [
    {
      id: "pr2", plan_id: "pl1", plan_name: "Morning restock round", trigger: "manual", started_at: ago(1500), status: "running", stage: 0,
      waiting_until: null, note: null,
      stages: [
        { flow_id: "f1", flow_name: "Restock check", status: "running", run_id: "r0", ids: ["p1", "p2", "p3", "p5", "p6"], passed: [], failed: [], note: null },
        { flow_id: "f2", flow_name: "Log in", status: "waiting", run_id: null, ids: [], passed: [], failed: [], note: null },
      ],
    },
    {
      id: "pr1", plan_id: "pl1", plan_name: "Morning restock round", trigger: "schedule", started_at: ago(3600 * 26), ended_at: ago(3600 * 24), status: "done", stage: 1,
      waiting_until: null, note: null,
      stages: [
        { flow_id: "f1", flow_name: "Restock check", status: "done", run_id: "r1", ids: ["p1", "p2", "p3", "p5", "p6"], passed: ["p1", "p2", "p3", "p6"], failed: ["p5"], note: null },
        { flow_id: "f2", flow_name: "Log in", status: "done", run_id: "r1", ids: ["p1", "p2", "p3", "p6"], passed: ["p1", "p2", "p3", "p6"], failed: [], note: null },
      ],
    },
  ];
}

/** Steps as the phone recorder sends them for a short sign-in: open the app, tap the email field, type, sign in. */
function recordedPhoneSteps(): RecordedEditBody[] {
  return [
    { op: "add", step: { id: "rp1", type: "phone_app", p: { do: "open", app: "com.example.shop" } } },
    { op: "add", step: { id: "rp2", type: "phone_tap", p: { on: "either", text: "Email", x: 540, y: 670 } } },
    { op: "add", step: { id: "rp3", type: "phone_type", p: { text: "ana@example.com" } } },
    { op: "add", step: { id: "rp4", type: "phone_tap", p: { on: "either", text: "Sign in", x: 540, y: 1110 } } },
    { op: "add", step: { id: "rp5", type: "phone_swipe", p: { dir: "up", distance: 36 } } },
  ];
}

/** What Mobilerun's ui-state answers for the demo phone: a shop app's sign-in screen, in the phone's own pixels. */
export function phoneScreen(): JSONObject {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  const n = (text: string, b: JSONObject, extra: JSONObject = {}, children: JSONObject[] = []): JSONObject =>
    ({ text, contentDescription: "", hint: "", resourceId: "", className: "android.widget.TextView", boundsInScreen: b, isVisibleToUser: true, children, ...extra });
  return {
    a11y_tree: n("", box(0, 0, 1080, 2400), { className: "android.widget.FrameLayout" }, [
      n("Welcome back", box(80, 300, 1000, 420)),
      n("", box(80, 600, 1000, 740), { hint: "Email", resourceId: "com.example.shop:id/email", className: "android.widget.EditText", isEditable: true }),
      n("", box(80, 800, 1000, 940), { hint: "Password", resourceId: "com.example.shop:id/password", className: "android.widget.EditText", isEditable: true, isPassword: true }),
      n("Sign in", box(80, 1040, 1000, 1180), { resourceId: "com.example.shop:id/sign_in", className: "android.widget.Button", isClickable: true }),
      n("", box(940, 120, 1040, 220), { contentDescription: "Close", className: "android.widget.ImageButton", isClickable: true }),
    ]),
    device_context: { screen_bounds: { width: 1080, height: 2400 } },
    phone_state: { packageName: "com.example.shop", currentApp: "Shop" },
  };
}

// MARK: The stand-in

/** Answers the app's requests from made-up data, and keeps what it is told. */
export class MockBackend implements Backend {
  /** `#…&ai=<address>`: a stand-in for Claude's API (a test server) that the AI flow maker talks to here, with a
   *  made-up key. Only this stand-in core has it; the real app always talks to Anthropic. */
  readonly aiBaseURL: string | undefined = /(?:^#|&)ai=([^&]+)/.exec(typeof location === "undefined" ? "" : location.hash)?.[1];
  profiles: Profile[] = profiles();
  /** What Clean Up finds. */
  unused: CleanupItem[] = [
    { kind: "browser", id: "cloak", name: "CloakBrowser", why: "No profile uses it", bytes: 409_000_000 },
    { kind: "browser", id: "aliasmode-firefox", name: "AliasMode Firefox", why: "No profile uses it", bytes: 370_200_000 },
    { kind: "cache", id: "p3", name: "Client Northwind", why: "Last used 2 days ago", bytes: 1_480_000_000 },
    { kind: "cache", id: "p1", name: "Shop A", why: "Last used today", bytes: 1_310_000_000 },
    { kind: "cache", id: "p6", name: "Research", why: "Last used 3 months ago", bytes: 612_000_000 },
    { kind: "profile", id: "p6", name: "Research", why: "Last used 3 months ago, has 1 saved login", bytes: 214_000_000 },
    { kind: "flow", id: "f9", name: "Old price check", why: "Last run 2 months ago" },
    { kind: "flow", id: "f8", name: "Flow 1", why: "Never run, last changed 41 days ago" },
    { kind: "schedule", id: "s9", name: "Schedule for Restock check", why: "Ran once 40 days ago, nothing left to run" },
    { kind: "proxy", id: "x9", name: "socks5://pr.example.net:7777", why: "On no profile, its last check failed" },
    { kind: "extension", id: "eimadpbcbfnmbkopoojfekhnkhdbieeh", name: "Dark Reader", why: "No profile loads it", bytes: 3_100_000 },
    { kind: "group", id: "g9", name: "Summer sale", why: "No profiles in it" },
    { kind: "leftover", id: "profile:0b6d3c1e-0000-4000-8000-000000000001", name: "Files of a deleted profile (0b6d3c1e)", why: "No profile in Masq has these files", bytes: 96_000_000 },
  ];
  /** Live Google checks done in this mock, by profile id; the first few profiles start with one. */
  google: Record<string, { state: string; title: string; detail: string; email: string; checked_at: string }> = {};
  googleOf(id: string): JSONValue {
    const i = this.profiles.findIndex((p) => p.id === id);
    const seeded: Record<number, { state: string; title: string; detail: string; email: string; checked_at: string }> = {
      0: { state: "working", title: "Signed in and working", detail: "", email: "maria.k.shop@gmail.com", checked_at: ago(2 * 3600) },
      1: { state: "verify", title: "Google wants verification", detail: "Google wants you to confirm the account (accounts.google.com/v3/signin/challenge/ipp)", email: "", checked_at: ago(86400) },
      2: { state: "disabled", title: "Account disabled", detail: "Google shows the account as disabled", email: "", checked_at: ago(3 * 86400) },
    };
    const live = this.google[id] ?? (this.screen.startsWith("profiles") ? seeded[i] : undefined) ?? null;
    const signedIn = i % 5 !== 4;
    return { id, signed_in: signedIn, since: signedIn ? ago(5 * 86400) : null, live } as unknown as JSONValue;
  }
  groups: Group[] = [{ id: "g1", name: "Shops", color: tagColors[1] }, { id: "g2", name: "Clients", color: tagColors[4] }];
  statuses: Record<string, StatusInfo> = statuses();
  info: RuntimeInfo = cloneJSON(runtimeInfo);
  settings: AppSettings = settings();
  telegramUsers: TelegramUser[] = [];
  telegramCode: string | undefined = undefined;

  telegramState(): TelegramState {
    const on = this.settings.telegram_enabled && this.settings.telegram_token !== "";
    return {
      enabled: on, connected: on, bot: on ? "my_masq_bot" : null, error: null, users: this.telegramUsers,
      link: on && this.telegramCode ? { code: this.telegramCode, seconds_left: 587 } : null,
    };
  }
  engines: Record<string, EngineInfo> = engines();
  extensions: ExtensionInfo[] = extensionLibrary();
  warmups: Warmup[] = warmups();
  templates: ProfileTemplate[] = [];
  personas: Persona[] = [cloneJSON(ANGLER), cloneJSON(THESSALONIKI)];
  pool: MockPoolProxy[] = proxyPool();
  mobilerunProxies: MobilerunProxy[] = mobilerunProxies();
  phones: Phone[] = phones();
  /** What each demo phone goes online through ("" = Mobilerun's own connection): Shop A a Connect proxy, the rest none. */
  phoneNets = new Map<string, string>([["7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61", mobilerunProxies()[0].name]]);
  phoneWarmups: PhoneWarmup[] = [{
    phone_id: "7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61", started_at: ago(86400 * 2 + 3600), days: 14, upkeep: true, state: "active",
    next_at: at(5 * 3600), forced: false, offset: 330, held: null, note: null, failures: 0, sessions: 2, mails: 3, seconds: 410, running: false,
    visits: [{ at: ago(86400 + 7200), state: "ok", detail: "", mails: 1, seconds: 160 }, { at: ago(7200), state: "ok", detail: "", mails: 2, seconds: 250 }],
  }];
  cloudSessions: CloudSession[] = cloudSessions();
  cloudLogins: CloudLogin[] = cloudLogins();
  cloudRuns: CloudRun[] = cloudRuns();
  private liveTimer: ReturnType<typeof setInterval> | undefined = undefined;
  private liveGeneration = 0;
  private deletedPhones = new Map<string, Phone>();
  /** Reads left before Mobilerun stops listing a deleted phone. */
  private fadingPhones = new Map<string, number>();
  /** Saved logins, with what the real app keeps locked. */
  logins: (Login & { password: string; totp: string | null })[] = sampleLogins();
  /** Accounts the sign-up engine made, and the passwords their saved logins hold. */
  accounts: AccountItem[] = accounts();
  accountSecrets: Record<string, { username: string; password: string; totp: boolean }> = {
    a1: { username: "maria.k.shop@gmail.com", password: "Tq4-larch-Velvet-19", totp: true },
    a2: { username: "maria.k.shop@gmail.com", password: "pine.Harbor.7731", totp: false },
    a3: { username: "shopb_orders", password: "mX2!copper-Fjord", totp: false },
    a6: { username: "contoso_ops", password: "Delta-quill-2048", totp: false },
  };
  sync: SyncState | null = null;
  flows: Flow[] = restockFlows();
  runs: MockRun[] = restockRuns();
  schedules: Schedule[] = schedules();
  plans: Plan[] = plans();
  planRuns: PlanRun[] = planRuns();
  inputs: Record<string, ProfileFlowData> = {
    p1: { vars: { account: "shop-a@example.com", secret: "x" }, store: { last_id: 118 } },
    p2: { vars: { account: "shop-b@example.com" }, store: {} },
  };
  /** Step ids a screen chooses, by name, for flows whose steps get new ids each time. */
  marks: Record<string, string[]> = {};
  private handlers = new Set<(e: CoreEvent) => void>();
  private made = 0;

  /** The screen this backend was made for. */
  readonly screen: string;

  constructor(screen = "profiles") {
    this.screen = screen;
    if (this.aiBaseURL !== undefined) this.settings.claude_api_key = "sk-ant-test-key";
    this.prepare(screen);
  }

  /** The data a screen needs before the app loads (MasqShots's `loaded { … }`). */
  private prepare(screen: string): void {
    if (screen === "profiles-none") {
      this.profiles = [];
      this.groups = [];
      this.statuses = {};
      this.warmups = [];
      this.flows = [];
      this.runs = [];
    } else if (screen.startsWith("first-setup")) {
      this.profiles = [];
      this.statuses = {};
    } else if (screen === "restore-undone") {
      this.info.restore_undone = "A restore was stopped part-way and was undone. Run it again.";
    } else if (screen.startsWith("backup-all-")) {
      this.statuses = {}; // every profile closed, so it can be backed up
    } else if (screen === "profiles-sync") {
      this.sync = { leader: "p1", followers: [{ id: "p2", active: true }, { id: "p6", active: false }] };
    } else if (screen === "settings-browsers-unsupported") {
      this.engines = engines(false);
    } else if (screen === "flows-import" || screen === "flow-variety") {
      this.flows = varietyFlows();
    } else if (screen.startsWith("flow-identity")) {
      this.flows = [flowOf("f20", "New identity", [
        step("set_proxy", { use: "pool", proxy: "x1" }, "sProxy"), step("new_seed", {}, "sSeed"), step("mobilerun_proxy", { country: "DE" }, "sMr"),
        step("set_proxy", {}, "sRandom"),
      ])];
    } else if (screen.startsWith("scraper") || screen === "scrapers-none") {
      this.flows = screen === "scrapers-none" ? [] : screen === "scraper-pages" ? scraperFlows().slice(1) : scraperFlows();
      this.runs = scraperRuns();
    } else if (screen.startsWith("flow-random")) {
      const steps = [
        step("change", { name: "tries", dir: "down", by: "2" }), step("random_number", { into: "age", min: "21", max: "60" }),
        step("random_number", { into: "qty", pick: "list", numbers: "1, 2, 5" }),
        step("random_text", { into: "password", length: "16", use: ["lower", "upper", "digits", "special"] }),
        step("list_create", { name: "colors", items: "red\ngreen\nblue" }),
        step("file_read", { path: "~/Desktop/urls.txt", format: "lines", into: "urls" }),
        step("goto", { url: "{{ urls[0] }}" }),
      ];
      this.flows = [flowOf("f10", "Sign-up data", steps)];
      this.marks.steps = steps.map((s) => s.id);
    } else if (screen.startsWith("flow-scraper")) {
      const rows = step("scrape", { rows_into: "products" });
      const setup = stepScraperSpec(rows);
      setup.items = "li.product";
      setup.fields = [newScrapeField("title", "h3"), newScrapeField("price", ".price"), newScrapeField("link", "a", "link")];
      setup.next.how = "click";
      setup.next.sel = "a.next";
      setStepScraperSpec(rows, setup);
      const steps = [
        step("goto", { url: "https://shop.example/search?q=lamps" }), rows,
        step("scrape", { mode: "value", find: "code", look: "60", reload: "15", into: "otp" }),
        step("scrape", { mode: "value", from: "element", target: by({ css: "#order-id" }), find: "pattern", pattern: "ORD-(\\d+)", into: "order" }),
        step("type", { target: by({ label: "Code" }), text: "{{ otp }}" }),
      ];
      this.flows = [flowOf("f30", "Sign in with an emailed code", steps)];
      this.marks.steps = steps.map((s) => s.id);
    } else if (screen.startsWith("flow-hold")) {
      const button: JSONObject = { ...by({ role: "button", name: "Hold to confirm" }), name: "Hold to confirm" };
      const steps = [step("hold", { target: button, seconds: "3" }), step("hold", { target: button, until: "change" }), step("dblhold", { on: "point", x: "480", y: "345", seconds: "1-2" }),
        step("click", { on: "point", x: "120", y: "64" })];
      steps[1].stop_here = true;
      this.flows = [flowOf("f11", "Hold to confirm", steps)];
      this.marks.steps = steps.map((s) => s.id);
    } else if (screen.startsWith("flow-picture")) {
      const blue = badge("rgb(92, 102, 242)"), green = badge("rgb(31, 168, 122)");
      const pic = new StepPicture(blue);
      pic.point = { x: 0.8, y: 0.5 };
      const steps = [
        step("image", { image: pic.json, do: "click" }),
        step("click", { target: { by: [{ role: "button", name: "Go" }, { image: green }], name: "Go button" } }),
        step("image", { image: blue, do: "drag", dest: green }),
        step("image", { image: green, do: "click", within: { by: [{ css: "#results" }], name: "Results list" } }),
        step("wait_picture", { image: blue, seek: "scroll" }),
      ];
      this.flows = [flowOf("f12", "Pictures", steps)];
      this.marks.steps = steps.map((s) => s.id);
    } else if (screen.startsWith("flow-accounts")) {
      const steps = [
        step("signup", { url: "https://notes.example.com", mail: "profile", exists: "resume", google: true, browse: true, tutorials: true, into: "account" }),
        step("login", { url: "https://notes.example.com", recover: "reset", tutorials: true }),
        step("email_code", { site: "notes.example.com", shape: "auto", since: "minutes", minutes: "10", fill: true, mail: "profile", into: "code" }),
        step("totp_code", { site: "notes.example.com", fill: true, into: "code" }),
        step("account_check", { url: "https://notes.example.com", into: "health" }),
        step("tutorials", { seconds: "20" }),
      ];
      this.flows = [flowOf("f40", "Notes account", steps)];
      this.marks.steps = steps.map((s) => s.id);
    } else if (screen.startsWith("flow-blocks")) {
      const blue = badge("rgb(92, 102, 242)"), green = badge("rgb(31, 168, 122)");
      const login = step("define", { name: "Log in", inputs: "user, password" });
      login.branches![0].steps = [
        step("type", { target: by({ label: "Email" }), text: "{{ user }}" }), step("type", { target: by({ label: "Password" }), text: "{{ password }}" }),
        step("click", { target: by({ role: "button", name: "Sign in" }) }), step("return", { values: { ok: "{{ url_contains('/account') }}" } }),
      ];
      const check = step("if_picture", { image: green, state: "hidden" });
      const call = step("run_block", { block: "Log in", args: { user: "{{ email }}", password: "{{ pw }}" }, into: { ok: "signed_in" } });
      check.branches![0].steps = [call];
      const wait = step("wait_picture", { image: blue });
      this.flows = [flowOf("f13", "Blocks", [login, step("goto", { url: "https://shop.example.com" }), wait, check])];
      this.marks.steps = [login.id, wait.id, check.id, call.id];
    }
  }

  onEvent(handler: (e: CoreEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** Announces something, as the core does on its own. */
  emit(name: string, payload: unknown): void {
    for (const h of this.handlers) h({ name, payload });
  }

  private id(prefix: string): string {
    this.made += 1;
    return `${prefix}${Date.now().toString(36)}${this.made}`;
  }

  private setStatus(id: string, status: StatusInfo["status"], extra: Partial<StatusInfo> = {}): void {
    const s: StatusInfo = { id, status, cdp_ws: null, error: null, license_key: null, progress: null, ...extra };
    this.statuses[id] = s;
    this.emit("profile-status", cloneJSON(s));
  }

  async call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const answer = await this.answer(method, params as Record<string, any>); // some take their time (a download)
    // A plain copy, as from the wire: the app never holds the stand-in's own objects.
    return answer === undefined ? null : cloneJSON(answer);
  }

  private answer(method: string, a: Record<string, any>): unknown {
    switch (method) {
      // Profiles and groups
      case "list_profiles":
        return this.profiles;
      case "default_profile": {
        const { id: _id, user_data_dir: _dir, last_launched_at: _at, last_run_at: _ran, last_run_name: _what, ...fields } = profile("new", "", { seed: 10000 + Math.floor(Math.random() * 90000) });
        return { ...fields, start_urls: [] };
      }
      case "create_profile": {
        const id = this.id("p");
        const p: Profile = { ...(a.fields as ProfileFields), id, user_data_dir: `/Users/you/Library/Application Support/Masq/profiles/${id}`, last_launched_at: null };
        this.profiles.push(p);
        return p;
      }
      case "update_profile": {
        const i = this.profiles.findIndex((p) => p.id === a.id);
        if (i < 0) throw new Error("No such profile.");
        const old = this.profiles[i];
        const p: Profile = { ...(a.fields as ProfileFields), id: old.id, user_data_dir: old.user_data_dir, last_launched_at: old.last_launched_at, last_run_at: old.last_run_at, last_run_name: old.last_run_name };
        this.profiles[i] = p;
        return p;
      }
      case "clone_profile": {
        const from = this.profiles.find((p) => p.id === a.id);
        if (!from) throw new Error("No such profile.");
        const id = this.id("p");
        const p: Profile = { ...cloneJSON(from), id, name: `${from.name} copy`, fingerprint_seed: 10000 + Math.floor(Math.random() * 90000), last_launched_at: null, last_run_at: null, last_run_name: null };
        this.profiles.push(p);
        return p;
      }
      case "bulk_create": {
        const spec = a.spec as BulkSpec;
        const engines = (spec.engines ?? []).flatMap((e) => Array<Engine>(e.count).fill(e.engine));
        if (spec.engines && engines.length !== spec.count) throw new Error(`The browser counts must add up to ${spec.count}`);
        const template = this.profiles.find((p) => p.id === spec.template_id);
        const made: Profile[] = [];
        for (let n = 0; n < spec.count; n++) {
          const id = this.id("p");
          const base = template ? cloneJSON(template) : profile(id, "", { seed: 0 });
          const p: Profile = {
            ...base, id, name: `${spec.name_prefix}${n + 1}`, engine: engines[n] ?? base.engine, group_id: spec.group_id ?? base.group_id ?? null, proxy: spec.proxies[n % Math.max(1, spec.proxies.length)] ?? "",
            fingerprint_seed: 10000 + Math.floor(Math.random() * 90000), last_launched_at: null, last_run_at: null, last_run_name: null,
          };
          made.push(p);
        }
        this.profiles.push(...made);
        return made;
      }
      case "delete_profiles": {
        const ids: string[] = a.ids;
        this.profiles = this.profiles.filter((p) => !ids.includes(p.id));
        for (const id of ids) delete this.statuses[id];
        return null;
      }
      case "new_seed":
        return 10000 + Math.floor(Math.random() * 90000);
      case "set_proxies":
        for (const [id, proxy] of a.proxies as [string, string][]) {
          const p = this.profiles.find((x) => x.id === id);
          if (p) p.proxy = proxy;
        }
        return null;
      case "reseed_profiles":
        for (const p of this.profiles) if ((a.ids as string[]).includes(p.id)) p.fingerprint_seed = 10000 + Math.floor(Math.random() * 90000);
        return null;
      case "list_groups":
        return this.groups;
      case "save_group": {
        const g = this.groups.find((x) => x.id === a.id);
        if (g) {
          g.name = a.name;
          g.color = a.color;
          return g;
        }
        const made: Group = { id: this.id("g"), name: a.name, color: a.color };
        this.groups.push(made);
        return made;
      }
      case "delete_group":
        this.groups = this.groups.filter((g) => g.id !== a.id);
        for (const p of this.profiles) if (p.group_id === a.id) p.group_id = null;
        return null;
      case "set_group":
        for (const p of this.profiles) if ((a.ids as string[]).includes(p.id)) p.group_id = a.group_id ?? null;
        return null;

      // Browsers and their data
      case "statuses":
        return Object.values(this.statuses);
      case "start_profiles":
        for (const id of a.ids as string[]) {
          this.setStatus(id, "starting", { progress: "Checking the proxy…" });
          setTimeout(() => {
            const p = this.profiles.find((x) => x.id === id);
            if (p) p.last_launched_at = ago(0);
            this.setStatus(id, "running", { cdp_ws: `ws://127.0.0.1:52144/devtools/browser/${id}` });
          }, 900);
        }
        return [];
      case "stop_profiles":
        for (const id of a.ids as string[]) this.setStatus(id, "stopped");
        return null;
      case "stop_all":
        for (const s of Object.values(this.statuses)) if (s.status !== "stopped") this.setStatus(s.id, "stopped");
        return null;
      case "clear_data":
        return (a.ids as string[]).length;
      case "export_cookies":
        return null;
      case "import_cookies":
        return { imported: 12, session: 2 };
      case "test_proxy":
        return { ip: "203.0.113.24", timezone: "America/Chicago", locale: "en-US", country: "US", latency_ms: 182 };
      case "google_status": {
        const ids = (a.ids as string[] | null) ?? this.profiles.map((p) => p.id);
        return ids.map((id) => this.googleOf(id));
      }
      case "google_check": {
        const id = a.id as string;
        return sleep(this.screen === "profiles-google-checking" ? 600000 : 1200).then(() => {
          const i = this.profiles.findIndex((p) => p.id === id);
          const outcomes = [
            { state: "working", title: "Signed in and working", detail: "", email: "ana.lima.br@gmail.com" },
            { state: "verify", title: "Google wants verification", detail: "Google wants you to confirm the account (accounts.google.com/speedbump/idvreenable)", email: "" },
            { state: "disabled", title: "Account disabled", detail: "Google shows the account as disabled", email: "" },
          ];
          this.google[id] = { ...outcomes[Math.max(0, i) % outcomes.length], checked_at: ago(0) };
          return this.googleOf(id);
        });
      }
      case "check_profile":
        return sleep(this.screen === "profile-check-running" ? 600000 : 1500).then(() => ({
          checks: [
            { key: "proxy", state: "ok", title: "The proxy answers", detail: "Its exit IP is 203.0.113.24 (US)." },
            { key: "ip", state: "ok", title: "Sites see 203.0.113.24 (US)", detail: "The proxy's IP, not this computer's." },
            { key: "timezone", state: "ok", title: "Time zone matches the IP: America/Chicago", detail: "" },
            { key: "language", state: "warn", title: "Language el-GR is unusual for an IP in US", detail: "People there mostly use en, es. Set the language on the Network tab, or turn on Match the exit IP." },
            { key: "webrtc", state: "ok", title: "WebRTC shows only the IP sites already see", detail: "" },
            { key: "dns", state: "ok", title: "DNS lookups are answered from US", detail: "" },
          ],
          facts: { exit_ip: "203.0.113.24", exit_country: "US", browser_ip: "203.0.113.24", browser_tz: "America/Chicago", browser_langs: ["el-GR", "el"], dns_country: "US" },
        }));
      case "get_proxy_watch":
        return { minutes: 30, auto_replace: false };
      case "set_proxy_watch":
        return cloneJSON(a.watch);
      case "replace_dead_proxies":
        return (a.ids as string[]).map((id) => ({ profile_id: id, replaced: false, message: "No spare proxy in this demo." }));
      case "adopt_proxies":
        for (const it of a.items as { address: string; check: object; profile_id?: string }[]) {
          this.pool.push({ id: `px-${this.pool.length + 1}-${it.address.length}`, address: it.address, change_url: "", created_at: isoString(new Date()), check: it.check, name: String(a.name), mobilerun_id: "" } as never);
          const p = this.profiles.find((x) => x.id === it.profile_id);
          if (p) Object.assign(p, { proxy: it.address, geoip: true });
        }
        this.emit("profiles-changed", null);
        return null;
      case "run_failures":
        return [];
      case "list_proxy_pool":
        return this.pool.map((x) => ({ ...x, used_by: this.profiles.filter((p) => sameProxyAddress(p.proxy, x.address)).map((p) => p.id) }));
      case "add_pool_proxies": {
        const added: string[] = [];
        let duplicates = 0;
        for (const line of (a.lines as string[]).map((l) => l.trim()).filter((l) => l !== "")) {
          if (this.pool.some((x) => sameProxyAddress(x.address, line))) duplicates++;
          else {
            const id = `x${++this.made + 100}`;
            this.pool.push({ id, address: line, change_url: "", created_at: isoString(new Date()), check: null, name: "", mobilerun_id: "" });
            added.push(id);
          }
        }
        return { added, duplicates };
      }
      case "delete_pool_proxies":
        this.pool = this.pool.filter((x) => !(a.ids as string[]).includes(x.id));
        return null;
      case "set_proxy_change_url": {
        const x = this.pool.find((y) => y.id === a.id);
        if (x) {
          x.change_url = String(a.url).trim();
          if (x.change_url !== "") x.phone = null;
        }
        return null;
      }
      case "set_proxy_phone": {
        const x = this.pool.find((y) => y.id === a.id);
        if (x) {
          x.phone = (a.phone as PoolProxy["phone"]) ?? null;
          if (x.phone) x.change_url = "";
        }
        return null;
      }
      case "list_android_phones":
        return sleep(this.screen === "proxies-phone-looking" ? 600000 : 700).then(() => ({
          phones:
            this.screen === "proxies-phone-none"
              ? []
              : [
                  { serial: "R58M12345XY", state: "device", model: "SM G973F", wifi: false },
                  { serial: "192.168.1.5:5555", state: "device", model: "Pixel 7", wifi: true },
                  { serial: "0123ABCD", state: "unauthorized", model: "", wifi: false },
                ],
          steps: "On the phone: Settings → About phone → tap Build number 7 times; then Settings → Developer options → turn on USB debugging. Connect it to this computer with a cable and tap Allow on the phone.",
        }));
      case "check_pool_proxies":
        return sleep(900).then(() => {
          let answered = 0;
          for (const x of this.pool.filter((y) => (a.ids as string[]).includes(y.id))) {
            x.check = x.check?.ok === false ? { ...x.check, at: isoString(new Date()) } : { at: isoString(new Date()), ok: true, ip: "198.51.100.200", country: "GB", timezone: "Europe/London", latency_ms: 530 };
            if (x.check.ok) answered++;
            this.emit("proxies-changed", x.id);
          }
          return answered;
        });
      case "change_proxy_ip":
        return sleep(1200).then(() => {
          const x = this.pool.find((y) => y.id === a.id);
          const before = x?.check?.ip ?? null;
          if (x) x.check = { at: isoString(new Date()), ok: true, ip: "192.0.2.201", country: x.check?.country ?? "DE", timezone: x.check?.timezone ?? "Europe/Berlin", latency_ms: 1210 };
          return { before, check: x?.check, way: x?.phone ? x.phone.way : "link" };
        });
      case "rustproxy_status":
        return {
          ok: true, online: true, seconds_since_seen: 2, running: false, status: "STANDBY",
          mode: "pinggy", network: "SIM • 5G (NSA)", exit_ip: "223.236.96.239",
          socks5h_url: "", http_url: "", https_url: "", battery_pct: 84, shizuku_status: "Ready", error: "",
        };
      case "rustproxy_request":
        return sleep(600).then(() => ({
          ok: true, online: true, seconds_since_seen: 0, running: true, status: "RUNNING",
          mode: "pinggy", network: a.network === "wifi" ? "Wi-Fi" : "SIM • 5G (NSA)", exit_ip: "223.236.96.241",
          socks5h_url: "socks5h://demo:pass@demo.run.pinggy-free.link:43210",
          http_url: "http://demo:pass@demo.run.pinggy-free.link:43210",
          https_url: "https://demo:pass@demo.run.pinggy-free.link:43210",
          battery_pct: 83, shizuku_status: "Ready", error: "",
        }));
      case "rustproxy_release":
        return sleep(400).then(() => ({
          ok: true, online: true, seconds_since_seen: 0, running: false, status: "STANDBY",
          mode: "pinggy", network: "SIM • 5G (NSA)", exit_ip: "223.236.96.241",
          socks5h_url: "", http_url: "", https_url: "", battery_pct: 83, shizuku_status: "Ready", error: "",
        }));
      case "backup_profiles":
        return sleep(this.screen === "backup-running" ? 600000 : 1200).then(() => ({
          profiles: (a.ids as string[]).length, bytes: 48_300_000,
          locked_cookies: this.profiles.filter((p) => (a.ids as string[]).includes(p.id) && p.engine !== "aliasmode-firefox" && !p.portable_cookies).map((p) => p.name),
        }));
      case "backup_app":
        return sleep(this.screen === "backup-all-running" ? 600000 : 1200).then(() => ({
          profiles: this.profiles.length, bytes: 1_840_000_000, locked_cookies: this.screen === "backup-all-locked" ? ["Client Contoso"] : [],
        }));
      case "restore_backup":
        return sleep(1200).then(() => {
          if (a.password !== "correct horse") throw new Error("The password is wrong, or the backup is damaged.");
          if (this.screen === "restore-all") {
            return { app: true, profiles: 12, flows: 4, missing_extensions: ["wallet-dev"], paused_warmups: 2, paused_schedules: 3, telegram_off: true, api_error: "Port 35100 is in use by another program." };
          }
          return { ids: ["p1"], missing_extensions: ["Order Helper"], paused_warmups: 1 };
        });
      case "restore_stop":
        return true;
      case "list_logins":
        return this.logins.filter((l) => l.profile_id === a.profile_id).map(({ password: _p, totp: _t, ...l }) => l);
      case "save_login": {
        const input = a.login as unknown as LoginInput;
        const site = input.site.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
        if (this.logins.some((l) => l.profile_id === input.profile_id && l.site === site && l.id !== input.id)) {
          throw new Error(`This profile already has a login for ${site}. Edit that one instead.`);
        }
        const old = this.logins.find((l) => l.id === input.id);
        const password = input.password ?? old?.password ?? "";
        const totp = input.totp === undefined ? (old?.totp ?? null) : input.totp.trim() === "" ? null : input.totp;
        const now = isoString(new Date());
        const saved = { id: old?.id ?? `l${++this.made + 100}`, profile_id: input.profile_id, site, username: input.username.trim(), note: input.note.trim(),
          has_password: password !== "", has_totp: totp !== null, created_at: old?.created_at ?? now, updated_at: now, password, totp };
        this.logins = [...this.logins.filter((l) => l.id !== saved.id), saved];
        const { password: _p, totp: _t, ...shown } = saved;
        return shown;
      }
      case "delete_login":
        this.logins = this.logins.filter((l) => l.id !== a.id);
        return null;
      case "reveal_login": {
        const l = this.logins.find((x) => x.id === a.id);
        return { password: l?.password ?? "", totp: l?.totp ?? null };
      }
      case "login_code": {
        const t = Math.floor(Date.now() / 1000);
        const n = (Math.floor(t / 30) * 7919 + [...String(a.id)].reduce((x, c) => x * 31 + c.charCodeAt(0), 0) * 104729) % 1000000;
        return { code: String(n).padStart(6, "0"), left: 30 - (t % 30), period: 30 };
      }
      case "import_logins_csv": {
        const raw = String(a.csv ?? "").trim();
        const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== "");
        if (lines.length === 0) throw new Error("That CSV is empty.");
        const header = lines[0].toLowerCase();
        const format = header.includes("otpauth") ? "apple" : header.includes("login_uri") ? "bitwarden" : header.includes("note") ? "chrome" : "csv";
        const preview = lines.slice(1, 51).map((line) => {
          const cols = line.split(",");
          const site = (cols[1] || cols[0] || "example.com").replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "").replace(/^www\./i, "").trim();
          return { site, username: (cols[2] || "").trim(), has_password: Boolean(cols[3]), has_totp: Boolean(cols[5]), status: "add" as const };
        });
        return { format, added: preview.length, updated: 0, skipped: 0, failed: 0, warnings: [], preview };
      }
      case "export_logins_csv": {
        const items = this.logins.filter((l) => l.profile_id === a.profile_id);
        const fmt = a.format === "chrome" ? "chrome" : "apple";
        const header = fmt === "chrome" ? "name,url,username,password,note" : "Title,URL,Username,Password,Notes,OTPAuth";
        const body = items.map((l) => fmt === "chrome"
          ? `${l.site},https://${l.site},${l.username},${l.password},${l.note}`
          : `${l.site},https://${l.site},${l.username},${l.password},${l.note},${l.totp ? `otpauth://totp/${l.site}?secret=${l.totp}` : ""}`);
        return { csv: [header, ...body].join("\n") + "\n", count: items.length, format: fmt, filename: `masq-passwords-demo-${fmt}.csv` };
      }
      case "list_passkeys":
        return [];
      case "delete_passkey":
        return null;
      case "get_preview":
        return null;

      // Runtime and settings
      case "runtime_info":
        return this.info;
      case "browser_updates":
      case "setup":
        return null;
      case "list_engines":
        return this.engines;
      case "install_engine":
        return sleep(1500).then(() => {
          const e = this.engines[a.engine];
          if (e) e.installed = true;
          return null;
        });
      case "list_extensions":
        return this.extensions;
      case "add_extension": {
        const id = /(?<![a-z])[a-p]{32}(?![a-z])/.exec(String(a.link).toLowerCase())?.[0];
        if (!id) throw new Error("That isn't a Chrome Web Store link. Copy the address of the extension's page in the store, or its 32-letter ID.");
        const have = this.extensions.find((e) => e.id === id);
        if (have) return have;
        return sleep(1200).then(() => {
          const added = { id, name: "Dark Reader", version: "4.9.110", path: libraryPath(id) };
          this.extensions = [...this.extensions, added].sort((x, y) => x.name.localeCompare(y.name));
          return added;
        });
      }
      case "update_extension": {
        const i = this.extensions.findIndex((e) => e.id === a.id);
        if (i < 0) throw new Error("That extension isn't in the library any more");
        return sleep(1200).then(() => {
          const { newer, ...e } = this.extensions[i];
          this.extensions[i] = newer !== undefined ? { ...e, version: newer } : e;
          return this.extensions[i];
        });
      }
      case "check_extensions":
        return sleep(900).then(() => this.extensions);
      case "remove_extension": {
        const gone = this.extensions.find((e) => e.id === a.id);
        if (!gone) throw new Error("That extension isn't in the library any more");
        this.extensions = this.extensions.filter((e) => e !== gone);
        for (const p of this.profiles) p.extension_paths = p.extension_paths.filter((x) => x !== gone.path);
        return null;
      }
      case "get_settings":
        return this.settings;
      case "save_settings":
        this.settings = cloneJSON(a.settings as AppSettings);
        return this.settings;
      case "captcha_balance":
        if (this.settings.captcha_provider === "") throw new Error("Choose a captcha service.");
        return 4.82;
      case "regenerate_token":
        return `demo-token-${Math.random().toString(16).slice(2, 22)}`;
      case "mcp_regenerate_token":
        return `demo-mcp-${Math.random().toString(16).slice(2, 22)}`;
      case "mcp_tunnel_status":
        return {
          state: "stopped", mode: this.settings.mcp_tunnel_mode, public_url: "", local_url: "",
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "", mcp_update_error: "",
          installing_deps: false, install_note: "", install_error: "",
          cloudflare_logged_in: false, login_running: false, login_url: "",
          read_only: this.settings.mcp_read_only, note: "", error: "",
        };
      case "mcp_tunnel_install_deps":
        return {
          state: "stopped", mode: this.settings.mcp_tunnel_mode, public_url: "", local_url: "",
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "", mcp_update_error: "",
          installing_deps: false, install_note: "Remote MCP requirements installed.", install_error: "",
          cloudflare_logged_in: false, login_running: false, login_url: "",
          read_only: this.settings.mcp_read_only, note: "", error: "",
        };
      case "mcp_update_check":
        return {
          configured: false, available: false, current_version: "0.4.49", latest_version: "",
          source: "bundled", notes: "", url: "", sha256: "",
          note: "Signed live MCP updates aren't enabled yet: add your minisign public key to tauri.conf.json and core/src/mcp_tunnel.rs.",
        };
      case "mcp_update_install":
        return {
          state: "stopped", mode: this.settings.mcp_tunnel_mode, public_url: "", local_url: "",
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "", mcp_update_error: "",
          installing_deps: false, install_note: "", install_error: "",
          cloudflare_logged_in: false, login_running: false, login_url: "",
          read_only: this.settings.mcp_read_only, note: "", error: "",
        };
      case "mcp_update_reset":
        return {
          state: "stopped", mode: this.settings.mcp_tunnel_mode, public_url: "", local_url: "",
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "Reverted to the bundled Remote MCP server.", mcp_update_error: "",
          installing_deps: false, install_note: "", install_error: "",
          cloudflare_logged_in: false, login_running: false, login_url: "",
          read_only: this.settings.mcp_read_only, note: "", error: "",
        };
      case "mcp_tunnel_start": {
        const mode = (a.mode as string) || this.settings.mcp_tunnel_mode;
        const url = mode === "named" && this.settings.mcp_tunnel_hostname
          ? `https://${this.settings.mcp_tunnel_hostname.replace(/^https?:\/\//i, "").replace(/\/.*$/, "")}/mcp`
          : "https://quiet-river-42.trycloudflare.com/mcp";
        return {
          state: "live", mode, public_url: url, local_url: `http://127.0.0.1:${this.settings.mcp_port}/mcp`,
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "", mcp_update_error: "",
          installing_deps: false, install_note: "", install_error: "",
          cloudflare_logged_in: mode === "named", login_running: false, login_url: "",
          read_only: this.settings.mcp_read_only,
          note: mode === "quick" ? "Temporary URL active (no login)." : "Permanent Cloudflare Tunnel connected.",
          error: "",
        };
      }
      case "mcp_tunnel_stop":
        return {
          state: "stopped", mode: this.settings.mcp_tunnel_mode, public_url: "", local_url: "",
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "", mcp_update_error: "",
          installing_deps: false, install_note: "", install_error: "",
          cloudflare_logged_in: false, login_running: false, login_url: "",
          read_only: this.settings.mcp_read_only, note: "", error: "",
        };
      case "mcp_tunnel_login":
        return {
          state: "stopped", mode: "named", public_url: "", local_url: "",
          cloudflared_installed: true, cloudflared_path: "/opt/homebrew/bin/cloudflared", node_installed: true,
          node_version: "v22.24.0", server_script_found: true, mcp_version: "0.4.49", mcp_source: "bundled",
          mcp_updating: false, mcp_update_note: "", mcp_update_error: "",
          installing_deps: false, install_note: "", install_error: "",
          cloudflare_logged_in: false, login_running: true,
          login_url: "https://dash.cloudflare.com/argotunnel", read_only: this.settings.mcp_read_only,
          note: "Complete login in your browser.", error: "",
        };
      case "telegram_state":
        return this.telegramState();
      case "telegram_link_code":
        if (!this.settings.telegram_enabled) throw new Error("Turn on the Telegram bot and save first.");
        this.telegramCode = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
        return this.telegramState();
      case "telegram_unlink":
        this.telegramUsers = this.telegramUsers.filter((u) => u.id !== a.id);
        return null;

      // Warm-up
      case "list_warmups":
        return this.warmups;
      case "warmup_start":
        return [];
      case "warmup_pause":
      case "warmup_resume":
      case "warmup_stop": {
        const w = this.warmups.find((x) => x.profile_id === a.id);
        if (w) w.state = method === "warmup_pause" ? "paused" : method === "warmup_resume" ? "active" : "stopped";
        this.emit("warmup-changed", null);
        return null;
      }
      case "warmup_set_socials": {
        const w = this.warmups.find((x) => x.profile_id === a.id);
        if (w) w.socials = (a.socials as string[]).slice();
        this.emit("warmup-changed", null);
        return null;
      }
      case "warmup_set_follow_ip": {
        const w = this.warmups.find((x) => x.profile_id === a.id);
        if (w) w.follow_ip = a.on === true;
        this.emit("warmup-changed", null);
        return null;
      }
      case "warmup_set_upkeep": {
        const w = this.warmups.find((x) => x.profile_id === a.id);
        if (w) w.upkeep = a.on === true;
        this.emit("warmup-changed", null);
        return null;
      }
      case "warmup_delete":
        this.warmups = this.warmups.filter((x) => x.profile_id !== a.id);
        this.emit("warmup-changed", null);
        return null;
      case "warmup_run_now":
        return null;
      case "warmup_set_pack": {
        const w = this.warmups.find((x) => x.profile_id === a.id);
        if (w) {
          w.pack = cloneJSON(this.personas.find((p) => p.id === a.pack) ?? null);
          w.pack_failed = {};
        }
        this.emit("warmup-changed", null);
        return null;
      }
      case "list_personas":
        return this.personas.slice().sort((x, y) => x.name.localeCompare(y.name));
      case "save_persona": {
        const p = cloneJSON(a.persona as Persona);
        if (p.id === "") p.id = `pk${Date.now()}`;
        this.personas = [...this.personas.filter((x) => x.id !== p.id), p];
        // Made-up sites, as a lookup would find them.
        const unknown = p.interests.flatMap((it) => it.sites).filter((s) => s.endsWith(".invalid") || s.includes("doesnotexist"));
        return { persona: p, unknown_sites: unknown };
      }
      case "list_templates":
        return cloneJSON(this.templates);
      case "save_template": {
        const t = cloneJSON(a.template as ProfileTemplate);
        t.id ||= `tpl-${this.templates.length + 1}`;
        this.templates = [...this.templates.filter((x) => x.id !== t.id), t];
        return t;
      }
      case "delete_template":
        this.templates = this.templates.filter((x) => x.id !== a.id);
        return null;
      case "create_from_template": {
        const spec = a.spec as FromTemplate;
        const t = this.templates.find((x) => x.id === spec.template_id);
        if (!t) throw new Error("That template was deleted");
        const made = Array.from({ length: spec.count }, (_, i) => {
          const p = profile(`tpl-p${this.profiles.length + i}`, `${spec.name_prefix || t.name} ${i + 1}`, { seed: 20000 + i });
          Object.assign(p, cloneJSON(t.fields), { name: p.name, group_id: spec.group_id, proxy: spec.sessions[i]?.address ?? "" });
          return p;
        });
        this.profiles.push(...made);
        return cloneJSON(made);
      }
      case "delete_persona":
        this.personas = this.personas.filter((x) => x.id !== a.id);
        return null;

      // Sync
      case "sync_state":
        return this.sync;
      case "sync_start":
        this.sync = { leader: a.leader, followers: (a.followers as string[]).map((id) => ({ id, active: true })) };
        this.emit("sync-changed", cloneJSON(this.sync));
        return [];
      case "sync_stop":
        this.sync = null;
        this.emit("sync-changed", null);
        return null;
      case "sync_set_follower": {
        const f = this.sync?.followers.find((x) => x.id === a.id);
        if (f) f.active = a.active;
        this.emit("sync-changed", cloneJSON(this.sync));
        return null;
      }
      case "sync_align":
        return [];

      // Phones (Mobilerun)
      case "list_phones": {
        if ((this.settings.mobilerun_keys?.length ?? 0) === 0 && this.settings.mobilerun_key === "") throw new Error("Add a Mobilerun API key in Settings → Licenses to use phones.");
        // As Mobilerun does: a deleted phone stays in the list, as it was, for the next few reads.
        const fading = [...this.fadingPhones.entries()].filter(([, n]) => n > 0);
        for (const [id, n] of fading) this.fadingPhones.set(id, n - 1);
        return [...this.phones, ...fading.map(([id]) => this.deletedPhones.get(id)!)];
      }
      case "create_phone": {
        const spec = a.phone as unknown as NewPhone;
        const id = crypto.randomUUID();
        const p: Phone = { id, name: spec.name.trim(), state: "creating", state_message: "", platform: spec.platform,
          device_type: spec.platform === "ios" ? "ios_phone" : "android_cloud_phone",
          stream_url: `wss://api.mobilerun.ai/v1/devices/${id}/stream`, created_at: isoString(new Date()), terminates_at: null };
        this.phones.unshift(p);
        // As the core does: the auto-stop is set once the phone is made (Mobilerun's create doesn't take one).
        if (spec.platform !== "ios" && spec.idle_timeout != null) {
          p.idle_timeout_source = "device";
          p.idle_timeout_minutes = spec.idle_timeout || null;
          p.idle_timeout_default_minutes = 30;
        } else if (spec.platform !== "ios") {
          p.idle_timeout_source = "default";
          p.idle_timeout_minutes = 30;
        }
        setTimeout(() => (p.state = "ready"), 4000);
        return p;
      }
      case "phone_set_idle_timeout": {
        const p = this.phones.find((x) => x.id === a.id);
        if (!p) throw new Error("Mobilerun doesn't have that phone any more. It may have been deleted.");
        const m = a.minutes as number | null;
        if (m !== null && m !== 0 && (m < 5 || m > 240)) throw new Error("Mobilerun stops a phone after 5 to 240 minutes unused, or never (Off).");
        if (p.platform === "ios" && m) throw new Error("Mobilerun can't stop this phone, so it can't stop it after a time unused either.");
        if (m === null) Object.assign(p, { idle_timeout_source: "default", idle_timeout_minutes: 30, idle_timeout_default_minutes: null });
        else Object.assign(p, { idle_timeout_source: "device", idle_timeout_minutes: m || null, idle_timeout_default_minutes: 30 });
        return cloneJSON(p);
      }
      case "phone_screen":
        return phoneScreen();
      case "start_phone":
      case "stop_phone": {
        const p = this.phones.find((x) => x.id === a.id);
        if (p) p.state = method === "start_phone" ? "ready" : "stopped";
        return null;
      }
      case "delete_phone": {
        const gone = this.phones.find((x) => x.id === a.id);
        if (gone) {
          this.deletedPhones.set(gone.id, { ...gone });
          this.fadingPhones.set(gone.id, 3);
        }
        this.phones = this.phones.filter((x) => x.id !== a.id);
        return null;
      }
      case "phone_stream_token":
        throw new Error("The live screen needs Mobilerun; this preview has none.");
      case "phone_details": {
        const net = this.phoneNets.get(a.id as string) ?? "";
        return { brand: "samsung", model: "SM-S918B", android: "14", screen: "1080 × 2340", carrier: net ? "T-Mobile" : "", sim_country: net ? "us" : "",
          proxy_connected: net !== "", proxy_name: net } satisfies PhoneDetails;
      }
      case "mobilerun_proxies":
        if ((this.settings.mobilerun_keys?.length ?? 0) === 0 && this.settings.mobilerun_key === "") throw new Error("Add a Mobilerun API key in Settings → Licenses to use Mobilerun proxies.");
        return this.mobilerunProxies.map((m) => ({ ...m, pool_id: this.pool.find((x) => x.mobilerun_id === m.id)?.id ?? null }));
      case "mobilerun_proxy_create": {
        const kind = a.kind as string;
        const n = ++this.made;
        const made: MobilerunProxy = { id: `mrnew-${n}`, name: `${(a.country as string).toUpperCase()} · ${kind}`, country: a.country as string, kind,
          status: kind === "residential" ? "provisioning" : "pending_payment", host: "connect.mobilerun.ai", port: 11080, username: `u_new${n}`,
          payment_url: kind === "residential" ? null : "https://example.com/pay", pool_id: null };
        this.mobilerunProxies.push({ ...made, status: "active", payment_url: null });
        return sleep(700).then(() => made);
      }
      case "mobilerun_proxy_take": {
        const m = this.mobilerunProxies.find((x) => x.id === a.id);
        if (!m || (m.status !== "active" && m.status !== "cancelling")) throw new Error("This Mobilerun proxy can't be used now.");
        const address = `socks5://${m.username}:demo@${m.host}:${m.port}`;
        let kept = this.pool.find((x) => x.mobilerun_id === m.id);
        if (!kept) {
          kept = { id: `x${++this.made + 100}`, address, change_url: "", created_at: isoString(new Date()), check: null, name: m.name, mobilerun_id: m.id };
          this.pool.push(kept);
        }
        const taken = cloneJSON(kept);
        return sleep(900).then(() => taken);
      }
      case "phone_link": {
        const name = this.phoneNets.get(a.id as string) ?? "";
        const m = this.mobilerunProxies.find((x) => x.name === name);
        const pool = m ? undefined : this.pool.find((x) => x.name === name || (proxyLabel(x.address)?.host ?? "") === name);
        return { name, connected: name !== "", proxy: m ? { ...m, pool_id: this.pool.find((x) => x.mobilerun_id === m.id)?.id ?? null } : null,
          pool_id: pool?.id ?? null, choices: name !== "" && !m && !pool ? cloneJSON(this.mobilerunProxies) : [] } satisfies PhoneLink;
      }
      case "phone_profile_ip": {
        const p = this.phones.find((x) => x.id === a.id);
        if (!p || p.state !== "ready") throw new Error("Start the phone first: Mobilerun changes a phone's network only while it runs.");
        if (this.phoneNets.get(p.id)) throw new Error(`This phone already goes online through a proxy (“${this.phoneNets.get(p.id)}”): use New Profile on This IP.`);
        const country = a.country as string;
        const id = `mrnew${++this.made}`;
        const name = `${countryFlag(country)} ${country.toUpperCase()} · Residential · ${id}`;
        const m: MobilerunProxy = { ...this.mobilerunProxies[0], id, name, country, status: "active", username: `u_${id}` };
        this.mobilerunProxies.push(m);
        const kept: MockPoolProxy = { id: `x${++this.made + 100}`, address: `socks5://${m.username}:demo@${m.host}:${m.port}`, change_url: "", created_at: isoString(new Date()), check: null, name, mobilerun_id: id, phone_id: p.id };
        this.pool.push(kept);
        this.phoneNets.set(p.id, name);
        const taken = cloneJSON(kept);
        return sleep(1500).then(() => taken);
      }
      case "phone_set_network": {
        const p = this.phones.find((x) => x.id === a.id);
        if (!p || p.state !== "ready") throw new Error("Start the phone first: Mobilerun changes a phone's network only while it runs.");
        const kept = a.proxy_id ? this.pool.find((x) => x.id === a.proxy_id) : undefined;
        const name = kept ? (kept.name || (proxyLabel(kept.address)?.host ?? "")) : `${countryFlag(a.country as string)} ${(a.country as string).toUpperCase()} · Residential · auto`;
        if (!kept) this.mobilerunProxies.push({ ...this.mobilerunProxies[0], id: `mrauto-${++this.made}`, name, country: a.country as string });
        this.phoneNets.set(p.id, name);
        return sleep(900).then(() => null);
      }
      case "phone_warmups":
        return cloneJSON(this.phoneWarmups);
      case "phone_warmup_start": {
        const w: PhoneWarmup = { phone_id: a.id as string, started_at: isoString(new Date()), days: 14, upkeep: a.upkeep !== false, state: "active",
          next_at: at(3 * 60), forced: false, offset: null, held: null, note: null, failures: 0, visits: [], sessions: 0, mails: 0, seconds: 0, running: false };
        this.phoneWarmups = [...this.phoneWarmups.filter((x) => x.phone_id !== a.id), w];
        this.emit("phone-warmup-changed", { id: a.id });
        return cloneJSON(w);
      }
      case "phone_warmup_op": {
        const w = this.phoneWarmups.find((x) => x.phone_id === a.id);
        if (!w) throw new Error("This phone has no Gmail warm-up");
        switch (a.op) {
          case "delete": this.phoneWarmups = this.phoneWarmups.filter((x) => x !== w); return null;
          case "pause": w.state = "paused"; w.note = "Paused by you."; break;
          case "resume": w.state = "active"; w.held = null; w.note = null; w.next_at = at(2 * 60); break;
          case "stop": w.state = "stopped"; w.next_at = null; break;
          case "upkeep_on": case "upkeep_off": w.upkeep = a.op === "upkeep_on"; break;
          case "run_now": {
            w.running = true;
            setTimeout(() => {
              w.running = false;
              w.sessions += 1;
              w.mails += 2;
              w.visits.push({ at: isoString(new Date()), state: "ok", detail: "", mails: 2, seconds: 190 });
              w.next_at = at(86400);
              this.emit("phone-warmup-changed", { id: a.id });
            }, 3000);
            break;
          }
        }
        this.emit("phone-warmup-changed", { id: a.id });
        return cloneJSON(w);
      }
      case "phone_link_take": {
        const m = this.mobilerunProxies.find((x) => x.id === a.proxy_id);
        let kept = a.pool_id ? this.pool.find((x) => x.id === a.pool_id) : this.pool.find((x) => x.mobilerun_id === m?.id);
        if (!kept && m) {
          kept = { id: `x${++this.made + 100}`, address: `socks5://${m.username}:demo@${m.host}:${m.port}`, change_url: "", created_at: isoString(new Date()), check: null, name: m.name, mobilerun_id: m.id };
          this.pool.push(kept);
        }
        if (!kept) throw new Error("Choose the proxy this phone goes online through");
        kept.phone_id = a.id as string;
        const taken = cloneJSON(kept);
        return sleep(600).then(() => taken);
      }
      case "phone_countries":
        return [{ code: "de", name: "Germany" }, { code: "in", name: "India" }, { code: "gb", name: "United Kingdom" }, { code: "us", name: "United States" }];
      // Cloud browsers (Clearcote + Bright Data)
      case "cloud_list": {
        const hasCc = this.settings.clearcote_api_key !== "";
        const hasBd = this.settings.brightdata_username !== "" && this.settings.brightdata_password !== "";
        if (!hasCc && !hasBd) throw new Error("Add your Clearcote API key or Bright Data Browser API credentials in Settings → Licenses to use cloud browsers.");
        return {
          ...(hasCc ? { balanceEur: 4.2913 } : {}),
          providers: { clearcote: hasCc, brightdata: hasBd },
          sessions: cloneJSON(this.cloudSessions),
        };
      }
      case "cloud_get":
        return cloneJSON(this.cloudSessions.find((x) => x.id === a.id) ?? { id: a.id, status: "ended" });
      case "cloud_create": {
        const spec = a.browser as unknown as NewCloudBrowser;
        const isBd = spec.provider === "brightdata";
        const made: CloudSession[] = Array.from({ length: spec.count || 1 }, (_, i) => {
          const bdDeviceLabel = isBd && spec.bd_device
            ? spec.bd_device === "random"
              ? pickRandomBdDevice().label
              : BD_DEVICE_PRESETS.find((p) => p.id === spec.bd_device)?.label
            : undefined;
          return {
            id: `${isBd ? "bd" : "bs"}_${Math.random().toString(36).slice(2, 12)}`,
            provider: isBd ? "brightdata" : "clearcote",
            status: "starting",
            note: spec.name ? (spec.count > 1 ? `${spec.name} ${i + 1}` : spec.name) : undefined,
            country: spec.country || undefined,
            state: spec.state || undefined,
            city: spec.city || undefined,
            zip: isBd ? spec.zip || undefined : undefined,
            asn: isBd ? spec.asn || undefined : undefined,
            sticky: spec.sticky || undefined,
            device: isBd ? bdDeviceLabel : undefined,
            createdAt: isoString(new Date()),
            masq_held: "connecting" as const,
            keepAlive: isBd ? false : spec.keep_running,
            ...(isBd ? { maxMinutes: spec.minutes ?? 60 } : {}),
          };
        });
        this.cloudSessions.unshift(...made);
        setTimeout(() => {
          for (const m of made) {
            m.status = "running";
            m.masq_held = "connected";
            this.emit("cloud-changed", { id: m.id });
          }
        }, 2500);
        return made;
      }
      case "cloud_inspect_url":
        return { url: `https://brd.superproxy.io/devtools/inspect?session=${String(a.id)}` };
      case "cloud_stop": {
        const x = this.cloudSessions.find((s) => s.id === a.id);
        if (x) {
          x.status = "ended";
          x.endedAt = isoString(new Date());
          x.reason = "stopped";
          delete x.masq_held;
        }
        return null;
      }
      case "cloud_label": {
        const x = this.cloudSessions.find((s) => s.id === a.id);
        if (x) x.note = String(a.name).trim() || null;
        return cloneJSON(x ?? { id: a.id });
      }
      case "cloud_attach":
        return null;
      case "cloud_live_start": {
        clearInterval(this.liveTimer);
        const generation = ++this.liveGeneration;
        const id = a.id as string;
        let frame = 0;
        const send = () => void fakeScreen("https://shop.example.com/collections/trail", frame++).then((png) => this.emit("cloud-frame", { id, generation, jpeg: png }));
        setTimeout(() => {
          this.emit("cloud-live", { id, generation, info: { url: "https://shop.example.com/collections/trail", title: "Trail shoes · Example Shop", tabs: 2 } });
          send();
        }, 300);
        this.liveTimer = setInterval(send, 1000);
        return { generation, interactive: a.control === true };
      }
      case "cloud_live_send":
        return null;
      case "cloud_live_stop":
        clearInterval(this.liveTimer);
        return null;
      case "cloud_tabs":
        if (this.cloudSessions.find((s) => s.id === a.id)?.masq_held !== "connected") throw new Error("Masq isn't connected to this browser");
        return [{ id: "T1", title: "Trail shoes · Example Shop", url: "https://shop.example.com/collections/trail" }, { id: "T2", title: "Your basket", url: "https://shop.example.com/basket" }];
      case "cloud_tab":
        return null;
      case "cloud_share":
        return { url: `https://www.clearcotelabs.com/s/${String(a.id)}#t=demo${a.control ? "&control=1" : ""}`, expiresAt: at(Number(a.minutes) * 60) };
      case "cloud_events":
        return [
          { seq: 1, at: ago(42 * 60), type: "session.started", data: {} },
          { seq: 2, at: ago(41 * 60), type: "navigation", data: { url: "https://shop.example.com/" } },
          { seq: 3, at: ago(40 * 60), type: "checkbox", data: {} },
          { seq: 4, at: ago(30 * 60), type: "navigation", data: { url: "https://shop.example.com/collections/trail" } },
          { seq: 5, at: ago(12 * 60), type: "slider", data: {} },
        ];
      case "cloud_save_recording":
        return 48_000_000;
      case "cloud_profiles":
        return cloneJSON(this.cloudLogins);
      case "cloud_profile_delete":
        this.cloudLogins = this.cloudLogins.filter((l) => l.name !== a.name);
        return null;
      case "cloud_import_cookies": {
        const name = String(a.name);
        if (!this.cloudLogins.some((l) => l.name === name)) this.cloudLogins.push({ name, cookies: 0, domains: [], updatedAt: isoString(new Date()) });
        const l = this.cloudLogins.find((x) => x.name === name)!;
        l.cookies = Number(l.cookies ?? 0) + 58;
        l.updatedAt = isoString(new Date());
        return { name, imported: 58 };
      }
      case "cloud_cookies_to_profile":
        return { imported: 131 };
      case "cloud_runs":
        return cloneJSON(this.cloudRuns);
      case "cloud_run_create": {
        const spec = a.run as unknown as NewCloudRun;
        const r: CloudRun = { id: `run_${Math.random().toString(36).slice(2, 6)}`, status: "running", task: spec.task, createdAt: isoString(new Date()) };
        this.cloudRuns.unshift(r);
        setTimeout(() => Object.assign(r, { status: "succeeded", usage: { costEur: 0.012 }, result: { status: "done", markdown: "Done: the page says the plan is **Pro**." } }), 6000);
        return cloneJSON(r);
      }
      case "cloud_run_get":
        return cloneJSON(this.cloudRuns.find((r) => r.id === a.id) ?? { id: a.id });
      case "cloud_run_cancel": {
        const r = this.cloudRuns.find((x) => x.id === a.id);
        if (r) r.status = "cancelled";
        return null;
      }
      case "cloud_handoff_done": {
        const r = this.cloudRuns.find((x) => x.status === "waiting_for_human");
        if (r) {
          r.status = "running";
          delete r.handoff;
        }
        return null;
      }
      case "arrange_windows":
        return (a.ids as string[]).filter((id) => this.profiles.find((p) => p.id === id)?.engine === "aliasmode-firefox")
          .map((id) => [id, "AliasMode Firefox windows can't be moved by Masq"]);

      // Automations
      case "list_flows":
        return this.flows;
      case "save_flow": {
        const flow = cloneJSON(a.flow as Flow);
        if (flow.id === "") flow.id = this.id("f");
        const i = this.flows.findIndex((f) => f.id === flow.id);
        if (i >= 0) this.flows[i] = flow;
        else this.flows.push(flow);
        return flow;
      }
      case "delete_flow":
        this.flows = this.flows.filter((f) => f.id !== a.id);
        return null;
      case "list_profile_traffic":
        return {};
      case "reset_profile_traffic":
        return null;
      case "list_flow_versions":
        return [];
      case "restore_flow_version":
        throw new Error("No version to restore in demo mode.");
      case "list_flow_trash":
        return [];
      case "restore_deleted_flow":
      case "purge_deleted_flow":
        return null;
      case "empty_flow_trash":
        return 0;
      case "retry_failed_run":
        throw new Error("No failed run to retry in demo mode.");
      case "cleanup_scan":
        return sleep(500).then(() => ({ items: this.unused }));
      case "cleanup_delete": {
        const picks = (a.items as { kind: string; id: string }[]).map((p) => `${p.kind}:${p.id}`);
        const gone = this.unused.filter((i) => picks.includes(`${i.kind}:${i.id}`));
        this.unused = this.unused.filter((i) => !gone.includes(i));
        const trash = (i: CleanupItem) => i.kind === "profile" || i.id.startsWith("profile:");
        return sleep(900).then(() => ({
          deleted: gone.length,
          freed: gone.filter((i) => !trash(i)).reduce((n, i) => n + (i.bytes ?? 0), 0),
          trashed: gone.filter(trash).reduce((n, i) => n + (i.bytes ?? 0), 0),
          failed: [],
        }));
      }
      case "check_flow":
        return [];
      case "flow_inputs":
        return this.inputs;
      case "save_flow_inputs":
        for (const [id, vars] of Object.entries(a.rows as Record<string, JSONObject>)) this.inputs[id] = { vars, store: this.inputs[id]?.store ?? {} };
        return null;
      case "run_flow": {
        const asked = a.request as { flow: Flow; profile_ids: string[]; phone_ids?: string[]; cloud_ids?: string[] };
        // As the core: a phone stands in a run as "phone:<its id>", a cloud browser as "cloud:<its id>".
        const req = { ...asked, profile_ids: [...asked.profile_ids, ...(asked.phone_ids ?? []).map((id) => `phone:${id}`), ...(asked.cloud_ids ?? []).map((id) => `cloud:${id}`)] };
        const id = this.id("r");
        const names = (pid: string) =>
          this.profiles.find((p) => p.id === pid)?.name ?? this.phones.find((p) => `phone:${p.id}` === pid)?.name ??
          this.cloudSessions.find((c) => `cloud:${c.id}` === pid)?.note?.toString() ?? pid;
        this.runs.unshift({
          flowId: req.flow.id,
          summary: {
            id, flow_name: req.flow.name, trigger: "manual", started_at: ago(0), status: "done",
            items: req.profile_ids.map((pid) => ({ profile_id: pid, profile_name: names(pid), status: "ok", note: null, error: null })),
          },
          run: {
            id, status: "done",
            items: req.profile_ids.map((pid) => ({ profile_id: pid, profile_name: names(pid), status: "ok", note: null, error: null, started_at: ago(0), step: null, steps_run: 0, log: [], outputs: null, screenshot: null })),
          },
        });
        return id;
      }
      case "control_run":
      case "stop_run":
        return null;
      case "list_runs":
        return this.runs.filter((r) => a.flow_id == null || r.flowId === a.flow_id).map((r) => r.summary);
      case "list_search_events":
        return [];
      case "clear_search_events":
        return 0;
      case "list_search_proxy_health":
        return [];
      case "search_queue_seed":
        return { total: 0, pending: 0, leased: 0, done: 0, added: 0 };
      case "search_queue_claim":
        return null;
      case "search_queue_complete":
        return false;
      case "search_queue_status":
        return { total: 0, pending: 0, leased: 0, done: 0 };
      case "search_queue_reset":
        return 0;
      case "get_run": {
        const r = this.runs.find((x) => x.summary.id === a.id);
        if (!r?.run) throw new Error("No such run.");
        return r.run;
      }
      case "list_schedules":
        return this.schedules;
      case "save_schedule": {
        const s = cloneJSON(a.schedule as Schedule);
        if (s.id === "") s.id = this.id("s");
        const i = this.schedules.findIndex((x) => x.id === s.id);
        if (i >= 0) this.schedules[i] = s;
        else this.schedules.push(s);
        return null;
      }
      case "delete_schedule":
        this.schedules = this.schedules.filter((s) => s.id !== a.id);
        return null;
      case "list_plans":
        return this.plans;
      case "save_plan": {
        const p = cloneJSON(a.plan as Plan);
        if (p.id === "") p.id = this.id("pl");
        if (p.name.trim() === "") p.name = "Untitled plan";
        const i = this.plans.findIndex((x) => x.id === p.id);
        if (i >= 0) this.plans[i] = p;
        else this.plans.push(p);
        return p;
      }
      case "delete_plan":
        this.plans = this.plans.filter((p) => p.id !== a.id);
        this.schedules = this.schedules.filter((s) => s.plan_id !== a.id);
        return null;
      case "start_plan": {
        const plan = this.plans.find((p) => p.id === a.id);
        if (!plan) throw new Error("That run plan no longer exists");
        const id = this.id("pr");
        this.planRuns.unshift({
          id, plan_id: plan.id, plan_name: plan.name, trigger: "manual", started_at: new Date().toISOString(), status: "running", stage: 0, waiting_until: null, note: null,
          stages: plan.stages.map((s, i) => ({ flow_id: s.flow_id, flow_name: this.flows.find((f) => f.id === s.flow_id)?.name ?? "Flow", status: i === 0 ? "running" : "waiting", run_id: null, ids: s.who === "chosen" ? s.profile_ids : [], passed: [], failed: [], note: null })),
        });
        return id;
      }
      case "stop_plan": {
        const r = this.planRuns.find((x) => x.id === a.run_id);
        if (r) {
          r.status = "stopped";
          r.ended_at = new Date().toISOString();
          for (const s of r.stages) if (s.status === "running" || s.status === "waiting") s.status = "stopped";
        }
        return null;
      }
      case "list_plan_runs":
        return this.planRuns.filter((r) => a.plan_id == null || r.plan_id === a.plan_id);
      case "record_start":
      case "record_stop":
      case "record_pause":
      case "pick_cancel":
        return null;
      case "pick_element":
      case "pick_point":
      case "scrape_pick":
        return null; // picking is cancelled: there is no browser to click in
      case "scrape_preview":
        return previewRows;
      case "scrape_detect":
        return { url: "https://shop.example.com/catalog?page=1", title: "Catalog page 1 - Shop", found: [] };
      case "test_element":
        return { found: true, matches: 1, way: 1, ways: 1, title: "Catalog page 1 - Shop", url: "https://shop.example.com/catalog?page=1" };
      case "ai_look":
        return {
          url: "https://shop.example.com/login", title: "Sign in - Shop", text: "Sign in to your account Email Password Remember me Sign in",
          tabs: [{ number: 1, title: "Sign in - Shop", url: "https://shop.example.com/login", front: true }], view: [1280, 800], scroll: [0, 800],
          items: [
            { target: { by: [{ label: "Email", exact: true }, { css: "#email" }], name: "Email field" }, tag: "input", type: "email", role: "textbox", field: true, box: [480, 260, 320, 36] },
            { target: { by: [{ label: "Password", exact: true }, { css: "#pw" }], name: "Password field" }, tag: "input", type: "password", role: "textbox", field: true, secret: true, box: [480, 320, 320, 36] },
            { target: { by: [{ role: "button", name: "Sign in", exact: true }, { css: "form > button" }], name: '"Sign in" button' }, tag: "button", role: "button", box: [480, 400, 320, 40] },
          ],
        };
      case "ai_try":
        return { status: "ok", error: null, outputs: {}, steps_run: (a.flow as Flow).steps.length };
      case "ai_stop":
        return null;

      // Other AIs
      case "claude_check_key":
        return sleep(150).then(() => ({ problem: null }));
      case "ai_test": {
        const c = a.connection as AiConnection;
        return sleep(this.screen === "settings-ai-testing" ? 600000 : 900).then(() => {
          if (c.provider === "ollama") return { ok: false, error: "Nothing answered at http://localhost:11434. Is Ollama open?", json_mode: null, vision: null, models: [], reply_ms: null };
          if (c.key === "" && c.provider !== "lmstudio" && c.provider !== "custom") return { ok: false, error: "The key was refused (401). Check it was pasted whole." };
          return { ok: true, error: null, json_mode: "schema", vision: c.provider !== "deepseek", models: mockModels(c.provider), reply_ms: 1180 };
        });
      }
      case "ai_models":
        return sleep(400).then(() => ({ models: mockModels((a.connection as AiConnection).provider) }));
      case "ai_ask":
        return sleep(1500).then(() => ({ value: null, text: "", provider: "gemini", model: "gemini-flash-latest", cost: 0.002 }));
      case "ollama_state":
      case "ollama_set": {
        if (method === "ollama_set") mockOllamaOn = a.on === true;
        const st = { address: "http://localhost:11434", installed: true, how: "brew", on: mockOllamaOn, version: mockOllamaOn ? "0.40.22" : null,
                     loaded: mockOllamaOn ? [{ name: "qwen3.5:9b-64k", bytes: 8_200_000_000 }] : [], at_login: mockOllamaOn };
        return sleep(method === "ollama_set" ? 1500 : 100).then(() => st);
      }
      case "ai_chat": {
        // The flow maker on another AI: adds a step once, then says what it did.
        const msgs = ((a.body as { messages?: { role: string }[] }).messages ?? []);
        const answered = msgs.some((m) => m.role === "tool");
        const message = answered
          ? { role: "assistant", content: "I added a **Go to** step for google.com. Next I would look at the page to find the search box." }
          : { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "edit_flow", arguments: JSON.stringify({ summary: "Open Google", ops: [{ op: "add", steps: [{ type: "goto", p: { url: "https://www.google.com" } }] }] }) } }] };
        return sleep(900).then(() => ({ choices: [{ message, finish_reason: answered ? "stop" : "tool_calls" }], usage: { prompt_tokens: 15800, completion_tokens: 90 } }));
      }

      // Accounts
      case "list_accounts":
        return this.accounts.filter((x) => (a.profile == null || x.profile_id === a.profile) && (a.site == null || x.site === a.site));
      case "delete_account":
        this.accounts = this.accounts.filter((x) => x.id !== a.id);
        this.emit("accounts-changed", { profile: null });
        return null;
      case "account_password": {
        const sec = this.accountSecrets[String(a.id)];
        if (!sec) throw new Error("This account has no saved login. It may have stopped before a password was chosen.");
        const t = Math.floor(Date.now() / 30000);
        return { username: sec.username, password: sec.password, code: sec.totp ? String((t * 7919) % 1000000).padStart(6, "0") : null };
      }
      case "export_accounts":
        return sleep(300).then(() => null);
      case "signup_start": {
        const pid = String(a.profile), url = String(a.url);
        const site = url.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
        if (this.accounts.some((x) => x.profile_id === pid && x.site === site && x.status !== "failed")) throw new Error(`This profile already has an account on ${site}. One account per site per profile.`);
        const run = this.id("r");
        const now = ago(0);
        this.accounts.unshift({
          id: this.id("a"), profile_id: pid, profile_name: this.profiles.find((p) => p.id === pid)?.name ?? pid, site, url, email: "", username: "", status: "working",
          note: "Looking round the site", screen: "", suggestion: "", country: "US", trail: [], health: "", checked_at: "", verified_at: "", has_totp: false, shots: [],
          created_at: now, updated_at: now,
        });
        this.emit("accounts-changed", { profile: pid });
        return run;
      }
      case "signup_sites_start": {
        const pid = String(a.profile);
        const now = ago(0);
        for (const url of (a.urls as string[]) ?? []) {
          const site = url.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
          if (this.accounts.some((x) => x.profile_id === pid && x.site === site && x.status !== "failed")) continue;
          this.accounts.unshift({
            id: this.id("a"), profile_id: pid, profile_name: this.profiles.find((p) => p.id === pid)?.name ?? pid, site, url, email: "", username: "", status: "working",
            note: "Waiting its turn", screen: "", suggestion: "", country: "US", trail: [], health: "", checked_at: "", verified_at: "", has_totp: false, shots: [],
            created_at: now, updated_at: now,
          });
        }
        this.emit("accounts-changed", { profile: pid });
        return this.id("r");
      }
      case "account_check_start":
      case "login_start":
        return this.id("r");
      case "signup_routes":
        return [{ site: "notes.example", screens: ["email", "code", "details", "onboarding"], updated_at: ago(5 * 86400) }];
      case "signup_route_delete":
        return null;
      case "run_answer": {
        for (const r of this.runs) for (const it of r.run?.items ?? []) if (r.summary.id === a.run && it.profile_id === a.profile) it.status = "running";
        for (const r of this.runs) for (const it of r.summary.items) if (r.summary.id === a.run && it.profile_id === a.profile) {
          it.status = a.value === "stop" ? "failed" : "running";
          it.note = null;
        }
        this.emit("runs-changed", null);
        return null;
      }
      default:
        return null; // as MasqShots: anything else is answered with nothing
    }
  }
}

/** What a run waiting on the AI's idea holds in its message. */
function rescueMessage(): string {
  return JSON.stringify({
    screen: "details", why: "Two buttons both say Continue, and the first did nothing.",
    suggestion: "Press the blue Continue under the form, not the one in the cookie bar.", action: "click",
  });
}

/** A sign-up run, waiting on the person's answer to the AI's idea. */
function rescueRun(pid: string, name: string): MockRun {
  const note = `Paused: ${rescueMessage()}`;
  return {
    flowId: "",
    summary: { id: "r9", flow_name: "Sign up on crm.example.io", trigger: "manual", started_at: ago(300), status: "running", items: [{ profile_id: pid, profile_name: name, status: "paused", note, error: null }] },
    run: { id: "r9", status: "running", items: [{ profile_id: pid, profile_name: name, status: "paused", note, error: null, started_at: ago(300), step: null, steps_run: 1, log: [], outputs: null, screenshot: null }] },
  };
}

/** What a provider's model list says, here. */
function mockModels(provider: string): string[] {
  switch (provider) {
    case "openai": return ["gpt-5.2-mini", "gpt-5.2", "gpt-4.1-mini"];
    case "gemini": return ["gemini-flash-latest", "gemini-pro-latest", "gemini-flash-lite-latest"];
    case "ollama": return ["qwen3.5:9b", "qwen3.5:9b-16k", "gemma4:e4b"];
    default: return [`${provider}-large`, `${provider}-small`];
  }
}

const previewRows: JSONValue = {
  url: "https://shop.example.com/catalog?page=1", title: "Catalog page 1 - Shop", items: 24, kept: 24,
  found: { title: 24, price: 24, link: 24, image: 0 },
  rows: [
    { title: "Lamp", price: 1010.5, link: "https://shop.example.com/item/1", image: "" },
    { title: "Desk", price: 14.99, link: "https://shop.example.com/item/2", image: "" },
  ],
};

// MARK: Named screens

const editorTabs = ["identity", "network", "hardware", "behavior", "compatibility", "extensions", "warmup", "logins", "data"] as const;

function sampleLogins(): (Login & { password: string; totp: string | null })[] {
  const at = "2026-11-20T10:00:00Z";
  const l = (id: string, site: string, username: string, password: string, totp: string | null, note = "") =>
    ({ id, profile_id: "p5", site, username, note, has_password: password !== "", has_totp: totp !== null, created_at: at, updated_at: at, password, totp });
  return [
    l("l1", "accounts.google.com", "contoso.ops@gmail.com", "W1nter-Harbor-42", "JBSWY3DPEHPK3PXP", "Recovery: ops@contoso.example"),
    l("l2", "amazon.com", "contoso.ops@gmail.com", "Q7!mangoes-drift", "KRUGS4ZANFZSAYJA"),
    l("l3", "facebook.com", "+1 415 555 0142", "pebble.Lantern.88", null),
    l("l4", "shopify.com", "orders@contoso.example", "", "MFRGGZDFMZTWQ2LK", "Passkey on the phone; code for backup"),
  ];
}

/** Types into the open sheet's field with this accessible name, as a person would (React sees an input event). */
function typeInSheet(label: string, text: string): void {
  const field = document.querySelector<HTMLInputElement>(`.m-sheet input[aria-label="${label}"]`);
  if (!field) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Presses the open sheet's button with these words. */
function pressInSheet(words: string): void {
  const button = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet button")].find((b) => b.textContent?.trim() === words);
  button?.click();
}

/** Sets up a named screen once the app has loaded (MasqShots's screens). */
export async function applyScreen(app: AppModel, name: string): Promise<void> {
  const backend = app.api.backend as MockBackend;
  const flows = app.flows;
  const open = async (id: string) => {
    flows.select(id);
    await sleep(300);
  };
  const pickNth = (n: number) => {
    const id = backend.marks.steps?.[n - 1];
    if (id) flows.pick(id);
  };
  const nth = (prefix: string) => Number(name.slice(prefix.length)) || 1;

  if (name.startsWith("cleanup")) {
    if (name === "cleanup-empty") backend.unused = [];
    app.show({ kind: "cleanup" });
    if (name === "cleanup-ask" || name === "cleanup-chosen") {
      await sleep(1000);
      for (const t of [...document.querySelectorAll<HTMLElement>(".cu-all .m-check")].slice(0, 2)) t.click();
      await sleep(50);
      if (name === "cleanup-ask") [...document.querySelectorAll<HTMLButtonElement>(".cu-bar button")].find((b) => b.textContent?.startsWith("Delete"))?.click();
    }
    return;
  }
  if (name.startsWith("proxies")) {
    if (name === "proxies-none") backend.pool = [];
    await app.loadProxyPool();
    app.show({ kind: "proxies" });
    if (name === "proxies-add") app.sheet = { kind: "addProxies" };
    if (name === "proxies-link") app.sheet = { kind: "changeIp", id: "x4" };
    if (name.startsWith("proxies-phone")) app.sheet = { kind: "changeIp", id: name === "proxies-phone" ? "x8" : "x7" };
    if (name === "proxies-mobilerun") app.sheet = { kind: "mobilerunProxies" };
    if (name === "proxies-mobilerun-nokey") {
      backend.settings.mobilerun_keys = [];
      backend.settings.mobilerun_key = "";
      app.sheet = { kind: "mobilerunProxies" };
    }
    if (name === "proxies-mobilerun-new") app.sheet = { kind: "newMobilerunProxy" };
    return;
  }
  if (name === "profile-mobilerun-proxy") {
    app.openProfile("p1");
    app.tab = "network";
    app.sheet = { kind: "newMobilerunProxy", profileId: "p1" };
    return;
  }
  if (name === "profile-check" || name === "profile-check-running") {
    app.openProfile("p1");
    app.tab = "network";
    app.sheet = { kind: "check", id: "p1" };
    return;
  }
  if (name.startsWith("backup") || (name.startsWith("restore") && name !== "restore-undone")) {
    if (name.startsWith("backup-all")) app.sheet = { kind: "backupAll" };
    else if (name.startsWith("backup")) app.sheet = { kind: "backup", ids: name === "backup-several" ? ["p1", "p2", "p5"] : ["p5"] };
    else if (name === "restore-quitting") {
      // A restore going on, and Quit asked meanwhile: the sheet says what the quit waits for.
      app.sheet = { kind: "restore", file: "/Users/ana/Documents/Masq 2026-12-10.masqbackup" };
      app.restoring = true;
      app.quitAfterRestore = () => {};
    } else if (name === "restore-all") app.sheet = { kind: "restore", file: "/Users/ana/Documents/Masq 2026-12-10.masqbackup" };
    else app.sheet = { kind: "restore" };
    // Running, and what a whole backup or restore tells at the end: typed in and pressed as a person would, the
    // save dialog answered with a made-up path.
    if (name === "backup-running" || name === "backup-all-running" || name === "backup-all-locked") {
      browserDialogs.savePath = (fallback) => `/Users/ana/Documents/${fallback ?? "Masq.masqbackup"}`;
      await sleep(200);
      typeInSheet("Password", "correct horse");
      typeInSheet("Password again", "correct horse");
      await sleep(100);
      pressInSheet("Choose Where to Save…");
      if (name === "backup-all-locked") await sleep(1500);
    } else if (name === "restore-all") {
      await sleep(200);
      typeInSheet("Password", "correct horse");
      await sleep(100);
      pressInSheet("Restore");
      await sleep(1500);
    }
    return;
  }
  if (name.startsWith("logins")) {
    if (name === "logins-none") backend.logins = [];
    app.openProfile("p5");
    app.tab = "logins";
    if (name === "logins-add") app.sheet = { kind: "login", profileId: "p5" };
    if (name === "logins-edit") app.sheet = { kind: "login", profileId: "p5", login: backend.logins.find((x) => x.id === "l1") };
    return;
  }
  if (name === "proxy-sheet-pool") {
    await app.loadProxyPool();
    app.sheet = { kind: "proxy", ids: ["p3", "p6"] };
    return;
  }
  if (name.startsWith("profile-")) {
    const rest = name.slice("profile-".length);
    if (rest === "warmup-new") {
      app.openProfile("p1");
      app.tab = "warmup";
      return;
    }
    if (rest === "hardware-firefox" || rest === "hardware-clearcote") {
      app.openProfile(rest === "hardware-firefox" ? "p3" : "p4");
      app.tab = "hardware";
      app.setField("screen_w", 1680);
      app.setField("screen_h", 1050);
      return;
    }
    const tab = editorTabs.find((t) => t === rest) ?? "identity";
    app.openProfile(tab === "warmup" ? "p2" : tab === "compatibility" || tab === "identity" ? "p1" : "p5");
    app.tab = tab;
    if (tab === "network") {
      app.setField("proxy", "http://customer-me-sessid-0123456789:pw@pr.example.com:7777");
      app.setField("geoip", false);
    }
    if (tab === "hardware") app.setField("gpu_mode", "custom");
    return;
  }
  if (name === "flow-picture-big") {
    app.show({ kind: "flows" });
    await open(flows.flows[0]?.id ?? "");
    const png = flows.draft ? (await import("./views/FlowEditor")).stepPicturePNG(flows.draft.steps[0]) : undefined;
    if (png !== undefined) flows.sheet = { kind: "picture", png };
    return;
  }
  if (name.startsWith("flow-random-") || name.startsWith("flow-hold-") || name.startsWith("flow-picture-") || name.startsWith("flow-blocks-")) {
    app.show({ kind: "flows" });
    await open(flows.flows[0]?.id ?? "");
    pickNth(nth(name.slice(0, name.lastIndexOf("-") + 1)));
    return;
  }
  if (name.startsWith("flow-scraper-")) {
    app.show({ kind: "flows" });
    await open("f30");
    if (name === "flow-scraper-sheet") {
      const rows = backend.marks.steps?.[1];
      if (rows) {
        flows.pick(rows);
        flows.setUpScraper(rows);
      }
    } else {
      pickNth(nth("flow-scraper-") + 1);
    }
    return;
  }
  if (name.startsWith("settings-telegram")) {
    // settings-telegram: nothing set up; -linked: a bot on with an account linked; -code: and a code waiting.
    if (name !== "settings-telegram") {
      Object.assign(backend.settings, { telegram_enabled: true, telegram_token: "7712345678:AAHk3v-demo_token_for_screens_only_x9" });
      backend.telegramUsers = [{ id: 4242, name: "Sam Rivera", username: "sam", linked_at: "2026-12-14T10:00:00Z" }];
      if (name === "settings-telegram-code") backend.telegramCode = "418 302".replace(" ", "");
    }
    openSettingsAt("telegram");
    app.show({ kind: "settings" });
    return;
  }
  if (name === "settings-ai-new" || name === "settings-ai-test") {
    openSettingsAt("ai");
    app.show({ kind: "settings" });
    await sleep(150);
    if (name === "settings-ai-new" && app.settingsDraft) {
      app.settingsDraft.ai_connections = [...app.settingsDraft.ai_connections, newConnection("custom", app.settingsDraft.ai_connections)];
      await sleep(100);
      document.querySelector(".m-formpage")?.scrollTo({ top: 99999 });
      const panels = document.querySelectorAll(".m-panel");
      panels[panels.length - 3]?.scrollIntoView({ block: "start" });
    }
    if (name === "settings-ai-test") {
      const panels = [...document.querySelectorAll<HTMLElement>(".m-panel")];
      const gemini = panels.find((p) => p.querySelector(".m-panel-title")?.textContent === "Gemini");
      gemini?.scrollIntoView({ block: "start" });
      [...(gemini?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent?.trim() === "Test")?.click();
    }
    return;
  }
  if (name.startsWith("settings") && name !== "settings-unsaved") {
    const tab = name.includes("browsers") ? "browsers" : name === "settings-ai" ? "ai" : name === "settings-signup" ? "signup" : name === "settings-captcha" ? "captcha" : name.includes("api") ? "api" : name.includes("backup") ? "backup" : "licenses";
    openSettingsAt(tab);
    app.show({ kind: "settings" });
    return;
  }
  if (name.startsWith("accounts")) {
    if (name === "accounts-none") backend.accounts = [];
    if (name === "accounts-rescue") backend.runs.unshift(rescueRun("p4", "Client Northwind"));
    app.show({ kind: "accounts" });
    await app.accounts.load();
    await app.accounts.loadWaits();
    if (name === "accounts-signup") app.sheet = { kind: "signup", profileId: "p2", url: "https://notes.example.com" };
    if (name === "accounts-login") app.sheet = { kind: "accountLogin", id: "a1" };
    if (name === "accounts-delete") app.accounts.deleting = app.accounts.accounts.find((a) => a.id === "a2");
    return;
  }
  if (name === "details-signup" || name === "details-signup-imap") {
    app.openProfile(name === "details-signup" ? "p1" : "p5");
    app.tab = "logins";
    return;
  }
  if (name === "flow-rescue") {
    const r2 = backend.runs.find((r) => r.summary.id === "r2");
    const note = `Paused: ${rescueMessage()}`;
    for (const it of [...(r2?.summary.items ?? []), ...(r2?.run?.items ?? [])]) if (it.profile_id === "p2") it.note = note;
    app.show({ kind: "flows" });
    await open("f1");
    flows.watch("r2", "p2");
    return;
  }
  if (name.startsWith("flow-accounts-")) {
    app.show({ kind: "flows" });
    await open(flows.flows[0]?.id ?? "");
    pickNth(nth("flow-accounts-"));
    return;
  }

  switch (name) {
    case "profiles":
    case "profiles-none":
      return;
    case "profiles-several":
      app.selection = new Set(["p1", "p2", "p5"]);
      app.sortBy("name");
      return;
    case "profiles-narrow":
      app.show({ kind: "group", id: "g1" });
      app.selection = new Set(["p1"]);
      return;
    case "profiles-nomatch":
      app.search = "zzz";
      return;
    case "profiles-google-checking":
      // Three closed profiles' Google sign-in being checked (the check never ends here).
      app.checkGoogle(["p2", "p3", "p6"]);
      return;
    case "phones":
      app.show({ kind: "phones" });
      return;
    case "cloud":
      app.show({ kind: "cloud" });
      return;
    case "cloud-browser":
    case "cloud-control":
      app.show({ kind: "cloud" });
      await app.cloud.load();
      app.cloud.open = "bs_7Qm2kX9aLp";
      if (name === "cloud-control") setTimeout(() => void app.cloud.openLive("bs_7Qm2kX9aLp", true), 200);
      return;
    case "cloud-ended":
      app.show({ kind: "cloud" });
      await app.cloud.load();
      app.cloud.open = "bs_9Lk4vB2dQr";
      return;
    case "cloud-runs":
      app.show({ kind: "cloud" });
      app.cloud.tab = "runs";
      return;
    case "cloud-run":
    case "cloud-run-waiting":
      app.show({ kind: "cloud" });
      app.cloud.tab = "runs";
      await app.cloud.loadRuns();
      app.cloud.openRun = name === "cloud-run" ? "run_8Dq2" : "run_5Kp7";
      return;
    case "cloud-logins":
      app.show({ kind: "cloud" });
      app.cloud.tab = "logins";
      return;
    case "cloud-nokey":
      backend.settings.clearcote_api_key = "";
      app.show({ kind: "cloud" });
      return;
    case "sheet-newcloud":
      app.show({ kind: "cloud" });
      app.sheet = { kind: "newCloudBrowser" };
      return;
    case "sheet-newrun":
      app.show({ kind: "cloud" });
      app.cloud.tab = "runs";
      app.sheet = { kind: "newCloudRun" };
      return;
    case "sheet-cloudlogin":
      app.show({ kind: "cloud" });
      app.cloud.tab = "logins";
      app.sheet = { kind: "cloudLogin" };
      return;
    case "sheet-cloudshare":
      app.show({ kind: "cloud" });
      await app.cloud.load();
      app.cloud.open = "bs_7Qm2kX9aLp";
      app.sheet = { kind: "cloudShare", id: "bs_7Qm2kX9aLp" };
      return;
    case "phone":
      app.show({ kind: "phones" });
      await app.phones.load();
      app.phones.open = "7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61";
      return;
    case "phone-stopped":
      app.show({ kind: "phones" });
      await app.phones.load();
      app.phones.open = "2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19";
      return;
    case "phone-own":
    case "sheet-phonesameip":
    case "sheet-phonenetwork": {
      // Contoso, on and going online through Mobilerun's own connection, with no warm-up yet.
      const contoso = backend.phones.find((p) => p.id === "2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19");
      if (contoso) contoso.state = "ready";
      app.show({ kind: "phones" });
      await app.phones.load();
      app.phones.open = "2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19";
      if (name === "sheet-phonenetwork") app.phones.networkFor = "2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19";
      if (name === "sheet-phonesameip") app.phones.sameIpFor = "2b9d4e10-8a7c-4f21-b3d6-6e5f4a3b2c19";
      return;
    }
    case "phone-iphone":
      app.show({ kind: "phones" });
      await app.phones.load();
      app.phones.open = "4d3c2b1a-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
      return;
    case "phones-nokey":
      backend.settings.mobilerun_keys = [];
      backend.settings.mobilerun_key = "";
      app.show({ kind: "phones" });
      return;
    case "sheet-newphone":
      app.show({ kind: "phones" });
      app.sheet = { kind: "newPhone" };
      return;
    case "phone-recording":
    case "sheet-saverecording": {
      const id = "7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61";
      app.show({ kind: "phones" });
      await app.phones.load();
      app.phones.open = id;
      app.phones.startRecording(id);
      for (const e of recordedPhoneSteps()) app.phones.recorded(e);
      app.phones.noteSkipped("keys");
      if (name === "sheet-saverecording") app.phones.stopRecording();
      return;
    }
    case "sheet-autostop":
    case "sheet-autostop-off":
      app.show({ kind: "phones" });
      await app.phones.load();
      app.phones.open = "7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61";
      if (name === "sheet-autostop-off") {
        const shop = backend.phones.find((p) => p.id === "7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61");
        if (shop) Object.assign(shop, { idle_timeout_source: "device", idle_timeout_minutes: null, idle_timeout_default_minutes: 30 });
        await app.phones.load();
      }
      app.phones.autoStopFor = "7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61";
      return;
    case "profiles-sync":
      app.notify("Launched 2 of 3.\nShop B: All 2 license keys are in use. Stop a profile to launch another.", true);
      return;
    case "first-setup":
      app.firstSetup = { done: 141_000_000, total: 305_000_000, estimated: false, labels: ["AliasMode Chromium", "AliasMode Firefox"] };
      return;
    case "first-setup-keys":
      app.firstSetup = { done: 412_000_000, total: 1_305_000_000, estimated: true, labels: ["AliasMode Chromium", "AliasMode Firefox", "CloakBrowser", "Clearcote"] };
      return;
    case "first-setup-failed":
      app.firstSetup = {
        done: 412_000_000, total: 1_305_000_000, estimated: true, labels: ["AliasMode Chromium", "AliasMode Firefox", "CloakBrowser", "Clearcote"],
        error: "Couldn't download AliasMode Firefox: [Errno 51] Network is unreachable",
      };
      return;
    case "sheet-clear":
      app.selection = new Set(["p1"]);
      app.sheet = { kind: "clear", ids: ["p1", "p3"] };
      return;
    case "sheet-bulk":
      app.sheet = { kind: "bulkCreate" };
      return;
    case "sheet-group":
      app.sheet = { kind: "group", group: app.groups[0] };
      return;
    case "sheet-group-new":
      app.sheet = { kind: "group" };
      return;
    case "sheet-warmup":
      app.sheet = { kind: "warmup", ids: ["p1", "p3"] };
      return;
    case "persona-new":
    case "persona-edit":
      personaScreen.open = name === "persona-new" ? emptyPersona() : cloneJSON(backend.personas[0]);
      app.sheet = { kind: "warmup", ids: ["p1", "p3"] };
      return;
    case "sheet-proxy-one":
      app.sheet = { kind: "proxy", ids: ["p1"] };
      return;
    case "sheet-proxy-several":
      app.sheet = { kind: "proxy", ids: ["p1", "p2", "p3", "p5"] };
      return;
    case "sheet-sync":
      app.sheet = { kind: "sync", ids: ["p1", "p2", "p3", "p6"] };
      return;
    case "alert-delete":
      app.deleting = ["p1"];
      return;
    case "alert-delete-several":
      app.deleting = ["p1", "p2", "p5"];
      return;
    case "alert-reseed":
      app.reseeding = ["p1"];
      return;
    case "alert-unsaved":
      app.openProfile("p1");
      app.setField("name", "Shop A (edited)");
      app.pending = () => app.closeProfile();
      return;
    case "settings-unsaved":
    case "alert-settings":
      openSettingsAt("api");
      app.show({ kind: "settings" });
      await sleep(100);
      if (app.settingsDraft) app.settingsDraft.api_port = 18300;
      if (name === "alert-settings") app.settingsPending = () => app.show({ kind: "all" });
      return;
    case "alert-core-stopped":
      app.coreStopped = true;
      return;
    case "flows":
    case "flows-import":
      app.show({ kind: "flows" });
      return;
    case "flow-steps":
      app.show({ kind: "flows" });
      await open("f1");
      return;
    case "flow-ai-empty":
    case "flow-ai":
    case "flow-ai-question": {
      app.show({ kind: "flows" });
      await open("f1");
      const ai = flows.ai;
      ai.open = true;
      if (name === "flow-ai-empty") return;
      ai.profileId = "p1";
      ai.model = "claude-opus-5-5";
      ai.spent = 0.18;
      ai.busy = true;
      flows.aiMarks = new Set(["sOpen", "sRead"]);
      flows.edit((f) => (f.name = f.name), "name");
      flows.edit((f) => (f.description = "Checks the restock page"), "description");
      ai.items = [
        { kind: "user", id: "u1", text: "Make this sturdier: it fails when the cookie banner shows, and wait for the price instead of a fixed pause." },
        { kind: "note", id: "n1", text: "Looking at the shop page in Shop A first." },
        { kind: "tool", id: "t1", label: "Looked at the page", state: "ok", detail: "Canvas tote – Example Shop" },
        { kind: "text", id: "x1", text: "I see the cookie banner and the price. My plan:\n\n1. Accept the **cookie banner** if it shows (the consent action).\n2. Wait for the price element instead of `wait 5`.\n3. Retry reading the price twice if it flakes." },
        { kind: "tool", id: "t2", label: "Handle the cookie banner and wait for the price", state: "ok" },
        { kind: "change", id: "c1", flowId: "f1", flowName: "Restock check", summary: "Handle the cookie banner and wait for the price", added: 1, changed: 1, removed: 1, marks: ["sOpen", "sRead"] },
        { kind: "tool", id: "t3", label: "Checked the flow", state: "ok", detail: "No problems" },
      ];
      if (name === "flow-ai") {
        ai.items.push({ kind: "approval", id: "a1", title: "Try 3 steps of Restock check in Shop A?", detail: "Claude wants to run these steps in the browser now, from the page it is on. Nothing is saved." });
        ai.waiting = { item: "a1" };
      } else {
        ai.items.push({ kind: "question", id: "q1", question: "The shop also shows a **newsletter pop-up** after a few seconds. What should the flow do with it?", options: ["Close it", "Leave it", "Pause for me"] });
        ai.waiting = { item: "q1" };
      }
      return;
    }
    case "flow-ai-local": {
      // The flow maker on the Ollama connection: a real round through the stand-in ai_chat.
      app.show({ kind: "flows" });
      await open("f1");
      await app.loadSettings();
      const ai = flows.ai;
      ai.open = true;
      ai.choose("c_8d02e7aa");
      ai.input = "";
      await ai.send("Open google.com first.");
      return;
    }
    case "plans":
    case "plans-edit":
    case "plans-new":
    case "plans-none":
      if (name === "plans-none") backend.plans = [];
      app.show({ kind: "plans" });
      await sleep(200);
      if (name === "plans-edit") app.plans.edit("pl1");
      if (name === "plans-new") app.plans.create();
      return;
    case "schedules":
    case "schedule-plan":
    case "schedule-new":
      app.show({ kind: "schedules" });
      await sleep(200);
      if (name === "schedule-plan") app.plans.schedule = { ...app.plans.schedules.find((s) => s.id === "s4")! };
      if (name === "schedule-new") app.plans.schedule = newSchedule("");
      return;
    case "flow-identity-proxy":
    case "flow-identity-seed":
    case "flow-identity-mobilerun":
    case "flow-identity-random": {
      const ids: Record<string, string> = { "flow-identity-proxy": "sProxy", "flow-identity-seed": "sSeed", "flow-identity-mobilerun": "sMr", "flow-identity-random": "sRandom" };
      await app.loadProxyPool();
      app.show({ kind: "flows" });
      await open("f20");
      flows.pick(ids[name]);
      return;
    }
    case "flow-step":
      app.show({ kind: "flows" });
      await open("f1");
      flows.pick("sMissing");
      flows.edit((f) => (f.name = "Restock check (edited)"), "name");
      return;
    case "flow-ai-step": {
      app.show({ kind: "flows" });
      await open("f1");
      flows.edit((f) => {
        f.settings.ai = "local";
        f.steps.push({ id: "sAsk", type: "ai", p: { prompt: "Is this product in stock? Reply yes or no.", answer: "yesno", into: "in_stock" } });
      }, "ai");
      flows.pick("sAsk");
      return;
    }
    case "flow-condition":
    case "flow-call":
    case "flow-browse":
    case "flow-scroll":
    case "flow-loop": {
      const ids: Record<string, string> = { "flow-condition": "sIf", "flow-call": "sCall", "flow-browse": "sBrowse", "flow-scroll": "sScroll", "flow-loop": "sLoop" };
      app.show({ kind: "flows" });
      await open("f1");
      flows.pick(ids[name]);
      return;
    }
    case "flow-running":
      app.show({ kind: "flows" });
      await open("f1");
      flows.selected = ["sOpen", "sRead"];
      flows.watch("r2", "p1");
      await sleep(200);
      flows.live.states = { sCall: "ok", sOpen: "ok", sRead: "running", sMissing: "failed" };
      flows.live.current = "sRead";
      flows.live.lines = [
        { id: "l1", at: new Date(), level: "info", message: "Opened https://shop.example.com/p/118", step: "sOpen" },
        { id: "l2", at: new Date(), level: "warn", message: "The element “Search” wasn't found. Trying again.", step: "sMissing" },
        { id: "l3", at: new Date(), level: "error", message: "The element “Search” wasn't found.", step: "sMissing" },
      ];
      flows.live.vars = [{ name: "item", value: "{\"id\":118,\"name\":\"Canvas tote\"}" }, { name: "price", value: "32.50" }];
      flows.problems = [{ step: "sMissing", message: "Step 3, Type text: the text is empty." }];
      flows.dropLine = 5;
      flows.drag = { kind: "steps", ids: ["sCall"] };
      return;
    case "flow-variables":
    case "flow-data":
    case "flow-schedule":
    case "flow-runs":
      app.show({ kind: "flows" });
      await open("f1");
      flows.tab = name.slice("flow-".length) as "variables" | "data" | "schedule" | "runs";
      return;
    case "flow-schedule-phones":
      app.show({ kind: "flows" });
      await open("f1");
      // One of its phones was deleted at Mobilerun since it was chosen.
      backend.schedules = backend.schedules.map((x) => (x.id === "s3" ? { ...x, phone_ids: [...x.phone_ids, "0d0d0d0d-dead-4bee-8f00-000000000000"] } : x));
      flows.tab = "schedule";
      flows.scheduleToEdit = "s3";
      return;
    case "flow-run":
      app.show({ kind: "flows" });
      await open("f1");
      if (flows.draft) flows.sheet = { kind: "run", flow: flows.draft, stepMode: false };
      return;
    case "flow-run-cloud":
      // Besides those Masq holds: one with Keep running Masq can connect to again, one started elsewhere it can't.
      backend.cloudSessions.push(
        { id: "bs_4Rt6yH8jKl", status: "running", note: "Feed upkeep", country: "fr", city: "Paris", createdAt: ago(3600 * 3), keepAlive: true },
        { id: "bs_6Wq1eR3tYu", status: "running", note: "From a script", country: "us", createdAt: ago(900) },
      );
      app.show({ kind: "flows" });
      await open("f1");
      localStorage.setItem("masq.flow.clouds.f1", JSON.stringify(["bs_7Qm2kX9aLp", "bs_4Rt6yH8jKl"]));
      localStorage.setItem("masq.flow.profiles.f1", JSON.stringify([]));
      if (flows.draft) flows.sheet = { kind: "run", flow: flows.draft, stepMode: false };
      return;
    case "flow-record":
      app.show({ kind: "flows" });
      await open("f1");
      flows.sheet = { kind: "record" };
      return;
    case "flow-variety":
      app.show({ kind: "flows" });
      await open("f9");
      return;
    case "flow-record-phone":
      localStorage.setItem("masq.recorder.on", "phone");
      app.show({ kind: "flows" });
      await open("f1");
      await app.phones.load();
      flows.sheet = { kind: "record" };
      return;
    case "flow-recording-phone": {
      app.show({ kind: "flows" });
      await open("f1");
      await app.phones.load();
      await flows.startPhoneRecording("7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61");
      for (const e of recordedPhoneSteps()) flows.phoneRecorded("7c1e2a90-5b1d-4c37-9a0e-1f2d3c4b5a61", e);
      return;
    }
    case "flow-recording":
    case "flow-recording-paused":
      app.show({ kind: "flows" });
      await open("f1");
      flows.recording = { profileId: "p1", at: { branch: 0, index: 2 }, paused: name === "flow-recording-paused" };
      return;
    case "scrapers":
    case "scrapers-none":
      app.show({ kind: "scrapers" });
      return;
    case "scraper":
    case "scraper-runs":
      app.show({ kind: "scrapers" });
      await open("sc1");
      flows.preview = cloneJSON(previewRows) as unknown as NonNullable<typeof flows.preview>;
      if (name === "scraper-runs") flows.tab = "runs";
      return;
    case "scraper-pages":
      app.show({ kind: "scrapers" });
      await open("sc2");
      return;
  }
}
