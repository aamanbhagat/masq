# Search Traffic automation: complete guide, examples and reference

> **Language:** English · [Hinglish version](SEARCH_TRAFFIC.hinglish.md)
>
> **Related docs:** [Full Masq guide](HOW_TO_USE.md) · [Part 16 overview](HOW_TO_USE.md#part-16-search-traffic-automated-search-clicks-and-analytics) · [Upgrade audit](SEARCH_AUTOMATION_UPGRADE_PLAN.md) · [Android ADB proxy](ANDROID_ADB.md) · [Gmail account safety](GMAIL_ACCOUNTS.md)

Search Traffic campaigns automate organic search workflows across **Google, Bing, DuckDuckGo, Yahoo, and Brave**: searching target keywords, finding your site accurately on search results pages (SERPs), clicking through with human-like pointer input (or recording impressions only), browsing landing and internal pages, rotating proxies safely, coordinating parallel profiles with zero duplicate keywords, and tracking honest click and rank analytics.

Every Search Traffic campaign compiles into a standard Masq flow (`kind: "search_boost"`), so it automatically supports **Run Plans**, **Schedules**, **Telegram notifications**, **Automation API / MCP**, **Trash & Restore**, and **`.masqflow.json` import/export**.

![How a Search Traffic campaign runs end to end](images/search-traffic-overview.png)

*End-to-end campaign flow: keyword sources → SQLite `search_leases` queue → active hours & engine localization → strict SERP filter → human click/browse or impression → Live DB Analytics, locked CSV/JSONL & alerts.*

---

## Contents

1. [Quick start (Level 0 — 5 minutes)](#1-quick-start-level-0--5-minutes)
2. [Presets comparison](#2-presets-comparison)
3. [Keyword sources & formats (simple to advanced)](#3-keyword-sources--formats-simple-to-advanced)
4. [Complete settings reference](#4-complete-settings-reference)
5. [Worked examples: simple to advanced](#5-worked-examples-simple-to-advanced)
6. [Analytics, Live DB & log schema](#6-analytics-live-db--log-schema)
7. [SQLite ledger, queue scoping & RPC API](#7-sqlite-ledger-queue-scoping--rpc-api)
8. [Input physics, stealth & operational checklist](#8-input-physics-stealth--operational-checklist)
9. [Runtime files & troubleshooting](#9-runtime-files--troubleshooting)
10. [Building desktop installers](#10-building-desktop-installers)
11. [Ask AI Advisor (auto-configure with follow-up questions)](#11-ask-ai-advisor-auto-configure-with-follow-up-questions)

---

## 1. Quick start (Level 0 — 5 minutes)

Use this path for your very first campaign so you can verify everything works before scaling up:

1. Open **Automations → Search Traffic** and click **New Campaign** (or pick the **Organic CTR** preset).
2. In **Target & search**, enter your **Target domain** (for example `example.com`).
   - Schemes (`https://`), `www.`, ports, and trailing slashes are stripped automatically.
   - Wildcard URL patterns also work (for example `example.com/blog/*` or `*.example.com/docs/*`).
3. Keep **Search engine** on **G + Bing** (default: 80% Google / 20% Bing) or pick one engine such as **Google** for testing.
4. Keep **Click policy** on **Strict human** so analytics reflect genuine pointer clicks only.
5. In **Keywords**, choose **Type list** and paste 2–5 real keywords your site already ranks for (on pages 1–3):
   ```text
   # My first test keywords
   acme bakery sourdough
   acme bakery downtown hours
   ```
6. Click **Save**, click **Run…**, pick one **already warmed-up** visible profile, and keep the browser window open (Masq's human input runs against visible browser windows, never minimized or headless).
7. When the run finishes, open the **Analytics** tab to inspect live SQLite events (`search_events`), or load the written CSV/JSONL log file.

> **Tip — deleting a campaign:** Deleting a campaign opens a confirmation dialog (**Move Campaign to Trash?**) and moves it to **Trash** along with its schedules and per-profile data so you can restore it later. Permanently purging a flow from Trash (or emptying Trash) also deletes its stored `search_events` and `search_leases`. Past run summaries stay in run history.

---

## 2. Presets comparison

All five presets apply tested patches over the defaults in `newSearchBoostSpec()`:

| Preset | Purpose | Key preset overrides |
|---|---|---|
| **Organic CTR** | Find, click & browse target on Google & Bing | `both`, `click_and_browse`, `strict_human`, `max_pages: 3`, `browse_seconds: "45-90"`, `keyword_pause: "10-20"`, `pool`, `max_retries: 2` |
| **Impression warmup** | Search & scroll SERPs without clicking through | `both`, `impression_only`, `max_pages: 5`, `browse_seconds: "0"`, `keyword_pause: "6-12"`, `other_sites_count: 0`, `warmup_before_search: true`, `mix_natural_queries: true` |
| **Mobile IP rotate** | Rotate proxy IP & fingerprint for each keyword | `google`, `click_and_browse`, `strict_human`, `max_pages: 3`, `browse_seconds: "60-120"`, `keyword_pause: "15-30"`, `proxy_mode: "ip"`, `rotate_per_keyword: true`, `rotate_fingerprint: true`, `clear_on_seed_rotate: true` |
| **Local SEO** | Regional engine routing, snippets & local packs | `google`, `localize_engine: true`, `serp_features: ["organic", "local_pack", "featured_snippet"]`, `max_pages: 3`, `browse_seconds: "50-100"`, `other_sites_count: 1`, `other_sites_mode: "before_target"`, `active_hours: "08:00-21:00"` |
| **Multi-engine discovery** | Spread runs across all five supported engines | `search_engine: "all"`, `engine_stickiness: "session"`, `serp_features: ["organic", "featured_snippet", "ai_overview", "sitelink"]`, `max_pages: 4`, `browse_seconds: "60-120"`, `target_internal_pages: "1-2"`, `log_format: "both"` |

---

## 3. Keyword sources & formats (simple to advanced)

You can feed keywords from inline text, a local file, a Google Search Console export, or a live remote URL.

### 3.1 Inline text (Simple)
Select **Type list** (`keyword_source: "inline"`). Separate entries by newlines, commas, or semicolons. Blank lines and `#` comments are ignored:

```text
# Branded & mid-funnel queries
best running shoes for flat feet
trail running shoes, waterproof hiking boots; acme footwear
```

### 3.2 Local `.txt`, `.csv`, or `.tsv` file (Intermediate)
Select **From file** (`keyword_source: "file"`) and point `keywords_file` to your file. RFC 4180 quoted commas, UTF-8 BOM, and Windows CRLF line endings are supported.

Plain text file (`keywords.txt`):
```text
# One keyword per line
plumber austin tx
emergency drain cleaning austin
"24 hour plumber, south austin"
```

### 3.3 Rich CSV / TSV columns (Advanced)
When a CSV/TSV contains a header row, Masq parses per-row metadata (`parseRichKeywords()`):

| Column | Accepted aliases | Purpose |
|---|---|---|
| `keyword` | *(first column or keyword header)* | Search query text (required) |
| `target_url` | `target`, `url`, `landing_page` | Optional preferred landing URL |
| `weight` | — | Relative priority weight |
| `max_clicks` | — | Per-keyword daily click cap override |
| `max_impressions` | `max_impressions_per_day`, `impression_cap` | Per-keyword daily impression cap |
| `engine` | — | Preferred engine tag |
| `country` | — | Country code tag |
| `lang` | — | Language tag |
| `tags` | — | Freeform grouping tags |
| `enabled` | — | Toggle rows on/off without deleting them |

Example (`rich-keywords.csv`):
```csv
keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled
"crm for small agency",https://example.com/crm-agency,3,5,40,google,US,en,bofu,true
"best client portal tool",https://example.com/portal,2,3,30,both,US,en,mofu,true
"old discontinued query",https://example.com/legacy,1,0,0,google,US,en,paused,false
```

### 3.4 Google Search Console (GSC) CSV import (Intermediate)
In the **Keywords** section, import your exported GSC **Queries.csv**. Masq ranks queries automatically by **striking-distance opportunity score** — prioritizing high-impression, low-CTR keywords sitting where a small organic lift moves the needle most.

### 3.5 Remote Sync URL (`keyword_sync_url`) (Advanced)
Provide an `http://` or `https://` endpoint in `keyword_sync_url`. Masq fetches it at startup **and** re-syncs between rounds (`round_num > 0`), deduplicates, and merges the list. It is valid even when inline/file keywords are empty.

Supported response bodies:

1. **JSON array:**
   ```json
   ["standing desk mat", "ergonomic footrest", "dual monitor arm"]
   ```
2. **JSON object:**
   ```json
   {
     "keywords": ["standing desk mat", "ergonomic footrest"]
   }
   ```
3. **CSV (including RFC 4180 quoted fields):**
   ```csv
   keyword,notes
   "standing desk, anti-fatigue",priority
   "adjustable laptop stand",secondary
   ```
4. **Plain text:** one keyword per line (`#` comments and blanks skipped).

---

## 4. Complete settings reference

Every default below matches `newSearchBoostSpec()` in [searchBoost.ts](../desktop/src/kit/searchBoost.ts).

### 4.1 Target & search
| Field | Default | Values / behavior |
|---|---|---|
| `target_domain` | `""` | Domain or wildcard pattern (`example.com`, `example.com/blog/*`, `*.example.com/docs/*`). |
| `search_engine` | `"both"` | `"both"` (Google + Bing), `"google"`, `"bing"`, `"duckduckgo"`, `"yahoo"`, `"brave"`, `"all"` (all 5). |
| `engine_google_pct` | `80` | Weight (%) for Google when `search_engine` is `"both"`. |
| `engine_stickiness` | `"session"` | `"session"` (keep chosen engine for the run) or `"per_keyword"` (re-roll per keyword). |
| `localize_engine` | `true` | Routes Google and Bing to regional domains using `proxy_country` (see table in 4.7). |
| `action_mode` | `"click_and_browse"` | `"click_and_browse"` or `"impression_only"` (search & scroll only, zero clicks). |
| `click_policy` | `"strict_human"` | `"strict_human"` (real pointer click only), `"allow_js_fallback"` (optional DOM `.click()` tagged `js_fallback`), `"allow_direct_fallback"` (direct navigation tagged `direct_fallback`, never counted as organic). |
| `verify_referrer` | `true` | Records `referer_ok` by checking whether `document.referrer` matches the search engine. |
| `serp_features` | `["organic"]` | Allowed placements: `organic`, `featured_snippet`, `ai_overview`, `sitelink`, `video`, `news`, `local_pack`. |
| `result_pick` | `"random"` | `"random"` or `"first"` when multiple results on your target domain appear. |
| `max_pages` | `3` | Maximum SERP pages scanned per keyword. |

**Strict SERP filtering:** Lookalike hosts (`notgoogle.com`, `mygoogle.example.com`), ads, hidden links, consent/bounce pages (`consent.google.*`, `/sorry/`), bare engine homepages, and unresolved redirectors are strictly excluded. Yahoo multi-subdomain links and `/RU=.../` redirect URLs are safely unwrapped before domain matching.

### 4.2 Keywords & queue coordination
| Field | Default | Values / behavior |
|---|---|---|
| `keyword_source` | `"inline"` | `"inline"` (Type list) or `"file"` (From file). |
| `keywords` | `""` | Inline keyword text. |
| `keywords_file` | `""` | Path to local `.txt`, `.csv`, or `.tsv` file. |
| `keyword_sync_url` | `""` | Optional `http(s)` URL synced at start and between rounds (`round_num > 0`). |
| `max_keywords` | `0` | Cap keywords per run (`0` = all). |
| `max_clicks_per_keyword` | `0` | Daily verified click cap per keyword (`0` = unlimited). Backed by SQLite `search_events` across all profiles, with sidecar JSONL fallback standalone. |
| `daily_click_budget` | `0` | Campaign-wide daily verified click cap across all profiles (`0` = unlimited). Switches to `impression_only` for the rest of the day once hit. |
| `ramp_daily_pct` | `0` | Optional daily ramp % applied to `daily_click_budget` (e.g., `25` → 25% Day 1, 50% Day 2, 75% Day 3, 100% Day 4+). |
| `use_shared_queue` | `true` | Coordinates keywords via SQLite `search_leases` scoped to `(flow_id, run_id, round)` so parallel profiles never duplicate work and recover expired leases after crashes. |
| `shuffle_keywords` | `true` | Shuffles keyword order before running. |

### 4.3 Proxy & identity
| Field | Default | Values / behavior |
|---|---|---|
| `proxy_mode` | `"pool"` | `"pool"` (proxy pool), `"ip"` (rotate IP URL), `"keep"` (keep profile proxy), or `"direct"`. |
| `proxy_country` | `""` | 2-letter ISO code (e.g. `US`, `IN`, `GB`, `DE`). Used for pool selection, engine localization, IP-country check, and DST-aware `active_hours`. |
| `proxy_unused` | `false` | Pick only unused proxies from the pool. |
| `proxy_working` | `false` | Pick only proxies that passed their last health check. |
| `proxy_fail_policy` | `"pause_and_alert"` | `"pause_and_alert"` (alerts, pauses, retries once on Resume), `"skip_keyword"`, `"stop"`, or `"allow_fallback"`. |
| `verify_ip_change` | `true` | Verifies exit IP via `api.ipify.org?format=json`, or **both** exit IP change and country match via `api.country.is/` when `proxy_country` is set. Warns and retries rotation once on mismatch. |
| `proxy_cooldown_min` | `30` | Minutes to quarantine a proxy after a bot check/CAPTCHA or error (`0` = off). Healthy rotations are never penalized. |
| `rotate_per_keyword` | `false` | Rotate proxy between keywords. |
| `rotate_on_start` | `false` | Rotate proxy immediately when the run starts. |
| `rotate_fingerprint` | `false` | Rotate browser fingerprint seed when rotating. |
| `clear_on_seed_rotate` | `true` | Clear cookies/storage when fingerprint seed rotates so old cookies never travel with a new fingerprint. |

### 4.4 Human behavior
| Field | Default | Values / behavior |
|---|---|---|
| `browse_seconds` | `"45-90"` | Target landing-page dwell time range (seconds). |
| `target_scroll_pct` | `"50-90"` | Scroll-depth percentage range (clamped 10–100%). Planned in read-only JS and executed exclusively via real mouse-wheel events (`hands.wheel`). |
| `target_internal_pages` | `"0-2"` | Same-origin internal page hops after landing (e.g. `"0"`, `"1-3"`). Skips anchors, `mailto:`/`tel:`/`javascript:`, auth/cart/checkout/unsubscribe URLs, downloads, hidden/tiny elements, and already-visited URLs. |
| `other_sites_count` | `1` | Number of non-target competitor/other results to browse. |
| `other_sites_mode` | `"before_target"` | `"before_target"`, `"random"`, or `"only_if_missing"`. |
| `other_sites_seconds` | `"8-22"` | Dwell time range on non-target sites (seconds). |
| `warmup_before_search` | `true` | Light warm-up browsing before the first search query. |
| `warmup_seconds` | `"12-25"` | Warm-up duration range (seconds). |
| `mix_natural_queries` | `true` | Mixes ordinary filler searches into the session so queries aren't 100% target-focused. |
| `natural_queries_file` | `""` | Optional `.txt` file of custom filler queries (`#` comments and blanks skipped). Falls back to built-in localized queries when missing/empty. |
| `read_before_click` | `true` | Natural pause on SERP before clicking a result. |
| `vary_browse_style` | `true` | Varies scrolling cadence and reading pauses between sessions. |
| `allow_serp_bar_reuse` | `true` | When already on the matching engine's SERP, types the next query straight into the search box instead of reopening the homepage. |

### 4.5 Pacing, resilience & reporting
| Field | Default | Values / behavior |
|---|---|---|
| `keyword_pause` | `"8-18"` | Wait range between keywords (seconds). |
| `max_retries` | `2` | Retries per failing keyword. |
| `backoff_base_sec` | `15` | Base exponential backoff delay on captcha/block events (lookup multiplier `1, 2, 4, 8, 16, 32, 64`). |
| `breaker_max_blocks` | `5` | Consecutive block threshold that trips the circuit breaker, stops runaway retries, and sends alerts. |
| `active_hours` | `""` | Allowed schedule window such as `09:00-18:00` or overnight `22:00-06:00`. Evaluated in the `proxy_country` DST-aware IANA timezone (`tz_now_minute`) when known, else local clock. Waits in 60 s chunks so **Stop** stays responsive. |
| `log_csv_path` | `"~/Downloads/search-traffic-log.csv"` | Base log path (extension normalized cleanly for `log_format: "both"`). |
| `log_format` | `"csv"` | `"csv"`, `"jsonl"`, or `"both"`. File-locked via sidecar `.lock` (`fcntl.flock` / `msvcrt.locking`). |
| `csv_per_profile` | `true` | Writes a separate file per profile when enabled (recommended for standalone exports). |
| `screenshot_on_issue` | `false` | Saves diagnostic PNGs to `~/Downloads/search-traffic-issues/` on captcha/block, click failure, and proxy failure. |
| `notify_telegram` | `false` | Emits structured `[telegram_alert]` lines that Masq's backend delivers natively through your linked Telegram bot. |
| `webhook_url` | `""` | Optional HTTP POST webhook endpoint for JSON alerts (Slack, Discord, n8n, custom API). |

### 4.6 Loop & after each run
| Field | Default | Values / behavior |
|---|---|---|
| `loop_runs` | `1` | Rounds per run (`1` = once; `>1` = repeat; `0` / **Until stopped** = run continuously until stopped). |
| `loop_pause` | `"15-30"` | Pause range between rounds (seconds). |
| `after_run_proxy` | `false` | Rotate proxy after each round. |
| `after_run_seed` | `false` | Rotate fingerprint seed after each round. |
| `after_run_clear` | `[]` | Data categories to clear after each round (`cache`, `cookies`, `history`, `session`, `passwords`, `everything`). |
| `clear_after_final` | `true` | Also run cleanup after the final round. |

### 4.7 Supported localized countries & DST-aware timezones
When `localize_engine: true` and `proxy_country` is set (also used by `active_hours` via Python `ZoneInfo` inside `runner/flow.py`):

| Code | Google host | Bing host | Language | IANA timezone |
|---|---|---|---|---|
| `US` | `google.com/?gl=us&hl=en` | `bing.com/?cc=us` | `en` | `America/New_York` |
| `CA` | `google.ca/?gl=ca&hl=en` | `bing.com/?cc=ca` | `en` | `America/Toronto` |
| `MX` | `google.com.mx/?gl=mx&hl=es` | `bing.com/?cc=mx` | `es` | `America/Mexico_City` |
| `BR` | `google.com.br/?gl=br&hl=pt-BR` | `bing.com/?cc=br` | `pt` | `America/Sao_Paulo` |
| `GB` / `UK` | `google.co.uk/?gl=gb&hl=en` | `bing.com/?cc=gb` | `en` | `Europe/London` |
| `DE` | `google.de/?gl=de&hl=de` | `bing.com/?cc=de` | `de` | `Europe/Berlin` |
| `FR` | `google.fr/?gl=fr&hl=fr` | `bing.com/?cc=fr` | `fr` | `Europe/Paris` |
| `ES` | `google.es/?gl=es&hl=es` | `bing.com/?cc=es` | `es` | `Europe/Madrid` |
| `IT` | `google.it/?gl=it&hl=it` | `bing.com/?cc=it` | `it` | `Europe/Rome` |
| `NL` | `google.nl/?gl=nl&hl=nl` | `bing.com/?cc=nl` | `nl` | `Europe/Amsterdam` |
| `AE` | `google.ae/?gl=ae&hl=en` | `bing.com/?cc=ae` | `en` | `Asia/Dubai` |
| `IN` | `google.co.in/?gl=in&hl=en` | `bing.com/?cc=in` | `en` | `Asia/Kolkata` |
| `SG` | `google.com.sg/?gl=sg&hl=en` | `bing.com/?cc=sg` | `en` | `Asia/Singapore` |
| `JP` | `google.co.jp/?gl=jp&hl=ja` | `bing.com/?cc=jp` | `ja` | `Asia/Tokyo` |
| `AU` | `google.com.au/?gl=au&hl=en` | `bing.com/?cc=au` | `en` | `Australia/Sydney` |

---

## 5. Worked examples: simple to advanced

### Example 1 (Simple) — First Organic CTR test for a blog
**Goal:** Confirm Masq finds your site on Google, performs a real pointer click, scrolls naturally, and logs honest metrics.

- **Preset:** Organic CTR
- **Target domain:** `myblog.example.com/articles/*`
- **Search engine:** `google`
- **Action mode:** `click_and_browse`
- **Click policy:** `strict_human`
- **Keywords (Type list):**
  ```text
  myblog coffee grinder review
  best burr grinder under 150 myblog
  ```
- **Max pages:** `3`
- **Browse seconds:** `45-90`
- **Internal pages:** `0-1`
- **Proxy mode:** `keep` (use the profile's existing residential proxy)
- **Run on:** 1 warmed-up visible profile.

**What to verify in Analytics:** `organicClicks > 0`, `jsFallbackClicks == 0`, `directFallbackClicks == 0`, and `refererOkCount > 0`.

```mermaid
flowchart LR
  A["New Campaign<br/>(Organic CTR preset)"] --> B["myblog.example.com/articles/*<br/>+ 2 inline keywords"]
  B --> C["Google SERP<br/>(max_pages: 3)"]
  C --> D["strict_human<br/>pointer click"]
  D --> E["Browse 45-90s<br/>0-1 internal pages"]
  E --> F["Live DB Analytics<br/>organicClicks + referer_ok"]
```

---

### Example 2 (Intermediate) — Impression-only warmup for a new domain
**Goal:** Build natural search exposure and SERP scrolling signals without sending premature clicks to a brand-new site.

- **Preset:** Impression warmup
- **Target domain:** `newshop.example.com`
- **Action mode:** `impression_only`
- **Max pages:** `5`
- **Other sites count:** `0`
- **Warmup before search:** `true` (`12-25` s)
- **Mix natural queries:** `true`
- **Custom filler queries file (`~/Documents/natural-queries.txt`):**
  ```text
  # Ordinary regional queries
  weather tomorrow
  best banana bread recipe
  local library hours
  ```
- **Loop:** `Once`, scheduled once per day via the **Schedule** tab.

---

### Example 3 (Intermediate) — Local SEO campaign with GSC import & active hours
**Goal:** Target high-impression, low-CTR regional queries during realistic daytime hours in India or Germany.

- **Preset:** Local SEO
- **Target domain:** `dentalcare.example.in`
- **Search engine:** `google` with `localize_engine: true`
- **SERP features:** `organic`, `local_pack`, `featured_snippet`
- **Keywords:** Import your GSC **Queries.csv** (picks top striking-distance queries automatically).
- **Proxy mode:** `pool`, `proxy_country: "IN"`, `proxy_working: true`, `proxy_unused: true`
- **Active hours:** `09:00-20:30` *(evaluated in `Asia/Kolkata` automatically!)*
- **Other sites:** `1` (`before_target`, `8-22` s) — browses one competing result first, then returns to the SERP and clicks yours.
- **Verify IP change:** `true` (checks both IP change and `IN` country match via `api.country.is/`).

![Check Profile before running regional campaigns](images/45-profile-check.png)

*Always verify proxy country, timezone, locale, DNS, and WebRTC alignment with **Check Profile…** before launching regional SEO campaigns.*

---

### Example 4 (Advanced) — Multi-profile parallel pool with budgets, ramp & rich CSV
**Goal:** Run 10 profiles in parallel with zero duplicate keywords, daily click caps, gradual ramp-up, proxy quarantining, and live alerts.

1. Create `~/Documents/campaign-keywords.csv`:
   ```csv
   keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled
   "b2b invoice automation",https://saas.example.com/invoicing,3,4,40,google,US,en,core,true
   "accounts payable workflow",https://saas.example.com/ap,2,3,30,both,US,en,core,true
   "automated vendor billing",https://saas.example.com/billing,2,3,25,bing,US,en,secondary,true
   ```
2. Configure the campaign:
   - **Target domain:** `saas.example.com`
   - **Keyword source:** `file` → `~/Documents/campaign-keywords.csv`
   - **Use shared queue:** `true` (each of the 10 profiles claims unique keywords from SQLite `search_leases`; crashed profiles release expired leases automatically after 300 s default TTL).
   - **Daily click budget:** `40`
   - **Ramp daily %:** `25` *(Day 1 = 10 clicks, Day 2 = 20, Day 3 = 30, Day 4+ = 40; switches automatically to `impression_only` once hit!)*
   - **Max clicks per keyword:** `4` *(fallback cap when a CSV row leaves `max_clicks` blank)*
   - **Proxy mode:** `pool`, `proxy_country: "US"`, `proxy_working: true`, `proxy_cooldown_min: 45`, `proxy_fail_policy: "pause_and_alert"`
   - **Click policy:** `strict_human`
   - **Internal pages:** `1-3`, **Target scroll %:** `55-92`
   - **Log format:** `both` (`csv` + `jsonl`, safe for parallel appends via sidecar `.lock`)
   - **Screenshot on issue:** `true`
   - **Circuit breaker max blocks:** `5`, **Backoff base sec:** `20`
   - **Telegram alerts:** `true` *(link your bot in **Settings → Telegram**)*
   - **Webhook URL:** `https://hooks.example.com/masq-search`
3. Attach the campaign to a **Run Plan** or **Schedule** targeting your 10 warmed-up profiles.

![Parallel multi-profile queue and daily budget flow](images/search-traffic-parallel-flow.png)

*How 10 parallel profiles claim unique keywords from SQLite `search_leases`, enforce the daily click budget + 25%/day ramp, quarantine blocked proxies, append safely via sidecar `.lock`, and stream into Live DB Analytics and alerts.*

![Scheduling multi-profile runs in Run Plans](images/48-run-plans.png)

---

### Example 5 (Advanced) — Mobile 4G/5G IP rotation overnight window
**Goal:** Use a real Android phone or rotating mobile proxy (see [ANDROID_ADB.md](ANDROID_ADB.md)) to give every keyword a clean IP and matching fingerprint.

- **Preset:** Mobile IP rotate
- **Proxy mode:** `ip`
- **Rotate on start:** `true`
- **Rotate per keyword:** `true`
- **Verify IP change:** `true`
- **Rotate fingerprint:** `true`
- **Clear on seed rotate:** `true` *(prevents leaking prior cookies onto the new fingerprint)*
- **Proxy fail policy:** `pause_and_alert` *(pauses cleanly if airplane-mode rotation stalls, notifies Telegram, and retries once when you click Resume)*
- **Active hours:** `22:00-06:00` *(overnight window wraps cleanly across midnight!)*
- **Loop:** `Repeat` (`3` rounds), `loop_pause: "60-120"`, `after_run_clear: ["cache", "cookies", "session"]`, `clear_after_final: true`.

![Proxy rotation, verification and failure handling](images/search-traffic-proxy-rotation.png)

*Every trigger (`rotate_on_start`, `rotate_per_keyword`, CAPTCHA/block) rotates IP + optional fingerprint seed, wipes cookies when `clear_on_seed_rotate` is enabled, verifies IP & country once, retries once on mismatch, and falls back to your chosen `proxy_fail_policy`.*

![Proxy rotation step settings inside a Masq flow](images/51-change-proxy.png)

---

### Example 6 (Advanced) — Webhook alerts, **Open as Flow**, and RPC automation
**Webhook JSON payload** posted on `campaign_start`, `proxy_failed`, `circuit_breaker`, and `campaign_finished`:
```json
{
  "event": "campaign_finished",
  "message": "Completed round 1",
  "text": "[Masq Search Traffic] campaign_finished — saas.example.com: Completed round 1",
  "run_id": "run_8f21...",
  "profile": "US-Profile-03",
  "domain": "saas.example.com",
  "engine": "both",
  "impressions": 12,
  "organic_clicks": 8,
  "fallback_clicks": 0,
  "captcha_blocks": 1,
  "errors": 0,
  "timestamp": "2026-12-30 14:22:10"
}
```

**Customizing compiled steps:** Click **Open as Flow** in the campaign row menu to duplicate any campaign as a normal editable flow (for example, to add custom login steps, extra form checks, or conditional Telegram reports).

**Inspecting search events & queue status via Masq's Automation API** (see [Part 6](HOW_TO_USE.md#part-6-settings) for API token setup):
- List recent events: RPC `list_search_events` with `{ "flow_id": "<id>", "limit": 200 }`
- Check proxy health & cooldowns: RPC `list_search_proxy_health`
- Inspect live queue progress: RPC `search_queue_status` with `{ "flow_id": "<id>" }`
- Clear stored events for a campaign: RPC `clear_search_events` with `{ "flow_id": "<id>" }`

```mermaid
sequenceDiagram
  participant Runner as Profile Runner
  participant Core as Masq Core (SQLite)
  participant Hook as Telegram / Webhook
  Runner->>Core: ask("search_ledger", queue_claim)
  Core-->>Runner: unique keyword (lease TTL 300s)
  Runner->>Core: emit search_event (click_method, rank)
  Core-->>Hook: alert on proxy_failed / circuit_breaker / finish
  Runner->>Core: ask("search_ledger", queue_complete)
```

---

## 6. Analytics, Live DB & log schema

Open the **Analytics** tab inside any Search Traffic campaign:

- **Live DB (default):** Automatically aggregates SQLite `search_events` across all profiles for that campaign. Use **Refresh** to reload and **Clear DB** to wipe only that campaign's event rows.
- **File import:** Select one or **multiple** `.csv` or `.jsonl` logs (or JSON array exports) to merge reports across machines. Malformed JSONL lines are skipped safely without breaking the import.
- **Honest metrics:** Separates **organic human clicks** (`click_method: "human"`) from `js_fallback` and `direct_fallback`, and reports CTR, fallback %, captcha/block %, error %, and verified referrer %.
- **Breakdowns:** Rank buckets (`#1`, `#2–3`, `#4–10`, `#11+`, `Not found`), per-keyword rank trends (`bestRank`, `latestRank`, `avgRank`), per-engine, per-proxy, and live proxy health/cooldowns.
- **Export CSV:** Downloads the aggregated report (`exportRowsToCsv`).

![Click policy and honest analytics classification](images/search-traffic-click-honesty.png)

*Fallback clicks (`js_fallback`, `direct_fallback`) and `impression_only` rows are isolated strictly from `organicClicks` so CTR always reflects genuine pointer clicks.*

### Log columns (22 fields — CSV & JSONL)
`run_id`, `timestamp`, `profile`, `engine`, `engine_host`, `country`, `proxy`, `keyword`, `found`, `page`, `organic_rank`, `visual_position`, `serp_feature`, `clicked`, `click_method`, `referer_ok`, `status`, `url`, `dwell_sec`, `attempt_num`, `duration_ms`, `notes`

---

## 7. SQLite ledger, queue scoping & RPC API

Inside Masq, three SQLite tables (`core/src/db.rs`) coordinate campaigns reliably across profiles and crashes:

| Table | Primary key | Purpose |
|---|---|---|
| `search_events` | `id` (auto-increment) | Stores every search event (`flow_id`, `run_id`, `profile_id`, `timestamp`, JSON `data`). Drives Analytics, daily click caps, budgets, and ramp checks. |
| `search_leases` | `(flow_id, keyword_key)` | Distributed claim/lease queue. Runner requests scope `flow_id` as `{flow_id}:{run_id}:r{round}` so separate runs and rounds never collide or exit prematurely as "drained". |
| `search_proxy_cooldowns` | `proxy` | Persistent quarantine timestamps (`until_ts`, `reason`, `blocks`, `updated_at`) for proxies hit by CAPTCHAs or errors. |

**Exposed RPC methods (`core/src/rpc.rs`):**
`list_search_events`, `clear_search_events`, `list_search_proxy_health`, `search_queue_seed`, `search_queue_claim`, `search_queue_complete`, `search_queue_status`, `search_queue_reset`.

**Internal runner `search_ledger` ops (`core/src/search_ledger.rs`):**
`queue_seed`, `queue_claim`, `queue_complete`, `queue_status`, `queue_reset`, `click_count`, `cooldown_check`, `cooldown_mark`, `proxy_health`.

---

## 8. Input physics, stealth & operational checklist

- **Procedural human input (`runner/hands.py`):** Pointer travel, clicks, wheel/trackpad scrolling, and keystrokes are synthesized procedurally from each profile's persistent motor persona (`motor.json`) — never replayed from canned recordings.
- **High-precision Windows frame pacing (`v0.4.44+`):** `_walk()` anchors timing to `perf_counter` and stamps `last_sent` *after* yielding so the queued pointer move task has executed, preventing two `mouseMoved` events from landing in the same frame even under event-loop stalls.
- **Read-only scroll planning:** `TARGET_SCROLL_PCT_JS` computes step count and delta only (zero `window.scrollTo` calls). Every pixel moves via `hands.wheel(...)`.
- **Neutral DOM markers:** Selection helpers use `data-r-sel`, `data-r-alt`, and `data-nav-next` (no `data-masq-*` attributes) and remove them immediately after use.
- **Visible browser windows only:** Do not use headless or minimized windows. Pointer moves require the browser window to be actively rendered; if minimized, Masq pauses with a clear message instead of hanging.

### Operational do's and don'ts
- **Do** use clean residential or mobile/ISP proxies matched to timezone, locale, DNS, and WebRTC (verify with **Check Profile…**).
- **Do** warm up fresh profiles first (see [Part 4 of the main guide](HOW_TO_USE.md#part-4-warm-up)).
- **Do** keep `click_policy: "strict_human"` and realistic CTR (mix impressions, `other_sites_count`, and natural queries).
- **Don't** run `allow_direct_fallback` when stealth or honest CTR reporting matters.
- **Don't** run aggressive 100% click rates on zero-history profiles or datacenter IPs.
- **CAPTCHA support:** reCAPTCHA (including `/enterprise/anchor`), Cloudflare Turnstile, and **hCaptcha** are supported via 2Captcha / Anti-Captcha / CapSolver configured in **Settings → Captcha**. Bing `#b_captcha` triggers immediate cooldown and proxy rotation.

---

## 9. Runtime files & troubleshooting

| File | Location | Purpose |
|---|---|---|
| Log file | `log_csv_path` (default `~/Downloads/search-traffic-log.csv`) | CSV and/or JSONL results (parallel-safe via lock). |
| Sidecar lock | `<log>.lock` | Serializes concurrent appends (`fcntl.flock` / `msvcrt.locking`). |
| Click-cap ledger | `*-ledger.jsonl` beside log | Standalone fallback when running outside Masq core. |
| Cooldown ledger | `*-proxy-cooldown.jsonl` beside log | Standalone fallback when running outside Masq core. |
| Issue screenshots | `~/Downloads/search-traffic-issues/` | Saved diagnostic PNGs when `screenshot_on_issue: true`. |

### Common issues & fixes
| Symptom | Cause | Fix |
|---|---|---|
| Campaign stops immediately with "drained" on Run 2 | Old versions shared queue key without `run_id`/round | Upgrade to `v0.4.44+` (queue scopes automatically per `{flow_id}:{run_id}:r{round}`). |
| `proxy_failed` pauses run | Rotation URL timed out or IP/country didn't change | Check proxy endpoint & `proxy_country`, resume to retry once, or switch `proxy_fail_policy` to `skip_keyword`. |
| `referer_ok` is `false` on clicks | Site uses strict referrer policy, intermediate redirect, or `allow_direct_fallback` | Switch to `strict_human`; verify landing page doesn't strip referrer before scripts run. |
| Browser pauses saying it stopped taking input | Window is minimized, hidden on another desktop, or running headless | Bring the browser window back into view (keep Search Traffic non-headless). |
| Analytics looks empty after a run | Checking a CSV from another path, or standalone run didn't emit SQLite events | Click **Refresh** on **Live DB**, or manually load the `.csv`/`.jsonl` file configured in `log_csv_path`. |
| Many `captcha_blocked` rows | Low-reputation IP, high click rate, or too little cooldown | Raise `proxy_cooldown_min` (e.g. `45-60`), enable `mix_natural_queries`, add `daily_click_budget` + `ramp_daily_pct`, and switch to cleaner residential/mobile proxies. |

---

## 10. Building desktop installers

Installers (`.dmg`, `.exe`/`.msi`, `.AppImage`/`.deb`/`.rpm`) must be built natively per OS via `.github/workflows/release.yml` (PyInstaller cannot cross-compile):

1. Push your changes to GitHub.
2. Open **Actions → release → Run workflow**, or push a version tag such as `v0.4.44` to build all four targets (`macos-15`, `macos-15-intel`, `windows-latest`, `ubuntu-22.04`) and attach all 7 installers to a draft GitHub Release.
3. Verify every asset uploaded and publish the release (`gh release edit v0.4.44 --draft=false --latest`).

---

## 11. Ask AI Advisor (auto-configure with follow-up questions)

Click **Ask AI** in the Search Traffic editor top bar (beside **Open as Flow** and **Run**) to open the **AI Advisor** panel. Describe your goal in plain language — the advisor asks 1–4 crisp follow-up questions (with clickable quick-pick chips and free-text input) and automatically configures the best validated `SearchBoostSpec` settings into your draft.

![Ask AI Advisor: from follow-up questions to auto-configured campaign](images/search-traffic-ai-advisor.png)

*Multi-turn interview across Claude, online APIs, local Ollama/LM Studio (strict local privacy), or MCP → strict 59-key validation & clamping → before/after diff card → auto-applied to draft with one-click Undo.*

### 11.1 Works with every AI option in **Settings → AI**

| Dropdown choice | What it uses | Fallback / privacy behavior |
|---|---|---|
| **As in Settings → AI** | Your default `flow` / `ask` AI job | Uses `ai_backup` order (auto-switches to MCP mode if default job is `"chat"`). |
| **Claude chat (MCP)** | External MCP client (e.g. Claude Desktop) | Shows one-click **Copy prompt** + **Paste AI reply** box; MCP models can also call `masq_save_search_campaign` directly. |
| **On this computer (local)** | Ollama, LM Studio, or localhost Custom | **Strict local only** — never falls back to an online API. |
| **Online (API)** | Claude, OpenAI, Gemini, xAI Grok, DeepSeek, Mistral, Groq, OpenRouter, Custom | Ordered by `ai_backup` priority. |
| **Named connection** | Any single AI configured in **Settings → AI** | Local connections still only fall back to other local models; online connections use `ai_backup`. |

All API and local calls route through Masq core's `api.aiAsk` (`runner/llm.py:ask_once`), avoiding browser CORS limits for local models.

### 11.2 Simple to advanced usage

- **Simple (1 prompt → auto-config):** Click **Ask AI**, choose a starter chip (or type *"Warm up my brand-new site `newshop.example.com` with impressions only"*), click **Configure now** (or answer 2 quick questions), review the **Before → After diff**, and click **Save**.
- **Intermediate (guided follow-ups):** Describe a goal like *"Rank `dentalcare.example.in` in India with 5 proxies"* → click quick-pick options for domain age, proxy type, and risk tolerance → click **Send answers** → keep chatting to refine (*"switch active hours to 09:00-20:30 and add local_pack"*). Use **Undo these changes** on any card to revert immediately.
- **Advanced (MCP / Claude Desktop):** Pick **Claude chat (MCP)** inside the panel (or prompt Claude Desktop directly when connected to `scripts/masq-mcp/server.mjs`):
  1. `masq_get_search_traffic_schema` — loads the full v2 settings schema, defaults, 5 presets, and interview guidelines.
  2. Claude asks you follow-up questions in chat.
  3. `masq_save_search_campaign` — sanitizes and clamps your approved `patch` (59 validated keys, optional `preset` and `flow_id`), compiles the full `search_boost` flow, and saves it straight to Masq.

### 11.3 Safety guarantees & JSON contract
- **Strict sanitizer (`desktop/src/kit/searchBoostAI.ts`):** Handles structured JSON as well as fenced/prose JSON from smaller local models. Clamps numeric bounds, validates enums, range strings (`"min-max"`), `active_hours` (`HH:MM-HH:MM`), and `http(s)` URLs; drops unknown keys; and never invents fake domains, file paths, or webhook URLs.
- **Draft-first editing:** Even with **Apply recommended settings to draft automatically** turned on, changes only enter the editable draft until you press **Save** in the bottom `SaveBar`.

```json
{
  "mode": "configure",
  "summary": "Safe Local SEO setup for India with residential pool proxies and daytime hours.",
  "patch": {
    "target_domain": "dentalcare.example.in",
    "search_engine": "google",
    "localize_engine": true,
    "proxy_mode": "pool",
    "proxy_country": "IN",
    "serp_features": ["organic", "local_pack", "featured_snippet"],
    "click_policy": "strict_human",
    "active_hours": "09:00-20:30"
  },
  "rationale": ["Keeps click_policy strict_human for genuine pointer clicks."],
  "warnings": ["Keep browser windows visible (never minimized or headless)."]
}
```
