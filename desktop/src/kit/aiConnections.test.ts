import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  aiChoices, aiProviders, changeConnection, connectionProblem, connectionsProblem, flowAiChoices, flowAiLabel, headersFromText, headersText, isLocalConnection, jobChoice, moveBackup,
  newConnection, newConnectionId, ollamaSummary, removeConnection, testSummary,
} from "./aiConnections.ts";
import { withSettingsDefaults, type AppSettings } from "./models.ts";

function seq(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

describe("AI connections", () => {
  test("every provider has an address but Custom, and only local and Custom need no key", () => {
    for (const p of aiProviders) {
      if (p.id === "custom") assert.equal(p.base_url, "");
      else assert.match(p.base_url, /^https?:\/\//);
      assert.equal(p.needs_key, !(p.local || p.id === "custom"), p.id);
    }
  });

  test("a new connection: its provider's address, a free name and id", () => {
    const a = newConnection("openai", []);
    assert.equal(a.base_url, "https://api.openai.com/v1");
    assert.equal(a.name, "OpenAI");
    assert.match(a.id, /^c_[0-9a-f]{8}$/);
    const b = newConnection("openai", [a]);
    assert.equal(b.name, "OpenAI 2");
    assert.notEqual(b.id, a.id);
    assert.equal(newConnection("ollama", []).name, "Ollama");
    assert.equal(newConnectionId(["c_00000000"], seq([0, 0, 0, 0, 0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99, 0.99, 0.99, 0.99, 0.99])), "c_ffffffff", "a taken id is drawn again");
  });

  test("what stops a connection being saved", () => {
    const c = newConnection("openai", []);
    assert.match(connectionProblem(c) ?? "", /API key/);
    c.key = "sk-test";
    assert.match(connectionProblem(c) ?? "", /model/);
    c.model = "some-model";
    assert.equal(connectionProblem(c), undefined);
    c.base_url = "api.openai.com/v1";
    assert.match(connectionProblem(c) ?? "", /https:\/\//);
    c.base_url = "https://api.openai.com/v1";
    c.headers = { "Bad Header": "x" };
    assert.match(connectionProblem(c) ?? "", /header/);
    c.headers = {};
    c.price_in = -1;
    assert.match(connectionProblem(c) ?? "", /0 or more/);
    const local = newConnection("lmstudio", []);
    local.model = "qwen";
    assert.equal(connectionProblem(local), undefined, "a model on this computer needs no key");
    const twin = { ...local, id: "c_2" };
    assert.match(connectionsProblem([local, twin]) ?? "", /Two AIs are called/);
  });

  test("headers typed one per line", () => {
    assert.deepEqual(headersFromText("X-Team: growth\n\n  HTTP-Referer: https://masq.app \nnot a header\nBad Name: 1"), {
      headers: { "X-Team": "growth", "HTTP-Referer": "https://masq.app" }, bad: ["not a header", "Bad Name: 1"],
    });
    assert.equal(headersText({ A: "1", B: "two words" }), "A: 1\nB: two words");
  });

  test("jobs and backups follow a removed connection", () => {
    const s = withSettingsDefaults({ claude_api_key: "" } as unknown as AppSettings);
    const a = newConnection("gemini", []), b = newConnection("groq", [a]);
    s.ai_connections = [a, b];
    s.ai_jobs = { signup: a.id, ask: b.id, persona: "", flow: a.id };
    s.ai_backup = [b.id, a.id, "claude"];
    assert.deepEqual(aiChoices(s).map((c) => c.label), ["Claude (no key yet)", "Google Gemini", "Groq"]);
    assert.equal(jobChoice(s, ""), "claude");
    assert.equal(jobChoice(s, "c_gone"), "claude");
    assert.equal(jobChoice(s, a.id), a.id);
    removeConnection(s, a.id);
    assert.deepEqual(s.ai_connections.map((c) => c.id), [b.id]);
    assert.deepEqual(s.ai_jobs, { signup: "", ask: b.id, persona: "", flow: "" });
    assert.deepEqual(s.ai_backup, [b.id, "claude"]);
  });

  test("backup order", () => {
    assert.deepEqual(moveBackup(["a", "b", "c"], 1, -1), ["b", "a", "c"]);
    assert.deepEqual(moveBackup(["a", "b", "c"], 1, 1), ["a", "c", "b"]);
    const same = ["a", "b"];
    assert.equal(moveBackup(same, 0, -1), same);
    assert.equal(moveBackup(same, 1, 1), same);
  });

  test("settings from an older core get every new part", () => {
    const s = withSettingsDefaults({ claude_api_key: "k", ai_connections: [{ id: "c_1", provider: "openai", name: "Mine", model: "m" }], signup: { rescue: "ask", extra_words: { next: ["Weiter"] } } } as unknown as AppSettings);
    assert.equal(s.signup.rescue, "ask");
    assert.equal(s.signup.max_rescues, 8);
    assert.equal(s.signup.mail_wait, 300);
    assert.deepEqual(s.signup.extra_words, { create: [], next: ["Weiter"], skip: [] });
    assert.deepEqual(s.ai_jobs, { signup: "", ask: "", persona: "", flow: "" });
    assert.deepEqual(s.ai_backup, []);
    assert.equal(s.ai_connections[0].style, "openai");
    assert.deepEqual(s.ai_connections[0].headers, {});
    assert.equal(s.ai_connections[0].key, "");
    assert.equal(s.clear_cache_on_close, false);
    assert.equal(withSettingsDefaults({ clear_cache_on_close: true } as unknown as AppSettings).clear_cache_on_close, true);
  });

  test("a test in a line", () => {
    assert.equal(testSummary({ ok: true, reply_ms: 1234, json_mode: "schema", vision: true }), "Answers in 1.2 s · JSON with a schema · reads pictures");
    assert.equal(testSummary({ ok: false, error: "The key was refused." }), "The key was refused.");
    assert.equal(testSummary({ ok: false }), "It didn't answer.");
  });

  test("which AI a flow or step uses: local or online, then each one by name", () => {
    assert.equal(isLocalConnection({ provider: "ollama", base_url: "http://localhost:11434/v1" }), true);
    assert.equal(isLocalConnection({ provider: "lmstudio", base_url: "" }), true);
    assert.equal(isLocalConnection({ provider: "custom", base_url: "http://127.0.0.1:8080/v1" }), true);
    assert.equal(isLocalConnection({ provider: "custom", base_url: "http://[::1]:8080/v1" }), true);
    assert.equal(isLocalConnection({ provider: "custom", base_url: "https://gateway.example.com/v1" }), false);
    assert.equal(isLocalConnection({ provider: "openai", base_url: "http://localhost:1/v1" }), false);
    const s = withSettingsDefaults({ claude_api_key: "sk-ant" } as unknown as AppSettings);
    const o = { ...newConnection("ollama", []), model: "qwen3.5:9b-16k" };
    const g = { ...newConnection("groq", [o]), model: "llama" };
    const none = newConnection("gemini", [o, g]);
    s.ai_connections = [o, g, none];
    assert.deepEqual(flowAiChoices(s, "flow").map((c) => c.label), [
      "As in Settings → AI", "Claude chat (MCP)", "On this computer (local)", "Online (API)", "Claude (online)", "Ollama (this computer)", "Groq (online)",
    ]);
    assert.equal(jobChoice(s, "chat", true), "chat");
    assert.equal(jobChoice(s, "chat", false), "claude");
    assert.equal(flowAiChoices(s, "step")[0].label, "The flow's choice: as in Settings → AI");
    assert.equal(flowAiChoices(s, "step", "local")[0].label, "The flow's choice: On this computer (local)");
    assert.equal(flowAiChoices(s, "step", o.id)[0].label, "The flow's choice: Ollama (this computer)");
    assert.equal(flowAiLabel(s, "step", "c_00000000"), "An AI that was removed");
    assert.equal(flowAiLabel(undefined, "step", o.id), "An AI from Settings → AI");
    assert.deepEqual(flowAiChoices(undefined, "flow").map((c) => c.id), ["", "chat", "local", "online"]);
  });
});

describe("Ollama's on/off line", () => {
  test("says what is loaded and how much memory it takes, and what Off does for a Homebrew service", () => {
    const on = ollamaSummary({ installed: true, how: "brew", on: true, loaded: [{ name: "qwen3.5:9b-64k", bytes: 8_200_000_000 }] });
    assert.match(on, /^On: qwen3\.5:9b-64k loaded, using 8\.2 GB of memory\..*Off frees it now\. Off also stops it starting when you log in/);
    assert.match(ollamaSummary({ installed: true, how: "app", on: true, loaded: [] }), /^On, nothing loaded/);
    assert.doesNotMatch(ollamaSummary({ installed: true, how: "app", on: false }), /log in/);
    assert.match(ollamaSummary({ installed: true, how: "cli", on: false }), /^Off\. .*until you turn it on/);
    assert.match(ollamaSummary({ installed: false, on: false }), /isn't installed/);
    assert.match(ollamaSummary({ remote: true, installed: false, on: false }), /another computer/);
  });
});

describe("What a Test found", () => {
  const tested = () => ({ ...newConnection("openai", []), key: "sk", model: "gpt-a", json_mode: "schema" as const, vision: true, tested_at: "2026-12-18T10:00:00Z" });
  test("goes when the model, address or style changes: it was about another AI", () => {
    for (const change of [(c: ReturnType<typeof tested>) => void (c.model = "gpt-b"), (c: ReturnType<typeof tested>) => void (c.base_url = "https://other.example/v1"), (c: ReturnType<typeof tested>) => void (c.style = "anthropic")]) {
      const c = tested();
      changeConnection(c, change as Parameters<typeof changeConnection>[1]);
      assert.deepEqual([c.json_mode, c.vision, c.tested_at], ["", false, ""]);
    }
  });
  test("stays when only its key or name does, or the same model is chosen again", () => {
    const c = tested();
    changeConnection(c, (x) => void (x.key = "sk-new"));
    changeConnection(c, (x) => void (x.model = "gpt-a"));
    assert.deepEqual([c.json_mode, c.vision, c.tested_at], ["schema", true, "2026-12-18T10:00:00Z"]);
  });
});
