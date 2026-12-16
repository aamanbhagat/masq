import pytest

import clearcote_engine as cc

BASE = {"fingerprint_seed": 54321, "proxy": "", "geoip": True, "launch_args": [], "extension_paths": []}


def test_launch_options_use_the_seed_key_and_a_mac_persona():
    o = cc.launch_options(BASE, "cc_lic_x", headless=False, cdp=True, offline=False)
    assert (o["fingerprint"], o["platform"], o["license_key"], o["geoip"]) == ("54321", cc.HOST_PLATFORM, "cc_lic_x", True)
    assert o["chromium_sandbox"] is True and "--remote-debugging-port=0" in o["args"]
    assert "proxy" not in o and "--enable-automation" in o["ignore_default_args"]
    # The SDK folds this into its one --disable-features switch with Playwright's list and its own.
    off = next(a for a in o["args"] if a.startswith("--disable-features="))[len("--disable-features="):].split(",")
    assert cc.NO_CODE_SIGN_CLONE in off
    assert cc.NO_RESTORE_BUBBLE in o["args"]
    # Clearcote's build makes developer checks fatal: "Aw, Snap! error code 5" on ad-heavy pages unless switched off.
    assert {"PartitionAllocDanglingPtr", "DcheckIsFatal"} <= set(off)


def test_manual_location_proxy_and_offline():
    p = {**BASE, "geoip": False, "timezone": "Asia/Tokyo", "locale": "ja-JP", "proxy": "socks5h://u%40x:p@h:1080"}
    o = cc.launch_options(p, "k", headless=True, cdp=False, offline=False)
    assert o["proxy"] == {"server": "socks5://h:1080", "username": "u@x", "password": "p"}
    assert (o["geoip"], o["timezone"], o["accept_language"]) == (False, "Asia/Tokyo", "ja-JP")
    # Cookie access on a stopped profile: the runner hands in a proxy that goes nowhere (test_runner checks that).
    off = cc.launch_options({**p, "geoip": True, "proxy": "http://127.0.0.1:9"}, "k", headless=True, cdp=False, offline=True)
    assert off["proxy"] == {"server": "http://127.0.0.1:9"} and off["geoip"] is False, "cookie access needs no network"


def test_launch_refuses_without_a_key():
    import asyncio
    with pytest.raises(RuntimeError, match="Clearcote license key"):
        asyncio.run(cc.launch({**BASE, "user_data_dir": "/tmp/x"}, {}, ""))


def test_update_without_key_or_download_is_skipped(tmp_path):
    assert cc.update({}, str(tmp_path))["status"] == "skipped"
    assert cc.update({"clearcote_key": "k"}, str(tmp_path))["message"] == "Not downloaded yet"


def test_launch_reports_download_progress_while_the_sdk_works(tmp_path, monkeypatch):
    import asyncio
    import sys
    import types

    seen = []

    async def fake_launch(udd, **kw):
        cache = tmp_path / "clearcote"
        cache.mkdir(exist_ok=True)
        for i in range(3):  # the SDK downloading the browser
            (cache / f"part{i}").write_bytes(b"x" * 2_000_000)
            await asyncio.sleep(1.05)
        return "ctx"

    mod = types.ModuleType("clearcote.async_api")
    mod.launch_persistent_context = fake_launch
    mod.DEFAULT_IGNORED_ARGS = ["--enable-automation"]
    monkeypatch.setitem(sys.modules, "clearcote.async_api", mod)
    monkeypatch.setenv("HOME", str(tmp_path))
    ctx = asyncio.run(cc.launch({**BASE, "user_data_dir": str(tmp_path / "u")}, {"clearcote_key": "k"}, str(tmp_path),
                                progress=seen.append))
    assert ctx == "ctx"
    assert seen[0] == "Checking your Clearcote license"
    assert any(m.startswith("Downloading Clearcote, ") for m in seen), seen
    n = len(seen)
    asyncio.run(asyncio.sleep(1.2))
    assert len(seen) == n, "the reporter stops with the launch"


def test_license_errors_tell_the_app_to_try_the_next_key():
    from clearcote._license import ConcurrencyLimitError, LicenseError, LicenseRevokedError

    assert cc.error_code(ConcurrencyLimitError("full", "CONCURRENCY_LIMIT_EXCEEDED", 429)) == "key_busy"
    assert cc.error_code(LicenseRevokedError("gone", "LICENSE_REVOKED", 403)) == "key_invalid"
    assert cc.error_code(LicenseError("Invalid license key.", "INVALID_LICENSE", 401)) == "key_invalid"
    assert cc.error_code(LicenseError("slow down", "RATE_LIMITED", 429)) is None, "a rate limit says nothing about the key"
    assert cc.error_code(RuntimeError("browser crashed")) is None


def test_keys_come_from_the_list_and_the_old_single_key():
    assert cc.keys_of({"clearcote_keys": [" a ", "b", ""], "clearcote_key": "a"}) == ["a", "b"]
    assert cc.keys_of({"clearcote_key": "z"}) == ["z"]


def test_launch_waits_for_a_proxy_that_refuses_at_first(tmp_path, monkeypatch):
    import asyncio
    import sys
    import types

    from clearcote import geoip

    answers = iter([(None, "could not determine the exit IP through the proxy", 5)] * 2
                   + [({"timezone": "Asia/Kolkata"}, None, 5)])
    monkeypatch.setattr(geoip, "resolve_geo_detailed", lambda proxy, quiet, timeout: next(answers))
    launched = []

    async def fake_launch(udd, **kw):
        launched.append(kw["proxy"]["server"])
        return "ctx"

    mod = types.ModuleType("clearcote.async_api")
    mod.launch_persistent_context = fake_launch
    mod.DEFAULT_IGNORED_ARGS = []
    monkeypatch.setitem(sys.modules, "clearcote.async_api", mod)

    real_sleep = asyncio.sleep
    monkeypatch.setattr(asyncio, "sleep", lambda s: real_sleep(0) if s == 3.0 else real_sleep(s))
    seen = []
    profile = {**BASE, "proxy": "socks5://u:p@gw.example:7777", "user_data_dir": str(tmp_path / "u")}
    assert asyncio.run(cc.launch(profile, {"clearcote_key": "k"}, "", progress=seen.append)) == "ctx"
    assert launched == ["socks5://gw.example:7777"]
    assert seen[:3] == ["Connecting to the proxy", "The proxy didn't answer, trying again (1)",
                        "The proxy didn't answer, trying again (2)"]


def test_a_proxy_that_never_answers_fails_with_a_plain_reason(monkeypatch):
    import asyncio

    from clearcote import geoip

    monkeypatch.setattr(geoip, "resolve_geo_detailed",
                        lambda proxy, quiet, timeout: (None, "could not determine the exit IP through the proxy", 5))
    with pytest.raises(RuntimeError, match="didn't connect within 0.05 seconds"):
        asyncio.run(cc._wait_for_proxy({"server": "socks5://gw:1"}, None, budget=0.05, pause=0.01))


def _clearcote_sdk(monkeypatch, download):
    import sys
    import types
    monkeypatch.setitem(sys.modules, "clearcote", types.SimpleNamespace(download=download))


def test_first_download_is_set_up_once_a_key_is_in_and_skips_keys_the_server_refuses(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(cc, "seats", lambda keys: [{"valid": k != "bad"} for k in keys])

    def download(quiet, auto_update, license_key):
        asked.append(license_key)
        build = tmp_path / "clearcote" / "pro-158-r67"
        (build / "browser").mkdir(parents=True)
        (build / "browser" / "chrome").write_bytes(b"x" * 500)
        (build / ".verified").write_text("")
        return str(build / "browser" / "chrome")

    _clearcote_sdk(monkeypatch, download)
    assert cc.download_job({}, str(tmp_path)) == []
    assert cc.download_job({"clearcote_keys": ["bad"]}, str(tmp_path)) == [], "a refused key doesn't stop every start"
    (job,) = cc.download_job({"clearcote_keys": ["bad", "good"]}, str(tmp_path))
    assert (job.label, job.estimated, job.fetched()) == ("Clearcote", True, 0)
    job.run()
    assert asked == ["good"] and job.fetched() >= 500
    assert cc.download_job({"clearcote_keys": ["good"]}, str(tmp_path)) == [], "a verified build is there"


def test_a_cache_with_no_verified_build_counts_as_not_downloaded(tmp_path, monkeypatch):
    (tmp_path / "clearcote" / "geoip").mkdir(parents=True)  # the SDK's location data lands here first
    monkeypatch.setattr(cc, "seats", lambda keys: [{"valid": None}])  # couldn't be checked: still tried
    assert cc.update({"clearcote_key": "k"}, str(tmp_path))["message"] == "Not downloaded yet"
    assert len(cc.download_job({"clearcote_key": "k"}, str(tmp_path))) == 1


def test_a_failed_first_download_says_which_browser(tmp_path, monkeypatch):
    monkeypatch.setattr(cc, "seats", lambda keys: [{"valid": True}])

    def download(**kw):
        raise RuntimeError("license server unreachable")

    _clearcote_sdk(monkeypatch, download)
    (job,) = cc.download_job({"clearcote_key": "k"}, str(tmp_path))
    with pytest.raises(RuntimeError, match="Couldn't download Clearcote: license server unreachable"):
        job.run()


def test_a_download_right_after_a_failed_one_waits_and_asks_itself(tmp_path, monkeypatch):
    monkeypatch.setattr(cc, "seats", lambda keys: [{"valid": True}])
    monkeypatch.setattr(cc, "PEER_QUIET", 0)
    answers = [RuntimeError("Clearcote PRO: the build lookup failed (another launch on this machine just failed to "
                            "reach it) and no earlier answer names an installed build."),
               RuntimeError("Clearcote PRO: the build lookup failed (HTTP 503: busy)")]

    def download(**kw):
        raise answers.pop(0)

    _clearcote_sdk(monkeypatch, download)
    (job,) = cc.download_job({"clearcote_key": "k"}, str(tmp_path))
    with pytest.raises(RuntimeError, match="HTTP 503"):
        job.run()
    assert answers == [], "asked once more, and the real reason is what shows"


def test_a_slow_persona_service_is_asked_again_but_a_refusal_is_not(monkeypatch):
    _persona = pytest.importorskip("clearcote._persona")
    calls, seen = [], []

    def fake(token, sel, host, profile_json=None, proxy=None, hosts=None, timeout=8.0):
        calls.append(timeout)
        if token == "refused":
            raise _persona.PersonaServiceError("the persona service refused this launch: HTTP 429")
        if len(calls) < 3:
            raise _persona.PersonaServiceError("no persona service answered (https://persona.clearcotelabs.com: "
                                               "The read operation timed out). The engine cannot start without a persona")
        return "persona", 1.0

    monkeypatch.setattr(_persona, "fetch_persona_token", fake)
    monkeypatch.setattr(_persona, "_masq_original_fetch", None, raising=False)
    cc.patient_persona(seen.append, pause=0)
    cc.patient_persona(seen.append, pause=0)  # every launch installs it again: it must not wrap itself
    assert _persona.fetch_persona_token("t", {}, {}, proxy=None) == ("persona", 1.0)
    assert calls == [cc.PERSONA_TIMEOUT] * 3, "each host gets longer than the SDK's 8 seconds"
    assert seen == ["Clearcote's persona service didn't answer, trying again (1)",
                    "Clearcote's persona service didn't answer, trying again (2)"]

    calls.clear()
    with pytest.raises(_persona.PersonaServiceError, match="refused"):
        _persona.fetch_persona_token("refused", {}, {})
    assert len(calls) == 1, "a refusal is an answer: no second try"
