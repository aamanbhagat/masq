// Makes a persona pack with Claude: one request, with the person's own API key (Settings → AI), whose answer must
// have the pack's shape (structured outputs). Nothing else is sent: no profile, proxy or history. When Settings → AI
// gives the Persona packs job to another AI, the same request goes through the core's `ai_ask` (with that AI's
// backups) instead: the pack needs nothing of Claude's own (no tools), only an answer in the schema.
import { claudeError, claudeErrorInSettings, costOfReply } from "../kit/aiFlow";
import { isCoreClaudeError, streamClaudeViaCore, streamClaudeViaFetch } from "../kit/claudeStream";
import { aiModels, type AppSettings, type Persona } from "../kit/models";
import type { API } from "../kit/api";
import { aiChoices, jobChoice } from "../kit/aiConnections";
import { errorText } from "../kit/format";
import type { JSONObject } from "../kit/json";
import { answerText } from "../kit/aiPrompt";
import { PERSONA_SCHEMA, PERSONA_SYSTEM, personaFromClaude, personaMaxTokens, personaRequest } from "../kit/persona";

const BETAS = ["server-side-fallback-2026-07-01"];

export class PersonaAIError extends Error {
  /** The fix is in Settings → AI (no key, or a key Claude refused). */
  readonly settings: boolean;
  constructor(message: string, settings = false) {
    super(message);
    this.settings = settings;
  }
}

/** The AI the Persona packs job goes to, and whether that is Claude. */
export function personaMaker(s: AppSettings): { name: string; claude: boolean } {
  const job = jobChoice(s, s.ai_jobs?.persona ?? "");
  if (job === "claude") return { name: aiModels.find((m) => m.id === s.ai_model)?.name ?? "Claude", claude: true };
  return { name: aiChoices(s).find((c) => c.id === job)?.label ?? "The AI", claude: false };
}

/** A pack (not saved) for the person described in `brief`, and what the request cost in US dollars (left out when
 *  the AI doesn't say). `baseURL`: a test server's address, from the stand-in core only. */
export async function makePersona(s: AppSettings, brief: string, focus: number, signal?: AbortSignal, baseURL?: string, api?: API): Promise<{ persona: Persona; cost?: number }> {
  const job = jobChoice(s, s.ai_jobs?.persona ?? "");
  if (job !== "claude" && api) return makePersonaElsewhere(api, s, brief, focus, signal);
  const key = s.claude_api_key.trim();
  if (key === "") throw new PersonaAIError("Add your Claude API key in Settings → AI first, or fill in the persona yourself.", true);
  if (brief.trim().length < 8) throw new PersonaAIError("Describe the person in a few words first.");
  if (!baseURL && !api) throw new PersonaAIError("Masq's core isn't available to call Claude.");
  // Claude Haiku 5.5 has no server-side fallback; a 400 about the extras is asked once more without them.
  let extras = s.ai_model !== "claude-haiku-5-5";
  for (;;) {
    try {
      const body = {
        model: s.ai_model,
        max_tokens: personaMaxTokens(s.ai_effort),
        system: PERSONA_SYSTEM,
        messages: [{ role: "user", content: personaRequest(brief) }],
        thinking: { type: "adaptive" },
        output_config: { effort: s.ai_effort, format: { type: "json_schema", schema: PERSONA_SCHEMA } },
        ...(extras ? { fallbacks: "default" } : {}),
      } as unknown as JSONObject;
      const betas = extras ? BETAS : [];
      // Streamed through `masq-core` (or fetch for mock `baseURL` tests) so long thinking doesn't hit timeouts.
      const msg = baseURL
        ? await streamClaudeViaFetch(baseURL, key, body, betas, undefined, signal)
        : await streamClaudeViaCore(api as API, body, betas, undefined, signal);
      const cost = costOfReply(msg.model || s.ai_model, msg.usage);
      if (msg.stop_reason === "refusal") throw new PersonaAIError("Claude won't make this persona. Describe the person differently, leaving out anything adult, gambling or illegal.");
      if (msg.stop_reason === "max_tokens") {
        throw new PersonaAIError("Claude ran out of room before it finished the persona (it spent long thinking). Try again, or choose a quicker effort in Settings → AI.", true);
      }
      const text = answerText(msg.content);
      let answer: unknown;
      try {
        answer = JSON.parse(text);
      } catch {
        throw new PersonaAIError("Claude's answer wasn't a persona. Try again.");
      }
      return { persona: personaFromClaude(answer, brief, focus), cost };
    } catch (e) {
      if (e instanceof PersonaAIError || (isCoreClaudeError(e) && e.aborted)) throw e;
      if (isCoreClaudeError(e) && e.status === 400 && extras) {
        extras = false;
        continue;
      }
      throw new PersonaAIError(claudeError(e), claudeErrorInSettings(e));
    }
  }
}

/** The same pack, made by the AI chosen for the job (and its backups, in the core's order). */
async function makePersonaElsewhere(api: API, s: AppSettings, brief: string, focus: number, signal?: AbortSignal): Promise<{ persona: Persona; cost?: number }> {
  if (brief.trim().length < 8) throw new PersonaAIError("Describe the person in a few words first.");
  const name = personaMaker(s).name;
  // The core can't take a question back: Stop leaves its answer unread.
  const stopped = new Promise<never>((_, no) => {
    const stop = () => no(new DOMException("Stopped", "AbortError"));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
  let got;
  try {
    got = await Promise.race([stopped, api.aiAsk({ job: "persona", system: PERSONA_SYSTEM, prompt: personaRequest(brief), schema: PERSONA_SCHEMA as unknown as JSONObject, max_tokens: personaMaxTokens(s.ai_effort) })]);
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new PersonaAIError(`${name} couldn't make the persona: ${errorText(e)}`, true);
  }
  let answer: unknown = got.value;
  if (answer === undefined || answer === null) {
    try {
      answer = JSON.parse(got.text);
    } catch {
      throw new PersonaAIError(`${name}'s answer wasn't a persona. Try again, or choose another AI for Persona packs in Settings → AI.`, true);
    }
  }
  return { persona: personaFromClaude(answer, brief, focus), cost: got.cost ?? undefined };
}
