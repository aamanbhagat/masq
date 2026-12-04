"""Chrome Web Store extensions kept once in Masq's own library, for any profile to load.

The library is a folder (`<data>/Masq/extensions/`) holding, for each extension:
    <id>/        the unpacked extension, the folder a profile's `extension_paths` names
    <id>.json    {"id", "name", "version"}, written last, so a folder without it is an unfinished download
The core lists the library from the `.json` files and removes entries; this module downloads and updates them.
"""
from __future__ import annotations

import io
import json
import os
import re
import shutil
import struct
import tempfile
import zipfile
from pathlib import Path
from typing import Callable

# Extension IDs are 32 letters from a to p (a SHA-256 of the extension's key, written in that alphabet).
_ID = re.compile(r"(?<![a-z])([a-p]{32})(?![a-z])")
# Google's update server answers with the store's current .crx for an ID. `prodversion` is the Chrome version
# asking: the store gives the newest build that version can run.
CRX_URL = ("https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0"
           "&acceptformat=crx2,crx3&x=id%3D{id}%26uc")
MAX_DOWNLOAD = 256 << 20
MAX_UNPACKED = 1 << 30
NOT_A_LINK = "That isn't a Chrome Web Store link. Copy the address of the extension's page in the store, or its 32-letter ID."


def extension_id(link: str) -> str:
    """The ID in a store link (chromewebstore.google.com/detail/<name>/<id>, the older
    chrome.google.com/webstore/detail/… form, either with ?query) or a bare ID."""
    text = (link or "").strip().lower()
    found = _ID.findall(text)
    if not found:
        raise ValueError(NOT_A_LINK)
    return found[-1]


def fetch(ext_id: str) -> bytes:
    import httpx

    with httpx.stream("GET", CRX_URL.format(id=ext_id), follow_redirects=True, timeout=httpx.Timeout(30.0, read=60.0)) as r:
        if r.status_code == 404:
            raise RuntimeError("The Chrome Web Store has no extension with that ID (it may have been taken down).")
        if r.status_code != 200:
            raise RuntimeError(f"The Chrome Web Store answered HTTP {r.status_code}.")
        data = bytearray()
        for chunk in r.iter_bytes(1 << 20):
            data += chunk
            if len(data) > MAX_DOWNLOAD:
                raise RuntimeError("The extension is too large to download.")
    return bytes(data)


def crx_zip(data: bytes) -> bytes:
    """The zip inside a .crx file (versions 2 and 3: a header with the signature, then the zip)."""
    if data[:4] != b"Cr24" or len(data) < 12:
        raise RuntimeError("The Chrome Web Store didn't send an extension. It may be paid, or not offered in your country.")
    version = struct.unpack("<I", data[4:8])[0]
    if version == 3:
        start = 12 + struct.unpack("<I", data[8:12])[0]
    elif version == 2:
        if len(data) < 16:
            raise RuntimeError("The extension's file is damaged.")
        key_len, sig_len = struct.unpack("<II", data[8:16])
        start = 16 + key_len + sig_len
    else:
        raise RuntimeError(f"Unknown extension file version {version}.")
    if start >= len(data):
        raise RuntimeError("The extension's file is damaged.")
    return data[start:]


def unpack(zipped: bytes, into: Path) -> None:
    try:
        z = zipfile.ZipFile(io.BytesIO(zipped))
    except zipfile.BadZipFile:
        raise RuntimeError("The extension's file is damaged.") from None
    with z:
        if sum(i.file_size for i in z.infolist()) > MAX_UNPACKED:
            raise RuntimeError("The extension is too large to unpack.")
        z.extractall(into)  # extractall keeps every name inside `into` (drops "..", drive letters, leading "/")
    # The store's signature list. Chromium refuses an unpacked folder holding a name that starts with "_" it
    # doesn't know, and this one only means something to an installed, signed copy.
    shutil.rmtree(into / "_metadata", ignore_errors=True)
    if not (into / "manifest.json").is_file():
        raise RuntimeError("The download has no manifest.json, so it isn't an extension Chromium can load.")


def _message(folder: Path, manifest: dict, value: str) -> str:
    """`__MSG_name__` resolved from the extension's default language, as Chromium shows it."""
    m = re.fullmatch(r"__MSG_(\w+)__", value or "")
    if not m:
        return value
    locales = folder / "_locales"
    for locale in (manifest.get("default_locale"), "en", "en_US"):
        if not locale:
            continue
        try:
            messages = json.loads((locales / locale / "messages.json").read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        for key, entry in messages.items():
            if key.lower() == m.group(1).lower() and isinstance(entry, dict) and entry.get("message"):
                return str(entry["message"])
    return value


def describe(folder: Path, ext_id: str) -> dict:
    try:
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8-sig"))
    except ValueError:
        raise RuntimeError("The extension's manifest.json can't be read.") from None
    name = _message(folder, manifest, str(manifest.get("name") or "")).strip() or ext_id
    return {"id": ext_id, "name": name, "version": str(manifest.get("version") or "")}


def info(root: Path, ext_id: str) -> dict | None:
    """The library's entry, if the extension is in it whole."""
    try:
        got = json.loads((root / f"{ext_id}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return got if isinstance(got, dict) and (root / ext_id / "manifest.json").is_file() else None


def install(root: str | Path, link: str, download: Callable[[str], bytes] = fetch, update: bool = False) -> dict:
    """Adds the linked extension to the library and returns its entry. One that is already there is not
    downloaded again, unless `update`: then the store's current build takes its place in the same folder
    (so the profiles that load it, and what it saved in them, stay as they are)."""
    from engines import _lock_file

    ext_id = extension_id(link)
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    have = info(root, ext_id)
    if have and not update:
        return have
    with open(root / ".lock", "a+") as lock:
        _lock_file(lock)  # another runner adding the same extension waits, then finds it
        have = info(root, ext_id)
        if have and not update:
            return have
        work = Path(tempfile.mkdtemp(prefix=f".{ext_id}-", dir=root))
        try:
            unpacked = work / ext_id
            unpack(crx_zip(download(ext_id)), unpacked)
            entry = describe(unpacked, ext_id)
            if have and have.get("version") == entry["version"]:
                return have  # already the store's build: the folder stays untouched
            final, old = root / ext_id, work / "old"
            if final.exists():  # the build being updated, or an earlier download that never finished
                os.replace(final, old)
            try:
                os.replace(unpacked, final)
            except OSError:
                if old.exists():
                    os.replace(old, final)
                raise
            note = work / "entry.json"
            note.write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")
            os.replace(note, root / f"{ext_id}.json")
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return entry
