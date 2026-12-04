// Development only: a stand-in for the Rust core, so the screens can be opened with `npm run dev` in an
// ordinary browser (no Tauri window). It keeps flows in memory and plays a pretend run. Never part of the app:
// main.tsx loads it only in a dev server outside Tauri.
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Flow, Step } from "./flow/tree";

const profile = (id: string, name: string, engine: string, seed: number) => ({
  id, name, engine, group_id: null, fingerprint_seed: seed, proxy: "", timezone: "", locale: "", geoip: true, screen_w: 1512, screen_h: 982, gpu_mode: "auto",
  gpu_vendor: "", gpu_renderer: "", humanize: false, human_preset: "default", auto_launch: false, capture_preview: false, restore_tabs: true, allow_3p_cookies: false,
  transparent_proxy: false, portable_cookies: false, search_engine: "google", tags: [], extension_paths: [], launch_args: [], start_urls: [], notes: "",
  user_data_dir: "/tmp/" + id, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", last_launched_at: null,
});
const profiles = [profile("p1", "Shop A", "aliasmode-chromium", 48213), profile("p2", "Shop B", "clearcote", 71590), profile("p3", "Reader", "aliasmode-firefox", 30377)];
const statuses: Record<string, unknown> = { p1: { id: "p1", status: "running", cdp_ws: null, cdp_http: null, error: null, license_key: null, progress: null } };
let flows: Flow[] = [];
let n = 0;
const runs: Record<string, unknown>[] = [];
const settings = { license_keys: [], release_channel: "stable", clearcote_keys: [], python_path: "python3", api_enabled: false, api_port: 35100, api_token: "dev", global_vars: { site: "https://example.com" } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function* walk(steps: Step[]): Generator<Step> { for (const s of steps) { yield s; for (const b of s.branches ?? []) yield* walk(b.steps); } }

async function play(runId: string, flow: Flow, ids: string[]) {
  const run = { id: runId, flow_id: flow.id, flow_name: flow.name, trigger: "manual", started_at: new Date().toISOString(), ended_at: null as string | null, status: "running", concurrency: 3, flow,
    items: ids.map((id) => ({ profile_id: id, profile_name: profiles.find((p) => p.id === id)?.name ?? id, status: "queued", note: null as string | null, error: null as unknown, step: null as string | null,
      started_at: null, ended_at: null, steps_run: 0, log: [] as unknown[], outputs: {}, screenshot: null })) };
  runs.unshift(run);
  await emit("runs-changed", runId);
  for (const item of run.items) {
    item.status = "running";
    await emit("runs-changed", runId);
    for (const s of walk(flow.steps)) {
      if (run.status !== "running") break;
      item.step = s.id; item.steps_run++;
      await emit("flow-event", { run: runId, profile: item.profile_id, event: { t: "step_start", step: s.id, kind: s.type } });
      await wait(350);
      const bad = s.type === "fail";
      if (s.type === "read_text" && s.p.into) await emit("flow-event", { run: runId, profile: item.profile_id, event: { t: "vars", changed: { [String(s.p.into)]: "Lamp, $30" } } });
      await emit("flow-event", { run: runId, profile: item.profile_id, event: { t: "step_end", step: s.id, status: bad ? "failed" : "ok", ms: 350, ...(bad ? { error: String(s.p.message || "Failed on purpose.") } : {}) } });
      if (bad) { item.status = "failed"; item.error = { type: "failed", message: String(s.p.message || "Failed on purpose."), step: s.id }; break; }
    }
    if (item.status === "running") item.status = run.status === "running" ? "ok" : "stopped";
    await emit("flow-event", { run: runId, profile: item.profile_id, event: { t: "done", status: item.status === "ok" ? "ok" : "failed" } });
    await emit("runs-changed", runId);
  }
  run.status = run.status === "running" ? "done" : "stopped";
  run.ended_at = new Date().toISOString();
  await emit("runs-changed", runId);
}

mockWindows("main");
mockIPC(async (cmd, payload) => {
  const a = (payload ?? {}) as Record<string, any>;   // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (cmd) {
    case "list_profiles": return profiles;
    case "list_groups": case "list_warmups": case "list_schedules": return [];
    case "statuses": return Object.values(statuses);
    case "runtime_info": return { license_valid: false, license_plan: "", binary_version: null, licenses: [], clearcote_licenses: [] };
    case "get_settings": return settings;
    case "save_settings": Object.assign(settings, a.settings); return null;
    case "sync_state": case "browser_updates": return null;
    case "list_flows": return flows;
    case "save_flow": {
      const f = { ...a.flow, id: a.flow.id || `f${++n}`, updated_at: new Date().toISOString() } as Flow;
      flows = [...flows.filter((x) => x.id !== f.id), f].sort((x, y) => x.name.localeCompare(y.name));
      return f;
    }
    case "delete_flow": flows = flows.filter((f) => f.id !== a.id); return null;
    case "check_flow": return [...walk((a.flow as Flow).steps)].filter((s) => s.type === "goto" && !s.p.url).map((s) => ({ step: s.id, message: "Go to: Address is empty." }));
    case "flow_inputs": return {};
    case "save_flow_inputs": return null;
    case "run_flow": { const id = `r${++n}`; void play(id, a.request.flow as Flow, a.request.profile_ids as string[]); return id; }
    case "stop_run": { const r = runs.find((x) => x.id === a.runId); if (r) r.status = "stopped"; return null; }
    case "control_run": return null;
    case "list_runs": return runs.filter((r) => !a.flowId || r.flow_id === a.flowId).map((r) => ({ ...r, items: (r.items as any[]).map((i) => ({ ...i, error: i.error?.message ?? null })) }));   // eslint-disable-line @typescript-eslint/no-explicit-any
    case "get_run": return runs.find((r) => r.id === a.id);
    case "record_start": {
      const rec = (step: Step, ms: number) => setTimeout(() => void emit("flow-recorded", { profile: a.profileId, event: { op: "add", step } }), ms);
      rec({ id: "rec1", type: "goto", p: { url: "https://shop.example.com/" } }, 300);
      rec({ id: "rec2", type: "type", p: { target: { by: [{ role: "textbox", name: "Search", exact: true }, { css: "#q" }], name: "Search field" }, text: "lamp", clear: true } }, 700);
      rec({ id: "rec3", type: "click", p: { target: { by: [{ role: "button", name: "Add Lamp", exact: true }, { css: "button.add" }], name: '"Add Lamp" button' } } }, 1100);
      return { recording: true, url: "https://shop.example.com/" };
    }
    case "record_stop": case "pick_cancel": return null;
    case "pick_element": await wait(600); return { by: [{ role: "button", name: "Buy now", exact: true }, { css: "#buy" }], name: '"Buy now" button' };
    default:
      if (cmd.startsWith("plugin:")) return null;
      console.warn("devmock: no answer for", cmd, a);
      return null;
  }
}, { shouldMockEvents: true });
