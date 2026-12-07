import io
import json
import struct
import zipfile

import pytest

import extensions

ID = "ddkjiahejlhfcafbddmgiahcphecmpfh"


def crx(files: dict[str, str], version: int = 3) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, text in files.items():
            z.writestr(name, text)
    header = b"\x12\x34" * 7
    if version == 3:
        return b"Cr24" + struct.pack("<II", 3, len(header)) + header + buf.getvalue()
    return b"Cr24" + struct.pack("<III", 2, 4, 3) + b"keyy" + b"sig" + buf.getvalue()


@pytest.mark.parametrize("link", [
    f"https://chromewebstore.google.com/detail/ublock-origin-lite/{ID}",
    f"https://chromewebstore.google.com/detail/ublock-origin-lite/{ID}?hl=en&pli=1",
    f"https://chrome.google.com/webstore/detail/ublock-origin-lite/{ID.upper()}",
    f"  {ID}  ",
])
def test_the_id_comes_from_any_form_of_store_link(link):
    assert extensions.extension_id(link) == ID


@pytest.mark.parametrize("link", ["", "https://example.com/extension", "a" * 33, "https://chromewebstore.google.com/detail/x/qqqq"])
def test_a_link_without_an_id_is_refused(link):
    with pytest.raises(ValueError, match="Chrome Web Store link"):
        extensions.extension_id(link)


@pytest.mark.parametrize("version", [2, 3])
def test_an_extension_is_downloaded_once_and_unpacked_as_chromium_loads_it(tmp_path, version):
    files = {
        "manifest.json": json.dumps({"name": "__MSG_appName__", "version": "1.2.3", "default_locale": "de"}),
        "_locales/de/messages.json": "﻿" + json.dumps({"APPNAME": {"message": "Werbeblocker"}}),
        "_metadata/verified_contents.json": "[]",
        "js/main.js": "1",
    }
    calls = []

    def download(ext_id):
        calls.append(ext_id)
        return crx(files, version)

    entry = extensions.install(tmp_path, f"https://chromewebstore.google.com/detail/x/{ID}", download)
    assert entry == {"id": ID, "name": "Werbeblocker", "version": "1.2.3"}
    folder = tmp_path / ID
    assert (folder / "js" / "main.js").read_text() == "1" and not (folder / "_metadata").exists()
    assert json.loads((tmp_path / f"{ID}.json").read_text()) == entry
    assert extensions.install(tmp_path, ID, download) == entry
    assert calls == [ID]
    assert sorted(p.name for p in tmp_path.iterdir()) == [".lock", ID, f"{ID}.json"]


def test_an_unfinished_download_is_replaced(tmp_path):
    (tmp_path / ID).mkdir()
    (tmp_path / ID / "manifest.json").write_text("{}")  # no <id>.json: it never finished
    entry = extensions.install(tmp_path, ID, lambda _: crx({"manifest.json": json.dumps({"name": "Real", "version": "2"})}))
    assert entry["name"] == "Real" and json.loads((tmp_path / ID / "manifest.json").read_text())["name"] == "Real"


@pytest.mark.parametrize("data, error", [
    (b"<HTML>error</HTML>", "didn't send an extension"),
    (b"Cr24" + struct.pack("<II", 3, 999), "damaged"),
    (b"Cr24" + struct.pack("<II", 3, 0) + b"not a zip", "damaged"),
])
def test_a_bad_download_leaves_nothing_behind(tmp_path, data, error):
    with pytest.raises(RuntimeError, match=error):
        extensions.install(tmp_path, ID, lambda _: data)
    assert [p.name for p in tmp_path.iterdir()] == [".lock"]


def test_an_archive_without_a_manifest_is_no_extension(tmp_path):
    with pytest.raises(RuntimeError, match="manifest.json"):
        extensions.install(tmp_path, ID, lambda _: crx({"readme.txt": "hi"}))
    assert [p.name for p in tmp_path.iterdir()] == [".lock"]


def test_names_in_the_archive_cannot_leave_the_library(tmp_path):
    extensions.install(tmp_path / "lib", ID, lambda _: crx({"manifest.json": "{}", "../../escape.txt": "x"}))
    assert not (tmp_path / "escape.txt").exists() and not (tmp_path / "lib" / "escape.txt").exists()


def test_an_update_replaces_the_build_in_the_same_folder_only_when_the_store_has_a_new_one(tmp_path):
    build = {"v": "1.0"}
    calls = []

    def download(ext_id):
        calls.append(ext_id)
        return crx({"manifest.json": json.dumps({"name": "Tool", "version": build["v"]}), f"v{build['v']}.js": "x"})

    extensions.install(tmp_path, ID, download)
    folder = tmp_path / ID
    (folder / "v1.0.js").touch()
    stamp = (folder / "manifest.json").stat().st_mtime_ns
    assert extensions.install(tmp_path, ID, download, update=True)["version"] == "1.0"
    assert (folder / "manifest.json").stat().st_mtime_ns == stamp, "same build: left alone"
    build["v"] = "2.0"
    assert extensions.install(tmp_path, ID, download) == {"id": ID, "name": "Tool", "version": "1.0"}, "no update asked"
    assert extensions.install(tmp_path, ID, download, update=True) == {"id": ID, "name": "Tool", "version": "2.0"}
    assert (folder / "v2.0.js").exists() and not (folder / "v1.0.js").exists()
    assert extensions.info(tmp_path, ID)["version"] == "2.0"
    assert calls == [ID, ID, ID]
    assert sorted(p.name for p in tmp_path.iterdir()) == [".lock", ID, f"{ID}.json"]


def test_a_failed_update_keeps_the_old_build(tmp_path):
    extensions.install(tmp_path, ID, lambda _: crx({"manifest.json": json.dumps({"name": "Tool", "version": "1"})}))
    with pytest.raises(RuntimeError, match="didn't send an extension"):
        extensions.install(tmp_path, ID, lambda _: b"<HTML>", update=True)
    assert extensions.info(tmp_path, ID)["version"] == "1" and (tmp_path / ID / "manifest.json").is_file()


def test_the_store_says_in_one_answer_which_extensions_have_a_newer_build():
    a, b, c, d = "a" * 32, "b" * 32, "c" * 32, "d" * 32
    asked = []

    def store(batch):
        asked.append(batch)
        return (b'<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">'
                b'<app appid="' + a.encode() + b'" status="ok"><updatecheck status="ok" version="2026.1204.2038" codebase="https://x/a.crx"/></app>'
                b'<app appid="' + b.encode() + b'" status="ok"><updatecheck status="noupdate"/></app>'
                b'<app appid="' + c.encode() + b'" status="ok"><updatecheck status="ok" version="1.0"/></app>'
                b'<app appid="' + d.encode() + b'" status="error-unknownApplication"/></gupdate>')

    got = extensions.newer([{"id": a, "version": "2025.1.1"}, {"id": b, "version": "3.0"}, {"id": c, "version": "1.0"},
                            {"id": d, "version": "9"}, {"id": "not-an-id", "version": "1"}], query=store)
    assert got == {a: "2026.1204.2038"}, "the same build the library has is no update, nor is one the store doesn't know"
    assert asked == [[(a, "2025.1.1"), (b, "3.0"), (c, "1.0"), (d, "9")]]


def test_many_extensions_are_asked_about_in_batches_and_an_unreadable_version_asks_for_any(monkeypatch):
    monkeypatch.setattr(extensions, "CHECK_BATCH", 2)
    asked = []
    ids = [chr(ord("a") + k) * 32 for k in range(5)]
    got = extensions.newer([{"id": i, "version": "beta" if i == ids[0] else "1.0"} for i in ids],
                           query=lambda batch: asked.append(batch) or b"<gupdate/>")
    assert got == {} and [len(x) for x in asked] == [2, 2, 1] and asked[0][0] == (ids[0], "0.0.0.0")
    with pytest.raises(RuntimeError, match="couldn't be read"):
        extensions.newer([{"id": ids[0], "version": "1"}], query=lambda _b: b"<html>")
