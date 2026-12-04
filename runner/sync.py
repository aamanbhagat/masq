"""Synchronizer: mirror a person's input from one profile (the main window) into others.

Main profile (`Leader`): a capture script runs in an *isolated world* on every page and frame,
so page scripts can't see it, and reports only trusted (real) input through a CDP binding that
exists only in that world. Followers (`Follower`) replay each action as browser-level input
(CDP Input events, which pages see as real input). Clicks aim at the same element when it can
be found, so they survive small layout differences; windows are sized like the main one so
coordinates match. Tabs and addresses are kept in step.

Not mirrored: input inside cross-site iframes' own processes is mirrored by position only, IME
composition (e.g. Chinese/Japanese input methods), drag-and-drop of files, and the browser's own
UI (bookmarks, settings). Typing in the address bar is mirrored as the resulting navigation.
"""
from __future__ import annotations

import asyncio
import json
import re
import sys
from typing import Any, Callable
from urllib.parse import parse_qsl, urlparse

WORLD = "masq-sync"
BINDING = "masqSync"
NAV_SETTLE_S = 2.5  # let a mirrored click navigate on its own before forcing the address
TAB_SETTLE_S = 2.0

CAPTURE_JS = r"""
(() => {
  if (window.__masqSyncInstalled) return;  // isolated-world global: invisible to the page
  window.__masqSyncInstalled = true;
  const q = []; let timer = 0;
  const flush = () => {
    timer = 0;
    if (typeof masqSync !== 'function') { timer = setTimeout(flush, 30); return; }
    while (q.length) masqSync(q.shift());
  };
  const send = (a) => { q.push(JSON.stringify(a)); if (!timer) flush(); };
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
  const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  const at = (e) => { const o = offset(); return o ? { x: Math.round((e.clientX + o[0]) * 10) / 10, y: Math.round((e.clientY + o[1]) * 10) / 10 } : null; };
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
        const r = e.target.getBoundingClientRect();
        a.sel = path(e.target);
        if (r.width && r.height) { a.rx = (e.clientX - r.left) / r.width; a.ry = (e.clientY - r.top) / r.height; }
      }
      send(a);
    }, true);
  }
  addEventListener('wheel', (e) => {
    if (!e.isTrusted) return;
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    const p = at(e); if (p) send({ t: 'wheel', ...p, dx: e.deltaX * k, dy: e.deltaY * k, m: mods(e) });
  }, { capture: true, passive: true });
  for (const type of ['keydown', 'keyup']) {
    addEventListener(type, (e) => {
      if (!e.isTrusted || e.isComposing || ['Process', 'Unidentified', 'Dead'].includes(e.key)) return;
      send({ t: 'key', d: type === 'keydown' ? 'down' : 'up', key: e.key, code: e.code });
    }, true);
  }
  addEventListener('change', (e) => {
    const el = e.target;
    if (e.isTrusted && top && el instanceof HTMLSelectElement) send({ t: 'select', sel: path(el), v: el.value });
  }, true);
  if (top) addEventListener('resize', () => send({ t: 'resize', w: outerWidth, h: outerHeight }));
  // The window went to the back (Cmd+Tab): keys held then come up elsewhere, so the followers let go of theirs.
  if (top) addEventListener('blur', () => send({ t: 'blur' }));
})();
"""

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
    try:
        cdp = await ctx.new_cdp_session(page)
        win = await cdp.send("Browser.getWindowForTarget")
        b = win["bounds"]
        await cdp.detach()
        return {"w": b["width"], "h": b["height"]}
    except Exception:
        return None


class Leader:
    """Captures the person's input in the main profile."""

    def __init__(self, ctx: Any, emit: Callable[[dict], None]):
        self.ctx, self.emit = ctx, emit
        self.pages: list[Any] = []
        self.sessions: dict[Any, Any] = {}
        self.on = False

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
        # New documents get a new isolated world; the binding has to be added to it again.
        page.on("domcontentloaded", lambda _p: asyncio.ensure_future(self.bind(page)))
        page.on("framenavigated", lambda f: f == page.main_frame and mirrorable(f.url) and self.send({"t": "nav", "url": f.url, "p": self.index(page)}))
        page.on("close", lambda _p: self.on_close(page))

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


class Follower:
    """Replays the main profile's actions, strictly in order."""

    BUTTONS = {0: "left", 1: "middle", 2: "right"}
    BUTTON_BITS = {"left": 1, "right": 2, "middle": 4}

    def __init__(self, ctx: Any):
        self.ctx = ctx
        self.queue: asyncio.Queue = asyncio.Queue()
        self.sessions: dict[Any, Any] = {}
        self.pressed: set[str] = set()
        self.keys: dict[str, Any] = {}  # keys held down, and the tab they went down in
        self.shift = (0.0, 0.0)  # offset from the element-aimed press, kept until release
        self.task = asyncio.ensure_future(self.run())

    def push(self, action: dict) -> None:
        self.queue.put_nowait(("apply", action, None))

    async def align(self, state: dict) -> dict:
        done: asyncio.Future = asyncio.get_event_loop().create_future()
        self.queue.put_nowait(("align", state, done))
        return await done

    async def run(self) -> None:
        while True:
            kind, payload, done = await self.queue.get()
            try:
                result = await (self._align(payload) if kind == "align" else self.apply(payload))
                if done:
                    done.set_result(result)
            except Exception as e:
                print(f"sync {kind} failed: {payload.get('t') if isinstance(payload, dict) else ''}: {e}", file=sys.stderr)
                if done and not done.done():
                    done.set_exception(e)

    def page(self, i: int) -> Any:
        pages = [p for p in self.ctx.pages if not p.is_closed()]
        return pages[i] if 0 <= i < len(pages) else None

    async def cdp(self, page: Any) -> Any:
        s = self.sessions.get(page)
        if s is None:
            s = self.sessions[page] = await self.ctx.new_cdp_session(page)
            page.on("close", lambda _p: self.sessions.pop(page, None))
        return s

    async def resize(self, size: dict | None) -> None:
        if not size:
            return
        page = self.page(0)
        if page is None:
            return
        cdp = await self.cdp(page)
        win = await cdp.send("Browser.getWindowForTarget")
        await cdp.send("Browser.setWindowBounds", {"windowId": win["windowId"], "bounds": {"windowState": "normal"}})
        await cdp.send("Browser.setWindowBounds", {"windowId": win["windowId"], "bounds": {"width": int(size["w"]), "height": int(size["h"])}})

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
                    print(f"sync align: {url}: {e}", file=sys.stderr)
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
            asyncio.ensure_future(self.reconcile(page, a["url"]))
            return
        if t == "select":
            try:
                await page.select_option(a["sel"], a["v"], timeout=5000)
            except Exception as e:
                print(f"sync select: {e}", file=sys.stderr)
            return
        if t == "blur":
            await self.let_go()
            return
        if t == "key":
            try:
                if a.get("d") == "down":
                    await page.keyboard.down(a["key"])
                    self.keys[a["key"]] = page
                else:
                    await page.keyboard.up(a["key"])
                    self.keys.pop(a["key"], None)
            except Exception:
                pass  # a key this layout can't produce
            return
        cdp = await self.cdp(page)
        x, y = float(a.get("x", 0)), float(a.get("y", 0))
        mods = int(a.get("m") or 0)
        if t == "move":
            dx, dy = self.shift if self.pressed else (0.0, 0.0)
            await cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x + dx, "y": y + dy, "modifiers": mods,
                                                       "buttons": sum(self.BUTTON_BITS[b] for b in self.pressed),
                                                       "button": next(iter(self.pressed), "none")})
        elif t in ("down", "up"):
            button = self.BUTTONS.get(int(a.get("b", 0)), "left")
            if t == "down":
                self.shift = (0.0, 0.0)
                if a.get("sel"):
                    hit = await self.find(page, a["sel"], a.get("rx"), a.get("ry"))
                    if hit:
                        self.shift = (hit["x"] - x, hit["y"] - y)
                self.pressed.add(button)
            dx, dy = self.shift
            await cdp.send("Input.dispatchMouseEvent", {"type": "mousePressed" if t == "down" else "mouseReleased",
                                                       "x": x + dx, "y": y + dy, "button": button,
                                                       "clickCount": int(a.get("c") or 1), "modifiers": mods,
                                                       "buttons": sum(self.BUTTON_BITS[b] for b in self.pressed)})
            if t == "up":
                self.pressed.discard(button)
        elif t == "wheel":
            await cdp.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "modifiers": mods,
                                                       "deltaX": float(a.get("dx", 0)), "deltaY": float(a.get("dy", 0))})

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
        if not page.is_closed() and not same_page(page.url, url):
            try:
                await page.goto(url, wait_until="commit", timeout=30000)
            except Exception as e:
                print(f"sync nav: {url}: {e}", file=sys.stderr)

    async def let_go(self) -> None:
        """Every key and button this follower holds comes up (the main window lost the keyboard, or the sync ended):
        a Cmd left down would turn every later letter into a shortcut."""
        for key, page in list(self.keys.items()):
            try:
                await page.keyboard.up(key)
            except Exception:
                pass
        self.keys.clear()
        page = self.page(0)
        for button in list(self.pressed):
            try:
                cdp = await self.cdp(page)
                await cdp.send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": 0, "y": 0, "button": button, "clickCount": 1})
            except Exception:
                pass
        self.pressed.clear()

    def close(self) -> None:
        self.task.cancel()
        while not self.queue.empty():           # an align still waiting gets an answer, not silence
            _kind, _payload, done = self.queue.get_nowait()
            if done is not None and not done.done():
                done.set_exception(RuntimeError("The sync ended."))
        if self.keys or self.pressed:
            asyncio.ensure_future(self.let_go())
