"""AliasMode engines: AliasMode Chromium and AliasMode Firefox (built on Camoufox).

Both are open source (github.com/aliasmode), downloaded on first use and pinned by the
archive and executable SHA-256 that the AliasMode app pins for the same release; `update`
moves to newer pins. Neither
needs a CloakBrowser license key. AliasMode builds both for Windows x64, Linux x64 and macOS (Apple silicon
and Intel); each computer downloads its own.
"""
from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import os
import platform
import random
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote, unquote, urlparse

CLOAK = "cloak"
CHROMIUM = "aliasmode-chromium"
FIREFOX = "aliasmode-firefox"


@dataclass(frozen=True)
class Build:
    label: str
    version: str
    release: str  # AliasMode's rebuild counter for the version: "aliasmode.5", "r14"
    url: str
    size: int
    archive_sha256: str
    dir: str  # folder under the engines dir; one per build, so a running older build keeps its files
    root: str  # folder inside the archive that holds the runtime ("" = the archive root)
    executable: str  # relative to `dir`
    executable_sha256: str

    @property
    def name(self) -> str:
        return f"{self.version} ({self.release})"


def host_target() -> str | None:
    """Which of AliasMode's builds runs on this computer, or None when it publishes none for it (Arm Windows or Linux)."""
    machine = platform.machine().lower()
    if sys.platform == "darwin":
        return "macos-arm64" if machine == "arm64" else "macos-x64"
    if machine in ("x86_64", "amd64"):
        if sys.platform == "win32":
            return "windows-x64"
        if sys.platform.startswith("linux"):
            return "linux-x64"
    return None


HOST = host_target()
# The system the engines claim to be: the computer's own, whose fonts and text drawing they show (as AliasMode does).
HOST_OS = {"win32": "windows", "darwin": "macos"}.get(sys.platform, "linux")

# Per build target: the name AliasMode's pin file gives its pins (Chromium) or its platform and arch (Firefox),
# the archive's name ending, and the executable inside it.
CHROMIUM_TARGETS = {
    "windows-x64": ("windows", "windows-x64.zip", "chrome.exe"),
    "linux-x64": ("linux", "linux-x64.tar.zst", "chrome"),
    "macos-arm64": ("macosArm64", "macos-arm64.zip", "Chromium.app/Contents/MacOS/Chromium"),
    "macos-x64": ("macosX64", "macos-x64.zip", "Chromium.app/Contents/MacOS/Chromium"),
}
FIREFOX_TARGETS = {
    "windows-x64": (("win32", "x64"), "win.x86_64.zip", "aliasmode.exe"),
    "linux-x64": (("linux", "x64"), "lin.x86_64.zip", "aliasmode"),
    "macos-arm64": (("darwin", "arm64"), "mac.arm64.zip", "AliasMode.app/Contents/MacOS/aliasmode"),
    "macos-x64": (("darwin", "x64"), "mac.x86_64.zip", "AliasMode.app/Contents/MacOS/aliasmode"),
}


def chromium_build(version: str, release: str, size: int, archive_sha256: str, executable_sha256: str,
                   target: str | None = None) -> Build:
    _, archive, executable = CHROMIUM_TARGETS[target or HOST or "macos-arm64"]
    stem = archive.split(".", 1)[0]
    return Build(
        "AliasMode Chromium", version, release,
        f"https://github.com/aliasmode/aliasmode-chromium/releases/download/v{version}-{release}/aliasmode-chromium-{version}-{archive}",
        size, archive_sha256, f"aliasmode-chromium-{version}-{release}", f"aliasmode-chromium-{version}-{stem}",
        executable, executable_sha256,
    )


def firefox_build(version: str, release: str, size: int, archive_sha256: str, executable_sha256: str,
                  target: str | None = None) -> Build:
    _, archive, executable = FIREFOX_TARGETS[target or HOST or "macos-arm64"]
    return Build(
        "AliasMode Firefox", version, release,
        f"https://github.com/aliasmode/aliasmode-firefox/releases/download/aliasmode-runtime-{version}-{release}/aliasmode-{version}-{archive}",
        size, archive_sha256, f"aliasmode-firefox-{version}-{release}", "", executable, executable_sha256,
    )


# The builds this version of Masq was made with, for each target: (size, archive SHA-256, executable SHA-256).
# Updates replace them (see `update`).
CHROMIUM_PINNED = ("159.0.8154.34", "aliasmode.1", {
    "windows-x64": (214909917, "eb6eb8dc1f11d728f7e4546fefd3433e23e367878c203ab4f2099a41d113b9c3",
                    "e0a1b141108654a41fc4d03d1f6f95c92f16af954e5d8f16bec73a9aba24afcb"),
    "linux-x64": (175301010, "bbc9a86fe2a0632fa79ba898e8834ec75769222c6bb31cee49191e2c3b864982",
                  "fa06640b9efc2b537a2de3775fb70e59f284c15ecf2dcda539ea1026f7c883d5"),
    "macos-arm64": (167691557, "03e4fb374a39159ed83cfc8248cec119ad94cc5669d3f33a3e99aa5f1da2f04c",
                    "cefb8981ec7f4bb55ba94434251f7986d39e448e80a59a407953843690a5aefa"),
    "macos-x64": (177481569, "efb777e3dcaf9692bc6c79ff627b39380421ca18a0145631056bb2c65a2b7cd8",
                  "317d8f62d3cedfc1000a143d2a1f22027c001181fa07134cc3c605e0f76ee097"),
})
FIREFOX_PINNED = ("159.0-beta.43", "r1", {
    "windows-x64": (184213842, "ef1558f2ed83c635a0813c648b0910a83936b7e082001402cb65e0631c3d3543",
                    "4fcd6bb7af22c8a4a236f6858737c68b4b5a35aaba2735b7fdcf3a4b920bc27d"),
    "linux-x64": (168523264, "c2ef1c69892f5bafef32078ade905a13973ebd72e4f92d28894d6a912feae748",
                  "76017e5c29bea3c4d9fa5cc67678c96fc60f457b6816d467907dc9aa59d3cfba"),
    "macos-arm64": (159108846, "82b4d18b68eab2f21e59fe2db3f7626d4c6a7915f41a690ff8c591e293172287",
                    "ff6444b020e43af77fd82f92522d4f57bc9487bc5a94a9f19d6e32a1c9224e54"),
    "macos-x64": (167143088, "ca4440c0f381539e92094ed9f37a3928a5c52dc02626ba9a8614d67fa3b4b660",
                  "a6fda1b19adefbc287d3e6f010ad12d77173d918118c9c3e614a33fa6a107e22"),
})


def pinned_builds(target: str | None = None) -> dict[str, Build]:
    t = target or HOST or "macos-arm64"
    (cv, cr, cp), (fv, fr, fp) = CHROMIUM_PINNED, FIREFOX_PINNED
    return {CHROMIUM: chromium_build(cv, cr, *cp[t], target=t), FIREFOX: firefox_build(fv, fr, *fp[t], target=t)}


BUILDS: dict[str, Build] = pinned_builds()

Progress = Callable[[str], None]
ACTIVE_FILE = "active.json"  # the build each engine launches, once an update replaced the built-in one
ACTIVE_LOCK = ".active.lock"   # held while active.json is rewritten


def supported_host() -> bool:
    return HOST is not None


def default_engines_dir() -> str:
    """Platform-appropriate default directory for downloaded browser engines."""
    env = os.environ.get("MASQ_ENGINES_DIR")
    if env:
        return env
    if sys.platform == "darwin":
        return os.path.expanduser("~/Library/Application Support/Masq/engines")
    if sys.platform == "win32":
        local = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/AppData/Local")
        return os.path.join(local, "Masq", "engines")
    data = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(data, "Masq", "engines")


UNSUPPORTED = "AliasMode engines need Windows x64, Linux x64 or a Mac."


def _lock_file(f) -> None:
    """Holds an exclusive lock on an open file until it is closed: other runners (other processes) wait here."""
    if sys.platform == "win32":
        import msvcrt
        f.seek(0)
        while True:
            try:
                msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)   # retries for 10 s, then raises
                return
            except OSError:
                continue
    else:
        import fcntl
        fcntl.flock(f, fcntl.LOCK_EX)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def active_build(engines_dir: str | Path, engine: str) -> Build:
    """The build to use: the one last updated to, unless this Masq came with a newer one pinned."""
    try:
        saved = Build(**json.loads((Path(engines_dir) / ACTIVE_FILE).read_text())[engine])
    except (OSError, ValueError, KeyError, TypeError):
        return BUILDS[engine]
    return BUILDS[engine] if _newer(BUILDS[engine], saved) else saved


_ACTIVE_LOCK = threading.Lock()


def _set_active(engines_dir: str | Path, engine: str, build: Build) -> None:
    """Records `build` as the one in use. Two updates finishing at once (Chromium and Firefox run side by side, and
    runners run side by side) each keep the other's entry: the file is read and written under a lock."""
    path = Path(engines_dir) / ACTIVE_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    with _ACTIVE_LOCK, open(path.parent / ACTIVE_LOCK, "w") as lock:
        _lock_file(lock)
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            data = {}
        data[engine] = build.__dict__
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".active-", suffix=".tmp")
        with os.fdopen(fd, "w") as f:
            f.write(json.dumps(data, indent=2))
        os.replace(tmp, path)


def _executable(engines_dir: str | Path, build: Build) -> Path:
    return Path(engines_dir) / build.dir / build.executable


def status(engines_dir: str | Path) -> dict:
    out = {}
    for engine in BUILDS:
        b = active_build(engines_dir, engine)
        out[engine] = {"label": b.label, "version": b.version, "release": b.release, "size": b.size,
                       "supported": supported_host(), "installed": _executable(engines_dir, b).is_file()}
    # Chromium takes any screen size as a launch setting; Firefox only the ones below. Left out when they
    # can't be worked out, which the app reads as no limit known.
    screens = firefox_screens() if supported_host() else []
    if screens:
        out[FIREFOX]["screens"] = screens
    return out


# Screen sizes of Macs and common monitors, as a browser reports them (points, not Retina pixels).
SCREENS = [(1280, 720), (1280, 800), (1366, 768), (1440, 900), (1470, 956), (1512, 982), (1536, 864), (1680, 1050),
               (1710, 1107), (1710, 1112), (1728, 1117), (1800, 1169), (1920, 1080), (1920, 1200), (2240, 1260),
               (2560, 1440), (2560, 1600), (3440, 1440), (3840, 1600), (3840, 2160)]


FIREFOX_SCREEN_SEEDS = (12345, 48213, 77120)


def firefox_screens() -> list[list[int]]:
    """The sizes in SCREENS that AliasMode Firefox can show to sites.

    Its device is copied from recordings of real computers running this system, so a size exists only when one of them has it,
    and which do changes with every update of that data. Asked for another size the generator hands
    back a different screen, or no device at all (see firefox_device).
    """
    try:
        from browserforge.fingerprints import Screen
        from camoufox.fingerprints import generate_fingerprint
    except ImportError:
        return []
    out = []
    mark = {"macos": "Mac", "windows": "Win", "linux": "Linux"}[HOST_OS]
    # The generator draws at random: a size counts only when every one of a few fixed draws gives it, so the list is the
    # same on every call and a profile's own draw (seeded, see firefox_device) is very likely to give it too.
    state = random.getstate()
    try:
        for w, h in SCREENS:
            for seed in FIREFOX_SCREEN_SEEDS:
                random.seed(seed)
                try:
                    fp = generate_fingerprint(screen=Screen(min_width=w, max_width=w, min_height=h, max_height=h), os=HOST_OS)
                except ValueError:
                    break
                if (fp.screen.width, fp.screen.height) != (w, h) or mark not in fp.navigator.platform:
                    break
            else:
                out.append([w, h])
    finally:
        random.setstate(state)
    return out


def _download(url: str, part: Path, size: int, progress: Progress | None, label: str) -> None:
    """Resumable download: a broken transfer continues where it stopped, also in a later run."""
    import httpx

    last_error: Exception | None = None
    for _ in range(5):
        have = part.stat().st_size if part.exists() else 0
        if have > size:
            part.unlink()
            have = 0
        if have == size:
            return
        try:
            headers = {"Range": f"bytes={have}-"} if have else {}
            with httpx.stream("GET", url, headers=headers, follow_redirects=True, timeout=httpx.Timeout(30.0, read=60.0)) as r:
                resume = have and r.status_code == 206
                if r.status_code not in (200, 206) or (r.status_code == 206 and not resume):
                    raise RuntimeError(f"download answered HTTP {r.status_code}")
                with open(part, "ab" if resume else "wb") as f:
                    got = have if resume else 0
                    shown = -1
                    for chunk in r.iter_bytes(1 << 20):
                        f.write(chunk)
                        got += len(chunk)
                        pct = got * 100 // size
                        if progress and pct != shown:
                            shown = pct
                            progress(f"Downloading {label}, {min(pct, 100)}%")
        except Exception as e:  # network hiccup: retry, resuming the saved part
            last_error = e
    if not part.exists() or part.stat().st_size != size:
        raise RuntimeError(f"Couldn't download {label}: {last_error or 'the download ended early'}")


def _install(root: Path, b: Build, progress: Progress | None) -> Path:
    """Downloads, verifies and unpacks one build (if it isn't there already). Returns its executable."""
    target, exe = root / b.dir, _executable(root, b)
    if exe.is_file() and _sha256(exe) == b.executable_sha256:
        return exe
    root.mkdir(parents=True, exist_ok=True)
    # Two profiles launching at once share one download.
    with open(root / f".{b.dir}.lock", "w") as lock:
        _lock_file(lock)
        if exe.is_file() and _sha256(exe) == b.executable_sha256:
            return exe
        part = _part(root, b)
        _download(b.url, part, b.size, progress, b.label)
        if progress:
            progress(f"Checking {b.label}")
        if _sha256(part) != b.archive_sha256:
            part.unlink()
            raise RuntimeError(f"The {b.label} download didn't match its pinned SHA-256, so it was discarded.")
        # A runner ended in the middle of unpacking (the app quit, a stop that ran out of time) left its folder
        # behind, hundreds of megabytes each time. Nobody else can be unpacking this build: the lock is held.
        for old in root.glob(f".{b.dir}-*"):
            if old.is_dir() and old.name[len(b.dir) + 2:].isdigit():
                shutil.rmtree(old, ignore_errors=True)
        tmp = root / f".{b.dir}-{os.getpid()}"
        tmp.mkdir()
        try:
            _unpack(b.url, part, tmp)
            src = tmp / b.root if b.root else tmp
            if _sha256(src / b.executable) != b.executable_sha256:
                raise RuntimeError(f"The {b.label} archive held an unexpected executable.")
            shutil.rmtree(target, ignore_errors=True)
            os.replace(src, target)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        part.unlink(missing_ok=True)
    return exe


def _unpack(url: str, archive: Path, into: Path) -> None:
    """Unpacks with the system's own tools, as AliasMode does: they keep the files' permissions and symlinks, and on
    macOS the app bundle's code signature (ditto)."""
    if url.endswith(".tar.zst"):
        cmd = ["tar", "--zstd", "-xf", str(archive), "-C", str(into)]
    elif sys.platform == "darwin":
        cmd = ["ditto", "-x", "-k", str(archive), str(into)]
    elif sys.platform == "win32":
        cmd = [os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "tar.exe"), "-xf", str(archive), "-C", str(into)]
    else:
        cmd = ["unzip", "-q", str(archive), "-d", str(into)]
    if not (shutil.which(cmd[0]) or os.path.isfile(cmd[0])):
        raise RuntimeError(f"Unpacking the browser needs {os.path.basename(cmd[0])}. Install it, then try again.")
    if url.endswith(".tar.zst") and not shutil.which("zstd"):
        raise RuntimeError("Unpacking AliasMode Chromium needs zstd. Install it (for example `sudo apt install zstd`), then try again.")
    done = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if done.returncode != 0:
        raise RuntimeError(f"Couldn't unpack the browser: {(done.stderr or done.stdout).strip()[:300]}")


def _part(root: Path, b: Build) -> Path:
    """Where a build's archive is saved while it downloads."""
    return root / f".{b.dir}.part"


@dataclass
class Download:
    """One browser a first start fetches (see `fetch_all`)."""
    label: str
    total: int                    # bytes; a guess when `estimated`, for a server that says no size ahead
    fetched: Callable[[], int]    # bytes saved so far
    run: Callable[[], Any]
    estimated: bool = False


def folder_size(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return total


def downloads(engines_dir: str | Path, skip: set[str] | frozenset[str] = frozenset()) -> list[Download]:
    """The AliasMode engines this computer doesn't have yet, but not those in `skip`. Neither needs a license key."""
    root = Path(engines_dir)
    if not supported_host():
        return []

    def fetched(b: Build) -> int:
        if _executable(root, b).is_file():
            return b.size
        try:
            return min(_part(root, b).stat().st_size, b.size)  # a download a run before broke off counts too
        except OSError:
            return 0

    builds = [active_build(root, e) for e in (CHROMIUM, FIREFOX) if e not in skip]
    return [Download(b.label, b.size, lambda b=b: fetched(b), lambda b=b: _install(root, b, None))
            for b in builds if not _executable(root, b).is_file()]


def fetch_all(items: list[Download], report: Callable[[int, int, bool, list[str]], None]) -> dict:
    """Fetches `items` side by side. `report(done, total, estimated, labels)` hears the bytes so far, first before
    anything downloads and then about twice a second. A guessed total grows when more than that arrives. One that
    fails doesn't stop the others; the failures are raised together once all have finished."""
    if not items:
        return {"downloaded": []}
    peak = [0] * len(items)
    labels, estimated = [d.label for d in items], any(d.estimated for d in items)

    def totals(finished: list[bool]) -> tuple[int, int]:
        done = total = 0
        for i, d in enumerate(items):
            peak[i] = max(peak[i], d.fetched())
            size = max(d.total, peak[i]) if d.estimated else d.total
            total += size
            done += size if finished[i] else min(peak[i], size)
        return done, total

    with ThreadPoolExecutor(max_workers=len(items)) as pool:
        jobs = [pool.submit(d.run) for d in items]
        left = set(jobs)
        while left:
            report(*totals([j.done() for j in jobs]), estimated, labels)
            _, left = wait(left, timeout=0.5)
    errors = [str(j.exception()) for j in jobs if j.exception()]
    if errors:
        raise RuntimeError("\n".join(errors))
    return {"downloaded": labels}


def ensure(engines_dir: str | Path, engine: str, progress: Progress | None = None) -> Path:
    """The active build's verified executable, downloading and unpacking it the first time."""
    if engine not in BUILDS:
        raise ValueError(f"Unknown browser engine {engine!r}")
    if not supported_host():
        raise RuntimeError(UNSUPPORTED)
    return _install(Path(engines_dir), active_build(engines_dir, engine), progress)


# ---------------------------------------------------------------------------
# Updates: follow the builds that AliasMode's own app pins
# ---------------------------------------------------------------------------
# AliasMode publishes test builds ("gates-candidate-…") next to the real ones, and marks every
# release as a pre-release, so "latest release" means nothing. A build counts as an update once
# the AliasMode app (github.com/aliasmode/aliasmode, main) pins it with its archive and
# executable SHA-256. GitHub's own digest of the archive has to agree with that pin.

PIN_SOURCES = {
    CHROMIUM: "https://raw.githubusercontent.com/aliasmode/aliasmode/main/aliasmode-chromium.ts",
    FIREFOX: "https://raw.githubusercontent.com/aliasmode/aliasmode/main/firefox-install.ts",
}
_HEX64 = re.compile(r"^[0-9a-f]{64}$")


def _const(src: str, name: str) -> str:
    m = re.search(rf'\b{name}\s*=\s*"([^"\n]+)"', src)
    if not m:
        raise ValueError(f"{name} not found")
    return m.group(1)


def _field(block: str, name: str) -> str:
    m = re.search(rf'\b{name}:\s*"([^"\n]+)"', block)
    if not m:
        raise ValueError(f"{name} not found")
    return m.group(1)


def _checked(b: Build) -> Build:
    if not (_HEX64.match(b.archive_sha256) and _HEX64.match(b.executable_sha256)):
        raise ValueError("a pinned SHA-256 is malformed")
    if not re.fullmatch(r"[0-9][0-9A-Za-z.\-]*", b.version) or not re.fullmatch(r"[0-9A-Za-z.\-]+", b.release):
        raise ValueError("the pinned version is malformed")
    if b.executable.startswith("/") or ".." in Path(b.executable).parts:
        raise ValueError("the pinned executable path is unsafe")
    return b


def _spread_pins(src: str, block: str) -> str:
    """The build block with the PINS entry it spreads in (`...PINS.macosArm64`) added, where AliasMode now keeps
    each target's SHA-256 values and size. Fields written in the block itself come first, so they win."""
    ref = re.search(r"\.\.\.PINS\.(\w+)", block)
    if not ref:
        return block
    pins = re.search(r"const PINS = \{(.*?)\n\};", src, re.S)
    entry = pins and re.search(rf"\b{ref.group(1)}:\s*\{{(.*?)\}}", pins.group(1), re.S)
    if not entry:
        raise ValueError(f"PINS.{ref.group(1)} not found")
    return block + "\n" + entry.group(1)


# The build block of each target in aliasmode-chromium.ts.
_CHROMIUM_BLOCKS = {"windows-x64": "WINDOWS_BUILD", "linux-x64": "LINUX_BUILD", "macos-arm64": "MACOS_BUILD",
                    "macos-x64": "MACOS_X64_BUILD"}


def parse_chromium_pin(src: str, size: int, target: str | None = None) -> Build:
    t = target or HOST
    if t is None:
        raise ValueError("no build for this computer")
    block = re.search(rf"const {_CHROMIUM_BLOCKS[t]} = \{{(.*?)\}};", src, re.S)
    if not block or CHROMIUM_TARGETS[t][1] not in block.group(1):
        raise ValueError(f"no {t} build pinned")
    b = _spread_pins(src, block.group(1))
    return _checked(chromium_build(_const(src, "OWN_VERSION"), _const(src, "OWN_RELEASE"), size,
                                   _field(b, "archiveSha256"), _field(b, "executableSha256"), target=t))


def parse_firefox_pin(src: str, size: int, target: str | None = None) -> Build:
    t = target or HOST
    if t is None:
        raise ValueError("no build for this computer")
    (plat, arch), _, executable = FIREFOX_TARGETS[t]
    release = re.search(r"FIREFOX_RUNTIME_RELEASE = `aliasmode-runtime-\$\{FIREFOX_RUNTIME_VERSION\}-(r\d+)`", src)
    block = re.search(rf'\{{\s*platform: "{plat}", arch: "{arch}",(.*?)\}}', src, re.S)
    if not release or not block:
        raise ValueError(f"no {t} build pinned")
    b = block.group(1)
    if _field(b, "executablePath") != executable:
        raise ValueError(f"the pinned {t} executable moved")
    return _checked(firefox_build(_const(src, "FIREFOX_RUNTIME_VERSION"), release.group(1), size,
                                  _field(b, "archiveSha256"), _field(b, "executableSha256"), target=t))


def _newer(a: Build, b: Build) -> bool:
    """Whether build `a` is newer than `b`: version first (a release comes after its own betas: 156.0.1 is newer
    than 156.0.1-beta.36), then AliasMode's rebuild number."""
    def key(x: Build) -> tuple:
        m = re.match(r"\s*([\d.]+)(.*)", x.version)
        core, tag = (m.group(1), m.group(2)) if m else ("", x.version)
        rebuild = re.findall(r"\d+", x.release)
        final = not re.search(r"[A-Za-z]", tag)
        return ([int(n) for n in re.findall(r"\d+", core)], final, [int(n) for n in re.findall(r"\d+", tag)],
                int(rebuild[-1]) if rebuild else 0)
    return key(a) > key(b)


def _release_asset(url: str) -> tuple[int, str | None]:
    """(size, sha256 GitHub reports) of a release download URL."""
    import httpx

    m = re.match(r"https://github\.com/([^/]+/[^/]+)/releases/download/([^/]+)/(.+)$", url)
    if not m:
        raise ValueError("unexpected download URL")
    repo, tag, name = m.groups()
    r = httpx.get(f"https://api.github.com/repos/{repo}/releases/tags/{tag}", timeout=15.0,
                  headers={"Accept": "application/vnd.github+json"})
    r.raise_for_status()
    asset = next((a for a in r.json().get("assets", []) if a.get("name") == name), None)
    if not asset:
        raise ValueError(f"{name} isn't in release {tag}")
    digest = asset.get("digest") or ""
    return int(asset["size"]), digest[len("sha256:"):] if digest.startswith("sha256:") else None


def pinned_upstream(engine: str) -> Build:
    """The build AliasMode's app ships now."""
    import httpx

    src = httpx.get(PIN_SOURCES[engine], timeout=15.0, follow_redirects=True)
    src.raise_for_status()
    parse = parse_chromium_pin if engine == CHROMIUM else parse_firefox_pin
    draft = parse(src.text, 0)
    size, digest = _release_asset(draft.url)
    if digest and digest != draft.archive_sha256:
        raise ValueError("GitHub's checksum of the archive doesn't match AliasMode's pin")
    return Build(**{**draft.__dict__, "size": size})


async def _smoke(engine: str, build: Build, exe: Path) -> None:
    """Opens the new build headless with a throwaway profile, the way a real launch does."""
    import tempfile

    with tempfile.TemporaryDirectory(prefix="masq-smoke-") as tmp:
        profile = {"engine": engine, "user_data_dir": str(Path(tmp) / "udd"), "fingerprint_seed": 10001,
                   "screen_w": 1440, "screen_h": 900, "proxy": "", "geoip": False}
        Path(profile["user_data_dir"]).mkdir()
        ctx = await launch(profile, "", Path(tmp), headless=True, offline=True, build=build, exe=exe)
        try:
            page = ctx.pages[0] if ctx.pages else await ctx.new_page()
            ua = await page.evaluate("navigator.userAgent")
            want = f"Firefox/{build.version.split('.')[0]}" if engine == FIREFOX else "Chrome/"
            if want not in ua:
                raise RuntimeError(f"unexpected user agent {ua!r}")
        finally:
            await ctx.close()


def _prune(root: Path, engine: str, keep: set[str], running: Callable[[], list[str] | None] | None = None) -> None:
    """Removes this engine's older builds, keeping `keep` (the new one and the one before it, which profiles that are
    open right now may still be running from) and any other a browser on this computer still runs from: those go
    at a later start (oldbuilds). When the running browsers can't be listed, no build folder goes."""
    import oldbuilds

    prefix = f"{engine}-"  # build folders are named after their engine
    procs: list[str] | None = None
    listed = False
    for entry in root.iterdir():
        name = entry.name.lstrip(".")
        if name.startswith(prefix) and not any(name.startswith(k) for k in keep):
            if entry.is_dir():
                if not entry.name.startswith("."):          # a build (not a half-unpacked leftover)
                    if not listed:
                        procs, listed = (running or oldbuilds.running_executables)(), True
                    if procs is None or oldbuilds._in_use(entry, procs):
                        continue
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)


def update(engines_dir: str | Path, engine: str) -> dict:
    """Installs the build AliasMode ships now if it's newer and opens cleanly. Never asks."""
    root = Path(engines_dir)
    current = active_build(root, engine)
    if not supported_host():
        return {"status": "skipped", "message": UNSUPPORTED}
    if not _executable(root, current).is_file():
        return {"status": "skipped", "version": current.name, "message": "Not downloaded yet"}
    try:
        latest = pinned_upstream(engine)
    except Exception as e:
        return {"status": "failed", "version": current.name, "message": f"Couldn't check for updates: {e}"}
    if not _newer(latest, current):
        return {"status": "current", "version": current.name}
    try:
        exe = _install(root, latest, None)
        asyncio.run(_smoke(engine, latest, exe))
    except Exception as e:
        shutil.rmtree(root / latest.dir, ignore_errors=True)
        return {"status": "failed", "version": current.name, "message": f"{latest.name} didn't pass its check, kept {current.name}: {e}"}
    _set_active(root, engine, latest)
    _prune(root, engine, {latest.dir, current.dir})
    return {"status": "updated", "from": current.name, "version": latest.name}


# ---------------------------------------------------------------------------
# Location: the proxy's exit decides time zone, language and the WebRTC address
# ---------------------------------------------------------------------------

@dataclass
class Geo:
    timezone: str | None = None
    locale: str | None = None
    ip: str | None = None


def with_scheme(proxy: str | None) -> str | None:
    """A proxy written as host:port (an HTTP one, which Masq accepts) with http:// before it. The exit-IP lookup
    reads the address as a URL: without a scheme it found no exit at all, so a working proxy failed its test, a
    profile that takes its time zone from the exit didn't open, and WebRTC wasn't given the exit's address."""
    return proxy if not proxy or "://" in proxy else f"http://{proxy}"


def resolve_geo(profile: dict, proxy: str | None) -> Geo:
    from cloakbrowser.geoip import resolve_proxy_exit_ip, resolve_proxy_geo_with_ip

    proxy = with_scheme(proxy)
    if profile.get("geoip"):
        tz, locale, ip = resolve_proxy_geo_with_ip(proxy)
        return Geo(tz, locale, ip)
    geo = Geo(profile.get("timezone") or None, profile.get("locale") or None)
    if proxy:  # WebRTC should still show the exit, not nothing
        try:
            geo.ip = resolve_proxy_exit_ip(proxy)
        except Exception:
            pass
    return geo


def _coords(ip: str) -> tuple[float, float, float] | None:
    try:
        import geoip2.database
        from cloakbrowser.geoip import _ensure_geoip_db  # the City database CloakBrowser already keeps

        db = _ensure_geoip_db()
        if not db:
            return None
        with geoip2.database.Reader(str(db)) as r:
            loc = r.city(ip).location
        if loc.latitude is None or loc.longitude is None:
            return None
        return loc.latitude, loc.longitude, float(loc.accuracy_radius or 50)
    except Exception:
        return None


def _is_ipv4(ip: str | None) -> bool:
    try:
        return ip is not None and ipaddress.ip_address(ip).version == 4
    except ValueError:
        return False


# ---------------------------------------------------------------------------
# AliasMode Chromium
# ---------------------------------------------------------------------------

def _chromium_proxy(proxy: str) -> str:
    """The proxy as --proxy-server takes it; the engine reads the login straight from it. The flag is a list of
    rules in which `=`, `;` and `,` have a meaning, so a login with one of them in it was read as something else:
    with `=` the browser used no proxy at all and loaded sites from the computer's own address (measured on the
    engine, as was that it reads %XX back). So the login is written with everything but letters, digits and -._~
    as %XX; one written that way already stays as it is. socks5h:// is refused with a login, and socks5:// already
    resolves names on the proxy."""
    scheme, sep, rest = proxy.partition("://")
    if not sep:
        scheme, rest = "http", proxy
    scheme = scheme.lower()
    if scheme == "socks5h":
        scheme = "socks5"
    login, at, host = re.split(r"[/?#]", rest, maxsplit=1)[0].rpartition("@")
    if at:
        user, colon, password = login.partition(":")
        login = quote(unquote(user), safe="") + (colon and ":" + quote(unquote(password), safe=""))
    return f"{scheme}://{login}{at}{host}"


# What a window leaves of its screen's height for the menu bar and Dock (or the taskbar).
SCREEN_HEADROOM = 130


def window_args(sw: int, sh: int) -> list[str]:
    """A Chromium window that fits inside the claimed screen (sw x sh). Left alone, the window opens maximized on
    the real display, and a page wider than its screen gives the profile away. The height leaves room for the
    menu bar and Dock."""
    return [f"--window-size={min(sw, max(800, round(sw * 0.8)))},{min(round(sh * 0.85), sh - SCREEN_HEADROOM)}", "--window-position=0,0"]


def window_limit(sw: int, sh: int) -> tuple[int, int]:
    """The largest window a profile claiming an sw x sh screen may have (Arrange Windows never grows one past it)."""
    return sw, sh - SCREEN_HEADROOM


# On a Mac, Chromium copies its whole app (~800 MB, an APFS clone) to a temp folder at every start and deletes the
# copy only when it shuts down normally. A browser that was killed or crashed left its copy behind: 193 had piled up
# in $TMPDIR/../X/org.chromium.Chromium.code_sign_clone. The copy only guards against the app being updated in place
# while it runs, and Masq never does that (a new engine build goes into a new folder), so every Chromium engine
# starts with the copying turned off. Other systems don't have the feature and ignore the name.
NO_CODE_SIGN_CLONE = "MacAppCodeSignClone"


# A browser closed from its own window (macOS keeps Chromium running with no window until Masq stops it) or stopped
# by Masq is recorded as not shut down cleanly, and the next start shows "Restore pages? Chromium didn't shut down
# correctly". Masq restores tabs itself (the profile's Restore tabs setting), so that bubble is only noise: the switch
# hides it and mark_clean_exit stops the profile remembering a crash at all.
NO_RESTORE_BUBBLE = "--hide-crash-restore-bubble"


def mark_clean_exit(user_data_dir: str | Path) -> None:
    """Records the profile's last exit as a normal one, as Chromium itself does when it quits by its own menu."""
    prefs = Path(user_data_dir) / "Default" / "Preferences"
    try:
        data = json.loads(prefs.read_text(encoding="utf-8"))
    except (OSError, ValueError):  # a new profile has none yet; a damaged file is Chromium's to repair
        return
    profile = data.get("profile") if isinstance(data, dict) else None
    if not isinstance(profile, dict) or (profile.get("exit_type") in (None, "Normal") and profile.get("exited_cleanly") is not False):
        return
    profile["exit_type"] = "Normal"
    profile["exited_cleanly"] = True
    fd, tmp = tempfile.mkstemp(dir=prefs.parent, prefix=".Preferences-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, separators=(",", ":"))
        os.replace(tmp, prefs)
    except OSError:
        Path(tmp).unlink(missing_ok=True)


def merge_disable_features(args: list[str], *base: str) -> list[str]:
    """`args` with `base` and every --disable-features in them folded into one switch at the end: Chromium keeps
    only the last --disable-features on its command line, so a second one would switch the first list back on."""
    features: list[str] = list(base)
    rest = []
    for a in args:
        if a.startswith("--disable-features="):
            features += [f for f in a.split("=", 1)[1].split(",") if f.strip()]
        else:
            rest.append(a)
    return [*rest, "--disable-features=" + ",".join(dict.fromkeys(features))]


_PW_FEATURES: list[tuple[str, ...] | None] = []


def playwright_disabled_features() -> tuple[str, ...] | None:
    """The --disable-features list Playwright puts on every Chromium launch, before the caller's args, read from
    the installed driver (it changes between Playwright releases); None when it can't be found. A caller that adds
    its own --disable-features must repeat this list in it, or Chromium drops it."""
    if not _PW_FEATURES:
        _PW_FEATURES.append(_read_playwright_disabled_features())
    return _PW_FEATURES[0]


def _read_playwright_disabled_features() -> tuple[str, ...] | None:
    try:
        import playwright

        lib = Path(playwright.__file__).parent / "driver" / "package" / "lib"
        src = next(f.read_text(encoding="utf-8", errors="replace")
                   for f in (lib / "server" / "chromium" / "chromiumSwitches.js", lib / "coreBundle.js") if f.is_file())
    except (ImportError, OSError, StopIteration):
        return None
    at = re.search(r"\bdisabledFeatures\s*=\s*\[", src)
    if not at:
        return None
    # Comments go first: a "]" or a quoted word in one must not count. An entry under a condition
    # (`mode ? "Name" : ""`) is not part of the default list.
    body = re.sub(r"//[^\n]*", "", src[at.end():at.end() + 6000]).split("]", 1)[0]
    body = re.sub(r"[\w.]+\s*\?\s*[\"'][^\"']*[\"']\s*:\s*[\"'][^\"']*[\"']", "", body)
    names = tuple(re.findall(r"[\"']([A-Za-z0-9_]+)[\"']", body))
    # A reshaped source would give a short or empty list; trust it only if it is a real list holding the one name
    # Playwright has always had there (1.66 dropped "Translate", so that one can't be asked for).
    return names if "MediaRouter" in names and len(names) >= 3 else None


def no_sandbox() -> bool:
    """Opt-in sandbox bypass for containers/Codespaces where Chromium's user-namespace sandbox is blocked."""
    return os.environ.get("MASQ_NO_SANDBOX", "").strip().lower() in ("1", "true", "yes")


def chromium_options(profile: dict, exe: Path, geo: Geo, *, headless: bool, cdp: bool) -> dict:
    """kwargs for playwright's chromium.launch_persistent_context."""
    from cloakbrowser.config import IGNORE_DEFAULT_ARGS

    seed = int(profile["fingerprint_seed"])
    args = [f"--fingerprint={seed}", f"--fingerprint-platform={HOST_OS}", "--fingerprint-noise"]
    sw, sh = int(profile.get("screen_w") or 0), int(profile.get("screen_h") or 0)
    if sw and sh:
        args += [f"--fingerprint-screen-width={sw}", f"--fingerprint-screen-height={sh}", *window_args(sw, sh)]
    if profile.get("gpu_mode") == "custom":
        if profile.get("gpu_vendor"):
            args.append(f"--fingerprint-gpu-vendor={profile['gpu_vendor']}")
        if profile.get("gpu_renderer"):
            args.append(f"--fingerprint-gpu-renderer={profile['gpu_renderer']}")
    if geo.timezone:
        args.append(f"--fingerprint-timezone={geo.timezone}")
    if geo.locale:
        args.append(f"--fingerprint-locale={geo.locale}")
    proxy = (profile.get("proxy") or "").strip()
    if proxy:
        args += [f"--proxy-server={_chromium_proxy(proxy)}", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]
        if geo.ip:
            # Behind the proxy WebRTC sends nothing and shows the exit IP as its public address.
            args.append(f"--fingerprint-webrtc-ip={geo.ip}")
    if sys.platform == "darwin":
        # Builds with different signatures share one "Chromium Safe Storage" Keychain item, and
        # macOS stops the second one with a password prompt.
        args.append("--use-mock-keychain")
    elif sys.platform == "win32":
        # Chrome blocks WebGL on a computer with no graphics card and in most remote desktop sessions, and the
        # profile then shows no card at all; with the blocklist ignored it shows the card its seed picks.
        args.append("--ignore-gpu-blocklist")
    else:
        # On Linux builds would share the desktop keyring item the same way, and a locked or missing keyring
        # stops the browser with a password dialog.
        args.append("--password-store=basic")
    # A Google login would otherwise be bound to this computer's secure hardware (DeviceBoundSessions, below) and
    # sign itself in to the browser, which then signs the web session out on the next launch.
    args.append("--allow-browser-signin=false")
    ignore = [*IGNORE_DEFAULT_ARGS, "--disable-component-update"]
    exts = [os.path.abspath(e) for e in profile.get("extension_paths") or [] if e.strip()]
    if exts:
        args += [f"--load-extension={','.join(exts)}", f"--disable-extensions-except={','.join(exts)}"]
        ignore.append("--disable-extensions")
    args += [a for a in profile.get("launch_args") or [] if a.strip()]
    # This list replaces Playwright's, as it always has for this engine. A --disable-features among the profile's
    # own launch args joins it instead of replacing it.
    args = merge_disable_features(args, "DeviceBoundSessions", "EnableBoundSessionCredentials", NO_CODE_SIGN_CLONE)
    args.append(NO_RESTORE_BUBBLE)
    if cdp:
        args.append("--remote-debugging-port=0")
    # Playwright adds --no-sandbox unless told otherwise; that turns off Chromium's process sandbox and
    # puts an "unsupported command-line flag" bar on every window. Keep it on unless MASQ_NO_SANDBOX=1 is set.
    return {"executable_path": str(exe), "headless": headless, "args": args, "ignore_default_args": ignore,
            "no_viewport": True, "chromium_sandbox": not no_sandbox()}


# ---------------------------------------------------------------------------
# AliasMode Firefox
# ---------------------------------------------------------------------------

# Keys the engine no longer reads (properties.json marks them removed) or that each launch sets.
_DROPPED = {"canvas:aaOffset", "canvas:aaCapOffset", "canvas:seed", "humanize", "humanize:maxTime", "humanize:minTime"}
FIREFOX_CONFIG_FILE = "firefox.json"


def _seed32(seed: int, key: str) -> int:
    return int.from_bytes(hashlib.sha256(f"{seed}:{key}".encode()).digest()[:4], "big")


def firefox_device(profile: dict, exe: Path, state_dir: Path, version: str) -> tuple[dict, dict]:
    """The profile's device (screen, CPU, fonts, graphics, user agent) and its startup prefs.

    Drawn once from the fingerprint seed with Camoufox's generator and kept in the state dir, so the
    profile shows the same machine on every launch, also after a generator or engine update (an
    engine update only moves the Firefox version in the user agent, as a real upgrade does). A new
    seed or screen draws a new device.
    """
    from browserforge.fingerprints import Screen
    from camoufox.addons import DefaultAddons
    from camoufox.utils import launch_options

    seed = int(profile["fingerprint_seed"])
    w, h = int(profile.get("screen_w") or 0), int(profile.get("screen_h") or 0)
    gpu = [profile.get("gpu_vendor") or "", profile.get("gpu_renderer") or ""] if profile.get("gpu_mode") == "custom" else None
    key = {"seed": seed, "screen": [w, h], "gpu": gpu}
    if HOST_OS != "macos":
        key["os"] = HOST_OS  # a device drawn for another system (a data folder carried over) is drawn again
    path = state_dir / FIREFOX_CONFIG_FILE
    try:
        saved = json.loads(path.read_text())
        if {k: v for k, v in saved.get("key", {}).items() if k != "engine"} == key:
            return saved["config"], saved["prefs"]
    except (OSError, ValueError, KeyError):
        pass

    # Camoufox looks for properties.json (the engine's list of config keys) beside the path it is given; on macOS
    # it sits in Contents/Resources, elsewhere beside the program.
    resources = exe.parent.parent / "Resources" / exe.name if sys.platform == "darwin" else exe
    # A Mac's graphics are Apple's; elsewhere the generator picks a card that fits the system.
    webgl = tuple(gpu) if gpu and all(gpu) else ("Apple", "Apple M1, or similar") if HOST_OS == "macos" else None

    def draw(screen):
        random.seed(seed)
        try:
            import numpy
            numpy.random.seed(seed % 2**32)
        except ImportError:
            pass
        return launch_options(
            os=HOST_OS, ff_version=int(version.split(".")[0]), executable_path=resources,
            exclude_addons=[DefaultAddons.UBO], webgl_config=webgl, headless=False, env={}, i_know_what_im_doing=True,
            screen=screen,
        )

    try:
        opts = draw(Screen(min_width=w, max_width=w, min_height=h, max_height=h) if w and h else None)
    except ValueError:
        # The devices are recordings of real computers, and for some sizes there is none: the generator then
        # gives up. A device that fits the seed alone beats a browser that won't start; the app offers
        # Firefox profiles only sizes that exist (firefox_screens) and says so where one doesn't.
        if not (w and h):
            raise
        opts = draw(None)
    env = opts["env"]
    chunks = sorted((k for k in env if k.startswith("CAMOU_CONFIG_")), key=lambda k: int(k.rsplit("_", 1)[1]))
    config = {k: v for k, v in json.loads("".join(str(env[k]) for k in chunks)).items() if k not in _DROPPED}
    prefs = dict(opts.get("firefox_user_prefs") or {})
    path.write_text(json.dumps({"key": key, "config": config, "prefs": prefs}))
    return config, prefs


def _chunked_env(name: str, value: str) -> dict:
    # ASCII-only JSON in 2047-character pieces, as the engine reads it on every platform.
    return {f"{name}_{i // 2047 + 1}": value[i:i + 2047] for i in range(0, len(value), 2047)}


def _firefox_proxy(proxy: str) -> tuple[dict | None, tuple | None]:
    """(playwright proxy option, upstream for the local relay). Playwright refuses SOCKS5 with a
    login in Firefox, so that kind goes through a relay on 127.0.0.1 that adds the login."""
    if not proxy:
        return None, None
    u = urlparse(proxy if "://" in proxy else f"http://{proxy}")
    scheme = u.scheme.lower()
    user, password = unquote(u.username or ""), unquote(u.password or "")
    if scheme in ("socks5", "socks5h") and user:
        return None, (u.hostname, u.port or 1080, user, password)
    host = f"[{u.hostname}]" if ":" in (u.hostname or "") else u.hostname   # an IPv6 address keeps its brackets
    opt: dict = {"server": f"{'socks5' if scheme == 'socks5h' else scheme}://{host}:{u.port or (1080 if scheme.startswith('socks') else 443 if scheme == 'https' else 80)}"}
    if user:
        opt.update(username=user, password=password)
    return opt, None


def _firefox_version(config: dict, major: str) -> None:
    """Puts the installed Firefox version into the user agent."""
    for k in ("navigator.userAgent", "headers.User-Agent"):
        if isinstance(config.get(k), str):
            config[k] = re.sub(r"Firefox/\d+\.0", f"Firefox/{major}.0", re.sub(r"rv:\d+\.0\)", f"rv:{major}.0)", config[k]))


def firefox_options(profile: dict, exe: Path, state_dir: Path, geo: Geo, *, headless: bool, humanize: bool,
                    version: str) -> tuple[dict, tuple | None]:
    """kwargs for playwright's firefox.launch_persistent_context, and the relay upstream if one is needed."""
    from camoufox.locale import handle_locales

    seed = int(profile["fingerprint_seed"])
    device, base_prefs = firefox_device(profile, exe, state_dir, version)
    config = dict(device)
    _firefox_version(config, version.split(".")[0])
    # Without these every profile on this computer reads back the same canvas pixels and text widths.
    config["aliasmode:canvasSeed"] = _seed32(seed, "aliasmode:canvasSeed")
    config["aliasmode:textSeed"] = _seed32(seed, "aliasmode:textSeed")
    cores = os.cpu_count() or 8
    if int(config.get("navigator.hardwareConcurrency") or 0) > cores:
        config["navigator.hardwareConcurrency"] = cores  # pages can measure the real count
    if geo.timezone:
        config["timezone"] = geo.timezone
    if geo.locale:
        handle_locales(geo.locale, config)
    proxy = (profile.get("proxy") or "").strip()
    prefs = {**base_prefs, "juggler.networkDetail": False}  # Playwright's response copies slow busy sites down
    if proxy:
        if geo.ip:
            coords = _coords(geo.ip)
            if coords:
                config["geolocation:latitude"], config["geolocation:longitude"], config["geolocation:accuracy"] = coords
            if _is_ipv4(geo.ip):
                config["webrtc:ipv4"] = geo.ip
                prefs["network.dns.disableIPv6"] = True
            else:
                config["webrtc:ipv6"] = geo.ip
        prefs.update({
            "media.peerconnection.ice.proxy_only": True,
            "media.peerconnection.ice.default_address_only": True,
            "media.peerconnection.ice.no_host": True,
            "network.proxy.socks_remote_dns": True,
            "network.proxy.socks5_remote_dns": True,
        })
    else:
        prefs["media.peerconnection.ice.default_address_only"] = True
    if humanize:
        config["humanize"] = True  # the engine moves the cursor along human paths itself
        if profile.get("human_preset") == "careful":
            config["humanize:maxTime"] = 2.5
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("CAMOU_CONFIG", "CAMOU_PREFS"))}
    env.update(_chunked_env("CAMOU_CONFIG", json.dumps(config, ensure_ascii=True)))
    proxy_opt, upstream = _firefox_proxy(proxy)
    kwargs: dict[str, Any] = {
        "executable_path": str(exe), "headless": headless, "env": env, "firefox_user_prefs": prefs,
        "no_viewport": True,
        # Pages see the computer's own colour scheme and motion settings, as in stock Firefox.
        "color_scheme": "no-override", "reduced_motion": "no-override", "forced_colors": "no-override",
        "args": [a for a in profile.get("launch_args") or [] if a.strip()],
    }
    if proxy_opt:
        kwargs["proxy"] = proxy_opt
    return kwargs, upstream


class SocksRelay:
    """A SOCKS5 server on 127.0.0.1 without a login that forwards each connection to the
    upstream SOCKS5 proxy with its login. Names are passed on, so DNS stays on the proxy."""

    def __init__(self, host: str, port: int, user: str, password: str):
        self.upstream = (host, port)
        self.auth = b"\x01" + bytes([len(user.encode())]) + user.encode() + bytes([len(password.encode())]) + password.encode()
        self.server: asyncio.AbstractServer | None = None

    async def start(self) -> int:
        self.server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        return self.server.sockets[0].getsockname()[1]

    def close(self) -> None:
        if self.server:
            self.server.close()

    @staticmethod
    async def _read_addr(reader: asyncio.StreamReader, atyp: int) -> bytes:
        if atyp == 1:
            return await reader.readexactly(4 + 2)
        if atyp == 4:
            return await reader.readexactly(16 + 2)
        if atyp == 3:
            n = await reader.readexactly(1)
            return n + await reader.readexactly(n[0] + 2)
        raise ValueError("bad address type")

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        up_w = None
        try:
            _ver, n = await reader.readexactly(2)
            await reader.readexactly(n)
            writer.write(b"\x05\x00")  # no login on the loopback side
            _ver, cmd, _rsv, atyp = await reader.readexactly(4)
            addr = await self._read_addr(reader, atyp)
            if cmd != 1:  # CONNECT only; no UDP (WebRTC stays off the proxy-less path anyway)
                writer.write(b"\x05\x07\x00\x01" + bytes(6))
                return
            up_r, up_w = await asyncio.wait_for(asyncio.open_connection(*self.upstream), 15)
            up_w.write(b"\x05\x01\x02")
            if (await up_r.readexactly(2))[1] != 2:
                raise ConnectionError("proxy refused username/password login")
            up_w.write(self.auth)
            if (await up_r.readexactly(2))[1] != 0:
                raise ConnectionError("proxy rejected the login")
            up_w.write(b"\x05\x01\x00" + bytes([atyp]) + addr)
            head = await up_r.readexactly(4)
            bound = await self._read_addr(up_r, head[3])
            writer.write(head + bound)
            if head[1] != 0:
                return
            await asyncio.gather(self._pipe(reader, up_w), self._pipe(up_r, writer))
        except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError):
            try:
                writer.write(b"\x05\x01\x00\x01" + bytes(6))  # general failure
            except Exception:
                pass
        finally:
            for w in (writer, up_w):
                if w:
                    try:
                        w.close()
                    except Exception:
                        pass

    @staticmethod
    async def _pipe(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
        try:
            while data := await src.read(65536):
                dst.write(data)
                await dst.drain()
        except (OSError, asyncio.IncompleteReadError):
            pass
        finally:
            try:
                dst.write_eof()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Launch
# ---------------------------------------------------------------------------

async def launch(profile: dict, engines_dir: str, state_dir: Path, *, headless: bool = False, cdp: bool = False,
                 offline: bool = False, progress: Progress | None = None, build: Build | None = None,
                 exe: Path | None = None) -> Any:
    """A persistent Playwright context on the profile's AliasMode engine. `offline`: no proxy and no
    location lookup (cookie access on a stopped profile). `build`/`exe`: a specific installed build
    instead of the active one (the update check). Closing the context also stops Playwright."""
    from playwright.async_api import async_playwright

    engine = profile.get("engine")
    loop = asyncio.get_event_loop()
    active = exe is None
    if active:
        build = active_build(engines_dir, engine)
        exe = await loop.run_in_executor(None, ensure, engines_dir, engine, progress)
    assert build is not None
    proxy = (profile.get("proxy") or "").strip() or None  # offline: the closed local port the runner gives, or none
    geo = Geo() if offline else await loop.run_in_executor(None, resolve_geo, profile, proxy)
    if active and not exe.is_file():
        # The build went while the exit's location was looked up (seconds, through the proxy): an update switched to
        # a new one just then, and the old one, which no browser ran from yet, was deleted (oldbuilds). The new one.
        build = active_build(engines_dir, engine)
        exe = await loop.run_in_executor(None, ensure, engines_dir, engine, progress)
    humanize = bool(profile.get("humanize"))
    relay = None
    if engine == CHROMIUM:
        browser_type, kwargs = "chromium", chromium_options(profile, exe, geo, headless=headless, cdp=cdp)
    else:
        kwargs, upstream = await loop.run_in_executor(
            None, lambda: firefox_options(profile, exe, state_dir, geo, headless=headless, humanize=humanize, version=build.version))
        browser_type = "firefox"
        if upstream:
            relay = SocksRelay(*upstream)
            kwargs["proxy"] = {"server": f"socks5://127.0.0.1:{await relay.start()}"}

    pw = None
    try:
        pw = await async_playwright().start()
        ctx = await getattr(pw, browser_type).launch_persistent_context(profile["user_data_dir"], **kwargs)
    except BaseException:
        # Playwright's driver that didn't start, a launch that failed or a Stop meanwhile: the local relay (it holds
        # a listening port) and the driver go with it.
        if relay:
            relay.close()
        if pw is not None:
            await pw.stop()
        raise

    original_close = ctx.close

    async def close(**kw: Any) -> None:
        try:
            await original_close(**kw)
        finally:
            if relay:
                relay.close()
            await pw.stop()

    ctx.close = close
    if humanize and engine == CHROMIUM:
        # CloakBrowser's human-like input works on any Chromium (it drives input over CDP).
        from cloakbrowser.human import patch_context_async
        from cloakbrowser.human.config import resolve_config
        patch_context_async(ctx, resolve_config(profile.get("human_preset") or "default", None))
    return ctx
