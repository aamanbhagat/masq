"""Deletes browser builds an update has replaced.

An update installs a new build beside the old one and switches to it. The old one stays on disk (hundreds of
megabytes each, and Chromium apps more) until this removes it: after every update check (at each app start), every
build of each engine except the one that launches now goes, unless a browser on this computer is still running from
it. A build in use is left for the next check. When the running browsers can't be listed, nothing is deleted.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable

import engines


def running_executables() -> list[str] | None:
    """The executable (or, on a Mac, the full command line) of every process on this computer, as lower-case text;
    None when they can't be read."""
    try:
        if sys.platform == "win32":
            return _windows_executables()
        if sys.platform.startswith("linux"):
            out = []
            for pid in os.listdir("/proc"):
                if pid.isdigit():
                    try:
                        out.append(os.readlink(f"/proc/{pid}/exe").lower())
                    except OSError:  # gone, or another user's
                        continue
            return out
        # macOS: argv[0] of a Chromium helper is its full path inside the app, so the command line names the build.
        r = subprocess.run(["ps", "-axww", "-o", "command="], capture_output=True, text=True, timeout=20)
        return [line.lower() for line in r.stdout.splitlines()] if r.returncode == 0 else None
    except Exception:
        return None


def _windows_executables() -> list[str] | None:
    import ctypes
    from ctypes import wintypes

    psapi, kernel32 = ctypes.WinDLL("psapi"), ctypes.WinDLL("kernel32")
    pids = (wintypes.DWORD * 8192)()
    got = wintypes.DWORD()
    if not psapi.EnumProcesses(ctypes.byref(pids), ctypes.sizeof(pids), ctypes.byref(got)):
        return None
    out = []
    for pid in pids[: got.value // ctypes.sizeof(wintypes.DWORD)]:
        h = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            continue
        try:
            buf, size = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
            if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                out.append(buf.value.lower())
        finally:
            kernel32.CloseHandle(h)
    return out


def _in_use(folder: Path, running: list[str]) -> bool:
    for form in {str(folder), str(folder.resolve())}:
        needle = form.lower().rstrip("/\\") + os.sep
        if any(needle in p for p in running):
            return True
    return False


def _remove(folder: Path, running: list[str], removed: list[str], kept: list[str], freed: list[int]) -> None:
    if _in_use(folder, running):
        kept.append(folder.name)
        return
    size = engines.folder_size(folder)
    shutil.rmtree(folder, ignore_errors=True)
    if not folder.exists():
        removed.append(folder.name)
        freed.append(size)


def _version(text: str) -> tuple[int, ...]:
    return tuple(int(n) for n in re.findall(r"\d+", text))


def aliasmode_old(engines_dir: Path) -> list[Path]:
    """AliasMode builds of each engine other than the one active.json (or the built-in pin) launches."""
    if not engines_dir.is_dir():
        return []
    out = []
    for engine in engines.BUILDS:
        active = engines.active_build(engines_dir, engine).dir
        out += [p for p in engines_dir.iterdir()
                if p.is_dir() and p.name.startswith(f"{engine}-") and p.name != active]
    return out


CLOAK_BUILD = re.compile(r"chromium-(\d+(?:\.\d+)+)(-pro)?")


def cloak_old(settings: dict) -> list[Path]:
    """CloakBrowser builds in its cache older than the one it launches. Never a newer one: CloakBrowser's cache can
    be shared with other programs on this computer, and a newer build there is not one Masq replaced."""
    try:
        from cloakbrowser.download import binary_info
    except ImportError:
        return []
    info = binary_info(release_channel=settings.get("release_channel") or None)
    if not info.get("installed") or not info.get("cache_dir"):
        return []
    current = Path(info["cache_dir"])
    now = _version(str(info.get("version") or ""))
    if not now or not current.parent.is_dir():
        return []
    out = []
    for p in current.parent.iterdir():
        m = CLOAK_BUILD.fullmatch(p.name)
        if m and p.is_dir() and p != current and _version(m.group(1)) < now:
            out.append(p)
    return out


INSTALL_LOCK = ".install-lock"   # the Clearcote SDK's, in the folder of a build it is downloading
CLEARCOTE_BUILD = re.compile(r"([a-z]+)-(\d+(?:\.\d+)+)(?:-r(\d+))?")


def clearcote_old(engines_dir: Path) -> list[Path]:
    """Clearcote builds other than the newest whole one: a launch asks for the newest build its key allows and
    downloads it first if it's missing, so an older one is only a stand-in Clearcote may fall back on."""
    cache = engines_dir / "clearcote"
    if not cache.is_dir():
        return []
    builds = []
    for p in cache.iterdir():
        m = CLEARCOTE_BUILD.fullmatch(p.name)
        if m and p.is_dir():
            builds.append(((_version(m.group(2)), int(m.group(3) or 0)), p, (p / ".verified").is_file()))
    whole = [b for b in builds if b[2]]
    if not whole:
        return []
    newest = max(whole, key=lambda b: b[0])
    # Never one newer than the newest whole build: that can be a download still going on. Nor one Clearcote is
    # installing right now (its SDK holds <build>/.install-lock meanwhile: another key may want an older build).
    return [p for key, p, _ in builds if p != newest[1] and key < newest[0] and not (p / INSTALL_LOCK).exists()]


def prune(engines_dir: str, settings: dict, running: Callable[[], list[str] | None] = running_executables) -> dict:
    """Removes every replaced build no browser is running from. Answers what went, what was kept because it was in
    use, and the bytes freed."""
    removed: list[str] = []
    kept: list[str] = []
    freed: list[int] = []
    errors: list[str] = []
    root = Path(engines_dir) if engines_dir else None
    finders: list[Callable[[], list[Path]]] = [lambda: cloak_old(settings)]
    if root is not None:
        finders += [lambda: aliasmode_old(root), lambda: clearcote_old(root)]
    old: list[Path] = []
    for find in finders:
        try:
            old += find()
        except Exception as e:  # one engine's odd folder must not stop the others' cleanup
            errors.append(str(e))
    if old:
        procs = running()
        if procs is None:
            return {"removed": [], "kept": [p.name for p in old], "freed": 0, "message": "Couldn't list running browsers"}
        for p in old:
            _remove(p, procs, removed, kept, freed)
    if root is not None and root.is_dir():
        # Download locks of builds that are gone (empty files named .<build>.lock). Never the active build's: its
        # first download may be going on right now, and a new lock file beside a held one would let a second start.
        active = {engines.active_build(root, e).dir for e in engines.BUILDS}
        for lock in root.glob(".*.lock"):
            name = lock.name[1:-len(".lock")]
            if (any(name.startswith(f"{e}-") for e in engines.BUILDS) and name not in active
                    and not (root / name).exists()):
                lock.unlink(missing_ok=True)
    out: dict = {"removed": removed, "kept": kept, "freed": sum(freed)}
    if errors:
        out["message"] = "; ".join(errors)
    return out
