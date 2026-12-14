import assert from "node:assert/strict";
import { test } from "node:test";
import { StableKeys } from "./keys.ts";

test("rowsKeepTheirKeysWhenOneBeforeThemIsRemovedOrOneIsAdded", () => {
  const k = new StableKeys();
  const [a, b, c] = k.sync(3);
  assert.deepEqual(k.sync(3), [a, b, c]);
  k.remove(0);
  assert.deepEqual(k.sync(2), [b, c]);
  k.add();
  const now = k.sync(3);
  assert.deepEqual(now.slice(0, 2), [b, c]);
  assert.ok(![a, b, c].includes(now[2]));
});

test("aLengthChangedElsewhereGivesEveryRowANewKey", () => {
  const k = new StableKeys();
  const before = k.sync(2);
  const after = k.sync(1); // undo took a row back: which one isn't known
  assert.equal(after.length, 1);
  assert.ok(!before.includes(after[0]));
});
