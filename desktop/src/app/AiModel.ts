// The AI flow maker: a chat with Claude beside the flow editor that builds and changes the open flow, makes
// sub-flows, looks at and tests on the real page in a profile's browser, and reads past runs. Reached as
// `app.flows.ai`.
//
// Claude is called from here with the person's own API key (Settings → AI), in a loop: Claude answers, asks for
// tools, the tools run here against Masq, their results go back, until Claude is done. Its edits go into the
// editor's draft as one undo step per reply, and are saved only when the person saves. Pictures in steps and the
// values of secret variables are never sent (see kit/aiFlow.ts Stash), and the key is never logged.
import type { BetaContentBlockParam, BetaMessage, BetaMessageParam, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { isCoreClaudeError, streamClaudeViaCore, streamClaudeViaFetch } from "../kit/claudeStream";
import { ref } from "../store";
import { applyEdits, claudeError, claudeErrorInSettings, costOfReply, dollars, EditError, emptySecrets, flowForAI, formProblems, Stash, trialFlow } from "../kit/aiFlow";
import { historyTurn, LOCAL_GUIDE, openSchema, outline, systemPrompt, TOOLS, trimPictures } from "../kit/aiPrompt";
import { flowMakerChoice, isLocalConnection, providerShortName } from "../kit/aiConnections";
import type { AiLook, AiTryResult } from "../kit/api";
import { walk, type Flow } from "../kit/flowTree";
import { errorText } from "../kit/format";
import { cloneJSON, isJSONObject, jsonText, textOf, type JSONObject, type JSONValue } from "../kit/json";
import { aiModels, type AiConnection, type AppSettings, type FlowEvent } from "../kit/models";
import type { FlowModel } from "./FlowModel";

/** One thing shown in the chat. */
export type ChatItem =
  | { kind: "user"; id: string; text: string }
  /** Claude's words; `live` while they are still coming. */
  | { kind: "text"; id: string; text: string; live?: boolean }
  /** What Claude says it is doing between tools (its progress notes). */
  | { kind: "note"; id: string; text: string }
  /** A tool Claude used: what it did and how it went. */
  | { kind: "tool"; id: string; label: string; state: "running" | "ok" | "error" | "waiting"; detail?: string }
  /** Steps Claude changed, in which flow. */
  | { kind: "change"; id: string; flowId: string; flowName: string; summary: string; added: number; changed: number; removed: number; marks: string[] }
  /** `stopped`: the person pressed Stop before answering. */
  | { kind: "question"; id: string; question: string; options: string[]; answer?: string; stopped?: boolean }
  | { kind: "approval"; id: string; title: string; detail: string; answer?: "yes" | "always" | "no"; stopped?: boolean }
  | { kind: "error"; id: string; text: string; action?: "settings" | "budget" | "retry" }
  | { kind: "refused"; id: string; text: string };

/** A question or an approval Claude is waiting on. */
interface Waiting {
  item: string;
  resolve: (answer: string) => void;
}

/** One chat's hold on what its reply is doing: the question it waits on, the request coming in, and whether the
 *  person stopped it. A new chat gets new hooks, so a reply of the chat before that is still winding down (a try of
 *  steps being stopped) can't touch the new one. */
interface Hooks {
  waiting?: Waiting;
  stream?: { abort: () => void };
  stopped: boolean;
  /** Older pictures were left out of this chat's conversation: its requests say to drop thinking that no longer
   *  matches what came before it, rather than fail. */
  trimmed?: boolean;
}

/** The tries of steps going on now (so Stop can end them), with their log. */
interface Trying {
  profile: string;
  run: string;
  flow: string;
  lines: string[];
  vars: Record<string, string>;
  paused?: string;
}

/** What a tool hands back: `content` for Claude; `error` marks it failed to Claude, `failed` only in the chat (a try
 *  of steps that failed is a result Claude works from, not a broken call). */
interface ToolOut {
  content: BetaToolResultBlockParam["content"];
  detail?: string;
  error?: boolean;
  failed?: boolean;
}

const MAX_TOKENS = 64000;
/** Rounds of tools in one reply before Claude stops and asks whether to go on. */
const MAX_ROUNDS = 80;
const BETAS = ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"];
const BINDING_BETA = "thinking-binding-controls-2026-08-01";

const newID = () => crypto.randomUUID();

/** A message of a chat with an AI that speaks like OpenAI (the flow maker on Ollama, LM Studio and the others). */
interface OAMessage {
  role: "user" | "assistant" | "tool";
  content: string | JSONValue[];
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
/** Tool results older than the last few are shortened past this many characters of conversation, so a chat stays
 *  inside what the model reads (a model on this computer often reads 64k tokens; the instructions take 15k). */
const OA_ROOM_LOCAL = 120_000;
const OA_ROOM_ONLINE = 400_000;
const OA_MAX_TOKENS = 16_000;

/** Tool results and pictures, from the Anthropic form runTool makes. */
function flatResult(content: BetaToolResultBlockParam["content"]): { text: string; pictures: { media_type: string; data: string }[] } {
  if (typeof content === "string") return { text: content, pictures: [] };
  const texts: string[] = [];
  const pictures: { media_type: string; data: string }[] = [];
  for (const b of content ?? []) {
    if (b.type === "text") texts.push(b.text);
    else if (b.type === "image" && b.source.type === "base64") pictures.push({ media_type: b.source.media_type, data: b.source.data });
  }
  return { text: texts.join("\n"), pictures };
}

/** Older tool results shortened (and older pictures dropped) until the chat fits `room` characters. The last four
 *  messages stay whole. */
export function shrinkOld(messages: OAMessage[], room: number): void {
  const size = () => messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length) + JSON.stringify(m.tool_calls ?? "").length, 0);
  for (let i = 0; i < messages.length - 4 && size() > room; i++) {
    const m = messages[i];
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > 300) m.content = m.content.slice(0, 200) + " … (an older result, shortened to save room)";
    else if (m.role === "user" && Array.isArray(m.content)) m.content = "(Older pictures, left out to save room.)";
  }
}

/** Takes the parts of a page look Claude needs, smaller (elements without empty keys, long text cut). */
function lookText(look: AiLook): string {
  const items = look.items.map((it) => {
    const o: JSONObject = { target: it.target as JSONValue, tag: it.tag };
    if (it.role) o.role = it.role;
    if (it.type) o.type = it.type;
    if (it.secret) o.secret = true;
    if (it.value) o.value = it.value.slice(0, 120);
    if (it.option) o.option = it.option;
    if (it.options) o.options = it.options.slice(0, 30);
    if (it.checked !== undefined) o.checked = it.checked;
    if (it.disabled) o.disabled = true;
    if (it.box) o.box = it.box.map((n) => Math.round(n));
    return o;
  });
  const out: JSONObject = { url: look.url, title: look.title, tabs: look.tabs as unknown as JSONValue, elements: items, text: look.text };
  if (look.more) out.more_elements_not_listed = look.more;
  if (look.view) out.view = look.view;
  if (look.scroll) out.scroll = look.scroll;
  if (look.note) out.note = look.note;
  return jsonText(out);
}

export class AiModel {
  private readonly flowsOf: () => FlowModel;
  private get flows(): FlowModel {
    return this.flowsOf();
  }

  /** The chat panel is shown in the flow editor. */
  open = false;
  items: ChatItem[] = [];
  input = "";
  busy = false;
  /** What this chat has cost, in US dollars, and the limit it stops at (from Settings; raised with Keep Going). */
  spent = 0;
  limit = 0;
  /** The flow this chat is about, and the profile it uses. */
  flowId: string | undefined = undefined;
  profileId: string | undefined = undefined;
  /** The person said yes to everything for the rest of this chat. */
  trusted = false;
  waiting: { item: string } | undefined = undefined;
  model = "";
  /** The AI this chat uses, chosen in the panel: "claude" or a connection's id; undefined: Settings → AI's. */
  engine: string | undefined = undefined;
  /** Its name in the chat's words ("Claude", "Ollama"). */
  aiName = "Claude";
  /** The connection the chat talks to when it isn't Claude (its prices for the cost line). */
  private conn: AiConnection | undefined = undefined;
  /** The conversation with an AI that speaks like OpenAI. */
  private oa: OAMessage[] = ref([]);

  /** The conversation as the API keeps it (page pictures included): not watched by the screens. */
  private messages: BetaMessageParam[] = ref([]);
  /** Settings → AI's "Ask before using a browser", as read when the person last sent. */
  private askFirst = true;
  private stash: Stash = ref(new Stash());
  private hooks: Hooks = ref({ stopped: false });
  private trying: Record<string, Trying> = {};
  /** The flow as Claude last saw it, to tell it about the person's own changes since. */
  private seen = "";
  private turn = "";

  constructor(flows: () => FlowModel) {
    this.flowsOf = flows;
  }

  // MARK: The chat

  toggle(): void {
    this.open = !this.open;
    if (this.open) this.attach();
  }

  /** The chat follows the open flow: opening another one starts a new chat. */
  attach(): void {
    const id = this.flows.draft?.id;
    if (id !== this.flowId) this.reset(id);
  }

  reset(flowId = this.flows.draft?.id): void {
    this.stop();
    // The old reply winds down on its own hooks and conversation; this chat can be used at once.
    this.hooks = ref({ stopped: false });
    this.busy = false;
    this.waiting = undefined;
    this.items = [];
    this.messages = ref([]);
    this.oa = ref([]);
    this.stash = ref(new Stash());
    this.spent = 0;
    this.limit = 0;
    this.trusted = false;
    this.seen = "";
    this.flowId = flowId;
    this.flows.aiMarks = new Set();
  }

  /** Chooses the AI for this chat (and the next ones, until the app quits): a chat with another AI starts afresh. */
  choose(id: string): void {
    if (id === this.engine) return;
    if (this.items.length > 0 || this.busy) this.reset();
    this.engine = id;
  }

  /** Starts a chat about the open flow with a first message (from New Flow with AI, or Fix with AI). */
  start(text: string, profileId?: string): void {
    this.open = true;
    this.reset();
    if (profileId !== undefined) this.profileId = profileId;
    void this.send(text);
  }

  private push(item: ChatItem): ChatItem {
    this.items = [...this.items, item];
    return this.items[this.items.length - 1];
  }

  private patch(id: string, change: (item: ChatItem) => void): void {
    const hit = this.items.find((i) => i.id === id);
    if (hit) change(hit);
  }

  private async settings(): Promise<AppSettings | undefined> {
    try {
      return await this.flows.api.getSettings();
    } catch (e) {
      this.push({ kind: "error", id: newID(), text: errorText(e) });
      return undefined;
    }
  }

  /** Sends what is in the box, or `text` (Go On, Keep Going, a chat started elsewhere), leaving the box alone then. */
  async send(text?: string): Promise<void> {
    const said = (text ?? this.input).trim();
    if (said === "" || this.busy || !this.flows.draft) return;
    if (text === undefined) this.input = "";
    this.attach();
    this.push({ kind: "user", id: newID(), text: said });
    this.busy = true;
    const hooks = this.hooks;
    hooks.stopped = false;
    this.turn = newID();
    try {
      const s = await this.settings();
      // The chat was started afresh or stopped while the settings were read: this message goes no further.
      if (!s || hooks !== this.hooks || hooks.stopped) return;
      const engine = flowMakerChoice(s, this.engine);
      if (engine !== "claude") {
        const conn = s.ai_connections.find((c) => c.id === engine);
        if (!conn) return;
        this.conn = conn;
        this.aiName = conn.name.trim() || providerShortName(conn.provider);
        if (this.limit === 0) this.limit = s.ai_budget;
        this.model = conn.model;
        this.askFirst = s.ai_ask_first;
        this.oa.push({ role: "user", content: this.withContext(said) });
        await this.loopOpenAI(s, conn, hooks, this.oa);
        return;
      }
      this.conn = undefined;
      this.aiName = "Claude";
      if (s.claude_api_key.trim() === "") {
        this.push({ kind: "error", id: newID(), text: "Add your Claude API key in Settings → AI first, or choose another AI above. The key stays on this computer and is used only for your own requests.", action: "settings" });
        return;
      }
      if (this.limit === 0) this.limit = s.ai_budget;
      this.model = s.ai_model;
      this.askFirst = s.ai_ask_first;
      this.messages.push({ role: "user", content: this.withContext(said) });
      await this.loop(s, hooks, this.messages);
    } finally {
      // Unless the chat was started afresh meanwhile (that one is not busy with this reply).
      if (this.hooks === hooks) {
        this.busy = false;
        hooks.stream = undefined;
        this.endWaiting("");
      }
    }
  }

  /** The person's words, with the flow as it is now when Claude hasn't seen it like that (a new chat, or changed by
   *  hand since). */
  private withContext(said: string): string {
    const d = this.flows.draft;
    if (!d) return said;
    const now = jsonText(flowForAI(d, this.stash));
    if (now === this.seen) return said;
    const first = this.seen === "";
    this.seen = now;
    const browser = this.profileId ? this.flows.app?.profiles.find((p) => p.id === this.profileId)?.name : undefined;
    const lines = [
      first ? "The flow open in the editor:" : "The person changed the flow since you last saw it. It is now:",
      now,
      ...(first && browser ? [`This chat uses the browser of profile ${browser} (${this.profileId}).`] : []),
      "",
      said,
    ];
    return lines.join("\n");
  }

  /** Stops what Claude is doing: the reply coming in, a question it waits on, steps it is trying. */
  stop(): void {
    this.hooks.stopped = true;
    // A question or a may-I card waiting on the person says it was stopped, instead of being left with no outcome.
    const w = this.hooks.waiting;
    if (w) this.patch(w.item, (i) => {
      if ((i.kind === "question" || i.kind === "approval") && i.answer === undefined) i.stopped = true;
    });
    this.hooks.stream?.abort();
    this.endWaiting("(The person stopped you.)");
    for (const t of Object.values(this.trying)) void this.flows.api.aiStop(t.profile, t.run).catch(() => undefined);
  }

  private endWaiting(answer: string): void {
    const w = this.hooks.waiting;
    if (!w) return;
    this.hooks.waiting = undefined;
    this.waiting = undefined;
    w.resolve(answer);
  }

  /** The person's answer to a question Claude asked. */
  answer(item: string, text: string): void {
    if (this.hooks.waiting?.item !== item) return;
    this.patch(item, (i) => {
      if (i.kind === "question") i.answer = text;
    });
    this.endWaiting(text);
  }

  /** The person's answer to "may Claude do this?". */
  approve(item: string, answer: "yes" | "always" | "no"): void {
    if (this.hooks.waiting?.item !== item) return;
    if (answer === "always") this.trusted = true;
    this.patch(item, (i) => {
      if (i.kind === "approval") i.answer = answer;
    });
    this.endWaiting(answer);
  }

  private ask(h: Hooks, item: ChatItem): Promise<string> {
    if (h.stopped || h !== this.hooks) return Promise.resolve("");
    // Above the row of the tool that asks, so the question comes before what it is about.
    const last = this.items[this.items.length - 1];
    if (item.kind === "approval" && last?.kind === "tool" && last.state === "running") this.items = [...this.items.slice(0, -1), item, last];
    else this.push(item);
    return new Promise((resolve) => {
      h.waiting = { item: item.id, resolve };
      this.waiting = { item: item.id };
    });
  }

  /** Spend more in this chat after it reached its limit. */
  keepGoing(): void {
    this.limit = this.spent + Math.max(1, this.limit);
    void this.send("Go on.");
  }

  // MARK: Talking to Claude

  /** Claude's reply and the tools it asks for, round after round. `messages`: this chat's conversation (a new chat
   *  has another). */
  private async loop(s: AppSettings, h: Hooks, messages: BetaMessageParam[]): Promise<void> {
    // Only the stand-in core for screen reviews (mock.ts) names another address, a test server.
    const baseURL = (this.flows.api.backend as { aiBaseURL?: string }).aiBaseURL;
    const cat = this.flows.catalog;
    const system = systemPrompt(cat);
    const tools = TOOLS.map((t) => ({ ...t, eager_input_streaming: true }));
    let plain = false; // after a 400 about the extras, asked without them
    for (let round = 0; ; round++) {
      if (h.stopped) return;
      if (this.limit > 0 && this.spent >= this.limit) {
        this.push({ kind: "error", id: newID(), text: `This chat has spent ${dollars(this.spent)}, its limit (Settings → AI). Keep Going lets it spend as much again.`, action: "budget" });
        return;
      }
      if (round >= MAX_ROUNDS) {
        this.push({ kind: "error", id: newID(), text: `${this.aiName} has done a lot of work in this reply and stopped to check in. Say “go on” to let it continue.`, action: "retry" });
        return;
      }
      // Claude Haiku 5.5 has neither server-side fallbacks nor progress notes between tools.
      const extras = !plain && s.ai_model !== "claude-haiku-5-5";
      // A long chat leaves out older pictures of pages, so it stays within a request's size and picture limits. That
      // changes what came before the thinking in later turns: from then on such thinking is dropped, not refused.
      if (trimPictures(messages) > 0) h.trimmed = true;
      const betas = [...(extras ? BETAS : []), ...(h.trimmed === true ? [BINDING_BETA] : [])];
      const binding = h.trimmed === true ? { block_binding: { prefix_mismatch_behavior: "drop_block" as const } } : {};
      const body = {
        model: s.ai_model,
        max_tokens: MAX_TOKENS,
        system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }],
        tools,
        messages,
        thinking: extras ? { type: "adaptive" as const, display: "updates" as const, ...binding } : { type: "adaptive" as const, ...binding },
        output_config: { effort: s.ai_effort as "low" | "medium" | "high" | "xhigh" | "max" },
        cache_control: { type: "ephemeral" as const },
        ...(extras ? { fallbacks: "default" as const } : {}),
        ...(betas.length > 0 ? { betas } : {}),
      };
      let msg: BetaMessage;
      const made: string[] = []; // the chat rows this request's words and notes are shown in
      try {
        msg = await this.stream(s.claude_api_key, baseURL, body as unknown as JSONObject, betas, h, made);
      } catch (e) {
        if (h.stopped || (isCoreClaudeError(e) && e.aborted)) return;
        if (isCoreClaudeError(e) && e.status === 400 && !plain) {
          plain = true; // an account or model without the beta extras: once more, plain
          round--;
          continue;
        }
        this.push({ kind: "error", id: newID(), text: claudeError(e), action: claudeErrorInSettings(e) ? "settings" : "retry" });
        return;
      }
      this.spent += costOfReply(msg.model || s.ai_model, msg.usage);
      const content = historyTurn(msg.stop_reason, msg.content);
      if (content === undefined) {
        // A refusal: its partial words and thinking are thrown away, in the conversation and in the chat, for a note.
        this.items = this.items.filter((i) => !made.includes(i.id));
        this.push({ kind: "refused", id: newID(), text: "Claude won't help with this request. Try describing the task differently, or ask for something else." });
        return;
      }
      messages.push({ role: "assistant", content });
      const calls = content.filter((b): b is Extract<BetaContentBlockParam, { type: "tool_use" }> => b.type === "tool_use");
      if (msg.stop_reason === "pause_turn") continue;
      if (calls.length === 0) {
        if (msg.stop_reason === "max_tokens") {
          messages.push({ role: "user", content: "Your reply was cut off. Go on, in smaller pieces (fewer steps per edit)." });
          continue;
        }
        return;
      }
      const results: BetaToolResultBlockParam[] = [];
      for (const call of calls) {
        if (h.stopped) {
          results.push({ type: "tool_result", tool_use_id: call.id, content: "Not done: the person stopped you.", is_error: true });
          continue;
        }
        // A reply cut off by the token limit may end in a tool call whose input is incomplete: it isn't run.
        if (msg.stop_reason === "max_tokens" && call === calls[calls.length - 1]) {
          results.push({ type: "tool_result", tool_use_id: call.id, content: "Your reply was cut off before this call was complete, so it wasn't run. Send it again, smaller.", is_error: true });
          continue;
        }
        results.push(await this.runTool(h, call.id, call.name, call.input));
      }
      messages.push({ role: "user", content: results });
      if (h.stopped) return;
    }
  }

  /** The same work with an AI that speaks like OpenAI, through the core's ai_chat (no streaming: its words show when
   *  each answer is complete). Tools are the same; pictures go only to an online AI that reads them. */
  private async loopOpenAI(s: AppSettings, conn: AiConnection, h: Hooks, messages: OAMessage[]): Promise<void> {
    const local = isLocalConnection(conn);
    const name = this.aiName;
    const system = systemPrompt(this.flows.catalog) + (local ? LOCAL_GUIDE : "");
    const tools = TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: openSchema(t.input_schema) } })) as unknown as JSONValue[];
    // Ollama and LM Studio answer without thinking first: a small model thinks for minutes and still makes more
    // mistakes (Masq's trial: a Google search flow in 104 s without thinking; with it, 106 s for the first answer alone).
    const thinkOff = conn.provider === "ollama" || conn.provider === "lmstudio";
    const effort = thinkOff ? "none" : s.ai_effort === "low" ? "low" : s.ai_effort === "medium" ? "medium" : "high";
    let sendEffort = true;
    let retries = 0; // a server error (a small model's tool call that its server couldn't read): asked again, twice at most
    const pictures = conn.vision && !local;
    if (local && messages.length === 1) {
      this.push({ kind: "note", id: newID(), text: `${name} runs on this computer: it reads the flow maker's instructions first, which can take a minute or two. It is slower than Claude and makes more mistakes, so check what it builds.` });
    }
    for (let round = 0; ; round++) {
      if (h.stopped) return;
      if (this.limit > 0 && this.spent >= this.limit) {
        this.push({ kind: "error", id: newID(), text: `This chat has spent ${dollars(this.spent)}, its limit (Settings → AI). Keep Going lets it spend as much again.`, action: "budget" });
        return;
      }
      if (round >= MAX_ROUNDS) {
        this.push({ kind: "error", id: newID(), text: `${name} has done a lot of work in this reply and stopped to check in. Say “go on” to let it continue.`, action: "retry" });
        return;
      }
      shrinkOld(messages, local ? OA_ROOM_LOCAL : OA_ROOM_ONLINE);
      const body: JSONObject = {
        messages: [{ role: "system", content: system }, ...(messages as unknown as JSONValue[])],
        tools,
        max_tokens: OA_MAX_TOKENS,
        ...(sendEffort ? { reasoning_effort: effort } : {}),
      };
      let data: JSONObject;
      try {
        // Stop ends the wait at once (the AI may finish its answer on its own; it is thrown away).
        data = await new Promise<JSONObject>((resolve, reject) => {
          h.stream = { abort: () => reject(new Error("Stopped.")) };
          this.flows.api.aiChat(conn.id, body).then(resolve, reject);
        });
      } catch (e) {
        if (h.stopped || h !== this.hooks) return;
        const said = errorText(e);
        if (sendEffort && /reasoning/i.test(said)) {
          sendEffort = false; // a server that doesn't take reasoning_effort: once more without it
          round--;
          continue;
        }
        if (/\(5\d\d\)/.test(said) && retries < 2) {
          retries++;
          round--;
          continue;
        }
        this.push({ kind: "error", id: newID(), text: said, action: /Settings → AI/.test(said) ? "settings" : "retry" });
        return;
      }
      h.stream = undefined;
      retries = 0;
      if (h.stopped || h !== this.hooks) return;
      const usage = isJSONObject(data.usage) ? data.usage : {};
      const tin = Number(usage.prompt_tokens ?? 0), tout = Number(usage.completion_tokens ?? 0);
      this.spent += (tin * (conn.price_in || 0) + tout * (conn.price_out || 0)) / 1_000_000;
      const choice = (Array.isArray(data.choices) && isJSONObject(data.choices[0]) ? data.choices[0] : {}) as JSONObject;
      const msg = (isJSONObject(choice.message) ? choice.message : {}) as JSONObject;
      const said = textOf(msg.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (said !== "") this.push({ kind: "text", id: newID(), text: said });
      const calls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : [])
        .filter((c): c is JSONObject => isJSONObject(c) && isJSONObject(c.function))
        .map((c) => {
          const f = c.function as JSONObject;
          const args = f.arguments;
          return { id: textOf(c.id) || newID(), type: "function" as const, function: { name: textOf(f.name), arguments: typeof args === "string" ? args : jsonText(args ?? {}) } };
        });
      messages.push({ role: "assistant", content: textOf(msg.content ?? ""), ...(calls.length > 0 ? { tool_calls: calls } : {}) });
      if (calls.length === 0) {
        if (choice.finish_reason === "length") {
          messages.push({ role: "user", content: "Your reply was cut off. Go on, in smaller pieces (fewer steps per edit)." });
          continue;
        }
        return;
      }
      const seen: { media_type: string; data: string }[] = [];
      for (const call of calls) {
        if (h.stopped) {
          messages.push({ role: "tool", tool_call_id: call.id, content: "Not done: the person stopped you." });
          continue;
        }
        let input: unknown;
        try {
          input = JSON.parse(call.function.arguments || "{}");
        } catch {
          messages.push({ role: "tool", tool_call_id: call.id, content: `Error: the arguments of ${call.function.name} weren't JSON. Send the call again.` });
          continue;
        }
        const r = await this.runTool(h, call.id, call.function.name, input);
        const { text, pictures: pics } = flatResult(r.content);
        const left = pics.length > 0 && !pictures ? "\n(A picture of the page was left out: use the elements and text above.)" : "";
        messages.push({ role: "tool", tool_call_id: call.id, content: (r.is_error === true ? "Error: " : "") + text + left });
        if (pictures) seen.push(...pics);
      }
      if (seen.length > 0) {
        messages.push({ role: "user", content: [{ type: "text", text: "The pictures from the tools above:" }, ...seen.map((p) => ({ type: "image_url", image_url: { url: `data:${p.media_type};base64,${p.data}` } }))] });
      }
      if (h.stopped) return;
    }
  }

  /** One request, its text and progress notes shown as they come. */
  private async stream(apiKey: string, baseURL: string | undefined, body: JSONObject, betas: string[], h: Hooks, made: string[]): Promise<BetaMessage> {
    const ctl = new AbortController();
    h.stream = { abort: () => ctl.abort() };
    const live: Record<number, string> = {};
    const onEvent = (ev: JSONObject) => {
      if (ev.type === "content_block_start" && typeof ev.index === "number" && ev.content_block && typeof ev.content_block === "object") {
        const blk = ev.content_block as JSONObject;
        if (blk.type === "text") live[ev.index] = this.push({ kind: "text", id: newID(), text: "", live: true }).id;
        else if (blk.type === "thinking") live[ev.index] = this.push({ kind: "note", id: newID(), text: "" }).id;
        if (live[ev.index] !== undefined) made.push(live[ev.index]);
      } else if (ev.type === "content_block_delta" && typeof ev.index === "number" && ev.delta && typeof ev.delta === "object") {
        const id = live[ev.index];
        if (id === undefined) return;
        const d = ev.delta as JSONObject;
        if (d.type === "text_delta" || d.type === "thinking_delta") {
          const add = d.type === "text_delta" ? (typeof d.text === "string" ? d.text : "") : (typeof d.thinking === "string" ? d.thinking : "");
          this.patch(id, (i) => {
            if (i.kind === "text" || i.kind === "note") i.text += add;
          });
        }
      } else if (ev.type === "content_block_stop" && typeof ev.index === "number") {
        const id = live[ev.index];
        if (id === undefined) return;
        this.patch(id, (i) => {
          if (i.kind === "text") i.live = false;
        });
        // A thinking block with nothing shown (no progress note) leaves no line.
        const hit = this.items.find((i) => i.id === id);
        if (hit && (hit.kind === "note" || hit.kind === "text") && hit.text.trim() === "") this.items = this.items.filter((i) => i.id !== id);
      }
    };
    try {
      return baseURL
        ? await streamClaudeViaFetch(baseURL, apiKey, body, betas, onEvent, ctl.signal)
        : await streamClaudeViaCore(this.flows.api, body, betas, onEvent, ctl.signal);
    } finally {
      for (const i of this.items) if (i.kind === "text" && i.live) i.live = false;
      this.items = this.items.filter((i) => !((i.kind === "note" || i.kind === "text") && i.text.trim() === ""));
    }
  }

  // MARK: Tools

  private async runTool(h: Hooks, id: string, name: string, input: unknown): Promise<BetaToolResultBlockParam> {
    const args: JSONObject = isJSONObject(input) ? (input as JSONObject) : {};
    const item = this.push({ kind: "tool", id: newID(), label: this.toolLabel(name, args), state: "running" });
    const done = (state: "ok" | "error", detail?: string) => this.patch(item.id, (i) => {
      if (i.kind === "tool") {
        i.state = state;
        i.detail = detail;
      }
    });
    try {
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) throw new EditError(`There is no tool ${name}.`);
      for (const key of tool.input_schema.required ?? []) {
        if (args[key] === undefined) throw new EditError(`${name} needs "${key}". The input may have been cut off; send it again.`);
      }
      const out = await this.tool(h, name, args, item.id);
      done(out.error === true || out.failed === true ? "error" : "ok", out.detail);
      return { type: "tool_result", tool_use_id: id, content: out.content, ...(out.error === true ? { is_error: true } : {}) };
    } catch (e) {
      const said = e instanceof EditError ? e.message : errorText(e);
      done("error", said);
      return { type: "tool_result", tool_use_id: id, content: said, is_error: true };
    }
  }

  private toolLabel(name: string, a: JSONObject): string {
    const flow = typeof a.flow_id === "string" ? ` in ${this.nameOf(a.flow_id)}` : "";
    switch (name) {
      case "get_flow": return `Read the flow${flow}`;
      case "edit_flow": return `${textOf(a.summary) || "Changed the flow"}${flow}`;
      case "check_flow": return `Checked the flow${flow}`;
      case "list_flows": return "Looked at your flows";
      case "read_flow": return `Read ${this.nameOf(textOf(a.flow_id))}`;
      case "create_subflow": return `Made the sub-flow ${textOf(a.name)}`;
      case "list_browsers": return "Looked at your profiles";
      case "open_browser": return `Open ${this.profileName(textOf(a.profile_id))}`;
      case "look_at_page": return "Looked at the page";
      case "test_element": return `Looked for ${this.targetLabel(a.target)}`;
      case "run_steps": return Array.isArray(a.step_ids) && a.step_ids.length > 0 ? `Tried ${a.step_ids.length === 1 ? "a step" : `${a.step_ids.length} steps`}${flow}` : `Tried the whole flow${flow}`;
      case "list_runs": return "Looked at past runs";
      case "read_run": return "Read a run";
      case "ask_user": return "Asked you";
      default: return name;
    }
  }

  private targetLabel(t: JSONValue | undefined): string {
    if (typeof t === "string") return t;
    if (isJSONObject(t) && typeof t.name === "string" && t.name !== "") return t.name;
    return "an element";
  }

  private nameOf(flowId: string): string {
    const pending = this.flows.pendingFlows.find((f) => f.id === flowId);
    if (pending) return pending.name;
    if (flowId === this.flows.draft?.id) return this.flows.draft.name;
    return this.flows.flows.find((f) => f.id === flowId)?.name ?? "another flow";
  }

  private profileName(id: string): string {
    return this.flows.app?.profiles.find((p) => p.id === id)?.name ?? "a profile";
  }

  /** The flow a tool works on: the draft, a sub-flow made in this chat (or a copy of a saved flow already changed),
   *  or a saved flow. */
  private flowFor(id: JSONValue | undefined): Flow {
    const d = this.flows.draft;
    if (!d) throw new EditError("No flow is open in the editor any more.");
    if (id === undefined || id === null || id === "" || id === d.id) return d;
    const key = textOf(id);
    const pending = this.flows.pendingFlows.find((f) => f.id === key);
    if (pending) return pending;
    const saved = this.flows.flows.find((f) => f.id === key);
    if (!saved) throw new EditError(`There is no flow "${key}". list_flows shows them.`);
    return saved;
  }

  private outlineOf(f: Flow): string {
    return f.steps.length === 0 ? "(no steps yet)" : outline(f.steps, this.flows.catalog, (id) => this.nameOf(id));
  }

  private profileFor(a: JSONObject): string {
    const id = typeof a.profile_id === "string" && a.profile_id !== "" ? a.profile_id : this.profileId;
    const app = this.flows.app;
    if (!id) throw new EditError("No browser is chosen for this chat. Use list_browsers, then open_browser.");
    const p = app?.profiles.find((x) => x.id === id);
    if (!p) throw new EditError(`There is no profile "${id}". list_browsers shows them.`);
    if (app?.statuses[id]?.status !== "running") throw new EditError(`${p.name}'s browser isn't open. Open it with open_browser.`);
    this.profileId ??= id; // the first profile used becomes the chat's
    return id;
  }

  /** Asks the person before something happens in their browser, unless they said not to ask (Settings → AI) or said
   *  yes to everything in this chat. Returns whether to go on. */
  private async allowed(h: Hooks, title: string, detail: string): Promise<boolean> {
    if (this.trusted || !this.askFirst) return true;
    const answer = await this.ask(h, { kind: "approval", id: newID(), title, detail });
    return answer === "yes" || answer === "always";
  }

  /** What a tool tells Claude when the person pressed Stop while it waited on them (not a no). */
  private static readonly STOPPED: ToolOut = { content: "Not done: the person stopped you.", error: true, detail: "Stopped" };

  private async tool(h: Hooks, name: string, a: JSONObject, itemId: string): Promise<ToolOut> {
    const cat = this.flows.catalog;
    switch (name) {
      case "get_flow": {
        const f = this.flowFor(a.flow_id);
        const view = jsonText(flowForAI(f, this.stash));
        if (f === this.flows.draft) this.seen = view;
        return { content: view };
      }

      case "edit_flow": {
        const f = this.flowFor(a.flow_id);
        const r = applyEdits(f, a.ops, cat, this.stash);
        const summary = textOf(a.summary) || "Changed the flow";
        const marks = [...r.added, ...r.changed];
        if (f === this.flows.draft) {
          this.flows.aiApply(r.flow, this.turn, marks);
          this.seen = jsonText(flowForAI(r.flow, this.stash));
        } else {
          this.flows.setPending(r.flow);
        }
        this.push({ kind: "change", id: newID(), flowId: r.flow.id, flowName: r.flow.name, summary, added: r.added.length, changed: r.changed.length, removed: r.removed.length, marks });
        const problems = formProblems(r.flow, cat);
        const lines = [
          `Done. Added ${r.added.length}, changed ${r.changed.length}, removed ${r.removed.length}.`,
          ...(r.added.length > 0 ? [`New step ids: ${r.added.join(", ")}`] : []),
          ...r.warnings,
          ...(problems.length > 0 ? ["Problems:", ...problems.map((p) => `- ${p.step}: ${p.message}`)] : []),
          "The flow now:",
          this.outlineOf(r.flow),
        ];
        return { content: lines.join("\n") };
      }

      case "check_flow": {
        const f = this.flowFor(a.flow_id);
        const mine = [...formProblems(f, cat), ...emptySecrets(f)].map((p) => ({ step: p.step, message: p.message }));
        const extra = this.flows.pendingFlows.filter((p) => p.id !== f.id);
        let core: { step?: string | null; message: string }[] = [];
        try {
          core = await this.flows.api.checkFlow(f, f === this.flows.draft ? extra : [...extra, ...(this.flows.draft ? [this.flows.draft] : [])]);
        } catch (e) {
          core = [{ message: errorText(e) }];
        }
        const all = [...mine, ...core.filter((c) => !mine.some((m) => m.message === c.message))];
        if (f === this.flows.draft) this.flows.problems = core.map((c) => ({ step: c.step, message: c.message }));
        if (all.length === 0) return { content: "No problems found.", detail: "No problems" };
        return { content: all.map((p) => `- ${p.step ?? "flow"}: ${p.message}`).join("\n"), detail: `${all.length} to fix` };
      }

      case "list_flows": {
        const d = this.flows.draft;
        const pending = this.flows.pendingFlows;
        const list = [
          ...pending.map((f) => ({ ...this.flowCard(f), unsaved: this.flows.flows.some((x) => x.id === f.id) ? "changed in this chat" : "new in this chat" })),
          ...this.flows.flows.filter((f) => f.id !== d?.id && !pending.some((p) => p.id === f.id)).map((f) => this.flowCard(f)),
        ];
        return { content: list.length === 0 ? "There are no other flows." : jsonText(list) };
      }

      case "read_flow": {
        const f = this.flowFor(a.flow_id);
        return { content: jsonText(flowForAI(f, this.stash)) };
      }

      case "create_subflow": {
        const name = textOf(a.name).trim();
        if (name === "") throw new EditError("A sub-flow needs a name.");
        if ([...this.flows.flows, ...this.flows.pendingFlows].some((f) => f.name === name)) throw new EditError(`A flow called “${name}” already exists. Pick another name, or use it.`);
        const blank: Flow = { id: crypto.randomUUID(), name, vars: [], inputs: [], outputs: [], settings: { pace: "normal" }, steps: [] };
        const ops: JSONValue[] = [{ op: "flow", ...(a.description !== undefined ? { description: a.description } : {}), ...(a.vars !== undefined ? { vars: a.vars } : {}), ...(a.inputs !== undefined ? { inputs: a.inputs } : {}), ...(a.outputs !== undefined ? { outputs: a.outputs } : {}) }];
        if (Array.isArray(a.steps) && a.steps.length > 0) ops.push({ op: "replace_all", steps: a.steps });
        const r = applyEdits(blank, ops, cat, this.stash);
        this.flows.setPending(r.flow);
        this.push({ kind: "change", id: newID(), flowId: r.flow.id, flowName: r.flow.name, summary: "New sub-flow", added: r.added.length, changed: 0, removed: 0, marks: [] });
        return { content: [`Made “${name}”, id ${r.flow.id}. It is saved when the person saves the open flow.`, ...r.warnings, "Its steps:", this.outlineOf(r.flow)].join("\n") };
      }

      case "list_browsers": {
        const app = this.flows.app;
        const list = (app?.profiles ?? []).map((p) => ({
          id: p.id, name: p.name, browser: p.engine, open: app?.statuses[p.id]?.status === "running",
          ...(p.id === this.profileId ? { used_in_this_chat: true } : {}),
        }));
        return { content: list.length === 0 ? "There are no profiles. The person has to make one first (Profiles → New Profile)." : jsonText(list) };
      }

      case "open_browser": {
        const id = textOf(a.profile_id);
        const app = this.flows.app;
        const p = app?.profiles.find((x) => x.id === id);
        if (!app || !p) throw new EditError(`There is no profile "${id}".`);
        if (app.statuses[id]?.status === "running") {
          this.profileId = id;
          return { content: `${p.name}'s browser is already open; this chat uses it now.` };
        }
        if (!(await this.allowed(h, `Open ${p.name}?`, `${this.aiName} wants to open this profile's browser to look at the page and try steps there.`))) {
          if (h.stopped) return AiModel.STOPPED;
          return { content: "The person said no. Ask which profile to use, or go on without a browser.", error: true, detail: "Not allowed" };
        }
        await app.launch([id]);
        const state = (): string | undefined => app.statuses[id]?.status;
        for (let i = 0; i < 240 && !h.stopped; i++) {
          const st = state();
          if (st === "running") break;
          if (i > 6 && (st === "stopped" || st === "error" || st === undefined)) break;
          await new Promise((r) => setTimeout(r, 500));
        }
        if (state() !== "running") throw new EditError(`${p.name}'s browser didn't open${app.statuses[id]?.error ? `: ${app.statuses[id]?.error}` : "."}`);
        this.profileId = id;
        return { content: `${p.name}'s browser is open; this chat uses it now.` };
      }

      case "look_at_page": {
        const pid = this.profileFor(a);
        const look = await this.flows.api.aiLook(pid, a.picture !== false);
        const content: BetaToolResultBlockParam["content"] = [{ type: "text", text: lookText(look) }];
        if (look.shot) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: look.shot } });
        return { content, detail: look.title || look.url };
      }

      case "test_element": {
        const pid = this.profileFor(a);
        // A target copied from a step may hold a picture's marker: the runner gets the picture.
        const got = await this.flows.api.testElement(pid, this.stash.restore(a.target as JSONValue));
        const { shot: _shot, ...rest } = got as unknown as JSONObject;
        return { content: jsonText(rest), detail: got.found ? `Found${got.matches && got.matches > 1 ? ` ${got.matches}` : ""}` : "Not found", failed: !got.found };
      }

      case "run_steps":
        return this.runSteps(h, a, itemId);

      case "list_runs": {
        const f = this.flowFor(a.flow_id);
        const runs = await this.flows.api.listRuns(f.id);
        const list = runs.slice(0, 15).map((r) => ({ id: r.id, started: r.started_at, how: r.trigger, status: r.status, profiles: r.items.map((i) => ({ profile: i.profile_name, status: i.status, ...(i.error ? { error: i.error } : {}) })) }));
        return { content: list.length === 0 ? "This flow hasn't run yet." : jsonText(list) };
      }

      case "read_run": {
        const run = await this.flows.api.getRun(textOf(a.run_id));
        const items = run.items.map((i) => ({
          profile: i.profile_name, status: i.status, steps_run: i.steps_run,
          ...(i.error ? { error: i.error as unknown as JSONValue } : {}),
          ...(i.step ? { at_step: i.step } : {}),
          ...(i.outputs ? { outputs: i.outputs } : {}),
          log: i.log.slice(-80).map((l) => `${l.level} ${l.step ? `[${l.step}] ` : ""}${l.message}`),
        }));
        return { content: jsonText({ id: run.id, status: run.status, profiles: items } as unknown as JSONValue) };
      }

      case "ask_user": {
        const options = Array.isArray(a.options) ? a.options.map(textOf).filter((o) => o !== "").slice(0, 6) : [];
        const answer = await this.ask(h, { kind: "question", id: newID(), question: textOf(a.question), options });
        if (h.stopped) return { content: "The person stopped you before answering.", error: true };
        return { content: answer === "" ? "(No answer.)" : answer };
      }
    }
    throw new EditError(`There is no tool ${name}.`);
  }

  private flowCard(f: Flow): JSONObject {
    const o: JSONObject = { id: f.id, name: f.name, steps: walk(f.steps).length, inputs: f.inputs, outputs: f.outputs };
    if (f.description) o.description = f.description;
    if (f.kind) o.kind = f.kind;
    return o;
  }

  // MARK: Trying steps

  private async runSteps(h: Hooks, a: JSONObject, itemId: string): Promise<ToolOut> {
    const f = this.flowFor(a.flow_id);
    const ids = Array.isArray(a.step_ids) ? a.step_ids.map(textOf) : undefined;
    const trial = trialFlow(f, ids);
    const pid = this.profileFor(a);
    const what = ids && ids.length > 0 ? `${ids.length === 1 ? "1 step" : `${ids.length} steps`} of ${f.name}` : `the whole of ${f.name}`;
    if (!(await this.allowed(h, `Try ${what} in ${this.profileName(pid)}?`, `${this.aiName} wants to run these steps in the browser now, from the page it is on. Nothing is saved.`))) {
      if (h.stopped) return AiModel.STOPPED;
      return { content: "The person said no to running these steps. Ask them what to do instead.", error: true, detail: "Not allowed" };
    }
    const vars: JSONObject = isJSONObject(a.vars) ? (this.stash.restore(a.vars) as JSONObject) : {};
    const run = `ai-${crypto.randomUUID().slice(0, 8)}`;
    const t: Trying = { profile: pid, run, flow: f.id, lines: [], vars: {} };
    this.trying[run] = t;
    const extra = [...this.flows.pendingFlows.filter((p) => p.id !== trial.id), ...(this.flows.draft && trial.id !== this.flows.draft.id ? [this.flows.draft] : [])];
    if (f === this.flows.draft) this.flows.showTry(true);
    let result: AiTryResult;
    try {
      result = await this.flows.api.aiTry(pid, run, cloneJSON(trial), vars, extra);
    } finally {
      delete this.trying[run];
      if (f === this.flows.draft) this.flows.showTry(false);
      this.patch(itemId, (i) => {
        if (i.kind === "tool" && i.state === "waiting") i.state = "running";
      });
    }
    const ok = result.status === "ok";
    const report: JSONObject = { status: result.status };
    if (result.error) report.error = result.error as unknown as JSONValue;
    if (result.steps_run !== undefined) report.steps_run = result.steps_run;
    if (result.outputs && Object.keys(result.outputs).length > 0) report.outputs = result.outputs;
    if (Object.keys(t.vars).length > 0) report.variables_set = t.vars;
    report.log = t.lines.slice(-80);
    const content: Exclude<BetaToolResultBlockParam["content"], string | undefined> = [{ type: "text", text: jsonText(report) }];
    if (a.look_after !== false) {
      try {
        const look = await this.flows.api.aiLook(pid, true);
        content.push({ type: "text", text: `The page after:\n${lookText({ ...look, items: look.items.slice(0, 50), text: look.text.slice(0, 3000) })}` });
        if (look.shot) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: look.shot } });
      } catch (e) {
        content.push({ type: "text", text: `Couldn't look at the page after: ${errorText(e)}` });
      }
    }
    const detail = ok ? "Worked" : result.status === "stopped" ? "Stopped" : `Failed${result.error?.message ? `: ${result.error.message}` : ""}`;
    return { content, detail, failed: !ok };
  }

  /** A flow event from the runner: a try's log, variables and pauses (and its steps' marks in the editor). */
  event(e: FlowEvent): void {
    const t = this.trying[e.run];
    if (!t || t.profile !== e.profile) return;
    const ev = e.event;
    switch (ev.t) {
      case "step_start":
        if (ev.step !== undefined && t.flow === this.flows.draft?.id) this.flows.tryState(ev.step, "running");
        break;
      case "step_end":
        if (ev.step !== undefined && t.flow === this.flows.draft?.id && ev.status !== "stopped") {
          this.flows.tryState(ev.step, ev.status === "ok" ? "ok" : ev.status === "retry" ? "retry" : "failed");
        }
        if (ev.status !== "ok" && ev.status !== "stopped") t.lines.push(`${ev.status === "retry" ? "retry" : "error"} [${ev.step ?? ""}] ${ev.error ?? "The step failed."}`);
        break;
      case "log":
        t.lines.push(`${ev.level ?? "info"} ${ev.step ? `[${ev.step}] ` : ""}${ev.message ?? ""}`);
        break;
      case "vars":
        for (const [k, v] of Object.entries(ev.changed ?? {})) t.vars[k] = textOf(v).slice(0, 300);
        break;
      case "paused": {
        const why = ev.reason === "challenge" ? "A bot check is showing in the browser. Deal with it there, then press Resume." : ev.message ? `Paused: ${ev.message}. Press Resume to go on.` : "Paused. Press Resume to go on.";
        t.paused = why;
        t.lines.push(`paused ${why}`);
        const item = [...this.items].reverse().find((i) => i.kind === "tool" && i.state === "running");
        if (item) this.patch(item.id, (i) => {
          if (i.kind === "tool") {
            i.state = "waiting";
            i.detail = why;
          }
        });
        break;
      }
      case "resumed": {
        t.paused = undefined;
        const item = this.items.find((i) => i.kind === "tool" && i.state === "waiting");
        if (item) this.patch(item.id, (i) => {
          if (i.kind === "tool") {
            i.state = "running";
            i.detail = undefined;
          }
        });
        break;
      }
    }
  }

  /** A try paused for the person (a bot check, a pause step): goes on. */
  resume(): void {
    for (const t of Object.values(this.trying)) if (t.paused) void this.flows.control("resume", t.run, t.profile);
  }

  get paused(): boolean {
    return Object.values(this.trying).some((t) => t.paused !== undefined);
  }

  /** Names for the model picker and the cost line. */
  get modelName(): string {
    if (this.conn) return `${this.aiName} (${this.model})`;
    return aiModels.find((m) => m.id === this.model)?.name ?? this.model;
  }
}
