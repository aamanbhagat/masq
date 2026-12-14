import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ReadyPersona } from "./persona.ts";
import { choiceGone, emptyPersona, MAX_INTERESTS, packTemplate, PERSONA_SCHEMA, personaCounts, personaFromClaude, personaMaxTokens, personaProblem, personaRequest, readyByCountry, fromReady, siteHost, tidySites, tidyWords } from "./persona.ts";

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

  test("names and words are cut and counted by characters, as the core counts them, never half an emoji", () => {
    const name = "a".repeat(59) + "🎣 fishing";
    const p = personaFromClaude({ name: "x".repeat(79) + "🏎️ fan", interests: [{ name, weight: 2, searches: ["🎣".repeat(100)], videos: [], sites: [] }] }, "x", 0.55);
    assert.equal(p.interests[0].name, "a".repeat(59) + "🎣");
    assert.equal(p.name, "x".repeat(79) + "🏎");
    // Every string is whole: no lone half of a surrogate pair, which the core's JSON reader refuses.
    const whole = (t: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t);
    assert.ok(whole(p.name) && whole(p.interests[0].name));
    // 100 emoji are 100 characters (200 in UTF-16): within the 120 the core allows.
    assert.deepEqual(p.interests[0].searches, ["🎣".repeat(100)]);
    assert.deepEqual(tidyWords(["é".repeat(121)]), []);
  });

  test("a warm-up's copy of a pack finds its template by id, renamed or not", () => {
    const angler = { ...emptyPersona(), id: "p1", name: "Texan angler v2" };
    const other = { ...emptyPersona(), id: "p2", name: "Texan angler" };
    const copy = { ...emptyPersona(), id: "p1", name: "Texan angler" }; // taken before the template was renamed
    assert.equal(packTemplate([other, angler], copy)?.id, "p1");
    assert.equal(packTemplate([other], { ...copy, id: "gone" })?.id, "p2", "by name when its template is gone");
    assert.equal(packTemplate([other], { ...copy, id: "gone", name: "Nobody" }), undefined);
    assert.equal(packTemplate([other], null), undefined);
  });

  test("the picker lets go of a pack that is gone, even the last one, once the list was read", () => {
    const a = { ...emptyPersona(), id: "p1", name: "A" };
    assert.equal(choiceGone("p1", [a], false), false);
    assert.equal(choiceGone("p2", [a], false), true);
    assert.equal(choiceGone("p1", [], true), true, "the last pack deleted");
    assert.equal(choiceGone("p1", [], false), false, "a list not read yet says nothing");
    assert.equal(choiceGone(null, [], true), false);
  });

  test("the more careful the effort, the more room the persona maker gets", () => {
    assert.equal(personaMaxTokens("low"), 16000);
    assert.equal(personaMaxTokens("medium"), 16000);
    assert.equal(personaMaxTokens("high"), 32000);
    assert.equal(personaMaxTokens("xhigh"), 64000);
    assert.equal(personaMaxTokens("max"), 64000);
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

describe("personaRequest", () => {
  test("says today's date and the years a search may name", () => {
    const r = personaRequest("  A fisher in Texas  ", new Date(2026, 11, 15));
    assert.match(r, /^Today is 15 December 2026\./);
    assert.match(r, /\(2026, or 2027 for what's coming\)/);
    assert.ok(r.endsWith("Make a persona pack for this person:\n\nA fisher in Texas"));
  });
});

describe("ready-made packs", () => {
  const ready = (country: string, label: string): ReadyPersona => ({
    id: `ready-${label}`, country, label, name: label, brief: `${label} in ${country}`, about: "", lang: "en", focus: 0.55,
    interests: [{ name: "Fishing", weight: 2, searches: ["bass lures"], videos: ["bass fishing"], sites: ["bassmaster.com"] }],
  });
  test("grouped by country, both in alphabetical order", () => {
    const g = readyByCountry([ready("Spain", "b"), ready("India", "z"), ready("Spain", "a")]);
    assert.deepEqual(g.map((c) => [c.country, c.packs.map((p) => p.label)]), [["India", ["z"]], ["Spain", ["a", "b"]]]);
  });
  test("a copy that is new, at the chosen focus", () => {
    const r = ready("India", "x");
    const p = fromReady(r, 0.8);
    assert.equal(p.id, "");
    assert.equal(p.focus, 0.8);
    assert.equal(p.brief, "x in India");
    assert.ok(!("country" in p) && !("label" in p));
    p.interests[0].sites.push("more.com");
    assert.deepEqual(r.interests[0].sites, ["bassmaster.com"]);
  });
});
