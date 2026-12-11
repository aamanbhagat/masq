# Android and ADB, A to Z

> **Language:** English · [Hinglish version](ANDROID_ADB.hinglish.md) · Back to [How to use Masq](HOW_TO_USE.md)

This guide teaches ADB (Android Debug Bridge) from nothing: what it is, how to install it on macOS, Windows and
Linux, how to switch on USB debugging on any brand of phone, how to connect by cable or Wi-Fi, the commands you
will actually use, and how to turn your own Android phone into a mobile proxy for Masq whose IP you can change.

**Two kinds of phone in Masq, and only one needs ADB:**

| Phone | Where it lives | How Masq reaches it | Needs ADB? |
|---|---|---|---|
| **Cloud phone** (Phones page, [HOW_TO_USE.md 2.7](HOW_TO_USE.md#27-phones-android-cloud-phones)) | Mobilerun's servers | Mobilerun's API, with your Mobilerun key | No |
| **Your own Android phone** | In your hand, on a cable | ADB, from this computer | Yes |

> **Which Masq has what.** Parts 1 to 9 are plain ADB and work with any Masq version (and without Masq).
> Masq's own **Change IP → My Android phone** button (Part 10) is built but is **not in Masq 0.4.17**; it arrives
> in a later build. Until then, use the commands in Part 8 by hand, or your proxy app's own change-IP link.

## Contents

- [Part 1. What ADB is](#part-1-what-adb-is)
- [Part 2. What you need](#part-2-what-you-need)
- [Part 3. Install ADB on the computer](#part-3-install-adb-on-the-computer)
- [Part 4. Switch on USB debugging on the phone](#part-4-switch-on-usb-debugging-on-the-phone)
- [Part 5. Connect by cable and allow the computer](#part-5-connect-by-cable-and-allow-the-computer)
- [Part 6. Connect over Wi-Fi (wireless debugging)](#part-6-connect-over-wi-fi-wireless-debugging)
- [Part 7. The commands you will use](#part-7-the-commands-you-will-use)
- [Part 8. Network commands: see and change the phone's IP](#part-8-network-commands-see-and-change-the-phones-ip)
- [Part 9. Your phone as a mobile proxy for Masq](#part-9-your-phone-as-a-mobile-proxy-for-masq)
- [Part 10. Masq's Change IP with your own phone](#part-10-masqs-change-ip-with-your-own-phone)
- [Part 11. Troubleshooting](#part-11-troubleshooting)
- [Part 12. Safety](#part-12-safety)
- [Part 13. Glossary, A to Z](#part-13-glossary-a-to-z)

---

## Part 1. What ADB is

ADB is Google's tool for talking to an Android phone from a computer. It has three pieces:

| Piece | Runs on | Job |
|---|---|---|
| `adb` (the client) | Your computer | The command you type: `adb devices`, `adb shell …`. |
| ADB server | Your computer, in the background, on port 5037 | Starts by itself with the first `adb` command. Keeps the link to every phone. One server is shared by every adb on the computer. |
| `adbd` (the daemon) | The phone | Answers the server. Runs only while **USB debugging** or **Wireless debugging** is on. |

With ADB you can run shell commands on the phone (`adb shell`), install apps, copy files, take screenshots,
tap and type, and switch settings such as airplane mode and mobile data. That last part is what Masq uses to give a
phone a new mobile IP.

## Part 2. What you need

1. **An Android phone** with a SIM that has mobile data, if you want it as a mobile proxy. Any Android from 5.0 on
   works with ADB; airplane mode from the shell needs about Android 10 or newer (Part 8).
2. **A data cable.** Many cheap cables carry only charge: if the computer never sees the phone, try another cable
   first. Use a port on the computer itself, not a hub, while you set up.
3. **A computer** with macOS, Windows or Linux.
4. Five minutes for the one-time setup.

## Part 3. Install ADB on the computer

ADB comes in Google's **SDK Platform-Tools**: a small zip with `adb`, `fastboot` and a few helpers. You don't need
Android Studio.

> Masq (in the build that has Part 10) finds an adb you already have, or downloads Platform-Tools by itself into its
> own engines folder. Installing it yourself is still worth it: you get `adb` in the terminal for Parts 5 to 8.

### macOS

Pick one:

- **Homebrew** (simplest, keeps it updated):
  ```sh
  brew install --cask android-platform-tools
  adb version
  ```
- **Google's zip:** download *SDK Platform-Tools for Mac* from
  [developer.android.com/tools/releases/platform-tools](https://developer.android.com/tools/releases/platform-tools),
  unzip it (for example to `~/platform-tools`) and add it to your PATH:
  ```sh
  echo 'export PATH="$HOME/platform-tools:$PATH"' >> ~/.zshrc
  source ~/.zshrc
  adb version
  ```
  The first run may be blocked by Gatekeeper: allow it in **System Settings → Privacy & Security**.

### Windows

1. Download *SDK Platform-Tools for Windows* from the page above and unzip it, for example to `C:\platform-tools`.
2. Add it to PATH: Start → type **environment variables** → **Edit the system environment variables** →
   **Environment Variables…** → under *User variables* pick **Path** → **Edit** → **New** → `C:\platform-tools`
   → **OK** three times. Open a **new** PowerShell or Command Prompt window.
3. Check: `adb version`.
4. **USB driver.** Google Pixel phones use the *Google USB Driver*; most other brands need their maker's driver
   (Samsung USB Driver, Xiaomi's, and so on), and many install it the first time you plug the phone in. If
   `adb devices` stays empty with a good cable, open **Device Manager**: a phone with a yellow mark needs a driver.
   Right-click it → **Update driver** → point it at the driver you downloaded.

Or with winget: `winget install Google.PlatformTools` (then open a new terminal).

### Linux

- **Debian / Ubuntu:** `sudo apt install adb` (on newer releases the package may be `android-tools-adb`; the
  `android-sdk-platform-tools-common` package adds the device rules below).
- **Fedora:** `sudo dnf install android-tools`.
- **Arch:** `sudo pacman -S android-tools`.
- **Any system:** Google's zip, unzipped and added to PATH as on macOS.

**Device permission (udev).** If `adb devices` shows `no permissions`, your user may not open the USB device. Install
your distribution's Android udev rules (`android-sdk-platform-tools-common` on Debian/Ubuntu, `android-udev-rules` on
Arch/Fedora), add yourself to the group they use (often `plugdev` or `adbusers`), then log out and in:

```sh
sudo usermod -aG plugdev "$USER"
```

Google ships Platform-Tools for x86_64 Linux only; on an Arm Linux computer use your distribution's `adb` package.

## Part 4. Switch on USB debugging on the phone

Every Android hides **Developer options** until you tap the build number seven times. Then USB debugging is a
switch inside Developer options.

### Step 1: show Developer options

| Brand (system) | Where to tap 7 times |
|---|---|
| Google Pixel, Motorola, Nokia, most stock Android | **Settings → About phone → Build number** |
| Samsung (One UI) | **Settings → About phone → Software information → Build number** |
| Xiaomi, Redmi, POCO (MIUI / HyperOS) | **Settings → About phone → MIUI version** or **OS version** |
| OnePlus, OPPO, Realme (OxygenOS / ColorOS / Realme UI) | **Settings → About device** (or About phone) **→ Version → Build number** |
| Vivo, iQOO (Funtouch OS / OriginOS) | **Settings → About phone → Software version** |

Can't find it? Search Settings for **Build number**. The phone may ask for your screen lock, then says *You are now a
developer*.

### Step 2: turn on USB debugging

Open **Developer options**. It is in **Settings → System → Developer options** on most phones, directly in
**Settings** on Samsung, in **Settings → Additional settings** on Xiaomi, and in **Settings → System settings** or
**Additional settings** on OnePlus, OPPO and Realme. Then switch on:

- **USB debugging** (all phones).
- **Xiaomi / Redmi / POCO only:** also **USB debugging (Security settings)**. Without it, commands that change
  settings or press keys are refused with a permission error. Xiaomi asks for a SIM and a signed-in Mi account to
  turn it on.
- **OPPO / Realme only:** if commands that change settings are refused, switch on **Disable permission
  monitoring**, where your phone has it.

Leave **Default USB configuration** as it is; *File transfer* works best if the phone isn't seen (Part 11).

## Part 5. Connect by cable and allow the computer

1. Unlock the phone and plug it in.
2. On the computer run:
   ```sh
   adb devices -l
   ```
3. The phone shows **Allow USB debugging?** with the computer's key fingerprint. Tick **Always allow from this
   computer** and tap **Allow**. (Nothing on the phone? Run the command again with the phone unlocked; pull down the
   notification shade and set the USB mode to *File transfer*.)
4. Run `adb devices -l` again. A ready phone looks like this:
   ```
   List of devices attached
   R58N12ABCDE    device usb:1-1 product:a52qnsxx model:SM_A525F device:a52q transport_id:1
   ```

What the second column means:

| State | Meaning | Do this |
|---|---|---|
| `device` | Connected and allowed. | Nothing: it works. |
| `unauthorized` | The phone hasn't allowed this computer yet. | Unlock the phone and tap **Allow**. Still stuck: Developer options → **Revoke USB debugging authorizations**, unplug, plug in. |
| `offline` | The link is there but adbd isn't answering. | Unplug and plug in; `adb kill-server`; restart the phone. |
| `no permissions` | Linux: your user may not open the device. | Part 3, udev rules. |
| (nothing listed) | The computer doesn't see a debuggable phone. | Another cable or port, a driver on Windows, USB debugging really on, phone unlocked. |

The first column is the **serial**. With more than one phone connected, every command needs it:
`adb -s R58N12ABCDE shell …`.

## Part 6. Connect over Wi-Fi (wireless debugging)

Handy for testing, but **not** for a phone whose IP you change with airplane mode: airplane mode turns off Wi-Fi
and cuts the link. For that, use the cable.

### Android 11 and newer: pairing code

1. Phone and computer on the same Wi-Fi.
2. Developer options → **Wireless debugging** → switch on → **Pair device with pairing code**. The phone shows an
   **IP address & port** (for pairing) and a six-digit code.
3. On the computer:
   ```sh
   adb pair 192.168.1.23:37099        # the pairing address shown
   # type the six-digit code when asked
   ```
4. Back on the *Wireless debugging* screen, read the **IP address & port** at the top (a different port from
   pairing) and connect:
   ```sh
   adb connect 192.168.1.23:41235
   adb devices -l
   ```

Pairing is once per computer; after that only `adb connect` is needed, but the port changes each time wireless
debugging is switched on.

### Android 10 and older: over a cable first

```sh
adb tcpip 5555                      # with the phone on the cable
adb connect 192.168.1.23:5555       # the phone's Wi-Fi IP (Settings → About phone → Status)
```

Unplug the cable after `connected to …`. A restart of the phone turns this off again. `adb disconnect` ends it.

## Part 7. The commands you will use

Add `-s <serial>` after `adb` when more than one phone is connected.

### The link

| Command | Does |
|---|---|
| `adb version` | Which adb you have. |
| `adb devices -l` | The phones it sees, with state and model. |
| `adb kill-server` then `adb start-server` | Restarts the server: the cure for most stuck states. |
| `adb wait-for-device` | Waits until a phone is connected. |
| `adb reconnect` | Drops and remakes the link. |
| `adb reboot` | Restarts the phone. |

### About the phone

| Command | Does |
|---|---|
| `adb shell getprop ro.product.model` | Model name. |
| `adb shell getprop ro.build.version.release` | Android version (for example `14`). |
| `adb shell getprop ro.build.version.sdk` | API level (for example `34`). |
| `adb shell getprop gsm.operator.alpha` | Mobile carrier name. |
| `adb shell dumpsys battery` | Battery level, charging. |
| `adb shell wm size` | Screen size in pixels. |

### Apps and files

| Command | Does |
|---|---|
| `adb install app.apk` | Installs an app (`-r` reinstalls keeping its data). |
| `adb uninstall com.example.app` | Removes an app. |
| `adb shell pm list packages -3` | Apps you installed (leave out `-3` for all). |
| `adb shell monkey -p com.example.app 1` | Opens an app by its package name. |
| `adb shell am force-stop com.example.app` | Closes an app. |
| `adb shell am start -a android.intent.action.VIEW -d https://example.com` | Opens a link. |
| `adb push file.txt /sdcard/Download/` | Copies to the phone. |
| `adb pull /sdcard/DCIM/Camera/photo.jpg .` | Copies from the phone. |

### Screen, touch and keys

| Command | Does |
|---|---|
| `adb exec-out screencap -p > screen.png` | Screenshot to the computer. |
| `adb shell screenrecord /sdcard/clip.mp4` | Records the screen (Ctrl+C to stop, max 3 minutes), then `adb pull` it. |
| `adb shell input tap 540 1200` | Taps at x, y in pixels. |
| `adb shell input swipe 540 1600 540 600 300` | Swipes from one point to another in 300 ms. |
| `adb shell input text 'hello'` | Types text (use `%s` for a space). |
| `adb shell input keyevent KEYCODE_HOME` | Home. Also `KEYCODE_BACK`, `KEYCODE_ENTER`, `KEYCODE_WAKEUP`, `KEYCODE_POWER`. |

### Settings and logs

| Command | Does |
|---|---|
| `adb shell settings get global airplane_mode_on` | `1` if airplane mode is on. |
| `adb shell settings put system screen_off_timeout 600000` | Screen stays on 10 minutes. |
| `adb shell svc power stayon usb` | Screen never sleeps while on USB (`false` to undo). |
| `adb logcat` | The phone's live log (Ctrl+C to stop); `adb logcat -c` clears it. |

### Ports between computer and phone

| Command | Does |
|---|---|
| `adb forward tcp:1080 tcp:1080` | The computer's port 1080 now reaches the phone's port 1080, over the cable. |
| `adb forward --list` | What is forwarded. |
| `adb forward --remove-all` | Removes them. |
| `adb reverse tcp:8000 tcp:8000` | The other way: the phone's port 8000 reaches the computer's. |

`adb forward` is the cleanest way to use a proxy app on the phone from the computer (Part 9).

## Part 8. Network commands: see and change the phone's IP

A mobile carrier gives your phone a new public IP most times it reconnects to the network. Switching airplane mode
(or mobile data) off and on makes it reconnect.

### See the network

```sh
adb shell ip -4 addr                 # every network interface and its local address
adb shell dumpsys connectivity | grep -i "NetworkAgentInfo"   # which network is active
adb shell ping -c 1 -W 3 8.8.8.8     # is the phone online?
```

Mobile data shows as an interface named `rmnet…` (Qualcomm), `ccmni…` (MediaTek) or similar. Its address is the
carrier's inner address, **not** the public IP sites see. To read the public IP, check the proxy in Masq
(**Proxies → Check**), which shows the exit IP sites see.

### Change the IP

**Airplane mode (surest), Android 10 and newer:**

```sh
adb shell cmd connectivity airplane-mode enable
sleep 4
adb shell cmd connectivity airplane-mode disable
adb shell cmd connectivity airplane-mode        # prints enabled or disabled
```

Airplane mode also turns off Wi-Fi and the hotspot, so do this over the **cable**, never over wireless debugging.

**Mobile data only (keeps the hotspot on):**

```sh
adb shell svc data disable
sleep 4
adb shell svc data enable
```

Some carriers hand back the same IP after a data-only switch; airplane mode is more reliable.

**On older phones** (no `cmd connectivity airplane-mode`, the shell answers *No shell command implementation*),
use the mobile-data way. The old trick `settings put global airplane_mode_on 1` plus a broadcast no longer works on
current Android.

**Run it on the phone itself.** If the computer could lose the phone midway, start the whole switch as one job on
the phone, so it is always switched back:

```sh
adb shell "nohup sh -c 'cmd connectivity airplane-mode enable; sleep 4; cmd connectivity airplane-mode disable' </dev/null >/dev/null 2>&1 &"
```

Then wait 10 to 45 seconds for mobile data to come back before you use the proxy (`adb shell ping -c 1 8.8.8.8`
until it answers).

## Part 9. Your phone as a mobile proxy for Masq

A phone on mobile data has a carrier IP that sites trust like any phone user's. To browse from it in a Masq
profile, the phone runs a **proxy server app**, and the computer sends the profile's traffic to it.

### Step 1: a proxy app on the phone

Install an app that runs an **HTTP or SOCKS5 proxy server** on the phone (search the Play Store for *proxy server*).
In the app:

1. Choose the type (SOCKS5 is best for Masq: names are looked up at the phone, so DNS matches the IP).
2. Note the **port** (for example `1080`).
3. Set a **user name and password** if it offers one.
4. **Turn off Wi-Fi** on the phone so its traffic leaves by mobile data.
5. Start the server. Keep the app open (or exempt it from battery saving) so Android doesn't stop it.

### Step 2: reach it from the computer

| Way | Setup | Proxy address in Masq | Survives airplane mode? |
|---|---|---|---|
| **adb forward** (best with a cable) | `adb forward tcp:1080 tcp:1080` | `socks5://user:pass@127.0.0.1:1080` | Yes: the cable isn't a radio. |
| **USB tethering** | Settings → Network → Hotspot & tethering → **USB tethering**; the app listens on the tether address | `socks5://user:pass@<phone's tether IP>:1080` | Often not: tethering may switch off and need turning on again. |
| **Wi-Fi hotspot** | Computer joins the phone's hotspot | `socks5://user:pass@<phone's hotspot IP>:1080` (often `192.168.43.1`) | No: use **mobile data off and on** instead. |

`adb forward` is lost when adb's server restarts or the phone is unplugged: run it again after either.

### Step 3: add it in Masq

1. **Proxies → Add Proxies**, paste the address (for example `socks5://user:pass@127.0.0.1:1080`), **Add**.
2. Masq checks it at once: the **country** and **exit IP** should be your carrier's, not your home internet's.
3. Give it to a profile: the profile's **Network** tab, or tick profiles → **Proxy** → **Fill From Pool**. **Save**.
4. **Check Profile…** on the profile confirms time zone, language, WebRTC and DNS match the phone's IP
   ([HOW_TO_USE.md 2.5](HOW_TO_USE.md#25-check-a-profile)).

**One phone, how many profiles?** One IP shared by many profiles links them in the eyes of sites. Keep one phone
for one profile at a time, or change its IP between profiles.

### Step 4: change the IP

- With Masq 0.4.17: run the Part 8 commands, then **Check** the proxy in Masq to see the new IP. If your proxy app
  gives a change-IP web link, store it with **Add Change-IP Link…** in the proxy's row menu and use **Change IP**.
- With the later build: Part 10 does it for you.

A warm-up keeps going when the IP changes inside the same country (**Keeps going on a new IP**), but a profile
ticked for **Gmail** warm-up pauses on any new IP. See [HOW_TO_USE.md Part 4](HOW_TO_USE.md#part-4-warm-up).

## Part 10. Masq's Change IP with your own phone

*Not in Masq 0.4.17; arrives in a later build.* It turns airplane mode or mobile data off and on over ADB for a pool
proxy that runs on your phone, then checks the proxy again.

### Set it up

1. Connect the phone by cable with USB debugging on (Parts 4 and 5).
2. **Proxies**, the phone proxy's row **⋯** → **Set Up Change IP…**.
3. Choose **My Android phone** (the other choice, **Provider's link**, is a change-IP web link).
4. Masq shows **Looking for phones**. It uses, in order: an adb it downloaded before, your own adb (on PATH, in
   `ANDROID_HOME` / `ANDROID_SDK_ROOT`, Android Studio's SDK, or Homebrew), or else it downloads Google's
   Platform-Tools once into its engines folder. It uses your own adb first because two adb versions fight over the
   one ADB server.
5. Pick your phone in the list. If it says **Tap Allow on the phone's "Allow USB debugging?" question, then Look
   Again**, do that. **No phone found.** means the computer doesn't see it (Part 11).
6. Choose how:
   - **Airplane mode off and on**: the surest new IP. Its hotspot and Wi-Fi also go off; connect it with a cable.
     Refused for a phone reached over Wi-Fi.
   - **Mobile data off and on**: keeps its hotspot on, for when this computer reaches the proxy through it. Some
     carriers give the same IP back.
7. **Use This Phone**. **How It Changes IP…** in the row menu shows or changes this later; **Remove Phone** drops it.

### Use it

**Change IP** in the proxy's row menu, or on the Network tab of a profile that uses the proxy. Masq:

1. starts the switch as one job on the phone (off, 4 seconds, on), so the phone is switched back even if the cable
   drops midway, and switches it back from the computer too if needed;
2. waits up to 45 seconds for the phone to be online again;
3. checks the proxy and shows the old and new IP.

On a phone too old for the airplane-mode command, Masq uses mobile data instead and says so.

## Part 11. Troubleshooting

| Problem | Cause and fix |
|---|---|
| `adb: command not found` / `'adb' is not recognized` | Not on PATH. Part 3; open a new terminal after changing PATH. |
| `adb devices` lists nothing | Charge-only cable, a hub, phone locked, USB debugging off, or (Windows) no driver. Try another cable and port; set USB mode to *File transfer*. |
| `unauthorized` | Tap **Allow** on the phone. No prompt: **Revoke USB debugging authorizations**, unplug, plug in. On macOS/Linux the computer's key is in `~/.android/adbkey`; deleting `~/.android/adbkey*` makes a new one. |
| `offline` | `adb kill-server`, unplug, plug in, restart the phone. |
| `no permissions (user in plugdev group…)` | Linux udev rules and group, Part 3. |
| `more than one device/emulator` | Add `-s <serial>`. |
| `adb server version (41) doesn't match this client (39); killing...` over and over | Two different adb programs on one computer (for example Android Studio's and Homebrew's, or a phone-manager app's). Use one: remove or rename the other, or put the one you keep first on PATH. |
| `Security exception … INJECT_EVENTS` or `WRITE_SECURE_SETTINGS` on Xiaomi | Turn on **USB debugging (Security settings)** (Part 4). |
| `cmd: Can't find service: connectivity` or *No shell command implementation* | Android too old for `cmd connectivity airplane-mode`: use `svc data` (Part 8). |
| Airplane mode switched, but the IP is the same | The carrier reassigned the same IP. Leave it off longer (`sleep 10`), or try again in a few minutes. |
| The proxy stops answering after a switch | Hotspot or USB tethering went off with airplane mode: turn it back on, or use `adb forward` (Part 9). Re-run `adb forward` after unplugging. |
| Wireless debugging drops all the time | The phone's Wi-Fi sleeps or changes address. Keep it on a cable for anything long-running. |
| The proxy app stops by itself | Battery saving. Settings → Apps → the app → Battery → **Unrestricted**; keep it open. |
| `error: closed` / `device not found` midway | Loose cable or the phone slept. `adb wait-for-device`, then retry; `adb shell svc power stayon usb` keeps it awake. |

## Part 12. Safety

- USB debugging gives a computer full control of the phone. Tap **Allow** only for your own computers.
- **Revoke USB debugging authorizations** in Developer options removes every computer you allowed.
- Turn off **Wireless debugging** when you are done, and never leave it on in public Wi-Fi.
- A proxy app with no password lets anyone who can reach its port use your mobile data. Set a password, and prefer
  `adb forward` (only your computer reaches it).
- Use your phone's IP only for accounts and sites you are allowed to use. Your carrier sees all the traffic, and
  some carriers' terms forbid running a proxy.

## Part 13. Glossary, A to Z

| Term | Meaning |
|---|---|
| **adb** | The command-line client on the computer. |
| **adbd** | The service on the phone that adb talks to. |
| **ADB server** | Background program on the computer, port 5037, shared by every adb. |
| **Airplane mode** | Turns every radio off; turning it on and off makes the phone rejoin the network and usually get a new IP. |
| **API level** | Android's number for its version (Android 14 = 34). |
| **Authorization** | The phone's "Allow USB debugging?" consent, stored per computer key. |
| **CGNAT** | Carrier-grade NAT: many phones share one public IP. Normal on mobile networks. |
| **Developer options** | Hidden settings page, shown after tapping the build number 7 times. |
| **Driver** | Windows software that lets the computer talk to the phone over USB. |
| **Exit IP** | The public address sites see; for a phone proxy, the carrier's. |
| **Fastboot** | A second tool in Platform-Tools, for flashing phones. Not needed here. |
| **Forward** | `adb forward`: a computer port that reaches a phone port over the cable. |
| **Hotspot** | The phone sharing its mobile data over Wi-Fi. |
| **Intent** | Android's message to open something (`am start -a … -d …`). |
| **Keyevent** | A simulated key press (`input keyevent KEYCODE_HOME`). |
| **Logcat** | The phone's system log. |
| **Mobile data** | Internet through the SIM. |
| **Package name** | An app's id, such as `com.google.android.gm`. |
| **Pairing** | One-time link for wireless debugging with a six-digit code. |
| **Platform-Tools** | Google's zip with adb and fastboot. |
| **Proxy server app** | An app that lets other devices send their traffic out through the phone. |
| **Reverse** | `adb reverse`: a phone port that reaches a computer port. |
| **Serial** | The phone's id in `adb devices`, used with `-s`. |
| **Shell** | The phone's command line (`adb shell`). |
| **SOCKS5** | A proxy type that carries any traffic and can look names up at the far end. |
| **Tethering** | Sharing the phone's connection by USB, Wi-Fi or Bluetooth. |
| **udev** | Linux's device rules; decide who may open the phone over USB. |
| **USB debugging** | The switch that lets adb in over a cable. |
| **Wireless debugging** | The same over Wi-Fi (Android 11+). |
| **Xiaomi Security settings** | Xiaomi's extra switch so adb can press keys and change settings. |
