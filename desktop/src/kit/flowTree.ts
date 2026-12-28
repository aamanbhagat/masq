// Port of MasqKit/FlowTree.swift: the flow's step tree and every edit the builder makes to it. Each function returns
// a new tree and leaves its input alone, so undo is a list of earlier flows. No screens and no catalogue in here.
//
// Swift's structs were copied on every change; here unchanged steps are shared between the old tree and the new
// one, so a tree must never be changed in place: always go through these functions (or a copy from `cloneJSON`).
import { asString, cloneJSON, isJSONObject, textOf, withKey, type JSONObject, type JSONValue } from "./json.ts";

export interface ErrorPolicy {
  /** stop, continue or retry */
  mode: string;
  attempts?: number;
  delay?: number;
  /** fixed, grow or random */
  backoff?: string;
}

export interface Branch {
  k: string;
  steps: Step[];
  cond?: JSONValue;
  match?: string;
}

export interface Step {
  id: string;
  type: string;
  p: JSONObject;
  branches?: Branch[];
  disabled?: boolean;
  /** A stop point (the red dot on the step's number): a run ends after this step. */
  stop_here?: boolean;
  note?: string;
  /** Swift `LooseText`: the core may hold these as numbers; they are read and sent as text. */
  timeout?: string;
  on_error?: ErrorPolicy;
  before?: string;
  after?: string;
}

export interface FlowVar {
  name: string;
  /** text, number, bool, list, object or secret */
  type: string;
  default?: JSONValue;
  per_profile?: boolean;
  /** Only while a rename isn't saved yet: the name a per-profile variable has in the saved flow. Its values on the
   *  Data tab are kept by name, so they are found under this one until the save, when the core moves them. */
  was?: string;
}

export interface FlowSettings {
  /** careful, normal, quick or distracted */
  pace?: string;
  step_timeout?: number;
  /** stop or continue */
  on_error?: string;
  keep_open?: boolean;
  /** false: no look at a page that has just loaded before the first click on it (on when missing) */
  look_first?: boolean;
  /** pause (for the person, the default), solve (a reCAPTCHA or Turnstile, then pause), solve_go (solve, never pause) or ignore */
  bot_checks?: string;
  /** Which AI its AI steps use when they don't choose: "local", "online", an AI's id; missing for Settings → AI's. */
  ai?: string;
  /** Block images and video during this flow run to save proxy bandwidth (off by default). */
  data_saver?: boolean;
  /** What a run does when a chosen profile is busy: wait (default), pause_warmup, or fail. */
  on_busy?: "wait" | "pause_warmup" | "fail";
  /** Opt-in dead-proxy recovery: start a new sticky session or take a same-country pool spare, retry once, and log IP change. */
  proxy_recovery?: boolean;
}

export interface Flow {
  id: string;
  name: string;
  description?: string;
  /** undefined for a flow of steps; "scraper" for a scraper (one scrape step, edited on a page of its own). */
  kind?: string;
  vars: FlowVar[];
  inputs: string[];
  outputs: string[];
  settings: FlowSettings;
  steps: Step[];
}

/** A place a step can go: position `index` in branch `branch` of step `parent` (undefined for the top level). */
export interface Loc {
  parent?: string;
  branch: number;
  index: number;
}

export function newStepID(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let id = "s";
  for (let i = 0; i < 7; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

/** Swift `Step(id:type:p:branches:)`. */
export function makeStep(s: { id?: string; type: string; p?: JSONObject; branches?: Branch[] }): Step {
  const out: Step = { id: s.id ?? newStepID(), type: s.type, p: s.p ?? {} };
  if (s.branches !== undefined) out.branches = s.branches;
  return out;
}

/** Swift `Flow(name:)`. */
export function newFlow(name: string): Flow {
  return { id: "", name, vars: [], inputs: [], outputs: [], settings: { pace: "normal" }, steps: [] };
}

export function stepIsDisabled(s: Step): boolean {
  return s.disabled === true;
}

/** Swift `step.inner`: every step inside this one, at any depth. */
export function inner(s: Step): Step[] {
  return walk((s.branches ?? []).flatMap((b) => b.steps));
}

// MARK: Decoding (Swift's init(from:) defaults)

function looseText(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : textOf(v as JSONValue);
}

function opt<T>(v: T | null | undefined): T | undefined {
  return v === null ? undefined : v;
}

/** A step from JSON: a missing id gets a new one, missing settings are none. Throws when there is no type. */
export function decodeStep(raw: unknown): Step {
  if (!isJSONObject(raw) || typeof raw.type !== "string") throw new Error("A step needs a type.");
  const r = raw as Record<string, unknown>;
  const s: Step = {
    id: typeof r.id === "string" ? r.id : newStepID(),
    type: r.type as string,
    p: isJSONObject(r.p) ? (r.p as JSONObject) : {},
  };
  if (Array.isArray(r.branches)) s.branches = r.branches.map(decodeBranch);
  if (typeof r.disabled === "boolean") s.disabled = r.disabled;
  if (r.stop_here === true) s.stop_here = true;
  if (typeof r.note === "string") s.note = r.note;
  const timeout = looseText(r.timeout), before = looseText(r.before), after = looseText(r.after);
  if (timeout !== undefined) s.timeout = timeout;
  if (isJSONObject(r.on_error)) s.on_error = r.on_error as unknown as ErrorPolicy;
  if (before !== undefined) s.before = before;
  if (after !== undefined) s.after = after;
  return s;
}

export function decodeBranch(raw: unknown): Branch {
  if (!isJSONObject(raw) || typeof raw.k !== "string") throw new Error("A branch needs a k.");
  const b: Branch = { k: raw.k, steps: Array.isArray(raw.steps) ? raw.steps.map(decodeStep) : [] };
  if (raw.cond !== undefined && raw.cond !== null) b.cond = raw.cond;
  const match = matchText(raw.match);
  if (match !== undefined) b.match = match;
  return b;
}

/** A case's value as the text its box shows. A list, which a run takes too, is written as a formula. */
export function matchText(v: unknown): string | undefined {
  return Array.isArray(v) ? `{{ ${JSON.stringify(v)} }}` : looseText(v);
}

/** A flow from JSON, with Swift's defaults for whatever is missing. */
export function decodeFlow(raw: unknown): Flow {
  if (!isJSONObject(raw)) throw new Error("A flow must be an object.");
  const r = raw as Record<string, unknown>;
  const f: Flow = {
    id: typeof r.id === "string" ? r.id : "",
    name: typeof r.name === "string" ? r.name : "",
    vars: Array.isArray(r.vars) ? (r.vars as FlowVar[]).map((v) => {
      const out: FlowVar = { name: v.name, type: v.type };
      if (v.default !== undefined && v.default !== null) out.default = v.default;
      if (typeof v.per_profile === "boolean") out.per_profile = v.per_profile;
      return out;
    }) : [],
    inputs: Array.isArray(r.inputs) ? (r.inputs as string[]) : [],
    outputs: Array.isArray(r.outputs) ? (r.outputs as string[]) : [],
    settings: isJSONObject(r.settings) ? decodeSettings(r.settings) : { pace: "normal" },
    steps: Array.isArray(r.steps) ? r.steps.map(decodeStep) : [],
  };
  const description = opt(r.description as string | null | undefined), kind = opt(r.kind as string | null | undefined);
  if (description !== undefined) f.description = description;
  if (kind !== undefined) f.kind = kind;
  return f;
}

function decodeSettings(o: JSONObject): FlowSettings {
  const s: FlowSettings = {};
  if (typeof o.pace === "string") s.pace = o.pace;
  if (typeof o.step_timeout === "number") s.step_timeout = o.step_timeout;
  if (typeof o.on_error === "string") s.on_error = o.on_error;
  if (typeof o.keep_open === "boolean") s.keep_open = o.keep_open;
  if (typeof o.look_first === "boolean") s.look_first = o.look_first;
  if (typeof o.bot_checks === "string") s.bot_checks = o.bot_checks;
  if (typeof o.ai === "string" && o.ai !== "") s.ai = o.ai;
  return s;
}

// MARK: Reading the tree

/** Every step in the tree, parents before children. */
export function walk(steps: Step[]): Step[] {
  return steps.flatMap((s) => [s, ...walk((s.branches ?? []).flatMap((b) => b.steps))]);
}

export function findStep(steps: Step[], id: string): Step | undefined {
  for (const s of steps) {
    if (s.id === id) return s;
    for (const b of s.branches ?? []) {
      const hit = findStep(b.steps, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Where a step is. */
export function locate(steps: Step[], id: string, parent?: string, branch = 0): Loc | undefined {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.id === id) return { parent, branch, index: i };
    const bs = s.branches ?? [];
    for (let b = 0; b < bs.length; b++) {
      const hit = locate(bs[b].steps, id, s.id, b);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** The steps at a place's list: the top level, or one branch of a block. */
function listAt(steps: Step[], loc: Loc): Step[] | undefined {
  if (loc.parent === undefined) return steps;
  const bs = findStep(steps, loc.parent)?.branches;
  if (!bs || loc.branch < 0 || loc.branch >= bs.length) return undefined;
  return bs[loc.branch].steps;
}

/** Is `id` the step `inside` or somewhere within it? */
export function within(steps: Step[], id: string, inside: string): boolean {
  const top = findStep(steps, inside);
  if (!top) return false;
  return top.id === id || inner(top).some((s) => s.id === id);
}

/** The chosen steps without any that sit inside another chosen step, in the order they appear. */
export function roots(steps: Step[], ids: string[]): Step[] {
  const chosen = new Set(ids);
  const out: Step[] = [];
  const visit = (list: Step[]) => {
    for (const s of list) {
      if (chosen.has(s.id)) out.push(s);
      else for (const b of s.branches ?? []) visit(b.steps);
    }
  };
  visit(steps);
  return out;
}

// MARK: Editing the tree

/** Rebuilds the tree with the list at (`parent`, `branch`) replaced by `f(list)`. */
function editList(steps: Step[], parent: string | undefined, branch: number, f: (list: Step[]) => Step[]): Step[] {
  if (parent === undefined) return f(steps);
  return steps.map((s) => {
    const bs = s.branches;
    if (!bs) return s;
    return {
      ...s,
      branches: bs.map((b, i) => ({
        ...b,
        steps: s.id === parent ? (i === branch ? f(b.steps) : b.steps) : editList(b.steps, parent, branch, f),
      })),
    };
  });
}

/** Rebuilds the tree with one step replaced by `f(step)`. `f` must return a new step, not change the one it gets. */
export function update(steps: Step[], id: string, f: (s: Step) => Step): Step[] {
  return steps.map((s) => {
    if (s.id === id) return f(s);
    const bs = s.branches;
    if (!bs) return s;
    return { ...s, branches: bs.map((b) => ({ ...b, steps: update(b.steps, id, f) })) };
  });
}

export function setParam(steps: Step[], id: string, key: string, value: JSONValue | undefined): Step[] {
  return update(steps, id, (s) => ({ ...s, p: withKey(s.p, key, value) }));
}

export function insert(steps: Step[], at: Loc, added: Step[]): Step[] {
  return editList(steps, at.parent, at.branch, (list) => {
    const i = Math.min(Math.max(0, at.index), list.length);
    return [...list.slice(0, i), ...added, ...list.slice(i)];
  });
}

export function remove(steps: Step[], ids: string[]): Step[] {
  const gone = new Set(ids);
  const prune = (list: Step[]): Step[] =>
    list.filter((s) => !gone.has(s.id)).map((s) => {
      const bs = s.branches;
      if (!bs) return s;
      return { ...s, branches: bs.map((b) => ({ ...b, steps: prune(b.steps) })) };
    });
  return prune(steps);
}

/** Moves steps to a place. Returns the tree unchanged when the place is inside one of the steps being moved. */
export function move(steps: Step[], ids: string[], to: Loc): Step[] {
  const moving = roots(steps, ids);
  if (moving.length === 0) return steps;
  const parent = to.parent;
  if (parent !== undefined && moving.some((m) => within(steps, parent, m.id))) return steps;
  const target = listAt(steps, to);
  if (!target) return steps;
  // Taking the steps out shifts later places in the same list down.
  const movingIDs = new Set(moving.map((m) => m.id));
  const before = target.slice(0, Math.max(0, to.index)).filter((s) => movingIDs.has(s.id)).length;
  return insert(remove(steps, moving.map((m) => m.id)), { parent: to.parent, branch: to.branch, index: to.index - before }, moving);
}

/** The same tree with an id of its own for every step: a step whose id an earlier step has gets that id with "-2",
 *  "-3"… added. Recordings made before 0.3.7 numbered their steps from 1 each time, so a flow recorded into twice
 *  holds steps that share an id, and to the editor those are one step. The ids depend only on the tree, so a flow
 *  loaded again gets the same ones. */
export function uniqueIDs(steps: Step[]): Step[] {
  const taken = new Set(walk(steps).map((s) => s.id));
  const seen = new Set<string>();
  const fix = (list: Step[]): Step[] =>
    list.map((step) => {
      let id = step.id;
      if (seen.has(step.id)) {
        let n = 2;
        while (taken.has(`${step.id}-${n}`)) n++;
        id = `${step.id}-${n}`;
        taken.add(id);
      }
      seen.add(step.id);
      const out: Step = id === step.id ? { ...step } : { ...step, id };
      if (step.branches) out.branches = step.branches.map((b) => ({ ...b, steps: fix(b.steps) }));
      return out;
    });
  return fix(steps);
}

// MARK: Flows as files

/** What an exported file holds: a flow and every flow it runs, so it works wherever it is imported. */
export interface FlowFile {
  masq: string;
  version: number;
  flows: Flow[];
}

export class NotAFlowFile extends Error {
  constructor() {
    super("That isn't a flow exported from Masq.");
    this.name = "NotAFlowFile";
  }
}

function mapSteps(steps: Step[], change: (s: Step) => Step): Step[] {
  return steps.map((step) => {
    const s = change(step);
    if (!s.branches) return s;
    return { ...s, branches: s.branches.map((b) => ({ ...b, steps: mapSteps(b.steps, change) })) };
  });
}

/** Swift `flowFile(for:among:)`: a flow as a file's text, with the flows its Run flow steps use. Secret variables go
 *  without their values: a password typed while recording stays on this computer. */
export function flowFile(flow: Flow, all: Flow[]): string {
  const out: Flow[] = [];
  const add = (f: Flow) => {
    if (out.some((o) => o.id === f.id)) return;
    const kept = cloneJSON(f);
    for (const v of kept.vars) if (v.type === "secret") delete v.default;
    out.push(kept);
    for (const step of walk(f.steps)) {
      if (step.type !== "call") continue;
      const called = all.find((o) => o.id === asString(step.p.flow));
      if (called) add(called);
    }
  };
  add(flow);
  const file: FlowFile = { masq: "flows", version: 1, flows: out };
  return JSON.stringify(sorted(file), null, 2);
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (typeof v === "object" && v !== null) {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) o[k] = sorted(x);
    }
    return o;
  }
  return v;
}

/** Swift `flows(inFile:taken:)`: the flows in an exported file's text, ready to save as new ones: new ids (their Run
 *  flow steps follow), names not in `taken`, and an id of its own for every step. Throws NotAFlowFile. */
export function flowsInFile(text: string, taken: string[]): Flow[] {
  let file: FlowFile;
  try {
    const raw = JSON.parse(text) as unknown;
    if (!isJSONObject(raw) || typeof raw.masq !== "string" || typeof raw.version !== "number" || !Array.isArray(raw.flows)) throw new NotAFlowFile();
    file = { masq: raw.masq, version: raw.version, flows: raw.flows.map(decodeFlow) };
  } catch {
    throw new NotAFlowFile();
  }
  if (file.masq !== "flows" || file.flows.length === 0) throw new NotAFlowFile();
  // Every flow in the file is a new one, whatever its id (a file put together by hand may give two the same, or none).
  // A Run flow step follows an id only one flow in the file had.
  const fresh = file.flows.map(() => crypto.randomUUID().toLowerCase());
  const ids = new Map<string, string>();
  const shared = new Set<string>();
  file.flows.forEach((old, i) => {
    if (old.id === "") return;
    if (!ids.has(old.id)) ids.set(old.id, fresh[i]);
    else shared.add(old.id);
  });
  for (const id of shared) ids.delete(id);
  const names = new Set(taken);
  return file.flows.map((old, i) => {
    const flow: Flow = { ...old, id: fresh[i] };
    const base = old.name === "" ? "Imported flow" : old.name;
    let name = base, n = 2;
    while (names.has(name)) {
      name = `${base} ${n}`;
      n++;
    }
    names.add(name);
    flow.name = name;
    flow.steps = uniqueIDs(mapSteps(old.steps, (step) => {
      const to = step.type === "call" ? ids.get(asString(step.p.flow) ?? "") : undefined;
      if (to === undefined) return step;
      return { ...step, p: { ...step.p, flow: to } };
    }));
    return flow;
  });
}

/** A copy with fresh ids all the way down. */
export function clone(step: Step): Step {
  const copy: Step = { ...cloneJSON(step), id: newStepID() };
  if (step.branches) copy.branches = step.branches.map((b) => ({ ...cloneJSON(b), steps: b.steps.map(clone) }));
  return copy;
}

/** Copies the chosen steps, right after the last of them. Returns the tree and the copies' ids. */
export function duplicate(steps: Step[], ids: string[]): [Step[], string[]] {
  const picked = roots(steps, ids);
  const last = picked[picked.length - 1];
  const at = last ? locate(steps, last.id) : undefined;
  if (!last || !at) return [steps, []];
  const copies = picked.map(clone);
  return [insert(steps, { parent: at.parent, branch: at.branch, index: at.index + 1 }, copies), copies.map((c) => c.id)];
}

/** Puts the chosen steps (which must sit next to each other in one list) inside a new block, in its first branch. */
export function wrap(steps: Step[], ids: string[], block: Step): Step[] {
  const picked = roots(steps, ids);
  const first = picked[0];
  const at = first ? locate(steps, first.id) : undefined;
  const branches = block.branches;
  if (!first || !at || !branches || branches.length === 0) return steps;
  const places = picked.map((s) => locate(steps, s.id)).filter((l): l is Loc => l !== undefined);
  const siblings = places.length === picked.length && places.every((l) => l.parent === at.parent && l.branch === at.branch);
  const indices = places.map((l) => l.index).sort((a, b) => a - b);
  // Next to each other, too: wrapping A and B of A, X, B would move X after them.
  if (!siblings || indices[indices.length - 1] - indices[0] !== indices.length - 1) return steps;
  const filled: Step = { ...block, branches: branches.map((b, i) => (i === 0 ? { ...b, steps: picked } : b)) };
  return insert(remove(steps, picked.map((s) => s.id)), at, [filled]);
}

/** Replaces a block by the steps of all its branches, in order. */
export function unwrap(steps: Step[], id: string): Step[] {
  const at = locate(steps, id);
  const branches = findStep(steps, id)?.branches;
  if (!at || !branches) return steps;
  return insert(remove(steps, [id]), at, branches.flatMap((b) => b.steps));
}

export function addBranch(steps: Step[], id: string, branch: Branch, index?: number): Step[] {
  return update(steps, id, (s) => {
    const bs = [...(s.branches ?? [])];
    bs.splice(Math.min(index ?? bs.length, bs.length), 0, branch);
    return { ...s, branches: bs };
  });
}

/** Removes a branch; its steps go with it. */
export function removeBranch(steps: Step[], id: string, index: number): Step[] {
  return update(steps, id, (s) => {
    if (!s.branches || index < 0 || index >= s.branches.length) return s;
    return { ...s, branches: s.branches.filter((_, i) => i !== index) };
  });
}

/** `change` gets a copy of the branch to change in place (Swift's inout). */
export function setBranch(steps: Step[], id: string, index: number, change: (b: Branch) => void): Step[] {
  return update(steps, id, (s) => {
    if (!s.branches || index < 0 || index >= s.branches.length) return s;
    return {
      ...s,
      branches: s.branches.map((b, i) => {
        if (i !== index) return b;
        const copy = cloneJSON(b);
        change(copy);
        return copy;
      }),
    };
  });
}

// MARK: What the list shows

/** One line of the step list (Swift `enum Row`). */
export type Row =
  | { kind: "step"; step: Step; depth: number; number: number; loc: Loc }
  /** A branch's heading: Else, Case, If it fails. */
  | { kind: "branch"; owner: Step; branch: number; depth: number }
  /** "Nothing here yet": a place to drop into an empty branch. */
  | { kind: "empty"; owner: Step; branch: number; depth: number }
  | { kind: "end"; owner: Step; depth: number };

/** Swift `row.id`. */
export function rowId(r: Row): string {
  switch (r.kind) {
    case "step":
      return r.step.id;
    case "branch":
      return `${r.owner.id}-b${r.branch}`;
    case "empty":
      return `${r.owner.id}-e${r.branch}`;
    case "end":
      return `${r.owner.id}-end`;
  }
}

/** Swift `row.step`: the step of a step row. */
export function rowStep(r: Row): Step | undefined {
  return r.kind === "step" ? r.step : undefined;
}

/** The tree as the rows of the list, top to bottom. A collapsed block shows only its own row. */
export function rows(steps: Step[], collapsed: Set<string> = new Set()): Row[] {
  const out: Row[] = [];
  let n = 0;
  const visit = (list: Step[], depth: number, parent: string | undefined, branch: number) => {
    list.forEach((step, index) => {
      n++;
      out.push({ kind: "step", step, depth, number: n, loc: { parent, branch, index } });
      const branches = step.branches;
      if (!branches || branches.length === 0) return; // no branches (a file may say []): no End
      if (collapsed.has(step.id)) {
        n += inner(step).length;
        return;
      }
      branches.forEach((b, bi) => {
        // The first branch reads from the block's own row.
        if (bi > 0 || !["body", "then", "try"].includes(b.k)) out.push({ kind: "branch", owner: step, branch: bi, depth });
        if (b.steps.length === 0) out.push({ kind: "empty", owner: step, branch: bi, depth: depth + 1 });
        else visit(b.steps, depth + 1, step.id, bi);
      });
      out.push({ kind: "end", owner: step, depth });
    });
  };
  visit(steps, 0, undefined, 0);
  return out;
}

/** Where a step dropped on the line just above row `i` goes (`i` may be one past the last row). Every line between
 *  two rows is exactly one place, because a block's End is a row of its own: above the End is "inside, at the end";
 *  below it is "after the block". */
export function dropLoc(list: Row[], i: number, steps: Step[]): Loc {
  if (i < 0 || i >= list.length) return { branch: 0, index: steps.length };
  const row = list[i];
  switch (row.kind) {
    case "step":
      return row.loc;
    case "empty":
      return { parent: row.owner.id, branch: row.branch, index: 0 };
    case "branch":
      if (row.branch === 0) return { parent: row.owner.id, branch: 0, index: 0 }; // under the block's own row
      return { parent: row.owner.id, branch: row.branch - 1, index: row.owner.branches?.[row.branch - 1].steps.length ?? 0 };
    case "end": {
      const branches = row.owner.branches;
      if (!branches || branches.length === 0) {
        const at = locate(steps, row.owner.id);
        return at ? { parent: at.parent, branch: at.branch, index: at.index + 1 } : { branch: 0, index: steps.length };
      }
      return { parent: row.owner.id, branch: branches.length - 1, index: branches[branches.length - 1].steps.length };
    }
  }
}

/** One place up or down for a step, stepping into and out of blocks the way the list reads. */
export function nudge(steps: Step[], id: string, dir: number): Step[] {
  const at = locate(steps, id);
  const siblings = at ? listAt(steps, at) : undefined;
  if (!at || !siblings) return steps;
  const parent = at.parent !== undefined ? findStep(steps, at.parent) : undefined;
  if (dir < 0) {
    if (at.index > 0) {
      const prev = siblings[at.index - 1];
      const bs = prev.branches;
      if (bs && bs.length > 0) {
        // into the end of the block above
        return move(steps, [id], { parent: prev.id, branch: bs.length - 1, index: bs[bs.length - 1].steps.length });
      }
      return move(steps, [id], { parent: at.parent, branch: at.branch, index: at.index - 1 });
    }
    const bs = parent?.branches;
    if (!parent || !bs) return steps;
    if (at.branch > 0) return move(steps, [id], { parent: parent.id, branch: at.branch - 1, index: bs[at.branch - 1].steps.length });
    const out = locate(steps, parent.id); // out, above the block
    return out ? move(steps, [id], out) : steps;
  }
  if (at.index < siblings.length - 1) {
    const next = siblings[at.index + 1];
    if (next.branches && next.branches.length > 0) return move(steps, [id], { parent: next.id, branch: 0, index: 0 }); // into the block below
    return move(steps, [id], { parent: at.parent, branch: at.branch, index: at.index + 2 });
  }
  const bs = parent?.branches;
  if (!parent || !bs) return steps;
  if (at.branch < bs.length - 1) return move(steps, [id], { parent: parent.id, branch: at.branch + 1, index: 0 });
  const out = locate(steps, parent.id);
  if (!out) return steps;
  return move(steps, [id], { parent: out.parent, branch: out.branch, index: out.index + 1 }); // out, below the block
}

// MARK: Helpers the screens share

/** Every variable a flow's steps write to, so pickers can offer it. `varFields` names a step kind's fields that hold
 *  a variable name. */
export function writtenVars(steps: Step[], varFields: (type: string) => string[]): string[] {
  const out: string[] = [];
  const add = (name: string | undefined) => {
    if (name && !out.includes(name)) out.push(name);
  };
  for (const s of walk(steps)) {
    for (const key of varFields(s.type)) {
      const v = s.p[key];
      if (typeof v === "string") add(v);
      else if (isJSONObject(v)) for (const x of Object.values(v)) add(asString(x));
    }
    const mode = asString(s.p.mode);
    if (s.type === "loop" && (mode === "each" || mode === "elements")) add(asString(s.p.as) || "item");
    if (s.type === "try") add(asString(s.p.as) || "error");
    if (s.type === "define") blockInputs(s).forEach(add);
  }
  return out;
}

// MARK: Named blocks

/** A Block step's input names, from its comma-separated list (as the runner reads them). */
export function blockInputs(step: Step): string[] {
  return textOf(step.p.inputs).split(/[,\s]+/).filter((s) => s !== "");
}

/** The flow's named blocks, in order, for a Run block step to choose from. Blocks switched off can't be run. */
export function blocks(steps: Step[]): { name: string; inputs: string[] }[] {
  const out: { name: string; inputs: string[] }[] = [];
  for (const s of walk(steps)) {
    if (s.type !== "define" || s.disabled === true) continue;
    const name = textOf(s.p.name).trim();
    if (name !== "" && !out.some((o) => o.name === name)) out.push({ name, inputs: blockInputs(s) });
  }
  return out;
}

/** A run can't start at a named block or inside one: a block runs only when a Run block step calls it. */
export function canRunFrom(steps: Step[], id: string): boolean {
  return !walk(steps).some((s) => s.type === "define" && within(steps, id, s.id));
}

/** The Run block steps that run the block called `name`, which follow it when it is renamed; none when another block
 *  has that name too. Taken once, as renaming starts: the name passes through "" and through other blocks' names while
 *  it is typed, and the callers must neither be lost nor handed to another block on the way. */
export function callers(steps: Step[], name: string): string[] {
  const n = name.trim();
  const all = walk(steps);
  if (n === "" || all.filter((s) => s.type === "define" && s.disabled !== true && textOf(s.p.name).trim() === n).length !== 1) return [];
  return all.filter((s) => s.type === "run_block" && textOf(s.p.block).trim() === n).map((s) => s.id);
}

/** A Block renamed: its callers (from `callers`, taken before the first keystroke) run it by its new name. */
export function renameBlock(steps: Step[], ids: string[], to: string): Step[] {
  let out = steps;
  for (const id of ids) out = setParam(out, id, "block", to.trim());
  return out;
}

/** Applies one edit from the recorder to the steps being recorded. `at` says where new steps go; the place that
 *  follows is returned. */
export function applyRecorded(steps: Step[], e: { op: string; step?: Step; id?: string; p?: JSONObject; at: Loc }): [Step[], Loc] {
  const { op, step, id, p } = e;
  let at = e.at;
  if (op === "add" && step) {
    // The block being recorded into was deleted meanwhile: the steps go on at the end of the flow instead of nowhere.
    // So was the branch (an Else taken away).
    const owner = at.parent !== undefined ? findStep(steps, at.parent) : undefined;
    if (at.parent !== undefined && (owner === undefined || (owner.branches ?? [])[at.branch] === undefined)) at = { branch: 0, index: steps.length };
    return [insert(steps, at, [step]), { parent: at.parent, branch: at.branch, index: at.index + 1 }];
  }
  if (op === "update" && id !== undefined) {
    return [update(steps, id, (s) => (p ? { ...s, p } : s)), at];
  }
  // A step recorded as one kind that turned out to be another (the phone recorder's tap that opened an app), in place.
  if (op === "replace" && id !== undefined && step) {
    return [update(steps, id, (s) => ({ ...s, type: step.type, p: step.p })), at];
  }
  if (op === "remove" && id !== undefined) {
    const was = locate(steps, id);
    const back = was && was.parent === at.parent && was.branch === at.branch && was.index < at.index ? 1 : 0;
    return [remove(steps, [id]), { parent: at.parent, branch: at.branch, index: at.index - back }];
  }
  return [steps, at];
}
