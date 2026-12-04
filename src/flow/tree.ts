// The flow's step tree and every edit the builder makes to it. Pure: each function returns a new tree
// and leaves its input alone, so undo is a list of earlier trees. No UI and no catalogue in here.

export type Cand = Partial<Record<"testid" | "role" | "name" | "label" | "placeholder" | "text" | "xpath" | "css", string>> & { exact?: boolean };
export interface Target { by: Cand[]; frame?: { name?: string; url?: string; css?: string }[]; nth?: number; name?: string }
export interface CondRow { left?: unknown; op: string; right?: unknown; target?: unknown; not?: boolean }
export interface Cond { any?: boolean; rows: (CondRow | Cond)[]; not?: boolean }
export interface Branch { k: string; steps: Step[]; cond?: Cond; match?: string }
export interface ErrorPolicy { mode: "stop" | "continue" | "retry"; attempts?: number; delay?: number; backoff?: "fixed" | "grow" | "random" }
export interface Step {
  id: string; type: string; p: Record<string, unknown>; branches?: Branch[];
  disabled?: boolean; note?: string; timeout?: string; on_error?: ErrorPolicy; before?: string; after?: string;
}
export interface FlowVar { name: string; type: "text" | "number" | "bool" | "list" | "object" | "secret"; default?: unknown; per_profile?: boolean }
export interface FlowSettings { pace?: "careful" | "normal" | "quick"; step_timeout?: number; on_error?: "stop" | "continue"; keep_open?: boolean }
export interface Flow {
  id: string; name: string; description?: string; vars: FlowVar[]; inputs: string[]; outputs: string[];
  settings: FlowSettings; steps: Step[]; updated_at?: string;
}

/** A place a step can go: position `index` in branch `branch` of step `parent` (null for the top level). */
export interface Loc { parent: string | null; branch: number; index: number }

export const newId = () => "s" + Math.random().toString(36).slice(2, 9);
export const isCond = (r: CondRow | Cond): r is Cond => Array.isArray((r as Cond).rows);

export const emptyFlow = (name: string): Flow => ({ id: "", name, vars: [], inputs: [], outputs: [], settings: { pace: "normal" }, steps: [] });

/** Every step in the tree, parents before children. */
export function* walk(steps: Step[]): Generator<Step> {
  for (const s of steps) {
    yield s;
    for (const b of s.branches ?? []) yield* walk(b.steps);
  }
}

export const count = (steps: Step[]) => [...walk(steps)].length;
export const get = (steps: Step[], id: string) => [...walk(steps)].find((s) => s.id === id) ?? null;

/** Where a step is. */
export function locate(steps: Step[], id: string, parent: string | null = null, branch = 0): Loc | null {
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].id === id) return { parent, branch, index: i };
    const bs = steps[i].branches ?? [];
    for (let b = 0; b < bs.length; b++) {
      const hit = locate(bs[b].steps, id, steps[i].id, b);
      if (hit) return hit;
    }
  }
  return null;
}

/** Rebuilds the tree with the list at (`parent`, `branch`) replaced by `f(list)`. */
function editList(steps: Step[], parent: string | null, branch: number, f: (list: Step[]) => Step[]): Step[] {
  if (parent === null) return f(steps);
  return steps.map((s) => {
    if (!s.branches) return s;
    if (s.id === parent) return { ...s, branches: s.branches.map((b, i) => (i === branch ? { ...b, steps: f(b.steps) } : b)) };
    return { ...s, branches: s.branches.map((b) => ({ ...b, steps: editList(b.steps, parent, branch, f) })) };
  });
}

/** Rebuilds the tree with one step replaced by `f(step)`. */
export function update(steps: Step[], id: string, f: (s: Step) => Step): Step[] {
  return steps.map((s) => (s.id === id ? f(s) : s.branches ? { ...s, branches: s.branches.map((b) => ({ ...b, steps: update(b.steps, id, f) })) } : s));
}

export const setParam = (steps: Step[], id: string, key: string, value: unknown) => update(steps, id, (s) => ({ ...s, p: { ...s.p, [key]: value } }));

export function insert(steps: Step[], loc: Loc, added: Step[]): Step[] {
  return editList(steps, loc.parent, loc.branch, (list) => [...list.slice(0, loc.index), ...added, ...list.slice(loc.index)]);
}

export function remove(steps: Step[], ids: string[]): Step[] {
  const gone = new Set(ids);
  const prune = (list: Step[]): Step[] => list.filter((s) => !gone.has(s.id)).map((s) => (s.branches ? { ...s, branches: s.branches.map((b) => ({ ...b, steps: prune(b.steps) })) } : s));
  return prune(steps);
}

/** Is `id` the step `inside` or somewhere within it? */
export function within(steps: Step[], id: string, inside: string): boolean {
  const top = get(steps, inside);
  return !!top && [...walk([top])].some((s) => s.id === id);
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

/** Moves steps to a place. Returns the tree unchanged when the place is inside one of the steps being moved. */
export function move(steps: Step[], ids: string[], to: Loc): Step[] {
  const moving = roots(steps, ids);
  if (!moving.length) return steps;
  if (to.parent !== null && moving.some((m) => within(steps, to.parent!, m.id))) return steps;
  // Taking the steps out shifts later places in the same list down.
  const target = to.parent === null ? steps : get(steps, to.parent)?.branches?.[to.branch]?.steps;
  if (!target) return steps;
  const before = target.slice(0, to.index).filter((s) => moving.some((m) => m.id === s.id)).length;
  return insert(remove(steps, moving.map((m) => m.id)), { ...to, index: to.index - before }, moving);
}

/** A copy with fresh ids all the way down. */
export function clone(step: Step): Step {
  return { ...step, id: newId(), p: structuredClone(step.p), branches: step.branches?.map((b) => ({ ...structuredClone({ ...b, steps: [] }), steps: b.steps.map(clone) })) };
}

/** Copies the chosen steps, each right after the last of them. Returns the tree and the copies' ids. */
export function duplicate(steps: Step[], ids: string[]): [Step[], string[]] {
  const picked = roots(steps, ids);
  if (!picked.length) return [steps, []];
  const copies = picked.map(clone);
  const last = locate(steps, picked[picked.length - 1].id)!;
  return [insert(steps, { ...last, index: last.index + 1 }, copies), copies.map((c) => c.id)];
}

/** Puts the chosen steps (which must sit next to each other) inside a new block, in its first branch. */
export function wrap(steps: Step[], ids: string[], block: Step): Step[] {
  const picked = roots(steps, ids);
  if (!picked.length || !block.branches?.length) return steps;
  const at = locate(steps, picked[0].id)!;
  const siblings = picked.every((s) => { const l = locate(steps, s.id)!; return l.parent === at.parent && l.branch === at.branch; });
  if (!siblings) return steps;
  const filled = { ...block, branches: block.branches.map((b, i) => (i === 0 ? { ...b, steps: picked } : b)) };
  return insert(remove(steps, picked.map((s) => s.id)), at, [filled]);
}

/** Replaces a block by the steps of all its branches, in order. */
export function unwrap(steps: Step[], id: string): Step[] {
  const at = locate(steps, id), s = get(steps, id);
  if (!at || !s?.branches) return steps;
  return insert(remove(steps, [id]), at, s.branches.flatMap((b) => b.steps));
}

export function addBranch(steps: Step[], id: string, branch: Branch, index?: number): Step[] {
  return update(steps, id, (s) => {
    const bs = s.branches ?? [];
    const i = index ?? bs.length;
    return { ...s, branches: [...bs.slice(0, i), branch, ...bs.slice(i)] };
  });
}

/** Removes a branch; its steps go with it. */
export function removeBranch(steps: Step[], id: string, index: number): Step[] {
  return update(steps, id, (s) => ({ ...s, branches: (s.branches ?? []).filter((_, i) => i !== index) }));
}

export const setBranch = (steps: Step[], id: string, index: number, patch: Partial<Branch>) =>
  update(steps, id, (s) => ({ ...s, branches: (s.branches ?? []).map((b, i) => (i === index ? { ...b, ...patch } : b)) }));

// ---- what the list shows ---------------------------------------------------------------------------

export type Row =
  | { kind: "step"; step: Step; depth: number; n: number; loc: Loc }
  | { kind: "branch"; owner: Step; branch: number; depth: number }
  | { kind: "empty"; owner: Step; branch: number; depth: number }      // "nothing here yet": a place to drop
  | { kind: "end"; owner: Step; depth: number };

/** The tree as the rows of the list, top to bottom. A collapsed block shows only its own row. */
export function rows(steps: Step[], collapsed: Set<string>): Row[] {
  const out: Row[] = [];
  let n = 0;
  const visit = (list: Step[], depth: number, parent: string | null, branch: number) => {
    list.forEach((step, index) => {
      out.push({ kind: "step", step, depth, n: ++n, loc: { parent, branch, index } });
      if (!step.branches || collapsed.has(step.id)) {
        if (step.branches) n += count(step.branches.flatMap((b) => b.steps));
        return;
      }
      step.branches.forEach((b, bi) => {
        if (bi > 0 || !["body", "then", "try"].includes(b.k)) out.push({ kind: "branch", owner: step, branch: bi, depth });   // the first branch reads from the block's own row
        if (b.steps.length) visit(b.steps, depth + 1, step.id, bi);
        else out.push({ kind: "empty", owner: step, branch: bi, depth: depth + 1 });
      });
      out.push({ kind: "end", owner: step, depth });
    });
  };
  visit(steps, 0, null, 0);
  return out;
}

/** Where a step dropped on the line just above row `i` goes (`i` may be one past the last row). Every line
 * between two rows is exactly one place, because a block's End is a row of its own: above the End is "inside,
 * at the end"; below it is "after the block". */
export function dropLoc(list: Row[], i: number, steps: Step[]): Loc {
  const row = list[i];
  if (!row) return { parent: null, branch: 0, index: steps.length };
  if (row.kind === "step") return row.loc;
  if (row.kind === "empty") return { parent: row.owner.id, branch: row.branch, index: 0 };
  const branches = row.owner.branches ?? [];
  if (row.kind === "branch" && row.branch === 0) return { parent: row.owner.id, branch: 0, index: 0 };   // under the block's own row
  const b = row.kind === "branch" ? row.branch - 1 : branches.length - 1;
  return { parent: row.owner.id, branch: b, index: branches[b]?.steps.length ?? 0 };
}

// ---- keyboard moves --------------------------------------------------------------------------------

/** One place up or down for a step, stepping into and out of blocks the way the list reads. */
export function nudge(steps: Step[], id: string, dir: -1 | 1): Step[] {
  const at = locate(steps, id);
  if (!at) return steps;
  const list = at.parent === null ? steps : get(steps, at.parent)!.branches![at.branch].steps;
  const parent = at.parent === null ? null : get(steps, at.parent)!;
  if (dir === -1) {
    if (at.index > 0) {
      const prev = list[at.index - 1];
      if (prev.branches?.length) {                       // into the end of the block above
        const b = prev.branches.length - 1;
        return move(steps, [id], { parent: prev.id, branch: b, index: prev.branches[b].steps.length });
      }
      return move(steps, [id], { ...at, index: at.index - 1 });
    }
    if (!parent) return steps;
    if (at.branch > 0) return move(steps, [id], { parent: parent.id, branch: at.branch - 1, index: parent.branches![at.branch - 1].steps.length });
    return move(steps, [id], locate(steps, parent.id)!);  // out, above the block
  }
  if (at.index < list.length - 1) {
    const next = list[at.index + 1];
    if (next.branches?.length) return move(steps, [id], { parent: next.id, branch: 0, index: 0 });   // into the start of the block below
    return move(steps, [id], { ...at, index: at.index + 2 });
  }
  if (!parent) return steps;
  if (at.branch < parent.branches!.length - 1) return move(steps, [id], { parent: parent.id, branch: at.branch + 1, index: 0 });
  const out = locate(steps, parent.id)!;
  return move(steps, [id], { ...out, index: out.index + 1 });   // out, below the block
}

// ---- small helpers the screens share ---------------------------------------------------------------

const TEMPLATE = /\{\{(.+?)\}\}/gs;
const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;
const NOT_VARS = new Set(["true", "false", "null", "none", "and", "or", "not", "in", "if", "else", "True", "False", "None"]);

/** Names read inside `{{ }}` in a value (roughly: words that aren't called as functions or text). */
export function templateNames(value: unknown): string[] {
  const found = new Set<string>();
  const scan = (v: unknown) => {
    if (typeof v === "string") {
      for (const m of v.matchAll(TEMPLATE)) {
        const expr = m[1].replace(/'[^']*'|"[^"]*"/g, " ");
        for (const w of expr.matchAll(WORD)) {
          const after = expr.slice((w.index ?? 0) + w[0].length).trimStart();
          const before = expr.slice(0, w.index ?? 0).trimEnd();
          if (!after.startsWith("(") && !before.endsWith(".") && !NOT_VARS.has(w[0])) found.add(w[0]);
        }
      }
    } else if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === "object") Object.values(v).forEach(scan);
  };
  scan(value);
  return [...found];
}

/** Every variable a flow's steps write to (so pickers can offer it). */
export function writtenVars(steps: Step[], varFields: (type: string) => string[]): string[] {
  const out = new Set<string>();
  for (const s of walk(steps)) {
    for (const key of varFields(s.type)) {
      const v = s.p[key];
      if (typeof v === "string" && v) out.add(v);
      else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach((x) => typeof x === "string" && x && out.add(x));
    }
    if (s.type === "loop" && (s.p.mode === "each" || s.p.mode === "elements")) out.add((s.p.as as string) || "item");
    if (s.type === "try") out.add((s.p.as as string) || "error");
  }
  return [...out];
}

/** Applies one edit from the recorder to the steps being recorded. `at` says where new steps go. */
export function applyRecorded(steps: Step[], op: { op: string; step?: Step; id?: string; p?: Record<string, unknown> }, at: Loc): [Step[], Loc] {
  if (op.op === "add" && op.step) return [insert(steps, at, [op.step]), { ...at, index: at.index + 1 }];
  if (op.op === "update" && op.id) return [update(steps, op.id, (s) => ({ ...s, p: op.p ?? s.p })), at];
  if (op.op === "remove" && op.id) {
    const was = locate(steps, op.id);
    const back = was && was.parent === at.parent && was.branch === at.branch && was.index < at.index ? 1 : 0;
    return [remove(steps, [op.id]), { ...at, index: at.index - back }];
  }
  return [steps, at];
}
