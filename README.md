# Masq

> **Language:** English · [Hinglish](README.hinglish.md)

Masq is a desktop app for running many separate browser profiles from one window. Each profile is its own
browser identity, with its own cookies, logins, proxy and fingerprint, so two profiles look like two different
computers to a website. Masq also automates those browsers without code: you build **flows** from more than
110 ready-made actions (or record them), run them in many profiles at once, on a schedule or from your own scripts.

macOS, Windows and Linux · [Install](INSTALL.md) ·
[How to use it (full guide)](docs/HOW_TO_USE.md) · [Guide in Hinglish](docs/HOW_TO_USE.hinglish.md)

![The profiles list](docs/images/02-profiles.png)

---

## Contents

- [What Masq does](#what-masq-does)
- [Platforms and browser engines](#platforms-and-browser-engines)
- [Install](#install)
- [Quick start: your first profile in five minutes](#quick-start-your-first-profile-in-five-minutes)
- [Quick start: your first flow](#quick-start-your-first-flow)
- [Documentation and learning path](#documentation-and-learning-path)
- [Automating Masq from your own code](#automating-masq-from-your-own-code)
- [Where Masq keeps your data](#where-masq-keeps-your-data)
- [What Masq will never do](#what-masq-will-never-do)
- [For developers](#for-developers)
  - [How it is built](#how-it-is-built)
  - [Repository layout](#repository-layout)
  - [Run from source](#run-from-source)
  - [Tests](#tests)
  - [Build installers](#build-installers)
  - [Regenerate the documentation screenshots](#regenerate-the-documentation-screenshots)

---

## What Masq does

### Profiles

- **Create one or many at once.** *Create Several* makes N profiles in one go and can hand each one its own
  proxy from a pasted list. Each new profile gets its own random fingerprint seed, so no two look alike.
- **Keep a long list in order** with coloured groups, tags and notes. Search, filter, sort, and tick many
  profiles to launch, stop, tag, move, change seed, clear data or delete them together.
- **The fingerprint is yours to set.** A seed decides how the browser looks to sites (screen, graphics, fonts
  and more); the same seed always gives the same browser, a new seed a different one. Per profile you can also
  set the screen resolution, the GPU, the time zone and language, human-like input and its pace, start pages,
  restored tabs, third-party cookies, portable cookies and the default search engine.
- **Proxies.** Paste one per profile, **Test Proxy** to see the exit IP and where it is, **New Session** for a new
  IP from rotating providers. With *Match the exit IP* on, the time zone and language follow where the proxy
  exits.
- **A proxy pool** (sidebar → *Proxies*): paste your provider's proxies once; Masq checks each (does it answer,
  exit IP, country, speed), shows which profile uses which, and *Fill From Pool* in *Change Proxy* hands the
  working, unused ones to profiles, by country if you like. A mobile proxy's change-IP link gets a **Change IP**
  button. A profile with a proxy that doesn't answer is not opened, so it never browses from your own IP.
- **Check Profile** opens a hidden copy of the profile and lists what sites see, as pass, warning or fail: the IP
  (the proxy's, not yours), whether the time zone and language fit that IP, WebRTC leaks and DNS leaks, each with
  what to do about it.
- **Saved logins** per profile (the *Logins* tab): site, username, password and 2FA secret, with the live 2FA code
  one click from the clipboard. Flows type them in with `{{ logins["example.com"].password }}` and `.code`, and
  run logs show them as •••. They are stored encrypted; the key is in the macOS Keychain or Windows Credential
  Manager (a file only your account can read on Linux).
- **Back up and restore**: *Back Up…* writes one or more profiles into a single password-locked `.masqbackup`
  file (settings, cookies and sign-ins, history, saved logins, warm-up; caches left out). *Restore from Backup…*
  (beside *New Profile*) makes them again, here or on another computer.
- **Extensions** from the Chrome Web Store by link, downloaded once into a library any profile can switch on, or
  unpacked folders; and a **Data** tab with the profile's folder and the
  values flows have stored for it.
- **Clear data** by kind (history, cookies and site data, cache, passwords and autofill, saved tabs) or reset
  everything, always after a review.

### Keeping profiles lived-in

- **Warm-up** makes a profile a resident of the country its proxy exits in (209 countries): for weeks it reads
  that country's news sites and keeps going back to its favourites, searches in the local language, watches
  music from the local chart and looks round local shops, at the profile's own local hours. A build of 7, 14 or
  21 days is followed by upkeep, a few short sessions a week. A report shows what was built, and the *Warmed* tag
  is given only once enough is there. It never signs in, fills forms, buys, posts or downloads, never clicks
  ads, and stays away from adult and gambling pages.
- **Synchronizer** mirrors what you do in one browser (clicks, typing, scrolling, navigation) into the others,
  live.

### Flows: automation without code

![The flow editor](docs/images/24-flow-editor.png)

- **More than 110 actions** in 17 groups: Browser, Profile and proxy (new fingerprint, change proxy, new Mobilerun proxy, mid-flow), Mouse, Like a person, Keyboard, Wait, Read from page, AI (Ask AI), Accounts (Sign up, Sign up on several sites, Log in, email and 2FA codes), Phone, Variables and
  data, Files, Web requests, Site data, Conditions and loops (If, Switch, Loop, Do one of, Sometimes, Blocks,
  Stop flow), Errors and retries (Retry, Try, Fail), and Custom and debug (sub-flows, JavaScript, Pause for me,
  stop points). Every one is described with all its settings in
  [Part 10 of the guide](docs/HOW_TO_USE.md#part-10-action-reference).
- **Find elements the way people see them**: by text, label, role and name, placeholder, test ID, or CSS and
  XPath when you need them. **Pick** an element in the live browser, **Test** it, add backup ways, or use a
  **picture** (image recognition) when the page has nothing to hold on to.
- **Human-like input.** Pointer moves follow curved paths at human speed, typing has varied key timing and the
  occasional corrected typo, scrolling comes in natural flicks.
- **Variables** (text, number, true/false, list, object, secret), **per-profile data** so each account uses its
  own login, **expressions** in `{{ }}` with 67 functions, inputs and outputs, sub-flows and reusable blocks.
- **Run and debug**: run in many profiles at once with a concurrency limit, follow each one live, step through,
  set stop points, run from a step, skip a step. Every run keeps a log and a screenshot of the moment it failed.
- **Record** a flow by using the browser: the Standard recorder, or the Adaptive recorder that avoids
  per-visit ids so the flow keeps working tomorrow. Passwords you type become secret variables.
- **Schedules**: on chosen days at a time, every N minutes, or once, with a random spread and skip-if-missed;
  every flow's and plan's schedules on one Schedules page.
- **Run Plans**: flows on many profiles in stages, N at a time (whole groups or keep N going), random waits between
  groups and stages, later stages on the profiles that passed or failed.
- **AI flow maker**: describe a task in your own words and Claude, with your own API key (or another AI you choose,
  even one on your own computer through Ollama), looks at the real page, builds the flow, tries it and fixes what
  fails. It also changes, explains and repairs flows you made, makes sub-flows, and finds out why a run failed (**Fix
  with AI**). Nothing is saved until you press Save. The **Ask AI** step asks an AI a question while a flow runs.
- **Flows from claude.ai**: no API key? Set up a claude.ai project with the ready instructions and the full action
  reference, and Claude writes flows there that you import into Masq ([docs/claude-ai](docs/claude-ai/README.md)).
- **Claude Desktop MCP server**: connect Claude Desktop (free plan, no API key) directly to Masq's local Automation
  API to build, validate, run, debug, and save flows in real time ([scripts/masq-mcp](scripts/masq-mcp/README.md)).

![Recording a flow](docs/images/31-recording.png)

### Scrapers

Point a scraper at one or many pages (with ranges like `page-{1-5}.html`), let **Find Items** detect the
repeating cards and fields, preview, and save as CSV, Excel, JSON, JSONL, XML, HTML, Markdown or SQLite.
Scrapers can press *Next* or *Load more*, scroll as more loads, open each item's own page, follow links
across the site, keep to `robots.txt`, share the pages out between profiles and run on a schedule. The
**Scraper** action does the same inside a flow, and can also pull one value (such as a one-time code from an
email) into a variable.

![A scraper](docs/images/41-scrapers.png)

### Telegram

Run Masq from Telegram with your own bot: open and close profiles, get a screenshot of what a browser shows,
change or delete profiles, and run, change, schedule or delete flows. Only the Telegram accounts you link can use
it, and Masq tells you when runs end. Set it up in **Settings → Telegram** ([guide](docs/HOW_TO_USE.md#66-telegram)).

### Automation API

A local HTTP API (off by default) lets your own scripts list, start and stop profiles, get a DevTools
endpoint for Playwright or Puppeteer, and run saved flows with your own values. See
[below](#automating-masq-from-your-own-code).

---

## Platforms and browser engines

Masq runs on **macOS** (Apple silicon or Intel), **Windows 10/11** (64-bit) and **Linux** (64-bit, x86_64).

| Browser engine | macOS | Windows x64 | Linux x64 | Needs a license key | Notes |
|---|:-:|:-:|:-:|:-:|---|
| CloakBrowser | yes | yes | yes | yes | Chromium based |
| Clearcote | yes | yes | yes | yes | Chromium based |
| AliasMode Chromium | yes | yes | yes | no | Free; can be recorded and mirrored |
| AliasMode Firefox | yes | yes | yes | no | Free; can be recorded and mirrored; cannot be reached over CDP |

The free AliasMode engines work as soon as Masq is installed. CloakBrowser and Clearcote need a key in
**Settings → Licenses**; each open profile on those engines uses one key. Masq downloads each engine it can use
on first start and after you save a new key (300 MB to 1 GB). A profile shows sites the system it runs on: on
Windows it looks like a Windows PC.

---

## Install

Ready-made installers: a `.dmg` for macOS, an `.exe`/`.msi` for Windows, and an AppImage, `.deb` or `.rpm` for
Linux. The installers are not code-signed yet, so macOS asks you to click **Open Anyway** in System Settings →
Privacy & Security, and Windows SmartScreen asks for **More info → Run anyway**.

Step-by-step instructions for every system, including the Linux packages browsers need and the Ubuntu 23.10+
AppArmor fix, are in **[INSTALL.md](INSTALL.md)**.

---

## Quick start: your first profile in five minutes

1. **Start Masq.** The first time, it downloads the free browsers. If you have a license key, paste it in
   **Settings → Licenses** and click **Save**; Masq then downloads CloakBrowser and Clearcote too.
2. **New Profile** (⌘N, or Ctrl+N on Windows and Linux) makes one and opens it. Give it a name, pick an engine (AliasMode Chromium is
   fine to start with) and click **Save Changes**.
3. Optional: go to the **Network** tab, paste a proxy such as
   `http://user:pass@1.2.3.4:8000`, click **Test Proxy**, then **Save Changes**. Nothing in Masq saves by
   itself; each page has its own **Save** and **Revert**.
4. Click **Launch** (⇧⌘L). A real browser window opens with that profile's identity. Close it or click
   **Stop** when you are done; cookies and logins stay for next time.

Want twenty? **New Profile ▾ → Create Several…**, choose the count and a name pattern.

## Quick start: your first flow

1. **Flows → New Flow** (⇧⌘N).
2. From the action palette add **Go to** with *Address* `https://example.com`.
3. Add **Get address or title**, *Read* Title, *Save into variable* `title`.
4. Add **Log message** with `The page is called {{ title }}`.
5. **Save Changes** (⌘S), then **Run** (⌘R), tick a profile and click **Run**.

Green ticks appear on the steps and the log shows *The page is called Example Domain*. This is Lesson 1 of the
guide; Lessons 2 to 9 build up to a 137-step automation.

---

## Documentation and learning path

The full guide explains every screen and every feature with annotated screenshots: numbered orange marks and
arrows on the picture, and a numbered list under it saying what each part is, how to use it and what happens.

| Document | What is in it |
|---|---|
| [docs/HOW_TO_USE.md](docs/HOW_TO_USE.md) | The complete guide in English |
| [docs/HOW_TO_USE.hinglish.md](docs/HOW_TO_USE.hinglish.md) | The same guide in Hinglish |
| [docs/SIGNUPS.md](docs/SIGNUPS.md) · [Hinglish](docs/SIGNUPS.hinglish.md) | Signing a profile up on a site with its own email, the AI helper, the Accounts page and steps |
| [docs/SEARCH_TRAFFIC.md](docs/SEARCH_TRAFFIC.md) · [Hinglish](docs/SEARCH_TRAFFIC.hinglish.md) | Search Traffic automation: simple-to-advanced guide, worked examples, presets, defaults, SQLite ledger/RPCs, analytics, stealth and troubleshooting |
| [docs/GMAIL_ACCOUNTS.md](docs/GMAIL_ACCOUNTS.md) · [Hinglish](docs/GMAIL_ACCOUNTS.hinglish.md) | Keeping Gmail accounts healthy, and Masq's Gmail tools |
| [docs/ANDROID_ADB.md](docs/ANDROID_ADB.md) · [Hinglish](docs/ANDROID_ADB.hinglish.md) | ADB from A to Z: your own Android phone as a mobile proxy |
| [docs/claude-ai](docs/claude-ai/README.md) · [Hinglish](docs/claude-ai/README.hinglish.md) | Writing flows in claude.ai: project instructions, the full action reference, demo prompts |
| [docs/prompts](docs/prompts/README.md) · [Hinglish](docs/prompts/README.hinglish.md) | Prompts & system instructions for Google AI Studio, Claude/ChatGPT Projects, local models & MCP (basic to advanced, use-case cookbook, and how to write custom prompts) |
| [INSTALL.md](INSTALL.md) | Installing and building on each system |
| [docs/CODESPACES.md](docs/CODESPACES.md) | Running Masq on Linux (Web Mode & GitHub Codespaces + live noVNC) and automated Windows 11 VM (`dockur/windows`) |

The guide in 15 parts:

| Part | Topic |
|---|---|
| 1-2 | Getting started, a tour of the window, creating and managing profiles, the proxy pool and Mobilerun proxies, backups, cloud phones |
| 3 | Every profile tab: Identity, Network, Hardware, Behavior, Compatibility, Extensions, Warm-up, Logins, Data |
| 4-6 | Warm-up (social accounts, Gmail, new exit IPs), the Synchronizer, Settings (licenses, browsers, the API, backup) |
| 7 | Flows: the editor, steps, timing and errors, conditions, running and debugging, stop points, recording, variables, per-profile data, schedules, run history, pictures, blocks, the Scraper action |
| 8 | Scrapers |
| 9 | Nine lessons from beginner to expert |
| 10 | Action reference: every action with every setting, its options and default, and an example |
| 11 | Expressions: values, operators and every function |
| 12 | Keyboard shortcuts |
| 13 | Troubleshooting and FAQ |
| 14 | Cloud Browsers: hosted browsers, take control, cloud logins, agent runs, flows on them |
| 15 | Clean Up: delete what Masq doesn't use |

The lessons go in four levels:

| Level | Lessons | You will be able to |
|---|---|---|
| 1. Beginner | 1, 2 | Open pages, find elements, type, click, read text, take screenshots, record a flow |
| 2. Intermediate | 3, 4, 5 | Use variables, per-profile data, secrets, lists, loops, files, and every mouse and keyboard action |
| 3. Advanced | 6, 7, 8 | Build flows that wait right, retry and recover; reuse steps; store data; call web APIs; run from schedules and scripts; scrape |
| 4. Expert | 9 | Combine almost every action into one long, robust, multi-profile automation |

---

## Automating Masq from your own code

Turn it on in **Settings → Automation API**. It listens only on `127.0.0.1` (port 35100 by default) and every
request needs the token shown there.

| Request | What it does |
|---|---|
| `GET /v1/profiles` | Lists profiles |
| `GET /v1/profiles/{id}` | One profile, with all its settings |
| `POST /v1/profiles` | Makes a profile. Body: any settings (`name`, `proxy`, `engine`, `group_id`, `tags`, `notes`, …); the rest are the defaults and a new random seed. Answers `201` with the profile |
| `PATCH /v1/profiles/{id}` | Changes only the settings in the body. An open browser uses them from its next launch |
| `DELETE /v1/profiles/{id}` | Closes it if open; its browser data goes to the Trash (Recycle Bin) |
| `POST /v1/profiles/{id}/start` | Launches it; the answer has `cdp_ws` for Playwright or Puppeteer (AliasMode Firefox has none) |
| `POST /v1/profiles/{id}/stop` | Closes it |
| `POST /v1/profiles/{id}/check` | Runs Check Profile in a hidden throwaway copy and returns its leak/IP/DNS report |
| `GET /v1/proxies` | Lists the proxy pool with each entry's last check and `used_by` profiles |
| `GET /v1/flows` | Lists flows |
| `POST /v1/flows` | Creates a flow (secret defaults stripped in the response) |
| `GET /v1/flows/{id}` | One saved flow, without secret defaults |
| `PUT /v1/flows/{id}` | Replaces an existing saved flow |
| `DELETE /v1/flows/{id}` | Deletes a saved flow (refuses if running) |
| `POST /v1/flows/check` | Checks a flow JSON for problems before saving or running |
| `POST /v1/flows/{id}/run` | Runs a saved flow. Body: `profile_ids`, `vars`, `rows` (values per profile), `concurrency`, `keep_open`. Answers `{"run_id": "..."}` |
| `GET /v1/runs` | Lists recent runs (optional `?flow_id=<id>`) |
| `POST /v1/runs` | Starts a run for a saved `flow_id` or an inline draft `flow` object |
| `GET /v1/runs/{id}` | A run's state for each profile, with the flow's outputs |
| `POST /v1/runs/{id}/stop` | Stops a run |
| `POST /v1/runs/{id}/retry-failed` | Re-runs only the failed profiles/phones/cloud browsers from a finished run with the same inputs |
| `GET /v1/flows/{id}/versions` | Lists up to 20 previous saved versions of a flow |
| `POST /v1/flows/{id}/versions/{version_id}/restore` | Restores a saved version (saves the current version first) |
| `GET /v1/flows/trash` | Lists deleted flows in Trash |
| `POST /v1/flows/trash/{id}/restore` | Restores a deleted flow from Trash (schedules come back disabled) |
| `DELETE /v1/flows/trash/{id}` | Permanently deletes a flow from Trash |
| `GET /v1/traffic` | Reads cumulative network bytes and blocked image/video counts per profile |
| `GET /v1/schedules` | Lists saved schedules, next-due first |
| `POST /v1/schedules` | Creates a schedule for a `flow_id` or `plan_id`. Answers `201` with the saved schedule |
| `GET /v1/schedules/{id}` | One saved schedule |
| `PUT /v1/schedules/{id}` | Replaces a saved schedule (keeps `last_run`) |
| `PATCH /v1/schedules/{id}` | Changes only the schedule settings in the body (e.g. `{"enabled": false}`) |
| `DELETE /v1/schedules/{id}` | Deletes a saved schedule |
| `GET /v1/warmups` | Lists warm-up plans and their status/progress reports |
| `GET /v1/warmups/{profile_id}` | Reads one profile's warm-up status and progress report |

```sh
TOKEN=...   # from Settings → Automation API
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:35100/v1/profiles
curl -X POST -H "Authorization: Bearer $TOKEN" -d '{"name": "Shop 4", "proxy": "socks5://user:pass@host:1080"}' \
     http://127.0.0.1:35100/v1/profiles
curl -X PATCH -H "Authorization: Bearer $TOKEN" -d '{"notes": "moved to the EU proxy"}' \
     http://127.0.0.1:35100/v1/profiles/<id>
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"profile_ids": ["<id>"], "vars": {"limit": 40}, "concurrency": 2}' \
     http://127.0.0.1:35100/v1/flows/<flow id>/run
```

```python
# Drive a started profile with Playwright
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(cdp_ws)   # cdp_ws from /start
    page = browser.contexts[0].pages[0]
    page.goto("https://example.com")
```

---

## Where Masq keeps your data

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/Masq` |
| Windows | `%LOCALAPPDATA%\Masq` |
| Linux | `~/.local/share/Masq` |

Profiles, flows, runs and settings live in a database there, and each profile has its own browser folder
(shown on its **Data** tab). Saved logins are in the database too, encrypted; their key is not in the folder
(macOS Keychain, Windows Credential Manager; `logins.key` beside the database on Linux), so a copy of the folder
alone doesn't reveal them. To move profiles to another computer, use *Back Up…* and *Restore from Backup…*.
Only one Masq can use a data folder at a time. On macOS this is the same folder the
earlier Swift version used, so everything carries over.

---

## What Masq will never do

On purpose, Masq solves a captcha only where you ask: in a flow (a **Solve captcha** step, or the flow setting
*When a bot check shows: Try to solve it*), or in profiles you open yourself with *Solve captchas while I browse*
on (Settings → Captcha): reCAPTCHA v2 and Cloudflare Turnstile (first for free in the profile's own browser,
then with your own captcha service if you set one up), and hCaptcha (only through your own configured captcha
service). Every other bot check, and every
captcha in warm-up, Browse and scrapers, pauses the run and tells you; solve it yourself and click **Resume**
(a flow can be told not to pause: *When a bot check shows: Ignore it*). It never clicks ads. Warm-up and *Browse like a person* never sign in,
fill forms, buy, post or download. Automate only accounts and sites you are allowed to.

---

## For developers

### How it is built

```text
┌──────────────────────────────┐   JSON lines    ┌──────────────────────┐  JSON lines   ┌───────────────────────┐
│ desktop/  Tauri v2 window    │ ─ stdin/stdout ─│ core/  masq-core     │ ─ stdin/out ─ │ runner/  Python        │
│ React + TypeScript UI        │                 │ Rust: profiles, keys,│  one per open │ drives the browsers:   │
│ (desktop/src)                │                 │ SQLite, runs, sched- │  profile      │ engines, flow actions, │
└──────────────────────────────┘                 │ ules, local HTTP API │               │ recorder, sync, scrape │
                                                 └──────────────────────┘               └───────────────────────┘
```

- **desktop/** is the window: a Tauri v2 shell (`desktop/src-tauri`) around a React UI (`desktop/src`). It starts
  the core as a child process and talks to it in JSON lines. `desktop/src/mock.ts` is an in-browser stand-in
  for the core, so the UI runs in a plain browser for development and screenshots.
- **core/** (`masq-core`, Rust) owns the data (SQLite through rusqlite), license-key leases, profile launch and
  stop, flow runs and schedules, warm-up, and the local HTTP API. It spawns and supervises one Python runner
  per open profile.
- **runner/** (Python) launches the engines (`engines.py`, `clearcote_engine.py`) and does the work in the
  browser: flow actions (`flow.py`, `actions.py`, `catalog.json` lists every action and setting), human-like
  input (`hands.py`, `humanize_spec.json`), recording (`record.py`, `adaptive.py`), sync (`sync.py`), warm-up
  and browsing (`warmup.py`, `browse.py`), pictures (`picture.py`) and scraping (`scrape.py`, `extract.py`).

### Repository layout

| Path | What it is |
|---|---|
| `desktop/` | The app's window and UI (Tauri v2, React, TypeScript) |
| `core/` | `masq-core`, the Rust core |
| `runner/` | The Python runner, with its tests (`test_*.py`) and a local test site (`testsite.py`) |
| `scripts/build-desktop.sh` | Builds the runner bundle, the core, the app and its installer |
| `scripts/build-sidecar.sh` | Bundles the runner (`--deps` only installs its packages) |
| `scripts/docs-shots.py` | Regenerates the screenshots in `docs/images` |
| `scripts/claude-ai/` | `make-reference.ts` remakes `docs/claude-ai/MASQ_FLOW_REFERENCE.md` from the action catalogue; `check.ts` checks a flow written outside Masq |
| `scripts/masq-mcp/` | Local zero-dependency MCP server connecting Claude Desktop to Masq's Automation API for real-time flow building and debugging |
| `docs/` | The user guide in English and Hinglish, and its images |
| `.github/workflows/` | CI checks and cross-platform release builds |

### Run from source

You need Rust (stable), Node.js 22 and Python 3.10+ (3.12 recommended); see [INSTALL.md](INSTALL.md#what-you-need)
for each system's extras. Build once with `scripts/build-desktop.sh` (Tauri looks for the bundled core and
runner even in dev mode), then:

```sh
(cd core && cargo build)
cd desktop && npm install && npx tauri dev
```

In dev mode the window uses `core/target/debug/masq-core` and runs `runner/runner.py` with your Python, so
changes to either show without a new installer.

For UI work only, `cd desktop && npm run dev` serves the UI in a browser against the mock core.

### Tests

```sh
cd desktop && npx tsc --noEmit && npm test     # UI type check and unit tests
cd core && cargo test                           # Rust core
cd runner && python3 -m pytest -q               # Python runner
```

### Build installers

```sh
scripts/build-desktop.sh
```

Each system builds only its own installer (`.dmg`, `.exe`/`.msi`, or AppImage/`.deb`/`.rpm`; paths in
[INSTALL.md](INSTALL.md#build)). The **release** workflow builds all three on GitHub; pushing a tag such as
`v1.2.3` attaches them to a draft release.

### Regenerate the documentation screenshots

The guide's images come from the mock UI, drawn screen by screen (`#screen=<name>`) and marked with numbered
boxes and arrows by `scripts/docs-shots.py`. The same images serve both languages; each guide's text explains
the numbers.

```sh
cd desktop && npm run dev -- --port 5183 --strictPort &       # the mock UI
pip install playwright && playwright install chromium          # once
python3 scripts/docs-shots.py                                  # all images
python3 scripts/docs-shots.py 24-flow-editor 31-recording     # or only some
```

Set `MASQ_SHOTS_CHROME` to use a particular Chromium binary. With Pillow installed the PNGs are shrunk to 256
colours. When a screen changes, update its marks in the script's shot table and the numbered list in both
guides.
