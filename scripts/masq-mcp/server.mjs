#!/usr/bin/env node
// Zero-dependency MCP (stdio JSON-RPC 2.0) server for Masq.
// Connects Claude Desktop (free plan, no API key) to Masq's local Automation API
// so Claude can look up actions, validate, create, update, run, debug, and
// analyze Masq flows in real time.
//
// Env vars:
//   MASQ_API_URL    Default: http://127.0.0.1:35100
//   MASQ_API_TOKEN  Bearer token from Masq -> Settings -> Automation API

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
function pickAsset(bundledName, repoRel) {
  const beside = path.join(__dirname, bundledName);
  return fs.existsSync(beside) ? beside : path.join(REPO_ROOT, ...repoRel);
}
const CATALOG_PATH = pickAsset("catalog.json", ["runner", "catalog.json"]);
const INSTRUCTIONS_PATH = pickAsset("PROJECT_INSTRUCTIONS.md", ["docs", "claude-ai", "PROJECT_INSTRUCTIONS.md"]);
const REFERENCE_PATH = pickAsset("MASQ_FLOW_REFERENCE.md", ["docs", "claude-ai", "MASQ_FLOW_REFERENCE.md"]);

const API_URL = (process.env.MASQ_API_URL || "http://127.0.0.1:35100").replace(/\/+$/, "");
const API_TOKEN = process.env.MASQ_API_TOKEN || "";

let catalogCache = null;
function loadCatalog() {
  if (!catalogCache) {
    catalogCache = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  }
  return catalogCache;
}

// Optional local validator powered by Masq's own scripts/claude-ai/checkFlow.ts (or bundled helpers.mjs).
let checkTextFn = null;
async function getLocalChecker() {
  if (checkTextFn) return checkTextFn;
  const bundledHelpers = path.join(__dirname, "helpers.mjs");
  try {
    const cf = fs.existsSync(bundledHelpers)
      ? await import(pathToFileURL(bundledHelpers).href)
      : await import(pathToFileURL(path.join(REPO_ROOT, "scripts", "claude-ai", "checkFlow.ts")).href);
    checkTextFn = cf.checkText;
    return checkTextFn;
  } catch {
    return null;
  }
}

let searchBoostMods = null;
async function getSearchBoostModules() {
  if (searchBoostMods) return searchBoostMods;
  const bundledHelpers = path.join(__dirname, "helpers.mjs");
  if (fs.existsSync(bundledHelpers)) {
    const h = await import(pathToFileURL(bundledHelpers).href);
    searchBoostMods = { sb: h.sb, ai: h.ai };
    return searchBoostMods;
  }
  const sb = await import(pathToFileURL(path.join(REPO_ROOT, "desktop", "src", "kit", "searchBoost.ts")).href);
  const ai = await import(pathToFileURL(path.join(REPO_ROOT, "desktop", "src", "kit", "searchBoostAI.ts")).href);
  searchBoostMods = { sb, ai };
  return searchBoostMods;
}

async function api(method, route, body) {
  if (!API_TOKEN) {
    throw new Error(
      "MASQ_API_TOKEN is not set. Turn on Settings → Automation API in Masq and add MASQ_API_TOKEN to your MCP server config."
    );
  }
  const headers = { Authorization: `Bearer ${API_TOKEN}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`${API_URL}${route}`, init);
  } catch (err) {
    throw new Error(`Could not reach Masq Automation API at ${API_URL}. Is Masq running with Settings → Automation API turned on? (${err.message})`);
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.error || text || res.statusText;
    throw new Error(`Masq API ${method} ${route} failed (${res.status}): ${msg}`);
  }
  return json;
}

async function rpc(method, params = {}) {
  const out = await api("POST", "/v1/rpc", { method, params });
  return out && Object.prototype.hasOwnProperty.call(out, "result") ? out.result : out;
}

function asFlowObject(flowOrText) {
  if (typeof flowOrText === "string") {
    const trimmed = flowOrText.trim().replace(/^```[a-zA-Z]*\s*\n/, "").replace(/\n?```$/, "");
    return JSON.parse(trimmed);
  }
  return flowOrText;
}

async function validateFlow(flowOrText) {
  const checkText = await getLocalChecker();
  const rawText = typeof flowOrText === "string" ? flowOrText : JSON.stringify(flowOrText);
  if (checkText) {
    return checkText(rawText);
  }
  // Fallback: check against Masq API's /v1/flows/check
  const obj = asFlowObject(flowOrText);
  const res = await api("POST", "/v1/flows/check", obj);
  return { shape: "flow", problems: res?.problems || [], warnings: res?.warnings || [], api_result: res };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isRunFinished(run) {
  if (!run) return false;
  if (["done", "finished", "failed", "stopped", "error", "cancelled"].includes(String(run.status || "").toLowerCase())) {
    return true;
  }
  if (Array.isArray(run.items) && run.items.length > 0) {
    return run.items.every((i) => !["queued", "pending", "running", "starting", "stopping"].includes(String(i.status || "").toLowerCase()));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: "masq_get_reference",
    description:
      "Look up Masq flow documentation and action schemas. Pass `section: 'instructions'` for the authoring rules, `section: 'actions'` to list all action types/groups, `action: '<type>'` for one action's exact fields/choices/defaults, or `query: '<keyword>'` to search actions.",
    inputSchema: {
      type: "object",
      properties: {
        section: { type: "string", enum: ["instructions", "actions", "full_reference"] },
        action: { type: "string", description: "Exact action type (e.g. click, type, goto, wait, if)" },
        query: { type: "string", description: "Keyword to search action types, labels, and descriptions" },
      },
    },
  },
  {
    name: "masq_validate_flow",
    description:
      "Validate a Masq flow JSON (object or string) against Masq's official action catalog before saving or running. Catches unknown actions, misspelled fields, invalid choices, empty required fields, and bad settings.",
    inputSchema: {
      type: "object",
      properties: {
        flow: { description: "Masq flow JSON object or JSON string (supports full flow file, single flow, or steps array)" },
      },
      required: ["flow"],
    },
  },
  {
    name: "masq_list_profiles",
    description: "List all Masq browser profiles with their status, id, name, tags, and CDP endpoint if running.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_start_profile",
    description: "Launch a Masq browser profile and return its status and CDP endpoint (cdp_ws / cdp_http).",
    inputSchema: {
      type: "object",
      properties: { profile_id: { type: "string" } },
      required: ["profile_id"],
    },
  },
  {
    name: "masq_stop_profile",
    description: "Stop/close a running Masq browser profile.",
    inputSchema: {
      type: "object",
      properties: { profile_id: { type: "string" } },
      required: ["profile_id"],
    },
  },
  {
    name: "masq_check_profile",
    description:
      "Run Check Profile on a profile in a hidden throwaway copy and return the full report (exit IP, country, timezone, languages, WebRTC leaks, DNS server, and ok/warn/bad findings). The profile's own browser and data are untouched.",
    inputSchema: {
      type: "object",
      properties: { profile_id: { type: "string" } },
      required: ["profile_id"],
    },
  },
  {
    name: "masq_list_proxies",
    description:
      "List all proxies in the Masq proxy pool, including each proxy's id, address, last health check (ok, IP, country, timezone, latency_ms, error), change_url/phone, and which profiles use it (`used_by`).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_list_flows",
    description: "List all saved Masq flows (ids, names, inputs, outputs, vars, updated_at).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_get_flow",
    description: "Fetch the full JSON definition of a saved Masq flow (secret defaults stripped).",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" } },
      required: ["flow_id"],
    },
  },
  {
    name: "masq_create_flow",
    description: "Validate and create a new flow directly in Masq so it appears immediately in the Flows list.",
    inputSchema: {
      type: "object",
      properties: {
        flow: { type: "object", description: "Flow object with at least { name, steps, vars?, inputs?, outputs?, settings? }" },
        skip_validation: { type: "boolean", description: "Set true only if you intentionally want to save a draft with validation warnings/problems" },
      },
      required: ["flow"],
    },
  },
  {
    name: "masq_update_flow",
    description: "Validate and replace an existing saved flow in Masq by flow_id.",
    inputSchema: {
      type: "object",
      properties: {
        flow_id: { type: "string" },
        flow: { type: "object", description: "Updated flow object" },
        skip_validation: { type: "boolean" },
      },
      required: ["flow_id", "flow"],
    },
  },
  {
    name: "masq_delete_flow",
    description: "Delete a saved Masq flow by flow_id (fails if currently running).",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" } },
      required: ["flow_id"],
    },
  },
  {
    name: "masq_run_flow",
    description:
      "Run either a saved flow (`flow_id`) or an inline draft flow (`flow`) on one or more profiles. Set `wait: true` (default) to poll until completion and return outputs, errors, and step logs in one turn for fast debugging.",
    inputSchema: {
      type: "object",
      properties: {
        flow_id: { type: "string", description: "Saved flow id to run (omit if passing inline `flow`)" },
        flow: { type: "object", description: "Inline draft flow object to test without saving it first" },
        profile_ids: { type: "array", items: { type: "string" }, description: "Profile ids to run the flow on" },
        vars: { type: "object", description: "Optional variable overrides" },
        rows: { type: "object", description: "Optional per-profile variable overrides keyed by profile_id" },
        concurrency: { type: "number", description: "Max parallel profiles" },
        keep_open: { type: "boolean", description: "Keep the browser open after the run finishes for inspection" },
        wait: { type: "boolean", description: "Wait for the run to finish and return full logs/results (default: true)" },
        timeout_seconds: { type: "number", description: "Max seconds to wait when wait=true (default: 120)" },
      },
      required: ["profile_ids"],
    },
  },
  {
    name: "masq_list_runs",
    description: "List recent Masq flow runs (newest first) for debugging and analysis. Optionally filter by flow_id.",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" } },
    },
  },
  {
    name: "masq_get_run",
    description: "Get the live or finished status, outputs, errors, and step-by-step logs for a run_id.",
    inputSchema: {
      type: "object",
      properties: { run_id: { type: "string" } },
      required: ["run_id"],
    },
  },
  {
    name: "masq_stop_run",
    description: "Stop a running Masq flow run.",
    inputSchema: {
      type: "object",
      properties: { run_id: { type: "string" } },
      required: ["run_id"],
    },
  },
  {
    name: "masq_retry_failed_run",
    description: "Re-run only the failed profiles/phones/cloud browsers from a finished run, keeping the same inputs and per-profile data.",
    inputSchema: {
      type: "object",
      properties: { run_id: { type: "string" } },
      required: ["run_id"],
    },
  },
  {
    name: "masq_list_flow_versions",
    description: "List up to 20 previous saved versions of a flow (newest first).",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" } },
      required: ["flow_id"],
    },
  },
  {
    name: "masq_restore_flow_version",
    description: "Restore a previous saved version of a flow. The current version is automatically saved to history first.",
    inputSchema: {
      type: "object",
      properties: {
        flow_id: { type: "string" },
        version_id: { type: "string" },
      },
      required: ["flow_id", "version_id"],
    },
  },
  {
    name: "masq_list_flow_trash",
    description: "List deleted flows currently in Trash.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_restore_deleted_flow",
    description: "Restore a deleted flow from Trash along with its per-profile data and schedules (schedules come back disabled).",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" } },
      required: ["flow_id"],
    },
  },
  {
    name: "masq_get_traffic",
    description: "Read cumulative proxy/network bytes transferred and blocked image/video counts per profile.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_get_pending_questions",
    description:
      "List pending decision questions from active Masq flows that used an Ask AI step with `ai: 'chat'` and are paused waiting for Claude to answer.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_wait_for_question",
    description:
      "Wait until an active Masq flow pauses with a chat decision question (`ai: 'chat'`), or until timeout_seconds elapses.",
    inputSchema: {
      type: "object",
      properties: {
        timeout_seconds: { type: "number", description: "Max seconds to wait (default: 60)" },
      },
    },
  },
  {
    name: "masq_answer_question",
    description:
      "Send the decision answer back to a paused Masq flow run (`run_id`, `profile_id`) so it resumes immediately with that value.",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "string" },
        profile_id: { type: "string" },
        answer: { description: "Decision value matching the question's `answer` kind (string, boolean, number, array, or object)" },
      },
      required: ["run_id", "profile_id", "answer"],
    },
  },
  {
    name: "masq_list_schedules",
    description: "List all saved Masq schedules (sorted next-due first), including rule, enabled, next, last_run, spread_minutes, missed, and any note.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_get_schedule",
    description: "Get one saved Masq schedule by schedule_id.",
    inputSchema: {
      type: "object",
      properties: { schedule_id: { type: "string" } },
      required: ["schedule_id"],
    },
  },
  {
    name: "masq_create_schedule",
    description:
      "Create a new schedule for a saved flow (`flow_id` + `profile_ids`/`phone_ids`) or a run plan (`plan_id`). Rule is `{ kind: 'once', at: ISO8601 }`, `{ kind: 'every', minutes: N }`, or `{ kind: 'daily', time: 'HH:MM', days: [0..6] }` (0 = Monday, empty = every day).",
    inputSchema: {
      type: "object",
      properties: {
        schedule: {
          type: "object",
          description: "Schedule fields: flow_id or plan_id, profile_ids?, phone_ids?, rule, enabled?, concurrency?, spread_minutes?, missed? ('run' | 'skip')",
        },
      },
      required: ["schedule"],
    },
  },
  {
    name: "masq_update_schedule",
    description:
      "Update one or more fields of an existing schedule by schedule_id (for example `{ enabled: false }` to pause it, or a new `rule`, `profile_ids`, `phone_ids`, `concurrency`, `spread_minutes`, or `missed`).",
    inputSchema: {
      type: "object",
      properties: {
        schedule_id: { type: "string" },
        changes: {
          type: "object",
          description: "Editable schedule fields to change (flow_id, plan_id, profile_ids, phone_ids, rule, enabled, concurrency, spread_minutes, missed)",
        },
      },
      required: ["schedule_id", "changes"],
    },
  },
  {
    name: "masq_delete_schedule",
    description: "Delete a saved Masq schedule by schedule_id.",
    inputSchema: {
      type: "object",
      properties: { schedule_id: { type: "string" } },
      required: ["schedule_id"],
    },
  },
  {
    name: "masq_list_warmups",
    description: "List all warm-up plans and their current status, sessions, progress report (goals, warmed_at, IP warning, social account states), and recent log.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_get_warmup",
    description: "Read the warm-up plan and status for one profile by profile_id.",
    inputSchema: {
      type: "object",
      properties: { profile_id: { type: "string" } },
      required: ["profile_id"],
    },
  },
  {
    name: "masq_get_search_traffic_schema",
    description: "Return the full Search Traffic v2 configuration schema, default values, presets, stealth guidelines, and follow-up interview instructions so an MCP model can ask the user requirements and configure the best campaign settings.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_save_search_campaign",
    description: "Validate, sanitize, compile, and create (or update an existing) Search Traffic v2 campaign directly in Masq using a SearchBoostSpec patch and optional preset id. Ask follow-up questions first via masq_get_search_traffic_schema when requirements are unclear.",
    inputSchema: {
      type: "object",
      properties: {
        flow_id: { type: "string", description: "Existing Search Traffic flow ID to update; omit to create a new campaign." },
        name: { type: "string", description: "Campaign name (required when creating a new campaign)." },
        preset: { type: "string", description: "Optional base preset id: organic-ctr, impression-warmup, mobile-ip, local-seo, or deep-discovery." },
        patch: { type: "object", description: "Partial SearchBoostSpec object (validated and clamped before compiling)." },
      },
      required: ["patch"],
    },
  },
  // Full automation & control coverage via guarded /v1/rpc + /v1/* endpoints
  {
    name: "masq_get_flows_health",
    description: "Read pass rates, top failing steps, and backup selectors across all flows.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "masq_get_flow_health",
    description: "Read health metrics for one flow by flow_id.",
    inputSchema: { type: "object", properties: { flow_id: { type: "string" } }, required: ["flow_id"] },
  },
  {
    name: "masq_preflight_flow",
    description: "Run preflight checks (proxies, URLs, AI jobs, readiness) before running a flow.",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" }, profile_ids: { type: "array", items: { type: "string" } } },
      required: ["flow_id"],
    },
  },
  {
    name: "masq_preflight_run",
    description: "Run preflight checks for a full RunRequest payload before launching.",
    inputSchema: { type: "object", properties: { request: { type: "object" } }, required: ["request"] },
  },
  {
    name: "masq_purge_deleted_flow",
    description: "Permanently delete a flow from Trash (also deletes its search_events and search_leases).",
    inputSchema: { type: "object", properties: { flow_id: { type: "string" } }, required: ["flow_id"] },
  },
  {
    name: "masq_rpc",
    description: "Call any allowed Masq automation RPC method directly via POST /v1/rpc (secret keys, passwords, backups, raw settings, and tunnel controls are strictly blocked for safety). Covers profiles, groups, templates, proxies, proxy watch, warm-ups, plans, flow inputs, trash, run pause/resume, Search Traffic events/queues, sync, window arrangement, phones, cloud browsers, personas, accounts metadata, cleanup, and system status.",
    inputSchema: {
      type: "object",
      properties: {
        method: { type: "string", description: "RPC method name from core/src/rpc.rs (e.g. 'list_groups', 'list_plans', 'control_run')." },
        params: { type: "object", description: "JSON parameters object for the RPC method." },
      },
      required: ["method"],
    },
  },
];

// Declarative RPC-backed tools: [toolName, rpcMethod, description, properties, required]
const RPC_TOOL_DEFS = [
  // Profiles, groups & templates
  ["masq_create_profile", "create_profile", "Create a browser profile.", { fields: { type: "object" } }, ["fields"]],
  ["masq_update_profile", "update_profile", "Update fields on a browser profile.", { id: { type: "string" }, fields: { type: "object" } }, ["id", "fields"]],
  ["masq_delete_profiles", "delete_profiles", "Move one or more browser profiles to Trash.", { ids: { type: "array", items: { type: "string" } } }, ["ids"]],
  ["masq_clone_profile", "clone_profile", "Clone an existing browser profile.", { id: { type: "string" } }, ["id"]],
  ["masq_bulk_create_profiles", "bulk_create", "Bulk create multiple browser profiles from a BulkSpec.", { spec: { type: "object" } }, ["spec"]],
  ["masq_stop_all_profiles", "stop_all", "Stop all currently running browser profiles.", {}, []],
  ["masq_clear_profile_data", "clear_data", "Clear chosen data categories (cache, cookies, history, session, passwords, everything) for profiles.", { ids: { type: "array", items: { type: "string" } }, categories: { type: "array", items: { type: "string" } } }, ["ids", "categories"]],
  ["masq_reseed_profiles", "reseed_profiles", "Assign fresh fingerprint seeds to profiles.", { ids: { type: "array", items: { type: "string" } } }, ["ids"]],
  ["masq_set_profile_proxies", "set_proxies", "Assign proxies as [profile_id, proxy_url] pairs (empty string for direct).", { proxies: { type: "array", items: { type: "array", items: { type: "string" } } } }, ["proxies"]],
  ["masq_reset_profile_traffic", "reset_profile_traffic", "Reset cumulative proxy/network traffic counters for one profile.", { id: { type: "string" } }, ["id"]],
  ["masq_list_groups", "list_groups", "List all profile groups.", {}, []],
  ["masq_save_group", "save_group", "Create or rename a profile group.", { id: { type: ["string", "null"] }, name: { type: "string" }, color: { type: "string" } }, ["name", "color"]],
  ["masq_delete_group", "delete_group", "Delete a profile group (profiles become ungrouped).", { id: { type: "string" } }, ["id"]],
  ["masq_set_profile_group", "set_group", "Move profiles into a group (null to ungroup).", { ids: { type: "array", items: { type: "string" } }, group_id: { type: ["string", "null"] } }, ["ids"]],
  ["masq_list_templates", "list_templates", "List saved profile templates.", {}, []],
  ["masq_save_template", "save_template", "Save a profile template.", { template: { type: "object" } }, ["template"]],
  ["masq_delete_template", "delete_template", "Delete a profile template.", { id: { type: "string" } }, ["id"]],
  ["masq_create_from_template", "create_from_template", "Create profiles from a saved template.", { spec: { type: "object" } }, ["spec"]],
  // Proxies & proxy watch
  ["masq_add_pool_proxies", "add_pool_proxies", "Add proxy lines to the proxy pool.", { lines: { type: "array", items: { type: "string" } } }, ["lines"]],
  ["masq_delete_pool_proxies", "delete_pool_proxies", "Delete proxies from the proxy pool.", { ids: { type: "array", items: { type: "string" } } }, ["ids"]],
  ["masq_check_pool_proxies", "check_pool_proxies", "Health-check pool proxies (pass ids or null to check all).", { ids: { type: ["array", "null"], items: { type: "string" } } }, []],
  ["masq_test_proxy", "test_proxy", "Test one proxy URL directly and return IP/country/latency.", { proxy: { type: "string" } }, ["proxy"]],
  ["masq_change_proxy_ip", "change_proxy_ip", "Rotate a pool proxy's exit IP via its change URL or linked phone.", { id: { type: "string" } }, ["id"]],
  ["masq_set_proxy_change_url", "set_proxy_change_url", "Set the IP-rotation URL on a pool proxy.", { id: { type: "string" }, url: { type: "string" } }, ["id", "url"]],
  ["masq_replace_dead_proxies", "replace_dead_proxies", "Replace failing proxies on affected profiles with working spares.", { ids: { type: "array", items: { type: "string" } } }, ["ids"]],
  ["masq_get_proxy_watch", "get_proxy_watch", "Read automatic proxy watch settings and status.", {}, []],
  ["masq_set_proxy_watch", "set_proxy_watch", "Update automatic proxy watch settings.", { watch: { type: "object" } }, ["watch"]],
  // Flow inputs, trash & run control
  ["masq_get_flow_inputs", "flow_inputs", "Read saved input rows for a flow.", { flow_id: { type: "string" } }, ["flow_id"]],
  ["masq_save_flow_inputs", "save_flow_inputs", "Save input rows for a flow.", { flow_id: { type: "string" }, rows: { type: "array", items: { type: "object" } } }, ["flow_id", "rows"]],
  ["masq_empty_flow_trash", "empty_flow_trash", "Permanently empty all flows from Trash (including their search_events and search_leases).", {}, []],
  ["masq_control_run", "control_run", "Pause, resume, or stop a single profile inside an active run.", { run_id: { type: "string" }, profile_id: { type: "string" }, op: { type: "string", enum: ["pause", "resume", "stop"] } }, ["run_id", "profile_id", "op"]],
  // Search Traffic SQLite ledger & queue
  ["masq_list_search_events", "list_search_events", "List live Search Traffic SQLite events (optional flow_id and limit).", { flow_id: { type: ["string", "null"] }, limit: { type: ["number", "null"] } }, []],
  ["masq_clear_search_events", "clear_search_events", "Clear Search Traffic events (for one flow_id or all when null).", { flow_id: { type: ["string", "null"] } }, []],
  ["masq_list_search_proxy_health", "list_search_proxy_health", "List Search Traffic proxy cooldowns and block counts.", {}, []],
  ["masq_search_queue_seed", "search_queue_seed", "Seed keywords into a Search Traffic SQLite lease queue.", { flow_id: { type: "string" }, keywords: { type: "array", items: { type: "string" } } }, ["flow_id", "keywords"]],
  ["masq_search_queue_claim", "search_queue_claim", "Claim the next available keyword lease from a Search Traffic queue.", { flow_id: { type: "string" }, owner: { type: "string" }, lease_sec: { type: ["number", "null"] } }, ["flow_id", "owner"]],
  ["masq_search_queue_complete", "search_queue_complete", "Mark a claimed keyword lease complete or requeue it.", { flow_id: { type: "string" }, keyword: { type: "string" }, done: { type: ["boolean", "null"] } }, ["flow_id", "keyword"]],
  ["masq_search_queue_status", "search_queue_status", "Inspect pending/leased/done counts for a Search Traffic queue.", { flow_id: { type: "string" } }, ["flow_id"]],
  ["masq_search_queue_reset", "search_queue_reset", "Reset a Search Traffic queue back to pending.", { flow_id: { type: "string" } }, ["flow_id"]],
  // Run Plans
  ["masq_list_plans", "list_plans", "List all multi-profile Run Plans.", {}, []],
  ["masq_save_plan", "save_plan", "Create or update a Run Plan.", { plan: { type: "object" } }, ["plan"]],
  ["masq_delete_plan", "delete_plan", "Delete a Run Plan.", { id: { type: "string" } }, ["id"]],
  ["masq_start_plan", "start_plan", "Start executing a Run Plan immediately.", { id: { type: "string" } }, ["id"]],
  ["masq_stop_plan", "stop_plan", "Stop a running Run Plan by run_id.", { run_id: { type: "string" } }, ["run_id"]],
  ["masq_list_plan_runs", "list_plan_runs", "List Run Plan execution history.", { plan_id: { type: ["string", "null"] } }, []],
  // Warm-up control
  ["masq_warmup_start", "warmup_start", "Start warm-up plans for profiles (days 1-21).", { ids: { type: "array", items: { type: "string" } }, days: { type: "number" }, upkeep: { type: "boolean" }, targets: { type: "array", items: { type: "string" } }, socials: { type: "array", items: { type: "string" } }, pack: { type: ["string", "null"] } }, ["ids", "days", "targets"]],
  ["masq_warmup_pause", "warmup_pause", "Pause a profile's warm-up plan.", { id: { type: "string" } }, ["id"]],
  ["masq_warmup_resume", "warmup_resume", "Resume a paused warm-up plan.", { id: { type: "string" } }, ["id"]],
  ["masq_warmup_stop", "warmup_stop", "Stop an active warm-up session.", { id: { type: "string" } }, ["id"]],
  ["masq_warmup_run_now", "warmup_run_now", "Trigger a profile's next warm-up session immediately.", { id: { type: "string" } }, ["id"]],
  ["masq_warmup_delete", "warmup_delete", "Delete a profile's warm-up plan.", { id: { type: "string" } }, ["id"]],
  ["masq_warmup_set_upkeep", "warmup_set_upkeep", "Toggle ongoing upkeep after warm-up build completes.", { id: { type: "string" }, on: { type: "boolean" } }, ["id", "on"]],
  // Synchronizer, windows, phones, cloud, accounts, cleanup, personas & system
  ["masq_sync_state", "sync_state", "Read current browser Synchronizer state.", {}, []],
  ["masq_sync_start", "sync_start", "Start mirroring one leader browser into follower profiles.", { leader: { type: "string" }, followers: { type: "array", items: { type: "string" } } }, ["leader", "followers"]],
  ["masq_sync_stop", "sync_stop", "Stop the browser Synchronizer.", {}, []],
  ["masq_arrange_windows", "arrange_windows", "Tile/cascade open browser windows.", { ids: { type: "array", items: { type: "string" } }, layout: { type: "string" }, area: { type: "object" } }, ["ids", "layout", "area"]],
  ["masq_list_accounts", "list_accounts", "List saved account metadata (passwords excluded).", { profile: { type: ["string", "null"] }, site: { type: ["string", "null"] } }, []],
  ["masq_get_runtime_info", "runtime_info", "Read Masq runtime status, versions, and API info.", {}, []],
  ["masq_get_captcha_balance", "captcha_balance", "Check configured CAPTCHA service balance.", {}, []],
  ["masq_list_personas", "list_personas", "List saved warm-up persona packs.", {}, []],
  ["masq_cleanup_scan", "cleanup_scan", "Scan unused caches, profiles, flows, schedules, proxies, and leftover files older than N days.", { days: { type: "number" } }, ["days"]],
  ["masq_cleanup_delete", "cleanup_delete", "Delete selected items returned by masq_cleanup_scan.", { items: { type: "array", items: { type: "object" } } }, ["items"]],
  ["masq_list_android_phones", "list_android_phones", "List connected local Android ADB phones.", {}, []],
  ["masq_list_phones", "list_phones", "List Mobilerun cloud phones.", {}, []],
  ["masq_start_phone", "start_phone", "Start a Mobilerun cloud phone.", { id: { type: "string" } }, ["id"]],
  ["masq_stop_phone", "stop_phone", "Stop a Mobilerun cloud phone.", { id: { type: "string" } }, ["id"]],
  ["masq_cloud_list", "cloud_list", "List active Clearcote cloud browsers.", {}, []],
  ["masq_cloud_stop", "cloud_stop", "Stop a Clearcote cloud browser.", { id: { type: "string" } }, ["id"]],
];

const RPC_TOOL_MAP = new Map(RPC_TOOL_DEFS.map(([name, method]) => [name, method]));
for (const [name, , description, properties, required] of RPC_TOOL_DEFS) {
  TOOLS.push({ name, description, inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) } });
}

async function handleTool(name, args = {}) {
  switch (name) {
    case "masq_get_reference": {
      if (args.section === "instructions") {
        return { content: fs.readFileSync(INSTRUCTIONS_PATH, "utf8") };
      }
      if (args.section === "full_reference") {
        return { content: fs.readFileSync(REFERENCE_PATH, "utf8") };
      }
      const catalog = loadCatalog();
      const actions = Array.isArray(catalog.actions) ? catalog.actions : [];
      if (args.action) {
        const found = actions.find((a) => a.type === args.action);
        if (!found) {
          return { error: `Unknown action "${args.action}".`, available: actions.map((a) => a.type) };
        }
        return found;
      }
      if (args.query) {
        const q = String(args.query).toLowerCase();
        const matches = actions.filter(
          (a) =>
            String(a.type || "").toLowerCase().includes(q) ||
            String(a.label || "").toLowerCase().includes(q) ||
            String(a.description || "").toLowerCase().includes(q) ||
            String(a.group || "").toLowerCase().includes(q)
        );
        return {
          count: matches.length,
          actions: matches.map((a) => ({
            type: a.type,
            label: a.label,
            group: a.group,
            description: a.description,
            fields: a.fields,
          })),
        };
      }
      return {
        count: actions.length,
        groups: catalog.groups || undefined,
        actions: actions.map((a) => ({ type: a.type, label: a.label, group: a.group, description: a.description })),
      };
    }

    case "masq_validate_flow": {
      return await validateFlow(args.flow);
    }

    case "masq_list_profiles":
      return await api("GET", "/v1/profiles");

    case "masq_start_profile":
      return await api("POST", `/v1/profiles/${encodeURIComponent(args.profile_id)}/start`);

    case "masq_stop_profile":
      return await api("POST", `/v1/profiles/${encodeURIComponent(args.profile_id)}/stop`);

    case "masq_check_profile":
      return await api("POST", `/v1/profiles/${encodeURIComponent(args.profile_id)}/check`);

    case "masq_list_proxies":
      return await api("GET", "/v1/proxies");

    case "masq_list_flows":
      return await api("GET", "/v1/flows");

    case "masq_get_flow":
      return await api("GET", `/v1/flows/${encodeURIComponent(args.flow_id)}`);

    case "masq_create_flow": {
      const flowObj = asFlowObject(args.flow);
      if (!args.skip_validation) {
        const report = await validateFlow(flowObj);
        if (report.problems && report.problems.length > 0) {
          return { saved: false, validation: report, note: "Fix these problems and retry, or pass skip_validation: true to force save." };
        }
      }
      return await api("POST", "/v1/flows", flowObj);
    }

    case "masq_update_flow": {
      const flowObj = asFlowObject(args.flow);
      if (!args.skip_validation) {
        const report = await validateFlow(flowObj);
        if (report.problems && report.problems.length > 0) {
          return { saved: false, validation: report, note: "Fix these problems and retry, or pass skip_validation: true to force save." };
        }
      }
      return await api("PUT", `/v1/flows/${encodeURIComponent(args.flow_id)}`, flowObj);
    }

    case "masq_delete_flow":
      return await api("DELETE", `/v1/flows/${encodeURIComponent(args.flow_id)}`);

    case "masq_run_flow": {
      const payload = {
        profile_ids: args.profile_ids,
        ...(args.vars !== undefined ? { vars: args.vars } : {}),
        ...(args.rows !== undefined ? { rows: args.rows } : {}),
        ...(args.concurrency !== undefined ? { concurrency: args.concurrency } : {}),
        ...(args.keep_open !== undefined ? { keep_open: args.keep_open } : {}),
      };
      let started;
      if (args.flow) {
        const flowObj = asFlowObject(args.flow);
        started = await api("POST", "/v1/runs", { ...payload, flow: flowObj });
      } else if (args.flow_id) {
        started = await api("POST", `/v1/flows/${encodeURIComponent(args.flow_id)}/run`, payload);
      } else {
        throw new Error("Provide either flow_id or an inline flow object.");
      }
      const runId = started.run_id;
      const shouldWait = args.wait !== false;
      if (!shouldWait) return started;

      const deadline = Date.now() + Math.max(5, Number(args.timeout_seconds || 120)) * 1000;
      let latest = await api("GET", `/v1/runs/${encodeURIComponent(runId)}`);
      while (!isRunFinished(latest) && Date.now() < deadline) {
        const waiting = Array.isArray(latest?.items) ? latest.items.filter((i) => i.question) : [];
        if (waiting.length > 0) {
          return {
            run_id: runId,
            waiting_for_question: true,
            pending_questions: waiting.map((i) => ({
              run_id: runId,
              profile_id: i.profile_id,
              profile_name: i.profile_name,
              step: i.step,
              question: i.question,
            })),
            note: "A flow step is paused waiting for your decision. Call masq_answer_question to resume it, then masq_get_run to check the final result.",
            run: latest,
          };
        }
        await sleep(1500);
        latest = await api("GET", `/v1/runs/${encodeURIComponent(runId)}`);
      }
      return {
        run_id: runId,
        timed_out_waiting: !isRunFinished(latest),
        run: latest,
      };
    }

    case "masq_list_runs": {
      const qs = args.flow_id ? `?flow_id=${encodeURIComponent(args.flow_id)}` : "";
      return await api("GET", `/v1/runs${qs}`);
    }

    case "masq_get_run":
      return await api("GET", `/v1/runs/${encodeURIComponent(args.run_id)}`);

    case "masq_stop_run":
      return await api("POST", `/v1/runs/${encodeURIComponent(args.run_id)}/stop`);

    case "masq_retry_failed_run":
      return await api("POST", `/v1/runs/${encodeURIComponent(args.run_id)}/retry-failed`);

    case "masq_list_flow_versions":
      return await api("GET", `/v1/flows/${encodeURIComponent(args.flow_id)}/versions`);

    case "masq_restore_flow_version":
      return await api(
        "POST",
        `/v1/flows/${encodeURIComponent(args.flow_id)}/versions/${encodeURIComponent(args.version_id)}/restore`
      );

    case "masq_list_flow_trash":
      return await api("GET", "/v1/flows/trash");

    case "masq_restore_deleted_flow":
      return await api("POST", `/v1/flows/trash/${encodeURIComponent(args.flow_id)}/restore`);

    case "masq_get_traffic":
      return await api("GET", "/v1/traffic");

    case "masq_get_pending_questions":
      return await api("GET", "/v1/questions");

    case "masq_wait_for_question": {
      const deadline = Date.now() + Math.max(5, Number(args.timeout_seconds || 60)) * 1000;
      let qs = await api("GET", "/v1/questions");
      while (Array.isArray(qs) && qs.length === 0 && Date.now() < deadline) {
        await sleep(1000);
        qs = await api("GET", "/v1/questions");
      }
      return { count: Array.isArray(qs) ? qs.length : 0, questions: qs };
    }

    case "masq_answer_question":
      return await api(
        "POST",
        `/v1/runs/${encodeURIComponent(args.run_id)}/profiles/${encodeURIComponent(args.profile_id)}/answer`,
        { answer: args.answer }
      );

    case "masq_list_schedules":
      return await api("GET", "/v1/schedules");

    case "masq_get_schedule":
      return await api("GET", `/v1/schedules/${encodeURIComponent(args.schedule_id)}`);

    case "masq_create_schedule":
      return await api("POST", "/v1/schedules", args.schedule);

    case "masq_update_schedule":
      return await api("PATCH", `/v1/schedules/${encodeURIComponent(args.schedule_id)}`, args.changes);

    case "masq_delete_schedule":
      return await api("DELETE", `/v1/schedules/${encodeURIComponent(args.schedule_id)}`);

    case "masq_list_warmups":
      return await api("GET", "/v1/warmups");

    case "masq_get_warmup":
      return await api("GET", `/v1/warmups/${encodeURIComponent(args.profile_id)}`);

    case "masq_get_search_traffic_schema": {
      const { sb, ai } = await getSearchBoostModules();
      return {
        instructions: ai.SEARCH_ADVISOR_SYSTEM,
        schema: ai.SEARCH_ADVISOR_SCHEMA,
        defaults: sb.newSearchBoostSpec(),
        presets: sb.searchBoostPresets,
      };
    }

    case "masq_save_search_campaign": {
      const { sb, ai } = await getSearchBoostModules();
      const sanitized = ai.sanitizeSearchBoostPatch(args.patch);
      const preset = args.preset ? sb.searchBoostPresets.find((p) => p.id === args.preset)?.patch : undefined;
      if (args.flow_id) {
        const existing = await api("GET", `/v1/flows/${encodeURIComponent(args.flow_id)}`);
        if (!sb.flowIsSearchBoost(existing)) {
          throw new Error(`Flow ${args.flow_id} is not a Search Traffic campaign.`);
        }
        const merged = { ...sb.flowSearchBoost(existing), ...(preset || {}), ...sanitized };
        if (args.name && String(args.name).trim()) existing.name = String(args.name).trim();
        sb.setFlowSearchBoost(existing, merged);
        const saved = await api("PUT", `/v1/flows/${encodeURIComponent(args.flow_id)}`, existing);
        return { flow: saved, applied_patch: sanitized };
      }
      const name = String(args.name || "").trim() || "AI Search Campaign";
      const flow = sb.newSearchBoostFlow(name, { ...(preset || {}), ...sanitized });
      const saved = await api("POST", "/v1/flows", flow);
      return { flow: saved, applied_patch: sanitized };
    }

    case "masq_get_flows_health":
      return await api("GET", "/v1/flows/health");

    case "masq_get_flow_health":
      return await api("GET", `/v1/flows/${encodeURIComponent(args.flow_id)}/health`);

    case "masq_preflight_flow":
      return await api("POST", `/v1/flows/${encodeURIComponent(args.flow_id)}/preflight`, {
        ...(args.profile_ids ? { profile_ids: args.profile_ids } : {}),
      });

    case "masq_preflight_run":
      return await api("POST", "/v1/runs/preflight", args.request);

    case "masq_purge_deleted_flow":
      return await api("DELETE", `/v1/flows/trash/${encodeURIComponent(args.flow_id)}`);

    case "masq_rpc":
      return await rpc(args.method, args.params || {});

    default: {
      const rpcMethod = RPC_TOOL_MAP.get(name);
      if (rpcMethod) return await rpc(rpcMethod, args);
      throw new Error(`Unknown tool: ${name}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Transport: stdio (default) OR Streamable HTTP (--http) for Cloudflare Tunnels
// ---------------------------------------------------------------------------

const READ_ONLY_TOOL_RE = /^(masq_(get|list|validate|preflight|wait)_|masq_sync_state$|masq_search_queue_status$|masq_cleanup_scan$)/;
// Exclude read-named tools that mutate state, launch browsers, or make authenticated external API calls.
const READ_ONLY_DENY = new Set(["masq_check_pool_proxies", "masq_check_profile", "masq_get_captcha_balance"]);

function getFlagValue(argv, flag) {
  const i = argv.indexOf(flag);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const prefix = `${flag}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function isReadOnlyTool(name) {
  const s = String(name || "");
  return READ_ONLY_TOOL_RE.test(s) && !READ_ONLY_DENY.has(s);
}

function visibleTools(readOnly) {
  return readOnly ? TOOLS.filter((t) => isReadOnlyTool(t.name)) : TOOLS;
}

async function processRpcMessage(req, { readOnly = false } = {}) {
  const { id, method, params } = req || {};
  // Notifications have no id and expect no response.
  if (id === undefined || id === null) return null;
  try {
    switch (method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "masq-mcp", version: "1.1.0" },
          },
        };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: visibleTools(readOnly) } };
      case "tools/call": {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        if (readOnly && !isReadOnlyTool(toolName)) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: `Tool "${toolName}" is blocked because this remote MCP server is running in read-only mode.` }],
              isError: true,
            },
          };
        }
        try {
          const data = await handleTool(toolName, toolArgs);
          const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
          return {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text }], isError: false },
          };
        } catch (err) {
          return {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: err.message || String(err) }], isError: true },
          };
        }
      }
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (err) {
    return { jsonrpc: "2.0", id, error: { code: -32603, message: err.message || String(err) } };
  }
}

function constantTimeEquals(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function startStdioServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${err.message}` } })}\n`);
      return;
    }
    const reply = await processRpcMessage(req, { readOnly: false });
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}

function startHttpServer(argv) {
  const host = getFlagValue(argv, "--host") || process.env.MCP_HOST || "127.0.0.1";
  const port = Number(getFlagValue(argv, "--port") || process.env.MCP_PORT || 35101);
  const readOnly = argv.includes("--read-only") || process.env.MCP_READ_ONLY === "1" || process.env.MCP_READ_ONLY === "true";
  const allowedOrigins = (process.env.MCP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  let authToken = getFlagValue(argv, "--auth-token") || process.env.MCP_AUTH_TOKEN || "";
  if (!authToken && argv.includes("--generate-token")) {
    authToken = crypto.randomBytes(24).toString("hex");
    console.error(`[masq-mcp] Generated MCP_AUTH_TOKEN: ${authToken}`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("[masq-mcp] Invalid MCP port (must be 1..65535).");
    process.exit(1);
  }
  if (authToken.length < 16) {
    console.error("[masq-mcp] Refusing to start --http without MCP_AUTH_TOKEN (minimum 16 characters). Pass MCP_AUTH_TOKEN or --generate-token.");
    process.exit(1);
  }

  const MAX_BODY_BYTES = 2 * 1024 * 1024;
  const RATE_LIMIT_MAX = 120;
  const RATE_WINDOW_MS = 60_000;
  const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
  const MAX_SESSIONS = 1000;
  const rateBuckets = new Map();
  // Maps session id -> last-seen epoch ms so abandoned sessions expire instead of leaking memory.
  const sessions = new Map();

  function pruneSessions(now = Date.now()) {
    for (const [id, lastSeen] of sessions) {
      if (now - lastSeen > SESSION_TTL_MS) sessions.delete(id);
    }
    while (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined) break;
      sessions.delete(oldest);
    }
  }

  function rateAllowed(ip) {
    const now = Date.now();
    let hits = rateBuckets.get(ip);
    if (!hits) {
      hits = [];
      rateBuckets.set(ip, hits);
    }
    while (hits.length > 0 && now - hits[0] > RATE_WINDOW_MS) hits.shift();
    if (hits.length >= RATE_LIMIT_MAX) return false;
    hits.push(now);
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) {
        if (v.length === 0 || now - v[v.length - 1] > RATE_WINDOW_MS) rateBuckets.delete(k);
      }
    }
    return true;
  }

  const trustProxy = process.env.MCP_TRUST_PROXY === "1" || process.env.MCP_TRUST_PROXY === "true";

  function corsHeaders(req) {
    const origin = req.headers.origin;
    const h = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    // Only emit CORS allow headers for explicitly configured origins (never reflect arbitrary origins).
    if (origin && allowedOrigins.length > 0 && allowedOrigins.includes(origin)) {
      h["Access-Control-Allow-Origin"] = origin;
      h["Access-Control-Allow-Headers"] = "Authorization, X-MCP-Token, Content-Type, Accept, Mcp-Session-Id";
      h["Access-Control-Allow-Methods"] = "POST, DELETE, OPTIONS";
      h["Access-Control-Expose-Headers"] = "Mcp-Session-Id";
      h["Vary"] = "Origin";
    }
    return h;
  }

  function authorized(req) {
    const auth = String(req.headers.authorization || "");
    const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    const headerTok = String(req.headers["x-mcp-token"] || "").trim();
    return constantTimeEquals(bearer, authToken) || constantTimeEquals(headerTok, authToken);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${host}:${port}`);
    const ch = corsHeaders(req);

    if (url.pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", ...ch });
      res.end(JSON.stringify({ ok: true, mode: "http", read_only: readOnly, tools: visibleTools(readOnly).length }));
      return;
    }

    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json", ...ch });
      res.end(JSON.stringify({ error: "Not found. Use POST /mcp for Streamable HTTP MCP or GET /health." }));
      return;
    }

    if (allowedOrigins.length > 0 && req.headers.origin && !allowedOrigins.includes(req.headers.origin)) {
      res.writeHead(403, { "Content-Type": "application/json", ...ch });
      res.end(JSON.stringify({ error: "Origin not allowed." }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, ch);
      res.end();
      return;
    }

    const rawIp = trustProxy
      ? String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
      : String(req.socket.remoteAddress || "unknown");
    const ip = rawIp.split(",")[0].trim();
    if (!rateAllowed(ip)) {
      res.writeHead(429, { "Content-Type": "application/json", ...ch });
      res.end(JSON.stringify({ error: "Rate limit exceeded. Try again in a minute." }));
      return;
    }

    if (!authorized(req)) {
      res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer realm="masq-mcp"', ...ch });
      res.end(JSON.stringify({ error: "Unauthorized. Send Authorization: Bearer <MCP_AUTH_TOKEN>." }));
      return;
    }

    if (req.method === "DELETE") {
      const sid = req.headers["mcp-session-id"];
      if (typeof sid === "string") sessions.delete(sid);
      res.writeHead(204, ch);
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json", Allow: "POST, DELETE, OPTIONS", ...ch });
      res.end(JSON.stringify({ error: "Method not allowed. Use POST /mcp." }));
      return;
    }

    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413, { "Content-Type": "application/json", ...ch });
        res.end(JSON.stringify({ error: "Request body too large (max 2 MB)." }));
        return;
      }
      chunks.push(chunk);
    }

    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json", ...ch });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${err.message}` } }));
      return;
    }

    let sid = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : "";
    const now = Date.now();
    if (sid && sessions.has(sid)) {
      sessions.delete(sid);
      sessions.set(sid, now);
    } else if (!sid && body && !Array.isArray(body) && body.method === "initialize") {
      pruneSessions(now);
      sid = crypto.randomUUID();
      sessions.set(sid, now);
    }

    const outHeaders = { "Content-Type": "application/json", ...ch };
    if (sid) outHeaders["Mcp-Session-Id"] = sid;

    if (Array.isArray(body)) {
      const replies = (await Promise.all(body.map((msg) => processRpcMessage(msg, { readOnly })))).filter(Boolean);
      if (replies.length === 0) {
        res.writeHead(202, ch);
        res.end();
        return;
      }
      res.writeHead(200, outHeaders);
      res.end(JSON.stringify(replies));
      return;
    }

    const reply = await processRpcMessage(body, { readOnly });
    if (!reply) {
      res.writeHead(202, ch);
      res.end();
      return;
    }
    res.writeHead(200, outHeaders);
    res.end(JSON.stringify(reply));
  });

  server.listen(port, host, () => {
    console.error(`[masq-mcp] Streamable HTTP listening on http://${host}:${port}/mcp (read_only=${readOnly}, tools=${visibleTools(readOnly).length})`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const argv = process.argv.slice(2);
if (argv.includes("--http") || process.env.MCP_TRANSPORT === "http") {
  startHttpServer(argv);
} else {
  startStdioServer();
}
