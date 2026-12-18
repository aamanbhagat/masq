"""Synchronizer: mirror a person's input from one profile (the main window) into others.

Main profile (`Leader`): a capture script runs in an *isolated world* on every page and frame,
so page scripts can't see it, and reports only trusted (real) input through a CDP binding that
exists only in that world. Followers (`Follower`) replay each action as browser-level input
(CDP Input events, which pages see as real input). Clicks aim at the same element when it can
be found, so they survive small layout differences; windows are sized like the main one so
coordinates match (when a window can't take the size, points are scaled to it). Tabs and
addresses are kept in step. Text from an input method (Chinese, Japanese...) is mirrored
as the text it commits, not key by key.

AliasMode Firefox has no CDP, and either side can be on it, with Chromium engines on the other (`leader()` and
`follower()` choose). As a main profile (`FirefoxLeader`) the same capture script runs in Playwright's sandbox of every
frame, which AliasMode Firefox keeps apart from the page, and its reports are read with a call that waits for them, as
the recorder's are (record.firefox_js). As a follower (`FirefoxFollower`) actions are replayed through Playwright's
mouse and keyboard, which Firefox delivers as real input, and clicked elements are found in that sandbox. Masq can't
size a Firefox window, so a Firefox follower scales points to its own page area when it differs from the main
window's; clicks in the top page still aim at their element. A Firefox window tells a made-up outer size (its
device's), so followers of a Firefox main window are sized to match its page area instead.

Not mirrored: input inside cross-site iframes' own processes is mirrored by position only,
drag-and-drop of files, and the browser's own UI (bookmarks, settings). Typing in the address bar
is mirrored as the resulting navigation. In a Firefox main window the script is in cross-site frames too, and Masq
adds where such a frame is (`FirefoxLeader.place`). A press inside any frame goes by its point, so a frame laid out
differently in a follower (another engine, another window size) can be missed. A Firefox follower can't press the
back and forward mouse buttons.
"""
from __future__ import annotations

import asyncio
import json
import random
import re
import string
import sys
from typing import Any, Callable
from urllib.parse import parse_qsl, urlparse


def _keys(page: Any, name: str) -> Callable[..., Any]:
    """Playwright's own keyboard call `name` ("down", "up", "insert_text") for tab `page`, from before an engine SDK
    could wrap it (hands.RAW, as flows use it): a key the main window pressed goes down here as it is, at once."""
    kb = page.keyboard
    try:
        import hands
        from playwright.async_api import Keyboard
        raw = hands.RAW.get(f"key_{name}")
        if raw is not None and isinstance(kb, Keyboard):
            return lambda *a: raw(kb, *a)
    except Exception:
        pass
    return getattr(kb, name)


def _said(e: BaseException) -> str:
    """An error for the runner's log: Playwright repeats the browser's command line, proxy login and all."""
    from runner import redact
    return redact(str(e))

WORLD = "masq-sync"
BINDING = "masqSync"
NAV_SETTLE_S = 2.5  # let a mirrored click navigate on its own before forcing the address
TAB_SETTLE_S = 2.0

# How the capture script reports. In Chromium, through the CDP binding, which a new document's world only gets a moment
# after the script runs: reports wait until it is there.
CDP_SEND = r"""
  if (window.__masqSyncInstalled) return;  // isolated-world global: invisible to the page
  window.__masqSyncInstalled = true;
  const q = []; let timer = 0;
  const flush = () => {
    timer = 0;
    if (typeof masqSync !== 'function') { timer = setTimeout(flush, 30); return; }
    while (q.length) masqSync(q.shift());
  };
  const send = (a) => { q.push(JSON.stringify(a)); if (!timer) flush(); };
  const placed = false;  // a frame from another site isn't reached here (it has a process of its own)"""


def sandbox_send(binding: str) -> str:
    """How the capture script reports in Firefox: through `binding`, made in the same sandbox just before it
    (record.firefox_js). A sandbox outlives a sync that stopped (Masq can't take its listeners off), so each sync has a
    binding of its own and only the newest one's script reports; one stopped (its binding gone) sends nothing, and
    nothing waits to be sent when a later sync starts."""
    return r"""
  const BIND = """ + json.dumps(binding) + r""";
  if (window.__masqSync === BIND) return;  // sandbox global: invisible to the page
  window.__masqSync = BIND;
  const send = (a) => { if (window.__masqSync === BIND && typeof window[BIND] === 'function') window[BIND](JSON.stringify(a)); };
  const placed = true;   // a frame from another site has the script too, and Masq adds where the frame is"""


def capture_js(send: str) -> str:
    """The capture script, reporting by `send` (CDP_SEND or sandbox_send)."""
    return CAPTURE_HEAD + send + CAPTURE_BODY


CAPTURE_HEAD = r"""
(() => {"""
CAPTURE_BODY = r"""
  const top = window === window.top;
  const offset = () => {  // this frame's position in the top-level viewport
    let x = 0, y = 0, w = window;
    try {
      while (w !== w.top) {
        const fe = w.frameElement; if (!fe) return null;
        const r = fe.getBoundingClientRect(); x += r.left + fe.clientLeft; y += r.top + fe.clientTop; w = w.parent;
      }
    } catch (e) { return null; }
    return [x, y];
  };
  const esc = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&');
  const path = (el) => {
    const parts = [];
    for (let e = el, i = 0; e && e.nodeType === 1 && i < 7; i++) {
      if (e.id && document.querySelectorAll('#' + esc(e.id)).length === 1) { parts.unshift('#' + esc(e.id)); break; }
      let s = e.localName;
      const tid = e.getAttribute('data-testid'), name = e.getAttribute('name');
      if (tid) s += '[data-testid="' + tid.replace(/"/g, '\\"') + '"]';
      else if (name) s += '[name="' + name.replace(/"/g, '\\"') + '"]';
      const p = e.parentElement;
      if (p) { const same = [...p.children].filter(c => c.localName === e.localName); if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(e) + 1) + ')'; }
      parts.unshift(s); e = p;
    }
    return parts.join(' > ');
  };
  const unique = (sel, el) => { try { return document.querySelector(sel) === el; } catch (x) { return false; } };
  const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  // A frame from another site can't tell where it is in the tab (its frame element is hidden from it). Where Masq
  // places such a frame itself (`placed`), its points go as the frame's own, marked `fr`.
  const at = (e) => {
    const o = offset(), round = (v) => Math.round(v * 10) / 10;
    if (!o && placed && !top) return { x: round(e.clientX), y: round(e.clientY), fr: 1 };
    return o ? { x: round(e.clientX + o[0]), y: round(e.clientY + o[1]) } : null;
  };
  const isSelect = (t) => t instanceof Element && !!t.closest('select');
  let lastMove = 0;
  addEventListener('mousemove', (e) => {
    if (!e.isTrusted) return;
    const now = performance.now(); if (now - lastMove < 25) return; lastMove = now;
    const p = at(e); if (p) send({ t: 'move', ...p, m: mods(e), bs: e.buttons });
  }, true);
  for (const type of ['mousedown', 'mouseup']) {
    addEventListener(type, (e) => {
      if (!e.isTrusted || isSelect(e.target)) return;  // native <select> menus are mirrored as the chosen value
      const p = at(e); if (!p) return;
      const a = { t: type === 'mousedown' ? 'down' : 'up', ...p, b: e.button, c: e.detail || 1, m: mods(e) };
      if (top && type === 'mousedown' && e.target instanceof Element) {
        const r = e.target.getBoundingClientRect(), sel = path(e.target);
        // Only a path that finds this element and no other: the 6th card's button would otherwise be found as the
        // 1st card's in followers. Without one they use the point.
        if (unique(sel, e.target)) {
          a.sel = sel;
          if (r.width && r.height) { a.rx = (e.clientX - r.left) / r.width; a.ry = (e.clientY - r.top) / r.height; }
        }
      }
      send(a);
    }, true);
  }
  addEventListener('wheel', (e) => {
    if (!e.isTrusted) return;
    // The distances first: Firefox gives a wheel's in lines (of its own height) to a script that asks how they're
    // measured before asking them, and in pixels otherwise.
    const dx = e.deltaX, dy = e.deltaY, k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    const p = at(e); if (p) send({ t: 'wheel', ...p, dx: dx * k, dy: dy * k, m: mods(e) });
  }, { capture: true, passive: true });
  // Keys pressed for an input method (Chinese, Japanese...) aren't mirrored one by one: the text it commits is, below.
  // A key whose press went to the input method keeps its release too (Enter that commits comes up after the end).
  const composing = new Set();
  for (const type of ['keydown', 'keyup']) {
    addEventListener(type, (e) => {
      if (!e.isTrusted) return;
      if (type === 'keydown' && (e.isComposing || e.key === 'Process' || e.keyCode === 229)) { composing.add(e.code); return; }
      if (type === 'keyup' && composing.delete(e.code)) return;
      if (e.isComposing || ['Process', 'Unidentified', 'Dead'].includes(e.key)) return;
      send({ t: 'key', d: type === 'keydown' ? 'down' : 'up', key: e.key, code: e.code });
    }, true);
  }
  addEventListener('compositionend', (e) => { if (e.isTrusted && e.data) send({ t: 'text', data: e.data }); }, true);
  addEventListener('change', (e) => {
    const el = e.target;
    if (e.isTrusted && top && el instanceof HTMLSelectElement) { const sel = path(el); if (unique(sel, el)) send({ t: 'select', sel, v: el.value }); }
  }, true);
  // The window's size, and its page area's: a follower whose window Masq can't size (Firefox) scales points by the page
  // area, and a Firefox main window's own size is made up (its device's), so followers are sized by its page area.
  if (top) addEventListener('resize', () => send({ t: 'resize', w: outerWidth, h: outerHeight, vw: innerWidth, vh: innerHeight }));
  // The window went to the back (Cmd+Tab): keys held then come up elsewhere, so the followers let go of theirs.
  // Not when the keyboard only moved into a frame of this page (the window still has it): a press there would lose
  // its button in followers.
  if (top) addEventListener('blur', () => setTimeout(() => { if (!document.hasFocus()) send({ t: 'blur' }); }, 0));
})();
"""
CAPTURE_JS = capture_js(CDP_SEND)

# Finds the element a click was aimed at and returns the matching point, or null.
FIND_JS = r"""
(([sel, rx, ry]) => {
  let el; try { el = document.querySelector(sel); } catch (e) { return null; }
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
  return { x: r.left + r.width * (rx ?? 0.5), y: r.top + r.height * (ry ?? 0.5) };
})
"""


# Query parts that differ between browsers on the same page (tracking, sessions, one-time tokens): a follower is never
# sent to the main profile's values of these, which would also tie the profiles together.
_OWN_NAMES = {"gclid", "fbclid", "msclkid", "yclid", "igshid", "dclid", "ref", "ref_src", "si", "spm", "sid", "sess", "session", "sessionid",
              "token", "auth", "sig", "signature", "nonce", "state", "code", "ts", "_t", "t", "timestamp", "cb", "rnd", "rand", "_",
              # search engines' own: Google's event ids and typing details, Bing's form and conversation ids
              "ei", "ved", "sa", "sca_esv", "sxsrf", "oq", "gs_lcrp", "gs_lp", "gs_ssp", "aqs", "sourceid", "client", "uact", "iflsig",
              "bih", "biw", "dpr", "sclient", "fbs", "sei", "ictx", "rlz", "form", "cvid", "pq", "sc", "qs", "sk", "sp", "ghc", "lq"}
_OWN_PREFIXES = ("utm_", "_ga", "_gl", "mc_", "pk_", "hsa_", "__hs")


def _query(u: Any) -> list[tuple[str, str]]:
    return sorted((k, v) for k, v in parse_qsl(u.query, keep_blank_values=True)
                  if k.lower() not in _OWN_NAMES and not k.lower().startswith(_OWN_PREFIXES) and not re.fullmatch(r"[A-Za-z0-9_.~-]{16,}", v))


def same_page(a: str, b: str) -> bool:
    """Same site, path and query, leaving out the query parts each browser has its own of. So a search for another
    word (?q=cats then ?q=dogs) is followed, while a session id or tracking tag never decides it."""
    ua, ub = urlparse(a), urlparse(b)
    return (ua.scheme, ua.netloc, ua.path.rstrip("/"), _query(ua)) == (ub.scheme, ub.netloc, ub.path.rstrip("/"), _query(ub))


def mirrorable(url: str) -> bool:
    return urlparse(url).scheme in ("http", "https")


async def window_size(ctx: Any, page: Any) -> dict | None:
    cdp = None
    try:
        cdp = await ctx.new_cdp_session(page)
        b = (await cdp.send("Browser.getWindowForTarget"))["bounds"]
        size = {"w": b["width"], "h": b["height"]}
        try:                            # and its page area, for followers whose windows Masq can't size (Firefox)
            size.update(page_area(await cdp.send("Page.getLayoutMetrics")))
        except Exception:
            pass
        return size
    except Exception:
        return None
    finally:
        if cdp is not None:             # also when asking failed: a session left open stays attached to the tab
            try:
                await cdp.detach()
            except Exception:
                pass


def page_area(metrics: dict) -> dict:
    """The page area's size from CDP's Page.getLayoutMetrics."""
    vp = metrics.get("cssLayoutViewport") or metrics.get("layoutViewport") or {}
    return {"vw": float(vp["clientWidth"]), "vh": float(vp["clientHeight"])}


class Leader:
    """Captures the person's input in the main profile."""

    def __init__(self, ctx: Any, emit: Callable[[dict], None]):
        self.ctx, self.emit = ctx, emit
        self.pages: list[Any] = []
        self.sessions: dict[Any, Any] = {}
        self.listening: list[tuple[Any, str, Any]] = []    # what is listened to on each tab, taken off at stop
        self.on = False

    def listen(self, page: Any, event: str, handler: Any) -> None:
        page.on(event, handler)
        self.listening.append((page, event, handler))

    def index(self, page: Any) -> int:
        return self.pages.index(page) if page in self.pages else -1

    def send(self, action: dict) -> None:
        if self.on:
            self.emit({"event": "sync", "action": action})

    async def start(self) -> dict:
        if not self.on:
            pages = [p for p in self.ctx.pages if not p.is_closed()]
            for page in pages:              # one that fails leaves this off, so the next start tries them all again
                await self.attach(page)
            self.pages = pages
            self.ctx.on("page", self.on_page)
            self.on = True
        return await self.state()

    async def state(self) -> dict:
        live = [p for p in self.pages if not p.is_closed()]
        return {"urls": [p.url for p in live], "window": await window_size(self.ctx, live[0]) if live else None}

    async def stop(self) -> None:
        self.on = False
        try:
            self.ctx.remove_listener("page", self.on_page)
        except Exception:
            pass
        for page, event, handler in self.listening:   # a later start listens again: never twice
            try:
                page.remove_listener(event, handler)
            except Exception:
                pass
        self.listening.clear()
        for cdp in list(self.sessions.values()):
            try:
                await cdp.detach()  # removes the binding and the per-document script
            except Exception:
                pass
        self.sessions.clear()

    async def attach(self, page: Any) -> None:
        if page in self.sessions:           # attached by an earlier start that didn't finish: once is enough
            return
        cdp = await self.ctx.new_cdp_session(page)
        self.sessions[page] = cdp
        try:
            await self._attach(page, cdp)
        except Exception:
            # Not half attached (a session without the tab's listeners): the next start tries this tab from scratch.
            if self.sessions.get(page) is cdp:
                self.sessions.pop(page, None)
            try:
                await cdp.detach()
            except Exception:
                pass
            raise

    async def _attach(self, page: Any, cdp: Any) -> None:
        def called(ev: dict) -> None:
            if ev.get("name") != BINDING:
                return
            try:
                action = json.loads(ev["payload"])
            except (ValueError, KeyError):
                return
            action["p"] = self.index(page)
            self.send(action)

        cdp.on("Runtime.bindingCalled", called)
        await cdp.send("Page.enable")  # needed for the per-document script to apply
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", {"source": CAPTURE_JS, "worldName": WORLD})
        tree = await cdp.send("Page.getFrameTree")
        stack = [tree["frameTree"]]
        while stack:  # the documents already open: install now
            node = stack.pop()
            stack.extend(node.get("childFrames") or [])
            try:
                w = await cdp.send("Page.createIsolatedWorld", {"frameId": node["frame"]["id"], "worldName": WORLD})
                await cdp.send("Runtime.evaluate", {"expression": CAPTURE_JS, "contextId": w["executionContextId"]})
            except Exception:
                pass
        await self.bind(page)
        # New documents get a new isolated world; the binding has to be added to it again. Frames that load after the
        # page's DOMContentLoaded (ads, sign-in and captcha frames) get it at their own navigation or the page's load.
        self.listen(page, "domcontentloaded", lambda _p: asyncio.ensure_future(self.bind(page)))
        self.listen(page, "load", lambda _p: asyncio.ensure_future(self.bind(page)))
        self.listen(page, "framenavigated", lambda f: self.navigated(page, f))
        self.listen(page, "close", lambda _p: self.on_close(page))

    def navigated(self, page: Any, frame: Any) -> None:
        if frame != page.main_frame:
            asyncio.ensure_future(self.bind(page))
        elif mirrorable(frame.url):
            self.send({"t": "nav", "url": frame.url, "p": self.index(page)})

    async def bind(self, page: Any) -> None:
        cdp = self.sessions.get(page)
        if cdp:
            try:
                await cdp.send("Runtime.addBinding", {"name": BINDING, "executionContextName": WORLD})
            except Exception:
                pass

    def on_page(self, page: Any) -> None:
        if not self.on:
            return
        self.pages.append(page)
        self.send({"t": "tab_open", "p": len(self.pages) - 1, "n": len(self.pages)})
        asyncio.ensure_future(self.attach(page))

    def on_close(self, page: Any) -> None:
        i = self.index(page)
        if i < 0:
            return
        self.pages.pop(i)
        self.sessions.pop(page, None)
        self.send({"t": "tab_close", "p": i})


# Keys that only change other keys: a Cmd release lets go of what went down under it, never of these.
MODIFIERS = {"Shift", "Control", "Alt", "AltGraph", "Meta", "OS", "Super", "Hyper", "Fn", "FnLock", "CapsLock", "NumLock",
             "ScrollLock", "Symbol", "SymbolLock"}
PACED = ("move", "wheel")   # sent at the spacing they came with, catching up faster when the follower is behind
BEHIND_S = 0.1
CATCH_UP = 0.5
MAX_WAIT_S = 1.0
SIZE_TRIES = 4              # a window manager may take a moment to apply a size (X11): look a few times
SIZE_WAIT_S = 0.1


class Follower:
    """Replays the main profile's actions, strictly in order."""

    BUTTONS = {0: "left", 1: "middle", 2: "right", 3: "back", 4: "forward"}
    BUTTON_BITS = {"left": 1, "right": 2, "middle": 4, "back": 8, "forward": 16}

    def __init__(self, ctx: Any):
        self.ctx = ctx
        self.queue: asyncio.Queue = asyncio.Queue()
        self.sessions: dict[Any, Any] = {}
        self.listening: list[tuple[Any, str, Any]] = []    # what is listened to on each tab, taken off at close
        self.pressed: set[str] = set()
        self.keys: dict[str, tuple[str, Any]] = {}  # keys held down, by code: the key and the tab it went down in
        self.under_meta: set[str] = set()       # held keys that went down while Cmd was held
        self.released: set[str] = set()         # keys let go of early: their own key-up, if it still comes, isn't sent again
        self.shift = (0.0, 0.0)  # offset from the element-aimed press, kept until release
        self.held_at: tuple[Any, float, float] | None = None   # the tab and point a button went down at
        self.want: dict[Any, str] = {}          # each tab's newest address from the main window
        self.settling: set[asyncio.Future] = set()
        self.scale = (1.0, 1.0)                 # main window's points to this one's, when the windows differ in size
        self.view: tuple[float, float] | None = None   # this window's page area then, to keep points inside it
        self.ending: asyncio.Future | None = None
        self.task = asyncio.ensure_future(self.run())

    def push(self, action: dict) -> None:
        self.queue.put_nowait(("apply", action, None, asyncio.get_event_loop().time()))

    async def align(self, state: dict) -> dict:
        loop = asyncio.get_event_loop()
        done: asyncio.Future = loop.create_future()
        self.queue.put_nowait(("align", state, done, loop.time()))
        return await done

    async def run(self) -> None:
        loop = asyncio.get_event_loop()
        last: tuple[float, float] | None = None     # when the previous action came, and when it was done
        while True:
            kind, payload, done, came = await self.queue.get()
            try:
                if kind == "align":
                    last = None
                    result = await self._align(payload)
                else:
                    try:
                        if last is not None:
                            await self.pace(payload, came, last)
                        result = await self.apply(payload)
                    finally:
                        last = (came, loop.time())
                if done:
                    done.set_result(result)
            except Exception as e:
                print(f"sync {kind} failed: {payload.get('t') if isinstance(payload, dict) else ''}: {_said(e)}", file=sys.stderr)
                if done and not done.done():
                    done.set_exception(e)

    async def pace(self, a: dict, came: float, last: tuple[float, float]) -> None:
        """Keeps the spacing the input came with: moves that waited behind a slow step (finding the element a press
        aims at, a new tab) aren't sent all at once. While behind, moves and wheel turns go at half their spacing until
        the follower is back in time; presses and keys keep theirs."""
        loop = asyncio.get_event_loop()
        gap = max(0.0, came - last[0])
        if a.get("t") in PACED and loop.time() - came > BEHIND_S:
            gap *= CATCH_UP
        wait = min(last[1] + gap - loop.time(), MAX_WAIT_S)
        if wait > 0:
            await asyncio.sleep(wait)

    def page(self, i: int) -> Any:
        pages = [p for p in self.ctx.pages if not p.is_closed()]
        return pages[i] if 0 <= i < len(pages) else None

    def listen(self, page: Any, event: str, handler: Any) -> None:
        page.on(event, handler)
        self.listening.append((page, event, handler))

    async def cdp(self, page: Any) -> Any:
        s = self.sessions.get(page)
        if s is None:
            s = await self.ctx.new_cdp_session(page)
            if page in self.sessions:           # another step opened one meanwhile: one per tab
                try:
                    await s.detach()
                except Exception:
                    pass
                return self.sessions[page]
            self.sessions[page] = s
            self.listen(page, "close", lambda _p: self.sessions.pop(page, None))
        return s

    async def resize(self, size: dict | None) -> None:
        if not size:
            return
        page = self.page(0)
        if page is None:
            return
        cdp = await self.cdp(page)
        win = await cdp.send("Browser.getWindowForTarget")
        if not size.get("w") or not size.get("h"):
            # Only the main window's page area is known (a Firefox one's: Firefox tells sites a made-up window size,
            # so it isn't asked for one). This window is sized so that its page area is the same: its own bars are added.
            try:
                area = page_area(await cdp.send("Page.getLayoutMetrics"))
                bars_w, bars_h = win["bounds"]["width"] - area["vw"], win["bounds"]["height"] - area["vh"]
                size = {"w": float(size["vw"]) + bars_w, "h": float(size["vh"]) + bars_h}
            except Exception:
                return                          # can't tell: the window stays as it is
        want_w, want_h = int(size["w"]), int(size["h"])
        await cdp.send("Browser.setWindowBounds", {"windowId": win["windowId"], "bounds": {"windowState": "normal"}})
        await cdp.send("Browser.setWindowBounds", {"windowId": win["windowId"], "bounds": {"width": want_w, "height": want_h}})
        self.scale, self.view = (1.0, 1.0), None
        got_w = got_h = 0.0
        for i in range(SIZE_TRIES):
            try:
                b = (await cdp.send("Browser.getWindowForTarget"))["bounds"]
                got_w, got_h = float(b["width"]), float(b["height"])
            except Exception:
                return                          # can't tell: points stay as they are
            if abs(got_w - want_w) <= 2 and abs(got_h - want_h) <= 2:
                return
            if i + 1 < SIZE_TRIES:
                await asyncio.sleep(SIZE_WAIT_S)
        if got_w <= 0 or got_h <= 0:
            return
        # The window didn't take the size (a smaller screen, a minimum size): the main window's points are scaled to
        # this one's page area and kept inside it. The browser's own bars are as tall in both, so the page areas differ by
        # what the windows do.
        try:
            m = await cdp.send("Page.getLayoutMetrics")
            vp = m.get("cssLayoutViewport") or m.get("layoutViewport") or {}
            vw, vh = float(vp["clientWidth"]), float(vp["clientHeight"])
        except Exception:
            vw = vh = 0.0
        if vw > 0 and vh > 0:
            main_w, main_h = vw + want_w - got_w, vh + want_h - got_h
            self.view = (vw, vh)
        else:
            vw, vh, main_w, main_h = got_w, got_h, float(want_w), float(want_h)
        self.scale = (vw / main_w if main_w > 0 else 1.0, vh / main_h if main_h > 0 else 1.0)

    def point(self, a: dict) -> tuple[float, float]:
        """The main window's point in this window."""
        x, y = float(a.get("x", 0)) * self.scale[0], float(a.get("y", 0)) * self.scale[1]
        if self.view:
            x, y = min(max(x, 0.0), self.view[0] - 1), min(max(y, 0.0), self.view[1] - 1)
        return x, y

    async def _align(self, state: dict) -> dict:
        """Matches the main profile's tabs, addresses and window size."""
        await self.resize(state.get("window"))
        urls = [u for u in state.get("urls") or []]
        while len([p for p in self.ctx.pages if not p.is_closed()]) < max(1, len(urls)):
            await self.ctx.new_page()
        pages = [p for p in self.ctx.pages if not p.is_closed()]
        for extra in pages[max(1, len(urls)):]:
            await extra.close()
        moved = 0
        for page, url in zip(pages, urls):
            if mirrorable(url) and not same_page(page.url, url):
                try:
                    await page.goto(url, wait_until="commit", timeout=30000)
                    moved += 1
                except Exception as e:
                    print(f"sync align: {url}: {_said(e)}", file=sys.stderr)
        return {"tabs": len(urls), "navigated": moved}

    async def apply(self, a: dict) -> None:
        t = a.get("t")
        if t == "resize":
            return await self.resize(a)
        if t == "tab_open":
            await asyncio.sleep(TAB_SETTLE_S)  # a mirrored click may already have opened it
            while len([p for p in self.ctx.pages if not p.is_closed()]) < int(a.get("n") or 0):
                await self.ctx.new_page()
            return
        page = self.page(int(a.get("p", 0)))
        if page is None:
            return
        if t == "tab_close":
            if len([p for p in self.ctx.pages if not p.is_closed()]) > 1:
                await page.close()
            return
        if t == "nav":
            self.want[page] = a["url"]
            task = asyncio.ensure_future(self.reconcile(page, a["url"]))
            self.settling.add(task)
            task.add_done_callback(self.settling.discard)
            return
        if t == "select":
            try:
                await page.select_option(a["sel"], a["v"], timeout=5000)
            except Exception as e:
                print(f"sync select: {_said(e)}", file=sys.stderr)
            return
        if t == "blur":
            await self.let_go()
            return
        if t == "key":
            await self.key(page, a)
            return
        if t == "text":                         # what an input method committed
            data = str(a.get("data") or "")
            if data:
                await _keys(page, "insert_text")(data)
            return
        x, y = self.point(a)
        mods = int(a.get("m") or 0)
        if t == "move":
            dx, dy = self.shift if self.pressed else (0.0, 0.0)
            await self.mouse(page, "mouseMoved", x + dx, y + dy, mods)
        elif t in ("down", "up"):
            button = self.BUTTONS.get(int(a.get("b", 0)), "left")
            if t == "down":
                self.shift = (0.0, 0.0)
                if a.get("sel"):
                    hit = await self.find(page, a["sel"], a.get("rx"), a.get("ry"))
                    if hit:
                        self.shift = (hit["x"] - x, hit["y"] - y)
                self.pressed.add(button)
            else:
                self.pressed.discard(button)    # a release reports the buttons still down, as a real one does
            dx, dy = self.shift
            self.held_at = (page, x + dx, y + dy) if self.pressed else None
            await self.mouse(page, "mousePressed" if t == "down" else "mouseReleased", x + dx, y + dy, mods,
                             button=button, count=int(a.get("c") or 1))
        elif t == "wheel":
            await self.wheel(page, x, y, mods, float(a.get("dx", 0)), float(a.get("dy", 0)))

    async def mouse(self, page: Any, kind: str, x: float, y: float, mods: int, *, button: str = "none", count: int = 1) -> None:
        """A mouse move, press or release at a point of tab `page`, as browser input. The buttons it reports held are
        the ones held after it, as a real one's are."""
        cdp = await self.cdp(page)
        buttons = sum(self.BUTTON_BITS[b] for b in self.pressed)
        if kind == "mouseMoved":
            await cdp.send("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "modifiers": mods, "buttons": buttons,
                                                       "button": next(iter(self.pressed), "none")})
            return
        await cdp.send("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": button, "clickCount": count,
                                                   "modifiers": mods, "buttons": buttons,
                                                   **({"force": 0.5} if kind == "mousePressed" else {})})

    async def wheel(self, page: Any, x: float, y: float, mods: int, dx: float, dy: float) -> None:
        cdp = await self.cdp(page)
        await cdp.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "modifiers": mods, "deltaX": dx, "deltaY": dy})

    async def lift(self, page: Any, x: float, y: float, button: str) -> None:
        """A button held when the sync lost the keyboard or ended comes up where it went down."""
        cdp = await self.cdp(page)
        await cdp.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": button, "clickCount": 1})

    def holding(self, *names: str) -> bool:
        return any(key in names for key, _page in self.keys.values())

    async def key(self, page: Any, a: dict) -> None:
        key = str(a.get("key") or "")
        code = str(a.get("code") or "") or key  # by code: Shift let go first turns the "A" that went down into an "a"
        if a.get("d") == "down":
            self.released.discard(code)
            self.keys[code] = (key, page)       # before it is sent: a sync that ends with the key on its way down lets go of it too
            try:
                await _keys(page, "down")(key)
            except Exception:
                self.keys.pop(code, None)
                # A letter the US layout lacks (é, ü, й): typed as text, unless it is part of a shortcut.
                if len(key) == 1 and not self.holding("Control", "Meta", "Alt"):
                    try:
                        await _keys(page, "insert_text")(key)
                    except Exception:
                        pass
                return
            if key == "Meta":                   # a letter already down and let go under Cmd sends no key-up either
                self.under_meta.update(c for c, (k, _p) in self.keys.items() if k not in MODIFIERS)
            elif key not in MODIFIERS and self.holding("Meta"):
                self.under_meta.add(code)
            return
        held = self.keys.pop(code, None)
        self.under_meta.discard(code)
        if held is None and code in self.released:  # let go of already, by the Cmd release or a blur
            self.released.discard(code)
            return
        if key == "Meta":
            # A Mac sends no key-up for a letter while Cmd is held (Cmd+C): the letter would stay down here. It comes up
            # now, before Cmd, as it did on the person's keyboard.
            for c in list(self.under_meta):
                k = self.keys.pop(c, None)
                if k:
                    try:
                        await _keys(k[1], "up")(k[0])
                    except Exception:
                        pass
                    self.released.add(c)
            self.under_meta.clear()
        try:
            # In the tab it went down in: a tab's keyboard keeps its own modifiers.
            await _keys(held[1] if held else page, "up")(held[0] if held else key)
        except Exception:
            pass

    async def find(self, page: Any, sel: str, rx: Any, ry: Any) -> dict | None:
        """The element the main profile clicked, looked up in an isolated world (not the page's)."""
        try:
            cdp = await self.cdp(page)
            tree = await cdp.send("Page.getFrameTree")
            w = await cdp.send("Page.createIsolatedWorld", {"frameId": tree["frameTree"]["frame"]["id"], "worldName": "masq-find"})
            r = await cdp.send("Runtime.callFunctionOn", {"functionDeclaration": FIND_JS, "executionContextId": w["executionContextId"],
                                                          "arguments": [{"value": [sel, rx, ry]}], "returnByValue": True})
            return (r.get("result") or {}).get("value")
        except Exception:
            return None

    async def reconcile(self, page: Any, url: str) -> None:
        """If the follower didn't end up on the same page by itself, take it there."""
        await asyncio.sleep(NAV_SETTLE_S)
        if self.want.get(page) != url:          # the main window has gone on since: only the newest address counts
            return
        if not page.is_closed() and not same_page(page.url, url):
            try:
                await page.goto(url, wait_until="commit", timeout=30000)
            except Exception as e:
                print(f"sync nav: {url}: {_said(e)}", file=sys.stderr)

    async def let_go(self) -> None:
        """Every key and button this follower holds comes up (the main window lost the keyboard, or the sync ended):
        a Cmd left down would turn every later letter into a shortcut."""
        for code, (key, page) in list(self.keys.items()):
            try:
                await _keys(page, "up")(key)
            except Exception:
                pass
            self.released.add(code)
        self.keys.clear()
        self.under_meta.clear()
        page, x, y = self.held_at or (self.page(0), 0.0, 0.0)     # where and in which tab it went down
        for button in list(self.pressed):
            try:
                await self.lift(page, x, y, button)
            except Exception:
                pass
        self.pressed.clear()
        self.held_at = None

    def close(self) -> None:
        self.task.cancel()
        for task in list(self.settling):        # a follower released isn't sent anywhere afterwards
            task.cancel()
        while not self.queue.empty():           # an align still waiting gets an answer, not silence
            _kind, _payload, done, _came = self.queue.get_nowait()
            if done is not None and not done.done():
                done.set_exception(RuntimeError("The sync ended."))
        self.ending = asyncio.ensure_future(self._end())

    async def _end(self) -> None:
        """Lets go of what is held, then leaves the tabs: no listener or CDP session stays behind."""
        if self.keys or self.pressed:
            await self.let_go()
        for page, event, handler in self.listening:
            try:
                page.remove_listener(event, handler)
            except Exception:
                pass
        self.listening.clear()
        for s in list(self.sessions.values()):
            try:
                await s.detach()
            except Exception:
                pass
        self.sessions.clear()


# ---------------------------------------------------------------------------
# AliasMode Firefox: no CDP
# ---------------------------------------------------------------------------

# A window's page area, read in the sandbox (the page's own scripts can't see the call). Not its outer size: AliasMode
# Firefox tells sites (and Masq) the made-up window of its device there, not the real one.
SIZE_JS = "(() => ({ vw: innerWidth, vh: innerHeight }))()"
READ_FRAMES = 60            # the most frames of one tab whose reports are read (a page of ads can have many)
REMEASURE_S = 1.0           # how often a Firefox follower looks at its own page area again (the person may resize it)


def is_firefox(ctx: Any) -> bool:
    import record
    return record.is_firefox(ctx)


def leader(ctx: Any, emit: Callable[[dict], None]) -> "Leader":
    """The main profile's side of a sync, for its engine."""
    return FirefoxLeader(ctx, emit) if is_firefox(ctx) else Leader(ctx, emit)


def follower(ctx: Any) -> "Follower":
    """A follower's side of a sync, for its engine."""
    return FirefoxFollower(ctx) if is_firefox(ctx) else Follower(ctx)


async def sandbox_size(page: Any) -> dict | None:
    """A Firefox tab's page area: {"vw", "vh"}."""
    try:
        got = await asyncio.wait_for(page.main_frame.evaluate(SIZE_JS), 5)
        return {k: float(got[k]) for k in ("vw", "vh")}
    except Exception:
        return None


class FirefoxLeader(Leader):
    """Captures the person's input in a main profile on AliasMode Firefox. The capture script runs in Playwright's
    sandbox of every frame, which AliasMode Firefox keeps apart from the page (its globals, listeners and calls aren't
    the page's), as the recorder's does there (record.firefox_js). Its reports wait in a queue there, read by a call
    that answers as soon as there is something in it: one reader per frame, following it from document to document
    and putting the script in each."""

    def __init__(self, ctx: Any, emit: Callable[[dict], None]):
        super().__init__(ctx, emit)
        import record
        self.binding = f"{BINDING}_{''.join(random.choices(string.ascii_lowercase + string.digits, k=8))}"
        self.script = record.firefox_js(self.binding, capture_js(sandbox_send(self.binding)))
        self.poll_js = "(() => { const p = window[" + json.dumps(self.binding + "_poll") + "]; return typeof p === 'function' ? p() : 'none'; })()"
        self.polling: set = set()           # the frames whose reports are being read
        self.tasks: set = set()

    async def state(self) -> dict:
        live = [p for p in self.pages if not p.is_closed()]
        return {"urls": [p.url for p in live], "window": await sandbox_size(live[0]) if live else None}

    async def attach(self, page: Any) -> None:
        if page in self.sessions:
            return
        self.sessions[page] = None          # attached (there is no CDP session to keep)
        self.listen(page, "frameattached", lambda f: self.read(page, f))
        self.listen(page, "framenavigated", lambda f: self.navigated(page, f))
        self.listen(page, "close", lambda _p: self.on_close(page))
        await asyncio.gather(*(self.install(f) for f in page.frames))    # the documents open now, before anything is done
        for f in page.frames:
            self.read(page, f)

    def navigated(self, page: Any, frame: Any) -> None:
        self.read(page, frame)
        super().navigated(page, frame)

    async def install(self, frame: Any) -> bool:
        try:
            await asyncio.wait_for(frame.evaluate(self.script), 5)
            return True
        except Exception:
            return False

    def read(self, page: Any, frame: Any) -> None:
        if page not in self.sessions or frame in self.polling or page.is_closed() or len(self.polling) >= READ_FRAMES * max(1, len(self.sessions)):
            return
        self.polling.add(frame)
        task = asyncio.ensure_future(self.read_loop(page, frame))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def read_loop(self, page: Any, frame: Any) -> None:
        """Reads one frame's reports for as long as the sync and the frame last."""
        import record

        async def take(got: list) -> None:
            place = None
            for payload in got:
                try:
                    action = json.loads(payload)
                except (ValueError, TypeError):
                    continue
                if not isinstance(action, dict):
                    continue
                if action.get("t") == "resize":
                    action.pop("w", None)        # the made-up window of the device (see SIZE_JS): its page area is real
                    action.pop("h", None)
                if action.pop("fr", None):       # a point in a frame from another site: where that frame is is added
                    if place is None:
                        place = await self.place(frame) or ()
                    if not place:
                        continue                 # can't tell where it is: left out
                    action["x"], action["y"] = action["x"] + place[0], action["y"] + place[1]
                action["p"] = self.index(page)
                self.send(action)
        try:
            await record.read_frame(frame, self.poll_js, lambda: self.install(frame),
                                    lambda: page in self.sessions and not page.is_closed(), take)
        finally:
            self.polling.discard(frame)

    async def place(self, frame: Any) -> tuple[float, float] | None:
        """Where the inside of `frame` starts in its tab, for a frame from another site, which can't tell itself. Read at
        most once per batch of its reports: it can move (the page scrolls)."""
        el = None
        try:
            el = await frame.frame_element()
            box = await el.bounding_box()
            edge = await el.evaluate("(e) => [e.clientLeft, e.clientTop]")     # in the sandbox, as every call here
            return (box["x"] + edge[0], box["y"] + edge[1]) if box else None
        except Exception:
            return None
        finally:
            if el is not None:
                try:
                    await el.dispose()
                except Exception:
                    pass

    async def stop(self) -> None:
        self.on = False
        # The script goes quiet in every frame (its binding is taken away) and a waiting read answers.
        stop = "(() => { const s = window[" + json.dumps(self.binding + "_stop") + "]; if (typeof s === 'function') s(); })()"
        frames = [f for p in self.sessions if not p.is_closed() for f in p.frames if not f.is_detached()]
        # The readers end first, so none puts the script in a document after the stop took it out (a page that was
        # going to another address as the sync stopped).
        self.sessions.clear()
        tasks = list(self.tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.gather(*(asyncio.wait_for(f.evaluate(stop), 2) for f in frames), return_exceptions=True)
        self.tasks.clear()
        self.polling.clear()
        await super().stop()


def _raw(name: str) -> Callable[..., Any]:
    """Playwright's own mouse call `name` ("mouse_move"...), from before an engine SDK could wrap it (hands.RAW), as
    flows use it."""
    try:
        import hands
        if name in hands.RAW:
            return hands.RAW[name]
    except Exception:
        pass
    from playwright.async_api import Mouse
    return Mouse.__dict__[name.split("_", 1)[1]]


class FirefoxFollower(Follower):
    """Replays the main profile's actions in a follower on AliasMode Firefox, through Playwright's mouse and keyboard,
    which Firefox delivers as real input (no CDP). Elements are found in Playwright's sandbox of the page. Masq can't
    size a Firefox window, so the main window's points are scaled to this one's page area when the two differ."""

    BUTTONS_SENT = ("left", "right", "middle")   # Playwright's Firefox mouse has no back and forward buttons

    def __init__(self, ctx: Any):
        super().__init__(ctx)
        self.at: dict[Any, tuple[float, float]] = {}    # where each tab's mouse is
        self.main: tuple[float, float] | None = None    # the main window's page area, when known
        self.measured = 0.0                             # when this window's own page area was last looked at

    async def resize(self, size: dict | None) -> None:
        if not size:
            return
        self.main = (float(size["vw"]), float(size["vh"])) if size.get("vw") and size.get("vh") else None
        await self.fit()

    async def fit(self) -> None:
        """Scales the main window's points to this window's page area, as it is now."""
        page = self.page(0)
        if page is None:
            return
        own = await sandbox_size(page)
        self.measured = asyncio.get_event_loop().time()
        if not own or own["vw"] <= 0 or own["vh"] <= 0:
            return                              # can't tell: points stay as they are
        self.scale, self.view = (1.0, 1.0), None
        if self.main is None:
            return                              # the main window's page area isn't known: points stay as they are
        main_w, main_h = self.main
        if abs(main_w - own["vw"]) <= 2 and abs(main_h - own["vh"]) <= 2:
            return
        self.view = (own["vw"], own["vh"])
        self.scale = (own["vw"] / main_w if main_w > 0 else 1.0, own["vh"] / main_h if main_h > 0 else 1.0)

    async def apply(self, a: dict) -> None:
        # The person may resize this window (Masq can't): its page area is looked at again now and then, before a
        # point is placed in it.
        if a.get("t") in ("move", "down", "up", "wheel") and self.main is not None \
                and asyncio.get_event_loop().time() - self.measured >= REMEASURE_S:
            await self.fit()
        return await super().apply(a)

    async def to(self, page: Any, x: float, y: float) -> None:
        if self.at.get(page) != (x, y):
            await _raw("mouse_move")(page.mouse, x, y)
            self.at[page] = (x, y)

    async def mouse(self, page: Any, kind: str, x: float, y: float, mods: int, *, button: str = "none", count: int = 1) -> None:
        # Modifiers come from the keys this tab's keyboard holds, which are the main window's (mirrored as keys).
        if kind == "mouseMoved":
            await _raw("mouse_move")(page.mouse, x, y)
            self.at[page] = (x, y)
            return
        if button not in self.BUTTONS_SENT:
            return
        await self.to(page, x, y)               # a press goes where the mouse is: it goes to the point first
        await _raw("mouse_down" if kind == "mousePressed" else "mouse_up")(page.mouse, button=button, click_count=count)

    async def wheel(self, page: Any, x: float, y: float, mods: int, dx: float, dy: float) -> None:
        await self.to(page, x, y)
        await _raw("mouse_wheel")(page.mouse, dx, dy)

    async def lift(self, page: Any, x: float, y: float, button: str) -> None:
        if button in self.BUTTONS_SENT:
            await self.to(page, x, y)
            await _raw("mouse_up")(page.mouse, button=button)

    async def find(self, page: Any, sel: str, rx: Any, ry: Any) -> dict | None:
        """The element the main profile clicked, looked up in Playwright's sandbox (not the page's world)."""
        try:
            return await asyncio.wait_for(page.main_frame.evaluate(FIND_JS, [sel, rx, ry]), 5)
        except Exception:
            return None
