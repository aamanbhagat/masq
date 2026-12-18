"""The Move the mouse and Browse like a person steps: what they decide (pure), then the real thing in a hidden
browser against the local test site, whose pages hold what a visitor must never set off: ads, a sponsored
product, a subscribe form, a contact form, baskets, sign-in and checkout links, a link to another site."""
import random
import time

import browse
from test_actions import ENGINE, QUICK, b, br, ok, st  # noqa: F401  (b is the shared browser fixture)
from test_actions import pytestmark  # noqa: F401

FORBIDDEN = {"/ad-click", "/login", "/cart", "/checkout", "/subscribe", "/contact", "/hit/AD", "/hit/SUBMIT", "/hit/CART"}
LOG = "return [document.getElementById('log').textContent, document.getElementById('seen') ? document.getElementById('seen').textContent : '', +document.body.dataset.moves || 0, +document.body.dataset.far || 0, location.pathname]"


def visit(b, path, *steps, **browse_p):
    """Opens a test page, runs a Browse step (or the steps given) and returns (seconds, log, moves, far, path, hits, events)."""
    b.server.hits.clear()
    t0 = time.monotonic()
    result, values, events = b.run([st("goto", url=b.base + path), *(steps or [st("browse", **browse_p)]), st("js", code=LOG, into="got")])
    ok(result)
    log, seen, moves, far, where = values["got"]
    assert "fake" not in seen and "fake" not in log, "every event the page got was a real one"
    assert not [e for e in events if e.get("t") == "log" and e.get("level") in ("warn", "error")], events
    return time.monotonic() - t0, log, moves, far, where, list(b.server.hits), events


def test_a_typed_number_stays_inside_the_fields_limits():
    rng = random.Random(3)
    for _ in range(200):
        assert 1000 <= float(browse.new_number(rng, {"min": "1000", "max": "100000", "step": "500", "value": "10000"})) <= 100000
        assert float(browse.new_number(rng, {"min": "1000", "max": "100000", "step": "500", "value": "10000"})) % 500 == 0
        assert 1 <= int(browse.new_number(rng, {"min": "1", "max": "30", "value": "10"})) <= 30
        rate = browse.new_number(rng, {"value": "7.5"})
        assert 3 <= float(rate) <= 14 and len(rate.partition(".")[2]) <= 1 and not rate.endswith(".0")
        assert float(browse.new_number(rng, {})) > 0


def test_the_kind_of_page_sets_what_is_done_unless_the_person_chose():
    assert browse.plan("article", [])["read"] > browse.plan("article", [])["select"] > 0 and "links" not in browse.plan("article", [])
    assert browse.plan("tool", None)["inputs"] > browse.plan("tool", None)["read"]
    only = browse.plan("article", ["select", "links", "nonsense"])
    assert {k for k in only if k in browse.ACTS} == {"select", "links"} and only["links"] > 0, "only what was ticked, even what the kind of page leaves out"
    assert browse.plan("no-such-kind", [])["read"] == browse.PRESETS["any"]["read"]
    assert set(browse.CHOICES.values()) == set(browse.ACTS) and all(set(p) - {"depth", "stride"} <= set(browse.ACTS) for p in browse.PRESETS.values())


def test_what_a_page_offers_leaves_out_everything_a_visitor_answers_for(b):
    offers = browse.PRELUDE + """
      const all = (sel) => [...document.querySelectorAll(sel)];
      return { links: all('a[href]').filter(safeLink).map((a) => a.getAttribute('href')), fields: all('input').filter(okNumber).map((i) => i.id),
               buttons: all('button, input[type=submit]').filter(okCalc).map(label), pictures: all('img').filter(okImage).length,
               opens: all(EXPANDER).filter(okExpander).map(label), ads: all('a[href]').filter((a) => !inAd(a) && /ad-click/.test(a.href)).length };"""
    result, values, _events = b.run([st("goto", url=b.base + "/article"), st("js", code=offers, into="article"), st("goto", url=b.base + "/calc"), st("js", code=offers, into="calc"),
                                     st("goto", url=b.base + "/store"), st("js", code=offers, into="store"), st("goto", url=b.base + "/"), st("js", code=offers, into="login")])
    ok(result)
    article, calc, store, login = (values[k] for k in ("article", "calc", "store", "login"))
    assert sorted(article["links"]) == ["/long", "/terms"], "not the ads, the sign-in, the basket or the other site"
    assert article["pictures"] == 1 and article["opens"] == ["Read more about bulbs"] and article["buttons"] == [] and article["ads"] == 0
    assert calc["fields"] == ["amount", "rate", "years"], "not the basket's quantity, and nothing in the contact form"
    assert calc["buttons"] == ["Calculate"], "not Send"
    assert sorted(store["links"]) == [f"/product?id={i}" for i in range(1, 7)] and store["pictures"] == 0 and store["ads"] == 0
    assert login["fields"] == [] and login["buttons"] == [] and login["links"] == [], "a sign-in page offers nothing to use"


def test_the_mouse_moves_freely_for_the_time_asked(b):
    took, _log, moves, _far, _where, _hits, _events = visit(b, "/article", st("mouse_move", seconds="4"))
    assert moves > 12, "the page saw the pointer move"
    assert 4 <= took < 10


class FirstDraws(random.Random):
    """What a visit does next is drawn by chance, and a short one can draw nothing that moves the pointer (or nothing
    that scrolls): about one run in ten, the test below failed on that. Its first draws are given here; chance has the
    rest."""

    def __init__(self, *first):
        super().__init__()
        self.first = list(first)

    def choices(self, population, *a, **k):
        if self.first and self.first[0] in population:
            return [self.first.pop(0)]
        return super().choices(population, *a, **k)


def test_browse_reads_an_article_and_sets_nothing_off(b, monkeypatch):
    made = browse.Visit.__init__

    def init(self, *a):
        made(self, *a)
        self.rng = FirstDraws("read", "mouse")
    monkeypatch.setattr(browse.Visit, "__init__", init)
    took, log, moves, far, where, hits, events = visit(b, "/article", site="article", seconds="22")
    assert 22 <= took < 34
    assert far > 150 and moves > 10, "it scrolled down the article and the pointer moved"
    assert where == "/article" and not FORBIDDEN & set(hits), hits
    assert any(e.get("t") == "log" and "Browsed for 22 s" in e.get("message", "") for e in events)


def test_browse_selects_text_and_right_clicks(b):
    _took, log, _moves, _far, _where, hits, _events = visit(b, "/article", st("browse", seconds="9", do=["select"]), st("browse", seconds="7", do=["rclick"]))
    assert "select:" in log, "words were selected with the mouse"
    assert "menu:real:open" in log, "the page saw an ordinary right-click"
    assert not FORBIDDEN & set(hits), hits


def test_browse_clicks_only_what_changes_nothing(b):
    _took, log, _moves, _far, where, hits, _events = visit(b, "/article", seconds="24", do=["click"])
    clicked = [t.split(":")[1] for t in log.split() if t.startswith("click:")]
    assert clicked, "it clicked on the page"
    assert set(clicked) <= {"p", "img", "summary", "h1"}, f"only text, pictures and a read-more were pressed: {clicked}"
    assert where == "/article" and not FORBIDDEN & set(hits), hits


def test_browse_opens_a_link_on_the_site_and_comes_back(b):
    _took, _log, _moves, _far, where, hits, _events = visit(b, "/article", seconds="30", do=["links"])
    assert {"/terms", "/long"} & set(hits), f"a link on the site was opened: {hits}"
    assert where == "/article", "and it came back to the page it started on"
    assert not FORBIDDEN & set(hits), hits


def test_browse_uses_a_calculator_and_leaves_other_forms_alone(b):
    fields = "return [document.getElementById('qty').value, document.getElementById('mail').value, document.getElementById('age').value, document.getElementById('msg').value]"
    b.server.hits.clear()
    result, values, _events = b.run([st("goto", url=b.base + "/calc"), st("browse", site="tool", seconds="22", do=["inputs"]), st("js", code=LOG, into="got"), st("js", code=fields, into="fields")])
    ok(result)
    sums = [t for t in values["got"][0].split() if t.startswith("calc:")]
    assert sums and all(t.endswith(":real") for t in sums), "it pressed Calculate"
    assert any(t.split(":")[1:4] != ["10000", "7.5", "10"] for t in sums), f"with figures of its own: {sums}"
    assert values["fields"] == ["1", "", "", ""], "the basket's quantity and the contact form were not touched"
    assert not FORBIDDEN & set(b.server.hits), b.server.hits


def test_browse_looks_at_a_product_in_a_shop_and_buys_nothing(b):
    _took, log, _moves, _far, where, hits, _events = visit(b, "/store", site="shop", seconds="30", do=["links"])
    assert "/product" in hits, f"a product was opened: {hits}"
    assert where == "/store" and not FORBIDDEN & set(hits), hits


def test_browse_closes_a_pop_up_over_the_page_and_never_signs_up(b):
    got = "return [document.getElementById('state').textContent, +document.body.dataset.far || 0, document.getElementById('log').textContent]"
    # ?signup: the dialog's "subscribe" button carries the page's own dismiss mark, as all its buttons do; it is no close button.
    for path, want in (("/popup", "closed real"), ("/popup?esc", "escaped real"), ("/popup?signup", "escaped real")):
        b.server.hits.clear()
        result, values, events = b.run([st("goto", url=b.base + path), st("browse", site="article", seconds="22"), st("js", code=got, into="got")])
        ok(result)
        state, far, log = values["got"]
        assert state == want, (path, state, log)
        assert far > 100, ("and then it read on down the page", [e.get("message") for e in events if e.get("t") == "log"])
        assert "SUBMIT" not in log and "SIGNUP" not in log and not FORBIDDEN & set(b.server.hits), (log, b.server.hits)
        assert any(e.get("t") == "log" and "closed a pop-up" in e.get("message", "") for e in events)


def test_also_press_names_are_split_by_line_or_comma():
    assert browse.names("Run browser check") == ["Run browser check"]
    assert browse.names(" Start, Show more ,, ") == ["Start", "Show more"]
    assert browse.names("Yes, I agree\nShow results") == ["Yes, I agree", "Show results"], "a name may hold a comma when each is on its own line"
    assert browse.names(None) == [] and browse.names(["A", " "]) == ["A"]


def test_a_named_button_that_stays_greyed_out_is_not_reported_as_missing(monkeypatch):
    import asyncio
    from types import SimpleNamespace

    answers = {"Gone": None, "Greyed": False}

    async def act_press(_v, name):
        return answers[name]
    monkeypatch.setattr(browse, "act_press", act_press)
    v = browse.Visit(SimpleNamespace(), SimpleNamespace(rng=random.Random(1)), {})
    v.to_press = ["Gone", "Greyed"]

    async def go():
        while v.to_press:
            await v.press_next()
    asyncio.run(go())
    assert v.missed == [("Gone", "nothing on the page says that"), ("Greyed", "it stayed greyed out, covered or out of reach")]


def test_browse_presses_the_button_it_was_told_to_and_nothing_else(b):
    # Clicking is off (scroll, mouse and hover only), as on a tool site: the named button is still scrolled to and pressed.
    # The button is some 1200 px down, which the wheel takes 7 to 12 s over, starting up to 40 % into the visit: 16 s
    # ran out before the press about one run in eight.
    _took, log, _moves, far, where, hits, events = visit(b, "/probe", site="tool", seconds="35", do=["scroll", "mouse", "hover"], press="Run browser check")
    assert "run:real" in log, f"the page saw a real press on its button: {log}"
    assert log.count("run:") == 1, "once"
    assert far > 600, "it scrolled down to the button"
    assert where == "/probe" and not FORBIDDEN & set(hits), hits
    assert any(e.get("t") == "log" and e.get("message") == 'Pressed "Run browser check".' for e in events)


def test_browse_says_which_named_button_it_could_not_find(b):
    # Time for the wheel to get to the first button (see above) and for the looks the second gets before it is given up:
    # in 20 s the visit ended first about every other run, and said so instead.
    result, values, events = b.run([st("goto", url=b.base + "/probe"), st("browse", site="tool", seconds="40", do=["mouse"], press="Run browser check, Start the scan"),
                                    st("js", code=LOG, into="got")])
    ok(result)
    assert "run:real" in values["got"][0], "the one that is there was pressed"
    warns = [e.get("message", "") for e in events if e.get("t") == "log" and e.get("level") == "warn"]
    assert warns == ['Didn\'t press "Start the scan": nothing on the page says that.'], warns
