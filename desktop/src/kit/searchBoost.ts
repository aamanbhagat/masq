// Search Traffic campaigns (v2): a flow of kind "search_boost" compiled from a compact SearchBoostSpec.
// Every setting lives in the flow's own vars (defaults) and compiled steps, so core/src/automation.rs,
// runner/flow.py, Run Plans, Schedules, Telegram, MCP and .masqflow.json import/export all work untouched.
import { makeStep, newFlow, newStepID, walk, type Branch, type Flow, type FlowVar, type Step } from "./flowTree.ts";
import { asArray, asBool, asNumber, asString, cloneJSON, type JSONObject, type JSONValue } from "./json.ts";
import type { ClearCategory } from "./models.ts";
import { getNaturalQueriesForCountry, resolveEngineHome, resolveTimezoneForCountry } from "./searchBoostKeywords.ts";

export const searchBoostKind = "search_boost";

export const clearDataChoices: { key: ClearCategory; label: string }[] = [
  { key: "cache", label: "Cache" },
  { key: "cookies", label: "Cookies" },
  { key: "history", label: "History" },
  { key: "session", label: "Session" },
  { key: "passwords", label: "Passwords" },
  { key: "everything", label: "Everything" },
];

export type SearchEngineMode = "both" | "google" | "bing" | "duckduckgo" | "yahoo" | "brave" | "all";
export type ProxyRotationMode = "pool" | "ip" | "keep" | "direct";
export type ProxyFailPolicy = "pause_and_alert" | "stop" | "skip_keyword" | "allow_fallback";
export type SearchActionMode = "click_and_browse" | "impression_only";
export type KeywordSourceMode = "inline" | "file";
export type ResultPickMode = "random" | "first";
export type OtherSitesMode = "before_target" | "random" | "only_if_missing";
export type ClickPolicy = "strict_human" | "allow_js_fallback" | "allow_direct_fallback";
export type EngineStickiness = "session" | "per_keyword";
export type LogFormat = "csv" | "jsonl" | "both";
export type SerpFeature = "organic" | "featured_snippet" | "ai_overview" | "sitelink" | "video" | "news" | "local_pack";

export const serpFeatureChoices: { key: SerpFeature; label: string }[] = [
  { key: "organic", label: "Organic" },
  { key: "featured_snippet", label: "Snippet" },
  { key: "ai_overview", label: "AI Overview" },
  { key: "sitelink", label: "Sitelinks" },
  { key: "video", label: "Video" },
  { key: "news", label: "News" },
  { key: "local_pack", label: "Local Pack" },
];

export interface SearchBoostSpec {
  target_domain: string;
  result_pick: ResultPickMode;
  keyword_source: KeywordSourceMode;
  keywords: string;
  keywords_file: string;
  keyword_sync_url: string;
  search_engine: SearchEngineMode;
  engine_stickiness: EngineStickiness;
  engine_google_pct: number;
  localize_engine: boolean;
  action_mode: SearchActionMode;
  click_policy: ClickPolicy;
  verify_referrer: boolean;
  serp_features: SerpFeature[];
  max_pages: number;
  max_keywords: number;
  max_clicks_per_keyword: number;
  daily_click_budget: number;
  ramp_daily_pct: number;
  use_shared_queue: boolean;
  shuffle_keywords: boolean;
  browse_seconds: string;
  target_scroll_pct: string;
  target_internal_pages: string;
  keyword_pause: string;
  other_sites_count: number;
  other_sites_mode: OtherSitesMode;
  other_sites_seconds: string;
  warmup_before_search: boolean;
  warmup_seconds: string;
  mix_natural_queries: boolean;
  natural_queries_file: string;
  read_before_click: boolean;
  vary_browse_style: boolean;
  allow_serp_bar_reuse: boolean;
  proxy_mode: ProxyRotationMode;
  proxy_country: string;
  proxy_unused: boolean;
  proxy_working: boolean;
  proxy_fail_policy: ProxyFailPolicy;
  verify_ip_change: boolean;
  proxy_cooldown_min: number;
  rotate_per_keyword: boolean;
  rotate_on_start: boolean;
  rotate_fingerprint: boolean;
  clear_on_seed_rotate: boolean;
  max_retries: number;
  backoff_base_sec: number;
  breaker_max_blocks: number;
  log_csv_path: string;
  log_format: LogFormat;
  csv_per_profile: boolean;
  screenshot_on_issue: boolean;
  notify_telegram: boolean;
  webhook_url: string;
  active_hours: string;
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
    keyword_sync_url: "",
    search_engine: "both",
    engine_stickiness: "session",
    engine_google_pct: 80,
    localize_engine: true,
    action_mode: "click_and_browse",
    click_policy: "strict_human",
    verify_referrer: true,
    serp_features: ["organic"],
    max_pages: 3,
    max_keywords: 0,
    max_clicks_per_keyword: 0,
    daily_click_budget: 0,
    ramp_daily_pct: 0,
    use_shared_queue: true,
    shuffle_keywords: true,
    browse_seconds: "45-90",
    target_scroll_pct: "50-90",
    target_internal_pages: "0-2",
    keyword_pause: "8-18",
    other_sites_count: 1,
    other_sites_mode: "before_target",
    other_sites_seconds: "8-22",
    warmup_before_search: true,
    warmup_seconds: "12-25",
    mix_natural_queries: true,
    natural_queries_file: "",
    read_before_click: true,
    vary_browse_style: true,
    allow_serp_bar_reuse: true,
    proxy_mode: "pool",
    proxy_country: "",
    proxy_unused: false,
    proxy_working: false,
    proxy_fail_policy: "pause_and_alert",
    verify_ip_change: true,
    proxy_cooldown_min: 30,
    rotate_per_keyword: false,
    rotate_on_start: false,
    rotate_fingerprint: false,
    clear_on_seed_rotate: true,
    max_retries: 2,
    backoff_base_sec: 15,
    breaker_max_blocks: 5,
    log_csv_path: "~/Downloads/search-traffic-log.csv",
    log_format: "csv",
    csv_per_profile: true,
    screenshot_on_issue: false,
    notify_telegram: false,
    webhook_url: "",
    active_hours: "",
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
      click_policy: "strict_human",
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
      click_policy: "strict_human",
      max_pages: 3,
      browse_seconds: "60-120",
      keyword_pause: "15-30",
      proxy_mode: "ip",
      rotate_per_keyword: true,
      rotate_fingerprint: true,
      clear_on_seed_rotate: true,
      max_retries: 2,
    },
  },
  {
    id: "local-seo",
    name: "Local SEO",
    tagline: "Regional engine routing, snippets & local packs",
    symbol: "network",
    patch: {
      search_engine: "google",
      localize_engine: true,
      action_mode: "click_and_browse",
      click_policy: "strict_human",
      serp_features: ["organic", "local_pack", "featured_snippet"],
      max_pages: 3,
      browse_seconds: "50-100",
      other_sites_count: 1,
      other_sites_mode: "before_target",
      proxy_mode: "pool",
      active_hours: "08:00-21:00",
    },
  },
  {
    id: "deep-discovery",
    name: "Multi-engine discovery",
    tagline: "Balanced Google, Bing, DDG, Yahoo & Brave runs",
    symbol: "globe",
    patch: {
      search_engine: "all",
      engine_stickiness: "session",
      action_mode: "click_and_browse",
      click_policy: "strict_human",
      serp_features: ["organic", "featured_snippet", "ai_overview", "sitelink"],
      max_pages: 4,
      browse_seconds: "60-120",
      target_internal_pages: "1-2",
      log_format: "both",
      proxy_mode: "pool",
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

export function isValidActiveHours(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  const m = /^(\d{2}):(\d{2})\s*-\s*(\d{2}):(\d{2})$/.exec(s);
  if (!m) return false;
  const [h1, m1, h2, m2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  return h1 >= 0 && h1 <= 23 && h2 >= 0 && h2 <= 23 && m1 >= 0 && m1 <= 59 && m2 >= 0 && m2 <= 59;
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
  switch (m) {
    case "google": return "Google";
    case "bing": return "Bing";
    case "duckduckgo": return "DuckDuckGo";
    case "yahoo": return "Yahoo";
    case "brave": return "Brave";
    case "all": return "All 5 Engines";
    default: return "Google & Bing";
  }
}

export function proxyModeLabel(m: ProxyRotationMode): string {
  return m === "pool" ? "Pool proxy" : m === "ip" ? "Rotate IP" : m === "direct" ? "Direct (no proxy)" : "Keep proxy";
}

export function proxyFailPolicyLabel(m: ProxyFailPolicy): string {
  switch (m) {
    case "stop": return "Stop run";
    case "skip_keyword": return "Skip keyword";
    case "allow_fallback": return "Continue anyway";
    default: return "Pause & alert";
  }
}

export function clickPolicyLabel(m: ClickPolicy): string {
  return m === "strict_human" ? "Strict human only" : m === "allow_js_fallback" ? "Allow JS fallback" : "Allow direct fallback";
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

  const hasSyncUrl = /^https?:\/\//i.test(spec.keyword_sync_url.trim());
  if (spec.keyword_source === "file") {
    if (!spec.keywords_file.trim() && !hasSyncUrl) out.push({ ok: false, level: "bad", text: "Choose a .txt or .csv keywords file" });
    else if (spec.keywords_file.trim()) out.push({ ok: true, level: "ok", text: `Keywords file: ${spec.keywords_file.split(/[\\/]/).pop()}` });
    else out.push({ ok: true, level: "ok", text: "Keywords synced from remote URL" });
  } else {
    const kws = parseKeywordsText(spec.keywords);
    if (kws.length === 0 && !hasSyncUrl) out.push({ ok: false, level: "bad", text: "Add at least one keyword" });
    else if (kws.length === 0) out.push({ ok: true, level: "ok", text: "Keywords synced from remote URL" });
    else {
      const cap = spec.max_keywords > 0 && kws.length > spec.max_keywords ? ` (runs ${spec.max_keywords})` : "";
      out.push({ ok: true, level: "ok", text: `${kws.length} keyword${kws.length === 1 ? "" : "s"} ready${cap}${hasSyncUrl ? " + sync URL" : ""}` });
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

  if (spec.keyword_sync_url.trim() && !hasSyncUrl) {
    out.push({ ok: false, level: "warn", text: "Keyword sync URL must start with http:// or https://" });
  }
  if (spec.webhook_url.trim() && !/^https?:\/\//i.test(spec.webhook_url.trim())) {
    out.push({ ok: false, level: "warn", text: "Webhook URL must start with http:// or https://" });
  }
  if (spec.click_policy !== "strict_human") {
    out.push({ ok: true, level: "warn", text: `Fallback clicks allowed (${clickPolicyLabel(spec.click_policy)})` });
  }
  if (spec.rotate_fingerprint && !spec.clear_on_seed_rotate) {
    out.push({ ok: true, level: "warn", text: "Seed rotates without clearing cookies (identity mismatch risk)" });
  }
  if (!isValidActiveHours(spec.active_hours)) {
    out.push({ ok: false, level: "warn", text: `Active hours format should be HH:MM-HH:MM (${spec.active_hours})` });
  }
  if (spec.daily_click_budget > 0) {
    const rampNote = spec.ramp_daily_pct > 0 ? ` (ramps ${spec.ramp_daily_pct}%/day)` : "";
    out.push({ ok: true, level: "ok", text: `Daily click budget: ${spec.daily_click_budget}${rampNote}` });
  }
  if (spec.log_csv_path.trim()) {
    const fmt = spec.log_format === "both" ? "CSV + JSONL" : spec.log_format.toUpperCase();
    out.push({ ok: true, level: "ok", text: spec.csv_per_profile ? `${fmt} log per profile` : `Shared ${fmt} log (locked)` });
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
  if (/^https?:\/\//i.test(spec.keyword_sync_url.trim())) return true;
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
  if (s === "google" || s === "bing" || s === "duckduckgo" || s === "yahoo" || s === "brave" || s === "all") return s;
  return "both";
}

function asProxyMode(v: JSONValue | undefined): ProxyRotationMode {
  const s = asString(v)?.toLowerCase();
  return s === "ip" || s === "keep" || s === "direct" ? s : "pool";
}

function asProxyFailPolicy(v: JSONValue | undefined): ProxyFailPolicy {
  const s = asString(v)?.toLowerCase();
  if (s === "stop" || s === "skip_keyword" || s === "allow_fallback") return s;
  return "pause_and_alert";
}

function asActionMode(v: JSONValue | undefined): SearchActionMode {
  return asString(v)?.toLowerCase() === "impression_only" ? "impression_only" : "click_and_browse";
}

function asClickPolicy(v: JSONValue | undefined): ClickPolicy {
  const s = asString(v)?.toLowerCase();
  if (s === "allow_js_fallback" || s === "allow_direct_fallback") return s;
  return "strict_human";
}

function asEngineStickiness(v: JSONValue | undefined): EngineStickiness {
  return asString(v)?.toLowerCase() === "per_keyword" ? "per_keyword" : "session";
}

function asLogFormat(v: JSONValue | undefined): LogFormat {
  const s = asString(v)?.toLowerCase();
  if (s === "jsonl" || s === "both") return s;
  return "csv";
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

function asSerpFeatures(v: JSONValue | undefined): SerpFeature[] {
  const valid = new Set<string>(serpFeatureChoices.map((c) => c.key));
  const arr = asArray(v) ?? [];
  const out = arr
    .map((x) => asString(x)?.toLowerCase() ?? "")
    .filter((x): x is SerpFeature => valid.has(x));
  return out.length > 0 ? out : ["organic"];
}

/** Reads the SearchBoostSpec back from a saved flow's vars (with legacy fallback to compiled set_proxy/clear_data steps). */
export function flowSearchBoost(f: Flow): SearchBoostSpec {
  const base = newSearchBoostSpec();
  const v = varMap(f);
  const inline = asString(v.keywords) ?? "";
  const file = asString(v.keywords_file) ?? "";
  const allSteps = walk(f.steps);
  const setProxy = allSteps.find((s) => s.type === "set_proxy" && s.p?.use === "random");
  const clearStep = allSteps.find((s) => s.type === "clear_data" && s.p?.__sb_round_clear !== false && !(asString(s.p?.into) === "seed_removed_items"));
  const validCats = new Set<string>(clearDataChoices.map((c) => c.key));
  const varClear = asArray(v.after_run_clear);
  const rawClear = varClear ?? (clearStep ? (asArray(clearStep.p?.categories) ?? []) : []);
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
    keyword_sync_url: asString(v.keyword_sync_url) ?? base.keyword_sync_url,
    search_engine: asEngine(v.search_engine),
    engine_stickiness: asEngineStickiness(v.engine_stickiness),
    engine_google_pct: Math.max(0, Math.min(100, Math.round(asNumber(v.engine_google_pct) ?? base.engine_google_pct))),
    localize_engine: asBool(v.localize_engine) ?? base.localize_engine,
    action_mode: asActionMode(v.action_mode),
    click_policy: asClickPolicy(v.click_policy),
    verify_referrer: asBool(v.verify_referrer) ?? base.verify_referrer,
    serp_features: v.serp_features !== undefined ? asSerpFeatures(v.serp_features) : base.serp_features,
    max_pages: Math.max(1, Math.min(10, Math.round(asNumber(v.max_pages) ?? base.max_pages))),
    max_keywords: Math.max(0, Math.round(asNumber(v.max_keywords) ?? base.max_keywords)),
    max_clicks_per_keyword: Math.max(0, Math.round(asNumber(v.max_clicks_per_keyword) ?? base.max_clicks_per_keyword)),
    daily_click_budget: Math.max(0, Math.round(asNumber(v.daily_click_budget) ?? base.daily_click_budget)),
    ramp_daily_pct: Math.max(0, Math.min(100, Math.round(asNumber(v.ramp_daily_pct) ?? base.ramp_daily_pct))),
    use_shared_queue: asBool(v.use_shared_queue) ?? base.use_shared_queue,
    shuffle_keywords: asBool(v.shuffle_keywords) ?? base.shuffle_keywords,
    browse_seconds: asString(v.browse_seconds) ?? base.browse_seconds,
    target_scroll_pct: asString(v.target_scroll_pct) ?? base.target_scroll_pct,
    target_internal_pages: asString(v.target_internal_pages) ?? base.target_internal_pages,
    keyword_pause: asString(v.keyword_pause) ?? base.keyword_pause,
    other_sites_count: Math.max(0, Math.min(3, Math.round(asNumber(v.other_sites_count) ?? base.other_sites_count))),
    other_sites_mode: asOtherSitesMode(v.other_sites_mode),
    other_sites_seconds: asString(v.other_sites_seconds) ?? base.other_sites_seconds,
    warmup_before_search: asBool(v.warmup_before_search) ?? base.warmup_before_search,
    warmup_seconds: asString(v.warmup_seconds) ?? base.warmup_seconds,
    mix_natural_queries: asBool(v.mix_natural_queries) ?? base.mix_natural_queries,
    natural_queries_file: asString(v.natural_queries_file) ?? base.natural_queries_file,
    read_before_click: asBool(v.read_before_click) ?? base.read_before_click,
    vary_browse_style: asBool(v.vary_browse_style) ?? base.vary_browse_style,
    allow_serp_bar_reuse: asBool(v.allow_serp_bar_reuse) ?? base.allow_serp_bar_reuse,
    proxy_mode: asProxyMode(v.proxy_mode),
    proxy_country: asString(v.proxy_country) ?? base.proxy_country,
    proxy_unused: v.proxy_unused !== undefined ? (asBool(v.proxy_unused) ?? base.proxy_unused) : setProxy ? (asBool(setProxy.p.unused) ?? base.proxy_unused) : base.proxy_unused,
    proxy_working: v.proxy_working !== undefined ? (asBool(v.proxy_working) ?? base.proxy_working) : setProxy ? (asBool(setProxy.p.working) ?? base.proxy_working) : base.proxy_working,
    proxy_fail_policy: asProxyFailPolicy(v.proxy_fail_policy),
    verify_ip_change: asBool(v.verify_ip_change) ?? base.verify_ip_change,
    proxy_cooldown_min: Math.max(0, Math.min(1440, Math.round(asNumber(v.proxy_cooldown_min) ?? base.proxy_cooldown_min))),
    rotate_per_keyword: asBool(v.rotate_per_keyword) ?? base.rotate_per_keyword,
    rotate_on_start: asBool(v.rotate_on_start) ?? base.rotate_on_start,
    rotate_fingerprint: asBool(v.rotate_fingerprint) ?? base.rotate_fingerprint,
    clear_on_seed_rotate: asBool(v.clear_on_seed_rotate) ?? base.clear_on_seed_rotate,
    max_retries: Math.max(0, Math.min(5, Math.round(asNumber(v.max_retries) ?? base.max_retries))),
    backoff_base_sec: Math.max(0, Math.min(120, Math.round(asNumber(v.backoff_base_sec) ?? base.backoff_base_sec))),
    breaker_max_blocks: Math.max(0, Math.min(50, Math.round(asNumber(v.breaker_max_blocks) ?? base.breaker_max_blocks))),
    log_csv_path: asString(v.log_csv_path) ?? base.log_csv_path,
    log_format: asLogFormat(v.log_format),
    csv_per_profile: asBool(v.csv_per_profile) ?? base.csv_per_profile,
    screenshot_on_issue: asBool(v.screenshot_on_issue) ?? base.screenshot_on_issue,
    notify_telegram: asBool(v.notify_telegram) ?? base.notify_telegram,
    webhook_url: asString(v.webhook_url) ?? base.webhook_url,
    active_hours: asString(v.active_hours) ?? base.active_hours,
    loop_runs: Math.max(0, Math.min(1000, Math.round(asNumber(v.loop_runs) ?? base.loop_runs))),
    loop_pause: asString(v.loop_pause) ?? base.loop_pause,
    after_run_proxy: asBool(v.after_run_proxy) ?? base.after_run_proxy,
    after_run_seed: asBool(v.after_run_seed) ?? base.after_run_seed,
    after_run_clear: afterClear.includes("everything") ? ["everything"] : afterClear,
    clear_after_final: asBool(v.clear_after_final) ?? base.clear_after_final,
  };
}

// MARK: Shared SERP matcher helpers (single source of truth — zero drift)

const SHARED_MATCHER_HELPERS_JS = `const esc = (s) => s.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
const ENGINE_HOST_RE = /^(?:[a-z0-9-]+\\.)*(?:google\\.(?:com|[a-z]{2,3}|(?:co|com)\\.[a-z]{2})|bing\\.com|duckduckgo\\.com|yahoo\\.com|brave\\.com|gstatic\\.com|googleusercontent\\.com)$/i;
function isEngineHost(host) {
  const h = String(host || '').toLowerCase().replace(/\\.$/, '');
  return ENGINE_HOST_RE.test(h);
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
function unwrapRedirect(raw, depth = 0) {
  if (!raw || depth > 2) return '';
  const s = String(raw).trim();
  if (!s || s.startsWith('#') || s.startsWith('javascript:') || isSkipLink(s)) return '';
  try {
    const u = new URL(s, typeof location !== 'undefined' ? location.href : undefined);
    if (!/^https?:$/i.test(u.protocol)) return '';
    if (isEngineHost(u.hostname)) {
      if (u.pathname.includes('/ck/a')) {
        const dec = decodeBingU(u);
        if (dec) return unwrapRedirect(dec, depth + 1);
      }
      if (u.hostname.includes('yahoo.com')) {
        const ruPath = /\\/RU=([^/]+)/i.exec(u.pathname);
        if (ruPath && ruPath[1]) {
          try {
            const got = unwrapRedirect(decodeURIComponent(ruPath[1]), depth + 1);
            if (got) return got;
          } catch {}
        }
      }
      for (const k of ['q', 'url', 'adurl', 'uddg', 'RU']) {
        const q = u.searchParams.get(k);
        if (q) {
          const got = unwrapRedirect(q, depth + 1);
          if (got) return got;
        }
      }
      return '';
    }
    return u.href;
  } catch {
    return '';
  }
}
function isAd(el) {
  return !!el.closest('[data-text-ad], .ads-ad, #tads, #bottomads, .b_ad, li.b_ad, .b_adTop, .b_adBottom, [data-ad], [aria-label="Ads"], [aria-label="Sponsored"], [aria-label*="Sponsored" i], .result--ad, .ad_result');
}
function isVisible(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return true;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const st = window.getComputedStyle(el);
    if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0)) return false;
  }
  return true;
}
function detectEngine(engineArg, pageHost) {
  const e = String(engineArg || '').toLowerCase();
  if (e === 'bing' || pageHost.includes('bing.com')) return 'bing';
  if (e === 'duckduckgo' || pageHost.includes('duckduckgo.com')) return 'duckduckgo';
  if (e === 'yahoo' || pageHost.includes('yahoo.com')) return 'yahoo';
  if (e === 'brave' || pageHost.includes('brave.com')) return 'brave';
  return 'google';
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
function classifyFeature(el) {
  if (!el || typeof el.closest !== 'function') return 'organic';
  if (el.closest('[data-attrid*="ai_overview" i], .M8OgIe, .wDYxhc[data-md]')) return 'ai_overview';
  if (el.closest('.xpdopen, .kp-blk, [data-attrid="wa:/description"], .b_entityTP')) return 'featured_snippet';
  if (el.closest('.VkpGBb, .rllt__details, .b_local')) return 'local_pack';
  if (el.closest('g-scrolling-carousel, [data-hveid] video-voyager, .mc_vtvc')) return 'video';
  if (el.closest('.SoaBEf, .WlydOe, .news-card')) return 'news';
  if (el.closest('.usJj9c, .sld, .b_deep')) return 'sitelink';
  return 'organic';
}`;

const SERP_MATCHER_JS = `${SHARED_MATCHER_HELPERS_JS}
const rawTarget = String(args.domain || '').toLowerCase().trim().replace(/^[a-z][a-z0-9+.-]*:\\/\\//, '').split(/[?#]/)[0];
const rawPathArg = String(args.path || '').toLowerCase().trim();
const pickMode = String(args.pick || 'random').toLowerCase();
const allowedRaw = Array.isArray(args.features) ? args.features : ['organic', 'featured_snippet', 'ai_overview', 'sitelink', 'video', 'news', 'local_pack'];
const allowedFeatures = new Set(allowedRaw.map((x) => String(x || '').toLowerCase()).filter(Boolean));
if (allowedFeatures.size === 0) allowedFeatures.add('organic');
const pageHost = (typeof location !== 'undefined' ? location.hostname : '').toLowerCase();
const eng = detectEngine(args.engine, pageHost);
for (const el of document.querySelectorAll('[data-r-sel]')) el.removeAttribute('data-r-sel');
const slashIdx = rawTarget.indexOf('/');
const targetHost = (slashIdx >= 0 ? rawTarget.slice(0, slashIdx) : rawTarget).replace(/^www\\./, '').replace(/:\\d+$/, '').replace(/\\.$/, '');
const wildcardSub = targetHost.startsWith('*.');
const target = wildcardSub ? targetHost.slice(2) : targetHost;
const pathRaw = rawPathArg || (slashIdx >= 0 ? rawTarget.slice(slashIdx) : '');
const pathPattern = pathRaw === '/' || pathRaw === '/*' ? '' : pathRaw;
if (!target) return { found: false, url: '', direct_url: '', title: '', position: 0, organic_rank: 0, visual_position: 0, serp_feature: 'none', match_count: 0, checked: 0, page_host: pageHost };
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
function resolveTargetUrl(raw) {
  const unwrapped = unwrapRedirect(raw);
  if (!unwrapped) return '';
  try {
    const u = new URL(unwrapped);
    if (matchHostName(u.hostname)) return matchPath(u.pathname) ? u.href : '';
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
    if (u.pathname.includes('/ck/a') || u.pathname.startsWith('/url') || u.pathname.startsWith('/goto') || u.pathname.startsWith('/l/') || (u.hostname.includes('yahoo.com') && /\\/RU=[^/]+/i.test(u.pathname))) return false;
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
function testAnchor(a, card, organicRank, visualPos, allowCite) {
  if (!a || isAd(a) || !isVisible(a)) return null;
  const feat = classifyFeature(a);
  if (!allowedFeatures.has(feat)) return null;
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
    position: organicRank,
    organicRank,
    visualPos,
    feature: feat,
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
let visualIdx = 0;
const seen = new Set();
const primarySel = eng === 'bing'
  ? '#b_results li.b_algo h2 a'
  : eng === 'duckduckgo'
    ? '[data-testid="result-title-a"], .result__a'
    : eng === 'yahoo'
      ? '#web .algo h3 a, .compTitle a'
      : eng === 'brave'
        ? '#results .snippet a.heading-serpresult, #results .result-header a'
        : '#rso a:has(h3), #search a:has(h3), #center_col a:has(h3)';
const fallbackSel = eng === 'bing'
  ? '#b_results li.b_algo a.tilk, #b_results li.b_algo a[href]'
  : eng === 'duckduckgo'
    ? '#links a[href]'
    : eng === 'yahoo'
      ? '#web a[href]'
      : eng === 'brave'
        ? '#results a[href]'
        : '#rso a[href], #search a[href]';
for (const a of Array.from(document.querySelectorAll(primarySel))) {
  if (seen.has(a)) continue;
  seen.add(a);
  visualIdx++;
  const card = eng === 'bing' ? (a.closest('li.b_algo') || a.parentElement) : findCardForGoogle(a);
  if (!isVisible(a) || isAd(a) || (eng === 'bing' && (!card || isAd(card)))) continue;
  checked++;
  addMatch(testAnchor(a, card, checked, visualIdx, true));
}
if (matches.length === 0) {
  for (const a of Array.from(document.querySelectorAll(fallbackSel))) {
    if (seen.has(a)) continue;
    seen.add(a);
    const card = eng === 'bing' ? (a.closest('li.b_algo') || a.parentElement) : findCardForGoogle(a);
    if (!isVisible(a) || isAd(a) || (eng === 'bing' && (!card || isAd(card)))) continue;
    checked++;
    visualIdx++;
    addMatch(testAnchor(a, card, checked, visualIdx, false));
  }
}
if (matches.length === 0) {
  return { found: false, url: '', direct_url: '', title: '', position: 0, organic_rank: 0, visual_position: 0, serp_feature: 'none', match_count: 0, checked, page_host: pageHost };
}
const chosen = pickMode === 'first' || matches.length === 1 ? matches[0] : matches[Math.floor(Math.random() * matches.length)];
chosen.el.setAttribute('data-r-sel', '1');
return {
  found: true,
  url: chosen.displayUrl,
  direct_url: chosen.directUrl,
  title: chosen.title,
  position: chosen.organicRank,
  organic_rank: chosen.organicRank,
  visual_position: chosen.visualPos,
  serp_feature: chosen.feature,
  match_count: matches.length,
  checked,
  page_host: pageHost,
};`;

const SERP_OTHER_MATCHER_JS = `${SHARED_MATCHER_HELPERS_JS}
const rawTarget = String(args.domain || '').toLowerCase().trim().replace(/^[a-z][a-z0-9+.-]*:\\/\\//, '').split(/[?#]/)[0];
const pageHost = (typeof location !== 'undefined' ? location.hostname : '').toLowerCase();
const eng = detectEngine(args.engine, pageHost);
for (const el of document.querySelectorAll('[data-r-alt]')) el.removeAttribute('data-r-alt');
const slashIdx = rawTarget.indexOf('/');
const targetHost = (slashIdx >= 0 ? rawTarget.slice(0, slashIdx) : rawTarget).replace(/^www\\./, '').replace(/:\\d+$/, '').replace(/\\.$/, '');
const target = targetHost.startsWith('*.') ? targetHost.slice(2) : targetHost;
const usedRaw = args.used_urls;
const usedArr = Array.isArray(usedRaw) ? usedRaw : (typeof usedRaw === 'string' && usedRaw.trim().startsWith('[') ? (() => { try { const p = JSON.parse(usedRaw); return Array.isArray(p) ? p : []; } catch { return []; } })() : []);
const usedSet = new Set(usedArr.map((x) => String(x || '').toLowerCase().replace(/\\/$/, '')).filter(Boolean));
const boundaryRe = target ? new RegExp('(?:^|[^a-z0-9-])(?:www\\\\.)?' + esc(target) + '(?:$|[^a-z0-9.-])') : null;
function isTargetHost(host) {
  if (!target) return false;
  const h = String(host || '').toLowerCase().replace(/^www\\./, '').replace(/\\.$/, '');
  return h === target || h.endsWith('.' + target);
}
function isOpaqueEngineUrl(raw) {
  if (!raw) return false;
  try {
    const u = new URL(String(raw), typeof location !== 'undefined' ? location.href : undefined);
    return isEngineHost(u.hostname) && (u.pathname.startsWith('/goto') || u.pathname.startsWith('/url') || u.pathname.includes('/ck/a') || u.pathname.startsWith('/l/') || (u.hostname.includes('yahoo.com') && /\\/RU=[^/]+/i.test(u.pathname)));
  } catch {
    return false;
  }
}
function citeMatchesTarget(a, card) {
  if (!boundaryRe) return false;
  for (const txt of getAttrText(a, card)) {
    const low = String(txt || '').toLowerCase();
    if (low && boundaryRe.test(low)) return true;
  }
  return false;
}
const candidates = [];
const seenKeys = new Set();
let checked = 0;
const sel = eng === 'bing'
  ? '#b_results li.b_algo h2 a'
  : eng === 'duckduckgo'
    ? '[data-testid="result-title-a"], .result__a'
    : eng === 'yahoo'
      ? '#web .algo h3 a, .compTitle a'
      : eng === 'brave'
        ? '#results .snippet a.heading-serpresult, #results .result-header a'
        : '#rso a:has(h3), #search a:has(h3), #center_col a:has(h3)';
const seenEls = new Set();
for (const a of Array.from(document.querySelectorAll(sel))) {
  if (seenEls.has(a)) continue;
  seenEls.add(a);
  if (!isVisible(a) || isAd(a)) continue;
  const card = eng === 'bing' ? (a.closest('li.b_algo') || a.parentElement) : findCardForGoogle(a);
  if (eng === 'bing' && (!card || isAd(card))) continue;
  checked++;
  const href = a.href || a.getAttribute('href') || '';
  if (!href || href.startsWith('#') || isSkipLink(href)) continue;
  const dataHref = a.getAttribute ? (a.getAttribute('data-href') || '') : '';
  const directUrl = unwrapRedirect(href) || unwrapRedirect(dataHref);
  // If destination is resolved to a known host, check host strictly (don't skip third-party reviews mentioning target).
  if (directUrl) {
    try {
      const u = new URL(directUrl);
      if (isTargetHost(u.hostname)) continue;
    } catch { continue; }
  } else {
    if (!isOpaqueEngineUrl(href) || citeMatchesTarget(a, card)) continue;
  }
  const key = (directUrl || href).toLowerCase().replace(/\\/$/, '');
  if (!key || usedSet.has(key) || seenKeys.has(key)) continue;
  seenKeys.add(key);
  candidates.push({ el: a, url: directUrl || href, directUrl: directUrl || '', title: (a.textContent || '').trim().slice(0, 120), position: checked, key });
}
if (candidates.length === 0) {
  return { found: false, url: '', direct_url: '', title: '', position: 0, match_count: 0, checked, page_host: pageHost, key: '' };
}
const chosen = candidates[Math.floor(Math.random() * candidates.length)];
chosen.el.setAttribute('data-r-alt', '1');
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

// Plans a human-paced wheel scroll to a random percentage inside args.range (e.g. "50-90").
// Pure read-only JS: never calls window.scrollTo; compiled flow steps perform real wheel scrolling via `hands`.
export const TARGET_SCROLL_PCT_JS = `
const raw = String((args && args.range) || '50-90').trim();
let lo = 50, hi = 90;
const m = /^(\\d+(?:\\.\\d+)?)\\s*(?:-|to)\\s*(\\d+(?:\\.\\d+)?)$/i.exec(raw);
if (m) {
  lo = Number(m[1]);
  hi = Number(m[2]);
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
} else {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) { lo = n; hi = n; }
}
lo = Math.max(10, Math.min(100, lo));
hi = Math.max(lo, Math.min(100, hi));
const pct = lo + Math.random() * (hi - lo);
const maxY = Math.max(0, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
const currentY = Math.max(0, Number(window.scrollY || window.pageYOffset || 0));
const targetY = Math.round(maxY * (pct / 100));
const deltaY = Math.max(0, targetY - currentY);
const stepCount = deltaY > 0 ? Math.max(2, Math.min(8, Math.round(deltaY / 320))) : 0;
const stepPx = stepCount > 0 ? Math.max(120, Math.round(deltaY / stepCount)) : 0;
return { pct: Math.round(pct), targetY, maxY, currentY, deltaY, stepCount, stepPx };
`.trim();

const SERP_MATCH_ATTR = "data-r-sel";
const OTHER_MATCH_ATTR = "data-r-alt";
const INTERNAL_MATCH_ATTR = "data-nav-next";

function clearMarkerStep(attr: string): Step {
  return tryStep([
    st("js", { code: `document.querySelectorAll('[${attr}]').forEach((e) => e.removeAttribute('${attr}'));` }),
  ], [
    st("log", { message: "Skipped marker cleanup after navigation.", level: "info" }),
  ]);
}

function targetWheelScrollSteps(): Step[] {
  return [
    tryStep([
      st("js", { code: TARGET_SCROLL_PCT_JS, args: { range: "{{ target_scroll_pct }}" }, into: "scroll_plan" }),
      ifStep(expr('int(get(scroll_plan, "stepCount", 0)) > 0'), [
        st("loop", { mode: "times", count: '{{ int(get(scroll_plan, "stepCount", 0)) }}', index: "scroll_step_idx" }, [
          {
            k: "body",
            steps: [
              st("scroll", { mode: "by", amount: '{{ max(80, int(get(scroll_plan, "stepPx", 280)) + random_int(-60, 60)) }}' }),
              st("wait", { seconds: "0.7-1.9" }),
            ],
          },
        ]),
      ]),
    ], [
      st("log", { message: "Target scroll depth skipped: {{ err.message }}", level: "warn" }),
    ]),
  ];
}

// Picks a visible same-origin internal link excluding auth/download/anchor/visited URLs.
export const PICK_INTERNAL_LINK_JS = `
document.querySelectorAll('[data-nav-next]').forEach((e) => e.removeAttribute('data-nav-next'));
const used = new Set(((args && args.used_urls) || []).map((u) => String(u).toLowerCase()));
const curOrigin = location.origin;
const curPath = (location.pathname || '/').replace(/\\/+$/, '') || '/';
const SKIP_PATH = /\\/(logout|log-out|signout|sign-out|login|log-in|signin|sign-in|cart|checkout|unsubscribe)(\\/|$)/i;
const SKIP_EXT = /\\.(pdf|zip|rar|7z|dmg|exe|png|jpe?g|gif|webp|svg|mp4|mp3|wav|csv|xlsx?)(\\?|#|$)/i;
const candidates = [];
for (const a of document.querySelectorAll('a[href]')) {
  const raw = (a.getAttribute('href') || '').trim();
  if (!raw || raw.startsWith('#') || /^(mailto|tel|javascript|data):/i.test(raw)) continue;
  let u;
  try { u = new URL(a.href || raw, location.href); } catch { continue; }
  if (u.origin !== curOrigin) continue;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
  const p = (u.pathname || '/').replace(/\\/+$/, '') || '/';
  if (p === curPath) continue;
  if (SKIP_PATH.test(p) || SKIP_EXT.test(u.pathname + u.search)) continue;
  const key = (u.origin + p).toLowerCase();
  if (used.has(key) || used.has(u.href.toLowerCase())) continue;
  const rect = a.getBoundingClientRect ? a.getBoundingClientRect() : { width: 100, height: 20 };
  if (rect.width < 12 || rect.height < 10) continue;
  if (typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(a);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity || '1') === 0) continue;
  }
  candidates.push({ el: a, url: u.href, key });
}
if (!candidates.length) return { found: false, url: '', key: '', count: 0 };
const pick = candidates[Math.floor(Math.random() * candidates.length)];
pick.el.setAttribute('data-nav-next', '1');
return { found: true, url: pick.url, key: pick.key, count: candidates.length };
`.trim();

function maybeScreenshotSteps(tag: string): Step[] {
  return [
    ifStep(isTrue("screenshot_on_issue"), [
      tryStep([
        st("screenshot", {
          path: `~/Downloads/search-traffic-issues/{{ run_id }}-${tag}-{{ regex_replace("[^a-zA-Z0-9_-]+", profile.name, "_") }}-{{ now("%H%M%S") }}.png`,
          into: "last_issue_screenshot",
        }),
        st("log", { message: `Saved diagnostic screenshot (${tag}): {{ last_issue_screenshot }}` }),
      ], [
        st("log", { message: `Could not save diagnostic screenshot (${tag}): {{ err.message }}`, level: "warn" }),
      ]),
    ]),
  ];
}

function deriveEffectiveActionExpr(): string {
  return 'lower(trim(effective_action_mode))';
}

function compileVars(spec: SearchBoostSpec): FlowVar[] {
  return [
    { name: "target_domain", type: "text", default: spec.target_domain },
    { name: "result_pick", type: "text", default: spec.result_pick },
    { name: "keyword_source", type: "text", default: spec.keyword_source },
    { name: "keywords", type: "text", default: spec.keyword_source === "inline" ? spec.keywords : "" },
    { name: "keywords_file", type: "text", default: spec.keyword_source === "file" ? spec.keywords_file : "" },
    { name: "keyword_sync_url", type: "text", default: spec.keyword_sync_url },
    { name: "search_engine", type: "text", default: spec.search_engine },
    { name: "engine_stickiness", type: "text", default: spec.engine_stickiness },
    { name: "engine_google_pct", type: "number", default: spec.engine_google_pct },
    { name: "localize_engine", type: "bool", default: spec.localize_engine },
    { name: "action_mode", type: "text", default: spec.action_mode },
    { name: "click_policy", type: "text", default: spec.click_policy },
    { name: "verify_referrer", type: "bool", default: spec.verify_referrer },
    { name: "serp_features", type: "list", default: spec.serp_features },
    { name: "max_pages", type: "number", default: spec.max_pages },
    { name: "max_keywords", type: "number", default: spec.max_keywords },
    { name: "max_clicks_per_keyword", type: "number", default: spec.max_clicks_per_keyword },
    { name: "daily_click_budget", type: "number", default: spec.daily_click_budget },
    { name: "ramp_daily_pct", type: "number", default: spec.ramp_daily_pct },
    { name: "use_shared_queue", type: "bool", default: spec.use_shared_queue },
    { name: "shuffle_keywords", type: "bool", default: spec.shuffle_keywords },
    { name: "browse_seconds", type: "text", default: spec.browse_seconds },
    { name: "target_scroll_pct", type: "text", default: spec.target_scroll_pct },
    { name: "target_internal_pages", type: "text", default: spec.target_internal_pages },
    { name: "keyword_pause", type: "text", default: spec.keyword_pause },
    { name: "other_sites_count", type: "number", default: spec.other_sites_count },
    { name: "other_sites_mode", type: "text", default: spec.other_sites_mode },
    { name: "other_sites_seconds", type: "text", default: spec.other_sites_seconds },
    { name: "warmup_before_search", type: "bool", default: spec.warmup_before_search },
    { name: "warmup_seconds", type: "text", default: spec.warmup_seconds },
    { name: "mix_natural_queries", type: "bool", default: spec.mix_natural_queries },
    { name: "natural_queries_file", type: "text", default: spec.natural_queries_file },
    { name: "read_before_click", type: "bool", default: spec.read_before_click },
    { name: "vary_browse_style", type: "bool", default: spec.vary_browse_style },
    { name: "allow_serp_bar_reuse", type: "bool", default: spec.allow_serp_bar_reuse },
    { name: "proxy_mode", type: "text", default: spec.proxy_mode },
    { name: "proxy_country", type: "text", default: spec.proxy_country },
    { name: "proxy_unused", type: "bool", default: spec.proxy_unused },
    { name: "proxy_working", type: "bool", default: spec.proxy_working },
    { name: "proxy_fail_policy", type: "text", default: spec.proxy_fail_policy },
    { name: "verify_ip_change", type: "bool", default: spec.verify_ip_change },
    { name: "proxy_cooldown_min", type: "number", default: spec.proxy_cooldown_min },
    { name: "rotate_per_keyword", type: "bool", default: spec.rotate_per_keyword },
    { name: "rotate_on_start", type: "bool", default: spec.rotate_on_start },
    { name: "rotate_fingerprint", type: "bool", default: spec.rotate_fingerprint },
    { name: "clear_on_seed_rotate", type: "bool", default: spec.clear_on_seed_rotate },
    { name: "max_retries", type: "number", default: spec.max_retries },
    { name: "backoff_base_sec", type: "number", default: spec.backoff_base_sec },
    { name: "breaker_max_blocks", type: "number", default: spec.breaker_max_blocks },
    { name: "log_csv_path", type: "text", default: spec.log_csv_path },
    { name: "log_format", type: "text", default: spec.log_format },
    { name: "csv_per_profile", type: "bool", default: spec.csv_per_profile },
    { name: "screenshot_on_issue", type: "bool", default: spec.screenshot_on_issue },
    { name: "notify_telegram", type: "bool", default: spec.notify_telegram },
    { name: "webhook_url", type: "text", default: spec.webhook_url },
    { name: "active_hours", type: "text", default: spec.active_hours },
    { name: "loop_runs", type: "number", default: spec.loop_runs },
    { name: "loop_pause", type: "text", default: spec.loop_pause },
    { name: "after_run_proxy", type: "bool", default: spec.after_run_proxy },
    { name: "after_run_seed", type: "bool", default: spec.after_run_seed },
    { name: "after_run_clear", type: "list", default: spec.after_run_clear },
    { name: "clear_after_final", type: "bool", default: spec.clear_after_final },
    // Runtime state
    { name: "run_id", type: "text", default: "" },
    { name: "effective_csv_path", type: "text", default: "" },
    { name: "effective_jsonl_path", type: "text", default: "" },
    { name: "clean_domain", type: "text", default: "" },
    { name: "direct_url", type: "text", default: "" },
    { name: "engine_host", type: "text", default: "" },
    { name: "session_engine", type: "text", default: "" },
    { name: "all_kw_list", type: "list", default: [] },
    { name: "kw_list", type: "list", default: [] },
    { name: "round_num", type: "number", default: 0 },
    { name: "is_last_round", type: "bool", default: false },
    { name: "reopen_now", type: "bool", default: true },
    { name: "removed_items", type: "number", default: 0 },
    { name: "seed_removed_items", type: "number", default: 0 },
    { name: "raw_lines", type: "list", default: [] },
    { name: "raw_csv", type: "list", default: [] },
    { name: "current_proxy", type: "text", default: "" },
    { name: "engine", type: "text", default: "" },
    { name: "keyword", type: "text", default: "" },
    { name: "found", type: "bool", default: false },
    { name: "found_page", type: "number", default: 0 },
    { name: "organic_rank", type: "number", default: 0 },
    { name: "visual_position", type: "number", default: 0 },
    { name: "serp_feature", type: "text", default: "none" },
    { name: "clicked", type: "bool", default: false },
    { name: "click_method", type: "text", default: "none" },
    { name: "referer_ok", type: "bool", default: false },
    { name: "result_status", type: "text", default: "" },
    { name: "result_url", type: "text", default: "" },
    { name: "result_notes", type: "text", default: "" },
    { name: "blocked", type: "bool", default: false },
    { name: "consecutive_blocks", type: "number", default: 0 },
    { name: "backoff_sec", type: "number", default: 0 },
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
    { name: "kw_started_ms", type: "number", default: 0 },
    { name: "kw_duration_ms", type: "number", default: 0 },
    // v2 live-wired runtime state
    { name: "effective_action_mode", type: "text", default: spec.action_mode },
    { name: "kw_cap_hit", type: "bool", default: false },
    { name: "kw_clicks_today", type: "number", default: 0 },
    { name: "ledger_path", type: "text", default: "" },
    { name: "ledger_exists", type: "bool", default: false },
    { name: "ledger_rows", type: "list", default: [] },
    { name: "ledger_row", type: "object", default: {} },
    { name: "cooldown_path", type: "text", default: "" },
    { name: "cooldown_exists", type: "bool", default: false },
    { name: "cooldown_rows", type: "list", default: [] },
    { name: "cooldown_row", type: "object", default: {} },
    { name: "proxy_cooling", type: "bool", default: false },
    { name: "cooldown_retried", type: "bool", default: false },
    { name: "prev_exit_ip", type: "text", default: "" },
    { name: "new_exit_ip", type: "text", default: "" },
    { name: "last_exit_ip", type: "text", default: "" },
    { name: "ip_check_status", type: "number", default: 0 },
    { name: "ip_check_body", type: "object", default: {} },
    { name: "ip_retried", type: "bool", default: false },
    { name: "natural_queries_pool", type: "list", default: [] },
    { name: "nat_file_exists", type: "bool", default: false },
    { name: "nat_file_lines", type: "list", default: [] },
    { name: "nat_line", type: "text", default: "" },
    { name: "sync_status", type: "number", default: 0 },
    { name: "sync_body", type: "text", default: "" },
    { name: "sync_items", type: "list", default: [] },
    { name: "sync_item", type: "text", default: "" },
    { name: "sync_kw", type: "text", default: "" },
    { name: "sync_seen", type: "list", default: [] },
    { name: "current_page_url", type: "text", default: "" },
    { name: "reused_bar", type: "bool", default: false },
    { name: "ah_now_min", type: "number", default: 0 },
    { name: "ah_start_min", type: "number", default: 0 },
    { name: "ah_end_min", type: "number", default: 0 },
    { name: "ah_allowed", type: "bool", default: true },
    { name: "ah_logged", type: "bool", default: false },
    { name: "internal_hops_count", type: "number", default: 0 },
    { name: "internal_hop_idx", type: "number", default: 0 },
    { name: "used_internal_urls", type: "list", default: [] },
    { name: "internal_match", type: "object", default: {} },
    { name: "last_issue_screenshot", type: "text", default: "" },
    { name: "stat_impressions", type: "number", default: 0 },
    { name: "stat_organic_clicks", type: "number", default: 0 },
    { name: "stat_fallback_clicks", type: "number", default: 0 },
    { name: "stat_captcha_blocks", type: "number", default: 0 },
    { name: "stat_errors", type: "number", default: 0 },
    { name: "alert_event", type: "text", default: "" },
    { name: "alert_message", type: "text", default: "" },
    { name: "webhook_status", type: "number", default: 0 },
    { name: "scroll_plan", type: "object", default: {} },
    { name: "scroll_step_idx", type: "number", default: 0 },
    { name: "kw_meta", type: "object", default: {} },
    { name: "kw_target_domain", type: "text", default: "" },
    { name: "kw_max_clicks", type: "number", default: 0 },
    { name: "kw_weight", type: "number", default: 1 },
    { name: "kw_weight_idx", type: "number", default: 0 },
    { name: "kw_enabled_raw", type: "text", default: "" },
    { name: "kw_engine_pref", type: "text", default: "" },
    { name: "row_target_url", type: "text", default: "" },
    { name: "row_engine", type: "text", default: "" },
    { name: "row_max_clicks", type: "text", default: "" },
    { name: "proxy_pause_attempt", type: "number", default: 0 },
    { name: "db_click_res", type: "object", default: {} },
    { name: "campaign_clicks_today", type: "number", default: 0 },
    { name: "campaign_days", type: "number", default: 1 },
    { name: "effective_daily_budget", type: "number", default: 0 },
    { name: "db_cd_res", type: "object", default: {} },
    { name: "db_cd_mark", type: "object", default: {} },
    { name: "q_seed_res", type: "object", default: {} },
    { name: "q_status", type: "object", default: {} },
    { name: "q_claim", type: "object", default: {} },
    { name: "q_active", type: "bool", default: false },
  ];
}

// Strict engine/bounce URL regex: catches search pages, redirectors, consent walls (any path on consent.google.*), /sorry/, Yahoo r.search redirects, and bare engine homepages.
export const STILL_ON_SERP_EXPR =
  'regex_test("^https?://(([^/]*\\\\.)?consent\\\\.google\\\\.[a-z.]+(/|$)|([^/]*\\\\.)?r\\\\.search\\\\.yahoo\\\\.com(/|$)|([^/]*\\\\.)?(google\\\\.(com|[a-z]{2,3}|(co|com)\\\\.[a-z]{2})|bing\\\\.com|duckduckgo\\\\.com|search\\\\.yahoo\\\\.com|search\\\\.brave\\\\.com)(/(search|url|sorry|goto|ck/a|l/|captcha|webhp|$|\\\\?)|\\\\?|$))", lower(result_url))';
const OTHER_STILL_ON_SERP_EXPR =
  'regex_test("^https?://(([^/]*\\\\.)?consent\\\\.google\\\\.[a-z.]+(/|$)|([^/]*\\\\.)?r\\\\.search\\\\.yahoo\\\\.com(/|$)|([^/]*\\\\.)?(google\\\\.(com|[a-z]{2,3}|(co|com)\\\\.[a-z]{2})|bing\\\\.com|duckduckgo\\\\.com|search\\\\.yahoo\\\\.com|search\\\\.brave\\\\.com)(/(search|url|sorry|goto|ck/a|l/|captcha|webhp|$|\\\\?)|\\\\?|$))", lower(other_url))';

function searchEngineBranch(which: "google" | "bing" | "duckduckgo" | "yahoo" | "brave", spec: SearchBoostSpec, kind: "then" | "elif" | "else"): Branch {
  const homeUrl = resolveEngineHome(which, spec.proxy_country, spec.localize_engine);
  const boxTarget: JSONObject =
    which === "bing"
      ? { by: [{ css: "#sb_form_q" }, { css: "textarea[name='q']" }, { css: "input[name='q']" }], name: "Bing search box" }
      : which === "duckduckgo"
        ? { by: [{ css: "#searchbox_input" }, { css: "input[name='q']" }], name: "DuckDuckGo search box" }
        : which === "yahoo"
          ? { by: [{ css: "#yschsp" }, { css: "input[name='p']" }], name: "Yahoo search box" }
          : which === "brave"
            ? { by: [{ css: "#searchbox" }, { css: "input[name='q']" }], name: "Brave search box" }
            : { by: [{ css: "textarea[name='q']" }, { css: "input[name='q']" }, { role: "combobox", name: "Search" }], name: "Google search box" };
  const serpHostRe =
    which === "bing"
      ? "^https?://([^/]*\\\\.)?bing\\\\.com/search"
      : which === "duckduckgo"
        ? "^https?://([^/]*\\\\.)?duckduckgo\\\\.com/\\\\?.*q="
        : which === "yahoo"
          ? "^https?://([^/]*\\\\.)?search\\\\.yahoo\\\\.com/search"
          : which === "brave"
            ? "^https?://([^/]*\\\\.)?search\\\\.brave\\\\.com/search"
            : "^https?://([^/]*\\\\.)?google\\\\.(com|[a-z]{2,3}|(co|com)\\\\.[a-z]{2})/search";
  const label = which === "duckduckgo" ? "DuckDuckGo" : which.charAt(0).toUpperCase() + which.slice(1);
  return {
    k: kind,
    ...(kind === "else" ? {} : { cond: expr(`engine == "${which}"`) }),
    steps: [
      st("set", { name: "reused_bar", value: "{{ false }}" }),
      ifStep(isTrue("allow_serp_bar_reuse"), [
        tryStep([
          st("page_info", { what: "url", into: "current_page_url" }),
          ifStep(expr(`regex_test("${serpHostRe}", lower(current_page_url))`), [
            st("type", { target: boxTarget, text: "{{ keyword }}", clear: true }),
            st("press", { keys: "Enter" }),
            st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
            st("wait", { seconds: "2-4" }),
            st("set", { name: "reused_bar", value: "{{ true }}" }),
            st("page_info", { what: "url", into: "engine_host" }),
            st("log", { message: `Reused existing ${label} search bar for "{{ keyword }}".` }),
          ]),
        ], [
          st("set", { name: "reused_bar", value: "{{ false }}" }),
        ]),
      ]),
      ifStep(isFalse("reused_bar"), [
        st("retry", { attempts: 2, delay: "2" }, [{ k: "body", steps: [st("goto", { url: homeUrl, wait: "dom" })] }]),
        st("consent", { wait: "4" }),
        st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
        st("page_info", { what: "url", into: "engine_host" }),
        st("wait", { seconds: "1-2" }),
        st("run_block", { block: "check_and_solve_bot_check", into: { blocked: "blocked" } }),
        ifStep(isTrue("blocked"), [
          st("set", { name: "result_status", value: "captcha_blocked" }),
          st("set", { name: "result_notes", value: `Blocked on ${label} home before search` }),
          ...maybeScreenshotSteps("captcha_home"),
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
      ]),
    ],
  };
}

function targetBrowseSteps(spec: SearchBoostSpec): Step[] {
  const [minHops, maxHops] = parseSecondsRange(spec.target_internal_pages, [0, 0]);
  const internalHopSteps: Step[] =
    maxHops > 0
      ? [
          st("set", { name: "used_internal_urls", value: "{{ [] }}" }),
          st("set", { name: "internal_hops_count", value: `{{ random_int(${Math.round(Math.max(0, minHops))}, ${Math.round(Math.max(minHops, maxHops))}) }}` }),
          ifStep(expr("int(internal_hops_count) > 0"), [
            st("loop", { mode: "times", count: "{{ int(internal_hops_count) }}", index: "internal_hop_idx" }, [
              {
                k: "body",
                steps: [
                  tryStep([
                    st("js", { code: PICK_INTERNAL_LINK_JS, args: { used_urls: "{{ used_internal_urls }}" }, into: "internal_match" }),
                    ifStep(expr('not get(internal_match, "found", false)'), [st("break")]),
                    st("list_add", { list: "used_internal_urls", value: '{{ get(internal_match, "key", "") }}' }),
                    st("scroll", { mode: "to", target: { by: [{ css: `a[${INTERNAL_MATCH_ATTR}='1']` }], name: "Internal page link" } }),
                    st("wait", { seconds: "0.5-1.5" }),
                    st("click", { target: { by: [{ css: `a[${INTERNAL_MATCH_ATTR}='1']` }], name: "Internal page link" } }),
                    clearMarkerStep(INTERNAL_MATCH_ATTR),
                    st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
                    st("wait", { seconds: "2-5" }),
                    ...targetWheelScrollSteps(),
                    st("wait", { seconds: "2-4" }),
                  ], [
                    st("log", { message: "Internal page hop skipped: {{ err.message }}", level: "warn" }),
                    st("break"),
                  ]),
                ],
              },
            ]),
          ]),
        ]
      : [];
  const baseBrowse: Step[] = [
    ...targetWheelScrollSteps(),
    ...(spec.vary_browse_style
      ? [
          st("one_of", {}, [
            { k: "option", steps: [st("browse", { site: "article", seconds: "{{ browse_seconds }}", do: ["scroll", "mouse", "hover", "select", "links"] })] },
            { k: "option", steps: [st("browse", { site: "any", seconds: "{{ browse_seconds }}", do: ["scroll", "mouse", "hover", "links"] })] },
            { k: "option", steps: [st("browse", { site: "any", seconds: "{{ browse_seconds }}", do: ["scroll", "mouse", "hover", "click"] })] },
          ]),
        ]
      : [st("browse", { site: "any", seconds: "{{ browse_seconds }}", do: ["scroll", "mouse", "hover", "links"] })]),
    ...internalHopSteps,
  ];
  return baseBrowse;
}

function preClickSteps(selector: string, label: string, readBeforeClick: boolean): Step[] {
  const target: JSONObject = { by: [{ css: selector }], name: label };
  if (!readBeforeClick) {
    return [st("scroll", { mode: "to", target }), st("wait", { seconds: "1-2.5" })];
  }
  return [
    st("scroll", { mode: "to", target }),
    st("mouse_move", { seconds: "0.7-1.8" }),
    st("hover", { target, dwell: "0.6-1.6" }),
    st("wait", { seconds: "0.4-1.2" }),
  ];
}

function pickEngineStep(spec: SearchBoostSpec, varName: string): Step {
  if (spec.search_engine === "google" || spec.search_engine === "bing" || spec.search_engine === "duckduckgo" || spec.search_engine === "yahoo" || spec.search_engine === "brave") {
    return st("set", { name: varName, value: spec.search_engine });
  }
  if (spec.search_engine === "all") {
    return st("set", { name: varName, value: '{{ random_choice(["google", "bing", "duckduckgo", "yahoo", "brave"]) }}' });
  }
  // Weighted Google vs Bing split
  return st("set", { name: varName, value: '{{ "google" if random_int(1, 100) <= int(engine_google_pct) else "bing" }}' });
}

function compileSteps(spec: SearchBoostSpec): Step[] {
  const canClickOther = spec.action_mode === "click_and_browse" && spec.other_sites_count > 0;
  const targetAnchor = `a[${SERP_MATCH_ATTR}='1']`;
  const otherAnchor = `a[${OTHER_MATCH_ATTR}='1']`;
  const allowJs = spec.click_policy === "allow_js_fallback" || spec.click_policy === "allow_direct_fallback";
  const allowDirect = spec.click_policy === "allow_direct_fallback";
  const naturalQueries = getNaturalQueriesForCountry(spec.proxy_country);

  const engineBranches: Branch[] =
    spec.search_engine === "all"
      ? [
          searchEngineBranch("google", spec, "then"),
          searchEngineBranch("bing", spec, "elif"),
          searchEngineBranch("duckduckgo", spec, "elif"),
          searchEngineBranch("yahoo", spec, "elif"),
          searchEngineBranch("brave", spec, "else"),
        ]
      : spec.search_engine === "duckduckgo"
        ? [searchEngineBranch("duckduckgo", spec, "else")]
        : spec.search_engine === "yahoo"
          ? [searchEngineBranch("yahoo", spec, "else")]
          : spec.search_engine === "brave"
            ? [searchEngineBranch("brave", spec, "else")]
            : [searchEngineBranch("google", spec, "then"), searchEngineBranch("bing", spec, "else")];

  const clickMatchSteps: Step[] = [
    st("set", { name: "found", value: "{{ true }}" }),
    st("set", { name: "found_page", value: "{{ page_num + 1 }}" }),
    st("set", { name: "organic_rank", value: '{{ get(serp_match, "organic_rank", 0) }}' }),
    st("set", { name: "visual_position", value: '{{ get(serp_match, "visual_position", 0) }}' }),
    st("set", { name: "serp_feature", value: '{{ get(serp_match, "serp_feature", "organic") }}' }),
    st("set", { name: "result_url", value: '{{ get(serp_match, "url", "") }}' }),
    st("set", { name: "direct_url", value: '{{ get(serp_match, "direct_url", "") }}' }),
    st("set", { name: "click_method", value: "none" }),
    st("set", { name: "referer_ok", value: "{{ false }}" }),
    st("set", { name: "consecutive_blocks", value: "{{ 0 }}" }),
    st("set", { name: "result_notes", value: 'rank={{ get(serp_match, "organic_rank", 0) }} vis={{ get(serp_match, "visual_position", 0) }} feat={{ get(serp_match, "serp_feature", "organic") }}' }),
    ifStep(expr(`${deriveEffectiveActionExpr()} == "impression_only"`), [
      st("scroll", { mode: "to", target: { by: [{ css: targetAnchor }], name: "Matched search result" } }),
      ...(spec.read_before_click ? [st("mouse_move", { seconds: "0.8-2" }), st("hover", { target: { by: [{ css: targetAnchor }], name: "Matched search result" }, dwell: "0.8-2" })] : []),
      st("wait", { seconds: "2-4" }),
      clearMarkerStep(SERP_MATCH_ATTR),
      st("set", { name: "result_status", value: "impression" }),
      ifStep(isTrue("kw_cap_hit"), [
        st("set", { name: "result_notes", value: "{{ result_notes }} | daily click cap reached" }),
      ]),
      st("break"),
    ], [
      ...(canClickOther && spec.other_sites_mode !== "only_if_missing"
        ? [
            ifStep(expr("do_other_before and not other_done_this_kw"), [
              st("run_block", { block: "visit_other_sites", args: { max_visits: "{{ int(other_sites_count) }}" } }),
              st("set", { name: "other_done_this_kw", value: "{{ true }}" }),
              st("js", {
                code: SERP_MATCHER_JS,
                args: { domain: "{{ kw_target_domain }}", path: "", engine: "{{ engine }}", pick: "{{ result_pick }}", features: "{{ serp_features }}" },
                into: "serp_match",
              }),
              ifStep(expr('get(serp_match, "found", false)'), [
                st("set", { name: "result_url", value: '{{ get(serp_match, "url", result_url) }}' }),
                st("set", { name: "direct_url", value: '{{ get(serp_match, "direct_url", direct_url) }}' }),
              ], [
                st("log", { message: "Target no longer visible on SERP after returning from other site.", level: "warn" }),
              ]),
            ]),
          ]
        : []),
      ...preClickSteps(targetAnchor, "Matched search result", spec.read_before_click),
      // Attempt 1: genuine human pointer click
      st("click", { target: { by: [{ css: targetAnchor }], name: "Matched search result" } }),
      st("wait", { seconds: "3-5" }),
      st("switch_tab", { by: "newest" }),
      st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
      st("page_info", { what: "url", into: "result_url" }),
      ifStep(expr(`not (${STILL_ON_SERP_EXPR})`), [st("set", { name: "click_method", value: "human" })]),
      // Attempt 2: optional JS fallback (only when explicitly allowed by click_policy)
      ...(allowJs
        ? [
            ifStep(expr(STILL_ON_SERP_EXPR), [
              st("log", { message: "Click stayed on {{ engine }} ({{ result_url }}); trying JS fallback click…", level: "warn" }),
              st("js", {
                code: `const el = document.querySelector('a[${SERP_MATCH_ATTR}="1"]'); if (el) { el.removeAttribute('target'); el.removeAttribute('${SERP_MATCH_ATTR}'); el.click(); return true; } return false;`,
              }),
              st("wait", { seconds: "3-5" }),
              st("switch_tab", { by: "newest" }),
              st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
              st("page_info", { what: "url", into: "result_url" }),
              ifStep(expr(`not (${STILL_ON_SERP_EXPR})`), [st("set", { name: "click_method", value: "js_fallback" })]),
            ]),
          ]
        : []),
      clearMarkerStep(SERP_MATCH_ATTR),
      // Attempt 3: optional direct navigation fallback (explicitly tagged direct_fallback — never disguised as organic)
      ...(allowDirect
        ? [
            ifStep(expr(`(${STILL_ON_SERP_EXPR}) and trim(direct_url) != ""`), [
              st("log", { message: "Link click stayed on {{ engine }}; opening target directly (logged as direct_fallback): {{ direct_url }}", level: "warn" }),
              st("goto", { url: "{{ direct_url }}", wait: "dom" }, undefined, { timeout: "25" }),
              st("page_info", { what: "url", into: "result_url" }),
              ifStep(expr(`not (${STILL_ON_SERP_EXPR})`), [st("set", { name: "click_method", value: "direct_fallback" })]),
            ]),
          ]
        : []),
      // Honest attribution: never report clicked if stuck on SERP/consent/homepage
      ifStep(expr(STILL_ON_SERP_EXPR), [
        st("set", { name: "clicked", value: "{{ false }}" }),
        st("set", { name: "click_method", value: "none" }),
        st("set", { name: "result_status", value: "click_failed" }),
        st("set", { name: "result_notes", value: "{{ result_notes }} | stayed on {{ engine }} ({{ click_policy }})" }),
        st("log", { message: "Could not leave {{ engine }} after clicking matched result; skipping browse.", level: "warn" }),
        ...maybeScreenshotSteps("click_failed"),
        st("break"),
      ], [
        st("set", { name: "clicked", value: "{{ true }}" }),
        st("set", { name: "result_status", value: '{{ "clicked" if click_method == "human" else "clicked_" + click_method }}' }),
        // Persist verified click into file-locked daily ledger as standalone fallback when global/per-keyword cap or daily budget is set
        ifStep(expr("(int(kw_max_clicks) > 0 or int(daily_click_budget) > 0) and trim(ledger_path) != ''"), [
          tryStep([
            st("file_write", {
              path: "{{ ledger_path }}",
              format: "json",
              mode: "append",
              value: '{{ {"date": today(), "keyword": lower(trim(keyword)), "engine": engine, "click_method": click_method, "run_id": run_id, "profile": profile.name} }}',
            }),
          ], [st("log", { message: "Could not update click ledger: {{ err.message }}", level: "warn" })]),
        ]),
        ...(spec.verify_referrer
          ? [
              st("js", {
                code: "const r = (document.referrer || '').toLowerCase(); return /(google\\.|bing\\.com|duckduckgo\\.com|yahoo\\.com|brave\\.com)/.test(r);",
                into: "referer_ok",
              }),
            ]
          : []),
        ifStep(expr("other_clicked_count > 0"), [
          st("set", { name: "result_notes", value: "{{ result_notes }} | other={{ other_clicked_count }}" }),
        ]),
        st("log", { message: "Landed on target ({{ click_method }}, referer_ok={{ referer_ok }}): {{ result_url }}" }),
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
                args: { domain: "{{ kw_target_domain }}", engine: "{{ engine }}", used_urls: "{{ used_other_urls }}" },
                into: "other_match",
              }),
              ifStep(expr('not get(other_match, "found", false)'), [
                st("log", { message: "No more non-target organic results to visit on {{ engine }}." }),
                st("break"),
              ]),
              st("set", { name: "other_url", value: '{{ get(other_match, "url", "") }}' }),
              st("set", { name: "other_direct_url", value: '{{ get(other_match, "direct_url", "") }}' }),
              st("list_add", { list: "used_other_urls", value: '{{ get(other_match, "key", "") }}' }),
              ...preClickSteps(otherAnchor, "Other organic search result", spec.read_before_click),
              st("click", { target: { by: [{ css: otherAnchor }], name: "Other organic search result" } }),
              clearMarkerStep(OTHER_MATCH_ATTR),
              st("wait", { seconds: "3-5" }),
              st("switch_tab", { by: "newest" }),
              st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
              st("page_info", { what: "url", into: "other_url" }),
              ifStep(expr(`not (${OTHER_STILL_ON_SERP_EXPR})`), [
                st("set", { name: "other_clicked_count", value: "{{ other_clicked_count + 1 }}" }),
                st("consent", { wait: "2" }),
                st("browse", { site: "any", seconds: "{{ other_sites_seconds }}", do: ["scroll", "mouse", "hover"] }),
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
                  st("run_block", { block: "check_and_solve_bot_check", into: { blocked: "blocked" } }),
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

  const naturalEngineBranch = (which: "google" | "bing" | "duckduckgo" | "yahoo" | "brave", kind: "then" | "elif" | "else"): Branch => {
    const boxTarget: JSONObject =
      which === "bing"
        ? { by: [{ css: "#sb_form_q" }, { css: "textarea[name='q']" }, { css: "input[name='q']" }], name: "Bing search box" }
        : which === "duckduckgo"
          ? { by: [{ css: "#searchbox_input" }, { css: "input[name='q']" }], name: "DuckDuckGo search box" }
          : which === "yahoo"
            ? { by: [{ css: "#yschsp" }, { css: "input[name='p']" }], name: "Yahoo search box" }
            : which === "brave"
              ? { by: [{ css: "#searchbox" }, { css: "input[name='q']" }], name: "Brave search box" }
              : { by: [{ css: "textarea[name='q']" }, { css: "input[name='q']" }], name: "Google search box" };
    return {
      k: kind,
      ...(kind === "else" ? {} : { cond: expr(`engine == "${which}"`) }),
      steps: [
        st("goto", { url: resolveEngineHome(which, spec.proxy_country, spec.localize_engine), wait: "dom" }),
        st("consent", { wait: "3" }),
        st("wait", { seconds: "1-2.5" }),
        st("type", { target: boxTarget, text: "{{ natural_query }}", clear: true }),
      ],
    };
  };

  const naturalEngineBranches: Branch[] =
    spec.search_engine === "all"
      ? [
          naturalEngineBranch("google", "then"),
          naturalEngineBranch("bing", "elif"),
          naturalEngineBranch("duckduckgo", "elif"),
          naturalEngineBranch("yahoo", "elif"),
          naturalEngineBranch("brave", "else"),
        ]
      : spec.search_engine === "duckduckgo"
        ? [naturalEngineBranch("duckduckgo", "else")]
        : spec.search_engine === "yahoo"
          ? [naturalEngineBranch("yahoo", "else")]
          : spec.search_engine === "brave"
            ? [naturalEngineBranch("brave", "else")]
            : [naturalEngineBranch("google", "then"), naturalEngineBranch("bing", "else")];

  const naturalSearchBlock = st("define", { name: "natural_search", inputs: "natural_mode" }, [
    {
      k: "body",
      steps: [
        tryStep([
          st("set", { name: "natural_query", value: `{{ random_choice(natural_queries_pool) if len(natural_queries_pool) > 0 else random_choice(${JSON.stringify(naturalQueries)}) }}` }),
          pickEngineStep(spec, "engine"),
          st("log", { message: '{{ "Warm-up" if natural_mode == "warmup" else "Natural" }} search on {{ engine }}: "{{ natural_query }}"' }),
          st("close_tab", { which: "others" }),
          st("if", {}, naturalEngineBranches),
          st("press", { keys: "Enter" }),
          st("wait_load", { state: "dom" }, undefined, { timeout: "20" }),
          st("wait", { seconds: "2-4" }),
          st("scroll", { mode: "time", seconds: "3-6" }),
          ...(spec.action_mode === "click_and_browse"
            ? [
                st("js", { code: SERP_OTHER_MATCHER_JS, args: { domain: "", engine: "{{ engine }}", used_urls: [] }, into: "other_match" }),
                ifStep(expr('get(other_match, "found", false)'), [
                  ...preClickSteps(otherAnchor, "Natural search result", spec.read_before_click),
                  st("click", { target: { by: [{ css: otherAnchor }], name: "Natural search result" } }),
                  clearMarkerStep(OTHER_MATCH_ATTR),
                  st("wait", { seconds: "3-5" }),
                  st("switch_tab", { by: "newest" }),
                  st("wait_load", { state: "dom" }, undefined, { timeout: "15" }),
                  st("page_info", { what: "url", into: "other_url" }),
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

  const ipCheckUrl = spec.proxy_country.trim() ? "https://api.country.is/" : "https://api.ipify.org?format=json";
  const targetIanaTz = resolveTimezoneForCountry(spec.proxy_country);

  const rotateProxyBlock = st("define", { name: "rotate_proxy", inputs: "reason" }, [
    {
      k: "body",
      steps: [
        st("set", { name: "proxy_ok", value: "{{ false }}" }),
        st("set", { name: "prev_exit_ip", value: "{{ last_exit_ip }}" }),
        st("set", { name: "new_exit_ip", value: "" }),
        st("set", { name: "ip_retried", value: "{{ false }}" }),
        st("set", { name: "cooldown_retried", value: "{{ false }}" }),
        ifStep(expr('lower(trim(proxy_mode)) == "direct"'), [
          st("log", { message: "proxy_mode=direct: using direct connection without proxy ({{ reason }})." }),
          st("return", { values: { ok: "{{ true }}" } }),
        ]),
        ifStep(expr('lower(trim(proxy_mode)) == "keep" and reason != "round"'), [
          st("log", { message: "proxy_mode=keep: keeping current proxy ({{ reason }})." }),
          st("return", { values: { ok: "{{ true }}" } }),
        ]),
        // Snapshot current exit IP before rotating when verify_ip_change is enabled
        ifStep(isTrue("verify_ip_change"), [
          tryStep([
            st("http", { method: "GET", url: "https://api.ipify.org?format=json", via: "proxy", status: "ip_check_status", body_into: "ip_check_body" }),
            ifStep(expr('ip_check_status >= 200 and ip_check_status < 300 and trim(get(ip_check_body, "ip", "")) != ""'), [
              st("set", { name: "prev_exit_ip", value: '{{ trim(get(ip_check_body, "ip", "")) }}' }),
            ]),
          ], [
            st("log", { message: "Pre-rotation exit IP check skipped: {{ err.message }}", level: "warn" }),
          ]),
        ]),
        ifStep(expr('rotate_fingerprint and reason != "round"'), [
          tryStep([
            st("new_seed", { reopen: false }),
            ...(spec.clear_on_seed_rotate
              ? [
                  st("clear_data", { categories: ["cookies", "cache"], reopen: false, into: "seed_removed_items" }),
                  st("set", { name: "warmup_done", value: "{{ false }}" }),
                ]
              : []),
          ], [st("log", { message: "Fingerprint rotation skipped: {{ err.message }}", level: "warn" })]),
        ]),
        st("loop", { mode: "times", count: 2, index: "proxy_pause_attempt" }, [
          {
            k: "body",
            steps: [
              st("set", { name: "proxy_ok", value: "{{ false }}" }),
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
              ifStep(isTrue("proxy_ok"), [st("break")]),
              // Under pause_and_alert, pause on first failure so the user can fix/assign a proxy and resume to retry once.
              ifStep(expr('proxy_pause_attempt == 0 and lower(trim(proxy_fail_policy)) == "pause_and_alert"'), [
                st("run_block", { block: "send_alerts", args: { alert_event: "proxy_failed", alert_message: "Proxy rotation failed ({{ reason }}); paused waiting for resume." } }),
                st("log", { message: "Pausing run because proxy rotation failed under policy=pause_and_alert. Fix/assign a working proxy and click Resume to retry.", level: "error" }),
                ...maybeScreenshotSteps("proxy_failed"),
                st("pause", { message: "Proxy rotation failed ({{ reason }}). Fix your proxy pool or IP-change link, then click Resume to retry." }),
              ], [
                st("break"),
              ]),
            ],
          },
        ]),
        // Check SQLite proxy cooldown ledger first (fallback to sidecar JSONL when running standalone outside Masq)
        ifStep(expr("proxy_ok and int(proxy_cooldown_min) > 0 and trim(current_proxy) != ''"), [
          tryStep([
            st("set", { name: "proxy_cooling", value: "{{ false }}" }),
            st("search_db", { op: "cooldown_check", proxy: "{{ trim(current_proxy) }}", into: "db_cd_res" }),
            ifStep(
              expr('get(db_cd_res, "available", false)'),
              [st("set", { name: "proxy_cooling", value: '{{ get(db_cd_res, "cooling", false) }}' })],
              [
                ifStep(expr('trim(cooldown_path) != ""'), [
                  st("file_exists", { path: "{{ cooldown_path }}", into: "cooldown_exists" }),
                  ifStep(isTrue("cooldown_exists"), [
                    st("file_read", { path: "{{ cooldown_path }}", format: "json", into: "cooldown_rows" }),
                    ifStep(expr('type_of(cooldown_rows) == "object"'), [
                      st("set", { name: "cooldown_rows", value: "{{ [cooldown_rows] }}" }),
                    ]),
                    ifStep(expr('type_of(cooldown_rows) == "list"'), [
                      st("loop", { mode: "each", list: "{{ cooldown_rows }}", as: "cooldown_row" }, [
                        {
                          k: "body",
                          steps: [
                            ifStep(expr('trim(get(cooldown_row, "proxy", "")) == trim(current_proxy) and (timestamp() - int(get(cooldown_row, "ts", 0))) < (int(proxy_cooldown_min) * 60)'), [
                              st("set", { name: "proxy_cooling", value: "{{ true }}" }),
                              st("break"),
                            ]),
                          ],
                        },
                      ]),
                    ]),
                  ]),
                ]),
              ],
            ),
            ifStep(isTrue("proxy_cooling"), [
              st("log", { message: "Proxy {{ current_proxy }} is still within {{ proxy_cooldown_min }}m cooldown; rotating once more…", level: "warn" }),
              st("set", { name: "cooldown_retried", value: "{{ true }}" }),
              tryStep([
                ifStep(expr('lower(trim(proxy_mode)) == "ip"'), [
                  ifStep(isTrue("reopen_now"), [ipProxyStep(true)], [ipProxyStep(false)]),
                ], [
                  ifStep(isTrue("reopen_now"), [randomProxyStep(spec, true)], [randomProxyStep(spec, false)]),
                ]),
              ], [
                st("log", { message: "Cooldown retry rotation failed: {{ err.message }}", level: "warn" }),
              ]),
            ]),
          ], [
            st("log", { message: "Cooldown check skipped: {{ err.message }}", level: "warn" }),
          ]),
        ]),
        // Verify exit IP actually changed (and country matches when proxy_country is set)
        ifStep(expr("proxy_ok and verify_ip_change"), [
          tryStep([
            st("http", { method: "GET", url: ipCheckUrl, via: "proxy", status: "ip_check_status", body_into: "ip_check_body" }),
            ifStep(expr('ip_check_status >= 200 and ip_check_status < 300 and trim(get(ip_check_body, "ip", "")) != ""'), [
              st("set", { name: "new_exit_ip", value: '{{ trim(get(ip_check_body, "ip", "")) }}' }),
              ifStep(
                expr('(trim(prev_exit_ip) != "" and new_exit_ip == prev_exit_ip) or (trim(proxy_country) != "" and trim(get(ip_check_body, "country", "")) != "" and upper(trim(get(ip_check_body, "country", ""))) != upper(trim(proxy_country)))'),
                [
                  st("log", { message: 'Exit check mismatch after rotation (ip={{ new_exit_ip }}, country={{ upper(trim(get(ip_check_body, "country", ""))) }}, want={{ upper(trim(proxy_country)) }}); retrying once…', level: "warn" }),
                  st("set", { name: "ip_retried", value: "{{ true }}" }),
                  tryStep([
                    ifStep(expr('lower(trim(proxy_mode)) == "ip"'), [
                      ifStep(isTrue("reopen_now"), [ipProxyStep(true)], [ipProxyStep(false)]),
                    ], [
                      ifStep(isTrue("reopen_now"), [randomProxyStep(spec, true)], [randomProxyStep(spec, false)]),
                    ]),
                    st("http", { method: "GET", url: ipCheckUrl, via: "proxy", status: "ip_check_status", body_into: "ip_check_body" }),
                    ifStep(expr('ip_check_status >= 200 and ip_check_status < 300 and trim(get(ip_check_body, "ip", "")) != ""'), [
                      st("set", { name: "new_exit_ip", value: '{{ trim(get(ip_check_body, "ip", "")) }}' }),
                    ]),
                  ], [
                    st("log", { message: "IP/country-check retry skipped: {{ err.message }}", level: "warn" }),
                  ]),
                ],
              ),
              st("set", { name: "last_exit_ip", value: "{{ new_exit_ip }}" }),
            ]),
          ], [
            st("log", { message: "Post-rotation exit IP check skipped: {{ err.message }}", level: "warn" }),
          ]),
        ]),
        // Record proxy into SQLite cooldown ledger ONLY when rotating due to a block/captcha or error (fallback to JSONL standalone).
        ifStep(expr('proxy_ok and int(proxy_cooldown_min) > 0 and trim(current_proxy) != "" and (reason == "captcha" or reason == "error")'), [
          tryStep([
            st("search_db", { op: "cooldown_mark", proxy: "{{ trim(current_proxy) }}", cooldown_min: "{{ int(proxy_cooldown_min) }}", reason: "{{ reason }}", into: "db_cd_mark" }),
            ifStep(expr('not get(db_cd_mark, "available", false) and trim(cooldown_path) != ""'), [
              st("file_write", {
                path: "{{ cooldown_path }}",
                format: "json",
                mode: "append",
                value: '{{ {"ts": timestamp(), "proxy": trim(current_proxy), "reason": reason, "run_id": run_id} }}',
              }),
            ]),
          ], [st("log", { message: "Could not write proxy cooldown entry: {{ err.message }}", level: "warn" })]),
        ]),
        // Enforce proxy_fail_policy: never silently continue on a dead/flagged proxy unless explicitly allowed
        ifStep(expr('not proxy_ok and lower(trim(proxy_fail_policy)) != "allow_fallback"'), [
          st("set", { name: "result_status", value: "proxy_failed" }),
          st("set", { name: "result_notes", value: "Both proxy rotation methods failed ({{ reason }})" }),
          ifStep(expr('lower(trim(proxy_fail_policy)) == "stop"'), [
            ...maybeScreenshotSteps("proxy_failed"),
            st("run_block", { block: "send_alerts", args: { alert_event: "proxy_failed", alert_message: "Proxy rotation failed ({{ reason }}); stopping run." } }),
            st("log", { message: "Stopping run because proxy rotation failed under policy=stop.", level: "error" }),
            st("stop", { status: "failure", message: "Proxy rotation failed ({{ reason }}). Check your proxy pool or IP-change link." }),
          ]),
          ifStep(expr('lower(trim(proxy_fail_policy)) == "pause_and_alert"'), [
            st("log", { message: "Proxy rotation failed again after Resume; stopping run to protect your IP.", level: "error" }),
            st("stop", { status: "failure", message: "Proxy rotation failed again ({{ reason }}). Check your proxy pool or IP-change link." }),
          ]),
        ]),
        st("log", { message: "Proxy rotation ({{ reason }}, ok={{ proxy_ok }}, ip={{ last_exit_ip }}): {{ current_proxy }}" }),
        st("return", { values: { ok: "{{ proxy_ok }}" } }),
      ],
    },
  ]);

  // Multi-locale challenge detection + Enterprise reCAPTCHA + hCaptcha + consent wall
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
              { op: "url_contains", right: "consent.google." },
              { op: "page_has", right: "unusual traffic from your computer network" },
              { op: "page_has", right: "Our systems have detected unusual traffic" },
              { op: "page_has", right: "Verify you are human" },
              { op: "page_has", right: "Please solve the challenge below" },
              { op: "page_has", right: "tráfico inusual" },
              { op: "page_has", right: "trafic inhabituel" },
              { op: "page_has", right: "ungewöhnlichen Datenverkehr" },
              { op: "page_has", right: "tráfego incomum" },
              { op: "page_has", right: "異常なトラフィック" },
              { op: "page_has", right: "异常流量" },
              { op: "page_has", right: "подозрительный трафик" },
              { op: "page_has", right: "حركة مرور غير عادية" },
              { op: "page_has", right: "असामान्य ट्रैफ़िक" },
              {
                op: "visible",
                target: {
                  by: [{
                    css: "iframe[src*='recaptcha/api2/anchor']:not([src*='size=invisible']), iframe[src*='recaptcha/enterprise/anchor']:not([src*='size=invisible']), iframe[src*='challenges.cloudflare.com'], iframe[src*='hcaptcha.com'], #sorry-form, #captcha-form, #b_captcha, #challenge-form",
                  }],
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
        st("set", { name: "consecutive_blocks", value: "{{ consecutive_blocks + 1 }}" }),
        st("log", { message: "Bot check detected on {{ engine }} for '{{ keyword }}' (streak={{ consecutive_blocks }}). Trying CAPTCHA solver…", level: "warn" }),
        // Immediately quarantine the blocked proxy in SQLite cooldown ledger (fallback to JSONL standalone)
        ifStep(expr('int(proxy_cooldown_min) > 0 and trim(current_proxy) != "" and lower(trim(current_proxy)) != "direct"'), [
          tryStep([
            st("search_db", { op: "cooldown_mark", proxy: "{{ trim(current_proxy) }}", cooldown_min: "{{ int(proxy_cooldown_min) }}", reason: "captcha", into: "db_cd_mark" }),
            ifStep(expr('not get(db_cd_mark, "available", false) and trim(cooldown_path) != ""'), [
              st("file_write", {
                path: "{{ cooldown_path }}",
                format: "json",
                mode: "append",
                value: '{{ {"ts": timestamp(), "proxy": trim(current_proxy), "reason": "captcha", "run_id": run_id} }}',
              }),
            ]),
          ], [st("log", { message: "Could not write proxy cooldown entry on block: {{ err.message }}", level: "warn" })]),
        ]),
        ...maybeScreenshotSteps("captcha_blocked"),
        tryStep([
          st("captcha", { kind: "auto", method: "auto", wait: "8", into: "captcha_result" }),
          st("wait", { seconds: "2-4" }),
          st("log", { message: "CAPTCHA attempt finished: {{ captcha_result }}" }),
        ], [
          st("log", { message: "CAPTCHA solve failed: {{ err.message }}", level: "warn" }),
        ]),
        st("run_block", { block: "detect_bot_check", into: { blocked: "blocked" } }),
        ifStep(isFalse("blocked"), [st("set", { name: "consecutive_blocks", value: "{{ 0 }}" })]),
        ifStep(expr("int(breaker_max_blocks) > 0 and consecutive_blocks >= int(breaker_max_blocks)"), [
          st("run_block", { block: "send_alerts", args: { alert_event: "circuit_breaker", alert_message: "Circuit breaker tripped after {{ consecutive_blocks }} consecutive bot checks." } }),
          st("stop", { status: "failure", message: "Circuit breaker tripped after {{ consecutive_blocks }} consecutive bot checks. Check proxy health or CAPTCHA settings." }),
        ]),
        st("return", { values: { blocked: "{{ blocked }}" } }),
      ],
    },
  ]);

  const eventObjBody =
    '{"run_id": run_id, "timestamp": now("%Y-%m-%d %H:%M:%S"), "profile": profile.name, "engine": engine, "engine_host": engine_host, "country": upper(trim(proxy_country)), "proxy": current_proxy, "keyword": keyword, "found": found, "page": found_page, "organic_rank": organic_rank, "visual_position": visual_position, "serp_feature": serp_feature, "clicked": clicked, "click_method": click_method, "referer_ok": referer_ok, "status": result_status, "url": result_url, "attempt_num": attempt_num + 1, "duration_ms": kw_duration_ms, "notes": result_notes}';
  const eventObjExpr = `{{ ${eventObjBody} }}`;

  const logResultBlock = st("define", { name: "log_result", inputs: "" }, [
    {
      k: "body",
      steps: [
        ifStep(isTrue("found"), [st("set", { name: "stat_impressions", value: "{{ stat_impressions + 1 }}" })]),
        ifStep(expr('clicked and (click_method == "human" or click_method == "unknown")'), [
          st("set", { name: "stat_organic_clicks", value: "{{ stat_organic_clicks + 1 }}" }),
        ]),
        ifStep(expr('clicked and (click_method == "js_fallback" or click_method == "direct_fallback")'), [
          st("set", { name: "stat_fallback_clicks", value: "{{ stat_fallback_clicks + 1 }}" }),
        ]),
        ifStep(expr('result_status == "captcha_blocked"'), [
          st("set", { name: "stat_captcha_blocks", value: "{{ stat_captcha_blocks + 1 }}" }),
        ]),
        ifStep(expr('result_status == "error" or result_status == "click_failed" or result_status == "proxy_failed"'), [
          st("set", { name: "stat_errors", value: "{{ stat_errors + 1 }}" }),
        ]),
        st("log", { message: `[search_event] {{ json_text(${eventObjBody}) }}` }),
        st("log", { message: '[{{ engine }}] "{{ keyword }}" -> {{ result_status }} (found={{ found }}, rank={{ organic_rank }}, page={{ found_page }}, clicked={{ clicked }}, method={{ click_method }}, proxy={{ current_proxy }})' }),
        ifStep(expr('trim(log_csv_path) != ""'), [
          st("set", {
            name: "effective_csv_path",
            value: '{{ regex_replace("\\\\.(?:[Cc][Ss][Vv]|[Jj][Ss][Oo][Nn][Ll]?)$", trim(log_csv_path), "") + (("-" + profile.id) if csv_per_profile else "") + ".csv" }}',
          }),
          st("set", {
            name: "effective_jsonl_path",
            value: '{{ regex_replace("\\\\.(?:[Cc][Ss][Vv]|[Jj][Ss][Oo][Nn][Ll]?)$", trim(log_csv_path), "") + (("-" + profile.id) if csv_per_profile else "") + ".jsonl" }}',
          }),
          ifStep(expr('lower(trim(log_format)) == "csv" or lower(trim(log_format)) == "both"'), [
            tryStep([
              st("file_write", { path: "{{ effective_csv_path }}", format: "csv", mode: "append", value: eventObjExpr }),
            ], [st("log", { message: "Failed to append CSV log: {{ err.message }}", level: "warn" })]),
          ]),
          ifStep(expr('lower(trim(log_format)) == "jsonl" or lower(trim(log_format)) == "both"'), [
            tryStep([
              st("file_write", { path: "{{ effective_jsonl_path }}", format: "json", mode: "append", value: eventObjExpr }),
            ], [st("log", { message: "Failed to append JSONL log: {{ err.message }}", level: "warn" })]),
          ]),
        ]),
      ],
    },
  ]);

  // Enforces active_hours ("HH:MM-HH:MM", supports overnight windows) in bounded 60s sleep chunks.
  const waitActiveHoursBlock = st("define", { name: "wait_for_active_hours", inputs: "" }, [
    {
      k: "body",
      steps: [
        st("set", { name: "ah_logged", value: "{{ false }}" }),
        ifStep(expr('not regex_test("^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$", regex_replace("\\\\s+", trim(active_hours), ""))'), [
          st("return", { values: {} }),
        ]),
        st("set", { name: "ah_start_min", value: '{{ int(split(split(regex_replace("\\\\s+", trim(active_hours), ""), "-")[0], ":")[0]) * 60 + int(split(split(regex_replace("\\\\s+", trim(active_hours), ""), "-")[0], ":")[1]) }}' }),
        st("set", { name: "ah_end_min", value: '{{ int(split(split(regex_replace("\\\\s+", trim(active_hours), ""), "-")[1], ":")[0]) * 60 + int(split(split(regex_replace("\\\\s+", trim(active_hours), ""), "-")[1], ":")[1]) }}' }),
        ifStep(expr("ah_start_min == ah_end_min"), [st("return", { values: {} })]),
        st("loop", { mode: "while", cond: expr("true"), max: 1440 }, [
          {
            k: "body",
            steps: [
              st("set", {
                name: "ah_now_min",
                value: targetIanaTz
                  ? `{{ tz_now_minute("${targetIanaTz}") }}`
                  : '{{ int(now("%H")) * 60 + int(now("%M")) }}',
              }),
              st("set", {
                name: "ah_allowed",
                value: "{{ (ah_now_min >= ah_start_min and ah_now_min < ah_end_min) if ah_start_min < ah_end_min else (ah_now_min >= ah_start_min or ah_now_min < ah_end_min) }}",
              }),
              ifStep(isTrue("ah_allowed"), [st("break")]),
              ifStep(isFalse("ah_logged"), [
                st("log", { message: "Outside active hours ({{ active_hours }}); waiting until window opens…" }),
                st("set", { name: "ah_logged", value: "{{ true }}" }),
              ]),
              st("wait", { seconds: "60" }),
            ],
          },
        ]),
      ],
    },
  ]);

  // Checks per-keyword click cap and campaign-wide daily click budget/ramp using SQLite (with JSONL fallback standalone).
  const checkClickCapBlock = st("define", { name: "check_click_cap", inputs: "" }, [
    {
      k: "body",
      steps: [
        st("set", { name: "kw_cap_hit", value: "{{ false }}" }),
        st("set", { name: "effective_action_mode", value: "{{ action_mode }}" }),
        st("set", { name: "kw_clicks_today", value: "{{ 0 }}" }),
        st("set", { name: "campaign_clicks_today", value: "{{ 0 }}" }),
        st("set", { name: "campaign_days", value: "{{ 1 }}" }),
        st("set", { name: "effective_daily_budget", value: "{{ int(daily_click_budget) }}" }),
        ifStep(expr('(int(kw_max_clicks) <= 0 and int(daily_click_budget) <= 0) or lower(trim(action_mode)) != "click_and_browse"'), [
          st("return", { values: {} }),
        ]),
        st("search_db", { op: "click_count", keyword: "{{ keyword }}", date: "{{ today() }}", into: "db_click_res" }),
        ifStep(
          expr('get(db_click_res, "available", false)'),
          [
            st("set", { name: "kw_clicks_today", value: '{{ int(get(db_click_res, "count", 0)) }}' }),
            st("set", { name: "campaign_clicks_today", value: '{{ int(get(db_click_res, "total_today", 0)) }}' }),
            st("set", { name: "campaign_days", value: '{{ max(1, int(get(db_click_res, "campaign_days", 1))) }}' }),
          ],
          [
            ifStep(expr('trim(ledger_path) != ""'), [
              tryStep([
                st("file_exists", { path: "{{ ledger_path }}", into: "ledger_exists" }),
                ifStep(isTrue("ledger_exists"), [
                  st("file_read", { path: "{{ ledger_path }}", format: "json", into: "ledger_rows" }),
                  ifStep(expr('type_of(ledger_rows) == "object"'), [
                    st("set", { name: "ledger_rows", value: "{{ [ledger_rows] }}" }),
                  ]),
                  ifStep(expr('type_of(ledger_rows) == "list"'), [
                    st("loop", { mode: "each", list: "{{ ledger_rows }}", as: "ledger_row" }, [
                      {
                        k: "body",
                        steps: [
                          ifStep(expr('trim(get(ledger_row, "date", "")) == today()'), [
                            st("set", { name: "campaign_clicks_today", value: "{{ campaign_clicks_today + 1 }}" }),
                            ifStep(expr('lower(trim(get(ledger_row, "keyword", ""))) == lower(trim(keyword))'), [
                              st("set", { name: "kw_clicks_today", value: "{{ kw_clicks_today + 1 }}" }),
                            ]),
                          ]),
                        ],
                      },
                    ]),
                  ]),
                ]),
              ], [
                st("log", { message: "Daily click-cap ledger read skipped: {{ err.message }}", level: "warn" }),
              ]),
            ]),
          ],
        ),
        ifStep(expr("int(daily_click_budget) > 0"), [
          ifStep(
            expr("int(ramp_daily_pct) > 0"),
            [st("set", { name: "effective_daily_budget", value: "{{ max(1, min(int(daily_click_budget), int((int(daily_click_budget) * min(100, int(ramp_daily_pct) * campaign_days)) // 100))) }}" })],
            [st("set", { name: "effective_daily_budget", value: "{{ int(daily_click_budget) }}" })],
          ),
          ifStep(expr("campaign_clicks_today >= int(effective_daily_budget)"), [
            st("set", { name: "kw_cap_hit", value: "{{ true }}" }),
            st("set", { name: "effective_action_mode", value: "impression_only" }),
            st("log", { message: 'Daily campaign click budget ({{ campaign_clicks_today }}/{{ effective_daily_budget }}, day {{ campaign_days }}) reached; switching to impression-only.' }),
            st("return", { values: {} }),
          ]),
        ]),
        ifStep(expr("int(kw_max_clicks) > 0 and kw_clicks_today >= int(kw_max_clicks)"), [
          st("set", { name: "kw_cap_hit", value: "{{ true }}" }),
          st("set", { name: "effective_action_mode", value: "impression_only" }),
          st("log", { message: 'Daily click cap ({{ kw_clicks_today }}/{{ kw_max_clicks }}) reached for "{{ keyword }}"; switching to impression-only.' }),
        ]),
      ],
    },
  ]);

  // Loads custom natural/warm-up queries from natural_queries_file when configured.
  const loadNaturalQueriesBlock = st("define", { name: "load_natural_queries", inputs: "" }, [
    {
      k: "body",
      steps: [
        st("set", { name: "natural_queries_pool", value: "{{ [] }}" }),
        ifStep(expr('trim(natural_queries_file) == ""'), [st("return", { values: {} })]),
        tryStep([
          st("file_exists", { path: "{{ trim(natural_queries_file) }}", into: "nat_file_exists" }),
          ifStep(isTrue("nat_file_exists"), [
            st("file_read", { path: "{{ trim(natural_queries_file) }}", format: "lines", into: "nat_file_lines" }),
            st("loop", { mode: "each", list: "{{ nat_file_lines }}", as: "nat_line" }, [
              {
                k: "body",
                steps: [
                  ifStep(expr('trim(nat_line) != "" and not starts_with(trim(nat_line), "#")'), [
                    st("list_add", { list: "natural_queries_pool", value: "{{ trim(nat_line) }}" }),
                  ]),
                ],
              },
            ]),
            st("log", { message: "Loaded {{ len(natural_queries_pool) }} custom natural query(ies) from {{ trim(natural_queries_file) }}." }),
          ], [
            st("log", { message: "Natural queries file not found ({{ trim(natural_queries_file) }}); using built-in library.", level: "warn" }),
          ]),
        ], [
          st("log", { message: "Could not read natural queries file: {{ err.message }}", level: "warn" }),
        ]),
      ],
    },
  ]);

  // Fetches remote keyword list from keyword_sync_url (JSON array, {keywords:[...]}, CSV, or TXT lines) and merges unique items.
  const syncKeywordsUrlBlock = st("define", { name: "sync_keywords_url", inputs: "" }, [
    {
      k: "body",
      steps: [
        ifStep(expr('trim(keyword_sync_url) == "" or not (starts_with(lower(trim(keyword_sync_url)), "https://") or starts_with(lower(trim(keyword_sync_url)), "http://"))'), [
          st("return", { values: {} }),
        ]),
        tryStep([
          st("http", { method: "GET", url: "{{ trim(keyword_sync_url) }}", via: "direct", status: "sync_status", body_into: "sync_body" }),
          ifStep(expr("sync_status >= 200 and sync_status < 300"), [
            st("set", { name: "sync_items", value: "{{ [] }}" }),
            st("if", {}, [
              { k: "then", cond: expr('type_of(sync_body) == "list"'), steps: [st("set", { name: "sync_items", value: "{{ sync_body }}" })] },
              { k: "elif", cond: expr('type_of(sync_body) == "object" and has(sync_body, "keywords")'), steps: [st("set", { name: "sync_items", value: '{{ get(sync_body, "keywords", []) }}' })] },
              { k: "else", steps: [st("set", { name: "sync_items", value: "{{ lines(text(sync_body)) }}" })] },
            ]),
            st("set", { name: "sync_seen", value: "{{ [] }}" }),
            st("loop", { mode: "each", list: "{{ kw_list }}", as: "sync_item" }, [
              { k: "body", steps: [st("list_add", { list: "sync_seen", value: "{{ lower(trim(text(sync_item))) }}" })] },
            ]),
            st("loop", { mode: "each", list: "{{ sync_items }}", as: "sync_item" }, [
              {
                k: "body",
                steps: [
                  st("if", {}, [
                    { k: "then", cond: expr('type_of(sync_item) == "object"'), steps: [st("set", { name: "sync_kw", value: '{{ trim(default(get(sync_item, "keyword", ""), default(get(sync_item, "query", ""), get(sync_item, "term", "")))) }}' })] },
                    {
                      k: "else",
                      steps: [
                        st("if", {}, [
                          {
                            k: "then",
                            cond: expr('starts_with(trim(text(sync_item)), "\\"")'),
                            steps: [
                              st("set", {
                                name: "sync_kw",
                                value: '{{ trim(replace(default(regex_extract("^\\"((?:[^\\"]|\\"\\")*)\\"", trim(text(sync_item)), 1), ""), "\\"\\"", "\\"")) }}',
                              }),
                            ],
                          },
                          {
                            k: "else",
                            steps: [
                              st("set", { name: "sync_kw", value: '{{ trim(split(trim(text(sync_item)), ",")[0]) }}' }),
                            ],
                          },
                        ]),
                      ],
                    },
                  ]),
                  ifStep(expr('sync_kw != "" and not starts_with(sync_kw, "#") and not contains(["keyword", "keywords", "query", "top queries", "term"], lower(sync_kw)) and not contains(sync_seen, lower(sync_kw))'), [
                    st("list_add", { list: "kw_list", value: "{{ sync_kw }}" }),
                    st("list_add", { list: "sync_seen", value: "{{ lower(sync_kw) }}" }),
                  ]),
                ],
              },
            ]),
            st("log", { message: "Synced remote keywords from URL (total={{ len(kw_list) }})." }),
          ], [
            st("log", { message: "Keyword sync URL returned HTTP {{ sync_status }}; keeping local keywords.", level: "warn" }),
          ]),
        ], [
          st("log", { message: "Keyword sync URL failed ({{ err.message }}); keeping local keywords.", level: "warn" }),
        ]),
      ],
    },
  ]);

  // Sends JSON webhook alerts (Slack/Discord/custom HTTP endpoints) and logs structured Telegram alert markers.
  const sendAlertsBlock = st("define", { name: "send_alerts", inputs: "alert_event, alert_message" }, [
    {
      k: "body",
      steps: [
        ifStep(isTrue("notify_telegram"), [
          st("log", { message: "[telegram_alert] {{ alert_event }} | {{ clean_domain }} | {{ alert_message }} (imp={{ stat_impressions }}, organic={{ stat_organic_clicks }}, fallback={{ stat_fallback_clicks }}, blocks={{ stat_captcha_blocks }}, errors={{ stat_errors }})" }),
        ]),
        ifStep(expr('trim(webhook_url) != "" and (starts_with(lower(trim(webhook_url)), "https://") or starts_with(lower(trim(webhook_url)), "http://"))'), [
          tryStep([
            st("http", {
              method: "POST",
              url: "{{ trim(webhook_url) }}",
              via: "direct",
              headers: { "Content-Type": "application/json" },
              body: '{{ {"event": alert_event, "message": alert_message, "text": "[Masq Search Traffic] " + alert_event + " — " + clean_domain + ": " + alert_message, "run_id": run_id, "profile": profile.name, "domain": clean_domain, "engine": search_engine, "impressions": stat_impressions, "organic_clicks": stat_organic_clicks, "fallback_clicks": stat_fallback_clicks, "captcha_blocks": stat_captcha_blocks, "errors": stat_errors, "timestamp": now("%Y-%m-%d %H:%M:%S")} }}',
              status: "webhook_status",
            }),
            st("log", { message: "Webhook sent ({{ alert_event }}, HTTP {{ webhook_status }})." }),
          ], [
            st("log", { message: "Webhook alert failed ({{ alert_event }}): {{ err.message }}", level: "warn" }),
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
        // Preserve commas inside multi-line keyword lists; split on commas/semicolons only when single-line.
        st("if", {}, [
          { k: "then", cond: expr('contains(keywords, "\\n")'), steps: [st("set", { name: "raw_lines", value: "{{ lines(keywords) }}" })] },
          { k: "else", steps: [st("set", { name: "raw_lines", value: '{{ lines(regex_replace("[,;]+", keywords, "\\n")) }}' })] },
        ]),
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
          expr('ends_with(lower(trim(keywords_file)), ".csv") or ends_with(lower(trim(keywords_file)), ".tsv")'),
          [
            st("file_read", { path: "{{ trim(keywords_file) }}", format: "csv", into: "raw_csv" }),
            st("loop", { mode: "each", list: "{{ raw_csv }}", as: "csv_row" }, [
              {
                k: "body",
                steps: [
                  st("if", {}, [
                    { k: "then", cond: expr('has(csv_row, "keyword")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.keyword) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "Keyword")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.Keyword) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "keywords")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.keywords) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "query")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.query) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "Query")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.Query) }}" })] },
                    { k: "elif", cond: expr('has(csv_row, "Top queries")'), steps: [st("set", { name: "row_kw", value: '{{ trim(get(csv_row, "Top queries", "")) }}' })] },
                    { k: "elif", cond: expr('has(csv_row, "term")'), steps: [st("set", { name: "row_kw", value: "{{ trim(csv_row.term) }}" })] },
                    { k: "else", steps: [st("set", { name: "row_kw", value: '{{ trim(first(values(csv_row), "")) }}' })] },
                  ]),
                  // Skip disabled rows (enabled/active = 0, false, no, off, disabled)
                  st("set", { name: "kw_enabled_raw", value: '{{ lower(trim(text(default(get(csv_row, "enabled", ""), default(get(csv_row, "Enabled", ""), default(get(csv_row, "active", ""), get(csv_row, "Active", ""))))))) }}' }),
                  ifStep(expr('row_kw != "" and not starts_with(row_kw, "#") and not contains(["0", "false", "no", "off", "disabled"], kw_enabled_raw)'), [
                    // Capture optional per-keyword target_url, engine, max_clicks, and weight overrides
                    st("set", { name: "row_target_url", value: '{{ trim(text(default(get(csv_row, "target_url", ""), default(get(csv_row, "target", ""), default(get(csv_row, "url", ""), get(csv_row, "landing_page", "")))))) }}' }),
                    st("set", { name: "row_engine", value: '{{ lower(trim(text(default(get(csv_row, "engine", ""), default(get(csv_row, "engine_pref", ""), get(csv_row, "search_engine", "")))))) }}' }),
                    st("set", { name: "row_max_clicks", value: '{{ trim(text(default(get(csv_row, "max_clicks", ""), default(get(csv_row, "max_clicks_per_day", ""), get(csv_row, "click_cap", ""))))) }}' }),
                    ifStep(expr('row_target_url != "" or row_engine != "" or row_max_clicks != ""'), [
                      st("set", {
                        name: "kw_meta",
                        value: '{{ {**kw_meta, lower(row_kw): {"target_url": row_target_url, "engine": row_engine, "max_clicks": row_max_clicks}} }}',
                      }),
                    ]),
                    st("set", { name: "kw_weight", value: '{{ min(10, max(1, int(default(get(csv_row, "weight", ""), default(get(csv_row, "priority", ""), 1))))) if regex_test("^[0-9]+$", trim(text(default(get(csv_row, "weight", ""), default(get(csv_row, "priority", ""), "1"))))) else 1 }}' }),
                    st("loop", { mode: "times", count: "{{ kw_weight }}", index: "kw_weight_idx" }, [
                      { k: "body", steps: [st("list_add", { list: "kw_list", value: "{{ row_kw }}" })] },
                    ]),
                  ]),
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
      steps: [
        ifStep(expr('trim(keyword_sync_url) == ""'), [
          st("stop", { status: "failure", message: "Provide 'keywords', 'keywords_file', or 'keyword_sync_url'." }),
        ]),
      ],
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
      k: "elif",
      cond: expr('engine == "duckduckgo"'),
      steps: [
        ifStep({ rows: [{ op: "missing", target: { by: [{ css: "#more-results" }, { role: "button", name: "More results" }], name: "DDG more results" } }] }, [st("break")]),
        st("click", { target: { by: [{ css: "#more-results" }, { role: "button", name: "More results" }], name: "DDG more results" } }),
      ],
    },
    {
      k: "elif",
      cond: expr('engine == "yahoo"'),
      steps: [
        ifStep({ rows: [{ op: "missing", target: { by: [{ css: "a.next" }, { css: "a[aria-label='Next']" }], name: "Yahoo next page" } }] }, [st("break")]),
        st("click", { target: { by: [{ css: "a.next" }, { css: "a[aria-label='Next']" }], name: "Yahoo next page" }, expects_nav: true }),
      ],
    },
    {
      k: "elif",
      cond: expr('engine == "brave"'),
      steps: [
        ifStep({ rows: [{ op: "missing", target: { by: [{ css: "a[rel='next']" }, { role: "link", name: "Next" }], name: "Brave next page" } }] }, [st("break")]),
        st("click", { target: { by: [{ css: "a[rel='next']" }, { role: "link", name: "Next" }], name: "Brave next page" }, expects_nav: true }),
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

  const keywordSteps: Step[] = [
        st("set", { name: "found", value: "{{ false }}" }),
        st("set", { name: "found_page", value: "{{ 0 }}" }),
        st("set", { name: "organic_rank", value: "{{ 0 }}" }),
        st("set", { name: "visual_position", value: "{{ 0 }}" }),
        st("set", { name: "serp_feature", value: "none" }),
        st("set", { name: "clicked", value: "{{ false }}" }),
        st("set", { name: "click_method", value: "none" }),
        st("set", { name: "referer_ok", value: "{{ false }}" }),
        st("set", { name: "result_status", value: "pending" }),
        st("set", { name: "result_url", value: "" }),
        st("set", { name: "result_notes", value: "" }),
        st("set", { name: "done_keyword", value: "{{ false }}" }),
        st("set", { name: "used_other_urls", value: "{{ [] }}" }),
        st("set", { name: "other_done_this_kw", value: "{{ false }}" }),
        st("set", { name: "other_clicked_count", value: "{{ 0 }}" }),
        st("set", { name: "kw_started_ms", value: "{{ timestamp() * 1000 }}" }),
        st("set", { name: "kw_duration_ms", value: "{{ 0 }}" }),
        st("set", {
          name: "do_other_before",
          value: spec.other_sites_mode === "before_target"
            ? "{{ int(other_sites_count) > 0 }}"
            : spec.other_sites_mode === "random"
              ? "{{ int(other_sites_count) > 0 and random_int(0, 1) == 1 }}"
              : "{{ false }}",
        }),
        st("set", { name: "kw_target_domain", value: '{{ default(trim(get(get(kw_meta, lower(trim(keyword)), {}), "target_url", "")), target_domain) }}' }),
        st("set", { name: "kw_max_clicks", value: '{{ int(trim(get(get(kw_meta, lower(trim(keyword)), {}), "max_clicks", ""))) if regex_test("^[0-9]+$", trim(get(get(kw_meta, lower(trim(keyword)), {}), "max_clicks", ""))) else int(max_clicks_per_keyword) }}' }),
        st("set", { name: "kw_engine_pref", value: '{{ lower(trim(get(get(kw_meta, lower(trim(keyword)), {}), "engine", ""))) }}' }),
        ...(spec.engine_stickiness === "session"
          ? [st("set", { name: "engine", value: "{{ session_engine }}" })]
          : [pickEngineStep(spec, "engine")]),
        ...(spec.search_engine === "all"
          ? [
              ifStep(expr('contains(["google", "bing", "duckduckgo", "yahoo", "brave"], kw_engine_pref)'), [
                st("set", { name: "engine", value: "{{ kw_engine_pref }}" }),
              ]),
            ]
          : spec.search_engine === "both"
            ? [
                ifStep(expr('contains(["google", "bing"], kw_engine_pref)'), [
                  st("set", { name: "engine", value: "{{ kw_engine_pref }}" }),
                ]),
              ]
            : []),
        st("run_block", { block: "wait_for_active_hours" }),
        st("run_block", { block: "check_click_cap" }),
        st("log", { message: 'Keyword {{ kw_index + 1 }}/{{ len(kw_list) }} (round {{ round_num + 1 }}): "{{ keyword }}" -> {{ kw_target_domain }} on {{ engine }}' }),
        ifStep(
          expr('lower(trim(proxy_mode)) != "keep" and lower(trim(proxy_mode)) != "direct" and ((rotate_on_start and round_num == 0 and kw_index == 0) or (rotate_per_keyword and kw_index > 0) or (rotate_per_keyword and round_num > 0 and kw_index == 0 and not after_run_proxy))'),
          [
            st("run_block", { block: "rotate_proxy", args: { reason: "keyword" }, into: { ok: "proxy_ok" } }),
            ifStep(expr('not proxy_ok and lower(trim(proxy_fail_policy)) == "skip_keyword"'), [
              st("set", { name: "done_keyword", value: "{{ true }}" }),
              st("log", { message: 'Skipping "{{ keyword }}" because proxy rotation failed under policy=skip_keyword.', level: "warn" }),
            ]),
          ],
        ),
        st("loop", { mode: "times", count: "{{ int(max_retries) + 1 }}", index: "attempt_num" }, [
          {
            k: "body",
            steps: [
              ifStep(isTrue("done_keyword"), [st("break")]),
              // Exponential backoff with jitter between retries (no ** operator: runner/flow.py supports + - * / // %)
              ifStep(expr("attempt_num > 0 and int(backoff_base_sec) > 0"), [
                st("set", { name: "backoff_sec", value: "{{ min(300, int(backoff_base_sec) * get([1, 2, 4, 8, 16, 32, 64], min(6, max(0, attempt_num - 1)), 64) + random_int(0, 5)) }}" }),
                st("log", { message: "Backing off {{ backoff_sec }}s before retry {{ attempt_num + 1 }}…" }),
                st("wait", { seconds: "{{ backoff_sec }}" }),
              ]),
              tryStep([
                st("close_tab", { which: "others" }),
                st("if", {}, engineBranches),
                st("run_block", { block: "check_and_solve_bot_check", into: { blocked: "blocked" } }),
                ifStep(isTrue("blocked"), [
                  st("set", { name: "result_status", value: "captcha_blocked" }),
                  st("set", { name: "result_notes", value: "Blocked on SERP after search" }),
                  ifStep(expr("attempt_num < int(max_retries)"), [
                    st("run_block", { block: "rotate_proxy", args: { reason: "captcha" }, into: { ok: "proxy_ok" } }),
                    ifStep(expr('not proxy_ok and lower(trim(proxy_fail_policy)) == "skip_keyword"'), [
                      st("set", { name: "done_keyword", value: "{{ true }}" }),
                      st("break"),
                    ]),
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
                        args: { domain: "{{ kw_target_domain }}", path: "", engine: "{{ engine }}", pick: "{{ result_pick }}", features: "{{ serp_features }}" },
                        into: "serp_match",
                      }),
                      ifStep(
                        expr('get(serp_match, "found", false)'),
                        [
                          st("log", {
                            message: 'Matched "{{ kw_target_domain }}" on {{ engine }} page {{ page_num + 1 }} (rank={{ get(serp_match, "organic_rank", 0) }}, feat={{ get(serp_match, "serp_feature", "organic") }}): {{ get(serp_match, "url", "") }}',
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
                    st("run_block", { block: "rotate_proxy", args: { reason: "captcha" }, into: { ok: "proxy_ok" } }),
                    ifStep(expr('not proxy_ok and lower(trim(proxy_fail_policy)) == "skip_keyword"'), [
                      st("set", { name: "done_keyword", value: "{{ true }}" }),
                      st("break"),
                    ]),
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
                  st("set", { name: "result_status", value: '{{ "clicked" if click_method == "human" else "clicked_" + click_method }}' }),
                  st("set", { name: "result_notes", value: "{{ result_notes }} | browse interrupted: {{ err.message }}" }),
                  st("set", { name: "done_keyword", value: "{{ true }}" }),
                  st("log", { message: "Clicked target for '{{ keyword }}' on {{ engine }}, then browse stopped early: {{ err.message }}", level: "warn" }),
                ], [
                  st("set", { name: "result_status", value: "error" }),
                  st("set", { name: "result_notes", value: "{{ err.message }}" }),
                  st("log", { message: "Attempt {{ attempt_num + 1 }} failed for '{{ keyword }}' on {{ engine }}: {{ err.message }}", level: "warn" }),
                  ifStep(expr("attempt_num < int(max_retries)"), [
                    st("run_block", { block: "rotate_proxy", args: { reason: "error" }, into: { ok: "proxy_ok" } }),
                    ifStep(expr('not proxy_ok and lower(trim(proxy_fail_policy)) == "skip_keyword"'), [
                      st("set", { name: "done_keyword", value: "{{ true }}" }),
                    ]),
                  ]),
                ]),
              ]),
            ],
          },
        ]),
        st("set", { name: "kw_duration_ms", value: "{{ max(0, (timestamp() * 1000) - kw_started_ms) }}" }),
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
      ];
  const processKeywordBlock = st("define", { name: "process_keyword", inputs: "" }, [
    { k: "body", steps: keywordSteps },
  ]);

  const localLoop = st("loop", { mode: "each", list: "{{ kw_list }}", as: "keyword", index: "kw_index" }, [
    { k: "body", steps: [st("run_block", { block: "process_keyword" })] },
  ]);

  const sharedQueueOrLocalLoop: Step = spec.use_shared_queue
    ? st("if", {}, [
        {
          k: "then",
          cond: isTrue("use_shared_queue"),
          steps: [
            // Each (flow_id, run_id, round_num) gets an isolated queue scope inside Masq so tomorrow's run
            // never sees yesterday's drained `done` rows and parallel profiles never double-reset a round.
            st("search_db", { op: "queue_seed", round: "{{ round_num }}", keywords: "{{ kw_list }}", into: "q_seed_res" }),
            st("set", { name: "q_active", value: '{{ get(q_seed_res, "available", false) }}' }),
            ifStep(
              isTrue("q_active"),
              [
                st("log", { message: 'Shared SQLite queue ready for round {{ round_num + 1 }} (total={{ get(q_seed_res, "total", 0) }}, pending={{ get(q_seed_res, "pending", 0) }}).' }),
                st("loop", { mode: "while", cond: expr("true"), max: 1000, index: "kw_index" }, [
                  {
                    k: "body",
                    steps: [
                      st("search_db", { op: "queue_claim", round: "{{ round_num }}", owner: "{{ profile.id }}", lease_sec: 600, into: "q_claim" }),
                      ifStep(expr('not get(q_claim, "claimed", false)'), [
                        st("log", { message: "Shared keyword queue drained for round {{ round_num + 1 }}." }),
                        st("break"),
                      ]),
                      st("set", { name: "keyword", value: '{{ get(q_claim, "keyword", "") }}' }),
                      st("run_block", { block: "process_keyword" }),
                      ifStep(
                        expr('result_status != "proxy_failed" and result_status != "error"'),
                        [st("search_db", { op: "queue_complete", round: "{{ round_num }}", keyword: "{{ keyword }}", done: true })],
                        [st("search_db", { op: "queue_complete", round: "{{ round_num }}", keyword: "{{ keyword }}", done: false })],
                      ),
                    ],
                  },
                ]),
              ],
              [localLoop],
            ),
          ],
        },
        { k: "else", steps: [localLoop] },
      ])
    : localLoop;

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
    // Log campaign finished *before* final clear_data(reopen: false) raises Stopped.
    afterRunActions.push(
      ifStep(
        isTrue("is_last_round"),
        [
          st("run_block", { block: "send_alerts", args: { alert_event: "campaign_finished", alert_message: "Finished campaign for {{ clean_domain }}." } }),
          st("log", { message: "Finished Search Traffic campaign for '{{ clean_domain }}' (run {{ run_id }})." }),
          st("clear_data", { categories: clearCats, reopen: false, into: "removed_items" }),
        ],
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
    // Re-sync live keyword feed between rounds (round_num > 0) so long campaigns pick up newly added keywords.
    ifStep(expr('round_num > 0 and trim(keyword_sync_url) != ""'), [
      st("run_block", { block: "sync_keywords_url" }),
      st("set", { name: "all_kw_list", value: "{{ kw_list }}" }),
    ]),
    pickEngineStep(spec, "session_engine"),
    ifStep(isTrue("shuffle_keywords"), [st("set", { name: "kw_list", value: "{{ shuffle(kw_list) }}" })]),
    ifStep(expr("int(max_keywords) > 0 and len(kw_list) > int(max_keywords)"), [
      st("set", { name: "kw_list", value: "{{ slice(kw_list, 0, int(max_keywords)) }}" }),
    ]),
    st("log", { message: "Round {{ round_num + 1 }}{{ \"/\" + text(int(loop_runs)) if int(loop_runs) > 0 else \" (loop)\" }}: {{ len(kw_list) }} keyword(s) for '{{ clean_domain }}' (engine={{ session_engine }})." }),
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
    sharedQueueOrLocalLoop,
    ...(hasAfterRun
      ? [ifStep(expr("not is_last_round or clear_after_final"), afterRunActions)]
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
    sendAlertsBlock,
    rotateProxyBlock,
    detectBotBlock,
    checkSolveBlock,
    logResultBlock,
    waitActiveHoursBlock,
    checkClickCapBlock,
    loadNaturalQueriesBlock,
    syncKeywordsUrlBlock,
    visitOtherSitesBlock,
    naturalSearchBlock,
    processKeywordBlock,
    st("set", { name: "run_id", value: "{{ uuid() }}" }),
    st("set", {
      name: "clean_domain",
      value: '{{ regex_replace(":\\\\d+$", regex_replace("^www\\\\.", lower(split(regex_replace("^[a-z][a-z0-9+.-]*://", trim(target_domain), ""), "/")[0]), ""), "") }}',
    }),
    ifStep({ rows: [{ left: "{{ clean_domain }}", op: "empty" }] }, [
      st("stop", { status: "failure", message: "Set target_domain to the website domain (for example: example.com)." }),
    ]),
    // Pre-compute log, click-cap ledger, and proxy cooldown paths before the first keyword runs
    st("set", {
      name: "effective_csv_path",
      value: '{{ (regex_replace("\\\\.(?:[Cc][Ss][Vv]|[Jj][Ss][Oo][Nn][Ll]?)$", trim(log_csv_path), "") + (("-" + profile.id) if csv_per_profile else "") + ".csv") if trim(log_csv_path) != "" else "" }}',
    }),
    st("set", {
      name: "ledger_path",
      value: '{{ (regex_replace("\\\\.(?:[Cc][Ss][Vv]|[Jj][Ss][Oo][Nn][Ll]?)$", trim(log_csv_path), "") + "-ledger.jsonl") if trim(log_csv_path) != "" else "~/Downloads/search-traffic-ledger.jsonl" }}',
    }),
    st("set", {
      name: "cooldown_path",
      value: '{{ (regex_replace("\\\\.(?:[Cc][Ss][Vv]|[Jj][Ss][Oo][Nn][Ll]?)$", trim(log_csv_path), "") + "-proxy-cooldown.jsonl") if trim(log_csv_path) != "" else "~/Downloads/search-traffic-proxy-cooldown.jsonl" }}',
    }),
    st("set", { name: "kw_list", value: "{{ [] }}" }),
    loadKeywordsStep,
    st("run_block", { block: "sync_keywords_url" }),
    ifStep({ rows: [{ left: "{{ len(kw_list) }}", op: "eq", right: "0" }] }, [
      st("stop", { status: "failure", message: "No keywords were loaded. Check your keyword list, file, or sync URL." }),
    ]),
    st("run_block", { block: "load_natural_queries" }),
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
    st("log", { message: "Starting Search Traffic campaign (run {{ run_id }}) for '{{ clean_domain }}' ({{ len(all_kw_list) }} keyword(s), {{ search_engine }}, {{ action_mode }}, click={{ click_policy }}, proxy={{ proxy_mode }}, loops={{ loop_runs }})." }),
    st("run_block", { block: "send_alerts", args: { alert_event: "campaign_start", alert_message: "Started campaign with {{ len(all_kw_list) }} keyword(s)." } }),
    outerLoop,
    st("run_block", { block: "send_alerts", args: { alert_event: "campaign_finished", alert_message: "Finished campaign for {{ clean_domain }}." } }),
    st("log", { message: "Finished Search Traffic campaign for '{{ clean_domain }}' (run {{ run_id }})." }),
  ];
}

const INPUT_VARS = [
  "target_domain", "result_pick", "keywords", "keywords_file", "keyword_sync_url",
  "search_engine", "engine_stickiness", "engine_google_pct", "localize_engine",
  "action_mode", "click_policy", "verify_referrer", "serp_features",
  "max_pages", "max_keywords", "max_clicks_per_keyword", "daily_click_budget", "ramp_daily_pct", "use_shared_queue", "shuffle_keywords",
  "browse_seconds", "target_scroll_pct", "target_internal_pages", "keyword_pause",
  "other_sites_count", "other_sites_mode", "other_sites_seconds",
  "warmup_before_search", "warmup_seconds", "mix_natural_queries", "natural_queries_file",
  "read_before_click", "vary_browse_style", "allow_serp_bar_reuse",
  "proxy_mode", "proxy_country", "proxy_unused", "proxy_working", "proxy_fail_policy",
  "verify_ip_change", "proxy_cooldown_min",
  "rotate_per_keyword", "rotate_on_start", "rotate_fingerprint", "clear_on_seed_rotate",
  "max_retries", "backoff_base_sec", "breaker_max_blocks",
  "log_csv_path", "log_format", "csv_per_profile", "screenshot_on_issue",
  "notify_telegram", "webhook_url", "active_hours",
  "loop_runs", "loop_pause", "after_run_proxy", "after_run_seed", "after_run_clear", "clear_after_final",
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
