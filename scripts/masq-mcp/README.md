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
        "/path/to/masq/scripts/masq-mcp/server.mjs"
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
| `masq_get_flows_health` / `masq_get_flow_health` | Read flow pass rates, top failing steps, and backup selectors |
| `masq_preflight_flow` / `masq_preflight_run` | Run readiness/proxy/URL/AI preflight checks before launching |
| `masq_get_flow_inputs` / `masq_save_flow_inputs` | Read or replace saved flow input rows |
| `masq_purge_deleted_flow` / `masq_empty_flow_trash` | Permanently delete one trashed flow or empty Trash (also clears its `search_events` & `search_leases`) |
| `masq_control_run` | Pause, resume, or stop one profile inside a live run |
| `masq_create_profile` / `masq_update_profile` / `masq_delete_profiles` / `masq_clone_profile` / `masq_bulk_create_profiles` | Full profile lifecycle CRUD & bulk creation |
| `masq_stop_all_profiles` / `masq_clear_profile_data` / `masq_reseed_profiles` / `masq_set_profile_proxies` / `masq_reset_profile_traffic` | Stop all, wipe selected data, reseed fingerprints, assign proxies, reset traffic |
| `masq_list_groups` / `masq_save_group` / `masq_delete_group` / `masq_set_profile_group` | Full profile group management |
| `masq_list_templates` / `masq_save_template` / `masq_delete_template` / `masq_create_from_template` | Profile templates management & creation |
| `masq_add_pool_proxies` / `masq_delete_pool_proxies` / `masq_check_pool_proxies` / `masq_test_proxy` / `masq_change_proxy_ip` / `masq_set_proxy_change_url` / `masq_replace_dead_proxies` | Full proxy pool management, testing & IP rotation |
| `masq_get_proxy_watch` / `masq_set_proxy_watch` | Read or update automatic proxy watch settings |
| `masq_list_search_events` / `masq_clear_search_events` / `masq_list_search_proxy_health` | Live Search Traffic SQLite analytics & proxy cooldowns |
| `masq_search_queue_seed` / `masq_search_queue_claim` / `masq_search_queue_complete` / `masq_search_queue_status` / `masq_search_queue_reset` | Distributed Search Traffic keyword lease queue control |
| `masq_list_plans` / `masq_save_plan` / `masq_delete_plan` / `masq_start_plan` / `masq_stop_plan` / `masq_list_plan_runs` | Full multi-profile Run Plans management & control |
| `masq_warmup_start` / `masq_warmup_pause` / `masq_warmup_resume` / `masq_warmup_stop` / `masq_warmup_run_now` / `masq_warmup_delete` / `masq_warmup_set_upkeep` | Full warm-up control |
| `masq_sync_state` / `masq_sync_start` / `masq_sync_stop` / `masq_arrange_windows` | Browser Synchronizer & window tiling/cascading |
| `masq_list_accounts` / `masq_get_runtime_info` / `masq_get_captcha_balance` / `masq_list_personas` | Account metadata (no passwords), runtime status, captcha balance, persona packs |
| `masq_cleanup_scan` / `masq_cleanup_delete` | Scan and clean unused caches, profiles, flows, schedules, proxies & leftovers |
| `masq_list_android_phones` / `masq_list_phones` / `masq_start_phone` / `masq_stop_phone` / `masq_cloud_list` / `masq_cloud_stop` | Local ADB phones, Mobilerun cloud phones & Clearcote cloud browsers |
| `masq_rpc` | Call any other non-secret automation RPC via guarded `POST /v1/rpc` (raw settings, API keys, passwords, backups, Telegram tokens & tunnel controls are strictly denied) |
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

## 4. Remote MCP over the internet (Cloudflare Tunnel)

Masq's MCP server now supports **Streamable HTTP** (`--http`, `/mcp` + `/health`) protected by a dedicated Bearer token (`MCP_AUTH_TOKEN`, constant-time check, 120 req/min rate limit, 2 MB body cap, optional `--read-only` mode) **and built-in single-user OAuth 2.1** (RFC 9728, RFC 8414, RFC 7591 DCR, PKCE `S256`, rotating refresh tokens, and RFC 7009 revocation) so **claude.ai** and **chatgpt.com** can connect directly — including over a no-login Quick Tunnel.

### Connecting claude.ai and chatgpt.com (no Cloudflare login needed)

1. Turn on **Quick Tunnel (No login)** (or **Permanent Tunnel** for a fixed URL) in **Settings → Automation API → Remote MCP (Cloudflare Tunnel)**.
2. Copy the **Remote MCP URL** (ends in `/mcp`).
3. Add it as a custom remote MCP connector in **claude.ai** or **chatgpt.com** (Developer Mode):
   - Choose **OAuth**. On **claude.ai**, set **OAuth client** to **Automatic registration (DCR)** (not CIMD and not *Your own OAuth client*). On **chatgpt.com**, leave **Client ID / Client Secret** blank.
   - When the browser opens Masq's **Authorize Masq Remote MCP** page, paste your **MCP Bearer token** from Masq Settings and click **Approve**.
4. Direct Bearer token clients (**Claude Code**, **Codex CLI**, `curl`) continue to work unchanged with `Authorization: Bearer <MCP_AUTH_TOKEN>`.

> **Note:** Quick Tunnel URLs change every time you restart the tunnel (and in-memory OAuth sessions reset on restart), so update the connector URL and re-approve after restarts. Use **Permanent Tunnel** if you want a fixed URL. Set `MCP_OAUTH_ENABLED=0` only if you want to disable the built-in OAuth endpoints.

Use either built-in mode right inside **Settings → Automation API → Remote MCP (Cloudflare Tunnel)**, or via the CLI helper `scripts/masq-mcp/tunnel.mjs`.

Masq automatically downloads `cloudflared` and Node.js 22 into its app data folder when you enable **Settings → Automation API** (no Homebrew needed on macOS). To install manually for CLI use:
- **macOS:** download `cloudflared-darwin-arm64.tgz` / `cloudflared-darwin-amd64.tgz` from `cloudflare/cloudflared` releases (no Homebrew needed)
- **Windows:** `winget install Cloudflare.cloudflared` (or download from `cloudflare/cloudflared` releases)
- **Linux:** install the official `cloudflared` binary/package from Cloudflare

### Mode A: Temporary Cloudflare Quick Tunnel (NO login required)
Gives you an instant free `https://<random>.trycloudflare.com/mcp` URL with no Cloudflare account. The URL changes every time you restart it, so keep the dedicated **MCP Bearer token** enabled.

```bash
MASQ_API_TOKEN=YOUR_API_TOKEN node scripts/masq-mcp/tunnel.mjs quick
```

### Mode B: Permanent Cloudflare Tunnel (free Cloudflare login required)
Gives you a fixed `https://mcp.yourdomain.com/mcp` URL that never changes, and lets you optionally layer **Cloudflare Access** login on top.

1. One-time free Cloudflare login (saves `~/.cloudflared/cert.pem`, or click **Login to Cloudflare** in Settings):
   ```bash
   node scripts/masq-mcp/tunnel.mjs login
   ```
2. Either create a local named tunnel (`cloudflared tunnel create masq-mcp` + DNS route `cloudflared tunnel route dns masq-mcp mcp.yourdomain.com`) and run:
   ```bash
   MASQ_API_TOKEN=YOUR_API_TOKEN node scripts/masq-mcp/tunnel.mjs named \
     --name masq-mcp --hostname mcp.yourdomain.com
   ```
   **OR** copy a tunnel token from the Cloudflare Zero Trust dashboard and run:
   ```bash
   MASQ_API_TOKEN=YOUR_API_TOKEN node scripts/masq-mcp/tunnel.mjs named \
     --token ZERO_TRUST_TOKEN --hostname mcp.yourdomain.com
   ```

Optional flags for both modes: `--port 35101`, `--auth-token <16+ chars>`, `--read-only`.

### Testing the remote endpoint

```bash
curl -X POST "https://YOUR_TUNNEL_URL/mcp" \
  -H "Authorization: Bearer YOUR_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

> **Reminder:** Your computer running Masq must stay awake (and browser windows visible for Search Traffic). Keep **Read-only mode** enabled when you only want inspection/analytics remotely.
