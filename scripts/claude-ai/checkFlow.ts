// Checks flow text written outside Masq (by Claude on claude.ai, or by hand) the way Masq's own AI flow maker checks
// its edits: every step's type and fields against the action catalogue, choices, targets, conditions, branches,
// required fields, secrets with no value, Run flow and Run block steps that point at nothing. Pure: no files, no app.
import { applyEdits, EditError, emptySecrets, normStep } from "../../desktop/src/kit/aiFlow.ts";
import { Catalog, type Action, type Field } from "../../desktop/src/kit/catalog.ts";
import { decodeFlow, flowsInFile, NotAFlowFile, walk, type Flow, type Step } from "../../desktop/src/kit/flowTree.ts";
import { isJSONObject, type JSONObject, type JSONValue } from "../../desktop/src/kit/json.ts";

export interface Report {
  /** What the text holds: a flow file for Import…, or steps to paste with ⌘V / Ctrl+V. */
  shape: "file" | "steps" | "flow" | "unknown";
  problems: string[];
  warnings: string[];
  flows: number;
  steps: number;
}

/** The text without a Markdown code fence around it, as it is often copied from a chat. */
export function unfence(text: string): string {
  const t = text.trim();
  const m = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(t);
  return m ? m[1] : t;
}

function shown(field: Field, p: JSONObject, spec: Action): boolean {
  const w = field.when;
  if (!w) return true;
  const other = spec.fields.find((f) => f.key === w.key);
  const v = p[w.key] !== undefined ? p[w.key] : other?.default;
  if (other && !shown(other, p, spec)) return false;
  return w.in.some((x) => x === v || (typeof x === "boolean" && v === undefined && x === false));
}

function empty(v: JSONValue | undefined): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (isJSONObject(v)) return Object.keys(v).length === 0;
  return false;
}

function checkSteps(flowName: string, steps: Step[], allFlowIds: Set<string>, out: Report, cat: Catalog): void {
  const blocks = new Set<string>();
  for (const s of walk(steps)) if (s.type === "define" && typeof s.p?.name === "string") blocks.add(s.p.name);
  walk(steps).forEach((s, i) => checkStep(s, `${flowName}, step ${i + 1}`, blocks, allFlowIds, out, cat));
}

/** One step's own values and branches (the steps inside are checked on their own). `where` names it by position, the
 *  way a person counts down the list (ids are made up on import, so they mean nothing to them). */
function checkStep(s: Step, where0: string, blocks: Set<string>, allFlowIds: Set<string>, out: Report, cat: Catalog): void {
  out.steps++;
  const spec = cat.spec(s.type);
  const where = spec ? `${where0} (${s.type})` : where0;
  const raw = JSON.parse(JSON.stringify(s)) as JSONObject;
  if (Array.isArray(raw.branches)) raw.branches = (raw.branches as JSONObject[]).map((b) => ({ ...b, steps: [] }));
  const warnings: string[] = [];
  try {
    normStep(raw, cat, new Set(), where0, warnings, s.id || "x");
  } catch (e) {
    if (e instanceof EditError) {
      out.problems.push(e.message.replace(` (${s.type}) (${s.type})`, ` (${s.type})`));
      return;
    }
    throw e;
  }
  out.warnings.push(...warnings);
  if (!spec) return;
  const p = (isJSONObject(s.p) ? s.p : {}) as JSONObject;
  for (const f of spec.fields) {
    if (f.required !== true || !shown(f, p, spec)) continue;
    if (!empty(p[f.key])) continue;
    if (f.default !== undefined && !empty(f.default)) continue;
    if (f.kind === "image") out.warnings.push(`${where}: "${f.key}" needs a picture, which can only be taken inside Masq. Take it there after importing.`);
    else if (f.kind === "proxy") out.warnings.push(`${where}: "${f.key}" is a proxy from your Proxies list. Pick it in Masq after importing.`);
    else out.problems.push(`${where}: "${f.key}" (${f.label}) is required and is empty.`);
  }
  if (s.type === "call") {
    const id = typeof p.flow === "string" ? p.flow : "";
    if (id !== "" && !allFlowIds.has(id)) out.warnings.push(`${where}: it runs a flow ("${id}") that isn't in this file. Choose the flow in Masq after importing.`);
  }
  if (s.type === "run_block") {
    const name = typeof p.block === "string" ? p.block : "";
    if (name !== "" && !blocks.has(name)) out.problems.push(`${where}: there is no block named "${name}" (a "define" step) in this flow.`);
  }
}

/** The settings a flow file can carry (flowTree.ts, decodeSettings). */
const SETTINGS = ["pace", "step_timeout", "on_error", "keep_open", "look_first", "bot_checks", "ai"];

function checkFlow(flow: Flow, settings: JSONObject, allFlowIds: Set<string>, out: Report, cat: Catalog): void {
  out.flows++;
  const name = flow.name ? `"${flow.name}"` : "the flow";
  const names = new Set(flow.vars.map((v) => v.name));
  for (const v of flow.vars) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name)) out.problems.push(`${name}: "${v.name}" isn't a variable name (letters, digits and _, not starting with a digit).`);
    if (!["text", "number", "bool", "list", "object", "secret"].includes(v.type)) out.problems.push(`${name}: variable ${v.name} has type "${v.type}"; use text, number, bool, list, object or secret.`);
  }
  // Each setting through the app's own edit, so a choice Masq learns is never called wrong here. As written, not as
  // decoded: decoding has already dropped what Masq can't use.
  for (const [k, v] of Object.entries(settings)) {
    if (!SETTINGS.includes(k)) out.problems.push(`${name}: settings.${k} isn't a setting Masq knows; use ${SETTINGS.join(", ")}.`);
    else {
      try {
        applyEdits({ ...flow, steps: [] }, [{ op: "flow", settings: { [k]: v } }], cat);
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        out.problems.push(`${name}: settings.${e.message.replace(/^.*?: /, "")}`);
      }
    }
  }
  for (const k of ["inputs", "outputs"] as const) {
    for (const n of flow[k] ?? []) if (!names.has(n)) out.warnings.push(`${name}: "${n}" is in ${k} but not in vars. Add it to vars so Masq shows it.`);
  }
  for (const m of emptySecrets(flow)) out.warnings.push(`${name}: ${m.message}`);
  checkSteps(name, flow.steps, allFlowIds, out, cat);
}

const settingsIn = (flow: JSONValue): JSONObject => (isJSONObject(flow) && isJSONObject(flow.settings) ? flow.settings : {});

/** Checks flow text: a Masq flow file ({"masq": "flows", …}), one flow, or a list of steps. */
export function checkText(text: string, cat: Catalog = Catalog.shared): Report {
  const out: Report = { shape: "unknown", problems: [], warnings: [], flows: 0, steps: 0 };
  const body = unfence(text);
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (e) {
    out.problems.push(`It isn't valid JSON: ${(e as Error).message}. Ask Claude for the JSON only, with nothing before or after it.`);
    return out;
  }
  try {
    if (isJSONObject(raw) && Array.isArray(raw.flows)) {
      out.shape = "file";
      try {
        flowsInFile(body, []);
      } catch (e) {
        if (e instanceof NotAFlowFile) out.problems.push('Masq\'s Import… refuses it: a flow file is {"masq": "flows", "version": 1, "flows": [ … ]}.');
        else throw e;
      }
      const flows = raw.flows.map(decodeFlow);
      const ids = new Set(flows.map((f) => f.id).filter((id) => id !== ""));
      flows.forEach((f, i) => checkFlow(f, settingsIn((raw.flows as JSONValue[])[i]), ids, out, cat));
    } else if (isJSONObject(raw) && Array.isArray(raw.steps)) {
      out.shape = "flow";
      out.warnings.push('This is one flow without the file around it. For Import…, wrap it: {"masq": "flows", "version": 1, "flows": [ …this flow… ]}.');
      const f = decodeFlow(raw);
      checkFlow(f, settingsIn(raw), new Set([f.id]), out, cat);
    } else if (Array.isArray(raw) || (isJSONObject(raw) && typeof raw.type === "string")) {
      out.shape = "steps";
      const list = Array.isArray(raw) ? raw : [raw];
      const f = decodeFlow({ name: "pasted steps", steps: list });
      checkSteps('"pasted steps"', f.steps, new Set(), out, cat);
    } else {
      out.problems.push('This isn\'t a flow file ({"masq": "flows", …}), a flow ({"steps": […]}) or a list of steps ([{"type": …}, …]).');
    }
  } catch (e) {
    out.problems.push(`Masq can't read it: ${(e as Error).message}`);
  }
  return out;
}
