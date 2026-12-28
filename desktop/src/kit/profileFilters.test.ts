import test from "node:test";
import assert from "node:assert/strict";
import { matchesFilter, type FilterFacts } from "./profileFilters.ts";
import { runQueue } from "./bulkCheck.ts";

const facts: FilterFacts = { proxyFailing: false, warmed: true, gmailHeld: false, runFailed: false, lastUsed: "2026-12-01T00:00:00Z" };

test("unused means more than 30 days", () => {
  assert.equal(matchesFilter("unused", facts, Date.parse("2026-12-30T00:00:00Z")), false);
  assert.equal(matchesFilter("unused", facts, Date.parse("2027-01-02T00:00:00Z")), true);
  assert.equal(matchesFilter("notWarmed", facts), false);
});

test("a check that finds every key taken is tried again, one at a time", async () => {
  let running = 0;
  const done: string[] = [];
  const errors: string[] = [];
  await runQueue(
    ["a", "b", "c"],
    async (id) => {
      if (running > 0) throw new Error("Your license key is in use. Stop a profile to launch another.");
      running += 1;
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      done.push(id);
    },
    (id) => errors.push(id),
    () => false,
  );
  assert.deepEqual(done.sort(), ["a", "b", "c"]);
  assert.deepEqual(errors, []);
});
