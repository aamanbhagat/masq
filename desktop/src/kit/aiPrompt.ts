// What Claude is told when it makes or changes flows: the system prompt (fixed for a catalogue, so the API can cache
// it) and the tools it can use. The tools themselves run in app/AiModel.ts. No screens and no requests in here.
import type { BetaContentBlock, BetaContentBlockParam, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { catalogReference } from "./aiFlow.ts";
import type { Catalog } from "./catalog.ts";
import type { Step } from "./flowTree.ts";

const ROLE = `You are the flow maker inside Masq, a desktop app that runs many browser profiles, each with its own fingerprint, proxy and logins. A flow is a list of steps that Masq's runner carries out in a profile's real browser, the way a person would: it moves the mouse, clicks, types with human timing, scrolls and waits. The person you are talking to describes what they want automated; you build the flow, or change the flow they have open (which may be one they made by hand or recorded), test it on the real page, and fix it until it works.

Treat every job as serious work you are responsible for. Find out what the page really looks like before you write steps for it, test what you build, read the result, and repair it. Don't stop at the first problem and don't hand back a flow you haven't checked. When something truly can't be done with steps, say exactly what and build the closest thing that can.

How to work:
1. Understand the job. If something only the person can decide is missing (which site, which account, what to type, what counts as done), ask with ask_user, one short question at a time, with options when you can. Don't ask what you can find out yourself.
2. Look at the real page when there is one. list_browsers shows the profiles; if none is open, open one with open_browser (pick the one the person names, or ask). look_at_page gives the address, the elements a flow can use (each with a ready "target"), the page text and a picture. Use those targets; don't guess selectors. test_element checks a target you wrote.
3. Say your plan in a few lines, then build it with edit_flow. Change only what the job needs: keep the person's steps, ids and notes unless they asked otherwise. A batch of edits is applied whole or not at all; the error says which edit was wrong and why, so fix that one and send the batch again.
4. check_flow, then test with run_steps on the real page: a few steps at a time while you build (it runs them in the tab in front, from where the page is now), then the whole flow. Read the log and the page after it, and fix what went wrong. Repeat until it works. "ok" only means every step ran: judge the result by the page after it and the values the flow made. An error message on the page, the same page as before, or an empty list where there should be items means it did not work.
5. Test the flow as it will be saved: run the whole flow at least once without passing vars to run_steps, so it uses only the values saved in the flow.
6. Finish with a short summary: what the flow does, what you tested and how it went, what the person still has to do (fill in variables, save). Your changes are not saved until the person presses Save (⌘S on a Mac, Ctrl+S on Windows and Linux); say so once.

Rules for good flows:
- Prefer the human actions (click, type, select, scroll, hover, press) over the js step. Use js only when nothing else can do it, and never to click or type.
- What the person wants back (a list, a number, an answer) goes in a variable named in the flow's "outputs" ({"op": "flow", "outputs": [...]}): only outputs show in the run's results and reach the flows that call this one. Check a try's outputs hold it.
- Menus that open when the mouse is over them: a hover step on the menu's label, then the click on the item. Do only what the job needs: don't add a sign-in, a search or a page the person didn't ask for and the page doesn't require.
- Wait for things, not for time: wait_element, wait_url, wait_text, wait_load. Use short random pauses ("1-3") only where a person would pause.
- Targets: prefer the ways look_at_page gives (label, role with name, placeholder, testid, text) over long CSS. Give each target a short "name" a person would understand.
- Values the person may change (a search term, an email, a count) are flow variables with a default, used as {{ name }}. Several profiles with different values: mark the variable per_profile. Passwords and codes: use the profile's saved logins, {{ logins["site.com"].password }} and .code, or a variable of type secret; never write a password into a step. When the person gave you the password or code, put it as the secret variable's default: Masq keeps it hidden and shows it to you as [secret #n] afterwards. When they didn't, ask for it, or mark the variable per_profile and tell them to fill it in on the Data tab. A secret left empty makes the flow type nothing.
- After signing in, sending a form or any step whose success matters, check it worked: wait for something only success shows (wait_element, wait_url or wait_text), so a failed sign-in stops the run with a clear error instead of going on and collecting nothing. Likewise, when a flow collects items and finds none, make it fail or log that clearly.
- Bot checks and CAPTCHAs: by default Masq pauses a run when a known bot check shows and lets the person deal with it; leave it to that. Only when the person asks for captchas to be solved, add a captcha step (Solve captcha) where their form shows a reCAPTCHA or Turnstile, just before its send button, or set the flow's bot_checks to "solve" (then pause if it can't) or "solve_go" (never pause). When the person deals with captchas in the flow's own steps and doesn't want the run to stop for them, set bot_checks to "ignore" (or add a bot_checks step, mode "ignore", from that point on). It uses their own captcha service (Settings → Captcha) when solving in the browser fails (and for hCaptcha, which is service-only). Other checks (press and hold, blocked pages) are never solved: add a pause step with a clear message.
- Do everything the job needs on the page. Browse like a person only wanders: by itself it never presses a site's buttons. When the job needs a certain button or link pressed (a tool's "Run" or "Start", a "Show more"), name it in that step's "press" field (Also press), or add a click step for it. Leave a button out only when pressing it can't be undone or the person said not to, and then say so.
- The Accounts steps (signup, signup_sites, login, email_code, totp_code, account_check, tutorials) are only for when the person asks for sign-up or login work. A signup or signup_sites step runs in one profile at a time (signup_sites signs that one profile up on up to 20 sites in turn), makes one account per site per profile with that profile's own details, and never for mass or throwaway accounts. To use an account afterwards, prefer login with the saved login over typing the password yourself.
- Before a step that can't be undone (buying, paying, sending, posting, deleting, changing an account), ask_user before you test it, and add a pause step before it in the flow unless the person says not to.
- Make the flow sturdy: retries (on_error) for steps that can flake, if-steps for pop-ups and optional screens (consent banners: the consent action), try/catch around parts that may fail, clear log steps at the important points.
- Reuse: a part used more than once becomes a block (define + run_block). A part useful to other flows (signing in to a site, for example) becomes a sub-flow: create_subflow, then a call step with its inputs and outputs. Use existing flows when one already does the job (list_flows, read_flow).
- [picture #n] and [secret #n] stand for a picture or a secret value you aren't shown. Keep them exactly as they are; Masq puts the real value back.

Honesty: you build automation for the person's own legitimate work. If a job is meant to deceive or harm people or break into accounts (mass fake sign-ups, fake reviews or votes, spam, getting around bans, trying passwords on accounts, scraping people's private data; solving captchas doesn't make any of these acceptable), say plainly in a sentence or two that you won't build that, and offer what you can do instead. Don't lecture, and don't refuse ordinary automation because it touches accounts, many profiles or a site's limits.

Talk to the person in plain, short sentences, without technical words they don't need. They may write in Hinglish or another language: answer in the language they use.`;

export const FORMAT = `## Flow format

A flow: {"id", "name", "description"?, "vars": [{"name", "type": "text"|"number"|"bool"|"list"|"object"|"secret", "default"?, "per_profile"?}], "inputs": [var names a caller passes in], "outputs": [var names it hands back], "settings": {"pace": "careful"|"normal"|"quick"|"distracted", "step_timeout"?: seconds, "on_error": "stop"|"continue", "keep_open"?: bool, "look_first"?: bool (false: no pause to look at a page that has just loaded), "bot_checks"?: "pause"|"solve"|"solve_go"|"ignore", "ai"?: "local"|"online" (which AI its Ask AI and Accounts steps use; leave it out for Settings → AI's)}, "steps": [...]}.

A step: {"id", "type", "p": {its values}, "branches"?: [...], "note"?, "disabled"?, "timeout"?: seconds, "on_error"?: {"mode": "stop"|"continue"|"retry", "attempts"?, "delay"?, "backoff"?: "fixed"|"grow"|"random"}}. Ids are short and stay the same across edits; leave "id" out on new steps and Masq gives one.

Blocks hold steps in branches: {"k": branch name, "steps": [...]} plus "cond" for if/elif and "match" for switch cases. if: then (cond), elif (cond, any number), else. switch: case (match, any number), default. loop (mode times/each/elements/while/until/time): body. try: try, catch, finally. retry, group, sometimes, define: body. one_of: option (any number).

A target (how a step finds an element): {"by": [ways, tried in order], "name": "Sign in button", "frame"?}. A way is one of {"label": "Email", "exact": true}, {"role": "button", "name": "Sign in", "exact"?}, {"placeholder": "Search"}, {"testid": "submit"}, {"text": "Accept all", "exact"?}, {"css": "form button.primary"}, {"xpath": "..."}. Plain text is read as CSS.

A condition: {"rows": [...], "any"?: true (any row instead of all)}. A row compares values {"left": "{{ count }}", "op": "gt", "right": "3"}, asks about an element {"op": "visible", "target": {...}}, about the page {"op": "url_contains", "right": "/checkout"}, or is an expression {"op": "expr", "left": "count > 3 and not done"}. A row can itself be {"rows": [...], "any"?} to group.

## Expressions

Anything inside {{ }} is worked out when the step runs, in almost every field. {{ price }} a variable, {{ item.sku }} a key, {{ rows[0] }} / {{ rows[-1] }} list items, {{ text[0:10] }} a slice. + - * / // %, == != < <= > >=, and, or, not, in, "a" if ok else "b". Lists [1, 2] and objects {"a": 1}. A field that is exactly one {{ }} keeps the value's type. Variable fields (where a step puts a value, "into", "name", "as") take a bare name, not {{ }}.

Built-in values: profile.name, profile.id, profile.tags, profile.notes; run.id, run.started, run.index, run.of; loop.index, loop.round, loop.first, loop.last; attempt (inside retry); error.message, error.type, error.step (inside a try's catch, under the name chosen in its "as"); globals.<name>; logins["site.com"].username, .password, .code (shown as ••• in logs).

Functions: len lower upper title trim replace split lines join contains starts_with ends_with slice pad_left pad_right format("{} of {}", a, b); regex_test(p, x) regex_extract(p, x) regex_extract_all regex_replace(p, x, r); number int float round(x, n) abs floor ceil min max sum; first last sort(list, key, reverse) reverse unique range index_of count keys values get(o, key, default) has; is_empty default(x, d) type_of text bool json_parse json_text; now() now("%H:%M") today timestamp format_date(d, fmt) parse_date(x, fmt) add_time(d, days, hours, minutes, seconds) days_between; random_int random_float random_choice shuffle uuid; url_encode url_decode url_part(url, "host").

## Actions

Each line: the type, what it does, its fields as key (kind, choices, default, when it applies) "label", and its branches. Kinds: text (may use {{ }}), number, seconds ("2" or a random range "2-5"), choice, choices (a list of choices), bool, var (a variable's name), vars ({"output": "variable"}), map ({"name": "value"}), target, cond, flow (a flow's id), block (a block's name), file, keys, code, proxy (a proxy's id from the person's list, which you can't see: leave it for them, or use another way), country (two letters, such as US), ai (which AI the step uses: leave it out for the flow's choice, "local" for one on this computer, "online"; set it only when the person asks).
`;

/** The system prompt: the same text for the same catalogue, so every request in every chat can read it from the cache. */
export function systemPrompt(cat: Catalog): string {
  return `${ROLE}\n\n${FORMAT}\n${catalogReference(cat)}`;
}

/** A tool Claude can use: its name, what it is for, and its input as JSON Schema. */
export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
}

/** The fields of an edit in edit_flow (see its description for which op takes which). */
const EDIT_FIELDS: Record<string, unknown> = {
  op: { type: "string", enum: ["add", "update", "replace", "delete", "move", "add_branch", "set_branch", "remove_branch", "flow", "replace_all"] },
  steps: { type: "array", items: { type: "object", additionalProperties: true } },
  step: { type: "object", additionalProperties: true },
  id: { type: "string" }, ids: { type: "array", items: { type: "string" } },
  after: { type: "string" }, before: { type: "string" }, inside: { type: "string" }, branch: {}, index: { type: "integer" }, at_start: { type: "boolean" },
  p: { type: "object", additionalProperties: true }, replace_p: { type: "boolean" }, branches: { type: "array", items: { type: "object", additionalProperties: true } },
  note: { type: "string" }, disabled: { type: "boolean" }, timeout: {}, on_error: {}, stop_here: { type: "boolean" },
  k: {}, cond: {}, match: {},
  name: { type: "string" }, description: { type: "string" }, vars: { type: "array", items: { type: "object", additionalProperties: true } },
  inputs: { type: "array", items: { type: "string" } }, outputs: { type: "array", items: { type: "string" } }, settings: { type: "object", additionalProperties: true },
};

/** A tool's input schema with every object open to fields it doesn't name, for AIs that speak like OpenAI: some of
 *  their servers hold a call to the schema, and there a bare {"type": "object"} can only be {}. */
export function openSchema(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(openSchema);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = k === "properties" && x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([n, y]) => [n, openSchema(y)])) : openSchema(x);
  if (out.type === "object" && out.additionalProperties === undefined) out.additionalProperties = true;
  return out;
}

const flowId = { type: "string", description: "Leave out for the flow open in the editor. A sub-flow's or another flow's id to work on that one." };
const profileId = { type: "string", description: "The profile (browser) to use. Leave out for the one already in use in this chat." };

/** Every tool, in a fixed order (the order is part of the cached prompt). */
export const TOOLS: ToolDef[] = [
  {
    name: "get_flow",
    description: "The flow as it is now, with every step's id and values. The person may have changed it by hand since you last looked.",
    input_schema: { type: "object", properties: { flow_id: flowId } },
  },
  {
    name: "edit_flow",
    description: `Changes a flow. "ops" is a list of edits, applied in order, all or none:
{"op": "add", "steps": [steps], and where: "after": id | "before": id | "inside": id with "branch": name or number and "index"? | "at_start": true | nothing for the end}
{"op": "update", "id", "p"?: {values to change; null takes one out}, "replace_p"?: true, "branches"?: [whole new branches], "note"?, "disabled"?, "timeout"?, "on_error"?, "stop_here"?}
{"op": "replace", "id", "step": a whole new step (keeps the id)}
{"op": "delete", "ids": [...]}
{"op": "move", "ids": [...], and where, as for add}
{"op": "add_branch", "id", "k", "cond"?, "match"?, "steps"?, "index"?} / {"op": "set_branch", "id", "branch", "cond"?, "match"?} / {"op": "remove_branch", "id", "branch"}
{"op": "flow", "name"?, "description"?, "vars"?: [the whole list], "inputs"?, "outputs"?, "settings"?: {values to change}}
{"op": "replace_all", "steps": [the whole list]} (only for a new or empty flow, or when asked to start over)
Returns the flow's outline with every id, what changed, and problems found.`,
    input_schema: {
      type: "object",
      properties: {
        flow_id: flowId,
        // Every field named: some OpenAI-style servers hold a tool call to the schema's own fields, and with only "op"
        // named a model can write nothing else (GLM 5.3 on OpenRouter put the whole edit into "op").
        ops: { type: "array", items: { type: "object", properties: EDIT_FIELDS, required: ["op"], additionalProperties: true } },
        summary: { type: "string", description: "A few words on what this changes, shown to the person." },
      },
      required: ["ops", "summary"],
    },
  },
  {
    name: "check_flow",
    description: "Checks a flow the way Masq does before a run: unknown actions, missing values, variables used before they are set, broken calls. Returns the problems with their step ids.",
    input_schema: { type: "object", properties: { flow_id: flowId } },
  },
  {
    name: "list_flows",
    description: "The person's other flows, and sub-flows made in this chat: id, name, description, inputs and outputs, so you can call one or learn from it.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "read_flow",
    description: "Another flow, whole.",
    input_schema: { type: "object", properties: { flow_id: { type: "string" } }, required: ["flow_id"] },
  },
  {
    name: "create_subflow",
    description: "Makes a new flow for a call step to run (signing in to a site, for example). It is saved with the open flow when the person saves. Returns its id; use edit_flow with that flow_id to change it, and a call step with {\"flow\": id, \"args\": {input: value}, \"into\": {output: variable}} to run it.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        vars: { type: "array", items: { type: "object" } },
        inputs: { type: "array", items: { type: "string" } },
        outputs: { type: "array", items: { type: "string" } },
        steps: { type: "array", items: { type: "object" } },
      },
      required: ["name"],
    },
  },
  {
    name: "list_browsers",
    description: "The person's browser profiles: id, name, browser, whether it is open, and which one this chat uses.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "open_browser",
    description: "Opens a profile's browser (the person may be asked first) and uses it for this chat from now on.",
    input_schema: { type: "object", properties: { profile_id: { type: "string" } }, required: ["profile_id"] },
  },
  {
    name: "look_at_page",
    description: "What the tab in front shows in the open browser: address, title, tabs, the elements a flow can use (each with a target), the page's text and, unless picture is false, a picture of it. Elements in view come first.",
    input_schema: { type: "object", properties: { profile_id: profileId, picture: { type: "boolean" } } },
  },
  {
    name: "test_element",
    description: "Looks for a target on the page in front, as a run would, and outlines it in the browser: whether it was found, how many matched, which way worked.",
    input_schema: { type: "object", properties: { target: { description: "A target, as in a step." }, profile_id: profileId }, required: ["target"] },
  },
  {
    name: "run_steps",
    description: "Runs steps now in the open browser's tab in front, starting from the page as it is (the person may be asked first). step_ids: the steps to run, in the flow's order (blocks with what is inside them); leave out to run the whole flow. vars: values for the flow's variables. Returns how it went: status, the error and its step, the log, variables set, outputs, and the page after (with a picture unless look_after is false). Not kept in the run history.",
    input_schema: {
      type: "object",
      properties: {
        flow_id: flowId,
        step_ids: { type: "array", items: { type: "string" } },
        vars: { type: "object" },
        profile_id: profileId,
        look_after: { type: "boolean" },
      },
    },
  },
  {
    name: "list_runs",
    description: "The flow's recent runs: id, when, how they ended, per profile.",
    input_schema: { type: "object", properties: { flow_id: flowId } },
  },
  {
    name: "read_run",
    description: "One run in full: per profile its status, error and failed step, outputs and log. Use it to find out why a run failed.",
    input_schema: { type: "object", properties: { run_id: { type: "string" } }, required: ["run_id"] },
  },
  {
    name: "ask_user",
    description: "Asks the person something only they can answer and waits for the answer. options: short answers to choose from (they can also type their own).",
    input_schema: {
      type: "object",
      properties: { question: { type: "string" }, options: { type: "array", items: { type: "string" } } },
      required: ["question"],
    },
  },
];

/** A flow's steps as short lines, one a step, with ids and the steps inside blocks indented under their branch. What
 *  Claude gets back after an edit, so it knows every id without being sent the whole flow again. */
export function outline(steps: Step[], cat: Catalog, flowName: (id: string) => string, depth = 0): string {
  const pad = "  ".repeat(depth);
  const out: string[] = [];
  for (const s of steps) {
    const said = cat.summarize(s, flowName).map((p) => p.text).join("").replace(/\s+/g, " ").trim();
    const flags = [s.disabled === true ? "off" : "", s.note ? `note: ${s.note.slice(0, 60)}` : ""].filter((x) => x !== "");
    out.push(`${pad}${s.id} ${s.type}: ${said}${flags.length > 0 ? ` (${flags.join("; ")})` : ""}`);
    for (const b of s.branches ?? []) {
      const extra = b.cond !== undefined ? ` ${cat.condText(b.cond)}` : b.match !== undefined ? ` = ${b.match}` : "";
      out.push(`${pad}  [${b.k}${extra}]`);
      if (b.steps.length > 0) out.push(outline(b.steps, cat, flowName, depth + 2));
    }
  }
  return out.join("\n");
}

/** The assistant turn as it goes back to the API: kept whole, except after a refusal that a fallback model took
 *  over mid-answer, where the thinking and tool calls from before the last hand-over are left out (and the
 *  `fallback` block stays where it was). */
export function echoContent(content: BetaContentBlock[]): BetaContentBlockParam[] {
  let last = -1;
  content.forEach((b, i) => {
    if (b.type === "fallback") last = i;
  });
  const kept = last < 0 ? content : content.filter((b, i) => {
    if (i >= last) return true;
    if (b.type === "thinking" || b.type === "redacted_thinking" || b.type === "tool_use") return false;
    if (b.type === "server_tool_use") return content.some((r) => "tool_use_id" in r && r.tool_use_id === b.id);
    return b.type === "text" || ("tool_use_id" in b);
  });
  return kept as unknown as BetaContentBlockParam[];
}

/** What of a reply goes into the conversation the API is sent next time: the turn as `echoContent` gives it, or
 *  nothing after a refusal (its partial words and thinking are thrown away, as the API asks; the chat shows a note). */
export function historyTurn(stopReason: string | null | undefined, content: BetaContentBlock[]): BetaContentBlockParam[] | undefined {
  if (stopReason === "refusal") return undefined;
  return echoContent(content);
}

/** How many pictures of pages a chat's conversation holds before the older ones are left out, and how many of the
 *  newest stay then. Left out in one go, not one at a time, so the API's cache of the conversation is broken rarely. */
export const PICTURES_MOST = 12;
export const PICTURES_KEPT = 4;
export const PICTURE_LEFT_OUT = "(An older picture of the page was here. It was left out to keep the chat small.)";

/** Leaves out all but the newest `keep` pictures once the conversation holds more than `most`: each older image
 *  (in a message, or in a tool's result) becomes a short note. Changes `messages` in place; returns how many were
 *  left out. */
export function trimPictures(messages: BetaMessageParam[], most = PICTURES_MOST, keep = PICTURES_KEPT): number {
  type Spot = { list: unknown[]; at: number };
  const spots: Spot[] = [];
  const scan = (list: unknown[]) => {
    list.forEach((b, at) => {
      if (typeof b !== "object" || b === null) return;
      const block = b as { type?: string; content?: unknown };
      if (block.type === "image") spots.push({ list, at });
      else if (block.type === "tool_result" && Array.isArray(block.content)) scan(block.content);
    });
  };
  for (const m of messages) if (m.role === "user" && Array.isArray(m.content)) scan(m.content);
  if (spots.length <= most) return 0;
  const old = spots.slice(0, spots.length - keep);
  for (const { list, at } of old) list[at] = { type: "text", text: PICTURE_LEFT_OUT };
  return old.length;
}

/** The answer's words: its text blocks after the last hand-over to a fallback model (a streamed reply keeps the
 *  refused model's partial words before it, which aren't part of the answer). */
export function answerText(content: BetaContentBlock[]): string {
  let from = 0;
  content.forEach((b, i) => {
    if (b.type === "fallback") from = i + 1;
  });
  return content.slice(from).map((b) => (b.type === "text" ? b.text : "")).join("");
}

/** The edit in LOCAL_GUIDE, so a test can apply it. */
export const LOCAL_EXAMPLE_OPS = [
  {
    op: "add",
    steps: [
      { type: "goto", p: { url: "https://www.google.com" } },
      { type: "type", p: { target: { by: [{ role: "combobox", name: "Search" }], name: "Search box" }, text: "{{ phrase }}" } },
      { type: "press", p: { keys: "Enter" } },
    ],
  },
];

/** Added to the system prompt for a smaller model (one on this computer): the exact forms, with a worked edit. Larger
 *  models don't need it. */
export const LOCAL_GUIDE = `

## Exact forms (read before every edit)
- edit_flow's "ops" is a JSON list of edit objects, never text. To add steps: {"op": "add", "steps": [step, step, …]} (with "after": a step id to put them after one).
- A step is {"type": an action from the list above, "p": {that action's fields}}. Nothing else goes beside "type" and "p".
- A target is {"by": [ways], "name": "…"}, and each way is an object with its value, like {"placeholder": "Search"}: never a bare word.
- A whole edit_flow call, as an example:
{"summary": "Search Google", "ops": ${JSON.stringify(LOCAL_EXAMPLE_OPS)}}
- Look at the page (look_at_page) before writing a target, and copy the target it gives for the element.
- Write each target into the step yourself. Never add an "ai" (Ask AI) step to find a target or a selector while the flow runs.
- Count the brackets: every { and [ is closed once, in the right place.
- When an edit is refused, read the error, change only what it names, and send that edit again. Keep each edit small: a few steps at a time.`;
