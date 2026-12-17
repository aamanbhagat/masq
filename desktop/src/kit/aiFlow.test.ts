import Anthropic from "@anthropic-ai/sdk";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyEdits, catalogReference, claudeError, claudeErrorInSettings, costOf, costOfReply, describeChanges, dollars, EditError, emptySecrets, flowForAI, formProblems, Stash, trialFlow } from "./aiFlow.ts";
import { Catalog } from "./catalog.ts";
import { findStep, makeStep, newFlow, walk, type Flow, type Step } from "./flowTree.ts";

const cat = Catalog.shared;

function sample(): Flow {
  const f = newFlow("Sign in");
  f.id = "f1";
  f.vars = [{ name: "email", type: "text", default: "a@b.c" }, { name: "password", type: "secret", default: "hunter2" }];
  f.steps = [
    makeStep({ id: "go", type: "goto", p: { url: "https://example.com", wait: "load" } }),
    makeStep({ id: "em", type: "type", p: { target: { by: [{ label: "Email", exact: true }] }, text: "{{ email }}" } }),
    makeStep({
      id: "chk", type: "if",
      branches: [{ k: "then", cond: { rows: [{ op: "exists", target: "#captcha" }] }, steps: [makeStep({ id: "ps", type: "pause", p: { message: "Solve it" } })] }],
    }),
  ];
  return f;
}

const ids = (steps: Step[]) => walk(steps).map((s) => s.id);

describe("catalogReference", () => {
  test("names every action the builder offers, with fields and branches", () => {
    const text = catalogReference(cat);
    assert.match(text, /- goto: .*url \(text/);
    assert.match(text, /- if: .*Branches: then \(cond\), elif \(cond, many, optional\), else \(optional\)/);
    assert.match(text, /- ai: Ask AI/);
    assert.match(text, /Condition operators/);
    for (const a of cat.actions) if (a.hidden !== true) assert.ok(text.includes(`- ${a.type}: `), a.type);
    assert.equal(text, catalogReference(cat), "the same text each time, so it caches");
  });
});

describe("Stash", () => {
  test("pictures and secret values are markers to Claude and come back on apply", () => {
    const f = sample();
    const png = "iVBORw0KGgo" + "A".repeat(200);
    f.steps.push(makeStep({ id: "pic", type: "image", p: { image: { png, threshold: 0.8 } } }));
    const stash = new Stash();
    const seen = JSON.stringify(flowForAI(f, stash));
    assert.ok(!seen.includes(png));
    assert.ok(!seen.includes("hunter2"));
    assert.ok(seen.includes("[secret #1]"));
    assert.ok(seen.includes("[picture #2]"));
    assert.ok(seen.includes("a@b.c"), "plain defaults stay");
    // Claude sends the step back with the marker; it is the picture again.
    const r = applyEdits(f, [{ op: "update", id: "pic", p: { image: { png: "[picture #2]", threshold: 0.9 } } }], cat, stash);
    const step = findStep(r.flow.steps, "pic");
    assert.deepEqual(step?.p.image, { png, threshold: 0.9 });
    const r2 = applyEdits(f, [{ op: "flow", vars: [{ name: "password", type: "secret", default: "[secret #1]" }] }], cat, stash);
    assert.equal(r2.flow.vars[0].default, "hunter2");
  });

  test("a secret's value can't be moved to where Claude would see it", () => {
    const f = sample();
    const stash = new Stash();
    flowForAI(f, stash);
    const typed = [{ op: "update", id: "em", p: { text: "[secret #1]" } }];
    assert.throws(() => applyEdits(f, typed, cat, stash), (e: Error) => e instanceof EditError && /Edit 1 \(update\): .*\{\{ name \}\}/.test(e.message));
    assert.throws(() => applyEdits(f, [{ op: "flow", vars: [{ name: "password", type: "text", default: "[secret #1]" }] }], cat, stash), /its type stays "secret"/);
  });

  test("an unknown marker is left as text", () => {
    const s = new Stash();
    assert.equal(s.restore("[picture #9]"), "[picture #9]");
  });
});

describe("applyEdits", () => {
  test("adds after a step, with the action's defaults and a fresh id", () => {
    const r = applyEdits(sample(), [{ op: "add", after: "go", steps: [{ type: "wait", p: { seconds: "2-4" } }] }], cat);
    const list = r.flow.steps.map((s) => s.type);
    assert.deepEqual(list, ["goto", "wait", "type", "if"]);
    assert.equal(r.added.length, 1);
    assert.deepEqual(r.changed, []);
    assert.ok(!["go", "em", "chk", "ps"].includes(r.added[0]));
  });

  test("values written beside type go into p", () => {
    const r = applyEdits(sample(), [{ op: "add", steps: [{ type: "goto", url: "https://x.io" }] }], cat);
    const s = r.flow.steps[r.flow.steps.length - 1];
    assert.equal(s.p.url, "https://x.io");
    assert.equal(s.p.wait, "load", "default filled in");
  });

  test("adds inside a block, making an optional branch it doesn't have yet", () => {
    const r = applyEdits(sample(), [{ op: "add", inside: "chk", branch: "else", steps: [{ type: "log", p: { message: "fine" } }] }], cat);
    const chk = findStep(r.flow.steps, "chk");
    assert.deepEqual(chk?.branches?.map((b) => b.k), ["then", "else"]);
    assert.equal(chk?.branches?.[1].steps.length, 1);
    assert.ok(r.changed.includes("chk"));
  });

  test("a block with its branches and nested steps", () => {
    const r = applyEdits(sample(), [{
      op: "add", after: "em", steps: [{
        type: "loop", p: { mode: "times", count: 3 },
        branches: [{ k: "body", steps: [{ type: "click", p: { target: { role: "button", name: "Next" } } }] }],
      }],
    }], cat);
    const loop = r.flow.steps[2];
    assert.equal(loop.type, "loop");
    const click = loop.branches?.[0].steps[0];
    assert.deepEqual(click?.p.target, { by: [{ role: "button", name: "Next" }] }, "a single way is put in a list");
    assert.equal(r.added.length, 2);
  });

  test("update merges values, null takes one out, and note/disabled/on_error", () => {
    const r = applyEdits(sample(), [{ op: "update", id: "go", p: { wait: "dom" }, note: "start", on_error: { mode: "retry", attempts: 3 } }], cat);
    const go = findStep(r.flow.steps, "go");
    assert.equal(go?.p.url, "https://example.com");
    assert.equal(go?.p.wait, "dom");
    assert.equal(go?.note, "start");
    assert.deepEqual(go?.on_error, { mode: "retry", attempts: 3 });
    assert.deepEqual(r.changed, ["go"]);
    const r2 = applyEdits(r.flow, [{ op: "update", id: "go", p: { wait: null }, note: null }], cat);
    const go2 = findStep(r2.flow.steps, "go");
    assert.equal(go2?.p.wait, undefined);
    assert.equal(go2?.note, undefined);
  });

  test("delete, move and replace", () => {
    let r = applyEdits(sample(), [{ op: "delete", ids: ["ps"] }], cat);
    assert.deepEqual(r.removed, ["ps"]);
    r = applyEdits(sample(), [{ op: "move", ids: ["go"], after: "chk" }], cat);
    assert.deepEqual(r.flow.steps.map((s) => s.id), ["em", "chk", "go"]);
    assert.deepEqual(r.changed, ["go"]);
    r = applyEdits(sample(), [{ op: "replace", id: "chk", step: { type: "if", branches: [{ k: "then", cond: { rows: [{ op: "visible", target: "#x" }] }, steps: [{ id: "ps", type: "pause", p: { message: "Look" } }] }] } }], cat);
    assert.ok(findStep(r.flow.steps, "ps"), "an inner step can keep its id");
    assert.deepEqual(r.added, []);
    assert.deepEqual(r.changed.sort(), ["chk", "ps"]);
  });

  test("update with whole branches keeps the ids of the steps sent back in them", () => {
    // Claude sends a block's branches back with the inner steps' ids, as it was shown them.
    const r = applyEdits(sample(), [{
      op: "update", id: "chk",
      branches: [{ k: "then", cond: { rows: [{ op: "exists", target: "#captcha" }] }, steps: [{ id: "ps", type: "pause", p: { message: "Solve it, then Resume" } }] }, { k: "else", steps: [{ type: "log", p: { message: "No check" } }] }],
    }], cat);
    assert.equal(findStep(r.flow.steps, "ps")?.p.message, "Solve it, then Resume");
    assert.deepEqual(r.removed, []);
    assert.deepEqual(r.changed.sort(), ["chk", "ps"]);
    assert.equal(r.added.length, 1);
    // An id still used elsewhere in the flow is not taken by a step in the new branches.
    const r2 = applyEdits(sample(), [{ op: "update", id: "chk", branches: [{ k: "then", steps: [{ id: "go", type: "pause", p: { message: "x" } }] }] }], cat);
    assert.equal(new Set(ids(r2.flow.steps)).size, ids(r2.flow.steps).length, "ids stay unique");
  });

  test("a move into itself is refused", () => {
    assert.throws(() => applyEdits(sample(), [{ op: "move", ids: ["chk"], inside: "chk" }], cat), EditError);
  });

  test("branch edits", () => {
    let r = applyEdits(sample(), [{ op: "add_branch", id: "chk", k: "elif", cond: { rows: [{ left: "{{ email }}", op: "empty" }] } }], cat);
    assert.deepEqual(findStep(r.flow.steps, "chk")?.branches?.map((b) => b.k), ["then", "elif"]);
    r = applyEdits(r.flow, [{ op: "set_branch", id: "chk", branch: "elif", cond: { rows: [{ left: "{{ email }}", op: "not_empty" }] } }], cat);
    assert.equal((findStep(r.flow.steps, "chk")?.branches?.[1].cond as { rows: { op: string }[] }).rows[0].op, "not_empty");
    r = applyEdits(r.flow, [{ op: "remove_branch", id: "chk", branch: "elif" }], cat);
    assert.deepEqual(findStep(r.flow.steps, "chk")?.branches?.map((b) => b.k), ["then"]);
    assert.throws(() => applyEdits(r.flow, [{ op: "remove_branch", id: "chk", branch: "then" }], cat), /always has/);
    assert.throws(() => applyEdits(sample(), [{ op: "add_branch", id: "chk", k: "else" }, { op: "add_branch", id: "chk", k: "else" }], cat), /only one "else"/);
  });

  test("flow settings, vars, inputs", () => {
    const r = applyEdits(sample(), [{ op: "flow", name: "Log in", settings: { pace: "careful" }, inputs: ["email"], vars: [{ name: "email", type: "text" }] }], cat);
    assert.equal(r.flow.name, "Log in");
    assert.equal(r.flow.settings.pace, "careful");
    assert.deepEqual(r.flow.inputs, ["email"]);
    assert.throws(() => applyEdits(sample(), [{ op: "flow", settings: { pace: "fast" } }], cat), /careful, normal, quick or distracted/);
    assert.throws(() => applyEdits(sample(), [{ op: "flow", vars: [{ name: "1x" }] }], cat), EditError);
  });

  test("replace_all builds a whole flow", () => {
    const r = applyEdits(newFlow("x"), [{ op: "replace_all", steps: [{ type: "goto", p: { url: "https://a.b" } }, { type: "wait", p: { seconds: 2 } }] }], cat);
    assert.equal(r.flow.steps.length, 2);
    assert.equal(r.added.length, 2);
  });

  test("all or nothing: a bad edit later in the batch leaves the flow alone, and says which", () => {
    const f = sample();
    const before = JSON.stringify(f);
    assert.throws(() => applyEdits(f, [{ op: "delete", ids: ["go"] }, { op: "update", id: "nope", p: {} }], cat), /Edit 2 \(update\): there is no step "nope"/);
    assert.equal(JSON.stringify(f), before);
  });

  test("helpful refusals: unknown action, wrong choice, bad variable name, bad target, bad operator", () => {
    assert.throws(() => applyEdits(sample(), [{ op: "add", steps: [{ type: "navigate" }] }], cat), /no action "navigate"/);
    assert.throws(() => applyEdits(sample(), [{ op: "add", steps: [{ type: "clicky" }] }], cat), /Did you mean .*click/);
    assert.throws(() => applyEdits(sample(), [{ op: "update", id: "go", p: { wait: "forever" } }], cat), /isn't a choice here.*"load"/);
    assert.throws(() => applyEdits(sample(), [{ op: "add", steps: [{ type: "set", p: { name: "my var", value: "1" } }] }], cat), /isn't a variable name/);
    assert.throws(() => applyEdits(sample(), [{ op: "add", steps: [{ type: "click", p: { target: { by: [{ nth: 2 }] } } }] }], cat), /each way of finding/);
    assert.throws(() => applyEdits(sample(), [{ op: "add", steps: [{ type: "if", branches: [{ k: "then", cond: { rows: [{ left: "a", op: "equals", right: "b" }] } }] }] }], cat), /no operator "equals"/);
    assert.throws(() => applyEdits(sample(), [{ op: "add", steps: [{ type: "goto", branches: [] }] }], cat), /isn't a block/);
  });

  test("unknown fields are dropped with a warning, and {{ }} around a variable name is taken off", () => {
    const r = applyEdits(sample(), [{ op: "add", steps: [{ type: "set", p: { name: "{{ count }}", value: "1", colour: "red" } }] }], cat);
    const s = r.flow.steps[r.flow.steps.length - 1];
    assert.equal(s.p.name, "count");
    assert.equal(s.p.colour, undefined);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /no "colour"/);
  });

  test("an element condition takes the element from left too", () => {
    const r = applyEdits(sample(), [{ op: "set_branch", id: "chk", branch: "then", cond: { rows: [{ op: "visible", left: "#cap" }] } }], cat);
    const row = (findStep(r.flow.steps, "chk")?.branches?.[0].cond as { rows: Record<string, unknown>[] }).rows[0];
    assert.equal(row.target, "#cap");
    assert.equal(row.left, undefined);
  });

  test("ids Claude gives are kept when free, and replaced when taken", () => {
    const r = applyEdits(sample(), [{ op: "add", steps: [{ id: "login", type: "wait" }, { id: "go", type: "wait" }] }], cat);
    assert.ok(ids(r.flow.steps).includes("login"));
    assert.equal(ids(r.flow.steps).filter((x) => x === "go").length, 1);
  });
});

describe("describeChanges", () => {
  test("inner changes count only on the inner step", () => {
    const a = sample().steps;
    const r = applyEdits(sample(), [{ op: "update", id: "ps", p: { message: "Now" } }], cat);
    assert.deepEqual(describeChanges(a, r.flow.steps), { added: [], changed: ["ps"], removed: [] });
  });
});

describe("formProblems", () => {
  test("finds a choice that isn't one and an unknown action", () => {
    const f = sample();
    f.steps[0].p.wait = "slow";
    f.steps.push(makeStep({ id: "zz", type: "teleport" }));
    const probs = formProblems(f, cat);
    assert.deepEqual(probs.map((p) => p.step), ["go", "zz"]);
    assert.deepEqual(formProblems(sample(), cat), []);
  });
});

describe("emptySecrets", () => {
  function withPassword(v: Partial<import("./flowTree.ts").FlowVar>): Flow {
    const f = sample();
    f.vars = [{ name: "password", type: "secret", ...v }];
    f.steps.push(makeStep({ id: "pw", type: "type", p: { target: { by: [{ css: "#pass" }] }, text: "{{ password }}" } }));
    return f;
  }
  test("a used secret with no value is reported", () => {
    assert.equal(emptySecrets(withPassword({})).length, 1);
    assert.equal(emptySecrets(withPassword({ default: "" })).length, 1);
    assert.match(emptySecrets(withPassword({}))[0].message, /password has no value/);
  });
  test("a value, an input, per-profile values or no use: nothing to report", () => {
    assert.deepEqual(emptySecrets(withPassword({ default: "demo123" })), []);
    assert.deepEqual(emptySecrets(withPassword({ default: "[secret #1]" })), []);
    assert.deepEqual(emptySecrets(withPassword({ per_profile: true })), []);
    const input = withPassword({});
    input.inputs = ["password"];
    assert.deepEqual(emptySecrets(input), []);
    const unused = withPassword({});
    unused.steps = unused.steps.filter((s) => s.id !== "pw");
    assert.deepEqual(emptySecrets(unused), []);
    const other = withPassword({});
    other.vars.push({ name: "password2", type: "secret" });
    assert.equal(emptySecrets(other).length, 1, "password2 isn't used: {{ password }} doesn't count for it");
  });
});

describe("cost", () => {
  test("list prices, cache writes at 1.25x, cache reads cheap", () => {
    const c = costOf("claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
    assert.equal(c.toFixed(2), "6.00");
    assert.equal(costOf("claude-sonnet-5-5", { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000 }).toFixed(2), "2.50");
    assert.equal(costOf("claude-opus-5-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }).toFixed(2), "0.20");
    assert.equal(costOf("claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 0 }).toFixed(2), "0.10");
    assert.equal(costOf("claude-opus-4-8", { input_tokens: 1_000_000, output_tokens: 0 }).toFixed(2), "5.00", "a fallback model at its own price");
    assert.equal(dollars(0.004), "<$0.01");
    assert.equal(dollars(1.5), "$1.50");
  });
});

describe("costOfReply", () => {
  test("a reply another model finished costs both models' parts, each at its own price", () => {
    const usage = {
      input_tokens: 1_000_000, output_tokens: 0, // the top level is only the last model's part
      iterations: [
        { type: "message", model: "claude-opus-5-5", input_tokens: 1_000_000, output_tokens: 100_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 1_000_000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      ],
    };
    assert.equal(costOfReply("claude-opus-4-8", usage).toFixed(2), "11.00");
  });

  test("without a breakdown, the top level at the reply's model", () => {
    assert.equal(costOfReply("claude-sonnet-5-5", { input_tokens: 1_000_000, output_tokens: 0, iterations: null }).toFixed(2), "2.00");
    assert.equal(costOfReply("claude-sonnet-5-5", { input_tokens: 1_000_000, output_tokens: 0, iterations: [{ type: "message", model: null, input_tokens: 500_000, output_tokens: 0 }] }).toFixed(2), "1.00");
  });
});

describe("claudeError", () => {
  const err = (status: number, type: string, message: string) => Anthropic.APIError.generate(status, { type: "error", error: { type, message } }, undefined, new Headers());

  test("each kind of failure in plain words, the key never in them", () => {
    assert.match(claudeError(err(401, "authentication_error", "invalid x-api-key")), /didn't accept the API key/);
    assert.match(claudeError(err(402, "billing_error", "Your credit balance is too low")), /out of credit/);
    assert.match(claudeError(err(400, "invalid_request_error", "Your credit balance is too low to access the API")), /out of credit/);
    assert.match(claudeError(err(429, "rate_limit_error", "slow down")), /Too many requests/);
    assert.match(claudeError(err(529, "overloaded_error", "Overloaded")), /overloaded/);
    assert.match(claudeError(err(500, "api_error", "boom")), /had a problem/);
    assert.match(claudeError(err(413, "request_too_large", "too big")), /New Chat/);
    assert.match(claudeError(err(400, "invalid_request_error", "prompt is too long: 1200000 tokens > 1000000 maximum")), /New Chat/);
    assert.equal(claudeError(err(400, "invalid_request_error", "messages.0: bad")), "Claude couldn't take the request: messages.0: bad");
    assert.match(claudeError(err(404, "not_found_error", "model: claude-x")), /can't find that model/);
    assert.match(claudeError(new Anthropic.APIConnectionError({ message: "fetch failed" })), /Couldn't reach Claude/);
    const garbled = claudeError(new Anthropic.AnthropicError('Unable to parse tool parameter JSON from model. JSON: {"ops": [' + "x".repeat(5000)));
    assert.match(garbled, /garbled/);
    assert.ok(garbled.length < 100, "the broken input isn't shown");
  });

  test("the fix is in Settings for a key or a model it may not use", () => {
    assert.equal(claudeErrorInSettings(err(401, "authentication_error", "x")), true);
    assert.equal(claudeErrorInSettings(err(403, "permission_error", "x")), true);
    assert.equal(claudeErrorInSettings(err(404, "not_found_error", "x")), true);
    assert.equal(claudeErrorInSettings(err(429, "rate_limit_error", "x")), false);
  });
});

describe("trialFlow", () => {
  test("steps tried on their own: in the flow's order, with the flow's blocks, and no stop points even inside", () => {
    const f = sample();
    f.steps = [
      makeStep({ id: "def", type: "define", p: { name: "Login" } }),
      ...f.steps.map((s) => (s.id === "go" ? { ...s, stop_here: true } : s)),
    ];
    const chk = findStep(f.steps, "chk");
    if (chk?.branches) chk.branches[0].steps[0].stop_here = true; // a stop point inside the block
    const t = trialFlow(f, ["chk", "go"]);
    assert.deepEqual(t.steps.map((s) => s.id), ["def", "go", "chk"]);
    assert.ok(walk(t.steps).every((s) => s.stop_here === undefined), "no stop point left, nested ones included");
    assert.equal(findStep(f.steps, "ps")?.stop_here, true, "the flow itself keeps them");
    assert.equal(trialFlow(f, undefined), f, "the whole flow is tried with the person's stop points");
    assert.throws(() => trialFlow(f, ["nope"]), EditError);
  });
});

describe("loose edits a smaller model writes", () => {
  const empty = () => {
    const f = newFlow("Trial");
    f.id = "f_trial";
    return f;
  };
  test("the list sent as JSON text, an edit named by its key, and \"step\" for \"steps\"", () => {
    const text = JSON.stringify([{ op: "add", at_start: true, step: { id: "g", type: "goto", p: { url: "https://www.google.com" } } }]);
    let r = applyEdits(empty(), text, cat);
    assert.deepEqual(r.flow.steps.map((s) => [s.id, s.type, s.p.url]), [["g", "goto", "https://www.google.com"]]);
    r = applyEdits(empty(), [{ replace_all: { steps: [{ type: "goto", p: { url: "https://a.example" } }, { type: "press", p: { keys: "Enter" } }] } }], cat);
    assert.deepEqual(r.flow.steps.map((s) => s.type), ["goto", "press"]);
    // The edit's own id and p belong to its one step (as the local model wrote it).
    r = applyEdits(empty(), [{ at_start: true, id: "g", op: "add", p: { url: "https://www.google.com" }, step: { type: "goto" } }], cat);
    assert.deepEqual(r.flow.steps.map((s) => [s.id, s.p.url]), [["g", "https://www.google.com"]]);
  });
  test("an edit list escaped twice, or as text that isn't JSON", () => {
    const once = JSON.stringify([{ op: "add", steps: [{ type: "goto", p: { url: "https://c.example" } }] }]);
    assert.equal(applyEdits(empty(), JSON.stringify(once), cat).flow.steps[0].p.url, "https://c.example");
    assert.equal(applyEdits(empty(), once.replace(/"/g, '\\"'), cat).flow.steps[0].p.url, "https://c.example");
    assert.throws(() => applyEdits(empty(), "[{op: add", cat), /not text/);
  });
  test("extra closing brackets after the list are dropped; a bracket missing inside is still refused", () => {
    const once = JSON.stringify([{ op: "add", steps: [{ type: "goto", p: { url: "https://d.example" } }] }]);
    assert.equal(applyEdits(empty(), once + "]}]", cat).flow.steps[0].p.url, "https://d.example");
    assert.equal(applyEdits(empty(), (once + "}]").replace(/"/g, '\\"'), cat).flow.steps[0].p.url, "https://d.example");
    // As the local model wrote it: the step's "}" left out after its "p".
    const missing = '[{"op":"add","steps":[{"p":{"url":"https://e.example"},"type":"goto"},{"p":{"text":"x","type":"type"},{"p":{"keys":"Enter"},"type":"press"}]}]';
    assert.throws(() => applyEdits(empty(), missing, cat), /every \{ and \[ is closed once/);
    assert.throws(() => applyEdits(empty(), once + "]} extra", cat), /not text/);
  });
  test("an action named as the edit, a bare step, and a step wrapped in \"step\"", () => {
    let r = applyEdits(sample(), [{ op: "press", after: "go", p: { keys: "Enter" } }], cat);
    assert.deepEqual(r.flow.steps.slice(0, 2).map((s) => s.type), ["goto", "press"]);
    r = applyEdits(sample(), [{ type: "press", p: { keys: "Tab" }, after: "2" }], cat);
    const added = r.flow.steps[r.flow.steps.length - 1];
    assert.deepEqual([added.type, added.after], ["press", "2"]);   // a number there is the step's pause
    r = applyEdits(empty(), [{ op: "add", steps: [{ id: "t", p: { text: "{{ q }}", clear: true }, step: { target: { by: [{ placeholder: "Search" }] }, type: "type" } }] }], cat);
    assert.deepEqual([r.flow.steps[0].type, r.flow.steps[0].p.text, (r.flow.steps[0].p.target as { by: unknown[] }).by], ["type", "{{ q }}", [{ placeholder: "Search" }]]);
    r = applyEdits(empty(), [{ op: "add", steps: [{ type: "goto", params: { url: "https://b.example" } }] }], cat);
    assert.equal(r.flow.steps[0].p.url, "https://b.example");
  });
  test("a step's \"after\" naming a step is a place, not a pause: left out with a word", () => {
    const r = applyEdits(sample(), [{ op: "add", steps: [{ type: "press", p: { keys: "Enter" }, after: "go" }] }], cat);
    const added = r.flow.steps[r.flow.steps.length - 1];
    assert.equal(added.after, undefined);
    assert.match(r.warnings.join(" "), /a pause in seconds/);
  });
  test("a target in the wrong form says what the right one looks like", () => {
    assert.throws(() => applyEdits(empty(), [{ op: "add", steps: [{ type: "click", p: { target: { by: ["placeholder"] } } }] }], cat), /For example \{"by": \[\{"placeholder": "Search"\}/);
  });
});
