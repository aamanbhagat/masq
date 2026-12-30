# Beginner Prompts (Level 0–1)

Copy-paste ready prompts for your first days with Masq. Replace `<PLACEHOLDERS>` with your real details. Works in **Google AI Studio**, **Claude Projects**, **ChatGPT**, **Ollama**, and **MCP**.

---

## 1. Profiles & Proxy Basics

### 1.1 Check my setup and recommend my first profile
> Inspect my Masq setup (or guide me step by step if no MCP is connected). I want to create **1 safe profile** for `<SITE_OR_GOAL>` targeting `<COUNTRY>`.
> Ask me which browser engine I have licenses for, then give me the exact profile settings (engine, OS, screen, timezone, WebRTC, proxy format) and a **Check Profile** pass checklist.

### 1.2 Audit all my current profiles and proxies *(MCP)*
> Call `masq_list_profiles`, `masq_list_proxies`, and `masq_get_runtime_info`. Give me a clean table showing: profile name, group, engine, proxy status, traffic used, and any misconfiguration or risky missing proxy. Do **not** modify anything yet.

### 1.3 Test one proxy before attaching it *(MCP)*
> Test this proxy with `masq_test_proxy`: `<PROXY_URL>`. Tell me if it's healthy, its exit IP, country, latency, and whether it's safe for `<TARGET_SITE>` (residential/mobile vs datacenter warning).

---

## 2. First Simple Flows

### 2.1 Open a site, search, and save results
> Build a beginner-friendly Masq flow (JSON) that opens `<https://example.com>`, searches for `{{query}}`, waits for results to load, reads the top 10 result titles and links, and saves them as flow outputs.
> Keep it simple, use human-like waits, validate it against `MASQ_FLOW_REFERENCE.md` (or `masq_validate_flow`), and explain each step in plain English.

### 2.2 Login check (read-only)
> Build a Masq flow that opens `<https://example.com/dashboard>`, checks whether the profile is already logged in (by looking for `<LOGGED_IN_SELECTOR_OR_TEXT>`), and returns `logged_in: true/false` without attempting to change passwords or submit risky forms.

### 2.3 Take a screenshot and check page status
> Build a 3-step Masq flow that opens `<URL>`, waits until the main content is visible, verifies no CAPTCHA or block page appeared, and takes a diagnostic screenshot saved with the profile name and date.

---

## 3. First Simple Scraper

### 3.1 Scrape one product/listing page to CSV
> Help me configure a Masq **Scraper** for `<URL>`. I want to extract: `title`, `price`, `link`, and `availability` from each repeating card.
> Give me clean field settings (including number cleanup for prices), safe pause timing (`2-5` s), `robots.txt` enabled, and CSV output format.

---

## 4. First Search Traffic Campaign (Simple)

### 4.1 My very first Organic CTR test (1 profile)
> Call `masq_get_search_traffic_schema` (or use `SEARCH_TRAFFIC.md`). Help me set up a **simple, safe first Organic CTR test** for `<example.com>` on **Google** with these 3 keywords:
> `<keyword 1>`, `<keyword 2>`, `<keyword 3>`.
> Use `strict_human`, 1 already warmed-up visible profile, `keep` proxy mode, `max_pages: 3`, and `browse_seconds: "45-90"`. Ask me 2 quick confirmation questions first if anything is unclear, then configure the campaign and tell me what KPIs to verify in **Analytics**.

### 4.2 Quick brand-new site impression test
> Configure a zero-click **Impression warmup** Search Traffic campaign for my brand-new site `<newsite.com>`. Keep `action_mode: "impression_only"`, `max_pages: 5`, `warmup_before_search: true`, `mix_natural_queries: true`, and explain why I shouldn't click yet.

---

## 5. First Warm-Up

### 5.1 Safe 14-day warm-up plan for 1–3 new profiles
> Design a safe **14-day Masq warm-up plan** for `<N>` fresh `<COUNTRY>` profiles before I use them for `<GMAIL_OR_SEO_OR_SOCIAL>`. Include daily session limits, target sites, upkeep toggle, and what signals tell me a profile is truly warmed up (not just days passing).

---

## 6. Learn What's Going On

### 6.1 Explain a flow step by step
> Here is my Masq flow JSON (or fetch `masq_get_flow` for `<FLOW_ID>`). Explain in plain English what every step does, which variables it reads/writes, where it could break, and 3 easy improvements to make it more reliable.
