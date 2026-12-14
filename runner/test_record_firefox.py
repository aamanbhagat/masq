"""Both recorders and picking in AliasMode Firefox (hidden), which has no CDP: the capture and the picks run in
Playwright's sandbox of each frame and are read by a waiting call. The tests are the Chromium ones (test_record.py,
test_adaptive.py), run here with a Firefox browser, plus what is Firefox's own: nothing the recorder or a pick adds is
the page's, and a pick takes all of its own away when it ends."""
import asyncio
from pathlib import Path

import pytest

import adaptive
import record
from test_actions import ENGINES, Browser, ok, st

FIREFOX = "aliasmode-firefox"
pytestmark = pytest.mark.skipif(not (Path(ENGINES).is_dir() and any(p.name.startswith(FIREFOX) for p in Path(ENGINES).iterdir())),
                                reason="AliasMode Firefox isn't installed")


@pytest.fixture(scope="module")
def b():
    browser = Browser(FIREFOX)
    yield browser
    browser.close()


# The same tests as in Chromium, with this module's browser.
from test_record import (  # noqa: E402,F401
    test_record_a_sign_in_then_replay_it, test_what_the_page_script_tells_about_names_passwords_keys_and_frames,
    test_recording_twice_on_one_page_reports_each_press_once, test_a_paused_recording_keeps_nothing_done_meanwhile_and_carries_on_after,
    test_entries_a_page_takes_on_a_comma_or_enter_are_each_typed_again, test_lines_typed_in_a_text_box_that_isnt_a_field_are_typed_again_as_lines,
    test_enter_that_a_text_box_takes_for_itself_is_a_key, test_the_browsers_own_drag_and_drop_is_a_drag_step,
    test_what_is_done_in_a_frame_from_another_site_is_recorded, test_a_tab_the_person_opens_just_after_a_step_is_a_new_tab,
    test_hovers_that_open_a_menu_are_recorded_before_the_press_and_others_are_not, test_scrolling_the_page_and_a_panel_is_recorded_and_played_back,
    test_cards_and_files_moved_by_the_browsers_own_drag_are_drag_steps_that_play_back, test_a_tab_opened_during_a_pause_is_opened_by_the_flow,
    test_pick_an_element_without_the_page_noticing, test_take_a_picture_of_an_element_by_clicking_it, test_pick_a_place_by_clicking_or_by_keys,
    test_a_long_press_is_recorded_as_a_hold_and_plays_back)
from test_adaptive import (  # noqa: E402,F401
    test_moves_record_as_what_the_person_did, test_the_standard_recorder_keeps_what_was_made_up,
    test_a_row_is_found_again_after_its_ids_classes_and_place_change, test_a_button_that_sends_a_code_and_ok_in_a_sites_own_dialog_are_presses)


@pytest.mark.parametrize("kind", ["standard", "adaptive"])
def test_nothing_the_recorder_adds_is_the_pages(b, kind):
    # The page itself looks for anything of Masq's in its own world (testsite's ?spy), while a password is typed (the
    # recorder marks secret fields) and a press is recorded.
    ops = []

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec?spy=1")
        rec = (adaptive.Recorder if kind == "adaptive" else record.Recorder)(b.ctx, ops.append)
        await rec.start()
        return page, rec
    page, rec = b.loop.run_until_complete(go())
    ok(b.run([st("type", target="#secret", text="pw-1", exact=True), st("click", target="#caps"), st("wait", seconds="0.4")])[0])
    b.loop.run_until_complete(asyncio.sleep(0.3))
    spy = b.loop.run_until_complete(page.evaluate("document.documentElement.dataset.spy"))
    b.loop.run_until_complete(rec.stop())
    added = [op["step"]["type"] for op in ops if op["op"] == "add"]
    assert "type" in added and "click" in added, added
    assert spy == "|undefined,undefined,undefined,undefined,undefined", spy


def test_a_stopped_recording_stops_reading_and_leaves_the_page_quiet(b):
    ops = []

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec")
        rec = record.Recorder(b.ctx, ops.append)
        await rec.start()
        await asyncio.sleep(0.3)
        assert rec.polling, "each frame is being read"
        await rec.stop()
        await asyncio.sleep(0.3)
        return rec
    rec = b.loop.run_until_complete(go())
    assert not rec.polling and not rec.tasks
    before = len(ops)
    ok(b.run([st("click", target="#caps")])[0])
    b.loop.run_until_complete(asyncio.sleep(0.3))
    assert len(ops) == before, "nothing is recorded after Stop"


# ---- Picking: an element, its picture, a place, the scraper's picker ----

LEFT = "() => Object.getOwnPropertyNames(globalThis).filter((n) => /masq/i.test(n)).join(',')"   # in Playwright's sandbox


def left_behind(page):
    """What of Masq's is still in the sandbox of each frame of `page` (none of it is the page's, but a pick takes it
    all away)."""
    async def go():
        return [await f.evaluate(LEFT) for f in page.frames]
    return go()


def test_pick_an_element_in_a_frame_from_another_site_and_take_its_picture(b):
    import picture

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/xsite")
        await page.wait_for_load_state("load")
        frame = next(f for f in page.frames if f.name == "xpay")
        btn = await frame.locator("#pay-btn").bounding_box()
        task = asyncio.ensure_future(record.pick_any(b.ctx, 20))
        await asyncio.sleep(0.8)
        await page.mouse.move(btn["x"] + 8, btn["y"] + 6)
        await page.mouse.click(btn["x"] + 10, btn["y"] + 8)
        target = await asyncio.wait_for(task, 20)
        await asyncio.sleep(0.3)
        paid = await frame.locator("#paid").inner_text()
        task = asyncio.ensure_future(record.pick_any(b.ctx, 20, image=True))
        await asyncio.sleep(0.8)
        await page.mouse.click(btn["x"] + 10, btn["y"] + 8)
        spec = await asyncio.wait_for(task, 20)
        await page.mouse.move(5, 5)
        await asyncio.sleep(0.3)
        shot, width, height = await page.screenshot(), *(await page.evaluate("[innerWidth, innerHeight]"))
        hits = picture.look(shot, width, height, spec)
        await page.mouse.click(btn["x"] + 10, btn["y"] + 8)       # once picked, the frame gets presses again
        await asyncio.sleep(0.3)
        return target, paid, spec, btn, hits, await frame.locator("#paid").inner_text(), await left_behind(page)
    target, paid, spec, btn, hits, after, left = b.loop.run_until_complete(go())
    assert target["by"][0] == {"role": "button", "name": "Pay now", "exact": True} and target["frame"] == [{"name": "xpay"}], target
    assert paid == "", "the picking click never reached the frame"
    assert 0 <= spec["w"] - btn["width"] <= 2 and 0 <= spec["h"] - btn["height"] <= 2, (spec, btn)    # cut on whole pixels
    assert any(abs(h["x"] - btn["x"]) <= 1.5 and abs(h["y"] - btn["y"]) <= 1.5 for h in hits), (hits, btn)
    assert after.startswith("paid real") and left == ["", ""], (after, left)


def test_the_scrapers_picker_works_in_firefox(b):
    import scrape

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(f"{b.base}/catalog")
        picked = []
        for mode, within, el in (("items", "", "#grid li:nth-child(2) h3"), ("field", "#grid > li.card", "#grid li:nth-child(1) .price")):
            task = asyncio.ensure_future(scrape.pick(b.ctx, mode, within, []))
            await asyncio.sleep(0.8)
            await page.locator(el).scroll_into_view_if_needed()
            box = await page.locator(el).bounding_box()
            await page.mouse.click(box["x"] + 4, box["y"] + 4)
            picked.append(await asyncio.wait_for(task, 20))
        return picked, page.url
    (items, field), url = b.loop.run_until_complete(go())
    assert items["count"] == 3 and "li" in items["selector"], items
    assert field["name"] == "price" and field["found"] == 3 and field["items"] == 3, field
    assert url.endswith("/catalog"), "the picking clicks didn't follow a link"


@pytest.mark.parametrize("kind", ["element", "place"])
def test_a_cancelled_pick_takes_everything_away(b, kind):
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec")
        task = asyncio.ensure_future(record.pick_any(b.ctx, 20) if kind == "element" else record.pick_point(b.ctx, "click", 20))
        await asyncio.sleep(0.8)
        during = await left_behind(page)
        task.cancel()                                   # pick_cancel
        with pytest.raises(asyncio.CancelledError):
            await task
        after = await left_behind(page)
        await page.locator("#caps").click()             # the page gets presses again
        await asyncio.sleep(0.2)
        return during, after, await page.locator("#count").inner_text()
    during, after, count = b.loop.run_until_complete(go())
    assert all("masqPick_" in d for d in during), during
    assert after == ["", ""], after
    assert count == "1"


def test_a_pick_that_runs_out_takes_everything_away(b):
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec")
        got = await record.pick_any(b.ctx, 0.8)
        await page.locator("#caps").click()
        await asyncio.sleep(0.2)
        return got, await left_behind(page), await page.locator("#count").inner_text()
    assert b.loop.run_until_complete(go()) == (None, ["", ""], "1")


def test_nothing_a_pick_adds_is_the_pages(b):
    # The page looks for anything of Masq's in its own world (testsite's ?spy) while a password field is picked (its
    # description marks it as one), a picture is taken and a place is chosen by keys.
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec?spy=1")
        spied = []
        for how in ("element", "image", "keys"):
            box = await page.locator("#secret").bounding_box()
            x, y = round(box["x"] + 10), round(box["y"] + 8)
            task = asyncio.ensure_future(record.pick_point(b.ctx, "keys", 20) if how == "keys" else record.pick_any(b.ctx, 20, image=how == "image"))
            await asyncio.sleep(0.8)
            await page.mouse.move(x - 4, y)
            await page.mouse.move(x, y)
            if how == "keys":
                await page.keyboard.down("Meta")
                await page.keyboard.down("Shift")
            else:
                await page.mouse.click(x, y)
            await asyncio.sleep(0.2)
            spied.append(await page.evaluate("document.documentElement.dataset.spy"))
            got = await asyncio.wait_for(task, 20)
            if how == "keys":
                await page.keyboard.up("Shift")
                await page.keyboard.up("Meta")
            spied.append(got)
        await asyncio.sleep(0.2)
        spied.append(await page.evaluate("document.documentElement.dataset.spy"))
        return spied, (x, y), await left_behind(page)
    spied, at, left = b.loop.run_until_complete(go())
    nothing = "|undefined,undefined,undefined,undefined,undefined"
    assert spied[0] == spied[2] == spied[4] == spied[6] == nothing, spied
    assert spied[1]["by"][0] == {"role": "textbox", "name": "Secret", "exact": True}, spied[1]
    assert set(spied[3]) == {"png", "scale", "w", "h"} and spied[5] == {"x": at[0], "y": at[1]}
    assert left == ["", ""], left


def test_pick_a_place_over_a_frame_from_another_site_in_firefox(b):
    # As in Chromium (test_pick_a_place_over_a_frame_from_another_site), read from the page rather than its globals,
    # which a Firefox sandbox doesn't see.
    style = "document.getElementById('xpay').getAttribute('style')"

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/xsite")
        await page.wait_for_load_state("load")
        frame = next(f for f in page.frames if f.name == "xpay")
        btn = await frame.locator("#pay-btn").bounding_box()
        x, y = round(btn["x"] + 10), round(btn["y"] + 8)
        task = asyncio.ensure_future(record.pick_point(b.ctx, "keys", 20))
        await asyncio.sleep(0.8)
        await page.mouse.move(x - 10, y)
        await page.mouse.move(x, y)
        await page.keyboard.down("Meta")
        await page.keyboard.down("Shift")
        keyed = await asyncio.wait_for(task, 20)
        await page.keyboard.up("Shift")
        await page.keyboard.up("Meta")
        task = asyncio.ensure_future(record.pick_point(b.ctx, "click", 20))
        await asyncio.sleep(0.8)
        await page.mouse.move(x - 4, y)
        await page.mouse.click(x, y)
        clicked = await asyncio.wait_for(task, 20)
        await asyncio.sleep(1.8)                         # the swallowed click's delayed clean-up
        during = await frame.locator("#paid").inner_text()
        styled = await page.evaluate(style)
        await page.mouse.click(x, y)                     # once picked, the frame gets presses again
        await asyncio.sleep(0.3)
        return keyed, clicked, (x, y), during, styled, await frame.locator("#paid").inner_text(), await left_behind(page)
    keyed, clicked, at, during, styled, after, left = b.loop.run_until_complete(go())
    assert keyed == clicked == {"x": at[0], "y": at[1]}, (keyed, clicked, at)
    assert during == "" and styled is None, "the picking click never reached the frame, and its style is put back"
    assert after.startswith("paid real") and left == ["", ""], (after, left)


# ---- dom.Dom in Firefox: our world is Playwright's sandbox there ----

@pytest.mark.parametrize("engine", ["chromium", "firefox"])
def test_a_script_step_that_takes_the_page_elsewhere_ends_without_a_result_in_both_engines(b, engine):
    # The script sends the tab to another address and waits: its document goes, and with it the script. The run says
    # so (dom.PageChanged) and the run goes on, Firefox too: neither fails the step ("Execution context was destroyed",
    # "Inspected target navigated or closed") nor runs the script again in the next page.
    from test_actions import Browser as Chromium
    br = b if engine == "firefox" else Chromium()
    try:
        result, values, events = br.run([st("goto", url=br.base + "/rec"),
                                         st("js", code="sessionStorage.ran = +(sessionStorage.ran || 0) + 1; location.href = '/recmore'; await new Promise((r) => setTimeout(r, 4000)); return 1", into="out"),
                                         st("wait_url", op="contains", value="/recmore"), st("js", code="return [location.pathname, sessionStorage.ran]", into="here")])
    finally:
        if br is not b:
            br.close()
    ok(result)
    assert values.get("here") == ["/recmore", "1"] and values.get("out") is None, "run once, and no result: " + repr(values)
    assert any("changed while the script ran" in str(e.get("message") or e.get("text") or "") for e in events), events


# The AI's look at the page, in Firefox (Playwright's sandbox is Masq's world there).
from test_look import test_a_field_shown_as_text_after_it_was_a_password_stays_secret  # noqa: E402,F401


def test_asking_whether_a_tab_is_showing_is_never_the_pages_to_see(b):
    # record._showing asks Firefox's document.visibilityState with page.evaluate, which AliasMode Firefox runs in
    # Playwright's sandbox. A page that watches (and lies about) visibilityState in its own world sees no read, and
    # its lie isn't what Masq is told.
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(b.base + "/rec")
        await page.add_script_tag(content="Object.defineProperty(document, 'visibilityState', { configurable: true, get() {"
                                          " document.documentElement.dataset.read = (+(document.documentElement.dataset.read || 0) + 1) + '';"
                                          " return 'prerender'; } });")
        await page.bring_to_front()
        showing = await record._showing(b.ctx, page)
        read = await page.locator("html").get_attribute("data-read")
        await page.add_script_tag(content="document.documentElement.dataset.mine = document.visibilityState;")   # the trap works
        return showing, read, await page.locator("html").get_attribute("data-read"), await page.locator("html").get_attribute("data-mine")
    showing, read, read_by_page, mine = b.loop.run_until_complete(go())
    assert showing is True, "the browser's own answer, not the page's"
    assert read is None, "the page saw Masq ask"
    assert (read_by_page, mine) == ("1", "prerender"), "the page's own read goes through its trap"
