# How to Write Custom Prompts (With Your Own Brain & Using Another AI)

Don't rely only on presets — this guide teaches you **two complete ways** to write killer custom prompts for any Masq automation:
1. **Directly with your own brain** (fast 6-block formula — takes 60 seconds once you learn it)
2. **Using another AI to write/upgrade your prompt for you** (copy-paste meta-prompts for ChatGPT, Claude, Gemini, or Ollama)

---

## Part 1. Write Custom Prompts Directly With Your Own Brain

### The 6-Block Masq Prompt Formula

Whenever you write a prompt from scratch, hit these 6 blocks in order:

```text
1. [ROLE / MODE]     Who the AI is & which tools it has (MCP / Flow JSON / SearchBoost / Scraper)
2. [GOAL]            One clear sentence: the exact outcome you want
3. [REAL CONTEXT]    Domain/URL, country, proxy type, profile count, domain age, volume, schedule
4. [RULES & SAFETY]  What it MUST do and MUST NOT do (strict_human, visible windows, no fake URLs, budgets, ask before delete)
5. [INTERVIEW GATE]  "Ask me 2-4 follow-up questions first if anything important is missing."
6. [OUTPUT FORMAT]   Exact deliverable (MCP tool call / valid JSON / CSV / table / checklist)
```

### Fill-in-the-Blank Master Template

```text
You are configuring Masq via <MCP / Search Traffic / Flow JSON / Scraper>.

GOAL:
<Describe the exact result in 1-2 sentences.>

CONTEXT:
- Site / Domain: <example.com or exact URL>
- Region / Country: <US / IN / GB / DE / ...>
- Maturity / Risk: <brand-new / established / sensitive login>
- Proxies: <pool / mobile 4G IP rotate / keep existing / count>
- Scale: <1 profile / 5 parallel / 10 in rounds>
- Data / Inputs: <keywords, CSV path, sync URL, or fields to extract>
- Schedule / Hours: <once / daily HH:MM-HH:MM / overnight>

SAFETY & RULES:
- <e.g., strict_human clicks only, visible browser windows, match proxy geo, never invent fake URLs>
- <e.g., max daily budget / pause on CAPTCHA / ask before deleting or sending real forms>

INTERVIEW:
If any detail above is missing or risky, ask me 2-4 short follow-up questions with quick-pick options first.

OUTPUT:
<e.g., Configure via masq_save_search_campaign / output validated flow JSON / give me a diff table + verification checklist.>
```

### Before vs After (How Your Own Brain Makes a Prompt 10× Better)

| Weak prompt (vague) | Strong prompt (uses the 6-block formula) |
|---|---|
| *"Make SEO bot for my site"* | *"Configure a Search Traffic v2 campaign via MCP for `dentalcare.example.in` (established local site, `IN` residential pool of 5 proxies). Goal: boost organic CTR on 10 local keywords during `09:00-20:30` IST. Use `strict_human`, `use_shared_queue: true`, `daily_click_budget: 15`, `ramp_daily_pct: 25`, `verify_ip_change: true`. Ask 2–3 follow-up questions if anything is missing, then save with `masq_save_search_campaign` and list the Analytics KPIs to check."* |
| *"Scrape prices from this site"* | *"Design a Masq Scraper for `https://shop.example.com/shoes` (pagination via Next, max 10 pages, respect `robots.txt`, random `2-5` s delay). Extract `title`, numeric `price`, `sku`, `stock`, and `image_url` from each item detail page, deduplicate by `sku`, skip empty titles, export CSV + `.xlsx`. Explain how to verify the selectors with **Preview** first."* |
| *"Fix my flow"* | *"Inspect `<FLOW_ID>` (`masq_get_flow`) and its last failed run (`masq_get_run`). Identify the failing step and exact root cause. Propose minimal fixes (explicit waits, retry/backoff, backup selector, pause on bot check), validate with `masq_validate_flow`, show me a before→after diff, and ask before updating."* |

### Quick Mental Checklist Before Hitting Send (10 Seconds)
- Did I name the **real goal** (not just a tool)?
- Did I give **real numbers** (profiles, pages, seconds, budget, days)?
- Did I specify **stealth / safety boundaries** (visible window, `strict_human`, read-only vs mutate)?
- Did I ask it to **confirm destructive actions**?
- Did I tell it **what exact output** counts as done (JSON, CSV, tool call, diff table)?
- Did I include **"ask follow-up questions first if unsure"** so the AI never guesses silently?

### Common Brain Mistakes to Avoid
1. **Asking for 5 unrelated automations in one prompt** → Split into 1 prompt per workflow.
2. **Omitting risk level** → Always say *brand-new vs established* and *read-only vs live click/submit*.
3. **Forgetting verification** → Always ask *"What exact metrics/output prove this worked?"*
4. **Letting AI invent selectors/URLs** → Always tell it to mark unknowns as `<PLACEHOLDER>` or inspect live via MCP.
5. **Skipping constraints on scale** → Without budgets, cooldowns, and active hours, AI defaults can be too aggressive.

---

## Part 2. Use Another AI to Write Your Prompt (Meta-Prompts)

Too busy to structure it yourself? Paste one of these **meta-prompts** into **ChatGPT, Claude, Gemini (AI Studio), or Ollama**.

### Meta-Prompt #1 — Turn a messy 1-line idea into a bulletproof Masq prompt
```text
You are an expert prompt engineer for Masq (a desktop anti-detect browser + automation + scraper + Search Traffic v2 + MCP tool with 108 tools).

I have a rough automation idea:
"<PASTE YOUR MESSY IDEA HERE>"

Turn this into a crystal-clear, production-ready prompt I can paste into Google AI Studio, Claude Projects, or Masq's Ask AI / MCP.

Rules:
1. First ask me up to 4 ultra-short follow-up questions if any critical info is missing (goal, domain/URL, country, proxy type, scale, risk level).
2. Then write the final prompt using the 6-block structure: Role/Mode, Goal, Context, Safety & Rules, Interview Gate, Exact Output Format.
3. Enforce Masq safety rules: strict_human for Search Traffic, visible browser windows (never headless), realistic pacing/budgets, no fake domains/credentials, ask before destructive actions.
4. Keep the final prompt tight, scannable, and copy-paste ready inside one code block.
```

### Meta-Prompt #2 — Upgrade & critique an existing weak prompt
```text
Audit and upgrade the following Masq automation prompt:
"""
<PASTE YOUR CURRENT PROMPT>
"""

1. List the top 5 ambiguities, missing constraints, or safety/stealth risks in it.
2. Rewrite it into a sharper, unambiguous prompt that uses exact Masq concepts (SearchBoostSpec, search_leases, strict_human, Flow JSON, Scrapers, Run Plans, Schedules, or MCP tool names where helpful).
3. Include a 3-point verification checklist at the end.
```

### Meta-Prompt #3 — Compress a long prompt for small local models (Ollama / LM Studio)
```text
Rewrite the prompt below into a compact version under 150 words optimized for a local 7B–14B model (Ollama / LM Studio). Keep every hard constraint, safety rule, enum name, and JSON output requirement — remove all fluff and repetition.

"""
<PASTE LONG PROMPT>
"""
```

### Meta-Prompt #4 — Convert a prompt into Hinglish
```text
Translate the following Masq prompt into clear, natural Hinglish while keeping ALL setting keys, button names, MCP tool names, URLs, JSON keys, and enum values strictly in English.

"""
<PASTE ENGLISH PROMPT>
"""
```

### Meta-Prompt #5 — Generate a custom AI Project Instruction file for a brand-new niche
```text
Create a reusable System Instructions block (under 300 words) for Google AI Studio / Claude Projects dedicated solely to this Masq workflow:
"<DESCRIBE YOUR NICHE, e.g., Etsy shop monitoring / Real estate lead scraping / Multi-region Shopify QA / Local SEO agencies>"

Include:
- Domain-specific best practices & red flags
- Which Masq tools/settings to prefer
- Which 3-4 follow-up questions the AI must ALWAYS ask before configuring
- A strict output contract (JSON/CSV/checklist)
- Explicit safety guardrails (no fake URLs, no headless, ask before destructive ops).
```
