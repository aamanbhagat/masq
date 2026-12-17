import assert from "node:assert/strict";
import { test } from "node:test";
import { ruleText } from "./format.ts";
import { newSchedule, rangeText, runTargets, scheduleWhen, waitText } from "./models.ts";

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
