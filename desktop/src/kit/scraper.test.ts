// Port of app/Tests/MasqKitTests/ScraperTests.swift and ScraperStepTests.swift (and the address count case of
// ReviewFixTests.swift).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Catalog } from "./catalog.ts";
import { decodeFlow, makeStep, newFlow } from "./flowTree.ts";
import { deepEqual } from "./format.ts";
import { asArray, member, parseJSON, type JSONObject } from "./json.ts";
import { decodeFlowEvent } from "./models.ts";
import {
  decodeScraperSpec, flowIsScraper, flowScraper, newScrapeField, newScraperFlow, newScraperSpec, scrapeSummary, scraperAddressCount,
  scraperColumns, scraperKind, scraperMaxAddresses, setFlowScraper, setStepScraperSpec, stepScraperSpec,
} from "./scraper.ts";

describe("ScraperTests", () => {
  test("aNewScraperIsAFlowWithOneScrapeStep", () => {
    const flow = newScraperFlow("Shop");
    assert.ok(flowIsScraper(flow) && flow.steps.length === 1 && flow.steps[0].type === "scrape" && deepEqual(flow.outputs, ["scrape"]));
    const spec = flowScraper(flow);
    spec.urls = "shop.test/list?page={1-5}\nshop.test/other";
    spec.items = ".card";
    spec.fields = [newScrapeField("title", "h3"), newScrapeField("link", "a", "link")];
    spec.follow.field = "link";
    spec.output.formats = ["csv", "jsonl"];
    const id = flow.steps[0].id;
    setFlowScraper(flow, spec);
    assert.ok(flow.steps.length === 1 && flow.steps[0].id === id, "the step keeps its id");
    assert.ok(deepEqual(flowScraper(flow), spec));
    assert.equal(scraperAddressCount(spec), 6);
    assert.deepEqual(scraperColumns(spec), ["title", "link"]);

    // What the runner reads: its own key names, through a save and a load.
    const wire = JSON.parse(JSON.stringify(flow));
    assert.equal(wire.kind, "scraper");
    const p = asArray(wire.steps)?.[0] ? member(wire.steps[0], "p") : undefined;
    assert.ok(member(member(p, "follow"), "field") === "link" && asArray(member(member(p, "output"), "formats"))?.length === 2 && member(p, "max_pages") === 500);
    const back = decodeFlow(wire);
    assert.ok(deepEqual(back, flow) && deepEqual(flowScraper(back), spec));
  });

  test("aSetupWrittenByHandStillLoads", () => {
    const p = parseJSON(`{"urls": "a.test", "max_pages": "40", "next": {"how": "click", "sel": "#next", "max": "7"}, "fields": [{"name": "x", "sel": ".x"}]}`) as JSONObject;
    const flow = newFlow("Hand");
    flow.kind = scraperKind;
    flow.steps = [makeStep({ type: "scrape", p })];
    const spec = flowScraper(flow);
    assert.ok(spec.max_pages === 40 && spec.next.max === 7 && spec.next.how === "click" && spec.fields[0].take === "text" && spec.fields[0].id !== "");
    assert.ok(deepEqual(spec.output.formats, ["csv", "xlsx"]) && spec.robots && scraperAddressCount(spec) === 1);
    assert.equal(scraperAddressCount(newScraperSpec()), 0);
    const file = { ...spec, urls_file: "/tmp/list.csv" };
    assert.equal(scraperAddressCount(file), undefined);
  });

  test("aRunsSummaryIsRead", () => {
    const s = scrapeSummary(parseJSON(`{"rows": 12, "new": 3, "pages": 2, "failed": 0, "files": ["/a/x.csv"], "folder": "/a"}`));
    assert.ok(s?.rows === 12 && s.new === 3 && deepEqual(s.files, ["/a/x.csv"]));
    assert.equal(scrapeSummary(parseJSON(`{"limit": 4}`)), undefined);
  });

  test("addressesPastTheLimitAreCountedWithoutOverflowing", () => {
    const spec = newScraperSpec();
    spec.urls = "https://x.test/{1-100000}/{1-100000}/{1-100000}/{1-100000}";
    assert.equal(scraperAddressCount(spec), scraperMaxAddresses + 1, "too many, said plainly, never a crash");
    spec.urls = "https://x.test/{1-99999999999999999999999}";
    assert.equal(scraperAddressCount(spec), scraperMaxAddresses + 1);
    spec.urls = "https://x.test/{1-5:0}\nhttps://x.test/a";
    assert.equal(scraperAddressCount(spec), 1, "a step of 0, which the runner refuses, gives no addresses");
    spec.urls = "https://x.test/{0-100:10}";
    assert.equal(scraperAddressCount(spec), 11);
  });

  test("aFailedRunsLastEventIsRead", () => {
    const e = decodeFlowEvent(JSON.parse(`{"run":"r","profile":"p","event":{"t":"done","status":"failed","error":{"type":"failed","message":"No button","step":"s1"}}}`));
    assert.ok(e.event.t === "done" && e.event.error === "No button");
    const step = decodeFlowEvent(JSON.parse(`{"run":"r","profile":"p","event":{"t":"step_end","error":"plain"}}`));
    assert.equal(step.event.error, "plain");
  });
});

describe("ScraperStepTests", () => {
  const c = Catalog.shared;

  test("theActionIsOfferedAndStartsOnThePageTheFlowIsOn", () => {
    const spec = c.spec("scrape");
    assert.ok(spec && spec.hidden !== true && spec.label === "Scraper");
    const step = c.newStep("scrape");
    assert.ok(step.p.mode === "rows" && step.p.rows_into === "scraped");
    assert.ok(stepScraperSpec(step).source === "here" && stepScraperSpec(step).output.save === false);
    // A scraper made before this, whose step has no source, still scrapes its addresses and saves files.
    const old = decodeScraperSpec({ urls: "https://a.test" });
    assert.ok(old.source === "urls" && old.output.save);
  });

  test("writingTheSetupKeepsTheStepsOtherSettings", () => {
    const step = c.newStep("scrape", { rows_into: "items" });
    const s = stepScraperSpec(step);
    s.items = ".card";
    s.fields = [newScrapeField("title", "h3")];
    setStepScraperSpec(step, s);
    assert.ok(step.p.rows_into === "items" && step.p.mode === "rows" && stepScraperSpec(step).items === ".card");
    assert.equal(c.summarize(step, (x) => x).map((p) => p.text).join(""), "Scrape the page open now (1 field) into items");
  });

  test("eachModeShowsOnlyItsOwnFields", () => {
    const spec = c.spec("scrape")!;
    const shown = (p: JSONObject) => new Set(spec.fields.filter((f) => c.shows(f, spec, p)).map((f) => f.key));
    const rows = shown({ mode: "rows", source: "here" });
    assert.ok(deepEqual(rows, new Set(["mode", "source", "rows_into"])));
    assert.ok(shown({ mode: "rows", source: "urls" }).has("urls"));
    const code = shown({ mode: "value", from: "page", find: "code" });
    for (const k of ["from", "find", "digits", "letters", "near", "which", "look", "reload", "into", "missing"]) assert.ok(code.has(k), k);
    assert.ok(!code.has("target") && !code.has("pattern") && !code.has("rows_into") && !code.has("source"));
    const attr = shown({ mode: "value", from: "element", take: "attr" });
    for (const k of ["target", "take", "attr"]) assert.ok(attr.has(k), k);
    assert.ok(!shown({ mode: "value", from: "var" }).has("reload"), "text in a variable isn't reloaded");
  });

  test("aValueStepSaysWhatItFindsAndWhereItGoes", () => {
    const step = c.newStep("scrape", { mode: "value", find: "code", into: "otp" });
    assert.equal(c.summarize(step, (x) => x).map((p) => p.text).join(""), "Find a code on the page into otp");
    assert.deepEqual(c.missing(c.newStep("scrape", { mode: "value" })), ["Save into variable"]);
    assert.equal(c.missing(c.newStep("scrape")).length, 0);
  });
});
