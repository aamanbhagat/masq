import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { BetaContentBlock } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { echoContent, outline, systemPrompt, TOOLS } from "./aiPrompt.ts";
import { Catalog } from "./catalog.ts";
import { makeStep } from "./flowTree.ts";

const cat = Catalog.shared;

describe("systemPrompt", () => {
  test("the same text every time, with the rules and every action", () => {
    const a = systemPrompt(cat);
    assert.equal(a, systemPrompt(cat));
    assert.match(a, /never try to solve or get around them/);
    assert.match(a, /- goto: /);
    assert.match(a, /- call: /);
    assert.match(a, /Ctrl\+S on Windows and Linux/, "Masq runs off a Mac too: Save's key is named for both");
  });
});

describe("TOOLS", () => {
  test("names are unique and every required key is a property", () => {
    const names = TOOLS.map((t) => t.name);
    assert.equal(new Set(names).size, names.length);
    for (const t of TOOLS) {
      assert.match(t.name, /^[a-z_]+$/);
      for (const r of t.input_schema.required ?? []) assert.ok(r in t.input_schema.properties, `${t.name}.${r}`);
    }
  });
});

describe("outline", () => {
  test("ids, summaries and branches, indented", () => {
    const steps = [
      makeStep({ id: "go", type: "goto", p: { url: "https://example.com" } }),
      makeStep({ id: "chk", type: "if", branches: [{ k: "then", cond: { rows: [{ op: "exists", target: "#x" }] }, steps: [makeStep({ id: "ps", type: "pause", p: { message: "Look" } })] }] }),
    ];
    const text = outline(steps, cat, () => "");
    const lines = text.split("\n");
    assert.match(lines[0], /^go goto: .*example\.com/);
    assert.match(lines[1], /^chk if: /);
    assert.match(lines[2], /^ {2}\[then /);
    assert.match(lines[3], /^ {4}ps pause: /);
  });
});

describe("echoContent", () => {
  const think = (t: string) => ({ type: "thinking", thinking: t, signature: "s" }) as unknown as BetaContentBlock;
  const text = (t: string) => ({ type: "text", text: t, citations: null }) as unknown as BetaContentBlock;
  const use = (id: string) => ({ type: "tool_use", id, name: "get_flow", input: {} }) as unknown as BetaContentBlock;
  const fallback = { type: "fallback", from: { model: "a" }, to: { model: "b" }, trigger: null } as unknown as BetaContentBlock;

  test("a turn with no fallback goes back whole", () => {
    const c = [think("a"), text("hi"), use("t1")];
    assert.deepEqual(echoContent(c), c);
  });

  test("after a fallback, thinking and tool calls before the last hand-over are left out, the block stays in place", () => {
    const c = [think("a"), text("part"), use("t0"), fallback, think("b"), text("rest"), use("t1")];
    assert.deepEqual(echoContent(c).map((b) => b.type), ["text", "fallback", "thinking", "text", "tool_use"]);
    assert.deepEqual(echoContent(c).filter((b) => b.type === "tool_use").map((b) => (b as { id: string }).id), ["t1"]);
  });
});
