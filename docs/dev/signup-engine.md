# Sign-up engine: build spec (internal)

Branch `signup-engine`. Four parts, built in parallel, joined by the wire formats below. Keep every name here
exactly; if a part needs something the spec lacks, add it to this file in the same commit.

## What the person gets

- Flow steps (catalog group `accounts`, label "Accounts"): **Sign up**, **Log in**, **Get email code**,
  **Get 2FA code**, **Check account**, **Close tutorials**.
- Automations → **Accounts** page: every account the engine made, with status, health, password (revealed on click),
  Open, Check, Sign up…, Export CSV, Delete.
- Settings → **AI**: Claude (as today) plus any number of other AI connections (OpenAI, Gemini, Grok, DeepSeek,
  Mistral, Groq, OpenRouter, Ollama, LM Studio, Custom), an AI per job, backup order, Test button, model list.
- Settings → **Sign up**: rescue mode, limits, extra button words, block list, switches.
- Profile editor → **Sign-up details** section.

Rules fixed in code (not options): no temp-mail, no Gmail dot/plus aliases, no generated identities or random
birthdays, one account per site per profile, a Sign up step runs on one profile per run, at most 3 new accounts per
site per 24 h across all profiles, refuses social networks, review/rating sites, email providers, gambling and
referral/bonus sign-ups, stops on phone/SMS, card/payment, ID/selfie.

## 1. Settings (core `profiles.rs` `Settings`, JSON snake_case, all `#[serde(default)]`)

```
ai_connections: Vec<AiConnection>     // other AIs; the built-in Claude stays claude_api_key + ai_model, id "claude"
AiConnection {
  id: String,            // "c_" + 8 random hex; never "claude"
  provider: String,      // openai | gemini | xai | deepseek | mistral | groq | openrouter | ollama | lmstudio | custom
  name: String,          // shown name, default the provider's
  base_url: String,      // e.g. https://api.openai.com/v1 ; custom: whatever the person types
  style: String,         // "openai" | "anthropic"
  key: String,           // may be empty for ollama/lmstudio/custom
  model: String,         // required to use it
  headers: BTreeMap<String,String>,   // extra request headers (custom gateways)
  price_in: f64,         // US$ per 1M input tokens, 0 = unknown
  price_out: f64,        // US$ per 1M output tokens
  json_mode: String,     // "schema" | "object" | "text" | "" (not tested); set by Test
  vision: bool,          // set by Test
  tested_at: String,     // RFC 3339 or ""
}
ai_jobs: AiJobs { signup: String, ask: String, persona: String }   // connection id; "" or "claude" = Claude
ai_backup: Vec<String>   // ids tried in order after the job's own one fails (auth, rate limit, outage)
signup: SignupSettings {
  rescue: String,          // "auto" (default) | "ask" | "off"
  max_rescues: u32,        // per run, default 8
  rescue_budget: f64,      // US$ per run for AI calls, default 0.20, 0 = no limit
  never_send_mail: bool,   // default false: mail text may go to the AI when the rules can't find the code
  google_button: bool,     // default true: use "Continue with Google" when offered
  browse_first: bool,      // default true: a short look round the site first
  mail_wait: u32,          // seconds to wait for a mail, default 300
  extra_words: SignupWords { create: Vec<String>, next: Vec<String>, skip: Vec<String> },
  block_list: Vec<String>, // sites (example.com) never signed up on
  shots_days: u32,         // keep per-screen pictures this many days, default 7
  tidy_mail: bool,         // default true: mark used mails read + archive them
}
```
Validation on save: provider known; style in (openai, anthropic); base_url http(s); a model chosen; header names
token chars; prices ≥ 0; job/backup ids exist (unknown ones dropped); rescue in the three values. Backup merge
(`backup.rs` whole-app restore) keeps our keys when the backup's are empty, as for `claude_api_key`.

## 2. Profile sign-up details (core `ProfileFields.signup`, `#[serde(default)]`)

```
SignupDetails {
  first_name: String, last_name: String,
  birthday: String,        // "YYYY-MM-DD" or ""
  username: String,        // preferred username, "" = made from the name
  mail: String,            // "gmail" (default: the profile's Gmail in its own browser) | "imap"
  address: String,         // the email address; "" = the Google account's (Google check `email`)
  imap_host: String, imap_port: u16 (993), imap_user: String, imap_password: String,
  imap_proxy: bool,        // default true: IMAP goes through the profile's proxy
}
```
The runner may fill empty name fields it read from the Google account (event `details`, below); the core writes
them only into fields that are still empty.

## 3. Database (core `db.rs`, one new migration)

```
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, site TEXT NOT NULL, data TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX accounts_by_profile ON accounts (profile_id);
CREATE INDEX accounts_by_site ON accounts (site, created_at);
CREATE TABLE signup_routes (site TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE used_mails (profile_id TEXT NOT NULL, key TEXT NOT NULL, site TEXT NOT NULL, used_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, key));
```
`accounts.data` JSON:
```
Account {
  id, profile_id, site,            // site = registrable domain, logins::site_key form ("example.com")
  url, email, username,
  status,   // working | created | verified | needs_you | failed | existing | already
  note,     // why it stopped / what it is waiting on (plain words)
  screen,   // the screen kind it stopped on, "" when done
  suggestion, // the AI's last idea when it stopped, ""
  country,  // ISO 3166 alpha-2 of the exit IP used
  trail: [String],                 // screen kinds passed, in order
  health,   // "" | logged_in | logged_out | needs_verification | locked
  checked_at, verified_at,         // RFC 3339 or ""
  has_totp: bool,
  shots: [String],                 // per-screen pictures, paths under the profile's state dir runs/signup/
  created_at, updated_at,
}
```
The password and 2FA secret are never in `accounts`: they go into the profile's **saved logins** (`logins.rs`) for
that site (username = the email, or the username when the site signs in by username), so flows read them as
`logins["example.com"].password` / `.code` and the Logins tab shows them.

Deleting a profile deletes its accounts and used_mails. Back Up Everything and a profile backup carry accounts and
routes (logins already go).

## 4. Runner ⇄ core

### 4.1 Sent with `flow_run` (and `ai_try`) — only when the flow (or a flow it calls) uses one of the step types
`signup login email_code totp_code account_check` (for `ai`, also `ai`):

`msg.ai`:
```
{ "key": <claude key>, "model": <ai_model>,          // as today, for Ask AI on Claude
  "connections": [ {id, provider, name, base_url, style, key, model, headers, price_in, price_out, json_mode, vision}, … ],
                  // "claude" first when its key is set: {id:"claude", provider:"anthropic", name:"Claude",
                  //  base_url:"https://api.anthropic.com", style:"anthropic", key, model: ai_model, json_mode:"schema", vision:true}
  "jobs": {"signup": id, "ask": id, "persona": id},
  "backup": [id, …] }
```
`msg.signup`:
```
{ "settings": SignupSettings,
  "details": SignupDetails + {"google_email": <Google check email or "">},
  "accounts": [Account, …],              // this profile's
  "routes": {site: Route, …},            // all saved routes (cap 500, newest first)
  "site_counts": {site: n, …},           // accounts created per site in the last 24 h, all profiles
  "used_mails": [key, …] }               // this profile's, newest 1000
```

### 4.2 Streamed by the runner (raw lines, NOT flow events, so secrets aren't redacted; never logged by the core)
```
{"event":"signup","profile":pid,"run":run_id,"kind":"account","account":{…Account minus id/created_at…},
 "password": "…" | null, "totp": {"secret","digits","period","algorithm"} | null, "login_name": "…"}
    → upsert by (profile_id, site): new id when none; password/totp (when not null) saved into logins for the site
      BEFORE anything else; emit `accounts-changed {profile}`. Sent before the password is submitted and after
      every screen, so a crash never loses a login.
{"event":"signup","profile":pid,"kind":"route","site":s,"route":Route}          → upsert signup_routes
{"event":"signup","profile":pid,"kind":"mail_used","site":s,"key":k}            → insert or ignore used_mails
{"event":"signup","profile":pid,"kind":"details","first_name","last_name","email"} → fill empty profile fields
{"event":"signup","profile":pid,"run":run_id,"kind":"needs_you","site","screen","reason","suggestion"}
    → `signup-needs-you` notice to the app + Telegram (when notify is on)
```
`Route`: `{"site", "screens":[kind…], "words":{"create":[…],"next":[…]}, "fixes":[{"sig","action"}…],
"closed":[…], "updated_at"}` (opaque JSON to the core; ≤ 64 KB).

### 4.3 Ask-first rescue
The runner pauses the run with reason `"rescue"` and a JSON message
`{"screen","why","suggestion","action"}`. New `flow_ctl` op `"answer"` with `"value": "do" | "self" | "stop"`:
`do` = carry out the suggestion, `self` = the person finishes this screen by hand then presses Resume, `stop` =
stop the sign-up with needs_you. Core rpc `run_answer {run, profile, value}`; UI shows **Do it** / **I'll do it** /
**Stop** on a paused item whose reason is `rescue`; Telegram the same as inline buttons.

### 4.4 Oneshots (runner `oneshot <cmd>`), via core rpc of the same name
- `ai_test {connection}` → `{ok, error, json_mode, vision, models:[…], reply_ms}`
- `ai_models {connection}` → `{models:[…]}`
- `ai_ask {connection_ids?, job, system, prompt, schema?, max_tokens}` with the core adding `ai` (4.1 form) →
  `{value, text, provider, model, cost, name, conn_id}` (used by the persona maker when its job isn't Claude);
  optional `effort` (default low). `connection_ids`, when given, replaces the job's chain.

## 5. Core rpc (new)
```
list_accounts {profile?: id, site?: s}           → [Account + {profile_name}]
delete_account {id}                               → also deletes its used_mails? no; keeps the login (asks in UI)
account_password {id}                             → {username, password, code?}   (from logins; never logged)
export_accounts {path, ids?}                      → CSV: profile, site, email, username, password, status, health,
                                                     country, created, verified (UTF-8, 0600, temp+rename)
signup_start {profile, url, options}              → run id; runs a one-step inline flow {signup step}
account_check_start {id}                          → run id; inline flow {account_check step}
login_start {id}                                  → run id; inline flow {login step}
signup_routes {} / signup_route_delete {site}
run_answer {run, profile, value}
ai_test / ai_models / ai_ask                       (4.4)
```
Guards in `run_start`: a flow (or one it calls) with a `signup` step and more than one profile → refused:
"A Sign up step runs on one profile at a time."

Telegram: `/signup <site-or-url> <profile name>`, `/accounts [profile]`; needs-you message with the AI suggestion
and **Do it / I'll do it / Stop** buttons while the run waits (4.3).

## 6. Runner modules (owner in brackets)
- `llm.py` [llm]: providers, ask/test/models, budget, fallback chain. API in §7.
- `ai_step.py` [llm]: Ask AI uses `llm` when the `ask` job's connection isn't Claude (Claude path unchanged).
- `signup.py`, `signup_words.py`, `screen.py`, `mailbox.py`, `tutorials.py` [engine]; catalog actions; testsite
  pages; tests.

## 7. `llm.py` API (used by the engine)
```python
PRESETS: dict[str, dict]   # provider -> {"name","base_url","style","needs_key","models_hint"}
class AiError(Exception):  kind: str  # auth | rate | network | refused | bad | budget | none | format
@dataclass class Answer:   value: Any; text: str; conn_id: str; name: str; model: str
                           cost: float | None; tokens_in: int; tokens_out: int; ms: int
class Budget:  def __init__(self, limit: float)   # 0 = none
               spent: float; def charge(self, a: Answer) -> None; def left(self) -> float | None
def chain(ai: dict | None, job: str) -> list[dict]   # job's conn, then backups, deduped, usable ones only
async def ask(conns: list[dict], *, system: str, parts: list[dict], schema: dict | None = None,
              max_tokens: int = 2000, effort: str = "low", budget: Budget | None = None,
              log: Callable[[str], None] | None = None) -> Answer
    # parts: {"type":"text","text":…} | {"type":"image","data":<base64 jpeg>}; images dropped for vision False
    # schema: JSON schema of the WHOLE answer object; value = parsed object. Tries next conn on auth/rate/network/
    # 5xx/format; raises AiError("none") when the chain is empty, last error otherwise.
async def test(conn: dict) -> dict ; async def models(conn: dict) -> list[str]
```
Also in `llm.py` (built): `Answer.provider: str = ""` (last field, defaulted); `async ask_one(conn, …, start_mode=None)`
(one connection, no fallbacks); `pick(ai, ids)` (usable conns by id, in order); `connections(ai)`; `label(conn)` →
"OpenAI (gpt-5)"; `scrub(text, conn)` (removes the key, header values and key-like strings); `Budget.add(cost)` and
`Budget.over()`; `async ask_once(cfg)` (the `ai_ask` oneshot). `ask` charges the budget itself, also for failed replies
that were billed (AiError.cost). AiError also has `status`, `cost`, `conn_id`, `name`, `model`. A 400 ("bad") does
not move on to the next connection; out of credit/quota (402, or a 400/403/429 saying so) is kind `auth` and does.
OpenAI style remembers per run in the conn: `json_mode` (when it was ""), `_effort` (False once refused),
`_max_key` (`max_tokens` vs `max_completion_tokens`; provider openai starts with the latter).
Claude prices: the table in `desktop/src/kit/aiFlow.ts` (`costOfReply`). Others: `price_in/out` per 1M, else None.
No SDK needed: plain httpx (Anthropic Messages `POST {base}/v1/messages`, `x-api-key`, `anthropic-version:
2023-06-01`; OpenAI style `POST {base}/chat/completions`, `Authorization: Bearer`). JSON: anthropic →
`output_config.format` json_schema; openai → `response_format` json_schema (strict) → json_object → plain text with
the schema in the prompt, first that works (remember per call in `conn["json_mode"]` when it was "").
Keys never appear in errors or logs.

## 8. Catalog (runner `catalog.json`, group `accounts` "Accounts", after `ai`)
`signup` "Sign up", `login` "Log in", `email_code` "Get email code", `totp_code` "Get 2FA code",
`account_check` "Check account", `tutorials` "Close tutorials". Fields are in catalog.json; the UI is driven by it.
`signup`/`login`/`account_check` have `timeout: false`.
