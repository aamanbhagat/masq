"""Practice sign-up sites and a fake Gmail for the sign-up engine's tests, served by testsite.py under /su/ and /mail/.

Each site has its own shape of sign-up: a magic link only, email first then password, a mail code before the
details, everything on one page with a code after, a German one, one in a frame, one that wants a phone, one that
wants a card, one whose email is already taken (reset by mail), one that greets like a finished sign-up and is slow, one with wording no rule knows (the AI rescue's).
Mails the sites send go to an outbox the fake Gmail reads, laid out the way Gmail lays out its own pages (the parts
the engine reads), and titled with the mailbox's address as Gmail's is."""
from __future__ import annotations

import html
import json
import secrets
import time
from typing import Any
from urllib.parse import parse_qs, quote, urlparse

CSS = """<style>body{font:15px/1.5 -apple-system,Arial,sans-serif;margin:0}header{display:flex;justify-content:space-between;align-items:center;
padding:12px 24px;border-bottom:1px solid #ddd}main{max-width:520px;margin:30px auto;padding:0 20px}label{display:block;margin-top:12px}
input,select,button{font:inherit;padding:7px 10px;margin:4px 0}button.primary{background:#2a5bd7;color:#fff;border:0;border-radius:6px;padding:9px 18px}
.err{color:#b00020}.boxes input{width:34px;text-align:center}.pop{position:fixed;inset:0;background:rgba(0,0,0,.45);display:grid;place-items:center;z-index:50}
.pop>div{background:#fff;padding:24px;border-radius:10px;width:360px}footer{margin-top:60px;padding:20px;border-top:1px solid #ddd;color:#666}</style>"""


def page(title: str, body: str, *, header: str = "", script: str = "", lang: str = "en") -> str:
    return (f"<!doctype html><html lang={lang}><meta charset=utf-8><title>{html.escape(title)}</title>{CSS}"
            f"<header><b>{html.escape(title.split(' - ')[-1])}</b><nav>{header}</nav></header><main>{body}</main>"
            f"<footer><form id=news><input type=email placeholder='Your email' aria-label='Newsletter email'><button>Subscribe</button></form>"
            f"<a href='/privacy'>Privacy</a></footer><script>{POST_JS}{script}</script></html>")


POST_JS = """const post = async (url, data) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  return r.json(); };
const $ = (s) => document.querySelector(s);
const send = (form, url, pick) => $(form).addEventListener('submit', async (e) => { e.preventDefault();
  const got = await post(url, pick()); if (got.error) { $('.err').textContent = got.error; return; } location.href = got.next; });
"""


class State:
    def __init__(self) -> None:
        self.users: dict[str, dict[str, dict]] = {}       # site -> email -> {password, verified, username, ...}
        self.codes: dict[tuple[str, str], str] = {}       # (site, email) -> code
        self.tokens: dict[str, tuple[str, str, str]] = {} # token -> (site, email, what)
        self.outbox: list[dict] = []                      # mails
        self.taken_names = {"johnsmith", "john.smith"}
        self.owner = "pat.doe@gmail.com"                  # the fake Gmail's account
        self.events: list[str] = []
        self.port = 0

    def mail(self, to: str, site: str, subject: str, body_html: str, sender: str | None = None) -> None:
        mid = secrets.token_hex(8)
        self.outbox.append({"id": mid, "thread": secrets.token_hex(6), "to": to, "from": sender or f"no-reply@{site}",
                            "name": site.title(), "subject": subject, "html": body_html, "at": time.time(), "unread": True})


def _site_host(state: State) -> str:
    return "127.0.0.1"


def handle(path: str, query: str, method: str, body: Any, cookies: str, state: State) -> tuple[int, str, str, dict] | None:
    """(status, content type, body, extra headers) for /su/ and /mail/ paths, or None."""
    if path.startswith("/mail/"):
        return _mail(path, query, method, body, state)
    if not path.startswith("/su/"):
        return None
    parts = path.strip("/").split("/")
    site = parts[1] if len(parts) > 1 else ""
    step = "/".join(parts[2:])
    host = "127.0.0.1"
    sender_site = host                               # the practice sites all live on this host
    q = {k: v[0] for k, v in parse_qs(query).items()}
    if method == "POST":
        return _api(site, step, body if isinstance(body, dict) else {}, state, sender_site)
    fn = PAGES.get(site)
    if fn is None:
        return 404, "text/plain", "no such practice site", {}
    got = fn(step, q, state, cookies)
    if got is None:
        return 404, "text/plain", "not found", {}
    if isinstance(got, tuple):
        return got
    return 200, "text/html; charset=utf-8", got, {}


def ok(next_url: str) -> tuple[int, str, str, dict]:
    return 200, "application/json", json.dumps({"next": next_url}), {}


def err(text: str) -> tuple[int, str, str, dict]:
    return 200, "application/json", json.dumps({"error": text}), {}


def _api(site: str, step: str, d: dict, st: State, host: str) -> tuple[int, str, str, dict]:
    email = (d.get("email") or "").strip().lower()
    users = st.users.setdefault(site, {})
    st.events.append(f"{site}:{step}")
    if step == "email":
        if "@" not in email:
            return err("Enter a valid email address.")
        if site == "taken" and email in users and users[email].get("password"):
            return err("An account with this email already exists. Log in instead.")
        users.setdefault(email, {})
        if site == "magic":
            tok = secrets.token_hex(10)
            st.tokens[tok] = (site, email, "verify")
            st.mail(email, host, "Your sign-in link for Magic", f"<p>Hi! Click below to finish signing up to Magic.</p>"
                    f"<p><a href='http://127.0.0.1:{st.port}/su/magic/verify?t={tok}'>Sign in to Magic</a></p>"
                    f"<p style='color:#999'>Order 556677 · © 2026 Magic Inc. <a href='http://127.0.0.1:{st.port}/unsubscribe'>Unsubscribe</a></p>")
            return ok(f"/su/magic/sent?e={quote(email)}")
        if site == "codefirst":
            code = "%06d" % secrets.randbelow(10 ** 6)
            st.codes[(site, email)] = code
            st.mail(email, host, "Your Codefirst verification code", f"<p>Use this code to continue. It expires in 10 minutes.</p>"
                    f"<p style='font-size:28px;letter-spacing:4px'><b>{code}</b></p><p>Call us at 0800 123 4567 · 2026</p>")
            return ok(f"/su/codefirst/code?e={quote(email)}")
        if site == "slow":
            return ok(f"/su/slow/code?e={quote(email)}")             # its first mail never comes
        return ok(f"/su/{site}/password?e={quote(email)}")
    if step == "again":
        code = st.codes[(site, email)] = "%06d" % secrets.randbelow(10 ** 6)
        st.mail(email, host, f"{code} is your Slow code", f"<p>Your verification code is {code}</p>")
        return ok("")
    if step == "password":
        pw = d.get("password") or ""
        if len(pw) < 10:
            return err("Use at least 10 characters.")
        u = users.setdefault(email, {})
        u["password"] = pw
        if site in ("emailfirst", "iframe"):
            tok = secrets.token_hex(10)
            st.tokens[tok] = (site, email, "verify")
            st.mail(email, host, f"Confirm your email for {site.title()}", f"<p>Welcome to {site.title()}!</p>"
                    f"<p><a href='http://127.0.0.1:{st.port}/unsubscribe'>Manage preferences</a></p>"
                    f"<p><a href='http://127.0.0.1:{st.port}/su/{site}/verify?t={tok}'>Confirm email address</a></p>")
            return ok(f"/su/{site}/check")
        if site == "card":
            return ok("/su/card/billing")
        if site == "taken":
            return ok("/su/taken/app")
        return ok(f"/su/{site}/app")
    if step == "code":
        want = st.codes.get((site, email))
        if not want or (d.get("code") or "").replace(" ", "") != want:
            return err("That code is incorrect.")
        if site == "slow":
            time.sleep(7)
        users.setdefault(email, {})["verified"] = True
        return ok(f"/su/{site}/details?e={quote(email)}" if site == "codefirst" else f"/su/{site}/plan")
    if step == "details":
        name = (d.get("username") or "").lower()
        if name in st.taken_names:
            return err("That username is already taken.")
        if not d.get("terms"):
            return err("Please accept the terms.")
        if d.get("marketing"):
            return err("TEST: the marketing box should have been left unticked.")
        users.setdefault(email, {}).update(d)
        return ok("/su/codefirst/done")
    if step == "onepage":
        if (d.get("password") or "") != (d.get("confirm") or "") or len(d.get("password") or "") < 8:
            return err("Passwords must match and be at least 8 characters.")
        if not d.get("terms"):
            return err("You must agree to the terms.")
        users.setdefault(email, {}).update(d)
        code = "%06d" % secrets.randbelow(10 ** 6)
        st.codes[(site, email)] = code
        st.mail(email, host, f"{code} is your Onepage code", f"<p>Your verification code is {code}</p><p>Thanks, the Onepage team</p>")
        return ok(f"/su/onepage/code?e={quote(email)}")
    if step == "de":
        if not d.get("agb"):
            return err("Bitte akzeptieren Sie die AGB.")
        users.setdefault(email, {}).update(d)
        return ok("/su/de/fertig")
    if step == "phone":
        return err("Enter your phone number.")
    if step == "reset":
        tok = secrets.token_hex(10)
        st.tokens[tok] = (site, email, "reset")
        st.mail(email, host, f"Reset your {site.title()} password", f"<p>Someone asked to reset your password.</p>"
                f"<p><a href='http://127.0.0.1:{st.port}/su/{site}/newpw?t={tok}'>Reset password</a></p>")
        return ok(f"/su/{site}/resetsent")
    if step == "newpw":
        tok = d.get("t") or ""
        if tok not in st.tokens:
            return err("This link has expired.")
        s2, e2, _w = st.tokens.pop(tok)
        if len(d.get("password") or "") < 10:
            return err("Use at least 10 characters.")
        users.setdefault(e2, {})["password"] = d["password"]
        return ok(f"/su/{s2}/app")
    if step == "login":
        u = users.get(email) or {}
        if not u.get("password") or u["password"] != d.get("password"):
            return err("Incorrect email or password.")
        return ok(f"/su/{site}/app")
    if step == "weird":
        users.setdefault(email, {})
        return ok("/su/weird/app")
    return err("unknown step")


def _form(fields: str, button: str, api: str, pick: str, *, err_first: bool = False, extra: str = "") -> tuple[str, str]:
    body = f"<form id=f>{fields}<p class=err role=alert></p><button class=primary type=submit>{button}</button>{extra}</form>"
    return body, f"send('#f', {json.dumps(api)}, () => ({pick}));"


def _e(q: dict) -> str:
    return html.escape(q.get("e") or "")


# ---- the practice sites ----

def magic(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Home - Magic", "<h1>Notes that think with you</h1><p>Write, plan and share.</p>",
                    header="<a href='/su/magic/login'>Log in</a> <a class=primary href='/su/magic/start'>Get started free</a>")
    if step == "start":
        body, js = _form("<label for=email>Email</label><input id=email type=email autocomplete=email>", "Continue with email",
                         "/su/magic/email", "{email: $('#email').value}",
                         extra="<p><button type=button>Continue with Apple</button></p>")
        return page("Sign up - Magic", "<h1>Create your account</h1>" + body, script=js)
    if step == "sent":
        return page("Check your inbox - Magic", f"<h1>Check your email</h1><p>We sent a magic link to {_e(q)}. Click it to continue.</p>"
                    "<button>Resend link</button>")
    if step == "verify":
        tok = q.get("t") or ""
        if tok not in st.tokens:
            return page("Expired - Magic", "<h1>This link has expired</h1>")
        st.tokens.pop(tok)
        return page("Welcome - Magic", "<h1>What will you use Magic for?</h1><label><input type=radio name=use> Work</label>"
                    "<label><input type=radio name=use> Personal</label><p><button onclick=\"location.href='/su/magic/app?tour=1'\">Continue</button> "
                    "<button onclick=\"location.href='/su/magic/app?tour=1'\">Skip</button></p>")
    if step == "app":
        tour = ("<div class=pop role=dialog aria-modal=true id=tour><div><b>Welcome to Magic!</b><p>Step 1 of 3: this is your sidebar.</p>"
                "<button onclick=\"this.closest('.pop').remove()\">Skip tour</button> <button>Next</button></div></div>") if q.get("tour") else ""
        return page("Dashboard - Magic", "<h1>Your notes</h1><p>Nothing here yet.</p>" + tour,
                    header="<a href='#' aria-label='Account menu'>PD</a> <a href='/su/magic/'>Log out</a>")
    return None


def emailfirst(step: str, q: dict, st: State, ck: str, site: str = "emailfirst") -> Any:
    if step == "":
        return page(f"Home - {site.title()}", "<h1>Ship faster</h1><p>The tool for teams.</p>",
                    header=f"<a href='/su/{site}/login'>Sign in</a> <a href='/su/{site}/signup'>Sign up</a>")
    if step == "signup":
        body, js = _form("<label for=em>Work email</label><input id=em name=email type=email>", "Next", f"/su/{site}/email",
                         "{email: $('#em').value}", extra="<p><button type=button>Sign up with Google</button></p>")
        return page(f"Sign up - {site.title()}", "<h1>Create your account</h1>" + body, script=js)
    if step == "password":
        body, js = _form("<label for=pw>Create a password</label><input id=pw type=password autocomplete=new-password minlength=10>"
                         "<small>At least 10 characters.</small>", "Create account", f"/su/{site}/password",
                         f"{{email: {json.dumps(q.get('e') or '')}, password: $('#pw').value}}")
        return page(f"Password - {site.title()}", f"<h1>Choose a password</h1><p>for {_e(q)}</p>" + body, script=js)
    if step == "check":
        return page(f"Verify - {site.title()}", "<h1>Verify your email</h1><p>We've sent a confirmation link to your inbox.</p>")
    if step == "verify":
        tok = q.get("t") or ""
        if tok not in st.tokens:
            return page("Expired", "<h1>This link has expired</h1>")
        s2, email, _w = st.tokens.pop(tok)
        st.users.setdefault(s2, {}).setdefault(email, {})["verified"] = True
        return page(f"Verified - {site.title()}", "<h1>Email verified</h1><p>You're all set.</p><p><a href='/su/%s/app'>Go to your dashboard</a></p>" % site,
                    header="<a href='#'>Sign out</a>")
    if step == "app":
        return page(f"Dashboard - {site.title()}", "<h1>Dashboard</h1>", header="<a href='#'>Sign out</a>")
    if step == "login":
        body, js = _form("<label for=em>Email</label><input id=em type=email autocomplete=username>"
                         "<label for=pw>Password</label><input id=pw type=password autocomplete=current-password>", "Log in",
                         f"/su/{site}/login", "{email: $('#em').value, password: $('#pw').value}",
                         extra=f"<p><a href='/su/{site}/forgot'>Forgot password?</a></p>")
        return page(f"Log in - {site.title()}", "<h1>Welcome back</h1>" + body, script=js)
    if step == "forgot":
        body, js = _form("<label for=em>Email</label><input id=em type=email>", "Send reset link", f"/su/{site}/reset", "{email: $('#em').value}")
        return page(f"Reset - {site.title()}", "<h1>Reset your password</h1>" + body, script=js)
    if step == "resetsent":
        return page(f"Reset - {site.title()}", "<h1>Check your email</h1><p>We sent a reset link.</p>")
    if step == "newpw":
        body, js = _form("<label for=pw>New password</label><input id=pw type=password autocomplete=new-password>", "Save password",
                         f"/su/{site}/newpw", f"{{t: {json.dumps(q.get('t') or '')}, password: $('#pw').value}}")
        return page(f"New password - {site.title()}", "<h1>Choose a new password</h1>" + body, script=js)
    return None


def taken(step: str, q: dict, st: State, ck: str) -> Any:
    return emailfirst(step, q, st, ck, site="taken")


def codefirst(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Home - Codefirst", "<h1>Learn anything</h1><button onclick=\"document.getElementById('nl').hidden=false\">About</button>"
                    "<div class=pop id=nl><div><b>Get 10% off!</b><p>Join our newsletter.</p><input type=email placeholder=Email>"
                    "<button>Subscribe</button> <button aria-label=Close onclick=\"this.closest('.pop').remove()\">×</button></div></div>",
                    header="<a href='/su/codefirst/join'>Join us</a>")
    if step == "join":
        body, js = _form("<label for=email>Email address</label><input id=email type=email>", "Continue", "/su/codefirst/email",
                         "{email: $('#email').value}")
        return page("Join - Codefirst", "<h1>Join Codefirst</h1>" + body, script=js)
    if step == "code":
        boxes = "".join(f"<input class=c maxlength=1 inputmode=numeric aria-label='Digit {i + 1}'>" for i in range(6))
        js = """const cs = [...document.querySelectorAll('.c')]; cs.forEach((c, i) => c.addEventListener('input', () => { if (c.value && cs[i + 1]) cs[i + 1].focus(); }));
send('#f', '/su/codefirst/code', () => ({email: %s, code: cs.map((c) => c.value).join('')}));""" % json.dumps(q.get("e") or "")
        return page("Verify - Codefirst", f"<h1>Enter the code</h1><p>We sent a 6-digit code to {_e(q)}.</p>"
                    f"<form id=f><div class=boxes>{boxes}</div><p class=err role=alert></p><button class=primary>Verify</button>"
                    "<button type=button>Resend code</button></form>", script=js)
    if step == "details":
        days = "".join(f"<option>{d}</option>" for d in range(1, 32))
        months = "".join(f"<option value={i + 1}>{m}</option>" for i, m in enumerate(["January", "February", "March", "April", "May", "June", "July",
                                                                                      "August", "September", "October", "November", "December"]))
        years = "".join(f"<option>{y}</option>" for y in range(2012, 1920, -1))
        countries = "".join(f"<option value={c}>{n}</option>" for c, n in [("US", "United States"), ("DE", "Germany"), ("IN", "India"),
                                                                           ("FR", "France"), ("BR", "Brazil"), ("JP", "Japan"), ("GB", "United Kingdom")] * 5)
        fields = ("<label for=fn>First name</label><input id=fn autocomplete=given-name><label for=ln>Last name</label><input id=ln autocomplete=family-name>"
                  "<label for=un>Username</label><input id=un name=username><label>Date of birth</label>"
                  f"<select id=bd aria-label=Day><option value=''>Day</option>{days}</select><select id=bm aria-label=Month><option value=''>Month</option>{months}</select>"
                  f"<select id=by aria-label=Year><option value=''>Year</option>{years}</select>"
                  f"<label for=co>Country</label><select id=co><option value=''>Choose…</option>{countries}</select>"
                  "<label for=pw>Password</label><input id=pw type=password minlength=10>"
                  "<label><input type=checkbox id=terms> I agree to the Terms of Service and Privacy Policy</label>"
                  "<label><input type=checkbox id=mk checked> Send me tips and special offers</label>"
                  "<label for=ref>Referral code (optional)</label><input id=ref name=referral>")
        pick = ("{email: %s, first: $('#fn').value, last: $('#ln').value, username: $('#un').value, day: $('#bd').value, month: $('#bm').value, "
                "year: $('#by').value, country: $('#co').value, password: $('#pw').value, terms: $('#terms').checked, marketing: $('#mk').checked, "
                "referral: $('#ref').value}") % json.dumps(q.get("e") or "")
        body, js = _form(fields, "Create my account", "/su/codefirst/details", pick)
        return page("Details - Codefirst", "<h1>Tell us about you</h1>" + body, script=js)
    if step == "done":
        return page("Welcome - Codefirst", "<h1>You're all set</h1><p>Your account has been created.</p>"
                    "<div class=pop role=dialog><div><b>What's new</b><p>Courses now have quizzes.</p><button onclick=\"this.closest('.pop').remove()\">Got it</button>"
                    " <button>Upgrade to Pro</button></div></div>", header="<a href='#'>My account</a>")
    return None


def onepage(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        countries = "".join(f"<option value={c}>{n}</option>" for c, n in [("US", "United States"), ("DE", "Germany"), ("IN", "India"), ("FR", "France"),
                                                                           ("BR", "Brazil"), ("CA", "Canada"), ("AU", "Australia"), ("ES", "Spain"),
                                                                           ("MX", "Mexico"), ("JP", "Japan")] * 4)
        fields = ("<label for=name>Full name</label><input id=name autocomplete=name><label for=em>Email</label><input id=em type=email>"
                  "<label for=pw>Password</label><input id=pw type=password><label for=pw2>Confirm password</label><input id=pw2 type=password>"
                  f"<label for=co>Country/Region</label><select id=co>{countries}</select><label for=dob>Date of birth</label><input id=dob type=date>"
                  "<label><input type=checkbox id=t> I accept the terms and conditions</label>")
        pick = "{email: $('#em').value, name: $('#name').value, password: $('#pw').value, confirm: $('#pw2').value, country: $('#co').value, dob: $('#dob').value, terms: $('#t').checked}"
        body, js = _form(fields, "Sign up", "/su/onepage/onepage", pick)
        return page("Register - Onepage", "<h1>Create an account</h1>" + body, script=js, header="<a href='/su/onepage/login'>Log in</a>")
    if step == "code":
        body, js = _form("<label for=code>Verification code</label><input id=code autocomplete=one-time-code maxlength=6 inputmode=numeric>",
                         "Verify", "/su/onepage/code", "{email: %s, code: $('#code').value}" % json.dumps(q.get("e") or ""))
        return page("Verify - Onepage", f"<h1>Check your email</h1><p>Enter the code we sent to {_e(q)}.</p>" + body, script=js)
    if step == "plan":
        return page("Plans - Onepage", "<h1>Choose a plan</h1><div><h3>Free</h3><p>$0/month</p><button onclick=\"location.href='/su/onepage/app?tour=1'\">Start with Free</button></div>"
                    "<div><h3>Pro</h3><p>$12/month</p><button>Start free trial</button></div>")
    if step == "app":
        tour = ""
        if q.get("tour"):
            tour = ("<div class=pop role=dialog id=tour><div><p id=step>Step 1 of 3</p><button id=nx onclick=\"const s=document.getElementById('step');"
                    "const n=+s.textContent.split(' ')[1]; if(n>=3){this.closest('.pop').remove()} else {s.textContent='Step '+(n+1)+' of 3'}\">Next</button>"
                    " <button>Invite your team</button></div></div>")
        return page("Home - Onepage", "<h1>Welcome to Onepage</h1>" + tour, header="<a href='#'>Log out</a>")
    return None


def de(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Start - Kontor", "<h1>Willkommen</h1>", header="<a href='/su/de/registrieren'>Konto erstellen</a>", lang="de")
    if step == "registrieren":
        fields = ("<label for=v>Vorname</label><input id=v><label for=n>Nachname</label><input id=n><label for=em>E-Mail-Adresse</label><input id=em type=email>"
                  "<label for=pw>Passwort</label><input id=pw type=password><label><input type=checkbox id=agb> Ich akzeptiere die AGB und die Datenschutzerklärung</label>")
        body, js = _form(fields, "Weiter", "/su/de/de", "{email: $('#em').value, v: $('#v').value, n: $('#n').value, password: $('#pw').value, agb: $('#agb').checked}")
        return page("Registrieren - Kontor", "<h1>Registrieren</h1>" + body, script=js, lang="de")
    if step == "fertig":
        return page("Fertig - Kontor", "<h1>Ihr Konto wurde erstellt</h1>", header="<a href='#'>Abmelden</a>", lang="de")
    return None


def iframe(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Home - Framed", "<h1>Framed</h1>", header="<a href='/su/iframe/signup'>Create account</a>")
    if step == "signup":
        return page("Sign up - Framed", "<h1>Sign up</h1><iframe src='/su/iframe/inner' name=auth width=460 height=320></iframe>")
    if step == "inner":
        body, js = _form("<label for=em>Email</label><input id=em type=email>", "Continue", "/su/iframe/email", "{email: $('#em').value}")
        helpers = POST_JS.replace("location.href = got.next", "top.location.href = got.next")    # the whole page moves on
        return f"<!doctype html><meta charset=utf-8>{CSS}{body}<script>{helpers}{js}</script>"
    return emailfirst(step, q, st, ck, site="iframe")


def phone(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Home - Phoney", "<h1>Phoney</h1>", header="<a href='/su/phone/signup'>Sign up</a>")
    if step == "signup":
        body, js = _form("<label for=ph>Phone number</label><input id=ph type=tel required>", "Send code", "/su/phone/phone", "{}")
        return page("Sign up - Phoney", "<h1>Verify your phone</h1><p>We'll text you a code.</p>" + body, script=js)
    return None


def slow(step: str, q: dict, st: State, ck: str) -> Any:
    """A home page that greets like a finished sign-up and talks prices; a code that has to be asked for twice and is
    checked slowly, with nothing on the page saying so."""
    if step == "":
        return page("Welcome to Slow", "<h1>Welcome to Slow</h1><p>Tell us about your team and we help. Pricing: $12 per month.</p>",
                    header="<a href='#'>Pricing</a> <a href='/su/slow/login'>Log in</a> <a href='/su/slow/signup'>Sign up</a>")
    if step == "signup":
        body, js = _form("<label>Address</label><input id=email>", "Next", "/su/slow/email", "{email: $('#email').value}")
        return page("Sign up - Slow", "<h1>Create your account</h1>" + body, script=js)
    if step == "code":
        body, js = _form("<label for=c>Code</label><input id=c autocomplete=one-time-code maxlength=6>", "Verify", "/su/slow/code",
                         "{email: %s, code: $('#c').value}" % json.dumps(q.get("e") or ""))
        js += "$('#again').addEventListener('click', () => post('/su/slow/again', {email: %s}));" % json.dumps(q.get("e") or "")
        return page("Verify - Slow", f"<h1>Enter the code</h1><p>We sent it to {_e(q)}.</p>" + body + "<button id=again>Send again</button>", script=js)
    if step == "plan":
        return page("Dashboard - Slow", "<h1>Dashboard</h1>", header="<a href='#'>Sign out</a>")
    return None


def card(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Home - Cardy", "<h1>Cardy</h1>", header="<a href='/su/card/signup'>Start free trial</a> <a href='/su/card/signup'>Create account</a>")
    if step == "signup":
        body, js = _form("<label for=em>Email</label><input id=em type=email><label for=pw>Password</label><input id=pw type=password>",
                         "Create account", "/su/card/password", "{email: $('#em').value, password: $('#pw').value}")
        return page("Sign up - Cardy", "<h1>Sign up</h1>" + body, script=js)
    if step == "billing":
        return page("Billing - Cardy", "<h1>Add a payment method</h1><label for=cc>Card number</label><input id=cc autocomplete=cc-number>"
                    "<label for=cvc>CVC</label><input id=cvc autocomplete=cc-csc><button class=primary>Start trial</button>")
    return None


def weird(step: str, q: dict, st: State, ck: str) -> Any:
    if step == "":
        return page("Home - Oddly", "<h1>Oddly</h1>", header="<a href='/su/weird/door'>Step inside ▸</a>")
    if step == "door":
        body, js = _form("<label for=em>Where do we write to you?</label><input id=em type=email>", "Onward ▸▸", "/su/weird/weird",
                         "{email: $('#em').value}")
        js = js.replace("$('#f').addEventListener('submit'", "$('#f').addEventListener('submit'")
        return page("Door - Oddly", "<h1>Hello, traveller</h1>" + body.replace("type=submit", "type=button onclick=\"document.getElementById('f').requestSubmit()\""), script=js)
    if step == "app":
        return page("Inside - Oddly", "<h1>You're in</h1>", header="<a href='#'>Log out</a>")
    return None


PAGES = {"magic": magic, "emailfirst": emailfirst, "codefirst": codefirst, "onepage": onepage, "de": de, "iframe": iframe,
         "phone": phone, "card": card, "taken": taken, "weird": weird, "slow": slow}


# ---------------------------------------------------------------------------
# The fake Gmail
# ---------------------------------------------------------------------------

GMAIL_PAGE = """<!doctype html><meta charset=utf-8><title>Inbox - OWNER - Gmail</title>
<style>body{font:14px Arial;margin:0}#main{padding:10px}tr.zA{cursor:pointer}tr.zA td{padding:6px 10px;border-bottom:1px solid #eee}.zE{font-weight:bold}</style>
<div role=navigation><a href="#inbox">Inbox</a></div><div role=main id=main></div>
<a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Pat Doe (OWNER)">PD</a>
<script>
const main = document.getElementById('main');
const draw = async () => {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('search/') && h.split('/').length === 2) {
    const r = await fetch('/mail/api/search?q=' + encodeURIComponent(h.slice(7))); const rows = await r.json();
    if (!rows.length) { main.innerHTML = '<table><tr><td class=TC>No messages matched your search</td></tr></table>'; return; }
    main.innerHTML = '<table>' + rows.map((m) => `<tr class="zA ${m.unread ? 'zE' : ''}" data-id="${m.id}"><td><span class="zF" email="${m.from}" name="${m.name}">${m.name}</span></td>`
      + `<td><span class="bog"><span data-legacy-thread-id="${m.thread}">${m.subject}</span></span> <span class="y2">${m.snippet}</span></td></tr>`).join('') + '</table>';
    for (const tr of main.querySelectorAll('tr.zA')) tr.addEventListener('click', () => { location.hash = 'search/' + h.slice(7) + '/' + tr.dataset.id; });
    return;
  }
  const id = h.split('/').pop();
  if (h.includes('/') && id) {
    const r = await fetch('/mail/api/msg?id=' + id); const m = await r.json();
    document.title = m.subject + ' - OWNER - Gmail';
    main.innerHTML = `<h2 class="hP">${m.subject}</h2><div class="adn ads" data-message-id="${m.id}"><span class="gD" email="${m.from}" name="${m.name}">${m.name}</span>`
      + ` to <span class="g2" email="${m.to}">me</span> <span class="g3" title="${m.date}">${m.date}</span><div class="a3s aiL">${m.html}</div></div>`
      + '<div role=button aria-label="Archive" data-tooltip="Archive" act="7" onclick="fetch(\\'/mail/api/archive?id=' + m.id + '\\')">Archive</div>';
    return;
  }
  main.innerHTML = '<p>Inbox</p>';
};
addEventListener('hashchange', draw); draw();
</script>"""


def _mail(path: str, query: str, method: str, body: Any, st: State) -> tuple[int, str, str, dict]:
    q = {k: v[0] for k, v in parse_qs(query).items()}
    if path.startswith("/mail/u/"):
        return 200, "text/html; charset=utf-8", GMAIL_PAGE.replace("OWNER", st.owner), {}
    if path == "/mail/api/search":
        import re
        text = q.get("q") or ""
        after = re.search(r"after:(\d+)", text)
        to = re.search(r"to:\(([^)]+)\)", text)
        rows = [m for m in reversed(st.outbox) if (not after or m["at"] >= int(after.group(1))) and (not to or m["to"] == to.group(1))
                and m["to"] == st.owner and not m.get("archived")]
        return 200, "application/json", json.dumps([{**m, "snippet": re.sub("<[^>]+>", " ", m["html"])[:80]} for m in rows]), {}
    if path == "/mail/api/msg":
        m = next((m for m in st.outbox if m["id"] == q.get("id")), None)
        if not m:
            return 404, "application/json", "{}", {}
        m["unread"] = False
        import email.utils
        return 200, "application/json", json.dumps({**m, "date": email.utils.formatdate(m["at"], localtime=False)}), {}
    if path == "/mail/api/archive":
        for m in st.outbox:
            if m["id"] == q.get("id"):
                m["archived"] = True
        return 200, "application/json", "{}", {}
    return 404, "text/plain", "", {}
