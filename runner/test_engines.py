import asyncio
import json
import os
import threading
import time
from pathlib import Path

import pytest

import engines
from engines import Build, Geo
from runner import parse_cookies

EXE = Path("/x/Chromium.app/Contents/MacOS/Chromium")
BASE = {"fingerprint_seed": 12345, "screen_w": 1728, "screen_h": 1117, "proxy": "", "launch_args": [], "extension_paths": []}


def chromium_args(**profile):
    return engines.chromium_options({**BASE, **profile}, EXE, Geo("Europe/Berlin", "de-DE", "203.0.113.7"), headless=False, cdp=False)["args"]


def test_chromium_identity_and_window_fit_the_claimed_screen():
    args = chromium_args()
    assert "--fingerprint=12345" in args and f"--fingerprint-platform={engines.HOST_OS}" in args and "--fingerprint-noise" in args
    assert "--fingerprint-timezone=Europe/Berlin" in args and "--fingerprint-locale=de-DE" in args
    w, h = next(a for a in args if a.startswith("--window-size=")).split("=")[1].split(",")
    assert int(w) <= 1728 and int(h) <= 1117 - 119, "window must fit inside the screen minus menu bar and Dock"
    assert not any(a.startswith(("--proxy-server", "--fingerprint-webrtc-ip")) for a in args), "no proxy, no WebRTC override"


def test_chromium_proxy_keeps_credentials_and_pins_webrtc_to_the_exit():
    args = chromium_args(proxy="socks5h://u:p@proxy.example:1080")
    assert "--proxy-server=socks5://u:p@proxy.example:1080" in args  # the engine refuses socks5h with a login
    assert "--fingerprint-webrtc-ip=203.0.113.7" in args
    assert "--force-webrtc-ip-handling-policy=disable_non_proxied_udp" in args


def test_an_ipv6_proxy_keeps_its_brackets():
    import clearcote_engine
    assert engines._firefox_proxy("http://u:p@[2001:db8::1]:8080")[0] == {"server": "http://[2001:db8::1]:8080", "username": "u", "password": "p"}
    assert clearcote_engine.proxy_option("socks5h://[2001:db8::1]:1080") == {"server": "socks5://[2001:db8::1]:1080"}
    assert engines._firefox_proxy("socks5://u:p@[2001:db8::1]:1080")[1] == ("2001:db8::1", 1080, "u", "p")


def test_a_proxy_login_can_never_be_read_as_proxy_rules():
    """--proxy-server is a list of rules: with `=` in the login the engine used no proxy at all and loaded sites from
    the computer's own address, with `;` or `,` it signed in as someone else (measured on AliasMode Chromium 159,
    which reads %XX back). Whatever the login holds, only letters, digits, -._~ and %XX reach the flag."""
    made = {
        "http://user:pa=ss@h:8080": "http://user:pa%3Dss@h:8080",
        "http://user:pa;ss@h:8080": "http://user:pa%3Bss@h:8080",
        "http://user:pa,ss@h:8080": "http://user:pa%2Css@h:8080",
        "socks5h://us=er:p@ss:w;or,d %x@h:1080": "socks5://us%3Der:p%40ss%3Aw%3Bor%2Cd%20%25x@h:1080",
        "user-session=abc:p%40ss%3D@h:3128": "http://user-session%3Dabc:p%40ss%3D@h:3128",  # written safely already: unchanged
        "SOCKS5H://u:p@h:1080/": "socks5://u:p@h:1080",
        "h:3128": "http://h:3128",
        "http://[::1]:8080": "http://[::1]:8080",
        "socks5://u:@h:1": "socks5://u:@h:1",
    }
    for proxy, flag in made.items():
        assert engines._chromium_proxy(proxy) == flag, proxy
        login = flag.split("://")[1].rpartition("@")[0]
        assert not set(login) & set("=;, @/"), f"{proxy}: {login}"


def test_chromium_extensions_are_allowed_through_playwright_defaults():
    opts = engines.chromium_options({**BASE, "extension_paths": ["/ext/a"]}, EXE, Geo(), headless=False, cdp=True)
    assert f"--load-extension={os.path.abspath('/ext/a')}" in opts["args"] and "--remote-debugging-port=0" in opts["args"]
    assert "--disable-extensions" in opts["ignore_default_args"] and "--enable-automation" in opts["ignore_default_args"]
    assert opts["chromium_sandbox"] is True, "no --no-sandbox warning bar, sandbox stays on"


def test_chromium_no_sandbox_is_opt_in(monkeypatch):
    monkeypatch.setenv("MASQ_NO_SANDBOX", "1")
    opts = engines.chromium_options(BASE, EXE, Geo(), headless=False, cdp=False)
    assert opts["chromium_sandbox"] is False
    monkeypatch.delenv("MASQ_NO_SANDBOX", raising=False)
    opts = engines.chromium_options(BASE, EXE, Geo(), headless=False, cdp=False)
    assert opts["chromium_sandbox"] is True


def test_firefox_proxy_option_or_relay():
    assert engines._firefox_proxy("") == (None, None)
    assert engines._firefox_proxy("http://u%40x:p@h:8080") == ({"server": "http://h:8080", "username": "u@x", "password": "p"}, None)
    assert engines._firefox_proxy("socks5://h:1080") == ({"server": "socks5://h:1080"}, None)
    assert engines._firefox_proxy("socks5h://us%20er:pw@h:1081") == (None, ("h", 1081, "us er", "pw"))


def test_imported_cookie_expiry_is_capped_at_400_days():
    far = time.time() + 5 * 365 * 86400
    [c] = parse_cookies(f'[{{"name":"a","value":"1","domain":".x.com","expirationDate":{far}}}]')
    assert c["expires"] <= time.time() + 400 * 86400 + 5
    [s] = parse_cookies('[{"name":"b","value":"1","domain":".x.com","session":true}]')
    assert s["expires"] == -1


def test_unsupported_engine_is_refused(tmp_path):
    with pytest.raises(ValueError):
        engines.ensure(tmp_path, "netscape")


def test_socks_relay_adds_the_login_and_passes_names():
    async def scenario():
        seen = {}

        async def upstream(r, w):
            _, n = await r.readexactly(2)
            seen["methods"] = await r.readexactly(n)
            w.write(b"\x05\x02")
            _, ul = await r.readexactly(2)
            user = await r.readexactly(ul)
            pw = await r.readexactly((await r.readexactly(1))[0])
            seen["login"] = (user, pw)
            w.write(b"\x01\x00")
            _, _, _, atyp = await r.readexactly(4)
            name = await r.readexactly((await r.readexactly(1))[0])
            await r.readexactly(2)
            seen["target"] = (atyp, name)
            w.write(b"\x05\x00\x00\x01" + bytes(6))
            w.write(await r.readexactly(4))  # echo
            await w.drain()

        srv = await asyncio.start_server(upstream, "127.0.0.1", 0)
        relay = engines.SocksRelay("127.0.0.1", srv.sockets[0].getsockname()[1], "user", "secret")
        port = await relay.start()
        r, w = await asyncio.open_connection("127.0.0.1", port)
        w.write(b"\x05\x01\x00")
        assert await r.readexactly(2) == b"\x05\x00"  # no login on the loopback side
        w.write(b"\x05\x01\x00\x03" + bytes([11]) + b"example.com" + (443).to_bytes(2, "big"))
        reply = await r.readexactly(10)
        w.write(b"ping")
        echoed = await r.readexactly(4)
        w.close()
        relay.close()
        srv.close()
        return seen, reply, echoed

    seen, reply, echoed = asyncio.run(scenario())
    assert seen["methods"] == b"\x02" and seen["login"] == (b"user", b"secret")
    assert seen["target"] == (3, b"example.com"), "the name goes to the proxy, so DNS stays there"
    assert reply[1] == 0 and echoed == b"ping"


# ---------------------------------------------------------------------------
# Updates
# ---------------------------------------------------------------------------

CHROMIUM_TS = '''
const OWN_VERSION = "159.0.8154.34";
const OWN_RELEASE = "aliasmode.1";
const MACOS_BUILD = {
  root: `aliasmode-chromium-${OWN_VERSION}-macos-arm64`,
  url: `${OWN_RELEASE_URL}/aliasmode-chromium-${OWN_VERSION}-macos-arm64.zip`,
  dir: `chromium-${OWN_VERSION}-${OWN_RELEASE}`,
  archiveSha256: "03e4fb374a39159ed83cfc8248cec119ad94cc5669d3f33a3e99aa5f1da2f04c",
  size: 167691557,
  executable: "Chromium.app/Contents/MacOS/Chromium",
  executableSha256: "cb03f4622ea0dbbcb4fc0a5b8a2a3d63ed2e59f427230d4dcb6d494fdabf1744",
};
'''
FIREFOX_TS = '''
export const FIREFOX_RUNTIME_VERSION = "159.0-beta.43";
const FIREFOX_RUNTIME_RELEASE = `aliasmode-runtime-${FIREFOX_RUNTIME_VERSION}-r2`;
  {
    platform: "darwin", arch: "arm64", executablePath: "AliasMode.app/Contents/MacOS/aliasmode",
    archiveSha256: "5364fe03c38bf815604715628e059e8eb689e23f4ad747499906bf71b049d108",
    executableSha256: "2ae46440c758f1dfc74c2be6f5fd95f9bc85f60cab6ae8afbc2e4c4762ff3c05",
  },
'''


# The layout AliasMode's app switched to on 2026-11-29: each target's hashes in one PINS table, spread into the build.
CHROMIUM_TS_PINS = '''
const OWN_VERSION = "159.0.8154.34";
const OWN_RELEASE = "aliasmode.1";
const PINS = {
  windows: {
    archiveSha256: "eb6eb8dc1f11d728f7e4546fefd3433e23e367878c203ab4f2099a41d113b9c3",
    size: 214909917,
    executableSha256: "e0a1b141108654a41fc4d03d1f6f95c92f16af954e5d8f16bec73a9aba24afcb",
  },
  macosArm64: {
    archiveSha256: "03e4fb374a39159ed83cfc8248cec119ad94cc5669d3f33a3e99aa5f1da2f04c",
    size: 167691557,
    executableSha256: "cefb8981ec7f4bb55ba94434251f7986d39e448e80a59a407953843690a5aefa",
  },
};
const MACOS_BUILD = {
  root: `aliasmode-chromium-${OWN_VERSION}-macos-arm64`,
  url: `${OWN_RELEASE_URL}/aliasmode-chromium-${OWN_VERSION}-macos-arm64.zip`,
  dir: ALIASMODE_CHROMIUM_RUNTIME_DIR,
  ...PINS.macosArm64,
  executable: "Chromium.app/Contents/MacOS/Chromium",
  keepAlive: true,
};
'''


def test_chromium_pin_follows_the_pins_table_the_build_spreads_in():
    cr = engines.parse_chromium_pin(CHROMIUM_TS_PINS, 1, "macos-arm64")
    assert cr.version == "159.0.8154.34" and cr.executable == "Chromium.app/Contents/MacOS/Chromium"
    assert cr.archive_sha256.startswith("03e4fb37") and cr.executable_sha256.startswith("cefb8981"), "the Mac entry, not Windows"
    with pytest.raises(ValueError):
        engines.parse_chromium_pin(CHROMIUM_TS_PINS.replace("...PINS.macosArm64", "...PINS.macosX64"), 1, "macos-arm64")


def test_pins_are_read_from_aliasmodes_app_source():
    cr = engines.parse_chromium_pin(CHROMIUM_TS, 1, "macos-arm64")
    assert (cr.version, cr.release, cr.dir) == ("159.0.8154.34", "aliasmode.1", "aliasmode-chromium-159.0.8154.34-aliasmode.1")
    assert cr.url.endswith("/v159.0.8154.34-aliasmode.1/aliasmode-chromium-159.0.8154.34-macos-arm64.zip")
    ff = engines.parse_firefox_pin(FIREFOX_TS, 1, "macos-arm64")
    assert (ff.version, ff.release) == ("159.0-beta.43", "r2")
    assert ff.url.endswith("/aliasmode-runtime-159.0-beta.43-r2/aliasmode-159.0-beta.43-mac.arm64.zip")
    with pytest.raises(ValueError):
        engines.parse_firefox_pin(FIREFOX_TS.replace("AliasMode.app/", "../../"), 1, "macos-arm64")
    with pytest.raises(ValueError):
        engines.parse_chromium_pin(CHROMIUM_TS.replace("macos-arm64", "windows-x64"), 1, "macos-arm64")


FIXTURES = Path(__file__).parent / "fixtures"


@pytest.mark.parametrize("target", ["windows-x64", "linux-x64", "macos-arm64", "macos-x64"])
def test_every_computer_gets_its_own_build_from_aliasmodes_pins(target):
    # A copy of the pin files on AliasMode's main branch (2026-12-03); Masq ships the same builds built in.
    cr = engines.parse_chromium_pin((FIXTURES / "aliasmode-chromium.ts").read_text(), 0, target)
    ff = engines.parse_firefox_pin((FIXTURES / "aliasmode-firefox-install.ts").read_text(), 0, target)
    built_in = engines.pinned_builds(target)
    for got, want in ((cr, built_in[engines.CHROMIUM]), (ff, built_in[engines.FIREFOX])):
        assert (got.url, got.archive_sha256, got.executable_sha256, got.executable, got.root) == \
               (want.url, want.archive_sha256, want.executable_sha256, want.executable, want.root)
    assert cr.url.endswith(engines.CHROMIUM_TARGETS[target][1]) and ff.url.endswith(engines.FIREFOX_TARGETS[target][1])


def test_chromium_flags_follow_the_computer(monkeypatch):
    for plat, flag in (("darwin", "--use-mock-keychain"), ("win32", "--ignore-gpu-blocklist"), ("linux", "--password-store=basic")):
        monkeypatch.setattr(engines.sys, "platform", plat)
        args = chromium_args()
        assert flag in args
        assert not {"--use-mock-keychain", "--ignore-gpu-blocklist", "--password-store=basic"} - {flag} & set(args)


@pytest.fixture
def older_builds(monkeypatch):
    """Built-in builds older than the fixtures' 159 pins, so those count as updates."""
    old = {
        engines.CHROMIUM: engines.chromium_build("155.0.8059.85", "aliasmode.5", 159506881, "5723d95c1d13e5efa6eba581ff799472cb9f4042a6a46961f43ba7eac7f78084",
                                                 "cb03f4622ea0dbbcb4fc0a5b8a2a3d63ed2e59f427230d4dcb6d494fdabf1744", target="macos-arm64"),
        engines.FIREFOX: engines.firefox_build("156.0.1-beta.36", "r14", 145483556, "64b56f0c6a8aa0a9e4ec2ffe058060131dfd385692747a717fabea6c4d2424bc",
                                               "2ae46440c758f1dfc74c2be6f5fd95f9bc85f60cab6ae8afbc2e4c4762ff3c05", target="macos-arm64"),
    }
    monkeypatch.setattr(engines, "BUILDS", old)
    return old


def test_newer_compares_version_then_rebuild(older_builds):
    b = engines.BUILDS[engines.FIREFOX]
    assert engines._newer(engines.parse_firefox_pin(FIREFOX_TS, 1, "macos-arm64"), b)
    assert engines._newer(Build(**{**b.__dict__, "release": "r15"}), b)
    assert not engines._newer(b, b)
    assert not engines._newer(Build(**{**b.__dict__, "release": "r13"}), b), "never downgrade"
    final, beta = Build(**{**b.__dict__, "version": "156.0.1", "release": "r15"}), Build(**{**b.__dict__, "version": "156.0.1-beta.36", "release": "r14"})
    assert engines._newer(final, beta) and not engines._newer(beta, final), "a release comes after its own betas"


def test_active_build_round_trip_and_prune(tmp_path, older_builds):
    assert engines.active_build(tmp_path, engines.CHROMIUM) == engines.BUILDS[engines.CHROMIUM]
    new = engines.parse_chromium_pin(CHROMIUM_TS, 5, "macos-arm64")
    engines._set_active(tmp_path, engines.CHROMIUM, new)
    assert engines.active_build(tmp_path, engines.CHROMIUM) == new
    assert engines.active_build(tmp_path, engines.FIREFOX) == engines.BUILDS[engines.FIREFOX]
    for d in ["aliasmode-chromium-150.0-aliasmode.1", new.dir, engines.BUILDS[engines.CHROMIUM].dir, "aliasmode-firefox-156.0.1-beta.36-r14"]:
        (tmp_path / d).mkdir()
    (tmp_path / ".aliasmode-chromium-150.0-aliasmode.1.part").write_text("x")
    engines._prune(tmp_path, engines.CHROMIUM, {new.dir, engines.BUILDS[engines.CHROMIUM].dir})
    left = sorted(p.name for p in tmp_path.iterdir())
    assert left == sorted([engines.ACTIVE_FILE, engines.ACTIVE_LOCK, new.dir, engines.BUILDS[engines.CHROMIUM].dir, "aliasmode-firefox-156.0.1-beta.36-r14"])


def test_firefox_user_agent_follows_the_installed_version():
    cfg = {"navigator.userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:156.0) Gecko/20100101 Firefox/156.0"}
    engines._firefox_version(cfg, "159")
    assert cfg["navigator.userAgent"].endswith("rv:159.0) Gecko/20100101 Firefox/159.0")


def test_a_build_that_fails_its_check_is_not_switched_to(tmp_path, monkeypatch, older_builds):
    cur = engines.BUILDS[engines.CHROMIUM]
    exe = tmp_path / cur.dir / cur.executable
    exe.parent.mkdir(parents=True)
    exe.write_text("x")
    new = engines.parse_chromium_pin(CHROMIUM_TS, 5, "macos-arm64")
    monkeypatch.setattr(engines, "supported_host", lambda: True)
    monkeypatch.setattr(engines, "pinned_upstream", lambda e: new)

    def broken(root, b, progress):
        (root / b.dir).mkdir()
        raise RuntimeError("archive didn't match")
    monkeypatch.setattr(engines, "_install", broken)
    r = engines.update(tmp_path, engines.CHROMIUM)
    assert r["status"] == "failed" and "kept" in r["message"]
    assert engines.active_build(tmp_path, engines.CHROMIUM) == cur and not (tmp_path / new.dir).exists()

    monkeypatch.setattr(engines, "pinned_upstream", lambda e: cur)
    assert engines.update(tmp_path, engines.CHROMIUM)["status"] == "current"
    assert engines.update(tmp_path, engines.FIREFOX)["status"] == "skipped", "an engine never downloaded isn't fetched"


def test_firefox_is_offered_only_screens_its_generator_really_draws(tmp_path):
    """The app lists these for AliasMode Firefox profiles. Any other size comes out different or not at all."""
    import random

    pytest.importorskip("camoufox")
    from browserforge.fingerprints import Screen
    from camoufox.fingerprints import generate_fingerprint

    sizes = engines.firefox_screens()
    assert [1920, 1080] in sizes, "new profiles start at this size"
    # The recordings of real computers have fewer sizes for Linux and Windows than for Macs.
    assert len(sizes) >= (5 if engines.HOST_OS == "macos" else 1) and all((w, h) in engines.SCREENS for w, h in sizes)
    for w, h in sizes:
        for seed in engines.FIREFOX_SCREEN_SEEDS:
            random.seed(seed)
            got = generate_fingerprint(screen=Screen(min_width=w, max_width=w, min_height=h, max_height=h), os=engines.HOST_OS).screen
            assert (got.width, got.height) == (w, h)
    status = engines.status(tmp_path)
    assert status[engines.FIREFOX]["screens"] == sizes and "screens" not in status[engines.CHROMIUM]


def test_firefox_asked_for_a_screen_no_mac_has_still_gets_a_device(tmp_path, monkeypatch):
    import camoufox.utils

    asked = []

    def options(**kw):
        asked.append(kw["screen"])
        if kw["screen"] is not None:
            raise ValueError("No headers based on this input can be generated.")
        return {"env": engines._chunked_env("CAMOU_CONFIG", json.dumps({"screen.width": 1440, "screen.height": 900})), "firefox_user_prefs": {}}
    monkeypatch.setattr(camoufox.utils, "launch_options", options)
    profile = {"fingerprint_seed": 12345, "screen_w": 1680, "screen_h": 1050}
    config, _ = engines.firefox_device(profile, tmp_path / "MacOS" / "aliasmode", tmp_path, "159.0")
    assert config["screen.width"] == 1440 and len(asked) == 2 and asked[1] is None
    asked.clear()
    assert engines.firefox_device(profile, tmp_path / "MacOS" / "aliasmode", tmp_path, "159.0")[0] == config and not asked, "kept for the next launch"


def _fake_install(fail=None):
    """Stands in for a real download: writes the archive in two halves, then the executable."""
    def install(root, b, progress):
        part = engines._part(root, b)
        part.write_bytes(b"x" * (b.size // 2))
        time.sleep(0.6)  # long enough for a report of the half
        part.unlink()
        if b.label == fail:
            raise RuntimeError(f"{b.label} broke off")
        exe = engines._executable(root, b)
        exe.parent.mkdir(parents=True, exist_ok=True)
        exe.write_text("")
        return exe
    return install


@pytest.fixture
def small_builds(monkeypatch):
    """Both engines' built-in builds, shrunk to a few bytes."""
    builds = {e: Build(**{**b.__dict__, "size": 1000}) for e, b in engines.BUILDS.items()}
    monkeypatch.setattr(engines, "BUILDS", builds)
    monkeypatch.setattr(engines, "supported_host", lambda: True)
    return builds


def setup(root, report):
    return engines.fetch_all(engines.downloads(root), report)


def test_setup_downloads_both_engines_and_reports_the_bytes(tmp_path, monkeypatch, small_builds):
    monkeypatch.setattr(engines, "_install", _fake_install())
    reports = []
    got = setup(tmp_path, lambda done, total, estimated, labels: reports.append((done, total, estimated)))
    assert sorted(got["downloaded"]) == ["AliasMode Chromium", "AliasMode Firefox"]
    assert reports[0][1:] == (2000, False), "the total is known from the first report, so the app can show the wait"
    # Each archive is saved in halves of 500 bytes: a half-saved one shows as an odd 500, or as both halves at once
    # (the two downloads may be out of step on a slow computer).
    assert any(d % 1000 == 500 for d, _, _ in reports) or (1000, 2000, False) in reports, f"a half-saved archive counts: {reports}"
    assert [d for d, _, _ in reports] == sorted(d for d, _, _ in reports)
    assert all(engines._executable(tmp_path, b).is_file() for b in small_builds.values())


def test_setup_leaves_installed_engines_alone(tmp_path, monkeypatch, small_builds):
    for b in small_builds.values():
        exe = engines._executable(tmp_path, b)
        exe.parent.mkdir(parents=True)
        exe.write_text("")
    assert engines.downloads(tmp_path) == []
    reports = []
    assert engines.fetch_all([], lambda *r: reports.append(r)) == {"downloaded": []}
    assert reports == []


def test_setup_fails_after_the_other_engine_finished(tmp_path, monkeypatch, small_builds):
    monkeypatch.setattr(engines, "_install", _fake_install(fail="AliasMode Firefox"))
    with pytest.raises(RuntimeError, match="AliasMode Firefox broke off"):
        setup(tmp_path, lambda *r: None)
    assert engines._executable(tmp_path, small_builds[engines.CHROMIUM]).is_file()
    assert not engines._executable(tmp_path, small_builds[engines.FIREFOX]).is_file()


def test_setup_does_nothing_on_an_intel_mac(tmp_path, monkeypatch):
    monkeypatch.setattr(engines, "supported_host", lambda: False)
    assert engines.downloads(tmp_path) == []


def test_a_guessed_size_grows_when_more_arrives_and_never_runs_backwards():
    got = {"n": 0}
    reports = []
    seen = {300: threading.Event(), 900: threading.Event(), 1500: threading.Event()}

    def on_report(done, total, estimated, labels):
        reports.append((done, total, estimated, labels))
        if done == 300:
            seen[300].set()
        if done == 900:
            seen[900].set()
        if total == 1500:
            seen[1500].set()

    def run():
        for n in (300, 900, 1500):
            got["n"] = n
            assert seen[n].wait(timeout=5), f"fetch_all didn't poll {n} in time"
        got["n"] = 0  # its temporary file is gone once it is unpacked

    engines.fetch_all([engines.Download("Guess", 1000, lambda: got["n"], run, estimated=True)], on_report)
    assert all(r[2] is True and r[3] == ["Guess"] for r in reports)
    assert (900, 1000, True, ["Guess"]) in reports
    assert any(t == 1500 for _, t, _, _ in reports), "a guess too small grows to what really arrived"
    assert [d for d, *_ in reports] == sorted(d for d, *_ in reports)
    assert [t for _, t, *_ in reports] == sorted(t for _, t, *_ in reports)


def test_chromium_never_copies_itself_and_keeps_one_feature_list():
    # Chromium keeps only the last --disable-features, so a profile's own one must join Masq's, not replace it.
    args = chromium_args(launch_args=["--disable-features=Foo,Bar", "--x=1"])
    lists = [a for a in args if a.startswith("--disable-features=")]
    assert len(lists) == 1 and args[-2:] == [lists[0], engines.NO_RESTORE_BUBBLE] and "--x=1" in args
    feats = lists[0].split("=", 1)[1].split(",")
    assert {"DeviceBoundSessions", "EnableBoundSessionCredentials", engines.NO_CODE_SIGN_CLONE, "Foo", "Bar"} <= set(feats)
    assert len(feats) == len(set(feats))


def test_a_profile_closed_from_its_window_doesnt_ask_to_restore_pages(tmp_path):
    prefs = tmp_path / "Default" / "Preferences"
    prefs.parent.mkdir()
    prefs.write_text(json.dumps({"profile": {"exit_type": "Crashed", "exited_cleanly": False, "name": "Person 1"},
                                 "browser": {"x": 1}}))
    engines.mark_clean_exit(tmp_path)
    data = json.loads(prefs.read_text())
    assert data["profile"] == {"exit_type": "Normal", "exited_cleanly": True, "name": "Person 1"} and data["browser"] == {"x": 1}
    assert [p.name for p in prefs.parent.iterdir()] == ["Preferences"]
    # A new profile (no file) and a damaged file are left alone.
    engines.mark_clean_exit(tmp_path / "none")
    prefs.write_text("{not json")
    engines.mark_clean_exit(tmp_path)
    assert prefs.read_text() == "{not json"


def test_merge_disable_features_folds_and_dedupes():
    assert engines.merge_disable_features(["--a", "--disable-features=X,,Y", "--disable-features=Y,Z"], "W", "X") == [
        "--a", "--disable-features=W,X,Y,Z"]


def test_playwright_list_is_read_from_the_installed_driver():
    feats = engines.playwright_disabled_features()
    assert feats is not None and "MediaRouter" in feats, "Masq's Playwright reshaped its switches"
    assert all(f.isidentifier() for f in feats)


def test_playwright_list_parser_skips_comments_and_conditions(monkeypatch, tmp_path):
    lib = tmp_path / "playwright" / "driver" / "package" / "lib"
    lib.mkdir(parents=True)
    (tmp_path / "playwright" / "__init__.py").write_text("")
    (lib / "coreBundle.js").write_text('x; disabledFeatures = [\n // "NotMe" ] see\n "MediaRouter", "Translate",\n'
                                       ' opts.mode ? "Assist" : "",\n "Last"\n].filter(Boolean); "After"')
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.delitem(__import__("sys").modules, "playwright", raising=False)
    assert engines._read_playwright_disabled_features() == ("MediaRouter", "Translate", "Last")
    # Playwright 1.66's shape: no "Translate" any more, comments between the names.
    (lib / "coreBundle.js").write_text('disabledFeatures = [\n  // See https://x/14047\n  "AvoidUnnecessaryBeforeUnloadCheckSync",\n'
                                       '  "LensOverlay",\n  // a [bracket] in a comment\n  "MediaRouter",\n  "AimEnabled"\n];')
    assert engines._read_playwright_disabled_features() == ("AvoidUnnecessaryBeforeUnloadCheckSync", "LensOverlay", "MediaRouter", "AimEnabled")
    (lib / "coreBundle.js").write_text('disabledFeatures = ["Other"]')
    assert engines._read_playwright_disabled_features() is None, "a list without Playwright's usual names isn't trusted"


def test_a_launch_whose_build_an_update_deleted_meanwhile_starts_the_new_one(tmp_path, monkeypatch):
    # The exit's location is looked up (seconds, through the proxy) between finding the build and starting it. An
    # update that switched builds just then deleted the old one (oldbuilds): the launch then failed with "no such
    # executable" instead of starting the build now in use.
    old, new = tmp_path / "old" / "Chromium", tmp_path / "new" / "Chromium"
    for exe in (old, new):
        exe.parent.mkdir()
        exe.write_text("x")
    current = [old]
    monkeypatch.setattr(engines, "active_build", lambda root, e: engines.BUILDS[e])
    monkeypatch.setattr(engines, "ensure", lambda root, e, progress=None: current[0])

    def geo(profile, proxy):
        old.unlink()          # the update: switched, and the old build deleted
        current[0] = new
        return Geo()
    monkeypatch.setattr(engines, "resolve_geo", geo)

    class Started(Exception):
        pass

    def options(profile, exe, geo, **kw):
        raise Started(exe)
    monkeypatch.setattr(engines, "chromium_options", options)
    with pytest.raises(Started) as got:
        asyncio.run(engines.launch({**BASE, "engine": engines.CHROMIUM, "user_data_dir": str(tmp_path / "udd")}, str(tmp_path), tmp_path))
    assert got.value.args[0] == new


def test_an_update_never_deletes_a_build_a_browser_still_runs_from(tmp_path):
    old, older, new = (f"aliasmode-chromium-{v}-aliasmode.1" for v in ("158.0.1", "150.0.1", "159.0.1"))
    for d in (old, older, new):
        (tmp_path / d).mkdir()
    (tmp_path / f".{older}.part").write_text("x")
    running = [str(tmp_path / older / "Chromium.app" / "Contents" / "MacOS" / "Chromium").lower()]
    engines._prune(tmp_path, engines.CHROMIUM, {new, old}, running=lambda: running)
    assert (tmp_path / older).is_dir(), "a profile still runs from it: it goes at a later start"
    assert not (tmp_path / f".{older}.part").exists(), "leftovers go all the same"
    (tmp_path / "aliasmode-chromium-140.0.1-aliasmode.1").mkdir()
    engines._prune(tmp_path, engines.CHROMIUM, {new, old}, running=lambda: None)
    assert (tmp_path / "aliasmode-chromium-140.0.1-aliasmode.1").is_dir(), "running browsers unknown: no build goes"
    engines._prune(tmp_path, engines.CHROMIUM, {new, old}, running=lambda: [])
    assert sorted(p.name for p in tmp_path.iterdir()) == sorted([old, new])
