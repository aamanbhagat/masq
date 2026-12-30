"""llm.py against a fake AI server on 127.0.0.1 that speaks both the Anthropic and the OpenAI style (no request
leaves the computer), and the Ask AI step on an AI that isn't Claude."""
import asyncio
import base64
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

import ai_step
import flow
import llm
from flow import Run

KEY = "sk-test-SECRETKEY1234567890"
KEY2 = "sk-other-SECRETKEY0987654321"


class Fake:
    """A local HTTP server; `reply(req)` → (status, json body). Every request is kept in `requests`."""

    def __init__(self, reply):
        self.reply = reply
        self.requests = []
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _answer(self, method):
                n = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(n) if n else b""
                req = {"method": method, "path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()},
                       "body": json.loads(raw) if raw else None}
                fake.requests.append(req)
                status, body = fake.reply(req)
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                self._answer("POST")

            def do_GET(self):
                self._answer("GET")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def posts(self):
        return [r for r in self.requests if r["method"] == "POST"]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def fake():
    made = []

    def make(reply):
        f = Fake(reply)
        made.append(f)
        return f

    yield make
    for f in made:
        f.close()


def oai(text, finish="stop", refusal=None, usage=(100, 20)):
    return {"model": "m1", "choices": [{"message": {"role": "assistant", "content": text, "refusal": refusal}, "finish_reason": finish}],
            "usage": {"prompt_tokens": usage[0], "completion_tokens": usage[1]}}


def ant(text, stop="end_turn", model="claude-sonnet-5-5", usage=(1000, 100), explanation=None):
    out = {"model": model, "content": [{"type": "text", "text": text}] if text else [], "stop_reason": stop,
           "usage": {"input_tokens": usage[0], "output_tokens": usage[1]}}
    if explanation:
        out["stop_details"] = {"type": "refusal", "category": None, "explanation": explanation}
    return out


def err(message, kind="invalid_request_error"):
    return {"error": {"message": message, "type": kind}}


def oconn(url, **kw):
    c = {"id": "c_1", "provider": "custom", "name": "Fake", "base_url": url, "style": "openai", "key": KEY, "model": "m1",
         "headers": {}, "price_in": 0, "price_out": 0, "json_mode": "", "vision": False}
    c.update(kw)
    return c


def aconn(url, **kw):
    c = {"id": "c_a", "provider": "anthropic", "name": "Claude", "base_url": url, "style": "anthropic", "key": KEY, "model": "claude-sonnet-5-5",
         "headers": {}, "price_in": 0, "price_out": 0, "json_mode": "schema", "vision": True}
    c.update(kw)
    return c


SCHEMA = {"type": "object", "properties": {"answer": {"type": "string"}}, "required": ["answer"], "additionalProperties": False}


def ask(conns, **kw):
    kw.setdefault("system", "Be brief.")
    kw.setdefault("parts", [{"type": "text", "text": "Hello?"}])
    return asyncio.run(llm.ask(conns, **kw))


# MARK: OpenAI style

def test_openai_style_plain_text(fake):
    f = fake(lambda r: (200, oai("Hi there <think>hmm</think>")))
    a = ask([oconn(f.url)])
    assert a.text == "Hi there" and a.value == "Hi there" and a.conn_id == "c_1" and a.model == "m1"
    assert a.tokens_in == 100 and a.tokens_out == 20 and a.cost is None      # no prices set
    r = f.posts()[0]
    assert r["path"] == "/chat/completions" and r["headers"]["authorization"] == f"Bearer {KEY}"
    assert r["body"]["messages"] == [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "Hello?"}]
    assert r["body"]["max_tokens"] == 2000 and r["body"]["reasoning_effort"] == "low" and "response_format" not in r["body"]


def test_openai_uses_max_completion_tokens_and_prices(fake):
    f = fake(lambda r: (200, oai("ok", usage=(1_000_000, 500_000))))
    a = ask([oconn(f.url, provider="openai", price_in=2, price_out=8)])
    assert "max_completion_tokens" in f.posts()[0]["body"] and "max_tokens" not in f.posts()[0]["body"]
    assert a.cost == pytest.approx(2 + 4)


def test_openai_json_schema_answer(fake):
    f = fake(lambda r: (200, oai('{"answer": "blue"}')))
    c = oconn(f.url)
    a = ask([c], schema=SCHEMA)
    assert a.value == {"answer": "blue"}
    rf = f.posts()[0]["body"]["response_format"]
    assert rf == {"type": "json_schema", "json_schema": {"name": "answer", "strict": True, "schema": SCHEMA}}
    assert c["json_mode"] == "schema"


def test_a_server_without_json_schema_gets_json_object_with_the_schema_in_the_prompt(fake):
    def reply(r):
        if (r["body"].get("response_format") or {}).get("type") == "json_schema":
            return 400, err("response_format json_schema is not supported by this model")
        return 200, oai('{"answer": "green"}')

    f = fake(reply)
    c = oconn(f.url)
    a = ask([c], schema=SCHEMA)
    assert a.value == {"answer": "green"} and c["json_mode"] == "object"
    second = f.posts()[1]["body"]
    assert second["response_format"] == {"type": "json_object"}
    assert json.dumps(SCHEMA) in second["messages"][0]["content"]
    ask([c], schema=SCHEMA)          # remembered: straight to json_object
    assert f.posts()[2]["body"]["response_format"] == {"type": "json_object"}


def test_a_text_only_server_answers_in_words_around_the_json(fake):
    def reply(r):
        if "response_format" in r["body"]:
            return 400, err("Unknown field: response_format")
        return 200, oai('Sure! Here it is:\n```json\n{"answer": "red"}\n```')

    f = fake(reply)
    f.reply = reply
    c = oconn(f.url)
    a = ask([c], schema=SCHEMA, effort="medium")
    assert a.value == {"answer": "red"} and c["json_mode"] == "text"
    assert "response_format" not in f.posts()[-1]["body"]


def test_the_answer_is_found_after_a_repeated_schema_in_a_list_and_after_thinking(fake):
    said = ['The schema is {"type": "object"}, so: {"answer": "blue"}', '[{"answer": "blue"}]', 'It is blue.\n</think>\n{"answer": "blue"}']
    f = fake(lambda req: (200, oai(said.pop(0))))
    for _ in range(3):
        assert ask([oconn(f.url, json_mode="text")], schema=SCHEMA).value == {"answer": "blue"}
    assert llm._strip_think("<think>it may be") == "" and llm._strip_think("<think>a</think>blue<think>b") == "blue"


def test_thinking_cut_off_inside_its_tags_is_asked_again_without_it(fake):
    def reply(req):
        if req["body"].get("reasoning_effort") == "none":
            return 200, oai("blue")
        return 200, oai("<think>Let me think about this for a long", finish="length")
    f = fake(reply)
    assert ask([oconn(f.url)], effort="medium").text == "blue" and len(f.posts()) == 2


def test_an_error_under_a_200_is_said_as_that_error(fake):
    f = fake(lambda req: (200, {"error": {"code": 429, "message": "Rate limit exceeded: free-models-per-day"}}))
    with pytest.raises(llm.AiError) as e:
        ask([oconn(f.url)])
    assert e.value.kind == "rate" and "too many requests" in str(e.value)
    f = fake(lambda req: (200, {"choices": [{"error": {"code": "server_error", "message": "upstream failed"}, "finish_reason": "error",
                                             "message": {"role": "assistant", "content": ""}}]}))
    with pytest.raises(llm.AiError) as e:
        ask([oconn(f.url)])
    assert e.value.kind == "network"


def test_a_key_that_cant_be_sent_fails_in_plain_words():
    conn = oconn("http://127.0.0.1:9/v1", key="sk-\u2026pasted")
    with pytest.raises(llm.AiError) as e:
        asyncio.run(llm.models(conn))
    assert "its models failed" in str(e.value) and "pasted" not in str(e.value)
    assert asyncio.run(llm.test(conn))["ok"] is False


def test_reasoning_effort_is_dropped_once_refused_and_then_left_out(fake):
    def reply(r):
        if "reasoning_effort" in r["body"]:
            return 400, err("Unrecognized request argument supplied: reasoning_effort")
        return 200, oai("fine")

    f = fake(reply)
    c = oconn(f.url)
    assert ask([c]).text == "fine"
    assert len(f.posts()) == 2 and c["_effort"] is False
    ask([c])
    assert "reasoning_effort" not in f.posts()[2]["body"] and len(f.posts()) == 3


def test_a_local_ai_answers_low_effort_without_thinking(fake):
    f = fake(lambda r: (200, oai('{"answer": "red"}')))
    ask([oconn(f.url, provider="ollama", key="")], schema=SCHEMA)
    ask([oconn(f.url, provider="lmstudio", key="")], schema=SCHEMA, effort="medium")
    ask([oconn(f.url)], schema=SCHEMA)
    assert [p["body"]["reasoning_effort"] for p in f.posts()] == ["none", "medium", "low"]


def test_an_answer_spent_all_on_thinking_is_asked_again_without_it(fake):
    def reply(r):
        if r["body"].get("reasoning_effort") == "none":
            return 200, oai('{"answer": "red"}')
        out = oai("", finish="length")
        out["choices"][0]["message"]["reasoning"] = "Let me think about this at length..."
        return 200, out

    f = fake(reply)
    c = oconn(f.url)
    assert ask([c], schema=SCHEMA, effort="medium").value == {"answer": "red"}
    assert [p["body"]["reasoning_effort"] for p in f.posts()] == ["medium", "none"] and c["_think_off"] is True
    ask([c], schema=SCHEMA, effort="medium")
    assert f.posts()[-1]["body"]["reasoning_effort"] == "none" and len(f.posts()) == 3


def test_pictures_can_be_kept_from_a_local_ai_only(fake):
    local = fake(lambda r: (429, err("busy")))
    online = fake(lambda r: (200, oai('{"answer": "red"}')))
    parts = [{"type": "image", "data": "QUJD"}, {"type": "text", "text": "Q"}]
    conns = [oconn(local.url, provider="ollama", key="", vision=True), oconn(online.url, id="c_2", vision=True)]
    assert ask(conns, schema=SCHEMA, parts=parts, local_pictures=False).value == {"answer": "red"}
    assert "image_url" not in json.dumps(local.posts()[0]["body"])
    assert "image_url" in json.dumps(online.posts()[0]["body"])


def test_pictures_go_only_to_an_ai_that_can_see(fake):
    f = fake(lambda r: (200, oai("ok")))
    parts = [{"type": "image", "data": "QUJD"}, {"type": "text", "text": "What is it?"}]
    ask([oconn(f.url, vision=False)], parts=parts)
    assert f.posts()[0]["body"]["messages"][1]["content"] == "What is it?"
    ask([oconn(f.url, vision=True)], parts=parts)
    assert f.posts()[1]["body"]["messages"][1]["content"] == [
        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,QUJD"}}, {"type": "text", "text": "What is it?"}]


# MARK: Anthropic style

def test_anthropic_style_request_and_claude_prices(fake):
    f = fake(lambda r: (200, ant('{"answer": "x"}')))
    a = ask([aconn(f.url)], schema=SCHEMA, parts=[{"type": "image", "data": "QUJD"}, {"type": "text", "text": "Q"}], effort="medium")
    r = f.posts()[0]
    assert r["path"] == "/v1/messages" and r["headers"]["x-api-key"] == KEY and r["headers"]["anthropic-version"] == "2023-06-01"
    assert r["body"]["output_config"] == {"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}}
    assert r["body"]["system"] == "Be brief." and "fallbacks" not in r["body"]      # not api.anthropic.com
    assert r["body"]["messages"][0]["content"][0] == {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": "QUJD"}}
    assert a.value == {"answer": "x"}
    assert a.cost == pytest.approx((1000 * 2 + 100 * 10) / 1_000_000)


def test_anthropic_style_without_a_claude_model_has_no_effort_and_no_price(fake):
    f = fake(lambda r: (200, ant("hello", model="other-model")))
    a = ask([aconn(f.url, model="other-model")])
    assert "output_config" not in f.posts()[0]["body"] and a.cost is None and a.text == "hello"


def test_claude_cost_counts_every_model_that_ran():
    usage = {"input_tokens": 10, "output_tokens": 10, "iterations": [
        {"type": "message", "model": "claude-opus-5-5", "input_tokens": 1000, "output_tokens": 0},
        {"type": "fallback_message", "model": "claude-opus-4-8", "input_tokens": 1000, "output_tokens": 100}]}
    assert llm.claude_cost("claude-opus-5-5", usage) == pytest.approx((1000 * 4 + 1000 * 5 + 100 * 25) / 1_000_000)
    assert llm.claude_cost("claude-unknown", {"input_tokens": 1_000_000, "output_tokens": 0}) == pytest.approx(4)


# MARK: The chain

def test_a_refused_key_moves_on_to_the_next_and_says_so_without_the_key(fake):
    bad = fake(lambda r: (401, err(f"Incorrect API key provided: {KEY}", "authentication_error")))
    good = fake(lambda r: (200, oai("from the backup")))
    lines = []
    a = ask([oconn(bad.url, name="OpenAI", model="gpt-x"), oconn(good.url, id="c_2", name="Gemini", key=KEY2)], log=lines.append)
    assert a.text == "from the backup" and a.conn_id == "c_2"
    assert len(lines) == 1 and "OpenAI (gpt-x) refused the key" in lines[0] and "Gemini (m1)" in lines[0]
    assert KEY not in lines[0] and "Hello?" not in lines[0]


def test_a_rate_limit_moves_on(fake):
    busy = fake(lambda r: (429, err("slow down")))
    good = fake(lambda r: (200, ant("ok")))
    assert ask([oconn(busy.url), aconn(good.url)]).text == "ok"


def test_an_outage_moves_on_and_an_unreachable_server_too(fake):
    down = fake(lambda r: (503, err("down")))
    good = fake(lambda r: (200, oai("ok")))
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    closed = f"http://127.0.0.1:{s.getsockname()[1]}"
    s.close()
    assert ask([oconn(down.url), oconn(closed, id="c_x"), oconn(good.url, id="c_2")]).conn_id == "c_2"
    with pytest.raises(llm.AiError) as e:
        ask([oconn(closed)])
    assert e.value.kind == "network" and "Couldn't reach Fake (m1)" in str(e.value)
    # Ollama on this computer that doesn't answer is most likely switched off: the message says where to turn it on.
    with pytest.raises(llm.AiError) as e:
        ask([oconn(closed, provider="ollama")])
    assert "Is Ollama on? Turn it on in Settings → AI" in str(e.value)


def test_a_refusal_moves_on_and_alone_is_an_error(fake):
    refuses = fake(lambda r: (200, ant("", stop="refusal", explanation="Not this.")))
    good = fake(lambda r: (200, oai("ok")))
    assert ask([aconn(refuses.url), oconn(good.url)]).text == "ok"
    with pytest.raises(llm.AiError) as e:
        ask([aconn(refuses.url)])
    assert e.value.kind == "refused" and "declined to answer this. Not this." in str(e.value)
    oai_refuses = fake(lambda r: (200, oai(None, refusal="I can't help with that.")))
    with pytest.raises(llm.AiError) as e:
        ask([oconn(oai_refuses.url)])
    assert e.value.kind == "refused"


def test_a_malformed_answer_is_a_format_error_and_moves_on(fake):
    broken = fake(lambda r: (200, oai('{"answer": ')))
    missing = fake(lambda r: (200, oai('{"other": 1}')))
    good = fake(lambda r: (200, oai('{"answer": "ok"}')))
    with pytest.raises(llm.AiError) as e:
        ask([oconn(broken.url)], schema=SCHEMA)
    assert e.value.kind == "format"
    a = ask([oconn(broken.url), oconn(missing.url, id="c_m"), oconn(good.url, id="c_2")], schema=SCHEMA)
    assert a.value == {"answer": "ok"}


def test_a_bad_request_does_not_move_on(fake):
    bad = fake(lambda r: (400, err(f"messages: too long; your key {KEY} was fine")))
    good = fake(lambda r: (200, oai("ok")))
    with pytest.raises(llm.AiError) as e:
        ask([aconn(bad.url, model="other"), oconn(good.url)])
    assert e.value.kind == "bad" and "too long" in str(e.value) and KEY not in str(e.value)
    assert good.requests == []


def test_out_of_credit_counts_as_a_key_problem(fake):
    broke = fake(lambda r: (400, err("Your credit balance is too low to access the Anthropic API.")))
    with pytest.raises(llm.AiError) as e:
        ask([aconn(broke.url, model="other")])
    assert e.value.kind == "auth" and "out of credit" in str(e.value)


def test_the_last_error_is_raised_and_an_empty_chain_is_none(fake):
    a = fake(lambda r: (401, err("no")))
    b = fake(lambda r: (429, err("busy")))
    with pytest.raises(llm.AiError) as e:
        ask([oconn(a.url), oconn(b.url, id="c_2")])
    assert e.value.kind == "rate" and e.value.conn_id == "c_2"
    with pytest.raises(llm.AiError) as e:
        ask([])
    assert e.value.kind == "none"


def test_keys_never_show_in_errors(fake):
    echo = fake(lambda r: (403, err(f"key {KEY} and header {r['headers'].get('x-gateway')} may not use this model")))
    with pytest.raises(llm.AiError) as e:
        ask([oconn(echo.url, headers={"x-gateway": "gw-SECRET-TOKEN-42"})])
    assert KEY not in str(e.value) and "gw-SECRET-TOKEN-42" not in str(e.value)
    assert llm.scrub("Bearer abcdefghijklmnop and AIzaSyA1234567890abcdefghijk") == "••• and •••"


def test_a_spent_budget_stops_before_the_call(fake):
    f = fake(lambda r: (200, oai("ok", usage=(1_000_000, 0))))
    budget = llm.Budget(0.5)
    c = oconn(f.url, price_in=1.0)
    ask([c], budget=budget)
    assert budget.spent == pytest.approx(1.0) and budget.left() == 0
    with pytest.raises(llm.AiError) as e:
        ask([c], budget=budget)
    assert e.value.kind == "budget" and len(f.posts()) == 1
    assert llm.Budget(0).left() is None


def test_failed_answers_that_cost_are_charged(fake):
    f = fake(lambda r: (200, oai("not json", usage=(1_000_000, 0))))
    budget = llm.Budget(10)
    with pytest.raises(llm.AiError):
        ask([oconn(f.url, price_in=1.0)], schema=SCHEMA, budget=budget)
    assert budget.spent == pytest.approx(1.0)


def test_chain_order_dedupe_and_unusable_ones():
    ai = {"key": "sk-ant-x", "model": "claude-haiku-5-5",
          "connections": [{"id": "c_1", "provider": "openai", "key": "k1", "model": "gpt"},
                          {"id": "c_2", "provider": "gemini", "key": "", "model": "g"},          # no key
                          {"id": "c_3", "provider": "ollama", "key": "", "model": "llama"},     # no key needed
                          {"id": "c_4", "provider": "mistral", "key": "k4", "model": ""}],      # no model
          "jobs": {"signup": "c_1", "ask": "", "persona": "c_9"},
          "backup": ["c_2", "c_3", "c_1", "claude", "c_4"]}
    assert [c["id"] for c in llm.chain(ai, "signup")] == ["c_1", "c_3", "claude"]
    assert [c["id"] for c in llm.chain(ai, "ask")] == ["claude", "c_3", "c_1"]
    assert [c["id"] for c in llm.chain(ai, "persona")] == ["c_3", "c_1", "claude"]
    assert llm.chain(ai, "ask")[0]["model"] == "claude-haiku-5-5"
    assert llm.chain(None, "ask") == [] and llm.chain({}, "ask") == []
    assert [c["id"] for c in llm.pick(ai, ["c_3", "c_2", "c_1"])] == ["c_3", "c_1"]


def test_the_legacy_shape_is_one_claude():
    got = llm.chain({"key": "sk-ant-x", "model": ""}, "ask")
    assert len(got) == 1
    c = got[0]
    assert c["id"] == "claude" and c["style"] == "anthropic" and c["model"] == "claude-opus-5-5" and c["vision"] is True
    assert c["base_url"] == "https://api.anthropic.com"
    assert llm.chain({"key": "", "model": "x"}, "ask") == []


def test_presets_cover_every_provider():
    for p in ("openai", "gemini", "xai", "deepseek", "mistral", "groq", "openrouter", "ollama", "lmstudio", "anthropic", "custom"):
        assert set(llm.PRESETS[p]) == {"name", "base_url", "style", "needs_key", "models_hint"}
    assert llm.PRESETS["anthropic"]["style"] == "anthropic" and not llm.PRESETS["ollama"]["needs_key"]


# MARK: Models and Test

def test_models_lists_sorted_ids(fake):
    f = fake(lambda r: (200, {"data": [{"id": "zeta"}, {"id": "models/alpha"}, {"id": "zeta"}]}))
    assert asyncio.run(llm.models(oconn(f.url))) == ["alpha", "zeta"]
    assert f.requests[0]["path"] == "/models" and f.requests[0]["headers"]["authorization"] == f"Bearer {KEY}"

    def pages(r):
        if "after_id" in r["path"]:
            return 200, {"data": [{"id": "claude-b"}], "has_more": False}
        return 200, {"data": [{"id": "claude-c"}, {"id": "claude-a"}], "has_more": True, "last_id": "claude-a"}

    g = fake(pages)
    assert asyncio.run(llm.models(aconn(g.url))) == ["claude-a", "claude-b", "claude-c"]
    assert g.requests[0]["path"].startswith("/v1/models") and g.requests[0]["headers"]["x-api-key"] == KEY


def test_models_error_hides_the_key(fake):
    f = fake(lambda r: (401, err(f"bad key {KEY}")))
    with pytest.raises(llm.AiError) as e:
        asyncio.run(llm.models(oconn(f.url)))
    assert e.value.kind == "auth" and KEY not in str(e.value)


def _test_server(digit_seen, json_way):
    """Answers like a model that sees `digit_seen` in any picture and takes JSON the `json_way` way."""
    def reply(r):
        if r["method"] == "GET":
            return 200, {"data": [{"id": "m2"}, {"id": "m1"}]}
        b = r["body"]
        user = b["messages"][-1]["content"]
        if isinstance(user, list) and any(p.get("type") == "image_url" for p in user):
            url = next(p for p in user if p.get("type") == "image_url")["image_url"]["url"]
            assert base64.b64decode(url.split(",", 1)[1])[:2] == b"\xff\xd8", "a real JPEG"
            return 200, oai(digit_seen)
        rf = (b.get("response_format") or {}).get("type")
        if rf and rf != json_way:
            return 400, err("response_format not supported")
        if rf or "JSON schema" in b["messages"][0]["content"]:
            return 200, oai('{"answer": "blue"}')
        return 200, oai("ready")
    return reply


def test_the_connection_test_finds_json_way_vision_and_models(fake, monkeypatch):
    pytest.importorskip("PIL")
    monkeypatch.setattr(llm.random, "choice", lambda s: "6")
    f = fake(_test_server("6", "json_object"))
    c = oconn(f.url)
    got = asyncio.run(llm.test(c))
    assert got["ok"] is True and got["error"] == "" and got["json_mode"] == "object" and got["vision"] is True
    assert got["models"] == ["m1", "m2"] and got["reply_ms"] >= 0
    assert c["json_mode"] == "" and c["vision"] is False, "the connection itself is left as it was"
    g = fake(_test_server("3", "none"))
    got = asyncio.run(llm.test(oconn(g.url)))
    assert got["ok"] and got["json_mode"] == "text" and got["vision"] is False


def test_the_connection_test_reports_a_refused_key(fake):
    f = fake(lambda r: (401, err(f"bad {KEY}")))
    got = asyncio.run(llm.test(oconn(f.url, name="OpenAI", model="gpt-x")))
    assert got["ok"] is False and "OpenAI (gpt-x) refused the key" in got["error"] and KEY not in json.dumps(got)


def test_the_picture_shows_a_digit():
    pytest.importorskip("PIL")
    from PIL import Image
    import io
    img = Image.open(io.BytesIO(base64.b64decode(llm.digit_picture("8"))))
    assert img.format == "JPEG" and img.size == (240, 240)
    gray = img.convert("L")
    pixels = gray.get_flattened_data() if hasattr(gray, "get_flattened_data") else gray.getdata()
    dark = sum(1 for p in pixels if p < 128)
    assert dark > 1000, "a big digit, not a speck"


def test_ask_once_for_the_oneshot(fake):
    f = fake(lambda r: (200, oai('{"answer": "fine"}', usage=(1000, 1000))))
    ai = {"connections": [oconn(f.url, provider="deepseek", price_in=1, price_out=1)], "jobs": {"persona": "c_1"}}
    got = asyncio.run(llm.ask_once({"ai": ai, "job": "persona", "system": "s", "prompt": "p", "schema": SCHEMA, "max_tokens": 300}))
    assert got["value"] == {"answer": "fine"} and got["provider"] == "deepseek" and got["model"] == "m1"
    assert got["cost"] == pytest.approx(0.002)
    assert f.posts()[0]["body"]["max_tokens"] == 300


# MARK: The Ask AI step on another AI

def ai_run(p, ai):
    step = {"id": "s1", "type": "ai", "p": p}
    events = []
    keys = [ai.get("key")] + [c.get("key") for c in ai.get("connections") or []]
    r = Run({"id": "f", "name": "F", "steps": [step]}, handlers={**flow.CORE, **ai_step.HANDLERS}, emit=events.append, values={}, flows={},
            world=type("W", (), {"ai": ai, "ctx": None, "run_stopping": lambda self: False})(), secrets=[k for k in keys if k])
    result = asyncio.run(r.run())
    return result, r.scope.values, events


def test_ask_ai_with_another_ai_goes_through_llm(fake):
    f = fake(lambda r: (200, oai('{"answer": 42}')))
    ai = {"key": "", "model": "", "connections": [oconn(f.url, name="OpenAI", model="gpt-x")], "jobs": {"ask": "c_1"}, "backup": []}
    result, values, events = ai_run({"prompt": "How many?", "answer": "number", "into": "n", "look": "none", "model": "claude-haiku-5-5"}, ai)
    assert result["status"] == "ok", result
    assert values["n"] == 42
    body = f.posts()[0]["body"]
    assert body["model"] == "gpt-x", "the step's own model is Claude's only"
    assert body["messages"][0]["content"].startswith(ai_step.SYSTEM)
    assert body["response_format"]["json_schema"]["schema"]["properties"]["answer"] == {"type": "number"}
    assert any("Asking OpenAI (gpt-x)" in json.dumps(e) for e in events)
    assert KEY not in json.dumps(events)


def test_ask_ai_on_another_ai_fails_in_plain_words(fake):
    f = fake(lambda r: (401, err("nope")))
    ai = {"connections": [oconn(f.url, name="OpenAI", model="gpt-x")], "jobs": {"ask": "c_1"}}
    result, _values, events = ai_run({"prompt": "Hi", "into": "a", "look": "none"}, ai)
    assert result["status"] == "failed"
    assert result["error"]["message"] == "OpenAI (gpt-x) refused the key. Check it in Settings → AI."
    assert KEY not in json.dumps(events)


def test_ask_ai_on_an_unfinished_connection_says_so():
    ai = {"connections": [{"id": "c_1", "provider": "openai", "name": "OpenAI", "key": "", "model": "gpt-x"}], "jobs": {"ask": "c_1"}}
    result, _values, _events = ai_run({"prompt": "Hi", "into": "a", "look": "none"}, ai)
    assert result["status"] == "failed" and "OpenAI (gpt-x), which has no key or model yet" in result["error"]["message"]


def test_a_claude_with_a_refused_key_hands_over_to_the_backup(fake, monkeypatch):
    from test_ai_step import fake_anthropic
    mod, calls, queue = fake_anthropic(monkeypatch)
    queue.append(mod.AuthenticationError("401", 401, {"error": {"message": "invalid x-api-key"}}))
    f = fake(lambda r: (200, oai("backup says hi")))
    ai = {"key": "sk-ant-x-123", "model": "claude-opus-5-5", "connections": [oconn(f.url, name="Gemini", model="g")],
          "jobs": {"ask": "claude"}, "backup": ["c_1"]}
    result, values, events = ai_run({"prompt": "Hi", "into": "a", "look": "none"}, ai)
    assert result["status"] == "ok", result
    assert values["a"] == "backup says hi" and len(calls) == 1
    assert any("Trying Gemini (g) instead" in json.dumps(e, ensure_ascii=False) for e in events)


# MARK: Which AI a flow step uses

def _ai():
    return {"key": "sk-ant", "model": "claude-opus-5-5",
            "connections": [{"id": "claude", "provider": "anthropic", "name": "Claude", "key": "sk-ant", "model": "claude-opus-5-5", "style": "anthropic"},
                            {"id": "c_00000001", "provider": "groq", "name": "Groq", "key": "gsk", "model": "llama", "style": "openai"},
                            {"id": "c_00000002", "provider": "ollama", "name": "Ollama", "key": "", "model": "qwen3.5:9b-16k", "style": "openai",
                             "base_url": "http://localhost:11434/v1"},
                            {"id": "c_00000003", "provider": "custom", "name": "Box", "key": "", "model": "m", "style": "openai",
                             "base_url": "http://127.0.0.1:8080/v1"},
                            {"id": "c_00000004", "provider": "lmstudio", "name": "LM", "key": "", "model": "", "style": "openai"}],
            "jobs": {"signup": "c_00000001", "ask": "claude"}, "backup": ["c_00000002", "claude"]}


def ids(conns):
    return [c["id"] for c in conns]


def test_local_and_online_choices_keep_to_their_kind():
    ai = _ai()
    assert ids(llm.for_step(ai, "signup", "")) == ["c_00000001", "c_00000002", "claude"]          # Settings → AI, as before
    assert ids(llm.for_step(ai, "signup", "local")) == ["c_00000002", "c_00000003"]              # never one online
    assert ids(llm.for_step(ai, "signup", "online")) == ["c_00000001", "claude"]
    assert ids(llm.for_step(ai, "ask", "online")) == ["claude", "c_00000001"]
    assert ids(llm.for_step(ai, "signup", "c_00000003")) == ["c_00000003", "c_00000002"]        # its kind's backups after it
    assert ids(llm.for_step(ai, "signup", "claude")) == ["claude", "c_00000001"]
    assert llm.for_step(ai, "signup", "c_00000004") == [] and llm.for_step(ai, "signup", "c_gone") == []
    assert [llm.is_local(c) for c in ai["connections"]] == [False, False, True, True, True]


def test_the_step_s_choice_then_the_flow_s_then_settings():
    assert llm.choice_of({"ai": "local"}, {"ai": "online"}) == "local"
    assert llm.choice_of({}, {"ai": "online"}) == "online"
    assert llm.choice_of({"ai": ""}, {"ai": "settings"}) == "" and llm.choice_of(None, None) == ""


def test_why_no_ai_was_found_in_plain_words():
    ai = {"key": "", "connections": [{"id": "c_00000004", "provider": "lmstudio", "name": "LM", "model": ""}]}
    assert llm.why_none(ai, "") is None
    assert "Add Ollama or LM Studio" in llm.why_none(ai, "local")
    assert "Add your Claude key" in llm.why_none(ai, "online")
    assert "was removed" in llm.why_none(ai, "c_gone")
    assert llm.why_none(ai, "c_00000004").startswith("LM")
