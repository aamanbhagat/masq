import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  detectCsvDelimiter,
  exportRowsToCsv,
  getNaturalQueriesForCountry,
  importGscQueriesCsv,
  parseCsvRows,
  parseKeywordsFile,
  parseRichKeywords,
  parseSearchLogText,
  resolveEngineHome,
  resolveTimezoneForCountry,
  resolveUtcOffsetMin,
  summarizeSearchLog,
} from "./searchBoostKeywords.ts";

describe("searchBoostKeywords CSV & RFC 4180 parsing", () => {
  it("detects delimiters across comma, semicolon, tab, and pipe while ignoring quotes", () => {
    assert.equal(detectCsvDelimiter('keyword,target_url\n"seo, tools",https://example.com'), ",");
    assert.equal(detectCsvDelimiter("keyword;weight;country\nseo tool;2;DE"), ";");
    assert.equal(detectCsvDelimiter("keyword\ttarget_url\nseo tool\thttps://example.com"), "\t");
    assert.equal(detectCsvDelimiter("keyword|engine\nseo tool|bing"), "|");
    assert.equal(detectCsvDelimiter('# comment,with,commas\n"a,b";c'), ";");
  });

  it("parses quoted commas, escaped quotes, BOM, CRLF, and multiline cells", () => {
    const csv = '\uFEFFkeyword,notes\r\n"best ""seo"" tool, free","line 1\nline 2"\r\n\r\nplain keyword,ok';
    const rows = parseCsvRows(csv);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], ["keyword", "notes"]);
    assert.deepEqual(rows[1], ['best "seo" tool, free', "line 1\nline 2"]);
    assert.deepEqual(rows[2], ["plain keyword", "ok"]);
  });

  it("extracts keywords from .txt and tabular .csv/.tsv files cleanly", () => {
    const txt = "\uFEFF# ignore comment\nalpha\n\nbeta, with comma\n";
    assert.deepEqual(parseKeywordsFile("kw.txt", txt), ["alpha", "beta, with comma"]);

    const csv = [
      "keyword,target_url,weight,max_clicks,engine,country,lang,tags,enabled",
      '"seo, audit",https://example.com/audit,3,10,Google,de,DE,core,true',
      "paused kw,https://example.com/p,1,5,bing,US,en,old,false",
      "#commented row,,,",
      "active kw,https://example.com/a,2,0,duckduckgo,gb,EN,brand,yes",
    ].join("\n");

    assert.deepEqual(parseKeywordsFile("list.csv", csv), ["seo, audit", "active kw"]);
    const rich = parseRichKeywords(csv);
    assert.equal(rich.length, 3);
    assert.deepEqual(rich[0], {
      keyword: "seo, audit",
      target_url: "https://example.com/audit",
      weight: 3,
      max_clicks: 10,
      max_impressions: undefined,
      engine: "google",
      country: "DE",
      lang: "de",
      tags: "core",
      enabled: true,
    });
    assert.equal(rich[1].enabled, false);
    assert.equal(rich[2].enabled, true);
    assert.equal(rich[2].country, "GB");
  });

  it("falls back to first column when CSV has no recognized header", () => {
    const csv = "buy running shoes,extra\nbest trail shoes,extra";
    const rich = parseRichKeywords(csv);
    assert.deepEqual(rich.map((r) => r.keyword), ["buy running shoes", "best trail shoes"]);
  });
});

describe("importGscQueriesCsv", () => {
  it("ranks high-impression low-CTR striking-distance queries and filters outliers", () => {
    const gsc = [
      "Top queries,Clicks,Impressions,CTR,Position",
      "already winning,500,1000,50%,1.2",
      "too few imps,0,5,0%,8",
      "too deep,1,2000,0.05%,45",
      "striking distance,12,1200,1%,6.4",
      "page two gem,5,900,0.56%,14.0",
    ].join("\n");

    const opps = importGscQueriesCsv(gsc);
    assert.equal(opps.length, 2);
    assert.equal(opps[0].query, "striking distance");
    assert.equal(opps[1].query, "page two gem");
    assert.ok(opps[0].score > opps[1].score);
    assert.equal(opps[0].ctr, 0.01);
  });

  it("returns empty array when required columns are missing", () => {
    assert.deepEqual(importGscQueriesCsv("foo,bar\n1,2"), []);
  });
});

describe("regional engine routing and natural queries", () => {
  it("resolves regional Google/Bing URLs and extra engines", () => {
    assert.equal(resolveEngineHome("google", "in", true), "https://www.google.co.in/?gl=in&hl=en");
    assert.equal(resolveEngineHome("bing", "DE", true), "https://www.bing.com/?cc=de");
    assert.equal(resolveEngineHome("google", "DE", false), "https://www.google.com/");
    assert.equal(resolveEngineHome("duckduckgo", "US", true), "https://duckduckgo.com/");
    assert.equal(resolveEngineHome("yahoo", "GB", true), "https://search.yahoo.com/");
    assert.equal(resolveEngineHome("brave", "FR", true), "https://search.brave.com/");
  });

  it("returns localized natural queries for supported countries and English fallback otherwise", () => {
    const de = getNaturalQueriesForCountry("DE");
    assert.ok(de.some((q) => q.includes("wettervorhersage")));
    assert.ok(de.length > 10);

    const jp = getNaturalQueriesForCountry("JP");
    assert.ok(jp.some((q) => q.includes("天気予報")));

    const us = getNaturalQueriesForCountry("US");
    assert.ok(us.length >= 60);
    assert.equal(getNaturalQueriesForCountry("ZZ"), us);
  });
});

describe("search log parsing, analytics aggregation, and CSV export", () => {
  it("parses both CSV and JSONL logs, distinguishes fallback clicks, and aggregates metrics", () => {
    const csv = [
      "run_id,timestamp,profile,engine,engine_host,country,proxy,keyword,found,page,organic_rank,visual_position,serp_feature,clicked,click_method,referer_ok,status,url,dwell_sec,attempt_num,duration_ms,notes",
      "r1,2026-12-01 10:00:00,p1,google,www.google.com,US,proxy-1,seo tool,true,1,3,4,organic,true,human,true,clicked,https://example.com,45,1,12000,ok",
      "r1,2026-12-01 10:01:00,p2,google,www.google.com,US,proxy-1,seo tool,true,1,1,1,featured_snippet,true,js_fallback,false,clicked,https://example.com,30,1,9000,",
      "r1,2026-12-01 10:02:00,p3,bing,www.bing.com,DE,proxy-2,seo tool,true,2,12,14,organic,true,direct_fallback,false,clicked,https://example.com,20,2,15000,",
      "r1,2026-12-01 10:03:00,p4,bing,www.bing.com,DE,proxy-2,rank checker,false,0,0,0,none,false,none,false,captcha_blocked,,0,1,4000,blocked",
    ].join("\n");

    const rows = parseSearchLogText(csv);
    assert.equal(rows.length, 4);
    assert.equal(rows[0].click_method, "human");
    assert.equal(rows[1].click_method, "js_fallback");
    assert.equal(rows[2].click_method, "direct_fallback");

    const sum = summarizeSearchLog(rows);
    assert.equal(sum.totalRows, 4);
    assert.equal(sum.impressions, 3);
    assert.equal(sum.organicClicks, 1);
    assert.equal(sum.jsFallbackClicks, 1);
    assert.equal(sum.directFallbackClicks, 1);
    assert.equal(sum.captchaBlocks, 1);
    assert.equal(sum.refererOkCount, 1);
    assert.equal(sum.organicCtr, 1 / 3);
    assert.equal(sum.blockRate, 0.25);
    assert.equal(sum.avgRank, Number(((3 + 1 + 12) / 3).toFixed(1)));
    assert.equal(sum.engines.length, 2);
    assert.equal(sum.proxies.length, 2);
    assert.ok(sum.features.some((f) => f.key === "featured_snippet"));

    const kwGoogle = sum.keywords.find((k) => k.keyword === "seo tool" && k.engine === "google");
    assert.ok(kwGoogle);
    assert.equal(kwGoogle.bestRank, 1);
    assert.equal(kwGoogle.latestRank, 1);
    assert.equal(kwGoogle.organicClicks, 1);
    assert.equal(kwGoogle.fallbackClicks, 1);

    // JSONL round-trip
    const jsonl = rows.map((r) => JSON.stringify(r)).join("\n");
    const fromJsonl = parseSearchLogText(jsonl);
    assert.equal(fromJsonl.length, 4);
    assert.equal(fromJsonl[0].keyword, "seo tool");
    assert.equal(fromJsonl[3].status, "captcha_blocked");

    // Export CSV round-trip
    const exported = exportRowsToCsv(rows);
    const reparsed = parseSearchLogText(exported);
    assert.equal(reparsed.length, 4);
    assert.equal(reparsed[1].serp_feature, "featured_snippet");
    assert.equal(reparsed[2].click_method, "direct_fallback");
  });

  it("skips malformed lines in JSONL gracefully and handles JSON array input", () => {
    const jsonl = '{"keyword":"ok","status":"not_found"}\n{broken\n{"keyword":"two","found":true,"clicked":true,"click_method":"human","status":"clicked"}';
    const parsed = parseSearchLogText(jsonl);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[1].click_method, "human");

    const arr = parseSearchLogText(JSON.stringify([{ keyword: "a", status: "not_found" }]));
    assert.equal(arr.length, 1);
    assert.equal(arr[0].keyword, "a");
  });

  it("infers fallback click_method from status and keeps KPI and breakdown totals consistent", () => {
    const jsonl = [
      '{"keyword":"k1","engine":"google","found":true,"clicked":true,"status":"clicked_js_fallback"}',
      '{"keyword":"k2","engine":"google","found":true,"clicked":true,"status":"clicked_direct_fallback"}',
      '{"keyword":"k3","engine":"google","found":true,"clicked":true,"status":"clicked"}',
    ].join("\n");
    const rows = parseSearchLogText(jsonl);
    assert.equal(rows[0].click_method, "js_fallback");
    assert.equal(rows[1].click_method, "direct_fallback");
    assert.equal(rows[2].click_method, "unknown");

    const sum = summarizeSearchLog(rows);
    assert.equal(sum.organicClicks, 1);
    assert.equal(sum.jsFallbackClicks, 1);
    assert.equal(sum.directFallbackClicks, 1);
    assert.equal(sum.engines[0].organicClicks, sum.organicClicks);
    assert.equal(sum.engines[0].fallbackClicks, sum.jsFallbackClicks + sum.directFallbackClicks);
  });

  it("resolves country UTC offsets and computes rank distribution buckets", () => {
    assert.equal(resolveUtcOffsetMin("in"), 330);
    assert.equal(resolveUtcOffsetMin("DE"), 60);
    assert.equal(resolveUtcOffsetMin("ZZ"), undefined);
    assert.equal(resolveTimezoneForCountry("us"), "America/New_York");
    assert.equal(resolveTimezoneForCountry("in"), "Asia/Kolkata");
    assert.equal(resolveTimezoneForCountry("ZZ"), undefined);

    const rows = parseSearchLogText([
      '{"keyword":"k1","found":true,"organic_rank":1,"status":"clicked","clicked":true,"click_method":"human"}',
      '{"keyword":"k2","found":true,"organic_rank":3,"status":"impression"}',
      '{"keyword":"k3","found":true,"organic_rank":8,"status":"impression"}',
      '{"keyword":"k4","found":true,"organic_rank":19,"status":"impression"}',
      '{"keyword":"k5","found":false,"status":"not_found"}',
    ].join("\n"));
    const sum = summarizeSearchLog(rows);
    assert.deepEqual(sum.rankBuckets, { top1: 1, top3: 1, top10: 1, deep: 1, unranked: 1 });
  });
});
