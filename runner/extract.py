"""The Scraper step's other mode: pull one value out of a page (a one-time code from an email, a price, an order
number, any text) into a variable. The finding is pure (`values`); `run_step` reads the page, again and again
while the step may wait, until the value shows."""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any

FINDS = ("all", "code", "number", "email", "link", "phone", "between", "pattern")
SOURCES = ("page", "element", "var", "url")

# Words a one-time code is written next to, in the languages sites send them in most.
CODE_WORDS = ("code", "otp", "verification", "verify", "passcode", "password", "pin", "one-time", "one time", "2fa",
              "token", "security", "login", "sign-in", "sign in", "confirm", "código", "codigo", "kod", "код",
              "验证码", "認証", "인증", "رمز")
NEAR = 120            # characters around a code its words are looked for in (on its line, or the line before)
MAX_TEXT = 2_000_000  # text read from a page, at most (a huge page is cut, not read whole every second)


class ExtractError(Exception):
    pass


def length_range(text: Any) -> tuple[int, int]:
    """"4-8" or "6" as (low, high); empty is 4-8."""
    t = str(text or "").strip()
    if not t:
        return 4, 8
    m = re.fullmatch(r"(\d{1,2})\s*(?:-|to|–)\s*(\d{1,2})|(\d{1,2})", t)
    if not m:
        raise ExtractError(f"“{t}” isn't a length. Write one number, like 6, or a range, like 4-8.")
    lo, hi = (int(m.group(1)), int(m.group(2))) if m.group(1) else (int(m.group(3)),) * 2
    lo, hi = sorted((lo, hi))
    if lo < 3 or hi > 12:
        raise ExtractError("A code's length must be between 3 and 12 characters.")
    return lo, hi


def words(text: Any) -> list[str]:
    """The words a code may be next to: the person's own (comma separated), or the usual ones."""
    own = [w.strip().lower() for w in str(text or "").split(",") if w.strip()]
    return own or list(CODE_WORDS)


def problems(p: dict) -> list[str]:
    """What stops this setup from running (the catalogue's required fields are checked by the flow)."""
    out: list[str] = []
    find = p.get("find") or "all"
    if find not in FINDS:
        out.append(f"Scraper: unknown thing to find {find!r}.")
    if (p.get("from") or "page") not in SOURCES:
        out.append(f"Scraper: unknown place to look {p.get('from')!r}.")
    if find == "code" and "{{" not in str(p.get("digits") or ""):      # from a variable: checked when it runs
        try:
            length_range(p.get("digits"))
        except ExtractError as e:
            out.append(f"Scraper: {e}")
    if find == "pattern" and "{{" not in str(p.get("pattern") or ""):
        try:
            re.compile(str(p.get("pattern") or ""))
        except re.error as e:
            out.append(f"Scraper: the pattern isn't valid ({e}).")
    return out


# ---------------------------------------------------------------------------
# Finding values in text
# ---------------------------------------------------------------------------

def _codes(text: str, lo: int, hi: int, letters: bool) -> list[tuple[int, str]]:
    """Every run of characters that could be a code, with where it starts. A code stands alone: digits that are part
    of a price, a date, a time, a phone number or a longer number are not one."""
    found: list[tuple[int, str]] = []
    if letters:
        # Capitals and digits with at least one digit (A7K2Q9); all digits counts too.
        # After a letter and a dash ("G-724093", Google's way) the part past the dash is the code, as it is without
        # letters; after a digit and a dash it is the end of a date or a range.
        for m in re.finditer(r"(?<![\w.,/:#$€£¥₹+])(?<!\d-)(?=[A-Z]*\d)[A-Z0-9]{%d,%d}(?![\w]|[\-.,/:]\w)" % (lo, hi), text):
            found.append((m.start(), m.group(0)))
    else:
        for m in re.finditer(r"(?<!\w)(?<!\d[\-.,:/])(?<![+#$€£¥₹])\d{%d,%d}(?!\w|[\-.,:/]\d)" % (lo, hi), text):
            found.append((m.start(), m.group(0)))
    # Written in two equal halves: "123 456", "123-456" (a phone's "010-7788" isn't). The halves are then one code,
    # not two: "1234 5678" is 12345678, never 1234 first.
    halves: list[tuple[int, int, str]] = []
    for m in re.finditer(r"(?<!\w)(?<![\d)][ \-.,:/])(?<![+#$€£¥₹])(\d{3,4})[ \-](\d{3,4})(?!\w|[ \-.,:/]\d)", text):
        joined = m.group(1) + m.group(2)
        if len(m.group(1)) == len(m.group(2)) and lo <= len(joined) <= hi:
            halves.append((m.start(), m.end(), joined))
    found = [(at, code) for at, code in found if not any(a <= at < b for a, b, _joined in halves)]
    found += [(a, joined) for a, _b, joined in halves]
    found.sort()
    return found


def _near(text: str, at: int, size: int, keys: list[str]) -> bool:
    """One of the words is on the code's own line, or on the line before it ("Your code is:" above the code).
    The line after belongs to something else: the next message in a mailbox list."""
    start = text.rfind("\n", 0, at) + 1
    before = text[:start].rstrip()                     # the line before, past any empty ones
    start = before.rfind("\n") + 1 if before else start
    end = text.find("\n", at + size)
    end = len(text) if end < 0 else end
    window = text[max(start, at - NEAR):min(end, at + size + NEAR)].lower()
    return any(k in window for k in keys)


# A date written with dashes or dots (2026-12-05, 05.12.2026), maybe with the hour after it: not a phone number.
_DATE = re.compile(r"(?:\d{4}([\-.])\d{1,2}\1\d{1,2}|\d{1,2}([\-.])\d{1,2}\2\d{4})(?!\d)")


def _year(code: str) -> bool:
    return len(code) == 4 and code.isdigit() and 1900 <= int(code) <= 2099


def values(text: str, find: str, p: dict) -> list[Any]:
    """What `find` finds in text, in the order it is best taken: reading order, except that codes written next to
    one of their words ("Your code is 482913") come before those that aren't."""
    text = text or ""
    if find == "all":
        t = text.strip()
        return [t] if t else []
    if find == "code":
        lo, hi = length_range(p.get("digits"))
        keys = words(p.get("near"))
        near, far, years = [], [], []
        for at, code in _codes(text, lo, hi, bool(p.get("letters"))):
            # A number like 2026 is far more often a year (© 2026) than a code: last, in case it is the only one.
            (years if _year(code) else near if _near(text, at, len(code), keys) else far).append(code)
        return near + far + years
    if find == "number":
        import scrape
        return [n for n in (scrape.number_at(text, m) for m in scrape._NUM.finditer(text)) if n is not None]
    if find == "email":
        return [m.group(0).rstrip(".") for m in re.finditer(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", text)]
    if find == "link":
        return [m.group(0).rstrip(".,;:!?") for m in re.finditer(r"https?://[^\s<>\"'()\[\]]+", text)]
    if find == "phone":
        out = []
        # A number in brackets keeps its opening one: "(555) 010-7788", not "555) 010-7788".
        for m in re.finditer(r"(?<![\w+(])(?:\+|\()?\d[\d\s().\-]{5,}\d(?!\w)", text):
            raw = m.group(0).strip()
            if raw.startswith("(") and ")" not in raw:
                raw = raw[1:]                       # "(555 010 7788": that bracket isn't the number's
            if 7 <= sum(c.isdigit() for c in raw) <= 15 and not _DATE.match(raw.lstrip("(")):
                out.append(raw)
        return out
    if find == "between":
        after, before = str(p.get("after") or ""), str(p.get("before") or "")
        if not after:
            return []
        # Each start looked for once, then the nearest end after it: one regex for both read the rest of the text again
        # from every start when there is no end, which on a long page with the start in it often took minutes.
        start_rx = re.compile(re.escape(after), re.I)
        end_rx = re.compile(re.escape(before), re.I) if before else re.compile(r"\n|$")
        out, at = [], 0
        while (m := start_rx.search(text, at)) and (e := end_rx.search(text, m.end())):
            v = text[m.end():e.start()].strip()
            if v:
                out.append(v)
            at = max(e.end(), m.end())
        return out
    if find == "pattern":
        try:
            rx = re.compile(str(p.get("pattern") or ""), re.S)
        except re.error as e:
            raise ExtractError(f"The pattern isn't valid ({e}).")
        out = []
        for m in rx.finditer(text):
            v = m.group(1) if rx.groups else m.group(0)
            if v:
                out.append(v)
        return out
    raise ExtractError(f"Unknown thing to find {find!r}.")


def choose(found: list[Any], which: str) -> Any:
    if which == "all":
        return found
    if not found:
        return None
    return found[-1] if which == "last" else found[0]


WHAT = {"all": "the text", "code": "a code", "number": "a number", "email": "an email address", "link": "a web address",
        "phone": "a phone number", "between": "the text between those words", "pattern": "a match for the pattern"}
NONE = {"all": "no text", "code": "no code", "number": "no number", "email": "no email address", "link": "no web address",
        "phone": "no phone number", "between": "nothing between those words", "pattern": "no match for the pattern"}


# ---------------------------------------------------------------------------
# Reading the page
# ---------------------------------------------------------------------------

async def _page_text(page: Any) -> str:
    """The text the page shows, with the text of the frames in it (a webmail's message is often in one)."""
    from dom import RAW

    parts: list[str] = []
    for frame in page.frames[:30]:
        try:
            body = frame.locator("body")
            if await RAW["count"](body):
                parts.append(await RAW["inner_text"](body, timeout=3000))
        except Exception:
            continue                          # a frame that went away or never loaded
        if sum(len(x) for x in parts) > MAX_TEXT:
            break
    return "\n\n".join(parts)[:MAX_TEXT]


async def _element_text(page: Any, p: dict) -> str | None:
    """The element's text (or value, attribute, HTML); None while it isn't on the page."""
    import dom as domlib
    from dom import RAW
    from flow import FlowError, to_text

    try:
        loc, _info = await domlib.resolve(page, p.get("target"))
    except ValueError as e:
        raise FlowError("value", str(e))
    if loc is None:
        return None
    take = p.get("take") or "text"
    try:
        if take == "attr":
            v = await RAW["get_attribute"](loc, to_text(p.get("attr")).strip(), timeout=3000)
        elif take == "html":
            v = await RAW["inner_html"](loc, timeout=3000)
        elif take == "value":
            try:
                v = await RAW["input_value"](loc, timeout=3000)
            except Exception:
                v = await RAW["inner_text"](loc, timeout=3000)
        else:
            v = await RAW["inner_text"](loc, timeout=3000)
    except Exception:
        return None                           # it went away between finding it and reading it: look again
    return str(v or "")[:MAX_TEXT]


async def run_step(run: Any, w: Any, p: dict) -> None:
    from flow import FlowError, to_text

    source, find, which = p.get("from") or "page", p.get("find") or "all", p.get("which") or "first"
    into = str(p.get("into") or "")
    found_problems = problems(p)
    if found_problems:
        raise FlowError("value", found_problems[0].removeprefix("Scraper: "))
    wait = run.seconds(p.get("look") or "", 0.0)
    every = run.seconds(p.get("reload") or "", 0.0) if source in ("page", "element") else 0.0
    started = time.monotonic()
    reload_at = started + every if every else None
    where = {"page": "on the page", "element": "in the element", "var": "in the text", "url": "in the page address"}[source]
    found: list[Any] = []
    while True:
        page = w.page
        if source == "var":
            v = p.get("text")
            text: str | None = v if isinstance(v, str) else to_text(v)
        elif source == "url":
            text = page.url
        elif source == "element":
            text = await _element_text(page, p)
        else:
            text = await _page_text(page)
        try:
            found = values(text or "", find, p) if text is not None else []
        except ExtractError as e:
            raise FlowError("value", str(e))
        if found or source == "var" or time.monotonic() - started >= wait:
            break
        if reload_at is not None and time.monotonic() >= reload_at:
            try:
                await run.until(page.reload(wait_until="domcontentloaded", timeout=30_000))
            except asyncio.CancelledError:
                raise
            except Exception as e:
                if type(e).__name__ in ("Stopped", "FlowError"):
                    raise
                run.log(f"Couldn't reload the page while waiting: {str(e).splitlines()[0] if str(e) else type(e).__name__}", "warn")
            reload_at = time.monotonic() + every
        await run.sleep(min(1.0, max(0.1, wait - (time.monotonic() - started))))
    value = choose(found, which)
    if value is None or value == []:
        missing = f"Found {NONE[find]} {where}" + (f" in {wait:g} seconds" if wait else "") + "."
        if source == "element" and text is None:
            missing = "The element isn't on the page" + (f" (waited {wait:g} seconds)" if wait else "") + "."
        if (p.get("missing") or "fail") == "empty":
            run.log(missing + f" {into} is left empty.", "warn")
            run.set_var(into, [] if which == "all" else None)
            return
        raise FlowError("not_found", missing)
    if which == "all":
        run.log(f"Found {len(found)} {where}; saved the list in {into}.")
    else:
        run.log(f"Found {WHAT[find]} {where}" + (f" after {time.monotonic() - started:.0f} s" if time.monotonic() - started >= 2 else "") + f"; saved it in {into}.")
    run.set_var(into, value)
