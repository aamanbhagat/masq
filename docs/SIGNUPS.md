# Sign-ups in Masq: one profile, one account on a site, with its own email

> **Language:** English · [Hinglish version](SIGNUPS.hinglish.md)

As of 16 December 2026 (Masq 0.4.32).

## Summary

Masq can make an account on a site for one profile, using that profile's own email and its own details. It reads
each screen the way a person does: it finds the sign-up button, fills the form, picks the right mail out of the
inbox, types the code or opens the link, skips the plan and the welcome tour, and saves the login. Sites build
their sign-ups in every order (email first, password later, a code in the middle, a magic link with no password at
all), so Masq looks at each screen as it comes instead of following a fixed script. When it can't tell what to do,
it can ask an AI (Claude, ChatGPT, Gemini or any other you add), and it stops for you on anything only you should do.

It is for your own accounts on sites you want to use, not for making accounts in bulk. The rules in
[Rules that are always on](#rules-that-are-always-on) can't be turned off.

## Contents

- [Rules that are always on](#rules-that-are-always-on)
- [Before the first sign-up](#before-the-first-sign-up)
- [Start a sign-up](#start-a-sign-up)
- [What happens on each screen](#what-happens-on-each-screen)
- [When it gets stuck: the AI](#when-it-gets-stuck-the-ai)
- [The Accounts page](#the-accounts-page)
- [Sign-ups in flows: the seven Accounts steps](#sign-ups-in-flows-the-seven-accounts-steps)
- [Settings → AI: other AIs](#settings--ai-other-ais)
- [Settings → Sign up](#settings--sign-up)
- [Problems and what to do](#problems-and-what-to-do)
- [What isn't checked yet](#what-isnt-checked-yet)

## Rules that are always on

| Rule | What it means |
| --- | --- |
| One account per site in each profile | A profile that already has an account on a site isn't signed up there again. It logs in instead, or skips. |
| One profile per Sign up run | A run with a Sign up step runs on one profile. To sign up several profiles, start one run for each. |
| At most 3 new accounts on one site a day | Counted across all your profiles, over the last 24 hours. |
| The profile's own details only | The name, birthday and email come from the profile's Sign-up details. Masq never makes up a name or a birthday and never uses throwaway mail. The Gmail dot and plus tricks aren't used either. |
| Stops for you on a phone number, a card or an ID check | Masq never fills these. The account is marked **Needs you** and the run stops so you can do it yourself. |
| Some sites are never signed up on | Social networks, review and rating sites, email providers, dating sites, gambling sites, and referral or bonus sign-ups (a link with a referral code in it). |
| Buttons it never presses | Buy, Pay, Upgrade, Start free trial, Add card, Invite, Allow notifications, Connect, Delete and the like. |

## Before the first sign-up

1. **Fill in the profile's Sign-up details.** Open the profile, go to the **Logins** tab and find **Sign-up details**.
   - **First name**, **Last name**: what the site should show.
   - **Birthday**: only needed by sites that ask. Masq warns you if the profile is under 18. A site that wants an
     older age stops the run.
   - **Username**: the one you'd like. If the site says it's taken, Masq tries close variants of your name.
   - **Email**: where the codes and links come.
2. **Choose how Masq reads the email.**
   - **Gmail in this profile** (the usual choice). Sign in to Gmail once by hand in the profile. Masq opens Gmail in a
     new tab of that profile's browser, searches for the site's mail and opens it like a person. It checks that the
     Gmail account shown is the profile's address before reading anything.
   - **An IMAP mailbox**: for Outlook, Yahoo, your own domain and so on. Give the server (for example
     `imap.mail.yahoo.com`), the port (993), the user and an **app password** (not the account's normal password;
     make one in the mail provider's security settings). Leave **Through the profile's proxy** on, so the mailbox
     sees the same IP as the browser.
3. **Optional: add an AI** in Settings → AI, so a sign-up that gets stuck can ask it. Without one, Masq stops for
   you instead.
4. **Optional: check Settings → Sign up.** The defaults are fine for most people.

## Start a sign-up

**From the Accounts page:** Automations → **Accounts** → **Sign up on a site**.

1. Type the site: its home page (`example.com`) or its sign-up page (`https://example.com/join`).
   For several sites, put commas between them, up to 20: `example.com, other.org, third.net`. They are done one
   after another in one run, with a short pause between them, and a site that stops for you doesn't hold up the rest.
2. Pick **one profile**. Profiles that already have an account on that site can't be picked.
3. The options:
   - **Email**: the profile's own (from Sign-up details), Gmail in this profile, or the IMAP mailbox.
   - **If it already has an account there**: *Finish it, or log in* (the default), *Do nothing*, or *Stop with an error*.
   - **Wait for each mail up to**: empty means the time in Settings → Sign up (300 seconds).
   - **Use Continue with Google when offered**: only when the button signs in the profile's own Google account
     without a password or a check. Otherwise Masq uses email.
   - **Look round the site first**: a short, human visit before the sign-up page.
   - **Close tutorials afterwards**: skips welcome tours and "what's new" boxes once the account is made.
4. Press **Start Sign-up**. The account shows on the Accounts page straight away and its status changes as it goes.

**From Telegram:** `/signup example.com Shop 1` signs up the profile called "Shop 1". Several sites go with commas
and no spaces: `/signup example.com,other.org Shop 1`. `/accounts` lists the accounts. When a sign-up needs you, the
bot sends a message with **Do it**, **I'll do it** and **Stop** buttons.

**From a flow:** add the **Sign up** step, or **Sign up on several sites** (group **Accounts**). See [the seven Accounts steps](#sign-ups-in-flows-the-seven-accounts-steps).

## What happens on each screen

Masq looks at the page, decides what kind of screen it is, does that screen's job, and checks the page moved on.

| Screen | What Masq does |
| --- | --- |
| Home page | Finds the sign-up button in any of many wordings and languages (Sign up, Join us, Create account, Get started, Konto erstellen, S'inscrire, Registrarse and more). If it's hidden in a menu, opens the menu. |
| Pop-up | Accepts a cookie banner. Closes newsletter, discount and "what's new" boxes with the most dismissive button (Skip, Not now, No thanks, Close). Never fills a newsletter box. |
| Sign-up form | Fills each box by what it is for: email, name, username, password, birthday (one box, three dropdowns or a date picker), country (from the proxy's country). Ticks the terms box and an "I am over 18" box, unticks marketing boxes, leaves referral boxes empty. Then presses the button that goes on. |
| Password | Makes a strong 16-character password that fits the site's rules, and **saves it before pressing the button**, so it's never lost even if the run stops right then. |
| Email code | Waits for the mail, checks it, reads the code (digits, letters, or words like `apple-river-stone`) and types it, also into one-box-per-figure layouts. |
| Check your email | Waits for the mail and opens its confirmation or magic link in the same browser. |
| Email already used | With a saved password: logs in. Without one: goes to Log in → Forgot password and takes the account over with a reset mail. |
| Choose a plan | Picks the free plan or Skip. Never a paid plan or a trial. |
| Onboarding questions | Presses Skip where there is one. Otherwise picks "Prefer not to say" or "Other" where offered (else the first choice) and goes on. A question that needs typed words goes to the AI. |
| Phone, card or ID check | Stops for you. |
| Done | Closes tutorials if asked, then saves the account as **Verified** (email confirmed) or **Created**. |

**How it makes sure it has the right mail.** A mail is used only if every check passes:

- it arrived after Masq pressed the button that sends it;
- it was sent to the profile's address;
- it's from the site's own domain, or names the site, or comes from the hosted sign-up service the site was seen
  using (Auth0, Amazon Cognito, Okta, Clerk, Stytch, Firebase, Supabase, WorkOS, Descope, Kinde, FusionAuth,
  Microsoft Entra);
- it reads like a sign-up mail (a code, a verify link, "welcome");
- Masq hasn't used it before.

Masq reads the code that stands out (big or bold, next to words like "your code", in the subject) and ignores order
numbers, years, phone numbers and footer text. If two codes look equally likely, it asks the AI. If that's off, it
stops for you rather than guess. A mail it skipped is named in the run's log with the reason.

**Tidying.** A mail Masq used is marked read and archived (Settings → Sign up → Tidy used mails).

**Remembering a site.** When a sign-up works, Masq keeps the order of the site's screens (for example email → code →
details → onboarding). The next sign-up on that site knows what to expect. Settings → Sign up lists them, and
you can forget a site's route there.

## When it gets stuck: the AI

A screen is "stuck" when Masq's rules can't find what to press, or the page didn't change after a press. Then:

1. If the AI already fixed this exact screen on an earlier sign-up, Masq does the same again (learned fixes).
2. Otherwise it asks the AI chosen for **Sign up** in Settings → AI. The AI sees a description of the screen with
   numbered elements, and a picture of it. Passwords are never shown, only whether the box is filled. It answers with
   one action: press, type, choose, tick, scroll, go back, wait, get the code, open the link, close the pop-up, done,
   or "a person is needed".
3. Masq checks the answer before doing it. It never presses a button from the never-press list, and never types
   anything but the profile's own details.

**When a sign-up gets stuck** (Settings → Sign up):

| Choice | What happens |
| --- | --- |
| **Automatically** (default) | Masq does what the AI suggests and goes on. |
| **Ask me first** | The run pauses. The Accounts page, the run's page and Telegram show what's stuck and the AI's idea, with **Do it**, **I'll do it** and **Stop**. *I'll do it*: finish that screen yourself in the profile's browser, then press **Resume**. |
| **Off** | The AI is never asked. The account is marked **Needs you**. |

Limits: **Times per sign-up** (8 by default) and **AI spend per sign-up** (0.20 US dollars by default, counted at the
prices you give in Settings → AI). **Never send mail text to the AI** keeps mail contents away from the AI; Masq then
stops for you on a mail it can't read by itself.

## The Accounts page

Automations → **Accounts** lists every account Masq made or found, for every profile.

| Column | What it shows |
| --- | --- |
| Site | The site, the email or username, and a mark when a 2FA secret is saved. |
| Profile | Whose account it is. |
| Status | **Working** (a sign-up is running), **Created**, **Verified** (email confirmed), **Existing** (it had one already), **Needs you**, **Failed**. |
| Health | From the last check: logged in, logged out or locked. |
| Country, Created | The exit country used, and when. |

A **Needs you** or **Failed** row shows why, on which screen, and the AI's idea, with **Open in the Profile**.

The menu on each row:

- **Show Login…**: the username, password and 2FA code. They're hidden again when you close it.
- **Open in the Profile**: starts the profile on the site.
- **Check**: opens the site in the profile and reports whether it's still logged in.
- **Log In**: logs in with the saved login (and the 2FA code, if saved). If the password is refused, it can reset
  it by email.
- **Delete…**: **Delete Account and Login** removes the saved password too, **Keep the Login** keeps it. This only
  removes Masq's record. The account on the site stays.

**Export CSV** saves the list **with the passwords** in it, so keep the file somewhere safe and delete it when done. The search box, the profile filter and the status filter narrow
the list. The sidebar count is the number of accounts that need you.

Passwords and 2FA secrets live in the profile's saved logins, which are encrypted (the same as the Logins tab).
Backups carry the accounts along. Deleting a profile deletes its accounts too.

## Sign-ups in flows: the seven Accounts steps

All seven are in the **Accounts** group of the flow editor. They run in the profile's own browser (not on phones or
cloud browsers).

| Step | What it does | Settings | Saves in |
| --- | --- | --- | --- |
| **Sign up** | The whole sign-up above. | Site; Email (profile / IMAP); If it already has an account (resume / fail / skip); Use Continue with Google; Look round first; Close tutorials; Wait for each mail. | `account` (site, email, username, status) |
| **Sign up on several sites** | The same on each site of a list (up to 20), one after another with a pause between them. A site that stops doesn't stop the rest. | Sites; the same options as Sign up (an existing account: go on to the next site, by default); Pause between sites (empty: random 30-90 s). | `accounts`: a list, one per site, with site, status, email, username and error (no passwords) |
| **Log in** | Logs in with the saved login, 2FA included. | Site; If the password is refused (reset by email / fail); Close tutorials. | `account` |
| **Get email code** | Waits for the site's mail and reads its code or link. Use it after your own steps sent a code. | Site; Kind (auto, digits, letters, words, link); Mails since (this step / the last N minutes); Wait; Fill it in; Mailbox. | `code` |
| **Get 2FA code** | The current code from the saved 2FA secret, typed into the code box if there is one. | Site; Fill it in. | (as named) |
| **Check account** | Is the profile still logged in to the site? | Site. | `health`: `logged_in`, `logged_out`, `needs_verification` or `locked` |
| **Close tutorials** | Skips tours, "what's new" boxes and checklists for a while. | Seconds. | the number closed |

Example: sign up, then do something in the account.

```
1. Sign up          site: example.com           → account
2. If               {{account.status}} is "verified"
3.   Go to          https://example.com/settings
4.   …
```

Example: sign up on a few sites, then list what happened.

```
1. Sign up on several sites   sites: example.com, other.org, third.net   → accounts
2. Loop                       For each item in a list: {{accounts}}, put each item in: item
3.   Log                      {{item.site}}: {{item.status}} {{item.error}}
```

Example: your own form sends a code, Masq fills it.

```
1. Go to            https://example.com/login
2. Type             {{logins["example.com"].username}} into Email
3. Click            Send code
4. Get email code   site: example.com, fill it in: on
```

## Settings → AI: other AIs

Claude stays as it was. Under **Other AIs**, **Add an AI** adds OpenAI (ChatGPT), Google Gemini, xAI Grok, DeepSeek,
Mistral, Groq, OpenRouter, Ollama (on this computer), LM Studio (on this computer), or **Custom**.

- Each AI has a name, an address (fixed for the known ones, yours for Custom and local ones), a key, a model (press
  **List** to fetch the models, or type one) and, optionally, prices per million tokens for the spend cap.
- **Custom** also asks how it **speaks** (like OpenAI, which most gateways and local servers do, or like Anthropic)
  and any **extra headers** (one per line, `Name: value`).
- **Test** sends one small question: it shows whether the key works, whether the AI can return JSON and read pictures,
  and how long it took. Press **Save** to keep changes.

**Which AI does what** picks the AI for each job: **Sign up** (the stuck-screen helper), **Ask AI step**, **Persona
packs**, and the **AI flow maker** (Claude, or an AI that speaks like OpenAI: see below).

**If it fails, try** is a backup list. When the chosen AI refuses the key, is rate-limited, out of credit or
unreachable, the next one is tried. A request the AI calls malformed isn't retried elsewhere.

Keys are never written in logs or error messages.

### An AI on this computer (Ollama)

A model on your own Mac or PC is free and nothing leaves the computer. Masq's tests used **Qwen3.5 9B** (`qwen3.5:9b`,
a 7.6 GB download) on a 16 GB Apple M4:

- **Ask AI step:** every kind of answer came back right, in 1–2 seconds (about 10 when it is shown the window's picture).
- **Stuck sign-ups:** it moved the screen on in 5 practice runs out of 6 when it read the page's text, but only 2 out of
  6 when it was also shown the screen's picture (and was 4 times slower). So the sign-up helper sends a local AI the
  page's text only; an online AI after it still gets the picture. Keep Claude or another online AI in **If it fails,
  try** for the **Sign up** job, so a stuck sign-up still gets a second opinion.
- **Memory:** it uses 8–10 GB while loaded, so keep only 2–3 profiles open with it on a 16 GB computer. Ollama frees the
  memory after 5 minutes without a question; the next question loads it again (a few seconds).

To set it up:

1. Install Ollama (ollama.com, or `brew install ollama` on a Mac) and keep it running: the Ollama app, or
   `brew services start ollama`, which also starts it at login.
2. Download the model: `ollama pull qwen3.5:9b`.
3. Give it room to read a whole screen. Ollama reads only 4,096 tokens by default on most computers, and a sign-up screen
   with its picture can be more. Either set **Context length** to 16k in the Ollama app's settings, or make a name with
   16k built in (no extra download):
   ```
   printf 'FROM qwen3.5:9b\nPARAMETER num_ctx 16384\n' > Modelfile
   ollama create qwen3.5:9b-16k -f Modelfile
   ```
4. In **Settings → AI → Add an AI**, choose **Ollama**, model `qwen3.5:9b-16k` (or `qwen3.5:9b` if you set the
   context length in the app), press **Test**, then **Save**. Pick it in **Which AI does what**.
5. When you aren't using it, switch it off: **Settings → AI → Ollama on this computer → On**. Off stops Ollama and frees
   its memory at once (and, for a Homebrew install, stops it starting at login); On starts it again in about a
   second. While it is off, a step that uses it fails with *Is Ollama on?*.

Masq asks a local AI (Ollama, LM Studio) for quick answers **without thinking first**: the sign-up helper always, and
**Ask AI** when its thinking is set to **Low**. Small models think for a long time, and the thinking counts against the
answer's length. Any AI that spends a whole answer thinking is asked once more without.

### Choosing the AI in a flow

Each AI step (Ask AI, Sign up, Sign up on several sites, Log in, Get email code, Check account) has **Which AI**,
and Flow settings → How it runs has one for the whole flow:

| Choice | What the step uses |
| --- | --- |
| **The flow's choice** (a step's default) | The flow's **Which AI**. |
| **As in Settings → AI** (the flow's default) | The AI chosen for the job in Settings → AI, then the backups. |
| **On this computer (local)** | Only Ollama, LM Studio, or a Custom AI at a localhost address. **Never an online AI**, not even as a backup. |
| **Online (API)** | Only Claude and the AIs with an internet address. |
| **One AI by name** | That AI first, then the backups of its own kind (local after local, online after online). |

When the choice finds no AI, the step says what to add (for example, "it is set to use an AI on this computer, and
none is set up"): a sign-up stops for you, an Ask AI step fails.

### The AI flow maker on a local AI

The flow editor's AI panel has an **AI** choice under **Browser**: Claude, or any AI from Settings → AI that speaks
like OpenAI (Ollama, LM Studio, OpenRouter and the others). **Which AI does what → AI flow maker** sets the usual one.
A local AI is told the exact forms of an edit with a worked example, is asked without thinking first, and is never
shown pictures of the page (it reads the page's text instead).

The flow maker's instructions alone are about 15,000 tokens, so a 16k model has no room left. Make a 64k name for it
(no extra download; Qwen3.5 keeps its memory use low at long lengths, about 8 GB in Masq's test):

```
printf 'FROM qwen3.5:9b\nPARAMETER num_ctx 65536\n' > Modelfile
ollama create qwen3.5:9b-64k -f Modelfile
```

Then add it in Settings → AI as another Ollama AI (model `qwen3.5:9b-64k`), and choose it in the panel or for the AI
flow maker job.

What to expect: in two of Masq's test runs (*search Google for a phrase I give and save the first 10 results*, with no
browser open), Qwen3.5 9B took 2–3 minutes. Both times it built the search part right (open, type, press Enter, wait),
but about 5 of its 11–12 edits were refused for their form and sent again. Once it added a step the flow didn't need;
the other time it left the results Scrape steps without fields. Simple steps go well; steps with many settings (Scrape,
loops, Ask AI) need checking or finishing by hand. The first answer of a chat takes longest, as the model reads the
instructions. Claude builds better flows; use a local AI when cost or privacy matters more, read what it built, and try
it before you save.

## Settings → Sign up

| Setting | Default | What it does |
| --- | --- | --- |
| When a sign-up gets stuck | Automatically | See [the AI](#when-it-gets-stuck-the-ai). |
| Times per sign-up | 8 | The most times the AI is asked in one run. |
| AI spend per sign-up | 0.20 | In US dollars. Empty: no limit. |
| Never send mail text to the AI | off | Mail contents stay on your computer. |
| Use Continue with Google | on | Only for the profile's own Google account, never with a password. |
| Look round the site first | on | A short visit before the sign-up page. |
| Wait for each mail up to | 300 s | After that, the sign-up stops for you. |
| Tidy used mails | on | Marks read and archives the mails Masq used. |
| Keep screen pictures for | 7 days | A picture of each screen, to see where a sign-up stopped. 0: none. |
| Extra button words | empty | Your own words for buttons that start a sign-up, go on, or skip, for sites in a language or wording Masq doesn't know. |
| Block list | empty | Sites Masq must never sign up on, one per line. |

## Problems and what to do

| What you see | Why | What to do |
| --- | --- | --- |
| "This profile isn't signed in to Gmail" | Gmail in the profile shows the sign-in page. | Start the profile, sign in to Gmail by hand once, run again. Or set an IMAP mailbox. |
| "None of the Google accounts signed in to this profile is …" | Gmail is signed in with a different address. | Make the Sign-up details' email match the Gmail account, or sign that account in. |
| "No mail from … came within 300 seconds" | The mail is late, in another folder, or went to a different address. | Check the inbox by hand. Raise the wait. With IMAP, spam and junk are searched too. |
| "Skipped a mail (…): it came before the site was asked" | An older mail from the same site. | Nothing: Masq waits for the new one. |
| "The site asks for a phone number" | The site needs a phone. | Add it yourself in the profile's browser, then run again with *Finish it, or log in*. |
| "… accounts were already made on … in the last 24 hours" | The 3-a-day rule. | Try again tomorrow. |
| Stuck on a screen, no AI set up | The rules didn't know the screen. | Add an AI, or add the button's words in **Extra button words**, or finish it by hand. |
| The IMAP login is refused | The normal password was used, or IMAP is off. | Make an app password in the mail provider's settings, and turn IMAP on there. |

## What isn't checked yet

These parts have been tested on 10 local practice sites (magic link, email then password, code then details, everything on one page, a German site, a form in a frame, phone, card, an email already used, unknown wording) in Chromium and Firefox, not on real sites:

- reading real Gmail (its page layout can change);
- **Continue with Google** on real sites;
- real AI providers other than Claude (each was tested against a stand-in server);
- Windows and Linux.

If a real site goes wrong, the screen pictures (Settings → Sign up → Keep screen pictures for) and the run's log show
where.
