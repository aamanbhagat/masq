// Port of MasqKit/Scraper.swift. A scraper is a flow of kind "scraper" with one `scrape` step whose fields hold the
// whole setup (the runner's scrape.py reads them). Here is that setup as a typed value (with the runner's own key
// names), how a flow holds it, and what the browser hands back while it is being set up.
import { makeStep, newFlow, newStepID, type Flow, type Step } from "./flowTree.ts";
import { asArray, asInt, asObject, cloneJSON, isJSONObject, textOf, type JSONObject, type JSONValue } from "./json.ts";

// Reading a value that may be stored as a number or as text (a flow file written by hand).
function loose(o: JSONObject, key: string, fallback: number): number {
  const v = o[key];
  if (v === undefined || v === null) return fallback;
  const n = asInt(v);
  if (n !== undefined) return n;
  const t = textOf(v).trim();
  return /^[+-]?\d+$/.test(t) && Math.abs(Number(t)) <= Number.MAX_SAFE_INTEGER ? Number(t) : fallback;
}
function text(o: JSONObject, key: string, fallback = ""): string {
  const v = o[key];
  return v === undefined || v === null ? fallback : textOf(v);
}
function flag(o: JSONObject, key: string, fallback: boolean): boolean {
  const v = o[key];
  return typeof v === "boolean" ? v : fallback;
}
function strings(v: JSONValue | undefined): string[] | undefined {
  const a = asArray(v);
  return a && a.every((x) => typeof x === "string") ? (a as string[]) : undefined;
}
function fieldList(v: JSONValue | undefined): ScrapeField[] | undefined {
  const a = asArray(v);
  // A field stored without an id (a hand-written file) gets one from its place, the same each time it is read: a
  // random one would differ between the row that is edited and the setup the edit is applied to.
  return a && a.every(isJSONObject) ? a.map((x, i) => decodeScrapeField(x, `f${i}`)) : undefined;
}

/** One column: where it is inside an item (or on the page) and what to take from it. */
export interface ScrapeField {
  id: string;
  name: string;
  /** A CSS selector, or an XPath starting with / or xpath=. Empty: the item itself. */
  sel: string;
  /** text, html, attr, link, image, value, exists, count */
  take: string;
  attr: string;
  /** Every match, as a list, instead of the first. */
  all: boolean;
  number: boolean;
  regex: string;
  /** Lines of `this => that`. */
  replace: string;
  default: string;
  /** Rows where this is empty are left out. */
  required: boolean;
}

/** Swift `ScrapeField(name:sel:take:)`. */
export function newScrapeField(name = "", sel = "", take = "text"): ScrapeField {
  return { id: newStepID(), name, sel, take, attr: "", all: false, number: false, regex: "", replace: "", default: "", required: false };
}

export function decodeScrapeField(raw: JSONValue | undefined, fallbackID?: string): ScrapeField {
  const c = asObject(raw) ?? {};
  return {
    id: text(c, "id") === "" ? fallbackID ?? newStepID() : text(c, "id"),
    name: text(c, "name"), sel: text(c, "sel"), take: text(c, "take", "text"), attr: text(c, "attr"),
    all: flag(c, "all", false), number: flag(c, "number", false), regex: text(c, "regex"), replace: text(c, "replace"),
    default: text(c, "default"), required: flag(c, "required", false),
  };
}

/** Swift `ScrapeField.takes`. */
export const scrapeFieldTakes: [string, string][] = [
  ["text", "Text"], ["link", "Link address"], ["image", "Image address"], ["attr", "An attribute"], ["html", "HTML"],
  ["value", "Field value"], ["exists", "Whether it is there"], ["count", "How many there are"],
];

export interface ScrapeNext {
  /** none, click, more, scroll */
  how: string;
  sel: string;
  max: number;
}
export function newScrapeNext(): ScrapeNext {
  return { how: "none", sel: "", max: 20 };
}
function decodeScrapeNext(c: JSONObject): ScrapeNext {
  return { how: text(c, "how", "none"), sel: text(c, "sel"), max: loose(c, "max", 20) };
}

/** Open the link in each row and read more from that page. */
export interface ScrapeFollow {
  field: string;
  fields: ScrapeField[];
  page: string[];
  max: number;
}
export function newScrapeFollow(): ScrapeFollow {
  return { field: "", fields: [], page: [], max: 0 };
}
function decodeScrapeFollow(c: JSONObject): ScrapeFollow {
  return { field: text(c, "field"), fields: fieldList(c.fields) ?? [], page: strings(c.page) ?? [], max: loose(c, "max", 0) };
}

/** Follow links from page to page across a site. */
export interface ScrapeCrawl {
  on: boolean;
  depth: number;
  match: string;
  skip: string;
  same_site: boolean;
}
export function newScrapeCrawl(): ScrapeCrawl {
  return { on: false, depth: 2, match: "", skip: "", same_site: true };
}
function decodeScrapeCrawl(c: JSONObject): ScrapeCrawl {
  return { on: flag(c, "on", false), depth: loose(c, "depth", 2), match: text(c, "match"), skip: text(c, "skip"), same_site: flag(c, "same_site", true) };
}

export interface ScrapeOutput {
  formats: string[];
  folder: string;
  name: string;
  /** new, replace, add */
  exists: string;
  images: boolean;
  /** Off: the rows stay in the flow's variable and no file is written (a Scraper step in a flow). */
  save: boolean;
}
export function newScrapeOutput(): ScrapeOutput {
  return { formats: ["csv", "xlsx"], folder: "~/Documents/Masq Scrapes", name: "{scraper} {date} {time}", exists: "new", images: false, save: true };
}
function decodeScrapeOutput(c: JSONObject): ScrapeOutput {
  const d = newScrapeOutput();
  return {
    formats: strings(c.formats) ?? d.formats, folder: text(c, "folder", d.folder), name: text(c, "name", d.name),
    exists: text(c, "exists", d.exists), images: flag(c, "images", false), save: flag(c, "save", true),
  };
}
/** Swift `ScrapeOutput.all`. */
export const scrapeOutputAll: [string, string][] = [
  ["csv", "CSV"], ["xlsx", "Excel"], ["json", "JSON"], ["jsonl", "JSON Lines"], ["xml", "XML"], ["html", "HTML table"], ["md", "Markdown"], ["sqlite", "SQLite"],
];
/** Swift `ScrapeOutput.readable`. */
export const scrapeOutputReadable: ReadonlySet<string> = new Set(["csv", "xlsx", "json", "jsonl", "xml", "sqlite"]);

export interface ScraperSpec {
  /** "urls": the addresses below. "here": the page a flow has open when its Scraper step comes. */
  source: string;
  urls: string;
  urls_file: string;
  /** fields or page */
  collect: string;
  items: string;
  fields: ScrapeField[];
  page: string[];
  files: string[];
  next: ScrapeNext;
  follow: ScrapeFollow;
  crawl: ScrapeCrawl;
  wait_for: string;
  wait: string;
  pace: string;
  timeout: number;
  max_pages: number;
  max_rows: number;
  retries: number;
  /** skip or stop */
  on_error: string;
  robots: boolean;
  split: boolean;
  dedupe: string;
  meta: boolean;
  output: ScrapeOutput;
}

/** Swift `ScraperSpec()`. */
export function newScraperSpec(): ScraperSpec {
  return {
    source: "urls", urls: "", urls_file: "", collect: "fields", items: "", fields: [], page: ["meta", "text"], files: [],
    next: newScrapeNext(), follow: newScrapeFollow(), crawl: newScrapeCrawl(), wait_for: "", wait: "", pace: "2-5", timeout: 45,
    max_pages: 500, max_rows: 0, retries: 2, on_error: "skip", robots: true, split: false, dedupe: "", meta: true, output: newScrapeOutput(),
  };
}

/** A setup from a step's settings, with defaults for whatever is missing or of the wrong kind. */
export function decodeScraperSpec(raw: JSONValue | undefined): ScraperSpec {
  const d = newScraperSpec();
  const c = asObject(raw) ?? {};
  const sub = <T>(key: string, f: (o: JSONObject) => T, fallback: T): T => {
    const v = c[key];
    if (v === undefined || v === null) return fallback;
    return isJSONObject(v) ? f(v) : fallback;
  };
  return {
    source: text(c, "source") === "here" ? "here" : "urls", urls: text(c, "urls"), urls_file: text(c, "urls_file"),
    collect: text(c, "collect", d.collect), items: text(c, "items"),
    fields: fieldList(c.fields) ?? [], page: strings(c.page) ?? d.page, files: strings(c.files) ?? [],
    next: sub("next", decodeScrapeNext, d.next), follow: sub("follow", decodeScrapeFollow, d.follow), crawl: sub("crawl", decodeScrapeCrawl, d.crawl),
    wait_for: text(c, "wait_for"), wait: text(c, "wait"), pace: text(c, "pace", d.pace), timeout: loose(c, "timeout", d.timeout),
    max_pages: loose(c, "max_pages", d.max_pages), max_rows: loose(c, "max_rows", 0), retries: loose(c, "retries", d.retries),
    on_error: text(c, "on_error", d.on_error), robots: flag(c, "robots", true), split: flag(c, "split", false), dedupe: text(c, "dedupe"),
    meta: flag(c, "meta", true), output: sub("output", decodeScrapeOutput, d.output),
  };
}

/** What the whole page can give, as columns (Swift `ScraperSpec.captures`). */
export const scraperCaptures: [string, string, string][] = [
  ["meta", "Title and description", "Title, description, main heading, canonical address, language, author, date, share image"],
  ["text", "Readable text", "The main text, without menus"],
  ["markdown", "Text as Markdown", "Headings, lists, links, tables and images kept"],
  ["headings", "Headings", "Every h1 to h4"],
  ["links", "Links", "Every link with its text, and whether it stays on the site"],
  ["images", "Images", "Every image with its alt text and size"],
  ["tables", "Tables", "Every table; each is also saved as a CSV file"],
  ["jsonld", "Structured data", "JSON-LD the page carries for search engines: products, articles, events"],
  ["contacts", "Emails, phones and social links", "Found in the text and in mailto and tel links"],
];
/** Swift `ScraperSpec.pageFiles`. */
export const scraperPageFiles: [string, string][] = [["screenshot", "A picture of the whole page"], ["html", "The page's HTML"], ["markdown", "Markdown"], ["text", "Plain text"]];

/** How a Scraper step added to a flow starts: on the page the flow has open, keeping the rows in a variable
 *  (Swift `ScraperSpec.inFlow`). */
export function scraperSpecInFlow(): ScraperSpec {
  const s = newScraperSpec();
  s.source = "here";
  s.output.save = false;
  s.output.formats = ["csv"];
  return s;
}

/** The fields' names, in order: the columns of the rows (Swift `spec.columns`). */
export function scraperColumns(spec: ScraperSpec): string[] {
  if (spec.collect === "page") return ["url"];
  return [
    ...spec.fields.map((f) => f.name).filter((n) => n !== ""),
    ...(spec.follow.field === "" ? [] : spec.follow.fields.map((f) => f.name).filter((n) => n !== "")),
  ];
}

/** The most start addresses one scraper takes (the runner's own limit). Swift `ScraperSpec.maxAddresses`. */
export const scraperMaxAddresses = 200_000;

const intMax = 9223372036854775807n;

/** The number of start addresses (ranges counted out), or undefined when it can't be told before a run. Past
 *  `scraperMaxAddresses` it stops counting and says one more than that (the runner refuses so many).
 *  Swift `spec.addressCount`. */
export function scraperAddressCount(spec: ScraperSpec): number | undefined {
  if (spec.urls.includes("{{") || spec.urls_file.trim() !== "") return undefined;
  const over = scraperMaxAddresses + 1;
  let n = 0;
  for (const raw of spec.urls.split(/\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    let count = 1n;
    for (const m of line.matchAll(/\{(\d+)-(\d+)(?::(\d+))?\}/g)) {
      // Numbers too long for an Int are more addresses than can be run.
      const a = BigInt(m[1]), b = BigInt(m[2]);
      if (a > intMax || b > intMax) return over;
      let step = m[3] === undefined ? 1n : BigInt(m[3]);
      if (step > intMax) step = 1n;
      if (step < 1n) {
        count = 0n; // the runner refuses a step of 0, so this line gives none
        break;
      }
      const span = (b > a ? b - a : a - b) / step + 1n;
      const product = count * span;
      if (product > BigInt(scraperMaxAddresses)) return over;
      count = product;
    }
    n += Number(count);
    if (n > scraperMaxAddresses) return over;
  }
  return n;
}

/** Swift `Flow.scraperKind`. */
export const scraperKind = "scraper";
/** Swift `flow.isScraper`. */
export function flowIsScraper(f: Flow): boolean {
  return f.kind === scraperKind;
}
/** The setup, read from the flow's one scrape step (Swift `flow.scraper`'s getter). */
export function flowScraper(f: Flow): ScraperSpec {
  return decodeScraperSpec(f.steps.find((s) => s.type === "scrape")?.p ?? {});
}
/** Writes the setup as the flow's one scrape step, in place (Swift `flow.scraper = spec`). The step keeps its id. */
export function setFlowScraper(f: Flow, spec: ScraperSpec): void {
  const id = f.steps.find((s) => s.type === "scrape")?.id ?? newStepID();
  f.steps = [makeStep({ id, type: "scrape", p: cloneJSON(spec) as unknown as JSONObject })];
}
/** Swift `Flow.newScraper(name:)`. */
export function newScraperFlow(name: string): Flow {
  const f = newFlow(name);
  f.kind = scraperKind;
  f.outputs = ["scrape"];
  setFlowScraper(f, newScraperSpec());
  return f;
}

/** A Scraper step's setup (Swift `step.scraperSpec`'s getter). */
export function stepScraperSpec(s: Step): ScraperSpec {
  return decodeScraperSpec(s.p);
}
/** Writes a setup back over the step's other settings (its mode, the variable it fills), which stay. In place on the
 *  step given (Swift `step.scraperSpec = spec`), so give it a copy. */
export function setStepScraperSpec(s: Step, spec: ScraperSpec): void {
  const fresh = cloneJSON(spec) as unknown as JSONObject;
  s.p = { ...s.p };
  for (const k of Object.keys(fresh)) s.p[k] = fresh[k];
}

// MARK: What the browser hands back while a scraper is set up

export interface ScrapePicked {
  selector?: string | null;
  count?: number | null;
  /** For a field: in how many of the items it was found, of `items`. */
  found?: number | null;
  items?: number | null;
  sample?: string | null;
  name?: string | null;
  take?: string | null;
  /** "outside": the element isn't inside any of the items. */
  error?: string | null;
}

export interface ScrapeCandidate {
  items: string;
  count: number;
  fields: ScrapeField[];
  sample?: string | null;
}

export interface ScrapeDetected {
  url: string;
  title: string;
  found: ScrapeCandidate[];
}

export function decodeScrapeDetected(raw: unknown): ScrapeDetected {
  const r = raw as ScrapeDetected;
  return { ...r, found: (r.found ?? []).map((c) => ({ ...c, fields: (c.fields ?? []).map((f) => decodeScrapeField(f as unknown as JSONValue)) })) };
}

export interface ScrapePreview {
  url: string;
  title: string;
  rows: JSONObject[];
  items: number;
  /** Rows left after cleaning and required fields. */
  kept?: number | null;
  /** For each field, in how many items it found something. */
  found: Record<string, number>;
  error?: string | null;
}

/** What a finished scrape reports (the `scrape` output of a run). */
export interface ScrapeSummary {
  rows: number;
  new?: number;
  pages: number;
  failed: number;
  files: string[];
  folder: string;
}

/** Swift `ScrapeSummary(_:)`: undefined unless the value is an object with a whole number of rows. */
export function scrapeSummary(v: JSONValue | undefined): ScrapeSummary | undefined {
  const o = asObject(v);
  const rows = o ? asInt(o.rows) : undefined;
  if (!o || rows === undefined) return undefined;
  const out: ScrapeSummary = {
    rows,
    pages: asInt(o.pages) ?? 0,
    failed: asInt(o.failed) ?? 0,
    files: (asArray(o.files) ?? []).filter((x): x is string => typeof x === "string"),
    folder: typeof o.folder === "string" ? o.folder : "",
  };
  const n = asInt(o.new);
  if (n !== undefined) out.new = n;
  return out;
}
