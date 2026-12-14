import assert from "node:assert/strict";
import { test } from "node:test";
import { runTargets } from "./models.ts";

test("aRunSaysWhatItRanInProfilesPhonesAndCloudBrowsers", () => {
  const items = (...ids: string[]) => ids.map((profile_id) => ({ profile_id }));
  assert.equal(runTargets(items("a", "b", "c")), "3 profiles");
  assert.equal(runTargets(items("phone:x")), "1 phone");
  assert.equal(runTargets(items("a", "phone:x", "phone:y")), "1 profile and 2 phones");
  assert.equal(runTargets(items("a", "b", "phone:x", "cloud:z")), "2 profiles, 1 phone and 1 cloud browser");
  assert.equal(runTargets([]), "0 profiles");
});
