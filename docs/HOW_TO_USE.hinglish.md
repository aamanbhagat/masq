# Masq kaise use karein: har feature, step by step

> **Bhasha:** Hinglish · [English version](HOW_TO_USE.md)

Ye guide Masq ko pehli baar kholne se lekar complex automations tak sab sikhati hai. Har part mein ek screenshot
hai jisme **number wale orange boxes aur arrows** hain. Picture ke neeche wali list har number samjhati hai: woh
kya hai, kaise use karna hai, aur use karne par kya hota hai.

Screenshots Masq ke practice data se hain (profiles *Shop A*, *Shop B*, flow *Restock check*), isliye aapke naam
alag honge. `shop.example.com` jaise addresses sirf example hain: apni sites daal dena.

App ke buttons aur fields ke naam English mein hi likhe hain (**Save Changes**, **New Profile**), kyunki app mein
wahi dikhte hain.

**Ye guide kaise padhein**

| Agar aapko… | Padho |
|---|---|
| Masq install karke pehla browser kholna hai | Part 1 aur Part 2 (Level 0) |
| Proxies ke saath bahut saare profiles chalane hain, warm-up karna hai, ek browser ko doosron mein mirror karna hai | Part 3 se 6 (Level 1) |
| Bina code likhe website automate karni hai | Part 7, phir Part 9 ke Lesson 1 se 4 (Level 2) |
| Kaam apne shabdon mein batao aur AI flow banaye ya theek kare | 7.16 aur 6.5 |
| Mazboot, reusable, scheduled automations banani hain | Part 8 aur 9, Lesson 5 se 8 (Level 3) |
| Bahut saare profiles par flows rounds mein chalane hain, beech mein wait ke saath, schedule par | 7.17 Run Plans aur 7.10 Schedules |
| Flow ke beech profile ko naya fingerprint ya proxy dena hai | 7.18 |
| Lagbhag har action ek hi complex automation mein saath kaam karte dekhna hai | Lesson 9 (Level 4) |
| Ek action aur uski har setting dekhni hai | Part 10, action reference |
| Cloud phones, cloud browsers ya AI agent runs use karne hain | 2.7 aur Part 14 |
| Apna Android phone mobile proxy ki tarah use karna hai (ADB) | [ANDROID_ADB.hinglish.md](ANDROID_ADB.hinglish.md) |
| Gmail accounts healthy rakhne hain | [GMAIL_ACCOUNTS.hinglish.md](GMAIL_ACCOUNTS.hinglish.md) |
| Profile ka site par sign-up uske apne email se, aur Accounts page | [SIGNUPS.hinglish.md](SIGNUPS.hinglish.md) |
| Search Traffic campaigns chalana, clicks/ranks track karna aur stealth | [SEARCH_TRAFFIC.hinglish.md](SEARCH_TRAFFIC.hinglish.md) |

## Contents

- [Part 1. Shuruaat (Level 0)](#part-1-shuruaat-level-0)
- [Part 2. Profiles](#part-2-profiles) (2.4.1 [Mobilerun se proxies](#241-aapke-mobilerun-account-se-proxies), 2.7.1 [Phone ki IP par profile](#271-phone-ki-ip-par-browser-profile), 2.7.2 [Phone par Gmail warm-up](#272-phone-par-gmail-warm-up))
- [Part 3. Profile settings, har tab](#part-3-profile-settings-har-tab)
- [Part 4. Warm-up](#part-4-warm-up)
- [Part 5. Synchronizer (ek browser ko doosron mein mirror karna)](#part-5-synchronizer)
- [Part 6. Settings: licenses, browsers, AI, captcha, Telegram, automation API](#part-6-settings) (6.5.1 [Captcha](#651-captcha), 6.6 [Telegram](#66-telegram))
- [Part 7. Flows: bina code ke automation](#part-7-flows-bina-code-ke-automation) (7.16 [AI flow maker](#716-ai-flow-maker), 7.17 [Run Plans](#717-run-plans-bahut-saare-profiles-rounds-mein), 7.18 [Flow ke beech naya fingerprint ya proxy](#718-flow-ke-beech-naya-fingerprint-ya-proxy))
- [Part 8. Scrapers](#part-8-scrapers)
- [Part 9. Lessons, beginner se advanced tak](#part-9-lessons-beginner-se-advanced-tak)
- [Part 10. Action reference: har action aur har setting](#part-10-action-reference)
- [Part 11. Expressions: `{{ }}`, functions aur built-in values](#part-11-expressions)
- [Part 12. Keyboard shortcuts](#part-12-keyboard-shortcuts)
- [Part 13. Problems aur FAQ](#part-13-problems-aur-faq)
- [Part 14. Cloud Browsers: hosted browsers, take control, agent runs](#part-14-cloud-browsers)
- [Part 15. Clean Up: jo Masq use nahi karta use delete karo](#part-15-clean-up)
- [Part 16. Search Traffic: automated search, clicks aur analytics](#part-16-search-traffic-automated-search-clicks-aur-analytics)

**Aur guides:** [Search Traffic (Hinglish)](SEARCH_TRAFFIC.hinglish.md) · [English](SEARCH_TRAFFIC.md) · [Sign-up aur Accounts page](SIGNUPS.hinglish.md) · [Gmail accounts: inhe healthy rakhna](GMAIL_ACCOUNTS.hinglish.md) · [Android aur ADB, A se Z (apna phone mobile proxy ki tarah)](ANDROID_ADB.hinglish.md)

---

## Part 1. Shuruaat (Level 0)

### 1.1 Paanch shabd jo aapko pata hone chahiye

| Shabd | Matlab |
|---|---|
| **Profile** | Ek alag browser identity: apni cookies, history, logins, proxy aur fingerprint. Website ko do profiles do alag computers jaise dikhte hain. |
| **Engine** | Profile jis browser par chalta hai: **CloakBrowser**, **Clearcote** (dono ko license key chahiye), **AliasMode Chromium** ya **AliasMode Firefox** (free, key nahi chahiye). |
| **Fingerprint seed** | Ek number jo decide karta hai ki profile ka browser sites ko kaisa dikhe (screen, graphics, fonts waghera). Same seed = hamesha same fingerprint. Naya seed = alag browser. |
| **Proxy** | Woh internet connection jisse profile ka traffic jaata hai, jaise `socks5://user:pass@host:1080`. Khaali = aapka apna connection. |
| **Flow** | Ek automation: steps ki list (Go to, Click, Type, Loop…) jo Masq ek ya kai profiles mein chalata hai, insaan jaise mouse aur typing ke saath. |

### 1.2 Install aur pehli baar kholna

Apne system ke liye Masq waise install karo jaise [INSTALL.md](../INSTALL.md) mein likha hai (macOS `.dmg`,
Windows `.exe`/`.msi`, Linux `.AppImage`/`.deb`/`.rpm`). Pehli baar khulne par Masq woh browsers download karta
hai jo woh use kar sakta hai.

![Pehli baar: Masq browsers download karta hai](images/01-first-setup.png)

1. **Kya download ho raha hai.** Free AliasMode browsers hamesha download hote hain. CloakBrowser aur Clearcote
   tab download hote hain jab aap Settings mein unki key save kar do.
2. **Progress.** Kitna percent hua aur kitne MB. 300 MB se 1 GB tak lag sakta hai. Har browser sirf ek baar
   download hota hai; beech mein band kiya to agli baar wahin se continue hota hai. Download fail ho to screen
   par **Try Again** ya **Continue Without** milta hai (jo browsers download ho gaye woh phir bhi chalenge).

Har baar start hone par Masq khud naye browser builds check karta hai, har download ko uske published SHA-256 se
verify karta hai, aur naye version ne jis purane ko replace kiya use delete kar deta hai. Agar koi profile abhi
bhi purane version se chal raha hai, to woh agli baar start par delete hota hai. Update ke baad wala notice batata
hai kitni jagah khali hui.

### 1.3 Main window ka tour

![Main window](images/02-profiles.png)

1. **All profiles.** Saare profiles ki list. Iske neeche: **Running** (abhi khule browsers), **Warming up**
   (jin profiles ka warm-up plan chal raha hai) aur **Ungrouped**. Right side ka number batata hai kitne hain.
2. **Groups.** Profiles ke apne folders, jaise *Shops* ya *Clients*. **+** se naya group banta hai; group par
   hover karke **⋯** dabao: naam badlo, colour badlo ya delete karo.
3. **Automations.** **Flows** (automations), **Scrapers** (data collect karna), **Accounts** (sign-ups,
   [SIGNUPS.hinglish.md](SIGNUPS.hinglish.md)), **Run Plans** (kai profiles mein rounds mein flows, 7.17) aur
   **Schedules** (7.10).
4. **Search.** Naam, proxy, tag ya note se profiles dhoondhta hai, type karte hi (shortcut ⌘F / Ctrl+F).
5. **Stop All.** Har khula browser band karta hai. Number batata hai kitne khule hain.
6. **New Profile.** Default settings ke saath profile banata hai aur uska Identity tab khol deta hai (⌘N /
   Ctrl+N). Saath wale arrow mein banane ke aur tareeke hain (Figure 03).
7. **Status.** *Ready* (band), *Starting* (kya kar raha hai woh bhi, jaise "Checking the proxy…"), *Running*,
   ya *Failed* (hover karke wajah padho). Flame ka matlab warm-up plan chal raha hai.
8. **Launch / Stop / Retry.** Profile ka browser kholta hai, band karta hai, ya fail hone ke baad dobara try
   karta hai.
9. **More (…).** Is ek profile ke saath jo bhi kar sakte ho (Figure 04).
10. **License keys.** Abhi kitni CloakBrowser keys free hain, aur browser versions. Har khula CloakBrowser
    profile ek key leta hai.
11. **Settings.** Licenses, browsers aur automation API (Part 6).
12. **Appearance.** Click karke light, dark, ya system ke hisaab se badlo.

**Network** (Proxies) ke neeche sidebar mein **Cloud** hai: **Cloud Browsers** (hosted browsers, Part 14) aur
**Phones** (Android cloud phones, 2.7). **Storage** ke neeche **Clean Up** hai (Part 15).

Column title (**Name**, **Last launched**, **Last run**) par click karo to us hisaab se sort hota hai; dobara click = ulta.
**Last run** batata hai profile mein aakhri baar flow ya warm-up kab shuru hua, neeche uska naam. Iss par (ya **Last
launched** par) sort karke woh profiles dhoondo jo kaafi samay se use nahi hue. (Dono time columns tab dikhte hain jab
window kaafi chaudi ho; profile ke apne page par dono hamesha dikhte hain.)

**Arrange** (**Stop All** ke paas, jab do ya zyada profiles khule hon) khule browser windows ko us screen par
sajaata hai jis par Masq hai: **Grid**, **Side by Side** ya **Cascade**. Sync mein main window pehle aata hai. Koi window
uske profile ki screen se bada nahi banta. Yeh windows jahan hain wahin rehte hain: AliasMode Firefox (bahar se hil
nahi sakta), aur jo profile flow, recording ya warm-up mein busy hai (hilaane se uska agla click galat jagah ja sakta
hai). Linux par Wayland ho to system shayad kisi app ko windows rakhne na de.

**Keyboard se menus aur lists.** Kisi bhi khule menu ya drop-down list mein (country, time zone, group), naam ke
pehle letters type karo to wahin pahunch jaate ho. Naam type karte waqt space bhi naam ka hissa ginta hai. Ek pal ruko
to agla letter nayi search shuru karta hai; wahi letter dobara type karo to us letter se shuru hone wale agle naam par
jaate ho. Naam ke aage ke flags aur symbols skip hote hain. **Return** ya **Space** chunta hai, arrow keys hilate hain,
**Home** aur **End** pehle aur aakhri item par le jaate hain, aur **Esc** menu band karta hai.

---

## Part 2. Profiles

### 2.1 Profiles banana

**Ek profile:** **New Profile** dabao. Masq use *Profile 1* (ya agla free number) naam deta hai, jis group ko
aap dekh rahe ho usi mein daalta hai, aur uski settings khol deta hai. Jo badalna hai badlo aur **Save Changes**
dabao.

**Banane ke aur tareeke:** New Profile ke saath wala arrow dabao.

![New Profile menu](images/03-new-profile-menu.png)

1. **New Profile**: ek profile, upar jaisa.
2. **Create Several…**: ek saath kai profiles (neeche).
3. **New Group…**: naam aur colour wala ek folder.

Isi menu mein **Back Up Everything…** aur **Restore from Backup…** bhi hain (2.6, 6.4).

![Kai profiles ek saath banana](images/06-create-several.png)

1. **Name.** Har naam ki shuruaat: *Profile* se *Profile 1*, *Profile 2* waghera bante hain.
2. **How many.** Kitne profiles banane hain.
3. **Group.** Kahan jayenge.
4. **Proxies (optional).** **One per profile** chuno aur ek line mein ek proxy paste karo: **How many** lines ki
   ginti ke barabar ho jaata hai, pehle profile ko pehla proxy, doosre ko doosra, aise hi. Ya **Same for all** chuno
   aur ek **Proxy for every profile** likho (har profile yahi ek proxy use karta hai).
5. **Browser.** Sab ke liye ek engine (**Every profile runs on this browser**), ya **Mix of browsers**: har browser
   ko kitne profiles milenge woh set karo; ginti jud kar **How many** banti hai, aur profiles usi order mein number
   hote hain (jaise *Profile 1–6 CloakBrowser par, 7–10 Clearcote par*).
   Ek profile khula ya ticked ho to **Copy settings from "…"** naye profiles ko uska hardware, behavior,
   compatibility, extensions aur start pages deta hai (seeds hamesha naye hote hain).
6. **Create N Profiles.** Har naye profile ko apna random fingerprint seed milta hai, isliye koi do ek jaise
   nahi dikhte.

### 2.2 Ek profile ka menu

![Profile ka More menu](images/04-row-menu.png)

1. Row ke **…** menu mein hai: **Open Settings**, **Launch**, **Stop**, **Warm Up…** (Part 4),
   **Synchronize…** (Part 5), **Change Proxy…**, **Change Session ID** (proxy username ke session wale hisse,
   jaise `sessid-0123`, ko nayi value deta hai taaki proxy nayi IP de; proxy mein session part na ho to grey
   rehta hai), **Check Profile…** (2.5), **Change Seed…** (naya fingerprint: sites ko alag browser dikhega),
   **Clear Data…**, **Back Up…** (2.6), **Move to Group**, **Clone** (same settings, naya seed, khaali browser data) aur **Delete…** (browser data Trash/Recycle
   Bin mein jaata hai, isliye wapas laa sakte ho).

### 2.3 Ek saath kai profiles par kaam

Rows ke left wale boxes tick karo. Neeche ek bar aata hai jisme sab par ek saath kaam kar sakte ho.

![Kai profiles tick kiye hue](images/05-profiles-selected.png)

1. **Select all / none.** Jo list dikh rahi hai uske saare profiles tick karta hai (pehle search ya group se
   list chhoti kar lo).
2. **Ek row ka tick box.**
3. **Kitne tick hain.** Bar ke end ka **×** ticks hata deta hai.
4. **Launch / Stop** sab ko. Masq utne kholta hai jitni license keys allow karein aur baaki ke baare mein batata
   hai (Figure 17, mark 5).
5. **Warm Up**: har profile ka apna warm-up plan (Part 4).
6. **Synchronize**: ek ko doosron mein mirror karna (Part 5).
7. **Clear Data**: har ek se kya hatana hai chuno (Figure 18).
8. **Proxy**: har ek ko proxy do. Kai profiles tick hon to ek line mein ek address paste karo; woh usi order mein
   milte hain jo sheet dikhati hai.
9. **Change Seed**: har ek ko naya fingerprint. Masq pehle poochhta hai.
10. **Delete**: pehle poochhta hai; browser data Trash mein jaata hai.

Bar par ye bhi hain: **Move** (group mein) aur **Change Session** (har ek ka naya proxy session).

![Proxy badalna](images/19-proxy-sheet.png)

1. **Proxy address.** `socks5://user:pass@host:port` ya `http://user:pass@host:port`. Bina proxy ke chalana ho to
   khaali chhodo.
2. **Change Proxy.** Save karta hai. Khula browser ise agli launch se use karega.

![History aur data saaf karna](images/18-clear-data.png)

1. **Browsing history**: dekhe gaye pages, type kiye addresses, shortcuts, site icons.
2. **Cookies and site data**: sites se sign out ho jaate ho (local storage, IndexedDB aur service workers bhi).
   Aur switches: cached images aur files, passwords aur autofill, saved tabs aur preview.
3. **Reset everything**: saara browser data delete, jaise profile naya ho. Seed, proxy aur settings rehti hain.
4. **Review…**: kya hatega dikhata hai aur confirm maangta hai. Usse pehle kuch nahi hatta.

### 2.4 Proxy pool

Proxies ek jagah rakho, har profile mein alag paste karne ki jagah: sidebar mein **Proxies**.

![Proxy pool](images/44-proxies.png)

1. **Add Proxies**: ek line mein ek proxy paste karo, jaise provider deta hai (`socks5://user:pass@host:1080`,
   `http://user:pass@host:8080`, ya `host:port`). Jo line proxy nahi hai uska number bataya jaata hai aur kuch add
   nahi hota, taaki theek karke dobara try karo. Pool mein pehle se maujood proxies chhod diye jaate hain. Har naya
   proxy turant check hota hai.
2. **Check mein kya mila**: exit IP ka **country**, **exit IP**, **speed** (check mein kitna time laga) aur
   **Working** ya **Not answering** (wajah ke liye uspar mouse le jao). Upar **Check All** saare proxies dobara
   check karta hai, kuch ek saath.
3. **Kaunsa profile use kar raha hai.** Jis profile mein proxy ka address hai woh use kar raha hai.
4. **Free to give out**: chalte hue proxies jo kisi profile ke paas nahi. **Change Proxy…** sheet (2.3) mein
   **Fill From Pool** inhe chune hue profiles ko deta hai, kisi bhi country se ya ek country se; rakhne ke liye wahan
   **Save** dabao.
5. **Mobile proxy** jo nayi IP le sakta hai. Row menu mein **Set Up Change IP…** do tarike deta hai:
   **Provider's link** provider ka nayi IP wala link save karta hai; **My Android phone** aapke apne phone par chalne
   wale proxy ke liye hai, jise Masq ADB se airplane mode ya mobile data off aur on karke badalta hai
   ([ANDROID_ADB Part 10](ANDROID_ADB.hinglish.md)). Phir **Change IP** (row menu mein, aur us proxy wale profile ke
   Network tab par) ye karta hai, proxy ke wapas aane ka intezaar karta hai aur dobara check karke purani aur nayi IP
   dikhata hai. Link mein aksar provider ki key hoti hai: Masq use kabhi logs mein nahi dikhata.
6. **Row ka menu**: **Check**, **Change IP**, **Set Up Change IP…** (set hone ke baad **How It Changes IP…**),
   **Copy Address** aur **Remove from Pool** (sirf pool se hatata hai; profiles mein address rehta hai).

Har launch se pehle Masq dekhta hai ki profile ka proxy jawab deta hai. Na de to browser nahi khulta, taaki galti
se bhi profile aapki apni IP se browse na kare.

### 2.4.1 Aapke Mobilerun account se proxies

Agar **Settings → Licenses** (6.1) mein aapki [Mobilerun](https://cloud.mobilerun.ai) key hai, to uske residential
proxies sirf phones ke liye nahi, profiles ke liye bhi chalte hain. Masq unhe unke login ke saath SOCKS5 proxies ki
tarah pool mein daalta hai.

**Jo aapke paas hain unhe add karo**

1. **Proxies** page par **Add from Mobilerun** dabao. Sheet aapke Mobilerun account ke proxies dikhati hai: country,
   kind (**Residential**, **Dedicated home IP** ya **Mobile**), login aur address, aur status (**Active**, **Ends
   soon**, **Being set up**, **Waiting for payment**, **Ended**, **Failed**, ya **In the pool**).
2. Jo use ho sakte hain aur abhi pool mein nahi hain, woh ticked hote hain. Row par click karke tick lagao ya hatao.
3. **Add Proxy** dabao (ya **Add 3 Proxies**, waghera). Har ek pool mein jaata hai aur turant check hota hai. Pool
   mein uski row par *Mobilerun* aur woh naam dikhta hai jo Mobilerun ne use diya.

**Naya banao**

1. Usi sheet mein **New Proxy…** dabao.
2. **Country** aur **Kind** chuno:
   - **Residential**: ek home IP, jiska bill aapke Mobilerun plan se traffic ke hisaab se lagta hai (sheet price
     dikhati hai). **Make Proxy** dabao. Mobilerun ek-do minute mein use set up karta hai, aur Masq use pool mein
     daal deta hai.
   - **Dedicated home IP**: ek fixed home IP jo sirf aap use karte ho, har 4 hafte ka payment. **Buy Proxy** dabao:
     aapke web browser mein Mobilerun ka payment page khulta hai. Payment wahin poora karo. Button par **Waiting for
     Payment…** likha aata hai, aur jaise hi Mobilerun use ready kar deta hai, Masq proxy add kar deta hai.
3. Intezaar ke dauran sheet band kar sakte ho. Ready hone par proxy phir bhi pool mein jaata hai (dedicated wala tab,
   jab 30 minute ke andar payment ho jaye). Usse baad payment kiya? **Add from Mobilerun** use karo.
4. Agar Mobilerun time par kaam poora na kare, to sheet yahi batati hai aur button **Add It Now** ban jaata hai. Dobara
   try karne ke liye use dabao: woh wahi proxy leta hai, doosra nahi banata (na uska charge lagta hai).

**Sirf ek profile ke liye banao.** Profile ke **Network** tab par proxy address ke neeche **New Mobilerun Proxy…**
dabao. Yeh wahi sheet hai. Naya proxy pool mein jaata hai aur is profile ke **Proxy address** mein bhi. Rakhne ke liye
**Save Changes** dabao. (Proxy ready hone se pehle sheet band kar di to woh sirf pool mein jaata hai, aur profile
jaisa tha waisa rehta hai.)

Kaam ki baatein:

- Mobilerun proxies sirf SOCKS5 par jawab dete hain. Address ko `http://` mein mat badlo.
- Pool se proxy hatane (**Remove from Pool**) se woh Mobilerun par cancel nahi hota. Use cloud.mobilerun.ai par
  **Proxies** mein cancel karo.
- *"Mobilerun has no free proxies of that kind in that country right now"*: doosri country try karo, ya thodi der
  baad dobara.

### 2.5 Profile check karna

Profile ke menu mein, ya uske Network tab par (pehle save karo), **Check Profile…** profile ki ek chhupi, throwaway
copy kholta hai (same engine, fingerprint, proxy aur location settings, khaali browser data) aur batata hai sites
ko kya dikhta hai. Profile khud us waqt khula reh sakta hai; uski history mein kuch nahi judta. Ek minute tak
lagta hai.

![Profile check](images/45-profile-check.png)

| Check | Pass kab |
|---|---|
| Proxy | Jawab deta hai. Na de to aur kuch check nahi hota. |
| IP | Sites ko proxy ki exit IP dikhti hai, is computer ki nahi. Proxy ki koi aur IP warning hai (rotating proxies aisa karte hain; sign-in wale profile ke liye sticky session behtar). |
| Time zone | IP ki location ka time zone hai. |
| Language | IP wali jagah boli jaati hai (English kahin bhi pass). |
| WebRTC | Sites ko jo address dikhta hai uske alawa koi public address nahi dikhata. |
| DNS | Naam proxy ke paas dhoondhe jaate hain, aapke apne internet provider se nahi. Fail ho to `socks5://` proxy use karo. |

1. **Pass** hua check, kya mila uske saath.
2. **Warning** (ya laal mein fail), kya karna hai uske saath.
3. **Check Again** kuch theek karne ke baad dobara chalata hai.

Proxy na ho to check yahi batata hai aur baaki aapke apne connection se jaanchta hai.

### 2.5.1 Profile ka Google sign-in check karna

Profiles list mein **Google** column hai. Kuch khole bina ye har profile ke liye dikhata hai ki usmein koi Google
account signed in hai ya nahi: Masq profile ki cookie file mein cookies ke sirf naam padhta hai, unki values kabhi
nahi.

Account sach mein chal raha hai ya nahi, ye jaanne ke liye profile ka **Google** button dabao (ya uske menu mein
**Check Google Sign-in**, ek ya kai tick kiye profiles ke liye). Profile ke apne browser ki ek chhupi copy khulti hai,
uski apni cookies, fingerprint aur proxy ke saath. Ye Gmail par jaati hai aur sirf dekhti hai: kabhi sign in nahi
karti, kuch dabati ya type nahi karti. Lagbhag 10–30 second lagte hain, aur ek saath do profiles check hote hain.
Profile band hona chahiye.

| Dikhta hai | Matlab |
|---|---|
| Working (hara) | Inbox khul gaya. Neeche account ka email dikhta hai. Bina Gmail wala account tab working hai jab Google ka account page khul jaye. |
| Verify (peela) | Google pehle aapse kuch chahta hai: "Verify it's you", phone number, recovery details, ya inbox se pehle koi sawaal. Profile kholo aur wahin theek karo. |
| Disabled (laal) | Google "account disabled" page dikhata hai. |
| Signed out (laal) | Profile mein sign-in tha, par Google ab use nahi maanta. Profile mein dobara sign in karo. |
| Signed in (grey) | Sign-in hai par abhi check nahi hua, ya pichhle check ke baad naya sign-in hua. |
| No sign-in | Is profile mein kisi ne Google mein sign in nahi kiya. |

Pura jawab aur kab check hua, ye dekhne ke liye button par pointer rakho. Har check profile ki proxy se Gmail
kholta hai, jaise profile kholne par hota, isliye ek hi account ko baar baar check mat karo. Agar
Google proxy ke IP ko block kar raha hai (uska *unusual traffic* page), check yahi batata hai aur pichhla jawab
rehta hai: proxy ka IP badlo, phir dobara check karo.

### 2.6 Back up, restore aur doosre computer par le jaana

![Profile ka backup](images/47-backup.png)

1. Profile ke **…** menu (row par ya uske page par) mein **Back Up…** chuno. Kai ek saath: unhe tick karo aur
   kisi ek par right-click karo: menu tab saare ticked profiles par chalta hai. Pehle unhe band karo: khula
   browser apni files badalta rehta hai.
2. **Password** chuno (8 ya zyada characters) aur do baar type karo (1), phir **Choose Where to Save…** (2). Masq
   ek `.masqbackup` file likhta hai jisme har profile ki settings (seed, proxy, notes, tags, group), browser data
   (cookies aur sign-ins, history, site data; cache nahi, browser use khud bana leta hai), saved logins aur
   warm-up hote hain. File aapke password se encrypted hai: uske bina koi nahi khol sakta, Masq bhi nahi, aur
   bhoola password wapas nahi milta.
3. Restore ke liye **New Profile** ke bagal wale arrow mein (ya khaali profile list par) **Restore from Backup…**,
   file chuno, password type karo aur **Restore** dabao. Profiles naye bante hain, maujooda profiles ke saath (jo
   naam pehle se hai uske peeche *(restored)* lagta hai); group naam se match hota hai ya ban jaata hai.
4. Restore ke baad Masq batata hai kya saath nahi aaya: jo extensions is computer par nahi hain (Extensions tab se
   dobara add karo), aur chalta hua warm-up (pause ho jaata hai: wahan proxy chalne par resume karo).
5. Restore chalte waqt Masq quit karo to woh *Finishing the restore…* dikhata hai aur restore poora hone par quit
   hota hai. **Stop and Undo It** use rok kar ab tak ka kaam hata deta hai; **Don't Quit** Masq khula rakhta hai. Agar
   Masq beech mein hi band ho jaye (Force Quit, crash, bijli jaana), to agli baar start par restore ka kiya hua hat
   jaata hai aur Masq batata hai *A restore was stopped part-way and was undone. Run it again.* Restore se pehle jo
   aapke paas tha use haath nahi lagaya jaata.

**Poora Masq naye computer par le jaana**

1. Har profile band karo.
2. **Back Up Everything…** chuno (**New Profile** ke bagal wale arrow mein, ya **Settings → Backup**).
3. Password chuno, do baar type karo, phir **Choose Where to Save…**. Download kiye browsers file mein nahi hote (naye
   computer par Masq unhe dobara download karta hai). Aapke apne folders ke unpacked extensions bhi nahi hote.
4. Naye computer par Masq install karo aur wahan kuch bhi banane se *pehle* **Restore from Backup…** chuno. Poore Masq
   ka backup sirf aise Masq mein jaata hai jisme abhi koi profiles, groups, flows, schedules ya proxies na hon.
5. Sab kuch waisa hi wapas aata hai. Naye computer par pehle se type ki hui keys rehti hain, aur backup ki keys unke
   saath jud jaati hain.
6. Schedules off hokar aur warm-ups paused aate hain, taaki same accounts do computers se ek saath na chalein. Jab
   wahan proxies chalne lagein aur purana computer unhe na chalaye, tab dobara on karo.

Har profile ka browser naye computer par pehli baar khulne par download hota hai, aur tabhi uski cookies wapas jaati
hain. Agar backup kahe *Sign-ins of some profiles stay on this computer*, to un profiles ko ek baar kholo, phir
dobara backup lo.

macOS aur Windows par Chromium-based browsers cookies ko usi computer se lock karte hain jahan woh save hui. Same
computer par restore karo to sign-in pehle jaisa; doosre computer par sirf woh cookies sign-in le jaati hain jo
**Portable cookies** (Compatibility tab) on hote hue save hui. Backup batata hai kin profiles mein ye off hai. Jin
sites ko le jaana hai unme sign in karne se *pehle* ise on karo.

### 2.7 Phones: Android cloud phones

Sidebar mein **Phones** (*Cloud* ke neeche) cloud mein Android phones aur iPhones banata aur chalata hai, aapke apne
[Mobilerun](https://cloud.mobilerun.ai) account par. Har phone ek asli Android system hai, apne phone model, carrier
aur SIM country ke saath; uski screen Masq mein dikhti hai aur aap use mouse aur keyboard se chalate ho jaise haath
wala phone. Phones Mobilerun ke paas rehte hain, isliye jis computer par bhi aapki key hai wahan same phones dikhte
hain.

Pehle cloud.mobilerun.ai par **API Keys** mein ek API key banao aur **Settings → Licenses → Mobilerun key** (6.1)
mein paste karo, phir **Save Changes**.

1. **New Phone** poochta hai **naam**, **kind** (Android ya iPhone) aur phone internet par kahan se aaye:
   - ek **country**: Mobilerun phone ko wahan ki home-internet (residential) IP deta hai aur location, time zone,
     language aur carrier usi hisaab se set karta hai. Is IP ka bill Mobilerun data ke hisaab se leta hai.
   - ya pool (2.4) se ek **proxy**: phones sirf SOCKS5 proxies lete hain jinme user name aur password ho. Phone ki
     location, time zone, language aur carrier wahi hote hain jahan proxy bahar nikalta hai.
   - ya dono nahi: Mobilerun ki Europe wali data-centre IP, New York time aur US English ke saath, jo apps pakad
     sakte hain.

   **Make Phone** naye phone ka page kholta hai; ek-do minute mein ready hota hai. Phone model aur Android version
   Mobilerun chunta hai: uski API version choice deti hai par us par tiki nahi, isliye Masq nahi poochta.
2. **List** mein har phone ka status: *Starting*, *Running*, *Stopped*, ya Mobilerun us ke saath kya kar raha hai.
   Har row par **Start** aur **Stop**; **Open** (ya row par click) phone dikhata hai.
3. **Phone ka page** uski live screen dikhata hai. Tap aur swipe ke liye us par click aur drag karo, keyboard se type
   karo. Bagal mein: **What apps see** (phone model, Android version, screen, carrier, SIM country), **proxy**, kab
   bana, aur Mobilerun id copy button ke saath.
4. **Delete…** (**…** mein) phone ko Mobilerun se uske saare apps aur data ke saath hata deta hai. Wapas nahi aata.
5. **Ek saath kai:** list mein phones tick karo (upar wala box sab tick karta hai; Shift-click rows ki ek line tick
   karta hai; row par ⌘-click / Ctrl-click bhi tick karta hai). Ek bar aata hai: **Start** band wale start karta
   hai, **Stop** chalte wale band karta hai, **Delete** ek baar pooch kar sab delete karta hai.

**iPhones:** Mobilerun iPhone ko stop nahi kar sakta. Woh delete karne tak chalta hai, 3 credits ek minute (Android
phone 1 leta hai), isliye uska Start ya Stop button nahi hota. Uske liye "What apps see" nahi dikhta: Mobilerun
iPhone ka fingerprint nahi padhta. Aapke Mobilerun account mein iPhones na hon to Make Phone yahi batata hai.

Chalta hua phone aapke Mobilerun plan ke minutes khata hai, aur Masq band hone par bhi chalta rehta hai. Kaam khatam
ho to Stop karo: stopped phone apne apps aur data rakhta hai aur minutes nahi khata. Minutes khatam ho jaayein to
Mobilerun phones start nahi karta aur Masq yahi batata hai.

**Time left.** List ka **Time left** column batata hai ki chalte phone ke paas kitna time bacha hai: *Until it
stops, unused* Mobilerun ke auto-stop tak ginta hai, jo bina use ke pade phone ko stop karta hai (phone use karne
par, flow se ya live screen se, ginti phir se shuru hoti hai); *Until Mobilerun deletes it* phone ke khatam hone tak
ginta hai, agar uska end ho. Aakhri 5 minute mein yeh orange ho jaata hai. Phone ke page par uska **Auto-stop**
dikhta hai (jaise *After 30 min unused · 22 min left*), aur is tarah stop hue phone ke liye *Stopped: It sat
unused*. Aapke Mobilerun plan ke bache minutes Mobilerun apps ko nahi deta: upar **Minutes Left** aapka Mobilerun
account kholta hai, jahan **Usage** mein woh dikhte hain.

**Auto-stop.** Phone ke **Auto-stop** ke saath **Change…** ek sheet kholta hai jahan aap chunte ho ki bina use ke
pade phone ko Mobilerun kab stop kare: *Mobilerun default*, *After some minutes unused* (5 se 240), ya *Off*.
Badalne ke liye **Save** dabao. *Off* ka matlab Mobilerun phone ko khud kabhi stop nahi karta, isliye woh aapke
stop karne tak minutes khata hai. **New Phone** sheet mein Android phone ke liye yahi choice hai; phone bante hi Masq
use set karta hai. iPhone stop nahi ho sakta, isliye uske liye sirf default ya Off hai.

### 2.7.1 Phone ki IP par browser profile

Phone ke page par ek **Network** block hai. Uski **Proxy** line batati hai ki phone internet par kaise jaata hai: uske
proxy ka naam, ya *Mobilerun's own connection* (bina country ya proxy ke bana phone). Yahan se ek browser profile
bilkul usi proxy se online ja sakta hai, taaki sites ko aapke computer par phone ki IP dikhe. Yeh kyun chahiye, phone
par bane Gmail accounts ke liye, woh [GMAIL_ACCOUNTS.hinglish.md](GMAIL_ACCOUNTS.hinglish.md) mein hai.

**New Profile on This IP**

1. Phone ka page kholo aur phone ko **Start** karo. Mobilerun sirf chalte phone ka proxy batata hai, isliye band phone
   ka page button ki jagah use start karne ko kehta hai.
2. **Network** ke neeche **New Profile on This IP** dabao.
3. Masq phone ka proxy pool (2.4) mein daalta hai, phir *(phone ka naam) · PC* naam ka profile banata hai jo use use
   karta hai, **Match the exit IP** on ke saath, aur use khol deta hai. Chaho to naam badal lo.

Agar Masq na bata sake ki phone aapke kaunse Mobilerun proxy ko use karta hai, to button par **New Profile on This
IP…** likha hota hai aur woh aapke proxies ki list kholta hai. Woh chuno jiska naam phone ki **Proxy** line se match
kare. Masq is phone ke liye aapki choice yaad rakhta hai.

Phone aur profile ek hi IP share karte hain: agar Mobilerun proxy ko nayi IP par le jaaye, to dono saath mein badalte
hain. Profile ka traffic aapke Mobilerun proxy data mein ginta hai. Kaam ho jaaye to phone Stop karo, delete mat karo:
phone delete karne se woh proxy khatam ho sakta hai jo Mobilerun ne uske liye banaya tha.

Jab button nahi hota, block wajah batata hai:

- *Masq couldn't read which proxy this phone uses*: **Try Again** dabao (aur baar baar fail ho to Settings mein
  Mobilerun key check karo).
- *Masq couldn't find the Mobilerun proxy this phone uses*: phone ka proxy aapke account ke use hone wale proxies
  mein se nahi hai.
- *This phone uses Mobilerun's own data-centre connection*: **New Profile on a Shared IP** use karo (neeche), ya
  pehle use proxy par daalo.

**New Profile on a Shared IP**

Us phone ke liye jo Mobilerun ke apne connection par hai. Profile woh data-centre IP share nahi kar sakta, isliye yeh
sab ek saath karta hai: phone ko home-internet IP deta hai aur usi IP par ek profile banata hai.

1. Phone **Start** karo (Mobilerun phone ka network sirf chalte waqt badalta hai).
2. **Network** ke neeche **New Profile on a Shared IP…** dabao.
3. **Country** chuno: account ki apni country. Masq agli baar ke liye use yaad rakhta hai.
4. **Make Profile** dabao. Masq:
   - us country mein ek naya Mobilerun residential proxy banata hai, sirf is phone ke liye, aur use pool (2.4) mein
     daalta hai;
   - phone ko us proxy par daalta hai (uska time zone aur language nayi IP ke hisaab se ho jaate hain);
   - usi proxy par *(phone ka naam) · PC* naam ka profile banata hai, **Match the exit IP** on ke saath, aur use
     khol deta hai.

Proxy set up hone mein ek minute lag sakta hai. Phone aur profile ek hi proxy login use karte hain, isliye unki IP ek
hai aur nayi IP par dono saath jaate hain. Proxy ka bill dono ke data se banta hai. Phone ke accounts ko uski IP ek
baar badalti dikhti hai: profile mein account sign in karne se pehle kuch din phone ko nayi IP par chalne do.

**Put This Phone on a Proxy**

Sirf us phone ke liye jo Mobilerun ke apne connection par hai. Yeh phone ko ek home-internet IP deta hai jo profile
share kar sake.

1. Phone **Start** karo (Mobilerun phone ka network sirf chalte waqt badalta hai).
2. **Network** ke neeche **Put This Phone on a Proxy…** dabao.
3. Ek chuno:
   - **Proxy**: pool se login wala SOCKS5 proxy, jo koi doosra phone use na kar raha ho. Yeh behtar choice hai: har
     phone ka apna ek proxy. **Proxies → Add from Mobilerun** ek bana deta hai (2.4.1).
   - **Or a country**: Mobilerun wahan ek home-internet IP chunta hai aur phone jitna data use kare uska bill leta
     hai. Woh same country ke phones ko same proxy de sakta hai, isliye baad mein check karo ki har phone ki **Proxy**
     line par alag naam ho.
4. **Put on Proxy** dabao. Phone ka time zone aur language nayi IP ke hisaab se ho jaate hain, aur **New Profile on
   This IP** dikhne lagta hai.

Phone par jo accounts hain unhe uski IP badalti dikhti hai. Yeh ek hi baar karo, account ki apni country mein, aur
dobara mat badlo.

### 2.7.2 Phone par Gmail warm-up

Android phones ke page par ek **Gmail warm-up** block hota hai. Din mein ek baar, phone ki apni ghadi par 9:00 se
21:30 ke beech kisi time, Masq phone start karta hai, Gmail app kholta hai, inbox neeche tak dekhta hai, ek-do mail
padhta hai (pehle unread), aur phone phir se stop kar deta hai. Yeh un hafton ke liye hai jab naya account usi phone
par rehta hai jahan bana tha. Yeh kya karta hai aur kyun, woh [GMAIL_ACCOUNTS.hinglish.md](GMAIL_ACCOUNTS.hinglish.md)
mein hai.

**Shuru karna**

1. Phone par Gmail app mein khud sign in karo. Masq kabhi sign in nahi karta.
2. Phone ke page par, **Gmail warm-up** ke neeche, **Keep it up every few days after 14 days** ticked rehne do agar
   chahte ho ki 14 din ke baad bhi chalta rahe.
3. **Start Gmail Warm-up** dabao. Pehla session kuch minute baad hota hai, ya phone ki agli subah.

Masq phone ka time zone uske pehle session mein seekhta hai; tab tak is computer ki ghadi se chalta hai.

**Dekhte raho**

- **Status**: *Day 3 of 14*, *Upkeep*, *Paused*, *In a session now*, ya *Held* wajah ke saath.
- **Next session**, **So far** (sessions aur padhe gaye mails) aur **Last session**.
- **Run Now** session turant chalata hai. Band phone start hota hai aur baad mein phir stop hota hai; jo phone pehle
  se on hai woh on hi rehta hai.
- **Pause** sessions rok deta hai jab tak aap **Resume** na dabao.
- **…** mein **Turn Off Upkeep After 14 Days** (ya **Keep It Up After 14 Days**) aur **Stop Warm-up** hain.

14 din ke baad, upkeep on ho to har 2 se 4 din mein ek session hota hai. Upkeep off ho to warm-up wahin khatam (*Done:
14 days*).

**Jab yeh rukta hai, hold hota hai ya pause hota hai**

- Session ke time **phone on hai**: Masq use nahi chhedta (shayad aap use kar rahe ho) aur 30 minute baad phir
  poochta hai. **Run Now** intezaar nahi karta.
- **2 phones pehle se session mein hain**, ya is phone par flow chal raha hai: session 20 minute rukta hai.
- **Held** (*Gmail is signed out*, *Google wants a check*, *the account is disabled*, *no Gmail app*): jab tak aap kuch
  na karo, aur sessions nahi. Phone jo maange woh uski live screen mein khud karo, phir **Try Again** dabao.
- **Session nahi chal paaya** (minutes khatam, Mobilerun busy): ek-do ghante baad dobara try hota hai. Lagataar 3 ke
  baad warm-up pause ho jaata hai, aur block aakhri wajah dikhata hai.
- Session ke time **Masq band tha**: session agle sahi time par chala jaata hai, raat mein nahi chalta.

Har session kuch Mobilerun minutes aur thoda proxy data use karta hai. Sessions chalne ke liye Masq khula hona
chahiye. Phone delete karne se uska warm-up bhi delete hota hai. iPhones ka Gmail warm-up nahi hai: Mobilerun sessions
ke beech iPhone ko stop nahi kar sakta.

Masq key is computer par rakhta hai aur Mobilerun se khud baat karta hai; phone screen ko sirf ek connection ke
liye thodi der ka pass milta hai. Flows phones par chal sakte hain (Part 7.15), aur Android phones ka apna Gmail
warm-up hai (2.7.2). Sync abhi inhe nahi chalata.

---

## Part 3. Profile settings, har tab

Profile ka naam (ya menu mein **Open Settings**) click karo.

**Masq khud kabhi save nahi karta.** Har badlav draft mein rehta hai jab tak aap **Save Changes** (⌘S / Ctrl+S)
na dabao. **Revert** badlav hata deta hai. Bina save kiye page chhodoge ya window band karoge to Masq pehle
poochhta hai. Khula profile saved changes agli launch par use karta hai.

### 3.1 Identity

![Identity tab](images/07-profile-identity.png)

1. **Profiles.** Wapas list par.
2. **Tabs.** Identity, Network, Hardware, Behavior, Compatibility, Extensions, Warm-up, Logins, Data. Tab par dot = us
   tab mein unsaved changes hain.
3. **Browser.** Engine. CloakBrowser aur Clearcote ko key chahiye (har khula profile ek leta hai); AliasMode
   Chromium aur Firefox free hain. Card batata hai installed hai ya download kitna bada hai.
4. **New Seed.** Naya fingerprint seed chunta hai. Ye tabhi karo jab chahte ho ki sites ko *alag* browser dikhe:
   purane fingerprint se jude logins dobara verify maang sakte hain. Seed khud type bhi kar sakte ho.
5. **Group.** Profile kis folder mein hai.
6. **Tags.** Chhote coloured labels (*Warmed*, *VIP*). Colour chuno, tag likho, **Add** dabao. Search tags
   dhoondhta hai, aur flows inhe `{{ profile.tags }}` se padh sakte hain.
7. **Notes.** Apne liye kuch bhi likho; search ise bhi dhoondhta hai, flows `{{ profile.notes }}` se padhte hain.
8. **What sites see.** Identity ka summary: browser, network, time zone, language, screen, graphics, seed.
9. **Automation endpoint.** Jab profile API on ke saath chal raha ho (Part 6), ye Playwright ya Puppeteer ke liye
   uska CDP address hai. Copy button clipboard par daal deta hai.
10. **Launch / Stop** (unsaved changes hon to **Save and Launch**).

### 3.2 Network

![Network tab](images/08-profile-network.png)

1. **Pichhli launch kyun fail hui**, **Save and Try Again** ke saath.
2. **Proxy address.** Upar wale formats.
3. **New Session.** Nayi IP ke liye proxy username ka session part badalta hai (jo providers ise use karte hain).
4. **Test Proxy.** Proxy se connect karke exit IP aur location dikhata hai.
5. **Match the exit IP.** On: time zone aur language wahan ke hisaab se jahan proxy exit hota hai (ya bina proxy
   aapki IP). Sites inhe aapki IP se compare karti hain, isliye bina wajah off mat karo.
6. **Time zone aur Language.** Match the exit IP off ho to khud likho (`Asia/Kolkata`, `en-IN`).
7. **Unsaved changes** counter, 8. **Revert**, 9. **Save Changes**, 10. **Save and Launch**.

Is tab par ye bhi hai: **Change IP** jab profile ka proxy change-IP link wala pool proxy ho (2.4), aur **Check**
panel mein **Check Profile…** (2.5).

**New Mobilerun Proxy…** (proxy address ke neeche) aapke Mobilerun account se aapki chuni country mein naya proxy
maangta hai aur use yahan daal deta hai (2.4.1). Rakhne ke liye **Save Changes** dabao.

### 3.3 Hardware

![Hardware tab](images/09-profile-hardware.png)

1. **Screen resolution.** Sites ko dikhne wala monitor size. Window khud kisi bhi size ki ho sakti hai. AliasMode
   Firefox sirf woh sizes deta hai jo uske data mein real devices mein hain; Clearcote mein seed screen decide
   karta hai.
2. **GPU.** *Matched to seed* safe hai. *Custom* mein graphics card khud likh sakte ho.
3. **WebGL vendor aur renderer.** Sirf Custom mein. Is computer se match na karne wala card pakda ja sakta hai,
   isliye tabhi use karo jab pata ho ki zaroorat hai.

### 3.4 Behavior

![Behavior tab](images/10-profile-behavior.png)

1. **Human-like input.** Automated mouse movement, typing aur scrolling ko natural timing aur curves milte hain.
2. **Pace.** *Normal* ya *Careful, slower*.
3. **Open when Masq starts.** Har baar Masq khulne par ye profile launch hota hai.
4. **Restore tabs from last time.** Profile pichhli baar band hote waqt jo tabs khule the woh wapas kholta hai.
   Browser window seedha band karna theek hai: agli launch par Chromium ka "Restore pages?" message kabhi nahi aata.
5. **Keep a preview screenshot.** Khula ho tab har 30 second page ki picture leta hai.
6. **Start pages.** Restore karne ko tabs na hon to launch par ye khulte hain. 7. **Add Page** ek jodta hai.

### 3.5 Compatibility

![Compatibility tab](images/11-profile-compatibility.png)

1. **Allow third-party cookies.** Kai sign-in, single sign-on aur verification flows ko chahiye.
2. **Transparent proxy connection.** Proxy ke nishaan chhupane wala mazboot mode. Username-password wala `http://`
   proxy chahiye.
3. **Portable cookies.** Logins is profile ke saath doosre computer par ja sakte hain. Sirf on hone ke baad save
   hui cookies portable hoti hain, isliye sign in se pehle on karo.
4. **Default search engine.** Browser ki apni settings mein kiya choice jeet-ta hai.

### 3.6 Extensions

![Extensions tab](images/12-profile-extensions.png)

1. **Chrome Web Store.** Store se extension ka address (ya uska 32-letter ID) paste karo aur **Add** dabao. Masq
   use ek baar apni library me download karta hai aur is profile ke liye on kar deta hai.
2. **Library.** Store se add kiye saare extensions, har profile ke liye. Switch on = is profile me load, off =
   band. Jo link pehle se library me hai, use dobara download nahi kiya jata.
   Extension ke paas **⋯** menu me **Update** (store ka naya version usi folder me, to har profile me wo aur uski
   settings bani rehti hain) aur **Remove from Library…** (delete, aur har profile se nikal deta hai). Update ya
   remove se pehle wo profiles band karo jinke browser ye extension use kar rahe hain.

   **Updates.** Masq start hone par aur har chhe ghante store mein naye versions dekhta hai. Sirf dekhta hai: khud
   kabhi update nahi karta, kyunki naya version nayi permissions maang sakta hai. Jis extension ka naya version hai
   uske version ke paas *1.2.3 available* dikhta hai, aur uske **⋯** menu mein **Update to 1.2.3** likha hota hai.
   List ke neeche **Check for Updates** abhi dobara dekhta hai, aur **Update All** (ya ek ho to **Update**) har us
   extension ko ek ke baad ek update karta hai jiska naya version hai. Jo khula browser use kar raha ho woh skip hota
   hai aur uska naam bataya jaata hai; baaki phir bhi update hote hain.
3. **Unpacked folders.** Apne unpacked Chrome extension folders, har launch par load. Path likho aur
   **Add Path**, ya
4. **Choose Folder…**.
5. **Launch arguments.** Extra Chromium switches jaise `--disable-features=Translate`. Advanced use ke liye; galat
   switch se browser start nahi hoga.

### 3.7 Warm-up tab

Is profile ka warm-up shuru karo, ya jo chal raha hai use dekho: kahan tak pahuncha, kya bana, profile kaun hai,
uska schedule aur usne kya kiya. Part 4 dekho.

### 3.8 Data

![Data tab](images/14-profile-data.png)

1. **Clear…**: is profile ke liye Clear history and data sheet.
2. **Import…** cookies: JSON (Playwright ya EditThisCookie format) ya Netscape `cookies.txt`.
3. **Export…** cookies, same formats mein.
4. **Data folder.** Is profile ka browser data kahan hai; button path copy karta hai.
5. **Clone**: saved settings ki copy, naye seed aur khaali browser data ke saath.
6. **Delete…**: browser data Trash mein jaata hai, isliye wapas laa sakte ho.

### 3.9 Logins

Jin accounts mein ye profile sign in karta hai, profile ke saath hi rakhe.

![Logins tab](images/46-logins.png)

1. **Add Login**: **site** (uska address, jaise `example.com`; `https://www.example.com/login` `example.com` ki
   tarah rakha jaata hai), **username ya email**, **password**, **2FA secret** aur **note**. 2FA secret woh letters
   aur digits ki line hai jo site authenticator app on karte waqt "can't scan the code?" ke neeche dikhati hai, ya
   uske QR code ke andar ka `otpauth://` link. **Save** dabane tak kuch store nahi hota. Ek profile mein ek site
   ka ek login.
2. Password **Show** karo (maangne tak dots rehta hai).
3. Password **Copy** karo.
4. **Live 2FA code** aur uske bache hue seconds. Click karo to copy ho jaata hai.
5. **…**: **Edit…** (saved password ya 2FA secret tab tak rehta hai jab tak **Change or Remove** na chuno; khaali
   chhodo to hat jaata hai), **Copy Username** aur **Delete…** (pehle poochta hai).

Flows mein: `{{ logins["example.com"].username }}`, `.password` aur `.code` (padhne ke pal ka 2FA code). Inhe
*Type text* mein use karo. Run logs mein passwords aur codes ••• dikhte hain aur bilkul sahi type hote hain.

Passwords aur 2FA secrets encrypted store hote hain. Key macOS Keychain ya Windows Credential Manager mein rehti hai
(pehli baar system pooch sakta hai ki Masq use kar sakta hai ya nahi: **Always Allow** chuno); Linux par ek file
jo sirf aapka account padh sakta hai. Profile delete karne par uske logins bhi delete. Backup (2.6) unhe saath le
jaata hai.

---

## Part 4. Warm-up

Naye profile ki koi history nahi hoti, jo kuch sites ko ajeeb lagti hai. **Warm-up** profile ko us desh ka
rehne wala bana deta hai jahan uska proxy nikalta hai. Hafton tak woh waise browse karta hai jaise wahan rehne
wala koi insaan karta hai, us desh ki bhasha mein aur wahan ke local time par, taaki profile ki history aur
cookies wahan ke kisi aam insaan jaisi ban jayein. Greek profile Greek news padhta hai aur Greek music sunta hai;
kisi doosre desh ki list se kuch nahi leta.

**Shuru karna:** profiles tick karo aur **Warm Up** dabao (ya profile ka menu → **Warm Up…**).

![Warm-up shuru karna](images/15-warmup-sheet.png)

1. **Build.** 7, 14 ya 21 din; aap na badlo to 14. Sessions profile ke local time mein hote hain, din mein 1 se
   3. Shuruaat halki hoti hai (pehle do din roz ek chhota session), beech mein kabhi chhutti, aur chhutti ke din
   der se shuru hota hai aur zyada der browse karta hai.
2. **Upkeep.** On rehta hai jab tak aap off na karo. Build ke baad hafte mein 2 ya 3 chhote sessions profile ko
   zinda rakhte hain, jab tak aap ise on rakho. Har session chalte waqt ek license key use karta hai.
3. **Sites to visit (optional).** Din 3 se warm-up in sites par bhi jaata hai (logged out), jaise woh platform
   jis par aap profile use karoge. Address likho aur **Add Site**.
4. **Start Warm-ups.** Har profile ko apna insaan aur apna schedule milta hai.

**Upkeep** ke neeche sheet mein **Persona** (optional) hai: profile ko kis cheez ka shauk hai, jahan woh rehta hai
uske alawa. Insaan ke description se AI ek baar banata hai (4.6). Phir **Social accounts** (optional) bhi hai: Gmail, Facebook,
Instagram, X, TikTok, YouTube, LinkedIn, Reddit, Pinterest aur Threads. Account on karne ke liye us par click karo.
Sirf woh accounts on karo jinme aap us profile mein pehle se sign in kar chuke ho (4.4). *Sites to visit* se alag,
yeh pehle din se use hote hain.

Yahi options profile ke **Warm-up** tab par bhi hain, us ek profile ke liye shuru karne ko **Start Warm-up** ke saath.

### 4.1 Profile kaun ban jaata hai

Masq proxy ke exit IP ka desh dekhta hai aur profile ko wahan rehne wala ek insaan deta hai. Ye insaan profile ke
seed se tay hota hai, isliye har session mein wahi rehta hai, aur ek hi desh ke do profiles do alag insaan hote
hain jinki history alag hoti hai.

- **Bhashayein.** Us desh ki apni, jitne log jo bolte hain uske hisaab se: India ka profile Hindi ya English
  padhta hai, Switzerland ka German, French ya Italian.
- **Interests.** Local news, aur in mein se do se chaar: sport, entertainment, technology, world news, business,
  health, science, cooking, travel, games, cars, fashion.
- **Regular sites.** Us desh ki apni 4 se 8 news sites, jo pehle session mein wahan ke akhbaaron se chuni jaati
  hain. Profile in par baar baar wapas jaata hai. Google News ka edition 209 mein se 72 deshon ke liye hai. Baaki
  137 mein (jaise Denmark aur Croatia) Masq sites ko desh ke apne web ending (.dk, .hr) se dhoondhta hai: ye
  hamesha usi desh ki hoti hain, lekin chaar se kam ho sakti hain aur sab akhbaar nahi hote. Gyarah deshon ko
  koi regular site nahi milti, kyunki is tarah wahan kuch local nahi milta: Kosovo, Eritrea, Antigua and Barbuda,
  Belize, Laos, Somalia, Tonga, Samoa, St Vincent and the Grenadines, British Virgin Islands aur Turks and Caicos
  Islands.
- **Shops.** Us desh ki ek ya do badi online shops (79 deshon ke liye pata hain).
- **Search engine.** Desh jaise search karta hai uske hisaab se: Google, Bing, DuckDuckGo, Yahoo! JAPAN (Japan),
  Naver (South Korea) ya Seznam (Czechia). Yandex supported nahi hai; Russia aur paas ke deshon ke profiles
  Google ya Bing se search karte hain.
- **Music.** Us desh ka apna most-played chart tay karta hai ki YouTube par kya dekhega, aur har profile apne
  kuch hi artists sunta hai.

Masq 209 deshon ko jaanta hai. Jis desh ko nahi jaanta, wahan ka profile bhi usi desh ke trending searches aur
Wikipedia list use karta hai, browser ki bhasha mein.

### 4.2 Ek session mein kya hota hai

- **Apni regular sites par jaata hai:** front page, phir uske links se ek ya do khabrein.
- **Kuch dhoondhta hai:** jo news follow karta hai uski koi khabar, apne shehar ka mausam, koi recipe, koi shauk,
  ya jo desh search kar raha hai. Ek natural result kholta hai, kabhi do alag tabs mein, aur kabhi kabhi doosre
  shabdon mein dobara search karta hai ya results ke agle page par jaata hai.
- YouTube par ek se teen videos **dekhta hai**.
- **Kisi shop mein ghoomta hai:** front page aur uske kuch pages. Basket kabhi nahi.
- **Wikipedia padhta hai:** jo us din desh padh raha hai.
- Din 3 se **aapki sites** par jaata hai, logged out.
- **Aapke social accounts use karta hai**, agar aapne koi on kiya ho (4.4).
- **Apne persona ke shauk follow karta hai**, agar persona ho (4.6): uski searches, YouTube searches aur sites.

Subah zyada tar regular sites; shaam ko ya chhutti ke din zyada video aur zyada shops.

**Pop-ups.** Jab koi pop-up page ko dhak de (newsletter sign-up, koi offer, "before you go" box), warm-up use waise
band karta hai jaise insaan karta hai: ek pal use dekhta hai, phir uska close button dabata hai, warna Escape dabata
hai. Ek page par zyada se zyada kuch hi baar try karta hai. Cookie banners, bot checks aur ads ko is tarah kabhi
nahi chhoota. Flows mein **Browse like a person** aur **Warm up a social account** bhi pop-ups isi tarah band karte
hain.

**Ye kabhi nahi karta:** CAPTCHA ya bot check solve karna (woh site chhod deta hai), ads ya sponsored results
click karna, log in, sign up, form bharna, kharidna, post ya download karna, ya adult aur gambling pages kholna.
Jo social accounts aap on karte ho woh sirf waise hi use hote hain jaise aapne unhe signed in chhoda, aur sirf
dekhne ke liye (4.4).

### 4.3 Dekhte raho

Profile ke Warm-up tab par:

![Warm-up tab](images/13-profile-warmup.png)

1. **Kahan tak pahuncha.** Build ka din aur kitne sessions ho gaye, aur agla session kab hai (unke aur aapke time
   mein). Build ke baad title *Keeping it up* ho jaata hai.
2. **Run Next Now.** Agla session abhi shuru.
3. **Pause** plan (baad mein resume karo), 4. **Stop**.
5. **Upkeep.** Off karo to warm-up build ke saath khatam; on karo (build khatam hone ke baad bhi) to jahan hai
   wahin se aage chalta hai.
6. **What it has built.** Woh paanch cheezein jo profile ko "warmed" kehlane se pehle chahiye, har ek ke saath
   kitna hai aur kitna chahiye:

   | Kya chahiye | Kitna |
   |---|---|
   | Kitne din browse kiya | 4 |
   | Pehli visit ko kitne din hue | 5 |
   | Sites | 12 |
   | Return visits (aisi site par jahan pehle kisi session mein gaya tha) | 4 |
   | Searches jinka search engine ne jawab diya | 1 |

   Unke neeche: kitne videos dekhe, kitni sites ne cookies rakhi, kitne bot check mile, kitni baar mana kiya gaya,
   aur kis tarah ki cookies hain (search, video, advertising, social, shopping). Paanchon poore hone par profile
   ko **Warmed** tag milta hai; tab tak ek note batata hai ki kya baaki hai. Sirf din khatam hone se kuch nahi
   milta.
7. **Who it is.** Kahan rehta hai, kya padhta aur follow karta hai, uska search engine, uski regular sites aur
   shops, aur uski aadatein.
8. **Schedule.** Pichhle kuch sessions aur agle: din, profile ke zone mein time, length, aur Done, Planned ya
   Skipped (wajah ke saath). **Show all** se saare sessions dikhte hain.

Is tab par do aur rows:

- **Keeps going on a new IP** (ya **Pauses on a new IP**), **Upkeep** ke neeche, **Turn Off** / **Turn On** ke saath.
  Yeh kya karta hai woh 4.5 mein hai.
- **Social accounts**, *What it has built* ke neeche: warm-up jo bhi account use karta hai uska haal (4.4).

Schedule ke neeche **Activity** mein dikhta hai ki kya kiya, sabse naya pehle: searches, visits, kholi gayi
links, videos, band kiye pop-ups, use kiye social accounts, IP badlav, aur har bot check jise chhod kar chala gaya.
Har din uski date ke heading se shuru hota hai; rows mein sirf time dikhta hai (din bhi dekhna ho to time par mouse le
jao). Problems orange mein dikhti hain: *Refused by site*, *Skipped a bot check*, *IP changed*, *Signed out*,
*Identity check*, *Account disabled*, *Problem*.

Kaam ki baatein:

- Sessions ke liye Masq khula hona chahiye. Jo session teen ghante se zyada late ho woh skip hota hai, ajeeb time
  par nahi chalta.
- Jab aapne profile khol rakha ho, ya koi flow use kar raha ho, uska session rukta hai.
- **Agar problem IP mein hai to Masq bata deta hai.** Jab sites proxy ke IP ko baar baar mana karein ya uske aage
  bot check lagayein, ya koi search engine use na maane, to *What it has built* mein warning aati hai. Warm-up
  kharab IP ko theek nahi kar sakta: doosra proxy try karo.
- Proxy ka exit IP usi country ki kisi doosri IP par badle to warm-up uske saath chalta rehta hai (rotating aur
  mobile proxies aisa karte hain). Doosri country mein, ya aisi IP par jiski country pata na chale, jaane par woh
  pause hota hai aur wajah batata hai (4.5). Jo profile Gmail account warm up karta hai woh kisi bhi nayi IP par
  pause hota hai. Lagataar teen sessions na chal payein (jaise proxy expire ho gaya) to bhi wajah ke saath pause ho
  jaata hai.
- Build khatam ho jaye aur profile warmed na ho to dikhta hai ki kya kam hai. Wahin se aage chalane ke liye
  **Upkeep** on karo.
- Warm-up SOCKS4 proxy ke saath nahi chalta; SOCKS5 ya HTTP use karo.

Sidebar ki **Warming up** list mein plan wale saare profiles dikhte hain.

### 4.4 Social accounts aur Gmail

Warm-up profile ke apne social accounts bhi use kar sakta hai, taaki naya account roz thoda use ho, jaise naya member
use karta hai. Yeh sirf dekhta hai. Aapke liye kabhi sign in nahi karta.

**Set up karna**

1. Profile launch karo aur har account mein khud sign in karo. Profile band karo.
2. **Social accounts** mein woh accounts on karke warm-up shuru karo.

   Warm-up pehle se chal raha hai? Profile ke **Warm-up** tab par, **Social accounts** ke neeche, **Add Social
   Accounts** (ya **Change**) dabao, accounts on ya off karo, aur **Save** dabao. Badlav agle session se ginta hai.

**Ek visit kya karti hai:** har session ek se teen accounts par kuch minute bitaata hai, din badhne ke saath zyada. Site
ka home feed kholta hai, scroll karke padhta hai, jo videos chalte hain woh dekhta hai, kabhi kabhi koi post kholkar
wapas aata hai, aur kabhi site ki apni search se search karta hai.

**Ek visit kabhi nahi karti:** like, react, follow, subscribe, join, comment, reply, share, repost, save, vote, post,
ya message ya friend ya connection request bhejna. Messages, settings, stories ya ads kabhi nahi kholta, aur kabhi
type nahi karta. Sign-in page ya identity check ("confirm it's you") par visit khatam hoti hai, aur tab yahi batata
hai. Bot check ko chhod deta hai, jaise warm-up mein har jagah.

**Gmail.** Visit inbox kholti hai, use neeche tak dekhti hai, ek-do mail kholti hai (pehle unread), padhti hai aur
inbox par wapas jaati hai. Kabhi mail send, reply, forward, delete, archive, star ya label nahi karti, aur mail ke
andar ka link, attachment ya picture kabhi nahi kholti. Gmail ke rules baaki accounts se sakht hain:

- **Koi bhi nayi IP warm-up pause karti hai**, chahe usi country ki ho (Wi-Fi badalne se aisa hota hai). Row par
  **Pauses on a new IP** likha hota hai aur woh off nahi hota. Gmail kholne se theek pehle bhi IP check hoti hai: agar
  session ke dauran badli ho, to Gmail nahi khulta aur session khatam ho jaata hai.
- **Ek saath zyada se zyada 2.** Gmail warm up karne wale 2 se zyada profiles ek hi time session mein nahi hote. Baaki
  aage khisak jaate hain (schedule wajah batata hai) aur thodi der baad dobara try hote hain.
- **Check ke baad Held.** Jab Google account confirm karne ko kahe, ya use disabled dikhaye, to Masq us profile mein
  Gmail kholna band kar deta hai. Baaki warm-up chalta rehta hai.

Naye Gmail accounts ke liye din-ba-din kitna aur salah [GMAIL_ACCOUNTS.hinglish.md](GMAIL_ACCOUNTS.hinglish.md) mein
hai.

**Dekhte raho:** Warm-up tab ka **Social accounts** panel har account dikhata hai:

| Yeh likha ho | Kya karein |
|---|---|
| *Not visited yet* | Kuch nahi. |
| *3 visits, 12 min* (jaise) | Kuch nahi: sab theek hai. |
| *Signed out: sign in to it in this profile* | Profile launch karo aur sign in karo. Agla session dobara try karta hai. |
| *Wants you to confirm the account* | Profile launch karo aur khud confirm karo. Agla session dobara try karta hai. |
| *Google wants you to confirm it. Do that in this profile, then Try Again* | Gmail held hai. Profile launch karo, Google jo maange woh karo, profile band karo, phir **Try Again** dabao. |
| *Google shows it disabled. Appeal from this profile only, then Try Again* | Gmail held hai. Appeal sirf isi profile se karo. Google account wapas de de uske baad **Try Again** dabao. |
| *Trying again at the next session* | Aapne **Try Again** dabaya: agle session se Gmail phir khulta hai. |

### 4.5 Jab exit IP badle

Rotating aur mobile proxies thodi thodi der mein nayi IP dete hain. Warm-up tab ki row **Keeps going on a new IP** tay
karti hai ki kya hoga. Har naye warm-up mein yeh on hoti hai.

- **On** (**Keeps going on a new IP**): profile ki apni country ki nayi IP le li jaati hai, aur session chalta hai.
  Activity mein *New IP* dikhta hai.
- **Off** (**Pauses on a new IP**): koi bhi nayi IP warm-up pause karti hai.
- **Gmail:** Gmail on ho to koi bhi nayi IP use pause karti hai, setting jo bhi ho (4.4).

Setting jo bhi ho, nayi IP doosri country mein ho, ya aisi country mein jo pata na chale, to warm-up pause hota hai.
Profile ki sites, language aur ghadi uski apni country ki hain. Activity mein *IP changed* dikhta hai, aur tab batata
hai ki kya hua aur kya karna hai:

- **Same country, ya country pata nahi:** nayi IP ke saath aage chalne ke liye **Resume** dabao. Agar IP badalni
  nahi chahiye thi, to pehle proxy theek karo.
- **Doosri country:** profile ko uski apni country ka proxy do, phir **Resume** dabao. Ya warm-up **Stop** karo aur
  **New Warm-up** se naya shuru karo: tab profile nayi country ka rehne wala ban jaata hai.
- **Gmail:** agar naya network ab profile ka usual network hai, to **Resume** dabao. Nahi to pehle usual network par
  wapas jao.

### 4.6 Persona (AI se custom warm-up)

Persona ke bina warm-up profile apni country ka ek aam rehne wala hota hai: local news, mausam, local chart. **Persona**
batata hai ki us insaan ko kis cheez ka shauk hai. Jaise: Austin ka 28 saal ka ladka jo Texas ki jheelon mein machhli
pakadta hai aur F1 dekhta hai. Tab profile lures aur race results bhi search karta hai, fishing videos dekhta hai aur
fishing aur F1 sites padhta hai, roz roz, taaki uski history aur cookies ek fan jaisi lagein.

Persona **ek baar** banta hai aur template ki tarah rakha jaata hai. Jitne chaho utne warm-ups use use kar sakte hain.
Warm-up chalte waqt koi AI nahi chalta.

**Banao**

1. Warm-up sheet mein (ya profile ke **Warm-up** tab par), **Persona** ke neeche **New Persona** dabao.
2. **Who is it?** mein insaan ke baare mein ek do line likho: umar, kahan rehta hai, kis cheez ka shauk hai. Jagah
   zaroor likho taaki searches us jagah ki hon (Texas wala Texas ki jheelein search karta hai, Berlin wala German
   shops).
3. **How much of each session:** **Light** (lagbhag ek tihai), **Balanced** (lagbhag aadha, default) ya **Strong**
   (zyada tar). Baaki aam local browsing hoti hai.
4. **Make with AI** dabao. Masq aapki apni API key (Settings → AI) se Claude ko ek request bhejta hai. Aam taur par
   kuch cents lagte hain aur ek minute se kam. Sirf description jaata hai: koi profile, proxy ya history nahi.
5. Claude ne jo likha woh dekho. Har interest ka naam hai, uska kitna time leta hai (**Some**, **A lot**, **Most**),
   uske **Searches**, **YouTube searches** aur **Sites** (har line mein ek, sites `example.com` jaisi). Kuch bhi
   badlo, interests jodo ya hatao (zyada se zyada 8), ya **Make Again** dabao.
6. **Save** dabao. Masq har site dhoondhta hai. Agar koi naam exist nahi karta (AI kabhi kabhi bana deta hai), woh
   batata hai: **Remove It** / **Remove Them** dabao, ya **Keep**.

API key nahi hai? **Ready-made** dabao, ek desh chuno, phir ek insaan (32 deshon ke 160 aam log, Masq ke
liye Claude se banaye gaye). Yeh sab kuch bhar deta hai, bina API key aur bina request ke. Kuch bhi badlo, phir
**Save**. Ya **Fill In Myself** dabao aur interests khud likho.

**Use karo:** **Start Warm-ups** dabane se pehle **Persona** menu mein use chuno. **Edit** chune hue persona ko
badalta hai. Jo warm-up pehle se chal raha hai, uske tab par **Persona** panel use dikhata hai: kaun hai, uske interests,
aur jo sites chhod di gayin. **Change** (ya **Choose a Persona**) dabao, koi persona ya **None** chuno, phir **Save**.
Agle session se lagta hai.

Har warm-up persona ki apni copy rakhta hai. Baad mein template edit ya delete karne se chalte hue warm-ups nahi
badalte. Chalte warm-up ko naya version dena ho to **Change** mein persona dobara chuno.

**Iske rules**

- Poore warm-up wale hi rules (4.2): kabhi sign in, post, kharidari ya ad click nahi, aur bot checks ko chhod deta hai.
- Iski searches aur sites warm-up ke filter se guzarti hain: persona mein koi adult ya gambling word ya site kabhi use
  nahi hoti.
- Persona ki koi site jo proxy ki IP mana kare, bot check dikhaye ya do baar jawab na de, us warm-up se hata di jaati
  hai. Activity mein *Left out a site* dikhta hai, aur **Persona** panel use dikhata hai.
- Activity mein iski site visits *Visited an interest site* ke naam se dikhti hain.
- Personas **Back Up Everything** mein shaamil hain.

---

## Part 5. Synchronizer

Synchronizer ek browser (**main window**) mein aap jo karte ho woh usi pal doosre profiles ke browsers mein
dohraata hai: clicks, typing, scrolling, tabs aur addresses. Kai profiles mein ek hi manual kaam ke liye use karo.

**Shuru:** profiles tick karo aur **Synchronize** dabao.

![Main window chunna](images/16-sync-sheet.png)

1. **You act here.** Main window: woh profile jise aap khud chalaoge.
2. **Opens, follows.** Baaki band hon to khulte hain aur aapki copy karte hain.
3. Har engine shaamil ho sakta hai, AliasMode Firefox bhi, main window ya follower dono ban sakta hai.
4. **Start Sync.** Har follower window main window ke size ki ho jaati hai. Masq AliasMode Firefox window resize nahi
   kar sakta, isliye Firefox follower apna size rakhta hai: uske clicks phir bhi wahi button ya link dhoondhte hain, aur
   baaki points (mouse chalana, scroll, frame ke andar click) uski window ke hisaab se scale hote hain. Use main window
   wala screen size do to woh bilkul sahi jagah padte hain.

![Sync chal raha hai](images/17-sync-running.png)

1. **Mirroring** bar: kaun lead kar raha hai aur kitne follow.
2. **Follower chips.** Click karke sirf us follower ko pause ya resume karo.
3. **Match Main Window.** Follower bhatak gaye hon to har follower mein main window jaise tabs aur pages khol deta
   hai.
4. **Stop Sync.** Mirroring rokta hai; har browser khula rehta hai.
5. Sab na khul paaye to notice (yahan saari license keys use mein thi).

Saare synced windows ek saath dekhne ke liye list ke upar **Arrange → Grid** use karo (Part 1.3).

Ek hi site par ek hi pal mein ek jaise actions se site profiles ko aapas mein jod sakti hai, isliye sync woh kaam
ke liye use karo jahan isse fark nahi padta.

---

## Part 6. Settings

Settings main window ka ek page hai (sidebar, neeche). Baaki sab ki tarah ye bhi **Save Changes** ka wait karta hai.

### 6.1 Licenses

![Settings, Licenses](images/20-settings-licenses.png)

1. **Tabs:** Licenses, Browsers, AI, Automation API, Backup.
2. **Ek CloakBrowser key.** Har khula CloakBrowser profile ek key leta hai, to 3 keys = ek saath 3 tak.
3. **Uska plan**, ya *Invalid* jab server use mana kar de (tab woh key skip hoti hai).
4. **Kya kar rahi hai**: *In use by Shop A*, *Available* ya *Skipped*. **⊖** key hatata hai.
5. **Paste another key** yahan, ya ek saath kai (ek line mein ek, ya spaces ya commas se alag). Aankh wala button
   likha hua dikhata/chhupata hai. Phir dabao
6. **Add**.
7. **Clearcote keys.** Free key = ek seat, Pro mein plan ka number. Key doosre computer par busy ho to agli use
   hoti hai.
8. **Save Changes.** Nayi key save hone ke baad Masq woh browser download karta hai agar pehle se nahi hai.

AliasMode profiles ko koi key nahi chahiye.

**Mobilerun key** (browser keys ke neeche) Phones (2.7) ke liye hai: cloud.mobilerun.ai se ek key, **Show**
dabane tak chhupi rehti hai. **⊖** use hatata hai.

**Clearcote API key** (Mobilerun key ke neeche) Cloud Browsers ke liye hai: clearcotelabs.com par **Dashboard → API
keys** se ek key. Yeh `cc_live_` se shuru hoti hai. Yeh upar wali Clearcote license keys mein se nahi hai (woh
`cc_lic_` se shuru hoti hain). **Show** dabane tak chhupi rehti hai; **⊖** use hatata hai.

### 6.2 Browsers

![Settings, Browsers](images/21-settings-browsers.png)

1. **Ready**: ye engine installed hai (version ke saath).
2. **Download**: agli start ka wait kiye bina abhi lo.
3. CloakBrowser ka **Release channel**: *Stable*, ya pehle naye builds ke liye *Preview*.
4. **Python interpreter.** Sirf un development builds ke liye jo bundled runner ke bina chalte hain.
5. **Delete the cache when a profile closes** (shuru mein off). Jab bhi kisi profile ka browser band hota hai, aap
   band karo, koi flow ya warm-up kare, ya woh khud ruk jaaye, Masq uska cache delete kar deta hai: pictures, scripts
   aur doosri files ki copies jo pages ko jaldi kholti hain, bilkul **Clear…** → cached images and files jaisa.
   Cookies, sign-ins, history, passwords, khule tabs aur extensions rehte hain. Agli baar sites thoda dheere load
   hoti hain, jaise pehli visit par. On karne ke liye **Save Changes** dabao.
   - Agar Masq profiles khule rehte hue band hua (ya Mac shut down hua), to bacha hua cache agli baar Masq start
     hone par delete hota hai.
   - Jis profile ka cache delete ho raha ho, use kholo to woh ek pal ruk kar khulta hai.
   - Band profile ki cookies padhne ya Google sign-in check karne wale chhote hidden browsers ko band hona nahi gina
     jaata.

Jo browser koi profile use nahi karta, use **Clean Up** page (Part 15) par delete kar sakte ho. Uske baad Masq har
start par use download nahi karta, jab tak koi profile use phir se use na kare; yahan **Download** se AliasMode wala
turant wapas aa jaata hai.

### 6.3 Automation API

Apne scripts se profiles start/stop karo aur flows chalao, phir browsers ko Playwright ya Puppeteer se chalao.

![Settings, Automation API](images/22-settings-api.png)

1. **Turn on the local API.** Sirf `127.0.0.1` (isi computer) par sunta hai. On hone ke dauran start hue profiles
   CDP endpoint dete hain.
2. **Port.** Default 35100.
3. **Access token.** Har request ko `Authorization: Bearer <token>` chahiye. Copy button se copy karo; gol arrow
   naya token banata hai (purane scripts phir kaam nahi karenge).
4. **Example** commands.

| Request | Kya karta hai |
|---|---|
| `GET /v1/profiles` | Profiles ki list. |
| `GET /v1/profiles/{id}` | Ek profile, uski saari settings ke saath. |
| `POST /v1/profiles` | Naya profile. Body: `GET` wale naamon se koi bhi settings (`name`, `proxy`, `engine`, `group_id`, `tags`, `notes`, `timezone`, …); baaki default, naye random seed ke saath. Jawab `201` aur profile. Anjaan naam `400` se mana. |
| `PATCH /v1/profiles/{id}` | Sirf body wali settings badalta hai. Khula browser inhe agle launch se use karta hai. |
| `DELETE /v1/profiles/{id}` | Khula ho to band karke delete karta hai; browser data Trash mein jaata hai. |
| `POST /v1/profiles/{id}/start` | Launch karta hai; jawab mein `cdp_ws` (AliasMode Firefox ka CDP endpoint nahi hota; usme Masq flows chalao). |
| `POST /v1/profiles/{id}/stop` | Band karta hai. |
| `POST /v1/profiles/{id}/check` | Profile ki hidden throwaway copy mein Check Profile chalata hai aur leak/IP/DNS report deta hai. |
| `GET /v1/proxies` | Proxy pool ki list, last check aur `used_by` profiles ke saath. |
| `GET /v1/flows` | Flows ki list. |
| `POST /v1/flows/{id}/run` | Saved flow chalata hai. Body: `{"profile_ids": [...], "vars": {...}, "rows": {"<profile id>": {...}}, "concurrency": 2, "keep_open": false}`. Jawab `{"run_id": "..."}`. |
| `GET /v1/runs/{id}` | Run ki halat, har profile ki, outputs ke saath. |
| `POST /v1/runs/{id}/stop` | Run rokta hai. |
| `GET /v1/schedules` | Saved schedules ki list, agla run pehle. |
| `POST /v1/schedules` | `flow_id` ya `plan_id` ke liye naya schedule banata hai (`201`). |
| `GET /v1/schedules/{id}` | Ek saved schedule. |
| `PUT /v1/schedules/{id}` | Saved schedule replace karta hai (`last_run` barkaraar). |
| `PATCH /v1/schedules/{id}` | Sirf body wali schedule settings badalta hai (jaise `{"enabled": false}`). |
| `DELETE /v1/schedules/{id}` | Saved schedule delete karta hai. |
| `GET /v1/warmups` | Warm-up plans aur unke status/progress reports ki list. |
| `GET /v1/warmups/{profile_id}` | Ek profile ka warm-up status aur progress report. |

```sh
TOKEN=...            # Settings → Automation API se
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:35100/v1/profiles
curl -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:35100/v1/profiles/<id>/start
# → {"cdp_ws": "ws://127.0.0.1:…/devtools/browser/…", ...}
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"profile_ids": ["<id>"], "vars": {"limit": 40}}' \
     http://127.0.0.1:35100/v1/flows/<flow id>/run
```

```python
# Start kiye profile ko Playwright se chalana
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(cdp_ws)     # /start se mila cdp_ws
    page = browser.contexts[0].pages[0]
    page.goto("https://example.com")
```

### 6.4 Backup

**Backup** tab poore Masq ko doosre computer par le jaane ke liye hai.

- **Back Up Everything…** ek password-locked file likhta hai jisme is Masq ka sab kuch hota hai: profiles unki
  cookies, sign-ins aur history ke saath, groups, flows aur schedules, run history, proxies, warm-ups, saved logins,
  extensions aur settings. Yeh **New Profile** ke bagal wale arrow mein bhi hai.
- **Restore from Backup…** kuch profiles ka backup (2.6) ya poore Masq ka backup restore karta hai. Backup ka
  Telegram bot band aata hai (token aur linked accounts ke saath), kyunki ek bot do computer nahi padh sakte: purana
  computer use chalana band kar de, tab **Settings → Telegram** mein on karo.

### 6.5 AI

**AI** tab mein AI flow maker (7.16) aur **Ask AI** step (Part 10) set hote hain. Dono **aapki apni API key** se
Claude use karte hain, jab tak aap unke liye koi aur AI na chuno (**Other AIs** aur **Which AI does what**, neeche):
Claude jitna use hota hai, Anthropic aapke account ko bill karta hai.

- **Claude API key.** platform.claude.com par **API Keys** mein key banao aur yahan paste karo (yeh `sk-ant-` se
  shuru hoti hai). **Save** dabane par Masq Claude se poochta hai ki key chalti hai ya nahi (isme koi kharcha nahi):
  expire ya delete hui key, ya aisa model jo key use nahi kar sakti, wahin pakad mein aa jaata hai. Masq ise isi
  computer par rakhta hai aur sirf Anthropic ko bhejta hai. Yeh kabhi log ya run ki
  history mein nahi jaati. **Back Up Everything** wali file baaki settings ke saath ise bhi rakhti hai, us
  password-locked file ke andar.
- **Model.** Claude Opus 5.5 (default) zyada tar flows ke liye theek hai aur mushkil sites par sabse bharosemand.
  Masq ke tests mein Claude Sonnet 5.5 ne roz ke flows (forms, sign-in, lists, scroll par load hone wale pages)
  Opus jitne hi achhe banaye, lagbhag ek tihai daam mein: paise bachane ke liye achha choice. Claude Fable 5.2
  sabse capable hai aur double daam ka. Claude Haiku 5.5 sabse sasta: **Ask AI** steps aur simple flows ke liye
  theek, lekin mushkil flows banate waqt aksar cheezein chhod deta hai.
- **How careful.** Jitna careful, utna zyada sochta hai har kaam se pehle: dheema aur mehenga, par mushkil sites
  par behtar.
- **Spend limit per chat** (US dollars, default 5). Chat is limit par ruk jaati hai aur **Keep Going** dikhati hai.
  Khaali chhodo to koi limit nahi. Chat ka ab tak ka kharcha uske upar dikhta hai.
- **Ask before using a browser** (default on). Kisi profile ka browser kholne ya usme steps try karne se pehle AI
  aapse poochta hai.
- **Other AIs.** **Add an AI** se OpenAI (ChatGPT), Google Gemini, xAI Grok, DeepSeek, Mistral, Groq, OpenRouter,
  Ollama ya LM Studio (dono isi computer par), ya apne address wala **Custom** AI add hota hai. Har ek ki key, model
  (**List** se laayein), spend cap ke liye optional prices, aur **Test**. Isi computer par free AI ke liye (Ollama par
  Qwen3.5 9B, Masq ne test kiya) dekhein [SIGNUPS.hinglish.md](SIGNUPS.hinglish.md#isi-computer-par-ai-ollama).
- **Ollama on this computer** (Ollama AI add karne ke baad dikhta hai). **On** switch Ollama ko turant on ya off karta
  hai (Save ki zaroorat nahi): neeche ki line batati hai kaunsa model loaded hai aur kitni memory le raha hai. Off
  Ollama band karke uski memory khaali karta hai; Ollama wale AIs tab tak jawab nahi dete jab tak on na ho. Homebrew se
  install ho to Off login par start hona bhi band karta hai, aur On use phir chalu karta hai. Ollama khud bhi model ko
  aakhri sawaal ke 5 minute baad memory se hata deta hai.
- **Which AI does what.** **Sign up** (atki screen ka helper), **Ask AI** step aur **Persona packs** ke liye AI.
  **AI flow maker**: Claude, ya koi bhi AI jo OpenAI jaisa bolta hai (Ollama, LM Studio, OpenAI, Gemini…); AI panel
  ek chat ke liye doosra chun sakta hai (7.16). **If it fails, try** backup list hai, jab koi AI key reject kare,
  rate-limit ho, credit khatam ho ya na mile to order mein try hoti hai.

Bagal wale **Sign up** tab mein sign-up settings hain. Dono [SIGNUPS.hinglish.md](SIGNUPS.hinglish.md) mein samjhaye gaye hain.

### 6.5.1 Captcha

**Captcha** tab mein set hota hai ki Masq captcha kaise solve karta hai. Woh sirf wahan solve karta hai jahan aap
kaho: flow mein, ek **Solve captcha** step (Part 10) ya flow ki setting **When a bot check shows: Try to solve it**
(7.8) se; aur jo profiles aap khud kholte ho unme, jab **Solve captchas while I browse** on ho (neeche). Warm-up, Browse like a person, social warm-up aur scrapers kabhi solve nahi karte:
woh pehle jaisa site chhod dete hain ya rukte hain.

**Kya solve hota hai:** reCAPTCHA v2 ("I'm not a robot" wala box, invisible wala bhi) aur Cloudflare Turnstile
(pehle browser mein, phir aapki captcha service se), aur hCaptcha (sirf aapki configured captcha service ke through,
Settings → Captcha). Baaki checks ("Press & Hold", IP ko block karne wala page) par run pehle jaisa aapke liye rukta hai.

**Kaise, is order mein:**
1. **Profile ke apne browser mein, free.** Masq box ko usi insaan jaise mouse se dabata hai jo har step use karta
   hai; achhi haalat wala profile aksar isi se pass ho jaata hai. Agar reCAPTCHA pictures dikhaye, to Masq uske
   **audio challenge** par jaata hai, clip profile ke browser aur proxy se laata hai, use **isi computer par**
   speech-to-text se sunta hai (Whisper, 145 MB ka model, pehli baar zaroorat padne par ek hi baar download hota
   hai aur uske published checksum se match kiya jaata hai), aur shabd insaan ki tarah type karta hai. Turnstile
   aksar khud pass ho jaata hai; na ho to Masq uska box dabata hai. Picture puzzles browser mein solve nahi hote.
2. **Aapki captcha service, har solve ka paisa**, sirf tab jab step 1 kaam na kare. **2Captcha**, **Anti-Captcha**
   ya **CapSolver** chuno aur wahan ke account ki API key paste karo. **Save** key check karta hai (free balance
   check), phir tab mein aapka balance dikhta hai. Service ko page ka address aur captcha ki site key bheji jaati
   hai, aapki cookies, logins ya page kabhi nahi. Jawab page ke form mein jaata hai aur site ka apna captcha
   callback chalaya jaata hai, jaise box tick hua ho.

- **Paid solves per run** (default 10): ek profile ka run (aur browse karte waqt ek khula profile) zyada se zyada
  kitne service solves ka paisa de. `0` se key rakhte hue bhi service band ho jaati hai.
- **Solve on the profile's proxy** (sirf 2Captcha, default off): 2Captcha ke workers profile ki apni proxy se solve
  karte hain, taaki captcha ko profile ki IP dikhe. Tab 2Captcha ko us proxy ka address aur login diya jaata hai.
- Key kabhi log ya run history mein nahi jaati, aur run ko tabhi bheji jaati hai jab uska flow captcha solve kar
  sakta ho (aur aapke khole profile ko tabhi jab *Solve captchas while I browse* on ho). **Back Up Everything** file baaki settings ke saath ise bhi le jaati hai.

**Solve captchas while I browse** (default off). Ise on karne par, har profile jo aap khud kholte ho, usme reCAPTCHA
box ya Cloudflare Turnstile dikhte hi solve ho jaata hai, us browser ke kisi bhi tab mein, chahe aap window use kar
rahe ho ya nahi. Solve flow jaisa hi hota hai: pehle browser mein, phir aapki captcha service agar set ki ho.
- **Galat click.** Agar challenge ke bahar click se reCAPTCHA ka challenge band ho jaye, to Masq box dobara dabata hai
  aur aage badhta hai. Agar solve hua box expire ho jaye (reCAPTCHA lagbhag do minute baad khud untick ho jaata
  hai), to Masq use phir solve karta hai.
- **Jab na ho paaye.** Har fail try ke baad woh thoda zyada rukta hai, aur ek page par 6 tries ke baad ruk kar aapko
  batata hai; woh wala khud solve karo. Agle page par woh phir try karta hai.
- **Kab rukta hai.** Jab us browser mein flow, warm-up, recording, Sync ya pick chal raha ho, tab kuch nahi karta
  (flow ki apni setting hai). Warm-up ya flow ke liye khula profile ise kabhi use nahi karta. Invisible reCAPTCHA ko
  tab tak nahi chhedta jab tak uska challenge na khule.
- **Paid solves** profile khulne se gine jaate hain, **Paid solves per run** tak.
- Har solve par ek notice dikhta hai ("Profile: solved reCAPTCHA on example.com."). On ya off karne ke liye badlo aur
  **Save** dabao: khule profiles turant badlaav le lete hain.
- Captcha dhoondhne ke liye Masq sirf dekhta hai ki tab mein kaunse frames hain; captcha dikhne tak page se kuch nahi
  padhta.

**Kya umeed rakho.** Sabse zyada farak IP se padta hai. Jin IPs ko Google ne flag kiya hai unhe woh audio challenge
nahi deta ("Your computer or network may be sending automated queries"); tab sirf service madad kar sakti hai.
Cloudflare ka poore page wala check ("Just a moment…") sirf browser mein hi pass ho sakta hai: service ka token use
nahi kholta. Ek solve kuch second (box pass ho jaye) se ek do minute (service) tak leta hai.

### 6.6 Telegram

**Telegram** tab se aap phone par Telegram se Masq chala sakte ho: profiles kholna aur band karna, browser mein
kya dikh raha hai uska screenshot lena, profiles badalna ya delete karna, aur flows, schedules aur warm-ups
chalana, badalna ya delete karna. Yeh tab tak kaam karta hai jab tak Masq aapke computer par khula hai. Masq bot
ke messages khud le aata hai, isliye internet se kisi ko aapke computer tak pahunchna nahi padta.

**Ek baar set karo:**

1. Telegram mein **@BotFather** kholo, `/newbot` bhejo, aur bot ka naam aur username chuno. BotFather
   `123456789:AAH…` jaisa token deta hai. Sirf Masq ke liye naya bot banao. Jo bot koi aur program pehle se padh
   raha hai, woh yahan kaam nahi karega.
2. Masq mein **Settings → Telegram**: token paste karo, **Turn on the bot** on karo, aur **Save Changes** dabao.
   Tab mein **Connected as @aapkabot** dikhega.
3. **Link a Telegram Account** dabao. Masq chhe ankon ka code dikhata hai. **Open in Telegram** dabao (ya code
   khud apne bot ko bhejo). Code ek hi baar, 10 minute tak chalta hai; paanch galat code use cancel kar dete hain.
   Bot **Linked** jawab deta hai. Doosra account bhi aise hi link karo. **Remove…** pehle poochta hai, phir account ko
   list se hata deta hai.

Sirf linked accounts bot use kar sakte hain. Koi aur bot dhoondh le to use sirf link karne ka tareeka bataya jaata
hai. Bot sirf private chat mein jawab deta hai, group mein kabhi nahi. Jo aap bhejte ho aur screenshots, Telegram
ke servers se hokar jaate hain.

**Tell me how every run ends** (default on): Telegram se shuru hue runs hamesha usi chat ko batate hain ki kaise
khatam hue. Yeh on ho to schedule wale aur Masq mein shuru kiye runs bhi har linked account ko batate hain. Jo run
bot check par ruk jaaye, woh **Screenshot** button ke saath batata hai. Check computer par solve karo, phir run ki
details mein **Continue** dabao.

**Use karna.** `/menu` bhejo aur buttons dabao. Command bhi type kar sakte ho:

| Command | Kya karta hai |
|---|---|
| `/menu` | Profiles, flows, runs, schedules, warm-ups, har khule browser ke screenshots |
| `/profiles` (ya `/profiles shop`) | Aapke profiles, ek page par 8, khule walon par hara dot; shabd ke saath sirf milne wale |
| `/open Shop 1`, `/close Shop 1` | Naam se profile kholo ya band karo (naam ka hissa kaafi hai agar ek hi mile) |
| `/shot Shop 1`, `/shot all` | Saamne wale tab ka screenshot, title aur address ke saath. Band profile pichhli baar band hote waqt jaisa dikhta tha woh bhejta hai |
| `/new Shop 9` | Masq ki default settings ke saath naya profile. Proxy dena ho to doosri line mein likho |
| `/run Login on Shop 1, Shop 2` | Un profiles mein us flow ka run taiyaar karta hai. Shuru karne ke liye **Run now** dabao |
| `/flows`, `/runs`, `/schedules`, `/warmups` | Woh lists |
| `/cancel` | Bot ne jo value maangi thi use chhod deta hai |
| `/unlink` | Is Telegram account ko unlink karta hai |

Koi aur text aapke profiles aur flows ko naam se dhoondhta hai.

- **Ek profile:** Open ya Close, **Screenshot**, **Run a flow**, **Edit**, **Clone**, **Delete**. **Edit** se naam,
  proxy, notes, tags, start pages, screen size, time zone, language aur group badalte hain, aur human typing, zone
  from IP, open with Masq aur reopen last tabs on/off hote hain. **Other setting** koi bhi setting us naam se leta
  hai jo Automation API (6.3) use karta hai, `name = value` ki tarah, sirf launch arguments aur extension folders nahi:
  woh sirf Masq mein badalte hain. Proxy mein sirf host aur port dikhte hain,
  login kabhi nahi. Khula profile badlaav agli baar khulne par use karta hai. **Delete** pehle poochta hai, aur
  browser data Trash mein jaata hai.
- **Ek flow:** **Run…** (profiles chuno, is run ki values do, phir **Run now** ya **Schedule…**), **Edit** (naam,
  description, values, steps on/off, pace, step fail hone par kya ho), **Schedules**, **Runs**, **Duplicate**,
  **Delete** (pehle poochta hai). Naye steps Masq ke flow editor mein bante hain. Secret values Telegram se na
  dikhti hain na set hoti hain. Chalte hue flow ko badla nahi ja sakta.
- **Schedule…** yeh leta hai: `daily 09:30`, `weekdays 18:00`, `mon,wed,fri 07:15`, `mon-fri 07:15`, `every 90` (minute),
  `every 2 hours` ya `once 2026-12-24 10:00`, aapke computer ke time mein.
- **Ek run:** har profile ki state, uski error aur usne kya lautaya (secret values nahi), **Stop run**, bot check
  par ruke profile ke liye **Continue**, aur **Failure pictures**.
- **Ek warm-up:** **Pause**, **Resume**, **Run a session now**.

Aap kis cheez ke beech mein the (bot ne jo value maangi, jo run taiyaar kar rahe the) bot sirf tab tak yaad rakhta
hai jab tak Masq khula hai. Masq restart hone se pehle ka button bhi kaam karta hai, sirf **Yes, delete it** nahi:
dobara poochho. Masq band hone par bheja message chalaya nahi jaata; bot use dobara bhejne ko kehta hai.

---

## Part 7. Flows: bina code ke automation

Flow steps ki ek list hai. Ise palette se actions chun ke banao, browser mein jo karte ho use **record** karke
banao, ya dono. Phir ek ya kai profiles mein chalao, testing ke liye step by step, schedule par, ya API se. Har
run mein mouse, typing aur scrolling insaan jaise hote hain.

### 7.1 Flows list

![Flows](images/23-flows.png)

1. **Import…**: Masq se export ki gayi file se flows (ya scrapers) jodo. Jo flows ye bulata hai woh bhi saath
   aate hain.
2. **New Flow** (⇧⌘N / Shift+Ctrl+N).
3. **Run**: bina khole chalao (Figure 29).
4. **Open**: editor.
5. **Used as an action**: jab doosra flow ise chalaye (Run flow) to iske kitne inputs aur outputs hain.
6. **More (…)**: Run…, Duplicate, Export…, Delete Flow…. Export secret variables ki values nahi le jaata.

### 7.2 Flow editor

![Flow editor](images/24-flow-editor.png)

1. **Flows**: wapas list par.
2. **Tabs**: **Steps**, **Variables** (7.8), **Data** (har profile ki values, 7.9), **Schedule** (7.10),
   **Runs** (history, 7.11).
3. **Record**: browser mein kaam karo aur steps pao (7.7).
4. **Step Through**: ek profile mein chalao, har step ke baad rukta hai (⇧⌘R / Shift+Ctrl+R).
5. **Run**: profiles chuno aur chalao (⌘R / Ctrl+R).
6. **Run strip**: abhi chal raha run, har profile ki ek chip (Figure 28).
7. **Find an action**: palette filter karne ke liye likho (*click*, *wait*, *loop*…).
8. **Action groups**: Browser, Mouse, Like a person, Keyboard, Wait, Read from page, Variables and data, Files,
   Web requests, Site data, Conditions and loops, Errors and retries, Custom and debug. **Action par click** karo
   to selected step ke baad judta hai, ya jahan chahiye wahan **drag** karo.
9. **Ek step.** Click karke select karo aur right side mein edit karo. Drag karke hilao. Left ka number stop point
   lagata hai (7.6).
10. **Ek block** (Loop, If, Try…): andar ke steps khiske hue (indented). Arrow se fold hota hai.
11. **Branch label** (Else, If it fails…). **×** woh branch hatata hai.
12. **+ Else if** (ya **+ Else**, **+ Case**, **+ Option**): branch jodta hai.
13. **End loop** (End if, End try…): block yahan khatam hota hai.

**Step par right-click** karo: Run from Here, Skip This Step (step rehta hai, grey, chalta nahi; *Turn This Step
On* wapas laata hai), Stop Runs After This Step, Duplicate (⌘D), Remove Block Keep Steps, Delete (⌘⌫).

**Kai steps select** karo Shift-click ya ⌘/Ctrl-click se: ek bar aata hai **Put them in a** Loop / If / Retry /
Try / Group, ya Delete (Figure 28, marks 6 aur 7). ⌘C / ⌘V steps copy-paste (doosre flow mein bhi), ⌘Z / ⇧⌘Z undo
aur redo.

### 7.3 Step set karna

Step select karo; uski settings right side ke **Step** tab mein khulti hain.

![Step ki settings](images/25-step-inspector.png)

1. **Step tab** (**Actions** tab palette hai).
2. **Element kaise dhoondhein.** Ek tareeka (way) chuno: **Text** (dikhne wala text), **Label** (field ka label),
   **Role and name** (*button* + *Sign in*), **Placeholder** (field mein grey hint), **Test ID**
   (`data-testid`), **CSS selector** ya **XPath**.
3. Us way ki **value** (yahan placeholder *Search*).
4. Element ke tools:
   - **Pick in Shop A**: us profile ke khule browser mein element par click karo, Masq ways bhar deta hai.
   - **Test in Shop A**: khule page mein use waise hi dhoondhta hai jaise run karega, wahan scroll karta hai aur
     6 second outline dikhata hai.
   - **Add another way**: backups. Ways order mein try hote hain; jo pehle element dhoondh le woh jeeta.
   - **Add a Picture**: aakhri backup ke roop mein element ki picture (7.12).
   - **It's inside a frame**: iframe ke andar ke elements ke liye.
   - **Use a variable**: element ek variable se aata hai, jaise loop ka har element (`{{ row }}`).
5. **What to call it in the list** (optional): step list ke liye padhne layak naam.
6. **{ }**: field mein variable daalta hai (`{{ name }}`).
7. aur 8. Action ki apni settings (yahan *Clear the field first* aur *No typing mistakes*). Part 10 mein har action
   ki settings hain.
9. **Timing, errors and notes** (neeche).
10. **Run from Here**: isi step se shuru hone wala run.
11. aur 12. **Unsaved changes**, **Save Changes** (⌘S). Flows bhi khud save nahi hote.

### 7.4 Timing, errors and notes (har step mein)

![Timing, errors and notes](images/26-step-timing.png)

1. **Give up after**: poore step ke seconds. Khaali = flow ki setting (Variables tab → How it runs).
2. **If this step fails**: *Do what the flow does*, *Stop the flow*, *Carry on with the next step*, ya *Try
   again* (attempts, tries ke beech seconds, aur wait same rahe, double ho ya random ho).
3. **Pause before** aur 4. **Pause after**: step ke aas paas aaraam, seconds ya range (`1-3`).
5. **Note**: list mein step ke saath dikhta hai.

### 7.5 Conditions (If, Wait for condition, Loop while/until, Retry until)

![Ek condition](images/27-condition.png)

1. **Kya test karna hai**: *A value*, *An element* (exists, doesn't exist, is visible, is hidden, can be used, is
   checked, has text), *The page* (address contains, address matches pattern, page shows text, page doesn't show
   text) ya *Expression* (kuch bhi jo true/false ho, jaise `{{ len(items) > 3 }}`).
2. Values ke liye **comparison**: equals, doesn't equal, is greater than, is at least, is less than, is at most,
   contains, doesn't contain, starts with, ends with, matches pattern, is one of (comma list), is empty, isn't
   empty, is true, is false.
3. **not**: test ulta kar deta hai.
4. **Dono values** (yahan `{{ price }}` aur `{{ limit }}`).
5. **Add a Condition**: kai conditions, *All must be true* ya *Any one is enough* se judi.
6. **Remove Block, Keep Steps**: If hata deta hai par andar ke steps rehte hain.

### 7.6 Flow chalana, dekhna aur debug karna

![Run sheet](images/29-run-sheet.png)

1. Kin **Profiles** mein chalana hai. Har ek flow apne browser mein chalata hai, Data tab ki apni row ke saath.
2. **Select All**.
3. **Khula** profile saamne wale tab mein chalta hai; band wala launch hota hai.
4. **Leave the browser open afterwards** (ek profile ke saath), taaki dekh sako kahan khatam hua. Jo browser pehle
   se khula tha woh hamesha khula rehta hai.

Kai profiles hon to sheet mein **At the same time** bhi hai: ek saath kitne chalein (baaki apni baari ka wait
karte hain). Kam ek saath = computer par halka aur kam ek jaisa dikhta hai.

![Run ko follow karna](images/28-flow-running.png)

1. **Profile chips.** Click karke us profile ko follow karo: steps par uske marks (✓ hua, ✕ fail, spinner abhi),
   neeche ka log aur variables usi ke.
2. **Pause**: abhi wala step khatam hone par rukta hai ("Pausing after this step…"). Phir **Resume**, ya **Step**
   (ek step chalao, phir ruko).
3. **Stop**.
4. **Problem notice**: Masq chalane se pehle flow check karta hai (khaali text, missing element, set hone se pehle
   use hua variable) aur
5. **Show Step**/**Show the step** us step par le jaata hai.
6. aur 7. **Kai steps selected**: Loop, If, Retry, Try ya Group mein daalo, ya delete karo.
8. **Log**: har step ka result aur aapke Log messages, retries ke saath ("wasn't found. Trying again.").
9. **Variables**: abhi unki values. Secret values kabhi nahi dikhti.

**Stop points.** Step ka **number** click karo: woh laal pill ban jaata hai, aur har run us step ke baad khatam
hota hai (scheduled bhi), banate waqt kaam ka. **Remove All** sab hata deta hai.

![Stop point aur jagah par click](images/37-stop-point.png)

1. Notice: *Runs end after step 2*. 2. **Remove All**. 3. Step ka number **stop point** ke roop mein.
4. Element ki jagah **A place in the window** par click.
5. **From the left / From the top** pixels mein, address bar ke neeche page area ke top-left se.
6. Browser mein jagah kaise chunein: **Hover + keys** (wahan pointer rakho aur ⌘ Command aur ⇧ Shift saath dabao;
   page par kuch press nahi hota) ya **Hover + click** (click pakad liya jaata hai, page tak nahi jaata).
7. **Choose in Shop A** us profile ke khule browser mein chunna shuru karta hai.

Debug ke aur tools: **Step Through**, **Run from Here**, **Breakpoint** action (wahan rukta hai), **Pause for me**
action (note ke saath rukta hai), **Log message**, aur **Skip This Step** step ko bina delete kiye band karne ke
liye.

### 7.7 Flow record karna

![Browser mein record](images/30-record-sheet.png)

1. Kis **Profile** mein record karna hai. Har engine record karta hai, AliasMode Firefox bhi, aur har engine mein
   element ya jagah click karke pick ho sakti hai (Firefox mein pick karte waqt pointer ke neeche element highlight
   nahi hota).
2. **Adaptive** (recommended): jo aapka matlab tha woh rakhta hai, site ne is visit ke liye jo banaya woh nahi.
   Addresses se bot-check tokens aur session ids hat jaate hain, buttons apni row se pehchaane jaate hain,
   one-time code aapke liye Pause ban jaata hai, cookie banner ka Accept *Accept the cookie banner* ban jaata hai.
3. **Standard**: jo hua bilkul wahi record karta hai.
4. **Start Recording**. Browser mein kaam ek baar karo; har cheez ek step ban kar selected step ke baad judti hai.

Jo flows aap kai baar ya kai profiles mein chalaoge unke liye **Adaptive** chuno. Jab har page address bilkul waisa
chahiye jaisa browser ne dekha, tab **Standard** chuno. Masq agli recording ke liye aapki choice yaad rakhta hai.

Type kiye passwords **secret variables** ban jaate hain, steps mein kabhi nahi dikhte. Dono recorders ye bhi record
karte hain:

- **Scrolling.** Wheel ya trackpad se scroll karna, ya scroll bar drag karna, ek **Scroll** step ban jaata hai. Ek
  jagah ki saari scrolling ek step hoti hai, poori doori ke liye. Agar aap bilkul bottom ya top tak scroll kiye, to
  step *To the bottom* ya *To the top* hota hai, taaki agli baar page lamba ya chhota ho to bhi wahin pahunche. Jis
  panel ka apna scroll bar ho uske andar scroll karne par woh panel step ke **Over** field mein record hota hai. Neeche
  jaakar wapas wahin aa jaana koi step nahi banta. Scroll karne wali keys (Page Down, Space, arrows) key press ki tarah
  record hoti hain. Jo scrolling page khud karta hai (page ke doosre hisse ka link, kisi field mein cursor aana) woh
  record nahi hoti.
- **Menu kholne ke liye hover.** Jab aap kisi cheez par pointer le jaate ho, menu khulta hai, aur phir us menu mein
  kuch click karte ho, to recorder click se pehle ek **Hover** step jod deta hai. Menu ke andar menu ho to har ek ka
  Hover step banta hai. Baaki idhar-udhar pointer ghumana record nahi hota.
- **Drag and drop.** Card ko doosre column mein le jaana, list mein file ki jagah badalna, ya mouse se kuch bhi
  drag karna ek **Drag** step ban jaata hai: jis element par chhoda us par, ya kuch pixels door agar kisi khaas
  cheez par nahi chhoda.
- **Long press.** Kisi cheez par mouse button 0.6 second ya zyada bina hilaye daba ke rakhna ek **Click and hold**
  step ban jaata hai, utni der ka jitna aapne dabaya (second ke dasve hisse tak), aur right button dabaya to right
  button ke saath. Double click jiska doosra press daba ke rakha, woh **Double click and hold** banta hai. Jaldi ka
  press Click (ya Right click) hi rehta hai, aur hilne wala press Drag. Field, tick box ya dropdown par long press bas
  us kaam ka step banta hai (Type text, Tick, Select).

![Recording](images/31-recording.png)

1. **Pause Recording**: jo steps nahi banna chahiye woh karo, phir **Resume Recording**.
2. **Stop Recording**: steps list mein rehte hain; rakhne ke liye Save karo. Browser band karne se bhi recording
   khatam hoti hai.

### 7.8 Variables aur flow kaise chalta hai

![Variables tab](images/32-variables.png)

1. Variable ka **naam**. Steps ise `{{ name }}` se padhte hain. (Naye naam mein save karne wala step bhi variable
   bana deta hai.)
2. **Type**: Text, Number, True or false, List, Object, ya **Secret** (har jagah chhupa, bina galti type hota hai,
   export mein nahi jaata).
3. **Starting value**.
4. **Per profile**: Data tab par har profile ki apni value. **Input**: jo flow ise chalata hai woh deta hai (Run
   flow → Inputs). **Output**: flow khatam hone par wapas milta hai (Run flow ke Outputs, run ke results aur API
   ko).
5. Ek **Secret** variable.
6. **Add Variable**.
7. Poore flow ka **How it runs**: **Pace** (Careful, Normal, Quick, Distracted: steps ke beech ke pause; input har
   pace par insaan jaisa; Distracted Normal se thoda slow hai, typing mein zyada ruk-ruk ke, zyada galtiyan, aur
   kabhi-kabhi element se aage scroll karke wapas aata hai), **Wait for the page up to** (step apne element ka kitne second wait kare), **When a step fails**
   (Stop the flow ya Carry on), **When a bot check shows** (Pause for me, default; Try to solve it, then pause:
   reCAPTCHA ya Turnstile run rukne se pehle solve hota hai; Try to solve it, never pause: wahi, par check reh jaaye to
   bhi run nahi rukta; Ignore it: run khud na solve karta hai na rukta hai, un flows ke liye jo captcha apne steps mein
   sambhalte hain, jaise address par If aur Retries wala Solve captcha step; **Bot checks from here** step ise beech
   mein badalta hai; 6.5.1 dekho), **Which AI** (Ask AI aur Accounts steps ke liye: As in
   Settings → AI, default; On this computer (local), jo sirf Ollama ya LM Studio use karta hai, kabhi online AI nahi;
   Online (API); ya naam se ek AI. Step apni alag choice rakh sakta hai), **Leave browsers open when it ends** (run ne jo
   browsers khud khole sirf wahi band hote hain), **Look at each new page first** (default on: page load hone ke
   baad pehla click lagbhag 1 se 4 second rukta hai, jaise insaan page padhta hai; zyada text wale page par zyada;
   flow ne page ke liye jo time pehle hi wait kiya woh bhi gina jaata hai).
8. **Shared with every flow**: values jo har flow `{{ globals.name }}` se padhta hai, jaise site ka address.
   **Save Shared Values** se alag save hoti hain.

Flow profile ke saved logins (3.9) bhi `{{ logins["example.com"].password }}` se padhta hai; kuch set nahi karna padta.

### 7.9 Data: har profile ki alag values

![Data tab](images/33-data.png)

1. **Stored values**: flow ne pichhle runs mein is profile mein jo store kiya (Store value action).
2. **Per-profile value** (yahan account email). Har column ek *Per profile* variable hai.
3. **Paste from a Spreadsheet…**: rows paste karo jinka pehla column profile ka naam ho, phir variables order mein.
   Header row chalegi.
4. Kisi aur profile ke liye **Add a row for** (ya *All*).
5. **Save Data**.

### 7.10 Schedules

![Schedule tab](images/34-schedule.png)

1. Har schedule ka **On/off**.
2. **Kab aur kahan**, agle aur pichhle run ke saath.
3. **Edit…** (bin delete karta hai).
4. **Add Schedule…**.

![Naya schedule](images/35-schedule-sheet.png)

1. **Kind**: *On days, at a time*, *Again and again* (har N minute), ya *Once*.
2. **Time** (ya minutes, ya date aur time).
3. **Days**: koi tick nahi = har din.
4. Kin **Profiles** mein.
5. **At the same time**: ek saath kitne.
6. **Spread the start**: har baar run upar wale time ke baad itne minute ke andar kisi random pal par shuru hota hai,
   taaki runs theek ghadi ke kaante par na chalein. `0` = bilkul time par. Neeche wali line window batati hai, jaise
   *between 08:00 and 10:00*. Har baar naya random pal chuna jaata hai.
7. **If Masq was closed then**: *Run it when Masq opens* ya *Skip it*. Time "missed" tab maana jaata hai jab Masq
   us tak 5 minute se zyada late pahunche (Masq band tha, ya computer so raha tha). *Run it* use ek hi baar chalata
   hai, chahe kitni baar miss hua ho.
8. **Save Schedule**.

Masq khula ho tab scheduled runs shuru karta hai. Pichhla run abhi chal raha ho to naya skip hota hai. Skip hua time
schedule ke neeche likha aata hai.

**Saare schedules ek page par.** Sidebar ka **Schedules** page (Automations ke neeche) har flow aur har run plan
(7.17) ke schedules dikhata hai: on/off switch, agla aur pichhla time, **Edit…** aur bin. Uska **New Schedule**
button pehle poochta hai ki schedule kya chalayega: ek flow ya ek run plan.

![Schedules page](images/50-schedules.png)

### 7.11 Runs (history)

![Runs tab](images/36-runs.png)

1. Ek run: kab, kitne profiles, kisne shuru kiya (*you*, *schedule*, *api*).
2. Ek run jisme kuch fail hua.
3. Usme **ek profile ka result**.
4. Us profile ka **Log**. Fail hue step ke waqt ke page ka screenshot bhi rehta hai.

### 7.12 Pictures (image recognition)

Kuch cheezon ka koi kaam ka element nahi hota (canvas, game, remote desktop, image button). Masq unhe unke
**dikhne** se dhoondh sakta hai.

![Element dhoondhne ka ek tareeka: picture](images/38-picture.png)

1. **Its picture on the screen**: kisi bhi element ka backup way. Ye tabhi dekha jaata hai jab element ka naam
   lene wale ways kuch na dhoondh paayein, aur sirf point-and-press wale steps ke liye.
2. **Take Again in Shop A** (khule browser mein element par click karke lo) ya **Choose Another File…**.
3. **Find in Shop A**: kahan match hota hai dikhata hai. Kai jagah ek jaisi dikhein to numbered boxes dikhte hain:
   jo chahiye us par click karo. **Remove Picture**.
4. **Kitna milna chahiye**: *Closely*, *Normal* ya *Loosely*.
5. **If several look alike, use number**: padhne ke order mein kaunsa match lena hai.
6. Picture par click karke chuno ki **press kahan ho**.
7. **If it's not in view**: *Scroll to look for it* (aam choice) ya *Only look at what's showing*.

Pictures wale actions: **Mouse on a picture** (click, double click, right click, hover, move, hold, double hold,
drag), **Wait for picture**, **If picture shows**. Picture window mein na ho to press ya point karne wala step use
scroll karke dhoondhta hai, insaan ki tarah wheel se: lagbhag ek screen ek baar mein, neeche bottom tak, phir jahan se
shuru kiya wahan se upar top tak, step ke time limit tak (limit mein sirf dekhne ka time gina jaata hai, scroll ka
nahi). **Wait for picture** tabhi scroll karta hai jab aap *Scroll to look for it* chuno; picture ke jaane ka wait,
**If picture shows** aur conditions sirf dikh rahi cheez dekhte hain, aur drag jis picture par chhodna hai use kabhi
scroll karke nahi dhoondha jaata (drag wahan se shuru hota hai jahan pehli picture mili).

### 7.13 Blocks: apne reusable steps

![Blocks](images/39-blocks.png)

1. **Block** *Log in*, inputs `user, password` ke saath: naam wale steps, function jaise. Jahan rakhe hain wahan
   nahi chalte.
2. **Return** block khatam karke values wapas deta hai.
3. **End block**.
4. **Wait for picture** aur 5. **If picture shows** (yahan: agar signed-in picture nahi dikh rahi…)
6. **Run block** *Log in*: yahan se block chalata hai, inputs ke saath. Flow mein kahin se bhi, jitni baar chaho.

Jo steps **kai flows** mein chahiye, unka alag flow banao aur **Run flow** action se chalao (uske variables ko
Input aur Output mark karo).

### 7.14 Scraper action aur one-time codes

![Scraper action code nikaal raha hai](images/40-scraper-step.png)

1. *rows* mode mein **Scrape** step: scraper ki har setting (Part 8), rows ek variable (`products`) mein.
2. **What to do**: *Pull out one value into a variable*.
3. **Look in**: page ka saara text (frames bhi, jahan webmail messages dikhata hai), ek element, koi text ya
   variable, ya page address.
4. **Find**: yahan *A code (a one-time password)*, length (`6` ya `4-8`), capitals allowed ya nahi, aur kin
   shabdon ke paas likha hai. Aur finds: poora text, number, email address, web address, phone number, do texts
   ke beech ka text, pattern (regular expression).
5. **Keep looking for up to** N second, har second dobara padhta hai (aur chaho to har N second reload), us email
   ke liye jo thodi der baad aata hai.
6. Phir code field mein **Type `{{ otp }}`**.

### 7.15 Phones par flows

Flow profiles ke saath-saath aapke Mobilerun phones (Part 2.7) par bhi chal sakta hai.

1. Flow editor mein palette ke **Phone** group mein phone steps hain: **Tap**, **Swipe**, **Type on the phone**,
   **Phone button** (Back, Home, Recent apps, Enter…), **Phone app** (install, open, close, clear, uninstall),
   **Open a link on the phone**, **Wait for text on the phone**, **Read the phone** (uska text, saamne wala app,
   clipboard), **Copy to the phone's clipboard**, **Phone screenshot** aur **Ask the phone's AI**. **If the phone
   shows** Conditions and loops mein hai.
2. **Tap** cheez ko uske words se dhoondhta hai: button ka text, uska description ya id, jaise `Log in`. Poora match
   pehle aata hai, capital/small se fark nahi padta. Step uske dikhne ka intezaar karta hai (apni time limit tak),
   isliye pehle wait lagane ki zaroorat kam padti hai. Aap ek jagah par bhi tap kar sakte ho: across aur down, phone
   ki apni units mein (Android par pixels, iPhone par points).
3. Flow **Run** karo. Run sheet mein **Profiles** ke neeche **Phones** ki list hai. Phones, profiles ya dono tick
   karo. Har phone flow apne aap chalata hai.
4. Stopped Android phone run ke liye start hota hai, aur baad mein phir stop hota hai, jab tak **Leave the phone on
   afterwards** on na ho (ek phone ke saath). Jo phone pehle se on tha woh on rehta hai. iPhone ek baar stop ho to
   dobara start nahi hota, isliye stopped iPhone chuna nahi ja sakta.

**Phone par browser steps.** Android phone par normal browser steps (Go to, Click, Type, Read text, Scrape…) phone
ke apne Chrome mein chalte hain. Masq wahan Mobilerun ke through pahunchta hai, jo zaroorat ho to Chrome start karta
hai (lagbhag 20 second lag sakte hain). Asli finger tap sirf phone steps dete hain. Browser steps mouse jaisa press
karte hain, isliye jo sites touch check karti hain wahan **Click** ki jagah **Tap** use karo. iPhone par browser
control nahi hai: browser steps wala flow iPhone par shuru mein hi fail hota hai, isliye iPhones ko sirf phone steps
wale flows do.

**Ask the phone's AI.** Kaam seedhe shabdon mein likho, jaise *Open Instagram, search home cooking and like 3
posts*. Mobilerun ka AI agent phone par woh kaam karta hai, screen ko insaan ki tarah dekh kar. Jawab ek variable
mein save hota hai. **Answer with these fields** (`name, price`) bharo to jawab ek object hota hai jo dots se padhte
ho: `{{ answer.price }}`. AI steps se dheema aur kam exact hai. Mobilerun iske AI credits alag se leta hai, phone ke
minutes ke upar. **Give it up to** (seconds) aur **At most this many steps** time aur kharcha limit karte hain. Run
Stop karne par AI bhi ruk jaata hai.

**Schedules.** Flow ka **Schedule** tab use phones par bhi chala sakta hai: Schedule sheet mein **Profiles** ke
neeche **Phones** ki list hai. Har phone waise hi chalta hai jaise Run se, yaani stopped Android phone start hota hai
aur baad mein phir stop hota hai. Mobilerun par delete hua phone run ka apna hissa ek note ke saath fail karta hai,
baaki run chalta rehta hai. Masq mein phone delete karo to woh har schedule se hat jaata hai; jis schedule mein
chalane ko kuch na bache woh band ho jaata hai.

**Phone par recording.** Phone ke page par **Record** dabao, ya flow ki **Record** sheet mein **A Phone** chuno. Live
screen mein phone use karo: taps, long press, drag, mouse-wheel ya trackpad scroll, computer ke keyboard se typing,
aur screen ke neeche Back, Home aur Recent apps buttons phone steps ban jaate hain. Record hua tap jis cheez par tap
kiya uska text aur uski jagah dono yaad rakhta hai, isliye flow chalne par woh us text par tap karta hai, ya text na
ho to us jagah par. Password field mein typing ek secret variable mein save hoti hai. Jo step nahi ban sakta woh
screen ke saath likha aata hai: phone ke apne on-screen keyboard ke taps (woh jagah par taps hi rehte hain, isliye
computer ke keyboard se type karo), arrows, Esc aur shortcuts, paste, aur do ungli wale gestures. Phone ke page par
**Stop Recording** phir **Save Recorded Steps…** steps ko naye flow ya pehle wale flow mein daalta hai; flow editor
mein woh seedhe flow mein, chune hue step ke baad, jaate hain. Flow chalane se pehle unhe check karo.

Phone ke paas kya nahi hai: Data tab ki row aur saved logins (yeh profiles ke hain). Phone par step fail ho to run
phone ki screen ka screenshot rakhta hai.

### 7.16 AI flow maker

Kaam apne shabdon mein batao aur Claude flow bana deta hai: woh aapke kisi profile mein asli page dekhta hai, steps
likhta hai, unhe try karta hai, kya hua padhta hai aur jo fail hua use theek karta hai, jab tak flow chal na jaaye.
Woh aapka banaya ya record kiya flow badal bhi sakta hai, samjha sakta hai, mazboot bana sakta hai, hisson ko
sub-flows mein alag kar sakta hai, aur pata laga sakta hai ki run kyun fail hua. Yeh aapki API key ke saath Claude use karta hai (6.5),
ya koi aur AI jo aap chuno (neeche step 3).

1. **Chat shuru karo.** Flows list par **New Flow with AI** dabao, ya koi bhi flow kholo aur upar **AI** dabao. Chat
   right side par actions aur step settings ki jagah aa jaati hai; **AI** dobara (ya **✕**) use chhupa deta hai.
2. **Browser.** Woh profile jiske browser mein AI page dekhta hai aur steps try karta hai. *Ask me when needed* par
   AI khud pooch leta hai ya chun leta hai; band profile ko khol bhi sakta hai (pehle aapse poochta hai, jab tak 6.5
   mein yeh band na kiya ho).
3. **AI.** Flow kaunsa AI banayega: **Claude**, ya Settings → AI ka koi aur: is computer wala (jaise Ollama) ya koi
   online AI jo OpenAI jaisa bolta hai. **Which AI does what → AI flow maker** (6.5) usual AI set karta hai; yahan ka
   choice Masq band hone tak rehta hai, aur badalne par nayi chat shuru hoti hai. Sabse achhe flows Claude banata hai.
   Is computer wala model free aur private hai, par bahut dheema hai (chat ka pehla jawaab ek-do minute le sakta hai)
   aur zyada galtiyan karta hai: jo banaya woh padho, aur Save se pehle try karo. Model kam se kam 32k tokens padh
   sake (sirf flow maker ki instructions lagbhag 15,000 hain): dekho [SIGNUPS.hinglish.md](SIGNUPS.hinglish.md#isi-computer-par-ai-ollama).
4. **Jo chahiye bolo**, jaise kisi insaan ko bolte: *shop.example.com kholo, {product} search karo, aur pehle 10
   results ka naam aur price save karo*. Return bhejta hai; Shift-Return nayi line. Khaali chat ke ideas se shuru
   karke unhe badal sakte ho.
5. **Kaam hote dekho.** Har kaam ek line hai: *Looked at the page*, *Checked the flow*, *Tried 3 steps*, tick, cross
   ya jo mila uske saath. Chhoti grey lines batati hain ki woh aage kya karne wala hai. Uske badlaav purple card mein
   dikhte hain (*2 added, 1 changed*); **Show** unpar le jaata hai. Jo steps usne jode ya badle, unpar save karne
   tak list mein chhota wand ka nishaan rehta hai.
6. **Sawaal.** Jab sirf aap tay kar sakte ho (kaunsa account, kya type karna hai, kab kaam poora maana jaaye), woh
   poochta hai. Koi jawab dabao ya apna likho aur **Answer** dabao.
7. **Browser use karne se pehle poochna.** *Allow*, *Allow for This Chat* (is chat mein dobara nahi poochega) ya
   *Don't*. Try saamne wale tab mein, page jaisa hai wahin se, steps chalata hai, aur run history mein nahi rehta.
8. **Try ke beech bot check ya pause:** peeli patti batati hai. Browser mein use sambhalo, phir **Resume** dabao.
9. **Save.** AI ka kuch bhi tab tak save nahi hota jab tak aap **Save Changes** (⌘S) nahi dabate. **Revert** sab
   hata deta hai, sub-flows bhi, aur **Undo** (⌘Z) AI ka aakhri jawab ek baar mein wapas leta hai. Usne jo naye
   sub-flows banaye, woh flow ke saath save hote hain.
10. **Stop** jo kuch woh kar raha hai turant rok deta hai, browser mein chal raha try bhi. **⋯ → New Chat** naye
   sire se shuru karta hai; doosra flow kholne par bhi nayi chat shuru hoti hai.

**Fix with AI.** **Runs** tab par fail hue run ke error ke bagal mein **Fix with AI** hota hai. AI woh run padhta
hai, us profile ka browser khula ho to use dekhta hai, flow theek karta hai aur fix ko test karta hai.

**Woh kya karta hai aur kya nahi.**
- Woh insaan jaise actions (click, typing, scroll) se banata hai aur fixed time ki jagah elements ka intezaar karta
  hai. Passwords saved logins (`{{ logins["site.com"].password }}`) ya secret variables mein rakhta hai, kabhi step
  mein nahi. Aapke steps ki pictures aur secret variables ki values Claude ko kabhi nahi bheji jaatin.
- Jo step wapas nahi ho sakta (khareedna, bhejna, post karna, delete karna) usse pehle woh aapse poochta hai, aur
  flow mein uske pehle **Pause** step daalta hai, jab tak aap mana na karo.
- Jab tak aap na kaho, woh captcha Masq ke rukne par chhod deta hai; kaho to woh **Solve captcha** step daalta hai
  ya flow ki *When a bot check shows* setting badalta hai (6.5.1). Baaki bot checks par hamesha aapke liye rukta hai.
- Claude un kaamon ko mana karta hai jo logon ko dhokha dene, nuksaan pahunchane ya accounts mein ghusne ke liye
  hon (bulk fake sign-ups, fake reviews, spam, accounts par passwords try karna), captcha solve ho ya na ho. Woh ek line mein bata deta hai aur
  jo kar sakta hai woh offer karta hai.
- Kharcha: simple flow aam taur par kuch cents ka hota hai; bahut saare tries aur page pictures wali lambi chat
  zyada ki. Spend limit (6.5) chat ko surprise kharche se pehle rok deti hai.

**claude.ai se flows, bina API key ke.** claude.ai par Claude bhi flows likh sakta hai, aapke claude.ai plan mein.
Woh aapke profiles ke browsers nahi dekh sakta aur kuch test nahi kar sakta, isliye jo likhta hai woh pehla draft
hai. Ek baar set up karo, jaise [docs/claude-ai](claude-ai/README.hinglish.md) mein likha hai: claude.ai project
banao, uske instructions mein [PROJECT_INSTRUCTIONS.md](claude-ai/PROJECT_INSTRUCTIONS.md) paste karo aur
[MASQ_FLOW_REFERENCE.md](claude-ai/MASQ_FLOW_REFERENCE.md) upload karo (har action aur setting, examples ke saath).
Phir:
1. Us project ki chat mein flow maango. Claude JSON ka ek block deta hai.
2. Poora flow (`{"masq": "flows"` se shuru): use `name.masqflow.json` naam se save karo aur Flows list par
   **Import…** use karo (7.1). Sirf kuch steps (`[` se shuru): copy karo, jis step ke baad jaane hain use select
   karo, aur ⌘V dabao.
3. Claude jo variables bataye unhe bharo, element dhoondhne wale har step par **Test** dabao, phir **Run**: Run pehle
   flow check karta hai aur har problem dikhata hai. Theek karne ke liye upar **AI** dabake poocho, ya haath se karo.
`scripts/claude-ai/check.ts` import se pehle JSON check karta hai, un settings samet jo Masq chupchaap chhod deta.
Folder mein paanch demo prompts bhi hain, unke sahi jawaab ke saath, try karne ke liye.

### 7.17 Run Plans: bahut saare profiles rounds mein

Run plan flows ko bahut saare profiles par **stages** mein chalata hai, ek baar mein kuch profiles, aapke chune
wait ke saath. Example: 20 profiles par 3-3 karke log in karo, groups ke beech 5 se 10 minute ruko; sab ho jaaye to
30 minute ruko; phir *Restock check* sirf un profiles par chalao jinka log in kaam kar gaya.

Sidebar mein **Run Plans** kholo (Automations ke neeche).

![Run Plans page](images/48-run-plans.png)

- Har plan mein **Run Now** (chalte waqt **Stop**), **Edit…**, aur **⋯** menu (Add Schedule…, Delete Plan…).
- Har stage ki line uska flow, profiles, groups aur waits batati hai, aur plan chalte waqt: *Waiting*, *Running*,
  *Done*, *Skipped*, *Stopped* ya *Failed*. Neela note batata hai ki abhi kaunsa stage chal raha hai.
- Stages ke neeche plan ke schedules, aur naya jodne ke liye **+ Schedule**.

**New Plan** (ya **Edit…**) plan kholta hai:

![Run plan edit karna](images/49-run-plan-edit.png)

- **Name**.
- Har **stage** ka ek box. Arrows stage ko upar-neeche karte hain; bin use hata deta hai. **Add Stage** sabse neeche.
- **Flow**: ye stage kaunsa flow chalayega.
- **Runs on**:
  - *Profiles I choose*: list mein tick karo. **Jis order mein tick karoge usi order mein chalenge**: pehle wale
    abhi, baaki baad mein.
  - *The same profiles as the stage before*: pichhle stage wale hi profiles.
  - *The ones that passed the stage before*: sirf woh profiles jinka run bina error ke khatam hua.
  - *The ones that failed the stage before*: jaise ek stage jo *fix it* flow chalata hai.
- **At once**: ek saath kitne profiles flow chalayein (1 se 20), aur group kaise shuru ho:
  - *Whole group, then the next*: 2 at once ho to pehle 2 shuru; jab **dono** khatam ho jaayein, plan **Between
    groups** jitna rukta hai, phir agle 2. Neeche ki line batati hai kitne groups bante hain.
  - *Keep that many going*: 2 at once ho to pehle 2 shuru; jab bhi ek khatam ho, agla **Before each next one**
    ke baad shuru hota hai. Yaani hamesha 2 chal rahe hote hain, aur starts phaile rehte hain.
- Wait minutes ki range hai, jaise `5` se `10`: har wait us range ka naya random time. `0` se `0` = koi wait nahi.
- **If one fails**: *Carry on*, ya *End the plan after this stage* (ye stage apne saare profiles par poora hota hai,
  phir aage ke stages nahi chalte).
- **Then wait**: ye stage khatam hone ke baad agla stage shuru hone tak kitna rukna hai (range, minutes mein).
- **Save Plan**. Save kiye bina kuch nahi badalta.

**Kaise chalta hai**

- Har stage uske flow ka ek normal run hai, isliye uski progress, har profile ka log aur failures ke screenshots us
  flow ke **Runs** (7.11) mein milte hain, *by a run plan* likha hua. Flow ki apni settings (variables, data, *Leave
  browsers open*) lagti hain.
- Plan par **Stop** chalta hua stage aur uske baad ke stages rok deta hai. Flow ke Runs mein stage ka run rokne se
  bhi plan ruk jaata hai.
- Jis stage ki profile list khaali nikle (jaise *The ones that failed* jab koi fail hi na hua ho) woh *Skipped* hota
  hai, aur plan aage badhta hai.
- Ek plan ek waqt mein ek hi baar chalta hai. Uska schedule plan chalte waqt aaya time skip karta hai.
- Plan chalte waqt Masq band ho jaaye to plan khatam ho jaata hai (*Cut off when Masq closed*). Woh wahin se dobara
  shuru nahi hota.
- Kisi stage ka flow delete ho gaya ho to stage *A deleted flow* dikhata hai aur jab tak doosra flow na chuno plan
  shuru nahi hoga. Delete hue profiles chhod diye jaate hain; jis stage mein koi na bache woh *Skipped* hota hai.
- **Plan ko schedule karo**: plan par **+ Schedule**, ya Schedules page par **New Schedule**. Isme wahi kinds,
  spread aur *If Masq was closed then* hain jo flow ke schedule mein (7.10); profiles plan se aate hain.
- **Delete Plan…** uske schedules bhi delete karta hai. Uske flows ke purane runs har flow ke Runs mein rehte hain.

### 7.18 Flow ke beech naya fingerprint ya proxy

Palette ke group **Profile and proxy** mein teen steps hain jo us profile ko badalte hain jisme flow chal raha hai:

- **New fingerprint**: naya fingerprint seed, jaise profile settings mein **New Seed** karta hai. Browser ek alag
  device ki tarah dobara khulta hai (screen, fonts, graphics card, mouse chalane ka tareeka). Cookies aur saved data
  wahi rehte hain.
- **Change proxy**: **Proxies** se doosra proxy, aapki list se ek random (sirf jo koi aur profile use nahi karta,
  sirf jo check mein pass hue, sirf ek country ke), aapka likha ya variable se liya address, **usi proxy par nayi IP**
  (uska change-IP link, ya woh Android phone jis par woh chalta hai), ya koi proxy nahi.
- **New Mobilerun proxy**: aapke Mobilerun account (Settings → Licenses) par chuni hui country mein naya
  residential proxy banata hai, use **Proxies** mein jodta hai aur is profile par laga deta hai. Har ek nayi IP hai.
  Mobilerun traffic ka paisa leta hai.

![Change proxy step](images/51-change-proxy.png)

**Open the browser again with it now** (default on): browser band hokar badlaav ke saath dobara khulta hai, aur flow
**agle step se aage chalta hai**, apne saare variables aur loops mein apni jagah ke saath. Off karo to badlaav sirf
save hota hai; agli baar browser khulne par lagta hai.

Dhyaan rakhne wali baatein:

- *Repeat 10 times: Change proxy (random), Go to…, …* jaisa loop har round ko nayi IP deta hai.
- Badlaav profile mein save hota hai, jaise aapne settings mein kiya ho. Random pick kabhi woh proxy nahi leta jo
  profile par abhi hai.
- Naya proxy jawab na de to step purana browser band hone se pehle fail ho jaata hai; profile agle launch ke liye
  naya proxy rakhta hai. Doosra try karne ke liye step ko **Retry** (Part 10) mein rakho.
- **Save … into** naya seed, ya proxy ka naam (ya host aur port, login kabhi nahi) ek variable mein rakhta hai.
- Ye steps is computer ke profiles par flow runs mein kaam karte hain. Phones aur cloud browsers par fail hote hain.
- Step ki apni koi time limit nahi: naya browser ya naya Mobilerun proxy ek-do minute le sakta hai.

---

## Part 8. Scrapers

Scraper websites se data files mein collect karta hai: product lists, prices, articles, poore pages. Har scraper ek
special flow hai, isliye aapke profiles mein (unke proxies ke saath), schedules par, API se chalta hai, aur
doosre flows se bhi chalaya ja sakta hai.

![Scrapers list](images/41-scrapers.png)

1. **New Scraper**. 2. **Import…** (Masq export se). Har row mein addresses, kya collect karta hai aur file
   formats; flows jaise **Run** aur **Open**.

![Scraper ka setup](images/42-scraper-setup.png)

1. **Addresses**, ek line mein ek. `{1-20}` matlab 1 se 20 tak har number, to `example.com/page/{1-20}` = bees
   pages (`{01-10}` zero rakhta hai, `{0-100:10}` das-das karke ginta hai). `#` se shuru lines notes hain.
2. **Also take addresses from a file**: text ya CSV file; usme ka har web address scrape hota hai.
3. **Share the addresses out between profiles**: kai profiles mein chale to har ek apna hissa leta hai.
4. **What to collect**: *Things I pick on the page* ya *Whole pages* (Figure 43).
5. **Each item**: repeat hone wali cheez (product card, search result, table row); har ek ek row banti hai. Har
   page ki ek row chahiye to khaali chhodo. ⌖ button page par pick karta hai.
6. **Fields**: naam aur har item ke andar ka selector, aur
7. **kya lena hai**: Text, Link address, Image address, An attribute, ya HTML. Field kholo (›) clean-up ke liye
   (`$1,299.99` jaise numbers `1299.99` ban jaate hain, kisi bhi desh ke separators), *Keep only*, *Replace*,
   *When empty* (jahan ye khaali ho woh rows skip, ads aur placeholders ke liye) aur *All the elements it finds*.
8. **Find Items**: Masq saamne wale page par repeat hone wali cheezein aur unke andar ke fields dhoondhta hai.
9. **Preview**: ye setup us page se kya collect karega dikhata hai, kahin jaaye bina.
10. **Output Folder**: files kahan jaati hain.
11. **More pages**: *Only the first page*, *Press Next for the next page*, *Press Load more on the same page*, ya
    *Scroll down as more loads*, page limit ke saath.
12. **Each item's own page**: har item ka link kholta hai (naye tab ya usi mein) aur wahan aur fields leta hai.
    Saath mein **Follow links across the site** (links containing / never containing, kitne links gehra).
13. **Pace and limits**: pages ke beech pause (`2-5` = har baar random), fail hote page ke tries (har baar zyada
    wait), har site ka `robots.txt` follow karo (jo pages site scrapers se chhodne ko kehti hai woh skip, aur
    uska crawl delay maana jaata hai), N rows ya pages ke baad ruko, *Before reading, wait for* ek element, ek key
    se repeats hatao, page address aur time jodo, images download karo (profile ke proxy se). Ruk jaane ya fail
    hone se pehle collect hui rows bhi save hoti hain, *partial* mark wali file mein.
14. **Last run**: rows, pages, failures aur likhi gayi files. **Show in Finder/Explorer** folder kholta hai.

**Save** (neeche): formats **CSV, Excel (.xlsx), JSON, JSON Lines, XML, HTML table, Markdown, SQLite**; file-name
pattern; aur file pehle se ho to kya karein: *Make a new file*, *Add the new rows to it* ya *Replace it*.

![Whole pages](images/43-scraper-pages.png)

1. **Whole pages**: har page ek row banta hai, jo aap tick karo uske saath:
2. **Title and description** (title, description, main heading, canonical address, language, author, date, share
   image), readable text,
3. **Text as Markdown** (headings, lists, links, tables aur images rakhta hai), headings, links, images,
4. **Tables** (har ek CSV file mein bhi save), structured data (JSON-LD), aur emails, phones aur social links.

**Scrapers CAPTCHA kabhi solve nahi karte**: bot check aaye to run aapke liye rukta hai, flows jaisa.

---

## Part 9. Lessons, beginner se advanced tak

Har lesson ek flow banata hai. Har ek ke liye naya flow banao (**Flows → New Flow**), use lesson ka naam do (upar
naam par click karke badlo), aur pehle ek AliasMode Chromium profile launch kar lo taaki **Pick** aur **Test** ko
kaam karne ke liye browser mile.

Steps yahan aise likhe hain: **Action ka naam**, phir uski settings *Setting: value*. Element settings batati hain
kaunsa way element dhoondhta hai, jaise *Field: Label = `Email`* (way **Label**, value `Email`). Khiske hue
(indented) steps upar wale block ke andar jaate hain.

| Level | Lessons | Aap kar paoge |
|---|---|---|
| 1. Beginner | 1, 2 | Pages kholna, elements dhoondhna, type, click, text padhna, screenshot, flow record karna |
| 2. Intermediate | 3, 4, 5 | Variables, har profile ka data, secrets, lists, loops, files, aur har mouse/keyboard action |
| 3. Advanced | 6, 7, 8 | Sahi wait karne wale, retry karne wale, errors se sambhalne wale flows; steps reuse, data store, web APIs, schedules aur scripts se chalana, scraping |
| 4. Expert | 9 | Lagbhag har action ko ek lambe, mazboot, multi-profile automation mein jodna |

### Lesson 1 (Level 1). Pehla flow: page kholo, padho, picture lo

**Aap seekhoge:** steps jodna, chalana, log padhna.

1. Palette mein **Go to** click karo. *Address:* `https://example.com`; *Wait until:* The page has loaded.
2. **Get address or title** jodo. *Read:* Title; *Save into variable:* `title`.
3. **Log message** jodo. *Message:* `The page is called {{ title }}`; *As:* Information.
4. **Screenshot** jodo. *Element:* khaali (poora page); *Save as:* `~/Desktop/first.png`.
5. **Save Changes** (⌘S), phir **Run**, apna profile tick karo, *Leave the browser open afterwards* on karo, **Run**.

**Check karo:** steps par hare ticks, log mein *The page is called Example Domain*, picture Desktop par. Baad mein
yahi run **Runs** tab mein dekho.

**Try karo:** address apni kisi site ka karo, dobara chalao. Step 1 aur 2 ke beech **Wait** *Seconds:* `2-5`
jodo: har run alag time rukega.

### Lesson 2 (Level 1). Site par search: elements dhoondhna, type, press, wait, read

**Aap seekhoge:** elements dhoondhna (Pick, Test, ways), typing, keys, waits, recording.

1. **Go to** *Address:* `https://en.wikipedia.org`.
2. **Accept the cookie banner** *Wait for it up to:* `3` (banner na ho to kuch nahi hota).
3. **Type text**. *Field* mein **Pick in &lt;profile&gt;** dabao aur browser mein search box par click karo. Masq
   ways bhar deta hai (jaise *Placeholder = `Search Wikipedia`*). **Test in &lt;profile&gt;** dabao: box par outline
   aati hai. *Text:* `Mount Everest`; *Clear the field first:* on.
4. **Press keys** *Keys:* `Enter`.
5. **Wait for address** *Until the address:* Contains; *Value:* `/wiki/`.
6. **Wait for element** *Element:* CSS selector = `h1`; *Until it:* Is visible.
7. **Read text** *Element:* CSS selector = `h1`; *Save into variable:* `heading`.
8. **Read text** *Element:* CSS selector = `#mw-content-text p:not(.mw-empty-elt)`; *Save into variable:* `intro`.
9. **Log message** `{{ heading }}: {{ slice(intro, 0, 120) }}…`.

**Run** karo. Phir yahi **recorder** se try karo: step 1 select karo, **Record** dabao, *Adaptive* chuno, browser
mein khud search karo, **Stop Recording** dabao. Record hue steps ko apne steps se milao.

**Tips:** lambi CSS ki jagah woh ways lo jo log dekhte hain (Text, Label, Role and name, Placeholder): site
redesign mein bhi bache rehte hain. **Add another way** se doosra way backup ke liye jodo. Click se naya page
khulta ho to Click step par *This opens a new page* on karo.

### Lesson 3 (Level 2). Kai accounts: variables, secrets, har profile ka data

**Aap seekhoge:** variables, Per profile, Secret, Data tab, kai profiles mein chalana, Block aur Run block.

**Variables tab:**

| Name | Type | Per profile | Starting value |
|---|---|---|---|
| `account` | Text | on | |
| `password` | Secret | on | |
| `site` | Text | | `https://portal.example.com` |

**Data tab:** har profile ke liye **Add a row for** karo aur uska account aur password bharo (ya **Paste from a
Spreadsheet…** mein `Shop A, a@example.com, pass1` jaisi rows). **Save Data**.

**Steps:**

1. **Block** *Name:* `Log in`; *Inputs:* `user, pass`
   1. **Go to** *Address:* `{{ site }}/login`; *Wait until:* The page is ready to use
   2. **Type text** *Field:* Label = `Email`; *Text:* `{{ user }}`; *Clear the field first:* on
   3. **Type text** *Field:* Label = `Password`; *Text:* `{{ pass }}` (secret values hamesha exact type hoti hain)
   4. **Click** *Element:* Role and name = `button` `Sign in`; *This opens a new page:* on
   5. **Wait for address** Contains `/dashboard`
   6. **Return** *Outputs:* `ok` = `true`
2. **If** *An element* Role and name = `link` `Sign out` *doesn't exist* (abhi sign in nahi hai) → Then:
   1. **Run block** *Block:* `Log in`; *Inputs:* `user` = `{{ account }}`, `pass` = `{{ password }}`
3. **Log message** `Signed in as {{ account }} in {{ profile.name }}`.

Teen profiles mein *At the same time:* 2 ke saath **Run** karo. Har ek ko uski chip se follow karo. Har profile
apni row use karta hai.

**Block kyun?** Yahi login Lesson 9 mein phir chahiye. Block bulane se steps ki ek hi copy rehti hai. **Recording**
ke dauran type kiya password apne aap Secret variable ban jaata hai.

### Lesson 4 (Level 2). Lists, loops, files aur conditions

**Aap seekhoge:** Read file, Loop (saare modes), If/Else, Switch, Write file, counters, Break/Continue.

Ek file `~/masq/products.csv` banao:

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
   4. **Set variable** `price` = `{{ number(regex_extract("[0-9][0-9.,]*", price_text)) }}` (`₹1,299.00` se
      `1299` banta hai: pattern text mein se figures nikaalta hai, `number` unhe padhta hai)
   5. **If** `{{ price }}` *is less than* `{{ item.limit }}`
      - Then: **Increase or decrease** *Variable:* `cheap`; *Direction:* Up; *By:* `1`
      - Else: **Log message** `{{ item.sku }} costs {{ price }}` *As:* Warning
   6. **Write file** *File:* `~/masq/prices.csv`; *As:* A CSV row; *Content:* `{{ item.sku }},{{ price }},{{ now() }}`; *If the file exists:* Add to the end
   7. **If** `{{ cheap }}` *is at least* `2` → Then: **Break**
4. **Log message** `{{ cheap }} of {{ len(products) }} are under their limit`.

**Loop ke baaki modes:** *A number of times* (*Times:* 5), *For each element on the page* (*Element:* CSS =
`.result`; har ek `item` mein jaata hai aur andar ke steps use **Use a variable** = `{{ item }}` se use karte
hain), *While a condition is true*, *Until a condition is true*, *For a set time* (*Repeat for:* `60` ya `45-90` s).
Kisi bhi loop ke andar `{{ loop.round }}` 1 se ginta hai, `{{ loop.index }}` 0 se, aur `{{ loop.first }}` /
`{{ loop.last }}` pehle aur aakhri round par true hote hain.

Kai Ifs ki jagah **Switch**: **Switch** *Value:* `{{ item.sku[0] }}` → **Case** `A` … **Case** `B` …
**Otherwise** ….

### Lesson 5 (Level 2). Mouse aur keyboard drill: point, press aur type ka har tareeka

**Aap seekhoge:** saare Mouse, Keyboard aur Like a person actions. Form, list aur menu wali koi bhi site lo, ya
flow bana ke steps padho.

1. **Hover** *Element:* Text = `Products`; *Stay for:* `0.5-1.5` (hover menu kholta hai)
2. **Click** *Element:* Text = `Laptops`; *Hold while clicking:* Mac par Command, Windows/Linux par Control (link
   naye tab mein khulta hai); phir **Wait for new tab** *Switch to it:* on
3. **Close tab** *Close:* This tab, phir **Switch tab** *Find the tab by:* Position; *Value:* `1`
4. **Double click** *Element:* CSS = `.product-title` (ek shabd select karta hai)
5. **Right click** *Element:* CSS = `.product-card` (page ka apna menu, agar hai)
6. **Click** *Click:* A place in the window; *From the left:* `120`; *From the top:* `64` (**Choose in
   &lt;profile&gt;** → Hover + keys se chuno)
7. **Click and hold** *Element:* Text = `Hold to confirm`; *Let go:* When the element changes (ya After a set time,
   *Hold for:* `2-4`)
8. **Double click and hold** *On:* A place in the window; x `480`, y `345`; *Hold for:* `1-2`
9. **Drag** *Drag this:* CSS = `.task:first-child`; *Drop it:* On another element; *Onto:* Text = `Done` (ya *A
   distance away*: *Right by* `200`, *Down by* `0`)
10. **Scroll** *Scroll:* Until an element is in view; *Element:* Text = `Reviews`. Baaki modes: By a distance
    (`600`, negative upar jaata hai), To the bottom, To the bottom and on while more loads (*Stop after* `60`),
    For a set time (`10` ya `8-15`), To the top, Until an element appears.
11. **Mouse on a picture** *Picture:* (page se lo); *Do:* Click (ya Double click, Right click, *Stay for* ke saath
    Hover, Move the mouse there, Click and hold, Double click and hold, Drag doosri picture par ya kuch door)
12. **Type text** *Field:* Label = `Quantity`; *Text:* `2`; *Clear the field first:* on; *No typing mistakes:* on
13. **Clear field** *Field:* Label = `Coupon`
14. **Press keys** *Keys:* `Meta+A`, phir **Press keys** *Keys:* `Backspace`; *Times:* `1`; *In this field:*
    Label = `Notes` (Meta Mac par Command hai, baaki jagah Control ban ke jaata hai)
15. **Select option** *Dropdown:* Label = `Country`; *Choose by:* Its text; *Option:* `India` (ya *Its value*
    `IN`, ya *Its position* `3`)
16. **Check or uncheck** *Checkbox or radio:* Label = `Gift wrap`; *Make it:* Checked (Unchecked, The opposite)
17. **Upload file** *Upload button or field:* CSS = `input[type=file]`; *Files:* ek ya zyada chuno
18. **Move the mouse** *For:* `3-6`, **Browse like a person** *Kind of page:* A shop or product page; *For:* `45-90`;
    *Only do:* sab off (woh khud chunta hai), aur **Accept the cookie banner**.

Har pointer move, click, keystroke aur scroll Masq ke human-like input se plan hota hai: insaan ki speed par
mude hue raaste, alag alag key timing aur kabhi kabhi theek ki gayi typo, aur natural flicks mein wheel scrolling.

### Lesson 6 (Level 3). Mazboot flows: sahi wait, retry, sambhalna

**Aap seekhoge:** har Wait action, step timing, error policies, Retry, Try, Fail, Stop, Handle dialog.

**Fixed time nahi, sahi cheez ka wait karo.** Fixed **Wait** sirf insaan jaisa dikhne ke liye hai (`2-5`). Page
ke liye ye use karo:

| Kiska wait… | Kya use karein |
|---|---|
| page load ho / use layak ho / network shaant ho | **Wait for page** (Has loaded, Is ready to use, Is quiet on the network) |
| element dikhe, aaye, chhupe, use layak ho, hilna band kare | **Wait for element** |
| koi text dikhe ya chala jaye | **Wait for text** |
| address badle | **Wait for address** (Contains, Is exactly, Matches a pattern) |
| kuch bhi jo condition mein likh sako | **Wait for condition** (*Check every* `0.5`) |
| ek picture | **Wait for picture** (Shows, Is gone) |
| download | **Wait for download** (download shuru karne wale click ke turant baad; *Save the file's path into* variable) |
| naya tab | **Wait for new tab** (*Switch to it*) |
| page ko milne wala API jawab | **Wait for network response** (*Address contains* `/api/cart`; status aur body save karo) |

**Banao:**

1. **Handle dialog** *When the page shows an alert or question:* Accept it (OK) (is run mein ab se).
2. **Retry** *Attempts:* `4`; *Wait between attempts:* `3`; *Each wait is:* Twice the last; *Also retry until:*
   An element `.order-number` exists
   1. **Click** Role and name = `button` `Place order`
   2. **Wait for network response** *Address contains:* `/api/order`; *Save the status into:* `st`; *Save the
      body into:* `order`
   3. **If** `{{ st }}` *is at least* `500` → Then: **Fail** *Message:* `Server error {{ st }} (try {{ attempt }})`
3. **Try** *Put the error in:* `error`
   - Try: **Read text** `.order-number` → `number`; `Invoice` click karne ke baad **Wait for download** → `pdf`
   - If it fails: **Screenshot** (page) *Save as:* `~/masq/errors/{{ profile.name }}.png`; **Log message**
     `{{ error.message }}` *As:* Error; **Stop flow** *End the run as:* Failure; *Message:* `No order number`
   - Always, at the end: **Log message** `Done with {{ profile.name }}`
4. Try ke step 1 par **Timing, errors and notes** kholo: *Give up after* `20`; *If this step fails:* Try again,
   `2` tries, `5` s apart; *Pause after:* `1-2`; *Note:* `Order number shows within 20 s`.

**Jaanne layak rules:** step ka time limit sirf page ka wait ginta hai, uski apni typing ya scrolling nahi. Flow
ki *When a step fails: Carry on* setting Retry ke andar ya error pakadne wale Try ke andar kabhi nahi lagti. Bot
check ya CAPTCHA aaye to run rukta hai aur aapko batata hai, jab tak flow use solve na kare (Solve captcha step, ya
*When a bot check shows: Try to solve it*; 6.5.1).

### Lesson 7 (Level 3). Reuse aur data: sub-flows, blocks, stored values, web requests, site data, JavaScript

**Aap seekhoge:** Run flow aur Return, inputs aur outputs, Store/Recall, globals, random values, lists, HTTP,
cookies, local storage, Run JavaScript.

**Ek sub-flow.** *Get emailed code* naam ka flow banao, variables `inbox` (Text, **Input**) aur `code` (Text,
**Output**):

1. **New tab** *Address:* `{{ inbox }}`
2. **Scraper** *What to do:* Pull out one value into a variable; *Look in:* All the text on the page; *Find:* A
   code (a one-time password); *Code length:* `6`; *Written near the words:* `code, verification`; *If there are
   several:* Take the first; *Keep looking for up to:* `120`; *While looking, reload the page every:* `15`; *Save
   into variable:* `code`; *If it isn't found:* The step fails
3. **Close tab** *Close:* This tab, phir **Switch tab** *Find the tab by:* The newest tab
4. **Return** *Outputs:* `code` = `{{ code }}`

Kisi bhi flow se use karo: **Run flow** *Flow:* Get emailed code; *Inputs:* `inbox` = `https://mail.example.com`;
*Outputs:* `code`. Phir code field mein **Type text** `{{ code }}`.

**Runs ke beech yaad rakhna:** **Recall value** *Name:* `last_page`; *Save into variable:* `page`; *If nothing is
stored yet:* `1` … baad mein **Store value** *Name:* `last_page`; *Value:* `{{ page + 1 }}`. Stored values har
profile ki alag hoti hain aur Data tab par dikhti hain.

**Har flow ke liye values:** Variables → *Shared with every flow* mein `site` = `https://shop.example.com` jodo aur
kahin bhi `{{ globals.site }}` se padho.

**Random aur lists:**

- **Random number** *Pick:* A number in a range; *From* `1`; *To* `3`; *Decimal places* `0` → `qty`
- **Random text** *Length:* `12`; *Use:* Small letters, Capital letters, Numbers, Special characters → `password`
- **Create list** `colors` lines `red`, `green`, `blue` ke saath; **Add to list** `colors` `black`; **Remove from
  list** `colors` *Remove:* Items equal to `green`; padho `{{ colors[0] }}`, `{{ colors[-1] }}`,
  `{{ len(colors) }}`, `{{ random_choice(colors) }}` se.

**Web API se baat:** **HTTP request** *Method:* POST; *Address:* `https://hooks.example.com/report`; *Headers:*
`Content-Type` = `application/json`; *Body:* `{"profile": "{{ profile.name }}", "count": {{ cheap }}}`; *Send
through:* Your own connection (ya *This profile's proxy*); *Save the status into:* `st`; *Save the response into:*
`reply`. JSON jawab ek object hai: `{{ reply.id }}`.

**Site data:** **Get cookies** (*Only the cookie named* `session`) → `cookies`; **Set cookie** `lang` = `en`;
**Delete cookies** (khaali naam = is site ki saari); **Get local storage** `cart` → `cart`; **Set local storage**
`tour_done` = `1`.

**Jab kuch aur fit na ho to JavaScript:** **Run JavaScript** *Code:* `return [...document.querySelectorAll('.price')].map(e => e.textContent)`;
*Save the result into:* `prices`. *Values to pass in* ke saath: `min` = `{{ limit }}`, `args.min` se padho. Ye page
ke apne scripts se alag chalta hai, isliye page ise dekh nahi sakta.

### Lesson 8 (Level 3). Bina haath lagaye: schedules, API, scrapers, run history

1. Lesson 4 wale flow ka **Schedule**: Schedule tab → **Add Schedule…** → *On days, at a time*, `09:00`, Mon se
   Fri, profiles tick karo, *At the same time:* 2 → **Save Schedule**. Us time Masq khula hona chahiye.
2. **Har N minute:** *Again and again*, *Minutes:* `180`.
3. **Script se:** API on karo (Part 6.3) aur `profile_ids` aur `vars` ke saath `POST /v1/flows/<id>/run` bulao,
   phir har item done hone tak `GET /v1/runs/<run id>` check karo, aur har item ke `outputs` padho.
4. **Ek scraper:** Scrapers → **New Scraper** → addresses `https://books.toscrape.com/catalogue/page-{1-5}.html` →
   *Things I pick on the page* → **Find Items** (product cards aur fields dhoondhta hai) → **Preview** → *Save:*
   CSV aur Excel → **Run**. Phir flow jaisa **Schedule** karo.
5. **Runs** tab mein **history padho**; fail hue profile ka log aur fail hone ke pal ka screenshot dikhta hai.

### Lesson 9 (Level 4). Poora automation: daily supplier sync

Ye aakhri lesson hai. Ek flow **lagbhag har action** use karta hai, unki settings ke saath, jaise ek real daily
kaam ko chahiye: har account mein supplier portal par sign in (maange to email se aaye code ke saath), CSV ke har
product ka stock aur price check, reorder levels theek karna, invoices (download, upload, archive), report likhna,
webhook par summary bhejna, aakhri run kab hua yaad rakhna, aur saaf safai. Ye schedule par ek saath kai profiles
mein chalta hai.

> Portal (`portal.example.com`), webmail (`mail.example.com`) aur webhook sirf examples hain. Structure rakho aur
> apni sites ke addresses aur elements badlo. Badalte waqt ise **Step Through** aur stop points ke saath chalao.

**Shuru karne se pehle**

- Lesson 7 ka flow: *Get emailed code* (input `inbox`, output `code`).
- File `~/masq/skus.csv` columns `sku,supplier,min_stock` ke saath, aur upload ke liye `~/masq/remittance.csv`.
- *Daily supplier sync* ke variables:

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
- Data tab: har profile ki ek row, `account`, `password` aur `inbox` ke saath.

**Steps.** Numbers step list ke numbers hain; khiska hua = "upar wale block ke andar". Settings ke naam wahi hain
jo app mein dikhte hain.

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

**Ye aise kyun bana hai**

| Steps | Idea |
|---|---|
| 1-2 | Comment flow ko samjhata hai; *Skip This Step* se band Breakpoint testing ke liye taiyaar hai. |
| 3-17 | **Prepare:** dialogs apne aap answer hote hain, downloads ek folder mein, aaj pehle hi chal chuka ho to run skip (**Recall value** + **If** + **Stop flow** Success), input file na ho to saaf **Fail** message, CSV list ban jaati hai, aur **Random text/number** report id aur insaan jaisa pause dete hain. |
| 18-31 | **Block** mein login ek hi baar hai. Exact type karta hai, *Keep me signed in* untick karta hai, aur portal code maange tabhi **doosra flow chala ke** webmail se code padhta hai. **Return** `signed_in` wapas deta hai. |
| 32-35 | **Retry** login ko badhte waits ke saath 3 mauke deta hai. **If picture shows** aankh se check karta hai ki avatar hai; nahi hai to **Pause for me** aapse haath se poora karne ko kehta hai (attended runs). |
| 36-42 | **Sometimes**, **Do one of**, **Browse like a person**, **Move the mouse**, **Scroll** aur random **Wait** har run ki rhythm alag banate hain. |
| 43-51 | Session checks **cookies** aur **local storage** padhte-likhte hain, aur **Run JavaScript** woh padhta hai jo koi action nahi karta. |
| 52-83 | Product **Loop**: **Continue** khaali rows chhodta hai, har product ka **Try** matlab ek kharab product poora run nahi rokta (**If it fails** screenshot leta hai, SKU likhta hai, error log karta hai; **Always** thoda rukta hai). Andar: **Wait for network response** page ka apna API jawab padhta hai, waits aur reads price, photo aur field value lete hain, **Switch** status ke hisaab se decide karta hai, *low* case form edit karta hai (clear, expression se type, select, save, **Wait for text**), counters aur har product ki CSV row. Bahut fail ho to **Break** loop se nikalta hai. |
| 84-103 | **Invoices:** **Scroll** (on while more loads) se infinite scroll, **Count**, **Read table**, **Read list**, *for each element* loop jo element ko variable se use karta hai, **Wait for download**, **Right click**, **Upload file**, **Wait for condition**, **Drag**, element badalne tak **Click and hold**, aur **Mouse on a picture**. |
| 104-117 | **Tabs aur navigation:** naye tab mein khulne wala link, **Wait for new tab**, waits, title, **Wait for picture**, tabs band aur switch karna, **New tab**, **Close tab: all others**, phir bache tab mein **Go to**, **Go back**, **Go forward** aur **Reload**. |
| 118-127 | **Report:** ek expression se bana object (`{{ {…} }}` object apna type rakhta hai), **Retry** (random backoff) ke andar **HTTP request** se bheja, **If** aur **Fail** se check, JSON mein save, list saaf, aur **Store value** aaj ka run yaad rakhta hai. |
| 128-137 | **Khatam:** sign out (**Hover** menu kholta hai), **Delete cookies**, sirf *attended* tag wale profiles ke liye pause, phir saaf run par **Close the browser**, warna **Return** outputs aur browser dekhne ke liye khula. |

**Professional ki tarah chalao**

1. Step **31** ka number click karo (stop point), ek profile mein **Step Through**, har step dekho; phir stop point
   section dar section neeche le jao.
2. Pehle poore run se pehle khule browser mein har element **Test** karo; zaroori elements mein doosra way jodo.
3. 2 profiles mein *At the same time:* 2 ke saath chalao, har ek ko chip se follow karo.
4. **Schedule**: *On days, at a time*, `07:30`, Mon-Fri, saare profiles, *At the same time:* 3.
5. Outputs (`checked`, `failed`) **Runs** mein padho, ya API se `GET /v1/runs/<id>`.

**Coverage:** upar ke steps Masq ke 90 browser actions mein se 85 use karte hain; sub-flow *Get emailed code*
(step 27) **Scraper** jodta hai. Bacha hua ek, **Double click and hold**, Lesson 5 mein hai, aur Scraper ka *rows*
mode Part 8 aur Lesson 8 mein. Teen *Profile and proxy* actions 7.18 mein hain, aur 12 phone actions Part 7.15 mein.

---

## Part 10. Action reference

Har action, palette ke order mein, har us setting ke saath jo app dikhata hai. *Kab dikhta hai* ka matlab
setting tabhi aati hai jab koi doosri setting woh value rakhe. *Seconds or a range* wali settings `2` ya `2-5`
leti hain (range mein random time). Har text setting mein `{{ }}` expressions chal sakte hain (Part 11). Har step
mein **Timing, errors and notes** bhi hota hai (Part 7.4). Field ke naam aur options app jaise English mein hi
rakhe hain, taaki screen par wahi dikhe.

### Browser (10)

#### Go to

Current tab mein ek address (URL) kholta hai. Aap chun sakte ho kitna wait kare: page poora load hone tak, page use karne layak hone tak (jaldi), ya bilkul nahi.

**Example:** Go to; Address: `https://shop.example.com/login`; Wait until: The page has loaded

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Address | Text | haan | e.g. `https://example.com` |  |
| Wait until | Ek option |  | **The page has loaded**, The page is ready to use, Don't wait |  |

#### Go back

Tab ki history mein ek page peeche jaata hai, bilkul browser ke Back button jaisa.

**Example:** Go back

Is action mein koi setting nahi hai.

#### Go forward

Tab ki history mein ek page aage jaata hai.

**Example:** Go forward

Is action mein koi setting nahi hai.

#### Reload

Khula hua page reload (refresh) karta hai.

**Example:** Reload

Is action mein koi setting nahi hai.

#### New tab

Naya tab kholta hai aur usi ko current tab bana deta hai. Address doge to woh page khulega, khaali chhodoge to blank tab.

**Example:** New tab; Address: `https://mail.example.com`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Address | Text |  | e.g. `Leave empty for a blank tab` |  |

#### Switch tab

Doosre tab ko current tab banata hai. Tab ko dhoondo: sabse naya tab, position se (1 = pehla), ya title/address ke kisi hisse se.

**Example:** Switch tab; Find the tab by: Address contains; Value: `mail.example.com`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Find the tab by | Ek option |  | **The newest tab**, Position (1 is the first), Title contains, Address contains |  |
| Value | Text | haan |  | Find the tab by = Position (1 is the first) / Title contains / Address contains |

#### Close tab

Current tab band karta hai, ya current ko chhod kar baaki sab tabs. Akela tab band karne par ek naya khaali tab khul jaata hai, taaki browser khula rahe.

**Example:** Close tab; Close: All other tabs

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Close | Ek option |  | **This tab**, All other tabs |  |

#### Close the browser

Is profile ke liye flow yahin khatam karta hai aur browser band kar deta hai, chahe browser run se pehle khula tha ya 'open rakho' bola gaya tha. Iske baad wale steps nahi chalte.

**Example:** Close the browser

Is action mein koi setting nahi hai.

#### Handle dialog

Ab se aane wale alert, confirm aur prompt boxes ka kya karna hai: accept (OK) ya dismiss (Cancel). Agar prompt kuch text maange to 'Answer' mein likh do. Ye step na ho to har dialog dismiss hota hai, sirf page ka "Leave site?" hamesha accept hota hai taaki flow ka apna Go to cancel na ho.

**Example:** Handle dialog; When the page shows an alert or question: Accept it (OK); Answer to type: `yes`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| When the page shows an alert or question | Ek option |  | **Accept it (OK)**, Dismiss it (Cancel) |  |
| Answer to type, if it asks for one | Text |  |  |  |

#### Set download folder

Is run mein page jo files download kare, woh kis folder mein save hon, ye set karta hai.

**Example:** Set download folder; Folder: `~/Downloads/invoices`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Folder | File ya folder | haan |  |  |

### Profile and proxy (3)

Ye steps us profile ko badalte hain jisme flow chal raha hai, phir badlaav ke saath browser dobara kholte hain; flow
agle step se aage chalta hai (7.18). Phones aur cloud browsers par ye fail hote hain.

#### New fingerprint

Is profile ko naya fingerprint seed deta hai (pehle wala kabhi nahi), jaise profile settings mein New Seed. Browser ek alag device ki tarah dobara khulta hai: nayi screen, fonts, graphics card waghera, aur mouse chalane ka naya tareeka. Cookies aur saved data wahi rehte hain.

**Example:** New fingerprint; Open the browser again with it now: on; Save the new seed into: `seed`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Open the browser again with it now | On/off |  | **On** |  |
| Save the new seed into | Variable ka naam |  |  |  |

#### Change proxy

Is profile par doosra proxy lagata hai, Proxies se ya yahan likha hua, aur browser us proxy se dobara kholta hai. Random pick kabhi woh proxy nahi leta jo profile par abhi hai. *A new IP on the same proxy* uska change-IP link use karta hai, ya woh Android phone jis par woh chalta hai (Proxies mein set up kiya hua).

**Example:** Change proxy; Change to: A random proxy from my list; Only ones no other profile uses: on; Only ones in this country: `DE`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Change to | Ek option |  | **A random proxy from my list**, A proxy from my list, This proxy address, A new IP on the same proxy, No proxy |  |
| Proxy | Proxies se ek proxy | haan |  | Change to = A proxy from my list |
| Only ones no other profile uses | On/off |  | **On** | Change to = A random proxy from my list |
| Only ones that passed their last check | On/off |  |  | Change to = A random proxy from my list |
| Only ones in this country | Text |  | jaise `US` | Change to = A random proxy from my list |
| Proxy address | Text | haan | jaise `socks5://user:pass@host:1080` | Change to = This proxy address |
| Open the browser again with it now | On/off |  | **On** |  |
| Save which proxy into | Variable ka naam |  |  |  |

#### New Mobilerun proxy

Aapke Mobilerun account (Settings → Licenses) par us country mein naya residential proxy banata hai, Proxies mein jodta hai, aur is profile par lagata hai. Har ek nayi IP hai. Mobilerun traffic ka paisa leta hai: 1 GB free, phir har GB ka.

**Example:** New Mobilerun proxy; Country: `US`; Use it for this profile: on

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Country | Country (list se chuno ya code likho) | haan | jaise `US` |  |
| Use it for this profile | On/off |  | **On** |  |
| Open the browser again with it now | On/off |  | **On** | Use it for this profile = on |
| Wait for Mobilerun up to | Seconds ya range (2-5) |  | jaise `120` (300 tak) |  |
| Save which proxy into | Variable ka naam |  |  |  |

### Mouse (9)

#### Click

Kisi element par click karta hai, ya window ki kisi jagah par (page area ke top-left corner se pixels mein). Click karte waqt Shift, Option/Alt, Command ya Control daba sakte ho. Agar click se naya page khulta hai to "This opens a new page" on karo, taaki agla step us page ka wait kare.

**Example:** Click; Click: An element; Element: Role and name = button, `Sign in`; This opens a new page: on

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Click | Ek option |  | **An element**, A place in the window |  |
| Element | Element | haan |  | Click = An element |
| From the left (pixels) | Number | haan |  | Click = A place in the window |
| From the top (pixels) | Number | haan |  | Click = A place in the window |
| Hold while clicking | Kai options |  | Shift, Option, Command, Control |  |
| This opens a new page | On/off |  |  |  |

#### Double click

Element ya window ki kisi jagah par double click karta hai.

**Example:** Double click; Element: Text = `Untitled document`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Double click | Ek option |  | **An element**, A place in the window |  |
| Element | Element | haan |  | Double click = An element |
| From the left (pixels) | Number | haan |  | Double click = A place in the window |
| From the top (pixels) | Number | haan |  | Double click = A place in the window |

#### Right click

Element ya jagah par right click karta hai (page ka apna context menu khulta hai).

**Example:** Right click; Element: CSS selector = `.file-row:first-child`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Right click | Ek option |  | **An element**, A place in the window |  |
| Element | Element | haan |  | Right click = An element |
| From the left (pixels) | Number | haan |  | Right click = A place in the window |
| From the top (pixels) | Number | haan |  | Right click = A place in the window |

#### Click and hold

Element ya jagah par left (ya right) mouse button daba ke rakhta hai: ek tay time tak (2-4 jaisa range doge to random time), ya jab tak dekha ja raha element badal na jaye (text, look, size, jagah, ya gayab ho jaye). Agar pehle bot check aa jaye to run aapke liye ruk jaata hai.

**Example:** Click and hold; Element: Text = `Hold to confirm`; Let go: When the element changes

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Hold | Ek option |  | **An element**, A place in the window |  |
| Element | Element | haan |  | Hold = An element |
| From the left (pixels) | Number | haan |  | Hold = A place in the window |
| From the top (pixels) | Number | haan |  | Hold = A place in the window |
| Button | Ek option |  | **Left**, Right |  |
| Let go | Ek option |  | **After a set time**, When the element changes |  |
| Hold for | Seconds ya range (2-5) |  | e.g. `2` | Let go = After a set time |
| Watch | Element |  |  | Let go = When the element changes |

#### Double click and hold

Ek click, phir doosra press jo daba hi rehta hai (double click jaisa, par doosra press hold). Options Click and hold jaise hi, par button hamesha left.

**Example:** Double click and hold; On: A place in the window; x `480`, y `345`; Hold for: `1-2`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Hold | Ek option |  | **An element**, A place in the window |  |
| Element | Element | haan |  | Hold = An element |
| From the left (pixels) | Number | haan |  | Hold = A place in the window |
| From the top (pixels) | Number | haan |  | Hold = A place in the window |
| Let go | Ek option |  | **After a set time**, When the element changes |  |
| Hold for | Seconds ya range (2-5) |  | e.g. `2` | Let go = After a set time |
| Watch | Element |  |  | Let go = When the element changes |

#### Mouse on a picture

Picture par mouse action karta hai: Masq window mein woh picture dhoondhta hai (page use kahin bhi rakhe; jab tak aap mana na karo, na dikhe to scroll karke dhoondhta hai) aur us par action karta hai. Actions: click, double click, right click, hover, wahan mouse le jaana, click and hold, double click and hold, ya drag (doosri picture par, ya kuch pixels door). Editor mein picture par click karke choose karo ki press kahan ho.

**Example:** Mouse on a picture; Picture: (taken from the page); Do: Drag; Drop it: On another picture; Onto: (second picture)

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Picture | Picture | haan |  |  |
| Do | Ek option |  | **Click**, Double click, Right click, Hover, Move the mouse there, Click and hold, Double click and hold, Drag |  |
| Stay for | Seconds ya range (2-5) |  | e.g. `0.5-1.5` | Do = Hover |
| Button | Ek option |  | **Left**, Right | Do = Click and hold |
| Let go | Ek option |  | **After a set time**, When the element changes | Do = Click and hold / Double click and hold |
| Hold for | Seconds ya range (2-5) |  | e.g. `2` | Let go = After a set time |
| Watch | Element |  |  | Let go = When the element changes |
| Drop it | Ek option |  | **On another picture**, A distance away | Do = Drag |
| Onto | Picture | haan |  | Drop it = On another picture |
| Right by (pixels) | Number |  |  | Drop it = A distance away |
| Down by (pixels) | Number |  |  | Drop it = A distance away |
| If it's not in view | Ek option |  | **Scroll to look for it**, Only look at what's showing |  |
| Scroll over | Element |  |  | If it's not in view = Scroll to look for it |

#### Hover

Pointer ko element par le jaata hai aur kuch der wahin rakhta hai (seconds ya range). Hover se khulne wale menu kholne ke kaam aata hai.

**Example:** Hover; Element: Text = `Account`; Stay for: `0.5-1.5`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Element | Element | haan |  |  |
| Stay for | Seconds ya range (2-5) |  | e.g. `0.5-1.5` |  |

#### Drag

Element ko drag karke doosre element par drop karta hai, ya kuch pixels door (right aur down; negative = left/up).
Yeh browser ke apne drag and drop wale pages (boards, reorder hone wali lists, `draggable` elements) par bhi chalta
hai aur un pages par bhi jo khud mouse follow karte hain (sliders, canvas): mouse poore raste haath ki tarah chalta hai.

**Example:** Drag; Drag this: CSS = `.card#42`; Drop it: On another element; Onto: Text = `Done`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Drag this | Element | haan |  |  |
| Drop it | Ek option |  | **On another element**, A distance away |  |
| Onto | Element | haan |  | Drop it = On another element |
| Right by (pixels) | Number |  |  | Drop it = A distance away |
| Down by (pixels) | Number |  |  | Drop it = A distance away |

#### Scroll

Insaan ki tarah mouse wheel se scroll karta hai. Modes: jab tak element dikhne na lage; kuch pixels; bottom tak (bottom aate hi rukta hai); bottom tak aur jab tak naya content load ho (feeds ke liye, time limit ke saath); tay time tak; top tak; jab tak koi element aa na jaye.

**Example:** Scroll; Scroll: To the bottom, and on while more loads; Stop after: `90`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Scroll | Ek option |  | **Until an element is in view**, By a distance, To the bottom, To the bottom, and on while more loads, For a set time, To the top, Until an element appears |  |
| Element | Element | haan |  | Scroll = Until an element is in view / Until an element appears |
| Pixels (negative scrolls up) | Number | haan |  | Scroll = By a distance |
| Scroll for | Seconds ya range (2-5) | haan | e.g. `10 or 8-15` | Scroll = For a set time |
| Stop after | Seconds ya range (2-5) |  | e.g. `60` | Scroll = To the bottom, and on while more loads |
| Over | Element |  |  | Scroll = By a distance / To the bottom / To the bottom, and on while more loads / For a set time / To the top |

**Over** khaali chhodo to poora page scroll hota hai; apne scroll bar wala panel scroll karna ho to woh panel chuno.

### Like a person (insaan jaisa) (6)

#### Browse like a person

Khule page par ek visitor ki tarah behave karta hai jitni der aap bolo: padhna aur scroll, pointer ghumana, hover, text select, click, right click, same site ke links kholna aur wapas aana, calculator ke number fields use karna, video dekhna. Page ka type chuno taaki uske hisaab se behave kare. Pakke rules (option nahi): kabhi ad click nahi, form submit nahi, sign in/kharidna/post/download nahi, aur site se bahar nahi jaata.

Site ka apna koi button dabwana ho (jaise kisi tool ka "Run browser check", ya "Show more"), to button par jo likha hai woh **Also press** mein likho. Woh scroll karke us button tak jaata hai aur visit ke beech mein ek baar daba deta hai, Click off ho tab bhi. Sirf aapke likhe buttons is tarah dabte hain, ad kabhi nahi. Page par aisa button na mile, ya time pehle khatam ho jaaye, to run log mein likha aata hai.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Browse like a person; Kind of page: An article or blog; For: `45-90`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Kind of page | Ek option |  | **Any page**, An article or blog, A shop or product page, A calculator or tool, A video page, A feed, forum or listing |  |
| For | Seconds ya range (2-5) |  | e.g. `45-90` |  |
| Only do | Kai options |  | Scroll and read, Move the mouse, Hover, Select text, Click, Right-click, Open links, Use number fields, Watch |  |
| Also press | Text |  | e.g. `Run browser check` |  |

#### Warm up a social account

Site ka home feed kholta hai aur use waise use karta hai jaise naya member karta hai: scroll karke padhta hai, videos dekhta hai, kabhi kabhi koi post kholkar wapas aata hai. Pehle profile mein account mein ek baar khud sign in karo: Masq kabhi sign in nahi karta. Pakke rules (option nahi): kabhi like, follow, comment, share, save, post ya message nahi. Koi signed in na ho to step fail hota hai. Identity check par run pause hota hai taaki aap browser mein account confirm karo, phir resume. Gmail inbox padhta hai (4.4).

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Warm up a social account; Site: Reddit; For: `180-300`; Only do: Scroll the feed, Open posts

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Site | Ek option |  | Facebook, **Instagram**, X (Twitter), TikTok, YouTube, LinkedIn, Reddit, Pinterest, Threads, Gmail (reads the inbox) |  |
| For | Seconds ya range (2-5) |  | e.g. `180-300` |  |
| Only do | Kai options |  | Scroll the feed, Watch videos, Open posts, Hover, Move the mouse, Search |  |
| Search for | Text |  | e.g. `running shoes, or {{ topic }}` |  |

**Only do** mein sab off chhodo to site ke hisaab se jo theek ho woh karta hai.

#### Move the mouse

Pointer page par bina kisi target ke ghoomta hai: chhote drift, kabhi lamba move, beech mein ruk ruk ke.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Move the mouse; For: `3-6`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| For | Seconds ya range (2-5) |  | e.g. `3-6` |  |

#### Accept the cookie banner

Agar page par cookie/consent banner hai to Accept dabata hai. Banner na ho to bhi theek hai, flow aage chalta hai.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Accept the cookie banner; Wait for it up to: `3`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Wait for it up to | Seconds ya range (2-5) |  | e.g. `3` |  |

#### Solve captcha

Page par reCAPTCHA v2 ya Cloudflare Turnstile ko is profile ke apne browser mein solve karta hai: pehle browser mein
free (box insaan ki tarah dabaya jaata hai, reCAPTCHA ka audio challenge isi computer par suna jaata hai), phir aapki
captcha service se agar set hai (Settings → Captcha, 6.5.1). Ise wahan rakho jahan captcha hai, aam taur par form ke
send button se theek pehle. Captcha na ho to bhi theek hai: flow aage chalta hai. Solve na ho sake to step fail hota
hai, taaki **Retry** ya **Try** block sambhal le. Jis flow mein ye step hai woh page khulte hi dikhe captcha par nahi
rukta: step use wahin sambhalta hai jahan aapne rakha.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Solve captcha; Captcha: Whichever shows; Solve it: In the browser first, then my captcha service; Save how it went into: `how`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Captcha | Ek option |  | **Whichever shows**, reCAPTCHA, Cloudflare Turnstile |  |
| Solve it | Ek option |  | **In the browser first, then my captcha service**, Only in the browser (free), Only with my captcha service |  |
| Wait for it up to | Seconds ya range (2-5) |  | e.g. `5` |  |
| Save how it went into | Variable ka naam |  |  |  |

#### Bot checks from here

Is step ke baad ke steps ke liye flow ki **When a bot check shows** setting (7.8) badalta hai. Tab use karo jab flow
captcha apne tareeke se solve karta hai aur aapke liye rukna nahi chahiye: **Ignore it** par run khud kabhi bot check
solve nahi karta aur na rukta hai, aapke apne steps (address par If, Retries wala Solve captcha step) use sambhalte
hain; **Try to solve it, never pause** par page khulte hi reCAPTCHA ya Turnstile solve hota hai, aur check reh jaaye
to bhi run nahi rukta. Iske baad chalaya gaya flow bhi yahi maanta hai, jab tak us flow ki apni setting na ho.

Is step par step ka time limit nahi lagta.

**Example:** Bot checks from here; When a bot check shows: Ignore it

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| When a bot check shows | Ek option |  | **Ignore it**, Try to solve it, never pause, Try to solve it, then pause, Pause for me |  |

### Keyboard (6)

#### Type text

Field mein insaan jaisi speed se text type karta hai, kabhi chhoti galti karke theek bhi karta hai. Pehle se likha hata ke likhna ho to "Clear the field first" on karo; bilkul exact value ke liye "No typing mistakes" (secret values par hamesha on). Text mein variables daal sakte ho, jaise `{{ email }}`.

**Example:** Type text; Field: Label = `Email`; Text: `{{ account }}`; Clear the field first: on

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Field | Element | haan |  |  |
| Text | Text | haan |  |  |
| Clear the field first | On/off |  |  |  |
| No typing mistakes | On/off |  |  |  |

#### Press keys

Keys ya key combos dabata hai, jitni baar bolo; chaho to pehle kisi field mein. Naam: Enter, Tab, Escape, Backspace, ArrowDown, aur combos jaise Meta+A ya Control+Shift+K. Windows/Linux par Meta+key apne aap Control+key ban jaata hai.

**Example:** Press keys; Keys: `Enter`; Times: `1`; In this field: Placeholder = `Search`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Keys | Keys | haan | e.g. `Enter, Tab, Meta+A` |  |
| Times | Number |  | e.g. `1` |  |
| In this field (optional) | Element |  |  |  |

#### Clear field

Text field ko khaali karta hai.

**Example:** Clear field; Field: Label = `Coupon code`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Field | Element | haan |  |  |

#### Select option

Dropdown mein option chunta hai: uske text se, value se, ya position se (1 = pehla).

**Example:** Select option; Dropdown: Label = `Country`; Choose by: Its text; Option: `India`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Dropdown | Element | haan |  |  |
| Choose by | Ek option |  | **Its text**, Its value, Its position (1 is the first) |  |
| Option | Text | haan |  |  |

#### Check or uncheck

Checkbox ya radio ko checked, unchecked, ya ulta (toggle) karta hai.

**Example:** Check or uncheck; Checkbox or radio: Label = `Remember me`; Make it: Checked

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Checkbox or radio | Element | haan |  |  |
| Make it | Ek option |  | **Checked**, Unchecked, The opposite |  |

#### Upload file

Is computer ki files ko upload button ya file field mein daalta hai.

**Example:** Upload file; Upload button or field: CSS = `input[type=file]`; Files: `~/reports/stock.csv`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Upload button or field | Element | haan |  |  |
| Files | Files | haan |  |  |

### Wait (intezaar) (10)

#### Wait

Kuch seconds rukta hai. 2-5 jaisa range doge to us range mein random time rukega, taaki har run ek jaisa na dikhe.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Wait; Seconds: `2-5`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Seconds | Seconds ya range (2-5) | haan | e.g. `2 or 2-5` |  |

#### Wait for element

Tab tak rukta hai jab tak element dikhne lage, page par aa jaye, chhup jaye/gayab ho jaye, use karne layak ho (enabled), ya hilna band kar de.

**Example:** Wait for element; Element: Text = `Added to your cart`; Until it: Is visible

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Element | Element | haan |  |  |
| Until it | Ek option |  | **Is visible**, Exists on the page, Is hidden or gone, Can be used, Stops moving |  |

#### Wait for picture

Tab tak rukta hai jab tak window mein picture dikh na jaye, ya chali na jaye. *Scroll to look for it* chuno to poore page par scroll karke dhoondhta hai (sirf "Shows" ke liye). Step ka time limit wait khatam karta hai.

**Example:** Wait for picture; Picture: (logo); Until it: Shows

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Picture | Picture | haan |  |  |
| Until it | Ek option |  | **Shows**, Is gone |  |
| If it's not in view | Ek option |  | Scroll to look for it, **Only look at what's showing** | Until it = Shows |
| Scroll over | Element |  |  | If it's not in view = Scroll to look for it |

#### Wait for text

Tab tak rukta hai jab tak page par koi text dikhe, ya dikhna band ho.

**Example:** Wait for text; Text: `Order placed`; Until the page: Shows the text

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Text | Text | haan |  |  |
| Until the page | Ek option |  | **Shows the text**, No longer shows the text |  |

#### Wait for address

Tab tak rukta hai jab tak address mein koi text ho, address exactly woh ho, ya pattern (regex) match kare.

**Example:** Wait for address; Until the address: Contains; Value: `/dashboard`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Until the address | Ek option |  | **Contains**, Is exactly, Matches a pattern |  |
| Value | Text | haan |  |  |

#### Wait for page

Tab tak rukta hai jab tak page load ho, use karne layak ho, ya network shaant ho jaye.

**Example:** Wait for page; Until: Is quiet on the network

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Until | Ek option |  | **Has loaded**, Is ready to use, Is quiet on the network |  |

#### Wait for condition

Ek condition baar baar check karta hai (default har 0.5 s) aur true hote hi aage badhta hai.

**Example:** Wait for condition; Condition: An element `.spinner` is hidden; Check every: `1`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Condition | Condition | haan |  |  |
| Check every | Seconds ya range (2-5) |  | e.g. `0.5` |  |

#### Wait for download

Download poora hone ka wait karta hai aur file ka path variable mein save kar sakta hai. Download shuru karne wale step ke turant baad lagao.

**Example:** Wait for download; Save the file's path into: `invoice_file`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Save the file's path into | Variable ka naam |  |  |  |

#### Wait for new tab

Naye tab ke khulne ka wait karta hai (jaise new tab mein khulne wale link ke click ke baad) aur us par switch karta hai, jab tak aap off na karo.

**Example:** Wait for new tab; Switch to it: on

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Switch to it | On/off |  | **On** |  |

#### Wait for network response

Aise network response ka wait karta hai jiske address mein koi text ho, aur uska status aur body save kar sakta hai. Request karne wale step ke turant baad lagao; us step ke shuru hone ke baad ka pehla matching response leta hai.

**Example:** Wait for network response; Address contains: `/api/cart`; Save the status into: `cart_status`; Save the body into: `cart`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Address contains | Text | haan |  |  |
| Save the status into | Variable ka naam |  |  |  |
| Save the body into | Variable ka naam |  |  |  |

### Read from page (page se padhna) (9)

#### Read text

Element ka dikh raha text ek variable mein padhta hai.

**Example:** Read text; Element: CSS = `.price`; Save into variable: `price`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Element | Element | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Read attribute

Element ka koi attribute (href, src, data-id, …) variable mein padhta hai.

**Example:** Read attribute; Element: Text = `Download invoice`; Attribute: `href`; Save into variable: `invoice_url`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Element | Element | haan |  |  |
| Attribute | Text | haan | e.g. `href` |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Read field value

Form field mein jo bhara hai woh variable mein padhta hai.

**Example:** Read field value; Field: Label = `Quantity`; Save into variable: `qty`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Field | Element | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Read list

Jitne elements match karein sab padhta hai, har ek se text, attribute ya HTML leke ek list banata hai.

**Example:** Read list; Elements: CSS = `.result a`; From each, take: An attribute; Attribute: `href`; Save into variable: `links`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Elements (all that match) | Element | haan |  |  |
| From each, take | Ek option |  | **Its text**, An attribute, Its HTML |  |
| Attribute | Text | haan | e.g. `href` | From each, take = An attribute |
| Save into variable | Variable ka naam | haan |  |  |

#### Read table

Repeat hone wali rows (table rows, cards) ko objects ki list mein padhta hai. Har column ka naam, row ke andar ka selector, aur text ya attribute lena hai, ye do.

**Example:** Read table; Rows: CSS = `table#orders tbody tr`; Columns: `id` = `td:nth-child(1)`, `total` = `td.total`; Save into variable: `orders`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Rows (all that match) | Element | haan |  |  |
| Columns | Columns | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Count elements

Jitne elements match karein unhe ginta hai aur number save karta hai.

**Example:** Count elements; Elements: CSS = `.cart-item`; Save into variable: `items_in_cart`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Elements | Element | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Get address or title

Page ka address, title ya poora dikh raha text variable mein padhta hai.

**Example:** Get address or title; Read: Title; Save into variable: `title`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Read | Ek option |  | **Address**, Title, Visible text |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Screenshot

Page ya ek element ki picture leta hai. Chaho to save karne ki jagah chuno aur file ka path variable mein rakho. Naam ke end mein .png ya .jpg na ho to .png jud jaata hai.

**Example:** Screenshot; Element: (empty for the page); Save as: `~/shots/{{ profile.name }}.png`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Element (empty for the page) | Element |  |  |  |
| Save as (optional) | File ya folder |  |  |  |
| Save the file's path into | Variable ka naam |  |  |  |

#### Scraper

Flow ke andar Scraper. Mode 1, Scrape rows: scraper ki har setting (items aur fields, next pages, har item ka page, site ke links, 8 formats mein files), abhi khule page se ya addresses ki list se; rows ek variable mein jaati hain. Mode 2, Pull out one value: page ke text, ek element, variable ya address mein se ek cheez nikaalta hai: poora text, one-time code (OTP), number, email, link, phone, do texts ke beech ka text, ya regex pattern; wait karte hue baar baar dekh sakta hai aur reload bhi kar sakta hai (email se aane wale code ke liye).

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Scraper; What to do: Pull out one value into a variable; Look in: All the text on the page; Find: A code (a one-time password); Code length: `6`; Keep looking for up to: `90`; While looking, reload the page every: `15`; Save into variable: `otp`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| What to do | Ek option |  | **Scrape rows (every scraper setting)**, Pull out one value into a variable |  |
| Start from | Ek option |  | The page open now, **These addresses** | What to do = Scrape rows (every scraper setting) |
| Addresses | Text |  |  | Start from = These addresses |
| Save the rows into variable | Variable ka naam |  | default **scraped** | What to do = Scrape rows (every scraper setting) |
| Look in | Ek option |  | **All the text on the page**, One element, Some text or a variable, The page address | What to do = Pull out one value into a variable |
| Element | Element | haan |  | Look in = One element |
| From it, read | Ek option |  | **Its text**, Its value (a field), An attribute, Its HTML | Look in = One element |
| Attribute | Text | haan | e.g. `href` | From it, read = An attribute |
| Text | Text | haan | e.g. `{{ email_body }}` | Look in = Some text or a variable |
| Find | Ek option |  | **All of it**, A code (a one-time password), A number, An email address, A web address, A phone number, The text between two pieces of text, A pattern (regular expression) | What to do = Pull out one value into a variable |
| Code length | Text |  | e.g. `4-8` | Find = A code (a one-time password) |
| The code can have capital letters too (like A7K2Q9) | On/off |  |  | Find = A code (a one-time password) |
| Written near the words | Text |  | e.g. `code, OTP, verification, PIN…` | Find = A code (a one-time password) |
| After | Text | haan | e.g. `Your code is` | Find = The text between two pieces of text |
| Up to | Text |  | e.g. `The end of the line` | Find = The text between two pieces of text |
| Pattern | Text | haan | e.g. `Order (\d+)` | Find = A pattern (regular expression) |
| If there are several | Ek option |  | **Take the first**, Take the last, Take them all, as a list | What to do = Pull out one value into a variable |
| Keep looking for up to (seconds) | Seconds ya range (2-5) |  | e.g. `0` | What to do = Pull out one value into a variable |
| While looking, reload the page every (seconds) | Seconds ya range (2-5) |  | e.g. `Never` | Look in = All the text on the page / One element |
| Save into variable | Variable ka naam | haan | e.g. `code` | What to do = Pull out one value into a variable |
| If it isn't found | Ek option |  | **The step fails**, Leave the variable empty and go on | What to do = Pull out one value into a variable |

### AI (1)

#### Ask AI

Flow chalte waqt AI se sawaal poochta hai aur jawab variable mein save karta hai. Settings → AI (6.5) mein **Ask AI
step** ke liye chuna AI use hota hai: jab tak aap doosra na chunein, aapki apni key wala Claude. Gande page ko padhne,
options mein se chunne, sort karne ya reply likhne ke liye achha hai. Yeh sirf padhta hai: page mein kabhi kuch dabata
ya type nahi karta. Us AI ke account par bill hota hai. **Model** setting sirf Claude par lagti hai.

**Example:** Ask AI; Question or job: `Is this product in stock? Reply yes or no.`; Show it the page: The page's
text; Answer as: Yes or no (true/false); Save the answer into: `in_stock`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Question or job | Text | haan | e.g. `Is this product in stock? Reply yes or no.` |  |
| Show it the page | Ek option |  | **The page's text**, A picture of the window, The text and a picture, Nothing, only the question |  |
| Answer as | Ek option |  | **Text**, Named values, Yes or no (true/false), A number, One of a list, A list of text |  |
| Values to give back | Text | haan | e.g. `name, price, in stock` | Answer as = Named values |
| Choices | Text | haan | e.g. `positive, neutral, negative` | Answer as = One of a list |
| Save the answer into | Variable ka naam | haan | e.g. `answer` |  |
| Which AI | Ek option |  | **The flow's choice**, On this computer (local), Online (API), ya naam se ek AI |  |
| Model | Ek option |  | **The one in Settings**, Claude Opus 5.5, Claude Sonnet 5.5, Claude Haiku 5.5 (fastest), Claude Fable 5.2 |  |
| Thinking | Ek option |  | Quick, **Normal**, Careful |  |

**Values to give back** ka jawab ek object hota hai, dots se padho: `{{ answer.price }}`.

### Accounts (7)

Yeh steps sites par profile ke apne accounts banate aur use karte hain. Poori baat, hamesha lagu rehne wale rules ke
saath, [SIGNUPS.hinglish.md](SIGNUPS.hinglish.md) mein hai. Yeh profile ke apne browser mein chalte hain, phone ya cloud
browser par nahi, aur Sign up step wala run ek hi profile par chalta hai.

#### Sign up

Site par profile ke apne email, naam aur birthday se account banata hai, screen dar screen, aur login save karta hai.
Phone number, card ya ID check par aapke liye rukta hai.

**Example:** Sign up; Site: `example.com`; Save the account into: `account`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| Site | Text | haan | e.g. `https://example.com` |  | The site's home page or its sign-up page. |
| Email | Ek option |  | **The profile's own (Sign-up details)**, The profile's IMAP mailbox |  | Set the address, name and birthday in the profile's Sign-up details. Gmail is read in this profile's own browser. |
| If this profile already has an account there | Ek option |  | **Finish it, or log in**, Stop with an error, Do nothing |  |  |
| Use Continue with Google when offered | On/off |  | **On** |  |  |
| Look round the site first | On/off |  | **On** |  |  |
| Close tutorials afterwards | On/off |  | **On** |  |  |
| Wait for each mail up to | Seconds |  | e.g. `300` |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), ya naam se ek AI |  | Flow ki choice (Flow settings), isi computer ka AI, online AI, ya naam se ek. Local choice kabhi internet par nahi jaati. |
| Save the account into | Variable ka naam |  | e.g. `account` |  | {{ account.email }}, {{ account.username }}, {{ account.password }}, {{ account.status }}. |

#### Sign up on several sites

List ki har site par profile ka sign-up, ek ke baad ek, beech mein thoda ruk kar. Jo site ruke (phone number maange,
mana ho, fail ho) woh note hoti hai aur agli shuru ho jaati hai. Run rokne se sab ruk jaata hai.

**Example:** Sign up on several sites; Sites: `example.com, other.org, third.net`; Save the results into: `accounts`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| Sites | Text | haan | e.g. `example.com, other.org` |  | Commas, spaces or new lines between them, or a list from {{ }}. Up to 20, each once. |
| Email | Ek option |  | **The profile's own (Sign-up details)**, The profile's IMAP mailbox |  | Set the address, name and birthday in the profile's Sign-up details. Gmail is read in this profile's own browser. |
| If this profile already has an account on one | Ek option |  | **Go on to the next site**, Finish it, or log in |  |  |
| Use Continue with Google when offered | On/off |  | **On** |  |  |
| Look round the site first | On/off |  | **On** |  |  |
| Close tutorials afterwards | On/off |  | **On** |  |  |
| Wait for each mail up to | Seconds |  | e.g. `300` |  |  |
| Pause between sites | Seconds |  | e.g. `30-90` |  | Empty: a random 30 to 90 seconds. |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), ya naam se ek AI |  | Flow ki choice (Flow settings), isi computer ka AI, online AI, ya naam se ek. Local choice kabhi internet par nahi jaati. |
| Save the results into | Variable ka naam |  | e.g. `accounts` |  | A list, one per site: {{ accounts[0].site }}, .status, .email, .username, .error. Passwords stay in the saved logins. |

#### Log in

Profile ke saved login se site par login karta hai, 2FA code save ho to woh bhi type karta hai.

**Example:** Log in; Site: `https://example.com`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| Site | Text | haan | e.g. `https://example.com` |  |  |
| If the password is refused | Ek option |  | **Reset it by email and save the new one**, Stop with an error |  |  |
| Close tutorials afterwards | On/off |  | **On** |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), ya naam se ek AI |  | Flow ki choice (Flow settings), isi computer ka AI, online AI, ya naam se ek. Local choice kabhi internet par nahi jaati. |
| Save how it went into | Variable ka naam |  | e.g. `login` |  |  |

#### Get email code

Profile ke inbox mein site ke mail ka intezaar karta hai, check karta hai ki sahi mail hai, phir usse code (ya link)
padhta hai. Tab use karein jab aapke apne steps ne site se mail bhejwaya ho.

**Example:** Get email code; From site: `example.com`; Put it in the page: on

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| From site | Text |  | e.g. The page's own site |  | Only mails from this site count. Empty: the site of the page in front. |
| The site sends | Ek option |  | **Whatever the site sends**, Numbers, Letters and numbers, Words, A link |  |  |
| Mails sent since | Ek option |  | **This step started**, A number of minutes ago |  |  |
| Minutes | Number |  | e.g. `10` | Mails sent since is A number of minutes ago |  |
| Wait for it up to | Seconds |  | e.g. `300` |  |  |
| Put it in the page | On/off |  | **On** |  | Types the code into the page's code box, or opens the link in this tab. |
| Email | Ek option |  | **The profile's own**, The profile's IMAP mailbox |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), ya naam se ek AI |  | Flow ki choice (Flow settings), isi computer ka AI, online AI, ya naam se ek. Local choice kabhi internet par nahi jaati. |
| Save the code into | Variable ka naam |  | e.g. `code` |  |  |

#### Get 2FA code

Site ke liye profile ke login mein saved 2FA secret se abhi ka code.

**Example:** Get 2FA code; Site: `example.com`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| Site | Text |  | e.g. The page's own site |  |  |
| Type it into the page's code box | On/off |  | **On** |  |  |
| Save the code into | Variable ka naam |  | e.g. `code` |  |  |

#### Check account

Site kholkar batata hai ki profile abhi bhi logged in hai ya nahi.

**Example:** Check account; Site: `https://example.com/app`; Save the result into: `health`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| Site | Text | haan | e.g. `https://example.com` |  |  |
| Which AI | AI choice |  | **The flow's choice**, On this computer (local), Online (API), ya naam se ek AI |  | Flow ki choice (Flow settings), isi computer ka AI, online AI, ya naam se ek. Local choice kabhi internet par nahi jaati. |
| Save the result into | Variable ka naam |  | e.g. `health` |  | logged_in, logged_out, needs_verification or locked. |

#### Close tutorials

Welcome tours, "what's new" boxes aur doosre pop-ups band karta hai, jab tak page kuch second khaali na rahe.

**Example:** Close tutorials; Keep looking for up to: `20`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai | App ka note |
|---|---|---|---|---|---|
| Keep looking for up to | Seconds |  | e.g. `20` |  |  |
| Save how many it closed into | Variable ka naam |  |  |  |  |

### Phone (11)

Har phone step tab chalta hai jab flow phone par chal raha ho (Part 7.15). Profile ke browser mein woh *This is a
phone step: it works when the flow runs on a phone* ke saath fail hota hai.

#### Tap

Finger tap, jaise insaan karta hai. Text wali cheez dikhne ka intezaar step ki time limit tak hota hai; poora match
pehle, capital/small se fark nahi. Across/Down phone ki units mein: Android par pixels, iPhone par points.

**Example:** Tap; Tap on: Something showing a text; Text: `Log in`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Tap on | Ek option |  | **Something showing a text**, A place on the screen, A text, or else a place (recorded taps) |  |
| Text | Text | haan | jaise `Log in` | Tap on: Something showing a text, ya A text, or else a place |
| Which one, if several | Number |  | jaise `1` | Tap on: Something showing a text, ya A text, or else a place |
| Across | Number | haan |  | Tap on: A place on the screen, ya A text, or else a place |
| Down | Number | haan |  | Tap on: A place on the screen, ya A text, or else a place |
| Long press | On/off |  |  |  |
| Hold for (seconds) | Number |  | jaise `1` | Long press: on |

#### Swipe

Feed ya page scroll karta hai, ya drag karta hai.

**Example:** Swipe; Finger moves: Up; How far: `60`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Finger moves | Ek option |  | **Up (shows what is further down)**, Down (shows what is above), Left, Right, Between two places |  |
| How far (% of the screen) | Number |  | jaise `60` | Finger moves: Up, Down, Left ya Right |
| From across, From down, To across, To down | Number | haan |  | Finger moves: Between two places |
| Taking (seconds) | Number |  | jaise `0.4` |  |

#### Type on the phone

Phone ke keyboard se, insaan ki speed par type karta hai. *Tap this first* khali ho to jis field mein cursor hai
usme type hota hai.

**Example:** Type on the phone; Text: `{{ email }}`; Tap this first: `Email`; Press Enter after: on

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Text | Text | haan |  |  |
| Tap this first (optional) | Text |  | jaise `Email` |  |
| Clear the field first | On/off |  |  |  |
| Press Enter after | On/off |  |  |  |

#### Phone button

Android ke apne buttons.

**Example:** Phone button; Button: Back; Times: `2`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Button | Ek option |  | **Back**, Home, Recent apps, Open notifications, Open quick settings, Enter, Delete (backspace), Tab |  |
| Times | Number |  | jaise `1` |  |

#### Phone app

Apps install, open aur close karta hai. iPhone par sirf install aur uninstall hota hai: kholne ke liye uske icon par
tap karo. App: Android par package name; iPhone par install ke liye bundle ID ya App Store number. Data clear karne se
app se sign out ho jaate ho. Step ki time limit lagu nahi hoti (install mein minutes lag sakte hain).

**Example:** Phone app; Do: Open it; App: `com.instagram.android`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Do | Ek option |  | **Open it**, Close it, Close it and clear its data, Install it, Uninstall it |  |
| App | Text | haan | jaise `com.instagram.android` |  |

#### Open a link on the phone

Web address browser mein khulta hai, app link apne app mein.

**Example:** Open a link on the phone; Link: `https://example.com`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Link | Text | haan | jaise `https://example.com or myapp://page` |  |
| In this app (optional, Android) | Text |  | jaise `com.android.chrome` |  |

#### Wait for text on the phone

Screen lagbhag har second padhi jaati hai; step ki time limit wait khatam karti hai.

**Example:** Wait for text on the phone; Text: `Welcome`; Until it: Shows

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Text | Text | haan |  |  |
| Until it | Ek option |  | **Shows**, Is gone |  |

#### Read the phone

Text ek line mein ek piece, padhne ke order mein aata hai.

**Example:** Read the phone; Read: All the text on the screen; Save into variable: `screen`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Read | Ek option |  | **All the text on the screen**, Which app is in front, The clipboard |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Copy to the phone's clipboard

Phir long press se paste karo, jaise insaan karta hai.

**Example:** Copy to the phone's clipboard; Text: `{{ caption }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Text | Text | haan |  |  |

#### Phone screenshot

Poori screen ka PNG.

**Example:** Phone screenshot; Save as: `~/shots/{{ profile.name }}.png`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Save as (optional) | File ya folder |  |  |  |
| Save the file's path into | Variable ka naam |  |  |  |

#### Ask the phone's AI

Mobilerun ka AI agent phone par kaam karta hai, screen ko insaan ki tarah dekh kar. Mobilerun iske AI credits leta
hai; yeh steps se dheema aur kam exact hai. *Answer with these fields* (comma se alag) bharo to jawab ek object hota
hai: `{{ answer.price }}`; khali ho to AI ke apne shabd. Step ki time limit lagu nahi hoti: **Give it up to** hoti hai.

**Example:** Ask the phone's AI; What to do: `Open the Play Store and read the rating of WhatsApp`; Answer with
these fields: `rating`; Save the answer into: `answer`. Phir `{{ answer.rating }}`.

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| What to do | Text | haan | jaise `Open Instagram, search home cooking and like 3 posts` |  |
| Answer with these fields (optional) | Text |  | jaise `name, price` |  |
| Save the answer into | Variable ka naam |  |  |  |
| Give it up to (seconds) | Number |  | jaise `600` |  |
| At most this many steps | Number |  | jaise `100` |  |
| AI model (optional) | Text |  | jaise `mobilerun/mobile-agent-fast` |  |

### Variables and data (9)

#### Set variable

Variable ko text, number, ya expression (jaise `{{ count + 1 }}`) par set karta hai. Naye naam mein save karoge to naya variable ban jaata hai.

**Example:** Set variable; Variable: `report_name`; Value: `stock-{{ today() }}.csv`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Variable | Variable ka naam | haan |  |  |
| Value | Text |  |  |  |

#### Increase or decrease

Number variable ko kisi amount se badhata ya ghatata hai (khaali ho to 1). Khaali variable 0 se ginti shuru karta hai.

**Example:** Increase or decrease; Variable: `done`; Direction: Up; By: `1`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Variable | Variable ka naam | haan |  |  |
| Direction | Ek option |  | **Up**, Down |  |
| By | Number |  | e.g. `1` |  |

#### Random number

Random number banata hai: range mein (From aur To dono aa sakte hain; decimal places set karo, 0 = whole number), ya aapke diye numbers mein se ek, barabar chance ke saath.

**Example:** Random number; Save into variable: `qty`; Pick: A number in a range; From `1`; To `3`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Save into variable | Variable ka naam | haan |  |  |
| Pick | Ek option |  | **A number in a range**, One of my numbers |  |
| From | Number |  | e.g. `1` | Pick = A number in a range |
| To | Number |  | e.g. `100` | Pick = A number in a range |
| Decimal places | Number |  | e.g. `0` | Pick = A number in a range |
| Numbers | Text | haan | e.g. `5, 10, 25` | Pick = One of my numbers |

#### Random text

Secure generator se random string banata hai, password, username ya code ke liye. Kaunse characters chahiye tick karo (har ticked type kam se kam ek baar aata hai, password rules ke liye sahi), ya apne characters do.

**Example:** Random text; Save into variable: `ref`; Length: `10`; Use: Capital letters, Numbers

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Save into variable | Variable ka naam | haan |  |  |
| Length | Number |  | e.g. `12` |  |
| Use | Kai options |  | Small letters a-z, Capital letters A-Z, Numbers 0-9, Special characters !@#$% |  |
| Only these characters | Text |  | e.g. `abc123` |  |

#### Create list

Apne items se list banata hai, ek line = ek item (khaali lines skip; line mein `{{ }}` chalega). Items aise padho: `{{ colors[0] }}` (pehla), `{{ colors[-1] }}` (aakhri), `{{ len(colors) }}` (kitne).

**Example:** Create list; Variable: `colors`; Items: `red` / `green` / `blue` (one per line)

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Variable | Variable ka naam | haan |  |  |
| Items, one per line | Text |  | e.g. `red green blue` |  |

#### Add to list

List variable ke end mein ek item jodta hai.

**Example:** Add to list; List: `failed`; Item: `{{ item.sku }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| List | Variable ka naam | haan |  |  |
| Item | Text |  |  |  |

#### Remove from list

List se woh items hatata hai jo kisi value ke barabar hon, ya kisi position (0 se) wala item.

**Example:** Remove from list; List: `queue`; Remove: The item at position; Value: `0`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| List | Variable ka naam | haan |  |  |
| Remove | Ek option |  | **Items equal to**, The item at position |  |
| Value | Text | haan |  |  |

#### Store value

Is profile ke liye ek value runs ke beech yaad rakhta hai: counter, aakhri handle kiya item, date. Wapas padhne ke liye Recall value.

**Example:** Store value; Name: `last_sync`; Value: `{{ now() }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Name | Text | haan |  |  |
| Value | Text |  |  |  |

#### Recall value

Store value se rakhi value ko variable mein padhta hai; abhi kuch store na ho to default deta hai.

**Example:** Recall value; Name: `last_sync`; Save into variable: `since`; If nothing is stored yet: `never`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Name | Text | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |
| If nothing is stored yet | Text |  |  |  |

### Files (3)

#### Read file

Is computer se file padhta hai: poora text, har line ek list item, CSV (header ke naam wali rows), ya JSON.

**Example:** Read file; File: `~/data/products.csv`; As: CSV; Save into variable: `products`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| File | File ya folder | haan |  |  |
| As | Ek option |  | **The whole text**, Each line as a list item, CSV (rows with the header's names), JSON |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Write file

File mein text, ek CSV row, ya JSON likhta hai: end mein jodke, ya poori file replace karke.

**Example:** Write file; File: `~/reports/stock.csv`; As: A CSV row; Content: `{{ item.sku }},{{ price }}`; If the file exists: Add to the end

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| File | File ya folder | haan |  |  |
| As | Ek option |  | **Text**, A CSV row, JSON |  |
| Content | Text |  |  |  |
| If the file exists | Ek option |  | **Add to the end**, Replace it |  |

#### File exists

True ya false save karta hai: kya computer par woh file hai?

**Example:** File exists; File: `~/data/skip.txt`; Save into variable: `has_skip`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| File | File ya folder | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |

### Web requests (1)

#### HTTP request

Web request bhejta hai (GET, POST, PUT, PATCH, DELETE), headers aur body ke saath, is profile ke proxy se ya aapke apne connection se. JSON jawab ek object ban jaata hai jise dots se padh sakte ho (`{{ reply.data.id }}`).

**Example:** HTTP request; Method: POST; Address: `https://hooks.example.com/stock`; Body: `{{ json_text(report) }}`; Send through: Your own connection; Save the response into: `reply`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Method | Ek option |  | **GET**, POST, PUT, PATCH, DELETE |  |
| Address | Text | haan |  |  |
| Headers | Naam aur value ke jode |  |  |  |
| Body | Text |  |  |  |
| Send through | Ek option |  | **This profile's proxy**, Your own connection |  |
| Save the status into | Variable ka naam |  |  |  |
| Save the response into | Variable ka naam |  |  |  |

### Site data (cookies, storage) (5)

#### Get cookies

Is site ki cookies (ya naam se sirf ek) variable mein padhta hai.

**Example:** Get cookies; Only the cookie named: `session`; Save into variable: `sess`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Only the cookie named | Text |  |  |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Set cookie

Is site ya kisi aur domain ke liye cookie set karta hai.

**Example:** Set cookie; Name: `lang`; Value: `en`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Name | Text | haan |  |  |
| Value | Text |  |  |  |
| Domain (empty for this site) | Text |  |  |  |

#### Delete cookies

Naam se ek cookie, ya is site ki saari cookies delete karta hai.

**Example:** Delete cookies; Only the cookie named: (empty = all of this site)

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Only the cookie named (empty for all of this site) | Text |  |  |  |

#### Get local storage

Site ke local storage se ek key padhta hai.

**Example:** Get local storage; Key: `cart`; Save into variable: `cart_json`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Key | Text | haan |  |  |
| Save into variable | Variable ka naam | haan |  |  |

#### Set local storage

Site ke local storage mein ek key likhta hai.

**Example:** Set local storage; Key: `seen_tour`; Value: `1`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Key | Text | haan |  |  |
| Value | Text |  |  |  |

### Conditions and loops (13)

#### If

Conditions true hon to Then wale steps chalata hai; baaki cases ke liye Else if branches aur Else jodo. Conditions values compare karti hain, element check karti hain, ya page check karti hain; kai conditions ko 'All must be true' ya 'Any one is enough' se jodo, aur 'not' se ulta karo.

Branches wala block: Then, Else if, Else.

**Example:** If; `{{ price }}` is less than `{{ limit }}` → Then … / Else …

Is action mein koi setting nahi hai.

#### If picture shows

Window mein picture dikh rahi ho (ya na dikh rahi ho) to Then, warna Else. Picture ek hi baar dekhi jaati hai, jab step aata hai; scroll nahi hota. Picture page mein neeche ho sakti hai to pehle scroll karne wala Wait for picture lagao.

Branches wala block: Then, Else.

**Example:** If picture shows; Picture: (Sign in button); Run Then when it: Shows

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Picture | Picture | haan |  |  |
| Run Then when it | Ek option |  | **Shows**, Isn't showing |  |

#### If the phone shows

Phone ki screen par text dikh raha ho (ya na dikh raha ho) to Then, warna Else. Screen ek hi baar padhi jaati hai,
jab step aata hai. Tab chalta hai jab flow phone par chal raha ho.

Branches wala block: Then, Else.

**Example:** If the phone shows; Text: `Allow`; Run Then when it: Shows → Then: Tap `Allow`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Text | Text | haan |  |  |
| Run Then when it | Ek option |  | **Shows**, Isn't showing |  |

#### Switch

Ek value ko kai Cases se milata hai aur pehla matching case chalata hai; koi match na ho to Otherwise.

Branches wala block: Case, Otherwise.

**Example:** Switch on `{{ stock }}`; Case `In stock` … ; Case `Low` … ; Otherwise …

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Value | Text | haan |  |  |

#### Loop

Andar ke steps repeat karta hai: kitni baar; list ke har item ke liye; page ke har element ke liye; jab tak condition true ho; jab tak true na ho jaye; ya tay time tak. Har item aur uski position variables mein rakho, rounds ke beech pause do, aur max rounds limit lagao. Andar `{{ loop.index }}`, `{{ loop.round }}`, `{{ loop.first }}`, `{{ loop.last }}` milte hain.

Branches wala block: Do. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Loop; Repeat: For each item in a list; List: `{{ products }}`; Put each item in: `item`; Pause between rounds: `1-3`; Stop after this many rounds: `200`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Repeat | Ek option |  | **A number of times**, For each item in a list, For each element on the page, While a condition is true, Until a condition is true, For a set time |  |
| Repeat for | Seconds ya range (2-5) | haan | e.g. `60 or 45-90` | Repeat = For a set time |
| Times | Number | haan |  | Repeat = A number of times |
| List | Text | haan | e.g. `{{ items }}` | Repeat = For each item in a list |
| Element | Element | haan |  | Repeat = For each element on the page |
| Condition | Condition | haan |  | Repeat = While a condition is true / Until a condition is true |
| Put each item in | Variable ka naam |  | e.g. `item` | Repeat = For each item in a list / For each element on the page |
| Put the position in (optional) | Variable ka naam |  |  |  |
| Pause between rounds | Seconds ya range (2-5) |  | e.g. `1-3` |  |
| Stop after this many rounds | Number |  |  |  |

#### Break

Jis loop mein hai usse bahar nikal jaata hai.

**Example:** Break

Is action mein koi setting nahi hai.

#### Continue

Is round ke baaki steps chhod ke loop ke agle round par jaata hai.

**Example:** Continue

Is action mein koi setting nahi hai.

#### Sometimes

Andar ke steps kabhi kabhi hi chalata hai: 30 matlab lagbhag 10 mein 3 baar.

Branches wala block: Do. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Sometimes; How often (%): `30`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| How often (%) | Number |  | e.g. `50` |  |

#### Do one of

Apne options mein se ek random (barabar chance) chalata hai, taaki har run ek jaisa na ho. Khaali option = is baar kuch nahi.

Branches wala block: Option. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Do one of; Option 1: Hover over menu; Option 2: Scroll by 400; Option 3: (empty)

Is action mein koi setting nahi hai.

#### Group

Steps ko ek naam ke neeche jod deta hai, taaki fold ho sakein aur lamba flow padhne mein aasan ho. Chalne ke tareeqe mein kuch nahi badalta.

Branches wala block: Steps. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Group; Name: `Open the product page`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Name | Text |  | e.g. `Log in` |  |

#### Block

Naam wala steps ka block, function jaisa: tabhi chalta hai jab koi Run block step use bulaye, flow mein kahin se bhi, jitni baar chaho. Flow ke variables dekh aur badal sakta hai; inputs sirf chalte waqt variables hote hain. Return step use khatam karta hai aur values wapas deta hai.

Branches wala block: Steps. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Block; Name: `Log in`; Inputs: `user, password`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Name | Text | haan | e.g. `Log in` |  |
| Inputs | Text |  | e.g. `user, password` |  |

#### Run block

Is flow ke Block ko naam se bulata hai, inputs ke saath, aur Return jo wapas de woh variables mein save karta hai.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Run block; Block: `Log in`; Inputs: user = `{{ account }}`, password = `{{ secret }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Block | Block ka naam | haan |  |  |
| Inputs | Naam aur value ke jode |  |  |  |
| Outputs | Variables ke naam |  |  |  |

#### Stop flow

Run ko yahin success ya failure ke roop mein khatam karta hai, message ke saath.

**Example:** Stop flow; End the run as: Success; Message: `Nothing new today`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| End the run as | Ek option |  | **Success**, Failure |  |
| Message | Text |  |  |  |

### Errors and retries (3)

#### Retry

Andar ka koi step fail ho to steps dobara try karta hai, kuch attempts tak, beech mein wait karke (same wait, pichhle ka double, ya uske aas paas random). Condition true hone tak bhi retry kar sakta hai. `{{ attempt }}` attempt number hai.

Branches wala block: Try these steps. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Retry; Attempts: `3`; Wait between attempts: `2`; Each wait is: Twice the last

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Attempts | Number |  | e.g. `3` |  |
| Wait between attempts | Seconds ya range (2-5) |  | e.g. `2` |  |
| Each wait is | Ek option |  | **The same**, Twice the last, Random around it |  |
| Also retry until (optional) | Condition |  |  |  |

#### Try

Try ke steps chalata hai; koi fail ho to "If it fails" chalata hai, error ek variable mein (`{{ error.message }}`); "Always, at the end" dono haalat mein chalta hai.

Branches wala block: Try, If it fails, Always, at the end. Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Try; Put the error in: `error` → If it fails: Screenshot, Log `{{ error.message }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Put the error in | Variable ka naam |  | e.g. `error` |  |

#### Fail

Run ko (ya uske bahar ke Try ko) aapke message ke saath fail karta hai.

**Example:** Fail; Message: `Price missing for {{ item.sku }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Message | Text | haan |  |  |

### Custom and debug (7)

#### Run flow

Doosre saved flow ko ek action ki tarah chalata hai, same browser mein, inputs ke saath, aur uske outputs variables mein save karta hai. Us flow ke Variables tab mein variables ko Input aur Output mark karo.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Run flow; Flow: `Log in`; Inputs: email = `{{ account }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Flow | Flow | haan |  |  |
| Inputs | Naam aur value ke jode |  |  |  |
| Outputs | Variables ke naam |  |  |  |

#### Return

Is flow (ya jis Block mein hai) ko khatam karke values wapas deta hai jisne ise chalaya.

**Example:** Return; Outputs: total = `{{ len(rows) }}`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Outputs | Naam aur value ke jode |  |  |  |

#### Run JavaScript

Page mein aapka JavaScript chalata hai, page ke apne scripts se alag taaki page use dekh na sake. Pass ki values `args.name` se milti hain; value save karni ho to `return` karo.

**Example:** Run JavaScript; Code: `return document.querySelectorAll('.row').length`; Save the result into: `rows`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Code | Code | haan | e.g. `return document.title` |  |
| Values to pass in (as args) | Naam aur value ke jode |  |  |  |
| Save the result into | Variable ka naam |  |  |  |

#### Pause for me

Run rok deta hai aur aapka note dikhata hai, taaki aap haath se kuch kar sako (CAPTCHA, koi check). Aage badhne ke liye run strip par Resume dabao.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Pause for me; Note to yourself: `Solve the check, then Resume`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Note to yourself | Text |  | e.g. `Check the page, then resume` |  |

#### Log message

Run ke log mein ek line likhta hai: information, warning ya error.

**Example:** Log message; Message: `{{ item.sku }}: {{ price }}`; As: Information

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Message | Text | haan |  |  |
| As | Ek option |  | **Information**, Warning, Error |  |

#### Comment

Step list mein ek note. Flow chalne par kuch nahi karta.

**Example:** Comment; Note: `Prices are read in the shop's own currency`

| Field | Kis type ka | Zaroori? | Options (default **bold**) | Kab dikhta hai |
|---|---|---|---|---|
| Note | Text |  |  |  |

#### Breakpoint

Run ko yahin rok deta hai (bina note), taaki flow banate waqt page aur variables dekh sako; aage ke liye Resume ya Step dabao. Ye har run ko rokta hai, scheduled runs ko bhi, isliye testing ke baad hata do.

Is step par step ka time limit nahi lagta (jitna time chahiye utna chalta hai).

**Example:** Breakpoint

Is action mein koi setting nahi hai.

---

## Part 11. Expressions

`{{ }}` ke andar jo bhi hai woh step chalte waqt calculate hota hai. Lagbhag har field mein chalta hai.

- `{{ price }}`: ek variable. `{{ item.sku }}`: object ki key. `{{ rows[0] }}`, `{{ rows[-1] }}`: list items (0
  se; -1 aakhri). `{{ text[0:10] }}`: ek slice.
- Hisaab `+ - * / // %`. `+` numbers jodta hai aur text milata hai: `{{ "Order " + id }}`.
- Comparisons `== != < <= > >=`, `and`, `or`, `not`, `in`; aur `{{ "yes" if ok else "no" }}`.
- Lists `[1, 2]` aur objects `{"a": 1}`.
- Jo field sirf ek `{{ }}` ho woh value ka type rakhta hai (`{{ rows }}` list hi rehta hai); text ke saath mila to
  text ban jaata hai.

**Built-in values**

| Value | Kya hai |
|---|---|
| `profile.name`, `profile.id`, `profile.tags`, `profile.notes` | Jis profile mein flow chal raha hai |
| `run.id`, `run.started`, `run.index`, `run.of` | Ye run; `index`/`of` = run ke profiles mein is profile ki jagah (kaam baantne ke liye) |
| `loop.index`, `loop.round`, `loop.first`, `loop.last` | Abhi ka loop round |
| `attempt` | Retry ke andar attempt number (1, 2, 3…) |
| `error.message`, `error.type`, `error.step` | Try ke *If it fails* mein (*Put the error in* mein jo naam diya) |
| `globals.<name>` | Har flow ke saath share ki values |
| `logins["site"].username`, `.password`, `.code` | Us site ka profile ka saved login (3.9); `.code` abhi ka 2FA code. Logs mein ••• |
| `true`, `false`, `null` | Constants |

**Functions**

| Kism | Functions |
|---|---|
| Text | `len(x)`, `lower(x)`, `upper(x)`, `title(x)`, `trim(x)`, `replace(x, a, b)`, `split(x, sep)`, `lines(x)`, `join(list, sep)`, `contains(x, y)`, `starts_with(x, y)`, `ends_with(x, y)`, `slice(x, start, end)`, `pad_left(x, n, ch)`, `pad_right(x, n, ch)`, `format("{} of {}", a, b)` |
| Patterns | `regex_test(p, x)`, `regex_extract(p, x)`, `regex_extract_all(p, x)`, `regex_replace(p, x, r)` |
| Numbers | `number(x)` (`1299.5`, `1,299.50`, `1,00,000` padhta hai; currency sign pehle `regex_extract("[0-9][0-9.,]*", x)` se hatao), `int(x)`, `float(x)`, `round(x, n)`, `abs(x)`, `floor(x)`, `ceil(x)`, `min(…)`, `max(…)`, `sum(list)` |
| Lists aur objects | `first(list)`, `last(list)`, `sort(list, key, reverse)`, `reverse(x)`, `unique(list)`, `range(a, b)`, `index_of(x, y)`, `count(x, y)`, `keys(o)`, `values(o)`, `get(o, key, default)`, `has(o, key)` |
| Checks aur conversion | `is_empty(x)`, `default(x, d)`, `type_of(x)`, `text(x)`, `bool(x)`, `json_parse(x)`, `json_text(x, pretty)` |
| Dates | `now()`, `now("%H:%M")`, `today()`, `timestamp()`, `format_date(d, fmt)`, `parse_date(x, fmt)`, `add_time(d, days, hours, minutes, seconds)`, `days_between(a, b)` |
| Random | `random_int(a, b)`, `random_float(a, b)`, `random_choice(list)`, `shuffle(list)`, `uuid()` |
| Web | `url_encode(x)`, `url_decode(x)`, `url_part(url, "host")` (scheme, host, port, path, query, hash, origin), `base64_encode(x)`, `base64_decode(x)` |

Examples: `{{ round(number(price_text) * 1.18, 2) }}`, `{{ format_date(add_time(now(), days=7), "%d %b") }}`,
`{{ regex_extract("Order ([0-9]+)", page_text) }}`, `{{ default(item.qty, 1) }}`.

---

## Part 12. Keyboard shortcuts

Windows aur Linux par jahan Mac mein **⌘** hai wahan **Ctrl** use karo.

| Keys | Kya karta hai |
|---|---|
| ⌘N | New Profile |
| ⇧⌘N | New Flow |
| ⌘S | Jis page par ho use save |
| ⌘F | Profiles dhoondho (search) |
| ⇧⌘L | Khula profile, ya tick kiye profiles launch |
| ⌘R | Run… (khula flow) |
| ⇧⌘R | Step Through… |
| ⌘Z / ⇧⌘Z | Flow mein Undo / Redo |
| ⌘C / ⌘V | Steps copy / paste (doosre flow mein bhi) |
| ⌘A | Saare steps select |
| ⌘D | Selected step duplicate |
| ⌘⌫ | Selected steps delete |
| Return / Esc | Kisi bhi sheet mein default button / Cancel |

---

## Part 13. Problems aur FAQ

| Problem | Kya karein |
|---|---|
| "All license keys are in use" | Har khula CloakBrowser ya Clearcote profile ek key leta hai. Ek band karo, Settings → Licenses mein keys jodo, ya AliasMode profiles use karo (key nahi chahiye). |
| Key par *Invalid* | Server ne mana kar diya (expire ya galat). Hatao aur sahi key paste karo. |
| Proxy message ke baad *The profile wasn't opened* | Masq har launch se pehle proxy check karta hai aur jawab na dene wale proxy ka profile nahi kholta. Proxy theek karo ya badlo (Proxies page, mobile proxy ke liye **Change IP**), phir launch karo. |
| Saved login *can't be unlocked* bolta hai | Keychain mein uski key nahi hai ya Masq ko access nahi mila. System prompt mein Masq ko allow karo (macOS: **Always Allow**). Doosre computer ke logins sirf backup se aate hain. |
| *The password is wrong, or the backup is damaged* | Wahi password type karo jisse backup bana tha. Adhoori file (download ya copy poori nahi hui) restore nahi hoti; dobara copy karo. |
| *The browser didn't start: the proxy didn't connect* | Network tab par **Test Proxy**; address ka format check karo; rotating proxy ke liye **New Session**. SOCKS4 supported nahi hai. |
| Step kehta hai element *wasn't found* | Page kholo, step par **Test** karo; dobara **Pick** karo; aur way jodo; *Give up after* badhao; uske pehle **Wait for element** jodo. |
| Click se kuch nahi hota | Element dhaka ho sakta hai ya abhi hil raha ho: **Wait for element** *Stops moving* ya *Can be used* jodo; navigate karta ho to *This opens a new page* on karo. |
| Flow bot check / CAPTCHA par rukta hai | Jab tak flow solve na kare (6.5.1), Masq rukta hai. Browser mein khud solve karo, phir **Resume**; ya **Solve captcha** step daalo, ya *When a bot check shows: Try to solve it* chuno. hCaptcha ke liye configured captcha service chahiye; baaki checks par bhi rukta hai, jab tak setting *Try to solve it, never pause* ya *Ignore it* na ho (ya **Bot checks from here** step use set na kare). |
| *Solve captcha* "Google refused the audio challenge" ke saath fail hota hai | Google ne proxy ki IP flag ki hai. Fallback ke liye captcha service set karo (Settings → Captcha), ya saaf IP use karo. |
| *Solve captchas while I browse* solve nahi karta | Flow ya warm-up ke liye khule profiles mein yeh off hai, aur flow, warm-up, recording ya Sync ke dauran rukta hai. **Save** dabaya? Ek page par 6 fail tries ke baad woh wahan ruk kar wajah batata hai. |
| *Solve captcha* kehta hai speech model ready nahi | Pehla audio challenge 145 MB ka model download karta hai; ek baar internet chahiye. Phir try karo; download wahin se chalta hai jahan ruka tha. |
| Scheduled run nahi hua | Us time Masq khula hona chahiye; schedule on hona chahiye; pichhla run shayad abhi chal raha tha. |
| Masq kehta hai already open hai | Ek data folder ko ek time par ek hi Masq use kar sakta hai. Doosri window band karo. |
| Firefox follower jagah ke bagal mein click karta hai | Uski window apna size rakhti hai (Masq use resize nahi kar sakta): profile ko main window wala screen size do, ya window haath se resize karo, phir **Match Main Window**. |
| Warm-up ka build khatam ho gaya par profile par *Warmed* tag nahi hai | Tag kamaya jaata hai, din poore hone se nahi milta: Warm-up tab ke *What it has built* mein dikhta hai ki kya kam hai (Part 4.3). Aage chalane ke liye **Upkeep** on karo. |
| Warm-up kehta hai ki problem proxy ke IP mein hai | Sites us IP ko baar baar mana kar rahi hain ya bot check dikha rahi hain. Warm-up IP ki reputation theek nahi kar sakta: proxy badlo aur naya warm-up shuru karo. |
| macOS kehta hai app khul nahi sakta | System Settings → Privacy & Security → **Open Anyway** ([INSTALL.md](../INSTALL.md) dekho). |
| Mera data kahan hai? | macOS `~/Library/Application Support/Masq`, Windows `%LOCALAPPDATA%\Masq`, Linux `~/.local/share/Masq`. Har profile ka folder uske Data tab par hai. |

**Masq ye kabhi nahi karta**, jaan bujh kar: us flow ke alawa, ya *Solve captchas while I browse* on hone par aapke
khud khole profile ke alawa, kahin captcha solve karna (6.5.1),
configured captcha service ke bina hCaptcha ya baaki unsupported bot checks solve karna, ads click karna, aur (warm-up aur
Browse like a person mein) sign in, form bharna, kharidna, post ya download karna. Sirf woh accounts aur sites
automate karo jinki aapko ijazat hai.

---

## Part 14. Cloud Browsers

### 14.1 Cloud browser kya hai

Cloud browser ek Chrome browser hai jo aapke computer par nahi, Clearcote ke servers par chalta hai. Use aapki chuni
country mein apni home-internet (residential) IP milti hai, aur apna device. Aap use Masq mein dekhte ho, ya control
lekar apne mouse aur keyboard se waise chalate ho jaise is computer ka browser. Flows bhi us par chal sakte hain.

Yeh **Clearcote profile** (Part 3) jaisa nahi hai. Clearcote profile aapke computer par chalta hai aur use `cc_lic_`
license key chahiye. Cloud browser Clearcote par chalta hai aur uska bill aapke apne Clearcote account par aata hai.

| | Clearcote profile | Cloud browser |
|---|---|---|
| Kahan chalta hai | Yeh computer | Clearcote ke servers (ek Windows computer) |
| Key | Clearcote license key, `cc_lic_…` | Clearcote API key, `cc_live_…` |
| Paisa kahan se | Aapka Clearcote plan | Aapka Clearcote balance: €1 per GB data, time free |
| Kab tak rehta hai | Jab tak profile delete na karo | Khatam hone tak; dobara start nahi ho sakta (sign-ins cloud login mein rakh sakte ho, 14.7) |

Yeh sidebar mein **Cloud → Cloud Browsers** mein milta hai. Page par teen tabs hain: **Browsers**, **Agent Runs**
(ek AI agent aapke liye kaam karta hai, 14.8) aur **Cloud Logins** (saved sign-ins, 14.7).

### 14.2 Aapki Clearcote API key

1. clearcotelabs.com par **Dashboard → API keys** mein key banao. Yeh `cc_live_` se shuru hoti hai. (Key na ho to
   Cloud Browsers page par **Make a Key** dikhta hai, jo woh page kholta hai, aur **Open Settings**.)
2. Masq mein **Settings → Licenses** kholo. Key **Clearcote API key** panel mein paste karo (field par *Paste a
   cc_live_ key* likha hai). Yeh uske upar wale **Clearcote keys** panel ki keys mein se nahi hai.
3. **Save Changes** dabao.

**Show** / **Hide** key dikhate/chhupate hain; minus button use hatata hai. Masq key is computer par rakhta hai aur
sirf uska core Clearcote se baat karta hai: jo screen aap dekhte ho woh Masq aage bhejta hai, isliye key kabhi page tak
nahi pahunchti.

Agar yahan `cc_lic_` license key paste karo, to Save use mana kar deta hai: *That's a Clearcote license key. Cloud
browsers need an API key…*. Spaces wali key bhi mana hoti hai. Agar baad mein Clearcote key ko mana kare, to page
kehta hai *Clearcote didn't accept the API key. Check it in Settings → Licenses*.

Key ko doosri key se badalne par Masq purani key se start kiye browsers chhod deta hai, jaise quit karne par (14.10):
doosri key shayad doosra account ho.

### 14.3 Browsers tab

Upar: **€… left** aapka Clearcote balance hai (€0.50 se neeche warning colour ho jaata hai, jo ek browser start karne
ke liye kam se kam chahiye). **Add Funds** Clearcote ki site kholta hai: paise wahin jaate hain, Masq payment nahi le
sakta. Main button tab ke saath badalta hai: **New Cloud Browser**, **New Agent Run** ya **New Cloud Login**.

List aapke account ka har cloud browser dikhati hai, Masq ke bahar start kiye hue bhi. Khatam hue chhupane ke liye
**Only running** tick karo.

| Column | Kya dikhata hai |
|---|---|
| **Name** | Aapka diya naam, ya *Cloud browser* aur uski id ka aakhri hissa. Neeche: uski IP kahan hai (flag, shehar, region, country), ya *Clearcote IP*, aur *Held by Masq* jab Masq usse connected ho. |
| **Status** | *Starting*, *Running*, *Needs you* (koi agent aapka intezaar kar raha hai), *Ended* ya *Failed*. |
| **Data** | Usne kitna bheja aur liya. Clearcote isi ka bill leta hai. |
| **Cost** | Ab tak kitna kharch hua. |
| **Started** | Kitni der pehle start hua. |

Har chalti row par **Stop** hai; **…** menu mein **Open** aur **Stop…**. Browser ka page kholne ke liye row par click
karo. Rows tick karo (upar wala box sab tick karta hai, box par Shift-click ek line tick karta hai, row par ⌘-click /
Ctrl-click use tick karta hai): ek bar aata hai jisme **Stop** hai, jo ek baar pooch kar chalte hue browsers stop karta
hai.

**Stop** pehle poochta hai: *It ends for good: its tabs close and its IP is let go.* **Stop Browser** use khatam
karta hai, **Keep Running** chalne deta hai. Cloud browser dobara start nahi ho sakta: naya start karo.

### 14.4 Cloud browser start karna

**New Cloud Browser** click karo. Har field optional hai: kuch bhare bina **Start Browser** dabao to kisi bhi country
mein ek Chrome milta hai. Sheet ka footer price yaad dilata hai: *€1 per GB used · needs €0.50 to start*.

**Browser**

- **Name**: list mein kya naam dikhe. Kai hon to Masq har ek ke aage number lagata hai (*Shop A 1*, *Shop A 2*).
- **Opens**: pehla page, jaise `https://example.com`. Akela `example.com` ho to `https://` jud jaata hai.
- **How many**: ek saath 1 se 20, har ek apni IP aur device ke saath. Button **Start 3 Browsers** ban jaata hai.

**Kahan hai.** In do mein se ek chuno:

- **Clearcote home IP**: Clearcote se ek home-internet IP.
  - **Country**: *Any country*, ya list mein se ek.
  - **State, city**: aur chhota karo. State ke liye pehle country chahiye, aur city ke liye state: Clearcote state ke
    andar city dhoondhta hai. Jagah jitni chhoti, utni kam IPs.
  - **Same IP**: `shop-a` jaisa label. Baad mein same label se browser start karo to wahi IP phir milti hai, 24 ghante
    tak, jab tak woh ghar online ho. Kai browsers hon to har ek ko apna label milta hai (`shop-a-1`, `shop-a-2`).
- **My proxy**: Masq ke proxy pool (2.4) ka ek proxy, **Proxy** mein chuna hua. Sirf HTTP aur SOCKS5 proxies list mein
  aate hain. Proxy internet se reachable hona chahiye (Clearcote ke servers usse connect karte hain, aapka computer
  nahi). Browser ka time zone aur language proxy ki IP ke hisaab se hote hain. Data ka bill phir bhi Clearcote leta hai.

**Device**

- **Device name**: same naam se har baar same device milta hai (*Same name, same device*). Khaali: naya device.
- **Browser**: *Chrome (Clearcote's choice)*, **Chrome**, **Edge**, **Opera** ya **Vivaldi**.
- **Time zone, language**: khaali ka matlab *From the IP*. Inhe `Europe/Berlin` aur `de-DE` ki tarah likho. Jo time
  zone IP se match na kare woh browser start hone nahi deta, bina charge ke.

Device hamesha ek Windows computer hota hai.

**Sign-ins**

- **Cloud login**: *None: a fresh browser*, aapka koi cloud login (browser signed in start hota hai, 14.7), ya **A new
  cloud login…**, jo **Its name** poochta hai.
- **Save the sign-ins when it ends**: uski cookies aur site storage agle browser ke liye cloud login mein wapas jaati
  hain. Ek login mein ek time par ek hi browser save kar sakta hai, isliye **How many** 1 se zyada ho to yeh on nahi
  ho sakta.

**Chalte waqt**

| Switch | Default | Kya karta hai |
|---|---|---|
| **Solve are-you-human checks** | On | Clearcote sliders aur press-and-hold checks solve karta hai, free. |
| **Let Clearcote tick are-you-human boxes** | Off | Clearcote "I'm not a robot" aur Turnstile boxes khud click karta hai. Flows captcha solve karte hain to ise off rakho: Masq aur Clearcote ek hi box dabate hain to ek-doosre ka kaam ulta kar dete hain (challenge khula ho tab bhi Clearcote box dobara click karta hai, jisse woh band ho jata hai). Jis cloud browser mein yeh on hai (ya jo is switch se pehle start hua), wahan Solve captcha box ko haath nahi lagata: Clearcote ke click se pass hone ka wait karta hai, phir aapki captcha service ko deta hai, agar hai. |
| **Block ads** | Off | Kam data, to kam kharch. |
| **Record a video** | Off | Session ka video, 14 din rakha jaata hai; browser ke page se save ya share karo (14.6). |
| **Keep running when Masq closes** | Off | Warna Masq band hone par yeh khatam ho jaata hai (14.10). |

**Limits**

| Field | Range | Kya hota hai |
|---|---|---|
| **Ends after** | 1 se 240 minute | Time poora hone par khatam. |
| **Ends unused** | 1 se 30 minute | Itni der bina kuch kiye pada rahe to khatam. Time tabhi ginta hai jab uski live screen band ho aur koi flow us mein na chal raha ho. |
| **Data limit** | 0.001 se 1000 GB | Itne data par ruk jaata hai. €1 per GB par, euros mein sabse zyada kharch bhi yahi hai. |

Khaali fields Clearcote ki apni setting rakhte hain. **Start Browser** dabao. Ek browser ho to uska page turant khulta
hai; kuch second mein ready hota hai. Kai mein se koi start na ho sake to Masq kehta hai *Started 2 of 5: …* aur baaki
chalte hain.

Kabhi kabhi Clearcote ka apna browser launch fail hota hai. Tab Masq wahi browser khud dobara start karta hai (do baar
aur tak) aur kehta hai *Clearcote couldn't launch "…", so Masq started it again*. Page naye wale par chala jaata hai.

### 14.5 Browser ka page: dekho ya control lo

Page browser ki live screen dikhata hai, aur jab Clearcote allow kare to control on hota hai.

- **Take Control**: aapka mouse, wheel aur keyboard browser mein jaate hain. Type karne ke liye screen mein click karo.
  ⌘V / Ctrl+V is computer ke clipboard se paste karta hai (ek baar mein 5,000 characters tak). Browser Windows par
  chalta hai, isliye Mac par aapke ⌘ shortcuts Ctrl ban kar jaate hain (wahan ⌘C Ctrl+C hai). ⌘R / Ctrl+R cloud page
  reload karta hai, Masq nahi.
- **Just Watch**: sirf dekho; aapka mouse aur keys browser mein jaana band.
- **Back**, **Forward**, **Reload** aur address field control ke saath chalte hain. Address likho aur Enter dabao.
- **Tabs**: jab Masq browser hold karta hai, screen ke upar ek strip uske tabs dikhati hai. Tab ko aage laane ke liye
  click karo, **×** use band karta hai, **+** naya tab kholta hai.
- **Hide Details** / **Show Details** side panel chhupata hai taaki screen badi ho. Har cloud browser ka apna screen
  size hota hai, isliye pages chhote dikh sakte hain.

Screen band ho jaaye to woh wajah batati hai aur **Show It Again** deti hai. Agar Clearcote sirf dekhne de, to Masq
kehta hai *Clearcote let Masq watch this browser, but not drive it*.

**Side panel**

- **Browser**: **Status**, **Location**, **Data used**, **Cost**, **Started**, **When Masq closes** (*Keeps running*
  ya *Ends*), **Masq** (*Holds it (keeps it awake)*, *Connecting* ya *Not connected*) aur copy button ke saath
  **Clearcote id**. Khatam hua browser **Ended** aur **Why** dikhata hai.
- **Data by site**: jin sites par sabse zyada data gaya. Isse dekho ki paisa kahan lag raha hai.
- **Video**: jab record karta hai: *Recording*, *Being made* ya *Ready*, uski length, aur **Save…** / **Share…**.
- **Activity**: Clearcote ne kya log kiya, sabse naya pehle: khule pages, solve hue puzzles, pahunchi limits, agent
  steps. Arrow ise dobara padhta hai.

**Browser kyun khatam hua** (uske page par dikhta hai)

| Kyun | Matlab |
|---|---|
| *Its time ran out* | **Ends after** tak pahuncha. |
| *It sat unused* | **Ends unused** tak pahuncha. |
| *It reached its data limit* | **Data limit** tak pahuncha. |
| *The balance ran out* | Aapka Clearcote balance €0 ho gaya. |
| *Its files passed 1 GB* | Uski files par Clearcote ki limit. |
| *Its connection closed* | Use chalane wale program ne chhod diya (jaise Masq band hua). |
| *Stopped* | Aapne, ya kisi flow ne, use stop kiya. |

### 14.6 Browser ke page par … menu

- **Rename…**: woh naam jo Clearcote browser ke saath rakhta hai.
- **Share a Link…**: ek link jise koi bhi, bina account ke, kholkar browser live dekh sakta hai. **Let them use it**
  se woh usme click aur type bhi kar sakte hain. **Works for**: 15 minute se 4 ghante. **Make Link** copy button aur
  **Open** ke saath link dikhata hai. Sirf chalte browser ke liye.
- **Copy Cookies to a Profile…**: Masq ka **Profile** chuno aur **Copy Cookies** dabao. Cloud browser ki cookies
  profile ki maujooda cookies ke saath jud jaati hain, taaki uske sign-ins is computer par aa jaayein. Sirf us browser ke
  liye jise Masq hold karta hai.
- **Save the Video…**: video is computer par `.mp4` ki tarah save karta hai. **Share the Video…**: use dekhne ka link
  (15 minute se 4 ghante). Dono tab, jab video *Ready* ho.
- **Connect Again**: **Keep running** se start hue us browser ke liye jisse Masq connected nahi hai. Uska page kholne
  par yeh ek baar khud ho jaata hai; woh fail ho to ise use karo.
- **Stop…**: use hamesha ke liye khatam karta hai (14.3).

### 14.7 Cloud logins

Cloud login browser ki cookies aur site storage Clearcote par rakhta hai, taaki use use karne wala agla browser signed
in start ho. Clearcote unhe encrypted rakhta hai, ek login mein 5,000 cookies ya 3.5 MB tak. Masq unhe wapas padh nahi
sakta.

**Banao** **Cloud Logins** tab par **New Cloud Login** se:

1. **Name**: 64 tak letters, numbers, dashes, dots ya underscores (baaki characters dash ban jaate hain).
2. **From a Masq profile** (**Profile** chuno) ya **From a cookie file** (**Choose File…**: Playwright ya
   EditThisCookie ka JSON, ya `cookies.txt`) se copy karo.
3. **Only these sites**: jaise `example.com, accounts.example.com`. `example.com` uske subdomains ko bhi cover karta
   hai. Khaali ho to har cookie copy hoti hai.
4. **Copy Cookies** dabao.

Browser start karte waqt bhi bana sakte ho: **Cloud login → A new cloud login…**, **Save the sign-ins when it ends** on
ke saath. Live screen par haath se sign in karo, phir browser stop karo: sign-ins agli baar ke liye save ho jaate hain.

List har login ka **Name**, **Sites**, **Cookies** aur kab **Saved** hua dikhati hai. **Start Browser** New Cloud
Browser ko us login ke saath chuna hua kholta hai. **…** menu mein **Copy Cookies In…** (aur cookies jodo; **Replace
what it has** unhe badal deta hai) aur **Delete…** (Clearcote uski cookies aur site storage mita deta hai) hain.

Cloud login ke sign-ins Masq profile mein laane ke liye: us login se browser start karo, phir uske page par **Copy
Cookies to a Profile…**.

### 14.8 Agent runs

Agent run ek AI agent ko aapke apne shabdon mein batata hai ki cloud browser mein kya karna hai. Woh kaam karta hai aur
jawab laata hai. **Agent Runs** tab par **New Agent Run** click karo.

1. **What to do**: kaam, 4,000 characters tak. Jaise *Sign in as {{user}} with {{password}}, open Billing and read
   the plan name and the next invoice date.*
2. **Starts at**: pehla page (optional).
3. **What to bring back**: jo bhi chahiye uske liye **Add a Field**, naam aur kind ke saath: **Text**, **Number**,
   **Yes or no** ya **List of text**. Har item ki ek row ke liye **A list of these (one per item found)** tick karo,
   jaise page ka har product. Koi field nahi: agent apne shabdon mein jawab deta hai. **Write JSON Schema** se shape
   khud likh sakte ho (object ya list, 16 KB tak); **Use Fields Instead** wapas le jaata hai.
4. **Secrets**: har password ya code ke liye **Add a Secret** (20 tak). Use ek **name** do, kaam mein jahan woh jaana
   hai wahan `{{name}}` likho, aur uski value. AI ko value kabhi nahi dikhti. Kind **Value** (1,024 characters tak) ya
   **2FA key** (base32 key: Clearcote usse six-digit codes banata hai) hota hai. **Only on (sites)** tay karta hai ki
   woh kahan type ho sakta hai (10 sites tak); khaali ka matlab start page ki site. Jo secret kaam mein use na ho woh
   mana hota hai.
5. **Kaise chalta hai**:
   - **Ask me when it's stuck** (default on): woh rukta hai aur aapke control lene ka intezaar karta hai, sign-in ya
     code ke liye, phir aage chalta hai.
   - **Record a video**.
   - **Country** aur **Cloud login**, browser jaisa.
   - **Most steps**: 1 se 100. Wahan ruk jaata hai.
6. **Start Run** dabao. Run ka page khulta hai.

**Run ka page** agent ke kaam karte waqt live screen dikhata hai. Uska status *Queued*, *Working*, *Needs you*,
*Done*, *Failed*, *Cancelled* ya *Not started* hota hai.

- **Needs you**: *The agent needs you* wajah batata hai. Jo woh nahi kar sakta (sign-in, code) woh screen se karo, phir
  **I'm Done** dabao: agent aage chalta hai. Masq screen na dikha sake to **Take Control in Your Browser** uske liye
  Clearcote ka page kholta hai.
- **Cancel Run** agent ko wahin rok deta hai. Woh baad mein aage nahi chal sakta; jo kar chuka woh kiya hua rehta hai.
- Khatam hone par: copy button ke saath **Answer** (list ke liye table, ek item ke liye rows), **In words** jab usne
  text bhi likha, aur usne jo steps liye unki list. Poora na hone par note batata hai: site ne block kiya, use kuch
  chahiye tha jo diya nahi gaya, ya steps khatam ho gaye.
- Side panel mein **Status**, **Started**, **Cost**, **Steps**, **Run id**, aur **Open Its Browser** hain.

**Kharch.** Run ka bill uske browser ke data (€1 per GB) aur AI ke kaam ka lagta hai, un prices par jo Clearcote aapke
dashboard mein dikhata hai. Kharch end mein gina jaata hai. Jo run Clearcote 5 minute mein start na kar paaye (*Not
started*) uska bill nahi lagta.

### 14.9 Cloud browsers par flows

Flow (Part 7) profiles aur phones ke saath chalte hue cloud browser par bhi chal sakta hai.

1. Pehle cloud browser start karo (14.4). Run ke liye Masq khud start nahi karta.
2. Flow **Run** karo. Jab koi cloud browser chal raha ho, Run sheet **Profiles** (aur **Phones**) ke neeche **Cloud
   Browsers** dikhati hai, har ek ki IP kahan hai uske saath. Unhe tick karo. Button par likha hota hai, jaise, **Run on
   2 Cloud Browsers**.
3. Flow cloud browser ke front tab mein chalta hai, Masq ke usse connection ke through. Ise **Cloud Browsers** mein
   browser ki live screen par dekho. Masq ka apna insaan jaisa mouse aur typing use hota hai.
4. Baad mein browser chalta rehta hai. Sirf **Close the browser** step use khatam karta hai, aur woh use hamesha ke liye
   khatam karta hai.

Kaunse cloud browsers flow chala sakte hain: chalte hue jo Masq ne start kiye, ya kahin bhi **Keep running** ke saath
start hue (Masq unse dobara connect karta hai). Baaki list mein grey hote hain, wajah ke saath: unka status, ya *Started
outside Masq*.

Cloud browsers kya nahi kar sakte: flow **record** karna, page par element ya jagah **pick** karna, aur **schedules**
(schedule sirf profiles mein chalta hai; cloud browser temporary hai). Yeh kaam profile mein karo, phir flow cloud
browsers par chalao. Saved logins profiles ke hote hain, isliye cloud browser ke paas koi nahi. **Stop All** cloud
browser par chalta flow nahi rokta.

### 14.10 Kharch, limits aur Masq band karna

- **Price**: cloud browser jitna data use kare uska €1 per GB, uski home-internet IP samet. Time free hai. Agent runs
  mein AI ka kaam judta hai.
- **Balance**: browser start hone ke liye account par €0.50 chahiye, aur balance €0 hone par har chalta browser stop
  ho jaata hai. **Add Funds** se paise daalo.
- **Paise bachao**: **Block ads**, **Data limit**, aur data kahan ja raha hai dekhne ke liye **Data by site** panel.
- **Kitne**: ek New Cloud Browser mein 20 tak. Clearcote ek account par ek saath 75 chalne deta hai; wahan pahunchne
  par Masq batata hai.
- **Fail hue launches** Masq dobara start karta hai (14.4). Jo browser Masq ne start kiya par usse connect nahi ho
  paaya, woh stop kar diya jaata hai, taaki bekaar pada bill na banaye.

**Masq band hone par**, usne jo bhi cloud browser start kiya woh uske saath khatam hota hai, jab tak woh **Keep running
when Masq closes** ke saath start na hua ho. Woh time khatam hone tak ya aapke stop karne tak chalta rehta hai, aur
jitna data use kare uska kharch hota rehta hai. Masq mein uska page phir kholo to Masq khud usse dobara connect ho
jaata hai. Masq ke bahar start hua browser chhua nahi jaata.

## Part 15. Clean Up

Sidebar → **Storage** → **Clean Up**. Ye page dhoondhta hai ki Masq kya rakhe hue hai jo koi use nahi karta, aur use
groups mein dikhata hai, har cheez kitni jagah leti hai uske saath. Aapke liye kuch tick nahi hota, aur jab tak aap
tick karke **Delete…** nahi dabate kuch delete nahi hota; woh ek baar aur poochta hai.

**Unused for** (upar right): *a week*, *a month* (default), *3 months*, *6 months* ya *a year*. Profiles, flows,
schedules aur proxies tab unused gine jaate hain jab itne time se kisi ne unhe use nahi kiya. **Look Again** dobara
dekhta hai.

| Group | Isme kya hai | Delete karne se kya hota hai |
|---|---|---|
| **Browsers** | Download kiye browsers (AliasMode Chromium ya Firefox, CloakBrowser, Clearcote) jo koi profile use nahi karta. | Uske saare builds delete. Masq har start par use download nahi karta; jab koi profile use phir use kare, uska pehla launch (ya agla start) use download karta hai. |
| **Browser caches** | Har profile ka pages aur pictures ka cache, sabse bada pehle, profile use mein ho ya nahi. | Sirf cache delete. Sign-ins, cookies, history aur saved logins rehte hain; browser chalte chalte cache phir bhar leta hai. Har baar profile band hone par ye apne aap ho, iske liye Settings → Browsers (6.2) dekho. Aksar sabse zyada jagah yahi. |
| **Profiles** | Chuna hua time se na khula na usme kuch chala, aur kisi schedule, Run Plan ya warm-up mein nahi. Line batati hai last kab use hua aur kitne saved accounts aur logins hain. | Trash mein jaata hai, saved accounts aur logins ke saath, jaise profiles page ka **Delete**. |
| **Flows** | Chuna hua time se na chala na badla, aur koi schedule, Run Plan ya doosra flow (Run flow step) use start nahi karta. | Flow aur har profile ki uski values delete. Purane runs history mein rehte hain. |
| **Schedules** | Ab nahi chalega: beeta hua one-time schedule, jiska flow, plan ya saare profiles delete ho gaye, ya band hai aur chuna hua time se nahi chala. | Schedule delete. |
| **Proxies** | Aapki proxy list mein, par kisi profile, phone ya flow step mein nahi; last check fail hua, ya chuna hua time pehle add hua. Jab tak kisi flow mein **Change proxy** step random spare proxy leta hai, sirf fail wale dikhte hain. | List se nikal deta hai. |
| **Extensions** | Library mein, par koi profile load nahi karta. | Library se delete. |
| **Groups** | Jin groups mein koi profile nahi. | Group delete (koi profile delete nahi hota). |
| **Leftover files** | Un profiles ke folders jo ab Masq mein nahi, aur beech mein ruka CloakBrowser download. | Folders Trash mein; adhoora download delete. |

**Kabhi nahi dikhta:** jo abhi khula ya busy hai (khula browser, chalta flow ya warm-up, sync), jo browser koi profile
use karta hai, aur pichhle ek ghante mein badli files (ban raha ya restore ho raha profile).

**Har cheez alag se jaati hai.** Agar ek nahi ja sakti (beech mein uska profile khul gaya, koi browser abhi usse chal
raha hai), baaki phir bhi jaati hain, aur page batata hai kya reh gaya aur kyun. Backup ya restore chalte waqt Delete
mana hai.

**Khali hui jagah.** Neeche ka notice batata hai kitni jagah khali hui. Profiles aur leftover folders Trash mein jaate
hain, isliye unki jagah Trash khali karne par wapas milti hai.

---

## Part 16. Search Traffic: automated search, clicks aur analytics

Sidebar → **Automations** → **Search Traffic**. Search Traffic campaigns **Google, Bing, DuckDuckGo, Yahoo, aur Brave**
par keywords search karte hain, results page par aapki site dhoondhte hain, insaan jaise pointer input se click karte
hain (ya sirf impressions lete hain), landing aur internal pages browse karte hain, proxies safely rotate karte hain,
aur honest click aur rank analytics dikhate hain.

Har campaign ek standard Masq flow (`kind: "search_boost"`) banta hai, isliye **Run Plans**, **Schedules**, **Telegram
alerts**, **Trash & Restore**, **Automation API / MCP**, aur **`.masqflow.json` import/export** sab apne aap chalte
hain.

> **Poori deep-dive guide:** [SEARCH_TRAFFIC.hinglish.md](SEARCH_TRAFFIC.hinglish.md) · [English](SEARCH_TRAFFIC.md) —
> paanchon presets, har exact default, 16 localized country/timezone mappings, rich CSV columns, JSON/CSV remote sync,
> SQLite tables, RPC methods, webhook payloads aur troubleshooting.

![Search Traffic campaign shuru se aakhir tak kaise chalta hai](images/search-traffic-overview.hinglish.png)

### 16.1 Quick walkthrough (Simple)

1. **New Campaign** dabao (ya preset chuno: **Organic CTR**, **Impression warmup**, **Mobile IP rotate**, **Local SEO**,
   ya **Multi-engine discovery**).
2. **Target & search** mein apna **Target domain** daalo (`example.com`, ya wildcard `example.com/blog/*`).
3. **Click policy** ko **Strict human** par rehne do taaki sirf real pointer clicks hi organic CTR mein count hon.
4. **Keywords** mein **Type list** chuno aur 2–5 keywords daalo (ek line mein ek, comma ya semicolon se; `#` se comment).
5. **Save** dabao, **Run…** par click karo, aur ek warmed-up visible profile chuno. Browser window saamne khuli rakho
   (minimized ya headless mat rakho).
6. **Analytics** tab khol kar **Live DB** SQLite events (`search_events`) dekho, ya CSV/JSONL log files load karo.

### 16.2 Simple se advanced tak

| Goal | Kya set karein |
|---|---|
| Nayi site ko bina click ke warm up karna | **Impression warmup** preset (`impression_only`, `max_pages: 5`, `mix_natural_queries: true`). |
| Daytime business hours mein regional SEO | **Local SEO** preset, `proxy_country` (jaise `US`, `IN`, `GB`, `DE`), `localize_engine: true`, GSC **Queries.csv** import, aur **Active hours** (`09:00-20:30` — us desh ki DST-aware IANA timezone mein). |
| 5–10 profiles saath chalana bina duplicate keywords | **Use shared queue** ON rakho (SQLite `search_leases`, har run aur round par auto-scoped taaki Repeat runs takraayein nahi), **Daily click budget** + **Ramp daily %** (`40` clicks, `25%`/day) lagao, aur rich CSV do (`keyword,target_url,weight,max_clicks,max_impressions,engine,country,lang,tags,enabled`). |
| Har keyword par mobile 4G/5G IP & fingerprint rotate | **Mobile IP rotate** preset (`proxy_mode: "ip"`, `rotate_per_keyword: true`, `verify_ip_change: true`, `rotate_fingerprint: true`, `clear_on_seed_rotate: true`, `proxy_fail_policy: "pause_and_alert"`). |
| API ya spreadsheet se live keywords sync | `keyword_sync_url` mein `http(s)` URL daalo (JSON array, `{ "keywords": [...] }`, RFC 4180 CSV, ya plain text — rounds ke beech auto re-sync hota hai). |
| Live alerts aur custom steps | **Telegram alerts** (**Settings → Telegram**) ya **Webhook URL** ON karo. Steps badalne ke liye campaign menu se **Open as Flow** dabao. |

### 16.3 Analytics, Trash aur stealth reminders

![Click policy aur honest analytics classification](images/search-traffic-click-honesty.hinglish.png)

- **Analytics** **organic human clicks** ko `js_fallback` aur `direct_fallback` se alag dikhata hai, saath mein rank
  buckets (`#1`, `#2–3`, `#4–10`, `#11+`, `Not found`), keyword trends, engine/proxy breakdowns, live proxy cooldowns,
  **Export CSV** aur **Clear DB**.
- **Campaign delete karne par** woh, uske schedules, aur per-profile data **Trash** mein jaate hain (restore kar sakte
  ho). Trash empty ya permanent delete karne par uske `search_events` aur `search_leases` bhi delete ho jaate hain.
- **Stealth:** Input procedural motor physics (`runner/hands.py`, `v0.4.44` Windows frame-pacing fix samet), read-only
  scroll planning (`hands.wheel`), aur neutral DOM markers use karta hai. Clean residential/mobile proxies ko
  timezone/locale/DNS/WebRTC se match karke windows visible rakho.

### 16.4 Ask AI Advisor (follow-up sawaalon se auto-configure)

Search Traffic editor ke top bar mein **Ask AI** dabao — AI aapse follow-up sawaal poochta hai (domain age, region,
proxies, scale, risk) aur validated settings seedha draft mein config karta hai, **Before → After diff**, rationale,
warnings aur **Undo these changes** ke saath.

![Ask AI Advisor: sawaalon se auto-configured campaign tak](images/search-traffic-ai-advisor.hinglish.png)

**Settings → AI ke saare options** ke saath chalta hai: Claude, OpenAI, Google Gemini, xAI Grok, DeepSeek, Mistral,
Groq, OpenRouter, Custom APIs, local **Ollama / LM Studio** (strict local — online fallback kabhi nahi), backup
chains, aur **Claude chat (MCP)** (copy/paste ya live MCP tools `masq_get_search_traffic_schema` aur
`masq_save_search_campaign`). Poori detail: [SEARCH_TRAFFIC.hinglish.md Section 11](SEARCH_TRAFFIC.hinglish.md#11-ask-ai-advisor-follow-up-sawaalon-se-auto-configure).
