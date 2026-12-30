"""What each flow action does in the browser.

Every click, key and scroll goes through `hands` (human-like raw input); elements are found and read
through `dom` (never the page's own script world). flow.py runs the steps and calls the handlers here.
"""
from __future__ import annotations

import asyncio
import math
import csv
import io
import json
import locale
import os
import random
import re
import sys
import time
import weakref
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Awaitable, Callable

import dom as domlib
import hands as handslib
import picture
from dom import RAW, Covered, describe
from flow import MAX_ITEMS, ExprError, FlowError, Handler, Run, Stopped, first_line, lines_of, to_number, to_text, truthy

PACE = {"careful": 1.5, "normal": 1.0, "quick": 0.6, "distracted": 1.25}
# What a page shows, as far as reading it goes: its text, capped (a long page isn't read through before acting on it).
PAGE_TEXT_JS = "() => Math.min(3000, ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').length)"


def look_pause(chars: int, think: float, rng: random.Random) -> float:
    """Seconds a person looks at a page that has just loaded before using it: 0.8-4 s, longer the more text it
    shows. The flow's pace scales it."""
    base = 0.8 + 3.0 * min(1.0, max(0, chars) / 3000) ** 0.7
    return min(4.5, max(0.6, base * math.exp(rng.gauss(0, 0.3)) * think))


MAX_ELEMENTS = 5000   # elements one For each element loop goes through
FIELDS = "input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=''], [contenteditable=true]"


# Looking for a picture that isn't in view (`Seek`). A picture says how with `seek`: "scroll" (the default) wheels the
# page a screen at a time and looks after each, "view" looks only at what the window shows.
SEEK_GRACE = 1.0       # seconds of looking where it is first: a page still drawing may put the picture there
SEEK_SCREENS = 40      # screens down in one search at most: a feed that keeps loading isn't searched for ever
SEEK_REST = (1.5, 2.5)  # seconds between one search through the page and the next (it may change meanwhile)


def seeks(spec: Any) -> bool:
    """Whether a picture may be looked for beyond what the window shows."""
    return isinstance(spec, dict) and (spec.get("seek") or "scroll") != "view"


class Seek:
    """One search through a page for a picture, a screen at a time, as a person scrolls to look for something: down to
    the bottom, then back up to where it started and on to the top, looking after each scroll has settled; then a rest
    and the same again, until the step's time limit. The wheel is the hands' own (flicks paced by the screen's frames).
    `within`: the scrolling area the step names; the pointer goes over it first, as the wheel scrolls what it is over.

    Only the time spent looking and waiting for a scroll to settle counts against the step's time limit, as with any
    wait (Run.waiting_for); the scrolling itself is the step's work."""

    def __init__(self, w: "World", run: Run, specs: list[dict], within: Any = None):
        self.w, self.run, self.within = w, run, within
        # A screen's scroll leaves the tallest picture's height in view twice, so one cut by the window's edge is
        # seen whole on the next screen.
        self.tallest = max((float(s.get("h") or 0) for s in specs), default=0.0)
        self.start: float | None = None
        self.way = "down"
        self.screens = 0
        self.still = 0
        self.rest_until = 0.0
        self.placed = False
        self.area_h: float | None = None     # the scrolling area's height, when it is a panel and not the page

    async def _place(self, hands: handslib.Hands, d: domlib.Dom, view: dict) -> None:
        if self.within not in (None, "", {}) and domlib.normalize(self.within).get("by"):
            waiting = self.run.waiting_for
            _loc, box, (x, y) = await self.w.reach(self.run, self.within, image_ok=False)
            await hands.move_to(x, y, min(box["width"], box["height"]))
            self.run.waiting_for = waiting
            self.area_h = box["height"]
            return
        await over_page(self.w, hands, view)
        await self._off_panels(hands, d, view)

    async def _off_panels(self, hands: handslib.Hands, d: domlib.Dom, view: dict) -> None:
        """The page is what is searched: a panel with its own scroll bar under the pointer (one that scrolled under
        it, too) would take the wheel instead, so the pointer moves to a place over the page itself. A page that
        doesn't scroll at all is a frame round a panel that does (a web app): that panel is what is scrolled."""
        x, y = hands.pos or (view["w"] / 2, view["h"] / 2)
        inner, page_scrolls = await d.call(OVER_PANEL_JS, [x, y])
        if not inner or not page_scrolls:
            return
        for _ in range(8):
            x, y = view["w"] * self.w.rng.uniform(0.2, 0.8), view["h"] * self.w.rng.uniform(0.25, 0.75)
            if not (await d.call(OVER_PANEL_JS, [x, y]))[0]:
                await hands.move_to(x, y, 300)
                return

    async def _at(self, hands: handslib.Hands, d: domlib.Dom) -> tuple[float, float, float]:
        """How far the area searched has scrolled: a panel on its own (when it ends, the wheel would go on to scroll
        the page under it, which moves the panel away), or the page."""
        if self.area_h is None:
            return await scrolled(hands, d)
        up, down, full = await d.call(SCROLLED_INNER_JS, list(hands.pos or (200.0, 200.0)))
        return float(up), float(down), float(full)

    async def move(self) -> bool:
        """Scrolls on to the next screen to look at and waits for it to settle. False when there is nothing to scroll
        now: resting between two searches. A search that can't move the page (it has no more of it) ends at once."""
        if time.monotonic() < self.rest_until:
            return False
        run, w = self.run, self.w
        _page, hands, d = await w.tools()
        view = await w.pointer(hands, d)
        if not self.placed:
            await self._place(hands, d, view)
            self.placed = True
        elif self.area_h is None:
            await self._off_panels(hands, d, view)
        at = await self._at(hands, d)
        if self.start is None:
            self.start, self.way, self.screens, self.still = at[0], "down", 0, 0
        h = self.area_h or view["h"]
        screen = max(40.0, min(h * w.rng.uniform(0.7, 0.88), h - self.tallest - 24))
        if self.way == "down" and (at[1] < 1 or self.screens >= SEEK_SCREENS or self.still >= 2):
            self.way, self.still = "up", 0
        if self.way == "up" and (at[0] <= 0 or self.still >= 2):
            # Seen from top to bottom: a rest, then the same again from here (the page may have changed).
            self.start, self.rest_until = None, time.monotonic() + w.rng.uniform(*SEEK_REST)
            return False
        if self.way == "down":
            distance = min(at[1] + 40, screen)
            self.screens += 1
        elif at[0] - self.start > h * 0.5:
            distance = -min(at[0] - self.start, h * 2.5)             # back over what was seen, quickly, to where it began
        else:
            distance = -min(at[0] + 40, screen)
        waiting = run.waiting_for
        run.waiting_for = None                                       # scrolling is the step's work, not waiting
        try:
            await hands.wheel(distance)
        finally:
            run.waiting_for = waiting
        # The page glides on a little after the last wheel step: wait until it stands still.
        await run.sleep(w.rng.uniform(0.12, 0.2))
        last = await self._at(hands, d)
        for _ in range(10):
            await run.sleep(0.08)
            now = await self._at(hands, d)
            if abs(now[0] - last[0]) < 1:
                break
            last = now
        self.still = self.still + 1 if abs(last[0] - at[0]) < 2 else 0
        return True


class World:
    """The browser side of one run: the tabs, the hands and eyes for each, and what the run collects."""

    def __init__(self, ctx: Any, profile: dict, state_dir: Path | str | None, *, engine: str, store: dict | None = None,
                 globals_: dict | None = None, downloads: Path | str | None = None, page: Any = None, pace: str = "normal",
                 persona: handslib.Persona | None = None, phone: Any = None):
        self.ctx, self.profile, self.engine = ctx, profile, engine
        self.state_dir = state_dir
        # A run on a phone (phone.Phone): its phone steps go to Mobilerun. `ctx` is the phone's Chrome, or None when
        # the flow has no browser steps (or the phone is an iPhone, which has none to reach).
        self.phone = phone
        self.persona = persona or handslib.load_persona(state_dir, int(profile.get("fingerprint_seed") or 0))
        self.rng = random.Random()
        self.kits: dict[Any, tuple[handslib.Hands, domlib.Dom]] = {}
        self._page = page
        self.run_stopping: Callable[[], bool] = lambda: False    # the run's Stop: long typing ends early
        self.leaves_bot_checks = False               # warm-up: no one is there to deal with a bot check, so the site is left
        self.store, self.store_changed = dict(store or {}), False
        self.globals = dict(globals_ or {})
        self.downloads = Path(downloads) if downloads else Path.home() / "Downloads"
        self.pace = PACE.get(pace, 1.0)
        self.persona = handslib.paced(self.persona, pace)
        # A page that has just loaded is looked at before the first press, typing or scroll on it (flow setting "Look at
        # each new page", on unless turned off). Warm-up reads pages its own way and turns it off.
        self.look_first = True
        self.loaded: dict[Any, float] = {}
        self.dialog = {"action": "dismiss", "text": ""}
        self.opened: deque = deque(maxlen=50)        # (time, page) for tabs the flow caused
        self.responses: deque = deque(maxlen=300)    # (time, response)
        self.saved: deque = deque(maxlen=50)         # (time, download)
        self.used: weakref.WeakSet = weakref.WeakSet()   # tabs, downloads, responses a step already took (an id() could be reused)
        self.watched: set[Any] = set()
        self.owned: list[Any] = []                   # tabs this run opened
        self.listeners: list[tuple[Any, str, Any]] = []
        self.ai: dict | None = None                  # the Claude key and model for Ask AI steps (ai_step.py)
        self.captcha: dict | None = None             # the captcha service from Settings → Captcha (captcha.py)
        self.paid = 0                                # service solves this run has asked for (capped by captcha.max_paid)
        self.signup: dict | None = None              # the sign-up engine's part of the run message (signup.py)
        self.out: Any = None
        self.run_id: str | None = None
        self.state_dir = state_dir
        # Set by the runner for a flow in a profile's own browser (identity.py): `ask(what, payload)` asks Masq's core
        # and returns its answer; `reopen(profile)` closes the browser and opens it again with that profile.
        self.ask: Callable[[str, dict], Awaitable[dict]] | None = None
        self.reopener: Callable[..., Awaitable[Any]] | None = None
        self.closer: Callable[..., Awaitable[dict | None]] | None = None

    @property
    def page(self) -> Any:
        if self.ctx is None:
            raise FlowError("failed", "This step needs a browser, and this run has none: on an iPhone, use phone steps (Tap, Type, Wait for text) instead."
                            if self.phone is not None and self.phone.ios else "This step needs a browser, and this run has none.")
        return self._page

    @page.setter
    def page(self, value: Any) -> None:
        self._page = value

    # ---- tabs ----
    async def start(self) -> None:
        if self.ctx is None:            # a phone run without browser steps
            return
        if self.page is None or self.page.is_closed():
            live = [p for p in self.ctx.pages if not p.is_closed()]
            self.page = live[-1] if live else await self.ctx.new_page()
        for p in self.ctx.pages:
            self.watch(p)
        self.ctx.on("page", self._on_page)

    def stop(self) -> None:
        """The run is over: stop listening, so a later run in this browser handles its own dialogs and downloads, and
        let go of each tab's CDP session (with it goes the script it put in every new document)."""
        for source, event, fn in [*([(self.ctx, "page", self._on_page)] if self.ctx is not None else []), *self.listeners]:
            try:
                source.remove_listener(event, fn)
            except Exception:
                pass
        self.listeners.clear()
        for _hands, d in self.kits.values():
            if d.cdp is not None:
                asyncio.ensure_future(_quietly(d.cdp.detach()))
        self.kits.clear()

    async def reopen(self, profile: dict, before_open: Callable[[], Awaitable[dict | None]] | None = None, *, save_tabs: bool = True) -> None:
        """The browser is closed and opened again with `profile` (a new seed or proxy): the run carries on in the new
        one, in its first tab, with new hands when the seed changed (the motor persona comes from it)."""
        if self.reopener is None:
            raise FlowError("failed", "This browser can't be opened again from a flow.")
        self.stop()
        chosen = profile
        wrapped = before_open
        if before_open is not None:
            async def wrapped() -> dict | None:
                nonlocal chosen
                got = await before_open()
                if isinstance(got, dict) and isinstance(got.get("profile"), dict):
                    chosen = got["profile"]
                return got
        try:
            ctx = await self.reopener(profile, before_open=wrapped, save_tabs=save_tabs)
        except BaseException:
            # A proxy that doesn't answer is found before the old browser closes: the run goes on listening to it.
            if any(not x.is_closed() for x in self.ctx.pages):
                self.watched = set()
                await self.start()
            raise
        self.ctx, self.profile, self._page = ctx, chosen, None
        self.watched, self.owned = set(), []
        self.opened.clear()
        self.responses.clear()
        self.saved.clear()
        self.persona = handslib.load_persona(self.state_dir, int(chosen.get("fingerprint_seed") or 0))
        await self.start()

    async def close_and_clear(self, clear_fn: Callable[[], Awaitable[dict | None]], *, save_tabs: bool = False) -> dict | None:
        """Closes the browser and calls `clear_fn` while its files are unlocked."""
        if self.closer is None:
            raise FlowError("failed", "This browser can't be closed and cleared from a flow.")
        self.stop()
        return await self.closer(clear_fn, save_tabs=save_tabs)

    def _on_page(self, page: Any) -> None:
        self.opened.append((time.monotonic(), page))
        self.watch(page)

    def watch(self, page: Any) -> None:
        if page in self.watched:
            return
        self.watched.add(page)
        for event, fn in (("dialog", lambda d: asyncio.ensure_future(self._dialog(d))),
                          ("response", lambda r: self.responses.append((time.monotonic(), r))),
                          ("download", lambda d: self.saved.append((time.monotonic(), d))),
                          ("load", lambda _p=None, page=page: self.loaded.__setitem__(page, time.monotonic()))):
            page.on(event, fn)
            self.listeners.append((page, event, fn))

    async def _dialog(self, dialog: Any) -> None:
        try:
            if dialog.type == "beforeunload":   # "Leave site?": the flow is leaving, and a No would cancel its own Go to
                await dialog.accept()
            elif self.dialog["action"] == "accept":
                await dialog.accept(self.dialog.get("text") or "")
            else:
                await dialog.dismiss()
        except Exception:
            pass

    async def tools(self) -> tuple[Any, handslib.Hands, domlib.Dom]:
        page = self.page
        if page.is_closed():
            raise FlowError("failed", "The tab this flow was on has closed (the page closed it, or you did). Add a Switch tab step before this one.")
        if page not in self.kits:
            d = domlib.Dom(self.ctx, page, self.engine)
            await d.start()
            self.kits[page] = (handslib.Hands(page, self.persona, engine=self.engine, rng=self.rng, cdp=d.cdp, probe=d.probe), d)
            self.kits[page][0].halted = lambda: self.run_stopping()
        hands, d = self.kits[page]
        return page, hands, d

    async def pointer(self, hands: handslib.Hands, d: domlib.Dom) -> dict:
        """Before a pointer action: the window's size, and the pointer starts from where it really is."""
        view = await d.view()
        hands.dpr = view["dpr"]
        real = await d.pointer()
        if real:
            hands.pos = real                     # the person may have moved the mouse over the window meanwhile
        elif hands.pos is None:
            await hands.enter((view["w"], view["h"]))
        await self.look(d)
        return view

    async def look(self, d: domlib.Dom) -> None:
        """Before the first action on a page that has just loaded: a look at it. The time since it loaded (the flow
        waited for it, found the element) counts as looking."""
        at = self.loaded.pop(self.page, None)
        if at is None or not self.look_first:
            return
        try:
            chars = int(await d.call(PAGE_TEXT_JS, timeout=3.0) or 0)
        except Exception:
            chars = 600
        end = at + look_pause(chars, self.persona.think, self.rng) * self.pace
        while time.monotonic() < end and not self.run_stopping():
            await asyncio.sleep(min(0.2, end - time.monotonic()))

    async def breathe(self, hands: handslib.Hands, ms: float = 380.0) -> None:
        await hands.pause(ms * self.pace, 0.4, 60.0, 4000.0)

    # ---- elements ----
    async def find(self, run: Run, target: Any, *, hidden_ok: bool = False, image_ok: bool = False, seek: bool = True) -> Any:
        """Waits for the element (the step's time limit ends the wait) and returns its locator. With `image_ok` (a
        step that only points and presses), a picture among its ways may stand in: then a `picture.Hit` comes back.
        A picture not in view is scrolled to (`Seek`) unless it says not to, or `seek` is False (the place to drop a
        drag onto: scrolling would move the place the drag starts from)."""
        if isinstance(target, dict) and "__loc" in target:       # an element the caller already holds (warm-up's result links)
            return target["__loc"]
        t = domlib.normalize(target)
        what = describe(t)
        pictures = domlib.pictures(t)
        elements = len(pictures) < len(t.get("by") or [])
        if pictures and not elements and not image_ok:
            raise FlowError("value", "This step needs the element itself (it reads, selects or changes it), which a picture can't stand in for. "
                                     "Add another way of finding it, or use a Mouse step.")
        searching = Seek(self, run, pictures, t.get("within")) if image_ok and seek and any(seeks(p) for p in pictures) else None
        began = time.monotonic()
        next_look = 0.0
        while True:
            # (Set each time round: finding the scrolling area a search scrolls says what it waits for, then nothing.)
            run.waiting_for, run.waiting_missing = f"{what} to appear", True
            loc, info = None, {}
            if elements:
                try:
                    loc, info = await domlib.resolve(self.page, target)
                except ValueError as e:
                    raise FlowError("value", str(e))
            if image_ok and pictures and time.monotonic() >= next_look and (loc is None or (info.get("hidden") and not hidden_ok)):
                for spec in pictures:
                    hit = await self.picture(run, spec)
                    if hit:
                        if elements:
                            run.emit("log", level="warn", warn_kind="backup_selector", message=f"Found {what} by its picture: the other ways of finding it found nothing. The page may have changed.")
                        run.waiting_for = None
                        return hit
                next_look = time.monotonic() + 0.4
                if searching and time.monotonic() - began >= SEEK_GRACE and await searching.move():
                    next_look = 0.0                      # a new screen: look at it at once
                    continue
            if loc is not None and (hidden_ok or not info.get("hidden")):
                if info.get("fallback"):
                    run.emit("log", level="warn", warn_kind="backup_selector", message=f"Found {what} by a fallback way of finding it (number {info['used'] + 1}). The page may have changed.")
                if info.get("matches", 1) > 1 and domlib.normalize(target).get("nth") is None:
                    run.emit("log", level="info", message=f"{info['matches']} elements match {what}; using the first.")
                run.waiting_for = None
                return loc
            await run.sleep(0.12)

    async def picture(self, run: Run, spec: dict) -> picture.Hit | None:
        """Looks for a picture in what the window shows now: the match the step chose (from 1), or None."""
        try:
            picture.template(spec)
        except ValueError as e:
            raise FlowError("value", str(e))
        page, _hands, d = await self.tools()
        view = await d.view()
        try:
            shot = await picture.capture(page, d.cdp)
        except Exception as e:
            raise FlowError("failed", f"Couldn't see the window to look for the picture: {first_line(e)}")
        hits = await asyncio.to_thread(picture.look, shot, view["w"], view["h"], spec)
        n = max(1, int(to_number(spec.get("nth") or 1)))
        if len(hits) < n:
            return None
        if len(hits) > 1 and not spec.get("nth"):
            run.emit("log", level="info", message=f"{len(hits)} places look like the picture; using the first (top left). Choose another in the step's picture.")
        return picture.Hit(hits[n - 1], len(hits), n, spec)

    async def shows(self, run: Run, target: Any) -> tuple[bool, bool]:
        """(exists, visible) for a condition or a wait: the element, or failing that its picture on screen."""
        loc, info = (None, {})
        t = domlib.normalize(target)
        pictures = domlib.pictures(t)
        if len(pictures) < len(t.get("by") or []):
            loc, info = await domlib.resolve(self.page, t)
        if loc is not None and not info.get("hidden"):
            return True, True
        for spec in pictures:
            if await self.picture(run, spec):
                return True, True
        return loc is not None, False

    async def steady(self, loc: Any) -> dict | None:
        """The element's box once it has stopped moving (animations, late layout)."""
        last = await RAW["bounding_box"](loc)
        for _ in range(12):
            await asyncio.sleep(0.06)
            now = await RAW["bounding_box"](loc)
            if now and last and all(abs(now[k] - last[k]) < 0.6 for k in ("x", "y", "width", "height")):
                return now
            last = now
        return last

    async def is_field(self, loc: Any) -> bool:
        try:
            return bool(await RAW["count"](loc.and_(self.page.locator(FIELDS))))
        except Exception:
            return False

    async def reach(self, run: Run, target: Any, kind: str | None = None, *, image_ok: bool = True) -> tuple[Any, dict, tuple[float, float]]:
        """Finds the element, scrolls it into view by wheel, and picks a clear point on it to press. Found by its
        picture, it is already in view and on top (it was seen there): the locator is None."""
        what = describe(domlib.normalize(target))
        nudges = 0
        while True:
            loc = await self.find(run, target, image_ok=image_ok)
            page, hands, d = await self.tools()
            if isinstance(loc, picture.Hit):
                await self.pointer(hands, d)
                return None, loc.box, picture.point(loc, self.rng, hands.pos, kind or "button")
            view = await self.pointer(hands, d)
            box = await self.steady(loc)
            if not box or box["width"] < 1 or box["height"] < 1:
                run.waiting_for, run.waiting_missing = f"{what} to be visible", True
                await run.sleep(0.15)
                continue
            if not (box["y"] >= 0 and box["y"] + min(box["height"], view["h"] * 0.6) <= view["h"]) or not (0 <= box["x"] + box["width"] / 2 <= view["w"]):
                if hands.pos is None or not (0 < hands.pos[1] < view["h"]):
                    await hands.move_to(view["w"] * self.rng.uniform(0.35, 0.65), view["h"] * self.rng.uniform(0.35, 0.65), 300)
                box = await hands.bring_into_view(lambda: RAW["bounding_box"](loc), view["h"])
                if not box:
                    continue
                if box["y"] + box["height"] <= 0 or box["y"] >= view["h"] or box["x"] + box["width"] <= 0 or box["x"] >= view["w"]:
                    await RAW["scroll_into_view_if_needed"](loc)   # inside a scrolling panel the wheel didn't reach
                    run.emit("log", level="warn", message=f"Scrolled {what} into view without the wheel (it sits in its own scrolling area).")
                    box = await self.steady(loc)
                    if not box:
                        continue
            shown = {"x": max(box["x"], 0), "y": max(box["y"], 0), "width": 0.0, "height": 0.0}
            shown["width"] = min(box["x"] + box["width"], view["w"]) - shown["x"]
            shown["height"] = min(box["y"] + box["height"], view["h"]) - shown["y"]
            use = kind or ("field" if await self.is_field(loc) else "button")
            x, y = handslib.aim(self.rng, shown, hands.pos, use)
            try:
                await d.check_hit(loc, x, y)
                run.waiting_for = None
                return loc, shown, (x, y)
            except Covered as c:
                run.waiting_for, run.waiting_missing = f"{what} to be clear (it is covered by {c.what})", False
                nudges += 1
                if nudges % 4 == 2 and view["height"] > view["h"]:          # under a sticky bar: shift the page a little
                    await hands.wheel(-140.0 if y < view["h"] / 2 else 140.0)
                await run.sleep(0.3)

    async def press_at(self, run: Run, target: Any, *, button: str = "left", count: int = 1, modifiers: list[str] | None = None,
                       kind: str | None = None, at: tuple[float, float] | None = None) -> Any:
        """Presses the element `target`, or the place `at` in the window (see `spot`) when given."""
        if at is None:
            loc, box, (x, y) = await self.reach(run, target, kind)
            width = min(box["width"], box["height"]) if kind != "field" else box["height"]
        else:
            loc, (x, y), width = None, at, 24.0
        _page, hands, _d = await self.tools()
        # ⌘ held on a Mac is Ctrl elsewhere (open in a new tab, add to a selection), as in shortcuts.
        mods = [m if m != "Meta" or handslib.ON_MAC else "Control" for m in (modifiers or []) if m in handslib.MOD_BITS]
        for m in mods:
            await hands._key("down", m)
            await asyncio.sleep(self.rng.uniform(0.05, 0.14))
        try:
            await hands.click_at(x, y, width, button=button, count=count)
        finally:
            for m in reversed(mods):
                await asyncio.sleep(self.rng.uniform(0.03, 0.1))
                await hands._key("up", m)
            await hands.flush()
        return loc

    async def spot(self, run: Run, p: dict) -> tuple[float, float]:
        """A step's place in the window: `x`, `y` in CSS pixels of the page area, checked to be inside it."""
        _page, hands, d = await self.tools()
        view = await self.pointer(hands, d)
        try:
            x, y = to_number(p.get("x")), to_number(p.get("y"))
        except ExprError:
            raise FlowError("value", "The place needs a number of pixels from the left and from the top.")
        if not (0 <= x < view["w"] and 0 <= y < view["h"]):
            raise FlowError("value", f"The place {x:g}, {y:g} is outside the window, which is {view['w']:g} × {view['h']:g} pixels.")
        return float(x), float(y)

    async def landed(self, run: Run, wait: str = "load") -> None:
        """After something that changes the page: let it load, and stop for the person if it is a bot check."""
        if wait != "none":
            try:
                await run.until(self.page.wait_for_load_state("domcontentloaded" if wait == "dom" else "load", timeout=30_000), limit=False)
            except Stopped:
                raise
            except Exception:
                pass
        from warmup import challenged

        check = await challenged(self.page)
        if check and self.leaves_bot_checks:
            raise FlowError("challenge", f"bot check ({check})")
        if not check:
            return
        import captcha

        mode = captcha.bot_checks(run)
        if mode == "ignore":     # Ignore it: the flow's own steps (an If, a Solve captcha step) deal with it
            run.log(f"A bot check is showing ({check}); this flow ignores bot checks, so it carries on.")
            return
        _page, _hands, d = await self.tools()
        check = await captcha.still_checking(self.page, d, check)
        if check:
            done = await captcha.on_bot_check(run, self)   # solved here, or left for the flow's own Solve captcha step
            if done == "left":
                return
            if done:        # solved, or a solve that didn't pass: either way the page may be on its way somewhere
                check = await self.check_left(run, d)
        if check and mode == "solve_go":
            run.log(f"A bot check is still showing ({check}); this flow never pauses for one, so it carries on.", "warn")
            return
        while check:
            run.log(f"A bot check is showing ({check}): the run carries on by itself once it is solved.", "warn")
            await self.wait_bot_check(run, d, check)
            check = await captcha.still_checking(self.page, d)   # a reCAPTCHA ticked by hand no longer counts

    async def wait_bot_check(self, run: Run, d: Any, check: str, every: float = 1.0) -> None:
        """Pauses for a bot check, and resumes by itself once it is solved (by a solver or by hand).
        Resume still works, and a pause the person asked for meanwhile is left alone."""
        import captcha

        async def watch() -> None:
            clear = 0
            while run.paused and run.pause_reason == "challenge":
                await asyncio.sleep(every)       # not run.sleep: the run is paused
                try:
                    left = await captcha.still_checking(self.page, d)
                except Exception:
                    left = check                 # the page couldn't be read: not proof it passed
                clear = 0 if left else clear + 1
                # Two clear looks in a row: a page on its way somewhere can look clear for a moment.
                if clear >= 2 and run.paused and run.pause_reason == "challenge":
                    run.log("The bot check is solved, so the run carries on.")
                    run.control("step" if getattr(run, "step_mode", False) else "resume")

        watcher = asyncio.ensure_future(watch())
        try:
            await run.pause_for("challenge", f"Bot check: {check}")
        finally:
            watcher.cancel()

    async def check_left(self, run: Run, d: Any, seconds: float = 6.0) -> str | None:
        """After a solve, passed or not: the bot check still showing once the page has had a few seconds to move on
        and load. Google's /sorry/ page sends itself the moment its box passes, so a check judged from the page as it
        was can already be gone (a run paused for one while the results were loading, seen live 2026-12-17)."""
        import captcha

        end = time.monotonic() + seconds
        while True:
            try:
                await run.until(self.page.wait_for_load_state("load", timeout=20_000), limit=False)
            except Stopped:
                raise
            except Exception:
                pass
            check = await captcha.still_checking(self.page, d)
            if not check or time.monotonic() >= end:
                return check
            await run.sleep(0.5)

    # ---- conditions and loops over elements (called by flow.Run) ----
    async def test(self, run: Run, op: str, row: dict) -> bool:
        right = run.value(row.get("right"))
        if op in ("url_contains", "url_matches"):
            url = self.page.url
            return to_text(right) in url if op == "url_contains" else bool(re.search(to_text(right), url))
        if op in ("page_has", "page_lacks"):
            has = bool(await RAW["count"](self.page.get_by_text(to_text(right)).locator("visible=true")))
            return has if op == "page_has" else not has
        target = run.value(row.get("target") if row.get("target") is not None else row.get("left"))
        if op in ("exists", "missing", "visible", "hidden") and domlib.pictures(domlib.normalize(target)):
            exists, visible = await self.shows(run, target)
            return {"exists": exists, "missing": not exists, "visible": visible, "hidden": not visible}[op]
        loc, info = await domlib.resolve(self.page, target)
        exists = loc is not None
        visible = exists and not info.get("hidden")
        if op == "exists":
            return exists
        if op == "missing":
            return not exists
        if op == "visible":
            return visible
        if op == "hidden":
            return not visible
        if not exists:
            return False
        if op == "enabled":
            return visible and await RAW["is_enabled"](loc)
        if op == "checked":
            return await RAW["is_checked"](loc)
        if op == "has_text":
            return to_text(right).lower() in (await RAW["inner_text"](loc)).lower()
        raise FlowError("value", f"Unknown condition {op!r}.")

    async def elements(self, run: Run, target: Any) -> list:
        """Every element matching a target, as values a later step can use as its element."""
        t = domlib.normalize(target)
        loc, info = await domlib.resolve(self.page, t, many=True)
        if loc is None:
            return []
        way = (t.get("by") or [])[info["used"]]
        if info["matches"] > MAX_ELEMENTS:
            run.log(f"{info['matches']} elements match {describe(t)}; the loop takes the first {MAX_ELEMENTS}.", "warn")
        return [{"__el": {"by": [way], "frame": t.get("frame"), "nth": i, "name": f"{describe(t)} #{i + 1}"}} for i in range(min(info["matches"], MAX_ELEMENTS))]


# ---------------------------------------------------------------------------
# Browser
# ---------------------------------------------------------------------------

async def _quietly(work: Any) -> None:
    try:
        await work
    except Exception:
        pass


def W(run: Run) -> World:
    if run.world is None:
        raise FlowError("script", "This action needs a browser.")
    return run.world


async def do_goto(run: Run, _step: dict, p: dict) -> None:
    w = W(run)
    url = to_text(p.get("url")).strip()
    # "localhost:3000" and "example.com:8443/x" have no scheme: only "x://" and the few schemes without slashes do.
    if not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I) and not re.match(r"^(about|data|javascript|blob|mailto|view-source):", url, re.I):
        local = re.match(r"^(localhost|127\.|0\.0\.0\.0|\[::1\])", url, re.I)
        url = ("http://" if local else "https://") + url
    wait = p.get("wait") or "load"
    try:
        await run.until(w.page.goto(url, wait_until={"load": "load", "dom": "domcontentloaded", "none": "commit"}[wait], timeout=120_000), limit=False)
    except Stopped:
        raise
    except Exception as e:
        raise FlowError("navigation", f"Couldn't open {url}: {first_line(e)}")
    await w.landed(run, "none")
    _page, hands, _d = await w.tools()
    await w.breathe(hands, 700)


async def _history(run: Run, how: str) -> None:
    w = W(run)
    try:
        await run.until(getattr(w.page, how)(wait_until="load", timeout=60_000), limit=False)
    except Stopped:
        raise
    except Exception as e:
        raise FlowError("navigation", first_line(e))
    await w.landed(run, "none")


async def do_back(run: Run, _s: dict, _p: dict) -> None:
    await _history(run, "go_back")


async def do_forward(run: Run, _s: dict, _p: dict) -> None:
    await _history(run, "go_forward")


async def do_reload(run: Run, _s: dict, _p: dict) -> None:
    await _history(run, "reload")


async def do_new_tab(run: Run, step: dict, p: dict) -> None:
    w = W(run)
    w.page = await w.ctx.new_page()
    w.owned.append(w.page)
    w.used.add(w.page)
    if to_text(p.get("url")).strip():
        await do_goto(run, step, {"url": p["url"], "wait": "load"})


async def do_switch_tab(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    pages = [x for x in w.ctx.pages if not x.is_closed()]
    by, value = p.get("by") or "newest", to_text(p.get("value"))
    pick = None
    if by == "newest":
        pick = pages[-1] if pages else None
    elif by == "index":
        i = int(to_number(value)) - 1
        pick = pages[i] if 0 <= i < len(pages) else None
    else:
        for x in pages:
            hay = x.url if by == "url" else await x.title()
            if value.lower() in hay.lower():
                pick = x
                break
    if pick is None:
        raise FlowError("not_found", f"No tab matches ({by} {value}).".replace("  ", " "))
    w.page = pick
    await pick.bring_to_front()


async def do_close_tab(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    if (p.get("which") or "this") == "others":
        for other in [x for x in w.ctx.pages if x is not w.page and not x.is_closed()]:
            await other.close()
            w.kits.pop(other, None)
        return
    old = w.page
    live = [x for x in w.ctx.pages if x is not old and not x.is_closed()]
    w.page = live[-1] if live else await w.ctx.new_page()   # before the old one goes: without a tab the profile stops
    await old.close()
    w.kits.pop(old, None)
    await w.page.bring_to_front()           # in front, as Switch tab leaves a tab: a background tab takes no input


async def do_close_browser(run: Run, _s: dict, _p: dict) -> None:
    """Ends the flow here; the result tells whoever runs it (Masq's core) to close this profile's browser."""
    W(run)
    raise Stopped(True, "Closed the browser", close=True)


async def do_consent(run: Run, _s: dict, p: dict) -> None:
    """Presses Accept on a cookie banner if the page shows one within the wait. A page without one is not an error."""
    from warmup import find_consent

    w = W(run)
    page, hands, d = await w.tools()
    end = time.monotonic() + run.seconds(p.get("wait") or "3")
    while True:
        found = await find_consent(page)
        box = await w.steady(found[0]) if found else None
        if box and box["width"] > 1 and box["height"] > 1:
            break
        if time.monotonic() >= end:
            run.log("No cookie banner showed.")
            return
        await run.sleep(0.25)
    await w.pointer(hands, d)
    await hands.click(box)
    run.log(f"Accepted the cookie banner ({found[1]}).")
    await w.breathe(hands)


async def do_dialog(run: Run, _s: dict, p: dict) -> None:
    W(run).dialog = {"action": p.get("action") or "accept", "text": to_text(p.get("text"))}


async def do_download_dir(run: Run, _s: dict, p: dict) -> None:
    path = _anchored(to_text(p.get("path")).strip() or "Downloads")
    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise FlowError("value", f"Couldn't use {path} for downloads: {e.strerror or e}")
    W(run).downloads = path


# ---------------------------------------------------------------------------
# Mouse
# ---------------------------------------------------------------------------

async def _click(run: Run, p: dict, *, button: str = "left", count: int = 1) -> None:
    w = W(run)
    at = await w.spot(run, p) if (p.get("on") or "element") == "point" else None
    if not truthy(p.get("expects_nav")):
        await w.press_at(run, p.get("target"), button=button, count=count, modifiers=p.get("modifiers"), at=at)
    else:
        # Listen before pressing: the old page is still "loaded" until the new one starts, so only its own
        # navigation says the press took it somewhere.
        page, gone = w.page, asyncio.get_event_loop().create_future()

        def moved(frame: Any) -> None:
            if frame == page.main_frame and not gone.done():
                gone.set_result(True)
        page.on("framenavigated", moved)
        try:
            await w.press_at(run, p.get("target"), button=button, count=count, modifiers=p.get("modifiers"), at=at)
            try:
                await run.until(asyncio.wait_for(asyncio.shield(gone), 15), limit=False)
            except asyncio.TimeoutError:
                run.log("The page didn't change after the click; carrying on.", "warn")
        finally:
            page.remove_listener("framenavigated", moved)
        await w.landed(run)
    _page, hands, _d = await w.tools()
    await w.breathe(hands)


async def do_click(run: Run, _s: dict, p: dict) -> None:
    await _click(run, p)


async def do_dblclick(run: Run, _s: dict, p: dict) -> None:
    await _click(run, p, count=2)


async def do_rclick(run: Run, _s: dict, p: dict) -> None:
    await _click(run, p, button="right")


# What "the element changed" means for Click and hold: it went away or was hidden, or its text, its own attributes
# (class, state), its size or its place changed. Its children's attributes don't count, so a progress bar filling
# inside a hold-to-confirm button doesn't end the hold before the button itself says it is done.
LOOK_ATTRS = ("class", "style", "disabled", "value", "src", "aria-pressed", "aria-checked", "aria-expanded", "aria-disabled", "aria-valuenow")


async def look(loc: Any) -> tuple:
    """A comparable picture of an element, read through Playwright's own world (nothing runs in the page's)."""
    try:
        if not await RAW["count"](loc):
            return ("gone",)
        box, text, *attrs = await asyncio.gather(RAW["bounding_box"](loc, timeout=1000), RAW["inner_text"](loc, timeout=1000),
                                                 *(RAW["get_attribute"](loc, a, timeout=1000) for a in LOOK_ATTRS))
    except Exception:
        return ("gone",)
    if not box:
        return ("hidden",)
    return (tuple(round(box[k]) for k in ("x", "y", "width", "height")), text, *attrs)


async def _hold(run: Run, p: dict, *, count: int = 1) -> None:
    """Presses (after `count - 1` quick clicks, so 2 is a double click whose second press stays down) and lets go
    after a time, or when an element changes. The button always comes back up, whatever ends the step.
    `button` is the left (the default) or the right one; a double click and hold is always the left, as a right
    double press is nothing a page asks of a person. A right press is a person's: the page may open its menu."""
    w = W(run)
    if p.get("button") not in (None, "", "left", "right"):
        raise FlowError("value", "Hold with the left or the right mouse button.")
    button = "right" if p.get("button") == "right" and count == 1 else "left"
    await w.landed(run, "none")              # a "Press & Hold" bot check is the person's to deal with, never ours
    if (p.get("on") or "element") == "point":
        x, y = await w.spot(run, p)
        _page, hands, d = await w.tools()
        loc, width = None, 24.0
    else:
        loc, box, (x, y) = await w.reach(run, p.get("target"))
        _page, hands, d = await w.tools()
        width = min(box["width"], box["height"])
    timed = (p.get("until") or "time") == "time"
    await hands.move_to(x, y, width)
    await hands.rest(hands.p.dwell, 0.38, 48.0, 700.0)
    for n in range(1, count):                 # the clicks before the held press, timed as click_at times a double click
        await hands.press("left", n)
        try:
            await hands.hold(handslib._lognorm(w.rng, hands.p.hold, 0.24, 46.0, 190.0))
        finally:                              # a Stop during this click mustn't leave the button down
            await hands.let_go("left", n)
        await asyncio.sleep(max(0.045, w.rng.gauss(hands.p.dbl_gap, 22.0) - hands.p.hold) / 1000)
    await hands.press(button, count)
    try:
        await hands.flush()
        if timed:
            await run.sleep(run.seconds(p.get("seconds"), 2.0))
        else:
            if p.get("watch") not in (None, "", {}):
                watched, what = await w.find(run, p.get("watch")), describe(domlib.normalize(p.get("watch")))
            elif loc is not None:
                watched, what = loc, describe(domlib.normalize(p.get("target")))
            else:
                hit = await d.call(domlib.HIT_JS, [x, y])
                if not hit:
                    raise FlowError("not_found", f"There is no element at {x:g}, {y:g} to watch.")
                watched, what = w.page.locator(hit["path"]).first, hit["what"]
            await asyncio.sleep(0.2)          # the press's own feedback (a pressed look) isn't the change waited for
            before = await look(watched)
            run.waiting_for, run.waiting_missing = f"{what} to change", False
            while await look(watched) == before:
                await run.sleep(0.12)
            run.waiting_for = None
            await hands.pause(hands.p.react, 0.3, 90.0, 900.0)   # a person sees the change, then lets go
    finally:
        try:
            await hands.release(button, count)
        except Exception as e:                # don't hide why the step ended behind a failed release
            run.emit("log", level="warn", message=f"Couldn't let go of the mouse button: {first_line(e)}")
    await w.breathe(hands)


async def do_hold(run: Run, _s: dict, p: dict) -> None:
    await _hold(run, p)


async def do_dblhold(run: Run, _s: dict, p: dict) -> None:
    await _hold(run, p, count=2)


def _pictured(spec: Any, seek: Any = None, within: Any = None) -> dict:
    """A target that is only a picture. `seek`: the step's "If it's not in view" choice (scroll | view), which a
    picture step keeps as a field of its own; `within`: the scrolling area to look through."""
    image = dict(spec) if isinstance(spec, dict) else {}
    if seek in ("scroll", "view"):
        image["seek"] = seek
    t: dict = {"by": [{"image": image}], "name": "the picture"}
    if within not in (None, "", {}):
        t["within"] = within
    return t


async def do_image(run: Run, step: dict, p: dict) -> None:
    """Every mouse action, on a picture instead of an element: the same hands and rules as the element steps."""
    what = p.get("do") or "click"
    seek = p.get("seek") or "scroll"
    q = {**p, "target": _pictured(p.get("image"), seek, p.get("within") if seek == "scroll" else None)}
    if what in ("click", "dblclick", "rclick"):
        await _click(run, {**q, "on": "element"}, button="right" if what == "rclick" else "left", count=2 if what == "dblclick" else 1)
    elif what in ("hover", "move"):
        await do_hover(run, step, {**q, "dwell": "0" if what == "move" else p.get("dwell")})
    elif what in ("hold", "dblhold"):
        await _hold(run, {**q, "on": "element"}, count=2 if what == "dblhold" else 1)
    elif what == "drag":
        onto = (p.get("to") or "image") == "image"
        await do_drag(run, step, {**q, "to": "element" if onto else "offset", "dest": _pictured(p.get("dest"), "view") if onto else None})
    else:
        raise FlowError("value", f"Unknown mouse action {what!r}.")


async def do_hover(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    _loc, box, (x, y) = await w.reach(run, p.get("target"))
    _page, hands, _d = await w.tools()
    await hands.move_to(x, y, min(box["width"], box["height"]))
    await run.sleep(run.seconds(p.get("dwell"), w.rng.uniform(0.4, 0.9)))


async def do_drag(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    _loc, box, start = await w.reach(run, p.get("target"))
    _page, hands, _d = await w.tools()
    if (p.get("to") or "element") == "element":
        dest_loc = await w.find(run, p.get("dest"), image_ok=True, seek=False)   # the drag starts where it was found: no scrolling now
        if isinstance(dest_loc, picture.Hit):
            dest = dest_loc.box
            end = picture.point(dest_loc, w.rng, start)
        else:
            dest = await w.steady(dest_loc)
            if not dest:
                raise FlowError("not_found", "The place to drop onto isn't visible.")
            end = handslib.aim(w.rng, dest, start)
        land = min(dest["width"], dest["height"])
    else:
        end = (start[0] + to_number(p.get("dx") or 0), start[1] + to_number(p.get("dy") or 0))
        land = 40.0
    await hands.drag(start, end, grip=min(box["width"], box["height"]), land=land)
    await w.breathe(hands)


# How far the page has scrolled where the pointer is, and how far it still can: [up, down, height]. The wheel moves
# the innermost scrolling area under the pointer first and the page after it, so every such area there counts.
SCROLLED_JS = """([x, y]) => { let up = 0, down = 0, full = 0;
  const add = (el, view) => { up += el.scrollTop; down += Math.max(0, el.scrollHeight - view - el.scrollTop); full += el.scrollHeight; };
  const root = document.scrollingElement || document.documentElement;
  for (let el = document.elementFromPoint(x, y); el && el !== root && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) add(el, el.clientHeight); }
  add(root, root.clientHeight || innerHeight);
  return [up, down, full]; }"""


# Whether a scrolling area other than the page is under a point, and whether the page itself scrolls.
OVER_PANEL_JS = """([x, y]) => { const root = document.scrollingElement || document.documentElement; let inner = false;
  for (let el = document.elementFromPoint(x, y); el && el !== root && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) { inner = true; break; } }
  return [inner, root.scrollHeight > (root.clientHeight || innerHeight) + 1]; }"""


# The same for only the innermost scrolling area under the point (the page when there is none).
SCROLLED_INNER_JS = """([x, y]) => { const root = document.scrollingElement || document.documentElement; let area = root, view = root.clientHeight || innerHeight;
  for (let el = document.elementFromPoint(x, y); el && el !== root && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) { area = el; view = el.clientHeight; break; } }
  return [area.scrollTop, Math.max(0, area.scrollHeight - view - area.scrollTop), area.scrollHeight]; }"""


async def scrolled(hands: handslib.Hands, d: domlib.Dom) -> tuple[float, float, float]:
    up, down, full = await d.call(SCROLLED_JS, list(hands.pos or (200.0, 200.0)))
    return float(up), float(down), float(full)


async def wheel_to_edge(run: Run, w: World, hands: handslib.Hands, d: domlib.Dom, view: dict, *, down: bool = True,
                        more: bool = False, seconds: float | None = None) -> bool:
    """Wheels until the page can go no further that way, and stops there: a person doesn't keep scrolling a page
    that has ended. `more`: at the bottom, wait a moment and carry on if the page loads more (a feed).
    `seconds`: stop once that much time has passed, wherever the page is. True at the edge, False if time ran out."""
    end = None if seconds is None else time.monotonic() + seconds
    way = 1 if down else 0

    def late() -> bool:
        return end is not None and time.monotonic() >= end

    def there(at: tuple[float, float, float]) -> bool:
        # The top is exactly 0 (half a pixel short of it is not the top); a bottom may keep a fraction of a pixel for good.
        return at[1] < 1 if down else at[0] <= 0

    still = 0
    while True:
        await run.gate()
        at = await scrolled(hands, d)
        if there(at):
            if not (more and down):
                return True
            patience = time.monotonic() + w.rng.uniform(2.0, 3.0)     # the end of what has loaded: more may be coming
            while at[1] < 2 and time.monotonic() < patience and not late():
                await run.sleep(0.2)
                at = await scrolled(hands, d)
            if at[1] < 2:
                return True
            continue
        if late():
            return False

        async def arrived() -> bool:
            if late() or run.stop_requested:
                return True
            if (await scrolled(hands, d))[way] > 160:
                return False
            await asyncio.sleep(w.rng.uniform(0.12, 0.2))             # the last flick is still gliding
            return there(await scrolled(hands, d))

        await hands.wheel((1 if down else -1) * min(at[way] + 40, view["h"] * w.rng.uniform(0.7, 0.95)), arrived)
        await run.sleep(w.rng.uniform(0.1, 0.3))
        now = await scrolled(hands, d)
        still = still + 1 if abs(now[0] - at[0]) < 2 and abs(now[2] - at[2]) < 2 else 0
        if still >= 2:                                                # something holds the page still (a dialog over it)
            return True


async def over_page(w: World, hands: handslib.Hands, view: dict) -> None:
    """Before the wheel is used the pointer is over the page itself, not at the window's edge where it came in."""
    x, y = hands.pos or (0.0, 0.0)
    if not (12 < x < view["w"] - 12 and 12 < y < view["h"] - 12):
        await hands.move_to(view["w"] * w.rng.uniform(0.35, 0.65), view["h"] * w.rng.uniform(0.35, 0.65), 300)


async def do_scroll(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    mode = p.get("mode") or "to"
    page, hands, d = await w.tools()
    view = await w.pointer(hands, d)
    within = p.get("within") if mode not in ("to", "until") else None
    if within not in (None, "", {}) and domlib.normalize(within).get("by"):
        # A panel with its own scroll bar: the wheel scrolls what is under the pointer, so the pointer goes there.
        _loc, box, (x, y) = await w.reach(run, within)
        await hands.move_to(x, y, min(box["width"], box["height"]))
    else:
        await over_page(w, hands, view)
    if mode == "to":
        loc = await w.find(run, p.get("target"), hidden_ok=True)
        await hands.bring_into_view(lambda: RAW["bounding_box"](loc), view["h"])
    elif mode == "by":
        await hands.wheel(float(to_number(p.get("amount") or 0)))
    elif mode == "until":
        what = describe(domlib.normalize(p.get("target")))
        run.waiting_for, run.waiting_missing = f"{what} to appear while scrolling", True
        stuck = 0
        while True:
            loc, info = await domlib.resolve(page, p.get("target"))
            if loc is not None and not info.get("hidden"):
                await hands.bring_into_view(lambda: RAW["bounding_box"](loc), view["h"])
                break
            before = (await scrolled(hands, d))[0]           # the page and any scrolling area under the pointer
            await hands.wheel(view["h"] * w.rng.uniform(0.5, 0.8))
            await run.sleep(w.rng.uniform(0.4, 0.9))        # content that loads as you scroll
            stuck = stuck + 1 if abs((await scrolled(hands, d))[0] - before) < 2 else 0
            if stuck >= 4:
                raise FlowError("not_found", f"Reached the end of the page without finding {what}.")
        run.waiting_for = None
    elif mode == "time":
        await wheel_to_edge(run, w, hands, d, view, more=True, seconds=run.seconds(p.get("seconds"), 10.0))
    elif mode == "end":
        await wheel_to_edge(run, w, hands, d, view, more=True, seconds=run.seconds(p.get("limit"), 60.0))
    else:
        await wheel_to_edge(run, w, hands, d, view, down=mode == "bottom")
    await w.breathe(hands, 250)


async def do_mouse_move(run: Run, _s: dict, p: dict) -> None:
    import browse

    await browse.wander(run, W(run), run.seconds(p.get("seconds") or "3-6"))


async def do_browse(run: Run, _s: dict, p: dict) -> None:
    import browse

    await browse.browse(run, W(run), kind=p.get("site") or "any", seconds=run.seconds(p.get("seconds") or "45-90"), do=p.get("do") or [],
                        press=browse.names(p.get("press")))


async def do_social(run: Run, _s: dict, p: dict) -> None:
    """Warm up a social account: a visit to the site's feed as a signed-in new member (social.py). Never signs in: a
    sign-in page fails the step, and an identity check waits for the person, as a bot check does."""
    import social

    w = W(run)
    s = social.site_of(to_text(p.get("site")).strip() or "instagram")
    seconds = run.seconds(p.get("seconds") or "180-300")
    while True:
        got = await social.visit(run, w, s, seconds=seconds, do=p.get("do") or [], query=to_text(p.get("query") or ""))
        if got["state"] == "signed_out":
            raise FlowError("value", f"No one is signed in to {s['name']} in this profile ({got['detail']}). Sign in to the account here once "
                                     "yourself, then run the flow again: Masq never signs in for you.")
        if got["state"] == "disabled":
            raise FlowError("value", f"{got['detail']}. Appeal from this profile only, and don't sign in to it anywhere else.")
        if got["state"] != "check":
            break
        if w.leaves_bot_checks:
            raise FlowError("challenge", got["detail"])
        run.log(f"{got['detail']}. Masq doesn't answer these: confirm it in the browser, then resume.", "warn")
        await run.pause_for("challenge", f"{s['name']}: confirm the account")
    run.log(f"Warmed up {s['name']} for {got['seconds']:.0f} s: {social.summary(got)}.")


# ---------------------------------------------------------------------------
# Keyboard
# ---------------------------------------------------------------------------

async def _clear(w: World, hands: handslib.Hands) -> None:
    await hands.shortcut(handslib.SELECT_ALL)
    await asyncio.sleep(w.rng.uniform(0.08, 0.2))
    await hands.shortcut("Backspace")


async def do_type(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    text = to_text(p.get("text"))
    loc = await w.press_at(run, p.get("target"), kind="field")
    _page, hands, _d = await w.tools()
    if truthy(p.get("clear")):
        await asyncio.sleep(w.rng.uniform(0.1, 0.25))
        await _clear(w, hands)
    secret = any(s and s in text for s in run.secrets)
    await hands.type(text, exact=truthy(p.get("exact")) or secret)
    try:
        got = await RAW["input_value"](loc, timeout=1500)
        if truthy(p.get("clear")) and got != text and not secret:
            run.emit("log", level="warn", message=f"The field now holds {got!r}, not exactly what was typed (the site may format it).")
    except Exception:
        pass                                 # not an input (a rich text editor): nothing to compare
    await w.breathe(hands)


async def do_press(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    if p.get("target") not in (None, "", {}) and (domlib.normalize(p.get("target")).get("by")):
        await w.press_at(run, p.get("target"), kind="field")
    _page, hands, _d = await w.tools()
    combos = [k.strip() for k in to_text(p.get("keys")).split(",") if k.strip()]
    for _ in range(max(1, int(to_number(p.get("count") or 1)))):
        for combo in combos:
            try:
                await hands.shortcut(combo)
            except Exception as e:
                raise FlowError("value", f"Couldn't press {combo!r}: {first_line(e)}")
            await asyncio.sleep(w.rng.uniform(0.09, 0.25))
    await w.breathe(hands, 250)


async def do_clear(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    await w.press_at(run, p.get("target"), kind="field")
    _page, hands, _d = await w.tools()
    await _clear(w, hands)
    await w.breathe(hands, 250)


async def do_select(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    loc, box, _pt = await w.reach(run, p.get("target"), image_ok=False)
    _page, hands, _d = await w.tools()
    options = loc.locator("option")
    labels = [t.strip() for t in await RAW["all_inner_texts"](options)]
    if not labels:
        raise FlowError("not_found", "That element isn't a dropdown with options. For a custom dropdown, click it and then click the option.")
    by, want = p.get("by") or "label", to_text(p.get("option")).strip()
    if by == "index":
        index = int(to_number(want)) - 1
    elif by == "value":
        values = [await RAW["get_attribute"](options.nth(i), "value") for i in range(len(labels))]
        values = [labels[i] if v is None else v for i, v in enumerate(values)]     # <option>14</option>: its text is its value
        index = values.index(want) if want in values else -1
    else:
        low = [x.lower() for x in labels]
        index = low.index(want.lower()) if want.lower() in low else next((i for i, x in enumerate(low) if want.lower() in x), -1)
    if not 0 <= index < len(labels):
        raise FlowError("not_found", f"The dropdown has no option {want!r}. It has: {', '.join(labels[:12])}.")
    expect = await RAW["get_attribute"](options.nth(index), "value")
    expect = labels[index] if expect is None else expect

    async def chosen() -> bool:
        try:
            return await RAW["input_value"](loc, timeout=1500) == expect
        except Exception:
            return False

    await hands.choose(box, labels, index, chosen)
    await asyncio.sleep(0.15)
    if not await chosen():
        try:
            await hands.shortcut("Escape")
            await RAW["select_option"](loc, index=index, timeout=5000)
            run.emit("log", level="warn", message="Chose the option without the keyboard (typing its name didn't select it).")
        except Exception:
            pass
        if not await chosen():               # a dropdown that can't be used yet (waiting on another field): say so
            raise FlowError("failed", f"Couldn't choose {want!r} in the dropdown: it didn't take the choice. It may not be usable yet.")
    await w.breathe(hands)


async def do_check(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    loc = await w.find(run, p.get("target"), hidden_ok=True)
    want = p.get("state") or "on"
    try:
        now = await RAW["is_checked"](loc)
    except Exception:
        now = None
    if want != "toggle" and now is not None and now == (want == "on"):
        return
    await w.press_at(run, p.get("target"))
    _page, hands, _d = await w.tools()
    await w.breathe(hands, 250)


async def do_upload(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    files = p.get("files")
    files = [files] if isinstance(files, str) else list(files or [])
    paths = [str(_anchored(to_text(f).strip())) for f in files if to_text(f).strip()]
    missing = [f for f in paths if not Path(f).is_file()]
    if missing:
        raise FlowError("value", f"File not found: {missing[0]}")
    loc = await w.find(run, p.get("target"), hidden_ok=True)
    if await RAW["count"](loc.and_(w.page.locator("input[type=file]"))):
        await RAW["set_input_files"](loc, paths)      # the file field itself: no dialog to click through
    else:
        async with w.page.expect_file_chooser(timeout=15_000) as chooser:
            await w.press_at(run, p.get("target"))
        await (await chooser.value).set_files(paths)
    _page, hands, _d = await w.tools()
    await w.breathe(hands)


# ---------------------------------------------------------------------------
# Waits
# ---------------------------------------------------------------------------

async def do_wait_element(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    state, what = p.get("state") or "visible", describe(domlib.normalize(p.get("target")))
    words = {"visible": "to be visible", "appear": "to appear", "hidden": "to go away", "enabled": "to be usable", "stable": "to stop moving"}
    run.waiting_for, run.waiting_missing = f"{what} {words.get(state, state)}", state in ("visible", "appear")
    last = None
    by_picture = bool(domlib.pictures(domlib.normalize(p.get("target")))) and state in ("visible", "appear", "hidden")
    while True:
        if by_picture:
            loc = None
            exists, visible = await w.shows(run, p.get("target"))
        else:
            loc, info = await domlib.resolve(w.page, p.get("target"))
            exists, visible = loc is not None, loc is not None and not info.get("hidden")
        if state == "appear" and exists or state == "visible" and visible or state == "hidden" and not visible:
            break
        if state == "enabled" and visible and await RAW["is_enabled"](loc):
            break
        if state == "stable" and visible:
            box = await RAW["bounding_box"](loc)
            if box and last and all(abs(box[k] - last[k]) < 0.6 for k in box):
                break
            last = box
        await run.sleep(0.15)
    run.waiting_for = None


async def do_wait_picture(run: Run, step: dict, p: dict) -> None:
    if p.get("state") != "hidden" and p.get("seek") == "scroll":
        # Scrolled to: it shows once it is found anywhere on the page. (Waiting for one to go away only ever looks at
        # what is showing: scrolling would make anything "go away".)
        await W(run).find(run, _pictured(p.get("image"), "scroll", p.get("within")), image_ok=True)
        run.waiting_for = None
        return
    await do_wait_element(run, step, {"target": _pictured(p.get("image"), "view"), "state": "hidden" if p.get("state") == "hidden" else "visible"})


async def do_wait_text(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    text, want = to_text(p.get("text")), (p.get("state") or "has") == "has"
    run.waiting_for, run.waiting_missing = f'the page to {"show" if want else "stop showing"} "{text}"', False
    while bool(await RAW["count"](w.page.get_by_text(text).locator("visible=true"))) != want:
        await run.sleep(0.2)
    run.waiting_for = None


async def do_wait_url(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    op, value = p.get("op") or "contains", to_text(p.get("value"))
    run.waiting_for, run.waiting_missing = f"the address to {'be' if op == 'is' else 'contain' if op == 'contains' else 'match'} {value}", False
    while True:
        url = w.page.url
        if (op == "is" and url.rstrip("/") == value.rstrip("/")) or (op == "contains" and value in url) or (op == "matches" and re.search(value, url)):
            break
        await run.sleep(0.15)
    run.waiting_for = None


async def do_wait_load(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    state = {"load": "load", "dom": "domcontentloaded", "quiet": "networkidle"}[p.get("state") or "load"]
    run.waiting_for, run.waiting_missing = "the page to finish loading", False
    await run.until(w.page.wait_for_load_state(state, timeout=0))
    run.waiting_for = None
    await w.landed(run, "none")


async def do_wait_cond(run: Run, step: dict, p: dict) -> None:
    run.waiting_for, run.waiting_missing = "the condition to become true", False
    poll = max(0.1, run.seconds((step.get("p") or {}).get("poll"), 0.5))
    while not await run.test(p.get("cond")):
        await run.sleep(poll)
    run.waiting_for = None


async def do_wait_download(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    run.waiting_for, run.waiting_missing = "a download", False
    while True:
        fresh = [(t, d) for t, d in w.saved if d not in w.used and time.monotonic() - t < 120]
        if fresh:
            break
        await run.sleep(0.2)
    _t, download = fresh[0]
    w.used.add(download)
    run.waiting_for = "the download to finish"
    w.downloads.mkdir(parents=True, exist_ok=True)
    name = re.sub(r"[/\\:\0]", "_", download.suggested_filename or "download")
    dest = w.downloads / name
    n = 1
    while dest.exists():
        dest = w.downloads / f"{Path(name).stem} ({n}){Path(name).suffix}"
        n += 1
    await run.until(download.save_as(str(dest)), limit=False)   # a big file takes what it takes; Stop still ends it
    try:
        await download.delete()             # the browser's own copy: the file is kept once, where it was saved
    except Exception:
        pass
    run.waiting_for = None
    if p.get("into"):
        run.set_var(p["into"], str(dest))


async def do_wait_tab(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    run.waiting_for, run.waiting_missing = "a new tab", False
    while True:
        fresh = [(t, x) for t, x in w.opened if x not in w.used and not x.is_closed() and time.monotonic() - t < 60]
        if fresh:
            break
        await run.sleep(0.15)
    _t, page = fresh[-1]
    w.used.add(page)
    run.waiting_for = None
    if p.get("switch") is None or truthy(p.get("switch")):
        w.page = page
        await w.landed(run, "dom")


async def do_wait_response(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    part = to_text(p.get("url"))
    run.waiting_for, run.waiting_missing = f"a response from {part}", False
    since = run.step_starts[0]                 # the step before this one, which made the request
    while True:
        hit = next(((t, r) for t, r in w.responses if t >= since and r not in w.used and part in r.url), None)
        if hit:
            break
        await run.sleep(0.15)
    response = hit[1]
    w.used.add(response)
    run.waiting_for = None
    if p.get("status"):
        run.set_var(p["status"], response.status)
    if p.get("body"):
        try:
            text = await response.text()
        except Exception:
            text = ""
        try:
            run.set_var(p["body"], json.loads(text))
        except ValueError:
            run.set_var(p["body"], _kept(run, text))


def _kept(run: Run, text: str) -> str:
    """As much of a response's text as a variable holds, and a word about the rest: a cut page looks like a whole one."""
    if len(text) > MAX_ITEMS:
        run.log(f"The response is {len(text):,} characters long. Only its first {MAX_ITEMS:,} were kept.", "warn")
    return text[:MAX_ITEMS]


# ---------------------------------------------------------------------------
# Reading the page
# ---------------------------------------------------------------------------

def _clean(text: str | None) -> str:
    return re.sub(r"[ \t\r\f\v]+", " ", text or "").strip()


async def do_read_text(run: Run, _s: dict, p: dict) -> None:
    loc = await W(run).find(run, p.get("target"), hidden_ok=True)
    run.set_var(p.get("into") or "", _clean(await RAW["inner_text"](loc)))


async def do_read_attr(run: Run, _s: dict, p: dict) -> None:
    loc = await W(run).find(run, p.get("target"), hidden_ok=True)
    run.set_var(p.get("into") or "", await RAW["get_attribute"](loc, to_text(p.get("name"))))


async def do_read_value(run: Run, _s: dict, p: dict) -> None:
    loc = await W(run).find(run, p.get("target"), hidden_ok=True)
    try:
        value = await RAW["input_value"](loc, timeout=3000)
    except Exception:
        value = _clean(await RAW["inner_text"](loc))
    run.set_var(p.get("into") or "", value)


async def _each(run: Run, loc: Any, count: int, cap: int = 3000):
    if count > cap:
        run.log(f"{count} elements match; this step reads the first {cap}.", "warn")
    for i in range(min(count, cap)):
        yield loc.nth(i)


async def do_read_list(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    loc, info = await domlib.resolve(w.page, p.get("target"), many=True)
    if loc is None:
        run.set_var(p.get("into") or "", [])
        return
    what = p.get("what") or "text"
    if what == "text":
        out = [_clean(t) for t in await RAW["all_inner_texts"](loc)]
    else:
        out = []
        async for item in _each(run, loc, info["matches"]):
            out.append(await RAW["get_attribute"](item, to_text(p.get("name"))) if what == "attr" else await RAW["inner_html"](item))
    run.set_var(p.get("into") or "", out)


async def do_read_table(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    loc, info = await domlib.resolve(w.page, p.get("target"), many=True)
    columns = [c for c in (p.get("columns") or []) if c.get("name")]
    if not columns:
        raise FlowError("value", "Read table needs at least one column.")
    rows: list[dict] = []
    if loc is not None:
        async for row in _each(run, loc, info["matches"], 2000):
            item = {}
            for c in columns:
                cell = row.locator(to_text(c.get("selector"))).first if to_text(c.get("selector")).strip() else row
                try:
                    if not await RAW["count"](cell):
                        item[c["name"]] = ""
                    elif (c.get("what") or "text") == "attr":
                        item[c["name"]] = await RAW["get_attribute"](cell, to_text(c.get("attr")))
                    else:
                        item[c["name"]] = _clean(await RAW["inner_text"](cell))
                except Exception:
                    item[c["name"]] = ""
            rows.append(item)
    run.set_var(p.get("into") or "", rows)


async def do_count(run: Run, _s: dict, p: dict) -> None:
    loc, info = await domlib.resolve(W(run).page, p.get("target"), many=True)
    run.set_var(p.get("into") or "", info["matches"] if loc is not None else 0)


async def do_page_info(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    what = p.get("what") or "url"
    value = w.page.url if what == "url" else await w.page.title() if what == "title" else await RAW["inner_text"](w.page.locator("body"))
    run.set_var(p.get("into") or "", value)


async def do_screenshot(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    path = to_text(p.get("path")).strip()
    dest = _anchored(path) if path else w.downloads / f"masq-{time.strftime('%Y%m%d-%H%M%S')}-{w.rng.randint(100, 999)}.png"
    if dest.suffix.lower() not in (".png", ".jpg", ".jpeg"):   # the name says which kind of picture it is
        dest = dest.with_name(dest.name + ".png")
    dest.parent.mkdir(parents=True, exist_ok=True)
    target = p.get("target")
    if target not in (None, "", {}) and domlib.normalize(target).get("by"):
        loc = await w.find(run, target)
        await RAW["screenshot"](loc, path=str(dest))
    else:
        await w.page.screenshot(path=str(dest))
    if p.get("into"):
        run.set_var(p["into"], str(dest))


# ---------------------------------------------------------------------------
# Stored values, files, web requests, site data
# ---------------------------------------------------------------------------

async def do_store(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    w.store[to_text(p.get("key"))] = p.get("value")
    w.store_changed = True


async def do_recall(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    run.set_var(p.get("into") or "", w.store.get(to_text(p.get("key")), p.get("default")))


def _readable(v: Any) -> Any:
    """A value as a file can hold it: NaN and infinities become null and half an emoji �, as in the run's own events."""
    from runner import _readable as readable
    return readable(v)


def _anchored(path: str) -> Path:
    """A path a step names: ~ is the home folder, and a relative one is under it, not under the runner's own folder
    (which may be /)."""
    found = Path(path).expanduser()
    return found if found.is_absolute() else Path.home() / found


MAX_FILE_BYTES = 64 * 1024 * 1024
_BLOCKED_FILENAMES = frozenset({"masq.db", "masq.db-wal", "masq.db-shm", "logins.key"})
_BLOCKED_HOME_DIRS = (".ssh", ".aws", ".gnupg", ".cloudflared", ".kube", ".config/gcloud")
_BLOCKED_SYSTEM_PATHS = () if sys.platform == "win32" else ("/etc/shadow", "/etc/gshadow", "/etc/sudoers", "/etc/sudoers.d")


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _check_file_allowed(path: Path) -> None:
    """Blocks flows from reading or overwriting Masq's own DB/key or common credential stores."""
    resolved = path.resolve(strict=False)
    if resolved.name.lower() in _BLOCKED_FILENAMES:
        raise FlowError("value", f"Flows aren't allowed to access {resolved.name} for security.")
    home = Path.home().resolve(strict=False)
    for rel in _BLOCKED_HOME_DIRS:
        if _is_within(resolved, home / rel):
            raise FlowError("value", f"Flows aren't allowed to access files inside ~/{rel} for security.")
    for sys_path in _BLOCKED_SYSTEM_PATHS:
        target = Path(sys_path).resolve(strict=False)
        if resolved == target or _is_within(resolved, target):
            raise FlowError("value", f"Flows aren't allowed to access {sys_path} for security.")


def _file(p: dict) -> Path:
    path = to_text(p.get("path")).strip()
    if not path:
        raise FlowError("value", "Choose a file.")
    found = _anchored(path)
    _check_file_allowed(found)
    return found


def _decoded(data: bytes, path: Path) -> str:
    """A text file's text: UTF-8 (with or without its mark), UTF-16 with its mark (Excel's "Unicode Text"), or on
    Windows the system's own code page (Excel's plain CSV there)."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    if sys.platform == "win32":
        try:
            return data.decode(locale.getpreferredencoding(False))
        except (UnicodeDecodeError, LookupError):
            pass
    raise FlowError("value", f"{path.name} isn't UTF-8 text. Save it as UTF-8 (in Excel: CSV UTF-8), then run again.")


def _delimiter(text: str) -> str:
    """What a CSV file's columns are split by: a comma, unless its first line has none and is split by ; (Excel where
    a comma is the decimal mark), a tab or |."""
    first = next((ln for ln in text.splitlines() if ln.strip()), "")
    if "," in first:
        return ","
    return next((d for d in (";", "\t", "|") if d in first), ",")


async def do_file_read(run: Run, _s: dict, p: dict) -> None:
    path, fmt = _file(p), p.get("format") or "text"
    try:
        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            limit_mb = MAX_FILE_BYTES // (1024 * 1024)
            raise FlowError("value", f"{path.name} is too big to read ({size // (1024 * 1024)} MB; limit is {limit_mb} MB).")
        text = _decoded(path.read_bytes(), path)
    except OSError as e:
        raise FlowError("value", f"Couldn't read {path}: {e.strerror or e}")
    if fmt == "lines":
        value: Any = lines_of(text)
    elif fmt == "csv":
        csv.field_size_limit(min(sys.maxsize, MAX_FILE_BYTES))
        value = [dict(r) for r in csv.DictReader(io.StringIO(text, newline=""), delimiter=_delimiter(text))][:MAX_ITEMS]
        if [r.pop(None) for r in value if None in r]:   # cells past the last column have no name to be read by
            run.log(f"Some rows of {path.name} have more cells than its first row. The extra cells were left out.", "warn")
    elif fmt == "json":
        try:
            value = json.loads(text)
        except ValueError as e:
            try:          # a file Write to file added to: one value per line (JSON Lines)
                value = [json.loads(ln) for ln in re.split(r"[\r\n]+", text) if ln.strip()][:MAX_ITEMS]
            except ValueError:
                raise FlowError("value", f"{path.name} isn't valid JSON: {e}")
    else:
        value = text.replace("\r\n", "\n").replace("\r", "\n")   # a Windows file's line ends read as the others'
    run.set_var(p.get("into") or "", value)


@contextmanager
def _file_lock(path: Path):
    """Advisory exclusive lock on a sidecar .lock file so parallel profiles never corrupt shared CSV/JSONL logs."""
    lock_path = path.with_name(f".{path.name}.lock")
    fh = None
    locked = False
    try:
        fh = lock_path.open("a+b")
        try:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
            locked = True
        except ImportError:
            try:
                import msvcrt

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
                locked = True
            except OSError as e:
                sys.stderr.write(f"[masq] warning: could not lock {lock_path}: {e}\n")
        yield
    finally:
        if fh is not None:
            if locked:
                try:
                    import fcntl

                    fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
                except ImportError:
                    try:
                        import msvcrt

                        fh.seek(0)
                        msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                    except OSError as e:
                        sys.stderr.write(f"[masq] warning: could not unlock {lock_path}: {e}\n")
            try:
                fh.close()
            except OSError:
                pass


def _read_csv_header(path: Path) -> tuple[list[str], str]:
    """Reads only the first non-empty line(s) of a CSV file (O(1)) to obtain its header and delimiter."""
    with path.open("rb") as f:
        head = f.read(2)
        if head in (b"\xff\xfe", b"\xfe\xff"):
            raise FlowError("value", f"{path.name} is saved as Unicode Text (UTF-16). Save it as CSV UTF-8 to add rows to it.")
        f.seek(0)
        chunk = f.read(65536)
        at_eof = len(chunk) < 65536
    # Avoid splitting a multi-byte UTF-8 character across the fixed chunk boundary.
    if not at_eof and chunk:
        last_nl = max(chunk.rfind(b"\n"), chunk.rfind(b"\r"))
        if last_nl > 0:
            chunk = chunk[:last_nl + 1]
    text = _decoded(chunk, path)
    split = _delimiter(text)
    header = next((r for r in csv.reader(io.StringIO(text, newline=""), delimiter=split) if any(c.strip() for c in r)), [])
    return header, split


def _end_last_line(path: Path) -> None:
    """Before adding to a file whose last line has no line end (one a person or a spreadsheet saved), one is put
    there: what is added would otherwise run on from that line, two rows glued into one."""
    try:
        with path.open("rb") as f:
            wide = f.read(2) in (b"\xff\xfe", b"\xfe\xff")   # UTF-16: its line ends are two bytes, and it is left alone
            f.seek(0, os.SEEK_END)
            if f.tell() == 0:
                return
            f.seek(-1, os.SEEK_END)
            last = f.read(1)
    except OSError:   # not there, or empty
        return
    if not wide and last not in (b"\n", b"\r"):
        with path.open("ab") as f:
            f.write(b"\r\n" if path.suffix.lower() == ".csv" else b"\n")


async def do_file_write(run: Run, _s: dict, p: dict) -> None:
    path, fmt, value = _file(p), p.get("format") or "text", _readable(p.get("value"))
    append = (p.get("mode") or "append") == "append"
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with _file_lock(path):
            if append:
                _end_last_line(path)
            if fmt == "csv":
                rows = [] if value == [] else value if isinstance(value, list) and value and isinstance(value[0], (list, dict)) else [value]
                fresh = not (append and path.exists() and path.stat().st_size)
                # Rows of named values go under the file's own header, in its order, whatever order their keys are in.
                header, split = ([], ",") if fresh else _read_csv_header(path)
                with path.open("a" if append else "w", newline="", encoding="utf-8") as f:
                    out = csv.writer(f, delimiter=split)
                    for row in rows:
                        if isinstance(row, dict):
                            if not header:
                                header = list(dict.fromkeys(k for r in rows if isinstance(r, dict) for k in r))
                                out.writerow(header)
                            left = [k for k in row if k not in header]
                            if left:
                                run.log(f"{path.name} has no column for {', '.join(left)}, so that was left out.", "warn")
                            out.writerow([to_text(row.get(k)) for k in header])
                        else:
                            out.writerow([to_text(v) for v in (row if isinstance(row, list) else [row])])
            elif fmt == "json" and append:
                # Added to, a JSON file is one value per line (JSON Lines), which File read takes back as a list.
                with path.open("a", newline="\n", encoding="utf-8") as f:
                    f.write(json.dumps(value, ensure_ascii=False) + "\n")
            else:
                # JSON on one line: a later Write to file that adds to it makes one value per line, which File read
                # takes back as a list; a value spread over lines would leave the file unreadable.
                text = json.dumps(value, ensure_ascii=False) if fmt == "json" else to_text(value)
                with path.open("a" if append else "w", newline="\n", encoding="utf-8") as f:
                    f.write(text + ("\n" if not text.endswith("\n") else ""))
    except OSError as e:
        raise FlowError("value", f"Couldn't write {path}: {e.strerror or e}")


async def do_file_exists(run: Run, _s: dict, p: dict) -> None:
    run.set_var(p.get("into") or "", _file(p).exists())


async def do_http(run: Run, _s: dict, p: dict) -> None:
    """Never Playwright's own request client: it skips the browser's proxy and would use your real IP."""
    import httpx

    w = W(run)
    proxy = (w.profile.get("proxy") or "").strip() or None if (p.get("via") or "proxy") == "proxy" else None
    if proxy and "://" not in proxy:
        proxy = "http://" + proxy          # Masq takes host:port as an HTTP proxy, as the browser does
    if proxy and proxy.lower().startswith("socks4"):
        raise FlowError("value", "A web request can't go through a SOCKS4 proxy. Change this profile's proxy to SOCKS5 or HTTP, "
                                 "or send the request through your own connection.")
    headers = {to_text(k): to_text(v) for k, v in (p.get("headers") or {}).items() if to_text(k).strip()}
    body = _readable(p.get("body"))
    kwargs: dict[str, Any] = {}
    if body not in (None, ""):
        if isinstance(body, (dict, list)):
            kwargs["json"] = body
        else:
            kwargs["content"] = to_text(body).encode()
    try:
        async with httpx.AsyncClient(proxy=proxy, timeout=60, follow_redirects=True) as client:
            r = await run.until(client.request(p.get("method") or "GET", to_text(p.get("url")).strip(), headers=headers, **kwargs), limit=False)
    except Stopped:
        raise
    except Exception as e:
        raise FlowError("navigation", f"The request failed: {_hide_proxy(first_line(e), proxy)}")
    if p.get("status"):
        run.set_var(p["status"], r.status_code)
    if p.get("body_into"):
        try:
            run.set_var(p["body_into"], r.json())
        except ValueError:
            run.set_var(p["body_into"], _kept(run, r.text))


def _hide_proxy(text: str, proxy: str | None) -> str:
    """An error from the proxy's client repeats its address and login: neither is shown."""
    from runner import redact
    if proxy:
        text = text.replace(proxy, "the proxy")
        rest = proxy.split("://", 1)[-1]
        if "@" in rest:
            text = text.replace(rest.rsplit("@", 1)[0], "•••")
    return redact(text)


async def do_scrape(run: Run, _s: dict, p: dict) -> None:
    import scrape

    await scrape.run_step(run, W(run), p)


async def do_cookies_get(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    cookies = await w.ctx.cookies(w.page.url)
    name = to_text(p.get("name")).strip()
    if name:
        run.set_var(p.get("into") or "", next((c["value"] for c in cookies if c["name"] == name), None))
    else:
        run.set_var(p.get("into") or "", [{"name": c["name"], "value": c["value"], "domain": c.get("domain")} for c in cookies])


async def do_cookie_set(run: Run, _s: dict, p: dict) -> None:
    w = W(run)
    cookie: dict[str, Any] = {"name": to_text(p.get("name")), "value": to_text(p.get("value"))}
    domain = to_text(p.get("domain")).strip()
    if domain:
        cookie.update(domain=domain, path="/")
    else:
        cookie["url"] = w.page.url
    try:
        await w.ctx.add_cookies([cookie])
    except Exception as e:
        raise FlowError("value", f"Couldn't set the cookie: {first_line(e)}")


async def do_cookies_delete(run: Run, _s: dict, p: dict) -> None:
    from urllib.parse import urlparse

    w = W(run)
    name = to_text(p.get("name")).strip()
    host = urlparse(w.page.url).hostname or ""

    def sent_here(domain: str) -> bool:      # the cookies this page's address is sent: its own host's and its parents'
        d = (domain or "").lstrip(".").lower()
        return bool(d) and (host == d or host.endswith("." + d))
    gone = [c for c in await w.ctx.cookies() if (not name or c["name"] == name) and sent_here(c.get("domain") or "")]
    for c in gone:                            # only these: the others are never touched, even for a moment
        await w.ctx.clear_cookies(name=c["name"], domain=c.get("domain"), path=c.get("path") or "/")


async def do_storage_get(run: Run, _s: dict, p: dict) -> None:
    _page, _hands, d = await W(run).tools()
    run.set_var(p.get("into") or "", await d.call("(k) => localStorage.getItem(k)", to_text(p.get("key"))))


async def do_storage_set(run: Run, _s: dict, p: dict) -> None:
    _page, _hands, d = await W(run).tools()
    await d.call("([k, v]) => localStorage.setItem(k, v)", [to_text(p.get("key")), to_text(p.get("value"))])


async def do_js(run: Run, _s: dict, p: dict) -> None:
    _page, _hands, d = await W(run).tools()
    args = {to_text(k): v for k, v in (p.get("args") or {}).items()}     # filled in already, like every field
    try:
        result = await run.until(d.call("async (args) => { " + to_text(p.get("code")) + "\n}", args, timeout=3600, again=False), limit=False)
    except domlib.PageChanged:
        run.log("The page changed while the script ran (it went to another address), so the script gives no result.", "info")
        result = None
    except (FlowError, Stopped):
        raise
    except Exception as e:
        raise FlowError("script", f"The script failed: {first_line(e)}")
    if p.get("into"):
        run.set_var(p["into"], result)


HANDLERS: dict[str, Handler] = {name[3:]: fn for name, fn in list(globals().items()) if name.startswith("do_") and callable(fn)}


async def run_flow(ctx: Any, profile: dict, state_dir: Path | str | None, engine: str, msg: dict, emit: Any, *,
                   persona: handslib.Persona | None = None, page: Any = None, phone: Any = None,
                   out: Any = None) -> tuple[Run, World]:
    """Builds the run for a `flow_run` command. The caller awaits `run.run()` and keeps `run` for flow_ctl."""
    from flow import CORE
    from logins import Logins

    flow = msg["flow"]
    fixed = {"profile": {"name": profile.get("name"), "id": profile.get("id"), "tags": [t.get("name") if isinstance(t, dict) else t for t in profile.get("tags") or []],
                         "notes": profile.get("notes") or ""},
             "run": {"id": msg.get("run_id"), "started": time.strftime("%Y-%m-%dT%H:%M:%S"),
                     # this profile's place among the run's profiles, so they can share out work (a scraper's addresses)
                     "index": int((msg.get("share") or {}).get("index") or 0), "of": int((msg.get("share") or {}).get("of") or 1)},
             "globals": msg.get("globals") or {},
             "logins": (logins := Logins(msg.get("logins"), msg.get("logins_error")))}
    world = World(ctx, profile, state_dir, engine=engine, store=msg.get("store"), globals_=msg.get("globals"),
                  downloads=msg.get("downloads"), pace=(flow.get("settings") or {}).get("pace") or "normal", persona=persona, page=page,
                  phone=phone)
    world.look_first = (flow.get("settings") or {}).get("look_first", True) is not False   # Flow settings → Look at each new page
    await world.start()
    world.ai = msg.get("ai") or None    # the Claude key and model for Ask AI steps, when the flow has one
    world.captcha = msg.get("captcha") or None   # Settings → Captcha, when a service is set up
    world.signup = msg.get("signup") or None     # the sign-up engine's settings, details, accounts and routes (signup.py)
    world.out = out                              # raw lines to the core (the sign-up engine's accounts: never redacted)
    world.run_id = msg.get("run_id")
    world.state_dir = state_dir
    values = {d["name"]: d.get("default") for d in flow.get("vars") or [] if d.get("name")}
    values.update(msg.get("vars") or {})
    secrets = [to_text(values.get(d["name"])) for d in flow.get("vars") or [] if d.get("type") == "secret" and values.get(d.get("name"))]
    secrets += logins.secrets()
    if world.ai and world.ai.get("key"):
        secrets.append(to_text(world.ai["key"]))   # never shown in a log or an error
    if world.ai:                                   # every other AI connection's key too (Settings → AI)
        secrets += [to_text(c.get("key")) for c in world.ai.get("connections") or [] if isinstance(c, dict) and c.get("key")]
    if world.captcha and world.captcha.get("key"):
        secrets.append(to_text(world.captcha["key"]))
    import ai_step
    import captcha
    import identity
    import phone as phonelib
    import signup
    run = Run(flow, handlers={**CORE, **HANDLERS, **phonelib.HANDLERS, **ai_step.HANDLERS, **captcha.HANDLERS, **identity.HANDLERS, **signup.HANDLERS}, emit=emit, flows=msg.get("flows") or {}, values=values, fixed=fixed, secrets=secrets,
              step_mode=msg.get("mode") == "step", from_step=msg.get("from_step"), world=world)
    world.run_stopping = lambda: run.stop_requested
    logins.keep_secret = run.keep_secret
    return run, world
