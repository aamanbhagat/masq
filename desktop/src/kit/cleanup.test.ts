import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cleanedText, cleanupGroups, confirmText, countText, itemKey, kindsText, type CleanupItem } from "./cleanup.ts";

const item = (kind: CleanupItem["kind"], id: string, bytes?: number): CleanupItem => ({ kind, id, name: id, why: "", bytes });

describe("Clean Up", () => {
  test("sections come in the page's order and only with something in them", () => {
    const groups = cleanupGroups([item("flow", "f1"), item("browser", "aliasmode-firefox", 370e6), item("flow", "f2")]);
    assert.deepEqual(groups.map((g) => [g.kind, g.items.length]), [["browser", 1], ["flow", 2]]);
  });

  test("a key tells apart a flow and a profile that share an id", () => {
    assert.notEqual(itemKey(item("flow", "x")), itemKey(item("profile", "x")));
  });

  test("counts say the size only when there is one", () => {
    assert.equal(countText([item("browser", "a", 370e6), item("cache", "p", 1.23e9)]), "2 things, 1.60 GB");
    assert.equal(countText([item("flow", "f")]), "1 thing");
    assert.equal(kindsText([item("cache", "a"), item("cache", "b"), item("browser", "x"), item("group", "g")]), "1 browser, 2 caches and 1 group");
  });

  test("the question says what goes to the Trash and what is gone for good", () => {
    assert.deepEqual(confirmText([item("cache", "p1")]), { title: "Delete 1 thing?", message: "1 cache. This can't be undone." });
    assert.equal(confirmText([item("profile", "p1"), item("leftover", "profile:x")]).message, "1 profile and 1 leftover. They go to the Trash.");
    assert.equal(confirmText([item("profile", "p1"), item("flow", "f")]).message,
      "1 profile and 1 flow. Profiles and deleted profiles' folders go to the Trash. The rest is deleted for good.");
    assert.match(confirmText([item("leftover", "download:cloakbrowser")]).message, /can't be undone/);
  });

  test("what deleting did", () => {
    assert.deepEqual(cleanedText({ deleted: 3, freed: 2.4e9, trashed: 0, failed: [] }), { text: "Deleted 3 things and freed 2.40 GB.", isError: false });
    assert.equal(cleanedText({ deleted: 1, freed: 0, trashed: 5e8, failed: [] }).text, "Deleted 1 thing. 500 MB went to the Trash: empty it to free that room too.");
    assert.deepEqual(cleanedText({ deleted: 1, freed: 0, trashed: 0, failed: ["x"] }), { text: "Deleted 1 thing. 1 thing couldn't be deleted.", isError: true });
    assert.deepEqual(cleanedText({ deleted: 0, freed: 0, trashed: 0, failed: ["x"] }), { text: "Nothing was deleted.", isError: true });
  });
});
