// Settings → AI: asks Claude whether it takes a key before it is saved, with the list of models (a request that costs
// nothing). An expired or deleted key is then caught on Save, not at the first flow or persona that needs it.
import Anthropic from "@anthropic-ai/sdk";

/** Why Claude won't take this key for this model, or undefined when it does. Undefined too when Claude couldn't be
 *  asked (no internet, a test server without the list): the key is kept, and its first use says what is wrong.
 *  `baseURL`: a test server's address, from the stand-in core only. */
export async function claudeKeyProblem(key: string, model: string, baseURL?: string): Promise<string | undefined> {
  const client = new Anthropic({ apiKey: key.trim(), dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 20_000, ...(baseURL ? { baseURL: decodeURIComponent(baseURL) } : {}) });
  try {
    const page = await client.models.list({ limit: 1000 });
    const ids = page.data.map((m) => m.id);
    if (!page.has_more && model !== "" && ids.length > 0 && !ids.includes(model)) {
      return `This API key can't use ${model}. Pick another model, or check the key's workspace at platform.claude.com.`;
    }
    return undefined;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) {
      return "Claude didn't accept this API key: it may have expired or been deleted. Make a new one at platform.claude.com under API Keys, and paste all of it.";
    }
    if (e instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use Claude's models. Check the key's workspace at platform.claude.com.";
    return undefined;
  }
}
