"""Arrange Windows: moves this profile's browser window to the place the app chose for it on the screen.

Everything goes through the browser's own window calls (CDP's Browser domain), never through the page, so a site
sees only what it would see when a person drags or resizes a window. A window never grows past what the profile's
claimed screen could hold: a page wider or taller than its screen gives the profile away.
"""
from __future__ import annotations

import asyncio
from typing import Any

import engines

# A window leaving full screen (an animation on macOS) refuses new bounds for a moment.
SET_TRIES = 4
SET_WAIT_S = 0.4


def limit_for(profile: dict, engine: str, opened_at: tuple[int, int] | None) -> tuple[int, int] | None:
    """The largest window this profile may have. Clearcote picks its screen from the seed and opens the window at
    that screen's free size, so the size it opened at is its limit; the other Chromium engines claim the profile's
    screen size."""
    if engine == "clearcote":
        return opened_at
    sw, sh = int(profile.get("screen_w") or 0), int(profile.get("screen_h") or 0)
    return engines.window_limit(sw, sh) if sw and sh else None


def fit(bounds: dict, limit: tuple[int, int] | None) -> dict:
    """`bounds` as whole numbers, no larger than `limit` (the window keeps its place, so it may fall short of its tile)."""
    out = {k: int(round(float(bounds[k]))) for k in ("left", "top", "width", "height")}
    if limit:
        out["width"], out["height"] = min(out["width"], limit[0]), min(out["height"], limit[1])
    return out


async def _window(ctx: Any) -> tuple[Any, int, dict]:
    page = next((p for p in ctx.pages if not p.is_closed()), None)
    if page is None:
        raise RuntimeError("This browser has no window open.")
    cdp = await ctx.new_cdp_session(page)
    try:
        win = await cdp.send("Browser.getWindowForTarget")
    except BaseException:
        await _detach(cdp)
        raise
    return cdp, int(win["windowId"]), dict(win.get("bounds") or {})


async def _detach(cdp: Any) -> None:
    try:
        await cdp.detach()
    except Exception:
        pass


async def size_now(ctx: Any) -> tuple[int, int] | None:
    """The window's size, or None when it can't be read."""
    try:
        cdp, _, b = await _window(ctx)
    except Exception:
        return None
    await _detach(cdp)
    try:
        return int(b["width"]), int(b["height"])
    except (KeyError, TypeError, ValueError):
        return None


async def place(ctx: Any, bounds: dict, limit: tuple[int, int] | None) -> dict:
    """Moves the window (made normal first: a minimized, maximized or full-screen window takes no bounds) and
    answers where it ended up."""
    want = fit(bounds, limit)
    cdp, wid, now = await _window(ctx)
    try:
        if now.get("windowState", "normal") != "normal":
            await cdp.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "normal"}})
        for i in range(SET_TRIES):
            try:
                await cdp.send("Browser.setWindowBounds", {"windowId": wid, "bounds": want})
                break
            except Exception:
                if i + 1 == SET_TRIES:
                    raise
                await asyncio.sleep(SET_WAIT_S)
        got = (await cdp.send("Browser.getWindowForTarget")).get("bounds") or {}
        return {k: got.get(k) for k in ("left", "top", "width", "height")}
    finally:
        await _detach(cdp)
