# Gmail accounts in Masq: why they get disabled and how to keep them healthy

> **Language:** English · [Hinglish version](GMAIL_ACCOUNTS.hinglish.md)

As of 11 December 2026. Online copy: https://claude.ai/artifact/PgrYnaWo4D5Kr5zDuoWN4q

## Summary

Gmail accounts get disabled mostly because of where they were made and how suddenly they moved. Accounts made on a
Mobilerun cloud phone and then signed in a few days later on a PC, on a new IP, look like accounts that were handed
over. Nine of them then sharing one home IP, and jumping together when the Wi-Fi changes, tells Google they belong
to one person, so a flag on one spreads to the others.

The fix is a steady routine: make each account where it will live, keep one Masq profile and one network per
account, go gently for the first two weeks, and never let an account jump place, device or country.

## What happened in this case

3 or 4 of the 9 accounts were disabled within a few days of being signed in on the PC. The setup was:

| Item | What was done | How Google likely read it |
| --- | --- | --- |
| Where accounts were made | On Mobilerun cloud phones, each on a different IP, each with its own phone number | A shared cloud phone; other people's accounts may have been made or banned on the same device or IP range |
| First move | Signed in on the PC a few days later | A brand-new account jumping to a new device and a new IP, which is how sold accounts behave |
| Network on the PC | No proxy, all 9 profiles on the home connection | 9 different "computers" on one home IP, each with a different Gmail account |
| Wi-Fi switching | Sometimes switched to another network | All 9 accounts jump IP at the same moment, which links them |

Why only some went down: Google scores each account separately, so the weakest fall first. Usually those are the
newest accounts, the ones made on a phone or IP with bad history, the ones used most, or the ones that were open
while the network switched.

Open question: were the Mobilerun phones' IPs in the same country as home? If not, that country jump is very likely
the main trigger.

## What Google watches

Google doesn't publish its rules, so this list is based on common experience, not official policy. Signals are
listed roughly from strongest to weakest.

| Signal | What raises risk | What keeps it calm |
| --- | --- | --- |
| Account origin | Bought accounts, bulk-made accounts, accounts made on shared cloud phones or emulators | Made by you, on the device and network where it will be used |
| Early movement | New device, new IP or new country within the first 2 weeks | Staying in one place for the first 2 weeks |
| IP | Rotating proxy, datacenter IP, IP shared by many accounts, country changes | One steady IP per account, in the account's country |
| Fingerprint | Logging in from a new Masq profile, changing the profile's engine, time zone or language not matching the IP | One profile per account, never changed; Check Profile shows a match |
| Cookies | Cookies wiped, so every session is a fresh login | Cookies kept and backed up |
| Links between accounts | Same IP, same recovery phone or email, accounts acting at the same moment (input mirroring) | Separate recovery details; accounts used one at a time |
| Activity | Bulk or similar mail, automation right after login, sudden heavy use | Light, varied, human use that grows slowly |

The wording on the disabled screen tells you which kind of problem it was:

- **"Your account has been disabled… violated Google's policies"**: Google decided the account itself is abusive
  (origin, linking or activity).
- **"Verify it's you" / "Account locked"**: a security lock, usually caused by an IP or fingerprint change or lost
  cookies. It can normally be recovered with the phone number.

## Step 1: Create the account, or move it safely

The safest account is one made in the place where it will live: inside the Masq profile you'll use, on the network
you'll use.

**Option A (recommended): make it in Masq**

1. Create one Masq profile for this account. This profile belongs to this account for good.
2. Choose its network:
    - Home connection: fine for a few accounts. Keep it on one network only.
    - Proxy: a **sticky** residential or mobile proxy in your country. Never a rotating proxy for Gmail.
3. Run **Check Profile**. Time zone, language and location must match the network's country.
4. Create the Gmail account inside that profile, by hand, with its own phone number.
5. Add a recovery email and phone you control, different for each account.
6. Turn on 2-step verification with an authenticator app.
7. Never change this profile's browser engine.

**Option B: made on a Mobilerun phone, moving to the PC**

1. Use the account only on that phone for the first 1–2 weeks.
2. Before moving, give the PC the phone's own IP with Masq's **New Profile on This IP** (see below). Without it, at
   least sign in from the same country.
3. Sign in on the PC in its own Masq profile (set up as in Option A, steps 1–3).
4. When Google asks "Is it you?", approve it on the phone.
5. Keep the phone signed in for a few more weeks, so the PC looks like a second device, not a handover.

## Step 2: The first 14 days

The first two weeks are when Google watches hardest, so the account should look like one person quietly starting to
use it.

| Days | Do | Don't |
| --- | --- | --- |
| 1–3 | Open the account once a day for a few minutes. Read the welcome mail, do a Google search, watch a YouTube video. | Change the password, the name or the recovery details. Send any mail. |
| 4–7 | Keep the daily visit. Masq warm-up upkeep can do the general browsing. Reply to or send 1–2 personal mails. | Run flows on Gmail. Open several Gmail profiles at once. |
| 8–14 | Use it a bit more: a few mails, Drive or YouTube now and then. | Bulk or copy-paste mail. Signing in from another network or device. |

All 14 days:

- Stay on the same network. Don't switch Wi-Fi while a Gmail profile is open.
- Open 2 or 3 Gmail profiles at a time at most, never all of them.
- Keep input mirroring off for Gmail profiles.

## Step 3: Keep it alive

After two weeks the account is calmer, but it stays safe only while nothing about it jumps.

- [ ] **Open each account at least once a week**, from its own profile, on its usual network.
- [ ] **Keep cookies.** Never clear them. Back up profiles with Masq backup (cookies included), so a reinstall
  doesn't force a fresh login.
- [ ] **One network per account.** If you switch Wi-Fi, first close every Gmail profile, and don't open them on the
  other network.
- [ ] **If a proxy dies,** replace it with one in the same country (and city if possible). Don't fall back to the
  home IP for that account.
- [ ] **Re-run Check Profile** after any network change, to confirm time zone and language still match.
- [ ] **Keep separate recovery details** for each account, and keep them up to date.
- [ ] **Grow activity slowly.** No sudden bursts of mail. Flows on Gmail only after the account is a few weeks old,
  and kept light.
- [ ] **Don't use the same account in two places at once** (for example the phone in one country and the PC in
  another).

## Step 4: If an account is locked or disabled

A lock can usually be undone; a disable often can't. Either way, handling it from the account's own profile protects
the other accounts.

**"Verify it's you" or "Account locked"**

1. Stay in the account's own profile, on its usual network.
2. Verify with the recovery phone or the authenticator.
3. Don't make a new profile for it, and don't try from another network.
4. Afterwards, use it lightly for a few days, as in Step 2.

**"Your account has been disabled"**

1. Appeal once, from the account's own profile, using the link on the disabled screen. Explain briefly and honestly
   how you use the account.
2. Don't sign in to it from any other profile or network. That links it to your other accounts.
3. Stop opening the other accounts on the same network for a few days, and check they are still healthy one at a
   time.
4. Write down what was different about that account (age, where made, how used). It shows which habit to change.

## Masq's Gmail tools

Masq 0.4.16 adds two tools that do most of this routine for you. Used together, they remove both causes of the
disabled accounts: the jump from the phone's IP to the PC's, and the irregular use afterwards.

| Tool | Where | What it does | Fixes |
|---|---|---|---|
| **New Profile on This IP** | Phones → open a phone → Network | Makes a browser profile that goes online through the same Mobilerun proxy as the phone, so Google sees the phone's exact IP on the PC | The IP jump when an account moves from phone to PC |
| **Gmail warm-up** | A profile → Warm-up → Social accounts → Gmail | Opens the inbox and reads a mail or two in most sessions, gently at first; stops at any Google check; pauses on any new network; never more than 2 Gmail accounts at once | Irregular use, Wi-Fi jumps, and many accounts acting together |

Masq 0.4.17 adds two more, for phones: **Put This Phone on a Proxy**, for a phone made without a country, and **Gmail
warm-up on the phone**, for the weeks the account stays on the phone. Both have their own sections below.

Why the IP stays the same: a Mobilerun Connect proxy keeps one sticky session for everything that uses its login. The
phone and the profile come out at the same IP, and if Mobilerun ever moves the proxy to a new IP, they move together.

## New Profile on This IP, step by step

This gives a PC profile the IP of a Mobilerun phone. It only works for a phone that goes online through a proxy: one
made with a country, or with a proxy from Masq's Proxies page.

**A. Make the phone (once per account)**

1. Go to **Phones** and press **New Phone**.
2. Pick a **country** (the account's country). Mobilerun then gives the phone a residential IP there. A phone without
   a country uses Mobilerun's own data-centre connection, which has no IP to share.
3. Start the phone, open Chrome or the Gmail app on it, and create the Gmail account by hand with its own phone
   number.
4. Use the account on the phone only for the first 1–2 weeks (Step 2 above).

**B. Make the PC profile on the phone's IP**

1. Open the phone's page (Phones → the phone). The phone must be **running**: if it's stopped, press **Start** and
   wait until it's ready. Mobilerun only says which proxy a phone uses while it runs, so until then the Network block
   says "start the phone" instead of showing the button.
2. Under **Network**, check that **Proxy** shows a name and is not "(not connected)".
3. Press **New Profile on This IP**.
   - If Masq can't tell which of your Mobilerun proxies the phone uses, the button reads **New Profile on This IP…**
     and opens a list. Pick the proxy whose name matches the phone's **Proxy** line. Masq remembers the choice for
     this phone.
4. Masq adds the proxy to **Proxies**, marked as the phone's, then makes and opens a profile called **"(phone name) ·
   PC"**. Its time zone and language follow the IP.
5. In the new profile, open **Network** and press **Test Proxy**: the exit IP and country should be the phone's. Then
   press **Check Profile…** to see that time zone and language match it.
6. Rename the profile after the account if you like, then **Save**.

**C. Move the account to the PC**

1. Launch the new profile and sign in to Gmail by hand.
2. When Google asks "Is it you?", approve it on the phone.
3. Keep the phone signed in for a few more weeks.

**Keep in mind**

- One phone and its proxy per account. Two Gmail accounts on one phone proxy look like one person.
- **Stop** the phone when you're done; don't delete it. Deleting a phone can end the proxy Mobilerun made for it, and
  the profile loses the IP.
- The profile's traffic counts against your Mobilerun proxy data (Mobilerun's dashboard shows the usage).
- No button? If the Network block says "start the phone", start it. If it says "Masq couldn't read which proxy this
  phone uses", press **Try Again** (and check the Mobilerun key in Settings if it keeps failing). If it says the phone
  uses Mobilerun's own connection, the phone was made without a country: make a new one with a country.

## A phone made without a country

A phone made without a country goes online through Mobilerun's own data-centre connection. Its page shows **Proxy:
Mobilerun's own connection**, and it has no IP a PC profile can share.

**Quickest: New Profile on a Shared IP.** Start the phone, press **New Profile on a Shared IP…** under **Network**,
choose the account's country and press **Make Profile**. Masq makes a new Mobilerun proxy just for this phone, puts
the phone on it, and makes the PC profile on the same proxy, all in one go. Then do step 5 below.

Or put the phone on a proxy yourself:

1. Open the phone's page and press **Start**. Wait until it's running.
2. Under **Network**, press **Put This Phone on a Proxy…**.
3. Choose where it goes online:
   - **Proxy** (best): a proxy of its own from your pool, in the account's country. **Proxies → Add from Mobilerun**
     makes one.
   - **Or a country**: Mobilerun picks a home-internet IP there and bills it by the data the phone uses. It may give
     phones in the same country the same proxy, so afterwards check that each phone's Proxy line shows a different
     name.
4. Press **Put on Proxy**. The phone's time zone and language follow the new IP, and the Network block now shows **New
   Profile on This IP**.
5. Keep using the account on the phone, on the new IP, for a few days before you move it to the PC (part B above).

The accounts on the phone see its IP change once. Do it once, in the account's own country, and don't change it again.

## Gmail warm-up, step by step

Gmail warm-up does Step 2 and Step 3 for you: a short look at the inbox in most sessions, at the profile's local
hours.

**Start it**

1. Sign in to Gmail in the profile yourself first (launch it, sign in, close it). Masq never signs in.
2. Open the profile's **Warm-up** tab.
3. Choose **Build: 14 days** and leave **Upkeep** on.
4. Under **Social accounts**, turn on **Gmail**. YouTube is the same Google account, so it can go on too.
5. Press **Start Warm-up**.

Already warming up? Under **Social accounts** press **Change**, turn on **Gmail**, then **Save**.

**What each session does**

| Days | Time in Gmail | Mails read |
|---|---|---|
| 1–3 | 1½–3 min | 1–2 |
| 4–7 | 2–4½ min | 1–3 |
| 8 onwards | 3–6 min | 2–4 |
| Upkeep | 2–5 min | 1–3 |

It looks down the inbox, opens mails (unread ones first), reads and scrolls them, and clicks **Inbox** to go back. It
never sends, replies, forwards, deletes, archives, stars or labels, never opens a link or attachment in a mail, and
never types.

**Its guards**

- **New network = pause.** With Gmail on, any new exit IP pauses the warm-up, even in the same country (switching
  Wi-Fi does this). The IP is checked again just before Gmail opens: if it changed during the session, or Masq can't
  read it, Gmail isn't opened in that session.
- **Google check = hold.** At "Verify it's you", a recovery-details page, a question in Gmail, or a disabled account,
  Masq stops opening Gmail in that profile and says why.
- **At most 2 at once.** No more than 2 Gmail profiles warm up at the same moment; the others wait 20 minutes.

**When it pauses or holds**

1. Read the message in the **Warm-up** tab (it says what happened).
2. **Paused on a new IP:** if the new network is now the profile's usual one, press **Resume**. If not, go back to the
   usual network (or fix the proxy) first.
3. **Held at a check:** launch the profile, deal with Google's page yourself, close the profile, then press **Try
   Again** beside Gmail.
4. **Disabled:** appeal once from this profile (Step 4 above). Press **Try Again** only after Google restores it.

## Gmail warm-up on the phone

The same routine, on the phone the account was made on. It fills the 1–2 weeks the account stays on the phone before
the move.

**Start it**

1. Sign in to the Gmail app on the phone yourself.
2. Open the phone's page in Masq. Under **Gmail warm-up**, leave **Keep it up every few days after 14 days** ticked.
3. Press **Start Gmail Warm-up**. The first session is a few minutes away, or in the phone's next morning.

**What it does**

- Once a day, at a time in the phone's own morning to evening, Masq starts the phone, opens Gmail, reads a mail or two
  (unread ones first), goes back to the inbox, and stops the phone again. Session length and mail count grow with the
  day, as in the table above. After 14 days, with upkeep on, it carries on every 2–4 days.
- The block shows the day, the next session and the last one. **Run Now** runs a session at once; **Pause** pauses it;
  the **…** menu has **Stop Warm-up** and the upkeep switch.

**Its guards**

- It only taps mails (on their subject) and Gmail's own "Got it" screens, and goes back with the phone's Back. It
  never sends, replies, deletes, archives, stars or types, and never signs in. Its scrolls go straight up and down,
  because a sideways swipe archives a mail.
- A phone that is already on when a session is due is left alone (you may be using it) and asked again 30 minutes
  later.
- Signed out, "Verify it's you", a disabled account or no Gmail app holds it. Do what the phone asks yourself (in its
  live screen), then press **Try Again**.
- At most 2 phones are in a session at once. Three sessions in a row that can't run (no minutes left, Mobilerun busy)
  pause it, with the reason.
- Each session uses a few Mobilerun minutes and some proxy data. Masq must be open for sessions to run; one missed
  while it was closed is moved to the next good time, not run at night. If you quit Masq in the middle of a session,
  Masq stops the phone it started (and if Masq couldn't, it stops it as soon as it is open again).
- Android phones only: Mobilerun can't stop an iPhone between sessions.

After the move to the PC, leave the phone's warm-up on upkeep: it keeps the phone in use as the account's second
device while the PC profile does its own 14 days.

## The best-result flow

![Best-result flow: same IP from phone to PC, then a steady routine](images/gmail-tools-flow.png)

The account never changes IP when it moves from the phone to the PC, and after the move the warm-up keeps a steady
routine. The only times you're needed are a new network or a Google check, and the Warm-up tab says which.

## Getting the best results

- **One account, one phone, one proxy, one profile.** Never put two Gmail accounts on the same phone, proxy or
  profile.
- **Don't hurry the move.** Make the PC profile only after 1–2 weeks of use on the phone.
- **Keep the phone.** Stop it rather than delete it, and keep the account signed in on it for a few weeks after the
  move.
- **Leave warm-up to do the routine.** Open the account by hand too when you need it, but from the same profile, and
  not while the warm-up is running in it.
- **Never mirror Gmail profiles.** Input mirroring makes accounts act at the same moment.
- **Watch the Warm-up tab once a day.** A pause or a hold needs you; nothing else does.
- **Check Mobilerun's proxy data now and then.** If the proxy runs out of data, the profile can't go online.

**What Masq's messages mean**

| Message | Meaning | What to do |
|---|---|---|
| Gmail: "N visits, M min" | Working normally | Nothing |
| Signed out: sign in to it in this profile | Google shows its sign-in page | Launch the profile and sign in yourself |
| Google wants you to confirm it | A "Verify it's you", recovery-details or Gmail question page | Answer it in the profile, then **Try Again** |
| Google shows it disabled | The account is disabled | Appeal once from this profile; **Try Again** only after it is restored |
| Trying again at the next session | You pressed Try Again | Nothing |
| Paused: the exit IP changed | A new network or proxy IP | **Resume** if it's the new usual network; otherwise go back first |
| Postponed: 2 other Gmail accounts were warming up | The at-most-2 rule | Nothing: it runs 20 minutes later |
| This phone uses Mobilerun's own connection | The phone has no IP to share | Make a phone with a country |
| Masq can't tell which of your Mobilerun proxies this phone uses | No proxy name matched | Pick the proxy from the list |

## The whole flow and a checklist

![Account flow: two ways in, one routine, two ways out](images/gmail-accounts-flow.png)

Both ways in end in the same routine. A lock is verified from the account's own profile, and the account then goes
back to weekly use. A disable gets one appeal and is kept away from the other accounts.

**Checklist for each account**

- [ ] Has its own Masq profile, never shared and never re-made
- [ ] Uses one steady network in its own country, never a rotating proxy
- [ ] Check Profile shows time zone and language matching the network
- [ ] Has its own phone number and recovery email, with 2-step verification on
- [ ] Had 14 gentle days before any bulk mail or flows
- [ ] Is opened at least weekly, with at most 2–3 Gmail profiles open at once and mirroring off
- [ ] Is never open while the Wi-Fi switches
- [ ] Has its cookies kept and backed up

## Limits

This routine keeps genuine accounts healthy. It won't save bought accounts, bulk-made accounts, or accounts used for
mass mailing or spam: Google disables those whatever the browser setup, and this guide does not cover getting around
that. No setup is a guarantee, because Google changes its checks without notice.
