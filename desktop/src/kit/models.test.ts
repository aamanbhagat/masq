import assert from "node:assert/strict";
import { test } from "node:test";
import { runTargets, waitText, withProfiles, type Profile } from "./models.ts";

test("aRunSaysWhatItRanInProfilesPhonesAndCloudBrowsers", () => {
  const items = (...ids: string[]) => ids.map((profile_id) => ({ profile_id }));
  assert.equal(runTargets(items("a", "b", "c")), "3 profiles");
  assert.equal(runTargets(items("phone:x")), "1 phone");
  assert.equal(runTargets(items("a", "phone:x", "phone:y")), "1 profile and 2 phones");
  assert.equal(runTargets(items("a", "b", "phone:x", "cloud:z")), "2 profiles, 1 phone and 1 cloud browser");
  assert.equal(runTargets([]), "0 profiles");
});

test("aWaitNeverReadsAsSixtyMinutes", () => {
  assert.equal(waitText(45), "45 s");
  assert.equal(waitText(90), "2 min");
  assert.equal(waitText(3590), "1 h"); // was "60 min"
  assert.equal(waitText(7170), "2 h"); // was "1 h 60 min"
  assert.equal(waitText(5400), "1 h 30 min");
  assert.equal(waitText(3600), "1 h");
});

test("aProfileTheCoreAnsweredWithIsListedOnce", () => {
  const p = (id: string, name: string) => ({ id, name }) as Profile;
  const list = [p("a", "A"), p("b", "B")];
  // Saved: it takes its row's place. New: it goes last. One the list has by now (a read brought it) isn't listed twice.
  assert.deepEqual(withProfiles(list, [p("b", "B2"), p("c", "C")]).map((x) => x.name), ["A", "B2", "C"]);
  assert.deepEqual(withProfiles([...list, p("c", "C")], [p("c", "C"), p("d", "D")]).map((x) => x.id), ["a", "b", "c", "d"]);
  assert.deepEqual(withProfiles(list, []), list);
});
