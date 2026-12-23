// The AIs besides Claude that Settings → AI can add (docs/dev/signup-engine.md §1, §7): each provider's address and
// API style, a new connection, what makes one unusable, and the jobs and backup order that point at connections.
// runner/llm.py PRESETS keeps the same addresses. No screens and no requests in here.
import type { AiConnection, AiJobs, AiProvider, AppSettings, OllamaState } from "./models.ts";

export interface AiProviderInfo {
  id: AiProvider;
  name: string;
  base_url: string;
  style: "openai" | "anthropic";
  /** A key is needed to use it. */
  needs_key: boolean;
  /** It runs on this computer. */
  local: boolean;
  /** Where the person makes a key, shown as a hint. */
  key_place: string;
}

/** In the order the Add menu lists them. */
export const aiProviders: AiProviderInfo[] = [
  { id: "openai", name: "OpenAI (ChatGPT)", base_url: "https://api.openai.com/v1", style: "openai", needs_key: true, local: false, key_place: "platform.openai.com under API keys" },
  { id: "gemini", name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", style: "openai", needs_key: true, local: false, key_place: "aistudio.google.com under Get API key" },
  { id: "xai", name: "xAI Grok", base_url: "https://api.x.ai/v1", style: "openai", needs_key: true, local: false, key_place: "console.x.ai under API Keys" },
  { id: "deepseek", name: "DeepSeek", base_url: "https://api.deepseek.com/v1", style: "openai", needs_key: true, local: false, key_place: "platform.deepseek.com under API keys" },
  { id: "mistral", name: "Mistral", base_url: "https://api.mistral.ai/v1", style: "openai", needs_key: true, local: false, key_place: "console.mistral.ai under API Keys" },
  { id: "groq", name: "Groq", base_url: "https://api.groq.com/openai/v1", style: "openai", needs_key: true, local: false, key_place: "console.groq.com under API Keys" },
  { id: "openrouter", name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", style: "openai", needs_key: true, local: false, key_place: "openrouter.ai under Keys" },
  { id: "ollama", name: "Ollama (this computer)", base_url: "http://localhost:11434/v1", style: "openai", needs_key: false, local: true, key_place: "" },
  { id: "lmstudio", name: "LM Studio (this computer)", base_url: "http://localhost:1234/v1", style: "openai", needs_key: false, local: true, key_place: "" },
  { id: "custom", name: "Custom", base_url: "", style: "openai", needs_key: false, local: false, key_place: "" },
];

export function providerInfo(id: string): AiProviderInfo | undefined {
  return aiProviders.find((p) => p.id === id);
}

/** The shown name a provider's connection starts with: "OpenAI", not "OpenAI (ChatGPT)". */
export function providerShortName(id: string): string {
  const p = providerInfo(id);
  return p ? p.name.replace(/\s*\(.*\)$/, "") : "AI";
}

/** A new id: "c_" and 8 hex digits, not one of `taken`. */
export function newConnectionId(taken: string[], random: () => number = Math.random): string {
  for (;;) {
    const id = "c_" + Array.from({ length: 8 }, () => Math.floor(random() * 16).toString(16)).join("");
    if (!taken.includes(id)) return id;
  }
}

/** A connection to a provider, with its address filled in and a name not already used. */
export function newConnection(provider: AiProvider, existing: AiConnection[], random: () => number = Math.random): AiConnection {
  const p = providerInfo(provider) ?? aiProviders[aiProviders.length - 1];
  const base = providerShortName(p.id);
  let name = base;
  for (let n = 2; existing.some((c) => c.name === name); n++) name = `${base} ${n}`;
  return {
    id: newConnectionId(existing.map((c) => c.id), random), provider: p.id, name, base_url: p.base_url, style: p.style, key: "", model: "", headers: {},
    price_in: 0, price_out: 0, json_mode: "", vision: false, tested_at: "",
  };
}

/** A header name the core takes (RFC 7230 token characters). */
export function headerNameValid(name: string): boolean {
  return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name);
}

/** Extra headers as the person types them, one "Name: value" per line. */
export function headersFromText(text: string): { headers: Record<string, string>; bad: string[] } {
  const headers: Record<string, string> = {};
  const bad: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    const at = line.indexOf(":");
    const name = at < 0 ? line : line.slice(0, at).trim();
    if (at < 0 || !headerNameValid(name)) {
      bad.push(line);
      continue;
    }
    headers[name] = line.slice(at + 1).trim();
  }
  return { headers, bad };
}

export function headersText(headers: Record<string, string>): string {
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\n");
}

/** Why the connection can't be saved as it is, in plain words, or undefined when it can. */
export function connectionProblem(c: AiConnection): string | undefined {
  const p = providerInfo(c.provider);
  if (!p) return "Choose which AI this is.";
  if (c.name.trim() === "") return "Give it a name.";
  if (c.style !== "openai" && c.style !== "anthropic") return "Choose how it is spoken to.";
  if (!/^https?:\/\/[^\s/]+/i.test(c.base_url.trim())) return "Its address starts with https:// (or http:// on this computer).";
  if (p.needs_key && c.key.trim() === "") return `Paste its API key (from ${p.key_place}).`;
  if (c.model.trim() === "") return "Choose a model.";
  const bad = Object.keys(c.headers).find((h) => !headerNameValid(h));
  if (bad !== undefined) return `“${bad}” can't be a header name.`;
  if (!(c.price_in >= 0) || !(c.price_out >= 0)) return "Prices are 0 or more.";
  return undefined;
}

/** What a Test's findings (reads pictures, how it answers in JSON) are about: another model, address or style is
 *  another AI, and they don't hold for it. */
export function testedAs(c: Pick<AiConnection, "base_url" | "style" | "model">): string {
  return [c.base_url.trim(), c.style, c.model.trim()].join("\n");
}

/** Changes a connection; what a Test found goes with a change of the AI it was about. */
export function changeConnection(c: AiConnection, change: (c: AiConnection) => void): void {
  const was = testedAs(c);
  change(c);
  if (testedAs(c) === was) return;
  c.json_mode = "";
  c.vision = false;
  c.tested_at = "";
}

/** The first connection that can't be saved, as "Name: why", or undefined when all can. */
export function connectionsProblem(list: AiConnection[]): string | undefined {
  for (const c of list) {
    const why = connectionProblem(c);
    if (why !== undefined) return `${c.name.trim() || providerShortName(c.provider)}: ${why}`;
  }
  const names = list.map((c) => c.name.trim().toLowerCase());
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) return `Two AIs are called “${list.find((c) => c.name.trim().toLowerCase() === twice)?.name.trim()}”. Give each its own name.`;
  return undefined;
}

/** A choice of AI for a job, or in the backup list. */
export interface AiChoice {
  id: string;
  label: string;
}

/** Claude, then each connection, by name. */
export const chatChoice: AiChoice = { id: "chat", label: "Claude chat (MCP)" };

export function aiChoices(s: Pick<AppSettings, "claude_api_key" | "ai_connections">): AiChoice[] {
  return [
    { id: "claude", label: s.claude_api_key.trim() === "" ? "Claude (no key yet)" : "Claude" },
    ...s.ai_connections.map((c) => ({ id: c.id, label: c.name.trim() || providerShortName(c.provider) })),
  ];
}

/** The id a job uses: "" means Claude, as does an id no connection has any more. `"chat"` (Claude chat via MCP) is
 *  kept only for jobs that support pausing for an MCP answer (`allowChat`). */
export function jobChoice(s: Pick<AppSettings, "ai_connections">, id: string, allowChat = false): string {
  if (allowChat && id === "chat") return "chat";
  return id === "" || id === "claude" || !s.ai_connections.some((c) => c.id === id) ? "claude" : id;
}

/** Takes a connection away, with the jobs and backups that pointed at it (they go back to Claude, or out). */
export function removeConnection(s: AppSettings, id: string): void {
  s.ai_connections = s.ai_connections.filter((c) => c.id !== id);
  for (const job of Object.keys(s.ai_jobs) as (keyof AiJobs)[]) if (s.ai_jobs[job] === id) s.ai_jobs[job] = "";
  s.ai_backup = s.ai_backup.filter((b) => b !== id);
}

/** The backup list with one moved up (-1) or down (+1); out of range changes nothing. */
export function moveBackup(list: string[], index: number, by: -1 | 1): string[] {
  const to = index + by;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const out = [...list];
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

/** What Test found, in a line: "Answers in 1.2 s · JSON · reads pictures". */
export function testSummary(r: { ok: boolean; error?: string | null; json_mode?: string | null; vision?: boolean | null; reply_ms?: number | null }): string {
  if (!r.ok) return r.error?.trim() || "It didn't answer.";
  const parts = [r.reply_ms != null ? `Answers in ${(r.reply_ms / 1000).toFixed(1)} s` : "Answers"];
  parts.push(r.json_mode === "schema" ? "JSON with a schema" : r.json_mode === "object" ? "JSON" : r.json_mode === "text" ? "JSON only when asked in words" : "JSON not tested");
  parts.push(r.vision ? "reads pictures" : "doesn't read pictures");
  return parts.join(" · ");
}

// MARK: Which AI a flow or a step uses

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "0.0.0.0"];

/** It runs on this computer: Ollama, LM Studio, or a Custom AI at a localhost address (runner/llm.py is_local). */
export function isLocalConnection(c: Pick<AiConnection, "provider" | "base_url">): boolean {
  if (providerInfo(c.provider)?.local === true) return true;
  if (c.provider !== "custom") return false;
  try {
    const host = new URL(c.base_url.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return LOCAL_HOSTS.includes(host) || host.startsWith("127.");
  } catch {
    return false;
  }
}

/** The choices for "Which AI": the flow's (or, for a step, "the flow's choice"), any AI on this computer, any online
 *  one, then Claude and each AI with a model, by name. A local choice never falls back to an online AI. */
export function flowAiChoices(
  s: Pick<AppSettings, "claude_api_key" | "ai_connections"> | undefined,
  where: "flow" | "step",
  flowChoice = "",
): AiChoice[] {
  const flowLabel = where === "step" ? flowAiChoices(s, "flow").find((c) => c.id === flowChoice)?.label : undefined;
  const first: AiChoice =
    where === "flow"
      ? { id: "", label: "As in Settings → AI" }
      : { id: "", label: `The flow's choice: ${flowChoice === "" ? "as in Settings → AI" : (flowLabel ?? "an AI that was removed")}` };
  const named: AiChoice[] = s
    ? [
        ...(s.claude_api_key.trim() !== "" ? [{ id: "claude", label: "Claude (online)" }] : []),
        ...s.ai_connections
          .filter((c) => c.model.trim() !== "")
          .map((c) => ({ id: c.id, label: `${c.name.trim() || providerShortName(c.provider)} (${isLocalConnection(c) ? "this computer" : "online"})` })),
      ]
    : [];
  return [first, chatChoice, { id: "local", label: "On this computer (local)" }, { id: "online", label: "Online (API)" }, ...named];
}

/** What a "Which AI" value shows as, also for an AI that was removed or settings not loaded yet. */
export function flowAiLabel(s: Pick<AppSettings, "claude_api_key" | "ai_connections"> | undefined, where: "flow" | "step", value: string, flowChoice = ""): string {
  const hit = flowAiChoices(s, where, flowChoice).find((c) => c.id === value);
  if (hit) return hit.label;
  return s ? "An AI that was removed" : "An AI from Settings → AI";
}

// MARK: The AI flow maker's AI

/** The AIs the flow maker can use: Claude, and each AI that speaks like OpenAI and has a model (it talks to them with
 *  tool calls through the core's ai_chat). */
export function flowMakerChoices(s: Pick<AppSettings, "claude_api_key" | "ai_connections">): AiChoice[] {
  return [
    { id: "claude", label: s.claude_api_key.trim() === "" ? "Claude (no key yet)" : "Claude" },
    ...s.ai_connections
      .filter((c) => c.style === "openai" && c.model.trim() !== "")
      .map((c) => ({ id: c.id, label: `${c.name.trim() || providerShortName(c.provider)} (${isLocalConnection(c) ? "this computer" : "online"})` })),
  ];
}

/** The AI the flow maker uses: the chat's choice, else Settings → AI's, else Claude (also for one that was removed or
 *  can't be used by it any more). */
export function flowMakerChoice(s: Pick<AppSettings, "claude_api_key" | "ai_connections" | "ai_jobs">, chosen?: string): string {
  const ok = flowMakerChoices(s).map((c) => c.id);
  for (const id of [chosen, s.ai_jobs.flow]) if (id && ok.includes(id)) return id;
  return "claude";
}

/** What Settings → AI says about Ollama on this computer, under its On switch. */
export function ollamaSummary(st: OllamaState): string {
  if (st.remote) return "Your Ollama AI is on another computer: turn it on or off there.";
  if (!st.installed) return "Ollama isn't installed on this computer. Get it from ollama.com (or brew install ollama on a Mac).";
  const login = st.how === "brew" ? " Off also stops it starting when you log in; On starts it at login again." : "";
  if (!st.on) return `Off. AIs on Ollama can't answer, and steps that use one fail, until you turn it on.${login}`;
  const loaded = st.loaded ?? [];
  if (loaded.length === 0) return `On, nothing loaded: a model loads with its first question and is freed 5 minutes after its last.${login}`;
  const gb = loaded.reduce((n, m) => n + m.bytes, 0) / 1e9;
  const names = loaded.map((m) => m.name).join(", ");
  return `On: ${names} loaded, using ${gb.toFixed(1)} GB of memory. Ollama frees it 5 minutes after the last question; Off frees it now.${login}`;
}
