"""Tests for concurrent file-locked CSV/JSONL logging and O(1) header reading in runner/actions.py."""
from __future__ import annotations

import asyncio
import csv
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path

import types

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import actions  # type: ignore
except ModuleNotFoundError:
    # File-locking helpers in actions.py do not use browser/image modules; stub them
    # temporarily only when optional runtime deps (e.g. numpy/cv2/playwright) are absent.
    _saved_mods = {name: sys.modules.get(name) for name in ("dom", "hands", "picture")}
    try:
        for _mod_name in ("dom", "hands", "picture"):
            if _mod_name not in sys.modules:
                _stub = types.ModuleType(_mod_name)
                if _mod_name == "dom":
                    _stub.RAW = object()
                    _stub.Covered = type("Covered", (Exception,), {})
                    _stub.describe = lambda *_a, **_kw: ""
                sys.modules[_mod_name] = _stub
        import actions  # type: ignore
    finally:
        for _mod_name, _prev in _saved_mods.items():
            if _prev is None:
                sys.modules.pop(_mod_name, None)
            else:
                sys.modules[_mod_name] = _prev


class _FakeRun:
    def __init__(self) -> None:
        self.logs: list[tuple[str, str]] = []

    def log(self, msg: str, level: str = "info") -> None:
        self.logs.append((level, msg))


class TestSearchLogLocking(unittest.TestCase):
    def test_empty_file_end_last_line_is_noop(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "empty.csv"
            p.write_bytes(b"")
            actions._end_last_line(p)
            self.assertEqual(p.read_bytes(), b"")

    def test_end_last_line_appends_crlf_for_csv_and_lf_for_jsonl(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            c = Path(tmp) / "log.csv"
            c.write_bytes(b"a,b")
            actions._end_last_line(c)
            self.assertEqual(c.read_bytes(), b"a,b\r\n")

            j = Path(tmp) / "log.jsonl"
            j.write_bytes(b'{"a":1}')
            actions._end_last_line(j)
            self.assertEqual(j.read_bytes(), b'{"a":1}\n')

    def test_read_csv_header_handles_large_file_and_rejects_utf16(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            big = Path(tmp) / "big.csv"
            with big.open("w", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                w.writerow(["run_id", "keyword", "status"])
                for i in range(4000):
                    w.writerow([f"r{i}", f"keyword number {i} padding padding padding", "clicked"])
            self.assertGreater(big.stat().st_size, 150_000)
            header, delim = actions._read_csv_header(big)
            self.assertEqual(header, ["run_id", "keyword", "status"])
            self.assertEqual(delim, ",")

            u16 = Path(tmp) / "u16.csv"
            u16.write_bytes("a,b\n1,2\n".encode("utf-16"))
            with self.assertRaises(actions.FlowError):
                actions._read_csv_header(u16)

    def test_read_csv_header_handles_utf8_multibyte_at_chunk_boundary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "utf8_boundary.csv"
            prefix = "keyword,status,notes\nalpha,ok,"
            # Place a 4-byte emoji right across byte offset 65536
            pad_len = 65534 - len(prefix.encode("utf-8"))
            data = (prefix + ("x" * pad_len) + "🚀\n").encode("utf-8")
            p.write_bytes(data)
            header, delim = actions._read_csv_header(p)
            self.assertEqual(header, ["keyword", "status", "notes"])
            self.assertEqual(delim, ",")

    def test_tz_now_minute_and_search_db_fallback_and_hcaptcha_task(self) -> None:
        import captcha
        import flow as F
        import identity

        ny = F.evaluate('tz_now_minute("America/New_York")', lambda _: None)
        ist = F.evaluate('tz_now_minute("Asia/Kolkata")', lambda _: None)
        bad = F.evaluate('tz_now_minute("Not/A_Zone")', lambda _: None)
        for v in (ny, ist, bad):
            self.assertIsInstance(v, int)
            self.assertGreaterEqual(v, 0)
            self.assertLess(v, 1440)

        class _StandaloneRun:
            world = None

            def __init__(self) -> None:
                self.vars: dict = {}

            def set_var(self, k: str, v: object) -> None:
                self.vars[k] = v

        sr = _StandaloneRun()
        asyncio.run(identity.do_search_db(sr, {}, {"op": "queue_claim", "into": "out"}))
        self.assertEqual(sr.vars["out"], {"available": False})

        class _AskWorld:
            def __init__(self) -> None:
                self.calls: list[tuple[str, dict]] = []

            async def ask(self, what: str, payload: dict) -> dict:
                self.calls.append((what, payload))
                return {"available": True, "claimed": True, "keyword": "alpha"}

        sr.world = _AskWorld()
        asyncio.run(identity.do_search_db(sr, {}, {"op": "queue_claim", "owner": "p1", "lease_sec": 120, "into": "out"}))
        self.assertEqual(sr.vars["out"]["keyword"], "alpha")
        self.assertEqual(sr.world.calls[0][0], "search_ledger")
        self.assertEqual(sr.world.calls[0][1]["op"], "queue_claim")

        hc = captcha.Found("hcaptcha", None, None, "site-key-123")
        self.assertEqual(hc.label, "hCaptcha")
        self.assertEqual(captcha.task_for("2captcha", hc, "https://example.com")["type"], "HCaptchaTaskProxyless")
        self.assertEqual(
            captcha.task_for("2captcha", hc, "https://example.com", proxy="http://1.2.3.4:8080")["type"],
            "HCaptchaTask",
        )
        self.assertEqual(captcha.task_for("anticaptcha", hc, "https://example.com")["type"], "HCaptchaTaskProxyless")
        self.assertEqual(captcha.task_for("capsolver", hc, "https://example.com")["type"], "HCaptchaTaskProxyLess")

    def test_concurrent_csv_and_jsonl_appends_preserve_all_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "shared.csv"
            jsonl_path = Path(tmp) / "shared.jsonl"
            run = _FakeRun()
            threads = 8
            per_thread = 15
            errors: list[BaseException] = []

            def worker(tid: int) -> None:
                try:
                    for i in range(per_thread):
                        row = {"tid": tid, "seq": i, "kw": f"kw-{tid}-{i}", "status": "clicked"}
                        asyncio.run(actions.do_file_write(run, {}, {
                            "path": str(csv_path), "format": "csv", "mode": "append", "value": row,
                        }))
                        asyncio.run(actions.do_file_write(run, {}, {
                            "path": str(jsonl_path), "format": "json", "mode": "append", "value": row,
                        }))
                except BaseException as exc:
                    errors.append(exc)

            ts = [threading.Thread(target=worker, args=(t,)) for t in range(threads)]
            for t in ts:
                t.start()
            for t in ts:
                t.join()

            self.assertEqual(errors, [])

            with csv_path.open("r", newline="", encoding="utf-8") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(len(rows), threads * per_thread)
            self.assertEqual(len({r["kw"] for r in rows}), threads * per_thread)

            lines = [ln for ln in jsonl_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
            self.assertEqual(len(lines), threads * per_thread)
            parsed = [json.loads(ln) for ln in lines]
            self.assertEqual(len({r["kw"] for r in parsed}), threads * per_thread)


if __name__ == "__main__":
    unittest.main()
