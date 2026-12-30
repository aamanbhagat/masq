# Search Traffic automation: setup, analytics, stealth and reference

> **Related docs:** [Full Masq guide](HOW_TO_USE.md) · [Upgrade audit & status](SEARCH_AUTOMATION_UPGRADE_PLAN.md) · [Install & build](../INSTALL.md)

Search Traffic campaigns let you search target keywords across **Google, Bing, DuckDuckGo, Yahoo, and Brave**, locate your site accurately on the results page, click through or record impressions, browse with human-like input, and track honest click and rank analytics.

Every Search Traffic campaign compiles directly into a standard Masq flow, so it automatically supports **Run Plans**, **Schedules**, **MCP**, and **`.masqflow.json` import/export**.

---

## 1. Quick start

1. Open **Search Traffic** and create a new campaign (or start from one of the five presets).
2. Enter your **Target domain** (for example `example.com`; scheme, `www.`, ports, and paths are normalized automatically).
3. Add keywords via one of three sources:
   - **Inline text** (one per line, comma, or semicolon)
   - **Local file** (`.txt`, `.csv`, or `.tsv`, including RFC 4180 quoted commas, BOM, and CRLF) or **Google Search Console CSV import** (auto-ranks high-impression, low-CTR striking-distance queries)
   - **Remote sync URL** (`keyword_sync_url` — `http://` or `https://` returning a JSON array, `{ "keywords": [...] }`, CSV, or plain text lines)
4. Choose your **Search engines**, **Proxy rotation mode**, and **Click policy** (defaults to `strict_human` so reported organic CTR reflects only genuine pointer clicks).
5. Save and run the campaign in your chosen profiles. Afterwards, open the **Analytics** tab and load your CSV or JSONL log file to inspect clicks, fallback rates, rank distribution, engine breakdown, and proxy health.

---

## 2. Presets

| Preset | Purpose | Key defaults |
|---|---|---|
| **Organic CTR** | Find, click, and browse your site on Google & Bing | `both`, `click_and_browse`, `strict_human`, 3 pages, 45–90 s browse |
| **Impression warmup** | Search & scroll SERPs without clicking through | `both`, `impression_only`, 5 pages, warm-up + natural queries on |
| **Mobile IP rotate** | Rotate proxy IP & fingerprint between keywords | `google`, `ip` rotation, `rotate_per_keyword`, `rotate_fingerprint`, `clear_on_seed_rotate` |
| **Local SEO** | Regional engine routing, snippets & local packs | `google`, `localize_engine`, `organic` + `local_pack` + `featured_snippet`, active hours `08:00-21:00` |
| **Multi-engine discovery** | Spread runs across all five supported engines | `all` (Google, Bing, DuckDuckGo, Yahoo, Brave) |

---

## 3. Settings reference

### Keywords & syncing
| Setting | Default | What it does |
|---|---|---|
| `target_domain` | `""` | Domain (or domain/path pattern such as `example.com/blog/*`) to match on SERPs. |
| `keyword_source` | `"inline"` | Read keywords from inline text (`inline`) or a local file (`file`). |
| `keywords_file` | `""` | Path to a local `.txt`, `.csv`, or `.tsv` keyword file. |
| `keyword_sync_url` | `""` | Optional `http(s)` URL fetched at startup and re-synced between rounds (`round_num > 0`), parsed (JSON/CSV/TXT), deduplicated, and merged into the run list. Accepted as a valid source even when inline/file keywords are empty. |
| `max_clicks_per_keyword` | `0` | Daily click cap per keyword (`0` = unlimited; can be overridden per row via rich CSV `max_clicks`). Enforced in SQLite (`search_events`) across all profiles inside Masq, with sidecar JSONL fallback standalone. |
| `daily_click_budget` | `0` | Campaign-wide verified click cap per day across all profiles (`0` = unlimited). Once hit, switches to `impression_only` for the rest of the day. |
| `ramp_daily_pct` | `0` | Optional daily volume ramp percentage applied to `daily_click_budget` (e.g. `25` = 25% Day 1 → 50% Day 2 → 100% Day 4). |
| `use_shared_queue` | `true` | Automatically seeds and claims keywords from Masq's SQLite `search_leases` queue so parallel profiles split work with zero duplicates and recover automatically after crashes. Falls back to the local keyword list standalone. |

### Search engines & localization
| Setting | Default | What it does |
|---|---|---|
| `search_engine` | `"both"` | `google`, `bing`, `duckduckgo`, `yahoo`, `brave`, `both` (Google/Bing weighted), or `all`. |
| `engine_google_pct` | `60` | Percentage weight for Google when `search_engine` is `"both"`. |
| `engine_stickiness` | `"per_keyword"` | Pick an engine per keyword or stick across the session/round. |
| `localize_engine` | `true` | Routes Google and Bing to regional domains based on the profile's proxy country. |
| `allow_serp_bar_reuse` | `true` | When already on the matching engine's SERP, types the next query directly into the search box; falls back to opening the homepage if not. |

### Matching & click honesty
| Setting | Default | What it does |
|---|---|---|
| `click_policy` | `"strict_human"` | `strict_human` (real pointer click only), `allow_js_fallback` (adds optional DOM `.click()` tagged `js_fallback`), or `allow_direct_fallback` (adds direct navigation tagged `direct_fallback` — never counted as organic). |
| `verify_referrer` | `true` | Records whether `document.referrer` matches the search engine (`referer_ok`). |
| `serp_features` | all enabled | Allowed SERP placements: `organic`, `featured_snippet`, `ai_overview`, `sitelink`, `video`, `news`, `local_pack`. |
| `result_pick` | `"random"` | Picks `first` or `random` matching result when multiple URLs on your domain rank. |

Lookalike hosts (such as `notgoogle.com` or `mygoogle.example.com`), ads, hidden links, and consent/bounce URLs (`consent.google.*`, `/sorry/`, bare engine homepages, and redirectors) are strictly excluded or detected so a stuck page is never falsely reported as a clicked target site.

### Human behavior & depth
| Setting | Default | What it does |
|---|---|---|
| `target_scroll_pct` | `"50-90"` | Scroll-depth percentage range on target pages (clamped 10–100%). Planned in read-only JS and executed strictly through real mouse-wheel events (`hands.wheel`) with jittered step sizes and pauses. |
| `target_internal_pages` | `"0"` | Range (e.g. `"1-3"`) of same-origin internal link hops after browsing the landing page. Automatically skips anchors, `mailto:`/`tel:`/`javascript:`, auth/cart/checkout/unsubscribe paths, file downloads, hidden/tiny elements, and already-visited URLs. |
| `mix_natural_queries` | `true` | Mixes ordinary filler searches into rounds so activity is not solely target-domain queries. |
| `natural_queries_file` | `""` | Optional text file of custom filler queries (blank lines and `#` comments ignored); falls back to built-in localized queries when missing or empty. |

### Proxies, identity hygiene & resilience
| Setting | Default | What it does |
|---|---|---|
| `proxy_mode` | `"pool"` | `pool`, `ip`, `keep`, or `direct`. |
| `proxy_unused` / `proxy_working` | `true` / `true` | Persisted directly as flow vars when selecting from the proxy pool. |
| `proxy_fail_policy` | `"pause_and_alert"` | What happens when proxy rotation fails: `pause_and_alert` (sends alert, pauses run, and retries rotation once after Resume), `skip_keyword`, `stop`, or `allow_fallback`. |
| `verify_ip_change` | `false` | Checks exit IP via `https://api.ipify.org?format=json` (or `https://api.country.is/` when `proxy_country` is set to verify **both** exit IP change and country match); logs a warning and retries rotation once on mismatch. |
| `proxy_cooldown_min` | `0` | Minutes to quarantine a proxy after a bot check/CAPTCHA or error (`0` = off; healthy rotations are not penalized). Stored persistently in SQLite (`search_proxy_cooldowns`) inside Masq with JSONL fallback standalone. |
| `clear_on_seed_rotate` | `true` | Clears browser data when rotating the fingerprint seed so old cookies are not sent with a new fingerprint. |
| `backoff_base_sec` | `10` | Base exponential backoff delay on captcha/block events. |
| `breaker_max_blocks` | `5` | Consecutive block threshold that trips the circuit breaker, stops runaway retries, and triggers alerts. |

### Scheduling, logging & alerts
| Setting | Default | What it does |
|---|---|---|
| `active_hours` | `""` | Time window such as `09:00-18:00` or overnight `22:00-06:00` (evaluated in the target `proxy_country` DST-aware IANA timezone via `tz_now_minute` when known, otherwise local clock). Waits in 60-second chunks so **Stop** stays responsive. |
| `log_format` | `"csv"` | Write `csv`, `jsonl`, or `both`. All appends in `runner/actions.py` use a sidecar `.lock` file (`fcntl.flock` / `msvcrt.locking`) and O(1) header reads so parallel profiles never corrupt rows. |
| `screenshot_on_issue` | `false` | Saves diagnostic PNGs to `~/Downloads/search-traffic-issues/` on captcha/block, click failure, and proxy failure. |
| `webhook_url` | `""` | Optional endpoint receiving JSON POST alerts (with runtime stats: impressions, organic clicks, fallback clicks, captcha blocks, errors) on `campaign_start`, `proxy_failed`, `circuit_breaker`, and `campaign_finished`. |
| `notify_telegram` | `false` | Emits structured `[telegram_alert]` flow log lines that `core/src/runs.rs` forwards natively through Masq's linked Telegram bot (`core/src/telegram.rs`) when Telegram is enabled. |

---

## 4. Analytics tab

Open **Analytics** inside the Search Traffic editor to view **live SQLite events** aggregated automatically across all profiles for that campaign (with **Live DB** refresh and **Clear DB**), or select one or **multiple** `search-traffic-log.csv` or `.jsonl` files (or JSON array exports). The dashboard computes:

- **Honest click separation**: organic human clicks vs `js_fallback` vs `direct_fallback`
- **Core rates**: CTR, fallback %, captcha/block %, error %, and verified referrer %
- **Rank distribution**: organic rank buckets (`#1`, `#2–3`, `#4–10`, `#11+`, unranked)
- **Breakdowns**: per-keyword, per-engine, and per-proxy summaries
- **CSV export**: download filtered analytics summaries directly

Malformed JSONL lines are skipped gracefully instead of breaking the whole import.

---

## 5. Input physics & stealth notes

- **Procedural human input (`runner/hands.py`)**: Mouse movements, clicks, scrolling, and typing are **not** replayed from recorded sessions. Each profile has a persistent motor persona seeded from its fingerprint (`motor.json`), generating curved Fitts's-law mouse travel with overlapping micro-corrections (one per screen frame), jittered click aiming with realistic dwell/hold times, real wheel/trackpad shapes, and key-by-key typing with pair delays and occasional corrected typos.
- **No programmatic target scrolling**: `TARGET_SCROLL_PCT_JS` is read-only — it only computes the scroll plan (`stepCount`, `stepPx`) and emits zero `window.scrollTo` calls. Every scroll pixel travels through `runner/actions.py`'s `do_scroll(mode="by")` → `hands.wheel(...)`.
- **Clean DOM markers**: Temporary selection attributes use neutral names (`data-r-sel`, `data-r-alt`, `data-nav-next`) instead of `data-masq-*`, and are removed immediately after clicking or hovering (including after the optional JS fallback attempt when enabled).
- **What still matters operationally**: No tool is 100% undetectable. Use clean residential/ISP proxies (not datacenter), align proxy geo with timezone/locale/DNS/WebRTC (verify via **Check Profile…**), warm up new profiles before target campaigns, avoid running `allow_direct_fallback` when stealth matters, and avoid clicking at an unrealistic near-100% rate.

---

## 6. Output files created at runtime

| File | Location | Purpose |
|---|---|---|
| Log file | Configured `log_csv_path` (default `~/Downloads/search-traffic-log.csv`) | Run-by-run CSV and/or JSONL results (file-locked for parallel safety). |
| Sidecar lock | `<log>.lock` | Coordinates concurrent appends across parallel profile runners. |
| Daily click-cap ledger | `*-ledger.jsonl` beside log file | Records daily verified clicks for `max_clicks_per_keyword`. |
| Proxy cooldown ledger | `*-proxy-cooldown.jsonl` beside log file | Tracks recent proxy usage timestamps for `proxy_cooldown_min`. |
| Issue screenshots | `~/Downloads/search-traffic-issues/` | Diagnostic PNGs when `screenshot_on_issue` is enabled. |

---

## 7. Current limits & building installers

### Known limits
- **SQLite claim/lease queue & RPCs**: Flows automatically seed, claim, complete, and reset keywords via `search_db` (`search_leases` table in `core/src/db.rs`), also exposed as RPCs (`search_queue_seed`, `search_queue_claim`, `search_queue_complete`, `search_queue_status`, `search_queue_reset`, `list_search_proxy_health`).
- **Click-cap, budget, ramp & cooldown storage**: All backed directly by SQLite (`search_events` and `search_proxy_cooldowns`) inside Masq with automatic sidecar JSONL fallback when running a flow standalone.
- **Telegram alerts**: `notify_telegram` delivers natively through Masq's linked Telegram bot when enabled in Settings (in addition to `webhook_url` for Slack/Discord/custom endpoints).
- **CAPTCHA solving**: Covers reCAPTCHA (including `/enterprise/anchor`), Cloudflare Turnstile, and **hCaptcha** (via configured 2Captcha / Anti-Captcha / CapSolver service). Bing `#b_captcha` is detected and triggers immediate cooldown + proxy rotation.
- **Live SERP verification**: Unit tests cover the compiler, matchers, CSV/GSC/analytics helpers, and concurrent file-locking, but live multi-profile runs against real Google, Bing, DuckDuckGo, Yahoo, and Brave pages must be verified inside the desktop app.

### Building desktop installers
Installers (`.dmg`, `.exe`/`.msi`, `.AppImage`/`.deb`/`.rpm`) must be built natively on each OS via `.github/workflows/release.yml` (PyInstaller cannot cross-compile):

1. Push/sync your changes to GitHub.
2. Open the repository's **Actions** tab → **release** → **Run workflow** (or push a version tag such as `v0.5.0` to attach all installers to a draft GitHub Release).
