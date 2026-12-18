"""The recorder: reports from the page become steps (pure), then the real thing in a hidden browser, where
Masq's own hands play the person (their input is real to the page, so the recorder hears it)."""
import asyncio

import pytest

import record
from record import Steps
from test_actions import QUICK, b, br, ok, st  # noqa: F401  (b is the shared browser fixture)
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


def test_a_page_that_moves_on_twice_after_a_key_gets_one_wait_and_no_go_to():
    """Enter sends a search, and the results page redirects once more. The second move was recorded as a Go to the
    address of that one visit, so a run that typed something else was taken to the recorded search's results."""
    q = el("#q", tag="input", field=True)
    steps, _ = record_of([(0.0, {"t": "nav", "url": "https://a.example/"}), (1.0, {"t": "input", "el": {**q, "value": "lamp"}}),
                          (2.0, {"t": "key", "key": "Enter", "el": q}), (2.3, {"t": "nav", "url": "https://a.example/search?q=lamp"}),
                          (2.9, {"t": "nav", "url": "https://a.example/results/8841?sid=77"}),
                          # a file that is sent as soon as it is chosen, a card dropped on a link: the page that follows is waited for
                          (9.0, {"t": "change", "el": el("#file", tag="input", type="file", files=["a.pdf"])}), (9.6, {"t": "nav", "url": "https://a.example/done?id=77"}),
                          (15.0, {"t": "drag", "el": el("#card"), "dx": 300, "dy": 4, "to": el("#bin")}), (15.5, {"t": "nav", "url": "https://a.example/bin"}),
                          (30.0, {"t": "nav", "url": "https://b.example/"})])           # an address the person typed, much later
    assert [k for k, _p in steps] == ["goto", "type", "press", "wait_load", "upload", "wait_load", "drag", "wait_load", "goto"], steps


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
    # ⌘← and ⌘→ on a Mac: Back and Forward. In a text field (no page loads) they stay keys.
    steps, _ = record_of([(0.0, {"t": "nav", "url": "https://a.example/b"}), (5.0, {"t": "key", "key": "Meta+ArrowLeft", "el": body}),
                          (5.2, {"t": "nav", "url": "https://a.example/a"}), (9.0, {"t": "key", "key": "Meta+ArrowRight", "el": body}),
                          (9.2, {"t": "nav", "url": "https://a.example/b"}), (15.0, {"t": "key", "key": "Meta+ArrowLeft", "el": el("#q", tag="input", field=True)})])
    assert steps == [("goto", {"url": "https://a.example/b"}), ("back", {}), ("forward", {}), ("press", {"keys": "Meta+ArrowLeft"})]


def test_a_shortcut_just_after_another_key_and_a_hover_before_the_page_loads_are_read_right():
    body = el("body")
    # Enter, then at once ⌘R: the reload is a step of its own, not a key pressed with Enter (a run's ⌘R does nothing).
    steps, _ = record_of([(0.0, {"t": "nav", "url": "https://a.example/"}), (5.0, {"t": "key", "key": "Enter", "el": body}),
                          (5.4, {"t": "key", "key": "Meta+R", "el": body}), (5.7, {"t": "nav", "url": "https://a.example/"})])
    assert steps == [("goto", {"url": "https://a.example/"}), ("press", {"keys": "Enter"}), ("reload", {})]
    # A link clicked, then pointed at something while the next page loads: the click loaded it, no Go to is added.
    steps, _ = record_of([(0.0, {"t": "nav", "url": "https://a.example/"}), (1.0, {"t": "click", "el": el("#go")}),
                          (1.2, {"t": "hover", "el": el("#menu")}), (1.6, {"t": "nav", "url": "https://a.example/list"})])
    assert [k for k, _p in steps] == ["goto", "click", "hover"] and steps[1][1].get("expects_nav") is True


def test_closing_a_tab_the_person_is_not_on_goes_there_first():
    steps, _ = record_of([(0.0, {"t": "tab_open", "tab": 1, "url": "https://b.example/"}), (5.0, {"t": "tab_close", "tab": 0, "closed": 0}),
                          (8.0, {"t": "click", "el": el("#more"), "tab": 0}), (9.0, {"t": "tab_close", "tab": 0, "closed": 0})])
    assert [(k, p.get("value")) for k, p in steps] == [("new_tab", None), ("switch_tab", "1"), ("close_tab", None), ("click", None), ("close_tab", None)]


def test_tabs_opened_and_closed_during_a_pause_are_opened_and_closed_by_the_flow_too():
    a = "https://a.example/"
    # Paused on the only tab, opened one, carried on there: the run opens it rather than switch to a tab it lacks.
    steps, _ = record_of([(0.0, {"t": "pause", "url": a, "tab": 0}), (1.0, {"t": "tab_open", "tab": 1, "url": "about:blank"}),
                          (5.0, {"t": "resume", "url": "https://b.example/{{x}}", "count": 1, "closed": [], "opened": ["https://b.example/{{x}}"], "tab": 1}),
                          (6.0, {"t": "click", "el": el("#go"), "tab": 1})])
    assert [(k, p.get("url")) for k, p in steps] == [("new_tab", 'https://b.example/{{ "{{" }}x}}'), ("click", None)], steps
    # Two tabs at the pause, the first one closed meanwhile, carried on in the one left: it is tab 1 in a run.
    steps, _ = record_of([(0.0, {"t": "tab_open", "tab": 1, "url": "about:blank"}), (1.0, {"t": "pause", "url": a, "tab": 1}),
                          (5.0, {"t": "resume", "url": a, "count": 2, "closed": [0], "opened": [], "tab": 0}),
                          (6.0, {"t": "click", "el": el("#go"), "tab": 0})])
    assert [(k, p.get("value")) for k, p in steps] == [("new_tab", None), ("switch_tab", "1"), ("close_tab", None), ("click", None)], steps
    # Nothing changed: no tab steps, and the page it was paused on needs no Go to.
    steps, _ = record_of([(0.0, {"t": "pause", "url": a, "tab": 0}), (5.0, {"t": "resume", "url": a, "count": 1, "closed": [], "opened": [], "tab": 0})])
    assert steps == []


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
        run, world = await __import__("actions").run_flow(b.ctx, b.profile, None, b.engine, {"flow": {"steps": []}}, lambda e: None, persona=QUICK)
        _page, hands, d = await world.tools()
        await page.locator("#covered-btn").scroll_into_view_if_needed()     # below the fold in a shorter window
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
        run, world = await __import__("actions").run_flow(b.ctx, b.profile, None, b.engine, {"flow": {"steps": []}}, lambda e: None, persona=QUICK)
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


def test_keys_of_other_keyboards_are_recorded_as_keys_a_run_can_press(b):
    """AltGr (held for "@" on a German keyboard, on Windows and Linux) was recorded as a key of its own; ⌘V on a
    Russian keyboard (its key is "м") as a Press of that letter, where the paste's text is the step; ⌥A on a Mac as
    "Alt+Å", which no run can press."""
    ops = []

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec")
        rec = record.Recorder(b.ctx, ops.append)
        await rec.start()
        cdp = await b.ctx.new_cdp_session(page)

        async def key(key, code, mods=0):
            for kind in ("rawKeyDown", "keyUp"):
                await cdp.send("Input.dispatchKeyEvent", {"type": kind, "key": key, "code": code, "modifiers": mods})
        try:
            await page.click("#city")
            await key("AltGraph", "AltRight")
            await key("NumLock", "NumLock")
            await key("м", "KeyV", 4)           # ⌘V in a field: what it pastes is the step, never the keys
            await page.click("h1")
            await key("å", "KeyA", 1)           # ⌥A
            await key("Л", "KeyK", 2 | 8)       # Ctrl+Shift+K on a Russian keyboard
            await key("é", "Digit2", 2)         # no letter's place: as it is
            await asyncio.sleep(0.5)
        finally:
            await rec.stop()
            await cdp.detach()
    b.loop.run_until_complete(go())
    gone = {op["id"] for op in ops if op["op"] == "remove"}
    steps = [op["step"] for op in ops if op["op"] == "add" and op["step"]["id"] not in gone]
    for op in ops:
        if op["op"] == "update":
            next(s for s in steps if s["id"] == op["id"])["p"] = op["p"]
    assert [s["type"] for s in steps] == ["goto", "click", "click", "press"], steps
    assert steps[-1]["p"]["keys"] == "Alt+A, Control+Shift+K, Control+É"


def test_a_tab_opened_during_a_pause_is_opened_by_the_flow(b):
    ops = []

    async def go():
        first = b.ctx.pages[-1]
        await first.goto(b.base + "/rec")
        rec = record.Recorder(b.ctx, ops.append)
        await rec.start()
        await rec.pause(True)
        other = await b.ctx.new_page()
        await other.goto(b.base + "/hold")
        await asyncio.sleep(0.4)
        await rec.pause(False)
        await rec.stop()
        await other.close()
    b.loop.run_until_complete(go())
    gone = {op["id"] for op in ops if op["op"] == "remove"}
    steps = [op["step"] for op in ops if op["op"] == "add" and op["step"]["id"] not in gone]
    assert [s["type"] for s in steps] == ["goto", "new_tab"], steps
    assert steps[1]["p"]["url"].endswith("/hold")


# ---- gaps found in review: entries a page takes, lines, the browser's own drag, frames from other sites, tabs ----

def test_a_field_the_page_empties_between_entries_gets_a_type_step_for_each():
    tag = el("#tag", tag="input", field=True)
    steps, _ = record_of([(0.0, {"t": "input", "el": {**tag, "value": "r"}}), (0.2, {"t": "input", "el": {**tag, "value": "red,"}}),
                          # the page took "red" on the comma and emptied the field: the next letter starts an entry
                          (0.5, {"t": "input", "el": {**tag, "value": "b"}, "fresh": True}), (0.7, {"t": "input", "el": {**tag, "value": "blue"}}),
                          (0.9, {"t": "input", "el": {**tag, "value": "blu"}, "fresh": False})])      # the person's own Backspace: still that entry
    assert steps == [("type", {"target": tag["target"], "text": "red,", "clear": True}), ("type", {"target": tag["target"], "text": "blu"})]


def test_a_tab_with_an_opener_is_the_pages_and_one_without_is_the_persons_however_soon():
    steps, _ = record_of([(0.0, {"t": "click", "el": el("#caps")}), (0.5, {"t": "tab_open", "tab": 1, "url": "chrome://newtab/", "opener": False}),
                          (1.0, {"t": "nav", "url": "https://typed.example/", "tab": 1}),
                          (2.0, {"t": "click", "el": el("#terms"), "tab": 1}), (2.3, {"t": "tab_open", "tab": 2, "url": "about:blank", "opener": True}),
                          (2.6, {"t": "nav", "url": "https://a.example/terms", "tab": 2}), (60.0, {"t": "tab_open", "tab": 3, "url": "about:blank", "opener": True})])
    assert [(k, p.get("url")) for k, p in steps] == [("click", None), ("new_tab", None), ("goto", "https://typed.example/"), ("click", None),
                                                     ("wait_tab", None), ("wait_tab", None)], steps


def recorded_then_replayed(b, path, person, reads, kind=None):
    """Records the person on `path`, then plays what was recorded back from a fresh load of it and reads `reads`."""
    steps, variables = recording(b, kind or record.Recorder, person, url=b.base + path)
    print([(s["type"], s["p"].get("target", {}).get("name"), {k: v for k, v in s["p"].items() if k != "target"}) for s in steps])
    result, values, _ = b.run([st("goto", url=b.base + path)] + [s for s in steps if s["type"] != "goto"] + reads)
    ok(result)
    return steps, values


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_entries_a_page_takes_on_a_comma_or_enter_are_each_typed_again(b, kind):
    import adaptive

    steps, values = recorded_then_replayed(b, "/recmore", [st("type", target="#tag", text="red,blue,green", exact=True), st("press", keys="Enter")],
                                           [st("read_text", target="#tags", into="tags")], adaptive.Recorder if kind == "adaptive" else None)
    typed = [s["p"] for s in steps if s["type"] == "type"]
    assert [(p["text"], bool(p.get("clear"))) for p in typed] == [("red,", True), ("blue,", False), ("green", False)], typed
    assert values["tags"] == "red|blue|green"


def test_lines_typed_in_a_text_box_that_isnt_a_field_are_typed_again_as_lines(b):
    steps, values = recorded_then_replayed(b, "/recmore", [st("type", target="#story", text="first line\nsecond line", exact=True)],
                                           [st("js", code="return document.getElementById('story').innerText", into="story")])
    assert [s["type"] for s in steps if s["type"] != "goto"] == ["type"], "Enter made a line, so it is part of the text, not a key"
    assert next(s for s in steps if s["type"] == "type")["p"]["text"] == "first line\nsecond line"
    assert values["story"].rstrip("\n") == "first line\nsecond line"


def test_enter_that_a_text_box_takes_for_itself_is_a_key(b):
    steps, values = recorded_then_replayed(b, "/recmore", [st("type", target="#chat", text="hi", exact=True), st("press", keys="Enter"),
                                                           st("type", target="#chat", text="yo", exact=True), st("press", keys="Enter")],
                                           [st("read_text", target="#sent", into="sent")])
    assert [(s["type"], s["p"].get("text") or s["p"].get("keys")) for s in steps if s["type"] != "goto"] == [("type", "hi"), ("press", "Enter"), ("type", "yo"), ("press", "Enter")], steps
    assert values["sent"] == "hi|yo"


def test_the_browsers_own_drag_and_drop_is_a_drag_step(b):
    steps, values = recorded_then_replayed(b, "/recmore", [st("drag", target="#card", to="element", dest="#lane")],
                                           [st("read_text", target="#moved", into="moved")])
    drags = [s for s in steps if s["type"] == "drag"]
    assert len(drags) == 1 and drags[0]["p"]["to"] == "element", steps
    assert drags[0]["p"]["target"]["by"][-1] == {"css": "#card"} and drags[0]["p"]["dest"]["by"][-1] == {"css": "#lane"}
    assert "moved" not in drags[0]["p"]["dest"]["name"], "the place dropped on as it was before the drop"
    assert values["moved"] == "moved real"


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_what_is_done_in_a_frame_from_another_site_is_recorded(b, kind):
    import adaptive

    frame = {"name": "xpay"}
    steps, values = recorded_then_replayed(b, "/xsite", [st("type", target={"by": [{"css": "#card"}], "frame": [frame]}, text="4242", exact=True),
                                                          st("click", target={"by": [{"css": "#pay-btn"}], "frame": [frame]})],
                                           [st("read_text", target={"by": [{"css": "#paid"}], "frame": [frame]}, into="paid")],
                                           adaptive.Recorder if kind == "adaptive" else None)
    inside = [s for s in steps if s["type"] in ("type", "click")]
    assert [s["type"] for s in inside] == ["type", "click"], steps
    assert all(s["p"]["target"]["frame"] == [frame] for s in inside) and inside[0]["p"]["text"] == "4242"
    assert values["paid"] == "paid real 4242"


def test_a_tab_the_person_opens_just_after_a_step_is_a_new_tab(b):
    ops = []

    async def go():
        await b.ctx.pages[-1].goto(b.base + "/shop")
        rec = record.Recorder(b.ctx, ops.append)
        await rec.start()
        return rec
    rec = b.loop.run_until_complete(go())
    ok(act(b, [st("click", target="#ask")])[0])

    async def tabs():
        mine = await b.ctx.new_page()                    # ⌘T: a tab with no opener, a moment after the click
        await asyncio.sleep(0.5)
        await mine.close()
        await asyncio.sleep(0.3)
    b.loop.run_until_complete(tabs())
    ok(act(b, [st("click", target="#terms"), st("wait_tab", switch=True), st("close_tab")])[0])     # one the page opens
    b.loop.run_until_complete(asyncio.sleep(0.6))
    b.loop.run_until_complete(rec.stop())
    gone = {op["id"] for op in ops if op["op"] == "remove"}
    kinds = [op["step"]["type"] for op in ops if op["op"] == "add" and op["step"]["id"] not in gone]
    assert kinds[kinds.index("click"):] == ["click", "new_tab", "close_tab", "click", "wait_tab", "close_tab"], kinds


def test_pick_a_place_over_a_frame_from_another_site(b):
    style = "document.getElementById('{}').getAttribute('style')"
    seen = "() => (window.seen || []).join(' ')"

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/xsite")
        await page.wait_for_load_state("load")
        box = await page.locator("#xpay").bounding_box()
        x, y = round(box["x"] + 60), round(box["y"] + 40)
        task = asyncio.ensure_future(record.pick_point(b.ctx, "keys", 20))
        await asyncio.sleep(0.8)
        await page.mouse.move(x - 10, y)
        await page.mouse.move(x, y)
        await page.keyboard.down("Meta")
        await page.keyboard.down("Shift")
        keyed = await asyncio.wait_for(task, 20)
        await page.keyboard.up("Shift")
        await page.keyboard.up("Meta")
        # A frame from the other site added once the pick has begun is passed through as well.
        task = asyncio.ensure_future(record.pick_point(b.ctx, "click", 20))
        await asyncio.sleep(0.8)
        await page.evaluate("""(src) => { const f = document.createElement('iframe'); f.id = 'late'; f.src = src;
            f.style.cssText = 'position:fixed;left:520px;top:300px;width:220px;height:120px'; document.body.appendChild(f); }""",
                            page.frames[1].url)
        await asyncio.sleep(1.0)
        await page.mouse.move(600, 340)
        await page.mouse.move(610, 350)
        await page.mouse.click(610, 350)
        clicked = await asyncio.wait_for(task, 20)
        await asyncio.sleep(1.8)                         # the swallowed click's delayed clean-up
        late = next(f for f in page.frames if f.name == "" and f != page.main_frame)
        during = await late.evaluate(seen)
        styles = [await page.evaluate(style.format("xpay")), await page.evaluate(style.format("late"))]
        await page.mouse.click(610, 350)                 # once picked, the frame gets presses again
        await asyncio.sleep(0.3)
        return keyed, (x, y), clicked, during, styles, await late.evaluate(seen)
    keyed, at, clicked, during, styles, after = b.loop.run_until_complete(go())
    assert keyed == {"x": at[0], "y": at[1]}, "the pointer over the frame is known"
    assert clicked == {"x": 610, "y": 350}
    assert "click" not in during, "the picking click never reached the frame"
    assert styles[0] is None and "pointer-events" not in styles[1] and "fixed" in styles[1], "each frame's own style is put back"
    assert "click:real" in after, "the frame gets presses again after the pick"


def test_scrolling_in_one_place_is_one_step_and_one_that_reaches_an_end_goes_to_that_end():
    panel = el("#panel", tag="div")
    steps, _ = record_of([(0.0, {"t": "scroll", "el": None, "dy": 700, "edge": ""}), (1.0, {"t": "scroll", "el": None, "dy": -200, "edge": ""}),
                          (2.0, {"t": "scroll", "el": panel, "dy": 300, "edge": ""}), (3.0, {"t": "scroll", "el": panel, "dy": 900, "edge": "bottom"}),
                          (4.0, {"t": "click", "el": el("#deep")}), (5.0, {"t": "scroll", "el": None, "dy": 2000, "edge": "bottom"}),
                          (6.0, {"t": "scroll", "el": None, "dy": -2600, "edge": "top"})])
    assert steps == [("scroll", {"mode": "by", "amount": 500}), ("scroll", {"mode": "bottom", "within": panel["target"]}),
                     ("click", {"target": el("#deep")["target"]}), ("scroll", {"mode": "top"})], steps
    back, _ = record_of([(0.0, {"t": "scroll", "el": None, "dy": 400, "edge": ""}), (1.0, {"t": "scroll", "el": None, "dy": -400, "edge": "top"})])
    assert back == [], "down and back up again is no step"


def test_a_hover_that_showed_what_was_pressed_is_a_step_once():
    menu = el("#menu button")
    steps, _ = record_of([(0.0, {"t": "hover", "el": menu}), (0.1, {"t": "click", "el": el("#orders")}),
                          (1.0, {"t": "hover", "el": menu}), (1.1, {"t": "click", "el": el("#logout")})])
    assert [s[0] for s in steps] == ["hover", "click", "hover", "click"]
    twice, _ = record_of([(0.0, {"t": "hover", "el": menu}), (0.1, {"t": "hover", "el": menu}), (0.2, {"t": "click", "el": el("#orders")})])
    assert [s[0] for s in twice] == ["hover", "click"]


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_hovers_that_open_a_menu_are_recorded_before_the_press_and_others_are_not(b, kind):
    import adaptive

    steps, values = recorded_then_replayed(b, "/rechover", [
        st("click", target="#foot"),                                           # nothing hovered shows it: no hover step
        st("hover", target="#menu button", dwell="0.5"), st("click", target="#logout"),
        st("hover", target="#more", dwell="0.8"), st("click", target="#gift")],
        [st("read_text", target="#picked", into="picked")], adaptive.Recorder if kind == "adaptive" else None)
    acts = [(s["type"], s["p"].get("target", {}).get("by", [{}])[-1].get("css")) for s in steps if s["type"] in ("hover", "click")]
    assert [a[0] for a in acts] == ["click", "hover", "click", "hover", "click"], acts
    hovered = [s["p"]["target"]["name"] for s in steps if s["type"] == "hover"]
    assert hovered == ['"Account" button', '"More" button'], hovered
    assert values["picked"].split() == ["foot", "logout", "gift"]


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_scrolling_the_page_and_a_panel_is_recorded_and_played_back(b, kind):
    import adaptive

    steps, values = recorded_then_replayed(b, "/rechover", [
        st("scroll", mode="by", amount=900), st("scroll", mode="bottom", within="#panel"), st("click", target="#deep"),
        st("scroll", mode="bottom"), st("click", target="#foot")],
        [st("read_text", target="#picked", into="picked"), st("js", code="return Math.round(document.getElementById('panel').scrollTop)", into="panel")],
        adaptive.Recorder if kind == "adaptive" else None)
    scrolls = [s["p"] for s in steps if s["type"] == "scroll"]
    within = [p for p in scrolls if p.get("within")]
    assert within and within[0]["mode"] == "bottom" and within[0]["within"]["by"][-1] == {"css": "#panel"}, scrolls
    assert all(not p.get("within") for p in scrolls if p is not within[0]), scrolls
    assert scrolls[-1] == {"mode": "bottom"}, "the page scrolled to its end before Foot was pressed"
    assert [s["type"] for s in steps if s["type"] in ("click", "hover")] == ["click", "click"], "a scroll is no hover"
    assert values["picked"].split() == ["deep", "foot"]
    assert int(values["panel"]) > 1200, "the panel was scrolled to its end in the run too"



@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_cards_and_files_moved_by_the_browsers_own_drag_are_drag_steps_that_play_back(b, kind):
    # A board (a card onto an empty lane, a card onto another card) and a list put in another order: draggable="true".
    import adaptive

    steps, values = recorded_then_replayed(b, "/dnd", [
        st("drag", target={"by": [{"text": "Write report", "exact": True}]}, to="element", dest="#done"),
        st("drag", target={"by": [{"text": "Fix bug"}]}, to="element", dest={"by": [{"text": "Call Ana"}]}),
        st("drag", target={"by": [{"text": "a.txt"}]}, to="element", dest={"by": [{"text": "c.txt"}]})],
        [st("read_text", target="#state", into="state"), st("read_text", target="#order", into="order"), st("read_text", target="#log", into="log")],
        adaptive.Recorder if kind == "adaptive" else None)
    drags = [s["p"] for s in steps if s["type"] == "drag"]
    assert [s["type"] for s in steps if s["type"] != "goto"] == ["drag", "drag", "drag"], steps
    assert all(p["to"] == "element" for p in drags), drags
    assert [p["target"]["name"] for p in drags] == ['"Write report"', '"Fix bug"', '"a.txt"'], drags
    assert drags[0]["dest"]["by"][-1] == {"css": "#done"} and drags[1]["dest"]["name"] == '"Call Ana"' and drags[2]["dest"]["name"] == '"c.txt"'
    assert values["state"] == "todo=Fix bug|Call Ana doing= done=Write report" and values["order"] == "b.txt c.txt a.txt d.txt"
    assert values["log"].split().count("drop:real") == 3, values["log"]


# ---- long presses: Click and hold steps ----

def test_a_long_press_is_a_hold_a_short_one_a_click_and_one_that_moves_a_drag():
    pad, box, mail = el("#pad", tag="div"), el("#remember", tag="input", type="checkbox", role="checkbox", checked=True), el("#email", tag="input", field=True)
    steps, _ = record_of([(0.0, {"t": "click", "el": el("#tap")}),
                          (2.0, {"t": "hold", "el": pad, "ms": 1234, "n": 1, "button": "left"}),
                          (4.0, {"t": "hold", "el": pad, "ms": 811, "n": 1, "button": "right"}),
                          (5.0, {"t": "right", "el": pad}),
                          (6.0, {"t": "drag", "el": pad, "dx": 140, "dy": 3, "to": None}),
                          (8.0, {"t": "click", "el": pad}), (8.9, {"t": "hold", "el": pad, "ms": 960, "n": 2, "button": "left"}),
                          (10.0, {"t": "hold", "el": pad, "ms": 700, "n": 2, "button": "right"})])
    assert steps == [("click", {"target": el("#tap")["target"]}),
                     ("hold", {"target": pad["target"], "until": "time", "seconds": "1.2"}),
                     ("hold", {"target": pad["target"], "button": "right", "until": "time", "seconds": "0.8"}),
                     ("rclick", {"target": pad["target"]}),
                     ("drag", {"target": pad["target"], "to": "offset", "dx": 140, "dy": 3}),
                     ("dblhold", {"target": pad["target"], "until": "time", "seconds": "1"}),
                     ("hold", {"target": pad["target"], "button": "right", "until": "time", "seconds": "0.7"})], steps
    # What a slow press on a form's control did is its own step: ticking the box, typing in the field. A dropdown
    # opens on the press, so the choice is the step there too. A hold that loads a page is waited for after.
    folded, _ = record_of([(0.0, {"t": "hold", "el": box, "ms": 900, "n": 1, "button": "left"}), (0.01, {"t": "change", "el": box}),
                           (2.0, {"t": "hold", "el": mail, "ms": 700, "n": 1, "button": "left"}), (3.0, {"t": "input", "el": {**mail, "value": "a@b.c"}}),
                           (5.0, {"t": "hold", "el": el("#country", tag="select"), "ms": 800, "n": 1}),
                           (6.0, {"t": "change", "el": el("#country", tag="select", option="Spain")}),
                           (8.0, {"t": "hold", "el": el("#go"), "ms": 650, "n": 1}), (8.5, {"t": "nav", "url": "https://shop.example/next"})])
    assert [k for k, _p in folded] == ["check", "type", "select", "hold", "wait_load"], folded


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_a_long_press_is_recorded_as_a_hold_and_plays_back(b, kind):
    # Both buttons held, a quick right click (the page keeps its menu for itself), a double click whose second press
    # is held, a click and a slow click: each the step that does the same, and none of the long presses also a click.
    # The slow click comes a while after the click, or the page would take the two for a double click (Firefox does).
    import adaptive

    steps, values = recorded_then_replayed(b, "/longpress", [
        st("hold", target="#zone", seconds="1"), st("rclick", target="#zone"), st("hold", target="#zone", button="right", seconds="0.9"),
        st("dblhold", target="#zone", seconds="0.8"), st("click", target="#tap"), st("wait", seconds="1"), st("hold", target="#tap", seconds="0.25")],
        [st("read_text", target="#log", into="log"), st("read_text", target="#fired", into="fired")], adaptive.Recorder if kind == "adaptive" else None)
    acts = [s for s in steps if s["type"] != "goto"]
    assert [s["type"] for s in acts] == ["hold", "rclick", "hold", "dblhold", "click", "click"], steps
    assert [s["p"]["target"]["by"][-1] for s in acts] == [{"css": "#zone"}] * 4 + [{"css": "#tap"}] * 2
    assert [s["p"].get("button") for s in acts[:4]] == [None, None, "right", None] and all(s["p"]["until"] == "time" for s in (acts[0], acts[2], acts[3]))
    assert 0.9 <= float(acts[0]["p"]["seconds"]) <= 1.6 and 0.8 <= float(acts[2]["p"]["seconds"]) <= 1.5 and 0.7 <= float(acts[3]["p"]["seconds"]) <= 1.4, acts
    # Played back: the page's long-press handler fires for each hold, with the button held, and the right ones get
    # their menu as a person's do.
    assert values["fired"] == "long0 long2 long0", values
    ups = [(int(w.split(":")[1][2:]), int(w.split(":")[2])) for w in values["log"].split() if w.startswith("zone:up")]
    assert [u[0] for u in ups] == [0, 2, 2, 0, 0], values["log"]
    assert ups[0][1] >= 850 and ups[1][1] < 500 and ups[2][1] >= 750 and ups[3][1] < 500 and ups[4][1] >= 650, values["log"]
    assert values["log"].split().count("zone:menu") == 2 and "zone:dbl" in values["log"], values["log"]


# ---- Firefox's readers, with a fake frame (test_sync.FakeSandboxFrame) ----

def test_a_firefox_recording_puts_its_script_in_each_new_page_at_once_and_none_after_stop():
    from test_sync import FakeFirefoxCtx, FakeSandboxFrame, reinstalled

    async def go():
        frame = FakeSandboxFrame(poll_delay=0.05, stop_delay=0.1)
        ctx = FakeFirefoxCtx(frame)
        ctx.pages[0].url = "about:blank"
        rec = record.Recorder(ctx, lambda ev: None)
        assert rec.firefox
        await rec.start()
        assert await reinstalled(frame, 0.3)
        for n in range(25):                    # addresses typed in a row: each page has the script at once
            frame.navigate()
            assert await reinstalled(frame, 0.3), f"page {n + 1} got no script in time"
        # A page going just as the recording stops: no script is put in after the stop took it out.
        frame.navigate()
        await asyncio.sleep(0.04)
        await rec.stop()
        await asyncio.sleep(0.2)
        assert "install" not in frame.log[frame.log.index("stop"):], frame.log
        assert not rec.tasks and not rec.polling
    asyncio.run(go())


def test_a_report_that_fails_never_ends_the_reading_of_a_firefox_frame():
    from test_sync import FakeSandboxFrame, reinstalled

    async def go():
        frame = FakeSandboxFrame()
        got, alive = [], [True]

        async def take(batch):
            got.extend(batch)
            if batch == ["bad"]:
                raise KeyError("x")
        reader = asyncio.ensure_future(record.read_frame(frame, "(() => { const p = 1; })()", lambda: frame.evaluate("install"),
                                                         lambda: alive[0], take))
        assert await reinstalled(frame, 0.3)
        for payload in (["bad"], ["good"]):
            await asyncio.sleep(0.05)              # the reader is waiting for reports
            frame.waiting.set_result(payload)
        alive[0] = False
        frame.navigate()
        await asyncio.wait_for(reader, 1)
        return got
    assert asyncio.run(go()) == ["bad", "good"]


def test_pick_an_element_and_its_picture_in_a_frame_from_another_site(b):
    # A frame from another site runs in a process of its own, which the tab's session doesn't reach: without a session
    # of its own the press went to the frame (paying, here) and the pick ran out with nothing.
    import picture

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/xsite")
        await page.wait_for_load_state("load")
        frame = next(f for f in page.frames if f.name == "xpay")
        inside = await frame.locator("#pay-btn").evaluate("(e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }")
        edge = await page.locator("#xpay").evaluate("(f) => { const r = f.getBoundingClientRect(), s = getComputedStyle(f);"
                                                    " return [r.left + parseFloat(s.borderLeftWidth), r.top + parseFloat(s.borderTopWidth)]; }")
        x, y = edge[0] + inside[0] + 10, edge[1] + inside[1] + 8
        task = asyncio.ensure_future(record.pick_any(b.ctx, 10))
        await asyncio.sleep(0.8)
        await page.mouse.move(x - 2, y - 2)
        await page.mouse.click(x, y)
        target = await asyncio.wait_for(task, 10)
        await asyncio.sleep(0.3)
        paid = await frame.locator("#paid").inner_text()
        task = asyncio.ensure_future(record.pick_any(b.ctx, 10, image=True))
        await asyncio.sleep(0.8)
        await page.mouse.click(x, y)
        spec = await asyncio.wait_for(task, 10)
        await page.mouse.move(5, 5)
        await asyncio.sleep(0.3)
        shot, width, height = await page.screenshot(), *(await page.evaluate("[innerWidth, innerHeight]"))
        return target, paid, spec, (edge[0] + inside[0], edge[1] + inside[1], inside[2], inside[3]), picture.look(shot, width, height, spec)
    target, paid, spec, btn, hits = b.loop.run_until_complete(go())
    assert target["by"][0] == {"role": "button", "name": "Pay now", "exact": True} and target["frame"] == [{"name": "xpay"}], target
    assert paid == "", "the picking click never reached the frame"
    assert 0 <= spec["w"] - btn[2] <= 2 and 0 <= spec["h"] - btn[3] <= 2, (spec, btn)
    assert any(abs(h["x"] - btn[0]) <= 1 and abs(h["y"] - btn[1]) <= 1 for h in hits), (hits, btn)
