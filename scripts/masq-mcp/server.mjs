#!/usr/bin/env node
// Zero-dependency MCP (stdio JSON-RPC 2.0) server for Masq.
// Connects Claude Desktop (free plan, no API key) to Masq's local Automation API
// so Claude can look up actions, validate, create, update, run, debug, and
// analyze Masq flows in real time.
//
// Env vars:
//   MASQ_API_URL    Default: http://127.0.0.1:35100
//   MASQ_API_TOKEN  Bearer token from Masq -> Settings -> Automation API

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const CATALOG_PATH = path.join(REPO_ROOT, "runner", "catalog.json");
const INSTRUCTIONS_PATH = path.join(REPO_ROOT, "docs", "claude-ai", "PROJECT_INSTRUCTIONS.md");
const REFERENCE_PATH = path.join(REPO_ROOT, "docs", "claude-ai", "MASQ_FLOW_REFERENCE.md");

const API_URL = (process.env.MASQ_API_URL || "http://127.0.0.1:35100").replace(/\/+$/, "");
const API_TOKEN = process.env.MASQ_API_TOKEN || "";

let catalogCache = null;
function loadCatalog() {
  if (!catalogCache) {
    catalogCache = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  }
  return catalogCache;
}

// Optional local validator powered by Masq's own scripts/claude-ai/checkFlow.ts
let checkTextFn = null;
async function getLocalChecker() {
  if (checkTextFn) return checkTextFn;
  try {
    const cf = await import(path.join(REPO_ROOT, "scripts", "claude-ai", "checkFlow.ts"));
    checkTextFn = cf.checkText;
    return checkTextFn;
  } catch {
    return null;
  }
}

let searchBoostMods = null;
async function getSearchBoostModules() {
  if (searchBoostMods) return searchBoostMods;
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
];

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

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ---------------------------------------------------------------------------
// Stdio JSON-RPC 2.0 loop
// ---------------------------------------------------------------------------

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err.message}`);
    return;
  }

  const { id, method, params } = req;
  // Notifications have no id and expect no response.
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case "initialize": {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "masq-mcp", version: "1.0.0" },
          },
        });
        break;
      }
      case "ping": {
        send({ jsonrpc: "2.0", id, result: {} });
        break;
      }
      case "tools/list": {
        send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
        break;
      }
      case "tools/call": {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const data = await handleTool(toolName, toolArgs);
          const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
          send({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text }], isError: false },
          });
        } catch (err) {
          send({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: err.message || String(err) }], isError: true },
          });
        }
        break;
      }
      default: {
        sendError(id, -32601, `Method not found: ${method}`);
      }
    }
  } catch (err) {
    sendError(id, -32603, err.message || String(err));
  }
});
