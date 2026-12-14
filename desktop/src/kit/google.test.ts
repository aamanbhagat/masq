import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { googleSummary, googleView, type GoogleInfo } from "./google.ts";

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
    assert.equal(googleSummary(["working", "disabled", "working", "verify"], 1), "Google: 2 working, 1 want verification, 1 disabled, 1 couldn't be checked.");
  });
});
