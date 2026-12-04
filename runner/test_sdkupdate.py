import hashlib
import io
import json
import os
import sys
import zipfile
from pathlib import Path

import pytest

import sdkupdate

# A bare environment for a fresh runner. On Windows Python can't start without SYSTEMROOT, and finds the packages
# pip installed for the user only through APPDATA.
BASE_ENV = {k: os.environ[k] for k in ("SYSTEMROOT", "APPDATA", "USERPROFILE") if k in os.environ}
CB = sdkupdate.PACKAGES["cloakbrowser"]


def fake_wheel(version: str, requires: list[str]) -> bytes:
    """The installed cloakbrowser, repackaged as wheel `version`."""
    import cloakbrowser

    src = Path(cloakbrowser.__file__).parent
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for f in src.rglob("*.py"):
            text = f.read_text()
            if f.name == "_version.py":
                text = f'__version__ = "{version}"\n'
            z.writestr(f"cloakbrowser/{f.relative_to(src)}", text)
        meta = "Metadata-Version: 2.1\nName: cloakbrowser\n" + "".join(f"Requires-Dist: {r}\n" for r in requires)
        z.writestr(f"cloakbrowser-{version}.dist-info/METADATA", meta)
    return buf.getvalue()


class Resp:
    def __init__(self, data):
        self.content = data if isinstance(data, bytes) else b""
        self._json = None if isinstance(data, bytes) else data

    def raise_for_status(self):
        pass

    def json(self):
        return self._json


def serve(monkeypatch, version, wheel, sha=None, requires_python=">=3.9"):
    import httpx

    index = {"info": {"version": version, "requires_python": requires_python},
             "urls": [{"filename": f"cloakbrowser-{version}-py3-none-any.whl", "url": "https://files.example/w.whl",
                       "digests": {"sha256": sha or hashlib.sha256(wheel).hexdigest()}}]}
    monkeypatch.setattr(httpx, "get", lambda url, **kw: Resp(index if url == CB.pypi else wheel))


OK_REQS = ["httpx>=0.24", "playwright<1.66,>=1.53", 'geoip2>=4.0; extra == "geoip"', 'aiohttp>=3.9; extra == "serve"']


def test_newer_wrapper_is_checked_in_a_fresh_runner_then_used(tmp_path, monkeypatch):
    serve(monkeypatch, "9.9.9", fake_wheel("9.9.9", OK_REQS))
    r = sdkupdate.update(str(tmp_path))
    assert r["status"] == "updated" and r["version"] == "9.9.9", r
    assert json.loads((tmp_path / CB.active_file).read_text()) == {"version": "9.9.9"}
    # A new runner loads it ahead of the bundled copy.
    out = sdkupdate.run_self(["oneshot", "sdk_check"], {**BASE_ENV, "MASQ_ENGINES_DIR": str(tmp_path), "PATH": "/usr/bin:/bin"})
    assert out["ok"] and out["data"]["version"] == "9.9.9" and str(tmp_path) in out["data"]["path"], out


def test_wrapper_needing_more_than_masq_bundles_is_skipped(tmp_path, monkeypatch):
    serve(monkeypatch, "9.9.9", fake_wheel("9.9.9", ["playwright>=9.0"]))
    r = sdkupdate.update(str(tmp_path))
    assert r["status"] == "skipped" and "playwright" in r["message"], r
    assert not (tmp_path / CB.active_file).exists()


def test_wrong_checksum_or_python_is_refused(tmp_path, monkeypatch):
    serve(monkeypatch, "9.9.9", fake_wheel("9.9.9", OK_REQS), sha="0" * 64)
    assert sdkupdate.update(str(tmp_path))["status"] == "failed"
    serve(monkeypatch, "9.9.9", fake_wheel("9.9.9", OK_REQS), requires_python=">=3.99")
    assert sdkupdate.update(str(tmp_path))["status"] == "skipped"
    assert not (tmp_path / CB.active_file).exists() and not list((tmp_path / CB.folder).glob("9*"))


def test_wrapper_missing_an_api_masq_uses_is_not_switched_to(tmp_path, monkeypatch):
    wheel = fake_wheel("9.9.9", OK_REQS)
    buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(wheel)) as src, zipfile.ZipFile(buf, "w") as dst:
        for n in src.namelist():
            data = src.read(n)
            if n == "cloakbrowser/geoip.py":
                data = data.replace(b"def resolve_proxy_exit_ip", b"def renamed_exit_ip")
            dst.writestr(n, data)
    serve(monkeypatch, "9.9.9", buf.getvalue())
    r = sdkupdate.update(str(tmp_path))
    assert r["status"] == "failed" and "resolve_proxy_exit_ip" in r["message"], r
    assert not (tmp_path / CB.active_file).exists()


def test_same_version_is_current(tmp_path, monkeypatch):
    import cloakbrowser

    serve(monkeypatch, cloakbrowser.__version__, b"")
    assert sdkupdate.update(str(tmp_path))["status"] == "current"


def test_clearcote_sdk_updates_the_same_way(tmp_path, monkeypatch):
    import httpx
    import clearcote

    src = Path(clearcote.__file__).parent
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for f in src.rglob("*"):
            if f.is_file() and "__pycache__" not in f.parts:
                data = f.read_bytes()
                if f.name == "__init__.py" and f.parent == src:
                    data = data.replace(f'__version__ = "{clearcote.__version__}"'.encode(), b'__version__ = "9.9.9"')
                z.writestr(f"clearcote/{f.relative_to(src)}", data)
        z.writestr("clearcote-9.9.9.dist-info/METADATA", "Name: clearcote\nRequires-Dist: playwright>=1.40\nRequires-Dist: maxminddb>=2.2\n")
    wheel = buf.getvalue()
    cc = sdkupdate.PACKAGES["clearcote"]
    index = {"info": {"version": "9.9.9", "requires_python": ">=3.8"},
             "urls": [{"filename": "clearcote-9.9.9-py3-none-any.whl", "url": "https://files.example/c.whl",
                       "digests": {"sha256": hashlib.sha256(wheel).hexdigest()}}]}
    monkeypatch.setattr(httpx, "get", lambda url, **kw: Resp(index if url == cc.pypi else wheel))
    r = sdkupdate.update(str(tmp_path), "clearcote")
    assert r["status"] == "updated" and r["version"] == "9.9.9", r
    out = sdkupdate.run_self(["oneshot", "sdk_check"], {**BASE_ENV, "MASQ_ENGINES_DIR": str(tmp_path), "MASQ_SDK_CHECK": "clearcote", "PATH": "/usr/bin:/bin"})
    assert out["ok"] and out["data"]["version"] == "9.9.9", out
    # The CloakBrowser wrapper isn't touched by it.
    out = sdkupdate.run_self(["oneshot", "sdk_check"], {**BASE_ENV, "MASQ_ENGINES_DIR": str(tmp_path), "PATH": "/usr/bin:/bin"})
    assert out["ok"] and str(tmp_path) not in out["data"]["path"], out
