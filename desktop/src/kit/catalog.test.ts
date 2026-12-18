// Port of app/Tests/MasqKitTests/KitTests.swift: CatalogTests, BlockTests and PictureTests (and the catalogue cases
// of ReviewFixTests.swift). Swift's PictureTests made real PNG files with CoreGraphics; here the file rules are tested
// on what a decoder hands over (`pictureFromImage`) and on the resolution read from a PNG's own header (`imageDPI`).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Catalog, Cond, Target, targetName } from "./catalog.ts";
import { blocks, callers, canRunFrom, findStep, makeStep, renameBlock, setParam, writtenVars, type Step } from "./flowTree.ts";
import { deepEqual } from "./format.ts";
import type { JSONValue } from "./json.ts";
import { imageDPI, PictureProblem, pictureFromImage, StepPicture } from "./picture.ts";

const c = Catalog.shared;

describe("CatalogTests", () => {
  const line = (step: Step) => c.summarize(step, () => "Login").map((p) => p.text).join("");

  test("theCatalogueLoadsWithEveryGroupUsed", () => {
    assert.ok(c.actions.length >= 70);
    assert.ok(deepEqual(new Set(c.actions.map((a) => a.group)), new Set(c.groups.map((g) => g.id))));
  });

  test("keysAreNamedAsTheComputerNamesThem", () => {
    const raw = { groups: [], operators: { value: [], element: [], page: [], unary: [] }, actions: [
      { type: "click", group: "g", label: "Click", summary: "", fields: [{ key: "modifiers", label: "Hold", kind: "choices", options: [["Alt", "Option"], ["Meta", "Command"], ["Shift", "Shift"]] }] },
      { type: "press", group: "g", label: "Press", summary: "", fields: [{ key: "keys", label: "Keys", kind: "keys", placeholder: "Enter, Tab, Meta+A" }] },
    ] };
    const labels = (cat: Catalog) => cat.spec("click")?.fields[0].options?.map((o) => o.label);
    const hint = (cat: Catalog) => cat.spec("press")?.fields[0].placeholder;
    const mac = new Catalog(raw as never, true);
    const pc = new Catalog(raw as never, false);
    assert.deepEqual(labels(mac), ["Option", "Command", "Shift"]);
    assert.deepEqual(labels(pc), ["Alt", "Command (Ctrl here)", "Shift"]);
    assert.equal(hint(mac), "Enter, Tab, Meta+A");
    assert.equal(hint(pc), "Enter, Tab, Control+A");
    assert.deepEqual(pc.spec("click")?.fields[0].options?.map((o) => o.value), ["Alt", "Meta", "Shift"], "only what is shown changes");
  });

  test("aNewStepGetsDefaultsAndABlockItsBranches", () => {
    assert.equal(c.newStep("loop").branches?.[0]?.cond, undefined, "a branch that takes no condition has none, not an empty one");
    assert.ok(deepEqual(c.newStep("if").branches?.[0]?.cond, new Cond().json));
    assert.equal(c.newStep("goto").p.wait, "load");
    assert.deepEqual(c.newStep("if").branches?.map((b) => b.k), ["then"]);
    assert.deepEqual(c.newStep("try").branches?.map((b) => b.k), ["try"]);
    assert.deepEqual(c.newStep("switch").branches?.map((b) => b.k), ["case"]);
    assert.equal(c.newStep("click").branches, undefined);
  });

  test("aScrollSaysWhichWayHowFarAndOverWhat", () => {
    const panel = { by: [{ css: "#list" }], name: "scrolling area" };
    assert.equal(line(c.newStep("scroll", { mode: "by", amount: 1200 })), "Scroll down 1200 px");
    assert.equal(line(c.newStep("scroll", { mode: "by", amount: -300, within: panel })), "Scroll up 300 px in scrolling area");
    assert.equal(line(c.newStep("scroll", { mode: "by", amount: "{{ step }}" })), "Scroll by {{ step }} px");
    assert.equal(line(c.newStep("scroll", { mode: "by" })), "Scroll by …");
    assert.equal(line(c.newStep("scroll", { mode: "bottom", within: panel })), "Scroll to the bottom in scrolling area");
    assert.equal(line(c.newStep("scroll", { mode: "top" })).trimEnd(), "Scroll to the top");
    assert.equal(line(c.newStep("scroll", { mode: "to", target: { by: [{ text: "Reviews" }] }, within: panel })), "Scroll until an element is in view Reviews",
      "Over isn't used when scrolling to an element");
  });

  test("aNewStepsDefaultsAreItsOwn", () => {
    const a = c.newStep("if"), b = c.newStep("if");
    assert.notEqual(a.branches![0].cond, b.branches![0].cond, "each step gets its own copy");
  });

  test("summariesFillInTheStepsOwnValues", () => {
    assert.equal(line(c.newStep("goto", { url: "https://example.com" })), "Go to https://example.com");
    assert.equal(line(c.newStep("goto")), "Go to …");
    assert.ok(line(c.newStep("click", { target: { by: [{ text: "Sign in" }] } })).includes("Sign in"));
    assert.equal(line(c.newStep("loop", { count: 3 })), "Repeat 3 times");
    const ok: JSONValue = { by: [{ text: "OK" }], name: "OK" };
    assert.equal(line(c.newStep("rclick", { on: "point", x: "12", y: "40" })), "Right click at 12, 40");
    assert.equal(line(c.newStep("click", { target: ok })), "Click OK", "a click on an element reads as before");
    assert.deepEqual(c.missing(c.newStep("dblclick", { on: "point" })), ["From the left (pixels)", "From the top (pixels)"], "a place needs both numbers, not an element");
    assert.equal(line(c.newStep("hold", { target: ok })), "Click and hold OK for 2 s", "an empty time holds for the default 2 s");
    assert.equal(line(c.newStep("hold", { target: ok, until: "change" })), "Click and hold OK until it changes");
    assert.equal(c.newStep("hold").p.button, "left", "a new hold is on the left button");
    assert.equal(line(c.newStep("hold", { target: ok, button: "right", seconds: "1.2" })), "Right click and hold OK for 1.2 s");
    assert.equal(line(c.newStep("dblhold", { target: ok, button: "right" })), "Double click and hold OK for 2 s", "a double hold is always the left button");
    assert.equal(line(c.newStep("image", { do: "hold", button: "right" })), "Right click and hold … for 2 s");
    assert.equal(line(c.newStep("dblhold", { on: "point", x: "480", y: "345", seconds: "1-2" })), "Double click and hold at 480, 345 for 1-2 s");
    assert.equal(line(c.newStep("hold", { on: "point", until: "change", watch: { by: [{ text: "Done" }], name: "Done" } })), "Click and hold at …, … until Done changes");
    assert.equal(line(c.newStep("loop", { mode: "each", list: "{{ rows }}", as: "row" })), "For each row in {{ rows }}");
    assert.ok(line(c.newStep("call", { flow: "f1" })).includes("Login"));
    const cond = c.newStep("if");
    cond.branches![0].cond = { rows: [{ left: "{{ n }}", op: "gt", right: "3" }, { target: { by: [{ css: "#buy" }] }, op: "visible" }], any: true };
    assert.equal(line(cond), "If {{ n }} is greater than 3 or #buy is visible");
    cond.branches![0].cond = { rows: [{ left: "{{ n }}", op: "gt", right: "3", not: true }, { rows: [{ target: { by: [{ css: "#buy" }] }, op: "visible" }], not: true }] };
    assert.equal(line(cond), "If not {{ n }} is greater than 3 and not (#buy is visible)", "a reversed condition doesn't read as its opposite");
    assert.equal(line(c.newStep("retry")), "Retry up to 3 times", "an empty number shows what it does when left empty");
  });

  test("missingNamesRequiredFieldsLeftEmpty", () => {
    assert.deepEqual(c.missing(c.newStep("goto")), ["Address"]);
    assert.deepEqual(c.missing(c.newStep("goto", { url: "x" })), []);
    assert.ok(c.missing(c.newStep("click", { target: { by: [{ css: " " }] } })).length > 0);
    assert.deepEqual(c.missing(c.newStep("loop")), ["Times"], "only the fields of the chosen way of looping count");
    assert.deepEqual(c.missing(makeStep({ type: "nope" })), ["Unknown action nope"]);
  });

  test("fieldsShowAsTheRunnerReadsThem", () => {
    const loop = c.spec("loop")!;
    const count = loop.fields.find((f) => f.key === "count")!;
    assert.ok(c.shows(count, loop, { mode: "" }), "an empty choice is the default (times), as in the runner");
    assert.ok(c.shows(count, loop, { mode: null }));
    assert.ok(!c.shows(count, loop, { mode: "each" }));
    // A field under a switch: shown once it is on (the catalogue says `true`, not "true").
    const tap = c.spec("phone_tap")!;
    const hold = tap.fields.find((f) => f.key === "hold")!;
    assert.ok(c.shows(hold, tap, { long: true }) && !c.shows(hold, tap, { long: false }) && !c.shows(hold, tap, {}));
  });

  test("spacesAloneAreAnEmptyRequiredField", () => {
    const goto = c.newStep("goto");
    goto.p.url = "   ";
    assert.ok(c.missing(goto).length > 0);
  });
});

describe("BlockTests", () => {
  const line = (step: Step) => c.summarize(step, () => "").map((p) => p.text).join("");

  test("blocksAreListedRenamedAndTheirInputsAreVariables", () => {
    const login = c.newStep("define", { name: "Log in", inputs: "user, password" });
    login.branches![0].steps = [c.newStep("define", { name: "Inner" })];
    const off = c.newStep("define", { name: "Off" });
    off.disabled = true;
    const run1 = c.newStep("run_block", { block: "Log in" }), run2 = c.newStep("run_block", { block: "Other" });
    const group = c.newStep("group");
    group.branches![0].steps = [run1];
    const steps = [login, off, group, run2];
    assert.deepEqual(blocks(steps).map((b) => b.name), ["Log in", "Inner"]);
    assert.deepEqual(blocks(steps)[0]?.inputs, ["user", "password"]);
    assert.ok(writtenVars(steps, c.varFields).includes("password"));
    assert.ok(!canRunFrom(steps, login.id) && !canRunFrom(steps, login.branches![0].steps[0].id) && canRunFrom(steps, run1.id));
    const following = callers(steps, "Log in");
    const renamed = renameBlock(setParam(steps, login.id, "name", "Sign in"), following, "Sign in");
    assert.ok(findStep(renamed, run1.id)?.p.block === "Sign in" && findStep(renamed, run2.id)?.p.block === "Other", "only the steps that ran it follow");
    const twin = [...steps, c.newStep("define", { name: "Log in" })];
    assert.equal(callers(twin, "Log in").length, 0, "another block has the same name, so its callers keep it");
    // Typed letter by letter, the name passes through "" and through another block's name ("Other"): the callers
    // taken at the start follow to the end, and no step of the other block's is taken along.
    let typing = [...steps, c.newStep("define", { name: "Other" })];
    const mine = callers(typing, "Log in");
    for (const name of ["Log", "", "Other", "Othe", "Sign in"]) typing = renameBlock(setParam(typing, login.id, "name", name), mine, name);
    assert.ok(findStep(typing, run1.id)?.p.block === "Sign in" && findStep(typing, run2.id)?.p.block === "Other");
  });

  test("newStepsReadPlainly", () => {
    assert.equal(line(c.newStep("define", { name: "Log in" })), "Block Log in");
    assert.equal(line(c.newStep("run_block", { block: "Log in" })), "Run block Log in");
    assert.equal(line(c.newStep("run_block")), "Run block …");
    assert.equal(line(c.newStep("wait_picture", { image: { png: "a" } })), "Wait until the picture shows");
    assert.equal(line(c.newStep("if_picture", { image: { png: "a" }, state: "hidden" })), "If the picture isn't showing");
    assert.ok(deepEqual(c.newStep("if_picture").branches?.map((b) => b.k), ["then"]) && deepEqual(c.newStep("define").branches?.map((b) => b.k), ["body"]));
    assert.ok(deepEqual(c.missing(c.newStep("wait_picture")), ["Picture"]) && deepEqual(c.missing(c.newStep("run_block")), ["Block"]));
  });
});

/** The first bytes of a PNG of `w` × `h` pixels that says it is `dpi` (CRCs left at zero: only the header is read). */
function pngHeader(w: number, h: number, dpi?: number): Uint8Array {
  const out: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) => out.push(...u32(data.length), ...Array.from(type, (ch) => ch.charCodeAt(0)), ...data, 0, 0, 0, 0);
  chunk("IHDR", [...u32(w), ...u32(h), 8, 6, 0, 0, 0]);
  if (dpi !== undefined) {
    const ppm = Math.round(dpi / 0.0254);
    chunk("pHYs", [...u32(ppm), ...u32(ppm), 1]);
  }
  chunk("IDAT", []);
  return new Uint8Array(out);
}

describe("PictureTests", () => {
  const line = (step: Step) => c.summarize(step, () => "").map((p) => p.text).join("");

  test("aRetinaScreenshotIsLookedForAtThePagesSize", () => {
    const dpi = imageDPI(pngHeader(240, 88, 144));
    assert.ok(dpi !== undefined && Math.abs(dpi - 144) < 0.1);
    const p = new StepPicture(pictureFromImage({ png: "iVBOR", width: 240, height: 88, dpi }));
    assert.ok(deepEqual(p.size, { width: 120, height: 44 }) && p.object.scale === 2 && !p.isEmpty && p.png !== undefined);
    assert.equal(new StepPicture(pictureFromImage({ png: "iVBOR", width: 120, height: 44, dpi: imageDPI(pngHeader(120, 44, 72)) })).object.scale, 1);
    assert.equal(new StepPicture(pictureFromImage({ png: "iVBOR", width: 120, height: 44, dpi: imageDPI(pngHeader(120, 44)) })).object.scale, 1, "no resolution: one pixel per point");
    assert.equal((pictureFromImage({ png: "iVBOR", width: 120, height: 44, dpi: 96 }) as { scale: number }).scale, 1, "Windows' 96 dpi is one pixel per point");
    assert.throws(() => pictureFromImage({ png: "iVBOR", width: 1800, height: 200, dpi: 72 }), PictureProblem);
    assert.throws(() => pictureFromImage({ png: "iVBOR", width: 6, height: 2 }), (e: unknown) => e instanceof PictureProblem && e.kind === "tooSmall");
    assert.throws(() => pictureFromImage({ png: "", width: 0, height: 0 }), (e: unknown) => e instanceof PictureProblem && e.kind === "unreadable");
    assert.equal(imageDPI(new TextEncoder().encode("127.0.0.1 localhost")), undefined);
  });

  test("pressPointNumberAndMatchAreKeptPlainly", () => {
    const p = new StepPicture({ png: "x", w: 10, h: 10 });
    p.point = { x: 1.4, y: 0.25 };
    assert.deepEqual(p.point, { x: 1, y: 0.25 }, "kept on the picture");
    p.nth = 1;
    assert.equal(p.object.nth, undefined, "number 1 is the default, so not stored");
    p.nth = 3;
    p.match = "loose";
    p.replace({ png: "y", w: 20, h: 8 });
    assert.ok(p.point === undefined && p.nth === undefined && p.match === "loose", "a new picture drops what was about the old one, keeps how closely to match");
  });

  test("aPictureNotInViewIsScrolledToUnlessTheStepSaysNot", () => {
    const pic: JSONValue = { png: "abc", scale: 1, w: 20, h: 10 };
    assert.equal(line(c.newStep("image", { image: pic })), "Click the picture", "scrolling is the usual way: not said");
    assert.equal(c.newStep("image", { image: pic }).p.seek, "scroll");
    assert.equal(line(c.newStep("image", { image: pic, seek: "view" })), "Click the picture (no scrolling)");
    assert.equal(line(c.newStep("image", { image: pic, within: { by: [{ css: "#results" }] } })), "Click the picture, scrolling #results");
    assert.equal(line(c.newStep("wait_picture", { image: pic, seek: "scroll" })), "Wait until the picture shows, scrolling to look");
    assert.equal(line(c.newStep("wait_picture", { image: pic, state: "hidden", seek: "scroll" })), "Wait until the picture is gone", "going away never scrolls");
    const wait = c.spec("wait_picture")!;
    const within = wait.fields.find((f) => f.key === "within")!;
    assert.ok(!c.shows(within, wait, { state: "hidden", seek: "scroll" }) && c.shows(within, wait, { seek: "scroll" }) && !c.shows(within, wait, {}));
    assert.ok(c.spec("if_picture")!.fields.every((f) => f.key !== "seek"), "a condition looks once, at what is showing");
    const p = new StepPicture(pic);
    assert.equal(p.seek, "scroll");
    p.seek = "view";
    p.replace({ png: "y", w: 20, h: 8 });
    assert.equal(p.seek, "view", "a new picture keeps how it is looked for");
    p.seek = "scroll";
    assert.equal(p.object.seek, undefined, "the usual way isn't stored");
  });

  test("picturesInTargetsSummariesAndChecks", () => {
    const pic: JSONValue = { png: "abc", scale: 1, w: 20, h: 10 };
    assert.ok(new Target({ by: [{ image: {} }] }).isFilled === false && new Target({ by: [{ image: pic }] }).isFilled);
    assert.ok(targetName({ by: [{ image: pic }] }) === "the picture" && targetName({ by: [{ css: "#go" }, { image: pic }] }) === "#go");
    assert.deepEqual(new Target({ by: [{ css: "#go" }, { image: pic }] }).pictures.map((x) => x.index), [1]);
    assert.equal(line(c.newStep("image", { image: pic })), "Click the picture");
    assert.equal(line(c.newStep("image", { image: { png: "abc", nth: 2 }, do: "hold", seconds: "1-2" })), "Click and hold the picture (number 2) for 1-2 s");
    assert.equal(line(c.newStep("image", { do: "drag", image: pic })), "Drag the picture onto …");
    assert.deepEqual(c.missing(c.newStep("image", { image: {} })), ["Picture"]);
    assert.deepEqual(c.missing(c.newStep("image", { image: pic, do: "click" })), [], "Onto belongs to Drag, hidden with it");
    assert.deepEqual(c.missing(c.newStep("image", { image: pic, do: "drag" })), ["Onto"]);
    const spec = c.spec("image")!;
    const seconds = spec.fields.find((f) => f.key === "seconds")!;
    assert.ok(!c.shows(seconds, spec, { do: "click" }) && c.shows(seconds, spec, { do: "hold" }));
  });

  test("aTargetIsACopy", () => {
    const value: JSONValue = { by: [{ css: "#a" }] };
    const t = new Target(value);
    t.name = "A";
    assert.equal((value as { name?: string }).name, undefined, "changing a Target changes nothing until its json is stored");
  });
});
