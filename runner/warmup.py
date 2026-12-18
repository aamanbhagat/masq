"""Automated profile warm-up: a resident of the profile's country, browsing as people there do, for weeks.

Three parts:
* planning (pure, tested): a persona derived from the fingerprint seed and the country (hours, habits, tastes), a
  build schedule in the exit IP's local time, and the upkeep that follows it;
* what a session browses comes from region.py: the country's news by topic, its music chart, what it reads on
  Wikipedia and searches for, in its own languages;
* one session (`run_session`), run inside an already-open browser context and driven by Masq's own
  hands (hands.py, through the flow machinery), so a profile moves and types the same in warm-up and in flows.

Hard rules, enforced here and not configurable: never solve a challenge or CAPTCHA (leave the site), never click ads
or sponsored results, never log in, sign up, submit forms, buy or post, never go near adult or gambling pages.
"""
from __future__ import annotations

import asyncio
import math
import random
import re
import sys
import time
from datetime import date as Date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

import region


def first_line(e: BaseException) -> str:
    """An error's first line, or its kind when it has no text (a timeout often has none). As flow.first_line: the
    flow engine is loaded only once a session has a browser."""
    text = str(e).strip()
    return text.splitlines()[0] if text else type(e).__name__

try:
    from zoneinfo import ZoneInfo  # Python 3.9+
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore

# ---------------------------------------------------------------------------
# Persona and schedule (pure)
# ---------------------------------------------------------------------------

# Local hours a person of each type tends to browse in.
CHRONOTYPES = {"morning": (7, 13), "daytime": (10, 19), "evening": (17, 24)}
MIN_GAP_MIN = 90          # minutes between two sessions on the same day
MISSED_AFTER = timedelta(hours=3)
MAX_DAYS = 21             # the longest build; upkeep carries on after it
UPKEEP_WEEKS = 4          # how far ahead upkeep is planned at a time
# Minutes a session spends on one social account (the low and high ends): a few at first, more as the build goes on.
def social_minutes(day: int, upkeep: bool) -> tuple[float, float]:
    if upkeep:
        return 3.0, 7.0
    if day <= 2:
        return 2.0, 4.0
    if day <= 5:
        return 3.0, 6.0
    if day <= 9:
        return 4.0, 8.0
    return 5.0, 10.0


SOCKS4 = "Warm-up can't run through a SOCKS4 proxy. Change this profile's proxy to SOCKS5 or HTTP first."

# What people follow, and how many do. Sections of the country's own news first; then pastimes, each looked up by
# the country's own word for it (region.phrases).
NEWS_TASTES = {"sports": 0.55, "entertainment": 0.55, "technology": 0.35, "world": 0.25, "business": 0.25, "health": 0.25, "science": 0.15}
PASTIMES = {"cooking": "recipe", "travel": "travel", "games": "games", "cars": "cars", "fashion": "fashion"}
PASTIME_TASTES = {"cooking": 0.35, "travel": 0.30, "games": 0.30, "cars": 0.25, "fashion": 0.20}


def _weighted(r: random.Random, weights: dict[str, float], n: int) -> list[str]:
    """`n` different keys, the heavier ones likelier."""
    left, out = dict(weights), []
    while left and len(out) < n:
        k = r.choices(list(left), list(left.values()))[0]
        out.append(k)
        del left[k]
    return out


def persona(seed: int, country: str = "US", lang: str | None = None) -> dict:
    """Stable per profile (same seed, same person), different between profiles. The habits (hours, pace) depend on
    the seed alone; the tastes on the seed and the country the profile lives in. `lang` is the browser's language."""
    r = random.Random(f"masq-persona-{seed}")
    kind = r.choice(list(CHRONOTYPES))
    lo, hi = CHRONOTYPES[kind]
    lo = max(6, lo + r.choice([-1, 0, 0, 1]))
    hi = min(24, hi + r.choice([-1, 0, 0, 1]))
    p = {
        "chronotype": kind,
        "active_hours": [lo, hi],
        "max_sessions_per_day": r.choice([1, 2, 2, 3]),
        "session_minutes": round(r.uniform(8, 16), 1),   # median length
        "wpm": r.randint(180, 300),                       # reading speed
        "read_fraction": round(r.uniform(0.35, 0.8), 2),  # how much of an article they read
        "back_chance": round(r.uniform(0.2, 0.5), 2),
        "new_tab_chance": round(r.uniform(0.05, 0.3), 2),  # opens search results in tabs of their own
        "video_chance": round(r.uniform(0.15, 0.4), 2),
        "result_bias": round(r.uniform(0.25, 0.45), 2),   # how strongly they pick the top result
    }
    country = (country or "US").upper()
    pack = region.pack(country)
    t = random.Random(f"masq-tastes-{seed}-{country}")
    # The language they read in: the browser's own when the country speaks it, else one of the country's by its share.
    # A country that isn't in the list has no languages of its own here: the browser's is taken, whatever it is.
    spoken = [code for code, _ in pack["langs"]]
    main = lang if lang and (lang in spoken or not pack["known"]) else t.choices(spoken, [share for _, share in pack["langs"]])[0]
    second = lang if lang and lang != main else next((code for code, share in pack["langs"] if code != main and t.random() < share), None)
    words = region.phrases(main, country)
    tastes = {**NEWS_TASTES, **{k: wt for k, wt in PASTIME_TASTES.items() if words.get(PASTIMES[k])}}
    engines = {e: share for e, share in pack["engines"].items() if e in ENGINES} or {"google": 1.0}
    cities = pack["cities"]
    p.update({
        "country": country,
        "langs": [main] + ([second] if second else []),
        "engine": t.choices(list(engines), list(engines.values()))[0],
        "interests": ["nation"] + _weighted(t, tastes, t.choice([2, 3, 3, 4])),   # the local news, and what else they follow
        "homes": t.randint(4, 8),                          # how many sites they keep going back to
        "shops": t.sample(pack["shops"], min(len(pack["shops"]), t.choice([1, 2, 2]))),
        "city": t.choices(cities, [1 / (i + 1) for i in range(len(cities))])[0] if cities else None,
        "depth": round(t.uniform(0.25, 0.7), 2),           # how often they go on to another page of a site
        "refine_chance": round(t.uniform(0.1, 0.35), 2),   # searches again in other words
        "music_share": round(t.uniform(0.45, 0.85), 2),    # how much of what they watch is music
        "skip_day": round(t.uniform(0.05, 0.2), 2),        # people don't browse every single day
        "weekend_late": t.choice([0, 1, 1, 2]),            # hours later they start on a day off
        "weekend_longer": round(t.uniform(1.0, 1.4), 2),
        "upkeep_per_week": t.choice([2, 2, 3]),
    })
    return p


# Errors of the connection itself, not of the site asked for: the proxy didn't answer (a rotating or mobile one
# changing its IP, say) or this computer was offline. A persona site that met one isn't counted as failing.
OUR_SIDE = re.compile(r"ERR_(PROXY_CONNECTION_FAILED|INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|NETWORK_ACCESS_DENIED)"
                      r"|NS_ERROR_(PROXY_CONNECTION_REFUSED|OFFLINE|UNKNOWN_PROXY_HOST)")


# A host that has no address, or nothing listening, at that name: tried once more with www. before it.
NO_HOST = re.compile(r"ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|CONNECTION_REFUSED|CONNECTION_TIMED_OUT|ADDRESS_UNREACHABLE"
                     r"|TUNNEL_CONNECTION_FAILED|SOCKS_CONNECTION_FAILED|SOCKS_CONNECTION_HOST_UNREACHABLE|CERT_COMMON_NAME_INVALID)"
                     r"|NS_ERROR_(UNKNOWN_HOST|CONNECTION_REFUSED|NET_TIMEOUT)")


def pack_site(text: str) -> str:
    """A persona pack's site as an address's host (and port, if it has one): "https://www.Example.com/a" and
    "example.com" are both "example.com". Anything that isn't one is ""."""
    text = text.strip()
    u = urlparse(text if "://" in text else f"https://{text}")
    host = (u.netloc.rsplit("@", 1)[-1] if u.scheme in ("http", "https") else "").lower().removeprefix("www.")
    return host if re.fullmatch(r"[a-z0-9.-]+(:\d+)?", host) and not host.startswith(".") else ""


def hobby_pack(raw: Any, skip: Any = None) -> dict | None:
    """A persona pack (made with AI in Masq, or by hand) as a session uses it: the interests that have something in
    them, each with its searches, videos and sites, the words and sites warm-up keeps away from left out, and the sites
    in `skip` (ones that refused this profile, or never answered, twice) dropped. `focus`: the share of a session that
    goes to the persona's interests, 0.2 to 0.9; the rest is the ordinary life of someone in the profile's country."""
    if not isinstance(raw, dict):
        return None
    skip = {str(s).lower() for s in skip or []}
    interests = []
    for it in raw.get("interests") or []:
        if not isinstance(it, dict):
            continue
        words = lambda k: [w for w in dict.fromkeys(" ".join(str(x).split()) for x in it.get(k) or [] if isinstance(x, str))
                           if w and len(w) <= 120 and not region.blocked(w)]
        sites = [s for s in dict.fromkeys(pack_site(s) for s in it.get("sites") or [] if isinstance(s, str))
                 if s and "." in s and s not in skip and not region.blocked_url(f"https://{s}/")]
        found = {"name": str(it.get("name") or "")[:60], "weight": min(3.0, max(1.0, float(it.get("weight") or 1))),
                 "searches": words("searches"), "videos": words("videos"), "sites": sites}
        if found["searches"] or found["videos"] or found["sites"]:
            interests.append(found)
    if not interests:
        return None
    try:
        focus = float(raw.get("focus") if raw.get("focus") is not None else 0.55)
    except (TypeError, ValueError):
        focus = 0.55
    return {"name": str(raw.get("name") or "")[:80], "focus": min(0.9, max(0.2, focus)), "interests": interests}


def _lognormal(rng: random.Random, median: float, sigma: float) -> float:
    return math.exp(math.log(median) + rng.gauss(0, sigma))


def _window(p: dict, tz: Any, day: Date, weekend: list[int]) -> tuple[datetime, datetime, bool]:
    """The hours this person browses in on `day`, and whether it is one of their days off (they start later then)."""
    lo, hi = p["active_hours"]
    off = day.weekday() in weekend
    if off:
        lo = min(lo + int(p.get("weekend_late") or 0), hi - 3)
    midnight = datetime(day.year, day.month, day.day, tzinfo=tz)
    return midnight + timedelta(hours=lo), midnight + timedelta(hours=hi), off


def plan_schedule(seed: int, days: int, tz_name: str, start: datetime, rng: random.Random | None = None, country: str = "US") -> list[dict]:
    """The build: sessions over `days` calendar days, inside the persona's active hours in `tz_name`.

    Returns [{"at": ISO UTC, "minutes": float, "day": 1..days}], sorted. Day 1 always has a
    session: soon after `start` if today's window is still open, otherwise tomorrow. It starts gently (one short
    session a day for the first two days) and grows to the person's own rhythm; later days are sometimes skipped,
    days off start later and run longer, and no two sessions on a day are closer than MIN_GAP_MIN.
    """
    if ZoneInfo is None:
        raise RuntimeError("Python 3.9+ is required for time zones")
    rng = rng or random.Random()
    p = persona(seed, country)
    weekend = region.pack(country)["weekend"]
    tz = ZoneInfo(tz_name)
    now = start.astimezone(tz)
    earliest = now + timedelta(minutes=rng.uniform(5, 25))

    first = now.date()
    if earliest > _window(p, tz, first, weekend)[1] - timedelta(minutes=20):
        first += timedelta(days=1)
    out: list[dict] = []
    for d in range(days):
        date = first + timedelta(days=d)
        if d > 0 and rng.random() < p["skip_day"]:
            continue
        w0, w1, off = _window(p, tz, date, weekend)
        if date == now.date():
            w0 = max(w0, earliest)
        span = (w1 - w0).total_seconds() / 60
        most = 1 if d < 2 else min(2, p["max_sessions_per_day"]) if d < 4 else p["max_sessions_per_day"]
        n = rng.randint(1, most)
        # Day 1 starts near the window opening (or right away today); the rest anywhere in it.
        times = [rng.uniform(0, min(60, max(span - 30, 1))) if d == 0 else rng.uniform(0, max(span - 30, 1))]
        for _ in range(60):
            if len(times) >= n:
                break
            m = rng.uniform(0, max(span - 30, 1))
            if all(abs(m - t) >= MIN_GAP_MIN for t in times):
                times.append(m)
        length = p["session_minutes"] * (0.7 if d < 2 else 1.0) * (p["weekend_longer"] if off else 1.0)
        for m in sorted(times):
            at = w0 + timedelta(minutes=m, seconds=rng.uniform(0, 59))
            minutes = min(35.0, max(4.0, _lognormal(rng, length, 0.35)))
            out.append({"at": at.astimezone(timezone.utc).isoformat(), "minutes": round(minutes, 1), "day": d + 1})
    out.sort(key=lambda s: s["at"])
    return out


def plan_upkeep(seed: int, tz_name: str, start: datetime, rng: random.Random | None = None, country: str = "US",
                born: datetime | None = None, weeks: int = UPKEEP_WEEKS) -> list[dict]:
    """After the build: two or three short sessions a week (the person's own number), on different days, from the
    day after `start`, for `weeks` weeks. `day` counts from the day the warm-up began (`born`)."""
    if ZoneInfo is None:
        raise RuntimeError("Python 3.9+ is required for time zones")
    rng = rng or random.Random()
    p = persona(seed, country)
    weekend = region.pack(country)["weekend"]
    tz = ZoneInfo(tz_name)
    today, day_one = start.astimezone(tz).date(), (born or start).astimezone(tz).date()
    out: list[dict] = []
    for week in range(weeks):
        for offset in sorted(rng.sample(range(7), int(p["upkeep_per_week"]))):
            date = today + timedelta(days=1 + 7 * week + offset)
            w0, w1, off = _window(p, tz, date, weekend)
            at = w0 + timedelta(minutes=rng.uniform(0, max((w1 - w0).total_seconds() / 60 - 30, 1)), seconds=rng.uniform(0, 59))
            minutes = min(20.0, max(4.0, _lognormal(rng, p["session_minutes"] * 0.7 * (p["weekend_longer"] if off else 1.0), 0.3)))
            out.append({"at": at.astimezone(timezone.utc).isoformat(), "minutes": round(minutes, 1), "day": (date - day_one).days + 1, "upkeep": True})
    out.sort(key=lambda s: s["at"])
    return out


def sitting(local: datetime, weekend: list[int], p: dict) -> tuple[str, dict[str, float]]:
    """What a session is like by the hour and the day: its name, and how much of each thing it holds. A morning is
    the sites one reads every day; an evening or a day off has more video and more looking round shops."""
    mix = {"home": 0.30, "search": 0.28, "video": float(p.get("video_chance") or 0.25), "wiki": 0.07, "shop": 0.08, "revisit": 0.06, "target": 0.12}
    if 5 <= local.hour < 11:
        name = "a morning check"
        mix.update(home=mix["home"] * 1.7, video=mix["video"] * 0.5, shop=mix["shop"] * 0.6)
    elif local.hour >= 19 or local.hour < 5:      # a session may start up to three hours late: past midnight it is still the evening
        name = "an evening"
        mix.update(video=mix["video"] * 1.7, shop=mix["shop"] * 1.3, home=mix["home"] * 0.8)
    else:
        name = "daytime"
        mix.update(search=mix["search"] * 1.3)
    if local.weekday() in weekend:
        name += " on a day off"
        mix.update(video=mix["video"] * 1.25, shop=mix["shop"] * 1.4, search=mix["search"] * 0.85)
    return name, mix


def region_of(locale: str | None) -> tuple[str, str]:
    """('de', 'DE') from 'de-DE'. Falls back to English / US."""
    m = re.match(r"^([a-z]{2,3})(?:[-_]([A-Za-z]{2}))?", (locale or "").strip())
    if not m:
        return "en", "US"
    return m.group(1).lower(), (m.group(2) or "US").upper()


# ---------------------------------------------------------------------------
# Page helpers
# ---------------------------------------------------------------------------

# Consent buttons with stable ids/attributes on the most common consent tools.
CONSENT_SELECTORS = [
    "#L2AGLb",                                            # Google "Accept all"
    "ytd-consent-bump-v2-lightbox button[aria-label*='ccept' i]",
    "#onetrust-accept-btn-handler",                       # OneTrust
    "#didomi-notice-agree-button",                        # Didomi
    "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll", "#CybotCookiebotDialogBodyButtonAccept",  # Cookiebot
    ".qc-cmp2-summary-buttons button[mode='primary']",    # Quantcast
    "button.fc-cta-consent",                              # Google Funding Choices
    "[data-testid='uc-accept-all-button']",               # Usercentrics
    "#truste-consent-button",                             # TrustArc
    "#accept-recommended-btn-handler",
]
# "Accept" in the languages of most proxy exits. Matched only inside cookie/consent banners.
ACCEPT_WORDS = re.compile(
    r"^\s*(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree( and (continue|close))?|got it|ok(ay)?|"
    r"alle akzeptieren|akzeptieren|zustimmen|alle zulassen|einverstanden|tout accepter|accepter( et fermer)?|j'accepte|"
    r"aceptar( todo| todas)?|acepto|accetta( tutto| tutti)?|accetto|aceitar( tudo| todos)?|aceito|"
    r"alles accepteren|accepteren|akkoord|akceptuj[eę]|zaakceptuj( wszystkie)?|zgadzam si[eę]|"
    r"принять( все)?|согласен|прийняти|kabul et|kabul ediyorum|tümünü kabul et|"
    r"同意|すべて同意|同意する|接受|全部接受|모두 동의|동의|수락|"
    r"قبول|موافق|स्वीकार करें|स्वीकार|setuju|terima|terima semua|chấp nhận|đồng ý|ยอมรับ|"
    r"godta( alle)?|acceptera( alla)?|godkänn|hyväksy( kaikki)?|accepta( tot)?|elfogad(om)?|"
    r"souhlasím|přijmout( vše)?|prihvati|sutinku|piekrītu|nõustun|αποδοχή( όλων)?|συμφωνώ)\s*$",
    re.I,
)
BANNER = ("[role=dialog] button, [role=alertdialog] button, [class*=cookie i] button, [id*=cookie i] button, "
          "[class*=consent i] button, [id*=consent i] button, [class*=gdpr i] button, [aria-label*=cookie i] button")
CHALLENGE_TITLE = re.compile(r"just a moment|attention required|verify you are human|access denied|access to this page has been denied|are you a robot|unusual traffic", re.I)
CHALLENGE_FRAMES = ("challenges.cloudflare.com", "hcaptcha.com", "recaptcha/api2/anchor", "recaptcha/enterprise/anchor",
                    "recaptcha/api2/bframe", "recaptcha/enterprise/bframe", "/captcha")
# PerimeterX/HUMAN "Press & Hold": its frames are often blank, so the box it draws them in is looked for too.
CHALLENGE_BOXES = "#px-captcha"
# Search engines: home page, search box, organic result links, containers that hold ads, and the link to the next
# page of results (where the engine has one that is a link). `keep`: a check in the page that a link is a natural
# result, for engines whose pages don't mark their ads in a way a selector can rule out. It names what a natural
# result looks like, not what an ad looks like, so a page that changes yields nothing to open, never an ad.
# Checked live on 2026-12-04. Yandex is not here: it answered every try with a CAPTCHA, so how its results page marks
# ads could not be seen; a profile in a country that uses it searches with the next engine its country uses.
ENGINES = {
    "google": {"name": "Google", "home": "https://www.google.com/", "box": "textarea[name=q], input[name=q]", "done": ("/search", "/sorry/"),
               "results": "#rso a:has(h3)", "ads": "[data-text-ad], #tads, #bottomads, [aria-label*='Sponsored' i]", "next": "#pnnext"},
    "bing": {"name": "Bing", "home": "https://www.bing.com/", "box": "#sb_form_q, textarea[name=q]", "done": ("/search",),
             "results": "#b_results li.b_algo h2 a", "ads": "li.b_ad, .b_adTop, .b_adBottom, [aria-label*='Ad' i]", "next": "a.sb_pagN"},
    "duckduckgo": {"name": "DuckDuckGo", "home": "https://duckduckgo.com/", "box": "textarea[name=q], input[name=q], #searchbox_input", "done": ("q=",),
                   "results": "a[data-testid=result-title-a]", "ads": "[data-testid=ad], .result--ad"},
    # Its web results sit in cards of the class Algo; answers, news and ads are other kinds of card.
    "yahoo_jp": {"name": "Yahoo! JAPAN", "home": "https://www.yahoo.co.jp/", "box": "input[name=p]", "done": ("search.yahoo.co.jp/search",),
                 "results": ".Algo a.sw-Card__titleInner", "ads": ".Ad, [class*='sponsor' i]", "next": "a[aria-label='次のページ']"},
    # Its class names are scrambled on every load. A natural result's link carries a 16-character id; a sponsored
    # one (they come first, under "Sponzorované výsledky") a short one.
    "seznam": {"name": "Seznam", "home": "https://www.seznam.cz/", "box": "input[name=q]", "done": ("search.seznam.cz",),
               "results": "h3 a[data-e-a=heading]", "ads": "[data-ad]", "keep": "(el) => /^[0-9a-f]{16}$/.test(el.dataset.lId || '')"},
    # Its ads go out through Naver's own addresses (which `internal` leaves out) and sit in blocks headed 광고 or
    # 파워링크; a natural result is a link straight to another site, outside such a block.
    "naver": {"name": "Naver", "home": "https://www.naver.com/", "box": "input[name=query]", "done": ("search.naver.com",),
              "results": "#main_pack a[href^='http'][target='_blank']:not([href*='naver.']):not([href*='pstatic.net'])",
              "ads": "#power_link_body, .ad_section, [class*='power_link']",
              "keep": "(el) => { if ((el.innerText || '').trim().length < 12) return false; "
                      "for (let e = el, i = 0; e && i < 9; e = e.parentElement, i++) { const t = e.innerText || ''; "
                      "if (t.length < 2500 && /광고|파워링크/.test(t.slice(0, 160))) return false; } return true; }"},
}
AD_HOSTS = ("googleadservices.com", "doubleclick.net", "googlesyndication.com", "bing.com/aclick", "duckduckgo.com/y.js")
SKIP_RESULT = re.compile(r"\.(pdf|docx?|xlsx?|pptx?|zip)(\?|$)|accounts\.google|/signin|/login|/register|/signup|/checkout|/cart", re.I)


async def find_consent(page: Any) -> tuple[Any, str] | None:
    """The 'accept' button of a cookie banner, if one is showing, and what it is (its label, or the selector that found it)."""
    for frame in [page.main_frame] + [f for f in page.frames if f != page.main_frame and re.search(r"consent|cmp|sp_message|privacy|cookie", f.url, re.I)]:
        try:
            for sel in CONSENT_SELECTORS:
                loc = frame.locator(sel).first
                if await loc.count() and await loc.is_visible():
                    return loc, sel
            buttons = frame.locator(BANNER if frame == page.main_frame else "button, [role=button]")
            for i in range(min(await buttons.count(), 25)):
                b = buttons.nth(i)
                if not await b.is_visible():
                    continue
                label = (await b.inner_text(timeout=1000)).strip()
                if label and len(label) <= 40 and ACCEPT_WORDS.match(label):
                    return b, label
        except Exception:
            continue
    return None




async def challenged(page: Any) -> str | None:
    """A bot check is showing (Cloudflare, CAPTCHA, Google 'unusual traffic')."""
    try:
        if "/sorry/" in page.url:
            return "google unusual traffic"
        if "js_challenge=" in page.url:
            return "javascript check"
        title = await page.title()
        if CHALLENGE_TITLE.search(title or ""):
            return title.strip()[:60]
        for f in page.frames:
            # Not the page itself: its own address may hold "/captcha" (a sign-up page), and the main frame has no
            # element, so asking for one threw and hid every check on that page.
            if f is not page.main_frame and any(s in f.url for s in CHALLENGE_FRAMES):
                # An invisible reCAPTCHA's badge (v3 has one too) sits in the corner of an ordinary page and asks
                # nothing. Its check is the challenge: a frame of its own, in the page all along, shown once it opens.
                if "/anchor" in f.url and "size=invisible" in f.url:
                    continue
                el = await f.frame_element()
                if await el.is_visible():
                    return urlparse(f.url).netloc
        if await page.locator(CHALLENGE_BOXES).first.is_visible():
            return "press and hold check"
    except Exception:
        return None
    return None


async def settle(page: Any, budget_s: float = 20, accept: Callable[[], Awaitable[str | None]] | None = None) -> str | None:
    """After a navigation: let an automatic check pass, accept cookies. Returns a challenge reason
    if the page is still blocked; the caller then leaves the site (never solves it)."""
    try:
        await page.wait_for_load_state("domcontentloaded", timeout=30000)
    except Exception:
        pass
    reason = await challenged(page)
    waited = 0.0
    while reason and waited < budget_s:  # Cloudflare's automatic check usually clears in ~15 s
        await asyncio.sleep(2)
        waited += 2
        reason = await challenged(page)
    if reason:
        return reason
    await asyncio.sleep(random.uniform(0.8, 2.0))
    if accept:
        await accept()
    return None


# ---------------------------------------------------------------------------
# Session
# ---------------------------------------------------------------------------

ENGINE_HOSTS = ("google.", "bing.com", "duckduckgo.com", "yandex.", "ya.ru", "naver.com", "seznam.cz", "yahoo.co.jp")
# An engine's own click-through redirects for organic results; its other pages are not results. Google's newer one
# (/goto?url=…) hides where it leads, so a result opened through it is checked again once it has arrived.
ENGINE_REDIRECTS = ("/url?", "/ck/a", "/l/?", "/goto?")
# Whose cookies a profile holds, by kind: what the report counts. Ordinary sites' own cookies are counted as sites.
COOKIE_FAMILIES = {
    "search": ("google.", "bing.com", "yandex.", "ya.ru", "naver.com", "seznam.cz", "yahoo."),
    "video": ("youtube.com",),
    "advertising": ("doubleclick.net", "googlesyndication.com", "adnxs.com", "criteo.com", "taboola.com", "outbrain.com", "rubiconproject.com",
                    "pubmatic.com", "amazon-adsystem.com", "adsrvr.org", "casalemedia.com", "openx.net", "bidswitch.net", "smartadserver.com",
                    "adform.net", "teads.tv", "3lift.com", "sharethrough.com", "scorecardresearch.com", "quantserve.com", "mc.yandex."),
    "social": ("facebook.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "linkedin.com", "pinterest.", "reddit.com", "vk.com"),
}


def on_host(host: str, marks: Any) -> bool:
    """`host` is one of `marks`, or under one: "bing.com" is www.bing.com, never climbing.com. A mark that ends in a
    dot is a name under any ending: "google." is google.de and www.google.co.uk."""
    host = "." + host.lower().rsplit("@", 1)[-1].split(":")[0]
    return any(("." + m) in host if m.endswith(".") else host.endswith("." + m) for m in marks)


def internal(href: str) -> bool:
    """A link to the search engine's own pages (news, videos, related searches), not a result."""
    u = urlparse(href)
    return on_host(u.netloc, ENGINE_HOSTS) and not any(r in href for r in ENGINE_REDIRECTS)


def site_of(url: str) -> str:
    return (urlparse(url).hostname or "").removeprefix("www.")


def engine_order(profile_engine: str | None, persona_engine: str | None, shares: dict[str, float]) -> list[str]:
    """The engine this person searches with, then the others their country uses, then the rest: each is the fallback
    when the one before refuses the proxy's IP. A profile whose own search engine was changed from Google keeps it."""
    first = profile_engine if profile_engine in ENGINES and profile_engine != "google" else persona_engine if persona_engine in ENGINES else "google"
    out: list[str] = []
    for e in [first, *sorted((e for e in shares if e in ENGINES), key=lambda e: -shares[e]), "google", "bing", "duckduckgo"]:
        if e not in out:
            out.append(e)
    return out


def cookie_families(cookies: list[dict], shops: list[str]) -> list[str]:
    """Which kinds of cookie a profile holds: search, video, advertising, social, shopping."""
    domains = {str(c.get("domain") or "").lstrip(".").lower() for c in cookies}
    kinds = {**COOKIE_FAMILIES, "shopping": tuple(shops) + ("amazon.", "ebay.", "aliexpress.")}
    return [kind for kind, marks in kinds.items() if any(on_host(d, marks) for d in domains)]


class Session:
    def __init__(self, ctx: Any, plan: dict):
        self.ctx = ctx
        self.plan = plan
        self.seed = int(plan.get("seed") or (plan.get("profile") or {}).get("fingerprint_seed") or 1)
        self.country = (plan.get("country") or "US").upper()
        self.lang = plan.get("lang") or "en"
        # A plan made before personas had tastes holds only the habits: the rest comes from the same seed.
        self.p = {**persona(self.seed, self.country, self.lang), **(plan.get("persona") or {})}
        self.langs = list(self.p["langs"])
        self.pack = region.pack(self.country)
        self.rng = random.Random()
        self.deadline = time.monotonic() + float(plan.get("minutes") or 10) * 60
        self.log: list[dict] = []
        self.visited: list[str] = []
        self.engines = engine_order(plan.get("search_engine"), self.p.get("engine"), self.pack["engines"])  # fallbacks if one refuses the IP
        self.feeds = region.Feeds(self.fetch, self.country, self.langs, self.rng)
        self.homes: list[dict] = [h for h in plan.get("homes") or [] if isinstance(h, dict) and h.get("url")]
        self.targets, self.revisit = list(plan.get("targets") or []), list(plan.get("revisit") or [])
        # The social accounts the person signed in to in this profile; a session looks at one to three of them.
        import social as sociallib
        self.socials = [k for k in plan.get("socials") or [] if k in sociallib.SITES]
        self.social_cap = self.rng.randint(1, min(3, len(self.socials))) if self.socials else 0
        self.social_done: list[dict] = []
        # A Gmail account the person signed in to in this profile (gmail.py): opened once in most sessions.
        self.gmail = "gmail" in (plan.get("socials") or [])
        self.gmail_done: dict | None = None
        # A persona pack (hobby_pack): what this person is into, beyond where they live.
        self.hobby = hobby_pack(plan.get("pack"), plan.get("pack_skip"))
        self.hobby_failed: list[dict] = []   # its sites that wouldn't open in this session, and why
        self.ip: str | None = None
        self.day = int(plan.get("day") or 1)
        self.asked: set[str] = set()   # what was searched for in this session: nothing twice
        self.blank: dict[str, int] = {}  # searches an engine answered with nothing this session could open
        self.opened: set[str] = set()    # the results opened in this session, by their wording: none twice
        self.been: set[str] = set()    # the home sites and shops looked at in this session
        self.videos = 0
        self.stats = {"searches": 0, "search_refused": 0, "refused": 0, "challenges": 0, "videos": 0}
        self.page: Any = None
        self.user_agent = "Mozilla/5.0"
        self.tabs: list[Any] = []  # pages to return to when a result opened in a new tab
        self.initial_pages: list[Any] = []
        self.world: Any = None     # Masq's own hands (the ones a flow uses), made on first use
        self.flow: Any = None

    # -- bookkeeping --
    def left(self) -> float:
        return self.deadline - time.monotonic()

    def note(self, kind: str, url: str = "", title: str = "", detail: str = "", count: bool = True) -> None:
        """`count`: a refusal or challenge is counted in the report (False: it was counted already, by the note of
        the page that showed it)."""
        entry = {"t": datetime.now(timezone.utc).isoformat(timespec="seconds"), "kind": kind}
        if url:
            entry["url"] = url[:300]
        if title:
            entry["title"] = title[:120]
        if detail:
            entry["detail"] = detail[:200]
        self.log.append(entry)
        if count and kind in ("refused", "challenge"):
            self.stats["refused" if kind == "refused" else "challenges"] += 1
        print(f"warmup {kind} {url} {detail}", file=sys.stderr)

    async def pause(self, lo: float, hi: float) -> None:
        """A pause of lo to hi seconds as a rule: mostly nearer the short end, now and then longer, as a person's are."""
        import hands as handslib

        await asyncio.sleep(max(0.0, min(handslib._lognorm(self.rng, math.sqrt(lo * hi), 0.45, lo * 0.8, hi * 1.5), self.left())))

    # -- input: Masq's own hands, with this profile's persona, exactly as in a flow --
    async def kit(self) -> tuple[Any, Any]:
        """The flow machinery for the tab in front: (world, run). Every press, key and wheel step of a session goes
        through it, so a profile is one person whether it is warming up or running a flow."""
        if self.world is None:
            import actions

            profile = self.plan.get("profile") or {"fingerprint_seed": self.seed}
            self.flow, self.world = await actions.run_flow(self.ctx, profile, self.plan.get("state_dir"), self.plan.get("engine") or "cloak",
                                                           {"flow": {"steps": []}, "run_id": "warmup"}, lambda _e: None, page=self.page)
            self.world.leaves_bot_checks = True    # no one is here to deal with one: the site is left
            self.world.look_first = False          # a session reads pages its own way (browse.py)
        # Each press is a step of its own, as in a flow: an element that never shows or stays covered is given up on
        # after 12 s of waiting for it. The waiting of the presses before must not count, or once a session had
        # waited 12 s in all, every press after it was given up on at once.
        self.flow.waiting_for = None
        self.flow.waited, self.flow.wait_limit = 0.0, 12.0
        self.world.page = self.page
        return self.world, self.flow

    async def press(self, loc: Any, kind: str | None = None, held: list[str] | None = None) -> None:
        """Scrolls to an element by wheel, moves to it and presses it, if it is really what is under the pointer.
        `held`: keys held down meanwhile (⌘ or Ctrl opens a link in a tab of its own)."""
        world, flow = await self.kit()
        await world.press_at(flow, {"__loc": loc}, kind=kind, modifiers=held)

    async def type_text(self, text: str) -> None:
        world, _flow = await self.kit()
        _page, hands, _d = await world.tools()
        await hands.type(text)

    async def key(self, combo: str) -> None:
        world, _flow = await self.kit()
        _page, hands, _d = await world.tools()
        await hands.shortcut(combo)

    async def look_around(self, seconds: float, kind: str = "article", do: list[str] | None = None) -> bool:
        """Is on the page for a while as the Browse step is: wheel, pointer, a hover, a selection, a click on what it
        reads (never on anything that acts), and with "links" a look at other pages of the same site. False when the
        site put up a bot check on the way: it has been left."""
        import browse
        from flow import FlowError

        world, flow = await self.kit()
        try:
            done = await browse.browse(flow, world, kind=kind, seconds=max(1.0, min(seconds, self.left())), do=do or ["scroll", "mouse", "hover", "select", "click"])
        except FlowError as e:
            if e.kind != "challenge":
                raise
            self.note("challenge", self.page.url, detail=f"{e.message}; left the site")
            return False
        if done.get("close"):
            self.note("popup", self.page.url, detail="closed a pop-up that covered the page")
        return True

    async def accept_consent(self) -> str | None:
        """Presses Accept on a cookie banner if one is showing."""
        found = await find_consent(self.page)
        if not found:
            return None
        try:
            world, _flow = await self.kit()
            _page, hands, d = await world.tools()
            box = await world.steady(found[0])
            if not box or box["width"] <= 1 or box["height"] <= 1:
                return None
            await world.pointer(hands, d)
            await hands.click(box)
        except Exception:
            return None
        self.note("consent", self.page.url, detail=f"accepted cookies ({found[1]})")
        return found[1]

    # -- what the country reads, hears and searches for --
    async def fetch(self, url: str) -> str | None:
        """Background data (the local lists of region.py, the exit-IP check).

        Never through `ctx.request`: Playwright's request client ignores the browser's proxy
        (it would go out from the real IP) and sends the profile's cookies. This goes through
        the profile's own proxy with no cookies at all.
        """
        import httpx

        from runner import redact

        proxy = self.plan.get("proxy") or None
        if proxy and "://" not in proxy:
            proxy = "http://" + proxy   # saved as host:port, which the browser reads as an HTTP proxy too
        try:
            async with httpx.AsyncClient(proxy=proxy, timeout=15,
                                         headers={"User-Agent": self.user_agent}, follow_redirects=True) as c:
                r = await c.get(url)
                return r.text if r.status_code == 200 else None
        except Exception as e:
            print(redact(f"warmup fetch failed: {url}: {e}"), file=sys.stderr)
            return None

    async def exit_ip(self) -> str | None:
        raw = await self.fetch("https://api.ipify.org?format=json")
        m = re.search(r'"ip"\s*:\s*"([^"]+)"', raw or "")
        return m.group(1) if m else None

    async def new_ip(self, ip: str | None) -> dict | None:
        """Whether this session may run on exit IP `ip`, which may not be the one the warm-up has seen so far.
        Rotating and mobile proxies hand out a new IP every so often, as a phone or home line does: with `follow_ip`
        on (the default) a new IP in the profile's own country is taken on and the session runs. One in another
        country, or one whose country can't be told, doesn't fit the profile's sites, language and clock: the
        session isn't run, and the result (`aborted`) says where the IP is so the warm-up can say why it paused."""
        expected = self.plan.get("expected_ip")
        if not expected or not ip or ip == expected:
            return None
        where = await asyncio.to_thread(region.exit_country, ip)
        if self.plan.get("follow_ip", True) and where == self.country:
            self.note("new_ip", detail=f"exit IP changed from {expected} to {ip}, still in {where}: carrying on with the new IP")
            return None
        self.note("ip", detail=f"exit IP changed from {expected} to {ip}" + (f" in {where}" if where else "") + "; session not run")
        return {"aborted": "ip_changed", "ip": ip, "country": where, "log": self.log, "visited": []}

    def follows(self) -> list[str]:
        """The sections of the news this person follows."""
        return [t for t in self.p["interests"] if t in region.NEWS_SECTIONS] or ["nation"]

    async def finish(self, word: str) -> str:
        """An everyday word as people here really search it: one of the search engine's own endings for it."""
        more = [s for s in await self.feeds.suggest(word + " ") if s.lower() != word.lower()]
        return self.rng.choice(more[:8]) if more else word

    async def query(self) -> str | None:
        """Something this person would look up now: a story from a section they follow, an everyday thing (the
        weather where they live, a recipe, how to do something), a pastime of theirs, or what the country is reading
        about and searching for. Never the same thing twice in a session."""
        if self.hobby and self.rng.random() < self.hobby["focus"]:
            q = await self.hobby_query("searches")
            if q:
                return q
        words = region.phrases(self.langs[0], self.country)
        for _ in range(8):
            kind = self.rng.choices(["story", "everyday", "pastime", "wiki", "trend"], [0.36, 0.24, 0.14, 0.14, 0.12])[0]
            q: str | None = None
            if kind == "story":
                items = await self.feeds.news(self.rng.choice(self.follows()))
                q = region.headline_query(self.rng.choice(items)["title"], self.rng) if items else None
            elif kind == "everyday":
                keys = [k for k in ("weather", "recipe", "tv", "horoscope", "how") if words.get(k)]
                key = self.rng.choice(keys) if keys else None
                if key == "weather" and self.p.get("city"):
                    q = f'{words[key]} {self.p["city"]}'.lower()
                elif key:
                    q = await self.finish(words[key])
            elif kind == "pastime":
                mine = [PASTIMES[t] for t in self.p["interests"] if t in PASTIMES and words.get(PASTIMES[t])]
                q = await self.finish(words[self.rng.choice(mine)]) if mine else None
            elif kind == "wiki":
                arts = await self.feeds.wiki()
                q = self.rng.choice(arts[:60])["title"].lower() if arts else None
            else:
                trends = await self.feeds.trends()
                q = self.rng.choice(trends) if trends else None
            if q and q not in self.asked and not region.blocked(q):
                self.asked.add(q)
                return q
        return None

    def interest(self, key: str) -> dict | None:
        """One of the persona's interests that has some `key` (searches, videos, sites), the heavier ones likelier."""
        have = [it for it in (self.hobby or {}).get("interests") or [] if it[key]]
        return self.rng.choices(have, [it["weight"] for it in have])[0] if have else None

    async def hobby_query(self, key: str) -> str | None:
        """Something this person looks up about what they are into: one of the persona's own searches (or videos),
        now and then as the search engine finishes it, so the same few words don't come back word for word."""
        for _ in range(6):
            it = self.interest(key) or self.interest("searches")
            if not it:
                return None
            fresh = [q for q in it[key] or it["searches"] if q not in self.asked]
            if not fresh:
                continue
            q = self.rng.choice(fresh)
            if key == "searches" and self.rng.random() < 0.3:
                more = [s for s in await self.feeds.suggest(q + " ") if s.lower() != q.lower() and s not in self.asked and not region.blocked(s)]
                if more:
                    self.asked.add(q)
                    q = self.rng.choice(more[:6])
            self.asked.add(q)
            return q
        return None

    async def settle_homes(self) -> None:
        """Chooses the sites this person keeps going back to, the first time and until there are enough: the papers
        of the sections they follow, in their country and language."""
        want = int(self.p.get("homes") or 5)
        if len(self.homes) >= want:
            return
        pools = {t: await self.feeds.news(t) for t in self.follows()}
        have = {site_of(h["url"]) for h in self.homes}
        # Where Google News has no edition for the country its lists were searched for, and may hold the neighbours'
        # papers: there only the country's own (by their address) are chosen.
        own = None if self.pack["news"].get(self.langs[0]) else "." + self.country.lower()
        new = [h for h in region.pick_homes(pools, want, self.seed, own) if site_of(h["url"]) not in have][: want - len(self.homes)]
        if new:
            self.homes += new
            self.note("homes", detail="reads " + ", ".join(site_of(h["url"]) for h in new))

    # -- behaviour --
    async def read(self, budget_s: float, kind: str = "article", hop: bool = True) -> float:
        """Reads the current page for as long as its text takes at this persona's reading speed (at most
        `budget_s`): wheeling down it, the pointer resting or drifting, as the Browse step does. Then, as often as
        this person does, goes on to another page of the same site, reads that too, and comes back."""
        page, started = self.page, time.monotonic()
        budget_s = min(budget_s, self.left())
        try:  # a person waits for the page to finish loading before reading
            await page.wait_for_load_state("load", timeout=10000)
        except Exception:
            pass
        words = []
        try:
            paras = page.locator("article p, main p, [role=main] p, p")
            for i in range(min(await paras.count(), 80)):
                el = paras.nth(i)
                txt = (await el.inner_text(timeout=800)).strip()
                if len(txt) > 60 and await el.is_visible():
                    words.append(len(txt.split()))
        except Exception:
            pass
        try:
            if not words:   # a page without paragraphs: look around a little
                stayed = await self.look_around(min(budget_s, self.rng.uniform(8, 25)), "any")
            else:
                keep = words[:max(2, int(len(words) * self.p["read_fraction"]))]
                need = sum(min(w / self.p["wpm"] * 60 * self.rng.uniform(0.5, 1.1), 25) for w in keep)
                stayed = await self.look_around(min(budget_s, max(6.0, need)), kind)
            if stayed and hop and self.left() > 45 and self.rng.random() < self.p["depth"] and await self.open_link():
                await self.read(min(budget_s, self.rng.uniform(25, 90)), kind, hop=False)
                await self.step_back()
        except Exception as e:
            self.note("error", page.url, detail=f"reading: {first_line(e)}")
            await self.pause(2, 5)
        return time.monotonic() - started

    async def open_link(self) -> bool:
        """Goes on to another page of this site by a link in view: one in the page's own content where there is one,
        never an ad, a sign-in, a basket or a download. The Browse step's own checks choose it, and check it again
        under the pointer just before the press."""
        import browse

        world, flow = await self.kit()
        v = browse.Visit(flow, world, {})
        v.ends.append(time.monotonic() + 20.0)
        page, hands, _d, _view = await v.tools()
        try:
            links = [a for a in (await v.look("links")).get("links") or [] if a["safe"]]
            links = [a for a in links if a["main"]] or links
            if not links:
                return False
            was = page.url
            x, y, width = browse._spot(v, hands, self.rng.choice(links))
            if not await v.press(x, y, width, "link"):
                return False
            for _ in range(30):
                if browse._bare(page.url) != browse._bare(was):
                    break
                await asyncio.sleep(0.3)
            else:
                return False
        except Exception:
            return False
        blocked = await settle(page, accept=self.accept_consent)
        if blocked or region.blocked_url(page.url):
            if blocked:
                self.note("challenge", page.url, detail=f"{blocked}; left the site")
            await self.step_back()
            return False
        self.note("link", page.url, await page.title())
        self.remember(page.url)
        return True

    async def goto(self, url: str, kind: str) -> bool:
        if kind != "target" and region.blocked_url(url):
            return False
        resp = None
        for attempt in range(2):
            try:
                resp = await self.page.goto(url, wait_until="domcontentloaded", timeout=45000)
                break
            except Exception as e:
                if attempt == 0 and ("ERR_" in str(e) or "NS_ERROR_" in str(e)):  # transient proxy/tunnel failure (NS_ERROR_: Firefox's name for one): one retry
                    await self.pause(3, 6)
                    continue
                self.note("error", url, detail=first_line(e))
                return False
        if resp is not None and resp.status in (403, 429):
            # The site refuses this exit IP (bad reputation or rate limit): leave, don't retry.
            self.note("refused", url, detail=f"the site refused this proxy IP (HTTP {resp.status})")
            return False
        if resp is not None and resp.status >= 400:
            # A page that isn't there, or a site that is down: nothing was read, and it isn't a site to come back to.
            self.note("error", url, detail=f"the site answered HTTP {resp.status}")
            return False
        blocked = await settle(self.page, accept=self.accept_consent)
        if blocked:
            self.note("challenge", url, detail=f"{blocked}; left the site")
            return False
        self.note(kind, self.page.url, await self.page.title())
        self.remember(self.page.url)
        return True

    def remember(self, url: str) -> None:
        host = urlparse(url).netloc
        if urlparse(url).scheme in ("http", "https") and not on_host(host, ENGINE_HOSTS):
            self.visited.append(url)

    async def step_back(self) -> bool:
        """One page back in this tab."""
        try:
            await self.page.go_back(wait_until="domcontentloaded", timeout=20000)
            return True
        except Exception:
            return False

    async def back(self) -> bool:
        """Back to the previous page: closes a tab the result opened, else history back."""
        if not self.tabs:
            return await self.step_back()
        try:
            await self.page.close()
            self.page = self.tabs.pop()
            await self.page.bring_to_front()
            return True
        except Exception:
            return False

    @property
    def search_ok(self) -> bool:
        return bool(self.engines)

    def drop_engine(self, name: str, why: str, refused: bool = True, noted: bool = False) -> None:
        """Stops using a search engine for the rest of the session. `refused`: it turned the proxy's IP away (which
        the report counts), as opposed to showing nothing this session could open; `noted`: the page that did so was
        noted, and counted, already."""
        if name in self.engines:
            self.engines.remove(name)
            nxt = f"; using {ENGINES[self.engines[0]]['name']} instead" if self.engines else "; no more searches this session"
            if refused:
                self.stats["search_refused"] += 1
                self.note("refused", ENGINES[name]["home"], detail=f"{why}{nxt}", count=not noted)
            else:
                self.note("error", ENGINES[name]["home"], detail=f"{why}{nxt}")

    # -- searching --
    async def ask(self, name: str, query: str, again: bool = False) -> bool:
        """Types a query into the search box of the page in front and waits for its results. `again`: over the
        query already there, on a results page."""
        eng = ENGINES[name]
        box = self.page.locator(f'{eng["box"]} >> visible=true').first
        try:
            was = self.page.url
            await self.press(box, "field")
            await self.pause(0.4, 1.2)
            if again:
                import actions

                world, _flow = await self.kit()
                _page, hands, _d = await world.tools()
                await actions._clear(world, hands)
                await self.pause(0.2, 0.7)
            await self.type_text(query)
            await self.pause(0.3, 1.0)
            await self.key("Enter")
            for _ in range(40):  # wait until the results (or a block page) actually load
                if any(d in self.page.url for d in eng["done"]) and (not again or self.page.url != was):
                    break
                await asyncio.sleep(0.4)
            else:
                self.note("error", self.page.url, detail="the search didn't go through")
                return False
            await self.page.wait_for_load_state("domcontentloaded", timeout=30000)
        except Exception as e:
            self.note("error", self.page.url, detail=f"search box: {first_line(e)}")
            return False
        if await challenged(self.page):
            self.drop_engine(name, f"{eng['name']} asked to verify this proxy IP")
            return False
        self.stats["searches"] += 1
        self.note("search", self.page.url, detail=f"{eng['name']}: {query}")
        try:  # results render after the page itself (DuckDuckGo especially)
            await self.page.wait_for_selector(eng["results"], timeout=12000)
        except Exception:
            pass
        return True

    async def links(self, selector: str, most: int, ads: str, keep: str | None = None) -> list[dict]:
        """The first `most` elements `selector` matches, read in Masq's own script world (dom.py), never through
        Playwright's evaluate: that runs in the page's world, where a page that wraps its built-ins (el.closest,
        el.href) sees a call from no script of its own, with Playwright's name in its stack. Each is {path (a
        locator to press it by), href, text, ad (inside `ads`), keep (passes the engine's check), shown}."""
        import dom

        world, _flow = await self.kit()
        _page, _hands, d = await world.tools()
        scan = "(o) => { const keep = " + (keep or "null") + ", path = " + dom.PATH_FN + """;
          return Array.from(document.querySelectorAll(o.sel)).slice(0, o.most).map((el) => {
            const r = el.getBoundingClientRect();
            let kept = true; if (keep) { try { kept = !!keep(el); } catch (e) { kept = false; } }
            return { path: path(el), href: String(el.href || ''), text: el.innerText || '', ad: !!el.closest(o.ads), keep: kept,
                     shown: r.width > 0 && r.height > 0 && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true })) }; }); }"""
        try:
            return await d.call(scan, {"sel": selector, "most": most, "ads": ads}) or []
        except Exception as e:
            self.note("error", self.page.url, detail=f"reading the links: {first_line(e)}")
            return []

    async def results(self, eng: dict) -> list[tuple[Any, str]]:
        """The natural results on the page, each once, as (link, its wording): never an ad, one of the engine's own
        pages, a file, a sign-in, anything the filter leaves out, or a result this session has opened already."""
        cands, seen = [], {u.rstrip("/") for u in self.visited}
        for a in await self.links(eng["results"], 60, eng["ads"], eng.get("keep")):
            if len(cands) >= 12:
                break
            href, text = a["href"], " ".join(a["text"].split())[:120]    # href: the whole address, some are written relative
            if (not href.startswith("http") or href.rstrip("/") in seen or any(h in href for h in AD_HOSTS) or SKIP_RESULT.search(href)
                    or internal(href) or region.blocked_url(href)):
                continue
            if not a["ad"] and a["keep"] and a["shown"] and text not in self.opened and not region.blocked(text):
                cands.append((self.page.locator(a["path"]).first, text))
                seen.add(href.rstrip("/"))
        return cands

    async def leave_engine(self, page: Any) -> bool:
        """Waits for a result that was opened to get past the search engine's own address (its click-through
        redirect). False when it never does."""
        for _ in range(30):
            if page.url not in ("", "about:blank") and not on_host(urlparse(page.url).netloc, ENGINE_HOSTS):
                return True
            await asyncio.sleep(0.5)
        return False

    def choose(self, cands: list, n: int = 1) -> list:
        """`n` of the results, the higher ones likelier, as far as this person leans to the top."""
        left = list(range(len(cands)))
        out = []
        while left and len(out) < n:
            i = self.rng.choices(left, [(1 - self.p["result_bias"]) ** k for k in left])[0]
            left.remove(i)
            out.append(cands[i])
        return out

    async def arrive(self, came_from: str) -> bool:
        """After a result was opened: lets it load, accepts its cookies, and leaves again if it is a bot check."""
        blocked = await settle(self.page, accept=self.accept_consent)
        if self.page.url.startswith("chrome-error://"):
            self.note("error", came_from, detail="the result didn't load")
            await self.back()
            return False
        if blocked:
            self.note("challenge", self.page.url, detail=f"{blocked}; left the site")
            await self.back()
            return False
        if region.blocked_url(self.page.url) or SKIP_RESULT.search(self.page.url):
            await self.back()     # where it led was hidden in the engine's redirect, and is a page warm-up keeps away from
            return False
        try:
            await self.page.wait_for_load_state("load", timeout=8000)
        except Exception:
            pass
        self.note("visit", self.page.url, await self.page.title())
        self.remember(self.page.url)
        return True

    async def open_result(self, eng: dict) -> bool:
        cands = await self.results(eng)
        if not cands:
            # Twice in a session, and the engine's page is taken to have changed: on to the next one.
            self.blank[eng["name"]] = self.blank.get(eng["name"], 0) + 1
            name = self.engines[0] if self.engines and ENGINES.get(self.engines[0]) is eng else None
            if name and self.blank[eng["name"]] >= 2:
                self.drop_engine(name, f"{eng['name']} showed no natural results twice", refused=False)
            else:
                self.note("error", self.page.url, detail="no natural results to open")
            return False
        results_url, before = self.page.url, set(self.ctx.pages)
        try:
            link, text = self.choose(cands)[0]
            self.opened.add(text)
            await self.press(link)
        except Exception as e:
            self.note("error", self.page.url, detail=f"result click: {first_line(e)}")
            return False
        for _ in range(20):  # same tab, or a new tab (Bing and Naver open results in one)
            tab = next((p for p in self.ctx.pages if p not in before), None)
            if tab:
                await self.switch_to(tab)
                break
            if self.page.url != results_url:
                break
            await asyncio.sleep(0.4)
        else:
            self.note("error", results_url, detail="the result didn't open")
            return False
        await self.leave_engine(self.page)
        return await self.arrive(results_url)

    async def switch_to(self, tab: Any) -> None:
        """Brings a tab a result opened to the front; the page it came from is kept to go back to."""
        self.tabs.append(self.page)
        self.page = tab
        await tab.bring_to_front()
        await self.leave_engine(tab)   # a new tab starts blank, then follows the engine's redirect

    async def open_in_tabs(self, eng: dict) -> int:
        """Opens two results in tabs of their own (the link pressed with ⌘ or Ctrl held), then reads them one after
        the other and closes each: how people compare what a search found. Returns how many it read."""
        cands = await self.results(eng)
        if len(cands) < 3:
            return 0
        results_url, opened = self.page.url, []
        for link, text in self.choose(cands, 2):
            self.opened.add(text)
            before = set(self.ctx.pages)
            try:
                await self.press(link, held=["Meta"])
            except Exception:
                break
            tab = None
            for _ in range(15):
                tab = next((p for p in self.ctx.pages if p not in before), None)
                if tab or self.page.url != results_url:
                    break
                await asyncio.sleep(0.2)
            if tab is None:
                break                                   # this browser opened it in place, or not at all
            opened.append(tab)
            await self.pause(0.6, 2.2)
        read = 0
        if not opened and self.page.url != results_url:     # opened in place: an ordinary visit
            if await self.arrive(results_url):
                await self.read(self.rng.uniform(40, 150))
                await self.back()
                read = 1
        for tab in opened:
            if tab.is_closed():
                continue
            await self.switch_to(tab)
            if await self.arrive(results_url):          # a bot check there: arrive() has closed the tab already
                self.log[-1]["kind"] = "tab"
                read += 1
                if self.left() > 20:
                    await self.read(self.rng.uniform(30, 120))
                await self.back()
            await self.pause(0.8, 2.5)
        return read

    async def next_page(self, eng: dict) -> bool:
        """On to the second page of results."""
        if not eng.get("next"):
            return False
        here = self.page.url
        try:
            nxt = self.page.locator(f'{eng["next"]} >> visible=true').first
            if not await nxt.count():
                return False
            await self.press(nxt)
            for _ in range(30):
                if self.page.url != here:
                    break
                await asyncio.sleep(0.4)
            else:
                return False
            await self.page.wait_for_selector(eng["results"], timeout=12000)
        except Exception:
            return False
        self.note("search", self.page.url, detail="the next page of results")
        return True

    async def search(self, query: str | None = None) -> None:
        """Looks something up: types it into the search engine and opens a natural (non-ad) result, or two in tabs of
        their own. Back at the results, as often as this person does: another result, the same search in other words,
        or the next page of results."""
        query = query or await self.query()
        if not query:
            return
        self.asked.add(query)
        name = self.engines[0]
        eng = ENGINES[name]
        if not await self.goto(eng["home"], "visit"):
            if self.log and self.log[-1]["kind"] in ("refused", "challenge"):
                self.drop_engine(name, f"{eng['name']} refused this proxy IP", noted=True)
            return
        if not await self.ask(name, query):
            return
        await self.pause(1.5, 4)
        if self.rng.random() < self.p["new_tab_chance"] and await self.open_in_tabs(eng):
            return
        for n in range(3):
            if self.left() < 20 or not await self.open_result(eng):
                break
            await self.read(self.rng.uniform(40, 150))
            if n == 2 or self.left() < 40 or self.rng.random() >= self.p["back_chance"] or not await self.back():
                break
            await self.pause(1, 3)
            roll = self.rng.random()
            if roll < self.p["refine_chance"]:
                more = [s for s in await self.feeds.suggest(query) if s not in self.asked]
                if not more:
                    break
                query = self.rng.choice(more[:6])
                self.asked.add(query)
                if not await self.ask(name, query, again=True):
                    break
                await self.pause(1.5, 4)
            elif roll < self.p["refine_chance"] + 0.12 and not await self.next_page(eng):
                break

    # -- the rest of what a session holds --
    async def home(self) -> None:
        """A look at one of the sites this person reads: its front page, then a story or two from it."""
        left = [h for h in self.homes if h["url"] not in self.been]
        if not left:
            return
        site = self.rng.choice(left)
        self.been.add(site["url"])
        if not await self.goto(site["url"], "home"):
            return
        if not await self.look_around(self.rng.uniform(12, 35), "feed"):
            return
        for _ in range(self.rng.choice([1, 1, 2, 3])):
            if self.left() < 30 or not await self.open_link():
                break
            await self.read(self.rng.uniform(40, 140), hop=False)
            if not await self.step_back():
                break
            await self.pause(1, 3)

    def hobby_sites(self) -> list[str]:
        return [s for it in (self.hobby or {}).get("interests") or [] for s in it["sites"] if s not in self.been]

    @staticmethod
    def site_url(host: str) -> str:
        return f"https://{host}/"

    async def interest_site(self) -> None:
        """A look at one of the sites the persona is into: its front page, then a page or two of it. A site that
        refuses the proxy, shows a bot check or doesn't answer is reported (`pack_failed`): twice, and the warm-up
        leaves it out."""
        it = self.interest("sites")
        left = [s for s in (it or {}).get("sites") or [] if s not in self.been] or self.hobby_sites()
        if not left:
            return
        host = self.rng.choice(left)
        self.been.add(host)
        before = len(self.log)

        def failure() -> str:
            bad = next((e for e in reversed(self.log[before:]) if e["kind"] in ("refused", "challenge", "error")), None)
            return (bad or {}).get("detail") or "didn't open"
        if not await self.goto(self.site_url(host), "hobby"):
            why = failure()
            # A pack names a site without its www. (pack_site takes it off), and some sites answer only with it.
            if NO_HOST.search(why) and "." in host and ":" not in host and not host.startswith("www."):
                before = len(self.log)
                if await self.goto(self.site_url("www." + host), "hobby"):
                    why = ""
                else:
                    why = failure()
            if why:
                if not OUR_SIDE.search(why):   # the proxy or this computer's connection failing isn't the site's doing
                    self.hobby_failed.append({"site": host, "why": why})
                return
        if not await self.look_around(self.rng.uniform(15, 45), "feed"):
            return
        for _ in range(self.rng.choice([1, 1, 2, 3])):
            if self.left() < 30 or not await self.open_link():
                break
            await self.read(self.rng.uniform(40, 150), hop=False)
            if not await self.step_back():
                break
            await self.pause(1, 3)

    async def wiki(self) -> None:
        """Reads something the country is reading on Wikipedia."""
        arts = await self.feeds.wiki()
        if arts and await self.goto(self.rng.choice(arts[:40])["url"], "read"):
            await self.read(self.rng.uniform(60, 200))

    async def shop(self) -> None:
        """Looks round one of the shops this person uses: its front page and a few of its pages. Nothing is put in a
        basket: the Browse step opens no link to one."""
        left = [s for s in self.p.get("shops") or [] if s not in self.been]
        if not left:
            return
        host = self.rng.choice(left)
        self.been.add(host)
        if await self.goto(f"https://{host}/", "shop"):
            await self.look_around(self.rng.uniform(50, 130), "shop", ["scroll", "mouse", "hover", "links"])

    async def target(self) -> None:
        """One of the sites the user asked for, logged out."""
        if self.targets and await self.goto(self.targets.pop(0), "target"):
            await self.read(self.rng.uniform(30, 90))

    async def again(self) -> None:
        """Back to a page read on an earlier day."""
        if self.revisit and await self.goto(self.revisit.pop(self.rng.randrange(len(self.revisit))), "revisit"):
            await self.read(self.rng.uniform(30, 120), hop=False)

    async def video_query(self) -> str | None:
        """What to watch: a song off the country's chart, by one of the artists this person keeps coming back to, or
        something from a section they follow."""
        if self.hobby and self.rng.random() < self.hobby["focus"]:
            q = await self.hobby_query("videos")
            if q:
                return q
        songs = await self.feeds.music()
        if songs and self.rng.random() < self.p["music_share"]:
            liked = sorted({s["artist"] for s in songs}, key=lambda a: random.Random(f"masq-ear-{self.seed}-{a}").random())
            mine = set(liked[: max(6, len(liked) // 3)])
            s = self.rng.choice([s for s in songs if s["artist"] in mine])
            return f'{s["artist"]} {s["song"]}'.lower()
        topics = [t for t in self.follows() if t in ("entertainment", "sports", "technology", "science")]
        items = await self.feeds.news(self.rng.choice(topics)) if topics else []
        q = region.headline_query(self.rng.choice(items)["title"], self.rng) if items else None
        return q if q and not region.blocked(q) else await self.query()

    async def watch(self) -> None:
        late = self.plan.get("hour") is not None and not 5 <= int(self.plan["hour"]) < 19
        seconds = max(1.0, min(max(25.0, _lognormal(self.rng, 150.0 if late else 110.0, 0.55)), 480.0, self.left()))
        await self.pause(1.5, 3)  # the title updates a moment after YouTube's in-page navigation
        self.note("video", self.page.url, await self.page.title(), f"watching about {int(seconds)} s")
        self.remember(self.page.url)
        self.stats["videos"] += 1
        # Mostly still, the pointer over the picture now and then, a look at what is under it. The player itself is
        # never pressed: a press during an advertisement is a click on it.
        await self.look_around(seconds, "video", ["watch", "mouse", "scroll"])

    async def video(self) -> None:
        """YouTube: searches for something to watch and watches part of one to three (non-ad) videos."""
        self.videos += 1
        query = await self.video_query()
        if not query or not await self.goto("https://www.youtube.com/", "visit"):
            return
        try:
            box = self.page.locator("input[name=search_query]").first
            await self.press(box, "field")
            await self.pause(0.3, 0.9)
            await self.type_text(query)
            await self.pause(0.3, 1.0)
            await self.key("Enter")
            await self.page.wait_for_selector("ytd-video-renderer a#video-title", timeout=20000)
        except Exception as e:
            self.note("error", self.page.url, detail=f"youtube search: {first_line(e)}")
            return
        self.note("search", self.page.url, detail=f"YouTube: {query}")
        await self.pause(1.5, 4)
        # The title link, not the thumbnail (hidden to hit-testing); ads use other renderers.
        if not await self.open_video("ytd-video-renderer a#video-title[href*='/watch']", 6):
            return
        await self.watch()
        for _ in range(self.rng.choice([0, 0, 1, 2])):
            # On to one of the videos YouTube puts beside this one (never a playlist, never a promoted one).
            beside = "#secondary a[href*='/watch']:not([href*='list=']):not([href*='pp=sp'])"
            if self.left() < 40 or not await self.open_video(beside, 8, titled=True, shown=True):
                break
            await self.watch()

    async def open_video(self, selector: str, most: int, titled: bool = False, shown: bool = False) -> bool:
        """Presses one of the first `most` video links, the higher ones likelier, and waits for the video's page.
        `titled`: only links that are a title (a line of text), not a thumbnail. `shown`: only the visible ones."""
        try:
            picks = []
            found = await self.links(selector, 100, "ytd-ad-slot-renderer, ytd-promoted-video-renderer, ytd-in-feed-ad-layout-renderer, [class*=ad-slot]")
            for a in [a for a in found if a["shown"] or not shown][:most * 3]:
                text = a["text"].strip()
                if not a["ad"] and not region.blocked(text) and (len(text) >= 12 or not titled):
                    picks.append(self.page.locator(a["path"]).first)
                if len(picks) >= most:
                    break
            if not picks:
                return False
            was = self.page.url
            await self.press(picks[self.rng.choices(range(len(picks)), [0.7 ** i for i in range(len(picks))])[0]])
            for _ in range(30):  # YouTube navigates in-page; wait for the watch URL
                if "/watch" in self.page.url and self.page.url != was:
                    return True
                await asyncio.sleep(0.5)
            raise RuntimeError("the video page didn't open")
        except Exception as e:
            self.note("error", self.page.url, detail=f"video click: {first_line(e)}")
            return False

    async def social(self) -> None:
        """A few minutes on one of the profile's social accounts, as a new member spends them (social.py): the feed,
        its videos, a post or two, now and then a search. Longer as the build goes on. A site that shows its sign-in
        page or an identity check is left at once, and the report says so."""
        import social as sociallib
        from flow import FlowError

        key = self.rng.choice([k for k in self.socials if k not in {d["site"] for d in self.social_done}])
        s = sociallib.SITES[key]
        lo, hi = social_minutes(self.day, bool(self.plan.get("upkeep")))
        seconds = min(self.left() - 20, self.rng.uniform(lo, hi) * 60)
        done = {"site": key, "state": "skipped", "seconds": 0}
        self.social_done.append(done)
        if seconds < 45:
            return
        query = (await self.query() or "") if s.get("search") and self.day >= 2 and self.rng.random() < 0.3 else ""
        world, flow = await self.kit()
        try:
            got = await sociallib.visit(flow, world, key, seconds=seconds, query=query)
        except FlowError as e:
            kind = "challenge" if e.kind == "challenge" else "error"
            self.note(kind, self.page.url, title=s["name"], detail=f"{e.message}; left {s['name']}")
            done["state"] = kind
            return
        done.update(state=got["state"], seconds=round(got["seconds"]))
        if got["state"] == "signed_out":
            self.note("social_out", self.page.url, title=s["name"], detail=f"{got['detail']}: sign in to it in this profile")
        elif got["state"] == "check":
            self.note("social_check", self.page.url, title=s["name"], detail=got["detail"])
        else:
            self.note("social", self.page.url, title=s["name"], detail=f"{got['seconds'] / 60:.0f} min: {sociallib.summary(got)}")

    async def gmail_visit(self) -> None:
        """A few minutes in the profile's Gmail inbox, as its owner checks their mail (gmail.py): a look down the list,
        a mail or two read. Never when the network has changed since the session began: Google would see the account
        jump from one network to another, so Gmail isn't opened and the session ends (the next one pauses on the new
        IP). A sign-in page, a check that wants the person, or a disabled account is left at once, and reported."""
        import gmail as gmaillib
        from flow import FlowError

        done = {"site": "gmail", "state": "skipped", "seconds": 0}
        self.gmail_done = done
        self.social_done.append(done)      # reported with the social accounts
        lo, hi = gmaillib.minutes(self.day, bool(self.plan.get("upkeep")))
        seconds = min(self.left() - 20, self.rng.uniform(lo, hi) * 60)
        if seconds < 45:
            return
        ip = await self.exit_ip()
        if not ip or not self.ip:
            # Can't tell whether the network is still the one the session began on: it may be a new one.
            self.note("ip", detail="couldn't read the exit IP, so Gmail wasn't opened in this session")
            return
        if ip != self.ip:
            self.note("ip", detail=f"exit IP changed from {self.ip} to {ip} during the session: Gmail not opened, and the session ended")
            self.deadline = time.monotonic()
            return
        world, flow = await self.kit()
        try:
            got = await gmaillib.visit(flow, world, seconds=seconds, day=self.day, upkeep=bool(self.plan.get("upkeep")))
        except FlowError as e:
            kind = "challenge" if e.kind == "challenge" else "error"
            self.note(kind, self.page.url, title="Gmail", detail=f"{e.message}; left Gmail")
            done["state"] = kind
            return
        done.update(state=got["state"], seconds=round(got["seconds"]))
        if got["state"] == "signed_out":
            self.note("social_out", self.page.url, title="Gmail", detail=f"{got['detail']}: sign in to it in this profile")
        elif got["state"] == "check":
            self.note("social_check", self.page.url, title="Gmail", detail=f"{got['detail']}. Confirm it in this profile yourself, then press Try Again")
        elif got["state"] == "disabled":
            self.note("gmail_disabled", self.page.url, title="Gmail",
                      detail=f"{got['detail']}. Masq won't open it again. Appeal from this profile only, and don't sign in to it anywhere else")
        else:
            self.note("social", self.page.url, title="Gmail", detail=f"{got['seconds'] / 60:.0f} min: {gmaillib.summary(got)}")

    def can(self, act: str) -> bool:
        """Whether there is anything of this kind left to do in this session."""
        if act == "home":
            return any(h["url"] not in self.been for h in self.homes)
        if act == "shop":
            return any(s not in self.been for s in self.p.get("shops") or [])
        if act == "search":
            return self.search_ok
        if act == "video":
            return self.videos < 2
        if act == "target":
            return self.day >= 3 and bool(self.targets)
        if act == "revisit":
            return self.day >= 2 and bool(self.revisit)
        if act == "social":
            return len([d for d in self.social_done if d["site"] != "gmail"]) < self.social_cap and self.left() > 90
        if act == "gmail":
            return self.gmail and self.gmail_done is None and self.left() > 90
        if act == "hobby":
            return bool(self.hobby_sites())
        return True

    async def run(self) -> dict:
        if str(self.plan.get("proxy") or "").lower().startswith("socks4://"):
            # The lists and the exit-IP check go out through the profile's proxy, never around it, and that
            # client can't speak SOCKS4. Running without them would skip the changed-IP check.
            raise RuntimeError(SOCKS4)
        self.initial_pages = list(self.ctx.pages)
        # The tab in front, as a flow uses: a session opens no tab of its own (the profile opens on Google).
        live = [p for p in self.ctx.pages if not p.is_closed()]
        self.page = live[-1] if live else await self.ctx.new_page()
        try:  # read in Masq's own world: the tab may already show a site
            world, _flow = await self.kit()
            _page, _hands, d = await world.tools()
            self.user_agent = await d.call("() => navigator.userAgent") or self.user_agent
        except Exception:
            pass
        if self.page.url in ("", "about:blank"):
            try:
                await self.page.goto(ENGINES["google"]["home"], wait_until="commit", timeout=30000)
            except Exception:
                pass
        ip = await self.exit_ip()
        moved = await self.new_ip(ip)
        if moved is not None:
            return moved
        self.ip = ip
        try:
            local = datetime.now(ZoneInfo(self.plan["timezone"])) if ZoneInfo and self.plan.get("timezone") else datetime.now()
        except Exception:
            local = datetime.now()
        self.plan["hour"] = local.hour
        name, mix = sitting(local, self.pack["weekend"], self.p)
        if self.socials:
            mix["social"] = 0.45 * (1.3 if not 5 <= local.hour < 19 or local.weekday() in self.pack["weekend"] else 1.0)
        if self.gmail:
            mix["gmail"] = 0.8      # most sessions look at the mail; some end before they get to it
        if self.hobby:
            # What they are into takes its share from the country's news sites, Wikipedia and the shops.
            f = self.hobby["focus"]
            mix["hobby"] = 0.45 * f
            for k in ("home", "wiki", "shop"):
                mix[k] *= 1 - 0.6 * f
        self.note("start", detail=f"{'upkeep, ' if self.plan.get('upkeep') else ''}day {self.day}, {name}, about {self.plan.get('minutes')} min, "
                                  f"exit IP {ip or 'unknown'}, {self.country}, reads {' and '.join(self.langs)}"
                                  + (f", persona {self.hobby['name']}" if self.hobby and self.hobby["name"] else ""))
        await self.settle_homes()
        acts = {"home": self.home, "search": self.search, "video": self.video, "wiki": self.wiki, "shop": self.shop, "revisit": self.again, "target": self.target,
                "social": self.social, "gmail": self.gmail_visit, "hobby": self.interest_site}
        errors, first = 0, True
        try:
            while self.left() > 25 and errors < 4:
                while self.tabs:  # start each activity from one tab, like closing what you were reading
                    await self.back()
                before = len(self.log)
                ready = {a: wt for a, wt in mix.items() if self.can(a)}
                if not ready:
                    break
                # A morning starts with the sites one reads every day.
                act = "home" if first and "morning" in name and "home" in ready else self.rng.choices(list(ready), list(ready.values()))[0]
                first = False
                try:
                    await acts[act]()
                except Exception as e:
                    # One activity going wrong is noted and counted like any other error; it mustn't end the
                    # session without its report, which holds what was built so far.
                    self.note("error", getattr(self.page, "url", ""), detail=f"{act}: {first_line(e)}")
                    if self.page.is_closed() and not self.ctx.pages:
                        break
                # Something that went wrong, or found nothing to do, four times running ends the session.
                done = self.log[before:]
                errors = errors + 1 if not done or any(e["kind"] == "error" for e in done) else 0
                await self.pause(2, 8)
        finally:
            if self.world is not None:
                self.world.stop()
            # Close what this session opened; the profile's own tabs stay as they were.
            for page in list(self.ctx.pages):
                try:
                    if page not in self.initial_pages and len(self.ctx.pages) > 1:
                        await page.close()
                except Exception:
                    pass
        if self.feeds.thin:
            self.note("thin", detail="no local list for " + ", ".join(self.feeds.thin))
        try:
            cookies = await self.ctx.cookies()
        except Exception:
            cookies = []
        self.note("done", detail=f"{len(self.visited)} pages")
        return {"ip": ip, "log": self.log, "visited": self.visited, "homes": self.homes, "social": self.social_done, "pack_failed": self.hobby_failed,
                "stats": {**self.stats, "date": local.date().isoformat(), "pages": len(self.visited), "sites": sorted({site_of(u) for u in self.visited if site_of(u)}),
                          "cookies": cookie_families(cookies, self.pack["shops"]), "cookie_sites": len({str(c.get("domain") or "").lstrip(".") for c in cookies})}}


async def run_session(ctx: Any, plan: dict) -> dict:
    return await Session(ctx, plan).run()
