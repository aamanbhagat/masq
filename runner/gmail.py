"""Keeping a Gmail account in everyday use: what its owner does on an ordinary day, in the profile it lives in.

A visit opens the inbox, looks down it, opens a mail or two (unread ones first), reads them and goes back to the inbox.
Google judges a new account by how it is used and from where, so a visit does no more than a person checking their
mail does. Its rules are fixed:

  - it never sends, replies, forwards, archives, deletes, stars, labels, moves, snoozes or reports a mail, and never
    changes a setting: the only things it presses are a mail in the inbox list and the Inbox link. It never types,
    and never opens a link, an attachment or a picture in a mail. Like every visit it may shut a pop-up (Escape, or
    the pop-up's own close button);
  - it never signs in: the person signs in to the account in the profile once, themselves. Google's sign-in page ends
    the visit ("signed_out"); a page that wants the person ("Verify it's you", the account's recovery details, a
    question Gmail asks before it shows the inbox) ends it as "check"; Google's "account disabled" page as "disabled";
  - it leaves bot checks to the person, as every page load does.

How much a visit does grows with the warm-up's day (`minutes`, `mails`): a new account is opened for a minute or
two at first, as its owner would.
"""
from __future__ import annotations

import re
import time
from typing import Any
from urllib.parse import urlparse

import browse
import social
from flow import FlowError, Run

SITE: dict[str, Any] = {
    "name": "Gmail", "home": "https://mail.google.com/mail/u/0/#inbox", "hosts": ("mail.google.com",), "kind": "mail",
    # Matched against host + path. Google's "this account is disabled" pages; its sign-in pages and the pages that
    # stand for Gmail to someone signed out; and the rest of accounts.google.com, which wants the person.
    "disabled": r"^accounts\.google\.com/.*(disabled|suspended)",
    "out": r"^(accounts\.google\.com/(ServiceLogin|AccountChooser|InteractiveLogin|(v3/)?signin(/v2)?(/identifier|/?$))"
           r"|workspace\.google\.com/|www\.google\.com/(intl/[\w-]+/)?gmail/)",
    "check": r"^(accounts|gds|myaccount)\.google\.com/",
}

LOAD_WAIT = 40   # seconds Gmail gets to show the inbox ("Loading Gmail" takes a while on a slow proxy)

# The inbox as it stands: still loading, a password field (signed out), a question over the middle of the window
# (the person must answer it), or the list.
INBOX_JS = r"""() => {
  if (document.readyState === 'loading' || !document.body) return 'loading';
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  if ([...document.querySelectorAll('input[type=password]')].some(shown)) return 'password';
  const main = document.querySelector('div[role="main"]');
  if (!main || !shown(main)) return 'loading';
  const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  if (mid && mid.closest('[role="dialog"], [role="alertdialog"]')) return 'dialog';
  return 'ready'; }"""

# The mails in the inbox list that are in view: where each one's subject is, and whether it is unread. Ads (Gmail's
# sponsored rows) are left out.
ROWS_JS = r"""() => {
  const main = document.querySelector('div[role="main"]'); if (!main) return [];
  const out = [];
  for (const tr of main.querySelectorAll('tr.zA')) {
    const rr = tr.getBoundingClientRect();
    if (rr.height < 8 || rr.top < 0 || rr.bottom > innerHeight) continue;
    if ([...tr.querySelectorAll('span, div')].some((e) => !e.children.length && /^(ad|sponsored)$/i.test((e.textContent || '').trim()))) continue;
    const t = tr.querySelector('.bog') || tr.querySelector('.y6') || tr.querySelector('td.xY.a4W');
    if (!t) continue;
    const r = t.getBoundingClientRect(); if (r.width < 8 || r.height < 6) continue;
    out.push({ x: r.left, y: r.top, width: Math.min(r.width, 320), height: r.height, unread: tr.classList.contains('zE') });
  }
  return out; }"""

# The Inbox link in Gmail's left-hand list, if it is in view.
NAV_JS = r"""() => {
  for (const a of document.querySelectorAll('[role="navigation"] a[href$="#inbox"]')) {
    const r = a.getBoundingClientRect();
    if (r.width > 8 && r.height > 6 && r.top >= 0 && r.bottom <= innerHeight) return { href: a.href, x: r.left, y: r.top, width: Math.min(r.width, 160), height: r.height };
  }
  return null; }"""

OPEN_JS = "() => /^#[^/]+\\/.+/.test(location.hash)"   # a mail is open: the address is #inbox/<its id>

# What a visit does on the inbox list, and in an open mail: reading, scrolling, the mouse. Never "links".
SKIM = {"read": 4.0, "mouse": 1.2, "hover": 0.6, "depth": 0.15, "stride": (0.4, 0.9)}
READ = {"read": 6.0, "mouse": 1.0, "hover": 0.4, "depth": 0.6, "stride": (0.3, 0.7)}


def minutes(day: int, upkeep: bool) -> tuple[float, float]:
    """How long a visit lasts (the low and high ends, in minutes): a minute or two at first, more from the second week."""
    if upkeep:
        return 2.0, 5.0
    if day <= 3:
        return 1.5, 3.0
    if day <= 7:
        return 2.0, 4.5
    return 3.0, 6.0


def mails(day: int, upkeep: bool) -> tuple[int, int]:
    """How many mails a visit opens (the fewest and the most)."""
    if upkeep:
        return 1, 3
    if day <= 3:
        return 1, 2
    if day <= 7:
        return 1, 3
    return 2, 4


def judge(s: dict, url: str) -> tuple[str, str]:
    """Where the browser is, from its address alone: ("ok", "") in Gmail, or why not."""
    u = urlparse(url)
    host = (u.hostname or "").lower()
    at = host + (u.path or "/")
    if re.search(s["disabled"], at, re.I):
        return "disabled", "Google shows the account as disabled"
    if re.search(s["out"], at, re.I):
        return "signed_out", "Google shows its sign-in page"
    if re.search(s["check"], at, re.I):
        return "check", f"Google wants you to confirm the account ({host}{u.path or '/'})"
    if social.on_site(s, url):
        return "ok", ""
    if host == "google.com" or host.endswith(".google.com"):
        return "check", f"Google shows {host}{u.path or '/'} before the inbox"
    return "signed_out", f"Gmail sent the browser to {host or url}"


async def where(run: Run, w: Any, s: dict, v: browse.Visit) -> tuple[str, str]:
    """("ok", "") once the inbox shows, else ("signed_out" | "check" | "disabled", why). Looks from Masq's own script
    world, never the page's. A pop-up over the inbox is shut once, as a person would; a question that stays is the
    person's to answer."""
    tried = False
    for _ in range(LOAD_WAIT):
        state, why = judge(s, w.page.url)
        if state != "ok":
            return state, why
        _page, _hands, d = await w.tools()
        try:
            got = await d.call(INBOX_JS)
        except Exception:
            got = "loading"      # the page changed under the question: asked again, never taken for the inbox
        if got == "ready":
            return "ok", ""
        if got == "password":
            return "signed_out", "Gmail shows a sign-in form"
        if got == "dialog":
            if tried:
                return "check", "Gmail is asking something before it shows the inbox: answer it in this profile"
            tried = True
            await browse.clear(v)
        await run.sleep(1.0)
    state, why = judge(s, w.page.url)
    if state != "ok":
        return state, why
    raise FlowError("navigation", "Gmail didn't finish loading, so Masq can't tell whether anyone is signed in.")


async def open_mail(run: Run, w: Any, v: browse.Visit) -> bool:
    """Opens one of the mails in view, an unread one as a rule, by its subject. False if none could be opened."""
    _page, hands, d, _view = await v.tools()
    rows = await d.call(ROWS_JS) or []
    if not rows:
        return False
    unread = [r for r in rows if r["unread"]]
    pick = w.rng.choice(unread if unread and w.rng.random() < 0.75 else rows[:12])
    x, y, width = browse._spot(v, hands, pick)
    if not await v.press(x, y, width, "mail"):
        return False
    for _ in range(20):
        await run.sleep(0.5)
        if await d.call(OPEN_JS):
            v.count("opened")
            return True
    return False


async def to_inbox(run: Run, w: Any, v: browse.Visit) -> None:
    """Back to the list: by the Inbox link, as people do, or else by going back."""
    _page, hands, d, _view = await v.tools()
    link = await d.call(NAV_JS)
    if link:
        x, y, width = browse._spot(v, hands, link)
        if await v.press(x, y, width, "post", href=link["href"]):
            for _ in range(16):
                await run.sleep(0.5)
                if not await d.call(OPEN_JS):
                    return
    await v.back()
    _page, _hands, d = await w.tools()
    if await d.call(OPEN_JS):
        await w.page.goto(v.home, wait_until="commit", timeout=60_000)


async def visit(run: Run, w: Any, s: dict | None = None, *, seconds: float, day: int = 8, upkeep: bool = False) -> dict:
    """One visit to the profile's Gmail inbox. Returns `{site, state, detail, seconds, done, searched}` as a social
    visit does; `state` is "ok", "signed_out", "check" or "disabled" (the visit stopped at once on the last three)."""
    s = s or SITE
    started = time.monotonic()
    v = browse.Visit(run, w, SKIM)
    v.link_ok = lambda _link: False

    def result(state: str, detail: str = "") -> dict:
        return {"site": "gmail", "state": state, "detail": detail, "seconds": time.monotonic() - started, "done": v.done, "searched": False}

    await social.go(run, w, s["home"])
    state, why = await where(run, w, s, v)
    if state != "ok":
        return result(state, why)
    v.home = w.page.url
    want = w.rng.randint(*mails(day, upkeep))
    end = started + seconds
    while end - time.monotonic() > 2:
        await v.spend(min(end - time.monotonic(), w.rng.uniform(4.0, 12.0)), SKIM)       # a look down the list
        if v.done.get("opened", 0) >= want or end - time.monotonic() < 25:
            continue
        if not await open_mail(run, w, v):
            continue
        await v.spend(max(1.0, min(end - time.monotonic() - 8, w.rng.uniform(15.0, 50.0))), READ)
        await to_inbox(run, w, v)
    state, why = judge(s, w.page.url)       # signed out under it (Google ended the session)?
    return result(state, why)


NAMES = {"opened": "read a mail", "read": "scrolled", "hover": "hovered", "mouse": "moved the mouse", "close": "closed a pop-up"}


def summary(got: dict) -> str:
    done = got.get("done") or {}
    opened = done.get("opened", 0)
    return f"read {opened} mail{'' if opened == 1 else 's'}" if opened else "looked at the inbox"
