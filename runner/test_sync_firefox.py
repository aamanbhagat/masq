"""Sync with AliasMode Firefox (hidden), which has no CDP, as the main profile, as a follower and mixed with Chromium.
A Firefox main window captures in Playwright's sandbox of each frame and is read by a waiting call; a Firefox follower
replays through Playwright's mouse and keyboard. Input in the main window is sent the way flows send it (real input to
the page), and what each follower's page got is read back from it. Skipped when either engine isn't installed."""
import asyncio
import shutil
import tempfile
from pathlib import Path

import pytest

import engines
import sync
import testsite
from test_actions import ENGINES

FIREFOX, CHROMIUM = "aliasmode-firefox", "aliasmode-chromium"
pytestmark = pytest.mark.skipif(not (Path(ENGINES).is_dir() and all(any(p.name.startswith(e) for p in Path(ENGINES).iterdir()) for e in (FIREFOX, CHROMIUM))),
                                reason="AliasMode Firefox or Chromium isn't installed")


class Browsers:
    """One Chromium and two Firefox browsers on one event loop, so any of them can lead the others."""

    def __init__(self):
        self.loop = asyncio.new_event_loop()
        self.server, self.port = testsite.serve()
        self.base = f"http://127.0.0.1:{self.port}"
        self.dirs: list[str] = []
        # The two Firefox windows show the same screen, so their windows are the same size; the Chromium one is sized
        # like the main window by the sync.
        self.ctx = {name: self.loop.run_until_complete(self.launch(engine, seed, screen))
                    for name, engine, seed, screen in (("cr", CHROMIUM, 43210, (0, 0)), ("ff", FIREFOX, 43211, (1512, 982)),
                                                       ("ff2", FIREFOX, 43212, (1512, 982)))}

    async def launch(self, engine, seed, screen, humanize=False):
        udd = tempfile.mkdtemp(prefix="masq-synctest-")
        self.dirs.append(udd)
        profile = {"id": f"p{seed}", "name": "Test profile", "engine": engine, "fingerprint_seed": seed, "user_data_dir": udd, "proxy": "",
                   "geoip": False, "timezone": "", "locale": "", "screen_w": screen[0], "screen_h": screen[1], "humanize": humanize, "launch_args": [],
                   "extension_paths": [], "tags": []}
        return await engines.launch(profile, ENGINES, Path(udd), headless=True, offline=True)

    def run(self, coro, timeout=120):
        return self.loop.run_until_complete(asyncio.wait_for(coro, timeout))

    def close(self):
        for ctx in self.ctx.values():
            self.loop.run_until_complete(ctx.close())
        self.server.shutdown()
        for d in self.dirs:
            shutil.rmtree(d, ignore_errors=True)
        self.loop.close()


@pytest.fixture(scope="module")
def b():
    browsers = Browsers()
    yield browsers
    browsers.close()


async def first_tab(ctx, url="about:blank"):
    """The browser down to one tab, at `url`."""
    while not [p for p in ctx.pages if not p.is_closed()]:
        await ctx.new_page()
    pages = [p for p in ctx.pages if not p.is_closed()]
    for extra in pages[1:]:
        await extra.close()
    await pages[0].goto(url)
    return pages[0]


async def start(b, lead, follow, url):
    """Syncs browser `lead` into `follow` (names in b.ctx), the main window at `url`. Returns (main tab, follower
    tab, leader, follower, actions sent)."""
    page = await first_tab(b.ctx[lead], url)
    await first_tab(b.ctx[follow])
    f = sync.follower(b.ctx[follow])
    sent = []

    def emit(ev):
        sent.append(ev["action"])
        f.push(ev["action"])
    leader = sync.leader(b.ctx[lead], emit)
    await f.align(await leader.start())
    other = [p for p in b.ctx[follow].pages if not p.is_closed()][0]
    assert sync.same_page(other.url, page.url), other.url
    await other.wait_for_load_state()
    return page, other, leader, f, sent


async def end(leader, f):
    await leader.stop()
    f.close()
    await f.ending


async def settle(f, extra=0.3):
    while not f.queue.empty():
        await asyncio.sleep(0.01)
    await asyncio.sleep(extra)


async def click(where, sel):
    """A press on `sel` in a tab or a frame, as real input, a little off its middle."""
    box = await where.locator(sel).bounding_box()           # in the tab's coordinates, also for a frame's element
    mouse = where.mouse if hasattr(where, "mouse") else where.page.mouse
    await mouse.move(box["x"] + box["width"] / 2 - 4, box["y"] + box["height"] / 2 + 3, steps=4)
    await mouse.down()
    await asyncio.sleep(0.05)
    await mouse.up()


def test_the_factories_pick_the_engines_side(b):
    async def go():
        assert type(sync.leader(b.ctx["ff"], lambda _a: None)) is sync.FirefoxLeader
        assert type(sync.leader(b.ctx["cr"], lambda _a: None)) is sync.Leader
        f, g = sync.follower(b.ctx["ff"]), sync.follower(b.ctx["cr"])     # each starts a task on this loop
        assert type(f) is sync.FirefoxFollower and type(g) is sync.Follower
        for one in (f, g):
            one.close()
            await one.ending
    b.run(go())


@pytest.mark.parametrize("lead,follow", [("ff", "cr"), ("cr", "ff"), ("ff", "ff2")])
def test_clicks_typing_and_scrolling_are_mirrored(b, lead, follow):
    async def go():
        page, other, leader, f, sent = await start(b, lead, follow, b.base + "/rec")
        try:
            await click(page, "#caps")
            await click(page, "#city")
            await page.keyboard.type("Lisbon", delay=30)
            await page.keyboard.down("Shift")
            await page.keyboard.press("ArrowLeft")
            await page.keyboard.up("Shift")
            await page.keyboard.press("Backspace")
            await settle(f)
            assert await other.evaluate("document.getElementById('count').textContent") == "1", sent
            assert await other.evaluate("document.getElementById('city').value") == "Lisbo"
            assert [a for a in sent if a["t"] == "down"][0].get("sel") == "#caps", "the press says which element it was"
            # Scrolling, on a page long enough to scroll.
            await page.goto(b.base + "/tall?h=4000")
            await asyncio.sleep(sync.NAV_SETTLE_S + 0.5)        # the follower is taken there too
            await other.wait_for_load_state()
            await page.mouse.move(300, 300)
            for _ in range(4):
                await page.mouse.wheel(0, 200)
                await asyncio.sleep(0.08)
            await settle(f, 0.6)
            mine, theirs = await page.evaluate("scrollY"), await other.evaluate("scrollY")
            assert mine > 300 and theirs > 300, (mine, theirs)
            assert abs(mine - theirs) <= 0.25 * mine, (mine, theirs, [a for a in sent if a["t"] == "wheel"])
        finally:
            await end(leader, f)
    b.run(go())


def test_a_press_in_a_frame_of_a_firefox_main_window_is_mirrored(b):
    # Between two Firefox windows: a press in a frame goes by its point, and Chromium lays this frame's row out a little
    # differently (its own field widths).
    async def go():
        page, other, leader, f, sent = await start(b, "ff", "ff2", b.base + "/shop")
        try:
            pay = page.frame(name="pay")
            await pay.wait_for_selector("#pay-btn")
            await other.frame(name="pay").wait_for_selector("#pay-btn")
            for tab in (page, other):       # the frame in sight in both, at the same place (a press in a frame goes by its point)
                await tab.evaluate("scrollTo(0, 400)")
            await click(pay, "#pay-btn")
            await settle(f)
            assert "paid real" in await other.frame(name="pay").evaluate("document.getElementById('paid').textContent"), [a for a in sent if a["t"] != "move"]
        finally:
            await end(leader, f)
    b.run(go())


def test_a_press_in_a_frame_from_another_site_is_placed_by_masq_and_mirrored(b):
    # The frame can't tell where it is in the tab (its frame element is hidden from it): Masq adds where the frame is.
    async def go():
        page, other, leader, f, sent = await start(b, "ff", "ff2", b.base + "/xsite")
        try:
            pay = page.frame(name="xpay")
            await pay.wait_for_selector("#pay-btn")
            await other.frame(name="xpay").wait_for_selector("#pay-btn")
            assert "localhost" in pay.url, "the frame is from another site"
            await click(pay, "#card")
            await pay.page.keyboard.type("4242", delay=30)
            await click(pay, "#pay-btn")
            await settle(f)
            box = await pay.locator("#pay-btn").bounding_box()
            down = [a for a in sent if a["t"] == "down"][-1]
            assert box["x"] <= down["x"] <= box["x"] + box["width"] and box["y"] <= down["y"] <= box["y"] + box["height"], (down, box)
            assert await other.frame(name="xpay").evaluate("document.getElementById('paid').textContent") == "paid real 4242"
        finally:
            await end(leader, f)
    b.run(go())


def test_a_firefox_follower_takes_its_tabs_and_address_from_the_main_window(b):
    async def go():
        page, other, leader, f, sent = await start(b, "cr", "ff", b.base + "/rec")
        try:
            tab = await b.ctx["cr"].new_page()
            await asyncio.sleep(0.5)        # as a person would, before an address is typed in it
            await tab.goto(b.base + "/terms")
            await asyncio.sleep(sync.TAB_SETTLE_S + sync.NAV_SETTLE_S + 1.0)
            await settle(f)
            theirs = [p for p in b.ctx["ff"].pages if not p.is_closed()]
            assert len(theirs) == 2
            assert sync.same_page(theirs[1].url, b.base + "/terms"), (theirs[1].url, [a for a in sent if a["t"] != "move"])
            await tab.close()
            for _ in range(50):
                await settle(f, 0.1)
                if len([p for p in b.ctx["ff"].pages if not p.is_closed()]) == 1:
                    break
            assert len([p for p in b.ctx["ff"].pages if not p.is_closed()]) == 1, [a for a in sent if a["t"] != "move"]
        finally:
            await end(leader, f)
    b.run(go())


def test_a_firefox_follower_scales_points_to_a_page_area_of_another_size(b):
    async def go():
        await first_tab(b.ctx["ff"], b.base + "/rec")
        f = sync.follower(b.ctx["ff"])
        try:
            own = await sync.sandbox_size(b.ctx["ff"].pages[0])
            await f.resize({"w": 1, "h": 1, "vw": own["vw"], "vh": own["vh"]})
            assert f.scale == (1.0, 1.0) and f.view is None, "the same page area: points are left alone"
            await f.resize({"w": 1, "h": 1, "vw": own["vw"] * 2, "vh": own["vh"] * 2})
            assert f.scale == (0.5, 0.5) and f.view == (own["vw"], own["vh"])
            assert f.point({"x": own["vw"] * 4, "y": 10}) == (own["vw"] - 1, 5.0), "kept inside the page area"
            # Without the main window's page area (its outer size alone says little about it): points are left alone.
            await f.resize({"w": own["vw"] + 100, "h": own["vh"]})
            assert f.scale == (1.0, 1.0) and f.view is None
        finally:
            f.close()
            await f.ending
    b.run(go())


def test_nothing_a_firefox_main_window_adds_is_the_pages(b):
    # The page itself looks for anything of Masq's in its own world (testsite's ?spy) while the sync captures a press
    # and typing in it.
    async def go():
        page, other, leader, f, sent = await start(b, "ff", "cr", b.base + "/rec?spy=1")
        try:
            await click(page, "#caps")
            await click(page, "#city")
            await page.keyboard.type("ab", delay=30)
            await settle(f)
            await asyncio.sleep(0.2)
            assert [a["t"] for a in sent if a["t"] in ("down", "up")] == ["down", "up", "down", "up"]
            assert await other.evaluate("document.getElementById('city').value") == "ab"
            return await page.evaluate("document.documentElement.dataset.spy")
        finally:
            await end(leader, f)
    spy = b.run(go())
    assert spy == "|undefined,undefined,undefined,undefined,undefined", spy


def test_a_stopped_firefox_main_window_goes_quiet_and_a_restart_reports_each_press_once(b):
    async def go():
        page = await first_tab(b.ctx["ff"], b.base + "/rec")
        sent = []
        leader = sync.leader(b.ctx["ff"], lambda ev: sent.append(ev["action"]))
        await leader.start()
        await asyncio.sleep(0.2)
        assert leader.polling, "each frame is being read"
        await leader.stop()
        await asyncio.sleep(0.2)
        assert not leader.polling and not leader.tasks and not leader.listening
        await click(page, "#caps")
        await asyncio.sleep(0.3)
        assert sent == [], "nothing is reported after Stop"
        # A new sync on the same documents: the old script's listeners stay in the sandbox, but only the new one's report.
        again = sync.leader(b.ctx["ff"], lambda ev: sent.append(ev["action"]))
        await again.start()
        await click(page, "#caps")
        await asyncio.sleep(0.4)
        await again.stop()
        assert [a["t"] for a in sent if a["t"] in ("down", "up")] == ["down", "up"], sent
        # The same leader started again (the app's Re-align asks the main window again): still once.
        sent.clear()
        await again.start()
        await click(page, "#caps")
        await asyncio.sleep(0.4)
        await again.stop()
        assert [a["t"] for a in sent if a["t"] in ("down", "up")] == ["down", "up"], sent
    b.run(go())


def test_a_chromium_follower_gets_the_page_area_of_a_firefox_main_window(b):
    async def go():
        page, other, leader, f, sent = await start(b, "ff", "cr", b.base + "/rec")
        try:
            return await page.evaluate("[innerWidth, innerHeight]"), await other.evaluate("[innerWidth, innerHeight]")
        finally:
            await end(leader, f)
    mine, theirs = b.run(go())
    assert abs(mine[0] - theirs[0]) <= 2 and abs(mine[1] - theirs[1]) <= 2, (mine, theirs)


def test_a_firefox_main_window_reports_its_page_area(b):
    async def go():
        await first_tab(b.ctx["ff"], b.base + "/rec")
        leader = sync.leader(b.ctx["ff"], lambda _ev: None)
        state = await leader.start()
        await leader.stop()
        return state
    state = b.run(go())
    assert state["urls"] and sync.same_page(state["urls"][0], b.base + "/rec")
    # Only its page area: the outer size Firefox tells is its device's, not the window's.
    w = state["window"]
    assert set(w) == {"vw", "vh"} and w["vw"] > 0 and w["vh"] > 0, w


@pytest.mark.parametrize("follow", ["cr", "ff"])
def test_followers_press_keys_with_playwrights_own_calls_not_an_engine_sdks(b, follow, monkeypatch):
    # An engine's SDK may wrap Playwright's keyboard (CloakBrowser's human input): a follower presses what the main window
    # pressed as it is, through the calls taken before any SDK loaded (hands.RAW).
    from playwright.async_api import Keyboard
    wrapped = []
    for name in ("down", "up", "insert_text"):
        async def wrapper(self, *_a, _name=name, **_k):
            wrapped.append(_name)
            raise RuntimeError("an SDK's wrapper")
        monkeypatch.setattr(Keyboard, name, wrapper)

    async def go():
        page = await first_tab(b.ctx[follow], b.base + "/rec")
        await page.locator("#city").focus()
        f = sync.follower(b.ctx[follow])
        try:
            for a in ({"t": "key", "d": "down", "key": "a", "code": "KeyA", "p": 0}, {"t": "key", "d": "up", "key": "a", "code": "KeyA", "p": 0},
                      {"t": "text", "data": "é", "p": 0}):
                f.push(a)
            await settle(f, 0.2)
            return await page.evaluate("document.getElementById('city').value")
        finally:
            f.close()
            await f.ending
    assert b.run(go()) == "aé" and wrapped == []


def test_a_firefox_followers_mirrored_moves_land_at_once_with_humanize_on(b):
    # A profile with human-like input on: the engine may move the cursor along a human path itself. A mirrored move
    # must not be drawn out into one (the follower would fall behind the main window): one move, at once, where it was sent.
    async def go():
        ctx = await b.launch(FIREFOX, 43213, (1512, 982), humanize=True)
        try:
            page = await first_tab(ctx, b.base + "/rec")
            await page.evaluate("window.__moves = []; addEventListener('mousemove', (e) => __moves.push([e.clientX, e.clientY]), true)")
            f = sync.follower(ctx)
            loop = asyncio.get_event_loop()
            took = []
            try:
                for x, y in ((10, 10), (600, 400), (20, 300)):
                    began = loop.time()
                    f.push({"t": "move", "x": x, "y": y, "m": 0, "p": 0})
                    await settle(f, 0)
                    took.append(loop.time() - began)
                await asyncio.sleep(0.5)               # anything drawn out would still be arriving
                return took, await page.evaluate("__moves")
            finally:
                f.close()
                await f.ending
        finally:
            await ctx.close()
    took, moves = b.run(go())
    assert moves == [[10, 10], [600, 400], [20, 300]], moves
    assert max(took) < 0.3, took
