import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRecorded, type Loc, type Step } from "./flowTree.ts";
import type { JSONObject } from "./json.ts";
import type { RecordedEditBody } from "./models.ts";
import type { FlowVar } from "./flowTree.ts";
import { PhoneRecorder, SETTLE_MS, fitRecording, targetAt, type Skipped } from "./phoneRecord.ts";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
const n = (text: string, b: JSONObject, extra: JSONObject = {}, children: JSONObject[] = []): JSONObject =>
  ({ text, contentDescription: "", hint: "", resourceId: "", className: "android.widget.TextView", boundsInScreen: b, isVisibleToUser: true, children, ...extra });

/** A sign-in screen in the phone's own pixels (1080 × 2400). */
function signIn(app = "com.example.shop"): JSONObject {
  return {
    a11y_tree: n("", box(0, 0, 1080, 2400), {}, [
      n("Welcome back", box(80, 300, 1000, 420)),
      n("", box(80, 600, 1000, 740), { hint: "Email", className: "android.widget.EditText" }),
      n("", box(80, 800, 1000, 940), { hint: "Password", className: "android.widget.EditText", isPassword: true }),
      n("", box(80, 1040, 1000, 1180), { className: "android.widget.Button" }, [n("Buy", box(400, 1080, 680, 1140))]),
      n("", box(80, 1240, 1000, 1380), { className: "android.widget.Button" }, [n("Buy", box(400, 1280, 680, 1340))]),
      n("", box(940, 120, 1040, 220), { resourceId: "com.example.shop:id/close", className: "android.widget.ImageView" }),
      n("", box(0, 2200, 200, 2400), { className: "android.widget.ImageView" }),
    ]),
    device_context: { screen_bounds: { width: 1080, height: 2400 } },
    phone_state: { packageName: app },
  };
}

function homeScreen(): JSONObject {
  return {
    a11y_tree: n("", box(0, 0, 1080, 2400), {}, [n("Gmail", box(100, 1800, 300, 2000), { contentDescription: "Gmail" })]),
    device_context: { screen_bounds: { width: 1080, height: 2400 } },
    phone_state: { packageName: "com.google.android.apps.nexuslauncher" },
  };
}

/** A recorder whose edits are applied to a list of steps, as the flow builder applies them. */
function recording(ios: boolean | (() => boolean) = false) {
  let steps: Step[] = [];
  let at: Loc = { branch: 0, index: 0 };
  const vars: FlowVar[] = [];
  const skipped: Skipped[] = [];
  const rec = new PhoneRecorder({
    ios,
    taken: ["phone_password"],
    skipped: (w) => skipped.push(w),
    emit: (e: RecordedEditBody) => {
      if (e.op === "var" && e.var) {
        const i = vars.findIndex((v) => v.name === e.var!.name);
        if (i >= 0) vars[i] = e.var;
        else vars.push(e.var);
        return;
      }
      [steps, at] = applyRecorded(steps, { op: e.op, step: e.step, id: e.id, p: e.p, at });
    },
  });
  // The live picture is half the phone's size.
  const video = { w: 540, h: 1200 };
  const tap = (x: number, y: number, t: number, ms = 80) => {
    rec.down({ x, y }, video, t);
    rec.up({ x, y }, video, t + ms);
  };
  const type = (text: string, t: number) => [...text].forEach((key, i) => rec.key({ key, code: "", ctrl: false, meta: false, alt: false }, t + i * 50));
  const key = (key: string, t: number, mods: Partial<{ ctrl: boolean; meta: boolean }> = {}) =>
    rec.key({ key, code: key, ctrl: false, meta: false, alt: false, ...mods }, t);
  return { rec, video, tap, type, key, skipped, vars, get steps() { return steps; } };
}

test("aTapIsNamedAfterWhatItHitFromAReadTakenOnceTheScreenSettled", () => {
  const r = recording();
  r.rec.read(signIn(), 1000); // the screen as the person sees it
  r.tap(270, 555, 5000); // the first Buy button, in the picture's pixels
  assert.deepEqual(r.steps.map((s) => [s.type, s.p]), [["phone_tap", { on: "either", text: "Buy", x: 540, y: 1110 }]]);
  // The second Buy is found as the second, and it keeps the place it was as a fallback.
  r.rec.read(signIn(), 5000 + SETTLE_MS + 100);
  r.tap(270, 655, 9000);
  assert.deepEqual(r.steps[1].p, { on: "either", text: "Buy", nth: 2, x: 540, y: 1310 });
  // An element with no words is found by its id.
  r.rec.read(signIn(), 12000);
  assert.deepEqual(targetAt(signIn(), { x: 990, y: 170 }), { text: "close", nth: 1, password: false });
  // Nothing with a name there: a tap on the place stays one.
  assert.equal(targetAt(signIn(), { x: 100, y: 2300 }), null);
  r.tap(50, 1150, 13000);
  assert.deepEqual(r.steps[2].p, { on: "point", x: 100, y: 2300 });
});

test("aTapWithoutASettledReadIsATapOnAPlaceUntilOneComes", () => {
  const r = recording();
  r.tap(270, 555, 1000);
  assert.deepEqual(r.steps[0].p, { on: "point", x: 270, y: 555 }, "no read yet: the picture's own pixels");
  // A read asked before the tap, answered after it: names it then, in the phone's pixels.
  r.rec.read(signIn(), 900);
  assert.deepEqual(r.steps[0].p, { on: "either", text: "Buy", x: 540, y: 1110 });
  // A read asked too soon after the input before (the screen still changing) doesn't.
  r.tap(270, 555, 3000);
  r.rec.read(signIn(), 1100 + SETTLE_MS - 50);
  assert.equal(r.steps[1].p.on, "point");
  // Nor does one asked after the tap: by then the tap may have changed the screen.
  r.rec.read(signIn(), 3200);
  assert.equal(r.steps[1].p.on, "point");
});

test("longPressesDragsButtonsAndWheelTurnsBecomeTheirSteps", () => {
  const r = recording();
  r.rec.read(signIn(), 0);
  r.tap(100, 100, 1000, 900);
  assert.deepEqual(r.steps[0].p, { on: "point", x: 200, y: 200, long: true, hold: 0.9 });
  r.rec.down({ x: 270, y: 1000 }, r.video, 3000);
  r.rec.move({ x: 270, y: 700 }, r.video);
  r.rec.up({ x: 270, y: 400 }, r.video, 3400);
  assert.deepEqual([r.steps[1].type, r.steps[1].p], ["phone_swipe", { dir: "points", x1: 540, y1: 2000, x2: 540, y2: 800, seconds: 0.4 }]);
  r.rec.nav("back", 4000);
  r.rec.nav("back", 4300);
  r.rec.nav("home", 4600);
  assert.deepEqual(r.steps.slice(2).map((s) => s.p), [{ button: "back", count: 2 }, { button: "home" }]);
  // Wheel turns close together: one swipe, the finger moving up to scroll down.
  r.rec.scroll(0, 100, 0, 5000);
  r.rec.scroll(0, 200, 0, 5200);
  r.rec.scroll(0, -100, 0, 9000);
  assert.deepEqual(r.steps.slice(4).map((s) => [s.type, s.p]), [["phone_swipe", { dir: "up", distance: 36 }], ["phone_swipe", { dir: "down", distance: 12 }]]);
  // A second finger can't be replayed.
  r.rec.down({ x: 1, y: 1 }, r.video, 10000);
  r.rec.down({ x: 2, y: 2 }, r.video, 10010);
  assert.deepEqual(r.skipped, ["multitouch"]);
});

test("typedTextIsOneStepAndAPasswordGoesIntoASecretVariable", () => {
  const r = recording();
  r.rec.read(signIn(), 0);
  r.tap(270, 335, 1000); // Email
  r.type("ana@exampel", 2000);
  r.key("Backspace", 3000);
  r.key("Backspace", 3050);
  r.type("le.com", 3100);
  r.key("Enter", 4000);
  assert.deepEqual(r.steps.map((s) => s.p), [{ on: "either", text: "Email", x: 540, y: 670 }, { text: "ana@example.com", enter: true }]);
  r.rec.read(signIn(), 4000 + SETTLE_MS);
  r.tap(270, 435, 6000); // Password
  r.type("hunter2", 7000);
  assert.deepEqual(r.steps[3].p, { text: "{{ phone_password_2 }}" }, "never in the step; a name the flow doesn't have");
  assert.deepEqual(r.vars, [{ name: "phone_password_2", type: "secret", default: "hunter2" }]);
  // Backspace and Enter with nothing typed are the phone's own keys; Tab too.
  r.rec.nav("back", 8000);
  r.key("Backspace", 8100);
  r.key("Tab", 8200);
  assert.deepEqual(r.steps.slice(-2).map((s) => s.p), [{ button: "delete" }, { button: "tab" }]);
});

test("aPasswordTypedBeforeTheTapWasNamedIsHiddenOnceItIs", () => {
  const r = recording();
  r.tap(270, 435, 1000);
  r.type("secret", 1200);
  assert.deepEqual(r.steps[1].p, { text: "secret" });
  r.rec.read(signIn(), 500);
  assert.deepEqual(r.steps[1].p, { text: "{{ phone_password_2 }}" });
  assert.equal(r.vars[0].default, "secret");
});

test("aTapThatOpenedAnAppFromTheHomeScreenBecomesOpenApp", () => {
  const r = recording();
  r.rec.read(homeScreen(), 0);
  r.tap(100, 950, 1000);
  assert.deepEqual(r.steps[0].p, { on: "either", text: "Gmail", x: 200, y: 1900 });
  r.rec.read(signIn("com.google.android.gm"), 1080 + SETTLE_MS);
  assert.deepEqual([r.steps[0].type, r.steps[0].p], ["phone_app", { do: "open", app: "com.google.android.gm" }]);
  // On an iPhone Mobilerun can't open apps: the tap stays.
  const ios = recording(true);
  ios.rec.read(homeScreen(), 0);
  ios.tap(100, 950, 1000);
  ios.rec.read(signIn("com.google.android.gm"), 1080 + SETTLE_MS);
  assert.equal(ios.steps[0].type, "phone_tap");
  // Known to be an iPhone only after recording started (the phone list loaded late): still a tap.
  let known = false;
  const late = recording(() => known);
  late.rec.read(homeScreen(), 0);
  known = true;
  late.tap(100, 950, 1000);
  late.rec.read(signIn("com.google.android.gm"), 1080 + SETTLE_MS);
  assert.equal(late.steps[0].type, "phone_tap");
});

test("keysNoPhoneStepCanDoAreSaidAndAPasteLeavesANote", () => {
  const r = recording();
  r.key("ArrowDown", 1000);
  r.key("Escape", 1100);
  r.key("Shift", 1200);
  r.key("v", 1300, { meta: true });
  assert.deepEqual(r.skipped, ["keys", "keys", "paste"]);
  assert.deepEqual(r.steps.map((s) => s.type), ["comment"]);
});

test("aTurnedScreenIsScaledTheRightWayRound", () => {
  const r = recording();
  r.rec.read(signIn(), 0); // read upright, 1080 × 2400
  r.rec.down({ x: 600, y: 270 }, { w: 1200, h: 540 }, 5000); // now on its side in the picture
  r.rec.up({ x: 600, y: 270 }, { w: 1200, h: 540 }, 5050);
  assert.deepEqual([r.steps[0].p.x, r.steps[0].p.y], [1200, 540]);
});

test("textAllTakenBackWithBackspaceLeavesNoEmptyTypeStep", () => {
  const r = recording();
  r.rec.read(signIn(), 0);
  r.tap(270, 335, 1000); // Email
  r.type("a", 2000);
  r.key("Backspace", 2100);
  assert.deepEqual(r.steps.map((s) => s.type), ["phone_tap"], "no Type step that types nothing");
  r.type("ana", 2200);
  assert.deepEqual(r.steps.map((s) => s.p), [{ on: "either", text: "Email", x: 540, y: 670 }, { text: "ana" }]);
  // A password taken back and typed again keeps one secret variable.
  r.rec.read(signIn(), 2400 + SETTLE_MS);
  r.tap(270, 435, 5000); // Password
  r.type("x", 6000);
  r.key("Backspace", 6100);
  r.type("hunter2", 6200);
  assert.deepEqual(r.steps[3].p, { text: "{{ phone_password_2 }}" });
  assert.equal(r.steps.length, 4);
  assert.deepEqual(r.vars, [{ name: "phone_password_2", type: "secret", default: "hunter2" }]);
});

test("aRecordedPasswordKeepsItsOwnVariableInAFlowThatHasOneOfThatName", () => {
  const steps: Step[] = [
    { id: "a", type: "phone_tap", p: { text: "Password" } },
    { id: "b", type: "phone_type", p: { text: "{{ phone_password }}" } },
    { id: "c", type: "phone_type", p: { text: "{{ phone_password_2 }}", enter: true } },
  ];
  const vars: FlowVar[] = [{ name: "phone_password", type: "secret", default: "second" }, { name: "phone_password_2", type: "secret", default: "pin" }];
  // The flow has a phone_password from an earlier recording: this one's goes in under a free name, and its step types it.
  const fit = fitRecording(steps, vars, ["user", "phone_password"]);
  assert.deepEqual(fit.vars.map((v) => [v.name, v.default]), [["phone_password_3", "second"], ["phone_password_2", "pin"]]);
  assert.deepEqual(fit.steps.map((s) => s.p.text), ["Password", "{{ phone_password_3 }}", "{{ phone_password_2 }}"]);
  assert.equal(fit.steps[2].p.enter, true);
  // Nothing of that name in the flow: as recorded.
  assert.deepEqual(fitRecording(steps, vars, ["user"]), { steps, vars });
});
