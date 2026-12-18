import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { googleSummary, googleView, mergeGoogle, type GoogleInfo } from "./google.ts";

const now = new Date("2026-12-14T12:00:00Z");
const info = (over: Partial<GoogleInfo>): GoogleInfo => ({ id: "p", signed_in: true, since: "2026-12-10T09:00:00Z", live: null, ...over });
const live = (state: "working" | "verify" | "disabled" | "signed_out" | "none", at = "2026-12-14T11:00:00Z") => ({
  state,
  title: { working: "Signed in and working", verify: "Google wants verification", disabled: "Account disabled", signed_out: "Signed out by Google", none: "No Google sign-in" }[state],
  detail: state === "verify" ? "Google wants you to confirm the account (accounts.google.com/speedbump/idvreenable)" : "",
  email: state === "working" ? "ana@gmail.com" : "",
  checked_at: at,
});

describe("GoogleTests", () => {
  test("a sign-in not checked yet says so", () => {
    const v = googleView(info({}), now);
    assert.equal(v.label, "Signed in");
    assert.equal(v.tone, "plain");
    assert.match(v.help, /made 4 days ago/);
  });

  test("the last check shows with who and when", () => {
    const v = googleView(info({ live: live("working") }), now);
    assert.deepEqual([v.label, v.tone, v.email], ["Working", "good", "ana@gmail.com"]);
    assert.equal(v.help, "Signed in and working as ana@gmail.com. Checked 1 hour ago.");
    const w = googleView(info({ live: live("verify") }), now);
    assert.deepEqual([w.label, w.tone], ["Verify", "warn"]);
    assert.match(w.help, /speedbump\/idvreenable\)\. Checked 1 hour ago\.$/);
    assert.equal(googleView(info({ live: live("disabled") }), now).tone, "bad");
    assert.equal(googleView(info({ live: live("signed_out") }), now).label, "Signed out");
  });

  test("a sign-in made after the check makes the check out of date", () => {
    assert.equal(googleView(info({ since: "2026-12-14T11:30:00Z", live: live("signed_out") }), now).label, "Signed in");
  });

  test("no sign-in left: none, unless the account was found disabled", () => {
    assert.equal(googleView(info({ signed_in: false, since: null, live: live("working") }), now).label, "No sign-in");
    assert.equal(googleView(info({ signed_in: false, since: null, live: live("disabled") }), now).label, "Disabled");
    assert.equal(googleView(undefined, now).label, "–");
  });

  test("several checked: counted by outcome", () => {
    assert.equal(googleSummary(["working", "disabled", "working", "verify"], 1), "Google: 2 working, 1 wants verification, 1 disabled, 1 couldn't be checked.");
    assert.equal(googleSummary(["verify", "verify"], 0), "Google: 2 want verification.");
  });

  test("open profiles are said as open, and nothing checked says so", () => {
    assert.equal(googleSummary(["working"], 0, 2), "Google: 1 working, 2 are open (close them to check).");
    assert.equal(googleSummary([], 0, 0), "Nothing to check.");
  });

  test("a read sent before a live answer doesn't put back what it found", () => {
    const checked = info({ id: "a", live: live("verify") });
    const shown = { a: checked, b: info({ id: "b" }) };
    // The read was sent as number 3; the live answer about "a" came as number 4.
    const got = [info({ id: "a" }), info({ id: "b", signed_in: false, since: null })];
    const full = mergeGoogle(shown, got, true, 3, { a: 4 });
    assert.equal(full.a, checked);
    assert.equal(full.b.signed_in, false);
    // Sent after it: the read wins. A full read drops profiles no longer there, but not one set after it was sent.
    assert.equal(mergeGoogle(shown, got, true, 5, { a: 4 }).a, got[0]);
    assert.deepEqual(Object.keys(mergeGoogle({ ...shown, c: info({ id: "c" }), d: info({ id: "d" }) }, got, true, 3, { d: 9 })).sort(), ["a", "b", "d"]);
    // A read of some profiles keeps the others.
    assert.deepEqual(Object.keys(mergeGoogle(shown, [got[1]], false, 3, {})).sort(), ["a", "b"]);
  });
});
