// Pure Anthropic Messages SSE accumulator and IPC bridge so AI flow maker and persona generation
// call Anthropic through `masq-core` (keeping `claude_api_key` out of the Tauri webview and CSP).
// `streamClaudeViaFetch` exists solely for browser mock-mode test servers (`aiBaseURL`).
import type { BetaContentBlock, BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { API } from "./api.ts";
import type { JSONObject, JSONValue } from "./json.ts";

export interface ClaudeStreamResult {
  ok: boolean;
  status?: number;
  error_type?: string;
  message?: string;
  aborted?: boolean;
  connection_error?: boolean;
}

export class CoreClaudeError extends Error {
  readonly status?: number;
  readonly errorType?: string;
  readonly apiMessage?: string;
  readonly aborted: boolean;
  readonly connectionError: boolean;

  constructor(opts: { status?: number; errorType?: string; apiMessage?: string; message?: string; aborted?: boolean; connectionError?: boolean }) {
    super(opts.message || opts.apiMessage || "Claude request failed.");
    this.name = "CoreClaudeError";
    this.status = opts.status;
    this.errorType = opts.errorType;
    this.apiMessage = opts.apiMessage;
    this.aborted = opts.aborted === true;
    this.connectionError = opts.connectionError === true;
  }
}

export function isCoreClaudeError(e: unknown): e is CoreClaudeError {
  return e instanceof CoreClaudeError;
}

type StreamListener = (event: JSONObject) => void;
const listeners = new Map<string, StreamListener>();

export function registerClaudeStream(id: string, fn: StreamListener): () => void {
  listeners.set(id, fn);
  return () => {
    if (listeners.get(id) === fn) listeners.delete(id);
  };
}

export function dispatchClaudeStream(payload: JSONValue): void {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
  const id = (payload as JSONObject).id;
  const event = (payload as JSONObject).event;
  if (typeof id !== "string" || !event || typeof event !== "object" || Array.isArray(event)) return;
  listeners.get(id)?.(event as JSONObject);
}

/** Reconstructs a full Anthropic `BetaMessage` from streamed SSE events. */
export class ClaudeStreamAccumulator {
  private message: Record<string, unknown> = {
    id: "",
    type: "message",
    role: "assistant",
    model: "",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  private blocks = new Map<number, Record<string, unknown>>();
  private partialJSON = new Map<number, string>();
  private streamError: CoreClaudeError | null = null;

  push(ev: JSONObject): void {
    const type = ev.type;
    if (type === "message_start" && ev.message && typeof ev.message === "object") {
      const m = ev.message as Record<string, unknown>;
      this.message = { ...this.message, ...m, content: [] };
      return;
    }
    if (type === "content_block_start" && typeof ev.index === "number" && ev.content_block && typeof ev.content_block === "object") {
      const blk = { ...(ev.content_block as Record<string, unknown>) };
      if (blk.type === "tool_use") {
        this.partialJSON.set(ev.index, "");
      }
      this.blocks.set(ev.index, blk);
      return;
    }
    if (type === "content_block_delta" && typeof ev.index === "number" && ev.delta && typeof ev.delta === "object") {
      const blk = this.blocks.get(ev.index);
      const d = ev.delta as Record<string, unknown>;
      if (!blk) return;
      if (d.type === "text_delta" && typeof d.text === "string") {
        blk.text = (typeof blk.text === "string" ? blk.text : "") + d.text;
      } else if (d.type === "thinking_delta" && typeof d.thinking === "string") {
        blk.thinking = (typeof blk.thinking === "string" ? blk.thinking : "") + d.thinking;
      } else if (d.type === "signature_delta" && typeof d.signature === "string") {
        blk.signature = (typeof blk.signature === "string" ? blk.signature : "") + d.signature;
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
        this.partialJSON.set(ev.index, (this.partialJSON.get(ev.index) ?? "") + d.partial_json);
      }
      return;
    }
    if (type === "content_block_stop" && typeof ev.index === "number") {
      const blk = this.blocks.get(ev.index);
      if (blk?.type === "tool_use") {
        const raw = (this.partialJSON.get(ev.index) ?? "").trim();
        this.partialJSON.delete(ev.index);
        if (raw !== "") {
          try {
            blk.input = JSON.parse(raw);
          } catch {
            // Preserve partial-call failure clearly without dumping huge raw payloads.
            this.streamError = new CoreClaudeError({ message: "Unable to parse tool parameter JSON from model." });
          }
        } else if (blk.input === undefined) {
          blk.input = {};
        }
      }
      return;
    }
    if (type === "message_delta") {
      if (ev.delta && typeof ev.delta === "object") {
        this.message = { ...this.message, ...(ev.delta as Record<string, unknown>) };
      }
      if (ev.usage && typeof ev.usage === "object") {
        const prev = (this.message.usage && typeof this.message.usage === "object") ? (this.message.usage as Record<string, unknown>) : {};
        this.message.usage = { ...prev, ...(ev.usage as Record<string, unknown>) };
      }
      return;
    }
    if (type === "error" && ev.error && typeof ev.error === "object") {
      const err = ev.error as Record<string, unknown>;
      this.streamError = new CoreClaudeError({
        errorType: typeof err.type === "string" ? err.type : undefined,
        apiMessage: typeof err.message === "string" ? err.message : undefined,
        message: typeof err.message === "string" ? err.message : "Claude streaming error.",
      });
    }
  }

  finish(): BetaMessage {
    if (this.streamError) throw this.streamError;
    const ordered = [...this.blocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, b]) => b as unknown as BetaContentBlock);
    return { ...this.message, content: ordered } as unknown as BetaMessage;
  }
}

let nextStreamSeq = 0;

function makeStreamId(): string {
  nextStreamSeq += 1;
  return `cs_${Date.now().toString(36)}_${nextStreamSeq}`;
}

export async function streamClaudeViaCore(
  api: API,
  body: JSONObject,
  betas: string[],
  onEvent?: (ev: JSONObject) => void,
  signal?: AbortSignal,
): Promise<BetaMessage> {
  const id = makeStreamId();
  const acc = new ClaudeStreamAccumulator();
  const unreg = registerClaudeStream(id, (ev) => {
    acc.push(ev);
    onEvent?.(ev);
  });
  const onAbort = () => {
    void api.claudeStreamStop(id).catch(() => undefined);
  };
  if (signal?.aborted) {
    unreg();
    throw new CoreClaudeError({ aborted: true, message: "Request was aborted." });
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await api.claudeStream(id, body, betas);
    if (!res?.ok) {
      if (res?.aborted || signal?.aborted) {
        throw new CoreClaudeError({ aborted: true, message: "Request was aborted." });
      }
      throw new CoreClaudeError({
        status: typeof res?.status === "number" ? res.status : undefined,
        errorType: typeof res?.error_type === "string" ? res.error_type : undefined,
        apiMessage: typeof res?.message === "string" ? res.message : undefined,
        connectionError: res?.connection_error === true,
        message: typeof res?.message === "string" ? res.message : "Claude request failed.",
      });
    }
    return acc.finish();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    unreg();
  }
}

/** Direct fetch streaming used only when a browser mock server sets `aiBaseURL` (never in the Tauri app). */
export async function streamClaudeViaFetch(
  baseURL: string,
  apiKey: string,
  body: JSONObject,
  betas: string[],
  onEvent?: (ev: JSONObject) => void,
  signal?: AbortSignal,
): Promise<BetaMessage> {
  const payload = { ...body, stream: true };
  delete (payload as Record<string, unknown>).betas;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-api-key": apiKey.trim(),
    "anthropic-version": "2023-06-01",
  };
  const cleanBetas = betas.map((b) => b.trim()).filter(Boolean);
  if (cleanBetas.length > 0) headers["anthropic-beta"] = cleanBetas.join(",");

  let res: Response;
  try {
    res = await fetch(`${decodeURIComponent(baseURL).replace(/\/+$/, "")}/v1/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw new CoreClaudeError({ aborted: true, message: "Request was aborted." });
    throw new CoreClaudeError({ connectionError: true, message: e instanceof Error ? e.message : String(e) });
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let errorType: string | undefined;
    let apiMessage = text;
    try {
      const parsed = JSON.parse(text) as { error?: { type?: string; message?: string } };
      errorType = parsed.error?.type;
      apiMessage = parsed.error?.message ?? text;
    } catch {
      // plain error text
    }
    throw new CoreClaudeError({ status: res.status, errorType, apiMessage, message: apiMessage });
  }
  const acc = new ClaudeStreamAccumulator();
  const reader = res.body?.getReader();
  if (!reader) throw new CoreClaudeError({ connectionError: true, message: "No response stream." });
  const dec = new TextDecoder();
  let buf = "";
  const handleLine = (line: string) => {
    const trimmed = line.replace(/\r$/, "");
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      const ev = JSON.parse(data) as JSONObject;
      acc.push(ev);
      onEvent?.(ev);
    } catch {
      // ignore malformed SSE frame
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        handleLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
        idx = buf.indexOf("\n");
      }
    }
    buf += dec.decode();
    if (buf.length > 0) handleLine(buf);
  } catch (e) {
    if (signal?.aborted) throw new CoreClaudeError({ aborted: true, message: "Request was aborted." });
    throw new CoreClaudeError({ connectionError: true, message: e instanceof Error ? e.message : String(e) });
  }
  return acc.finish();
}
