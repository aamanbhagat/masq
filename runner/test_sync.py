import sync


def test_same_page_ignores_each_browsers_own_query_parts_and_hash_but_not_path_site_or_search():
    assert sync.same_page("https://www.google.com/search?q=a&ei=1", "https://www.google.com/search?q=a&ei=2")
    assert not sync.same_page("https://www.google.com/search?q=cats", "https://www.google.com/search?q=dogs")
    assert not sync.same_page("https://www.youtube.com/watch?v=A", "https://www.youtube.com/watch?v=B")
    assert sync.same_page("https://a.com/p?page=2&sid=abc", "https://a.com/p?page=2&sid=xyz"), "never sent to the main profile's session"
    assert sync.same_page("https://a.com/p?utm_source=x&x=Qz5aZb3KJr8a9Lp0Q", "https://a.com/p?x=Pd1bTc7Lm2n4Qk3R")
    assert sync.same_page("https://x.com/a/", "https://x.com/a#top")
    assert not sync.same_page("https://x.com/a", "https://x.com/b")
    assert not sync.same_page("https://x.com/a", "https://y.com/a")


def test_only_web_pages_are_mirrored():
    assert sync.mirrorable("https://example.com")
    assert not sync.mirrorable("about:blank")
    assert not sync.mirrorable("chrome://settings")


def test_capture_script_only_reports_real_input():
    # Every listener checks isTrusted, so page-generated (synthetic) events never mirror.
    js = sync.CAPTURE_JS
    for event in ("mousemove", "mousedown", "wheel", "keydown", "change"):
        assert event in js
    assert js.count("isTrusted") >= 5


# --- fakes: just enough of Playwright and CDP to drive Leader and Follower without a browser ---

import asyncio
import json
import shutil
import subprocess


class FakeCDP:
    def __init__(self, browser=None, fail=(), slow=None):
        self.browser = browser or FakeWindow()
        self.sent: list[tuple[float, str, dict]] = []
        self.handlers: dict[str, list] = {}
        self.fail, self.slow = set(fail), slow or {}
        self.detached = False

    def on(self, event, handler):
        self.handlers.setdefault(event, []).append(handler)

    def fire(self, event, payload):
        for h in self.handlers.get(event, []):
            h(payload)

    async def send(self, method, params=None):
        params = params or {}
        self.sent.append((asyncio.get_event_loop().time(), method, params))
        if method in self.slow:
            await asyncio.sleep(self.slow[method])
        if method in self.fail:
            raise RuntimeError(method + " failed")
        if method == "Browser.getWindowForTarget":
            return {"windowId": 1, "bounds": {"width": self.browser.w, "height": self.browser.h}}
        if method == "Browser.setWindowBounds":
            b = params["bounds"]
            if "width" in b:
                self.browser.w, self.browser.h = min(b["width"], self.browser.max_w), min(b["height"], self.browser.max_h)
            return {}
        if method == "Page.getLayoutMetrics":
            return {"cssLayoutViewport": {"clientWidth": self.browser.w, "clientHeight": self.browser.h - self.browser.bars}}
        if method == "Page.getFrameTree":
            return {"frameTree": {"frame": {"id": "F"}}}
        if method == "Page.createIsolatedWorld":
            return {"executionContextId": 7}
        if method == "Runtime.callFunctionOn":
            return {"result": {"value": {"x": 50.0, "y": 60.0}}}
        return {}

    async def detach(self):
        self.detached = True

    def mouse(self, kind=None):
        return [(t, p) for t, m, p in self.sent if m == "Input.dispatchMouseEvent" and (kind is None or p["type"] == kind)]


class FakeWindow:
    def __init__(self, w=1400, h=900, max_w=10000, max_h=10000, bars=85):
        self.w, self.h, self.max_w, self.max_h, self.bars = w, h, max_w, max_h, bars


class FakeKeyboard:
    def __init__(self, log, name):
        self.log, self.name = log, name

    async def down(self, key):
        if len(key) == 1 and not key.isascii():
            raise ValueError("Unknown key: " + key)
        self.log.append((self.name, "down", key))

    async def up(self, key):
        self.log.append((self.name, "up", key))

    async def insert_text(self, text):
        self.log.append((self.name, "text", text))


class FakePage:
    def __init__(self, log, name, url="https://a.example/"):
        self.name, self.url, self.log = name, url, log
        self.keyboard = FakeKeyboard(log, name)
        self.listeners: list[tuple[str, object]] = []
        self.main_frame = object()
        self.closed = False

    def is_closed(self):
        return self.closed

    def on(self, event, handler):
        self.listeners.append((event, handler))

    def remove_listener(self, event, handler):
        self.listeners.remove((event, handler))

    async def bring_to_front(self):
        self.log.append((self.name, "front", None))


class FakeCtx:
    def __init__(self, n=1, **cdp):
        self.log: list = []
        self.pages = [FakePage(self.log, i) for i in range(n)]
        self.window = FakeWindow()
        self.cdp_args = cdp
        self.sessions: list[FakeCDP] = []
        self.listeners: list = []

    async def new_cdp_session(self, page):
        s = FakeCDP(self.window, **self.cdp_args)
        self.sessions.append(s)
        return s

    def on(self, event, handler):
        self.listeners.append((event, handler))

    def remove_listener(self, event, handler):
        self.listeners.remove((event, handler))


async def settle(f, extra=0.0):
    """Waits until the follower has done everything queued."""
    while not f.queue.empty():
        await asyncio.sleep(0.005)
    await asyncio.sleep(0.02 + extra)


def follow(ctx, actions, extra=0.0):
    async def go():
        f = sync.Follower(ctx)
        for a in actions:
            f.push(a)
        await settle(f, extra)
        return f
    return asyncio.run(go())


# --- 1. the tab in front ---

def test_followers_never_bring_a_tab_to_the_front():
    # Bringing a tab to the front raises that browser's window over the main one and takes the keyboard:
    # what the person types next would go to a follower and not be mirrored. Input goes to the right tab by number.
    assert "visibilitychange" not in sync.CAPTURE_JS
    ctx = FakeCtx(n=2)
    follow(ctx, [{"t": "tab", "p": 1}])
    assert [e for _, e, _ in ctx.log if e == "front"] == []


# --- 2. input methods ---

def test_text_an_input_method_commits_is_inserted():
    assert "compositionend" in sync.CAPTURE_JS
    ctx = FakeCtx()
    follow(ctx, [{"t": "text", "data": "你好", "p": 0}, {"t": "text", "data": "", "p": 0}])
    assert ctx.log == [(0, "text", "你好")]


def test_capture_script_skips_keys_for_an_input_method_and_sends_what_it_commits():
    node = shutil.which("node")
    if not node:
        return
    harness = r"""
const vm = require('vm');
const L = {}, sent = [];
const on = (t, f) => { (L[t] = L[t] || []).push(f); };
const fire = (t, e) => (L[t] || []).forEach(f => f({ isTrusted: true, ...e }));
const ctx = { addEventListener: on, performance: { now: () => 0 }, setTimeout, CSS: { escape: s => s },
              Element: class {}, HTMLSelectElement: class {}, masqSync: s => sent.push(JSON.parse(s)),
              document: { addEventListener: on, visibilityState: 'visible', hasFocus: () => true } };
ctx.window = ctx; ctx.top = ctx;
vm.runInNewContext(process.argv[1], ctx);
fire('keydown', { key: 'n', code: 'KeyN', keyCode: 229 });           // starts the composition
fire('keyup', { key: 'n', code: 'KeyN', isComposing: true });
fire('keydown', { key: 'Enter', code: 'Enter', isComposing: true });   // commits it
fire('compositionend', { data: '你' });
fire('keyup', { key: 'Enter', code: 'Enter' });                       // its release comes after the end
fire('keydown', { key: 'a', code: 'KeyA', keyCode: 65 });
fire('keyup', { key: 'a', code: 'KeyA' });
fire('keydown', { key: 'n', code: 'KeyN', isTrusted: false });
console.log(JSON.stringify(sent));
"""
    out = subprocess.run([node, "-e", harness, sync.CAPTURE_JS], capture_output=True, text=True, encoding="utf-8", timeout=20)
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == [{"t": "text", "data": "你"},
                                      {"t": "key", "d": "down", "key": "a", "code": "KeyA"},
                                      {"t": "key", "d": "up", "key": "a", "code": "KeyA"}]


# --- 3. keys under Cmd ---

def key(d, k, code=None):
    return {"t": "key", "d": d, "key": k, "code": code or ("Key" + k.upper() if len(k) == 1 else k), "p": 0}


def test_cmd_release_lets_go_of_the_letters_a_mac_never_sent_up():
    ctx = FakeCtx()
    f = follow(ctx, [key("down", "Meta", "MetaLeft"), key("down", "c"), key("down", "v"),
                     key("up", "Meta", "MetaLeft"), key("up", "v")])   # a late key-up (not a Mac) isn't sent twice
    calls = [(e, k) for _n, e, k in ctx.log]
    assert calls[:3] == [("down", "Meta"), ("down", "c"), ("down", "v")]
    assert sorted(calls[3:5]) == [("up", "c"), ("up", "v")] and calls[5:] == [("up", "Meta")]
    assert f.keys == {}


def test_keys_are_held_by_code_so_a_shifted_letter_comes_up_as_its_unshifted_self():
    ctx = FakeCtx()
    f = follow(ctx, [key("down", "Shift", "ShiftLeft"), key("down", "A", "KeyA"), key("up", "Shift", "ShiftLeft"), key("up", "a", "KeyA")])
    assert f.keys == {}
    assert [(e, k) for _n, e, k in ctx.log][-1] == ("up", "A")


def test_a_letter_the_layout_lacks_is_typed_but_not_under_a_shortcut():
    ctx = FakeCtx()
    follow(ctx, [key("down", "é", "KeyE"), key("down", "Control", "ControlLeft"), key("down", "ü", "KeyU")])
    assert [(e, k) for _n, e, k in ctx.log] == [("text", "é"), ("down", "Control")]


# --- 4. CDP sessions are let go of ---

def test_close_lets_go_and_detaches_every_session_and_listener():
    async def go():
        ctx = FakeCtx()
        f = sync.Follower(ctx)
        f.push({"t": "down", "x": 10, "y": 10, "b": 0, "p": 0})
        f.push(key("down", "Meta", "MetaLeft"))
        await settle(f)
        f.close()
        await f.ending
        return ctx, f
    ctx, f = asyncio.run(go())
    assert ctx.sessions and all(s.detached for s in ctx.sessions)
    assert ctx.pages[0].listeners == [] and f.sessions == {}
    assert ctx.sessions[0].mouse("mouseReleased"), "the held button came up first"
    assert (0, "up", "Meta") in ctx.log


def test_a_key_on_its_way_down_when_the_sync_ends_still_comes_up():
    """The key was noted as held only once the browser had answered: a sync that ended in between left it down in the
    follower (a Cmd left down turns every later letter into a shortcut)."""
    async def go():
        ctx = FakeCtx()
        sent = asyncio.Event()

        async def slow_down(k):
            ctx.log.append((0, "down", k))      # the browser has it
            sent.set()
            await asyncio.sleep(30)             # its answer is still on the way
        ctx.pages[0].keyboard.down = slow_down
        f = sync.Follower(ctx)
        f.push(key("down", "Meta", "MetaLeft"))
        await sent.wait()
        f.close()
        await f.ending
        return ctx
    assert [(e, k) for _n, e, k in asyncio.run(go()).log] == [("down", "Meta"), ("up", "Meta")]


def test_window_size_detaches_its_session_when_asking_fails():
    ctx = FakeCtx(fail=["Browser.getWindowForTarget"])
    assert asyncio.run(sync.window_size(ctx, ctx.pages[0])) is None
    assert ctx.sessions[0].detached
    ctx = FakeCtx()
    assert asyncio.run(sync.window_size(ctx, ctx.pages[0])) == {"w": 1400, "h": 900, "vw": 1400, "vh": 815} and ctx.sessions[0].detached


# --- 5. a window that can't take the size ---

def test_points_are_scaled_and_kept_inside_a_window_smaller_than_the_main_one():
    ctx = FakeCtx()
    ctx.window = FakeWindow(w=800, h=600, max_w=1200, max_h=800)
    f = follow(ctx, [{"t": "resize", "w": 1400, "h": 900}, {"t": "move", "x": 700, "y": 400, "p": 0},
                     {"t": "move", "x": 5000, "y": -20, "p": 0}])
    # page areas: this one 1200x715, the main one 1400x815 (same bars)
    assert f.view == (1200, 715)
    (_t, a), (_t2, b) = ctx.sessions[0].mouse("mouseMoved")
    assert (round(a["x"]), round(a["y"])) == (600, 351)
    assert (b["x"], b["y"]) == (1199, 0)


def test_points_are_left_alone_when_the_window_takes_the_size():
    ctx = FakeCtx()
    f = follow(ctx, [{"t": "resize", "w": 1400, "h": 900}, {"t": "move", "x": 700, "y": 400, "p": 0}])
    assert f.scale == (1.0, 1.0) and f.view is None
    assert [(p["x"], p["y"]) for _t, p in ctx.sessions[0].mouse("mouseMoved")] == [(700.0, 400.0)]


def test_a_main_window_that_gives_only_its_page_area_is_matched_by_page_area():
    # A Firefox main window tells a made-up outer size, so it gives its page area: this window gets its own bars added.
    ctx = FakeCtx()
    f = follow(ctx, [{"t": "resize", "vw": 1200, "vh": 700}, {"t": "move", "x": 700, "y": 400, "p": 0}])
    assert (ctx.window.w, ctx.window.h) == (1200, 785)
    assert f.scale == (1.0, 1.0) and f.view is None
    assert [(p["x"], p["y"]) for _t, p in ctx.sessions[0].mouse("mouseMoved")] == [(700.0, 400.0)]


# --- 6. the leader leaves no listener behind ---

def test_leader_stop_removes_its_listeners_and_a_restart_adds_them_once():
    async def go():
        ctx = FakeCtx()
        leader = sync.Leader(ctx, lambda _a: None)
        await leader.start()
        first = len(ctx.pages[0].listeners)
        await leader.stop()
        after_stop = len(ctx.pages[0].listeners)
        await leader.start()
        return first, after_stop, len(ctx.pages[0].listeners), ctx
    first, after_stop, again, ctx = asyncio.run(go())
    assert first > 0 and after_stop == 0 and again == first
    assert ctx.sessions[0].detached and ctx.listeners


def test_a_tab_that_fails_to_attach_is_tried_again_from_scratch():
    async def go():
        ctx = FakeCtx(fail=["Page.enable"])
        leader = sync.Leader(ctx, lambda _a: None)
        try:
            await leader.start()
        except RuntimeError:
            pass
        return leader, ctx
    leader, ctx = asyncio.run(go())
    assert not leader.on and leader.sessions == {} and ctx.sessions[0].detached


# --- 7. presses and the moves behind them ---

def test_a_release_reports_only_the_buttons_still_down():
    ctx = FakeCtx()
    follow(ctx, [{"t": "down", "x": 1, "y": 1, "b": 0, "p": 0}, {"t": "down", "x": 1, "y": 1, "b": 2, "p": 0},
                 {"t": "up", "x": 1, "y": 1, "b": 0, "p": 0}, {"t": "up", "x": 1, "y": 1, "b": 2, "p": 0}])
    ups = [(p["button"], p["buttons"]) for _t, p in ctx.sessions[0].mouse("mouseReleased")]
    assert ups == [("left", 2), ("right", 0)]


def test_moves_queued_behind_a_slow_find_keep_their_spacing():
    async def go():
        ctx = FakeCtx(slow={"Runtime.callFunctionOn": 0.3})
        f = sync.Follower(ctx)
        f.push({"t": "down", "x": 10, "y": 10, "b": 0, "sel": "#go", "p": 0})
        for i in range(6):
            await asyncio.sleep(0.04)
            f.push({"t": "move", "x": 10 + i, "y": 10, "p": 0})
        await settle(f, 0.1)
        return ctx
    ctx = asyncio.run(go())
    times = [t for t, _p in ctx.sessions[0].mouse("mouseMoved")]
    assert len(times) == 6
    # Half of their 40 ms while catching up (5 gaps: 100 ms), not all at once. Measured over the whole run, so a coarse
    # clock (Windows) can't fail it.
    assert times[-1] - times[0] >= 0.06, times
    shifted = [p for _t, p in ctx.sessions[0].mouse("mouseMoved")][0]
    assert (shifted["x"], shifted["y"]) == (50.0, 60.0), "moves while held keep the element-aimed offset"


# --- 8. other ---

def test_back_and_forward_buttons_are_not_mirrored_as_left_clicks():
    ctx = FakeCtx()
    follow(ctx, [{"t": "down", "x": 1, "y": 1, "b": 3, "p": 0}, {"t": "up", "x": 1, "y": 1, "b": 3, "p": 0}])
    assert [p["button"] for _t, p in ctx.sessions[0].mouse()] == ["back", "back"]


# --- Firefox: the readers of each frame's sandbox (record.read_frame), with a fake frame ---

class FakeSandboxFrame:
    """A Firefox frame's sandbox as the readers see it: a read (poll) waits for reports while the script is there and
    answers 'none' when it isn't; the document going (`navigate`) fails a waiting read and takes the script away; a
    stop takes it away and answers a waiting read. Each call takes the time a browser's answer does."""

    def __init__(self, poll_delay=0.0, stop_delay=0.0):
        self.log: list[str] = []
        self.has = False
        self.waiting: asyncio.Future | None = None
        self.poll_delay, self.stop_delay = poll_delay, stop_delay

    def is_detached(self):
        return False

    async def evaluate(self, js, *_args):
        if js.startswith("(() => { const p = "):          # a read
            if not self.has:
                await asyncio.sleep(self.poll_delay)
                return "none"
            self.waiting = asyncio.get_event_loop().create_future()
            return await self.waiting
        if js.startswith("(() => { const s = "):          # a stop
            self.log.append("stop")
            self.has = False
            if self.waiting is not None and not self.waiting.done():
                self.waiting.set_result(None)
            await asyncio.sleep(self.stop_delay)
            return None
        self.log.append("install")
        self.has = True
        return None

    def navigate(self):
        self.has = False
        if self.waiting is not None and not self.waiting.done():
            self.waiting.set_exception(RuntimeError("Execution context was destroyed, most likely because of a navigation"))


class FakeFirefoxPage(FakePage):
    def __init__(self, log, name, frame):
        super().__init__(log, name)
        self.frames = [frame]


class FakeFirefoxCtx(FakeCtx):
    """A context whose browser is Firefox (sync.is_firefox), with one tab of one frame."""

    def __init__(self, frame):
        super().__init__(0)
        self.pages = [FakeFirefoxPage(self.log, 0, frame)]
        self.browser = type("B", (), {"browser_type": type("T", (), {"name": "firefox"})()})()


async def reinstalled(frame, within):
    """Waits until the frame has the script again."""
    end = asyncio.get_event_loop().time() + within
    while not frame.has:
        if asyncio.get_event_loop().time() > end:
            return False
        await asyncio.sleep(0.005)
    return True


def test_a_firefox_main_window_puts_its_script_in_each_new_page_at_once_however_many_there_are():
    # 25 pages in a row with nothing pressed on them (addresses typed in the bar): each gets the script at once. A page
    # going is no failure: counted as one, the 20th on would wait half a second, and a press made then would be lost.
    async def go():
        frame = FakeSandboxFrame()
        leader = sync.leader(FakeFirefoxCtx(frame), lambda ev: None)
        assert isinstance(leader, sync.FirefoxLeader)
        await leader.start()
        assert await reinstalled(frame, 0.3)
        for n in range(25):
            frame.navigate()
            assert await reinstalled(frame, 0.25), f"page {n + 1} got no script in time"
        await leader.stop()
    asyncio.run(go())


def test_a_firefox_main_window_stopped_as_a_page_goes_leaves_no_script_in_the_next_page():
    # The page goes to another address just as the sync stops: the read of the new document answers 'none' while the
    # stop is under way. The script must not be put in after the stop has taken it out (its listeners would stay).
    async def go():
        frame = FakeSandboxFrame(poll_delay=0.05, stop_delay=0.1)
        leader = sync.leader(FakeFirefoxCtx(frame), lambda ev: None)
        await leader.start()
        assert await reinstalled(frame, 0.3)
        frame.navigate()
        await asyncio.sleep(0.04)              # the reader is reading the new document, which has no script yet
        await leader.stop()
        await asyncio.sleep(0.2)
        assert "install" not in frame.log[frame.log.index("stop"):], frame.log
        assert not leader.tasks and not leader.polling
    asyncio.run(go())


def test_a_firefox_follower_resized_by_the_person_scales_points_to_its_new_page_area(monkeypatch):
    # Masq can't size a Firefox window, so the person may: its page area is looked at again (at most once a second,
    # before a point is placed), not only when the sync lined the windows up.
    monkeypatch.setattr(sync, "REMEASURE_S", 0.05)
    own = {"vw": 1000.0, "vh": 800.0}

    class Frame:
        async def evaluate(self, js, *_a):
            assert js == sync.SIZE_JS
            return dict(own)

    class Recording(sync.FirefoxFollower):
        async def mouse(self, page, kind, x, y, mods, *, button="none", count=1):
            self.points.append((x, y))

    async def go():
        ctx = FakeCtx(1)
        ctx.pages[0].main_frame = Frame()
        f = Recording(ctx)
        f.points = []
        await f.align({"urls": [], "window": {"vw": 1000, "vh": 800}})
        assert f.scale == (1.0, 1.0)
        f.push({"t": "move", "x": 400, "y": 300, "p": 0})
        await settle(f)
        own.update(vw=500.0, vh=400.0)           # the person made the window smaller
        await asyncio.sleep(0.06)
        f.push({"t": "move", "x": 400, "y": 300, "p": 0})
        await settle(f)
        f.close()
        await f.ending
        return f.points
    assert asyncio.run(go()) == [(400.0, 300.0), (200.0, 150.0)]
