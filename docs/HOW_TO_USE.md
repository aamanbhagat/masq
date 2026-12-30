# How to use Masq: every feature, step by step

> **Language:** English · [Hinglish version](HOW_TO_USE.hinglish.md)

This guide covers Masq from your first start to complex automations. Each part shows a screenshot with
**numbered orange boxes and arrows**. The list under the picture explains each number: what it is, how to use it
and what happens when you do.

The screenshots come from Masq's practice data (profiles called *Shop A*, *Shop B*, a flow called *Restock check*),
so your names will differ. Addresses such as `shop.example.com` are examples: put in your own sites.

**How to read this guide**

| If you want to… | Read |
|---|---|
| Install Masq and open your first browser | Part 1 and Part 2 (Level 0) |
| Run many profiles with proxies, warm them up, mirror one into others | Parts 3 to 6 (Level 1) |
| Automate a website without writing code | Part 7, then Lessons 1 to 4 in Part 9 (Level 2) |
| Describe a task in words and let the AI build or fix the flow | 7.16 and 6.5 |
| Build robust, reusable, scheduled automations | Parts 8 and 9, Lessons 5 to 8 (Level 3) |
| Run flows on many profiles in rounds, with waits between, on a schedule | 7.17 Run Plans and 7.10 Schedules |
| Give a profile a new fingerprint or proxy in the middle of a flow | 7.18 |
| See almost every action working together in one complex automation | Lesson 9 (Level 4) |
| Look up one action and every setting it has | Part 10, the action reference |
| Use cloud phones, cloud browsers or AI agent runs | 2.7 and Part 14 |
| Use your own Android phone as a mobile proxy (ADB) | [ANDROID_ADB.md](ANDROID_ADB.md) |
| Keep Gmail accounts healthy | [GMAIL_ACCOUNTS.md](GMAIL_ACCOUNTS.md) |
| Sign a profile up on a site with its own email, and the Accounts page | [SIGNUPS.md](SIGNUPS.md) |
| Run Search Traffic campaigns, track clicks/ranks, and tune stealth | [SEARCH_TRAFFIC.md](SEARCH_TRAFFIC.md) |

## Contents

- [Part 1. Getting started (Level 0)](#part-1-getting-started-level-0)
- [Part 2. Profiles](#part-2-profiles) (2.4.1 [Proxies from Mobilerun](#241-proxies-from-your-mobilerun-account), 2.7.1 [A profile on a phone's IP](#271-a-browser-profile-on-a-phones-ip), 2.7.2 [Gmail warm-up on a phone](#272-gmail-warm-up-on-a-phone))
- [Part 3. Profile settings, tab by tab](#part-3-profile-settings-tab-by-tab)
- [Part 4. Warm-up](#part-4-warm-up)
- [Part 5. Synchronizer (mirror one browser into others)](#part-5-synchronizer)
- [Part 6. Settings: licenses, browsers, AI, captcha, Telegram, automation API](#part-6-settings) (6.5.1 [Captcha](#651-captcha), 6.6 [Telegram](#66-telegram))
- [Part 7. Flows: automations without code](#part-7-flows-automations-without-code) (7.16 [The AI flow maker](#716-the-ai-flow-maker), 7.17 [Run Plans](#717-run-plans-many-profiles-in-rounds), 7.18 [New fingerprint or proxy in a flow](#718-a-new-fingerprint-or-proxy-in-the-middle-of-a-flow))
- [Part 8. Scrapers](#part-8-scrapers)
- [Part 9. Lessons, from beginner to advanced](#part-9-lessons-from-beginner-to-advanced)
- [Part 10. Action reference: every action and every setting](#part-10-action-reference)
- [Part 11. Expressions: `{{ }}`, functions and built-in values](#part-11-expressions)
- [Part 12. Keyboard shortcuts](#part-12-keyboard-shortcuts)
- [Part 13. Troubleshooting and FAQ](#part-13-troubleshooting-and-faq)
- [Part 14. Cloud Browsers: hosted browsers, take control, agent runs](#part-14-cloud-browsers)
- [Part 15. Clean Up: delete what Masq doesn't use](#part-15-clean-up)
- [Part 16. Search Traffic: automated search, clicks and analytics](#part-16-search-traffic-automated-search-clicks-and-analytics)

**Other guides:** [Search Traffic (EN)](SEARCH_TRAFFIC.md) · [Hinglish](SEARCH_TRAFFIC.hinglish.md) · [Sign-ups and the Accounts page](SIGNUPS.md) · [Gmail accounts: keep them healthy](GMAIL_ACCOUNTS.md) · [Android and ADB, A to Z (your own phone as a mobile proxy)](ANDROID_ADB.md)

---

## Part 1. Getting started (Level 0)

### 1.1 The five words you need

| Word | Meaning |
|---|---|
| **Profile** | One separate browser identity: its own cookies, history, logins, proxy and fingerprint. Two profiles look like two different computers to a website. |
| **Engine** | The browser a profile runs on: **CloakBrowser**, **Clearcote** (both need a license key), **AliasMode Chromium** or **AliasMode Firefox** (free, no key). |
| **Fingerprint seed** | A number that decides how the profile's browser looks to sites (screen, graphics, fonts and so on). The same seed always gives the same fingerprint. A new seed gives a different browser. |
| **Proxy** | The internet connection a profile's traffic goes through, such as `socks5://user:pass@host:1080`. Empty means your own connection. |
| **Flow** | An automation: a list of steps (Go to, Click, Type, Loop…) that Masq runs in one or many profiles, with human-like mouse and typing. |

### 1.2 Install and first start

Install Masq for your system as [INSTALL.md](../INSTALL.md) explains (macOS `.dmg`, Windows `.exe`/`.msi`,
Linux `.AppImage`/`.deb`/`.rpm`). The first time it starts, Masq downloads the browsers it can use.

![First start: Masq downloads its browsers](images/01-first-setup.png)

1. **What is downloading.** The free AliasMode browsers always download. CloakBrowser and Clearcote download
   too once you have saved a key for them in Settings.
2. **Progress.** Percent done and megabytes. Expect 300 MB to 1 GB. Each browser downloads only once; if you quit
   halfway, the next start carries on where it stopped. If a download fails, the screen offers **Try Again** or
   **Continue Without** (you can still use the browsers that did download).

Every later start, Masq checks for newer browser builds by itself, verifies each download against its published
SHA-256, and deletes the version a new one replaced. A version a profile is still running from is deleted at the
next start instead. The notice after an update says how much space was freed.

### 1.3 A tour of the main window

![The main window](images/02-profiles.png)

1. **All profiles.** The list of every profile. Below it: **Running** (browsers open now), **Warming up**
   (profiles with a warm-up plan) and **Ungrouped**. The number on the right is how many each holds.
2. **Groups.** Your own folders of profiles, such as *Shops* or *Clients*. The **+** makes a new group; hover a
   group and click its **⋯** to rename it, change its colour or delete it.
3. **Automations.** **Flows** (automations), **Scrapers** (data collection), **Accounts** (sign-ups,
   [SIGNUPS.md](SIGNUPS.md)), **Run Plans** (flows on many profiles in rounds, 7.17) and **Schedules** (7.10).
4. **Search.** Finds profiles by name, proxy, tag or note as you type (shortcut ⌘F / Ctrl+F).
5. **Stop All.** Closes every open browser. The number is how many are open.
6. **New Profile.** Makes a profile with the default settings and opens it on its Identity tab (⌘N / Ctrl+N).
   The arrow beside it has more ways to create (Figure 03).
7. **Status.** *Ready* (closed), *Starting* (with what it is doing, such as "Checking the proxy…"),
   *Running*, or *Failed* (hover it to read why). A flame means a warm-up plan is active.
8. **Launch / Stop / Retry.** Opens the profile's browser, closes it, or tries again after a failure.
9. **More (…).** Everything you can do to this one profile (Figure 04).
10. **License keys.** How many CloakBrowser keys are free right now, and the browser versions. Each open
    CloakBrowser profile uses one key.
11. **Settings.** Licenses, browsers and the automation API (Part 6).
12. **Appearance.** Click to switch between light, dark, and following your system.

Below **Network** (Proxies) the sidebar has **Cloud**: **Cloud Browsers** (hosted browsers, Part 14) and
**Phones** (Android cloud phones, 2.7). Under **Storage** is **Clean Up** (Part 15).

Click a column title (**Name**, **Last launched**, **Last run**) to sort by it; click again to reverse.
**Last run** is when a flow or a warm-up last started in the profile, with its name underneath. Sort by it, or by
**Last launched**, to find profiles nobody has used for a while. (The two time columns show when the window is wide
enough; the profile's own page always shows both.)

**Arrange** (beside **Stop All**, when two or more profiles are open) lays the open browser windows out on the screen
Masq is on: **Grid**, **Side by Side** or **Cascade**. During a sync the main window goes first. A window is never made
bigger than the screen its profile claims to have. Windows Masq leaves where they are: AliasMode Firefox (it can't be
moved from outside), and a profile busy with a flow, a recording or a warm-up (moving it would shift what it is about
to click). On Linux with Wayland the system may not let any app place windows.

**Menus and lists by keyboard.** In any open menu or drop-down list (a country, a time zone, a group), type the first
letters of a name to jump to it. A space counts as part of the name while you are typing it. Stop for a moment and
the next letter starts a new search; type the same letter again to go to the next name that starts with it. Flags
and symbols in front of a name are skipped. **Return** or **Space** chooses, the arrow keys move, **Home** and **End**
go to the first and last item, and **Esc** closes the menu.

---

## Part 2. Profiles

### 2.1 Create profiles

**One profile:** click **New Profile**. Masq names it *Profile 1* (or the next free number), puts it in the group
you are looking at, and opens its settings. Change what you need and press **Save Changes**.

**More ways to create:** click the arrow next to New Profile.

![The New Profile menu](images/03-new-profile-menu.png)

1. **New Profile**: one profile, as above.
2. **Create Several…**: many at once (below).
3. **New Group…**: a folder with a name and a colour.

The same menu has **Back Up Everything…** and **Restore from Backup…** (2.6, 6.4).

![Create several profiles](images/06-create-several.png)

1. **Name.** The start of each name: *Profile* gives *Profile 1*, *Profile 2* and so on.
2. **How many.** The number of profiles to make.
3. **Group.** Where they go.
4. **Proxies (optional).** Choose **One per profile** and paste one proxy per line: **How many** follows the number
   of lines, the first profile gets the first proxy, the second the second, and so on. Or choose **Same for all**
   and type one **Proxy for every profile** (every profile uses this one proxy).
5. **Browser.** One engine for all (**Every profile runs on this browser**), or **Mix of browsers**: set how many
   profiles each browser gets; the counts add up to **How many**, and profiles are numbered in that order (for
   example *Profile 1–6 on CloakBrowser, 7–10 on Clearcote*).
   With one profile open or ticked, **Copy settings from "…"** gives the new ones its hardware, behavior,
   compatibility, extensions and start pages (seeds are always new).
6. **Create N Profiles.** Each new profile gets its own random fingerprint seed, so no two look alike.

### 2.2 One profile's menu

![A profile's More menu](images/04-row-menu.png)

1. The **…** menu of a row has: **Open Settings**, **Launch**, **Stop**, **Warm Up…** (Part 4),
   **Synchronize…** (Part 5), **Change Proxy…**, **Change Session ID** (gives a proxy username that has a
   session part, such as `sessid-0123`, a new value, so the proxy hands out a new IP; greyed out when the proxy
   has no session part), **Check Profile…** (2.5), **Change Seed…** (a new fingerprint: sites see a different
   browser), **Clear Data…**, **Back Up…** (2.6), **Move to Group**, **Clone** (same settings, new seed, empty browser data) and **Delete…** (the browser data
   goes to the Trash/Recycle Bin, so you can still recover it).

### 2.3 Work on many profiles at once

Tick the boxes on the left of the rows. A bar appears at the bottom with what you can do to all of them.

![Several profiles ticked](images/05-profiles-selected.png)

1. **Select all / none.** Ticks every profile in the list you are looking at (use search or a group first to
   narrow it).
2. **One row's tick box.**
3. **How many are ticked.** The **×** at the end of the bar clears the ticks.
4. **Launch / Stop** them all. Masq opens as many as your license keys allow and tells you about the rest
   (Figure 17, mark 5).
5. **Warm Up**: one warm-up plan per profile (Part 4).
6. **Synchronize**: mirror one into the others (Part 5).
7. **Clear Data**: choose what to remove from each (Figure 18).
8. **Proxy**: give each a proxy. With several profiles ticked, paste one address per line; they are given out in
   the order the sheet lists.
9. **Change Seed**: a new fingerprint for each one. Masq asks before it does it.
10. **Delete**: asks first; browser data goes to the Trash.

Also on the bar: **Move** (to a group) and **Change Session** (new proxy session for each).

![Change the proxy](images/19-proxy-sheet.png)

1. **Proxy address.** `socks5://user:pass@host:port` or `http://user:pass@host:port`. Leave it empty to connect
   directly.
2. **Change Proxy.** Saves it. A browser that is open uses it from its next launch.

![Clear history and data](images/18-clear-data.png)

1. **Browsing history**: visited pages, typed addresses, shortcuts, site icons.
2. **Cookies and site data**: signs you out of sites (local storage, IndexedDB and service workers too). Other
   switches: cached images and files, passwords and autofill, saved tabs and preview.
3. **Reset everything**: deletes all browser data, as if the profile were new. The seed, proxy and settings stay.
4. **Review…**: shows what will be removed and asks you to confirm. Nothing is removed before that.

### 2.4 The proxy pool

Keep your proxies in one place instead of pasting them profile by profile: **Proxies** in the sidebar.

![The proxy pool](images/44-proxies.png)

1. **Add Proxies**: paste them one per line, as your provider gives them (`socks5://user:pass@host:1080`,
   `http://user:pass@host:8080`, or `host:port`). A line that isn't a proxy is named and nothing is added, so you
   can fix it and try again. Proxies already in the pool are skipped. Each new proxy is checked at once.
2. **What the check found**: the exit IP's **country**, the **exit IP**, the **speed** (how long the check took)
   and **Working** or **Not answering** (point at it for the reason). **Check All** at the top checks every proxy
   again, a few at a time.
3. **Which profile uses it.** A profile uses a pool proxy by having its address.
4. **Free to give out**: working proxies no profile uses. **Fill From Pool** in the **Change Proxy…** sheet (2.3)
   hands them to the selected profiles, from any country or from one country; press **Save** there to keep them.
5. **A mobile proxy** that can get a new IP. **Set Up Change IP…** in the row's menu offers two ways:
   **Provider's link** stores the link your provider gives for a new IP; **My Android phone** is for a proxy running
   on your own phone, which Masq switches to airplane mode or mobile data off and on over ADB
   ([ANDROID_ADB.md Part 10](ANDROID_ADB.md)). Then **Change IP** (in the row's menu, and on the Network tab of a
   profile using that proxy) does it, waits for the proxy to come back and checks it again, showing the old and new
   IP. The link usually carries your provider's key: Masq never shows it in logs.
6. **The row's menu**: **Check**, **Change IP**, **Set Up Change IP…** (**How It Changes IP…** once set),
   **Copy Address** and **Remove from Pool** (takes it out of the pool only; profiles keep their address).

Before every launch Masq makes sure the profile's proxy answers. If it doesn't, the browser isn't opened, so a
profile never browses from your own IP by accident.

### 2.4.1 Proxies from your Mobilerun account

If you have a [Mobilerun](https://cloud.mobilerun.ai) key in **Settings → Licenses** (6.1), its residential proxies
work for profiles too, not only for phones. Masq adds them to the pool as SOCKS5 proxies with their login.

**Add the ones you have**

1. On the **Proxies** page, press **Add from Mobilerun**. The sheet lists the proxies on your Mobilerun account: the
   country, the kind (**Residential**, **Dedicated home IP** or **Mobile**), the login and address, and the status
   (**Active**, **Ends soon**, **Being set up**, **Waiting for payment**, **Ended**, **Failed**, or **In the pool**).
2. The usable ones that aren't in the pool yet are ticked. Click a row to tick or untick it.
3. Press **Add Proxy** (or **Add 3 Proxies**, and so on). Each one goes into the pool and is checked at once. In the
   pool its row shows *Mobilerun* and the name Mobilerun gave it.

**Make a new one**

1. In the same sheet, press **New Proxy…**.
2. Choose the **Country** and the **Kind**:
   - **Residential**: a home IP, billed by traffic from your Mobilerun plan (the sheet shows the price). Press
     **Make Proxy**. Mobilerun sets it up in a minute or two, and Masq adds it to the pool.
   - **Dedicated home IP**: one fixed home IP only you use, paid for every 4 weeks. Press **Buy Proxy**: Mobilerun's
     payment page opens in your web browser. Finish paying there. The button reads **Waiting for Payment…**, and Masq
     adds the proxy as soon as Mobilerun has it ready.
3. You can close the sheet while it waits. The proxy still goes into the pool when it is ready (for a dedicated one,
   when it is paid within 30 minutes). Paid later than that? Use **Add from Mobilerun**.
4. If Mobilerun isn't done in time, the sheet says so and the button becomes **Add It Now**. Press it to try again:
   it takes the same proxy, it doesn't make (or charge for) another.

**Make one for a single profile.** On a profile's **Network** tab, press **New Mobilerun Proxy…** under the proxy
address. It is the same sheet. The new proxy goes into the pool and also into this profile's **Proxy address**. Press
**Save Changes** to keep it. (If you close the sheet before the proxy is ready, it goes into the pool only, and the
profile is left as it was.)

Good to know:

- Mobilerun proxies answer only as SOCKS5. Don't change the address to `http://`.
- Taking a proxy out of the pool (**Remove from Pool**) doesn't cancel it at Mobilerun. Cancel it at
  cloud.mobilerun.ai, under **Proxies**.
- *"Mobilerun has no free proxies of that kind in that country right now"*: try another country, or again later.

### 2.5 Check a profile

**Check Profile…** in a profile's menu, or on its Network tab (save first), opens a hidden, throwaway copy of the
profile (same engine, fingerprint, proxy and location settings, empty browser data) and lists what sites see. The
profile itself can be open meanwhile; nothing is added to its history. It takes up to a minute.

![Checking a profile](images/45-profile-check.png)

| Check | Passes when |
|---|---|
| Proxy | It answers. If it doesn't, nothing else is checked. |
| IP | Sites see the proxy's exit IP, not this computer's. A different IP of the proxy's is a warning (rotating proxies do that; a signed-in profile is safer on a sticky session). |
| Time zone | It is the time zone of the IP's location. |
| Language | It is spoken where the IP is (English passes anywhere). |
| WebRTC | It shows no public address other than the one sites already see. |
| DNS | Names are looked up near the proxy, not by your own internet provider. Use a `socks5://` proxy if this fails. |

1. A check that **passed**, with what was found.
2. A **warning** (or a failure, in red), with what to do about it.
3. **Check Again** runs it once more, after you fix something.

Without a proxy, the check says so and judges the rest against your own connection.

### 2.5.1 Check a profile's Google sign-in

The profiles list has a **Google** column. Without opening anything, it shows for every profile whether a Google
account is signed in there: Masq reads the names of the cookies in the profile's cookie file, never their values.

Press a profile's **Google** button (or **Check Google Sign-in** in its menu, for one or many ticked profiles) to
find out whether the account really works. A hidden copy of the profile's own browser opens, with its own cookies,
fingerprint and proxy. It goes to Gmail and only looks: it never signs in, presses or types anything. It takes about
10–30 seconds, and two profiles are checked at a time. The profile must be closed.

| Shows | Means |
|---|---|
| Working (green) | The inbox opened. The account's email is shown under it. An account without Gmail counts as working when Google's account page opens. |
| Verify (amber) | Google wants you first: "Verify it's you", a phone number, the recovery details, or a question before the inbox. Open the profile and deal with it there. |
| Disabled (red) | Google shows the "account disabled" page. |
| Signed out (red) | The profile had a sign-in, but Google no longer accepts it. Sign in again in the profile. |
| Signed in (grey) | A sign-in is there but hasn't been checked yet, or was made after the last check. |
| No sign-in | Nobody has signed in to Google in this profile. |

Hold the pointer over the button to see the whole answer and when it was checked. Each check opens Gmail from the
profile's proxy, like opening the profile would, so don't check the same account over and over. If Google is
blocking the proxy's IP (its *unusual traffic* page), the check says so and the last answer stays: change the
proxy's IP, then check again.

### 2.6 Back up, restore and move to another computer

![Backing up a profile](images/47-backup.png)

1. Choose **Back Up…** in a profile's **…** menu (on its row or its page). For several at once, tick them and
   right-click one of them: the menu then acts on all the ticked profiles. Close them first: a browser changes
   its files while it is open.
2. Choose a **password** (8 characters or more) and type it twice (1), then **Choose Where to Save…** (2). Masq
   writes one `.masqbackup` file with each profile's settings (seed, proxy, notes, tags, group), browser data
   (cookies and sign-ins, history, site data; caches are left out, the browser rebuilds them), saved logins and
   warm-up. The file is encrypted with your password: without it nobody can open it, Masq included, and there is
   no way to recover a forgotten password.
3. To restore, choose **Restore from Backup…** in the arrow beside **New Profile** (or on the empty profile list),
   choose the file, type the password and press **Restore**. The profiles are made new beside the ones you have
   (a name already used gets *(restored)* after it); their group is matched by name or made.
4. After a restore Masq tells you what didn't come along: extensions that aren't on this computer (add them again
   on the Extensions tab), and a warm-up that was running (it is paused: resume it once the proxy works there).
5. If you quit Masq while a restore runs, it says *Finishing the restore…* and quits once it is done. **Stop and
   Undo It** stops it and takes out what it did so far; **Don't Quit** keeps Masq open. If Masq is closed in the
   middle anyway (Force Quit, a crash, the power going), the next start takes out what the restore had done and
   tells you *A restore was stopped part-way and was undone. Run it again.* Nothing you had before the restore is
   touched.

**Move all of Masq to a new computer**

1. Close every profile.
2. Choose **Back Up Everything…** (in the arrow beside **New Profile**, or **Settings → Backup**).
3. Choose a password, type it twice, then **Choose Where to Save…**. Downloaded browsers aren't in the file (Masq
   downloads them again on the new computer). Unpacked extensions from your own folders aren't in it either.
4. On the new computer, install Masq and choose **Restore from Backup…** *before* you make anything there. A backup
   of everything can only go into a Masq with no profiles, groups, flows, schedules or proxies yet.
5. Everything comes back as it was. Keys you have already typed on the new computer stay, and the backup's keys are
   added to them.
6. Schedules come back turned off and warm-ups paused, so the same accounts aren't driven from two computers at
   once. Turn them on again once the proxies work there and the old computer no longer runs them.

Each profile's browser downloads the first time it opens on the new computer, and its cookies go back in then. If
the backup says *Sign-ins of some profiles stay on this computer*, open those profiles once, then back up again.

On macOS and Windows, Chromium-based browsers lock cookies to the computer they were saved on. A backup restored on
the same computer signs in as before; on another computer, only cookies saved with **Portable cookies** on
(Compatibility tab) carry the sign-ins. The backup tells you which profiles have it off. Turn it on *before*
signing in to the sites you want to move.

### 2.7 Phones: Android cloud phones

**Phones** in the sidebar (under *Cloud*) makes and runs Android phones and iPhones in the cloud, on your own
[Mobilerun](https://cloud.mobilerun.ai) account. Each phone is a real Android system with its own phone model,
carrier and SIM country; you see its screen in Masq and use it with the mouse and keyboard as you would a phone in
your hand. Mobilerun keeps the phones, so they are the same on every computer you use your key on.

First make an API key at cloud.mobilerun.ai under **API Keys** and paste it in **Settings → Licenses → Mobilerun
key** (6.1), then **Save Changes**.

1. **New Phone** asks for a **name**, the **kind** (Android or iPhone) and where the phone goes online:
   - a **country**: Mobilerun gives the phone a home-internet (residential) IP there and sets its location, time
     zone, language and carrier to match. Mobilerun bills that IP by the data the phone uses.
   - or a **proxy** from your pool (2.4): phones take only SOCKS5 proxies with a user name and password. The
     phone's location, time zone, language and carrier follow where the proxy comes out.
   - or neither: Mobilerun's data-centre IP in Europe, with New York time and US English, which apps can notice.

   **Make Phone** opens the new phone's page; it is ready in a minute or two. Mobilerun picks the phone model and
   Android version: its API offers a version choice but didn't keep to it, so Masq doesn't ask.
2. **The list** shows each phone's status: *Starting*, *Running*, *Stopped*, or what Mobilerun is doing with it.
   **Start** and **Stop** are on each row; **Open** (or a click on the row) shows the phone.
3. **The phone's page** shows its live screen. Click and drag on it to tap and swipe, and type with the keyboard.
   Beside it: **What apps see** (phone model, Android version, screen, carrier, SIM country), the **proxy**, when
   it was made, and its Mobilerun id with a copy button.
4. **Delete…** (in **…**) removes the phone at Mobilerun with all its apps and data. It can't be undone.
5. **Many at once:** tick phones in the list (the box at the top ticks them all; Shift-click ticks a run of rows;
   ⌘-click / Ctrl-click a row ticks it too). A bar appears: **Start** starts the stopped ones, **Stop** stops the
   running ones, **Delete** deletes them all after asking once.

**iPhones:** Mobilerun can't stop an iPhone. It runs, at 3 credits a minute (an Android phone uses 1), until you
delete it, so it has no Start or Stop button. Masq shows no "What apps see" for it: Mobilerun reads no
fingerprint from an iPhone. If your Mobilerun account doesn't include iPhones, Make Phone says so.

A running phone uses minutes from your Mobilerun plan, and goes on running when Masq is closed. Stop it when you're
done: a stopped phone keeps its apps and data and uses no minutes. If your minutes run out, Mobilerun refuses to
start phones and Masq tells you so.

**Time left.** The list's **Time left** column shows how long a running phone has before something ends it:
*Until it stops, unused* counts down to Mobilerun's auto-stop, which stops a phone that sits unused (using it, from
a flow or the live screen, starts the count again); *Until Mobilerun deletes it* counts down to a phone's end, when
it has one. It turns orange in the last 5 minutes. A phone's page shows its **Auto-stop** setting (for example
*After 30 min unused · 22 min left*) and, for a phone that stopped this way, *Stopped: It sat unused*. The minutes
left on your Mobilerun plan aren't something Mobilerun shares with apps: **Minutes Left** at the top opens your
Mobilerun account, where **Usage** shows them.

**Auto-stop.** **Change…** beside a phone's **Auto-stop** opens a sheet where you choose when Mobilerun stops the
phone after it sits unused: *Mobilerun default*, *After some minutes unused* (5 to 240), or *Off*. Press **Save**
to change it. *Off* means Mobilerun never stops the phone on its own, so it uses minutes until you stop it. The
**New Phone** sheet has the same choice for an Android phone; Masq sets it as soon as the phone is made. An iPhone
can't be stopped, so it can only use the default or Off.

### 2.7.1 A browser profile on a phone's IP

A phone's page has a **Network** block. Its **Proxy** line says how the phone goes online: the name of its proxy, or
*Mobilerun's own connection* (a phone made without a country or proxy). From here a browser profile can go online
through the very same proxy, so sites see the phone's IP on your computer. Why you would want that, for Gmail
accounts made on a phone, is in [GMAIL_ACCOUNTS.md](GMAIL_ACCOUNTS.md).

**New Profile on This IP**

1. Open the phone's page and **Start** the phone. Mobilerun says which proxy a phone uses only while it runs, so a
   stopped phone's page says to start it instead of showing the button.
2. Under **Network**, press **New Profile on This IP**.
3. Masq puts the phone's proxy into the pool (2.4), then makes a profile called *(phone name) · PC* that uses it, with
   **Match the exit IP** on, and opens it. Rename it if you like.

If Masq can't tell which of your Mobilerun proxies the phone uses, the button reads **New Profile on This IP…** and
opens a list of your proxies. Pick the one whose name matches the phone's **Proxy** line. Masq remembers your choice
for this phone.

The phone and the profile share one IP: if Mobilerun moves the proxy to a new IP, both move together. The profile's
traffic counts against your Mobilerun proxy data. Stop the phone when you're done, don't delete it: deleting a phone
can end a proxy Mobilerun made for it.

When there is no button, the block says why:

- *Masq couldn't read which proxy this phone uses*: press **Try Again** (and check the Mobilerun key in Settings if it
  keeps failing).
- *Masq couldn't find the Mobilerun proxy this phone uses*: the phone's proxy isn't one of your account's usable
  proxies.
- *This phone uses Mobilerun's own data-centre connection*: use **New Profile on a Shared IP** (below), or put it on
  a proxy first.

**New Profile on a Shared IP**

For a phone on Mobilerun's own connection. A profile can't share that data-centre IP, so this does it all in one go:
it gives the phone a home-internet IP and makes a profile on the same IP.

1. **Start** the phone (Mobilerun changes a phone's network only while it runs).
2. Under **Network**, press **New Profile on a Shared IP…**.
3. Choose a **Country**: the account's own country. Masq remembers it for next time.
4. Press **Make Profile**. Masq:
   - makes a new Mobilerun residential proxy in that country, just for this phone, and puts it into the pool (2.4);
   - puts the phone on that proxy (its time zone and language follow the new IP);
   - makes a profile called *(phone name) · PC* on the same proxy, with **Match the exit IP** on, and opens it.

Setting up the proxy can take a minute. The phone and the profile use the one proxy login, so they have one IP and
move to a new one together. The proxy is billed by the data both of them use. The accounts on the phone see its IP
change once: let the phone use the new IP for a few days before you sign in to the account in the profile.

**Put This Phone on a Proxy**

Only for a phone on Mobilerun's own connection. It gives the phone a home-internet IP that a profile can share.

1. **Start** the phone (Mobilerun changes a phone's network only while it runs).
2. Under **Network**, press **Put This Phone on a Proxy…**.
3. Choose one:
   - **Proxy**: a SOCKS5 proxy with a login from your pool, not used by another phone. This is the better choice: one
     proxy of its own per phone. **Proxies → Add from Mobilerun** makes one (2.4.1).
   - **Or a country**: Mobilerun picks a home-internet IP there and bills it by the data the phone uses. It may give
     phones in the same country the same proxy, so afterwards check that each phone's **Proxy** line shows a
     different name.
4. Press **Put on Proxy**. The phone's time zone and language follow the new IP, and **New Profile on This IP**
   appears.

The accounts on the phone see its IP change. Do it once, in the account's own country, and don't change it again.

### 2.7.2 Gmail warm-up on a phone

Android phones have a **Gmail warm-up** block on their page. Once a day, at a time between 9:00 and 21:30 on the
phone's own clock, Masq starts the phone, opens the Gmail app, looks down the inbox, reads a mail or two (unread ones
first), and stops the phone again. It is for the weeks a new account stays on the phone it was made on. What it does
and why is in [GMAIL_ACCOUNTS.md](GMAIL_ACCOUNTS.md).

**Start it**

1. Sign in to the Gmail app on the phone yourself. Masq never signs in.
2. On the phone's page, under **Gmail warm-up**, leave **Keep it up every few days after 14 days** ticked if you want
   it to go on after the 14 days.
3. Press **Start Gmail Warm-up**. The first session is a few minutes away, or in the phone's next morning.

Masq learns the phone's time zone in its first session; until then it goes by this computer's clock.

**Follow it**

- **Status**: *Day 3 of 14*, *Upkeep*, *Paused*, *In a session now*, or *Held* with the reason.
- **Next session**, **So far** (sessions and mails read) and **Last session**.
- **Run Now** runs a session at once. A stopped phone is started and stopped again afterwards; a phone that is
  already on is left on.
- **Pause** stops the sessions until you press **Resume**.
- **…** has **Turn Off Upkeep After 14 Days** (or **Keep It Up After 14 Days**) and **Stop Warm-up**.

After 14 days, with upkeep on, a session comes every 2 to 4 days. With upkeep off the warm-up ends there (*Done: 14
days*).

**When it waits, holds or pauses**

- **The phone is on** when a session is due: Masq leaves it alone (you may be using it) and asks again 30 minutes
  later. **Run Now** doesn't wait.
- **2 phones are already in a session**, or a flow is running on this phone: the session waits 20 minutes.
- **Held** (*Gmail is signed out*, *Google wants a check*, *the account is disabled*, *no Gmail app*): no more sessions
  until you act. Do what the phone asks yourself, in its live screen, then press **Try Again**.
- **A session couldn't run** (no minutes left, Mobilerun busy): it is tried again an hour or two later. After 3 in a
  row the warm-up pauses, and the block shows the last reason.
- **Masq was closed** when a session was due: the session is moved to the next good time, not run at night.

Each session uses a few Mobilerun minutes and some proxy data. Masq must be open for sessions to run. Deleting the
phone deletes its warm-up too. iPhones have no Gmail warm-up: Mobilerun can't stop an iPhone between sessions.

Masq keeps the key on this computer and talks to Mobilerun itself; the phone screen gets only a short-lived pass
for one connection. Flows can run on phones (Part 7.15), and Android
phones have a Gmail warm-up of their own (2.7.2). Sync doesn't drive them yet.

---

## Part 3. Profile settings, tab by tab

Click a profile's name (or **Open Settings** in its menu) to open it.

**Masq never saves by itself.** Every change waits in a draft until you press **Save Changes** (⌘S / Ctrl+S).
**Revert** throws the changes away. If you leave the page or close the window with unsaved changes, Masq asks
first. A profile that is open uses saved changes the next time it launches.

### 3.1 Identity

![Identity tab](images/07-profile-identity.png)

1. **Profiles.** Back to the list.
2. **Tabs.** Identity, Network, Hardware, Behavior, Compatibility, Extensions, Warm-up, Logins, Data. A dot on a tab
   means it has unsaved changes.
3. **Browser.** The engine. CloakBrowser and Clearcote need a key (each open profile takes one); AliasMode
   Chromium and Firefox are free. The card says whether it is installed or how big the download is.
4. **New Seed.** Picks a new fingerprint seed. Do this only when you want sites to see a *different* browser:
   logins tied to the old fingerprint may ask you to verify again. You can also type a seed.
5. **Group.** Which folder the profile is in.
6. **Tags.** Short coloured labels (*Warmed*, *VIP*). Pick a colour, type the tag, press **Add**. Search finds
   tags, and flows can read them as `{{ profile.tags }}`.
7. **Notes.** Free text for yourself; search finds it too, and flows can read it as `{{ profile.notes }}`.
8. **What sites see.** A summary of the identity: browser, network, time zone, language, screen, graphics, seed.
9. **Automation endpoint.** While the profile runs with the API turned on (Part 6), this is its CDP address for
   Playwright or Puppeteer. The copy button puts it on the clipboard.
10. **Launch / Stop** (or **Save and Launch** when there are unsaved changes).

### 3.2 Network

![Network tab](images/08-profile-network.png)

1. **Why the last launch failed**, with **Save and Try Again**.
2. **Proxy address.** The same formats as above.
3. **New Session.** Changes the session part of the proxy username for a new IP (for providers that use one).
4. **Test Proxy.** Connects through it and shows the exit IP and where it is.
5. **Match the exit IP.** On: the time zone and language follow where the proxy exits (or your own IP without a
   proxy). Sites compare these with your IP, so leave it on unless you have a reason.
6. **Time zone and Language.** Set them by hand when Match the exit IP is off (`America/New_York`, `en-US`).
7. **Unsaved changes** counter, 8. **Revert**, 9. **Save Changes**, 10. **Save and Launch**.

Also on this tab: **Change IP** when the profile's proxy is a pool proxy with a change-IP link (2.4), and the
**Check** panel with **Check Profile…** (2.5).

**New Mobilerun Proxy…** (under the proxy address) asks your Mobilerun account for a new proxy in a country you
choose and puts it here (2.4.1). Press **Save Changes** to keep it.

### 3.3 Hardware

![Hardware tab](images/09-profile-hardware.png)

1. **Screen resolution.** The monitor size sites see. The window itself can be any size. AliasMode Firefox
   offers only sizes that exist among real devices in its data; for Clearcote the seed decides the screen.
2. **GPU.** *Matched to seed* is the safe choice. *Custom* lets you type a graphics card.
3. **WebGL vendor and renderer.** Only with Custom. A card that doesn't match this computer can be detected, so use
   it only if you know you need it.

### 3.4 Behavior

![Behavior tab](images/10-profile-behavior.png)

1. **Human-like input.** Automated mouse movement, typing and scrolling get natural timing and curves.
2. **Pace.** *Normal* or *Careful, slower*.
3. **Open when Masq starts.** Launches this profile each time you open Masq.
4. **Restore tabs from last time.** Reopens the tabs that were open when the profile last closed. Closing the
   browser window directly is fine: the next launch never shows Chromium's "Restore pages?" message.
5. **Keep a preview screenshot.** Captures the page every 30 seconds while it is open.
6. **Start pages.** Opened at launch when there are no tabs to restore. 7. **Add Page** adds one.

### 3.5 Compatibility

![Compatibility tab](images/11-profile-compatibility.png)

1. **Allow third-party cookies.** Needed by many sign-in, single sign-on and verification flows.
2. **Transparent proxy connection.** A stronger mode that hides proxy traces. Needs an `http://` proxy with a
   username and password.
3. **Portable cookies.** Lets logins move with this profile to another computer. Only cookies saved while it is on
   are portable, so turn it on before signing in.
4. **Default search engine.** A choice made inside the browser's own settings wins.

### 3.6 Extensions

![Extensions tab](images/12-profile-extensions.png)

1. **Chrome Web Store.** Paste an extension's address from the store (or its 32-letter ID) and press **Add**.
   Masq downloads it once into its own library and switches it on for this profile.
2. **Your library.** Every extension added from the store, for every profile. Switch one on to load it in this
   profile, off to stop. Adding a link that is already in the library downloads nothing.
   The **⋯** menu beside an extension has **Update** (fetches the store's newest version into the same folder, so
   every profile keeps it and its settings) and **Remove from Library…** (deletes it and takes it out of every
   profile). Close the profiles whose browsers use an extension before updating or removing it.

   **Updates.** Masq looks for newer versions in the store when it starts and every six hours. It only looks: it
   never updates on its own, because a new version can ask for new permissions. An extension with a newer version
   shows *1.2.3 available* beside its version, and its **⋯** menu reads **Update to 1.2.3**. Below the list,
   **Check for Updates** looks again now, and **Update All** (or **Update**, for one) updates every extension that
   has a newer version, one after another. One that an open browser is using is skipped and named; the others
   still update.
3. **Unpacked folders.** Your own unpacked Chrome extension folders, loaded every launch. Type a path and
   **Add Path**, or
4. **Choose Folder…**.
5. **Launch arguments.** Extra Chromium switches such as `--disable-features=Translate`. For advanced use; a
   wrong switch can stop the browser from starting.

### 3.7 Warm-up tab

Start a warm-up for this profile, or follow the one that is running: where it stands, what it has built, who the
profile is, its schedule and what it did. See Part 4.

### 3.8 Data

![Data tab](images/14-profile-data.png)

1. **Clear…**: the Clear history and data sheet for this profile.
2. **Import…** cookies: JSON (Playwright or EditThisCookie format) or Netscape `cookies.txt`.
3. **Export…** cookies, in the same formats.
4. **Data folder.** Where this profile's browser data lives; the button copies the path.
5. **Clone**: a copy of the saved settings with a new seed and empty browser data.
6. **Delete…**: the browser data goes to the Trash, so you can still recover it.

### 3.9 Logins

The accounts this profile signs in to, kept with it.

![Logins tab](images/46-logins.png)

1. **Add Login**: the **site** (its address, like `example.com`; `https://www.example.com/login` is kept as
   `example.com`), the **username or email**, the **password**, the **2FA secret** and a **note**. The 2FA secret
   is the line of letters and digits a site shows under "can't scan the code?" when you turn on an authenticator
   app, or the `otpauth://` link inside its QR code. Nothing is stored until you press **Save**. One login per
   site per profile.
2. **Show** the password (it is dots until you ask).
3. **Copy** the password.
4. The **live 2FA code** and the seconds it has left. Click it to copy it.
5. **…**: **Edit…** (a saved password or 2FA secret is kept unless you choose **Change or Remove**; left empty,
   it is removed), **Copy Username** and **Delete…** (asks first).

In flows: `{{ logins["example.com"].username }}`, `.password` and `.code` (the 2FA code at the moment it is read).
Use them in *Type text*. Passwords and codes are shown as ••• in run logs and typed exactly.

Passwords and 2FA secrets are stored encrypted. The key is kept in the macOS Keychain or the Windows Credential
Manager (the first time, the system may ask whether Masq may use it: choose **Always Allow**); on Linux it is a
file only your account can read. Deleting a profile deletes its logins. A backup (2.6) carries them.

---

## Part 4. Warm-up

A new profile has no history, which some sites find suspicious. A **warm-up** makes the profile a resident of the
country its proxy exits in. For weeks it browses as someone living there does, in that country's language and at
its own local hours, so the profile builds the history and cookies of an ordinary person from there. A Greek
profile reads Greek news and hears Greek music; it never draws from another country's lists.

**Start one:** tick profiles and press **Warm Up** (or a profile's menu → **Warm Up…**).

![Start a warm-up](images/15-warmup-sheet.png)

1. **Build.** 7, 14 or 21 days; 14 unless you change it. Sessions happen at the profile's local hours, 1 to 3 a
   day. It starts gently (one short session a day for the first two days), takes the odd day off, and on days off
   it starts later and browses longer.
2. **Upkeep.** On unless you switch it off. After the build, 2 or 3 short sessions a week keep the profile alive
   for as long as you leave it on. Each session uses a license key while it runs.
3. **Sites to visit (optional).** From day 3 the warm-up also visits these sites logged out, for example the
   platform you will use the profile on. Type an address and **Add Site**.
4. **Start Warm-ups.** Each profile gets its own person and its own schedule.

Under **Upkeep** the sheet has **Persona** (optional): what the profile is into beyond where it lives, made once
with AI from a description of the person (4.6). Then it has **Social accounts** (optional): Gmail, Facebook,
Instagram, X, TikTok, YouTube, LinkedIn, Reddit, Pinterest and Threads. Click an account to turn it on. Turn on only
accounts you have already signed in to in that profile (4.4). Unlike *Sites to visit*, they are used from the first
day.

The same options are on a profile's **Warm-up** tab, with **Start Warm-up** to start it for that one profile.

### 4.1 Who the profile becomes

Masq reads the country of the proxy's exit IP and gives the profile a person who lives there. The person is fixed
by the profile's seed, so it is the same in every session, and two profiles in one country are two different
people with different histories.

- **Languages.** The country's own, by how many people there speak each: a profile in India reads Hindi or
  English, one in Switzerland German, French or Italian.
- **Interests.** The local news, plus two to four of: sport, entertainment, technology, world news, business,
  health, science, cooking, travel, games, cars, fashion.
- **Regular sites.** 4 to 8 of the country's own news sites, chosen in the first session from what that
  country's papers are running. The profile keeps going back to them. Google News has an edition for 72 of the
  209 countries. In the other 137 (Denmark and Croatia among them) Masq finds the sites by the country's own web
  ending (.dk, .hr): they are always the country's own, but there can be fewer than four and not all are
  newspapers. Eleven countries get no regular sites, because nothing local can be found that way: Kosovo,
  Eritrea, Antigua and Barbuda, Belize, Laos, Somalia, Tonga, Samoa, St Vincent and the Grenadines, the British
  Virgin Islands and the Turks and Caicos Islands.
- **Shops.** One or two of the country's big online shops (known for 79 countries).
- **Search engine.** Picked by how the country searches: Google, Bing, DuckDuckGo, Yahoo! JAPAN (Japan), Naver
  (South Korea) or Seznam (Czechia). Yandex is not supported; profiles in Russia and its neighbours search with
  Google or Bing.
- **Music.** The country's own most-played chart decides what it watches on YouTube, and each profile keeps to a
  few artists of its own.

Masq knows 209 countries. A profile in a country it doesn't know still uses that country's own trending searches
and Wikipedia list, in the browser's language.

### 4.2 What a session does

- **Goes to its regular sites:** the front page, then a story or two by the links on it.
- **Looks something up:** a story from the news it follows, the weather where it lives, a recipe, a pastime, or
  what the country is searching for. It opens a natural result, sometimes two in tabs of their own, and now and
  then searches again in other words or goes on to the next page of results.
- **Watches** one to three videos on YouTube.
- **Looks round a shop:** its front page and a few of its pages. Never the basket.
- **Reads Wikipedia:** something the country is reading that day.
- **Visits your sites**, logged out, from day 3.
- **Uses your social accounts**, if you turned any on (4.4).
- **Follows its persona's interests**, if it has one (4.6): its searches and YouTube searches, and its sites.

A morning is mostly the regular sites; an evening or a day off has more video and more shops.

**Pop-ups.** When a pop-up covers the page (a newsletter sign-up, an offer, a "before you go" box), the warm-up
closes it as a person does: it looks at it for a moment, then presses its close button, or else presses Escape. It
tries a few times on a page at most. Cookie banners, bot checks and ads are never touched this way. **Browse like a
person** and **Warm up a social account** in flows close pop-ups the same way.

**What it never does:** solve CAPTCHAs or bot checks (it leaves the site), click ads or sponsored results, log in,
sign up, fill in forms, buy, post or download, or open adult or gambling pages. Social accounts you turn on are used
only as you left them signed in, and only to look (4.4).

### 4.3 Follow it

On the profile's Warm-up tab:

![The Warm-up tab](images/13-profile-warmup.png)

1. **Where it stands.** The day of the build and the sessions done, and when the next session is (in their time
   and yours). After the build the title reads *Keeping it up*.
2. **Run Next Now.** Starts the next session at once.
3. **Pause** the plan (resume it later), 4. **Stop** it.
5. **Upkeep.** Turn it off and the warm-up ends with its build; turn it on (also after the build has finished) and
   it carries on from where it is.
6. **What it has built.** The five things a profile needs before Masq calls it warmed, each with how much there is
   and how much is needed:

   | Needed | How much |
   |---|---|
   | Days browsed | 4 |
   | Days since its first visit | 5 |
   | Sites | 12 |
   | Return visits (to a site it had been to in an earlier session) | 4 |
   | Searches a search engine answered | 1 |

   Under them: videos watched, how many sites have set cookies, bot checks met, refusals, and the kinds of cookie
   it holds (search, video, advertising, social, shopping). When all five are met the profile gets the tag
   **Warmed**; until then a note says what is still to come. Running out of days earns nothing by itself.
7. **Who it is.** Where it lives, what it reads and follows, its search engine, its regular sites and shops, and
   its habits.
8. **Schedule.** The last few sessions and the next ones: day, time in the profile's zone, length, and whether it
   is Done, Planned or Skipped (with why). **Show all** lists every session.

Two more rows on this tab:

- **Keeps going on a new IP** (or **Pauses on a new IP**), under **Upkeep**, with **Turn Off** / **Turn On**.
  What it does is in 4.5.
- **Social accounts**, under *What it has built*: how each account the warm-up uses is doing (4.4).

Below the schedule, **Activity** lists what it did, most recent first: searches, visits, links followed, videos,
pop-ups closed, social accounts used, IP changes, and every bot check it walked away from. Each day starts with its
date as a heading; the rows show only the time (hover a time to see the day too). Problems show in orange: *Refused
by site*, *Skipped a bot check*, *IP changed*, *Signed out*, *Identity check*, *Account disabled*, *Problem*.

Good to know:

- Masq must be open for sessions to run. A session more than three hours late is skipped, not run at an odd hour.
- While you have the profile open, or a flow is using it, its session waits.
- **If the IP is the problem, Masq says so.** When sites keep refusing the proxy's IP or putting bot checks in
  front of it, or no search engine accepts it, a warning appears in *What it has built*. Warm-up cannot mend a
  bad IP: try another proxy.
- If the proxy's exit IP changes to another IP in the same country, the warm-up carries on with it (rotating and
  mobile proxies do this). A move to another country, or to an IP whose country can't be told, pauses it and says
  why (4.5). A profile that warms up a Gmail account pauses on any new IP. Three sessions in a row that cannot run
  (an expired proxy, for example) pause it too, with the reason.
- A build that ends before the profile is warmed says what is short. Turn on **Upkeep** to carry on from there.
- SOCKS4 proxies are not supported by warm-up; use SOCKS5 or HTTP.

The sidebar's **Warming up** list shows every profile with a plan.

### 4.4 Social accounts and Gmail

A warm-up can also use the profile's own social accounts, so a new account is used a little every day, as a new
member uses it. It only looks. It never signs in for you.

**Set it up**

1. Launch the profile and sign in to each account yourself. Close the profile.
2. Start the warm-up with those accounts turned on under **Social accounts**.

   Already warming up? On the profile's **Warm-up** tab, under **Social accounts**, press **Add Social Accounts**
   (or **Change**), click the accounts on or off, and press **Save**. The change counts from the next session.

**What a visit does:** each session spends a few minutes on one to three of the accounts, more as the days go on.
It opens the site's home feed, scrolls it and reads, watches the videos it plays, opens a post now and then and
comes back, and sometimes searches with the site's own search.

**What a visit never does:** like, react, follow, subscribe, join, comment, reply, share, repost, save, vote, post,
or send a message or a friend or connection request. It never opens messages, settings, stories or ads, and never
types. A sign-in page or an identity check ("confirm it's you") ends the visit, and the tab says so. A bot check is
left alone, as everywhere in warm-up.

**Gmail.** A visit opens the inbox, looks down it, opens a mail or two (unread ones first), reads it and goes back to
the inbox. It never sends, replies, forwards, deletes, archives, stars or labels a mail, and never opens a link, an
attachment or a picture in one. Gmail has stricter rules than the other accounts:

- **Any new IP pauses the warm-up**, even one in the same country (switching Wi-Fi does this). The row reads
  **Pauses on a new IP** and can't be turned off. The IP is also checked just before Gmail opens: if it changed
  during the session, Gmail isn't opened and the session ends.
- **At most 2 at once.** No more than 2 profiles warming up Gmail are in a session at the same time. The others are
  postponed (the schedule says why) and tried again a little later.
- **Held after a check.** When Google wants you to confirm the account, or shows it disabled, Masq stops opening
  Gmail in that profile. The rest of the warm-up goes on.

Day-by-day amounts and advice for new Gmail accounts are in [GMAIL_ACCOUNTS.md](GMAIL_ACCOUNTS.md).

**Follow it:** the **Social accounts** panel on the Warm-up tab shows each account:

| It says | What to do |
|---|---|
| *Not visited yet* | Nothing. |
| *3 visits, 12 min* (for example) | Nothing: all is well. |
| *Signed out: sign in to it in this profile* | Launch the profile and sign in. The next session tries again. |
| *Wants you to confirm the account* | Launch the profile and confirm it yourself. The next session tries again. |
| *Google wants you to confirm it. Do that in this profile, then Try Again* | Gmail is held. Launch the profile, do what Google asks, close the profile, then press **Try Again**. |
| *Google shows it disabled. Appeal from this profile only, then Try Again* | Gmail is held. Appeal from this profile only. Press **Try Again** after Google gives the account back. |
| *Trying again at the next session* | You pressed **Try Again**: Gmail is opened again from the next session. |

### 4.5 When the exit IP changes

Rotating and mobile proxies hand out a new IP every so often. The row **Keeps going on a new IP** on the Warm-up
tab decides what happens. It is on for every new warm-up.

- **On** (**Keeps going on a new IP**): a new IP in the profile's own country is taken on, and the session runs.
  Activity shows *New IP*.
- **Off** (**Pauses on a new IP**): any new IP pauses the warm-up.
- **Gmail:** with Gmail turned on, any new IP pauses it, whatever the setting (4.4).

Whatever the setting, the warm-up pauses when the new IP is in another country, or in a country that can't be told.
The profile's sites, language and clock belong to its own country. Activity shows *IP changed*, and the tab says
what happened and what to do:

- **Same country, or a country that can't be told:** press **Resume** to carry on with the new IP. If the IP
  shouldn't have changed, fix the proxy first.
- **Another country:** give the profile a proxy in its own country, then press **Resume**. Or **Stop** the warm-up
  and start a new one with **New Warm-up**: the profile then becomes a resident of the new country.
- **Gmail:** if the new network is now the profile's usual one, press **Resume**. If not, go back to the usual
  network first.

### 4.6 Persona (custom warm-up with AI)

Without a persona, a warm-up profile is an ordinary resident of its country: local news, weather, the local chart.
A **persona** adds what the person is into. Example: a 28-year-old in Austin who fishes Texas lakes and follows F1.
The profile then also searches for lures and race results, watches fishing videos and reads fishing and F1 sites,
day after day, so its history and cookies look like a fan's.

A persona is made **once** and kept as a template. Any number of warm-ups can use it. No AI runs while a warm-up
does.

**Make one**

1. In the warm-up sheet (or a profile's **Warm-up** tab), under **Persona**, press **New Persona**.
2. Under **Who is it?**, describe the person in a sentence or two: age, where they live, what they're into. Say
   the place so the searches fit it (a Texan searches Texan lakes, a Berliner German shops).
3. **How much of each session:** **Light** (about a third), **Balanced** (about half, the default) or **Strong**
   (most). The rest is the ordinary local browsing.
4. Press **Make with AI**. Masq sends one request to Claude with your own API key (Settings → AI). It usually costs
   a few cents and takes under a minute. Only the description is sent: no profile, proxy or history.
5. Check what Claude wrote. Each interest has a name, how much of their time it takes (**Some**, **A lot**,
   **Most**), its **Searches**, its **YouTube searches** and its **Sites** (one per line, sites as `example.com`).
   Change anything, add or remove interests (8 at most), or press **Make Again**.
6. Press **Save**. Masq looks each site up. If a name doesn't exist (AI sometimes makes one up), it says so: press
   **Remove It** / **Remove Them**, or **Keep**.

No API key? Press **Ready-made** and pick a country, then a person (160 ordinary people in 32 countries, made
with Claude for Masq). It fills in everything, with no API key and no request. Change anything, then **Save**. Or
press **Fill In Myself** and type the interests yourself.

**Use one:** choose it in the **Persona** menu before you press **Start Warm-ups**. **Edit** changes the chosen one.
For a warm-up already running, the tab's **Persona** panel shows it: who it is, its interests, and any sites left
out. **Change** (or **Choose a Persona**), pick one or **None**, then **Save**. It counts from the next session.

A warm-up keeps its own copy of the persona. Editing or deleting the template later doesn't change warm-ups that
are already running. To give a running warm-up the new version, choose the persona again under **Change**.

**Rules it keeps**

- The same rules as all of warm-up (4.2): it never signs in, posts, buys or clicks ads, and it leaves bot checks
  alone.
- Its searches and sites go through warm-up's filter: an adult or gambling word or site in a persona is never used.
- A persona site that refuses the proxy's IP, shows a bot check or doesn't answer twice is left out of that warm-up.
  Activity shows *Left out a site*, and the **Persona** panel lists it.
- Activity shows its site visits as *Visited an interest site*.
- Personas are part of **Back Up Everything**.

---

## Part 5. Synchronizer

The synchronizer repeats what you do in one browser (the **main window**) in other profiles' browsers at the same
moment: clicks, typing, scrolling, tabs and addresses. Use it for the same manual task in many profiles.

**Start:** tick the profiles and press **Synchronize**.

![Choose the main window](images/16-sync-sheet.png)

1. **You act here.** The main window: the profile you will use yourself.
2. **Opens, follows.** The others open if closed and copy you.
3. Every engine can take part, AliasMode Firefox too, as the main window or following it.
4. **Start Sync.** Every follower window is resized to match the main one. Masq can't resize an AliasMode Firefox
   window, so a Firefox follower keeps its own size: its clicks still find the same button or link, and other points
   (moves, scrolling, presses inside a frame) are scaled to its window. Giving it the main window's screen size makes
   them land exactly.

![A sync running](images/17-sync-running.png)

1. **Mirroring** bar: who leads and how many follow.
2. **Follower chips.** Click one to pause or resume just that follower.
3. **Match Main Window.** Opens the same tabs and pages in every follower as in the main window, if they drifted.
4. **Stop Sync.** Stops mirroring; every browser stays open.
5. A notice when not all could open (here every license key was in use).

To see every synced window at once, use **Arrange → Grid** at the top of the list (Part 1.3).

Identical actions at the same moment on the same site can link the profiles to each other in the site's eyes, so
use sync for tasks where that doesn't matter.

---

## Part 6. Settings

Settings is a page in the main window (sidebar, bottom). Like everything else it waits for **Save Changes**.

### 6.1 Licenses

![Settings, Licenses](images/20-settings-licenses.png)

1. **Tabs:** Licenses, Browsers, AI, Automation API, Backup.
2. **A CloakBrowser key.** Each open CloakBrowser profile uses one key, so 3 keys = up to 3 at once.
3. **Its plan**, or *Invalid* when the server refuses it (that key is then skipped).
4. **What it is doing**: *In use by Shop A*, *Available* or *Skipped*. The **⊖** removes the key.
5. **Paste another key** here, or several at once (one per line, or separated by spaces or commas). The eye shows or
   hides what you type. Then press
6. **Add**.
7. **Clearcote keys.** One seat per free key, the plan's number on Pro. When a key is busy on another computer,
   the next one is used.
8. **Save Changes.** After saving a new key, Masq downloads that browser if it isn't there yet.

AliasMode profiles need no key at all.

**Mobilerun key** (below the browser keys) is for Phones (2.7): one key from cloud.mobilerun.ai, hidden unless you
press **Show**. The **⊖** removes it.

**Clearcote API key** (below the Mobilerun key) is for Cloud Browsers: one key from clearcotelabs.com under
**Dashboard → API keys**. It starts with `cc_live_`. It is not one of the Clearcote license keys above (those start
with `cc_lic_`). Hidden unless you press **Show**; the **⊖** removes it.

### 6.2 Browsers

![Settings, Browsers](images/21-settings-browsers.png)

1. **Ready**: this engine is installed (with its version).
2. **Download**: get it now instead of at the next start.
3. **Release channel** for CloakBrowser: *Stable*, or *Preview* for new builds first.
4. **Python interpreter.** Only for development builds that run without the bundled runner.
5. **Delete the cache when a profile closes** (off at first). Each time a profile's browser closes, whether you
   close it, a flow or a warm-up does, or it stops by itself, Masq deletes its cache: the copies of pictures,
   scripts and other files that make pages open faster, the same as **Clear…** → cached images and files. Cookies,
   sign-ins, history, passwords, open tabs and extensions stay. Sites load a little slower the next time, as on a
   first visit. Press **Save Changes** to turn it on.
   - A cache left behind because Masq quit (or the Mac shut down) with profiles open is deleted the next time Masq
     starts.
   - A profile you open while its cache is being deleted waits a moment for that, then opens.
   - The short hidden browsers that read a closed profile's cookies or check its Google sign-in don't count as
     closing it.

A browser no profile uses can be deleted on the **Clean Up** page (Part 15). Masq then stops downloading it at each
start until a profile uses it again; **Download** here gets an AliasMode one back at once.

### 6.3 Automation API

Start and stop profiles and run flows from your own scripts, then drive the browsers with Playwright or Puppeteer.

![Settings, Automation API](images/22-settings-api.png)

1. **Turn on the local API.** It listens on `127.0.0.1` only (this computer). Profiles started while it is on
   expose a CDP endpoint.
2. **Port.** Default 35100.
3. **Access token.** Every request needs `Authorization: Bearer <token>`. Copy it with the copy button; the
   circle arrow makes a new one (old scripts then stop working).
4. **Example** commands.

| Request | What it does |
|---|---|
| `GET /v1/profiles` | Lists profiles. |
| `GET /v1/profiles/{id}` | One profile, with all its settings. |
| `POST /v1/profiles` | Makes a profile. Body: any settings by their names in `GET` (`name`, `proxy`, `engine`, `group_id`, `tags`, `notes`, `timezone`, …); the rest are the defaults, with a new random seed. Answers `201` and the profile. An unknown name is refused with `400`. |
| `PATCH /v1/profiles/{id}` | Changes only the settings in the body. An open browser uses them from its next launch. |
| `DELETE /v1/profiles/{id}` | Closes it if it is open and deletes it; its browser data goes to the Trash. |
| `POST /v1/profiles/{id}/start` | Launches it; the answer has `cdp_ws` (AliasMode Firefox has no CDP endpoint; run Masq flows in it instead). |
| `POST /v1/profiles/{id}/stop` | Closes it. |
| `POST /v1/profiles/{id}/check` | Runs Check Profile in a hidden throwaway copy and returns its leak/IP/DNS report. |
| `GET /v1/proxies` | Lists the proxy pool with each entry's last check and `used_by` profiles. |
| `GET /v1/flows` | Lists flows. |
| `POST /v1/flows/{id}/run` | Runs a saved flow. Body: `{"profile_ids": [...], "vars": {...}, "rows": {"<profile id>": {...}}, "concurrency": 2, "keep_open": false}`. Answers `{"run_id": "..."}`. |
| `GET /v1/runs/{id}` | A run's state, per profile, with outputs. |
| `POST /v1/runs/{id}/stop` | Stops a run. |
| `GET /v1/schedules` | Lists saved schedules, next-due first. |
| `POST /v1/schedules` | Creates a schedule for a `flow_id` or `plan_id`. Answers `201`. |
| `GET /v1/schedules/{id}` | One saved schedule. |
| `PUT /v1/schedules/{id}` | Replaces a saved schedule (keeps `last_run`). |
| `PATCH /v1/schedules/{id}` | Changes only the schedule settings in the body (e.g. `{"enabled": false}`). |
| `DELETE /v1/schedules/{id}` | Deletes a saved schedule. |
| `GET /v1/warmups` | Lists warm-up plans and their status/progress reports. |
| `GET /v1/warmups/{profile_id}` | Reads one profile's warm-up status and progress report. |

```sh
TOKEN=...            # from Settings → Automation API
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:35100/v1/profiles
curl -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:35100/v1/profiles/<id>/start
# → {"cdp_ws": "ws://127.0.0.1:…/devtools/browser/…", ...}
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"profile_ids": ["<id>"], "vars": {"limit": 40}}' \
     http://127.0.0.1:35100/v1/flows/<flow id>/run
```

```python
# Drive a started profile with Playwright
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(cdp_ws)     # cdp_ws from /start
    page = browser.contexts[0].pages[0]
    page.goto("https://example.com")
```

### 6.4 Backup

The **Backup** tab is for moving the whole of Masq to another computer.

- **Back Up Everything…** writes one password-locked file with everything in this Masq: the profiles with their
  cookies, sign-ins and history, groups, flows and schedules, run history, proxies, warm-ups, saved logins,
  extensions and settings. It is also in the arrow beside **New Profile**.
- **Restore from Backup…** restores a backup of some profiles (2.6) or of everything. A Telegram bot in the backup
  comes over turned off, with its token and linked accounts, because two computers can't read one bot: turn it on
  in **Settings → Telegram** once the old computer no longer runs it.

### 6.5 AI

The **AI** tab sets up the AI flow maker (7.16) and the **Ask AI** step (Part 10). Both use Claude with **your own
API key** unless you choose another AI for them (**Other AIs** and **Which AI does what**, below): Anthropic bills
your account for what Claude does.

- **Claude API key.** Make one at platform.claude.com, under **API Keys**, and paste it here (it starts with
  `sk-ant-`). **Save** asks Claude whether it takes the key (this costs nothing): an expired or deleted key, or a
  model the key can't use, is caught then. Masq keeps it on this computer and sends it only to Anthropic. It never goes into a log or a run's
  history. A **Back Up Everything** file carries it with your other settings, inside that password-locked file.
- **Model.** Claude Opus 5.5 (the default) suits most flows and is the safest on hard sites. Claude Sonnet 5.5
  built everyday flows (forms, sign-ins, lists, pages that load more) as well as Opus in Masq's tests, for about a
  third of the cost: a good choice to save money. Claude Fable 5.2 is the most capable and costs twice as much.
  Claude Haiku 5.5 is the cheapest: fine for **Ask AI** steps and simple flows, but it often misses things when it
  builds harder ones.
- **How careful.** More careful thinks longer before each part of its work: slower and dearer, but better on hard
  sites.
- **Spend limit per chat** (US dollars, default 5). A chat stops when it reaches it and shows **Keep Going**.
  Leave it empty for no limit. The chat's cost so far shows at its top.
- **Ask before using a browser** (on by default). The AI asks you before it opens a profile's browser or tries
  steps in it.
- **Other AIs.** **Add an AI** adds OpenAI (ChatGPT), Google Gemini, xAI Grok, DeepSeek, Mistral, Groq, OpenRouter,
  Ollama or LM Studio (both on this computer), or a **Custom** one with its own address. Each has a key, a model
  (**List** fetches them), optional prices for the spend caps, and **Test**. For a free AI on this computer
  (Qwen3.5 9B on Ollama, tested by Masq), see [SIGNUPS.md](SIGNUPS.md#an-ai-on-this-computer-ollama).
- **Ollama on this computer** (shown once an Ollama AI is added). **On** switches Ollama itself on or off at once (no
  Save): the line under it says what model is loaded and how much memory it takes. Off stops Ollama and frees its
  memory; AIs on Ollama can't answer until it is on again. Installed with Homebrew, Off also stops it starting at
  login, and On starts it at login again. Ollama frees a model by itself 5 minutes after its last question.
- **Which AI does what.** The AI for **Sign up** (the stuck-screen helper), the **Ask AI** step and **Persona packs**.
  **AI flow maker**: Claude, or any AI that speaks like OpenAI (Ollama, LM Studio, OpenAI, Gemini…); the AI panel can
  pick another for one chat (7.16). **If it fails, try** lists backups, tried in order when an AI refuses its key,
  is rate-limited, out of credit or unreachable.

The **Sign up** tab next to it holds the sign-up settings. Both are described in [SIGNUPS.md](SIGNUPS.md).

### 6.5.1 Captcha

The **Captcha** tab sets up how Masq solves captchas. It solves them only where you ask: in a flow, with a **Solve
captcha** step (Part 10) or the flow setting **When a bot check shows: Try to solve it** (7.8); and in profiles you
open yourself, when **Solve captchas while I browse** is on (below). Warm-up, Browse like a person, social warm-up
and scrapers never solve one: they leave the site or pause, as before.

**What it solves:** reCAPTCHA v2 (the "I'm not a robot" box, also the invisible kind) and Cloudflare Turnstile
(in the browser first, then via your captcha service), plus hCaptcha (only via your configured captcha service in
Settings → Captcha). Other checks ("Press & Hold", a page that blocks the IP) still pause for you.

**How, in order:**
1. **In the profile's own browser, free.** Masq presses the box with the same human-like mouse as every step; a
   profile in good shape often passes on that alone. If reCAPTCHA shows pictures, Masq switches to its **audio
   challenge**, fetches the clip through the profile's browser and proxy, hears it with speech-to-text **on this
   computer** (Whisper, a 145 MB model downloaded once, the first time it is needed, and checked against its
   published checksum), and types the words like a person. Turnstile usually passes by itself; if not, Masq presses
   its box. Picture puzzles are not solved in the browser.
2. **Your captcha service, paid per solve**, only if step 1 didn't work. Choose **2Captcha**, **Anti-Captcha** or
   **CapSolver** and paste the API key from your account there. **Save** checks the key (a free balance check),
   and the tab then shows your balance. The service is sent the page's address and the captcha's site key, never
   your cookies, logins or the page itself. The answer goes into the page's form and the site's own captcha
   callback is called, as if the box had been ticked.

- **Paid solves per run** (default 10): the most service solves one profile's run may pay for (and one open profile,
  while you browse). `0` turns the service off while keeping the key.
- **Solve on the profile's proxy** (2Captcha only, off by default): 2Captcha's workers solve through the profile's own
  proxy, so the captcha sees the profile's IP. 2Captcha is then given that proxy's address and login.
- The key never goes into a log or a run's history, and is sent to a run only when its flow can solve a captcha (and
  to a profile you open only when *Solve captchas while I browse* is on). A
  **Back Up Everything** file carries it with your other settings.

**Solve captchas while I browse** (off by default). With it on, in every profile you open yourself, a reCAPTCHA box
or Cloudflare Turnstile is solved as soon as it shows, in any tab of that browser, whether you are using the window
or not. It is solved the same way as in a flow: in the browser first, then your captcha service if you set one up.
- **A mis-click.** If a click outside reCAPTCHA's challenge closes it, Masq presses the box again and carries on. If
  a solved box runs out (reCAPTCHA unticks itself after about two minutes), Masq solves it again.
- **When it can't.** After a failed try it waits a little longer each time, and after 6 tries on one page it stops
  and tells you; solve that one yourself. On the next page it tries again.
- **When it waits.** While a flow, a warm-up, a recording, Sync or a pick is going on in that browser, it does
  nothing (a flow has its own setting). A profile opened for a warm-up or a flow never uses it. An invisible
  reCAPTCHA is left alone until its challenge opens.
- **Paid solves** count from when the profile opened, up to **Paid solves per run**.
- Each solve shows a notice ("Profile: solved reCAPTCHA on example.com."). To switch it on or off, change it and
  press **Save**: open profiles take the change at once.
- To look for a captcha, Masq only checks which frames a tab has; it reads nothing from the page until one shows.

**What to expect.** Results depend most on the IP. Google refuses the audio challenge to IPs it has flagged ("Your
computer or network may be sending automated queries"); then only the service can help. Cloudflare's full-page check
("Just a moment…") can only pass in the browser itself: a service token can't open it. A solve takes from a few
seconds (the box passes) to a minute or two (a service).

### 6.6 Telegram

The **Telegram** tab lets you run Masq from Telegram on your phone: open and close profiles, get a screenshot of
what a browser shows, change or delete profiles, and run, change or delete flows, schedules and warm-ups. It works
while Masq is open on your computer. Masq fetches the bot's messages itself, so nothing on the internet has to
reach your computer.

**Set it up once:**

1. In Telegram, open **@BotFather**, send `/newbot`, and pick a name and a username for your bot. BotFather
   answers with a token like `123456789:AAH…`. Make a new bot just for Masq. A bot that another program already
   reads won't work here.
2. In Masq, **Settings → Telegram**: paste the token, switch on **Turn on the bot**, and press **Save Changes**.
   The tab shows **Connected as @yourbot**.
3. Press **Link a Telegram Account**. Masq shows a six-digit code. Press **Open in Telegram** (or send the code to
   your bot yourself). The code works once, for 10 minutes; five wrong codes cancel it. Your bot answers
   **Linked**. Link another account the same way. **Remove…** takes an account off the list, after asking.

Only linked accounts can use the bot. Anyone else who finds it only gets told how to link. The bot answers only
in a private chat, never in a group. What you send, and the screenshots, go through Telegram's servers.

**Tell me how every run ends** (on by default): runs started from Telegram always report back to that chat. With
this on, scheduled runs and runs started in Masq report to every linked account too. A run that stops at a bot
check says so, with a **Screenshot** button. Solve the check on the computer, then press **Continue** in the run's
details.

**Using it.** Send `/menu` and tap the buttons. You can also type a command:

| Command | What it does |
|---|---|
| `/menu` | Profiles, flows, runs, schedules, warm-ups, screenshots of every open browser |
| `/profiles` (or `/profiles shop`) | Your profiles, 8 a page, with a green dot on the open ones; with a word, only those that match |
| `/open Shop 1`, `/close Shop 1` | Open or close a profile by its name (part of the name is enough if only one matches) |
| `/shot Shop 1`, `/shot all` | A screenshot of the tab in front, with its title and address. A closed profile sends how it looked when it last closed |
| `/new Shop 9` | A new profile with Masq's defaults. Put a proxy on a second line to give it one |
| `/run Login on Shop 1, Shop 2` | Sets up a run of that flow in those profiles. Press **Run now** to start it |
| `/flows`, `/runs`, `/schedules`, `/warmups` | Those lists |
| `/cancel` | Drops the value the bot asked you for |
| `/unlink` | Unlinks this Telegram account |

Any other text searches your profiles and flows by name.

- **A profile:** Open or Close, **Screenshot**, **Run a flow**, **Edit**, **Clone**, **Delete**. **Edit** changes
  the name, proxy, notes, tags, start pages, screen size, time zone, language and group, and switches human typing,
  zone from IP, open with Masq and reopen last tabs. **Other setting** takes any setting by the name the Automation
  API uses (6.3), as `name = value`, except launch arguments and extension folders: those are changed in Masq only. In a proxy, only the host and port are shown, never the login. A profile that
  is open uses changes from its next launch. **Delete** asks first, and its browser data goes to the Trash.
- **A flow:** **Run…** (choose profiles, set values for this run, then **Run now** or **Schedule…**),
  **Edit** (rename, description, values, turn steps on or off, pace, what a failed step does), **Schedules**,
  **Runs**, **Duplicate**, **Delete** (asks first). New steps are made in Masq's flow editor. Secret values are never
  shown or set from Telegram. A flow can't be changed while it runs.
- **Schedule…** takes `daily 09:30`, `weekdays 18:00`, `mon,wed,fri 07:15`, `mon-fri 07:15`, `every 90` (minutes),
  `every 2 hours` or `once 2026-12-24 10:00`, in your computer's time.
- **A run:** each profile's state, its error and what it returned (no secret values), **Stop run**, **Continue**
  for a profile paused at a bot check, and **Failure pictures**.
- **A warm-up:** **Pause**, **Resume**, **Run a session now**.

The bot remembers what you were in the middle of (a value it asked for, a run you are setting up) only while Masq
is open. A button from before Masq restarted still works, except **Yes, delete it**: ask again. A message you sent
while Masq was closed isn't carried out; the bot asks you to send it again.

---

## Part 7. Flows: automations without code

A flow is a list of steps. You build it by picking actions from a list, by **recording** what you do in a
browser, or both. Then you run it in one profile or many, step by step for testing, on a schedule, or from the
API. Mouse, typing and scrolling are human-like in every run.

### 7.1 The flows list

![Flows](images/23-flows.png)

1. **Import…**: add flows (or scrapers) from a file exported from Masq. Flows it calls come along.
2. **New Flow** (⇧⌘N / Shift+Ctrl+N).
3. **Run**: run it without opening it (Figure 29).
4. **Open**: the editor.
5. **Used as an action**: how many inputs and outputs the flow has when another flow runs it (Run flow).
6. **More (…)**: Run…, Duplicate, Export…, Delete Flow…. Export leaves out the values of secret variables.

### 7.2 The flow editor

![The flow editor](images/24-flow-editor.png)

1. **Flows**: back to the list.
2. **Tabs**: **Steps**, **Variables** (7.8), **Data** (per-profile values, 7.9), **Schedule** (7.10),
   **Runs** (history, 7.11).
3. **Record**: do the task in a browser and get the steps (7.7).
4. **Step Through**: run in one profile, pausing after every step (⇧⌘R / Shift+Ctrl+R).
5. **Run**: choose profiles and run (⌘R / Ctrl+R).
6. **Run strip**: a run going on now, one chip per profile (Figure 28).
7. **Find an action**: type to filter the palette (*click*, *wait*, *loop*…).
8. **Action groups**: Browser, Mouse, Like a person, Keyboard, Wait, Read from page, Variables and data, Files,
   Web requests, Site data, Conditions and loops, Errors and retries, Custom and debug. **Click an action** to add
   it after the selected step, or **drag** it to the place you want.
9. **A step.** Click to select it and edit it on the right. Drag to move it. Its number on the left sets a stop
   point (7.6).
10. **A block** (Loop, If, Try…): the steps inside are indented. The arrow folds it.
11. **Branch label** (Else, If it fails…). The **×** removes that branch.
12. **+ Else if** (or **+ Else**, **+ Case**, **+ Option**): adds a branch.
13. **End loop** (End if, End try…): where the block ends.

**Right-click a step** for: Run from Here, Skip This Step (it stays, greyed out, and is not run; *Turn This
Step On* brings it back), Stop Runs After This Step, Duplicate (⌘D), Remove Block Keep Steps, Delete (⌘⌫).

**Select several steps** with Shift-click or ⌘/Ctrl-click: a bar offers **Put them in a** Loop / If / Retry /
Try / Group, or Delete (Figure 28, marks 6 and 7). ⌘C / ⌘V copy and paste steps (also between flows), ⌘Z / ⇧⌘Z
undo and redo.

### 7.3 Set up a step

Select a step; its settings open in the **Step** tab on the right.

![A step's settings](images/25-step-inspector.png)

1. **Step tab** (the **Actions** tab is the palette).
2. **How to find the element.** Choose a way: **Text** (visible text), **Label** (a field's label),
   **Role and name** (*button* + *Sign in*), **Placeholder** (the grey hint in a field), **Test ID**
   (`data-testid`), **CSS selector** or **XPath**.
3. **The value** for that way (here the placeholder *Search*).
4. Tools for the element:
   - **Pick in Shop A**: click the element in that profile's open browser and Masq fills in the ways.
   - **Test in Shop A**: finds it in the open page as a run would, scrolls to it and outlines it for 6 seconds.
   - **Add another way**: backups. Ways are tried in order; the first that finds the element wins.
   - **Add a Picture**: a picture of the element as a last backup (7.12).
   - **It's inside a frame**: for elements inside an iframe.
   - **Use a variable**: the element comes from a variable, such as each element of a loop (`{{ row }}`).
5. **What to call it in the list** (optional): a readable name for the step list.
6. **{ }**: inserts a variable into the field (`{{ name }}`).
7. and 8. The action's own settings (here *Clear the field first* and *No typing mistakes*). Part 10 lists every
   action's settings.
9. **Timing, errors and notes** (below).
10. **Run from Here**: a run that starts at this step.
11. and 12. **Unsaved changes**, **Save Changes** (⌘S). Flows also never save by themselves.

### 7.4 Timing, errors and notes (every step has them)

![Timing, errors and notes](images/26-step-timing.png)

1. **Give up after**: seconds for the whole step. Empty uses the flow's setting (Variables tab → How it runs).
2. **If this step fails**: *Do what the flow does*, *Stop the flow*, *Carry on with the next step*, or *Try
   again* (with attempts, seconds between tries, and whether the wait stays the same, doubles, or is random).
3. **Pause before** and 4. **Pause after**: seconds or a range (`1-3`) to rest around the step.
5. **Note**: shown next to the step in the list.

### 7.5 Conditions (If, Wait for condition, Loop while/until, Retry until)

![A condition](images/27-condition.png)

1. **What to test**: *A value*, *An element* (exists, doesn't exist, is visible, is hidden, can be used, is
   checked, has text), *The page* (address contains, address matches pattern, page shows text, page doesn't show
   text) or an *Expression* (anything that is true or false, like `{{ len(items) > 3 }}`).
2. **The comparison** for values: equals, doesn't equal, is greater than, is at least, is less than, is at most,
   contains, doesn't contain, starts with, ends with, matches pattern, is one of (comma list), is empty, isn't
   empty, is true, is false.
3. **not**: turns the test around.
4. **The two values** (here `{{ price }}` and `{{ limit }}`).
5. **Add a Condition**: several conditions, joined by *All must be true* or *Any one is enough*.
6. **Remove Block, Keep Steps**: takes the If away but leaves the steps that were inside.

### 7.6 Run, follow and debug a flow

![The Run sheet](images/29-run-sheet.png)

1. **Profiles** to run in. Each runs the flow in its own browser, with its own row from the Data tab.
2. **Select All**.
3. A profile that is **open** runs it in the tab in front; a closed one is launched.
4. **Leave the browser open afterwards** (with one profile), so you can look at where it ended. A browser that was
   already open always stays open.

With several profiles the sheet also has **At the same time**: how many run at once (the rest wait their turn).
Fewer at once is gentler on the computer and looks less alike.

![A run being followed](images/28-flow-running.png)

1. **Profile chips.** Click one to follow that profile: its marks show on the steps (✓ done, ✕ failed, spinner
   now), the log and variables below are its own.
2. **Pause**: pauses after the step going on now ("Pausing after this step…"). Then **Resume**, or **Step**
   (run one step, pause again).
3. **Stop**.
4. **A problem notice**: Masq checks a flow before it runs (an empty text, a missing element, a variable used
   before it is set) and
5. **Show Step**/**Show the step** jumps to the step concerned.
6. and 7. **Several steps selected**: put them in a Loop, If, Retry, Try or Group, or delete them.
8. **The log**: every step's result and your Log messages, with retries ("wasn't found. Trying again.").
9. **Variables**: their values right now. Secret values are never shown.

**Stop points.** Click a step's **number**: it turns into a red pill, and every run ends after that step (even
scheduled ones), handy while you build. **Remove All** clears them.

![A stop point and a click on a place](images/37-stop-point.png)

1. The notice: *Runs end after step 2*. 2. **Remove All**. 3. A step's number as a **stop point**.
4. A click on **A place in the window** instead of an element.
5. **From the left / From the top** in pixels, counted from the top-left of the page area under the address bar.
6. How to choose the place in the browser: **Hover + keys** (point and press ⌘ Command and ⇧ Shift together;
   nothing is pressed on the page) or **Hover + click** (the click is caught and not passed to the page).
7. **Choose in Shop A** starts choosing in that profile's open browser.

Other debugging tools: **Step Through**, **Run from Here**, the **Breakpoint** action (pauses there), the **Pause
for me** action (pauses with a note), **Log message**, and **Skip This Step** to switch a step off without
deleting it.

### 7.7 Record a flow

![Record in a browser](images/30-record-sheet.png)

1. **Profile** to record in. Every engine records, AliasMode Firefox too, and every engine can pick an element or
   a place by clicking it (in Firefox the element isn't highlighted under the pointer while you pick).
2. **Adaptive** (recommended): keeps what you meant, not what the site made up for this visit. Addresses lose
   bot-check tokens and session ids, buttons are found by the row they're in, a one-time code becomes a Pause for
   you, a cookie banner's Accept becomes *Accept the cookie banner*.
3. **Standard**: records exactly what happened.
4. **Start Recording**. Do the task once in the browser; each thing you do becomes a step, added after the
   selected step.

Choose **Adaptive** for flows you will run many times or in many profiles. Choose **Standard** when you need every
page address exactly as the browser saw it. Masq remembers your choice for the next recording.

Passwords you type become **secret variables**, never shown in the steps. Both recorders also record:

- **Scrolling.** Scrolling with the wheel or trackpad, or dragging a scroll bar, becomes a **Scroll** step. All the
  scrolling you do in one place is one step, for the whole distance. If you scrolled right to the bottom or the top,
  the step is *To the bottom* or *To the top*, so it still gets there on a page that is longer or shorter next time.
  Scrolling inside a panel that has its own scroll bar records that panel in the step's **Over** field. Scrolling
  down and back to where you were is no step. Keys that scroll (Page Down, Space, the arrows) are recorded as key
  presses. Scrolling the page does by itself (a link to another part of the page, a field getting the cursor) is
  not recorded.
- **Hovering to open a menu.** When you point at something, a menu opens, and you then click something in that menu,
  the recorder adds a **Hover** step before the click. A menu inside a menu gives a Hover step for each. Other
  pointing around isn't recorded.
- **Drag and drop.** Moving a card to another column, a file to another place in a list, or anything else you drag
  with the mouse becomes a **Drag** step: onto the element you dropped it on, or a distance away when you let go
  over nothing in particular.
- **Long presses.** Keeping the mouse button down on something for 0.6 seconds or more without moving becomes a
  **Click and hold** step for as long as you held it (to a tenth of a second), with the right button if you held
  that one. A double click whose second press you held becomes **Double click and hold**. A quick press stays a
  Click (or a Right click), and a press that moves is a Drag. A long press on a field, a tick box or a dropdown is
  just the step for what it did there (Type text, Tick, Select).

![Recording](images/31-recording.png)

1. **Pause Recording**: do something that shouldn't become steps, then **Resume Recording**.
2. **Stop Recording**: the steps stay in the list; Save to keep them. Closing the browser also ends a recording.

### 7.8 Variables and how the flow runs

![Variables tab](images/32-variables.png)

1. **Name** of the variable. Steps read it as `{{ name }}`. (A step that saves into a new name also makes one.)
2. **Type**: Text, Number, True or false, List, Object, or **Secret** (hidden everywhere, typed without
   mistakes, left out of exports).
3. **Starting value**.
4. **Per profile**: each profile gets its own value on the Data tab. **Input**: another flow that runs this one
   gives it (Run flow → Inputs). **Output**: handed back when this flow ends (to Run flow's Outputs, the run's
   results and the API).
5. A **Secret** variable.
6. **Add Variable**.
7. **How it runs** for the whole flow: **Pace** (Careful, Normal, Quick, Distracted: pauses between steps; input
   stays human-like at every pace; Distracted is a little slower than Normal, with more stops while typing, more
   slips, and now and then scrolling past the element and back), **Wait for the page up to** (seconds a step waits for its element), **When a step
   fails** (Stop the flow or Carry on), **When a bot check shows** (Pause for me, the default; Try to solve it, then
   pause: a reCAPTCHA or Turnstile is solved before the run would pause; Try to solve it, never pause: the same, but a
   check left showing doesn't stop the run; Ignore it: the run never solves or pauses for one by itself, for flows that
   deal with captchas in their own steps, such as an If on the address and a Solve captcha step with Retries; a **Bot
   checks from here** step changes it partway; see 6.5.1), **Which AI** (for its Ask AI and
   Accounts steps: As in Settings → AI, the default; On this computer (local), which uses only Ollama or LM Studio and
   never an online AI; Online (API); or one AI by name. A step can choose its own), **Leave browsers open when it ends**
   (only browsers the run opened are ever closed), **Look at each new page first** (on by default: after a page
   loads, the first click waits about 1 to 4 seconds, as a person reading it would, longer on a page with more
   text; time the flow already spent waiting for the page counts).
8. **Shared with every flow**: values every flow reads as `{{ globals.name }}`, such as a site address. Saved
   separately with **Save Shared Values**.

A flow also reads the profile's saved logins (3.9) as `{{ logins["example.com"].password }}`; nothing to set up.

### 7.9 Data: different values for each profile

![Data tab](images/33-data.png)

1. **Stored values**: what the flow stored in this profile on earlier runs (Store value action).
2. **A per-profile value** (here the account email). Each column is a *Per profile* variable.
3. **Paste from a Spreadsheet…**: paste rows whose first column is the profile's name, then the variables in
   order. A header row is fine.
4. **Add a row for** another profile (or *All*).
5. **Save Data**.

### 7.10 Schedules

![Schedule tab](images/34-schedule.png)

1. **On/off** for each schedule.
2. **When and where**, with the next and last run.
3. **Edit…** (the bin deletes it).
4. **Add Schedule…**.

![New schedule](images/35-schedule-sheet.png)

1. **Kind**: *On days, at a time*, *Again and again* (every N minutes), or *Once*.
2. **Time** (or minutes, or date and time).
3. **Days**: none ticked means every day.
4. **Profiles** to run in.
5. **At the same time**: how many at once.
6. **Spread the start**: each time starts at a random moment up to this many minutes after the time set above, so
   runs don't start on the dot. `0` starts on the dot. The line under it says the window, such as *between 08:00
   and 10:00*. A new random moment is picked each time.
7. **If Masq was closed then**: *Run it when Masq opens* or *Skip it*. A time counts as missed when Masq gets to it
   more than 5 minutes late (Masq was closed, or the computer slept). *Run it* runs it once, however many times
   were missed.
8. **Save Schedule**.

Masq starts scheduled runs while it is open. A run is skipped if the one before it is still going. A skipped time
is written under the schedule.

**All schedules on one page.** The sidebar's **Schedules** page (under Automations) lists the schedules of every
flow and every run plan (7.17), with the on/off switch, the next and last time, **Edit…** and the bin. Its **New
Schedule** button first asks what the schedule runs: a flow or a run plan.

![Schedules page](images/50-schedules.png)

### 7.11 Runs (history)

![Runs tab](images/36-runs.png)

1. A run: when, how many profiles, who started it (*you*, *schedule*, *api*).
2. A run where something failed.
3. **One profile's result** in it.
4. **Log** of that profile. A failed step keeps a screenshot of the page at that moment.

### 7.12 Pictures (image recognition)

Some things have no usable element (a canvas, a game, a remote desktop, an image button). Masq can find them by
how they **look**.

![A picture as a way to find an element](images/38-picture.png)

1. **Its picture on the screen**: a backup way for any element. It is looked for only when the ways that name the
   element find nothing, and only by steps that point and press.
2. **Take Again in Shop A** (take it by clicking the element in the open browser) or **Choose Another File…**.
3. **Find in Shop A**: shows where it matches. When several places look alike you see numbered boxes: click the
   one you mean. **Remove Picture**.
4. **How closely** it must match: *Closely*, *Normal* or *Loosely*.
5. **If several look alike, use number**: which match to take, in reading order.
6. Click the picture itself to choose **where on it to press**.
7. **If it's not in view**: *Scroll to look for it* (the usual choice) or *Only look at what's showing*.

Actions built on pictures: **Mouse on a picture** (click, double click, right click, hover, move, hold, double
hold, drag), **Wait for picture**, **If picture shows**. When a picture isn't in the window, a step that presses or
points at it scrolls to look for it, with the wheel as a person does: about a screen at a time, down to the bottom,
then up from where it started to the top, until the step's time limit (only the looking counts against the limit,
not the scrolling). **Wait for picture** scrolls only if you choose *Scroll to look for it*; waiting for a picture
to go away, **If picture shows** and conditions only look at what is showing, and the picture to drop a drag onto is
never scrolled to (the drag starts where the first picture was found).

### 7.13 Blocks: your own reusable steps

![Blocks](images/39-blocks.png)

1. **Block** *Log in*, with inputs `user, password`: steps with a name, like a function. They don't run where
   they stand.
2. **Return** ends the block and hands values back.
3. **End block**.
4. **Wait for picture** and 5. **If picture shows** (here: if the signed-in picture isn't showing…)
6. **Run block** *Log in*: runs the block from here, with its inputs. Call it from anywhere in the flow, as often
   as needed.

For steps you want in **several flows**, make a separate flow and run it with the **Run flow** action instead
(mark its variables Input and Output).

### 7.14 The Scraper action and one-time codes

![The Scraper action pulling a code](images/40-scraper-step.png)

1. **Scrape** step in *rows* mode: every scraper setting (Part 8), rows saved into a variable (`products`).
2. **What to do**: *Pull out one value into a variable*.
3. **Look in**: all the text on the page (frames included, where webmail shows messages), one element, some text
   or a variable, or the page address.
4. **Find**: here *A code (a one-time password)*, with its length (`6` or `4-8`), capitals allowed or not, and
   words it is written near. Other finds: all of it, a number, an email address, a web address, a phone number,
   the text between two pieces of text, a pattern (regular expression).
5. **Keep looking for up to** N seconds, re-reading every second (and optionally reloading every N seconds), for
   an email that arrives a little later.
6. Then **Type `{{ otp }}`** into the code field.

### 7.15 Flows on phones

A flow can run on your Mobilerun phones (Part 2.7) as well as in profiles.

1. In the flow editor, the **Phone** group of the palette has the phone steps: **Tap**, **Swipe**, **Type on the
   phone**, **Phone button** (Back, Home, Recent apps, Enter…), **Phone app** (install, open, close, clear,
   uninstall), **Open a link on the phone**, **Wait for text on the phone**, **Read the phone** (its text, the app
   in front, the clipboard), **Copy to the phone's clipboard**, **Phone screenshot** and **Ask the phone's AI**.
   **If the phone shows** is under Conditions and loops.
2. **Tap** finds what to tap by its words: a button's text, its description or its id, for example `Log in`.
   Whole matches come first, and capitals don't matter. The step waits for it to show, up to its time limit, so
   you rarely need a wait before it. You can also tap a place: across and down, in the phone's own units (pixels
   on Android, points on an iPhone).
3. **Run** the flow. Below **Profiles** the Run sheet lists **Phones**. Tick phones, profiles or both. Each phone
   runs the flow on its own.
4. A stopped Android phone is started for the run, and stopped again after, unless **Leave the phone on
   afterwards** is on (with one phone). A phone that was already on stays on. An iPhone can't be started again
   once stopped, so a stopped iPhone can't be chosen.

**Browser steps on a phone.** On an Android phone, the usual browser steps (Go to, Click, Type, Read text,
Scrape…) work in the phone's own Chrome. Masq reaches it through Mobilerun, which starts Chrome if needed (it can
take about 20 seconds). The phone gets real finger taps only from phone steps. Browser steps press like a mouse
does, so on sites that check for touch, use **Tap** instead of **Click**. An iPhone has no browser control: a flow
with browser steps fails at the start on an iPhone, so give iPhones flows made only of phone steps.

**Ask the phone's AI.** Write the job in plain words, for example *Open Instagram, search home cooking and like 3
posts*. Mobilerun's AI agent does it on the phone, looking at the screen as a person would. It saves its answer
into a variable. If you fill in **Answer with these fields** (`name, price`), the answer is an object you read
with dots: `{{ answer.price }}`. The AI is slower and less exact than steps. Mobilerun bills it in AI credits, on
top of the phone's minutes. **Give it up to** (seconds) and **At most this many steps** cap how long it runs and
what it costs. Stopping the run stops the AI too.

**Schedules.** A flow's **Schedule** tab can run it on phones too: the Schedule sheet has a **Phones** list below
**Profiles**. Each phone runs as it would from Run, so a stopped Android phone is started and stopped again. A
phone deleted at Mobilerun fails its part of the run with a note saying so, and the rest still runs. Delete a phone
in Masq and it leaves every schedule; a schedule left with nothing to run on is turned off.

**Recording on a phone.** Press **Record** on a phone's page, or choose **A Phone** in a flow's **Record** sheet.
Use the phone in its live screen: taps, long presses, drags, mouse-wheel or trackpad scrolls, typing with your
computer's keyboard, and the Back, Home and Recent apps buttons under the screen become phone steps. A recorded
tap remembers the text of what you tapped and also where it was, so when the flow runs it taps that text, or that
place if the text isn't there. Typing into a password field is saved into a secret variable. What can't become a
step is listed beside the screen: taps on the phone's own on-screen keyboard (they stay taps on places, so type
with your computer's keyboard instead), arrows, Esc and shortcuts, pasting, and two-finger gestures. On a phone's
page, **Stop Recording** then **Save Recorded Steps…** puts the steps into a new flow or one you have; in the flow
editor they go straight into the flow, after the selected step. Check them before you run the flow.

What a phone doesn't have: a row in the Data tab and saved logins (they belong to profiles). When a step fails on a
phone, the run keeps a screenshot of the phone's screen.

### 7.16 The AI flow maker

Describe a task in your own words and Claude builds the flow: it looks at the real page in one of your profiles,
writes the steps, tries them, reads what happened and fixes what failed, until the flow works. It can also change
a flow you made or recorded, explain it, make it sturdier, split parts into sub-flows, and find out why a run
failed. It uses Claude with your API key (6.5), or another AI you choose (step 3 below).

1. **Start a chat.** On the Flows list press **New Flow with AI**, or open any flow and press **AI** at the top.
   The chat takes the place of the actions and step settings on the right; **AI** again (or **✕**) hides it.
2. **Browser.** The profile whose browser the AI looks at and tries steps in. *Ask me when needed* lets the AI ask
   or choose; it can open a closed profile (it asks you first, unless you turned that off in 6.5).
3. **AI.** Which AI builds the flow: **Claude**, or another from Settings → AI, one on this computer (such as Ollama)
   or an online one that speaks like OpenAI. **Which AI does what → AI flow maker** (6.5) sets the usual one; a choice
   here lasts until Masq quits, and changing it starts a new chat. Claude builds the best flows. A model on this
   computer is free and private, but much slower (the first answer of a chat can take a minute or two) and makes more
   mistakes: read what it built, and try it before you save. It needs a model that reads at least 32k tokens (the
   flow maker's instructions alone are about 15,000): see [SIGNUPS.md](SIGNUPS.md#an-ai-on-this-computer-ollama).
4. **Say what you want**, as you would to a person: *Open shop.example.com, search for {product}, and save the
   name and price of the first 10 results*. Return sends; Shift-Return makes a new line. The ideas in an empty chat
   are a start you can change.
5. **Watch it work.** Each thing it does is a line: *Looked at the page*, *Checked the flow*, *Tried 3 steps*,
   with a tick, a cross or what it found. Short grey lines say what it is about to do. Its changes show as a
   purple card (*2 added, 1 changed*); **Show** jumps to them. Steps it added or changed carry a small wand
   mark in the list until you save.
6. **Questions.** When only you can decide (which account, what to type, what counts as done), it asks. Press an
   answer or type your own and press **Answer**.
7. **Asked before using a browser.** *Allow*, *Allow for This Chat* (no more asking in this chat) or *Don't*.
   A try runs the steps in the tab in front, from the page as it is, and is not kept in the run history.
8. **A bot check or a pause** during a try: a yellow bar says so. Deal with it in the browser, then press
   **Resume**.
9. **Save.** Nothing the AI does is saved until you press **Save Changes** (⌘S). **Revert** drops all of it,
   sub-flows included, and **Undo** (⌘Z) takes back the AI's last reply in one step. The new sub-flows it made are
   saved with the flow.
10. **Stop** ends what it is doing at once, a try in the browser included. **⋯ → New Chat** starts again;
   opening another flow starts a new chat too.

**Fix with AI.** On the **Runs** tab, a failed run shows **Fix with AI** beside its error. The AI reads that run,
looks at that profile's browser if it is open, fixes the flow and tests the fix.

**What it does and doesn't do.**
- It builds with the human-like actions (clicks, typing, scrolling) and waits for elements rather than for fixed
  times. It puts passwords in saved logins (`{{ logins["site.com"].password }}`) or secret variables, never into a
  step. The pictures in your steps and the values of secret variables are never sent to Claude.
- Before a step that can't be undone (buying, sending, posting, deleting) it asks you, and adds a **Pause** step
  before it in the flow unless you say not to.
- It leaves captchas to Masq's pause unless you ask it to solve them; then it adds a **Solve captcha** step or sets
  the flow's *When a bot check shows* (6.5.1). Other bot checks always pause for you.
- Claude declines jobs meant to deceive or harm people or break into accounts (mass fake sign-ups, fake reviews,
  spam, trying passwords on accounts), captcha solving or not. It says so in a sentence and offers what it can do.
- Cost: a simple flow is usually a few cents; a long chat with many tries and page pictures costs more. The spend
  limit (6.5) stops a chat before it surprises you.

**Flows from claude.ai, without an API key.** Claude on claude.ai can write flows too, within your claude.ai plan.
It can't see your profiles' browsers or test anything, so what it writes is a first draft. Set it up once, as
[docs/claude-ai](claude-ai/README.md) explains: make a claude.ai project, paste
[PROJECT_INSTRUCTIONS.md](claude-ai/PROJECT_INSTRUCTIONS.md) into its instructions and upload
[MASQ_FLOW_REFERENCE.md](claude-ai/MASQ_FLOW_REFERENCE.md) (every action and setting, with examples). Then:
1. Ask for a flow in a chat in that project. Claude answers with one block of JSON.
2. A whole flow (it starts with `{"masq": "flows"`): save it as `name.masqflow.json` and use **Import…** on the
   Flows list (7.1). Only some steps (it starts with `[`): copy them, select the step they go after, and press ⌘V.
3. Fill in the variables Claude names, press **Test** on each step that finds an element, then **Run**: Run checks
   the flow first and lists any problem. To fix it, press **AI** at the top and ask, or fix it by hand.
`scripts/claude-ai/check.ts` checks the JSON before you import it, including settings Masq would silently drop.
The folder also has five demo prompts with their right answers, to try it out.

### 7.17 Run Plans: many profiles in rounds

A run plan runs flows on many profiles in **stages**, a few profiles at a time, with waits you choose. Example:
log in on 20 profiles 3 at a time, wait 5 to 10 minutes between groups; when all are done wait 30 minutes; then
run *Restock check* only on the profiles whose log-in worked.

Open **Run Plans** in the sidebar (under Automations).

![Run Plans page](images/48-run-plans.png)

- Each plan has **Run Now** (**Stop** while it runs), **Edit…**, and a **⋯** menu (Add Schedule…, Delete Plan…).
- Each stage line says its flow, its profiles, its groups and waits, and while the plan runs: *Waiting*,
  *Running*, *Done*, *Skipped*, *Stopped* or *Failed*. The blue note says which stage runs now.
- Under the stages are the plan's schedules, and **+ Schedule** to add one.

**New Plan** (or **Edit…**) opens the plan:

![Edit a run plan](images/49-run-plan-edit.png)

- **Name**.
- One box per **stage**. The arrows move a stage up or down; the bin removes it. **Add Stage** is at the bottom.
- **Flow**: the flow this stage runs.
- **Runs on**:
  - *Profiles I choose*: tick them in the list. **They run in the order you tick them**: the first ones go now,
    the rest after.
  - *The same profiles as the stage before*.
  - *The ones that passed the stage before*: only the profiles whose run ended without an error.
  - *The ones that failed the stage before*: for example a stage that runs a *fix it* flow.
- **At once**: how many profiles run the flow at the same time (1 to 20), and how a group starts:
  - *Whole group, then the next*: with 2 at once, the first 2 start; when **both** have ended, the plan waits
    **Between groups**, then starts the next 2. The line below says how many groups it makes.
  - *Keep that many going*: with 2 at once, the first 2 start; each time one ends, the next one starts after
    **Before each next one**. So 2 are always going, and the starts are spread out.
- The wait is a range in minutes, such as `5` to `10`: each wait is a new random time in it. `0` to `0` means no
  wait.
- **If one fails**: *Carry on*, or *End the plan after this stage* (the stage finishes for all its profiles, then
  the stages after it don't run).
- **Then wait**: how long after this stage ends before the next stage starts (a range, in minutes).
- **Save Plan**. Nothing changes until you save.

**How it runs**

- Each stage is an ordinary run of its flow, so its progress, each profile's log and the screenshots of failures
  are in that flow's **Runs** (7.11), marked *by a run plan*. The flow's own settings (variables, data, *Leave
  browsers open*) apply.
- **Stop** on the plan stops the stage that is running and the stages after it. Stopping the stage's run in the
  flow's Runs stops the plan too.
- A stage whose profile list comes out empty (for example *The ones that failed* when none failed) is *Skipped*,
  and the plan goes on.
- One plan runs one at a time. A schedule for it skips a time while the plan is still going.
- If Masq closes while a plan runs, the plan ends (*Cut off when Masq closed*). It does not pick up where it was.
- If a stage's flow was deleted, the stage says *A deleted flow* and the plan won't start until you choose another.
  Deleted profiles are left out; a stage with none left is *Skipped*.
- **Schedule a plan**: **+ Schedule** on the plan, or **New Schedule** on the Schedules page. It has the same
  kinds, spread and *If Masq was closed then* as a flow's schedule (7.10); the profiles come from the plan.
- **Delete Plan…** also deletes its schedules. Past runs of its flows stay in each flow's Runs.

### 7.18 A new fingerprint or proxy in the middle of a flow

The palette group **Profile and proxy** has three steps that change the profile the flow runs in:

- **New fingerprint**: a new fingerprint seed, as **New Seed** does in the profile's settings. The browser opens
  again as a different device (screen, fonts, graphics card, the way the mouse moves). Cookies and saved data stay.
- **Change proxy**: another proxy from **Proxies**, a random one from your list (only ones no other profile uses,
  only ones that passed their check, only one country), an address you type or take from a variable, a **new IP
  on the same proxy** (its change-IP link, or the Android phone it runs on), or no proxy.
- **New Mobilerun proxy**: makes a new residential proxy in the country you choose on your Mobilerun account
  (Settings → Licenses), adds it to **Proxies**, and puts it on this profile. Each one is a new IP. Mobilerun bills
  its traffic.

![Change proxy step](images/51-change-proxy.png)

**Open the browser again with it now** (on by default): the browser closes and opens again with the change, and the
flow **carries on at the next step** with all its variables and its place in loops. Turned off, the change is only
saved; it takes effect the next time the browser opens.

Things to know:

- A loop such as *Repeat 10 times: Change proxy (random), Go to…, …* gives each round a new IP.
- The change is saved to the profile, as if you made it in its settings. The proxy a random pick takes is never the
  one the profile has now.
- If the new proxy doesn't answer, the step fails before the old browser closes; the profile keeps the new proxy
  for its next launch. Put the step in a **Retry** (Part 10) to try another.
- **Save … into** keeps the new seed, or the proxy's name (or host and port, never its login), in a variable.
- The steps work in flow runs on this computer's profiles. They fail on phones and cloud browsers.
- The step has no time limit of its own: a new browser or a new Mobilerun proxy can take a minute or two.

---

## Part 8. Scrapers

A scraper collects data from websites into files: product lists, prices, articles, whole pages. Each scraper is a
special flow, so it runs in your profiles (with their proxies), on schedules, from the API, and can be run from
other flows.

![The scrapers list](images/41-scrapers.png)

1. **New Scraper**. 2. **Import…** (from a Masq export). Each row shows its addresses, what it collects and the
   file formats; **Run** and **Open** as for flows.

![A scraper's setup](images/42-scraper-setup.png)

1. **Addresses**, one per line. `{1-20}` stands for every number from 1 to 20, so
   `example.com/page/{1-20}` is twenty pages (`{01-10}` keeps the zeros, `{0-100:10}` counts in tens). Lines
   starting with `#` are notes.
2. **Also take addresses from a file**: a text or CSV file; every web address in it is scraped.
3. **Share the addresses out between profiles**: when it runs in several profiles, each takes its own part.
4. **What to collect**: *Things I pick on the page* or *Whole pages* (Figure 43).
5. **Each item**: the repeating thing (a product card, a search result, a table row); each becomes a row. Leave
   it empty for one row per page. The ⌖ button picks it on the page.
6. **Fields**: a name and a selector inside each item, and
7. **what to take**: Text, Link address, Image address, An attribute, or HTML. Open a field (›) for clean-up
   (numbers like `$1,299.99` become `1299.99`, any country's separators), *Keep only*, *Replace*, *When empty*
   (skip rows where it is empty, for ads and placeholders) and *All the elements it finds*.
8. **Find Items**: Masq looks for things that repeat on the page in front and the fields inside them.
9. **Preview**: shows what this setup collects from that page, without going anywhere.
10. **Output Folder**: where the files go.
11. **More pages**: *Only the first page*, *Press Next for the next page*, *Press Load more on the same page*, or
    *Scroll down as more loads*, with a page limit.
12. **Each item's own page**: opens each item's link (in a new tab or the same) and collects more fields there.
    Also **Follow links across the site** (links containing / never containing, how many links deep).
13. **Pace and limits**: pause between pages (`2-5` = random each time), tries for a failing page (waiting longer
    each time), follow each site's `robots.txt` (pages it asks scrapers to leave alone are skipped and its crawl
    delay is kept), stop after N rows or pages, *Before reading, wait for* an element, leave out repeats by a key,
    add the page address and time, download the images (through the profile's proxy). Rows collected before a
    stop or a failure are still saved, as a file marked *partial*.
14. **Last run**: rows, pages, failures and the files written. **Show in Finder/Explorer** opens the folder.

**Save** (further down): formats **CSV, Excel (.xlsx), JSON, JSON Lines, XML, HTML table, Markdown, SQLite**; a
file-name pattern; and what to do if the file exists: *Make a new file*, *Add the new rows to it* or *Replace
it*.

![Whole pages](images/43-scraper-pages.png)

1. **Whole pages**: each page becomes a row with what you tick:
2. **Title and description** (title, description, main heading, canonical address, language, author, date, share
   image), readable text,
3. **Text as Markdown** (headings, lists, links, tables and images kept), headings, links, images,
4. **Tables** (each also saved as a CSV file), structured data (JSON-LD), and emails, phones and social links.

**Scrapers never solve CAPTCHAs**: a bot check pauses the run for you, as in flows.

---

## Part 9. Lessons, from beginner to advanced

Each lesson builds one flow. Make a new flow for each (**Flows → New Flow**), give it the lesson's name (click the
name at the top to rename it), and launch one AliasMode Chromium profile first so **Pick** and **Test** have a
browser to work in.

How steps are written here: **Action name**, then its settings as *Setting: value*. Element settings say which
way finds the element, like *Field: Label = `Email`* (way **Label**, value `Email`). Indented steps go inside
the block above them.

| Level | Lessons | You will be able to |
|---|---|---|
| 1. Beginner | 1, 2 | Open pages, find elements, type, click, read text, take screenshots, record a flow |
| 2. Intermediate | 3, 4, 5 | Use variables, per-profile data, secrets, lists, loops, files, and every mouse and keyboard action |
| 3. Advanced | 6, 7, 8 | Make flows that wait correctly, retry, recover from errors, reuse steps, store data, call web APIs, run on schedules and from scripts, scrape |
| 4. Expert | 9 | Combine almost every action into one long, robust, multi-profile automation |

### Lesson 1 (Level 1). Your first flow: open a page, read it, take a picture

**You learn:** adding steps, running, reading the log.

1. Click **Go to** in the palette. *Address:* `https://example.com`; *Wait until:* The page has loaded.
2. Add **Get address or title**. *Read:* Title; *Save into variable:* `title`.
3. Add **Log message**. *Message:* `The page is called {{ title }}`; *As:* Information.
4. Add **Screenshot**. *Element:* leave empty (the whole page); *Save as:* `~/Desktop/first.png`.
5. **Save Changes** (⌘S), then **Run**, tick your profile, turn on *Leave the browser open afterwards*, **Run**.

**Check:** the steps get green ticks, the log shows *The page is called Example Domain*, the picture is on your
Desktop. Open the **Runs** tab to see the same run later.

**Try:** change the address to a site you use, run again. Add **Wait** *Seconds:* `2-5` between steps 1 and 2:
each run waits a different time.

### Lesson 2 (Level 1). Search a site: find elements, type, press, wait, read

**You learn:** finding elements (Pick, Test, ways), typing, keys, waits, recording.

1. **Go to** *Address:* `https://en.wikipedia.org`.
2. **Accept the cookie banner** *Wait for it up to:* `3` (nothing happens if there is no banner).
3. **Type text**. In *Field*, press **Pick in &lt;profile&gt;** and click the search box in the browser. Masq fills
   in the ways (for example *Placeholder = `Search Wikipedia`*). Press **Test in &lt;profile&gt;**: the box gets an
   outline. *Text:* `Mount Everest`; *Clear the field first:* on.
4. **Press keys** *Keys:* `Enter`.
5. **Wait for address** *Until the address:* Contains; *Value:* `/wiki/`.
6. **Wait for element** *Element:* CSS selector = `h1`; *Until it:* Is visible.
7. **Read text** *Element:* CSS selector = `h1`; *Save into variable:* `heading`.
8. **Read text** *Element:* CSS selector = `#mw-content-text p:not(.mw-empty-elt)`; *Save into variable:* `intro`.
9. **Log message** `{{ heading }}: {{ slice(intro, 0, 120) }}…`.

**Run** it. Then try the same with the **recorder**: select step 1, press **Record**, choose *Adaptive*, do the
search yourself in the browser, press **Stop Recording**. Compare the recorded steps with yours.

**Tips:** prefer ways people see (Text, Label, Role and name, Placeholder) over long CSS: they survive site
redesigns. Add a second way as a backup with **Add another way**. If a click opens a new page, turn on *This
opens a new page* on the Click step.

### Lesson 3 (Level 2). Many accounts: variables, secrets, per-profile data

**You learn:** variables, Per profile, Secret, the Data tab, running in many profiles, Block and Run block.

**Variables tab:**

| Name | Type | Per profile | Starting value |
|---|---|---|---|
| `account` | Text | on | |
| `password` | Secret | on | |
| `site` | Text | | `https://portal.example.com` |

**Data tab:** **Add a row for** each profile and fill in its account and password (or **Paste from a
Spreadsheet…** with rows like `Shop A, a@example.com, pass1`). **Save Data**.

**Steps:**

1. **Block** *Name:* `Log in`; *Inputs:* `user, pass`
   1. **Go to** *Address:* `{{ site }}/login`; *Wait until:* The page is ready to use
   2. **Type text** *Field:* Label = `Email`; *Text:* `{{ user }}`; *Clear the field first:* on
   3. **Type text** *Field:* Label = `Password`; *Text:* `{{ pass }}` (secret values are always typed exactly)
   4. **Click** *Element:* Role and name = `button` `Sign in`; *This opens a new page:* on
   5. **Wait for address** Contains `/dashboard`
   6. **Return** *Outputs:* `ok` = `true`
2. **If** *An element* Role and name = `link` `Sign out` *doesn't exist* (not signed in yet) → Then:
   1. **Run block** *Block:* `Log in`; *Inputs:* `user` = `{{ account }}`, `pass` = `{{ password }}`
3. **Log message** `Signed in as {{ account }} in {{ profile.name }}`.

**Run** in three profiles with *At the same time:* 2. Follow each with its chip. Each profile uses its own row.

**Why a Block?** The same login is needed again later in Lesson 9. Calling a block keeps one copy of the steps.
A password typed while **recording** becomes a Secret variable automatically.

### Lesson 4 (Level 2). Lists, loops, files and conditions

**You learn:** Read file, Loop (all modes), If/Else, Switch, Write file, counters, Break/Continue.

Make a file `~/masq/products.csv`:

```csv
sku,url,limit
A100,https://shop.example.com/p/a100,25
B200,https://shop.example.com/p/b200,40
C300,https://shop.example.com/p/c300,15
```

1. **Read file** *File:* `~/masq/products.csv`; *As:* CSV (rows with the header's names); *Save into variable:*
   `products`.
2. **Set variable** *Variable:* `cheap`; *Value:* `0`.
3. **Loop** *Repeat:* For each item in a list; *List:* `{{ products }}`; *Put each item in:* `item`; *Put the
   position in:* `i`; *Pause between rounds:* `1-3`; *Stop after this many rounds:* `100`
   1. **If** `{{ item.url }}` *is empty* → Then: **Continue**
   2. **Go to** *Address:* `{{ item.url }}`
   3. **Read text** *Element:* CSS = `.price`; *Save into variable:* `price_text`
   4. **Set variable** `price` = `{{ number(regex_extract("[0-9][0-9.,]*", price_text)) }}` (`₹1,299.00` becomes
      `1299`: the pattern takes the figures out of the text, `number` reads them)
   5. **If** `{{ price }}` *is less than* `{{ item.limit }}`
      - Then: **Increase or decrease** *Variable:* `cheap`; *Direction:* Up; *By:* `1`
      - Else: **Log message** `{{ item.sku }} costs {{ price }}` *As:* Warning
   6. **Write file** *File:* `~/masq/prices.csv`; *As:* A CSV row; *Content:* `{{ item.sku }},{{ price }},{{ now() }}`; *If the file exists:* Add to the end
   7. **If** `{{ cheap }}` *is at least* `2` → Then: **Break**
4. **Log message** `{{ cheap }} of {{ len(products) }} are under their limit`.

**The other loop modes:** *A number of times* (*Times:* 5), *For each element on the page* (*Element:* CSS =
`.result`; each one goes into `item` and steps inside use it with **Use a variable** = `{{ item }}`), *While a
condition is true*, *Until a condition is true*, *For a set time* (*Repeat for:* `60` or `45-90` s). Inside any
loop, `{{ loop.round }}` counts from 1, `{{ loop.index }}` from 0, and `{{ loop.first }}` / `{{ loop.last }}`
are true on the first and last rounds.

**Switch** instead of many Ifs: **Switch** *Value:* `{{ item.sku[0] }}` → **Case** `A` … **Case** `B` …
**Otherwise** ….

### Lesson 5 (Level 2). Mouse and keyboard drill: every way to point, press and type

**You learn:** all Mouse, Keyboard and Like a person actions. Use any site with a form, a list and a menu, or
build the flow and read the steps.

1. **Hover** *Element:* Text = `Products`; *Stay for:* `0.5-1.5` (opens a hover menu)
2. **Click** *Element:* Text = `Laptops`; *Hold while clicking:* Command on a Mac, Control on Windows/Linux (opens
   the link in a new tab); then **Wait for new tab** *Switch to it:* on
3. **Close tab** *Close:* This tab, then **Switch tab** *Find the tab by:* Position; *Value:* `1`
4. **Double click** *Element:* CSS = `.product-title` (selects a word)
5. **Right click** *Element:* CSS = `.product-card` (opens the page's own menu, if it has one)
6. **Click** *Click:* A place in the window; *From the left:* `120`; *From the top:* `64` (choose it with
   **Choose in &lt;profile&gt;** → Hover + keys)
7. **Click and hold** *Element:* Text = `Hold to confirm`; *Let go:* When the element changes (or After a set
   time, *Hold for:* `2-4`)
8. **Double click and hold** *On:* A place in the window; x `480`, y `345`; *Hold for:* `1-2`
9. **Drag** *Drag this:* CSS = `.task:first-child`; *Drop it:* On another element; *Onto:* Text = `Done` (or *A
   distance away*: *Right by* `200`, *Down by* `0`)
10. **Scroll** *Scroll:* Until an element is in view; *Element:* Text = `Reviews`. Other modes: By a distance
    (`600`, negative goes up), To the bottom, To the bottom and on while more loads (*Stop after* `60`), For a set
    time (`10` or `8-15`), To the top, Until an element appears.
11. **Mouse on a picture** *Picture:* (take it from the page); *Do:* Click (or Double click, Right click, Hover with
    *Stay for*, Move the mouse there, Click and hold, Double click and hold, Drag onto another picture or a
    distance away)
12. **Type text** *Field:* Label = `Quantity`; *Text:* `2`; *Clear the field first:* on; *No typing mistakes:* on
13. **Clear field** *Field:* Label = `Coupon`
14. **Press keys** *Keys:* `Meta+A`, then **Press keys** *Keys:* `Backspace`; *Times:* `1`; *In this field:*
    Label = `Notes` (Meta is Command on a Mac and is sent as Control elsewhere)
15. **Select option** *Dropdown:* Label = `Country`; *Choose by:* Its text; *Option:* `India` (or *Its value*
    `IN`, or *Its position* `3`)
16. **Check or uncheck** *Checkbox or radio:* Label = `Gift wrap`; *Make it:* Checked (Unchecked, The opposite)
17. **Upload file** *Upload button or field:* CSS = `input[type=file]`; *Files:* choose one or more
18. **Move the mouse** *For:* `3-6`, **Browse like a person** *Kind of page:* A shop or product page; *For:* `45-90`;
    *Only do:* leave all off (it chooses), and **Accept the cookie banner**.

Every pointer move, click, keystroke and scroll is planned by Masq's human-like input: curved paths at a person's
speed, varied key timing with the odd corrected typo, and wheel scrolling in natural flicks.

### Lesson 6 (Level 3). Robust flows: waiting right, retrying, recovering

**You learn:** every Wait action, step timing, error policies, Retry, Try, Fail, Stop, Handle dialog.

**Wait for the right thing, not a fixed time.** A fixed **Wait** is for looking human (`2-5`). For the page, use:

| Wait for… | Use |
|---|---|
| the page to load / be usable / go quiet on the network | **Wait for page** (Has loaded, Is ready to use, Is quiet on the network) |
| an element to show, appear, hide, become usable, stop moving | **Wait for element** |
| some text to show or go away | **Wait for text** |
| the address to change | **Wait for address** (Contains, Is exactly, Matches a pattern) |
| anything you can write as a condition | **Wait for condition** (*Check every* `0.5`) |
| a picture | **Wait for picture** (Shows, Is gone) |
| a download | **Wait for download** (right after the click that starts it; *Save the file's path into* a variable) |
| a new tab | **Wait for new tab** (*Switch to it*) |
| an API answer the page receives | **Wait for network response** (*Address contains* `/api/cart`; save status and body) |

**Build it:**

1. **Handle dialog** *When the page shows an alert or question:* Accept it (OK) (from now on in this run).
2. **Retry** *Attempts:* `4`; *Wait between attempts:* `3`; *Each wait is:* Twice the last; *Also retry until:*
   An element `.order-number` exists
   1. **Click** Role and name = `button` `Place order`
   2. **Wait for network response** *Address contains:* `/api/order`; *Save the status into:* `st`; *Save the
      body into:* `order`
   3. **If** `{{ st }}` *is at least* `500` → Then: **Fail** *Message:* `Server error {{ st }} (try {{ attempt }})`
3. **Try** *Put the error in:* `error`
   - Try: **Read text** `.order-number` → `number`; **Wait for download** after clicking `Invoice` → `pdf`
   - If it fails: **Screenshot** (page) *Save as:* `~/masq/errors/{{ profile.name }}.png`; **Log message**
     `{{ error.message }}` *As:* Error; **Stop flow** *End the run as:* Failure; *Message:* `No order number`
   - Always, at the end: **Log message** `Done with {{ profile.name }}`
4. On step 1 of the Try, open **Timing, errors and notes**: *Give up after* `20`; *If this step fails:* Try
   again, `2` tries, `5` s apart; *Pause after:* `1-2`; *Note:* `Order number shows within 20 s`.

**Rules worth knowing:** a step's time limit counts only time spent waiting for the page, never its own typing or
scrolling. The flow-wide *When a step fails: Carry on* never applies inside a Retry or a Try that catches. A run
that meets a bot check or CAPTCHA pauses and tells you, unless the flow solves it (a Solve captcha step, or *When
a bot check shows: Try to solve it*; 6.5.1).

### Lesson 7 (Level 3). Reuse and data: sub-flows, blocks, stored values, web requests, site data, JavaScript

**You learn:** Run flow and Return, inputs and outputs, Store/Recall, globals, random values, lists, HTTP,
cookies, local storage, Run JavaScript.

**A sub-flow.** Make a flow *Get emailed code* with variables `inbox` (Text, **Input**) and `code` (Text,
**Output**):

1. **New tab** *Address:* `{{ inbox }}`
2. **Scraper** *What to do:* Pull out one value into a variable; *Look in:* All the text on the page; *Find:* A
   code (a one-time password); *Code length:* `6`; *Written near the words:* `code, verification`; *If there are
   several:* Take the first; *Keep looking for up to:* `120`; *While looking, reload the page every:* `15`; *Save
   into variable:* `code`; *If it isn't found:* The step fails
3. **Close tab** *Close:* This tab, then **Switch tab** *Find the tab by:* The newest tab
4. **Return** *Outputs:* `code` = `{{ code }}`

Use it from any flow: **Run flow** *Flow:* Get emailed code; *Inputs:* `inbox` = `https://mail.example.com`;
*Outputs:* `code`. Then **Type text** `{{ code }}` into the code field.

**Remember things between runs:** **Recall value** *Name:* `last_page`; *Save into variable:* `page`; *If nothing
is stored yet:* `1` … later **Store value** *Name:* `last_page`; *Value:* `{{ page + 1 }}`. Stored values are per
profile and show on the Data tab.

**Values for every flow:** in Variables → *Shared with every flow*, add `site` = `https://shop.example.com` and
read it anywhere as `{{ globals.site }}`.

**Random and lists:**

- **Random number** *Pick:* A number in a range; *From* `1`; *To* `3`; *Decimal places* `0` → `qty`
- **Random text** *Length:* `12`; *Use:* Small letters, Capital letters, Numbers, Special characters → `password`
- **Create list** `colors` with lines `red`, `green`, `blue`; **Add to list** `colors` `black`; **Remove from
  list** `colors` *Remove:* Items equal to `green`; read with `{{ colors[0] }}`, `{{ colors[-1] }}`,
  `{{ len(colors) }}`, `{{ random_choice(colors) }}`.

**Talk to a web API:** **HTTP request** *Method:* POST; *Address:* `https://hooks.example.com/report`;
*Headers:* `Content-Type` = `application/json`; *Body:* `{"profile": "{{ profile.name }}", "count": {{ cheap }}}`;
*Send through:* Your own connection (or *This profile's proxy*); *Save the status into:* `st`; *Save the response
into:* `reply`. A JSON reply is an object: `{{ reply.id }}`.

**Site data:** **Get cookies** (*Only the cookie named* `session`) → `cookies`; **Set cookie** `lang` = `en`;
**Delete cookies** (empty name = all of this site); **Get local storage** `cart` → `cart`; **Set local storage**
`tour_done` = `1`.

**JavaScript when nothing else fits:** **Run JavaScript** *Code:* `return [...document.querySelectorAll('.price')].map(e => e.textContent)`;
*Save the result into:* `prices`. With *Values to pass in*: `min` = `{{ limit }}`, read as `args.min`. It runs
apart from the page's own scripts, so the page can't see it.

### Lesson 8 (Level 3). Hands-off: schedules, the API, scrapers, run history

1. **Schedule** the Lesson 4 flow: Schedule tab → **Add Schedule…** → *On days, at a time*, `09:00`, Mon to Fri,
   tick the profiles, *At the same time:* 2 → **Save Schedule**. Masq must be open at that time.
2. **Every N minutes:** *Again and again*, *Minutes:* `180`.
3. **From a script:** turn on the API (Part 6.3) and call `POST /v1/flows/<id>/run` with `profile_ids` and `vars`,
   then poll `GET /v1/runs/<run id>` until every item is done, and read each item's `outputs`.
4. **A scraper:** Scrapers → **New Scraper** → addresses `https://books.toscrape.com/catalogue/page-{1-5}.html` →
   *Things I pick on the page* → **Find Items** (it finds the product cards and fields) → **Preview** → *Save:*
   CSV and Excel → **Run**. Then **Schedule** it like a flow.
5. **Read the history** in the **Runs** tab; a failed profile shows the log and a screenshot of the moment it
   failed.

### Lesson 9 (Level 4). The complete automation: a daily supplier sync

This is the final lesson. One flow uses **almost every action**, with their settings, the way a real daily job
needs them: it signs in to a supplier portal in each of your accounts (with an emailed code when asked), checks
the stock and price of every product in a CSV, fixes reorder levels, handles invoices (download, upload, archive),
writes a report, posts a summary to a webhook, remembers when it last ran, and cleans up. It runs on a schedule
in several profiles at once.

> The portal (`portal.example.com`), webmail (`mail.example.com`) and webhook are examples. Keep the structure and
> change addresses and elements for your sites. Run it with **Step Through** and stop points while you adapt it.

**Before you start**

- Flow from Lesson 7: *Get emailed code* (input `inbox`, output `code`).
- File `~/masq/skus.csv` with columns `sku,supplier,min_stock`, and a file `~/masq/remittance.csv` to upload.
- Variables of *Daily supplier sync*:

| Name | Type | Per profile | Input | Output | Starting value |
|---|---|---|---|---|---|
| `account` | Text | on | | | |
| `password` | Secret | on | | | |
| `inbox` | Text | on | | | `https://mail.example.com` |
| `skus_file` | Text | | on | | `~/masq/skus.csv` |
| `report_dir` | Text | | on | | `~/masq/reports` |
| `low_limit` | Number | | on | | `5` |
| `checked` | Number | | | on | `0` |
| `failed` | List | | | on | `[]` |

- Shared with every flow: `portal` = `https://portal.example.com`, `webhook` = `https://hooks.example.com/masq`.
- How it runs: *Pace* Normal; *Wait for the page up to* `30`; *When a step fails* Stop the flow; *Leave browsers
  open when it ends* off.
- Data tab: one row per profile with `account`, `password` and `inbox`.

**The steps.** Numbers are the step list's numbers; indentation is "inside the block above".

```text
1  Comment            Note: Daily supplier sync. In: skus.csv. Out: checked, failed. Runs Mon-Fri 07:30.
2  Breakpoint         (right-click → Skip This Step; turn it on while testing)

3  Group              Name: Prepare
4    Handle dialog      When the page shows an alert or question: Accept it (OK); Answer to type: yes
5    Set download folder Folder: {{ report_dir }}/invoices
6    Recall value       Name: last_sync; Save into variable: since; If nothing is stored yet: never
7    Set variable       Variable: today; Value: {{ today() }}
8    If                 A value {{ since }} starts with {{ today }}
9      Log message        Message: Already synced today ({{ since }}); As: Warning
10     Stop flow          End the run as: Success; Message: Nothing to do today
11   File exists        File: {{ skus_file }}; Save into variable: has_file
12   If                 A value {{ has_file }} is false
13     Fail               Message: No SKU file at {{ skus_file }}
14   Read file          File: {{ skus_file }}; As: CSV (rows with the header's names); Save into variable: rows
15   Create list        Variable: out_of_stock; Items: (empty)
16   Random text        Save into variable: report_id; Length: 8; Use: Capital letters A-Z, Numbers 0-9
17   Random number      Save into variable: jitter; Pick: A number in a range; From: 2; To: 6; Decimal places: 0

18 Block              Name: Log in; Inputs: user, pass
19   Go to              Address: {{ globals.portal }}/login; Wait until: The page is ready to use
20   Accept the cookie banner   Wait for it up to: 4
21   Clear field        Field: Label = Email
22   Type text          Field: Label = Email; Text: {{ user }}; No typing mistakes: on
23   Type text          Field: Label = Password; Text: {{ pass }}        (secret: typed exactly)
24   Check or uncheck   Checkbox or radio: Label = Keep me signed in; Make it: Unchecked
25   Click              Click: An element; Element: Role and name = button "Sign in"; This opens a new page: on
26   If                 An element  Placeholder = "6-digit code"  exists
27     Run flow           Flow: Get emailed code; Inputs: inbox = {{ inbox }}; Outputs: code
28     Type text          Field: Placeholder = 6-digit code; Text: {{ code }}; No typing mistakes: on
29     Press keys         Keys: Enter; Times: 1
30   Wait for address   Until the address: Contains; Value: /dashboard
31   Return             Outputs: signed_in = true

32 Retry              Attempts: 3; Wait between attempts: 5; Each wait is: Twice the last
33   Run block          Block: Log in; Inputs: user = {{ account }}, pass = {{ password }}; Outputs: signed_in
34 If picture shows   Picture: (the portal's "signed in" avatar); Run Then when it: Isn't showing
35   Pause for me       Note to yourself: Sign-in didn't finish. Sign in by hand, then press Resume.

36 Group              Name: Look like a person
37   Sometimes          How often (%): 40
38     Browse like a person   Kind of page: A feed, forum or listing; For: 30-60; Only do: Scroll and read, Move the mouse, Hover
39   Do one of          (three options)
40     Option 1: Move the mouse       For: 2-4
41     Option 2: Scroll               Scroll: By a distance; Pixels: 400
       Option 3: (empty: do nothing this time)
42   Wait               Seconds: {{ jitter }}

43 Group              Name: Session checks
44   Get cookies        Only the cookie named: session; Save into variable: sess
45   If                 A value {{ len(sess) }} equals 0
46     Fail               Message: Signed in but no session cookie
47   Get local storage  Key: prefs; Save into variable: prefs
48   Set local storage  Key: prefs; Value: {"density":"compact","lang":"en"}
49   Set cookie         Name: lang; Value: en; Domain: (empty for this site)
50   Run JavaScript     Code: return document.documentElement.lang; Save the result into: page_lang
51   Log message        Message: Session ok, page language {{ page_lang }}; As: Information

52 Loop               Repeat: For each item in a list; List: {{ rows }}; Put each item in: item;
                      Put the position in: i; Pause between rounds: 1-3; Stop after this many rounds: 500
53   If                 A value {{ item.sku }} is empty
54     Continue
55   Try                Put the error in: error
56     Go to              Address: {{ globals.portal }}/products/{{ url_encode(item.sku) }}; Wait until: The page has loaded
57     Wait for network response  Address contains: /api/stock/; Save the status into: st; Save the body into: stock
58     If                 A value {{ st }} is at least 400
59       Fail               Message: Stock API answered {{ st }}
60     Wait for element   Element: CSS selector = .price; Until it: Is visible
61     Read text          Element: CSS selector = .price; Save into variable: price_text
62     Set variable       Variable: price; Value: {{ number(regex_extract("[0-9][0-9.,]*", price_text)) }}
63     Read attribute     Element: CSS selector = img.product-photo; Attribute: src; Save into variable: photo
64     Read field value   Field: Label = Reorder level; Save into variable: reorder
65     Switch             Value: {{ stock.status }}
         Case in_stock:
66         Log message        Message: {{ item.sku }} ok ({{ stock.qty }} left)
         Case low:
67         Group              Name: Raise the reorder level
68           Clear field        Field: Label = Reorder level
69           Type text          Field: Label = Reorder level; Text: {{ max(item.min_stock, low_limit) }}
70           Select option      Dropdown: Label = Supplier; Choose by: Its text; Option: {{ item.supplier }}
71           Click              Element: Role and name = button "Save"
72           Wait for text      Text: Saved; Until the page: Shows the text
         Case out:
73         Add to list        List: out_of_stock; Item: {{ item.sku }}
         Otherwise:
74         Log message        Message: {{ item.sku }}: unknown status {{ stock.status }}; As: Warning
75     Increase or decrease   Variable: checked; Direction: Up; By: 1
76     Write file         File: {{ report_dir }}/stock-{{ today }}.csv; As: A CSV row;
                          Content: {{ item.sku }},{{ price }},{{ stock.status }},{{ reorder }},{{ photo }};
                          If the file exists: Add to the end
     If it fails:
77     Screenshot         Element: (empty for the page); Save as: {{ report_dir }}/errors/{{ item.sku }}.png
78     Add to list        List: failed; Item: {{ item.sku }}
79     Log message        Message: {{ item.sku }}: {{ error.message }}; As: Error
     Always, at the end:
80     Wait               Seconds: 0.5-1.5
81   If                 A value {{ len(failed) }} is greater than 20
82     Log message        Message: Too many failures, stopping the product loop; As: Error
83     Break

84 Group              Name: Invoices
85   Go to              Address: {{ globals.portal }}/invoices; Wait until: The page has loaded
86   Scroll             Scroll: To the bottom, and on while more loads; Stop after: 60
87   Count elements     Elements: CSS selector = .invoice-row; Save into variable: n_invoices
88   Read table         Rows: CSS selector = .invoice-row;
                        Columns: number = .num (text), date = .date (text), total = .total (text), link = a (attribute href);
                        Save into variable: invoices
89   Read list          Elements: CSS selector = .invoice-row .status; From each, take: Its text; Save into variable: statuses
90   Loop               Repeat: For each element on the page; Element: CSS selector = .invoice-row.unpaid;
                        Put each item in: row; Stop after this many rounds: 10
91     Double click       Element: Use a variable = {{ row }}                  (opens the quick view)
92     Wait for element   Element: Text = Download PDF; Until it: Can be used
93     Click              Element: Text = Download PDF
94     Wait for download  Save the file's path into: pdf
95     Log message        Message: Saved {{ pdf }}
96     Press keys         Keys: Escape
97   Right click        Element: CSS selector = .invoice-row:first-child       (the portal's row menu)
98   Click              Element: Text = Upload remittance
99   Upload file        Upload button or field: CSS selector = input[type=file]; Files: ~/masq/remittance.csv
100  Wait for condition Condition: An element  Text = "Uploaded"  is visible; Check every: 1
101  Drag               Drag this: CSS selector = .invoice-row.paid:first-child; Drop it: On another element; Onto: Text = Archive
102  Click and hold     Click: An element; Element: Text = Hold to confirm; Let go: When the element changes
103  Mouse on a picture Picture: (the green "Archived" badge); Do: Hover; Stay for: 1-2

104 Group             Name: Status page and navigation
105  Click              Element: Text = System status                       (opens in a new tab)
106  Wait for new tab   Switch to it: on
107  Wait for page      Until: Is quiet on the network
108  Get address or title   Read: Title; Save into variable: status_title
109  Wait for picture   Picture: (the "All systems normal" banner); Until it: Shows
110  Close tab          Close: This tab
111  Switch tab         Find the tab by: Address contains; Value: portal.example.com
112  New tab            Address: {{ globals.portal }}/dashboard
113  Close tab          Close: All other tabs
114  Go to              Address: {{ globals.portal }}/settings; Wait until: The page is ready to use
115  Go back            (to the dashboard)
116  Go forward         (to settings again)
117  Reload

118 Group             Name: Report
119  Set variable       Variable: report; Value: {{ {"id": report_id, "profile": profile.name, "checked": checked,
                        "failed": failed, "out": out_of_stock, "invoices": n_invoices, "status": status_title} }}
120  Retry              Attempts: 3; Wait between attempts: 10; Each wait is: Random around it
121    HTTP request       Method: POST; Address: {{ globals.webhook }}; Headers: Content-Type = application/json;
                          Body: {{ json_text(report) }}; Send through: Your own connection;
                          Save the status into: hook_status; Save the response into: hook_reply
122    If                 A value {{ hook_status }} is at least 300
123      Fail               Message: Webhook answered {{ hook_status }}
124  Write file         File: {{ report_dir }}/summary-{{ today }}.json; As: JSON; Content: {{ report }}; If the file exists: Replace it
125  Remove from list   List: out_of_stock; Remove: Items equal to; Value: TEST-SKU      (a test row in the CSV)
126  Store value        Name: last_sync; Value: {{ now() }}
127  Log message        Message: {{ checked }} checked, {{ len(failed) }} failed, {{ len(out_of_stock) }} out of stock

128 Group             Name: Sign out and finish
129  Hover              Element: Role and name = button "Account"; Stay for: 0.5-1.5
130  Click              Element: Text = Sign out; This opens a new page: on
131  Delete cookies     Only the cookie named: (empty for all of this site)
132  If                 A value {{ profile.tags }} contains attended
133    If                 A value {{ len(failed) }} is greater than 0
134      Pause for me       Note to yourself: {{ len(failed) }} products failed; look at the log, then Resume.
135  If                 A value {{ len(failed) }} equals 0
136    Close the browser
     Else:
137    Return             Outputs: checked = {{ checked }}, failed = {{ failed }}
```

**Why it is built this way**

| Steps | Idea |
|---|---|
| 1-2 | A Comment documents the flow; a Breakpoint turned off with *Skip This Step* is ready for testing. |
| 3-17 | **Prepare:** dialogs are answered automatically, downloads go to one folder, the run is skipped when it already ran today (**Recall value** + **If** + **Stop flow** as Success), a missing input file stops it with a clear **Fail** message, the CSV becomes a list, and **Random text/number** give a report id and a human pause. |
| 18-31 | A **Block** holds the login once. It types exactly, unticks *Keep me signed in*, and only when the portal asks for a code it **runs another flow** to read it from the webmail. **Return** hands `signed_in` back. |
| 32-35 | **Retry** gives the login 3 tries with growing waits. **If picture shows** checks by eye that the avatar is there; if not, **Pause for me** asks you to finish by hand (attended runs). |
| 36-42 | **Sometimes**, **Do one of**, **Browse like a person**, **Move the mouse**, **Scroll** and a random **Wait** make each run's rhythm different. |
| 43-51 | Session checks read and write **cookies** and **local storage**, and **Run JavaScript** reads what no action covers. |
| 52-83 | The product **Loop**: **Continue** skips empty rows, a **Try** per product means one bad product never ends the run (**If it fails** takes a screenshot, records the SKU, logs the error; **Always** rests a moment). Inside: **Wait for network response** reads the page's own API answer, waits and reads take price, photo and field value, **Switch** decides per status, the *low* case edits a form (clear, type with an expression, select, save, **Wait for text**), counters and a CSV row per product. **Break** leaves the loop when too much fails. |
| 84-103 | **Invoices:** infinite-scroll with **Scroll** (on while more loads), **Count**, **Read table**, **Read list**, a loop *for each element* that uses the element through a variable, **Wait for download**, **Right click**, **Upload file**, **Wait for condition**, **Drag**, **Click and hold** until the element changes, and **Mouse on a picture**. |
| 104-117 | **Tabs and navigation:** a link that opens a new tab, **Wait for new tab**, waits, title, **Wait for picture**, closing and switching tabs, **New tab**, **Close tab: all others**, then **Go to**, **Go back**, **Go forward** and **Reload** in the tab that is left. |
| 118-127 | **Report:** an object built with one expression (a `{{ {…} }}` object keeps its type), posted with **HTTP request** inside a **Retry** (random backoff), checked with **If** and **Fail**, saved as JSON, the list cleaned, and **Store value** remembers today's run. |
| 128-137 | **Finish:** sign out (**Hover** opens the menu), **Delete cookies**, pause only for profiles tagged *attended*, then **Close the browser** on a clean run or **Return** the outputs and leave it open to look at. |

**Run it like a professional**

1. Click step **31**'s number (stop point), **Step Through** in one profile, watch each step; then move the stop
   point down section by section.
2. **Test** every element in the open browser before the first full run; add a second way to the important ones.
3. Run in 2 profiles with *At the same time:* 2, follow each with its chip.
4. **Schedule**: *On days, at a time*, `07:30`, Mon-Fri, all profiles, *At the same time:* 3.
5. Read the outputs (`checked`, `failed`) in **Runs**, or from the API with `GET /v1/runs/<id>`.

**Coverage:** the steps above use 85 of Masq's 90 browser actions; the sub-flow *Get emailed code* (step 27) adds
the **Scraper**. The one left, **Double click and hold**, is in Lesson 5, and the Scraper's *rows* mode is in Part 8
and Lesson 8. The three *Profile and proxy* actions are in 7.18, and the 12 phone actions in Part 7.15.

---

## Part 10. Action reference

Every action, in the palette's order, with every setting the app shows. *Shown when* means the setting appears
only after another setting has that value. Settings marked *Seconds or a range* take `2` or `2-5` (a random time
in the range). Every text setting can hold `{{ }}` expressions (Part 11). Every step also has **Timing, errors
and notes** (Part 7.4).

### Browser (10)

#### Go to

Opens an address in the current tab. Choose how long to wait: until the page has fully loaded, until it is ready to use (faster), or not at all.

**Example:** Go to; Address: `https://shop.example.com/login`; Wait until: The page has loaded

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Address | Text | yes | e.g. `https://example.com` |  |  |
| Wait until | One choice |  | **The page has loaded**, The page is ready to use, Don't wait |  |  |

#### Go back

Goes one page back in the tab's history, like the browser's Back button.

**Example:** Go back

This action has no settings.

#### Go forward

Goes one page forward in the tab's history.

**Example:** Go forward

This action has no settings.

#### Reload

Reloads the page that is open.

**Example:** Reload

This action has no settings.

#### New tab

Opens a new tab and makes it the current tab. Give an address to open a page in it, or leave it empty for a blank tab.

**Example:** New tab; Address: `https://mail.example.com`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Address | Text |  | e.g. `Leave empty for a blank tab` |  |  |

#### Switch tab

Makes another tab the current tab. Find it as the newest tab, by position (1 is the first), or by part of its title or address.

**Example:** Switch tab; Find the tab by: Address contains; Value: `mail.example.com`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Find the tab by | One choice |  | **The newest tab**, Position (1 is the first), Title contains, Address contains |  |  |
| Value | Text | yes |  | Find the tab by is Position (1 is the first) / Title contains / Address contains |  |

#### Close tab

Closes the current tab, or every tab except the current one. Closing the only tab leaves a new empty one, so the browser stays open.

**Example:** Close tab; Close: All other tabs

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Close | One choice |  | **This tab**, All other tabs |  |  |

#### Close the browser

Ends the flow for this profile and closes its browser, even if the browser was open before the run or the run was told to leave it open. Steps after this one don't run.

**Example:** Close the browser

This action has no settings.

#### Handle dialog

Decides what happens to alerts, confirm boxes and prompts from now on: accept (OK) or dismiss (Cancel). For a prompt that asks for text, give the answer. Without this step every dialog is dismissed, except a page's "Leave site?", which is always accepted so the flow's own Go to isn't cancelled.

**Example:** Handle dialog; When the page shows an alert or question: Accept it (OK); Answer to type: `yes`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| When the page shows an alert or question | One choice |  | **Accept it (OK)**, Dismiss it (Cancel) |  |  |
| Answer to type, if it asks for one | Text |  |  |  |  |

#### Set download folder

Sets the folder where this run saves the files the page downloads.

**Example:** Set download folder; Folder: `~/Downloads/invoices`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Folder | File or folder | yes |  |  |  |

### Profile and proxy (3)

These steps change the profile the flow runs in, then open its browser again with the change; the flow carries on at
the next step (7.18). They fail on phones and cloud browsers.

#### New fingerprint

Gives this profile a new fingerprint seed, never the one it had, as New Seed does in the profile's settings. The browser opens again as a different device: new screen, fonts, graphics card and the rest, with a new way of moving the mouse. Its cookies and saved data stay.

**Example:** New fingerprint; Open the browser again with it now: on; Save the new seed into: `seed`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Open the browser again with it now | On/off |  | **On** |  | The browser closes and opens again, and the flow carries on at the next step with all its values. Turned off, the change waits for the browser's next launch. |
| Save the new seed into | Variable name |  |  |  |  |

#### Change proxy

Puts another proxy on this profile, from Proxies or as written here, and opens the browser again through it. A random pick never takes the proxy the profile has now. A new IP on the same proxy uses its change-IP link, or the Android phone it runs on, set up under Proxies.

**Example:** Change proxy; Change to: A random proxy from my list; Only ones no other profile uses: on; Only ones in this country: `DE`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Change to | One choice |  | **A random proxy from my list**, A proxy from my list, This proxy address, A new IP on the same proxy, No proxy |  |  |
| Proxy | A proxy from Proxies | yes |  | Change to is A proxy from my list |  |
| Only ones no other profile uses | On/off |  | **On** | Change to is A random proxy from my list |  |
| Only ones that passed their last check | On/off |  |  | Change to is A random proxy from my list | Check proxies under Proxies first: an unchecked proxy doesn't count as passed. |
| Only ones in this country | Text |  | e.g. `US` | Change to is A random proxy from my list | Two letters, as the proxy's last check found its exit IP. |
| Proxy address | Text | yes | e.g. `socks5://user:pass@host:1080` | Change to is This proxy address | Use {{ }} for one from a variable, a list or a file. |
| Open the browser again with it now | On/off |  | **On** |  | The browser closes and opens again, and the flow carries on at the next step with all its values. Turned off, the change waits for the browser's next launch. |
| Save which proxy into | Variable name |  |  |  | Its name, or its host and port: never its login. |

#### New Mobilerun proxy

Makes a new residential proxy in the country on your Mobilerun account (Settings → Licenses), adds it to Proxies, and puts it on this profile. Each one is a new IP. Mobilerun bills its traffic: 1 GB free, then by the GB.

**Example:** New Mobilerun proxy; Country: `US`; Use it for this profile: on

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Country | Country (pick from the list or type a code) | yes | e.g. `US` |  |  |
| Use it for this profile | On/off |  | **On** |  |  |
| Open the browser again with it now | On/off |  | **On** | Use it for this profile is on | The browser closes and opens again through the new proxy, and the flow carries on at the next step with all its values. |
| Wait for Mobilerun up to | Seconds or a range (2-5) |  | e.g. `120` |  | Seconds, up to 300, for Mobilerun to set the proxy up. Longer fails the step. |
| Save which proxy into | Variable name |  |  |  |  |

### Mouse (9)

#### Click

Clicks an element, or a place in the window given in pixels from the top-left corner of the page area. You can hold Shift, Option/Alt, Command or Control while clicking. Turn on "This opens a new page" when the click loads a new page, so the next step waits for it.

**Example:** Click; Click: An element; Element: Role and name = button, `Sign in`; This opens a new page: on

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Click | One choice |  | **An element**, A place in the window |  |  |
| Element | Element | yes |  | Click is An element |  |
| From the left (pixels) | Number | yes |  | Click is A place in the window |  |
| From the top (pixels) | Number | yes |  | Click is A place in the window | Counted from the top-left corner of the page area, below the address bar. |
| Hold while clicking | Several choices |  | Shift, Option, Command, Control |  |  |
| This opens a new page | On/off |  |  |  | Waits for the new page before the next step. |

#### Double click

Double-clicks an element or a place in the window.

**Example:** Double click; Element: Text = `Untitled document`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Double click | One choice |  | **An element**, A place in the window |  |  |
| Element | Element | yes |  | Double click is An element |  |
| From the left (pixels) | Number | yes |  | Double click is A place in the window |  |
| From the top (pixels) | Number | yes |  | Double click is A place in the window | Counted from the top-left corner of the page area, below the address bar. |

#### Right click

Right-clicks an element or a place in the window (opens the page's own context menu).

**Example:** Right click; Element: CSS selector = `.file-row:first-child`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Right click | One choice |  | **An element**, A place in the window |  |  |
| Element | Element | yes |  | Right click is An element |  |
| From the left (pixels) | Number | yes |  | Right click is A place in the window |  |
| From the top (pixels) | Number | yes |  | Right click is A place in the window | Counted from the top-left corner of the page area, below the address bar. |

#### Click and hold

Presses the left (or the right) mouse button on an element or a place and keeps it down: for a set time (a range such as 2-4 picks a random time), or until the watched element changes (its text, look, size, place, or it goes away). If a bot check shows up first, the run pauses for you.

**Example:** Click and hold; Element: Text = `Hold to confirm`; Let go: When the element changes

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Hold | One choice |  | **An element**, A place in the window |  |  |
| Element | Element | yes |  | Hold is An element |  |
| From the left (pixels) | Number | yes |  | Hold is A place in the window |  |
| From the top (pixels) | Number | yes |  | Hold is A place in the window | Counted from the top-left corner of the page area, below the address bar. |
| Button | One choice |  | **Left**, Right |  | A right press may open the page's menu, as it would for a person. |
| Let go | One choice |  | **After a set time**, When the element changes |  |  |
| Hold for | Seconds or a range (2-5) |  | e.g. `2` | Let go is After a set time | Seconds, or a range such as 2-4. |
| Watch | Element |  |  | Let go is When the element changes | Leave empty to watch the element being held. It counts as changed when its text, its look or state, its size or its place changes, or it goes away. The step's time limit ends the wait. |

#### Double click and hold

A click, then a second press that stays down (like a double click whose second press is held). Same choices as Click and hold, always with the left button.

**Example:** Double click and hold; On: A place in the window; x `480`, y `345`; Hold for: `1-2`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Hold | One choice |  | **An element**, A place in the window |  |  |
| Element | Element | yes |  | Hold is An element |  |
| From the left (pixels) | Number | yes |  | Hold is A place in the window |  |
| From the top (pixels) | Number | yes |  | Hold is A place in the window | Counted from the top-left corner of the page area, below the address bar. |
| Let go | One choice |  | **After a set time**, When the element changes |  |  |
| Hold for | Seconds or a range (2-5) |  | e.g. `2` | Let go is After a set time | Seconds, or a range such as 2-4. |
| Watch | Element |  |  | Let go is When the element changes | Leave empty to watch the element being held. It counts as changed when its text, its look or state, its size or its place changes, or it goes away. The step's time limit ends the wait. |

#### Mouse on a picture

Does a mouse action on a picture: Masq looks for the picture in the window, wherever the page puts it (scrolling to look for it unless you choose not to), and acts on it. Actions: click, double click, right click, hover, move there, click and hold, double click and hold, or drag (onto another picture, or a distance away). Click the picture in the editor to choose where on it to press.

**Example:** Mouse on a picture; Picture: (taken from the page); Do: Drag; Drop it: On another picture; Onto: (second picture)

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Picture | Picture | yes |  |  | Found by how it looks in the window, wherever the page puts it. Click the picture to choose where to press. |
| Do | One choice |  | **Click**, Double click, Right click, Hover, Move the mouse there, Click and hold, Double click and hold, Drag |  |  |
| Stay for | Seconds or a range (2-5) |  | e.g. `0.5-1.5` | Do is Hover | Seconds, or a range such as 1-3. |
| Button | One choice |  | **Left**, Right | Do is Click and hold | A right press may open the page's menu, as it would for a person. |
| Let go | One choice |  | **After a set time**, When the element changes | Do is Click and hold / Double click and hold |  |
| Hold for | Seconds or a range (2-5) |  | e.g. `2` | Let go is After a set time | Seconds, or a range such as 2-4. |
| Watch | Element |  |  | Let go is When the element changes | Leave empty to watch the element under the picture's press point. It counts as changed when its text, its look or state, its size or its place changes, or it goes away. |
| Drop it | One choice |  | **On another picture**, A distance away | Do is Drag |  |
| Onto | Picture | yes |  | Drop it is On another picture |  |
| Right by (pixels) | Number |  |  | Drop it is A distance away |  |
| Down by (pixels) | Number |  |  | Drop it is A distance away |  |
| If it's not in view | One choice |  | **Scroll to look for it**, Only look at what's showing |  | Scrolling looks a screen at a time, down to the bottom and then up from where it started to the top, until the step's time limit. |
| Scroll over | Element |  |  | If it's not in view is Scroll to look for it | Leave empty to scroll the page. To look through a panel that has its own scroll bar, choose the panel: the mouse goes over it first. |

#### Hover

Moves the pointer onto an element and stays there for a while (seconds or a range). Use it to open menus that appear on hover.

**Example:** Hover; Element: Text = `Account`; Stay for: `0.5-1.5`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Element | Element | yes |  |  |  |
| Stay for | Seconds or a range (2-5) |  | e.g. `0.5-1.5` |  | Seconds, or a range such as 1-3. |

#### Drag

Drags an element and drops it on another element, or a distance away (pixels right and down; negative goes left/up).
It works on pages that use the browser's own drag and drop (boards, lists you reorder, `draggable` elements) as
well as on ones that follow the mouse themselves (sliders, canvases): the mouse moves as a hand does all the way.

**Example:** Drag; Drag this: CSS = `.card#42`; Drop it: On another element; Onto: Text = `Done`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Drag this | Element | yes |  |  |  |
| Drop it | One choice |  | **On another element**, A distance away |  |  |
| Onto | Element | yes |  | Drop it is On another element |  |
| Right by (pixels) | Number |  |  | Drop it is A distance away |  |
| Down by (pixels) | Number |  |  | Drop it is A distance away |  |

#### Scroll

Scrolls with the mouse wheel the way a person does. Modes: until an element is in view; by a distance; to the bottom (stops as soon as the bottom is reached); to the bottom and on while more loads (for feeds, with a time limit); for a set time; to the top; until an element appears.

**Example:** Scroll; Scroll: To the bottom, and on while more loads; Stop after: `90`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Scroll | One choice |  | **Until an element is in view**, By a distance, To the bottom, To the bottom, and on while more loads, For a set time, To the top, Until an element appears |  |  |
| Element | Element | yes |  | Scroll is Until an element is in view / Until an element appears |  |
| Pixels (negative scrolls up) | Number | yes |  | Scroll is By a distance |  |
| Scroll for | Seconds or a range (2-5) | yes | e.g. `10 or 8-15` | Scroll is For a set time | Seconds. Stops sooner if the page ends first. |
| Stop after | Seconds or a range (2-5) |  | e.g. `60` | Scroll is To the bottom, and on while more loads | Seconds. A feed may never end, so scrolling stops after this long even if more keeps loading. |
| Over | Element |  |  | Scroll is By a distance / To the bottom / To the bottom, and on while more loads / For a set time / To the top | Leave empty to scroll the page. To scroll a panel that has its own scroll bar, choose the panel: the mouse goes over it first. |

### Like a person (6)

#### Browse like a person

Acts like a visitor on the open page for as long as you say: reads and scrolls, moves the pointer, hovers, selects text, clicks, right-clicks, opens links on the same site and comes back, uses number fields of a calculator, watches a video. Pick the kind of page so it behaves to suit it. Fixed rules, not options: it never clicks ads, never submits forms, signs in, buys, posts or downloads, and never leaves the site.

To have it press a site's own button (a tool's "Run browser check", a "Show more"), write the button's words in **Also press**. It scrolls to the button and presses it once, partway through the visit, even when Click is off. Only the buttons you name are pressed this way, and never an ad. If the page has no such button, or the time runs out first, the run log says so.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Browse like a person; Kind of page: An article or blog; For: `45-90`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Kind of page | One choice |  | **Any page**, An article or blog, A shop or product page, A calculator or tool, A video page, A feed, forum or listing |  | Sets what it does and how: an article is read slowly, a shop's products are looked at and opened, a calculator's fields are used, a video is watched. |
| For | Seconds or a range (2-5) |  | e.g. `45-90` |  | Seconds, or a range such as 45-90. |
| Only do | Several choices |  | Scroll and read, Move the mouse, Hover, Select text, Click, Right-click, Open links, Use number fields, Watch |  | Leave all off to do what suits the kind of page. Whatever is chosen, it never clicks an ad, submits a form, signs in, buys or posts, and it stays on this site. |
| Also press | Text |  | e.g. `Run browser check` |  | Buttons or links on this page to press once each, by what they say: one per line, or separated by commas. It scrolls to each and presses it at a natural moment, even when Click is off. Only what you name here; never an ad. |

#### Warm up a social account

Opens the site's home feed and uses it as a new member does: scrolls and reads, watches videos, opens a post now and
then and comes back. Sign in to the account in the profile once yourself first: Masq never signs in. Fixed rules, not
options: it never likes, follows, comments, shares, saves, posts or sends a message. If no one is signed in, the step
fails. At an identity check the run pauses so you can confirm the account in the browser, then resume. Gmail reads
the inbox (4.4).

The step's time limit does not apply (it runs as long as it needs).

**Example:** Warm up a social account; Site: Reddit; For: `180-300`; Only do: Scroll the feed, Open posts

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Site | One choice |  | Facebook, **Instagram**, X (Twitter), TikTok, YouTube, LinkedIn, Reddit, Pinterest, Threads, Gmail (reads the inbox) |  | Sign in to the account in this profile once yourself first. Masq never signs in. |
| For | Seconds or a range (2-5) |  | e.g. `180-300` |  | Seconds, or a range such as 180-300. |
| Only do | Several choices |  | Scroll the feed, Watch videos, Open posts, Hover, Move the mouse, Search |  | Leave all off to do what suits the site. Whatever is chosen, it never likes, follows, comments, shares, saves, posts or sends a message. |
| Search for | Text |  | e.g. `running shoes, or {{ topic }}` |  | Optional. Looked up with the site's own search, part way through. |

#### Move the mouse

The pointer wanders over the page without aiming at anything: short drifts, sometimes a longer move, and rests in between.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Move the mouse; For: `3-6`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| For | Seconds or a range (2-5) |  | e.g. `3-6` |  | Seconds, or a range such as 3-6. |

#### Accept the cookie banner

Presses Accept on a cookie or consent banner if the page shows one. A page without a banner is fine: the flow carries on.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Accept the cookie banner; Wait for it up to: `3`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Wait for it up to | Seconds or a range (2-5) |  | e.g. `3` |  | Seconds. A banner often shows a moment after the page does. |

#### Solve captcha

Solves a reCAPTCHA v2 or Cloudflare Turnstile on the page, in this profile's own browser: first for free in the
browser (the box pressed like a person, reCAPTCHA's audio challenge heard on this computer), then with your captcha
service if one is set up (Settings → Captcha, 6.5.1). Put it where the captcha is, usually just before the form's
send button. A page without a captcha is fine: the flow carries on. If it can't be solved, the step fails, so a
**Retry** or **Try** block can take over. A flow with this step doesn't pause for a captcha its pages show on
arrival: the step deals with it where you put it.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Solve captcha; Captcha: Whichever shows; Solve it: In the browser first, then my captcha service; Save how it went into: `how`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Captcha | One choice |  | **Whichever shows**, reCAPTCHA, Cloudflare Turnstile |  |  |
| Solve it | One choice |  | **In the browser first, then my captcha service**, Only in the browser (free), Only with my captcha service |  | In the browser: Masq presses the box like a person and, for reCAPTCHA, answers the audio challenge with speech-to-text on this computer. The service is the one in Settings → Captcha, paid per solve. |
| Wait for it up to | Seconds or a range (2-5) |  | e.g. `5` |  | Seconds. No captcha by then is fine: the flow carries on. |
| Save how it went into | Variable name |  |  |  | local, service, or none when no captcha showed. |

#### Bot checks from here

Changes the flow's setting **When a bot check shows** (7.8) for the steps after this one. Use it when a flow solves
captchas its own way and shouldn't stop for you: with **Ignore it** the run never solves or pauses for a bot check by
itself, so your own steps (an If on the address, a Solve captcha step with Retries) deal with it; with **Try to solve
it, never pause** a reCAPTCHA or Turnstile is solved where a page lands, and a check left showing doesn't stop the run.
A flow it runs after this goes by it too, unless that flow has its own setting.

The step's time limit does not apply.

**Example:** Bot checks from here; When a bot check shows: Ignore it

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| When a bot check shows | One choice |  | **Ignore it**, Try to solve it, never pause, Try to solve it, then pause, Pause for me |  | Ignore it: the run never solves or pauses for a bot check by itself, so your own steps (an If on the address, a Solve captcha step with Retries) deal with it. Try to solve it, never pause: a reCAPTCHA or Turnstile is solved (in the browser, then your captcha service), and a check left showing doesn't stop the run. |

### Keyboard (6)

#### Type text

Types text into a field with human-like timing, sometimes with a small typing mistake it then fixes. Turn on "Clear the field first" to replace what is there, and "No typing mistakes" for exact values (always on for secret values). The text can hold variables, like `{{ email }}`.

**Example:** Type text; Field: Label = `Email`; Text: `{{ account }}`; Clear the field first: on

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Field | Element | yes |  |  |  |
| Text | Text | yes |  |  |  |
| Clear the field first | On/off |  |  |  |  |
| No typing mistakes | On/off |  |  |  | On by default for secret values. |

#### Press keys

Presses keys or key combinations, a number of times, optionally in a given field first. Names: Enter, Tab, Escape, Backspace, ArrowDown, and combos like Meta+A or Control+Shift+K. On Windows and Linux, Meta+key is sent as Control+key.

**Example:** Press keys; Keys: `Enter`; Times: `1`; In this field: Placeholder = `Search`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Keys | Keys | yes | e.g. `Enter, Tab, Meta+A` |  |  |
| Times | Number |  | e.g. `1` |  |  |
| In this field (optional) | Element |  |  |  |  |

#### Clear field

Empties a text field.

**Example:** Clear field; Field: Label = `Coupon code`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Field | Element | yes |  |  |  |

#### Select option

Chooses an option in a dropdown, by its text, its value, or its position (1 is the first).

**Example:** Select option; Dropdown: Label = `Country`; Choose by: Its text; Option: `India`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Dropdown | Element | yes |  |  |  |
| Choose by | One choice |  | **Its text**, Its value, Its position (1 is the first) |  |  |
| Option | Text | yes |  |  |  |

#### Check or uncheck

Makes a checkbox or radio button checked, unchecked, or the opposite of what it is.

**Example:** Check or uncheck; Checkbox or radio: Label = `Remember me`; Make it: Checked

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Checkbox or radio | Element | yes |  |  |  |
| Make it | One choice |  | **Checked**, Unchecked, The opposite |  |  |

#### Upload file

Puts files from this computer into an upload button or file field.

**Example:** Upload file; Upload button or field: CSS = `input[type=file]`; Files: `~/reports/stock.csv`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Upload button or field | Element | yes |  |  |  |
| Files | Files | yes |  |  |  |

### Wait (10)

#### Wait

Waits a number of seconds. A range such as 2-5 waits a random time in it, so runs don't all look the same.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Wait; Seconds: `2-5`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Seconds | Seconds or a range (2-5) | yes | e.g. `2 or 2-5` |  | A range such as 2-5 waits a random time in it. |

#### Wait for element

Waits until an element is visible, exists, is hidden or gone, can be used (enabled), or stops moving.

**Example:** Wait for element; Element: Text = `Added to your cart`; Until it: Is visible

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Element | Element | yes |  |  |  |
| Until it | One choice |  | **Is visible**, Exists on the page, Is hidden or gone, Can be used, Stops moving |  |  |

#### Wait for picture

Waits until a picture shows in the window, or is gone. The step's time limit ends the wait.

**Example:** Wait for picture; Picture: (logo); Until it: Shows

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Picture | Picture | yes |  |  | Looked for in what the window shows, or anywhere on the page when it scrolls to look. The step's time limit ends the wait. |
| Until it | One choice |  | **Shows**, Is gone |  |  |
| If it's not in view | One choice |  | Scroll to look for it, **Only look at what's showing** | Until it is Shows | Scrolling moves the page, so the next steps start where the picture was found. Waiting for a picture to go away only looks at what is showing. |
| Scroll over | Element |  |  | If it's not in view is Scroll to look for it | Leave empty to scroll the page. To look through a panel that has its own scroll bar, choose the panel: the mouse goes over it first. |

#### Wait for text

Waits until the page shows a text, or no longer shows it.

**Example:** Wait for text; Text: `Order placed`; Until the page: Shows the text

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Text | Text | yes |  |  |  |
| Until the page | One choice |  | **Shows the text**, No longer shows the text |  |  |

#### Wait for address

Waits until the address contains a text, is exactly a text, or matches a pattern (regular expression).

**Example:** Wait for address; Until the address: Contains; Value: `/dashboard`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Until the address | One choice |  | **Contains**, Is exactly, Matches a pattern |  |  |
| Value | Text | yes |  |  |  |

#### Wait for page

Waits until the page has loaded, is ready to use, or is quiet on the network.

**Example:** Wait for page; Until: Is quiet on the network

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Until | One choice |  | **Has loaded**, Is ready to use, Is quiet on the network |  |  |

#### Wait for condition

Checks a condition again and again (every 0.5 s by default) and goes on when it is true.

**Example:** Wait for condition; Condition: An element `.spinner` is hidden; Check every: `1`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Condition | Condition | yes |  |  |  |
| Check every | Seconds or a range (2-5) |  | e.g. `0.5` |  |  |

#### Wait for download

Waits for a download to finish and can save the file's path into a variable. Put it right after the step that starts the download.

**Example:** Wait for download; Save the file's path into: `invoice_file`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Save the file's path into | Variable name |  |  |  |  |

#### Wait for new tab

Waits for a new tab to open (for example after a click on a link that opens in a new tab) and switches to it unless you turn that off.

**Example:** Wait for new tab; Switch to it: on

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Switch to it | On/off |  | **On** |  |  |

#### Wait for network response

Waits for a network response whose address contains a text, and can save its status and body. Put it right after the step that makes the request; it takes the first matching response since that step began.

**Example:** Wait for network response; Address contains: `/api/cart`; Save the status into: `cart_status`; Save the body into: `cart`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Address contains | Text | yes |  |  |  |
| Save the status into | Variable name |  |  |  |  |
| Save the body into | Variable name |  |  |  |  |

### Read from page (9)

#### Read text

Reads the visible text of an element into a variable.

**Example:** Read text; Element: CSS = `.price`; Save into variable: `price`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Element | Element | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Read attribute

Reads an attribute of an element (href, src, data-id, …) into a variable.

**Example:** Read attribute; Element: Text = `Download invoice`; Attribute: `href`; Save into variable: `invoice_url`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Element | Element | yes |  |  |  |
| Attribute | Text | yes | e.g. `href` |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Read field value

Reads what is in a form field into a variable.

**Example:** Read field value; Field: Label = `Quantity`; Save into variable: `qty`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Field | Element | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Read list

Reads every element that matches, taking from each its text, an attribute, or its HTML, into a list.

**Example:** Read list; Elements: CSS = `.result a`; From each, take: An attribute; Attribute: `href`; Save into variable: `links`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Elements (all that match) | Element | yes |  |  |  |
| From each, take | One choice |  | **Its text**, An attribute, Its HTML |  |  |
| Attribute | Text | yes | e.g. `href` | From each, take is An attribute |  |
| Save into variable | Variable name | yes |  |  |  |

#### Read table

Reads repeating rows (table rows, cards) into a list of objects. For each column give a name, a selector inside the row, and whether to take its text or an attribute.

**Example:** Read table; Rows: CSS = `table#orders tbody tr`; Columns: `id` = `td:nth-child(1)`, `total` = `td.total`; Save into variable: `orders`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Rows (all that match) | Element | yes |  |  |  |
| Columns | Columns | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Count elements

Counts the elements that match and saves the number.

**Example:** Count elements; Elements: CSS = `.cart-item`; Save into variable: `items_in_cart`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Elements | Element | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Get address or title

Reads the page's address, title, or all its visible text into a variable.

**Example:** Get address or title; Read: Title; Save into variable: `title`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Read | One choice |  | **Address**, Title, Visible text |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Screenshot

Takes a picture of the page or of one element. Optionally choose where to save it, and save the file's path into a variable. A name that ends in neither .png nor .jpg gets .png added.

**Example:** Screenshot; Element: (empty for the page); Save as: `~/shots/{{ profile.name }}.png`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Element (empty for the page) | Element |  |  |  |  |
| Save as (optional) | File or folder |  |  |  |  |
| Save the file's path into | Variable name |  |  |  |  |

#### Scraper

The Scraper inside a flow. Mode 1, Scrape rows: every scraper setting (items and fields, next pages, each item's page, links across a site, files in eight formats), from the page open now or from a list of addresses; the rows go into a variable. Mode 2, Pull out one value: finds one thing in the page text, one element, a variable or the address: all of it, a one-time code, a number, an email, a link, a phone number, the text between two texts, or a regex pattern; it can keep looking and reload while it waits (for an emailed code).

The step's time limit does not apply (it runs as long as it needs).

**Example:** Scraper; What to do: Pull out one value into a variable; Look in: All the text on the page; Find: A code (a one-time password); Code length: `6`; Keep looking for up to: `90`; While looking, reload the page every: `15`; Save into variable: `otp`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| What to do | One choice |  | **Scrape rows (every scraper setting)**, Pull out one value into a variable |  |  |
| Start from | One choice |  | The page open now, **These addresses** | What to do is Scrape rows (every scraper setting) |  |
| Addresses | Text |  |  | Start from is These addresses | One per line; {1-20} stands for every number from 1 to 20. |
| Save the rows into variable | Variable name |  | default **scraped** | What to do is Scrape rows (every scraper setting) | A list with a row (an object) for each item. A summary (rows, pages, files) goes in scrape. |
| Look in | One choice |  | **All the text on the page**, One element, Some text or a variable, The page address | What to do is Pull out one value into a variable | The page's text includes the frames in it, where many webmail sites show the message. |
| Element | Element | yes |  | Look in is One element |  |
| From it, read | One choice |  | **Its text**, Its value (a field), An attribute, Its HTML | Look in is One element |  |
| Attribute | Text | yes | e.g. `href` | From it, read is An attribute |  |
| Text | Text | yes | e.g. `{{ email_body }}` | Look in is Some text or a variable |  |
| Find | One choice |  | **All of it**, A code (a one-time password), A number, An email address, A web address, A phone number, The text between two pieces of text, A pattern (regular expression) | What to do is Pull out one value into a variable |  |
| Code length | Text |  | e.g. `4-8` | Find is A code (a one-time password) | One number, like 6, or a range, like 4-8. Digits that are part of a date, a price or a phone number are left out. |
| The code can have capital letters too (like A7K2Q9) | On/off |  |  | Find is A code (a one-time password) |  |
| Written near the words | Text |  | e.g. `code, OTP, verification, PIN…` | Find is A code (a one-time password) | Comma separated. A code next to one of these comes first. Empty: the usual words, in several languages. |
| After | Text | yes | e.g. `Your code is` | Find is The text between two pieces of text |  |
| Up to | Text |  | e.g. `The end of the line` | Find is The text between two pieces of text |  |
| Pattern | Text | yes | e.g. `Order (\d+)` | Find is A pattern (regular expression) | A regular expression. With a group in brackets, only the group is kept. |
| If there are several | One choice |  | **Take the first**, Take the last, Take them all, as a list | What to do is Pull out one value into a variable | In reading order: in a mailbox, the first is usually the newest message. |
| Keep looking for up to (seconds) | Seconds or a range (2-5) |  | e.g. `0` | What to do is Pull out one value into a variable | For something that comes a little later, like an email with a code: the page is read again every second until it shows. |
| While looking, reload the page every (seconds) | Seconds or a range (2-5) |  | e.g. `Never` | Look in is All the text on the page / One element | For a mailbox that doesn't show new mail by itself. |
| Save into variable | Variable name | yes | e.g. `code` | What to do is Pull out one value into a variable |  |
| If it isn't found | One choice |  | **The step fails**, Leave the variable empty and go on | What to do is Pull out one value into a variable |  |

### AI (1)

#### Ask AI

Asks an AI a question while the flow runs, and saves the answer into a variable. It uses the AI chosen for
**Ask AI step** in Settings → AI (6.5): Claude with your own API key unless you picked another. **Which AI** (or the
flow's **Which AI**, 7.8) picks an AI on this computer, an online one, or one by name for this step instead. Good for reading a
messy page, choosing between options, sorting, or writing a reply. It only reads: it never presses or types in the
page. Billed to that AI's account. The **Model** setting applies to Claude only.

**Example:** Ask AI; Question or job: `Is this product in stock? Reply yes or no.`; Show it the page: The page's
text; Answer as: Yes or no (true/false); Save the answer into: `in_stock`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Question or job | Text | yes | e.g. `Is this product in stock? Reply yes or no.` |  | Use {{ }} for values from the flow. The AI only reads; it never presses or types in the page. |
| Show it the page | One choice |  | **The page's text**, A picture of the window, The text and a picture, Nothing, only the question |  |  |
| Answer as | One choice |  | **Text**, Named values, Yes or no (true/false), A number, One of a list, A list of text |  |  |
| Values to give back | Text | yes | e.g. `name, price, in stock` | Answer as is Named values | Comma separated. The answer is an object with them, read with dots: {{ answer.price }}. |
| Choices | Text | yes | e.g. `positive, neutral, negative` | Answer as is One of a list | Comma separated. The answer is exactly one of them. |
| Save the answer into | Variable name | yes | e.g. `answer` |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), or one AI by name |  | The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| Model | One choice |  | **The one in Settings**, Claude Opus 5.5, Claude Sonnet 5.5, Claude Haiku 5.5 (fastest), Claude Fable 5.2 |  | Used when Claude answers. |
| Thinking | One choice |  | Quick, **Normal**, Careful |  |  |

### Accounts (7)

These steps make and use the profile's own accounts on sites. The whole story, with the rules that are always on, is
in [SIGNUPS.md](SIGNUPS.md). They run in the profile's own browser, not on phones or cloud browsers, and a run with
a Sign up step runs on one profile.

#### Sign up

Makes an account on the site with the profile's own email, name and birthday, screen by screen, and saves the login.
Stops for you on a phone number, card or ID check.

**Example:** Sign up; Site: `example.com`; Save the account into: `account`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Site | Text | yes | e.g. `https://example.com` |  | The site's home page or its sign-up page. |
| Email | One choice |  | **The profile's own (Sign-up details)**, The profile's IMAP mailbox |  | Set the address, name and birthday in the profile's Sign-up details. Gmail is read in this profile's own browser. |
| If this profile already has an account there | One choice |  | **Finish it, or log in**, Stop with an error, Do nothing |  |  |
| Use Continue with Google when offered | On/off |  | **On** |  |  |
| Look round the site first | On/off |  | **On** |  |  |
| Close tutorials afterwards | On/off |  | **On** |  |  |
| Wait for each mail up to | Seconds |  | e.g. `300` |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), or one AI by name |  | The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| Save the account into | Variable name |  | e.g. `account` |  | {{ account.email }}, {{ account.username }}, {{ account.password }}, {{ account.status }}. |

#### Sign up on several sites

Signs the profile up on each site in a list, one after another with a pause between them. A site that stops (it
wants a phone number, it's refused, it fails) is noted and the next one goes on. Stopping the run stops it all.

**Example:** Sign up on several sites; Sites: `example.com, other.org, third.net`; Save the results into: `accounts`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Sites | Text | yes | e.g. `example.com, other.org` |  | Commas, spaces or new lines between them, or a list from {{ }}. Up to 20, each once. |
| Email | One choice |  | **The profile's own (Sign-up details)**, The profile's IMAP mailbox |  | Set the address, name and birthday in the profile's Sign-up details. Gmail is read in this profile's own browser. |
| If this profile already has an account on one | One choice |  | **Go on to the next site**, Finish it, or log in |  |  |
| Use Continue with Google when offered | On/off |  | **On** |  |  |
| Look round the site first | On/off |  | **On** |  |  |
| Close tutorials afterwards | On/off |  | **On** |  |  |
| Wait for each mail up to | Seconds |  | e.g. `300` |  |  |
| Pause between sites | Seconds |  | e.g. `30-90` |  | Empty: a random 30 to 90 seconds. |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), or one AI by name |  | The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| Save the results into | Variable name |  | e.g. `accounts` |  | A list, one per site: {{ accounts[0].site }}, .status, .email, .username, .error. Passwords stay in the saved logins. |

#### Log in

Logs in to the site with the profile's saved login, typing the 2FA code when one is saved.

**Example:** Log in; Site: `https://example.com`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Site | Text | yes | e.g. `https://example.com` |  |  |
| If the password is refused | One choice |  | **Reset it by email and save the new one**, Stop with an error |  |  |
| Close tutorials afterwards | On/off |  | **On** |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), or one AI by name |  | The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| Save how it went into | Variable name |  | e.g. `login` |  |  |

#### Get email code

Waits for the site's mail in the profile's inbox and reads the code (or the link) out of it, after checking it's the
right mail. Use it after your own steps made the site send one.

**Example:** Get email code; From site: `example.com`; Put it in the page: on

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| From site | Text |  | e.g. The page's own site |  | Only mails from this site count. Empty: the site of the page in front. |
| The site sends | One choice |  | **Whatever the site sends**, Numbers, Letters and numbers, Words, A link |  |  |
| Mails sent since | One choice |  | **This step started**, A number of minutes ago |  |  |
| Minutes | Number |  | e.g. `10` | Mails sent since is A number of minutes ago |  |
| Wait for it up to | Seconds |  | e.g. `300` |  |  |
| Put it in the page | On/off |  | **On** |  | Types the code into the page's code box, or opens the link in this tab. |
| Email | One choice |  | **The profile's own**, The profile's IMAP mailbox |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), or one AI by name |  | The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| Save the code into | Variable name |  | e.g. `code` |  |  |

#### Get 2FA code

The current code from the 2FA secret saved in the profile's login for the site.

**Example:** Get 2FA code; Site: `example.com`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Site | Text |  | e.g. The page's own site |  |  |
| Type it into the page's code box | On/off |  | **On** |  |  |
| Save the code into | Variable name |  | e.g. `code` |  |  |

#### Check account

Opens the site and tells whether the profile is still logged in.

**Example:** Check account; Site: `https://example.com/app`; Save the result into: `health`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Site | Text | yes | e.g. `https://example.com` |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), or one AI by name |  | The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| Save the result into | Variable name |  | e.g. `health` |  | logged_in, logged_out, needs_verification or locked. |

#### Close tutorials

Closes welcome tours, "what's new" boxes and other pop-ups until the page has been clear for a few seconds.

**Example:** Close tutorials; Keep looking for up to: `20`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Keep looking for up to | Seconds |  | e.g. `20` |  |  |
| Save how many it closed into | Variable name |  |  |  |  |

### Phone (11)

Every phone step works when the flow runs on a phone (Part 7.15). In a profile's browser it fails with *This is a
phone step: it works when the flow runs on a phone*.

#### Tap

A finger tap, as a person makes it.

**Example:** Tap; Tap on: Something showing a text; Text: `Log in`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Tap on | One choice |  | **Something showing a text**, A place on the screen, A text, or else a place (recorded taps) |  |  |
| Text | Text | yes | e.g. `Log in` | Tap on: Something showing a text, or A text, or else a place | A button's or a link's words, its description, or its id. Whole matches come first, case aside. The step waits for it to show, up to its time limit. |
| Which one, if several | Number |  | e.g. `1` | Tap on: Something showing a text, or A text, or else a place |  |
| Across | Number | yes |  | Tap on: A place on the screen, or A text, or else a place | In the phone's own screen units: pixels on Android, points on an iPhone. |
| Down | Number | yes |  | Tap on: A place on the screen, or A text, or else a place |  |
| Long press | On/off |  |  |  |  |
| Hold for (seconds) | Number |  | e.g. `1` | Long press: on |  |

#### Swipe

Scrolls a feed or a page, or drags.

**Example:** Swipe; Finger moves: Up; How far: `60`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Finger moves | One choice |  | **Up (shows what is further down)**, Down (shows what is above), Left, Right, Between two places |  |  |
| How far (% of the screen) | Number |  | e.g. `60` | Finger moves: Up, Down, Left or Right |  |
| From across, From down, To across, To down | Number | yes |  | Finger moves: Between two places |  |
| Taking (seconds) | Number |  | e.g. `0.4` |  |  |

#### Type on the phone

Types with the phone's keyboard, at a person's pace.

**Example:** Type on the phone; Text: `{{ email }}`; Tap this first: `Email`; Press Enter after: on

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Text | Text | yes |  |  |  |
| Tap this first (optional) | Text |  | e.g. `Email` |  | The field's text or hint. Empty: types into the field that has the cursor. |
| Clear the field first | On/off |  |  |  |  |
| Press Enter after | On/off |  |  |  |  |

#### Phone button

Android's own buttons.

**Example:** Phone button; Button: Back; Times: `2`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Button | One choice |  | **Back**, Home, Recent apps, Open notifications, Open quick settings, Enter, Delete (backspace), Tab |  |  |
| Times | Number |  | e.g. `1` |  |  |

#### Phone app

Install, open and close apps. An iPhone can only install and uninstall: tap its icon to open it.

**Example:** Phone app; Do: Open it; App: `com.instagram.android`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Do | One choice |  | **Open it**, Close it, Close it and clear its data, Install it, Uninstall it |  |  |
| App | Text | yes | e.g. `com.instagram.android` |  | The package name on Android. To install on an iPhone: its bundle ID or App Store number. Clearing data signs you out of the app. |

The step's time limit does not apply (an install can take minutes).

#### Open a link on the phone

A web address opens in the browser, an app link in its app.

**Example:** Open a link on the phone; Link: `https://example.com`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Link | Text | yes | e.g. `https://example.com or myapp://page` |  |  |
| In this app (optional, Android) | Text |  | e.g. `com.android.chrome` |  |  |

#### Wait for text on the phone

The screen is read about once a second; the step's time limit ends the wait.

**Example:** Wait for text on the phone; Text: `Welcome`; Until it: Shows

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Text | Text | yes |  |  |  |
| Until it | One choice |  | **Shows**, Is gone |  |  |

#### Read the phone

Text comes one piece per line, in reading order.

**Example:** Read the phone; Read: All the text on the screen; Save into variable: `screen`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Read | One choice |  | **All the text on the screen**, Which app is in front, The clipboard |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Copy to the phone's clipboard

Then paste it with a long press, as a person would.

**Example:** Copy to the phone's clipboard; Text: `{{ caption }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Text | Text | yes |  |  |  |

#### Phone screenshot

A PNG of the whole screen.

**Example:** Phone screenshot; Save as: `~/shots/{{ profile.name }}.png`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Save as (optional) | File or folder |  |  |  |  |
| Save the file's path into | Variable name |  |  |  |  |

#### Ask the phone's AI

Mobilerun's AI agent does the job on the phone, looking at the screen as a person would. It is billed by
Mobilerun in AI credits, and is slower and less exact than steps.

**Example:** Ask the phone's AI; What to do: `Open the Play Store and read the rating of WhatsApp`; Answer with
these fields: `rating`; Save the answer into: `answer`. Then `{{ answer.rating }}`.

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| What to do | Text | yes | e.g. `Open Instagram, search home cooking and like 3 posts` |  |  |
| Answer with these fields (optional) | Text |  | e.g. `name, price` |  | Comma separated. Then the answer is an object with them, read with dots: `{{ answer.price }}`. Empty: the AI's own words. |
| Save the answer into | Variable name |  |  |  |  |
| Give it up to (seconds) | Number |  | e.g. `600` |  |  |
| At most this many steps | Number |  | e.g. `100` |  |  |
| AI model (optional) | Text |  | e.g. `mobilerun/mobile-agent-fast` |  |  |

The step's time limit does not apply: **Give it up to** does.

### Variables and data (9)

#### Set variable

Sets a variable to a text, a number, or an expression such as `{{ count + 1 }}`. Saving into a new name makes a new variable.

**Example:** Set variable; Variable: `report_name`; Value: `stock-{{ today() }}.csv`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Variable | Variable name | yes |  |  |  |
| Value | Text |  |  |  | Text, a number, or an expression such as {{ count + 1 }}. |

#### Increase or decrease

Counts a number variable up or down by an amount (1 if empty). A variable that is still empty counts from 0.

**Example:** Increase or decrease; Variable: `done`; Direction: Up; By: `1`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Variable | Variable name | yes |  |  |  |
| Direction | One choice |  | **Up**, Down |  |  |
| By | Number |  | e.g. `1` |  |  |

#### Random number

Makes a random number: in a range (From and To can both come up; set decimal places, 0 = whole number), or one of your own numbers with equal chances.

**Example:** Random number; Save into variable: `qty`; Pick: A number in a range; From `1`; To `3`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Save into variable | Variable name | yes |  |  |  |
| Pick | One choice |  | **A number in a range**, One of my numbers |  |  |
| From | Number |  | e.g. `1` | Pick is A number in a range |  |
| To | Number |  | e.g. `100` | Pick is A number in a range |  |
| Decimal places | Number |  | e.g. `0` | Pick is A number in a range | 0 gives a whole number. From and To can both come up. |
| Numbers | Text | yes | e.g. `5, 10, 25` | Pick is One of my numbers | Separated by commas or spaces; one is picked with equal chances. |

#### Random text

Makes a random string with a secure generator, for a password, a username or a code. Tick the kinds of characters to use (each ticked kind appears at least once, so it fits password rules), or give your own set of characters.

**Example:** Random text; Save into variable: `ref`; Length: `10`; Use: Capital letters, Numbers

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Save into variable | Variable name | yes |  |  |  |
| Length | Number |  | e.g. `12` |  |  |
| Use | Several choices |  | Small letters a-z, Capital letters A-Z, Numbers 0-9, Special characters !@#$% |  | Leave all off for letters and numbers. Each kind ticked appears at least once, so it fits password rules. |
| Only these characters | Text |  | e.g. `abc123` |  | Optional. When filled in, Use is ignored. |

#### Create list

Makes a list from your own items, one per line (empty lines are skipped; a line may use `{{ }}`). Read items as `{{ colors[0] }}` (first), `{{ colors[-1] }}` (last), `{{ len(colors) }}` (how many).

**Example:** Create list; Variable: `colors`; Items: `red` / `green` / `blue` (one per line)

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Variable | Variable name | yes |  |  |  |
| Items, one per line | Text |  | e.g. `red green blue` |  | Each line is one item; empty lines are skipped. A line may use {{ }}. |

#### Add to list

Adds an item to the end of a list variable.

**Example:** Add to list; List: `failed`; Item: `{{ item.sku }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| List | Variable name | yes |  |  |  |
| Item | Text |  |  |  |  |

#### Remove from list

Removes items equal to a value, or the item at a position (from 0), from a list.

**Example:** Remove from list; List: `queue`; Remove: The item at position; Value: `0`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| List | Variable name | yes |  |  |  |
| Remove | One choice |  | **Items equal to**, The item at position |  |  |
| Value | Text | yes |  |  |  |

#### Store value

Remembers a value for this profile between runs: a counter, the last item handled, a date. Read it back with Recall value.

**Example:** Store value; Name: `last_sync`; Value: `{{ now() }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Name | Text | yes |  |  |  |
| Value | Text |  |  |  |  |

#### Recall value

Reads a value stored with Store value into a variable, with a default if nothing is stored yet.

**Example:** Recall value; Name: `last_sync`; Save into variable: `since`; If nothing is stored yet: `never`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Name | Text | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |
| If nothing is stored yet | Text |  |  |  |  |

### Files (3)

#### Read file

Reads a file from this computer: the whole text, each line as a list item, a CSV (rows named by the header), or JSON.

**Example:** Read file; File: `~/data/products.csv`; As: CSV; Save into variable: `products`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| File | File or folder | yes |  |  |  |
| As | One choice |  | **The whole text**, Each line as a list item, CSV (rows with the header's names), JSON |  | With each line as an item, empty lines are skipped. The first item is {{ lines[0] }}, the second {{ lines[1] }}, the last {{ lines[-1] }}; {{ len(lines) }} is how many there are. Use your variable's name in place of lines. |
| Save into variable | Variable name | yes |  |  |  |

#### Write file

Writes text, a CSV row, or JSON to a file, adding to the end or replacing it.

**Example:** Write file; File: `~/reports/stock.csv`; As: A CSV row; Content: `{{ item.sku }},{{ price }}`; If the file exists: Add to the end

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| File | File or folder | yes |  |  |  |
| As | One choice |  | **Text**, A CSV row, JSON |  |  |
| Content | Text |  |  |  |  |
| If the file exists | One choice |  | **Add to the end**, Replace it |  |  |

#### File exists

Saves true or false: does a file exist on this computer?

**Example:** File exists; File: `~/data/skip.txt`; Save into variable: `has_skip`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| File | File or folder | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

### Web requests (1)

#### HTTP request

Sends a web request (GET, POST, PUT, PATCH, DELETE) with headers and a body, through this profile's proxy or your own connection. A JSON answer becomes an object you can read with dots (`{{ reply.data.id }}`).

**Example:** HTTP request; Method: POST; Address: `https://hooks.example.com/stock`; Body: `{{ json_text(report) }}`; Send through: Your own connection; Save the response into: `reply`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Method | One choice |  | **GET**, POST, PUT, PATCH, DELETE |  |  |
| Address | Text | yes |  |  |  |
| Headers | Name and value pairs |  |  |  |  |
| Body | Text |  |  |  |  |
| Send through | One choice |  | **This profile's proxy**, Your own connection |  |  |
| Save the status into | Variable name |  |  |  |  |
| Save the response into | Variable name |  |  |  |  |

### Site data (5)

#### Get cookies

Reads the cookies of this site (or only one by name) into a variable.

**Example:** Get cookies; Only the cookie named: `session`; Save into variable: `sess`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Only the cookie named | Text |  |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Set cookie

Sets a cookie for this site or another domain.

**Example:** Set cookie; Name: `lang`; Value: `en`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Name | Text | yes |  |  |  |
| Value | Text |  |  |  |  |
| Domain (empty for this site) | Text |  |  |  |  |

#### Delete cookies

Deletes one cookie by name, or all of this site's cookies.

**Example:** Delete cookies; Only the cookie named: (empty = all of this site)

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Only the cookie named (empty for all of this site) | Text |  |  |  |  |

#### Get local storage

Reads a key from the site's local storage.

**Example:** Get local storage; Key: `cart`; Save into variable: `cart_json`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Key | Text | yes |  |  |  |
| Save into variable | Variable name | yes |  |  |  |

#### Set local storage

Writes a key into the site's local storage.

**Example:** Set local storage; Key: `seen_tour`; Value: `1`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Key | Text | yes |  |  |  |
| Value | Text |  |  |  |  |

### Conditions and loops (13)

#### If

Runs the steps in Then when its conditions are true; add Else if branches and an Else for the other cases. Conditions compare values, test an element, or test the page; several can be joined as All must be true or Any one is enough, and each can be turned around with not.

Block with branches: Then, Else if, Else.

**Example:** If; `{{ price }}` is less than `{{ limit }}` → Then … / Else …

This action has no settings.

#### If picture shows

Runs Then when a picture shows in the window (or isn't showing), Else otherwise. The picture is looked for once, when the step is reached; it doesn't scroll. If it may be further down the page, put a Wait for picture that scrolls to look before it.

Block with branches: Then, Else.

**Example:** If picture shows; Picture: (Sign in button); Run Then when it: Shows

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Picture | Picture | yes |  |  | Looked for once, in what the window shows when the step is reached; it doesn't scroll. If it may be further down the page, put a Wait for picture that scrolls to look before it. |
| Run Then when it | One choice |  | **Shows**, Isn't showing |  |  |

#### If the phone shows

Runs the steps in Then when the phone's screen shows a text (or doesn't). The screen is read once, when the step
is reached. Works when the flow runs on a phone.

Block with branches: Then, Else.

**Example:** If the phone shows; Text: `Allow`; Run Then when it: Shows → Then: Tap `Allow`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Text | Text | yes |  |  |  |
| Run Then when it | One choice |  | **Shows**, Isn't showing |  |  |

#### Switch

Compares one value with several Cases and runs the first one that matches; Otherwise runs when none matches.

Block with branches: Case, Otherwise.

**Example:** Switch on `{{ stock }}`; Case `In stock` … ; Case `Low` … ; Otherwise …

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Value | Text | yes |  |  |  |

#### Loop

Repeats the steps inside: a number of times; for each item in a list; for each element on the page; while a condition is true; until it is true; or for a set time. Put each item and its position into variables, pause between rounds, and cap the rounds. Inside, `{{ loop.index }}`, `{{ loop.round }}`, `{{ loop.first }}` and `{{ loop.last }}` are there.

Block with branches: Do. The step's time limit does not apply (it runs as long as it needs).

**Example:** Loop; Repeat: For each item in a list; List: `{{ products }}`; Put each item in: `item`; Pause between rounds: `1-3`; Stop after this many rounds: `200`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Repeat | One choice |  | **A number of times**, For each item in a list, For each element on the page, While a condition is true, Until a condition is true, For a set time |  |  |
| Repeat for | Seconds or a range (2-5) | yes | e.g. `60 or 45-90` | Repeat is For a set time | Seconds. The round under way when the time is up is finished first. |
| Times | Number | yes |  | Repeat is A number of times |  |
| List | Text | yes | e.g. `{{ items }}` | Repeat is For each item in a list |  |
| Element | Element | yes |  | Repeat is For each element on the page |  |
| Condition | Condition | yes |  | Repeat is While a condition is true / Until a condition is true |  |
| Put each item in | Variable name |  | e.g. `item` | Repeat is For each item in a list / For each element on the page |  |
| Put the position in (optional) | Variable name |  |  |  |  |
| Pause between rounds | Seconds or a range (2-5) |  | e.g. `1-3` |  |  |
| Stop after this many rounds | Number |  |  |  |  |

#### Break

Leaves the loop it is in.

**Example:** Break

This action has no settings.

#### Continue

Skips the rest of this round and goes to the next round of the loop.

**Example:** Continue

This action has no settings.

#### Sometimes

Runs the steps inside only some of the time: 30 runs them about 3 times in 10.

Block with branches: Do. The step's time limit does not apply (it runs as long as it needs).

**Example:** Sometimes; How often (%): `30`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| How often (%) | Number |  | e.g. `50` |  | 30 runs the steps inside about 3 times in 10. |

#### Do one of

Runs one of its options, picked at random with equal chances, so runs don't all do the same thing. An empty option means nothing this time.

Block with branches: Option. The step's time limit does not apply (it runs as long as it needs).

**Example:** Do one of; Option 1: Hover over menu; Option 2: Scroll by 400; Option 3: (empty)

This action has no settings.

#### Group

Puts steps together under a name, to fold them away and keep a long flow readable. It changes nothing about how they run.

Block with branches: Steps. The step's time limit does not apply (it runs as long as it needs).

**Example:** Group; Name: `Open the product page`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Name | Text |  | e.g. `Log in` |  |  |

#### Block

A named block of steps, like a function: it runs only when a Run block step calls it, from anywhere in the flow, as often as needed. It sees and changes the flow's variables; its inputs are variables only while it runs. A Return step ends it and hands values back.

Block with branches: Steps. The step's time limit does not apply (it runs as long as it needs).

**Example:** Block; Name: `Log in`; Inputs: `user, password`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Name | Text | yes | e.g. `Log in` |  |  |
| Inputs | Text |  | e.g. `user, password` |  | Names of the values it takes, separated by commas. Inside the block each is a variable. |

#### Run block

Calls a Block of this flow by name, with its inputs, and saves what its Return hands back into variables.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Run block; Block: `Log in`; Inputs: user = `{{ account }}`, password = `{{ secret }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Block | Block name | yes |  |  |  |
| Inputs | Name and value pairs |  |  |  |  |
| Outputs | Variable names |  |  |  | Values the block's Return step hands back, saved into variables. |

#### Stop flow

Ends the run here as a success or a failure, with a message.

**Example:** Stop flow; End the run as: Success; Message: `Nothing new today`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| End the run as | One choice |  | **Success**, Failure |  |  |
| Message | Text |  |  |  |  |

### Errors and retries (3)

#### Retry

Tries the steps inside again when one fails, up to a number of attempts, waiting between attempts (the same wait, twice the last, or random around it). It can also retry until a condition is true. `{{ attempt }}` is the attempt number.

Block with branches: Try these steps. The step's time limit does not apply (it runs as long as it needs).

**Example:** Retry; Attempts: `3`; Wait between attempts: `2`; Each wait is: Twice the last

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Attempts | Number |  | e.g. `3` |  |  |
| Wait between attempts | Seconds or a range (2-5) |  | e.g. `2` |  |  |
| Each wait is | One choice |  | **The same**, Twice the last, Random around it |  |  |
| Also retry until (optional) | Condition |  |  |  |  |

#### Try

Runs the steps in Try; if one fails, runs "If it fails" with the error in a variable (`{{ error.message }}`); "Always, at the end" runs either way.

Block with branches: Try, If it fails, Always, at the end. The step's time limit does not apply (it runs as long as it needs).

**Example:** Try; Put the error in: `error` → If it fails: Screenshot, Log `{{ error.message }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Put the error in | Variable name |  | e.g. `error` |  |  |

#### Fail

Makes the run (or the Try around it) fail with your message.

**Example:** Fail; Message: `Price missing for {{ item.sku }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Message | Text | yes |  |  |  |

### Custom and debug (7)

#### Run flow

Runs another saved flow as an action, in the same browser, with inputs, and saves its outputs into variables. Mark variables as Input and Output in that flow's Variables tab.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Run flow; Flow: `Log in`; Inputs: email = `{{ account }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Flow | Flow | yes |  |  |  |
| Inputs | Name and value pairs |  |  |  |  |
| Outputs | Variable names |  |  |  |  |

#### Return

Ends this flow (or the Block it is in) and hands values back to whatever ran it.

**Example:** Return; Outputs: total = `{{ len(rows) }}`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Outputs | Name and value pairs |  |  |  |  |

#### Run JavaScript

Runs your JavaScript in the page, apart from the page's own scripts so the page can't see it. Values you pass in are `args.name`; `return` a value to save it.

**Example:** Run JavaScript; Code: `return document.querySelectorAll('.row').length`; Save the result into: `rows`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Code | Code | yes | e.g. `return document.title` |  |  |
| Values to pass in (as args) | Name and value pairs |  |  |  |  |
| Save the result into | Variable name |  |  |  |  |

#### Pause for me

Pauses the run and shows your note, so you can do something by hand (a CAPTCHA, a check). Press Resume on the run strip to go on.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Pause for me; Note to yourself: `Solve the check, then Resume`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Note to yourself | Text |  | e.g. `Check the page, then resume` |  |  |

#### Log message

Writes a line to the run's log as information, a warning, or an error.

**Example:** Log message; Message: `{{ item.sku }}: {{ price }}`; As: Information

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Message | Text | yes |  |  |  |
| As | One choice |  | **Information**, Warning, Error |  |  |

#### Comment

A note in the step list. It does nothing when the flow runs.

**Example:** Comment; Note: `Prices are read in the shop's own currency`

| Field | Kind | Required | Options (default in bold) | Shown when | Note from the app |
|---|---|---|---|---|---|
| Note | Text |  |  |  |  |

#### Breakpoint

Pauses the run here, without a note, so you can look at the page and the variables while you build a flow; press Resume or Step to go on. It pauses every run, scheduled ones too, so remove it when you are done testing.

The step's time limit does not apply (it runs as long as it needs).

**Example:** Breakpoint

This action has no settings.

---

## Part 11. Expressions

Anything inside `{{ }}` is worked out when the step runs. You can use it in almost every field.

- `{{ price }}`: a variable. `{{ item.sku }}`: a key of an object. `{{ rows[0] }}`, `{{ rows[-1] }}`: list items
  (from 0; -1 is the last). `{{ text[0:10] }}`: a slice.
- Arithmetic `+ - * / // %`. `+` adds numbers and joins text: `{{ "Order " + id }}`.
- Comparisons `== != < <= > >=`, `and`, `or`, `not`, `in`; and `{{ "yes" if ok else "no" }}`.
- Lists `[1, 2]` and objects `{"a": 1}`.
- A field that is exactly one `{{ }}` keeps the value's type (`{{ rows }}` stays a list); mixed with text it
  becomes text.

**Built-in values**

| Value | What it holds |
|---|---|
| `profile.name`, `profile.id`, `profile.tags`, `profile.notes` | The profile the flow runs in |
| `run.id`, `run.started`, `run.index`, `run.of` | This run; `index`/`of` = this profile's place among the run's profiles (for sharing out work) |
| `loop.index`, `loop.round`, `loop.first`, `loop.last` | The current loop round |
| `attempt` | The attempt number inside a Retry (1, 2, 3…) |
| `error.message`, `error.type`, `error.step` | Inside a Try's *If it fails* (the name you chose in *Put the error in*) |
| `globals.<name>` | Values shared with every flow |
| `logins["site"].username`, `.password`, `.code` | The profile's saved login for that site (3.9); `.code` is its 2FA code right now. Shown as ••• in logs |
| `true`, `false`, `null` | Constants |

**Functions**

| Kind | Functions |
|---|---|
| Text | `len(x)`, `lower(x)`, `upper(x)`, `title(x)`, `trim(x)`, `replace(x, a, b)`, `split(x, sep)`, `lines(x)`, `join(list, sep)`, `contains(x, y)`, `starts_with(x, y)`, `ends_with(x, y)`, `slice(x, start, end)`, `pad_left(x, n, ch)`, `pad_right(x, n, ch)`, `format("{} of {}", a, b)` |
| Patterns | `regex_test(p, x)`, `regex_extract(p, x)`, `regex_extract_all(p, x)`, `regex_replace(p, x, r)` |
| Numbers | `number(x)` (reads `1299.5`, `1,299.50`, `1,00,000`; take a currency sign off first with `regex_extract("[0-9][0-9.,]*", x)`), `int(x)`, `float(x)`, `round(x, n)`, `abs(x)`, `floor(x)`, `ceil(x)`, `min(…)`, `max(…)`, `sum(list)` |
| Lists and objects | `first(list)`, `last(list)`, `sort(list, key, reverse)`, `reverse(x)`, `unique(list)`, `range(a, b)`, `index_of(x, y)`, `count(x, y)`, `keys(o)`, `values(o)`, `get(o, key, default)`, `has(o, key)` |
| Checks and conversion | `is_empty(x)`, `default(x, d)`, `type_of(x)`, `text(x)`, `bool(x)`, `json_parse(x)`, `json_text(x, pretty)` |
| Dates | `now()`, `now("%H:%M")`, `today()`, `timestamp()`, `format_date(d, fmt)`, `parse_date(x, fmt)`, `add_time(d, days, hours, minutes, seconds)`, `days_between(a, b)` |
| Random | `random_int(a, b)`, `random_float(a, b)`, `random_choice(list)`, `shuffle(list)`, `uuid()` |
| Web | `url_encode(x)`, `url_decode(x)`, `url_part(url, "host")` (scheme, host, port, path, query, hash, origin), `base64_encode(x)`, `base64_decode(x)` |

Examples: `{{ round(number(price_text) * 1.18, 2) }}`, `{{ format_date(add_time(now(), days=7), "%d %b") }}`,
`{{ regex_extract("Order ([0-9]+)", page_text) }}`, `{{ default(item.qty, 1) }}`.

---

## Part 12. Keyboard shortcuts

On Windows and Linux use **Ctrl** where a Mac uses **⌘**.

| Keys | Does |
|---|---|
| ⌘N | New Profile |
| ⇧⌘N | New Flow |
| ⌘S | Save the page you are on |
| ⌘F | Find profiles (search) |
| ⇧⌘L | Launch the open profile, or the ticked ones |
| ⌘R | Run… (the open flow) |
| ⇧⌘R | Step Through… |
| ⌘Z / ⇧⌘Z | Undo / Redo in a flow |
| ⌘C / ⌘V | Copy / paste steps (also into another flow) |
| ⌘A | Select all steps |
| ⌘D | Duplicate the selected step |
| ⌘⌫ | Delete the selected steps |
| Return / Esc | The default button / Cancel in any sheet |

---

## Part 13. Troubleshooting and FAQ

| Problem | What to do |
|---|---|
| "All license keys are in use" | Each open CloakBrowser or Clearcote profile takes a key. Stop one, add keys in Settings → Licenses, or use AliasMode profiles (no key). |
| A key shows *Invalid* | The server refused it (expired or wrong). Remove it and paste a valid one. |
| *The profile wasn't opened* after a proxy message | Masq checks the proxy before every launch and doesn't open a profile whose proxy doesn't answer. Fix or change the proxy (Proxies page, **Change IP** for mobile proxies), then launch again. |
| A saved login says *can't be unlocked* | Its key in the keychain is missing or Masq was refused access to it. Allow Masq in the system's prompt (macOS: **Always Allow**). Logins from another computer come over only through a backup. |
| *The password is wrong, or the backup is damaged* | Type the password the backup was made with. A file that was cut short (an unfinished download or copy) can't be restored; copy it again. |
| *The browser didn't start: the proxy didn't connect* | Use **Test Proxy** on the Network tab; check the address format; for rotating proxies press **New Session**. SOCKS4 is not supported. |
| A step says the element *wasn't found* | Open the page, use **Test** on the step; **Pick** it again; add another way; raise *Give up after*; add a **Wait for element** before it. |
| A click does nothing | The element may be covered or still moving: add **Wait for element** *Stops moving* or *Can be used*; turn on *This opens a new page* if it navigates. |
| A flow stops with a bot check / CAPTCHA | Masq pauses unless the flow solves it (6.5.1). Solve it in the browser, then **Resume**; or add a **Solve captcha** step, or set *When a bot check shows: Try to solve it*. hCaptcha requires a configured captcha service; other checks pause too, unless the setting is *Try to solve it, never pause* or *Ignore it* (or a **Bot checks from here** step sets one). |
| *Solve captcha* fails with "Google refused the audio challenge" | Google has flagged the proxy's IP. Set up a captcha service (Settings → Captcha) to fall back on, or use a cleaner IP. |
| *Solve captchas while I browse* doesn't solve | It is off for profiles opened for a flow or a warm-up, and waits while a flow, warm-up, recording or Sync goes on. Did you press **Save**? After 6 failed tries on one page it stops there and tells you why. |
| *Solve captcha* says the speech model isn't ready | The first audio challenge downloads a 145 MB model; it needs the internet once. Try again; the download picks up where it stopped. |
| A scheduled run didn't happen | Masq must be open at that time; the schedule must be on; the run before it may still have been going. |
| Masq says it is already open | Only one Masq can use a data folder at a time. Close the other window. |
| A Firefox follower presses beside the spot | Its window keeps its own size (Masq can't resize it): give the profile the main window's screen size, or resize its window by hand, then **Match Main Window**. |
| A warm-up's build ended but the profile has no *Warmed* tag | The tag is earned, not timed: the Warm-up tab's *What it has built* shows what is short (Part 4.3). Turn on **Upkeep** to carry on. |
| Warm-up warns that the proxy's IP is the problem | Sites keep refusing that IP or showing it bot checks. Warm-up can't mend an IP's reputation: change the proxy and start a new warm-up. |
| Warm-up paused on a new IP | Same country: **Resume**. Another country: give the profile a proxy in its own country, then **Resume** (4.5). |
| Gmail is *Held* | Do what Google asks in that profile (or on that phone), then **Try Again** (4.4, 2.7.2). |
| No **New Profile on This IP** button | Start the phone; press **Try Again** if Masq couldn't read its proxy; a phone on Mobilerun's own connection has **New Profile on a Shared IP…** instead (2.7.1). |
| A cloud browser won't start | It needs €0.50 on your Clearcote balance; a time zone that doesn't fit the IP is refused at no charge (Part 14). |
| A cloud browser ended when Masq closed | Start it with **Keep running when Masq closes** (14.10). |
| Your own Android phone isn't seen, or adb says `unauthorized` | See [ANDROID_ADB.md](ANDROID_ADB.md), Part 11. |
| macOS says the app can't be opened | System Settings → Privacy & Security → **Open Anyway** (see [INSTALL.md](../INSTALL.md)). |
| Where is my data? | macOS `~/Library/Application Support/Masq`, Windows `%LOCALAPPDATA%\Masq`, Linux `~/.local/share/Masq`. Each profile's folder is on its Data tab. |

**What Masq never does**, by design: solve a captcha anywhere but in a flow that asks for it or, with *Solve captchas
while I browse* on, a profile you opened yourself (6.5.1), solve hCaptcha without a configured captcha service or
other unsupported bot checks, click ads, and (in warm-up and Browse like a person) sign in, fill in forms, buy, post
or download. Automate only accounts and sites you are allowed to.

---

## Part 14. Cloud Browsers

### 14.1 What a cloud browser is

A cloud browser is a Chrome browser that runs on Clearcote's servers, not on your computer. It gets its own
home-internet (residential) IP in the country you choose, and its own device. You watch it in Masq, or take control
and use it with your mouse and keyboard as you would a browser on this computer. Flows can run on it too.

It is not the same as a **Clearcote profile** (Part 3). A Clearcote profile runs on your computer and needs a
`cc_lic_` license key. A cloud browser runs at Clearcote and is billed to your own Clearcote account.

| | Clearcote profile | Cloud browser |
|---|---|---|
| Runs on | This computer | Clearcote's servers (a Windows computer) |
| Key | Clearcote license key, `cc_lic_…` | Clearcote API key, `cc_live_…` |
| Paid by | Your Clearcote plan | Your Clearcote balance: €1 per GB of data, time is free |
| Kept | Until you delete the profile | Until it ends; it can't be started again (sign-ins can be kept in a cloud login, 14.7) |

Find it in the sidebar under **Cloud → Cloud Browsers**. The page has three tabs: **Browsers**, **Agent Runs**
(an AI agent does a task for you, 14.8) and **Cloud Logins** (saved sign-ins, 14.7).

### 14.2 Your Clearcote API key

1. Make a key at clearcotelabs.com under **Dashboard → API keys**. It starts with `cc_live_`. (Without a key, the
   Cloud Browsers page shows **Make a Key**, which opens that page, and **Open Settings**.)
2. In Masq open **Settings → Licenses**. Paste the key in the **Clearcote API key** panel (the field says *Paste a
   cc_live_ key*). It is not one of the keys in the **Clearcote keys** panel above it.
3. Press **Save Changes**.

**Show** / **Hide** reveal the key; the minus button removes it. Masq keeps the key on this computer and only its
core talks to Clearcote: the screen you see is passed on by Masq, so the key never reaches the page.

If you paste a `cc_lic_` license key here, Save refuses it: *That's a Clearcote license key. Cloud browsers need an
API key…*. A key with spaces in it is refused too. If Clearcote turns the key down later, the page says *Clearcote
didn't accept the API key. Check it in Settings → Licenses*.

Changing the key to another one lets go of the browsers Masq started with the old key, as quitting does (14.10):
the other key may be another account.

### 14.3 The Browsers tab

At the top: **€… left** is your Clearcote balance (it turns a warning colour under €0.50, the least a browser needs
to start). **Add Funds** opens Clearcote's site: money goes in there, Masq can't take payments. The main button
changes with the tab: **New Cloud Browser**, **New Agent Run** or **New Cloud Login**.

The list shows every cloud browser on your account, also ones started outside Masq. Tick **Only running** to hide
the ended ones.

| Column | What it shows |
|---|---|
| **Name** | The name you gave it, or *Cloud browser* and the end of its id. Underneath: where its IP is (flag, city, region, country), or *Clearcote IP*, and *Held by Masq* when Masq is connected to it. |
| **Status** | *Starting*, *Running*, *Needs you* (an agent is waiting for you), *Ended* or *Failed*. |
| **Data** | How much it has sent and received. This is what Clearcote bills. |
| **Cost** | What it has cost so far. |
| **Started** | How long ago it started. |

Each running row has **Stop**; the **…** menu has **Open** and **Stop…**. Click a row to open the browser's page.
Tick rows (the box at the top ticks them all, Shift-click a box ticks a run, ⌘-click / Ctrl-click a row ticks it):
a bar appears with **Stop**, which stops the running ones after asking once.

**Stop** asks first: *It ends for good: its tabs close and its IP is let go.* **Stop Browser** ends it,
**Keep Running** leaves it. A cloud browser can't be started again: start a new one.

### 14.4 Start a cloud browser

Click **New Cloud Browser**. Every field is optional: **Start Browser** with nothing filled in gives one Chrome in
any country. The sheet's footer reminds you of the price: *€1 per GB used · needs €0.50 to start*.

**Browser**

- **Name**: what the list calls it. With several, Masq adds a number to each (*Shop A 1*, *Shop A 2*).
- **Opens**: the first page, for example `https://example.com`. A bare `example.com` gets `https://` added.
- **How many**: 1 to 20 at once, each with its own IP and device. The button becomes **Start 3 Browsers**.

**Where it is.** Choose one of the two:

- **Clearcote home IP**: a home-internet IP from Clearcote.
  - **Country**: *Any country*, or one from the list.
  - **State, city**: narrow it further. A state needs a country first, and a city needs a state: Clearcote finds a
    city within one. The narrower the place, the fewer IPs there are.
  - **Same IP**: a label such as `shop-a`. Start a browser with the same label later and you get the same IP again,
    for 24 hours, while that home is online. With several browsers each gets its own label (`shop-a-1`, `shop-a-2`).
- **My proxy**: a proxy from Masq's proxy pool (2.4), chosen under **Proxy**. Only HTTP and SOCKS5 proxies are
  listed. The proxy must be reachable from the internet (Clearcote's servers connect to it, not your computer). The
  browser's time zone and language follow the proxy's IP. Clearcote still bills the data.

**Device**

- **Device name**: the same name gives the same device every time (*Same name, same device*). Empty: a new one.
- **Browser**: *Chrome (Clearcote's choice)*, **Chrome**, **Edge**, **Opera** or **Vivaldi**.
- **Time zone, language**: empty means *From the IP*. Set them as `Europe/Berlin` and `de-DE`. A time zone that
  doesn't fit the IP stops the browser from starting, at no charge.

The device is always a Windows computer.

**Sign-ins**

- **Cloud login**: *None: a fresh browser*, one of your cloud logins (it starts signed in, 14.7), or **A new cloud
  login…**, which asks for **Its name**.
- **Save the sign-ins when it ends**: its cookies and site storage go back into the cloud login, for the next
  browser. Only one browser at a time can save to a login, so this can't be on with **How many** above 1.

**While it runs**

| Switch | Default | What it does |
|---|---|---|
| **Solve are-you-human checks** | On | Clearcote solves sliders and press-and-hold checks, free. |
| **Let Clearcote tick are-you-human boxes** | Off | Clearcote clicks "I'm not a robot" and Turnstile boxes itself. Leave it off when flows solve captchas: Masq and Clearcote pressing the same box undo each other (Clearcote clicks the box again while a challenge is open, which shuts it). On a cloud browser where it is on (or one started before this switch existed), Solve captcha keeps its hands off the box: it waits for Clearcote's click to pass it, then hands over to your captcha service, if you have one. |
| **Block ads** | Off | Less data, so it costs less. |
| **Record a video** | Off | A video of the session, kept 14 days; save or share it from the browser's page (14.6). |
| **Keep running when Masq closes** | Off | Otherwise it ends when Masq closes (14.10). |

**Limits**

| Field | Range | What happens |
|---|---|---|
| **Ends after** | 1 to 240 minutes | It ends when the time is up. |
| **Ends unused** | 1 to 30 minutes | It ends after this long with nothing done in it. Time counts only while its live screen is closed and no flow is running in it. |
| **Data limit** | 0.001 to 1000 GB | It stops at this much data. At €1 per GB, that is also the most it costs, in euros. |

Empty fields leave Clearcote's own setting. Press **Start Browser**. With one browser its page opens at once; it is
ready in a few seconds. If one of several can't start, Masq says *Started 2 of 5: …* and the others run.

Sometimes Clearcote's own launch of a browser fails. Masq then starts the same browser again by itself (up to two
more times) and says *Clearcote couldn't launch "…", so Masq started it again*. The page moves to the new one.

### 14.5 A browser's page: watch it or take control

The page shows the browser's live screen, with control on when Clearcote allows it.

- **Take Control**: your mouse, wheel and keyboard go to the browser. Click into the screen to type.
  ⌘V / Ctrl+V pastes from this computer's clipboard (up to 5,000 characters at a time). The browser runs on
  Windows, so on a Mac your ⌘ shortcuts are sent as Ctrl (⌘C is Ctrl+C there). ⌘R / Ctrl+R reloads the cloud page,
  not Masq.
- **Just Watch**: only watch; your mouse and keys stop going to the browser.
- **Back**, **Forward**, **Reload** and the address field work with control. Type an address and press Enter.
- **Tabs**: when Masq holds the browser, a strip above the screen shows its tabs. Click a tab to bring it to the
  front, **×** closes it, **+** opens a new tab.
- **Hide Details** / **Show Details** hides the side panel for a bigger screen. Each cloud browser has its own
  screen size, so pages can look small.

If the screen closes, it says why and offers **Show It Again**. If Clearcote allows only watching, Masq says
*Clearcote let Masq watch this browser, but not drive it*.

**The side panel**

- **Browser**: **Status**, **Location**, **Data used**, **Cost**, **Started**, **When Masq closes** (*Keeps running*
  or *Ends*), **Masq** (*Holds it (keeps it awake)*, *Connecting* or *Not connected*) and the **Clearcote id**
  with a copy button. An ended browser shows **Ended** and **Why**.
- **Data by site**: the sites it used most data on. Use it to see what costs money.
- **Video**: when it records: *Recording*, *Being made* or *Ready*, its length, and **Save…** / **Share…**.
- **Activity**: what Clearcote logged, newest first: pages opened, puzzles solved, limits reached, agent steps.
  The arrow reads it again.

**Why a browser ended** (shown on its page)

| Why | Meaning |
|---|---|
| *Its time ran out* | It reached **Ends after**. |
| *It sat unused* | It reached **Ends unused**. |
| *It reached its data limit* | It reached **Data limit**. |
| *The balance ran out* | Your Clearcote balance reached €0. |
| *Its files passed 1 GB* | Clearcote's limit on its files. |
| *Its connection closed* | The program driving it let go (for example Masq closed). |
| *Stopped* | You, or a flow, stopped it. |

### 14.6 The … menu on a browser's page

- **Rename…**: the name Clearcote keeps with the browser.
- **Share a Link…**: a link anyone can open, with no account, to watch the browser live. **Let them use it** lets
  them click and type in it too. **Works for**: 15 minutes to 4 hours. **Make Link** shows the link with a copy
  button and **Open**. Only for a running browser.
- **Copy Cookies to a Profile…**: choose a Masq **Profile** and press **Copy Cookies**. The cloud browser's cookies
  are added beside the ones the profile has, so its sign-ins carry over to this computer. Only for a browser Masq
  holds.
- **Save the Video…**: saves the video as an `.mp4` on this computer. **Share the Video…**: a link to watch it
  (15 minutes to 4 hours). Both once the video is *Ready*.
- **Connect Again**: for a browser started with **Keep running** that Masq isn't connected to. Opening its page
  does this by itself once; use this if that failed.
- **Stop…**: ends it for good (14.3).

### 14.7 Cloud logins

A cloud login keeps a browser's cookies and site storage on Clearcote, so the next browser that uses it starts
signed in. Clearcote keeps them encrypted, up to 5,000 cookies or 3.5 MB per login. Masq can't read them back out.

**Make one** on the **Cloud Logins** tab with **New Cloud Login**:

1. **Name**: up to 64 letters, numbers, dashes, dots or underscores (other characters become dashes).
2. Copy from **From a Masq profile** (choose the **Profile**) or **From a cookie file** (**Choose File…**: JSON
   from Playwright or EditThisCookie, or `cookies.txt`).
3. **Only these sites**: for example `example.com, accounts.example.com`. `example.com` covers its subdomains too.
   Empty copies every cookie.
4. Press **Copy Cookies**.

You can also make one while starting a browser: **Cloud login → A new cloud login…** with **Save the sign-ins when
it ends** on. Sign in by hand on the live screen, then stop the browser: the sign-ins are saved for next time.

The list shows each login's **Name**, **Sites**, **Cookies** and when it was **Saved**. **Start Browser** opens New
Cloud Browser with that login chosen. The **…** menu has **Copy Cookies In…** (add more cookies; **Replace what it
has** swaps them instead) and **Delete…** (Clearcote erases its cookies and site storage).

To bring a cloud login's sign-ins into a Masq profile: start a browser with it, then **Copy Cookies to a
Profile…** on its page.

### 14.8 Agent runs

An agent run tells an AI agent what to do in a cloud browser, in your own words. It does it and brings back the
answer. On the **Agent Runs** tab click **New Agent Run**.

1. **What to do**: the task, up to 4,000 characters. For example *Sign in as {{user}} with {{password}}, open
   Billing and read the plan name and the next invoice date.*
2. **Starts at**: the first page (optional).
3. **What to bring back**: **Add a Field** for each thing you want, with a name and a kind: **Text**, **Number**,
   **Yes or no** or **List of text**. Tick **A list of these (one per item found)** to get one row per item, such
   as every product on a page. No fields: the agent answers in its own words. **Write JSON Schema** lets you type
   the shape yourself (an object or a list, up to 16 KB); **Use Fields Instead** goes back.
4. **Secrets**: **Add a Secret** for each password or code (up to 20). Give it a **name**, write `{{name}}` in the
   task where it goes, and its value. The AI never sees the value. The kind is **Value** (up to 1,024 characters) or
   **2FA key** (a base32 key: Clearcote makes the six-digit codes from it). **Only on (sites)** limits where it can be
   typed (up to 10 sites); empty means the start page's site. A secret the task doesn't use is refused.
5. **How it runs**:
   - **Ask me when it's stuck** (on by default): it stops and waits for you to take control, for a sign-in or a
     code, then goes on.
   - **Record a video**.
   - **Country** and **Cloud login**, as for a browser.
   - **Most steps**: 1 to 100. It stops there.
6. Press **Start Run**. The run's page opens.

**The run's page** shows the live screen while the agent works. Its status is *Queued*, *Working*, *Needs you*,
*Done*, *Failed*, *Cancelled* or *Not started*.

- **Needs you**: *The agent needs you* says why. Use the screen to do what it can't (a sign-in, a code), then press
  **I'm Done**: the agent goes on. If Masq can't show the screen, **Take Control in Your Browser** opens Clearcote's
  page for it.
- **Cancel Run** stops the agent where it is. It can't carry on later; what it did stays done.
- When it ends: the **Answer** (a table for a list, rows for one item) with a copy button, **In words** when it also
  wrote text, and the list of steps it took. A note says when it didn't finish: the site blocked it, it needed
  something it wasn't given, or it ran out of steps.
- The side panel has **Status**, **Started**, **Cost**, **Steps**, the **Run id**, and **Open Its Browser**.

**Cost.** A run is billed for its browser's data (€1 per GB) and for the AI's work, at the prices Clearcote shows in
your dashboard. The cost is counted at the end. A run Clearcote couldn't start in 5 minutes (*Not started*) isn't
billed.

### 14.9 Flows on cloud browsers

A flow (Part 7) can run on a running cloud browser, as well as in profiles and phones.

1. Start the cloud browser first (14.4). Masq doesn't start one for a run.
2. **Run** the flow. When a cloud browser is running, the Run sheet lists **Cloud Browsers** below **Profiles** (and
   **Phones**), with where each one's IP is. Tick them. The button says, for example, **Run on 2 Cloud Browsers**.
3. The flow runs in the cloud browser's front tab, through Masq's connection to it. Watch it on the browser's live
   screen in **Cloud Browsers**. Masq's own human-like mouse and typing are used.
4. The browser keeps running afterwards. Only the **Close the browser** step ends it, and that ends it for good.

Which cloud browsers can run a flow: running ones that Masq started, or ones started anywhere with **Keep running**
(Masq connects to them again). Others are greyed out in the list, with the reason: their status, or *Started
outside Masq*.

What cloud browsers can't do: **recording** a flow, **picking** an element or a place on the page, and **schedules**
(a schedule runs in profiles only; a cloud browser is temporary). Do those in a profile, then run the flow on cloud
browsers. Saved logins belong to profiles, so a cloud browser has none. **Stop All** doesn't stop a flow on a cloud
browser.

### 14.10 Costs, limits and closing Masq

- **Price**: €1 per GB of data a cloud browser uses, its home-internet IP included. Time is free. Agent runs add the
  AI's work.
- **Balance**: a browser needs €0.50 on the account to start, and every running one stops when the balance reaches
  €0. Add money with **Add Funds**.
- **Save money**: **Block ads**, a **Data limit**, and the **Data by site** panel to see where the data goes.
- **How many**: up to 20 per New Cloud Browser. Clearcote allows 75 running at once on an account; Masq tells you
  when you reach it.
- **Failed launches** are started again by Masq (14.4). A browser Masq started but couldn't connect to is stopped,
  so it doesn't sit there billed.

**When Masq closes**, every cloud browser it started ends with it, unless it was started with **Keep running when
Masq closes**. That one goes on until its time runs out or you stop it, and keeps costing for the data it uses. Open
its page in Masq again and Masq connects to it again by itself. A browser started outside Masq isn't touched.

## Part 15. Clean Up

Sidebar → **Storage** → **Clean Up**. The page looks for what Masq keeps that nothing uses and shows it in groups,
with the room each thing takes. Nothing is ticked for you and nothing is deleted until you tick it and press
**Delete…**, which asks once more.

**Unused for** (top right): *a week*, *a month* (the default), *3 months*, *6 months* or *a year*. Profiles, flows,
schedules and proxies count as unused once nothing has used them this long. **Look Again** looks once more.

| Group | What is in it | What deleting does |
|---|---|---|
| **Browsers** | Downloaded browsers (AliasMode Chromium or Firefox, CloakBrowser, Clearcote) that no profile uses. | Deletes every build of it. Masq no longer downloads it at each start; when a profile uses it again, its first launch (or the next start) downloads it. |
| **Browser caches** | Each profile's cache of pages and pictures, biggest first, whether or not the profile is in use. | Deletes the cache only. Sign-ins, cookies, history and saved logins stay; the browser fills its cache again as it goes. To have it done each time a profile closes, see Settings → Browsers (6.2). Often the most room. |
| **Profiles** | Not opened or run in for the time chosen, and in no schedule, Run Plan or warm-up. The line says when it was last used and how many saved accounts and logins it has. | Moves it to the Trash, with its saved accounts and logins, as **Delete** on the profiles page does. |
| **Flows** | Not run or changed for the time chosen, and no schedule, Run Plan or other flow (Run flow step) starts it. | Deletes the flow and each profile's values for it. Its past runs stay in the history. |
| **Schedules** | Won't run again: a one-time schedule that is past, one whose flow, plan or profiles were all deleted, or one turned off and not run for the time chosen. | Deletes the schedule. |
| **Proxies** | In your proxy list, but on no profile, no phone and in no flow step; failed their last check, or were added the time chosen ago. While a flow has a **Change proxy** step that picks a spare one at random, only the ones that failed are shown. | Takes them out of the list. |
| **Extensions** | In the library, but no profile loads them. | Deletes them from the library. |
| **Groups** | Groups with no profiles in them. | Deletes the group (no profile is deleted). |
| **Leftover files** | Folders of profiles that are no longer in Masq, and a CloakBrowser download that stopped halfway. | Folders go to the Trash; the broken download is deleted. |

**Never offered:** anything open or busy right now (a browser that is open, a running flow or warm-up, a sync), the
browser a profile uses, and files changed in the last hour (a profile being made or restored).

**Each thing goes on its own.** If one can't go (its profile was opened meanwhile, a browser still runs from it), the
others still do, and the page says which stayed and why. Delete is refused while a backup or a restore is going on.

**Freed room.** The notice at the bottom says how much was freed. Profiles and leftover folders go to the Trash, so
their room comes back when you empty the Trash.

---

## Part 16. Search Traffic: automated search, clicks and analytics

Sidebar → **Automations** → **Search Traffic**. Search Traffic campaigns search keywords across **Google, Bing,
DuckDuckGo, Yahoo, and Brave**, locate your site accurately on results pages, click through with human-like pointer
input (or run impressions only), browse landing and internal pages, rotate proxies safely, and track honest click
and rank analytics.

Every campaign compiles into a standard Masq flow (`kind: "search_boost"`), so **Run Plans**, **Schedules**,
**Telegram alerts**, **Trash & Restore**, **Automation API / MCP**, and **`.masqflow.json` import/export** all work
out of the box.

> **Deep-dive reference:** [SEARCH_TRAFFIC.md](SEARCH_TRAFFIC.md) · [Hinglish](SEARCH_TRAFFIC.hinglish.md) — covers all
> 5 presets, every default value, 16 localized country/timezone mappings, rich CSV columns, JSON/CSV remote sync,
> SQLite tables, RPC methods, webhook payloads, and troubleshooting.

![How a Search Traffic campaign runs end to end](images/search-traffic-overview.png)

### 16.1 Quick walkthrough (Simple)

1. Click **New Campaign** (or choose a preset: **Organic CTR**, **Impression warmup**, **Mobile IP rotate**,
   **Local SEO**, or **Multi-engine discovery**).
2. Under **Target & search**, enter your **Target domain** (`example.com`, or wildcard `example.com/blog/*`).
3. Leave **Click policy** on **Strict human** so only real pointer clicks count as organic CTR.
4. Under **Keywords**, choose **Type list** and enter 2–5 keywords (one per line, comma, or semicolon; `#` starts a
   comment).
5. **Save**, press **Run…**, and choose a warmed-up visible profile. Keep browser windows visible on screen (never
   minimized or headless).
6. Open **Analytics** to view **Live DB** SQLite events (`search_events`), or load CSV/JSONL log files directly.

### 16.2 Moving from simple to advanced

| Goal | What to configure |
|---|---|
| Warm up a new domain with zero clicks | **Impression warmup** preset (`impression_only`, `max_pages: 5`, `mix_natural_queries: true`). |
| Target regional SEO during business hours | **Local SEO** preset, set `proxy_country` (e.g. `US`, `IN`, `GB`, `DE`), `localize_engine: true`, import GSC **Queries.csv**, and set **Active hours** (e.g. `09:00-20:30` — evaluated in the country's DST-aware IANA timezone). |
| Run 5–10 profiles in parallel without duplicate keywords | Keep **Use shared queue** on (SQLite `search_leases`, automatically scoped per run & round so Repeat runs never collide or stop early), set **Daily click budget** + **Ramp daily %** (e.g. `40` clicks, `25%`/day), and supply a rich CSV (`keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled`). |
| Rotate mobile 4G/5G IP & fingerprint per keyword | **Mobile IP rotate** preset (`proxy_mode: "ip"`, `rotate_per_keyword: true`, `verify_ip_change: true`, `rotate_fingerprint: true`, `clear_on_seed_rotate: true`, `proxy_fail_policy: "pause_and_alert"`). |
| Sync live keywords from an API or spreadsheet | Set `keyword_sync_url` to an `http(s)` URL returning a JSON array, `{ "keywords": [...] }`, RFC 4180 CSV, or plain text (re-synced automatically between rounds). |
| Get live alerts & edit compiled steps | Enable **Telegram alerts** (linked in **Settings → Telegram**) or set **Webhook URL** for JSON POSTs. Click **Open as Flow** in the campaign menu to customize individual steps. |

### 16.3 Analytics, Trash and stealth reminders

![Click policy and honest analytics classification](images/search-traffic-click-honesty.png)

- **Analytics** separates **organic human clicks** from `js_fallback` and `direct_fallback`, shows rank buckets
  (`#1`, `#2–3`, `#4–10`, `#11+`, `Not found`), keyword trends, engine/proxy breakdowns, and live proxy cooldowns,
  and supports **Export CSV** and **Clear DB**.
- **Deleting a campaign** moves it, its schedules, and per-profile values to **Trash** (restorable). Emptying Trash
  or purging permanently also deletes its `search_events` and `search_leases`.
- **Stealth:** Input uses procedural motor physics (`runner/hands.py`, including the `v0.4.44` Windows frame-pacing
  fix), read-only scroll planning (`hands.wheel`), and neutral DOM markers. Use residential/mobile proxies matched
  to timezone/locale/DNS/WebRTC and keep windows visible.

### 16.4 Ask AI Advisor (auto-configure from follow-up questions)

Click **Ask AI** in the Search Traffic editor top bar to let an AI interview you (domain age, region, proxies, scale,
risk tolerance) and automatically apply validated settings to your campaign draft, with a **Before → After diff**,
rationale, warnings, and **Undo these changes**.

![Ask AI Advisor: from follow-up questions to auto-configured campaign](images/search-traffic-ai-advisor.png)

Works with **every option in Settings → AI**: Claude, OpenAI, Google Gemini, xAI Grok, DeepSeek, Mistral, Groq,
OpenRouter, Custom APIs, local **Ollama / LM Studio** (strict local only — never falls back online), backup chains,
and **Claude chat (MCP)** via copy/paste or the live MCP tools (`masq_get_search_traffic_schema` and
`masq_save_search_campaign`). See [Section 11 of SEARCH_TRAFFIC.md](SEARCH_TRAFFIC.md#11-ask-ai-advisor-auto-configure-with-follow-up-questions).
