// Pure logic for the Search Traffic AI Advisor ("Ask AI"): builds prompts and JSON schema, resolves ANY AI
// configured in Settings → AI (Claude API, OpenAI/Gemini/Grok/DeepSeek/Mistral/Groq/OpenRouter/Custom APIs,
// local Ollama/LM Studio models, backup chains, and Claude chat via MCP), strictly validates/clamps returned
// SearchBoostSpec patches, and formats before→after diffs. No screens and no network calls live here.
import { aiChoices, isLocalConnection, providerShortName, type AiChoice } from "./aiConnections.ts";
import { type JSONObject } from "./json.ts";
import { isValidActiveHours, isValidDomain, normalizeTargetPattern, type ClickPolicy, type EngineStickiness, type LogFormat, type OtherSitesMode, type ProxyFailPolicy, type ProxyRotationMode, type ResultPickMode, type SearchActionMode, type SearchBoostSpec, type SearchEngineMode, type SerpFeature } from "./searchBoost.ts";
import type { AppSettings, ClearCategory } from "./models.ts";

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function asNum(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v);
  return Number.NaN;
}

export interface AdvisorTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AdvisorQuestion {
  id: string;
  question: string;
  options: string[];
  why?: string;
}

export type AdvisorReply =
  | {
      mode: "questions";
      summary: string;
      questions: AdvisorQuestion[];
      rationale: string[];
      warnings: string[];
    }
  | {
      mode: "configure";
      summary: string;
      campaign_name?: string;
      patch: Partial<SearchBoostSpec>;
      rationale: string[];
      warnings: string[];
    };

export interface AdvisorDiffRow {
  field: keyof SearchBoostSpec | "campaign_name";
  label: string;
  from: string;
  to: string;
}

export interface ResolvedAdvisorEngine {
  /** Choice key shown in the dropdown. */
  choice: string;
  /** Human-readable name (e.g. "Claude", "Ollama", "Claude chat (MCP)"). */
  label: string;
  /** True when the user should complete this turn via MCP (Claude Desktop / external MCP client). */
  isMcp: boolean;
  /** True when only local models on this computer are allowed (never falls back to online APIs). */
  isLocal: boolean;
  /** Ordered connection IDs to pass to `api.aiAsk({ connection_ids })`. */
  connectionIds: string[];
  /** Plain-English problem if nothing usable is configured in Settings → AI. */
  missingReason?: string;
}

const VALID_ENGINES: SearchEngineMode[] = ["both", "google", "bing", "duckduckgo", "yahoo", "brave", "all"];
const VALID_STICKINESS: EngineStickiness[] = ["session", "per_keyword"];
const VALID_ACTION_MODES: SearchActionMode[] = ["click_and_browse", "impression_only"];
const VALID_CLICK_POLICIES: ClickPolicy[] = ["strict_human", "allow_js_fallback", "allow_direct_fallback"];
const VALID_RESULT_PICKS: ResultPickMode[] = ["random", "first"];
const VALID_OTHER_MODES: OtherSitesMode[] = ["before_target", "random", "only_if_missing"];
const VALID_PROXY_MODES: ProxyRotationMode[] = ["pool", "ip", "keep", "direct"];
const VALID_PROXY_FAIL_POLICIES: ProxyFailPolicy[] = ["pause_and_alert", "stop", "skip_keyword", "allow_fallback"];
const VALID_LOG_FORMATS: LogFormat[] = ["csv", "jsonl", "both"];
const VALID_SERP_FEATURES: SerpFeature[] = ["organic", "featured_snippet", "ai_overview", "sitelink", "video", "news", "local_pack"];
const VALID_CLEAR_CATEGORIES: ClearCategory[] = ["cache", "cookies", "history", "session", "passwords", "everything"];

export const SEARCH_ADVISOR_SCHEMA: JSONObject = {
  type: "object",
  additionalProperties: false,
  required: ["mode", "summary"],
  properties: {
    mode: {
      type: "string",
      enum: ["questions", "configure"],
      description: "Use 'questions' to ask 1-4 concise follow-up questions before configuring, or 'configure' once you have enough requirements (or when asked to configure now).",
    },
    summary: {
      type: "string",
      description: "Short plain-English message explaining what you need next or why these settings fit the user's goal.",
    },
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "question", "options"],
        properties: {
          id: { type: "string" },
          question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          why: { type: "string" },
        },
      },
    },
    campaign_name: { type: "string" },
    patch: {
      type: "object",
      additionalProperties: false,
      properties: {
        target_domain: { type: "string" },
        result_pick: { type: "string", enum: VALID_RESULT_PICKS },
        keyword_source: { type: "string", enum: ["inline", "file"] },
        keywords: { type: "string" },
        keywords_file: { type: "string" },
        keyword_sync_url: { type: "string" },
        search_engine: { type: "string", enum: VALID_ENGINES },
        engine_stickiness: { type: "string", enum: VALID_STICKINESS },
        engine_google_pct: { type: "integer", minimum: 0, maximum: 100 },
        localize_engine: { type: "boolean" },
        action_mode: { type: "string", enum: VALID_ACTION_MODES },
        click_policy: { type: "string", enum: VALID_CLICK_POLICIES },
        verify_referrer: { type: "boolean" },
        serp_features: { type: "array", items: { type: "string", enum: VALID_SERP_FEATURES } },
        max_pages: { type: "integer", minimum: 1, maximum: 20 },
        max_keywords: { type: "integer", minimum: 0, maximum: 500 },
        max_clicks_per_keyword: { type: "integer", minimum: 0, maximum: 1000 },
        daily_click_budget: { type: "integer", minimum: 0, maximum: 10000 },
        ramp_daily_pct: { type: "integer", minimum: 0, maximum: 100 },
        use_shared_queue: { type: "boolean" },
        shuffle_keywords: { type: "boolean" },
        browse_seconds: { type: "string" },
        target_scroll_pct: { type: "string" },
        target_internal_pages: { type: "string" },
        keyword_pause: { type: "string" },
        other_sites_count: { type: "integer", minimum: 0, maximum: 10 },
        other_sites_mode: { type: "string", enum: VALID_OTHER_MODES },
        other_sites_seconds: { type: "string" },
        warmup_before_search: { type: "boolean" },
        warmup_seconds: { type: "string" },
        mix_natural_queries: { type: "boolean" },
        read_before_click: { type: "boolean" },
        vary_browse_style: { type: "boolean" },
        allow_serp_bar_reuse: { type: "boolean" },
        proxy_mode: { type: "string", enum: VALID_PROXY_MODES },
        proxy_country: { type: "string" },
        proxy_unused: { type: "boolean" },
        proxy_working: { type: "boolean" },
        proxy_fail_policy: { type: "string", enum: VALID_PROXY_FAIL_POLICIES },
        verify_ip_change: { type: "boolean" },
        proxy_cooldown_min: { type: "integer", minimum: 0, maximum: 1440 },
        rotate_per_keyword: { type: "boolean" },
        rotate_on_start: { type: "boolean" },
        rotate_fingerprint: { type: "boolean" },
        clear_on_seed_rotate: { type: "boolean" },
        max_retries: { type: "integer", minimum: 0, maximum: 10 },
        backoff_base_sec: { type: "integer", minimum: 5, maximum: 300 },
        breaker_max_blocks: { type: "integer", minimum: 1, maximum: 50 },
        log_format: { type: "string", enum: VALID_LOG_FORMATS },
        csv_per_profile: { type: "boolean" },
        screenshot_on_issue: { type: "boolean" },
        notify_telegram: { type: "boolean" },
        active_hours: { type: "string" },
        loop_runs: { type: "integer", minimum: 0, maximum: 100 },
        loop_pause: { type: "string" },
        after_run_proxy: { type: "boolean" },
        after_run_seed: { type: "boolean" },
        after_run_clear: { type: "array", items: { type: "string", enum: VALID_CLEAR_CATEGORIES } },
        clear_after_final: { type: "boolean" },
      },
    },
    rationale: { type: "array", items: { type: "string" } },
    warnings: { type: "array", items: { type: "string" } },
  },
};

export const SEARCH_ADVISOR_SYSTEM = `You are Masq's Search Traffic Configuration Advisor.
Your job is to interview the user briefly, understand their exact goal, domain age, keywords, proxy setup, scale (number of profiles), region, risk tolerance, and reporting needs, and then configure the safest, highest-quality Search Traffic v2 settings on their behalf.

STRICT OUTPUT RULES:
- Return ONLY a single valid JSON object matching the provided schema (no markdown outside JSON if your model supports JSON mode).
- Use mode="questions" when important details are missing (for example: goal/mode, target domain or region, proxy type/rotation, domain maturity, number of parallel profiles, or daily volume). Ask 2-4 crisp, non-repetitive follow-up questions, each with 2-4 practical quick-pick options.
- Use mode="configure" once you have enough context to pick strong settings, OR whenever the user asks you to configure now / skip questions.
- Only include keys in "patch" that you intentionally set or change for the campaign.
- NEVER invent fake domains, fake file paths, fake webhook URLs, or fake remote sync URLs. Only set target_domain if the user gave one. Only set keywords if the user gave keywords or explicitly asked for sample keywords.

SAFETY & STEALTH PRINCIPLES:
- Always default click_policy to "strict_human" (real Fitts's-law pointer clicks only). Never recommend "allow_direct_fallback" unless the user explicitly asks for raw non-stealth visits.
- For brand-new or unranked domains: prefer action_mode="impression_only", max_pages=4-5, warmup_before_search=true, mix_natural_queries=true, low daily volume, and ramp_daily_pct=20-35.
- For established domains seeking organic CTR: use action_mode="click_and_browse", click_policy="strict_human", browse_seconds="45-90" or "60-120", target_scroll_pct="50-90", target_internal_pages="1-2", other_sites_count=1 (other_sites_mode="before_target"), read_before_click=true, vary_browse_style=true, mix_natural_queries=true, verify_referrer=true.
- For multi-profile parallel campaigns: set use_shared_queue=true, shuffle_keywords=true, realistic daily_click_budget + ramp_daily_pct, max_clicks_per_keyword (e.g. 2-5), log_format="both", proxy_cooldown_min=30-60, breaker_max_blocks=4-5, backoff_base_sec=15-30.
- For mobile 4G/5G rotating proxies: proxy_mode="ip", rotate_per_keyword=true, rotate_on_start=true, verify_ip_change=true, rotate_fingerprint=true, clear_on_seed_rotate=true, proxy_fail_policy="pause_and_alert".
- For regional/local SEO: localize_engine=true, set proxy_country (2-letter ISO code like US, IN, GB, DE, CA, AU, FR, ES, IT, NL, BR, MX, JP, SG, AE), include serp_features=["organic","local_pack","featured_snippet"], and set active_hours="08:00-21:00" or "09:00-20:00".
- Supported localized country codes: US, CA, MX, BR, GB, UK, DE, FR, ES, IT, NL, AE, IN, SG, JP, AU.
- Range strings use "min-max" format (e.g. "45-90", "1-3", "55-90"). active_hours uses 24h "HH:MM-HH:MM" (overnight like "22:00-06:00" is valid).
- Remind the user in warnings to keep browser windows visible (never minimized or headless) and match proxy country with timezone/locale/DNS/WebRTC via Check Profile.`;

/** Dropdown choices matching ALL AI options configured in Settings → AI. */
export function advisorAiChoices(s: Pick<AppSettings, "claude_api_key" | "ai_connections"> | undefined): AiChoice[] {
  const named = s
    ? aiChoices(s)
        .filter((c) => c.id === "claude" ? s.claude_api_key.trim() !== "" : s.ai_connections.some((x) => x.id === c.id && x.model.trim() !== ""))
        .map((c) => {
          if (c.id === "claude") return { id: "claude", label: "Claude (online)" };
          const conn = s.ai_connections.find((x) => x.id === c.id);
          const where = conn && isLocalConnection(conn) ? "this computer" : "online";
          return { id: c.id, label: `${conn?.name.trim() || providerShortName(conn?.provider ?? "")} (${where})` };
        })
    : [];
  return [
    { id: "", label: "As in Settings → AI" },
    { id: "chat", label: "Claude chat (MCP)" },
    { id: "local", label: "On this computer (local)" },
    { id: "online", label: "Online (API)" },
    ...named,
  ];
}

function usableIds(s: Pick<AppSettings, "claude_api_key" | "ai_connections">): { id: string; label: string; local: boolean }[] {
  const out: { id: string; label: string; local: boolean }[] = [];
  if (s.claude_api_key.trim() !== "") out.push({ id: "claude", label: "Claude", local: false });
  for (const c of s.ai_connections) {
    if (c.model.trim() === "") continue;
    out.push({ id: c.id, label: c.name.trim() || providerShortName(c.provider), local: isLocalConnection(c) });
  }
  return out;
}

/** Resolves any Settings → AI choice (`""`, `"chat"`, `"local"`, `"online"`, `"claude"`, or connection id).
 *  Preserves Masq's strict local privacy rule: local choices never fall back to online APIs. */
export function resolveAdvisorEngine(
  s: Pick<AppSettings, "claude_api_key" | "ai_connections" | "ai_jobs" | "ai_backup"> | undefined,
  choice = "",
): ResolvedAdvisorEngine {
  if (!s) {
    return { choice, label: "AI from Settings → AI", isMcp: false, isLocal: false, connectionIds: [], missingReason: "Settings haven't finished loading yet." };
  }
  const all = usableIds(s);
  const byId = new Map(all.map((x) => [x.id, x]));
  const backupIds = (s.ai_backup ?? []).filter((id) => byId.has(id));

  if (choice === "chat") {
    return { choice, label: "Claude chat (MCP)", isMcp: true, isLocal: false, connectionIds: [] };
  }

  if (choice === "") {
    const preferred = s.ai_jobs.flow || s.ai_jobs.ask || "";
    if (preferred === "chat") {
      return { choice: "", label: "Claude chat (MCP)", isMcp: true, isLocal: false, connectionIds: [] };
    }
    const first = preferred && byId.has(preferred) ? preferred : all[0]?.id;
    if (!first) {
      return { choice: "", label: "As in Settings → AI", isMcp: false, isLocal: false, connectionIds: [], missingReason: "Add Claude, an API connection, or a local model (Ollama / LM Studio) in Settings → AI — or switch to Claude chat (MCP)." };
    }
    const firstInfo = byId.get(first)!;
    const chain = [first, ...backupIds.filter((id) => id !== first && (!firstInfo.local || byId.get(id)?.local))];
    return { choice: "", label: firstInfo.label, isMcp: false, isLocal: firstInfo.local, connectionIds: chain };
  }

  if (choice === "local") {
    const locals = all.filter((x) => x.local).map((x) => x.id);
    if (locals.length === 0) {
      return { choice, label: "On this computer (local)", isMcp: false, isLocal: true, connectionIds: [], missingReason: "No local model (Ollama or LM Studio) with a chosen model is configured in Settings → AI." };
    }
    const ordered = [...backupIds.filter((id) => locals.includes(id)), ...locals.filter((id) => !backupIds.includes(id))];
    return { choice, label: byId.get(ordered[0])?.label ?? "Local AI", isMcp: false, isLocal: true, connectionIds: ordered };
  }

  if (choice === "online") {
    const onlines = all.filter((x) => !x.local).map((x) => x.id);
    if (onlines.length === 0) {
      return { choice, label: "Online (API)", isMcp: false, isLocal: false, connectionIds: [], missingReason: "No online AI API (Claude, OpenAI, Gemini, etc.) is configured in Settings → AI." };
    }
    const ordered = [...backupIds.filter((id) => onlines.includes(id)), ...onlines.filter((id) => !backupIds.includes(id))];
    return { choice, label: byId.get(ordered[0])?.label ?? "Online AI", isMcp: false, isLocal: false, connectionIds: ordered };
  }

  const picked = byId.get(choice);
  if (!picked) {
    return { choice, label: "Removed AI", isMcp: false, isLocal: false, connectionIds: [], missingReason: "That AI isn't configured in Settings → AI anymore. Choose another one." };
  }
  const chain = [picked.id, ...backupIds.filter((id) => id !== picked.id && (!picked.local || byId.get(id)?.local))];
  return { choice, label: picked.label, isMcp: false, isLocal: picked.local, connectionIds: chain };
}

function clampInt(v: unknown, min: number, max: number): number | undefined {
  const n = asNum(v);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function cleanRange(v: unknown, maxVal: number, minFloor = 0): string | undefined {
  const s = asStr(v).trim().replace(/\s+/g, "");
  const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(s);
  if (!m) return undefined;
  const a = Math.max(minFloor, Math.min(maxVal, Number(m[1])));
  if (m[2] === undefined) return String(a);
  const b = Math.max(minFloor, Math.min(maxVal, Number(m[2])));
  return a <= b ? `${a}-${b}` : `${b}-${a}`;
}

function pickEnum<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  const s = asStr(v).trim().toLowerCase();
  if (!s) return undefined;
  return allowed.find((a) => a.toLowerCase() === s);
}

/** Validates, type-checks, and clamps an AI-proposed partial SearchBoostSpec patch. Unknown keys are dropped. */
export function sanitizeSearchBoostPatch(raw: unknown): Partial<SearchBoostSpec> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const p: Partial<SearchBoostSpec> = {};

  if (typeof o.target_domain === "string" && o.target_domain.trim()) {
    const norm = normalizeTargetPattern(o.target_domain);
    if (norm.display && isValidDomain(norm.display)) p.target_domain = norm.display;
  }
  const rp = pickEnum(o.result_pick, VALID_RESULT_PICKS);
  if (rp) p.result_pick = rp;
  const ks = pickEnum(o.keyword_source, ["inline", "file"] as const);
  if (ks) p.keyword_source = ks;
  if (typeof o.keywords === "string" && o.keywords.trim()) p.keywords = o.keywords.trim();
  if (typeof o.keywords_file === "string" && o.keywords_file.trim()) p.keywords_file = o.keywords_file.trim();
  if (typeof o.keyword_sync_url === "string" && /^https?:\/\/[^\s/]+/i.test(o.keyword_sync_url.trim())) {
    p.keyword_sync_url = o.keyword_sync_url.trim();
  }
  const eng = pickEnum(o.search_engine, VALID_ENGINES);
  if (eng) p.search_engine = eng;
  const stick = pickEnum(o.engine_stickiness, VALID_STICKINESS);
  if (stick) p.engine_stickiness = stick;
  const gpct = clampInt(o.engine_google_pct, 0, 100);
  if (gpct !== undefined) p.engine_google_pct = gpct;
  if (typeof o.localize_engine === "boolean") p.localize_engine = o.localize_engine;
  const am = pickEnum(o.action_mode, VALID_ACTION_MODES);
  if (am) p.action_mode = am;
  const cp = pickEnum(o.click_policy, VALID_CLICK_POLICIES);
  if (cp) p.click_policy = cp;
  if (typeof o.verify_referrer === "boolean") p.verify_referrer = o.verify_referrer;
  if (Array.isArray(o.serp_features)) {
    const feats = Array.from(new Set(o.serp_features.map((x) => pickEnum(x, VALID_SERP_FEATURES)).filter((x): x is SerpFeature => x !== undefined)));
    if (feats.length > 0) p.serp_features = feats;
  }

  const mp = clampInt(o.max_pages, 1, 20);
  if (mp !== undefined) p.max_pages = mp;
  const mk = clampInt(o.max_keywords, 0, 500);
  if (mk !== undefined) p.max_keywords = mk;
  const mcpk = clampInt(o.max_clicks_per_keyword, 0, 1000);
  if (mcpk !== undefined) p.max_clicks_per_keyword = mcpk;
  const dcb = clampInt(o.daily_click_budget, 0, 10000);
  if (dcb !== undefined) p.daily_click_budget = dcb;
  const rdp = clampInt(o.ramp_daily_pct, 0, 100);
  if (rdp !== undefined) p.ramp_daily_pct = rdp;
  if (typeof o.use_shared_queue === "boolean") p.use_shared_queue = o.use_shared_queue;
  if (typeof o.shuffle_keywords === "boolean") p.shuffle_keywords = o.shuffle_keywords;

  const bs = cleanRange(o.browse_seconds, 600, 0);
  if (bs) p.browse_seconds = bs;
  const tsp = cleanRange(o.target_scroll_pct, 100, 10);
  if (tsp) p.target_scroll_pct = tsp;
  const tip = cleanRange(o.target_internal_pages, 10, 0);
  if (tip) p.target_internal_pages = tip;
  const kp = cleanRange(o.keyword_pause, 600, 0);
  if (kp) p.keyword_pause = kp;
  const osc = clampInt(o.other_sites_count, 0, 10);
  if (osc !== undefined) p.other_sites_count = osc;
  const osm = pickEnum(o.other_sites_mode, VALID_OTHER_MODES);
  if (osm) p.other_sites_mode = osm;
  const oss = cleanRange(o.other_sites_seconds, 300, 0);
  if (oss) p.other_sites_seconds = oss;
  if (typeof o.warmup_before_search === "boolean") p.warmup_before_search = o.warmup_before_search;
  const ws = cleanRange(o.warmup_seconds, 300, 0);
  if (ws) p.warmup_seconds = ws;
  if (typeof o.mix_natural_queries === "boolean") p.mix_natural_queries = o.mix_natural_queries;
  if (typeof o.natural_queries_file === "string" && o.natural_queries_file.trim()) p.natural_queries_file = o.natural_queries_file.trim();
  if (typeof o.read_before_click === "boolean") p.read_before_click = o.read_before_click;
  if (typeof o.vary_browse_style === "boolean") p.vary_browse_style = o.vary_browse_style;
  if (typeof o.allow_serp_bar_reuse === "boolean") p.allow_serp_bar_reuse = o.allow_serp_bar_reuse;

  const pm = pickEnum(o.proxy_mode, VALID_PROXY_MODES);
  if (pm) p.proxy_mode = pm;
  if (typeof o.proxy_country === "string") {
    const cc = o.proxy_country.trim().toUpperCase();
    if (cc === "" || /^[A-Z]{2}$/.test(cc)) p.proxy_country = cc;
  }
  if (typeof o.proxy_unused === "boolean") p.proxy_unused = o.proxy_unused;
  if (typeof o.proxy_working === "boolean") p.proxy_working = o.proxy_working;
  const pfp = pickEnum(o.proxy_fail_policy, VALID_PROXY_FAIL_POLICIES);
  if (pfp) p.proxy_fail_policy = pfp;
  if (typeof o.verify_ip_change === "boolean") p.verify_ip_change = o.verify_ip_change;
  const pcm = clampInt(o.proxy_cooldown_min, 0, 1440);
  if (pcm !== undefined) p.proxy_cooldown_min = pcm;
  if (typeof o.rotate_per_keyword === "boolean") p.rotate_per_keyword = o.rotate_per_keyword;
  if (typeof o.rotate_on_start === "boolean") p.rotate_on_start = o.rotate_on_start;
  if (typeof o.rotate_fingerprint === "boolean") p.rotate_fingerprint = o.rotate_fingerprint;
  if (typeof o.clear_on_seed_rotate === "boolean") p.clear_on_seed_rotate = o.clear_on_seed_rotate;

  const mr = clampInt(o.max_retries, 0, 10);
  if (mr !== undefined) p.max_retries = mr;
  const bbs = clampInt(o.backoff_base_sec, 5, 300);
  if (bbs !== undefined) p.backoff_base_sec = bbs;
  const bmb = clampInt(o.breaker_max_blocks, 1, 50);
  if (bmb !== undefined) p.breaker_max_blocks = bmb;

  const lf = pickEnum(o.log_format, VALID_LOG_FORMATS);
  if (lf) p.log_format = lf;
  if (typeof o.csv_per_profile === "boolean") p.csv_per_profile = o.csv_per_profile;
  if (typeof o.screenshot_on_issue === "boolean") p.screenshot_on_issue = o.screenshot_on_issue;
  if (typeof o.notify_telegram === "boolean") p.notify_telegram = o.notify_telegram;
  if (typeof o.active_hours === "string") {
    const ah = o.active_hours.trim().replace(/\s+/g, "");
    if (ah === "" || isValidActiveHours(ah)) p.active_hours = ah;
  }

  const lr = clampInt(o.loop_runs, 0, 100);
  if (lr !== undefined) p.loop_runs = lr;
  const lp = cleanRange(o.loop_pause, 3600, 0);
  if (lp) p.loop_pause = lp;
  if (typeof o.after_run_proxy === "boolean") p.after_run_proxy = o.after_run_proxy;
  if (typeof o.after_run_seed === "boolean") p.after_run_seed = o.after_run_seed;
  if (Array.isArray(o.after_run_clear)) {
    p.after_run_clear = Array.from(new Set(o.after_run_clear.map((x) => pickEnum(x, VALID_CLEAR_CATEGORIES)).filter((x): x is ClearCategory => x !== undefined)));
  }
  if (typeof o.clear_after_final === "boolean") p.clear_after_final = o.clear_after_final;

  return p;
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1));
    }
    throw new Error("Could not find a JSON object in the AI's reply.");
  }
}

/** Parses an AI reply (from `api.aiAsk`, local model text, or pasted MCP output) into a validated `AdvisorReply`. */
export function parseAdvisorReply(rawText: string, rawValue?: unknown): AdvisorReply {
  let obj: unknown = rawValue;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    obj = extractJsonObject(rawText);
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("The AI reply wasn't a JSON object.");
  }
  const o = obj as Record<string, unknown>;
  const mode = asStr(o.mode).trim().toLowerCase();
  const summary = asStr(o.summary).trim() || (mode === "questions" ? "A few quick details before I configure the campaign:" : "Updated campaign settings based on your requirements.");
  const rationale = asArr(o.rationale).map((x) => asStr(x).trim()).filter(Boolean).slice(0, 10);
  const warnings = asArr(o.warnings).map((x) => asStr(x).trim()).filter(Boolean).slice(0, 8);

  if (mode === "questions" || (mode === "" && Array.isArray(o.questions) && o.questions.length > 0)) {
    const qs: AdvisorQuestion[] = asArr(o.questions)
      .map((item, idx) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
        const q = item as Record<string, unknown>;
        const question = asStr(q.question).trim();
        if (!question) return undefined;
        const id = asStr(q.id).trim() || `q${idx + 1}`;
        const options = asArr(q.options).map((x) => asStr(x).trim()).filter(Boolean).slice(0, 6);
        const why = asStr(q.why).trim() || undefined;
        return { id, question, options, ...(why ? { why } : {}) };
      })
      .filter((x): x is AdvisorQuestion => x !== undefined)
      .slice(0, 5);
    if (qs.length === 0) {
      throw new Error("The AI asked for follow-up questions but left the question list empty.");
    }
    return { mode: "questions", summary, questions: qs, rationale, warnings };
  }

  const patch = sanitizeSearchBoostPatch(o.patch);
  const campaign_name = asStr(o.campaign_name).trim() || undefined;
  if (Object.keys(patch).length === 0 && !campaign_name) {
    throw new Error("The AI returned no valid Search Traffic settings to apply.");
  }
  return { mode: "configure", summary, ...(campaign_name ? { campaign_name } : {}), patch, rationale, warnings };
}

const FIELD_LABELS: Partial<Record<keyof SearchBoostSpec | "campaign_name", string>> = {
  campaign_name: "Campaign name",
  target_domain: "Target domain",
  search_engine: "Search engine",
  engine_google_pct: "Google weight %",
  engine_stickiness: "Engine stickiness",
  localize_engine: "Localize engine",
  action_mode: "Action mode",
  click_policy: "Click policy",
  verify_referrer: "Verify referrer",
  serp_features: "SERP features",
  result_pick: "Result pick",
  max_pages: "Max SERP pages",
  max_keywords: "Max keywords",
  max_clicks_per_keyword: "Max clicks / keyword",
  daily_click_budget: "Daily click budget",
  ramp_daily_pct: "Daily ramp %",
  use_shared_queue: "Shared queue",
  shuffle_keywords: "Shuffle keywords",
  browse_seconds: "Browse seconds",
  target_scroll_pct: "Target scroll %",
  target_internal_pages: "Internal pages",
  keyword_pause: "Keyword pause",
  other_sites_count: "Other sites",
  other_sites_mode: "Other sites mode",
  other_sites_seconds: "Other sites seconds",
  warmup_before_search: "Warmup before search",
  warmup_seconds: "Warmup seconds",
  mix_natural_queries: "Natural queries",
  read_before_click: "Read before click",
  vary_browse_style: "Vary browse style",
  allow_serp_bar_reuse: "Reuse SERP search box",
  proxy_mode: "Proxy mode",
  proxy_country: "Proxy country",
  proxy_unused: "Unused proxies only",
  proxy_working: "Working proxies only",
  proxy_fail_policy: "Proxy fail policy",
  verify_ip_change: "Verify IP change",
  proxy_cooldown_min: "Proxy cooldown (min)",
  rotate_per_keyword: "Rotate per keyword",
  rotate_on_start: "Rotate on start",
  rotate_fingerprint: "Rotate fingerprint",
  clear_on_seed_rotate: "Clear on seed rotate",
  max_retries: "Max retries",
  backoff_base_sec: "Backoff base (sec)",
  breaker_max_blocks: "Circuit breaker blocks",
  log_format: "Log format",
  csv_per_profile: "CSV per profile",
  screenshot_on_issue: "Screenshot on issue",
  notify_telegram: "Telegram alerts",
  active_hours: "Active hours",
  loop_runs: "Rounds",
  loop_pause: "Pause between rounds",
  after_run_proxy: "Rotate proxy after run",
  after_run_seed: "Rotate seed after run",
  after_run_clear: "Clear after run",
  clear_after_final: "Clear after final round",
  keyword_source: "Keyword source",
  keywords: "Keywords",
  keywords_file: "Keywords file",
  keyword_sync_url: "Remote sync URL",
};

function fmtVal(v: unknown): string {
  if (Array.isArray(v)) return v.length === 0 ? "none" : v.join(", ");
  if (typeof v === "boolean") return v ? "on" : "off";
  if (typeof v === "string") return v === "" ? "empty" : v.length > 48 ? v.slice(0, 45) + "…" : v;
  return String(v ?? "—");
}

/** Formats every setting actually changed by `patch` for a clean before→after diff card. */
export function diffSearchBoostSpec(
  before: SearchBoostSpec,
  patch: Partial<SearchBoostSpec>,
  beforeName?: string,
  afterName?: string,
): AdvisorDiffRow[] {
  const rows: AdvisorDiffRow[] = [];
  if (afterName && afterName.trim() !== "" && afterName.trim() !== (beforeName ?? "").trim()) {
    rows.push({ field: "campaign_name", label: FIELD_LABELS.campaign_name!, from: beforeName?.trim() || "Untitled", to: afterName.trim() });
  }
  for (const key of Object.keys(patch) as (keyof SearchBoostSpec)[]) {
    const prev = before[key];
    const next = patch[key];
    if (JSON.stringify(prev) === JSON.stringify(next)) continue;
    rows.push({ field: key, label: FIELD_LABELS[key] ?? key, from: fmtVal(prev), to: fmtVal(next) });
  }
  return rows;
}

/** Builds the user prompt sent to any AI model (includes current campaign settings + Q&A transcript). */
export function buildAdvisorPrompt(
  spec: SearchBoostSpec,
  campaignName: string,
  turns: AdvisorTurn[],
  poolCount: number,
  forceConfigure = false,
): string {
  const snapshot = {
    campaign_name: campaignName,
    proxy_pool_count: poolCount,
    target_domain: spec.target_domain,
    search_engine: spec.search_engine,
    action_mode: spec.action_mode,
    click_policy: spec.click_policy,
    proxy_mode: spec.proxy_mode,
    proxy_country: spec.proxy_country,
    daily_click_budget: spec.daily_click_budget,
    ramp_daily_pct: spec.ramp_daily_pct,
    use_shared_queue: spec.use_shared_queue,
    max_pages: spec.max_pages,
    active_hours: spec.active_hours,
    serp_features: spec.serp_features,
    browse_seconds: spec.browse_seconds,
    target_internal_pages: spec.target_internal_pages,
    loop_runs: spec.loop_runs,
  };
  const lines = [
    "CURRENT CAMPAIGN SNAPSHOT:",
    JSON.stringify(snapshot, null, 2),
    "",
    "CONVERSATION SO FAR:",
  ];
  for (const t of turns) {
    lines.push(`${t.role === "user" ? "USER" : "ADVISOR"}: ${t.content}`);
  }
  lines.push("");
  if (forceConfigure) {
    lines.push('INSTRUCTION: The user asked you to configure NOW using your best judgment for anything left unspecified. Return mode="configure" with a complete, safe JSON patch.');
  } else {
    lines.push('INSTRUCTION: If key requirements are still unclear (goal, domain maturity, proxy type/country, scale/profiles, risk tolerance), return mode="questions" with 2-4 concise questions and quick-pick options. Once you have enough details, return mode="configure" with the best JSON patch.');
  }
  return lines.join("\n");
}

/** Ready-to-paste prompt for Claude chat (MCP) or any external MCP client. */
export function buildMcpPrompt(
  spec: SearchBoostSpec,
  campaignName: string,
  turns: AdvisorTurn[],
  poolCount: number,
  forceConfigure = false,
  flowId?: string,
): string {
  return [
    SEARCH_ADVISOR_SYSTEM,
    "",
    flowId
      ? `MCP OPTION: If you are connected to Masq's MCP server, you may call masq_get_search_traffic_schema first, ask follow-up questions in chat, and then call masq_save_search_campaign (flow_id: "${flowId}") — OR simply reply with the JSON object below so the user can paste it straight into Masq.`
      : `Reply ONLY with the JSON object below so the user can paste it straight into Masq.`,
    "",
    "JSON SCHEMA:",
    JSON.stringify(SEARCH_ADVISOR_SCHEMA),
    "",
    buildAdvisorPrompt(spec, campaignName, turns, poolCount, forceConfigure),
  ].join("\n");
}
