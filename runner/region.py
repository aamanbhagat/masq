"""Where a profile lives, for warm-up: its country's pack (languages, search engines, weekend, cities, shops; built by
scripts/build-regions.py into regions.json) and the live local lists a session browses from: the country's news by
topic, its music chart, what it reads on Wikipedia, its trending searches, and a search engine's own suggestions.

Everything here is pure or takes a `fetch(url) -> text | None`: the session gives it one that goes out through the
profile's proxy with no cookies (see warmup.Session.fetch).
"""
from __future__ import annotations

import json
import random
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import quote, urlparse
from xml.etree import ElementTree

_PACK: dict | None = None


def data() -> dict:
    global _PACK
    if _PACK is None:
        _PACK = json.loads((Path(__file__).resolve().parent / "regions.json").read_text("utf-8"))
    return _PACK


# ---------------------------------------------------------------------------
# The country
# ---------------------------------------------------------------------------

def lang_of(locale: str | None) -> str:
    """'el' from 'el-GR'. English when there is none."""
    m = re.match(r"^([a-z]{2,3})\b", (locale or "").strip().lower())
    return m.group(1) if m else "en"


def exit_country(ip: str | None) -> str | None:
    """The country an exit IP lies in, from the database the engines already keep; None when it can't be told."""
    if not ip:
        return None
    try:
        import geoip2.database
        from cloakbrowser.geoip import _ensure_geoip_db

        db = _ensure_geoip_db()
        if not db:
            return None
        with geoip2.database.Reader(str(db)) as reader:
            return reader.city(ip).country.iso_code
    except Exception:
        return None


def country_of(tz: str | None, locale: str | None) -> str:
    """The country a profile lives in when its exit IP wasn't looked up: where its time zone lies, else its
    language's region. The time zone comes first: 'en-US' on a profile set to Athens time is a visitor's browser."""
    by_zone = data()["zones"].get(tz or "")
    if by_zone:
        return by_zone
    m = re.match(r"^[a-z]{2,3}(?:[-_][A-Za-z]{4})?[-_]([A-Za-z]{2})\b", (locale or "").strip())     # zh-TW, and zh-Hant-TW
    return m.group(1).upper() if m else "US"


def pack(country: str) -> dict:
    """What is known of a country, with the defaults filled in. A country not in the list reads English and searches
    as most of the world does: it gets its own trends, music and Wikipedia all the same, never another country's."""
    d = data()
    c = d["countries"].get((country or "").upper()) or {}
    return {"langs": c.get("langs") or [["en", 1.0]], "engines": c.get("engines") or d["default_engines"],
            "weekend": c.get("weekend") or [5, 6], "news": c.get("news") or {}, "music": bool(c.get("music")),
            "cities": c.get("cities") or [], "shops": c.get("shops") or [], "known": bool(c)}


def phrases(lang: str, country: str) -> dict:
    """The everyday words of a language, as this country says them."""
    p = data()["phrases"]
    return {**(p.get(lang) or {}), **(p.get(f"{lang}-{(country or '').upper()}") or {})}


def topic_word(lang: str, topic: str) -> str | None:
    return (data()["topics"].get(lang) or {}).get(topic)


# ---------------------------------------------------------------------------
# What warm-up never goes near
# ---------------------------------------------------------------------------

# Adult and gambling, by word (in a search, a headline, an article's name) and by address. Wide on purpose: leaving
# out a harmless page costs nothing.
_WORDS = (r"porn|xxx|\bsex\b|sexy|xhamster|xvideos|xnxx|pornhub|onlyfans|escort|hentai|erotic|"
          r"casino|kasino|kazino|казино|καζίνο|poker|покер|\bslots?\b|roulette|рулетк|jackpot|\blott?o\b|lottery|"
          r"betting|sportsbook|bookmaker|букмекер|ставки на|στοίχημα|stoixima|bahis|iddaa|apuestas|scommesse|sportwetten|"
          r"pariuri|zakłady bukmacher|paris sportifs|jocuri de noroc|"
          r"1xbet|bet365|betano|betfair|bwin|unibet|novibet|stoiximan|pamestoixima|betway|sportingbet|888sport|888casino|"
          r"williamhill|william hill|ladbrokes|paddy ?power|draftkings|fanduel|pokerstars|melbet|mostbet|parimatch|pin-up|"
          r"1win|22bet|betsson|tipico|bet-at-home|interwetten|superbet|fortuna|winamax|betclic|sisal|snai|lottomatica|"
          r"torrent|warez")
BLOCKED = re.compile(_WORDS, re.I)
# In an address "bet" counts only as a word of its own or at a name's end (novibet.gr, bet365.com), not inside one.
BLOCKED_HOST = re.compile(r"(^|[.-])bet|bet\d*(\.|-|$)|casino|kasino|poker|porn|sex|xxx|slots|lotto|loto\b", re.I)
# Sites that are an account or nothing: a bank's pages, and the places Google News lists that aren't a paper.
NOT_A_HOME = re.compile(r"(^|\.)(youtube|facebook|instagram|x|twitter|tiktok|t|telegram|linkedin|pinterest|whatsapp|apple|google|"
                        r"msn|reddit|wikipedia|amazon|spotify)\.[a-z.]+$|bank|banca|banco|banque", re.I)


def blocked(text: str | None) -> bool:
    return bool(text and BLOCKED.search(text))


def blocked_url(url: str | None) -> bool:
    if not url:
        return False
    u = urlparse(url if "://" in url else "https://" + url)
    host = (u.hostname or "").removeprefix("www.")
    return bool(BLOCKED_HOST.search(host) or BLOCKED.search(host) or BLOCKED.search(u.path))


# ---------------------------------------------------------------------------
# Reading the lists (pure)
# ---------------------------------------------------------------------------

def parse_trends(xml: str | None) -> list[str]:
    try:
        items = ElementTree.fromstring(xml or "").findall("./channel/item/title")
    except ElementTree.ParseError:
        return []
    return [t for t in ((i.text or "").strip() for i in items) if t and not blocked(t)]


def parse_news(xml: str | None) -> list[dict]:
    """Google News: each headline with the paper that ran it: {"title", "source", "url" (the paper's own address)}."""
    try:
        items = ElementTree.fromstring(xml or "").findall("./channel/item")
    except ElementTree.ParseError:
        return []
    out = []
    for it in items:
        src = it.find("source")
        title, name, url = (it.findtext("title") or "").strip(), ((src.text if src is not None else "") or "").strip(), (src.get("url") if src is not None else "") or ""
        if name and title.endswith(" - " + name):
            title = title[: -len(name) - 3].strip()
        if title and url.startswith("http") and not blocked(title) and not blocked(name) and not blocked_url(url):
            out.append({"title": title, "source": name, "url": url.rstrip("/")})
    return out


def parse_wiki_top(raw: str | None, langs: list[str]) -> list[dict]:
    """Wikipedia's most-read articles in a country, in the languages this person reads."""
    try:
        arts = json.loads(raw or "{}")["items"][0]["articles"]
    except (ValueError, KeyError, IndexError, TypeError):
        return []
    out = []
    for a in arts:
        project, title = str(a.get("project") or ""), str(a.get("article") or "")
        lang = project.split(".")[0]
        if not project.endswith(".wikipedia") or lang not in langs or ":" in title or title in ("Main_Page", "-") or blocked(title):
            continue
        out.append({"title": title.replace("_", " "), "url": f"https://{project}.org/wiki/{quote(title, safe='()_,')}", "lang": lang})
    return out


def parse_wiki_featured(raw: str | None, lang: str) -> list[dict]:
    """A language edition's own most-read list: the fallback where a country's list is short."""
    try:
        arts = (json.loads(raw or "{}").get("mostread") or {}).get("articles") or []
    except ValueError:
        return []
    out = []
    for a in arts:
        url = ((a.get("content_urls") or {}).get("desktop") or {}).get("page")
        title = a.get("normalizedtitle") or a.get("title") or ""
        if url and ":" not in (a.get("title") or ":") and not blocked(title):
            out.append({"title": title, "url": url, "lang": lang})
    return out


def parse_music(raw: str | None) -> list[dict]:
    try:
        results = json.loads(raw or "{}")["feed"]["results"]
    except (ValueError, KeyError, TypeError):
        return []
    out = []
    for r in results:
        artist, song = str(r.get("artistName") or "").strip(), str(r.get("name") or "").strip()
        song = re.sub(r"\s*[\(\[].*?[\)\]]", "", song).strip()            # "(feat. …)", "[Tamil]"
        if artist and song and not blocked(artist + " " + song):
            out.append({"artist": artist.split(",")[0].split("&")[0].strip(), "song": song})
    return out


def parse_suggest(raw: str | None) -> list[str]:
    """A search engine's suggestions: ["typed", ["suggestion", …], …] from Google, Bing and DuckDuckGo alike."""
    try:
        got = json.loads(raw or "[]")
    except ValueError:
        return []
    if not (isinstance(got, list) and len(got) > 1 and isinstance(got[1], list)):
        return []
    return [s.strip() for s in got[1] if isinstance(s, str) and 2 < len(s.strip()) <= 60 and not blocked(s) and "http" not in s]


_LABEL = re.compile(r"^[A-ZΑ-ΩА-Я0-9 ]{2,9}$")       # LIVE, VIDEO, ΤΩΡΑ: a label in front of a headline, not its subject


def headline_query(title: str, rng: random.Random) -> str:
    """What someone who saw this headline types to find the story: its subject when the headline names one first
    ("Panathinaikos: the twelve for…"), else its first few words. Typed as people type: no capitals, no quote marks."""
    t = re.sub(r"[\"“”„«»‘’']", "", title).strip()
    parts = [p.strip() for p in re.split(r"\s*[:|–—]\s+|\s+-\s+", t) if p.strip()]
    while len(parts) > 1 and _LABEL.match(parts[0]):
        parts = parts[1:]
    head = parts[0] if parts else t
    words = head.split()
    if len(parts) > 1 and 1 <= len(words) <= 4 and len(head) >= 3:
        q = head
    elif len(words) >= 3:
        q = " ".join(words[: rng.randint(3, 5)])
    else:                                              # a script without spaces: its first run of characters
        q = head[: rng.randint(6, 12)] if len(words) <= 1 and len(head) > 12 else head
    return q.strip(" ,.;!?…").lower()


def pick_homes(pools: dict[str, list[dict]], n: int, seed: int, own: str | None = None) -> list[dict]:
    """The few local sites this person keeps going back to: papers from the sections they follow, the ones that
    run the most stories likeliest. The same person gets the same sites from the same lists. `own`: the country's
    own ending (".dk"), for lists that were searched for, which hold shops and town halls beside the papers and may
    hold other countries' sites: only sites that carry it and ran more than one story are chosen, and fewer of
    them (or none) rather than a neighbour's."""
    count: Counter = Counter()
    info: dict[str, dict] = {}
    for topic, items in pools.items():
        for it in items:
            host = (urlparse(it["url"]).hostname or "").removeprefix("www.")
            if not host or NOT_A_HOME.search(host) or blocked_url(it["url"]):
                continue
            count[host] += 1
            info.setdefault(host, {"url": it["url"], "name": it["source"] or host, "topic": topic})
    hosts = sorted(h for h in count if not own or (h.endswith(own) and count[h] > 1))
    rng, out = random.Random(f"masq-homes-{seed}"), []
    while hosts and len(out) < n:
        host = rng.choices(hosts, [count[h] ** 0.7 for h in hosts])[0]
        hosts.remove(host)
        out.append(info[host])
    return out


# ---------------------------------------------------------------------------
# Fetching them
# ---------------------------------------------------------------------------

NEWS_SECTIONS = {"nation": "NATION", "world": "WORLD", "business": "BUSINESS", "technology": "TECHNOLOGY",
                 "entertainment": "ENTERTAINMENT", "sports": "SPORTS", "science": "SCIENCE", "health": "HEALTH"}
# How Google News names a language when it is asked to search in it, where that isn't the bare code.
NEWS_FORMS = {"es": "es-419", "pt": "pt-150", "zh": "zh-Hant", "tl": "fil"}
# Countries with no web of their own to search by its ending (checked 2026-12-05): the rest of the world uses the
# ending for other things (.to for short links, .vc for funds, .la for Los Angeles), or next to nothing is under it.
NO_OWN_WEB = {"AG", "BZ", "LA", "SO", "TC", "TO", "VC", "VG", "WS", "ER", "XK"}
ENOUGH_NEWS = 10                                        # stories; with fewer, the next way of asking is tried too
Fetch = Callable[[str], Awaitable[Optional[str]]]


class Feeds:
    """One session's view of what its country is reading, hearing and searching for. Each list is fetched once, when
    first asked for; one that can't be had is empty and is named in `thin`."""

    def __init__(self, fetch: Fetch, country: str, langs: list[str], rng: random.Random | None = None):
        self.fetch, self.country, self.langs = fetch, (country or "US").upper(), langs or ["en"]
        self.pack = pack(self.country)
        self.rng = rng or random.Random()
        self.cache: dict[Any, list] = {}
        self.thin: list[str] = []

    async def _once(self, key: Any, work: Callable[[], Awaitable[list]], name: str) -> list:
        if key not in self.cache:
            try:
                self.cache[key] = await work()
            except Exception:
                self.cache[key] = []
            if not self.cache[key] and name not in self.thin:
                self.thin.append(name)
        return self.cache[key]

    def news_url(self, topic: str, lang: str) -> str | None:
        """The country's own news section, where Google News has an edition for it."""
        edition = self.pack["news"].get(lang)
        if not edition:
            return None
        hl = edition.split(":", 1)[1]
        return f"https://news.google.com/rss/headlines/section/topic/{NEWS_SECTIONS[topic]}?hl={hl}&gl={self.country}&ceid={self.country}:{hl}"

    def news_searches(self, topic: str, lang: str) -> list[str]:
        """What is asked where Google News has no edition for the country: the news on sites under the country's own
        ending (".dk"), first for the section's word and then for anything (the word finds nothing in some countries,
        and some languages have no word here). The few countries with no web of their own to search are asked for
        the word with one of their cities instead, which finds other countries' papers too."""
        hl, word, cities, end = NEWS_FORMS.get(lang, lang), topic_word(lang, topic), self.pack["cities"], self.country.lower()
        if self.country in NO_OWN_WEB:
            asked = [f"{word} {self.rng.choice(cities)} when:3d"] if word and cities else []
        else:
            asked = ([f"{word} site:{end} when:7d"] if word else []) + [f"site:{end} when:7d"] if self.pack["known"] else []
        return [f"https://news.google.com/rss/search?q={quote(q)}&hl={hl}&gl={self.country}&ceid={self.country}:{hl}" for q in asked]

    async def news(self, topic: str, lang: str | None = None) -> list[dict]:
        lang = lang or self.langs[0]

        async def work() -> list:
            url, best = self.news_url(topic, lang), []
            for ask in [url] if url else self.news_searches(topic, lang):
                best = max(best, parse_news(await self.fetch(ask)), key=len)
                if len(best) >= ENOUGH_NEWS:
                    break
            return best
        return await self._once(("news", topic, lang), work, f"{topic} news")

    async def trends(self) -> list[str]:
        async def work() -> list:
            return parse_trends(await self.fetch(f"https://trends.google.com/trending/rss?geo={self.country}"))
        return await self._once("trends", work, "trending searches")

    async def wiki(self) -> list[dict]:
        async def work() -> list:
            got: list[dict] = []
            for back in (2, 3):                        # the newest day isn't counted yet
                day = (datetime.now(timezone.utc) - timedelta(days=back)).strftime("%Y/%m/%d")
                got = parse_wiki_top(await self.fetch(f"https://wikimedia.org/api/rest_v1/metrics/pageviews/top-per-country/{self.country}/all-access/{day}"), self.langs)
                if got:
                    break
            if len(got) < 15:                          # a small country's list is short: its language's own list fills in
                day = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y/%m/%d")
                lang = self.langs[0]
                more = parse_wiki_featured(await self.fetch(f"https://{lang}.wikipedia.org/api/rest_v1/feed/featured/{day}"), lang)
                got += [a for a in more if a["url"] not in {g["url"] for g in got}]
            return got
        return await self._once("wiki", work, "Wikipedia's most read")

    async def music(self) -> list[dict]:
        async def work() -> list:
            if not self.pack["music"]:
                return []
            return parse_music(await self.fetch(f"https://rss.marketingtools.apple.com/api/v2/{self.country.lower()}/music/most-played/100/songs.json"))
        return await self._once("music", work, "the music chart")

    async def suggest(self, typed: str, lang: str | None = None) -> list[str]:
        """What a search engine offers to finish `typed` with, here: what people in this country really search."""
        lang, q = lang or self.langs[0], quote(typed)

        async def work() -> list:
            for url in (f"https://www.google.com/complete/search?client=chrome&ie=UTF-8&oe=UTF-8&hl={lang}&gl={self.country.lower()}&q={q}",
                        f"https://duckduckgo.com/ac/?type=list&kl={self.country.lower()}-{lang}&q={q}"):
                got = parse_suggest(await self.fetch(url))
                if got:
                    return got
            return []
        key = ("suggest", typed, lang)
        if key not in self.cache:                      # an empty answer here isn't a thin list: many words have none
            try:
                self.cache[key] = await work()
            except Exception:
                self.cache[key] = []
        return self.cache[key]
