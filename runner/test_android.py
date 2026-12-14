"""android.py: listing phones, switching one for a new IP (against a stand-in adb), and fetching adb."""
from __future__ import annotations

import http.server
import io
import threading
import zipfile
from pathlib import Path

import pytest

import android

DEVICES = """* daemon not running; starting now at tcp:5037
* daemon started successfully
List of devices attached
R58M12345XY            device usb:1-1 product:beyond1lte model:SM_G973F device:beyond1 transport_id:1
192.168.1.5:5555       device product:panther model:Pixel_7 device:panther transport_id:2
adb-2A0B._adb-tls-connect._tcp  device product:x model:Pixel_8 device:x transport_id:4
0123ABCD               unauthorized usb:1-2 transport_id:3
emulator-5554          device product:sdk model:sdk_gphone device:emu transport_id:5

"""


def test_devices_are_read_as_phones():
    got = android.parse_devices(DEVICES)
    assert got == [
        {"serial": "R58M12345XY", "state": "device", "model": "SM G973F", "wifi": False},
        {"serial": "192.168.1.5:5555", "state": "device", "model": "Pixel 7", "wifi": True},
        {"serial": "adb-2A0B._adb-tls-connect._tcp", "state": "device", "model": "Pixel 8", "wifi": True},
        {"serial": "0123ABCD", "state": "unauthorized", "model": "", "wifi": False},
    ]
    assert android.parse_devices("List of devices attached\n\n") == []


class Phone:
    """A stand-in for adb and the phone behind it."""

    def __init__(self, airplane: str | None = "disabled", online_after: int = 1, job_runs: bool = True,
                 data_after: int | None = None, connectivity: str | None = None):
        self.airplane, self.data = airplane, True
        self.online_after, self.job_runs = online_after, job_runs
        # Android's record of the mobile data connection: connected from the `data_after`th look on (None: this
        # Android words it otherwise, so it can't be read). `connectivity`: what `dumpsys connectivity` says.
        self.data_after, self.connectivity = data_after, connectivity
        self.calls: list[tuple[str, ...]] = []
        self.pings = 0
        self.looks = 0

    def run(self, adb, *args, timeout=20):
        self.calls.append(args)
        if args == ("devices", "-l"):
            return DEVICES
        assert args[:3] == ("-s", args[1], "shell")
        cmd = args[3]
        if cmd == "cmd connectivity airplane-mode":
            if self.airplane is None:
                raise RuntimeError("adb: Unknown command: airplane-mode")
            return self.airplane + "\n"
        if cmd.startswith("nohup sh -c '"):
            script = cmd.split("'")[1]
            on = script.split(";")[0].strip()
            if on == "cmd connectivity airplane-mode enable":
                self.airplane = "disabled" if self.job_runs else "enabled"
            elif on == "svc data disable":
                self.data = self.job_runs
            return ""
        if cmd == "cmd connectivity airplane-mode disable":
            self.airplane = "disabled"
            return ""
        if cmd == "svc data enable":
            self.data = True
            return ""
        if cmd == "dumpsys telephony.registry":
            if self.data_after is None:
                return "last known state:\n  mCallState=0\n"
            self.looks += 1
            state = 2 if self.looks >= self.data_after else 0
            return f"Phone Id=0\n  mDataConnectionState={state}\nPhone Id=1\n  mDataConnectionState=0\n"
        if cmd == "dumpsys connectivity":
            if self.connectivity is None:
                raise RuntimeError("adb: Can't find service: connectivity")
            return self.connectivity
        if cmd.startswith("ping "):
            self.pings += 1
            return "up\n" if self.pings >= self.online_after else ""
        raise AssertionError(f"unexpected adb call {args}")


@pytest.fixture
def phone(monkeypatch, tmp_path):
    def make(**kw):
        p = Phone(**kw)
        monkeypatch.setattr(android, "_run", p.run)
        monkeypatch.setattr(android, "_start_server", lambda adb: p.calls.append(("start-server",)))
        monkeypatch.setattr(android, "adb_path", lambda _: Path("adb"))
        return p
    return make


def call(serial: str, way: str):
    now = [0.0]

    def sleep(s):
        now[0] += s
    return android.new_ip("", serial, way, sleep=sleep, clock=lambda: now[0])


def shell(p: Phone) -> list[str]:
    return [c[3] for c in p.calls if c[:1] == ("-s",)]


def test_airplane_mode_goes_on_and_off_on_the_phone_itself(phone):
    p = phone(online_after=3)
    assert call("R58M12345XY", "airplane") == {"way": "airplane", "back": True}
    assert shell(p)[:2] == [
        "cmd connectivity airplane-mode",
        "nohup sh -c 'cmd connectivity airplane-mode enable; sleep 4; cmd connectivity airplane-mode disable' </dev/null >/dev/null 2>&1 &",
    ]
    assert p.pings == 3 and p.airplane == "disabled"


def test_airplane_mode_is_turned_off_from_here_when_the_phones_job_did_not(phone):
    p = phone(job_runs=False)
    call("R58M12345XY", "airplane")
    assert "cmd connectivity airplane-mode disable" in shell(p) and p.airplane == "disabled"


def test_an_android_without_the_airplane_command_switches_mobile_data(phone):
    p = phone(airplane=None)
    assert call("R58M12345XY", "airplane")["way"] == "data"
    assert "nohup sh -c 'svc data disable; sleep 4; svc data enable' </dev/null >/dev/null 2>&1 &" in shell(p)
    assert p.data


def test_mobile_data_only_never_touches_airplane_mode(phone):
    p = phone()
    assert call("192.168.1.5:5555", "data") == {"way": "data", "back": True}
    assert not any("airplane" in c for c in shell(p)) and p.data


def test_a_phone_that_stays_offline_is_reported_not_refused(phone):
    phone(online_after=10_000)
    assert call("R58M12345XY", "airplane") == {"way": "airplane", "back": False}


@pytest.mark.parametrize("serial, way, says", [
    ("192.168.1.5:5555", "airplane", "over Wi-Fi"),
    ("0123ABCD", "airplane", "Tap Allow"),
    ("GONE", "data", "isn't connected"),
    ("R58M12345XY", "reboot", "Unknown way"),
])
def test_what_cant_be_done_is_refused_before_anything_is_switched(phone, serial, way, says):
    p = phone()
    with pytest.raises(RuntimeError, match=says):
        call(serial, way)
    assert not any(c.startswith("nohup") for c in shell(p))


def test_adb_is_downloaded_once_into_the_engines_folder(tmp_path, monkeypatch):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(f"platform-tools/{android.EXE}", "#!/bin/sh\necho adb\n")
        z.writestr("platform-tools/NOTICE.txt", "notice")
        z.writestr("../escape.txt", "outside")
    hits = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(buf.getvalue())

        def log_message(self, *a):
            pass
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setattr(android, "PLATFORM_TOOLS", f"http://127.0.0.1:{srv.server_port}/pt-{{os}}.zip")
    monkeypatch.setattr(android, "_known_adb", lambda: None)
    try:
        engines = tmp_path / "engines"
        exe = android.adb_path(engines)
        assert exe == engines / "platform-tools" / android.EXE and exe.is_file()
        assert android.adb_path(engines) == exe and len(hits) == 1
        assert not (tmp_path / "escape.txt").exists() and not (engines / "escape.txt").exists()
        assert [p.name for p in engines.iterdir()] == ["platform-tools"], "no temporary folder is left behind"
        # A copy whose adb went (taken away by a virus checker, say): downloaded again over what is left of it.
        exe.unlink()
        assert android.adb_path(engines) == exe and exe.is_file() and len(hits) == 2
        assert (engines / "platform-tools" / "NOTICE.txt").is_file()
    finally:
        srv.shutdown()


def test_the_computers_own_adb_comes_first(tmp_path, monkeypatch):
    own = tmp_path / "sdk" / "platform-tools" / android.EXE
    own.parent.mkdir(parents=True)
    own.write_text("")
    monkeypatch.setenv("PATH", "")
    monkeypatch.setenv("ANDROID_HOME", str(tmp_path / "sdk"))
    assert android.adb_path(tmp_path / "engines") == own


def test_the_computers_own_adb_comes_first_even_after_masq_downloaded_one(tmp_path, monkeypatch):
    # Two adb versions stop each other's server: once the computer has one (Android Studio installed later), it is used.
    mine = tmp_path / "engines" / "platform-tools" / android.EXE
    mine.parent.mkdir(parents=True)
    mine.write_text("")
    own = tmp_path / "sdk" / "platform-tools" / android.EXE
    own.parent.mkdir(parents=True)
    own.write_text("")
    monkeypatch.setenv("PATH", "")
    monkeypatch.setenv("ANDROID_HOME", str(tmp_path / "sdk"))
    assert android.adb_path(tmp_path / "engines") == own
    monkeypatch.setattr(android, "_known_adb", lambda: None)
    assert android.adb_path(tmp_path / "engines") == mine


def test_back_means_mobile_data_is_connected_not_only_that_a_ping_works(phone):
    # On Wi-Fi too, the phone answers a ping while its mobile data is still coming back.
    p = phone(online_after=1, data_after=4)
    assert call("R58M12345XY", "airplane") == {"way": "airplane", "back": True}
    assert p.looks == 4 and p.pings == 1, "pinged only once Android said mobile data was connected"
    p = phone(online_after=1, data_after=10_000)
    assert call("R58M12345XY", "data") == {"way": "data", "back": False}


def test_a_cellular_network_in_connectivity_counts_when_the_telephony_record_cant_be_read(phone):
    p = phone(connectivity="NetworkAgentInfo{network{101} ni{MOBILE[LTE] CONNECTED extra: internet} Transports: CELLULAR}")
    assert call("R58M12345XY", "airplane")["back"] and p.pings == 1
    p = phone(online_after=2)          # neither can be read: the ping decides, as before
    assert call("R58M12345XY", "airplane")["back"] and p.pings == 2


def test_adb_server_is_started_on_its_own_before_phones_are_listed(phone):
    p = phone()
    android.phones("")
    assert p.calls[:2] == [("start-server",), ("devices", "-l")]


def test_starting_the_server_holds_none_of_our_pipes(monkeypatch):
    seen = {}

    def run(cmd, **kw):
        seen.update(cmd=cmd, **kw)
        raise android.subprocess.TimeoutExpired(cmd, 20)
    monkeypatch.setattr(android.subprocess, "run", run)
    android._start_server(Path("adb"))      # a server that doesn't start is left for the next command to report
    assert seen["cmd"] == ["adb", "start-server"] and seen["timeout"] == 20 and seen["creationflags"] == android.NO_WINDOW
    assert seen["stdin"] == seen["stdout"] == seen["stderr"] == android.subprocess.DEVNULL
