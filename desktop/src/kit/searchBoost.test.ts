import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkText } from "../../../scripts/claude-ai/checkFlow.ts";
import { decodeFlow } from "./flowTree.ts";
import {
  canRunSearchBoost, checkSearchBoost, dedupeKeywordsText, duplicateSearchBoostAsFlow, estimateRunMinutes,
  flowIsSearchBoost, flowSearchBoost, isValidActiveHours, isValidDomain, newSearchBoostFlow, newSearchBoostSpec, normalizeDomain,
  parseKeywordsText, PICK_INTERNAL_LINK_JS, searchBoostPresets, setFlowSearchBoost, STILL_ON_SERP_EXPR, TARGET_SCROLL_PCT_JS,
} from "./searchBoost.ts";

describe("searchBoost helpers", () => {
  it("normalizes domains cleanly (scheme, www, port, path, case)", () => {
    assert.equal(normalizeDomain("example.com"), "example.com");
    assert.equal(normalizeDomain("  HTTPS://WWW.Example.COM:8080/blog?ref=1#top "), "example.com");
    assert.equal(normalizeDomain("sub.domain.co.uk/page"), "sub.domain.co.uk");
    assert.equal(isValidDomain("example.com"), true);
    assert.equal(isValidDomain("not a domain"), false);
  });

  it("parses and dedupes inline keywords", () => {
    const raw = "seo tool, keyword research;\n# ignore comment\n\nSEO tool\nbacklink checker";
    assert.deepEqual(parseKeywordsText(raw), ["seo tool", "keyword research", "SEO tool", "backlink checker"]);
    assert.equal(dedupeKeywordsText(raw), "seo tool\nkeyword research\nbacklink checker");
  });

  it("estimates duration for click and impression modes", () => {
    const click = { ...newSearchBoostSpec(), target_domain: "example.com", keywords: "a\nb\nc\nd" };
    const imp = { ...click, action_mode: "impression_only" as const };
    const ec = estimateRunMinutes(click);
    const ei = estimateRunMinutes(imp);
    assert.ok(ec && ei);
    assert.ok(ec.max > ei.max);
    assert.equal(ec.count, 4);
  });

  it("reports readiness checks and canRunSearchBoost accurately", () => {
    const empty = newSearchBoostSpec();
    assert.equal(canRunSearchBoost(empty), false);
    assert.ok(checkSearchBoost(empty, 0).some((c) => c.level === "bad"));
    const ready = { ...empty, target_domain: "example.com", keywords: "one\ntwo", proxy_mode: "pool" as const };
    assert.equal(canRunSearchBoost(ready), true);
    assert.ok(checkSearchBoost(ready, 5).every((c) => c.level === "ok"));
  });
});

describe("searchBoost flow compiler", () => {
  it("compiles valid Masq flows for every preset and passes checkFlow.ts", () => {
    for (const preset of searchBoostPresets) {
      const flow = newSearchBoostFlow(preset.name, {
        ...preset.patch,
        target_domain: "example.com",
        keywords: "alpha\nbeta",
        proxy_unused: true,
        proxy_working: true,
      });
      assert.equal(flowIsSearchBoost(flow), true);
      const wire = JSON.stringify({ masq: "flows", version: 1, flows: [flow] });
      const report = checkText(wire);
      assert.deepEqual(report.problems, [], `preset ${preset.id} problems`);
      assert.deepEqual(report.warnings, [], `preset ${preset.id} warnings`);

      const roundtrip = decodeFlow(JSON.parse(JSON.stringify(flow)));
      const spec = flowSearchBoost(roundtrip);
      assert.equal(spec.target_domain, "example.com");
      assert.equal(spec.search_engine, preset.patch.search_engine ?? "both");
      assert.equal(spec.action_mode, preset.patch.action_mode ?? "click_and_browse");
      assert.equal(spec.proxy_unused, true);
      assert.equal(spec.proxy_working, true);
    }
  });

  it("supports file source, updating in place, and duplicating as a plain Flow", () => {
    const flow = newSearchBoostFlow("File campaign");
    setFlowSearchBoost(flow, {
      ...newSearchBoostSpec(),
      target_domain: "https://www.mysite.io",
      keyword_source: "file",
      keywords_file: "~/Desktop/keywords.csv",
      keywords: "ignored inline",
      proxy_mode: "ip",
      csv_per_profile: false,
    });
    const back = flowSearchBoost(flow);
    assert.equal(back.keyword_source, "file");
    assert.equal(back.keywords_file, "~/Desktop/keywords.csv");
    assert.equal(back.keywords, "");
    assert.equal(back.proxy_mode, "ip");
    assert.equal(back.csv_per_profile, false);

    const plain = duplicateSearchBoostAsFlow(flow, "File campaign (flow)");
    assert.equal(flowIsSearchBoost(plain), false);
    assert.equal(plain.id, "");
    assert.equal(plain.name, "File campaign (flow)");
    const report = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [plain] }));
    assert.deepEqual(report.problems, []);
    assert.deepEqual(report.warnings, []);
  });

  it("matches real-world Google & Bing organic layouts and rejects ads/lookalikes", () => {
    const flow = newSearchBoostFlow("Matcher test", { target_domain: "browserprobe.app" });
    const jsStep = (() => {
      const walk = (steps: typeof flow.steps): typeof flow.steps[number] | undefined => {
        for (const s of steps) {
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes("data-r-sel")) return s;
          for (const b of s.branches ?? []) {
            const found = walk(b.steps);
            if (found) return found;
          }
        }
        return undefined;
      };
      return walk(flow.steps);
    })();
    assert.ok(jsStep && typeof jsStep.p.code === "string");
    const runMatcher = (code: string, args: { domain: string; engine: string }, doc: unknown, loc: { hostname: string; href: string }) => {
      const fn = new Function("args", "document", "location", `return (async (args) => { ${code}\n})(args);`);
      return fn(args, doc, loc) as Promise<{ found: boolean; url: string; title: string; position: number; checked: number }>;
    };
    const mkEl = (opts: {
      href?: string;
      text?: string;
      attrs?: Record<string, string>;
      visible?: boolean;
      ad?: boolean;
      cite?: string;
      dtld?: string;
      card?: unknown;
      children?: unknown[];
    }) => {
      const attrs = { ...(opts.attrs ?? {}) };
      return {
        href: opts.href ?? "",
        textContent: opts.text ?? "",
        parentElement: null as unknown,
        tagName: "A",
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        getBoundingClientRect: () => (opts.visible === false ? { width: 0, height: 0 } : { width: 120, height: 24 }),
        closest: (sel: string) => {
          if (opts.ad && sel.includes("ads-ad")) return {};
          if (opts.card && sel.includes(".yuRUbf")) return opts.card;
          return null;
        },
        querySelector: (sel: string) => {
          if (sel.includes("cite") && opts.cite) return { textContent: opts.cite, getAttribute: () => opts.dtld ?? null };
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes("cite") && (opts.cite || opts.dtld)) return [{ textContent: opts.cite ?? "", getAttribute: () => opts.dtld ?? null }];
          if (opts.children) return opts.children;
          return [];
        },
      };
    };

    return (async () => {
      // 1. Google opaque /goto?url=... where cite is in sibling inside card (sitelinks card with multiple h3!)
      const targetA = mkEl({ href: "https://www.google.com/goto?url=OPAQUE123", text: "BrowserProbe" });
      const googleCard = {
        tagName: "DIV",
        parentElement: null,
        querySelector: (sel: string) => (sel.includes("a:has(h3)") ? targetA : sel.includes("cite") ? { textContent: "https://browserprobe.app › tools", getAttribute: () => null } : null),
        querySelectorAll: (sel: string) => {
          if (sel.includes(".yuRUbf")) return [{}]; // single result card even with sitelinks!
          if (sel.includes("cite")) return [{ textContent: "https://browserprobe.app › tools", getAttribute: () => "browserprobe.app" }];
          return [];
        },
        getAttribute: () => null,
      };
      (targetA as { closest: (sel: string) => unknown }).closest = (sel: string) => (sel.includes(".yuRUbf") ? googleCard : null);
      const evilA = mkEl({ href: "https://evilbrowserprobe.app/", text: "Evil" });
      const adA = mkEl({ href: "https://browserprobe.app/", text: "Ad", ad: true });
      const refA = mkEl({ href: "https://reddit.com/r/tech?ref=browserprobe.app", text: "Reddit" });
      const hiddenA = mkEl({ href: "https://browserprobe.app/", text: "Hidden", visible: false });
      const docGoogle = {
        querySelectorAll: (sel: string) => (sel === "[data-r-sel]" ? [] : [evilA, adA, refA, hiddenA, targetA]),
      };
      const resG = await runMatcher(jsStep.p.code as string, { domain: "browserprobe.app", engine: "google" }, docGoogle, { hostname: "www.google.com", href: "https://www.google.com/search?q=browser+probe" });
      assert.equal(resG.found, true);
      assert.equal(targetA.getAttribute("data-r-sel"), "1");
      assert.equal(adA.getAttribute("data-r-sel"), null);
      assert.equal(hiddenA.getAttribute("data-r-sel"), null);

      // 2. Bing ck/a base64 redirect + ad skipped
      const b64 = "a1" + Buffer.from("https://www.browserprobe.app/").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const bingA = mkEl({ href: `https://www.bing.com/ck/a?!&&p=x&u=${b64}&ntb=1`, text: "BrowserProbe" });
      const bingLi = {
        closest: () => null,
        querySelector: (sel: string) => (sel.includes("h2 a") ? bingA : null),
        querySelectorAll: (sel: string) => (sel.includes("cite") ? [] : [bingA]),
        getAttribute: () => null,
      };
      (bingA as { closest: (sel: string) => unknown }).closest = (sel: string) => (sel.includes("li.b_algo") ? bingLi : null);
      const docBing = {
        querySelectorAll: (sel: string) => (sel === "[data-r-sel]" ? [] : sel.includes("h2 a") ? [bingA] : []),
      };
      const resB = await runMatcher(jsStep.p.code as string, { domain: "browserprobe.app", engine: "bing" }, docBing, { hostname: "www.bing.com", href: "https://www.bing.com/search?q=browser+probe" });
      assert.equal(resB.found, true);
      assert.equal(bingA.getAttribute("data-r-sel"), "1");
      assert.equal(resB.position, 1);
    })();
  });

  it("compiles looping and after-round proxy/seed/clear_data steps cleanly", () => {
    // 1. Repeat 5 rounds with proxy, seed, and specific clear categories
    const looped = newSearchBoostFlow("Looped", {
      target_domain: "example.com",
      keywords: "alpha\nbeta",
      loop_runs: 5,
      loop_pause: "15-30",
      after_run_proxy: true,
      after_run_seed: true,
      after_run_clear: ["cache", "cookies", "history"],
      clear_after_final: true,
    });
    const r1 = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [looped] }));
    assert.deepEqual(r1.problems, []);
    assert.deepEqual(r1.warnings, []);
    const spec1 = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(looped))));
    assert.equal(spec1.loop_runs, 5);
    assert.equal(spec1.loop_pause, "15-30");
    assert.equal(spec1.after_run_proxy, true);
    assert.equal(spec1.after_run_seed, true);
    assert.deepEqual(spec1.after_run_clear, ["cache", "cookies", "history"]);
    assert.equal(spec1.clear_after_final, true);

    const est = estimateRunMinutes(spec1);
    assert.ok(est && est.rounds === 5 && est.perRound === false);

    // 2. Continuous loop until stopped with clear everything
    const forever = newSearchBoostFlow("Forever", {
      target_domain: "example.com",
      keywords: "alpha",
      loop_runs: 0,
      after_run_clear: ["everything"],
      clear_after_final: false,
    });
    const r2 = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [forever] }));
    assert.deepEqual(r2.problems, []);
    assert.deepEqual(r2.warnings, []);
    const spec2 = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(forever))));
    assert.equal(spec2.loop_runs, 0);
    assert.deepEqual(spec2.after_run_clear, ["everything"]);
    assert.equal(spec2.clear_after_final, false);
    const est2 = estimateRunMinutes(spec2);
    assert.ok(est2 && est2.perRound === true);
    assert.equal(spec2.rotate_on_start, false);

    // 3. No unnecessary close & relaunch before the very first keyword when rotate_on_start is false
    const json = JSON.stringify(looped);
    assert.ok(json.includes("rotate_on_start and round_num == 0 and kw_index == 0"));
    assert.ok(json.includes("not after_run_proxy"));

    // 4. Direct connection mode compiles set_proxy(use: "none") and passes checkFlow.ts
    const direct = newSearchBoostFlow("Direct", {
      target_domain: "example.com",
      keywords: "alpha",
      proxy_mode: "direct",
      after_run_proxy: true,
    });
    const r3 = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [direct] }));
    assert.deepEqual(r3.problems, []);
    assert.deepEqual(r3.warnings, []);
    const spec3 = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(direct))));
    assert.equal(spec3.proxy_mode, "direct");
    assert.ok(JSON.stringify(direct).includes('"use":"none"'));
    assert.ok(checkSearchBoost(spec3, 0).some((c) => c.text.toLowerCase().includes("direct")));

    // 5. Wildcard target pattern example.com/blog/* + random selection across multiple matches
    const wild = newSearchBoostFlow("Wildcard", {
      target_domain: "example.com/blog/*",
      result_pick: "random",
      keywords: "seo",
    });
    const r4 = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [wild] }));
    assert.deepEqual(r4.problems, []);
    assert.deepEqual(r4.warnings, []);
    const spec4 = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(wild))));
    assert.equal(spec4.target_domain, "example.com/blog/*");
    assert.equal(spec4.result_pick, "random");

    const jsStep = (() => {
      const find = (steps: typeof wild.steps): typeof wild.steps[number] | undefined => {
        for (const s of steps) {
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes("resolveTargetUrl")) return s;
          for (const b of s.branches ?? []) {
            const got = find(b.steps);
            if (got) return got;
          }
        }
        return undefined;
      };
      return find(wild.steps);
    })();
    assert.ok(jsStep && typeof jsStep.p.code === "string");
    const mkA = (href: string, text: string) => {
      const attrs: Record<string, string> = {};
      return {
        href, textContent: text, parentElement: null, tagName: "A",
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        getBoundingClientRect: () => ({ width: 100, height: 20 }),
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    };
    const pricing = mkA("https://example.com/pricing", "Pricing");
    const post1 = mkA("https://example.com/blog/one", "Blog One");
    const post2 = mkA("https://example.com/blog/two", "Blog Two");
    const gSearch = mkA("https://www.google.com/search?q=example.com/blog", "Google Search");
    const doc = { querySelectorAll: (sel: string) => (sel === "[data-r-sel]" ? [] : [gSearch, pricing, post1, post2]) };
    const fn = new Function("args", "document", "location", `return (async (args) => { ${jsStep.p.code as string}\n})(args);`);
    return (async () => {
      const res = await fn({ domain: "example.com/blog/*", path: "", engine: "google", pick: "random" }, doc, { hostname: "www.google.com", href: "https://www.google.com/search?q=seo" }) as { found: boolean; match_count: number; direct_url: string };
      assert.equal(res.found, true);
      assert.equal(res.match_count, 2); // pricing & google search link excluded!
      assert.ok(res.direct_url === "https://example.com/blog/one" || res.direct_url === "https://example.com/blog/two");
    })();
  });

  it("compiles human behavior & other-site clicking and SERP_OTHER_MATCHER_JS skips target/ads/visited", () => {
    for (const mode of ["before_target", "random", "only_if_missing"] as const) {
      const flow = newSearchBoostFlow(`Human ${mode}`, {
        target_domain: "browserprobe.app",
        keywords: "alpha\nbeta",
        other_sites_count: 2,
        other_sites_mode: mode,
        other_sites_seconds: "10-20",
        warmup_before_search: true,
        warmup_seconds: "12-22",
        mix_natural_queries: true,
        read_before_click: true,
        vary_browse_style: mode !== "only_if_missing",
      });
      const r = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [flow] }));
      assert.deepEqual(r.problems, [], `human ${mode} problems`);
      assert.deepEqual(r.warnings, [], `human ${mode} warnings`);
      const back = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(flow))));
      assert.equal(back.other_sites_count, 2);
      assert.equal(back.other_sites_mode, mode);
      assert.equal(back.other_sites_seconds, "10-20");
      assert.equal(back.warmup_before_search, true);
      assert.equal(back.warmup_seconds, "12-22");
      assert.equal(back.mix_natural_queries, true);
      assert.equal(back.read_before_click, true);
      assert.equal(back.vary_browse_style, mode !== "only_if_missing");
    }

    const flow = newSearchBoostFlow("Other matcher", { target_domain: "browserprobe.app", other_sites_count: 2 });
    const otherJsStep = (() => {
      const find = (steps: typeof flow.steps): typeof flow.steps[number] | undefined => {
        for (const s of steps) {
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes("data-r-alt")) return s;
          for (const b of s.branches ?? []) {
            const got = find(b.steps);
            if (got) return got;
          }
        }
        return undefined;
      };
      return find(flow.steps);
    })();
    assert.ok(otherJsStep && typeof otherJsStep.p.code === "string");

    const mkA = (href: string, text: string, opts?: { ad?: boolean; visible?: boolean; cite?: string }) => {
      const attrs: Record<string, string> = {};
      return {
        href, textContent: text, parentElement: null, tagName: "A",
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        getBoundingClientRect: () => (opts?.visible === false ? { width: 0, height: 0 } : { width: 120, height: 22 }),
        closest: (sel: string) => (opts?.ad && sel.includes("ads-ad") ? {} : null),
        querySelector: () => null,
        querySelectorAll: (sel: string) => (sel.includes("cite") && opts?.cite ? [{ textContent: opts.cite, getAttribute: () => null }] : []),
      };
    };

    const target = mkA("https://www.browserprobe.app/", "BrowserProbe");
    const targetSub = mkA("https://docs.browserprobe.app/intro", "Docs");
    const targetOpaque = mkA("https://www.google.com/goto?url=XYZ", "Target Opaque", { cite: "https://browserprobe.app › tools" });
    const adSite = mkA("https://competitor-ad.example/", "Ad", { ad: true });
    const hidden = mkA("https://hidden.example/", "Hidden", { visible: false });
    const visited = mkA("https://already-seen.example/post", "Visited");
    const comp1 = mkA("https://wikipedia.org/wiki/Browser", "Wikipedia");
    const comp2 = mkA("https://developer.mozilla.org/en-US/", "MDN");
    const doc = {
      querySelectorAll: (sel: string) =>
        sel === "[data-r-alt]"
          ? []
          : [target, targetSub, targetOpaque, adSite, hidden, visited, comp1, comp2],
    };
    const fn = new Function("args", "document", "location", `return (async (args) => { ${otherJsStep.p.code as string}\n})(args);`);
    return (async () => {
      const res = await fn(
        { domain: "browserprobe.app", engine: "google", used_urls: ["https://already-seen.example/post"] },
        doc,
        { hostname: "www.google.com", href: "https://www.google.com/search?q=browser+probe" },
      ) as { found: boolean; match_count: number; direct_url: string };
      assert.equal(res.found, true);
      assert.equal(res.match_count, 2); // only wikipedia & mdn!
      assert.ok(res.direct_url === "https://wikipedia.org/wiki/Browser" || res.direct_url === "https://developer.mozilla.org/en-US/");

      // When domain is empty (warm-up / natural query), even browserprobe.app is eligible
      const warm = await fn(
        { domain: "", engine: "google", used_urls: [] },
        { querySelectorAll: (sel: string) => (sel === "[data-r-alt]" ? [] : [target, adSite]) },
        { hostname: "www.google.com", href: "https://www.google.com/search?q=weather" },
      ) as { found: boolean; match_count: number; direct_url: string };
      assert.equal(warm.found, true);
      assert.equal(warm.match_count, 1);
      assert.equal(warm.direct_url, "https://www.browserprobe.app/");
    })();
  });
});

describe("searchBoost v2 hardening & end-to-end options", () => {
  it("validates active hours and handles inline keyword delimiters cleanly", () => {
    assert.equal(isValidActiveHours(""), true);
    assert.equal(isValidActiveHours("09:00-17:30"), true);
    assert.equal(isValidActiveHours("25:00-17:00"), false);
    assert.equal(isValidActiveHours("9am-5pm"), false);
    assert.deepEqual(
      parseKeywordsText("seo tool, audit tool;\nbest running shoes\n# comment\nlocal bakery"),
      ["seo tool", "audit tool", "best running shoes", "local bakery"],
    );
  });

  it("rejects lookalike engine hosts like notgoogle.com and allows third-party mentions in other-site matcher", async () => {
    const flow = newSearchBoostFlow("Host check", { target_domain: "browserprobe.app", other_sites_count: 1 });
    const findJs = (needle: string) => {
      const walk = (steps: typeof flow.steps): typeof flow.steps[number] | undefined => {
        for (const s of steps) {
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes(needle)) return s;
          for (const b of s.branches ?? []) {
            const got = walk(b.steps);
            if (got) return got;
          }
        }
        return undefined;
      };
      return walk(flow.steps);
    };

    const targetJs = findJs("data-r-sel");
    const otherJs = findJs("data-r-alt");
    assert.ok(targetJs && typeof targetJs.p.code === "string");
    assert.ok(otherJs && typeof otherJs.p.code === "string");

    const mkA = (href: string, text: string) => {
      const attrs: Record<string, string> = {};
      return {
        href, textContent: text, parentElement: null, tagName: "A",
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        getBoundingClientRect: () => ({ width: 120, height: 22 }),
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    };

    // Lookalike engine host notgoogle.com/search?q=browserprobe.app must NOT be treated as Google redirect
    const lookalike = mkA("https://notgoogle.com/search?q=browserprobe.app", "Not Google");
    const mygoogle = mkA("https://mygoogle.example.com/url?q=https://browserprobe.app", "MyGoogle");
    const targetFn = new Function("args", "document", "location", `return (async (args) => { ${targetJs.p.code as string}\n})(args);`);
    const targetRes = await targetFn(
      { domain: "browserprobe.app", engine: "google" },
      { querySelectorAll: (sel: string) => (sel === "[data-r-sel]" ? [] : [lookalike, mygoogle]) },
      { hostname: "www.google.com", href: "https://www.google.com/search?q=test" },
    ) as { found: boolean };
    assert.equal(targetRes.found, false);

    // Third-party article mentioning browserprobe.app in its path/query MUST still be eligible for other-site clicking
    const review = mkA("https://techreview.example/articles/browserprobe.app-review", "BrowserProbe Review");
    const otherFn = new Function("args", "document", "location", `return (async (args) => { ${otherJs.p.code as string}\n})(args);`);
    const otherRes = await otherFn(
      { domain: "browserprobe.app", engine: "google", used_urls: [] },
      { querySelectorAll: (sel: string) => (sel === "[data-r-alt]" ? [] : [review, lookalike]) },
      { hostname: "www.google.com", href: "https://www.google.com/search?q=test" },
    ) as { found: boolean; match_count: number; direct_url: string };
    assert.equal(otherRes.found, true);
    assert.equal(otherRes.match_count, 2);
  });

  it("exports STILL_ON_SERP_EXPR matching consent, bare homepages, sorry, and all 5 engines", () => {
    const match = /^regex_test\("(.+)",\s*lower\(result_url\)\)$/.exec(STILL_ON_SERP_EXPR);
    assert.ok(match, "STILL_ON_SERP_EXPR should be a regex_test(...) call");
    const re = new RegExp(match[1].replace(/\\\\/g, "\\"));
    for (const url of [
      "https://consent.google.com/m?continue=https://www.google.com/",
      "https://www.google.com/",
      "https://www.google.co.in/search?q=seo",
      "https://www.google.com/sorry/index",
      "https://www.bing.com/",
      "https://www.bing.com/ck/a?!&&u=abc",
      "https://duckduckgo.com/?q=test",
      "https://search.yahoo.com/search?p=test",
      "https://search.brave.com/search?q=test",
    ]) {
      assert.equal(re.test(url.toLowerCase()), true, `expected still-on-SERP match for ${url}`);
    }
    for (const url of [
      "https://browserprobe.app/",
      "https://example.com/search?q=google",
      "https://notgoogle.com/search?q=test",
    ]) {
      assert.equal(re.test(url.toLowerCase()), false, `expected target-site non-match for ${url}`);
    }
  });

  it("enforces click_policy, clear_on_seed_rotate, proxy_fail_policy, circuit breaker, and multi-locale captcha detection", () => {
    const strict = newSearchBoostFlow("Strict", {
      target_domain: "example.com",
      keywords: "alpha",
      click_policy: "strict_human",
      clear_on_seed_rotate: true,
      rotate_fingerprint: true,
      proxy_fail_policy: "stop",
      breaker_max_blocks: 3,
      log_format: "both",
    });
    const strictJson = JSON.stringify(strict);
    assert.equal(strictJson.includes('"value":"direct_fallback"'), false);
    assert.equal(strictJson.includes('"value":"js_fallback"'), false);
    assert.equal(strictJson.includes("logged as direct_fallback"), false);
    assert.ok(strictJson.includes("referer_ok"));
    assert.ok(strictJson.includes("clear_data"));
    assert.ok(strictJson.includes("consecutive_blocks"));
    assert.ok(strictJson.includes("breaker_max_blocks"));
    assert.ok(strictJson.includes("recaptcha/enterprise/anchor"));
    assert.ok(strictJson.includes("hcaptcha.com"));
    assert.ok(strictJson.includes("b_captcha"));
    assert.ok(strictJson.includes("proxy_fail_policy"));
    assert.ok(strictJson.includes("{{ stop }}") || strictJson.includes('"type":"stop"'));

    const directFallback = newSearchBoostFlow("DirectFallback", {
      target_domain: "example.com",
      keywords: "alpha",
      click_policy: "allow_direct_fallback",
    });
    const dfJson = JSON.stringify(directFallback);
    assert.ok(dfJson.includes('"value":"js_fallback"'));
    assert.ok(dfJson.includes('"value":"direct_fallback"'));
    assert.equal(checkText(JSON.stringify({ masq: "flows", version: 1, flows: [directFallback] })).problems.length, 0);
  });

  it("round-trips all v2 SearchBoostSpec fields cleanly through flow encode/decode", () => {
    const input = {
      ...newSearchBoostSpec(),
      target_domain: "example.com",
      keywords: "alpha\nbeta",
      keyword_sync_url: "https://example.com/kw.csv",
      search_engine: "all" as const,
      engine_stickiness: "per_keyword" as const,
      engine_google_pct: 65,
      localize_engine: true,
      click_policy: "allow_js_fallback" as const,
      verify_referrer: true,
      serp_features: ["organic", "featured_snippet", "local_pack"] as const,
      max_clicks_per_keyword: 4,
      target_scroll_pct: "60-85",
      target_internal_pages: "1-3",
      natural_queries_file: "~/queries.txt",
      allow_serp_bar_reuse: true,
      proxy_unused: true,
      proxy_working: true,
      proxy_fail_policy: "skip_keyword" as const,
      verify_ip_change: true,
      proxy_cooldown_min: 15,
      clear_on_seed_rotate: false,
      backoff_base_sec: 12,
      breaker_max_blocks: 4,
      log_format: "jsonl" as const,
      screenshot_on_issue: true,
      notify_telegram: true,
      webhook_url: "https://hooks.example.com/masq",
      active_hours: "09:00-18:00",
    };
    const flow = newSearchBoostFlow("Roundtrip v2", {
      ...input,
      serp_features: [...input.serp_features],
    });
    const report = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [flow] }));
    assert.deepEqual(report.problems, []);
    assert.deepEqual(report.warnings, []);

    const decoded = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(flow))));
    assert.equal(decoded.keyword_sync_url, input.keyword_sync_url);
    assert.equal(decoded.search_engine, "all");
    assert.equal(decoded.engine_stickiness, "per_keyword");
    assert.equal(decoded.engine_google_pct, 65);
    assert.equal(decoded.localize_engine, true);
    assert.equal(decoded.click_policy, "allow_js_fallback");
    assert.equal(decoded.verify_referrer, true);
    assert.deepEqual(decoded.serp_features, ["organic", "featured_snippet", "local_pack"]);
    assert.equal(decoded.max_clicks_per_keyword, 4);
    assert.equal(decoded.target_scroll_pct, "60-85");
    assert.equal(decoded.target_internal_pages, "1-3");
    assert.equal(decoded.natural_queries_file, "~/queries.txt");
    assert.equal(decoded.allow_serp_bar_reuse, true);
    assert.equal(decoded.proxy_unused, true);
    assert.equal(decoded.proxy_working, true);
    assert.equal(decoded.proxy_fail_policy, "skip_keyword");
    assert.equal(decoded.verify_ip_change, true);
    assert.equal(decoded.proxy_cooldown_min, 15);
    assert.equal(decoded.clear_on_seed_rotate, false);
    assert.equal(decoded.backoff_base_sec, 12);
    assert.equal(decoded.breaker_max_blocks, 4);
    assert.equal(decoded.log_format, "jsonl");
    assert.equal(decoded.screenshot_on_issue, true);
    assert.equal(decoded.notify_telegram, true);
    assert.equal(decoded.webhook_url, input.webhook_url);
    assert.equal(decoded.active_hours, "09:00-18:00");
  });

  it("wires all 11 runtime v2 features into executable flow steps and passes checkFlow", () => {
    const flow = newSearchBoostFlow("Full v2 Executable", {
      target_domain: "example.com",
      keywords: "",
      keyword_sync_url: "https://example.com/kw.csv",
      search_engine: "all",
      target_scroll_pct: "55-85",
      target_internal_pages: "1-2",
      natural_queries_file: "~/nat.txt",
      allow_serp_bar_reuse: true,
      max_clicks_per_keyword: 3,
      verify_ip_change: true,
      proxy_cooldown_min: 15,
      active_hours: "09:00-18:00",
      screenshot_on_issue: true,
      webhook_url: "https://hooks.example.com/test",
      notify_telegram: true,
    });
    const report = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [flow] }));
    assert.deepEqual(report.problems, []);
    assert.deepEqual(report.warnings, []);

    const json = JSON.stringify(flow);
    for (const token of [
      "wait_for_active_hours",
      "check_click_cap",
      "effective_action_mode",
      "ledger_path",
      "load_natural_queries",
      "natural_queries_pool",
      "sync_keywords_url",
      "send_alerts",
      "reused_bar",
      "prev_exit_ip",
      "new_exit_ip",
      "api.ipify.org",
      "cooldown_path",
      "proxy-cooldown.jsonl",
      "search-traffic-issues",
      '"type":"screenshot"',
      "webhook_url",
      "[telegram_alert]",
      "stat_impressions",
      "stat_organic_clicks",
      "stat_fallback_clicks",
      "stat_captcha_blocks",
      "stat_errors",
      "data-nav-next",
      "scroll_plan",
      '"mode":"by"',
    ]) {
      assert.ok(json.includes(token), `expected compiled flow to include ${token}`);
    }
    assert.equal(json.includes("data-masq-"), false, "compiled flow must not leak data-masq-* attributes");
    assert.equal(json.includes("window.scrollTo"), false, "compiled flow must use real wheel scrolling instead of window.scrollTo");
  });

  it("accepts http(s) keyword_sync_url as a valid keyword source", () => {
    const spec = {
      ...newSearchBoostSpec(),
      target_domain: "example.com",
      keyword_source: "inline" as const,
      keywords: "",
      keyword_sync_url: "https://example.com/keywords.csv",
      proxy_mode: "pool" as const,
    };
    assert.equal(canRunSearchBoost(spec), true);
    const checks = checkSearchBoost(spec, 3);
    assert.equal(checks.some((c) => c.level === "bad"), false);

    const invalidUrl = { ...spec, keyword_sync_url: "ftp://example.com/keywords.csv" };
    assert.equal(canRunSearchBoost(invalidUrl), false);
    assert.ok(checkSearchBoost(invalidUrl, 3).some((c) => c.level === "bad"));
  });

  it("TARGET_SCROLL_PCT_JS plans real wheel scroll steps without calling window.scrollTo", async () => {
    const fn = new Function(
      "args",
      "document",
      "window",
      `return (async (args) => { ${TARGET_SCROLL_PCT_JS}\n})(args);`,
    );
    const res = await fn(
      { range: "40-60" },
      { documentElement: { scrollHeight: 2800 } },
      { innerHeight: 800, scrollY: 100 },
    ) as { pct: number; targetY: number; maxY: number; currentY: number; deltaY: number; stepCount: number; stepPx: number };

    assert.equal(res.maxY, 2000);
    assert.equal(res.currentY, 100);
    assert.ok(res.pct >= 40 && res.pct <= 60, `pct out of range: ${res.pct}`);
    assert.ok(res.targetY >= 800 && res.targetY <= 1200, `targetY out of range: ${res.targetY}`);
    assert.equal(res.deltaY, res.targetY - 100);
    assert.ok(res.stepCount >= 2 && res.stepCount <= 8);
    assert.ok(res.stepPx >= 120);

    const single = await fn(
      { range: "150" },
      { documentElement: { scrollHeight: 1500 } },
      { innerHeight: 500, scrollY: 0 },
    ) as { pct: number; targetY: number; maxY: number; deltaY: number; stepCount: number; stepPx: number };
    assert.equal(single.pct, 100);
    assert.equal(single.targetY, 1000);
    assert.equal(single.deltaY, 1000);

    const alreadyPast = await fn(
      { range: "20-30" },
      { documentElement: { scrollHeight: 1500 } },
      { innerHeight: 500, scrollY: 900 },
    ) as { deltaY: number; stepCount: number; stepPx: number };
    assert.equal(alreadyPast.deltaY, 0);
    assert.equal(alreadyPast.stepCount, 0);
    assert.equal(alreadyPast.stepPx, 0);
  });

  it("PICK_INTERNAL_LINK_JS picks visible same-origin internal links and skips excluded ones", async () => {
    const attrs = new Map<string, string>();
    const makeAnchor = (href: string, opts?: { w?: number; h?: number; display?: string; abs?: string }) => {
      const a = {
        getAttribute: (name: string) => (name === "href" ? href : null),
        href: opts?.abs ?? new URL(href, "https://example.com/blog").href,
        getBoundingClientRect: () => ({ width: opts?.w ?? 120, height: opts?.h ?? 24 }),
        setAttribute: (k: string, v: string) => attrs.set(`${href}:${k}`, v),
        removeAttribute: (k: string) => attrs.delete(`${href}:${k}`),
        _display: opts?.display ?? "inline",
      };
      return a;
    };

    const candidates = [
      makeAnchor("#section"),
      makeAnchor("mailto:hi@example.com", { abs: "mailto:hi@example.com" }),
      makeAnchor("https://other.com/page", { abs: "https://other.com/page" }),
      makeAnchor("/blog"), // same path
      makeAnchor("/logout"),
      makeAnchor("/brochure.pdf"),
      makeAnchor("/visited-page"),
      makeAnchor("/hidden", { display: "none" }),
      makeAnchor("/tiny", { w: 4, h: 4 }),
      makeAnchor("/pricing"),
    ];

    const fn = new Function(
      "args",
      "document",
      "location",
      "getComputedStyle",
      `return (async (args) => { ${PICK_INTERNAL_LINK_JS}\n})(args);`,
    );
    const res = await fn(
      { used_urls: ["https://example.com/visited-page"] },
      {
        querySelectorAll: (sel: string) => (sel === "a[href]" ? candidates : []),
      },
      { origin: "https://example.com", pathname: "/blog", href: "https://example.com/blog" },
      (el: { _display: string }) => ({ display: el._display, visibility: "visible", opacity: "1" }),
    ) as { found: boolean; url: string; key: string; count: number };

    assert.equal(res.found, true);
    assert.equal(res.count, 1);
    assert.equal(res.url, "https://example.com/pricing");
    assert.equal(res.key, "https://example.com/pricing");
    assert.equal(attrs.get("/pricing:data-nav-next"), "1");
  });

  it("avoids unsupported ** operator, handles single-entry JSONL ledgers, Yahoo redirects, and skip_keyword", async () => {
    const flow = newSearchBoostFlow("Regression", {
      target_domain: "example.com",
      keywords: "alpha",
      search_engine: "all",
      proxy_fail_policy: "skip_keyword",
      max_clicks_per_keyword: 1,
      proxy_cooldown_min: 10,
      serp_features: ["organic"],
      active_hours: "09:00 - 18:00",
    });
    const json = JSON.stringify(flow);
    assert.equal(json.includes("2 **"), false, "must not use ** exponent operator unsupported by runner/flow.py");
    assert.ok(json.includes('type_of(ledger_rows) == \\"object\\"'), "must normalize single-line JSONL ledger dict");
    assert.ok(json.includes('type_of(cooldown_rows) == \\"object\\"'), "must normalize single-line JSONL cooldown dict");
    assert.ok(json.includes("skip_keyword"), "must handle skip_keyword after failed proxy rotation");
    assert.ok(json.includes("DuckDuckGo search box") && json.includes("Yahoo search box") && json.includes("Brave search box"));

    // Yahoo r.search.yahoo.com redirector must count as still on SERP
    const match = /^regex_test\("(.+)",\s*lower\(result_url\)\)$/.exec(STILL_ON_SERP_EXPR);
    assert.ok(match);
    const re = new RegExp(match[1].replace(/\\\\/g, "\\"));
    assert.equal(re.test("https://r.search.yahoo.com/_ylt=abc/RU=https%3A%2F%2Fexample.com".toLowerCase()), true);

    // Yahoo path-segment /RU=.../ redirect unwrapping + strict serp_features enforcement on fallback pass
    const findJs = (needle: string) => {
      const walk = (steps: typeof flow.steps): typeof flow.steps[number] | undefined => {
        for (const s of steps) {
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes(needle)) return s;
          for (const b of s.branches ?? []) {
            const got = walk(b.steps);
            if (got) return got;
          }
        }
        return undefined;
      };
      return walk(flow.steps);
    };
    const targetJs = findJs("data-r-sel");
    assert.ok(targetJs && typeof targetJs.p.code === "string");
    const mkA = (href: string, featureClass?: string) => {
      const attrs: Record<string, string> = {};
      return {
        href, textContent: "Result", parentElement: null, tagName: "A",
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        getBoundingClientRect: () => ({ width: 120, height: 22 }),
        closest: (sel: string) => (featureClass && sel.includes(featureClass) ? {} : null),
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    };
    const fn = new Function("args", "document", "location", `return (async (args) => { ${targetJs.p.code as string}\n})(args);`);
    const yahooA = mkA("https://r.search.yahoo.com/_ylt=x/RV=2/RE=1/RO=10/RU=https%3a%2f%2fexample.com%2fpage/RK=2/RS=y");
    const yahooRes = await fn(
      { domain: "example.com", engine: "yahoo", features: ["organic"] },
      { querySelectorAll: (sel: string) => (sel === "[data-r-sel]" ? [] : sel.includes("compTitle") ? [yahooA] : []) },
      { hostname: "search.yahoo.com", href: "https://search.yahoo.com/search?p=test" },
    ) as { found: boolean; direct_url: string };
    assert.equal(yahooRes.found, true);
    assert.equal(yahooRes.direct_url, "https://example.com/page");

    const aiOnlyA = mkA("https://example.com/ai", "M8OgIe");
    const aiFiltered = await fn(
      { domain: "example.com", engine: "google", features: ["organic"] },
      { querySelectorAll: (sel: string) => (sel === "[data-r-sel]" ? [] : sel.includes("a[href]") ? [aiOnlyA] : []) },
      { hostname: "www.google.com", href: "https://www.google.com/search?q=test" },
    ) as { found: boolean };
    assert.equal(aiFiltered.found, false);

    // Invalid URL warnings in checkSearchBoost
    const warned = checkSearchBoost({
      ...newSearchBoostSpec(),
      target_domain: "example.com",
      keywords: "alpha",
      keyword_sync_url: "ftp://example.com/kw.csv",
      webhook_url: "not-a-url",
    }, 2);
    assert.ok(warned.some((c) => c.level === "warn" && c.text.includes("Keyword sync URL")));
    assert.ok(warned.some((c) => c.level === "warn" && c.text.includes("Webhook URL")));
  });

  it("supports Step 1 upgrades: block-only cooldown, true pause_and_alert, rich CSV metadata, and between-round sync", () => {
    const flow = newSearchBoostFlow("Step 1 Upgrades", {
      target_domain: "example.com",
      keyword_source: "file",
      keywords_file: "~/keywords.csv",
      keyword_sync_url: "https://example.com/keywords.csv",
      search_engine: "all",
      proxy_mode: "pool",
      proxy_fail_policy: "pause_and_alert",
      proxy_cooldown_min: 30,
      max_clicks_per_keyword: 2,
      loop_runs: 3,
    });
    const report = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [flow] }));
    assert.deepEqual(report.problems, []);
    assert.deepEqual(report.warnings, []);

    const json = JSON.stringify(flow);
    // Block-only cooldown (must NOT quarantine healthy keyword/round rotations)
    assert.ok(json.includes('reason == \\"captcha\\" or reason == \\"error\\"'));
    // True pause_and_alert pauses and retries once after Resume
    assert.ok(json.includes('"type":"pause"'));
    assert.ok(json.includes("proxy_pause_attempt"));
    // Rich CSV metadata overrides wired into runtime loop
    assert.ok(json.includes("kw_meta"));
    assert.ok(json.includes("kw_target_domain"));
    assert.ok(json.includes("kw_max_clicks"));
    assert.ok(json.includes("kw_engine_pref"));
    assert.ok(json.includes("kw_enabled_raw"));
    assert.ok(json.includes("kw_weight"));
    // Between-round live feed sync
    assert.ok(json.includes('round_num > 0 and trim(keyword_sync_url) != \\"\\"'));
  });

  it("wires exit-country verification and timezone-aware active_hours when proxy_country is set", () => {
    const flow = newSearchBoostFlow("Geo Aware", {
      target_domain: "example.com",
      keywords: "alpha",
      proxy_country: "IN",
      verify_ip_change: true,
      active_hours: "09:00-18:00",
    });
    const report = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [flow] }));
    assert.deepEqual(report.problems, []);
    assert.deepEqual(report.warnings, []);

    const json = JSON.stringify(flow);
    assert.ok(json.includes("https://api.country.is/"));
    assert.ok(json.includes('tz_now_minute(\\"Asia/Kolkata\\")'));
    assert.ok(json.includes("[search_event]"));
  });

  it("wires shared SQLite queue, daily click budget, volume ramp, and SQLite cooldowns with standalone fallback", () => {
    const flow = newSearchBoostFlow("Full SQLite E2E", {
      target_domain: "example.com",
      keywords: "alpha\nbeta",
      proxy_cooldown_min: 20,
      max_clicks_per_keyword: 2,
      daily_click_budget: 25,
      ramp_daily_pct: 25,
      use_shared_queue: true,
    });
    const report = checkText(JSON.stringify({ masq: "flows", version: 1, flows: [flow] }));
    assert.deepEqual(report.problems, []);
    assert.deepEqual(report.warnings, []);

    const decoded = flowSearchBoost(decodeFlow(JSON.parse(JSON.stringify(flow))));
    assert.equal(decoded.daily_click_budget, 25);
    assert.equal(decoded.ramp_daily_pct, 25);
    assert.equal(decoded.use_shared_queue, true);

    const json = JSON.stringify(flow);
    for (const op of ['"op":"queue_seed"', '"op":"queue_claim"', '"op":"queue_complete"', '"op":"click_count"', '"op":"cooldown_check"', '"op":"cooldown_mark"']) {
      assert.ok(json.includes(op), `expected compiled flow to include search_db op ${op}`);
    }
    assert.ok(json.includes('"round":"{{ round_num }}"'));
    assert.ok(json.includes("effective_daily_budget"));
    assert.ok(json.includes("process_keyword"));
  });
});
