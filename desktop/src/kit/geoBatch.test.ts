import test from "node:test";
import assert from "node:assert/strict";
import { dropReason, handOut, sessionUrls, testSessions, type Session } from "./geoBatch.ts";

const ok = (ip: string, country = "IN") => ({ at: "", ok: true, ip, country });

test("sessions differ, and an address without the ID gives only one", () => {
  let n = 0;
  assert.equal(sessionUrls((id) => `socks5://u-${id}@h:1`, () => `${n++}`, 5).length, 5);
  assert.equal(sessionUrls(() => "socks5://u@h:1", () => `${n++}`, 5).length, 1);
});

test("failures, the wrong country and a repeated IP are dropped", () => {
  const taken = new Set(["1.1.1.1"]);
  assert.equal(dropReason(ok("2.2.2.2"), "in", taken), undefined);
  assert.ok(dropReason(ok("1.1.1.1"), "in", taken));
  assert.ok(dropReason(ok("2.2.2.2", "US"), "in", taken));
  assert.ok(dropReason({ at: "", ok: false }, "", taken));
});

test("each profile gets its own, extras are spares, and short batches leave profiles alone", () => {
  const sessions: Session[] = [
    { address: "a", check: ok("1") },
    { address: "b", check: ok("2"), dropped: "x" },
    { address: "c", check: ok("3") },
  ];
  assert.deepEqual(handOut(sessions, ["p1"]).map((x) => [x.address, x.profile_id]), [["a", "p1"], ["c", undefined]]);
  assert.deepEqual(handOut(sessions, ["p1", "p2", "p3"]).map((x) => x.profile_id), ["p1", "p2"]);
});

test("no session is handed out from the IP of a profile that keeps its proxy", () => {
  const sessions: Session[] = [
    { address: "a", check: ok("1") },
    { address: "b", check: ok("2") },
  ];
  // Three profiles, two sessions: p3 keeps its proxy, which exits from IP 1.
  assert.deepEqual(handOut(sessions, ["p1", "p2", "p3"], new Map([["1", ["p3"]]])).map((x) => [x.address, x.profile_id]), [["b", "p1"]]);
  // A profile that is being changed gives its IP up.
  assert.equal(handOut(sessions, ["p1", "p2"], new Map([["1", ["p2"]]])).length, 2);
  // Losing one session leaves p2 where it is, which rules out the other as well.
  assert.equal(handOut(sessions, ["p1", "p2"], new Map([["1", ["other"]], ["2", ["p2"]]])).length, 0);
});

test("sessions are tested in place, and one sharing an exit IP is dropped", async () => {
  const got: Session[] = [{ address: "a" }, { address: "b" }, { address: "c" }];
  const taken = new Set<string>();
  await testSessions(got, 0, {
    check: async (address) => ({ at: "", ok: true, ip: address === "c" ? "2" : "1", country: "us" }),
    judge: (c) => dropReason(c, "us", taken),
    taken,
    live: () => true,
    tested: () => {},
    atOnce: 1,
  });
  assert.deepEqual(got.map((s) => s.dropped === undefined), [true, false, true]);
});
