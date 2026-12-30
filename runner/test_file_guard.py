"""Unit tests for flow file action security checks and size limits (no browser engine required)."""
import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

import actions


def _fake_run(saved: dict) -> SimpleNamespace:
    return SimpleNamespace(
        set_var=lambda k, v: saved.__setitem__(k, v),
        log=lambda *_a, **_kw: None,
    )


def test_file_actions_block_sensitive_paths_and_symlinks(tmp_path):
    blocked_paths = [
        tmp_path / "masq.db",
        tmp_path / "masq.db-wal",
        tmp_path / "masq.db-shm",
        tmp_path / "logins.key",
        Path.home() / ".ssh" / "id_rsa",
        Path.home() / ".aws" / "credentials",
        Path.home() / ".cloudflared" / "cert.pem",
    ]
    if sys.platform != "win32":
        blocked_paths.append(Path("/etc/shadow"))
    for blocked in blocked_paths:
        with pytest.raises(actions.FlowError) as exc:
            actions._file({"path": str(blocked)})
        assert exc.value.kind == "value" and "security" in exc.value.message

    target = tmp_path / "logins.key"
    target.write_text("secret", encoding="utf-8")
    link = tmp_path / "innocent.txt"
    link.symlink_to(target)
    with pytest.raises(actions.FlowError) as exc:
        actions._file({"path": str(link)})
    assert "logins.key" in exc.value.message


def test_file_read_enforces_size_limit_and_allows_normal_files(tmp_path, monkeypatch):
    normal = tmp_path / "notes.txt"
    normal.write_text("hello\nworld\n", encoding="utf-8")
    saved: dict = {}
    asyncio.run(actions.do_file_read(_fake_run(saved), {}, {"path": str(normal), "format": "text", "into": "ok"}))
    assert saved["ok"] == "hello\nworld\n"

    big = tmp_path / "big.txt"
    big.write_text("0123456789ABCDEF", encoding="utf-8")
    monkeypatch.setattr(actions, "MAX_FILE_BYTES", 8)
    with pytest.raises(actions.FlowError) as exc:
        asyncio.run(actions.do_file_read(_fake_run(saved), {}, {"path": str(big), "format": "text", "into": "bad"}))
    assert "too big" in exc.value.message
    assert "bad" not in saved
