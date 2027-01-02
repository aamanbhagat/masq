# Installing Masq

Masq runs on **macOS (Apple silicon or Intel)**, **Windows 10/11 (64-bit)** and **Linux (64-bit, x86_64)**.
It is the same app on all three: one window (Tauri), the Rust core and the Python runner that drives the browsers.
There is a ready-made Mac download for each kind of Mac: `aarch64` for Apple silicon, `x64` for Intel.

## Which browsers work where

| Browser engine     | macOS | Windows x64 | Linux x64 | Needs a license key |
|--------------------|:-----:|:-----------:|:---------:|:-------------------:|
| CloakBrowser       | yes   | yes         | yes       | yes                 |
| Clearcote          | yes   | yes         | yes       | yes                 |
| AliasMode Chromium | yes   | yes         | yes       | no                  |
| AliasMode Firefox  | yes   | yes         | yes       | no                  |

The AliasMode engines are free and need no key, so they work as soon as Masq is installed. CloakBrowser and
Clearcote need a key in **Settings → Licenses**. Masq downloads each browser it can use the first time it starts,
and again whenever you save a new key. Expect 300 MB to 1 GB.

Each browser shows sites the system it runs on: a profile on Windows looks like a Windows PC, one on Linux like a
Linux PC. Arm Windows and Arm Linux have no AliasMode builds.

## 1. Install a ready-made build

### macOS
1. Open `Masq_<version>_aarch64.dmg` (Apple silicon) or `Masq_<version>_x64.dmg` (Intel) and drag **Masq** to **Applications**.
2. The first time, macOS blocks it because the app isn't signed with an Apple developer ID. Open it once, then go
   to **System Settings → Privacy & Security** and click **Open Anyway**. Or run this in Terminal:
   `xattr -dr com.apple.quarantine /Applications/Masq.app`
3. Your data is in `~/Library/Application Support/Masq`. That is the same folder the older Swift version used,
   so your profiles, flows and settings carry over.

### Windows
1. Run `Masq_<version>_x64-setup.exe`. It installs for your user only, with no administrator rights needed. If you
   prefer, `Masq_<version>_x64_en-US.msi` installs it for everyone on the PC.
2. SmartScreen may say "Windows protected your PC" because the installer isn't code-signed. Click
   **More info → Run anyway**.
3. Masq needs Microsoft Edge WebView2, which Windows 10 and 11 already have. If it's missing, the installer
   downloads it.
4. Your data is in `%LOCALAPPDATA%\Masq`.

### Linux
Pick one:
- **AppImage** (any distribution):
  ```sh
  chmod +x Masq_<version>_amd64.AppImage
  ./Masq_<version>_amd64.AppImage
  ```
  Ubuntu 22.04 and later need FUSE 2 for AppImages: `sudo apt install libfuse2` (on 24.04 the package is `libfuse2t64`).
- **Debian / Ubuntu package**:
  ```sh
  sudo apt install ./Masq_<version>_amd64.deb
  ```
  Then start **Masq** from the app menu.
- **Fedora / RHEL / openSUSE package**:
  ```sh
  sudo dnf install ./Masq-<version>-1.x86_64.rpm
  ```

Your data is in `~/.local/share/Masq`.

The .deb and .rpm packages bring in what the browsers need. With the AppImage, install it yourself:
```sh
# Debian / Ubuntu (on Ubuntu 24.04 some names end in t64: libasound2t64, libatk-bridge2.0-0t64, libcups2t64)
sudo apt install unzip zstd libnss3 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libasound2 libatk-bridge2.0-0 libcups2
# Fedora
sudo dnf install unzip zstd nss mesa-libgbm libxkbcommon libXcomposite libXdamage libXrandr alsa-lib at-spi2-atk cups-libs
```

**Ubuntu 23.10 and later:** AppArmor stops Chromium's sandbox, and AliasMode Chromium closes as soon as it
opens. Allow it once:
```sh
sudo tee /etc/apparmor.d/masq-aliasmode-chromium >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>
profile masq-aliasmode-chromium /home/*/.local/share/Masq/engines/**/chrome flags=(unconfined) {
  userns,
  include if exists <local/masq-aliasmode-chromium>
}
PROFILE
sudo apparmor_parser -r /etc/apparmor.d/masq-aliasmode-chromium
```

## 2. Build it yourself

Each system builds only its own installer, so build the Windows installer on Windows and the Linux one on Linux.
You can also let GitHub build them all: push this folder to a GitHub repository and run the **release**
workflow (`.github/workflows/release.yml`) from the Actions tab. Pushing a tag such as `v1.2.3` also attaches
the installers to a draft release.

### What you need
- **Rust** (stable): https://rustup.rs
- **Node.js 22** with npm: https://nodejs.org
- **Python 3.10 or later** with pip (3.12 recommended): https://python.org
- macOS: the Xcode Command Line Tools (`xcode-select --install`).
- Windows: **Visual Studio Build Tools** with "Desktop development with C++", and **Git for Windows**, whose
  Git Bash runs the build script.
- Linux (Debian/Ubuntu):
  ```sh
  sudo apt install build-essential curl file python3-dev python3-venv libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
  ```

### Build
From the project folder (on Windows, in Git Bash):
```sh
scripts/build-desktop.sh
```
The script bundles the Python runner (a few minutes the first time), builds the core, then the app and its
installer. It prints where the installer landed:

| System  | Installer                                                                 |
|---------|---------------------------------------------------------------------------|
| macOS   | `desktop/src-tauri/target/release/bundle/dmg/Masq_<version>_aarch64.dmg` (`_x64.dmg` on an Intel Mac) |
| Windows | `desktop/src-tauri/target/release/bundle/nsis/Masq_<version>_x64-setup.exe` and `…/msi/*.msi` |
| Linux   | `desktop/src-tauri/target/release/bundle/appimage/*.AppImage`, `…/deb/*.deb` and `…/rpm/*.rpm` |

Then install it as in part 1.

### Run from source without installing
Build once as above first: Tauri's build step looks for the two files that build makes (the bundled core and
runner), even for a window run from source. Then:
```sh
(cd core && cargo build)                 # the core the window starts
cd desktop && npm install && npx tauri dev
```
In this mode the core is the one you just built (`core/target/debug/masq-core`) and the runner is
`runner/runner.py`, run by `python3` (`python` on Windows), so a change to either shows without building an
installer again. The runner's packages are the ones the build installed; `scripts/build-sidecar.sh --deps`
installs them again without bundling. You can set the Python to use in **Settings → Browsers**.

## 3. Run in a browser, GitHub Codespaces, or a Windows VM

- **Linux (GitHub Codespaces + Web Mode + live noVNC):**
  ```sh
  bash scripts/start-codespace.sh
  ```
  Open the printed port `35200` link (`#token=...`) for the full Masq UI and click **Watch Live** (port `6080`, password `masq`) to watch and interact with the real browsers.
- **Linux locally (Web Mode):**
  ```sh
  ./core/target/release/masq-core --web --host 127.0.0.1 --port 35200 --static desktop/dist
  ```
- **Automated Windows 11 VM (`dockur/windows`, requires `/dev/kvm`):**
  ```sh
  bash scripts/start-windows.sh
  ```
  Downloads/boots Windows 11, silently installs Masq, adds Startup + Desktop shortcuts, and launches it automatically. Watch on port `8006` or connect via RDP on port `3389` (`Masq` / `masq`).

Full flags, env vars, persistence, and `/dev/kvm` notes are in **[docs/CODESPACES.md](docs/CODESPACES.md)**.
