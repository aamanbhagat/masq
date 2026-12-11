"""Phones in flows: Android phones and iPhones in the cloud on the person's own Mobilerun account.

A flow runs on a phone in a runner of its own (`runner.py phone`): there is no browser to open first. The phone's
steps (tap, swipe, type, apps, links, its AI) go to Mobilerun's device API with the person's key. The flow's
browser steps go to the phone's own Chrome, reached over CDP through Mobilerun (Android only: Mobilerun has no
browser control on iOS), and only when the flow has any.

Taps and swipes are given in the phone's own screen space, as Mobilerun's screen reading (`ui-state`) gives element
bounds: pixels on Android, points on an iPhone. Finding an element by its text uses that same reading, so a step
never depends on a screen size.
"""
from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

from flow import ExprError, FlowError, Run, Stopped, first_line, to_number, to_text

API_BASE = "https://api.mobilerun.ai/v1"

# Android's accessibility global actions, as Mobilerun takes them.
GLOBAL = {"back": 1, "home": 2, "recents": 3, "notifications": 4, "quick": 5}
# Android KeyEvent codes.
KEYS = {"enter": 66, "delete": 67, "tab": 61, "search": 84}
# How often the screen is read again while a step waits for something on it.
LOOK_EVERY = 0.7
# The AI's task is asked about this often.
TASK_EVERY = 3.0
# A recorded tap ("text, or else the place"): how long its text is looked for before the place it was is tapped.
TEXT_OR_PLACE_WAIT = 6.0


class PhoneError(Exception):
    """Mobilerun refused or failed a request; the text is for the person."""


def failure(status: int, body: str) -> str:
    """What went wrong, in words: Mobilerun's own reason where it gives one. Never the key."""
    try:
        v = json.loads(body) if body else {}
    except ValueError:
        v = {}
    v = v if isinstance(v, dict) else {}
    code = str(v.get("code") or "")
    said = next((str(v[k]).strip() for k in ("detail", "message", "title") if isinstance(v.get(k), str) and v[k].strip()), "")[:300]

    def with_(base: str) -> str:
        return f"{base} ({said})" if said else base

    if status == 401:
        return "Mobilerun didn't accept the API key. Check it in Settings → Licenses."
    if status == 403:
        return with_("Your Mobilerun API key isn't allowed to do this")
    if status == 402:
        if "MINUTE_BALANCE_EXHAUSTED" in (code + said):
            return "Your Mobilerun account has no phone minutes left. Add credits or change plan at cloud.mobilerun.ai."
        return with_("Mobilerun wants payment or a bigger plan for this. Check your account at cloud.mobilerun.ai")
    if status == 400 and "DEVICE_TOOL_UNSUPPORTED" in (code + said):
        return "Mobilerun can't do that on this phone."
    if status == 404:
        return with_("Mobilerun doesn't have that")
    if status == 429:
        return "Mobilerun is getting too many requests. Try again in a moment."
    return f"Mobilerun: {said}" if said else f"Mobilerun answered with error {status}."


class Phone:
    """One phone, as a flow drives it. `transport`: tests hand in a fake Mobilerun."""

    def __init__(self, id_: str, platform: str, name: str, key: str, base: str = API_BASE, transport: Any = None):
        import httpx

        self.id, self.platform, self.name, self.base, self.key = id_, platform or "android", name, base.rstrip("/"), key
        self.http = httpx.AsyncClient(base_url=self.base, headers={"Authorization": f"Bearer {key}"}, timeout=60,
                                      transport=transport)

    @property
    def ios(self) -> bool:
        return self.platform == "ios"

    async def close(self) -> None:
        await self.http.aclose()

    async def call(self, method: str, path: str, *, body: Any = None, params: dict | None = None, want: str = "none",
                   timeout: float = 60) -> Any:
        try:
            r = await self.http.request(method, path, json=body, params=params, timeout=timeout)
        except Exception as e:
            raise PhoneError(f"Couldn't reach Mobilerun: {first_line(e)}") from None
        if r.status_code >= 300:
            raise PhoneError(failure(r.status_code, r.text))
        if want == "json":
            try:
                return r.json()
            except ValueError:
                raise PhoneError("Mobilerun's answer couldn't be read.") from None
        if want == "bytes":
            return r.content
        return None

    def dev(self, rest: str = "") -> str:
        return f"/devices/{self.id}{rest}"

    # ---- input ----
    async def tap(self, x: float, y: float) -> None:
        await self.call("POST", self.dev("/tap"), body={"x": round(x), "y": round(y), "humanize": True})

    async def long_press(self, x: float, y: float, ms: int) -> None:
        # A swipe that stays put and holds: Mobilerun's long press. holdMs can't go with humanize.
        await self.call("POST", self.dev("/swipe"), body={"startX": round(x), "startY": round(y), "endX": round(x), "endY": round(y),
                                                          "duration": 10, "holdMs": max(0, min(5000, ms))})

    async def swipe(self, x1: float, y1: float, x2: float, y2: float, ms: int) -> None:
        await self.call("POST", self.dev("/swipe"), body={"startX": round(x1), "startY": round(y1), "endX": round(x2), "endY": round(y2),
                                                          "duration": max(10, ms), "humanize": True})

    async def write(self, text: str, clear: bool) -> None:
        await self.call("POST", self.dev("/keyboard"), body={"text": text, "clear": clear, "humanize": True})

    async def press_key(self, code: int) -> None:
        await self.call("PUT", self.dev("/keyboard"), body={"key": code})

    async def system(self, action: int) -> None:
        await self.call("POST", self.dev("/global"), body={"action": action})

    # ---- apps and links ----
    async def app_open(self, app: str) -> None:
        await self.call("PUT", self.dev(f"/apps/{_path(app)}"), body={})

    async def app_close(self, app: str, clear: bool) -> None:
        await self.call("PATCH", self.dev(f"/apps/{_path(app)}"), body={"clearData": clear})

    async def app_install(self, app: str) -> None:
        # Waits for the install: it can take minutes for a big app.
        await self.call("POST", self.dev("/apps"), body={"bundleId" if self.ios else "packageName": app}, timeout=900)

    async def app_remove(self, app: str) -> None:
        await self.call("DELETE", self.dev(f"/apps/{_path(app)}"))

    async def link(self, url: str, app: str) -> None:
        body: dict[str, Any] = {"deepLink": url}
        if app and not self.ios:
            body["packageName"] = app
        await self.call("POST", self.dev("/apps/open-deep-link"), body=body)

    # ---- reading ----
    async def screen(self) -> dict:
        return await self.call("GET", self.dev("/ui-state"), want="json") or {}

    async def screenshot(self) -> bytes:
        return await self.call("POST", self.dev("/screenshots"), want="bytes")

    async def clipboard(self) -> str:
        got = await self.call("GET", self.dev("/clipboard"), want="json")
        return to_text(got.get("text") if isinstance(got, dict) else got)

    async def set_clipboard(self, text: str) -> None:
        await self.call("POST", self.dev("/clipboard"), body={"text": text})

    # ---- the phone's AI ----
    async def task_start(self, body: dict) -> str:
        got = await self.call("POST", "/tasks", body={"deviceId": self.id, **body}, want="json")
        tid = to_text((got or {}).get("id")) if isinstance(got, dict) else ""
        if not tid:
            raise PhoneError("Mobilerun didn't start the task.")
        return tid

    async def task(self, tid: str) -> dict:
        got = await self.call("GET", f"/tasks/{_path(tid)}", want="json") or {}
        return got.get("task") if isinstance(got.get("task"), dict) else got

    async def task_cancel(self, tid: str) -> None:
        await self.call("POST", f"/tasks/{_path(tid)}/cancel")


def num(v: Any, default: Any = None) -> Any:
    """A step's number, or `default` when the field is empty. A field that isn't a number fails the step."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return default
    try:
        return to_number(v)
    except ExprError as e:
        raise FlowError("value", str(e)) from None


def _path(part: str) -> str:
    from urllib.parse import quote
    return quote(part.strip(), safe="")


# ---------------------------------------------------------------------------
# Reading the screen
# ---------------------------------------------------------------------------

def nodes(screen: dict) -> list[dict]:
    """Every element on the screen, in reading order (the tree depth first)."""
    out: list[dict] = []

    def walk(n: Any) -> None:
        if not isinstance(n, dict):
            return
        out.append(n)
        for c in n.get("children") or []:
            walk(c)
    walk(screen.get("a11y_tree"))
    return out


def label(n: dict) -> str:
    return next((to_text(n.get(k)).strip() for k in ("text", "contentDescription", "hint") if to_text(n.get(k)).strip()), "")


def _box(n: dict) -> tuple[float, float, float, float] | None:
    b = n.get("boundsInScreen") or {}
    try:
        left, top, right, bottom = (float(b.get(k)) for k in ("left", "top", "right", "bottom"))
    except (TypeError, ValueError):
        return None
    return (left, top, right, bottom) if right > left and bottom > top else None


def shown(n: dict) -> bool:
    return n.get("isVisibleToUser") is not False and _box(n) is not None


def find(screen: dict, text: str, nth: int = 1) -> dict | None:
    """The nth element showing `text`: its text, its description, its hint, or its id. Whole matches (case aside)
    come before ones that only contain the text, so "OK" finds the OK button before "Look". None if not there."""
    want = text.strip().casefold()
    if not want:
        return None
    whole, part = [], []
    for n in nodes(screen):
        if not shown(n):
            continue
        names = [to_text(n.get(k)).strip().casefold() for k in ("text", "contentDescription", "hint", "resourceId")]
        rid = names[3].rsplit("/", 1)[-1]
        if want in names[:3] or (rid and want == rid):
            whole.append(n)
        elif any(want in s for s in names[:3] if s):
            part.append(n)
    found = whole + part
    return found[nth - 1] if 0 < nth <= len(found) else None


def middle(n: dict) -> tuple[float, float]:
    left, top, right, bottom = _box(n) or (0.0, 0.0, 0.0, 0.0)
    return (left + right) / 2, (top + bottom) / 2


def size(screen: dict) -> tuple[float, float]:
    """The screen's size in the space taps use."""
    ctx = screen.get("device_context") or {}
    b = ctx.get("screen_bounds") or {}
    w, h = _plain(b.get("width")), _plain(b.get("height"))
    if not (w and h):
        m = ctx.get("display_metrics") or {}
        w, h = _plain(m.get("widthPixels")), _plain(m.get("heightPixels"))
    if not (w and h):
        box = _box(screen.get("a11y_tree") or {})
        w, h = (box[2], box[3]) if box else (1080, 2400)
    return float(w), float(h)


def _plain(v: Any) -> float:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else 0.0


def text_of(screen: dict) -> str:
    """All the text the screen shows, one piece per line, in reading order."""
    lines: list[str] = []
    for n in nodes(screen):
        t = label(n)
        if t and shown(n) and (not lines or lines[-1] != t):
            lines.append(t)
    return "\n".join(lines)


def app_of(screen: dict) -> str:
    s = screen.get("phone_state") or {}
    return to_text(s.get("packageName") or s.get("currentApp"))


# ---------------------------------------------------------------------------
# The steps
# ---------------------------------------------------------------------------

def P(run: Run) -> Phone:
    phone = getattr(run.world, "phone", None) if run.world is not None else None
    if phone is None:
        raise FlowError("script", "This is a phone step: it works when the flow runs on a phone. Choose phones in the Run window.")
    return phone


async def ask(run: Run, work: Any) -> Any:
    """One request to Mobilerun, which Stop ends; a refusal fails the step with Mobilerun's reason."""
    try:
        return await run.until(work, limit=False)
    except PhoneError as e:
        raise FlowError("failed", str(e)) from None


async def look_for(run: Run, phone: Phone, text: str, nth: int = 1, *, want: bool = True, within: float | None = None) -> dict | None:
    """Reads the screen until `text` shows (or, `want` False, until it is gone), within the step's time limit.
    `within`: give up sooner, after that many seconds, and answer None."""
    run.waiting_for, run.waiting_missing = f'"{text}" to {"show" if want else "go"} on the phone', want
    started = time.monotonic()
    try:
        while True:
            node = find(await ask(run, phone.screen()), text, nth)
            if (node is not None) == want:
                return node
            if within is not None and time.monotonic() - started >= within:
                return None
            await run.sleep(LOOK_EVERY)
    finally:
        run.waiting_for = None


def _int(v: Any, default: int) -> int:
    return int(num(v, default))


def _place(p: dict) -> tuple[Any, Any]:
    x, y = num(p.get("x"), None), num(p.get("y"), None)
    if x is None or y is None:
        raise FlowError("value", "Give the place to tap as two numbers: across and down the phone's screen.")
    return x, y


async def do_phone_tap(run: Run, step: dict, p: dict) -> None:
    phone = P(run)
    on = p.get("on") or "text"
    if on == "point":
        x, y = _place(p)
    elif on == "either":
        # A recorded tap: found by its text where the screen has moved things, and where the text doesn't show (an
        # icon without a name, a list that loads late) the place it was when it was recorded.
        place = _place(p)
        text = to_text(p.get("text")).strip()
        node = await look_for(run, phone, text, max(1, _int(p.get("nth"), 1)), within=TEXT_OR_PLACE_WAIT) if text else None
        if node is None:
            if text:
                run.log(f'"{text}" wasn\'t on the phone\'s screen: tapped the place it was when recorded.', level="warn", step=step.get("id"))
            x, y = place
        else:
            x, y = middle(node)
    else:
        text = to_text(p.get("text")).strip()
        if not text:
            raise FlowError("value", "Write the text to tap on.")
        x, y = middle(await look_for(run, phone, text, max(1, _int(p.get("nth"), 1))))
    if p.get("long"):
        await ask(run, phone.long_press(x, y, int(1000 * (num(p.get("hold"), None) or 1))))
    else:
        await ask(run, phone.tap(x, y))


async def do_phone_swipe(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    ms = int(1000 * (num(p.get("seconds"), None) or 0.4))
    way = p.get("dir") or "up"
    if way == "points":
        pts = [num(p.get(k), None) for k in ("x1", "y1", "x2", "y2")]
        if any(v is None for v in pts):
            raise FlowError("value", "Give both points as numbers: where the finger starts and where it lifts.")
        await ask(run, phone.swipe(*pts, ms))
        return
    w, h = size(await ask(run, phone.screen()))
    reach = max(10.0, min(90.0, num(p.get("distance"), None) or 60)) / 100
    cx, cy = w / 2, h / 2
    dx, dy = {"up": (0, -1), "down": (0, 1), "left": (-1, 0), "right": (1, 0)}.get(way, (0, -1))
    half_x, half_y = w * reach / 2 * dx, h * reach / 2 * dy
    await ask(run, phone.swipe(cx - half_x, cy - half_y, cx + half_x, cy + half_y, ms))


async def do_phone_type(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    field = to_text(p.get("field")).strip()
    if field:
        x, y = middle(await look_for(run, phone, field))
        await ask(run, phone.tap(x, y))
        await run.sleep(0.4)
    await ask(run, phone.write(to_text(p.get("text")), bool(p.get("clear"))))
    if p.get("enter"):
        await ask(run, phone.press_key(KEYS["enter"]))


async def do_phone_button(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    which = p.get("button") or "back"
    for i in range(max(1, min(50, _int(p.get("count"), 1)))):
        if i:
            await run.sleep(0.3)
        if which in GLOBAL:
            await ask(run, phone.system(GLOBAL[which]))
        elif which in KEYS:
            await ask(run, phone.press_key(KEYS[which]))
        else:
            raise FlowError("value", f"Masq doesn't know the phone button {which!r}.")


async def do_phone_app(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    app = to_text(p.get("app")).strip()
    if not app:
        raise FlowError("value", "Write the app's package name (Android, like com.instagram.android) or, to install on an iPhone, its bundle ID or App Store number.")
    do = p.get("do") or "open"
    if phone.ios and do in ("open", "close", "clear"):
        raise FlowError("failed", "Mobilerun can't open or close apps on an iPhone. Tap the app's icon with a Tap step instead.")
    if do == "open":
        await ask(run, phone.app_open(app))
    elif do in ("close", "clear"):
        await ask(run, phone.app_close(app, do == "clear"))
    elif do == "install":
        run.log(f"Installing {app} on the phone. A big app can take a few minutes.")
        await ask(run, phone.app_install(app))
    elif do == "remove":
        await ask(run, phone.app_remove(app))
    else:
        raise FlowError("value", f"Masq doesn't know what {do!r} means for an app.")


async def do_phone_link(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    url = to_text(p.get("url")).strip()
    if not url:
        raise FlowError("value", "Write the link to open.")
    await ask(run, phone.link(url, to_text(p.get("app")).strip()))


async def do_phone_wait(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    text = to_text(p.get("text")).strip()
    if not text:
        raise FlowError("value", "Write the text to wait for.")
    await look_for(run, phone, text, want=(p.get("state") or "shows") == "shows")


async def do_phone_read(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    what = p.get("what") or "text"
    if what == "clipboard":
        value: Any = await ask(run, phone.clipboard())
    else:
        screen = await ask(run, phone.screen())
        value = app_of(screen) if what == "app" else text_of(screen)
    run.set_var(p.get("into") or "", value)


async def do_phone_clipboard(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    await ask(run, phone.set_clipboard(to_text(p.get("text"))))


async def do_phone_screenshot(run: Run, _s: dict, p: dict) -> None:
    phone = P(run)
    path = to_text(p.get("path")).strip()
    world = run.world
    folder = getattr(world, "downloads", None) or Path.home() / "Downloads"
    # Named to the millisecond: two taken in one second (a loop) would otherwise be one file, the first lost.
    dest = Path(path).expanduser() if path else Path(folder) / f"masq-phone-{time.strftime('%Y%m%d-%H%M%S')}-{int(time.time() * 1000) % 1000:03d}.png"
    n = 2
    while not path and dest.exists():
        dest = dest.with_name(f"{dest.stem.rsplit('~', 1)[0]}~{n}.png")
        n += 1
    if not dest.is_absolute():
        dest = Path(folder) / dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(await ask(run, phone.screenshot()))
    if p.get("into"):
        run.set_var(p["into"], str(dest))


def schema_of(fields: str) -> dict | None:
    """"name, price, in stock" → a JSON schema asking for those fields, each as text."""
    names = [f.strip() for f in fields.replace("\n", ",").split(",") if f.strip()]
    if not names:
        return None
    return {"type": "object", "properties": {n: {"type": "string"} for n in names}, "required": names}


async def do_phone_ai(run: Run, step: dict, p: dict) -> None:
    """Hands a job, in words, to Mobilerun's AI agent on this phone, and waits for its answer. Billed by Mobilerun in
    AI credits."""
    phone = P(run)
    job = to_text(p.get("task")).strip()
    if not job:
        raise FlowError("value", "Write what the phone's AI should do.")
    limit = int(max(30, min(2700, num(p.get("limit"), None) or 600)))
    body: dict[str, Any] = {"task": job, "executionTimeout": limit, "humanize": True}
    model = to_text(p.get("model")).strip()
    if model:
        body["llmModel"] = model
    if num(p.get("steps"), None):
        body["maxSteps"] = max(1, int(num(p.get("steps"), 100) or 100))
    schema = schema_of(to_text(p.get("fields")))
    if schema:
        body["outputSchema"] = schema
    tid = await ask(run, phone.task_start(body))
    run.log("The phone's AI is working on it.", step=step.get("id"))
    done = False
    try:
        deadline = time.monotonic() + limit + 60
        while True:
            await run.sleep(TASK_EVERY)
            task = await ask(run, phone.task(tid))
            status = to_text(task.get("status"))
            if status == "completed" and task.get("succeeded") is not False:
                done = True
                answer = task.get("output") if schema else (task.get("message") or task.get("output"))
                if p.get("into"):
                    run.set_var(p["into"], answer if answer is not None else "")
                return
            if status in ("completed", "failed", "cancelled"):
                done = True
                why = to_text(task.get("message")).strip() or ("It was cancelled." if status == "cancelled" else "It didn't say why.")
                raise FlowError("failed", f"The phone's AI couldn't do it: {why}")
            if time.monotonic() > deadline:
                raise FlowError("timeout", f"The phone's AI was still working after {limit // 60} minutes.")
    finally:
        if not done:  # stopped, timed out, or the step failed: the task mustn't go on using credits
            try:
                await asyncio.wait_for(phone.task_cancel(tid), 15)
            except (Exception, asyncio.CancelledError):
                pass


HANDLERS = {name[3:]: fn for name, fn in list(globals().items()) if name.startswith("do_phone_") and callable(fn)}


async def block_if_phone(run: Run, step: dict) -> None:
    """If the phone shows a text: Then, else Else. The screen is read once, when the step is reached."""
    phone = P(run)
    p = step.get("p") or {}
    text = to_text(run.value(p.get("text"))).strip()
    if not text:
        raise FlowError("value", "Write the text to look for.")
    seen = find(await ask(run, phone.screen()), text) is not None
    want = (p.get("state") or "shows") == "shows"
    await run.steps(run.branch(step, "then" if seen == want else "else"))


# ---------------------------------------------------------------------------
# Which flows need the phone's browser
# ---------------------------------------------------------------------------

# Steps that never touch a page: data, files, web requests, stored values; the phone's own; and every block.
NO_PAGE = {"store", "recall", "file_read", "file_write", "file_exists", "http"}


def needs_browser(flow: dict, flows: dict, core: set[str]) -> bool:
    """Whether a run of `flow` would reach a browser step: one that isn't plain logic, data, a file, a web request
    or a phone step, or a condition about the page. Called flows count too."""
    from flow import VALUE_OPS

    seen: set[str] = set()

    def cond_needs(c: Any) -> bool:
        if not isinstance(c, dict):
            return False
        for row in c.get("rows") or []:
            if row.get("rows") is not None:
                if cond_needs(row):
                    return True
            elif (row.get("op") or "true") not in VALUE_OPS and (row.get("op") or "true") not in ("expr", "true"):
                return True
        return False

    def walk(steps: list) -> bool:
        for st in steps or []:
            if not isinstance(st, dict) or st.get("disabled"):
                continue
            kind = to_text(st.get("type"))
            if kind in ("if_picture", "wait_picture", "image"):
                return True
            if kind == "call":
                fid = to_text((st.get("p") or {}).get("flow"))
                if fid and fid not in seen:
                    seen.add(fid)
                    if walk((flows.get(fid) or {}).get("steps") or []):
                        return True
            elif st.get("branches") is None and kind not in core and kind not in NO_PAGE and not kind.startswith("phone_") \
                    and kind not in ("run_block", "comment", "wait_cond"):
                return True
            p = st.get("p") or {}
            # A test in the step's own settings (Wait until, a loop's while or until, Retry's until) may read the page,
            # and so does a loop over the page's elements.
            if cond_needs(p.get("cond") or st.get("cond")) or cond_needs(p.get("until")) or (kind == "loop" and p.get("mode") == "elements"):
                return True
            for b in st.get("branches") or []:
                if cond_needs(b.get("cond")) or walk(b.get("steps") or []):
                    return True
        return False

    return walk(flow.get("steps") or [])


async def connect_browser(phone: Phone) -> tuple[Any, Any, Any]:
    """The phone's Chrome over CDP, through Mobilerun (it starts Chrome if it isn't running: up to about 20 s).
    Returns (playwright, browser, context)."""
    if phone.ios:
        raise FlowError("failed", "This flow has browser steps, and iPhones can't run them: Mobilerun has no browser control on iOS. "
                                  "Use phone steps (Tap, Type, Wait for text) on an iPhone.")
    from playwright.async_api import async_playwright

    ws = phone.base.replace("https://", "wss://", 1).replace("http://", "ws://", 1) + f"/devices/{phone.id}/browser/cdp"
    pw = await async_playwright().start()
    try:
        browser = await pw.chromium.connect_over_cdp(ws, headers={"Authorization": f"Bearer {phone.key}"}, timeout=60_000)
    except Exception as e:
        await pw.stop()
        raise FlowError("failed", f"Couldn't reach the phone's Chrome: {first_line(e).replace(phone.key, '…')}") from None
    ctx = browser.contexts[0] if browser.contexts else await browser.new_context()
    return pw, browser, ctx


__all__ = ["Phone", "PhoneError", "HANDLERS", "block_if_phone", "needs_browser", "connect_browser", "Stopped"]
