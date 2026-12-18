"""Gmail warm-up on a Mobilerun phone: what the account's owner does with the Gmail app on an ordinary day.

The core runs one session at a time per phone (core/src/phone_warmup.rs: it starts the phone, runs this, stops the
phone). A session opens the Gmail app, looks down the inbox, opens a mail or two (unread ones first), reads and scrolls
it, goes back, and leaves the app. Its rules are the profile warm-up's (gmail.py):

  - it never sends, replies, forwards, archives, deletes, stars, labels or moves a mail, never types and never changes
    a setting. The only things it taps are a mail in the inbox list (on its subject, away from the picture that
    selects it and the star) and a first-run screen's own "Got it" / "Take me to Gmail"; it goes back with the
    phone's Back. Its scrolls go straight up and down, never sideways, because a sideways swipe on a mail archives it;
  - it never signs in. A screen that wants the person ends the session: signed out ("out"), "Verify it's you" or the
    account's recovery details ("check"), a disabled account ("disabled"), no Gmail app ("no_app"). The core then
    holds the warm-up until the person presses Try Again.

How long a session lasts and how many mails it opens grow with the day, as in gmail.py (`minutes`, `mails`).
"""
from __future__ import annotations

import asyncio
import random
import time
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

import gmail
from phone import API_BASE, GLOBAL, Phone, PhoneError, label, shown, size, text_of, app_of, _box

APP = "com.google.android.gm"
# The inbox list's rows, as the Gmail app names them (newer builds first).
ROW_IDS = ("viewified_conversation_item_view", "conversation_item_view", "conversation_list_item")
# What shows only while a mail is open.
OPEN_IDS = ("conversation_pager", "conversation_view", "conversation_container", "subject_and_folder_view", "message_header")
OPEN_WORDS = {"reply", "reply all", "forward"}
# The bar that comes up over the list while mails are selected (a tap on a mail's picture selects it), never on the
# plain list: its buttons, or Android's own selection bar.
SELECT_IDS = ("action_mode_bar", "action_mode_close_button")
SELECT_WORDS = {"archive", "delete", "mark as read", "mark as unread", "mark read", "mark unread", "move to", "snooze"}
AD_WORDS = {"ad", "sponsored"}
# First-run screens' own buttons: the only buttons a session presses. Whole matches only.
ONBOARD = {"got it", "ok, got it", "take me to gmail"}
DISABLED = ("account has been disabled", "account is disabled", "account was disabled", "account has been suspended",
            "account is suspended", "account was suspended")
CHECK = ("verify it's you", "verify it’s you", "confirm it's you", "confirm it’s you", "verify your account",
         "account action required", "unusual activity", "confirm your recovery", "recovery phone", "recovery email")
OUT = ("add your email", "add an email address", "set up email", "add another account", "choose an account", "sign in")
EMPTY = ("nothing in primary", "nothing in inbox", "no new emails", "you're all done", "you’re all done", "no emails")
DETAIL = {
    "out": "Gmail on this phone is signed out or asks for an account. Sign in to it in the Gmail app yourself, then "
           "press Try Again.",
    "check": "Google wants you to confirm something on this phone (\"Verify it's you\" or the account's recovery "
             "details). Answer it on the phone yourself, then press Try Again.",
    "disabled": "Google says this account is disabled. Appeal once from this phone, and press Try Again only after "
                "Google restores it.",
    "no_app": "The Gmail app isn't on this phone. Install it from the Play Store, sign in, then press Try Again.",
}
LOAD_WAIT = 45   # seconds the app gets to show the inbox


class Held(Exception):
    """A screen that wants the person: the session ends with this state."""

    def __init__(self, state: str):
        super().__init__(state)
        self.state = state


def walk(n: Any) -> list[dict]:
    out: list[dict] = []

    def go(x: Any) -> None:
        if isinstance(x, dict):
            out.append(x)
            for c in x.get("children") or []:
                go(c)
    go(n)
    return out


def rid(n: dict) -> str:
    return str(n.get("resourceId") or "").rsplit("/", 1)[-1]


def rows_of(screen: dict) -> list[dict]:
    """The inbox rows on the screen, top to bottom."""
    rows = [n for n in walk(screen.get("a11y_tree")) if rid(n) in ROW_IDS and shown(n)]
    return sorted(rows, key=lambda n: (_box(n) or (0, 0, 0, 0))[1])


def words_of(row: dict) -> list[str]:
    return [label(n).casefold() for n in walk(row) if label(n)]


def is_ad(row: dict) -> bool:
    return any(w in AD_WORDS for w in words_of(row))


def is_unread(row: dict) -> bool:
    return label(row).casefold().startswith("unread")


def key_of(row: dict) -> str:
    return " | ".join(words_of(row))[:160]


def tap_point(row: dict) -> tuple[float, float]:
    """On the mail's subject (or its sender): away from the picture on the left, which selects the mail, and the
    star on the right."""
    for want in ("subject", "senders"):
        part = next((n for n in walk(row) if rid(n) == want and _box(n)), None)
        if part:
            left, top, right, bottom = _box(part)
            return left + (right - left) * 0.4, (top + bottom) / 2
    left, top, right, bottom = _box(row) or (0, 0, 0, 0)
    return left + (right - left) * 0.45, top + (bottom - top) * 0.35


def is_open(screen: dict) -> bool:
    if app_of(screen) != APP:
        return False
    for n in walk(screen.get("a11y_tree")):
        if rid(n) in OPEN_IDS or (shown(n) and label(n).casefold() in OPEN_WORDS):
            return True
    return False


def selecting(screen: dict) -> bool:
    """Whether mails are selected in the list (the selection bar shows). Text inside the mails is never read for it."""
    if app_of(screen) != APP:
        return False
    in_rows = {id(n) for r in rows_of(screen) for n in walk(r)}
    return any(id(n) not in in_rows and shown(n) and (rid(n) in SELECT_IDS or label(n).casefold() in SELECT_WORDS
                                                    or label(n).casefold().endswith(" selected"))
               for n in walk(screen.get("a11y_tree")))


def look(screen: dict) -> tuple[str, Any]:
    """Where the app is: "inbox" (with its rows), "mail", "onboard" (with the button), "empty", a state that wants the
    person ("disabled", "check", "out"), or "loading". The inbox's own text is never read for those words: a mail's
    subject can say "Verify it's you"."""
    app = app_of(screen)
    if app == APP:
        rows = rows_of(screen)
        if rows:
            return "inbox", rows
        if is_open(screen):
            return "mail", None
    text = text_of(screen).casefold()
    if any(w in text for w in DISABLED):
        return "disabled", None
    if any(w in text for w in CHECK):
        return "check", None
    button = next((n for n in walk(screen.get("a11y_tree")) if shown(n) and label(n).casefold() in ONBOARD), None)
    if button is not None:
        return "onboard", button
    if any(w in text for w in OUT) and (app == APP or app.startswith("com.google.android.gms")):
        return "out", None
    if app == APP and any(w in text for w in EMPTY):
        return "empty", None
    return "loading", None


class Session:
    def __init__(self, phone: Phone, rnd: random.Random, clock: Callable[[], float], sleep: Callable[[float], Awaitable[Any]]):
        self.phone, self.rnd, self.clock, self.sleep = phone, rnd, clock, sleep

    async def pause(self, lo: float, hi: float) -> None:
        await self.sleep(self.rnd.uniform(lo, hi))

    async def scroll(self, screen: dict, depth: float = 0.34) -> None:
        """Straight up the screen (the list or mail moves down): never sideways, which would archive a mail."""
        w, h = size(screen)
        x = w * self.rnd.uniform(0.45, 0.6)
        y1 = h * self.rnd.uniform(0.68, 0.76)
        y2 = y1 - h * depth * self.rnd.uniform(0.8, 1.2)
        await self.phone.call("POST", self.phone.dev("/swipe"), body={
            "startX": round(x), "startY": round(y1), "endX": round(x), "endY": round(y2),
            "duration": self.rnd.randint(320, 650)})

    async def reach_inbox(self) -> tuple[str, dict]:
        """Waits for the inbox, passing a first-run screen. Raises Held for a screen that wants the person."""
        until, taps = self.clock() + LOAD_WAIT, 0
        while True:
            screen = await self.phone.screen()
            state, what = look(screen)
            if state in ("inbox", "empty"):
                return state, screen
            if state in ("disabled", "check", "out"):
                raise Held(state)
            if self.clock() > until:        # whatever it shows: a mail that Back never leaves was gone back from for ever
                if app_of(screen) != APP:
                    raise PhoneError("The Gmail app didn't open on the phone.")
                raise PhoneError(f"Gmail didn't show the inbox within {LOAD_WAIT} seconds.")
            if state == "mail":  # the app came back on the mail it was left on
                await self.phone.system(GLOBAL["back"])
            elif state == "onboard" and taps < 4:
                taps += 1
                left, top, right, bottom = _box(what)
                await self.phone.tap((left + right) / 2, (top + bottom) / 2)
            await self.pause(1.2, 2.0)

    async def read(self, screen: dict, end: float) -> None:
        """Reads an open mail for a while, scrolling down it now and then."""
        stay = min(self.rnd.uniform(8, 30), max(0.0, end - self.clock()))
        until = self.clock() + stay
        while self.clock() < until:
            await self.pause(3, 8)
            if self.clock() < until and self.rnd.random() < 0.5:
                await self.scroll(screen, depth=0.22)

    async def visit(self, want: int, end: float) -> int:
        """Opens up to `want` mails before `end`. Returns how many it read."""
        read, scrolls, seen = 0, 0, set()
        while read < want and self.clock() < end:
            screen = await self.phone.screen()
            state, rows = look(screen)
            if state == "mail":
                await self.phone.system(GLOBAL["back"])
                await self.pause(1.2, 2.0)
                continue
            if state in ("disabled", "check", "out"):
                raise Held(state)
            if state != "inbox":
                state, screen = await self.reach_inbox()
                if state != "inbox":
                    break
                continue
            await self.pause(2, 6)  # looks down the list
            fresh = [r for r in rows if not is_ad(r) and key_of(r) not in seen]
            unread = [r for r in fresh if is_unread(r)]
            if not fresh or (not unread and scrolls < 3 and self.rnd.random() < 0.35):
                if scrolls >= 6:
                    break
                scrolls += 1
                await self.scroll(screen)
                await self.pause(1, 3)
                continue
            row = unread[0] if unread else self.rnd.choice(fresh[:4])
            seen.add(key_of(row))
            await self.phone.tap(*tap_point(row))
            await self.pause(1.5, 2.5)
            opened = await self.phone.screen()
            if not is_open(opened):
                # Didn't open: the tap landed between rows (the list is as it was), it selected the mail (Back lets
                # it go: another tap would select more), or something else came up (Back leaves it).
                if look(opened)[0] != "inbox" or selecting(opened):
                    await self.phone.system(GLOBAL["back"])
                    await self.pause(1, 2)
                continue
            await self.read(opened, end)
            read += 1
            await self.phone.system(GLOBAL["back"])
            await self.pause(1.2, 2.5)
        return read


async def zone(phone: Phone) -> tuple[str, int | None]:
    """The phone's time zone and its offset from UTC now, in minutes, from the phone's own settings."""
    try:
        print_ = await phone.call("GET", phone.dev("/fingerprint"), want="json") or {}
        tz = str(((print_.get("carrier") or {}).get("PersistSysTimezone")) or "").strip()
        if not tz:
            return "", None
        from zoneinfo import ZoneInfo
        off = datetime.now(timezone.utc).astimezone(ZoneInfo(tz)).utcoffset()
        return tz, int(off.total_seconds() // 60) if off is not None else None
    except Exception:
        return "", None


async def session(cfg: dict, *, transport: Any = None, rnd: random.Random | None = None,
                  clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep) -> dict:
    """One session on the phone in `cfg` ({phone: {id, name, platform}, key, base, day, upkeep}). Answers
    {state, detail, mails, seconds, timezone?, offset?}."""
    p = cfg.get("phone") or {}
    phone = Phone(str(p.get("id") or ""), str(p.get("platform") or "android"), str(p.get("name") or ""), str(cfg.get("key") or ""),
                  str(cfg.get("base") or API_BASE), transport=transport)
    rnd = rnd or random.Random()
    day, upkeep = max(1, int(cfg.get("day") or 1)), bool(cfg.get("upkeep"))
    lo, hi = gmail.minutes(day, upkeep)
    m_lo, m_hi = gmail.mails(day, upkeep)
    began = clock()
    end = began + rnd.uniform(lo, hi) * 60
    out: dict[str, Any] = {"state": "ok", "detail": "", "mails": 0}
    s = Session(phone, rnd, clock, sleep)
    try:
        tz, offset = await zone(phone)
        if offset is not None:
            out["timezone"], out["offset"] = tz, offset
        try:
            await phone.app_open(APP)
        except PhoneError as e:
            said = str(e).casefold()
            if "doesn't have that" in said or "not installed" in said or "not found" in said:
                raise Held("no_app") from None
            raise
        await s.pause(2, 4)
        state, _ = await s.reach_inbox()
        if state == "inbox":
            out["mails"] = await s.visit(rnd.randint(m_lo, m_hi), end)
        # The rest of the visit on the inbox, as someone glances down it before putting the phone away.
        while clock() < end - 5:
            screen = await phone.screen()
            if look(screen)[0] != "inbox":
                break
            await s.pause(4, 10)
            if clock() < end - 5 and rnd.random() < 0.4:
                await s.scroll(screen)
        await phone.system(GLOBAL["home"])
    except Held as h:
        out.update(state=h.state, detail=DETAIL.get(h.state, ""))
    except PhoneError as e:
        out.update(state="error", detail=str(e))
    finally:
        out["seconds"] = round(clock() - began)
        await phone.close()
    return out
