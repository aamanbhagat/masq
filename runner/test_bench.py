"""The bench as people meet it: one sitting has to yield a whole recording, however it gets back to us.
Pure checks first, then a person's full session walked through in a hidden browser."""
import asyncio
import gzip
import json
import urllib.request
from pathlib import Path

import bench
import humanscore as hs
from test_actions import b, pytestmark as needs_browser  # noqa: F401  (b is the shared hidden browser)

OLD = sorted((Path(__file__).parent / "fixtures" / "human").glob("*chromium*.json"))[0]


def session(parts=("point", "words", "scroll"), **more):
    """A tiny made-up recording: a second of each part, one key in each."""
    marks, events = [], []
    for i, name in enumerate(parts):
        marks.append({"t": i * 1000.0, "n": "task", "name": name})
        events.append({"t": i * 1000.0 + 500, "ts": i * 1000.0 + 498, "k": "kd", "key": "a", "code": "KeyA", "g": "w-4" if name == "words" else "f-a"})
    return {"v": 2, "mode": "human", "ua": "Mozilla/5.0 (Windows NT 10.0) Chrome/159.0.0.0 Safari/537.36", "marks": marks, "events": events, "frames": [], **more}


def test_the_longer_parts_are_left_out_of_scoring_and_old_recordings_are_untouched():
    cap = session()
    assert [name for name, _a, _b in hs.spans(cap)] == ["point", "words", "scroll"]
    kept = hs.drills(cap)
    assert [e["g"] for e in kept["events"]] == ["f-a", "f-a"] and [m["name"] for m in kept["marks"]] == ["point", "scroll"]
    old = json.loads(OLD.read_text())
    assert hs.drills(old) is old, "a recording with none of the longer parts is scored as it always was"


def test_a_summary_says_what_a_recording_lacks():
    old = bench.summary(json.loads(OLD.read_text()))
    assert old["ok"] and old["trials"] == 48 and old["keys"] > 200 and old["system"] == "macOS" and "older or short" in old["notes"][0]
    cut = bench.summary(session(complete=0, parts=("point", "words", "scroll"), who={"device": "mouse"}))
    assert not cut["ok"] and cut["keys_own_words"] == 1
    assert any(m.startswith("stopped before the end (the last part reached was scroll)") for m in cut["missing"])
    assert any("four questions" in m for m in cut["missing"]) and any(m.startswith("keys typed: 3") for m in cut["missing"])
    phone = bench.summary({**session(), "ua": "Mozilla/5.0 (iPhone) AppleWebKit Mobile Safari"})
    assert any("doesn't imitate" in m for m in phone["missing"])
    assert "MISSING" in bench.told(cut) and "ask them to do it again" in bench.told(cut)


def test_recordings_sent_back_as_files_are_taken_in(tmp_path):
    cap = session(label="P7K3Q", device="trackpad", sid="abc123", complete=1)
    plain, packed = tmp_path / "a.json", tmp_path / "b.json.gz"
    plain.write_text(json.dumps(cap))
    packed.write_bytes(gzip.compress(json.dumps({**cap, "sid": "zzz999"}).encode()))
    got = bench.add([str(plain), str(packed), str(plain)], into=tmp_path / "people")
    assert [Path(g["file"]).name for g in got] == ["P7K3Q-trackpad-abc123.json", "P7K3Q-trackpad-zzz999.json", "P7K3Q-trackpad-abc123.json"]
    assert len(list((tmp_path / "people").glob("*.json"))) == 2, "the same session sent twice is kept once"
    assert [p["sid"] for p in bench.people(tmp_path / "people")] == ["zzz999", "abc123"] or len(bench.people(tmp_path / "people")) == 2


def test_the_server_keeps_what_was_done_if_the_tab_is_closed_early(tmp_path):
    server, port = bench.serve(0, captures=tmp_path)
    try:
        def post(query, cap):
            req = urllib.request.Request(f"http://127.0.0.1:{port}/capture?{query}", data=json.dumps(cap).encode(), method="POST")
            return urllib.request.urlopen(req, timeout=5).status
        assert post("mode=human&label=P1-mouse&sid=s1&part=1", session(complete=0)) == 204
        assert [p.name for p in tmp_path.iterdir()] == ["P1-mouse-s1.partial"]
        early = bench.people(tmp_path)
        assert len(early) == 1 and not early[0]["ok"], "listed, and marked as not whole"
        assert post("mode=human&label=P1-mouse&sid=s1", session(complete=1)) == 204
        assert [p.name for p in tmp_path.iterdir()] == ["P1-mouse-s1.json"], "the finished one replaces it"
    finally:
        server.shutdown()


# ---- a person's whole session, in a real (hidden) browser ------------------------------------------

async def _centre(page, sel):
    box = await page.locator(sel).bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


async def _drag(page, sel, dx=0.0, dy=0.0, to=None):
    await page.locator(sel).scroll_into_view_if_needed()
    x, y = await _centre(page, sel)
    tx, ty = (await _centre(page, to)) if to else (x + dx, y + dy)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(tx, ty, steps=120)
    await page.mouse.up()


async def _type(page, sel, text):
    await page.locator(sel).click()
    await page.keyboard.type(text)


async def _walk(page, short=False):
    """Does every task of a person's session, quickly. Returns nothing; the page saves or hands over the recording."""
    for q, v in (("device", "trackpad"), ("hand", "left"), ("keyboard", "laptop"), ("typing", "some")):
        await page.click(f'.ask[data-q="{q}"] button[data-v="{v}"]')
    await page.click("#go")
    while await page.evaluate("document.documentElement.dataset.task") == "point":
        await page.click("#target")
    await _type(page, "#f-name", "Marina")
    await _type(page, "#f-a", bench.LINE_A)
    if not short:
        await _type(page, "#f-b", bench.LINE_B)
        await _type(page, "#f-mail", "marina.k82@example.com")
        await _type(page, "#f-pass", "Tr4vel!2026x")
    await page.click("#type-next")
    if not short:
        assert await page.locator("#words-next").is_disabled()
        for n in (1, 2, 3):
            await _type(page, f"#w-{n}", await page.inner_text(f"#cw-{n}"))
        await _type(page, "#w-4", "I fill the kettle and switch it on. When it boils I pour the water over a tea bag and wait a few minutes.")
        await _type(page, "#w-5", "Rain is water that falls from the clouds when they get too heavy. It makes the plants grow and fills the rivers.")
        await page.click("#words-next")
    await page.mouse.move(600, 400)
    for _ in range(8):
        await page.mouse.wheel(0, 900)
        await asyncio.sleep(0.05)
    await page.click("#scroll-goal")
    if short:
        return
    assert await page.locator("#read-next").is_disabled()
    await page.mouse.move(500, 300, steps=300)
    for _ in range(6):
        await page.mouse.wheel(0, 700)
        await asyncio.sleep(0.05)
    await page.locator("#comments").hover()
    await page.mouse.wheel(0, 400)                 # the box of comments scrolls by itself
    for name, value in (("q-lamp", "48"), ("q-open", "9"), ("q-days", "4")):
        await page.check(f'input[name="{name}"][value="{value}"]')
    await page.click("#read-next")
    await page.click('.card[data-n="Floor lamp"]')
    await page.click("#d-add")                      # the wrong one: sent back to look again
    assert "isn't the one" in await page.inner_text("#d-note")
    await page.click("#d-back")
    for name in ("Reading lamp", "Corner desk", "Wooden chair"):
        await page.click(f'.card[data-n="{name}"]')
        await page.click("#d-add")
    await _drag(page, "#handle", to="#zone")
    await _drag(page, "#card", to="#bin")
    await page.wait_for_function("document.documentElement.dataset.task === 'misc'")
    await page.hover("#menu > span")
    await page.click("#menu-item")
    await page.dblclick("#dbl")
    await page.select_option("#sel", "Portugal")
    await page.check("#chk")
    await page.click("#finish")
    assert await page.locator("#more-finish").is_disabled()
    await _drag(page, "#fine-h", dx=432 * 0.70)
    assert 68 <= int(await page.inner_text("#fine-v")) <= 72
    await _drag(page, "#row-c", dy=-110)
    assert (await page.locator("#rows .rowi").first.inner_text()) == "Cherry"
    for n in (1, 2, 3):
        await page.dblclick(f'.tile[data-t="{n}"]')
    for pick in ("rename", "delete"):
        await page.click("#rc", button="right")
        await page.click(f'#ctx a[data-i="{pick}"]')
    for seconds in (2.0, 1.4):
        await page.locator("#holder").scroll_into_view_if_needed()
        await page.mouse.move(*await _centre(page, "#holder"))
        await page.mouse.down()
        await asyncio.sleep(seconds)
        await page.mouse.up()
        await asyncio.sleep(0.1)
    await page.click('a.cant[data-skip="paste"]')   # something a person may not manage: left out, and said so
    for x in (200, 900, 300, 800):
        await page.mouse.move(x, 300, steps=320)
    await page.click("#more-finish")


@needs_browser
def test_one_sitting_gives_a_whole_recording(b, tmp_path):
    async def go():
        server, port = bench.serve(0, captures=tmp_path)
        page = await b.ctx.new_page()
        try:
            await page.goto(f"http://127.0.0.1:{port}/")           # opened bare: a person's session, nothing to add to the address
            assert await page.locator("#go").is_disabled() and not await page.locator("#start").is_visible()
            await _walk(page)
            await page.wait_for_function("document.getElementById('saved').textContent.startsWith('Saved')", timeout=15000)
        finally:
            await page.close()
            server.shutdown()
        return [p.name for p in tmp_path.iterdir()]
    files = b.loop.run_until_complete(asyncio.wait_for(go(), 240))
    assert len(files) == 1 and files[0].endswith(".json") and "trackpad" in files[0], files
    cap = bench.load(tmp_path / files[0])
    s = bench.summary(cap)
    assert s["ok"], bench.told(s)
    assert s["who"] == {"device": "trackpad", "hand": "left", "keyboard": "laptop", "typing": "some"} and s["skipped"] == ["paste"]
    assert list(s["parts"]) == ["point", "type", "words", "scroll", "read", "shop", "drag", "misc", "more", "done"]
    assert s["trials"] == 48 and s["keys"] > 600 and s["keys_own_words"] > 200 and s["long_presses"] == 2 and s["right_clicks"] == 2
    assert s["double_clicks"] == 4 and s["drags"] == 4 and s["wheel_steps"] > 10
    assert cap["v"] == 2 and cap["complete"] == 1 and cap["env"]["platform"] and cap["env"]["clock"] > 0
    kinds = {e["k"] for e in cap["events"]}
    assert {"se", "cm", "rs"} - kinds <= {"rs"} and any(e["k"] == "sc" and e.get("el") == "comments" for e in cap["events"]), "a box's own scrolling is recorded"
    picked = [(m["n"], m.get("ok")) for m in cap["marks"] if m["n"] == "picked"]
    assert picked == [("picked", 0), ("picked", 1), ("picked", 1), ("picked", 1)]
    drills = hs.drills(cap)
    assert not any(e.get("g") in ("w-1", "w-4", "holder", "rc") for e in drills["events"]) and len(drills["events"]) < len(cap["events"])
    assert hs.features(cap)["trials"] == 48, "the drills are scored as before"


@needs_browser
def test_opened_as_a_file_it_hands_the_recording_over(b, tmp_path):
    """Sent to someone as a file, with no bench server behind it, the page gives them one file to send back."""
    async def go():
        page = await b.ctx.new_page()
        try:
            await page.goto(bench.PAGE.as_uri() + "?short=1")
            assert "one file to send back" in await page.inner_text("#where")
            async with page.expect_download(timeout=60000) as got:
                await _walk(page, short=True)
            download = await got.value
            path = tmp_path / download.suggested_filename
            await download.save_as(str(path))
            assert "send that file" in await page.inner_text("#saved")
        finally:
            await page.close()
        return path
    path = b.loop.run_until_complete(asyncio.wait_for(go(), 120))
    assert path.name.startswith("masq-input-P") and "trackpad" in path.name
    took = bench.add([str(path)], into=tmp_path / "people")[0]
    assert took["device"] == "trackpad" and took["trials"] == 12 and took["who"]["hand"] == "left"
    assert "older or short" in took["notes"][0]
