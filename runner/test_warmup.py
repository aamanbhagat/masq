import asyncio
import random
from datetime import datetime, timedelta, timezone

import pytest

import warmup
from test_actions import ENGINE, b  # noqa: F401  (b is the shared hidden browser)
from test_actions import pytestmark as needs_browser

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None


def test_persona_is_stable_per_seed_and_differs_between_seeds():
    assert warmup.persona(48213) == warmup.persona(48213)
    many = [warmup.persona(s) for s in range(10000, 10040)]
    assert len({(p["chronotype"], p["wpm"], p["session_minutes"]) for p in many}) > 30
    for p in many:
        lo, hi = p["active_hours"]
        assert 6 <= lo < hi <= 24 and 180 <= p["wpm"] <= 300


@pytest.mark.parametrize("tz", ["America/New_York", "Europe/Berlin", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney", "America/Sao_Paulo", "Africa/Lagos"])
@pytest.mark.parametrize("hour_utc", [0, 6, 12, 18, 23])
def test_schedule_stays_in_local_active_hours(tz, hour_utc):
    seed = 30377
    start = datetime(2026, 11, 27, hour_utc, 10, tzinfo=timezone.utc)
    sessions = warmup.plan_schedule(seed, 5, tz, start, random.Random(hour_utc))
    lo, hi = warmup.persona(seed)["active_hours"]
    assert sessions and sessions[0]["day"] == 1
    days = {}
    for s in sessions:
        at = datetime.fromisoformat(s["at"])
        local = at.astimezone(ZoneInfo(tz))
        assert at > start
        assert lo <= local.hour < hi or (local.hour == hi and local.minute == 0), local
        assert 4 <= s["minutes"] <= 35
        days.setdefault(s["day"], []).append(at)
    for times in days.values():  # sessions on the same day are spread out
        for a, b in zip(times, times[1:]):
            assert b - a >= timedelta(minutes=warmup.MIN_GAP_MIN - 1)
    assert max(days) <= 5
    # First session is within about a day of starting, never days later.
    assert datetime.fromisoformat(sessions[0]["at"]) - start < timedelta(hours=34)


def test_schedule_varies_between_runs():
    start = datetime(2026, 11, 27, 9, 0, tzinfo=timezone.utc)
    a = warmup.plan_schedule(55120, 5, "Europe/London", start)
    b = warmup.plan_schedule(55120, 5, "Europe/London", start)
    assert [s["at"] for s in a] != [s["at"] for s in b]


def test_region_of():
    assert warmup.region_of("de-DE") == ("de", "DE")
    assert warmup.region_of("hi-IN") == ("hi", "IN")
    assert warmup.region_of("pt_br") == ("pt", "BR")
    assert warmup.region_of("ja") == ("ja", "US")
    assert warmup.region_of(None) == ("en", "US")


@pytest.mark.parametrize("label", ["Accept all", "Alle akzeptieren", "Tout accepter", "Aceptar todo", "Accetta tutto",
                                   "Aceitar tudo", "Akzeptieren", "同意する", "모두 동의", "Принять все", "Kabul et", "قبول",
                                   "Setuju", "Chấp nhận", "I agree", "OK"])
def test_accept_words_match_accept_buttons(label):
    assert warmup.ACCEPT_WORDS.match(label)


@pytest.mark.parametrize("label", ["Reject all", "Alle ablehnen", "Tout refuser", "Rechazar todo", "Manage options",
                                   "Weitere Optionen", "Cookie settings", "Customize", "Sign in", "Anmelden", "More options"])
def test_accept_words_never_match_reject_or_settings(label):
    assert not warmup.ACCEPT_WORDS.match(label)


def test_skip_result_filters_risky_links():
    for href in ["https://x.com/file.pdf", "https://accounts.google.com/x", "https://shop.com/checkout", "https://site.com/login"]:
        assert warmup.SKIP_RESULT.search(href)
    assert not warmup.SKIP_RESULT.search("https://en.wikipedia.org/wiki/Salzburg")


def test_search_engine_order_follows_the_profile_with_fallbacks():
    s = warmup.Session(None, {"search_engine": "bing", "seed": 1})
    assert s.engines == ["bing", "google", "duckduckgo"]
    s.drop_engine("bing", "refused")
    assert s.engines[0] == "google" and s.search_ok
    assert warmup.Session(None, {"search_engine": "yahoo"}).engines[0] == "google"  # unknown -> Google first


def test_engine_internal_links_are_not_results():
    assert warmup.internal("https://www.bing.com/search?q=x&FORM=NWBCLM")
    assert warmup.internal("https://www.bing.com/videos/search?q=x")
    assert not warmup.internal("https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM")
    assert not warmup.internal("https://www.espn.com/soccer/match")


# ---- a session in a real (hidden) browser: every bit of input is Masq's own hands ------------------

WATCH = """() => { const w = window.__w = { jumps: 0, wheel: 0, bare: 0, fake: 0, last: null, wheeled: -1e9 };
  addEventListener('pointermove', (e) => { if (!e.isTrusted) w.fake++;
    if (w.last && e.timeStamp - w.last[2] < 60 && Math.hypot(e.clientX - w.last[0], e.clientY - w.last[1]) > 450) w.jumps++;
    w.last = [e.clientX, e.clientY, e.timeStamp]; }, true);
  addEventListener('wheel', () => { w.wheel++; w.wheeled = performance.now(); }, { capture: true, passive: true });
  addEventListener('scroll', () => { if (performance.now() - w.wheeled > 1500) w.bare++; }, true); }"""


@needs_browser
def test_a_session_reads_presses_and_types_with_the_hands_a_flow_uses(b, monkeypatch):
    """Warm-up used to lean on each engine's own humanizing, jump the pointer and scroll with no wheel. Now the page
    scrolls only by wheel, the pointer never jumps, and what it presses is checked first, as in a flow."""
    import browse

    monkeypatch.setattr(browse, "READ_WPM", 2300.0)      # a fast reader, so the test sees several scrolls in the time it has

    async def go():
        page = await b.ctx.new_page()
        s = warmup.Session(b.ctx, {"seed": 43210, "minutes": 3, "engine": ENGINE, "profile": b.profile,
                                   "persona": {**warmup.persona(43210), "wpm": 180, "read_fraction": 0.8}})
        s.page = page
        try:
            b.server.hits.clear()
            await page.goto(b.base + "/article")
            await page.evaluate(WATCH)
            took = await s.read(16)
            seen, far = await page.evaluate("window.__w"), await page.evaluate("+document.body.dataset.far || 0")
            assert 14 <= took < 28 and far > 150 and seen["wheel"] > 4, f"it read down the article with the wheel: {took:.0f} s, {far} px, {seen}"
            assert seen["bare"] == 0 and seen["jumps"] == 0 and seen["fake"] == 0, seen
            assert not {"/ad-click", "/login", "/cart", "/subscribe", "/hit/AD", "/hit/SUBMIT", "/hit/CART"} & set(b.server.hits), b.server.hits
            assert s.world.persona == __import__("hands").load_persona(None, 43210), "the profile's own hand, the one its flows use"

            await s.press(page.locator("#related"))                 # a link warm-up chose, far down the page
            await page.wait_for_url("**/terms", timeout=8000)
            await page.goto(b.base + "/consent")
            await page.wait_for_selector("#yes")
            assert await s.accept_consent() and await page.inner_text("#state") == "accepted real"
            assert s.log[-1]["kind"] == "consent"
            await page.goto(b.base + "/")
            await s.press(page.locator("#pw"), "field")
            await s.type_text("lamps and bulbs")
            assert await page.input_value("#pw") == "lamps and bulbs"
        finally:
            if s.world is not None:
                s.world.stop()
            await page.close()
    b.loop.run_until_complete(asyncio.wait_for(go(), 200))
