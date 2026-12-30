"""Flows end to end in a real browser (AliasMode Chromium, hidden) against the local test site.
Skipped when that engine isn't installed. Timing uses a deliberately quick hand so the suite stays short;
how human the input looks is test_hands.py's job."""
import asyncio
import dataclasses
import io
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

import pytest

import actions
import engines
import hands
import testsite

ENGINES = engines.default_engines_dir()
ENGINE = "aliasmode-chromium"
QUICK = dataclasses.replace(hands.persona(7), fitts_a=70, fitts_b=22, rhythm=70, react=60, dwell=45, hold=50, wpm=82 * 6, key_hold=40,
                            shift_lead=50, think=0.15, typo=0.02, flick_pause=180, dbl_gap=120)
def _engine_installed(engine: str = ENGINE) -> bool:
    p = Path(ENGINES)
    return p.is_dir() and any(entry.name.startswith(engine) for entry in p.iterdir())


pytestmark = pytest.mark.skipif(not _engine_installed(), reason="AliasMode Chromium isn't installed")
_n = 0


def st(type, _branches=None, **p):
    global _n
    _n += 1
    meta = {k[1:]: p.pop(k) for k in list(p) if k.startswith("_")}
    step = {"id": f"a{_n}", "type": type, "p": p, **meta}
    if _branches is not None:
        step["branches"] = _branches
    return step


def br(k, steps, **kw):
    return {"k": k, "steps": steps, **kw}


def rows(*r, any=False):
    return {"any": any, "rows": [({"target": a, "op": op, "right": b} if op in ("exists", "missing", "visible", "hidden", "enabled", "checked", "has_text") else {"left": a, "op": op, "right": b}) for a, op, b in r]}


class Browser:
    def __init__(self, engine: str = ENGINE):
        self.engine = engine
        self.loop = asyncio.new_event_loop()
        self.server, self.port = testsite.serve()
        self.udd = tempfile.mkdtemp(prefix="masq-flowtest-")
        self.profile = {"id": "p1", "name": "Test profile", "engine": engine, "fingerprint_seed": 43210, "user_data_dir": self.udd, "proxy": "", "geoip": False,
                        "timezone": "", "locale": "", "screen_w": 0, "screen_h": 0, "humanize": False, "launch_args": [], "extension_paths": [], "tags": [{"name": "vip"}]}
        self.ctx = self.loop.run_until_complete(engines.launch(self.profile, ENGINES, Path(self.udd), headless=True, offline=True))
        self.base = f"http://127.0.0.1:{self.port}"
        self.downloads = Path(tempfile.mkdtemp(prefix="masq-flowdl-"))

    def run(self, steps, values=None, flows=None, flow=None, control=None, **msg):
        """Runs steps as one flow. Returns (result, variables, events)."""
        events = []

        async def go():
            run, world = await actions.run_flow(self.ctx, self.profile, None, self.engine, {
                "run_id": "r1", "flow": {"id": "main", "name": "Main", "steps": steps, "settings": {"pace": "quick", "step_timeout": 12}, **(flow or {})},
                "flows": flows or {}, "vars": values or {}, "downloads": str(self.downloads), **msg}, events.append, persona=QUICK)
            self.world = world
            task = asyncio.ensure_future(run.run())
            if control:
                await control(run, events)
            result = await task
            world.stop()
            return result, run.scope.values
        result, values = self.loop.run_until_complete(asyncio.wait_for(go(), 240))
        return result, values, events

    def close(self):
        self.loop.run_until_complete(self.ctx.close())
        self.server.shutdown()
        shutil.rmtree(self.udd, ignore_errors=True)
        shutil.rmtree(self.downloads, ignore_errors=True)
        self.loop.close()


@pytest.fixture(scope="module")
def b():
    if not _engine_installed():
        pytest.skip("AliasMode Chromium isn't installed")
    browser = Browser()
    yield browser
    browser.close()


def ok(result):
    assert result["status"] == "ok", result["error"]


def login(b, extra=""):
    return [st("goto", url=b.base + "/"), st("type", target={"by": [{"label": "Email"}]}, text="ana@example.com"),
            st("type", target="#pw", text="{{ pw }}"), st("select", target={"by": [{"label": "Country"}]}, option="Portugal"),
            st("check", target={"by": [{"label": "Remember me"}]}, state="on"),
            st("click", target={"by": [{"role": "button", "name": "Sign in"}]}, expects_nav=True), st("wait_url", op="contains", value="/shop")]


def test_sign_in_with_real_input_and_a_masked_secret(b):
    result, values, events = b.run(login(b) + [st("read_text", target="#who", into="who"), st("read_text", target="#where", into="country"),
                                              st("read_text", target="#rem", into="remembered"), st("read_text", target="#how", into="seen"),
                                              st("page_info", what="title", into="title"), st("storage_get", key="user", into="stored")],
                                   {"pw": "s3cret-Pass!"}, flow={"vars": [{"name": "pw", "type": "secret"}]})
    ok(result)
    assert values["who"] == "ana@example.com" and values["country"] == "pt" and values["remembered"] == "yes" and values["stored"] == "ana@example.com"
    assert values["title"] == "Shop - Test Shop"
    assert "fake" not in values["seen"] and "click:real" in values["seen"] and "input:real" in values["seen"] and "change:real" in values["seen"]
    assert "s3cret-Pass!" not in json.dumps(events), "the secret never reaches the run's events"


def test_reading_lists_tables_and_looping_over_elements(b):
    steps = [st("goto", url=b.base + "/shop?user=zoe"), st("read_list", target=".name", into="names"), st("count", target=".item", into="n"),
             st("read_table", target="tr.item", columns=[{"name": "product", "selector": ".name"}, {"name": "price", "selector": ".price", "what": "attr", "attr": "data-price"}], into="table"),
             st("loop", [br("body", [st("read_attr", target="{{ btn }}", name="data-price", into="price"),
                                     st("if", [br("then", [st("click", target="{{ btn }}"), st("change", name="spent", by="{{ price }}")], cond=rows(("{{ price }}", "lt", "100")))])])],
                mode="elements", target="button.add", **{"as": "btn"}),
             st("read_text", target="#basket", into="basket"), st("read_text", target="#total", into="total")]
    result, values, _ = b.run(steps, {"spent": 0})
    ok(result)
    assert values["names"] == ["Lamp", "Desk", "Chair"] and values["n"] == 3
    assert values["table"] == [{"product": "Lamp", "price": "30"}, {"product": "Desk", "price": "120"}, {"product": "Chair", "price": "85"}]
    assert values["basket"] == "2" and values["total"] == "115" and values["spent"] == 115


def test_paging_with_a_while_loop_and_late_content(b):
    steps = [st("goto", url=b.base + "/shop"), st("click", target="#more"), st("wait_cond", cond=rows(("tr.item >> nth=5", "exists", ""))),
             st("count", target=".item", into="after_more"),
             st("loop", [br("body", [st("read_list", target=".name", into="page_names"), st("set", name="all", value="{{ all + page_names }}"), st("click", target="#next")])],
                mode="while", cond=rows(("#next", "visible", ""))),
             st("read_list", target=".name", into="last"), st("set", name="all", value="{{ all + last }}"),
             st("type", target={"by": [{"placeholder": "Search products"}]}, text="mir"), st("read_text", target="#found", into="found")]
    result, values, _ = b.run(steps, {"all": []})
    ok(result)
    assert values["after_more"] == 6 and values["all"][-3:] == ["Vase", "Mirror", "Stool"] and len(values["all"]) == 12 and values["found"] == "1 shown"


def test_waits_for_late_and_covered_elements(b):
    steps = [st("goto", url=b.base + "/shop?cover=1500"), st("click", target="#covered-btn"), st("read_text", target="#covered-out", into="pressed"),
             st("click", target="text=Show details later"), st("wait_element", target="#details", state="visible"), st("read_text", target="#details", into="details"),
             st("wait_text", text="3 in stock", state="has")]
    result, values, events = b.run(steps)
    ok(result)
    assert values["pressed"] == "pressed" and values["details"] == "Details: 3 in stock"


def test_tabs_dialogs_and_downloads(b):
    steps = [st("goto", url=b.base + "/shop"), st("click", target="#terms"), st("wait_tab", switch=True), st("page_info", what="title", into="tab_title"),
             st("read_text", target="#body", into="terms"), st("close_tab"), st("page_info", what="title", into="back_title"),
             st("dialog", action="accept"), st("click", target="#ask"), st("read_text", target="#answer", into="confirmed"),
             st("dialog", action="accept", text="Blue"), st("click", target="#name"), st("read_text", target="#answer", into="named"),
             st("dialog", action="dismiss"), st("click", target="#ask"), st("read_text", target="#answer", into="declined"),
             st("click", target="#report"), st("wait_download", into="file"), st("file_read", path="{{ file }}", format="csv", into="report")]
    result, values, _ = b.run(steps)
    ok(result)
    assert values["tab_title"] == "Terms - Test Shop" and values["terms"] == "These are the terms." and values["back_title"] == "Shop - Test Shop"
    assert values["confirmed"] == "emptied" and values["named"] == "named Blue" and values["declined"] == "kept"
    assert Path(values["file"]).name == "report.csv" and values["report"] == [{"name": "Lamp", "price": "30"}, {"name": "Desk", "price": "120"}]


def test_upload_hover_menu_drag_frame_and_shadow_dom(b, tmp_path):
    doc = tmp_path / "invoice.txt"
    doc.write_text("hello")
    steps = [st("goto", url=b.base + "/shop"), st("upload", target="#file", files=[str(doc)]), st("read_text", target="#filename", into="direct"),
             st("upload", target="#pick", files=[str(doc)]), st("read_text", target="#filename", into="chooser"),
             st("hover", target="#menu button", dwell="0.2"), st("click", target="#logout"), st("read_text", target="#picked", into="picked"),
             st("drag", target="#box", to="element", dest="#bin"), st("read_text", target="#dropped", into="dropped"),
             st("type", target={"by": [{"placeholder": "Card number"}], "frame": [{"name": "pay"}]}, text="4111"),
             st("click", target={"by": [{"role": "button", "name": "Pay now"}], "frame": [{"url": "/frame"}]}),
             st("read_text", target={"by": [{"css": "#paid"}], "frame": [{"css": "#pay"}]}, into="paid"),
             st("click", target="shop-badge button"), st("read_text", target="#badge-out", into="badge")]
    result, values, _ = b.run(steps)
    ok(result)
    assert values["direct"] == "got invoice.txt:5" and values["chooser"] == "chose invoice.txt" and values["picked"] == "picked logout"
    assert values["dropped"] == "dropped in the bin" and values["paid"] == "paid real 4111" and values["badge"] == "badge real"


DND_STEPS = lambda b: [st("goto", url=b.base + "/dnd"), st("drag", target={"by": [{"text": "Write report", "exact": True}]}, to="element", dest="#done"),
                       st("drag", target={"by": [{"text": "Fix bug"}]}, to="element", dest={"by": [{"text": "Call Ana"}]}),
                       st("drag", target={"by": [{"text": "a.txt"}]}, to="element", dest={"by": [{"text": "c.txt"}]}),
                       st("read_text", target="#state", into="state"), st("read_text", target="#order", into="order"), st("read_text", target="#log", into="log")]


def test_the_browsers_own_drag_and_drop_by_a_human_hand(b, monkeypatch):
    # Cards between lanes and onto a card, a file put after another: draggable="true", which a browser on the
    # screen runs as the system's drag. Masq's hand still moves frame by frame; the browser hands the drag over.
    handed = []
    real = hands.Hands._handed
    monkeypatch.setattr(hands.Hands, "_handed", lambda self, ev: (handed.append(ev), real(self, ev)))
    result, values, _ = b.run(DND_STEPS(b))
    ok(result)
    assert values["state"] == "todo=Fix bug|Call Ana doing= done=Write report" and values["order"] == "b.txt c.txt a.txt d.txt"
    log = values["log"].split()
    assert log.count("dragstart:real") == 3 and log.count("drop:real") == 3 and log.count("dragend:real") == 3, log
    assert not any(e.startswith(("mouseup", "click")) for e in log), "a drop ends a drag: no mouseup or click after it, as with a person's"
    assert len(handed) == 3 and handed[0]["data"]["items"], "each drag went on as drag events, not over the system's drag"


def test_close_the_browser_ends_the_flow_and_asks_for_the_browser_to_be_closed(b):
    result, values, _events = b.run([st("goto", url=b.base + "/terms"), st("set", name="a", value="1"), st("close_browser"), st("set", name="a", value="2")])
    assert result["status"] == "ok" and result.get("close") is True and values["a"] == "1", "the flow ends there, as done, and says the browser is to be closed"
    result, _values, _events = b.run([st("goto", url=b.base + "/terms")])
    assert "close" not in result


def test_closing_the_other_tabs_and_accepting_a_cookie_banner(b):
    steps = [st("goto", url=b.base + "/terms"), st("new_tab", url=b.base + "/long"), st("new_tab", url=b.base + "/consent"), st("close_tab", which="others"),
             st("js", code="return location.pathname", into="here"), st("consent"), st("read_text", target="#state", into="state"),
             st("goto", url=b.base + "/terms"), st("consent", wait="0.5")]
    result, values, events = b.run(steps)
    ok(result)
    assert len([p for p in b.ctx.pages if not p.is_closed()]) == 1 and values["here"] == "/consent", "only the tab the flow is in stays"
    assert values["state"] == "accepted real", "Accept was pressed, with a real click"
    assert any("No cookie banner showed" in e.get("message", "") for e in events if e.get("t") == "log"), "a page without a banner is not an error"


def test_closing_the_only_tab_keeps_the_browser_open(b):
    """Masq stops a profile whose last tab closes: the step's new tab has to be there before the old one goes."""
    left = []

    def watch(page):
        page.on("close", lambda _p: left.append(len([p for p in b.ctx.pages if p is not page])))

    b.ctx.on("page", watch)
    for page in b.ctx.pages:
        watch(page)
    try:
        result, values, _ = b.run([st("goto", url=b.base + "/shop"), st("close_tab", which="others"), st("close_tab"), st("goto", url=b.base + "/"), st("page_info", what="url", into="at")])
    finally:
        b.ctx.remove_listener("page", watch)
    ok(result)
    assert values["at"] == b.base + "/" and len(b.ctx.pages) == 1
    assert left and 0 not in left, "never a browser without a tab"


def test_a_page_that_asks_before_it_is_left_doesnt_hold_the_flow(b):
    """"Leave site? Changes may not be saved": answered No like every other dialog, it cancelled the flow's own Go to."""
    asks = "addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = 'x' })"
    result, values, _ = b.run([st("goto", url=b.base + "/"), st("type", target="#pw", text="a"), st("js", code=asks), st("goto", url=b.base + "/shop"),
                               st("page_info", what="url", into="at")])
    ok(result)
    assert values["at"] == b.base + "/shop"


def test_screenshots_are_saved_whatever_the_file_is_called(b, tmp_path):
    steps = [st("goto", url=b.base + "/")]
    for i, name in enumerate(("plain", "shot 10.30", "photo.jpg", "cell.PNG")):
        steps.append(st("screenshot", path=str(tmp_path / name), into=f"s{i}", **({"target": "#pw"} if i % 2 else {})))
    result, values, _ = b.run(steps)
    ok(result)
    assert [Path(values[f"s{i}"]).name for i in range(4)] == ["plain.png", "shot 10.30.png", "photo.jpg", "cell.PNG"]
    assert [Path(values[f"s{i}"]).read_bytes()[:3] for i in range(4)] == [b"\x89PN", b"\x89PN", b"\xff\xd8\xff", b"\x89PN"]


def test_scrolling_stops_at_the_bottom_and_goes_on_only_when_asked(b):
    at_end = "Math.round(innerHeight + scrollY) >= document.documentElement.scrollHeight - 2"
    posts = "document.querySelectorAll('.post').length"
    steps = [st("goto", url=b.base + "/tall"), st("scroll", mode="bottom"), st("js", code=f"return [{at_end}, +document.getElementById('extra').textContent]", into="tall"),
             st("scroll", mode="top"), st("js", code="return scrollY", into="top"),
             st("goto", url=b.base + "/feed?max=24"), st("scroll", mode="bottom"), st("js", code=f"return [{at_end}, {posts}]", into="first"),
             st("goto", url=b.base + "/feed?max=24"), st("scroll", mode="end"), st("js", code=f"return [{at_end}, {posts}]", into="whole")]
    result, values, _events = b.run(steps)
    ok(result)
    assert values["tall"][0] and values["tall"][1] <= 4, "at the bottom the wheel stops: a person doesn't keep scrolling a page that has ended"
    assert values["top"] == 0
    assert values["first"] == [True, 12], "To the bottom stops at the first bottom, before the feed loads more"
    assert values["whole"] == [True, 24], "and on while more loads follows the feed to its real end"


def test_scrolling_for_a_set_time_and_a_feed_that_never_ends(b):
    def timed(*steps):
        t0 = time.monotonic()
        result, values, _events = b.run(list(steps))
        ok(result)
        return time.monotonic() - t0, values
    took, values = timed(st("goto", url=b.base + "/tall?h=9000"), st("scroll", mode="time", seconds="3"), st("js", code="return scrollY", into="y"))
    assert 3 <= took < 8 and 150 < values["y"] < 7000, "scrolls for the time asked, wherever that leaves the page"
    took, values = timed(st("goto", url=b.base + "/tall?h=300"), st("scroll", mode="time", seconds="30"))
    assert took < 12, "and stops early on a page that ends first"
    took, values = timed(st("goto", url=b.base + "/feed"), st("scroll", mode="end", limit="12"), st("js", code="return document.querySelectorAll('.post').length", into="posts"))
    assert 12 <= took < 20 and values["posts"] > 12, "a feed with no end is followed until the stop time"


def test_scrolling_by_wheel_to_far_and_lazy_content(b):
    steps = [st("goto", url=b.base + "/shop"), st("click", target="#deep"), st("read_text", target="#deep-out", into="deep"),
             st("js", code="return [scrollY > 300, document.getElementById('seen').textContent.includes('fake')]", into="scrolled"),
             st("goto", url=b.base + "/long"), st("scroll", mode="until", target="#twenty"), st("read_text", target="#twenty", into="post"),
             st("scroll", mode="top"), st("js", code="return scrollY", into="top")]
    result, values, _ = b.run(steps, flow={"settings": {"pace": "quick", "step_timeout": 60}})
    ok(result)
    assert values["deep"] == "reached" and values["scrolled"] == [True, False] and values["post"] == "Post 20" and values["top"] == 0


def test_keys_clearing_and_shortcuts(b):
    steps = [st("goto", url=b.base + "/shop"), st("type", target="#note", text="first draft"), st("type", target="#note", text="Second!", clear=True),
             st("read_value", target="#note", into="note"), st("press", keys="Meta+A"), st("press", keys="Backspace"), st("read_value", target="#note", into="emptied"),
             st("type", target="#q", text="desk"), st("clear", target="#q"), st("read_text", target="#found", into="found"),
             st("goto", url=b.base + "/"), st("type", target="#email", text="tab@example.com"), st("press", keys="Tab"), st("press", keys="x, y, z, Enter", count=1),
             st("js", code="return [document.activeElement.id, document.getElementById('pw').value.length, document.getElementById('err').textContent]", into="state")]
    result, values, _ = b.run(steps)
    ok(result)
    assert values["note"] == "Second!" and values["emptied"] == "" and values["found"] == "3 shown"
    assert values["state"] == ["pw", 3, "Check your email and password."]


def test_web_requests_files_cookies_and_scripts(b, tmp_path):
    out = tmp_path / "rows.csv"
    steps = [st("goto", url=b.base + "/shop"),
             st("http", method="GET", url=b.base + "/api/echo?a=1", headers={"X-Test": "{{ token }}"}, via="direct", status="code", body_into="echo"),
             st("http", method="POST", url=b.base + "/api/echo", body="{{ {'n': 2, 'who': profile.name} }}", via="direct", status="code2", body_into="posted"),
             st("http", method="POST", url=b.base + "/api/echo", body="{{ {'said': cut} }}", via="direct", body_into="half"),
             st("click", target="#api"), st("wait_response", url="/api/stock", status="stock_status", body="stock"),
             st("file_write", path=str(out), format="csv", value="{{ {'item': stock.item, 'count': stock.count} }}", mode="append"),
             st("file_write", path=str(out), format="csv", value="{{ {'item': 'desk', 'count': 2} }}", mode="append"),
             st("file_read", path=str(out), format="csv", into="rows"), st("file_exists", path=str(out), into="exists"),
             st("cookie_set", name="seen", value="yes"), st("cookies_get", name="seen", into="cookie"), st("cookies_delete", name="seen"), st("cookies_get", name="seen", into="gone"),
             st("storage_set", key="k", value="v1"), st("storage_get", key="k", into="stored"),
             st("js", code="return { doubled: args.n * 2, title: document.title, own: typeof window.pageOnly }", args={"n": "{{ 21 }}"}, into="js"),
             st("store", key="last", value="{{ stock.count }}"), st("recall", key="last", into="recalled"), st("recall", key="never", into="fallback", default="none")]
    result, values, _ = b.run(steps, {"token": "t-1", "cut": "cut \ud83d"}, store={"old": 1})
    ok(result)
    assert values["code"] == 200 and values["echo"]["x"] == "t-1" and values["echo"]["q"] == {"a": ["1"]}
    assert values["code2"] == 201 and values["posted"]["got"] == {"n": 2, "who": "Test profile"}
    assert values["half"]["got"] == {"said": "cut �"}, "half an emoji, as a page can leave, goes out as a replacement character"
    assert values["stock_status"] == 200 and values["stock"] == {"item": "lamp", "count": 7, "tags": ["new", "sale"]}
    assert values["rows"] == [{"item": "lamp", "count": "7"}, {"item": "desk", "count": "2"}] and values["exists"] is True
    assert values["cookie"] == "yes" and values["gone"] is None and values["stored"] == "v1"
    assert values["js"] == {"doubled": 42, "title": "Shop - Test Shop", "own": "undefined"}, "scripts run apart from the page: its globals aren't visible"
    assert values["recalled"] == 7 and values["fallback"] == "none" and b.world.store == {"old": 1, "last": 7} and b.world.store_changed


def test_missing_elements_fail_plainly_and_can_be_caught_or_retried(b):
    result, _values, events = b.run([st("goto", url=b.base + "/shop"), st("click", target={"by": [{"css": "#nope"}], "name": "the Buy button"}, _timeout="1.2")])
    assert result["status"] == "failed" and result["error"]["type"] == "not_found"
    assert result["error"]["message"] == "Waited 1.2 seconds for the Buy button to appear."
    steps = [st("goto", url=b.base + "/shop"),
             st("try", [br("try", [st("click", target="#nope", _timeout="0.8")]), br("catch", [st("set", name="why", value="{{ error.type }}")])]),
             st("retry", [br("body", [st("change", name="tries"), st("if", [br("then", [st("click", target="#late-btn")], cond=rows(("{{ tries }}", "eq", "1")))]),
                                      st("read_text", target="#details", into="details", _timeout="0.5")])], attempts="6", delay="0.3"),
             st("click", target={"by": [{"css": "#gone-id"}, {"text": "Check stock"}]}), st("read_text", target="#stock", into="stock")]
    result, values, events = b.run(steps, {"tries": 0})
    ok(result)
    assert values["why"] == "not_found" and values["details"] == "Details: 3 in stock" and 2 <= values["tries"] <= 6 and values["stock"] == "stock 7"
    assert any(e["t"] == "log" and "fallback way" in e["message"] for e in events), "using a second way to find an element is reported"


def test_sub_flows_pause_resume_and_events(b):
    read_price = {"id": "price", "name": "Read price", "vars": [{"name": "item"}], "inputs": ["item"], "outputs": ["price"],
                  "steps": [st("read_attr", target="tr.item:has(td.name:text-is('{{ item }}')) .price", name="data-price", into="found"), st("return", values={"price": "{{ number(found) }}"})]}
    steps = [st("goto", url=b.base + "/shop"), st("call", flow="price", args={"item": "Desk"}, into={"price": "desk"}), st("pause", message="look"),
             st("call", flow="price", args={"item": "Lamp"}, into={"price": "lamp"})]

    async def control(run, events):
        for _ in range(400):
            if any(e["t"] == "paused" for e in events):
                break
            await asyncio.sleep(0.05)
        assert run.scope.values.get("desk") == 120 and "lamp" not in run.scope.values
        run.control("resume")
    result, values, events = b.run(steps, flows={"price": read_price}, control=control)
    ok(result)
    assert values["desk"] == 120 and values["lamp"] == 30 and "found" not in values
    kinds = [e["t"] for e in events]
    assert kinds.count("step_start") == kinds.count("step_end") and "paused" in kinds and "resumed" in kinds and kinds[-1] == "done"
    assert [e for e in events if e["t"] == "paused"][0]["message"] == "look"


def _held(log, el, n=1):
    """How long the n-th press on an element was held, from the test page's log."""
    ups = [int(w.rsplit(":", 1)[1]) for w in log.split() if w.startswith(f"{el}:up")]
    return ups[n - 1]


def test_click_and_hold_for_a_time_and_until_the_element_changes(b):
    result, values, _events = b.run([st("goto", url=b.base + "/hold"), st("hold", target="#plain", seconds="1"),
                                     st("hold", target="#confirm", until="change"), st("read_text", target="#log", into="log"),
                                     st("read_text", target="#confirm", into="said")])
    ok(result)
    log = values["log"]
    assert "fake" not in log and "plain:down1" in log and "confirm:down1" in log
    assert 950 <= _held(log, "plain") <= 1600, log
    # the pressed look it takes at once doesn't end the hold; the button saying Confirmed (after 1.2 s) does, soon after
    assert values["said"] == "Confirmed" and 1200 <= _held(log, "confirm") <= 2300, log


def test_double_click_and_hold_on_a_place_in_the_window(b):
    result, values, _events = b.run([st("goto", url=b.base + "/hold"), st("dblhold", on="point", x="480", y="345", seconds="0.6"),
                                     st("read_text", target="#log", into="log")])
    ok(result)
    log = values["log"].split()
    assert [w.split(":")[1] for w in log if w.startswith("pad:")][:5] == ["down1", "up1", "down2", "up2", "dbl"], log
    assert _held(values["log"], "pad", 1) < 300 and 550 <= _held(values["log"], "pad", 2) <= 1200, log


def test_click_and_hold_with_the_right_button(b):
    # The right button is held for the time and let go; the page's menu comes as it would for a person (this page
    # keeps it for itself). A double click and hold is the left button whatever the step says.
    def caught(step, into):
        return st("try", [br("try", [step]), br("catch", [st("set", name=into, value="{{ error }}")])])
    result, values, _events = b.run([st("goto", url=b.base + "/longpress"), st("hold", target="#zone", button="right", seconds="0.8"),
                                     st("dblhold", target="#zone", button="right", seconds="0.6"), caught(st("hold", target="#zone", button="middle"), "odd"),
                                     st("read_text", target="#log", into="log"), st("read_text", target="#fired", into="fired")])
    ok(result)
    log = values["log"].split()
    ups = [(w.split(":")[1], int(w.split(":")[2])) for w in log if w.startswith("zone:up")]
    assert [u[0] for u in ups] == ["up2", "up0", "up0"] and 750 <= ups[0][1] <= 1400 and 550 <= ups[2][1] <= 1200, log
    assert "zone:down2:1" in log and "zone:menu" in log and "zone:down0:2" in log and "zone:dbl" in log, log
    assert values["fired"] == "long2 long0", values
    assert values["odd"]["type"] == "value" and "left or the right" in values["odd"]["message"]


def test_clicks_on_a_place_in_the_window(b):
    result, values, _events = b.run([st("goto", url=b.base + "/hold"), st("click", on="point", x="430", y="320"),
                                     st("rclick", on="point", x="470", y="340"), st("dblclick", on="point", x="500", y="360"),
                                     st("read_text", target="#log", into="log"),
                                     st("try", [br("try", [st("click", on="point", x="10", y="9000")]), br("catch", [st("set", name="far", value="{{ error }}")])])])
    ok(result)
    log = [w.split(":")[1] for w in values["log"].split() if w.startswith("pad:")]
    assert log[:2] == ["down1", "up1"] and log[2:4] == ["down1", "up1"] and log[4:] == ["down1", "up1", "down2", "up2", "dbl"], values["log"]
    assert values["far"]["type"] == "value" and "outside the window" in values["far"]["message"]


def test_a_hold_that_runs_out_of_time_still_lets_go(b):
    def caught(step, into):
        return st("try", [br("try", [step]), br("catch", [st("set", name=into, value="{{ error }}")])])
    result, values, _events = b.run([st("goto", url=b.base + "/hold"), caught(st("hold", target="#plain", until="change", _timeout="1"), "err"),
                                     st("read_text", target="#log", into="log"), caught(st("hold", on="point", x="9000", y="10"), "far")])
    ok(result)
    assert values["err"]["type"] == "timeout" and "#plain to change" in values["err"]["message"]
    assert values["log"].startswith("plain:down1 plain:up1:"), values["log"]
    assert values["far"]["type"] == "value" and "outside the window" in values["far"]["message"]


def test_click_and_hold_waits_for_the_person_on_a_press_and_hold_check(b):
    async def control(run, events):
        for _ in range(400):
            if any(e["t"] == "paused" and e.get("reason") == "challenge" for e in events):
                break
            await asyncio.sleep(0.05)
        else:
            raise AssertionError("the run didn't pause on the press and hold check")
        await asyncio.sleep(0.9)
        run.control("resume")
    result, values, _events = b.run([st("goto", url=b.base + "/pxhold"), st("hold", target="#plain", seconds="0.3"),
                                     st("read_text", target="#log", into="log")], control=control)
    ok(result)
    assert values["log"].startswith("plain:down1 plain:up1:"), values["log"]


def _pictures(b):
    """Pictures of the test page's blue badge (b1) and green badge (b4), cut from a screenshot as Take does."""
    import picture

    async def go():
        page = await b.ctx.new_page()
        try:
            await page.goto(b.base + "/pics")
            shot, width = await page.screenshot(), await page.evaluate("innerWidth")
            return [picture.crop(shot, width, await page.locator(css).bounding_box()) for css in ("#b1", "#b4")]
        finally:
            await page.close()
    return b.loop.run_until_complete(go())


def _events(log, badge):
    return [w.split(":", 1)[1] for w in log.split() if w.startswith(badge + ":")]


def test_mouse_steps_on_a_picture_choose_the_match_and_the_spot(b):
    blue, green = _pictures(b)
    result, values, events = b.run([
        st("goto", url=b.base + "/pics"),
        st("image", image=blue),                                              # three look alike: the first, top left
        st("image", image={**blue, "nth": 2, "point": [0.9, 0.5]}, do="dblclick"),
        st("image", image={**blue, "nth": 3}, do="rclick"),
        st("image", image=green, do="hover", dwell="0.2"),
        st("image", image={**blue, "nth": 3}, do="hold", seconds="0.5"),
        st("image", image=blue, do="drag", dest=green),
        st("read_text", target="#log", into="log")])
    ok(result)
    log = values["log"]
    assert "fake" not in log
    b1, b2, b3, b4 = (_events(log, x) for x in ("b1", "b2", "b3", "b4"))
    assert b1[:4] == ["mouseover", "mousedown", "mouseup:" + b1[2].split(":")[1], b1[3]] and b1[3].startswith("click@")
    fx = [float(e.split("@")[1].split(",")[0]) for e in b2 if e.startswith("click@")]
    assert "dblclick" in b2 and len(fx) == 2 and all(0.85 <= x <= 0.95 for x in fx), b2
    assert "contextmenu" in b3 and 450 <= int([e for e in b3 if e.startswith("mouseup:")][-1].split(":")[1]) <= 1100, b3
    assert b4[0] == "mouseover" and "mouseup" in "".join(b4), "hovered, then the drag from b1 was let go over it"
    assert b1[-1].startswith("mousedown") or "mousedown" in b1[-2:], b1
    assert any("3 places look like the picture" in e.get("message", "") for e in events if e["t"] == "log")


def test_a_picture_is_the_backup_when_the_element_cant_be_found(b):
    blue, green = _pictures(b)
    gone_but_pictured = {"by": [{"css": "#renamed-button"}, {"image": green}], "name": "Go button"}
    result, values, events = b.run([
        st("goto", url=b.base + "/pics"), st("click", target=gone_but_pictured),
        st("if", [br("then", [st("set", name="seen", value="yes")]), br("else", [st("set", name="seen", value="no")])],
           cond=rows((gone_but_pictured, "visible", None))),
        st("wait_element", target={"by": [{"image": blue}]}, state="visible"),
        st("try", [br("try", [st("read_text", target={"by": [{"image": blue}]}, into="t")]), br("catch", [st("set", name="why", value="{{ error.message }}")])]),
        st("read_text", target="#log", into="log")])
    ok(result)
    assert [e for e in _events(values["log"], "b4") if e.startswith("click@")], values["log"]
    assert values["seen"] == "yes" and "picture can't stand in" in values["why"]
    assert any("by its picture" in e.get("message", "") for e in events if e["t"] == "log")


def test_wait_for_a_picture_and_if_a_picture_shows(b):
    blue, green = _pictures(b)
    result, values, _events = b.run([
        st("goto", url=b.base + "/pics"),
        st("wait_picture", image=blue),
        st("if_picture", [br("then", [st("set", name="a", value="shows")]), br("else", [st("set", name="a", value="not")])], image=green),
        st("js", code="setTimeout(() => document.querySelector('#b4').remove(), 700); return 1"),
        st("if_picture", [br("then", [st("set", name="b", value="gone already")]), br("else", [st("set", name="b", value="still there")])], image=green, state="hidden"),
        st("wait_picture", image=green, state="hidden"),
        st("if_picture", [br("then", [st("set", name="c", value="gone")])], image=green, state="hidden"),
        st("try", [br("try", [st("wait_picture", image=green, _timeout="1")]), br("catch", [st("set", name="why", value="{{ error.type }}")])])])
    ok(result)
    assert (values["a"], values["b"], values["c"], values["why"]) == ("shows", "still there", "gone", "not_found")


def _far_steps(blue, green):
    """A long page: the green badge is far below, the blue one above where the search starts, and another green one
    inside a panel that scrolls on its own."""
    return [
        st("goto", url="/picsfar"),
        st("image", image=green),                                              # below the fold: scrolled down to
        st("image", image=blue),                                               # above where it starts: down, then back up
        st("try", [br("try", [st("image", image=green, seek="view", _timeout="1")]),
                   br("catch", [st("set", name="why", value="{{ error.type }}")])]),
        st("image", image=green, within={"by": [{"css": "#panel"}]}),         # inside the panel, under the mouse
        st("wait_picture", image=blue, seek="scroll"),
        st("read_text", target="#log", into="log")]


def _with_base(steps, base):
    for s in steps:
        if s["type"] == "goto":
            s["p"]["url"] = base + s["p"]["url"]
    return steps


def test_a_picture_out_of_view_is_scrolled_to_with_the_wheel(b):
    blue, green = _pictures(b)
    result, values, events = b.run(_with_base(_far_steps(blue, green), b.base))
    ok(result)
    assert values["log"].split() == ["far:click", "top:click", "inpanel:click"], values["log"]
    assert values["why"] == "not_found", "only what is showing: not found without scrolling"
    # Scrolled by the wheel only: no step jumped the page.
    assert not any("without the wheel" in e.get("message", "") for e in events if e["t"] == "log")


def test_a_search_that_finds_nothing_ends_at_the_time_limit_counting_only_waiting(b):
    blue, _green = _pictures(b)
    import picture
    import base64
    from PIL import Image
    # A picture of something the page doesn't have: the badge with its colours turned round.
    img = Image.open(io.BytesIO(base64.b64decode(blue["png"]))).convert("RGB")
    other = {**blue, "png": base64.b64encode(_png(Image.merge("RGB", img.split()[::-1]))).decode()}
    picture.template(other)
    started = time.monotonic()
    result, _values, _events = b.run([st("goto", url=b.base + "/picsfar"), st("image", image=other, _timeout="4")])
    took = time.monotonic() - started
    assert result["status"] != "ok" and result["error"]["type"] == "not_found", result
    assert "Waited 4 seconds" in result["error"]["message"]
    assert took > 5, "the scrolling itself didn't count against the 4 seconds of waiting"


def _png(img):
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def test_finding_a_picture_before_a_run_shows_every_match(b):
    import record

    blue, green = _pictures(b)

    async def go():
        page = await b.ctx.new_page()
        await page.goto(b.base + "/pics")
        try:
            many = await record.find(b.ctx, {"by": [{"image": {**blue, "nth": 2}}]}, show=0.2)
            one = await record.find(b.ctx, {"by": [{"css": "#nope"}, {"image": green}]}, show=0.2)
            past = await record.find(b.ctx, {"by": [{"image": {**blue, "nth": 5}}]}, show=0.2)
            return many, one, past, await page.locator("#log").inner_text()
        finally:
            await page.close()
    many, one, past, log = b.loop.run_until_complete(go())
    assert many["found"] and many["picture"] and many["matches"] == 3 and many["chosen"] == 2 and many["shot"] and len(many["view"]) == 2
    assert [(round(x), round(y)) for x, y, _w, _h in many["boxes"]] == [(60, 140), (360, 146), (60, 330)], "reading order"
    assert one["found"] and one["matches"] == 1 and one["way"] == 2
    assert not past["found"] and past["reason"] == "nth" and past["matches"] == 3
    assert log == "", "looking touched nothing"


def test_a_bot_check_pauses_for_the_person(b):
    async def control(run, events):
        for _ in range(400):
            if any(e["t"] == "paused" and e.get("reason") == "challenge" for e in events):
                break
            await asyncio.sleep(0.05)
        else:
            raise AssertionError("the run didn't pause on the check page")
        await asyncio.sleep(0.9)             # the person deals with it
        run.control("resume")
    result, values, events = b.run([st("goto", url=b.base + "/check"), st("read_text", target="h1", into="h1")], control=control)
    ok(result)
    assert values["h1"] == "Welcome back"
    assert any("A bot check is showing" in e.get("message", "") and "deal with it in the browser" in e.get("message", "") for e in events if e["t"] == "log")


def test_stop_ends_a_run_promptly(b):
    async def control(run, events):
        await asyncio.sleep(0.8)
        run.control("stop")
    result, _values, _events = b.run([st("goto", url=b.base + "/shop"), st("loop", [br("body", [st("hover", target="#more"), st("hover", target="#ask")])], mode="times", count="500")], control=control)
    assert result["status"] == "stopped" and result["ms"] < 15000


def test_a_long_response_that_is_cut_says_so():
    said = []
    run = actions.Run({"id": "main", "name": "Main", "steps": []}, handlers={}, emit=said.append, values={}, flows={})
    assert actions._kept(run, "x" * 200_000) == "x" * 200_000 and not said
    assert len(actions._kept(run, "x" * 200_001)) == 200_000 and "200,001 characters" in said[0]["message"]


def test_reading_files_from_other_programs(tmp_path):
    from pathlib import Path
    import actions
    semi = "email;password\na@x.com;pw1\n"
    assert actions._delimiter(semi) == ";" and actions._delimiter("a,b\n1,2") == "," and actions._delimiter("a\tb") == "\t"
    assert actions._delimiter("name\nAna") == ","
    assert actions._decoded("é,ü".encode("utf-16"), Path("x.csv")) == "é,ü"
    assert actions._decoded("﻿a,b".encode("utf-8"), Path("x.csv")) == "a,b"
    if __import__("sys").platform != "win32":
        with pytest.raises(actions.FlowError, match="isn't UTF-8"):
            actions._decoded("café".encode("cp1252"), Path("x.csv"))


def test_errors_without_text_and_proxy_logins_in_them():
    import actions
    assert actions.first_line(TimeoutError()) == "TimeoutError" and actions.first_line(ValueError("a\nb")) == "a"
    said = actions._hide_proxy("Unknown scheme for proxy URL URL('http://bob:hunter2pw@10.0.0.9:8080')", "http://bob:hunter2pw@10.0.0.9:8080")
    assert "hunter2" not in said and "bob" not in said


def test_an_empty_frame_rule_is_left_out_not_a_dead_end():
    import dom

    class Frame:
        def __init__(self, name, url):
            self.name, self.url = name, url

    main = Frame("", "https://a.test/")
    inner = Frame("pay", "https://pay.test/form?id=3&step=2")

    class Page:
        frames = [main, inner]
        main_frame = main

    page = Page()
    assert dom.scopes(page, {"frame": [{"url": ""}]}) == [page]
    assert dom.scopes(page, {"frame": [{}, {"name": ""}]}) == [page]
    assert dom.scopes(page, {"frame": [{"url": ""}, {"name": "pay"}]}) == [inner]
    for part in ("pay.test", "/form?id=3", "https://pay.test/form?id=3&step=2", "https://pay.*", "*step=?"):
        assert dom.scopes(page, {"frame": [{"url": part}]}) == [inner], part
    assert dom.scopes(page, {"frame": [{"url": "/form?id=4"}]}) == []


FIREFOX = "aliasmode-firefox"


@pytest.fixture(scope="module")
def ff():
    if not any(p.name.startswith(FIREFOX) for p in Path(ENGINES).iterdir()):
        pytest.skip("AliasMode Firefox isn't installed")
    browser = Browser(FIREFOX)
    yield browser
    browser.close()


def test_a_picture_out_of_view_is_scrolled_to_in_firefox(ff):
    """Firefox takes its screenshot through Playwright rather than CDP, and wheels by lines."""
    blue, green = _pictures(ff)
    result, values, _events = ff.run(_with_base(_far_steps(blue, green), ff.base))
    ok(result)
    assert values["log"].split() == ["far:click", "top:click", "inpanel:click"], values["log"]
    assert values["why"] == "not_found"


def test_a_stop_during_the_first_click_of_a_double_click_and_hold_lets_the_button_up():
    import random
    from types import SimpleNamespace

    done = []

    class Hands:
        p = SimpleNamespace(dwell=100.0, hold=90.0, dbl_gap=120.0, react=200.0)

        async def move_to(self, *_a):
            pass

        async def rest(self, *_a):
            pass

        async def press(self, button, n):
            done.append(("down", button, n))

        async def hold(self, _ms):
            raise asyncio.CancelledError     # the Stop arrives while the first click is down

        async def let_go(self, button, n):
            done.append(("up", button, n))

        async def release(self, button, n):
            done.append(("up", button, n))

    class World:
        rng = random.Random(1)

        async def landed(self, *_a):
            pass

        async def spot(self, *_a):
            return 10.0, 10.0

        async def tools(self):
            return None, Hands(), None
    run = SimpleNamespace(world=World())
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(actions._hold(run, {"on": "point", "x": 10, "y": 10}, count=2))
    assert done == [("down", "left", 1), ("up", "left", 1)]
