"""Warming up a social media account: what a new member does in their first weeks, on a site they are signed in to.

A visit opens the site's home feed, scrolls it and reads, watches the videos it plays, opens a post now and then and
comes back, and may look something up with the site's own search. It is the Browse step's visit (`browse.Visit`, the
same hands and the same checks at the pointer) with fewer things it may do. Its rules are fixed:

  - it never likes, reacts, follows, subscribes, joins, comments, replies, shares, reposts, saves, votes, posts,
    sends a message or a connection or friend request: nothing anyone else would see or be told of. So it never
    clicks or double-clicks (a double click on a picture likes it), selects text, types or presses a key;
  - it opens only links to posts and videos (each site's own `posts`), never a person's profile where the site tells
    them who looked (LinkedIn), a story (its author sees who watched), messages, settings or an ad;
  - it never signs in: the person signs in to the account in the profile once, themselves. A sign-in page or an
    identity check ("confirm it's you") ends the visit, and says so;
  - it leaves bot checks to the person, as every page load does (a flow pauses; warm-up leaves the site).
"""
from __future__ import annotations

import re
import time
from typing import Any
from urllib.parse import quote_plus, urlparse

import browse
from flow import FlowError, Run, Stopped, first_line

# Paths a visit never opens on any site, whatever the site's own `posts` allow.
NEVER = re.compile(
    r"/(messages?|messaging|inbox|direct|chats?|notifications?|settings|preferences|account|accounts|logout|log_out|signout|"
    r"login|signup|compose|share|sharer|intent|stories|story|live|ads|adsmanager|business|shop|marketplace|payments?|wallet|"
    r"checkout|subscriptions?|premium|verified|report|help)(/|\?|$)|[?&](auth|token|csrf|nonce|sig)=", re.I)
# Words on a link that do something to the account, in the words the Browse step already refuses.
ACTS_ON_ACCOUNT = re.compile(
    r"\b(un)?(like|love|react|follow|subscribe|join|comment|reply|share|repost|retweet|quote|save|bookmark|vote|upvote|downvote|"
    r"send|message|connect|add friend|block|mute|report|hide|pin|tip|gift|donate|buy|shop now|sign (in|up|out)|log ?(in|out))\b", re.I)

# Each site: its home feed, the kind of visit it gets, which links are posts, its search, and how it shows that no
# one is signed in (`out`: elements; `out_paths`: where it sends you) or that it wants the person (`check_paths`).
SITES: dict[str, dict[str, Any]] = {
    "facebook": {
        "name": "Facebook", "home": "https://www.facebook.com/", "hosts": ("facebook.com",), "kind": "feed",
        "posts": r"^/(watch/?\?v=\d|reel/\d|photo/?\?fbid=|[^/]+/(posts|videos)/[\w.-]+|groups/[^/]+/posts/\d)",
        "search": "https://www.facebook.com/search/top/?q={q}",
        "out": 'input[name="pass"], form[action*="/login"], [data-testid="royal_login_button"]',
        "out_paths": r"^/(login|recover|r\.php)|login\.php", "check_paths": r"^/(checkpoint|confirmemail|two_step_verification|auth_platform)",
    },
    "instagram": {
        "name": "Instagram", "home": "https://www.instagram.com/", "hosts": ("instagram.com",), "kind": "feed",
        "posts": r"^/(p|reel|reels)/[\w-]+/?$",
        "search": "https://www.instagram.com/explore/search/keyword/?q={q}",
        "out": 'input[name="password"], a[href^="/accounts/login"], a[href^="/accounts/emailsignup"]',
        "out_paths": r"^/accounts/(login|emailsignup|signup)", "check_paths": r"^/(challenge|accounts/suspended|accounts/disabled|accounts/onetap)",
    },
    "x": {
        "name": "X", "home": "https://x.com/home", "hosts": ("x.com", "twitter.com"), "kind": "feed",
        "posts": r"^/\w{1,15}/status/\d+/?$",
        "search": "https://x.com/search?q={q}&src=typed_query",
        "out": 'a[href="/login"], a[href="/i/flow/login"], a[href="/i/flow/signup"], input[name="password"], input[autocomplete="username"]',
        # Signed out, /home sends you to "/" (signed in, "/" goes on to /home).
        "out_paths": r"^/($|\?|i/flow/(login|signup)|login|signup)", "check_paths": r"^/account/(access|suspended|locked)",
    },
    "tiktok": {
        "name": "TikTok", "home": "https://www.tiktok.com/foryou", "hosts": ("tiktok.com",), "kind": "video",
        "posts": r"^/@[\w.-]+/video/\d+",
        "search": "https://www.tiktok.com/search?q={q}",
        "out": '[data-e2e="top-login-button"], #header-login-button, [data-e2e="nav-login-button"], [data-e2e="login-modal"]',
        "out_paths": r"^/(login|signup)", "check_paths": r"^/(verify|account/suspended)",
    },
    "youtube": {
        "name": "YouTube", "home": "https://www.youtube.com/", "hosts": ("youtube.com",), "kind": "video",
        "posts": r"^/(watch\?v=[\w-]+|shorts/[\w-]+)",
        "search": "https://www.youtube.com/results?search_query={q}",
        "out": 'a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"]',
        "out_paths": r"^/(signin)", "check_paths": r"^/(verify_age|verify)",
    },
    "linkedin": {
        "name": "LinkedIn", "home": "https://www.linkedin.com/feed/", "hosts": ("linkedin.com",), "kind": "feed",
        "posts": r"^/(feed/update/urn:li:(activity|share|ugcPost):\d+|posts/[\w-]+)",
        "search": "https://www.linkedin.com/search/results/content/?keywords={q}",
        # Never a person's profile: LinkedIn tells them who looked.
        "skip": r"^/(in|mynetwork|jobs|company)/",
        "out": 'input[name="session_password"], a[href*="/login"][data-tracking-control-name], a.nav__button-secondary',
        "out_paths": r"^/(login|authwall|uas/login|signup|checkpoint/rm/sign-in|$)", "check_paths": r"^/checkpoint/(challenge|lg)",
    },
    "reddit": {
        "name": "Reddit", "home": "https://www.reddit.com/", "hosts": ("reddit.com",), "kind": "feed",
        "posts": r"^/r/\w+/comments/\w+",
        "search": "https://www.reddit.com/search/?q={q}",
        "out": '#login-button, a[href^="https://www.reddit.com/login"], a[href^="/login"], faceplate-tracker[noun="login"]',
        "out_paths": r"^/(login|register|account/login)", "check_paths": r"^/(verification|account/suspended)",
    },
    "pinterest": {
        "name": "Pinterest", "home": "https://www.pinterest.com/", "hosts": ("pinterest.com",), "kind": "feed",
        "posts": r"^/pin/\d+/?$",
        "search": "https://www.pinterest.com/search/pins/?q={q}",
        "out": '[data-test-id="simple-login-button"], [data-test-id="login-button"], [data-test-id="simple-signup-button"], input[name="password"]',
        "out_paths": r"^/(login|signup)", "check_paths": r"^/(verify|account_suspended)",
    },
    "threads": {
        "name": "Threads", "home": "https://www.threads.com/", "hosts": ("threads.com", "threads.net"), "kind": "feed",
        "posts": r"^/@[\w.]+/post/[\w-]+/?$",
        "search": "https://www.threads.com/search?q={q}",
        "out": 'a[href^="/login"], input[name="password"]',
        "out_paths": r"^/login", "check_paths": r"^/(challenge|accounts/suspended)",
    },
}

# What a visit does on each kind of site (relative), as the Browse step's weights. "links" opens a post only.
WEIGHTS: dict[str, dict[str, Any]] = {
    "feed":  {"read": 6.0, "hover": 1.2, "mouse": 1.0, "links": 0.9, "watch": 0.8, "depth": 0.15, "stride": (0.5, 1.0)},
    # A scroll on a short-video site goes on to the next video.
    "video": {"watch": 5.0, "read": 2.0, "mouse": 0.8, "hover": 0.5, "links": 0.7, "depth": 0.20, "stride": (0.6, 1.0)},
}
# The step's "What it does" choices: the visit's own names for them.
CHOICES = {"scroll": "read", "watch": "watch", "posts": "links", "hover": "hover", "mouse": "mouse"}

LOAD_WAIT = 30   # seconds more a page still coming in gets before the visit gives up on it

# Is anyone signed in? Elements that say no one is (shown ones only), or a password field anywhere in view; "loading"
# while the document is still coming in (nothing it lacks says anything yet).
OUT_JS = r"""(sel) => {
  if (document.readyState === 'loading' || !document.body) return 'loading';
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < innerHeight; };
  for (const el of document.querySelectorAll(sel + ', input[type=password]')) if (shown(el)) return el.outerHTML.slice(0, 120);
  return null; }"""


def site_of(key: str | dict) -> dict:
    if isinstance(key, dict):
        return key
    if str(key) == "gmail":
        import gmail
        return gmail.SITE
    s = SITES.get(str(key))
    if s is None:
        raise FlowError("value", f"Masq has no social site called {key!r}.")
    return s


def weights(kind: str, do: list[str] | None) -> dict[str, Any]:
    """The weights a visit works to: the kind of site's own, or only what the person ticked (search isn't one)."""
    base = WEIGHTS.get(kind) or WEIGHTS["feed"]
    acts = [CHOICES[c] for c in do or [] if c in CHOICES]
    if not acts:
        return dict(base)
    return {**{a: base.get(a) or browse.FALLBACK[a] for a in acts}, "depth": base["depth"], "stride": base["stride"]}


def _host(url: str) -> str:
    return (urlparse(url).hostname or "").lower().removeprefix("www.").removeprefix("m.")


def on_site(s: dict, url: str) -> bool:
    h = _host(url)
    return any(h == x or h.endswith("." + x) for x in s["hosts"])


def is_post(s: dict, link: dict) -> bool:
    """A link this visit may open: one to a post or a video on the same site, in this tab, saying nothing that acts
    on the account, and to nowhere a visit never goes."""
    href = str(link.get("href") or "")
    if not href or link.get("blank") or link.get("form") or link.get("dl") or not on_site(s, href):
        return False
    u = urlparse(href)
    path = u.path + (f"?{u.query}" if u.query else "")
    if NEVER.search(path) or (s.get("skip") and re.search(s["skip"], u.path)):
        return False
    if ACTS_ON_ACCOUNT.search(str(link.get("label") or "")):
        return False
    return bool(re.search(s["posts"], path))


async def where(run: Run, w: Any, s: dict) -> tuple[str, str]:
    """("ok", ""), ("signed_out", why) or ("check", why): whether the site shows a signed-in member's pages.
    Looks from our own script world, never the page's."""
    page, _hands, d = await w.tools()
    u = urlparse(page.url)
    path = u.path or "/"
    full = path + (f"?{u.query}" if u.query else "")
    if s.get("check_paths") and re.search(s["check_paths"], full):
        return "check", f"{s['name']} wants you to confirm the account ({path})"
    if not on_site(s, page.url):
        return "signed_out", f"{s['name']} sent the browser to {_host(page.url) or page.url}"
    if s.get("out_paths") and re.search(s["out_paths"], full):
        return "signed_out", f"{s['name']} shows its sign-in page"
    sign = "loading"
    for _ in range(LOAD_WAIT):
        try:
            sign = await d.call(OUT_JS, s.get("out") or "input[type=password]")
        except Exception:
            sign = "loading"   # the page changed under the question: asked again, never taken for "signed in"
        if sign != "loading":
            break
        await run.sleep(1.0)
    if sign == "loading":
        raise FlowError("navigation", f"{s['name']} didn't finish loading, so Masq can't tell whether anyone is signed in.")
    if sign:
        return "signed_out", f"{s['name']} shows a sign-in button or form"
    return "ok", ""


async def accept_cookies(w: Any) -> None:
    """A cookie banner in the way is answered as warm-up answers one (EU visitors get one on most of these sites)."""
    from warmup import find_consent

    page, hands, d = await w.tools()
    found = await find_consent(page)
    if not found:
        return
    box = await w.steady(found[0])
    if box and box["width"] > 1 and box["height"] > 1:
        await w.pointer(hands, d)
        await hands.click(box)
        await w.breathe(hands, 900)


async def go(run: Run, w: Any, url: str) -> None:
    try:
        await run.until(w.page.goto(url, wait_until="commit", timeout=90_000), limit=False)
    except Stopped:
        raise
    except Exception as e:
        raise FlowError("navigation", f"Couldn't open {url}: {first_line(e)}")
    from warmup import challenged
    for _ in range(15):                          # an automatic check (Cloudflare, Reddit's) passes by itself in seconds
        try:
            await run.until(w.page.wait_for_load_state("domcontentloaded", timeout=15_000), limit=False)
        except Stopped:
            raise
        except Exception:
            pass
        if not await challenged(w.page):
            break
        await run.sleep(1.0)
    await w.landed(run)
    _page, hands, _d = await w.tools()
    await w.breathe(hands, 1500)                # feeds fill in after the page itself has loaded


async def visit(run: Run, w: Any, site: str | dict, *, seconds: float, do: list[str] | None = None, query: str = "") -> dict:
    """One visit to a social site the profile is signed in to. Returns `{site, state, detail, seconds, done, searched}`;
    `state` is "ok", "signed_out" or "check" (the visit stopped at once on the last two). Gmail is visited as its
    own kind of site (gmail.py), and may also be "disabled"."""
    s = site_of(site)
    if s.get("kind") == "mail":
        import gmail
        return await gmail.visit(run, w, s, seconds=seconds)
    key = s.get("key") or next((k for k, v in SITES.items() if v is s), s["name"])
    started = time.monotonic()
    await go(run, w, s["home"])
    await accept_cookies(w)
    state, why = await where(run, w, s)
    if state != "ok":
        return {"site": key, "state": state, "detail": why, "seconds": time.monotonic() - started, "done": {}, "searched": False}
    plan = weights(s["kind"], do)
    v = browse.Visit(run, w, plan)
    v.home = w.page.url
    v.link_ok = lambda link: is_post(s, link)
    if s["kind"] == "video":
        v.inner, v.stay = {"watch": 6.0, "read": 1.0, "mouse": 1.0}, (15.0, 70.0)
    else:
        v.inner, v.stay = {"read": 5.0, "mouse": 1.2, "hover": 1.0, "watch": 1.0}, (8.0, 30.0)
    searching = bool(query.strip()) and bool(s.get("search")) and (not do or "search" in do)
    left = max(1.0, seconds - (time.monotonic() - started))
    await v.spend(left * (0.6 if searching else 1.0), plan)
    searched = False
    if searching and seconds - (time.monotonic() - started) > 10:
        searched = True
        await go(run, w, s["search"].format(q=quote_plus(query.strip())))
        state, why = await where(run, w, s)
        if state != "ok":
            return {"site": key, "state": state, "detail": why, "seconds": time.monotonic() - started, "done": v.done, "searched": False}
        v.home = w.page.url
        await v.spend(max(1.0, seconds - (time.monotonic() - started)), plan)
    # Signed out under it (the site ended the session)?
    state, why = await where(run, w, s) if on_site(s, w.page.url) else ("ok", "")
    return {"site": key, "state": state, "detail": why, "seconds": time.monotonic() - started, "done": v.done, "searched": searched}


NAMES = {"read": "scrolled", "watch": "watched", "links": "opened a post", "hover": "hovered", "mouse": "moved the mouse", "close": "closed a pop-up"}


def summary(result: dict) -> str:
    if result.get("site") == "gmail":
        import gmail
        return gmail.summary(result)
    did = ", ".join(f"{NAMES.get(a, a)} {n}×" for a, n in (result.get("done") or {}).items())
    return (did or "looked at the feed") + (", searched" if result.get("searched") else "")
