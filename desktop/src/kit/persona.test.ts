import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { emptyPersona, MAX_INTERESTS, PERSONA_SCHEMA, personaCounts, personaFromClaude, personaProblem, siteHost, tidySites, tidyWords } from "./persona.ts";

describe("PersonaTests", () => {
  test("Claude's answer becomes a tidy pack", () => {
    const answer = {
      name: "  Texan   bass angler ",
      about: "A 28-year-old in Austin.",
      lang: "EN",
      interests: [
        { name: "Bass fishing", weight: 7, searches: ["best lures", " Best  lures", "", "lake travis report"], videos: ["drop shot tips"],
          sites: ["https://www.Bassmaster.com/news", "bassmaster.com", "not a site", "ftp://files.example.com", "wired2fish.com"] },
        { name: "", searches: ["x"], videos: [], sites: [] },
        { name: "Nothing", searches: [], videos: [], sites: [] },
      ],
    };
    const p = personaFromClaude(answer, "  a Texan angler ", 0.55);
    assert.equal(p.id, "");
    assert.equal(p.name, "Texan bass angler");
    assert.equal(p.lang, "en");
    assert.equal(p.brief, "a Texan angler");
    assert.equal(p.interests.length, 1, "an interest without a name, or with nothing in it, is left out");
    assert.deepEqual(p.interests[0], { name: "Bass fishing", weight: 3, searches: ["best lures", "lake travis report"], videos: ["drop shot tips"], sites: ["bassmaster.com", "wired2fish.com"] });
    assert.throws(() => personaFromClaude({ interests: [] }, "x", 0.55), /no interests/);
    assert.throws(() => personaFromClaude(null, "x", 0.55), /no interests/);
    const many = { interests: Array.from({ length: 12 }, (_, i) => ({ name: `I${i}`, weight: 1, searches: ["a"], videos: [], sites: [] })) };
    assert.equal(personaFromClaude(many, "x", 0.55).interests.length, MAX_INTERESTS);
  });

  test("sites are hosts, as the core keeps them", () => {
    assert.equal(siteHost("HTTPS://www.Example.co.uk/path?q=1"), "example.co.uk");
    assert.equal(siteHost("user@shop.example"), "shop.example");
    assert.equal(siteHost("a.com:8080"), "a.com:8080");
    for (const bad of ["", "example", ".example.com", "example.com.", "javascript:alert(1)", "exa mple.com", "a.com:x"]) assert.equal(siteHost(bad), "", bad);
    assert.deepEqual(tidySites(["a.com", "www.a.com", "b.com", 3, null]), ["a.com", "b.com"]);
    assert.deepEqual(tidyWords(["a", "A", "  b  c ", "x".repeat(121)]), ["a", "b c"]);
  });

  test("a pack says what's missing before it can be saved", () => {
    const p = emptyPersona();
    assert.match(personaProblem(p) ?? "", /name/);
    p.name = "Angler";
    assert.match(personaProblem(p) ?? "", /at least one interest/);
    p.interests[0].searches = ["bass lures"];
    assert.match(personaProblem(p) ?? "", /needs a name/);
    p.interests[0].name = "Fishing";
    assert.equal(personaProblem(p), undefined);
    p.interests[0].sites = ["a.com", "b.com"];
    assert.equal(personaCounts(p), "1 search, 0 videos and 2 sites");
  });

  test("the answer's shape is one structured outputs takes", () => {
    // Every object closed and every field required: what structured outputs needs.
    const walk = (s: Record<string, unknown>): void => {
      if (s.type === "object") {
        assert.equal(s.additionalProperties, false);
        assert.deepEqual([...(s.required as string[])].sort(), Object.keys(s.properties as object).sort());
        for (const v of Object.values(s.properties as Record<string, Record<string, unknown>>)) walk(v);
      }
      if (s.type === "array") walk(s.items as Record<string, unknown>);
    };
    walk(PERSONA_SCHEMA as unknown as Record<string, unknown>);
  });
});
