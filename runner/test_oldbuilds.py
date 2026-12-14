"""Old browser builds go after an update, except the one in use and any a running browser still needs."""
from __future__ import annotations

import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

import engines
import oldbuilds

CH, FF = engines.CHROMIUM, engines.FIREFOX


def make(folder: Path, *files: str) -> Path:
    folder.mkdir(parents=True)
    for f in files or ("bin",):
        (folder / f).write_bytes(b"x" * 1000)
    return folder


@pytest.fixture
def aliasmode(tmp_path, monkeypatch):
    active = {CH: f"{CH}-159.0.1-aliasmode.2", FF: f"{FF}-159.0-beta.43-r1"}
    monkeypatch.setattr(engines, "active_build", lambda root, e: SimpleNamespace(dir=active[e]))
    for name in (*active.values(), f"{CH}-158.0.1-aliasmode.1", f"{CH}-155.0.8-aliasmode.5", f"{FF}-156.0.1-beta.36-r14"):
        make(tmp_path / name)
    return tmp_path


@pytest.fixture(autouse=True)
def no_cloak(monkeypatch):
    # The real CloakBrowser cache of this computer must never be looked at by a test.
    monkeypatch.setattr(oldbuilds, "cloak_old", lambda settings: [])


def names(root: Path) -> set[str]:
    return {p.name for p in root.iterdir()}


def test_every_replaced_build_goes_and_the_active_ones_stay(aliasmode):
    r = oldbuilds.prune(str(aliasmode), {}, running=lambda: [])
    assert names(aliasmode) == {f"{CH}-159.0.1-aliasmode.2", f"{FF}-159.0-beta.43-r1"}
    assert sorted(r["removed"]) == sorted([f"{CH}-158.0.1-aliasmode.1", f"{CH}-155.0.8-aliasmode.5", f"{FF}-156.0.1-beta.36-r14"])
    assert r["freed"] == 3000 and r["kept"] == []


def test_a_build_a_browser_still_runs_from_is_kept_for_next_time(aliasmode):
    old = aliasmode / f"{CH}-158.0.1-aliasmode.1"
    helper = str(old / "Chromium.app/Contents/Frameworks/Helper (Renderer)").lower() + " --type=renderer"
    r = oldbuilds.prune(str(aliasmode), {}, running=lambda: [helper])
    assert old.is_dir() and r["kept"] == [old.name]
    assert not (aliasmode / f"{CH}-155.0.8-aliasmode.5").exists()


def test_nothing_is_deleted_when_running_browsers_cant_be_listed(aliasmode):
    before = names(aliasmode)
    r = oldbuilds.prune(str(aliasmode), {}, running=lambda: None)
    assert names(aliasmode) == before and r["removed"] == [] and len(r["kept"]) == 3


def test_unpacking_folders_and_the_active_builds_download_lock_stay(aliasmode):
    (aliasmode / f".{CH}-160.0-aliasmode.1-4242").mkdir()       # an update unpacking right now
    (aliasmode / f".{CH}-159.0.1-aliasmode.2.lock").touch()      # the active build's download lock
    (aliasmode / f".{CH}-150.0-aliasmode.1.lock").touch()        # a lock left by a build long gone
    oldbuilds.prune(str(aliasmode), {}, running=lambda: [])
    assert (aliasmode / f".{CH}-160.0-aliasmode.1-4242").is_dir()
    assert (aliasmode / f".{CH}-159.0.1-aliasmode.2.lock").exists()
    assert not (aliasmode / f".{CH}-150.0-aliasmode.1.lock").exists()


def test_clearcote_keeps_its_newest_whole_build_and_anything_newer(tmp_path):
    cache = tmp_path / "clearcote"
    make(cache / "geoip", "db")
    make(cache / "pro-158.0.8127.36-r60", ".verified", "bin")
    make(cache / "pro-159.0.8154.59-r72", ".verified", "bin")
    make(cache / "pro-159.0.8154.59-r73", ".verified", "bin")
    make(cache / "pro-160.0.1.1-r1", "partial")            # still downloading: no .verified yet
    make(cache / "pro-158.0.1.1-r2", ".install-lock")      # an older one another key asked for, downloading now
    oldbuilds.prune(str(tmp_path), {}, running=lambda: [])
    assert names(cache) == {"geoip", "pro-159.0.8154.59-r73", "pro-160.0.1.1-r1", "pro-158.0.1.1-r2"}


def test_cloakbrowser_only_older_builds_than_the_one_it_launches(tmp_path, monkeypatch):
    cache = tmp_path / ".cloakbrowser"
    for name in ("chromium-145.0.7632.1", "chromium-156.0.1.2-pro", "chromium-158.0.8127.36.1-pro", "chromium-159.0.1.1-pro"):
        make(cache / name)
    (cache / "license.key").write_text("k")
    fake = types.ModuleType("cloakbrowser.download")
    fake.binary_info = lambda release_channel=None: {
        "installed": True, "version": "158.0.8127.36.1", "cache_dir": str(cache / "chromium-158.0.8127.36.1-pro")}
    monkeypatch.setitem(sys.modules, "cloakbrowser.download", fake)
    monkeypatch.undo()  # drop the autouse stand-in for cloak_old, keep nothing else
    monkeypatch.setitem(sys.modules, "cloakbrowser.download", fake)
    r = oldbuilds.prune("", {}, running=lambda: [])
    assert names(cache) == {"chromium-158.0.8127.36.1-pro", "chromium-159.0.1.1-pro", "license.key"}
    assert sorted(r["removed"]) == ["chromium-145.0.7632.1", "chromium-156.0.1.2-pro"]


def test_this_computers_processes_can_be_listed():
    procs = oldbuilds.running_executables()
    assert procs and any("python" in p for p in procs)
