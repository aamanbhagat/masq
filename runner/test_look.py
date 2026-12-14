"""look.py: what the AI flow maker is told about the tab in front, read without the page being touched."""
import asyncio
import base64

import look
from test_actions import b  # noqa: F401  (the shared browser fixture)


def test_the_ai_is_told_the_elements_with_ways_to_find_them_the_text_and_a_picture(b):
    async def go():
        page = await b.ctx.new_page()
        await page.goto(b.base + "/")
        await page.locator("#pw").fill("hunter2")
        try:
            got = await look.look(b.ctx, b.engine, shot=True)
            return got, await page.locator("#how").inner_text() if await page.locator("#how").count() else ""
        finally:
            await page.close()
    got, seen = b.loop.run_until_complete(go())
    assert got["url"].endswith("/") and got["title"]
    assert any(t["front"] and t["url"] == got["url"] for t in got["tabs"])
    names = [i["target"].get("name", "") for i in got["items"]]
    email = next(i for i in got["items"] if i.get("field") and "Email" in i["target"].get("name", ""))
    assert {"label": "Email", "exact": True} in email["target"]["by"], email
    pw = next(i for i in got["items"] if i.get("secret"))
    assert "value" not in pw, "a password's value is never read out"
    assert any(i.get("role") == "button" and "Sign in" in i["target"].get("name", "") for i in got["items"]), names
    country = next(i for i in got["items"] if i["tag"] == "select")
    assert "Portugal" in country["options"]
    assert all(len(i["box"]) == 4 for i in got["items"])
    assert "Sign in" in got["text"] or "Email" in got["text"]
    jpeg = base64.b64decode(got["shot"])
    assert jpeg[:2] == b"\xff\xd8", "a JPEG"
    assert "fake" not in seen, "looking sends the page no event"


def test_an_ask_ai_step_in_a_run_shows_claude_the_page(b, monkeypatch):
    import json

    import pytest
    anthropic = pytest.importorskip("anthropic")
    from test_actions import ok, st
    from test_ai_step import FakeClient, text_message

    monkeypatch.setattr(anthropic, "AsyncAnthropic", FakeClient)
    FakeClient.calls, FakeClient.reply = [], text_message('{"answer": "Sign in"}')
    result, values, events = b.run([st("goto", url=b.base + "/"),
                                    st("ai", prompt="Which button signs in?", look="both", answer="pick", options="Sign in, Register", into="button")],
                                   ai={"key": "sk-ant-in-a-run", "model": "claude-opus-5-5"})
    ok(result)
    assert values["button"] == "Sign in"
    content = FakeClient.calls[0]["messages"][0]["content"]
    assert content[0]["type"] == "image" and "Email" in content[1]["text"] and content[2]["text"] == "Which button signs in?"
    assert FakeClient.calls[0]["extra_body"]["output_config"]["format"]["schema"]["properties"]["answer"]["enum"] == ["Sign in", "Register"]
    assert "sk-ant-in-a-run" not in json.dumps(events)
