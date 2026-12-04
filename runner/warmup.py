"""Automated profile warm-up: human-paced browsing that builds ordinary history and cookies.

Two parts:
* planning (pure, tested): a persona derived from the fingerprint seed, and a multi-day
  schedule in the exit IP's local time;
* one session (`run_session`), run inside an already-open browser context and driven by Masq's own
  hands (hands.py, through the flow machinery), so a profile moves and types the same in warm-up and in flows.

Hard rules, enforced here and not configurable: never solve a challenge or CAPTCHA (skip the
site), never click ads or sponsored results, never log in, sign up, submit forms, buy or post.
"""
from __future__ import annotations

import asyncio
import math
import random
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse
from xml.etree import ElementTree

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
SKIP_DAY_CHANCE = 0.12    # people don't browse every single day
MISSED_AFTER = timedelta(hours=3)
SOCKS4 = "Warm-up can't run through a SOCKS4 proxy. Change this profile's proxy to SOCKS5 or HTTP first."


def persona(seed: int) -> dict:
    """Stable per profile (same seed, same habits), different between profiles."""
    r = random.Random(f"masq-persona-{seed}")
    kind = r.choice(list(CHRONOTYPES))
    lo, hi = CHRONOTYPES[kind]
    lo = max(6, lo + r.choice([-1, 0, 0, 1]))
    hi = min(24, hi + r.choice([-1, 0, 0, 1]))
    return {
        "chronotype": kind,
        "active_hours": [lo, hi],
        "max_sessions_per_day": r.choice([1, 2, 2, 3]),
        "session_minutes": round(r.uniform(8, 16), 1),   # median length
        "wpm": r.randint(180, 300),                       # reading speed
        "read_fraction": round(r.uniform(0.35, 0.8), 2),  # how much of an article they read
        "back_chance": round(r.uniform(0.2, 0.5), 2),
        "new_tab_chance": round(r.uniform(0.05, 0.3), 2),
        "video_chance": round(r.uniform(0.15, 0.4), 2),
        "result_bias": round(r.uniform(0.25, 0.45), 2),   # how strongly they pick the top result
    }


def _lognormal(rng: random.Random, median: float, sigma: float) -> float:
    return math.exp(math.log(median) + rng.gauss(0, sigma))


def plan_schedule(seed: int, days: int, tz_name: str, start: datetime, rng: random.Random | None = None) -> list[dict]:
    """Sessions over `days` calendar days, inside the persona's active hours in `tz_name`.

    Returns [{"at": ISO UTC, "minutes": float, "day": 1..days}], sorted. Day 1 always has a
    session: soon after `start` if today's window is still open, otherwise tomorrow. Later
    days are sometimes skipped, and no two sessions on a day are closer than MIN_GAP_MIN.
    """
    if ZoneInfo is None:
        raise RuntimeError("Python 3.9+ is required for time zones")
    rng = rng or random.Random()
    p = persona(seed)
    tz = ZoneInfo(tz_name)
    lo, hi = p["active_hours"]
    now = start.astimezone(tz)
    earliest = now + timedelta(minutes=rng.uniform(5, 25))

    def window(date):
        midnight = datetime(date.year, date.month, date.day, tzinfo=tz)
        return midnight + timedelta(hours=lo), midnight + timedelta(hours=hi)

    first = now.date()
    if earliest > window(first)[1] - timedelta(minutes=20):
        first += timedelta(days=1)
    out: list[dict] = []
    for d in range(days):
        date = first + timedelta(days=d)
        if d > 0 and rng.random() < SKIP_DAY_CHANCE:
            continue
        w0, w1 = window(date)
        if date == now.date():
            w0 = max(w0, earliest)
        span = (w1 - w0).total_seconds() / 60
        n = rng.randint(1, p["max_sessions_per_day"])
        # Day 1 starts near the window opening (or right away today); the rest anywhere in it.
        times = [rng.uniform(0, min(60, max(span - 30, 1))) if d == 0 else rng.uniform(0, max(span - 30, 1))]
        for _ in range(60):
            if len(times) >= n:
                break
            m = rng.uniform(0, max(span - 30, 1))
            if all(abs(m - t) >= MIN_GAP_MIN for t in times):
                times.append(m)
        for m in sorted(times):
            at = w0 + timedelta(minutes=m, seconds=rng.uniform(0, 59))
            minutes = min(35.0, max(4.0, _lognormal(rng, p["session_minutes"], 0.35)))
            out.append({"at": at.astimezone(timezone.utc).isoformat(), "minutes": round(minutes, 1), "day": d + 1})
    out.sort(key=lambda s: s["at"])
    return out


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
CHALLENGE_FRAMES = ("challenges.cloudflare.com", "hcaptcha.com", "recaptcha/api2/anchor", "recaptcha/enterprise/anchor", "/captcha")
# PerimeterX/HUMAN "Press & Hold": its frames are often blank, so the box it draws them in is looked for too.
CHALLENGE_BOXES = "#px-captcha"
# Search engines: home page, search box, organic result links, and containers that hold ads.
ENGINES = {
    "google": {"home": "https://www.google.com/", "box": "textarea[name=q], input[name=q]", "done": ("/search", "/sorry/"),
               "results": "#rso a:has(h3)", "ads": "[data-text-ad], #tads, #bottomads, [aria-label*='Sponsored' i]"},
    "bing": {"home": "https://www.bing.com/", "box": "#sb_form_q, textarea[name=q]", "done": ("/search",),
             "results": "#b_results li.b_algo h2 a", "ads": "li.b_ad, .b_adTop, .b_adBottom, [aria-label*='Ad' i]"},
    "duckduckgo": {"home": "https://duckduckgo.com/", "box": "textarea[name=q], input[name=q], #searchbox_input", "done": ("q=",),
                   "results": "a[data-testid=result-title-a]", "ads": "[data-testid=ad], .result--ad"},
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
        title = await page.title()
        if CHALLENGE_TITLE.search(title or ""):
            return title.strip()[:60]
        for f in page.frames:
            if any(s in f.url for s in CHALLENGE_FRAMES):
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

ENGINE_HOSTS = ("google.", "bing.com", "duckduckgo.com")
# An engine's own click-through redirects for organic results; its other pages are not results.
ENGINE_REDIRECTS = ("/url?", "/ck/a", "/l/?")


def internal(href: str) -> bool:
    """A link to the search engine's own pages (news, videos, related searches), not a result."""
    u = urlparse(href)
    return any(h in u.netloc for h in ENGINE_HOSTS) and not any(r in href for r in ENGINE_REDIRECTS)


class Session:
    def __init__(self, ctx: Any, plan: dict):
        self.ctx = ctx
        self.plan = plan
        self.p = plan.get("persona") or persona(int(plan.get("seed") or 1))
        self.lang, self.country = plan.get("lang") or "en", plan.get("country") or "US"
        self.rng = random.Random()
        self.deadline = time.monotonic() + float(plan.get("minutes") or 10) * 60
        self.log: list[dict] = []
        self.visited: list[str] = []
        preferred = plan.get("search_engine") if plan.get("search_engine") in ENGINES else "google"
        self.engines = [preferred] + [e for e in ENGINES if e != preferred]  # fallbacks if one refuses the IP
        self.page: Any = None
        self.user_agent = "Mozilla/5.0"
        self.tabs: list[Any] = []  # pages to return to when a result opened in a new tab
        self.opened: list[Any] = []
        self.initial_pages: list[Any] = []
        self.world: Any = None     # Masq's own hands (the ones a flow uses), made on first use
        self.flow: Any = None

    # -- bookkeeping --
    def left(self) -> float:
        return self.deadline - time.monotonic()

    def note(self, kind: str, url: str = "", title: str = "", detail: str = "") -> None:
        entry = {"t": datetime.now(timezone.utc).isoformat(timespec="seconds"), "kind": kind}
        if url:
            entry["url"] = url[:300]
        if title:
            entry["title"] = title[:120]
        if detail:
            entry["detail"] = detail[:200]
        self.log.append(entry)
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

            profile = self.plan.get("profile") or {"fingerprint_seed": int(self.plan.get("seed") or 0)}
            self.flow, self.world = await actions.run_flow(self.ctx, profile, self.plan.get("state_dir"), self.plan.get("engine") or "cloak",
                                                           {"flow": {"steps": []}, "run_id": "warmup"}, lambda _e: None, page=self.page)
            self.flow.wait_limit = 12.0            # an element that never shows or stays covered is given up on
        self.world.page = self.page
        return self.world, self.flow

    async def press(self, loc: Any, kind: str | None = None) -> None:
        """Scrolls to an element by wheel, moves to it and presses it, if it is really what is under the pointer."""
        world, flow = await self.kit()
        await world.press_at(flow, {"__loc": loc}, kind=kind)

    async def type_text(self, text: str) -> None:
        world, _flow = await self.kit()
        _page, hands, _d = await world.tools()
        await hands.type(text)

    async def key(self, combo: str) -> None:
        world, _flow = await self.kit()
        _page, hands, _d = await world.tools()
        await hands.shortcut(combo)

    async def look_around(self, seconds: float, kind: str = "article") -> None:
        """Reads the page for a while as the Browse step does: wheel, pointer, a hover, a selection. It presses nothing."""
        import browse

        world, flow = await self.kit()
        await browse.browse(flow, world, kind=kind, seconds=max(1.0, min(seconds, self.left())), do=["scroll", "mouse", "hover", "select"])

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

    # -- content sources --
    async def fetch(self, url: str) -> str | None:
        """Background data (trend lists, Wikipedia's most-read, the exit-IP check).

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

    async def trends(self) -> list[str]:
        xml = await self.fetch(f"https://trends.google.com/trending/rss?geo={self.country}")
        if not xml:
            return []
        try:
            items = ElementTree.fromstring(xml).findall("./channel/item/title")
            return [i.text.strip() for i in items if i.text and i.text.strip()]
        except ElementTree.ParseError:
            return []

    async def most_read(self) -> list[dict]:
        day = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y/%m/%d")
        import json as _json
        raw = await self.fetch(f"https://{self.lang}.wikipedia.org/api/rest_v1/feed/featured/{day}")
        try:
            arts = (_json.loads(raw or "{}").get("mostread") or {}).get("articles") or []
        except ValueError:
            return []
        out = []
        for a in arts:
            url = ((a.get("content_urls") or {}).get("desktop") or {}).get("page")
            if url and ":" not in (a.get("title") or ":"):
                out.append({"title": a.get("normalizedtitle") or a.get("title"), "url": url})
        return out

    async def exit_ip(self) -> str | None:
        raw = await self.fetch("https://api.ipify.org?format=json")
        m = re.search(r'"ip"\s*:\s*"([^"]+)"', raw or "")
        return m.group(1) if m else None

    # -- behaviour --
    async def read(self, budget_s: float) -> float:
        """Reads the current page for as long as its text takes at this persona's reading speed (at most
        `budget_s`): wheeling down it, the pointer resting or drifting, as the Browse step does."""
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
                await self.look_around(min(budget_s, self.rng.uniform(8, 25)), "any")
            else:
                keep = words[:max(2, int(len(words) * self.p["read_fraction"]))]
                need = sum(min(w / self.p["wpm"] * 60 * self.rng.uniform(0.5, 1.1), 25) for w in keep)
                await self.look_around(min(budget_s, max(6.0, need)))
        except Exception as e:
            self.note("error", page.url, detail=f"reading: {str(e).splitlines()[0] if str(e) else type(e).__name__}")
            await self.pause(2, 5)
        return time.monotonic() - started

    async def goto(self, url: str, kind: str) -> bool:
        resp = None
        for attempt in range(2):
            try:
                resp = await self.page.goto(url, wait_until="domcontentloaded", timeout=45000)
                break
            except Exception as e:
                if attempt == 0 and "ERR_" in str(e):  # transient proxy/tunnel failure: one retry
                    await self.pause(3, 6)
                    continue
                self.note("error", url, detail=str(e).splitlines()[0])
                return False
        if resp is not None and resp.status in (403, 429):
            # The site refuses this exit IP (bad reputation or rate limit): leave, don't retry.
            self.note("refused", url, detail=f"the site refused this proxy IP (HTTP {resp.status})")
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
        if urlparse(url).scheme in ("http", "https") and not any(e in host for e in ENGINE_HOSTS):
            self.visited.append(url)

    async def back(self) -> bool:
        """Back to the previous page: closes a tab the result opened, else history back."""
        try:
            if self.tabs:
                await self.page.close()
                self.page = self.tabs.pop()
                await self.page.bring_to_front()
            else:
                await self.page.go_back(wait_until="domcontentloaded", timeout=20000)
            return True
        except Exception:
            return False

    @property
    def search_ok(self) -> bool:
        return bool(self.engines)

    def drop_engine(self, name: str, why: str) -> None:
        if name in self.engines:
            self.engines.remove(name)
            nxt = f"; using {self.engines[0].title()} instead" if self.engines else "; no more searches this session"
            self.note("refused", ENGINES[name]["home"], detail=f"{why}{nxt}")

    async def search(self, query: str) -> None:
        """Types a query into the search engine and opens a natural (non-ad) result."""
        name = self.engines[0]
        eng = ENGINES[name]
        if not await self.goto(eng["home"], "visit"):
            if self.log and self.log[-1]["kind"] in ("refused", "challenge"):
                self.drop_engine(name, f"{name.title()} refused this proxy IP")
            return
        box = self.page.locator(f'{eng["box"]} >> visible=true').first
        try:
            await self.press(box, "field")
            await self.pause(0.4, 1.2)
            await self.type_text(query)
            await self.pause(0.3, 1.0)
            await self.key("Enter")
            for _ in range(40):  # wait until the results (or a block page) actually load
                if any(d in self.page.url for d in eng["done"]):
                    break
                await asyncio.sleep(0.4)
            else:
                self.note("error", self.page.url, detail="the search didn't go through")
                return
            await self.page.wait_for_load_state("domcontentloaded", timeout=30000)
        except Exception as e:
            self.note("error", self.page.url, detail=f"search box: {str(e).splitlines()[0]}")
            return
        if await challenged(self.page):
            self.drop_engine(name, f"{name.title()} asked to verify this proxy IP")
            return
        self.note("search", self.page.url, detail=f"{name.title()}: {query}")
        try:  # results render after the page itself (DuckDuckGo especially)
            await self.page.wait_for_selector(eng["results"], timeout=12000)
        except Exception:
            pass
        await self.pause(1.5, 4)
        for _ in range(1 + (self.rng.random() < self.p["back_chance"])):
            if self.left() < 20 or not await self.open_result(eng):
                break
            await self.read(self.rng.uniform(40, 150))
            if self.rng.random() < self.p["back_chance"] and self.left() > 30:
                if not await self.back():
                    break
                await self.pause(1, 3)
            else:
                break

    async def open_result(self, eng: dict) -> bool:
        links = self.page.locator(eng["results"])
        cands = []
        for i in range(min(await links.count(), 12)):
            a = links.nth(i)
            try:
                href = await a.get_attribute("href", timeout=1000) or ""
                inside_ad = await a.evaluate("(el, ads) => !!el.closest(ads)", eng["ads"])
                if (href.startswith("http") and not inside_ad and not any(h in href for h in AD_HOSTS)
                        and not SKIP_RESULT.search(href) and not internal(href) and await a.is_visible()):
                    cands.append(a)
            except Exception:
                continue
        if not cands:
            self.note("error", self.page.url, detail="no organic results to open")
            return False
        bias = self.p["result_bias"]
        weights = [(1 - bias) ** i for i in range(len(cands))]
        link = self.rng.choices(cands, weights)[0]
        results_url, before = self.page.url, set(self.ctx.pages)
        try:
            await self.press(link)
        except Exception as e:
            self.note("error", self.page.url, detail=f"result click: {str(e).splitlines()[0]}")
            return False
        for _ in range(20):  # same tab, or a new tab (Bing opens results in one)
            tab = next((p for p in self.ctx.pages if p not in before), None)
            if tab:
                self.tabs.append(self.page)
                self.page = tab
                await tab.bring_to_front()
                for _ in range(30):  # a new tab starts blank, then follows the engine's redirect
                    if tab.url not in ("", "about:blank") and not internal(tab.url) and "/ck/a" not in tab.url:
                        break
                    await asyncio.sleep(0.5)
                break
            if self.page.url != results_url:
                break
            await asyncio.sleep(0.4)
        blocked = await settle(self.page, accept=self.accept_consent)
        if self.page.url.startswith("chrome-error://"):
            self.note("error", results_url, detail="the result didn't load")
            await self.back()
            return False
        if blocked:
            self.note("challenge", self.page.url, detail=f"{blocked}; left the site")
            await self.back()
            return False
        try:
            await self.page.wait_for_load_state("load", timeout=8000)
        except Exception:
            pass
        self.note("visit", self.page.url, await self.page.title())
        self.remember(self.page.url)
        return True

    async def wikipedia(self, articles: list[dict]) -> None:
        if not articles:
            return
        a = self.rng.choice(articles[:25])
        if await self.goto(a["url"], "read"):
            await self.read(self.rng.uniform(60, 200))

    async def video(self, query: str) -> None:
        """Searches YouTube and watches part of a (non-ad) video."""
        if not await self.goto("https://www.youtube.com/", "visit"):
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
            self.note("error", self.page.url, detail=f"youtube search: {str(e).splitlines()[0]}")
            return
        self.note("search", self.page.url, detail=f"YouTube: {query}")
        await self.pause(1.5, 4)
        # The title link, not the thumbnail (hidden to hit-testing); ads use other renderers.
        vids = self.page.locator("ytd-video-renderer a#video-title[href*='/watch']")
        count = min(await vids.count(), 6)
        if not count:
            return
        try:
            v = vids.nth(self.rng.choices(range(count), [(0.7) ** i for i in range(count)])[0])
            await self.press(v)
            for _ in range(30):  # YouTube navigates in-page; wait for the watch URL
                if "/watch" in self.page.url:
                    break
                await asyncio.sleep(0.5)
            else:
                raise RuntimeError("the video page didn't open")
        except Exception as e:
            self.note("error", self.page.url, detail=f"video click: {str(e).splitlines()[0]}")
            return
        watch = min(self.rng.uniform(30, 180), self.left())
        await self.pause(1.5, 3)  # the title updates a moment after YouTube's in-page navigation
        self.note("video", self.page.url, await self.page.title(), f"watching about {int(watch)} s")
        self.remember(self.page.url)
        end = time.monotonic() + watch
        while time.monotonic() < end and self.left() > 0:   # past the session's end a pause is no pause at all
            await self.pause(8, 25)
            if self.rng.random() < 0.25 and self.left() > 5:   # the hand shifts on the mouse; the player itself is never pressed
                try:
                    import browse

                    world, flow = await self.kit()
                    await browse.wander(flow, world, self.rng.uniform(1.0, 3.0))
                except Exception:
                    pass

    async def run(self) -> dict:
        if str(self.plan.get("proxy") or "").lower().startswith("socks4://"):
            # The lists and the exit-IP check go out through the profile's proxy, never around it, and that
            # client can't speak SOCKS4. Running without them would skip the changed-IP check.
            raise RuntimeError(SOCKS4)
        self.initial_pages = list(self.ctx.pages)
        self.page = await self.ctx.new_page()
        try:
            self.user_agent = await self.page.evaluate("navigator.userAgent")
        except Exception:
            pass
        ip = await self.exit_ip()
        expected = self.plan.get("expected_ip")
        if expected and ip and ip != expected:
            self.note("ip", detail=f"exit IP changed from {expected} to {ip}; session not run")
            return {"aborted": "ip_changed", "ip": ip, "log": self.log, "visited": []}
        self.note("start", detail=f"day {self.plan.get('day')}, about {self.plan.get('minutes')} min, exit IP {ip or 'unknown'}, {self.lang}-{self.country}")
        queries, articles = await self.trends(), await self.most_read()
        self.rng.shuffle(queries)
        queries += [a["title"] for a in articles[:10]]
        revisit = list(self.plan.get("revisit") or [])
        targets = list(self.plan.get("targets") or [])
        day = int(self.plan.get("day") or 1)
        errors = 0
        try:
            while self.left() > 25 and errors < 4:
                while self.tabs:  # start each activity from one tab, like closing what you were reading
                    await self.back()
                before = len(self.log)
                roll = self.rng.random()
                if day >= 3 and targets and roll < 0.25:
                    if await self.goto(targets.pop(0), "target"):
                        await self.read(self.rng.uniform(30, 90))
                elif day >= 2 and revisit and roll < 0.45:
                    url = revisit.pop(self.rng.randrange(len(revisit)))
                    if await self.goto(url, "revisit"):
                        await self.read(self.rng.uniform(30, 120))
                elif roll < 0.45 + self.p["video_chance"] and queries:
                    await self.video(queries.pop(0))
                elif self.search_ok and queries and roll < 0.85:
                    await self.search(queries.pop(0))
                else:
                    await self.wikipedia(articles)
                errors = errors + 1 if any(e["kind"] == "error" for e in self.log[before:]) else 0
                await self.pause(2, 8)
                if not queries and not articles and not revisit:
                    break
        finally:
            if self.world is not None:
                self.world.stop()
            # Close what this session opened; the profile's own tabs stay as they were.
            for page in [self.page, *self.tabs, *self.opened]:
                try:
                    if page in self.ctx.pages and len(self.ctx.pages) > 1 and page not in self.initial_pages:
                        await page.close()
                except Exception:
                    pass
        self.note("done", detail=f"{len(self.visited)} pages")
        return {"ip": ip, "log": self.log, "visited": self.visited}


async def run_session(ctx: Any, plan: dict) -> dict:
    return await Session(ctx, plan).run()
