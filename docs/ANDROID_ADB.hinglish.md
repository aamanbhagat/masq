# Android aur ADB, A se Z tak

> **Bhasha:** [English version](ANDROID_ADB.md) · Hinglish · Back to [Masq kaise use karein](HOW_TO_USE.hinglish.md)

Ye guide ADB (Android Debug Bridge) bilkul zero se sikhati hai: ye kya hai, macOS, Windows aur Linux par kaise
install karein, kisi bhi brand ke phone par USB debugging kaise on karein, cable ya Wi-Fi se kaise connect karein, woh
commands jo aap sach mein use karoge, aur apne Android phone ko Masq ke liye aisa mobile proxy kaise banayein jiska IP
aap badal sako.

**Masq mein do tarah ke phone hain, aur ADB sirf ek ko chahiye:**

| Phone | Kahan rehta hai | Masq usse kaise judta hai | ADB chahiye? |
|---|---|---|---|
| **Cloud phone** (Phones page, [HOW_TO_USE 2.7](HOW_TO_USE.hinglish.md#27-phones-android-cloud-phones)) | Mobilerun ke servers par | Mobilerun ki API se, aapki Mobilerun key ke saath | Nahi |
| **Aapka apna Android phone** | Aapke haath mein, cable par | ADB se, isi computer se | Haan |

> **Kis Masq mein kya hai.** Part 1 se 9 simple ADB hain aur Masq ke kisi bhi version ke saath (aur bina Masq ke bhi)
> chalte hain. Masq ka apna **Change IP → My Android phone** button (Part 10) ban chuka hai par **Masq 0.4.17 mein
> nahi hai**; woh baad wale build mein aayega. Tab tak Part 8 ki commands haath se chalao, ya apne proxy app ka apna
> change-IP link use karo.

## Contents

- [Part 1. ADB kya hai](#part-1-adb-kya-hai)
- [Part 2. Aapko kya chahiye](#part-2-aapko-kya-chahiye)
- [Part 3. Computer par ADB install karo](#part-3-computer-par-adb-install-karo)
- [Part 4. Phone par USB debugging on karo](#part-4-phone-par-usb-debugging-on-karo)
- [Part 5. Cable se connect karo aur computer ko allow karo](#part-5-cable-se-connect-karo-aur-computer-ko-allow-karo)
- [Part 6. Wi-Fi par connect karo (wireless debugging)](#part-6-wi-fi-par-connect-karo-wireless-debugging)
- [Part 7. Commands jo aap use karoge](#part-7-commands-jo-aap-use-karoge)
- [Part 8. Network commands: phone ka IP dekhna aur badalna](#part-8-network-commands-phone-ka-ip-dekhna-aur-badalna)
- [Part 9. Aapka phone, Masq ke liye mobile proxy](#part-9-aapka-phone-masq-ke-liye-mobile-proxy)
- [Part 10. Apne phone ke saath Masq ka Change IP](#part-10-apne-phone-ke-saath-masq-ka-change-ip)
- [Part 11. Troubleshooting](#part-11-troubleshooting)
- [Part 12. Safety](#part-12-safety)
- [Part 13. Glossary, A se Z](#part-13-glossary-a-se-z)

---

## Part 1. ADB kya hai

ADB Google ka tool hai jisse computer se Android phone ke saath baat hoti hai. Iske teen hisse hain:

| Hissa | Kahan chalta hai | Kaam |
|---|---|---|
| `adb` (client) | Aapka computer | Woh command jo aap type karte ho: `adb devices`, `adb shell …`. |
| ADB server | Aapka computer, background mein, port 5037 par | Pehli `adb` command ke saath khud start hota hai. Har phone se link sambhalta hai. Computer par har adb ek hi server share karta hai. |
| `adbd` (daemon) | Phone | Server ko jawab deta hai. Sirf tab chalta hai jab **USB debugging** ya **Wireless debugging** on ho. |

ADB se aap phone par shell commands chala sakte ho (`adb shell`), apps install kar sakte ho, files copy kar sakte
ho, screenshot le sakte ho, tap aur type kar sakte ho, aur airplane mode ya mobile data jaisi settings badal sakte
ho. Yahi aakhri cheez Masq use karta hai phone ko naya mobile IP dene ke liye.

## Part 2. Aapko kya chahiye

1. **Ek Android phone** jisme mobile data wala SIM ho, agar use mobile proxy banana hai. Android 5.0 se upar koi bhi
   phone ADB ke saath chalta hai; shell se airplane mode ke liye lagbhag Android 10 ya naya chahiye (Part 8).
2. **Ek data cable.** Kai saste cables sirf charge karte hain: agar computer phone ko kabhi dekhta hi nahi, to pehle
   doosra cable try karo. Setup ke time computer ka apna port use karo, hub nahi.
3. **Ek computer** jisme macOS, Windows ya Linux ho.
4. Ek baar ke setup ke liye paanch minute.

## Part 3. Computer par ADB install karo

ADB Google ke **SDK Platform-Tools** mein aata hai: ek chhota zip jisme `adb`, `fastboot` aur kuch helpers hain.
Android Studio ki zaroorat nahi.

> Masq (us build mein jisme Part 10 hai) pehle se install adb dhoondh leta hai, ya Platform-Tools khud apne engines
> folder mein download kar leta hai. Phir bhi khud install karna faydemand hai: Part 5 se 8 ke liye terminal mein
> `adb` mil jaata hai.

### macOS

Ek chuno:

- **Homebrew** (sabse aasaan, update bhi rakhta hai):
  ```sh
  brew install --cask android-platform-tools
  adb version
  ```
- **Google ka zip:** *SDK Platform-Tools for Mac*
  [developer.android.com/tools/releases/platform-tools](https://developer.android.com/tools/releases/platform-tools)
  se download karo, unzip karo (jaise `~/platform-tools` mein) aur PATH mein add karo:
  ```sh
  echo 'export PATH="$HOME/platform-tools:$PATH"' >> ~/.zshrc
  source ~/.zshrc
  adb version
  ```
  Pehli baar Gatekeeper rok sakta hai: **System Settings → Privacy & Security** mein allow karo.

### Windows

1. Upar wale page se *SDK Platform-Tools for Windows* download karo aur unzip karo, jaise `C:\platform-tools` mein.
2. PATH mein add karo: Start → **environment variables** type karo → **Edit the system environment variables** →
   **Environment Variables…** → *User variables* mein **Path** chuno → **Edit** → **New** → `C:\platform-tools`
   → teen baar **OK**. Ek **naya** PowerShell ya Command Prompt window kholo.
3. Check karo: `adb version`.
4. **USB driver.** Google Pixel phones *Google USB Driver* use karte hain; baaki zyada tar brands ko unke maker ka
   driver chahiye (Samsung USB Driver, Xiaomi ka, waghera), aur kai phone pehli baar plug karne par khud install kar
   dete hain. Achha cable hone par bhi `adb devices` khaali rahe, to **Device Manager** kholo: jis phone par peela
   nishaan hai use driver chahiye. Us par right-click → **Update driver** → jo driver download kiya woh chuno.

Ya winget se: `winget install Google.PlatformTools` (phir naya terminal kholo).

### Linux

- **Debian / Ubuntu:** `sudo apt install adb` (naye releases mein package ka naam `android-tools-adb` ho sakta hai;
  `android-sdk-platform-tools-common` package neeche wale device rules add karta hai).
- **Fedora:** `sudo dnf install android-tools`.
- **Arch:** `sudo pacman -S android-tools`.
- **Koi bhi system:** Google ka zip, unzip karke PATH mein add karo jaise macOS par.

**Device permission (udev).** Agar `adb devices` mein `no permissions` dikhe, to shayad aapka user USB device khol
nahi sakta. Apne distribution ke Android udev rules install karo (Debian/Ubuntu par
`android-sdk-platform-tools-common`, Arch/Fedora par `android-udev-rules`), jo group woh use karte hain usme khud ko
add karo (aksar `plugdev` ya `adbusers`), phir log out karke wapas log in karo:

```sh
sudo usermod -aG plugdev "$USER"
```

Google Platform-Tools sirf x86_64 Linux ke liye deta hai; Arm Linux computer par apne distribution ka `adb` package
use karo.

## Part 4. Phone par USB debugging on karo

Har Android **Developer options** ko tab tak chhupa ke rakhta hai jab tak aap build number par saat baar tap na karo.
Uske baad USB debugging Developer options ke andar ek switch hai.

### Step 1: Developer options dikhao

| Brand (system) | Kahan 7 baar tap karna hai |
|---|---|
| Google Pixel, Motorola, Nokia, zyada tar stock Android | **Settings → About phone → Build number** |
| Samsung (One UI) | **Settings → About phone → Software information → Build number** |
| Xiaomi, Redmi, POCO (MIUI / HyperOS) | **Settings → About phone → MIUI version** ya **OS version** |
| OnePlus, OPPO, Realme (OxygenOS / ColorOS / Realme UI) | **Settings → About device** (ya About phone) **→ Version → Build number** |
| Vivo, iQOO (Funtouch OS / OriginOS) | **Settings → About phone → Software version** |

Nahi mil raha? Settings mein **Build number** search karo. Phone aapka screen lock maang sakta hai, phir likhta hai
*You are now a developer*.

### Step 2: USB debugging on karo

**Developer options** kholo. Zyada tar phones par ye **Settings → System → Developer options** mein hai, Samsung par
seedha **Settings** mein, Xiaomi par **Settings → Additional settings** mein, aur OnePlus, OPPO aur Realme par
**Settings → System settings** ya **Additional settings** mein. Phir ye on karo:

- **USB debugging** (sab phones).
- **Sirf Xiaomi / Redmi / POCO:** saath mein **USB debugging (Security settings)** bhi. Iske bina settings badalne
  ya keys dabane wali commands permission error ke saath mana ho jaati hain. Ise on karne ke liye Xiaomi SIM aur
  signed-in Mi account maangta hai.
- **Sirf OPPO / Realme:** agar settings badalne wali commands mana ho jaayein, to **Disable permission monitoring**
  on karo, agar aapke phone mein hai.

**Default USB configuration** ko jaisa hai waisa chhod do; agar phone dikh nahi raha to *File transfer* sabse achha
chalta hai (Part 11).

## Part 5. Cable se connect karo aur computer ko allow karo

1. Phone unlock karo aur plug in karo.
2. Computer par chalao:
   ```sh
   adb devices -l
   ```
3. Phone par **Allow USB debugging?** aata hai, computer ke key fingerprint ke saath. **Always allow from this
   computer** tick karo aur **Allow** dabao. (Phone par kuch nahi aaya? Phone unlock rakh ke command dobara chalao;
   notification shade neeche kheencho aur USB mode *File transfer* karo.)
4. `adb devices -l` dobara chalao. Ready phone aisa dikhta hai:
   ```
   List of devices attached
   R58N12ABCDE    device usb:1-1 product:a52qnsxx model:SM_A525F device:a52q transport_id:1
   ```

Doosre column ka matlab:

| State | Matlab | Ye karo |
|---|---|---|
| `device` | Connected aur allowed. | Kuch nahi: chal raha hai. |
| `unauthorized` | Phone ne abhi tak is computer ko allow nahi kiya. | Phone unlock karo aur **Allow** dabao. Phir bhi atka hai: Developer options → **Revoke USB debugging authorizations**, unplug, plug in. |
| `offline` | Link hai par adbd jawab nahi de raha. | Unplug karke plug in karo; `adb kill-server`; phone restart karo. |
| `no permissions` | Linux: aapka user device khol nahi sakta. | Part 3, udev rules. |
| (kuch list nahi hua) | Computer ko koi debuggable phone nahi dikh raha. | Doosra cable ya port, Windows par driver, USB debugging sach mein on ho, phone unlocked ho. |

Pehla column **serial** hai. Ek se zyada phone connected hon to har command ko iski zaroorat hai:
`adb -s R58N12ABCDE shell …`.

## Part 6. Wi-Fi par connect karo (wireless debugging)

Testing ke liye kaam ka hai, par us phone ke liye **nahi** jiska IP aap airplane mode se badalte ho: airplane mode
Wi-Fi band kar deta hai aur link toot jaata hai. Uske liye cable use karo.

### Android 11 aur naye: pairing code

1. Phone aur computer ek hi Wi-Fi par.
2. Developer options → **Wireless debugging** → on karo → **Pair device with pairing code**. Phone ek **IP address &
   port** (pairing ke liye) aur ek chhe-digit code dikhata hai.
3. Computer par:
   ```sh
   adb pair 192.168.1.23:37099        # the pairing address shown
   # type the six-digit code when asked
   ```
4. Wapas *Wireless debugging* screen par, upar wala **IP address & port** padho (pairing se alag port) aur connect
   karo:
   ```sh
   adb connect 192.168.1.23:41235
   adb devices -l
   ```

Pairing har computer ke liye ek baar hoti hai; uske baad sirf `adb connect` chahiye, par har baar wireless debugging
on karne par port badal jaata hai.

### Android 10 aur purane: pehle cable se

```sh
adb tcpip 5555                      # with the phone on the cable
adb connect 192.168.1.23:5555       # the phone's Wi-Fi IP (Settings → About phone → Status)
```

`connected to …` aane ke baad cable nikaal do. Phone restart karne par ye phir band ho jaata hai. `adb disconnect`
ise khatam karta hai.

## Part 7. Commands jo aap use karoge

Jab ek se zyada phone connected hon to `adb` ke baad `-s <serial>` lagao.

### Link

| Command | Kya karta hai |
|---|---|
| `adb version` | Aapke paas kaunsa adb hai. |
| `adb devices -l` | Jo phones dikh rahe hain, state aur model ke saath. |
| `adb kill-server` phir `adb start-server` | Server restart karta hai: zyada tar atki hui states ka ilaaj. |
| `adb wait-for-device` | Phone connect hone tak rukta hai. |
| `adb reconnect` | Link tod ke dobara banata hai. |
| `adb reboot` | Phone restart karta hai. |

### Phone ke baare mein

| Command | Kya karta hai |
|---|---|
| `adb shell getprop ro.product.model` | Model ka naam. |
| `adb shell getprop ro.build.version.release` | Android version (jaise `14`). |
| `adb shell getprop ro.build.version.sdk` | API level (jaise `34`). |
| `adb shell getprop gsm.operator.alpha` | Mobile carrier ka naam. |
| `adb shell dumpsys battery` | Battery level, charging. |
| `adb shell wm size` | Screen size pixels mein. |

### Apps aur files

| Command | Kya karta hai |
|---|---|
| `adb install app.apk` | App install karta hai (`-r` data rakh ke reinstall karta hai). |
| `adb uninstall com.example.app` | App hataata hai. |
| `adb shell pm list packages -3` | Jo apps aapne install kiye (sab ke liye `-3` hata do). |
| `adb shell monkey -p com.example.app 1` | Package name se app kholta hai. |
| `adb shell am force-stop com.example.app` | App band karta hai. |
| `adb shell am start -a android.intent.action.VIEW -d https://example.com` | Link kholta hai. |
| `adb push file.txt /sdcard/Download/` | Phone par copy karta hai. |
| `adb pull /sdcard/DCIM/Camera/photo.jpg .` | Phone se copy karta hai. |

### Screen, touch aur keys

| Command | Kya karta hai |
|---|---|
| `adb exec-out screencap -p > screen.png` | Computer par screenshot. |
| `adb shell screenrecord /sdcard/clip.mp4` | Screen record karta hai (rokne ke liye Ctrl+C, max 3 minute), phir `adb pull` karo. |
| `adb shell input tap 540 1200` | Pixels mein x, y par tap. |
| `adb shell input swipe 540 1600 540 600 300` | Ek point se doosre tak 300 ms mein swipe. |
| `adb shell input text 'hello'` | Text type karta hai (space ke liye `%s`). |
| `adb shell input keyevent KEYCODE_HOME` | Home. Aur bhi: `KEYCODE_BACK`, `KEYCODE_ENTER`, `KEYCODE_WAKEUP`, `KEYCODE_POWER`. |

### Settings aur logs

| Command | Kya karta hai |
|---|---|
| `adb shell settings get global airplane_mode_on` | Airplane mode on ho to `1`. |
| `adb shell settings put system screen_off_timeout 600000` | Screen 10 minute on rehti hai. |
| `adb shell svc power stayon usb` | USB par rehte hue screen kabhi sleep nahi hoti (wapas ke liye `false`). |
| `adb logcat` | Phone ka live log (rokne ke liye Ctrl+C); `adb logcat -c` use saaf karta hai. |

### Computer aur phone ke beech ports

| Command | Kya karta hai |
|---|---|
| `adb forward tcp:1080 tcp:1080` | Ab computer ka port 1080 cable ke through phone ke port 1080 tak pahunchta hai. |
| `adb forward --list` | Kya forward hai. |
| `adb forward --remove-all` | Sab hataata hai. |
| `adb reverse tcp:8000 tcp:8000` | Ulta: phone ka port 8000 computer ke port tak pahunchta hai. |

Computer se phone ke proxy app ko use karne ka sabse saaf tareeka `adb forward` hai (Part 9).

## Part 8. Network commands: phone ka IP dekhna aur badalna

Mobile carrier aksar har baar network se dobara judne par phone ko naya public IP deta hai. Airplane mode (ya mobile
data) off karke on karne se phone dobara judta hai.

### Network dekho

```sh
adb shell ip -4 addr                 # every network interface and its local address
adb shell dumpsys connectivity | grep -i "NetworkAgentInfo"   # which network is active
adb shell ping -c 1 -W 3 8.8.8.8     # is the phone online?
```

Mobile data ek interface ke roop mein dikhta hai jiska naam `rmnet…` (Qualcomm), `ccmni…` (MediaTek) ya isi tarah
ka hota hai. Uska address carrier ka andar wala address hai, woh public IP **nahi** jo sites dekhti hain. Public IP
padhne ke liye Masq mein proxy check karo (**Proxies → Check**), jo sites ko dikhne wala exit IP batata hai.

### IP badlo

**Airplane mode (sabse pakka), Android 10 aur naye:**

```sh
adb shell cmd connectivity airplane-mode enable
sleep 4
adb shell cmd connectivity airplane-mode disable
adb shell cmd connectivity airplane-mode        # prints enabled or disabled
```

Airplane mode Wi-Fi aur hotspot bhi band kar deta hai, isliye ye **cable** par karo, wireless debugging par kabhi
nahi.

**Sirf mobile data (hotspot on rehta hai):**

```sh
adb shell svc data disable
sleep 4
adb shell svc data enable
```

Kuch carriers sirf-data switch ke baad wahi IP wapas de dete hain; airplane mode zyada bharosemand hai.

**Purane phones par** (`cmd connectivity airplane-mode` nahi hai, shell jawab deta hai *No shell command
implementation*), mobile-data wala tareeka use karo. Purana trick `settings put global airplane_mode_on 1` plus
broadcast aaj ke Android par kaam nahi karta.

**Ise phone par hi chalao.** Agar beech mein computer se phone chhoot sakta hai, to poora switch phone par ek job ki
tarah start karo, taaki woh hamesha wapas on ho jaaye:

```sh
adb shell "nohup sh -c 'cmd connectivity airplane-mode enable; sleep 4; cmd connectivity airplane-mode disable' </dev/null >/dev/null 2>&1 &"
```

Phir proxy use karne se pehle mobile data wapas aane ke liye 10 se 45 second ruko (`adb shell ping -c 1 8.8.8.8`
jab tak jawab na aaye).

## Part 9. Aapka phone, Masq ke liye mobile proxy

Mobile data par chal rahe phone ka carrier IP hota hai jis par sites waise hi bharosa karti hain jaise kisi bhi phone
user par. Masq profile mein usse browse karne ke liye phone par ek **proxy server app** chalta hai, aur computer
profile ka traffic usko bhejta hai.

### Step 1: phone par proxy app

Ek app install karo jo phone par **HTTP ya SOCKS5 proxy server** chalaye (Play Store mein *proxy server* search
karo). App mein:

1. Type chuno (Masq ke liye SOCKS5 sabse achha hai: naam phone par lookup hote hain, to DNS IP se match karta hai).
2. **Port** note karo (jaise `1080`).
3. Agar option hai to **user name aur password** set karo.
4. Phone par **Wi-Fi band karo** taaki uska traffic mobile data se nikle.
5. Server start karo. App khula rakho (ya use battery saving se bahar rakho) taaki Android use band na kare.

### Step 2: computer se wahan pahuncho

| Tareeka | Setup | Masq mein proxy address | Airplane mode ke baad bhi chalta hai? |
|---|---|---|---|
| **adb forward** (cable ke saath best) | `adb forward tcp:1080 tcp:1080` | `socks5://user:pass@127.0.0.1:1080` | Haan: cable radio nahi hai. |
| **USB tethering** | Settings → Network → Hotspot & tethering → **USB tethering**; app tether address par sunta hai | `socks5://user:pass@<phone's tether IP>:1080` | Aksar nahi: tethering band ho sakti hai aur dobara on karni padti hai. |
| **Wi-Fi hotspot** | Computer phone ke hotspot se judta hai | `socks5://user:pass@<phone's hotspot IP>:1080` (aksar `192.168.43.1`) | Nahi: iske badle **mobile data off aur on** use karo. |

adb ka server restart hone par ya phone unplug hone par `adb forward` chala jaata hai: dono ke baad ise dobara
chalao.

### Step 3: Masq mein add karo

1. **Proxies → Add Proxies**, address paste karo (jaise `socks5://user:pass@127.0.0.1:1080`), **Add**.
2. Masq turant check karta hai: **country** aur **exit IP** aapke carrier ke hone chahiye, ghar ke internet ke nahi.
3. Kisi profile ko do: profile ka **Network** tab, ya profiles tick karo → **Proxy** → **Fill From Pool**. **Save**.
4. Profile par **Check Profile…** confirm karta hai ki time zone, language, WebRTC aur DNS phone ke IP se match
   karte hain ([HOW_TO_USE 2.5](HOW_TO_USE.hinglish.md#25-profile-check-karna)).

**Ek phone, kitne profiles?** Ek IP kai profiles mein share ho to sites ki nazar mein woh jud jaate hain. Ek time par
ek phone ek profile ke liye rakho, ya profiles ke beech uska IP badlo.

### Step 4: IP badlo

- Masq 0.4.17 ke saath: Part 8 ki commands chalao, phir naya IP dekhne ke liye Masq mein proxy ko **Check** karo.
  Agar aapka proxy app change-IP web link deta hai, to proxy ke row menu mein **Add Change-IP Link…** se save karo
  aur **Change IP** use karo.
- Baad wale build ke saath: Part 10 ye aapke liye karta hai.

Warm-up tab bhi chalta rehta hai jab IP usi country ke andar badle (**Keeps going on a new IP**), par **Gmail**
warm-up ke liye tick kiya profile kisi bhi naye IP par ruk jaata hai. Dekho
[HOW_TO_USE Part 4](HOW_TO_USE.hinglish.md#part-4-warm-up).

## Part 10. Apne phone ke saath Masq ka Change IP

*Masq 0.4.17 mein nahi hai; baad wale build mein aayega.* Ye aapke phone par chalne wale pool proxy ke liye ADB se
airplane mode ya mobile data off aur on karta hai, phir proxy ko dobara check karta hai.

### Set up karo

1. USB debugging on karke phone ko cable se connect karo (Part 4 aur 5).
2. **Proxies**, phone proxy ki row ka **⋯** → **Set Up Change IP…**.
3. **My Android phone** chuno (doosra option, **Provider's link**, ek change-IP web link hai).
4. Masq **Looking for phones** dikhata hai. Ye is order mein use karta hai: pehle download kiya hua adb, aapka apna
   adb (PATH par, `ANDROID_HOME` / `ANDROID_SDK_ROOT` mein, Android Studio ke SDK mein, ya Homebrew), warna Google ka
   Platform-Tools ek baar apne engines folder mein download karta hai. Ye aapka apna adb pehle use karta hai kyunki do
   adb versions ek hi ADB server ke liye ladte hain.
5. List mein apna phone chuno. Agar likha aaye **Tap Allow on the phone's "Allow USB debugging?" question, then Look
   Again**, to wahi karo. **No phone found.** ka matlab computer ko phone nahi dikh raha (Part 11).
6. Tareeka chuno:
   - **Airplane mode off and on**: naya IP sabse pakka. Iska hotspot aur Wi-Fi bhi band hote hain; ise cable se
     connect karo. Wi-Fi se jude phone ke liye mana ho jaata hai.
   - **Mobile data off and on**: iska hotspot on rakhta hai, jab ye computer proxy tak usi ke through pahunchta hai.
     Kuch carriers wahi IP wapas dete hain.
7. **Use This Phone**. Row menu mein **How It Changes IP…** baad mein ise dikhata ya badalta hai; **Remove Phone**
   ise hata deta hai.

### Use karo

Proxy ke row menu mein, ya us profile ke Network tab par jo ye proxy use karta hai, **Change IP**. Masq:

1. switch ko phone par ek job ki tarah start karta hai (off, 4 second, on), taaki beech mein cable nikal jaaye tab bhi
   phone wapas on ho jaaye, aur zaroorat ho to computer se bhi wapas on karta hai;
2. phone ke dobara online hone ke liye 45 second tak rukta hai;
3. proxy check karta hai aur purana aur naya IP dikhata hai.

Jo phone airplane-mode command ke liye bahut purana hai, us par Masq iske badle mobile data use karta hai aur ye
bata deta hai.

## Part 11. Troubleshooting

| Problem | Kaaran aur ilaaj |
|---|---|
| `adb: command not found` / `'adb' is not recognized` | PATH par nahi hai. Part 3; PATH badalne ke baad naya terminal kholo. |
| `adb devices` kuch list nahi karta | Sirf-charge cable, hub, phone locked, USB debugging off, ya (Windows) driver nahi. Doosra cable aur port try karo; USB mode *File transfer* karo. |
| `unauthorized` | Phone par **Allow** dabao. Prompt nahi aaya: **Revoke USB debugging authorizations**, unplug, plug in. macOS/Linux par computer ki key `~/.android/adbkey` mein hai; `~/.android/adbkey*` delete karne se nayi banti hai. |
| `offline` | `adb kill-server`, unplug, plug in, phone restart karo. |
| `no permissions (user in plugdev group…)` | Linux udev rules aur group, Part 3. |
| `more than one device/emulator` | `-s <serial>` lagao. |
| `adb server version (41) doesn't match this client (39); killing...` baar baar | Ek computer par do alag adb programs (jaise Android Studio ka aur Homebrew ka, ya kisi phone-manager app ka). Ek hi use karo: doosre ko hatao ya rename karo, ya jo rakhna hai use PATH mein pehle rakho. |
| Xiaomi par `Security exception … INJECT_EVENTS` ya `WRITE_SECURE_SETTINGS` | **USB debugging (Security settings)** on karo (Part 4). |
| `cmd: Can't find service: connectivity` ya *No shell command implementation* | Android `cmd connectivity airplane-mode` ke liye bahut purana hai: `svc data` use karo (Part 8). |
| Airplane mode switch hua, par IP wahi hai | Carrier ne wahi IP dobara de diya. Zyada der off rakho (`sleep 10`), ya kuch minute baad phir try karo. |
| Switch ke baad proxy jawab dena band kar deta hai | Airplane mode ke saath hotspot ya USB tethering band ho gaya: wapas on karo, ya `adb forward` use karo (Part 9). Unplug karne ke baad `adb forward` dobara chalao. |
| Wireless debugging baar baar toot-ta hai | Phone ka Wi-Fi sleep ho jaata hai ya address badal leta hai. Lambe chalne wale kaam ke liye cable par rakho. |
| Proxy app khud band ho jaata hai | Battery saving. Settings → Apps → woh app → Battery → **Unrestricted**; app khula rakho. |
| Beech mein `error: closed` / `device not found` | Dheela cable ya phone sleep ho gaya. `adb wait-for-device`, phir retry; `adb shell svc power stayon usb` use jagaye rakhta hai. |

## Part 12. Safety

- USB debugging computer ko phone ka poora control deta hai. **Allow** sirf apne computers ke liye dabao.
- Developer options mein **Revoke USB debugging authorizations** har allow kiya computer hata deta hai.
- Kaam khatam hone par **Wireless debugging** band karo, aur public Wi-Fi par kabhi on mat chhodo.
- Bina password wala proxy app use karne deta hai har us insaan ko jo uske port tak pahunch sake, aapke mobile data
  par. Password set karo, aur `adb forward` ko prefer karo (sirf aapka computer wahan pahunchta hai).
- Apne phone ka IP sirf un accounts aur sites ke liye use karo jinhe use karne ki aapko ijaazat hai. Aapka carrier
  saara traffic dekhta hai, aur kuch carriers ki terms proxy chalane se mana karti hain.

## Part 13. Glossary, A se Z

| Term | Matlab |
|---|---|
| **adb** | Computer par command-line client. |
| **adbd** | Phone par woh service jisse adb baat karta hai. |
| **ADB server** | Computer par background program, port 5037, har adb isse share karta hai. |
| **Airplane mode** | Har radio band karta hai; ise on aur off karne se phone network se dobara judta hai aur aam taur par naya IP milta hai. |
| **API level** | Android ke version ka number (Android 14 = 34). |
| **Authorization** | Phone ki "Allow USB debugging?" wali ijaazat, har computer key ke liye save hoti hai. |
| **CGNAT** | Carrier-grade NAT: kai phones ek public IP share karte hain. Mobile networks par normal hai. |
| **Developer options** | Chhupa hua settings page, build number par 7 baar tap karne ke baad dikhta hai. |
| **Driver** | Windows software jisse computer USB par phone se baat kar pata hai. |
| **Exit IP** | Woh public address jo sites dekhti hain; phone proxy ke liye carrier ka. |
| **Fastboot** | Platform-Tools mein doosra tool, phones flash karne ke liye. Yahan zaroorat nahi. |
| **Forward** | `adb forward`: computer ka ek port jo cable ke through phone ke port tak pahunchta hai. |
| **Hotspot** | Phone apna mobile data Wi-Fi par share karta hai. |
| **Intent** | Kuch kholne ke liye Android ka message (`am start -a … -d …`). |
| **Keyevent** | Nakli key press (`input keyevent KEYCODE_HOME`). |
| **Logcat** | Phone ka system log. |
| **Mobile data** | SIM ke through internet. |
| **Package name** | App ki id, jaise `com.google.android.gm`. |
| **Pairing** | Wireless debugging ke liye chhe-digit code wala ek baar ka link. |
| **Platform-Tools** | Google ka zip jisme adb aur fastboot hain. |
| **Proxy server app** | Ek app jo doosre devices ko apna traffic phone ke through bahar bhejne deta hai. |
| **Reverse** | `adb reverse`: phone ka ek port jo computer ke port tak pahunchta hai. |
| **Serial** | `adb devices` mein phone ki id, `-s` ke saath use hoti hai. |
| **Shell** | Phone ki command line (`adb shell`). |
| **SOCKS5** | Ek proxy type jo koi bhi traffic le jaata hai aur naam doosre end par lookup kar sakta hai. |
| **Tethering** | Phone ka connection USB, Wi-Fi ya Bluetooth se share karna. |
| **udev** | Linux ke device rules; decide karte hain ki USB par phone kaun khol sakta hai. |
| **USB debugging** | Woh switch jo adb ko cable se andar aane deta hai. |
| **Wireless debugging** | Wahi, Wi-Fi par (Android 11+). |
| **Xiaomi Security settings** | Xiaomi ka extra switch taaki adb keys daba sake aur settings badal sake. |
