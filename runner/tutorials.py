"""Closes what a site puts over itself once an account is made: product tours ("1 of 5", Next, Skip tour), welcome
and "what's new" windows, invite-your-team, install-the-app and turn-on-notifications nags, late cookie and
newsletter banners. Used after a sign-up or a log-in, and by the Close tutorials step.

The button pressed is the most dismissive one the pop-up has: Skip, then Not now / Later / No thanks, then Close or
×, then Got it / Done, then the Esc key, and as a last resort Next through a tour to its end. Upgrade, Buy, Invite,
Allow, Connect and Delete are never pressed. A checklist in a sidebar that doesn't cover the page is left alone."""
from __future__ import annotations

import time
from typing import Any

import screen as screenlib
import signup_words as words

QUIET = 3.0          # seconds with nothing over the page before it counts as clear
FIRST_LOOK = 2.5     # tours often start a moment after the page has loaded


def pick(pop: dict, s: screenlib.Screen, extra_skip: list[str] | None = None, tried: set | None = None) -> tuple[dict | None, str]:
    """The button to press in a pop-up, and which kind it is: skip, later, close, ok, next."""
    tried = tried or set()
    inside = [s.by_id(i) for i in pop.get("buttons") or []]
    inside = [b for b in inside if b and b.get("kind") and not b.get("disabled") and b["id"] not in tried]
    def label(b: dict) -> str:
        return " ".join(x for x in (b.get("text"), b.get("aria"), b.get("title")) if x)
    safe = [b for b in inside if not words.has(label(b), words.NEVER)]
    tiers = list(words.SKIP)
    if extra_skip:
        tiers = [list(extra_skip) + tiers[0]] + tiers[1:]
    names = ["skip", "later", "close", "ok"]
    for name, tier in zip(names, tiers):
        for b in safe:
            if words.is_exactly(b.get("text"), tier) or words.is_exactly(b.get("aria"), tier) or words.is_exactly(b.get("title"), tier):
                return b, name
        for b in safe:
            text = label(b)
            if name in ("skip", "later") and words.has(text, tier) and len(words.norm(text)) <= 40:
                return b, name
    for b in safe:                     # an icon button whose name says close, or a lone glyph
        if b.get("icon") and words.has(" ".join(filter(None, (b.get("aria"), b.get("title"), b.get("cls")))), ["close", "dismiss", "schließen", "fermer", "cerrar"]):
            return b, "close"
    for b in safe:
        if words.is_exactly(b.get("text"), words.NEXT) or words.norm(b.get("text")) in ("→", "next →", "›", "»"):
            return b, "next"
    return None, ""


def newsletter(pop: dict, s: screenlib.Screen) -> bool:
    """A pop-up that only asks for an address for mail or a discount (no password, no code): one to close."""
    roles = [(s.by_id(i) or {}).get("role") for i in pop.get("fields") or []]
    if any(r in ("password", "confirm_password", "current_password", "code", "username") for r in roles):
        return False
    said = " ".join([pop.get("text") or ""] + [(s.by_id(i) or {}).get("text") or "" for i in pop.get("buttons") or []])
    return words.has(said, words.NEWSLETTER) and not words.has(said, words.LOGIN + ["create account", "create an account", "create your account",
                                                                                   "password", "konto erstellen", "créer un compte", "crear cuenta"])


def blocking(s: screenlib.Screen) -> list[dict]:
    """The pop-ups that are over the page: dialogs and fixed boxes with something to press in them, biggest first.
    One that holds the form being filled (a sign-up window) isn't one to close."""
    out = []
    for p in s.pops:
        if not p.get("buttons"):
            continue
        holds_form = any((s.by_id(i) or {}).get("role") in ("email", "password", "username", "first_name", "full_name", "code")
                         for i in p.get("fields") or [])
        if holds_form and not newsletter(p, s):
            continue
        out.append(p)
    out.sort(key=lambda p: -(p["box"][2] * p["box"][3]))
    return out


async def consent(run: Any, w: Any, s: screenlib.Screen | None = None, wait: float = 1.0) -> None:
    """Accepts a cookie banner, when the page talks about cookies or consent at all (the banner closer on its own
    takes any dialog with a "Got it" for one)."""
    import actions
    try:
        s = s or await screenlib.read(w, text=3000)
        if not words.has(s.all_text + " " + " ".join(p.get("text") or "" for p in s.pops), words.COOKIES):
            return
        await screenlib.act(run, actions.do_consent(run, {}, {"wait": wait}))
    except Exception:
        pass


async def close_all(run: Any, w: Any, seconds: float = 20.0, *, extra_skip: list[str] | None = None, log=None) -> list[str]:
    """Closes pop-ups until the page has been clear for a few seconds, or `seconds` pass. Returns what it pressed."""
    import actions

    log = log or (lambda m: run.log(m))
    start = time.monotonic()
    end = start + max(3.0, seconds)
    quiet_since: float | None = None
    pressed: list[str] = []
    stuck: dict[str, int] = {}
    tried: set = set()
    await consent(run, w)
    while time.monotonic() < end:
        run.check()
        s = await screenlib.read(w, text=1500)
        pops = blocking(s)
        if not pops:
            quiet_since = quiet_since or time.monotonic()
            if time.monotonic() - quiet_since >= QUIET and time.monotonic() - start >= FIRST_LOOK:
                break
            await run.sleep(0.6)
            continue
        quiet_since = None
        pop = pops[0]
        key = words.norm(pop.get("text"))[:120]
        stuck[key] = stuck.get(key, 0) + 1
        if stuck[key] > 12:
            log("A pop-up wouldn't close; left it.")
            break
        b, kind = pick(pop, s, extra_skip, tried)
        await run.sleep(w.rng.uniform(0.6, 1.6) * w.pace)          # a look at it first
        if b is not None and stuck[key] <= 8:
            try:
                await screenlib.act(run, actions._click(run, {"target": b["target"]}))
                pressed.append(b.get("text") or b.get("aria") or kind)
                if kind != "next":
                    log(f"Closed a pop-up with {b.get('text') or b.get('aria') or kind!r}.")
            except Exception:
                tried.add(b["id"])
        else:
            _page, hands, _d = await w.tools()
            await hands.shortcut("Escape")
            pressed.append("Esc")
        await run.sleep(0.8)
    return pressed
