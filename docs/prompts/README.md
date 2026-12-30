# Masq Prompts & AI Studio / Projects Playbook

> **Language:** English · [Hinglish guide](README.hinglish.md)
>
> **Related docs:** [Full Masq guide](../HOW_TO_USE.md) · [Search Traffic](../SEARCH_TRAFFIC.md) · [Claude.ai Flow JSON kit](../claude-ai/README.md) · [Masq MCP server](../../scripts/masq-mcp/README.md)

A complete, copy-paste library of **system instructions and automation prompts** for **Google AI Studio (Gemini)**, **Claude Projects**, **ChatGPT Projects / Custom GPTs**, **local Ollama / LM Studio models**, **Cursor / Windsurf**, and **Masq MCP** (all **108 tools** + `masq_rpc`, local stdio or remote Cloudflare Tunnel).

---

## Folder Map

| File | What's inside | Best used for |
|---|---|---|
| [AI_STUDIO_AND_PROJECTS.md](AI_STUDIO_AND_PROJECTS.md) | Ready-to-paste **System Instructions** tailored for Google AI Studio, Claude Projects, ChatGPT Projects, local Ollama/LM Studio, and MCP clients | Paste once into your AI project/studio so every chat understands Masq accurately |
| [PROMPTS_BEGINNER.md](PROMPTS_BEGINNER.md) | Level 0–1 prompts: first profiles, proxy checks, simple flows, simple scrapers, first Search Traffic campaign, warm-up start | Day 1 users and quick safe tasks |
| [PROMPTS_INTERMEDIATE.md](PROMPTS_INTERMEDIATE.md) | Level 2 prompts: Local SEO + GSC, impression warmup, paginated scrapers, proxy pools & rotation, schedules, sign-ups, flow debugging | Daily operations and multi-step automations |
| [PROMPTS_ADVANCED.md](PROMPTS_ADVANCED.md) | Level 3–4 prompts: 10+ parallel profiles (`search_leases`), budgets & daily ramp, mobile 4G/5G rotation, Run Plans, webhooks/Telegram, cloud browsers, remote MCP ops | Production pipelines & large-scale automation |
| [PROMPTS_BY_USE_CASE.md](PROMPTS_BY_USE_CASE.md) | Organized playbook by goal: SEO & Search Traffic, E-commerce & Price Tracking, Data Scraping, Gmail & Social Warm-up, QA Testing, Account Ops, Mobile ADB, Clean Up | Jump straight to your exact real-world job |
| [HOW_TO_WRITE_CUSTOM_PROMPTS.md](HOW_TO_WRITE_CUSTOM_PROMPTS.md) | How to write prompts **with your own brain** (6-block framework, fill-in template, before/after examples) **AND** **meta-prompts** to let another AI write/upgrade your prompts | Custom one-off automations not covered by presets |

---

## 3-Minute Setup by AI Platform

### 1. Google AI Studio (Gemini)
1. Open Google AI Studio → create a prompt or app → paste the **Core System Instructions** block from [AI_STUDIO_AND_PROJECTS.md](AI_STUDIO_AND_PROJECTS.md#1-universal-system-instructions-paste-into-ai-studio--claude--chatgpt).
2. Upload [MASQ_FLOW_REFERENCE.md](../claude-ai/MASQ_FLOW_REFERENCE.md) (for raw flow JSON) and/or [SEARCH_TRAFFIC.md](../SEARCH_TRAFFIC.md) (for Search Traffic campaigns).
3. Use a low temperature (`0.1–0.3`) for structured JSON configs; `0.5–0.7` for brainstorming.

### 2. Claude Projects (claude.ai) / Claude Desktop (MCP)
- **Web Projects (no API key):** Paste **Core System Instructions** into **Project Instructions**, upload `MASQ_FLOW_REFERENCE.md` + `SEARCH_TRAFFIC.md`.
- **Claude Desktop / Remote MCP (live control):** Connect `scripts/masq-mcp/server.mjs` (local stdio or Cloudflare Tunnel) and paste the **MCP Operator Instructions** block from [AI_STUDIO_AND_PROJECTS.md](AI_STUDIO_AND_PROJECTS.md#2-mcp-operator-instructions-full-108-tool-control).

### 3. ChatGPT Projects / Custom GPTs
- Paste **Core System Instructions** into **Instructions**, attach `MASQ_FLOW_REFERENCE.md` + `SEARCH_TRAFFIC.md` as Knowledge files, and enable Code Interpreter only if you want it to generate CSV keyword files (`rich-keywords.csv`).

### 4. Local Models (Ollama / LM Studio inside Masq **Settings → AI**)
- Use the **Compact Local Model Instructions** block in [AI_STUDIO_AND_PROJECTS.md](AI_STUDIO_AND_PROJECTS.md#3-compact-instructions-for-local-models-ollama--lm-studio) so smaller 7B–14B models stay within context limits and emit clean JSON.

---

## Golden Rule When Using Any Prompt

Replace every `<ANGLE_BRACKET>` placeholder with your real details (domain, country, proxy type, profile count, schedule). If you don't know a detail yet, tell the AI: **"Ask me follow-up questions first, then configure."**
