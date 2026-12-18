import assert from "node:assert/strict";
import { test } from "node:test";
import { newQueue, queued, ReadOrder } from "./serial.ts";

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

test("anAnswerThatComesAfterALaterOneIsDropped", () => {
  const order = new ReadOrder();
  const first = order.ask(), second = order.ask();
  assert.equal(order.take(second), true);
  assert.equal(order.take(first), false, "the earlier read answered last: what it brings is older");
  assert.equal(order.take(order.ask()), true);
});

test("aChangeMadeHereOvertakesTheReadsStillOut", () => {
  const order = new ReadOrder();
  assert.equal(order.overtake(), false, "no read is out: nothing to read again");
  const out = order.ask();
  assert.equal(order.overtake(), true, "a read is out: it was asked before the change");
  assert.equal(order.take(out), false);
  assert.equal(order.take(order.ask()), true);
  assert.equal(order.overtake(), false);
});
