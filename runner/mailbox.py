"""Finds the mail a site sent this profile and reads the code or the link in it, for the sign-up engine and the Get
email code step.

A mail counts only when every check passes: it came after the moment asked for (the last press that made the site
send one), it was sent to this profile's own address, it is from the site (its sender's domain, or the site's name in
it when a mailing service sent it), it reads like a sign-up or sign-in mail, and Masq hasn't used it before. Of the
mails that pass, the newest is read.

Two mailboxes: the profile's Gmail, read in a tab of the profile's own browser (the same IP and fingerprint Google
always sees, read like a person: a search, a press on the mail, a read), and any IMAP mailbox (through the profile's
proxy unless told otherwise).

The pure parts (`site_of`, `matches`, `codes`, `best_code`, `links`) are separate from the reading so tests reach
them without a mailbox."""
from __future__ import annotations

import asyncio
import datetime
import email
import email.header
import email.utils
import html as htmllib
import imaplib
import re
import socket
import ssl
import struct
import time
from dataclasses import dataclass, field
from typing import Any, Callable
from urllib.parse import parse_qs, quote, unquote, urlparse

import extract
import signup_words as words

# ---------------------------------------------------------------------------
# Sites and senders
# ---------------------------------------------------------------------------

# Second-level endings under which the name that is the site's own comes one place further left.
TWO_LEVEL = {
    "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk", "com.au", "net.au", "org.au", "edu.au", "co.nz", "org.nz",
    "co.jp", "ne.jp", "or.jp", "ac.jp", "co.kr", "or.kr", "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.tr", "com.cn",
    "net.cn", "org.cn", "com.hk", "com.sg", "com.tw", "co.in", "net.in", "org.in", "firm.in", "co.za", "com.my", "com.ph",
    "com.vn", "co.id", "or.id", "web.id", "com.ua", "co.il", "com.eg", "com.sa", "com.pk", "com.ng", "com.co", "com.pe",
    "co.th", "in.th", "com.bd", "com.np", "com.lk", "co.ke", "com.gh", "com.qa", "com.kw", "com.om", "com.bh", "co.ae",
    "com.pl", "com.ve", "com.ec", "com.uy", "com.py", "com.bo", "com.do", "com.gt", "com.sv", "com.ni", "com.pa", "co.cr",
}


def site_of(url_or_host: str | None) -> str:
    """The site an address belongs to, its registrable name: `https://app.mail.example.co.uk/x` → `example.co.uk`.
    An IP address or a one-word host (localhost) is itself."""
    s = str(url_or_host or "").strip().lower()
    if "://" in s:
        s = urlparse(s).hostname or ""
    s = s.split("/")[0].split(":")[0].rsplit("@", 1)[-1].strip(".")
    if not s or re.fullmatch(r"[\d.]+", s) or "." not in s:
        return s
    parts = s.split(".")
    if len(parts) >= 3 and ".".join(parts[-2:]) in TWO_LEVEL:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def brand_of(site: str) -> str:
    """The site's own name: `notion.so` → `notion`, `example.co.uk` → `example`."""
    s = site_of(site)
    return s.split(".")[0] if "." in s else s


def domain_of(address: str | None) -> str:
    a = str(address or "").strip().lower()
    return site_of(a.rsplit("@", 1)[-1]) if "@" in a else ""


# What a sign-up or sign-in mail says (subject or the start of its text).
MAIL_WORDS = words.CODE + words.CHECK_EMAIL + [
    "welcome", "verify", "verification", "confirm", "confirmation", "activate", "activation", "sign in", "sign-in", "log in",
    "login", "your code", "magic link", "one-time", "password reset", "reset your password", "new password", "get started",
    "complete your registration", "finish signing up", "finish setting up", "validate", "security code", "otp",
    "willkommen", "bestätig", "bienvenue", "confirm", "bienvenido", "confirma", "bem-vindo", "benvenuto", "conferma",
    "welkom", "bevestig", "witamy", "potwierdź", "добро пожаловать", "подтверд", "hoş geldiniz", "doğrula", "selamat datang",
    "verifikasi", "chào mừng", "xác nhận", "ようこそ", "確認", "欢迎", "验证", "환영", "인증", "مرحبا", "تأكيد", "स्वागत", "सत्यापन",
]


@dataclass
class Mail:
    key: str                      # how Masq knows it was used: "gmail:<message id>" or "imap:<Message-ID>"
    sender: str = ""              # the sender's address
    sender_name: str = ""
    to: list[str] = field(default_factory=list)
    subject: str = ""
    at: float = 0.0               # when it arrived (unix seconds); 0 = unknown (the mailbox's own search vouched for the time)
    text: str = ""
    links: list[dict] = field(default_factory=list)      # {"text", "href"}
    strong: list[str] = field(default_factory=list)      # text shown big, bold or spaced out (where codes are put)
    owner: str = ""               # the mailbox's own address, when the mailbox itself says it (Gmail's title)


# Hosted sign-up systems: the hosts their sign-up pages are on, and the domains their own mails come from. Their
# mails often don't name the site (Cognito's "Your verification code" from verificationemail.com), so a mail from one
# counts only when the engine saw that system's page in this sign-up.
HOSTED: dict[str, dict[str, tuple[str, ...]]] = {
    "Auth0": {"hosts": ("auth0.com",), "senders": ("auth0user.net", "auth0.com")},
    "Amazon Cognito": {"hosts": ("amazoncognito.com",), "senders": ("verificationemail.com",)},
    "Okta": {"hosts": ("okta.com", "oktapreview.com", "okta-emea.com"), "senders": ("okta.com", "oktapreview.com", "okta-emea.com")},
    "Clerk": {"hosts": ("accounts.dev", "clerk.com", "clerk.dev"), "senders": ("clerk.dev", "clerk.com", "accounts.dev")},
    "Stytch": {"hosts": ("stytch.com",), "senders": ("stytch.com",)},
    "Firebase": {"hosts": ("firebaseapp.com",), "senders": ("firebaseapp.com",)},
    "Supabase": {"hosts": ("supabase.co",), "senders": ("supabase.io", "supabase.co")},
    "WorkOS": {"hosts": ("authkit.app", "workos.com"), "senders": ("workos.com", "workos.dev")},
    "Descope": {"hosts": ("descope.com",), "senders": ("descope.com",)},
    "Kinde": {"hosts": ("kinde.com",), "senders": ("kinde.com",)},
    "FusionAuth": {"hosts": ("fusionauth.io",), "senders": ("fusionauth.io",)},
    "Microsoft Entra": {"hosts": ("b2clogin.com", "ciamlogin.com"), "senders": ("microsoftonline.com", "accountprotection.microsoft.com")},
}


def hosted_of(url: str) -> str | None:
    """The hosted sign-up system a page or frame is on, by its address."""
    host = (urlparse(url).hostname or "").lower() if "://" in (url or "") else (url or "").lower()
    for name, h in HOSTED.items():
        if any(host == d or host.endswith("." + d) for d in h["hosts"]):
            return name
    return None


def hosted_senders(names: set[str] | list[str] | tuple[str, ...]) -> tuple[str, ...]:
    return tuple(d for n in names for d in HOSTED.get(n, {}).get("senders", ()))


def _from_site(m: Mail, site: str, hosted: tuple[str, ...] = ()) -> bool:
    s, brand = site_of(site), brand_of(site)
    sender_site = domain_of(m.sender)
    if not s or sender_site == s or sender_site in hosted:
        return True
    return bool(brand and len(brand) >= 3 and (brand in words.norm(m.sender) or brand in words.norm(m.sender_name)
                                               or brand in words.norm(m.subject) or brand in words.norm(m.text[:1500])
                                               or any(brand in (l.get("href") or "").lower() for l in m.links)))


def matches(m: Mail, *, site: str, address: str, since: float, used: set[str] | frozenset = frozenset(),
            hosted: tuple[str, ...] = ()) -> list[str]:
    """Why a mail doesn't count (empty when it does). `hosted`: sender domains of hosted sign-up systems the site
    was seen using in this sign-up."""
    why: list[str] = []
    if m.key in used:
        why.append("Masq has used this mail already")
    if m.at and m.at < since - 90:
        why.append("it came before the site was asked to send one")
    want = address.strip().lower()
    to = [t.strip().lower() for t in m.to if t.strip()]
    if want:
        if to and want not in to:
            why.append(f"it was sent to {', '.join(to[:2])}, not {want}")
        elif not to and m.owner and m.owner.lower() != want:
            why.append(f"it is in {m.owner}'s mailbox, not {want}'s")
    if not _from_site(m, site, hosted):
        why.append(f"it is from {m.sender or 'someone else'}, not {site_of(site)}")
    if not words.has(m.subject + " " + m.text[:2000], MAIL_WORDS) and not codes(m):
        why.append("it doesn't read like a sign-up mail")
    return why


# ---------------------------------------------------------------------------
# Codes
# ---------------------------------------------------------------------------

_WORD_CODE = re.compile(r"(?<![\w-])([A-Za-z]{3,10}(?:[- ][A-Za-z]{3,10}){1,3})(?![\w-])")
_FOOTER = re.compile(r"unsubscribe|privacy policy|terms of service|all rights reserved|©|\(c\) \d{4}|you received this|"
                     r"this email was sent|manage preferences|abmelden|désabonner|cancelar suscripción|darse de baja|"
                     r"descadastrar|disiscriviti|отписаться", re.I)


@dataclass
class Shape:
    """What the site's code box takes, read from the page: its length (from the box's limit or the number of
    one-figure boxes), and whether it takes only figures."""
    length: int = 0
    digits: bool = False
    kind: str = "auto"            # the step's own choice: auto, digits, letters, words, link


def codes(m: Mail, shape: Shape | None = None) -> list[tuple[str, float, str]]:
    """Every likely code in a mail, best first: (code, score, why)."""
    shape = shape or Shape()
    text = (m.subject + "\n" + m.text)
    cut = _FOOTER.search(text)
    foot = cut.start() if cut and cut.start() > len(m.subject) + 40 else len(text)
    keys = [k.lower() for k in extract.CODE_WORDS] + ["code", "use", "enter", "your"]
    strong = {re.sub(r"\s+", " ", s).strip() for s in m.strong if s.strip()}
    strong_joined = {s.replace(" ", "").replace("-", "") for s in strong}
    out: dict[str, tuple[float, str]] = {}

    def add(code: str, at: int, base: float, kind: str) -> None:
        score, why = base, [kind]
        flat = code.replace(" ", "").replace("-", "")
        if code in strong or flat in strong_joined:
            score += 5
            why.append("shown big or bold")
        if at >= 0 and extract._near(text, at, len(code), keys):
            score += 3
            why.append("next to 'code'")
        if at >= 0 and at < len(m.subject) + 1:
            score += 1.5
            why.append("in the subject")
        if at >= foot:
            score -= 4
            why.append("in the footer")
        if extract._year(flat):
            score -= 4
        if shape.length and len(flat) == shape.length:
            score += 2.5
        elif shape.length and len(flat) != shape.length:
            score -= 3
        if shape.digits and not flat.isdigit():
            score -= 6
        if shape.kind == "digits" and not flat.isdigit():
            score -= 6
        if shape.kind == "words" and kind != "words":
            score -= 4
        if shape.kind == "letters" and kind == "words":
            score -= 3
        if flat in out and out[flat][0] >= score:
            return
        out[flat if kind != "words" else code] = (score, ", ".join(why))

    for at, c in extract._codes(text, 4, 10, False):
        add(c, at, 2.0, "figures")
    for at, c in extract._codes(text, 5, 10, True):
        if not c.isdigit():
            add(c, at, 1.5, "letters and figures")
    for s in strong:                         # a short block shown on its own: a code in any form
        flat = s.replace(" ", "").replace("-", "")
        if 4 <= len(flat) <= 12 and re.fullmatch(r"[A-Za-z0-9]+", flat) and (re.search(r"\d", flat) or flat.isupper()):
            add(s if " " not in s else flat, text.find(s), 2.0, "a block on its own")
    for mt in _WORD_CODE.finditer(text):
        phrase = mt.group(1)
        parts = re.split(r"[- ]", phrase)
        on_own = phrase in strong
        near = extract._near(text, mt.start(), len(phrase), keys)
        if (on_own or (near and "-" in phrase)) and not words.has(phrase, ["click here", "sign in", "log in", "this code", "your code"]):
            if all(p.islower() or p.isupper() for p in parts):
                add(phrase, mt.start(), 0.5 if not on_own else 2.5, "words")
    ranked = sorted(((c, s, w) for c, (s, w) in out.items()), key=lambda x: -x[1])
    return ranked


def subject_of(m: Mail) -> str:
    """The mail's subject for the log, with any code in it hidden ("482 913 is your code")."""
    out = m.subject
    for flat, _score, _why in codes(m):
        out = re.sub(r"[ -]?".join(re.escape(c) for c in re.sub(r"[ -]", "", flat)), "•••", out, flags=re.I)
    return out[:60]


def best_code(m: Mail, shape: Shape | None = None) -> tuple[str | None, list[tuple[str, float, str]]]:
    """The code to use, or None when no candidate clearly wins (then the AI reads the mail, or the person does)."""
    ranked = [r for r in codes(m, shape) if r[1] >= 3.0]
    if not ranked:
        return None, codes(m, shape)
    if len(ranked) == 1 or ranked[0][1] - ranked[1][1] >= 2.5:
        return ranked[0][0], ranked
    return None, ranked


# ---------------------------------------------------------------------------
# Links
# ---------------------------------------------------------------------------

LINK_YES = ["verify", "confirm", "activate", "validate", "magic", "sign in", "sign-in", "log in", "login", "continue",
            "get started", "complete", "finish", "set password", "reset password", "choose a password", "click here",
            "bestätigen", "aktivieren", "anmelden", "confirmer", "activer", "se connecter", "confirmar", "activar", "iniciar sesión",
            "ativar", "entrar", "conferma", "attiva", "accedi", "bevestigen", "activeren", "potwierdź", "aktywuj",
            "подтвердить", "активировать", "войти", "doğrula", "etkinleştir", "verifikasi", "aktifkan", "xác nhận", "kích hoạt",
            "確認", "認証", "验证", "激活", "确认", "인증", "확인", "تأكيد", "تفعيل", "सत्यापित"]
HREF_YES = re.compile(r"verif|confirm|activat|validat|magic|token|auth|login|signin|sign-in|callback|email[-_]?(link|verify)|"
                      r"onboard|invite|reset|passwordless|otp|code=|key=", re.I)
LINK_NO = re.compile(r"unsubscribe|optout|opt-out|preferences|privacy|terms|legal|help|support|faq|contact|careers|"
                     r"twitter\.com|(?<![\w-])x\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|tiktok\.com|apps\.apple|"
                     r"play\.google|mailto:|tel:|view in browser|view online|webversion", re.I)


def unwrap(href: str) -> str:
    """A link Gmail or a safe-links service wrapped: the address inside it."""
    h = htmllib.unescape(href or "").strip()
    u = urlparse(h)
    host = (u.hostname or "").lower()
    if host.endswith("google.com") and u.path in ("/url", "/url/"):
        q = parse_qs(u.query).get("q") or parse_qs(u.query).get("url")
        if q:
            return q[0]
    if host.endswith("safelinks.protection.outlook.com"):
        q = parse_qs(u.query).get("url")
        if q:
            return q[0]                      # parse_qs has decoded it once: a %2B in the site's own token must stay
    return h


def links(m: Mail, site: str) -> list[tuple[str, float, str]]:
    """The links in a mail that may be the one to open, best first: (address, score, its text)."""
    brand, s = brand_of(site), site_of(site)
    out: list[tuple[str, float, str]] = []
    for l in m.links:
        href = unwrap(l.get("href") or "")
        if not href.startswith(("http://", "https://")):
            continue
        text = (l.get("text") or "").strip()
        if LINK_NO.search(href.lower().replace(brand, "")) or LINK_NO.search(text):      # helpscout.com is no help page
            continue
        score = 0.0
        if words.has(text, LINK_YES):
            score += 4
        if HREF_YES.search(href):
            score += 3
        host = site_of(href)
        if host == s:
            score += 2
        elif brand and brand in href.lower():
            score += 1
        if len(text) > 60:
            score -= 1                       # a whole paragraph made a link
        if score > 0:
            out.append((href, score, text[:80]))
    out.sort(key=lambda x: -x[1])
    return out


def best_link(m: Mail, site: str) -> tuple[str | None, list[tuple[str, float, str]]]:
    ranked = [r for r in links(m, site) if r[1] >= 4]
    if not ranked:
        return None, links(m, site)
    if len(ranked) == 1 or ranked[0][1] - ranked[1][1] >= 2 or ranked[0][0] == ranked[1][0]:
        return ranked[0][0], ranked
    return None, ranked


# ---------------------------------------------------------------------------
# Reading a message (IMAP, or HTML from anywhere)
# ---------------------------------------------------------------------------

def _decode(h: Any) -> str:
    try:
        return str(email.header.make_header(email.header.decode_header(str(h or ""))))
    except Exception:
        return str(h or "")


class _Html:
    """Text, links and emphasised blocks out of a mail's HTML, with nothing but the standard library."""

    def __init__(self, html: str):
        from html.parser import HTMLParser

        self.text_parts: list[str] = []
        self.links: list[dict] = []
        self.strong: list[str] = []
        outer = self

        class P(HTMLParser):
            def __init__(self) -> None:
                super().__init__(convert_charrefs=True)
                self.stack: list[tuple[str, bool]] = []
                self.href: str | None = None
                self.link_text: list[str] = []
                self.buf: list[str] = []
                self.skip = 0

            def handle_starttag(self, tag: str, attrs: list) -> None:
                a = dict(attrs)
                if tag in ("style", "script", "title"):      # not the head: some mails never close theirs
                    self.skip += 1
                    return
                style = (a.get("style") or "").lower().replace(" ", "")
                big = bool(re.search(r"font-size:(1[89]|[2-9]\d)px|font-size:(1\.[2-9]|[2-9])(em|rem)|letter-spacing:([2-9]|1\d)px", style))
                emph = tag in ("b", "strong", "h1", "h2", "h3", "code", "pre", "tt", "kbd") or big or "font-weight:bold" in style \
                    or re.search(r"font-weight:[6-9]00", style) is not None
                if tag in ("br", "p", "div", "tr", "li", "h1", "h2", "h3", "table", "td"):
                    outer.text_parts.append("\n")
                self.stack.append((tag, emph))
                if emph:
                    self.buf = []
                if tag == "a":
                    self.href = a.get("href") or ""
                    self.link_text = []

            def handle_endtag(self, tag: str) -> None:
                if tag in ("style", "script", "title"):
                    self.skip = max(0, self.skip - 1)
                    return
                while self.stack:
                    t, emph = self.stack.pop()
                    if emph:
                        s = re.sub(r"\s+", " ", "".join(self.buf)).strip()
                        if s and len(s) <= 40:
                            outer.strong.append(s)
                        self.buf = []
                    if t == tag:
                        break
                if tag == "a" and self.href is not None:
                    outer.links.append({"href": self.href, "text": re.sub(r"\s+", " ", "".join(self.link_text)).strip()})
                    self.href = None
                if tag in ("p", "div", "tr", "li", "h1", "h2", "h3", "td"):
                    outer.text_parts.append("\n")

            def handle_data(self, data: str) -> None:
                if self.skip:
                    return
                outer.text_parts.append(data)
                if any(e for _t, e in self.stack):
                    self.buf.append(data)
                if self.href is not None:
                    self.link_text.append(data)

        try:
            P().feed(html)
        except Exception:
            pass

    @property
    def text(self) -> str:
        t = "".join(self.text_parts).replace("\r", "")
        t = re.sub(r"[ \t ]+", " ", t)
        return re.sub(r"\n\s*\n+", "\n", t).strip()


def parse_message(raw: bytes, key_prefix: str = "imap:") -> Mail:
    msg = email.message_from_bytes(raw)
    plain, html = "", ""
    for part in msg.walk() if msg.is_multipart() else [msg]:
        ctype = part.get_content_type()
        if part.get_filename():
            continue
        try:
            payload = part.get_payload(decode=True) or b""
            try:
                text = payload.decode(part.get_content_charset() or "utf-8", "replace")
            except LookupError:               # a character set Python doesn't know: its figures and links still read
                text = payload.decode("utf-8", "replace")
        except Exception:
            continue
        if ctype == "text/plain" and not plain:
            plain = text
        elif ctype == "text/html" and not html:
            html = text
    parsed = _Html(html) if html else None
    if parsed and not parsed.text and plain.strip():
        parsed = None                         # only pictures in the HTML: the plain part says it
    text = parsed.text if parsed else plain
    found = parsed.links if parsed else [{"href": u.rstrip(".,;:!?"), "text": ""} for u in re.findall(r"https?://[^\s<>\"')\]]+", plain)]
    # split before decoding: a name may hold a comma once decoded ("Acme, Inc")
    name, sender = email.utils.parseaddr(str(msg.get("From") or ""))
    name = _decode(name)
    to = [a for _n, a in email.utils.getaddresses([str(msg.get(h)) for h in ("To", "Cc", "Delivered-To", "X-Original-To") if msg.get(h)])]
    try:
        when = email.utils.parsedate_to_datetime(msg.get("Date")) if msg.get("Date") else None
        if when is not None and when.tzinfo is None:
            when = when.replace(tzinfo=datetime.timezone.utc)     # "-0000": UTC, the sender's zone unknown
        at = when.timestamp() if when is not None else 0.0
    except Exception:
        at = 0.0
    mid = (msg.get("Message-ID") or "").strip() or f"{sender}|{msg.get('Date')}|{_decode(msg.get('Subject'))}"
    return Mail(key=key_prefix + mid, sender=sender.lower(), sender_name=name, to=[t.lower() for t in to if t], subject=_decode(msg.get("Subject")),
                at=at, text=text[:40000], links=found[:200], strong=(parsed.strong if parsed else [])[:60])


# ---------------------------------------------------------------------------
# IMAP, through the profile's proxy
# ---------------------------------------------------------------------------

def _proxy_parts(proxy: str) -> tuple[str, str, int, str, str] | None:
    if not proxy:
        return None
    u = urlparse(proxy if "://" in proxy else f"http://{proxy}")
    scheme = (u.scheme or "http").lower()
    if scheme not in ("http", "https", "socks5", "socks5h"):
        raise MailError(f"IMAP can't go through a {scheme} proxy; turn off 'through the profile's proxy' or use an HTTP or SOCKS5 proxy.")
    return scheme, u.hostname or "", int(u.port or (1080 if scheme.startswith("socks") else 443 if scheme == "https" else 80)), unquote(u.username or ""), unquote(u.password or "")


def _take(s: socket.socket, n: int) -> bytes:
    """Exactly `n` bytes: a proxy far away may send its answer in pieces."""
    got = b""
    while len(got) < n:
        chunk = s.recv(n - len(got))
        if not chunk:
            raise MailError("The proxy closed the connection before it reached the mail server.")
        got += chunk
    return got


def tunnel(host: str, port: int, proxy: str | None, timeout: float = 20.0) -> socket.socket:
    """A TCP connection to host:port, through an HTTP (CONNECT) or SOCKS5 proxy when one is given."""
    parts = _proxy_parts(proxy or "")
    if not parts:
        return socket.create_connection((host, port), timeout=timeout)
    scheme, phost, pport, user, pw = parts
    s = socket.create_connection((phost, pport), timeout=timeout)
    try:
        if scheme.startswith("socks"):
            s.sendall(b"\x05\x02\x00\x02" if user else b"\x05\x01\x00")
            _ver, method = _take(s, 2)
            if method == 0x02:
                u8, p8 = user.encode(), pw.encode()
                s.sendall(b"\x01" + bytes([len(u8)]) + u8 + bytes([len(p8)]) + p8)
                if _take(s, 2)[1] != 0:
                    raise MailError("The proxy refused its login for the mailbox connection.")
            elif method != 0x00:
                raise MailError("The SOCKS proxy wants a way of logging in Masq doesn't have.")
            h = host.encode()
            s.sendall(b"\x05\x01\x00\x03" + bytes([len(h)]) + h + struct.pack(">H", port))
            if _take(s, 2)[1] != 0:
                raise MailError("The proxy couldn't reach the mail server.")
            kind = _take(s, 2)[1]
            _take(s, 4 + 2 if kind == 1 else 16 + 2 if kind == 4 else _take(s, 1)[0] + 2)
        else:
            auth = ""
            if user:
                import base64
                auth = "Proxy-Authorization: Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode() + "\r\n"
            s.sendall(f"CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n{auth}\r\n".encode())
            head = b""
            while b"\r\n\r\n" not in head and len(head) < 8192:
                chunk = s.recv(1024)
                if not chunk:
                    break
                head += chunk
            status = head.split(b" ", 2)[1:2]
            if not status or status[0] != b"200":
                raise MailError("The proxy couldn't reach the mail server" + (" (it wants a login)" if b"407" in head[:20] else "") + ".")
        return s
    except Exception:
        s.close()
        raise


class MailError(Exception):
    pass


class _ImapTunnel(imaplib.IMAP4_SSL):
    def __init__(self, host: str, port: int, proxy: str | None, timeout: float):
        self._proxy, self._timeout = proxy, timeout
        super().__init__(host, port, ssl_context=ssl.create_default_context(), timeout=timeout)

    def _create_socket(self, timeout: Any = None) -> socket.socket:   # Python 3.9+: called by open()
        raw = tunnel(self.host, self.port, self._proxy, self._timeout)
        return self.ssl_context.wrap_socket(raw, server_hostname=self.host)


def _imap_fetch(cfg: dict, since: float, site: str, address: str, used: set[str], proxy: str | None,
                hosted: tuple[str, ...] = ()) -> list[Mail]:
    """Mails in the inbox and the spam folder since `since` (newest first) that are from the site, read in full."""
    host, port = cfg.get("imap_host") or "", int(cfg.get("imap_port") or 993)
    if not host or not cfg.get("imap_user"):
        raise MailError("The profile's IMAP mailbox isn't set up: add its server, user and app password in the profile's Sign-up details.")
    try:
        box = _ImapTunnel(host, port, proxy if cfg.get("imap_proxy", True) else None, 25.0)
    except MailError:
        raise
    except Exception as e:
        raise MailError(f"Couldn't reach the mail server {host}: {str(e).splitlines()[0] if str(e) else type(e).__name__}") from None
    try:
        try:
            box.login(cfg.get("imap_user") or "", cfg.get("imap_password") or "")
        except imaplib.IMAP4.error:
            raise MailError(f"The mail server {host} refused the login. Gmail, Outlook and Yahoo need an app password, not the account's own.") from None
        folders = ["INBOX"]
        try:
            _typ, rows = box.list()
            for r in rows or []:
                line = r.decode("utf-8", "replace") if isinstance(r, bytes) else str(r)
                name = line.rsplit(' "/" ', 1)[-1].rsplit(' "." ', 1)[-1].strip().strip('"')
                if re.search(r"\\Junk|\\Spam", line) or re.search(r"(?i)^(spam|junk|bulk|junk e-?mail|\[gmail\]/spam)$", name):
                    folders.append(name)
        except Exception:
            pass
        day = time.strftime("%d-%b-%Y", time.gmtime(since - 86400))
        out: list[Mail] = []
        for folder in folders[:3]:
            try:
                typ, _ = box.select(f'"{folder}"', readonly=False)
                if typ != "OK":
                    continue
                typ, data = box.uid("search", None, "SINCE", day)
                uids = (data[0] or b"").split()[-40:] if typ == "OK" and data else []
            except Exception:
                continue
            for uid in reversed(uids):
                try:
                    typ, got = box.uid("fetch", uid, "(BODY.PEEK[] INTERNALDATE)")
                except Exception:
                    break                     # the connection dropped: the next look reads the rest
                if typ != "OK" or not got or not isinstance(got[0], tuple):
                    continue
                m = parse_message(got[0][1])
                said = b" ".join(g[0] if isinstance(g, tuple) else g for g in got if g)      # before or after the mail itself
                when = imaplib.Internaldate2tuple(said) if b"INTERNALDATE" in said else None
                if when:
                    m.at = time.mktime(when)
                m.key = "imap:" + m.key[5:]
                m.__dict__["_uid"], m.__dict__["_folder"] = uid, folder
                if m.at and m.at < since - 90:
                    continue
                if _from_site(m, site, hosted):
                    out.append(m)
        out.sort(key=lambda m: -m.at)
        return out
    finally:
        try:
            box.logout()
        except Exception:
            pass


def _imap_mark_read(cfg: dict, m: Mail, proxy: str | None) -> None:
    try:
        box = _ImapTunnel(cfg.get("imap_host") or "", int(cfg.get("imap_port") or 993), proxy if cfg.get("imap_proxy", True) else None, 20.0)
        box.login(cfg.get("imap_user") or "", cfg.get("imap_password") or "")
        box.select(f'"{m.__dict__.get("_folder") or "INBOX"}"')
        box.uid("store", m.__dict__["_uid"], "+FLAGS", "(\\Seen)")
        box.logout()
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Gmail, in the profile's own browser
# ---------------------------------------------------------------------------

GMAIL = "https://mail.google.com/mail/u/{n}/"

# The search results: one row per conversation. Read from our isolated world.
GMAIL_ROWS_JS = r"""() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const main = document.querySelector('[role=main]') || document;
  const rows = [...main.querySelectorAll('tr.zA, tr[role=row]')].filter((r) => r.offsetParent !== null && r.getBoundingClientRect().height > 8);
  const owner = (document.title.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [''])[0];
  const signedOut = /accounts\.google\.com/.test(location.host) || !!document.querySelector('form[action*="signin"], #identifierId');
  return { owner, signedOut, url: location.href, loaded: !!document.querySelector('[role=main]'),
    empty: !!(main.querySelector('td.TC') || /no messages matched|keine nachrichten|aucun message|no hay mensajes|nenhuma mensagem/i.test(clean(main.innerText).slice(0, 400))),
    rows: rows.slice(0, 20).map((r, i) => {
      const who = r.querySelector('[email]');
      const thread = r.querySelector('[data-legacy-thread-id], [data-thread-id]');
      const subject = r.querySelector('.bog, .bqe, [data-thread-id]');
      const box = r.getBoundingClientRect();
      return { i, sender: who ? who.getAttribute('email') : '', name: who ? (who.getAttribute('name') || clean(who.innerText)) : '',
        subject: clean(subject ? subject.innerText : ''), snippet: clean((r.querySelector('.y2') || {}).innerText || ''),
        thread: thread ? (thread.getAttribute('data-legacy-thread-id') || thread.getAttribute('data-thread-id')) : '',
        unread: r.classList.contains('zE'), text: clean(r.innerText).slice(0, 300),
        box: [box.left, box.top, box.width, box.height] };
    }) };
}"""

# The conversation opened: its newest message (at the bottom), read in full.
GMAIL_MESSAGE_JS = r"""() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const owner = (document.title.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [''])[0];
  const msgs = [...document.querySelectorAll('[data-message-id]')].filter((m) => m.querySelector('.a3s, .ii'));
  const m = msgs[msgs.length - 1];
  if (!m) return { owner, open: false, subject: clean((document.querySelector('h2.hP, [data-thread-perm-id]') || {}).innerText || '') };
  const body = [...m.querySelectorAll('.a3s, .ii')].pop();
  const from = m.querySelector('.gD[email], [email].go, span[email]');
  const to = [...m.querySelectorAll('.g2[email], .hb [email]')].map((e) => e.getAttribute('email'));
  const date = m.querySelector('.g3[title], span[title][alt], .g3');
  const strong = [];
  for (const e of body.querySelectorAll('*')) {
    if (strong.length > 60) break;
    const t = clean(e.innerText);
    if (!t || t.length > 40 || e.children.length > 2) continue;
    const cs = getComputedStyle(e);
    const big = parseFloat(cs.fontSize) >= 18 || parseFloat(cs.letterSpacing) >= 2 || Number(cs.fontWeight) >= 600 || /^(b|strong|h1|h2|h3|code|pre|kbd)$/.test(e.localName);
    if (big) strong.push(t);
  }
  return { owner, open: true, id: m.getAttribute('data-message-id') || m.getAttribute('data-legacy-message-id') || '',
    sender: from ? from.getAttribute('email') : '', name: from ? (from.getAttribute('name') || clean(from.innerText)) : '', to,
    date: date ? (date.getAttribute('title') || clean(date.innerText)) : '',
    subject: clean((document.querySelector('h2.hP') || {}).innerText || ''),
    text: (body.innerText || '').slice(0, 40000),
    links: [...body.querySelectorAll('a[href]')].slice(0, 200).map((a) => ({ href: a.getAttribute('data-saferedirecturl') ? a.href : a.href, text: clean(a.innerText).slice(0, 120) })),
    strong };
}"""

GMAIL_NAME_JS = r"""() => {
  const a = document.querySelector('a[aria-label*="@"][href*="accounts.google.com"], a[aria-label*="Google Account"], [aria-label*="Google Account"]');
  const label = a ? (a.getAttribute('aria-label') || '') : '';
  const m = label.match(/:\s*([^()\n]+?)\s*\(([^)]+@[^)]+)\)/) || label.match(/^([^()\n]+?)\s*\(([^)]+@[^)]+)\)/);
  return m ? { name: m[1].trim(), email: m[2].trim() } : null;
}"""


class Gmail:
    """The profile's Gmail, opened in a tab of its own browser for as long as a step needs it."""

    def __init__(self, w: Any, run: Any, address: str, base: str | None = None):
        self.w, self.run, self.address = w, run, address.strip().lower()
        self.base = base or GMAIL
        self.page: Any = None
        self.home: Any = None
        self.account = 0
        self.owner = ""

    async def open(self) -> None:
        from actions import RAW  # noqa: F401
        self.home = self.w.page
        self.page = await self.w.ctx.new_page()
        self.w.owned.append(self.page)
        self.w.page = self.page

    async def close(self) -> None:
        try:
            if self.page is not None and not self.page.is_closed():
                await self.page.close()
        except Exception:
            pass
        if self.home is not None and not self.home.is_closed():
            self.w.page = self.home
            try:
                await self.home.bring_to_front()
            except Exception:
                pass

    async def _call(self, js: str) -> Any:
        _p, _h, d = await self.w.tools()
        return await d.call(js, timeout=15.0)

    async def search(self, query: str) -> dict:
        """Opens Gmail's search for `query` in the account that is this profile's address (tries the first three)."""
        from actions import do_goto
        last: dict = {}
        for n in range(3):
            url = self.base.format(n=n) + "#search/" + quote(query, safe="")
            if self.page is not None and self.page.url == url:
                await self.page.reload(wait_until="load")         # the same search again: only a reload asks Gmail anew
            else:
                await do_goto(self.run, {}, {"url": url, "wait": "load"})
            for _ in range(40):
                await self.run.sleep(0.5)
                last = await self._call(GMAIL_ROWS_JS) or {}
                if last.get("signedOut"):
                    raise MailError("This profile isn't signed in to Gmail. Sign in once by hand in the profile, or set an IMAP mailbox in its Sign-up details.")
                if last.get("loaded") and (last.get("rows") or last.get("empty")):
                    break
            self.owner = (last.get("owner") or "").lower()
            if not self.address or not self.owner or self.owner == self.address:
                self.account = n
                return last
        raise MailError(f"None of the Google accounts signed in to this profile is {self.address} (Gmail shows {self.owner or 'another one'}).")

    async def read(self, row: dict) -> dict:
        """Opens a conversation from the search list like a person (a press on its row) and reads its newest message."""
        _p, hands, d = await self.w.tools()
        await self.w.pointer(hands, d)
        x, y, bw, bh = row["box"]
        await hands.click_at(x + bw * self.w.rng.uniform(0.35, 0.6), y + bh * self.w.rng.uniform(0.35, 0.65), min(bh, 30.0))
        got: dict = {}
        for _ in range(30):
            await self.run.sleep(0.4)
            got = await self._call(GMAIL_MESSAGE_JS) or {}
            if got.get("open") and got.get("text"):
                break
        await self.run.sleep(self.w.rng.uniform(0.8, 2.0) * self.w.pace)    # reads it
        return got

    async def back(self) -> None:
        _p, hands, _d = await self.w.tools()
        try:
            await self.page.go_back()
        except Exception:
            pass

    async def name(self) -> dict | None:
        try:
            return await self._call(GMAIL_NAME_JS)
        except Exception:
            return None

    async def archive(self) -> None:
        """Archives the open conversation by its Archive button (only mails the engine used)."""
        from actions import _click
        import screen as screenlib
        try:
            await screenlib.act(self.run, _click(self.run, {"target": {"by": [{"css": "[act='7'], div[aria-label^='Archive'][role=button], div[data-tooltip^='Archive']"}],
                                                                       "name": "Archive button"}}), wait=6.0)
        except Exception:
            pass                      # tidying is a nicety: the mail stays in the inbox


def gmail_mail(got: dict, row: dict) -> Mail:
    at = 0.0
    if got.get("date"):
        try:
            when = email.utils.parsedate_to_datetime(got["date"])
            # no zone ("-0000", or Gmail's own wording in the profile's zone): the search's after: vouches instead
            at = when.timestamp() if when.tzinfo is not None else 0.0
        except Exception:
            at = 0.0          # Gmail writes it in the profile's language: the search's after: has vouched for the time
    return Mail(key="gmail:" + (got.get("id") or row.get("thread") or row.get("subject", "")), sender=(got.get("sender") or row.get("sender") or "").lower(),
                sender_name=got.get("name") or row.get("name") or "", to=[t.lower() for t in got.get("to") or [] if t],
                subject=got.get("subject") or row.get("subject") or "", at=at, text=got.get("text") or "",
                links=got.get("links") or [], strong=got.get("strong") or [], owner=(got.get("owner") or "").lower())


# ---------------------------------------------------------------------------
# One search, either mailbox
# ---------------------------------------------------------------------------

@dataclass
class Found:
    mail: Mail
    code: str | None = None
    link: str | None = None
    candidates: list = field(default_factory=list)
    how: str = ""                 # "rules", "ai", or "" when nothing was read


async def wait_for_mail(run: Any, w: Any, *, kind: str, cfg: dict, address: str, site: str, since: float, used: set[str],
                        wait: float, proxy: str | None, log: Callable[[str], None], gmail_base: str | None = None,
                        tidy: bool = False, on_gmail: Callable[[Gmail], Any] | None = None, hosted: tuple[str, ...] = ()) -> Mail | None:
    """Looks every 10-15 seconds until a mail that passes every check comes, or `wait` seconds pass."""
    end = time.monotonic() + wait
    seen_why: dict[str, list[str]] = {}
    gm: Gmail | None = None
    reached = False
    try:
        while True:
            run.check() if hasattr(run, "check") else None
            got: list[Mail] = []
            if kind == "imap":
                try:
                    got = await asyncio.to_thread(_imap_fetch, cfg, since, site, address, used, proxy, hosted)
                    reached = True
                except MailError as e:
                    if not reached:
                        raise
                    log(f"{e} Trying again.")          # it answered a moment ago: one dropped connection isn't the end
            else:
                if gm is None:
                    gm = Gmail(w, run, address, gmail_base)
                    await gm.open()
                after = int(since - 120)
                q = f"in:anywhere after:{after}" + (f" to:({address})" if address else "")
                listing = await gm.search(q)
                rows = [r for r in listing.get("rows") or [] if _row_from_site(r, site, hosted)]
                for row in rows[:3]:
                    content = await gm.read(row)
                    if not content.get("open"):
                        log("A mail in Gmail didn't open; trying again.")
                        await gm.back()
                        continue
                    m = gmail_mail(content, row)
                    got.append(m)
                    if not matches(m, site=site, address=address or gm.owner, since=since, used=used, hosted=hosted):
                        if on_gmail is not None:
                            await on_gmail(gm)          # while Gmail is open: the account's name, for the profile
                        if tidy:
                            await gm.archive()
                        break
                    await gm.back()
            for m in got:
                why = matches(m, site=site, address=address or m.owner, since=since, used=used, hosted=hosted)
                if not why:
                    return m
                if m.key not in seen_why:
                    seen_why[m.key] = why
                    log(f"Skipped a mail ({subject_of(m)!r}): {why[0]}.")
            if time.monotonic() >= end:
                return None
            await run.sleep(min(end - time.monotonic(), w.rng.uniform(10.0, 15.0) if w is not None else 10.0))
    finally:
        if gm is not None:
            await gm.close()


def _row_from_site(row: dict, site: str, hosted: tuple[str, ...] = ()) -> bool:
    """A conversation in Gmail's list that may be from the site (its sender's domain or its name in the row)."""
    s, brand = site_of(site), brand_of(site)
    return domain_of(row.get("sender")) in (s, *hosted) or (len(brand) >= 3 and brand in (row.get("text") or "").lower() + (row.get("sender") or "").lower())
