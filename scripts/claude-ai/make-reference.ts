// Writes docs/claude-ai/MASQ_FLOW_REFERENCE.md (every action, every field, the flow format, checked examples) and the
// example flow files, from Masq's own action catalogue (runner/catalog.json), so they always match the app.
// Run it again after the catalogue changes:
//   node --experimental-strip-types scripts/claude-ai/make-reference.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FORMAT } from "../../desktop/src/kit/aiPrompt.ts";
import { Catalog, type Action, type Field } from "../../desktop/src/kit/catalog.ts";
import { checkText } from "./checkFlow.ts";
import { EXAMPLES, PASTE_EXAMPLE } from "./examples.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "docs/claude-ai");
const cat = Catalog.shared;
const version = (JSON.parse(fs.readFileSync(path.join(ROOT, "desktop/package.json"), "utf8")) as { version: string }).version;
const today = new Date().toISOString().slice(0, 10);

const fileOf = (flow: Record<string, unknown>) => JSON.stringify({ masq: "flows", version: 1, flows: [flow] }, null, 2);

// Every example must pass the same check people run on what Claude writes.
for (const ex of EXAMPLES) {
  const r = checkText(fileOf(ex.flow));
  if (r.problems.length > 0 || r.warnings.length > 0) {
    console.error(`Example ${ex.file} doesn't pass the check:\n${[...r.problems, ...r.warnings].join("\n")}`);
    process.exit(1);
  }
}
{
  const r = checkText(JSON.stringify(PASTE_EXAMPLE));
  if (r.problems.length > 0 || r.warnings.length > 0) {
    console.error(`The paste example doesn't pass the check:\n${[...r.problems, ...r.warnings].join("\n")}`);
    process.exit(1);
  }
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
const code = (s: string) => "`" + s + "`";

function choicesText(f: Field): string {
  if (!f.options || f.options.length === 0) return "";
  return f.options.map((o) => `${code(o.value === "" ? '""' : o.value)} ${o.label !== o.value ? `(${o.label})` : ""}`.trim()).join(", ");
}

function whenText(f: Field): string {
  if (!f.when) return "";
  return `${code(f.when.key)} is ${f.when.in.map((v) => code(String(v))).join(" or ")}`;
}

function actionSection(a: Action): string[] {
  const out: string[] = [];
  out.push(`#### ${code(a.type)}: ${a.label}`);
  out.push("");
  if (a.hint) out.push(a.hint, "");
  if (a.fields.length === 0) out.push("No fields: `{\"type\": \"" + a.type + "\"}`.", "");
  else {
    out.push("| Field | Kind | Required | Choices | Default | Only when | What it is |");
    out.push("|---|---|---|---|---|---|---|");
    for (const f of a.fields) {
      const what = f.hint ? `${f.label}. ${f.hint}` : f.label;
      out.push(`| ${code(f.key)} | ${f.kind} | ${f.required ? "yes" : ""} | ${cell(choicesText(f))} | ${f.default !== undefined ? code(JSON.stringify(f.default)) : ""} | ${cell(whenText(f))} | ${cell(what)} |`);
    }
    out.push("");
  }
  if (a.branches) {
    const parts = a.branches.map((b) => {
      const flags = [b.cond ? "has a `cond`" : "", b.match ? "has a `match`" : "", b.many ? "any number" : "", b.optional ? "optional" : ""].filter((x) => x !== "");
      return `${code(b.k)} (${b.label}${flags.length > 0 ? "; " + flags.join(", ") : ""})`;
    });
    out.push(`Branches, in this order: ${parts.join(", ")}.`, "");
  }
  return out;
}

const groups = cat.groups.map((g) => ({ g, acts: cat.actions.filter((a) => a.group === g.id && a.hidden !== true) })).filter((x) => x.acts.length > 0);
const total = groups.reduce((n, x) => n + x.acts.length, 0);
const formatPart = FORMAT.split("\n## Actions")[0].trim();
const ops = cat.operators;

const md: string[] = [];
md.push(`# Masq flow reference`);
md.push("");
md.push(`Everything needed to write a Masq flow as JSON: the flow format, all ${total} actions with every field, and checked examples. Made from Masq ${version}'s own action list on ${today}.`);
md.push("");
md.push("## Contents");
md.push("");
md.push("1. [What to hand back](#1-what-to-hand-back)");
md.push("2. [Flow format, targets, conditions, expressions](#2-flow-format-targets-conditions-expressions)");
md.push("3. [Field kinds](#3-field-kinds)");
md.push("4. [All actions](#4-all-actions)");
md.push("5. [Condition operators](#5-condition-operators)");
md.push("6. [Examples](#6-examples)");
md.push("");
md.push("Actions by group:");
md.push("");
for (const { g, acts } of groups) md.push(`- **${g.label}**: ${acts.map((a) => code(a.type)).join(", ")}`);
md.push("");

md.push("## 1. What to hand back");
md.push("");
md.push("**A whole flow (or several) as a file**, imported in Masq with Flows → **Import…**. Save it as `name.masqflow.json`:");
md.push("");
md.push("```json");
md.push(`{
  "masq": "flows",
  "version": 1,
  "flows": [
    {
      "name": "My flow",
      "description": "What it does, in a sentence.",
      "vars": [{ "name": "search", "type": "text", "default": "shoes" }],
      "inputs": [],
      "outputs": [],
      "settings": { "pace": "normal", "on_error": "stop" },
      "steps": [
        { "type": "goto", "p": { "url": "https://example.com" } }
      ]
    }
  ]
}`);
md.push("```");
md.push("");
md.push("**Only some steps**, pasted into a flow that is open in Masq: select the step they go after and press ⌘V (Ctrl+V on Windows and Linux). This is a plain list of steps, without the file around it:");
md.push("");
md.push("```json");
md.push(JSON.stringify(PASTE_EXAMPLE, null, 2));
md.push("```");
md.push("");
md.push("Rules for both:");
md.push("");
md.push("- Strict JSON: double quotes, no comments, no trailing commas. Numbers may be written as numbers or as text; switches are `true`/`false`.");
md.push("- Leave out every `id` (flow and step): Masq gives new ones on import. A Run flow (`call`) step that runs another flow in the same file uses that flow's `id`, so give those flows an `id` such as `\"login\"` and use it in `p.flow`.");
md.push("- Use only the action types and field keys listed below. A field key Masq doesn't know is dropped without a word, so a typo silently loses a setting.");
md.push("- Put each step's settings inside `p`. Blocks (if, loop, try…) hold their steps in `branches`.");
md.push("- Passwords go in a variable of type `secret` (or the profile's saved logins: `{{ logins[\"site.com\"].password }}`), never written into a step. An exported file leaves secret values out.");
md.push("- Pictures (the `image` kind) can't be written by hand: they are taken inside Masq.");
md.push("");

md.push("## 2. Flow format, targets, conditions, expressions");
md.push("");
md.push("This is the same description Masq's built-in AI flow maker works from.");
md.push("");
md.push(formatPart.replace(/^## /gm, "### "));
md.push("");

md.push("## 3. Field kinds");
md.push("");
md.push("The **Kind** column in the action tables means:");
md.push("");
md.push("| Kind | Write it as |");
md.push("|---|---|");
const kinds: [string, string][] = [
  ["text", 'Text. May use `{{ }}`: `"Hello {{ name }}"`.'],
  ["number", "A number, or text holding one, or `{{ an expression }}`."],
  ["seconds", 'Seconds: `"2"`, or a random range `"2-5"`.'],
  ["choice", "One of the values in the Choices column, as text."],
  ["choices", 'A list of values from the Choices column: `["scroll", "mouse"]`.'],
  ["bool", "`true` or `false`."],
  ["var", 'A variable\'s bare name, without `{{ }}`: `"price"`. The step saves its result there; it needn\'t be in `vars` first.'],
  ["vars", 'Outputs to variables: `{"output name": "variable name"}`.'],
  ["map", 'Names to values: `{"name": "value"}`; values may use `{{ }}`.'],
  ["target", 'How the step finds an element: `{"by": [ways, tried in order], "name": "Sign in button"}`. See Targets in section 2.'],
  ["cond", 'A condition: `{"rows": [...], "any"?: true}`. See section 2 and section 5.'],
  ["flow", "Another flow's `id` (one in the same file, or picked in Masq after importing)."],
  ["block", "The `name` of a `define` step (Block) in the same flow."],
  ["file", "A path on the computer that runs the flow, such as `~/Downloads/report.csv`."],
  ["files", 'A list of paths: `["~/Pictures/a.jpg"]`.'],
  ["keys", 'Keys to press: `"Enter"`, `"Tab"`, `"Meta+A"` (Meta is ⌘; Masq presses Ctrl for it on Windows and Linux).'],
  ["code", "JavaScript, for the `js` step only."],
  ["columns", 'For `read_table`: `[{"name": "price", "selector": ".price"}, {"name": "link", "selector": "a", "what": "attr", "attr": "href"}]`. Each selector is CSS inside each matched row; an empty selector reads the row itself.'],
  ["proxy", "A proxy from the person's own Proxies list. Can't be known outside Masq: leave it out and say to pick it after importing."],
  ["country", 'Two letters: `"US"`, `"IN"`, `"GB"`.'],
  ["ai", 'Which AI the step uses. Leave it out (the flow\'s choice); `"local"` or `"online"` only when asked.'],
  ["image", "A picture taken inside Masq. Can't be written by hand: leave it out and say to take the picture after importing."],
];
const used = new Set(cat.actions.flatMap((a) => a.fields.map((f) => f.kind)));
for (const [k, d] of kinds) if (used.has(k)) md.push(`| ${code(k)} | ${cell(d)} |`);
const unexplained = [...used].filter((k) => !kinds.some(([x]) => x === k));
if (unexplained.length > 0) {
  console.error(`Field kinds with no explanation in make-reference.ts: ${unexplained.join(", ")}`);
  process.exit(1);
}
md.push("");

md.push("## 4. All actions");
md.push("");
md.push(`${total} actions in ${groups.length} groups, as Masq's step list shows them. A step is \`{"type": "<type>", "p": {<field>: <value>, …}}\`; fields not given take their default.`);
md.push("");
for (const { g, acts } of groups) {
  md.push(`### ${g.label}`);
  md.push("");
  for (const a of acts) md.push(...actionSection(a));
}

md.push("## 5. Condition operators");
md.push("");
md.push("Used in the rows of a `cond` (If, Loop while/until, Retry until).");
md.push("");
md.push("| Kind of row | Row | Operators |");
md.push("|---|---|---|");
md.push(`| Compare two values | \`{"left": "{{ count }}", "op": "gt", "right": "3"}\` | ${ops.value.map((c) => `${code(c.value)} (${c.label})`).join(", ")} |`);
md.push(`| Ask about an element | \`{"op": "visible", "target": {…}}\` | ${ops.element.map((c) => `${code(c.value)} (${c.label})`).join(", ")}; \`has_text\` also takes \`right\` |`);
md.push(`| Ask about the page | \`{"op": "url_contains", "right": "/checkout"}\` | ${ops.page.map((c) => `${code(c.value)} (${c.label})`).join(", ")} |`);
md.push('| An expression | `{"op": "expr", "left": "count > 3 and not done"}` (no braces) | `expr` |');
md.push("");
md.push(`These take no \`right\`: ${ops.unary.map(code).join(", ")}. Several rows must all be true; add \`"any": true\` for any one of them. A row can itself be \`{"rows": [...], "any"?: true}\` to group.`);
md.push("");

md.push("### Tips that are easy to miss");
md.push("");
md.push('- **Each element in a loop.** A `loop` with `"mode": "elements"` puts each matched element in its `as` variable, and a step inside can use that as its target: `{"type": "hover", "p": {"target": "{{ fig }}"}}`. To reach something *inside* the element, use `{{ loop.round }}` (1, 2, 3…) in a CSS target, such as `"div.card:nth-of-type({{ loop.round }}) .price"`.');
md.push("- **Hidden text reads as empty.** Text that only shows on hover (a tooltip, a caption) must be hovered first, then read.");
md.push('- **A list that grows.** Read one page into a list (`page_items`), then `{"type": "set", "p": {"name": "items", "value": "{{ items + page_items }}"}}`: a field that is exactly one `{{ }}` keeps the value a list.');
md.push('- **Many pages.** A `loop` with `"mode": "times"` and a safe `count`, and inside it: read, then `if` the next link is `missing` → `break`, else click it with `"expects_nav": true`.');
md.push("- **Labels can lie.** A page's `<label for>` sometimes points at the wrong field. When you can see the HTML, give a second way to every target (`#id` or a `name` attribute as CSS) after the label.");
md.push("- **Check success.** After a sign-in or a form, wait for something only success shows (`wait_text`, `wait_element`, `wait_url`), with a step `timeout`, so a failure stops the run with a clear error.");
md.push("");

md.push("## 6. Examples");
md.push("");
md.push("Each one passes Masq's checks and imports as it is. They run on public practice sites built for automation.");
md.push("");
for (const ex of EXAMPLES) {
  md.push(`### ${ex.title}`);
  md.push("");
  md.push(ex.why);
  md.push("");
  md.push("```json");
  md.push(fileOf(ex.flow));
  md.push("```");
  md.push("");
}

fs.mkdirSync(path.join(OUT, "examples"), { recursive: true });
fs.writeFileSync(path.join(OUT, "MASQ_FLOW_REFERENCE.md"), md.join("\n"));
for (const ex of EXAMPLES) fs.writeFileSync(path.join(OUT, "examples", ex.file), fileOf(ex.flow) + "\n");
console.log(`Wrote docs/claude-ai/MASQ_FLOW_REFERENCE.md (${total} actions, ${Math.round(md.join("\n").length / 1024)} KB) and ${EXAMPLES.length} example files.`);
