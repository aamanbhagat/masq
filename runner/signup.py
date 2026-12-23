"""The sign-up engine: the Sign up, Log in, Get email code, Get 2FA code, Check account and Close tutorials steps.

A sign-up is a loop over screens, not a script: look at the screen (screen.py), say what kind it is, do that kind's
job with the flow's own humanized steps (fill the fields, tick what must be ticked, press the button that moves on),
and check that the screen moved on. The order of a site's screens doesn't matter: email first or password first, the
mail code before or after the password, one page or six. When the rules can't move a screen on, the AI is asked
(AI rescue), within the person's limits; what worked is saved in the site's route so the next run needs no AI.

Rules fixed here, not options: one account per site per profile; at most SITE_DAILY new accounts on a site in 24 h
across all profiles; social networks, review sites, mail providers, gambling and referral or bonus sign-ups refused;
the profile's own details only (no made-up names or birthdays, no throwaway mail); a phone number, a card or an
identity check stops the run for the person."""
from __future__ import annotations

import asyncio
import json
import re
import secrets as secretslib
import string
import time
import unicodedata
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import mailbox
import screen as screenlib
import signup_words as words
import tutorials
from flow import FlowError, Run, Stopped, first_line, to_number, to_text, truthy

MAX_SCREENS = 28          # screens one sign-up goes through at most
SITE_DAILY = 3            # new accounts on one site in 24 hours, all profiles together
SAME_SCREEN = 2           # looks at an unchanged screen after a press before it counts as stuck
RESCUES_PER_SCREEN = 3

# Sites the engine never makes accounts on (and their whole kind, by name).
REFUSED_SITES = {
    # social networks and messengers
    "facebook.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "reddit.com", "linkedin.com", "snapchat.com",
    "pinterest.com", "threads.net", "tumblr.com", "vk.com", "ok.ru", "weibo.com", "quora.com", "discord.com", "telegram.org",
    "whatsapp.com", "bsky.app", "mastodon.social", "twitch.tv", "youtube.com", "kick.com", "clubhouse.com", "bereal.com",
    "tinder.com", "bumble.com", "hinge.co", "badoo.com", "okcupid.com", "match.com",
    # reviews, ratings, votes
    "trustpilot.com", "yelp.com", "tripadvisor.com", "g2.com", "capterra.com", "sitejabber.com", "glassdoor.com",
    "producthunt.com", "imdb.com", "goodreads.com", "rottentomatoes.com", "change.org", "avaaz.org", "indeed.com",
    "consumeraffairs.com", "reviews.io", "bbb.org", "feefo.com",
    # mail providers (no mailboxes made by the engine)
    "google.com", "gmail.com", "outlook.com", "live.com", "hotmail.com", "microsoft.com", "yahoo.com", "proton.me",
    "protonmail.com", "icloud.com", "apple.com", "aol.com", "gmx.com", "gmx.net", "gmx.de", "web.de", "zoho.com", "yandex.com",
    "yandex.ru", "mail.ru", "tutanota.com", "tuta.com", "mail.com", "fastmail.com", "hey.com", "rediffmail.com", "qq.com",
    "163.com", "naver.com", "daum.net", "seznam.cz", "libero.it", "orange.fr", "t-online.de",
}
REFUSED_WORDS = re.compile(r"casino|poker|betting|sportsbook|bet365|1xbet|bingo|slots?\b|lottery|gambl|wager|"
                           r"(^|\.)bet[a-z0-9-]*\.|faucet|airdrop", re.I)
REFERRAL_PARAMS = re.compile(r"(?:^|[?&#])(ref|referral|referrer|refcode|ref_code|ref_id|invite|invite_code|invitation|"
                             r"promo|promocode|promo_code|coupon|aff|affid|aff_id|affiliate|partner_id|r)=", re.I)
CAPTCHA_FRAME = re.compile(r"recaptcha|challenges\.cloudflare|turnstile|hcaptcha", re.I)
SIGNUP_HREF = re.compile(r"sign[-_]?up|register|registration|join|create[-_]?account|get[-_]?started|onboarding|/start\b|"
                         r"new[-_]?account|enroll|/trial", re.I)
LOGIN_HREF = re.compile(r"log[-_]?in|sign[-_]?in|signin|auth|account/login|/session", re.I)
# Asks the site for its own mail ("Send code", "Send again"), and sends nothing of the person's.
SEND_MAIL = re.compile("|".join(sorted((re.escape(w) for w in words.NEXT + words.RESEND if words.has(w, ["send"])), key=len, reverse=True)))
MENU_WORDS = ["menu", "open menu", "navigation", "toggle navigation", "open navigation", "☰", "more"]


class NeedsYou(Exception):
    """The run stops here for the person, with what it was stuck on."""

    def __init__(self, reason: str, screen: str = "", suggestion: str = ""):
        super().__init__(reason)
        self.reason, self.screen, self.suggestion = reason, screen, suggestion


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------

def refused(url: str, block_list: list[str] | None = None) -> str | None:
    """Why the engine won't sign up at this address, or None."""
    site = mailbox.site_of(url)
    if not site:
        return "The site address is empty."
    for b in block_list or []:
        if mailbox.site_of(b) == site:
            return f"{site} is on your block list (Settings → Sign up)."
    if site in REFUSED_SITES:
        return (f"Masq doesn't make accounts on {site}: the sign-up engine leaves out social networks, review and rating "
                f"sites, mail providers and dating apps.")
    if REFUSED_WORDS.search(site):
        return f"Masq doesn't make accounts on {site}: the sign-up engine leaves out gambling and giveaway sites."
    if REFERRAL_PARAMS.search(urlparse(url).query or "") or REFERRAL_PARAMS.search("?" + (urlparse(url).fragment or "")):
        return "This address carries a referral, invite or promo code. The sign-up engine doesn't do referral or bonus sign-ups; use the site's own address."
    return None


def ascii_slug(text: str) -> str:
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", t.lower())


def usernames(details: dict, email: str, rng: Any, *, low: int = 3, high: int = 30, allowed: str = "a-z0-9._") -> list[str]:
    """Usernames to try in order: the preferred one, then ones made from the name (and the email's own part)."""
    first, last = ascii_slug(details.get("first_name") or ""), ascii_slug(details.get("last_name") or "")
    local = re.sub(r"[^a-z0-9]", "", (email.split("@")[0] if email else "").lower())
    out: list[str] = []
    pref = (details.get("username") or "").strip()
    if pref:
        out.append(pref)
    seps = [s for s in ("", ".", "_") if s == "" or s in allowed]
    if first and last:
        for sep in seps:
            out.append(first + sep + last)
        out += [first + last + str(rng.randint(10, 99)), first + seps[-1] + last + str(rng.randint(100, 999)),
                first[0] + last + str(rng.randint(10, 9999)), first + str(rng.randint(100, 9999))]
    elif first or local:
        base = first or local
        out += [base, base + str(rng.randint(10, 99)), base + str(rng.randint(100, 9999))]
    if local and local not in out:
        out.append(local)
    seen, good = set(), []
    for u in out:
        u = u[:high]
        if len(u) < low or u in seen:
            continue
        if "." not in allowed:
            u = u.replace(".", "")
        if "_" not in allowed:
            u = u.replace("_", "")
        seen.add(u)
        good.append(u)
    return good[:8]


def make_password(rng: Any, *, low: int = 0, high: int = 0, symbols: bool = True) -> str:
    """A strong password that fits the field: 16 characters unless the site says otherwise, with a capital, a small
    letter, a figure and (unless the site refuses them) a symbol, none of them easily confused."""
    n = max(16, low)
    if high:
        n = max(min(n, high), 4)          # never longer than the field takes: the site would get it cut off
    sym = "!@#$%*-_+?"
    pools = [string.ascii_uppercase.replace("O", "").replace("I", ""), string.ascii_lowercase.replace("l", ""), "23456789"]
    if symbols:
        pools.append(sym)
    sysrng = secretslib.SystemRandom()
    chars = [sysrng.choice(p) for p in pools]
    every = "".join(pools)
    chars += [sysrng.choice(every) for _ in range(n - len(chars))]
    sysrng.shuffle(chars)
    if not chars[0].isalpha():                # some sites want a letter first
        i = next(i for i, c in enumerate(chars) if c.isalpha())
        chars[0], chars[i] = chars[i], chars[0]
    return "".join(chars)


def age_on(birthday: str, today: date | None = None) -> int | None:
    try:
        y, m, d = (int(x) for x in birthday.split("-"))
        b = date(y, m, d)
    except Exception:
        return None
    t = today or date.today()
    return t.year - b.year - ((t.month, t.day) < (b.month, b.day))


def date_text(birthday: str, fmt: str) -> str:
    y, m, d = birthday.split("-")
    return fmt.replace("YYYY", y).replace("MM", m).replace("DD", d)


def date_format(f: dict, lang: str) -> str:
    """How a text field wants a date: from its placeholder or pattern, else by the page's language."""
    ph = (f.get("ph") or "") + " " + (f.get("label") or "")
    low = ph.lower()
    for want, fmt in (("yyyy-mm-dd", "YYYY-MM-DD"), ("dd/mm/yyyy", "DD/MM/YYYY"), ("mm/dd/yyyy", "MM/DD/YYYY"),
                      ("dd.mm.yyyy", "DD.MM.YYYY"), ("tt.mm.jjjj", "DD.MM.YYYY"), ("jj/mm/aaaa", "DD/MM/YYYY"),
                      ("dd-mm-yyyy", "DD-MM-YYYY"), ("mm-dd-yyyy", "MM-DD-YYYY"), ("yyyy/mm/dd", "YYYY/MM/DD")):
        if want in low:
            return fmt
    if lang.startswith("en-us") or lang == "en":
        return "MM/DD/YYYY"
    if lang.startswith(("de", "ru", "pl", "tr", "cs", "fi", "nb", "da")):
        return "DD.MM.YYYY"
    if lang.startswith(("ja", "zh", "ko", "hu", "sv", "lt")):
        return "YYYY-MM-DD"
    return "DD/MM/YYYY"


def password_rules(s: screenlib.Screen, f: dict) -> dict:
    """What the page says a password must be: its length limits and whether symbols are allowed."""
    text = words.norm(" ".join([f.get("error") or "", f.get("near") or "", s.text[:3000]]))
    low, cap = int(f.get("min") or 0), int(f.get("max") or 0)
    # The page's own words may be about anything ("at least 50 integrations", "max. 5 projects"): only lengths that fit a password.
    m = re.search(r"(?:at least|minimum(?: of)?|min\.?|mindestens|au moins|al menos|pelo menos|almeno)\s*(\d{1,2})", text)
    if m and int(m.group(1)) <= 32:
        low = max(low, int(m.group(1)))
    high = cap if 0 < cap < 200 else 0
    m = re.search(r"(?:at most|maximum(?: of)?|max\.?|no more than|höchstens)\s*(\d{1,3})", text)
    if m and int(m.group(1)) >= 8:
        high = int(m.group(1)) if not high else min(high, int(m.group(1)))
    m = re.search(r"(\d{1,2})\s*(?:-|to|–)\s*(\d{1,3})\s*characters", text)
    if m and int(m.group(1)) <= 32 and int(m.group(2)) >= 8:
        low, high = max(low, int(m.group(1))), min(int(m.group(2)), high or 200)
    symbols = not re.search(r"only letters and (numbers|digits)|letters and numbers only|no special characters|alphanumeric only", text)
    return {"low": low, "high": high, "symbols": symbols}


def never(label: str) -> bool:
    """A button Masq doesn't press (words.NEVER), unless all it says is "Send code" or the like (SEND_MAIL)."""
    return bool(words.has(label, words.NEVER) and re.search(r"\w", SEND_MAIL.sub("", words.norm(label))))


_BY_THE_KEY = {"this", "code", "with", "your", "from", "type", "then", "into", "text", "copy", "here", "that", "card"}


def totp_secret(text: str) -> str | None:
    """The authenticator key a page shows, in one piece or in groups of four. Plain words read like one too
    ("verification code from your"), so a key in groups has a figure in it, and one in one piece a figure or only capitals."""
    for m in re.finditer(r"(?<![A-Za-z0-9])(?:[A-Za-z2-7]{16,64}|[A-Za-z2-7]{4}(?: [A-Za-z2-7]{4}){3,15})(?![A-Za-z0-9])", text):
        groups = m.group(0).split(" ")
        while groups and groups[0].lower() in _BY_THE_KEY:             # "use this code jbsw y3dp …"
            groups.pop(0)
        while groups and groups[-1].lower() in _BY_THE_KEY:
            groups.pop()
        key = "".join(groups)
        if len(key) >= 16 and re.search(r"[A-Za-z]", key) and (re.search(r"\d", key) or len(groups) == 1 and key.isupper()):
            return key.upper()
    return None


def element_of(action: dict) -> int:
    """The number of the element an AI named, or -1: some models write null or "#3"."""
    m = re.search(r"-?\d+", str(action.get("element")))
    return int(m.group()) if m else -1


def saved_login(run: Run, url: str) -> Any:
    """The profile's saved login for a site: the site's own, else the one kept under this host or another of the site's."""
    logins = run.scope.fixed.get("logins") or {}
    site = mailbox.site_of(url)
    for key in (site, urlparse(url).hostname or ""):
        if key and key in logins:
            return logins[key]
    same = [login for key, login in logins.items() if mailbox.site_of(key) == site]
    return same[0] if len(same) == 1 else None


def month_option(options: list, month: int) -> str | None:
    """The option (its value) for a month number, in a month dropdown: by value, by figure, or by position."""
    real = [o for o in options if (o[0] or "").strip() not in ("", "0", "-1") or re.search(r"\w", o[1] or "")]
    real = [o for o in real if not words.has(o[1], ["month", "monat", "mois", "mes", "mês", "mese", "maand", "miesiąc", "месяц", "ay"]) or re.search(r"\d", o[1])]
    for o in real:
        if (o[0] or "").strip().lstrip("0") == str(month) or (o[1] or "").strip().lstrip("0") == str(month):
            return o[0]
    if len(real) >= 12:
        return real[month - 1][0]
    return None


def number_option(options: list, n: int) -> str | None:
    for o in options:
        if (o[1] or "").strip().lstrip("0") == str(n) or (o[0] or "").strip().lstrip("0") == str(n):
            return o[0]
    return None


# ---------------------------------------------------------------------------
# The engine
# ---------------------------------------------------------------------------

class Engine:
    def __init__(self, run: Run, p: dict, goal: str):
        self.run, self.p, self.goal = run, p, goal              # goal: signup | login | check
        self.w = run.world
        if self.w is None or self.w.ctx is None:
            raise FlowError("failed", "This step needs a browser.")
        if getattr(self.w, "signup", None) is None:
            raise FlowError("failed", "The Accounts steps work in a profile's own browser, not on a phone or a cloud browser.")
        self.cfg: dict = getattr(self.w, "signup", None) or {}
        self.settings: dict = self.cfg.get("settings") or {}
        self.details: dict = dict(self.cfg.get("details") or {})
        url = to_text(p.get("url") or p.get("site")).strip()
        if url and "://" not in url:
            url = "https://" + url
        self.url = url
        self.site = mailbox.site_of(url)
        self.rng = self.w.rng
        self.email = ""
        self.login_name = ""
        self.password: str | None = None
        self.totp: dict | None = None
        self.country = ""
        self.trail: list[str] = []
        self.sent_at = time.time()
        self.hosted: set[str] = set()      # hosted sign-up systems seen (mailbox.HOSTED)
        self.result: dict | None = None    # what the step saves (also when it then fails)
        self.rescues = 0
        self.rescue_on_screen: dict[str, int] = {}
        self.same: dict[str, int] = {}
        self.tried: dict[str, set] = {}
        self.names = []
        self.name_i = 0
        self.used = set(self.cfg.get("used_mails") or [])
        self.route: dict = dict((self.cfg.get("routes") or {}).get(self.site) or {})
        self.fixes: dict[str, dict] = {f.get("sig"): f.get("action") for f in self.route.get("fixes") or [] if f.get("sig")}
        self.new_fixes: dict[str, dict] = {}
        self.create_words: list[str] = list(self.route.get("words", {}).get("create") or [])
        self.closed: list[str] = []
        self.verified = False
        self.google_used = False
        self.google_failed = False
        self.reset_done = False
        self.want_reset = False            # taking over an address that already has an account: reset by mail
        self.went_home = False
        self.had = False                   # the profile's account here was begun before this step
        self.saved = False                 # this step has saved the account (so "working" is its own doing)
        self.resent: set[str] = set()
        self.code_tries = 0
        self.shots: list[str] = []
        self.account: dict = {}
        self.wait_mail = run.seconds(p.get("wait")) if to_text(p.get("wait")).strip() else float(self.settings.get("mail_wait") or 300)
        self.mail_kind = "imap" if (p.get("mail") == "imap" or self.details.get("mail") == "imap") else "gmail"
        import llm
        self.budget = llm.Budget(float(self.settings.get("rescue_budget", 0.20) or 0))

    # ---- reporting ----
    def log(self, message: str, level: str = "info") -> None:
        self.run.log(message, level)

    def out(self, event: dict) -> None:
        """A line for the core that must not be redacted (it carries the password, which the core stores encrypted)."""
        send = getattr(self.w, "out", None)
        if send is None:
            return
        try:
            send({"event": "signup", "profile": (self.w.profile or {}).get("id"), "run": getattr(self.w, "run_id", None), **event})
        except Exception:
            pass

    def save(self, status: str, note: str = "", screen: str = "", suggestion: str = "") -> None:
        self.account.update({"site": self.site, "url": self.url, "email": self.email, "username": self.account.get("username", ""),
                             "status": status, "note": note, "screen": screen, "suggestion": suggestion, "country": self.country,
                             "trail": self.trail[-40:], "has_totp": bool(self.totp), "shots": self.shots[-30:]})
        self.saved = True
        if status == "verified":
            self.account["verified_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.out({"kind": "account", "account": dict(self.account), "password": self.password, "totp": self.totp,
                  "login_name": self.login_name or self.email})
        self.remember()

    def remember(self) -> None:
        """The core's accounts and logins came once, when the run began: what this step did is added to them, for the
        run's later steps (a Log in after a Sign up, a Retry)."""
        self.cfg["accounts"] = [a for a in self.cfg.get("accounts") or [] if a.get("site") != self.site] + [dict(self.account)]
        logins = self.run.scope.fixed.get("logins")
        if self.password and logins is not None:
            from logins import Login
            logins[self.site] = Login(self.site, {"username": self.login_name or self.email, "password": self.password, "totp": self.totp}, logins)

    def mail_done(self, m: mailbox.Mail) -> None:
        """This mail's code or link was used: no later step takes it again, in this run or another."""
        self.used.add(m.key)
        self.cfg["used_mails"] = [*(self.cfg.get("used_mails") or []), m.key]
        self.out({"kind": "mail_used", "site": self.site, "key": m.key})

    def save_route(self) -> None:
        fixes = dict(self.fixes)
        fixes.update(self.new_fixes)
        route = {"site": self.site, "screens": self.trail[-30:],
                 "words": {"create": self.create_words[-8:], "next": list(self.route.get("words", {}).get("next") or [])[-8:]},
                 "fixes": [{"sig": k, "action": v} for k, v in list(fixes.items())[-40:]], "closed": self.closed[-20:],
                 "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        self.out({"kind": "route", "site": self.site, "route": route})

    async def shot(self, kind: str) -> None:
        """A small picture of the screen, kept a few days (Settings → Sign up), for seeing later where a run went wrong."""
        if not int(self.settings.get("shots_days", 7) or 0):
            return
        base = getattr(self.w, "state_dir", None)
        if not base:
            return
        try:
            folder = Path(base) / "runs" / "signup"
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / f"{self.site}-{time.strftime('%Y%m%d-%H%M%S')}-{len(self.shots) + 1:02d}-{kind}.jpg"
            await asyncio.wait_for(self.w.page.screenshot(path=str(path), type="jpeg", quality=45), 10)
            self.shots.append(str(path))
        except Exception:
            pass

    # ---- before the first screen ----
    async def prepare(self) -> None:
        why = refused(self.url, self.settings.get("block_list"))
        if why:
            raise FlowError("failed", why)
        self._sweep_shots()
        accounts = [a for a in self.cfg.get("accounts") or [] if a.get("site") == self.site]
        self.account = dict(accounts[0]) if accounts else {}
        saved = saved_login(self.run, self.url)
        if saved:
            self.login_name, self.password = saved["username"], saved["password"] or None
            self.totp = getattr(saved, "_totp", None)
        if self.goal == "signup":
            self.had = bool(self.account)
            have = self.account.get("status") in ("created", "verified", "existing", "working", "needs_you", "already")
            mode = self.p.get("exists") or "resume"
            if have and mode == "skip":
                raise _Skip(self.account)
            if have and mode == "fail":
                raise FlowError("failed", f"This profile already has an account on {self.site} ({self.account.get('status')}).")
            if not have and int((self.cfg.get("site_counts") or {}).get(self.site) or 0) >= SITE_DAILY:
                raise FlowError("failed", f"{SITE_DAILY} accounts were already made on {self.site} in the last 24 hours. "
                                          "The sign-up engine makes no more there today.")
        self.email = (self.details.get("address") or self.details.get("google_email") or "").strip().lower()
        if self.goal == "login" and not self.password:
            raise FlowError("failed", f"This profile has no saved login for {self.site}. Sign up first, or add the login in the profile's Logins tab.")
        if not self.email and self.login_name and "@" in self.login_name:
            self.email = self.login_name.lower()
        if self.mail_kind == "gmail" and (not self.email or not (self.details.get("first_name") or self.details.get("last_name"))) and self.goal == "signup":
            await self.read_google_account()
        if not self.email and self.goal != "check":
            raise FlowError("failed", "This profile has no email address for sign-ups. Add it in the profile's Sign-up details "
                                      "(or sign the profile in to Gmail, and run Google check).")
        self.country = await self.exit_country()
        self.names = usernames(self.details, self.email, self.rng)
        await self.deny_prompts()

    def _sweep_shots(self) -> None:
        days = int(self.settings.get("shots_days", 7) or 0)
        base = getattr(self.w, "state_dir", None)
        if not base:
            return
        folder = Path(base) / "runs" / "signup"
        if not folder.is_dir():
            return
        cut = time.time() - max(days, 0) * 86400
        for f in folder.glob("*.jpg"):
            try:
                if f.stat().st_mtime < cut:
                    f.unlink()
            except OSError:
                pass

    async def read_google_account(self) -> None:
        """The profile's Gmail address and the account's name, read in Gmail (the title has the address, the account
        button the name), so a profile's details fill themselves in."""
        gm = mailbox.Gmail(self.w, self.run, self.email, self.cfg.get("gmail_url"))
        try:
            await gm.open()
            from actions import do_goto
            await screenlib.act(self.run, do_goto(self.run, {}, {"url": gm.base.format(n=0) + "#inbox", "wait": "load"}), 40)
            for _ in range(20):
                await self.run.sleep(0.5)
                got = await gm._call(mailbox.GMAIL_ROWS_JS) or {}
                if got.get("signedOut") or got.get("owner"):
                    break
            if got.get("signedOut"):
                return
            if not self.email and got.get("owner"):
                self.email = got["owner"].lower()
            who = await gm.name()
            if who and who.get("name") and not (self.details.get("first_name") or self.details.get("last_name")):
                parts = who["name"].split()
                self.details["first_name"], self.details["last_name"] = parts[0], " ".join(parts[1:])
                self.out({"kind": "details", "first_name": self.details["first_name"], "last_name": self.details["last_name"], "email": self.email})
                self.log(f"Took the name {who['name']!r} from the Google account.")
        except Exception as e:
            self.log(f"Couldn't read the Google account's name and address: {str(e).splitlines()[0] if str(e) else type(e).__name__}", "warn")
        finally:
            await gm.close()

    async def exit_country(self) -> str:
        import region
        proxy = (self.w.profile or {}).get("proxy") or ""
        if proxy:
            try:
                from engines import with_scheme
                from cloakbrowser.geoip import resolve_proxy_exit_ip
                ip = await asyncio.wait_for(asyncio.to_thread(resolve_proxy_exit_ip, with_scheme(proxy)), 20)
                where = await asyncio.to_thread(region.exit_country, ip)
                if where:
                    return where
            except Exception:
                pass
        prof = self.w.profile or {}
        try:
            return region.country_of(prof.get("timezone"), prof.get("locale")) or ""
        except Exception:
            return ""

    async def deny_prompts(self) -> None:
        """Notification, location, camera and microphone requests from the site are refused, as a person refuses them."""
        if not self.url:
            return
        try:
            _page, _hands, d = await self.w.tools()
            if d.cdp is None:
                return
            origin = f"{urlparse(self.url).scheme}://{urlparse(self.url).netloc}"
            for name in ("notifications", "geolocation", "videoCapture", "audioCapture"):
                try:
                    await d.cdp.send("Browser.setPermission", {"permission": {"name": name}, "setting": "denied", "origin": origin})
                except Exception:
                    pass
        except Exception:
            pass

    # ---- the loop ----
    async def go(self) -> dict:
        from actions import do_goto
        await self.prepare()
        if self.goal == "signup" and self.account.get("status") in ("created", "verified", "existing") and self.password:
            self.log(f"This profile already has an account on {self.site}: logging in to it instead.")
            self.goal = "login"
        await screenlib.act(self.run, do_goto(self.run, {}, {"url": self.url, "wait": "load"}), 45)
        await self.w.landed(self.run)
        if self.goal == "signup":
            self.save("working", "Started")
            if truthy(self.p.get("browse", self.settings.get("browse_first", True))):
                await self.browse_first()
        return await self.loop()

    async def browse_first(self) -> None:
        from actions import do_browse
        await tutorials.consent(self.run, self.w, wait=2)
        try:
            await asyncio.wait_for(do_browse(self.run, {}, {"site": "any", "seconds": round(self.rng.uniform(10, 22)), "do": ["scroll", "mouse", "hover"]}), 60)
        except (asyncio.TimeoutError, FlowError):
            pass

    async def loop(self) -> dict:
        last_key = ""
        for n in range(MAX_SCREENS):
            self.run.check()
            s = await self.look()
            kind = self.classify(s)
            sig = s.signature()
            if not self.trail or self.trail[-1] != kind:
                self.trail.append(kind)
                self.log(f"Screen {len(self.trail)}: {LABEL.get(kind, kind)}.")
                await self.shot(kind)
            key = s.progress_key()
            if key == last_key:
                self.same[sig] = self.same.get(sig, 0) + 1
            last_key = key
            if self.goal == "signup" and kind not in ("done",):
                self.save("working", "", kind)
            if kind == "done":
                return await self.finish(s)
            if kind in ("phone", "payment", "identity"):
                raise NeedsYou(BLOCK_TEXT[kind], kind)
            if self.same.get(sig, 0) >= SAME_SCREEN or kind == "unknown":
                moved = await self.rescue(s, kind, "the screen didn't change after the last press" if kind != "unknown" else "the rules don't know this screen")
                if not moved:
                    continue
                self.same[sig] = 0
                continue
            handler = getattr(self, f"on_{kind}")
            moved = await handler(s)
            if moved is False:
                await self.rescue(s, kind, "the rules found nothing to press on this screen")
        raise NeedsYou(f"The sign-up went through {MAX_SCREENS} screens without finishing.", self.trail[-1] if self.trail else "")

    async def look(self) -> screenlib.Screen:
        """The screen once it has settled: the page loaded, no bot check, nothing still moving in."""
        try:
            await self.w.landed(self.run, "dom")
        except FlowError:
            raise
        await self.run.sleep(self.rng.uniform(0.6, 1.2))
        s = await screenlib.read(self.w)
        for _ in range(6):          # a page still drawing its form
            if s.fields or s.buttons or s.note:
                break
            await self.run.sleep(1.0)
            s = await screenlib.read(self.w)
        for where in [s.url] + [f.get("src") or "" for f in s.frames]:
            name = mailbox.hosted_of(where)
            if name and name not in self.hosted:
                self.hosted.add(name)
                self.log(f"This site's sign-up is run by {name}; its mails may come from {name} instead of {self.site}.")
        return s

    # ---- what kind of screen ----
    def classify(self, s: screenlib.Screen) -> str:
        text = s.all_text
        heads = words.norm(" ".join(s.headings + [s.title]))
        pops = tutorials.blocking(s)
        aside = {i for p in pops if tutorials.newsletter(p, s) for i in p.get("fields") or []}    # a newsletter box's own fields
        roles = [f["role"] for f in s.fields if f.get("area") != "footer" and f["id"] not in aside]
        form_roles = {"email", "password", "confirm_password", "current_password", "first_name", "last_name", "full_name",
                      "username", "birthday", "birth_day", "birth_month", "birth_year", "country", "confirm_email"}
        if s.note:
            return "unknown"
        if pops and pops[0].get("cover") and not any(r in form_roles or r == "code" for r in roles if r):
            return "popup"
        if "card" in roles or (words.has(heads, words.PAYMENT) and any(f["type"] not in ("checkbox", "radio") for f in s.fields)):
            return "payment"
        if words.has(heads + " " + text[:1500], words.IDENTITY) and (any(f["type"] == "file" for f in s.fields) or words.has(heads, words.IDENTITY)):
            return "identity"
        phone_req = [f for f in s.fields if f["role"] == "phone" and (f.get("required") or not any(r in form_roles for r in roles))]
        if phone_req and not any(r in ("email", "password", "current_password") for r in roles):
            return "phone"
        if words.has(heads, words.PHONE) and any(f["role"] in ("code", "phone") for f in s.fields) and not words.has(heads, ["email", "e-mail"]):
            return "phone"
        if self.goal == "login" and words.has(" ".join(s.errors) + " " + text[:2000], words.WRONG_PASSWORD) and "current_password" in roles:
            return "wrong_password"
        if self.goal == "signup" and not self.name_taken(s) and \
                words.has(" ".join(s.errors + [f.get("error") or "" for f in s.fields]) + " " + heads, words.ALREADY):
            return "already"
        if "code" in roles or s.singles >= 4:
            if words.has(text[:2500], words.TWO_FACTOR) and self.totp:
                return "totp"
            if words.has(text[:2500], words.TOTP_KEY) and words.has(text[:2500], words.TWO_FACTOR):
                return "totp_setup"
            return "code"
        if words.has(heads + " " + text[:1500], words.CHECK_EMAIL) and not any(r in ("email", "password", "current_password") for r in roles):
            return "check_email"
        if self.goal == "login" and words.has(heads + " " + text[:1500], words.CHECK_EMAIL) and "email" not in roles:
            return "check_email"
        filled_form = [f for f in s.fields if f["role"] in form_roles and f.get("area") != "footer" and not f.get("disabled") and f["id"] not in aside]
        if filled_form and not self._newsletter_only(s, filled_form):
            if self.goal == "check":
                return "logged_out"
            return "form"
        if self.logged_in(s):
            return "done"
        if words.has(heads + " " + text[:600], words.DONE) and self.begun():
            return "done"
        entry_ready = self.goal != "check" and not self.begun() and self.find_entry(s, login=self.goal == "login") is not None and \
            not words.has(" ".join(s.headings[:1] + [s.title]), words.PLAN + words.ONBOARDING)
        if pops:
            # A non-dialog, non-covering fixed bar with no dismiss button and no cookie/newsletter text (e.g. a sticky
            # navbar wrapped in a div) shouldn't hide a landing page's sign-up button.
            pop = pops[0]
            dismissible = pop.get("dialog") or tutorials.newsletter(pop, s) or \
                bool(words.has(pop.get("text") or "", words.COOKIES)) or \
                tutorials.pick(pop, s, (self.settings.get("extra_words") or {}).get("skip"), self.tried.get(s.signature(), set()))[0] is not None
            if dismissible or not entry_ready:
                return "popup"
        if entry_ready:
            return "landing"                # a home page that also says "Pricing" or "Tell us about your team"
        if words.has(heads + " " + text[:2500], words.PLAN) and self.goal == "signup":
            return "plan"
        if words.has(heads + " " + text[:2500], words.ONBOARDING) or any(f["role"] in ("choice", "gender", "company", "other")
                                                                          and f.get("area") == "main" for f in s.fields):
            if self.goal == "signup" or self.trail and self.trail[-1] in ("form", "code", "check_email", "onboarding"):
                return "onboarding"
        if self.goal == "check":
            if words.has(text[:3000], words.LOCKED):
                return "locked"
            return "logged_out" if self.find_entry(s, login=True) else "unknown"
        return "landing"

    def name_taken(self, s: screenlib.Screen) -> bool:
        """The site says the username is taken, and not that the email has an account."""
        f = next((f for f in s.fields if f["role"] == "username"), None)
        if f is None:
            return False
        own, said = f.get("error") or "", " ".join(s.errors)
        return any(words.has(t, words.TAKEN) and not words.has(t, ["email", "e-mail"]) and (t is own or words.has(t, words.FIELD_WORDS["username"]))
                   for t in (own, said))

    def begun(self) -> bool:
        """Something was sent to the site in this run. Until then "Welcome to Acme" is a home page's greeting, not a new account."""
        return self.google_used or any(k in self.trail for k in ("form", "code", "check_email", "already", "wrong_password", "totp", "totp_setup"))

    def _newsletter_only(self, s: screenlib.Screen, fields: list[dict]) -> bool:
        """A lone email field with a subscribe button, in a footer or a side box: a newsletter, not the sign-up."""
        if any(f["role"] != "email" for f in fields):
            return False
        for f in fields:
            same = [b for b in s.buttons if b.get("form") == f.get("form") and b.get("form", -1) >= 0]
            if not same:
                return False
            if not all(words.has(b.get("text"), ["subscribe", "newsletter", "sign up for updates", "notify me", "abonnieren", "s'abonner", "suscribirse"]) for b in same):
                return False
        return True

    def logged_in(self, s: screenlib.Screen) -> bool:
        """The page shows the account: a log-out link, an account menu, and no sign-in form."""
        if any(f["role"] in ("password", "current_password", "confirm_password") for f in s.fields):
            return False
        menu = False
        for b in s.buttons:
            label = " ".join(filter(None, (b.get("text"), b.get("aria"), b.get("title"))))
            if words.has(label, ["log out", "logout", "sign out", "abmelden", "se déconnecter", "cerrar sesión", "sair", "esci", "uitloggen",
                                 "wyloguj", "выйти", "çıkış yap", "đăng xuất", "ログアウト", "退出", "로그아웃"]):
                return True
            if words.has(label, ["account menu", "user menu", "profile menu", "open user menu", "your profile", "my account", "account settings",
                                 "avatar"]) and b.get("area") in ("header", "main"):
                menu = True
            if self.email and self.email in words.norm(label):
                return True
        path = urlparse(s.url).path.lower()
        offers = words.LOGIN + ["sign up", "signup", "register", "create account", "create an account"]
        if any(words.is_exactly(b.get("text") or b.get("aria"), offers) for b in s.buttons if b.get("area") != "footer") or \
                re.search(r"/(log[-_]?in|sign[-_]?in|sign[-_]?up|register|join)(/|$)", path):
            return False                    # it still asks to log in or sign up
        if menu:
            return True
        heads = words.norm(" ".join(s.headings))
        if words.has(heads, ["dashboard", "welcome back", "my account", "your account"]) and not s.fields and not words.has(heads, words.CREATE + words.LOGIN):
            return True
        if words.has(heads, ["home"]) and not s.fields and (self.begun() or any(words.is_exactly(h, ["home"]) for h in s.headings)):
            return True
        if re.search(r"/(dashboard|app|home|workspace|projects|inbox|account|feed|overview)(/|$)", path) and not any(
                f["role"] in ("email", "password") for f in s.fields) and mailbox.site_of(s.url) == self.site:
            return True
        return False

    # ---- screen kinds ----
    async def on_popup(self, s: screenlib.Screen) -> bool:
        await tutorials.consent(self.run, self.w, s)
        s = await screenlib.read(self.w, text=1500)       # the banner closer may have taken it away already
        pops = tutorials.blocking(s)
        if not pops:
            return True
        b, kind = tutorials.pick(pops[0], s, (self.settings.get("extra_words") or {}).get("skip"), self.tried.setdefault(s.signature(), set()))
        if b is not None:
            label = b.get("text") or b.get("aria") or b.get("title") or kind
            try:
                await self.press(b)
            except FlowError as e:
                if e.kind != "not_found":
                    raise
                return True                              # it went by itself: look again
            if kind == "next":
                self.log(f"Paging through a tour ({label}).")    # one with no Skip: Next until it ends
            else:
                self.log(f"Closed a pop-up ({label}).")
                self.closed.append(label)
            return True
        _page, hands, _d = await self.w.tools()
        await hands.shortcut("Escape")
        await self.run.sleep(0.8)
        return True

    async def on_landing(self, s: screenlib.Screen) -> bool:
        b = self.find_entry(s, login=self.goal == "login")
        if b is not None:
            if self.goal == "signup":
                self.create_words.append(b.get("text") or "")
            self.log(f"Pressing {b.get('text') or b.get('aria') or 'the button'!r}.")
            await self.press(b, nav=True)
            return True
        menu = next((b for b in s.buttons if (b.get("icon") or len(b.get("text") or "") <= 12) and
                     words.has(" ".join(filter(None, (b.get("text"), b.get("aria"), b.get("title")))), MENU_WORDS)
                     and b["id"] not in self.tried.setdefault(s.signature(), set())), None)
        if menu is not None:
            self.tried[s.signature()].add(menu["id"])
            await self.press(menu)
            return True
        if self.goal == "signup":
            login = self.find_entry(s, login=True)
            if login is not None and login["id"] not in self.tried.setdefault(s.signature(), set()):
                self.tried[s.signature()].add(login["id"])
                self.log("No sign-up button here; looking on the log-in page.")
                await self.press(login, nav=True)
                return True
        return False

    def find_entry(self, s: screenlib.Screen, login: bool = False) -> dict | None:
        """The button or link that opens the sign-up form (or the log-in form), scored on its words, its address, where
        it sits and how it looks."""
        extra = (self.settings.get("extra_words") or {}).get("create") or []
        strong = (words.LOGIN if login else words.CREATE + extra + self.create_words + words.NEW_HERE)
        best, best_score = None, 0.0
        tried = self.tried.get(s.signature(), set())
        for b in s.buttons:
            if b.get("disabled") or b["id"] in tried:
                continue
            label = " ".join(filter(None, (b.get("text"), b.get("aria"), b.get("title"))))
            if not label and not b.get("href"):
                continue
            if never(label) and not words.has(label, ["sign up", "register", "create account"]):
                continue
            score = 0.0
            if words.is_exactly(b.get("text"), strong) or words.is_exactly(b.get("aria"), strong):
                score += 10
            elif words.has(label, strong) and len(words.norm(label)) <= 48:
                score += 6
            elif not login and words.is_exactly(b.get("text"), words.CREATE_WEAK):
                score += 2
            href = b.get("href") or ""
            if href and (LOGIN_HREF if login else SIGNUP_HREF).search(href):
                score += 4
            if score <= 0:
                continue
            if not login and (words.has(label, words.LOGIN) and not words.has(label, words.CREATE)):
                continue
            if words.has(label, words.OTHER_SOCIAL + words.GOOGLE) and not words.has(label, ["email"]):
                score -= 8
            if b.get("area") == "header":
                score += 1.5
            elif b.get("area") == "footer":
                score -= 3
            if b.get("primary"):
                score += 1
            if b.get("inview"):
                score += 0.5
            if href and mailbox.site_of(href) not in ("", self.site) and href.startswith("http"):
                score -= 4
            if score > best_score:
                best, best_score = b, score
        return best if best_score >= 4 else None

    async def on_form(self, s: screenlib.Screen) -> bool:
        if self.goal == "signup" and not self.google_used and not self.google_failed and self.google_ok():
            g = self.find_google(s)
            if g is not None and len(self.trail) <= 4:
                if await self.with_google(g):
                    return True
        if self.want_reset and not self.reset_done and any(f["role"] in ("password", "current_password") for f in s.fields):
            return await self.start_reset(s)          # the log-in form: its Forgot password link
        group = self.active_form(s)
        if not group:
            return False
        typed_any = False
        for f in group:
            done = await self.fill(s, f)
            typed_any = typed_any or done
        for f in [g for g in s.fields if g["type"] == "checkbox" and g.get("form") == (group[0].get("form") if group else -1)
                  or g["type"] == "checkbox" and g.get("area") in ("main", "dialog")]:
            await self.tick(s, f)
        if s.captcha:
            await self.solve_captcha()
        b = self.next_button(s, group)
        self.sent_at = time.time()
        if self.password and any(f["role"] in ("password", "confirm_password") for f in group):
            self.save("working", "Sending the password", "form")     # saved before it is sent: never lost
        if b is not None:
            await self.press(b, nav=True)
        else:
            _page, hands, _d = await self.w.tools()
            await hands.shortcut("Enter")
        await self.run.sleep(self.rng.uniform(1.2, 2.2))
        await self.after_submit(group)
        return True

    def active_form(self, s: screenlib.Screen) -> list[dict]:
        """The fields of the form being filled: the form (or the pop-up) with the most sign-up fields in it."""
        skip = {"search", "referral", "marketing", "terms", "age", "choice"}
        groups: dict[Any, list[dict]] = {}
        for f in s.fields:
            if f.get("area") == "footer" or f["role"] in skip or f["type"] in ("checkbox", "radio") or f.get("disabled"):
                continue
            groups.setdefault(f.get("form", -1), []).append(f)
        if not groups:
            return []
        important = {"email": 3, "password": 3, "current_password": 3, "confirm_password": 2, "username": 2, "first_name": 2,
                     "last_name": 2, "full_name": 2, "birthday": 1, "country": 1, "code": 3}
        return max(groups.values(), key=lambda g: sum(important.get(f["role"], 0) for f in g))

    async def fill(self, s: screenlib.Screen, f: dict) -> bool:
        """Puts the right value in one field. True if it typed or chose something."""
        role = f["role"]
        value = (f.get("value") or "").strip()
        if role in ("email", "confirm_email"):
            want = self.email if self.goal != "login" or "@" in (self.login_name or "@") else self.login_name
            if self.goal == "login" and self.login_name:
                want = self.login_name
            return await self.type_in(f, want, value)
        if role == "username":
            if self.goal == "login":
                return await self.type_in(f, self.login_name or self.email, value)
            name = self.names[self.name_i] if self.name_i < len(self.names) else None
            if not name:
                raise NeedsYou("Every username tried was taken. Put a preferred username in the profile's Sign-up details.", "form")
            typed = await self.type_in(f, name, value)
            self.account["username"] = name
            if typed:
                await self.run.sleep(self.rng.uniform(1.0, 1.8))
                taken = await self.field_error(f)
                if words.has(taken, words.TAKEN) and taken != self.error_on(s, f):      # not the last name's message, still there
                    self.log(f"The username {name!r} is taken; trying another.")
                    self.name_i += 1
                    return await self.fill(s, dict(f, value=name))
            return typed
        if role in ("password", "confirm_password", "current_password"):
            if role == "current_password" or self.goal == "login" and not self.reset_done:
                if not self.password:
                    raise NeedsYou("There is no saved password for this site.", "form")
                return await self.type_in(f, self.password, value, secret=True)
            if not self.password:
                rules = password_rules(s, f)
                self.password = make_password(self.rng, low=rules["low"], high=rules["high"], symbols=rules["symbols"])
                self.run.keep_secret(self.password)
            if f.get("value"):
                return False
            return await self.type_in(f, self.password, "", secret=True)
        if role in ("first_name", "last_name", "full_name"):
            first, last = (self.details.get("first_name") or "").strip(), (self.details.get("last_name") or "").strip()
            want = first if role == "first_name" else last if role == "last_name" else " ".join(x for x in (first, last) if x)
            if not want:
                if not f.get("required") and role == "last_name" and first:
                    return False
                raise NeedsYou("The site asks for a name: add it in the profile's Sign-up details.", "form")
            return await self.type_in(f, want, value)
        if role in ("birthday", "birth_day", "birth_month", "birth_year"):
            bday = (self.details.get("birthday") or "").strip()
            if not bday:
                if not f.get("required"):
                    return False
                raise NeedsYou("The site asks for a birthday: add it in the profile's Sign-up details.", "form")
            y, m, d = (int(x) for x in bday.split("-"))
            if role == "birthday":
                if f["type"] == "date":
                    return await self.set_date(f, bday)
                return await self.type_in(f, date_text(bday, date_format(f, s.lang)), value)
            n = {"birth_day": d, "birth_month": m, "birth_year": y}[role]
            if f.get("options"):
                opt = month_option(f["options"], m) if role == "birth_month" else number_option(f["options"], n)
                return await self.choose(f, opt) if opt is not None else False
            return await self.type_in(f, str(n).zfill(2) if role != "birth_year" else str(n), value)
        if role == "country":
            return await self.pick_country(f, s)
        if role == "code":
            return False                       # the code screen's job
        if role == "phone":
            if f.get("required"):
                raise NeedsYou(BLOCK_TEXT["phone"], "phone")
            return False
        if role in ("gender",) and f.get("options") and f.get("required"):
            opt = next((o[0] for o in f["options"] if words.has(o[1], words.PREFER_NOT)), None)
            if opt is not None:
                return await self.choose(f, opt)
            return False
        return False

    async def type_in(self, f: dict, text: str, now: str, secret: bool = False) -> bool:
        if not text:
            return False
        if now and words.norm(now) == words.norm(text):
            return False
        from actions import do_type
        await screenlib.act(self.run, do_type(self.run, {}, {"target": f["target"], "text": text, "clear": bool(now), "exact": secret}))
        return True

    async def set_date(self, f: dict, iso: str) -> bool:
        """A date field: its own picker is different in every browser and language, so the value is set the way the
        browser's picker sets it after the field has been pressed like a person presses it."""
        from actions import RAW
        import dom as domlib
        await screenlib.act(self.run, self.w.press_at(self.run, f["target"], kind="field"))
        loc, _info = await domlib.resolve(self.w.page, f["target"])
        if loc is None:
            return False
        try:
            await RAW["fill"](loc, iso)
        except Exception:
            return False
        return True

    async def choose(self, f: dict, value: str) -> bool:
        from actions import do_select
        if f.get("value") == value:
            return False
        await screenlib.act(self.run, do_select(self.run, {}, {"target": f["target"], "option": value, "by": "value"}))
        return True

    async def pick_country(self, f: dict, s: screenlib.Screen) -> bool:
        code = (self.country or "").upper()
        if not code:
            return False
        _page, _hands, d = await self.w.tools()
        try:
            names = await d.call("""([code, lang]) => { const out = [];
              for (const l of [lang, 'en']) { try { out.push(new Intl.DisplayNames([l || 'en'], { type: 'region' }).of(code)); } catch (e) {} }
              return out; }""", [code, s.lang or "en"])
        except Exception:
            names = []
        names = [n for n in names or [] if n]
        if f.get("options"):
            for o in f["options"]:
                if (o[0] or "").strip().upper() in (code, ) or words.norm(o[1]) in [words.norm(n) for n in names]:
                    return await self.choose(f, o[0])
            for o in f["options"]:
                if any(words.norm(n) and words.norm(n) in words.norm(o[1]) for n in names):
                    return await self.choose(f, o[0])
            return False
        if f.get("value") and any(words.norm(n) == words.norm(f["value"]) for n in names):
            return False
        if names:
            typed = await self.type_in(f, names[0], f.get("value") or "")
            await self.run.sleep(1.0)
            s2 = await screenlib.read(self.w, text=500)
            opt = next((b for b in s2.buttons if b.get("tag") in ("li", "div") or b.get("kind") == "button" and words.norm(b.get("text")) == words.norm(names[0])), None)
            if opt is not None and words.norm(opt.get("text")) == words.norm(names[0]):
                await self.press(opt)
            else:
                _page, hands, _d = await self.w.tools()
                await hands.shortcut("Enter")
            return typed
        return False

    async def tick(self, s: screenlib.Screen, f: dict) -> None:
        from actions import do_check
        role = f["role"]
        want: bool | None = None
        if role == "terms":
            want = True
        elif role == "age":
            age = age_on(self.details.get("birthday") or "")
            m = re.search(r"(\d{2})", f.get("text") or "")
            need = int(m.group(1)) if m else 18
            if age is None:
                raise NeedsYou("The site asks to confirm the age: add the birthday in the profile's Sign-up details.", "form")
            want = age >= need
            if not want:
                raise NeedsYou(f"The site is for people aged {need} or over; the profile's birthday says otherwise.", "form")
        elif role == "marketing":
            want = False
        elif role == "choice" and f.get("required") and f["type"] == "checkbox":
            want = True if words.has(f.get("text"), words.TERMS) else None
        if want is None or bool(f.get("checked")) == want:
            return
        await screenlib.act(self.run, do_check(self.run, {}, {"target": f["target"], "state": "on" if want else "off"}))

    def next_button(self, s: screenlib.Screen, group: list[dict]) -> dict | None:
        """The button that sends the form: in the same form, saying Continue, Next, Create, Sign up…, or its submit
        button; never one that leads to log-in, another provider, or back."""
        form = group[0].get("form", -1) if group else -1
        extra = (self.settings.get("extra_words") or {}).get("next") or []
        want = words.NEXT + extra + (words.LOGIN if self.goal == "login" else words.CREATE)
        best, best_score = None, 0.0
        tried = self.tried.get(s.signature(), set())
        for b in s.buttons:
            if b.get("disabled") or b["id"] in tried or b.get("area") == "footer":
                continue
            label = " ".join(filter(None, (b.get("text"), b.get("aria"), b.get("title"))))
            if never(label) or words.is_exactly(b.get("text"), words.BACK):
                continue
            if words.has(label, words.OTHER_SOCIAL + words.GOOGLE) and not words.has(label, ["email"]):
                continue
            if self.goal != "login" and words.is_exactly(b.get("text"), words.LOGIN):
                continue
            if words.has(label, words.FORGOT + words.RESEND):
                continue
            score = 0.0
            if words.is_exactly(b.get("text"), want):
                score += 6
            elif words.has(label, want) and len(words.norm(label)) <= 40:
                score += 3
            if b.get("submit"):
                score += 4
            if form >= 0 and b.get("form") == form:
                score += 3
            if b.get("primary"):
                score += 1
            if b["kind"] == "link":
                score -= 2
            if group and b["box"][1] < min(f["box"][1] for f in group) - 40:
                score -= 2                      # above the form: a tab or a header link
            if score > best_score:
                best, best_score = b, score
        return best if best_score >= 4 else None

    async def after_submit(self, group: list[dict]) -> None:
        """Right after a press: a username the site now says is taken gets the next one."""
        s = await screenlib.read(self.w, text=1500)
        if self.name_taken(s):
            self.log(f"The site says the username {self.account.get('username')!r} is taken; trying another.")
            self.name_i += 1

    async def field_error(self, f: dict) -> str:
        return self.error_on(await screenlib.read(self.w, text=800), f)

    def error_on(self, s: screenlib.Screen, f: dict) -> str:
        for g in s.fields:
            if g["role"] == f["role"]:
                return (g.get("error") or "") + " " + " ".join(s.errors)
        return " ".join(s.errors)

    async def solve_captcha(self) -> None:
        import captcha
        try:
            await captcha.HANDLERS["captcha"](self.run, {"id": "signup-captcha"}, {"kind": "auto", "method": "auto", "wait": 2})
        except FlowError as e:
            raise NeedsYou(f"A captcha on the form couldn't be solved: {e.message}", "captcha")

    async def on_code(self, s: screenlib.Screen) -> bool:
        if self.code_tries >= 3:
            raise NeedsYou("The site didn't accept the codes from the mails.", "code")
        bad = words.has(" ".join(s.errors + [f.get("error") or "" for f in s.fields]), words.BAD_CODE)
        if not bad and self.code_tries and await self.moved_on(s, 12):
            return True                        # the site was still checking the code just typed
        if bad and self.code_tries:
            if not await self.resend(s):
                raise NeedsYou("The site refused the code and has no way to send a new one.", "code")
        self.code_tries += 1
        shape = self.shape(s)
        m = await self.get_mail()
        if m is None:
            if await self.resend(s):
                m = await self.get_mail()
            if m is None:
                raise NeedsYou(f"No mail from {self.site} came to {self.email} within {self.wait_mail:g} seconds.", "code")
        code, link = await self.read_mail(m, shape, want="code")
        if not code and link:
            await self.open_link(link)
            self.verified = True
            return True
        if not code:
            raise NeedsYou(f"The mail from {self.site} ({mailbox.subject_of(m)!r}) has no code Masq could tell apart for sure.", "code",
                           "Read the mail and type the code by hand.")
        self.run.keep_secret(code)
        await self.put_code(s, code)
        self.mail_done(m)
        self.verified = True
        return True

    async def moved_on(self, s: screenlib.Screen, seconds: float) -> bool:
        """The screen changed (another one, or a message on it) within some seconds."""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            await self.run.sleep(1.0)
            if (await screenlib.read(self.w)).progress_key() != s.progress_key():
                return True
        return False

    def shape(self, s: screenlib.Screen) -> mailbox.Shape:
        boxes = [f for f in s.fields if f["role"] == "code"]
        sh = mailbox.Shape(kind=to_text(self.p.get("shape") or "auto"))
        if len(boxes) >= 4 and all(f.get("max") == 1 for f in boxes):
            sh.length = len(boxes)
            sh.digits = all(f.get("mode") == "numeric" or f.get("type") in ("tel", "number") for f in boxes)
        elif boxes:
            f = boxes[0]
            if 4 <= int(f.get("max") or 0) <= 10:
                sh.length = int(f["max"])
            sh.digits = f.get("mode") == "numeric" or f.get("type") in ("tel", "number") or bool(re.fullmatch(r"\\?\[?0-9\]?\\?d?\{?\d*,?\d*\}?|\\d\{\d+\}|\[0-9\]\*|\\d\*", f.get("pattern") or ""))
        return sh

    async def put_code(self, s: screenlib.Screen, code: str) -> None:
        from actions import do_type
        boxes = [f for f in s.fields if f["role"] == "code"]
        if len(boxes) >= 4 and all(f.get("max") == 1 for f in boxes) and any(f.get("value") for f in boxes):
            for f, ch in zip(boxes, code.replace(" ", "").replace("-", "")):       # a refused code still in them: a full box takes no more
                await screenlib.act(self.run, do_type(self.run, {}, {"target": f["target"], "text": ch, "clear": True, "exact": True}))
        elif len(boxes) >= 4 and all(f.get("max") == 1 for f in boxes):
            await screenlib.act(self.run, self.w.press_at(self.run, boxes[0]["target"], kind="field"))
            _page, hands, _d = await self.w.tools()
            await hands.type(code.replace(" ", "").replace("-", ""), exact=True)      # most move on to the next box by themselves
            await self.run.sleep(0.8)
            s2 = await screenlib.read(self.w, text=500)
            empty = [f for f in s2.fields if f["role"] == "code" and not f.get("value")]
            if empty and len(empty) < len(boxes):
                for f, ch in zip([f for f in s2.fields if f["role"] == "code"], code.replace(" ", "").replace("-", "")):
                    if not f.get("value"):
                        await screenlib.act(self.run, do_type(self.run, {}, {"target": f["target"], "text": ch, "exact": True}))
        elif boxes:
            await screenlib.act(self.run, do_type(self.run, {}, {"target": boxes[0]["target"], "text": code, "clear": bool(boxes[0].get("value")), "exact": True}))
        await self.run.sleep(self.rng.uniform(1.0, 2.0))
        s2 = await screenlib.read(self.w, text=1500)
        if any(f["role"] == "code" for f in s2.fields) and s2.signature() == s.signature():
            b = self.next_button(s2, [f for f in s2.fields if f["role"] == "code"])
            if b is not None:
                self.sent_at = time.time()
                await self.press(b, nav=True)

    async def resend(self, s: screenlib.Screen) -> bool:
        b = next((b for b in s.buttons if words.has(" ".join(filter(None, (b.get("text"), b.get("aria")))), words.RESEND)
                  and not b.get("disabled") and b["id"] not in self.resent), None)
        if b is None:
            return False
        self.resent.add(b["id"])
        self.log("Asking the site for a new mail.")
        self.sent_at = time.time()
        await self.press(b)
        return True

    async def on_check_email(self, s: screenlib.Screen) -> bool:
        m = await self.get_mail()
        if m is None:
            if await self.resend(s):
                m = await self.get_mail()
            if m is None:
                raise NeedsYou(f"No mail from {self.site} came to {self.email} within {self.wait_mail:g} seconds.", "check_email")
        code, link = await self.read_mail(m, None, want="link")
        if link:
            await self.open_link(link)
        elif code and any(f["role"] == "code" for f in s.fields):
            self.run.keep_secret(code)
            await self.put_code(s, code)
        else:
            raise NeedsYou(f"The mail from {self.site} ({mailbox.subject_of(m)!r}) has no link Masq could tell apart for sure.", "check_email",
                           "Open the mail and press its confirmation link.")
        self.mail_done(m)
        self.verified = True
        return True

    async def get_mail(self) -> mailbox.Mail | None:
        self.log(f"Waiting for the mail from {self.site} (up to {self.wait_mail:g} s).")
        details = self.details
        tidy = bool(self.settings.get("tidy_mail", True))
        try:
            return await mailbox.wait_for_mail(self.run, self.w, kind=self.mail_kind, cfg=details, address=self.email, site=self.site,
                                               since=self.sent_at, used=self.used, wait=self.wait_mail,
                                               proxy=(self.w.profile or {}).get("proxy") or None, log=self.log,
                                               gmail_base=self.cfg.get("gmail_url"), tidy=tidy and self.mail_kind == "gmail",
                                               hosted=mailbox.hosted_senders(self.hosted))
        except mailbox.MailError as e:
            raise NeedsYou(str(e), self.trail[-1] if self.trail else "")

    async def read_mail(self, m: mailbox.Mail, shape: mailbox.Shape | None, want: str) -> tuple[str | None, str | None]:
        """The code or link in a mail: by the rules, then by the AI when the rules can't choose (unless mail text
        may not go to the AI)."""
        code, ranked = mailbox.best_code(m, shape) if want == "code" else (None, [])
        link, lranked = mailbox.best_link(m, self.site)
        if want == "code" and code:
            self.log(f"Read the code from {mailbox.subject_of(m)!r} (sent by {m.sender}).")
            return code, None
        if want == "link" and link:
            self.log(f"Found the link in {mailbox.subject_of(m)!r} (sent by {m.sender}).")
            return None, link
        if want == "code" and not ranked and link:
            return None, link
        if want == "link" and not lranked and ranked:
            code2, _ = mailbox.best_code(m, shape)
            if code2:
                return code2, None
        if self.settings.get("never_send_mail"):
            return None, None
        return await self.ai_mail(m, shape, want, ranked, lranked)

    def ai_choice(self) -> str:
        """The step's "Which AI" (or its flow's): "" for Settings → AI's, "chat", "local", "online" or an AI's id."""
        import llm
        return llm.choice_of(self.p, getattr(self.run, "settings", None))

    def use_chat(self) -> bool:
        choice = self.ai_choice()
        if choice == "chat":
            return True
        if choice:
            return False
        cfg = getattr(self.w, "ai", None) or {}
        return str((cfg.get("jobs") or {}).get("signup") or "").strip() == "chat"

    async def ask_chat(self, *, system: str, prompt: str, schema: dict, shot: str | None = None, kind: str = "rescue", page_url: str = "") -> dict | None:
        payload: dict[str, Any] = {
            "question": f"{system}\n\n{prompt}\n\nAnswer as JSON matching this schema:\n{json.dumps(schema)}",
            "answer": "json",
            "source": "signup",
            "kind": kind,
            "site": self.site,
            "page_url": page_url or getattr(getattr(self.w, "page", None), "url", ""),
        }
        if shot:
            payload["has_screenshot"] = True
            payload["screenshot_jpeg_base64"] = shot
        self.log("Waiting for Claude chat (MCP) to answer…")
        self.run.answer = None
        self.run.pause_reason, self.run.paused = "chat_question", True
        await self.run._held("chat_question", json.dumps(payload, ensure_ascii=False))
        raw = self.run.answer
        self.run.answer = None
        if raw is None or not str(raw).strip():
            return None
        try:
            parsed = json.loads(raw) if isinstance(raw, str) else raw
        except (ValueError, TypeError):
            return None
        if isinstance(parsed, dict) and "answer" in parsed and isinstance(parsed["answer"], dict):
            return parsed["answer"]
        return parsed if isinstance(parsed, dict) else None

    def ai_conns(self) -> list[dict]:
        import llm
        return llm.for_step(getattr(self.w, "ai", None), "signup", self.ai_choice())

    async def ai_mail(self, m: mailbox.Mail, shape: mailbox.Shape | None, want: str, ranked: list, lranked: list) -> tuple[str | None, str | None]:
        via_chat = self.use_chat()
        conns = [] if via_chat else self.ai_conns()
        if not via_chat and not conns:
            return None, None
        hint = ""
        if shape and shape.length:
            hint = f" The site's code box takes {shape.length} characters" + (", figures only." if shape.digits else ".")
        system = ("You read one email for a browser automation and pick the one-time code or the confirmation link in it. "
                  "Answer only from the email. If it has none, or you are not sure, say so with an empty value.")
        prompt = (f"The site {self.site} sent this mail to confirm a sign-up or a sign-in. Give the {'code' if want == 'code' else 'link to open'}.{hint}\n"
                  f"Candidates the rules found: codes {[c for c, _s, _w in ranked[:6]]}, links {[l for l, _s, _t in lranked[:6]]}.\n\n"
                  f"From: {m.sender_name} <{m.sender}>\nSubject: {m.subject}\n\n{m.text[:6000]}\n\nLinks:\n" +
                  "\n".join(f"- {l.get('text', '')[:60]!r}: {mailbox.unwrap(l.get('href') or '')[:200]}" for l in m.links[:40]))
        schema = {"type": "object", "properties": {"code": {"type": "string"}, "link": {"type": "string"}, "sure": {"type": "boolean"}},
                  "required": ["code", "link", "sure"], "additionalProperties": False}
        if via_chat:
            v = await self.ask_chat(system=system, prompt=prompt, schema=schema, kind="mail") or {}
            who = "Claude chat (MCP)"
        else:
            try:
                a = await llm.ask(conns, system=system, parts=[{"type": "text", "text": prompt}], schema=schema, max_tokens=600,
                                  budget=self.budget, log=lambda t: self.log(t, "warn"))
            except Exception as e:
                self.log(f"The AI couldn't read the mail: {str(e).splitlines()[0] if str(e) else type(e).__name__}", "warn")
                return None, None
            v = a.value or {}
            who = a.name
        if not v.get("sure"):
            return None, None
        code = (v.get("code") or "").strip()
        link = (v.get("link") or "").strip()
        if code and code.replace(" ", "").replace("-", "") not in (m.subject + m.text).replace(" ", "").replace("-", ""):
            code = ""                          # only what is really in the mail
        if link and not any(mailbox.unwrap(l.get("href") or "") == link for l in m.links) and link not in m.text:
            link = ""
        self.log(f"The AI ({who}) read the {'code' if code else 'link'} from the mail.")
        return (code or None), (link or None)

    async def open_link(self, link: str) -> None:
        """Opens a mail's link in a new tab of this profile (some sites only accept it in the browser that asked),
        then carries on in whichever tab moved on."""
        from actions import do_goto
        old = self.w.page
        new = await self.w.ctx.new_page()
        self.w.owned.append(new)
        self.w.page = new
        try:
            await screenlib.act(self.run, do_goto(self.run, {}, {"url": link, "wait": "load"}), 45)
        except FlowError as e:
            if not new.url.startswith(("http://", "https://")):
                await new.close()
                self.w.page = old
                raise NeedsYou(f"The link in the mail didn't open: {e.message}", "check_email", "Open the mail and press its confirmation link.")
        host = mailbox.site_of(new.url)
        if host and host != self.site and not re.search(re.escape(mailbox.brand_of(self.site)), new.url, re.I):
            self.log(f"The mail's link went to {host}, not {self.site}.", "warn")
        s = await screenlib.read(self.w, text=1500)
        if s.fields or self.logged_in(s) or words.has(s.all_text, words.DONE):
            try:
                if not old.is_closed():
                    await old.close()
            except Exception:
                pass
            return
        await new.close()
        self.w.page = old
        try:
            await old.bring_to_front()
            await old.reload()
        except Exception:
            pass

    async def on_totp(self, s: screenlib.Screen) -> bool:
        import logins
        if not self.totp:
            raise NeedsYou("The site asks for an authenticator-app code and Masq has no 2FA secret for it.", "totp")
        code = logins.code_at(self.totp, time.time())
        self.run.keep_secret(code)
        await self.put_code(s, code)
        return True

    async def on_totp_setup(self, s: screenlib.Screen) -> bool:
        """A site that makes a new account set up an authenticator app: the key it shows ("can't scan?") is kept in
        the saved login, and the code it makes is typed in."""
        import logins
        secret = totp_secret(s.text)
        if not secret:
            for b in s.buttons:
                if words.has(" ".join(filter(None, (b.get("text"), b.get("aria")))), words.TOTP_KEY) and b["id"] not in self.tried.setdefault(s.signature(), set()):
                    self.tried[s.signature()].add(b["id"])
                    await self.press(b)
                    return True
            raise NeedsYou("The site wants an authenticator app set up and shows only a QR code.", "totp_setup")
        self.totp = {"secret": secret, "digits": 6, "period": 30, "algorithm": "SHA1"}
        self.run.keep_secret(secret)
        self.save("working", "Saved the 2FA secret", "totp_setup")
        await self.put_code(s, logins.code_at(self.totp, time.time()))
        return True

    async def on_already(self, s: screenlib.Screen) -> bool:
        if self.password:
            self.log(f"{self.email} already has an account on {self.site}; logging in with the saved password.")
            self.goal = "login"
            b = self.find_entry(s, login=True)
            if b is not None:
                await self.press(b, nav=True)
            return True
        self.save("already", f"{self.email} already has an account on {self.site}, and Masq has no password for it.", "already")
        if (self.p.get("exists") or "resume") == "resume":
            self.log("Resetting the password by email to take the account over.")
            self.goal = "login"
            self.password = None
            self.want_reset = True
            return await self.start_reset(s)
        raise NeedsYou(f"{self.email} already has an account on {self.site}.", "already")

    async def on_wrong_password(self, s: screenlib.Screen) -> bool:
        if (self.p.get("recover") or "reset") != "reset" or self.reset_done:
            raise NeedsYou("The site refused the saved password.", "wrong_password")
        return await self.start_reset(s)

    async def start_reset(self, s: screenlib.Screen) -> bool:
        b = next((b for b in s.buttons if words.has(" ".join(filter(None, (b.get("text"), b.get("aria")))), words.FORGOT)), None)
        if b is None:
            login = self.find_entry(s, login=True)
            if login is not None:
                await self.press(login, nav=True)
                return True
            if not self.went_home:                    # no way on from here: the log-in link is on the page the run began
                self.went_home = True
                from actions import do_goto
                await screenlib.act(self.run, do_goto(self.run, {}, {"url": self.url, "wait": "load"}), 30)
                return True
            raise NeedsYou("No 'Forgot password' link to reset the password with.", "wrong_password")
        self.reset_done = True
        self.password = None
        await self.press(b, nav=True)
        return True

    async def on_plan(self, s: screenlib.Screen) -> bool:
        for b in s.buttons:
            label = " ".join(filter(None, (b.get("text"), b.get("aria"))))
            if b.get("disabled") or never(label):
                continue
            if words.has(label, words.FREE_PLAN) or words.is_exactly(b.get("text"), words.SKIP[0] + words.SKIP[1]):
                await self.press(b, nav=True)
                return True
        return False

    async def on_onboarding(self, s: screenlib.Screen) -> bool:
        tried = self.tried.setdefault(s.signature(), set())
        for tier in (words.SKIP[0], words.SKIP[1]):
            for b in s.buttons:
                if b["id"] in tried or b.get("disabled"):
                    continue
                if words.is_exactly(b.get("text"), tier) or (words.has(b.get("text"), tier) and len(words.norm(b.get("text"))) <= 30):
                    tried.add(b["id"])
                    await self.press(b, nav=True)
                    return True
        # Required questions: a neutral answer ("other", "prefer not to say", else the first), then on.
        groups: dict[str, list[dict]] = {}
        for f in s.fields:
            if f["type"] == "radio":
                groups.setdefault(f.get("group") or str(f.get("form")), []).append(f)
        for name, opts in groups.items():
            if any(o.get("checked") for o in opts):
                continue
            pick = next((o for o in opts if words.has(o.get("text"), words.PREFER_NOT)), None) or opts[0]
            await self.press(pick)
        for f in s.fields:
            if f.get("options") and f.get("required") and not f.get("value") and f["role"] in ("other", "gender", "company"):
                opt = next((o[0] for o in f["options"] if words.has(o[1], words.PREFER_NOT)), None) or \
                    next((o[0] for o in f["options"][1:] if o[0]), None)
                if opt:
                    await self.choose(f, opt)
        needs_text = [f for f in s.fields if f["type"] not in ("checkbox", "radio") and not f.get("options") and f.get("required")
                      and not f.get("value") and f["role"] in ("other", "company", "address")]
        if needs_text:
            return False                       # a question that needs words: the AI rescue writes a short answer
        b = self.next_button(s, [f for f in s.fields if f.get("area") == "main"] or s.fields[:1])
        if b is not None:
            await self.press(b, nav=True)
            return True
        return False

    def on_logged_out(self, s: screenlib.Screen) -> Any:
        return False

    # ---- Continue with Google ----
    def google_ok(self) -> bool:
        if not truthy(self.p.get("google", True)) or not self.settings.get("google_button", True):
            return False
        return self.mail_kind == "gmail" and self.email.endswith(("@gmail.com", "@googlemail.com")) or bool(self.details.get("google_email"))

    def find_google(self, s: screenlib.Screen) -> dict | None:
        phrases = [p for p in words.GOOGLE if p != "google"]
        hits: list[tuple[float, dict]] = []
        for b in s.buttons:
            if b.get("disabled") or b.get("area") == "footer":
                continue
            label = " ".join(filter(None, (b.get("text"), b.get("aria"), b.get("title"))))
            if words.has(label, ["google play", "app store"]):
                continue
            # Require an auth phrase ("Continue with Google", "Sign up with Google", …) or an exact "Google" label;
            # otherwise product/marketing links like "Google Gemini" or "Google Cloud" get clicked as OAuth buttons.
            exact = any(words.is_exactly(b.get(k), ["google"]) for k in ("text", "aria", "title"))
            if not (exact or words.has(label, phrases)):
                continue
            score = 0.0
            if b.get("area") == "dialog":
                score += 4
            elif b.get("area") == "main":
                score += 2
            if b.get("inview"):
                score += 1
            if b.get("kind") == "button":
                score += 1
            hits.append((score, b))
        return max(hits, key=lambda x: x[0])[1] if hits else None

    async def with_google(self, b: dict) -> bool:
        """Signs up with the profile's Google account: its account chooser and consent window are answered for this
        profile's own address only; a password, a phone or a 'verify it's you' page sends the engine back to email."""
        self.log("Using Continue with Google.")
        before = set(id(p) for p in self.w.ctx.pages)
        home = self.w.page
        await self.press(b)
        await self.run.sleep(2.0)
        popup = next((p for p in self.w.ctx.pages if id(p) not in before and not p.is_closed()), None)
        page = popup or home
        self.w.page = page
        ok = False
        try:
            for _ in range(10):
                await self.run.sleep(1.2)
                if page.is_closed():
                    ok = True
                    break
                host = (urlparse(page.url).hostname or "")
                if not host.endswith("google.com"):
                    ok = mailbox.site_of(page.url) == self.site
                    break
                s = await screenlib.read(self.w, text=1500)
                if any(f["type"] == "password" for f in s.fields) or "/challenge/" in page.url or words.has(s.all_text, ["verify it's you", "verify it’s you", "2-step verification", "phone number"]):
                    break
                me = next((x for x in s.buttons if self.email and self.email in words.norm(" ".join(filter(None, (x.get("text"), x.get("aria"), x.get("title")))))), None)
                if me is not None:
                    await self.press(me, nav=True)
                    continue
                go = next((x for x in s.buttons if words.is_exactly(x.get("text"), ["continue", "allow", "confirm", "next", "weiter", "continuer", "continuar", "continua", "далее", "devam"])), None)
                if go is not None:
                    await self.press(go, nav=True)
                    continue
                break
        except Exception as e:
            self.log(f"Continue with Google didn't finish: {str(e).splitlines()[0] if str(e) else type(e).__name__}", "warn")
        if popup is not None and not popup.is_closed() and not ok:
            try:
                await popup.close()
            except Exception:
                pass
        if popup is not None or not ok:
            self.w.page = home if not home.is_closed() else next((p for p in self.w.ctx.pages if not p.is_closed()), home)
        if ok:
            self.google_used = True
            self.account["note"] = "Signed up with Google"
            self.password = None
            return True
        self.google_failed = True
        self.log("Google asked for more than the account chooser; signing up with email instead.")
        if self.w.page is home:
            try:
                if mailbox.site_of(home.url) != self.site:
                    await home.go_back()
            except Exception:
                pass
        return True

    # ---- pressing ----
    async def press(self, b: dict, nav: bool = False) -> None:
        from actions import _click
        label = words.norm(" ".join(filter(None, (b.get("text"), b.get("aria"), b.get("title")))))
        if never(label) and not (mailbox.site_of(self.w.page.url) == "google.com" and words.is_exactly(label, ["allow", "continue"])):
            raise NeedsYou(f"Masq won't press {b.get('text')!r}.", self.trail[-1] if self.trail else "")
        await screenlib.act(self.run, _click(self.run, {"target": b["target"], "expects_nav": False}), 15)
        if nav:
            await self.run.sleep(self.rng.uniform(0.8, 1.5))

    # ---- AI rescue ----
    async def rescue(self, s: screenlib.Screen, kind: str, why: str) -> bool:
        sig = s.signature()
        fix = self.fixes.get(sig)
        if fix and self.rescue_on_screen.get(sig, 0) == 0:
            self.rescue_on_screen[sig] = 1
            self.log("Doing what worked on this screen last time.")
            if await self.do_action(s, fix, learned=True):
                return True
        mode = self.settings.get("rescue") or "auto"
        if mode == "off":
            raise NeedsYou(f"Stuck on the {LABEL.get(kind, kind).lower()} screen: {why}.", kind)
        if self.rescues >= int(self.settings.get("max_rescues", 8) or 8):
            raise NeedsYou(f"Stuck on the {LABEL.get(kind, kind).lower()} screen after {self.rescues} AI tries.", kind)
        if self.rescue_on_screen.get(sig, 0) >= RESCUES_PER_SCREEN + (1 if fix else 0):
            raise NeedsYou(f"Stuck on the {LABEL.get(kind, kind).lower()} screen: the AI's ideas didn't move it on.", kind)
        via_chat = self.use_chat()
        import llm
        conns = [] if via_chat else self.ai_conns()
        if not via_chat and not conns:
            none = llm.why_none(getattr(self.w, "ai", None), self.ai_choice()) or "no AI is set up in Settings → AI"
            raise NeedsYou(f"Stuck on the {LABEL.get(kind, kind).lower()} screen ({why}), and {none}", kind)
        self.rescues += 1
        self.rescue_on_screen[sig] = self.rescue_on_screen.get(sig, 0) + 1
        tried = self.tried.get(sig, set())
        system = RESCUE_SYSTEM
        goal = {"signup": f"Create an account on {self.site} for this profile.", "login": f"Log in to {self.site} with the saved login.",
                "check": f"Tell whether this profile is logged in on {self.site}."}[self.goal]
        have = [k for k in ("email", "username", "first_name", "last_name", "full_name", "birthday", "country") if self._detail(k)]
        prompt = (f"Goal: {goal}\nScreens so far: {', '.join(self.trail[-12:])}\nWhy you are asked: {why}.\n"
                  f"Elements already pressed on this screen without success: {sorted(tried) or 'none'}.\n"
                  f"Details Masq can type (you name them, Masq types the value): {', '.join(have + ['password', 'code'])}.\n\n"
                  + s.for_ai())
        parts: list[dict] = [{"type": "text", "text": prompt}]
        shot_data: str | None = None
        try:
            import picture
            _page, _h, d = await self.w.tools()
            view = await d.view()
            shot = await picture.capture(self.w.page, d.cdp)
            shot_data = picture.preview(shot, float(view["w"]), float(view["h"]), width=1100)
            parts.insert(0, {"type": "image", "data": shot_data})
        except Exception:
            pass
        if via_chat:
            action = await self.ask_chat(system=system, prompt=prompt, schema=RESCUE_SCHEMA, shot=shot_data, kind=kind, page_url=s.url)
            if not action:
                raise NeedsYou(f"Stuck on the {LABEL.get(kind, kind).lower()} screen, and Claude chat (MCP) sent no valid action.", kind)
            self.log(f"Stuck: {why}. Asked Claude chat (MCP): {action.get('reason') or action.get('action')}.")
        else:
            try:
                # A small model on this computer did better on the page's text alone (5 of 6 practice runs against 2 of 6
                # with the picture, and 4 times as fast); an online AI after it in the chain still gets the picture.
                a = await llm.ask(conns, system=system, parts=parts, schema=RESCUE_SCHEMA, max_tokens=900, budget=self.budget,
                                  local_pictures=False,
                                  log=lambda t: self.log(t, "warn"))
            except Exception as e:
                raise NeedsYou(f"Stuck on the {LABEL.get(kind, kind).lower()} screen, and the AI couldn't help: "
                               f"{str(e).splitlines()[0] if str(e) else type(e).__name__}", kind)
            action = a.value or {}
            cost = f" (${a.cost:.3f})" if a.cost else ""
            self.log(f"Stuck: {why}. Asked {a.name}: {action.get('reason') or action.get('action')}{cost}.")
        if action.get("action") == "needs_person":
            raise NeedsYou(action.get("reason") or "The AI says a person must do this screen.", kind, action.get("reason") or "")
        if action.get("action") == "done":
            return True
        if mode == "ask":
            answer = await self.ask_person(s, kind, why, action)
            if answer == "self":
                await self.run.pause_for("user", "Finish this screen in the browser, then press Resume.")
                return True
            if answer != "do":
                raise NeedsYou("Stopped at your answer.", kind, describe_action(s, action))
        moved = await self.do_action(s, action)
        if moved:
            self.new_fixes[sig] = portable(s, action)
        return moved

    async def ask_person(self, s: screenlib.Screen, kind: str, why: str, action: dict) -> str:
        suggestion = describe_action(s, action)
        self.out({"kind": "needs_you", "site": self.site, "screen": kind, "reason": why, "suggestion": suggestion})
        self.run.answer = None
        await self.run.pause_for("rescue", json.dumps({"screen": LABEL.get(kind, kind), "why": why, "suggestion": suggestion, "action": action}))
        return getattr(self.run, "answer", None) or "do"

    def _detail(self, k: str) -> str:
        if k == "email":
            return self.email
        if k == "username":
            return self.names[self.name_i] if self.name_i < len(self.names) else ""
        if k == "full_name":
            return " ".join(x for x in (self.details.get("first_name"), self.details.get("last_name")) if x)
        if k == "country":
            return self.country
        return (self.details.get(k) or "").strip()

    async def do_action(self, s: screenlib.Screen, action: dict, learned: bool = False) -> bool:
        """Carries out one action the AI chose (or one a route learned), after checking it is allowed."""
        from actions import do_type
        kind = action.get("action")
        el = None
        if action.get("target"):                 # a learned one: found again by its target, wherever its number went
            el = next((e for e in s.fields + s.buttons if e.get("target") == action["target"] or
                       (action.get("text") and words.norm(e.get("text")) == words.norm(action["text"]))), None)
            if el is None:
                return False
        elif element_of(action) >= 0:
            el = s.by_id(element_of(action))
            if el is None:
                self.log("The AI named an element that isn't on the screen.", "warn")
                return False
        sig = s.signature()
        if el is not None:
            self.tried.setdefault(sig, set()).add(el["id"])
        if kind in ("click", "tick", "untick", "choose") and el is not None:
            label = " ".join(filter(None, (el.get("text"), el.get("aria"), el.get("title"))))
            if never(label) or el.get("role") in ("card", "phone"):
                self.log(f"Refused the AI's idea of pressing {label!r}.", "warn")
                return False
        if kind == "click" and el is not None:
            await self.press(el, nav=True)
        elif kind in ("tick", "untick") and el is not None:
            from actions import do_check
            await screenlib.act(self.run, do_check(self.run, {}, {"target": el["target"], "state": "on" if kind == "tick" else "off"}))
        elif kind == "choose" and el is not None and el.get("options"):
            want = words.norm(action.get("option"))
            opt = next((o[0] for o in el["options"] if words.norm(o[1]) == want or words.norm(o[0]) == want), None)
            if opt is None:
                return False
            await self.choose(el, opt)
        elif kind == "type" and el is not None:
            detail = action.get("detail") or ""
            if el.get("role") in ("phone", "card", "referral"):
                return False
            if detail == "password":
                if not self.password:
                    rules = password_rules(s, el)
                    self.password = make_password(self.rng, low=rules["low"], high=rules["high"], symbols=rules["symbols"])
                    self.run.keep_secret(self.password)
                    self.save("working", "Sending the password", "form")
                value = self.password
            elif detail == "code":
                return await self.on_code(s)
            elif detail == "text":
                value = to_text(action.get("text")).strip()[:200]
                if not value or el.get("role") in ("email", "password", "code", "username", "first_name", "last_name", "full_name", "birthday"):
                    return False
            elif detail == "birthday":
                bd = self.details.get("birthday") or ""
                if not bd:
                    raise NeedsYou("The site asks for a birthday: add it in the profile's Sign-up details.", "form")
                value = date_text(bd, date_format(el, s.lang))
            else:
                value = self._detail(detail)
                if not value:
                    raise NeedsYou(f"The site asks for {detail.replace('_', ' ')}: add it in the profile's Sign-up details.", "form")
            await screenlib.act(self.run, do_type(self.run, {}, {"target": el["target"], "text": value, "clear": bool(el.get("value")),
                                                                  "exact": detail == "password"}))
        elif kind == "key":
            key = action.get("key") or "Enter"
            if key not in ("Enter", "Escape", "Tab"):
                return False
            _page, hands, _d = await self.w.tools()
            await hands.shortcut(key)
        elif kind == "scroll":
            from actions import do_scroll
            await screenlib.act(self.run, do_scroll(self.run, {}, {"to": "down", "pixels": 500}))
        elif kind == "back":
            from actions import do_back
            await screenlib.act(self.run, do_back(self.run, {}, {}))
        elif kind == "wait":
            await self.run.sleep(5)
        elif kind == "get_code":
            return await self.on_code(s)
        elif kind == "open_link":
            return await self.on_check_email(s)
        elif kind == "close_popup":
            return await self.on_popup(s)
        else:
            return False
        await self.run.sleep(self.rng.uniform(1.0, 2.0))
        s2 = await screenlib.read(self.w, text=1500)
        return s2.progress_key() != s.progress_key() or kind in ("type", "tick", "untick", "choose")

    # ---- the end ----
    async def finish(self, s: screenlib.Screen) -> dict:
        if self.goal == "check":
            return {"health": "logged_in"}
        if truthy(self.p.get("tutorials", True)):
            try:
                closed = await tutorials.close_all(self.run, self.w, 20, extra_skip=(self.settings.get("extra_words") or {}).get("skip"), log=self.log)
                self.closed += [c for c in closed if c]
            except Stopped:
                raise
            except Exception as e:
                self.log(f"Closing tutorials stopped early: {str(e).splitlines()[0] if str(e) else type(e).__name__}", "warn")
        status = "verified" if self.verified or self.google_used else "created" if self.begun() or self.had else "existing"
        if self.goal == "login":
            status = self.account.get("status") if self.account.get("status") in ("verified", "created", "existing") else "existing"
            self.account["health"] = "logged_in"
            self.account["checked_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.save(status, "Signed up with Google" if self.google_used else "", "")
        self.save_route()
        self.log({"verified": f"Account on {self.site} made and confirmed.", "created": f"Account on {self.site} made.",
                  "existing": f"Logged in to {self.site}."}.get(status, f"Done on {self.site}."))
        return {"site": self.site, "email": self.email, "username": self.account.get("username", ""), "password": self.password or "",
                "status": status, "via": "google" if self.google_used else "email"}


class _Skip(Exception):
    def __init__(self, account: dict):
        self.account = account


LABEL = {"landing": "Home page", "form": "Sign-up form", "code": "Email code", "check_email": "Check your email",
         "popup": "Pop-up", "plan": "Choose a plan", "onboarding": "Onboarding questions", "done": "Done", "already": "Email already used",
         "phone": "Phone number", "payment": "Card or payment", "identity": "ID check", "unknown": "Unknown screen",
         "wrong_password": "Password refused", "totp": "2FA code", "totp_setup": "2FA setup", "logged_out": "Logged out", "locked": "Locked"}
BLOCK_TEXT = {"phone": "The site asks for a phone number. Masq doesn't fill these: add one by hand, then resume or run again.",
              "payment": "The site asks for a card or payment. Masq never fills these.",
              "identity": "The site asks for an ID or a selfie. Masq never does these."}

RESCUE_SYSTEM = (
    "You help a browser automation that is signing up for, or logging in to, a website for its owner, with the owner's own "
    "details. You see one screen (numbered elements, its text, sometimes a picture) and choose ONE next action. Rules: never "
    "choose anything that pays, upgrades, starts a trial, invites people, allows notifications or permissions, connects other "
    "accounts, posts, or deletes; never fill phone numbers, cards or ID documents (answer needs_person instead); never make up "
    "personal details: name a detail and Masq types the owner's value; for optional questions prefer Skip, Not now or a "
    "neutral answer; for a required free-text question (what will you use it for, company name) you may write a short plain "
    "answer with detail=text; prefer pressing the button that moves the form on once its fields are filled. If the account is "
    "already made and the page shows it, answer done. Use element -1 when the action needs none. Keep reason to one short "
    "sentence a person can read.")
RESCUE_SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ["click", "type", "choose", "tick", "untick", "key", "scroll", "back", "wait", "get_code",
                                              "open_link", "close_popup", "done", "needs_person"]},
        "element": {"type": "integer"},
        "detail": {"type": "string", "enum": ["", "email", "username", "first_name", "last_name", "full_name", "birthday", "country",
                                              "password", "code", "text"]},
        "text": {"type": "string"},
        "option": {"type": "string"},
        "key": {"type": "string", "enum": ["", "Enter", "Escape", "Tab"]},
        "reason": {"type": "string"},
    },
    "required": ["action", "element", "detail", "text", "option", "key", "reason"],
    "additionalProperties": False,
}


def describe_action(s: screenlib.Screen, action: dict) -> str:
    el = s.by_id(element_of(action)) if element_of(action) >= 0 else None
    what = repr((el.get("text") or el.get("label") or el.get("ph") or el.get("aria") or f"#{el['id']}")[:50]) if el else ""
    a = action.get("action")
    if a == "click":
        return f"Press {what}"
    if a == "type":
        return f"Type the {(action.get('detail') or 'text').replace('_', ' ')} into {what}" + (f": {action.get('text')!r}" if action.get("detail") == "text" else "")
    if a in ("tick", "untick"):
        return f"{'Tick' if a == 'tick' else 'Untick'} {what}"
    if a == "choose":
        return f"Choose {action.get('option')!r} in {what}"
    if a == "key":
        return f"Press the {action.get('key')} key"
    return {"scroll": "Scroll down", "back": "Go back", "wait": "Wait a moment", "get_code": "Get the code from the mail",
            "open_link": "Open the link from the mail", "close_popup": "Close the pop-up"}.get(a or "", a or "")


def portable(s: screenlib.Screen, action: dict) -> dict:
    """An action as a route keeps it: by the element's target and text, not its number on this one screen."""
    out = {k: v for k, v in action.items() if k in ("action", "detail", "option", "key")}
    if action.get("detail") == "text":
        out["text"] = action.get("text")
    el = s.by_id(element_of(action)) if element_of(action) >= 0 else None
    if el is not None:
        out["target"] = el["target"]
        out.setdefault("text", el.get("text") or "")
        out["element"] = -1
    return out


# ---------------------------------------------------------------------------
# The steps
# ---------------------------------------------------------------------------

async def do_signup(run: Run, step: dict, p: dict) -> None:
    eng = Engine(run, p, "signup")
    await _run_engine(run, eng, p, "account")


SITES_A_STEP = 20      # at most this many sites in one "Sign up on several sites" step


def site_list(value: Any) -> list[str]:
    """The sites a step was given: a list (from a variable), or text with commas, spaces or new lines between them.
    Each site once, in the order given."""
    items = value if isinstance(value, (list, tuple)) else re.split(r"[\s,;]+", to_text(value))
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        t = to_text(item.get("url") or item.get("site") if isinstance(item, dict) else item).strip()
        if not t:
            continue
        key = mailbox.site_of(t if "://" in t else "https://" + t)
        if key and key not in seen:
            seen.add(key)
            out.append(t)
    return out


async def do_signup_sites(run: Run, step: dict, p: dict) -> None:
    """Signs the profile up on each site in turn, with a pause between them. A site that stops (needs the person,
    is refused, fails) is noted and the next one goes on; the run's own stop still stops everything."""
    sites = site_list(p.get("sites"))
    if not sites:
        raise FlowError("value", "Give the sites to sign up on, like example.com, other.org.")
    if len(sites) > SITES_A_STEP:
        raise FlowError("value", f"One step signs up on at most {SITES_A_STEP} sites. Split the list.")
    into = to_text(p.get("into")).strip() or "accounts"
    results: list[dict] = []
    for i, site in enumerate(sites):
        if i:
            pause = run.seconds(p.get("pause"), 0.0) if to_text(p.get("pause")).strip() else random_pause()
            run.log(f"Waiting {pause:.0f} s before the next site.")
            await run.sleep(pause)
        run.log(f"Site {i + 1} of {len(sites)}: {site}.")
        one = {k: p.get(k) for k in ("mail", "google", "browse", "tutorials", "wait", "ai")}
        one.update({"url": site if "://" in site else "https://" + site, "exists": p.get("exists") or "skip"})
        eng = Engine(run, one, "signup")    # no browser for it: the whole step fails
        try:
            got = dict(await _run_engine(run, eng, one, None))
        except Stopped:
            raise
        except FlowError as e:
            got = dict(eng.result or {})
            got.update({"site": got.get("site") or eng.site, "status": "needs_you" if got.get("status") == "needs_you" else "failed",
                        "error": e.message})
            if got["status"] == "failed":
                run.log(f"{e.message}", "warn")
        got.pop("password", None)          # passwords stay in the saved logins, not in a list the log may show
        results.append(got)
        run.set_var(into, list(results))
    made = sum(1 for r in results if r.get("status") in ("created", "verified") and not r.get("error") and not r.get("skipped"))
    had = sum(1 for r in results if r.get("skipped"))
    stopped = sum(1 for r in results if r.get("error"))
    run.log(f"Done with {len(results)} site{'s' if len(results) != 1 else ''}: {made} signed up, {had} had an account already, "
            f"{stopped} stopped (see the Accounts page).")


def random_pause() -> float:
    return secretslib.SystemRandom().uniform(30.0, 90.0)


async def do_login(run: Run, step: dict, p: dict) -> None:
    eng = Engine(run, p, "login")
    await _run_engine(run, eng, p, "login")


async def _run_engine(run: Run, eng: Engine, p: dict, default_var: str | None) -> dict:
    """Runs the engine and saves what came of it into the step's variable (none when `default_var` is None). The
    value is also kept on `eng.result`, even when the step then fails."""
    into = (to_text(p.get("into")).strip() or default_var) if default_var is not None else None

    def keep(value: dict) -> dict:
        eng.result = value
        if into:
            run.set_var(into, value)
        return value

    def working() -> bool:                      # only an account this step began: a log-in that stops leaves one that was fine as it was
        return eng.saved and eng.account.get("status") == "working"
    try:
        result = await eng.go()
    except _Skip as s:
        run.log(f"This profile already has an account on {eng.site}; nothing to do.")
        return keep({"site": eng.site, "email": s.account.get("email"), "username": s.account.get("username"), "password": eng.password or "",
                     "status": s.account.get("status"), "skipped": True})
    except NeedsYou as e:
        run.log(f"Needs you: {e.reason}", "warn")
        if eng.goal == "signup" or eng.account:
            eng.save("needs_you", e.reason, e.screen, e.suggestion)
        eng.save_route()
        eng.out({"kind": "needs_you", "site": eng.site, "screen": e.screen, "reason": e.reason, "suggestion": e.suggestion})
        keep({"site": eng.site, "email": eng.email, "username": eng.account.get("username", ""), "password": eng.password or "",
              "status": "needs_you", "note": e.reason})
        raise FlowError("failed", f"{eng.site}: {e.reason}")
    except Stopped:
        if working():
            eng.save("needs_you" if eng.password else "failed", "Stopped before it finished.", eng.trail[-1] if eng.trail else "")
        raise
    except asyncio.CancelledError:              # the step's own time limit
        if working():
            eng.save("needs_you" if eng.password else "failed", "The step ran out of time.", eng.trail[-1] if eng.trail else "")
        raise
    except Exception as e:
        why = e.message if isinstance(e, FlowError) else first_line(e)
        if working():
            eng.save("failed", why, eng.trail[-1] if eng.trail else "")
        if isinstance(e, FlowError):
            raise
        raise FlowError("failed", f"{eng.site}: {why}") from e
    return keep(result)


async def do_account_check(run: Run, step: dict, p: dict) -> None:
    from actions import do_goto
    eng = Engine(run, p, "check")
    accounts = [a for a in eng.cfg.get("accounts") or [] if a.get("site") == eng.site]
    eng.account = dict(accounts[0]) if accounts else {}
    eng.email = (eng.details.get("address") or eng.details.get("google_email") or eng.account.get("email") or "").lower()
    await screenlib.act(run, do_goto(run, {}, {"url": eng.url, "wait": "load"}), 45)
    await eng.w.landed(run)
    s = await eng.look()
    if eng.logged_in(s):
        health = "logged_in"
    elif words.has(s.all_text, words.LOCKED):
        health = "locked"
    elif words.has(s.all_text, words.CHECK_EMAIL) or words.has(s.all_text, ["verify your email", "confirm your email"]):
        health = "needs_verification"
    else:
        health = "logged_out"
    run.log(f"{eng.site}: {health.replace('_', ' ')}.")
    if eng.account:
        eng.account.update({"health": health, "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
        eng.out({"kind": "account", "account": eng.account, "password": None, "totp": None, "login_name": eng.account.get("email") or eng.email})
    into = to_text(p.get("into")).strip() or "health"
    run.set_var(into, health)


async def do_email_code(run: Run, step: dict, p: dict) -> None:
    w = run.world
    if w is None or w.ctx is None:
        raise FlowError("failed", "This step needs a browser.")
    site = to_text(p.get("site")).strip() or w.page.url
    eng = Engine(run, {"url": site, "mail": p.get("mail"), "wait": p.get("wait"), "shape": p.get("shape"), "ai": p.get("ai")}, "check")
    eng.email = (eng.details.get("address") or eng.details.get("google_email") or "").strip().lower()
    if not eng.email:
        raise FlowError("failed", "This profile has no email address. Add it in the profile's Sign-up details.")
    since = time.time() - float(to_number(p.get("minutes") or 10)) * 60 if p.get("since") == "minutes" else time.time() - 5
    started = getattr(run, "step_starts", [0, 0])[-1]
    if p.get("since") != "minutes" and started:
        since = time.time() - max(0.0, time.monotonic() - started) - 5
    eng.sent_at = since
    s = await screenlib.read(w, text=2000)
    shape = eng.shape(s)
    m = await eng.get_mail()
    if m is None:
        raise FlowError("not_found", f"No mail from {eng.site} came to {eng.email} within {eng.wait_mail:g} seconds.")
    want = "link" if shape.kind == "link" else "code"
    code, link = await eng.read_mail(m, shape, want=want)
    if not code and not link:
        raise FlowError("not_found", f"The mail from {eng.site} ({mailbox.subject_of(m)!r}) has no {'link' if want == 'link' else 'code'} Masq could tell apart for sure.")
    eng.mail_done(m)
    into = to_text(p.get("into")).strip() or "code"
    if code:
        run.keep_secret(code)
        if truthy(p.get("fill", True)) and any(f["role"] == "code" for f in s.fields):
            await eng.put_code(s, code)
        run.set_var(into, code)
    else:
        if truthy(p.get("fill", True)):
            await eng.open_link(link)
        run.set_var(into, link)


async def do_totp_code(run: Run, step: dict, p: dict) -> None:
    import logins as loginslib
    w = run.world
    where = to_text(p.get("site")).strip() or (w.page.url if w and w.ctx else "")
    where = where if "://" in where else "https://" + where
    site = mailbox.site_of(where)
    login = saved_login(run, where)
    totp = getattr(login, "_totp", None) if login is not None else None
    if not totp:
        raise FlowError("failed", f"There is no 2FA secret saved for {site}. Add it in the profile's Logins tab.")
    code = loginslib.code_at(totp, time.time())
    run.keep_secret(code)
    if truthy(p.get("fill", True)) and w is not None and w.ctx is not None:
        s = await screenlib.read(w, text=800)
        if any(f["role"] == "code" for f in s.fields):
            eng = Engine(run, {"url": site}, "check")
            await eng.put_code(s, code)
    run.set_var(to_text(p.get("into")).strip() or "code", code)


async def do_tutorials(run: Run, step: dict, p: dict) -> None:
    w = run.world
    if w is None or w.ctx is None:
        raise FlowError("failed", "This step needs a browser.")
    settings = (getattr(w, "signup", None) or {}).get("settings") or {}
    closed = await tutorials.close_all(run, w, run.seconds(p.get("seconds"), 20.0), extra_skip=(settings.get("extra_words") or {}).get("skip"))
    run.log(f"Closed {len(closed)} pop-up{'s' if len(closed) != 1 else ''}." if closed else "Nothing to close.")
    if to_text(p.get("into")).strip():
        run.set_var(to_text(p.get("into")).strip(), len(closed))


HANDLERS = {"signup": do_signup, "signup_sites": do_signup_sites, "login": do_login, "email_code": do_email_code, "totp_code": do_totp_code,
            "account_check": do_account_check, "tutorials": do_tutorials}
