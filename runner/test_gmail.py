"""Keeping a Gmail account in use: where Google's pages say the account stands (pure), how much a visit does as the
warm-up goes on, then the real thing in a hidden browser against the test site's Gmail, whose inbox holds
everything a visit must never set off."""
import pytest

import gmail
import social
import warmup
from test_actions import ok, st, b  # noqa: F401  (b is the shared browser fixture)
from test_actions import pytestmark  # noqa: F401

# Each reports itself to the test server when set off: Compose, a row's tick box or star, Archive, Delete, Reply,
# Forward, the sponsored row, a key, the link in a mail.
FORBIDDEN = {f"/hit/{t}" for t in ("TICK", "STAR", "ARCHIVE", "DELETE", "COMPOSE", "REPLY", "FORWARD", "AD", "KEY")} | {"/gmail/link"}


@pytest.mark.parametrize("url, state", [
    ("https://mail.google.com/mail/u/0/#inbox", "ok"),
    ("https://mail.google.com/mail/u/0/#inbox/FMfcgzQXJ", "ok"),
    ("https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fmail.google.com", "signed_out"),
    ("https://accounts.google.com/ServiceLogin?service=mail", "signed_out"),
    ("https://accounts.google.com/AccountChooser?continue=x", "signed_out"),
    ("https://workspace.google.com/intl/en/gmail/", "signed_out"),
    ("https://www.google.com/gmail/about/", "signed_out"),
    ("https://accounts.google.com/v3/signin/challenge/pwd?TL=x", "check"),
    ("https://accounts.google.com/signin/v2/challenge/selection", "check"),
    ("https://accounts.google.com/speedbump/idvreenable", "check"),
    ("https://gds.google.com/web/recoveryoptions", "check"),
    ("https://myaccount.google.com/interstitials/birthday", "check"),
    ("https://accounts.google.com/signin/v2/disabled/explanation?flowName=x", "disabled"),
    ("https://accounts.google.com/v3/signin/disabled", "disabled"),
    ("https://example.com/", "signed_out"),
])
def test_where_googles_pages_say_the_account_stands(url, state):
    assert gmail.judge(gmail.SITE, url)[0] == state


def test_a_new_account_is_opened_briefly_at_first_and_more_from_the_second_week():
    assert gmail.minutes(1, False)[1] <= 3 < gmail.minutes(10, False)[1]
    assert gmail.mails(1, False)[1] <= 2 < gmail.mails(10, False)[1]
    assert gmail.minutes(30, True)[1] <= gmail.minutes(10, False)[1]


def test_gmail_is_its_own_visit_in_a_session_not_one_of_the_social_feeds():
    s = warmup.Session(None, {"seed": 7, "socials": ["gmail", "youtube"]})
    assert s.gmail and s.socials == ["youtube"]
    assert social.site_of("gmail") is gmail.SITE


def test_gmail_is_opened_only_on_the_network_the_session_began_on(monkeypatch):
    """An exit IP that can't be read may be a new network: Gmail isn't opened. One that changed ends the session."""
    import asyncio
    import time

    async def never(*_a, **_k):
        raise AssertionError("Gmail was opened")
    monkeypatch.setattr(gmail, "visit", never)
    for start, now, ends in [(None, "1.2.3.4", False), ("1.2.3.4", None, False), ("1.2.3.4", "5.6.7.8", True)]:
        s = warmup.Session(None, {"seed": 7, "socials": ["gmail"], "day": 5})
        s.deadline = time.monotonic() + 600
        s.ip = start

        async def exit_ip(now=now):
            return now
        s.exit_ip = exit_ip
        asyncio.run(s.gmail_visit())
        assert s.log[-1]["kind"] == "ip" and s.gmail_done["state"] == "skipped", s.log
        assert (s.left() <= 0) == ends, (start, now)


@pytest.fixture()
def site(b):
    """The test site's Gmail as a site Masq knows, for the step's "site"."""
    social.SITES["testmail"] = {**gmail.SITE, "name": "Testmail", "home": b.base + "/gmail/#inbox", "hosts": ("127.0.0.1",),
                                "disabled": r"^127\.0\.0\.1/gmail/disabled", "out": r"^127\.0\.0\.1/social/login",
                                "check": r"^127\.0\.0\.1/social/checkpoint"}
    yield social.SITES["testmail"]
    social.SITES.pop("testmail", None)


def test_a_visit_reads_mail_and_goes_back_to_the_inbox_and_never_touches_anything_else(b, site):
    b.server.hits.clear()
    result, values, events = b.run([st("social", site="testmail", seconds="70"), st("js", code="return location.hash", into="at")])
    ok(result)
    hits = list(b.server.hits)
    assert any(h.startswith("/hit/OPENED") for h in hits), f"a mail was opened: {hits}"
    assert not FORBIDDEN & set(hits), hits
    assert values["at"] == "#inbox", "and it went back to the inbox"
    assert any("Warmed up Testmail" in str(e.get("message", "")) and "read" in str(e.get("message", "")) for e in events), events


def test_a_disabled_account_fails_the_step_and_says_so(b, site):
    site["home"] = b.base + "/gmail/disabled/explanation"
    result, _values, _events = b.run([st("social", site="testmail", seconds="20")])
    assert result["status"] == "failed" and "disabled" in result["error"]["message"], result


def test_a_sign_in_page_fails_the_step_and_masq_never_signs_in(b, site):
    site["home"] = b.base + "/social/login"
    b.server.hits.clear()
    result, _values, _events = b.run([st("social", site="testmail", seconds="20")])
    assert result["status"] == "failed" and "No one is signed in to Testmail" in result["error"]["message"], result
    assert "/social/session" not in b.server.hits
