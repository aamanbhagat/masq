"""Scrapers: the pure parts (addresses, cleaning, every file format) without a browser, then whole scrapes in
a hidden AliasMode Chromium against the local test site (skipped when that engine isn't installed)."""
import asyncio
import csv
import json
import os
import shutil
import sqlite3
import tempfile
import zipfile
from pathlib import Path

import pytest

import flow
import scrape


# ---------------------------------------------------------------------------
# Pure
# ---------------------------------------------------------------------------

def test_addresses_expand_ranges_and_skip_notes():
    got = scrape.expand_urls("# the shop\nexample.com/p/{1-3}\n\nhttps://a.test/?page={08-10}&s={0-20:10}\n")
    assert got[:3] == ["https://example.com/p/1", "https://example.com/p/2", "https://example.com/p/3"]
    assert "https://a.test/?page=08&s=0" in got and "https://a.test/?page=10&s=20" in got and len(got) == 3 + 9
    with pytest.raises(scrape.ScrapeError):
        scrape.expand_urls("javascript:alert(1)")


def test_addresses_from_a_csv_and_shared_between_profiles(tmp_path):
    f = tmp_path / "list.csv"
    f.write_text("name,url\nA,https://a.test/1\nB,https://a.test/2\nC,not a link\nD,https://a.test/3\n")
    urls = scrape.urls_from_file(str(f))
    assert urls == ["https://a.test/1", "https://a.test/2", "https://a.test/3"]
    assert scrape.share(urls, 0, 2) == ["https://a.test/1", "https://a.test/3"] and scrape.share(urls, 1, 2) == ["https://a.test/2"]


@pytest.mark.parametrize("text,want", [("$1,299.99", 1299.99), ("1.299,99 €", 1299.99), ("€14,99", 14.99), ("12 345 items", 12345), ("Price: 7", 7),
                                       ("-3.5%", -3.5), ("1,000", 1000), ("2.000.000", 2000000), ("no number", None), ("₹ 1,23,456", 123456)])
def test_numbers_of_any_country(text, want):
    assert scrape.parse_number(text) == want


def test_cleaning_and_required_fields():
    fields = [{"name": "price", "number": True}, {"name": "sku", "regex": r"SKU-(\d+)"}, {"name": "title", "required": True},
              {"name": "tag", "default": "none"}, {"name": "brand", "replace": "Inc. => \nCo => Company"}]
    rows = scrape.finish_rows([{"price": "$5.50", "sku": "ref SKU-42", "title": "Lamp", "tag": "", "brand": "Acme Co"},
                               {"price": "", "sku": "", "title": "", "tag": "x", "brand": ""}], fields)
    assert rows == [{"price": 5.5, "sku": "42", "title": "Lamp", "tag": "none", "brand": "Acme Company"}]


def test_problems_say_what_is_missing():
    assert scrape.problems({}) == ["Add at least one address to scrape.", "Add at least one field to collect, or choose to collect the whole page."]
    p = {"urls": "a.test", "fields": [{"name": "a"}, {"name": "a"}, {"name": "", "sel": "b"}, {"name": "r", "regex": "("}],
         "next": {"how": "click"}, "follow": {"field": "link"}, "output": {"formats": ["html"], "exists": "add"}}
    found = " ".join(scrape.problems(p))
    for bit in ("Two columns are called “a”", "has no name", "pattern isn't valid", "no field called “link”", "pick the button", "To add to an earlier file"):
        assert bit in found, bit
    assert scrape.problems({"urls": "a.test", "collect": "page"}) == []
    # the flow check reports them on the step
    out = flow.check({"id": "f", "steps": [{"id": "s1", "type": "scrape", "p": {"urls": ""}}]})
    assert out and out[0]["step"] == "s1" and "address" in out[0]["message"]


ROWS = [{"title": "Lamp", "price": 30, "tags": ["new", "sale"], "spec": {"w": 2}, "page_url": "https://a.test/", "scraped_at": "2026-11-30T10:00:00"},
        {"title": "Désk | wide", "price": 120.5, "tags": [], "note": "line one\nline two", "page_url": "https://a.test/", "scraped_at": "2026-11-30T10:00:00"}]


@pytest.mark.parametrize("fmt", list(scrape.FORMATS))
def test_every_format_writes_and_the_readable_ones_read_back(tmp_path, fmt):
    path = tmp_path / ("out" + scrape.FORMATS[fmt])
    scrape.write_rows(path, fmt, ROWS, "Test")
    assert path.exists() and path.stat().st_size > 0
    assert not list(tmp_path.glob(".*.part"))
    if fmt in scrape.READABLE:
        back = scrape.read_rows(path, fmt)
        assert [r["title"] for r in back] == ["Lamp", "Désk | wide"]
        assert str(back[1]["price"]) in ("120.5",)
        assert list(back[0])[-2:] == ["page_url", "scraped_at"]          # the page and time come last
    if fmt == "xlsx":
        with zipfile.ZipFile(path) as z:
            assert z.testzip() is None and "xl/worksheets/sheet1.xml" in z.namelist()
    if fmt == "csv":
        assert path.read_bytes().startswith(b"\xef\xbb\xbf")
        rows = list(csv.reader(path.open(encoding="utf-8-sig")))
        assert rows[1][2] == "new\nsale" and json.loads(rows[1][3]) == {"w": 2}
    if fmt == "sqlite":
        assert sqlite3.connect(path).execute("select count(*) from rows").fetchone()[0] == 2
    if fmt == "html":
        assert "<table>" in path.read_text(encoding="utf-8") and "D&eacute;sk" not in path.read_text(encoding="utf-8") and "Désk | wide" in path.read_text(encoding="utf-8")
    if fmt == "md":
        assert "Désk \\| wide" in path.read_text(encoding="utf-8")


@pytest.mark.parametrize("fmt", sorted(scrape.READABLE))
def test_odd_names_and_half_characters_write_and_read_back(tmp_path, fmt):
    # A folder name a URI would misread, a column named like a formula, one Python calls a word and XML doesn't,
    # and half a character from a page's text.
    folder = "shop #1 %50" if os.name == "nt" else "shop #1 ?50%"   # Windows allows no "?" in a file name
    path = tmp_path / folder / ("out" + scrape.FORMATS[fmt])
    scrape.write_rows(path, fmt, [{"m²": "1", "=total": "=1+1", "note": "x\ud800y"}])
    assert scrape.read_rows(path, fmt) == [{"m²": "1", "=total": "=1+1", "note": "x\ufffdy"}]


def test_file_names_new_add_and_replace(tmp_path):
    o = {"formats": ["csv", "json"], "folder": str(tmp_path), "exists": "new"}
    stem = scrape.file_stem("{scraper} {date}/{profile}", scraper="Shop: list", profile="P1", now=0)
    assert "/" not in stem and ":" not in stem and stem.startswith("Shop- list 19")
    files, total, added, _unsaved = scrape.save_outputs(ROWS, o, stem="run", dedupe="", title="t")
    assert [Path(f).name for f in files] == ["run.csv", "run.json"] and total == added == 2
    files, _t, _a, _u = scrape.save_outputs(ROWS, o, stem="run", dedupe="", title="t")
    assert [Path(f).name for f in files] == ["run (2).csv", "run (2).json"]          # a new file never overwrites
    o["exists"] = "add"
    more = [{"title": "Lamp", "price": 31}, {"title": "Rug", "price": 9}]
    files, total, added, _unsaved = scrape.save_outputs(more, o, stem="run", dedupe="title", title="t")
    assert (total, added) == (3, 1)
    assert [r["title"] for r in json.loads((tmp_path / "run.json").read_text(encoding="utf-8"))] == ["Lamp", "Désk | wide", "Rug"]
    o["exists"] = "replace"
    scrape.save_outputs(more, o, stem="run", dedupe="", title="t")
    assert len(json.loads((tmp_path / "run.json").read_text(encoding="utf-8"))) == 2


def test_unique_ignores_page_and_time_for_whole_rows():
    a = {"t": 1, "page_url": "x", "scraped_at": "1"}
    b = {"t": 1, "page_url": "y", "scraped_at": "2"}
    assert scrape.unique([a, b], "row") == [a]
    assert len(scrape.unique([a, {"t": 2}], "t")) == 2


def test_link_rules():
    assert scrape._matches("https://a.test/blog/x", "/blog/") and not scrape._matches("https://a.test/shop", "/blog/")
    assert scrape._matches("https://a.test/p/12", "re:/p/\\d+$") and scrape._matches("https://a.test/a/b.html", "*.html")
    assert scrape._same_site("https://www.a.test/x", "https://a.test/y") and not scrape._same_site("https://b.test", "https://a.test")


# ---------------------------------------------------------------------------
# In a browser
# ---------------------------------------------------------------------------

from test_actions import ENGINES, ENGINE, Browser, pytestmark as needs_browser  # noqa: E402


@pytest.fixture(scope="module")
def b():
    if needs_browser.args[0]:
        pytest.skip(needs_browser.kwargs.get("reason", ""))
    browser = Browser()
    yield browser
    browser.close()


@pytest.fixture()
def out():
    d = Path(tempfile.mkdtemp(prefix="masq-scrape-"))
    yield d
    shutil.rmtree(d, ignore_errors=True)


def scraper(b, out, **p):
    p.setdefault("pace", "0.1")
    p.setdefault("output", {})
    p["output"] = {"folder": str(out), "formats": ["json"], **p["output"]}
    result, values, events = b.run([{"id": "sc", "type": "scrape", "p": p}], flow={"name": "Test scraper"})
    logs = [e["message"] for e in events if e.get("t") == "log"]
    assert result["status"] == "ok", (result, logs)
    return values["scrape"], values["scraped"], logs


def test_fields_over_next_pages_then_item_pages(b, out):
    summary, rows, logs = scraper(b, out, urls=f"{b.base}/catalog", items="#grid > li.card", next={"how": "click", "sel": "#next", "max": 10}, fields=[
        {"name": "title", "sel": "h3"}, {"name": "link", "sel": "a.title", "take": "link"}, {"name": "price", "sel": ".price", "number": True},
        {"name": "image", "sel": "img", "take": "image"}, {"name": "tag", "sel": ".tag", "default": "-"}],
        follow={"field": "link", "fields": [{"name": "stock", "sel": "#stock", "number": True}, {"name": "sku", "sel": "script[type='application/ld+json']", "take": "html", "regex": "SKU-(\\d+)"}]},
        output={"formats": ["json", "csv", "xlsx"], "images": True})
    assert [r["title"] for r in rows] == scrape_names(9), logs
    assert rows[0]["price"] == 1010.5 and rows[1]["price"] == 14.99 and rows[2]["tag"] == "sale" and rows[0]["tag"] == "-"
    assert rows[0]["link"] == f"{b.base}/item/1" and rows[4]["stock"] == 20 and rows[4]["sku"] == "5"
    assert all(Path(r["image_file"]).exists() for r in rows) and len(list(Path(summary["folder"]).glob("* images/*.png"))) == 9
    assert summary["pages"] == 3 and summary["rows"] == 9 and len(summary["files"]) == 3
    assert [r["title"] for r in json.loads(Path(summary["files"][0]).read_text(encoding="utf-8"))] == scrape_names(9)
    assert "/private/admin" not in b.server.hits


def scrape_names(n):
    import testsite
    return testsite._NAMES[:n]


def test_whole_pages_across_a_site_obeying_robots(b, out):
    summary, rows, logs = scraper(b, out, urls=f"{b.base}/catalog", collect="page", page=["meta", "markdown", "links", "jsonld", "contacts", "tables"],
                                  crawl={"on": True, "depth": 2, "match": "/item/, /private"}, files=["screenshot", "html"], max_pages=6)
    urls = [r["url"] for r in rows]
    assert urls[0] == f"{b.base}/catalog" and all("/item/" in u for u in urls[1:]) and len(urls) == 4, logs
    item = rows[1]
    assert item["title"].endswith("Test Shop") and item["description"].startswith("A fine") and item["jsonld"][0]["sku"] == "SKU-1"
    assert "shop1@example.com" in item["emails"] and item["markdown"].startswith("# Lamp")
    assert Path(item["screenshot_file"]).stat().st_size > 1000 and "<h1>Lamp</h1>" in Path(item["html_file"]).read_text(encoding="utf-8")
    assert any("robots.txt" in line for line in logs) and "/private/admin" not in b.server.hits
    assert len(list(Path(summary["folder"]).glob("* tables/*.csv"))) == 3


def test_load_more_rounds_keep_only_new_rows(b, out):
    summary, rows, logs = scraper(b, out, urls=f"{b.base}/endless", items=".post", fields=[{"name": "t", "sel": ".t"}], next={"how": "more", "sel": "#more", "max": 6})
    assert [r["t"] for r in rows] == [f"Post {i}" for i in range(1, 31)], logs


def test_pick_detect_and_preview_on_the_page_in_front(b):
    async def go():
        page = b.ctx.pages[-1]
        await page.goto(f"{b.base}/catalog")
        found = await scrape.detect(b.ctx, ENGINE)
        best = found["found"][0]
        prev = await scrape.preview(b.ctx, ENGINE, {"items": best["items"], "fields": best["fields"]})
        return best, prev
    best, prev = b.loop.run_until_complete(go())
    assert best["count"] == 3 and {f["take"] for f in best["fields"]} >= {"text", "image", "link"}
    assert prev["items"] == 3 and len(prev["rows"]) == 3
    names = {f["name"] for f in best["fields"]}
    assert "title" in names and "price" in names, best


# ---- fixes from the 2026-12-01 review -------------------------------------------------------

@pytest.mark.parametrize("text,want", [("-$12.50", -12.5), ("−12.5", -12.5), ("(1,234.00)", -1234.0), (".99", 0.99),
                                       ("4.5 4,231 reviews", 4.5), ("12, 13", 12), ("Sizes 8, 9, 10", 8),
                                       ("12345678901234567890", 12345678901234567890)])
def test_numbers_keep_their_sign_and_stop_where_the_number_does(text, want):
    assert scrape.parse_number(text) == want


def test_ranges_are_counted_before_they_are_built():
    import time
    started = time.monotonic()
    for text in ("https://x.test/{1-99999}/{1-99999}", "https://x.test/{1-99999999999999999999}"):
        with pytest.raises(scrape.ScrapeError):
            scrape.expand_urls(text)
    assert time.monotonic() - started < 1
    assert scrape.expand_urls("x.test/{10-08}") == ["https://x.test/10", "https://x.test/09", "https://x.test/08"]


def test_cleaning_keeps_zero_and_ignores_an_empty_replace():
    fields = [{"name": "n", "required": True}, {"name": "t", "replace": " => -\nfoo => bar"}]
    assert scrape.finish_rows([{"n": 0, "t": "abc foo"}], fields) == [{"n": 0, "t": "abc bar"}]


def test_adding_keeps_every_earlier_row_and_matches_rows_read_back_as_text(tmp_path):
    o = {"formats": ["csv"], "folder": str(tmp_path), "exists": "add"}
    for day in ("d1", "d2", "d3"):
        scrape.save_outputs([{"price": 5, "day": day}], o, stem="track", dedupe="", title="t")
    assert [r["day"] for r in scrape.read_rows(tmp_path / "track.csv", "csv")] == ["d1", "d2", "d3"]
    o = {"formats": ["csv", "xlsx"], "folder": str(tmp_path), "exists": "add"}
    scrape.save_outputs([{"id": 1, "v": "a"}], o, stem="ids", dedupe="id", title="t")
    _f, total, added, _u = scrape.save_outputs([{"id": 1, "v": "a"}, {"id": 2, "v": "b"}], o, stem="ids", dedupe="id", title="t")
    assert (total, added) == (2, 1), "id 1 read back from the CSV as '1' is the same row as a fresh 1"


def test_a_file_that_cant_be_read_back_is_never_overwritten(tmp_path):
    (tmp_path / "keep.json").write_text("{ broken")
    with pytest.raises(scrape.ScrapeError, match="nothing was added"):
        scrape.save_outputs([{"a": 1}], {"formats": ["json"], "folder": str(tmp_path), "exists": "add"}, stem="keep", dedupe="", title="t")
    assert (tmp_path / "keep.json").read_text(encoding="utf-8") == "{ broken"
    big = tmp_path / "long.csv"
    scrape.write_rows(big, "csv", [{"text": "x" * 200_000}])
    assert scrape.read_rows(big, "csv")[0]["text"] == "x" * 200_000, "a cell longer than csv's own limit reads back"


def test_json_lines_with_a_line_separator_in_a_text_can_be_added_to(tmp_path):
    rows = [{"text": "one\u2028two\x85three"}, {"text": "b"}]
    scrape.write_rows(tmp_path / "r.jsonl", "jsonl", rows)
    assert scrape.read_rows(tmp_path / "r.jsonl", "jsonl") == rows


def test_one_format_that_fails_doesnt_stop_the_others(tmp_path):
    rows = [{"Name": "a", "name": "b", "big": 2**70}]
    files, _t, _a, unsaved = scrape.save_outputs(rows, {"formats": ["sqlite", "csv"], "folder": str(tmp_path), "exists": "replace"}, stem="r", dedupe="", title="t")
    assert len(files) == 2 and not unsaved, "SQLite takes names that differ only by case, and integers past 64 bits"
    import sqlite3
    assert sqlite3.connect(tmp_path / "r.sqlite").execute("select * from rows").fetchone() == ("a", "b", str(2**70))


def test_csv_cells_never_run_as_formulas_and_xml_names_stay_apart(tmp_path):
    scrape.write_rows(tmp_path / "f.csv", "csv", [{"t": '=HYPERLINK("http://evil")', "n": -5, "s": "-5"}])
    text = (tmp_path / "f.csv").read_text(encoding="utf-8-sig")
    assert "'=HYPERLINK" in text and ",-5,-5" in text
    scrape.write_rows(tmp_path / "f.xml", "xml", [{"price €": 1, "price $": 2}])
    xml = (tmp_path / "f.xml").read_text(encoding="utf-8")
    assert '<price__ name="price €">1</price__>' in xml and '<price___2 name="price $">2</price___2>' in xml, xml
    assert [r for r in scrape.read_rows(tmp_path / "f.xml", "xml")] == [{"price €": "1", "price $": "2"}], "read back under their own names"


def test_robots_txt_is_read_as_rfc_9309_says():
    r = scrape.Robots("User-agent: *\nDisallow: /shop/\nAllow: /shop/products/\nDisallow: /*?\nDisallow: /*.pdf$\nCrawl-delay: 4\n", "Mozilla/5.0 (Macintosh)")
    assert r.allowed("https://s.test/shop/products/1") and not r.allowed("https://s.test/shop/cart")
    assert not r.allowed("https://s.test/a?b=1") and not r.allowed("https://s.test/x.pdf") and r.allowed("https://s.test/x.pdf.html")
    assert r.delay == 4.0 and r.allowed("https://s.test/robots.txt")
    assert scrape.Robots("User-agent: *\nDisallow:\n", "x").allowed("https://s.test/anything")


def test_crawl_patterns_keep_regular_expressions_whole_and_tsv_lists_split_on_tabs(tmp_path):
    assert scrape.patterns("/blog/, re:/p/\\d{1,3}$\n*.html") == ["/blog/", "re:/p/\\d{1,3}$", "*.html"]
    assert scrape._matches("https://s.test/p/12", "re:/p/\\d{1,3}$") and not scrape._matches("https://s.test/p/1234", "re:/p/\\d{1,3}$")
    assert not scrape._matches("https://s.test/x", "re:(")
    f = tmp_path / "list.tsv"
    f.write_text("https://a.test/1\tShoe\n")
    assert scrape.urls_from_file(str(f)) == ["https://a.test/1"]


def test_a_new_run_never_takes_an_earlier_runs_folders(tmp_path):
    (tmp_path / "run pages").mkdir()
    assert scrape.free_stem(tmp_path, "run", ["csv"]) == "run (2)"
    assert scrape.file_stem("価格" * 100, scraper="", profile="").encode("utf-8").__len__() <= 180


def test_a_scraper_step_in_a_flow_reads_the_page_open_now_and_pulls_a_code_that_comes_late(b, out):
    # Rows from the page the flow is on: two pages by Next, each item's page, kept in a variable and not in files.
    steps = [{"id": "g", "type": "goto", "p": {"url": f"{b.base}/catalog"}},
             {"id": "sc", "type": "scrape", "p": {"mode": "rows", "source": "here", "rows_into": "items", "pace": "0.1", "items": "#grid > li.card",
                                                  "fields": [{"name": "title", "sel": "h3"}, {"name": "link", "sel": "a.title", "take": "link"}],
                                                  "next": {"how": "click", "sel": "#next", "max": 2},
                                                  "follow": {"field": "link", "fields": [{"name": "stock", "sel": "#stock", "number": True}], "max": 2},
                                                  "output": {"save": False, "folder": str(out), "formats": ["csv"]}}},
             {"id": "u", "type": "page_info", "p": {"what": "url", "into": "after"}},
             # A message with a code that arrives two seconds later, inside a frame, as a webmail shows it.
             {"id": "j", "type": "js", "p": {"code": "setTimeout(() => document.body.insertAdjacentHTML('beforeend', "
                                                     "'<iframe srcdoc=\"<p>Order 88123344 shipped.</p><p>Your verification code is 731904</p>\"></iframe>'), 2000)"}},
             {"id": "v", "type": "scrape", "p": {"mode": "value", "from": "page", "find": "code", "look": "15", "into": "otp"}},
             {"id": "e", "type": "scrape", "p": {"mode": "value", "from": "element", "target": "#grid > li.card h3", "find": "all", "into": "first"}}]
    result, values, events = b.run(steps, flow={"name": "Flow with a scraper"})
    logs = [e["message"] for e in events if e.get("t") == "log"]
    assert result["status"] == "ok", (result, logs)
    titles = [r["title"] for r in values["items"]]
    assert titles == scrape_names(6), logs
    assert values["items"][0]["stock"] is not None and "stock" not in values["items"][3], "only the first two item pages were opened"
    assert values["scrape"]["files"] == [] and not any(out.iterdir()), "nothing saved when files are off"
    assert values["after"] == f"{b.base}/catalog", "the flow goes on from the page it was on"
    assert values["otp"] == "731904" and values["first"] == scrape_names(1)[0], logs

    # Not there: fails, or is left empty when the step says so.
    missing = [{"id": "g", "type": "goto", "p": {"url": f"{b.base}/catalog"}},
               {"id": "v", "type": "scrape", "p": {"mode": "value", "from": "page", "find": "email", "into": "m", "missing": "empty"}},
               {"id": "w", "type": "scrape", "p": {"mode": "value", "from": "element", "target": "#nothing-like-it", "look": "1", "into": "x"}}]
    result, values, events = b.run(missing)
    assert result["status"] == "failed" and "isn't on the page" in result["error"]["message"] and values["m"] is None


def test_files_and_robots_as_other_programs_write_them(tmp_path):
    # robots.txt: an allow-all group for every robot is not merged with the next bot's Disallow: /.
    robots = scrape.Robots("User-agent: *\nDisallow:\n\nUser-agent: BadBot\nDisallow: /\n", "Mozilla/5.0 (Macintosh)")
    assert robots.allowed("https://s.test/page")
    assert not scrape.Robots("User-agent: *\nDisallow: /\n", "Mozilla/5.0").allowed("https://s.test/page")
    # A CSV key starting with @ or - is read back as it was scraped, so "Add to the file" doesn't add it again.
    scrape.write_rows(tmp_path / "k.csv", "csv", [{"who": "@bob"}, {"who": "-5% off"}])
    assert [r["who"] for r in scrape.read_rows(tmp_path / "k.csv", "csv")] == ["@bob", "-5% off"]
    # An xlsx Excel saved leaves empty cells out: each value stays in its own column.
    import zipfile
    sheet = ('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
             '<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="B1" t="inlineStr"><is><t>b</t></is></c><c r="C1" t="inlineStr"><is><t>c</t></is></c></row>'
             '<row r="2"><c r="B2" t="inlineStr"><is><t>m</t></is></c><c r="C2" t="inlineStr"><is><t>n</t></is></c></row></sheetData></worksheet>')
    with zipfile.ZipFile(tmp_path / "x.xlsx", "w") as z:
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    assert scrape.read_rows(tmp_path / "x.xlsx", "xlsx") == [{"a": "", "b": "m", "c": "n"}]
    # A list of addresses saved by Excel as Unicode Text, or in a Windows code page.
    (tmp_path / "u.csv").write_bytes("https://a.test/1,é\n".encode("utf-16"))
    (tmp_path / "w.csv").write_bytes("https://a.test/2,caf\xe9\n".encode("latin-1"))
    assert scrape.urls_from_file(str(tmp_path / "u.csv")) == ["https://a.test/1"] and scrape.urls_from_file(str(tmp_path / "w.csv")) == ["https://a.test/2"]
    # Whole-row dedupe: an empty column counts as none.
    assert scrape.key_of({"a": "1", "b": ""}, "row") == scrape.key_of({"a": 1}, "row")


def test_a_dash_or_brackets_make_a_minus_only_round_money_or_touching_the_number():
    cases = {"(128)": 128, "Size M - $19.99": 19.99, "SKU-42": 42, "10-20": 10, "COVID-19": 19,
             "-$12.50": -12.5, "−12.5": -12.5, "(1,234.00)": -1234.0, "($5)": -5, "Price: -12": -12}
    assert {t: scrape.parse_number(t) for t in cases} == cases


# ---- fixes from the 2026-12-04 review -------------------------------------------------------

import random  # noqa: E402
import types  # noqa: E402


def test_an_empty_list_gets_the_fields_default():
    assert scrape.clean([], {"default": "none"}) == "none"
    assert scrape.clean(["a", ""], {"default": "none"}) == ["a", ""], "a list with something in it stays as it is"
    assert scrape.finish_rows([{"tags": []}], [{"name": "tags", "all": True, "default": "-"}]) == [{"tags": "-"}]
    assert scrape.clean([], {}) == []


class _Clock:
    def __init__(self):
        self.now = 0.0

    def monotonic(self):
        return self.now


def _job(monkeypatch, p=None, url="https://a.test/list", links=()):
    """A Scrape on a pretend page and run: no browser. The clock moves only when the run sleeps."""
    clock = _Clock()
    monkeypatch.setattr(scrape, "time", types.SimpleNamespace(monotonic=clock.monotonic, time=lambda: 0.0))
    logs, slept = [], []

    async def sleep(s):
        slept.append(s)
        clock.now += s

    async def nothing(*_a, **_k):
        return None

    async def call(_fn, _arg=None, **_k):
        return list(links)

    page = types.SimpleNamespace(url=url, closed=False)
    page.is_closed = lambda: page.closed
    page.wait_for_load_state = nothing
    d = types.SimpleNamespace(call=call)
    run = types.SimpleNamespace(log=lambda m, level="info": logs.append(m), gate=nothing, sleep=sleep, stop_requested=False,
                                seconds=lambda v, default: default)
    run.until = lambda work, limit=True: flow.Run.until(run, work, limit=limit)
    world = types.SimpleNamespace(page=page, pace=1.0, rng=random.Random(1), profile={}, landed=nothing)

    async def tools():
        return page, None, d
    world.tools = tools
    job = scrape.Scrape(run, world, p or {"urls": url, "fields": [{"name": "t"}]})
    job.ready = nothing
    return job, clock, logs, slept


def test_a_page_that_moves_to_page_2_before_its_items_change_is_waited_for(monkeypatch):
    assert scrape.only_moved("u1\nA|3", "u2\nA|3") and not scrape.only_moved("u1\nA|3", "u2\nB|3")
    assert not scrape.only_moved("u1", "u2"), "nothing read from the page: the address alone tells"
    job, clock, _logs, _slept = _job(monkeypatch)
    seen = []

    async def signature():
        return "https://a.test/list?page=2\n" + ("A|3" if clock.now < 2.0 else "B|3")
    job.signature = signature

    async def landed(*_a):
        seen.append((clock.now, await signature()))
    job.w.landed = landed
    assert asyncio.run(job.changed("https://a.test/list\nA|3"))
    assert seen[0][0] >= 2.0 and seen[0][1].endswith("B|3"), "page 1's items aren't read again as page 2"

    # Items that never change: after the few seconds more, the new address alone counts.
    job, clock, _logs, _slept = _job(monkeypatch)

    async def stuck():
        return "https://a.test/list?page=2\nA|3"
    job.signature = stuck
    assert asyncio.run(job.changed("https://a.test/list\nA|3")) and scrape.MOVED_GRACE <= clock.now < scrape.MOVED_GRACE + 2


def test_links_of_the_site_landed_on_after_a_redirect_are_followed(monkeypatch):
    links = ["https://www.a-shop.test/p/1", "https://a.test/p/2", "https://elsewhere.test/p/3"]
    job, *_ = _job(monkeypatch, {"urls": "a.test", "collect": "page", "crawl": {"on": True}}, url="https://www.a-shop.test/", links=links)
    queue = scrape.deque()
    asyncio.run(job.queue_links(queue, 0, "https://a.test/"))
    assert [u for u, _d in queue] == links[:2]


def test_a_tab_closed_mid_run_ends_it_without_trying_again(monkeypatch):
    job, _clock, logs, slept = _job(monkeypatch, {"urls": "a.test", "collect": "page", "retries": 3})
    tries = []

    async def goto(url, **_k):
        tries.append(url)
        job.w.page.closed = True
        raise RuntimeError("Target page, context or browser has been closed")
    job.w.page.goto = goto
    with pytest.raises(scrape.ScrapeError, match="tab the scraper was reading in closed"):
        asyncio.run(job.open("https://a.test/1"))
    assert len(tries) == 1 and not slept and not logs


def test_stop_ends_a_slow_robots_txt_or_image_download(monkeypatch):
    job, *_ = _job(monkeypatch)

    async def slow(*_a):
        await asyncio.sleep(30)
        return True
    job.net = types.SimpleNamespace(allowed=slow, download=slow, socks4=False)

    async def go(work):
        async def stop():
            await asyncio.sleep(0.3)
            job.run.stop_requested = True
        asyncio.ensure_future(stop())
        started = asyncio.get_running_loop().time()
        with pytest.raises(flow.Stopped):
            await work
        return asyncio.get_running_loop().time() - started
    assert asyncio.run(go(job.allowed("https://a.test/1"))) < 3
    job.run.stop_requested = False
    job.rows = [{"image": "https://a.test/1.png"}]
    job.s["fields"] = [{"name": "image", "take": "image"}]
    job.s["output"]["images"] = True
    assert asyncio.run(go(job.images())) < 3, "Stop while an image downloads isn't one more failed image"


def test_preview_and_detect_let_go_of_their_session_and_name_a_timeout(monkeypatch):
    detached = []

    class Cdp:
        async def detach(self):
            detached.append(True)

    async def slow(*_a, **_k):
        raise asyncio.TimeoutError()

    async def title():
        return "t"
    page = types.SimpleNamespace(url="https://a.test/", title=title)

    async def front(_ctx, _engine):
        return page, types.SimpleNamespace(cdp=Cdp(), call=slow)
    monkeypatch.setattr(scrape, "_front_dom", front)
    for job in (scrape.detect(None, "x"), scrape.preview(None, "x", {"fields": [{"name": "a", "sel": "h1"}]})):
        with pytest.raises(scrape.ScrapeError, match="more than 30 seconds"):
            asyncio.run(job)
    assert len(detached) == 2


def test_a_whole_page_read_as_it_loads_more_is_one_row(b, out):
    summary, rows, logs = scraper(b, out, urls=f"{b.base}/endless", collect="page", page=["text"], next={"how": "more", "sel": "#more", "max": 6})
    assert len(rows) == 1 and summary["pages"] == 1 and summary["rows"] == 1, logs
    assert "Post 30" in rows[0]["text"], "the row is the last read, with everything that loaded"
    assert len(json.loads(Path(summary["files"][0]).read_text(encoding="utf-8"))) == 1


# A list in a box of its own that loads ten more rows when scrolled near its end; the window itself can't scroll.
BOXED = """document.body.innerHTML = '<div id="box" style="position:fixed;left:20px;top:20px;width:400px;height:260px;overflow:auto"></div>';
document.documentElement.style.overflow = 'hidden';
const box = document.getElementById('box'); let n = 0;
const add = () => { for (let i = 0; i < 10 && n < 30; i++) { const d = document.createElement('div'); d.className = 'it'; d.style.height = '60px'; d.textContent = 'Row ' + (++n); box.appendChild(d); } };
add(); box.addEventListener('scroll', () => { if (box.scrollTop + box.clientHeight > box.scrollHeight - 40) setTimeout(add, 200); });"""


def test_a_list_in_its_own_scrolling_box_is_scrolled_with_the_wheel_over_it(b, out):
    steps = [{"id": "g", "type": "goto", "p": {"url": f"{b.base}/terms"}}, {"id": "j", "type": "js", "p": {"code": BOXED}},
             {"id": "sc", "type": "scrape", "p": {"source": "here", "pace": "0.1", "items": ".it", "fields": [{"name": "t", "sel": ""}],
                                                  "next": {"how": "scroll", "max": 8}, "output": {"save": False}}}]
    result, values, events = b.run(steps)
    logs = [e["message"] for e in events if e.get("t") == "log"]
    assert result["status"] == "ok", (result, logs)
    assert [r["t"] for r in values["scraped"]] == [f"Row {i}" for i in range(1, 31)], logs


def test_picking_an_svg_icon_names_it_and_the_set_up_tools_let_go_of_the_tab(b, monkeypatch):
    held = []
    real = scrape._front_dom

    async def front(ctx, engine):
        page, d = await real(ctx, engine)
        held.append(d)
        return page, d
    monkeypatch.setattr(scrape, "_front_dom", front)

    async def go():
        page = b.ctx.pages[-1]
        await page.goto(f"{b.base}/catalog")
        await page.evaluate("""() => document.querySelector('#grid li').insertAdjacentHTML('beforeend',
            '<button class="like"><svg class="heart-icon" width="20" height="20"><path d="M0 0h10v10z"/></svg></button>')""")
        picked = await page.evaluate("(arg) => (" + scrape.PICK_JS + ").call(document.querySelector('svg.heart-icon'), arg)", {"mode": "one", "taken": []})
        await scrape.detect(b.ctx, ENGINE)
        await scrape.preview(b.ctx, ENGINE, {"items": "#grid > li.card", "fields": [{"name": "t", "sel": "h3"}]})
        await page.evaluate("() => document.body.insertAdjacentHTML('beforeend', '<p>Call (555) 010-7788. Sent 2026-12-05 10:30.</p>')")
        phones = (await page.evaluate(scrape.PAGE_JS, ["contacts"]))["phones"]
        return picked, phones
    picked, phones = b.loop.run_until_complete(go())
    assert phones == ["(555) 010-7788"], "a whole page's phones keep their bracket and leave dates out"
    assert picked["selector"] and picked["take"] == "text" and picked["name"] == "icon", picked
    if ENGINE != "aliasmode-firefox":
        assert len(held) == 2 and all(d.cdp is None for d in held), "each set-up call detaches its CDP session"


def test_a_quick_flow_never_shortens_the_crawl_delay_and_a_half_saved_image_isnt_kept(monkeypatch, tmp_path):
    job, _clock, _logs, slept = _job(monkeypatch)
    job.first_visit, job.w.pace = False, 0.25
    job.net = types.SimpleNamespace(delay=lambda _u: 4.0)
    asyncio.run(job.pace("https://a.test/2"))
    assert slept == [4.0], "robots.txt asked for 4 s between pages"

    import hashlib
    url = "https://a.test/i.png"
    (tmp_path / (hashlib.sha1(url.encode()).hexdigest()[:20] + ".part")).write_bytes(b"half")
    net = scrape.Net({}, "x")

    async def client():
        raise RuntimeError("fetched again")
    net.client = client
    with pytest.raises(RuntimeError, match="fetched again"):
        asyncio.run(net.download(url, tmp_path, url))


def test_the_tab_in_front_is_read_on_firefox_too(monkeypatch):
    import asyncio
    import sys
    import types

    import record

    class Page:
        def __init__(self, name):
            self.name = name

        def is_closed(self):
            return False
    first, second = Page("first"), Page("second")
    ctx = types.SimpleNamespace(pages=[first, second])

    async def showing(_ctx, page):
        return page is first                  # the person went back to the first tab

    class Dom:
        def __init__(self, _ctx, page, engine):
            self.page = page

        async def start(self):
            pass
    monkeypatch.setattr(record, "_showing", showing)
    monkeypatch.setitem(sys.modules, "dom", types.SimpleNamespace(Dom=Dom))
    page, d = asyncio.run(scrape._front_dom(ctx, "aliasmode-firefox"))
    assert page is first and d.page is first
