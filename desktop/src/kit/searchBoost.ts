// Search Traffic campaigns: a flow of kind "search_boost" compiled from a compact SearchBoostSpec.
// Every setting lives in the flow's own vars (defaults) and compiled steps, so core/src/automation.rs,
// runner/flow.py, Run Plans, Schedules, Telegram, MCP and .masqflow.json import/export all work untouched.
import { makeStep, newFlow, newStepID, walk, type Branch, type Flow, type FlowVar, type Step } from "./flowTree.ts";
import { asArray, asBool, asNumber, asString, cloneJSON, type JSONObject, type JSONValue } from "./json.ts";
import type { ClearCategory } from "./models.ts";

export const searchBoostKind = "search_boost";

export const clearDataChoices: { key: ClearCategory; label: string }[] = [
  { key: "cache", label: "Cache" },
  { key: "cookies", label: "Cookies" },
  { key: "history", label: "History" },
  { key: "session", label: "Session" },
  { key: "passwords", label: "Passwords" },
  { key: "everything", label: "Everything" },
];

export type SearchEngineMode = "both" | "google" | "bing";
export type ProxyRotationMode = "pool" | "ip" | "keep" | "direct";
export type SearchActionMode = "click_and_browse" | "impression_only";
export type KeywordSourceMode = "inline" | "file";
export type ResultPickMode = "random" | "first";
export type OtherSitesMode = "before_target" | "random" | "only_if_missing";

export interface SearchBoostSpec {
  target_domain: string;
  result_pick: ResultPickMode;
  keyword_source: KeywordSourceMode;
  keywords: string;
  keywords_file: string;
  search_engine: SearchEngineMode;
  action_mode: SearchActionMode;
  max_pages: number;
  max_keywords: number;
  shuffle_keywords: boolean;
  browse_seconds: string;
  keyword_pause: string;
  other_sites_count: number;
  other_sites_mode: OtherSitesMode;
  other_sites_seconds: string;
  warmup_before_search: boolean;
  warmup_seconds: string;
  mix_natural_queries: boolean;
  read_before_click: boolean;
  vary_browse_style: boolean;
  proxy_mode: ProxyRotationMode;
  proxy_country: string;
  proxy_unused: boolean;
  proxy_working: boolean;
  rotate_per_keyword: boolean;
  rotate_on_start: boolean;
  rotate_fingerprint: boolean;
  max_retries: number;
  log_csv_path: string;
  csv_per_profile: boolean;
  loop_runs: number;
  loop_pause: string;
  after_run_proxy: boolean;
  after_run_seed: boolean;
  after_run_clear: ClearCategory[];
  clear_after_final: boolean;
}

export interface SearchBoostPreset {
  id: string;
  name: string;
  tagline: string;
  symbol: string;
  patch: Partial<SearchBoostSpec>;
}

export function newSearchBoostSpec(): SearchBoostSpec {
  return {
    target_domain: "",
    result_pick: "random",
    keyword_source: "inline",
    keywords: "",
    keywords_file: "",
    search_engine: "both",
    action_mode: "click_and_browse",
    max_pages: 3,
    max_keywords: 0,
    shuffle_keywords: true,
    browse_seconds: "45-90",
    keyword_pause: "8-18",
    other_sites_count: 1,
    other_sites_mode: "before_target",
    other_sites_seconds: "8-22",
    warmup_before_search: true,
    warmup_seconds: "12-25",
    mix_natural_queries: true,
    read_before_click: true,
    vary_browse_style: true,
    proxy_mode: "pool",
    proxy_country: "",
    proxy_unused: false,
    proxy_working: false,
    rotate_per_keyword: false,
    rotate_on_start: false,
    rotate_fingerprint: false,
    max_retries: 2,
    log_csv_path: "~/Downloads/search-traffic-log.csv",
    csv_per_profile: true,
    loop_runs: 1,
    loop_pause: "15-30",
    after_run_proxy: false,
    after_run_seed: false,
    after_run_clear: [],
    clear_after_final: true,
  };
}

export const searchBoostPresets: SearchBoostPreset[] = [
  {
    id: "organic-ctr",
    name: "Organic CTR",
    tagline: "Find, click & browse target on Google & Bing",
    symbol: "cursorarrow.click",
    patch: {
      search_engine: "both",
      action_mode: "click_and_browse",
      max_pages: 3,
      browse_seconds: "45-90",
      keyword_pause: "10-20",
      proxy_mode: "pool",
      rotate_per_keyword: false,
      rotate_on_start: false,
      rotate_fingerprint: false,
      max_retries: 2,
    },
  },
  {
    id: "impression-warmup",
    name: "Impression warmup",
    tagline: "Search & scroll SERPs without clicking through",
    symbol: "magnifyingglass",
    patch: {
      search_engine: "both",
      action_mode: "impression_only",
      max_pages: 5,
      browse_seconds: "0",
      keyword_pause: "6-12",
      other_sites_count: 0,
      warmup_before_search: true,
      mix_natural_queries: true,
      proxy_mode: "pool",
      rotate_per_keyword: false,
      rotate_fingerprint: false,
      max_retries: 2,
    },
  },
  {
    id: "mobile-ip",
    name: "Mobile IP rotate",
    tagline: "Rotate proxy IP & fingerprint for each keyword",
    symbol: "arrow.triangle.2.circlepath",
    patch: {
      search_engine: "google",
      action_mode: "click_and_browse",
      max_pages: 3,
      browse_seconds: "60-120",
      keyword_pause: "15-30",
      proxy_mode: "ip",
      rotate_per_keyword: true,
      rotate_fingerprint: true,
      max_retries: 2,
    },
  },
];

// MARK: Helpers

/** Parses a target domain or wildcard URL pattern (e.g. `example.com`, `example.com/*`, `example.com/blog/*`, `*.example.com/docs/*`). */
export function normalizeTargetPattern(raw: string): { host: string; path: string; display: string } {
  const s = raw.trim().toLowerCase();
  if (!s) return { host: "", path: "", display: "" };
  const noScheme = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const slash = noScheme.indexOf("/");
  const rawHost = (slash >= 0 ? noScheme.slice(0, slash) : noScheme).split(/[?#]/)[0] ?? "";
  const rawPath = slash >= 0 ? (noScheme.slice(slash).split(/[?#]/)[0] ?? "") : "";
  const host = rawHost.replace(/:\d+$/, "").replace(/^www\./, "").replace(/\.$/, "");
  const path = rawPath === "/" || rawPath === "/*" ? "" : rawPath;
  const display = host ? `${host}${path}` : "";
  return { host, path, display };
}

/** Strips scheme, leading www., wildcard subdomain, path, query, fragment and port into a lowercase hostname. */
export function normalizeDomain(raw: string): string {
  return normalizeTargetPattern(raw).host.replace(/^\*\./, "");
}

export function isValidDomain(raw: string): boolean {
  const h = normalizeDomain(raw);
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(h);
}

/** Splits inline keyword text on newlines, commas or semicolons; skips blanks and # comments. */
export function parseKeywordsText(text: string): string[] {
  return text
    .split(/[\r\n,;]+/)
    .map((x) => x.trim())
    .filter((x) => x !== "" && !x.startsWith("#"));
}

/** Removes case-insensitive duplicate keywords while preserving the first spelling and order. */
export function dedupeKeywordsText(text: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const kw of parseKeywordsText(text)) {
    const key = kw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
  }
  return out.join("\n");
}

/** Parses "45-90" or "30" into [min, max] seconds. */
export function parseSecondsRange(raw: string, fallback: [number, number] = [0, 0]): [number, number] {
  const s = raw.trim();
  if (!s) return fallback;
  const m = /^(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)$/i.exec(s);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    return a <= b ? [a, b] : [b, a];
  }
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) return [n, n];
  return fallback;
}

/** Rough wall-clock duration estimate per profile run, in whole minutes. */
export function estimateRunMinutes(spec: SearchBoostSpec, loadedCount?: number): { min: number; max: number; count: number; rounds: number; perRound: boolean } | undefined {
  const total = spec.keyword_source === "inline" ? parseKeywordsText(spec.keywords).length : (loadedCount ?? 0);
  if (total <= 0) return undefined;
  const count = spec.max_keywords > 0 ? Math.min(total, spec.max_keywords) : total;
  const [pauseLo, pauseHi] = parseSecondsRange(spec.keyword_pause, [8, 18]);
  const [browseLo, browseHi] = spec.action_mode === "click_and_browse" ? parseSecondsRange(spec.browse_seconds, [45, 90]) : [0, 0];
  const [otherLo, otherHi] = spec.action_mode === "click_and_browse" && spec.other_sites_count > 0
    ? parseSecondsRange(spec.other_sites_seconds, [8, 22])
    : [0, 0];
  const otherFactor = spec.other_sites_mode === "before_target" ? 1 : spec.other_sites_mode === "random" ? 0.5 : 0.25;
  const otherExtraLo = spec.other_sites_count * otherFactor * (otherLo + 6);
  const otherExtraHi = spec.other_sites_count * otherFactor * (otherHi + 10);
  const [warmLo, warmHi] = spec.warmup_before_search ? parseSecondsRange(spec.warmup_seconds, [12, 25]) : [0, 0];
  const warmupExtraLo = spec.warmup_before_search ? warmLo + 10 : 0;
  const warmupExtraHi = spec.warmup_before_search ? warmHi + 18 : 0;
  const naturalExtraLo = spec.mix_natural_queries ? 14 : 0;
  const naturalExtraHi = spec.mix_natural_queries ? 34 : 0;
  const proxyOverhead = spec.proxy_mode !== "keep" && spec.proxy_mode !== "direct" && spec.rotate_per_keyword ? 7 : 0;
  // ~10-20s to load engine, consent, type, scroll SERP (plus extra pages)
  const searchLo = 10 + (spec.max_pages > 1 ? (spec.max_pages - 1) * 3 : 0);
  const searchHi = 20 + (spec.max_pages > 1 ? (spec.max_pages - 1) * 6 : 0);
  const perLo = searchLo + browseLo + otherExtraLo + proxyOverhead;
  const perHi = searchHi + browseHi + otherExtraHi + proxyOverhead + 6;
  const gaps = Math.max(0, count - 1);
  const roundSecLo = count * perLo + gaps * pauseLo + naturalExtraLo;
  const roundSecHi = count * perHi + gaps * pauseHi + naturalExtraHi;
  const endless = spec.loop_runs === 0;
  const rounds = endless ? 1 : Math.max(1, spec.loop_runs);
  const [loopPauseLo, loopPauseHi] = parseSecondsRange(spec.loop_pause, [15, 30]);
  const resetOverhead = spec.after_run_proxy || spec.after_run_seed || spec.after_run_clear.length > 0 ? 8 : 0;
  const clearPerRound = spec.after_run_clear.some((c) => c === "history" || c === "cookies" || c === "everything");
  const warmRounds = clearPerRound ? rounds : 1;
  const secLo = rounds * roundSecLo + warmRounds * warmupExtraLo + Math.max(0, rounds - 1) * (loopPauseLo + resetOverhead);
  const secHi = rounds * roundSecHi + warmRounds * warmupExtraHi + Math.max(0, rounds - 1) * (loopPauseHi + resetOverhead);
  return {
    count,
    rounds,
    perRound: endless,
    min: Math.max(1, Math.round(secLo / 60)),
    max: Math.max(1, Math.round(secHi / 60)),
  };
}

export function searchEngineLabel(m: SearchEngineMode): string {
  return m === "google" ? "Google" : m === "bing" ? "Bing" : "Google & Bing";
}

export function proxyModeLabel(m: ProxyRotationMode): string {
  return m === "pool" ? "Pool proxy" : m === "ip" ? "Rotate IP" : m === "direct" ? "Direct (no proxy)" : "Keep proxy";
}

export function actionModeLabel(m: SearchActionMode): string {
  return m === "click_and_browse" ? "Click & browse" : "Impressions only";
}

export interface SearchBoostCheck {
  ok: boolean;
  level: "ok" | "warn" | "bad";
  text: string;
}

export function checkSearchBoost(spec: SearchBoostSpec, poolCount?: number): SearchBoostCheck[] {
  const out: SearchBoostCheck[] = [];
  const host = normalizeDomain(spec.target_domain);
  if (!host) {
    out.push({ ok: false, level: "bad", text: "Add a target website domain" });
  } else if (!isValidDomain(spec.target_domain)) {
    out.push({ ok: false, level: "warn", text: `Check domain format: ${host}` });
  } else {
    out.push({ ok: true, level: "ok", text: `Target: ${host}` });
  }

  if (spec.keyword_source === "file") {
    if (!spec.keywords_file.trim()) out.push({ ok: false, level: "bad", text: "Choose a .txt or .csv keywords file" });
    else out.push({ ok: true, level: "ok", text: `Keywords file: ${spec.keywords_file.split(/[\\/]/).pop()}` });
  } else {
    const kws = parseKeywordsText(spec.keywords);
    if (kws.length === 0) out.push({ ok: false, level: "bad", text: "Add at least one keyword" });
    else {
      const cap = spec.max_keywords > 0 && kws.length > spec.max_keywords ? ` (runs ${spec.max_keywords})` : "";
      out.push({ ok: true, level: "ok", text: `${kws.length} keyword${kws.length === 1 ? "" : "s"} ready${cap}` });
    }
  }

  if (spec.proxy_mode === "pool") {
    if (poolCount === 0) out.push({ ok: false, level: "warn", text: "Proxy pool is empty — falls back to IP rotate" });
    else if (poolCount !== undefined) out.push({ ok: true, level: "ok", text: `${poolCount} prox${poolCount === 1 ? "y" : "ies"} in pool${spec.proxy_country.trim() ? ` (${spec.proxy_country.trim().toUpperCase()})` : ""}` });
    else out.push({ ok: true, level: "ok", text: "Random proxy from pool" });
  } else if (spec.proxy_mode === "ip") {
    out.push({ ok: true, level: "ok", text: "Uses each proxy's change-IP link (pool fallback)" });
  } else if (spec.proxy_mode === "direct") {
    out.push({ ok: true, level: "warn", text: "Direct connection (no proxy — uses your IP)" });
  } else {
    out.push({ ok: true, level: "warn", text: "Keeping profile's current proxy (no rotation)" });
  }

  if (spec.log_csv_path.trim()) {
    out.push({ ok: true, level: "ok", text: spec.csv_per_profile ? "CSV log per profile" : "Shared CSV log file" });
  }
  const resets = afterRunSummary(spec);
  if (spec.loop_runs === 0) out.push({ ok: true, level: "ok", text: "Loops continuously until stopped" });
  else if (spec.loop_runs > 1) out.push({ ok: true, level: "ok", text: `Repeats ${spec.loop_runs} rounds` });
  if (resets) out.push({ ok: true, level: "ok", text: `After each round: ${resets}` });
  return out;
}

export function afterRunSummary(spec: SearchBoostSpec): string {
  const parts: string[] = [];
  if (spec.after_run_proxy && spec.proxy_mode !== "direct") parts.push("change proxy");
  if (spec.after_run_seed) parts.push("new seed");
  if (spec.after_run_clear.length > 0) {
    parts.push(spec.after_run_clear.includes("everything") ? "clear all data" : `clear ${spec.after_run_clear.join(", ")}`);
  }
  return parts.join(", ");
}

export function canRunSearchBoost(spec: SearchBoostSpec): boolean {
  if (!normalizeDomain(spec.target_domain)) return false;
  if (spec.keyword_source === "file") return spec.keywords_file.trim() !== "";
  return parseKeywordsText(spec.keywords).length > 0;
}

// MARK: Flow detection, decoding, encoding

export function flowIsSearchBoost(f: Flow): boolean {
  return f.kind === searchBoostKind;
}

function varMap(f: Flow): Record<string, JSONValue | undefined> {
  const out: Record<string, JSONValue | undefined> = {};
  for (const v of f.vars) out[v.name] = v.default;
  return out;
}

function asEngine(v: JSONValue | undefined): SearchEngineMode {
  const s = asString(v)?.toLowerCase();
  return s === "google" || s === "bing" ? s : "both";
}

function asProxyMode(v: JSONValue | undefined): ProxyRotationMode {
  const s = asString(v)?.toLowerCase();
  return s === "ip" || s === "keep" || s === "direct" ? s : "pool";
}

function asActionMode(v: JSONValue | undefined): SearchActionMode {
  const s = asString(v)?.toLowerCase();
  return s === "impression_only" ? "impression_only" : "click_and_browse";
}

function asSourceMode(v: JSONValue | undefined): KeywordSourceMode {
  return asString(v)?.toLowerCase() === "file" ? "file" : "inline";
}

function asPickMode(v: JSONValue | undefined): ResultPickMode {
  return asString(v)?.toLowerCase() === "first" ? "first" : "random";
}

function asOtherSitesMode(v: JSONValue | undefined): OtherSitesMode {
  const s = asString(v)?.toLowerCase();
  return s === "random" || s === "only_if_missing" ? s : "before_target";
}

/** Reads the SearchBoostSpec back from a saved flow's vars and compiled set_proxy / clear_data steps. */
export function flowSearchBoost(f: Flow): SearchBoostSpec {
  const base = newSearchBoostSpec();
  const v = varMap(f);
  const inline = asString(v.keywords) ?? "";
  const file = asString(v.keywords_file) ?? "";
  const allSteps = walk(f.steps);
  const setProxy = allSteps.find((s) => s.type === "set_proxy" && s.p?.use === "random");
  const clearStep = allSteps.find((s) => s.type === "clear_data");
  const validCats = new Set<string>(clearDataChoices.map((c) => c.key));
  const rawClear = clearStep ? (asArray(clearStep.p?.categories) ?? []) : [];
  const afterClear = rawClear
    .map((x) => asString(x)?.toLowerCase() ?? "")
    .filter((x): x is ClearCategory => validCats.has(x));
  const source: KeywordSourceMode =
    v.keyword_source !== undefined ? asSourceMode(v.keyword_source) : file.trim() !== "" && inline.trim() === "" ? "file" : "inline";
  return {
    target_domain: asString(v.target_domain) ?? base.target_domain,
    result_pick: asPickMode(v.result_pick),
    keyword_source: source,
    keywords: inline,
    keywords_file: file,
    search_engine: asEngine(v.search_engine),
    action_mode: asActionMode(v.action_mode),
    max_pages: Math.max(1, Math.min(10, Math.round(asNumber(v.max_pages) ?? base.max_pages))),
    max_keywords: Math.max(0, Math.round(asNumber(v.max_keywords) ?? base.max_keywords)),
    shuffle_keywords: asBool(v.shuffle_keywords) ?? base.shuffle_keywords,
    browse_seconds: asString(v.browse_seconds) ?? base.browse_seconds,
    keyword_pause: asString(v.keyword_pause) ?? base.keyword_pause,
    other_sites_count: Math.max(0, Math.min(3, Math.round(asNumber(v.other_sites_count) ?? base.other_sites_count))),
    other_sites_mode: asOtherSitesMode(v.other_sites_mode),
    other_sites_seconds: asString(v.other_sites_seconds) ?? base.other_sites_seconds,
    warmup_before_search: asBool(v.warmup_before_search) ?? base.warmup_before_search,
    warmup_seconds: asString(v.warmup_seconds) ?? base.warmup_seconds,
    mix_natural_queries: asBool(v.mix_natural_queries) ?? base.mix_natural_queries,
    read_before_click: asBool(v.read_before_click) ?? base.read_before_click,
    vary_browse_style: asBool(v.vary_browse_style) ?? base.vary_browse_style,
    proxy_mode: asProxyMode(v.proxy_mode),
    proxy_country: asString(v.proxy_country) ?? base.proxy_country,
    proxy_unused: setProxy ? (asBool(setProxy.p.unused) ?? base.proxy_unused) : base.proxy_unused,
    proxy_working: setProxy ? (asBool(setProxy.p.working) ?? base.proxy_working) : base.proxy_working,
    rotate_per_keyword: asBool(v.rotate_per_keyword) ?? base.rotate_per_keyword,
    rotate_on_start: asBool(v.rotate_on_start) ?? base.rotate_on_start,
    rotate_fingerprint: asBool(v.rotate_fingerprint) ?? base.rotate_fingerprint,
    max_retries: Math.max(0, Math.min(5, Math.round(asNumber(v.max_retries) ?? base.max_retries))),
    log_csv_path: asString(v.log_csv_path) ?? base.log_csv_path,
    csv_per_profile: asBool(v.csv_per_profile) ?? base.csv_per_profile,
    loop_runs: Math.max(0, Math.min(1000, Math.round(asNumber(v.loop_runs) ?? base.loop_runs))),
    loop_pause: asString(v.loop_pause) ?? base.loop_pause,
    after_run_proxy: asBool(v.after_run_proxy) ?? base.after_run_proxy,
    after_run_seed: asBool(v.after_run_seed) ?? base.after_run_seed,
    after_run_clear: afterClear.includes("everything") ? ["everything"] : afterClear,
    clear_after_final: asBool(v.clear_after_final) ?? base.clear_after_final,
  };
}

// MARK: Compiler (SearchBoostSpec -> runnable Masq Flow)

const SERP_MATCHER_JS = `const rawTarget = String(args.domain || '').toLowerCase().trim().replace(/^[a-z][a-z0-9+.-]*:\\/\\//, '').split(/[?#]/)[0];
const rawPathArg = String(args.path || '').toLowerCase().trim();
const pickMode = String(args.pick || 'random').toLowerCase();
const engine = String(args.engine || '').toLowerCase();
const pageHost = (typeof location !== 'undefined' ? location.hostname : '').toLowerCase();
const isBing = engine === 'bing' || pageHost.includes('bing.com');
for (const el of document.querySelectorAll('[data-masq-serp-match]')) el.removeAttribute('data-masq-serp-match');
const slashIdx = rawTarget.indexOf('/');
const targetHost = (slashIdx >= 0 ? rawTarget.slice(0, slashIdx) : rawTarget).replace(/^www\\./, '').replace(/:\\d+$/, '').replace(/\\.$/, '');
const wildcardSub = targetHost.startsWith('*.');
const target = wildcardSub ? targetHost.slice(2) : targetHost;
const pathRaw = rawPathArg || (slashIdx >= 0 ? rawTarget.slice(slashIdx) : '');
const pathPattern = pathRaw === '/' || pathRaw === '/*' ? '' : pathRaw;
if (!target) return { found: false, url: '', direct_url: '', title: '', position: 0, match_count: 0, checked: 0, page_host: pageHost };
const esc = (s) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
const boundaryRe = new RegExp('(?:^|[^a-z0-9-])(?:www\\\\.)?' + esc(target) + '(?:$|[^a-z0-9.-])');
const pathRe = pathPattern
  ? new RegExp('^' + pathPattern.split('*').map(esc).join('.*') + (pathPattern.includes('*') ? '' : '\\/?') + '$', 'i')
  : null;
function matchHostName(host) {
  const h = String(host || '').toLowerCase().replace(/^www\\./, '').replace(/\\.$/, '');
  if (wildcardSub) return h.endsWith('.' + target);
  return h === target || h.endsWith('.' + target);
}
function matchPath(pathname) {
  if (!pathRe) return true;
  const p = String(pathname || '/').split(/[?#]/)[0] || '/';
  return pathRe.test(p);
}
function isEngineHost(host) {
  const h = String(host || '').toLowerCase();
  return h.includes('google.') || h.endsWith('bing.com') || h.endsWith('gstatic.com') || h.endsWith('googleusercontent.com');
}
function isSkipLink(raw) {
  const s = String(raw || '').toLowerCase();
  return s.includes('translate.google.') || s.includes('webcache.googleusercontent.') || s.includes('/preferences') || s.includes('accounts.google.');
}
function decodeBingU(u) {
  try {
    let b64 = u.searchParams.get('u') || '';
    if (!b64) return '';
    try { b64 = decodeURIComponent(b64); } catch {}
    if (b64.startsWith('a1')) {
      const norm = b64.slice(2).replace(/-/g, '+').replace(/_/g, '/');
      return atob(norm + '='.repeat((4 - norm.length % 4) % 4));
    }
  } catch {}
  return '';
}
function resolveTargetUrl(raw, depth = 0) {
  if (!raw || depth > 2) return '';
  const s = String(raw).trim();
  if (!s || s.startsWith('#') || s.startsWith('javascript:') || isSkipLink(s)) return '';
  try {
    const u = new URL(s, typeof location !== 'undefined' ? location.href : undefined);
    if (matchHostName(u.hostname)) return matchPath(u.pathname) ? u.href : '';
    if (isEngineHost(u.hostname)) {
      if (u.pathname.includes('/ck/a')) {
        const dec = decodeBingU(u);
        if (dec) {
          const got = resolveTargetUrl(dec, depth + 1);
          if (got) return got;
        }
      }
      for (const k of ['q', 'url', 'adurl']) {
        const q = u.searchParams.get(k);
        if (q) {
          const got = resolveTargetUrl(q, depth + 1);
          if (got) return got;
        }
      }
    }
    return '';
  } catch {
    return '';
  }
}
function isEngineInternalLink(raw) {
  if (!raw) return false;
  try {
    const u = new URL(String(raw), typeof location !== 'undefined' ? location.href : undefined);
    if (!isEngineHost(u.hostname)) return false;
    if (u.pathname.includes('/ck/a') || u.pathname.startsWith('/url') || u.pathname.startsWith('/goto')) return false;
    return true;
  } catch {
    return false;
  }
}
function textMatches(raw) {
  if (!raw) return false;
  const s = String(raw).toLowerCase().replace(/\\u200b|\\u200c|\\u200d|\\ufeff/g, '').trim();
  if (!s || !s.includes(target)) return false;
  if (/^https?:\\/\\//.test(s) && !/[\\s›>]/.test(s)) return !!resolveTargetUrl(s);
  if (!boundaryRe.test(s)) return false;
  if (!pathRe) return true;
  const after = s.slice(s.indexOf(target) + target.length);
  if (!after) return matchPath('/');
  const pathPart = after.replace(/\\s*[›>]\\s*/g, '/').split(/\\s+/)[0] || '/';
  return matchPath(pathPart.startsWith('/') ? pathPart : '/' + pathPart);
}
function isAd(el) {
  return !!el.closest('[data-text-ad], .ads-ad, #tads, #bottomads, .b_ad, li.b_ad, .b_adTop, .b_adBottom, [data-ad], [aria-label="Ads"], [aria-label="Sponsored"], [aria-label*="Sponsored" i]');
}
function isVisible(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return true;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}
function getAttrText(a, card) {
  const parts = [];
  const collect = (root) => {
    if (!root) return;
    if (root.getAttribute) {
      for (const attr of ['data-dtld', 'data-pcu', 'aria-label']) {
        const v = root.getAttribute(attr);
        if (v) parts.push(v);
      }
    }
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll('cite, .VuuXrf, .tptt, .b_attribution, [data-dtld]')) {
        if (el.getAttribute) {
          const dtld = el.getAttribute('data-dtld');
          if (dtld) parts.push(dtld);
        }
        if (el.textContent) parts.push(el.textContent);
      }
    }
  };
  collect(a);
  if (card && card !== a) collect(card);
  return parts;
}
function findCardForGoogle(a) {
  const known = a.closest('.yuRUbf, .MjjYud, .g, .Ww4FFb, [data-snhf], [data-sokoban-container]');
  if (known && known !== a && (!known.querySelectorAll || known.querySelectorAll('.yuRUbf').length <= 1)) return known;
  let cur = a.parentElement;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.id === 'rso' || cur.id === 'search' || cur.id === 'center_col' || cur.tagName === 'BODY') break;
    if (cur.querySelectorAll && cur.querySelectorAll('.yuRUbf').length > 1) break;
    if (cur.querySelector && cur.querySelector('cite, .VuuXrf, [data-dtld]')) return cur;
    cur = cur.parentElement;
  }
  return a.parentElement || a;
}
function testAnchor(a, card, pos, allowCite) {
  if (!a || isAd(a) || !isVisible(a)) return null;
  const href = a.href || a.getAttribute('href') || '';
  if (!href || href.startsWith('#') || isSkipLink(href) || isEngineInternalLink(href)) return null;
  const dataHref = a.getAttribute ? (a.getAttribute('data-href') || '') : '';
  const ping = a.getAttribute ? (a.getAttribute('ping') || '') : '';
  let directUrl = resolveTargetUrl(href) || resolveTargetUrl(dataHref);
  if (!directUrl && ping) {
    for (const p of ping.split(/\\s+/)) {
      const got = resolveTargetUrl(p);
      if (got) { directUrl = got; break; }
    }
  }
  let displayUrl = directUrl;
  if (!directUrl && allowCite) {
    for (const txt of getAttrText(a, card)) {
      const uFromTxt = resolveTargetUrl(txt);
      if (uFromTxt) { directUrl = uFromTxt; displayUrl = uFromTxt; break; }
      if (textMatches(txt)) { displayUrl = String(txt).trim().slice(0, 180); break; }
    }
  }
  if (!displayUrl) return null;
  return {
    el: a,
    directUrl: directUrl || '',
    displayUrl,
    title: (a.textContent || '').trim().slice(0, 120),
    position: pos,
  };
}
const matches = [];
const matchedKeys = new Set();
const addMatch = (hit) => {
  if (!hit) return;
  const key = (hit.directUrl || hit.displayUrl || '').toLowerCase().replace(/\\/$/, '');
  if (key && matchedKeys.has(key)) return;
  if (key) matchedKeys.add(key);
  matches.push(hit);
};
let checked = 0;
if (isBing) {
  const seen = new Set();
  const primary = Array.from(document.querySelectorAll('#b_results li.b_algo h2 a'));
  for (let i = 0; i < primary.length; i++) {
    const a = primary[i];
    if (seen.has(a)) continue;
    seen.add(a);
    const li = a.closest('li.b_algo') || a.parentElement;
    if (!li || isAd(li)) continue;
    checked++;
    addMatch(testAnchor(a, li, i + 1, true));
  }
  if (matches.length === 0) {
    const fallback = Array.from(document.querySelectorAll('#b_results li.b_algo a.tilk, #b_results li.b_algo a[href]'));
    for (let i = 0; i < fallback.length; i++) {
      const a = fallback[i];
      if (seen.has(a)) continue;
      seen.add(a);
      const li = a.closest('li.b_algo') || a.parentElement;
      if (!li || isAd(li)) continue;
      checked++;
      addMatch(testAnchor(a, li, checked, false));
    }
  }
} else {
  const seen = new Set();
  const primary = Array.from(document.querySelectorAll('#rso a:has(h3), #search a:has(h3), #center_col a:has(h3)'));
  for (const a of primary) {
    if (seen.has(a)) continue;
    seen.add(a);
    if (!isVisible(a) || isAd(a)) continue;
    checked++;
    addMatch(testAnchor(a, findCardForGoogle(a), checked, true));
  }
  if (matches.length === 0) {
    const fallback = Array.from(document.querySelectorAll('#rso a[href], #search a[href]'));
    for (const a of fallback) {
      if (seen.has(a)) continue;
      seen.add(a);
      if (!isVisible(a) || isAd(a)) continue;
      checked++;
      addMatch(testAnchor(a, findCardForGoogle(a), checked, false));
    }
  }
}
if (matches.length === 0) {
  return { found: false, url: '', direct_url: '', title: '', position: 0, match_count: 0, checked, page_host: pageHost };
}
const chosen = pickMode === 'first' || matches.length === 1 ? matches[0] : matches[Math.floor(Math.random() * matches.length)];
chosen.el.setAttribute('data-masq-serp-match', '1');
return {
  found: true,
  url: chosen.displayUrl,
  direct_url: chosen.directUrl,
  title: chosen.title,
  position: chosen.position,
  match_count: matches.length,
  checked,
  page_host: pageHost,
};`;

const SERP_OTHER_MATCHER_JS = `const rawTarget = String(args.domain || '').toLowerCase().trim().replace(/^[a-z][a-z0-9+.-]*:\\/\\//, '').split(/[?#]/)[0];
const engine = String(args.engine || '').toLowerCase();
const pageHost = (typeof location !== 'undefined' ? location.hostname : '').toLowerCase();
const isBing = engine === 'bing' || pageHost.includes('bing.com');
for (const el of document.querySelectorAll('[data-masq-other-match]')) el.removeAttribute('data-masq-other-match');
const slashIdx = rawTarget.indexOf('/');
const targetHost = (slashIdx >= 0 ? rawTarget.slice(0, slashIdx) : rawTarget).replace(/^www\\./, '').replace(/:\\d+$/, '').replace(/\\.$/, '');
const target = targetHost.startsWith('*.') ? targetHost.slice(2) : targetHost;
const usedRaw = args.used_urls;
const usedArr = Array.isArray(usedRaw) ? usedRaw : (typeof usedRaw === 'string' && usedRaw.trim().startsWith('[') ? (() => { try { const p = JSON.parse(usedRaw); return Array.isArray(p) ? p : []; } catch { return []; } })() : []);
const usedSet = new Set(usedArr.map((x) => String(x || '').toLowerCase().replace(/\\/$/, '')).filter(Boolean));
const esc = (s) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
const boundaryRe = target ? new RegExp('(?:^|[^a-z0-9-])(?:www\\\\.)?' + esc(target) + '(?:$|[^a-z0-9.-])') : null;
function isTargetHost(host) {
  if (!target) return false;
  const h = String(host || '').toLowerCase().replace(/^www\\./, '').replace(/\\.$/, '');
  return h === target || h.endsWith('.' + target);
}
function isEngineHost(host) {
  const h = String(host || '').toLowerCase();
  return h.includes('google.') || h.endsWith('bing.com') || h.endsWith('gstatic.com') || h.endsWith('googleusercontent.com');
}
function isSkipLink(raw) {
  const s = String(raw || '').toLowerCase();
  return s.includes('translate.google.') || s.includes('webcache.googleusercontent.') || s.includes('/preferences') || s.includes('accounts.google.') || s.includes('support.google.') || s.includes('policies.google.') || s.includes('maps.google.') || s.startsWith('mailto:') || s.startsWith('tel:') || s.endsWith('.pdf');
}
function decodeBingU(u) {
  try {
    let b64 = u.searchParams.get('u') || '';
    if (!b64) return '';
    try { b64 = decodeURIComponent(b64); } catch {}
    if (b64.startsWith('a1')) {
      const norm = b64.slice(2).replace(/-/g, '+').replace(/_/g, '/');
      return atob(norm + '='.repeat((4 - norm.length % 4) % 4));
    }
  } catch {}
  return '';
}
function unwrapUrl(raw, depth = 0) {
  if (!raw || depth > 2) return '';
  const s = String(raw).trim();
  if (!s || s.startsWith('#') || s.startsWith('javascript:') || isSkipLink(s)) return '';
  try {
    const u = new URL(s, typeof location !== 'undefined' ? location.href : undefined);
    if (!/^https?:$/i.test(u.protocol)) return '';
    if (isEngineHost(u.hostname)) {
      if (u.pathname.includes('/ck/a')) {
        const dec = decodeBingU(u);
        if (dec) return unwrapUrl(dec, depth + 1);
      }
      for (const k of ['q', 'url', 'adurl']) {
        const q = u.searchParams.get(k);
        if (q) {
          const got = unwrapUrl(q, depth + 1);
          if (got) return got;
        }
      }
      return '';
    }
    if (isTargetHost(u.hostname)) return '';
    return u.href;
  } catch {
    return '';
  }
}
function isAd(el) {
  return !!el.closest('[data-text-ad], .ads-ad, #tads, #bottomads, .b_ad, li.b_ad, .b_adTop, .b_adBottom, [data-ad], [aria-label="Ads"], [aria-label="Sponsored"], [aria-label*="Sponsored" i]');
}
function isVisible(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return true;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}
function cardMentionsTarget(a, card) {
  if (!boundaryRe) return false;
  const check = (root) => {
    if (!root) return false;
    if (root.getAttribute) {
      for (const attr of ['data-dtld', 'data-pcu']) {
        const v = (root.getAttribute(attr) || '').toLowerCase();
        if (v && boundaryRe.test(v)) return true;
      }
    }
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll('cite, .VuuXrf, .tptt, .b_attribution, [data-dtld]')) {
        const dtld = el.getAttribute ? (el.getAttribute('data-dtld') || '') : '';
        if (dtld && boundaryRe.test(dtld.toLowerCase())) return true;
        const txt = (el.textContent || '').toLowerCase();
        if (txt && boundaryRe.test(txt)) return true;
      }
    }
    return false;
  };
  return check(a) || (card && card !== a && check(card));
}
function findCardForGoogle(a) {
  const known = a.closest('.yuRUbf, .MjjYud, .g, .Ww4FFb, [data-snhf], [data-sokoban-container]');
  if (known && known !== a && (!known.querySelectorAll || known.querySelectorAll('.yuRUbf').length <= 1)) return known;
  let cur = a.parentElement;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.id === 'rso' || cur.id === 'search' || cur.id === 'center_col' || cur.tagName === 'BODY') break;
    if (cur.querySelectorAll && cur.querySelectorAll('.yuRUbf').length > 1) break;
    if (cur.querySelector && cur.querySelector('cite, .VuuXrf, [data-dtld]')) return cur;
    cur = cur.parentElement;
  }
  return a.parentElement || a;
}
const candidates = [];
const seenKeys = new Set();
let checked = 0;
const anchors = isBing
  ? Array.from(document.querySelectorAll('#b_results li.b_algo h2 a'))
  : Array.from(document.querySelectorAll('#rso a:has(h3), #search a:has(h3), #center_col a:has(h3)'));
const seenEls = new Set();
for (const a of anchors) {
  if (seenEls.has(a)) continue;
  seenEls.add(a);
  if (!isVisible(a) || isAd(a)) continue;
  const card = isBing ? (a.closest('li.b_algo') || a.parentElement) : findCardForGoogle(a);
  if (isBing && (!card || isAd(card))) continue;
  checked++;
  const href = a.href || a.getAttribute('href') || '';
  if (!href || href.startsWith('#') || isSkipLink(href)) continue;
  if (cardMentionsTarget(a, card)) continue;
  const dataHref = a.getAttribute ? (a.getAttribute('data-href') || '') : '';
  const directUrl = unwrapUrl(href) || unwrapUrl(dataHref);
  let isOpaqueEngine = false;
  if (!directUrl) {
    try {
      const u = new URL(href, typeof location !== 'undefined' ? location.href : undefined);
      isOpaqueEngine = isEngineHost(u.hostname) && (u.pathname.startsWith('/goto') || u.pathname.startsWith('/url') || u.pathname.includes('/ck/a'));
    } catch {}
    if (!isOpaqueEngine) continue;
  }
  const key = (directUrl || href).toLowerCase().replace(/\\/$/, '');
  if (!key || usedSet.has(key) || seenKeys.has(key)) continue;
  if (directUrl && usedSet.has(directUrl.toLowerCase().replace(/\\/$/, ''))) continue;
  seenKeys.add(key);
  candidates.push({
    el: a,
    url: directUrl || href,
    directUrl: directUrl || '',
    title: (a.textContent || '').trim().slice(0, 120),
    position: checked,
    key,
  });
}
if (candidates.length === 0) {
  return { found: false, url: '', direct_url: '', title: '', position: 0, match_count: 0, checked, page_host: pageHost, key: '' };
}
const chosen = candidates[Math.floor(Math.random() * candidates.length)];
chosen.el.setAttribute('data-masq-other-match', '1');
return {
  found: true,
  url: chosen.url,
  direct_url: chosen.directUrl,
  title: chosen.title,
  position: chosen.position,
  match_count: candidates.length,
  checked,
  page_host: pageHost,
  key: chosen.key,
};`;

const NATURAL_QUERIES = [
  "weather forecast this week",
  "easy pasta recipe for dinner",
  "how does caffeine affect sleep",
  "best stretches for lower back",
  "difference between ram and storage",
  "simple sourdough bread tips",
  "popular national parks to visit",
  "how to care for indoor plants",
  "classic movie recommendations",
  "healthy quick breakfast ideas",
  "history of the printing press",
  "how to improve keyboard typing speed",
];

const expr = (left: string) => ({ rows: [{ op: "expr", left }] });
const isTrue = (varName: string) => ({ rows: [{ left: `{{ ${varName} }}`, op: "true" }] });
const isFalse = (varName: string) => ({ rows: [{ left: `{{ ${varName} }}`, op: "false" }] });
const st = (type: string, p: JSONObject = {}, branches?: Branch[], extra?: Partial<Step>): Step => ({
  ...makeStep({ type, p, branches }),
  ...(extra ?? {}),
});
const ifStep = (cond: JSONObject, thenSteps: Step[], elseSteps?: Step[]): Step =>
  st("if", {}, [
    { k: "then", cond, steps: thenSteps },
    ...(elseSteps ? [{ k: "else", steps: elseSteps }] : []),
  ]);
const tryStep = (trySteps: Step[], catchSteps: Step[], errVar = "err"): Step =>
  st("try", { as: errVar }, [
    { k: "try", steps: trySteps },
    { k: "catch", steps: catchSteps },
  ]);

function randomProxyStep(spec: SearchBoostSpec, reopen = true): Step {
  return st("set_proxy", {
    use: "random",
    unused: spec.proxy_unused,
    working: spec.proxy_working,
    country: "{{ upper(trim(proxy_country)) }}",
    reopen,
    into: "current_proxy",
  });
}

function ipProxyStep(reopen = true): Step {
  return st("set_proxy", {
    use: "ip",
    reopen,
    into: "current_proxy",
  });
}

function compileVars(spec: SearchBoostSpec): FlowVar[] {
  return [
    { name: "target_domain", type: "text", default: spec.target_domain },
    { name: "result_pick", type: "text", default: spec.result_pick },
    { name: "keyword_source", type: "text", default: spec.keyword_source },
    { name: "keywords", type: "text", default: spec.keyword_source === "inline" ? spec.keywords : "" },
    { name: "keywords_file", type: "text", default: spec.keyword_source === "file" ? spec.keywords_file : "" },
    { name: "search_engine", type: "text", default: spec.search_engine },
    { name: "action_mode", type: "text", default: spec.action_mode },
    { name: "max_pages", type: "number", default: spec.max_pages },
    { name: "max_keywords", type: "number", default: spec.max_keywords },
    { name: "shuffle_keywords", type: "bool", default: spec.shuffle_keywords },
    { name: "browse_seconds", type: "text", default: spec.browse_seconds },
    { name: "keyword_pause", type: "text", default: spec.keyword_pause },
    { name: "other_sites_count", type: "number", default: spec.other_sites_count },
    { name: "other_sites_mode", type: "text", default: spec.other_sites_mode },
    { name: "other_sites_seconds", type: "text", default: spec.other_sites_seconds },
    { name: "warmup_before_search", type: "bool", default: spec.warmup_before_search },
    { name: "warmup_seconds", type: "text", default: spec.warmup_seconds },
    { name: "mix_natural_queries", type: "bool", default: spec.mix_natural_queries },
    { name: "read_before_click", type: "bool", default: spec.read_before_click },
    { name: "vary_browse_style", type: "bool", default: spec.vary_browse_style },
    { name: "proxy_mode", type: "text", default: spec.proxy_mode },
    { name: "proxy_country", type: "text", default: spec.proxy_country },
    { name: "rotate_per_keyword", type: "bool", default: spec.rotate_per_keyword },
    { name: "rotate_on_start", type: "bool", default: spec.rotate_on_start },
    { name: "rotate_fingerprint", type: "bool", default: spec.rotate_fingerprint },
    { name: "max_retries", type: "number", default: spec.max_retries },
    { name: "log_csv_path", type: "text", default: spec.log_csv_path },
    { name: "csv_per_profile", type: "bool", default: spec.csv_per_profile },
    { name: "loop_runs", type: "number", default: spec.loop_runs },
    { name: "loop_pause", type: "text", default: spec.loop_pause },
    { name: "after_run_proxy", type: "bool", default: spec.after_run_proxy },
    { name: "after_run_seed", type: "bool", default: spec.after_run_seed },
    { name: "clear_after_final", type: "bool", default: spec.clear_after_final },
    // Runtime state
    { name: "effective_csv_path", type: "text", default: "" },
    { name: "clean_domain", type: "text", default: "" },
    { name: "direct_url", type: "text", default: "" },
    { name: "on_serp", type: "bool", default: false },
    { name: "all_kw_list", type: "list", default: [] },
    { name: "kw_list", type: "list", default: [] },
    { name: "round_num", type: "number", default: 0 },
    { name: "is_last_round", type: "bool", default: false },
    { name: "reopen_now", type: "bool", default: true },
    { name: "removed_items", type: "number", default: 0 },
    { name: "raw_lines", type: "list", default: [] },
    { name: "raw_csv", type: "list", default: [] },
    { name: "current_proxy", type: "text", default: "" },
    { name: "engine", type: "text", default: "" },
    { name: "keyword", type: "text", default: "" },
    { name: "found", type: "bool", default: false },
    { name: "found_page", type: "number", default: 0 },
    { name: "clicked", type: "bool", default: false },
    { name: "result_status", type: "text", default: "" },
    { name: "result_url", type: "text", default: "" },
    { name: "result_notes", type: "text", default: "" },
    { name: "blocked", type: "bool", default: false },
    { name: "captcha_result", type: "text", default: "" },
    { name: "file_ok", type: "bool", default: false },
    { name: "serp_match", type: "object", default: {} },
    { name: "proxy_ok", type: "bool", default: false },
    { name: "err", type: "object", default: {} },
    { name: "kw_item", type: "text", default: "" },
    { name: "csv_row", type: "object", default: {} },
    { name: "row_kw", type: "text", default: "" },
    { name: "page_num", type: "number", default: 0 },
    { name: "attempt_num", type: "number", default: 0 },
    { name: "done_keyword", type: "bool", default: false },
    { name: "kw_index", type: "number", default: 0 },
    { name: "serp_url", type: "text", default: "" },
    { name: "other_url", type: "text", default: "" },
    { name: "other_direct_url", type: "text", default: "" },
    { name: "other_match", type: "object", default: {} },
    { name: "used_other_urls", type: "list", default: [] },
    { name: "other_done_this_kw", type: "bool", default: false },
    { name: "other_visit_idx", type: "number", default: 0 },
    { name: "other_clicked_count", type: "number", default: 0 },
    { name: "do_other_before", type: "bool", default: false },
    { name: "natural_query", type: "text", default: "" },
    { name: "natural_insert_idx", type: "number", default: -1 },
    { name: "natural_mode", type: "text", default: "warmup" },
    { name: "warmup_done", type: "bool", default: false },
    { name: "browse_time_now", type: "text", default: "" },
  ];
}

function searchEngineBranch(which: "google" | "bing"): Branch {
  const isBing = which === "bing";
  const boxTarget: JSONObject = isBing
    ? { by: [{ css: "#sb_form_q" }, { css: "textarea[name='q']" }, { css: "input[name='q']" }], name: "Bing search box" }
    : { by: [{ css: "textarea[name='q']" }, { css: "input[name='q']" }, { role: "combobox", name: "Search" }], name: "Google search box" };
  return {
    k: isBing ? "else" : "then",
    ...(isBing ? {} : { cond: expr('engine == "google"') }),
    steps: [
      st("retry", { attempts: 2, delay: "2" }, [
        {
          k: "body",
          steps: [st("goto", { url: isBing ? "https://www.bing.com/" : "https://www.google.com/", wait: "dom" })],
        },
      ]),
      st("consent", { wait: "4" }),
      st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
      st("wait", { seconds: "1-2" }),
      st("run_block", { block: "check_and_solve_bot_check", into: { blocked: "blocked" } }),
      ifStep(isTrue("blocked"), [
        st("set", { name: "result_status", value: "captcha_blocked" }),
        st("set", { name: "result_notes", value: `Blocked on ${isBing ? "Bing" : "Google"} home before search` }),
        ifStep(expr("attempt_num < int(max_retries)"), [
          st("run_block", { block: "rotate_proxy", args: { reason: "captcha" } }),
        ]),
        st("continue"),
      ]),
      st("type", { target: boxTarget, text: "{{ keyword }}", clear: true }),
      st("press", { keys: "Enter" }),
      st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
      st("wait", { seconds: "2-4" }),
      st("consent", { wait: "2" }),
    ],
  };
}

const STILL_ON_SERP_EXPR = 'regex_test("^https?://([^/]*\\\\.)?(google\\\\.[a-z.]+|bing\\\\.com)/(search|url|sorry|goto|ck/a)", lower(result_url))';
const OTHER_STILL_ON_SERP_EXPR = 'regex_test("^https?://([^/]*\\\\.)?(google\\\\.[a-z.]+|bing\\\\.com)/(search|url|sorry|goto|ck/a)", lower(other_url))';

function targetBrowseSteps(spec: SearchBoostSpec): Step[] {
  if (!spec.vary_browse_style) {
    return [
      st("browse", {
        site: "any",
        seconds: "{{ browse_seconds }}",
        do: ["scroll", "mouse", "hover", "links"],
      }),
    ];
  }
  return [
    st("one_of", {}, [
      {
        k: "option",
        steps: [
          st("browse", {
            site: "article",
            seconds: "{{ browse_seconds }}",
            do: ["scroll", "mouse", "hover", "select", "links"],
          }),
        ],
      },
      {
        k: "option",
        steps: [
          st("browse", {
            site: "any",
            seconds: "{{ browse_seconds }}",
            do: ["scroll", "mouse", "hover", "links"],
          }),
        ],
      },
      {
        k: "option",
        steps: [
          st("browse", {
            site: "any",
            seconds: "{{ browse_seconds }}",
            do: ["scroll", "mouse", "hover", "click"],
          }),
        ],
      },
    ]),
  ];
}

function preClickSteps(selector: string, label: string, readBeforeClick: boolean): Step[] {
  const target: JSONObject = { by: [{ css: selector }], name: label };
  if (!readBeforeClick) {
    return [
      st("scroll", { mode: "to", target }),
      st("wait", { seconds: "1-2.5" }),
    ];
  }
  return [
    st("scroll", { mode: "to", target }),
    st("mouse_move", { seconds: "0.7-1.8" }),
    st("hover", { target, dwell: "0.6-1.6" }),
    st("wait", { seconds: "0.4-1.2" }),
  ];
}

function ifOrDirectTargetClick(targetAnchor: string, spec: SearchBoostSpec): Step[] {
  return [
    ...preClickSteps(targetAnchor, "Matched search result", spec.read_before_click),
    // Attempt 1: natural human mouse click
    st("click", {
      target: { by: [{ css: targetAnchor }], name: "Matched search result" },
    }),
  ];
}

function compileSteps(spec: SearchBoostSpec): Step[] {
  const canClickOther = spec.action_mode === "click_and_browse" && spec.other_sites_count > 0;
  const targetAnchor = "a[data-masq-serp-match='1']";
  const otherAnchor = "a[data-masq-other-match='1']";

  const clickMatchSteps: Step[] = [
    st("set", { name: "found", value: "{{ true }}" }),
    st("set", { name: "found_page", value: "{{ page_num + 1 }}" }),
    st("set", { name: "result_url", value: '{{ get(serp_match, "url", "") }}' }),
    st("set", { name: "direct_url", value: '{{ get(serp_match, "direct_url", "") }}' }),
    st("set", { name: "result_notes", value: 'pos={{ get(serp_match, "position", 0) }} of {{ get(serp_match, "match_count", 1) }} match(es)' }),
    ifStep(expr('lower(trim(action_mode)) == "impression_only"'), [
      st("scroll", {
        mode: "to",
        target: { by: [{ css: targetAnchor }], name: "Matched search result" },
      }),
      ...(spec.read_before_click ? [st("mouse_move", { seconds: "0.8-2" }), st("hover", { target: { by: [{ css: targetAnchor }], name: "Matched search result" }, dwell: "0.8-2" })] : []),
      st("wait", { seconds: "2-4" }),
      st("set", { name: "result_status", value: "impression" }),
      st("break"),
    ], [
      ...(canClickOther && spec.other_sites_mode !== "only_if_missing"
        ? [
            ifStep(expr("do_other_before and not other_done_this_kw"), [
              st("run_block", { block: "visit_other_sites", args: { max_visits: "{{ int(other_sites_count) }}" } }),
              st("set", { name: "other_done_this_kw", value: "{{ true }}" }),
              // Re-run target matcher on the live SERP after returning from competitor sites
              st("js", {
                code: SERP_MATCHER_JS,
                args: { domain: "{{ target_domain }}", path: "", engine: "{{ engine }}", pick: "{{ result_pick }}" },
                into: "serp_match",
              }),
              ifStep(expr('not get(serp_match, "found", false)'), [
                st("log", { message: "Target no longer visible on SERP after returning from other site; falling back to saved target URL.", level: "warn" }),
              ], [
                st("set", { name: "result_url", value: '{{ get(serp_match, "url", result_url) }}' }),
                st("set", { name: "direct_url", value: '{{ get(serp_match, "direct_url", direct_url) }}' }),
              ]),
            ]),
          ]
        : []),
      ...ifOrDirectTargetClick(targetAnchor, spec),
      st("wait", { seconds: "3-5" }),
      st("switch_tab", { by: "newest" }),
      st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
      st("page_info", { what: "url", into: "result_url" }),
      // Attempt 2: DOM click in same tab if the page stayed on the search engine
      ifStep(expr(STILL_ON_SERP_EXPR), [
        st("log", { message: "Click stayed on {{ engine }} ({{ result_url }}); trying direct link click…", level: "warn" }),
        st("js", {
          code: "const el = document.querySelector('a[data-masq-serp-match=\"1\"]'); if (el) { el.removeAttribute('target'); el.click(); return true; } return false;",
        }),
        st("wait", { seconds: "3-5" }),
        st("switch_tab", { by: "newest" }),
        st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
        st("page_info", { what: "url", into: "result_url" }),
      ]),
      // Attempt 3: direct navigation to matched target URL if still stuck on the SERP
      ifStep(expr(`(${STILL_ON_SERP_EXPR}) and trim(direct_url) != ""`), [
        st("log", { message: "Link click still stayed on {{ engine }}; opening matched target directly: {{ direct_url }}", level: "warn" }),
        st("goto", { url: "{{ direct_url }}", wait: "dom" }, undefined, { timeout: "25" }),
        st("page_info", { what: "url", into: "result_url" }),
      ]),
      // Never falsely report clicked or run browse on Google/Bing!
      ifStep(expr(STILL_ON_SERP_EXPR), [
        st("set", { name: "clicked", value: "{{ false }}" }),
        st("set", { name: "result_status", value: "click_failed" }),
        st("set", { name: "result_notes", value: "{{ result_notes }} | stayed on {{ engine }}" }),
        st("log", { message: "Could not leave {{ engine }} after clicking matched result; skipping browse.", level: "warn" }),
        st("break"),
      ], [
        st("set", { name: "clicked", value: "{{ true }}" }),
        st("set", { name: "result_status", value: "clicked" }),
        ifStep(expr("other_clicked_count > 0"), [
          st("set", { name: "result_notes", value: "{{ result_notes }} | other={{ other_clicked_count }}" }),
        ]),
        st("log", { message: "Landed on target: {{ result_url }}" }),
        st("consent", { wait: "3" }),
        ...targetBrowseSteps(spec),
        st("close_tab", { which: "others" }),
        st("break"),
      ]),
    ]),
  ];

  const visitOtherSitesBlock = st("define", { name: "visit_other_sites", inputs: "max_visits" }, [
    {
      k: "body",
      steps: [
        st("page_info", { what: "url", into: "serp_url" }),
        st("loop", { mode: "times", count: "{{ int(max_visits) }}", index: "other_visit_idx" }, [
          {
            k: "body",
            steps: [
              st("js", {
                code: SERP_OTHER_MATCHER_JS,
                args: { domain: "{{ target_domain }}", engine: "{{ engine }}", used_urls: "{{ used_other_urls }}" },
                into: "other_match",
              }),
              ifStep(expr('not get(other_match, "found", false)'), [
                st("log", { message: "No more non-target organic results to visit on {{ engine }}." }),
                st("break"),
              ]),
              st("set", { name: "other_url", value: '{{ get(other_match, "url", "") }}' }),
              st("set", { name: "other_direct_url", value: '{{ get(other_match, "direct_url", "") }}' }),
              st("list_add", { list: "used_other_urls", value: '{{ get(other_match, "key", "") }}' }),
              st("log", { message: 'Visiting other result {{ other_visit_idx + 1 }}/{{ int(max_visits) }} on {{ engine }}: {{ get(other_match, "url", "") }}' }),
              ...preClickSteps(otherAnchor, "Other organic search result", spec.read_before_click),
              st("click", { target: { by: [{ css: otherAnchor }], name: "Other organic search result" } }),
              st("wait", { seconds: "3-5" }),
              st("switch_tab", { by: "newest" }),
              st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
              st("page_info", { what: "url", into: "other_url" }),
              ifStep(expr(OTHER_STILL_ON_SERP_EXPR), [
                st("js", {
                  code: "const el = document.querySelector('a[data-masq-other-match=\"1\"]'); if (el) { el.removeAttribute('target'); el.click(); return true; } return false;",
                }),
                st("wait", { seconds: "3-5" }),
                st("switch_tab", { by: "newest" }),
                st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
                st("page_info", { what: "url", into: "other_url" }),
              ]),
              ifStep(expr(`(${OTHER_STILL_ON_SERP_EXPR}) and trim(other_direct_url) != ""`), [
                st("goto", { url: "{{ other_direct_url }}", wait: "dom" }, undefined, { timeout: "20" }),
                st("page_info", { what: "url", into: "other_url" }),
              ]),
              ifStep(expr(`not (${OTHER_STILL_ON_SERP_EXPR})`), [
                st("set", { name: "other_clicked_count", value: "{{ other_clicked_count + 1 }}" }),
                st("consent", { wait: "2" }),
                st("browse", {
                  site: "any",
                  seconds: "{{ other_sites_seconds }}",
                  do: ["scroll", "mouse", "hover"],
                }),
                // Return to SERP safely whether the link opened in a new tab or the same tab
                tryStep([
                  st("switch_tab", { by: "url", value: "{{ serp_url }}" }),
                  st("close_tab", { which: "others" }),
                ], [
                  st("back"),
                  st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
                  st("wait", { seconds: "1-2" }),
                ]),
                st("page_info", { what: "url", into: "other_url" }),
                ifStep(expr(`not (${OTHER_STILL_ON_SERP_EXPR}) and trim(serp_url) != ""`), [
                  st("goto", { url: "{{ serp_url }}", wait: "dom" }, undefined, { timeout: "20" }),
                  st("wait", { seconds: "1-2" }),
                ]),
              ], [
                st("log", { message: "Other result click stayed on {{ engine }}; skipping skim.", level: "warn" }),
              ]),
            ],
          },
        ]),
      ],
    },
  ]);

  const naturalSearchBlock = st("define", { name: "natural_search", inputs: "natural_mode" }, [
    {
      k: "body",
      steps: [
        tryStep([
          st("set", { name: "natural_query", value: `{{ random_choice(${JSON.stringify(NATURAL_QUERIES)}) }}` }),
          st("if", {}, [
            { k: "then", cond: expr('lower(trim(search_engine)) == "google"'), steps: [st("set", { name: "engine", value: "google" })] },
            { k: "elif", cond: expr('lower(trim(search_engine)) == "bing"'), steps: [st("set", { name: "engine", value: "bing" })] },
            { k: "else", steps: [st("set", { name: "engine", value: '{{ random_choice(["google", "bing"]) }}' })] },
          ]),
          st("log", { message: '{{ "Warm-up" if natural_mode == "warmup" else "Natural" }} search on {{ engine }}: "{{ natural_query }}"' }),
          st("close_tab", { which: "others" }),
          st("if", {}, [
            {
              k: "then",
              cond: expr('engine == "google"'),
              steps: [
                st("goto", { url: "https://www.google.com/", wait: "dom" }),
                st("consent", { wait: "3" }),
                st("wait", { seconds: "1-2.5" }),
                st("type", { target: { by: [{ css: "textarea[name='q']" }, { css: "input[name='q']" }], name: "Google search box" }, text: "{{ natural_query }}", clear: true }),
              ],
            },
            {
              k: "else",
              steps: [
                st("goto", { url: "https://www.bing.com/", wait: "dom" }),
                st("consent", { wait: "3" }),
                st("wait", { seconds: "1-2.5" }),
                st("type", { target: { by: [{ css: "#sb_form_q" }, { css: "textarea[name='q']" }, { css: "input[name='q']" }], name: "Bing search box" }, text: "{{ natural_query }}", clear: true }),
              ],
            },
          ]),
          st("press", { keys: "Enter" }),
          st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
          st("wait", { seconds: "2-4" }),
          st("scroll", { mode: "time", seconds: "3-6" }),
          ...(spec.action_mode === "click_and_browse"
            ? [
                st("js", {
                  code: SERP_OTHER_MATCHER_JS,
                  args: { domain: "", engine: "{{ engine }}", used_urls: [] },
                  into: "other_match",
                }),
                ifStep(expr('get(other_match, "found", false)'), [
                  st("set", { name: "other_direct_url", value: '{{ get(other_match, "direct_url", "") }}' }),
                  ...preClickSteps(otherAnchor, "Natural search result", spec.read_before_click),
                  st("click", { target: { by: [{ css: otherAnchor }], name: "Natural search result" } }),
                  st("wait", { seconds: "3-5" }),
                  st("switch_tab", { by: "newest" }),
                  st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
                  st("page_info", { what: "url", into: "other_url" }),
                  ifStep(expr(`(${OTHER_STILL_ON_SERP_EXPR}) and trim(other_direct_url) != ""`), [
                    st("goto", { url: "{{ other_direct_url }}", wait: "dom" }, undefined, { timeout: "20" }),
                    st("page_info", { what: "url", into: "other_url" }),
                  ]),
                  ifStep(expr(`not (${OTHER_STILL_ON_SERP_EXPR})`), [
                    st("set", { name: "browse_time_now", value: '{{ warmup_seconds if natural_mode == "warmup" else other_sites_seconds }}' }),
                    st("consent", { wait: "2" }),
                    st("browse", { site: "any", seconds: "{{ browse_time_now }}", do: ["scroll", "mouse", "hover"] }),
                  ]),
                  st("close_tab", { which: "others" }),
                ]),
              ]
            : []),
        ], [
          st("log", { message: "Natural/warm-up search skipped: {{ err.message }}", level: "warn" }),
        ]),
      ],
    },
  ]);

  const rotateProxyBlock = st("define", { name: "rotate_proxy", inputs: "reason" }, [
    {
      k: "body",
      steps: [
        st("set", { name: "proxy_ok", value: "{{ false }}" }),
        ifStep(expr('lower(trim(proxy_mode)) == "direct"'), [
          st("log", { message: "proxy_mode=direct: using direct connection without proxy ({{ reason }})." }),
          st("return", { values: { ok: "{{ true }}" } }),
        ]),
        ifStep(expr('lower(trim(proxy_mode)) == "keep" and reason != "round"'), [
          st("log", { message: "proxy_mode=keep: keeping current proxy ({{ reason }})." }),
          st("return", { values: { ok: "{{ true }}" } }),
        ]),
        ifStep(expr('is_empty(proxy_mode) or lower(trim(proxy_mode)) == "keep"'), [
          st("log", { message: "Changing proxy from pool ({{ reason }})." }),
        ]),
        ifStep(expr('rotate_fingerprint and reason != "round"'), [
          tryStep(
            [st("new_seed", { reopen: false })],
            [st("log", { message: "Fingerprint rotation skipped: {{ err.message }}", level: "warn" })],
          ),
        ]),
        st("if", {}, [
          {
            k: "then",
            cond: expr('lower(trim(proxy_mode)) == "ip"'),
            steps: [
              tryStep([
                ifStep(isTrue("reopen_now"), [ipProxyStep(true)], [ipProxyStep(false)]),
                st("set", { name: "proxy_ok", value: "{{ true }}" }),
              ], [
                st("log", { message: "IP rotation failed ({{ err.message }}); falling back to proxy pool.", level: "warn" }),
                tryStep([
                  ifStep(isTrue("reopen_now"), [randomProxyStep(spec, true)], [randomProxyStep(spec, false)]),
                  st("set", { name: "proxy_ok", value: "{{ true }}" }),
                ], [
                  st("log", { message: "Pool fallback also failed: {{ err.message }}", level: "warn" }),
                ]),
              ]),
            ],
          },
          {
            k: "else",
            steps: [
              tryStep([
                ifStep(isTrue("reopen_now"), [randomProxyStep(spec, true)], [randomProxyStep(spec, false)]),
                st("set", { name: "proxy_ok", value: "{{ true }}" }),
              ], [
                st("log", { message: "Pool rotation failed ({{ err.message }}); falling back to IP rotation.", level: "warn" }),
                tryStep([
                  ifStep(isTrue("reopen_now"), [ipProxyStep(true)], [ipProxyStep(false)]),
                  st("set", { name: "proxy_ok", value: "{{ true }}" }),
                ], [
                  st("log", { message: "IP rotation fallback also failed: {{ err.message }}", level: "warn" }),
                ]),
              ]),
            ],
          },
        ]),
        st("log", { message: "Proxy rotation ({{ reason }}, ok={{ proxy_ok }}): {{ current_proxy }}" }),
        st("return", { values: { ok: "{{ proxy_ok }}" } }),
      ],
    },
  ]);

  const detectBotBlock = st("define", { name: "detect_bot_check", inputs: "" }, [
    {
      k: "body",
      steps: [
        ifStep(
          {
            any: true,
            rows: [
              { op: "url_contains", right: "/sorry/" },
              { op: "url_contains", right: "bing.com/captcha" },
              { op: "page_has", right: "unusual traffic from your computer network" },
              { op: "page_has", right: "Our systems have detected unusual traffic" },
              { op: "page_has", right: "Verify you are human" },
              { op: "page_has", right: "Please solve the challenge below" },
              {
                op: "visible",
                target: {
                  by: [{ css: "iframe[src*='recaptcha/api2/anchor']:not([src*='size=invisible']), iframe[src*='challenges.cloudflare.com'], #sorry-form, #captcha-form, #b_captcha" }],
                  name: "CAPTCHA widget",
                },
              },
            ],
          },
          [st("return", { values: { detected: "{{ true }}" } })],
          [st("return", { values: { detected: "{{ false }}" } })],
        ),
      ],
    },
  ]);

  const checkSolveBlock = st("define", { name: "check_and_solve_bot_check", inputs: "" }, [
    {
      k: "body",
      steps: [
        st("run_block", { block: "detect_bot_check", into: { detected: "blocked" } }),
        ifStep(isFalse("blocked"), [st("return", { values: { blocked: "{{ false }}" } })]),
        st("log", { message: "Bot check detected on {{ engine }} for '{{ keyword }}'. Trying CAPTCHA solver…", level: "warn" }),
        tryStep([
          st("captcha", { kind: "auto", method: "auto", wait: "8", into: "captcha_result" }),
          st("wait", { seconds: "2-4" }),
          st("log", { message: "CAPTCHA attempt finished: {{ captcha_result }}" }),
        ], [
          st("log", { message: "CAPTCHA solve failed: {{ err.message }}", level: "warn" }),
        ]),
        st("run_block", { block: "detect_bot_check", into: { detected: "blocked" } }),
        st("return", { values: { blocked: "{{ blocked }}" } }),
      ],
    },
  ]);

  const logResultBlock = st("define", { name: "log_result", inputs: "" }, [
    {
      k: "body",
      steps: [
        st("log", { message: '[{{ engine }}] "{{ keyword }}" -> {{ result_status }} (found={{ found }}, page={{ found_page }}, clicked={{ clicked }}, proxy={{ current_proxy }})' }),
        ifStep(expr('trim(log_csv_path) != ""'), [
          st("set", {
            name: "effective_csv_path",
            value: '{{ regex_replace("\\\\.[Cc][Ss][Vv]$", trim(log_csv_path), "-" + profile.id + ".csv") if csv_per_profile else trim(log_csv_path) }}',
          }),
          tryStep([
            st("file_write", {
              path: "{{ effective_csv_path }}",
              format: "csv",
              mode: "append",
              value: '{{ {"timestamp": now("%Y-%m-%d %H:%M:%S"), "profile": profile.name, "engine": engine, "proxy": current_proxy, "keyword": keyword, "found": found, "page": found_page, "clicked": clicked, "status": result_status, "url": result_url, "notes": result_notes} }}',
            }),
          ], [
            st("log", { message: "Failed to append CSV log: {{ err.message }}", level: "warn" }),
          ]),
        ]),
      ],
    },
  ]);

  const loadKeywordsStep = st("if", {}, [
    {
      k: "then",
      cond: expr('trim(keywords) != ""'),
      steps: [
        st("set", { name: "raw_lines", value: '{{ lines(regex_replace("[,;]+", keywords, "\\n")) }}' }),
        st("loop", { mode: "each", list: "{{ raw_lines }}", as: "kw_item" }, [
          {
            k: "body",
            steps: [
              ifStep(expr('trim(kw_item) != "" and not starts_with(trim(kw_item), "#")'), [
                st("list_add", { list: "kw_list", value: "{{ trim(kw_item) }}" }),
              ]),
            ],
          },
        ]),
      ],
    },
    {
      k: "elif",
      cond: expr('trim(keywords_file) != ""'),
      steps: [
        st("file_exists", { path: "{{ trim(keywords_file) }}", into: "file_ok" }),
        ifStep(isFalse("file_ok"), [st("stop", { status: "failure", message: "Keywords file not found: {{ trim(keywords_file) }}" })]),
        ifStep(
          expr('ends_with(lower(trim(keywords_file)), ".csv")'),
          [
            st("file_read", { path: "{{ trim(keywords_file) }}", format: "csv", into: "raw_csv" }),
            st("loop", { mode: "each", list: "{{ raw_csv }}", as: "csv_row" }, [
              {
                k: "body",
                steps: [
                  st("if", {}, [
                    { k: "then", cond: expr('has(csv_row, "keyword")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.keyword) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "keywords")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.keywords) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "query")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.query) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "term")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.term) }}" })] },
                    { k: "else", steps: [st("set", { name: "row_kw", value: '{{ trim(first(values(csv_row), "")) }}' })] },
                  ]),
                  ifStep(expr('row_kw != ""'), [st("list_add", { list: "kw_list", value: "{{ row_kw }}" })]),
                ],
              },
            ]),
          ],
          [
            st("file_read", { path: "{{ trim(keywords_file) }}", format: "lines", into: "raw_lines" }),
            st("loop", { mode: "each", list: "{{ raw_lines }}", as: "kw_item" }, [
              {
                k: "body",
                steps: [
                  ifStep(expr('trim(kw_item) != "" and not starts_with(trim(kw_item), "#")'), [
                    st("list_add", { list: "kw_list", value: "{{ trim(kw_item) }}" }),
                  ]),
                ],
              },
            ]),
          ],
        ),
      ],
    },
    {
      k: "else",
      steps: [st("stop", { status: "failure", message: "Provide either 'keywords' or 'keywords_file'." })],
    },
  ]);

  const paginateStep = st("if", {}, [
    {
      k: "then",
      cond: expr('engine == "bing"'),
      steps: [
        ifStep({ rows: [{ op: "missing", target: { by: [{ css: "a.sb_pagN, a[title='Next page']" }], name: "Bing next page" } }] }, [st("break")]),
        st("click", { target: { by: [{ css: "a.sb_pagN" }, { css: "a[title='Next page']" }], name: "Bing next page" }, expects_nav: true }),
      ],
    },
    {
      k: "else",
      steps: [
        st("if", {}, [
          {
            k: "then",
            cond: { rows: [{ op: "visible", target: { by: [{ css: "#pnnext" }, { css: "a[aria-label='Next']" }], name: "Google next page" } }] },
            steps: [st("click", { target: { by: [{ css: "#pnnext" }, { css: "a[aria-label='Next']" }], name: "Google next page" }, expects_nav: true })],
          },
          {
            k: "elif",
            cond: {
              rows: [{
                op: "visible",
                target: {
                  by: [{ css: "a[aria-label*='More results' i]" }, { role: "button", name: "More results" }, { role: "link", name: "More results" }],
                  name: "Google more results",
                },
              }],
            },
            steps: [
              st("click", {
                target: {
                  by: [{ css: "a[aria-label*='More results' i]" }, { role: "button", name: "More results" }, { role: "link", name: "More results" }],
                  name: "Google more results",
                },
              }),
            ],
          },
          { k: "else", steps: [st("break")] },
        ]),
      ],
    },
  ]);

  const mainLoop = st("loop", { mode: "each", list: "{{ kw_list }}", as: "keyword", index: "kw_index" }, [
    {
      k: "body",
      steps: [
        st("set", { name: "found", value: "{{ false }}" }),
        st("set", { name: "found_page", value: "{{ 0 }}" }),
        st("set", { name: "clicked", value: "{{ false }}" }),
        st("set", { name: "result_status", value: "pending" }),
        st("set", { name: "result_url", value: "" }),
        st("set", { name: "result_notes", value: "" }),
        st("set", { name: "done_keyword", value: "{{ false }}" }),
        st("set", { name: "used_other_urls", value: "{{ [] }}" }),
        st("set", { name: "other_done_this_kw", value: "{{ false }}" }),
        st("set", { name: "other_clicked_count", value: "{{ 0 }}" }),
        st("set", {
          name: "do_other_before",
          value: spec.other_sites_mode === "before_target"
            ? "{{ int(other_sites_count) > 0 }}"
            : spec.other_sites_mode === "random"
              ? "{{ int(other_sites_count) > 0 and random_int(0, 1) == 1 }}"
              : "{{ false }}",
        }),
        st("if", {}, [
          { k: "then", cond: expr('lower(trim(search_engine)) == "google"'), steps: [st("set", { name: "engine", value: "google" })] },
          { k: "elif", cond: expr('lower(trim(search_engine)) == "bing"'), steps: [st("set", { name: "engine", value: "bing" })] },
          { k: "else", steps: [st("set", { name: "engine", value: '{{ random_choice(["google", "bing"]) }}' })] },
        ]),
        st("log", { message: 'Keyword {{ kw_index + 1 }}/{{ len(kw_list) }} (round {{ round_num + 1 }}): "{{ keyword }}" on {{ engine }}' }),
        ifStep(
          expr('lower(trim(proxy_mode)) != "keep" and lower(trim(proxy_mode)) != "direct" and ((rotate_on_start and round_num == 0 and kw_index == 0) or (rotate_per_keyword and kw_index > 0) or (rotate_per_keyword and round_num > 0 and kw_index == 0 and not after_run_proxy))'),
          [st("run_block", { block: "rotate_proxy", args: { reason: "keyword" } })],
        ),
        st("loop", { mode: "times", count: "{{ int(max_retries) + 1 }}", index: "attempt_num" }, [
          {
            k: "body",
            steps: [
              ifStep(isTrue("done_keyword"), [st("break")]),
              tryStep([
                st("close_tab", { which: "others" }),
                st("if", {}, [searchEngineBranch("google"), searchEngineBranch("bing")]),
                st("run_block", { block: "check_and_solve_bot_check", into: { blocked: "blocked" } }),
                ifStep(isTrue("blocked"), [
                  st("set", { name: "result_status", value: "captcha_blocked" }),
                  st("set", { name: "result_notes", value: "Blocked on SERP after search" }),
                  ifStep(expr("attempt_num < int(max_retries)"), [
                    st("run_block", { block: "rotate_proxy", args: { reason: "captcha" } }),
                  ]),
                  st("continue"),
                ]),
                st("loop", { mode: "times", count: "{{ int(max_pages) }}", index: "page_num" }, [
                  {
                    k: "body",
                    steps: [
                      st("scroll", { mode: "time", seconds: "3-6" }),
                      ...(spec.read_before_click ? [st("mouse_move", { seconds: "0.6-1.5" })] : []),
                      st("js", {
                        code: SERP_MATCHER_JS,
                        args: { domain: "{{ target_domain }}", path: "", engine: "{{ engine }}", pick: "{{ result_pick }}" },
                        into: "serp_match",
                      }),
                      ifStep(
                        expr('get(serp_match, "found", false)'),
                        [
                          st("log", {
                            message: 'Matched "{{ target_domain }}" on {{ engine }} page {{ page_num + 1 }} — picked 1 of {{ get(serp_match, "match_count", 1) }} (pos={{ get(serp_match, "position", 0) }}, checked={{ get(serp_match, "checked", 0) }}): {{ get(serp_match, "url", "") }}',
                          }),
                          ...clickMatchSteps,
                        ],
                        [
                          st("log", {
                            message: 'No match on {{ engine }} page {{ page_num + 1 }} (checked {{ get(serp_match, "checked", 0) }} links on {{ get(serp_match, "page_host", "") }}).',
                          }),
                        ],
                      ),
                      ifStep(expr("page_num + 1 >= int(max_pages)"), [st("break")]),
                      paginateStep,
                      st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
                      st("wait", { seconds: "2-4" }),
                      st("run_block", { block: "check_and_solve_bot_check", into: { blocked: "blocked" } }),
                      ifStep(isTrue("blocked"), [
                        st("set", { name: "result_status", value: "captcha_blocked" }),
                        st("set", { name: "result_notes", value: "Blocked on page {{ page_num + 2 }}" }),
                        st("break"),
                      ]),
                    ],
                  },
                ]),
                ifStep(expr('result_status == "captcha_blocked" and not found'), [
                  ifStep(expr("attempt_num < int(max_retries)"), [
                    st("run_block", { block: "rotate_proxy", args: { reason: "captcha" } }),
                  ]),
                  st("continue"),
                ]),
                ifStep(isFalse("found"), [
                  ...(canClickOther
                    ? [
                        ifStep(expr("not other_done_this_kw"), [
                          st("run_block", { block: "visit_other_sites", args: { max_visits: "{{ int(other_sites_count) }}" } }),
                          st("set", { name: "other_done_this_kw", value: "{{ true }}" }),
                        ]),
                      ]
                    : []),
                  st("set", { name: "result_status", value: "not_found" }),
                  st("set", {
                    name: "result_notes",
                    value: canClickOther
                      ? "Checked up to {{ max_pages }} page(s){{ \" | other=\" + text(other_clicked_count) if other_clicked_count > 0 else \"\" }}"
                      : "Checked up to {{ max_pages }} page(s)",
                  }),
                ]),
                st("set", { name: "done_keyword", value: "{{ true }}" }),
              ], [
                ifStep(expr('contains(lower(err.message), "target page, context or browser has been closed")'), [
                  st("set", { name: "result_status", value: "error" }),
                  st("set", { name: "result_notes", value: "{{ err.message }}" }),
                  st("run_block", { block: "log_result" }),
                  st("stop", { status: "failure", message: "Browser closed unexpectedly: {{ err.message }}" }),
                ]),
                ifStep(isTrue("clicked"), [
                  st("set", { name: "result_status", value: "clicked" }),
                  st("set", { name: "result_notes", value: "{{ result_notes }} | browse interrupted: {{ err.message }}" }),
                  st("set", { name: "done_keyword", value: "{{ true }}" }),
                  st("log", { message: "Clicked target for '{{ keyword }}' on {{ engine }}, then browse stopped early: {{ err.message }}", level: "warn" }),
                ], [
                  st("set", { name: "result_status", value: "error" }),
                  st("set", { name: "result_notes", value: "{{ err.message }}" }),
                  st("log", { message: "Attempt {{ attempt_num + 1 }} failed for '{{ keyword }}' on {{ engine }}: {{ err.message }}", level: "warn" }),
                  ifStep(expr("attempt_num < int(max_retries)"), [
                    st("run_block", { block: "rotate_proxy", args: { reason: "error" } }),
                  ]),
                ]),
              ]),
            ],
          },
        ]),
        st("run_block", { block: "log_result" }),
        ...(spec.mix_natural_queries
          ? [
              ifStep(expr("kw_index == natural_insert_idx"), [
                st("wait", { seconds: "3-8" }),
                st("run_block", { block: "natural_search", args: { natural_mode: "mid" } }),
              ]),
            ]
          : []),
        ifStep(expr("kw_index + 1 < len(kw_list)"), [st("wait", { seconds: "{{ keyword_pause }}" })]),
      ],
    },
  ]);

  const hasClear = spec.after_run_clear.length > 0;
  const clearCats: ClearCategory[] = spec.after_run_clear.includes("everything") ? ["everything"] : spec.after_run_clear;
  const willRotateProxy = spec.after_run_proxy && spec.proxy_mode !== "direct";
  const hasAfterRun = willRotateProxy || spec.after_run_seed || hasClear;

  const afterRunActions: Step[] = [];
  if (spec.after_run_seed) {
    const reopenSeedOnly = !willRotateProxy && !hasClear;
    afterRunActions.push(
      tryStep(
        reopenSeedOnly
          ? [ifStep(isTrue("is_last_round"), [st("new_seed", { reopen: false })], [st("new_seed", { reopen: true })])]
          : [st("new_seed", { reopen: false })],
        [st("log", { message: "After-round fingerprint change skipped: {{ err.message }}", level: "warn" })],
      ),
    );
  }
  if (willRotateProxy) {
    afterRunActions.push(
      st("set", { name: "reopen_now", value: hasClear ? "{{ false }}" : "{{ not is_last_round }}" }),
      st("run_block", { block: "rotate_proxy", args: { reason: "round" } }),
      st("set", { name: "reopen_now", value: "{{ true }}" }),
    );
  }
  if (hasClear) {
    afterRunActions.push(
      ifStep(
        isTrue("is_last_round"),
        [st("clear_data", { categories: clearCats, reopen: false, into: "removed_items" })],
        [st("clear_data", { categories: clearCats, reopen: true, into: "removed_items" })],
      ),
    );
    if (clearCats.some((c) => c === "history" || c === "cookies" || c === "everything")) {
      afterRunActions.push(st("set", { name: "warmup_done", value: "{{ false }}" }));
    }
  }

  const roundBody: Step[] = [
    st("set", { name: "is_last_round", value: "{{ int(loop_runs) > 0 and (round_num + 1 >= int(loop_runs)) }}" }),
    st("set", { name: "kw_list", value: "{{ all_kw_list }}" }),
    ifStep(isTrue("shuffle_keywords"), [st("set", { name: "kw_list", value: "{{ shuffle(kw_list) }}" })]),
    ifStep(expr("int(max_keywords) > 0 and len(kw_list) > int(max_keywords)"), [
      st("set", { name: "kw_list", value: "{{ slice(kw_list, 0, int(max_keywords)) }}" }),
    ]),
    st("log", { message: "Round {{ round_num + 1 }}{{ \"/\" + text(int(loop_runs)) if int(loop_runs) > 0 else \" (loop)\" }}: {{ len(kw_list) }} keyword(s) for '{{ clean_domain }}'." }),
    ...(spec.warmup_before_search
      ? [
          ifStep(isFalse("warmup_done"), [
            st("run_block", { block: "natural_search", args: { natural_mode: "warmup" } }),
            st("set", { name: "warmup_done", value: "{{ true }}" }),
            st("wait", { seconds: "3-7" }),
          ]),
        ]
      : []),
    ...(spec.mix_natural_queries
      ? [
          ifStep(expr("len(kw_list) >= 2"), [
            st("set", { name: "natural_insert_idx", value: "{{ random_int(0, len(kw_list) - 2) }}" }),
          ], [
            st("set", { name: "natural_insert_idx", value: "{{ 0 if random_int(0, 2) == 0 else -1 }}" }),
          ]),
        ]
      : []),
    mainLoop,
    ...(hasAfterRun
      ? [
          ifStep(
            expr("not is_last_round or clear_after_final"),
            afterRunActions,
          ),
        ]
      : []),
    ifStep(isFalse("is_last_round"), [
      st("log", { message: "Waiting {{ loop_pause }}s before next round…" }),
      st("wait", { seconds: "{{ loop_pause }}" }),
    ]),
  ];

  const outerLoop = spec.loop_runs === 0
    ? st("loop", { mode: "while", cond: expr("true"), max: 10000, index: "round_num" }, [{ k: "body", steps: roundBody }])
    : st("loop", { mode: "times", count: "{{ int(loop_runs) }}", index: "round_num" }, [{ k: "body", steps: roundBody }]);

  return [
    rotateProxyBlock,
    detectBotBlock,
    checkSolveBlock,
    logResultBlock,
    visitOtherSitesBlock,
    naturalSearchBlock,
    st("set", {
      name: "clean_domain",
      value: '{{ regex_replace(":\\\\d+$", regex_replace("^www\\\\.", lower(split(regex_replace("^[a-z][a-z0-9+.-]*://", trim(target_domain), ""), "/")[0]), ""), "") }}',
    }),
    ifStep({ rows: [{ left: "{{ clean_domain }}", op: "empty" }] }, [
      st("stop", { status: "failure", message: "Set target_domain to the website domain (for example: example.com)." }),
    ]),
    st("set", { name: "kw_list", value: "{{ [] }}" }),
    loadKeywordsStep,
    ifStep({ rows: [{ left: "{{ len(kw_list) }}", op: "eq", right: "0" }] }, [
      st("stop", { status: "failure", message: "No keywords were loaded. Check your keyword list or file." }),
    ]),
    st("set", { name: "all_kw_list", value: "{{ kw_list }}" }),
    st("set", { name: "reopen_now", value: "{{ true }}" }),
    ...(spec.proxy_mode === "direct"
      ? [
          tryStep(
            [
              st("set_proxy", { use: "none", reopen: true, into: "current_proxy" }),
              st("set", { name: "current_proxy", value: "direct" }),
            ],
            [st("stop", { status: "failure", message: "Couldn't switch to direct connection: {{ err.message }}" })],
          ),
        ]
      : []),
    st("log", { message: "Starting Search Traffic campaign for '{{ clean_domain }}' ({{ len(all_kw_list) }} total keyword(s), {{ search_engine }}, {{ action_mode }}, proxy={{ proxy_mode }}, loops={{ loop_runs }})." }),
    outerLoop,
    st("log", { message: "Finished Search Traffic campaign for '{{ clean_domain }}'." }),
  ];
}

const INPUT_VARS = [
  "target_domain", "result_pick", "keywords", "keywords_file", "search_engine", "action_mode", "max_pages",
  "max_keywords", "shuffle_keywords", "browse_seconds", "keyword_pause",
  "other_sites_count", "other_sites_mode", "other_sites_seconds",
  "warmup_before_search", "warmup_seconds", "mix_natural_queries", "read_before_click", "vary_browse_style",
  "proxy_mode", "proxy_country", "rotate_per_keyword", "rotate_on_start", "rotate_fingerprint", "max_retries",
  "log_csv_path", "csv_per_profile", "loop_runs", "loop_pause",
  "after_run_proxy", "after_run_seed", "clear_after_final",
];

function describeSpec(spec: SearchBoostSpec): string {
  const host = normalizeDomain(spec.target_domain) || "target site";
  return `${actionModeLabel(spec.action_mode)} for ${host} on ${searchEngineLabel(spec.search_engine)}.`;
}

/** Rebuilds a Search Traffic flow's vars, inputs, description, settings and steps in place from `spec`. */
export function setFlowSearchBoost(f: Flow, spec: SearchBoostSpec): void {
  f.kind = searchBoostKind;
  f.description = describeSpec(spec);
  f.vars = compileVars(spec);
  f.inputs = [...INPUT_VARS];
  f.outputs = [];
  f.settings = { ...f.settings, pace: f.settings.pace ?? "normal", on_error: "continue", keep_open: false, bot_checks: "ignore" };
  f.steps = compileSteps(spec);
}

/** Builds a brand-new Search Traffic campaign flow, optionally starting from a preset. */
export function newSearchBoostFlow(name: string, preset?: Partial<SearchBoostSpec>): Flow {
  const f = newFlow(name);
  const spec = { ...newSearchBoostSpec(), ...(preset ?? {}) };
  setFlowSearchBoost(f, spec);
  return f;
}

/** Recompiles an existing Search Traffic flow from its own spec so older saved campaigns always get the latest fixes. */
export function refreshSearchBoostFlow(f: Flow): Flow {
  if (!flowIsSearchBoost(f)) return f;
  const copy = cloneJSON(f);
  setFlowSearchBoost(copy, flowSearchBoost(f));
  return copy;
}

/** Makes a plain editable Flow copy of a Search Traffic campaign (fresh id and step ids). */
export function duplicateSearchBoostAsFlow(f: Flow, name: string): Flow {
  const copy = cloneJSON(f);
  copy.id = "";
  copy.name = name;
  delete copy.kind;
  const reid = (steps: Step[]): Step[] =>
    steps.map((s) => ({
      ...s,
      id: newStepID(),
      ...(s.branches ? { branches: s.branches.map((b) => ({ ...b, steps: reid(b.steps) })) } : {}),
    }));
  copy.steps = reid(copy.steps);
  return copy;
}
