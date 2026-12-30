// The AI flow maker's pure side: the reference to every action that Claude is given, the edits it asks for applied to
// a flow (each batch checked first and applied whole or not at all), what changed, pictures and secrets kept out of
// what it is sent, and what a chat costs. No screens and no requests in here (those are app/AiModel.ts).
import Anthropic from "@anthropic-ai/sdk";
import { isCoreClaudeError } from "./claudeStream.ts";
import type { Action, Catalog, Field } from "./catalog.ts";
import { deepEqual, errorText } from "./format.ts";
import { findStep, insert, locate, matchText, move, newStepID, remove, roots, walk, type Branch, type ErrorPolicy, type Flow, type FlowVar, type Loc, type Step } from "./flowTree.ts";
import { cloneJSON, isJSONObject, textOf, type JSONObject, type JSONValue } from "./json.ts";

// MARK: The reference Claude is given

function fieldText(f: Field): string {
  let s = `${f.key} (${f.kind}`;
  if (f.required === true) s += ", required";
  if (f.options) s += `: ${f.options.map((o) => (o.value === "" ? '""' : o.value)).join("|")}`;
  if (f.default !== undefined) s += `, default ${JSON.stringify(f.default)}`;
  if (f.when) s += `, only when ${f.when.key} is ${f.when.in.map((v) => String(v)).join("/")}`;
  s += `) "${f.label}"`;
  if (f.hint) s += ` (${f.hint.length > 170 ? f.hint.slice(0, 167) + "…" : f.hint})`;
  return s;
}

/** Every action a flow can use, grouped as the builder shows them: its type, fields (kind, choices, defaults, when
 *  they apply) and branches. The same text every time for the same catalogue, so it can sit in the cached prompt. */
export function catalogReference(cat: Catalog): string {
  const lines: string[] = [];
  for (const g of cat.groups) {
    const acts = cat.actions.filter((a) => a.group === g.id && a.hidden !== true);
    if (acts.length === 0) continue;
    lines.push(`### ${g.label}`);
    for (const a of acts) {
      let line = `- ${a.type}: ${a.label}.`;
      if (a.fields.length > 0) line += ` p: ${a.fields.map(fieldText).join("; ")}.`;
      if (a.branches) {
        line += ` Branches: ${a.branches.map((b) => {
          const flags = [b.cond ? "cond" : "", b.match ? "match" : "", b.many ? "many" : "", b.optional ? "optional" : ""].filter((x) => x !== "");
          return `${b.k}${flags.length > 0 ? ` (${flags.join(", ")})` : ""}`;
        }).join(", ")}.`;
      }
      if (a.hint) line += ` ${a.hint}`;
      lines.push(line);
    }
  }
  const ops = cat.operators;
  lines.push("### Condition operators");
  lines.push(`- Comparing values (left, op, right): ${ops.value.map((c) => c.value).join(", ")}.`);
  lines.push(`- About an element (op, target): ${ops.element.map((c) => c.value).join(", ")}; has_text also takes right.`);
  lines.push(`- About the page (op, right): ${ops.page.map((c) => c.value).join(", ")}.`);
  lines.push('- An expression that is true or false: {"op": "expr", "left": "count > 3 and not done"} (no braces).');
  lines.push(`- Operators that take no right side: ${ops.unary.join(", ")}.`);
  return lines.join("\n");
}

// MARK: Pictures and secrets, kept out of what Claude sees

const MARK = /^\[(picture|secret) #(\d+)\]$/;

/** Swaps a step picture's image data and a secret variable's value for short markers in what Claude is sent, and puts
 *  them back in whatever it sends back. One per chat, so a marker means the same thing for the whole chat. */
export class Stash {
  private byMarker = new Map<string, JSONValue>();
  private byValue = new Map<string, string>();

  private marker(kind: "picture" | "secret", value: JSONValue): string {
    const key = kind + "\u0000" + JSON.stringify(value);
    let m = this.byValue.get(key);
    if (m === undefined) {
      m = `[${kind} #${this.byMarker.size + 1}]`;
      this.byValue.set(key, m);
      this.byMarker.set(m, cloneJSON(value));
    }
    return m;
  }

  /** A copy with every picture's `png` replaced by a marker. */
  hide(v: JSONValue): JSONValue {
    if (Array.isArray(v)) return v.map((x) => this.hide(x));
    if (isJSONObject(v)) {
      const out: JSONObject = {};
      for (const [k, x] of Object.entries(v)) out[k] = k === "png" && typeof x === "string" && x.length > 40 ? this.marker("picture", x) : this.hide(x);
      return out;
    }
    return v;
  }

  /** A secret's value, as a marker. */
  secret(value: JSONValue): string {
    return this.marker("secret", value);
  }

  /** Is a secret's marker anywhere in `v`? */
  holdsSecret(v: JSONValue | undefined): boolean {
    if (typeof v === "string") return v.startsWith("[secret ") && this.byMarker.has(v);
    if (Array.isArray(v)) return v.some((x) => this.holdsSecret(x));
    return isJSONObject(v) && Object.values(v).some((x) => this.holdsSecret(x));
  }

  /** A copy with every marker turned back into what it stood for. */
  restore(v: JSONValue): JSONValue {
    if (typeof v === "string") return MARK.test(v) && this.byMarker.has(v) ? cloneJSON(this.byMarker.get(v) as JSONValue) : v;
    if (Array.isArray(v)) return v.map((x) => this.restore(x));
    if (isJSONObject(v)) {
      const out: JSONObject = {};
      for (const [k, x] of Object.entries(v)) out[k] = this.restore(x);
      return out;
    }
    return v;
  }
}

/** A flow as Claude is shown it: everything a run needs, with pictures and secret values swapped for markers. */
export function flowForAI(flow: Flow, stash: Stash): JSONObject {
  const vars = flow.vars.map((v) => {
    const out: JSONObject = { name: v.name, type: v.type };
    if (v.default !== undefined) out.default = v.type === "secret" && textOf(v.default) !== "" ? stash.secret(v.default) : v.default;
    if (v.per_profile === true) out.per_profile = true;
    return out;
  });
  const out: JSONObject = { id: flow.id, name: flow.name };
  if (flow.description) out.description = flow.description;
  out.vars = vars;
  out.inputs = flow.inputs;
  out.outputs = flow.outputs;
  out.settings = cloneJSON(flow.settings) as unknown as JSONObject;
  out.steps = stash.hide(cloneJSON(flow.steps) as unknown as JSONValue);
  return out;
}

// MARK: Checking a step

export class EditError extends Error {}

const META = new Set(["type", "id", "p", "branches", "note", "disabled", "timeout", "on_error", "stop_here", "before", "after"]);
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const WAYS = ["text", "label", "role", "placeholder", "testid", "css", "xpath", "image"];
const VAR_TYPES = ["text", "number", "bool", "list", "object", "secret"];

function closest(name: string, among: string[]): string[] {
  const n = name.toLowerCase();
  const scored = among.map((a) => {
    const x = a.toLowerCase();
    const score = x === n ? 0 : x.includes(n) || n.includes(x) ? 1 : x.split("_").some((p) => n.includes(p) && p.length > 2) ? 2 : 9;
    return { a, score };
  });
  return scored.filter((s) => s.score < 9).sort((p, q) => p.score - q.score).slice(0, 4).map((s) => s.a);
}

/** Shown with a refused target, so the AI sees the form it needs (small local models learn it from this). */
const TARGET_EXAMPLE = 'For example {"by": [{"placeholder": "Search"}, {"role": "combobox", "name": "Search"}], "name": "Search box"}.';

/** A target in the form a run reads: a CSS selector as text, or {"by": [ways…], "name"?, "frame"?}. Loose forms Claude
 *  may write (a single way, a list of ways) are put in that form. */
function normTarget(v: JSONValue, where: string): JSONValue {
  if (typeof v === "string") {
    if (v.trim() === "") throw new EditError(`${where}: the element is empty.`);
    return v;
  }
  let t: JSONObject;
  if (Array.isArray(v)) t = { by: v };
  else if (isJSONObject(v)) t = v.by === undefined && WAYS.some((w) => v[w] !== undefined) ? { by: [v] } : cloneJSON(v);
  else throw new EditError(`${where}: an element is a CSS selector or {"by": [...]}.`);
  const by = t.by;
  if (!Array.isArray(by) || by.length === 0) throw new EditError(`${where}: an element needs "by", a list of ways to find it. ${TARGET_EXAMPLE}`);
  for (const way of by) {
    if (!isJSONObject(way) || !WAYS.some((w) => way[w] !== undefined)) {
      throw new EditError(`${where}: each way of finding an element is an object with one of ${WAYS.join(", ")} and its value (got ${JSON.stringify(way).slice(0, 80)}). ${TARGET_EXAMPLE}`);
    }
    if (way.role !== undefined && typeof way.name !== "string" && way.name !== undefined) throw new EditError(`${where}: a role's name is text.`);
  }
  return t;
}

function normCond(v: JSONValue, cat: Catalog, where: string): JSONValue {
  const c: JSONObject = Array.isArray(v) ? { rows: v } : isJSONObject(v) ? cloneJSON(v) : {};
  if (!Array.isArray(c.rows)) throw new EditError(`${where}: a condition is {"rows": [...], "any"?: true}.`);
  const ops = cat.operators;
  const known = new Set([...ops.value, ...ops.element, ...ops.page].map((o) => o.value).concat(["expr"]));
  c.rows = c.rows.map((row, i) => {
    if (!isJSONObject(row)) throw new EditError(`${where}, row ${i + 1}: a row is an object.`);
    if (Array.isArray(row.rows)) return normCond(row, cat, `${where}, row ${i + 1}`);
    const op = typeof row.op === "string" ? row.op : "eq";
    if (!known.has(op)) throw new EditError(`${where}, row ${i + 1}: there is no operator "${op}". Use one of ${[...known].join(", ")}.`);
    const out: JSONObject = { ...row, op };
    if (ops.isElement(op)) {
      const t = row.target ?? row.left;
      if (t === undefined || t === null || t === "") throw new EditError(`${where}, row ${i + 1}: "${op}" needs the element as "target".`);
      out.target = normTarget(t, `${where}, row ${i + 1}`);
      delete out.left;
    }
    return out;
  });
  return c;
}

/** A step's values checked against its action: unknown keys dropped (with a warning), loose forms put right, wrong
 *  choices refused. */
function normParams(spec: Action, p: JSONObject, cat: Catalog, where: string, warnings: string[]): JSONObject {
  const out: JSONObject = {};
  for (const [key, raw] of Object.entries(p)) {
    if (raw === undefined) continue;
    const f = spec.fields.find((x) => x.key === key);
    if (!f) {
      warnings.push(`${where}: ${spec.type} has no "${key}", so it was left out. Its fields are ${spec.fields.map((x) => x.key).join(", ") || "none"}.`);
      continue;
    }
    let v: JSONValue = raw;
    const label = `${where}, ${key}`;
    if (v === null) continue;
    switch (f.kind) {
      case "choice": {
        if (typeof v === "boolean" || typeof v === "number") v = String(v);
        const allowed = (f.options ?? []).map((o) => o.value);
        if (typeof v !== "string" || (allowed.length > 0 && !allowed.includes(v))) {
          throw new EditError(`${label}: ${JSON.stringify(v)} isn't a choice here. Use one of ${allowed.map((a) => JSON.stringify(a)).join(", ")}.`);
        }
        break;
      }
      case "choices": {
        const allowed = (f.options ?? []).map((o) => o.value);
        const list = typeof v === "string" ? v.split(",").map((x) => x.trim()).filter((x) => x !== "") : v;
        if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || (allowed.length > 0 && !allowed.includes(x)))) {
          throw new EditError(`${label}: a list of choices from ${allowed.join(", ")}.`);
        }
        v = list;
        break;
      }
      case "bool":
        if (v === "true" || v === "false") v = v === "true";
        if (typeof v !== "boolean") throw new EditError(`${label}: true or false.`);
        break;
      case "number":
      case "seconds":
        if (typeof v !== "number" && typeof v !== "string") throw new EditError(`${label}: a number${f.kind === "seconds" ? ", or a range such as \"2-5\"" : ""}, or {{ an expression }}.`);
        break;
      case "var": {
        if (typeof v !== "string") throw new EditError(`${label}: a variable's name.`);
        const name = v.replace(/^\{\{\s*|\s*\}\}$/g, "").trim();
        if (name !== "" && !VAR_NAME.test(name)) throw new EditError(`${label}: "${v}" isn't a variable name (letters, digits and _, not starting with a digit).`);
        v = name;
        break;
      }
      case "vars":
        if (!isJSONObject(v) || Object.values(v).some((x) => typeof x !== "string")) throw new EditError(`${label}: {"output name": "variable name", …}.`);
        break;
      case "map":
        if (!isJSONObject(v)) throw new EditError(`${label}: {"name": "value", …}.`);
        break;
      case "target":
        v = normTarget(v, label);
        break;
      case "cond":
        v = normCond(v, cat, label);
        break;
      case "ai":
        if (typeof v !== "string" || !/^(|flow|local|online|claude|chat|c_[0-9a-f]{8})$/.test(v)) {
          throw new EditError(`${label}: "" (the flow's choice), "chat" (ask Claude chat via MCP), "local" (on this computer), "online", or leave it for the person to pick an AI by name.`);
        }
        if (v === "" || v === "flow") continue;
        break;
      case "flow":
      case "block":
        if (typeof v !== "string") throw new EditError(`${label}: ${f.kind === "flow" ? "the flow's id" : "the block's name"}.`);
        break;
      default:
        break;
    }
    out[key] = v;
  }
  return out;
}

function normPolicy(v: JSONValue, where: string): ErrorPolicy {
  if (!isJSONObject(v) || typeof v.mode !== "string" || !["stop", "continue", "retry"].includes(v.mode)) {
    throw new EditError(`${where}: on_error is {"mode": "stop"|"continue"|"retry", "attempts"?, "delay"?, "backoff"?: "fixed"|"grow"|"random"}.`);
  }
  const out: ErrorPolicy = { mode: v.mode };
  if (typeof v.attempts === "number") out.attempts = v.attempts;
  if (typeof v.delay === "number") out.delay = v.delay;
  if (typeof v.backoff === "string") out.backoff = v.backoff;
  return out;
}

/** Ids already in use, so a new step never takes one. */
type Taken = Set<string>;

function freshID(taken: Taken, wanted?: unknown): string {
  if (typeof wanted === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(wanted) && !taken.has(wanted)) {
    taken.add(wanted);
    return wanted;
  }
  let id = newStepID();
  while (taken.has(id)) id = newStepID();
  taken.add(id);
  return id;
}

function normBranch(spec: Action, raw: unknown, cat: Catalog, taken: Taken, where: string, warnings: string[]): Branch {
  if (!isJSONObject(raw) || typeof raw.k !== "string") throw new EditError(`${where}: a branch is {"k": …, "steps": [...]}.`);
  const bspec = spec.branches?.find((b) => b.k === raw.k);
  if (!bspec) throw new EditError(`${where}: ${spec.type} has no branch "${raw.k}". Its branches are ${(spec.branches ?? []).map((b) => b.k).join(", ")}.`);
  const b = cat.newBranch(bspec);
  if (bspec.cond === true && raw.cond !== undefined && raw.cond !== null) b.cond = normCond(raw.cond, cat, `${where} (${raw.k}), cond`);
  if (bspec.match === true && raw.match !== undefined && raw.match !== null) b.match = matchText(raw.match);
  const steps = raw.steps === undefined ? [] : raw.steps;
  if (!Array.isArray(steps)) throw new EditError(`${where} (${raw.k}): "steps" is a list.`);
  b.steps = steps.map((s, i) => normStep(s, cat, taken, `${where} (${raw.k}) step ${i + 1}`, warnings));
  return b;
}

function sortBranches(spec: Action, list: Branch[], where: string): Branch[] {
  const order = (spec.branches ?? []).map((b) => b.k);
  const sorted = [...list].sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k));
  for (const bs of spec.branches ?? []) {
    const n = sorted.filter((b) => b.k === bs.k).length;
    if (n > 1 && bs.many !== true) throw new EditError(`${where}: ${spec.type} can have only one "${bs.k}" branch.`);
  }
  return sorted;
}

/** One step as Claude wrote it, checked and in the builder's form. `keep`: the id it keeps (a replaced step's). */
export function normStep(raw0: unknown, cat: Catalog, taken: Taken, where: string, warnings: string[], keep?: string): Step {
  let raw = raw0;
  // Loose forms, put right: the action and its values wrapped in "step", values under "params" or "parameters".
  if (isJSONObject(raw) && typeof raw.type !== "string" && isJSONObject(raw.step) && typeof raw.step.type === "string") {
    const { step, ...rest } = raw;
    const inner = step as JSONObject;
    raw = { ...rest, ...inner, p: { ...(isJSONObject(rest.p) ? rest.p : {}), ...(isJSONObject(inner.p) ? inner.p : {}) } };
  }
  if (isJSONObject(raw) && raw.p === undefined) {
    const values = isJSONObject(raw.params) ? raw.params : isJSONObject(raw.parameters) ? raw.parameters : undefined;
    if (values) raw = { ...raw, p: values };
  }
  if (!isJSONObject(raw) || typeof raw.type !== "string") {
    throw new EditError(`${where}: a step is {"type": …, "p": {…}}, for example {"type": "goto", "p": {"url": "https://example.com"}}.`);
  }
  const spec = cat.spec(raw.type);
  if (!spec) {
    const near = closest(raw.type, cat.actions.map((a) => a.type));
    throw new EditError(`${where}: there is no action "${raw.type}".${near.length > 0 ? ` Did you mean ${near.join(", ")}?` : ""}`);
  }
  const given: JSONObject = isJSONObject(raw.p) ? cloneJSON(raw.p) : {};
  // Values written beside "type" instead of inside "p" are taken as the step's values.
  for (const [k, v] of Object.entries(raw)) if (!META.has(k) && spec.fields.some((f) => f.key === k) && given[k] === undefined) given[k] = cloneJSON(v);
  const p = normParams(spec, given, cat, `${where} (${spec.type})`, warnings);
  const base = cat.newStep(spec.type, p);
  const step: Step = { ...base, id: keep ?? freshID(taken, raw.id) };
  if (Array.isArray(raw.branches)) {
    if (!spec.branches) throw new EditError(`${where}: ${spec.type} isn't a block, so it has no branches.`);
    step.branches = sortBranches(spec, raw.branches.map((b, i) => normBranch(spec, b, cat, taken, `${where} branch ${i + 1}`, warnings)), where);
  } else if (raw.branches !== undefined && raw.branches !== null) {
    throw new EditError(`${where}: "branches" is a list.`);
  }
  if (typeof raw.note === "string" && raw.note.trim() !== "") step.note = raw.note;
  if (raw.disabled === true) step.disabled = true;
  if (raw.stop_here === true) step.stop_here = true;
  if (typeof raw.timeout === "number" || (typeof raw.timeout === "string" && raw.timeout.trim() !== "")) step.timeout = textOf(raw.timeout);
  if (raw.on_error !== undefined && raw.on_error !== null) step.on_error = normPolicy(raw.on_error, `${where} on_error`);
  for (const k of ["before", "after"] as const) {
    const v = raw[k];
    if (typeof v === "number" || (typeof v === "string" && PAUSE.test(v))) step[k] = textOf(v);
    else if (typeof v === "string" && v.trim() !== "") {
      warnings.push(`${where}: a step's "${k}" is a pause in seconds, so "${v}" was left out. To place steps, give the edit itself "after" or "before" a step id.`);
    }
  }
  return step;
}

// MARK: Applying edits

export interface EditResult {
  flow: Flow;
  /** Ids of steps added, changed (their own values; not counting steps inside them) and removed. */
  added: string[];
  changed: string[];
  removed: string[];
  warnings: string[];
}

function branchIndex(step: Step, spec: Action | undefined, branch: JSONValue | undefined, cat: Catalog, where: string, create: boolean): [Step, number] {
  const list = step.branches ?? [];
  if (list.length === 0 && !spec?.branches) throw new EditError(`${where}: ${step.type} isn't a block, so nothing goes inside it.`);
  if (branch === undefined || branch === null) return [step, 0];
  if (typeof branch === "number") {
    if (!Number.isInteger(branch) || branch < 0 || branch >= list.length) throw new EditError(`${where}: the block has ${list.length} branches, numbered from 0.`);
    return [step, branch];
  }
  if (typeof branch !== "string") throw new EditError(`${where}: "branch" is a number (from 0) or a branch's name.`);
  const i = list.findIndex((b) => b.k === branch);
  if (i >= 0) return [step, i];
  const bspec = spec?.branches?.find((b) => b.k === branch);
  if (!bspec || !create) throw new EditError(`${where}: the block has no "${branch}" branch. It has ${list.map((b) => b.k).join(", ") || "none"}.`);
  // An optional branch (Else, Catch, Finally) the block doesn't have yet is added where it belongs.
  const added = sortBranches(spec as Action, [...list, cat.newBranch(bspec)], where);
  const next = { ...step, branches: added };
  return [next, added.findIndex((b) => b.k === branch && !list.includes(b))];
}

/** Where steps go: after or before a step, inside a block's branch (at `index`, or at the end), or at the end of the
 *  flow. May give a new tree, when the branch named had to be added first. */
function place(steps: Step[], op: JSONObject, cat: Catalog, where: string): [Step[], Loc] {
  if (typeof op.after === "string") {
    const at = locate(steps, op.after);
    if (!at) throw new EditError(`${where}: there is no step "${op.after}".`);
    return [steps, { ...at, index: at.index + 1 }];
  }
  if (typeof op.before === "string") {
    const at = locate(steps, op.before);
    if (!at) throw new EditError(`${where}: there is no step "${op.before}".`);
    return [steps, at];
  }
  if (typeof op.inside === "string") {
    const host = findStep(steps, op.inside);
    if (!host) throw new EditError(`${where}: there is no step "${op.inside}".`);
    const [changed, b] = branchIndex(host, cat.spec(host.type), op.branch, cat, where, true);
    const next = changed === host ? steps : replaceStep(steps, host.id, changed);
    const len = changed.branches?.[b]?.steps.length ?? 0;
    const index = typeof op.index === "number" ? Math.max(0, Math.min(len, Math.floor(op.index))) : len;
    return [next, { parent: host.id, branch: b, index }];
  }
  if (op.at_start === true) return [steps, { branch: 0, index: 0 }];
  return [steps, { branch: 0, index: steps.length }];
}

function replaceStep(steps: Step[], id: string, next: Step): Step[] {
  return steps.map((s) => {
    if (s.id === id) return next;
    if (!s.branches) return s;
    return { ...s, branches: s.branches.map((b) => ({ ...b, steps: replaceStep(b.steps, id, next) })) };
  });
}

function stepList(v: JSONValue | undefined, where: string): JSONValue[] {
  if (!Array.isArray(v) || v.length === 0) throw new EditError(`${where}: "steps" is a list of steps.`);
  return v;
}

function idList(op: JSONObject, where: string): string[] {
  const ids = Array.isArray(op.ids) ? op.ids : typeof op.id === "string" ? [op.id] : undefined;
  if (!ids || ids.length === 0 || ids.some((x) => typeof x !== "string")) throw new EditError(`${where}: "ids" is a list of step ids.`);
  return ids as string[];
}

function normVars(v: JSONValue, stash: Stash | undefined, before: FlowVar[]): FlowVar[] {
  if (!Array.isArray(v)) throw new EditError('flow: "vars" is a list of {"name", "type", "default"?, "per_profile"?}.');
  const names = new Set<string>();
  return v.map((raw, i) => {
    if (!isJSONObject(raw) || typeof raw.name !== "string" || !VAR_NAME.test(raw.name)) throw new EditError(`flow: variable ${i + 1} needs a name (letters, digits and _).`);
    if (names.has(raw.name)) throw new EditError(`flow: two variables are called ${raw.name}.`);
    names.add(raw.name);
    const type = typeof raw.type === "string" ? raw.type : "text";
    if (!VAR_TYPES.includes(type)) throw new EditError(`flow: variable ${raw.name}'s type is one of ${VAR_TYPES.join(", ")}.`);
    // As another type its value would be in the next thing Claude is sent.
    if (type !== "secret" && stash?.holdsSecret(raw.default)) throw new EditError(`flow: ${raw.name} holds a secret value, so its type stays "secret".`);
    const out: FlowVar = { name: raw.name, type };
    if (raw.default !== undefined && raw.default !== null) out.default = stash ? stash.restore(raw.default) : raw.default;
    if (raw.per_profile === true) out.per_profile = true;
    // A rename not saved yet keeps the name the Data tab's values are under; one Claude makes says it in "was".
    const was = before.find((b) => b.name === raw.name)?.was ?? (typeof raw.was === "string" && before.some((b) => b.name === raw.was) ? raw.was : undefined);
    if (was !== undefined && was !== raw.name) out.was = was;
    return out;
  });
}

function names(v: JSONValue, what: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !VAR_NAME.test(x))) throw new EditError(`flow: "${what}" is a list of variable names.`);
  return v as string[];
}

const EDIT_OPS = ["add", "update", "replace", "delete", "move", "add_branch", "set_branch", "remove_branch", "flow", "replace_all"];
/** Where an add or a move puts steps: kept on the edit when a step is turned into one. */
const PLACE_KEYS = ["after", "before", "inside", "branch", "index", "at_start"];
/** A step's own "before" and "after" are pauses in seconds ("2", "1-3"); a step id there means where it goes. */
const PAUSE = /^\s*\d+(\.\d+)?(\s*-\s*\d+(\.\d+)?)?\s*$/;
const isPlace = (k: string, v: JSONValue) => PLACE_KEYS.includes(k) && !((k === "after" || k === "before") && (typeof v === "number" || PAUSE.test(textOf(v))));

/** JSON text, or JSON text with closing brackets left over after its first whole value ("[…]}]"): those extra
 *  closers are dropped. Anything else that doesn't parse throws. */
function parseClosed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    let depth = 0;
    let inText = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inText) {
        if (c === "\\") i++;
        else if (c === '"') inText = false;
      } else if (c === '"') inText = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        depth--;
        if (depth === 0) {
          if (/^[\]}\s]+$/.test(text.slice(i + 1))) return JSON.parse(text.slice(0, i + 1));
          break;
        }
      }
    }
    throw err;
  }
}

/** Loose forms of an edit list, put right (smaller models write them; nothing is guessed): the list sent as JSON text,
 *  one edit not in a list, an edit named by its key ({"replace_all": {"steps": […]}}), {"op": "goto", …} or a bare
 *  step for adding that step, and one step as "step" instead of "steps" (with the edit's own "id" and "p" taken as
 *  the step's). */
export function looseOps(ops: unknown, cat: Catalog): unknown {
  // As text: once, twice (a JSON string of JSON), or with its quotes escaped (\" for ").
  for (let i = 0; i < 3 && typeof ops === "string"; i++) {
    const text: string = ops;
    try {
      ops = parseClosed(text);
    } catch {
      try {
        ops = parseClosed(text.replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
      } catch {
        return text;
      }
    }
  }
  if (isJSONObject(ops as JSONValue)) ops = [ops as JSONValue];
  if (!Array.isArray(ops)) return ops;
  return ops.map((raw) => {
    if (!isJSONObject(raw)) return raw;
    let e: JSONObject = raw;
    if (typeof e.op !== "string") {
      const named = Object.keys(e).filter((k) => EDIT_OPS.includes(k));
      if (named.length === 1) {
        const { [named[0]]: inner, ...rest } = e;
        e = { ...rest, op: named[0], ...(isJSONObject(inner) ? inner : Array.isArray(inner) ? { steps: inner } : {}) };
      } else if (typeof e.type === "string" && cat.spec(e.type)) {
        const place = Object.fromEntries(Object.entries(e).filter(([k, v]) => isPlace(k, v)));
        const step = Object.fromEntries(Object.entries(e).filter(([k, v]) => !isPlace(k, v)));
        e = { op: "add", ...place, steps: [step] };
      }
    } else if (!EDIT_OPS.includes(e.op) && cat.spec(e.op)) {
      const { op, ...rest } = e;
      const step: JSONObject = { type: op };
      const edit: JSONObject = { op: "add" };
      for (const [k, v] of Object.entries(rest)) (isPlace(k, v) ? edit : step)[k] = v;
      e = { ...edit, steps: [step] };
    }
    if ((e.op === "add" || e.op === "replace_all") && e.steps === undefined && isJSONObject(e.step)) {
      const { step, id, p, type, ...rest } = e;
      const one: JSONObject = { ...(step as JSONObject) };
      if (typeof one.type !== "string" && typeof type === "string") one.type = type;
      if (one.id === undefined && typeof id === "string") one.id = id;
      if (isJSONObject(p)) one.p = { ...p, ...(isJSONObject(one.p) ? one.p : {}) };
      e = { ...rest, steps: [one] };
    }
    return e;
  });
}

/** The batch of edits Claude asked for, applied to a copy of the flow. Any edit that can't be made throws an EditError
 *  saying which and why, and then none of them is made. */
export function applyEdits(flow: Flow, rawOps: unknown, cat: Catalog, stash?: Stash): EditResult {
  const ops = looseOps(rawOps, cat);
  if (typeof ops === "string") throw new EditError('"ops" is a JSON list of edits, not text: this text isn\'t valid JSON (check that every { and [ is closed once, in the right place). Send [{"op": "add", "steps": […]}] as the list itself, not inside quotes.');
  if (!Array.isArray(ops) || ops.length === 0) throw new EditError('"ops" is a list of edits.');
  const warnings: string[] = [];
  let next: Flow = cloneJSON(flow);
  let steps = next.steps;
  const taken: Taken = new Set(walk(steps).map((s) => s.id));
  ops.forEach((rawOp, i) => {
    if (!isJSONObject(rawOp) || typeof rawOp.op !== "string") throw new EditError(`Edit ${i + 1}: each edit is {"op": …}.`);
    const where = `Edit ${i + 1} (${rawOp.op})`;
    // A variable's value is put back in normVars. In a step the real one would be shown with the flow from then on.
    if (rawOp.op !== "flow" && stash?.holdsSecret(rawOp)) throw new EditError(`${where}: [secret #n] stands for a value you aren't shown, so it can't go into a step. Use its variable there: {{ name }}.`);
    const op = (rawOp.op !== "flow" && stash ? stash.restore(rawOp) : rawOp) as JSONObject;
    switch (op.op) {
      case "add": {
        const added = stepList(op.steps, where).map((s, j) => normStep(s, cat, taken, `${where}, step ${j + 1}`, warnings));
        const [tree, at] = place(steps, op, cat, where);
        steps = insert(tree, at, added);
        break;
      }
      case "update": {
        const id = typeof op.id === "string" ? op.id : "";
        const old = findStep(steps, id);
        if (!old) throw new EditError(`${where}: there is no step "${id}".`);
        const spec = cat.spec(old.type);
        if (!spec) throw new EditError(`${where}: the step's action "${old.type}" is unknown.`);
        let s: Step = cloneJSON(old);
        if (op.p !== undefined) {
          if (!isJSONObject(op.p)) throw new EditError(`${where}: "p" is an object of the values to change (null takes one out).`);
          const merged: JSONObject = op.replace_p === true ? {} : cloneJSON(s.p);
          for (const [k, v] of Object.entries(op.p)) {
            if (v === null) delete merged[k];
            else merged[k] = v;
          }
          s.p = normParams(spec, merged, cat, `${where} (${old.type})`, warnings);
        }
        if (op.branches !== undefined) {
          if (!Array.isArray(op.branches) || !spec.branches) throw new EditError(`${where}: "branches" is a list, for a block.`);
          // The whole branches are replaced: the ids of the steps in them now are free for the steps sent back (Claude
          // sends them with their ids), as in "replace".
          for (const inner of walk(old.branches?.flatMap((b) => b.steps) ?? [])) taken.delete(inner.id);
          s.branches = sortBranches(spec, op.branches.map((b, j) => normBranch(spec, b, cat, taken, `${where} branch ${j + 1}`, warnings)), where);
        }
        if (op.note !== undefined) {
          if (op.note === null || op.note === "") delete s.note;
          else s.note = textOf(op.note);
        }
        if (op.disabled !== undefined) {
          if (op.disabled === true) s.disabled = true;
          else delete s.disabled;
        }
        if (op.stop_here !== undefined) {
          if (op.stop_here === true) s.stop_here = true;
          else delete s.stop_here;
        }
        if (op.timeout !== undefined) {
          if (op.timeout === null || op.timeout === "") delete s.timeout;
          else s.timeout = textOf(op.timeout);
        }
        if (op.on_error !== undefined) {
          if (op.on_error === null) delete s.on_error;
          else s.on_error = normPolicy(op.on_error, where);
        }
        steps = replaceStep(steps, id, s);
        break;
      }
      case "replace": {
        const id = typeof op.id === "string" ? op.id : "";
        const old = findStep(steps, id);
        if (!old) throw new EditError(`${where}: there is no step "${id}".`);
        // The step's own id stays; ids of steps inside the one it replaces are free for its new inner steps.
        for (const s of walk(old.branches?.flatMap((b) => b.steps) ?? [])) taken.delete(s.id);
        steps = replaceStep(steps, id, normStep(op.step, cat, taken, where, warnings, id));
        break;
      }
      case "delete": {
        const ids = idList(op, where);
        const missing = ids.filter((x) => !findStep(steps, x));
        if (missing.length > 0) throw new EditError(`${where}: there is no step ${missing.map((m) => `"${m}"`).join(", ")}.`);
        steps = remove(steps, ids);
        break;
      }
      case "move": {
        const ids = idList(op, where);
        const missing = ids.filter((x) => !findStep(steps, x));
        if (missing.length > 0) throw new EditError(`${where}: there is no step ${missing.map((m) => `"${m}"`).join(", ")}.`);
        if ([op.after, op.before, op.inside].some((x) => typeof x === "string" && ids.includes(x))) throw new EditError(`${where}: a step can't move next to or into itself.`);
        const [tree, at] = place(steps, op, cat, where);
        const moved = move(tree, ids, at);
        if (moved === tree) throw new EditError(`${where}: steps can't move inside themselves.`);
        steps = moved;
        break;
      }
      case "add_branch":
      case "set_branch":
      case "remove_branch": {
        const id = typeof op.id === "string" ? op.id : "";
        const host = findStep(steps, id);
        if (!host) throw new EditError(`${where}: there is no step "${id}".`);
        const spec = cat.spec(host.type);
        if (!spec?.branches) throw new EditError(`${where}: ${host.type} isn't a block.`);
        let s: Step = cloneJSON(host);
        if (op.op === "add_branch") {
          const b = normBranch(spec, { k: op.k ?? null, cond: op.cond ?? null, match: op.match ?? null, steps: op.steps ?? [] }, cat, taken, where, warnings);
          const list = [...(s.branches ?? [])];
          if (typeof op.index === "number") list.splice(Math.max(0, Math.min(list.length, op.index)), 0, b);
          else list.push(b);
          s.branches = sortBranches(spec, list, where);
        } else {
          const [, bi] = branchIndex(s, spec, op.branch, cat, where, false);
          const list = [...(s.branches ?? [])];
          if (op.op === "remove_branch") {
            const bspec = spec.branches.find((b) => b.k === list[bi].k);
            const left = list.filter((b) => b.k === list[bi].k).length;
            if (bspec && bspec.optional !== true && !(bspec.many === true && left > 1)) throw new EditError(`${where}: ${host.type} always has its "${list[bi].k}" branch.`);
            list.splice(bi, 1);
          } else {
            const b = { ...list[bi] };
            const bspec = spec.branches.find((x) => x.k === b.k);
            if (op.cond !== undefined) {
              if (bspec?.cond !== true) throw new EditError(`${where}: the "${b.k}" branch has no condition.`);
              b.cond = normCond(op.cond, cat, `${where}, cond`);
            }
            if (op.match !== undefined) {
              if (bspec?.match !== true) throw new EditError(`${where}: the "${b.k}" branch has no value to match.`);
              b.match = matchText(op.match) ?? "";
            }
            list[bi] = b;
          }
          s.branches = list;
        }
        steps = replaceStep(steps, id, s);
        break;
      }
      case "flow": {
        if (op.name !== undefined) {
          if (typeof op.name !== "string" || op.name.trim() === "") throw new EditError(`${where}: the flow's name is text.`);
          next.name = op.name.trim();
        }
        if (op.description !== undefined) {
          if (op.description === null || op.description === "") delete next.description;
          else next.description = textOf(op.description);
        }
        if (op.vars !== undefined) next.vars = normVars(op.vars, stash, flow.vars);
        if (op.inputs !== undefined) next.inputs = names(op.inputs, "inputs");
        if (op.outputs !== undefined) next.outputs = names(op.outputs, "outputs");
        if (op.settings !== undefined) {
          if (!isJSONObject(op.settings)) throw new EditError(`${where}: "settings" is {"pace"?, "step_timeout"?, "on_error"?, "keep_open"?, "look_first"?, "bot_checks"?, "ai"?}.`);
          const st = op.settings;
          const s = { ...next.settings };
          if (st.pace !== undefined) {
            if (!["careful", "normal", "quick", "distracted"].includes(textOf(st.pace))) throw new EditError(`${where}: pace is careful, normal, quick or distracted.`);
            s.pace = textOf(st.pace);
          }
          if (st.step_timeout !== undefined) {
            if (st.step_timeout === null) delete s.step_timeout;
            else if (typeof st.step_timeout !== "number" || st.step_timeout <= 0) throw new EditError(`${where}: step_timeout is seconds, above 0.`);
            else s.step_timeout = st.step_timeout;
          }
          if (st.on_error !== undefined) {
            if (!["stop", "continue"].includes(textOf(st.on_error))) throw new EditError(`${where}: on_error is stop or continue.`);
            s.on_error = textOf(st.on_error);
          }
          if (st.keep_open !== undefined) {
            if (typeof st.keep_open !== "boolean") throw new EditError(`${where}: keep_open is true or false.`);
            s.keep_open = st.keep_open;
          }
          if (st.look_first !== undefined) {
            if (typeof st.look_first !== "boolean") throw new EditError(`${where}: look_first is true or false.`);
            if (st.look_first) delete s.look_first;
            else s.look_first = false;
          }
          if (st.bot_checks !== undefined) {
            if (st.bot_checks === null || textOf(st.bot_checks) === "pause") delete s.bot_checks;
            else if (["solve", "solve_go", "ignore"].includes(textOf(st.bot_checks))) s.bot_checks = textOf(st.bot_checks);
            else throw new EditError(`${where}: bot_checks is pause, solve, solve_go or ignore.`);
          }
          if (st.ai !== undefined) {
            const a = st.ai === null ? "" : textOf(st.ai);
            if (!/^(|local|online|claude|c_[0-9a-f]{8})$/.test(a)) throw new EditError(`${where}: ai is "local", "online", or null for Settings → AI's choice.`);
            if (a === "") delete s.ai;
            else s.ai = a;
          }
          next.settings = s;
        }
        break;
      }
      case "replace_all": {
        const list = Array.isArray(op.steps) ? op.steps : undefined;
        if (!list) throw new EditError(`${where}: "steps" is the whole list of steps.`);
        const fresh: Taken = new Set();
        steps = list.map((s, j) => normStep(s, cat, fresh, `${where}, step ${j + 1}`, warnings));
        taken.clear();
        for (const id of fresh) taken.add(id);
        break;
      }
      default:
        throw new EditError(`${where}: unknown edit. Use add, update, replace, delete, move, add_branch, set_branch, remove_branch, flow or replace_all.`);
    }
  });
  next = { ...next, steps };
  const d = describeChanges(flow.steps, steps);
  return { flow: next, ...d, warnings };
}

// MARK: What changed

function own(s: Step): string {
  const { branches, ...rest } = s;
  return JSON.stringify({ ...rest, branches: branches?.map((b) => ({ k: b.k, cond: b.cond ?? null, match: b.match ?? null })) ?? null });
}

/** Steps added, changed (their own values, or their branches' conditions) and removed between two trees, by id. */
export function describeChanges(before: Step[], after: Step[]): { added: string[]; changed: string[]; removed: string[] } {
  const was = new Map(walk(before).map((s) => [s.id, s]));
  const now = new Map(walk(after).map((s) => [s.id, s]));
  const added: string[] = [], changed: string[] = [], removed: string[] = [];
  for (const [id, s] of now) {
    const old = was.get(id);
    if (!old) added.push(id);
    else if (own(old) !== own(s)) changed.push(id);
  }
  for (const id of was.keys()) if (!now.has(id)) removed.push(id);
  // A step that only moved counts as changed, so the person sees where it went: it is in another block or branch,
  // or out of order with the steps that stayed beside it. Steps added or removed around it don't move it.
  const home = (tree: Step[], id: string) => {
    const l = locate(tree, id);
    return l ? `${l.parent ?? ""}/${l.branch}` : "";
  };
  const lists = new Map<string, [string[], string[]]>();
  for (const id of now.keys()) {
    if (!was.has(id) || changed.includes(id)) continue;
    const h = home(after, id);
    if (h !== home(before, id)) {
      const parent = locate(after, id)?.parent;
      if (parent === undefined || !added.includes(parent)) changed.push(id);
      continue;
    }
    if (!lists.has(h)) lists.set(h, [[], []]);
  }
  const order = (tree: Step[], h: string): string[] => {
    const [parent, branch] = h.split("/");
    const list = parent === "" ? tree : findStep(tree, parent)?.branches?.[Number(branch)]?.steps ?? [];
    return list.map((s) => s.id).filter((id) => was.has(id) && now.has(id) && home(before, id) === home(after, id));
  };
  for (const h of lists.keys()) {
    const a = order(before, h), b = order(after, h);
    const keep = lcs(a, b);
    for (const id of b) if (!keep.has(id) && !changed.includes(id)) changed.push(id);
  }
  return { added, changed, removed };
}

/** The longest run of ids in the same order in both lists. */
function lcs(a: string[], b: string[]): Set<string> {
  const n = a.length, m = b.length;
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = new Set<string>();
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.add(a[i]); i++; j++; }
    else if (t[i + 1][j] >= t[i][j + 1]) i++;
    else j++;
  }
  return out;
}

// MARK: Checking a whole flow

/** Problems in a flow's form that the runner's check doesn't look for: unknown actions, choices that aren't
 *  choices, branches a block doesn't have, conditions it can't read. Each with its step. */
export function formProblems(flow: Flow, cat: Catalog): { step: string; message: string }[] {
  const out: { step: string; message: string }[] = [];
  for (const s of walk(flow.steps)) {
    try {
      const raw = cloneJSON(s) as unknown as JSONObject;
      if (raw.branches) raw.branches = (raw.branches as JSONObject[]).map((b) => ({ ...b, steps: [] }));
      normStep(raw, cat, new Set(), `Step ${s.id}`, [], s.id);
    } catch (e) {
      if (e instanceof EditError) out.push({ step: s.id, message: e.message });
      else throw e;
    }
  }
  return out;
}

/** Secret variables the steps use that have no value anywhere: no default, not passed in by a caller, not filled per
 *  profile on the Data tab. A run types nothing for them (a sign-in that fails quietly), so check_flow tells Claude. */
export function emptySecrets(flow: Flow): { step: string; message: string }[] {
  const used = JSON.stringify(flow.steps);
  const out: { step: string; message: string }[] = [];
  for (const v of flow.vars ?? []) {
    if (v.type !== "secret" || v.per_profile || (flow.inputs ?? []).includes(v.name)) continue;
    if (v.default !== undefined && v.default !== null && textOf(v.default) !== "") continue;
    const name = v.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\{\\{[^}]*\\b${name}\\b[^}]*\\}\\}`).test(used)) continue;
    out.push({
      step: "flow",
      message: `The secret variable ${v.name} has no value, so a run types nothing for it. If the person gave you the value, put it as the variable's default (Masq keeps it hidden). If not, ask them, or mark it per_profile and tell them to fill it in on the Data tab.`,
    });
  }
  return out;
}

// MARK: Trying steps

/** A step with no stop point on it or on any step inside it. */
function withoutStopPoints(s: Step): Step {
  const { stop_here: _off, ...rest } = s;
  return rest.branches ? { ...rest, branches: rest.branches.map((b) => ({ ...b, steps: b.steps.map(withoutStopPoints) })) } : rest;
}

/** The steps Claude asked to try, as a flow to run: those steps (blocks whole), in the flow's order, with the flow's
 *  blocks (define steps) so Run block steps find them, and no stop points in them (the person's stop points are for
 *  their own runs; a part tried on its own runs to its end). No `ids`: the whole flow, stop points kept. */
export function trialFlow(f: Flow, ids: string[] | undefined): Flow {
  if (!ids || ids.length === 0) return f;
  const missing = ids.filter((id) => !findStep(f.steps, id));
  if (missing.length > 0) throw new EditError(`There is no step ${missing.join(", ")} in ${f.name}.`);
  const chosen: Step[] = roots(f.steps, ids);
  const order = walk(f.steps).map((s) => s.id);
  chosen.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));
  const defines = f.steps.filter((s) => s.type === "define" && !chosen.includes(s));
  return { ...f, steps: [...defines, ...chosen].map(withoutStopPoints) };
}

// MARK: Cost

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  // Models a refused request can be handed to by the API's own fallback.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
};

/** What one request cost, in US dollars, at the model's list prices (cache writes at 1.25 times the input price).
 *  A model Masq has no price for is priced as Claude Opus 5.5. */
export function costOf(model: string, u: TokenUsage): number {
  let price = PRICES[model] ?? PRICES["claude-opus-5-5"];
  const write = u.cache_creation_input_tokens ?? 0, read = u.cache_read_input_tokens ?? 0;
  // Claude Haiku 5.5 costs five times as much for a prompt over 100K tokens.
  if (model === "claude-haiku-5-5" && u.input_tokens + write + read > 100_000) price = { input: 0.5, output: 2.5, cacheRead: 0.05 };
  return (u.input_tokens * price.input + write * price.input * 1.25 + read * price.cacheRead + u.output_tokens * price.output) / 1_000_000;
}

/** Usage as a reply gives it: with `iterations`, one entry per model that ran (a model that refused, then the one
 *  the API handed the request to), each with its own tokens; the top-level numbers are only the last one's. */
export interface ReplyUsage extends TokenUsage {
  iterations?: ({ type: string; model?: string | null } & TokenUsage)[] | null;
}

/** What a whole reply cost: every model that ran for it at its own price (a refusal part-way is billed too), or the
 *  top-level usage at `model`'s price when the reply has no breakdown. */
export function costOfReply(model: string, u: ReplyUsage): number {
  const runs = (u.iterations ?? []).filter((it) => it.type === "message" || it.type === "fallback_message");
  if (runs.length === 0) return costOf(model, u);
  return runs.reduce((sum, it) => sum + costOf(it.model || model, it), 0);
}

// MARK: Errors

/** What went wrong with a request to Claude, in words for the person. */
export function claudeError(e: unknown): string {
  if (isCoreClaudeError(e)) {
    const s = e.status;
    const t = e.errorType ?? "";
    const said = e.apiMessage ?? e.message;
    if (s === 401 || t === "authentication_error") return "Claude didn't accept the API key. Check it in Settings → AI.";
    if (s === 403 || t === "permission_error") return "This API key can't use that model. Pick another model in Settings → AI, or check the key's workspace.";
    if (s === 404 || t === "not_found_error") return "This API key can't find that model. Pick another model in Settings → AI.";
    if (s === 402 || t === "billing_error") return "The Claude account behind this key is out of credit. Add credit at platform.claude.com.";
    if (s === 429 || t === "rate_limit_error") return "Too many requests for this API key just now. Wait a minute and try again.";
    if (s === 413) return "This chat has grown too big to send (it holds many pictures of pages). Start a New Chat from the … menu.";
    if (s === 400 || t === "invalid_request_error") {
      if (/credit balance|billing/i.test(said)) return "The Claude account behind this key is out of credit. Add credit at platform.claude.com.";
      if (/prompt is too long|too many images|context window/i.test(said)) return "This chat has grown too long for Claude. Start a New Chat from the … menu.";
      return `Claude couldn't take the request: ${said}`;
    }
    if (s === 529 || t === "overloaded_error") return "Claude is overloaded just now. Try again in a few minutes.";
    if (e.connectionError) return "Couldn't reach Claude. Check the internet connection and try again.";
    if (s !== undefined && s >= 500) return "Claude's service had a problem. Try again in a moment.";
    if (/tool parameter JSON/i.test(e.message)) return "Claude's reply came back garbled. Press Go On to try again.";
    if (s !== undefined) return `Claude answered with an error (${s}): ${said}`;
    return errorText(e);
  }
  if (e instanceof Anthropic.AuthenticationError) return "Claude didn't accept the API key. Check it in Settings → AI.";
  if (e instanceof Anthropic.PermissionDeniedError) return "This API key can't use that model. Pick another model in Settings → AI, or check the key's workspace.";
  if (e instanceof Anthropic.NotFoundError) return "This API key can't find that model. Pick another model in Settings → AI.";
  if (e instanceof Anthropic.PaymentRequiredError || (e instanceof Anthropic.APIError && e.type === "billing_error")) {
    return "The Claude account behind this key is out of credit. Add credit at platform.claude.com.";
  }
  if (e instanceof Anthropic.RateLimitError) return "Too many requests for this API key just now. Wait a minute and try again.";
  if (e instanceof Anthropic.ContentTooLargeError) return "This chat has grown too big to send (it holds many pictures of pages). Start a New Chat from the … menu.";
  if (e instanceof Anthropic.BadRequestError) {
    const said = e.apiMessage ?? errorText(e);
    if (/credit balance|billing/i.test(said)) return "The Claude account behind this key is out of credit. Add credit at platform.claude.com.";
    if (/prompt is too long|too many images|context window/i.test(said)) return "This chat has grown too long for Claude. Start a New Chat from the … menu.";
    return `Claude couldn't take the request: ${said}`;
  }
  if (e instanceof Anthropic.OverloadedError) return "Claude is overloaded just now. Try again in a few minutes.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check the internet connection and try again.";
  if (e instanceof Anthropic.InternalServerError) return "Claude's service had a problem. Try again in a moment.";
  if (e instanceof Anthropic.APIError) return `Claude answered with an error${e.status ? ` (${e.status})` : ""}: ${e.apiMessage ?? errorText(e)}`;
  // A tool call whose input came back as broken JSON: the SDK's message holds the whole input, too long to show.
  if (e instanceof Anthropic.AnthropicError && /tool parameter JSON/i.test(e.message)) return "Claude's reply came back garbled. Press Go On to try again.";
  return errorText(e);
}

/** The fix for an error is in Settings → AI (the key, or the model it may use). */
export function claudeErrorInSettings(e: unknown): boolean {
  if (isCoreClaudeError(e)) {
    return e.status === 401 || e.status === 403 || e.status === 404
      || e.errorType === "authentication_error" || e.errorType === "permission_error" || e.errorType === "not_found_error";
  }
  return e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError;
}

/** "$0.42" or "<$0.01". */
export function dollars(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

/** The same flow, with no change but the ones Claude made, is it unchanged? (Key order aside.) */
export function sameFlow(a: Flow, b: Flow): boolean {
  return deepEqual(a, b);
}
