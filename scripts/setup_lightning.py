#!/usr/bin/env python3
"""All-in-one setup and launcher for running Masq Web Mode + Live noVNC on Lightning AI Studio
(or any Ubuntu/Debian Linux machine).

Stdlib only — no extra Python packages required to run this script.

Common commands:
  python3 scripts/setup_lightning.py                # First-time setup (if needed) + start everything
  python3 scripts/setup_lightning.py --setup-only   # Install deps, build UI + core, trim build cache
  python3 scripts/setup_lightning.py --start-only   # Start Xvfb + noVNC + masq-core --web (after restarts)
  python3 scripts/setup_lightning.py --status       # Show running services, ports, credentials, and disk usage
  python3 scripts/setup_lightning.py --stop         # Stop masq-core, noVNC, x11vnc, fluxbox, and Xvfb
  python3 scripts/setup_lightning.py --rebuild      # Force rebuilding desktop/dist and build/masq-core

Options:
  --port 35200            Web UI + WebSocket port (default: 35200)
  --vnc-port 6080         noVNC web port (default: 6080)
  --rfb-port 5901         Internal localhost VNC port (default: 5901)
  --display :1            X11 display (default: :1)
  --resolution 1440x900   Virtual screen resolution WxH (default: 1440x900)
  --host 0.0.0.0          Bind host for masq-core --web (default: 0.0.0.0)
  --data-dir PATH         Portable Masq data dir (default: <repo>/.masq-data)
  --vnc-url URL           Explicit URL opened by the sidebar "Watch Live" button
  --vnc-pass PASS         Custom VNC password (default: generated and persisted in <data-dir>/vnc.pass.txt)
  --token TOKEN           Custom Web Mode token (default: generated and persisted in <data-dir>/web.token)
  --keep-build-cache      Keep core/target and desktop/node_modules after build (uses ~2-4 GB more disk)
  --background            Start masq-core --web in the background instead of the foreground
  --no-sandbox            Disable Chromium sandbox (default: on for containers/Studios)
  --sandbox               Keep Chromium sandbox enabled
"""
from __future__ import annotations

import argparse
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

DEFAULT_REPO_URL = "https://github.com/aamanbhagat/masq.git"
SCRIPT_PATH = Path(__file__).resolve()


def _detect_initial_root() -> Path:
    for candidate in [SCRIPT_PATH.parent.parent, Path.cwd(), Path.home() / "masq"]:
        if (candidate / "scripts" / "build-sidecar.sh").is_file() and (candidate / "core" / "Cargo.toml").is_file():
            return candidate
    return Path.home() / "masq"


ROOT = _detect_initial_root()
CORE_DIR = ROOT / "core"
DESKTOP_DIR = ROOT / "desktop"
BUILD_DIR = ROOT / "build"
CORE_BIN = BUILD_DIR / "masq-core"
DIST_INDEX = DESKTOP_DIR / "dist" / "index.html"
SETUP_MARKER = BUILD_DIR / ".lightning-setup-done"


def set_root(path: Path) -> None:
    global ROOT, CORE_DIR, DESKTOP_DIR, BUILD_DIR, CORE_BIN, DIST_INDEX, SETUP_MARKER
    ROOT = path.resolve()
    CORE_DIR = ROOT / "core"
    DESKTOP_DIR = ROOT / "desktop"
    BUILD_DIR = ROOT / "build"
    CORE_BIN = BUILD_DIR / "masq-core"
    DIST_INDEX = DESKTOP_DIR / "dist" / "index.html"
    SETUP_MARKER = BUILD_DIR / ".lightning-setup-done"


def ensure_repo(repo_url: str, explicit_dir: str | None) -> Path:
    if explicit_dir:
        target = Path(explicit_dir).expanduser().resolve()
    else:
        target = _detect_initial_root().resolve()

    if (target / "scripts" / "build-sidecar.sh").is_file() and (target / "core" / "Cargo.toml").is_file():
        set_root(target)
        return ROOT

    if target.exists() and any(target.iterdir()):
        raise RuntimeError(
            f"'{target}' exists and is not a Masq checkout (missing scripts/build-sidecar.sh). "
            "Pass --repo-dir /path/to/masq or remove that directory."
        )

    if shutil.which("git") is None:
        raise RuntimeError("git is required to clone Masq. Install git or run this script from inside the cloned repo.")

    log(f"Masq repo not found locally; cloning {repo_url} into {target}...")
    target.parent.mkdir(parents=True, exist_ok=True)
    run(["git", "clone", "--depth", "1", repo_url, str(target)])
    set_root(target)
    return ROOT

BASE_APT_PACKAGES = [
    "git",
    "unzip",
    "zstd",
    "curl",
    "ca-certificates",
    "build-essential",
    "pkg-config",
    "libnss3",
    "libgbm1",
    "libxkbcommon0",
    "libxcomposite1",
    "libxdamage1",
    "libxrandr2",
    "libpango-1.0-0",
    "libpangocairo-1.0-0",
    "libdrm2",
    "libdbus-glib-1-2",
    "libnspr4",
    "libxfixes3",
    "libcairo2",
    "libx11-xcb1",
    "xvfb",
    "fluxbox",
    "x11vnc",
    "novnc",
    "websockify",
]


def log(msg: str) -> None:
    print(f"==> {msg}", flush=True)


def run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env, text=True, check=check)


def env_with_cargo() -> dict[str, str]:
    env = os.environ.copy()
    cargo_bin = str(Path.home() / ".cargo" / "bin")
    path_parts = env.get("PATH", "").split(os.pathsep)
    if cargo_bin not in path_parts:
        env["PATH"] = f"{cargo_bin}{os.pathsep}{env.get('PATH', '')}"
    return env


def sudo_prefix() -> list[str]:
    if os.geteuid() == 0:
        return []
    if shutil.which("sudo"):
        return ["sudo"]
    return []


def is_port_open(host: str, port: int, timeout: float = 0.4) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def display_socket_path(display: str) -> Path:
    num = display.lstrip(":").split(".")[0]
    return Path(f"/tmp/.X11-unix/X{num}")


def parse_node_major(version_text: str) -> int | None:
    m = re.match(r"^\s*v?(\d+)\.", version_text)
    return int(m.group(1)) if m else None


def resolve_apt_packages() -> list[str]:
    pkgs = list(BASE_APT_PACKAGES)
    # Ubuntu 24.04 renamed several libraries with a t64 suffix.
    probe = subprocess.run(
        ["apt-cache", "show", "libasound2t64"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if probe.returncode == 0:
        pkgs += [
            "libasound2t64",
            "libatk-bridge2.0-0t64",
            "libcups2t64",
            "libatk1.0-0t64",
            "libgtk-3-0t64",
            "libxt6t64",
        ]
    else:
        pkgs += [
            "libasound2",
            "libatk-bridge2.0-0",
            "libcups2",
            "libatk1.0-0",
            "libgtk-3-0",
            "libxt6",
        ]
    return pkgs


def ensure_system_packages() -> None:
    required_bins = ["Xvfb", "fluxbox", "x11vnc", "websockify"]
    missing = [b for b in required_bins if shutil.which(b) is None]
    if not missing and SETUP_MARKER.is_file() and Path("/usr/share/novnc").is_dir():
        log("System packages and noVNC already installed.")
        return

    if shutil.which("apt-get") is None:
        if missing:
            raise RuntimeError(f"apt-get not found and missing required tools: {', '.join(missing)}")
        log("Skipping apt-get (non-Debian system; required display tools are present).")
        return

    prefix = sudo_prefix()
    log("Installing Chromium/Firefox system libraries and virtual desktop (Xvfb, Fluxbox, x11vnc, noVNC)...")
    env = os.environ.copy()
    env["DEBIAN_FRONTEND"] = "noninteractive"
    run([*prefix, "apt-get", "update", "-qq"], env=env)
    run([*prefix, "apt-get", "install", "-y", "--no-install-recommends", *resolve_apt_packages()], env=env)


def ensure_rust(env: dict[str, str]) -> None:
    if shutil.which("cargo", path=env["PATH"]):
        return
    log("Installing Rust (minimal profile via rustup)...")
    run(
        ["bash", "-lc", "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal"],
        env=env,
    )
    if not shutil.which("cargo", path=env["PATH"]):
        raise RuntimeError("Rust installation finished, but cargo was not found on PATH.")


def ensure_node(env: dict[str, str]) -> None:
    node = shutil.which("node", path=env["PATH"])
    if node:
        res = subprocess.run([node, "-v"], capture_output=True, text=True, check=False)
        major = parse_node_major(res.stdout)
        if major is not None and major >= 20:
            log(f"Node.js {res.stdout.strip()} already installed.")
            return

    if shutil.which("apt-get") is None:
        raise RuntimeError("Node.js 20+ (22 recommended) is required but apt-get is unavailable.")

    prefix = sudo_prefix()
    log("Installing Node.js 22...")
    cmd = "curl -fsSL https://deb.nodesource.com/setup_22.x | " + ("sudo -E " if prefix else "") + "bash -"
    run(["bash", "-lc", cmd], env=env)
    run([*prefix, "apt-get", "install", "-y", "nodejs"], env=env)


def ensure_python_deps(env: dict[str, str]) -> None:
    pydeps = BUILD_DIR / "pydeps"
    if pydeps.is_dir() and any(pydeps.iterdir()):
        # Also verify cloakbrowser is importable in the current Python.
        check = subprocess.run(
            [sys.executable, "-c", "import cloakbrowser, numpy"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if check.returncode == 0:
            log("Python runner dependencies (build/pydeps + cloakbrowser + numpy) already installed.")
            return

    log("Installing Python runner dependencies (scripts/build-sidecar.sh --deps)...")
    run(["bash", str(ROOT / "scripts" / "build-sidecar.sh"), "--deps"], cwd=ROOT, env=env)


def write_private_file(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, content.encode("utf-8"))
    finally:
        os.close(fd)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def ensure_secret_file(path: Path, explicit: str | None = None, *, generator: str = "hex") -> str:
    if explicit and explicit.strip():
        value = explicit.strip()
        write_private_file(path, f"{value}\n")
        return value
    if path.is_file():
        existing = path.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    if generator == "vnc":
        # x11vnc passwords cap meaningfully at 8 chars; use 8 URL-safe alphanumeric chars.
        alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        value = "".join(secrets.choice(alphabet) for _ in range(8))
    else:
        value = secrets.token_hex(24)
    write_private_file(path, f"{value}\n")
    return value


def ensure_vnc_passwd_file(data_dir: Path, password: str) -> Path:
    pass_file = data_dir / "vnc.pass"
    x11vnc = shutil.which("x11vnc")
    if not x11vnc:
        raise RuntimeError("x11vnc is not installed. Run without --start-only first.")
    run([x11vnc, "-storepasswd", password, str(pass_file)])
    try:
        os.chmod(pass_file, 0o600)
    except OSError:
        pass
    return pass_file


def build_artifacts(env: dict[str, str], *, rebuild: bool, keep_cache: bool) -> None:
    BUILD_DIR.mkdir(parents=True, exist_ok=True)

    need_ui = rebuild or not DIST_INDEX.is_file()
    if need_ui:
        ensure_node(env)
        log("Building Masq Web UI (desktop/dist)...")
        if (DESKTOP_DIR / "node_modules").is_dir():
            run(["npm", "run", "build"], cwd=DESKTOP_DIR, env=env)
        else:
            run(["npm", "ci", "--no-audit", "--no-fund"], cwd=DESKTOP_DIR, env=env)
            run(["npm", "run", "build"], cwd=DESKTOP_DIR, env=env)
    else:
        log("Masq Web UI (desktop/dist) already built.")

    need_core = rebuild or not (CORE_BIN.is_file() and os.access(CORE_BIN, os.X_OK))
    if need_core:
        ensure_rust(env)
        log("Building masq-core (release)...")
        run(["cargo", "build", "--release"], cwd=CORE_DIR, env=env)
        built = CORE_DIR / "target" / "release" / "masq-core"
        if not built.is_file():
            raise RuntimeError(f"Expected built binary at {built}, but it was not found.")
        tmp = CORE_BIN.with_suffix(".tmp")
        shutil.copy2(built, tmp)
        os.chmod(tmp, 0o755)
        tmp.replace(CORE_BIN)
        log(f"Installed binary to {CORE_BIN}")
    else:
        log(f"masq-core binary already built at {CORE_BIN}")

    if not keep_cache and (need_ui or need_core):
        freed_items: list[str] = []
        for cache_dir in [CORE_DIR / "target", DESKTOP_DIR / "node_modules"]:
            if cache_dir.is_dir():
                shutil.rmtree(cache_dir, ignore_errors=True)
                freed_items.append(str(cache_dir.relative_to(ROOT)))
        if freed_items:
            log(f"Trimmed build caches to save disk (for Lightning's 10 GB free quota): {', '.join(freed_items)}")


def install_on_stop_hook() -> None:
    studio_dir = Path.home() / ".lightning_studio"
    if not studio_dir.is_dir():
        return
    hook = studio_dir / "on_stop.sh"
    marker = "# masq-lightning-cleanup"
    target_script = ROOT / "scripts" / "setup_lightning.py"
    if not target_script.is_file():
        target_script = SCRIPT_PATH
    snippet = (
        f"\n{marker}\n"
        f'python3 "{target_script}" --repo-dir "{ROOT}" --stop >/dev/null 2>&1 || true\n'
    )
    if hook.is_file():
        text = hook.read_text(encoding="utf-8", errors="ignore")
        if marker in text:
            return
        with hook.open("a", encoding="utf-8") as f:
            f.write(snippet)
    else:
        hook.write_text("#!/usr/bin/env bash\n" + snippet, encoding="utf-8")
        try:
            os.chmod(hook, 0o755)
        except OSError:
            pass
    log(f"Installed clean-shutdown hook in {hook}")


def spawn_daemon(name: str, cmd: list[str], *, log_dir: Path, pid_dir: Path, env: dict[str, str]) -> None:
    log_dir.mkdir(parents=True, exist_ok=True)
    pid_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / f"{name}.log"
    pid_path = pid_dir / f"{name}.pid"
    with log_path.open("ab") as lf:
        proc = subprocess.Popen(
            cmd,
            stdout=lf,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            env=env,
            start_new_session=True,
        )
    pid_path.write_text(f"{proc.pid}\n", encoding="utf-8")


def read_pid(pid_path: Path) -> int | None:
    if not pid_path.is_file():
        return None
    try:
        pid = int(pid_path.read_text(encoding="utf-8").strip())
        os.kill(pid, 0)
        return pid
    except (ValueError, OSError):
        return None


def wait_for(predicate, timeout: float = 10.0, step: float = 0.2) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(step)
    return predicate()


def stop_services(data_dir: Path) -> None:
    pid_dir = data_dir / "pids"
    names = ["masq-core", "novnc", "x11vnc", "fluxbox", "xvfb"]
    stopped_any = False
    for name in names:
        pid_path = pid_dir / f"{name}.pid"
        pid = read_pid(pid_path)
        if pid is not None:
            stopped_any = True
            log(f"Stopping {name} (pid {pid})...")
            try:
                os.killpg(pid, signal.SIGTERM)
            except OSError:
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError:
                    pass
            if not wait_for(lambda p=pid: not _alive(p), timeout=12.0 if name == "masq-core" else 3.0):
                try:
                    os.killpg(pid, signal.SIGKILL)
                except OSError:
                    pass
        if pid_path.exists():
            pid_path.unlink(missing_ok=True)
    if not stopped_any:
        log("No tracked Masq/noVNC processes were running.")


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def format_size(path: Path) -> str:
    if not path.exists():
        return "0M"
    res = subprocess.run(["du", "-sh", str(path)], capture_output=True, text=True, check=False)
    if res.returncode == 0 and res.stdout.strip():
        return res.stdout.strip().split()[0]
    return "?"


def print_status(args: argparse.Namespace, data_dir: Path) -> None:
    pid_dir = data_dir / "pids"
    print("Masq Lightning AI Status")
    print(f"  Repo:        {ROOT} ({format_size(ROOT)})")
    print(f"  Data dir:    {data_dir} ({format_size(data_dir)})")
    print(f"  Core binary: {CORE_BIN} ({'ready' if CORE_BIN.is_file() else 'missing'})")
    print(f"  Web UI:      {DIST_INDEX} ({'ready' if DIST_INDEX.is_file() else 'missing'})")
    print(f"  Display {args.display}: {'up' if display_socket_path(args.display).exists() else 'down'}")
    print(f"  Port {args.rfb_port} (x11vnc): {'listening' if is_port_open('127.0.0.1', args.rfb_port) else 'down'}")
    print(f"  Port {args.vnc_port} (noVNC):  {'listening' if is_port_open('127.0.0.1', args.vnc_port) else 'down'}")
    print(f"  Port {args.port} (Masq):    {'listening' if is_port_open('127.0.0.1', args.port) else 'down'}")
    for name in ["xvfb", "fluxbox", "x11vnc", "novnc", "masq-core"]:
        pid = read_pid(pid_dir / f"{name}.pid")
        if pid is not None:
            print(f"  PID {name}: {pid}")
    tok = data_dir / "web.token"
    vp = data_dir / "vnc.pass.txt"
    if tok.is_file():
        print(f"  Web token:   {tok.read_text(encoding='utf-8').strip()}")
    if vp.is_file():
        print(f"  noVNC pass:  {vp.read_text(encoding='utf-8').strip()}")


def find_novnc_web_dir() -> str:
    for candidate in ["/usr/share/novnc", "/usr/local/share/novnc"]:
        if Path(candidate).is_dir():
            return candidate
    raise RuntimeError("noVNC web directory not found. Run without --start-only first.")


def start_services(args: argparse.Namespace, data_dir: Path, env: dict[str, str]) -> int:
    if not CORE_BIN.is_file():
        raise RuntimeError(f"Missing {CORE_BIN}. Run without --start-only first.")
    if not DIST_INDEX.is_file():
        raise RuntimeError(f"Missing {DIST_INDEX}. Run without --start-only first.")

    log_dir = data_dir / "logs"
    pid_dir = data_dir / "pids"
    data_dir.mkdir(parents=True, exist_ok=True)

    token = ensure_secret_file(data_dir / "web.token", args.token or os.environ.get("MASQ_WEB_TOKEN"), generator="hex")
    vnc_password = ensure_secret_file(
        data_dir / "vnc.pass.txt",
        args.vnc_pass or os.environ.get("MASQ_VNC_PASSWORD"),
        generator="vnc",
    )
    vnc_auth_file = ensure_vnc_passwd_file(data_dir, vnc_password)

    # 1. Xvfb virtual display
    env["DISPLAY"] = args.display
    if not display_socket_path(args.display).exists():
        log(f"Starting Xvfb on {args.display} ({args.resolution}x24)...")
        spawn_daemon(
            "xvfb",
            ["Xvfb", args.display, "-screen", "0", f"{args.resolution}x24", "-nolisten", "tcp"],
            log_dir=log_dir,
            pid_dir=pid_dir,
            env=env,
        )
        if not wait_for(lambda: display_socket_path(args.display).exists(), timeout=8.0):
            raise RuntimeError(f"Xvfb failed to start on {args.display}. Check {log_dir / 'xvfb.log'}.")
    else:
        log(f"Xvfb already running on {args.display}.")

    # 2. Fluxbox window manager
    if read_pid(pid_dir / "fluxbox.pid") is None:
        log("Starting Fluxbox window manager...")
        spawn_daemon("fluxbox", ["fluxbox"], log_dir=log_dir, pid_dir=pid_dir, env=env)
        time.sleep(0.5)

    # 3. x11vnc (localhost only, password-protected)
    if not is_port_open("127.0.0.1", args.rfb_port):
        log(f"Starting x11vnc on 127.0.0.1:{args.rfb_port}...")
        spawn_daemon(
            "x11vnc",
            [
                "x11vnc",
                "-display",
                args.display,
                "-rfbauth",
                str(vnc_auth_file),
                "-forever",
                "-shared",
                "-rfbport",
                str(args.rfb_port),
                "-localhost",
            ],
            log_dir=log_dir,
            pid_dir=pid_dir,
            env=env,
        )
        if not wait_for(lambda: is_port_open("127.0.0.1", args.rfb_port), timeout=8.0):
            raise RuntimeError(f"x11vnc failed to listen on {args.rfb_port}. Check {log_dir / 'x11vnc.log'}.")
    else:
        log(f"x11vnc already listening on 127.0.0.1:{args.rfb_port}.")

    # 4. noVNC via websockify
    if not is_port_open("127.0.0.1", args.vnc_port):
        web_dir = find_novnc_web_dir()
        log(f"Starting noVNC on port {args.vnc_port}...")
        spawn_daemon(
            "novnc",
            ["websockify", "--web", web_dir, str(args.vnc_port), f"127.0.0.1:{args.rfb_port}"],
            log_dir=log_dir,
            pid_dir=pid_dir,
            env=env,
        )
        if not wait_for(lambda: is_port_open("127.0.0.1", args.vnc_port), timeout=8.0):
            raise RuntimeError(f"noVNC failed to listen on {args.vnc_port}. Check {log_dir / 'novnc.log'}.")
    else:
        log(f"noVNC already listening on port {args.vnc_port}.")

    # 5. Masq Web Mode
    env["MASQ_DATA_DIR"] = str(data_dir)
    env["MASQ_WEB_TOKEN"] = token
    env["MASQ_NO_SANDBOX"] = "1" if args.no_sandbox else "0"

    core_cmd = [
        str(CORE_BIN),
        "--web",
        "--host",
        args.host,
        "--port",
        str(args.port),
        "--static",
        str(DESKTOP_DIR / "dist"),
        "--token",
        token,
    ]
    vnc_url = args.vnc_url or os.environ.get("MASQ_VNC_URL")
    if vnc_url:
        core_cmd += ["--vnc-url", vnc_url]

    print()
    print("=" * 68)
    print("  Masq Web Mode + Live noVNC (Lightning AI Studio)")
    print("=" * 68)
    print(f"  Masq Web UI port:  {args.port}   (expose via Port viewer plugin)")
    print(f"  Web access token:  {token}")
    print(f"  Open URL fragment: /#token={token}")
    print(f"  Live noVNC port:   {args.vnc_port}    (open /vnc.html on its Port viewer URL)")
    print(f"  noVNC password:    {vnc_password}")
    print(f"  Data directory:    {data_dir} ({format_size(data_dir)})")
    print(f"  Logs directory:    {log_dir}")
    print(f"  Chromium sandbox:  {'disabled (MASQ_NO_SANDBOX=1)' if args.no_sandbox else 'enabled'}")
    print("  Note: Lightning AI free CPU Studios restart every 4 hours;")
    print("        re-run `python3 scripts/setup_lightning.py --start-only` after restart.")
    print("=" * 68)
    print()

    if is_port_open("127.0.0.1", args.port):
        log(f"Port {args.port} is already listening. Stop it first with --stop if you want to restart.")
        return 0

    if args.background:
        log(f"Starting masq-core --web in background on {args.host}:{args.port}...")
        spawn_daemon("masq-core", core_cmd, log_dir=log_dir, pid_dir=pid_dir, env=env)
        if not wait_for(lambda: is_port_open("127.0.0.1", args.port), timeout=10.0):
            raise RuntimeError(f"masq-core failed to start. Check {log_dir / 'masq-core.log'}.")
        log(f"masq-core is running in background (log: {log_dir / 'masq-core.log'}).")
        return 0

    log(f"Starting masq-core --web in foreground on {args.host}:{args.port} (Ctrl+C to stop)...")
    proc = subprocess.Popen(core_cmd, env=env)
    (pid_dir / "masq-core.pid").write_text(f"{proc.pid}\n", encoding="utf-8")
    try:
        return proc.wait()
    except KeyboardInterrupt:
        log("Stopping masq-core...")
        proc.terminate()
        try:
            return proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            return proc.wait()
    finally:
        (pid_dir / "masq-core.pid").unlink(missing_ok=True)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Set up and launch Masq Web Mode + Live noVNC on Lightning AI Studio (or Ubuntu/Debian).",
    )
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--setup-only", action="store_true", help="Only install deps and build UI + masq-core.")
    mode.add_argument("--start-only", action="store_true", help="Skip setup/build and start services immediately.")
    mode.add_argument("--stop", action="store_true", help="Stop running Masq/noVNC/Xvfb services.")
    mode.add_argument("--status", action="store_true", help="Show status, ports, credentials, and disk usage.")

    p.add_argument("--rebuild", action="store_true", help="Force rebuilding desktop/dist and build/masq-core.")
    p.add_argument("--keep-build-cache", action="store_true", help="Keep core/target and desktop/node_modules.")
    p.add_argument("--background", action="store_true", help="Run masq-core --web in the background.")
    p.add_argument("--host", default=os.environ.get("MASQ_WEB_HOST", "0.0.0.0"))
    p.add_argument("--port", type=int, default=int(os.environ.get("MASQ_WEB_PORT", "35200")))
    p.add_argument("--vnc-port", type=int, default=6080)
    p.add_argument("--rfb-port", type=int, default=5901)
    p.add_argument("--display", default=":1")
    p.add_argument("--resolution", default="1440x900")
    p.add_argument("--data-dir", default=os.environ.get("MASQ_DATA_DIR"))
    p.add_argument("--repo-dir", default=None, help="Path to Masq checkout (default: auto-detect or ~/masq).")
    p.add_argument("--repo-url", default=DEFAULT_REPO_URL, help="Git URL used when auto-cloning Masq.")
    p.add_argument("--vnc-url", default=None)
    p.add_argument("--vnc-pass", default=None)
    p.add_argument("--token", default=None)

    sb = p.add_mutually_exclusive_group()
    sb.add_argument("--no-sandbox", dest="no_sandbox", action="store_true", default=True)
    sb.add_argument("--sandbox", dest="no_sandbox", action="store_false")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not re.fullmatch(r"\d{3,5}x\d{3,5}", args.resolution):
        print(f"ERROR: Invalid --resolution '{args.resolution}' (expected e.g. 1440x900).", file=sys.stderr)
        return 2

    env = env_with_cargo()

    if args.stop or args.status:
        if args.repo_dir:
            set_root(Path(args.repo_dir).expanduser())
        else:
            set_root(_detect_initial_root())
        data_dir = Path(args.data_dir or (ROOT / ".masq-data")).expanduser().resolve()
        if args.stop:
            stop_services(data_dir)
        else:
            print_status(args, data_dir)
        return 0

    if not args.start_only:
        ensure_system_packages()
    ensure_repo(args.repo_url, args.repo_dir)
    data_dir = Path(args.data_dir or (ROOT / ".masq-data")).expanduser().resolve()

    if not args.start_only:
        ensure_python_deps(env)
        build_artifacts(env, rebuild=args.rebuild, keep_cache=args.keep_build_cache)
        SETUP_MARKER.parent.mkdir(parents=True, exist_ok=True)
        SETUP_MARKER.write_text("ok\n", encoding="utf-8")
        install_on_stop_hook()
        log(f"Setup complete. Disk usage: repo={format_size(ROOT)}, data={format_size(data_dir)}")

    if args.setup_only:
        print()
        print("Next step: start Masq + Live noVNC with:")
        print(f'  python3 "{SCRIPT_PATH}" --repo-dir "{ROOT}" --start-only')
        return 0

    return start_services(args, data_dir, env)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
