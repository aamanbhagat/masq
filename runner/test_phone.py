"""Phone steps against a fake Mobilerun: what each step asks Mobilerun for, finding text on the screen, the AI task,
and which flows need the phone's browser."""
import asyncio
import json

import httpx
import pytest

import flow
import phone
from flow import Run

KEY = "dr_sk_test"


def node(text="", desc="", rid="", box=(0, 0, 0, 0), kids=(), visible=True):
    left, top, right, bottom = box
    return {"text": text, "contentDescription": desc, "hint": "", "resourceId": rid, "className": "android.widget.TextView",
            "boundsInScreen": {"left": left, "top": top, "right": right, "bottom": bottom}, "children": list(kids),
            "isVisibleToUser": visible}


def screen(*kids, app="com.example.shop"):
    return {"a11y_tree": node(box=(0, 0, 1080, 2400), kids=kids),
            "device_context": {"screen_bounds": {"width": 1080, "height": 2400}},
            "phone_state": {"packageName": app, "currentApp": "Shop"}}


class Fake:
    """Mobilerun, as far as phone steps use it. `screens`: what ui-state answers, one per read (the last repeats)."""

    def __init__(self, screens, task_polls=2, task_end=None):
        self.screens, self.asked, self.task_polls = list(screens), [], task_polls
        self.task_end = task_end or {"status": "completed", "succeeded": True, "message": "Done: 3 posts liked", "output": {"liked": "3"}}

    def __call__(self, req: httpx.Request) -> httpx.Response:
        assert req.headers["authorization"] == f"Bearer {KEY}"
        body = json.loads(req.content) if req.content else None
        path = req.url.path.removeprefix("/v1")
        self.asked.append((req.method, path, body))
        if path.endswith("/ui-state"):
            return httpx.Response(200, json=self.screens.pop(0) if len(self.screens) > 1 else self.screens[0])
        if path.endswith("/screenshots"):
            return httpx.Response(200, content=b"\x89PNG fake")
        if path.endswith("/clipboard") and req.method == "GET":
            return httpx.Response(200, json={"text": "copied"})
        if path == "/tasks" and req.method == "POST":
            return httpx.Response(201, json={"id": "t1", "status": "queued"})
        if path == "/tasks/t1":
            self.task_polls -= 1
            return httpx.Response(200, json={"task": self.task_end if self.task_polls <= 0 else {"status": "running"}})
        if path.endswith("/apps/com.locked"):
            return httpx.Response(400, json={"title": "Bad Request", "detail": "DEVICE_TOOL_UNSUPPORTED: protected package"})
        return httpx.Response(204)


class World:
    def __init__(self, device):
        self.phone, self.downloads = device, None


def go(steps, fake, platform="android", values=None, tmp=None):
    device = phone.Phone("d1", platform, "Shop phone", KEY, "https://api.mobilerun.ai/v1", transport=httpx.MockTransport(fake))
    world = World(device)
    world.downloads = tmp
    events = []
    r = Run({"id": "f", "name": "F", "steps": steps}, handlers={**flow.CORE, **phone.HANDLERS}, emit=events.append, values=values or {}, world=world)
    result = asyncio.run(r.run())
    return result, r.scope.values, [a for a in fake.asked if not a[1].endswith("/ui-state")], events


_n = 0


def st(type, _branches=None, **p):
    global _n
    _n += 1
    step = {"id": f"s{_n}", "type": type, "p": p}
    if _branches is not None:
        step["branches"] = _branches
    return step


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(phone, "LOOK_EVERY", 0.01)
    monkeypatch.setattr(phone, "TASK_EVERY", 0.01)


LOGIN = screen(node("Welcome", box=(0, 100, 1080, 200)), node("Look around", box=(0, 300, 1080, 400)),
               node(desc="Login", rid="com.example.shop:id/login", box=(100, 1000, 500, 1100)),
               node("Login", box=(600, 1000, 1000, 1100)), node("Hidden", box=(0, 0, 10, 10), visible=False))


def test_text_is_found_whole_before_part_and_by_id_and_only_when_shown():
    assert phone.middle(phone.find(LOGIN, "login")) == (300, 1050)            # a description counts as its name
    assert phone.middle(phone.find(LOGIN, "LOGIN", 2)) == (800, 1050)
    assert phone.find(LOGIN, "look")["text"] == "Look around"                  # only contains it: after whole ones
    assert phone.find(LOGIN, "Hidden") is None and phone.find(LOGIN, "Nope") is None and phone.find(LOGIN, "login", 3) is None
    assert phone.text_of(LOGIN) == "Welcome\nLook around\nLogin"              # the same label twice in a row once
    assert phone.size(LOGIN) == (1080, 2400) and phone.app_of(LOGIN) == "com.example.shop"


def test_tap_waits_for_the_text_then_taps_its_middle_like_a_person():
    blank = screen(node("Loading", box=(0, 0, 1080, 100)))
    result, _, asked, _ = go([st("phone_tap", on="text", text="Login", nth=2), st("phone_tap", on="point", x=10, y="20"),
                              st("phone_tap", on="text", text="Welcome", long=True, hold=2)], Fake([blank, blank, LOGIN]))
    assert result["status"] == "ok", result
    assert asked == [("POST", "/devices/d1/tap", {"x": 800, "y": 1050, "humanize": True}),
                     ("POST", "/devices/d1/tap", {"x": 10, "y": 20, "humanize": True}),
                     ("POST", "/devices/d1/swipe", {"startX": 540, "startY": 150, "endX": 540, "endY": 150, "duration": 10, "holdMs": 2000})]


def test_a_recorded_tap_finds_its_text_or_else_taps_the_place_it_was(monkeypatch):
    monkeypatch.setattr(phone, "TEXT_OR_PLACE_WAIT", 0.2)
    monkeypatch.setattr(phone, "LOOK_EVERY", 0.05)
    result, _, asked, events = go([st("phone_tap", on="either", text="Login", nth=2, x=1, y=2),
                                   st("phone_tap", on="either", text="Pay now", x=33, y="44")], Fake([LOGIN]))
    assert result["status"] == "ok", result
    assert asked == [("POST", "/devices/d1/tap", {"x": 800, "y": 1050, "humanize": True}),   # moved since: found by its text
                     ("POST", "/devices/d1/tap", {"x": 33, "y": 44, "humanize": True})]      # not there: the place
    assert any("Pay now" in to and "place" in to for to in (e.get("message", "") for e in events))


def test_a_tap_on_text_that_never_shows_ends_at_the_step_limit():
    step = st("phone_tap", text="Pay now")
    step["timeout"] = 0.3
    result, _, asked, _ = go([step], Fake([LOGIN]))
    assert result["status"] == "failed" and "Pay now" in result["error"]["message"], result
    assert asked == []


def test_type_swipe_buttons_apps_links_clipboard_and_reading():
    steps = [st("phone_type", field="Login", text="ana@example.com", clear=True, enter=True),
             st("phone_swipe", dir="up"), st("phone_swipe", dir="points", x1=1, y1=2, x2=3, y2=4, seconds=1),
             st("phone_button", button="back", count=2), st("phone_button", button="enter"),
             st("phone_app", do="open", app="com.instagram.android"), st("phone_app", do="clear", app="com.instagram.android"),
             st("phone_app", do="install", app="com.whatsapp"), st("phone_link", url="https://example.com/x", app="com.android.chrome"),
             st("phone_clipboard", text="hello"), st("phone_read", what="clipboard", into="clip"),
             st("phone_read", what="text", into="seen"), st("phone_read", what="app", into="app")]
    result, values, asked, _ = go(steps, Fake([LOGIN]))
    assert result["status"] == "ok", result
    assert asked == [
        ("POST", "/devices/d1/tap", {"x": 300, "y": 1050, "humanize": True}),
        ("POST", "/devices/d1/keyboard", {"text": "ana@example.com", "clear": True, "humanize": True}),
        ("PUT", "/devices/d1/keyboard", {"key": 66}),
        ("POST", "/devices/d1/swipe", {"startX": 540, "startY": 1920, "endX": 540, "endY": 480, "duration": 400, "humanize": True}),
        ("POST", "/devices/d1/swipe", {"startX": 1, "startY": 2, "endX": 3, "endY": 4, "duration": 1000, "humanize": True}),
        ("POST", "/devices/d1/global", {"action": 1}), ("POST", "/devices/d1/global", {"action": 1}),
        ("PUT", "/devices/d1/keyboard", {"key": 66}),
        ("PUT", "/devices/d1/apps/com.instagram.android", {}), ("PATCH", "/devices/d1/apps/com.instagram.android", {"clearData": True}),
        ("POST", "/devices/d1/apps", {"packageName": "com.whatsapp"}),
        ("POST", "/devices/d1/apps/open-deep-link", {"deepLink": "https://example.com/x", "packageName": "com.android.chrome"}),
        ("POST", "/devices/d1/clipboard", {"text": "hello"}), ("GET", "/devices/d1/clipboard", None)]
    assert values["clip"] == "copied" and values["seen"] == "Welcome\nLook around\nLogin" and values["app"] == "com.example.shop"


def test_an_iphone_installs_by_bundle_and_says_plainly_what_it_cant_do():
    result, _, asked, _ = go([st("phone_app", do="install", app="389801252")], Fake([LOGIN]), platform="ios")
    assert result["status"] == "ok" and asked == [("POST", "/devices/d1/apps", {"bundleId": "389801252"})]
    result, _, asked, _ = go([st("phone_app", do="open", app="com.burbn.instagram")], Fake([LOGIN]), platform="ios")
    assert result["status"] == "failed" and "Tap the app's icon" in result["error"]["message"] and asked == []


def test_mobilerun_refusing_a_step_fails_it_with_the_reason():
    result, _, _, _ = go([st("phone_app", do="close", app="com.locked")], Fake([LOGIN]))
    assert result["status"] == "failed" and result["error"]["message"] == "Mobilerun can't do that on this phone."


def test_if_the_phone_shows_and_wait_until_gone():
    steps = [st("if_phone", [{"k": "then", "steps": [st("set", name="r", value="yes")]}, {"k": "else", "steps": [st("set", name="r", value="no")]}],
                text="Welcome"),
             st("if_phone", [{"k": "then", "steps": [st("set", name="g", value="shown")]}, {"k": "else", "steps": [st("set", name="g", value="gone")]}],
                text="Welcome", state="gone"),
             st("phone_wait", text="Loading", state="gone")]
    loading = screen(node("Loading", box=(0, 0, 1080, 100)))
    result, values, _, _ = go(steps, Fake([LOGIN, LOGIN, loading, loading, LOGIN]))
    assert result["status"] == "ok", result
    assert values["r"] == "yes" and values["g"] == "gone"


def test_the_ai_task_answers_with_the_fields_asked_for(tmp_path):
    fake = Fake([LOGIN])
    result, values, asked, events = go([st("phone_ai", task="Like 3 posts about cooking", fields="liked", into="answer", model="mobilerun/mobile-agent-fast"),
                                        st("phone_screenshot", into="shot")], fake, tmp=tmp_path)
    assert result["status"] == "ok", result
    assert asked[0] == ("POST", "/tasks", {"deviceId": "d1", "task": "Like 3 posts about cooking", "executionTimeout": 600, "humanize": True,
                                           "llmModel": "mobilerun/mobile-agent-fast",
                                           "outputSchema": {"type": "object", "properties": {"liked": {"type": "string"}}, "required": ["liked"]}})
    assert values["answer"] == {"liked": "3"}
    assert open(values["shot"], "rb").read() == b"\x89PNG fake"
    assert not any(a[1].endswith("/cancel") for a in asked), "a finished task isn't cancelled"


def test_a_failed_ai_task_fails_the_step_and_one_cut_short_is_cancelled():
    fake = Fake([LOGIN], task_end={"status": "failed", "message": "The app asked for a login"})
    result, _, _, _ = go([st("phone_ai", task="Post a story", into="a")], fake)
    assert result["status"] == "failed" and "The app asked for a login" in result["error"]["message"]
    fake = Fake([LOGIN], task_polls=10_000)
    step = st("phone_ai", task="Scroll forever")
    step["timeout"] = 0.2
    result, _, asked, _ = go([step], fake)
    assert result["status"] == "failed"
    assert asked[-1] == ("POST", "/tasks/t1/cancel", None), "a task cut short mustn't go on using credits"


def test_a_phone_step_outside_a_phone_run_says_so():
    r = Run({"id": "f", "steps": [st("phone_tap", text="OK")]}, handlers={**flow.CORE, **phone.HANDLERS}, emit=lambda e: None, world=None)
    result = asyncio.run(r.run())
    assert result["status"] == "failed" and "runs on a phone" in result["error"]["message"]


def test_failure_text_never_carries_the_key():
    assert "API key" in phone.failure(401, "") and KEY not in phone.failure(401, f'{{"detail": "bad"}}')
    assert phone.failure(402, '{"code": "MINUTE_BALANCE_EXHAUSTED"}').startswith("Your Mobilerun account has no phone minutes")
    assert phone.failure(500, '{"detail": "boom"}') == "Mobilerun: boom"


def test_only_flows_with_browser_steps_open_the_phones_chrome():
    core = set(flow.CORE)
    plain = {"steps": [st("phone_tap", text="OK"), st("set", name="a", value="1"), st("http", url="https://x"),
                       st("if", [{"k": "then", "steps": [st("phone_ai", task="x")], "cond": {"rows": [{"left": "1", "op": "eq", "right": "1"}]}}]),
                       st("click", target={"by": []}, disabled=True)]}
    plain["steps"][-1]["disabled"] = True
    assert not phone.needs_browser(plain, {}, core)
    assert phone.needs_browser({"steps": [st("goto", url="https://x")]}, {}, core)
    assert phone.needs_browser({"steps": [st("call", flow="sub")]}, {"sub": {"steps": [st("loop", [{"k": "body", "steps": [st("read_text")]}])]}}, core)
    assert phone.needs_browser({"steps": [st("if", [{"k": "then", "steps": [], "cond": {"rows": [{"op": "exists", "target": {}}]}}])]}, {}, core)
    assert phone.needs_browser({"steps": [st("if_picture", [{"k": "then", "steps": []}])]}, {}, core)
    # A loop's while or until, Retry's until, or a loop over the page's elements reads the page too.
    on_page = {"rows": [{"op": "exists", "target": {}}]}
    body = [{"k": "body", "steps": []}]
    assert phone.needs_browser({"steps": [st("loop", body, mode="while", cond=on_page)]}, {}, core)
    assert phone.needs_browser({"steps": [st("retry", body, until=on_page)]}, {}, core)
    assert phone.needs_browser({"steps": [st("loop", body, mode="elements", target={})]}, {}, core)
    assert not phone.needs_browser({"steps": [st("loop", body, mode="while", cond={"rows": [{"op": "eq", "a": "1", "b": "1"}]})]}, {}, core)
