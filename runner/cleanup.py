"""Clean up: the browsers Masq downloaded, as a whole, for taking away one no profile uses.

`installed` answers each browser on this computer with the room its builds take. `remove` deletes every build of one,
leaving out any a running browser still uses (the next Clean up gets those). Only the builds go: CloakBrowser's
location database (its proxy test uses it), its key file, and both SDKs stay. The core decides which browsers no
profile uses, and remembers the ones taken away so the next start doesn't download them again.
"""
from __future__ import annotations

from pathlib import Path
from typing import Callable

import engines
import oldbuilds

CLOAK = "cloak"
CLEARCOTE = "clearcote"


def aliasmode_builds(root: Path, engine: str) -> list[Path]:
    """Every downloaded build of an AliasMode engine (not one being unpacked: those start with a dot)."""
    if not root.is_dir():
        return []
    return [p for p in root.iterdir() if p.is_dir() and p.name.startswith(f"{engine}-")]


def cloak_builds(settings: dict) -> list[Path]:
    """CloakBrowser's builds up to the one it launches. Never a newer one: its cache can be another program's too."""
    try:
        from cloakbrowser.download import binary_info
    except ImportError:
        return []
    info = binary_info(release_channel=settings.get("release_channel") or None)
    if not info.get("installed") or not info.get("cache_dir"):
        return []
    current = Path(info["cache_dir"])
    now = oldbuilds._version(str(info.get("version") or ""))
    if not now or not current.parent.is_dir():
        return []
    out = []
    for p in current.parent.iterdir():
        m = oldbuilds.CLOAK_BUILD.fullmatch(p.name)
        if m and p.is_dir() and (p == current or oldbuilds._version(m.group(1)) <= now):
            out.append(p)
    return out


def clearcote_builds(root: Path) -> list[Path]:
    """Clearcote's builds, but not one its SDK is downloading right now (another key may want it)."""
    cache = root / "clearcote"
    if not cache.is_dir():
        return []
    return [p for p in cache.iterdir()
            if p.is_dir() and oldbuilds.CLEARCOTE_BUILD.fullmatch(p.name) and not (p / oldbuilds.INSTALL_LOCK).exists()]


def _builds(engines_dir: str, settings: dict, engine: str) -> list[Path]:
    root = Path(engines_dir) if engines_dir else None
    if engine == CLOAK:
        return cloak_builds(settings)
    if root is None:
        return []
    if engine == CLEARCOTE:
        return clearcote_builds(root)
    if engine in engines.BUILDS:
        return aliasmode_builds(root, engine)
    raise ValueError(f"Unknown browser: {engine}")


def installed(engines_dir: str, settings: dict) -> dict:
    """Each browser that has a build here, with the bytes its builds take. A browser that couldn't be looked at is
    left out (it isn't offered for deleting)."""
    out = {}
    for engine in (*engines.BUILDS, CLOAK, CLEARCOTE):
        try:
            builds = _builds(engines_dir, settings, engine)
        except Exception:
            continue
        if engine in engines.BUILDS and not engines._executable(engines_dir, engines.active_build(engines_dir, engine)).is_file():
            continue  # not downloaded (yet): a first download may be going on in its folder right now
        if builds:
            out[engine] = sum(engines.folder_size(b) for b in builds)
    return out


def remove(engines_dir: str, settings: dict, engine: str,
           running: Callable[[], list[str] | None] = oldbuilds.running_executables) -> dict:
    """Deletes every build of `engine` no browser is running from. Answers what went, what stayed, and the bytes freed."""
    builds = _builds(engines_dir, settings, engine)
    removed: list[str] = []
    kept: list[str] = []
    freed: list[int] = []
    if builds:
        procs = running()
        if procs is None:
            raise RuntimeError("Masq couldn't see which browsers are running, so it deleted nothing.")
        for b in builds:
            oldbuilds._remove(b, procs, removed, kept, freed)
    return {"removed": removed, "kept": kept, "freed": sum(freed)}
