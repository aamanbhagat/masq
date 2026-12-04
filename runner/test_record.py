"""The recorder: reports from the page become steps (pure), then the real thing in a hidden browser, where
Masq's own hands play the person (their input is real to the page, so the recorder hears it)."""
import asyncio

import pytest

import record
from record import Steps
from test_actions import ENGINE, QUICK, b, br, ok, st  # noqa: F401  (b is the shared browser fixture)
from test_actions import pytestmark  # noqa: F401


def el(css, **kw):
    return {"target": {"by": [{"css": css}], "name": css}, "tag": kw.pop("tag", "button"), "type": "", "field": False, "secret": False, "role": "", "checked": False,
            "value": "", "option": "", "files": [], **kw}


def record_of(events):
    ops = []
    s = Steps(ops.append)
    for at, ev in events:
        s.feed(ev, at, s.tab if ev["t"] in ("tab_open", "tab_close") else ev.pop("tab", s.tab if ev["t"] == "nav" else 0))
    return [(x["type"], x["p"]) for x in s.steps], ops


def test_typing_becomes_one_step_and_the_click_into_the_field_is_folded_in():
    field = el("#email", tag="input", field=True)
    steps, ops = record_of([(0.0, {"t": "click", "el": field}), (0.4, {"t": "input", "el": {**field, "value": "a"}}), (0.6, {"t": "input", "el": {**field, "value": "an"}}),
                            (0.9, {"t": "input", "el": {**field, "value": "ana@example.com"}}), (1.5, {"t": "key", "key": "Tab", "el": field})])
    assert steps == [("type", {"target": field["target"], "text": "ana@example.com", "clear": True}), ("press", {"keys": "Tab"})]
    assert [o["op"] for o in ops] == ["add", "remove", "add", "update", "update", "add"], "the open flow is edited as it happens"


def test_trying_an_element_says_what_a_run_would_find_and_touches_nothing(b):
    async def go():
        page = await b.ctx.new_page()
        await page.goto(b.base + "/shop")
        try:
            one = await record.find(b.ctx, {"by": [{"css": "#deep"}]}, show=0.2)
            many = await record.find(b.ctx, {"by": [{"css": ".add"}]}, show=0.2)
            second = await record.find(b.ctx, {"by": [{"css": "#nope"}, {"role": "button", "name": "Load more"}]}, show=0.2)
            gone = await record.find(b.ctx, {"by": [{"css": "#nope"}]}, show=0.2)
            unseen = await record.find(b.ctx, {"by": [{"css": "#how"}]}, show=0.2)
            later = await record.find(b.ctx, {"by": [{"css": "{{ item }}"}]}, show=0.2)
            await asyncio.sleep(0.4)
            return one, many, second, gone, unseen, later, await page.locator("#seen").inner_text(), await page.locator("#basket").inner_text()
        finally:
            await page.close()
    one, many, second, gone, unseen, later, seen, basket = b.loop.run_until_complete(go())
    assert one["found"] and one["matches"] == 1 and one["way"] == 1 and not one["hidden"] and one["title"] == "Shop - Test Shop" and one["url"].endswith("/shop")
    assert many["found"] and many["matches"] == 3, "every match is counted; a run uses the first"
    assert second["found"] and second["way"] == 2 and second["ways"] == 2, "it says which way of finding it worked"
    assert gone == {"found": False, "title": "Shop - Test Shop", "url": one["url"], "ways": 1}
    assert unseen["found"] and unseen["hidden"], "there, but not showing"
    assert later == {"found": False, "reason": "variable"}, "a variable has no value until the flow runs"
    assert seen.strip() == "" and basket == "0", "the page got no click, key or other event from being looked at"


def test_two_recordings_never_give_two_steps_the_same_id():
    # One flow can be recorded into many times. Steps that share an id are one step to the editor: choosing or
    # deleting either one chooses or deletes both.
    def recording():
        s = Steps(lambda op: None)
        s.add("goto", url="https://example.com/about/")
        s.add("scroll", to="bottom")
        return [step["id"] for step in s.steps]
    ids = [i for _ in range(50) for i in recording()]
    assert len(set(ids)) == len(ids)


def test_a_password_becomes_a_secret_variable_and_never_a_step_value():
    pw = el("#pw", tag="input", field=True, secret=True)
    steps, ops = record_of([(0.0, {"t": "input", "el": {**pw, "value": "hunt"}}), (0.3, {"t": "input", "el": {**pw, "value": "hunter2"}}),
                            (1.0, {"t": "input", "el": {**el("#pw2", tag="input", field=True, secret=True), "value": "other"}})])
    assert steps[0] == ("type", {"target": pw["target"], "text": "{{ password }}", "clear": True}) and steps[1][1]["text"] == "{{ password2 }}"
    assert "hunter2" not in str(steps)
    assert [o["var"] for o in ops if o["op"] == "var"][1] == {"name": "password", "type": "secret", "default": "hunter2"}


def test_clicks_that_load_a_page_tabs_and_typed_addresses():
    steps, _ = record_of([(0.0, {"t": "nav", "url": "https://shop.example/"}), (1.0, {"t": "click", "el": el("#go")}), (1.6, {"t": "nav", "url": "https://shop.example/list"}),
                          (9.0, {"t": "nav", "url": "https://other.example/"}), (10.0, {"t": "click", "el": el("#terms")}), (10.4, {"t": "tab_open", "tab": 1, "url": "about:blank"}),
                          (12.0, {"t": "click", "el": el("#accept"), "tab": 1}), (13.0, {"t": "tab_close", "tab": 0}), (14.0, {"t": "click", "el": el("#more"), "tab": 0}),
                          (20.0, {"t": "tab_open", "tab": 1, "url": "https://new.example/"}), (21.0, {"t": "key", "key": "Enter", "el": el("#q", field=True), "tab": 1}),
                          (21.5, {"t": "nav", "url": "https://new.example/results", "tab": 1})])
    assert [(k, {x: v for x, v in p.items() if x != "target"}) for k, p in steps] == [
        ("goto", {"url": "https://shop.example/"}), ("click", {"expects_nav": True}), ("goto", {"url": "https://other.example/"}),
        ("click", {}), ("wait_tab", {"switch": True}), ("click", {}), ("close_tab", {}), ("click", {}),
        ("new_tab", {"url": "https://new.example/"}), ("press", {"keys": "Enter"}), ("wait_load", {"state": "load"})]


def test_dropdowns_checkboxes_uploads_double_clicks_and_drags():
    box, lab = el("#remember", tag="input", type="checkbox", role="checkbox", checked=True), el("label[for=remember]", tag="label")
    steps, _ = record_of([(0.0, {"t": "click", "el": el("#country", tag="select")}), (1.0, {"t": "change", "el": el("#country", tag="select", option="Portugal")}),
                          (2.0, {"t": "click", "el": lab}), (2.01, {"t": "change", "el": box}),
                          (3.0, {"t": "click", "el": el("#pick")}), (4.0, {"t": "change", "el": el("#file", tag="input", type="file", files=["a.pdf"])}),
                          (5.0, {"t": "click", "el": el("#tile")}), (5.2, {"t": "dbl", "el": el("#tile")}),
                          (6.0, {"t": "drag", "el": el("#card"), "dx": 300, "dy": 4, "to": el("#bin")}), (7.0, {"t": "drag", "el": el("#handle"), "dx": 120, "dy": 0, "to": None}),
                          (8.0, {"t": "right", "el": el("#row")}), (9.0, {"t": "key", "key": "Meta+A", "el": el("body")}), (9.4, {"t": "key", "key": "Backspace", "el": el("body")})])
    kinds = [(k, {x: v for x, v in p.items() if x not in ("target", "dest")}) for k, p in steps]
    assert kinds == [("select", {"by": "label", "option": "Portugal"}), ("check", {"state": "on"}), ("upload", {"files": ["a.pdf"]}), ("dblclick", {}),
                     ("drag", {"to": "element"}), ("drag", {"to": "offset", "dx": 120}), ("rclick", {}), ("press", {"keys": "Meta+A, Backspace"})]
    assert steps[4][1]["dest"] == el("#bin")["target"]


def test_a_click_made_before_a_double_click_or_a_ticked_box_stays():
    box = el("#remember", tag="input", type="checkbox", role="checkbox", checked=True)
    steps, _ = record_of([(0.0, {"t": "click", "el": el("#save")}), (0.3, {"t": "click", "el": box}), (0.31, {"t": "change", "el": box}),
                          (3.0, {"t": "click", "el": el("#tile")}), (6.0, {"t": "click", "el": el("#tile")}), (6.2, {"t": "dbl", "el": el("#tile")})])
    assert [(k, p["target"]["name"]) for k, p in steps] == [("click", "#save"), ("check", "#remember"), ("click", "#tile"), ("dblclick", "#tile")]


def test_a_password_stays_secret_when_its_field_is_shown_as_text():
    pw = el("#pw", tag="input", field=True, secret=True)
    shown = {**pw, "secret": False}            # after "show password": a text field like any other
    steps, ops = record_of([(0.0, {"t": "input", "el": {**pw, "value": "hunt"}}), (1.0, {"t": "click", "el": el("#eye")}),
                            (2.0, {"t": "input", "el": {**shown, "value": "hunter2"}})])
    assert [k for k, _ in steps] == ["type", "click", "type"] and steps[2][1]["text"] == "{{ password }}"
    assert "hunter2" not in str(steps) and [o["var"]["default"] for o in ops if o["op"] == "var"] == ["hunt", "hunter2"]


def test_a_tab_a_press_opened_gets_no_go_to_and_leaving_a_field_is_no_step():
    field = el("#q", tag="input", field=True)
    steps, _ = record_of([(0.0, {"t": "click", "el": el("#terms")}), (0.4, {"t": "tab_open", "tab": 1, "url": "about:blank"}),
                          (0.7, {"t": "nav", "url": "https://shop.example/terms?state=x1", "tab": 1}),      # the popup's own first address
                          (9.0, {"t": "nav", "url": "https://shop.example/help", "tab": 1}),                 # typed there later
                          (20.0, {"t": "input", "el": {**field, "value": "lamp"}, "tab": 1}), (30.0, {"t": "change", "el": field, "tab": 1}),
                          (30.5, {"t": "tab_open", "tab": 2, "url": "https://new.example/"}),                # ⌘T just after leaving the field
                          (40.0, {"t": "change", "el": field, "tab": 2}), (40.5, {"t": "nav", "url": "https://new.example/typed", "tab": 2})])
    assert [(k, p.get("url")) for k, p in steps] == [("click", None), ("wait_tab", None), ("goto", "https://shop.example/help"), ("type", None),
                                                     ("new_tab", "https://new.example/"), ("goto", "https://new.example/typed")]


def test_the_browsers_own_shortcuts_become_the_steps_that_do_the_same():
    body = el("body")
    steps, _ = record_of([(0.0, {"t": "nav", "url": "https://a.example/"}), (5.0, {"t": "key", "key": "Meta+R", "el": body}), (5.3, {"t": "nav", "url": "https://a.example/"}),
                          (9.0, {"t": "key", "key": "Alt+ArrowLeft", "el": body}), (9.2, {"t": "nav", "url": "https://a.example/before"}),
                          (15.0, {"t": "key", "key": "Meta+L", "el": body}), (22.0, {"t": "nav", "url": "https://b.example/"}),
                          (30.0, {"t": "key", "key": "Control+Shift+K", "el": body}), (30.2, {"t": "nav", "url": "https://b.example/k"})])
    assert steps == [("goto", {"url": "https://a.example/"}), ("reload", {}), ("back", {}), ("goto", {"url": "https://b.example/"}),
                     ("press", {"keys": "Control+Shift+K"}), ("wait_load", {"state": "load"})]


def test_closing_a_tab_the_person_is_not_on_goes_there_first():
    steps, _ = record_of([(0.0, {"t": "tab_open", "tab": 1, "url": "https://b.example/"}), (5.0, {"t": "tab_close", "tab": 0, "closed": 0}),
                          (8.0, {"t": "click", "el": el("#more"), "tab": 0}), (9.0, {"t": "tab_close", "tab": 0, "closed": 0})])
    assert [(k, p.get("value")) for k, p in steps] == [("new_tab", None), ("switch_tab", "1"), ("close_tab", None), ("click", None), ("close_tab", None)]


def test_text_from_a_page_is_never_read_as_an_expression():
    import flow

    field = el("#note", tag="input", field=True)
    field["target"]["name"] = "{{ title }} field"
    steps, ops = record_of([(0.0, {"t": "input", "el": {**field, "value": "Hello {{ name }}, pay {{"}}),
                            (2.0, {"t": "input", "el": {**el("#pw", tag="input", field=True, secret=True), "value": "a{{b"}})])
    typed = steps[0][1]

    def no_variables(name):
        raise AssertionError(f"read as a variable: {name}")
    assert flow.render(typed["text"], no_variables) == "Hello {{ name }}, pay {{"
    assert flow.render(typed["target"], no_variables)["name"] == "{{ title }} field"
    assert [o["var"]["default"] for o in ops if o["op"] == "var"] == ["a{{b"], "a variable's value is no template"


def test_a_field_that_rewrites_the_address_as_it_is_typed_in_is_one_type_step():
    q = el("#q", tag="input", field=True)
    steps, _ = record_of([(0.0, {"t": "input", "el": {**q, "value": "l"}}), (0.2, {"t": "nav", "url": "https://a.example/?q=l"}),
                          (0.5, {"t": "input", "el": {**q, "value": "la"}}), (0.7, {"t": "nav", "url": "https://a.example/?q=la"}),
                          (1.0, {"t": "input", "el": {**q, "value": "lamp"}}), (1.2, {"t": "nav", "url": "https://a.example/?q=lamp"})])
    assert [(k, p.get("text")) for k, p in steps] == [("type", "lamp"), ("wait_load", None)]


# ---- in a browser --------------------------------------------------------------------------------

def act(b, steps, **kw):
    """The 'person': steps done with real input in the test browser."""
    return b.run(steps, **kw)


def test_record_a_sign_in_then_replay_it(b):
    ops = []

    async def start():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/")
        rec = record.Recorder(b.ctx, ops.append)
        await rec.start()
        return rec
    rec = b.loop.run_until_complete(start())
    # The person signs in, adds a lamp, opens the terms in a new tab and closes it again.
    result, _v, _e = act(b, [st("type", target="#email", text="rec@example.com"), st("type", target="#pw", text="pw-12345", exact=True),
                             st("select", target="#country", option="Spain"), st("click", target={"by": [{"text": "Remember me"}]}), st("click", target="#go", expects_nav=True),
                             st("click", target="text=Add Lamp"), st("click", target="#terms"), st("wait_tab", switch=True), st("wait", seconds="0.5"), st("close_tab"),
                             st("click", target="text=Add Rug", _on_error={"mode": "continue"}), st("click", target="shop-badge button"),
                             st("type", target={"by": [{"placeholder": "Card number"}], "frame": [{"name": "pay"}]}, text="4111")])
    ok(result)
    b.loop.run_until_complete(asyncio.sleep(0.6))
    b.loop.run_until_complete(rec.stop())
    steps, variables = [], {}
    for op in ops:                                   # what the builder does with the stream
        if op["op"] == "add":
            steps.append(op["step"])
        elif op["op"] == "update":
            next(s for s in steps if s["id"] == op["id"])["p"] = op["p"]
        elif op["op"] == "remove":
            steps = [s for s in steps if s["id"] != op["id"]]
        elif op["op"] == "var":
            variables[op["var"]["name"]] = op["var"]
    kinds = [s["type"] for s in steps]
    print([(s["type"], s["p"].get("target", {}).get("name"), {k: v for k, v in s["p"].items() if k != "target"}) for s in steps])
    assert kinds[:6] == ["goto", "type", "type", "select", "check", "click"], kinds
    assert steps[1]["p"]["text"] == "rec@example.com" and steps[2]["p"]["text"] == "{{ password }}" and variables["password"]["default"] == "pw-12345"
    assert steps[3]["p"]["option"] == "Spain" and steps[4]["p"]["state"] == "on" and steps[5]["p"].get("expects_nav") is True
    assert steps[1]["p"]["target"]["by"][0] == {"role": "textbox", "name": "Email", "exact": True}, "found by what it is called first, CSS last"
    assert steps[1]["p"]["target"]["by"][-1] == {"css": "#email"}
    assert "wait_tab" in kinds and "close_tab" in kinds
    card = next(s for s in steps if s["type"] == "type" and s["p"]["text"] == "4111")
    assert card["p"]["target"]["frame"] == [{"name": "pay"}]
    badge = next(s for s in steps if s["type"] == "click" and "Badge" in str(s["p"]["target"]))
    assert badge["p"]["target"]["by"][-1]["css"].startswith("#badge "), "a path through the shadow tree"
    assert "pw-12345" not in str(steps)

    # Replay what was recorded, from a clean start, and see the same outcome.
    replay = [s for s in steps if s["type"] != "switch_tab"]
    result, values, _ = b.run([st("cookies_delete"), st("goto", url=b.base + "/"), st("js", code="localStorage.clear()")] + replay
                              + [st("read_text", target="#who", into="who"), st("read_text", target="#where", into="country"), st("read_text", target="#rem", into="rem"),
                                 st("read_text", target="#basket", into="basket"), st("read_text", target="#badge-out", into="badge"),
                                 st("read_value", target={"by": [{"css": "#card"}], "frame": [{"name": "pay"}]}, into="card")],
                              values={"password": variables["password"]["default"]}, flow={"vars": [variables["password"]]})
    ok(result)
    assert values["who"] == "rec@example.com" and values["country"] == "es" and values["rem"] == "yes" and values["basket"] == "1"
    assert values["badge"] == "badge real" and values["card"] == "4111"


def test_pick_an_element_without_the_page_noticing(b):
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/shop")
        task = asyncio.ensure_future(record.pick_any(b.ctx, 20))
        await asyncio.sleep(0.8)
        run, world = await __import__("actions").run_flow(b.ctx, b.profile, None, ENGINE, {"flow": {"steps": []}}, lambda e: None, persona=QUICK)
        _page, hands, d = await world.tools()
        box = await page.locator("#covered-btn").bounding_box()
        await world.pointer(hands, d)
        await hands.click(box)                       # the person clicks the element they mean
        target = await asyncio.wait_for(task, 20)
        world.stop()
        return target, await page.locator("#covered-out").inner_text()
    target, pressed = b.loop.run_until_complete(go())
    assert target["by"][0] == {"role": "button", "name": "Covered for a moment", "exact": True} and target["by"][-1] == {"css": "#covered-btn"}
    assert target["name"] == '"Covered for a moment" button'
    assert pressed == "", "the picking click never reached the page"


def test_take_a_picture_of_an_element_by_clicking_it(b):
    import picture

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/pics")
        task = asyncio.ensure_future(record.pick_any(b.ctx, 20, image=True))
        await asyncio.sleep(0.8)
        run, world = await __import__("actions").run_flow(b.ctx, b.profile, None, ENGINE, {"flow": {"steps": []}}, lambda e: None, persona=QUICK)
        _page, hands, d = await world.tools()
        await world.pointer(hands, d)
        await hands.click(await page.locator("#b4").bounding_box())
        spec = await asyncio.wait_for(task, 20)
        world.stop()
        shot, width, height = await page.screenshot(), *(await page.evaluate("[innerWidth, innerHeight]"))
        return spec, picture.look(shot, width, height, spec), await page.locator("#log").inner_text()
    spec, hits, log = b.loop.run_until_complete(go())
    assert set(spec) == {"png", "scale", "w", "h"} and (spec["w"], spec["h"]) == (110, 44)
    assert [(round(h["x"]), round(h["y"])) for h in hits] == [(360, 330)], "the picture is of the green badge and nothing else"
    assert "click" not in log, "the click that took it never reached the page"


def recording(b, kind, person, url=None):
    """Records the 'person' (steps done with real input) with recorder `kind` and returns the steps and variables."""
    ops = []

    async def start():
        if url:
            await b.ctx.pages[-1].goto(url)
        rec = kind(b.ctx, ops.append)
        await rec.start()
        return rec
    rec = b.loop.run_until_complete(start())
    ok(act(b, person)[0])
    b.loop.run_until_complete(asyncio.sleep(0.6))
    b.loop.run_until_complete(rec.stop())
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


def test_what_the_page_script_tells_about_names_passwords_keys_and_frames(b):
    steps, variables = recording(b, record.Recorder, [
        st("click", target="#caps"), st("click", target="#caps", modifiers=["Shift"]), st("press", keys="Control+Shift+K"),
        st("type", target="#secret", text="pw-1"), st("click", target="#eye"), st("type", target="#secret", text="pw-12345", clear=True),
        st("type", target="#city", text="lis"), st("press", keys="ArrowDown"), st("press", keys="ArrowDown"), st("press", keys="Enter"),
        st("click", target="#host button:nth-of-type(2)"), st("click", target={"by": [{"css": "#in"}], "frame": [{"css": "#inner"}]})], url=b.base + "/rec")
    print([(s["type"], s["p"].get("target", {}).get("name"), {k: v for k, v in s["p"].items() if k != "target"}) for s in steps])
    clicks = [s for s in steps if s["type"] == "click"]
    assert clicks[0]["p"]["target"]["by"][0] == {"role": "button", "name": "Save draft", "exact": True}, "the name as written, not as a style draws it"
    assert clicks[1]["p"]["modifiers"] == ["Shift"], "a click with Shift held is a step too"
    presses = [s["p"]["keys"] for s in steps if s["type"] == "press"]
    assert presses[0] == "Control+Shift+K" and "ArrowDown, ArrowDown, Enter" in presses, presses
    assert "pw-1" not in str(steps) and variables["password"]["default"] == "pw-12345", "still a secret after Show turned the field into text"
    two = next(s for s in clicks if "Two" in str(s["p"]["target"]))
    assert two["p"]["target"]["by"][-1]["css"].endswith("button:nth-of-type(2)"), "told from its look-alike at the top of the shadow tree"
    inside = next(s for s in clicks if "Inside" in str(s["p"]["target"]))
    assert inside["p"]["target"]["frame"] == [{"url": "about:srcdoc"}]

    # Played back from a clean page, each of those is found again.
    result, values, _ = b.run([st("goto", url=b.base + "/rec"), {**clicks[0], "id": "r1"}, {**two, "id": "r2"}, {**inside, "id": "r3"},
                               st("read_text", target="#count", into="count")])
    ok(result)
    assert values["count"] == "1"


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_recording_twice_on_one_page_reports_each_press_once(b, kind):
    import adaptive

    cls = adaptive.Recorder if kind == "adaptive" else record.Recorder
    recording(b, cls, [st("click", target="#caps")], url=b.base + "/rec")
    again, _ = recording(b, cls, [st("click", target="#caps"), st("press", keys="Enter")])      # the same document, not loaded again
    assert [s["type"] for s in again if s["type"] != "goto"] == ["click", "press"], again
    assert [s["p"]["keys"] for s in again if s["type"] == "press"] == ["Enter"]


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_a_paused_recording_keeps_nothing_done_meanwhile_and_carries_on_after(b, kind):
    import adaptive

    cls, ops = (adaptive.Recorder if kind == "adaptive" else record.Recorder), []

    async def start():
        await b.ctx.pages[-1].goto(b.base + "/rec")
        rec = cls(b.ctx, ops.append)
        await rec.start()
        return rec
    rec = b.loop.run_until_complete(start())
    ok(act(b, [st("click", target="#caps")])[0])
    b.loop.run_until_complete(asyncio.sleep(0.6))
    assert b.loop.run_until_complete(rec.pause(True)) == {"recording": True, "paused": True}
    ok(act(b, [st("press", keys="Enter"), st("goto", url=b.base + "/hold")])[0])
    b.loop.run_until_complete(asyncio.sleep(0.6))
    b.loop.run_until_complete(rec.pause(False))
    ok(act(b, [st("click", target="#plain")])[0])
    b.loop.run_until_complete(asyncio.sleep(0.6))
    b.loop.run_until_complete(rec.stop())
    steps = [op["step"] for op in ops if op["op"] == "add"]
    gone = {op["id"] for op in ops if op["op"] == "remove"}
    steps = [s for s in steps if s["id"] not in gone]
    assert [s["type"] for s in steps] == ["goto", "click", "goto", "click"], steps
    assert steps[2]["p"]["url"].endswith("/hold"), "carried on from the page in front, which the run goes to first"
    assert "Hold me" in str(steps[3]["p"]["target"])


def test_pick_a_place_by_clicking_or_by_keys(b):
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/hold")
        task = asyncio.ensure_future(record.pick_point(b.ctx, "click", 20))
        await asyncio.sleep(0.8)
        await page.mouse.move(460, 330)
        await page.mouse.click(470, 340)                 # the person clicks the place they mean
        clicked = await asyncio.wait_for(task, 20)
        await asyncio.sleep(0.3)
        log_after_click = await page.locator("#log").inner_text()
        task = asyncio.ensure_future(record.pick_point(b.ctx, "keys", 20))
        await asyncio.sleep(0.8)
        await page.mouse.move(420, 310)
        await page.mouse.move(450, 320)
        await page.keyboard.down("Meta")
        await page.keyboard.down("Shift")
        keyed = await asyncio.wait_for(task, 20)
        await page.keyboard.up("Shift")
        await page.keyboard.up("Meta")
        await page.mouse.click(430, 320)                 # once picked, presses reach the page again
        await asyncio.sleep(0.3)
        return clicked, log_after_click, keyed, await page.locator("#log").inner_text()
    clicked, log_after_click, keyed, log = b.loop.run_until_complete(go())
    assert clicked == {"x": 470, "y": 340} and keyed == {"x": 450, "y": 320}
    assert "pad" not in log_after_click, "the picking click never reached the page"
    assert "pad:down1" in log, "the listeners are gone after the pick"
