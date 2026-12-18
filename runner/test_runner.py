import json
import time

import pytest

import runner

BASE = {
    "fingerprint_seed": 85126, "user_data_dir": "/tmp/x", "screen_w": 2560, "screen_h": 1440,
    "gpu_mode": "auto", "geoip": True, "timezone": "America/New_York", "locale": "en-US",
    "humanize": True, "human_preset": "careful", "allow_3p_cookies": True, "transparent_proxy": False,
    "portable_cookies": False, "search_engine": "google", "launch_args": ["--foo=1", " "],
    "extension_paths": ["/ext/a"], "proxy": " socks5://u:p@h:1 ",
}


def test_build_launch_maps_profile():
    kwargs, args = runner.build_launch(BASE, {"license_key": "k"}, cdp=True)
    assert args[0] == "--fingerprint=85126"
    assert "--fingerprint-screen-width=2560" in args and "--fingerprint-screen-height=1440" in args
    w, h = next(a for a in args if a.startswith("--window-size=")).split("=")[1].split(",")
    assert int(w) <= 2560 and int(h) <= 1440 - 119, "a window inside the claimed screen, so the wrapper doesn't maximize it"
    assert "--fingerprint-allow-3p-cookies" in args
    assert "--fingerprint-search-engine=google" in args
    assert "--foo=1" in args and " " not in args
    assert args[-1] == "--remote-debugging-port=0"
    assert not any(a.startswith("--fingerprint-gpu") for a in args)
    assert kwargs["proxy"] == "socks5://u:p@h:1"
    assert kwargs["geoip"] is True and "timezone" not in kwargs  # geoip wins over manual values
    assert kwargs["humanize"] and kwargs["human_preset"] == "careful"
    assert kwargs["extension_paths"] == ["/ext/a"] and kwargs["license_key"] == "k"
    assert kwargs["headless"] is False


def test_a_profile_opens_on_its_start_pages_its_saved_tabs_or_else_google(tmp_path):
    import asyncio

    async def check():
        # A session is always made inside the running loop (Python 3.9 ties its Event to that loop when made).
        s = runner.Session(None, {"start_urls": [" ", ""], "restore_tabs": True}, tmp_path)
        assert s.initial_urls() == ["https://www.google.com/"], "never a blank tab"
        s.profile["start_urls"] = ["https://example.com"]
        assert s.initial_urls() == ["https://example.com"]
        (tmp_path / "tabs.json").write_text('["https://example.org/a"]', encoding="utf-8")
        assert s.initial_urls() == ["https://example.org/a"]

    asyncio.run(check())


def test_build_launch_manual_geo_and_custom_gpu():
    p = {**BASE, "geoip": False, "gpu_mode": "custom", "gpu_vendor": "V", "gpu_renderer": "R", "proxy": ""}
    kwargs, args = runner.build_launch(p, {})
    assert kwargs["timezone"] == "America/New_York" and kwargs["locale"] == "en-US"
    assert "geoip" not in kwargs and kwargs["proxy"] is None
    assert "--fingerprint-gpu-vendor=V" in args and "--fingerprint-gpu-renderer=R" in args
    assert "--remote-debugging-port=0" not in args


def test_transparent_proxy_requires_http_auth():
    with pytest.raises(ValueError):
        runner.validate_profile({**BASE, "transparent_proxy": True})
    runner.validate_profile({**BASE, "transparent_proxy": True, "proxy": "http://u:p@h:8080"})


SOON = int(time.time()) + 30 * 86400  # inside the 400-day cookie limit


def test_parse_editthiscookie_json():
    data = json.dumps([{"name": "a", "value": "1", "domain": ".x.com", "path": "/", "expirationDate": SOON + 0.5,
                        "sameSite": "no_restriction", "secure": True, "httpOnly": True},
                       {"name": "b", "value": "2", "domain": "x.com", "session": True, "sameSite": "no_restriction"},
                       {"value": "nameless"}])
    a, b = runner.parse_cookies(data)
    assert a["expires"] == SOON + 0.5 and a["sameSite"] == "None" and a["httpOnly"]
    assert b["expires"] == -1 and b["sameSite"] == "Lax"  # None without Secure is downgraded


def test_a_session_cookie_written_with_expiry_0_or_an_odd_date_stays_a_session_cookie():
    # Taken as a time, 0 is long past: the browser dropped the cookie as it went in. Text that isn't a number failed
    # the whole import ("could not convert string to float").
    data = json.dumps([{"name": "a", "value": "1", "domain": "x.com", "expires": 0},
                       {"name": "b", "value": "2", "domain": "x.com", "expirationDate": "next year"},
                       {"name": "c", "value": "3", "domain": "x.com", "expirationDate": str(SOON)}])
    a, b, c = runner.parse_cookies(data)
    assert a["expires"] == -1 and b["expires"] == -1 and c["expires"] == SOON


def test_netscape_round_trip():
    cookies = [{"name": "sid", "value": "abc", "domain": ".x.com", "path": "/", "expires": SOON,
                "httpOnly": True, "secure": True, "sameSite": "Lax"},
               {"name": "t", "value": "v", "domain": "y.com", "path": "/p", "expires": -1,
                "httpOnly": False, "secure": False, "sameSite": "Lax"}]
    text = runner.format_cookies(cookies, "netscape")
    back = runner.parse_cookies(text)
    assert [(c["name"], c["domain"], c["path"], c["httpOnly"], c["secure"], c["expires"]) for c in back] == [
        ("sid", ".x.com", "/", True, True, float(SOON)), ("t", "y.com", "/p", False, False, -1)]


def test_json_round_trip():
    cookies = [{"name": "a", "value": "1", "domain": "x.com", "path": "/", "expires": -1,
                "httpOnly": False, "secure": True, "sameSite": "Strict"}]
    assert runner.parse_cookies(runner.format_cookies(cookies, "json")) == cookies


def test_unreachable_proxy_fails_fast():
    import socket
    import time
    import pytest
    from runner import check_proxy_reachable

    # A port nothing listens on: refused well before the time allowed (at once on a Mac or Linux, after about
    # two seconds on Windows, which tries a refused connection three times), with a readable message.
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    started = time.monotonic()
    with pytest.raises(RuntimeError, match=f"127.0.0.1:{port}"):
        check_proxy_reachable(f"socks5://u:p@127.0.0.1:{port}", timeout=6)
    assert time.monotonic() - started < 5

    with pytest.raises(RuntimeError, match="no host"):
        check_proxy_reachable("socks5://")


def test_a_profile_whose_proxy_doesnt_answer_is_not_opened(monkeypatch, tmp_path):
    import asyncio
    import socket

    opened = []

    async def never(*a, **k):
        opened.append(1)
    monkeypatch.setattr(runner, "open_context", never)
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    cfg = {"profile": {**BASE, "id": "p", "engine": "aliasmode-chromium", "user_data_dir": str(tmp_path / "u"), "proxy": f"socks5://u:secret@127.0.0.1:{port}"},
           "state_dir": str(tmp_path / "s")}
    with pytest.raises(RuntimeError, match=f"127.0.0.1:{port}.*wasn't opened") as e:
        asyncio.run(runner.run_launch(cfg))
    assert opened == [] and "secret" not in str(e.value)


def test_a_change_ip_link_is_opened_and_what_it_answers_is_kept_to_itself():
    import http.server
    import threading

    seen = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.path)
            code = 500 if "bad" in self.path else 200
            self.send_response(code); self.end_headers(); self.wfile.write(b'{"new_ip": "1.2.3.4", "key": "provider-secret"}')

        def log_message(self, *a):
            pass
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{srv.server_port}"
        assert runner.oneshot_proxy_change_ip({"url": f" {base}/rotate?key=k "}) == {"status": 200}
        assert seen == ["/rotate?key=k"]
        with pytest.raises(RuntimeError, match="answered 500"):
            runner.oneshot_proxy_change_ip({"url": f"{base}/bad"})
        with pytest.raises(RuntimeError, match="web address"):
            runner.oneshot_proxy_change_ip({"url": "file:///etc/passwd"})
    finally:
        srv.shutdown()


def test_a_proxy_test_says_the_exit_country(monkeypatch):
    import cloakbrowser.geoip as g
    monkeypatch.setattr(g, "resolve_proxy_geo_with_ip", lambda proxy: ("Europe/Athens", "el-GR", "5.6.7.8"))
    monkeypatch.setattr(runner, "exit_country", lambda ip: "GR" if ip == "5.6.7.8" else None)
    got = runner.oneshot_test_proxy({"proxy": ""})
    assert (got["ip"], got["country"], got["timezone"]) == ("5.6.7.8", "GR", "Europe/Athens")
    # The core writes a warm-up's start with nine digits of a second, which Python before 3.11 doesn't read.
    plan = runner.oneshot_warmup_upkeep({"profile": {"fingerprint_seed": 7}, "timezone": "Europe/Athens", "country": "GR", "born": "2026-11-20T10:00:00.123456789Z"})
    assert plan["sessions"]
    # A proxy written as host:port is an HTTP one: the lookup, which reads a URL, is given it as one (without the
    # scheme it found no exit, and a working proxy failed its test).
    asked = []
    monkeypatch.setattr(g, "resolve_proxy_geo_with_ip", lambda proxy: asked.append(proxy) or ("Europe/Athens", "el-GR", "5.6.7.8"))
    monkeypatch.setattr(runner, "check_proxy_reachable", lambda proxy: None)
    runner.oneshot_test_proxy({"proxy": " user:pw@1.2.3.4:8000 "})
    runner.oneshot_test_proxy({"proxy": "socks5://1.2.3.4:1080"})
    assert asked == ["http://user:pw@1.2.3.4:8000", "socks5://1.2.3.4:1080"]


def test_cloak_launch_uses_installed_build(monkeypatch, tmp_path):
    # A new CloakBrowser release must not be downloaded inside a launch (the profile sat at "Starting" for minutes);
    # the background updater installs it.
    import asyncio
    import cloakbrowser

    seen = {}

    async def fake_launch(udd, args=None, **kwargs):
        seen["auto_update"] = runner.os.environ.get("CLOAKBROWSER_AUTO_UPDATE")
        return "ctx"

    monkeypatch.delenv("CLOAKBROWSER_AUTO_UPDATE", raising=False)
    monkeypatch.setattr(cloakbrowser, "launch_persistent_context_async", fake_launch)
    profile = {"id": "p", "name": "p", "engine": "cloak", "user_data_dir": str(tmp_path), "fingerprint_seed": 7}
    assert asyncio.run(runner.open_context(profile, {}, {}, tmp_path, headless=True)) == "ctx"
    assert seen["auto_update"] == "false"


def test_cookie_access_on_a_stopped_profile_can_reach_nothing(monkeypatch, tmp_path):
    # Without a proxy the headless browser would use the Mac's own connection, extensions and all.
    import asyncio
    import cloakbrowser

    seen = {}

    async def fake_launch(udd, args=None, **kwargs):
        seen.update(kwargs, args=args)
        return "ctx"

    monkeypatch.setattr(cloakbrowser, "launch_persistent_context_async", fake_launch)
    profile = {"id": "p", "engine": "cloak", "user_data_dir": str(tmp_path), "fingerprint_seed": 7, "proxy": "http://u:p@proxy:8080",
               "geoip": True, "extension_paths": ["/Users/x/wallet"], "start_urls": ["https://example.com"]}
    asyncio.run(runner.open_context(profile, {}, {}, tmp_path, headless=True, offline=True))
    assert seen["proxy"] == runner.OFFLINE_PROXY and "geoip" not in seen and "extension_paths" not in seen


def test_a_browser_closes_even_when_its_tabs_cant_be_saved(tmp_path):
    import asyncio

    class Page:
        url = "https://example.com/"

    class Ctx:
        pages = [Page()]
        closed = False

        async def close(self):
            self.closed = True

    async def check():
        ctx = Ctx()
        s = runner.Session(ctx, {}, tmp_path / "gone" / "deeper")   # a folder that isn't there: the write fails
        await s.stop()
        assert ctx.closed and s.done.is_set()

    asyncio.run(check())


def test_cookies_a_backup_carried_go_in_once_then_their_file_is_gone(tmp_path):
    import asyncio

    class Ctx:
        added: list = []

        async def add_cookies(self, cookies):
            self.added.extend(cookies)

    ctx = Ctx()
    asyncio.run(runner.put_carried_cookies(ctx, tmp_path))  # nothing carried: nothing happens
    assert ctx.added == []
    carried = tmp_path / runner.CARRIED_COOKIES
    carried.write_text(json.dumps([{"name": "sid", "value": "1", "domain": ".shop.example", "path": "/", "expires": time.time() + 3600,
                                    "httpOnly": True, "secure": True, "sameSite": "Lax"}]), encoding="utf-8")
    asyncio.run(runner.put_carried_cookies(ctx, tmp_path))
    assert [c["name"] for c in ctx.added] == ["sid"] and ctx.added[0]["httpOnly"]
    assert not carried.exists()

    # The browser takes all or none: one cookie it refuses doesn't cost the others, or stop every launch after it.
    class Picky(Ctx):
        async def add_cookies(self, cookies):
            if any(c["name"] == "bad" for c in cookies):
                raise RuntimeError("Invalid cookie fields")
            self.added.extend(cookies)

    picky = Picky()
    picky.added = []
    cookie = lambda name: {"name": name, "value": "1", "domain": ".shop.example", "path": "/"}
    carried.write_text(json.dumps([cookie("a"), cookie("bad"), cookie("b")]), encoding="utf-8")
    asyncio.run(runner.put_carried_cookies(picky, tmp_path))
    assert [c["name"] for c in picky.added] == ["a", "b"] and not carried.exists()
    # None taken: the browser is in trouble, and they wait for the next launch.
    carried.write_text(json.dumps([cookie("bad")]), encoding="utf-8")
    with pytest.raises(RuntimeError):
        asyncio.run(runner.put_carried_cookies(picky, tmp_path))
    assert carried.exists()
    # Not a file Masq can read: set aside, so the profile opens.
    carried.write_bytes(b"[{\xff")
    asyncio.run(runner.put_carried_cookies(picky, tmp_path))
    assert not carried.exists() and (tmp_path / (runner.CARRIED_COOKIES + ".unread")).exists()


def test_replies_hide_proxy_logins_and_never_carry_nan(capsys):
    import io
    assert runner.redact("--proxy-server=http://user:pa:ss@1.2.3.4:8080 socks5://u:@h:1") == "--proxy-server=http://•••@1.2.3.4:8080 socks5://•••@h:1"
    assert runner.redact("https://example.com/a@b and mailto:x@y.z") == "https://example.com/a@b and mailto:x@y.z"
    # A password with an @ in it is hidden to its end, with or without a scheme before the login.
    assert runner.redact("http://user:p@ss@1.2.3.4:8080 failed") == "http://•••@1.2.3.4:8080 failed"
    assert runner.redact("proxy user:p@ss@1.2.3.4:8080 failed") == "proxy •••@1.2.3.4:8080 failed"
    # A password with a / in it is hidden whole too; an address with an @ in its path stays as it is.
    assert runner.redact("http://user:pa/ss@1.2.3.4:8080 failed") == "http://•••@1.2.3.4:8080 failed"
    assert runner.redact("socks5://u:a/b@c@h.example:1080, retrying") == "socks5://•••@h.example:1080, retrying"
    assert runner.redact("proxy user:pa/s@s@1.2.3.4:8080 failed") == "proxy •••@1.2.3.4:8080 failed"
    assert runner.redact("at https://www.tiktok.com:443/@name and https://x.com/a@b") == "at https://www.tiktok.com:443/@name and https://x.com/a@b"
    assert runner.redact("'http://u:p/w@h:1' and 'http://v:q@g:2'") == "'http://•••@h:1' and 'http://•••@g:2'"
    # Clearcote's engine takes the login in a switch of its own, which a launch error repeats.
    assert runner.redact("chrome --socks5-credentials=user:secret --proxy-auth=u:p@ss --lang=en") == "chrome --socks5-credentials=••• --proxy-auth=••• --lang=en"
    out = io.StringIO()
    monkey = runner._PROTO
    runner._PROTO = out
    try:
        runner.emit({"event": "reply", "data": {"n": float("nan"), "list": [1.5, float("-inf")]}})
        # Half an emoji (a title the site cut short): the core can't read "\\ud83d" on its own and skipped the line.
        runner.emit({"event": "reply", "data": {"title \ud83d": ["cut \ud83d", "\ude00 tail", "whole 😀", "\\ud83d"]}})
    finally:
        runner._PROTO = monkey
    first, second = out.getvalue().splitlines()
    assert json.loads(first) == {"event": "reply", "data": {"n": None, "list": [1.5, None]}}
    assert json.loads(second) == {"event": "reply", "data": {"title �": ["cut �", "� tail", "whole 😀", "\\ud83d"]}}


def _runner_with_nobody_reading(code: str, stdin: str = "") -> tuple:
    """Runs `code` in a Python of its own whose stdout nobody reads any more, as after Masq quit: (exit code, stderr)."""
    import os
    import subprocess
    read, write = os.pipe()
    os.close(read)
    try:
        done = subprocess.run([runner.sys.executable, "-c", f"import sys; sys.path.insert(0, {os.path.dirname(runner.__file__)!r})\n{code}"],
                              input=stdin, stdout=write, stderr=subprocess.PIPE, text=True, timeout=60)
    finally:
        os.close(write)
    return done.returncode, done.stderr


def test_a_runner_whose_core_is_gone_ends_quietly(tmp_path):
    """Masq quit while a reply was on its way: emit raised BrokenPipeError, then again from the handler that reports
    errors, and Python once more as it ended."""
    assert _runner_with_nobody_reading("import runner\nsys.argv = ['runner', 'oneshot', 'extension_check']\nsys.exit(runner.main())", "{}\n") == (0, "")
    assert _runner_with_nobody_reading("import runner\nprint(runner.emit({'event': 'ready'}), runner.emit({'event': 'closed'}))") == (0, "False False\n")
    # A launch that hasn't opened its browser yet stops there, and a first start's downloads stop too.
    code, said = _runner_with_nobody_reading("import runner\ntry:\n    runner.opening('Downloading')\nexcept ConnectionError as e:\n    print(e)")
    assert (code, said) == (0, "Masq closed while the browser was starting\n")
    slow = """
import time, engines, runner
engines.downloads = lambda folder, skip: [engines.Download("A browser", 10, lambda: 0, lambda: time.sleep(30))]
runner.oneshot_setup({"engines_dir": ""})
"""
    # A command answered into the closed pipe ended the reading of commands, so the browser and its runner stayed for good.
    left = """
import asyncio, sys, runner
class Session:
    ctx = None
    async def stop(self):
        print("browser closed")
        self.done.set()
async def main():
    session = Session()
    session.done = asyncio.Event()
    await asyncio.wait_for(runner.read_stdin_lines(session), 20)
asyncio.run(main())
"""
    assert _runner_with_nobody_reading(left, '{"id": 1, "cmd": "no_such_command"}\n') == (0, "browser closed\n")
    began = runner.time.monotonic()
    assert _runner_with_nobody_reading(slow) == (0, "")
    assert runner.time.monotonic() - began < 20


def test_urllib3s_note_about_libressl_stays_out_of_the_log():
    import os
    import subprocess
    code = f"import sys; sys.path.insert(0, {os.path.dirname(runner.__file__)!r})\nimport runner, urllib3, warnings\nwarnings.warn('something else')"
    said = subprocess.run([runner.sys.executable, "-c", code], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, timeout=60).stderr
    assert "LibreSSL" not in said and "something else" in said, said


def _cloak(monkeypatch, installed=False, valid=("good",)):
    import tempfile

    import cloakbrowser
    import cloakbrowser.download as dl
    got = {}
    monkeypatch.setattr(tempfile, "tempdir", tempfile.tempdir)  # cloak_download points it at its own folder
    monkeypatch.setattr(dl, "binary_info", lambda release_channel=None: {"installed": installed, "version": "158" if installed else None})
    monkeypatch.setattr(cloakbrowser, "validate_license", lambda key: type("I", (), {"valid": key in valid})())
    monkeypatch.setattr(dl, "ensure_binary", lambda license_key, release_channel: got.setdefault("key", license_key) and "/chrome")
    return got


def test_cloakbrowser_downloads_at_setup_only_with_an_accepted_key_from_settings(tmp_path, monkeypatch):
    got = _cloak(monkeypatch)
    assert runner.cloak_download({}, str(tmp_path)) == [], "no key file of another app is used"
    assert runner.cloak_download({"license_keys": ["bad"]}, str(tmp_path)) == []
    (job,) = runner.cloak_download({"license_keys": ["bad", "good"]}, str(tmp_path))
    assert (job.label, job.estimated) == ("CloakBrowser", True)
    job.run()
    assert got["key"] == "good"


def test_setup_says_when_the_runners_python_lacks_a_package(tmp_path, monkeypatch):
    """Run from source, `python3` may be one without the packages, while an updated CloakBrowser wrapper in the engines
    folder still imports: setup logged "No module named 'httpx'" and answered that nothing was left to download."""
    import cloakbrowser.download  # noqa: F401  (known before it is hidden below)

    skip = ["aliasmode-chromium", "aliasmode-firefox"]
    monkeypatch.setitem(runner.sys.modules, "cloakbrowser.download", None)   # importing it now fails
    nothing = {"engines_dir": str(tmp_path), "skip": skip, "settings": {}}
    assert runner.oneshot_setup(nothing) == {"downloaded": []}, "no key: CloakBrowser isn't asked for at all"
    with pytest.raises(ImportError):
        runner.oneshot_setup({**nothing, "settings": {"license_keys": ["good"]}})
    said = runner.plain(ModuleNotFoundError("No module named 'httpx'"))
    assert "package httpx" in said and "--deps" in said and runner.sys.executable in said
    monkeypatch.setattr(runner.sys, "frozen", True, raising=False)
    assert runner.plain(ModuleNotFoundError("No module named 'httpx'")) == "No module named 'httpx'"


def test_cloakbrowser_already_downloaded_is_left_to_its_update(tmp_path, monkeypatch):
    _cloak(monkeypatch, installed=True)
    assert runner.cloak_download({"license_keys": ["good"]}, str(tmp_path)) == []


def test_cloakbrowser_update_leaves_the_first_download_to_setup(monkeypatch):
    _cloak(monkeypatch, installed=False)
    assert runner.update_cloakbrowser({"license_keys": ["good"]})["message"] == "Not downloaded yet"


def test_https_trusts_certifis_roots_besides_the_systems():
    """A fresh Windows lacks the roots of Clearcote's hosts until its own network code fetches them, and the Clearcote
    SDK's urllib reads only the system store."""
    import ssl
    from pathlib import Path

    import certifi

    bundled = Path(certifi.where()).read_text().count("BEGIN CERTIFICATE")
    assert ssl.create_default_context().cert_store_stats()["x509_ca"] >= bundled
    assert ssl._create_default_https_context is ssl.create_default_context


def test_cloakbrowser_keeps_playwrights_features_and_never_copies_itself(monkeypatch):
    import engines

    p = {**BASE, "launch_args": ["--disable-features=Mine"]}
    _, args = runner.build_launch(p, {}, cdp=True)
    lists = [a for a in args if a.startswith("--disable-features=")]
    assert len(lists) == 1 and args[-1] == "--remote-debugging-port=0" and engines.NO_RESTORE_BUBBLE in args
    feats = lists[0].split("=", 1)[1].split(",")
    assert set(engines.playwright_disabled_features()) | {"Mine", engines.NO_CODE_SIGN_CLONE} == set(feats)
    # Playwright's list unreadable: the launch stays as it was, so Playwright's own list isn't switched off.
    monkeypatch.setattr(engines, "playwright_disabled_features", lambda: None)
    _, args = runner.build_launch(p, {})
    assert [a for a in args if a.startswith("--disable-features=")] == ["--disable-features=Mine"]
