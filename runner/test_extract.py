import asyncio
import types

import pytest

import extract
import flow
import scrape


def v(text, find, **p):
    return extract.values(text, find, p)


def test_a_code_in_an_email_is_found_and_dates_prices_phones_and_order_numbers_are_not():
    mail = ("Order #448812 shipped 12/05/2026 for $1299. Call +1 (555) 010-7788.\n"
            "Your verification code is 482913. It expires in 10 minutes.")
    assert v(mail, "code") == ["482913"]
    assert v("Use 4829 13 to sign in", "code", digits="6") == []
    assert v("G-724093 is your Google verification code.", "code") == ["724093"]
    assert v("Your code: 123 456", "code", digits="6") == ["123456"], "a code written in two halves"
    assert v("© 2026 Example. Code 5531", "code") == ["5531", "2026"], "a year comes last, after any real code"


def test_codes_next_to_their_words_come_first_then_reading_order():
    inbox = "Invoice 88123344 attached\nYour login code is 551234\nOlder: your login code is 990011"
    assert v(inbox, "code") == ["551234", "990011", "88123344"]
    assert extract.choose(v(inbox, "code"), "first") == "551234"
    assert extract.choose(v(inbox, "code"), "last") == "88123344"
    assert v("ref 77881\nclave 4455", "code", near="clave") == ["4455", "77881"]


def test_codes_with_letters_need_a_digit_and_capitals():
    assert v("Your code is A7K2Q9. VERIFY now", "code", letters=True, digits="6") == ["A7K2Q9"]
    assert v("Your code is A7K2Q9", "code", digits="6") == [], "without letters a mixed code isn't one"


def test_other_finds():
    assert v("Total: $1,299.99 (save 10%)", "number") == [1299.99, 10]
    assert v("Write to ann.lee+x@mail.example.com.", "email") == ["ann.lee+x@mail.example.com"]
    assert v("Confirm: https://ex.com/c?t=ab12&u=1. Thanks", "link") == ["https://ex.com/c?t=ab12&u=1"]
    assert v("Call +44 20 7946 0958 today, room 12", "phone") == ["+44 20 7946 0958"]
    assert v("Your PIN is: 7788\nBye", "between", after="pin is:") == ["7788"]
    assert v("id=[a1] id=[b2]", "between", after="[", before="]") == ["a1", "b2"]
    assert v("Code:A1; code:B2;", "between", after="CODE:", before=";") == ["A1", "B2"]
    # A long page full of the start and without the end takes no time (it once read the rest from every start).
    import time
    started = time.monotonic()
    assert v("[" * 200_000, "between", after="[", before="]") == []
    assert time.monotonic() - started < 1
    assert v("Order A-1234 and A-99", "pattern", pattern=r"A-(\d+)") == ["1234", "99"]
    assert v("  hello  ", "all") == ["hello"] and v("   ", "all") == []
    with pytest.raises(extract.ExtractError):
        v("x", "pattern", pattern="(")


def test_lengths_and_problems():
    assert extract.length_range("") == (4, 8) and extract.length_range("6") == (6, 6) and extract.length_range("8-5") == (5, 8)
    with pytest.raises(extract.ExtractError):
        extract.length_range("six")
    assert extract.problems({"mode": "value", "find": "code", "digits": "x"})
    assert extract.problems({"mode": "value", "find": "pattern", "pattern": "("})
    assert not extract.problems({"mode": "value", "find": "pattern", "pattern": "{{ p }}"}), "a pattern from a variable is checked when it runs"
    assert scrape.problems({"mode": "value", "find": "code"}) == [], "a value needs no addresses or fields"
    assert not extract.problems({"find": "code", "digits": "{{ n }}"})


def test_the_page_open_now_needs_no_addresses_and_no_files_need_no_readable_format():
    assert not any("address" in m for m in scrape.problems({"source": "here", "fields": [{"name": "a", "sel": "h1"}]}))
    assert scrape.problems({"fields": [{"name": "a", "sel": "h1"}]}) == ["Add at least one address to scrape."]
    s = scrape.spec_of({"output": {"save": False, "exists": "add", "formats": ["md"]}, "source": "here", "fields": [{"name": "a"}]})
    assert s["output"]["save"] is False and s["source"] == "here"
    assert not scrape.problems({"source": "here", "fields": [{"name": "a"}], "output": {"save": False, "exists": "add", "formats": ["md"]}})
    assert scrape.spec_of({})["source"] == "urls" and scrape.spec_of({})["output"]["save"] is True, "a scraper made before keeps working"


def test_the_flow_check_reads_each_mode_and_knows_its_variables():
    def step(**p):
        return {"id": "s", "type": "scrape", "p": p}
    got = flow.check({"steps": [step(mode="value", find="code"), {"id": "l", "type": "log", "p": {"message": "{{ scraped }}"}}]})
    assert any("Save into variable is empty" in m["message"] for m in got)
    assert any("no variable called scraped" in m["message"] for m in got), "pulling a value doesn't make the rows variable"
    got = flow.check({"steps": [step(source="here", rows_into="items", fields=[{"name": "a", "sel": "h1"}]),
                                {"id": "l", "type": "log", "p": {"message": "{{ items }} {{ scrape.rows }}"}}]})
    assert got == []


class _Run:
    def __init__(self):
        self.vars, self.logs = {}, []

    def seconds(self, v, default=0.0):
        return float(v) if v not in (None, "") else default

    def set_var(self, k, value):
        self.vars[k] = value

    def log(self, message, level="info"):
        self.logs.append((level, message))

    async def sleep(self, s):
        await asyncio.sleep(0)

    async def until(self, work, limit=True):
        return await work


def test_a_value_from_text_is_saved_and_a_missing_one_fails_or_is_left_empty():
    w = types.SimpleNamespace(page=types.SimpleNamespace(url="https://ex.com/cb?code=XY"))
    run = _Run()
    asyncio.run(extract.run_step(run, w, {"from": "var", "text": "Your code is 482913", "find": "code", "into": "otp"}))
    assert run.vars["otp"] == "482913"
    asyncio.run(extract.run_step(run, w, {"from": "url", "find": "between", "after": "code=", "into": "c"}))
    assert run.vars["c"] == "XY"
    with pytest.raises(flow.FlowError) as e:
        asyncio.run(extract.run_step(run, w, {"from": "var", "text": "nothing here", "find": "code", "into": "otp"}))
    assert e.value.kind == "not_found" and "no code" in str(e.value.message)
    asyncio.run(extract.run_step(run, w, {"from": "var", "text": "nothing", "find": "email", "into": "m", "which": "all", "missing": "empty"}))
    assert run.vars["m"] == []


# ---- fixes from the 2026-12-04 review -------------------------------------------------------

def test_a_code_in_two_spaced_groups_is_one_code():
    assert v("Your code is 1234 5678", "code") == ["12345678"], "not 1234 first"
    assert v("Your code: 123 456", "code") == ["123456"]
    assert v("Your code is 1234 5678", "code", digits="4") == ["1234", "5678"], "too long joined: the groups are their own"


def test_a_code_after_a_letter_and_a_dash_is_found_with_letters_on():
    assert v("G-724093 is your Google verification code.", "code", letters=True) == ["724093"]
    assert v("Your code is A7K2Q9. VERIFY now", "code", letters=True, digits="6") == ["A7K2Q9"]
    assert v("Shipped 2026-12-05, code 4417", "code", letters=True) == ["4417"], "a date's last part isn't a code"


def test_phone_numbers_keep_their_brackets_and_dates_are_not_phones():
    assert v("Call (555) 010-7788 today", "phone") == ["(555) 010-7788"]
    assert v("Call +1 (555) 010-7788.", "phone") == ["+1 (555) 010-7788"]
    assert v("Sent 2026-12-05 10:30, or 05.12.2026", "phone") == []
    assert v("On 2026-12-05 call 0049 30 1234567", "phone") == ["0049 30 1234567"]
