"""New fingerprint, Change proxy and New Mobilerun proxy steps: what they ask Masq's core for, and a browser opened
again in the middle of a loop, with the flow carrying on in it. A real hidden AliasMode Chromium; the core is stood in for."""
import asyncio
import shutil
import tempfile
from pathlib import Path

import pytest

import actions
import engines
import testsite
from test_actions import ENGINE, ENGINES, QUICK, br, pytestmark, st  # noqa: F401  (the same skip when the engine isn't there)


class Rig:
    """A browser, and a stand-in for the core that answers asks as it would."""

    def __init__(self, engine: str = ENGINE):
        self.engine = engine
        self.loop = asyncio.new_event_loop()
        self.server, self.port = testsite.serve()
        self.udd = tempfile.mkdtemp(prefix="masq-idtest-")
        self.profile = {"id": "p1", "name": "Test profile", "engine": engine, "fingerprint_seed": 43210, "user_data_dir": self.udd, "proxy": "",
                        "geoip": False, "timezone": "", "locale": "", "screen_w": 0, "screen_h": 0, "humanize": False, "launch_args": [],
                        "extension_paths": [], "tags": []}
        self.ctx = self.launch(self.profile)
        self.base = f"http://127.0.0.1:{self.port}"
        self.asked: list[dict] = []
        self.refuse: str | None = None
        self.opened = 0

    def launch(self, profile):
        return self.loop.run_until_complete(engines.launch(profile, ENGINES, Path(self.udd), headless=True, offline=True)) if not self.loop.is_running() else None

    async def ask(self, what, payload):
        self.asked.append({"what": what, **payload})
        if self.refuse:
            raise RuntimeError(self.refuse)
        change = payload["change"]
        if change["kind"] == "seed":
            self.profile = {**self.profile, "fingerprint_seed": self.profile["fingerprint_seed"] + 1}
        return {"profile": self.profile, "seed": self.profile["fingerprint_seed"], "proxy": "host.io:1080" if change["kind"] != "seed" else None}

    async def reopen(self, profile):
        await self.ctx.close()
        self.ctx = await engines.launch(profile, ENGINES, Path(self.udd), headless=True, offline=True)
        self.opened += 1
        return self.ctx

    def run(self, steps, phone=None):
        events = []

        async def go():
            run, world = await actions.run_flow(self.ctx, self.profile, None, self.engine, {
                "run_id": "r1", "flow": {"id": "main", "name": "Main", "steps": steps, "settings": {"pace": "quick", "step_timeout": 12}},
                "flows": {}, "vars": {}}, events.append, persona=QUICK)
            world.ask, world.reopener = self.ask, self.reopen
            if phone is not None:
                world.phone = phone
            result = await run.run()
            world.stop()
            return result, run.scope.values, world
        result, values, world = self.loop.run_until_complete(asyncio.wait_for(go(), 240))
        return result, values, events, world

    def close(self):
        self.loop.run_until_complete(self.ctx.close())
        self.server.shutdown()
        shutil.rmtree(self.udd, ignore_errors=True)
        self.loop.close()


FIREFOX = "aliasmode-firefox"
HAVE_FIREFOX = Path(ENGINES).is_dir() and any(p.name.startswith(FIREFOX) for p in Path(ENGINES).iterdir())


@pytest.fixture(params=[ENGINE, pytest.param(FIREFOX, marks=pytest.mark.skipif(not HAVE_FIREFOX, reason="AliasMode Firefox isn't installed"))])
def rig(request):
    r = Rig(request.param)
    yield r
    r.close()


def test_a_new_fingerprint_reopens_the_browser_and_the_loop_goes_on(rig):
    before = rig.ctx
    loop = st("loop", [{"k": "body", "steps": [
        st("goto", url=rig.base + "/terms"),
        st("set", name="rounds", value="{{ rounds + 1 }}"),
        st("new_seed", into="seed"),
        st("goto", url=rig.base + "/"),
        st("page_info", what="title", into="title"),
    ]}], mode="times", count="2")
    result, values, events, world = rig.run([st("set", name="rounds", value="{{ 0 }}"), loop, st("set", name="after", value="done")])
    assert result["status"] == "ok", result["error"]
    assert values["rounds"] == 2 and values["after"] == "done", "the loop and the steps after it carry on in the new browser"
    assert values["seed"] == 43212 and rig.opened == 2 and rig.ctx is not before
    assert values["title"], "the new browser loads pages"
    assert [a["change"] for a in rig.asked] == [{"kind": "seed"}, {"kind": "seed"}]
    assert world.ctx is rig.ctx and world.profile["fingerprint_seed"] == 43212
    assert world.persona.seed == 43212, "new hands come with the new seed"
    logs = [e.get("message", "") for e in events if e.get("t") == "log"]
    assert any("Opening the browser again" in m for m in logs)


def test_proxy_changes_ask_for_what_the_step_says_and_can_wait_for_the_next_launch(rig):
    steps = [
        st("set_proxy", use="pool", proxy="pool-1", reopen=False, into="which"),
        st("set_proxy", use="random", country="de", working=True, reopen=False),
        st("set_proxy", use="address", address="socks5://u:p@h:1", reopen=False),
        st("set_proxy", use="none", reopen=False),
        st("set_proxy", use="ip", reopen=False),
        st("mobilerun_proxy", country="us", wait="30", use=False),
    ]
    result, values, events, _world = rig.run(steps)
    assert result["status"] == "ok", result["error"]
    assert rig.opened == 0, "nothing was reopened"
    assert [a["change"] for a in rig.asked] == [
        {"kind": "proxy", "use": "pool", "proxy_id": "pool-1"},
        {"kind": "proxy", "use": "random", "unused": True, "working": True, "country": "de"},
        {"kind": "proxy", "use": "address", "address": "socks5://u:p@h:1"},
        {"kind": "proxy", "use": "none"},
        {"kind": "proxy", "use": "ip"},
        {"kind": "mobilerun", "country": "us", "wait": 30, "use": False},
    ]
    assert values["which"] == "host.io:1080"
    logs = [e.get("message", "") for e in events if e.get("t") == "log"]
    assert "The proxy has a new IP. The browser's time zone and language follow it the next time it opens." in logs
    assert "The new Mobilerun proxy is in your list." in logs, "one only added to the list changes nothing on the profile"
    assert not any("u:p@h" in str(e) for e in events), "a typed address's login isn't logged"
    logs = [e["message"] for e in events if e.get("t") == "log"]
    assert sum("takes effect the next time" in m for m in logs) == 4, "a proxy only put in the list, and a new IP in use at once, wait for nothing"
    assert "The new Mobilerun proxy is in your list." in logs


def test_what_the_core_refuses_fails_the_step_in_its_words(rig):
    rig.refuse = "No other proxy in your list is not on another profile."
    result, _values, _events, _world = rig.run([st("set_proxy", use="random")])
    assert result["status"] == "failed" and result["error"]["message"] == rig.refuse
    rig.refuse = None
    result, _values, _events, _world = rig.run([st("mobilerun_proxy", country="")])
    assert result["status"] == "failed" and "country" in result["error"]["message"]

    async def broken(_profile):
        raise RuntimeError("The proxy didn't answer.\nCall log:\n  - navigating to about:blank")
    rig.reopen = broken
    result, _values, _events, _world = rig.run([st("new_seed")])
    assert result["error"]["message"] == "The profile has a new fingerprint. But the browser couldn't open again with it: The proxy didn't answer."

    # The browser it couldn't replace is still open, and the run still answers its dialogs.
    steps = [st("goto", url=rig.base + "/"), st("dialog", action="accept"),
             st("try", [br("try", [st("new_seed")]), br("catch", [])]),
             st("js", code="return confirm('Go on?')", into="said")]
    result, values, _events, _world = rig.run(steps)
    assert result["status"] == "ok", result["error"]
    assert values["said"] is True


def test_a_phone_run_cant_change_a_profile(rig):
    class Phone:
        ios = False
    result, _values, _events, _world = rig.run([st("new_seed")], phone=Phone())
    assert result["status"] == "failed" and "phone" in result["error"]["message"]
    assert rig.asked == []
