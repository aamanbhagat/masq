import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "./tree.ts";

let n = 0;
const st = (type: string, branches?: T.Branch[]): T.Step => ({ id: `${type}${++n}`, type, p: {}, ...(branches ? { branches } : {}) });
const br = (k: string, steps: T.Step[] = []): T.Branch => ({ k, steps });
/** The tree as text: "a b if(c d | e) f". */
const show = (steps: T.Step[]): string => steps.map((s) => (s.branches ? `${s.id}(${s.branches.map((b) => show(b.steps)).join(" | ")})` : s.id)).join(" ");

function sample() {
  n = 0;
  const [a, b, c, d, e, f] = [st("a"), st("b"), st("c"), st("d"), st("e"), st("f")];
  const inner = st("loop", [br("body", [d])]);
  const cond = st("if", [br("then", [c, inner]), br("else", [e])]);
  return { steps: [a, b, cond, f], a, b, c, d, e, f, inner, cond };
}

test("the sample reads as expected", () => {
  assert.equal(show(sample().steps), "a1 b2 if8(c3 loop7(d4) | e5) f6");
});

test("insert, remove and update leave the original alone", () => {
  const { steps, cond, inner } = sample();
  const x = st("x");
  const into = T.insert(steps, { parent: inner.id, branch: 0, index: 1 }, [x]);
  assert.equal(show(into), "a1 b2 if8(c3 loop7(d4 x9) | e5) f6");
  assert.equal(show(steps), "a1 b2 if8(c3 loop7(d4) | e5) f6");
  assert.equal(show(T.insert(steps, { parent: cond.id, branch: 1, index: 0 }, [x])), "a1 b2 if8(c3 loop7(d4) | x9 e5) f6");
  assert.equal(show(T.remove(steps, [inner.id, "a1"])), "b2 if8(c3 | e5) f6");
  assert.deepEqual(T.get(T.setParam(steps, "d4", "url", "x"), "d4")?.p, { url: "x" });
  assert.deepEqual(T.get(steps, "d4")?.p, {});
});

test("locate, count and walk see every level", () => {
  const { steps } = sample();
  assert.deepEqual(T.locate(steps, "d4"), { parent: "loop7", branch: 0, index: 0 });
  assert.deepEqual(T.locate(steps, "e5"), { parent: "if8", branch: 1, index: 0 });
  assert.deepEqual(T.locate(steps, "f6"), { parent: null, branch: 0, index: 3 });
  assert.equal(T.locate(steps, "nope"), null);
  assert.equal(T.count(steps), 8);
  assert.deepEqual([...T.walk(steps)].map((s) => s.id), ["a1", "b2", "if8", "c3", "loop7", "d4", "e5", "f6"]);
});

test("move within a list accounts for the gap it leaves", () => {
  const { steps } = sample();
  assert.equal(show(T.move(steps, ["a1"], { parent: null, branch: 0, index: 4 })), "b2 if8(c3 loop7(d4) | e5) f6 a1");
  assert.equal(show(T.move(steps, ["f6"], { parent: null, branch: 0, index: 0 })), "f6 a1 b2 if8(c3 loop7(d4) | e5)");
  assert.equal(show(T.move(steps, ["a1"], { parent: null, branch: 0, index: 1 })), "a1 b2 if8(c3 loop7(d4) | e5) f6", "dropping a step right after itself changes nothing");
  assert.equal(show(T.move(steps, ["a1", "b2"], { parent: "loop7", branch: 0, index: 1 })), "if8(c3 loop7(d4 a1 b2) | e5) f6");
  assert.equal(show(T.move(steps, ["d4"], { parent: "if8", branch: 1, index: 1 })), "a1 b2 if8(c3 loop7() | e5 d4) f6");
});

test("a block can't be moved into itself, and moving a block takes its contents", () => {
  const { steps } = sample();
  assert.equal(T.move(steps, ["if8"], { parent: "loop7", branch: 0, index: 0 }), steps);
  assert.equal(T.move(steps, ["if8"], { parent: "if8", branch: 1, index: 0 }), steps);
  assert.equal(show(T.move(steps, ["if8"], { parent: null, branch: 0, index: 0 })), "if8(c3 loop7(d4) | e5) a1 b2 f6");
  assert.equal(show(T.move(steps, ["if8", "d4", "a1"], { parent: null, branch: 0, index: 4 })), "b2 f6 a1 if8(c3 loop7(d4) | e5)", "a step chosen along with its block moves once, inside it");
});

test("duplicate gives copies new ids all the way down", () => {
  const { steps } = sample();
  const [out, ids] = T.duplicate(steps, ["if8"]);
  assert.equal(ids.length, 1);
  const copy = T.get(out, ids[0])!;
  assert.equal(out.length, 5);
  assert.equal(out[3].id, ids[0]);
  const originals = new Set([...T.walk(steps)].map((s) => s.id));
  assert.ok([...T.walk([copy])].every((s) => !originals.has(s.id)));
  assert.equal(show([copy]).replace(/[a-z0-9]+/g, "x"), "x(x x(x) | x)");
  copy.branches![0].steps[0].p.url = "changed";
  assert.deepEqual(T.get(steps, "c3")!.p, {}, "a copy shares nothing with the original");
});

test("wrap puts neighbours in a block and unwrap takes them out again", () => {
  const { steps } = sample();
  const block = st("retry", [br("body")]);
  const wrapped = T.wrap(steps, ["a1", "b2"], block);
  assert.equal(show(wrapped), `${block.id}(a1 b2) if8(c3 loop7(d4) | e5) f6`);
  assert.equal(show(T.unwrap(wrapped, block.id)), show(steps));
  assert.equal(T.wrap(steps, ["a1", "d4"], block), steps, "steps from different places can't share a block");
  assert.equal(show(T.wrap(steps, ["c3", "loop7"], st("try", [br("try"), br("catch")]))), "a1 b2 if8(try10(c3 loop7(d4) | ) | e5) f6");
  assert.equal(show(T.unwrap(steps, "if8")), "a1 b2 c3 loop7(d4) e5 f6");
});

test("branches can be added, edited and removed", () => {
  const { steps } = sample();
  const more = T.addBranch(steps, "if8", { k: "elif", steps: [], cond: { rows: [] } }, 1);
  assert.deepEqual(T.get(more, "if8")!.branches!.map((b) => b.k), ["then", "elif", "else"]);
  assert.equal(T.get(T.setBranch(more, "if8", 1, { match: "x" }), "if8")!.branches![1].match, "x");
  assert.equal(show(T.removeBranch(steps, "if8", 1)), "a1 b2 if8(c3 loop7(d4)) f6");
});

test("rows lists the tree with headers, empty places and ends, numbered through collapsed blocks", () => {
  const { steps } = sample();
  const text = (rs: T.Row[]) => rs.map((r) => (r.kind === "step" ? `${r.n}:${r.step.id}@${r.depth}` : r.kind === "branch" ? `[${r.owner.branches![r.branch].k}]` : r.kind === "empty" ? "(empty)" : `end:${r.owner.id}`));
  assert.deepEqual(text(T.rows(steps, new Set())), ["1:a1@0", "2:b2@0", "3:if8@0", "4:c3@1", "5:loop7@1", "6:d4@2", "end:loop7", "[else]", "7:e5@1", "end:if8", "8:f6@0"]);
  assert.deepEqual(text(T.rows(steps, new Set(["if8"]))), ["1:a1@0", "2:b2@0", "3:if8@0", "8:f6@0"], "numbers don't change when a block is collapsed");
  assert.deepEqual(text(T.rows([st("try", [br("try"), br("catch")])], new Set())).slice(1), ["(empty)", "[catch]", "(empty)", "end:try9"]);
  assert.deepEqual(text(T.rows([st("switch", [br("case"), br("default")])], new Set())).slice(1), ["[case]", "(empty)", "[default]", "(empty)", "end:switch10"]);
});

test("every line between rows is one place to drop", () => {
  const { steps } = sample();
  const list = T.rows(steps, new Set());
  const at = (i: number) => { const l = T.dropLoc(list, i, steps); return `${l.parent ?? "top"}/${l.branch}/${l.index}`; };
  // rows: 0 a1, 1 b2, 2 if8, 3 c3, 4 loop7, 5 d4, 6 end:loop7, 7 [else], 8 e5, 9 end:if8, 10 f6
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(at),
    ["top/0/0", "top/0/1", "top/0/2", "if8/0/0", "if8/0/1", "loop7/0/0", "loop7/0/1", "if8/0/2", "if8/1/0", "if8/1/1", "top/0/3", "top/0/4"]);
  // Dropping f6 on each line and back again never loses a step.
  for (let i = 0; i <= list.length; i++) assert.equal(T.count(T.move(steps, ["f6"], T.dropLoc(list, i, steps))), 8);
  const empty = [st("loop", [br("body")])];
  assert.deepEqual(T.dropLoc(T.rows(empty, new Set()), 1, empty), { parent: empty[0].id, branch: 0, index: 0 }, "onto an empty block");
});

test("keyboard moves step into and out of blocks the way the list reads", () => {
  const { steps } = sample();
  const trail = (id: string, dir: -1 | 1, times: number) => { let s = steps; const out = []; for (let i = 0; i < times; i++) { s = T.nudge(s, id, dir); out.push(show(s)); } return out; };
  assert.deepEqual(trail("b2", 1, 5), [
    "a1 if8(b2 c3 loop7(d4) | e5) f6", "a1 if8(c3 b2 loop7(d4) | e5) f6", "a1 if8(c3 loop7(b2 d4) | e5) f6", "a1 if8(c3 loop7(d4 b2) | e5) f6", "a1 if8(c3 loop7(d4) b2 | e5) f6"]);
  assert.deepEqual(trail("f6", -1, 3), ["a1 b2 if8(c3 loop7(d4) | e5 f6)", "a1 b2 if8(c3 loop7(d4) | f6 e5)", "a1 b2 if8(c3 loop7(d4) f6 | e5)"]);
  assert.equal(show(T.nudge(steps, "a1", -1)), show(steps), "the first step can't go higher");
  assert.equal(show(T.nudge(steps, "f6", 1)), show(steps));
  assert.equal(show(T.nudge(steps, "e5", 1)), "a1 b2 if8(c3 loop7(d4) | ) e5 f6");
});

test("names read in templates", () => {
  assert.deepEqual(T.templateNames("Hi {{ name }}, {{ len(items) + count }} of {{ row.price * 1.2 }} {{ 'text' if ok else other }}").sort(), ["count", "items", "name", "ok", "other", "row"]);
  assert.deepEqual(T.templateNames({ a: ["{{ x }}"], b: 3, c: "no braces" }), ["x"]);
});

test("recorded edits land where recording started and keep their place", () => {
  const { steps } = sample();
  let s = steps, at: T.Loc = { parent: "loop7", branch: 0, index: 1 };
  const r1 = { id: "rec1", type: "click", p: {} }, r2 = { id: "rec2", type: "type", p: { text: "a" } };
  [s, at] = T.applyRecorded(s, { op: "add", step: r1 }, at);
  [s, at] = T.applyRecorded(s, { op: "add", step: r2 }, at);
  [s, at] = T.applyRecorded(s, { op: "update", id: "rec2", p: { text: "ana" } }, at);
  assert.equal(show(s), "a1 b2 if8(c3 loop7(d4 rec1 rec2) | e5) f6");
  assert.equal(T.get(s, "rec2")!.p.text, "ana");
  [s, at] = T.applyRecorded(s, { op: "remove", id: "rec1" }, at);
  [s, at] = T.applyRecorded(s, { op: "add", step: { id: "rec3", type: "press", p: {} } }, at);
  assert.equal(show(s), "a1 b2 if8(c3 loop7(d4 rec2 rec3) | e5) f6");
});
