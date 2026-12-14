"""Android phones over adb, for a mobile proxy that runs on one of them: lists the phones this computer can reach, and
gives a phone a new mobile IP by turning airplane mode (or only mobile data) off and on again.

adb is the computer's own when it has one, as two adb versions fight over the one adb server they share. Otherwise
Masq downloads Google's platform-tools once into the engines folder."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Callable

PLATFORM_TOOLS = "https://dl.google.com/android/repository/platform-tools-latest-{os}.zip"
EXE = "adb.exe" if sys.platform == "win32" else "adb"
# CREATE_NO_WINDOW: adb gets no console window of its own (the runner's console is a hidden one, but an adb started
# without this flag could still flash one up on Windows).
NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0

AIRPLANE = "airplane"
DATA = "data"
OFF_SECONDS = 4          # how long the radio stays off
BACK_WITHIN = 45         # seconds the phone gets to be back on mobile data
STEP = 1.5

USB_STEPS = ("On the phone: Settings → About phone → tap Build number 7 times; then Settings → Developer options → "
             "turn on USB debugging. Connect it to this computer with a cable and tap Allow on the phone.")


def _known_adb() -> Path | None:
    """An adb this computer already has: on PATH, in an Android SDK, or where Homebrew puts it (an app started from
    the Dock or Start menu doesn't get the shell's PATH)."""
    found = shutil.which(EXE)
    if found:
        return Path(found)
    sdks = [os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT")]
    places: list[Path] = []
    if sys.platform == "darwin":
        sdks.append(str(Path.home() / "Library/Android/sdk"))
        places += [Path("/opt/homebrew/bin/adb"), Path("/usr/local/bin/adb")]
    elif sys.platform == "win32":
        sdks.append(str(Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local") / "Android/Sdk"))
    else:
        sdks.append(str(Path.home() / "Android/Sdk"))
        places.append(Path("/usr/bin/adb"))
    places = [Path(s) / "platform-tools" / EXE for s in sdks if s] + places
    return next((p for p in places if p.is_file()), None)


def _download(into: Path) -> Path:
    """Google's platform-tools for this system, unpacked to `into`. Answers its adb."""
    import httpx

    exe = into / EXE
    if exe.is_file():
        return exe
    into.parent.mkdir(parents=True, exist_ok=True)
    url = PLATFORM_TOOLS.format(os={"win32": "windows", "darwin": "darwin"}.get(sys.platform, "linux"))
    with tempfile.TemporaryDirectory(dir=into.parent, prefix=".platform-tools-") as tmp:
        archive = Path(tmp) / "platform-tools.zip"
        try:
            with httpx.stream("GET", url, follow_redirects=True, timeout=httpx.Timeout(30.0, read=60.0)) as r:
                if r.status_code != 200:
                    raise RuntimeError(f"Android's adb tool couldn't be downloaded: Google answered {r.status_code}.")
                with archive.open("wb") as f:
                    for chunk in r.iter_bytes():
                        f.write(chunk)
        except httpx.HTTPError as e:
            raise RuntimeError(f"Android's adb tool couldn't be downloaded: {type(e).__name__}. Check the internet connection.") from None
        try:
            with zipfile.ZipFile(archive) as z:
                z.extractall(Path(tmp) / "x")  # extractall drops absolute paths and ".." parts
        except zipfile.BadZipFile:
            raise RuntimeError("Android's adb tool came down damaged. Try again.") from None
        got = Path(tmp) / "x" / "platform-tools"
        if not (got / EXE).is_file():
            raise RuntimeError("Google's platform-tools download has no adb in it.")
        (got / EXE).chmod(0o755)  # zip files don't carry the permission to run
        if into.is_dir() and not exe.is_file():
            # What is left of an earlier copy without its adb (one taken away, say): a folder that isn't empty
            # can't be replaced, so the download failed every time with "Directory not empty".
            shutil.rmtree(into, ignore_errors=True)
        try:
            os.replace(got, into)
        except OSError:
            if not exe.is_file():  # not another Masq job that unpacked it first
                raise
    return exe


def adb_path(engines_dir: str | Path) -> Path:
    """The computer's own adb, also when Masq downloaded one before the computer got it (Android Studio installed
    later): two adb versions on one computer each stop the other's server, which drops the phones of the person's own
    tools. Masq's copy only when the computer has none."""
    own = Path(engines_dir) / "platform-tools"
    return _known_adb() or (own / EXE if (own / EXE).is_file() else _download(own))


def _run(adb: Path, *args: str, timeout: float = 20) -> str:
    try:
        done = subprocess.run([str(adb), *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=timeout, creationflags=NO_WINDOW)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"adb didn't answer within {timeout:.0f} s. Unplug the phone, plug it in again and retry.") from None
    except OSError as e:
        raise RuntimeError(f"adb couldn't be started ({adb}): {e.strerror or e}.") from None
    if done.returncode != 0:
        said = (done.stderr.strip() or done.stdout.strip() or f"exit code {done.returncode}").splitlines()[-1]
        raise RuntimeError(f"adb: {said.removeprefix('adb: ').removeprefix('error: ')}")
    return done.stdout


def _start_server(adb: Path) -> None:
    """Starts adb's server, if it isn't running, with nothing of ours to hold on to. The server lives on after the
    command that started it, and on Windows it inherits that command's output pipes: started by a `devices` whose
    output we read, it kept those pipes open, so the read waited the whole time limit and failed ("adb didn't answer").
    A server that can't start is left for the command after this one to report."""
    try:
        subprocess.run([str(adb), "start-server"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=20, creationflags=NO_WINDOW)
    except (subprocess.TimeoutExpired, OSError):
        pass


def _devices(adb: Path) -> list[dict]:
    _start_server(adb)
    return parse_devices(_run(adb, "devices", "-l"))


def parse_devices(text: str) -> list[dict]:
    """`adb devices -l`, as phones: serial, state (device, unauthorized, offline, …), model and whether adb reaches
    it over Wi-Fi. Emulators have no SIM, so they are left out."""
    phones = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 2 or line.startswith(("*", "List of devices")) or parts[0].startswith("emulator-"):
            continue
        serial, state = parts[0], parts[1]
        about = dict(p.split(":", 1) for p in parts[2:] if ":" in p)
        phones.append({
            "serial": serial,
            "state": state,
            "model": (about.get("model") or about.get("device") or "").replace("_", " "),
            "wifi": ":" in serial or "._adb-tls-connect." in serial,
        })
    return phones


def phones(engines_dir: str | Path) -> dict:
    adb = adb_path(engines_dir)
    return {"phones": _devices(adb), "steps": USB_STEPS}


def _shell(adb: Path, serial: str, command: str, timeout: float = 20) -> str:
    return _run(adb, "-s", serial, "shell", command, timeout=timeout).strip()


def _airplane_state(adb: Path, serial: str) -> str | None:
    """"enabled" or "disabled"; None on an Android without the shell command for it (before Android 10)."""
    try:
        said = _shell(adb, serial, "cmd connectivity airplane-mode")
    except RuntimeError:
        return None
    return said if said in ("enabled", "disabled") else None


def _mobile_data(adb: Path, serial: str) -> bool | None:
    """Whether the phone's mobile data is connected: Android's own record of each SIM's data connection
    (mDataConnectionState 2 = connected), or else a cellular network among those it has up. None when neither can be
    read (an Android that words them otherwise)."""
    try:
        states = re.findall(r"mDataConnectionState=(-?\d+)", _shell(adb, serial, "dumpsys telephony.registry", timeout=10))
    except RuntimeError:
        states = []
    if states:
        return "2" in states
    try:
        nets = _shell(adb, serial, "dumpsys connectivity", timeout=10)
    except RuntimeError:
        return None
    if re.search(r"Transports:\s*CELLULAR|ni\{MOBILE\b[^}]*\bCONNECTED", nets):
        return True
    return None


def _online(adb: Path, serial: str) -> bool:
    """Back on mobile data: the data connection is up and the internet answers through it. A ping alone isn't
    enough: the phone may be on Wi-Fi too, which answers while its mobile data is still coming back."""
    if _mobile_data(adb, serial) is False:
        return False
    try:
        return _run(adb, "-s", serial, "shell", "ping -c 1 -W 3 8.8.8.8 >/dev/null 2>&1 && echo up", timeout=10).strip() == "up"
    except RuntimeError:
        return False


def new_ip(engines_dir: str | Path, serial: str, way: str, sleep: Callable[[float], None] = time.sleep,
           clock: Callable[[], float] = time.monotonic) -> dict:
    """Turns the phone's airplane mode (or mobile data) on, then off again, so its carrier hands it a new IP, and
    waits for its mobile data to come back. Answers the way it used and whether the phone was back online in time."""
    if way not in (AIRPLANE, DATA):
        raise RuntimeError(f"Unknown way to change a phone's IP: {way}.")
    adb = adb_path(engines_dir)
    phone = next((p for p in _devices(adb) if p["serial"] == serial), None)
    if phone is None:
        raise RuntimeError(f"The phone ({serial}) isn't connected to this computer. Plug it in with its cable and try again.")
    name = phone["model"] or serial
    if phone["state"] == "unauthorized":
        raise RuntimeError(f"{name} asks whether to allow USB debugging from this computer. Tap Allow on the phone, then try again.")
    if phone["state"] != "device":
        raise RuntimeError(f"{name} is {phone['state']} to adb. Unplug it, plug it in again and retry.")
    used = way
    if way == AIRPLANE:
        if phone["wifi"]:
            raise RuntimeError(f"adb reaches {name} over Wi-Fi, which airplane mode would cut. Connect it by cable, or switch "
                               "only its mobile data.")
        if _airplane_state(adb, serial) is None:
            used = DATA
    switch = {AIRPLANE: "cmd connectivity airplane-mode", DATA: "svc data"}[used]
    on, off = ("enable", "disable") if used == AIRPLANE else ("disable", "enable")
    # Run on the phone by itself, so it is switched back even if this computer loses the phone meanwhile.
    script = f"{switch} {on}; sleep {OFF_SECONDS}; {switch} {off}"
    _shell(adb, serial, f"nohup sh -c '{script}' </dev/null >/dev/null 2>&1 &")
    sleep(OFF_SECONDS + 1)
    if used == AIRPLANE:
        # Belt and braces: if the phone's own job didn't turn airplane mode off, do it from here.
        for _ in range(4):
            if _airplane_state(adb, serial) != "enabled":
                break
            sleep(STEP)
        else:
            _shell(adb, serial, "cmd connectivity airplane-mode disable")
    else:
        _shell(adb, serial, "svc data enable")  # the same: never leave its mobile data off
    until = clock() + BACK_WITHIN
    back = _online(adb, serial)
    while not back and clock() < until:
        sleep(STEP)
        back = _online(adb, serial)
    return {"way": used, "back": back}
