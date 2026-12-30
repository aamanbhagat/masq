# Masq Prompts & AI Studio / Projects Guide (Hinglish)

> **Bhasha:** Hinglish · [English version](README.md)
>
> **Baaki guides:** [Poori Masq guide](../HOW_TO_USE.hinglish.md) · [Search Traffic](../SEARCH_TRAFFIC.hinglish.md) · [Claude.ai kit](../claude-ai/README.hinglish.md)

Is folder mein **Google AI Studio (Gemini)**, **Claude Projects**, **ChatGPT Projects**, **local Ollama/LM Studio models**, aur **Masq MCP (108 tools + `masq_rpc`)** ke liye ready-to-paste **system instructions** aur **basic se advanced tak saare prompts** hain.

## Folder mein kya hai

| File | Kya milega | Kab use karein |
|---|---|---|
| [AI_STUDIO_AND_PROJECTS.md](AI_STUDIO_AND_PROJECTS.md) | AI Studio, Claude Projects, ChatGPT, Ollama aur MCP ke liye copy-paste system instructions | Ek baar project/studio settings mein paste kar do |
| [PROMPTS_BEGINNER.md](PROMPTS_BEGINNER.md) | Level 0–1 prompts: profiles, proxy checks, simple flows, simple scraping, pehla Search Traffic test | Day 1 aur simple tasks |
| [PROMPTS_INTERMEDIATE.md](PROMPTS_INTERMEDIATE.md) | Level 2 prompts: Local SEO + GSC, impression warmup, multi-page scraping, schedules, sign-ups, debugging | Daily kaam aur multi-step flows |
| [PROMPTS_ADVANCED.md](PROMPTS_ADVANCED.md) | Level 3–4 prompts: 10+ parallel profiles, budgets/ramp, mobile 4G/5G rotation, Run Plans, cloud browsers, remote MCP | Scale aur production automation |
| [PROMPTS_BY_USE_CASE.md](PROMPTS_BY_USE_CASE.md) | Goal ke hisaab se prompts: SEO, E-commerce, Scraping, Gmail warm-up, QA, Account Ops, Mobile ADB, Clean Up | Seedha apna use-case dhoondho |
| [HOW_TO_WRITE_CUSTOM_PROMPTS.md](HOW_TO_WRITE_CUSTOM_PROMPTS.md) | **Apne dimaag se** custom prompt likhna (6-block formula) + **doosre AI se** perfect prompt banwane wale meta-prompts | Jab koi naya ya custom task banana ho |

## Apna Custom Prompt kaise likhein (Quick 6-Block Formula)

1. **Role & Platform:** *"Act as my Masq automation architect using MCP / flow JSON."*
2. **Goal:** Ek clear line — exact kya achieve karna hai.
3. **Real Context:** Domain, country, proxy type (`pool` / `ip` / `keep`), kitne profiles, domain age.
4. **Constraints & Safety:** `strict_human`, visible browser windows, `daily_click_budget`, `active_hours`, koi fake URL/domain nahi.
5. **Interview Step:** *"Agar koi detail missing ho to pehle 2–4 short questions poocho."*
6. **Exact Output:** *"Save via `masq_save_search_campaign`"* ya *"Return valid JSON + rationale + checklist."*

**Shortcut:** Agar khud prompt nahi likhna chahte, to [HOW_TO_WRITE_CUSTOM_PROMPTS.md](HOW_TO_WRITE_CUSTOM_PROMPTS.md#part-2-use-another-ai-to-write-your-prompt-meta-prompts) mein se Meta-Prompt #1 copy karke ChatGPT/Gemini/Claude mein paste karo — woh aapke raw idea ko perfect prompt mein badal dega!
