"""Solve captcha (captcha.py, speech.py): the service client against a stand-in service, the task each service is
sent, the speech model's download checks, and the step end to end in a hidden AliasMode Chromium against the test
site's reCAPTCHA- and Turnstile-shaped widgets (testsite.CAPTCHA_FORM, TURNSTILE_FORM).

The audio test needs the Whisper model (145 MB): it runs when Masq has downloaded it already, or when
MASQ_TEST_WHISPER names a folder holding it; otherwise it is skipped."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

import captcha
import speech
from test_actions import ENGINE, ENGINES, Browser, br, ok, st

HERE = Path(__file__).resolve().parent
CLIP = HERE / "fixtures" / "captcha" / "phrase.wav"
SPEECH_MISSING = speech.available()


# ---------------------------------------------------------------------------
# Speech
# ---------------------------------------------------------------------------

def test_answers_are_typed_as_plain_lower_case_words():
    assert speech.as_answer("We're in a filter V-Lans.") == "we're in a filter vlans"
    assert speech.as_answer("  Christmas, with the kids!  ") == "christmas with the kids"
    assert speech.as_answer("...") == ""


@pytest.mark.skipif(bool(SPEECH_MISSING), reason=f"speech packages missing ({SPEECH_MISSING})")
def test_audio_is_decoded_and_turned_into_whispers_input():
    x = speech.decode(CLIP.read_bytes())
    assert 1.0 < len(x) / speech.RATE < 4.0 and x.dtype.name == "float32" and abs(x).max() <= 1.0
    f = speech.features(x)
    assert f.shape == (speech.MELS, speech.FRAMES) and f.dtype.name == "float32"
    assert f.max() <= 2.5 and f.min() >= f.max() - 2.0 - 1e-6     # log-mel, clamped to 8 decades, scaled by /4
    with pytest.raises(speech.SpeechError):
        speech.decode(b"not audio at all")


def test_the_speech_model_is_only_kept_when_every_file_matches_its_checksum(tmp_path, monkeypatch):
    import engines

    good, bad = b"weights", b"tampered"
    monkeypatch.setattr(speech, "FILES", {"model.bin": (len(good), hashlib.sha256(good).hexdigest())})
    served = {"body": bad}
    asked = []

    def fake_download(url, part, size, progress, label):
        asked.append(url)
        part.write_bytes(served["body"][:size].ljust(size, b"\0"))
    monkeypatch.setattr(engines, "_download", fake_download)
    data = tmp_path / "Masq" / "engines"
    with pytest.raises(speech.SpeechError, match="checksum"):
        speech.ensure(data)
    assert not speech.ready(data) and not (tmp_path / "Masq" / "models" / speech.NAME).exists()
    assert asked == [f"https://huggingface.co/{speech.REPO}/resolve/{speech.REVISION}/model.bin"]   # one fixed commit
    served["body"] = good
    folder = speech.ensure(data)
    assert folder == tmp_path / "Masq" / "models" / speech.NAME and speech.ready(data) and (folder / "model.bin").read_bytes() == good
    speech.ensure(data)
    assert len(asked) == 2                     # already there: nothing fetched again


def _whisper() -> Path | None:
    for folder in (os.environ.get("MASQ_TEST_WHISPER"), str(Path(ENGINES).parent / "models" / speech.NAME)):
        if folder and all((Path(folder) / f).is_file() for f in speech.FILES):
            return Path(folder)
    return None


@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_whisper_hears_the_test_clip():
    assert speech.as_answer(speech.transcribe(CLIP.read_bytes(), _whisper())) == "green apples on the table"


# ---------------------------------------------------------------------------
# What each service is sent
# ---------------------------------------------------------------------------

def _found(kind="recaptcha", **kw):
    return captcha.Found(kind, None, None, kw.pop("sitekey", "KEY"), **kw)


def test_each_service_gets_its_own_task_names_and_fields():
    rc = _found(invisible=True, facts={"s": "SV"})
    assert captcha.task_for("2captcha", rc, "https://a.test/f", user_agent="UA") == {
        "type": "RecaptchaV2TaskProxyless", "websiteURL": "https://a.test/f", "websiteKey": "KEY", "isInvisible": True,
        "recaptchaDataSValue": "SV", "userAgent": "UA"}
    assert captcha.task_for("anticaptcha", rc, "u")["type"] == "RecaptchaV2TaskProxyless"
    assert captcha.task_for("capsolver", rc, "u")["type"] == "ReCaptchaV2TaskProxyLess"
    ent = _found(enterprise=True, facts={"s": "SV"})
    for provider in captcha.PROVIDERS:      # an Enterprise widget's data-s: the same field on all three
        task = captcha.task_for(provider, ent, "u")
        assert task["enterprisePayload"] == {"s": "SV"} and "recaptchaDataSValue" not in task
    assert captcha.task_for("anticaptcha", ent, "u")["type"] == "RecaptchaV2EnterpriseTaskProxyless"
    ts = _found("turnstile", facts={"action": "login", "cdata": "CD"})
    assert captcha.task_for("2captcha", ts, "u") == {"type": "TurnstileTaskProxyless", "websiteURL": "u", "websiteKey": "KEY", "action": "login", "data": "CD"}
    assert captcha.task_for("anticaptcha", ts, "u")["cData"] == "CD"
    assert captcha.task_for("capsolver", ts, "u") == {"type": "AntiTurnstileTaskProxyLess", "websiteURL": "u", "websiteKey": "KEY",
                                                      "metadata": {"action": "login", "cdata": "CD"}}


def test_only_2captcha_is_given_the_profiles_proxy():
    proxy = "socks5://us%40er:p%3Ass@10.0.0.2:1085"
    t = captcha.task_for("2captcha", _found(), "u", proxy=proxy)
    assert t["type"] == "RecaptchaV2Task" and t["proxyType"] == "socks5" and t["proxyAddress"] == "10.0.0.2" and t["proxyPort"] == 1085
    assert t["proxyLogin"] == "us@er" and t["proxyPassword"] == "p:ss"
    assert "proxyAddress" not in captcha.task_for("capsolver", _found(), "u", proxy=proxy)
    assert captcha.task_for("2captcha", _found("turnstile"), "u", proxy="http://h:8080")["type"] == "TurnstileTask"
    assert captcha.proxy_fields("h:3128") == {"proxyType": "http", "proxyAddress": "h", "proxyPort": 3128}
    assert captcha.proxy_fields("") is None and captcha.proxy_fields("ftp://h:1") is None


# ---------------------------------------------------------------------------
# A stand-in service
# ---------------------------------------------------------------------------

class FakeService:
    """Answers createTask / getTaskResult / getBalance like the real ones. `script` is the getTaskResult replies in turn."""

    def __init__(self, token="SERVICE-TOKEN"):
        self.tasks, self.bodies = [], []
        self.script = [{"errorId": 0, "status": "processing"}, {"errorId": 0, "status": "ready", "solution": {"gRecaptchaResponse": token, "token": token}}]
        self.create_reply = {"errorId": 0, "taskId": 77}
        self.create_first: list = []          # createTask replies given once each, before create_reply
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *_a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                outer.bodies.append((self.path, body))
                if self.path == "/createTask":
                    outer.tasks.append(body["task"])
                    reply = outer.create_first.pop(0) if outer.create_first else outer.create_reply
                elif self.path == "/getTaskResult":
                    reply = outer.script.pop(0) if len(outer.script) > 1 else outer.script[0]
                elif self.path == "/getBalance":
                    reply = {"errorId": 0, "balance": 3.25} if body.get("clientKey") == "good-key" else {"errorId": 1, "errorCode": "ERROR_KEY_DOES_NOT_EXIST"}
                else:
                    reply = {"errorId": 1, "errorCode": "ERROR_NO_SUCH_METHOD"}
                if reply is None:             # a fault on the service's side
                    self.send_response(502)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                data = json.dumps(reply).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def close(self):
        self.server.shutdown()


@pytest.fixture
def service(monkeypatch):
    s = FakeService()
    for name in captcha.PROVIDERS:
        monkeypatch.setitem(captcha.PROVIDERS, name, {**captcha.PROVIDERS[name], "base": s.base, "poll": 0.05})
    yield s
    s.close()


CFG = {"provider": "2captcha", "key": "good-key"}


def test_a_service_solve_waits_for_ready_and_returns_the_token(service):
    token = asyncio.run(captcha.service_token(None, CFG, {"type": "RecaptchaV2TaskProxyless"}))
    assert token == "SERVICE-TOKEN"
    paths = [p for p, _ in service.bodies]
    assert paths == ["/createTask", "/getTaskResult", "/getTaskResult"]
    assert service.bodies[1][1] == {"clientKey": "good-key", "taskId": 77}


@pytest.mark.parametrize("reply, said", [
    ({"errorId": 1, "errorCode": "ERROR_KEY_DOES_NOT_EXIST"}, "didn't accept your key"),
    ({"errorId": 1, "errorCode": "ERROR_KEY_DENIED_ACCESS"}, "didn't accept your key"),
    ({"errorId": 10, "errorCode": "ERROR_ZERO_BALANCE"}, "out of money"),
    ({"errorId": 31, "errorCode": "ERROR_RECAPTCHA_INVALID_SITEKEY", "errorDescription": "bad key"}, "ERROR_RECAPTCHA_INVALID_SITEKEY: bad key"),
])
def test_service_refusals_are_said_plainly(service, reply, said):
    service.create_reply = reply
    with pytest.raises(captcha.ServiceError, match=said):
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}))


def test_an_unsolvable_or_slow_task_ends(service):
    service.script = [{"errorId": 12, "errorCode": "ERROR_CAPTCHA_UNSOLVABLE"}]
    with pytest.raises(captcha.ServiceError, match="couldn't solve"):
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}))
    service.script = [{"errorId": 0, "status": "processing"}]
    with pytest.raises(captcha.ServiceError, match="hadn't solved it after 0.3 seconds"):
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}, limit=0.3))


def test_a_refused_task_costs_nothing_and_a_lost_answer_is_asked_for_again(service, monkeypatch):
    service.create_first = [{"errorId": 10, "errorCode": "ERROR_ZERO_BALANCE"}]
    with pytest.raises(captcha.ServiceError) as e:
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}))
    assert e.value.free
    # No clear answer to the task itself: it may have been made (and charged), so it stays one of the run's paid solves.
    service.create_first = [None]
    with pytest.raises(captcha.Unreachable) as e:
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}))
    assert not e.value.free
    # A service that was never reached was asked nothing.
    with monkeypatch.context() as m:
        m.setitem(captcha.PROVIDERS, "2captcha", {**captcha.PROVIDERS["2captcha"], "base": "http://127.0.0.1:9"})
        with pytest.raises(captcha.Unreachable) as e:
            asyncio.run(captcha.service_token(None, CFG, {"type": "x"}))
    assert e.value.free
    service.script = [None, {"errorId": 0, "status": "ready", "solution": {"token": "LATE"}}]
    assert asyncio.run(captcha.service_token(None, CFG, {"type": "x"})) == "LATE"
    service.script = [{"errorId": 12, "errorCode": "ERROR_CAPTCHA_UNSOLVABLE"}]
    with pytest.raises(captcha.ServiceError) as e:
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}))
    assert not e.value.free
    service.script = [None]
    with pytest.raises(captcha.ServiceError, match="HTTP 502"):
        asyncio.run(captcha.service_token(None, CFG, {"type": "x"}, limit=0.3))


def test_a_closed_tab_is_not_a_page_that_moved_on():
    page = SimpleNamespace(is_closed=lambda: True, url="about:blank")
    found = captcha.Found("recaptcha", SimpleNamespace(page=page, is_detached=lambda: True), None, "KEY")
    assert asyncio.run(captcha._moved_on(None, None, found, "https://a.test/form")) is False


def test_the_balance_check_used_by_settings(service):
    assert asyncio.run(captcha.balance({"provider": "capsolver", "key": "good-key"})) == 3.25
    with pytest.raises(captcha.ServiceError, match="CapSolver didn't accept your key"):
        asyncio.run(captcha.balance({"provider": "capsolver", "key": "nope"}))
    with pytest.raises(captcha.ServiceError, match="Choose"):
        asyncio.run(captcha.balance({"provider": "", "key": "x"}))


def test_paid_solve_limit():
    assert captcha.max_paid({}) == captcha.DEFAULT_MAX_PAID and captcha.max_paid({"max_paid": 0}) == 0
    assert captcha.max_paid({"max_paid": "3"}) == 3 and captcha.max_paid({"max_paid": "x"}) == captcha.DEFAULT_MAX_PAID


def test_a_solve_step_anywhere_in_the_flow_is_seen():
    assert captcha.has_step([st("goto", url="x"), st("if", [br("then", [st("loop", [br("body", [st("captcha")])])])])])
    assert not captcha.has_step([st("goto", url="x"), st("captcha", _disabled=True)])


# ---------------------------------------------------------------------------
# In a real browser
# ---------------------------------------------------------------------------

pytestmark_browser = pytest.mark.skipif(not (Path(ENGINES).is_dir() and any(p.name.startswith(ENGINE) for p in Path(ENGINES).iterdir())),
                                        reason="AliasMode Chromium isn't installed")


@pytest.fixture(scope="module")
def b():
    browser = Browser()
    yield browser
    browser.close()


def _said(events):
    return " | ".join(e.get("message") or "" for e in events if e.get("t") == "log")


@pytestmark_browser
def test_the_box_alone_passes_and_a_goto_doesnt_pause_for_the_flows_own_step(b):
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=pass"), st("captcha", into="how"),
                                    st("read_text", target="#result", into="result")])
    ok(result)
    assert values["how"] == "local" and values["result"] == "callback:LOCAL-TOKEN"
    assert "the flow's Solve captcha step will deal with it" in _said(events)
    assert not any(e["t"] == "paused" for e in events)


@pytestmark_browser
def test_an_invisible_recaptchas_badge_is_not_a_bot_check(b):
    result, values, events = b.run([st("goto", url=b.base + "/badgeform"), st("read_text", target="h1", into="h1")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 12, "bot_checks": "solve"}})
    ok(result)
    assert values["h1"] == "Newsletter" and not any(e["t"] == "paused" for e in events) and "Solving" not in _said(events)


@pytestmark_browser
def test_no_captcha_is_fine(b):
    result, values, _events = b.run([st("goto", url=b.base + "/terms"), st("captcha", wait="0.5", into="how")])
    ok(result)
    assert values["how"] == "none"


@pytestmark_browser
@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_the_audio_challenge_is_heard_and_answered(b, monkeypatch):
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: _whisper())
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=audio"), st("captcha", method="local", into="how"),
                                    st("read_text", target="#result", into="result")])
    ok(result)
    assert values["how"] == "local" and values["result"] == "callback:LOCAL-TOKEN"
    said = _said(events)
    assert "Switching to the audio challenge" in said and "Heard: “green apples on the table”" in said


@pytestmark_browser
@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_a_challenge_google_shuts_is_started_once_more_then_given_up(b, monkeypatch):
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: _whisper())
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)
    result, _values, events = b.run([st("goto", url=b.base + "/captchaform?mode=shut"), st("captcha", method="local")])
    assert result["status"] != "ok" and "Google closed the challenge without accepting the answer" in result["error"]["message"]
    said = _said(events)
    assert said.count("Heard: ") == 2 and "pressing the box again" in said


@pytestmark_browser
@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_a_widget_google_draws_again_after_an_answer_is_followed_to_its_new_frames(b, monkeypatch):
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: _whisper())
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=redraw"), st("captcha", method="local", into="how"),
                                    st("read_text", target="#result", into="result")])
    ok(result)
    assert values["result"] == "callback:LOCAL-TOKEN", _said(events)
    assert _said(events).count("Heard: ") == 2


@pytestmark_browser
@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_an_answer_that_sends_the_page_on_is_a_pass_not_a_refusal(b, monkeypatch):
    # Google's /sorry/ page sends itself once the answer passes: the box goes with the old page before its tick shows.
    # Seen live 2026-12-17: the solve was called refused, the box "couldn't be pressed", and the run paused while the
    # results were loading.
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: _whisper())
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=leave"), st("read_text", target="h1", into="h1")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 90, "bot_checks": "solve"}}, control=_never_paused(b))
    ok(result)
    said = _said(events)
    assert values["h1"] == "Terms" and not any(e["t"] == "paused" for e in events), said
    assert "Heard: " in said and "Solved reCAPTCHA in the browser" in said
    assert "pressing the box again" not in said and "Couldn't solve" not in said


@pytestmark_browser
def test_a_box_that_sends_the_page_on_is_a_pass(b):
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=leavebox"), st("read_text", target="h1", into="h1")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 60, "bot_checks": "solve"}}, control=_never_paused(b))
    ok(result)
    said = _said(events)
    assert values["h1"] == "Terms" and "the page moved on" in said and "Couldn't solve" not in said, said


@pytestmark_browser
def test_the_run_doesnt_pause_for_a_check_gone_by_the_time_the_solve_gave_up(b):
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=leavelate"), st("read_text", target="h1", into="h1")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 60, "bot_checks": "solve"}}, control=_never_paused(b))
    ok(result)
    said = _said(events)
    assert "reCAPTCHA didn't answer the press" in said, said
    assert values["h1"] == "Terms" and not any(e["t"] == "paused" for e in events) and "deal with it in the browser" not in said


@pytestmark_browser
def test_a_service_takes_over_when_the_browser_cant_and_the_key_stays_hidden(b, service):
    cfg = {"provider": "2captcha", "key": "good-key", "max_paid": 1}
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=dead"), st("captcha", into="how"),
                                    st("read_text", target="#result", into="result"), st("read_value", target="#g-recaptcha-response", into="field")],
                                   captcha=cfg)
    ok(result)
    assert values["how"] == "service" and values["result"] == "callback:SERVICE-TOKEN"
    task = service.tasks[0]
    assert task["type"] == "RecaptchaV2TaskProxyless" and task["websiteKey"] == "6LeTESTKEY" and task["recaptchaDataSValue"] == "SVALUE"
    assert task["websiteURL"] == b.base + "/captchaform?mode=dead"
    said = json.dumps(events)
    assert "reCAPTCHA didn't answer the press" in said and "good-key" not in said and "SERVICE-TOKEN" not in said


@pytestmark_browser
def test_the_run_stops_paying_at_its_limit(b, service):
    cfg = {"provider": "2captcha", "key": "good-key", "max_paid": 1}
    steps = [st("goto", url=b.base + "/captchaform?mode=dead"), st("captcha", method="service"),
             st("goto", url=b.base + "/captchaform?mode=dead"), st("captcha", method="service")]
    result, _values, _events = b.run(steps, captcha=cfg)
    assert result["status"] != "ok" and "already used its 1 paid solve" in result["error"]["message"]
    assert len(service.tasks) == 1
    result, _values, _events = b.run(steps[:2], captcha={**cfg, "max_paid": 0})
    assert "paid solves are off" in result["error"]["message"]


@pytestmark_browser
def test_a_key_the_service_refuses_isnt_one_of_the_runs_paid_solves(b, service):
    service.create_first = [{"errorId": 1, "errorCode": "ERROR_KEY_DOES_NOT_EXIST"}]
    steps = [st("goto", url=b.base + "/captchaform?mode=dead"),
             st("try", [br("try", [st("captcha", method="service")]), br("catch", [st("set", name="why", value="{{ error.message }}")])]),
             st("captcha", method="service", into="how")]
    result, values, _events = b.run(steps, captcha={"provider": "2captcha", "key": "good-key", "max_paid": 1})
    ok(result)
    assert "didn't accept your key" in values["why"] and values["how"] == "service"


@pytestmark_browser
def test_an_audio_clip_that_wont_load_is_a_local_failure_the_service_can_follow(b, service, monkeypatch):
    async def gone(*_a):
        raise captcha.FlowError("failed", "The audio challenge answered HTTP 404.")
    monkeypatch.setattr(speech, "available", lambda: None)
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: Path("."))
    monkeypatch.setattr(captcha, "fetch_in_frame", gone)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=audio"), st("captcha", into="how")],
                                   captcha={"provider": "capsolver", "key": "good-key"})
    ok(result)
    assert values["how"] == "service" and "the audio clip couldn't be fetched (The audio challenge answered HTTP 404.)" in _said(events)


@pytestmark_browser
def test_a_missing_speech_model_is_a_local_failure_the_service_can_follow(b, service, monkeypatch):
    def nowhere(*_a, **_k):
        raise speech.SpeechError("no data folder")
    monkeypatch.setattr(speech, "ready", lambda *a, **k: False)
    monkeypatch.setattr(speech, "ensure", nowhere)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=audio"), st("captcha", into="how")],
                                   captcha={"provider": "capsolver", "key": "good-key"})
    ok(result)
    assert values["how"] == "service" and "the speech model isn't ready (no data folder)" in _said(events)


@pytestmark_browser
def test_service_only_without_a_service_says_where_to_add_one(b):
    result, _values, _events = b.run([st("goto", url=b.base + "/captchaform?mode=dead"), st("captcha", method="service")])
    assert result["status"] != "ok" and "Settings → Captcha" in result["error"]["message"]


def _as_cloud(b, monkeypatch, box_clicks):
    """b's flows run as on a Clearcote cloud browser whose own box clicker is on (True), off (False) or not known (None)."""
    monkeypatch.setitem(b.profile, "cloud", True)
    monkeypatch.setitem(b.profile, "box_clicks", box_clicks)


def _clearcote(then: str):
    """A run's `control`: once the form's box has loaded, counts every press on it, then acts as Clearcote's own
    box clicker would a moment later (`then`, a script in the page: passed() or openChallenge())."""
    async def control(run, events):
        page = None
        for _ in range(100):
            await asyncio.sleep(0.1)
            page = run.world.page if getattr(run, "world", None) else None
            anchor = next((f for f in (page.frames if page else []) if "/recaptcha/api2/anchor" in f.url), None)
            if anchor is not None:
                try:
                    await anchor.wait_for_selector("#recaptcha-anchor", timeout=5000)
                    await anchor.evaluate("document.addEventListener('mousedown', () => { parent.downs = (parent.downs || 0) + 1; }, true)")
                    break
                except Exception:
                    pass
        await asyncio.sleep(1.5)
        await page.evaluate(then)
        control.page = page
    return control


@pytestmark_browser
@pytest.mark.parametrize("box_clicks", [None, True])
def test_on_a_cloud_browser_whose_own_clicker_is_on_masq_keeps_off_the_box(b, monkeypatch, box_clicks):
    # Seen live 2026-12-17: Masq and Clearcote both pressed the box, each shutting what the other opened, until it expired.
    _as_cloud(b, monkeypatch, box_clicks)
    control = _clearcote("passed()")
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=dead"), st("captcha", into="how"),
                                    st("read_text", target="#result", into="result")], control=control)
    ok(result)
    said = _said(events)
    assert values["how"] == "local" and values["result"] == "callback:LOCAL-TOKEN", said
    assert "box clicker" in said and "Clearcote's click passed it" in said and "Pressing the reCAPTCHA box" not in said
    assert not b.loop.run_until_complete(control.page.evaluate("window.downs || 0")), "Masq never pressed the box"


@pytestmark_browser
def test_on_such_a_cloud_browser_a_challenge_clearcotes_click_opens_goes_to_the_service(b, monkeypatch, service):
    _as_cloud(b, monkeypatch, None)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=audio"), st("captcha", into="how"),
                                    st("read_text", target="#result", into="result")],
                                   control=_clearcote("openChallenge()"), captcha={"provider": "2captcha", "key": "good-key", "max_paid": 1})
    ok(result)
    said = _said(events)
    assert values["how"] == "service" and values["result"] == "callback:SERVICE-TOKEN", said
    assert "Clearcote's click opened a challenge" in said and "Switching to the audio challenge" not in said


@pytestmark_browser
def test_on_such_a_cloud_browser_without_a_service_it_says_what_to_do(b, monkeypatch):
    _as_cloud(b, monkeypatch, None)
    monkeypatch.setattr(captcha, "CLEARCOTE_WAIT", 2.0)
    result, _values, events = b.run([st("goto", url=b.base + "/captchaform?mode=dead"), st("captcha")])
    assert result["status"] != "ok"
    msg = result["error"]["message"]
    assert "didn't pass in 2 seconds" in msg and "Start a new cloud browser from Masq" in msg
    assert "Pressing the reCAPTCHA box" not in _said(events)


@pytestmark_browser
def test_a_cloud_browser_started_with_clearcotes_clicker_off_is_solved_as_a_profile_is(b, monkeypatch):
    _as_cloud(b, monkeypatch, False)
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=pass"), st("captcha", into="how"),
                                    st("read_text", target="#result", into="result")])
    ok(result)
    assert values["how"] == "local" and values["result"] == "callback:LOCAL-TOKEN"
    assert "Pressing the reCAPTCHA box" in _said(events) and "box clicker" not in _said(events)


@pytestmark_browser
def test_turnstile_passes_by_itself_or_with_a_press(b, monkeypatch):
    monkeypatch.setattr(captcha, "TURNSTILE_HOST", "/fake-turnstile/")
    for mode, token in (("auto", "TS-AUTO"), ("press", "TS-PRESSED")):
        result, values, events = b.run([st("goto", url=b.base + f"/turnstileform?mode={mode}"), st("captcha", kind="turnstile", into="how"),
                                        st("read_text", target="#result", into="result")])
        ok(result)
        assert values["how"] == "local" and values["result"] == f"callback:{token}", (mode, _said(events))
        assert ("Pressing the Turnstile box" in _said(events)) == (mode == "press")


@pytestmark_browser
def test_a_turnstile_that_sends_the_page_on_is_a_pass(b, monkeypatch):
    monkeypatch.setattr(captcha, "TURNSTILE_HOST", "/fake-turnstile/")
    result, values, events = b.run([st("goto", url=b.base + "/turnstileform?mode=leave"), st("captcha", kind="turnstile", into="how"),
                                    st("read_text", target="h1", into="h1")])
    ok(result)
    assert values["how"] == "local" and values["h1"] == "Terms" and "the page moved on" in _said(events)


@pytestmark_browser
def test_a_turnstile_pressed_while_still_checking_is_pressed_again(b, monkeypatch):
    monkeypatch.setattr(captcha, "TURNSTILE_HOST", "/fake-turnstile/")
    result, values, events = b.run([st("goto", url=b.base + "/turnstileform?mode=late"), st("captcha", kind="turnstile"),
                                    st("read_text", target="#result", into="result")])
    ok(result)
    assert values["result"] == "callback:TS-PRESSED" and "pressing the Turnstile box again" in _said(events)


@pytestmark_browser
def test_turnstile_task_reads_the_widgets_own_markup(b, monkeypatch, service):
    monkeypatch.setattr(captcha, "TURNSTILE_HOST", "/fake-turnstile/")
    result, values, _events = b.run([st("goto", url=b.base + "/turnstileform?mode=dead"), st("captcha", method="service", into="how"),
                                     st("read_text", target="#result", into="result")], captcha={"provider": "anticaptcha", "key": "good-key"})
    ok(result)
    assert service.tasks[0] == {"type": "TurnstileTaskProxyless", "websiteURL": b.base + "/turnstileform?mode=dead", "websiteKey": "0x4AAAAAAATESTKEY",
                                "action": "contact", "cData": "CD"}
    assert values["result"] == "callback:SERVICE-TOKEN"


@pytestmark_browser
def test_the_flow_setting_solves_where_the_page_lands(b):
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=pass"), st("read_text", target="#result", into="result")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 12, "bot_checks": "solve"}})
    ok(result)
    assert values["result"] == "callback:LOCAL-TOKEN" and not any(e["t"] == "paused" for e in events)


@pytestmark_browser
def test_without_the_setting_or_a_step_it_still_pauses_and_a_hand_solve_counts(b):
    async def control(run, events):
        for _ in range(400):
            if any(e["t"] == "paused" and e.get("reason") == "challenge" for e in events):
                break
            await asyncio.sleep(0.05)
        else:
            raise AssertionError("the run didn't pause on the captcha")
        await b.world.page.evaluate("window.passed()")      # the person solves it
        run.control("resume")
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=pass"), st("read_text", target="#result", into="result")],
                                   control=control)
    ok(result)
    assert values["result"] == "callback:LOCAL-TOKEN"
    assert [e for e in events if e["t"] == "paused"].__len__() == 1      # ticked by hand: no second pause


def _never_paused(b):
    """A run's control that stops it at once if it pauses, so a wrong pause fails the test instead of hanging it."""
    async def control(run, events):
        while not any(e["t"] == "done" for e in events):
            if any(e["t"] == "paused" for e in events):
                run.control("stop")
                return
            await asyncio.sleep(0.05)
    return control


@pytestmark_browser
def test_ignore_it_neither_solves_nor_pauses(b):
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=pass"), st("read_text", target="h1", into="h1")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 12, "bot_checks": "ignore"}}, control=_never_paused(b))
    ok(result)
    said = _said(events)
    assert values["h1"] and not any(e["t"] == "paused" for e in events) and "Solving" not in said
    assert "this flow ignores bot checks, so it carries on" in said


@pytestmark_browser
def test_try_to_solve_never_pause_carries_on_when_it_cant(b):
    result, values, events = b.run([st("goto", url=b.base + "/captchaform?mode=dead"), st("read_text", target="h1", into="h1")],
                                   flow={"settings": {"pace": "quick", "step_timeout": 60, "bot_checks": "solve_go"}}, control=_never_paused(b))
    ok(result)
    said = _said(events)
    assert "Solving" in said and "this flow never pauses for one, so it carries on" in said
    assert not any(e["t"] == "paused" for e in events)


@pytestmark_browser
def test_the_bot_checks_step_changes_the_setting_for_the_steps_after_it(b):
    result, _values, events = b.run([st("bot_checks", mode="ignore"), st("goto", url=b.base + "/captchaform?mode=pass"),
                                     st("bot_checks", mode="solve_go"), st("goto", url=b.base + "/captchaform?mode=pass"),
                                     st("read_text", target="#result", into="result")], control=_never_paused(b))
    ok(result)
    said = _said(events)
    assert "From here bot checks are ignored" in said and "this flow ignores bot checks" in said
    assert "Solved reCAPTCHA" in said and not any(e["t"] == "paused" for e in events)


def test_the_bot_checks_step_refuses_an_unknown_choice():
    from types import SimpleNamespace

    from flow import FlowError

    run = SimpleNamespace(settings={}, value=lambda v: v, log=lambda *a: None)
    with pytest.raises(FlowError, match="Unknown choice"):
        asyncio.run(captcha.do_bot_checks(run, {}, {"mode": "sometimes"}))
    asyncio.run(captcha.do_bot_checks(run, {}, {}))
    assert run.settings == {"bot_checks": "ignore"} and captcha.bot_checks(run) == "ignore"
    assert captcha.bot_checks(SimpleNamespace(settings={"bot_checks": "odd"})) == "pause"


def test_warm_up_never_solves():
    from types import SimpleNamespace

    from flow import FlowError

    run = SimpleNamespace(world=SimpleNamespace(leaves_bot_checks=True))
    with pytest.raises(FlowError, match="never solved"):
        asyncio.run(captcha.solve(run))


# ---------------------------------------------------------------------------
# Solve captchas while I browse (captcha.Watcher)
# ---------------------------------------------------------------------------

def _watch(b, seconds, until, *, busy=lambda: False, watch=None, page_url=None, during=None):
    """Runs a Watcher on the test browser (no flow) until `until(page)` is true or `seconds` pass.
    Returns (page, what it told the app)."""
    from test_actions import QUICK

    told = []

    async def go():
        page = b.ctx.pages[-1] if b.ctx.pages else await b.ctx.new_page()
        await page.goto(page_url)
        w = captcha.Watcher(b.ctx, b.profile, None, b.engine, told.append, busy, persona=QUICK)
        w.set({"service": None} if watch is None else watch)
        try:
            end = asyncio.get_running_loop().time() + seconds
            while asyncio.get_running_loop().time() < end:
                if during:
                    await during(page, w)
                if await until(page):
                    for _ in range(50):        # the page passed: what the watcher says comes as its solve ends
                        if told:
                            break
                        await asyncio.sleep(0.1)
                    break
                await asyncio.sleep(0.2)
        finally:
            w.close()
        return page
    page = b.loop.run_until_complete(go())
    return page, told


async def _result(page):
    return (await page.locator("#result").text_content()) or ""


@pytestmark_browser
def test_while_browsing_a_box_that_shows_is_solved_without_a_flow_and_again_when_it_expires(b):
    async def solved(page):
        return await _result(page) == "callback:LOCAL-TOKEN"
    page, told = _watch(b, 20, solved, page_url=b.base + "/captchaform?mode=pass")
    assert b.loop.run_until_complete(solved(page)), told
    assert told and told[0]["text"] == "Test profile: solved reCAPTCHA on 127.0.0.1." and not told[0]["error"]

    expired = {"done": False}

    async def expire_once(page, _w):
        if not expired["done"]:
            await page.evaluate("window.expire()")   # the box unticks itself, as after two minutes
            expired["done"] = True
    page, told = _watch(b, 20, solved, page_url=b.base + "/captchaform?mode=pass&again=1", during=expire_once)
    assert b.loop.run_until_complete(solved(page)) and len(told) == 1


@pytestmark_browser
@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_while_browsing_a_mis_click_that_closes_the_challenge_gets_the_box_pressed_again(b, monkeypatch):
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: _whisper())
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)

    async def solved(page):
        return await _result(page) == "callback:LOCAL-TOKEN"
    page, told = _watch(b, 60, solved, page_url=b.base + "/captchaform?mode=misclick")
    assert b.loop.run_until_complete(solved(page)), told
    assert b.loop.run_until_complete(page.evaluate("window.misclicked === true && window.shuts === 1"))


@pytestmark_browser
def test_while_browsing_turnstile_is_pressed(b, monkeypatch):
    monkeypatch.setattr(captcha, "TURNSTILE_HOST", "/fake-turnstile/")

    async def solved(page):
        return await _result(page) == "callback:TS-PRESSED"
    page, told = _watch(b, 25, solved, page_url=b.base + "/turnstileform?mode=press")
    assert b.loop.run_until_complete(solved(page)) and "Cloudflare Turnstile" in told[0]["text"]


@pytestmark_browser
def test_while_browsing_nothing_is_done_while_busy_switched_off_or_for_a_badge(b):
    async def never(_page):
        return False
    page, told = _watch(b, 4, never, busy=lambda: True, page_url=b.base + "/captchaform?mode=pass")
    assert b.loop.run_until_complete(_result(page)) == "" and told == []

    async def off(_page, w):
        w.set(None)
    page, told = _watch(b, 4, never, during=off, page_url=b.base + "/captchaform?mode=pass&off=1")
    assert b.loop.run_until_complete(_result(page)) == "" and told == []

    page, told = _watch(b, 4, never, page_url=b.base + "/badgeform")
    assert told == []


@pytestmark_browser
def test_while_browsing_a_captcha_it_cant_solve_is_given_up_once(b, monkeypatch):
    monkeypatch.setattr(captcha, "WATCH_BACKOFF", (0.1,))
    monkeypatch.setattr(captcha, "WATCH_TRIES", 2)

    async def never(_page):
        return False
    _page, told = _watch(b, 45, never, page_url=b.base + "/captchaform?mode=dead")
    assert len(told) == 1 and told[0]["error"] and "gave up on the captcha on 127.0.0.1 after 2 tries" in told[0]["text"]
    assert "reCAPTCHA didn't answer the press" in told[0]["text"]


@pytestmark_browser
def test_while_browsing_a_tab_that_breaks_under_the_look_is_a_try_with_its_wait(b, monkeypatch, capsys):
    looks = []

    async def broken(*_a):
        looks.append(1)
        raise RuntimeError("Target page, context or browser has been closed\nCall log: ...")

    async def never(_page):
        return False
    monkeypatch.setattr(captcha, "find", broken)
    monkeypatch.setattr(captcha, "WATCH_BACKOFF", (30.0,))
    _watch(b, 3, never, page_url=b.base + "/captchaform?mode=dead")
    assert len(looks) == 1 and "try 1 of" in capsys.readouterr().err


@pytest.mark.parametrize("by_person", [True, False])
def test_the_runner_keeps_it_to_a_browser_the_person_opened_and_takes_the_switch_live(monkeypatch, tmp_path, by_person):
    from types import SimpleNamespace

    import runner

    out = []
    monkeypatch.setattr(runner, "emit", out.append)
    lines = [{"id": 1, "cmd": "captcha_watch", "watch": None}, {"id": 2, "cmd": "captcha_watch", "watch": {"service": None}},
             {"id": 3, "cmd": "stop"}]

    async def reader():
        r = asyncio.StreamReader()
        for line in lines:
            r.feed_data((json.dumps(line) + "\n").encode())
        r.feed_eof()
        return r
    monkeypatch.setattr(runner, "stdin_reader", reader)

    class Session:
        ctx = SimpleNamespace(pages=[])
        profile = {"engine": "aliasmode-chromium", "name": "P"}
        state_dir = tmp_path
        opened_by_person = by_person
        captcha_watch = {"service": None}       # on when it opened

        def __init__(self):
            self.done = asyncio.Event()

        async def stop(self):
            self.done.set()
    async def go():
        await runner.read_stdin_lines(Session())     # made in the loop (Python 3.9's Event binds the loop it's made in)
    asyncio.run(go())
    replies = {e["id"]: e["data"] for e in out if e.get("event") == "reply"}
    assert replies[1] == {"on": False} and replies[2] == {"on": by_person}


@pytestmark_browser
@pytest.mark.skipif(bool(SPEECH_MISSING) or _whisper() is None, reason="the Whisper model isn't on this computer")
def test_while_browsing_a_widget_google_draws_again_is_solved(b, monkeypatch, capsys):
    monkeypatch.setattr(speech, "ensure", lambda *a, **k: _whisper())
    monkeypatch.setattr(speech, "ready", lambda *a, **k: True)

    async def solved(page):
        return await _result(page) == "callback:LOCAL-TOKEN"
    page, told = _watch(b, 60, solved, page_url=b.base + "/captchaform?mode=redraw")
    assert b.loop.run_until_complete(solved(page)), capsys.readouterr().err
    assert told and not told[0]["error"]
