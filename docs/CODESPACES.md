# Running Masq on Linux & Windows (Web Mode, Codespaces & Windows VM)

You can run the **full Masq app** — exact same UI/UX, profiles, flows, scrapers, schedules, settings, and live browser automation — in three ways depending on whether you want **Linux** or **real Windows**.

---

## Option A: Linux on GitHub Codespaces (Web Mode + Live noVNC)

Fastest way to run Masq in the cloud with the full UI in your browser and live automation windows on port `6080`.

### How it works
- **Masq Web UI (port `35200`)** — `masq-core --web` serves the built React UI (`desktop/dist`) and connects it over an authenticated WebSocket (`/ws`) to the full Rust core. Every button, sheet, flow editor, run monitor, and setting works the same as the desktop app.
- **Live Browsers via noVNC (port `6080`)** — The Codespace runs a virtual X11 desktop (`DISPLAY=:1`, `desktop-lite` with Xvfb + Fluxbox + noVNC). Browser profiles open as real headed windows so you can **watch automations live**, record flows, use the Synchronizer, and step in on pause points.

### Step-by-step
1. Open this repository in **GitHub Codespaces** (recommended: 4-core / 8 GB machine, configured in `.devcontainer/devcontainer.json`).
2. Wait for `scripts/setup-codespace.sh` to finish (installs Chromium/Firefox system libraries, Python runner deps, builds `desktop/dist` and `masq-core`).
   - If you need to run setup again manually:
     ```sh
     bash scripts/setup-codespace.sh
     ```
3. Start Masq:
   ```sh
   bash scripts/start-codespace.sh
   ```
4. Open the printed **Codespace UI** URL (`https://<codespace>-35200.app.github.dev/#token=...`).
   - The `#token=...` saves in your browser tab's `sessionStorage` and strips itself from the address bar.
   - If you open port `35200` from the **Ports** tab directly, paste the **Access token** printed in the terminal into the **Masq Web** prompt.
5. Click **Watch Live** in the bottom-left sidebar (or open forwarded port `6080`, default noVNC password: `masq`) to watch and interact with the real Chromium/Firefox automation windows.
6. Press `Ctrl+C` in the terminal to stop cleanly (closes running browsers first).

---

## Option B: Linux Locally (or Your Own Linux VPS)

### Run Web Mode manually
Works on any Linux/macOS/Windows machine too:

```sh
# 1. Install runner Python dependencies (once)
bash scripts/build-sidecar.sh --deps

# 2. Build the Web UI and Rust core
cd desktop && npm ci && npm run build
cd ../core && cargo build --release
cd ..

# 3. Start Web Mode (add --host 0.0.0.0 if accessing remotely over SSH/VPN)
./core/target/release/masq-core --web --host 127.0.0.1 --port 35200 --static desktop/dist
```

Open the printed URL (`http://127.0.0.1:35200/#token=...`). On a headless Linux server, pair it with Xvfb + noVNC (`DISPLAY=:1`) and pass `--vnc-url` so the **Watch Live** button points to it.

### Run the native Linux desktop app
See [INSTALL.md](../INSTALL.md#linux) for ready-made AppImage / `.deb` / `.rpm` installers, or run from source:

```sh
(cd core && cargo build)
cd desktop && npm install && npx tauri dev
```

### Web Mode flags & environment variables

| Flag | Env var | Default | What it does |
|---|---|---|---|
| `--host <ip>` | `MASQ_WEB_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Codespaces) |
| `--port <port>` | `MASQ_WEB_PORT` | `35200` | HTTP + WebSocket port |
| `--static <dir>` | `MASQ_WEB_DIR` | `desktop/dist` | Built UI directory to serve |
| `--token <secret>` | `MASQ_WEB_TOKEN` | random | Access token required by `/ws` |
| `--vnc-url <url>` | `MASQ_VNC_URL` | auto-detected | URL opened by the **Watch Live** button |
| — | `MASQ_DATA_DIR` | OS default | Portable folder for `masq.db`, profiles, engines, and keys (`/workspaces/.masq-data` in Codespaces) |
| — | `MASQ_NO_SANDBOX=1` | `0` | Opt-in container fallback when Docker blocks Chromium's user-namespace sandbox |

---

## Option C: Automated Windows 11 VM (`dockur/windows`)

Use this when you want a **real Windows OS fingerprint** on a Linux host with **`/dev/kvm`** (hardware or nested virtualization). It automatically downloads Windows 11, installs Masq silently, creates Desktop & Startup shortcuts, and launches Masq on login.

### 1. Check KVM support first
```sh
ls -l /dev/kvm
```
> **Codespaces caveat:** Standard GitHub Codespaces usually do **not** expose `/dev/kvm`. Without `/dev/kvm`, `--no-kvm` (`KVM=N`) falls back to software emulation (~10× slower — practically unusable for running Windows + browsers). Use **Option A** on Codespaces without `/dev/kvm`, or run **Option C** on a KVM-enabled Linux VPS/machine.

### 2. Start the automated Windows VM
```sh
# Auto-downloads latest Windows installer via `gh` (if available) and boots Windows 11:
bash scripts/start-windows.sh

# Or pass a local installer (.exe or .msi) and custom VM resources:
bash scripts/start-windows.sh --installer /path/to/Masq_x64-setup.exe --ram 6G --cpus 4 --disk 64G

# Or pass a direct download URL:
bash scripts/start-windows.sh --url https://example.com/Masq_x64-setup.exe
```

Available flags for `scripts/start-windows.sh`:

| Flag | Default | What it does |
|---|---|---|
| `--installer <path>` | auto via `gh` | Copies a local `.exe` or `.msi` installer into `windows/oem/` |
| `--url <url>` | — | Writes `windows/oem/installer-url.txt` for Windows to download on boot |
| `--version <ver>` | `11` | Windows version passed to `dockur/windows` (`11`, `10`, `2022`, etc.) |
| `--ram <size>` | `4G` | VM memory allocation |
| `--cpus <n>` | `2` | Virtual CPU cores |
| `--disk <size>` | `64G` | Virtual disk size |
| `--no-kvm` | off | Forces `KVM=N` software emulation (very slow — only for testing) |

### 3. Watch the install & use Windows
- **Web viewer:** `http://127.0.0.1:8006/` (or Codespaces forwarded port `8006`)
- **RDP (smoother):** `127.0.0.1:3389` — username **`Masq`**, password **`masq`** (override with `WINDOWS_USER` / `WINDOWS_PASS`)
- **Install log:** `windows/oem/install.log` on the host (`C:\OEM\install.log` inside Windows)
- **Container logs:**
  ```sh
  docker compose -f docker-compose.windows.yml logs -f
  ```
- **Stop the VM cleanly:**
  ```sh
  docker compose -f docker-compose.windows.yml down
  ```
  Your Windows disk persists in `windows/storage/` so restarting brings your installed Masq and profiles right back.

### What happens automatically inside Windows
1. `dockur/windows` copies `windows/oem/` → `C:\OEM\` and runs `install.bat` → `install.ps1` at the end of unattended Windows setup.
2. `install.ps1` installs Microsoft WebView2 Runtime if missing.
3. Silently installs Masq (`masq-setup.exe /S` for NSIS, or `msiexec /i ... /qn /norestart` for `.msi`).
4. Finds `Masq.exe` in `%LOCALAPPDATA%\Masq\Masq.exe` (or `%ProgramFiles%\Masq\Masq.exe`).
5. Creates **Public Desktop** and **All-Users Startup** shortcuts so Masq auto-launches on every Windows login, then starts Masq immediately.

### Running Masq natively on a regular Windows PC / Windows VPS
If you already have Windows 10/11 or a Windows Cloud VPS, install `Masq_<version>_x64-setup.exe` (or `.msi`) directly — see [INSTALL.md](../INSTALL.md#windows). To also control it from a browser via Web Mode, build from source and run:

```powershell
core\target\release\masq-core.exe --web --host 127.0.0.1 --port 35200 --static desktop\dist
```

---

## Notes & security

- **Keep forwarded ports Private** (the default in GitHub Codespaces) so only your GitHub account can reach ports `35200`, `6080`, `8006`, and `3389`.
- **Persistence:**
  - Linux Codespaces: `/workspaces/.masq-data` survives container rebuilds and stays outside your git repository (deleting the Codespace deletes `/workspaces` — use *Back Up…* for anything you want to keep).
  - Windows VM: `windows/storage/` holds the Windows disk and is gitignored.
- **File dialogs:** Native OS open/save pickers aren't available in a browser tab in Web Mode; local paths refer to the host/Codespace filesystem.
- **Idle timeout:** GitHub Codespaces stops idle environments after 30 minutes by default (max 12 hours per session); keep that in mind for long scheduled runs.
- **Sandbox note:** `MASQ_NO_SANDBOX=1` is only set inside `.devcontainer/devcontainer.json`. Normal desktop builds keep Chromium's sandbox enabled.
