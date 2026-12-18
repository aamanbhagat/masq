// Port of app/Tests/MasqKitTests/FlowTreeTests.swift (and the tree cases of ReviewFixTests.swift).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Catalog, Cond } from "./catalog.ts";
import {
  addBranch, applyRecorded, decodeBranch, decodeFlow, decodeStep, dropLoc, duplicate, findStep, flowFile, flowsInFile, inner, insert, locate, makeStep, move,
  newFlow, NotAFlowFile, nudge, remove, removeBranch, rows, setBranch, setParam, uniqueIDs, unwrap, walk, wrap, writtenVars,
  type Branch, type Loc, type Row, type Step,
} from "./flowTree.ts";
import { deepEqual } from "./format.ts";
import { elementTestVerdict, RunWatch, type ElementTest, type RunSummary } from "./models.ts";

/** The tree as text: "a b if(c d | e) f". */
function show(steps: Step[]): string {
  return steps.map((s) => (s.branches ? `${s.id}(${s.branches.map((b) => show(b.steps)).join(" | ")})` : s.id)).join(" ");
}

function st(id: string, branches?: Branch[]): Step {
  return makeStep({ id, type: id.replace(/[^A-Za-z]/g, ""), branches });
}

/** a1 b2 if8(c3 loop7(d4) | e5) f6 */
function sample(): Step[] {
  const innerLoop = st("loop7", [{ k: "body", steps: [st("d4")] }]);
  const cond = st("if8", [{ k: "then", steps: [st("c3"), innerLoop] }, { k: "else", steps: [st("e5")] }]);
  return [st("a1"), st("b2"), cond, st("f6")];
}

const L = (parent: string | undefined, branch: number, index: number): Loc => ({ parent, branch, index });
const eq = (a: unknown, b: unknown, msg?: string) => assert.ok(deepEqual(a, b), msg ?? `${JSON.stringify(a)} != ${JSON.stringify(b)}`);

describe("FlowTreeTests", () => {
  const steps = sample();

  test("sampleReadsAsExpected", () => {
    assert.equal(show(steps), "a1 b2 if8(c3 loop7(d4) | e5) f6");
  });

  test("aStopPointIsKeptWhenAStepIsRead", () => {
    assert.equal(decodeStep({ id: "a", type: "click", p: {}, stop_here: true }).stop_here, true);
    assert.equal("stop_here" in decodeStep({ id: "b", type: "click", p: {}, stop_here: false }), false, "only a stop point is written down");
  });

  test("insertRemoveAndUpdateLeaveTheOriginalAlone", () => {
    const x = st("x9");
    assert.equal(show(insert(steps, L("loop7", 0, 1), [x])), "a1 b2 if8(c3 loop7(d4 x9) | e5) f6");
    assert.equal(show(steps), "a1 b2 if8(c3 loop7(d4) | e5) f6");
    assert.equal(show(insert(steps, L("if8", 1, 0), [x])), "a1 b2 if8(c3 loop7(d4) | x9 e5) f6");
    assert.equal(show(remove(steps, ["loop7", "a1"])), "b2 if8(c3 | e5) f6");
    eq(findStep(setParam(steps, "d4", "url", "x"), "d4")?.p, { url: "x" });
    eq(findStep(steps, "d4")?.p, {});
  });

  test("locateCountAndWalkSeeEveryLevel", () => {
    eq(locate(steps, "d4"), L("loop7", 0, 0));
    eq(locate(steps, "e5"), L("if8", 1, 0));
    eq(locate(steps, "f6"), L(undefined, 0, 3));
    assert.equal(locate(steps, "nope"), undefined);
    assert.deepEqual(walk(steps).map((s) => s.id), ["a1", "b2", "if8", "c3", "loop7", "d4", "e5", "f6"]);
  });

  test("moveWithinAListAccountsForTheGapItLeaves", () => {
    assert.equal(show(move(steps, ["a1"], L(undefined, 0, 4))), "b2 if8(c3 loop7(d4) | e5) f6 a1");
    assert.equal(show(move(steps, ["f6"], L(undefined, 0, 0))), "f6 a1 b2 if8(c3 loop7(d4) | e5)");
    assert.equal(show(move(steps, ["a1"], L(undefined, 0, 1))), "a1 b2 if8(c3 loop7(d4) | e5) f6", "dropping a step right after itself changes nothing");
    assert.equal(show(move(steps, ["a1", "b2"], L("loop7", 0, 1))), "if8(c3 loop7(d4 a1 b2) | e5) f6");
    assert.equal(show(move(steps, ["d4"], L("if8", 1, 1))), "a1 b2 if8(c3 loop7() | e5 d4) f6");
  });

  test("aBlockCannotMoveIntoItselfAndTakesItsContentsAlong", () => {
    eq(move(steps, ["if8"], L("loop7", 0, 0)), steps);
    eq(move(steps, ["if8"], L("if8", 1, 0)), steps);
    assert.equal(show(move(steps, ["if8"], L(undefined, 0, 0))), "if8(c3 loop7(d4) | e5) a1 b2 f6");
    assert.equal(show(move(steps, ["if8", "d4", "a1"], L(undefined, 0, 4))), "b2 f6 a1 if8(c3 loop7(d4) | e5)", "a step chosen along with its block moves once, inside it");
  });

  test("duplicateGivesCopiesNewIdsAllTheWayDown", () => {
    const [out, ids] = duplicate(steps, ["if8"]);
    assert.ok(ids.length === 1 && out.length === 5 && out[3].id === ids[0]);
    const copy = findStep(out, ids[0]);
    assert.ok(copy);
    const originals = new Set(walk(steps).map((s) => s.id));
    assert.ok(walk([copy]).every((s) => !originals.has(s.id)));
    assert.deepEqual(inner(copy).map((s) => s.type), ["c", "loop", "d", "e"]);
  });

  test("wrapPutsNeighboursInABlockAndUnwrapTakesThemOut", () => {
    const block = st("retry9", [{ k: "body", steps: [] }]);
    const wrapped = wrap(steps, ["a1", "b2"], block);
    assert.equal(show(wrapped), "retry9(a1 b2) if8(c3 loop7(d4) | e5) f6");
    assert.equal(show(unwrap(wrapped, "retry9")), show(steps));
    eq(wrap(steps, ["a1", "d4"], block), steps, "steps from different places can't share a block");
    assert.equal(show(wrap(steps, ["c3", "loop7"], st("try10", [{ k: "try", steps: [] }, { k: "catch", steps: [] }]))), "a1 b2 if8(try10(c3 loop7(d4) | ) | e5) f6");
    assert.equal(show(unwrap(steps, "if8")), "a1 b2 c3 loop7(d4) e5 f6");
  });

  test("branchesCanBeAddedEditedAndRemoved", () => {
    const more = addBranch(steps, "if8", { k: "elif", steps: [], cond: new Cond().json }, 1);
    assert.deepEqual(findStep(more, "if8")?.branches?.map((b) => b.k), ["then", "elif", "else"]);
    assert.equal(findStep(setBranch(more, "if8", 1, (b) => { b.match = "x"; }), "if8")?.branches?.[1].match, "x");
    assert.equal(findStep(more, "if8")?.branches?.[1].match, undefined, "the original is left alone");
    assert.equal(show(removeBranch(steps, "if8", 1)), "a1 b2 if8(c3 loop7(d4)) f6");
  });

  const text = (list: Row[]) =>
    list.map((row) => {
      switch (row.kind) {
        case "step": return `${row.number}:${row.step.id}@${row.depth}`;
        case "branch": return `[${row.owner.branches![row.branch].k}]`;
        case "empty": return "(empty)";
        case "end": return `end:${row.owner.id}`;
      }
    });

  test("rowsListHeadersEmptyPlacesAndEnds", () => {
    assert.deepEqual(text(rows(steps)), ["1:a1@0", "2:b2@0", "3:if8@0", "4:c3@1", "5:loop7@1", "6:d4@2", "end:loop7", "[else]", "7:e5@1", "end:if8", "8:f6@0"]);
    assert.deepEqual(text(rows(steps, new Set(["if8"]))), ["1:a1@0", "2:b2@0", "3:if8@0", "8:f6@0"], "numbers don't change when a block is collapsed");
    assert.deepEqual(text(rows([st("try9", [{ k: "try", steps: [] }, { k: "catch", steps: [] }])])).slice(1), ["(empty)", "[catch]", "(empty)", "end:try9"]);
    assert.deepEqual(text(rows([st("switch10", [{ k: "case", steps: [] }, { k: "default", steps: [] }])])).slice(1), ["[case]", "(empty)", "[default]", "(empty)", "end:switch10"]);
  });

  test("everyLineBetweenRowsIsOnePlaceToDrop", () => {
    const list = rows(steps);
    const at = (i: number) => {
      const l = dropLoc(list, i, steps);
      return `${l.parent ?? "top"}/${l.branch}/${l.index}`;
    };
    // rows: 0 a1, 1 b2, 2 if8, 3 c3, 4 loop7, 5 d4, 6 end:loop7, 7 [else], 8 e5, 9 end:if8, 10 f6
    assert.deepEqual(Array.from({ length: 12 }, (_, i) => at(i)),
      ["top/0/0", "top/0/1", "top/0/2", "if8/0/0", "if8/0/1", "loop7/0/0", "loop7/0/1", "if8/0/2", "if8/1/0", "if8/1/1", "top/0/3", "top/0/4"]);
    // Dropping f6 on each line never loses a step.
    for (let i = 0; i <= list.length; i++) assert.equal(walk(move(steps, ["f6"], dropLoc(list, i, steps))).length, 8);
    const empty = [st("loop1", [{ k: "body", steps: [] }])];
    eq(dropLoc(rows(empty), 1, empty), L("loop1", 0, 0), "onto an empty block");
  });

  test("keyboardMovesStepIntoAndOutOfBlocks", () => {
    const trail = (id: string, dir: number, times: number) => {
      let s = steps;
      return Array.from({ length: times }, () => {
        s = nudge(s, id, dir);
        return show(s);
      });
    };
    assert.deepEqual(trail("b2", 1, 5), [
      "a1 if8(b2 c3 loop7(d4) | e5) f6", "a1 if8(c3 b2 loop7(d4) | e5) f6", "a1 if8(c3 loop7(b2 d4) | e5) f6", "a1 if8(c3 loop7(d4 b2) | e5) f6", "a1 if8(c3 loop7(d4) b2 | e5) f6"]);
    assert.deepEqual(trail("f6", -1, 3), ["a1 b2 if8(c3 loop7(d4) | e5 f6)", "a1 b2 if8(c3 loop7(d4) | f6 e5)", "a1 b2 if8(c3 loop7(d4) f6 | e5)"]);
    eq(nudge(steps, "a1", -1), steps, "the first step can't go higher");
    eq(nudge(steps, "f6", 1), steps);
    assert.equal(show(nudge(steps, "e5", 1)), "a1 b2 if8(c3 loop7(d4) | ) e5 f6");
  });

  test("recordedEditsLandWhereRecordingStartedAndKeepTheirPlace", () => {
    let s = steps;
    let at = L("loop7", 0, 1);
    [s, at] = applyRecorded(s, { op: "add", step: makeStep({ id: "rec1", type: "click" }), at });
    [s, at] = applyRecorded(s, { op: "add", step: makeStep({ id: "rec2", type: "type", p: { text: "a" } }), at });
    [s, at] = applyRecorded(s, { op: "update", id: "rec2", p: { text: "ana" }, at });
    assert.equal(show(s), "a1 b2 if8(c3 loop7(d4 rec1 rec2) | e5) f6");
    assert.equal(findStep(s, "rec2")?.p.text, "ana");
    [s, at] = applyRecorded(s, { op: "remove", id: "rec1", at });
    [s, at] = applyRecorded(s, { op: "add", step: makeStep({ id: "rec3", type: "press" }), at });
    assert.equal(show(s), "a1 b2 if8(c3 loop7(d4 rec2 rec3) | e5) f6");
  });

  test("stepsThatShareAnIDGetOneEach", () => {
    const twice = [st("a1"), st("rec1"), st("rec2"), st("rec1"), st("loop7", [{ k: "body", steps: [st("rec2"), st("rec1"), st("rec1-2")] }])];
    const fixed = uniqueIDs(twice);
    assert.equal(show(fixed), "a1 rec1 rec2 rec1-3 loop7(rec2-2 rec1-4 rec1-2)", "the first keeps its id, and a new id is never one already in use");
    assert.equal(new Set(walk(fixed).map((s) => s.id)).size, walk(twice).length);
    assert.equal(show(remove(fixed, ["rec1"])), "a1 rec2 rec1-3 loop7(rec2-2 rec1-4 rec1-2)", "deleting one step leaves the others");
    assert.ok(deepEqual(uniqueIDs(fixed), fixed) && deepEqual(uniqueIDs(twice), fixed), "the same flow always gets the same ids");
    eq(uniqueIDs(steps), steps);
  });

  test("newBlocksStartWithTheBranchesTheyNeedAndReadPlainly", () => {
    const c = Catalog.shared;
    const line = (s: Step) => c.summarize(s, (x) => x).map((p) => p.text).join("");
    assert.deepEqual(c.newStep("one_of").branches?.map((b) => b.k), ["option", "option"], "one option would be no choice");
    assert.deepEqual(c.newStep("sometimes").branches?.map((b) => b.k), ["body"]);
    assert.equal(line(c.newStep("sometimes")), "50% of the time");
    assert.equal(line(c.newStep("sometimes", { percent: "30" })), "30% of the time");
    assert.equal(line(c.newStep("loop", { mode: "time", seconds: "45-90" })), "Repeat for 45-90 s");
    assert.equal(line(c.newStep("close_tab")), "Close this tab");
    assert.equal(line(c.newStep("close_tab", { which: "others" })), "Close all other tabs");
    assert.ok(c.missing(c.newStep("close_browser")).length === 0 && c.missing(c.newStep("consent")).length === 0);
    assert.deepEqual(c.missing(c.newStep("loop", { mode: "time" })), ["Repeat for"]);
  });

  test("aFlowGoesToAFileAndComesBackAsANewOne", () => {
    const helper = newFlow("Log in");
    helper.id = "f-helper";
    helper.steps = [st("a1")];
    const main = newFlow("Restock");
    main.id = "f-main";
    main.vars = [{ name: "password", type: "secret", default: "hunter2" }, { name: "limit", type: "number", default: "40" }];
    main.steps = [makeStep({ id: "c1", type: "call", p: { flow: "f-helper" } }), st("rec1"), st("rec1")];
    const other = newFlow("Unrelated");
    other.id = "f-other";

    const data = flowFile(main, [other, helper, main]);
    assert.equal(data.includes("hunter2"), false, "a secret's value never leaves in a file");
    assert.equal(main.vars[0].default, "hunter2", "the flow itself keeps it");
    const back = flowsInFile(data, ["Restock", "Restock 2"]);
    assert.deepEqual(back.map((f) => f.name), ["Restock 3", "Log in"], "the flow and the flow it runs, not the others; names that are taken get a number");
    const ids = new Set(back.map((f) => f.id));
    assert.ok(!ids.has("f-main") && !ids.has("f-helper") && ids.size === 2, "they are new flows");
    assert.equal(back[0].steps[0].p.flow, back[1].id, "and the Run flow step runs the copy that came with it");
    assert.deepEqual(back[0].vars.map((v) => v.default), [undefined, "40"]);
    assert.equal(new Set(back[0].steps.map((s) => s.id)).size, 3);
    assert.throws(() => flowsInFile('{"flows": []}', []), NotAFlowFile);
    assert.throws(() => flowsInFile("not json", []), NotAFlowFile);
  });

  test("tryingAnElementReadsAsWhatARunWouldMeet", () => {
    const verdict = (json: string) => elementTestVerdict(JSON.parse(json) as ElementTest);
    let v = verdict(`{"found": true, "matches": 1, "hidden": false, "way": 1, "ways": 2, "title": "Shop", "url": "https://shop.example.com"}`);
    assert.ok(v.level === "good" && v.text === "Found. It is outlined in the browser for a few seconds.");
    v = verdict(`{"found": true, "matches": 3, "hidden": false, "way": 1, "ways": 1}`);
    assert.ok(v.level === "caution" && v.text.startsWith("3 elements match, and a run uses the first."));
    v = verdict(`{"found": true, "matches": 1, "hidden": false, "way": 2, "ways": 2}`);
    assert.ok(v.level === "caution" && v.text.endsWith("Way 2 of finding it worked; the first found nothing."));
    v = verdict(`{"found": true, "matches": 1, "hidden": true, "way": 1, "ways": 1}`);
    assert.ok(v.level === "caution" && v.text === "It is in the page, but it isn't showing right now.");
    v = verdict(`{"found": false, "title": "Shop", "url": "https://shop.example.com", "ways": 1}`);
    assert.ok(v.level === "bad" && v.text === "Not found on Shop.");
    v = verdict(`{"found": false, "reason": "variable"}`);
    assert.ok(v.level === "caution" && v.text.includes("variable"));
  });

  test("aRunIsNewsOnlyWhenItEndsByItselfOrStopsForThePerson", () => {
    const runs = (status: string, items: string): RunSummary[] =>
      JSON.parse(`[{"id": "r1", "flow_name": "Restock", "trigger": "manual", "started_at": "2026-11-30T10:00:00Z", "status": "${status}", "items": [${items}]}]`);
    const item = (id: string, name: string, status: string, o: { note?: string; error?: string } = {}) =>
      `{"profile_id": "${id}", "profile_name": "${name}", "status": "${status}", "note": ${o.note ? `"${o.note}"` : "null"}, "error": ${o.error ? `"${o.error}"` : "null"}}`;
    let watch = new RunWatch();
    assert.equal(watch.news(runs("done", item("p1", "Shop A", "ok"))).length, 0, "a run that was over at the first look is not news");

    watch = new RunWatch();
    assert.equal(watch.news(runs("running", item("p1", "Shop A", "running") + "," + item("p2", "Shop B", "queued"))).length, 0);
    let news = watch.news(runs("running", item("p1", "Shop A", "paused", { note: "A bot check needs you: Cloudflare" }) + "," + item("p2", "Shop B", "running")));
    assert.deepEqual(news, [{ id: "r1:p1", title: "Restock is waiting for you", body: "Shop A: A bot check needs you: Cloudflare" }]);
    assert.equal(watch.news(runs("running", item("p1", "Shop A", "paused", { note: "A bot check needs you: Cloudflare" }) + "," + item("p2", "Shop B", "running"))).length, 0, "said once");
    assert.equal(watch.news(runs("running", item("p1", "Shop A", "running") + "," + item("p2", "Shop B", "paused", { note: "Paused" }))).length, 0, "a pause the person pressed is not news");
    news = watch.news(runs("done", item("p1", "Shop A", "ok") + "," + item("p2", "Shop B", "failed", { error: "The element Buy wasn't found." })));
    assert.deepEqual(news, [{ id: "r1", title: "Restock finished with a failure", body: "1 of 2 done. Shop B: The element Buy wasn't found." }]);
    assert.equal(watch.news(runs("done", item("p1", "Shop A", "ok") + "," + item("p2", "Shop B", "failed", { error: "x" }))).length, 0, "and only once");
    const stale = [...watch.news(runs("running", item("p1", "Shop A", "running"))), ...watch.news(runs("done", item("p1", "Shop A", "ok")))];
    assert.equal(stale.length, 0, "a late, stale look doesn't bring it back");

    watch = new RunWatch();
    watch.news(runs("running", item("p1", "Shop A", "running")));
    assert.deepEqual(watch.news(runs("done", item("p1", "Shop A", "ok"))), [{ id: "r1", title: "Restock finished", body: "Shop A: done." }]);
    watch = new RunWatch();
    watch.news(runs("running", item("p1", "Shop A", "running")));
    assert.equal(watch.news(runs("stopped", item("p1", "Shop A", "stopped"))).length, 0, "a run the person stopped is not news to them");
  });

  test("writtenVariablesComeFromStepsAndBlocks", () => {
    const c = Catalog.shared;
    const list = [
      c.newStep("read_text", { into: "title" }),
      c.newStep("loop", { mode: "each", list: "{{ items }}" }),
      c.newStep("try"),
      c.newStep("call", { into: { out: "saved" } }),
    ];
    assert.deepEqual(writtenVars(list, c.varFields), ["title", "item", "error", "saved"]);
  });
});

describe("ReviewFixTests (tree)", () => {
  const c = Catalog.shared;

  test("wrappingStepsThatArentNextToEachOtherChangesNothing", () => {
    const a = c.newStep("log"), x = c.newStep("log"), b = c.newStep("log");
    const steps = [a, x, b];
    eq(wrap(steps, [a.id, b.id], c.newStep("group")), steps);
    assert.equal(wrap(steps, [a.id, x.id], c.newStep("group")).length, 2);
  });

  test("aBlockWithNoBranchesHasNoEndRowToDropOn", () => {
    const odd = c.newStep("group");
    odd.branches = [];
    const steps = [odd, c.newStep("log")];
    const list = rows(steps);
    assert.ok(!list.some((r) => r.kind === "end"));
    for (let i = 0; i <= list.length; i++) dropLoc(list, i, steps); // no line of the list crashes
  });

  test("importedFlowsWithoutIdsStayApart", () => {
    const file = JSON.stringify({ masq: "flows", version: 1, flows: [newFlow("A"), newFlow("B")] });
    const got = flowsInFile(file, []);
    assert.ok(got.length === 2 && got[0].id !== got[1].id && got[0].id !== "");
  });

  test("aCaseKeepsAValueThatIsNotText", () => {
    const match = (v: unknown) => decodeBranch({ k: "case", steps: [], match: v }).match;
    assert.deepEqual([match("a"), match(200), match(true), match(["a", "b"]), match(null)], ["a", "200", "true", `{{ ["a","b"] }}`, undefined]);
  });

  test("recordingIntoABlockThatWasDeletedGoesOnAtTheEnd", () => {
    const kept = c.newStep("log");
    const [steps, at] = applyRecorded([kept], { op: "add", step: c.newStep("click"), at: L("gone", 0, 0) });
    assert.ok(steps.length === 2 && steps[0].id === kept.id && at.parent === undefined && at.index === 2);
  });

  test("aFlowDecodesWithDefaults", () => {
    const f = decodeFlow({ steps: [{ type: "goto", timeout: 30 }] });
    assert.ok(f.id === "" && f.name === "" && f.settings.pace === "normal" && f.steps[0].timeout === "30" && f.steps[0].id !== "");
  });
});
