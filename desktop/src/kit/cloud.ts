// Cloud browsers: Clearcote's hosted browsers on the person's own account. The core passes Clearcote's answers through
// as Clearcote wrote them (camelCase), adding only `masq_held`; these read them, carefully, since Clearcote may add,
// rename or leave out fields: everything here has a fallback. Also what the sheets send, and the live screen's input.

export type CloudProvider = "clearcote" | "brightdata";

/** Something Clearcote or Bright Data sent: an object of its own fields. */
export type CloudObject = Record<string, unknown>;

/** A cloud browser, as Clearcote or Bright Data lists it. */
export interface CloudSession extends CloudObject {
  id: string;
  provider?: CloudProvider;
  /** "connecting" while Masq connects to the browser it started, "connected" once it holds it. */
  masq_held?: "connecting" | "connected";
}

export interface CloudList {
  balanceEur?: number;
  sessions: CloudSession[];
  providers?: { clearcote: boolean; brightdata: boolean };
  providerErrors?: { clearcote?: string; brightdata?: string };
}

/** Which provider owns a session. */
export function sessionProvider(s: CloudSession): CloudProvider {
  if (s.provider === "brightdata" || s.id.startsWith("bd_")) return "brightdata";
  return "clearcote";
}

export function providerLabel(p: CloudProvider): string {
  return p === "brightdata" ? "Bright Data" : "Clearcote";
}

/** What the New Cloud Browser sheet sends. "" and null leave provider defaults. */
export interface NewCloudBrowser {
  provider?: CloudProvider;
  name: string;
  url: string;
  country: string;
  state: string;
  city: string;
  zip: string;
  asn: string;
  sticky: string;
  proxy_id: string | null;
  bd_device: string;
  device: string;
  brand: string;
  timezone: string;
  locale: string;
  login: string;
  save_login: boolean;
  block_ads: boolean;
  solvers: boolean;
  /** Clearcote clicks "verify you are human" boxes itself. Off: Masq's Solve captcha presses them in flows. */
  box_clicks: boolean;
  record: boolean;
  keep_running: boolean;
  minutes: number | null;
  idle_minutes: number | null;
  max_gb: number | null;
  count: number;
}

export function newCloudBrowser(): NewCloudBrowser {
  return {
    name: "", url: "", country: "", state: "", city: "", zip: "", asn: "", sticky: "", proxy_id: null, bd_device: "", device: "", brand: "", timezone: "", locale: "",
    login: "", save_login: false, block_ads: false, solvers: true, box_clicks: false, record: false, keep_running: false, minutes: null, idle_minutes: null,
    max_gb: null, count: 1,
  };
}

export interface BdDevicePreset {
  id: string;
  label: string;
  category: "Desktop" | "Mobile" | "Tablet";
}

export const BD_DEVICE_PRESETS: BdDevicePreset[] = [
  { id: "desktop-1440", label: "Desktop 1440×900 (Windows)", category: "Desktop" },
  { id: "desktop-1920", label: "Desktop 1920×1080 (Windows)", category: "Desktop" },
  { id: "desktop-mac", label: "MacBook Pro 1512×982 (macOS)", category: "Desktop" },
  { id: "iphone-15-pro", label: "iPhone 15 Pro (iOS)", category: "Mobile" },
  { id: "iphone-14", label: "iPhone 14 (iOS)", category: "Mobile" },
  { id: "pixel-8", label: "Google Pixel 8 (Android)", category: "Mobile" },
  { id: "galaxy-s24", label: "Samsung Galaxy S24 (Android)", category: "Mobile" },
  { id: "ipad-pro", label: "iPad Pro 11\" (iPadOS)", category: "Tablet" },
];

export interface BdLocationPreset {
  country: string;
  state: string;
  city: string;
  zip: string;
  label: string;
}

export const BD_LOCATION_PRESETS: BdLocationPreset[] = [
  { country: "us", state: "ny", city: "new_york", zip: "10001", label: "New York, NY, US" },
  { country: "us", state: "ca", city: "los_angeles", zip: "90001", label: "Los Angeles, CA, US" },
  { country: "us", state: "il", city: "chicago", zip: "60601", label: "Chicago, IL, US" },
  { country: "us", state: "fl", city: "miami", zip: "33101", label: "Miami, FL, US" },
  { country: "us", state: "tx", city: "austin", zip: "73301", label: "Austin, TX, US" },
  { country: "gb", state: "eng", city: "london", zip: "EC1A", label: "London, UK" },
  { country: "gb", state: "eng", city: "manchester", zip: "M1", label: "Manchester, UK" },
  { country: "de", state: "be", city: "berlin", zip: "10115", label: "Berlin, Germany" },
  { country: "de", state: "by", city: "munich", zip: "80331", label: "Munich, Germany" },
  { country: "fr", state: "idf", city: "paris", zip: "75001", label: "Paris, France" },
  { country: "ca", state: "on", city: "toronto", zip: "M5H", label: "Toronto, Canada" },
  { country: "ca", state: "bc", city: "vancouver", zip: "V6B", label: "Vancouver, Canada" },
  { country: "au", state: "nsw", city: "sydney", zip: "2000", label: "Sydney, Australia" },
  { country: "in", state: "mh", city: "mumbai", zip: "400001", label: "Mumbai, India" },
  { country: "in", state: "ka", city: "bengaluru", zip: "560001", label: "Bengaluru, India" },
  { country: "jp", state: "13", city: "tokyo", zip: "100-0001", label: "Tokyo, Japan" },
  { country: "sg", state: "", city: "singapore", zip: "018989", label: "Singapore" },
  { country: "nl", state: "nh", city: "amsterdam", zip: "1012", label: "Amsterdam, Netherlands" },
];

export function pickRandomBdLocation(): BdLocationPreset {
  return BD_LOCATION_PRESETS[Math.floor(Math.random() * BD_LOCATION_PRESETS.length)];
}

export function pickRandomBdDevice(): BdDevicePreset {
  return BD_DEVICE_PRESETS[Math.floor(Math.random() * BD_DEVICE_PRESETS.length)];
}

export interface CloudSecret {
  name: string;
  kind: "value" | "totp";
  value: string;
  sites: string;
}

/** What the New Agent Run sheet sends. */
export interface NewCloudRun {
  task: string;
  url: string;
  schema: string;
  secrets: CloudSecret[];
  max_steps: number | null;
  ask_me: boolean;
  record: boolean;
  country: string;
  login: string;
}

/** A cloud login (Clearcote "profile"): saved cookies and site storage a browser can start with. */
export interface CloudLogin extends CloudObject {
  name: string;
}

export interface CloudRun extends CloudObject {
  id: string;
}

/** A field at a dotted path, or undefined. */
export function pick(o: unknown, path: string): unknown {
  let v: unknown = o;
  for (const k of path.split(".")) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as CloudObject)[k];
  }
  return v;
}

function firstString(o: unknown, ...paths: string[]): string | undefined {
  for (const p of paths) {
    const v = pick(o, p);
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return undefined;
}

function firstNumber(o: unknown, ...paths: string[]): number | undefined {
  for (const p of paths) {
    const v = pick(o, p);
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

/** The browser's name: its label, or a short form of its id. */
export function sessionName(s: CloudSession): string {
  return firstString(s, "note") ?? (sessionProvider(s) === "brightdata" ? `Bright Data ${s.id.replace(/^bd_/, "").slice(-6)}` : `Cloud browser ${s.id.replace(/^bs_/, "").slice(-6)}`);
}

export type CloudPhase = "starting" | "running" | "waiting" | "ended" | "failed";

/** Where a browser is, from Clearcote's status (and Masq's own connection while it starts). */
export function sessionPhase(s: CloudSession): CloudPhase {
  const status = (firstString(s, "status", "state") ?? "").toLowerCase();
  if (["failed", "error", "crashed", "refused"].includes(status)) return "failed";
  if (["ended", "stopped", "closed", "finished", "expired", "cancelled", "canceled", "done", "completed", "terminated"].includes(status)) return "ended";
  if (["waiting_for_human", "handoff"].includes(status) || pick(s, "handoff.state") === "waiting") return "waiting";
  if (["queued", "starting", "pending", "creating", "connecting", "booting"].includes(status) || s.masq_held === "connecting") return "starting";
  if (status === "" && s.masq_held === undefined) return "ended";
  return "running";
}

export function phaseLabel(p: CloudPhase): string {
  switch (p) {
    case "starting": return "Starting";
    case "running": return "Running";
    case "waiting": return "Needs you";
    case "ended": return "Ended";
    case "failed": return "Failed";
  }
}

/** Why a flow can't run on this cloud browser now, or null when it can. Masq runs a flow through its own connection to
 *  the browser, so it must hold it (started from Masq), or be able to connect again (started with Keep running). */
export function cloudCantRun(s: CloudSession): string | null {
  const phase = sessionPhase(s);
  if (phase !== "running") return phaseLabel(phase);
  if (s.masq_held === undefined && !sessionKeepsRunning(s)) return "Started outside Masq";
  return null;
}

/** Whether it still uses (and may bill) anything: it can be stopped. */
export function sessionLive(s: CloudSession): boolean {
  const p = sessionPhase(s);
  return p === "starting" || p === "running" || p === "waiting";
}

export function sessionStarted(s: CloudSession): string | undefined {
  return firstString(s, "startedAt", "createdAt", "created_at", "started_at");
}

export function sessionEnded(s: CloudSession): string | undefined {
  return firstString(s, "endedAt", "stoppedAt", "ended_at");
}

/** Bytes it sent and received: what Clearcote bills. */
export function sessionBytes(s: CloudObject): number | undefined {
  return firstNumber(s, "usage.bytes", "usage.totalBytes", "bytes", "traffic.bytes", "traffic.totalBytes", "usage.trafficBytes", "totalBytes");
}

export function sessionCost(s: CloudObject): number | undefined {
  return firstNumber(s, "costEur", "usage.costEur", "cost.eur", "cost", "usage.eur");
}

/** Where its IP is, as Clearcote reports it: "Munich, Bavaria, DE", or its own proxy. */
export function sessionPlace(s: CloudSession): string | undefined {
  const parts = [firstString(s, "city", "proxy.city", "geo.city"), firstString(s, "state", "proxy.state", "geo.state"),
    firstString(s, "country", "proxy.country", "geo.country", "exitCountry")?.toUpperCase()].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  return firstString(s, "proxy.server", "exitIp", "ip");
}

export function sessionCountry(s: CloudSession): string | undefined {
  return firstString(s, "country", "proxy.country", "geo.country", "exitCountry")?.toLowerCase();
}

export function sessionDevice(s: CloudSession): string | undefined {
  return firstString(s, "device");
}

/** Why it ended, when Clearcote said. */
export function sessionEndReason(s: CloudSession): string | undefined {
  const r = firstString(s, "reason", "endReason", "end_reason", "stopReason");
  if (r === undefined) return undefined;
  const words: Record<string, string> = {
    max_files_size: "Its files passed 1 GB",
    idle: "It sat unused", idle_timeout: "It sat unused", timeout: "Its time ran out", max_seconds: "Its time ran out",
    balance: "The balance ran out", insufficient_balance: "The balance ran out", max_bytes: "It reached its data limit", max_gb: "It reached its data limit",
    client_disconnected: "Its connection closed", disconnected: "Its connection closed", stopped: "Stopped", user: "Stopped",
  };
  return words[r.toLowerCase()] ?? r.replace(/_/g, " ");
}

/** The sites it used most data on: `[{site, bytes}]`, biggest first. */
export function sessionTraffic(s: CloudObject): { site: string; bytes: number }[] {
  const raw = pick(s, "traffic.sites") ?? pick(s, "traffic.top") ?? pick(s, "traffic") ?? pick(s, "topSites") ?? pick(s, "sites");
  const out: { site: string; bytes: number }[] = [];
  if (Array.isArray(raw)) {
    for (const t of raw) {
      const site = firstString(t, "host", "site", "domain", "name");
      const bytes = firstNumber(t, "bytes", "totalBytes", "total");
      if (site !== undefined && bytes !== undefined) out.push({ site, bytes });
    }
  } else if (raw !== null && typeof raw === "object") {
    for (const [site, v] of Object.entries(raw as CloudObject)) {
      const bytes = typeof v === "number" ? v : firstNumber(v, "bytes", "total");
      if (bytes !== undefined && site !== "bytes" && site !== "totalBytes") out.push({ site, bytes });
    }
  }
  return out.sort((a, b) => b.bytes - a.bytes);
}

export interface CloudRecording {
  status: string;
  bytes?: number;
  seconds?: number;
}

export function sessionRecording(s: CloudObject): CloudRecording | undefined {
  const r = pick(s, "recording");
  if (r === null || typeof r !== "object") return undefined;
  return { status: firstString(r, "status") ?? "processing", bytes: firstNumber(r, "bytes"), seconds: firstNumber(r, "durationSec") };
}

export function sessionKeepsRunning(s: CloudObject): boolean {
  return pick(s, "keepAlive") === true || pick(s, "options.keepAlive") === true;
}

/** "512 KB", "1.24 GB". */
export function bytesText(n: number | undefined): string {
  if (n === undefined) return "";
  if (n < 1000) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1000;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u += 1;
  }
  return `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

/** "€4.62"; small amounts keep enough digits to show: "€0.003". */
export function euro(n: number | undefined): string {
  if (n === undefined) return "";
  if (n === 0) return "€0.00";
  if (Math.abs(n) < 0.0001) return n > 0 ? "<€0.0001" : "€0.00";
  if (Math.abs(n) < 0.01) return `€${n.toFixed(4).replace(/(\.\d*?[1-9])0+$/, "$1")}`;
  return `€${n.toFixed(2)}`;
}

// ── agent runs ────────────────────────────────────────────────────────────────────────────────────

export type RunPhase = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "expired";

export function runPhase(r: CloudRun): RunPhase {
  const s = (firstString(r, "status") ?? "").toLowerCase();
  if (s === "waiting_for_human") return "waiting";
  if (["queued", "running", "succeeded", "failed", "cancelled", "expired"].includes(s)) return s as RunPhase;
  if (s === "canceled") return "cancelled";
  return "running";
}

export function runPhaseLabel(p: RunPhase): string {
  switch (p) {
    case "queued": return "Queued";
    case "running": return "Working";
    case "waiting": return "Needs you";
    case "succeeded": return "Done";
    case "failed": return "Failed";
    case "cancelled": return "Cancelled";
    case "expired": return "Not started";
  }
}

export function runActive(r: CloudRun): boolean {
  const p = runPhase(r);
  return p === "queued" || p === "running" || p === "waiting";
}

export function runTask(r: CloudRun): string {
  return firstString(r, "task", "input.task", "config.task") ?? "Agent run";
}

export function runStarted(r: CloudRun): string | undefined {
  return firstString(r, "createdAt", "startedAt", "created_at");
}

/** What the agent found: its JSON answer, else its words. */
export function runOutput(r: CloudRun): { json?: unknown; text?: string; error?: string } {
  const out = pick(r, "result.output") ?? pick(r, "output");
  const text = firstString(r, "result.markdown", "markdown", "result.text");
  const error = firstString(r, "result.outputError", "result.error", "error", "result.message");
  return { json: out === null ? undefined : out, text, error };
}

/** How the agent finished, in words: done, blocked, wanted something, out of budget. */
export function runResultNote(r: CloudRun): string | undefined {
  switch ((firstString(r, "result.status") ?? "").toLowerCase()) {
    case "done": return undefined;
    case "blocked": return "The site blocked the agent.";
    case "needs_input": return "The agent needed something it wasn't given.";
    case "budget": return "The agent ran out of steps before it finished.";
    case "error": return "The agent ran into an error.";
    default: return undefined;
  }
}

export interface RunStep {
  text: string;
  url?: string;
}

export function runSteps(r: CloudRun): RunStep[] {
  const raw = pick(r, "result.steps") ?? pick(r, "steps");
  if (!Array.isArray(raw)) return [];
  return raw.map((s) => {
    if (typeof s === "string") return { text: s };
    const text = firstString(s, "summary", "thought", "description", "action.description", "action", "text", "type") ?? "";
    const act = pick(s, "action");
    const detail = act !== null && typeof act === "object" ? firstString(act, "type", "name") : undefined;
    return { text: text || detail || "Step", url: firstString(s, "url", "page.url") };
  });
}

export function runCost(r: CloudRun): number | undefined {
  return firstNumber(r, "usage.costEur", "result.usage.costEur", "costEur", "usage.totalEur", "result.usage.totalEur");
}

/** The cloud browser the run works in, when Clearcote says (for the live screen and taking over). */
export function runBrowserId(r: CloudRun): string | undefined {
  return firstString(r, "browserId", "sessionId", "browser.id", "session.id", "handoff.browserId", "handoff.sessionId");
}

/** The page Clearcote made for a person to take over a waiting run. */
export function runHandoffLink(r: CloudRun): string | undefined {
  const link = firstString(r, "handoff.liveUrl", "liveUrl");
  return link !== undefined && /^https:\/\//i.test(link) ? link : undefined;
}

export function runHandoffReason(r: CloudRun): string | undefined {
  return firstString(r, "handoff.reason");
}

/** A field the answer should have, for the "What to bring back" list. */
export interface AnswerField {
  name: string;
  kind: "text" | "number" | "yesno" | "list";
}

/** The JSON Schema of an answer with these fields, as text; "" for none (the agent answers in its own words).
 *  `many`: a list of such things (every product on the page), not one. */
export function schemaOf(fields: AnswerField[], many: boolean): string {
  const named = fields.filter((f) => f.name.trim() !== "");
  if (named.length === 0) return "";
  const kinds: Record<AnswerField["kind"], unknown> = {
    text: { type: "string" }, number: { type: "number" }, yesno: { type: "boolean" }, list: { type: "array", items: { type: "string" } },
  };
  const item = {
    type: "object",
    properties: Object.fromEntries(named.map((f) => [f.name.trim(), kinds[f.kind]])),
    required: named.map((f) => f.name.trim()),
  };
  return JSON.stringify(many ? { type: "object", properties: { items: { type: "array", items: item } }, required: ["items"] } : item);
}

// ── the live screen ───────────────────────────────────────────────────────────────────────────────

/** A message for Clearcote's live control (the core checks it again). */
export type LiveMessage = Record<string, string | number>;

/** Clearcote's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8. On a Mac, ⌘ is sent as Ctrl: the cloud browser runs on
 *  Windows, where ⌘C is Ctrl+C. */
export function modifierBits(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, mac: boolean): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey || (mac && e.metaKey) ? 2 : 0) | (!mac && e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
}

const BUTTONS = ["left", "middle", "right"];

export function mouseButton(button: number): string {
  return BUTTONS[button] ?? "left";
}

/** A key press for the live screen. On a Mac ⌘ goes as Control. A character typed with Ctrl (a shortcut) carries no
 *  text, or the page would get the letter too. The modifiers held go with every key (`m`): Clearcote doesn't count
 *  a Control key it was sent as held, so without them ⌘A reached the page as a plain A (measured). A Mac's Option
 *  letter is a character of its own (Option-E, é), so it goes as that character, without Alt. */
export function keyMessage(
  e: { type: string; key: string; code: string; keyCode: number; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey?: boolean; getModifierState?: (key: string) => boolean },
  mac: boolean,
): LiveMessage | undefined {
  let { key, code } = e;
  let kc = e.keyCode;
  if (mac && key === "Meta") {
    key = "Control";
    code = code === "MetaRight" ? "ControlRight" : "ControlLeft";
    kc = 17;
  }
  if (key === "" || key === "Unidentified" || key === "Dead" || key === "Process") return undefined;
  // AltGr on a Windows keyboard (German @, French €) comes as Ctrl and Alt held: it types a character, it isn't a
  // shortcut, and the character goes without them.
  const altGraph = !mac && typeof e.getModifierState === "function" && e.getModifierState("AltGraph");
  const shortcut = !altGraph && (e.ctrlKey || (mac && e.metaKey) || (!mac && e.altKey));
  const typed = e.type !== "keyup" && [...key].length === 1 && !shortcut;
  // Read field by field: a DOM event's fields are getters, which spreading it wouldn't copy.
  const held = { altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey ?? false };
  const m = modifierBits(held, mac) & (typed && mac ? ~1 : typed && altGraph ? ~3 : ~0);
  const msg: LiveMessage = { t: "key", e: e.type === "keyup" ? "up" : "down", key, code, kc, m };
  if (typed) msg.text = key;
  else if (e.type !== "keyup" && key === "Enter") msg.text = "\r";
  return msg;
}

/** Where a point of the element falls on the picture drawn in it (fit inside, centred), as fractions of the picture;
 *  undefined outside it. */
export function pointOnPicture(x: number, y: number, box: { width: number; height: number }, picture: { width: number; height: number }): { x: number; y: number } | undefined {
  if (picture.width <= 0 || picture.height <= 0 || box.width <= 0 || box.height <= 0) return undefined;
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const w = picture.width * scale, h = picture.height * scale;
  const left = (box.width - w) / 2, top = (box.height - h) / 2;
  const fx = (x - left) / w, fy = (y - top) / h;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return undefined;
  return { x: Math.round(fx * 10000) / 10000, y: Math.round(fy * 10000) / 10000 };
}

/** What the live screen says it shows: `{url, title, tabs}`. */
export interface LiveInfo {
  url?: string;
  title?: string;
  tabs?: number;
}

export function liveInfo(v: unknown): LiveInfo {
  const tabs = pick(v, "tabs");
  return {
    url: firstString(v, "url"),
    title: firstString(v, "title"),
    tabs: Array.isArray(tabs) ? tabs.length : typeof tabs === "number" ? tabs : undefined,
  };
}

/** The countries a cloud browser's IP can be in, as Clearcote takes them: ISO codes, named in English. */
export const CLOUD_COUNTRIES: string[] = (
  "ad ae af ag al am ao ar at au aw az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cd cg ch ci cl cm cn co cr cu cv cy cz " +
  "de dj dk dm do dz ec ee eg es et fi fj fr ga gb gd ge gh gm gn gp gq gr gt gu gw gy hk hn hr ht hu id ie il in iq ir is it jm jo jp ke kg kh " +
  "km kn kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mk ml mm mn mo mq mr mt mu mv mw mx my mz na nc ne ng ni nl no np nz om pa " +
  "pe pf pg ph pk pl pr ps pt py qa re ro rs ru rw sa sc sd se sg si sk sl sm sn so sr ss sv sy sz tg th tj tl tm tn tr tt tw tz ua ug us uy uz " +
  "vc ve vg vi vn ye za zm zw"
).split(" ");

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}
