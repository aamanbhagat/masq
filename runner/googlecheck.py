"""Is this profile signed in to Google, and does the account work? Answered without a window: a hidden browser opens
on the profile's own data folder, with its own engine, fingerprint and proxy, and goes to Gmail as its owner would.

It only looks. It never signs in, never presses or types anything, and never answers a question Google asks: a page
that wants the person is reported, and left for them to deal with in the profile. Where it ends up says how the account
stands:

  - "working": the inbox shows (or, for an account with no Gmail, Google's account page does);
  - "verify": Google wants the person first ("Verify it's you", a phone number, the recovery details, a question Gmail
    asks before the inbox);
  - "disabled": Google's "account disabled" page;
  - "signed_out": Google's sign-in page. The profile had a sign-in, but Google no longer takes it;
  - "none": the profile has no Google sign-in at all (nothing was opened then).

Google turning the proxy's IP away (its "unusual traffic" page, a robot check) says nothing about the account: the
check fails then, saying so, and the last answer stands.

Pages are read from Masq's own script world, never the page's (see dom.py).
"""
from __future__ import annotations

import asyncio
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import gmail

GMAIL = "https://mail.google.com/mail/u/0/"
ACCOUNT = "https://myaccount.google.com/"

# The cookies Google's sign-in leaves on .google.com. Any one of them, still valid, means someone signed in here.
SIGNIN = ("SID", "__Secure-1PSID", "__Secure-3PSID")

LOAD_WAIT = 45   # seconds Gmail gets to show the inbox or settle on another page
STEADY = 3       # one address seen this many seconds running is where Google means the browser to stay

# A Google account with no Gmail: Gmail offers to add it.
NO_GMAIL = r"^accounts\.google\.com/(b/\d+/)?AddMailService"

# Google's "unusual traffic" page (www.google.com/sorry/…, on any of its country sites) and its robot checks: Google
# refusing this proxy's IP, which says nothing about the account. Never shown as "wants verification".
BLOCKED_IP = r"^([\w-]+\.)*google\.[a-z]{2,3}(\.[a-z]{2})?/(sorry/|(.*/)?recaptcha\b)"
BLOCKED_SAYS = ("Google is blocking this proxy's IP for unusual traffic, so the account couldn't be checked. "
                "Change the proxy's IP (or the proxy), then check again.")

# Google's account page: someone signed out is sent to its "about" page.
ACCOUNT_SITE: dict[str, Any] = {**gmail.SITE, "name": "Google Account", "hosts": ("myaccount.google.com",),
                                "out": gmail.SITE["out"] + r"|^www\.google\.com/(intl/[\w-]+/)?account/about",
                                "check": r"^(accounts|gds)\.google\.com/|^myaccount\.google\.com/interstitials"}

# A page with no inbox to wait for (Google's account page): loaded, or a sign-in form.
PAGE_JS = r"""() => {
  if (document.readyState !== 'complete' || !document.body) return 'loading';
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  if ([...document.querySelectorAll('input[type=password]')].some(shown)) return 'password';
  return 'ready'; }"""

EMAIL = re.compile(r"[\w.+'-]+@[\w-]+(?:\.[\w-]+)+")

# The account's address: Gmail puts it in the tab's title ("Inbox (3) - ana@gmail.com - Gmail"), and Google's pages in
# the account button's label ("Google Account: Ana (ana@gmail.com)").
EMAIL_JS = r"""() => {
  const out = [document.title || ''];
  for (const el of document.querySelectorAll('a[aria-label*="@"], [role=button][aria-label*="@"], [data-email]')) {
    out.push(el.getAttribute('data-email') || '', el.getAttribute('aria-label') || '');
    if (out.length > 12) break;
  }
  return out; }"""

WORDS = {
    "working": "Signed in and working",
    "verify": "Google wants verification",
    "disabled": "Account disabled",
    "signed_out": "Signed out by Google",
    "none": "No Google sign-in",
}


def signed_in(cookies: list[dict], now: float | None = None) -> bool:
    """Whether the cookies hold a Google sign-in that hasn't run out."""
    now = time.time() if now is None else now
    for c in cookies:
        domain = (c.get("domain") or "").lstrip(".").lower()
        if c.get("name") in SIGNIN and (domain == "google.com" or domain.endswith(".google.com")) and c.get("value") != "":
            expires = c.get("expires", -1)
            if expires is None or expires < 0 or expires > now:
                return True
    return False


def email_in(texts: list[str]) -> str:
    for t in texts or []:
        m = EMAIL.search(t or "")
        if m:
            return m.group(0)
    return ""


def where(site: dict, url: str) -> tuple[str, str]:
    """Where an address leaves the account: ("working" | "verify" | "disabled" | "signed_out" | "no_gmail" |
    "blocked_ip", why)."""
    u = urlparse(url)
    if re.search(BLOCKED_IP, (u.hostname or "").lower() + (u.path or "/"), re.I):
        return "blocked_ip", BLOCKED_SAYS
    if re.search(NO_GMAIL, (u.hostname or "").lower() + (u.path or "/"), re.I):
        return "no_gmail", "This Google account has no Gmail"
    state, why = gmail.judge(site, url)
    return {"ok": "working", "check": "verify"}.get(state, state), why


async def settle(page: Any, d: Any, site: dict, *, probe: str = gmail.INBOX_JS, wait: float = LOAD_WAIT,
                 steady: int = STEADY, sleep: Any = asyncio.sleep) -> tuple[str, str]:
    """Waits for Google to show where the account stands and says what it shows. Google sends a browser through
    several of its own addresses on the way (a sign-in check that passes looks like the sign-in page for a moment),
    so a page other than the site counts once its address has held still for `steady` seconds."""
    last, held = "", 0
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        url = page.url
        state, why = where(site, url)
        if state == "working":
            try:
                got = await d.call(probe)
            except Exception:
                got = "loading"   # the page changed under the question: asked again, never taken for the inbox
            if got == "ready":
                return "working", ""
            if got == "password":
                return "signed_out", f"{site['name']} shows a sign-in form"
            if got == "dialog":
                held = held + 1 if url == last else 1
                if held >= steady:
                    return "verify", "Gmail asks something before it shows the inbox: answer it in this profile"
            else:
                held = 0
        else:
            held = held + 1 if url == last else 1
            if held >= steady:
                return state, why
        last = url
        await sleep(1.0)
    state, why = where(site, page.url)
    if state != "working":
        return state, why
    raise RuntimeError(f"{site['name']} didn't finish loading in time, so Masq can't tell how the account stands. Try again.")


async def email_of(d: Any, tries: int = 4, sleep: Any = asyncio.sleep) -> str:
    """The signed-in address, once the page shows it (Gmail fills its title in a moment after the inbox)."""
    for i in range(tries):
        try:
            found = email_in(await d.call(EMAIL_JS))
        except Exception:
            found = ""
        if found:
            return found
        if i < tries - 1:
            await sleep(1.0)
    return ""


async def _open(page: Any, url: str) -> None:
    """Opens one of Google's pages. One that doesn't load fails the check in a plain line, without Playwright's call log."""
    try:
        await page.goto(url, wait_until="commit", timeout=60_000)
    except Exception as e:
        said = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
        why = re.sub(r"^\w+\.goto: | at https?://\S+$", "", said)
        raise RuntimeError(f"Google's page didn't open, so the account couldn't be checked ({why}). Check the profile's proxy, then check again.") from None


async def inspect(ctx: Any, engine: str, *, home: str = GMAIL, site: dict | None = None, account: str = ACCOUNT,
                  account_site: dict | None = None, wait: float = LOAD_WAIT) -> dict:
    """Opens Gmail in `ctx` (signed in already, as the cookies say) and reports `{state, detail, email}`. When Gmail
    shows the sign-in page, Google's account page is asked too: an account with no Gmail is still signed in there."""
    import dom

    site = site or gmail.SITE
    page = ctx.pages[0] if ctx.pages else await ctx.new_page()
    d = dom.Dom(ctx, page, engine)
    await d.start()
    await _open(page, home)
    state, why = await settle(page, d, site, wait=wait)
    if state in ("signed_out", "no_gmail"):
        await _open(page, account)
        there, why_there = await settle(page, d, account_site or ACCOUNT_SITE, probe=PAGE_JS, wait=wait)
        if there == "blocked_ip":
            state = there
        if there == "working":
            state, why = "working", "Signed in to Google, but this account has no Gmail"
        elif there != "signed_out":
            state, why = there, why_there
        elif state == "no_gmail":
            state, why = "signed_out", why_there
    if state == "blocked_ip":
        # Not a state of the account: the check failed, and the last answer (if any) stands.
        raise RuntimeError(BLOCKED_SAYS)
    email = await email_of(d) if state == "working" else ""
    return {"state": state, "detail": why, "email": email}


async def check(cfg: dict) -> dict:
    """The oneshot: `{profile, settings, state_dir, engines_dir}` → `{state, title, detail, email}`."""
    import runner

    profile, settings = cfg["profile"], cfg.get("settings") or {}
    # No start pages, no extensions (their welcome tabs, their own requests): only Gmail is opened.
    profile = {**profile, "start_urls": [], "restore_tabs": False, "extension_paths": []}
    runner.validate_profile(profile)
    proxy = (profile.get("proxy") or "").strip()
    if proxy:
        try:
            runner.check_proxy_reachable(proxy)
        except RuntimeError as e:
            raise RuntimeError(f"{e} Google wasn't checked.") from None
    state_dir = Path(cfg.get("state_dir") or ".")
    state_dir.mkdir(parents=True, exist_ok=True)
    ctx = await runner.open_context(profile, settings, cfg, state_dir, headless=True)
    try:
        await runner.put_carried_cookies(ctx, state_dir)
        if not signed_in(await ctx.cookies()):
            out = {"state": "none", "detail": "Nobody has signed in to Google in this profile.", "email": ""}
        else:
            out = await inspect(ctx, runner.engine_of(profile))
    finally:
        await ctx.close()
    return {**out, "title": WORDS.get(out["state"], out["state"])}
