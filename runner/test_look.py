"""look.py: what the AI flow maker is told about the tab in front, read without the page being touched."""
import asyncio
import base64

import pytest

import look
from test_actions import _engine_installed, b  # noqa: F401  (the shared browser fixture)

pytestmark = pytest.mark.skipif(not _engine_installed(), reason="AliasMode Chromium isn't installed")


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


def test_a_field_shown_as_text_after_it_was_a_password_stays_secret(b):
    # A flow types a secret, then presses the page's "show" button, which turns the field into a text field; then the
    # AI looks. The field stays a secret: Masq saw it as a password field, though nothing in its name says so.
    from test_actions import ok, st
    ok(b.run([st("goto", url=b.base + "/reveal"), st("type", target="#phrase", text="hunter2"), st("type", target="#nick", text="bob"),
              st("click", target="#reveal")])[0])

    async def go():
        page = b.ctx.pages[-1]
        assert await page.locator("#phrase").get_attribute("type") == "text"
        return await look.look(b.ctx, b.engine, shot=False)
    got = b.loop.run_until_complete(go())
    phrase = next(i for i in got["items"] if i["tag"] == "input" and "phrase" in i["target"]["name"])
    nick = next(i for i in got["items"] if i["tag"] == "input" and "Nickname" in i["target"]["name"])
    assert phrase.get("secret") and "value" not in phrase, phrase
    assert nick.get("value") == "bob" and not nick.get("secret"), nick
    assert "hunter2" not in str(got)


def test_a_field_named_for_a_password_is_secret_whatever_its_type(b):
    async def go():
        page = await b.ctx.new_page()
        await page.set_content('<input id="pw" type="text" placeholder="Password" value="hunter2"> <input id="pin" aria-label="PIN" value="1234"> <input id="zip" aria-label="PIN code" value="110001">')
        try:
            return await look.look(b.ctx, b.engine, shot=False)
        finally:
            await page.close()
    got = b.loop.run_until_complete(go())
    fields = [i for i in got["items"] if i["tag"] == "input"]
    postal = next(i for i in fields if "PIN code" in i["target"]["name"])   # India's postal code, not a secret
    assert postal.get("value") == "110001" and not postal.get("secret"), postal
    secret = [i for i in fields if i is not postal]
    assert len(secret) == 2 and all(i.get("secret") and "value" not in i for i in secret), fields


def test_a_tab_whose_title_cant_be_read_doesnt_fail_the_look(b):
    async def go():
        page = await b.ctx.new_page()
        await page.goto(b.base + "/")

        async def loading():
            raise RuntimeError("Execution context was destroyed, most likely because of a navigation")
        page.title = loading                 # a page in the middle of loading
        try:
            return await look.look(b.ctx, b.engine, shot=False)
        finally:
            del page.title
            await page.close()
    got = b.loop.run_until_complete(go())
    assert got["title"] == "" and got["items"] and got["url"].endswith("/")
