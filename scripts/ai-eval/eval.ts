// Grades the AI flow maker on real work. For each task × model: the real app models (createApp → FlowModel → AiModel)
// talk to the installed masq-core in a throwaway data folder, Claude builds the flow in a real browser profile on the
// local test site (site.py), the flow is saved, and then run for real the way the Run button does. The grade comes from
// that run alone (its outputs and what the site received), never from what Claude says.
//
// Costs real money (the person's own Claude key). See README.md.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createApp } from "../../desktop/src/app/AppModel";
import type { AppModel } from "../../desktop/src/app/AppModel";
import type { Backend, CoreEvent } from "../../desktop/src/backend";

const HERE = process.env.MASQ_EVAL_HERE ?? path.dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({
  options: {
    models: { type: "string", default: "claude-opus-5-5:medium" },
    tasks: { type: "string", default: "" },
    workers: { type: "string", default: "3" },
    repeat: { type: "string", default: "1" },
    out: { type: "string", default: path.join(HERE, "results", new Date().toISOString().replace(/[:.]/g, "-")) },
    work: { type: "string", default: path.join(os.tmpdir(), "masq-ai-eval") },
    core: { type: "string", default: "/Applications/Masq.app/Contents/MacOS/masq-core" },
    engines: { type: "string", default: path.join(os.homedir(), "Library/Application Support/Masq/engines") },
    budget: { type: "string", default: "3" },
    minutes: { type: "string", default: "15" },
    show: { type: "boolean", default: false },
  },
});

interface Task { id: string; ask: string; grade: Grade }
interface Grade {
  posts?: { form: string; fields: Record<string, string> }[];
  exact_posts?: boolean;
  list?: { count?: number; contains?: string[]; lacks?: string[] };
  text?: string;
  number?: number;
  bool?: boolean;
  /** Run the saved flow this many times; every run must pass (a site that differs between visits). */
  runs?: number;
  /** Then run it once more with this text swapped (a password made wrong): that run must fail. */
  guard?: { replace: string; with: string };
}
interface Result {
  task: string; model: string; effort: string; rep: number;
  pass: boolean; why: string; claimed: boolean;
  cost: number; secs: number; tools: number; toolErrors: number;
  runStatus: string; runError?: string; outputs?: unknown;
}

const allTasks: Task[] = JSON.parse(fs.readFileSync(path.join(HERE, "tasks.json"), "utf8"));
const picked = opt.tasks ? opt.tasks.split(",").map((t) => t.trim()) : allTasks.map((t) => t.id);
const tasks = allTasks.filter((t) => picked.includes(t.id));
const configs = opt.models!.split(",").map((m) => { const [model, effort = "medium"] = m.trim().split(":"); return { model, effort }; });
const jobs: { task: Task; model: string; effort: string; rep: number }[] = [];
for (let rep = 1; rep <= Number(opt.repeat); rep++) for (const c of configs) for (const task of tasks) jobs.push({ task, ...c, rep });

function claudeKey(): string {
  if (process.env.MASQ_EVAL_KEY) return process.env.MASQ_EVAL_KEY;
  const db = path.join(os.homedir(), "Library/Application Support/Masq/masq.db");
  return JSON.parse(execFileSync("sqlite3", ["-readonly", db, "SELECT value FROM settings WHERE key='settings'"]).toString()).claude_api_key;
}
const KEY = claudeKey();
if (!KEY.startsWith("sk-ant-")) throw new Error("No Claude key: save one in Masq's Settings → AI, or set MASQ_EVAL_KEY.");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (s: string | undefined, n = 400) => (s ?? "").replace(/\s+/g, " ").slice(0, n);
const hide = (s: string) => s.split(KEY).join("[key]");

class CoreBackend implements Backend {
  private next = 1;
  private pending = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
  private handlers = new Set<(e: CoreEvent) => void>();
  readonly proc: ChildProcess;
  constructor(home: string, log: fs.WriteStream) {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    this.proc = spawn(opt.core!, [], { env, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stderr!.on("data", (d) => log.write(hide(String(d))));
    readline.createInterface({ input: this.proc.stdout! }).on("line", (line) => {
      let m: { id?: number; ok?: boolean; result?: unknown; error?: string; event?: string; payload?: unknown };
      try { m = JSON.parse(line); } catch { return; }
      if (m.event !== undefined) { for (const h of this.handlers) h({ name: m.event, payload: m.payload }); return; }
      const p = this.pending.get(m.id!);
      if (!p) return;
      this.pending.delete(m.id!);
      if (m.ok) p.ok(m.result); else p.no(new Error(m.error));
    });
  }
  call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.next++;
    return new Promise((ok, no) => {
      this.pending.set(id, { ok, no });
      this.proc.stdin!.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  onEvent(h: (e: CoreEvent) => void): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }
}

// MARK: Grading

function money(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return undefined;
  const m = /^\s*[$€£]?\s*(-?[\d,]*\.?\d+)\s*$/.exec(v);
  return m ? Number(m[1].replace(/,/g, "")) : undefined;
}

function grade(g: Grade, status: string, outputs: Record<string, unknown>, posts: { form: string; fields: Record<string, string> }[]): [boolean, string] {
  if (status !== "ok") return [false, `run ${status}`];
  const values = Object.values(outputs ?? {});
  if (g.posts) {
    for (const want of g.posts) {
      const hit = posts.some((p) => p.form === want.form && Object.entries(want.fields).every(([k, v]) => String(p.fields[k] ?? "").trim() === v));
      if (!hit) return [false, `no ${want.form} post with ${JSON.stringify(want.fields)}; got ${JSON.stringify(posts).slice(0, 300)}`];
    }
    if (g.exact_posts) {
      for (const form of new Set(g.posts.map((p) => p.form))) {
        const n = posts.filter((p) => p.form === form).length, want = g.posts.filter((p) => p.form === form).length;
        if (n !== want) return [false, `${n} ${form} posts, wanted ${want}`];
      }
    }
  }
  if (g.list) {
    const ok = values.some((v) => {
      if (!Array.isArray(v)) return false;
      const t = JSON.stringify(v);
      return (g.list!.count === undefined || v.length === g.list!.count) && (g.list!.contains ?? []).every((s) => t.includes(s)) && !(g.list!.lacks ?? []).some((s) => t.includes(s));
    });
    if (!ok) return [false, `no output list like ${JSON.stringify(g.list)}; outputs ${JSON.stringify(outputs).slice(0, 300)}`];
  }
  if (g.text !== undefined && !values.some((v) => typeof v === "string" && v.trim().toLowerCase() === g.text!.toLowerCase())) {
    return [false, `no output "${g.text}"; outputs ${JSON.stringify(outputs).slice(0, 300)}`];
  }
  if (g.number !== undefined && !values.some((v) => { const n = money(v); return n !== undefined && Math.abs(n - g.number!) < 0.001; })) {
    return [false, `no output ${g.number}; outputs ${JSON.stringify(outputs).slice(0, 300)}`];
  }
  if (g.bool !== undefined && !values.some((v) => v === g.bool || (typeof v === "string" && ["yes", "true"].includes(v.trim().toLowerCase()) === g.bool))) {
    return [false, `no output ${g.bool}; outputs ${JSON.stringify(outputs).slice(0, 300)}`];
  }
  return [true, ""];
}

// MARK: A worker: its own data folder, core, browser profile and test site

async function worker(n: number, queue: typeof jobs, results: Result[]): Promise<void> {
  const home = path.join(opt.work!, `home-${n}`);
  const data = path.join(home, "Library/Application Support/Masq");
  fs.mkdirSync(path.join(home, "Library/Caches"), { recursive: true });
  if (!fs.existsSync(path.join(data, "engines"))) {
    fs.mkdirSync(data, { recursive: true });
    execFileSync("cp", ["-cR", opt.engines!, path.join(data, "engines")]); // APFS clones: no extra disk space
  }
  const port = 8800 + n;
  const postsLog = path.join(opt.work!, `posts-${n}.jsonl`);
  const site: ChildProcess = spawn("/usr/bin/python3", [path.join(HERE, "site.py"), String(port), postsLog], { stdio: "ignore" });
  const coreLog = fs.createWriteStream(path.join(opt.out!, `core-${n}.log`));
  const backend = new CoreBackend(home, coreLog);
  const app: AppModel = createApp(backend);
  try {
    await sleep(1000);
    await app.start().catch(() => undefined);
    // Headless unless --show: no windows popping up on the screen while it works (as Masq's own e2e tests do).
    const args = opt.show ? [] : ["--headless=new"];
    if (app.profiles.length === 0) {
      const f = await app.api.defaultProfile();
      await app.api.createProfile({ ...f, name: `Eval ${n}`, engine: "aliasmode-chromium", launch_args: args });
    } else if (JSON.stringify(app.profiles[0].launch_args) !== JSON.stringify(args)) {
      const { id, ...fields } = app.profiles[0];
      await app.api.updateProfile(id, { ...fields, launch_args: args });
    }
    await app.loadProfiles();
    for (let job = queue.shift(); job; job = queue.shift()) {
      results.push(await one(app, job, port, postsLog));
      fs.writeFileSync(path.join(opt.out!, "results.json"), JSON.stringify(results, null, 1));
    }
  } finally {
    try { await app.api.stopAll(); } catch { /* the core may be gone */ }
    await sleep(2000);
    backend.proc.stdin!.end();
    await sleep(3000);
    backend.proc.kill();
    site.kill();
    coreLog.end();
  }
}

async function one(app: AppModel, job: (typeof jobs)[number], port: number, postsLog: string): Promise<Result> {
  const { task, model, effort, rep } = job;
  const name = `${task.id}-${model.replace("claude-", "")}-${effort}-${rep}`;
  const log = fs.createWriteStream(path.join(opt.out!, `${name}.log`));
  const t0 = Date.now();
  const at = () => `${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s`;
  const say = (line: string) => log.write(`${at()} ${hide(line)}\n`);
  try { await app.api.stopAll(); } catch { /* none open */ }
  const s = await app.api.getSettings();
  await app.api.saveSettings({ ...s, claude_api_key: KEY, ai_model: model, ai_effort: effort, ai_ask_first: false, ai_budget: Number(opt.budget) });
  const ask = task.ask.replaceAll("{SITE}", `http://127.0.0.1:${port}`);
  const ai = app.flows.ai;
  app.flows.createFlowWithAI(ask);
  const shown = new Map<string, string>();
  let started = false;
  let pausedSince: number | undefined;
  const limit = Date.now() + Number(opt.minutes) * 60_000;
  while (Date.now() < limit) {
    await sleep(500);
    for (const it of ai.items) {
      let line = "";
      if (it.kind === "user") line = `USER ${it.text}`;
      else if (it.kind === "text") line = it.live ? "" : `CLAUDE ${it.text}`;
      else if (it.kind === "note") line = it.text ? `note ${short(it.text)}` : "";
      else if (it.kind === "tool") line = it.state === "running" ? "" : `tool ${it.label} [${it.state}] ${short(it.detail, 300)}`;
      else if (it.kind === "change") line = `CHANGE ${it.flowName}: +${it.added} ~${it.changed} -${it.removed} ${short(it.summary)}`;
      else if (it.kind === "question") line = `QUESTION ${it.question} ${JSON.stringify(it.options)} -> ${it.answer ?? ""}`;
      else if (it.kind === "approval") line = `APPROVAL ${it.title} -> ${it.answer ?? ""}`;
      else line = `${it.kind.toUpperCase()} ${it.text} ${(it as { action?: string }).action ?? ""}`;
      if (line && shown.get(it.id) !== line) { shown.set(it.id, line); say(line); }
    }
    if (ai.waiting) {
      const w = ai.items.find((x) => x.id === ai.waiting!.item);
      if (w?.kind === "approval") ai.approve(w.id, "always");
      else if (w?.kind === "question") ai.answer(w.id, "Yes, go ahead. It's my own test site: you may send, sign in and test anything there, as often as you need.");
    }
    // A pause step (Claude adds one before a send) or a bot check stops a try until someone presses Resume: as a
    // person watching would, after a moment.
    if (ai.paused && Date.now() - (pausedSince ??= Date.now()) > 3000) {
      say("RESUME (as the person would)");
      ai.resume();
      pausedSince = undefined;
    } else if (!ai.paused) pausedSince = undefined;
    if (ai.busy) started = true;
    if (started && !ai.busy && !ai.waiting) break;
  }
  if (ai.busy) { say("TIMEOUT: stopping the chat"); ai.stop(); }
  const secs = (Date.now() - t0) / 1000;
  const tools = ai.items.filter((i) => i.kind === "tool");
  const last = [...ai.items].reverse().find((i) => i.kind === "text" || i.kind === "error" || i.kind === "refused");
  const claimed = last?.kind === "text";
  const cost = ai.spent;
  say(`chat done: $${cost.toFixed(4)}`);

  let runStatus = "not run", runError: string | undefined, outputs: Record<string, unknown> = {};
  let pass = false, why = "";
  try {
    const saved = await app.flows.save();
    const draft = app.flows.draft!;
    fs.writeFileSync(path.join(opt.out!, `${name}.flow.json`), hide(JSON.stringify(draft, null, 1)));
    if (!saved) throw new Error("the flow didn't save");
    [pass, why] = [true, ""];
    // The saved flow, run for real (more than once when the site changes between visits).
    for (let n = 1; n <= (task.grade.runs ?? 1) && pass; n++) {
      const got = await realRun(app, draft, postsLog, say);
      ({ status: runStatus, error: runError, outputs } = got);
      [pass, why] = grade(task.grade, got.status, got.outputs, got.posts);
      if (!pass && n > 1) why = `run ${n}: ${why}`;
    }
    // The same flow with a wrong value (a password) must fail, not carry on as if it worked.
    if (pass && task.grade.guard) {
      const g = task.grade.guard;
      const wrong = JSON.parse(JSON.stringify(draft).split(g.replace).join(g.with));
      const got = await realRun(app, wrong, postsLog, say);
      if (got.status !== "failed") [pass, why] = [false, `with ${g.replace} changed to ${g.with} the run was ${got.status}, not failed`];
    }
  } catch (e) {
    runError = (e as Error).message;
    [pass, why] = [false, `run error: ${runError}`];
    say(`RUN ERROR ${runError}`);
  }
  say(`GRADE ${pass ? "PASS" : "FAIL"} ${why}`);
  log.end();
  ai.reset();
  const r: Result = { task: task.id, model, effort, rep, pass, why, claimed, cost, secs, tools: tools.length, toolErrors: tools.filter((t) => t.kind === "tool" && t.state === "error").length, runStatus, runError, outputs };
  console.log(`${pass ? "PASS" : "FAIL"} ${name.padEnd(36)} $${cost.toFixed(3).padStart(6)} ${secs.toFixed(0).padStart(4)}s ${String(tools.length).padStart(3)} tools${pass ? "" : `  ${short(why, 160)}`}`);
  return r;
}

/** Runs a flow for real, as the Run button does, pressing Resume when it pauses, and reads what the site received. */
async function realRun(app: AppModel, flow: unknown, postsLog: string, say: (s: string) => void) {
  try { await app.api.stopAll(); } catch { /* none open */ }
  fs.writeFileSync(postsLog, "");
  let resumes = 0;
  const runId = await app.api.runFlow({ flow: flow as never, profile_ids: [app.profiles[0].id], phone_ids: [], cloud_ids: [], concurrency: 1, keep_open: false });
  let run: { status: string; items: { status: string; error?: { message?: string } | null; outputs?: Record<string, unknown> }[] } | undefined;
  for (let i = 0; i < 300; i++) {
    await sleep(1000);
    run = (await app.api.getRun(runId)) as unknown as typeof run;
    if (!["running", "queued", "starting"].includes(String(run!.status))) break;
    if (run!.items[0]?.status === "paused") {
      say("RESUME the real run (as the person would)");
      resumes++;
      await app.api.controlRun(runId, app.profiles[0].id, "resume");
    }
  }
  const item = run?.items[0];
  const status = item?.status ?? String(run?.status);
  const error = item?.error?.message ?? undefined;
  const outputs = item?.outputs ?? {};
  const posts: { form: string; fields: Record<string, string> }[] = fs.readFileSync(postsLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  say(`REAL RUN ${status}${resumes ? ` (resumed ${resumes}x)` : ""} ${error ?? ""} outputs=${short(JSON.stringify(outputs), 600)} posts=${short(JSON.stringify(posts), 600)}`);
  return { status, error, outputs, posts };
}

// MARK: Main

fs.mkdirSync(opt.out!, { recursive: true });
fs.mkdirSync(opt.work!, { recursive: true });
console.log(`${jobs.length} chats: ${configs.map((c) => `${c.model}:${c.effort}`).join(", ")} × ${tasks.map((t) => t.id).join(", ")}${Number(opt.repeat) > 1 ? ` × ${opt.repeat}` : ""} → ${opt.out}`);
const results: Result[] = [];
const queue = [...jobs];
await Promise.all(Array.from({ length: Math.min(Number(opt.workers), jobs.length) }, (_, i) => worker(i + 1, queue, results)));

console.log("\nmodel:effort                      pass   false ok   cost    avg $   avg s");
for (const c of configs) {
  const rs = results.filter((r) => r.model === c.model && r.effort === c.effort);
  const passed = rs.filter((r) => r.pass).length;
  const falseOk = rs.filter((r) => !r.pass && r.claimed).length;
  const cost = rs.reduce((a, r) => a + r.cost, 0);
  console.log(`${`${c.model}:${c.effort}`.padEnd(32)} ${`${passed}/${rs.length}`.padStart(6)} ${String(falseOk).padStart(9)} ${`$${cost.toFixed(2)}`.padStart(7)} ${`$${(cost / Math.max(1, rs.length)).toFixed(3)}`.padStart(8)} ${(rs.reduce((a, r) => a + r.secs, 0) / Math.max(1, rs.length)).toFixed(0).padStart(6)}`);
}
console.log(`\nfalse ok: Claude said it worked, the real run didn't. Logs and flows: ${opt.out}`);
process.exit(0);
