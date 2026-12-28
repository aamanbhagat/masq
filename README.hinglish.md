# Masq

> **Bhasha:** Hinglish · [English](README.md)

Masq ek desktop app hai jisse aap ek hi window se bahut saare alag browser profiles chala sakte ho. Har profile
ek alag browser identity hai: apni cookies, logins, proxy aur fingerprint ke saath, isliye website ko do profiles
do alag computers jaise dikhte hain. Masq in browsers ko bina code ke automate bhi karta hai: aap 110 se zyada
ready-made actions se **flows** banate ho (ya record karte ho), aur unhe ek saath kai profiles mein, schedule par ya apne
scripts se chalate ho.

macOS, Windows aur Linux · [Install](INSTALL.md) ·
[Kaise use karein (poori guide)](docs/HOW_TO_USE.hinglish.md) · [English guide](docs/HOW_TO_USE.md)

App ke buttons aur settings ke naam English mein hi likhe hain (**New Profile**, **Save Changes**), kyunki app
mein wahi dikhte hain.

![Profiles ki list](docs/images/02-profiles.png)

---

## Contents

- [Masq kya karta hai](#masq-kya-karta-hai)
- [Platforms aur browser engines](#platforms-aur-browser-engines)
- [Install](#install)
- [Quick start: paanch minute mein pehla profile](#quick-start-paanch-minute-mein-pehla-profile)
- [Quick start: pehla flow](#quick-start-pehla-flow)
- [Documentation aur seekhne ka raasta](#documentation-aur-seekhne-ka-raasta)
- [Apne code se Masq chalana](#apne-code-se-masq-chalana)
- [Masq aapka data kahan rakhta hai](#masq-aapka-data-kahan-rakhta-hai)
- [Masq ye kabhi nahi karega](#masq-ye-kabhi-nahi-karega)
- [Developers ke liye](#developers-ke-liye)
  - [Ye kaise bana hai](#ye-kaise-bana-hai)
  - [Repository ka layout](#repository-ka-layout)
  - [Source se chalana](#source-se-chalana)
  - [Tests](#tests)
  - [Installers banana](#installers-banana)
  - [Documentation ke screenshots dobara banana](#documentation-ke-screenshots-dobara-banana)

---

## Masq kya karta hai

### Profiles

- **Ek ya bahut saare ek saath banao.** *Create Several* ek baar mein N profiles banata hai aur paste ki hui list
  se har ek ko apna proxy de sakta hai. Har naye profile ko apna random fingerprint seed milta hai, isliye koi do
  ek jaise nahi dikhte.
- **Lambi list ko sambhalo** coloured groups, tags aur notes se. Search, filter, sort karo, aur kai profiles tick
  karke ek saath launch, stop, tag, move, seed change, data clear ya delete karo.
- **Fingerprint aapke haath mein.** Seed decide karta hai ki browser sites ko kaisa dikhe (screen, graphics,
  fonts aur bahut kuch); same seed hamesha same browser deta hai, naya seed alag browser. Har profile mein aap
  screen resolution, GPU, time zone aur language, human-like input aur uski pace, start pages, restore hone wale
  tabs, third-party cookies, portable cookies aur default search engine bhi set kar sakte ho.
- **Proxies.** Har profile mein ek paste karo, **Test Proxy** se exit IP aur location dekho, rotating providers
  ke liye **New Session** se naya IP lo. *Match the exit IP* on ho to time zone aur language wahi ho jaate hain
  jahan proxy exit karta hai.
- **Proxy pool** (sidebar → *Proxies*): provider ke proxies ek baar paste karo; Masq har ek check karta hai (jawab
  deta hai ya nahi, exit IP, country, speed), dikhata hai kaunsa profile kaunsa use kar raha hai, aur *Change
  Proxy* mein *Fill From Pool* chalte hue, khaali proxies profiles ko de deta hai, chaaho to country se. Mobile
  proxy ke change-IP link ke liye **Change IP** button milta hai. Jis profile ka proxy jawab nahi deta woh khulta hi
  nahi, taaki kabhi aapki apni IP se browse na ho.
- **Check Profile** profile ki ek chhupi copy kholta hai aur batata hai sites ko kya dikhta hai, pass, warning ya
  fail mein: IP (proxy ki, aapki nahi), time zone aur language us IP se match karte hain ya nahi, WebRTC leak aur
  DNS leak, har ek ke saath kya karna hai.
- **Saved logins** har profile ke (*Logins* tab): site, username, password aur 2FA secret, live 2FA code ek click
  mein clipboard par. Flows inhe `{{ logins["example.com"].password }}` aur `.code` se type karte hain, aur run
  logs mein ye ••• dikhte hain. Encrypted store hote hain; key macOS Keychain ya Windows Credential Manager mein
  rehti hai (Linux par ek file jo sirf aapka account padh sakta hai).
- **Back up aur restore**: *Back Up…* ek ya zyada profiles ko ek password-locked `.masqbackup` file mein likhta
  hai (settings, cookies aur sign-ins, history, saved logins, warm-up; cache nahi). *Restore from Backup…* (*New
  Profile* ke bagal mein) unhe dobara bana deta hai, isi computer par ya kisi doosre par.
- **Extensions** Chrome Web Store link se, ek baar library me download, phir kisi bhi profile me on; ya unpacked
  folders; aur ek **Data** tab jisme profile ka folder aur
  flows ki us profile ke liye store ki values hain.
- **Clear data** kism ke hisaab se (history, cookies aur site data, cache, passwords aur autofill, saved tabs) ya
  sab kuch reset, hamesha review ke baad.

### Profiles ko "jiya hua" rakhna

- **Warm-up** profile ko us desh ka rehne wala bana deta hai jahan uska proxy nikalta hai (209 desh): hafton tak
  woh us desh ki news sites padhta hai aur apni pasandida sites par wapas jaata hai, local bhasha mein search
  karta hai, local chart ka music dekhta hai aur local shops mein ghoomta hai, profile ke apne local time par.
  7, 14 ya 21 din ke build ke baad upkeep chalta hai, hafte mein kuch chhote sessions. Ek report dikhati hai ki
  kya bana, aur *Warmed* tag tabhi milta hai jab kaafi kuch ban chuka ho. Ye kabhi sign in, form bharna,
  kharidna, post ya download nahi karta, ads kabhi click nahi karta, aur adult aur gambling pages se door rehta
  hai.
- **Synchronizer** ek browser mein jo aap karte ho (click, typing, scroll, navigation) use baaki browsers mein
  live copy karta hai.

### Flows: bina code ke automation

![Flow editor](docs/images/24-flow-editor.png)

- **110 se zyada actions**, 17 groups mein: Browser, Profile and proxy (flow ke beech naya fingerprint, proxy badlo, naya Mobilerun proxy), Mouse, Like a person, Keyboard, Wait, Read from page, AI (Ask AI), Accounts (Sign up, kai sites par Sign up, Log in, email aur 2FA codes), Phone, Variables and
  data, Files, Web requests, Site data, Conditions and loops (If, Switch, Loop, Do one of, Sometimes, Blocks,
  Stop flow), Errors and retries (Retry, Try, Fail), aur Custom and debug (sub-flows, JavaScript, Pause for me,
  stop points). Har ek ki saari settings [guide ke Part 10](docs/HOW_TO_USE.hinglish.md#part-10-action-reference)
  mein samjhayi gayi hain.
- **Elements waise dhoondho jaise log dekhte hain**: text, label, role and name, placeholder, test ID se, ya
  zaroorat ho to CSS aur XPath se. Live browser mein element **Pick** karo, **Test** karo, backup ways jodo, ya
  jab page par pakadne ko kuch na ho to **picture** (image recognition) use karo.
- **Human-like input.** Pointer insaan ki speed par mude hue raaston par chalta hai, typing mein alag alag key
  timing aur kabhi kabhi theek ki gayi typo hoti hai, scrolling natural flicks mein hoti hai.
- **Variables** (text, number, true/false, list, object, secret), **har profile ka data** taaki har account apna
  login use kare, `{{ }}` mein 67 functions wale **expressions**, inputs aur outputs, sub-flows aur reusable
  blocks.
- **Chalao aur debug karo**: concurrency limit ke saath ek saath kai profiles mein chalao, har ek ko live follow
  karo, step through karo, stop points lagao, kisi step se chalao, step skip karo. Har run ka log aur fail hone
  ke pal ka screenshot rehta hai.
- Browser use karke flow **Record** karo: Standard recorder, ya Adaptive recorder jo har visit pe badalne wali ids
  se bachta hai taaki flow kal bhi chale. Aap jo password type karte ho woh secret variable ban jaata hai.
- **Schedules**: chune hue dinon par ek time, har N minute, ya ek baar, random spread aur miss hua to skip ke saath;
  har flow aur plan ke schedules ek Schedules page par.
- **Run Plans**: bahut saare profiles par flows stages mein, ek baar mein N (poora group ya N chalte raho), groups
  aur stages ke beech random wait, aage ke stages pass ya fail hue profiles par.
- **AI flow maker**: kaam apne shabdon mein batao aur Claude, aapki apni API key se, asli page dekhta hai, flow
  banata hai, try karta hai aur jo fail ho use theek karta hai. Aapke banaye flows ko badalta, samjhata aur repair
  bhi karta hai, sub-flows banata hai, aur run kyun fail hua pata lagata hai (**Fix with AI**). Save dabane tak kuch
  save nahi hota. **Ask AI** step flow chalte waqt Claude se sawaal poochta hai.
- **claude.ai se flows**: API key nahi hai? Taiyaar instructions aur poore action reference ke saath ek claude.ai
  project banao; Claude wahan flows likhta hai jo aap Masq mein import karte ho ([docs/claude-ai](docs/claude-ai/README.hinglish.md)).
- **Claude Desktop MCP server**: Claude Desktop (free plan, bina API key) ko seedhe Masq ke local Automation API se
  jodo taaki woh real time mein flows bana sake, check kare, chalaye, debug kare aur save kare ([scripts/masq-mcp](scripts/masq-mcp/README.md)).

![Flow record karna](docs/images/31-recording.png)

### Scrapers

Scraper ko ek ya bahut saare pages do (`page-{1-5}.html` jaise ranges ke saath), **Find Items** ko repeat hone
wale cards aur fields dhoondhne do, preview karo, aur CSV, Excel, JSON, JSONL, XML, HTML, Markdown ya SQLite mein
save karo. Scrapers *Next* ya *Load more* daba sakte hain, aur load hote hue scroll kar sakte hain, har item ka
apna page khol sakte hain, site ke links follow kar sakte hain, `robots.txt` maante hain, pages profiles mein
baant sakte hain aur schedule par chal sakte hain. **Scraper** action yahi sab flow ke andar karta hai, aur ek
value (jaise email mein aaya one-time code) variable mein bhi nikaal sakta hai.

![Ek scraper](docs/images/41-scrapers.png)

### Telegram

Apne bot se Telegram par Masq chalao: profiles kholo aur band karo, browser mein kya dikh raha hai uska screenshot
lo, profiles badlo ya delete karo, aur flows chalao, badlo, schedule karo ya delete karo. Sirf aapke link kiye
Telegram accounts ise use kar sakte hain, aur run khatam hone par Masq batata hai. **Settings → Telegram** mein set
karo ([guide](docs/HOW_TO_USE.hinglish.md#66-telegram)).

### Automation API

Ek local HTTP API (default off) se aapke apne scripts profiles list, start aur stop kar sakte hain, Playwright
ya Puppeteer ke liye DevTools endpoint le sakte hain, aur saved flows apni values ke saath chala sakte hain.
[Neeche](#apne-code-se-masq-chalana) dekho.

---

## Platforms aur browser engines

Masq **macOS** (Apple silicon ya Intel), **Windows 10/11** (64-bit) aur **Linux** (64-bit, x86_64) par chalta hai.

| Browser engine | macOS | Windows x64 | Linux x64 | License key chahiye | Notes |
|---|:-:|:-:|:-:|:-:|---|
| CloakBrowser | haan | haan | haan | haan | Chromium par based |
| Clearcote | haan | haan | haan | haan | Chromium par based |
| AliasMode Chromium | haan | haan | haan | nahi | Free; record aur mirror ho sakta hai |
| AliasMode Firefox | haan | haan | haan | nahi | Free; record aur mirror ho sakta hai; CDP se connect nahi ho sakta |

Free AliasMode engines Masq install hote hi chal jaate hain. CloakBrowser aur Clearcote ko **Settings →
Licenses** mein key chahiye; in engines ka har khula profile ek key leta hai. Masq har usable engine pehli baar
start par aur nayi key save karne ke baad download karta hai (300 MB se 1 GB). Profile sites ko wahi system
dikhata hai jis par woh chal raha hai: Windows par woh Windows PC jaisa dikhta hai.

---

## Install

Ready-made installers: macOS ke liye `.dmg`, Windows ke liye `.exe`/`.msi`, aur Linux ke liye AppImage, `.deb` ya
`.rpm`. Installers abhi code-signed nahi hain, isliye macOS par System Settings → Privacy & Security mein **Open
Anyway** dabana padta hai, aur Windows SmartScreen par **More info → Run anyway**.

Har system ke step-by-step instructions, Linux par browsers ke liye zaroori packages aur Ubuntu 23.10+ ka AppArmor
fix, **[INSTALL.md](INSTALL.md)** mein hain (English mein).

---

## Quick start: paanch minute mein pehla profile

1. **Masq kholo.** Pehli baar ye free browsers download karta hai. License key hai to **Settings → Licenses** mein
   paste karke **Save** dabao; phir Masq CloakBrowser aur Clearcote bhi download karta hai.
2. **New Profile** (⌘N, Windows aur Linux par Ctrl+N) ek profile banakar khol deta hai. Naam do, engine chuno
   (shuru mein AliasMode Chromium theek hai) aur **Save Changes** dabao.
3. Chaho to: **Network** tab par jao, `http://user:pass@1.2.3.4:8000` jaisa proxy paste karo,
   **Test Proxy** dabao, phir **Save Changes**. Masq mein kuch bhi apne aap save nahi hota; har page ka apna
   **Save** aur **Revert** hai.
4. **Launch** (⇧⌘L) dabao. Us profile ki identity ke saath ek asli browser window khulti hai. Kaam ho jaye to
   band karo ya **Stop** dabao; cookies aur logins agli baar ke liye bache rehte hain.

Bees chahiye? **New Profile ▾ → Create Several…**, ginti aur naam ka pattern chuno.

## Quick start: pehla flow

1. **Flows → New Flow** (⇧⌘N).
2. Action palette se **Go to** jodo, *Address* `https://example.com`.
3. **Get address or title** jodo, *Read* Title, *Save into variable* `title`.
4. **Log message** jodo: `The page is called {{ title }}`.
5. **Save Changes** (⌘S), phir **Run** (⌘R), ek profile tick karo aur **Run** dabao.

Steps par hare ticks aate hain aur log mein *The page is called Example Domain* dikhta hai. Ye guide ka Lesson 1
hai; Lesson 2 se 9 dheere dheere 137 steps wale automation tak le jaate hain.

---

## Documentation aur seekhne ka raasta

Poori guide har screen aur har feature ko annotated screenshots ke saath samjhati hai: picture par number wale
orange marks aur arrows, aur uske neeche numbered list jo batati hai har hissa kya hai, kaise use karna hai aur
kya hota hai.

| Document | Usme kya hai |
|---|---|
| [docs/HOW_TO_USE.hinglish.md](docs/HOW_TO_USE.hinglish.md) | Poori guide Hinglish mein |
| [docs/GMAIL_ACCOUNTS.hinglish.md](docs/GMAIL_ACCOUNTS.hinglish.md) | Gmail accounts ko healthy kaise rakhein, aur Masq ke Gmail tools |
| [docs/ANDROID_ADB.hinglish.md](docs/ANDROID_ADB.hinglish.md) | ADB A se Z tak: apna Android phone mobile proxy ki tarah |
| [docs/claude-ai](docs/claude-ai/README.hinglish.md) | claude.ai mein flows likhna: project instructions, poora action reference, demo prompts |
| [docs/HOW_TO_USE.md](docs/HOW_TO_USE.md) | Wahi guide English mein |
| [INSTALL.md](INSTALL.md) | Har system par install aur build karna |

Guide ke 15 parts:

| Part | Topic |
|---|---|
| 1-2 | Shuruaat, window ka tour, profiles banana aur sambhalna |
| 3 | Profile ka har tab: Identity, Network, Hardware, Behavior, Compatibility, Extensions, Warm-up, Data |
| 4-6 | Warm-up, Synchronizer, Settings (licenses, browsers, API) |
| 7 | Flows: editor, steps, timing aur errors, conditions, chalana aur debug, stop points, recording, variables, har profile ka data, schedules, run history, pictures, blocks, Scraper action |
| 8 | Scrapers |
| 9 | Beginner se expert tak nau lessons |
| 10 | Action reference: har action, har setting, uske options aur default, aur ek example |
| 11 | Expressions: values, operators aur har function |
| 12 | Keyboard shortcuts |
| 13 | Problems aur FAQ |
| 14 | Cloud Browsers: hosted browsers, take control, cloud logins, agent runs, unpar flows |
| 15 | Clean Up: jo Masq use nahi karta woh delete karo |

Lessons chaar levels mein:

| Level | Lessons | Aap kar paoge |
|---|---|---|
| 1. Beginner | 1, 2 | Pages kholna, elements dhoondhna, type, click, text padhna, screenshot, flow record karna |
| 2. Intermediate | 3, 4, 5 | Variables, har profile ka data, secrets, lists, loops, files, aur har mouse/keyboard action |
| 3. Advanced | 6, 7, 8 | Sahi wait karne wale, retry karne wale, errors se sambhalne wale flows; steps reuse, data store, web APIs, schedules aur scripts se chalana, scraping |
| 4. Expert | 9 | Lagbhag har action ko ek lambe, mazboot, multi-profile automation mein jodna |

---

## Apne code se Masq chalana

**Settings → Automation API** mein on karo. Ye sirf `127.0.0.1` par sunta hai (default port 35100) aur har
request ko wahan dikhne wala token chahiye.

| Request | Kya karta hai |
|---|---|
| `GET /v1/profiles` | Profiles ki list |
| `GET /v1/profiles/{id}` | Ek profile, uski saari settings ke saath |
| `POST /v1/profiles` | Naya profile banata hai. Body: koi bhi settings (`name`, `proxy`, `engine`, `group_id`, `tags`, `notes`, …); baaki default aur naya random seed. Jawab `201` aur profile |
| `PATCH /v1/profiles/{id}` | Sirf body wali settings badalta hai. Khula browser inhe agle launch se use karta hai |
| `DELETE /v1/profiles/{id}` | Khula ho to band karta hai; browser data Trash (Recycle Bin) mein jaata hai |
| `POST /v1/profiles/{id}/start` | Use launch karta hai; jawab mein Playwright ya Puppeteer ke liye `cdp_ws` (AliasMode Firefox mein nahi) |
| `POST /v1/profiles/{id}/stop` | Use band karta hai |
| `POST /v1/profiles/{id}/check` | Profile ki hidden throwaway copy mein Check Profile chalata hai aur leak/IP/DNS report deta hai |
| `GET /v1/proxies` | Proxy pool ki list, last check aur `used_by` profiles ke saath |
| `GET /v1/flows` | Flows ki list |
| `POST /v1/flows` | Naya flow banata hai (secret defaults response mein nahi jaate) |
| `GET /v1/flows/{id}` | Ek saved flow, bina secret defaults ke |
| `PUT /v1/flows/{id}` | Maujooda saved flow ko replace karta hai |
| `DELETE /v1/flows/{id}` | Saved flow delete karta hai (chal raha ho to mana karta hai) |
| `POST /v1/flows/check` | Save ya chalane se pehle flow JSON mein galtiyan check karta hai |
| `POST /v1/flows/{id}/run` | Saved flow chalata hai. Body: `profile_ids`, `vars`, `rows` (har profile ki values), `concurrency`, `keep_open`. Jawab `{"run_id": "..."}` |
| `GET /v1/runs` | Haal ke runs ki list (optional `?flow_id=<id>`) |
| `POST /v1/runs` | Saved `flow_id` ya inline draft `flow` object ka run shuru karta hai |
| `GET /v1/runs/{id}` | Har profile ke liye run ki haalat, flow ke outputs ke saath |
| `POST /v1/runs/{id}/stop` | Run rokta hai |
| `POST /v1/runs/{id}/retry-failed` | Sirf failed profiles/phones/cloud browsers ko same inputs ke saath dobara chalata hai |
| `GET /v1/flows/{id}/versions` | Flow ke pichhle 20 saved versions ki list |
| `POST /v1/flows/{id}/versions/{version_id}/restore` | Purana version restore karta hai (current copy pehle save hoti hai) |
| `GET /v1/flows/trash` | Trash mein deleted flows ki list |
| `POST /v1/flows/trash/{id}/restore` | Trash se flow restore karta hai (schedules off wapas aate hain) |
| `DELETE /v1/flows/trash/{id}` | Trash se flow hamesha ke liye delete karta hai |
| `GET /v1/traffic` | Har profile ka total network data aur blocked image/video count |
| `GET /v1/schedules` | Saved schedules ki list, agla run pehle |
| `POST /v1/schedules` | `flow_id` ya `plan_id` ke liye naya schedule banata hai (`201`) |
| `GET /v1/schedules/{id}` | Ek saved schedule |
| `PUT /v1/schedules/{id}` | Saved schedule replace karta hai (`last_run` barkaraar rehta hai) |
| `PATCH /v1/schedules/{id}` | Sirf body wali schedule settings badalta hai (jaise `{"enabled": false}`) |
| `DELETE /v1/schedules/{id}` | Saved schedule delete karta hai |
| `GET /v1/warmups` | Warm-up plans aur unke status/progress reports ki list |
| `GET /v1/warmups/{profile_id}` | Ek profile ka warm-up status aur progress report |

```sh
TOKEN=...   # Settings → Automation API se
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:35100/v1/profiles
curl -X POST -H "Authorization: Bearer $TOKEN" -d '{"name": "Shop 4", "proxy": "socks5://user:pass@host:1080"}' \
     http://127.0.0.1:35100/v1/profiles
curl -X PATCH -H "Authorization: Bearer $TOKEN" -d '{"notes": "EU proxy par shift kiya"}' \
     http://127.0.0.1:35100/v1/profiles/<id>
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"profile_ids": ["<id>"], "vars": {"limit": 40}, "concurrency": 2}' \
     http://127.0.0.1:35100/v1/flows/<flow id>/run
```

```python
# Start kiye profile ko Playwright se chalao
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(cdp_ws)   # cdp_ws /start se
    page = browser.contexts[0].pages[0]
    page.goto("https://example.com")
```

---

## Masq aapka data kahan rakhta hai

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/Masq` |
| Windows | `%LOCALAPPDATA%\Masq` |
| Linux | `~/.local/share/Masq` |

Profiles, flows, runs aur settings wahan ek database mein hain, aur har profile ka apna browser folder hai (uske
**Data** tab par dikhta hai). Saved logins bhi database mein hain, encrypted; unki key folder mein nahi hai
(macOS Keychain, Windows Credential Manager; Linux par database ke bagal mein `logins.key`), isliye sirf folder ki
copy se woh nahi khulte. Profiles doosre computer par le jaane ke liye *Back Up…* aur *Restore from Backup…* use
karo. Ek data folder ko ek time par ek hi Masq use kar sakta hai. macOS par ye wahi folder
hai jo pehle wala Swift version use karta tha, isliye sab kuch saath aa jaata hai.

---

## Masq ye kabhi nahi karega

Jaan bujh kar, Masq captcha sirf wahan solve karta hai jahan aap kaho: us flow mein jo iske liye kahe (**Solve
captcha** step, ya flow ki setting *When a bot check shows: Try to solve it*), ya *Solve captchas while I browse* on
hone par (Settings → Captcha) aapke khud khole profiles mein, aur sirf reCAPTCHA v2 aur Cloudflare Turnstile: pehle profile
ke apne browser mein free, phir aapki apni captcha service se agar set ki ho. Baaki har bot check, aur warm-up,
Browse aur scrapers mein har captcha par run rukta hai aur aapko batata hai; khud solve karke **Resume** dabao
(flow ko na rukne ko bhi keh sakte ho: *When a bot check shows: Ignore it*). Ye kabhi ads click nahi karta. Warm-up aur *Browse like a person*
kabhi sign in, form bharna, kharidna, post ya download nahi karte. Sirf woh accounts aur sites automate karo jinki
aapko ijazat hai.

---

## Developers ke liye

### Ye kaise bana hai

```text
┌──────────────────────────────┐   JSON lines    ┌──────────────────────┐  JSON lines   ┌───────────────────────┐
│ desktop/  Tauri v2 window    │ ─ stdin/stdout ─│ core/  masq-core     │ ─ stdin/out ─ │ runner/  Python        │
│ React + TypeScript UI        │                 │ Rust: profiles, keys,│  har khule    │ browsers chalata hai:  │
│ (desktop/src)                │                 │ SQLite, runs, sched- │  profile ka   │ engines, flow actions, │
└──────────────────────────────┘                 │ ules, local HTTP API │  ek           │ recorder, sync, scrape │
                                                 └──────────────────────┘               └───────────────────────┘
```

- **desktop/** window hai: React UI (`desktop/src`) ke around ek Tauri v2 shell (`desktop/src-tauri`). Ye core ko
  child process ki tarah start karta hai aur usse JSON lines mein baat karta hai. `desktop/src/mock.ts` browser
  ke andar core ki jagah kaam karta hai, taaki development aur screenshots ke liye UI saadhe browser mein chal
  sake.
- **core/** (`masq-core`, Rust) data (rusqlite se SQLite), license-key leases, profile launch aur stop, flow runs
  aur schedules, warm-up aur local HTTP API sambhalta hai. Ye har khule profile ke liye ek Python runner start
  karta hai aur use dekhta rehta hai.
- **runner/** (Python) engines launch karta hai (`engines.py`, `clearcote_engine.py`) aur browser mein kaam karta
  hai: flow actions (`flow.py`, `actions.py`; `catalog.json` mein har action aur setting ki list hai), human-like
  input (`hands.py`, `humanize_spec.json`), recording (`record.py`, `adaptive.py`), sync (`sync.py`), warm-up aur
  browsing (`warmup.py`, `browse.py`), pictures (`picture.py`) aur scraping (`scrape.py`, `extract.py`).

### Repository ka layout

| Path | Kya hai |
|---|---|
| `desktop/` | App ki window aur UI (Tauri v2, React, TypeScript) |
| `core/` | `masq-core`, Rust core |
| `runner/` | Python runner, uske tests (`test_*.py`) aur ek local test site (`testsite.py`) ke saath |
| `scripts/build-desktop.sh` | Runner bundle, core, app aur uska installer banata hai |
| `scripts/build-sidecar.sh` | Runner bundle karta hai (`--deps` sirf uske packages install karta hai) |
| `scripts/docs-shots.py` | `docs/images` ke screenshots dobara banata hai |
| `scripts/claude-ai/` | `make-reference.ts` action catalogue se `docs/claude-ai/MASQ_FLOW_REFERENCE.md` dobara banata hai; `check.ts` Masq ke bahar likha flow check karta hai |
| `scripts/masq-mcp/` | Local zero-dependency MCP server jo Claude Desktop ko Masq ke Automation API se jodta hai |
| `docs/` | User guide English aur Hinglish mein, aur uski images |
| `.github/workflows/release.yml` | GitHub par teeno systems ke installers banata hai |
| `app/` | Purana native Swift app, reference ke liye rakha hai |

### Source se chalana

Aapko Rust (stable), Node.js 22 aur Python 3.10+ (3.12 recommended) chahiye; har system ki baaki cheezein
[INSTALL.md](INSTALL.md#what-you-need) mein hain. Ek baar `scripts/build-desktop.sh` se build karo (Tauri dev mode
mein bhi bundled core aur runner dhoondhta hai), phir:

```sh
(cd core && cargo build)
cd desktop && npm install && npx tauri dev
```

Dev mode mein window `core/target/debug/masq-core` use karti hai aur `runner/runner.py` aapke Python se chalati
hai, isliye dono mein badlav bina naye installer ke dikhte hain.

Sirf UI ke kaam ke liye, `cd desktop && npm run dev` UI ko mock core ke saath browser mein chalata hai.

### Tests

```sh
cd desktop && npx tsc --noEmit && npm test     # UI type check aur unit tests
cd core && cargo test                           # Rust core
cd runner && python3 -m pytest -q               # Python runner
```

### Installers banana

```sh
scripts/build-desktop.sh
```

Har system sirf apna installer banata hai (`.dmg`, `.exe`/`.msi`, ya AppImage/`.deb`/`.rpm`; paths
[INSTALL.md](INSTALL.md#build) mein). **release** workflow GitHub par teeno banata hai; `v1.2.3` jaisa tag push
karne par woh ek draft release mein jud jaate hain.

### Documentation ke screenshots dobara banana

Guide ki images mock UI se aati hain: har screen alag se banti hai (`#screen=<name>`) aur
`scripts/docs-shots.py` us par number wale boxes aur arrows lagata hai. Dono bhashaon mein wahi images hain; har
guide ka text numbers samjhata hai.

```sh
cd desktop && npm run dev -- --port 5183 --strictPort &       # mock UI
pip install playwright && playwright install chromium          # ek baar
python3 scripts/docs-shots.py                                  # saari images
python3 scripts/docs-shots.py 24-flow-editor 31-recording     # ya sirf kuch
```

Koi khaas Chromium binary use karni ho to `MASQ_SHOTS_CHROME` set karo. Pillow installed ho to PNGs 256 colours
mein chhoti ho jaati hain. Koi screen badle to script ki shot table mein uske marks aur dono guides ki numbered
list update karo.
