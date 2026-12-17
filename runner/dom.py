"""Finding and inspecting page elements for flows, without the page being able to tell.

Elements are found with Playwright's locators, whose queries run in Playwright's own script world.
Anything else Masq needs to ask a page (what is under a point, where the real pointer is, the frame
clock, a flow's Run JavaScript step) runs in a separate isolated world of ours: page scripts can't see
it, and it can't see changes they made to built-in functions. Nothing here runs in the page's world.
"""
from __future__ import annotations

import asyncio
import fnmatch
import json
from typing import Any

WORLD = "masq-flow"

# Installed in our world in every document: remembers where the person's real pointer last was, and every field that
# was a password field while Masq looked (record.DESCRIBE_JS's __masqSecrets): one a "show password" button has made
# a text field since is still a secret, so its value is never read out (look.py, for the AI).
TRACK_FN = """() => { if (window.__masqTrack) return; window.__masqTrack = { x: null, y: null, t: 0 };
  addEventListener('mousemove', (e) => { if (e.isTrusted) { window.__masqTrack.x = e.clientX; window.__masqTrack.y = e.clientY; window.__masqTrack.t = e.timeStamp; } }, { capture: true, passive: true });
  const secrets = window.__masqSecrets || (window.__masqSecrets = new WeakSet());
  const mark = () => { try { for (const el of document.querySelectorAll('input[type=password]')) secrets.add(el); } catch (x) {} };
  mark();
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mark, { once: true });
  // Before a click (the "show" button) or a key does anything, and when a field's type changes: the fields as they were.
  for (const t of ['pointerdown', 'keydown', 'focusin']) addEventListener(t, mark, { capture: true, passive: true });
  try {
    new MutationObserver((list) => { for (const m of list) if (m.oldValue && m.oldValue.toLowerCase() === 'password') secrets.add(m.target); })
      .observe(document, { attributes: true, attributeFilter: ['type'], attributeOldValue: true, subtree: true });
  } catch (x) {}
}"""

# A path from the document root to an element that Playwright's CSS engine resolves to the same node
# (">>" steps into a shadow tree), so what our world looked at can be pressed through a locator.
PATH_FN = """(el) => {
  const chain = (from) => { const parts = []; let e = from;
    for (; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      let i = 1; for (let s = e.previousElementSibling; s; s = s.previousElementSibling) i++;
      parts.unshift(e.localName.replace(/[^a-z0-9-]/gi, '\\\\$&') + ':nth-child(' + i + ')');
      if (!e.parentElement) break; }
    return [parts.join(' > '), e && e !== document.documentElement && !e.parentElement && e.getRootNode().host || null]; };
  const segments = []; let node = el;
  for (let k = 0; k < 8 && node; k++) { const [seg, host] = chain(node); segments.unshift(seg); node = host; }
  return 'html > ' + segments.join(' >> '); }"""

# The element at a point, with its path.
HIT_JS = """([x, y]) => { let el = document.elementFromPoint(x, y); if (!el) return null;
  for (let k = 0; k < 8 && el.shadowRoot; k++) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  const text = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
  return { path: (""" + PATH_FN + """)(el), what: el.localName + (el.id ? '#' + el.id : '') + (text ? ' "' + text + '"' : '') }; }"""

POINTER_JS = "() => window.__masqTrack && window.__masqTrack.x !== null ? [window.__masqTrack.x, window.__masqTrack.y] : null"
VIEW_JS = "() => [innerWidth, innerHeight, devicePixelRatio, scrollX, scrollY, document.documentElement.scrollHeight]"


def _raw() -> dict[str, Any]:
    """Playwright's own locator reads, kept from before any SDK wraps them (their versions add delays)."""
    from playwright.async_api import Locator

    names = ("bounding_box", "count", "inner_text", "text_content", "get_attribute", "input_value", "is_visible", "is_enabled",
             "is_checked", "is_editable", "all_inner_texts", "inner_html", "screenshot", "scroll_into_view_if_needed", "select_option",
             "set_input_files", "evaluate", "fill")
    return {n: Locator.__dict__[n] for n in names}


try:
    RAW = _raw()
except Exception:   # pragma: no cover - no Playwright (pure tests)
    RAW = {}


class PageChanged(Exception):
    """The document went away while a script ran in it (it navigated). The script ran; it just has no result."""


def _went(error: str) -> bool:
    """The browser's word that the document a script ran in went away meanwhile (it navigated or closed)."""
    e = error.lower()
    return "context was destroyed" in e or "inspected target navigated or closed" in e


class Covered(Exception):
    """Something else is on top of the element at the point about to be pressed."""

    def __init__(self, what: str):
        super().__init__(what)
        self.what = what


class Dom:
    """One page's isolated world, plus target lookup."""

    def __init__(self, ctx: Any, page: Any, engine: str):
        self.ctx, self.page, self.engine = ctx, page, engine
        self.chromium = engine != "aliasmode-firefox"
        self.cdp: Any = None
        self.world: int | None = None

    async def start(self) -> None:
        if not self.chromium:
            try:
                await self.call(TRACK_FN)    # the document open now (Playwright's sandbox: a new document starts without it)
            except Exception:
                pass
            return
        if self.cdp is not None:
            return
        self.cdp = await self.ctx.new_cdp_session(self.page)
        await self.cdp.send("Page.enable")   # needed for the per-document script to apply
        await self.cdp.send("Page.addScriptToEvaluateOnNewDocument", {"source": f"({TRACK_FN})()", "worldName": WORLD})
        try:
            await self.call(TRACK_FN)        # the document already open
        except Exception:
            pass

    async def _context(self) -> int:
        tree = await self.cdp.send("Page.getFrameTree")
        made = await self.cdp.send("Page.createIsolatedWorld", {"frameId": tree["frameTree"]["frame"]["id"], "worldName": WORLD})
        return made["executionContextId"]

    async def call(self, function: str, arg: Any = None, *, timeout: float = 10.0, again: bool = True) -> Any:
        """Runs `function(arg)` in our world of the page's main document and returns its JSON result.
        If the document changes under it, it runs once more in the new one. A script with effects of its own (a Run
        JavaScript step) passes `again=False`: changed while running, it isn't run twice; PageChanged says so."""
        expression = f"({function})({json.dumps(arg)})"
        if not self.chromium:
            for attempt in (1, 2):
                try:
                    return await asyncio.wait_for(self.page.evaluate(expression), timeout)   # this engine keeps evaluate apart from the page
                except asyncio.TimeoutError:
                    raise
                except Exception as e:
                    if not _went(str(e)):
                        raise
                    if not again:
                        raise PageChanged() from e
                    if attempt == 2:
                        raise
            raise RuntimeError("The page kept changing, so the script couldn't run in it.")
        for attempt in (1, 2):
            if self.world is None:
                self.world = await self._context()
            try:
                got = await asyncio.wait_for(self.cdp.send("Runtime.evaluate", {
                    "expression": expression, "contextId": self.world, "awaitPromise": True, "returnByValue": True}), timeout)
            except asyncio.TimeoutError:
                raise
            except Exception as e:
                self.world = None            # the document changed: a new world, once
                # A world from a document that had gone already: the script never ran, so it runs in the new one. One
                # that went while the script ran (Chromium: "Inspected target navigated or closed") did run it.
                if not again and _went(str(e)):
                    raise PageChanged() from e
                if attempt == 2:
                    raise
                continue
            if got.get("exceptionDetails"):
                detail = got["exceptionDetails"]
                text = (detail.get("exception") or {}).get("description") or detail.get("text") or "script error"
                if _went(text) or "cannot find context" in text.lower():
                    self.world = None
                    if _went(text) and not again:
                        raise PageChanged()
                    continue
                raise RuntimeError(text.splitlines()[0])
            return (got.get("result") or {}).get("value")
        raise RuntimeError("The page kept changing, so the script couldn't run in it.")

    async def probe(self, function: str) -> Any:
        return await self.call(function)

    async def view(self) -> dict:
        w, h, dpr, sx, sy, full = await self.call(VIEW_JS)
        return {"w": w, "h": h, "dpr": dpr, "x": sx, "y": sy, "height": full}

    async def pointer(self) -> tuple[float, float] | None:
        """Where the real pointer last was over this page (the person may have moved it), if known."""
        if not self.chromium:
            return None
        try:
            got = await self.call(POINTER_JS, timeout=2.0)
        except Exception:
            return None
        return (float(got[0]), float(got[1])) if got else None

    async def check_hit(self, locator: Any, x: float, y: float) -> None:
        """Raises Covered unless the element at (x, y) is the target, inside it, or wraps it."""
        if getattr(locator, "_masq_frame", None) is not None:
            return                          # inside a frame: the main document only sees the frame itself there
        hit = await self.call(HIT_JS, [x, y])
        if not hit:
            raise Covered("nothing")
        at = self.page.locator(hit["path"]).first       # ">>" steps into a shadow tree
        try:
            if await RAW["count"](at.and_(locator.or_(locator.locator("*")))) or await RAW["count"](at.filter(has=locator)):
                return
        except Exception:
            return                          # a path this page's markup can't express: don't block on the check
        raise Covered(hit["what"])


# ---------------------------------------------------------------------------
# Targets
# ---------------------------------------------------------------------------

def describe(target: Any) -> str:
    """A target in a few words, for logs and errors."""
    if isinstance(target, str):
        return target
    if not isinstance(target, dict):
        return "the element"
    if target.get("name"):
        return target["name"]
    for c in target.get("by") or []:
        for kind in ("label", "text", "placeholder", "testid"):
            if c.get(kind):
                return f'"{c[kind]}"'
        if c.get("role"):
            return f'{c["role"]} "{c.get("name", "")}"'.strip()
        if c.get("css"):
            return c["css"]
        if c.get("xpath"):
            return c["xpath"]
    if pictures(target):
        return "the picture"
    return "the element"


def pictures(target: Any) -> list[dict]:
    """The pictures among a target's ways of finding it (see picture.py), in order."""
    if not isinstance(target, dict):
        return []
    return [c["image"] for c in target.get("by") or [] if isinstance(c, dict) and isinstance(c.get("image"), dict)]


def normalize(target: Any) -> dict:
    """Targets may be given as plain text: a CSS selector, or `text=Sign in`, `role=button[Sign in]`, `xpath=//a`."""
    if isinstance(target, dict) and "__el" in target:
        return target["__el"]
    if isinstance(target, dict):
        return target
    s = str(target or "").strip()
    if not s:
        return {"by": []}
    low = s.lower()
    if low.startswith("text="):
        return {"by": [{"text": s[5:].strip()}]}
    if low.startswith("xpath=") or s.startswith("//"):
        return {"by": [{"xpath": s[6:] if low.startswith("xpath=") else s}]}
    if low.startswith("label="):
        return {"by": [{"label": s[6:].strip()}]}
    if low.startswith("placeholder="):
        return {"by": [{"placeholder": s[12:].strip()}]}
    if low.startswith("testid="):
        return {"by": [{"testid": s[7:].strip()}]}
    if low.startswith("role="):
        role, _, name = s[5:].partition("[")
        return {"by": [{"role": role.strip(), **({"name": name.rstrip("]").strip()} if name else {})}]}
    return {"by": [{"css": s}]}


def scopes(page: Any, target: dict) -> list[Any]:
    """The documents a target may be in: the page, or the frames its `frame` rules pick."""
    # A rule with nothing in it (the frame box left empty) picks no frame: it is left out, not a dead end.
    rules = [r for r in target.get("frame") or [] if isinstance(r, dict) and (r.get("css") or r.get("name") or r.get("url"))]
    if not rules:
        return [page]
    scope: list[Any] = [page]
    for rule in rules:
        nxt: list[Any] = []
        for s in scope:
            if rule.get("css"):
                nxt.append(s.frame_locator(rule["css"]))
                continue
            frames = [f for f in page.frames if f is not page.main_frame]
            for f in frames:
                if rule.get("name") and f.name == rule["name"]:
                    nxt.append(f)
                # A part of the address (one with a ? in it too: "pay.example/form?id="), or a pattern with * for all of it.
                elif rule.get("url") and (rule["url"].lower() in f.url.lower() or fnmatch.fnmatch(f.url, rule["url"])):
                    nxt.append(f)
        scope = nxt
    return scope


def candidate(scope: Any, c: dict) -> Any:
    if c.get("testid"):
        return scope.get_by_test_id(c["testid"])
    if c.get("role"):
        return scope.get_by_role(c["role"], **({"name": c["name"], "exact": bool(c.get("exact"))} if c.get("name") else {}))
    if c.get("label"):
        return scope.get_by_label(c["label"], exact=bool(c.get("exact")))
    if c.get("placeholder"):
        return scope.get_by_placeholder(c["placeholder"], exact=bool(c.get("exact")))
    if c.get("text"):
        return scope.get_by_text(c["text"], exact=bool(c.get("exact")))
    if c.get("xpath"):
        return scope.locator(f"xpath={c['xpath']}")
    if c.get("css"):
        return scope.locator(c["css"])
    raise ValueError("An element needs a way to find it: text, a label, a CSS selector…")


async def resolve(page: Any, target: Any, *, many: bool = False) -> tuple[Any | None, dict]:
    """The locator for a target right now, and how it was found: {"used": n, "matches": k, "fallback": bool}.
    The first way that finds exactly one visible element wins; failing that, the first way that finds any
    (its first visible match). `many`: every match of the first way that finds some."""
    t = normalize(target)
    ways = t.get("by") or []

    def usable(c: Any) -> bool:
        """A way with something filled in ("Add another way" left empty is skipped, not an error)."""
        if isinstance(c, dict) and c.get("image") is not None:
            return True
        try:
            candidate(page, c)
            return True
        except (ValueError, TypeError, AttributeError):
            return False
    if not any(usable(c) for c in ways):
        raise ValueError("This step has no element chosen.")
    seen_one: tuple[Any, dict] | None = None    # the first way whose matches include visible ones
    hidden_one: tuple[Any, dict] | None = None  # the first way that matched only hidden elements
    for scope in scopes(page, t):
        in_frame = scope is not page
        for n, c in enumerate(ways):
            if isinstance(c, dict) and c.get("image") is not None:
                continue                    # a picture is looked for on the screen, not in the page (World.find)
            if not usable(c):
                continue
            loc = candidate(scope, c)
            try:
                count = await RAW["count"](loc)
            except Exception:
                continue
            if not count:
                continue
            if many:
                if in_frame:
                    loc._masq_frame = scope
                return loc, {"used": n, "matches": count, "fallback": n > 0}
            if t.get("nth") is not None:
                if int(t["nth"]) < count:
                    pick = loc.nth(int(t["nth"]))
                    if in_frame:
                        pick._masq_frame = scope
                    try:
                        shown = await RAW["is_visible"](pick)
                    except Exception:
                        shown = False
                    return pick, {"used": n, "matches": count, "fallback": n > 0, "hidden": not shown}
                continue
            seen = loc.locator("visible=true")
            try:
                visible = await RAW["count"](seen)
            except Exception:
                visible = 0
            pick = seen.first if visible else loc.first
            if in_frame:
                pick._masq_frame = scope
            info = {"used": n, "matches": visible or count, "fallback": n > 0, "hidden": not visible}
            if visible == 1:
                return pick, info
            if visible and seen_one is None:
                seen_one = (pick, info)
            elif not visible and hidden_one is None:
                hidden_one = (pick, info)
    return seen_one or hidden_one or (None, {})
