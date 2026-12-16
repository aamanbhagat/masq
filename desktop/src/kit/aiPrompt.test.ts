import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { BetaContentBlock, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { answerText, echoContent, historyTurn, outline, PICTURE_LEFT_OUT, systemPrompt, TOOLS, trimPictures } from "./aiPrompt.ts";
import { Catalog } from "./catalog.ts";
import { makeStep } from "./flowTree.ts";

const cat = Catalog.shared;

describe("systemPrompt", () => {
  test("the same text every time, with the rules and every action", () => {
    const a = systemPrompt(cat);
    assert.equal(a, systemPrompt(cat));
    assert.match(a, /Only when the person asks for captchas to be solved/);
    assert.match(a, /solving captchas doesn't make any of these acceptable/);
    assert.match(a, /- captcha: /);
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

  test("a refused turn goes into the history not at all; any other as echoContent gives it", () => {
    assert.equal(historyTurn("refusal", [think("a"), text("I'll start by"), use("t0")]), undefined);
    assert.equal(historyTurn("refusal", []), undefined);
    const c = [think("a"), text("hi"), use("t1")];
    assert.deepEqual(historyTurn("tool_use", c), c);
    assert.deepEqual(historyTurn("max_tokens", c), c);
  });

  test("the answer's words are those after the last hand-over", () => {
    assert.equal(answerText([think("a"), text('{"a":'), text(" 1}")]), '{"a": 1}');
    assert.equal(answerText([text('{"name": "Tex'), fallback, think("b"), text('{"name": "Texan"}')]), '{"name": "Texan"}');
  });
});

describe("trimPictures", () => {
  const picture = (n: number) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: `P${n}` } });
  /** A chat with `n` looks at the page, each a tool result with its text and picture. */
  function chat(n: number): BetaMessageParam[] {
    const out: BetaMessageParam[] = [{ role: "user", content: "Make a flow" }];
    for (let i = 1; i <= n; i++) {
      out.push({ role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "look_at_page", input: {} }] });
      out.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: [{ type: "text", text: `look ${i}` }, picture(i)] }] } as BetaMessageParam);
    }
    return out;
  }
  const pictures = (m: BetaMessageParam[]) => JSON.stringify(m).match(/"data":"P\d+"/g)?.map((x) => x.slice(8, -1)) ?? [];

  test("nothing changes until the chat holds more than the most", () => {
    const m = chat(12);
    const before = JSON.stringify(m);
    assert.equal(trimPictures(m, 12, 4), 0);
    assert.equal(JSON.stringify(m), before);
  });

  test("then only the newest few stay; the older ones become a note, the rest of each result kept", () => {
    const m = chat(13);
    assert.equal(trimPictures(m, 12, 4), 9);
    assert.deepEqual(pictures(m), ["P10", "P11", "P12", "P13"]);
    const first = (m[2].content as { content: { type: string; text?: string }[] }[])[0].content;
    assert.deepEqual(first, [{ type: "text", text: "look 1" }, { type: "text", text: PICTURE_LEFT_OUT }]);
    assert.equal(m.length, 27, "no message is added or taken away");
    assert.equal(trimPictures(m, 12, 4), 0, "then not again until it grows past the most once more");
  });

  test("a picture right in a message counts too", () => {
    const m: BetaMessageParam[] = [{ role: "user", content: [picture(1) as never, { type: "text", text: "this page" }] }, ...chat(2).slice(1)];
    assert.equal(trimPictures(m, 2, 1), 2);
    assert.deepEqual(pictures(m), ["P2"]);
  });
});

test("the worked edit shown to a local model applies as it is", async () => {
  const { applyEdits } = await import("./aiFlow.ts");
  const { Catalog } = await import("./catalog.ts");
  const { newFlow } = await import("./flowTree.ts");
  const { LOCAL_EXAMPLE_OPS, LOCAL_GUIDE } = await import("./aiPrompt.ts");
  const r = applyEdits(newFlow("Example"), LOCAL_EXAMPLE_OPS, Catalog.shared);
  assert.deepEqual(r.flow.steps.map((s) => s.type), ["goto", "type", "press"]);
  assert.equal(r.warnings.length, 0, r.warnings.join(" "));
  assert.ok(LOCAL_GUIDE.includes('"op":"add"'));
});

test("openSchema: every object takes fields it doesn't name, and edit_flow names an edit's fields", async () => {
  const { openSchema, TOOLS } = await import("./aiPrompt.ts");
  const walk = (v: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, out));
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (o.type === "object") out.push(o);
      Object.values(o).forEach((x) => walk(x, out));
    }
    return out;
  };
  for (const t of TOOLS) for (const o of walk(openSchema(t.input_schema))) assert.equal(o.additionalProperties, true, t.name);
  const edit = TOOLS.find((t) => t.name === "edit_flow")!;
  const item = (edit.input_schema.properties.ops as { items: { properties: Record<string, unknown> } }).items;
  for (const k of ["op", "steps", "step", "id", "ids", "after", "p"]) assert.ok(k in item.properties, k);
  assert.deepEqual(openSchema({ type: "object", properties: { type: { type: "string" } } }), { type: "object", properties: { type: { type: "string" } }, additionalProperties: true });
});
