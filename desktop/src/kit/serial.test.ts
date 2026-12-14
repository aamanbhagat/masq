import assert from "node:assert/strict";
import { test } from "node:test";
import { newQueue, queued } from "./serial.ts";

test("aSecondCallWaitsForTheFirstInsteadOfRunningBesideIt", async () => {
  let running = 0, most = 0, dirty = true, saves = 0;
  const q = newQueue();
  const save = () =>
    queued(q, async () => {
      running += 1;
      most = Math.max(most, running);
      if (dirty) {
        await new Promise((r) => setTimeout(r, 5));
        saves += 1;
        dirty = false;
      }
      running -= 1;
      return true;
    });
  const both = await Promise.all([save(), save(), save()]);
  assert.deepEqual(both, [true, true, true]);
  assert.equal(most, 1);
  assert.equal(saves, 1);
});

test("aFailedCallDoesNotStopTheNextOne", async () => {
  let n = 0;
  const q = newQueue();
  const go = () =>
    queued(q, async () => {
      n += 1;
      if (n === 1) throw new Error("no");
      return n;
    });
  await assert.rejects(go());
  assert.equal(await go(), 2);
});
