"""The Adaptive Recorder: addresses and navigation (pure, no browser needed), then recording and replaying in a hidden
browser against pages that make up tokens, ids, classes and row order on every visit."""
import asyncio
import json

import pytest

import adaptive
import record
from adaptive import Steps, classify, clean_url
from test_actions import ENGINE, QUICK, b, ok, st  # noqa: F401  (b is the shared hidden browser)
from test_actions import pytestmark as needs_browser


# ---- addresses -------------------------------------------------------------------------------------

@pytest.mark.parametrize("url, clean", [
    ("https://shop.example/item?id=42&utm_source=mail&utm_medium=x", "https://shop.example/item?id=42"),
    ("https://site.example/?__cf_chl_tk=Xyz.123-abc&__cf_chl_rt_tk=Qq9", "https://site.example/"),
    ("https://site.example/p?__cf_chl_f_tk=a1&q=lamp", "https://site.example/p?q=lamp"),
    ("https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=AbC123xYz789Qw", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    ("https://a.example/x?fbclid=IwAR0&gclid=Cj0&msclkid=1&_gl=1*abc&srsltid=AfmBOo", "https://a.example/x"),
    ("https://a.example/x;jsessionid=8A2B3C4D5E6F?page=2", "https://a.example/x?page=2"),
    ("https://a.example/x?sid=0b13568956b37a03a53c59e0&tab=2", "https://a.example/x?tab=2"),
    ("https://a.example/x?sid=en&s=shoes&_=1735689600123", "https://a.example/x?sid=en&s=shoes"),
    ("https://a.example/reset?token=abc123def456ghi&sig=99ff", "https://a.example/reset?token=abc123def456ghi&sig=99ff"),
    ("https://a.example/s?q=red%20shoes&sort=price+asc#reviews", "https://a.example/s?q=red%20shoes&sort=price+asc#reviews"),
    ("https://www.google.com/search?q=lamps&sca_esv=1a2b&ei=Xy7z&ved=0ahUKEw&oq=lamps&gs_lcrp=EgZj", "https://www.google.com/search?q=lamps"),
    ("https://other.example/search?q=lamps&ei=3", "https://other.example/search?q=lamps&ei=3"),
    ("https://www.bing.com/search?q=lamps&form=QBLH&sp=-1&cvid=9F", "https://www.bing.com/search?q=lamps"),
    ("https://www.climbing.com/quote?form=contact&sp=2", "https://www.climbing.com/quote?form=contact&sp=2"),     # no search engine: its name only ends like one
    ("https://a.example/?", "https://a.example/"),
    ("https://a.example/plain", "https://a.example/plain"),
])
def test_an_address_loses_what_was_made_up_for_one_visit_and_keeps_the_rest(url, clean):
    assert clean_url(url) == clean


def test_the_address_asked_for_is_kept_on_https_when_the_site_went_there():
    assert adaptive.asked_url("http://shop.example/", "https://shop.example/en/") == "https://shop.example/"
    assert adaptive.asked_url("http://shop.example/", "https://www.shop.example/") == "http://shop.example/"
    assert adaptive.asked_url("", "https://shop.example/en/") == "https://shop.example/en/"


def hist(i, *ids):
    return {"currentIndex": i, "entries": [{"id": n, "url": f"https://a/{n}", "userTypedURL": f"https://a/{n}"} for n in ids]}


def test_who_moved_the_tab_comes_from_what_the_browser_says():
    known = {7, 12}
    assert classify(known, 2, hist(1, 1, 7, 12), None, False) == "back"
    assert classify(known, 1, hist(2, 1, 7, 12), None, False) == "forward"
    assert classify(known, 1, hist(1, 1, 7, 12), "historySameDocument", True) == "same"
    assert classify(known, 1, hist(2, 1, 7, 20), "anchorClick", False) == "page"
    assert classify(known, 1, hist(2, 1, 7, 20), "metaTagRefresh", False) == "refresh"
    assert classify(known, 1, hist(1, 1, 7), None, False) == "reload"
    assert classify(known, 1, hist(1, 1, 7), "reload", False) == "page", "a reload the page asked for"
    assert classify(known, 1, hist(2, 1, 7, 20), None, False) == "goto"
    assert classify(known, 2, hist(1, 1, 7, 12), None, True) == "back", "Back within one page's own history"
    assert classify(set(), -1, None, None, False) == "goto", "with no history, an unasked navigation is the person's"


def test_in_firefox_who_moved_the_tab_comes_from_the_pages_own_requests_and_the_document():
    # Firefox has no CDP: the page's requests to move come from the Navigation API (none for an address typed or
    # Reload), a document's timeOrigin tells a move within it, its navigation type tells Reload and Back/Forward.
    t = adaptive.Tab(entries=["/a"], at=0, origin=1.0)
    ask = lambda url, how, same=False: {"t": "asked", "url": url, "how": how, "same": same}
    assert t.moved("/b", 2.0, "navigate", ask("/b", "push")) == "page" and t.entries == ["/a", "/b"]
    assert t.moved("/a", 3.0, "back_forward", ask("/a", "traverse")) == "back" and t.at == 0
    assert t.moved("/b", 4.0, "back_forward", ask("/b", "traverse")) == "forward" and t.at == 1
    assert t.moved("/b", 5.0, "reload", None) == "reload" and t.entries == ["/a", "/b"]
    assert t.moved("/b", 6.0, "reload", ask("/b", "reload")) == "page", "a reload the page asked for"
    assert t.moved("/c", 7.0, "navigate", None) == "goto" and t.entries == ["/a", "/b", "/c"]
    assert t.moved("/c?tab=2", 7.0, "navigate", ask("/c?tab=2", "push", True)) == "same" and t.entries[-1] == "/c?tab=2"
    assert t.moved("/c", 7.0, "navigate", ask("/c", "traverse", True)) == "back", "Back within one page's own history"
    assert t.moved("/c?x=1", 7.0, "navigate", None) == "same", "the same document: the page rewrote its address"
    assert t.moved("/d", 8.0, "navigate", ask("/d", "replace")) == "page" and t.entries == ["/a", "/b", "/d", "/c?tab=2"]
    assert t.moved("/z", 9.0, "back_forward", None) == "goto", "back to a page from before the recording"
    # The page's request to move is matched to the move it caused: by its address, or the one redirected from.
    w = adaptive.Tab()
    w.asks = [(0.0, ask("/hop", "push")), (1.0, ask("/x", "push"))]
    assert w.ask_for("/terms?sid=1", "/hop", 2.0)["url"] == "/hop" and w.ask_for("/y", "/y", 2.0) is None
    assert w.ask_for("/x", "/x", 30.0) is None, "a request that led nowhere for a while is forgotten"


def test_in_firefox_a_move_with_no_request_of_its_own_is_not_given_the_address_of_the_one_before():
    # An address typed (http://a.test/start, redirected to /home), then Back to a page the browser kept from before
    # the recording: that move sends no request. Its Go to is the page it went to, not the address typed earlier.
    class Req:
        def __init__(self, url, to=None):
            self.url, self.redirected_to = url, to
    t = adaptive.Tab()
    assert t.first_for("http://a.test/x") == "", "no request yet"
    t.request = Req("http://a.test/start", Req("https://a.test/start", Req("https://a.test/home")))
    assert t.first_for("https://a.test/home#top") == "http://a.test/start", "the address asked for, before its redirects"
    assert t.first_for("https://b.test/before") == "", "a move the request didn't lead to"


# ---- reports -> steps --------------------------------------------------------------------------------

def el(css, key=None, **kw):
    d = {"target": {"by": [{"css": css}], "name": css}, "tag": kw.pop("tag", "button"), "type": "", "field": False, "secret": False, "role": "",
         "checked": False, "value": "", "option": "", "files": [], **kw}
    if key:
        d["key"] = key
    return d


def steps_of(events, start=None):
    ops = []
    s = Steps(ops.append)
    if start:
        s.start = s.add("goto", url=start)
    for at, ev in events:
        s.feed(ev, at, s.tab if ev["t"] in ("tab_open", "tab_close") else ev.pop("tab", s.tab))
    return [(x["type"], {k: v for k, v in x["p"].items() if k != "target"}) for x in s.steps], ops


def nav(how, url="https://a.example/", **kw):
    return {"t": "nav", "how": how, "url": url, **kw}


def test_only_the_persons_own_navigation_becomes_a_step():
    steps, _ = steps_of([
        (1.0, nav("page", "https://a.example/?__cf_chl_rt_tk=1")),                  # a bot check's hops on the start page
        (1.3, nav("same", "https://a.example/?__cf_chl_tk=2")), (1.6, nav("page", "https://a.example/")),
        (5.0, {"t": "click", "el": el("#more")}), (11.0, nav("page", "https://a.example/list")),   # a slow load after a click
        (12.0, nav("page", "https://a.example/list?p=1")),                                         # and its redirect
        (20.0, nav("back")), (22.0, nav("forward")), (24.0, nav("reload")),
        (30.0, nav("goto", "https://b.example/?utm_source=x&id=3")), (31.0, nav("page", "https://b.example/en/?id=3")),
        (40.0, nav("refresh", "https://b.example/next")), (60.0, nav("page", "https://b.example/later")),
    ], start="https://a.example/?__cf_chl_tk=abc")
    assert steps == [("goto", {"url": "https://a.example/"}), ("click", {"expects_nav": True}), ("back", {}), ("forward", {}), ("reload", {}),
                     ("goto", {"url": "https://b.example/?id=3"})]


def test_a_file_or_a_drop_that_loads_a_page_is_waited_for():
    steps, _ = steps_of([(1.0, {"t": "change", "el": el("#file", tag="input", type="file", files=["a.pdf"])}), (1.6, nav("page", "https://a.example/done?id=77")),
                         (5.0, {"t": "drag", "el": el("#card"), "dx": 300, "dy": 4, "to": el("#bin")}), (5.5, nav("page", "https://a.example/bin"))])
    assert [k for k, _p in steps] == ["upload", "wait_load", "drag", "wait_load"]


def test_the_start_page_is_replaced_when_the_first_thing_done_is_to_go_elsewhere():
    steps, _ = steps_of([(2.0, nav("goto", "https://b.example/")), (4.0, nav("goto", "https://c.example/"))], start="https://a.example/")
    assert steps == [("goto", {"url": "https://b.example/"}), ("goto", {"url": "https://c.example/"})]


def test_a_press_that_moves_the_page_and_browser_shortcuts():
    field = el("#q", key="k1", tag="input", field=True)
    steps, _ = steps_of([
        (0.0, {"t": "input", "el": {**field, "value": "lamp"}}), (0.5, {"t": "key", "key": "Enter", "el": field}),
        (1.0, nav("page", "https://a.example/s?q=lamp")),                            # Enter sent the form: wait for the page
        (5.0, {"t": "key", "key": "Meta+R", "el": el("body")}), (5.1, nav("reload")),    # ⌘R: a Reload, not a key a run can't press
        (9.0, {"t": "click", "el": el("#back-link")}), (9.4, nav("back")),           # a Back link in the page: the click does it
        (15.0, {"t": "click", "el": el("#tab2")}), (15.2, nav("same", "https://a.example/s?tab=2")),
        (16.0, {"t": "input", "el": {**field, "value": "lamps"}}), (16.1, nav("same", "https://a.example/s?q=lamps")),
        (16.3, {"t": "input", "el": {**field, "value": "lamps!"}}),
    ])
    assert steps == [("type", {"text": "lamp", "clear": True}), ("press", {"keys": "Enter"}), ("wait_load", {"state": "load"}), ("reload", {}),
                     ("click", {"expects_nav": True}), ("click", {"expects_nav": True}), ("type", {"text": "lamps!", "clear": True})]


def test_a_tab_a_press_opened_starts_with_no_go_to():
    steps, _ = steps_of([(0.0, {"t": "click", "el": el("#pop")}), (0.3, {"t": "tab_open", "tab": 1, "url": "about:blank"}),
                         (0.6, nav("goto", "https://auth.example/?state=xyz&nonce=abc", tab=1)), (1.5, nav("page", "https://auth.example/next", tab=1)),
                         (3.0, {"t": "click", "el": el("#allow"), "tab": 1})])
    assert [k for k, _ in steps] == ["click", "wait_tab", "click"]


def test_one_element_stays_one_step_when_its_ways_change_while_typed_in():
    # A second password field appears while the first is typed in: the description of the first changes, the element doesn't.
    pw = el("#pw", key="k9", tag="input", field=True, secret=True)
    moved = {**pw, "target": {"by": [{"css": "form > input:nth-of-type(1)"}], "name": "pw"}}
    steps, ops = steps_of([(0.0, {"t": "click", "el": pw}), (0.4, {"t": "input", "el": {**pw, "value": "hu"}}),
                           (0.8, {"t": "input", "el": {**moved, "value": "hunter2"}})])
    assert steps == [("type", {"text": "{{ password }}", "clear": True})]
    assert [o["var"]["name"] for o in ops if o["op"] == "var"] == ["password", "password"]


def test_a_one_time_code_is_typed_by_the_person_when_the_flow_runs():
    code = el("#otp", key="c1", tag="input", field=True, secret=True, otp=True)
    steps, ops = steps_of([(0.0, {"t": "click", "el": code}), (0.5, {"t": "input", "el": {**code, "value": "48"}}),
                           (0.9, {"t": "input", "el": {**code, "value": "482913"}}), (1.2, {"t": "key", "key": "Enter", "el": code}),
                           (3.0, {"t": "click", "el": el("#next")})])
    assert steps == [("pause", {"message": adaptive.CODE_NOTE}), ("press", {"keys": "Enter"}), ("click", {})]
    assert "482913" not in json.dumps(ops), "the code is never kept"


def test_bot_checks_cookie_banners_and_dropdowns_with_counts():
    steps, _ = steps_of([(0.0, {"t": "click", "el": el("#px-captcha button", bot=True)}),
                         (2.0, {"t": "click", "el": el("#onetrust-accept-btn-handler", consent=True)}),
                         (4.0, {"t": "change", "el": el("#size", tag="select", option="Blue (3 left)", value="blue")}),
                         (5.0, {"t": "change", "el": el("#country", tag="select", option="Spain", value="es")})])
    assert steps == [("consent", {}), ("select", {"by": "value", "option": "blue"}), ("select", {"by": "label", "option": "Spain"})]


# ---- in a browser ------------------------------------------------------------------------------------

def recorded(ops):
    """What the flow builder makes of a recording's stream."""
    steps, variables = [], {}
    for op in ops:
        if op["op"] == "add":
            steps.append(op["step"])
        elif op["op"] == "update":
            next(s for s in steps if s["id"] == op["id"])["p"] = op["p"]
        elif op["op"] == "remove":
            steps = [s for s in steps if s["id"] != op["id"]]
        elif op["op"] == "var":
            variables[op["var"]["name"]] = op["var"]
    return steps, variables


def record_with(b, kind, url, person, settle=0.8):
    """Starts recorder `kind` in the browser's last tab (on `url`, or on the page already open), lets the 'person'
    (steps done with real input) act, and returns the steps recorded."""
    ops = []

    async def start():
        page = b.ctx.pages[-1]
        if url:
            await page.goto(url)
        rec = kind(b.ctx, ops.append)
        await rec.start()
        return rec
    rec = b.loop.run_until_complete(start())
    result, _v, _e = b.run(person)
    ok(result)
    b.loop.run_until_complete(asyncio.sleep(settle))
    b.loop.run_until_complete(rec.stop())
    return recorded(ops)[0]


def brief(steps):
    return [(s["type"], s["p"]["url"] if s["type"] == "goto" else s["p"].get("target", {}).get("name") or "", bool(s["p"].get("expects_nav"))) for s in steps]


@needs_browser
def test_moves_record_as_what_the_person_did(b):
    nav_url = b.base + "/nav"
    steps = record_with(b, adaptive.Recorder, nav_url, [
        st("click", target="#link"), st("back"), st("forward"), st("reload"),
        st("goto", url=nav_url), st("click", target="#push"), st("click", target="#hback"),
        st("goto", url=b.base + "/hop"), st("goto", url=b.base + "/refresh"), st("wait", seconds="2.5"),
        st("cookies_delete"), st("goto", url=b.base + "/guard"), st("click", target="#enter"),
        st("goto", url=nav_url), st("click", target="#soon"), st("wait", seconds="6"),
        st("goto", url=nav_url), st("type", target="#live", text="lamp"),
        st("click", target="#pop"), st("wait_tab", switch=True), st("wait", seconds="1"), st("close_tab")])
    print(brief(steps))
    assert brief(steps) == [
        ("goto", nav_url, False), ("click", '"Terms by link" link', True), ("back", "", False), ("forward", "", False), ("reload", "", False),
        ("goto", nav_url, False), ("click", '"Next tab" button', True), ("click", '"Back by script" button', True),
        ("goto", b.base + "/hop", False), ("goto", b.base + "/refresh", False),
        ("goto", b.base + "/guard", False), ("click", '"Enter" button', False),
        ("goto", nav_url, False), ("click", '"Terms in 5 seconds" button', True),
        ("goto", nav_url, False), ("type", "Live search field", False),
        ("click", '"Terms in a new tab" link', False), ("wait_tab", "", False), ("close_tab", "", False)]
    assert not [s for s in steps if s["type"] == "wait_load"], "typing while the page rewrites its address is one Type step"
    flat = json.dumps(steps)
    assert "sid=" not in flat and "__cf_chl" not in flat and "live=" not in flat

    # Replayed in a browser with no cookies, the check makes up new tokens and the flow still gets past it.
    guard = steps[steps.index(next(s for s in steps if s["type"] == "goto" and s["p"]["url"].endswith("/guard"))):][:2]
    result, values, _ = b.run([st("cookies_delete")] + guard + [st("read_text", target="#entered", into="entered")])
    ok(result)
    assert values["entered"] == "in"


@needs_browser
def test_the_standard_recorder_keeps_what_was_made_up(b):
    # What the Adaptive Recorder is for: the same visit, recorded the old way, keeps the tokens.
    steps = record_with(b, record.Recorder, b.base + "/nav", [st("goto", url=b.base + "/hop"), st("cookies_delete"), st("goto", url=b.base + "/guard"),
                                                              st("wait", seconds="1")])
    flat = json.dumps(steps)
    assert "sid=" in flat and "__cf_chl" in flat


@needs_browser
def test_the_names_a_build_tool_made_up_are_told_from_words(b):
    page = b.ctx.pages[-1]
    names = ["feedback", "facade", "remember", "report", "results", "screen", "register", "card__title", "nav__items", "chakra-button",
             "css-1x2y3z", "sc-bdVaJa", "r-1awozwy", "Button_root__3xYz9", "a1b2c3d4e5", "ember1234", ":r1:", "jsx-2803942", "btn-9f8e7d6c"]
    made = b.loop.run_until_complete(page.evaluate("(names) => { " + record.MADE_JS + " return names.filter(made); }", names))
    assert made == ["css-1x2y3z", "sc-bdVaJa", "r-1awozwy", "Button_root__3xYz9", "a1b2c3d4e5", "ember1234", ":r1:", "jsx-2803942", "btn-9f8e7d6c"]


@needs_browser
def test_a_row_is_found_again_after_its_ids_classes_and_place_change(b):
    url = b.base + "/vary"
    person = [st("click", target={"by": [{"css": 'tr:has(td:text-is("Desk")) button'}]}), st("click", target={"by": [{"css": "body > button"}]}),
              st("type", target={"by": [{"css": "input[name=email]"}]}, text="ana@example.com")]
    # A Standard recording first, on the same page, so the Adaptive one starts where one was attached before.
    standard = record_with(b, record.Recorder, url, person[:1])
    steps = record_with(b, adaptive.Recorder, None, person)
    assert [s["type"] for s in steps] == ["goto", "click", "click", "type"], "one step per thing done, though a recording was here before"
    row, cart, email = (s["p"]["target"]["by"] for s in steps[1:])
    print(row, cart, email, sep="\n")
    assert row[0] == {"css": 'tr:has(:text-is("Desk")) button:text-is("Add to cart")'}
    assert any(":text-matches" in w.get("css", "") for w in cart), "the counter in Cart (n) may be any number"
    assert {"css": 'input[name="email"]'} in email and all("email-" not in w.get("css", "") or "^=" in w.get("css", "") for w in email)

    def replay(steps):
        result, values, _ = b.run([st(s["type"], **s["p"]) for s in steps[:2]] + [st("read_text", target="#picked", into="row")]
                                  + [st(s["type"], **s["p"]) for s in steps[2:3]] + [st("read_text", target="#picked", into="cart")])
        ok(result)
        return values
    values = replay(steps)
    assert values["row"] == "Desk" and values["cart"] == "cart"
    # The Standard recording of the same press finds the button by its place, and so presses another row's.
    result, values, _ = b.run([st(s["type"], **s["p"]) for s in standard[:2]] + [st("read_text", target="#picked", into="row")])
    ok(result)
    assert values["row"] != "Desk"


@needs_browser
def test_a_button_that_sends_a_code_and_ok_in_a_sites_own_dialog_are_presses(b):
    steps = record_with(b, adaptive.Recorder, b.base + "/rec", [st("click", target="#send"), st("click", target="#yes"), st("click", target="#fine")])
    print(brief(steps))
    assert [s["type"] for s in steps] == ["goto", "click", "click", "consent"]
    assert "Send verification code" in str(steps[1]["p"]["target"]) and "OK" in str(steps[2]["p"]["target"])


def test_a_password_shown_as_text_keeps_its_variable():
    pw = el("#pw", key="k1", tag="input", field=True, secret=True)
    steps, ops = steps_of([(0.0, {"t": "input", "el": {**pw, "value": "hunt"}}),
                           (1.0, {"t": "input", "el": {**pw, "secret": False, "target": {"by": [{"css": "input[type=text]"}], "name": "pw"}, "value": "hunter2"}})])
    assert steps == [("type", {"text": "{{ password }}", "clear": True})] and "hunter2" not in str(steps)


def test_in_firefox_a_page_that_doesnt_answer_holds_the_recording_up_a_few_seconds_at_most():
    # Every report waits for the move before it to be told apart. A page busy in a script of its own never answers
    # the look at its document: the move is then judged without it, in a few seconds, not after 20 tries of 2 s each.
    from test_sync import FakeFirefoxCtx, FakeSandboxFrame

    async def go():
        ctx = FakeFirefoxCtx(FakeSandboxFrame())
        page = ctx.pages[0]

        async def evaluate(_js, *_a):
            await asyncio.sleep(3600)
        page.evaluate = evaluate
        page.url = "https://a.test/"
        rec = adaptive.Recorder(ctx, lambda ev: None)
        rec.on = True
        rec.tabs[page] = adaptive.Tab(entries=[page.url], at=0)
        loop = asyncio.get_event_loop()
        began = loop.time()
        origin, kind = await rec.ff_look(page, "https://a.test/next")
        return loop.time() - began, origin, kind
    took, origin, kind = asyncio.run(go())
    assert (origin, kind) == (None, "")
    assert took < adaptive.FF_LOOK_S + 0.5, took
