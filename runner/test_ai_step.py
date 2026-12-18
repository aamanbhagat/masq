"""The Ask AI step (ai_step.py): the request it builds, how it reads the answer, and a whole step with Claude stood in
for by a fake client (no request leaves the computer)."""
import asyncio
import json
from types import SimpleNamespace

import pytest

import ai_step
import flow
from flow import FlowError, Run


def text_message(text, stop="end_turn"):
    return SimpleNamespace(stop_reason=stop, stop_details=None, content=[SimpleNamespace(type="text", text=text)])


@pytest.mark.parametrize("kind, fields, options, inner", [
    ("fields", ["name", "price"], [], {"type": "object", "properties": {"name": {"type": "string"}, "price": {"type": "string"}},
                                       "required": ["name", "price"], "additionalProperties": False}),
    ("yesno", [], [], {"type": "boolean"}),
    ("number", [], [], {"type": "number"}),
    ("pick", [], ["a", "b"], {"type": "string", "enum": ["a", "b"]}),
    ("list", [], [], {"type": "array", "items": {"type": "string"}}),
])
def test_each_kind_of_answer_has_its_schema(kind, fields, options, inner):
    got = ai_step.answer_schema(kind, fields, options)
    assert got == {"type": "object", "properties": {"answer": inner}, "required": ["answer"], "additionalProperties": False}


def test_text_needs_no_schema_and_missing_names_are_an_error():
    assert ai_step.answer_schema("text", [], []) is None
    with pytest.raises(FlowError, match="names of the values"):
        ai_step.answer_schema("fields", [], [])
    with pytest.raises(FlowError, match="choices"):
        ai_step.answer_schema("pick", [], [])


def test_the_request_uses_the_steps_model_then_the_settings_and_asks_for_fallbacks_where_they_exist():
    cfg = {"key": "sk-ant-x", "model": "claude-sonnet-5-5"}
    r = ai_step.request(cfg, {"answer": "yesno"}, "In stock?", None)
    assert r["model"] == "claude-sonnet-5-5"
    assert r["extra_body"]["fallbacks"] == "default" and r["extra_headers"]["anthropic-beta"] == "server-side-fallback-2026-07-01"
    assert r["extra_body"]["output_config"]["format"]["type"] == "json_schema"
    assert r["extra_body"]["output_config"]["effort"] == "medium"
    assert r["messages"] == [{"role": "user", "content": [{"type": "text", "text": "In stock?"}]}]
    haiku = ai_step.request(cfg, {"model": "claude-haiku-5-5", "think": "low"}, "Hi", None)
    assert haiku["model"] == "claude-haiku-5-5" and "fallbacks" not in haiku["extra_body"] and "extra_headers" not in haiku
    assert haiku["extra_body"]["output_config"] == {"effort": "low"}     # plain text: no format
    assert ai_step.request({"key": "k"}, {}, "Hi", None)["model"] == ai_step.DEFAULT_MODEL


def test_the_page_goes_before_the_question_picture_first():
    page = {"url": "https://shop.test/p", "title": "Shoe", "text": "Only 2 left", "shot": "QUJD"}
    content = ai_step.request({"key": "k"}, {}, "How many left?", page)["messages"][0]["content"]
    assert [c["type"] for c in content] == ["image", "text", "text"]
    assert content[0]["source"] == {"type": "base64", "media_type": "image/jpeg", "data": "QUJD"}
    assert "Only 2 left" in content[1]["text"] and "https://shop.test/p" in content[1]["text"]
    assert content[2]["text"] == "How many left?"


def test_answers_are_read_by_kind():
    assert ai_step.read_answer(text_message("  hello "), "text") == "hello"
    assert ai_step.read_answer(text_message(json.dumps({"answer": {"name": "A", "price": "3"}})), "fields") == {"name": "A", "price": "3"}
    assert ai_step.read_answer(text_message('{"answer": true}'), "yesno") is True
    assert ai_step.read_answer(text_message('{"answer": "12.5"}'), "number") == 12.5
    with pytest.raises(FlowError, match="form asked for"):
        ai_step.read_answer(text_message("not json"), "list")
    with pytest.raises(FlowError, match="cut off"):
        ai_step.read_answer(text_message('{"answer": ', stop="max_tokens"), "list")
    refused = SimpleNamespace(stop_reason="refusal", stop_details=SimpleNamespace(explanation="Not this."), content=[])
    with pytest.raises(FlowError, match="declined to answer this. Not this."):
        ai_step.read_answer(refused, "text")


def test_another_ai_s_answer_is_held_to_the_kind_asked_for():
    def got(answer, kind, **kw):
        return ai_step.value_of({"answer": answer}, "", kind, "Fake", **kw)
    assert got("No", "yesno") is False and got("yes", "yesno") is True and got(False, "yesno") is False and got(1, "yesno") is True
    assert got("RED", "pick", options=["red", "blue"]) == "red"
    assert got(["a", 2], "list") == ["a", "2"]
    assert got({"name": "A", "price": "3"}, "fields", fields=["name", "price"]) == {"name": "A", "price": "3"}
    for answer, kind, kw in (("maybe", "yesno", {}), ("green", "pick", {"options": ["red", "blue"]}), ("a, b", "list", {}),
                             ({"name": "A"}, "fields", {"fields": ["name", "price"]}), ("A", "fields", {"fields": ["name"]})):
        with pytest.raises(FlowError, match="Fake's answer wasn't in the form asked for"):
            got(answer, kind, **kw)


class FakeClient:
    """Stands in for anthropic.AsyncAnthropic: records the request and answers with `reply`."""
    calls: list = []
    reply = text_message("{}")

    def __init__(self, **kw):
        FakeClient.made = kw
        self.messages = SimpleNamespace(create=self.create)

    async def create(self, **kw):
        FakeClient.calls.append(kw)
        return FakeClient.reply

    async def close(self):
        pass


def ai_run(p, ai):
    step = {"id": "s1", "type": "ai", "p": p}
    events = []
    r = Run({"id": "f", "name": "F", "steps": [step]}, handlers={**flow.CORE, **ai_step.HANDLERS}, emit=events.append, values={}, flows={},
            world=SimpleNamespace(ai=ai, ctx=None, run_stopping=lambda: False), secrets=[ai["key"]] if ai else [])
    result = asyncio.run(r.run())
    return result, r.scope.values, events


def test_a_whole_step_saves_the_answer_and_never_logs_the_key(monkeypatch):
    anthropic = pytest.importorskip("anthropic")
    monkeypatch.setattr(anthropic, "AsyncAnthropic", FakeClient)
    FakeClient.calls, FakeClient.reply = [], text_message('{"answer": ["red", "blue"]}')
    result, values, events = ai_run({"prompt": "Colours?", "answer": "list", "into": "colours", "look": "none"},
                                    {"key": "sk-ant-secret-123", "model": "claude-opus-5-5"})
    assert result["status"] == "ok", result
    assert values["colours"] == ["red", "blue"]
    assert FakeClient.made["api_key"] == "sk-ant-secret-123"
    assert FakeClient.calls[0]["model"] == "claude-opus-5-5"
    assert "sk-ant-secret-123" not in json.dumps(events)


def test_without_a_key_the_step_says_where_to_add_one():
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a"}, None)
    assert result["status"] == "failed" and "Settings → AI" in result["error"]["message"]


def test_a_refused_key_fails_the_step_plainly(monkeypatch):
    anthropic = pytest.importorskip("anthropic")
    import httpx

    class Refuses(FakeClient):
        async def create(self, **kw):
            req = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
            raise anthropic.AuthenticationError("bad key", response=httpx.Response(401, request=req), body={"error": {"message": "invalid x-api-key"}})

    monkeypatch.setattr(anthropic, "AsyncAnthropic", Refuses)
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a", "look": "none"}, {"key": "sk-ant-x"})
    assert result["status"] == "failed" and "didn't accept the API key" in result["error"]["message"]


def test_the_catalog_has_the_step():
    spec = flow.catalog()["ai"]
    assert spec["group"] == "ai" and [f["key"] for f in spec["fields"]][:3] == ["prompt", "look", "answer"]
    # The checker asks for the names only when the answer is named values.
    problems = flow.check({"steps": [{"id": "a", "type": "ai", "p": {"prompt": "x", "into": "v", "answer": "fields"}}]})
    assert [p["message"] for p in problems] == ["Ask AI: Values to give back is empty."]
    assert flow.check({"steps": [{"id": "a", "type": "ai", "p": {"prompt": "x", "into": "v"}}]}) == []



def fake_anthropic(monkeypatch):
    """A stand-in `anthropic` module (the real one need not be installed). Its client answers each request with the
    next item put in `queue`, raising it when it is an exception. Returns the module, the requests made and the queue."""
    import sys
    import types

    mod = types.ModuleType("anthropic")

    class APIStatusError(Exception):
        def __init__(self, message, status_code, body=None):
            super().__init__(message)
            self.status_code, self.body = status_code, body

    for name in ("BadRequestError", "AuthenticationError", "PermissionDeniedError", "RateLimitError"):
        setattr(mod, name, type(name, (APIStatusError,), {}))
    mod.APIStatusError = APIStatusError
    mod.APIConnectionError = type("APIConnectionError", (Exception,), {})
    calls, queue = [], []

    class Client:
        def __init__(self, **kw):
            self.messages = SimpleNamespace(create=self.create)

        async def create(self, **kw):
            calls.append(kw)
            got = queue.pop(0)
            if isinstance(got, Exception):
                raise got
            return got

        async def close(self):
            pass

    mod.AsyncAnthropic = Client
    monkeypatch.setitem(sys.modules, "anthropic", mod)
    return mod, calls, queue


def body(message):
    return {"type": "error", "error": {"type": "invalid_request_error", "message": message}}


def test_names_and_choices_are_each_asked_for_once():
    r = ai_step.request({"key": "k"}, {"answer": "fields", "fields": "name, price, name,\nprice"}, "x", None)
    inner = r["extra_body"]["output_config"]["format"]["schema"]["properties"]["answer"]
    assert inner["required"] == ["name", "price"] and list(inner["properties"]) == ["name", "price"]
    r = ai_step.request({"key": "k"}, {"answer": "pick", "options": "yes, no, yes"}, "x", None)
    assert r["extra_body"]["output_config"]["format"]["schema"]["properties"]["answer"]["enum"] == ["yes", "no"]


def test_without_fallbacks_on_the_account_it_asks_once_more_without_them(monkeypatch):
    mod, calls, queue = fake_anthropic(monkeypatch)
    queue += [mod.BadRequestError("400", 400, body("fallbacks: Extra inputs are not permitted")), text_message('{"answer": true}')]
    result, values, _events = ai_run({"prompt": "In stock?", "answer": "yesno", "into": "ok", "look": "none"}, {"key": "sk-ant-x", "model": "claude-opus-5-5"})
    assert result["status"] == "ok", result
    assert values["ok"] is True
    assert "fallbacks" in calls[0]["extra_body"] and calls[0]["extra_headers"]["anthropic-beta"] == "server-side-fallback-2026-07-01"
    assert "fallbacks" not in calls[1]["extra_body"] and "extra_headers" not in calls[1]
    assert calls[1]["extra_body"]["output_config"]["format"]["type"] == "json_schema", "the rest of the request is the same"


def test_a_bad_request_without_fallbacks_is_not_asked_again(monkeypatch):
    mod, calls, queue = fake_anthropic(monkeypatch)
    queue.append(mod.BadRequestError("400", 400, body("messages: bad")))
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a", "look": "none", "model": "claude-haiku-5-5"}, {"key": "sk-ant-x"})
    assert len(calls) == 1
    assert result["status"] == "failed" and result["error"]["message"] == "Claude couldn't take this request: messages: bad"


@pytest.mark.parametrize("status, said", [
    (529, "Claude is overloaded just now. Try again in a few minutes."),
    (402, "The Claude account behind your API key is out of credit. Add credit at platform.claude.com."),
    (500, "Claude answered with an error (500): boom"),
])
def test_service_errors_in_plain_words(monkeypatch, status, said):
    mod, _calls, queue = fake_anthropic(monkeypatch)
    queue.append(mod.APIStatusError("x", status, body("boom")))
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a", "look": "none"}, {"key": "sk-ant-x"})
    assert result["status"] == "failed" and result["error"]["message"] == said


def test_a_key_that_may_not_use_the_model_or_has_no_credit_says_so(monkeypatch):
    mod, _calls, queue = fake_anthropic(monkeypatch)
    queue.append(mod.PermissionDeniedError("403", 403, body("not allowed")))
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a", "look": "none", "model": "claude-fable-5-2"}, {"key": "sk-ant-x"})
    assert result["error"]["message"] == "This API key can't use claude-fable-5-2: not allowed"
    queue += [mod.BadRequestError("400", 400, body("Your credit balance is too low to access the Anthropic API."))] * 2
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a", "look": "none"}, {"key": "sk-ant-x"})
    assert "out of credit" in result["error"]["message"]


def test_the_step_s_which_ai_picks_a_local_one_and_never_falls_back_online(monkeypatch):
    import llm
    asked = []

    async def fake_ask(conns, **kw):
        asked.append([c["id"] for c in conns])
        return llm.Answer(value={"answer": "blue"}, text='{"answer": "blue"}', conn_id=conns[0]["id"], name="Ollama", model="m", cost=None,
                          tokens_in=1, tokens_out=1, ms=1)

    monkeypatch.setattr(llm, "ask", fake_ask)
    ai = {"key": "sk-ant", "model": "claude-opus-5-5", "jobs": {"ask": "claude"}, "backup": ["claude"],
          "connections": [{"id": "c_00000002", "provider": "ollama", "name": "Ollama", "key": "", "model": "qwen", "style": "openai"}]}

    def go(p, settings=None):
        events = []
        r = Run({"id": "f", "name": "F", "settings": settings or {}, "steps": [{"id": "s1", "type": "ai", "p": p}]},
                handlers={**flow.CORE, **ai_step.HANDLERS}, emit=events.append, values={}, flows={},
                world=SimpleNamespace(ai=ai, ctx=None, run_stopping=lambda: False), secrets=["sk-ant"])
        return asyncio.run(r.run()), r.scope.values, events

    result, values, _ = go({"prompt": "Colour?", "answer": "text", "into": "c", "look": "none", "ai": "local"})
    assert result["status"] == "ok" and values["c"] == '{"answer": "blue"}' and asked == [["c_00000002"]]
    result, values, _ = go({"prompt": "Colour?", "answer": "text", "into": "c", "look": "none"}, {"ai": "local"})
    assert result["status"] == "ok" and asked[-1] == ["c_00000002"]           # the flow's choice
    ai["connections"] = []
    result, _, events = go({"prompt": "Colour?", "answer": "text", "into": "c", "look": "none", "ai": "local"})
    assert result["status"] != "ok" and "Add Ollama or LM Studio" in json.dumps(events) and len(asked) == 2
