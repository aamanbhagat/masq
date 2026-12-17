"""Scrapers: collect data from web pages into files.

A scraper is a flow with one `scrape` step whose fields hold the whole setup (see `problems` for what they
mean). It opens each address, reads either the elements the person picked (a repeating item and its fields)
or the whole page, follows next pages, item links and, if asked, links across a site, then writes the rows in
the chosen formats into a folder.

Everything is read from Masq's own isolated script world (dom.Dom.call), so the page can't see the scraper's
queries. Clicks on Next and Load more go through the human-like hands; scrolling is the hands' wheel.
Images and robots.txt are fetched through the profile's proxy, never Playwright's request client (which would
use your real IP).

The pure parts (addresses, cleaning, files) are at the top and are tested without a browser.
"""
from __future__ import annotations

import asyncio
import csv
import hashlib
import html as htmllib
import io
import itertools
import json
import os
import random
import math
import re
import sqlite3
import sys
import time
import zipfile
from collections import deque
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse
from xml.etree import ElementTree as ET

from record import MADE_JS
from xml.sax.saxutils import escape as xml_escape

FORMATS = {"csv": ".csv", "xlsx": ".xlsx", "json": ".json", "jsonl": ".jsonl", "xml": ".xml", "html": ".html", "md": ".md", "sqlite": ".sqlite"}
READABLE = ("jsonl", "json", "csv", "sqlite", "xlsx", "xml")       # formats "Add to the file" can read back
TAKES = ("text", "html", "attr", "link", "image", "value", "exists", "count")
CAPTURES = ("meta", "text", "markdown", "headings", "links", "images", "tables", "jsonld", "contacts")
PAGE_FILES = ("screenshot", "html", "markdown", "text")
META_COLUMNS = ("page_url", "scraped_at")
MAX_ROWS = 200_000
DEFAULT_FOLDER = "~/Documents/Masq Scrapes"
DEFAULT_NAME = "{scraper} {date} {time}"



def first_line(e: BaseException) -> str:
    """An error's first line, or its kind when it has no text (a timeout has none). As flow.first_line: this file
    doesn't import the flow engine."""
    text = str(e).strip()
    return text.splitlines()[0] if text else type(e).__name__

class ScrapeError(Exception):
    pass


# ---------------------------------------------------------------------------
# The setup
# ---------------------------------------------------------------------------

def spec_of(p: dict) -> dict:
    """The step's fields with every default filled in."""
    out = dict(p or {})
    out["collect"] = out.get("collect") or "fields"
    out["fields"] = [f for f in out.get("fields") or [] if isinstance(f, dict)]
    out["page"] = [c for c in out.get("page") or [] if c in CAPTURES] or (["meta", "text"] if out["collect"] == "page" else [])
    out["files"] = [c for c in out.get("files") or [] if c in PAGE_FILES]
    out["next"] = dict(out.get("next") or {})
    out["next"].setdefault("how", "none")
    out["follow"] = dict(out.get("follow") or {})
    out["crawl"] = dict(out.get("crawl") or {})
    out["output"] = dict(out.get("output") or {})
    o = out["output"]
    o["formats"] = [f for f in o.get("formats") or [] if f in FORMATS] or ["csv"]
    o["folder"] = str(o.get("folder") or DEFAULT_FOLDER)
    o["name"] = str(o.get("name") or DEFAULT_NAME)
    o["exists"] = o.get("exists") or "new"
    o["save"] = o.get("save") is not False
    # Where it starts: the addresses (a scraper), or the page a flow has open when the step comes (a step in a flow).
    out["source"] = "here" if out.get("source") == "here" else "urls"
    out["robots"] = out.get("robots") is not False
    out["meta"] = out.get("meta") is not False
    out["on_error"] = out.get("on_error") or "skip"
    return out


def _int(v: Any, default: int) -> int:
    try:
        return int(float(str(v).strip())) if str(v).strip() not in ("", "None") else default
    except (ValueError, OverflowError):      # "inf", "1e999"
        return default


def problems(p: dict) -> list[str]:
    """What stops this setup from running, in words for the person. Empty when it can run."""
    if (p or {}).get("mode") == "value":
        import extract as pull
        return pull.problems(p)
    s = spec_of(p)
    out: list[str] = []
    if s["source"] == "here":
        pass                              # the page the flow has open
    elif not str(s.get("urls") or "").strip() and not str(s.get("urls_file") or "").strip():
        out.append("Add at least one address to scrape.")
    else:
        try:
            if "{{" not in str(s.get("urls") or ""):
                expand_urls(str(s.get("urls") or ""))
        except ScrapeError as e:
            out.append(str(e))
    if s["collect"] == "fields" and not s["fields"]:
        out.append("Add at least one field to collect, or choose to collect the whole page.")
    names: list[str] = []
    for where, fields in (("", s["fields"] if s["collect"] == "fields" else []), ("item page ", (s["follow"].get("fields") or []) if s["follow"].get("field") else [])):
        for f in fields:
            name = str(f.get("name") or "").strip()
            if not name:
                out.append(f"A field on the {where}list has no name." if where else "A field has no name.")
                continue
            if name.lower() in (n.lower() for n in names) or name in META_COLUMNS:   # files like SQLite's ignore case
                out.append(f"Two columns are called “{name}”. Give each field its own name.")
            names.append(name)
            if f.get("take") not in (None, "", *TAKES):
                out.append(f"“{name}”: unknown kind of value {f.get('take')!r}.")
            if f.get("take") == "attr" and not str(f.get("attr") or "").strip():
                out.append(f"“{name}”: say which attribute to read.")
            if f.get("regex"):
                try:
                    re.compile(str(f["regex"]))
                except re.error as e:
                    out.append(f"“{name}”: the pattern isn't valid ({e}).")
    follow = s["follow"].get("field")
    if follow and follow not in [str(f.get("name") or "") for f in s["fields"]]:
        out.append(f"Open each item's link: there is no field called “{follow}”.")
    for box in ("match", "skip"):
        for part in patterns(str(s["crawl"].get(box) or "")):
            if part.startswith("re:"):
                try:
                    re.compile(part[3:])
                except re.error as e:
                    out.append(f"Follow links: the pattern {part[3:]} isn't valid ({e}).")
    if s["next"]["how"] in ("click", "more") and not str(s["next"].get("sel") or "").strip():
        out.append("Next pages: pick the button or link that goes on.")
    if s["output"]["save"] and s["output"]["exists"] == "add" and not any(f in READABLE for f in s["output"]["formats"]):
        out.append("To add to an earlier file, also save as CSV, Excel, JSON, JSON Lines, XML or SQLite (Masq reads the earlier rows back from it).")
    return out


# ---------------------------------------------------------------------------
# Addresses
# ---------------------------------------------------------------------------

_RANGE = re.compile(r"\{(\d+)-(\d+)(?::(\d+))?\}")


def expand_urls(text: str) -> list[str]:
    """One address per line. `{1-20}` (or `{01-20}`, `{0-100:10}`) stands for every number in that range.
    Lines starting with # are notes. An address without http(s):// gets https://."""
    out: list[str] = []
    for raw in str(text or "").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        ranges = list(_RANGE.finditer(line))
        choices, total = [], 1
        for m in ranges:
            if max(len(m.group(1)), len(m.group(2))) > 12:
                raise ScrapeError(f"The range {m.group(0)} is too big.")
            a, b, step = int(m.group(1)), int(m.group(2)), int(m.group(3) or 1)
            if step < 1:
                raise ScrapeError(f"The range {m.group(0)} needs a step of 1 or more.")
            count = abs(b - a) // step + 1
            total *= count                     # counted before any address is made: {1-99999}/{1-99999} is refused at once
            if count > 100_000 or len(out) + total > MAX_ROWS:
                raise ScrapeError(f"The range {m.group(0)} is too big." if count > 100_000 else "That is too many addresses for one scraper.")
            padded = [g for g in (m.group(1), m.group(2)) if g.startswith("0") and len(g) > 1]   # {01-10} and {10-01} alike
            width = max(map(len, padded)) if padded else 0
            nums = range(a, b + 1, step) if a <= b else range(a, b - 1, -step)
            choices.append([str(n).zfill(width) for n in nums])
        for combo in itertools.product(*choices) if ranges else [()]:
            url, shift = line, 0
            for m, value in zip(ranges, combo):
                url = url[:m.start() + shift] + value + url[m.end() + shift:]
                shift += len(value) - (m.end() - m.start())
            if re.match(r"^(javascript|data|mailto|tel|about|blob|chrome|vbscript):", url, re.I):
                raise ScrapeError(f"{url[:60]} isn't a web address.")
            if not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I):
                url = "https://" + url
            if urlparse(url).scheme not in ("http", "https", "file"):
                raise ScrapeError(f"{url} isn't a web address.")
            out.append(url)
        if len(out) > MAX_ROWS:
            raise ScrapeError("That is too many addresses for one scraper.")
    return out


def urls_from_file(path: str) -> list[str]:
    """Addresses from a text or CSV file: every cell that is a web address."""
    p = Path(path).expanduser()
    try:
        data = p.read_bytes()
    except OSError as e:
        raise ScrapeError(f"Couldn't read {p}: {e.strerror or e}")
    # Saved by Excel: UTF-16 with its mark ("Unicode Text"), or on Windows its code page. Addresses are plain ASCII,
    # so the last guess can't spoil them.
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = data.decode("utf-16")
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("cp1252", errors="replace")
    found: list[str] = []
    suffix = p.suffix.lower()
    rows = csv.reader(io.StringIO(text), delimiter="\t" if suffix == ".tsv" else ",") if suffix in (".csv", ".tsv") else ([line] for line in text.splitlines())
    for row in rows:
        for cell in row:
            cell = cell.strip()
            if re.match(r"^https?://", cell, re.I):
                found.append(cell)
    return found


def share(urls: list[str], index: int, of: int) -> list[str]:
    """This profile's part when several profiles share one list of addresses."""
    return urls[index::of] if of > 1 else urls


# ---------------------------------------------------------------------------
# Cleaning values
# ---------------------------------------------------------------------------

# A number: groups of three after a thousands mark ("1,299.99", "1.299,99", "12 345"), or plain digits with a
# decimal part, or a decimal part alone (".99"). A mark followed by anything but three digits ends the number,
# so "4.5 4,231 reviews" is 4.5 and "Sizes 8, 9, 10" is 8.
_NUM = re.compile(r"\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?(?!\d)"            # India's lakhs and crores: 1,23,456
                  r"|\d{1,3}(?:[ '\u00a0\u202f.,]\d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,]\d+)?|[.,]\d+")
_CURRENCY = "$€£¥₹₽₩¢₺₫₱₴₦"


def parse_number(text: Any) -> int | float | None:
    """The first number in text, with thousands separators of any country: "$1,299.99" → 1299.99,
    "1.299,99 €" → 1299.99, "12 345" → 12345. None if there is none."""
    if isinstance(text, (int, float)) and not isinstance(text, bool):
        return text
    text = str(text or "")
    m = _NUM.search(text)
    return number_at(text, m) if m else None


def number_at(text: str, m: re.Match) -> int | float | None:
    """The number `_NUM` matched in text, with the sign written before or around it."""
    s = re.sub(r"[\s'\u00a0\u202f]", "", m.group(0)).rstrip(".,")
    if s[:1] in ".,":
        s = "0." + s[1:]
    # The sign may stand before a currency mark ("-$12.50"), be a real minus (U+2212), or be accounting brackets.
    # A dash is a minus only when it touches the number (or its currency mark) and doesn't join two words or numbers:
    # "SKU-42", "10-20", "COVID-19" and "Size M - $19.99" have none.
    lead = text[:m.start()].rstrip(_CURRENCY)
    dash = lead[-1:] in ("-", "\u2212", "\u2012", "\u2013") and (len(lead) == 1 or not lead[-2].isalnum())
    before = text[:m.start()].rstrip(" \u00a0" + _CURRENCY)
    after = text[m.end():].lstrip(" \u00a0" + _CURRENCY)
    # Brackets are an accountant's minus round money ("($5)", "(1,234.00)"), not round a count ("(128) reviews").
    money = any(c in _CURRENCY for c in text[len(before):m.start()] + text[m.end():len(text) - len(after)]) or bool(re.search(r"[.,]\d{1,2}$", m.group(0)))
    neg = dash or (before.endswith("(") and after.startswith(")") and money)
    dot, comma = s.rfind("."), s.rfind(",")
    if dot >= 0 and comma >= 0:
        dec = "." if dot > comma else ","
        s = s.replace("," if dec == "." else ".", "").replace(dec, ".")
    elif comma >= 0:
        tail = s[comma + 1:]
        s = s.replace(",", "") if (len(tail) == 3 and s.count(",") >= 1 and not s.startswith("0,")) else s.replace(",", ".")
    elif s.count(".") > 1:
        s = s.replace(".", "")
    try:
        n: int | float = int(s) if "." not in s else float(s)       # whole numbers stay exact, however long
    except ValueError:
        return None
    return -n if neg else n


def clean(value: Any, f: dict) -> Any:
    """A field's value after its clean-up: keep a pattern's match, read it as a number, or a default when empty."""
    if isinstance(value, list):
        out = [clean(v, {**f, "default": None}) for v in value]
        # "Every match" that found nothing is as empty as a missing value: it gets the default too.
        return out if out or f.get("default") in (None, "") else f["default"]
    if isinstance(value, (bool, int, float)) and not f.get("number"):
        return value
    v = value if value is not None else ""
    if f.get("regex") and isinstance(v, str):
        m = re.search(str(f["regex"]), v, re.S)
        v = (m.group(1) if m.groups() else m.group(0)) if m else ""
        v = v if v is not None else ""
    if f.get("replace") and isinstance(v, str):
        for pair in str(f["replace"]).splitlines():
            if "=>" in pair:
                a, b = pair.split("=>", 1)
                if a.strip():                  # an empty left side would put the right side between every letter
                    v = v.replace(a.strip(), b.strip())
    if f.get("number"):
        n = parse_number(v)
        v = n if n is not None else ""
    if (v == "" or v is None) and f.get("default") not in (None, ""):
        v = f["default"]
    return v


def finish_rows(rows: list[dict], fields: list[dict]) -> list[dict]:
    """Cleans every field and drops rows missing a field marked required."""
    by = {str(f.get("name")): f for f in fields}
    out = []
    for r in rows:
        row = {k: clean(v, by[k]) if k in by else v for k, v in r.items()}
        if any(by[k].get("required") and _missing(row.get(k)) for k in by if k in row):
            continue
        out.append(row)
    return out


def _missing(v: Any) -> bool:
    """Empty, for a required field: 0 and false are values (a count of 0 is still a count)."""
    return v is None or v is False or (isinstance(v, (str, list)) and len(v) == 0)


def key_of(row: dict, dedupe: str) -> str:
    """What makes a row the same as another: the named columns, or the whole row. Values compare as the text a file
    holds, so a row read back from a CSV ("1") matches the same row freshly scraped (1)."""
    names = [n.strip() for n in str(dedupe or "").split(",") if n.strip()]
    if dedupe == "row" or not names:
        # An empty value counts as none: a row read back from a file has "" for a column this row doesn't have.
        return json.dumps({k: t for k, v in row.items() if (t := str(flat(v))) not in ("", "None")}, sort_keys=True, ensure_ascii=False)
    return json.dumps([str(flat(row.get(n))) for n in names], ensure_ascii=False)


def unique(rows: list[dict], dedupe: str, seen: set | None = None) -> list[dict]:
    seen = set() if seen is None else seen
    out = []
    ignore = set(META_COLUMNS) if dedupe == "row" else set()
    for r in rows:
        k = key_of({a: b for a, b in r.items() if a not in ignore}, dedupe)
        if k not in seen:
            seen.add(k)
            out.append(r)
    return out


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------

def file_stem(template: str, *, scraper: str, profile: str, now: float | None = None, run: str = "") -> str:
    t = time.localtime(now)
    name = (template or DEFAULT_NAME)
    for k, v in (("{scraper}", scraper), ("{profile}", profile), ("{date}", time.strftime("%Y-%m-%d", t)),
                 ("{time}", time.strftime("%H-%M-%S", t)), ("{run}", run[:8])):
        name = name.replace(k, v or "")
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", name).strip(" .") or "scrape"
    while len(name.encode("utf-8")) > 180:     # file names are limited in bytes (255), and a CJK letter is three
        name = name[:-1]
    return name


def columns(rows: list[dict]) -> list[str]:
    cols: dict[str, None] = {}
    for r in rows:
        for k in r:
            if k not in META_COLUMNS:
                cols[k] = None
    for k in META_COLUMNS:
        if any(k in r for r in rows):
            cols[k] = None
    return list(cols)


def flat(v: Any) -> str | int | float:
    """A value for a flat cell: lists of words on lines of their own, anything nested as JSON."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, list) and all(not isinstance(x, (list, dict)) for x in v):
        return "\n".join(str(flat(x)) for x in v)
    if isinstance(v, (list, dict)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


def _atomic(path: Path, write) -> None:
    tmp = path.with_name(f".{path.name}.part")
    try:
        write(tmp)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink()


def _col_name(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


_XML_BAD = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def _x(v: Any) -> str:
    return xml_escape(_XML_BAD.sub("", str(v)))


def _xa(v: Any) -> str:
    """An XML attribute value, quoted."""
    return '"' + xml_escape(_XML_BAD.sub("", str(v)), {'"': "&quot;"}) + '"'


def inert(v: Any) -> Any:
    """A CSV cell a spreadsheet won't run: page text starting =, +, - or @ would be read as a formula
    (=HYPERLINK(...) sending your data away), so it gets a leading '. Numbers stay numbers."""
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r") and not re.fullmatch(r"[-+]?\d+(\.\d+)?", v):
        return "'" + v
    return v


def _cell_number(text: str | None) -> int | float | str:
    """A number cell of an xlsx file as it was written ("1e-05" stays 0.00001, not 1)."""
    if not text:
        return ""
    try:
        f = float(text)
        return int(f) if f.is_integer() and abs(f) < 2**53 and not re.search(r"[.eE]", text) else f
    except ValueError:
        return text


# Saved pages and reports open in a normal browser, on the Mac's own connection: they may load nothing from the web.
OFFLINE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"


_LONE_SURROGATE = re.compile("[\ud800-\udfff]")


def _whole(v: Any) -> Any:
    """A value with half a character (a lone surrogate, which a page's text can hold) made a �: no file can be written
    with one in it, and the rows already scraped would be lost with the file."""
    if isinstance(v, str):
        return _LONE_SURROGATE.sub("\ufffd", v)
    if isinstance(v, list):
        return [_whole(x) for x in v]
    if isinstance(v, dict):
        return {_whole(k): _whole(x) for k, x in v.items()}
    return v


def write_rows(path: Path, fmt: str, rows: list[dict], title: str = "") -> None:
    rows = _whole(rows)
    cols = columns(rows)
    path.parent.mkdir(parents=True, exist_ok=True)

    def w_csv(tmp: Path) -> None:
        with tmp.open("w", newline="", encoding="utf-8-sig") as f:       # the mark lets Excel read accents right
            out = csv.writer(f)
            out.writerow([inert(c) for c in cols])
            for r in rows:
                out.writerow([inert(flat(r.get(c))) for c in cols])

    def w_json(tmp: Path) -> None:
        tmp.write_text(json.dumps(rows, ensure_ascii=False, indent=2, default=str), encoding="utf-8")

    def w_jsonl(tmp: Path) -> None:
        with tmp.open("w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False, default=str) + "\n")

    def w_xml(tmp: Path) -> None:
        # Element names from column names, made unique: "price €" and "price $" would both be price__ otherwise.
        tags: dict[str, str] = {}
        for c in cols:
            # Letters, digits, - . and _ of ASCII only: some of what Python takes for a letter or a digit (², ½)
            # isn't allowed in an XML name, and the file wouldn't open. The column's own name goes in name=.
            t = re.sub(r"[^A-Za-z0-9_.-]", "_", c if re.match(r"[A-Za-z_]", c) else "_" + c)
            base, n = t, 2
            while t in tags.values():
                t, n = f"{base}_{n}", n + 1
            tags[c] = t
        parts = ['<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n']
        for r in rows:
            # The column's own name goes with a tag that had to differ from it, so reading the file back gets it.
            parts.append("  <row>" + "".join(f"<{tags[c]}{'' if tags[c] == c else ' name=' + _xa(c)}>{_x(flat(r.get(c)))}</{tags[c]}>" for c in cols) + "</row>\n")
        parts.append("</rows>\n")
        tmp.write_text("".join(parts), encoding="utf-8")

    def w_html(tmp: Path) -> None:
        def cell(v: Any) -> str:
            s = flat(v)
            s = s if isinstance(s, str) else str(s)
            if re.match(r"^https?://\S+$", s):
                # A link, never an <img>: opening the report must not fetch from the site over the Mac's own connection.
                return f'<a href="{htmllib.escape(s)}" rel="noreferrer">{htmllib.escape(s)}</a>'
            return htmllib.escape(s).replace("\n", "<br>")
        head = "".join(f"<th>{htmllib.escape(c)}</th>" for c in cols)
        body = "".join("<tr>" + "".join(f"<td>{cell(r.get(c))}</td>" for c in cols) + "</tr>\n" for r in rows)
        tmp.write_text(f"""<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{OFFLINE_CSP}"><meta name="referrer" content="no-referrer"><title>{htmllib.escape(title)}</title>
<style>body{{font:13px/1.45 -apple-system,system-ui,sans-serif;margin:24px;color:#1d1d22}}h1{{font-size:18px}}
table{{border-collapse:collapse}}th,td{{border:1px solid #d9d9e0;padding:6px 9px;vertical-align:top;text-align:left;max-width:420px;overflow-wrap:anywhere}}
th{{background:#f3f3f7;position:sticky;top:0}}img{{max-width:120px;max-height:90px}}@media(prefers-color-scheme:dark){{body{{background:#17171b;color:#e9e9ee}}th{{background:#24242a}}th,td{{border-color:#33333b}}a{{color:#9aa3ff}}}}</style>
<h1>{htmllib.escape(title)}</h1><p>{len(rows)} rows</p><table><thead><tr>{head}</tr></thead><tbody>
{body}</tbody></table>""", encoding="utf-8")

    def w_md(tmp: Path) -> None:
        esc = lambda v: str(flat(v)).replace("|", "\\|").replace("\n", "<br>")
        lines = ["| " + " | ".join(esc(c) for c in cols) + " |", "|" + "---|" * len(cols)]
        lines += ["| " + " | ".join(esc(r.get(c)) for c in cols) + " |" for r in rows]
        tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")

    def w_sqlite(tmp: Path) -> None:
        con = sqlite3.connect(tmp)
        try:
            q = lambda c: '"' + c.replace('"', '""') + '"'
            names: list[str] = []          # SQLite column names ignore case: "Name" and "name" can't both be one
            for c in cols:
                name, n = c, 2
                while name.lower() in (x.lower() for x in names):
                    name, n = f"{c} ({n})", n + 1
                names.append(name)
            fit = lambda v: str(v) if isinstance(v, int) and not -2**63 <= v < 2**63 else v    # too big for SQLite's integers
            con.execute(f"CREATE TABLE rows ({', '.join(q(c) for c in names) or 'empty'})")
            if cols:
                con.executemany(f"INSERT INTO rows VALUES ({', '.join('?' * len(cols))})", [[fit(flat(r.get(c))) for c in cols] for r in rows])
            con.commit()
        finally:
            con.close()

    def w_xlsx(tmp: Path) -> None:
        def c(ref: str, v: Any, style: int = 0) -> str:
            v = flat(v)
            s = f' s="{style}"' if style else ""
            if isinstance(v, (int, float)) and abs(v) < 1e15:
                return f'<c r="{ref}"{s}><v>{v}</v></c>'
            text = str(v)[:32767]
            return f'<c r="{ref}" t="inlineStr"{s}><is><t xml:space="preserve">{_x(text)}</t></is></c>'
        sheet = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
                 '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>']
        sheet.append('<row r="1">' + "".join(c(f"{_col_name(i)}1", col, 1) for i, col in enumerate(cols)) + "</row>")
        for n, r in enumerate(rows, start=2):
            sheet.append(f'<row r="{n}">' + "".join(c(f"{_col_name(i)}{n}", r.get(col)) for i, col in enumerate(cols)) + "</row>")
        sheet.append("</sheetData></worksheet>")
        files = {
            "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
            "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
            "xl/workbook.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Rows" sheetId="1" r:id="rId1"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
            "xl/styles.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
            '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>',
            "xl/worksheets/sheet1.xml": "".join(sheet),
        }
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
            for name, data in files.items():
                z.writestr(name, data)

    writer = {"csv": w_csv, "json": w_json, "jsonl": w_jsonl, "xml": w_xml, "html": w_html, "md": w_md, "sqlite": w_sqlite, "xlsx": w_xlsx}[fmt]
    _atomic(path, writer)


def read_rows(path: Path, fmt: str) -> list[dict]:
    """Rows back from a file a scraper wrote (for "Add to the file"). Values from flat formats come back as text."""
    if fmt == "jsonl":
        # Not splitlines(): a text may hold line separators of its own (U+2028), which JSON writes as they are.
        return [json.loads(line) for line in path.read_text(encoding="utf-8").split("\n") if line.strip()]
    if fmt == "json":
        data = json.loads(path.read_text(encoding="utf-8") or "[]")
        return [r for r in data if isinstance(r, dict)] if isinstance(data, list) else []
    if fmt == "csv":
        csv.field_size_limit(2**31 - 1)          # a page's whole text in one cell is longer than csv's default limit (sys.maxsize overflows a C long on Windows)
        # The ' put before text a spreadsheet would run (see inert) comes off again, so the row reads as it was scraped:
        # the header's names too, or a field named "-price" would come back as another field, "'-price".
        def un(v: Any) -> Any:
            return v[1:] if isinstance(v, str) and v[:1] == "'" and v[1:2] in ("=", "+", "-", "@", "\t", "\r") else v
        return [{un(k): un(v) for k, v in r.items()} for r in csv.DictReader(io.StringIO(path.read_text(encoding="utf-8-sig")))]
    if fmt == "sqlite":
        # As a URI, the path's own ?, # and % would be read as its parts: they are written as %XX.
        con = sqlite3.connect(f"file:{quote(str(path))}?mode=ro", uri=True)
        try:
            cur = con.execute("SELECT * FROM rows")
            names = [d[0] for d in cur.description]
            return [dict(zip(names, r)) for r in cur.fetchall()]
        finally:
            con.close()
    if fmt == "xml":
        return [{child.get("name") or child.tag: child.text or "" for child in row} for row in ET.parse(path).getroot()]
    if fmt == "xlsx":
        ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        with zipfile.ZipFile(path) as z:
            root = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
            # Saved again by Excel, text cells point into a shared list instead of holding their text.
            shared = ["".join(t.text or "" for t in si.iter(f"{{{ns['m']}}}t"))
                      for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", ns)] if "xl/sharedStrings.xml" in z.namelist() else []
        table = []
        def column(ref: str | None) -> int | None:
            """The 0-based column of a cell reference ("C2" -> 2)."""
            letters = re.match(r"[A-Z]+", ref or "")
            if not letters:
                return None
            n = 0
            for ch in letters.group(0):
                n = n * 26 + ord(ch) - 64
            return n - 1

        for row in root.iter(f"{{{ns['m']}}}row"):
            cells: list = []
            for c in row.findall("m:c", ns):
                at = column(c.get("r"))          # Excel leaves empty cells out: each cell goes where it says it is
                if at is not None and at > len(cells):
                    cells.extend([""] * (at - len(cells)))
                t = c.find("m:is/m:t", ns)
                v = c.find("m:v", ns)
                if t is not None:
                    cells.append(t.text or "")
                elif v is not None and c.get("t") == "s":
                    cells.append(shared[int(v.text)] if v.text and int(v.text) < len(shared) else "")
                elif v is not None and c.get("t") in ("str", "inlineStr", "b", "e"):
                    cells.append(v.text or "")
                elif v is not None:
                    cells.append(_cell_number(v.text))
                else:
                    cells.append("")
            table.append(cells)
        if not table:
            return []
        head = [str(h) for h in table[0]]
        return [dict(zip(head, r)) for r in table[1:]]
    raise ScrapeError(f"Can't read {fmt} files back.")


def free_stem(folder: Path, stem: str, formats: list[str]) -> str:
    """A name no earlier run took: its data files and its pages, tables and images folders are all new."""
    def used(s: str) -> bool:
        return any((folder / (s + FORMATS[f])).exists() for f in formats) or any((folder / f"{s} {k}").exists() for k in ("pages", "tables", "images"))
    n, base = 2, stem
    while used(stem):
        stem, n = f"{base} ({n})", n + 1
    return stem


def save_outputs(rows: list[dict], o: dict, *, stem: str, dedupe: str, title: str) -> tuple[list[str], int, int, list[str]]:
    """Writes the rows in every chosen format, each on its own (one that can't be written doesn't stop the others).
    Returns (files, rows in the files, rows that are new, what couldn't be written)."""
    folder = Path(o["folder"]).expanduser()
    folder.mkdir(parents=True, exist_ok=True)
    paths = {f: folder / (stem + FORMATS[f]) for f in o["formats"]}
    mode = o["exists"]
    if mode == "new":
        n = 2
        base = stem
        while any(p.exists() for p in paths.values()):
            stem = f"{base} ({n})"
            paths = {f: folder / (stem + FORMATS[f]) for f in o["formats"]}
            n += 1
    total, added = rows, len(rows)
    if mode == "add":
        earlier: list[dict] | None = None
        unread: list[str] = []
        for f in READABLE:                      # the first that reads back; the typed formats come first
            if f in paths and paths[f].exists():
                try:
                    earlier = read_rows(paths[f], f)
                    break
                except Exception as e:
                    unread.append(f"{paths[f].name} ({first_line(e)})")
        if earlier is None and unread:
            # Writing now would replace what is there with only this run's rows.
            raise ScrapeError(f"Couldn't read the rows already in {', '.join(unread)}, so nothing was added to it. "
                              "Move the file away or choose New file.")
        earlier = earlier or []
        if dedupe:
            seen: set = set()
            earlier = unique(earlier, dedupe, seen)
            fresh = unique(rows, dedupe, seen)
        else:                                   # nothing to tell rows apart by: every earlier row stays, every new one is added
            fresh = rows
        total, added = earlier + fresh, len(fresh)
    files, failed = [], []
    for f, p in paths.items():
        try:
            write_rows(p, f, total, title)
            files.append(str(p))
        except Exception as e:
            failed.append(f"{p.name}: {first_line(e)}")
    if failed and not files:
        raise ScrapeError("Couldn't save the rows: " + "; ".join(failed))
    return files, len(total), added, failed


def slug(text: str, n: int = 60) -> str:
    s = re.sub(r"[^\w\s-]", "", text or "", flags=re.U).strip().lower()
    return re.sub(r"[\s_-]+", "-", s)[:n].strip("-") or "page"


# ---------------------------------------------------------------------------
# Reading pages (all of it runs in Masq's isolated world)
# ---------------------------------------------------------------------------

_HELPERS = r"""
  const qa = (root, sel) => {
    sel = String(sel || '').trim();
    if (!sel) return [root];
    if (/^(xpath=|\/|\(\/)/.test(sel)) {
      const x = sel.replace(/^xpath=/, '');
      // Inside an item, /x and (/x)[1] mean from the item, not from the top of the page.
      const inItem = root !== document && root !== document.documentElement;
      const rel = !inItem ? x : x.startsWith('/') ? '.' + x : x.startsWith('(/') ? '(.' + x.slice(1) : x;
      const got = document.evaluate(rel, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      const out = []; for (let i = 0; i < got.snapshotLength; i++) { const n = got.snapshotItem(i); out.push(n.nodeType === 1 ? n : n.nodeType === 2 ? n.ownerElement : n.parentElement); } return out.filter(Boolean);
    }
    try { return Array.from(root.querySelectorAll(sel)); } catch (e) { throw new Error('The selector ' + sel + " isn't valid CSS"); }
  };
  const abs = (u) => { if (!u) return ''; try { return new URL(u, location.href).href; } catch (e) { return u; } };
  const squash = (s) => String(s || '').replace(/[ \t\r\f\v\u00a0]+/g, ' ').replace(/ *\n[ \n]*/g, '\n').trim();
  // innerText is what shows; textContent also holds scripts and hidden text. offsetParent is null for <html>, <body>
  // and fixed elements though they show, so those count as shown.
  const shown = (el) => el === document.body || el === document.documentElement || el.offsetParent !== null || getComputedStyle(el).position === 'fixed';
  const textOf = (el) => squash(el.innerText !== undefined && shown(el) ? el.innerText : el.textContent);
  const best = (set) => { if (!set) return ''; let top = '', w = -1; for (const part of set.split(',')) { const [u, d] = part.trim().split(/\s+/); const n = parseFloat(d) || 1; if (n > w) { w = n; top = u; } } return top; };
  const imageOf = (el) => {
    const img = el.localName === 'img' ? el : el.querySelector('img');
    if (img) {
      // A lazy-loading page shows a placeholder (often a data: picture) until the real one, named in data-src, loads.
      const real = img.currentSrc || img.getAttribute('src') || '';
      const lazy = img.dataset.src || img.dataset.lazySrc || img.dataset.original || best(img.dataset.srcset || '');
      return abs((!real || real.startsWith('data:')) && lazy ? lazy : real || best(img.getAttribute('srcset') || ''));
    }
    const src = el.querySelector('source[srcset]'); if (src) return abs(best(src.getAttribute('srcset')));
    const bg = getComputedStyle(el).backgroundImage; const m = bg && bg.match(/url\(["']?(.*?)["']?\)/); return m ? abs(m[1]) : '';
  };
  const valueOf = (el, f) => {
    switch (f.take || 'text') {
      case 'html': return el.innerHTML.trim();
      case 'attr': { const v = el.getAttribute(f.attr || ''); return v == null ? '' : (/^(href|src|action|poster|data-src)$/i.test(f.attr) ? abs(v) : v.trim()); }
      case 'link': { const a = el.closest('a[href]') || el.querySelector('a[href]'); return a ? a.href : ''; }
      case 'image': return imageOf(el);
      case 'value': return 'value' in el ? String(el.value) : textOf(el);
      default: return textOf(el);
    }
  };
  const read = (root, f) => {
    const els = qa(root, f.sel);
    const at = /^(xpath=|\/|\(\/).*\/@([\w:-]+)$/.exec(String(f.sel || '').trim());   // //a/@href: that attribute of each
    if (at && !['exists', 'count'].includes(f.take)) f = Object.assign({}, f, { take: 'attr', attr: at[2] });
    if (f.take === 'exists') return els.length > 0;
    if (f.take === 'count') return els.length;
    if (f.all) return els.map((e) => valueOf(e, f)).filter((v) => v !== '');
    return els.length ? valueOf(els[0], f) : '';
  };
"""

EXTRACT_JS = "(arg) => {" + _HELPERS + r"""
  const roots = arg.items ? qa(document, arg.items) : [document.documentElement];
  const rows = roots.slice(0, arg.limit || 100000).map((root) => { const row = {}; for (const f of arg.fields) row[f.name] = read(root, f); return row; });
  return { rows, items: roots.length, url: location.href, title: document.title };
}"""

PAGE_JS = "(want) => {" + _HELPERS + r"""
  const has = (k) => want.includes(k), out = {};
  const meta = (n) => { const m = document.querySelector('meta[name="' + n + '" i], meta[property="' + n + '" i]'); return m ? (m.getAttribute('content') || '').trim() : ''; };
  // The page's main part: <main>, else the only <article> (an index page has many, and is then read whole).
  const articles = document.querySelectorAll('article');
  const main = document.querySelector('main') || document.querySelector('[role=main]') || (articles.length === 1 ? articles[0] : null) || document.body;
  if (has('meta')) {
    out.title = document.title.trim(); out.description = meta('description') || meta('og:description');
    const canon = document.querySelector('link[rel=canonical]'); out.canonical = canon ? canon.href : '';
    out.language = document.documentElement.lang || ''; out.h1 = squash((document.querySelector('h1') || {}).innerText || '');
    out.image = abs(meta('og:image')); out.site_name = meta('og:site_name'); out.author = meta('author') || meta('article:author');
    const when = document.querySelector('time[datetime]');
    out.published = meta('article:published_time') || (when ? when.getAttribute('datetime') : '') || '';
    out.keywords = meta('keywords');
  }
  if (has('text')) out.text = squash(main.innerText).slice(0, 2000000);
  if (has('headings')) out.headings = Array.from(document.querySelectorAll('h1, h2, h3, h4')).map((h) => h.localName + ': ' + squash(h.innerText)).filter((s) => s.length > 4).slice(0, 500);
  if (has('links')) { const seen = new Set(); out.links = [];
    for (const a of document.querySelectorAll('a[href]')) { const u = a.href; if (!/^https?:/.test(u) || seen.has(u)) continue; seen.add(u);
      out.links.push({ url: u, text: squash(a.innerText).slice(0, 200), internal: new URL(u).host === location.host }); if (out.links.length >= 5000) break; } }
  if (has('images')) { const seen = new Set(); out.images = [];
    for (const img of document.images) { const u = imageOf(img); if (!u || u.startsWith('data:') || seen.has(u)) continue; seen.add(u);
      out.images.push({ url: u, alt: (img.alt || '').trim(), width: img.naturalWidth || img.width || 0, height: img.naturalHeight || img.height || 0 }); if (out.images.length >= 2000) break; } }
  if (has('tables')) out.tables = Array.from(document.querySelectorAll('table')).slice(0, 100).map((t) =>
    Array.from(t.rows).slice(0, 5000).map((r) => Array.from(r.cells).map((c) => squash(c.innerText)))).filter((t) => t.length > 1 || (t[0] && t[0].length > 1));
  if (has('jsonld')) { out.jsonld = [];
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { const v = JSON.parse(s.textContent); out.jsonld.push(...(Array.isArray(v) ? v : [v])); } catch (e) {} } }
  if (has('contacts')) { const text = document.body.innerText + ' ' + Array.from(document.querySelectorAll('a[href^="mailto:"], a[href^="tel:"]')).map((a) => { const h = a.getAttribute('href'); try { return decodeURIComponent(h); } catch (e) { return h; } }).map((h) => h.replace(/^(mailto|tel):/, ' ')).join(' ');
    out.emails = Array.from(new Set((text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g) || []).map((e) => e.toLowerCase()))).filter((e) => !/\.(png|jpe?g|gif|webp|svg)$/.test(e)).slice(0, 200);
    // A number in brackets keeps its opening one ("(555) 010-7788"); a date (2026-12-05, 05.12.2026) isn't a phone.
    const date = /^(\d{4}([-.])\d{1,2}\2\d{1,2}|\d{1,2}([-.])\d{1,2}\3\d{4})(?!\d)/;
    out.phones = Array.from(new Set((text.match(/(?:\+|\b00|\()?\d[\d\s().-]{7,}\d/g) || []).map((p) => p.replace(/\s+/g, ' ').trim()).filter((p) => p.replace(/\D/g, '').length >= 8 && p.replace(/\D/g, '').length <= 15 && !date.test(p.replace(/^\(/, ''))))).slice(0, 100);
    const social = /(?:facebook|instagram|twitter|x|linkedin|youtube|tiktok|github|pinterest|t)\.(?:com|me)\//i;
    out.social = Array.from(new Set(Array.from(document.querySelectorAll('a[href]')).map((a) => a.href).filter((u) => social.test(u)))).slice(0, 50); }
  if (has('markdown')) {
    const skip = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'button', 'select', 'input', 'textarea', 'form', 'dialog']);
    const chrome = new Set(['nav', 'footer', 'aside', 'header']);
    const md = (node, depth) => {
      if (node.nodeType === 3) return node.textContent.replace(/\s+/g, ' ');
      if (node.nodeType !== 1) return '';
      const el = node, tag = el.localName;
      if (skip.has(tag) || el.hidden || el.getAttribute('aria-hidden') === 'true') return '';
      // The site's own bars inside the main part are left out, but not an article's header, which holds its title.
      if (chrome.has(tag) && main !== document.body && !(tag === 'header' && (el.closest('article') || el.querySelector('h1, h2')))) return '';
      const inner = () => Array.from(el.childNodes).map((c) => md(c, depth)).join('');
      if (/^h[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(+tag[1]) + ' ' + squash(el.innerText) + '\n\n';
      switch (tag) {
        case 'p': return '\n\n' + inner().trim() + '\n\n';
        case 'br': return '  \n';
        case 'hr': return '\n\n---\n\n';
        case 'strong': case 'b': { const t = inner().trim(); return t ? '**' + t + '** ' : ''; }
        case 'em': case 'i': { const t = inner().trim(); return t ? '*' + t + '* ' : ''; }
        case 'code': return el.closest('pre') ? el.textContent : '`' + el.textContent + '`';
        case 'pre': return '\n\n```\n' + el.textContent.replace(/\n$/, '') + '\n```\n\n';
        case 'blockquote': return '\n\n' + inner().trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
        case 'a': { const t = inner().trim(); const h = el.getAttribute('href'); return t && h && !h.startsWith('javascript:') ? '[' + t + '](' + abs(h) + ')' : t; }
        case 'img': { const u = imageOf(el); return u && !u.startsWith('data:') ? '![' + (el.alt || '').trim() + '](' + u + ')' : ''; }
        case 'ul': case 'ol': { let n = 0; return '\n\n' + Array.from(el.children).filter((c) => c.localName === 'li').map((li) =>
          '  '.repeat(depth) + (tag === 'ol' ? (++n) + '. ' : '- ') + Array.from(li.childNodes).map((c) => md(c, depth + 1)).join('').trim().replace(/\n\n+/g, '\n')).join('\n') + '\n\n'; }
        case 'table': { const rows = Array.from(el.rows).map((r) => Array.from(r.cells).map((c) => squash(c.innerText).replace(/\|/g, '\\|').replace(/\n/g, ' ')));
          if (!rows.length) return ''; const w = Math.max(...rows.map((r) => r.length)); const line = (r) => '| ' + Array.from({ length: w }, (_, i) => r[i] || '').join(' | ') + ' |';
          return '\n\n' + [line(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(line)].join('\n') + '\n\n'; }
        default: return inner();
      }
    };
    out.markdown = md(main, 0).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000000);
  }
  return out;
}"""

HTML_JS = "() => (document.doctype ? '<!doctype ' + document.doctype.name + '>\\n' : '') + document.documentElement.outerHTML"

LINKS_JS = "() => Array.from(document.querySelectorAll('a[href]')).map((a) => a.href).filter((u) => /^https?:/.test(u))"

# How tall a page is and how much text it holds: a whole page read again after Load more counts as changed by these.
SIZE_JS = "() => [document.documentElement.scrollHeight, ((document.body || document.documentElement).innerText || '').length]"

# The box a list scrolls in when it isn't the window: the nearest ancestor of the first item that scrolls, or with no
# items (or none of theirs scrolls), the largest box that does when the window itself can't scroll. Its part in the
# window, its scroll position and its height. A small box beside a page that scrolls (a chat, a menu) isn't it.
AREA_JS = "(items) => {" + _HELPERS + r"""
  const scrolls = (el) => el && el !== document.body && el !== document.documentElement && el.scrollHeight > el.clientHeight + 2
    && /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY);
  let box = null;
  if (items) { let first = null; try { first = qa(document, items)[0]; } catch (e) {}
    for (let e = first && first.parentElement; e; e = e.parentElement) if (scrolls(e)) { box = e; break; } }
  const root = document.scrollingElement || document.documentElement;
  if (!box && root.scrollHeight <= innerHeight + 2) {
    let most = innerWidth * innerHeight * 0.25;
    for (const e of document.querySelectorAll('body *')) { if (!scrolls(e)) continue; const r = e.getBoundingClientRect();
      const a = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      if (a > most) { most = a; box = e; } }
  }
  if (!box) return null;
  const r = box.getBoundingClientRect();
  const x0 = Math.max(0, r.left), y0 = Math.max(0, r.top), x1 = Math.min(innerWidth, r.right), y1 = Math.min(innerHeight, r.bottom);
  if (x1 - x0 < 24 || y1 - y0 < 24) return null;
  return { top: box.scrollTop, height: box.scrollHeight, box: [x0, y0, x1, y1] };
}"""

# How a picked element is turned into a selector, and how a page's repeating items are found. `made` is the
# recorder's test for class names a build tool generated (they change with every release of a site).
_SELECTORS = r"""
  """ + MADE_JS + r"""
  const passing = /^(active|selected|current|hover|focus|open|opened|show|shown|hidden|visible|loaded|lazy|is-|has-|js-)/i;
  const stable = (el) => Array.from(el.classList).filter((c) => !made(c) && !passing.test(c) && c.length < 40 && /^[A-Za-z_-][\w-]*$/.test(c));
  const sig = (el) => el.localName + stable(el).slice(0, 2).map((c) => '.' + CSS.escape(c)).join('');
  const goodId = (el) => el.id && !made(el.id) && /^[A-Za-z][\w-]*$/.test(el.id) && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1;
  const step = (el) => { const s = sig(el), p = el.parentElement; if (!p) return s;
    const same = Array.from(p.children).filter((c) => c.matches(s)); if (same.length < 2) return s;
    return s + ':nth-of-type(' + (Array.from(p.children).filter((c) => c.localName === el.localName).indexOf(el) + 1) + ')'; };
  const unique = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      if (goodId(e)) { parts.unshift('#' + CSS.escape(e.id)); break; }
      parts.unshift(step(e)); const sel = parts.join(' > ');
      try { if (document.querySelectorAll(sel).length === 1) return sel; } catch (x) {}
    }
    return parts.join(' > ');
  };
  const relative = (item, el) => {
    if (item === el) return '';
    const parts = [];
    for (let e = el; e && e !== item; e = e.parentElement) parts.unshift(sig(e));
    let sel = parts.join(' > '); const first = (s) => { try { return item.querySelector(':scope > ' + s) || item.querySelector(s); } catch (x) { return null; } };
    if (item.querySelector(':scope > ' + sel) === el) return ':scope > ' + sel;
    if (item.querySelector(sel) === el) return sel;
    const parts2 = []; for (let e = el; e && e !== item; e = e.parentElement) parts2.unshift(step(e));
    sel = ':scope > ' + parts2.join(' > ');
    return first(sel) === el || item.querySelector(sel) === el ? sel : sel;
  };
  const allLike = (el) => {
    const s = sig(el); let sel = s;
    try { if (document.querySelectorAll(s).length >= 2 && Array.from(document.querySelectorAll(s)).every((x) => x.parentElement && x.parentElement.matches(sig(el.parentElement)))) return s; } catch (x) {}
    const p = el.parentElement; if (!p || p === document.body) return s;
    sel = (goodId(p) ? '#' + CSS.escape(p.id) : unique(p)) + ' > ' + s;
    return sel;
  };
  // An SVG icon (and anything else outside HTML) has no innerText: its textContent stands in.
  const said = (el) => String(el.innerText ?? el.textContent ?? '');
  const guess = (el, taken) => {
    const tag = el.localName, text = said(el).trim(); let take = 'text', name = '';
    if (tag === 'img' || (!text && el.querySelector('img'))) { take = 'image'; name = 'image'; }
    else if (tag === 'a' && !text) { take = 'link'; name = 'link'; }
    else if (/^h[1-6]$/.test(tag) || el.closest('h1,h2,h3,h4')) name = 'title';
    else if (/[$€£¥₹₽]|\b\d+[.,]\d{2}\b|\bprice\b/i.test(text + ' ' + (el.getAttribute('class') || ''))) name = 'price';
    else if (tag === 'time') name = 'date';
    if (!name) { const word = stable(el).map((c) => c.split(/[-_]+/).filter((w) => w.length > 2 && !/^(item|card|text|wrap|inner|container|content|col|row)$/i.test(w)).pop()).find(Boolean);
      name = word ? word.toLowerCase() : 'text'; }
    let n = name, k = 2; while (taken.has(n)) n = name + '_' + (k++); taken.add(n);
    return { name: n, take };
  };
"""

PICK_JS = "function(arg) { const el = this.nodeType === 1 ? this : this.parentElement;" + _SELECTORS + r"""
  arg = arg || {};
  const sample = (e) => (said(e) || e.getAttribute('alt') || e.getAttribute('href') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (arg.mode === 'items') {
    let item = el, best = null;
    for (let e = el; e && e.parentElement && e !== document.body; e = e.parentElement) {
      const s = sig(e), n = Array.from(e.parentElement.children).filter((c) => c.matches(s)).length;
      if (n >= 3) { best = e; break; } if (n >= 2 && !best) best = e;
    }
    item = best || el;
    const selector = allLike(item); let count = 0; try { count = document.querySelectorAll(selector).length; } catch (x) {}
    return { selector, count, sample: sample(item) };
  }
  if (arg.mode === 'field' && arg.within) {
    let items = []; try { items = Array.from(document.querySelectorAll(arg.within)); } catch (x) {}
    const item = items.find((i) => i.contains(el));
    if (!item) return { error: 'outside' };
    const selector = relative(item, el);
    const found = items.filter((i) => { try { return selector ? i.querySelector(selector) : true; } catch (x) { return false; } }).length;
    return { selector, found, items: items.length, sample: sample(el), ...guess(el, new Set(arg.taken || [])) };
  }
  return { selector: unique(el), count: 1, sample: sample(el), ...guess(el, new Set(arg.taken || [])) };
}"""

DETECT_JS = "() => {" + _SELECTORS + r"""
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4; };
  const groups = [];
  for (const parent of document.querySelectorAll('body, body *')) {
    if (parent.children.length < 3 || /^(script|style|svg|select|head|ul)$/.test(parent.localName) && parent.localName !== 'ul') continue;
    const by = new Map();
    for (const c of parent.children) { if (!shown(c) || /^(script|style|br|hr)$/.test(c.localName)) continue; const s = sig(c); if (!by.has(s)) by.set(s, []); by.get(s).push(c); }
    for (const [s, list] of by) {
      if (list.length < 3) continue;
      const texts = list.map((e) => (e.innerText || '').trim().length);
      const avg = texts.reduce((a, b) => a + b, 0) / list.length;
      if (avg < 8) continue;
      const rich = list.filter((e) => e.querySelector('a[href], img') || e.matches('a[href]')).length / list.length;
      const chrome = parent.closest('nav, header, footer, [role=navigation], [role=menu], [role=menubar], [role=tablist]') ? 0.25 : 1;
      const area = list.reduce((a, e) => { const r = e.getBoundingClientRect(); return a + r.width * r.height; }, 0);
      const score = Math.log2(list.length + 1) * Math.log2(Math.min(avg, 600) + 2) * (0.6 + rich) * chrome * Math.log10(area + 10);
      groups.push({ parent, list, score });
    }
  }
  groups.sort((a, b) => b.score - a.score);
  const out = [], used = new Set();
  for (const g of groups) {
    if (out.length >= 5) break;
    const selector = allLike(g.list[0]); if (used.has(selector)) continue; used.add(selector);
    let items = []; try { items = Array.from(document.querySelectorAll(selector)); } catch (x) { continue; } if (items.length < 3) continue;
    const look = items.slice(0, 8), tally = new Map();
    for (const item of look) {
      const seen = new Set();
      for (const el of [item, ...item.querySelectorAll('*')]) {
        if (/^(script|style|svg|path|br|button|input|select|option|source)$/.test(el.localName)) continue;
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
        const kinds = [];
        if (own && el.innerText && el.innerText.trim()) kinds.push('text');
        if (el.localName === 'img') kinds.push('image');
        if (el.localName === 'a' && el.getAttribute('href') && !el.getAttribute('href').startsWith('#')) kinds.push('link');
        for (const take of kinds) { const sel = relative(item, el); const key = take + '|' + sel; if (seen.has(key)) continue; seen.add(key);
          if (!tally.has(key)) tally.set(key, { sel, take, el, hits: 0 }); tally.get(key).hits++; }
      }
    }
    const taken = new Set(), fields = [], values = new Set();
    for (const t of Array.from(tally.values()).filter((t) => t.hits >= Math.max(2, look.length * 0.5)).slice(0, 14)) {
      const first = t.sel ? items[0].querySelector(t.sel) : items[0];
      if (!first) continue;
      // A shortened text whose element carries the whole of it in its title (a long product name): take the title.
      const short = t.take === 'text' && /(\.\.\.|…)\s*$/.test(first.innerText || '') && first.getAttribute('title');
      const value = t.take === 'link' ? (first.closest('a[href]') || first).href : t.take === 'image' ? (first.currentSrc || first.src) : null;
      if (value) { if (values.has(t.take + value)) continue; values.add(t.take + value); }     // the picture and the name often link to the same page
      const g2 = t.take === 'text' ? guess(t.el, taken) : { name: '', take: t.take };
      if (t.take !== 'text') { let n = t.take, k = 2; while (taken.has(n)) n = t.take + '_' + (k++); taken.add(n); g2.name = n; }
      fields.push(short ? { name: g2.name, sel: t.sel, take: 'attr', attr: 'title' } : { name: g2.name, sel: t.sel, take: t.take });
    }
    if (!fields.length) continue;
    out.push({ items: selector, count: items.length, fields, sample: (items[0].innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120) });
  }
  return out;
}"""


def _public(f: dict) -> dict:
    return {"name": str(f.get("name") or ""), "sel": str(f.get("sel") or ""), "take": f.get("take") or "text", "attr": str(f.get("attr") or ""), "all": bool(f.get("all"))}


async def extract(d: Any, items: str, fields: list[dict], limit: int = 0) -> dict:
    """The rows on the page as it is now: one per item (or one for the page when no item is set)."""
    got = await d.call(EXTRACT_JS, {"items": (items or "").strip(), "fields": [_public(f) for f in fields if f.get("name")], "limit": limit}, timeout=30.0)
    return got or {"rows": [], "items": 0}


async def capture(d: Any, want: list[str]) -> dict:
    if not want:
        return {}
    return await d.call(PAGE_JS, want, timeout=30.0) or {}


# ---------------------------------------------------------------------------
# Fetching through the profile's proxy (robots.txt, images)
# ---------------------------------------------------------------------------

class Robots:
    """robots.txt as RFC 9309 reads it: the group naming this browser's product (else `*`), the longest matching rule
    wins (Allow when they tie), `*` matches any run of characters and a final `$` ends the address."""

    def __init__(self, text: str, agent: str):
        product = (agent.split("/")[0].split() or ["*"])[0].lower()
        groups: list[tuple[list[str], list[tuple[bool, str]], float]] = []
        agents: list[str] | None = None
        ruled = False
        for raw in text.splitlines():
            line = raw.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            key, value = (x.strip() for x in line.split(":", 1))
            key = key.lower()
            if key == "user-agent":
                # A User-agent line after a group's rules starts a new group, even when those rules said nothing
                # ("Disallow:" allows everything): it is not one more name for the group before.
                if agents is None or ruled:
                    agents = []
                    groups.append((agents, [], 0.0))
                    ruled = False
                agents.append(value.lower())
            elif groups and key in ("allow", "disallow"):
                ruled = True
                if value:                       # an empty Disallow allows everything
                    groups[-1][1].append((key == "allow", value))
            elif groups and key == "crawl-delay":
                ruled = True
                try:
                    delay = float(value)
                    if math.isfinite(delay):    # a site asking for hours between pages gets a minute
                        groups[-1] = (groups[-1][0], groups[-1][1], min(max(delay, 0.0), 60.0))
                except ValueError:
                    pass
        mine = [g for g in groups if product in g[0]] or [g for g in groups if "*" in g[0]]
        self.rules = [r for g in mine for r in g[1]]
        self.delay = max((g[2] for g in mine), default=0.0)

    @staticmethod
    def _pattern(rule: str) -> re.Pattern:
        end = rule.endswith("$")
        body = "".join(".*" if ch == "*" else re.escape(ch) for ch in (rule[:-1] if end else rule))
        return re.compile(body + ("$" if end else ""))

    def allowed(self, url: str) -> bool:
        u = urlparse(url)
        path = (u.path or "/") + (f"?{u.query}" if u.query else "")
        if path == "/robots.txt":
            return True
        best: tuple[int, bool] | None = None
        for allow, rule in self.rules:
            if self._pattern(rule).match(path):
                rank = (len(rule), allow)       # longer wins; on a tie, allow
                if best is None or rank > best:
                    best = rank
        return True if best is None else best[1]


class Net:
    def __init__(self, profile: dict, agent: str):
        proxy = (profile.get("proxy") or "").strip()
        # httpx needs the scheme the browser takes as given: host:port is an http proxy there too.
        self.proxy = (proxy if "://" in proxy else f"http://{proxy}") if proxy else None
        self.agent = agent
        # The web client can't go through a SOCKS4 proxy (the browser can): nothing is fetched outside the browser then.
        self.socks4 = bool(self.proxy and self.proxy.lower().startswith("socks4"))
        self.robots: dict[str, Robots | None] = {}
        self._client: Any = None

    async def client(self) -> Any:
        if self._client is None:
            import httpx
            self._client = httpx.AsyncClient(proxy=self.proxy, timeout=30, follow_redirects=True, headers={"User-Agent": self.agent})
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def allowed(self, url: str) -> bool:
        u = urlparse(url)
        if u.scheme not in ("http", "https") or self.socks4:
            return True
        origin = f"{u.scheme}://{u.netloc}"
        if origin not in self.robots:
            parser: Robots | None = None
            try:
                r = await (await self.client()).get(origin + "/robots.txt")
                if r.status_code < 400 and "html" not in r.headers.get("content-type", ""):
                    parser = Robots(r.text, self.agent)
            except Exception:
                parser = None
            self.robots[origin] = parser
        parser = self.robots[origin]
        return True if parser is None else parser.allowed(url)

    def delay(self, url: str) -> float:
        u = urlparse(url)
        parser = self.robots.get(f"{u.scheme}://{u.netloc}")
        return parser.delay if parser else 0.0

    async def download(self, url: str, folder: Path, referer: str) -> str:
        """Saves an image (named by its address, so the same one is kept once) and returns its path in `folder`."""
        if self.socks4:
            raise RuntimeError("images can't be saved through a SOCKS4 proxy")
        ext = os.path.splitext(urlparse(url).path)[1].lower()
        ext = ext if re.fullmatch(r"\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)", ext) else ""
        name = hashlib.sha1(url.encode()).hexdigest()[:20]
        for done in folder.glob(name + ".*"):
            if done.suffix != ".part":                    # one left half-saved by a run that was killed isn't it
                return done.name
        client = await self.client()
        async with client.stream("GET", url, headers={"Referer": referer, "Accept": "image/avif,image/webp,image/*,*/*;q=0.8"}) as r:
            if r.status_code >= 400:
                raise ScrapeError(f"the server said {r.status_code}")
            kind = r.headers.get("content-type", "").split(";")[0].strip()
            ext = ext or {"image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "image/avif": ".avif", "image/svg+xml": ".svg"}.get(kind, ".img")
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / (name + ext)
            part = folder / (name + ".part")          # not named like a finished image until it is one
            size = 0
            try:
                with part.open("wb") as f:
                    async for chunk in r.aiter_bytes():
                        size += len(chunk)
                        if size > 25_000_000:
                            raise ScrapeError("it is over 25 MB")
                        f.write(chunk)
                os.replace(part, path)
            finally:
                part.unlink(missing_ok=True)
        return path.name


# ---------------------------------------------------------------------------
# A run
# ---------------------------------------------------------------------------

def _same_site(a: str, b: str) -> bool:
    ha, hb = urlparse(a).hostname or "", urlparse(b).hostname or ""
    strip = lambda h: h[4:] if h.startswith("www.") else h
    return strip(ha) == strip(hb)


def patterns(text: str) -> list[str]:
    """The address patterns in a box: separated by commas or lines, except that a `re:` pattern takes the rest of
    its line (a regular expression may hold commas, as in [0-9]{1,3})."""
    out: list[str] = []
    for line in str(text or "").splitlines():
        rest = line.strip()
        while rest:
            if rest.startswith("re:"):
                out.append(rest)
                break
            part, _, rest = rest.partition(",")
            if part.strip():
                out.append(part.strip())
            rest = rest.strip()
    return out


def _matches(url: str, pattern: str) -> bool:
    pattern = (pattern or "").strip()
    if not pattern:
        return True
    for part in patterns(pattern):
        if part.startswith("re:"):
            try:
                if re.search(part[3:], url):
                    return True
            except re.error:                    # problems() names a bad pattern before a run
                continue
        elif "*" in part:
            # Only * stands for anything: a ? is part of an address (/list?page=). Anywhere in the address, unless
            # the pattern starts with http; the same on every system (fnmatch ignored case on Windows only).
            rx = ".*".join(re.escape(x) for x in part.split("*"))
            if (re.match(rx, url) if part.startswith("http") else re.search(rx, url)):
                return True
        elif part in url:
            return True
    return False


def _fatal(e: BaseException) -> bool:
    """The run was stopped (by the person, or by a Stop step): never treated as one page failing."""
    return type(e).__name__ == "Stopped"


def _closed(page: Any) -> bool:
    try:
        return bool(page.is_closed())
    except Exception:
        return False


MOVED_GRACE = 5.0     # seconds a page whose address changed is given to change what it shows too


def only_moved(before: str, now: str) -> bool:
    """Two signatures (see Scrape.signature) where only the address differs: the items haven't changed (yet)."""
    url_a, _sep, shows_a = before.partition("\n")
    url_b, _sep, shows_b = now.partition("\n")
    return bool(shows_a) and shows_a == shows_b and url_a != url_b


def _normal(url: str) -> str:
    """An address without its #part, unless that part is the page itself (an app's route: #/product/2, #!/a)."""
    base, _sep, frag = url.partition("#")
    return url if frag.startswith(("/", "!")) else base


class Scrape:
    """One scraper's work in one browser."""

    def __init__(self, run: Any, world: Any, p: dict):
        self.run, self.w, self.s = run, world, spec_of(p)
        self.rows: list[dict] = []
        self.pages = 0
        self.failed: list[str] = []
        self.seen_pages: set[str] = set()
        self.started = time.time()
        self.net: Net | None = None
        self.out_folder = Path(self.s["output"]["folder"]).expanduser()
        self.stem = ""
        self.max_pages = _int(self.s.get("max_pages"), 500) or 500
        self.max_rows = _int(self.s.get("max_rows"), 0)
        self.retries = max(0, _int(self.s.get("retries"), 2))
        self.first_visit = True

    # ---- helpers ----
    def log(self, message: str, level: str = "info") -> None:
        self.run.log(message, level)

    def full(self) -> bool:
        return bool(self.max_rows) and len(self.rows) >= self.max_rows

    async def tools(self) -> tuple[Any, Any, Any]:
        return await self.w.tools()

    def tab_gone(self) -> None:
        """Ends the run when the tab it reads in has closed (the site closed it, or the person did): every address
        left would fail the same way, each after its pace and retries."""
        if _closed(self.w.page):
            raise ScrapeError("The tab the scraper was reading in closed, so the scrape stopped there. Keep that tab open while it runs.")

    async def allowed(self, url: str) -> bool:
        """robots.txt lets this address be read. Fetching it may take up to 30 s: Stop still ends the wait."""
        if self.net is None:
            return True
        return await self.run.until(self.net.allowed(url), limit=False)

    async def pace(self, url: str) -> None:
        if self.first_visit:
            self.first_visit = False
            return
        wait = self.run.seconds(self.s.get("pace") or "2-5", 3.0) * self.w.pace
        # The flow's speed shortens the scraper's own pace, never the wait robots.txt asks for (as on next pages).
        await self.run.sleep(max(wait, self.net.delay(url)) if self.net is not None else wait)

    async def open(self, url: str) -> None:
        """Opens an address and waits for what the setup says to wait for. Retries the way a person would."""
        timeout = max(5.0, self.run.seconds(self.s.get("timeout") or 45, 45.0))
        last = ""
        for attempt in range(self.retries + 1):
            await self.run.gate()
            try:
                response = await self.w.page.goto(url, wait_until="domcontentloaded", timeout=timeout * 1000)
                status = response.status if response is not None else 200
                if status == 429 or status >= 500:
                    raise ScrapeError(f"the site answered {status}")
                if status >= 400:
                    raise ScrapeError(f"the site answered {status}") from None
                try:
                    await self.w.page.wait_for_load_state("load", timeout=min(15.0, timeout) * 1000)
                except Exception:
                    pass
                await self.w.landed(self.run, "none")
                await self.ready()
                return
            except asyncio.CancelledError:
                raise
            except Exception as e:
                if _fatal(e):
                    raise
                self.tab_gone()
                last = first_line(e)
                if re.search(r"answered 4(0[0-9]|1[0-9])", last):
                    break                                   # not found, gone, forbidden: trying again won't help
                if attempt < self.retries:
                    wait = (4 if "429" in last else 1.5) * (2 ** attempt) + random.uniform(0, 1.5)
                    self.log(f"Couldn't open {url} ({last}). Trying again in {wait:.0f} s.", "warn")
                    await self.run.sleep(wait)
        raise ScrapeError(f"Couldn't open {url}: {last}")

    async def ready(self) -> None:
        """Waits for the setup's element, then the extra wait, so late content is there."""
        sel = str(self.s.get("wait_for") or "").strip()
        if sel:
            _page, _hands, d = await self.tools()
            end = time.monotonic() + 20
            while time.monotonic() < end:
                try:
                    if (await d.call("(s) => { try { const x = /^(xpath=|\\/|\\(\\/)/.test(s); return x ? !!document.evaluate(s.replace(/^xpath=/, ''), document, null, 9, null).singleNodeValue : !!document.querySelector(s); } catch (e) { return true; } }", sel)):
                        break
                except Exception:
                    pass
                await self.run.sleep(0.25)
            else:
                self.log(f"{sel} didn't appear within 20 s; reading the page as it is.", "warn")
        extra = self.run.seconds(self.s.get("wait") or "", 0.0)
        if extra:
            await self.run.sleep(extra)

    # ---- reading one page ----
    async def read_here(self, fields: list[dict], items: str) -> list[dict]:
        _page, _hands, d = await self.tools()
        try:
            got = await extract(d, items, fields)
        except RuntimeError as e:
            raise ScrapeError(str(e))
        rows = got.get("rows") or []
        return rows

    async def page_row(self, want: list[str]) -> dict:
        _page, _hands, d = await self.tools()
        row = {"url": self.w.page.url}
        row.update(await capture(d, want))
        return row

    async def save_page_files(self, n: int) -> dict:
        """The page saved as files for later: a picture, its HTML, its text as Markdown or plain text."""
        want = self.s["files"]
        if not want or not self.s["output"]["save"]:
            return {}
        page, _hands, d = await self.tools()
        title = ""
        try:
            title = await page.title()
        except Exception:
            pass
        folder = self.out_folder / f"{self.stem} pages"
        folder.mkdir(parents=True, exist_ok=True)
        base = f"{n:04d} {slug(title or urlparse(page.url).path)}"
        out = {}
        try:
            if "screenshot" in want:
                path = folder / (base + ".png")
                # A long page takes a while to photograph: Stop still ends the wait.
                await self.run.until(asyncio.wait_for(page.screenshot(path=str(path), full_page=True), 60), limit=False)
                out["screenshot_file"] = str(path)
            if "html" in want:
                path = folder / (base + ".html")
                page_html = _whole(await d.call(HTML_JS, None, timeout=30.0) or "")
                # Nor go to the site by itself: a page that refreshes into another would, CSP or not.
                page_html = re.sub(r"(?is)<meta\b[^>]*http-equiv\s*=\s*[\"']?\s*refresh\b[^>]*>", "", page_html)
                # Opened later in a normal browser, the copy must not run the site's scripts or fetch from it.
                path.write_text(f'<meta http-equiv="Content-Security-Policy" content="{OFFLINE_CSP}">\n' + page_html, encoding="utf-8")
                out["html_file"] = str(path)
            if "markdown" in want or "text" in want:
                got = _whole(await capture(d, [k for k in ("markdown", "text") if k in want]))
                if "markdown" in want:
                    path = folder / (base + ".md")
                    path.write_text(f"# {_whole(title)}\n\n<{page.url}>\n\n" + (got.get("markdown") or ""), encoding="utf-8")
                    out["markdown_file"] = str(path)
                if "text" in want:
                    path = folder / (base + ".txt")
                    path.write_text(got.get("text") or "", encoding="utf-8")
                    out["text_file"] = str(path)
        except Exception as e:
            if _fatal(e):
                raise
            self.log(f"Couldn't save the page's files: {first_line(e)}", "warn")
        return out

    def stamp(self, rows: list[dict], url: str) -> list[dict]:
        if not self.s["meta"]:
            return rows
        at = time.strftime("%Y-%m-%dT%H:%M:%S")
        return [{**r, "page_url": url, "scraped_at": at} for r in rows]

    async def this_page(self) -> list[dict]:
        """Everything the setup wants from the page in front, as rows."""
        self.pages += 1
        url = self.w.page.url
        files = await self.save_page_files(self.pages)
        if self.s["collect"] == "page":
            row = await self.page_row(self.s["page"])
            rows = [row]
        else:
            rows = await self.read_here(self.s["fields"], str(self.s.get("items") or ""))
            rows = finish_rows(rows, [f for f in self.s["fields"] if f.get("name")])
        if self.s["output"]["save"] and self.s["collect"] == "page" and "tables" in self.s["page"] and rows[0].get("tables"):
            folder = self.out_folder / f"{self.stem} tables"
            for i, table in enumerate(rows[0]["tables"], 1):
                folder.mkdir(parents=True, exist_ok=True)
                with (folder / f"{self.pages:04d}-{i}.csv").open("w", newline="", encoding="utf-8-sig") as f:
                    # A cell a spreadsheet would run as a formula is written as text, as in the scraper's own file.
                    csv.writer(f).writerows([[inert(_whole(c)) for c in row] for row in table])
        rows = [{**r, **files} for r in rows]
        return self.stamp(rows, url)

    # ---- next pages on one listing ----
    async def signature(self) -> str:
        """What the page shows now, to tell when Next or Load more changed it: its address, then on a line of its own
        the first items and how many there are. A whole page read also counts its height and the length of its text:
        what loads below doesn't change its first lines."""
        _page, _hands, d = await self.tools()
        url = self.w.page.url
        whole = self.s["collect"] == "page"
        try:
            got = await extract(d, "" if whole else str(self.s.get("items") or ""), [{"name": "t", "sel": "", "take": "text"}], limit=3)
            shows = json.dumps(got.get("rows"))[:2000] + f"|{got.get('items')}"
            if whole:
                shows += f"|{await d.call(SIZE_JS, None, timeout=10.0)}"
            return url + "\n" + shows
        except Exception:
            return url

    async def can_press(self, sel: str) -> bool:
        import dom as domlib
        loc, info = await domlib.resolve(self.w.page, sel)
        if loc is None or info.get("hidden"):
            return False
        try:
            state = await domlib.RAW["evaluate"](loc, "(e) => e.disabled || e.getAttribute('aria-disabled') === 'true' || /(^|\\s|-)disabled(\\s|$)/i.test(e.className) || !!e.closest('.disabled, [aria-disabled=true]')")
        except Exception:
            state = False
        return not state

    async def changed(self, before: str, seconds: float = 15.0) -> bool:
        """The page shows something else than `before` (a signature) within `seconds`."""
        end = time.monotonic() + seconds
        moved = 0.0                                       # when only the address had changed
        while time.monotonic() < end:
            await self.run.sleep(0.4)
            try:
                await self.w.page.wait_for_load_state("domcontentloaded", timeout=5000)
            except Exception:
                pass
            now = await self.signature()
            if now == before:
                continue
            if only_moved(before, now):
                # A site that sets ?page=2 first and swaps the items a moment later: read now, page 1's items would
                # be taken for page 2's. The items get a few seconds more to change.
                moved = moved or time.monotonic()
                if time.monotonic() - moved < MOVED_GRACE:
                    end = max(end, moved + MOVED_GRACE + 0.5)
                    continue
            await self.w.landed(self.run, "none")
            await self.ready()
            return True
        return False

    async def listing(self, url: str, depth: int, queue: deque) -> None:
        """The page just opened and, if the setup says so, its next pages."""
        nxt = self.s["next"]
        how = nxt.get("how") or "none"
        rounds = max(1, _int(nxt.get("max"), 20) or 20)
        sel = str(nxt.get("sel") or "").strip()
        merged: set[str] = set()
        read = 0          # items already read from this growing page
        grows = how in ("scroll", "more")
        whole = self.s["collect"] == "page"
        page_at: int | None = None                        # where a whole page read as it grows has its one row

        for n in range(rounds):
            await self.run.gate()
            rows = await self.this_page()
            if grows:
                self.pages -= 1 if n else 0                  # one page, read again as it grows
            if grows and whole:
                # A whole page is one row however often it is read: the later read, with what loaded since,
                # replaces the earlier one.
                if page_at is not None and page_at < len(self.rows):
                    self.rows[page_at] = rows[0]
                    rows = []
                else:
                    page_at = len(self.rows)
            elif grows:
                # The page grows below what was read: the new rows are the ones past those, even when two hold the
                # same values (30 products at $19.99). A page that drops items it had (a virtual list) is told
                # apart by what the rows hold instead.
                key = lambda r: json.dumps({a: b for a, b in r.items() if a not in META_COLUMNS}, sort_keys=True, default=str)
                grown = len(rows) >= read and all(key(r) in merged for r in rows[:read])    # the rows read before are still first
                fresh = rows[read:] if grown else [r for r in rows if key(r) not in merged]
                read = len(rows)
                merged.update(key(r) for r in fresh)
                rows = fresh
            self.add(rows)
            if how == "click":
                await self.queue_links(queue, depth, url)  # each page's own links, before Next leaves it
            where = f"Page {self.pages}" if how in ("none", "click") else f"Page {self.pages}, round {n + 1}"
            got = "read again with what loaded since" if grows and whole and n else f"{len(rows)} new row{'s' if len(rows) != 1 else ''}"
            self.log(f"{where} ({urlparse(self.w.page.url).netloc}): {got}, {len(self.rows)} in all.")
            if self.full() or self.pages >= self.max_pages or how == "none" or n == rounds - 1:
                break
            if how == "scroll":
                if not await self.scroll_more():
                    break
                continue
            before = await self.signature()
            if not sel or not await self.can_press(sel):
                if n == 0 and sel:
                    self.log(f"No {sel} to go on with on this page.", "info")
                break
            pause = self.run.seconds(self.s.get("pace") or "2-5", 3.0) * self.w.pace * (0.5 if how == "more" else 1)
            if self.net is not None and self.s.get("robots", True) is not False:
                pause = max(pause, self.net.delay(self.w.page.url))
            await self.run.sleep(pause)
            try:
                # Bounded: a button covered by a sticky bar, or gone since it was seen, would otherwise be waited
                # for until Stop (a scrape has no step time limit), and the rows read would never be saved.
                await asyncio.wait_for(self.w.press_at(self.run, sel), 45)
            except asyncio.TimeoutError:
                self.log(f"Couldn't press {sel}: it stayed covered or out of reach for 45 s, so the next pages stop here.", "warn")
                break
            except Exception as e:
                if self.run.stop_requested:
                    raise
                self.log(f"Couldn't press {sel}: {first_line(e)}", "warn")
                break
            if not await self.changed(before):
                self.log("Pressing it changed nothing, so that was the last page." if how == "click" else "Nothing more loaded.")
                break
            here = _normal(self.w.page.url)
            self.seen_pages.add(here)                     # a crawl doesn't open this page again later
            if self.s.get("robots", True) is not False and not await self.allowed(here):
                self.log(f"robots.txt asks robots not to read {here}, so the next pages stop here.", "info")
                break

    async def scroll_area(self, d: Any) -> dict | None:
        """The box the items scroll in when it isn't the window (see AREA_JS), or None."""
        try:
            return await d.call(AREA_JS, "" if self.s["collect"] == "page" else str(self.s.get("items") or ""), timeout=10.0)
        except Exception:
            return None

    async def wheel_down(self, hands: Any, height: float) -> None:
        """A few turns of the wheel, each most of `height` (the window's, or the box's the list scrolls in)."""
        for _ in range(self.w.rng.randint(2, 4)):
            await hands.wheel(height * self.w.rng.uniform(0.6, 0.9))
            await self.run.sleep(self.w.rng.uniform(0.25, 0.7))

    async def grew(self, d: Any, before: dict, area: dict | None) -> bool:
        """After wheeling: the page (or the box its items scroll in) moved down or grew. Waits a moment for
        content that loads as you scroll."""
        def more(now: dict, inner: dict | None) -> bool:
            return now["height"] > before["height"] + 2 or bool(area and inner and inner["height"] > area["height"] + 2)
        end = time.monotonic() + self.w.rng.uniform(2.0, 3.5)
        while True:
            now, inner = await d.view(), (await self.scroll_area(d) if area else None)
            if more(now, inner) or time.monotonic() >= end:
                break
            await self.run.sleep(0.3)
        return more(now, inner) or now["y"] > before["y"] + 2 or bool(area and inner and inner["top"] > area["top"] + 2)

    async def scroll_more(self) -> bool:
        """Wheels on down like a person; True if the page grew or moved (more to read). A list in a box that
        scrolls by itself (the window doesn't, or not the list) is wheeled with the pointer over that box, as a
        person puts it there first: the window's wheel would move nothing."""
        import actions
        page, hands, d = await self.tools()
        view = await self.w.pointer(hands, d)
        await actions.over_page(self.w, hands, view)
        before, area = await d.view(), await self.scroll_area(d)
        height = view["h"]
        if area is not None:
            x0, y0, x1, y1 = area["box"]
            x, y = hands.pos or (-1.0, -1.0)
            if not (x0 + 4 < x < x1 - 4 and y0 + 4 < y < y1 - 4):
                rng = self.w.rng
                await hands.move_to(x0 + (x1 - x0) * rng.uniform(0.3, 0.7), y0 + (y1 - y0) * rng.uniform(0.3, 0.7), 300)
            height = y1 - y0
        await self.wheel_down(hands, height)
        return await self.grew(d, before, area)

    # ---- a site's other pages ----
    async def queue_links(self, queue: deque, depth: int, origin: str) -> None:
        c = self.s["crawl"]
        if not c.get("on") or depth >= (_int(c.get("depth"), 2) or 2):        # a cleared box is the default, 2
            return
        _page, _hands, d = await self.tools()
        try:
            links = await d.call(LINKS_JS, None, timeout=15.0) or []
        except Exception:
            return
        landed = self.w.page.url
        skip = re.compile(r"\.(pdf|zip|rar|7z|gz|dmg|exe|mp4|mp3|mov|avi|png|jpe?g|gif|webp|svg|css|js|xml|ico|woff2?)(\?|$)", re.I)
        for link in links:
            link = _normal(link)
            if link in self.seen_pages or skip.search(link):
                continue
            # The site is the one asked for or the one landed on: a.test that sent the browser to www.a-shop.test.
            if c.get("same_site", True) is not False and not (_same_site(link, origin) or _same_site(link, landed)):
                continue
            if not _matches(link, str(c.get("match") or "")) or (c.get("skip") and _matches(link, str(c["skip"]))):
                continue
            self.seen_pages.add(link)
            queue.append((link, depth + 1))

    def add(self, rows: list[dict]) -> None:
        room = (self.max_rows - len(self.rows)) if self.max_rows else MAX_ROWS - len(self.rows)
        self.rows.extend(rows[:max(0, room)])

    # ---- each item's own page ----
    async def details(self) -> None:
        f = self.s["follow"]
        field = f.get("field")
        if not field or not self.rows:
            return
        fields = [x for x in f.get("fields") or [] if x.get("name")]
        want = [c for c in f.get("page") or [] if c in CAPTURES]
        limit = _int(f.get("max"), 0) or len(self.rows)
        done: dict[str, dict] = {}
        todo = [r for r in self.rows if isinstance(r.get(field), str) and r[field].startswith("http")][:limit]
        self.log(f"Opening {len(todo)} item page{'s' if len(todo) != 1 else ''} for more details.")
        for i, row in enumerate(todo, 1):
            await self.run.gate()
            link = _normal(row[field])
            if link not in done:
                if self.s["robots"] and not await self.allowed(link):
                    self.log(f"Skipped {link}: the site's robots.txt asks scrapers not to open it.", "warn")
                    done[link] = {}
                    continue
                await self.pace(link)
                try:
                    await self.open(link)
                    got = (await self.read_here(fields, ""))[:1] if fields else [{}]
                    extra = finish_rows(got, fields)[:1] or [{k.get("name"): "" for k in fields}]
                    info = extra[0]
                    if want:
                        # What the item page says of itself; a name the list already uses gets page_ in front.
                        taken = {str(f.get("name")) for f in self.s["fields"]}
                        got = await capture((await self.tools())[2], want)
                        info.update({(f"page_{k}" if k in taken else k): v for k, v in got.items()})
                    done[link] = info
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    if _fatal(e):
                        raise
                    self.tab_gone()
                    if self.s["on_error"] == "stop":
                        raise
                    self.failed.append(link)
                    self.log(f"Item page {i}: {first_line(e)}", "warn")
                    done[link] = {}
            row.update(done[link])
            if i % 10 == 0 or i == len(todo):
                self.log(f"Item pages: {i} of {len(todo)} done.")

    async def images(self) -> None:
        if not self.s["output"].get("images") or not self.s["output"]["save"] or self.net is None or self.net.socks4:
            return
        names = [f["name"] for f in self.s["fields"] + (self.s["follow"].get("fields") or []) if f.get("take") == "image" and f.get("name")]
        if self.s["collect"] == "page" and "images" in self.s["page"]:
            names.append("images")
        if not names:
            return
        folder = self.out_folder / f"{self.stem} images"
        count, failed = 0, 0
        for row in self.rows:
            for name in names:
                value = row.get(name)
                urls = [v["url"] if isinstance(v, dict) else v for v in (value if isinstance(value, list) else [value])]
                saved = []
                for u in urls:
                    if not isinstance(u, str) or not u.startswith("http"):
                        continue
                    await self.run.gate()
                    try:
                        # Up to 30 s for a slow server: Stop still ends the wait (and the half-saved file goes).
                        file_name = await self.run.until(self.net.download(u, folder, row.get("page_url") or u), limit=False)
                        saved.append(str(folder / file_name))
                        count += 1
                    except asyncio.CancelledError:
                        raise
                    except Exception as e:
                        if _fatal(e):
                            raise
                        failed += 1
                        if failed <= 5:
                            from runner import redact
                            self.log(redact(f"Couldn't save the image {u}: {first_line(e)}"), "warn")
                if saved:
                    row[name + "_file"] = saved if isinstance(value, list) else saved[0]
        self.log(f"Saved {count} image{'s' if count != 1 else ''} in {folder.name}{f' ({failed} failed)' if failed else ''}.")

    # ---- the whole job ----
    async def go(self, *, name: str, profile: str, index: int = 0, of: int = 1) -> dict:
        s = self.s
        found = problems(s)
        if found:
            raise ScrapeError(found[0])
        page = self.w.page
        here = s["source"] == "here"
        start = page.url
        if here:
            if not start.startswith(("http://", "https://")):
                raise ScrapeError("The tab in front has no web page open to scrape. Open one first (Go to), or scrape addresses instead.")
            urls = [_normal(start)]
        else:
            urls = expand_urls(str(s.get("urls") or ""))
            if str(s.get("urls_file") or "").strip():
                urls += urls_from_file(str(s["urls_file"]))
            urls = list(dict.fromkeys(_normal(u) for u in urls))
        if s.get("split") and of > 1 and not here:
            urls = share(urls, index, of)
            self.log(f"This profile scrapes {len(urls)} of the addresses (part {index + 1} of {of}).")
        if not urls:
            raise ScrapeError("There are no addresses for this profile to scrape.")
        saving = s["output"]["save"]
        if saving:
            stem_name = s["output"]["name"]
            if of > 1 and "{profile}" not in stem_name:
                stem_name += " {profile}"
            self.stem = file_stem(stem_name, scraper=name, profile=profile, run=str((self.run.scope.fixed.get("run") or {}).get("id") or ""))
            if s["output"]["exists"] == "new":
                self.stem = free_stem(self.out_folder, self.stem, s["output"]["formats"])
        try:
            agent = await page.evaluate("navigator.userAgent") if self.w.engine == "aliasmode-firefox" else (await (await self.tools())[2].call("() => navigator.userAgent")) or ""
        except Exception:
            agent = ""
        self.net = Net(self.w.profile, agent or "Mozilla/5.0")
        if self.net.socks4:
            self.log("This profile's proxy is SOCKS4, which robots.txt and image downloads can't go through: robots.txt "
                     "isn't checked and no images are saved. A SOCKS5 or HTTP proxy does both.", "warn")
        queue: deque = deque((u, 0) for u in urls)
        self.seen_pages.update(u for u, _ in queue)
        what = "the page open now" if here else f"{len(urls)} address{'es' if len(urls) != 1 else ''}"
        self.log(f"Scraping {what}" + (" and the links it leads to" if here and s["crawl"].get("on") else " and the links they lead to" if s["crawl"].get("on") else "") + ".")
        try:
            while queue and self.pages < self.max_pages and not self.full():
                url, depth = queue.popleft()
                await self.run.gate()
                if here and depth == 0:
                    first = True                  # already open, as the flow left it: read it as it is
                elif s["robots"] and not await self.allowed(url):
                    self.log(f"Skipped {url}: the site's robots.txt asks scrapers not to open it.", "warn")
                    continue
                else:
                    first = False
                try:
                    if first:
                        self.first_visit = False      # the next page opened is paced
                        await self.ready()
                    else:
                        await self.pace(url)
                        await self.open(url)
                    await self.listing(url, depth, queue)
                    if (self.s["next"].get("how") or "none") != "click":    # with Next, each page queued its own
                        await self.queue_links(queue, depth, url)
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    if _fatal(e):
                        raise
                    self.tab_gone()
                    if s["on_error"] == "stop":
                        raise ScrapeError(first_line(e))
                    self.failed.append(url)
                    self.log(f"Skipped {url}: {first_line(e)}", "warn")
            if queue and self.pages >= self.max_pages:
                self.log(f"Stopped at the limit of {self.max_pages} pages; {len(queue)} more were waiting.", "warn")
            await self.details()
            if s.get("dedupe"):
                before = len(self.rows)
                self.rows = unique(self.rows, str(s["dedupe"]))
                if before != len(self.rows):
                    self.log(f"Left out {before - len(self.rows)} repeated row{'s' if before - len(self.rows) != 1 else ''}.")
            await self.images()
        finally:
            await self.net.close()
        if here and _normal(page.url) != urls[0] and not page.is_closed():
            # The flow goes on from the page it was on, not from the last item page or link opened.
            try:
                await self.run.until(page.goto(start, wait_until="domcontentloaded", timeout=45_000), limit=False)
                self.log("Went back to the page the scrape started on.")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                if _fatal(e):
                    raise
                self.log(f"Couldn't go back to {start}: {first_line(e)}", "warn")
        took = time.time() - self.started
        pages = f"{self.pages} page{'s' if self.pages != 1 else ''}"
        failed = f" {len(self.failed)} page{'s' if len(self.failed) != 1 else ''} failed." if self.failed else ""
        if not saving:
            self.log(f"Collected {len(self.rows)} row{'s' if len(self.rows) != 1 else ''} from {pages}.{failed}")
            return {"rows": len(self.rows), "pages": self.pages, "failed": len(self.failed), "files": [], "folder": "", "seconds": round(took, 1)}
        files, total, added, unsaved = save_outputs(self.rows, s["output"], stem=self.stem, dedupe=str(s.get("dedupe") or ""), title=name)
        for problem in unsaved:
            self.log(f"Couldn't save {problem}", "warn")
        summary = {"rows": len(self.rows), "new": added, "total": total, "pages": self.pages, "failed": len(self.failed),
                   "files": files, "folder": str(self.out_folder), "seconds": round(took, 1)}
        more = f", {added} new ({total} in the file)" if s["output"]["exists"] == "add" else ""
        self.log(f"Saved {len(self.rows)} row{'s' if len(self.rows) != 1 else ''} from {pages}{more}: "
                 + ", ".join(Path(f).name for f in files) + "." + failed)
        return summary


async def run_step(run: Any, world: Any, p: dict) -> None:
    """The `scrape` action: rows from pages (every scraper setting), or one value pulled out into a variable."""
    from flow import FlowError

    if (p or {}).get("mode") == "value":
        import extract as pull
        await pull.run_step(run, world, p)
        return
    fixed = run.scope.fixed
    profile = (fixed.get("profile") or {}).get("name") or world.profile.get("name") or "profile"
    share_ = fixed.get("run") or {}
    job = Scrape(run, world, p)
    try:
        summary = await job.go(name=str(run.flow.get("name") or "Scraper"), profile=str(profile),
                               index=int(share_.get("index") or 0), of=int(share_.get("of") or 1))
    except ScrapeError as e:
        if job.rows and job.stem:
            try:   # keep what was collected before the failure
                files, _t, _a, _u = save_outputs(job.rows, job.s["output"], stem=job.stem + " (partial)", dedupe=str(job.s.get("dedupe") or ""), title=str(run.flow.get("name") or ""))
                run.log(f"Kept the {len(job.rows)} rows collected before that in {', '.join(Path(f).name for f in files)}.", "warn")
            except Exception:
                pass
        raise FlowError("value", str(e))
    except BaseException:
        if job.rows and job.stem:
            try:
                files, _t, _a, _u = save_outputs(job.rows, job.s["output"], stem=job.stem + " (partial)", dedupe=str(job.s.get("dedupe") or ""), title=str(run.flow.get("name") or ""))
                run.log(f"Kept the {len(job.rows)} rows collected so far in {', '.join(Path(f).name for f in files)}.", "warn")
            except Exception:
                pass
        raise
    run.set_var(str(p.get("rows_into") or "scraped"), job.rows)
    run.set_var("scrape", summary)


# ---------------------------------------------------------------------------
# While setting up: pick, detect, preview (in the tab the person has in front)
# ---------------------------------------------------------------------------

async def _front_dom(ctx: Any, engine: str) -> tuple[Any, Any]:
    import dom as domlib
    import record

    pages = [p for p in ctx.pages if not p.is_closed()]
    if not pages:
        raise ScrapeError("The browser has no tab open.")
    # The tab the person has in front, on every engine: Firefox too says which page is showing, and with two tabs the
    # newest wasn't always it (the person back on the first got the other one read).
    page = await record._front(ctx, pages)
    d = domlib.Dom(ctx, page, engine)
    await d.start()
    return page, d


async def _done(d: Any) -> None:
    """Lets go of the page's CDP session (with it goes the script it put in every new document)."""
    if getattr(d, "cdp", None) is not None:
        try:
            await d.cdp.detach()
        except Exception:
            pass                                          # the tab closed meanwhile
        d.cdp = None


SLOW = "The page took more than 30 seconds to answer, so nothing was read from it. Try again once it has loaded."


async def preview(ctx: Any, engine: str, p: dict) -> dict:
    """What the scraper would collect from the page in front, without going anywhere: the first rows,
    how many items match, and how many of them each field found something in."""
    page, d = await _front_dom(ctx, engine)
    try:
        return await _preview(page, d, p)
    except asyncio.TimeoutError:
        raise ScrapeError(SLOW) from None             # a timeout has no text: the app would show an empty error
    finally:
        await _done(d)


async def _preview(page: Any, d: Any, p: dict) -> dict:
    s = spec_of(p)
    about = {"url": page.url, "title": await page.title()}
    if s["collect"] == "page":
        row = {"url": page.url, **await capture(d, s["page"])}
        for k in ("text", "markdown"):
            if isinstance(row.get(k), str) and len(row[k]) > 4000:
                row[k] = row[k][:4000] + "…"
        return {**about, "rows": [row], "items": 1, "found": {}}
    fields = [f for f in s["fields"] if f.get("name")]
    try:
        got = await extract(d, str(s.get("items") or ""), fields)
    except RuntimeError as e:
        return {**about, "rows": [], "items": 0, "found": {}, "error": str(e)}
    raw = got.get("rows") or []
    found = {f["name"]: sum(1 for r in raw if r.get(f["name"]) not in ("", None, [], False, 0)) for f in fields}
    rows = finish_rows(raw, fields)
    return {**about, "rows": rows[:50], "items": int(got.get("items") or 0), "kept": len(rows), "found": found}


async def detect(ctx: Any, engine: str) -> dict:
    """Repeating items on the page in front (product cards, results, table rows) with the fields inside them,
    best first."""
    page, d = await _front_dom(ctx, engine)
    try:
        got = await d.call(DETECT_JS, None, timeout=30.0) or []
        return {"url": page.url, "title": await page.title(), "found": got}
    except asyncio.TimeoutError:
        raise ScrapeError(SLOW) from None
    finally:
        await _done(d)


async def pick(ctx: Any, mode: str, within: str, taken: list[str], timeout: float = 120.0) -> dict | None:
    """The person clicks an element in any tab; returns a selector for it: every item like it (`items`), the
    element inside an item (`field`), or that one element (`one`)."""
    import record

    return await record.pick_any(ctx, timeout, function=PICK_JS, arg={"mode": mode, "within": within, "taken": taken})
