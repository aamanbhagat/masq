import asyncio

import arrange
import engines


class Window:
    def __init__(self, state="normal", refuse=0):
        self.bounds = {"left": 0, "top": 0, "width": 1200, "height": 800, "windowState": state}
        self.refuse = refuse              # setWindowBounds calls refused first (a window still leaving full screen)
        self.sent: list[tuple[str, dict]] = []
        self.detached = 0


class CDP:
    def __init__(self, win: Window):
        self.win = win

    async def send(self, method, params=None):
        self.win.sent.append((method, params or {}))
        if method == "Browser.getWindowForTarget":
            return {"windowId": 3, "bounds": dict(self.win.bounds)}
        if method == "Browser.setWindowBounds":
            b = params["bounds"]
            if "left" in b and self.win.refuse:
                self.win.refuse -= 1
                raise RuntimeError("Browser window not in normal state")
            self.win.bounds.update(b)
            return {}
        raise AssertionError(f"nothing but the browser's window calls: {method}")

    async def detach(self):
        self.win.detached += 1


class Page:
    def __init__(self, closed=False):
        self.closed = closed

    def is_closed(self):
        return self.closed


class Ctx:
    def __init__(self, win: Window, pages=None):
        self.win, self.pages = win, pages if pages is not None else [Page(closed=True), Page()]

    async def new_cdp_session(self, page):
        assert not page.is_closed(), "a closed tab is never asked"
        return CDP(self.win)


def test_a_window_is_moved_and_sized_without_growing_past_its_claimed_screen():
    win = Window(state="maximized")
    got = asyncio.run(arrange.place(Ctx(win), {"left": -1920, "top": 25.4, "width": 2400.6, "height": 1400}, (1920, 950)))
    assert got == {"left": -1920, "top": 25, "width": 1920, "height": 950}
    assert win.sent[1] == ("Browser.setWindowBounds", {"windowId": 3, "bounds": {"windowState": "normal"}}), "made normal first"
    assert win.sent[2][1]["bounds"] == {"left": -1920, "top": 25, "width": 1920, "height": 950}
    assert win.detached == 1


def test_a_window_still_leaving_full_screen_is_asked_again_and_a_refusal_in_the_end_is_said():
    arrange.SET_WAIT_S = 0
    win = Window(state="fullscreen", refuse=2)
    assert asyncio.run(arrange.place(Ctx(win), {"left": 10, "top": 20, "width": 600, "height": 400}, None))["left"] == 10
    stuck = Window(refuse=99)
    try:
        asyncio.run(arrange.place(Ctx(stuck), {"left": 0, "top": 0, "width": 600, "height": 400}, None))
        raise AssertionError("should have failed")
    except RuntimeError as e:
        assert "normal state" in str(e)
    assert stuck.detached == 1, "the CDP session is let go even when it fails"


def test_no_open_tab_is_an_error_not_a_crash():
    try:
        asyncio.run(arrange.place(Ctx(Window(), pages=[Page(closed=True)]), {"left": 0, "top": 0, "width": 1, "height": 1}, None))
        raise AssertionError("should have failed")
    except RuntimeError as e:
        assert "no window" in str(e)
    assert asyncio.run(arrange.size_now(Ctx(Window(), pages=[]))) is None


def test_each_engine_gets_the_limit_of_the_screen_it_claims():
    profile = {"screen_w": 1920, "screen_h": 1080}
    assert arrange.limit_for(profile, "cloak", None) == (1920, 1080 - engines.SCREEN_HEADROOM)
    assert arrange.limit_for(profile, "aliasmode-chromium", None) == (1920, 950)
    assert arrange.limit_for(profile, "clearcote", (1440, 860)) == (1440, 860), "Clearcote's seed screen, as it opened"
    assert arrange.limit_for({}, "cloak", None) is None
    assert asyncio.run(arrange.size_now(Ctx(Window()))) == (1200, 800)
    # The window the profile opens with is within the limit Arrange keeps to.
    w, h = (int(v) for v in engines.window_args(1920, 1080)[0].split("=")[1].split(","))
    assert w <= 1920 and h <= 1080 - engines.SCREEN_HEADROOM
