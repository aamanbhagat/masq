"""Checking a profile's Google sign-in: which cookies are a sign-in, which of Google's addresses say what (pure), then the
real thing in a hidden browser against the test site's Gmail."""
import pytest

import gmail
import googlecheck
from test_actions import b  # noqa: F401  (the shared browser fixture)
from test_actions import pytestmark  # noqa: F401

NOW = 1_800_000_000


def cookie(name, domain=".google.com", expires=NOW + 999, value="x"):
    return {"name": name, "domain": domain, "expires": expires, "value": value}


def test_only_a_valid_sign_in_cookie_on_google_com_is_a_sign_in():
    assert not googlecheck.signed_in([], NOW)
    assert not googlecheck.signed_in([cookie("NID"), cookie("SID", ".youtube.com")], NOW)
    assert not googlecheck.signed_in([cookie("SID", expires=NOW - 1)], NOW), "run out"
    assert not googlecheck.signed_in([cookie("SID", value="")], NOW)
    assert googlecheck.signed_in([cookie("__Secure-1PSID")], NOW)
    assert googlecheck.signed_in([cookie("SID", "accounts.google.com", -1)], NOW), "a session cookie counts"


@pytest.mark.parametrize("url, state", [
    ("https://mail.google.com/mail/u/0/#inbox", "working"),
    ("https://accounts.google.com/v3/signin/identifier?continue=x", "signed_out"),
    ("https://accounts.google.com/speedbump/idvreenable", "verify"),
    ("https://accounts.google.com/v3/signin/challenge/pwd?TL=x", "verify"),
    ("https://accounts.google.com/signin/v2/disabled/explanation", "disabled"),
    ("https://accounts.google.com/b/0/AddMailService", "no_gmail"),
    # Google turning the proxy's IP away is about the IP, not the account.
    ("https://www.google.com/sorry/index?continue=https://mail.google.com/mail/u/0/", "blocked_ip"),
    ("https://www.google.co.uk/sorry/index?q=x", "blocked_ip"),
    ("https://accounts.google.com/v3/signin/challenge/recaptcha?TL=x", "blocked_ip"),
    ("https://www.google.com/search?q=sorry", "verify"),
])
def test_where_google_leaves_the_account(url, state):
    assert googlecheck.where(gmail.SITE, url)[0] == state


@pytest.mark.parametrize("url, state", [
    ("https://myaccount.google.com/", "working"),
    ("https://myaccount.google.com/interstitials/birthday", "verify"),
    ("https://accounts.google.com/ServiceLogin?service=accountsettings", "signed_out"),
    ("https://www.google.com/account/about/?hl=en-US", "signed_out"),   # seen live, signed out
])
def test_google_s_account_page_is_judged_as_its_own_site(url, state):
    assert googlecheck.where(googlecheck.ACCOUNT_SITE, url)[0] == state


def test_the_address_comes_from_the_title_or_the_account_button():
    assert googlecheck.email_in(["Inbox (3) - ana.b+x@gmail.com - Gmail"]) == "ana.b+x@gmail.com"
    assert googlecheck.email_in(["Google Account", "Google Account: Ana (ana@example.co.uk)"]) == "ana@example.co.uk"
    assert googlecheck.email_in(["Inbox - Gmail", ""]) == ""


@pytest.fixture()
def site(b):
    return {**gmail.SITE, "name": "Testmail", "hosts": ("127.0.0.1",), "disabled": r"^127\.0\.0\.1/gmail/disabled",
            "out": r"^127\.0\.0\.1/social/login", "check": r"^127\.0\.0\.1/social/checkpoint"}


@pytest.mark.parametrize("path, state", [
    ("/gmail/#inbox", "working"),
    ("/gmail/disabled", "disabled"),
    ("/social/checkpoint", "verify"),
])
def test_a_hidden_browser_reports_what_gmail_shows_and_touches_nothing(b, site, path, state):
    account = {**googlecheck.ACCOUNT_SITE, "hosts": ("127.0.0.1",), "out": site["out"], "disabled": site["disabled"], "check": site["check"]}
    got = b.loop.run_until_complete(googlecheck.inspect(b.ctx, b.engine, home=b.base + path, site=site,
                                                        account=b.base + "/social/login", account_site=account, wait=20))
    assert got["state"] == state, got


def test_signed_out_gmail_is_signed_out_when_google_s_account_page_says_so_too(b, site):
    account = {**googlecheck.ACCOUNT_SITE, "hosts": ("127.0.0.1",), "out": site["out"], "disabled": site["disabled"], "check": site["check"]}
    got = b.loop.run_until_complete(googlecheck.inspect(b.ctx, b.engine, home=b.base + "/social/login", site=site,
                                                        account=b.base + "/social/login", account_site=account, wait=20))
    assert got["state"] == "signed_out", got


def test_a_profile_nobody_signed_in_to_is_answered_without_opening_any_page(tmp_path):
    """The whole command, as the app runs it: no sign-in cookie, so the answer is "none" and nothing is loaded."""
    import asyncio
    from test_actions import ENGINE, ENGINES
    profile = {"id": "p1", "name": "t", "engine": ENGINE, "fingerprint_seed": 4321, "user_data_dir": str(tmp_path / "udd"), "proxy": "",
               "geoip": False, "timezone": "", "locale": "", "screen_w": 0, "screen_h": 0, "humanize": False, "launch_args": [],
               "extension_paths": [], "start_urls": ["https://example.com/"], "restore_tabs": True}
    got = asyncio.run(googlecheck.check({"profile": profile, "settings": {}, "state_dir": str(tmp_path / "state"), "engines_dir": ENGINES}))
    assert got == {"state": "none", "title": "No Google sign-in", "detail": "Nobody has signed in to Google in this profile.", "email": ""}


def test_an_ip_google_blocks_fails_the_check_instead_of_reporting_the_account(monkeypatch):
    import asyncio
    import sys
    import types

    class Page:
        url = "about:blank"

        async def goto(self, url, **_):
            self.url = "https://www.google.com/sorry/index?continue=" + url

    class Ctx:
        pages = [Page()]

    class Dom:
        def __init__(self, *_a):
            pass

        async def start(self):
            pass

        async def call(self, *_a):
            return "ready"
    monkeypatch.setitem(sys.modules, "dom", types.SimpleNamespace(Dom=Dom))

    with pytest.raises(RuntimeError, match="blocking this proxy's IP"):
        asyncio.run(googlecheck.inspect(Ctx(), "cloak", wait=5))

    async def dead(self, url, **_):
        raise RuntimeError(f"Page.goto: net::ERR_PROXY_CONNECTION_FAILED at {url}\nCall log:\n  - navigating to \"{url}\"")
    monkeypatch.setattr(Page, "goto", dead)
    with pytest.raises(RuntimeError) as e:          # a page that doesn't load: one plain line, no call log
        asyncio.run(googlecheck.inspect(Ctx(), "cloak", wait=5))
    assert str(e.value) == ("Google's page didn't open, so the account couldn't be checked (net::ERR_PROXY_CONNECTION_FAILED). "
                            "Check the profile's proxy, then check again.")
