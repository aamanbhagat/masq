// The action catalogue (catalog.json, shared with the runner) and what the builder derives from it:
// a new step with its defaults, a step's one-line summary, which fields show.
import data from "./catalog.json";
import { Branch, Cond, CondRow, isCond, newId, Step, Target } from "./tree";

export interface Field {
  key: string; label: string; kind: string; required?: boolean; placeholder?: string; hint?: string; options?: [string, string][];
  default?: unknown; when?: { key: string; in: string[] }; long?: boolean; folder?: boolean; save?: boolean;
}
export interface BranchSpec { k: string; label: string; cond?: boolean; match?: boolean; many?: boolean; optional?: boolean }
export interface Action { type: string; group: string; label: string; summary: string; fields: Field[]; block?: boolean; branches?: BranchSpec[]; timeout?: boolean; hint?: string }

export const GROUPS = data.groups as { id: string; label: string }[];
export const ACTIONS = data.actions as unknown as Action[];
export const OPERATORS = data.operators as unknown as { value: [string, string][]; element: [string, string][]; page: [string, string][]; unary: string[] };
const BY_TYPE = new Map(ACTIONS.map((a) => [a.type, a]));

export const specOf = (type: string): Action | undefined => BY_TYPE.get(type);
export const emptyCond = (): Cond => ({ rows: [{ left: "", op: "eq", right: "" }] });
export const emptyTarget = (): Target => ({ by: [{ css: "" }] });

/** Does a field apply, given the step's other choices? */
export function shows(field: Field, spec: Action, p: Record<string, unknown>): boolean {
  if (!field.when) return true;
  const other = spec.fields.find((f) => f.key === field.when!.key);
  return field.when.in.includes(String(p[field.when.key] ?? other?.default ?? ""));
}

export function newBranch(b: BranchSpec): Branch {
  return { k: b.k, steps: [], ...(b.cond ? { cond: emptyCond() } : {}), ...(b.match ? { match: "" } : {}) };
}

/** A fresh step of a kind, with the catalogue's defaults and the branches a block always has. */
export function newStep(type: string, p: Record<string, unknown> = {}): Step {
  const spec = specOf(type);
  const defaults: Record<string, unknown> = {};
  for (const f of spec?.fields ?? []) {
    if (f.default !== undefined) defaults[f.key] = f.default;
    else if (f.kind === "cond" && f.required) defaults[f.key] = emptyCond();
  }
  const step: Step = { id: newId(), type, p: { ...defaults, ...p } };
  if (spec?.branches) step.branches = spec.branches.filter((b) => !b.optional).map(newBranch);
  return step;
}

/** The fields of a kind that name a variable the step writes. */
export const varFields = (type: string) => (specOf(type)?.fields ?? []).filter((f) => f.kind === "var" || f.kind === "vars").map((f) => f.key);

const cut = (s: string, n = 46) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function targetName(t: unknown): string {
  if (typeof t === "string") return t.trim() ? cut(t.trim()) : "";
  if (!t || typeof t !== "object") return "";
  const target = t as Target;
  if (target.name) return target.name;
  const c = target.by?.[0];
  if (!c) return "";
  return cut(c.label ?? c.text ?? c.placeholder ?? c.testid ?? (c.role ? `${c.role} ${c.name ?? ""}`.trim() : c.css ?? c.xpath ?? ""));
}

const OP_LABEL = new Map([...OPERATORS.value, ...OPERATORS.element, ...OPERATORS.page]);

export function condText(cond: Cond | undefined): string {
  if (!cond?.rows?.length) return "always";
  const parts = cond.rows.map((r) => {
    if (isCond(r)) return `(${condText(r)})`;
    const row = r as CondRow;
    if (row.op === "expr") return cut(String(row.left ?? ""), 40) || "…";
    if (!OPERATORS.element.some(([op]) => op === row.op) && !String(row.left ?? "").trim() && !String(row.right ?? "").trim()) return "…";
    const subject = OPERATORS.element.some(([op]) => op === row.op) ? targetName(row.target ?? row.left) : OPERATORS.page.some(([op]) => op === row.op) ? "" : cut(String(row.left ?? ""), 28);
    const right = OPERATORS.unary.includes(row.op) ? "" : ` ${cut(String(row.right ?? ""), 24)}`;
    return `${subject} ${OP_LABEL.get(row.op) ?? row.op}${right}`.trim();
  });
  return parts.join(cond.any ? " or " : " and ");
}

/** A step in one line: the catalogue's summary with the step's own values filled in, as [text, isValue] parts. */
export function summarize(step: Step, flowName: (id: string) => string): { text: string; value: boolean }[] {
  const spec = specOf(step.type);
  if (!spec) return [{ text: step.type, value: false }];
  if (step.type === "if") return [{ text: "If ", value: false }, { text: condText(step.branches?.[0]?.cond), value: true }];
  if (step.type === "loop") {
    const p = step.p, mode = String(p.mode ?? "times");
    if (mode === "times") return [{ text: "Repeat ", value: false }, { text: `${p.count ?? "?"}`, value: true }, { text: " times", value: false }];
    if (mode === "each") return [{ text: "For each ", value: false }, { text: String(p.as || "item"), value: true }, { text: " in ", value: false }, { text: cut(String(p.list ?? "")), value: true }];
    if (mode === "elements") return [{ text: "For each ", value: false }, { text: String(p.as || "item"), value: true }, { text: " of ", value: false }, { text: targetName(p.target) || "elements", value: true }];
    return [{ text: mode === "while" ? "While " : "Repeat until ", value: false }, { text: condText(p.cond as Cond), value: true }];
  }
  const out: { text: string; value: boolean }[] = [];
  let rest = spec.summary;
  for (const m of spec.summary.matchAll(/\{(\w+)\}/g)) {
    const [before, after] = [rest.slice(0, rest.indexOf(m[0])), rest.slice(rest.indexOf(m[0]) + m[0].length)];
    if (before) out.push({ text: before, value: false });
    const field = spec.fields.find((f) => f.key === m[1]);
    const v = step.p[m[1]];
    let text = "";
    if (field?.kind === "target") text = targetName(v);
    else if (field?.kind === "flow") text = v ? flowName(String(v)) : "";
    else if (field?.kind === "choice") text = (field.options?.find(([id]) => id === (v ?? field.default))?.[1] ?? String(v ?? "")).toLowerCase();
    else if (field?.kind === "cond") text = condText(v as Cond);
    else if (v !== undefined && v !== null && v !== "" && typeof v !== "object") text = cut(String(v));
    else if ((field?.kind === "number" || field?.kind === "seconds") && field.placeholder && /^[\d.-]+$/.test(field.placeholder)) text = field.placeholder;   // what it does when left empty
    if (text && shows(field ?? ({} as Field), spec, step.p)) out.push({ text, value: true });
    else if (field?.required && shows(field, spec, step.p)) out.push({ text: "…", value: true });
    rest = after;
  }
  if (rest.trim()) out.push({ text: rest, value: false });
  if (!out.some((x) => x.text.trim())) return [{ text: spec.label, value: false }];
  return out;
}

/** Required fields left empty: the quick check the list shows a mark for (the full check runs before a run). */
export function missing(step: Step): string[] {
  const spec = specOf(step.type);
  if (!spec) return [`Unknown action ${step.type}`];
  const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)
    || (typeof v === "object" && "by" in (v as object) && !(v as Target).by.some((c) => Object.entries(c).some(([k, x]) => k !== "exact" && String(x).trim())));
  return spec.fields.filter((f) => f.required && shows(f, spec, step.p) && empty(step.p[f.key])).map((f) => f.label);
}
