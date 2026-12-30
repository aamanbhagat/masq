# Advanced Prompts (Level 3–4)

Production multi-profile orchestration, distributed queues, daily ramps, mobile 4G/5G ADB rotation, Run Plans, Cloud Browsers, Remote MCP operations, and full-system audits.

---

## 1. Large-Scale Search Traffic v2 (10–50 Profiles)

### 1.1 Multi-profile parallel pool with SQLite `search_leases`, budget & ramp
> Call `masq_get_search_traffic_schema` and inspect my profiles/proxies first.
> Design a production **parallel Search Traffic campaign** for `<domain.tld>` across `<10>` warmed `<COUNTRY>` profiles:
> - `use_shared_queue: true` (SQLite `search_leases` scoped to `{flow_id}:{run_id}:r{round}` for zero duplicates and crash recovery)
> - `shuffle_keywords: true`
> - `daily_click_budget: <40>`, `ramp_daily_pct: <25>`, `max_clicks_per_keyword: <4>`
> - `proxy_mode: "pool"`, `proxy_country: "<CC>"`, `proxy_working: true`, `proxy_cooldown_min: 45`, `verify_ip_change: true`, `proxy_fail_policy: "pause_and_alert"`
> - `click_policy: "strict_human"`, `target_scroll_pct: "55-92"`, `target_internal_pages: "1-3"`, `other_sites_count: 1`
> - `backoff_base_sec: 20`, `breaker_max_blocks: 5`, `log_format: "both"`, `screenshot_on_issue: true`, `notify_telegram: true`
> Ask me 3–4 confirming questions first (domain maturity, keyword list/sync URL, active hours, webhook URL), generate a matching `rich-keywords.csv`, configure via `masq_save_search_campaign`, and run `masq_preflight_flow`.

### 1.2 Mobile 4G/5G ADB / rotating proxy overnight campaign
> Configure a **Mobile IP rotate** campaign using my Android ADB phone / rotating mobile proxy endpoint:
> - `proxy_mode: "ip"`, `rotate_on_start: true`, `rotate_per_keyword: true`, `verify_ip_change: true`
> - `rotate_fingerprint: true`, `clear_on_seed_rotate: true`
> - `proxy_fail_policy: "pause_and_alert"` (pause & Telegram alert if airplane-mode toggle stalls)
> - `active_hours: "22:00-06:00"` (overnight DST-aware window)
> - `loop_runs: 3`, `loop_pause: "60-120"`, `after_run_clear: ["cache", "cookies", "session"]`, `clear_after_final: true`
> Verify my connected Android phones (`masq_list_android_phones`) and warn about any overheating/battery/carrier-NAT risks.

### 1.3 Dynamic remote keyword sync + Webhook automation pipeline
> Design an end-to-end automated keyword pipeline:
> 1. Show me a JSON/CSV endpoint format for `keyword_sync_url` (re-synced automatically between rounds when `round_num > 0`)
> 2. Provide a small webhook receiver (Node/Express or n8n/Cloudflare Worker) that consumes Masq's `campaign_start`, `proxy_failed`, `circuit_breaker`, and `campaign_finished` JSON POST payloads and posts concise Slack/Discord/Telegram alerts with CTR and block rate
> 3. Configure the Search Traffic campaign to use that exact flow safely.

### 1.4 Queue recovery & diagnostics *(MCP)*
> Check `masq_search_queue_status` for `<FLOW_ID>`, `masq_list_search_proxy_health`, and the latest 200 events via `masq_list_search_events`. Diagnose any stuck leases, hot/quarantined proxies, or abnormal block spikes. Recommend exact cooldown/ramp adjustments before calling `masq_search_queue_reset` (ask confirmation first).

---

## 2. Multi-Profile Run Plans & Hybrid Orchestration

### 2.1 Build a multi-stage Run Plan *(MCP)*
> Create a multi-stage **Run Plan** (`masq_save_plan`) that runs:
> - **Wave 1:** Warm-up / impression campaign on `<GROUP_A>` (`concurrency: 3`, rolling window)
> - **Wave 2 (after pause):** Organic CTR campaign on `<GROUP_B>` (`concurrency: 5`)
> - **Wave 3:** Verification scraper checking target URLs & SERP health
> Show me the exact plan JSON, wait times, failure policy, and ask before calling `masq_start_plan`.

### 2.2 Browser Synchronizer QA & multi-account workflow *(MCP)*
> Inspect open profiles (`masq_list_profiles`), arrange them cleanly (`masq_arrange_windows`, grid layout), and prepare a **Synchronizer** session (`masq_sync_start`) with `<LEADER_PROFILE>` mirroring to `<FOLLOWER_PROFILES>`. Tell me exactly which actions are safe to mirror and which should stay isolated per profile.

---

## 3. Cloud Browsers, Phones & Hybrid Control

### 3.1 Cloud Browser vs Local Profile decision + execution *(MCP)*
> I need to run `<TASK_DESCRIPTION>` at `<SCALE>`. Check `masq_cloud_list`, `masq_list_phones`, and `masq_list_profiles`. Recommend whether local profiles (free/warm/persistent cookies), Clearcote cloud browsers, or Mobilerun cloud phones are best for cost, stealth, and uptime — then draft the exact plan.

### 3.2 Pause/resume human-in-the-loop agent orchestration *(MCP)*
> Launch `<FLOW_ID>` via `masq_run_flow` (`wait: true`). Whenever a step pauses with `waiting_for_question: true` (or `masq_wait_for_question`), inspect the page context carefully:
> - Answer safe low-risk decisions directly via `masq_answer_question`
> - Ask **me** before submitting payments, deleting accounts, accepting legal agreements, or solving unexpected security prompts
> Continue until all profiles finish, then summarize every decision made.

---

## 4. Production Ops, Security & Remote MCP

### 4.1 Weekly full-fleet health audit *(works even in `--read-only` Remote MCP!)*
> Perform a complete read-only weekly audit using:
> `masq_get_runtime_info`, `masq_list_profiles`, `masq_list_proxies`, `masq_get_proxy_watch`, `masq_get_flows_health`, `masq_list_search_proxy_health`, `masq_list_warmups`, `masq_list_schedules`, `masq_list_plans`, `masq_list_runs`, `masq_get_traffic`, and `masq_cleanup_scan` (days: 30).
> Output an executive report with:
> 1. **Critical issues** (failing flows, blocked proxies, stuck warm-ups, expiring credits)
> 2. **Warning trends** (rising block rate, high proxy bandwidth, stale schedules)
> 3. **Cleanup candidates** (estimated disk space reclaimable)
> 4. **Top 5 prioritized actions** for next week.
> Do **not** execute any mutations or deletions.

### 4.2 Self-healing flow architecture blueprint
> Design a reusable master + sub-flow architecture in Masq for `<BUSINESS_PROCESS>`:
> - Shared `login_guard` sub-flow
> - Shared `captcha_or_block_handler` sub-flow
> - Per-site extractor sub-flow
> - Centralized error logger + Telegram alert
> Output validated JSON for each sub-flow, variable contracts (`inputs`/`outputs`), and rollback plan using `masq_list_flow_versions` / `masq_restore_flow_version`.

### 4.3 Live Remote MCP incident triage (mobile/travel)
> *(For use from phone/laptop via Cloudflare Tunnel `--read-only` or full MCP)*
> Check the last 10 runs (`masq_list_runs`), pending questions (`masq_get_pending_questions`), and Search Traffic proxy health (`masq_list_search_proxy_health`). In under 10 lines tell me:
> 1. Is anything currently stuck, paused, or blocked?
> 2. Which profiles/proxies caused errors?
> 3. One recommended immediate action (pause/stop/resume/retry).
