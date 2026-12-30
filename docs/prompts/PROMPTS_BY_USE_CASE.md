# Prompts by Use Case (Real-World Cookbook)

Jump directly to your goal. Replace `<PLACEHOLDERS>` and paste into AI Studio, Claude Projects, ChatGPT, Ollama, or MCP.

---

## Use Case 1: SEO & Search Traffic Growth

### 1A. Recover slipping rankings (GSC striking distance)
> Act as an SEO CTR strategist using Masq Search Traffic v2. I will paste my top 30 GSC queries ranked #4–#20 with low CTR. Build:
> 1. A tiered `rich-keywords.csv` (Tier 1 high-value BOFU, Tier 2 informational, Tier 3 brand)
> 2. A safe 14-day **ramp plan** (`daily_click_budget` + `ramp_daily_pct`)
> 3. Matching Search Traffic settings (`strict_human`, `localize_engine`, `active_hours`, `proxy_cooldown_min`)
> 4. Exact **Analytics** success metrics to check after Day 7 and Day 14.

### 1B. Brand-new domain launch (zero-risk warmup → CTR)
> Design a **30-day staged Search Traffic schedule** for a brand-new site `<newsite.com>`:
> - Days 1–10: `impression_only` + natural filler queries + 1–2 warmed profiles
> - Days 11–20: mix 80% impressions / 20% `strict_human` clicks on branded queries only
> - Days 21–30: expand gradually to long-tail commercial queries with `ramp_daily_pct: 20`.
> Output concrete configs for each phase and hard stop triggers if CAPTCHA rate > 10%.

---

## Use Case 2: E-Commerce & Competitor Monitoring

### 2A. Daily price, stock & promo monitor
> Build a Masq **Scraper + Schedule** tracking `<N>` competitor product URLs from a CSV file across `<COUNTRY>` residential proxies. Extract `product_name`, `price` (numeric), `currency`, `in_stock`, `discount_badge`, and `timestamp`. Output JSONL + CSV and describe a flow check that sends a Telegram alert when any price drops > `<10>%` or stock flips to `true`.

### 2B. Restock watcher with instant alert
> Create a lightweight Masq flow that checks `<PRODUCT_URL>` every `<15>` minutes with a random spread (`5` min), detects whether `<ADD_TO_CART_BUTTON>` is enabled, stops wasting bandwidth by keeping cookies/cache warm, and sends a Telegram alert + screenshot the moment stock returns.

---

## Use Case 3: Lead Generation & Data Research

### 3A. Directory / B2B listing scraper
> Design a polite Masq **Scraper** for `<DIRECTORY_URL>` extracting `company_name`, `website`, `category`, `city`, `phone`, `email`, and `rating`. Follow pagination up to `<20>` pages, visit each company detail page, obey `robots.txt`, deduplicate by `website`, randomize delays (`3-7` s), and output clean CSV + SQLite.

### 3B. News / blog / changelog aggregator
> Create a **Whole pages** scraper covering `<LIST_OF_URLS>` that extracts title, canonical URL, author, publish date, clean Markdown body, outbound links, and tables — running once daily with append mode and deduplication by canonical URL.

---

## Use Case 4: Gmail & Social Account Safety / Warm-Up

### 4A. Gmail-safe profile onboarding (no bans, no geo jumps)
> Using Masq's `GMAIL_ACCOUNTS.md` rules, audit `<N>` profiles (`masq_list_profiles` + `masq_check_profile`). Verify: 1 profile = 1 dedicated residential/mobile proxy in the same country, zero IP/timezone/WebRTC mismatch, 14-day gentle warm-up plan with no bulk sends or sudden flow runs, and cookies preserved.

### 4B. Realistic persona pack generator
> Create a rich, realistic Masq **warm-up persona pack** for `<TARGET_AUDIENCE>` in `<COUNTRY>` (e.g. "32-year-old software engineer in Austin TX who likes coffee, cycling, and finance"). Include typical sites, natural daily search queries, reading habits, and social browsing rhythm. Avoid anything risky, spammy, or illegal.

---

## Use Case 5: QA, Regression & Synthetic Monitoring

### 5A. Multi-region checkout / landing-page smoke test
> Build a non-destructive Masq QA flow testing `<SITE_URL>` from `US`, `GB`, `DE`, and `IN` profiles:
> - Verify page loads under `<5>` s, zero console error banner, key headline visible, localized currency/language matches proxy country, and capture one screenshot per country.
> - Stop before completing any real payment or order submission.

### 5B. Cross-browser layout check (Chromium vs Firefox)
> Help me run `<FLOW_ID>` on one AliasMode Chromium profile and one AliasMode Firefox profile, verify identical outputs, and compare screenshots side by side for broken elements or selector differences.

---

## Use Case 6: Account & Operations Hygiene

### 6A. Safe disk cleanup & bloat audit *(MCP)*
> Run `masq_cleanup_scan` for `days: 30` and `masq_get_traffic`. Group findings by: huge browser caches (safe to wipe without losing logins), unused profiles (check if linked to warm-ups/schedules first), stale flows, dead proxies, and leftover folders. Estimate disk space saved and **wait for my explicit approval** before calling `masq_cleanup_delete`.

### 6B. Flow version rollback after a bad edit *(MCP)*
> Inspect `masq_get_flow_health` and `masq_list_flow_versions` for `<FLOW_ID>`. Compare the latest broken version against the last healthy version, explain what regressed, and ask before calling `masq_restore_flow_version`.

---

## Use Case 7: Mobile Proxy & Android ADB Ops

### 7A. Set up and verify my Android phone as a mobile proxy
> Walk me through connecting my Android phone via USB/ADB (using `ANDROID_ADB.md`), checking `masq_list_android_phones`, binding it to a profile, verifying airplane-mode IP rotation changes the exit IP cleanly, and configuring a safe Search Traffic `Mobile IP rotate` campaign.
