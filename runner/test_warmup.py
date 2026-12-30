import asyncio
import json
import random
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote

import pytest

import region
import warmup
from test_actions import ENGINE, b  # noqa: F401  (b is the shared hidden browser)
from test_actions import pytestmark as needs_browser

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None


def test_persona_is_stable_per_seed_and_differs_between_seeds():
    assert warmup.persona(48213) == warmup.persona(48213)
    many = [warmup.persona(s) for s in range(10000, 10040)]
    assert len({(p["chronotype"], p["wpm"], p["session_minutes"]) for p in many}) > 30
    for p in many:
        lo, hi = p["active_hours"]
        assert 6 <= lo < hi <= 24 and 180 <= p["wpm"] <= 300


@pytest.mark.parametrize("tz", ["America/New_York", "Europe/Berlin", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney", "America/Sao_Paulo", "Africa/Lagos"])
@pytest.mark.parametrize("hour_utc", [0, 6, 12, 18, 23])
def test_schedule_stays_in_local_active_hours(tz, hour_utc):
    seed = 30377
    start = datetime(2026, 11, 27, hour_utc, 10, tzinfo=timezone.utc)
    sessions = warmup.plan_schedule(seed, 5, tz, start, random.Random(hour_utc))
    lo, hi = warmup.persona(seed)["active_hours"]
    assert sessions and sessions[0]["day"] == 1
    days = {}
    for s in sessions:
        at = datetime.fromisoformat(s["at"])
        local = at.astimezone(ZoneInfo(tz))
        assert at > start
        assert lo <= local.hour < hi or (local.hour == hi and local.minute == 0), local
        assert 4 <= s["minutes"] <= 35
        days.setdefault(s["day"], []).append(at)
    for times in days.values():  # sessions on the same day are spread out
        for a, b in zip(times, times[1:]):
            assert b - a >= timedelta(minutes=warmup.MIN_GAP_MIN - 1)
    assert max(days) <= 5
    # First session is within about a day of starting, never days later.
    assert datetime.fromisoformat(sessions[0]["at"]) - start < timedelta(hours=34)


def test_schedule_varies_between_runs():
    start = datetime(2026, 11, 27, 9, 0, tzinfo=timezone.utc)
    a = warmup.plan_schedule(55120, 5, "Europe/London", start)
    b = warmup.plan_schedule(55120, 5, "Europe/London", start)
    assert [s["at"] for s in a] != [s["at"] for s in b]


def test_region_of():
    assert warmup.region_of("de-DE") == ("de", "DE")
    assert warmup.region_of("hi-IN") == ("hi", "IN")
    assert warmup.region_of("pt_br") == ("pt", "BR")
    assert warmup.region_of("ja") == ("ja", "US")
    assert warmup.region_of(None) == ("en", "US")


@pytest.mark.parametrize("label", ["Accept all", "Alle akzeptieren", "Tout accepter", "Aceptar todo", "Accetta tutto",
                                   "Aceitar tudo", "Akzeptieren", "同意する", "모두 동의", "Принять все", "Kabul et", "قبول",
                                   "Setuju", "Chấp nhận", "I agree", "OK"])
def test_accept_words_match_accept_buttons(label):
    assert warmup.ACCEPT_WORDS.match(label)


@pytest.mark.parametrize("label", ["Reject all", "Alle ablehnen", "Tout refuser", "Rechazar todo", "Manage options",
                                   "Weitere Optionen", "Cookie settings", "Customize", "Sign in", "Anmelden", "More options"])
def test_accept_words_never_match_reject_or_settings(label):
    assert not warmup.ACCEPT_WORDS.match(label)


def test_skip_result_filters_risky_links():
    for href in ["https://x.com/file.pdf", "https://accounts.google.com/x", "https://shop.com/checkout", "https://site.com/login"]:
        assert warmup.SKIP_RESULT.search(href)
    assert not warmup.SKIP_RESULT.search("https://en.wikipedia.org/wiki/Salzburg")


def test_search_engine_order_follows_the_profile_then_the_person_then_the_country():
    google = {**warmup.persona(1), "engine": "google"}
    s = warmup.Session(None, {"search_engine": "bing", "seed": 1, "persona": google})
    assert s.engines == ["bing", "google", "duckduckgo"]
    s.drop_engine("bing", "refused")
    assert s.engines[0] == "google" and s.search_ok and s.stats["search_refused"] == 1
    assert warmup.Session(None, {"search_engine": "yahoo", "persona": google}).engines[0] == "google"  # unknown -> the person's own
    # A profile left on Google searches with what its person uses; one whose engine was changed keeps that.
    assert warmup.engine_order("google", "bing", {"google": 0.8, "bing": 0.2}) == ["bing", "google", "duckduckgo"]
    assert warmup.engine_order("duckduckgo", "bing", {"google": 0.8, "bing": 0.2}) == ["duckduckgo", "google", "bing"]
    assert warmup.engine_order(None, None, {"nothing we drive": 1.0}) == ["google", "bing", "duckduckgo"]


def test_engine_internal_links_are_not_results():
    assert warmup.internal("https://www.bing.com/search?q=x&FORM=NWBCLM")
    assert warmup.internal("https://www.bing.com/videos/search?q=x")
    assert not warmup.internal("https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM")
    assert not warmup.internal("https://www.espn.com/soccer/match")
    # Google's newer click-through hides where it leads; it is a result all the same. Naver's ad addresses are not.
    assert not warmup.internal("https://www.google.com/goto?url=CAESYQHEIkXX&gsessionid=Y1")
    assert warmup.internal("https://ader.naver.com/v1/abc") and warmup.internal("https://search.yahoo.co.jp/search?p=x")
    # A site whose name only ends in an engine's is a result like any other (it was never opened, nor counted as visited).
    assert not warmup.internal("https://www.climbing.com/gear") and not warmup.internal("https://kenya.ru/safari")
    assert not warmup.internal("https://notgoogle.example/") and warmup.internal("https://ya.ru/search/?text=x")
    assert warmup.internal("https://www.google.co.uk/search?q=x") and warmup.internal("https://duckduckgo.com:443/?q=x")


def test_a_person_searches_with_an_engine_their_country_uses_and_masq_can_drive():
    picks = lambda country, lang: {warmup.persona(s, country, lang)["engine"] for s in range(1, 300)}
    assert picks("JP", "ja") == {"google", "bing", "yahoo_jp"} and "naver" in picks("KR", "ko") and "seznam" in picks("CZ", "cs")
    assert picks("RU", "ru") <= {"google", "bing"}, "Yandex isn't driven: how its results page marks ads couldn't be checked"
    assert warmup.engine_order("google", "naver", region.pack("KR")["engines"])[:2] == ["naver", "google"]
    for name, eng in warmup.ENGINES.items():
        assert {"name", "home", "box", "done", "results", "ads"} <= set(eng), name
        assert any(h in eng["home"] for h in warmup.ENGINE_HOSTS), f"{name}: its own pages would be taken for results"


def run(work):
    """Runs a coroutine on a loop of its own, leaving the main thread's loop as it was for the browser tests."""
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(work)
    finally:
        loop.close()


# ---- who the profile is, where it lives ---------------------------------------------------------------

def test_a_persona_has_the_tastes_of_its_country_and_keeps_them():
    gr = warmup.persona(48213, "GR", "el")
    assert gr == warmup.persona(48213, "GR", "el")
    assert gr["langs"] == ["el"] and gr["interests"][0] == "nation" and 3 <= len(gr["interests"]) <= 5
    assert gr["city"] in region.pack("GR")["cities"] and set(gr["shops"]) <= set(region.pack("GR")["shops"]) and gr["shops"]
    assert gr["engine"] in warmup.ENGINES and 4 <= gr["homes"] <= 8 and gr["upkeep_per_week"] in (2, 3)
    # The habits are the seed's alone: the same person wherever the profile lives.
    us = warmup.persona(48213, "US", "en")
    assert {k: gr[k] for k in ("chronotype", "active_hours", "wpm", "session_minutes")} == {k: us[k] for k in ("chronotype", "active_hours", "wpm", "session_minutes")}
    assert us["langs"][0] == "en" and us["shops"] != gr["shops"]
    # Two people of one country don't follow the same things.
    assert len({tuple(warmup.persona(s, "GR", "el")["interests"]) for s in range(500, 540)}) > 20


def test_the_language_is_the_browsers_where_the_country_speaks_it_else_the_countrys():
    assert warmup.persona(3, "IN", "hi")["langs"][0] == "hi" and warmup.persona(3, "IN", "en")["langs"][0] == "en"
    # A country the engine's own table calls en-US: the person still reads Bulgarian, and some English.
    assert warmup.persona(3, "BG", "en")["langs"] == ["bg", "en"]
    swiss = {warmup.persona(s, "CH", "en")["langs"][0] for s in range(60)}
    assert swiss == {"de", "fr", "it"}
    # A country not in the list is never taken for the United States: it keeps its own code, and reads English.
    nowhere = warmup.persona(3, "ZZ", "en")
    assert nowhere["country"] == "ZZ" and nowhere["langs"] == ["en"] and nowhere["shops"] == [] and nowhere["city"] is None
    assert warmup.persona(3, "ZZ", "fr")["langs"][0] == "fr", "and where its browser has a language of its own, it reads that"


def test_where_a_profile_lives_without_an_exit_ip_lookup():
    assert region.country_of("Europe/Athens", "en-US") == "GR"       # the time zone says where; the language is the browser's
    assert region.country_of("Asia/Kolkata", "") == "IN"
    assert region.country_of(None, "pt-BR") == "BR" and region.country_of("Nowhere/Land", "ja") == "US"
    assert region.country_of(None, "zh-Hant-TW") == "TW" and region.country_of(None, "sr_Latn_RS") == "RS", "a script between the two"
    assert region.lang_of("el-GR") == "el" and region.lang_of(None) == "en"


def test_country_packs():
    gr, ru, sa, unknown = region.pack("GR"), region.pack("RU"), region.pack("SA"), region.pack("ZZ")
    assert gr["langs"] == [["el", 1.0]] and gr["news"] == {"el": "GR:el"} and gr["music"] and gr["weekend"] == [5, 6] and gr["known"]
    assert max(ru["engines"], key=ru["engines"].get) == "yandex" and sa["weekend"] == [4, 5]
    assert unknown["langs"] == [["en", 1.0]] and not unknown["known"] and unknown["engines"]["google"] > 0.8
    assert len(region.data()["countries"]) > 200
    assert region.phrases("es", "ES")["weather"] == "el tiempo" and region.phrases("es", "MX")["weather"] == "clima"
    assert region.phrases("el", "GR")["recipe"] == "συνταγή" and region.phrases("xx", "ZZ") == {}
    for lang, words in region.data()["phrases"].items():           # nothing in the packs is what the filter leaves out
        assert not any(region.blocked(w) for w in words.values()), lang


@pytest.mark.parametrize("text", ["XHamster", "online casino bonus", "Novibet", "στοίχημα σήμερα", "bet365 login", "poker rules", "ставки на спорт"])
def test_the_filter_leaves_out_adult_and_gambling_words(text):
    assert region.blocked(text)


@pytest.mark.parametrize("url", ["https://www.novibet.gr", "https://bet365.com/x", "https://www.stoiximan.gr/live", "https://some.site/casino/slots",
                                 "https://xhamster.com", "https://sportingbet.com", "https://1xbet.com", "https://site.gr/pornstar"])
def test_the_filter_leaves_out_adult_and_gambling_sites(url):
    assert region.blocked_url(url)


@pytest.mark.parametrize("url", ["https://www.gazzetta.gr", "https://www.in.gr/sports", "https://www.bbc.co.uk/news", "https://el.wikipedia.org/wiki/Αθήνα",
                                 "https://www.skroutz.gr/c/40/kinhta-thlefwna.html", "https://www.youtube.com/watch?v=abc"])
def test_the_filter_lets_ordinary_sites_through(url):
    assert not region.blocked_url(url) and not region.blocked("Παναθηναϊκός: Η δωδεκάδα των πρασίνων")


NEWS = """<rss><channel><title>Sport</title>
<item><title>Παναθηναϊκός: Η δωδεκάδα των πρασίνων για το παιχνίδι - Gazzetta</title><link>https://news.google.com/rss/articles/1</link><source url="https://www.gazzetta.gr">Gazzetta</source></item>
<item><title>Ολυμπιακός - ΑΕΚ: Η μέρα του ντέρμπι - SPORT24</title><source url="https://www.sport24.gr/">SPORT24</source></item>
<item><title>Αποδόσεις για το ντέρμπι - Novibet</title><source url="https://www.novibet.gr">Novibet</source></item>
<item><title>Highlights - YouTube</title><source url="https://www.youtube.com">YouTube</source></item>
<item><title>Κλέι Τόμπσον: Τρίτος όλων των εποχών - In.gr</title><source url="https://www.in.gr">In.gr</source></item>
<item><title>Άλλο ένα από το In.gr - In.gr</title><source url="https://www.in.gr">In.gr</source></item></channel></rss>"""


def test_reading_the_local_lists():
    news = region.parse_news(NEWS)
    assert [n["source"] for n in news] == ["Gazzetta", "SPORT24", "YouTube", "In.gr", "In.gr"], "the betting site is left out"
    assert news[0] == {"title": "Παναθηναϊκός: Η δωδεκάδα των πρασίνων για το παιχνίδι", "source": "Gazzetta", "url": "https://www.gazzetta.gr"}
    assert region.parse_news("not xml") == [] and region.parse_news(None) == []
    top = json.dumps({"items": [{"articles": [
        {"project": "en.wikipedia", "article": "Main_Page"}, {"project": "el.wikipedia", "article": "Μάικλ_Κέιν"},
        {"project": "en.wikipedia", "article": "File:Sign.svg"}, {"project": "en.wikipedia", "article": "Michael_Caine"},
        {"project": "el.wikipedia", "article": "XHamster"}, {"project": "el.wiktionary", "article": "λέξη"}]}]})
    assert region.parse_wiki_top(top, ["el"]) == [{"title": "Μάικλ Κέιν", "url": "https://el.wikipedia.org/wiki/%CE%9C%CE%AC%CE%B9%CE%BA%CE%BB_%CE%9A%CE%AD%CE%B9%CE%BD", "lang": "el"}]
    assert [a["title"] for a in region.parse_wiki_top(top, ["el", "en"])] == ["Μάικλ Κέιν", "Michael Caine"]
    music = json.dumps({"feed": {"results": [{"artistName": "LEX & Sin Laurent", "name": "BLACKOUT"}, {"artistName": "Cheema Y, Gur Sidhu", "name": "Louie V (feat. Gurlez Akhtar)"}]}})
    assert region.parse_music(music) == [{"artist": "LEX", "song": "BLACKOUT"}, {"artist": "Cheema Y", "song": "Louie V"}]
    assert region.parse_suggest('["καιρός",["καιρός αθήνα","καιρός θεσσαλονίκη","casino καιρός","x"]]') == ["καιρός αθήνα", "καιρός θεσσαλονίκη"]
    assert region.parse_suggest("") == [] and region.parse_suggest('{"no": "list"}') == [] and region.parse_trends("<rss><channel><item><title> ντέρμπι </title></item></channel></rss>") == ["ντέρμπι"]


def test_a_headline_becomes_what_someone_would_type():
    rng = random.Random(4)
    assert region.headline_query("Παναθηναϊκός: Η δωδεκάδα των πρασίνων για το παιχνίδι", rng) == "παναθηναϊκός"
    assert region.headline_query("LIVE: Ελλάδα Κ17 – Σενεγάλη Κ17", rng) == "ελλάδα κ17"
    assert region.headline_query("Kuka on vuoden urheilija? Äänestä suosikkiasi | Urheilu", rng).startswith("kuka on vuoden")
    q = region.headline_query("A town switches its street lights to something new this winter", rng)
    assert 3 <= len(q.split()) <= 5 and q.startswith("a town switches")
    assert 6 <= len(region.headline_query("東京都心で今季初の積雪を観測気象庁が発表", rng)) <= 12, "a script without spaces: its first characters"


def test_home_sites_are_local_papers_and_stay_the_same_for_a_person():
    pools = {"sports": region.parse_news(NEWS)}
    homes = region.pick_homes(pools, 5, 99)
    assert homes == region.pick_homes(pools, 5, 99)
    assert {warmup.site_of(h["url"]) for h in homes} == {"gazzetta.gr", "sport24.gr", "in.gr"}, "no video site, no betting site"
    assert homes[0]["topic"] == "sports" and all(h["name"] for h in homes)
    # A list that was searched for holds shops and other countries' papers too: only the country's own sites that ran
    # more than one story are chosen, however few.
    mixed = {"nation": [{"title": "t", "source": s, "url": f"https://{s}"} for s in ("a.dk", "a.dk", "b.dk", "b.dk", "shop.dk", "vg.no", "vg.no", "nrk.no", "foreign.com")]}
    assert {warmup.site_of(h["url"]) for h in region.pick_homes(mixed, 6, 1, own=".dk")} == {"a.dk", "b.dk"}
    assert region.pick_homes(mixed, 6, 1, own=".se") == [], "none of its own: none, not a neighbour's"
    assert len(region.pick_homes(mixed, 6, 1)) == 6


def test_the_local_lists_are_fetched_once_each_and_a_missing_one_is_named():
    asked = []

    async def fetch(url):
        asked.append(url)
        return NEWS if "topic/SPORTS" in url else '["x",["x one","x two"]]' if "complete/search" in url else None

    async def go():
        f = region.Feeds(fetch, "GR", ["el"], random.Random(1))
        assert len(await f.news("sports")) == 5 and len(await f.news("sports")) == 5 and await f.news("health") == []
        assert await f.music() == [] and await f.trends() == [] and await f.wiki() == []
        assert await f.suggest("x") == ["x one", "x two"] and await f.suggest("x") == ["x one", "x two"]
        return f
    f = run(go())
    assert f.thin == ["health news", "the music chart", "trending searches", "Wikipedia's most read"]
    assert len([u for u in asked if "topic/SPORTS" in u]) == 1 and len([u for u in asked if "complete/search" in u]) == 1
    assert "topic/SPORTS?hl=el&gl=GR&ceid=GR:el" in asked[0]


def asked_for(url):
    return unquote(url).split("q=")[1].split("&")[0]


def searched(*hosts):
    return "<rss><channel>" + "".join(f'<item><title>Story {i} - {h}</title><source url="https://{h}">{h}</source></item>' for i, h in enumerate(hosts)) + "</channel></rss>"


def test_a_country_without_a_news_edition_is_asked_for_the_news_under_its_own_ending():
    async def fetch(url):
        return None
    dk = region.Feeds(fetch, "DK", ["da"], random.Random(1))
    urls = dk.news_searches("sports", "da")
    assert dk.news_url("sports", "da") is None and [asked_for(u) for u in urls] == ["sport site:dk when:7d", "site:dk when:7d"]
    assert "hl=da&gl=DK&ceid=DK:da" in urls[0]
    assert "hl=es-419&gl=EC&ceid=EC:es-419" in region.Feeds(fetch, "EC", ["es"], random.Random(1)).news_searches("nation", "es")[0]
    # A language with no word here: the ending alone.
    assert [asked_for(u) for u in region.Feeds(fetch, "AD", ["ca"]).news_searches("nation", "ca")] == ["site:ad when:7d"]
    # No web of its own to search (Kosovo has no ending, the world uses Tonga's and Belize's): a city, where one is
    # known, and nothing by ending. A country nothing is known about: nothing.
    xk = [asked_for(u) for u in region.Feeds(fetch, "XK", ["sq"], random.Random(1)).news_searches("nation", "sq")]
    assert len(xk) == 1 and re.fullmatch(r"lajme .+ when:3d", xk[0]) and "site:" not in xk[0]
    assert region.Feeds(fetch, "TO", ["en"]).news_searches("nation", "en") == [] and region.Feeds(fetch, "ZZ", ["en"]).news_searches("sports", "en") == []
    assert "site:" not in asked_for(region.Feeds(fetch, "BZ", ["en"], random.Random(1)).news_searches("nation", "en")[0])


def test_the_news_of_a_country_without_an_edition_is_only_what_its_own_ending_finds():
    def feeds(answers, asked):
        async def fetch(url):
            asked.append(asked_for(url))
            return answers.get(asked[-1])
        return region.Feeds(fetch, "DK", ["da"], random.Random(1))

    local, few = [f"avis{i}.dk" for i in range(12)], ["dr.dk", "tv2.dk"]
    # The word finds enough: nothing else is asked.
    asked = []
    got = run(feeds({"sport site:dk when:7d": searched(*local)}, asked).news("sports"))
    assert len(got) == 12 and asked == ["sport site:dk when:7d"]
    # The word finds too few: the ending alone is asked too, and the longer list is the one kept.
    asked = []
    got = run(feeds({"sport site:dk when:7d": searched(*few), "site:dk when:7d": searched(*local)}, asked).news("sports"))
    assert len(got) == 12 and asked == ["sport site:dk when:7d", "site:dk when:7d"]
    asked = []
    got = run(feeds({"sport site:dk when:7d": searched(*few)}, asked).news("sports"))
    assert [n["source"] for n in got] == few and len(asked) == 2
    # Nothing under the ending: no list, named as missing; no city is asked, whose papers could be a neighbour's.
    asked = []
    f = feeds({}, asked)
    assert run(f.news("sports")) == [] and len(asked) == 2 and all("site:dk" in q for q in asked) and f.thin == ["sports news"]


# ---- when it browses ----------------------------------------------------------------------------------

def test_the_build_starts_gently_and_days_off_start_later():
    start = datetime(2026, 11, 30, 5, 0, tzinfo=timezone.utc)                  # a Monday, before anyone's hours
    for seed in range(200, 230):
        p = warmup.persona(seed, "DE")
        sessions = warmup.plan_schedule(seed, 14, "Europe/Berlin", start, random.Random(seed), country="DE")
        by_day = {}
        for s in sessions:
            by_day.setdefault(s["day"], []).append(s)
        assert len(by_day[1]) == 1 and len(by_day.get(2, [])) <= 1 and max(by_day) <= 14
        assert all(len(v) <= p["max_sessions_per_day"] for v in by_day.values())
        lo = p["active_hours"][0]
        for s in sessions:
            local = datetime.fromisoformat(s["at"]).astimezone(ZoneInfo("Europe/Berlin"))
            if local.weekday() >= 5:
                assert local.hour >= lo + p["weekend_late"] or lo + p["weekend_late"] > p["active_hours"][1] - 3, (seed, local)
    longer = [len(warmup.plan_schedule(s, 21, "Europe/Berlin", start, random.Random(s))) for s in range(40)]
    shorter = [len(warmup.plan_schedule(s, 7, "Europe/Berlin", start, random.Random(s))) for s in range(40)]
    assert sum(longer) > 2.2 * sum(shorter)


def test_upkeep_is_two_or_three_short_sessions_a_week_on_different_days():
    born = datetime(2026, 11, 1, 9, 0, tzinfo=timezone.utc)
    start = datetime(2026, 11, 16, 9, 0, tzinfo=timezone.utc)
    for seed in range(300, 330):
        p = warmup.persona(seed, "GR")
        got = warmup.plan_upkeep(seed, "Europe/Athens", start, random.Random(seed), country="GR", born=born)
        assert len(got) == warmup.UPKEEP_WEEKS * p["upkeep_per_week"] and all(s["upkeep"] and 4 <= s["minutes"] <= 20 for s in got)
        days = [datetime.fromisoformat(s["at"]).astimezone(ZoneInfo("Europe/Athens")) for s in got]
        assert len({d.date() for d in days}) == len(days), "never two on a day"
        assert all(start < d for d in days) and days[-1] - start < timedelta(days=7 * warmup.UPKEEP_WEEKS + 2)
        lo, hi = p["active_hours"]
        assert all(lo <= d.hour < hi or (d.hour == hi and d.minute == 0) for d in days)
        assert got[0]["day"] >= 16 and [s["day"] for s in got] == sorted(s["day"] for s in got), "days count on from the day the warm-up began"


def test_what_a_session_holds_follows_the_hour_and_the_day():
    p = warmup.persona(5, "GR")
    monday = datetime(2026, 11, 30)
    morning, m = warmup.sitting(monday.replace(hour=8), [5, 6], p)
    evening, e = warmup.sitting(monday.replace(hour=21), [5, 6], p)
    midday, d = warmup.sitting(monday.replace(hour=14), [5, 6], p)
    assert "morning" in morning and "evening" in evening and midday == "daytime"
    assert m["home"] > d["home"] > e["home"] and e["video"] > d["video"] > m["video"] and d["search"] > m["search"]
    off, o = warmup.sitting(monday.replace(day=5, month=12, hour=14), [5, 6], p)          # a Saturday
    assert "day off" in off and o["video"] > d["video"] and o["shop"] > d["shop"]
    friday, f = warmup.sitting(monday.replace(day=4, month=12, hour=14), [4, 5], p)       # Friday is a day off in Saudi Arabia
    assert "day off" in friday
    # An evening session may start up to three hours late: past midnight it is still an evening, not a morning check.
    night, n = warmup.sitting(monday.replace(hour=1), [5, 6], p)
    assert "evening" in night and n == e


def test_a_missing_page_isnt_a_visit_and_a_refusal_is_counted_once():
    import asyncio

    class Resp:
        def __init__(self, status):
            self.status = status

    class Page:
        url = "https://www.google.com/"
        status = 404

        async def goto(self, url, **_):
            self.url = url
            return Resp(self.status)

        async def title(self):
            return "Some page"

    s = warmup.Session(None, {"seed": 7, "country": "GR", "lang": "el"})
    s.page = Page()
    assert not asyncio.run(s.goto("https://news.example/gone", "visit"))
    assert s.log[-1]["kind"] == "error" and "404" in s.log[-1]["detail"] and not s.visited
    s.remember("https://www.bing.com/search?q=x")
    s.remember("https://www.climbing.com/gear")
    assert s.visited == ["https://www.climbing.com/gear"], "a site whose name ends in an engine's is a site"
    del s.visited[:]
    # A proxy that drops one connection is tried once more, in Firefox too (its errors are NS_ERROR_…, not ERR_…).
    async def no_wait(*_):
        return None

    async def drops_once(url, **_):
        del s.page.goto
        raise RuntimeError("Page.goto: NS_ERROR_PROXY_CONNECTION_REFUSED")
    s.pause, s.page.goto = no_wait, drops_once
    assert not asyncio.run(s.goto("https://news.example/gone", "visit")) and "404" in s.log[-1]["detail"], "it got through the second time"
    del s.pause
    # A search engine that turns the proxy away: one refusal in the report, not two.
    s.page.status = 429
    name = s.engines[0]
    asyncio.run(s.search("weather"))
    assert s.stats["refused"] == 1 and s.stats["search_refused"] == 1 and name not in s.engines


def test_a_new_exit_ip_in_the_profiles_country_is_taken_on_and_one_elsewhere_stops_the_session(monkeypatch):
    where = {"5.6.7.8": "GR", "8.8.8.8": "US"}
    monkeypatch.setattr(region, "exit_country", lambda ip: where.get(ip))

    def check(ip, **plan):
        s = warmup.Session(None, {"seed": 7, "country": "GR", "lang": "el", "expected_ip": "1.2.3.4", **plan})
        return asyncio.run(s.new_ip(ip)), s.log

    assert check("1.2.3.4") == (None, []), "the same IP"
    assert check(None) == (None, []), "an IP that couldn't be looked up isn't a change"
    assert check("5.6.7.8", expected_ip=None) == (None, []), "nothing to compare with"
    moved, log = check("5.6.7.8")
    assert moved is None and log[-1]["kind"] == "new_ip" and "still in GR" in log[-1]["detail"], log
    for ip, plan, country in [("8.8.8.8", {}, "US"), ("9.9.9.9", {}, None), ("5.6.7.8", {"follow_ip": False}, "GR")]:
        moved, log = check(ip, **plan)
        assert moved == {"aborted": "ip_changed", "ip": ip, "country": country, "log": log, "visited": []}, (ip, moved)
        assert log[-1]["kind"] == "ip" and "session not run" in log[-1]["detail"]


def test_cookie_kinds():
    cookies = [{"domain": ".google.com"}, {"domain": "www.youtube.com"}, {"domain": ".doubleclick.net"}, {"domain": ".skroutz.gr"}, {"domain": "www.in.gr"}]
    assert warmup.cookie_families(cookies, ["skroutz.gr"]) == ["search", "video", "advertising", "shopping"]
    assert warmup.cookie_families([{"domain": ".facebook.com"}], []) == ["social"] and warmup.cookie_families([], []) == []
    # By the site's name, not by letters in it: netflix.com isn't x.com, climbing.com isn't bing.com.
    assert warmup.cookie_families([{"domain": ".netflix.com"}, {"domain": "www.wix.com"}, {"domain": ".climbing.com"}, {"domain": "kenya.ru"}], ["x.gr"]) == []
    assert warmup.cookie_families([{"domain": ".x.com"}, {"domain": ".yahoo.com"}, {"domain": "search.yahoo.co.jp"}, {"domain": "mc.yandex.ru"},
                                   {"domain": ".amazon.co.uk"}], []) == ["search", "advertising", "social", "shopping"]


def fake_feeds(monkeypatch):
    """The country's lists without the network: a sport section, a chart, a few suggestions."""
    async def fetch(self, url):
        if "news.google.com" in url:
            return NEWS
        if "complete/search" in url or "duckduckgo.com/ac" in url:
            typed = __import__("urllib.parse").parse.unquote(url.split("q=")[1]).strip()
            return json.dumps([typed, [f"{typed} {w}" for w in ("σήμερα", "αύριο", "τώρα", "live", "νέα", "πρόγραμμα")]])
        if "marketingtools.apple.com" in url:
            return json.dumps({"feed": {"results": [{"artistName": f"Artist {i}", "name": f"Song {i}"} for i in range(40)]}})
        return None
    monkeypatch.setattr(warmup.Session, "fetch", fetch)


def test_home_sites_of_a_country_without_a_news_edition_are_its_own_papers(monkeypatch):
    """Denmark's lists are searched for, and a search for "sport" finds Norway's papers too."""
    papers = [("www.vg.no", "VG"), ("www.dagbladet.no", "Dagbladet"), ("www.nrk.no", "NRK"), ("www.aftenposten.no", "Aftenposten"), ("www.tv2.no", "TV 2"),
              ("politiken.dk", "Politiken"), ("www.dr.dk", "DR"), ("jyllands-posten.dk", "Jyllands-Posten"), ("www.bt.dk", "B.T.")]
    items = "".join(f'<item><title>Nyhed {i} - {name}</title><source url="https://{host}">{name}</source></item>' for i, (host, name) in enumerate(papers))

    async def fetch(self, url):
        return f"<rss><channel>{items}</channel></rss>" if "news.google.com" in url else None
    monkeypatch.setattr(warmup.Session, "fetch", fetch)
    assert not region.pack("DK")["news"]
    s = warmup.Session(None, {"seed": 5, "country": "DK", "lang": "da", "persona": {**warmup.persona(5, "DK", "da"), "homes": 3}})
    run(s.settle_homes())
    assert len(s.homes) == 3 and all(warmup.site_of(h["url"]).endswith(".dk") for h in s.homes), s.homes
    assert s.log[-1]["kind"] == "homes"
    # Nothing but Norway's papers in the lists: no home sites, rather than a neighbour's.
    items = "".join(f'<item><title>Nyhet {i} - {name}</title><source url="https://{host}">{name}</source></item>' for i, (host, name) in enumerate(papers[:5]))
    s = warmup.Session(None, {"seed": 6, "country": "DK", "lang": "da", "persona": {**warmup.persona(6, "DK", "da"), "homes": 3}})
    run(s.settle_homes())
    assert s.homes == [] and not any(e["kind"] == "homes" for e in s.log)


def test_two_people_of_one_country_look_up_different_things(monkeypatch):
    fake_feeds(monkeypatch)

    async def asks(seed):
        s = warmup.Session(None, {"seed": seed, "country": "GR", "lang": "el"})
        s.rng = random.Random(seed)
        s.feeds.rng = s.rng
        got = [await s.query() for _ in range(12)]
        songs = {await s.video_query() for _ in range(12)}
        return [q for q in got if q], songs
    a, a_songs = run(asks(1001))
    b, b_songs = run(asks(2002))
    assert len(a) >= 8 and len(set(a)) == len(a), "nothing twice in a session"
    assert len(set(a) & set(b)) <= len(a) // 2 and not any(region.blocked(q) for q in a + b)
    # Each keeps to their own few artists of the country's chart.
    artists = lambda songs: {q.split(" song")[0] for q in songs if q.startswith("artist")}
    assert artists(a_songs) and artists(b_songs) and artists(a_songs) != artists(b_songs)


PACK = {"name": "Bass fishing fan", "focus": 0.9, "interests": [
    {"name": "Bass fishing", "weight": 3, "searches": ["best bass lures", "lake fork fishing report", "casino bonus code"],
     "videos": ["bass fishing tips"], "sites": ["https://www.Bassmaster.com/news", "wired2fish.com", "not a site", "pornhub.com"]},
    {"name": "Formula 1", "weight": 1, "searches": ["f1 standings"], "videos": [], "sites": ["formula1.com"]},
    {"name": "Empty", "searches": [], "sites": []},
]}


def test_a_persona_pack_keeps_what_warm_up_may_use_and_drops_the_rest():
    pack = warmup.hobby_pack(PACK, skip=["formula1.com"])
    bass, f1 = pack["interests"]
    assert pack["name"] == "Bass fishing fan" and pack["focus"] == 0.9 and len(pack["interests"]) == 2, "an interest with nothing in it is left out"
    assert bass["searches"] == ["best bass lures", "lake fork fishing report"], "the filter's words never go in a search"
    assert bass["sites"] == ["bassmaster.com", "wired2fish.com"], "hosts only, no adult site, nothing that isn't a site"
    assert f1["sites"] == [] and f1["searches"] == ["f1 standings"], "a site that failed twice is skipped"
    assert warmup.hobby_pack({**PACK, "focus": 5})["focus"] == 0.9 and warmup.hobby_pack({**PACK, "focus": None})["focus"] == 0.55
    assert warmup.hobby_pack(None) is None and warmup.hobby_pack({"interests": [{"name": "x"}]}) is None


def test_a_person_with_a_persona_looks_up_and_watches_what_they_are_into(monkeypatch):
    fake_feeds(monkeypatch)
    s = warmup.Session(None, {"seed": 3, "country": "GR", "lang": "el", "pack": PACK})
    got = [run(s.query()) for _ in range(30)]
    mine = {"best bass lures", "lake fork fishing report", "f1 standings"}
    asked = [q for q in got if q]
    assert len(set(asked)) == len(asked), "nothing twice in a session"
    assert sum(q in mine or q.split(" ")[0] in ("best", "lake", "f1") for q in asked) >= 3, asked
    assert not any(region.blocked(q) for q in asked)
    s = warmup.Session(None, {"seed": 3, "country": "GR", "lang": "el", "pack": {**PACK, "focus": 0.9}})
    videos = [run(s.video_query()) for _ in range(6)]
    assert "bass fishing tips" in videos, videos
    # Without a pack, nothing of it.
    s = warmup.Session(None, {"seed": 3, "country": "GR", "lang": "el"})
    assert s.hobby is None and not s.can("hobby") and not any(run(s.query()) in mine for _ in range(10))


def test_a_persona_site_that_wont_open_is_reported_for_the_warm_up_to_leave_out():
    class Resp:
        status = 403

    class Page:
        url = "about:blank"

        async def goto(self, url, **_):
            self.url = url
            return Resp()

    s = warmup.Session(None, {"seed": 7, "country": "GR", "lang": "el", "pack": {**PACK, "interests": [PACK["interests"][1]]}})
    s.page = Page()
    assert s.can("hobby")
    run(s.interest_site())
    assert s.hobby_failed == [{"site": "formula1.com", "why": "the site refused this proxy IP (HTTP 403)"}], s.hobby_failed
    assert not s.can("hobby"), "each site once a session"


def test_a_persona_site_isnt_blamed_for_a_proxy_that_didnt_answer():
    # A rotating proxy changing its IP, or one down for a moment: two of those and the site was left out for good.
    class Page:
        url = "about:blank"

        async def goto(self, url, **_):
            raise RuntimeError(f"Page.goto: net::ERR_PROXY_CONNECTION_FAILED at {url}")

    s = warmup.Session(None, {"seed": 7, "country": "GR", "lang": "el", "pack": {**PACK, "interests": [PACK["interests"][1]]}})
    s.page = Page()

    async def no_pause(lo, hi):
        pass
    s.pause = no_pause
    run(s.interest_site())
    assert s.hobby_failed == [] and s.log[-1]["kind"] == "error"


# ---- a session in a real (hidden) browser: every bit of input is Masq's own hands ------------------

WATCH = """() => { const w = window.__w = { jumps: 0, wheel: 0, bare: 0, fake: 0, last: null, wheeled: -1e9 };
  addEventListener('pointermove', (e) => { if (!e.isTrusted) w.fake++;
    if (w.last && e.timeStamp - w.last[2] < 60 && Math.hypot(e.clientX - w.last[0], e.clientY - w.last[1]) > 450) w.jumps++;
    w.last = [e.clientX, e.clientY, e.timeStamp]; }, true);
  addEventListener('wheel', () => { w.wheel++; w.wheeled = performance.now(); }, { capture: true, passive: true });
  addEventListener('scroll', () => { if (performance.now() - w.wheeled > 1500) w.bare++; }, true); }"""


class ReadsFirst(random.Random):
    """What a visit does next is drawn by chance, and about one 16 s visit in fifty drew no reading at all: nothing
    scrolled, and the test below failed. Here the first draw is reading; chance has the rest."""
    reads = 1

    def choices(self, population, *a, **k):
        if self.reads and "read" in population:
            self.reads -= 1
            return ["read"]
        return super().choices(population, *a, **k)


@needs_browser
def test_a_session_reads_presses_and_types_with_the_hands_a_flow_uses(b, monkeypatch):
    """Warm-up used to lean on each engine's own humanizing, jump the pointer and scroll with no wheel. Now the page
    scrolls only by wheel, the pointer never jumps, and what it presses is checked first, as in a flow."""
    import browse

    monkeypatch.setattr(browse, "READ_WPM", 2300.0)      # a fast reader, so the test sees several scrolls in the time it has

    async def go():
        page = await b.ctx.new_page()
        s = warmup.Session(b.ctx, {"seed": 43210, "minutes": 3, "engine": ENGINE, "profile": b.profile,
                                   "persona": {**warmup.persona(43210), "wpm": 180, "read_fraction": 0.8, "depth": 0}})
        s.page = page
        try:
            (await s.kit())[0].rng = ReadsFirst()
            b.server.hits.clear()
            await page.goto(b.base + "/article")
            await page.evaluate(WATCH)
            took = await s.read(16)
            seen, far = await page.evaluate("window.__w"), await page.evaluate("+document.body.dataset.far || 0")
            assert 14 <= took < 28 and far > 150 and seen["wheel"] > 4, f"it read down the article with the wheel: {took:.0f} s, {far} px, {seen}"
            assert seen["bare"] == 0 and seen["jumps"] == 0 and seen["fake"] == 0, seen
            assert not {"/ad-click", "/login", "/cart", "/subscribe", "/hit/AD", "/hit/SUBMIT", "/hit/CART"} & set(b.server.hits), b.server.hits
            assert s.world.persona == __import__("hands").load_persona(None, 43210), "the profile's own hand, the one its flows use"

            await s.press(page.locator("#related"))                 # a link warm-up chose, far down the page
            await page.wait_for_url("**/terms", timeout=8000)
            await page.goto(b.base + "/consent")
            await page.wait_for_selector("#yes")
            assert await s.accept_consent() and await page.inner_text("#state") == "accepted real"
            assert s.log[-1]["kind"] == "consent"
            await page.goto(b.base + "/")
            await s.press(page.locator("#pw"), "field")
            await s.type_text("lamps and bulbs")
            assert await page.input_value("#pw") == "lamps and bulbs"
        finally:
            if s.world is not None:
                s.world.stop()
            await page.close()
    b.loop.run_until_complete(asyncio.wait_for(go(), 200))


# ---- what a session does, on a local newspaper and search engine ------------------------------------------------

NEVER = {"/ad-click", "/login", "/cart", "/subscribe", "/guide.pdf", "/casino/lamps", "/hit/AD", "/hit/SUBMIT", "/hit/CART"}


def a_session(b, page, monkeypatch, minutes=4, **habits):
    """A fast reader in Greece, on the local site: `seek` is its search engine, The Daily Lamp the paper it reads."""
    import browse

    fake_feeds(monkeypatch)
    monkeypatch.setattr(browse, "READ_WPM", 2300.0)
    monkeypatch.setitem(warmup.ENGINES, "seek", {"name": "Seek", "home": b.base + "/engine", "box": "input[name=q]", "done": ("/engine/search",),
                                                 "results": "#res a.r", "ads": ".ads", "next": "#next"})
    s = warmup.Session(b.ctx, {"seed": 43210, "minutes": minutes, "engine": ENGINE, "profile": b.profile, "country": "GR", "lang": "el",
                               "homes": [{"url": b.base + "/paper", "name": "The Daily Lamp", "topic": "nation"}],
                               "persona": {**warmup.persona(43210, "GR", "el"), "wpm": 2000, "read_fraction": 0.4, "homes": 1, "shops": [], **habits}})
    s.page, s.engines = page, ["seek"]
    b.server.hits.clear()
    return s


def finish(b, s, page):
    async def go():
        if s.world is not None:
            s.world.stop()
        for p in list(b.ctx.pages):
            if p is not page and p.url.startswith(b.base + "/story"):
                await p.close()
        await page.close()
    b.loop.run_until_complete(go())


@needs_browser
def test_a_search_opens_natural_results_only_and_is_asked_again_in_other_words(b, monkeypatch):
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch, new_tab_chance=0.0, back_chance=1.0, refine_chance=1.0, depth=0.0)
    try:
        b.loop.run_until_complete(asyncio.wait_for(s.search("lamps"), 200))
        searches = [e["detail"] for e in s.log if e["kind"] == "search"]
        assert searches[0] == "Seek: lamps" and len(searches) >= 2 and searches[1].startswith("Seek: lamps "), searches
        read = [u for u in s.visited if "/engine" not in u]
        assert len(set(searches)) == len(searches) and s.stats["searches"] == len(searches), searches
        assert len(read) >= 2 and all("/story?n=1" in u for u in read) and not any(e["kind"] == "error" for e in s.log), s.log
        assert not NEVER & set(b.server.hits), b.server.hits
        second = [e["url"] for e in s.log if e["kind"] == "search"][1]
        assert "q=lamps+" in second and "lampslamps" not in second, "the new words were typed over the old ones"
    finally:
        finish(b, s, page)


@needs_browser
def test_results_are_read_where_the_page_cannot_see_it(b, monkeypatch):
    """A page can wrap its own built-ins (el.closest, el.href, el.innerText) and see calls from no script of its own:
    Playwright's evaluate is one, with its name in the stack. Warm-up reads results in Masq's own world instead."""
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch)

    async def go():
        await page.goto(b.base + "/engine/search?q=lamps")
        got = await s.results(warmup.ENGINES["seek"])
        assert [t for _a, t in got] == ["How lamps work, a long read", "The lamp, from the first bulb to today",
                                        "Lamps and the people who made them", "Ten facts about lamps you didn't know"], got
        assert [await a.get_attribute("href") for a, _t in got][1].endswith("/story?n=12"), "each locator is the link that was read"
        assert await page.evaluate("window.__foreign") == []
    try:
        b.loop.run_until_complete(asyncio.wait_for(go(), 60))
    finally:
        finish(b, s, page)


@needs_browser
def test_an_engine_whose_page_shows_nothing_it_may_open_is_given_up_and_nothing_is_opened(b, monkeypatch):
    """An engine with a check for what a natural result looks like: when its page changes, nothing passes the check,
    so nothing is opened (never an ad), and after two such searches the session stops using it."""
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch, new_tab_chance=0.0)
    warmup.ENGINES["seek"]["keep"] = "(el) => false"
    try:
        b.loop.run_until_complete(asyncio.wait_for(s.search("lamps"), 120))
        assert s.engines == ["seek"] and s.log[-1]["detail"] == "no natural results to open", s.log
        b.loop.run_until_complete(asyncio.wait_for(s.search("desks"), 120))
        assert s.engines == [] and not s.search_ok and "showed no natural results twice" in s.log[-1]["detail"], s.log
        assert s.stats["search_refused"] == 0, "nothing refused the IP: the report isn't told it did"
        assert not [u for u in s.visited if "/engine" not in u] and not any("/story" in h for h in b.server.hits), b.server.hits
    finally:
        finish(b, s, page)


@needs_browser
def test_results_are_opened_in_tabs_of_their_own_read_and_closed(b, monkeypatch):
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch, new_tab_chance=1.0, back_chance=0.0, refine_chance=0.0, depth=0.0)
    try:
        before = len(b.ctx.pages)
        b.loop.run_until_complete(asyncio.wait_for(s.search("lamps"), 200))
        tabs = [e["url"] for e in s.log if e["kind"] == "tab"]
        assert len(tabs) == 2 and len(set(tabs)) == 2 and all("/story?n=1" in u for u in tabs), s.log
        assert len(b.ctx.pages) == before and s.page is page and "/engine/search" in page.url, "both tabs closed, back at the results"
        assert not NEVER & set(b.server.hits), b.server.hits
    finally:
        finish(b, s, page)


@needs_browser
def test_a_home_site_is_read_from_its_front_page_into_its_stories(b, monkeypatch):
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch)
    try:
        b.loop.run_until_complete(asyncio.wait_for(s.home(), 220))
        kinds = [e["kind"] for e in s.log]
        assert kinds[0] == "home" and "link" in kinds, s.log
        stories = [e["url"] for e in s.log if e["kind"] == "link"]
        assert all("/story?n=" in u for u in stories) and page.url == b.base + "/paper", (stories, page.url)
        assert not (NEVER | {"/terms"}) & set(b.server.hits), b.server.hits       # no ad, no sign-in, no link that opens a tab
        assert not s.can("home") and s.visited[0] == b.base + "/paper"
        b.loop.run_until_complete(s.home())                                        # nothing left to look at in this session
        assert [e["kind"] for e in s.log] == kinds
    finally:
        finish(b, s, page)


@needs_browser
def test_a_persona_site_is_looked_round_and_read_into(b, monkeypatch):
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch)
    host = b.base.split("://")[1]
    s.hobby = warmup.hobby_pack({"name": "Lamp collector", "interests": [{"name": "Lamps", "sites": [host]}]})
    monkeypatch.setattr(warmup.Session, "site_url", staticmethod(lambda h: b.base + "/paper"))
    try:
        b.loop.run_until_complete(asyncio.wait_for(s.interest_site(), 220))
        kinds = [e["kind"] for e in s.log]
        assert kinds[0] == "hobby" and "link" in kinds and not s.hobby_failed, s.log
        assert not NEVER & set(b.server.hits), b.server.hits
        assert not s.can("hobby") and s.visited[0] == b.base + "/paper"
    finally:
        finish(b, s, page)


@needs_browser
def test_a_reader_goes_on_to_another_page_of_the_site_and_comes_back(b, monkeypatch):
    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch, depth=1.0)

    async def go():
        await page.goto(b.base + "/story?n=1")
        await s.read(12)
    try:
        b.loop.run_until_complete(asyncio.wait_for(go(), 150))
        went = [e["url"] for e in s.log if e["kind"] == "link"]
        assert went == [b.base + "/story?n=9"] and b.server.hits.count("/story") == 2, (b.server.hits, s.log)   # the link inside the story
        assert page.url == b.base + "/story?n=1", page.url                       # and back to where it was
        assert not NEVER & set(b.server.hits) and not any(e["kind"] == "error" for e in s.log), (b.server.hits, s.log)
        # Someone who never goes deeper stays on the page.
        b.server.hits.clear()
        s.p["depth"] = 0
        b.loop.run_until_complete(asyncio.wait_for(s.read(8), 60))
        assert "/story" not in b.server.hits and [e["kind"] for e in s.log] == ["link"] and page.url == b.base + "/story?n=1"
    finally:
        finish(b, s, page)


@needs_browser
def test_a_bot_check_is_left_not_waited_on(b, monkeypatch):
    from flow import FlowError

    page = b.loop.run_until_complete(b.ctx.new_page())
    s = a_session(b, page, monkeypatch)

    async def go():
        assert await s.goto(b.base + "/check", "visit"), "a check that passes by itself is waited for"
        assert not await s.goto(b.base + "/wall", "visit") and s.stats["challenges"] == 1 and s.log[-1]["kind"] == "challenge"
        world, flow = await s.kit()
        with pytest.raises(FlowError) as e:                # met while following a link in the Browse step: no pause for a person
            await world.landed(flow)
        assert e.value.kind == "challenge"
    try:
        b.loop.run_until_complete(asyncio.wait_for(go(), 120))
    finally:
        finish(b, s, page)


@needs_browser
def test_a_recaptcha_badge_in_the_corner_is_not_a_bot_check(b):
    """An invisible reCAPTCHA (v3 too) puts its badge on every page of an ordinary site and asks nothing. Warm-up took
    the badge for a bot check: it waited 20 s, counted a check and left the site. Its challenge, once open, is one."""
    async def go():
        page = await b.ctx.new_page()
        try:
            await page.goto(b.base + "/badgeform")
            assert any("size=invisible" in f.url for f in page.frames) and await warmup.challenged(page) is None
            await page.evaluate("""() => { const f = document.createElement('iframe'); f.src = '/recaptcha/api2/bframe?k=6LeTESTKEY';
                f.style.cssText = 'width:400px;height:300px;visibility:hidden'; f.id = 'bf'; document.body.appendChild(f);
                return new Promise((done) => { f.onload = done; }); }""")
            assert await warmup.challenged(page) is None, "the challenge's frame is in the page all along, hidden"
            await page.evaluate("document.getElementById('bf').style.visibility = 'visible'")
            assert await warmup.challenged(page), "the challenge opened: a check"
            await page.goto(b.base + "/captchaform")
            assert await warmup.challenged(page), "a box to tick, in view"
        finally:
            await page.close()
    b.loop.run_until_complete(asyncio.wait_for(go(), 60))


@needs_browser
def test_a_whole_session_reports_what_it_did_and_keeps_to_the_tab_in_front(b, monkeypatch):
    page = b.loop.run_until_complete(b.ctx.new_page())
    b.loop.run_until_complete(page.goto(b.base + "/engine"))
    s = a_session(b, page, monkeypatch, minutes=2.5, new_tab_chance=0.5, back_chance=0.5, depth=0.5)
    monkeypatch.setattr(warmup, "sitting", lambda *_a: ("a morning check", {"home": 1.0, "search": 1.0}))
    went = []
    page.on("framenavigated", lambda f: f == page.main_frame and went.append(f.url))
    try:
        before = set(b.ctx.pages)
        result = b.loop.run_until_complete(asyncio.wait_for(warmup.Session.run(s), 300))
        assert len(went) >= 2, "it works in the tab in front, not a tab of its own"
        kinds = [e["kind"] for e in result["log"]]
        assert kinds[0] == "start" and kinds[-1] == "done" and "home" in kinds and "search" in kinds, kinds
        assert "GR, reads el" in result["log"][0]["detail"]
        stats = result["stats"]
        assert stats["pages"] == len(result["visited"]) >= 3 and stats["sites"] == ["127.0.0.1"] and stats["searches"] >= 1
        assert stats["refused"] == 0 and stats["challenges"] == 0 and isinstance(stats["cookies"], list)
        assert re.fullmatch(r"\d{4}-\d\d-\d\d", stats["date"]), "the day it browsed on, by the profile's own clock"
        assert result["homes"][0]["url"] == b.base + "/paper"
        assert set(b.ctx.pages) == before, "the result tabs it opened are closed, the profile's stay"
        assert not NEVER & set(b.server.hits), b.server.hits
    finally:
        finish(b, s, page)


def test_a_persona_site_that_answers_only_at_www_is_tried_there_before_it_counts_as_failing():
    tried = []

    def make(answers):
        s = warmup.Session(None, {"seed": 7, "country": "GR", "lang": "el", "pack": {**PACK, "interests": [PACK["interests"][1]]}})

        async def goto(url, kind):
            tried.append(url)
            ok, detail = answers[len(tried) - 1]
            if not ok:
                s.note("error", url, detail=detail)
            return ok

        async def look_around(*_a):
            return False
        s.goto, s.look_around = goto, look_around
        return s

    s = make([(False, "Page.goto: net::ERR_NAME_NOT_RESOLVED at https://formula1.com/"), (True, "")])
    run(s.interest_site())
    assert tried == ["https://formula1.com/", "https://www.formula1.com/"] and s.hobby_failed == []
    tried.clear()
    s = make([(False, "Page.goto: net::ERR_NAME_NOT_RESOLVED at https://formula1.com/"),
              (False, "Page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.formula1.com/")])
    run(s.interest_site())
    assert len(tried) == 2 and len(s.hobby_failed) == 1 and "www.formula1.com" in s.hobby_failed[0]["why"], "one miss, not two"
    tried.clear()
    s = make([(False, "the site refused this proxy IP (HTTP 403)")])
    run(s.interest_site())
    assert tried == ["https://formula1.com/"] and s.hobby_failed[0]["why"].endswith("(HTTP 403)"), "a refusal isn't a missing name"
