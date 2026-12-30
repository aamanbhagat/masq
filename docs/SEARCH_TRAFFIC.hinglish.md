# Search Traffic automation: poori guide, examples aur reference (Hinglish)

> **Bhasha:** Hinglish · [English version](SEARCH_TRAFFIC.md)
>
> **Baaki guides:** [Poori Masq guide](HOW_TO_USE.hinglish.md) · [Part 16 overview](HOW_TO_USE.hinglish.md#part-16-search-traffic-automated-search-clicks-aur-analytics) · [Upgrade audit](SEARCH_AUTOMATION_UPGRADE_PLAN.md) · [Android ADB proxy](ANDROID_ADB.hinglish.md) · [Gmail accounts safety](GMAIL_ACCOUNTS.hinglish.md)

App ke buttons, tabs aur setting keys English mein hi likhe hain (**New Campaign**, **Strict human**, `proxy_country`), kyunki app aur config files mein wahi dikhte hain.

Search Traffic campaigns **Google, Bing, DuckDuckGo, Yahoo, aur Brave** par organic search workflows automate karte hain: target keywords search karna, SERP (results page) par aapki site dhoondhna, real insaan jaise mouse/pointer input se click karna (ya sirf impressions record karna), landing aur internal pages browse karna, proxies safely rotate karna, parallel profiles ke beech duplicate keywords rokna, aur honest click aur rank analytics dikhana.

Har Search Traffic campaign ek standard Masq flow (`kind: "search_boost"`) ban kar save hota hai, isliye **Run Plans**, **Schedules**, **Telegram notifications**, **Automation API / MCP**, **Trash & Restore**, aur **`.masqflow.json` import/export** sab apne aap kaam karte hain.

![Search Traffic campaign shuru se aakhir tak kaise chalta hai](images/search-traffic-overview.hinglish.png)

*Poora flow: keyword sources → SQLite `search_leases` queue → active hours & engine localization → strict SERP filter → human click/browse ya impression → Live DB Analytics, locked CSV/JSONL aur alerts.*

---

## Contents

1. [Quick start (Level 0 — 5 minute)](#1-quick-start-level-0--5-minute)
2. [Presets comparison](#2-presets-comparison)
3. [Keyword sources aur formats (simple se advanced)](#3-keyword-sources-aur-formats-simple-se-advanced)
4. [Saari settings ka complete reference](#4-saari-settings-ka-complete-reference)
5. [Worked examples: simple se advanced tak](#5-worked-examples-simple-se-advanced-tak)
6. [Analytics, Live DB aur log schema](#6-analytics-live-db-aur-log-schema)
7. [SQLite ledger, queue scoping aur RPC API](#7-sqlite-ledger-queue-scoping-aur-rpc-api)
8. [Input physics, stealth aur operational checklist](#8-input-physics-stealth-aur-operational-checklist)
9. [Runtime files aur troubleshooting](#9-runtime-files-aur-troubleshooting)
10. [Desktop installers banana](#10-desktop-installers-banana)
11. [Ask AI Advisor (follow-up sawaalon se auto-configure)](#11-ask-ai-advisor-follow-up-sawaalon-se-auto-configure)

---

## 1. Quick start (Level 0 — 5 minute)

Apna pehla campaign is tarah banao taaki scale karne se pehle sab test ho jaaye:

1. **Automations → Search Traffic** kholo aur **New Campaign** dabao (ya **Organic CTR** preset chuno).
2. **Target & search** mein apna **Target domain** daalo (jaise `example.com`).
   - `https://`, `www.`, ports aur aakhiri slash apne aap hat jaate hain.
   - Wildcard URL patterns bhi chalte hain (jaise `example.com/blog/*` ya `*.example.com/docs/*`).
3. **Search engine** ko **G + Bing** par rehne do (default: 80% Google / 20% Bing), ya test ke liye sirf **Google** chuno.
4. **Click policy** ko **Strict human** par rakho taaki analytics mein sirf genuine pointer clicks count hon.
5. **Keywords** mein **Type list** chuno aur 2–5 aise keywords daalo jin par aapki site pehle 1–3 pages mein aati ho:
   ```text
   # Mere pehle test keywords
   acme bakery sourdough
   acme bakery downtown hours
   ```
6. **Save** dabao, **Run…** par click karo, ek **warmed-up** visible profile chuno, aur browser window khuli rakho (Masq ka human input visible browser window par hi chalta hai — minimized ya headless mat rakho).
7. Run khatam hone par **Analytics** tab kholo: Live SQLite events (`search_events`) dikh jayenge, ya CSV/JSONL log file load kar lo.

> **Tip — campaign delete karna:** Campaign delete karne par confirmation box (**Move Campaign to Trash?**) khulta hai aur campaign apne schedules aur per-profile data ke saath **Trash** mein jaata hai, jahan se aap use restore kar sakte ho. Trash se permanently delete karne (ya Trash empty karne) par uske `search_events` aur `search_leases` bhi saaf ho jaate hain. Purani run history bani rehti hai.

---

## 2. Presets comparison

Paanchon presets `newSearchBoostSpec()` defaults ke upar tested settings apply karte hain:

| Preset | Kaam | Main overrides |
|---|---|---|
| **Organic CTR** | Google & Bing par site dhoondhna, click aur browse | `both`, `click_and_browse`, `strict_human`, `max_pages: 3`, `browse_seconds: "45-90"`, `keyword_pause: "10-20"`, `pool`, `max_retries: 2` |
| **Impression warmup** | Click kiye bina sirf search aur SERP scroll | `both`, `impression_only`, `max_pages: 5`, `browse_seconds: "0"`, `keyword_pause: "6-12"`, `other_sites_count: 0`, `warmup_before_search: true`, `mix_natural_queries: true` |
| **Mobile IP rotate** | Har keyword par proxy IP aur fingerprint badalna | `google`, `click_and_browse`, `strict_human`, `max_pages: 3`, `browse_seconds: "60-120"`, `keyword_pause: "15-30"`, `proxy_mode: "ip"`, `rotate_per_keyword: true`, `rotate_fingerprint: true`, `clear_on_seed_rotate: true` |
| **Local SEO** | Regional domain routing, snippets aur local packs | `google`, `localize_engine: true`, `serp_features: ["organic", "local_pack", "featured_snippet"]`, `max_pages: 3`, `browse_seconds: "50-100"`, `other_sites_count: 1`, `other_sites_mode: "before_target"`, `active_hours: "08:00-21:00"` |
| **Multi-engine discovery** | Paanchon search engines par balanced traffic | `search_engine: "all"`, `engine_stickiness: "session"`, `serp_features: ["organic", "featured_snippet", "ai_overview", "sitelink"]`, `max_pages: 4`, `browse_seconds: "60-120"`, `target_internal_pages: "1-2"`, `log_format: "both"` |

---

## 3. Keyword sources aur formats (simple se advanced)

Keywords 4 tareeqon se de sakte ho: inline list, local file, Google Search Console CSV import, ya live remote URL.

### 3.1 Inline text (Simple)
**Type list** (`keyword_source: "inline"`) chuno. Keywords nayi line, comma, ya semicolon se alag karo. Khaali lines aur `#` comments ignore hote hain:

```text
# Branded aur mid-funnel queries
best running shoes for flat feet
trail running shoes, waterproof hiking boots; acme footwear
```

### 3.2 Local `.txt`, `.csv`, ya `.tsv` file (Intermediate)
**From file** (`keyword_source: "file"`) chuno aur `keywords_file` ka path do. RFC 4180 quoted commas, UTF-8 BOM aur Windows CRLF sab supported hain.

Plain text file (`keywords.txt`):
```text
# Ek line mein ek keyword
plumber austin tx
emergency drain cleaning austin
"24 hour plumber, south austin"
```

### 3.3 Rich CSV / TSV columns (Advanced)
Agar CSV/TSV mein header row hai, to Masq har keyword ki alag metadata padhta hai (`parseRichKeywords()`):

| Column | Doosre accepted naam | Kaam |
|---|---|---|
| `keyword` | *(pehla column ya keyword header)* | Search query text (zaroori) |
| `target_url` | `target`, `url`, `landing_page` | Optional preferred landing URL |
| `weight` | — | Priority weight |
| `max_clicks` | — | Is keyword ka daily click cap override |
| `max_impressions` | `max_impressions_per_day`, `impression_cap` | Is keyword ka daily impression cap |
| `engine` | — | Preferred engine tag |
| `country` | — | Country code tag |
| `lang` | — | Language tag |
| `tags` | — | Grouping tags |
| `enabled` | — | Delete kiye bina row on/off karne ke liye |

Example (`rich-keywords.csv`):
```csv
keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled
"crm for small agency",https://example.com/crm-agency,3,5,40,google,US,en,bofu,true
"best client portal tool",https://example.com/portal,2,3,30,both,US,en,mofu,true
"old discontinued query",https://example.com/legacy,1,0,0,google,US,en,paused,false
```

### 3.4 Google Search Console (GSC) CSV import (Intermediate)
**Keywords** section mein apni GSC ki **Queries.csv** import karo. Masq khud **striking-distance opportunity score** nikalta hai — yani high-impression, low-CTR keywords upar aate hain jin par thoda CTR boost sabse zyada asar deta hai.

### 3.5 Remote Sync URL (`keyword_sync_url`) (Advanced)
`keyword_sync_url` mein ek `http://` ya `https://` URL daalo. Masq ise run start hone par **aur** har round ke beech (`round_num > 0`) fetch karke deduplicate aur merge karta hai. Inline/file khaali hone par bhi ye valid keyword source mana jaata hai.

Supported response formats:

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
3. **CSV (RFC 4180 quoted fields ke saath):**
   ```csv
   keyword,notes
   "standing desk, anti-fatigue",priority
   "adjustable laptop stand",secondary
   ```
4. **Plain text:** ek line mein ek keyword (`#` comments aur blank lines skip).

---

## 4. Saari settings ka complete reference

Neeche har default seedha [searchBoost.ts](../desktop/src/kit/searchBoost.ts) ke `newSearchBoostSpec()` se verified hai.

### 4.1 Target & search
| Field | Default | Matlab / options |
|---|---|---|
| `target_domain` | `""` | Domain ya wildcard pattern (`example.com`, `example.com/blog/*`, `*.example.com/docs/*`). |
| `search_engine` | `"both"` | `"both"` (Google + Bing), `"google"`, `"bing"`, `"duckduckgo"`, `"yahoo"`, `"brave"`, `"all"` (paanchon). |
| `engine_google_pct` | `80` | `"both"` mode mein Google ka weight (%). |
| `engine_stickiness` | `"session"` | `"session"` (poore run mein ek engine) ya `"per_keyword"` (har keyword par alag pick). |
| `localize_engine` | `true` | `proxy_country` ke hisaab se regional Google aur Bing domain kholta hai (table 4.7 dekho). |
| `action_mode` | `"click_and_browse"` | `"click_and_browse"` ya `"impression_only"` (sirf search & scroll, koi click nahi). |
| `click_policy` | `"strict_human"` | `"strict_human"` (sirf real pointer click), `"allow_js_fallback"` (DOM `.click()`, `js_fallback` tag ke saath), `"allow_direct_fallback"` (direct URL open, `direct_fallback` tag — kabhi organic count nahi hota). |
| `verify_referrer` | `true` | Check karta hai ki `document.referrer` search engine se aa raha hai (`referer_ok`). |
| `serp_features` | `["organic"]` | Allowed placements: `organic`, `featured_snippet`, `ai_overview`, `sitelink`, `video`, `news`, `local_pack`. |
| `result_pick` | `"random"` | Jab domain ke kai links dikhein: `"random"` ya `"first"`. |
| `max_pages` | `3` | Har keyword ke liye maximum SERP pages scan. |

**Strict SERP filtering:** Fake lookalike domains (`notgoogle.com`, `mygoogle.example.com`), ads, hidden links, consent/bounce pages (`consent.google.*`, `/sorry/`), khaali engine homepages, aur unresolved redirectors strictly reject kiye jaate hain. Yahoo multi-subdomain links aur `/RU=.../` redirects match karne se pehle unwrap kiye jaate hain.

### 4.2 Keywords & queue coordination
| Field | Default | Matlab / options |
|---|---|---|
| `keyword_source` | `"inline"` | `"inline"` (Type list) ya `"file"` (From file). |
| `keywords` | `""` | Inline keyword text. |
| `keywords_file` | `""` | Local `.txt`, `.csv`, ya `.tsv` path. |
| `keyword_sync_url` | `""` | Optional `http(s)` URL (start aur `round_num > 0` par sync). |
| `max_keywords` | `0` | Ek run mein kitne keywords chalane hain (`0` = sab). |
| `max_clicks_per_keyword` | `0` | Har keyword ka daily verified click cap (`0` = unlimited). SQLite `search_events` mein track hota hai (standalone mein sidecar JSONL). |
| `daily_click_budget` | `0` | Poore campaign ka daily click cap sab profiles milakar (`0` = unlimited). Hit hone par us din `impression_only` ho jaata hai. |
| `ramp_daily_pct` | `0` | Daily ramp percentage (`25` → Day 1: 25%, Day 2: 50%, Day 3: 75%, Day 4+: 100%). |
| `use_shared_queue` | `true` | SQLite `search_leases` queue `(flow_id, run_id, round)` par scoped — parallel profiles bina duplicate work kiye keywords baantte hain aur crash hone par expired leases wapas mil jaate hain. |
| `shuffle_keywords` | `true` | Start se pehle keywords ka order random karta hai. |

### 4.3 Proxy & identity
| Field | Default | Matlab / options |
|---|---|---|
| `proxy_mode` | `"pool"` | `"pool"` (proxy pool), `"ip"` (rotate IP URL), `"keep"` (profile ka proxy rakho), ya `"direct"`. |
| `proxy_country` | `""` | 2-letter ISO code (`US`, `IN`, `GB`, `DE`). Pool filter, engine localization, IP-country verify, aur DST-aware `active_hours` ke liye use hota hai. |
| `proxy_unused` | `false` | Pool se sirf unused proxies uthana. |
| `proxy_working` | `false` | Pool se sirf working check pass proxies uthana. |
| `proxy_fail_policy` | `"pause_and_alert"` | Rotation fail hone par: `"pause_and_alert"` (alert bhej kar pause, Resume par 1 retry), `"skip_keyword"`, `"stop"`, ya `"allow_fallback"`. |
| `verify_ip_change` | `true` | `api.ipify.org?format=json` se exit IP check karta hai; `proxy_country` set ho to `api.country.is/` se **IP change + country match dono** check karta hai. Mismatch par warning aur 1 retry. |
| `proxy_cooldown_min` | `30` | CAPTCHA ya error ke baad proxy ko itne minute quarantine karta hai (`0` = off). Healthy rotations par cooldown nahi lagta. |
| `rotate_per_keyword` | `false` | Har keyword ke beech proxy rotate. |
| `rotate_on_start` | `false` | Run start hote hi proxy rotate. |
| `rotate_fingerprint` | `false` | Rotate hone par browser fingerprint seed badalna. |
| `clear_on_seed_rotate` | `true` | Seed badalne par cookies/storage clear karna taaki purani cookies naye fingerprint par na jaayein. |

### 4.4 Human behavior
| Field | Default | Matlab / options |
|---|---|---|
| `browse_seconds` | `"45-90"` | Target landing page par rukne ka time range (seconds). |
| `target_scroll_pct` | `"50-90"` | Target page scroll % range (10–100%). Plan read-only JS mein banta hai aur scrolling sirf real mouse-wheel (`hands.wheel`) se hoti hai. |
| `target_internal_pages` | `"0-2"` | Landing ke baad same-origin internal pages par click hops (jaise `"0"`, `"1-3"`). Anchors, `mailto:`/`tel:`/`javascript:`, auth/cart/checkout/unsubscribe paths, file downloads, hidden/tiny elements, aur visited URLs skip hote hain. |
| `other_sites_count` | `1` | Target ke alawa kitni doosri sites browse karni hain. |
| `other_sites_mode` | `"before_target"` | `"before_target"`, `"random"`, ya `"only_if_missing"`. |
| `other_sites_seconds` | `"8-22"` | Doosri sites par rukne ka time range (seconds). |
| `warmup_before_search` | `true` | Pehli search se pehle halka warm-up browsing. |
| `warmup_seconds` | `"12-25"` | Warm-up time range (seconds). |
| `mix_natural_queries` | `true` | Session mein normal filler searches milata hai taaki saari queries sirf target wali na lagein. |
| `natural_queries_file` | `""` | Custom filler queries ki `.txt` file (`#` comments aur blanks skip). Khaali ya missing hone par built-in localized queries use hoti hain. |
| `read_before_click` | `true` | Click karne se pehle SERP par natural reading pause. |
| `vary_browse_style` | `true` | Har session mein scroll speed aur reading pauses vary karta hai. |
| `allow_serp_bar_reuse` | `true` | Pehle se sahi engine ke SERP par ho to nayi query seedha search bar mein type karta hai. |

### 4.5 Pacing, resilience & reporting
| Field | Default | Matlab / options |
|---|---|---|
| `keyword_pause` | `"8-18"` | Har keyword ke beech ka wait range (seconds). |
| `max_retries` | `2` | Fail hone wale keyword par retries. |
| `backoff_base_sec` | `15` | Captcha/block par exponential backoff ka base delay (`1, 2, 4, 8, 16, 32, 64` multipliers). |
| `breaker_max_blocks` | `5` | Lagatar itne blocks par circuit breaker trip hota hai, run rukta hai aur alerts jaate hain. |
| `active_hours` | `""` | Allowed time window (jaise `09:00-18:00` ya raat ka `22:00-06:00`). `proxy_country` ki DST-aware IANA timezone (`tz_now_minute`) mein check hota hai, warna local time. 60 s chunks mein wait karta hai taaki **Stop** turant chale. |
| `log_csv_path` | `"~/Downloads/search-traffic-log.csv"` | Base log path (`log_format: "both"` mein extension cleanly adjust hota hai). |
| `log_format` | `"csv"` | `"csv"`, `"jsonl"`, ya `"both"`. Parallel writes sidecar `.lock` (`fcntl.flock` / `msvcrt.locking`) se safe hain. |
| `csv_per_profile` | `true` | Har profile ki alag log file likhta hai (standalone exports ke liye helpful). |
| `screenshot_on_issue` | `false` | Captcha/block, click failure, aur proxy failure par `~/Downloads/search-traffic-issues/` mein PNG save karta hai. |
| `notify_telegram` | `false` | Structured `[telegram_alert]` lines bhejta hai jo Masq ka backend linked Telegram bot se deliver karta hai. |
| `webhook_url` | `""` | Slack, Discord, n8n, ya custom API ke liye optional JSON POST webhook. |

### 4.6 Loop & after each run
| Field | Default | Matlab / options |
|---|---|---|
| `loop_runs` | `1` | Rounds (`1` = ek baar, `>1` = repeat, `0` / **Until stopped** = rukne tak). |
| `loop_pause` | `"15-30"` | Rounds ke beech wait (seconds). |
| `after_run_proxy` | `false` | Har round ke baad proxy rotate. |
| `after_run_seed` | `false` | Har round ke baad fingerprint seed rotate. |
| `after_run_clear` | `[]` | Har round ke baad clear categories (`cache`, `cookies`, `history`, `session`, `passwords`, `everything`). |
| `clear_after_final` | `true` | Aakhiri round ke baad bhi cleanup chalao. |

### 4.7 Supported localized countries aur DST-aware timezones
`localize_engine: true` aur `proxy_country` set hone par (aur `active_hours` mein Python `ZoneInfo` ke saath):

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

## 5. Worked examples: simple se advanced tak

### Example 1 (Simple) — Pehla Organic CTR test
**Goal:** Confirm karo ki Masq Google par aapki site dhoondhta hai, real pointer se click karta hai, scroll karta hai aur sahi analytics likhta hai.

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
- **Max pages:** `3`, **Browse seconds:** `45-90`, **Internal pages:** `0-1`
- **Proxy mode:** `keep` (profile ka existing residential proxy use karo)
- **Run on:** 1 warmed-up visible profile.

**Analytics mein check karo:** `organicClicks > 0`, `jsFallbackClicks == 0`, `directFallbackClicks == 0`, aur `refererOkCount > 0`.

```mermaid
flowchart LR
  A["New Campaign<br/>(Organic CTR preset)"] --> B["myblog.example.com/articles/*<br/>+ 2 inline keywords"]
  B --> C["Google SERP<br/>(max_pages: 3)"]
  C --> D["strict_human<br/>pointer click"]
  D --> E["Browse 45-90s<br/>0-1 internal pages"]
  E --> F["Live DB Analytics<br/>organicClicks + referer_ok"]
```

---

### Example 2 (Intermediate) — Nayi site ke liye Impression warmup
**Goal:** Nayi domain par direct clicks se pehle natural search visibility aur SERP scrolling banana.

- **Preset:** Impression warmup
- **Target domain:** `newshop.example.com`
- **Action mode:** `impression_only`
- **Max pages:** `5`, **Other sites count:** `0`
- **Warmup before search:** `true` (`12-25` s), **Mix natural queries:** `true`
- **Custom filler queries file (`~/Documents/natural-queries.txt`):**
  ```text
  # Normal daily queries
  weather tomorrow
  best banana bread recipe
  local library hours
  ```
- **Loop:** `Once`, **Schedule** tab se din mein 1 baar chalao.

---

### Example 3 (Intermediate) — Local SEO, GSC import aur active hours
**Goal:** High-impression, low-CTR regional queries par sirf daytime hours mein kaam karna (`IN` ya `DE`).

- **Preset:** Local SEO
- **Target domain:** `dentalcare.example.in`
- **Search engine:** `google` (`localize_engine: true`)
- **SERP features:** `organic`, `local_pack`, `featured_snippet`
- **Keywords:** GSC ki **Queries.csv** import karo (top striking-distance queries khud upar aayengi).
- **Proxy mode:** `pool`, `proxy_country: "IN"`, `proxy_working: true`, `proxy_unused: true`
- **Active hours:** `09:00-20:30` *(`Asia/Kolkata` timezone mein automatically check hoga)*
- **Other sites:** `1` (`before_target`, `8-22` s) — pehle ek competitor result dekhta hai, phir SERP par laut kar aapka result click karta hai.
- **Verify IP change:** `true` (`api.country.is/` se IP change + `IN` country match dono check).

![Regional campaign se pehle Check Profile](images/45-profile-check.png)

*Regional SEO campaign chalane se pehle **Check Profile…** se proxy country, timezone, locale, DNS aur WebRTC match verify karo.*

---

### Example 4 (Advanced) — 10 profiles parallel pool, budgets, ramp aur rich CSV
**Goal:** 10 profiles ko saath chalana — bina duplicate keywords, daily click cap, ramp-up, proxy cooldown aur live alerts ke saath.

1. `~/Documents/campaign-keywords.csv` banao:
   ```csv
   keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled
   "b2b invoice automation",https://saas.example.com/invoicing,3,4,40,google,US,en,core,true
   "accounts payable workflow",https://saas.example.com/ap,2,3,30,both,US,en,core,true
   "automated vendor billing",https://saas.example.com/billing,2,3,25,bing,US,en,secondary,true
   ```
2. Campaign settings:
   - **Target domain:** `saas.example.com`
   - **Keyword source:** `file` → `~/Documents/campaign-keywords.csv`
   - **Use shared queue:** `true` (SQLite `search_leases` se har profile ko unique keyword milta hai; crash hone par lease 300 s baad automatically recover hota hai).
   - **Daily click budget:** `40`, **Ramp daily %:** `25` *(Day 1: 10 clicks, Day 2: 20, Day 3: 30, Day 4+: 40; hit hone par `impression_only`)*
   - **Max clicks per keyword:** `4` *(fallback cap jab CSV row mein `max_clicks` khaali ho)*
   - **Proxy mode:** `pool`, `proxy_country: "US"`, `proxy_working: true`, `proxy_cooldown_min: 45`, `proxy_fail_policy: "pause_and_alert"`
   - **Click policy:** `strict_human`, **Internal pages:** `1-3`, **Target scroll %:** `55-92`
   - **Log format:** `both` (sidecar `.lock` ke saath parallel-safe)
   - **Screenshot on issue:** `true`, **Circuit breaker max blocks:** `5`, **Backoff base sec:** `20`
   - **Telegram alerts:** `true` (**Settings → Telegram** mein bot link rakho)
   - **Webhook URL:** `https://hooks.example.com/masq-search`
3. Is campaign ko **Run Plan** ya **Schedule** se 10 warmed-up profiles par chalao.

![Parallel profiles queue aur daily budget flow](images/search-traffic-parallel-flow.hinglish.png)

*10 parallel profiles SQLite `search_leases` se unique keywords claim karte hain, daily budget + 25%/day ramp check karte hain, blocked proxies quarantine karte hain, sidecar `.lock` se safely log likhte hain, aur Live DB Analytics/alerts feed karte hain.*

![Run Plans mein multi-profile campaigns](images/48-run-plans.png)

---

### Example 5 (Advanced) — Mobile 4G/5G IP rotation overnight
**Goal:** Android phone ya rotating mobile proxy ([ANDROID_ADB.hinglish.md](ANDROID_ADB.hinglish.md)) ke saath har keyword par nayi IP aur fingerprint.

- **Preset:** Mobile IP rotate
- **Proxy mode:** `ip`, **Rotate on start:** `true`, **Rotate per keyword:** `true`, **Verify IP change:** `true`
- **Rotate fingerprint:** `true`, **Clear on seed rotate:** `true`
- **Proxy fail policy:** `pause_and_alert` *(IP rotate ruke to Telegram alert bhej kar pause; Resume par 1 retry)*
- **Active hours:** `22:00-06:00` *(midnight cross karke sahi kaam karta hai)*
- **Loop:** `Repeat` (`3` rounds), `loop_pause: "60-120"`, `after_run_clear: ["cache", "cookies", "session"]`, `clear_after_final: true`.

![Proxy rotation, verification aur failure handling](images/search-traffic-proxy-rotation.hinglish.png)

*Har trigger (`rotate_on_start`, `rotate_per_keyword`, CAPTCHA/block) IP + optional fingerprint seed badalta hai, `clear_on_seed_rotate` se cookies saaf karta hai, IP/country verify karta hai, fail par 1 retry aur phir aapki `proxy_fail_policy` chalata hai.*

![Masq flow mein proxy rotation step](images/51-change-proxy.png)

---

### Example 6 (Advanced) — Webhook JSON, **Open as Flow** aur RPC API
**Webhook JSON payload** (`campaign_start`, `proxy_failed`, `circuit_breaker`, `campaign_finished` par POST hota hai):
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

**Flow customize karna:** Campaign row menu se **Open as Flow** dabao — ye normal editable flow ban jaata hai (login steps, extra checks, custom alerts sab add kar sakte ho).

**Automation API RPC calls** (API token ke liye [HOW_TO_USE.hinglish.md](HOW_TO_USE.hinglish.md#part-6-settings) dekho):
- Events dekho: `list_search_events` `{ "flow_id": "<id>", "limit": 200 }`
- Proxy health & cooldowns: `list_search_proxy_health`
- Queue status: `search_queue_status` `{ "flow_id": "<id>" }`
- Campaign events clear: `clear_search_events` `{ "flow_id": "<id>" }`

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

## 6. Analytics, Live DB aur log schema

Campaign editor ke andar **Analytics** tab kholo:

- **Live DB (default):** SQLite `search_events` se us campaign ke saare profiles ka data automatically jod kar dikhata hai. **Refresh** se update aur **Clear DB** se sirf usi campaign ke events saaf hote hain.
- **File import:** Ek ya **multiple** `.csv` / `.jsonl` files (ya JSON arrays) load karke alag machines ka data mila sakte ho. Tooti hui JSONL lines skip ho jaati hain, poora import fail nahi hota.
- **Honest click separation:** **Organic human clicks** (`click_method: "human"`) alag, `js_fallback` aur `direct_fallback` alag dikhte hain — saath mein CTR, fallback %, captcha/block %, error %, aur verified referrer %.
- **Breakdowns:** Rank buckets (`#1`, `#2–3`, `#4–10`, `#11+`, `Not found`), keyword rank trends, per-engine, per-proxy, aur live proxy health/cooldowns.
- **Export CSV:** Report seedha CSV file mein download karo.

![Click policy aur honest analytics classification](images/search-traffic-click-honesty.hinglish.png)

*Fallback clicks (`js_fallback`, `direct_fallback`) aur `impression_only` rows `organicClicks` se alag rehte hain taaki CTR hamesha honest ho.*

### Log columns (22 fields — CSV & JSONL)
`run_id`, `timestamp`, `profile`, `engine`, `engine_host`, `country`, `proxy`, `keyword`, `found`, `page`, `organic_rank`, `visual_position`, `serp_feature`, `clicked`, `click_method`, `referer_ok`, `status`, `url`, `dwell_sec`, `attempt_num`, `duration_ms`, `notes`

---

## 7. SQLite ledger, queue scoping aur RPC API

Masq ke andar teen SQLite tables (`core/src/db.rs`) sab profiles aur crashes ko sambhalti hain:

| Table | Primary key | Kaam |
|---|---|---|
| `search_events` | `id` (auto-increment) | Har search event (`flow_id`, `run_id`, `profile_id`, `timestamp`, JSON `data`). Analytics, click caps, daily budgets aur ramp yahi se chalte hain. |
| `search_leases` | `(flow_id, keyword_key)` | Distributed queue. Runner `{flow_id}:{run_id}:r{round}` scope use karta hai taaki alag runs/rounds aapas mein takraayein nahi ya pehle hi "drained" na hon. |
| `search_proxy_cooldowns` | `proxy` | CAPTCHA ya error ke baad proxy quarantine (`until_ts`, `reason`, `blocks`, `updated_at`). |

**RPC methods (`core/src/rpc.rs`):**
`list_search_events`, `clear_search_events`, `list_search_proxy_health`, `search_queue_seed`, `search_queue_claim`, `search_queue_complete`, `search_queue_status`, `search_queue_reset`.

**Internal runner `search_ledger` ops (`core/src/search_ledger.rs`):**
`queue_seed`, `queue_claim`, `queue_complete`, `queue_status`, `queue_reset`, `click_count`, `cooldown_check`, `cooldown_mark`, `proxy_health`.

---

## 8. Input physics, stealth aur operational checklist

- **Procedural human input (`runner/hands.py`):** Mouse movement, clicks, wheel/trackpad scroll aur typing har profile ke `motor.json` persona se real-time generate hote hain — koi recorded replay nahi hota.
- **Windows frame pacing fix (`v0.4.44+`):** `_walk()` `perf_counter` par anchored hai aur `last_sent` yield ke *baad* stamp karta hai taaki queued move task chalne ke baad hi agla interval naapa jaaye — loop stall mein bhi ek frame mein do pointer moves nahi girte.
- **Read-only scroll planning:** `TARGET_SCROLL_PCT_JS` sirf step plan calculate karta hai (koi `window.scrollTo` nahi); asli scroll `hands.wheel(...)` se hota hai.
- **Clean DOM markers:** Sirf neutral attributes (`data-r-sel`, `data-r-alt`, `data-nav-next`) lagte hain aur click/hover ke turant baad hat jaate hain.
- **Sirf visible browser window:** Headless ya minimized mode mat chalao. Window drawn nahi hogi to pointer moves ruk kar clear message denge.

### Kya karein aur kya nahi
- **Karein:** Clean residential ya mobile/ISP proxies use karo jinka country timezone/locale/DNS/WebRTC se match ho (**Check Profile…** se verify karo).
- **Karein:** Naye profiles pehle warm up karo ([Part 4 dekho](HOW_TO_USE.hinglish.md#part-4-warm-up)).
- **Karein:** `click_policy: "strict_human"` rakho, impressions + `other_sites_count` + natural queries mix karo.
- **Mat karein:** Stealth aur real CTR ke liye `allow_direct_fallback` mat chalao.
- **Mat karein:** Zero-history profile ya datacenter IP se 100% click rate mat chalao.
- **CAPTCHA support:** **Settings → Captcha** (2Captcha / Anti-Captcha / CapSolver) se reCAPTCHA (`/enterprise/anchor` samet), Cloudflare Turnstile, aur **hCaptcha** supported hain. Bing `#b_captcha` par turant cooldown + proxy rotate hota hai.

---

## 9. Runtime files aur troubleshooting

| File | Jagah | Kaam |
|---|---|---|
| Log file | `log_csv_path` (default `~/Downloads/search-traffic-log.csv`) | CSV/JSONL results (lock se parallel-safe). |
| Sidecar lock | `<log>.lock` | Parallel appends coordinate karta hai (`fcntl.flock` / `msvcrt.locking`). |
| Click-cap ledger | Log ke paas `*-ledger.jsonl` | Standalone mode fallback. |
| Cooldown ledger | Log ke paas `*-proxy-cooldown.jsonl` | Standalone mode fallback. |
| Issue screenshots | `~/Downloads/search-traffic-issues/` | `screenshot_on_issue: true` hone par diagnostic PNGs. |

### Common problems aur solution
| Dikkat | Wajah | Solution |
|---|---|---|
| Run 2 turant "drained" bolkar band ho | Purana version bina `run_id`/round scope ke | `v0.4.44+` par update karo (`{flow_id}:{run_id}:r{round}` auto-scoping). |
| `proxy_failed` par run pause ho | Rotate URL fail ya IP/country change nahi hua | Endpoint & `proxy_country` check karo, Resume par 1 retry hota hai, ya `skip_keyword` set karo. |
| `referer_ok` `false` aata hai | Site redirect/referrer policy ya `allow_direct_fallback` | `strict_human` use karo aur landing page redirect check karo. |
| "browser stopped taking input" error | Window minimize, doosre desktop par, ya headless | Browser window saamne khuli rakho. |
| Analytics khaali lagta hai | Alag log path ya standalone run | **Live DB → Refresh** dabao ya sahi `.csv`/`.jsonl` file import karo. |
| Zyada `captcha_blocked` rows | Weak IP, zyada click rate, kam cooldown | `proxy_cooldown_min` badhao (`45-60`), `mix_natural_queries` ON rakho, `daily_click_budget` + `ramp_daily_pct` lagao aur clean residential/mobile IP use karo. |

---

## 10. Desktop installers banana

Installers (`.dmg`, `.exe`/`.msi`, `.AppImage`/`.deb`/`.rpm`) har OS par natively `.github/workflows/release.yml` se bante hain (PyInstaller cross-compile nahi karta):

1. Changes GitHub par push karo.
2. **Actions → release → Run workflow** chalao, ya version tag (jaise `v0.4.44`) push karo — chaaron platforms (`macos-15`, `macos-15-intel`, `windows-latest`, `ubuntu-22.04`) build karke sab 7 installers draft GitHub Release mein attach ho jayenge.
3. Assets verify karke release publish karo (`gh release edit v0.4.44 --draft=false --latest`).

---

## 11. Ask AI Advisor (follow-up sawaalon se auto-configure)

Search Traffic editor ke top bar mein (**Open as Flow** aur **Run** ke paas) **Ask AI** button dabao. Apna goal simple
bhasha mein likho — advisor 1–4 short follow-up sawaal poochta hai (clickable quick-pick chips + custom text input ke
saath) aur best validated `SearchBoostSpec` settings aapke behalf par draft mein config kar deta hai.

![Ask AI Advisor: sawaalon se auto-configured campaign tak](images/search-traffic-ai-advisor.hinglish.png)

*Claude, online APIs, local Ollama/LM Studio (strict local privacy), ya MCP se multi-turn interview → 59-key strict validation & clamping → before/after diff card → auto-apply + one-click Undo.*

### 11.1 **Settings → AI** ke saare options ke saath kaam karta hai

| Dropdown choice | Kya use hota hai | Fallback / privacy |
|---|---|---|
| **As in Settings → AI** | Aapka default `flow` / `ask` AI job | `ai_backup` order follow hota hai (default job `"chat"` ho to auto MCP mode). |
| **Claude chat (MCP)** | External MCP client (jaise Claude Desktop) | One-click **Copy prompt** + **Paste AI reply** box; MCP models seedha `masq_save_search_campaign` bhi call kar sakte hain. |
| **On this computer (local)** | Ollama, LM Studio, ya localhost Custom | **Strict local only** — kabhi online API par fallback nahi karta. |
| **Online (API)** | Claude, OpenAI, Gemini, xAI Grok, DeepSeek, Mistral, Groq, OpenRouter, Custom | `ai_backup` priority order mein. |
| **Named connection** | **Settings → AI** ka koi ek chuna hua AI | Local sirf local backups use karta hai; online `ai_backup` follow karta hai. |

Saare API aur local requests Masq core ke `api.aiAsk` (`runner/llm.py:ask_once`) se jaate hain, isliye Ollama/LM Studio
par browser CORS issue nahi aata.

### 11.2 Simple se advanced usage

- **Simple (1 prompt → auto-config):** **Ask AI** kholo, starter chip chuno (ya likho *"Mere naye site `newshop.example.com` ko sirf impressions se warm up karo"*), **Configure now** dabao, **Before → After diff** dekho, aur **Save** kar do.
- **Intermediate (guided follow-ups):** *"India mein 5 proxies ke saath `dentalcare.example.in` rank karna hai"* likho → domain age, proxy type, aur risk options par click karo → **Send answers** dabao → aur chat karke refine karo (*"active hours 09:00-20:30 aur local_pack add karo"*). Kisi bhi card par **Undo these changes** dabao to turant revert.
- **Advanced (MCP / Claude Desktop):** Panel mein **Claude chat (MCP)** chuno (ya `scripts/masq-mcp/server.mjs` se connected Claude Desktop mein seedha bolo):
  1. `masq_get_search_traffic_schema` — poora v2 schema, defaults, 5 presets, aur interview rules laata hai.
  2. Claude chat mein follow-up sawaal poochta hai.
  3. `masq_save_search_campaign` — `patch` sanitize/clamp karke (59 keys, optional `preset` & `flow_id`) flow compile aur Masq mein save kar deta hai.

### 11.3 Safety guarantees aur JSON example
- **Strict sanitizer (`desktop/src/kit/searchBoostAI.ts`):** Clean JSON aur chhote local models ke fenced/prose JSON dono ko parse karta hai. Numbers clamp, enums/ranges/`active_hours`/`http(s)` validate, unknown keys drop, aur kabhi fake domain/file/webhook nahi banata.
- **Draft-first safety:** **Apply recommended settings to draft automatically** ON hone par bhi changes pehle editable draft mein jaate hain; final save **SaveBar** ke **Save** button se hi hota hai.

```json
{
  "mode": "configure",
  "summary": "India ke liye safe Local SEO setup — residential pool proxies aur daytime hours ke saath.",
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
  "rationale": ["Genuine pointer clicks ke liye click_policy strict_human rakha."],
  "warnings": ["Browser windows visible rakho (minimized ya headless kabhi nahi)."]
}
```
