# Masq Search Automation — Audit & End-to-End Upgrade Plan

> **Scope:** Complete technical audit of the current Search Traffic automation (`search_boost` flow compiler, campaign UI, and runner handlers) plus the feature architecture required to turn it into a reliable, measurable, full end-to-end search automation system.
>
> **Status (implemented):** The v2 compiler hardening, locked CSV/JSONL logging, RFC 4180/GSC/analytics module, Analytics tab, all 11 executable runtime options, and stealth fixes (real `hands.wheel` target-depth scrolling + cleaned-up neutral DOM attributes) are complete and verified by unit tests (28/28 TS, 4/4 Python file-locking), `checkFlow.ts` (0 problems/0 warnings), build, and typecheck. See **[docs/SEARCH_TRAFFIC.md](SEARCH_TRAFFIC.md)** for the user guide. Remaining gaps are noted in Part 5 below.

---

## Executive Summary

Masq already has a strong foundation: Search Traffic campaigns compile into standard Masq flows, inherit Run Plans, Schedules, Telegram, MCP, and `.masqflow.json` import/export, and drive human-like pointer/scroll actions via the runner.

However, the current implementation has **six core weakness areas**—most critically around **false-positive organic clicks**, **fragile SERP/bot-check detection**, **identity/cookie mismatch on rotation**, **silent failure when proxy rotation fails**, **unsafe CSV appending**, and **shallow campaign/keyword controls**. Fixing those weaknesses and adding the end-to-end capabilities below will make every run honest, resilient, localized, measurable, and autonomous.

---

## End-to-End Target Architecture

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                        1. CAMPAIGN & KEYWORD ENGINE                          │
│  Campaign Manager • Weighted Keywords • Keyword→URL Map • CSV/Sheet Sync     │
│  Daily/Hourly Budgets • Geo/Device Targets • Active Time-of-Day Windows      │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                    2. PROXY, IDENTITY & SESSION MANAGER                      │
│  Country-Matched Pool/IP • Exit-IP Change Verify • Health/Cooldown Tracker   │
│  Seed + Cookie/Storage Pairing • Engine Stickiness • Circuit Breaker         │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     3. LOCALIZED SEARCH & SERP MATCHER                       │
│  Regional Google/Bing/DDG/Yahoo • Multi-Locale Consent & Block Detection     │
│  Shared Modular Matcher • AI Overview / Snippet / Pack Support • True Rank   │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                   4. REALISTIC INTERACTION & CLICK ENGINE                    │
│  In-SERP Query Refinement • Dynamic Natural Query Pool • Competitor Skims    │
│  Human Click Only (Strict Mode) • Deep Multi-Page Target Browsing            │
│  Explicit Click-Method Attribution (human | js_fallback | direct_fallback)   │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                  5. RECOVERY, CAPTCHA & RESILIENCE LAYER                     │
│  reCAPTCHA v2/Enterprise + Turnstile + hCaptcha/Bing Handling                │
│  Exponential Backoff • Abort-on-Block Threshold • Safe SERP Back-Navigation  │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                6. LOCKED TELEMETRY, RANK TRACKING & ALERTS                   │
│  Atomic Locked CSV / JSONL Writer • Per-Run Diagnostics • CTR & Rank Charts  │
│  Keyword Status Ledger • Telegram / Webhook Alerts • Auto-Pause on Anomalies │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## Part 1 — Complete Audit of Current Weaknesses

### Severity Legend
- **P0 (Critical):** Causes inaccurate metrics, bot detection flags, silent failures, or data corruption.
- **P1 (High):** Frequently breaks runs, limits coverage, or leaves major gaps in reliability.
- **P2 (Medium):** Reduces realism, flexibility, or operator visibility.
- **P3 (Low):** Code quality, UX consistency, or minor edge cases.

### 1.1 Click Integrity & Tracking Accuracy

| ID | Severity | Weakness | Root Cause & Impact |
|---|---|---|---|
| **C1** | **P0** | Direct URL fallback fakes organic clicks | When human and JS clicks stay on the SERP, Attempt 3 executes `goto(direct_url)`, which drops the HTTP `Referer` header and sends a direct hit—yet still logs `clicked = true` and `result_status = "clicked"` with no marker in `notes`. Same issue occurs in `visit_other_sites` and `natural_search`. |
| **C2** | **P0** | Untrusted JS click fallback | Attempt 2 calls `el.removeAttribute('target'); el.click()`, generating `event.isTrusted === false`. Search engines can easily distinguish synthetic clicks from genuine pointer input on `/url` and `/ck/a` redirects. |
| **C3** | **P0** | Incomplete `STILL_ON_SERP_EXPR` guard | Only matches `/(search\|url\|sorry\|goto\|ck/a)`. If a click bounces to `consent.google.com`, `google.com/`, or `bing.com/`, it wrongly reports landing on the target site and runs `browse` on the search engine. |
| **C4** | **P2** | Inconsistent rank/position reporting | Bing computes `position` as `i + 1` over *all* primary anchors (including skipped/ad/duplicate rows), whereas Google uses `checked` (excluding hidden/ad rows). Neither reflects ads, AI Overviews, featured snippets, or local/video packs above the match. |

### 1.2 Anti-Detection & Behavioral Signals

| ID | Severity | Weakness | Root Cause & Impact |
|---|---|---|---|
| **B1** | **P0** | Fingerprint rotation without clearing cookies/storage | `rotate_fingerprint` calls `new_seed(reopen: false)` without clearing cookies or storage. When `after_run_clear` is empty, the same Google/Bing cookies are sent with a brand-new hardware/canvas/WebGL fingerprint—an instant bot-detection red flag. It also does not take effect until a browser reopen. |
| **B2** | **P1** | Only 12 hardcoded English natural queries | `NATURAL_QUERIES` contains just 12 fixed strings (`"weather forecast this week"`, `"easy pasta recipe for dinner"`, etc.), run on a rigid cadence (1 warm-up + 1 mid-round). Creates an obvious clustering signature across profiles and rounds. |
| **B3** | **P1** | Unnatural engine hopping | `search_engine: "both"` flips a coin per keyword, switching back and forth between Google and Bing within minutes in the same session and IP. |
| **B4** | **P1** | Hardcoded US/global engine homepages | Always visits `https://www.google.com/` or `https://www.bing.com/` regardless of `proxy_country` or profile locale/timezone. Reloads the homepage from scratch for every keyword instead of continuing from the current SERP search box. |
| **B5** | **P2** | Rigid pacing & 24/7 looping | Fixed `keyword_pause` / `loop_pause` ranges with no time-of-day scheduling, fatigue curves, or randomized session lengths. "Loop until stopped" is actually capped at `max: 10000`. |
| **B6** | **P2** | Aggressive tab closing | Calls `close_tab(others)` before every search and after every target browse, wiping multi-tab user behavior. |

### 1.3 Proxy Rotation & Failure Handling

| ID | Severity | Weakness | Root Cause & Impact |
|---|---|---|---|
| **P1** | **P0** | Keeps running when both proxy rotations fail | In `rotate_proxy`, pool and IP modes silently fall back to each other. If *both* fail, it logs a warning and continues searching on the old/flagged proxy instead of pausing or skipping. |
| **P2** | **P1** | No IP-change or country verification on IP rotation | `set_proxy(use: "ip")` ignores `proxy_country` and never verifies that the exit IP actually changed after a CAPTCHA. |
| **P3** | **P1** | No circuit breaker or exponential backoff | Dead proxies or repeated `/sorry/` blocks trigger every keyword × `(max_retries + 1)` attempts at full speed with no backoff or abort threshold. |
| **P4** | **P2** | Fragile proxy flag persistence | `proxy_unused` and `proxy_working` are not stored as flow vars—`flowSearchBoost` infers them from the first `set_proxy(use: "random")` step. |

### 1.4 Bot-Check & CAPTCHA Coverage

| ID | Severity | Weakness | Root Cause & Impact |
|---|---|---|---|
| **K1** | **P1** | English-only block phrase detection | `detect_bot_check` checks only English text (`"unusual traffic..."`, `"Verify you are human"`, etc.). Localized block pages on non-English proxies are missed unless URL/selector rules happen to match. |
| **K2** | **P1** | Missing modern challenge selectors | Misses `recaptcha/enterprise/anchor` (even though `runner/captcha.py` supports it), `hCaptcha`, Google consent-wall redirects, and newer Bing challenge screens. |
| **K3** | **P1** | Solver capability gap | `runner/captcha.py` only solves reCAPTCHA and Turnstile—it cannot solve Bing's native `#b_captcha` or hCaptcha. Because the flow forces `settings.bot_checks = "ignore"`, recovery depends entirely on the compiled block. |
| **K4** | **P1** | `visit_other_sites` skips block check after SERP reload | Returning to the SERP via `goto(serp_url)` triggers an extra page load (risking rank/impression drift and bot checks) without calling `check_and_solve_bot_check` afterward. |

### 1.5 SERP Matcher & Keyword Parsing

| ID | Severity | Weakness | Root Cause & Impact |
|---|---|---|---|
| **M1** | **P0** | Overly broad `isEngineHost` match | Uses `h.includes('google.')`, which falsely treats unrelated domains containing `google.` (e.g., `notgoogle.com`, `mygoogle.example.com`) as search engine hosts. |
| **M2** | **P1** | Fragile selectors & duplicated JS logic | Relies on mutable classes (`.yuRUbf`, `.MjjYud`, `.Ww4FFb`, `.VuuXrf`, `#rso a:has(h3)`), skips AI Overviews/featured snippets/sitelinks/video/local packs on the primary pass, and duplicates helper functions across `SERP_MATCHER_JS` and `SERP_OTHER_MATCHER_JS`. |
| **M3** | **P2** | Shallow visibility check | `isVisible` checks only `width > 0 && height > 0`, ignoring `visibility: hidden`, `opacity: 0`, and clipped/offscreen containers. |
| **M4** | **P2** | Competitor-exclusion false negatives | `SERP_OTHER_MATCHER_JS` skips any result whose card text mentions `target_domain`, excluding neutral reviews or comparisons that merely mention the site. |
| **M5** | **P1** | Broken comma/quoted keyword parsing | Inline loading uses `regex_replace("[,;]+", keywords, "\n")`, splitting any keyword that contains a comma or semicolon. In the UI, `parseFileKeywords` uses naive `row.split(",")`—breaking quoted CSV cells and ignoring `;`/`\t` delimiters supported by the runner. |

### 1.6 Logging, Concurrency & Campaign Control

| ID | Severity | Weakness | Root Cause & Impact |
|---|---|---|---|
| **L1** | **P0** | Unsafe, O(N²) CSV appending | `runner/actions.py`'s `do_file_write` reads the entire CSV file on every append with no file lock. When `csv_per_profile` is off and profiles run in parallel, rows can race or corrupt, and performance degrades over long runs. |
| **L2** | **P1** | Missing diagnostic fields in logs | CSV omits `click_method`, `attempt_num`, `referer_kept`, `exit_ip`, `country`, `duration_ms`, and `serp_feature`, making it hard to measure real organic CTR vs fallbacks or diagnose failures. |
| **L3** | **P2** | Limited keyword controls | No cross-round/cross-profile deduplication, weighting, per-keyword target URLs, or click/impression caps. |
| **L4** | **P3** | Final-round log skipped on `clear_data` | When `clear_data` runs with `reopen: false` on the last round, `runner/identity.py` raises `Stopped`, skipping the final `"Finished Search Traffic campaign..."` log message. |

---

## Part 2 — New Features for Full End-to-End Automation

To move from a "run-a-keyword-list script" to a **complete, self-managing, observable end-to-end system**, add these capabilities grouped by lifecycle stage.

### Stage 1 — Campaign Strategy & Smart Keyword Management
1. **Rich Keyword Table (CSV / JSON / Inline)**
   - Optional per-keyword fields: `keyword`, `target_url` (override global domain per keyword), `weight` (sampling frequency), `max_clicks_per_day`, `max_impressions_per_day`, `engine_pref`, `country`, `lang`, `device` (`desktop` / `mobile`), `priority`, `tags`, and `enabled`.
   - Proper RFC 4180 CSV parser shared across UI preview and runner (supporting quotes, commas inside keywords, `;`, `\t`, `|`).
2. **Global Keyword Ledger & Deduplication**
   - Persistent SQLite/state ledger tracking impressions, clicks, last-seen rank, last-run timestamp, and failure count per `(campaign, keyword, engine, country, date)`.
   - Prevents multiple parallel profiles from hammering the same keyword simultaneously ("claim & lease" queue).
3. **Dynamic Natural Query Generator**
   - Replace the 12 static phrases with a configurable, locale-aware query library (150+ categorized everyday topics per language) plus optional user-supplied noise keyword file.
   - Support realistic query chains (e.g., `"topic"` → `"topic guide"` → `"topic vs alternative"`).
4. **Live Keyword Source Sync**
   - Auto-reload keyword lists between rounds from a local file path, watch folder, or HTTPS URL/Google Sheet export (CSV), picking up edits without stopping long campaigns.
5. **Campaign Templates & Cloning**
   - Save/duplicate complete presets beyond the 3 built-ins (e.g., *Local SEO*, *Brand Navigational*, *Deep Blog Discovery*, *Rank Monitor Only*, *Mobile Organic*).

### Stage 2 — Localization & Multi-Engine Intelligence
6. **Regional Search Engine Routing**
   - Automatically map `proxy_country` → matching regional domain, `hl`/`gl` params, and consent handling (e.g., `IN → google.co.in`, `UK → google.co.uk`, `DE → google.de`, `JP → google.co.jp`, `FR → google.fr`, etc.).
   - Match profile `locale` and `timezone` with the active proxy country before starting the search.
7. **Additional Search Engines**
   - Add **DuckDuckGo**, **Yahoo**, and **Brave Search** adapters behind a unified engine plugin interface.
8. **Session-Sticky Engine Selection**
   - Assign one search engine per profile session/round (with configurable split weights, e.g. `80% Google / 20% Bing`) instead of flipping engines on every keyword.
9. **SERP Feature Detection & Optional Targeting**
   - Detect and record whether the target appears in: organic blue link, featured snippet, AI Overview citation, sitelinks, knowledge panel, news/video carousel, or local/map pack.
   - Configurable toggle to include/exclude each feature type for clicking.

### Stage 3 — Proxy, Identity & Session Hygiene
10. **Strict Proxy Gate & Exit-IP Verification**
    - Add a `fail_policy` (`stop` | `pause_and_alert` | `skip_keyword` | `allow_fallback`) so a dead proxy pool never silently burns your real IP or a flagged IP.
    - Verify actual exit IP (`ip` changed from previous IP) and country match after every rotation before searching.
11. **Paired Identity Reset**
    - When `rotate_fingerprint` triggers, automatically pair it with clearing cookies/localStorage/service workers (or enforce a separate profile) and reopen the browser *before* the next keyword—never sending old search cookies with a new device fingerprint.
12. **Proxy Health Scoring & Cooldown**
    - Track success rate, CAPTCHA rate, latency, and last-used time per pool proxy. Temporarily quarantine proxies that hit CAPTCHAs (e.g., 30 min cooldown) and auto-prefer low-block proxies.
13. **Browser & Device Mix**
    - Allow campaigns to filter/balance across Chromium, Firefox, desktop viewports, and mobile viewports (or Android/phone profiles when available).

### Stage 4 — Realistic Human Interaction Engine
14. **Strict Organic Click Mode (Default: ON)**
    - New `click_policy`:
      - `strict_human` (default): Real pointer click only. If navigation stays on SERP, retry scrolling/re-targeting or log `click_failed`—never strip `Referer` with `goto(direct_url)`.
      - `allow_js_fallback`: Permit synthetic click only if explicitly enabled, tagged `click_method = "js_fallback"`.
      - `allow_direct_fallback`: Permit `goto(direct_url)`, tagged `click_method = "direct_fallback"` and counted separately from organic CTR.
15. **Natural Search Entry Flows**
    - Mix between: typing in homepage search box, reusing the current SERP's search bar for the next keyword, clicking autocomplete suggestions, and correcting a small typo occasionally.
    - Support **navigational brand searches** (`"brand + keyword"`) and **multi-step refinement** when a target isn't found on page 1.
16. **Realistic On-Site Engagement**
    - Configurable goals after landing on target: scroll depth target (e.g., 50–90%), internal page-hop count (1–3 internal links matching `target_domain`), optional pause/highlight/copy text, optional form/CTA *hover* (never unwanted submissions), and screenshot capture of landing page.
    - Keep `Referer` verification check on arrival (`document.referrer`) and record whether the referrer actually came from Google/Bing.
17. **True Multi-Tab & Back-Navigation Behavior**
    - Allow middle-click/new-tab opens for competitor comparisons while keeping the SERP tab alive—no unnecessary `goto(serp_url)` reloads and no violent `close_tab(others)` before every query.

### Stage 5 — Resilience, Bot-Check & Self-Healing
18. **Multi-Locale Bot-Check Detection**
    - Expand `detect_bot_check` with localized challenge phrases (EN, HI, ES, FR, DE, PT, AR, JA, ZH, RU, etc.), structural/DOM heuristics (low result count + challenge form), `recaptcha/enterprise/anchor`, `hCaptcha`, Google consent-wall redirects, and Bing challenge pages.
19. **Smart Retry Policy & Circuit Breaker**
    - Exponential backoff with jitter between retries (`base * 2^attempt`).
    - Campaign-level circuit breaker: auto-pause campaign & send alert if e.g. `N` consecutive CAPTCHAs, `X%` block rate over last 20 searches, or `0` healthy proxies remain.
20. **Graceful Checkpoint & Resume**
    - Persist round index, remaining unworked keywords, and campaign counters after every keyword so a crash, reboot, or manual pause resumes cleanly without duplicating completed work.
21. **Graceful Stop & Final Summary**
    - Ensure final-round `clear_data` runs *after* writing the completion log, flushing CSV/JSONL buffers, and dispatching completion notifications.

### Stage 6 — Logging, Rank Tracking & Analytics Dashboard
22. **Atomic, Locked Telemetry Writer**
    - Replace full-file-read CSV appending with a buffered, mutex/file-locked writer (plus optional **JSONL** and **SQLite** sink) safe for high concurrency across parallel profiles.
    - Rotate log files automatically by day or size (`search-log-YYYY-MM-DD.csv`).
23. **Expanded Event Schema**
    - Record every attempt (not just final outcome) with: `run_id`, `timestamp`, `campaign_id`, `profile_id`, `profile_name`, `engine`, `engine_host`, `country`, `proxy`, `exit_ip`, `keyword`, `target_pattern`, `found`, `true_rank` (organic rank excluding ads), `visual_position` (including ads/packs above), `serp_feature`, `page`, `clicked`, `click_method`, `referer_ok`, `status`, `landed_url`, `dwell_sec`, `internal_pages`, `scroll_pct`, `captcha_type`, `captcha_solved`, `attempt_num`, `duration_ms`, `notes`.
24. **Built-In Search Traffic Analytics Tab**
    - Add a **Results / Analytics** tab inside `SearchBoostEditor` showing:
      - Total searches, impressions, true organic clicks, fallback clicks, click failure rate, CAPTCHA rate, and average dwell time.
      - **Keyword Rank Tracker** chart (rank trend over time per keyword & engine).
      - **Proxy & Engine Breakdown** (success rate, block rate, avg latency per proxy/country/engine).
      - One-click **Export Filtered Report (CSV / JSON)**.
25. **Optional Evidence Captures**
    - Configurable screenshot capture on: first match found, CAPTCHA/block page (for debugging localized blocks), or click failure.

### Stage 7 — Full E2E Orchestration, Scheduling & Alerting
26. **Active Schedule Windows & Traffic Curves**
    - Specify active hours by target country's timezone (e.g., 08:00–22:00 local time) and weekday weights (e.g., lower weekend volume) so traffic follows realistic diurnal curves instead of flat 24/7 loops.
    - Auto-ramp mode: gradually increase daily clicks/impressions (e.g., Day 1: 10 → Day 7: 50 → cap: 100) for new sites or keywords.
27. **Pre-Flight Health Check**
    - Before launching a run, validate: target domain reachable, keyword file readable/valid, healthy proxies matching country filter, captcha solver configured (if enabled), log directory writable, and disk space adequate.
28. **Notifications & Webhooks**
    - Reuse Masq's existing **Telegram** integration + add optional **Webhook** (Slack/Discord/custom JSON) for: run started, daily digest, CAPTCHA spike/circuit-breaker trip, proxy pool exhausted, and run completed.
29. **Post-Run Actions & External API Hooks**
    - Optional completion webhook or Google Search Console comparison note (import GSC queries CSV to automatically prioritize keywords with high impressions & low CTR—closing the optimization loop).
30. **MCP / Headless Control Parity**
    - Expose campaign CRUD, pause/resume, live stats, and keyword injection via Masq's existing MCP server so external workflows can drive campaigns end-to-end.

---

## Part 3 — Proposed Schema Upgrades

### 3.1 `SearchBoostSpec` v2 Additions (Backwards Compatible)

All new fields get safe defaults in `flowSearchBoost()` and are persisted directly as flow vars (fixing the fragile `set_proxy` step scraping):

| Group | New Field | Default | Purpose |
|---|---|---|---|
| **Matching** | `serp_features` | `["organic"]` | Which result types may be clicked |
| **Matching** | `click_policy` | `"strict_human"` | `strict_human` \| `allow_js_fallback` \| `allow_direct_fallback` |
| **Matching** | `verify_referrer` | `true` | Check `document.referrer` after landing |
| **Keywords** | `keyword_ledger` | `true` | Track impressions/clicks/caps across runs |
| **Keywords** | `keyword_sync_url` | `""` | Optional live CSV feed URL |
| **Engines** | `engine_weights` | `{ google: 80, bing: 20 }` | Weighted session-sticky distribution |
| **Engines** | `localize_engine` | `true` | Match regional Google/Bing domain to proxy country |
| **Behavior** | `natural_queries_file` | `""` | Optional custom everyday-query pool |
| **Behavior** | `target_internal_pages` | `"0-2"` | Internal links to explore after landing |
| **Behavior** | `target_scroll_pct` | `"50-90"` | Scroll depth target on landing page |
| **Behavior** | `allow_serp_bar_reuse` | `true` | Search next keyword from current SERP bar |
| **Proxy** | `proxy_unused` | `false` | Stored explicitly as var (no step-scraping) |
| **Proxy** | `proxy_working` | `false` | Stored explicitly as var (no step-scraping) |
| **Proxy** | `proxy_fail_policy` | `"pause_and_alert"` | Never silently continue on dead/flagged proxy |
| **Proxy** | `verify_ip_change` | `true` | Confirm exit IP changed after rotation |
| **Proxy** | `proxy_cooldown_min` | `30` | Quarantine duration after CAPTCHA |
| **Identity** | `clear_on_seed_rotate` | `true` | Pair fingerprint rotation with cookie/storage clear |
| **Resilience** | `breaker_max_blocks` | `5` | Consecutive CAPTCHAs before auto-pause |
| **Resilience** | `backoff_base_sec` | `15` | Exponential backoff base between retries |
| **Schedule** | `active_hours` | `""` | Local target window, e.g. `"08:00-22:00"` |
| **Schedule** | `ramp_daily_pct` | `0` | Optional daily volume ramp percentage |
| **Logging** | `log_format` | `"csv"` | `csv` \| `jsonl` \| `both` |
| **Logging** | `screenshot_on_issue` | `false` | Capture screenshots on block/click failure |
| **Alerts** | `notify_telegram` | `false` | Send alerts & summaries via Telegram |
| **Alerts** | `webhook_url` | `""` | Optional Slack/Discord/custom webhook |

### 3.2 Shared SERP Matcher Refactor

Extract common helpers into a single shared block injected once (eliminating drift between `SERP_MATCHER_JS` and `SERP_OTHER_MATCHER_JS`):
- Strict `isEngineHost(host)` using label boundary matching (e.g., `/^(?:www\.)?google\.(?:com|[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/`).
- Proper `isVisible(el)` checking computed `display`, `visibility`, `opacity > 0`, and non-zero clipped rect.
- Unified `rank` calculation returning both `organic_rank` and `visual_position`.
- `serp_feature` classifier (`organic`, `featured_snippet`, `ai_overview`, `sitelink`, `video`, `news`, `local_pack`).
- Exact URL/host matching without skipping third-party pages that merely mention `target_domain`.

---

## Part 4 — Phased Implementation Roadmap

### Phase 1 — Critical Integrity & Correctness Fixes *(Highest ROI)*
- Enforce strict `click_policy` and log exact `click_method` (`human` / `js_fallback` / `direct_fallback`) and `referer_ok`.
- Expand `STILL_ON_SERP_EXPR` to include `consent.google.*`, engine homepages, and interstitials.
- Fix `isEngineHost` substring bug and unify `SERP_MATCHER_JS` + `SERP_OTHER_MATCHER_JS` with proper visibility and rank counting.
- Pair `rotate_fingerprint` with cookie/storage clearing and browser reopen before next search.
- Add `proxy_fail_policy` so double rotation failures never keep running on a flagged IP.
- Replace O(N²) unlocked CSV appending with an atomic locked writer (plus JSONL support).
- Fix comma/quoted CSV keyword parsing in both the flow compiler and UI preview.
- Fix final-round logging order when `clear_data` runs with `reopen: false`.

### Phase 2 — Resilience, Localization & Anti-Detection
- Add multi-locale `detect_bot_check` phrases + `recaptcha/enterprise/anchor` + `hCaptcha` + consent-wall detection.
- Add `check_and_solve_bot_check` after returning to SERP in `visit_other_sites` (and prefer keeping the SERP tab open instead of reloading `serp_url`).
- Verify exit-IP change and proxy country after rotation; add proxy cooldown/health scoring.
- Add campaign-level circuit breaker and exponential backoff.
- Expand `NATURAL_QUERIES` to a large, locale-aware pool with optional custom query file.
- Add regional Google/Bing URL mapping + session-sticky engine weighting.
- Persist `proxy_unused` / `proxy_working` as explicit flow vars.

### Phase 3 — Smart Keywords & Deep Interaction
- Implement weighted keyword table with per-keyword `target_url`, caps, device, and country.
- Add persistent keyword ledger & parallel-profile lease queue (zero duplicate concurrent work).
- Add live CSV/Sheet keyword sync and GSC CSV importer ("auto-target high-impression, low-CTR queries").
- Add realistic search bar reuse, autocomplete selection, and configurable on-site depth (scroll %, internal page hops, screenshot-on-issue).
- Add DuckDuckGo, Yahoo, and Brave Search adapters.

### Phase 4 — Full E2E Observability & Orchestration
- Add **Analytics & Rank Tracker** tab in `SearchBoostEditor` (CTR, fallback %, block %, rank trends, proxy health, filtered exports).
- Add checkpoint/resume state persistence across restarts.
- Add local-timezone active hours, weekday weights, and daily ramp curves.
- Add pre-flight campaign health check modal before launch.
- Wire Telegram & Webhook notifications (start, circuit-breaker alert, daily digest, completion).
- Expose full campaign control + stats through the MCP server.

---

## Part 5 — Verification & Acceptance Checklist

- [x] **Click honesty:** A run that hits a `goto(direct_url)` fallback is *never* counted as an organic human click in CSV/JSONL or Analytics.
- [x] **Bounce detection:** Landing on `consent.google.com`, `google.com/`, `bing.com/`, or `duckduckgo.com/?q=` is detected as still on the engine—never browsed as the target site.
- [x] **Host safety:** `isEngineHost("notgoogle.com")` and `isEngineHost("mygoogle.example.com")` return `false`.
- [x] **Identity hygiene:** Turning on `clear_on_seed_rotate` emits `clear_data` so old cookies are not sent with a new seed.
- [x] **Proxy safety:** When rotation fails under `pause_and_alert`, `stop`, or `skip_keyword`, the configured `proxy_fail_policy` runs (with optional `verify_ip_change` and `proxy_cooldown_min` ledger checks).
- [x] **Localized blocks:** Non-English Google `/sorry/` and localized Bing challenge pages are detected in compiled regexes.
- [x] **Enterprise reCAPTCHA & hCaptcha detection:** Detection matches `recaptcha/enterprise/anchor`, `hCaptcha`, and Bing `#b_captcha`. *(Note: `runner/captcha.py` still only auto-solves reCAPTCHA and Turnstile; other challenges rotate/back off/trip the breaker.)*
- [x] **Concurrency safety:** Multi-threaded concurrent appends to shared CSV and JSONL files pass with sidecar `.lock` protection and O(1) header reads (`runner/test_search_log_lock.py`, 8 threads × 15 rows).
- [x] **Keyword fidelity:** RFC 4180 CSV/TSV quoting, BOM, CRLF, multiline cells, and GSC import are tested in `desktop/src/kit/searchBoostKeywords.test.ts`.
- [x] **Stealth input & DOM hygiene:** Target-depth scrolling uses real `hands.wheel` events (zero `window.scrollTo`), and temporary DOM markers use neutral names (`data-r-sel`, `data-r-alt`, `data-nav-next`) cleaned up after clicking/hovering.
- [ ] **Shared SQLite ledger & Rust Telegram push:** Currently uses file-locked JSONL ledgers (`*-ledger.jsonl`, `*-proxy-cooldown.jsonl`) and `[telegram_alert]` flow log lines because `cargo` is unavailable in this environment to edit/compile `core/src/*.rs`.
- [ ] **Live multi-profile SERP verification:** Real runs against Google, Bing, DuckDuckGo, Yahoo, and Brave still need verification inside the desktop app.
- [ ] **Checkpoint/resume & parallel lease queue across restarts:** Not yet implemented in the Rust core.

---

## Part 6 — Key Product Decisions & Guardrails

> [!IMPORTANT]
> **Recommended defaults before implementation:**
> 1. Default `click_policy` to **`strict_human`** so reported organic CTR reflects only genuine pointer clicks.
> 2. Default `proxy_fail_policy` to **`pause_and_alert`** rather than silently continuing on a flagged proxy or direct IP.
> 3. Default `clear_on_seed_rotate` to **`true`** to eliminate cookie/fingerprint mismatch across rotations.
> 4. Store the keyword ledger, proxy health scores, and analytics aggregates in Masq's existing local database (`core/src/db.rs`) while keeping CSV/JSONL export for external tools.
> 5. Keep every campaign backwards compatible with `.masqflow.json` import/export, Run Plans, Schedules, Telegram, and MCP.
