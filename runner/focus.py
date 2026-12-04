"""Keeping a browser Masq opens by itself from taking the keyboard.

macOS brings every app it launches to the front, about a second after it starts. When a flow, a
schedule or the test bench opens a browser, the person is usually doing something else, and their
typing must not land in that window. So the app in front is noted before the launch and handed the
front again if the new browser takes it.
"""
from __future__ import annotations

import re
import subprocess
import sys
import threading


def front_app() -> str | None:
    """The bundle path of the app in front. Only macOS hands the front to a newly launched app, so elsewhere
    there is nothing to note and nothing to give back."""
    if sys.platform != "darwin":
        return None
    try:
        asn = subprocess.run(["lsappinfo", "front"], capture_output=True, text=True, timeout=3).stdout.strip()
        info = subprocess.run(["lsappinfo", "info", "-only", "bundlepath", asn], capture_output=True, text=True, timeout=3).stdout
        found = re.search(r'bundle ?path="([^"]+)"', info, re.I)
        return found.group(1) if found else None
    except Exception:
        return None


def refocus(app: str | None) -> None:
    if app and front_app() != app:
        try:
            subprocess.run(["open", "-a", app], capture_output=True, timeout=5)
        except (OSError, subprocess.SubprocessError):     # a slow or missing `open`: the front stays as it is
            pass


def hand_back(app: str | None, seconds: float = 6.0) -> threading.Event:
    """Watches for a few seconds and gives the front back to `app` whenever something else takes it.
    Set the returned event to stop early."""
    stop = threading.Event()
    if not app:
        return stop

    def watch() -> None:
        for _ in range(int(seconds / 0.15)):
            if stop.is_set():
                return
            refocus(app)
            stop.wait(0.15)

    threading.Thread(target=watch, daemon=True).start()
    return stop
