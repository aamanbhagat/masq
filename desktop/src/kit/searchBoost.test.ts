import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkText } from "../../../scripts/claude-ai/checkFlow.ts";
import { decodeFlow } from "./flowTree.ts";
import {
  canRunSearchBoost, checkSearchBoost, dedupeKeywordsText, duplicateSearchBoostAsFlow, estimateRunMinutes,
  flowIsSearchBoost, flowSearchBoost, isValidDomain, newSearchBoostFlow, newSearchBoostSpec, normalizeDomain,
  parseKeywordsText, searchBoostPresets, setFlowSearchBoost,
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
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes("data-masq-serp-match")) return s;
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
        querySelectorAll: (sel: string) => (sel === "[data-masq-serp-match]" ? [] : [evilA, adA, refA, hiddenA, targetA]),
      };
      const resG = await runMatcher(jsStep.p.code as string, { domain: "browserprobe.app", engine: "google" }, docGoogle, { hostname: "www.google.com", href: "https://www.google.com/search?q=browser+probe" });
      assert.equal(resG.found, true);
      assert.equal(targetA.getAttribute("data-masq-serp-match"), "1");
      assert.equal(adA.getAttribute("data-masq-serp-match"), null);
      assert.equal(hiddenA.getAttribute("data-masq-serp-match"), null);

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
        querySelectorAll: (sel: string) => (sel === "[data-masq-serp-match]" ? [] : sel.includes("h2 a") ? [bingA] : []),
      };
      const resB = await runMatcher(jsStep.p.code as string, { domain: "browserprobe.app", engine: "bing" }, docBing, { hostname: "www.bing.com", href: "https://www.bing.com/search?q=browser+probe" });
      assert.equal(resB.found, true);
      assert.equal(bingA.getAttribute("data-masq-serp-match"), "1");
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
    const doc = { querySelectorAll: (sel: string) => (sel === "[data-masq-serp-match]" ? [] : [gSearch, pricing, post1, post2]) };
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
          if (s.type === "js" && typeof s.p.code === "string" && s.p.code.includes("data-masq-other-match")) return s;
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
        sel === "[data-masq-other-match]"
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
        { querySelectorAll: (sel: string) => (sel === "[data-masq-other-match]" ? [] : [target, adSite]) },
        { hostname: "www.google.com", href: "https://www.google.com/search?q=weather" },
      ) as { found: boolean; match_count: number; direct_url: string };
      assert.equal(warm.found, true);
      assert.equal(warm.match_count, 1);
      assert.equal(warm.direct_url, "https://www.browserprobe.app/");
    })();
  });
});
