# Masq MCP Server (for Claude Desktop Free)

Connect **Claude Desktop** (free plan — no API key, no Claude Code needed) directly to Masq so Claude can look up actions, validate, create, edit, run, debug, and analyze flows in real time.

## 1. Turn on Masq's Automation API

1. Rebuild/restart Masq if you haven't yet so the new flow CRUD endpoints (`GET/POST /v1/flows`, `GET/PUT/DELETE /v1/flows/{id}`, `POST /v1/flows/check`, `GET/POST /v1/runs`) are active.
2. In Masq, open **Settings → Automation API**.
3. Turn it on and copy the **Bearer token** (default URL: `http://127.0.0.1:35100`).

## 2. Add the MCP server to Claude Desktop

Open (or create) `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS:

```json
{
  "mcpServers": {
    "masq": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "/Users/aman/browser/scripts/masq-mcp/server.mjs"
      ],
      "env": {
        "MASQ_API_URL": "http://127.0.0.1:35100",
        "MASQ_API_TOKEN": "PASTE_YOUR_MASQ_TOKEN_HERE"
      }
    }
  }
}
```

Restart **Claude Desktop**. You should see the `masq` tools available in the chat.

> **Tip:** Node 22+ is recommended. If Claude Desktop doesn't find `node` on its `PATH`, replace `"node"` with the full path from `which node` (e.g., `/Users/aman/.nvm/versions/node/v22.23.4/bin/node`).

## 3. Available tools

| Tool | What it does |
|---|---|
| `masq_get_reference` | Authoring rules, action list, search, or exact schema for one action |
| `masq_validate_flow` | Validates flow JSON against Masq's official catalog |
| `masq_list_profiles` / `masq_start_profile` / `masq_stop_profile` | Manage and launch browser profiles (returns `cdp_ws`) |
| `masq_check_profile` | Run Check Profile in a hidden throwaway copy and return the leak/IP/DNS report |
| `masq_list_proxies` | List the proxy pool with last health checks and which profiles use each proxy |
| `masq_list_flows` / `masq_get_flow` | Inspect saved flows |
| `masq_create_flow` / `masq_update_flow` / `masq_delete_flow` | Validate and save/update/delete flows directly in Masq |
| `masq_run_flow` | Run a saved flow or inline draft flow and wait for outputs, logs, or a pending chat question |
| `masq_list_runs` / `masq_get_run` / `masq_stop_run` / `masq_retry_failed_run` | Inspect history, debug failures, stop active runs, or re-run only failed profiles |
| `masq_list_flow_versions` / `masq_restore_flow_version` | Browse and restore the last 20 saved versions of a flow |
| `masq_list_flow_trash` / `masq_restore_deleted_flow` | Inspect and restore deleted flows from Trash |
| `masq_get_traffic` | Read cumulative proxy/network bytes and blocked media counts per profile |
| `masq_list_schedules` / `masq_get_schedule` | List or inspect saved schedules |
| `masq_create_schedule` / `masq_update_schedule` / `masq_delete_schedule` | Create, patch/pause, or delete schedules |
| `masq_list_warmups` / `masq_get_warmup` | Read warm-up status, goals, IP warnings, and recent logs |
| `masq_get_search_traffic_schema` | Return Search Traffic v2 schema, defaults, 5 presets, stealth rules, and follow-up interview guidelines |
| `masq_save_search_campaign` | Validate/sanitize a `SearchBoostSpec` patch (59 keys, optional `preset` & `flow_id`), compile, and create/update the campaign in Masq |
| `masq_get_pending_questions` / `masq_wait_for_question` | List or wait for paused `Ask AI` steps using `"ai": "chat"` |
| `masq_answer_question` | Send a decision back to resume a paused flow run |

### Let a flow ask Claude chat for decisions

In any **Ask AI** (`"type": "ai"`) step, set `"ai": "chat"`:

```json
{
  "id": "decide_1",
  "type": "ai",
  "p": {
    "prompt": "Is this product in stock?",
    "look": "text",
    "answer": "yesno",
    "into": "in_stock",
    "ai": "chat"
  }
}
```

When the flow hits that step, Masq pauses that profile's run and queues the question with the page context (no API key needed). Your active Claude Desktop chat receives it via `masq_run_flow` (which returns early with `waiting_for_question: true`) or `masq_wait_for_question`, decides the answer, and calls `masq_answer_question` to resume the flow immediately.

## Example prompt in Claude Desktop

> "Use the `masq` tools to list my profiles, build a flow that opens `https://the-internet.herokuapp.com/dynamic_loading/2`, clicks Start, waits for the text, and returns it as an output. Test it on my first profile, inspect the run log if anything fails, fix it, and save it to Masq."

> "Call `masq_get_search_traffic_schema`, ask me follow-up questions about my domain, region, proxies, and daily goal, then call `masq_save_search_campaign` to create the best Search Traffic campaign for me."
