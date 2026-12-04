"""Scrapers: the pure parts (addresses, cleaning, every file format) without a browser, then whole scrapes in
a hidden AliasMode Chromium against the local test site (skipped when that engine isn't installed)."""
import asyncio
import csv
import json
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
    assert [r for r in scrape.read_rows(tmp_path / "f.xml", "xml")] == [{"price__": "1", "price___2": "2"}]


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
