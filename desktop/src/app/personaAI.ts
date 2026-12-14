// Makes a persona pack with Claude: one request, with the person's own API key (Settings → AI), whose answer must
// have the pack's shape (structured outputs). Nothing else is sent: no profile, proxy or history.
import Anthropic from "@anthropic-ai/sdk";
import { costOf } from "../kit/aiFlow";
import type { AppSettings, Persona } from "../kit/models";
import { PERSONA_SCHEMA, PERSONA_SYSTEM, personaFromClaude, personaRequest } from "../kit/persona";
import { claudeError } from "./AiModel";

const BETAS = ["server-side-fallback-2026-07-01"];

export class PersonaAIError extends Error {
  /** The fix is in Settings → AI (no key, or a key Claude refused). */
  readonly settings: boolean;
  constructor(message: string, settings = false) {
    super(message);
    this.settings = settings;
  }
}

/** A pack (not saved) for the person described in `brief`, and what the request cost in US dollars. `baseURL`: a
 *  test server's address, from the stand-in core only. */
export async function makePersona(s: AppSettings, brief: string, focus: number, signal?: AbortSignal, baseURL?: string): Promise<{ persona: Persona; cost: number }> {
  const key = s.claude_api_key.trim();
  if (key === "") throw new PersonaAIError("Add your Claude API key in Settings → AI first, or fill in the persona yourself.", true);
  if (brief.trim().length < 8) throw new PersonaAIError("Describe the person in a few words first.");
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2, timeout: 5 * 60 * 1000, ...(baseURL ? { baseURL: decodeURIComponent(baseURL) } : {}) });
  // Claude Haiku 5.5 has no server-side fallback; a 400 about the extras is asked once more without them.
  let extras = s.ai_model !== "claude-haiku-5-5";
  for (;;) {
    try {
      const msg = await client.beta.messages.create(
        {
          model: s.ai_model,
          max_tokens: 16000,
          system: PERSONA_SYSTEM,
          messages: [{ role: "user", content: personaRequest(brief) }],
          thinking: { type: "adaptive" },
          output_config: { effort: s.ai_effort as "low" | "medium" | "high" | "xhigh" | "max", format: { type: "json_schema", schema: PERSONA_SCHEMA as unknown as Record<string, unknown> } },
          ...(extras ? { fallbacks: "default" as const, betas: BETAS } : {}),
        },
        { signal },
      );
      const cost = costOf(msg.model || s.ai_model, msg.usage);
      if (msg.stop_reason === "refusal") throw new PersonaAIError("Claude won't make this persona. Describe the person differently, leaving out anything adult, gambling or illegal.");
      if (msg.stop_reason === "max_tokens") throw new PersonaAIError("Claude's answer was cut off. Try again, or ask for fewer interests.");
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      let answer: unknown;
      try {
        answer = JSON.parse(text);
      } catch {
        throw new PersonaAIError("Claude's answer wasn't a persona. Try again.");
      }
      return { persona: personaFromClaude(answer, brief, focus), cost };
    } catch (e) {
      if (e instanceof PersonaAIError || e instanceof Anthropic.APIUserAbortError) throw e;
      if (e instanceof Anthropic.BadRequestError && extras) {
        extras = false;
        continue;
      }
      throw new PersonaAIError(claudeError(e), e instanceof Anthropic.AuthenticationError);
    }
  }
}
