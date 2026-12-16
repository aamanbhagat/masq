# Masq mein sign-up: ek profile, ek site par ek account, apne hi email se

> **Bhasha:** Hinglish · [English version](SIGNUPS.md)

16 December 2026 tak (Masq 0.4.32).

## Saaransh

Masq ek profile ke liye kisi site par account bana sakta hai, us profile ke apne email aur apni details se. Woh har
screen ko waise padhta hai jaise ek insaan padhta hai: sign-up button dhoondhta hai, form bharta hai, inbox se sahi
mail chunta hai, code type karta hai ya link kholta hai, plan aur welcome tour skip karta hai, aur login save karta
hai. Har site ka sign-up alag order mein hota hai (pehle email, baad mein password, beech mein code, ya bina password
ka magic link), isliye Masq koi fixed script nahi chalata, har screen ko jaise aaye waise dekhta hai. Jab samajh na
aaye ki kya karna hai, to woh AI se pooch sakta hai (Claude, ChatGPT, Gemini ya jo bhi aap add karein), aur jo kaam
sirf aapko karna chahiye us par aapke liye ruk jaata hai.

Yeh aapke apne accounts ke liye hai, un sites par jo aap use karna chahte hain. Bahut saare account ek saath banane ke
liye nahi hai. [Hamesha lagu rehne wale rules](#hamesha-lagu-rehne-wale-rules) band nahi kiye ja sakte.

## Contents

- [Hamesha lagu rehne wale rules](#hamesha-lagu-rehne-wale-rules)
- [Pehle sign-up se pehle](#pehle-sign-up-se-pehle)
- [Sign-up shuru karna](#sign-up-shuru-karna)
- [Har screen par kya hota hai](#har-screen-par-kya-hota-hai)
- [Jab atak jaaye: AI](#jab-atak-jaaye-ai)
- [Accounts page](#accounts-page)
- [Flows mein sign-up: Accounts ke saat steps](#flows-mein-sign-up-accounts-ke-saat-steps)
- [Settings → AI: doosre AI](#settings--ai-doosre-ai)
- [Settings → Sign up](#settings--sign-up)
- [Problem aur kya karein](#problem-aur-kya-karein)
- [Kya abhi check nahi hua](#kya-abhi-check-nahi-hua)

## Hamesha lagu rehne wale rules

| Rule | Matlab |
| --- | --- |
| Har profile mein ek site par ek account | Jis profile ka kisi site par pehle se account hai, uska wahan dobara sign-up nahi hota. Woh login karta hai, ya skip karta hai. |
| Ek Sign up run mein ek profile | Sign up step wala run ek hi profile par chalta hai. Kai profiles ke liye har ek ka alag run shuru karein. |
| Ek site par din mein zyada se zyada 3 naye account | Aapke saare profiles milakar, pichhle 24 ghante mein. |
| Sirf profile ki apni details | Naam, birthday aur email profile ki Sign-up details se aate hain. Masq kabhi naam ya birthday nahi banata, temp-mail use nahi karta, aur Gmail ke dot ya plus trick bhi nahi. |
| Phone number, card ya ID check par aapke liye rukta hai | Masq yeh kabhi nahi bharta. Account **Needs you** ho jaata hai aur run ruk jaata hai, taaki aap khud kar sakein. |
| Kuch sites par kabhi sign-up nahi | Social networks, review aur rating sites, email providers, dating sites, gambling sites, aur referral ya bonus sign-up (jis link mein referral code ho). |
| Buttons jo kabhi nahi dabata | Buy, Pay, Upgrade, Start free trial, Add card, Invite, Allow notifications, Connect, Delete jaise. |

## Pehle sign-up se pehle

1. **Profile ki Sign-up details bharein.** Profile kholein, **Logins** tab mein **Sign-up details** dekhein.
   - **First name**, **Last name**: site par jo naam dikhana hai.
   - **Birthday**: sirf un sites ke liye jo poochti hain. Profile 18 se kam ka ho to Masq warning deta hai. Jo site
     zyada umar maange, wahan run ruk jaata hai.
   - **Username**: jo aapko chahiye. Site bole ki le liya gaya hai, to Masq aapke naam ke kareeb ke doosre try karta hai.
   - **Email**: jahan code aur link aayenge.
2. **Chunein ki Masq email kaise padhe.**
   - **Gmail in this profile** (aam taur par yahi). Profile mein ek baar haath se Gmail mein sign in karein. Masq us
     profile ke browser mein naya tab kholkar Gmail kholta hai, site ka mail search karta hai aur insaan ki tarah kholta
     hai. Kuch bhi padhne se pehle check karta hai ki Gmail mein dikh raha account profile ka hi address hai.
   - **An IMAP mailbox**: Outlook, Yahoo, apne domain wagairah ke liye. Server (jaise `imap.mail.yahoo.com`), port
     (993), user aur **app password** dein (account ka normal password nahi; mail provider ki security settings mein
     banayein). **Through the profile's proxy** on rehne dein, taaki mailbox ko bhi wahi IP dikhe jo browser ka hai.
3. **Optional: Settings → AI mein ek AI add karein**, taaki atka hua sign-up usse pooch sake. AI na ho to Masq aapke
   liye ruk jaata hai.
4. **Optional: Settings → Sign up dekh lein.** Zyada tar logon ke liye defaults theek hain.

## Sign-up shuru karna

**Accounts page se:** Automations → **Accounts** → **Sign up on a site**.

1. Site likhein: uska home page (`example.com`) ya sign-up page (`https://example.com/join`).
   Kai sites ke liye beech mein comma lagayein, 20 tak: `example.com, other.org, third.net`. Yeh ek hi run mein ek ke
   baad ek hoti hain, beech mein thoda ruk kar, aur jo site aapke liye ruke woh baaki ko nahi rokti.
2. **Ek profile** chunein. Jin profiles ka us site par pehle se account hai, woh chune nahi ja sakte.
3. Options:
   - **Email**: profile ka apna (Sign-up details se), Gmail in this profile, ya IMAP mailbox.
   - **If it already has an account there**: *Finish it, or log in* (default), *Do nothing*, ya *Stop with an error*.
   - **Wait for each mail up to**: khaali matlab Settings → Sign up wala time (300 second).
   - **Use Continue with Google when offered**: sirf tab jab button profile ke apne Google account se bina password
     ya check ke sign in kare. Warna Masq email use karta hai.
   - **Look round the site first**: sign-up page se pehle site par chhota sa insaani visit.
   - **Close tutorials afterwards**: account banne ke baad welcome tour aur "what's new" boxes skip karta hai.
4. **Start Sign-up** dabayein. Account turant Accounts page par dikhta hai aur chalte-chalte uska status badalta hai.

**Telegram se:** `/signup example.com Shop 1` "Shop 1" naam ke profile ka sign-up karta hai. Kai sites comma se, bina
space ke: `/signup example.com,other.org Shop 1`. `/accounts` accounts ki list deta hai. Jab sign-up ko aapki zaroorat
ho, bot **Do it**, **I'll do it** aur **Stop** buttons ke saath message bhejta hai.

**Flow se:** **Sign up** step, ya **Sign up on several sites** (group **Accounts**) add karein. Dekhein [Accounts ke saat steps](#flows-mein-sign-up-accounts-ke-saat-steps).

## Har screen par kya hota hai

Masq page dekhta hai, tay karta hai ki kaunsi screen hai, us screen ka kaam karta hai, aur check karta hai ki page
aage badha.

| Screen | Masq kya karta hai |
| --- | --- |
| Home page | Sign-up button kai shabdon aur bhashaon mein dhoondhta hai (Sign up, Join us, Create account, Get started, Konto erstellen, S'inscrire, Registrarse aur bahut). Menu mein chhupa ho to menu kholta hai. |
| Pop-up | Cookie banner accept karta hai. Newsletter, discount aur "what's new" boxes sabse "mana" wale button se band karta hai (Skip, Not now, No thanks, Close). Newsletter box kabhi nahi bharta. |
| Sign-up form | Har box us cheez se bharta hai jiske liye woh hai: email, naam, username, password, birthday (ek box, teen dropdown ya date picker), country (proxy ki country se). Terms aur "I am over 18" tick karta hai, marketing wale untick, referral box khaali chhodta hai. Phir aage jaane wala button dabata hai. |
| Password | Site ke rules ke hisaab se 16 character ka mazboot password banata hai, aur **button dabane se pehle save karta hai**, taaki run usi waqt ruk bhi jaaye to password kho na jaaye. |
| Email code | Mail ka intezaar karta hai, use check karta hai, code padhta hai (number, letters, ya `apple-river-stone` jaise shabd) aur type karta hai, har figure ke alag box wale layout mein bhi. |
| Check your email | Mail ka intezaar karta hai aur uska confirm ya magic link usi browser mein kholta hai. |
| Email pehle se use ho chuka | Saved password ho to login karta hai. Na ho to Log in → Forgot password par jaakar reset mail se account le leta hai. |
| Plan chunein | Free plan ya Skip chunta hai. Kabhi paid plan ya trial nahi. |
| Onboarding sawaal | Skip ho to dabata hai. Warna "Prefer not to say" ya "Other" chunta hai (na ho to pehla), aur aage. Jis sawaal mein likhna pade, woh AI ke paas jaata hai. |
| Phone, card ya ID check | Aapke liye rukta hai. |
| Done | Kaha ho to tutorials band karta hai, phir account **Verified** (email confirm) ya **Created** save karta hai. |

**Sahi mail kaise pakka karta hai.** Mail tabhi use hota hai jab har check pass ho:

- woh us button ke baad aaya jo mail bhejta hai;
- profile ke address par bheja gaya;
- site ke apne domain se hai, ya site ka naam leta hai, ya us hosted sign-up service se hai jo site use karti dikhi
  (Auth0, Amazon Cognito, Okta, Clerk, Stytch, Firebase, Supabase, WorkOS, Descope, Kinde, FusionAuth, Microsoft Entra);
- sign-up mail jaisa padhta hai (code, verify link, "welcome");
- Masq ne pehle use nahi kiya.

Masq woh code padhta hai jo ubhar kar dikhe (bada ya bold, "your code" jaise shabdon ke paas, subject mein), aur order
number, saal, phone number aur footer ka text chhod deta hai. Do code barabar lagein to AI se poochta hai. Woh band ho
to andaza lagane ki jagah aapke liye rukta hai. Jo mail chhoda, woh run ke log mein wajah ke saath likha hota hai.

**Safai.** Jo mail Masq ne use kiya woh read mark aur archive ho jaata hai (Settings → Sign up → Tidy used mails).

**Site yaad rakhna.** Sign-up chal jaaye to Masq site ki screens ka order yaad rakhta hai (jaise email → code → details →
onboarding). Us site par agla sign-up jaanta hai kya aane wala hai. Settings → Sign up mein inki list hai, aur wahan se
kisi site ka route bhula sakte hain.

## Jab atak jaaye: AI

Screen "atki" tab hai jab Masq ke rules ko dabane layak kuch na mile, ya dabane ke baad page na badle. Tab:

1. Agar AI ne pichhle kisi sign-up mein yahi screen theek ki thi, to Masq wahi dobara karta hai (seekhe hue fix).
2. Warna Settings → AI mein **Sign up** ke liye chuna AI poocha jaata hai. AI ko screen ka description numbered
   elements ke saath aur uski picture milti hai. Password kabhi nahi dikhte, sirf yeh ki box bhara hai ya nahi. AI ek
   action batata hai: dabao, type karo, chuno, tick karo, scroll, peeche jao, ruko, code lo, link kholo, pop-up band
   karo, ho gaya, ya "insaan chahiye".
3. Karne se pehle Masq jawab check karta hai. Never-press list ka button kabhi nahi dabata, aur profile ki apni
   details ke alawa kuch type nahi karta.

**When a sign-up gets stuck** (Settings → Sign up):

| Choice | Kya hota hai |
| --- | --- |
| **Automatically** (default) | AI jo kahe Masq woh karke aage badhta hai. |
| **Ask me first** | Run ruk jaata hai. Accounts page, run ka page aur Telegram dikhate hain kya atka hai aur AI ka idea, **Do it**, **I'll do it** aur **Stop** ke saath. *I'll do it*: profile ke browser mein woh screen khud poori karein, phir **Resume** dabayein. |
| **Off** | AI kabhi nahi poocha jaata. Account **Needs you** ho jaata hai. |

Limits: **Times per sign-up** (default 8) aur **AI spend per sign-up** (default 0.20 US dollar, Settings → AI mein di
gayi prices ke hisaab se). **Never send mail text to the AI** mail ka content AI se door rakhta hai; tab jo mail Masq
khud na padh sake, us par aapke liye rukta hai.

## Accounts page

Automations → **Accounts** mein har woh account hai jo Masq ne banaya ya paaya, har profile ka.

| Column | Kya dikhata hai |
| --- | --- |
| Site | Site, email ya username, aur 2FA secret save ho to ek nishaan. |
| Profile | Kiska account hai. |
| Status | **Working** (sign-up chal raha hai), **Created**, **Verified** (email confirm), **Existing** (pehle se tha), **Needs you**, **Failed**. |
| Health | Pichhle check se: logged in, logged out ya locked. |
| Country, Created | Kaunsi exit country use hui, aur kab. |

**Needs you** ya **Failed** row mein likha hota hai kyun, kis screen par, aur AI ka idea, **Open in the Profile** ke saath.

Har row ka menu:

- **Show Login…**: username, password aur 2FA code. Band karte hi phir chhup jaate hain.
- **Open in the Profile**: profile ko site par start karta hai.
- **Check**: profile mein site kholkar batata hai ki abhi bhi logged in hai ya nahi.
- **Log In**: saved login se login (aur 2FA code, agar saved hai). Password reject ho to email se reset kar sakta hai.
- **Delete…**: **Delete Account and Login** saved password bhi hatata hai, **Keep the Login** use rakhta hai. Yeh sirf
  Masq ka record hatata hai. Site par account rehta hai.

**Export CSV** list save karta hai **passwords ke saath**, isliye file safe jagah rakhein aur kaam ho jaaye to delete
kar dein. Search box, profile filter aur status filter list chhoti karte hain. Sidebar ka number un accounts ka hai jinhe
aapki zaroorat hai.

Passwords aur 2FA secrets profile ke saved logins mein rehte hain, jo encrypted hain (Logins tab jaise). Backup mein
accounts bhi jaate hain. Profile delete karne par uske accounts bhi delete hote hain.

## Flows mein sign-up: Accounts ke saat steps

Saaton flow editor ke **Accounts** group mein hain. Yeh profile ke apne browser mein chalte hain (phone ya cloud
browser par nahi).

| Step | Kya karta hai | Settings | Kahan save |
| --- | --- | --- | --- |
| **Sign up** | Upar wala poora sign-up. | Site; Email (profile / IMAP); Pehle se account ho to (resume / fail / skip); Continue with Google; Pehle site ghoomna; Tutorials band karna; Har mail ka intezaar. | `account` (site, email, username, status) |
| **Sign up on several sites** | List ki har site par wahi (20 tak), ek ke baad ek, beech mein ruk kar. Jo site ruke woh baaki ko nahi rokti. | Sites; Sign up wale hi options (pehle se account ho to default: agli site); Pause between sites (khaali: random 30-90 s). | `accounts`: list, har site ki ek, site, status, email, username aur error ke saath (password nahi) |
| **Log in** | Saved login se login, 2FA ke saath. | Site; Password reject ho to (email se reset / fail); Tutorials band karna. | `account` |
| **Get email code** | Site ke mail ka intezaar karke code ya link padhta hai. Jab aapke apne steps ne code bhejwaya ho tab use karein. | Site; Kind (auto, digits, letters, words, link); Kab se ke mail (is step se / pichhle N minute); Wait; Box mein bharna; Mailbox. | `code` |
| **Get 2FA code** | Saved 2FA secret se abhi ka code, code box ho to usme type. | Site; Box mein bharna. | (jo naam dein) |
| **Check account** | Kya profile abhi bhi site par logged in hai? | Site. | `health`: `logged_in`, `logged_out`, `needs_verification` ya `locked` |
| **Close tutorials** | Kuch der tak tours, "what's new" boxes aur checklists skip karta hai. | Seconds. | kitne band kiye |

Example: sign-up karo, phir account mein kuch karo.

```
1. Sign up          site: example.com           → account
2. If               {{account.status}} is "verified"
3.   Go to          https://example.com/settings
4.   …
```

Example: kuch sites par sign-up, phir dekho kya hua.

```
1. Sign up on several sites   sites: example.com, other.org, third.net   → accounts
2. Loop                       For each item in a list: {{accounts}}, put each item in: item
3.   Log                      {{item.site}}: {{item.status}} {{item.error}}
```

Example: aapka apna form code bhejta hai, Masq use bharta hai.

```
1. Go to            https://example.com/login
2. Type             {{logins["example.com"].username}} into Email
3. Click            Send code
4. Get email code   site: example.com, fill it in: on
```

## Settings → AI: doosre AI

Claude waisa hi hai. **Other AIs** ke neeche **Add an AI** se OpenAI (ChatGPT), Google Gemini, xAI Grok, DeepSeek,
Mistral, Groq, OpenRouter, Ollama (isi computer par), LM Studio (isi computer par), ya **Custom** add hota hai.

- Har AI ka naam, address (jaane-maane walon ka fixed, Custom aur local ka aapka), key, model (**List** dabakar models
  laayein, ya type karein) aur optional prices per million tokens (spend cap ke liye).
- **Custom** yeh bhi poochta hai ki woh kaise **bolta** hai (OpenAI jaisa, jo zyada tar gateways aur local servers
  karte hain, ya Anthropic jaisa) aur **extra headers** (har line mein ek, `Name: value`).
- **Test** ek chhota sawaal bhejta hai: key chalti hai ya nahi, AI JSON de sakta hai aur picture padh sakta hai ya nahi,
  aur kitna time laga. Badlaav rakhne ke liye **Save** dabayein.

**Which AI does what** har kaam ke liye AI chunta hai: **Sign up** (atki screen ka helper), **Ask AI step**, **Persona
packs**, aur **AI flow maker** (Claude, ya koi AI jo OpenAI jaisa bolta hai: neeche dekhein).

**If it fails, try** backup list hai. Jab chuna hua AI key reject kare, rate-limit ho, credit khatam ho ya na mile, to
agla try hota hai. Jis request ko AI galat bataye, woh doosre par dobara nahi bheji jaati.

Keys kabhi logs ya error messages mein nahi likhi jaatin.

### Isi computer par AI (Ollama)

Apne Mac ya PC par chalne wala model free hai aur kuch bhi computer se bahar nahi jaata. Masq ke tests mein 16 GB Apple
M4 par **Qwen3.5 9B** (`qwen3.5:9b`, 7.6 GB download) chala:

- **Ask AI step:** har tarah ka jawab sahi aaya, 1–2 second mein (window ki picture dikhane par lagbhag 10).
- **Atke sign-ups:** page ka text padhkar 6 practice runs mein se 5 mein screen aage badhai, lekin screen ki picture
  bhi dikhane par sirf 6 mein se 2 (aur 4 guna dheere). Isliye sign-up helper local AI ko sirf page ka text bhejta hai;
  uske baad wale online AI ko picture milti hai. **Sign up** job ke **If it fails, try** mein Claude ya koi online AI
  rakho, taaki atke sign-up ko doosri raay mil jaaye.
- **Memory:** load rehte 8–10 GB leta hai, isliye 16 GB computer par iske saath sirf 2–3 profiles khule rakho. 5 minute
  koi sawaal na aaye to Ollama memory chhod deta hai; agla sawaal use phir load karta hai (kuch second).

Set up karne ke liye:

1. Ollama install karo (ollama.com, ya Mac par `brew install ollama`) aur chalta rakho: Ollama app, ya
   `brew services start ollama`, jo login par bhi start karta hai.
2. Model download karo: `ollama pull qwen3.5:9b`.
3. Poori screen padhne ki jagah do. Zyada computers par Ollama default mein sirf 4,096 tokens padhta hai, aur picture
   ke saath sign-up screen isse badi ho sakti hai. Ya to Ollama app ki settings mein **Context length** 16k karo, ya
   16k wala naam banao (koi naya download nahi):
   ```
   printf 'FROM qwen3.5:9b\nPARAMETER num_ctx 16384\n' > Modelfile
   ollama create qwen3.5:9b-16k -f Modelfile
   ```
4. **Settings → AI → Add an AI** mein **Ollama** chuno, model `qwen3.5:9b-16k` (ya app mein context length set kiya
   ho to `qwen3.5:9b`), **Test** dabao, phir **Save**. **Which AI does what** mein use chuno.
5. Jab use nahi kar rahe, use off karo: **Settings → AI → Ollama on this computer → On**. Off Ollama band karke uski
   memory turant khaali karta hai (Homebrew install mein login par start hona bhi band); On use lagbhag ek second mein
   phir chalu karta hai. Off rehte, jo step use use karta hai woh *Is Ollama on?* ke saath fail hota hai.

Masq local AI (Ollama, LM Studio) se jaldi wale jawab **pehle soche bina** maangta hai: sign-up helper hamesha, aur
**Ask AI** jab uski thinking **Low** par ho. Chhote models der tak sochte hain, aur sochna jawab ki lambai mein ginta
hai. Jo bhi AI poora jawab sochne mein laga de, use ek baar bina soche phir poocha jaata hai.

### Flow mein AI chunna

Har AI step (Ask AI, Sign up, Sign up on several sites, Log in, Get email code, Check account) mein **Which AI** hai,
aur Flow settings → How it runs mein poore flow ke liye ek:

| Choice | Step kya use karta hai |
| --- | --- |
| **The flow's choice** (step ka default) | Flow ka **Which AI**. |
| **As in Settings → AI** (flow ka default) | Settings → AI mein us kaam ke liye chuna AI, phir backups. |
| **On this computer (local)** | Sirf Ollama, LM Studio, ya localhost address wala Custom AI. **Kabhi online AI nahi**, backup mein bhi nahi. |
| **Online (API)** | Sirf Claude aur internet address wale AIs. |
| **Naam se ek AI** | Pehle wahi AI, phir usi tarah ke backups (local ke baad local, online ke baad online). |

Jab choice ko koi AI nahi milta, step batata hai kya add karna hai (jaise "it is set to use an AI on this computer,
and none is set up"): sign-up aapke liye rukta hai, Ask AI step fail hota hai.

### Local AI par AI flow maker

Flow editor ke AI panel mein **Browser** ke neeche **AI** choice hai: Claude, ya Settings → AI ka koi bhi AI jo OpenAI
jaisa bolta hai (Ollama, LM Studio, OpenRouter aur baaki). **Which AI does what → AI flow maker** usual AI set karta hai.
Local AI ko edit ke exact forms ek worked example ke saath bataye jaate hain, bina pehle soche poocha jaata hai, aur
page ki picture kabhi nahi dikhayi jaati (woh page ka text padhta hai).

Sirf flow maker ki instructions lagbhag 15,000 tokens hain, isliye 16k model mein jagah nahi bachti. Iske liye 64k naam
banayein (koi extra download nahi; Qwen3.5 lambi length par bhi kam memory leta hai, Masq ke test mein lagbhag 8 GB):

```
printf 'FROM qwen3.5:9b\nPARAMETER num_ctx 65536\n' > Modelfile
ollama create qwen3.5:9b-64k -f Modelfile
```

Phir Settings → AI mein ise ek aur Ollama AI ki tarah add karein (model `qwen3.5:9b-64k`), aur panel mein ya AI flow
maker job ke liye chunein.

Kya ummeed rakhein: Masq ke do test runs mein (*meri di hui phrase Google par search karo aur pehle 10 results save
karo*, bina khule browser ke), Qwen3.5 9B ne 2–3 minute liye. Dono baar search wala hissa sahi bana (kholo, type karo,
Enter dabao, ruko), par uske 11–12 mein se lagbhag 5 edits form ki wajah se reject hue aur dobara bheje gaye. Ek baar
usne faltu step joda; doosri baar results ke Scrape steps bina fields ke chhod diye. Simple steps achhe bante hain; zyada
settings wale steps (Scrape, loops, Ask AI) check karne ya haath se poore karne padte hain. Chat ka pehla jawaab sabse
zyada time leta hai, kyunki model instructions padhta hai. Claude behtar flows banata hai; local AI tab use karein jab
kharcha ya privacy zyada maayne rakhe, jo banaya woh padhein, aur Save se pehle try karein.

## Settings → Sign up

| Setting | Default | Kya karta hai |
| --- | --- | --- |
| When a sign-up gets stuck | Automatically | Dekhein [AI](#jab-atak-jaaye-ai). |
| Times per sign-up | 8 | Ek run mein AI zyada se zyada kitni baar poocha jaaye. |
| AI spend per sign-up | 0.20 | US dollar mein. Khaali: koi limit nahi. |
| Never send mail text to the AI | off | Mail ka content aapke computer par hi rehta hai. |
| Use Continue with Google | on | Sirf profile ke apne Google account ke liye, password ke saath kabhi nahi. |
| Look round the site first | on | Sign-up page se pehle chhota visit. |
| Wait for each mail up to | 300 s | Uske baad sign-up aapke liye rukta hai. |
| Tidy used mails | on | Masq ke use kiye mail read mark aur archive. |
| Keep screen pictures for | 7 din | Har screen ki picture, yeh dekhne ke liye ki sign-up kahan ruka. 0: koi nahi. |
| Extra button words | khaali | Sign-up shuru karne, aage jaane ya skip karne wale buttons ke aapke apne shabd, un sites ke liye jinki bhasha ya wording Masq nahi jaanta. |
| Block list | khaali | Sites jahan Masq kabhi sign-up na kare, har line mein ek. |

## Problem aur kya karein

| Kya dikhta hai | Kyun | Kya karein |
| --- | --- | --- |
| "This profile isn't signed in to Gmail" | Profile mein Gmail sign-in page dikha raha hai. | Profile start karein, ek baar haath se Gmail mein sign in karein, phir chalayein. Ya IMAP mailbox set karein. |
| "None of the Google accounts signed in to this profile is …" | Gmail kisi aur address se signed in hai. | Sign-up details ka email Gmail account se milayein, ya us account mein sign in karein. |
| "No mail from … came within 300 seconds" | Mail late hai, kisi aur folder mein hai, ya kisi aur address par gaya. | Haath se inbox dekhein. Wait badhayein. IMAP mein spam aur junk bhi search hote hain. |
| "Skipped a mail (…): it came before the site was asked" | Usi site ka purana mail. | Kuch nahi: Masq naye ka intezaar karta hai. |
| "The site asks for a phone number" | Site ko phone chahiye. | Profile ke browser mein khud daalein, phir *Finish it, or log in* ke saath dobara chalayein. |
| "… accounts were already made on … in the last 24 hours" | Din mein 3 wala rule. | Kal try karein. |
| Screen par atka, koi AI set nahi | Rules ko screen samajh nahi aayi. | AI add karein, ya button ke shabd **Extra button words** mein daalein, ya haath se poora karein. |
| IMAP login reject | Normal password use hua, ya IMAP band hai. | Mail provider ki settings mein app password banayein, aur wahan IMAP on karein. |

## Kya abhi check nahi hua

Yeh hisse 10 local practice sites par test hue hain (magic link, pehle email phir password, code phir details, sab ek
page par, German site, frame ke andar form, phone, card, pehle se use hua email, anjaan wording), Chromium aur Firefox
mein. Asli sites par nahi:

- asli Gmail padhna (uska page layout badal sakta hai);
- asli sites par **Continue with Google**;
- Claude ke alawa asli AI providers (har ek ko ek nakli server ke saamne test kiya gaya);
- Windows aur Linux.

Asli site par kuch galat ho to screen pictures (Settings → Sign up → Keep screen pictures for) aur run ka log batate
hain kahan.
