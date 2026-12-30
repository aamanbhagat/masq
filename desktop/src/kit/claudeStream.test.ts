import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ClaudeStreamAccumulator, CoreClaudeError, dispatchClaudeStream, registerClaudeStream } from "./claudeStream.ts";

describe("ClaudeStreamAccumulator", () => {
  it("reconstructs thinking, text, fragmented tool_use JSON, and usage", () => {
    const acc = new ClaudeStreamAccumulator();
    acc.push({
      type: "message_start",
      message: { id: "msg_1", role: "assistant", model: "claude-sonnet-4-5", usage: { input_tokens: 120, output_tokens: 1 } },
    });
    acc.push({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    acc.push({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking " } });
    acc.push({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "DOM" } });
    acc.push({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig123" } });
    acc.push({ type: "content_block_stop", index: 0 });
    acc.push({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    acc.push({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello!" } });
    acc.push({ type: "content_block_stop", index: 1 });
    acc.push({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tool_1", name: "edit_flow", input: {} } });
    acc.push({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"summary":' } });
    acc.push({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"Add step"}' } });
    acc.push({ type: "content_block_stop", index: 2 });
    acc.push({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 42 } });

    const msg = acc.finish();
    assert.equal(msg.id, "msg_1");
    assert.equal(msg.stop_reason, "tool_use");
    assert.equal(msg.usage.input_tokens, 120);
    assert.equal(msg.usage.output_tokens, 42);
    assert.equal(msg.content.length, 3);
    assert.deepEqual(msg.content[0], { type: "thinking", thinking: "Checking DOM", signature: "sig123" });
    assert.deepEqual(msg.content[1], { type: "text", text: "Hello!" });
    assert.deepEqual(msg.content[2], { type: "tool_use", id: "tool_1", name: "edit_flow", input: { summary: "Add step" } });
  });

  it("turns garbled tool JSON or SSE error events into CoreClaudeError", () => {
    const bad = new ClaudeStreamAccumulator();
    bad.push({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "edit_flow" } });
    bad.push({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{broken" } });
    bad.push({ type: "content_block_stop", index: 0 });
    assert.throws(() => bad.finish(), (e: unknown) => e instanceof CoreClaudeError && /tool parameter JSON/i.test(e.message));

    const err = new ClaudeStreamAccumulator();
    err.push({ type: "error", error: { type: "overloaded_error", message: "busy" } });
    assert.throws(() => err.finish(), (e: unknown) => e instanceof CoreClaudeError && e.errorType === "overloaded_error");
  });

  it("dispatches events only to matching registered stream ids", () => {
    const got: string[] = [];
    const unreg = registerClaudeStream("s_ok", (ev) => got.push(String(ev.type)));
    dispatchClaudeStream({ id: "s_other", event: { type: "skip" } });
    dispatchClaudeStream({ id: "s_ok", event: { type: "ping" } });
    unreg();
    dispatchClaudeStream({ id: "s_ok", event: { type: "after" } });
    assert.deepEqual(got, ["ping"]);
  });
});
