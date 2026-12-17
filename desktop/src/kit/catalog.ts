// Port of MasqKit/Catalog.swift: the action catalogue (runner/catalog.json, shared with the runner, imported from
// there so there is one copy) and what the builder derives from it: a new step with its defaults, a step's one-line
// summary, which fields show. Also the typed views of a step's free-form values: Target, Cond, CondRow.
import catalogJSON from "../../../runner/catalog.json" with { type: "json" };
import { makeStep, type Branch, type Step } from "./flowTree.ts";
import { asArray, asBool, asObject, asString, cloneJSON, isJSONObject, member, setKey, textOf, type JSONObject, type JSONValue } from "./json.ts";
import { StepPicture } from "./picture.ts";
import { scraperSpecInFlow, stepScraperSpec } from "./scraper.ts";

export interface Choice {
  value: string;
  label: string;
}

export interface FieldWhen {
  key: string;
  /** The choices it shows under: texts, or for a switch true (or false). */
  in: (string | boolean)[];
}

export interface Field {
  key: string;
  label: string;
  kind: string;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  options?: Choice[];
  default?: JSONValue;
  when?: FieldWhen;
  long?: boolean;
  folder?: boolean;
  save?: boolean;
}

export interface BranchSpec {
  k: string;
  label: string;
  cond?: boolean;
  match?: boolean;
  many?: boolean;
  optional?: boolean;
  /** How many of this branch a new block starts with (one, unless said: Do one of starts with two options). */
  start?: number;
}

export interface Action {
  type: string;
  group: string;
  label: string;
  summary: string;
  fields: Field[];
  block?: boolean;
  branches?: BranchSpec[];
  /** False for blocks, whose time limit covers the whole block instead of one wait for the page. */
  timeout?: boolean;
  hint?: string;
  /** Not offered in the builder's list of actions (a scraper's step is set up on its own page). */
  hidden?: boolean;
}

export interface ActionGroup {
  id: string;
  label: string;
}

/** A piece of a step's summary; `value` marks the step's own values, which the list shows stronger. */
export interface SummaryPart {
  text: string;
  value: boolean;
}

function part(text: string, value = false): SummaryPart {
  return { text, value };
}

function cut(s: string, n = 46): string {
  const chars = Array.from(s);
  return chars.length > n ? chars.slice(0, n - 1).join("") + "…" : s;
}

type RawChoice = [string, string];
const choices = (list: RawChoice[] | undefined): Choice[] => (list ?? []).map(([value, label]) => ({ value, label }));

export class Operators {
  value: Choice[];
  element: Choice[];
  page: Choice[];
  /** Comparisons that take nothing on the right (is empty, exists). */
  unary: string[];
  constructor(o: { value: Choice[]; element: Choice[]; page: Choice[]; unary: string[] }) {
    this.value = o.value;
    this.element = o.element;
    this.page = o.page;
    this.unary = o.unary;
  }
  label(op: string): string {
    return [...this.value, ...this.element, ...this.page].find((c) => c.value === op)?.label ?? op;
  }
  isElement(op: string): boolean {
    return this.element.some((c) => c.value === op);
  }
  isPage(op: string): boolean {
    return this.page.some((c) => c.value === op);
  }
}

interface RawCatalog {
  groups: ActionGroup[];
  actions: (Omit<Action, "fields"> & { fields: (Omit<Field, "options"> & { options?: RawChoice[] })[] })[];
  operators: { value: RawChoice[]; element: RawChoice[]; page: RawChoice[]; unary: string[] };
}

/** Windows or Linux: the catalogue names keys as a Mac does, and the runner holds Alt and Ctrl for them there. */
const offMac = typeof navigator !== "undefined" && /Windows|Linux|X11|CrOS/i.test(navigator.userAgent ?? "");

/** A Mac key's name as said on Windows and Linux (`Meta` is the shortcut key: the runner holds Ctrl for it there). */
const OFF_MAC_KEYS: Record<string, string> = { Alt: "Alt", Meta: "Command (Ctrl here)" };

export class Catalog {
  groups: ActionGroup[];
  actions: Action[];
  operators: Operators;

  constructor(raw: RawCatalog, mac = !offMac) {
    this.groups = raw.groups;
    this.actions = raw.actions.map((a) => ({
      ...a,
      fields: a.fields.map((f) => {
        const { options, ...rest } = f;
        if (!mac && rest.kind === "keys" && rest.placeholder) rest.placeholder = rest.placeholder.replace(/\bMeta\+/g, "Control+");
        if (!options) return rest;
        const said = choices(options);
        return { ...rest, options: mac || f.key !== "modifiers" ? said : said.map((c) => ({ ...c, label: OFF_MAC_KEYS[c.value] ?? c.label })) };
      }),
    }));
    this.operators = new Operators({
      value: choices(raw.operators.value),
      element: choices(raw.operators.element),
      page: choices(raw.operators.page),
      unary: raw.operators.unary,
    });
  }

  /** The catalogue the app ships with: the runner's own copy. Keep it out of observable state (wrap with `ref`). */
  static readonly shared: Catalog = new Catalog(catalogJSON as unknown as RawCatalog);

  spec(type: string): Action | undefined {
    return this.actions.find((a) => a.type === type);
  }

  /** Does a field apply, given the step's other choices? A field under a choice that is itself hidden is hidden too
   *  (the runner's check reads them the same way). */
  shows(field: Field, spec: Action, p: JSONObject, depth = 0): boolean {
    const when = field.when;
    if (!when) return true;
    const other = spec.fields.find((f) => f.key === when.key);
    // As the runner reads it (`p.get(key) or default`): a choice left empty, false or null is the default.
    const given = p[when.key];
    const falsy =
      given === undefined || given === null || given === false || given === 0 || given === "" ||
      (Array.isArray(given) && given.length === 0) || (isJSONObject(given) && Object.keys(given).length === 0);
    // Compared as text on both sides: the catalogue says `true` for a switch that is on.
    const chosen = textOf(falsy ? other?.default : given);
    if (!when.in.some((v) => textOf(v) === chosen)) return false;
    return other ? depth > 8 || this.shows(other, spec, p, depth + 1) : true;
  }

  newBranch(b: BranchSpec): Branch {
    const out: Branch = { k: b.k, steps: [] };
    if (b.cond === true) out.cond = new Cond().json;
    if (b.match === true) out.match = "";
    return out;
  }

  /** A fresh step of a kind, with the catalogue's defaults and the branches a block always has. */
  newStep(type: string, p: JSONObject = {}): Step {
    const spec = this.spec(type);
    const params: JSONObject = {};
    for (const f of spec?.fields ?? []) {
      if (f.default !== undefined) params[f.key] = cloneJSON(f.default);
      else if (f.kind === "cond" && f.required === true) params[f.key] = new Cond().json;
    }
    if (type === "scrape") {
      // a scraper in a flow starts on the page the flow is on
      const setup = scraperSpecInFlow() as unknown as JSONObject;
      for (const k of Object.keys(setup)) params[k] = setup[k];
    }
    for (const k of Object.keys(p)) if (p[k] !== undefined) params[k] = cloneJSON(p[k]);
    const branches = spec?.branches
      ?.filter((b) => b.optional !== true)
      .flatMap((b) => Array.from({ length: b.start ?? 1 }, () => this.newBranch(b)));
    return makeStep({ type, p: params, branches });
  }

  /** The fields of a kind that name a variable the step writes. An arrow, so it can be passed on as it is
   *  (`writtenVars(steps, catalog.varFields)`). */
  varFields = (type: string): string[] =>
    (this.spec(type)?.fields ?? []).filter((f) => f.kind === "var" || f.kind === "vars").map((f) => f.key);

  condText(value: JSONValue | undefined): string {
    const cond = new Cond(value);
    if (cond.rows.length === 0) return "always";
    const parts = cond.rows.map((raw) => (asBool(member(raw, "not")) === true ? "not " : "") + this.rowText(raw));
    return parts.join(cond.any ? " or " : " and ");
  }

  private rowText(raw: JSONValue): string {
    const ops = this.operators;
    if (asArray(member(raw, "rows")) !== undefined) return `(${this.condText(raw)})`;
    const row = new CondRow(raw);
    if (row.op === "expr") {
      const t = cut(row.left, 40);
      return t === "" ? "…" : t;
    }
    const element = ops.isElement(row.op);
    if (!element && row.left.trim() === "" && row.right.trim() === "") return "…";
    const subject = element ? targetName(row.target ?? member(raw, "left")) : ops.isPage(row.op) ? "" : cut(row.left, 28);
    const right = ops.unary.includes(row.op) ? "" : " " + cut(row.right, 24);
    return `${subject} ${ops.label(row.op)}${right}`.trim();
  }

  /** A step in one line: the catalogue's summary with the step's own values filled in. */
  summarize(step: Step, flowName: (id: string) => string): SummaryPart[] {
    const spec = this.spec(step.type);
    if (!spec) return [part(step.type)];
    const p = step.p;
    const t = (key: string) => textOf(p[key]);
    if (step.type === "if") return [part("If "), part(this.condText(step.branches?.[0]?.cond), true)];
    if (step.type === "image") {
      const doing = asString(p.do) ?? "click";
      const verb: Record<string, string> = {
        click: "Click", dblclick: "Double click", rclick: "Right click", hover: "Hover over", move: "Move the mouse to",
        hold: "Click and hold", dblhold: "Double click and hold", drag: "Drag",
      };
      const pic = new StepPicture(p.image);
      const said = doing === "hold" && asString(p.button) === "right" ? "Right click and hold" : verb[doing] ?? "Click";
      const out = [part(`${said} `), part(pic.isEmpty ? "…" : "the picture", true)];
      const n = pic.nth;
      if (n !== undefined) out.push(part(` (number ${n})`));
      out.push(...this.seekParts(p, "scroll"));
      if (doing === "hold" || doing === "dblhold") {
        out.push(...(asString(p.until) === "change"
          ? [part(" until it changes")]
          : [part(" for "), part(t("seconds") === "" ? "2" : t("seconds"), true), part(" s")]));
      } else if (doing === "drag") {
        out.push(...(asString(p.to) === "offset"
          ? [part(" by "), part(`${t("dx") === "" ? "0" : t("dx")}, ${t("dy") === "" ? "0" : t("dy")}`, true)]
          : [part(" onto "), part(new StepPicture(p.dest).isEmpty ? "…" : "another picture", true)]));
      }
      return out;
    }
    if (step.type === "wait_picture") {
      const gone = asString(p.state) === "hidden";
      return [part("Wait until "), part(new StepPicture(p.image).isEmpty ? "…" : "the picture", true), part(gone ? " is gone" : " shows"),
        ...(gone ? [] : this.seekParts(p, "view"))];
    }
    if ((step.type === "click" || step.type === "dblclick" || step.type === "rclick") && asString(p.on) === "point") {
      const x = t("x") === "" ? "…" : t("x"), y = t("y") === "" ? "…" : t("y");
      return [part(spec.label), part(" at "), part(`${x}, ${y}`, true)];
    }
    if (step.type === "switch_tab") {
      const v = t("value") === "" ? "…" : t("value");
      switch (asString(p.by) ?? "newest") {
        case "index": return [part("Switch to tab "), part(v, true)];
        case "title": return [part("Switch to the tab whose title has "), part(v, true)];
        case "url": return [part("Switch to the tab whose address has "), part(v, true)];
        default: return [part("Switch to the newest tab")];
      }
    }
    if (step.type === "hold" || step.type === "dblhold") {
      let at: SummaryPart[];
      if (asString(p.on) === "point") {
        const x = t("x") === "" ? "…" : t("x"), y = t("y") === "" ? "…" : t("y");
        at = [part(" at "), part(`${x}, ${y}`, true)];
      } else {
        const name = targetName(p.target);
        at = [part(" "), part(name === "" ? "…" : name, true)];
      }
      const until = asString(p.until) === "change"
        ? [part(" until "), part((p.watch !== undefined ? targetName(p.watch) : "") || "it", true), part(" changes")]
        : [part(" for "), part(t("seconds") === "" ? "2" : t("seconds"), true), part(" s")];
      // A double click and hold is always the left button (the runner says so too).
      const label = step.type === "hold" && asString(p.button) === "right" ? "Right click and hold" : spec.label;
      return [part(label), ...at, ...until];
    }
    if (step.type === "scrape") return this.scrapeSummary(step);
    const scrollMode = step.type === "scroll" ? asString(p.mode) ?? "to" : undefined;
    // A Scroll over a panel of the page names the panel.
    const over = scrollMode !== undefined && scrollMode !== "to" && scrollMode !== "until" && p.within !== undefined ? targetName(p.within) : "";
    const overParts = over === "" ? [] : [part(" in "), part(over, true)];
    if (scrollMode === "by") {
      const amount = t("amount"), n = Number(amount);
      if (amount === "") return [part("Scroll by "), part("…", true), ...overParts];
      if (Number.isFinite(n)) return [part(n < 0 ? "Scroll up " : "Scroll down "), part(`${Math.abs(n)} px`, true), ...overParts];
      return [part("Scroll by "), part(amount, true), part(" px"), ...overParts];
    }
    if (step.type === "loop") {
      const alias = t("as") === "" ? "item" : t("as");
      const mode = asString(p.mode) ?? "times";
      switch (mode) {
        case "times":
          return [part("Repeat "), part(t("count") === "" ? "…" : t("count"), true), part(" times")];
        case "each":
          return [part("For each "), part(alias, true), part(" in "), part(t("list") === "" ? "…" : cut(t("list")), true)];
        case "elements": {
          const name = targetName(p.target);
          return [part("For each "), part(alias, true), part(" of "), part(name === "" ? "elements" : name, true)];
        }
        case "time":
          return [part("Repeat for "), part(t("seconds") === "" ? "…" : t("seconds"), true), part(" s")];
        default:
          return [part(mode === "while" ? "While " : "Repeat until "), part(this.condText(p.cond), true)];
      }
    }
    const out: SummaryPart[] = [];
    let rest = spec.summary;
    const re = /\{(\w+)\}/;
    for (let m = re.exec(rest); m; m = re.exec(rest)) {
      if (m.index > 0) out.push(part(rest.slice(0, m.index)));
      rest = rest.slice(m.index + m[0].length);
      const key = m[1];
      const field = spec.fields.find((f) => f.key === key);
      const v = p[key];
      let text = "";
      switch (field?.kind) {
        case "target":
          text = targetName(v);
          break;
        case "flow":
          text = textOf(v) === "" ? "" : flowName(textOf(v));
          break;
        case "choice": {
          const chosen = textOf(v !== undefined ? v : field?.default);
          // Mid-sentence: the first letter small, unless the word is in capitals (GET, OK).
          const label = field?.options?.find((o) => o.value === chosen)?.label ?? chosen;
          text = /^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
          break;
        }
        case "cond":
          text = this.condText(v);
          break;
        default:
          if (v !== undefined && asObject(v) === undefined && asArray(v) === undefined && textOf(v) !== "") text = cut(textOf(v));
          else if ((field?.kind === "number" || field?.kind === "seconds") && field.placeholder !== undefined && /^[\d.-]+$/.test(field.placeholder)) {
            text = field.placeholder; // what it does when left empty
          }
      }
      const showing = field ? this.shows(field, spec, p) : true;
      if (text !== "" && showing) out.push(part(text, true));
      else if (field?.required === true && showing) out.push(part("…", true));
    }
    if (rest.replace(/[ \t]/g, "") !== "") out.push(part(rest));
    if (!out.some((x) => x.text.trim() !== "")) return [part(spec.label)];
    if (overParts.length > 0 && out.length > 0) {
      const end = out[out.length - 1];
      out[out.length - 1] = part(end.text.trimEnd(), end.value); // the space left for an element it doesn't take
    }
    return [...out, ...overParts];
  }

  /** How a picture step looks for a picture not in view, when it isn't the step's usual way (`usual`): "(no
   *  scrolling)", ", scrolling to look", or the panel it scrolls through. */
  private seekParts(p: Step["p"], usual: "scroll" | "view"): SummaryPart[] {
    const seek = asString(p.seek) ?? usual;
    if (seek === "view") return usual === "view" ? [] : [part(" (no scrolling)")];
    const panel = p.within !== undefined ? targetName(p.within) : "";
    if (panel !== "") return [part(", scrolling "), part(panel, true)];
    return usual === "scroll" ? [] : [part(", scrolling to look")];
  }

  private scrapeSummary(step: Step): SummaryPart[] {
    const p = step.p;
    const t = (key: string) => textOf(p[key]);
    if (asString(p.mode) === "value") {
      let find: string;
      switch (asString(p.find) ?? "all") {
        case "code": find = "a code"; break;
        case "number": find = "a number"; break;
        case "email": find = "an email address"; break;
        case "link": find = "a web address"; break;
        case "phone": find = "a phone number"; break;
        case "between": find = t("after").trim() === "" ? "text between…" : `the text after “${cut(t("after").trim(), 20)}”`; break;
        case "pattern": find = "a pattern"; break;
        default: find = "the text";
      }
      let place: string;
      switch (asString(p.from) ?? "page") {
        case "element": place = targetName(p.target) === "" ? "…" : targetName(p.target); break;
        case "var": place = t("text").trim() === "" ? "…" : cut(t("text").trim(), 30); break;
        case "url": place = "the page address"; break;
        default: place = "the page";
      }
      const into = t("into").trim();
      const on = (asString(p.from) ?? "page") === "page" ? " on " : " in ";
      return [part("Find "), part(find, true), part(on), part(place, true), part(" into "), part(into === "" ? "…" : into, true)];
    }
    const spec = stepScraperSpec(step);
    const lines = spec.urls.split(/\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
    const start = spec.source === "here" ? "the page open now"
      : lines.length > 0 ? (lines.length > 1 ? `${cut(lines[0], 34)} and ${lines.length - 1} more` : cut(lines[0]))
      : spec.urls_file.trim() !== "" ? "addresses from a file" : "…";
    const what = spec.collect === "page" ? "whole pages" : spec.fields.length === 0 ? "no fields yet" : spec.fields.length === 1 ? "1 field" : `${spec.fields.length} fields`;
    const into = t("rows_into").trim();
    return [part("Scrape "), part(start, true), part(` (${what}) into `), part(into === "" ? "scraped" : into, true)];
  }

  /** Required fields left empty: the quick check the list shows a mark for (the full check runs before a run). */
  missing(step: Step): string[] {
    const spec = this.spec(step.type);
    if (!spec) return [`Unknown action ${step.type}`];
    const empty = (v: JSONValue | undefined): boolean => {
      if (v === undefined || v === null) return true;
      if (typeof v === "string") return v.trim() === ""; // as the runner's check: spaces alone are empty
      if (Array.isArray(v)) return v.length === 0;
      if (isJSONObject(v)) return v.by !== undefined ? !new Target(v).isFilled : Object.keys(v).length === 0;
      return false;
    };
    return spec.fields
      .filter((f) => f.required === true && this.shows(f, spec, step.p) && (f.kind === "image" ? new StepPicture(step.p[f.key]).isEmpty : empty(step.p[f.key])))
      .map((f) => f.label);
  }
}

/** What to call a step's element in the list. */
export function targetName(value: JSONValue | undefined): string {
  const s = asString(value);
  if (s !== undefined) return cut(s.trim());
  const t = new Target(value);
  const name = t.name;
  if (name) return name;
  const by = t.by;
  const c = by.find((x) => x.image === undefined) ?? by[0];
  if (!c) return "";
  if (c.image !== undefined) return new StepPicture(c.image).isEmpty ? "" : "the picture";
  for (const key of ["label", "text", "placeholder", "testid"]) {
    const v = asString(c[key]);
    if (v !== undefined) return cut(v);
  }
  const role = asString(c.role);
  if (role !== undefined) return cut(`${role} ${textOf(c.name)}`.trim());
  return cut(asString(c.css) ?? asString(c.xpath) ?? "");
}

// MARK: Typed views of a step's free-form values
// Each holds a copy of the value it was made from (Swift's value types): change it, then store `json`.

/** How a step finds its element: ways to find it, tried in order. Kept as JSON so nothing the picker returns is lost. */
export class Target {
  static readonly kinds: { key: string; label: string }[] = [
    { key: "text", label: "Text" }, { key: "label", label: "Label" }, { key: "role", label: "Role and name" }, { key: "placeholder", label: "Placeholder" },
    { key: "testid", label: "Test ID" }, { key: "css", label: "CSS selector" }, { key: "xpath", label: "XPath" },
  ];
  object: JSONObject;

  constructor(value?: JSONValue) {
    this.object = isJSONObject(value) ? cloneJSON(value) : {};
    if (asArray(this.object.by) === undefined) this.object.by = [{ css: "" }];
  }

  get json(): JSONValue {
    return this.object;
  }
  get by(): JSONObject[] {
    return (asArray(this.object.by) ?? []).filter(isJSONObject);
  }
  set by(list: JSONObject[]) {
    this.object.by = list;
  }
  get name(): string | undefined {
    return asString(this.object.name);
  }
  set name(n: string | undefined) {
    setKey(this.object, "name", n ? n : undefined);
  }
  /** Part of the address (or the name) of the frame the element is in; undefined when it isn't in a frame. */
  get frame(): string | undefined {
    const a = asArray(this.object.frame);
    if (!a) return undefined;
    return asString(member(a[0], "url")) ?? asString(member(a[0], "name")) ?? "";
  }
  set frame(f: string | undefined) {
    setKey(this.object, "frame", f === undefined ? undefined : [{ url: f }]);
  }
  get isFilled(): boolean {
    return this.by.some((c) =>
      c.image !== undefined ? !new StepPicture(c.image).isEmpty : Object.entries(c).some(([k, v]) => k !== "exact" && v !== undefined && textOf(v).trim() !== ""));
  }
  /** The ways that are pictures, by their place among all the ways. */
  get pictures(): { index: number; picture: StepPicture }[] {
    const out: { index: number; picture: StepPicture }[] = [];
    this.by.forEach((c, i) => {
      if (c.image !== undefined) out.push({ index: i, picture: new StepPicture(c.image) });
    });
    return out;
  }

  /** "image" for a picture; otherwise the kind of text the way holds. */
  static kind(cand: JSONObject): string {
    return cand.image !== undefined ? "image" : Target.kinds.find((k) => cand[k.key] !== undefined)?.key ?? "css";
  }
  /** The text a way of finding holds: the name for a role, the value otherwise. */
  static text(cand: JSONObject): string {
    const kind = Target.kind(cand);
    return textOf(cand[kind === "role" ? "name" : kind]);
  }
}

/** Conditions joined by "all" or "any". */
export class Cond {
  object: JSONObject;
  constructor(value?: JSONValue) {
    this.object = isJSONObject(value) ? cloneJSON(value) : { rows: [CondRow.blank] };
  }
  get json(): JSONValue {
    return this.object;
  }
  get rows(): JSONValue[] {
    return asArray(this.object.rows) ?? [];
  }
  set rows(r: JSONValue[]) {
    this.object.rows = r;
  }
  get any(): boolean {
    return asBool(this.object.any) ?? false;
  }
  set any(on: boolean) {
    setKey(this.object, "any", on ? true : undefined);
  }
}

export class CondRow {
  /** A fresh blank row each time it is read. */
  static get blank(): JSONValue {
    return { left: "", op: "eq", right: "" };
  }
  object: JSONObject;
  constructor(value: JSONValue) {
    this.object = isJSONObject(value) ? cloneJSON(value) : {};
  }
  get json(): JSONValue {
    return this.object;
  }
  get op(): string {
    return asString(this.object.op) ?? "eq";
  }
  set op(v: string) {
    this.object.op = v;
  }
  get left(): string {
    return textOf(this.object.left);
  }
  set left(v: string) {
    this.object.left = v;
  }
  get right(): string {
    return textOf(this.object.right);
  }
  set right(v: string) {
    this.object.right = v;
  }
  get target(): JSONValue | undefined {
    return this.object.target;
  }
  set target(v: JSONValue | undefined) {
    setKey(this.object, "target", v);
  }
  get not(): boolean {
    return asBool(this.object.not) ?? false;
  }
  set not(on: boolean) {
    setKey(this.object, "not", on ? true : undefined);
  }
}
