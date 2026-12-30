import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  advisorAiChoices,
  buildAdvisorPrompt,
  buildMcpPrompt,
  diffSearchBoostSpec,
  parseAdvisorReply,
  resolveAdvisorEngine,
  sanitizeSearchBoostPatch,
} from "./searchBoostAI.ts";
import { newSearchBoostSpec } from "./searchBoost.ts";
import type { AiConnection, AppSettings } from "./models.ts";

function makeSettings(overrides: Partial<Pick<AppSettings, "claude_api_key" | "ai_connections" | "ai_jobs" | "ai_backup">> = {}) {
  return {
    claude_api_key: "",
    ai_connections: [] as AiConnection[],
    ai_jobs: { signup: "", ask: "", persona: "", flow: "" },
    ai_backup: [] as string[],
    ...overrides,
  };
}

const ollama: AiConnection = {
  id: "c_ollama01",
  provider: "ollama",
  name: "Local Ollama",
  base_url: "http://localhost:11434/v1",
  style: "openai",
  key: "",
  model: "qwen2.5:14b",
  headers: {},
  price_in: 0,
  price_out: 0,
  json_mode: "object",
  vision: false,
  tested_at: "",
};

const gemini: AiConnection = {
  id: "c_gemini01",
  provider: "gemini",
  name: "Gemini",
  base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
  style: "openai",
  key: "AIza-test",
  model: "gemini-2.5-flash",
  headers: {},
  price_in: 0,
  price_out: 0,
  json_mode: "schema",
  vision: true,
  tested_at: "",
};

describe("searchBoostAI engine resolution", () => {
  it("lists all Settings → AI options including MCP, local, online, and named connections", () => {
    const s = makeSettings({ claude_api_key: "sk-ant", ai_connections: [ollama, gemini] });
    const ids = advisorAiChoices(s).map((c) => c.id);
    assert.deepEqual(ids, ["", "chat", "local", "online", "claude", "c_ollama01", "c_gemini01"]);
  });

  it("never falls back from a local model choice to an online API", () => {
    const s = makeSettings({
      claude_api_key: "sk-ant",
      ai_connections: [ollama, gemini],
      ai_backup: ["claude", "c_gemini01"],
    });
    const localRes = resolveAdvisorEngine(s, "c_ollama01");
    assert.equal(localRes.isLocal, true);
    assert.deepEqual(localRes.connectionIds, ["c_ollama01"]);

    const anyLocal = resolveAdvisorEngine(s, "local");
    assert.equal(anyLocal.isLocal, true);
    assert.deepEqual(anyLocal.connectionIds, ["c_ollama01"]);
  });

  it("supports MCP mode explicitly and when Settings → AI default job is chat", () => {
    const s = makeSettings({ ai_jobs: { signup: "", ask: "chat", persona: "", flow: "" } });
    assert.equal(resolveAdvisorEngine(s, "chat").isMcp, true);
    assert.equal(resolveAdvisorEngine(s, "").isMcp, true);
  });

  it("orders online connections with ai_backup priority", () => {
    const s = makeSettings({
      claude_api_key: "sk-ant",
      ai_connections: [ollama, gemini],
      ai_backup: ["c_gemini01", "claude"],
    });
    const res = resolveAdvisorEngine(s, "online");
    assert.equal(res.isLocal, false);
    assert.deepEqual(res.connectionIds, ["c_gemini01", "claude"]);
  });

  it("explains clearly when nothing is configured", () => {
    const s = makeSettings();
    const res = resolveAdvisorEngine(s, "");
    assert.equal(res.connectionIds.length, 0);
    assert.ok(res.missingReason?.includes("Settings → AI"));
  });
});

describe("searchBoostAI reply parsing and patch sanitization", () => {
  it("parses follow-up questions with fenced JSON from smaller local models", () => {
    const raw = `Here are my questions:\n\`\`\`json\n${JSON.stringify({
      mode: "questions",
      summary: "Need 2 quick details",
      questions: [
        { id: "age", question: "How old is your domain?", options: ["Brand new", "1+ year"] },
        { id: "proxy", question: "What proxies are you using?", options: ["Residential pool", "Mobile 4G/5G"] },
      ],
    })}\n\`\`\``;
    const reply = parseAdvisorReply(raw);
    assert.equal(reply.mode, "questions");
    if (reply.mode === "questions") {
      assert.equal(reply.questions.length, 2);
      assert.equal(reply.questions[0].id, "age");
    }
  });

  it("clamps numbers, validates enums/ranges, normalizes domain, and drops unsafe/unknown fields", () => {
    const patch = sanitizeSearchBoostPatch({
      target_domain: "https://www.Example.com/blog/*",
      search_engine: "ALL",
      click_policy: "strict_human",
      engine_google_pct: 180,
      max_pages: 0,
      proxy_country: "in",
      active_hours: "09:00 - 20:30",
      browse_seconds: "90-45",
      keyword_sync_url: "javascript:alert(1)",
      serp_features: ["organic", "bogus", "local_pack"],
      unknown_evil_key: "drop-me",
    });
    assert.equal(patch.target_domain, "example.com/blog/*");
    assert.equal(patch.search_engine, "all");
    assert.equal(patch.engine_google_pct, 100);
    assert.equal(patch.max_pages, 1);
    assert.equal(patch.proxy_country, "IN");
    assert.equal(patch.active_hours, "09:00-20:30");
    assert.equal(patch.browse_seconds, "45-90");
    assert.equal(patch.keyword_sync_url, undefined);
    assert.deepEqual(patch.serp_features, ["organic", "local_pack"]);
    assert.equal((patch as Record<string, unknown>).unknown_evil_key, undefined);
  });

  it("computes diffs only for changed settings and formats MCP/follow-up prompts", () => {
    const before = newSearchBoostSpec();
    const diff = diffSearchBoostSpec(before, { search_engine: "both", proxy_country: "IN", daily_click_budget: 25 }, "Old", "Local IN");
    assert.deepEqual(diff.map((d) => d.field), ["campaign_name", "proxy_country", "daily_click_budget"]);

    const prompt = buildAdvisorPrompt(before, "Local IN", [{ role: "user", content: "Rank local dental clinic in India" }], 5, true);
    assert.ok(prompt.includes("configure NOW"));
    const mcp = buildMcpPrompt(before, "Local IN", [{ role: "user", content: "Local SEO IN" }], 5, false, "flow_123");
    assert.ok(mcp.includes("masq_save_search_campaign"));
    assert.ok(mcp.includes("flow_123"));
  });
});
