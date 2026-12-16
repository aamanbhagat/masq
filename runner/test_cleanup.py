"""Clean up takes a whole browser away: every build of it no running browser uses, nothing else of it."""
from __future__ import annotations

import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

import cleanup
import engines

CH, FF = engines.CHROMIUM, engines.FIREFOX


def make(folder: Path, *files: str) -> Path:
    folder.mkdir(parents=True)
    for f in files or ("bin",):
        (folder / f).write_bytes(b"x" * 1000)
    return folder


def names(root: Path) -> set[str]:
    return {p.name for p in root.iterdir()}


@pytest.fixture
def root(tmp_path, monkeypatch):
    active = {CH: SimpleNamespace(dir=f"{CH}-159.0.1-aliasmode.2", executable="bin"),
              FF: SimpleNamespace(dir=f"{FF}-159.0-beta.43-r1", executable="bin")}
    monkeypatch.setattr(engines, "active_build", lambda root, e: active[e])
    make(tmp_path / active[CH].dir)
    make(tmp_path / f"{CH}-158.0.1-aliasmode.1")
    make(tmp_path / active[FF].dir, "bin", "omni.ja")
    (tmp_path / f".{active[FF].dir}.lock").touch()
    make(tmp_path / f".{CH}-160.0-aliasmode.1-4242")  # an update unpacking right now
    cc = tmp_path / "clearcote"
    make(cc / "geoip", "db")
    make(cc / "pro-159.0.8154.59-r72", ".verified", "bin")
    make(cc / "pro-160.0.1.1-r1", ".install-lock")      # downloading for another key right now
    make(tmp_path / "clearcote-sdk", "sdk")
    # The real CloakBrowser cache of this computer must never be looked at by a test.
    monkeypatch.setattr(cleanup, "cloak_builds", lambda settings: [])
    return tmp_path


def test_installed_counts_each_browsers_builds(root):
    got = cleanup.installed(str(root), {})
    assert got == {CH: 2000, FF: 2000, "clearcote": 2000}


def test_a_browser_not_downloaded_yet_isnt_offered(root, monkeypatch):
    for f in (root / f"{FF}-159.0-beta.43-r1").iterdir():
        f.unlink()
    assert FF not in cleanup.installed(str(root), {})


def test_removing_firefox_takes_its_builds_and_nothing_else(root):
    r = cleanup.remove(str(root), {}, FF, running=lambda: [])
    assert r == {"removed": [f"{FF}-159.0-beta.43-r1"], "kept": [], "freed": 2000}
    assert f"{CH}-159.0.1-aliasmode.2" in names(root) and "clearcote" in names(root)
    assert FF not in cleanup.installed(str(root), {})


def test_removing_chromium_leaves_an_update_being_unpacked(root):
    r = cleanup.remove(str(root), {}, CH, running=lambda: [])
    assert sorted(r["removed"]) == sorted([f"{CH}-159.0.1-aliasmode.2", f"{CH}-158.0.1-aliasmode.1"])
    assert (root / f".{CH}-160.0-aliasmode.1-4242").is_dir()


def test_clearcote_keeps_its_sdk_location_data_and_a_download_going_on(root):
    cleanup.remove(str(root), {}, "clearcote", running=lambda: [])
    assert names(root / "clearcote") == {"geoip", "pro-160.0.1.1-r1"}
    assert (root / "clearcote-sdk").is_dir()


def test_a_build_a_browser_runs_from_stays(root):
    build = root / f"{CH}-159.0.1-aliasmode.2"
    r = cleanup.remove(str(root), {}, CH, running=lambda: [str(build / "bin").lower()])
    assert build.is_dir() and r["kept"] == [build.name] and r["removed"] == [f"{CH}-158.0.1-aliasmode.1"]


def test_nothing_goes_when_running_browsers_cant_be_listed(root):
    before = names(root)
    with pytest.raises(RuntimeError, match="deleted nothing"):
        cleanup.remove(str(root), {}, FF, running=lambda: None)
    assert names(root) == before


def test_an_unknown_browser_is_refused(root):
    with pytest.raises(ValueError):
        cleanup.remove(str(root), {}, "netscape", running=lambda: [])


def test_cloakbrowser_takes_its_builds_up_to_the_one_it_launches(tmp_path, monkeypatch):
    cache = tmp_path / ".cloakbrowser"
    for name in ("chromium-156.0.1.2-pro", "chromium-158.0.8127.36.1-pro", "chromium-159.0.1.1-pro"):
        make(cache / name)
    make(cache / "geoip", "GeoLite2-City.mmdb")
    (cache / "license.key").write_text("k")
    fake = types.ModuleType("cloakbrowser.download")
    fake.binary_info = lambda release_channel=None: {
        "installed": True, "version": "158.0.8127.36.1", "cache_dir": str(cache / "chromium-158.0.8127.36.1-pro")}
    monkeypatch.setitem(sys.modules, "cloakbrowser.download", fake)
    assert cleanup.installed("", {}) == {"cloak": 2000}
    r = cleanup.remove("", {}, "cloak", running=lambda: [])
    assert sorted(r["removed"]) == ["chromium-156.0.1.2-pro", "chromium-158.0.8127.36.1-pro"]
    # A newer build may be another program's; CloakBrowser's location data and key stay.
    assert names(cache) == {"chromium-159.0.1.1-pro", "geoip", "license.key"}


def test_setup_doesnt_download_a_browser_clean_up_took_away(tmp_path, monkeypatch):
    monkeypatch.setattr(engines, "supported_host", lambda: True)
    got = [d.label for d in engines.downloads(tmp_path, {FF})]
    assert len(got) == 1 and got[0] == engines.active_build(tmp_path, CH).label
