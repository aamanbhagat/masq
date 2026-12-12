"""Both recorders in AliasMode Firefox (hidden), which has no CDP: the capture runs in Playwright's sandbox of each
frame and is read by a waiting call. The tests are the Chromium ones (test_record.py, test_adaptive.py), run here
with a Firefox browser, plus what is Firefox's own: nothing the recorder adds is the page's."""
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
