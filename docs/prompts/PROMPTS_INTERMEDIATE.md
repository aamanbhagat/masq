# Intermediate Prompts (Level 2)

Multi-step automations, regional SEO, CSV keyword workflows, proxy pools, schedules, retries, and debugging. Replace `<PLACEHOLDERS>` with your real details.

---

## 1. Search Traffic v2 (Intermediate)

### 1.1 Local SEO campaign with GSC import & regional active hours
> Set up a **Local SEO** Search Traffic campaign for `<domain.tld>` targeting `<COUNTRY_CODE>` (e.g. `US`, `IN`, `GB`, `DE`).
> Ask me 3 short follow-up questions about my domain age, proxy pool count, and target business hours.
> Then configure `localize_engine: true`, `serp_features: ["organic", "local_pack", "featured_snippet"]`, `other_sites_count: 1` (`before_target`), `click_policy: "strict_human"`, `verify_ip_change: true`, and DST-aware `active_hours`. Also generate 15 natural regional filler queries for `natural_queries_file`.

### 1.2 Turn my Google Search Console export into a rich CSV
> Here is my pasted GSC `Queries.csv` data (query, clicks, impressions, CTR, position):
> ```csv
> <PASTE_GSC_ROWS>
> ```
> Pick the top 20 **striking-distance opportunities** (high impressions, position 4–25, low CTR) and convert them into a Masq **rich CSV** (`keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled`). Explain why each cluster gets its `weight` and `max_clicks` cap.

### 1.3 Balance traffic across all 5 search engines
> Configure a **Multi-engine discovery** campaign for `<domain.tld>` with `search_engine: "all"`, `engine_stickiness: "session"`, `max_pages: 4`, `target_internal_pages: "1-2"`, `log_format: "both"`, and realistic dwell ranges (`60-120` s). Tell me how to compare per-engine block rates and CTR in **Analytics**.

### 1.4 Honest analytics review after a test run *(MCP)*
> Call `masq_list_search_events` (for `<FLOW_ID>`, limit 200) and `masq_list_search_proxy_health`. Produce an honest audit:
> - Organic human clicks vs `js_fallback` vs `direct_fallback`
> - CTR, `referer_ok %`, CAPTCHA/block rate, and `not_found %`
> - Top 5 worst-performing keywords or proxies
> - Exact config adjustments to improve health without sacrificing stealth.

---

## 2. Flows: Robustness, Retries & Input Tables

### 2.1 Harden an existing flow against flakiness *(MCP or JSON)*
> Fetch `<FLOW_ID>` via `masq_get_flow` (or use the pasted JSON below). Add production-grade reliability:
> - Replace brittle sleeps with explicit element waits
> - Add retry + exponential backoff around flaky navigation steps
> - Pause with a human-in-the-loop question if a bot check or unexpected login screen appears
> - Add backup selectors where appropriate
> Validate with `masq_validate_flow` before updating, then show me a diff summary.

### 2.2 Parameterize a flow with per-profile inputs *(MCP)*
> Take `<FLOW_ID>` and convert hardcoded values (`<EMAIL/CITY/KEYWORD/URL>`) into flow variables/input rows. Save sample input rows via `masq_save_flow_inputs`, validate the updated flow, and show me how to run it across 5 profiles with different data per profile.

### 2.3 Debug a failed run and retry only failed profiles *(MCP)*
> Inspect `<RUN_ID>` via `masq_get_run` (and `masq_get_flow_health`). Identify the exact step and root cause for each failed profile (selector change, proxy timeout, CAPTCHA, timeout, missing login). Fix the flow if it's a selector/timing bug, validate, and ask before calling `masq_retry_failed_run`.

---

## 3. Scrapers (Multi-Page & Detail Pages)

### 3.1 Paginated catalog + detail page scraper
> Design a Masq **Scraper** for `<CATEGORY_URL>` that:
> 1. Paginates via **Next** up to `<N>` pages (respects `robots.txt`, random `2-5` s pause)
> 2. Opens each item's detail page to collect `sku`, `price`, `stock`, `specs`, and `image_url`
> 3. Deduplicates by `sku`, cleans prices to numeric values, skips rows missing `title`
> 4. Exports **CSV + Excel (.xlsx) + SQLite**.

### 3.2 Whole-page content & contact extractor
> Configure a **Whole pages** Masq Scraper for a list of `<N>` URLs (from a file) to extract clean Markdown text, headings, JSON-LD structured data, tables (separate CSVs), emails, phones, and social links — shared evenly across `<M>` profiles.

---

## 4. Proxies, Groups & Templates

### 4.1 Organize profiles into groups from a reusable template *(MCP)*
> Create a profile group named `<GROUP_NAME>` (`masq_save_group`), inspect my proxy pool (`masq_list_proxies`), run health checks (`masq_check_pool_proxies`), create a reusable template (`masq_save_template`) matching `<COUNTRY>` + `<ENGINE>`, and prepare `<N>` profiles (ask before creating/spending proxies).

### 4.2 Enable automatic proxy watch & replace dead spares *(MCP)*
> Inspect `masq_get_proxy_watch`, check all proxies (`masq_check_pool_proxies`), list dead proxies and affected profiles, and propose a safe `masq_set_proxy_watch` interval (never too aggressive) plus replacement plan with `masq_replace_dead_proxies`. Ask confirmation before applying.

---

## 5. Schedules & Sign-Ups

### 5.1 Daily staggered schedule with random spread *(MCP)*
> Create a schedule (`masq_create_schedule`) for `<FLOW_ID>` across profiles `<PROFILE_IDS>` running every day at `<TIME>` with a realistic random spread (`<15-45>` min). Run `masq_preflight_flow` first and confirm all profiles are warmed and proxies are healthy.

### 5.2 Safe account sign-up workflow with AI rescue
> Help me configure a Masq sign-up workflow for `<SITE_URL>` respecting Masq's safety rules (max 3 new accounts per site/day, profile warm-up first, matching email domain, `ai: "chat"` or configured rescue budget). List every failure condition that should pause for human approval instead of retrying blindly.
