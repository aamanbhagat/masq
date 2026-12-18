"""The Adaptive Recorder: records what the person meant, never a value a site made up for one visit.

It sits beside the Standard recorder (record.py) and shares its capture. What it does differently:
- Addresses. The browser says who started each navigation: CDP `Page.frameRequestedNavigation` comes before one the
  page asked for (a link, a form, a script, a timed refresh), and the tab's history tells Back, Forward and Reload
  apart. Only the person's own become steps: Go to (with the address they asked for, before redirects), Go back,
  Go forward, Reload. A page that moves after a press marks that press; one that moves by itself (a redirect, a
  bot check's hops, a refresh) records nothing. Every address is cleaned of bot-check tokens, tracking ids and
  session ids (`clean_url`).
- Elements. More ways to find one, tried before the position-based path: the row a look-alike button is in, text
  whose counters may be any number, attributes that don't change; a frame by an address pattern.
- A one-time code becomes a pause for the person, a bot-check box isn't recorded, and Accept on a cookie banner
  becomes "Accept the cookie banner".
Replay is the same for both recorders: these are steps and ways every run already understands (dom.resolve).
"""
from __future__ import annotations

import asyncio
import json
import re
import sys
from dataclasses import dataclass, field
from typing import Any, Callable
from urllib.parse import unquote_plus, urlsplit

import record
import warmup

# ---------------------------------------------------------------------------
# Addresses (pure)
# ---------------------------------------------------------------------------

# Query parts a site or the browser adds for one visit, dropped whatever their value: bot-check tokens, ad and
# tracking ids.
_ALWAYS = re.compile(r"(__cf_chl_|cf_chl_|utm_).*|bm-verify|queueittoken|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|yclid|"
                     r"twclid|ttclid|li_fat_id|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|__hs[a-z]+|srsltid|igshid|ref_src", re.I)
# What a search engine adds to its own result address for one search.
_SEARCH = {"google.": {"gs_lcrp", "gs_lp", "sxsrf", "ei", "ved", "oq", "aqs", "sourceid", "sclient", "uact", "iflsig", "sca_esv", "sca_upv", "rlz", "biw", "bih", "dpr"},
           "bing.com": {"form", "sp", "lq", "pq", "sc", "qs", "sk", "cvid", "ghsh", "ghacc", "ghpl"}}
# Session ids and cache breakers, dropped only when the value looks made up (`_made`): `?s=shoes` is a search.
_SESSION = {"sid", "sessionid", "session_id", "sess", "phpsessid", "jsessionid", "aspsessionid", "cfid", "cftoken", "si",
            "_", "cb", "cachebust", "cachebuster", "nocache", "_dc", "rnd", "rand", "ts", "timestamp"}


def _made(value: str) -> bool:
    v = unquote_plus(value)
    if re.fullmatch(r"\d{10,}|[0-9a-fA-F]{16,}", v):     # a timestamp, a hash
        return True
    return len(v) >= 12 and " " not in v and bool(re.search(r"\d", v)) and bool(re.search(r"[A-Za-z]", v))


def clean_url(url: str) -> str:
    """`url` without what a site or the browser added for one visit. Every other part is kept as it was written
    (nothing is re-encoded), so `?v=…`, `?id=42`, `?q=shoes` and a `token=` in a link someone pasted all stay."""
    url = re.sub(r";jsessionid=[^/?#]*", "", url, flags=re.I)
    base, hashmark, fragment = url.partition("#")
    path, mark, query = base.partition("?")
    if not mark:
        return url
    host = (urlsplit(url).hostname or "").lower()
    search = set().union(*(names for h, names in _SEARCH.items() if warmup.on_host(host, [h])))     # climbing.com isn't bing.com
    keep = []
    for pair in query.split("&"):
        name, _eq, value = pair.partition("=")
        n = unquote_plus(name).lower()
        if pair and not (_ALWAYS.fullmatch(n) or n in search or (n in _SESSION and _made(value))):
            keep.append(pair)
    return path + ("?" + "&".join(keep) if keep else "") + hashmark + fragment


def asked_url(typed: str, landed: str) -> str:
    """The address to record for a navigation the person started: the one they asked for (before redirects), on
    https when the site took them from http to https on the same host."""
    url = typed or landed
    t, l = urlsplit(url), urlsplit(landed)
    if t.scheme == "http" and l.scheme == "https" and t.hostname == l.hostname:
        url = "https" + url[4:]
    return url


def classify(known: set, index: int, history: dict | None, cause: str | None, same: bool) -> str:
    """Who moved a tab, from what the browser said about one navigation that just committed.
    `known`: history entries the tab was on while recording, `index`: the one it was on before; `history`: CDP
    `Page.getNavigationHistory` after it; `cause`: the reason the page gave when it asked for it (None: it didn't
    ask); `same`: the address changed without a new document.
    "back"/"forward": history moved to a page it had been on. "same": the page changed its own address. "page" or
    "refresh" (a timed one): the page asked for it. "reload": the person loaded the same page again. "goto": the
    person went there (typed it, a bookmark)."""
    entry = history["entries"][history["currentIndex"]] if history else None
    if entry and entry["id"] in known and history["currentIndex"] != index:
        return "back" if history["currentIndex"] < index else "forward"
    if same:
        return "same"
    if cause:
        return "refresh" if cause in ("metaTagRefresh", "httpHeaderRefresh") else "page"
    return "reload" if entry and entry["id"] in known else "goto"


# ---------------------------------------------------------------------------
# Elements: more ways to find one, added to what record.DESCRIBE_JS gives (runs in our isolated world)
# ---------------------------------------------------------------------------

# What the page script checks against, from the same lists a run uses (warmup.py).
_FACTS = (f"const BOT_TITLE = new RegExp({json.dumps(warmup.CHALLENGE_TITLE.pattern)}, 'i'), BOT_BOXES = {json.dumps(warmup.CHALLENGE_BOXES)};\n"
          f"  const CONSENT = {json.dumps(', '.join(warmup.CONSENT_SELECTORS))}, BANNER = {json.dumps(warmup.BANNER)};\n"
          f"  const ACCEPT = new RegExp({json.dumps(warmup.ACCEPT_WORDS.pattern)}, 'i');\n"
          f"  const NAMED_BANNER = {json.dumps(', '.join(s for s in warmup.BANNER.split(', ') if not s.startswith('[role=')))};\n"
          r"  const ABOUT_COOKIES = /cookie|consent|gdpr|privacy|tracking|datenschutz|confidentialit|privacidad|privacidade|riservatezza|куки|쿠키|クッキー/i;" "\n"
          r"  const CODE_WORDS = /(^|[^a-z])(otp|totp|2fa|mfa)([^a-z]|$)|one[- ]?time|verification code|confirmation code|authenticat\w* code|passcode|sms code|login code/i;")

REFINE_JS = r"""(d, el) => {
  """ + _FACTS + r"""
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  """ + record.MADE_JS + r"""
  const q = (s) => JSON.stringify(s);
  const text = (e) => clean(e.textContent);          // what Playwright's :text-is and :text-matches read
  const unique = (sel, scope) => { try { const all = scope.querySelectorAll(sel); return all.length === 1 && all[0] === el; } catch (x) { return false; } };
  const ok = (v) => v && v.length <= 60 && !made(v) && !v.includes('{{');
  const tag = el.localName, by = d.target.by.slice(), path = by.pop(), out = Object.assign({}, d, { target: Object.assign({}, d.target) });
  // Which element this is in this document, so two reports of it are known to be one even when its ways differ.
  const K = window.__masqKeys || (window.__masqKeys = { map: new WeakMap(), n: 0, doc: Math.random().toString(36).slice(2, 8) });
  if (!K.map.has(el)) K.map.set(el, K.doc + '.' + (++K.n));
  out.key = K.map.get(el);
  out.bot = BOT_TITLE.test(document.title || '') || !!(el.closest && el.closest(BOT_BOXES));
  const words = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), d.target.name].join(' ');
  const boxes = () => { if (el.maxLength !== 1) return false;
    for (let p = el.parentElement, k = 0; p && k < 3; p = p.parentElement, k++) if (p.querySelectorAll('input[maxlength="1"]').length >= 4) return true;
    return false; };
  // A field a code is typed in, never the button that sends one or a box that asks to remember the device.
  out.otp = d.field && tag === 'input' && ((el.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code' || CODE_WORDS.test(words) || boxes());
  // Accept on a cookie banner. A dialog counts as one only when it is about cookies: OK in a site's own
  // "Delete this?" is a press like any other.
  try {
    const box = el.closest('[role=dialog], [role=alertdialog]');
    const about = (e) => ABOUT_COOKIES.test([e.id, e.getAttribute('class') || '', e.getAttribute('aria-label') || '', (e.innerText || '').slice(0, 2000)].join(' '));
    out.consent = el.matches(CONSENT) || (ACCEPT.test(clean(el.innerText)) && (el.matches(NAMED_BANNER) || !!(box && about(box))));
  } catch (x) { out.consent = false; }
  if (window !== window.top) {
    // A frame by a name it was given, else by its address with the made-up parts as wildcards.
    const name = window.name, segs = location.pathname.split('/').map((s) => (made(s) ? '*' : s)).join('/');
    out.target.frame = [name && ok(name) ? { name } : /^https?:$/.test(location.protocol) ? { url: segs.includes('*') ? '*' + location.origin + segs + '*' : location.origin + segs }
      : { url: location.href.split(/[?#]/)[0] }];
  }
  if (el.getRootNode() !== document) { out.target.by = by.concat([path]); return out; }   // inside a shadow tree: the ways it has
  const own = text(el);
  // A look-alike in a list (three "Add to cart"): the row it is in, by a text only that row has.
  const look = (e) => e.localName + '|' + (text(e) || e.getAttribute('aria-label') || e.getAttribute('title') || '');
  const all = document.querySelectorAll(tag);
  const likes = all.length < 3000 ? [...all].filter((e) => e !== el && look(e) === look(el)) : [];
  if (likes.length) {
    for (let a = el.parentElement, k = 0; a && a !== document.body && k < 8; a = a.parentElement, k++) {
      const p = a.parentElement;
      if (!p) break;
      const sibs = [...p.children].filter((s) => s !== a && s.localName === a.localName);
      if (!sibs.some((s) => likes.some((l) => s.contains(l)))) continue;
      const cls = [...a.classList].filter((c) => !made(c) && c.length < 30 && /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2);
      const item = a.localName + cls.map((c) => '.' + CSS.escape(c)).join('');
      if (!cls.length && !['tr', 'li', 'article', 'section', 'dt', 'dd'].includes(a.localName)) break;
      if ((p.closest && p.closest(item)) || a.querySelector(item)) break;    // items inside items: :has() would match the outer one
      const theirs = new Set(sibs.flatMap((s) => [...s.querySelectorAll('*')].map(text)));
      const anchor = [...a.querySelectorAll('*')].filter((e) => !e.children.length).map(text)
        .find((t) => t.length >= 2 && t.length <= 40 && !/\d/.test(t) && !t.includes('{{') && t !== own && !theirs.has(t));
      if (!anchor) break;
      const holders = [...document.querySelectorAll(item)].filter((n) => [...n.querySelectorAll('*')].some((e) => text(e) === anchor));
      if (holders.length !== 1) break;
      let part = '';
      if (own && own.length <= 40 && !/\d/.test(own) && [...a.querySelectorAll(tag)].filter((e) => text(e) === own).length === 1) part = tag + ':text-is(' + q(own) + ')';
      else {
        const steps = [];
        for (let e = el; e && e !== a; e = e.parentElement) {
          const same = [...e.parentElement.children].filter((c) => c.localName === e.localName);
          steps.unshift(e.localName + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(e) + 1) + ')' : ''));
        }
        const rel = steps.join(' > ');
        if (unique(rel, a)) part = rel;
      }
      if (part) by.splice(by.length && by[0].testid ? 1 : 0, 0, { css: item + ':has(:text-is(' + q(anchor) + ')) ' + part });
      break;
    }
  }
  // Text with a counter in it ("Cart (3)"): the same text with any number there, when nothing else reads like it.
  if (/\d/.test(own) && own.length <= 60 && /\p{L}{3,}/u.test(own.replace(/\d/g, ' '))) {
    const pattern = '^' + own.split(/\d+(?:[.,]\d+)*/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')).join('\\d+(?:[.,]\\d+)*') + '$';
    const re = new RegExp(pattern);
    if (all.length < 3000 && [...all].filter((e) => re.test(text(e))).length === 1) {
      const at = by.findIndex((w) => (w.role && /\d/.test(w.name || '')) || (w.text && /\d/.test(w.text)));
      by.splice(at < 0 ? by.length : at + 1, 0, { css: tag + ':text-matches(' + q(pattern) + ')' });
    }
  }
  // Attributes that don't change, before the path by position. Not when the path is already a lasting id.
  if (!/^#[^ >]+$/.test(path.css || '')) {
    const attrs = [];
    for (const n of ['name', 'type', 'autocomplete', 'aria-label', 'title', 'alt', 'for']) { const v = el.getAttribute(n); if (ok(v)) attrs.push('[' + n + '=' + q(v) + ']'); }
    if (['button', 'submit', 'radio', 'checkbox'].includes(el.type) && ok(el.getAttribute('value'))) attrs.push('[value=' + q(el.getAttribute('value')) + ']');
    for (const at of el.attributes) if (at.name.startsWith('data-') && !/^data-(testid|test-id|test|qa|cy)$/.test(at.name) && !made(at.name) && ok(at.value)) attrs.push('[' + at.name + '=' + q(at.value) + ']');
    if (tag === 'a' && el.getAttribute('href')) { try { const u = new URL(el.href); if (u.pathname.length > 1 && u.pathname.split('/').every((s) => !made(s))) attrs.push('[href*=' + q(u.pathname) + ']'); } catch (x) {} }
    if (el.id && made(el.id)) { const m = el.id.match(/^[A-Za-z][A-Za-z_]*[-_:]/); if (m && m[0].length >= 3 && !made(m[0])) attrs.push('[id^=' + q(m[0]) + ']'); }
    const tries = attrs.slice(0, 6).map((a) => tag + a);
    for (let i = 0; i < Math.min(attrs.length, 6); i++) for (let j = i + 1; j < Math.min(attrs.length, 6); j++) tries.push(tag + attrs[i] + attrs[j]);
    const found = tries.find((s) => s !== path.css && unique(s, document));
    if (found) by.push({ css: found });
  }
  out.target.by = by.concat([path]);
  return out;
}"""


# ---------------------------------------------------------------------------
# Reports -> steps (pure)
# ---------------------------------------------------------------------------

CODE_NOTE = "Type the one-time code in the browser, then press Resume. Don't press the button that sends it: the flow does that next."


class Steps(record.Steps):
    """record.Steps, with navigation from what the browser says (`nav` reports carry `how`, see `classify`), clean
    addresses, and elements known by their key in the document rather than by how they are found."""

    def __init__(self, out: Callable[[dict], None]):
        super().__init__(out)
        self.keys: dict[str, str] = {}       # step id -> the element it was done to (its key in that document)
        self.key: str | None = None          # the element of the report being turned into steps
        self.secrets: dict[str, str] = {}    # element key -> its secret variable
        self.start: dict | None = None       # the Go to for the page the recording began on
        self.coding = False                  # reports from a one-time code field go into the pause made for it

    def add(self, kind: str, **p: Any) -> dict:
        if kind in ("goto", "new_tab") and p.get("url"):
            p["url"] = clean_url(p["url"])
        step = super().add(kind, **p)
        if self.key and p.get("target") is not None:
            self.keys[step["id"]] = self.key
        return step

    def same(self, step: dict | None, el: dict) -> bool:
        mine, theirs = (self.keys.get(step["id"]) if step else None), el.get("key")
        return mine == theirs if mine and theirs else super().same(step, el)

    def secret_for(self, el: dict) -> str:
        key = el.get("key")
        if key in self.secrets:
            return self.secrets[key]
        name = super().secret_for(el)
        if key:
            self.secrets[key] = name
        return name

    def secret_of(self, el: dict) -> bool:
        return el.get("key") in self.secrets or super().secret_of(el)

    def turn(self, ev: dict, now: float, tab: int) -> None:
        kind, el = ev.get("t"), ev.get("el") or {}
        if el.get("bot"):
            return                           # on a bot check: a run stops there for the person, and nothing solves it
        if kind == "nav":
            self.moved(ev, now, tab)
            return
        if tab == self.fresh and kind != "tab_open":
            self.fresh = None
        self.key = el.get("key")
        try:
            if el.get("otp") and not (kind == "key" and ev.get("key") == "Enter"):
                self.code(ev, now, tab)
                return
            self.coding = False
            if kind == "click" and el.get("consent"):
                self.action(ev, now, tab, "consent")
            elif kind == "change" and el.get("tag") == "select" and el.get("value") and re.search(r"\d", el.get("option") or ""):
                self.action(ev, now, tab, "select", target=el.get("target"), by="value", option=el["value"])   # "Blue (3 left)"
            else:
                super().turn(ev, now, tab)
        finally:
            self.key = None

    def resumed(self, ev: dict, now: float, tab: int) -> None:
        self.coding, self.start = False, None
        super().resumed(ev, now, tab)

    def action(self, ev: dict, now: float, tab: int, kind: str, **p: Any) -> None:
        self.clock = now
        self.follow_tab(ev, tab)
        self.add(kind, **p)
        self.acted_at = now

    def code(self, ev: dict, now: float, tab: int) -> None:
        """A one-time code field: a code typed now is no use next time, so the person types it then."""
        self.clock = now
        self.follow_tab(ev, tab)
        if not self.coding:
            if self.last and self.last["type"] in ("click", "hold") and self.same(self.last, ev.get("el") or {}):
                self.remove(self.last)
            self.add("pause", message=CODE_NOTE)
            self.coding = True
        self.acted_at = now

    def moved(self, ev: dict, now: float, tab: int) -> None:
        self.clock = now
        how, last = ev.get("how"), self.actor()   # past any scrolling and pointing recorded since the press
        if tab == self.fresh:
            self.fresh = None                # the first address of a tab a press opened: Wait for new tab covers it
            return
        if how in ("same", "page", "refresh"):
            # The page's own doing. After a press of the person's (and nothing recorded since), the press caused it.
            if tab != self.tab or last is None or now - self.acted_at >= (15.0 if how == "page" else 2.5):
                return
            if last["type"] in ("click", "dblclick"):
                if not last["p"].get("expects_nav"):
                    self.update(last, expects_nav=True)
            elif how != "same" and last["type"] in ("press", "type", "select", "check", "hold", "dblhold", "upload", "drag"):
                self.add("wait_load", state="load")
            return
        url = ev.get("url") or ""
        if how == "goto" and not record.recordable(url):
            return
        self.follow_tab({**ev, "front": True}, tab)
        last = self.last
        if record.browser_key(last):
            self.remove(last)                # ⌘R, ⌘[, ⌘L: a run can't press them, and the step below does what they did
            last = self.last
        if how in ("back", "forward"):
            if last and last["type"] in ("click", "dblclick") and now - self.acted_at < 2.5 and not last["p"].get("expects_nav"):
                self.update(last, expects_nav=True)          # a Back link or button in the page
            else:
                self.add(how)
        elif how == "reload":
            self.add("reload")
        else:
            url = clean_url(url)
            if last is not None and last is self.start:
                self.update(last, url=url)   # where the recording began, when the first thing done is to go elsewhere
                self.start = None
            elif not (last and last["type"] == "goto" and last["p"].get("url") == url):
                self.add("goto", url=url)


# ---------------------------------------------------------------------------
# Capture
# ---------------------------------------------------------------------------

def _bare(url: str) -> str:
    return (url or "").split("#")[0]


@dataclass
class Tab:
    """What a tab's CDP session said about its navigations (Chromium), or what Masq saw of them (Firefox)."""
    main: str = ""                 # the main frame's id
    asked: str | None = None       # why the page asked to go somewhere, until that navigation starts
    cause: str | None = None       # the same, for the navigation that has started
    started: bool = False          # a navigation started since the last one committed
    starts: bool = False           # this browser reports navigations starting
    known: set = field(default_factory=set)    # history entries the tab was on while recording
    index: int = -1                # the entry it is on
    # Firefox, which has no CDP: the tab's history as seen while recording, the page's own requests to move (from
    # the Navigation API, which the browser doesn't fire for an address typed or Reload), and the document in it.
    entries: list = field(default_factory=list)    # the addresses of the history entries seen, in order
    at: int = -1                   # the one it is on
    asks: list = field(default_factory=list)       # (when, report) the page asked to go somewhere, not yet matched
    origin: float | None = None    # the document's performance.timeOrigin: the same after a move = the same document
    request: Any = None            # the latest navigation request (the first of its redirects)

    def first_for(self, url: str) -> str:
        """The address the navigation that landed on `url` asked for, before any redirect: the latest navigation
        request's, if its redirects end there. A move with no request of its own (Back to a page the browser kept)
        gets none, not the address of the request before it."""
        r = self.request
        try:
            end, n = r, 0
            while end is not None and end.redirected_to is not None and n < 50:
                end, n = end.redirected_to, n + 1
            return r.url if end is not None and _bare(end.url) == _bare(url) else ""
        except Exception:
            return ""

    def ask_for(self, url: str, first: str, now: float) -> dict | None:
        """The page's request that led to `url` (directly, or through redirects from `first`), taken from the
        waiting ones."""
        self.asks = [(t, a) for t, a in self.asks if now - t < 20.0]
        for i in range(len(self.asks) - 1, -1, -1):
            a = self.asks[i][1]
            if _bare(a.get("url") or "") in (_bare(url), _bare(first)):
                del self.asks[i]
                return a
        return None

    def moved(self, url: str, origin: float | None, kind: str, ask: dict | None) -> str:
        """Firefox: who moved the tab to `url`, as `classify` says it for Chromium, and the history as it is now.
        `origin`: the document's timeOrigin after the move; `kind`: its navigation type ("navigate", "reload",
        "back_forward"); `ask`: what the page asked for, if it did (`Tab.ask_for`)."""
        same = bool(ask.get("same")) if ask else (origin is not None and origin == self.origin)
        if origin is not None:
            self.origin = origin
        how_asked = (ask or {}).get("how")
        if how_asked == "traverse" or (not ask and not same and kind == "back_forward"):
            if self.at > 0 and self.entries[self.at - 1] == url:
                self.at -= 1
                return "back"
            if 0 <= self.at < len(self.entries) - 1 and self.entries[self.at + 1] == url:
                self.at += 1
                return "forward"
            self.entries, self.at = [url], 0     # to a page from before the recording: as good as going there
            return "same" if same else "goto"
        if how_asked == "replace" or (same and not how_asked) or how_asked == "reload" or (not ask and kind == "reload"):
            if 0 <= self.at < len(self.entries):
                self.entries[self.at] = url
            else:
                self.entries, self.at = [url], 0
        else:
            self.entries = self.entries[:self.at + 1] + [url]
            self.at = len(self.entries) - 1
        if same:
            return "same"
        if ask:
            return "page"
        return "reload" if kind == "reload" else "goto"


FF_LOOK_S = 3.0             # the longest a Firefox move's document is waited for (`Recorder.ff_look`)
FF_DOC_JS = "[performance.timeOrigin, (performance.getEntriesByType('navigation')[0] || {}).type || '', location.href]"


class Recorder(record.Recorder):
    """record.Recorder with its own world and binding (a page a Standard recording was attached to can't report
    twice), and one queue that every report and navigation goes through in the order it happened: the browser is
    asked about each navigation, and nothing done after it may be turned into steps first."""

    steps_class = Steps
    world, binding, finish = "masq-adapt", "masqAdapt", REFINE_JS

    def __init__(self, ctx: Any, emit: Callable[[dict], None]):
        super().__init__(ctx, emit)
        self.tabs: dict[Any, Tab] = {}
        self.queue: asyncio.Queue = asyncio.Queue()
        self.worker: asyncio.Future | None = None

    async def start(self) -> dict:
        if self.on:
            return {"recording": True}
        if self.worker is None:
            self.worker = asyncio.ensure_future(self.drain())
        out = await super().start()
        last = self.steps.last
        self.steps.start = last if last and last["type"] == "goto" else None
        return out

    async def stop(self) -> dict:
        self.on = False
        try:
            await asyncio.wait_for(self.queue.join(), 2)     # what already happened still becomes steps
        except asyncio.TimeoutError:
            pass
        out = await super().stop()
        if self.worker:
            self.worker.cancel()
            self.worker = None
        return out

    def report(self, ev: dict, tab: int) -> None:
        self.queue.put_nowait((self.now(), tab, ev))

    async def drain(self) -> None:
        while True:
            at, tab, ev = await self.queue.get()
            try:
                if ev.get("t") == "commit":
                    ev = await self.classified(ev)
                if ev.get("t") in ("tab_open", "tab_close"):
                    tab = self.steps.tab         # opening or closing a tab isn't a switch to the one it came from
                self.steps.feed(ev, at, tab)
            except Exception as e:               # one odd report never ends the recording
                from runner import redact

                print(redact(f"adaptive recorder: {e!r}"), file=sys.stderr)
            finally:
                self.queue.task_done()

    def follow(self, page: Any, cdp: Any) -> None:
        if cdp is None:
            self.ff_follow(page)
            return
        tab = self.tabs[page] = Tab()

        def requested(ev: dict) -> None:
            url = ev.get("url") or ""
            if ev.get("frameId") == tab.main and not ("#" in url and url.split("#")[0] == page.url.split("#")[0]):
                tab.asked = ev.get("reason") or "page"

        def started(ev: dict) -> None:
            if ev.get("frameId") == tab.main and ev.get("navigationType") not in ("historySameDocument", "sameDocument"):
                tab.cause, tab.asked, tab.started, tab.starts = tab.asked, None, True, True

        def navigated(ev: dict) -> None:
            frame = ev.get("frame") or {}
            if not frame.get("parentId"):
                tab.main = frame.get("id") or tab.main
                cause = tab.cause if tab.started else tab.asked
                tab.asked, tab.cause, tab.started = None, None, False
                self.committed(page, cdp, frame.get("url", "") + frame.get("urlFragment", ""), cause, False)

        def within(ev: dict) -> None:
            if ev.get("frameId") == tab.main:
                if tab.starts:
                    tab.asked = None             # a request that started no new document was for this one
                self.committed(page, cdp, ev.get("url") or "", None, True)

        cdp.on("Page.frameRequestedNavigation", requested)
        cdp.on("Page.frameStartedNavigating", started)
        cdp.on("Page.frameNavigated", navigated)
        cdp.on("Page.navigatedWithinDocument", within)
        asyncio.ensure_future(self.learn(cdp, tab))

    async def learn(self, cdp: Any, tab: Tab) -> None:
        """The tab's main frame, and the history entry it is on when the recording first sees it."""
        try:
            tree = await cdp.send("Page.getFrameTree")
            tab.main = tab.main or tree["frameTree"]["frame"]["id"]
            h = await cdp.send("Page.getNavigationHistory")
            if tab.index < 0:
                tab.index = h["currentIndex"]
                tab.known.add(h["entries"][h["currentIndex"]]["id"])
        except Exception:
            pass

    def committed(self, page: Any, cdp: Any, url: str, cause: str | None, same: bool) -> None:
        if not self.on:
            return
        history = asyncio.ensure_future(cdp.send("Page.getNavigationHistory"))     # asked now: the tab may move on
        self.report({"t": "commit", "page": page, "url": url, "cause": cause, "same": same, "history": history}, self.index(page))

    # ---- Firefox: no CDP, so what the page asked for comes from the capture script, the rest from the document ----

    def ff_follow(self, page: Any) -> None:
        tab = self.tabs[page] = Tab(entries=[page.url], at=0)

        def requested(r: Any) -> None:
            try:
                if r.is_navigation_request() and r.frame == page.main_frame and r.redirected_from is None:
                    tab.request = r
            except Exception:
                pass
        self.listen(page, "request", requested)
        self.listen(page, "framenavigated", lambda f: f == page.main_frame and self.ff_committed(page, f.url))
        asyncio.ensure_future(self.ff_origin(page, tab))

    async def ff_origin(self, page: Any, tab: Tab) -> None:
        try:
            got = await asyncio.wait_for(page.evaluate(FF_DOC_JS), 3)
            if tab.origin is None:
                tab.origin = got[0]
        except Exception:
            pass

    def asked(self, page: Any, report: dict) -> None:
        tab = self.tabs.get(page)
        if tab is not None:
            tab.asks = (tab.asks + [(self.now(), report)])[-20:]

    def ff_committed(self, page: Any, url: str) -> None:
        if not self.on:
            return
        tab = self.tabs[page]
        look = asyncio.ensure_future(self.ff_look(page, url))     # started now: the tab may move on
        self.report({"t": "commit", "page": page, "url": url, "ff": look, "first": tab.first_for(url)}, self.index(page))

    async def ff_look(self, page: Any, url: str) -> tuple[float | None, str]:
        """The document a move left in the tab: its timeOrigin and navigation type, read at once in Playwright's
        sandbox (Firefox keeps it apart from the page). None if the tab has moved on already. Then a moment, for the
        page's own request to move (sent as the old document went) to arrive."""
        began, got = self.now(), None
        # A few seconds at most in all: every report after this one waits for it (a page that doesn't answer, busy
        # in a script of its own, would hold the recording up for good).
        while self.now() - began < FF_LOOK_S:
            try:
                got = await asyncio.wait_for(page.evaluate(FF_DOC_JS), max(0.1, began + FF_LOOK_S - self.now()))
                break
            except Exception:
                if page.is_closed():
                    break
                await asyncio.sleep(0.05)
        await asyncio.sleep(max(0.0, began + 0.15 - self.now()))
        if not got or _bare(got[2]) != _bare(url):
            return None, ""
        return got[0], got[1] or ""

    async def classified(self, ev: dict) -> dict:
        tab = self.tabs[ev["page"]]
        if "ff" in ev:
            origin, kind = await ev["ff"]
            url, first = ev["url"], ev.get("first") or ""
            how = tab.moved(url, origin, kind, tab.ask_for(url, first, self.now()))
            if how == "goto":
                url = asked_url(first, url)          # before redirects (the address typed)
            return {"t": "nav", "how": how, "url": url}
        try:
            h = await ev["history"]
        except Exception:
            h = None
        how, url = classify(tab.known, tab.index, h, ev["cause"], ev["same"]), ev["url"]
        if h:
            entry = h["entries"][h["currentIndex"]]
            tab.known.add(entry["id"])
            tab.index = h["currentIndex"]
            if how == "goto":
                url = asked_url(entry.get("userTypedURL") or "", entry.get("url") or url)
        return {"t": "nav", "how": how, "url": url}
