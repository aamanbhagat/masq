import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bytesText, cloudCantRun, euro, keyMessage, liveInfo, modifierBits, pointOnPicture, runOutput, runPhase, runSteps, schemaOf, sessionBytes, sessionName,
  sessionPhase, sessionPlace, sessionTraffic, type CloudSession,
} from "./cloud.ts";

test("aCloudBrowsersPhaseReadsWhateverClearcoteCallsIt", () => {
  const s = (p: Partial<CloudSession>): CloudSession => ({ id: "bs_abc123456", ...p });
  assert.equal(sessionPhase(s({ status: "running" })), "running");
  assert.equal(sessionPhase(s({ status: "queued" })), "starting");
  assert.equal(sessionPhase(s({ status: "running", masq_held: "connecting" })), "starting", "Masq is still connecting to it");
  assert.equal(sessionPhase(s({ status: "ended" })), "ended");
  assert.equal(sessionPhase(s({ status: "failed" })), "failed");
  assert.equal(sessionPhase(s({ status: "something-new" })), "running", "an unknown status is shown as on, so it can be stopped");
  assert.equal(sessionName(s({})), "Cloud browser 123456");
  assert.equal(sessionName(s({ note: " Shop " })), "Shop");
  assert.equal(sessionBytes(s({ usage: { bytes: 2_500_000 } })), 2_500_000);
  assert.equal(sessionPlace(s({ country: "de", city: "Munich" })), "Munich, DE");
});

test("trafficAndMoneyReadAsAPersonWouldSayThem", () => {
  assert.deepEqual(sessionTraffic({ traffic: [{ host: "a.com", bytes: 10 }, { host: "b.com", bytes: 30 }] }), [{ site: "b.com", bytes: 30 }, { site: "a.com", bytes: 10 }]);
  assert.deepEqual(sessionTraffic({ traffic: { "a.com": 5 } }), [{ site: "a.com", bytes: 5 }]);
  assert.equal(bytesText(512), "512 B");
  assert.equal(bytesText(2_345_678), "2.35 MB");
  assert.equal(bytesText(1_240_000_000), "1.24 GB");
  assert.equal(euro(4.6), "€4.60");
  assert.equal(euro(0.0031), "€0.0031");
  assert.equal(euro(0.003), "€0.003");
  assert.equal(euro(0.00001), "<€0.0001", "a few kilobytes isn't shown as “€0.”");
});

test("aRunsAnswerAndStepsAreFoundWhereverTheyAre", () => {
  const r = { id: "run_1", status: "succeeded", result: { status: "done", output: { plan: "Pro" }, markdown: "Plan: Pro", steps: [{ summary: "Opened the page", url: "https://x" }, "Read it"] } };
  assert.equal(runPhase(r), "succeeded");
  assert.deepEqual(runOutput(r).json, { plan: "Pro" });
  assert.deepEqual(runSteps(r), [{ text: "Opened the page", url: "https://x" }, { text: "Read it" }]);
  assert.equal(runPhase({ id: "r", status: "waiting_for_human" }), "waiting");
});

test("theAnswersShapeIsAJsonSchemaOfItsFields", () => {
  assert.equal(schemaOf([{ name: " ", kind: "text" }], false), "");
  assert.deepEqual(JSON.parse(schemaOf([{ name: "price", kind: "number" }, { name: "inStock", kind: "yesno" }], false)), {
    type: "object", properties: { price: { type: "number" }, inStock: { type: "boolean" } }, required: ["price", "inStock"],
  });
  assert.equal(JSON.parse(schemaOf([{ name: "title", kind: "text" }], true)).properties.items.type, "array");
});

test("theLiveScreenGetsKeysAsTheCloudBrowsersWindowsWouldMeanThem", () => {
  const ev = (type: string, key: string, code: string, keyCode: number, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
    ({ type, key, code, keyCode, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  assert.deepEqual(keyMessage(ev("keydown", "a", "KeyA", 65), true), { t: "key", e: "down", key: "a", code: "KeyA", kc: 65, m: 0, text: "a" });
  // ⌘ on a Mac is Control there, and ⌘C carries no letter.
  assert.deepEqual(keyMessage(ev("keydown", "Meta", "MetaLeft", 91, { metaKey: true }), true), { t: "key", e: "down", key: "Control", code: "ControlLeft", kc: 17, m: 2 });
  assert.equal(keyMessage(ev("keydown", "c", "KeyC", 67, { metaKey: true }), true)?.text, undefined);
  // An event whose fields are getters, as a DOM KeyboardEvent's are: they are read, not copied.
  class Ev {
    readonly f: ReturnType<typeof ev>;
    constructor(f: ReturnType<typeof ev>) {
      this.f = f;
    }
    get type() { return this.f.type; }
    get key() { return this.f.key; }
    get code() { return this.f.code; }
    get keyCode() { return this.f.keyCode; }
    get ctrlKey() { return this.f.ctrlKey; }
    get metaKey() { return this.f.metaKey; }
    get altKey() { return this.f.altKey; }
    get shiftKey() { return this.f.shiftKey; }
  }
  assert.equal(keyMessage(new Ev(ev("keydown", "a", "KeyA", 65, { metaKey: true })), true)?.m, 2, "⌘A from a real event is Ctrl+A");
  // The modifiers go on the key itself: Clearcote doesn't hold a Control key down for the next one (measured).
  assert.equal(keyMessage(ev("keydown", "a", "KeyA", 65, { metaKey: true }), true)?.m, 2, "⌘A is Ctrl+A");
  assert.equal(keyMessage(ev("keyup", "a", "KeyA", 65, { metaKey: true }), true)?.m, 2);
  assert.equal(keyMessage(ev("keydown", "a", "KeyA", 65, { ctrlKey: true }), false)?.m, 2);
  assert.equal(keyMessage(ev("keydown", "A", "KeyA", 65, { shiftKey: true }), true)?.m, 8, "Shift stays with a capital");
  // A Mac's Option letter is its own character: no Alt, or Windows would take it as a menu shortcut.
  assert.deepEqual(keyMessage(ev("keydown", "é", "KeyE", 69, { altKey: true }), true), { t: "key", e: "down", key: "é", code: "KeyE", kc: 69, m: 0, text: "é" });
  assert.equal(keyMessage(ev("keydown", "f", "KeyF", 70, { altKey: true }), false)?.m, 1, "Alt+F off a Mac is Alt+F");
  // AltGr on Windows holds Ctrl and Alt: the character is typed, without them.
  const altGr = { ...ev("keydown", "@", "KeyQ", 81, { ctrlKey: true, altKey: true }), getModifierState: (k: string) => k === "AltGraph" };
  assert.deepEqual(keyMessage(altGr, false), { t: "key", e: "down", key: "@", code: "KeyQ", kc: 81, m: 0, text: "@" });
  assert.equal(keyMessage({ ...ev("keydown", "c", "KeyC", 67, { ctrlKey: true }), getModifierState: () => false }, false)?.text, undefined, "Ctrl+C stays a shortcut");
  assert.equal(keyMessage(ev("keyup", "a", "KeyA", 65), true)?.text, undefined);
  assert.equal(keyMessage(ev("keydown", "Dead", "Quote", 0), true), undefined);
  assert.equal(modifierBits({ altKey: false, ctrlKey: false, metaKey: true, shiftKey: true }, true), 2 | 8);
  assert.equal(modifierBits({ altKey: true, ctrlKey: false, metaKey: true, shiftKey: false }, false), 1 | 4);
});

test("aPointMapsOntoThePictureFittedInItsBox", () => {
  // A 1000×500 picture in a 500×500 box is drawn 500×250, 125 from the top.
  assert.deepEqual(pointOnPicture(250, 250, { width: 500, height: 500 }, { width: 1000, height: 500 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(pointOnPicture(0, 125, { width: 500, height: 500 }, { width: 1000, height: 500 }), { x: 0, y: 0 });
  assert.equal(pointOnPicture(250, 50, { width: 500, height: 500 }, { width: 1000, height: 500 }), undefined, "above the picture");
  assert.deepEqual(liveInfo({ url: "https://a", title: "A", tabs: [{}, {}] }), { url: "https://a", title: "A", tabs: 2 });
});

test("aFlowRunsOnlyOnARunningCloudBrowserMasqCanDrive", () => {
  const held: CloudSession = { id: "bs_1", status: "running", masq_held: "connected" };
  assert.equal(cloudCantRun(held), null);
  assert.equal(cloudCantRun({ id: "bs_2", status: "running", keepAlive: true }), null, "Keep running: Masq connects again");
  assert.equal(cloudCantRun({ id: "bs_3", status: "running" }), "Started outside Masq");
  assert.equal(cloudCantRun({ id: "bs_4", status: "running", masq_held: "connecting" }), "Starting");
  assert.equal(cloudCantRun({ id: "bs_5", status: "ended", masq_held: "connected" }), "Ended");
});
