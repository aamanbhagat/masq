import assert from "node:assert/strict";
import { test } from "node:test";
import { ruleText } from "./format.ts";
import { moveStage, newSchedule, newStage, rangeText, removeStage, RunWatch, runTargets, scheduleWhen, waitText, withProfiles, type Profile, type RunSummary } from "./models.ts";

test("aRunSaysWhatItRanInProfilesPhonesAndCloudBrowsers", () => {
  const items = (...ids: string[]) => ids.map((profile_id) => ({ profile_id }));
  assert.equal(runTargets(items("a", "b", "c")), "3 profiles");
  assert.equal(runTargets(items("phone:x")), "1 phone");
  assert.equal(runTargets(items("a", "phone:x", "phone:y")), "1 profile and 2 phones");
  assert.equal(runTargets(items("a", "b", "phone:x", "cloud:z")), "2 profiles, 1 phone and 1 cloud browser");
  assert.equal(runTargets([]), "0 profiles");
});

test("aWaitIsSaidToTheSecondUnderAnHourAndNeverAs60Minutes", () => {
  assert.equal(waitText(45), "45 s");
  assert.equal(waitText(90), "1 min 30 s", "1.5 minutes is what was typed, not 2");
  assert.equal(waitText(300), "5 min");
  assert.equal(waitText(3599), "59 min 59 s");
  assert.equal(waitText(5400), "1 h 30 min");
  assert.equal(waitText(7170), "2 h", "not 1 h 60 min");
  assert.equal(rangeText(0, 0), "no wait");
  assert.equal(rangeText(0, 300), "up to 5 min");
  assert.equal(rangeText(300, 600), "5 min to 10 min");
});

test("aSpreadPastMidnightSaysWhichDayItEnds", () => {
  const at = (time: string, spread_minutes: number) => scheduleWhen({ ...newSchedule("f"), rule: { kind: "daily", time, days: [] }, spread_minutes }, ruleText);
  assert.match(at("09:00", 120), /between 09:00 and 11:00$/);
  assert.match(at("23:00", 120), /between 23:00 and 01:00 the next day$/);
  assert.match(at("09:00", 2 * 1440), /between 09:00 and 09:00 2 days later$/);
});

test("theFirstStageAlwaysHasProfilesOfItsOwn", () => {
  const a = { ...newStage(true), flow_id: "a", profile_ids: ["p1", "p2"] }, b = { ...newStage(false), flow_id: "b" }, c = { ...newStage(false), flow_id: "c" };
  const first = (s: typeof a[]) => [s[0].flow_id, s[0].who, s[0].profile_ids];
  assert.deepEqual(first(moveStage([a, b, c], 1, -1)), ["b", "chosen", ["p1", "p2"]], "stage 2 moved up takes over the profiles");
  assert.deepEqual(first(moveStage([a, b, c], 0, 1)), ["b", "chosen", ["p1", "p2"]], "stage 1 moved down, the same");
  assert.deepEqual(first(removeStage([a, b, c], 0)), ["b", "chosen", ["p1", "p2"]], "stage 1 removed: the next one can't run on a stage before it");
  assert.deepEqual(removeStage([a, b, c], 1), [a, c]);
  assert.deepEqual(moveStage([a, b, c], 2, -1), [a, c, b]);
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
