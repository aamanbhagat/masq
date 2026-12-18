import assert from "node:assert/strict";
import { test } from "node:test";
import { RunWatch, runTargets, waitText, withProfiles, type Profile, type RunSummary } from "./models.ts";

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

test("aFinishedRunIsToldByWhatItRanInAndHowManyWereDone", () => {
  const run = (status: string, items: [string, string][]): RunSummary[] => [{
    id: "r1", flow_name: "Restock", trigger: "manual", started_at: "2026-12-17T10:00:00Z", status,
    items: items.map(([profile_id, s]) => ({ profile_id, profile_name: profile_id, status: s, note: null, error: null })),
  } as unknown as RunSummary];
  const ended = (items: [string, string][]) => {
    const watch = new RunWatch();
    watch.news(run("running", items.map(([id]) => [id, "running"])));
    return watch.news(run("done", items))[0]?.body;
  };
  assert.equal(ended([["a", "ok"], ["b", "ok"]]), "All 2 profiles done.");
  assert.equal(ended([["phone:x", "ok"], ["phone:y", "ok"]]), "All 2 phones done."); // was "All 2 profiles done."
  assert.equal(ended([["a", "ok"], ["cloud:z", "ok"]]), "All done: 1 profile and 1 cloud browser.");
  assert.equal(ended([["a", "ok"], ["b", "stopped"], ["c", "ok"]]), "2 of 3 done."); // one was stopped: not "All 3"
});
