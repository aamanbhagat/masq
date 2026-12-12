# Masq mein Gmail accounts: disable kyun hote hain aur kaise safe rakhein

> **Bhasha:** Hinglish · [English version](GMAIL_ACCOUNTS.md)

11 December 2026 tak. Online copy: https://claude.ai/artifact/WhQKvRHTQBLA1yearoARQJ

## Saaransh

Gmail account zyada tar isliye disable hote hain kyunki woh kahan bane aur kitni jaldi jagah badli. Account Mobilerun
cloud phone par bana, aur kuch din baad PC par naye IP se login hua. Google ko yeh aisa lagta hai jaise account kisi
aur ko de diya gaya ho. Phir 9 account ek hi ghar ke IP par hain, aur Wi-Fi badalne par sab saath mein jump karte
hain. Isse Google samajh jaata hai ki sab ek hi insaan ke hain, aur ek account flag hua to baaki bhi pakde jaate hain.

Ilaaj ek steady routine hai: account wahin banao jahan use chalana hai, har account ke liye ek Masq profile aur ek
network rakho, pehle 2 hafte dheere chalao, aur account ki jagah, device ya country achanak mat badlo.

## Is case mein kya hua

9 mein se 3-4 account PC par login karne ke kuch din baad disable ho gaye. Setup yeh tha:

| Cheez | Kya kiya | Google ne shayad kya samjha |
| --- | --- | --- |
| Account kahan bane | Mobilerun cloud phone par, har ek alag IP aur alag number se | Shared cloud phone; ho sakta hai usi phone ya IP range se pehle kisi aur ke account bane ya ban hue hon |
| Pehla move | Kuch din baad PC par login | Naya account achanak naye device aur naye IP par gaya, jo bike hue account jaisa dikhta hai |
| PC par network | Koi proxy nahi, sab 9 profile ghar ke internet par | Ek ghar ke IP par 9 alag "computer", har ek par alag Gmail |
| Wi-Fi badalna | Kabhi kabhi doosre network par switch | Sab 9 account ek saath naye IP par gaye, jisse sab ek doosre se jud gaye |

Sirf kuch hi kyun gaye: Google har account ko alag score karta hai, to sabse kamzor pehle girte hain. Aksar yeh hote
hain: sabse naye account, kharab history wale phone ya IP par bane account, sabse zyada use hue account, ya jo network
badalte waqt khule the.

Sawaal jo baaki hai: kya Mobilerun phone ke IP aur ghar ka IP ek hi country ke the? Agar nahi, to woh country jump hi
sabse bada kaaran hai.

## Google kya dekhta hai

Google apne rules publicly nahi batata. Yeh list aam experience par hai, official policy nahi. Sabse strong signal
upar hain.

| Signal | Risk kab badhta hai | Safe kaise rahe |
| --- | --- | --- |
| Account kahan bana | Khareede hue, bulk mein bane, ya shared cloud phone/emulator par bane account | Aapne khud banaya, usi device aur network par jahan chalana hai |
| Shuru mein jagah badalna | Pehle 2 hafte mein naya device, naya IP ya nayi country | Pehle 2 hafte ek hi jagah raho |
| IP | Rotating proxy, datacenter IP, bahut saare account ek IP par, country badalna | Har account ka ek steady IP, account ki country mein |
| Fingerprint | Naye Masq profile se login, profile ka engine badalna, time zone ya language IP se match na karna | Har account ka ek profile, kabhi mat badlo; Check Profile mein sab match ho |
| Cookies | Cookies delete hui, to har baar naya login | Cookies rakho aur backup lo |
| Accounts ka judna | Ek IP, ek recovery phone ya email, sab account ek saath same kaam (input mirroring) | Alag recovery details, ek time par ek account |
| Activity | Bulk ya ek jaise mail, login ke turant baad automation, achanak bahut zyada use | Halka, normal, insaan jaisa use jo dheere dheere badhe |

Disable screen par jo likha hai usse pata chalta hai kya hua:

- **"Your account has been disabled… violated Google's policies"**: Google ne account ko hi galat maana (kahan bana,
  judna, ya activity).
- **"Verify it's you" / "Account locked"**: security lock hai, aksar IP ya fingerprint badalne ya cookies jaane se.
  Phone number se aam taur par wapas mil jaata hai.

## Step 1: Account banao, ya safely shift karo

Sabse safe account woh hai jo wahin bana jahan use chalana hai: usi Masq profile mein, usi network par.

**Option A (best): Masq mein banao**

1. Is account ke liye ek Masq profile banao. Yeh profile hamesha isi account ka rahega.
2. Network chuno:
    - Ghar ka internet: kuch accounts ke liye theek hai. Bas ek hi network par raho.
    - Proxy: apni country ka **sticky** residential ya mobile proxy. Gmail ke liye rotating proxy kabhi nahi.
3. **Check Profile** chalao. Time zone, language aur location network ki country se match hone chahiye.
4. Usi profile mein haath se Gmail account banao, apne alag phone number se.
5. Recovery email aur phone daalo jo aapke control mein ho, har account ke liye alag.
6. Authenticator app se 2-step verification on karo.
7. Is profile ka browser engine kabhi mat badlo.

**Option B: Mobilerun phone par bana, ab PC par le jaana hai**

1. Pehle 1–2 hafte account sirf usi phone par chalao.
2. Shift karne se pehle Masq ke **New Profile on This IP** se PC ko phone ka hi IP do (neeche dekho). Agar yeh na ho
   sake, to kam se kam usi country se login karo.
3. PC par apne alag Masq profile mein login karo (Option A ke step 1–3 jaisa setup).
4. Jab Google poochhe "Is it you?", phone par approve karo.
5. Phone par kuch hafte aur login rehne do, taaki PC doosra device lage, account ka haath badalna nahi.

## Step 2: Pehle 14 din

Pehle 2 hafte Google sabse zyada dhyaan se dekhta hai. Account aisa lagna chahiye jaise ek insaan dheere dheere use
karna shuru kar raha hai.

| Din | Karo | Mat karo |
| --- | --- | --- |
| 1–3 | Roz ek baar kuch minute ke liye kholo. Welcome mail padho, Google search karo, YouTube video dekho. | Password, naam ya recovery details badalna. Koi bhi mail bhejna. |
| 4–7 | Roz kholna jaari rakho. Masq warm-up upkeep aam browsing kar sakta hai. 1–2 personal mail bhejo ya reply karo. | Gmail par flows chalana. Kai Gmail profile ek saath kholna. |
| 8–14 | Thoda zyada use karo: kuch mail, kabhi kabhi Drive ya YouTube. | Bulk ya copy-paste mail. Doosre network ya device se login. |

Poore 14 din:

- Ek hi network par raho. Gmail profile khula ho to Wi-Fi mat badlo.
- Ek time par zyada se zyada 2-3 Gmail profile kholo, sab nahi.
- Gmail profiles ke liye input mirroring band rakho.

## Step 3: Account ko zinda rakho

2 hafte baad account thoda stable hota hai, par safe tabhi tak hai jab tak kuch achanak nahi badalta.

- [ ] **Har account hafte mein kam se kam ek baar kholo**, apne profile se, apne usual network par.
- [ ] **Cookies mat hatao.** Masq backup se profile ka backup lo (cookies ke saath), taaki reinstall ke baad naya
  login na karna pade.
- [ ] **Har account ka ek network.** Wi-Fi badalna ho to pehle sab Gmail profile band karo, aur doosre network par
  unhe mat kholo.
- [ ] **Proxy band ho jaaye** to usi country (ho sake to usi shehar) ka naya proxy lagao. Us account ke liye ghar ke
  IP par wapas mat jao.
- [ ] **Network badalne ke baad Check Profile dobara chalao**, taaki time zone aur language abhi bhi match karein.
- [ ] **Har account ki recovery details alag rakho** aur update rakho.
- [ ] **Activity dheere badhao.** Achanak bahut saare mail nahi. Gmail par flows tab hi jab account kuch hafte purana
  ho, aur halke rakho.
- [ ] **Ek account ko do jagah ek saath mat chalao** (jaise ek country mein phone aur doosri country mein PC).

## Step 4: Lock ya disable ho jaaye to

Lock aksar khul jaata hai; disable aksar nahi khulta. Dono haalat mein account ke apne profile se hi kaam karo, taaki
baaki accounts safe rahein.

**"Verify it's you" ya "Account locked"**

1. Account ke apne profile mein, usual network par hi raho.
2. Recovery phone ya authenticator se verify karo.
3. Iske liye naya profile mat banao, aur doosre network se try mat karo.
4. Uske baad kuch din halka use karo, Step 2 jaisa.

**"Your account has been disabled"**

1. Ek baar appeal karo, account ke apne profile se, disable screen wale link se. Chhota aur sach likho ki account kis
   kaam ke liye use karte ho.
2. Kisi aur profile ya network se us account mein login mat karo. Isse woh baaki accounts se jud jaata hai.
3. Kuch din baaki accounts usi network par mat kholo, phir ek ek karke check karo ki theek hain.
4. Likh lo us account mein kya alag tha (kitna purana, kahan bana, kaise use hua). Isse pata chalega kaunsi aadat
   badalni hai.

## Masq ke Gmail tools

Masq 0.4.16 mein do naye tools hain jo yeh routine zyaadatar aapke liye karte hain. Dono saath use karo to disabled
accounts ke dono kaaran khatam ho jaate hain: phone ke IP se PC ke IP par jump, aur uske baad ka irregular use.

| Tool | Kahan | Kya karta hai | Kya theek karta hai |
|---|---|---|---|
| **New Profile on This IP** | Phones → phone kholo → Network | Ek browser profile banata hai jo phone wale hi Mobilerun proxy se online jaata hai, to Google ko PC par bhi phone ka exact IP dikhta hai | Account phone se PC par jaate waqt IP ka jump |
| **Gmail warm-up** | Profile → Warm-up → Social accounts → Gmail | Zyaadatar sessions mein inbox kholta hai aur ek-do mail padhta hai, shuru mein dheere; kisi bhi Google check par ruk jaata hai; naye network par pause hota hai; ek saath 2 se zyaada Gmail accounts kabhi nahi | Irregular use, Wi-Fi jumps, aur bahut saare accounts ka ek saath chalna |

Masq 0.4.17 mein phones ke liye do aur tools hain: **Put This Phone on a Proxy**, bina country ke bane phone ke liye,
aur **phone par Gmail warm-up**, un hafton ke liye jab account phone par rehta hai. Dono ke apne sections neeche hain.

IP same kyon rehta hai: Mobilerun Connect proxy apna login use karne wale sabke liye ek hi sticky session rakhta hai.
Phone aur profile dono ek hi IP se bahar nikalte hain, aur agar Mobilerun kabhi proxy ko naye IP par le jaaye, to dono
saath mein badalte hain.

## New Profile on This IP: step by step

Isse PC profile ko Mobilerun phone ka IP milta hai. Yeh sirf us phone ke liye kaam karta hai jo proxy se online jaata
hai: jo country ke saath banaya gaya ho, ya Masq ke Proxies page ke proxy ke saath.

**A. Phone banao (har account ke liye ek baar)**

1. **Phones** par jao aur **New Phone** dabao.
2. Ek **country** chuno (account ki country). Mobilerun phone ko wahan ka residential IP deta hai. Bina country wala
   phone Mobilerun ka apna data-centre connection use karta hai, jiske paas share karne layak koi IP nahi hota.
3. Phone start karo, usme Chrome ya Gmail app kholo, aur Gmail account haath se banao, apne phone number ke saath.
4. Pehle 1–2 hafte account sirf phone par use karo (upar Step 2).

**B. Phone ke IP par PC profile banao**

1. Phone ka page kholo (Phones → woh phone). Phone **chal raha** hona chahiye: agar stopped hai to **Start** dabao aur
   ready hone tak ruko. Mobilerun sirf chalte phone ka proxy batata hai, isliye tab tak Network block mein button ki
   jagah "start the phone" likha aata hai.
2. **Network** ke neeche dekho ki **Proxy** par ek naam dikh raha hai aur "(not connected)" nahi likha.
3. **New Profile on This IP** dabao.
   - Agar Masq nahi bata paata ki phone aapke kaunse Mobilerun proxy ko use karta hai, to button par **New Profile on
     This IP…** likha hota hai aur ek list khulti hai. Woh proxy chuno jiska naam phone ki **Proxy** line se match
     kare. Masq is phone ke liye yeh choice yaad rakhta hai.
4. Masq proxy ko **Proxies** mein jodta hai (phone ke naam ka mark lagakar), phir **"phone ka naam · PC"** naam ka
   profile banakar kholta hai. Iska time zone aur language IP ke hisaab se set hote hain.
5. Naye profile mein **Network** kholo aur **Test Proxy** dabao: exit IP aur country phone wali honi chahiye. Phir
   **Check Profile…** dabakar dekho ki time zone aur language usse match karte hain.
6. Chaho to profile ka naam account ke naam par rakho, phir **Save** dabao.

**C. Account ko PC par laao**

1. Naya profile launch karo aur Gmail mein haath se sign in karo.
2. Jab Google "Is it you?" puche, to phone par approve karo.
3. Phone par kuch aur hafte sign in rehne do.

**Dhyan rakho**

- Har account ke liye ek phone aur uska proxy. Ek phone proxy par do Gmail accounts ek hi insaan jaise dikhte hain.
- Kaam khatam ho to phone ko **Stop** karo; delete mat karo. Phone delete karne se Mobilerun ka banaya proxy khatam ho
  sakta hai, aur profile ka IP chala jaata hai.
- Profile ka traffic aapke Mobilerun proxy data mein gina jaata hai (Mobilerun dashboard par usage dikhta hai).
- Button nahi dikh raha? Agar Network block mein "start the phone" likha hai, to phone start karo. Agar "Masq couldn't
  read which proxy this phone uses" likha hai, to **Try Again** dabao (baar-baar fail ho to Settings mein Mobilerun
  key check karo). Agar likha hai ki phone Mobilerun ka apna connection use karta hai, to phone bina country ke bana
  tha: country ke saath naya phone banao.

## Bina country ke bana phone

Bina country ke bana phone Mobilerun ke apne data-centre connection se online jaata hai. Uske page par **Proxy:
Mobilerun's own connection** dikhta hai, aur uske paas koi IP nahi jo PC profile share kar sake.

**Sabse jaldi: New Profile on a Shared IP.** Phone start karo, **Network** ke neeche **New Profile on a Shared IP…**
dabao, account ki country chuno aur **Make Profile** dabao. Masq sirf is phone ke liye ek naya Mobilerun proxy banata
hai, phone ko us par daalta hai, aur usi proxy par PC profile banata hai, sab ek saath. Phir neeche step 5 karo.

Ya phone ko khud proxy par daalo:

1. Phone ka page kholo aur **Start** dabao. Chalu hone tak ruko.
2. **Network** ke neeche **Put This Phone on a Proxy…** dabao.
3. Chuno ki phone kahan se online jaaye:
   - **Proxy** (sabse accha): aapke pool ka apna alag proxy, account ki country ka. **Proxies → Add from Mobilerun**
     se ek ban jaata hai.
   - **Ya ek country**: Mobilerun wahan ka home-internet IP chunta hai aur phone ke data ke hisaab se bill karta hai.
     Woh ek hi country ke phones ko same proxy de sakta hai, isliye baad mein check karo ki har phone ki Proxy line
     par alag naam hai.
4. **Put on Proxy** dabao. Phone ka time zone aur language naye IP ke hisaab se ho jaate hain, aur Network block mein
   ab **New Profile on This IP** dikhta hai.
5. Account ko PC par le jaane se pehle kuch din naye IP par phone mein hi use karo (upar part B).

Phone ke accounts ko uska IP ek baar badalta dikhega. Yeh ek hi baar karo, account ki apni country mein, aur dobara
mat badlo.

## Gmail warm-up: step by step

Gmail warm-up aapke liye Step 2 aur Step 3 karta hai: zyaadatar sessions mein inbox par chhoti si nazar, profile ke
local time ke hisaab se.

**Shuru kaise karein**

1. Pehle profile mein khud Gmail sign in karo (launch karo, sign in karo, band karo). Masq kabhi sign in nahi karta.
2. Profile ka **Warm-up** tab kholo.
3. **Build: 14 days** chuno aur **Upkeep** on rehne do.
4. **Social accounts** ke neeche **Gmail** on karo. YouTube bhi wahi Google account hai, to woh bhi on kar sakte ho.
5. **Start Warm-up** dabao.

Warm-up pehle se chal raha hai? **Social accounts** ke neeche **Change** dabao, **Gmail** on karo, phir **Save**.

**Har session kya karta hai**

| Din | Gmail mein time | Kitne mail padhe |
|---|---|---|
| 1–3 | 1½–3 min | 1–2 |
| 4–7 | 2–4½ min | 1–3 |
| 8 se aage | 3–6 min | 2–4 |
| Upkeep | 2–5 min | 1–3 |

Yeh inbox mein neeche dekhta hai, mail kholta hai (pehle unread), unhe padhta aur scroll karta hai, aur wapas jaane ke
liye **Inbox** par click karta hai. Yeh kabhi send, reply, forward, delete, archive, star ya label nahi karta, mail ka
koi link ya attachment nahi kholta, aur kabhi kuch type nahi karta.

**Iske guards**

- **Naya network = pause.** Gmail on ho to koi bhi naya exit IP warm-up ko pause kar deta hai, chahe country same ho
  (Wi-Fi badalne se yahi hota hai). Gmail khulne se theek pehle IP dobara check hota hai: agar session ke beech badal
  gaya, ya Masq use padh nahi paaya, to us session mein Gmail nahi khulta.
- **Google check = hold.** "Verify it's you", recovery-details page, Gmail mein koi sawaal, ya disabled account dikhe
  to Masq us profile mein Gmail kholna band kar deta hai aur kaaran batata hai.
- **Ek saath max 2.** Ek waqt par 2 se zyaada Gmail profiles warm up nahi hote; baaki 20 minute rukte hain.

**Jab pause ya hold ho**

1. **Warm-up** tab mein message padho (usme likha hota hai kya hua).
2. **Naye IP par pause:** agar naya network ab is profile ka usual network hai, to **Resume** dabao. Nahi to pehle
   usual network par wapas jao (ya proxy theek karo).
3. **Check par hold:** profile launch karo, Google ka page khud handle karo, profile band karo, phir Gmail ke paas
   **Try Again** dabao.
4. **Disabled:** is profile se ek baar appeal karo (upar Step 4). **Try Again** tabhi dabao jab Google account wapas
   de de.

## Phone par Gmail warm-up

Wahi routine, us phone par jahan account bana tha. Yeh un 1–2 hafton ko bharta hai jab account shift hone se pehle
phone par rehta hai.

**Shuru kaise karein**

1. Phone par Gmail app mein khud sign in karo.
2. Masq mein phone ka page kholo. **Gmail warm-up** ke neeche **Keep it up every few days after 14 days** tick rehne
   do.
3. **Start Gmail Warm-up** dabao. Pehla session kuch minute mein hota hai, ya phone ki agli subah.

**Yeh kya karta hai**

- Roz ek baar, phone ki apni subah se shaam ke beech, Masq phone start karta hai, Gmail kholta hai, ek-do mail padhta
  hai (pehle unread), inbox par wapas jaata hai, aur phone phir stop kar deta hai. Session ki lambai aur mail ki ginti
  din ke saath badhti hai, upar wali table jaisi. 14 din ke baad, upkeep on ho to har 2–4 din chalta rehta hai.
- Block mein din, agla session aur pichhla session dikhta hai. **Run Now** turant ek session chalata hai; **Pause**
  rok deta hai; **…** menu mein **Stop Warm-up** aur upkeep switch hai.

**Iske guards**

- Yeh sirf mails par tap karta hai (unke subject par) aur Gmail ki apni "Got it" screens par, aur phone ke Back se
  wapas jaata hai. Yeh kabhi send, reply, delete, archive, star ya type nahi karta, aur kabhi sign in nahi karta.
  Scroll seedha upar-neeche hota hai, kyunki side swipe se mail archive ho jaata hai.
- Session ke time phone pehle se chalu ho to use nahi chhedta (shayad aap use kar rahe ho), aur 30 minute baad dobara
  dekhta hai.
- Signed out, "Verify it's you", disabled account ya Gmail app na hona isko hold kar deta hai. Phone jo maange woh
  khud karo (uski live screen mein), phir **Try Again** dabao.
- Ek saath max 2 phones session mein hote hain. Lagataar 3 session na chal paayein (minutes khatam, Mobilerun busy) to
  yeh kaaran ke saath pause ho jaata hai.
- Har session kuch Mobilerun minutes aur thoda proxy data use karta hai. Sessions ke liye Masq khula hona chahiye;
  band rehte chhoota session agle sahi time par khisak jaata hai, raat mein nahi chalta. Session ke beech Masq band
  karo to Masq apna chalu kiya phone stop kar deta hai (na kar paaye to agli baar khulte hi stop karta hai).
- Sirf Android phones: Mobilerun iPhone ko sessions ke beech stop nahi kar sakta.

PC par shift hone ke baad phone ka warm-up upkeep par chalne do: isse phone account ka doosra device bana rehta hai,
jab PC profile apne 14 din karta hai.

## Best result flow

![Best result flow: phone se PC tak wahi IP, phir steady routine](images/gmail-tools-flow.hinglish.png)

Phone se PC par jaate waqt account ka IP kabhi nahi badalta, aur uske baad warm-up ek steady routine chalata hai.
Aapki zaroorat sirf naye network ya Google check par hoti hai, aur Warm-up tab batata hai kaunsa.

## Best result ke liye

- **Ek account, ek phone, ek proxy, ek profile.** Do Gmail accounts kabhi ek phone, proxy ya profile par mat rakho.
- **Shift karne mein jaldi mat karo.** PC profile phone par 1–2 hafte use ke baad hi banao.
- **Phone rakho.** Delete karne ke bajaye Stop karo, aur shift ke baad kuch hafte account us par sign in rehne do.
- **Routine warm-up par chhodo.** Zaroorat ho to account khud bhi kholo, lekin usi profile se, aur tab nahi jab us
  profile mein warm-up chal raha ho.
- **Gmail profiles ko kabhi mirror mat karo.** Input mirroring se accounts ek hi pal mein kaam karte hain.
- **Warm-up tab roz ek baar dekho.** Sirf pause ya hold par aapki zaroorat hai; baaki kuch nahi.
- **Mobilerun ka proxy data kabhi-kabhi check karo.** Proxy ka data khatam ho gaya to profile online nahi ja paayega.

**Masq ke messages ka matlab** (messages app mein English mein dikhte hain)

| Message | Matlab | Kya karein |
|---|---|---|
| Gmail: "N visits, M min" | Sab normal chal raha hai | Kuch nahi |
| Signed out: sign in to it in this profile | Google sign-in page dikha raha hai | Profile launch karke khud sign in karo |
| Google wants you to confirm it | "Verify it's you", recovery-details ya Gmail sawaal wala page | Profile mein jawab do, phir **Try Again** |
| Google shows it disabled | Account disabled hai | Is profile se ek baar appeal karo; **Try Again** sirf wapas milne ke baad |
| Trying again at the next session | Aapne Try Again dabaya | Kuch nahi |
| Paused: the exit IP changed | Naya network ya proxy IP | Agar yeh naya usual network hai to **Resume**; nahi to pehle wapas jao |
| Postponed: 2 other Gmail accounts were warming up | Max-2 rule | Kuch nahi: 20 minute baad chalega |
| This phone uses Mobilerun's own connection | Phone ke paas share karne layak IP nahi | Country ke saath phone banao |
| Masq can't tell which of your Mobilerun proxies this phone uses | Kisi proxy ka naam match nahi hua | List se proxy chuno |

## Poora flow aur checklist

![Account flow: do raaste andar, ek routine, do raaste bahar](images/gmail-accounts-flow.hinglish.png)

Dono raaste ek hi routine par aate hain. Lock ho to account ke apne profile se verify karo, phir weekly use par
wapas. Disable ho to ek baar appeal karo aur use baaki accounts se door rakho.

**Har account ki checklist**

- [ ] Apna alag Masq profile, kabhi share ya dobara nahi banaya
- [ ] Apni country ka ek steady network, rotating proxy kabhi nahi
- [ ] Check Profile mein time zone aur language network se match
- [ ] Apna phone number aur recovery email, 2-step verification on
- [ ] Bulk mail ya flows se pehle 14 din halka use
- [ ] Hafte mein kam se kam ek baar khola, ek saath 2–3 Gmail profile se zyada nahi, mirroring band
- [ ] Wi-Fi badalte waqt kabhi khula nahi
- [ ] Cookies rakhi aur backup liya

## Seemayein

Yeh routine asli accounts ko theek rakhne ke liye hai. Khareede hue, bulk mein bane, ya mass mail/spam wale accounts
isse nahi bachenge: Google unhe kisi bhi browser setup mein disable karta hai, aur yeh guide usse bachne ke baare mein
nahi hai. Koi bhi setup 100% guarantee nahi hai, kyunki Google bina bataye apne checks badalta rehta hai.
