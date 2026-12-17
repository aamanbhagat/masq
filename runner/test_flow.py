import asyncio
import json
import time

import pytest

import flow
from flow import ExprError, FlowError, Run, evaluate, render


def val(src, **v):
    def lookup(name):
        if name in v:
            return v[name]
        raise ExprError(f"There is no variable called {name}.")
    return evaluate(src, lookup)


# ---- expressions ----------------------------------------------------------------------------

@pytest.mark.parametrize("src, env, want", [
    ("1 + 2 * 3", {}, 7), ("(1 + 2) * 3", {}, 9), ("7 // 2", {}, 3), ("7 % 4", {}, 3), ("-x", {"x": 4}, -4),
    ("count + 1", {"count": "41"}, 42),                      # text read from a page works as a number
    ("'Total: ' + n", {"n": 3}, "Total: 3"), ("name + '!'", {"name": "Ana"}, "Ana!"),
    ("price * 1.2", {"price": "10"}, 12.0), ("'ab' * 3", {}, "ababab"),
    ("a > 3 and b != 'x'", {"a": "10", "b": "y"}, True), ("not done", {"done": "false"}, True),
    ("x or 'fallback'", {"x": ""}, "fallback"), ("'big' if n > 5 else 'small'", {"n": 9}, "big"),
    ("items[0].price * 2", {"items": [{"price": 4}]}, 8), ("items[-1]", {"items": [1, 2, 3]}, 3),
    ("row['name']", {"row": {"name": "Zed"}}, "Zed"), ("row.missing", {"row": {}}, None),
    ("text[0:3]", {"text": "abcdef"}, "abc"), ("'b' in 'abc'", {}, True), ("3 in [1, 2, 3]", {}, True),
    ("len(items)", {"items": [1, 2]}, 2), ("upper(trim('  hi '))", {}, "HI"),
    ("split('a,b,c', ',')", {}, ["a", "b", "c"]), ("join(['a', 'b'], '-')", {}, "a-b"),
    ("regex_extract('(\\\\d+) items', '12 items left')", {}, "12"), ("regex_test('^ab', 'abc')", {}, True),
    ("regex_replace('\\\\s+', 'a  b   c', ' ')", {}, "a b c"),
    ("round(3.14159, 2)", {}, 3.14), ("round(2.6)", {}, 3), ("max(3, '10', 2)", {}, 10), ("sum([1, '2', 3.5])", {}, 6.5),
    ("sort([3, '10', 2])", {}, [2, 3, "10"]), ("unique([1, 1, 2])", {}, [1, 2]), ("first([], 'none')", {}, "none"),
    ("range(3)", {}, [0, 1, 2]), ("get(o, 'a', 5)", {"o": {}}, 5), ("has(o, 'a')", {"o": {"a": 1}}, True),
    ('json_parse(\'{"a": [1, 2]}\').a[1]', {}, 2), ("format('{} of {}', 2, 5)", {}, "2 of 5"),
    ("url_part('https://shop.example.com/a?b=1', 'host')", {}, "shop.example.com"),
    ("format_date('2026-03-05', '%d.%m.%Y')", {}, "05.03.2026"), ("add_time('2026-03-05', days=2)", {}, "2026-03-07T00:00:00"),
    # A second's fraction of any length (Python 3.9 reads only 3 or 6 digits of it by itself).
    ("parse_date('2026-03-05T10:20:30.123456789Z')", {}, "2026-03-05T10:20:30+00:00"),
    ("parse_date('2026-03-05T10:20:30.5')", {}, "2026-03-05T10:20:30"),
    ("default('', 'x')", {}, "x"), ("is_empty([])", {}, True), ("true and null == none", {}, True),
    ("1 < 2 < 3", {}, True), ("{'a': 1}.a", {}, 1), ("number('1,234.5')", {}, 1234.5),
])
def test_expressions(src, env, want):
    assert val(src, **env) == want


@pytest.mark.parametrize("src", [
    "__import__('os')", "open('/etc/passwd')", "x.__class__", "().__class__.__bases__", "lambda: 1", "[i for i in range(3)]",
    "2 ** 9999", "exec('1')", "eval('1')", "getattr(x, 'y')", "x.upper()", "f'{x}'", "'a' * 999999999", "range(999999999)",
    "format('{0.__class__}', x)", "1 if", "a +",
])
def test_expressions_never_reach_python(src):
    with pytest.raises(ExprError):
        val(src, x="s")


def test_unknown_variable_and_bad_index_read_plainly():
    with pytest.raises(ExprError, match="no variable called total"):
        val("total + 1")
    with pytest.raises(ExprError, match="no item 5"):
        val("items[5]", items=[1])
    with pytest.raises(ExprError, match="Division by zero"):
        val("1 / 0")


def test_templates_keep_types_and_join_text():
    look = {"items": [1, 2], "n": 2, "name": "Ana"}.__getitem__
    assert render("{{ items }}", look) == [1, 2]
    assert render("{{ n + 1 }}", look) == 3
    assert render("Hi {{ name }}, {{ n }} new", look) == "Hi Ana, 2 new"
    assert render({"a": ["{{ name }}"], "b": 5}, look) == {"a": ["Ana"], "b": 5}
    assert render("no braces", look) == "no braces"
    assert flow.template_names("{{ a + len(b) }} and {{ c.d }}") == {"a", "b", "c"}


# ---- the executor ---------------------------------------------------------------------------

_n = 0


def st(type, _branches=None, **p):
    global _n
    _n += 1
    meta = {k[1:]: p.pop(k) for k in list(p) if k.startswith("_")}
    step = {"id": f"s{_n}", "type": type, "p": p, **meta}
    if _branches is not None:
        step["branches"] = _branches
    return step


def br(k, steps, **kw):
    return {"k": k, "steps": steps, **kw}


def rows(*r, any=False):
    return {"any": any, "rows": [{"left": a, "op": op, "right": b} for a, op, b in r]}


def run(steps, values=None, flows=None, **kw):
    events = []
    r = Run({"id": "main", "name": "Main", "steps": steps, **kw.pop("flow", {})}, handlers=flow.CORE, emit=events.append,
            values=values or {}, flows=flows or {}, **kw)
    result = asyncio.run(r.run())
    return result, r.scope.values, events


def test_if_elif_else_and_condition_groups():
    def pick(n):
        steps = [st("if", [br("then", [st("set", name="r", value="small")], cond=rows(("{{ n }}", "lt", "5"))),
                           br("elif", [st("set", name="r", value="mid")], cond=rows(("{{ n }}", "lt", "50"), ("{{ n }}", "eq", "7"), any=True)),
                           br("else", [st("set", name="r", value="big")])])]
        return run(steps, {"n": n})[1]["r"]
    assert [pick(1), pick(20), pick(99)] == ["small", "mid", "big"]
    nested = {"rows": [{"left": "{{ a }}", "op": "eq", "right": "1"}, {"any": True, "rows": [{"left": "{{ b }}", "op": "eq", "right": "2"}, {"left": "{{ b }}", "op": "eq", "right": "3"}]}]}
    steps = [st("if", [br("then", [st("set", name="r", value="yes")], cond=nested), br("else", [st("set", name="r", value="no")])])]
    assert run(steps, {"a": 1, "b": 3})[1]["r"] == "yes" and run(steps, {"a": 1, "b": 4})[1]["r"] == "no"


def test_switch():
    steps = [st("switch", [br("case", [st("set", name="r", value="fruit")], match="{{ ['apple', 'pear'] }}"), br("case", [st("set", name="r", value="veg")], match="leek"),
                           br("default", [st("set", name="r", value="?")])], value="{{ x }}")]
    assert [run(steps, {"x": v})[1]["r"] for v in ("pear", "leek", "rock")] == ["fruit", "veg", "?"]


def test_every_loop_form_with_break_and_continue():
    out = run([st("set", name="t", value="{{ 0 }}"), st("loop", [br("body", [st("change", name="t", by="{{ loop.round }}")])], mode="times", count="4")])[1]
    assert out["t"] == 10
    body = [st("if", [br("then", [st("continue")], cond=rows(("{{ item }}", "eq", "b")))]),
            st("if", [br("then", [st("break")], cond=rows(("{{ item }}", "eq", "d")))]), st("list_add", list="seen", value="{{ item }}{{ i }}")]
    out = run([st("loop", [br("body", body)], mode="each", list="{{ items }}", **{"as": "item", "index": "i"})], {"items": ["a", "b", "c", "d", "e"], "seen": []})[1]
    assert out["seen"] == ["a0", "c2"]
    out = run([st("loop", [br("body", [st("change", name="n", by="3")])], mode="while", cond=rows(("{{ n }}", "lt", "10")))], {"n": 0})[1]
    assert out["n"] == 12
    out = run([st("loop", [br("body", [st("change", name="n")])], mode="until", cond=rows(("{{ n }}", "ge", "1")))], {"n": 5})[1]
    assert out["n"] == 6, "repeat-until runs at least once"
    result = run([st("loop", [br("body", [st("change", name="n")])], mode="while", cond=rows(("1", "eq", "1")), max="7")], {"n": 0})
    assert result[0]["status"] == "ok" and result[1]["n"] == 7


def test_sometimes_and_do_one_of_vary_what_a_run_does():
    def share(percent, runs=400):
        steps = [st("sometimes", [br("body", [st("set", name="done", value="yes")])], **({} if percent is None else {"percent": percent}))]
        return sum(run(steps, {"done": "no"})[1]["done"] == "yes" for _ in range(runs)) / runs
    assert share("0") == 0 and share("100") == 1
    assert 0.2 < share("30") < 0.4 and 0.4 < share(None) < 0.6, "about as often as asked, and half the time when left empty"
    steps = [st("one_of", [br("option", [st("set", name="r", value="a")]), br("option", [st("set", name="r", value="b")]), br("option", [])])]
    seen = [run(steps, {"r": "none"})[1]["r"] for _ in range(300)]
    assert all(60 < seen.count(x) < 140 for x in ("a", "b", "none")), "each option about a third of the time, the empty one included"


def test_a_loop_for_a_set_time_ends_by_itself(monkeypatch):
    t0 = time.monotonic()
    result, values, _ = run([st("loop", [br("body", [st("change", name="n"), st("wait", seconds="0.05")])], mode="time", seconds="0.6")], {"n": 0})
    assert result["status"] == "ok" and 0.6 <= time.monotonic() - t0 < 1.5 and 5 <= values["n"] <= 13
    monkeypatch.setattr(flow, "MAX_ROUNDS", 5)
    result, values, _ = run([st("loop", [br("body", [st("change", name="n")])], mode="time", seconds="0.3")], {"n": 0})
    assert result["status"] == "ok" and values["n"] > 5, "it is the time that ends it, however many rounds that makes"
    result, values, _ = run([st("loop", [br("body", [st("change", name="n")])], mode="time", seconds="5", max="3")], {"n": 0})
    assert values["n"] == 3, "unless a number of rounds was given too"


def test_endless_loop_is_stopped_with_a_plain_error(monkeypatch):
    monkeypatch.setattr(flow, "MAX_ROUNDS", 50)
    result = run([st("loop", [br("body", [st("change", name="n")])], mode="while", cond=rows(("1", "eq", "1")))], {"n": 0})[0]
    assert result["status"] == "failed" and result["error"]["type"] == "limit" and "endless" in result["error"]["message"]


def test_break_outside_a_loop_fails():
    assert run([st("break")])[0]["error"]["message"] == "Break is only for inside a loop."


def test_try_catch_finally_and_error_details():
    steps = [st("try", [br("try", [st("fail", message="boom {{ x }}")]), br("catch", [st("set", name="got", value="{{ error.type }}: {{ error.message }}")]),
                        br("finally", [st("set", name="cleaned", value="yes")])])]
    result, out, _ = run(steps, {"x": 9})
    assert result["status"] == "ok" and out["got"] == "failed: boom 9" and out["cleaned"] == "yes"
    result, out, _ = run([st("try", [br("try", [st("fail", message="no handler")]), br("finally", [st("set", name="cleaned", value="yes")])])])
    assert result["status"] == "failed" and out["cleaned"] == "yes", "finally runs even when nothing catches"
    result, out, _ = run([st("try", [br("try", [st("set", name="v", value="{{ nope }}")]), br("catch", [st("set", name="kind", value="{{ error.type }}")])])])
    assert out["kind"] == "value", "a bad expression is a catchable error"


def test_retry_block_with_backoff_and_until(monkeypatch):
    waits = []

    async def no_sleep(self, s):
        waits.append(round(s, 2))
    monkeypatch.setattr(Run, "sleep", no_sleep)
    body = [st("change", name="tries"), st("if", [br("then", [st("fail", message="not yet")], cond=rows(("{{ tries }}", "lt", "3")))])]
    result, out, _ = run([st("retry", [br("body", body)], attempts="5", delay="2", backoff="grow")], {"tries": 0})
    assert result["status"] == "ok" and out["tries"] == 3 and waits == [2.0, 4.0]
    result = run([st("retry", [br("body", [st("fail", message="always")])], attempts="3", delay="0")])[0]
    assert result["status"] == "failed" and result["error"]["message"] == "always"
    result, out, _ = run([st("retry", [br("body", [st("change", name="n")])], attempts="6", delay="0", until=rows(("{{ n }}", "ge", "4")))], {"n": 0})
    assert result["status"] == "ok" and out["n"] == 4


def test_step_retry_and_continue_policies(monkeypatch):
    async def no_sleep(self, s):
        pass
    monkeypatch.setattr(Run, "sleep", no_sleep)
    result, _out, events = run([st("fail", message="x", _on_error={"mode": "retry", "attempts": 3, "delay": 1})])
    assert result["status"] == "failed" and [e["status"] for e in events if e["t"] == "step_end"] == ["retry", "retry", "failed"]
    result, out, _ = run([st("fail", message="skipped", _on_error={"mode": "continue"}), st("set", name="after", value="{{ last_error.message }}")])
    assert result["status"] == "ok" and out["after"] == "skipped"


def test_blocks_nest_in_each_other():
    inner = st("try", [br("try", [st("retry", [br("body", [st("loop", [br("body", [
        st("if", [br("then", [st("fail", message="three")], cond=rows(("{{ item }}", "eq", "3")))]), st("list_add", list="seen", value="{{ item }}")])],
        mode="each", list="{{ range(1, 5) }}")])], attempts="2", delay="0")]), br("catch", [st("set", name="caught", value="{{ error.message }}")])])
    result, out, _ = run([st("group", [br("body", [st("loop", [br("body", [inner])], mode="times", count="2")])], name="outer")], {"seen": []})
    assert result["status"] == "ok" and out["caught"] == "three" and out["seen"] == [1, 2] * 4


def test_sub_flows_have_their_own_variables_and_return_values():
    square = {"id": "sq", "name": "Square", "vars": [{"name": "n"}, {"name": "label", "default": "sq"}], "inputs": ["n"], "outputs": ["result"],
              "steps": [st("set", name="secret_local", value="x"), st("return", values={"result": "{{ n * n }}", "tag": "{{ label }}"}), st("fail", message="unreachable")]}
    result, out, _ = run([st("call", flow="sq", args={"n": "{{ a + 1 }}"}, into={"result": "r", "tag": "t"})], {"a": 4}, flows={"sq": square})
    assert result["status"] == "ok" and out["r"] == 25 and out["t"] == "sq" and "secret_local" not in out and "n" not in out
    result = run([st("call", flow="sq", args={})], flows={"sq": square})[0]
    assert "needs a value for n" in result["error"]["message"]
    loop = {"id": "me", "name": "Me", "steps": [st("call", flow="me")]}
    result = run([st("call", flow="me")], flows={"me": loop})[0]
    assert result["error"]["type"] == "limit" and "calling itself" in result["error"]["message"]


def test_outputs_fall_back_to_declared_variables_and_stop_statuses():
    result = run([st("set", name="total", value="{{ 3 }}")], flow={"outputs": ["total"]})[0]
    assert result["outputs"] == {"total": 3}
    assert run([st("stop", status="success", message="done early"), st("fail", message="no")])[0]["status"] == "ok"
    result = run([st("stop", status="failure", message="bad data")])[0]
    assert result["status"] == "failed" and result["error"]["message"] == "bad data"


def test_a_stop_point_ends_the_run_after_its_step():
    # The first stop point reached ends the run as finished, after its own step ran; later ones never matter.
    steps = [st("set", name="a", value="1"), st("set", name="b", value="2", _stop_here=True), st("set", name="c", value="3", _stop_here=True)]
    result, out, events = run(steps)
    assert result["status"] == "ok" and out.get("b") == "2" and "c" not in out and result["steps_run"] == 2
    assert any(e["t"] == "log" and "stop point" in e["message"] for e in events)
    # Inside a loop it ends the whole run in the first round; a Finally around it still runs.
    loop = st("loop", [br("body", [st("set", name="r", value="{{ loop.round }}", _stop_here=True)])], mode="times", count="5")
    result, out, _ = run([st("try", [br("try", [loop]), br("finally", [st("set", name="tidied", value="yes")])])])
    assert result["status"] == "ok" and out["r"] == 1 and out["tidied"] == "yes"
    # A skipped step's stop point doesn't count.
    result, out, _ = run([st("set", name="a", value="1", _stop_here=True, _disabled=True), st("set", name="b", value="2")])
    assert out["b"] == "2"
    # A comment does nothing, but a stop point on it still ends the run.
    result, out, _ = run([st("set", name="a", value="1"), st("comment", text="check here", _stop_here=True), st("set", name="b", value="2")])
    assert result["status"] == "ok" and out["a"] == "1" and "b" not in out


def test_timeouts_name_the_limit():
    result = run([st("wait", seconds="5", _timeout="0.05")])[0]
    assert result["error"]["type"] == "timeout" and "0.05 seconds" in result["error"]["message"]
    result, out, _ = run([st("group", [br("body", [st("wait", seconds="5")])], _timeout="0.05", _on_error={"mode": "continue"}), st("set", name="went_on", value="yes")])
    assert result["status"] == "ok" and out["went_on"] == "yes"



def test_a_page_wait_of_0_looks_once_and_an_inner_timeout_is_named():
    looks = []

    async def look(r, step, p):
        r.waiting_for, r.waiting_missing = "the button to appear", True
        while True:
            looks.append(1)
            await r.sleep(0.12)

    async def frozen(r, step, p):
        raise asyncio.TimeoutError()

    def go(kind, timeout):
        r = Run({"steps": [st(kind, _timeout=timeout)]}, handlers={**flow.CORE, "look": look, "frozen": frozen}, emit=lambda e: None, values={}, flows={})
        return asyncio.run(r.run())

    result = go("look", "0")
    assert result["error"]["type"] == "not_found" and "0 seconds" in result["error"]["message"] and len(looks) == 1
    result = go("frozen", "")
    assert result["error"]["type"] == "timeout" and "didn't answer" in result["error"]["message"]


def test_templates_hold_braces_and_strings_of_their_own():
    look = {"n": 2, "d": {"a": {"b": 5}}}.__getitem__
    assert render('{{ {"a": {"b": 1}}["a"]["b"] }}', look) == 1
    assert render('x {{ d["a"]["b"] }} y {{ n }}', look) == "x 5 y 2"
    assert render('{{ "}}" }} and {{ "{{" }}', look) == "}} and {{"
    assert render("{{ n }}} {{}} {", look) == "2} {{}} {"
    assert render(" {{ d }} ", look) == {"a": {"b": 5}}
    assert flow.template_names('{{ {"k": n}["k"] }}') == {"n"}


def test_numbers_and_replacements_that_grow_too_big_are_refused():
    look = {"n": 10 ** 2000, "t": "a" * 1000}.__getitem__
    with pytest.raises(ExprError, match="too big"):
        evaluate("n * n", look)
    with pytest.raises(ExprError, match="too large"):
        evaluate('regex_replace("a", t, "' + "x" * 300 + '")', look)
    assert evaluate("2 * 21", look) == 42

def test_wait_ranges_and_bad_times():
    r = Run({"steps": []}, handlers=flow.CORE, emit=lambda e: None)
    assert all(2 <= r.seconds("2-5") <= 5 for _ in range(50)) and r.seconds("1.5") == 1.5 and r.seconds("", 3) == 3
    with pytest.raises(FlowError, match="isn't a time"):
        r.seconds("soon")


def test_secrets_never_appear_in_events():
    flow_def = {"vars": [{"name": "pw", "type": "secret"}]}
    result, _out, events = run([st("log", message="typing {{ pw }} now"), st("set", name="pw", value="n3w-s3cret"), st("log", message="then {{ pw }}"),
                                st("fail", message="bad {{ pw }}")], {"pw": "hunter2!"}, secrets=["hunter2!"], flow=flow_def)
    blob = str(events) + str(result)
    assert "hunter2!" not in blob and "n3w-s3cret" not in blob and "•••" in blob


def test_pause_resume_stop_and_step_mode():
    async def scenario():
        events = []
        r = Run({"steps": [st("set", name="a", value="1"), st("pause", message="check"), st("set", name="b", value="2"), st("wait", seconds="30"), st("set", name="c", value="3")]},
                handlers=flow.CORE, emit=events.append)
        task = asyncio.ensure_future(r.run())
        await asyncio.sleep(0.05)
        assert "a" in r.scope.values and "b" not in r.scope.values and events[-1]["t"] == "paused"
        r.control("resume")
        await asyncio.sleep(0.05)
        assert "b" in r.scope.values
        r.control("stop")
        result = await asyncio.wait_for(task, 2)
        assert result["status"] == "stopped" and "c" not in r.scope.values
        r2 = Run({"steps": [st("set", name="a", value="1"), st("set", name="b", value="2"), st("set", name="c", value="3")]}, handlers=flow.CORE, emit=lambda e: None, step_mode=True)
        task = asyncio.ensure_future(r2.run())
        await asyncio.sleep(0.05)
        assert list(r2.scope.values) == ["a"]
        r2.control("step")
        await asyncio.sleep(0.05)
        assert list(r2.scope.values) == ["a", "b"]
        r2.control("resume")
        assert (await asyncio.wait_for(task, 2))["status"] == "ok" and list(r2.scope.values) == ["a", "b", "c"]
    asyncio.run(scenario())


def test_run_from_a_step_inside_a_block():
    target = st("set", name="b", value="2")
    steps = [st("set", name="a", value="1"), st("group", [br("body", [st("set", name="skipped", value="x"), target, st("set", name="c", value="3")])]), st("set", name="d", value="4")]
    out = run(steps, from_step=target["id"])[1]
    assert out == {"b": "2", "c": "3", "d": "4"}


def test_disabled_steps_and_comments_do_nothing():
    out = run([st("set", name="a", value="1", _disabled=True), st("comment", text="note"), st("set", name="b", value="2")])[1]
    assert out == {"b": "2"}


def test_reserved_and_bad_variable_names():
    assert "reserved" in run([st("set", name="true", value="1")])[0]["error"]["message"]
    assert "reserved" in run([st("set", name="loop", value="1")], fixed={"loop": {}})[0]["error"]["message"]
    out = run([st("set", name="count", value="{{ 2 }}"), st("set", name="title", value="{{ title('ab') + text(count + len('xy')) }}")])[1]
    assert out == {"count": 2, "title": "Ab4"}, "a variable can share a function's name"
    assert "usable variable name" in run([st("set", name="my var", value="1")])[0]["error"]["message"]


# ---- the check before a run -------------------------------------------------------------------

def test_check_lists_problems_with_their_steps():
    a, b, c, d = st("set", name="x", value="{{ missing + 1 }}"), st("break"), st("goto", url=""), st("set", name="y", value="{{ x + (1 }}")
    ok = st("loop", [br("body", [st("set", name="z", value="{{ item }}{{ loop.index }}{{ profile.name }}"), st("continue")])], mode="each", list="{{ rows }}")
    looped = {"id": "other", "name": "Other", "steps": [st("call", flow="main")]}
    e = st("call", flow="other")
    f = st("click", target="")
    g = st("read_list", target="a", what="attr", into="links")      # no attribute named: a list of nothings came back
    problems = flow.check({"id": "main", "vars": [{"name": "rows"}], "steps": [a, b, c, d, ok, e, f, g]}, {"other": looped})
    by = {p["step"]: p["message"] for p in problems}
    assert "Attribute is empty" in by[g["id"]]
    assert "no variable called missing" in by[a["id"]] and "inside a loop" in by[b["id"]] and "Address is empty" in by[c["id"]]
    assert "Can't read the expression" in by[d["id"]] and "leads back to this flow" in by[e["id"]] and "Element is empty" in by[f["id"]]
    assert ok["id"] not in by and all(s["id"] not in by for s in ok["branches"][0]["steps"])


def test_check_knows_how_a_picture_is_looked_for():
    pic = {"png": "iVBOR", "scale": 1, "w": 40, "h": 20}
    good = st("image", image=pic, seek="scroll", within={"by": [{"css": "#results"}]})
    odd = st("image", image=pic, seek="everywhere")
    panel_by_picture = st("image", image=pic, within={"by": [{"image": pic}]})                   # seek defaults to scroll
    hidden_field = st("image", image=pic, seek="view", within={"by": [{"image": pic}]})          # not scrolling: not used
    waits = st("wait_picture", image=pic, state="hidden", seek="everywhere")                    # going away never scrolls
    target_pic = st("click", target={"by": [{"css": "#go"}, {"image": {**pic, "seek": "sideways"}}]})
    scroll_over_picture = st("scroll", mode="bottom", within={"by": [{"image": pic}]})        # pointed at where it shows
    problems = flow.check({"id": "main", "steps": [good, odd, panel_by_picture, hidden_field, waits, target_pic, scroll_over_picture]})
    by = {p["step"]: p["message"] for p in problems}
    assert good["id"] not in by and hidden_field["id"] not in by and waits["id"] not in by and scroll_over_picture["id"] not in by
    assert "must be Scroll to look for it" in by[odd["id"]]
    assert "other than its picture" in by[panel_by_picture["id"]]
    assert "unknown choice for when it's not in view" in by[target_pic["id"]]


def test_catalogue_matches_what_the_runner_can_do():
    import actions
    import ai_step
    import captcha
    import identity
    import phone
    import signup
    cat = flow.catalog()
    known = (set(flow.CORE) | set(flow.BLOCKS) | set(actions.HANDLERS) | set(phone.HANDLERS) | set(ai_step.HANDLERS) | set(captcha.HANDLERS)
             | set(identity.HANDLERS) | set(signup.HANDLERS) | {"comment"})
    assert set(cat) - known == set(), "actions in the catalogue with no handler"
    assert known - set(cat) == set(), "handlers that the catalogue doesn't list"
    for a in cat.values():
        keys = [f["key"] for f in a["fields"]]
        assert len(keys) == len(set(keys)), a["type"]
        for f in a["fields"]:
            if f.get("when"):
                assert f["when"]["key"] in keys, (a["type"], f["key"])


def test_increase_or_decrease():
    _, values, _ = run([st("change", name="n"), st("change", name="n", by="5"), st("change", name="n", dir="down", by="2"), st("change", name="m", dir="down")])
    assert values["n"] == 4 and values["m"] == -1


def test_random_number_in_a_range_and_from_a_list():
    seen = set()
    for _ in range(200):
        _, values, _ = run([st("random_number", into="r", min="3", max="5"), st("random_number", into="f", min="0", max="1", decimals="2"),
                            st("random_number", into="l", pick="list", numbers="10, 20 30")])
        assert values["r"] in (3, 4, 5) and isinstance(values["r"], int)
        assert 0 <= values["f"] <= 1 and round(values["f"], 2) == values["f"]
        assert values["l"] in (10, 20, 30)
        seen.add(values["r"])
    assert seen == {3, 4, 5}
    _, values, _ = run([st("random_number", into="r", min="9", max="2")])
    assert 2 <= values["r"] <= 9
    for bad in ([st("random_number", into="r", min="1.2", max="1.8")], [st("random_number", into="r", pick="list", numbers=" ")],
                [st("random_number", into="r", min="x")]):
        assert run(bad)[0]["error"]["type"] == "value"


def test_random_text_uses_the_kinds_asked_for():
    for _ in range(50):
        _, v, _ = run([st("random_text", into="a"), st("random_text", into="b", length="4", use=["digits", "special"]),
                       st("random_text", into="c", length="20", chars="xy"), st("random_text", into="d", length="3", use=["lower", "upper", "digits", "special"])])
        assert len(v["a"]) == 12 and v["a"].isalnum()
        assert len(v["b"]) == 4 and any(ch.isdigit() for ch in v["b"]) and any(ch in flow.TEXT_KINDS["special"] for ch in v["b"])
        assert set(v["c"]) <= {"x", "y"} and len(v["c"]) == 20
        assert len(v["d"]) == 3
    assert run([st("random_text", into="a", length="0")])[0]["error"]["type"] == "value"
    assert flow.check({"steps": [st("random_text"), st("random_number", pick="list")]}) and not flow.check({"steps": [st("random_number", into="x")]})


def test_create_list_then_read_items_by_position():
    _, v, _ = run([st("set", name="c", value="green"),
                   st("list_create", name="colors", items="red\n\n{{ c }}\r\nblue  \n"),
                   st("set", name="first", value="{{ colors[0] }}"), st("set", name="last", value="{{ colors[-1] }}"),
                   st("set", name="i", value="{{ 1 }}"), st("set", name="mid", value="{{ colors[i] }}"), st("set", name="n", value="{{ len(colors) }}"),
                   st("list_create", name="empty"), st("list_create", name="copy", items="{{ colors }}")])
    assert v["colors"] == ["red", "green", "blue  "] and (v["first"], v["mid"], v["last"], v["n"]) == ("red", "green", "blue  ", 3)
    assert v["empty"] == [] and v["copy"] == v["colors"]
    result = run([st("list_create", name="l", items="a"), st("set", name="x", value="{{ l[3] }}")])[0]
    assert "no item 3" in result["error"]["message"]
    assert flow.check({"steps": [st("list_create", name="l", items="a"), st("set", name="x", value="{{ l[0] }}")]}) == []


def test_read_a_text_file_whole_or_as_lines(tmp_path):
    import actions
    f = tmp_path / "urls.txt"
    f.write_bytes(b"https://a.example\r\n\r\nhttps://b.example\r\n")    # as written on Windows
    steps = [st("file_read", path=str(f), into="whole"), st("file_read", path=str(f), format="lines", into="urls"),
             st("set", name="second", value="{{ urls[1] }}")]
    r = Run({"id": "main", "name": "Main", "steps": steps}, handlers={**flow.CORE, **actions.HANDLERS}, emit=lambda _e: None, values={}, flows={})
    asyncio.run(r.run())
    assert r.scope.values["whole"] == "https://a.example\n\nhttps://b.example\n"
    assert r.scope.values["urls"] == ["https://a.example", "https://b.example"] and r.scope.values["second"] == "https://b.example"


def test_written_files_read_back_whatever_was_in_them_before(tmp_path):
    import actions

    def go(steps, status="ok"):
        r = Run({"id": "main", "name": "Main", "steps": steps}, handlers={**flow.CORE, **actions.HANDLERS}, emit=lambda _e: None, values={}, flows={})
        result = asyncio.run(r.run())
        assert result["status"] == status, result
        return result if status != "ok" else r.scope.values

    # A CSV a spreadsheet saved with no line end after its last row: the new row is a row of its own, under its header.
    sheet = tmp_path / "orders.csv"
    sheet.write_bytes(b"\xef\xbb\xbfitem,count\r\nlamp,7")
    got = go([st("file_write", path=str(sheet), format="csv", value="{{ {'count': 2, 'item': 'desk'} }}", mode="append"),
              st("file_read", path=str(sheet), format="csv", into="rows")])
    assert got["rows"] == [{"item": "lamp", "count": "7"}, {"item": "desk", "count": "2"}]
    # Saved as Unicode Text: rows aren't added in another encoding, and the step says why.
    wide = tmp_path / "wide.csv"
    wide.write_bytes("item,count\r\n".encode("utf-16"))
    failed = go([st("file_write", path=str(wide), format="csv", value="{{ {'item': 'desk'} }}", mode="append")], status="failed")
    assert "UTF-16" in failed["error"]["message"] and wide.read_bytes() == "item,count\r\n".encode("utf-16")
    # A text file someone saved without a last line end: the new line starts a line of its own.
    notes = tmp_path / "notes.txt"
    notes.write_text("first", encoding="utf-8")
    got = go([st("file_write", path=str(notes), value="second", mode="append"), st("file_read", path=str(notes), format="lines", into="lines")])
    assert got["lines"] == ["first", "second"]
    # JSON written whole, then added to: still read back, as a list of its values.
    data = tmp_path / "seen.json"
    got = go([st("file_write", path=str(data), format="json", value="{{ {'a': [1, 2]} }}", mode="overwrite"),
              st("file_write", path=str(data), format="json", value="{{ {'b': 3} }}", mode="append"),
              st("file_read", path=str(data), format="json", into="back")])
    assert got["back"] == [{"a": [1, 2]}, {"b": 3}]
    # A text with a line separator of its own (U+2028, as pages have) stays in its value.
    said = tmp_path / "said.json"
    got = go([st("file_write", path=str(said), format="json", value="one\u2028two", mode="append"),
              st("file_write", path=str(said), format="json", value="three", mode="append"), st("file_read", path=str(said), format="json", into="back")])
    assert got["back"] == ["one\u2028two", "three"]
    # A sheet split by ; (Excel where the comma is the decimal mark) is added to as it is: its rows came out empty.
    semi = tmp_path / "semi.csv"
    semi.write_bytes(b"item;count\r\nlamp;7\r\n")
    got = go([st("file_write", path=str(semi), format="csv", value="{{ {'count': 2, 'item': 'desk'} }}", mode="append"), st("file_read", path=str(semi), format="csv", into="rows")])
    assert got["rows"] == [{"item": "lamp", "count": "7"}, {"item": "desk", "count": "2"}]


def test_files_with_odd_text_are_written_and_read(tmp_path):
    import actions
    said = []

    def go(steps):
        r = Run({"id": "main", "name": "Main", "steps": steps}, handlers={**flow.CORE, **actions.HANDLERS}, emit=said.append, values={"cut": "cut \ud83d"}, flows={})
        result = asyncio.run(r.run())
        assert result["status"] == "ok", result
        return r.scope.values

    # Half an emoji, as a page's own script can leave: it can't be written, and the file was already emptied.
    for fmt, want in (("text", "cut �\n"), ("csv", "cut �\r\n"), ("json", '"cut �"\n')):
        f = tmp_path / f"cut.{fmt}"
        f.write_text("before", encoding="utf-8")
        go([st("file_write", path=str(f), format=fmt, value="{{ cut }}", mode="overwrite")])
        assert f.read_bytes().decode("utf-8") == want
    # Rows with more cells than the header, saved by an old Mac program (\r alone ends its lines).
    f = tmp_path / "long.csv"
    f.write_bytes(b"a,b\r1,2,3\r4,5\r")
    got = go([st("file_read", path=str(f), format="csv", into="rows"), st("file_write", path=str(tmp_path / "copy.csv"), format="csv", value="{{ rows }}")])
    assert got["rows"] == [{"a": "1", "b": "2"}, {"a": "4", "b": "5"}]
    assert any("more cells" in e.get("message", "") for e in said)
    # One very long cell (a page's whole text).
    f.write_text("a\n" + "x" * 200_000 + "\n", encoding="utf-8")
    assert len(go([st("file_read", path=str(f), format="csv", into="rows")])["rows"][0]["a"]) == 200_000


def test_a_block_runs_only_when_called_from_anywhere_like_a_function():
    greet = st("define", [br("body", [st("change", name="calls"), st("set", name="said", value="{{ said }}{{ who }};"),
                                      st("if", [br("then", [st("return", values={"short": "yes"})], cond=rows(("{{ len(who) }}", "lt", "4")))]),
                                      st("return", values={"short": "no"})])], name="Greet", inputs="who")
    steps = [st("set", name="said", value=""), st("set", name="calls", value="{{ 0 }}"), st("set", name="who", value="outer"),
             st("run_block", block="Greet", args={"who": "Ana"}, into={"short": "s1"}),
             st("loop", [br("body", [st("run_block", block="Greet", args={"who": "{{ item }}"}, into={"short": "s2"})])], mode="each", list="{{ ['Beatriz', 'Cy'] }}"),
             greet,                                                     # where it is written doesn't run it
             st("group", [br("body", [st("run_block", block=" Greet ", args={"who": "Dee"})])])]
    result, out, events = run(steps)
    assert result["status"] == "ok", result["error"]
    assert out["said"] == "Ana;Beatriz;Cy;Dee;" and out["calls"] == 4, "four calls, and the definition itself never ran"
    assert out["s1"] == "yes" and out["s2"] == "yes", "Return ended the block early and handed its value back"
    assert out["who"] == "outer", "an input is the block's own while it runs; the flow's variable of that name comes back"
    assert not [e for e in events if e.get("t") == "step_start" and e.get("step") == greet["id"]]


def test_running_a_block_that_is_missing_unfed_or_endless_fails_plainly():
    loop = st("define", [br("body", [st("run_block", block="Again")])], name="Again")
    needs = st("define", [br("body", [])], name="Needs", inputs="a, b")
    assert "no block called 'Nope'" in run([st("run_block", block="Nope")])[0]["error"]["message"]
    assert "needs a value for b" in run([needs, st("run_block", block="Needs", args={"a": "1"})])[0]["error"]["message"]
    err = run([loop, st("run_block", block="Again")])[0]["error"]
    assert err["type"] == "limit" and "running itself" in err["message"]


def test_check_knows_blocks_their_inputs_and_wrong_names():
    a = st("define", [br("body", [st("set", name="x", value="{{ user }}"), st("break")])], name="Log in", inputs="user")
    twin = st("define", [br("body", [])], name="Log in")
    call, wrong = st("run_block", block="Log in", args={"user": "ana"}), st("run_block", block="Sign up")
    problems = flow.check({"steps": [st("loop", [br("body", [a])], mode="times", count="1"), twin, call, wrong]})
    text = " | ".join(p["message"] for p in problems)
    assert "two blocks are called 'Log in'" in text and "no block called 'Sign up'" in text
    assert "user" not in text, "a block's input is a known variable inside it"
    assert "only for inside a loop" in text, "a block can run from anywhere, so Break in it isn't inside the loop it is written in"
    assert flow.check({"steps": [st("define", [br("body", [st("set", name="y", value="{{ who }}")])], name="G", inputs="who"),
                                 st("run_block", block="G", args={"who": "1"})]}) == []


# ---- fixes from the 2026-12-01 review -------------------------------------------------------

@pytest.mark.parametrize("src, env, want", [
    ("price * 2", {"price": "1,299"}, 2598), ("price + 1", {"price": "1,299"}, 1300),   # what number() reads, arithmetic reads
    ("price > 999", {"price": "1,299"}, True), ("half * 2", {"half": ".5"}, 1.0),
    ("round(2.5)", {}, 3), ("round(0.5)", {}, 1), ("round(-2.5)", {}, -3), ("round(1.005, 2)", {}, 1.01), ("round(1250, -2)", {}, 1300),
    ("{**a, 'b': 1}", {"a": {"x": 2}}, {"x": 2, "b": 1}),
    ("id in seen", {"id": "2", "seen": [1, 2]}, True), ("contains(seen, 2)", {"seen": ["1", "2"]}, True), ("id not in seen", {"id": "x", "seen": [1, 2]}, True),
    ("title(x)", {"x": "it's the 3RD o’clock-news"}, "It's The 3rd O’clock-News"), ("random_int(4, 4) + random_int(7, 6) > 9", {}, True),
    ("days_between('2026-01-01T00:00:00Z', parse_date('2026-01-03T00:00:00+00:00'))", {}, 2.0),
])
def test_numbers_and_objects_read_as_people_expect(src, env, want):
    assert val(src, **env) == want


def test_a_number_typed_in_a_condition_is_found_in_a_list_of_numbers():
    """"equals" took "2" and 2 for the same, and "contains" beside it didn't."""
    for op, left, right, want in (("contains", "{{ ids }}", "2", "yes"), ("not_contains", "{{ ids }}", "2", "no"), ("in", "2", "{{ ids }}", "yes"), ("in", "4", "{{ ids }}", "no")):
        steps = [st("if", [br("then", [st("set", name="r", value="yes")], cond=rows((left, op, right))), br("else", [st("set", name="r", value="no")])])]
        assert run(steps, {"ids": [1, 2, 3]})[1]["r"] == want, (op, left)


def test_days_between_a_time_with_a_zone_and_one_without():
    here = flow.datetime.now()
    assert abs(val("days_between(a, b)", a=here.isoformat(), b=(here.astimezone() + flow.timedelta(days=1)).isoformat()) - 1) < 0.05


def test_stop_gets_through_a_loop_that_never_waits():
    r = Run({"id": "main", "name": "Main", "steps": [st("loop", [br("body", [st("comment", text="nothing yet")])], mode="times", count="100000000")]},
            handlers=flow.CORE, emit=lambda _e: None, values={}, flows={})

    async def go():
        asyncio.get_event_loop().call_later(0.1, r.control, "stop")
        return await asyncio.wait_for(r.run(), 20)
    assert asyncio.run(go())["status"] == "stopped"


def test_words_that_python_would_take_for_numbers_are_not_numbers():
    for word in ("nan", "inf", "-Infinity", "1e999"):
        with pytest.raises(ExprError):
            flow.to_number(word)
        assert val("x + '!'", x=word) == word + "!"


def test_values_that_are_large_only_when_nested_are_refused_before_they_are_built():
    started = time.monotonic()
    for src in ("[s] * 200000", "replace(s, 'a', s)", "join([s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s, s])"):
        with pytest.raises(ExprError, match="too large"):
            val(src, s="a" * 200_000)
    assert time.monotonic() - started < 2
    r = Run({"steps": []}, handlers=flow.CORE, emit=lambda e: None)
    started = time.monotonic()
    shown = r.preview([["x" * 100_000] * 1000] * 50)
    assert len(shown) <= 200 and time.monotonic() - started < 0.5


def test_loops_with_an_end_of_their_own_are_never_called_endless(monkeypatch):
    monkeypatch.setattr(flow, "MAX_ROUNDS", 5)
    result, out, _ = run([st("set", name="n", value="{{ 0 }}"),
                          st("loop", [br("body", [st("change", name="n", by="1")])], mode="each", list="{{ range(8) }}")])
    assert result["status"] == "ok" and out["n"] == 8
    result, out, _ = run([st("set", name="n", value="{{ 0 }}"), st("loop", [br("body", [st("change", name="n", by="1")])], mode="times", count="8")])
    assert result["status"] == "ok" and out["n"] == 8
    result = run([st("loop", [br("body", [])], mode="while", cond=rows(("1", "eq", "1")))])[0]
    assert result["error"]["type"] == "limit", "a loop with no end of its own is still stopped"


def test_attempt_comes_back_after_a_retry_block(monkeypatch):
    monkeypatch.setattr(flow, "backoff", lambda *_a, **_k: 0)
    inner = st("retry", [br("body", [st("set", name="seen", value="{{ attempt }}")])], attempts="3")
    result, out, _ = run([st("retry", [br("body", [inner, st("set", name="outer", value="{{ attempt }}")])], attempts="2"),
                          st("set", name="attempt", value="free again")])
    assert result["status"] == "ok" and out["outer"] == 1 and out["attempt"] == "free again"


def test_break_in_a_sub_flow_or_block_is_not_one_for_the_callers_loop():
    breaker = {"id": "b", "name": "Breaker", "steps": [st("break")]}
    loop = st("loop", [br("body", [st("change", name="n", by="1"), st("call", flow="b")])], mode="times", count="5")
    result = run([st("set", name="n", value="{{ 0 }}"), loop], flows={"b": breaker})[0]
    assert result["status"] == "failed" and "only for inside a loop" in result["error"]["message"]


def test_a_sub_flow_input_left_empty_takes_its_default_and_empty_required_ones_are_named():
    search = {"id": "sr", "name": "Search", "vars": [{"name": "term"}, {"name": "pages", "default": 3}], "inputs": ["term", "pages"],
              "steps": [st("return", values={"pages": "{{ pages }}"})]}
    result, out, _ = run([st("call", flow="sr", args={"term": "shoes", "pages": ""}, into={"pages": "p"})], flows={"sr": search})
    assert result["status"] == "ok" and out["p"] == 3
    result = run([st("call", flow="sr", args={"term": "", "pages": "2"})], flows={"sr": search})[0]
    assert "needs a value for term" in result["error"]["message"]


def test_a_sub_flows_secrets_are_hidden_too():
    login = {"id": "lg", "name": "Log in", "vars": [{"name": "pw", "type": "secret", "default": "hunter2!"}],
             "steps": [st("log", message="typing {{ pw }}"), st("fail", message="refused {{ pw }}")]}
    result, _out, events = run([st("call", flow="lg")], flows={"lg": login})
    assert "hunter2!" not in str(events) + str(result) and "•••" in str(events)


def test_run_from_a_step_that_is_never_reached_says_so():
    catch = st("log", message="in the catch")
    steps = [st("try", [br("try", [st("log", message="fine")]), br("catch", [catch])]), st("set", name="after", value="x")]
    result = run(steps, from_step=catch["id"])[0]
    assert result["status"] == "failed" and "never reached" in result["error"]["message"]


def test_stopping_marks_the_step_stopped_not_ok_or_failed():
    _result, _out, events = run([st("stop", status="failure", message="bad data")])
    ends = [e for e in events if e.get("t") == "step_end"]
    assert ends[-1]["status"] == "failed" and ends[-1]["error"] == "bad data"
    _result, _out, events = run([st("stop", status="success")])
    assert [e for e in events if e.get("t") == "step_end"][-1]["status"] == "ok"


def test_removing_an_item_that_is_not_there_fails_plainly():
    result = run([st("list_create", name="xs", items="a\nb"), st("list_remove", list="xs", by="index", value="5")])[0]
    assert result["status"] == "failed" and "no item 5" in result["error"]["message"]
    result, out, _ = run([st("list_create", name="xs", items="a\nb\nc"), st("list_remove", list="xs", by="index", value="-1")])
    assert out["xs"] == ["a", "b"]


def test_check_knows_store_and_item_are_not_variables_and_a_blank_condition_is_empty():
    assert any("store" in p["message"] for p in flow.check({"steps": [st("log", message="{{ store }}")]}))
    timed = st("loop", [br("body", [st("log", message="{{ item }}")])], mode="times", count="3")
    assert any("item" in p["message"] for p in flow.check({"steps": [timed]}))
    each = st("loop", [br("body", [st("log", message="{{ item }}")])], mode="each", list="{{ [1] }}")
    assert not flow.check({"steps": [each]})
    blank = {"rows": [{"left": "", "op": "eq", "right": ""}]}
    assert any("empty" in p["message"] for p in flow.check({"steps": [st("loop", [br("body", [])], mode="while", cond=blank)]}))
    assert any("empty" in p["message"] for p in flow.check({"steps": [st("if", [br("then", [], cond=blank)])]}))


def test_a_step_that_keeps_finding_its_element_covered_still_ends_at_its_limit(monkeypatch):
    # The waits of one step add up: found, covered, found again is one wait, not a fresh one each time round.
    r = Run({"steps": []}, handlers=flow.CORE, emit=lambda e: None)
    r.wait_limit = 0.6

    async def step() -> None:
        while True:
            r.waiting_for = "the button to appear"
            await r.sleep(0.05)
            r.waiting_for = None                 # found it
            r.waiting_for = "the button to be clear"
            await r.sleep(0.1)

    started = time.monotonic()
    with pytest.raises(FlowError, match="Waited 0.6 seconds"):
        asyncio.run(step())
    assert time.monotonic() - started < 1.5


def test_until_lets_stop_and_the_limit_end_one_long_call():
    r = Run({"steps": []}, handlers=flow.CORE, emit=lambda e: None)

    async def stopped_soon() -> None:
        asyncio.get_event_loop().call_later(0.3, r.control, "stop")
        await r.until(asyncio.sleep(30))
    started = time.monotonic()
    with pytest.raises(flow.Stopped):
        asyncio.run(stopped_soon())
    assert time.monotonic() - started < 1.5


def test_carry_on_for_the_flow_leaves_retry_and_try_blocks_working():
    # With the flow set to carry on after a failed step, a step inside a Retry or a Try that catches still fails to
    # its block: retried, and caught. Outside them, the flow carries on.
    steps = [st("set", name="n", value="0"),
             st("retry", [br("body", [st("set", name="n", value="{{ n + 1 }}"),
                                      st("if", [br("then", [st("fail", message="not yet")], cond=rows(("{{ n }}", "lt", "3")))])])], attempts="5", delay="0"),
             st("try", [br("try", [st("fail", message="boom"), st("set", name="after_fail", value="ran")]),
                        br("catch", [st("set", name="caught", value="{{ error.message }}")])]),
             st("fail", message="outside"), st("set", name="end", value="yes")]
    result, out, _ = run(steps, flow={"settings": {"on_error": "continue"}})
    assert result["status"] == "ok" and out["n"] == 3 and out["caught"] == "boom" and "after_fail" not in out and out["end"] == "yes", out


def test_secrets_stay_hidden_across_the_preview_cut_and_as_numbers():
    pw = "hunter2-S3cret-Passw0rd"
    steps = [st("set", name="body", value="x" * 185 + "{{ pw }}"), st("set", name="pin", value="{{ int('626291') }}"),
             st("log", message="pin is {{ pin }}"), st("set", name="steps", value="1")]
    result, out, events = run(steps, {"pw": pw}, flow={"vars": [{"name": "pin", "type": "secret"}], "outputs": ["pin"]}, secrets=[pw])
    text = json.dumps(events)
    assert "hunter2" not in text and "626291" not in text, text
    assert result["outputs"]["pin"] == "•••" and out["pin"] == 626291
    # A long secret early in a value, hidden as •••, pulls the text after it into the preview: a second one there,
    # which the cut fell inside, isn't shown in part.
    other = "Zq9-wallet-seed-phrase"
    result, _, events = run([st("set", name="body", value=pw * 8 + "y" * 30 + "{{ other }}" + "z" * 400)], {"pw": pw, "other": other}, secrets=[pw, other])
    assert "Zq9" not in json.dumps(events), json.dumps(events)
    # A secret that looks like an event's own field doesn't change the event.
    result, _, events = run([st("set", name="a", value="ok")], {"s": "step_start"}, secrets=["step_start", "ok"])
    assert any(e["t"] == "step_start" for e in events) and result["status"] == "ok"


def test_a_stop_point_on_a_break_ends_the_run_and_a_timed_out_pause_lets_the_run_go_on():
    loop = st("loop", [br("body", [st("break", _stop_here=True)])], mode="times", count="3")
    result, out, _ = run([loop, st("set", name="after", value="1")])
    assert result["status"] == "ok" and "after" not in out
    started = time.monotonic()
    result, out, events = run([st("pause", _timeout="0.2", _on_error={"mode": "continue"}), st("set", name="b", value="1")])
    assert result["status"] == "ok" and out["b"] == "1" and time.monotonic() - started < 5
    assert [e["t"] for e in events if e["t"] in ("paused", "resumed")] == ["paused", "resumed"]


def test_numbers_with_commas_and_expressions_that_used_to_end_in_python_errors():
    assert flow.to_number("1,299") == 1299 and flow.to_number("1,00,000") == 100000 and flow.to_number("-12,345.5") == -12345.5
    with pytest.raises(flow.ExprError):
        flow.to_number("0,5")
    for src in ("[1] in {'a': 1}", "x[::0]"):
        with pytest.raises(flow.ExprError):
            flow.evaluate(src, lambda n: [1, 2])
    result, _, _ = run([st("try", [br("try", [st("fail", message="x")]), br("catch", [])], **{"as": "profile"})])
    assert result["status"] == "failed" and "reserved" in result["error"]["message"]
