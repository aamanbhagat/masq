// Pure helpers for Search Traffic v2: RFC 4180 CSV parsing, rich keyword rows, GSC opportunity import,
// locale-aware regional engine URLs, expanded natural query library, and Search Log analytics/aggregation.

export type LogClickMethod = "human" | "js_fallback" | "direct_fallback" | "none" | "unknown";

export interface RichKeyword {
  keyword: string;
  target_url?: string;
  weight?: number;
  max_clicks?: number;
  max_impressions?: number;
  engine?: string;
  country?: string;
  lang?: string;
  tags?: string;
  enabled: boolean;
}

export interface GscOpportunity {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  score: number;
}

export interface SearchLogRow {
  run_id: string;
  timestamp: string;
  profile: string;
  engine: string;
  engine_host: string;
  country: string;
  proxy: string;
  keyword: string;
  found: boolean;
  page: number;
  organic_rank: number;
  visual_position: number;
  serp_feature: string;
  clicked: boolean;
  click_method: LogClickMethod;
  referer_ok: boolean;
  status: string;
  url: string;
  dwell_sec: number;
  attempt_num: number;
  duration_ms: number;
  notes: string;
}

export interface KeywordRankTrend {
  keyword: string;
  engine: string;
  searches: number;
  impressions: number;
  organicClicks: number;
  fallbackClicks: number;
  bestRank: number;
  latestRank: number;
  avgRank: number;
  ranks: number[];
}

export interface GroupBreakdown {
  key: string;
  searches: number;
  impressions: number;
  organicClicks: number;
  fallbackClicks: number;
  blocks: number;
  failures: number;
  blockRate: number;
  successRate: number;
}

export interface RankBuckets {
  top1: number;
  top3: number;
  top10: number;
  deep: number;
  unranked: number;
}

export interface SearchLogSummary {
  totalRows: number;
  impressions: number;
  foundCount: number;
  organicClicks: number;
  jsFallbackClicks: number;
  directFallbackClicks: number;
  clickFailures: number;
  captchaBlocks: number;
  errors: number;
  notFound: number;
  refererOkCount: number;
  organicCtr: number;
  blockRate: number;
  avgDwellSec: number;
  avgRank: number;
  rankBuckets: RankBuckets;
  keywords: KeywordRankTrend[];
  engines: GroupBreakdown[];
  proxies: GroupBreakdown[];
  features: GroupBreakdown[];
}

// MARK: RFC 4180 CSV parser

export function detectCsvDelimiter(text: string): string {
  const first = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/).find((l) => l.trim() !== "" && !l.trim().startsWith("#")) ?? "";
  if (!first) return ",";
  let inQuotes = false;
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0, "|": 0 };
  for (let i = 0; i < first.length; i++) {
    const ch = first[i];
    if (ch === '"') {
      if (inQuotes && first[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && ch in counts) {
      counts[ch]++;
    }
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ",";
}

/** Parses RFC 4180 CSV/TSV/semicolon/pipe text handling quoted commas, escaped quotes and multiline cells. */
export function parseCsvRows(input: string, delimiter?: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  if (!text.trim()) return [];
  const sep = delimiter ?? detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  const pushCell = () => {
    row.push(cell);
    cell = "";
  };
  const pushRow = () => {
    pushCell();
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.trim() === "") {
      cell = "";
      inQuotes = true;
    } else if (ch === sep) {
      pushCell();
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      pushRow();
    } else if (ch === "\n") {
      pushRow();
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) pushRow();
  return rows;
}

/** Extracts keywords from either a .txt (one per line) or a .csv/.tsv file using RFC 4180 parsing. */
export function parseKeywordsFile(path: string, contents: string): string[] {
  const lower = path.trim().toLowerCase();
  const isTabular = lower.endsWith(".csv") || lower.endsWith(".tsv");
  if (!isTabular) {
    return contents
      .replace(/^\uFEFF/, "")
      .split(/\r\n|\n|\r/)
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));
  }
  return parseRichKeywords(contents).filter((r) => r.enabled).map((r) => r.keyword);
}

const KW_HEADERS = ["keyword", "keywords", "query", "top queries", "term", "search term", "phrase"];

function truthyCell(v: string | undefined, fallback = true): boolean {
  if (v === undefined || v.trim() === "") return fallback;
  const s = v.trim().toLowerCase();
  return !["0", "false", "no", "off", "disabled"].includes(s);
}

function numCell(v: string | undefined): number | undefined {
  if (v === undefined || v.trim() === "") return undefined;
  const n = Number(v.replace(/[,%\s]/g, ""));
  return Number.isFinite(n) ? n : undefined;
}

/** Parses rich keyword rows from CSV/TSV (supports keyword, target_url, weight, max_clicks, engine, country, lang, tags, enabled). */
export function parseRichKeywords(contents: string): RichKeyword[] {
  const rows = parseCsvRows(contents);
  if (rows.length === 0) return [];
  const firstNorm = rows[0].map((c) => c.trim().toLowerCase());
  const kwIdx = KW_HEADERS.map((h) => firstNorm.indexOf(h)).find((i) => i >= 0);
  const hasHeader = kwIdx !== undefined || firstNorm.includes("target_url") || firstNorm.includes("weight") || firstNorm.includes("impressions");
  if (!hasHeader) {
    return rows
      .map((r) => (r[0] ?? "").trim())
      .filter((k) => k !== "" && !k.startsWith("#"))
      .map((keyword) => ({ keyword, enabled: true }));
  }
  const idxOf = (names: string[]) => names.map((n) => firstNorm.indexOf(n)).find((i) => i >= 0) ?? -1;
  const colKw = kwIdx ?? 0;
  const colTarget = idxOf(["target_url", "target", "url", "landing_page"]);
  const colWeight = idxOf(["weight", "priority"]);
  const colMaxClicks = idxOf(["max_clicks", "max_clicks_per_day", "click_cap"]);
  const colMaxImp = idxOf(["max_impressions", "max_impressions_per_day", "impression_cap"]);
  const colEngine = idxOf(["engine", "engine_pref", "search_engine"]);
  const colCountry = idxOf(["country", "geo"]);
  const colLang = idxOf(["lang", "language"]);
  const colTags = idxOf(["tags", "tag", "group"]);
  const colEnabled = idxOf(["enabled", "active"]);

  const out: RichKeyword[] = [];
  for (const r of rows.slice(1)) {
    const keyword = (r[colKw] ?? "").trim();
    if (!keyword || keyword.startsWith("#")) continue;
    out.push({
      keyword,
      target_url: colTarget >= 0 ? (r[colTarget] ?? "").trim() || undefined : undefined,
      weight: colWeight >= 0 ? numCell(r[colWeight]) : undefined,
      max_clicks: colMaxClicks >= 0 ? numCell(r[colMaxClicks]) : undefined,
      max_impressions: colMaxImp >= 0 ? numCell(r[colMaxImp]) : undefined,
      engine: colEngine >= 0 ? (r[colEngine] ?? "").trim().toLowerCase() || undefined : undefined,
      country: colCountry >= 0 ? (r[colCountry] ?? "").trim().toUpperCase() || undefined : undefined,
      lang: colLang >= 0 ? (r[colLang] ?? "").trim().toLowerCase() || undefined : undefined,
      tags: colTags >= 0 ? (r[colTags] ?? "").trim() || undefined : undefined,
      enabled: colEnabled >= 0 ? truthyCell(r[colEnabled], true) : true,
    });
  }
  return out;
}

/** Imports a Google Search Console Queries CSV and ranks high-impression, low-CTR keyword opportunities. */
export function importGscQueriesCsv(
  contents: string,
  opts: { minImpressions?: number; maxCtr?: number; maxPosition?: number; limit?: number } = {},
): GscOpportunity[] {
  const rows = parseCsvRows(contents);
  if (rows.length < 2) return [];
  const head = rows[0].map((c) => c.trim().toLowerCase());
  const idx = (names: string[]) => names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
  const colQ = idx(["top queries", "query", "queries", "keyword"]);
  const colClicks = idx(["clicks"]);
  const colImp = idx(["impressions"]);
  const colCtr = idx(["ctr"]);
  const colPos = idx(["position", "avg position", "average position"]);
  if (colQ < 0 || colImp < 0) return [];

  const minImp = opts.minImpressions ?? 20;
  const maxCtr = opts.maxCtr ?? 0.08;
  const maxPos = opts.maxPosition ?? 30;
  const limit = opts.limit ?? 100;

  const list: GscOpportunity[] = [];
  for (const r of rows.slice(1)) {
    const query = (r[colQ] ?? "").trim();
    if (!query) continue;
    const impressions = numCell(r[colImp]) ?? 0;
    const clicks = colClicks >= 0 ? (numCell(r[colClicks]) ?? 0) : 0;
    const rawCtr = colCtr >= 0 ? (r[colCtr] ?? "").trim() : "";
    let ctr = impressions > 0 ? clicks / impressions : 0;
    if (rawCtr) {
      const parsed = numCell(rawCtr);
      if (parsed !== undefined) ctr = rawCtr.includes("%") || parsed > 1 ? parsed / 100 : parsed;
    }
    const position = colPos >= 0 ? (numCell(r[colPos]) ?? 0) : 0;
    if (impressions < minImp) continue;
    if (ctr > maxCtr) continue;
    if (position > 0 && position > maxPos) continue;
    // Opportunity score: favor high impressions, low CTR, and striking-distance rank (positions 2–20).
    const posBoost = position >= 2 && position <= 10 ? 1.5 : position <= 20 ? 1.2 : 0.8;
    const score = Math.round(impressions * Math.max(0.05, 1 - ctr) * posBoost);
    list.push({ query, clicks, impressions, ctr, position, score });
  }
  return list.sort((a, b) => b.score - a.score).slice(0, limit);
}

// MARK: Regional engine routing & expanded natural queries

export const REGIONAL_ENGINE_URLS: Record<string, { google: string; bing: string; hl: string }> = {
  US: { google: "https://www.google.com/?gl=us&hl=en", bing: "https://www.bing.com/?cc=us", hl: "en" },
  IN: { google: "https://www.google.co.in/?gl=in&hl=en", bing: "https://www.bing.com/?cc=in", hl: "en" },
  GB: { google: "https://www.google.co.uk/?gl=gb&hl=en", bing: "https://www.bing.com/?cc=gb", hl: "en" },
  UK: { google: "https://www.google.co.uk/?gl=gb&hl=en", bing: "https://www.bing.com/?cc=gb", hl: "en" },
  CA: { google: "https://www.google.ca/?gl=ca&hl=en", bing: "https://www.bing.com/?cc=ca", hl: "en" },
  AU: { google: "https://www.google.com.au/?gl=au&hl=en", bing: "https://www.bing.com/?cc=au", hl: "en" },
  DE: { google: "https://www.google.de/?gl=de&hl=de", bing: "https://www.bing.com/?cc=de", hl: "de" },
  FR: { google: "https://www.google.fr/?gl=fr&hl=fr", bing: "https://www.bing.com/?cc=fr", hl: "fr" },
  ES: { google: "https://www.google.es/?gl=es&hl=es", bing: "https://www.bing.com/?cc=es", hl: "es" },
  IT: { google: "https://www.google.it/?gl=it&hl=it", bing: "https://www.bing.com/?cc=it", hl: "it" },
  NL: { google: "https://www.google.nl/?gl=nl&hl=nl", bing: "https://www.bing.com/?cc=nl", hl: "nl" },
  BR: { google: "https://www.google.com.br/?gl=br&hl=pt-BR", bing: "https://www.bing.com/?cc=br", hl: "pt" },
  MX: { google: "https://www.google.com.mx/?gl=mx&hl=es", bing: "https://www.bing.com/?cc=mx", hl: "es" },
  JP: { google: "https://www.google.co.jp/?gl=jp&hl=ja", bing: "https://www.bing.com/?cc=jp", hl: "ja" },
  SG: { google: "https://www.google.com.sg/?gl=sg&hl=en", bing: "https://www.bing.com/?cc=sg", hl: "en" },
  AE: { google: "https://www.google.ae/?gl=ae&hl=en", bing: "https://www.bing.com/?cc=ae", hl: "en" },
};

export const EXTRA_ENGINE_HOMES: Record<string, string> = {
  google: "https://www.google.com/",
  bing: "https://www.bing.com/",
  duckduckgo: "https://duckduckgo.com/",
  yahoo: "https://search.yahoo.com/",
  brave: "https://search.brave.com/",
};

export const COUNTRY_UTC_OFFSET_MIN: Record<string, number> = {
  US: -300,
  CA: -300,
  MX: -360,
  BR: -180,
  GB: 0,
  UK: 0,
  DE: 60,
  FR: 60,
  ES: 60,
  IT: 60,
  NL: 60,
  AE: 240,
  IN: 330,
  SG: 480,
  JP: 540,
  AU: 600,
};

export const COUNTRY_IANA_TZ: Record<string, string> = {
  US: "America/New_York",
  CA: "America/Toronto",
  MX: "America/Mexico_City",
  BR: "America/Sao_Paulo",
  GB: "Europe/London",
  UK: "Europe/London",
  DE: "Europe/Berlin",
  FR: "Europe/Paris",
  ES: "Europe/Madrid",
  IT: "Europe/Rome",
  NL: "Europe/Amsterdam",
  AE: "Asia/Dubai",
  IN: "Asia/Kolkata",
  SG: "Asia/Singapore",
  JP: "Asia/Tokyo",
  AU: "Australia/Sydney",
};

/** Returns the DST-aware IANA timezone name for a 2-letter country code, or `undefined` when unknown. */
export function resolveTimezoneForCountry(country: string): string | undefined {
  const c = country.trim().toUpperCase();
  return c ? COUNTRY_IANA_TZ[c] : undefined;
}

/** Returns the standard UTC offset in minutes for a 2-letter country code, or `undefined` when unknown. */
export function resolveUtcOffsetMin(country: string): number | undefined {
  const c = country.trim().toUpperCase();
  return c ? COUNTRY_UTC_OFFSET_MIN[c] : undefined;
}

export function resolveEngineHome(engine: string, country: string, localize: boolean): string {
  const e = engine.trim().toLowerCase();
  const c = country.trim().toUpperCase();
  if (localize && c && REGIONAL_ENGINE_URLS[c]) {
    if (e === "google") return REGIONAL_ENGINE_URLS[c].google;
    if (e === "bing") return REGIONAL_ENGINE_URLS[c].bing;
  }
  return EXTRA_ENGINE_HOMES[e] ?? EXTRA_ENGINE_HOMES.google;
}

export const NATURAL_QUERY_LIBRARY: Record<string, string[]> = {
  en: [
    "weather forecast this week",
    "sunrise and sunset time today",
    "weekend road trip ideas near me",
    "easy pasta recipe for dinner",
    "simple sourdough bread starter tips",
    "healthy quick breakfast ideas",
    "how to make cold brew coffee at home",
    "best spices for roasted vegetables",
    "how does caffeine affect sleep quality",
    "best stretches for lower back pain",
    "difference between aerobic and anaerobic exercise",
    "how much water should you drink daily",
    "ergonomic desk setup checklist",
    "difference between ram and ssd storage",
    "how to improve keyboard typing speed",
    "mechanical keyboard switch comparison",
    "what is the difference between usb c cables",
    "how to organize digital photos",
    "how to care for indoor monstera plants",
    "low light houseplants for beginners",
    "tips for growing herbs on a balcony",
    "best time to prune rose bushes",
    "classic sci fi movie recommendations",
    "best documentary series about history",
    "history of the printing press",
    "how did ancient maps measure distance",
    "popular national parks to visit in autumn",
    "packing checklist for carry on only travel",
    "how to remove coffee stains from cotton",
    "simple budget tracking spreadsheet tips",
    "how to sharpen kitchen knives properly",
    "cast iron skillet seasoning guide",
    "why do leaves change color in fall",
    "how solar panels work explained simply",
    "best beginner acoustic guitar chords",
    "how to read music notes faster",
    "tips for better smartphone photography",
    "rule of thirds composition examples",
    "difference between baking soda and baking powder",
    "how to make vegetable stock from scratch",
    "best board games for two players",
    "quiet hobbies to try on weekends",
    "how to clean laptop keyboard safely",
    "what causes static electricity in winter",
    "fun trivia questions about geography",
    "top science museums around the world",
    "how to build a small bookshelf",
    "basic bike maintenance checklist",
    "difference between espresso and americano",
    "how to brew green tea without bitterness",
    "best running shoes for flat feet",
    "stretches to do before a morning walk",
    "how to fall asleep faster naturally",
    "what is the pomodoro study method",
    "effective note taking techniques",
    "how to learn a new language consistently",
    "beginner chess opening principles",
    "famous paintings from the renaissance",
    "how satellites stay in orbit",
    "interesting facts about deep sea creatures",
  ],
  hi: [
    "aaj ka mausam kaisa rahega",
    "ghar par dal tadka recipe",
    "subah ke healthy nashta ideas",
    "chai banane ka sahi tarika",
    "indoor plants care tips in hindi",
    "typing speed kaise badhaye",
    "best places to visit in winter india",
    "laptop screen saaf karne ka tarika",
  ],
  es: [
    "pronostico del tiempo esta semana",
    "receta facil de pasta para cenar",
    "mejores consejos para cuidar plantas de interior",
    "diferencia entre memoria ram y almacenamiento",
    "ideas de desayunos saludables y rapidos",
    "como mejorar la velocidad de escritura",
    "lugares turisticos para visitar en fin de semana",
    "historia de la imprenta moderna",
  ],
  de: [
    "wettervorhersage diese woche",
    "einfaches pasta rezept abendessen",
    "zimmerpflanzen pflegen tipps anfaenger",
    "unterschied zwischen ram und ssd",
    "schnelles gesundes fruehstueck ideen",
    "tippgeschwindigkeit verbessern uebungen",
    "kaffeevollautomat richtig reinigen",
    "ausflugsziele am wochenende natur",
  ],
  fr: [
    "previsions meteo cette semaine",
    "recette pates facile et rapide",
    "entretenir plantes interieur debutant",
    "difference entre ram et disque ssd",
    "idees petit dejeuner sain rapide",
    "comment preparer cafe filtre maison",
    "meilleurs films classiques a voir",
    "conseils photographie smartphone",
  ],
  pt: [
    "previsao do tempo esta semana",
    "receita facil de macarrao jantar",
    "como cuidar de plantas dentro de casa",
    "diferenca entre memoria ram e ssd",
    "cafe da manha saudavel e rapido",
    "dicas para melhorar velocidade de digitacao",
  ],
  ja: [
    "今週末 天気予報",
    "簡単 パスタ レシピ 夕食",
    "観葉植物 育て方 初心者",
    "メモリとSSDの違い",
    "美味しいコーヒー 淹れ方 自宅",
    "キーボード タイピング 練習 コツ",
  ],
};

export function getNaturalQueriesForCountry(country: string): string[] {
  const c = country.trim().toUpperCase();
  const lang = REGIONAL_ENGINE_URLS[c]?.hl.split("-")[0] ?? "en";
  if (lang !== "en" && NATURAL_QUERY_LIBRARY[lang]) {
    return [...NATURAL_QUERY_LIBRARY[lang], ...NATURAL_QUERY_LIBRARY.en.slice(0, 12)];
  }
  return NATURAL_QUERY_LIBRARY.en;
}

// MARK: Search log parsing & Analytics aggregation

function parseBool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  const s = String(v ?? "").trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

function parseNum(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(String(v ?? "").trim());
  return Number.isFinite(n) ? n : fallback;
}

function inferClickMethod(raw: unknown, clicked: boolean, status: string, notes: string): LogClickMethod {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "human" || s === "js_fallback" || s === "direct_fallback" || s === "none") return s;
  if (!clicked) return "none";
  const st = status.trim().toLowerCase();
  if (st === "clicked_direct_fallback") return "direct_fallback";
  if (st === "clicked_js_fallback") return "js_fallback";
  const n = notes.toLowerCase();
  if (n.includes("direct_fallback")) return "direct_fallback";
  if (n.includes("js_fallback")) return "js_fallback";
  if (st === "clicked") return "unknown";
  return "none";
}

function normalizeLogRecord(o: Record<string, unknown>): SearchLogRow {
  const status = String(o.status ?? "").trim();
  const clicked = parseBool(o.clicked);
  const notes = String(o.notes ?? "");
  const page = parseNum(o.page, 0);
  const visualPos = parseNum(o.visual_position ?? o.position ?? 0, 0);
  const organicRank = parseNum(o.organic_rank ?? (visualPos > 0 ? visualPos : 0), 0);
  return {
    run_id: String(o.run_id ?? ""),
    timestamp: String(o.timestamp ?? ""),
    profile: String(o.profile ?? ""),
    engine: String(o.engine ?? "unknown").toLowerCase() || "unknown",
    engine_host: String(o.engine_host ?? ""),
    country: String(o.country ?? "").toUpperCase(),
    proxy: String(o.proxy ?? "direct") || "direct",
    keyword: String(o.keyword ?? ""),
    found: parseBool(o.found),
    page,
    organic_rank: organicRank,
    visual_position: visualPos,
    serp_feature: String(o.serp_feature ?? (o.found ? "organic" : "none")) || "none",
    clicked,
    click_method: inferClickMethod(o.click_method, clicked, status, notes),
    referer_ok: parseBool(o.referer_ok),
    status,
    url: String(o.url ?? ""),
    dwell_sec: parseNum(o.dwell_sec, 0),
    attempt_num: parseNum(o.attempt_num, 0),
    duration_ms: parseNum(o.duration_ms, 0),
    notes,
  };
}

/** Parses Search Traffic log text in either CSV or JSONL format. */
export function parseSearchLogText(text: string): SearchLogRow[] {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return [];
  // Detect JSONL or JSON array
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((x) => x && typeof x === "object").map((x) => normalizeLogRecord(x as Record<string, unknown>));
      }
      if (parsed && typeof parsed === "object") return [normalizeLogRecord(parsed as Record<string, unknown>)];
    } catch {
      const out: SearchLogRow[] = [];
      for (const ln of trimmed.split(/\r\n|\n|\r/)) {
        const s = ln.trim();
        if (!s) continue;
        try {
          const obj = JSON.parse(s);
          if (obj && typeof obj === "object") out.push(normalizeLogRecord(obj as Record<string, unknown>));
        } catch {
          // skip malformed line
        }
      }
      return out;
    }
  }
  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const out: SearchLogRow[] = [];
  for (const r of rows.slice(1)) {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < head.length; i++) obj[head[i]] = r[i] ?? "";
    if (!obj.keyword && !obj.status) continue;
    out.push(normalizeLogRecord(obj));
  }
  return out;
}

function buildBreakdown(rows: SearchLogRow[], keyFn: (r: SearchLogRow) => string): GroupBreakdown[] {
  const map = new Map<string, { searches: number; impressions: number; organicClicks: number; fallbackClicks: number; blocks: number; failures: number }>();
  for (const r of rows) {
    const k = keyFn(r) || "(unknown)";
    let b = map.get(k);
    if (!b) {
      b = { searches: 0, impressions: 0, organicClicks: 0, fallbackClicks: 0, blocks: 0, failures: 0 };
      map.set(k, b);
    }
    b.searches++;
    if (r.found) b.impressions++;
    if (r.clicked && (r.click_method === "human" || r.click_method === "unknown")) b.organicClicks++;
    else if (r.clicked && (r.click_method === "js_fallback" || r.click_method === "direct_fallback")) b.fallbackClicks++;
    if (r.status === "captcha_blocked") b.blocks++;
    if (r.status === "error" || r.status === "click_failed" || r.status === "proxy_failed") b.failures++;
  }
  return [...map.entries()]
    .map(([key, b]) => ({
      key,
      ...b,
      blockRate: b.searches > 0 ? b.blocks / b.searches : 0,
      successRate: b.searches > 0 ? (b.searches - b.blocks - b.failures) / b.searches : 0,
    }))
    .sort((a, b) => b.searches - a.searches);
}

/** Aggregates SearchLogRow entries into CTR, block rate, rank trends, and engine/proxy/feature breakdowns. */
export function summarizeSearchLog(rows: SearchLogRow[]): SearchLogSummary {
  let impressions = 0;
  let foundCount = 0;
  let organicClicks = 0;
  let jsFallbackClicks = 0;
  let directFallbackClicks = 0;
  let clickFailures = 0;
  let captchaBlocks = 0;
  let errors = 0;
  let notFound = 0;
  let refererOkCount = 0;
  let dwellSum = 0;
  let dwellCount = 0;
  let rankSum = 0;
  let rankCount = 0;
  const rankBuckets: RankBuckets = { top1: 0, top3: 0, top10: 0, deep: 0, unranked: 0 };

  const kwMap = new Map<string, KeywordRankTrend>();

  for (const r of rows) {
    if (r.found) {
      foundCount++;
      impressions++;
    }
    if (r.clicked) {
      if (r.click_method === "direct_fallback") directFallbackClicks++;
      else if (r.click_method === "js_fallback") jsFallbackClicks++;
      else if (r.click_method === "human" || r.click_method === "unknown") organicClicks++;
      if (r.referer_ok) refererOkCount++;
    }
    if (r.status === "click_failed") clickFailures++;
    else if (r.status === "captcha_blocked") captchaBlocks++;
    else if (r.status === "error" || r.status === "proxy_failed") errors++;
    else if (r.status === "not_found") notFound++;

    if (r.dwell_sec > 0) {
      dwellSum += r.dwell_sec;
      dwellCount++;
    }
    if (r.found && r.organic_rank > 0) {
      rankSum += r.organic_rank;
      rankCount++;
      if (r.organic_rank === 1) rankBuckets.top1++;
      else if (r.organic_rank <= 3) rankBuckets.top3++;
      else if (r.organic_rank <= 10) rankBuckets.top10++;
      else rankBuckets.deep++;
    } else if (r.status === "not_found") {
      rankBuckets.unranked++;
    }

    const kwKey = `${r.keyword}__${r.engine}`;
    let t = kwMap.get(kwKey);
    if (!t) {
      t = { keyword: r.keyword, engine: r.engine, searches: 0, impressions: 0, organicClicks: 0, fallbackClicks: 0, bestRank: 0, latestRank: 0, avgRank: 0, ranks: [] };
      kwMap.set(kwKey, t);
    }
    t.searches++;
    if (r.found) t.impressions++;
    if (r.clicked) {
      if (r.click_method === "direct_fallback" || r.click_method === "js_fallback") t.fallbackClicks++;
      else if (r.click_method === "human" || r.click_method === "unknown") t.organicClicks++;
    }
    if (r.found && r.organic_rank > 0) {
      t.ranks.push(r.organic_rank);
      t.latestRank = r.organic_rank;
      t.bestRank = t.bestRank === 0 ? r.organic_rank : Math.min(t.bestRank, r.organic_rank);
    }
  }

  const keywords = [...kwMap.values()]
    .map((k) => ({
      ...k,
      avgRank: k.ranks.length > 0 ? Number((k.ranks.reduce((a, b) => a + b, 0) / k.ranks.length).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.searches - a.searches);

  return {
    totalRows: rows.length,
    impressions,
    foundCount,
    organicClicks,
    jsFallbackClicks,
    directFallbackClicks,
    clickFailures,
    captchaBlocks,
    errors,
    notFound,
    refererOkCount,
    organicCtr: impressions > 0 ? organicClicks / impressions : 0,
    blockRate: rows.length > 0 ? captchaBlocks / rows.length : 0,
    avgDwellSec: dwellCount > 0 ? Math.round(dwellSum / dwellCount) : 0,
    avgRank: rankCount > 0 ? Number((rankSum / rankCount).toFixed(1)) : 0,
    rankBuckets,
    keywords,
    engines: buildBreakdown(rows, (r) => r.engine),
    proxies: buildBreakdown(rows, (r) => r.proxy),
    features: buildBreakdown(rows, (r) => r.serp_feature),
  };
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportRowsToCsv(rows: SearchLogRow[]): string {
  const headers: (keyof SearchLogRow)[] = [
    "run_id", "timestamp", "profile", "engine", "engine_host", "country", "proxy", "keyword",
    "found", "page", "organic_rank", "visual_position", "serp_feature", "clicked", "click_method",
    "referer_ok", "status", "url", "dwell_sec", "attempt_num", "duration_ms", "notes",
  ];
  const lines = [headers.join(",")];
  for (const r of rows) {
    lines.push(headers.map((h) => csvCell(r[h])).join(","));
  }
  return lines.join("\n");
}
