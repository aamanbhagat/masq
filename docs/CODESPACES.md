# Running Masq in GitHub Codespaces (Web Mode + Live View)

You can run the **full Masq app** — exact same UI/UX, profiles, flows, scrapers, schedules, settings, and live browser automation — directly in a GitHub Codespace and control it from your own browser.

## How it works

- **Masq Web UI (port `35200`)** — `masq-core --web` serves the real React UI (`desktop/dist`) and connects it over an authenticated WebSocket (`/ws`) to the full Rust core. Every button, sheet, flow editor, run monitor, and setting works the same as the desktop app.
- **Live Browsers via noVNC (port `6080`)** — The Codespace runs a virtual X11 desktop (`DISPLAY=:1`, `desktop-lite` with Xvfb + Fluxbox + noVNC). Browser profiles open as real headed windows there so you can **watch automations live**, record flows, use the Synchronizer, and manually step in on pause points.

## Quick start

1. Open this repository in **GitHub Codespaces** (recommended: 4-core / 8 GB machine, configured in `.devcontainer/devcontainer.json`).
2. Wait for `scripts/setup-codespace.sh` to finish (installs Chromium/Firefox system libraries, Python runner deps, builds `desktop/dist` and `masq-core`).
3. Start Masq in the terminal:
   ```sh
   bash scripts/start-codespace.sh
   ```
4. Open the printed **Codespace UI** URL (includes `#token=...`, which saves in your browser tab's `sessionStorage` and strips itself from the address bar).
   - If you open the forwarded port `35200` from the Ports tab directly, paste the **Access token** printed in the terminal into the **Masq Web** prompt.
5. Click **Watch Live** in the bottom-left sidebar (or open forwarded port `6080` — default noVNC password: `masq`) to watch and interact with the real Chromium/Firefox automation windows!

## Running `masq-core --web` manually

You can use Web Mode on any Linux/macOS/Windows machine too:

```sh
cd desktop && npm run build
cd ../core && cargo build --release
./target/release/masq-core --web --host 127.0.0.1 --port 35200 --static ../desktop/dist
```

Optional flags and environment variables:

| Flag | Env var | Default | What it does |
|---|---|---|---|
| `--host <ip>` | `MASQ_WEB_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Codespaces) |
| `--port <port>` | `MASQ_WEB_PORT` | `35200` | HTTP + WebSocket port |
| `--static <dir>` | `MASQ_WEB_DIR` | `desktop/dist` | Built UI directory to serve |
| `--token <secret>` | `MASQ_WEB_TOKEN` | random | Access token required by `/ws` |
| `--vnc-url <url>` | `MASQ_VNC_URL` | auto-detected | URL opened by the **Watch Live** button |
| — | `MASQ_DATA_DIR` | OS default | Portable folder for `masq.db`, profiles, engines, and keys (`/workspaces/.masq-data` in Codespaces) |
| — | `MASQ_NO_SANDBOX=1` | `0` | Opt-in container fallback when Docker blocks Chromium's user-namespace sandbox |

## Notes & security

- **Keep forwarded ports Private** (the default in GitHub Codespaces) so only your GitHub account can reach ports `35200` and `6080`.
- **Persistence:** In Codespaces, `/workspaces/.masq-data` survives container rebuilds and stays outside your git repository. (Deleting the Codespace deletes `/workspaces` — use *Back Up…* for anything you want to keep.)
- **File dialogs:** Native OS open/save pickers aren't available in a web browser tab; local paths refer to the Codespace filesystem.
- **Idle timeout:** GitHub Codespaces stops idle environments after 30 minutes by default; keep that in mind for long scheduled runs.
- **Sandbox note:** `MASQ_NO_SANDBOX=1` is only set inside `.devcontainer/devcontainer.json`. Normal desktop builds keep Chromium's sandbox enabled.

## Optional: Automated Windows 11 VM (`dockur/windows`)

If you need a **real Windows OS fingerprint** and have a Linux host with **`/dev/kvm`** (hardware/nested virtualization), you can spin up a Windows 11 VM that **automatically installs and launches Masq**:

```sh
bash scripts/start-windows.sh
# Or pass a local installer / URL / custom resources:
bash scripts/start-windows.sh --installer /path/to/Masq_x64-setup.exe --ram 6G --cpus 4
```

What happens automatically:

1. `scripts/start-windows.sh` verifies `/dev/kvm`, stages your Windows installer into `windows/oem/` (or downloads it from the latest GitHub release via `gh`), and starts `docker-compose.windows.yml`.
2. `dockur/windows` downloads and installs Windows 11, copies `windows/oem/` → `C:\OEM\`, and runs `install.bat` → `install.ps1` at the end of setup.
3. `install.ps1` installs WebView2 Runtime if missing, silently installs Masq (`masq-setup.exe /S` or `msiexec /i ... /qn`), creates Desktop and Startup shortcuts so Masq launches on every Windows login, and opens Masq immediately.
4. Watch and control Windows in your browser on port **`8006`** (or via **RDP** on port **`3389`**, default login `Masq` / `masq`). Logs are saved to `C:\OEM\install.log`.

> **Codespaces caveat:** Check `ls -l /dev/kvm` in your Codespace terminal first. Standard GitHub Codespaces usually don't expose `/dev/kvm`, and passing `--no-kvm` (`KVM=N`) falls back to very slow software emulation (~10× slower). For Codespaces without `/dev/kvm`, use the native Linux Web Mode (`bash scripts/start-codespace.sh`) above.

