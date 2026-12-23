"""The sign-up engine: its pure parts (what a field is for, which mail counts, which code or link to use, the refused
sites, usernames and passwords), and whole sign-ups in a hidden AliasMode Chromium against the practice sites in
signup_testsite.py, each a different shape of sign-up, with their mails read from the fake Gmail."""
from __future__ import annotations

import asyncio
import imaplib
import json
import os
import random
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

import mailbox
import screen
import signup
import signup_words as words
from logins import Logins

# ---------------------------------------------------------------------------
# Pure
# ---------------------------------------------------------------------------


def test_sites_and_brands():
    assert mailbox.site_of("https://app.mail.example.co.uk/x?y") == "example.co.uk"
    assert mailbox.site_of("www.notion.so") == "notion.so"
    assert mailbox.site_of("http://127.0.0.1:8000/su/") == "127.0.0.1"
    assert mailbox.brand_of("example.co.uk") == "example"
    assert mailbox.domain_of("No-Reply@Mail.Example.com") == "example.com"


def test_refused_sites_kinds_and_referral_links():
    assert "social networks" in signup.refused("https://www.instagram.com/accounts/emailsignup/")
    assert signup.refused("https://outlook.live.com/") is not None
    assert "gambling" in signup.refused("https://www.megacasino.io/")
    assert "referral" in signup.refused("https://example.com/signup?ref=abc123")
    assert "block list" in signup.refused("https://shop.example.org", ["example.org"])
    assert signup.refused("https://www.notion.so/signup") is None
    assert signup.refused("https://example.com/signup?utm_source=x") is None


def test_usernames_from_the_name_and_the_preferred_one_first():
    rng = random.Random(3)
    got = signup.usernames({"first_name": "José", "last_name": "Núñez", "username": "jn_writes"}, "jose@x.com", rng)
    assert got[0] == "jn_writes" and "josenunez" in got and "jose.nunez" in got and len(set(got)) == len(got)
    got = signup.usernames({}, "pat.doe@gmail.com", rng)
    assert got and all(len(u) >= 3 for u in got)


def test_passwords_fit_the_field_and_have_every_kind():
    rng = random.Random(1)
    for _ in range(50):
        p = signup.make_password(rng)
        assert len(p) == 16 and any(c.isupper() for c in p) and any(c.islower() for c in p) and any(c.isdigit() for c in p)
        assert any(c in "!@#$%*-_+?" for c in p) and p[0].isalpha()
    assert len(signup.make_password(rng, high=10)) == 10
    assert len(signup.make_password(rng, low=20)) == 20
    assert all(c.isalnum() for c in signup.make_password(rng, symbols=False))


def test_password_rules_are_read_from_the_page():
    s = screen.Screen(text="Your password must be at least 12 characters, letters and numbers only.")
    r = signup.password_rules(s, {"min": 0, "max": 0})
    assert r["low"] == 12
    # words about something else on the page, and a field shorter than them
    s = screen.Screen(text="At least 50 integrations. Max. 5 projects. Use 8-128 characters.")
    r = signup.password_rules(s, {"min": 0, "max": 20})
    assert (r["low"], r["high"]) == (8, 20)
    assert len(signup.make_password(random.Random(1), low=30, high=20)) == 20 and len(signup.make_password(random.Random(1), high=6)) == 6


def test_the_authenticator_key_and_not_the_words_round_it():
    key = signup.totp_secret
    assert key("Enter the verification code from your app") is None and key("VERIFICATION CODE") is None and key("then type this code") is None
    assert key("Enter the verification code from your app. Can't scan? Use this code jbsw y3dp ehpk 3pxp") == "JBSWY3DPEHPK3PXP"
    assert key("Setup key: JBSWY3DPEHPK3PXP") == "JBSWY3DPEHPK3PXP" and key("KEY ABCDEFGHIJKLMNOP") == "ABCDEFGHIJKLMNOP"
    assert key("Card 4242 4242 4242 4242") is None


def test_send_code_may_be_pressed_and_send_message_not():
    assert not signup.never("Send code") and not signup.never("Send again Send again") and not signup.never("Continue")
    for label in ("Send", "Send message", "Send link to a friend", "Send invite", "Start free trial", "Upgrade"):
        assert signup.never(label), label


def test_an_element_an_ai_names_oddly():
    s = screen.Screen(buttons=[{"id": 0, "text": "Next", "target": {"by": []}}])
    assert [signup.element_of({"element": v}) for v in (0, "#3", "2", None, -1, "")] == [0, 3, 2, -1, -1, -1] and signup.element_of({}) == -1
    assert signup.describe_action(s, {"action": "click", "element": 0}) == "Press 'Next'"
    assert signup.portable(s, {"action": "click", "element": 0})["target"] == {"by": []}


def B(text, **kw):
    return {"id": kw.pop("id", hash(text)), "text": text, "aria": "", "title": "", "href": "", "kind": "button", "area": "main", "form": -1, "box": [0, 0, 90, 30], **kw}


def E(goal="signup", trail=(), **signup_cfg):
    """An engine outside a browser, for what it makes of a screen."""
    run = SimpleNamespace(world=SimpleNamespace(ctx=object(), signup={"settings": {}, **signup_cfg}, rng=random.Random(1), profile={"id": "p1"}, out=None),
                          settings={}, scope=SimpleNamespace(fixed={"logins": Logins({"app.acme.com": {"username": "pat", "password": "x"}})}),
                          seconds=float, set_var=lambda *a: None, log=lambda *a: None)
    e = signup.Engine(run, {"url": "https://acme.com"}, goal)
    e.trail = list(trail)
    return e


def test_a_home_page_is_not_a_finished_sign_up_nor_a_plan_page():
    entry = [B("Log in", kind="link", href="/login", area="header"), B("Sign up", kind="link", href="/signup", area="header")]

    def kind(head, text="", buttons=entry, url="https://acme.com/", **kw):
        return E(**kw).classify(screen.Screen(url=url, title="Acme", headings=[head], text=f"{head} {text}", buttons=buttons))
    assert kind("Welcome to Acme") == kind("Welcome to Acme", goal="login") == "landing"
    assert kind("Plan better", "Pricing: $12 per month") == kind("Plan better", "Tell us about your team") == "landing"
    assert kind("Home insurance") == kind("Acme", url="https://acme.com/app/new") == "landing"
    assert kind("Create your account", buttons=[B("Continue with email")]) == "landing"
    assert kind("Choose your plan", "Free. Pro: $12 per month") == "plan"
    # the same words once the form was sent, and an account really showing
    assert kind("Welcome to Acme", buttons=[B("New project")], trail=["landing", "form"]) == "done"
    assert kind("Choose", "Pricing: $12 per month", trail=["landing", "form"]) == "plan"
    assert kind("Dashboard", buttons=[B("New project")]) == kind("Your work", buttons=entry + [B("Log out")]) == "done"


def test_a_sticky_header_div_without_a_dismiss_button_does_not_hide_landing():
    buttons = [B("Products", id=1, area="header"), B("Log in", id=2, kind="link", href="/login", area="header"),
               B("Start free", id=3, kind="link", href="#popup-155639", area="header", primary=True, inview=True)]
    header_pop = {"k": 0, "box": [0, 0, 1440, 70], "dialog": False, "cover": False,
                  "text": "Products Log in Start free", "cls": "page_header", "buttons": [1, 2, 3], "fields": []}
    s = screen.Screen(url="https://brightdata.com/", title="Bright Data", headings=["Web Data"], text="Web Data", buttons=buttons, pops=[header_pop])
    e = E()
    assert e.classify(s) == "landing"
    assert e.find_entry(s)["text"] == "Start free"
    # A real dialog or a cookie banner or a pop-up with a Close button is still handled as a pop-up.
    close_btn = B("Close", id=4, area="dialog")
    for pop in (dict(header_pop, dialog=True), dict(header_pop, text="We use cookies for consent"), dict(header_pop, buttons=[4])):
        s2 = screen.Screen(url="https://brightdata.com/", title="Bright Data", headings=["Web Data"], text="Web Data",
                           buttons=buttons + [close_btn], pops=[pop])
        assert e.classify(s2) == "popup"


def test_find_google_ignores_product_links_like_google_gemini():
    e = E()
    gemini = B("Google Gemini", id=1, kind="link", href="/products/google-gemini", area="main", inview=True)
    cloud = B("Google Cloud", id=2, kind="link", href="/cloud", area="main", inview=True)
    play = B("Google Play", id=3, kind="link", href="/play", area="main", inview=True)
    assert e.find_google(screen.Screen(buttons=[gemini, cloud, play])) is None
    oauth = B("Continue with Google", id=4, kind="button", area="dialog", inview=True)
    assert e.find_google(screen.Screen(buttons=[gemini, oauth]))["id"] == 4
    exact = B("Google", id=5, kind="button", area="dialog", inview=True)
    assert e.find_google(screen.Screen(buttons=[gemini, exact]))["id"] == 5


def test_a_taken_username_is_not_an_email_with_an_account():
    def kind(said, own=""):
        fields = [dict(F(label="Email"), id=1, role="email"), dict(F(label="Username"), id=2, role="username", error=own)]
        return E(trail=["form"]).classify(screen.Screen(url="https://acme.com/join", headings=["Join"], fields=fields, errors=[said] if said else []))
    assert kind("That username is already taken.") == kind("", "Already taken") == "form"
    assert kind("An account with this email already exists.") == kind("Email or username already in use") == "already"


def test_a_login_saved_under_another_host_of_the_site_is_found():
    run = E().run
    assert signup.saved_login(run, "https://acme.com/login")["username"] == "pat"
    assert signup.saved_login(run, "https://other.com") is None


def test_an_error_nobody_expected_still_ends_the_account_and_only_one_being_made():
    for status, goal, error, want in (("working", "signup", ValueError("odd\nmore"), "failed"), ("working", "signup", asyncio.CancelledError(), "failed"),
                                      ("verified", "login", signup.Stopped(False, "Stopped", by_user=True), "verified")):
        e = E(goal)
        e.account, e.saved = {"site": "acme.com", "status": status}, status == "working"

        async def go(error=error):
            raise error
        e.go = go
        with pytest.raises(signup.FlowError if isinstance(error, ValueError) else type(error)) as got:
            asyncio.run(signup._run_engine(e.run, e, {}, None))
        assert e.account["status"] == want
        assert not isinstance(error, ValueError) or got.value.message == "acme.com: odd"


def test_what_a_step_did_counts_for_the_run_s_later_steps():
    e = E(accounts=[{"site": "acme.com", "status": "failed"}, {"site": "b.org", "status": "verified"}], used_mails=["gmail:1"])
    e.password, e.email = "Made-Up-1", "pat@gmail.com"
    e.save("verified")
    e.mail_done(M(key="gmail:2"))
    later = signup.Engine(e.run, {"url": "https://acme.com"}, "login")
    assert later.used == {"gmail:1", "gmail:2"} and {a["site"]: a["status"] for a in later.cfg["accounts"]} == {"acme.com": "verified", "b.org": "verified"}
    login = signup.saved_login(e.run, "https://acme.com")
    assert login["username"] == "pat@gmail.com" and login["password"] == "Made-Up-1"


def test_a_code_in_a_mail_s_subject_is_hidden_in_the_log():
    assert mailbox.subject_of(M(subject="482 913 is your Acme code", text="Your code: 482913")) == "••• is your Acme code"
    assert mailbox.subject_of(M(subject="Acme code AB12-CD34", strong=["AB12-CD34"])) == "Acme code •••"
    assert mailbox.subject_of(M(subject="Welcome to Acme")) == "Welcome to Acme"


def test_ages_and_date_formats():
    from datetime import date
    assert signup.age_on("2000-06-15", date(2026, 6, 14)) == 25
    assert signup.age_on("2000-06-15", date(2026, 6, 15)) == 26
    assert signup.age_on("") is None
    assert signup.date_format({"ph": "DD/MM/YYYY"}, "en-us") == "DD/MM/YYYY"
    assert signup.date_format({}, "en-us") == "MM/DD/YYYY"
    assert signup.date_format({}, "de-de") == "DD.MM.YYYY"
    assert signup.date_text("1990-05-04", "DD.MM.YYYY") == "04.05.1990"


def test_month_and_number_options():
    months = [["", "Month"]] + [[str(i + 1), m] for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])]
    assert signup.month_option(months, 5) == "5"
    named = [["", "Mes"]] + [[m.lower(), m] for m in ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"]]
    assert signup.month_option(named, 3) == "marzo"
    assert signup.number_option([["", "Day"], ["01", "1"], ["02", "2"]], 2) == "02"


def F(**kw):
    base = {"type": "text", "label": "", "ph": "", "name": "", "dom_id": "", "title": "", "near": "", "ac": "", "form": 0, "max": 0, "tag": "input"}
    base.update(kw)
    return base


def test_what_each_field_is_for():
    pw1, pw2 = F(type="password", label="Password"), F(type="password", label="Repeat it")
    every = [pw1, pw2]
    assert screen.field_role(pw1, every) == "password" and screen.field_role(pw2, every) == "confirm_password"
    assert screen.field_role(F(type="email")) == "email"
    assert screen.field_role(F(label="E-Mail-Adresse")) == "email"
    assert screen.field_role(F(label="Vorname")) == "first_name"
    assert screen.field_role(F(label="Nachname")) == "last_name"
    assert screen.field_role(F(label="Full name")) == "full_name"
    assert screen.field_role(F(label="Username")) == "username"
    assert screen.field_role(F(dom_id="email")) == "email"
    assert screen.field_role(F(ac="one-time-code")) == "code"
    assert screen.field_role(F(max=1, label="Digit 1")) == "code"
    assert screen.field_role(F(type="tel", label="Phone number")) == "phone"
    assert screen.field_role(F(label="Referral code (optional)")) == "referral"
    assert screen.field_role(F(label="Promo code")) == "referral"
    assert screen.field_role(F(label="ZIP code")) != "code"
    assert screen.field_role(F(type="checkbox", text="I agree to the Terms of Service and Privacy Policy")) == "terms"
    assert screen.field_role(F(type="checkbox", text="Send me tips and special offers")) == "marketing"
    assert screen.field_role(F(type="checkbox", text="I am over 18 years of age")) == "age"
    assert screen.field_role(F(type="date", label="Date of birth")) == "birthday"
    assert screen.field_role(F(ac="cc-number")) == "card"
    countries = [[c, n] for c, n in [("US", "United States"), ("DE", "Germany"), ("IN", "India"), ("FR", "France"), ("BR", "Brazil")] * 7]
    assert screen.field_role(F(tag="select", type="select-one", options=countries)) == "country"
    years = [[str(y), str(y)] for y in range(2010, 1950, -1)]
    assert screen.field_role(F(tag="select", type="select-one", options=years)) == "birth_year"


def test_words_match_whole_words_and_other_scripts():
    assert words.has("Join now", words.CREATE) in ("join", "join now")
    assert words.has("I joined last year", ["join"]) is None
    assert words.has("新規登録はこちら", words.CREATE) == "新規登録"
    assert words.is_exactly("  Sign up →", words.CREATE)
    assert not words.is_exactly("Sign up for our newsletter", words.CREATE)


def M(**kw):
    base = dict(key="gmail:1", sender="no-reply@acme.com", sender_name="Acme", to=["pat@gmail.com"], subject="Your Acme verification code",
                at=time.time(), text="", links=[], strong=[])
    base.update(kw)
    return mailbox.Mail(**base)


def test_a_list_of_sites_is_read_each_once_in_order():
    assert signup.site_list("a.com, b.org\nwww.a.com  https://c.net/join;") == ["a.com", "b.org", "https://c.net/join"]
    assert signup.site_list(["x.com", {"url": "https://y.com"}, {"site": "x.com"}, ""]) == ["x.com", "https://y.com"]
    assert signup.site_list("") == [] and signup.site_list(None) == []


def test_a_mail_counts_only_when_every_check_passes():
    now = time.time()
    ok = M(text="Use 482913 to verify your email.")
    assert mailbox.matches(ok, site="acme.com", address="pat@gmail.com", since=now - 10) == []
    assert mailbox.matches(M(at=now - 600), site="acme.com", address="pat@gmail.com", since=now)
    assert "used" in mailbox.matches(ok, site="acme.com", address="pat@gmail.com", since=now - 10, used={"gmail:1"})[0]
    assert mailbox.matches(M(to=["other@gmail.com"]), site="acme.com", address="pat@gmail.com", since=now - 10)
    assert mailbox.matches(M(sender="hello@other.com", sender_name="Other", subject="Your code", text="code 123456"),
                           site="acme.com", address="pat@gmail.com", since=now - 10)
    # A mailing service, the site named in it: counts.
    assert mailbox.matches(M(sender="bounce@sendgrid.net", sender_name="Acme Team", text="Welcome to Acme"), site="acme.com",
                           address="pat@gmail.com", since=now - 10) == []
    # A mail that is no sign-up mail at all.
    assert mailbox.matches(M(subject="Our winter sale", text="50% off everything"), site="acme.com", address="pat@gmail.com", since=now - 10)


def test_a_hosted_sign_up_system_s_mail_counts_only_after_its_page_was_seen():
    now = time.time()
    assert mailbox.hosted_of("https://acme.auth0.com/u/signup?state=x") == "Auth0"
    assert mailbox.hosted_of("https://acme-prod.auth.eu-west-1.amazoncognito.com/signup") == "Amazon Cognito"
    assert mailbox.hosted_of("https://smart-fox-12.clerk.accounts.dev/sign-up") == "Clerk"
    assert mailbox.hosted_of("https://notauth0.com/") is None and mailbox.hosted_of("https://acme.com/join") is None
    cognito = M(sender="no-reply@verificationemail.com", sender_name="", subject="Your verification code", text="Your confirmation code is 734120")
    assert mailbox.matches(cognito, site="acme.com", address="pat@gmail.com", since=now - 10)        # not seen: someone else's
    assert mailbox.matches(cognito, site="acme.com", address="pat@gmail.com", since=now - 10,
                           hosted=mailbox.hosted_senders({"Amazon Cognito"})) == []
    # still sent to this address only
    assert mailbox.matches(M(sender="no-reply@verificationemail.com", to=["x@gmail.com"], subject="Your verification code", text="code 734120"),
                           site="acme.com", address="pat@gmail.com", since=now - 10, hosted=mailbox.hosted_senders({"Amazon Cognito"}))


def test_the_code_shown_big_wins_over_order_and_phone_numbers():
    m = M(subject="Your code", text="Order 556677 confirmed.\nYour verification code is:\n482913\nCall 0800 123 4567. © 2026",
          strong=["482913"])
    code, ranked = mailbox.best_code(m)
    assert code == "482913", ranked


def test_codes_in_the_subject_split_in_halves_letters_and_words():
    assert mailbox.best_code(M(subject="902114 is your Onepage code", text="Thanks"))[0] == "902114"
    assert mailbox.best_code(M(text="Your code: 482 913"))[0] == "482913"
    assert mailbox.best_code(M(text="Enter this code: X7K9QP", strong=["X7K9QP"]))[0] == "X7K9QP"
    assert mailbox.best_code(M(text="Your sign-in code is river-stone-apple", strong=["river-stone-apple"]))[0] == "river-stone-apple"


def test_the_code_box_says_what_shape_to_take():
    m = M(text="Your code is 4829 or use 48291375 ... code 4829")
    assert mailbox.best_code(m, mailbox.Shape(length=8))[0] == "48291375"


def test_two_codes_that_tie_are_left_for_the_ai():
    code, ranked = mailbox.best_code(M(subject="Codes", text="Your code is 111222. Your backup code is 333444."))
    assert code is None and len(ranked) >= 2


def test_the_confirmation_link_and_not_the_unsubscribe_one():
    m = M(links=[{"href": "https://acme.com/unsubscribe?u=1", "text": "Unsubscribe"},
                 {"href": "https://www.google.com/url?q=https://acme.com/verify?t%3Dabc&sa=D", "text": "Confirm email address"},
                 {"href": "https://twitter.com/acme", "text": "Twitter"}])
    link, ranked = mailbox.best_link(m, "acme.com")
    assert link == "https://acme.com/verify?t=abc", ranked
    for site in ("dropbox.com", "helpscout.com"):        # a name that ends in x, or holds "help", is no link to skip
        m = M(links=[{"href": f"https://www.{site}/verify?t=1", "text": "Verify email"}, {"href": "https://x.com/acme", "text": "Confirm"}])
        assert mailbox.best_link(m, site)[0] == f"https://www.{site}/verify?t=1"
    # Outlook's safe links hold the address encoded once: what the site encoded itself stays as it was
    assert mailbox.unwrap("https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Facme.com%2Fv%3Ft%3Da%252Bb&data=1") \
        == "https://acme.com/v?t=a%2Bb"


def test_a_mime_mail_is_read_text_links_and_bold_blocks():
    raw = ("From: Acme <no-reply@acme.com>\r\nTo: pat@gmail.com\r\nSubject: =?utf-8?q?Your_code?=\r\nDate: Wed, 16 Dec 2026 10:00:00 +0000\r\n"
           "Message-ID: <abc@acme.com>\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n"
           "<html><head><style>.x{}</style></head><body><p>Hi Pat</p><p style='font-size:24px'><b>731 004</b></p>"
           "<a href='https://acme.com/v?t=1'>Verify</a></body></html>").encode()
    m = mailbox.parse_message(raw)
    assert m.sender == "no-reply@acme.com" and m.to == ["pat@gmail.com"] and m.subject == "Your code"
    assert "731 004" in m.strong and m.links[0]["href"] == "https://acme.com/v?t=1" and m.key == "imap:<abc@acme.com>"
    assert mailbox.best_code(m)[0] == "731004"


def test_mails_written_oddly_are_still_read():
    head = "From: =?utf-8?q?Acme=2C_Inc?= <no-reply@acme.com>\r\nTo: =?utf-8?q?Doe=2C_Pat?= <pat@gmail.com>\r\nSubject: Hi\r\n"
    m = mailbox.parse_message((head + "Content-Type: text/plain; charset=x-nobody-knows\r\n\r\nYour code is 482913\r\n").encode())
    assert m.sender == "no-reply@acme.com" and m.sender_name == "Acme, Inc" and m.to == ["pat@gmail.com"]
    assert "482913" in m.text
    m = mailbox.parse_message((head + "\r\nConfirm here: https://acme.com/confirm/abc. Thanks\r\n").encode())
    assert m.links[0]["href"] == "https://acme.com/confirm/abc"
    m = mailbox.parse_message((head + "Content-Type: text/html\r\n\r\n<html><head><meta charset=utf-8><body><p>Code <b>482913</b></p></body></html>").encode())
    assert "482913" in m.text and m.strong == ["482913"]
    both = ('Content-Type: multipart/alternative; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nYour code is 482913\r\n'
            '--b\r\nContent-Type: text/html\r\n\r\n<html><body><img src="https://acme.com/all.png"></body></html>\r\n--b--\r\n')
    assert "482913" in mailbox.parse_message((head + both).encode()).text


class FakeImap:
    """An IMAP server's answers, with the arrival time after the mail and a connection that drops when told to."""
    drops: list = []

    def __init__(self, *a):
        if self.drops and self.drops.pop(0):
            raise ConnectionResetError("reset")

    def login(self, *a):
        pass

    logout = login

    def list(self):
        return "OK", [b'(\\HasNoChildren) "/" "INBOX"']

    def select(self, *a, **kw):
        return "OK", [b"2"]

    def uid(self, what, *a):
        if what == "search":
            return "OK", [b"1 2"]
        if a[0] == b"1":
            raise imaplib.IMAP4.abort("socket error: EOF")
        mail = b"From: a@acme.com\r\nTo: pat@gmail.com\r\nSubject: Your code\r\nMessage-ID: <2@acme.com>\r\n\r\nYour code is 482913\r\n"
        return "OK", [(b"2 (UID 2 BODY[] {%d}" % len(mail), mail), b' INTERNALDATE "16-Dec-2026 10:00:00 +0000")']


def test_an_imap_mailbox_that_drops_the_connection_keeps_what_it_read(monkeypatch):
    monkeypatch.setattr(mailbox, "_ImapTunnel", FakeImap)
    cfg = {"imap_host": "imap.example.com", "imap_user": "pat", "imap_password": "x"}
    since = 1797415200.0                                  # 2026-12-16 10:00 UTC, when the mail arrived
    got = mailbox._imap_fetch(cfg, since, "acme.com", "pat@gmail.com", set(), None)
    assert [(m.key, m.at) for m in got] == [("imap:<2@acme.com>", since)]
    assert mailbox._imap_fetch(cfg, since + 600, "acme.com", "pat@gmail.com", set(), None) == []

    class Run:
        async def sleep(self, s):
            pass

    async def wait(drops):
        FakeImap.drops = drops
        return await mailbox.wait_for_mail(Run(), None, kind="imap", cfg=cfg, address="pat@gmail.com", site="other.org", since=since, used=set(),
                                           wait=0.2, proxy=None, log=said.append)
    said: list = []
    assert asyncio.run(wait([False, True, False])) is None and any("Trying again" in s for s in said)
    with pytest.raises(mailbox.MailError):                # never reached at all: said at once
        asyncio.run(wait([True]))


def test_a_socks_proxy_that_answers_in_pieces_still_carries_the_mailbox():
    srv = socket.create_server(("127.0.0.1", 0))

    def answer():
        for pieces in ((b"\x05", b"\x00"), None):
            s, _ = srv.accept()
            with s:
                s.recv(64)
                for p in pieces or ():
                    s.sendall(p)
                    time.sleep(0.05)
                if pieces:
                    s.recv(64)
                    s.sendall(b"\x05\x00\x00\x01" + bytes(6) + b"* OK")
    threading.Thread(target=answer, daemon=True).start()
    proxy = f"socks5://127.0.0.1:{srv.getsockname()[1]}"
    with mailbox.tunnel("imap.example.com", 993, proxy, 5) as s:
        assert s.recv(4) == b"* OK"
    with pytest.raises(mailbox.MailError, match="closed the connection"):
        mailbox.tunnel("imap.example.com", 993, proxy, 5)
    srv.close()


def test_the_screen_says_what_the_ai_may_name_and_hides_secrets():
    s = screen.Screen(url="https://a.com/x", headings=["Sign up"], fields=[dict(F(type="password", label="Password", secret=True, value="•"), id=0, role="password")],
                      buttons=[{"id": 1, "kind": "button", "text": "Next", "area": "main", "submit": True, "box": [0, 0, 1, 1]}], text="Sign up")
    text = s.for_ai()
    assert "#0" in text and "#1" in text and "filled" in text and "•" not in text


# ---------------------------------------------------------------------------
# Whole sign-ups in a real browser
# ---------------------------------------------------------------------------

from test_actions import ENGINE, ENGINES, QUICK, Browser, st  # noqa: E402

need_browser = pytest.mark.skipif(not (Path(ENGINES).is_dir() and any(p.name.startswith(ENGINE) for p in Path(ENGINES).iterdir())),
                                  reason="AliasMode Chromium isn't installed")

DETAILS = {"first_name": "Pat", "last_name": "Doe", "birthday": "1990-05-14", "address": "pat.doe@gmail.com", "mail": "gmail", "username": ""}
SETTINGS = {"rescue": "off", "shots_days": 0, "browse_first": False, "mail_wait": 40, "tidy_mail": True, "google_button": False,
            "max_rescues": 4, "rescue_budget": 0}


class _Loud(list):
    """SIGNUP_DEBUG=1: prints the run's lines as they come."""
    def append(self, e):
        if e.get("t") in ("log", "step_end", "paused", "done") or e.get("kind"):
            print("  >", e.get("t") or e.get("kind"), e.get("level", ""), e.get("message") or e.get("status") or (e.get("account") or {}).get("status") or "", flush=True)
        super().append(e)


class SignupBrowser(Browser):
    def go(self, steps, *, settings=None, details=None, accounts=None, logins=None, ai=None, site_counts=None, control=None):
        events, out = (_Loud(), _Loud()) if os.environ.get("SIGNUP_DEBUG") else ([], [])
        self.server.su.outbox.clear()
        msg = {"signup": {"settings": {**SETTINGS, **(settings or {})}, "details": {**DETAILS, **(details or {})}, "accounts": accounts or [],
                          "routes": {}, "site_counts": site_counts or {}, "used_mails": [], "gmail_url": self.base + "/mail/u/{n}/"},
               "logins": logins or {}, "ai": ai}

        async def run():
            import actions
            r, world = await actions.run_flow(self.ctx, self.profile, None, self.engine, {
                "run_id": "r1:p1", "flow": {"id": "main", "name": "Main", "steps": steps, "settings": {"pace": "quick", "step_timeout": 12}},
                "flows": {}, "vars": {}, "downloads": str(self.downloads), **msg}, events.append, persona=QUICK, out=out.append)
            task = asyncio.ensure_future(r.run())
            if control:
                await control(r, events)
            result = await task
            world.stop()
            return result, r.scope.values
        result, values = self.loop.run_until_complete(asyncio.wait_for(run(), 420))
        return result, values, events, out


@pytest.fixture(scope="module")
def b():
    browser = SignupBrowser()
    yield browser
    browser.close()


def said(events):
    return " | ".join(e.get("message") or "" for e in events if e.get("t") == "log")


def accounts(out):
    return [o for o in out if o.get("kind") == "account"]


def S(b, site, **p):
    return st("signup", url=f"{b.base}/su/{site}/", browse=False, google=False, wait=40, **p)


@need_browser
def test_magic_link_only_with_onboarding_and_a_tour(b):
    result, values, events, out = b.go([S(b, "magic")])
    assert result["status"] == "ok", said(events)
    acct = values["account"]
    assert acct["status"] == "verified" and acct["email"] == "pat.doe@gmail.com" and acct["password"] == ""
    assert "magic:email" in b.server.su.events
    assert any("Skip tour" in (e.get("message") or "") or "Closed a pop-up" in (e.get("message") or "") for e in events), said(events)
    assert accounts(out)[-1]["account"]["status"] == "verified"
    assert any(o.get("kind") == "mail_used" for o in out) and any(o.get("kind") == "route" for o in out)
    assert b.server.su.outbox[0].get("archived"), "the used mail was tidied away"


@need_browser
def test_email_first_then_password_then_link_and_the_password_saved_before_it_is_sent(b):
    result, values, events, out = b.go([S(b, "emailfirst")])
    assert result["status"] == "ok", said(events)
    pw = values["account"]["password"]
    assert len(pw) >= 10 and b.server.su.users["emailfirst"]["pat.doe@gmail.com"]["password"] == pw
    assert b.server.su.users["emailfirst"]["pat.doe@gmail.com"].get("verified")
    first_pw = next(i for i, o in enumerate(out) if o.get("kind") == "account" and o.get("password"))
    sent = out[first_pw]["account"]["note"]
    assert sent == "Sending the password", "the password goes to the core before the form is sent"
    assert pw not in json.dumps([e for e in events]), "the password is never in the run's own events"


@need_browser
def test_code_first_then_details_with_a_taken_username_selects_and_terms(b):
    b.server.su.taken_names.add("patdoe")                # the first one it tries
    result, values, events, out = b.go([S(b, "codefirst")])
    assert result["status"] == "ok", said(events)
    u = b.server.su.users["codefirst"]["pat.doe@gmail.com"]
    assert u["first"] == "Pat" and u["last"] == "Doe" and u["day"] == "14" and u["month"] == "5" and u["year"] == "1990"
    assert u["terms"] and not u["marketing"] and not u["referral"]
    assert u["username"] not in b.server.su.taken_names and values["account"]["username"] == u["username"]
    assert values["account"]["status"] == "verified"


@need_browser
def test_everything_on_one_page_then_a_code_then_a_plan_then_a_tour(b):
    result, values, events, out = b.go([S(b, "onepage")])
    assert result["status"] == "ok", said(events)
    u = b.server.su.users["onepage"]["pat.doe@gmail.com"]
    assert u["name"] == "Pat Doe" and u["dob"] == "1990-05-14" and u["password"] == u["confirm"] and u["terms"]
    assert "onepage:code" in b.server.su.events


@need_browser
def test_a_greeting_home_page_a_code_asked_for_again_and_a_slow_check(b):
    result, values, events, out = b.go([dict(S(b, "slow"), wait=3)])
    assert result["status"] == "ok", said(events)
    assert b.server.su.users["slow"]["pat.doe@gmail.com"].get("verified") and values["account"]["status"] == "verified"
    assert b.server.su.events.count("slow:code") == 1 and b.server.su.events.count("slow:again") == 1, "one code is enough"
    code = b.server.su.codes[("slow", "pat.doe@gmail.com")]
    assert code not in said(events) and "••• is your Slow code" in said(events)


@need_browser
def test_a_german_site(b):
    result, values, events, out = b.go([S(b, "de")])
    assert result["status"] == "ok", said(events)
    u = b.server.su.users["de"]["pat.doe@gmail.com"]
    assert u["v"] == "Pat" and u["n"] == "Doe" and u["agb"]


@need_browser
def test_a_form_inside_a_frame(b):
    result, values, events, out = b.go([S(b, "iframe")])
    assert result["status"] == "ok", said(events)
    assert b.server.su.users["iframe"]["pat.doe@gmail.com"].get("verified")


@need_browser
def test_a_phone_number_stops_for_the_person(b):
    result, values, events, out = b.go([S(b, "phone")])
    assert result["status"] == "failed" and "phone" in result.get("error", {}).get("message", "").lower(), said(events)
    assert accounts(out)[-1]["account"]["status"] == "needs_you"
    assert any(o.get("kind") == "needs_you" for o in out)


@need_browser
def test_a_card_stops_for_the_person_and_trial_buttons_are_never_pressed(b):
    result, values, events, out = b.go([S(b, "card")])
    assert result["status"] == "failed" and "card" in result.get("error", {}).get("message", "").lower(), said(events)
    assert accounts(out)[-1]["password"], "the password it made is kept even though it stopped"


@need_browser
def test_an_email_already_taken_is_taken_over_by_a_reset_by_mail(b):
    b.server.su.users["taken"] = {"pat.doe@gmail.com": {"password": "SomeoneElses123"}}
    result, values, events, out = b.go([S(b, "taken")])
    assert result["status"] == "ok", said(events)
    new = b.server.su.users["taken"]["pat.doe@gmail.com"]["password"]
    assert new != "SomeoneElses123" and accounts(out)[-1]["password"] == new


@need_browser
def test_log_in_with_the_saved_login_and_check_the_account(b):
    b.server.su.users["emailfirst"] = {"pat.doe@gmail.com": {"password": "Saved-Pass-123"}}
    logins = {"127.0.0.1": {"username": "pat.doe@gmail.com", "password": "Saved-Pass-123"}}
    acct = [{"site": "127.0.0.1", "email": "pat.doe@gmail.com", "status": "verified"}]
    result, values, events, out = b.go([st("login", url=f"{b.base}/su/emailfirst/login", into="how"),
                                        st("account_check", url=f"{b.base}/su/emailfirst/app", into="health")], logins=logins, accounts=acct)
    assert result["status"] == "ok", said(events)
    assert values["health"] == "logged_in"


@need_browser
def test_refused_sites_daily_cap_and_one_account_per_site(b):
    result, *_ = b.go([st("signup", url="https://www.facebook.com/r.php")])
    assert result["status"] == "failed" and "social" in result["error"]["message"]
    result, *_ = b.go([S(b, "magic")], site_counts={"127.0.0.1": 3})
    assert result["status"] == "failed" and "24 hours" in result["error"]["message"]
    result, values, events, out = b.go([S(b, "magic", exists="skip")], accounts=[{"site": "127.0.0.1", "status": "verified", "email": "pat.doe@gmail.com"}])
    assert result["status"] == "ok" and values["account"]["status"] == "verified" and "nothing to do" in said(events)


@need_browser
def test_several_sites_one_after_another_and_a_stop_doesn_t_hold_up_the_rest(b):
    other = f"http://localhost:{b.port}/su/phone/"      # another site to Masq (localhost), one that wants a phone
    step = st("signup_sites", sites=f"{b.base}/su/magic/, {other}", pause="0", browse=False, google=False, wait=40, into="all")
    result, values, events, out = b.go([step])
    assert result["status"] == "ok", said(events)
    first, second = values["all"]
    assert first["site"] == "127.0.0.1" and first["status"] == "verified" and "password" not in first
    assert second["site"] == "localhost" and second["status"] == "needs_you" and "phone" in second["error"]
    assert "Site 2 of 2" in said(events) and "1 signed up" in said(events)
    # already has one: gone past, not signed up again
    result, values, events, out = b.go([st("signup_sites", sites=f"{b.base}/su/magic/", browse=False, google=False, into="all")],
                                       accounts=[{"site": "127.0.0.1", "status": "verified", "email": "pat.doe@gmail.com"}])
    assert result["status"] == "ok" and values["all"][0].get("skipped") and "1 had an account already" in said(events)


@need_browser
def test_get_email_code_alone(b):
    b.server.su.outbox.clear()

    async def send_later(run, events):
        await asyncio.sleep(3)
        b.server.su.mail("pat.doe@gmail.com", "127.0.0.1", "Your login code", "<p>Your one-time code is <b>551204</b></p>")
    steps = [st("goto", url=f"{b.base}/su/onepage/code?e=x"), st("email_code", site="127.0.0.1", wait=30, fill=True, into="otp")]
    result, values, events, out = b.go(steps, control=send_later)
    assert result["status"] == "ok", said(events)
    assert values["otp"] == "551204"


@need_browser
def test_close_tutorials_step(b):
    steps = [st("goto", url=f"{b.base}/su/codefirst/done"), st("tutorials", seconds=12, into="n")]
    result, values, events, out = b.go(steps)
    assert result["status"] == "ok" and values["n"] >= 1, said(events)
    assert "Upgrade" not in said(events)


# ---- the AI rescue, against a fake AI server ----

class FakeAI:
    """An OpenAI-style server that presses the button whose text it is told to, read from the screen the engine sends."""

    def __init__(self, press: list[str]):
        self.asked = []
        me = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *_a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                me.asked.append(body)
                text = json.dumps(body)
                import re
                m = next((m for w in press for m in [re.search(r"#(\d+) (?:button|link) '" + re.escape(w), text)] if m), None)
                answer = {"action": "click", "element": int(m.group(1)) if m else -1, "detail": "", "text": "", "option": "", "key": "",
                          "reason": "that moves the form on"}
                reply = {"choices": [{"message": {"role": "assistant", "content": json.dumps(answer)}, "finish_reason": "stop"}],
                         "usage": {"prompt_tokens": 100, "completion_tokens": 20}}
                data = json.dumps(reply).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def ai(self):
        conn = {"id": "c_test", "provider": "custom", "name": "Test AI", "base_url": self.url, "style": "openai", "key": "sk-test-xyz",
                "model": "fake-1", "headers": {}, "price_in": 0, "price_out": 0, "json_mode": "schema", "vision": False}
        return {"connections": [conn], "jobs": {"signup": "c_test"}, "backup": []}


@need_browser
def test_wording_no_rule_knows_is_moved_on_by_the_ai_rescue(b):
    fake = FakeAI(["Onward", "Step inside"])
    try:
        result, values, events, out = b.go([S(b, "weird")], settings={"rescue": "auto"}, ai=fake.ai())
    finally:
        fake.server.shutdown()
    assert result["status"] == "ok", said(events)
    assert fake.asked, "the AI was asked"
    assert "sk-test-xyz" not in said(events)
    route = [o for o in out if o.get("kind") == "route"][-1]["route"]
    assert route["fixes"], "what the AI did is kept for next time"


@need_browser
def test_the_step_s_which_ai_keeps_to_an_ai_on_this_computer_or_online(b):
    fake = FakeAI(["Onward", "Step inside"])         # at 127.0.0.1 with the Custom provider: an AI on this computer
    try:
        result, _values, events, _out = b.go([S(b, "weird", ai="online")], settings={"rescue": "auto"}, ai=fake.ai())
        assert result["status"] != "ok" and not fake.asked, said(events)
        assert "it is set to use an online AI, and none is set up" in said(events)
        result, values, events, _out = b.go([S(b, "weird", ai="local")], settings={"rescue": "auto"}, ai=fake.ai())
        assert result["status"] == "ok" and fake.asked, said(events)
    finally:
        fake.server.shutdown()
