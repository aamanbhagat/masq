"""A person on a page: the Move the mouse and Browse like a person steps.

Everything goes through `hands` (human-like raw input) and looks at the page from our own script world
(`dom`), like every other flow action. A Browse step only does what an ordinary visitor reading a page
does. Its rules are fixed, and are the ones warm-up keeps:

  - it never clicks an ad, anything sponsored, or anything inside a frame (it can't see what a frame holds);
  - it never submits a form, signs in or up, buys, posts, votes or downloads;
  - it opens links only on the site it is on, and comes back to the page it started from;
  - it leaves bot checks to the person (the run pauses, as after any page load).

What it may do on a page is decided in the page's own document, by the checks in PRELUDE, and every press is
checked again at the pointer's spot just before the button goes down (`Visit.press`).
"""
from __future__ import annotations

import asyncio
import math
import time
from urllib.parse import urlparse
from typing import Any, Awaitable, Callable

import hands as handslib
from flow import FlowError, Run, Stopped, first_line

# What each kind of page gets by default: how often each thing is done (relative), how much of the text in view is
# really read (`depth`), and how far one scroll goes, in window heights (`stride`).
PRESETS: dict[str, dict[str, Any]] = {
    "any":     {"read": 5.0, "mouse": 1.5, "hover": 1.2, "select": 0.4, "click": 0.3, "rclick": 0.1, "depth": 0.40, "stride": (0.25, 0.70)},
    "article": {"read": 6.0, "mouse": 1.5, "hover": 1.2, "select": 0.7, "click": 0.35, "rclick": 0.12, "depth": 0.60, "stride": (0.20, 0.55)},
    "shop":    {"read": 4.0, "mouse": 1.5, "hover": 2.5, "click": 1.0, "links": 0.8, "rclick": 0.1, "depth": 0.25, "stride": (0.30, 0.80)},
    "tool":    {"inputs": 4.0, "read": 1.2, "mouse": 1.5, "hover": 1.0, "click": 0.2, "depth": 0.35, "stride": (0.15, 0.40)},
    "video":   {"watch": 5.0, "mouse": 1.5, "read": 0.8, "hover": 0.6, "depth": 0.20, "stride": (0.30, 0.70)},
    "feed":    {"read": 6.0, "hover": 1.5, "mouse": 1.0, "links": 0.8, "click": 0.2, "depth": 0.15, "stride": (0.50, 1.00)},
}
# The step's "What it does" choices, and how often each is done when the kind of page has no figure of its own.
CHOICES = {"scroll": "read", "mouse": "mouse", "hover": "hover", "select": "select", "click": "click", "rclick": "rclick",
           "links": "links", "inputs": "inputs", "watch": "watch"}
FALLBACK = {"read": 5.0, "mouse": 1.5, "hover": 1.2, "select": 0.6, "click": 0.5, "rclick": 0.2, "links": 0.6, "inputs": 3.0, "watch": 4.0}
READ_WPM = 230.0


def plan(kind: str, do: list[str] | None) -> dict[str, Any]:
    """The weights a Browse step works to: the kind of page's own, or only what the person ticked."""
    preset = PRESETS.get(kind) or PRESETS["any"]
    acts = [CHOICES[c] for c in do or [] if c in CHOICES]
    if not acts:
        return dict(preset)
    return {**{a: preset.get(a) or FALLBACK[a] for a in acts}, "depth": preset["depth"], "stride": preset["stride"]}


def names(text: Any) -> list[str]:
    """Also press, as the step holds it: one name per line, or names separated by commas."""
    if isinstance(text, list):
        return [str(n).strip() for n in text if str(n).strip()]
    text = str(text or "")
    return [n.strip() for n in (text.splitlines() if "\n" in text else text.split(",")) if n.strip()]


def new_number(rng: Any, field: dict) -> str:
    """A value a person might type into a number field: inside its limits, on its step, and round."""
    def num(v: Any) -> float | None:
        try:
            return float(str(v).replace(",", "").strip())      # "100,000" in a text field
        except (TypeError, ValueError):
            return None

    lo, hi, step, now, hint = (num(field.get(k)) for k in ("min", "max", "step", "value", "placeholder"))
    places = max((len(str(field.get(k)).split(".")[1]) for k in ("step", "value", "placeholder") if "." in str(field.get(k) or "")), default=0)
    if lo is not None and hi is not None and hi > lo:
        v = rng.uniform(lo + (hi - lo) * 0.1, lo + (hi - lo) * 0.9)
    elif now:
        v = now * rng.uniform(0.5, 1.8)
    elif hint:
        v = hint * rng.uniform(0.5, 1.8)
    else:
        v = float(rng.choice((1, 2, 5, 10, 12, 20, 25, 50, 100, 250, 500, 1000)))
    v = float(f"{v:.2g}")                                   # people type round numbers
    if step and step > 0:
        base = lo if lo is not None else 0.0
        v = base + round((v - base) / step) * step
    if lo is not None:
        v = max(lo, v)
    if hi is not None:
        v = min(hi, v)
    text = f"{v:.{min(places, 4)}f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


# ---------------------------------------------------------------------------
# What the page offers (run in our own script world)
# ---------------------------------------------------------------------------

PRELUDE = r"""
const vw = innerWidth, vh = innerHeight;
const AD = 'iframe, ins, [id*="google_ads" i], [id^="ad-" i], [id^="ad_" i], [id*="-ad-" i], [id*="_ad_" i], [id$="-ad" i], [class~="ad" i], [class~="ads" i], '
  + '[class*="adsbygoogle" i], [class*="advert" i], [class*="sponsor" i], [class*="promoted" i], [data-ad], [data-ad-slot], [data-ad-client], [data-ad-unit], '
  + '[aria-label*="advert" i], [aria-label*="sponsor" i], [id*="taboola" i], [class*="taboola" i], [id*="outbrain" i], [class*="outbrain" i]';
const FRAME = 'nav, header, footer, aside, form, [role=navigation], [role=banner], [role=contentinfo], [role=dialog], [aria-modal=true]';
const USED = 'a[href], button, label, input, select, textarea, summary, [role=button], [role=link], [role=tab], [role=menuitem], [onclick], [contenteditable=""], [contenteditable=true]';
const TEXT = 'p, li, blockquote, dd, figcaption, h1, h2, h3, h4, td';
const EXPANDER = 'summary, [role=tab][aria-selected=false], button[aria-expanded=false]';
// Also what a signed-in visitor's links do to their account (flag, hide, favourite, block…), and any link carrying a
// token for such an action (?auth=, &csrf=).
const RISKY = /log[\s_-]?in|sign[\s_-]?(in|up|out)|log[\s_-]?out|register|account|check[\s_-]?out|cart|basket|\bbag\b|\bpay|\bbuy\b|order|subscri|delete|remove|download|\bshare\b|print|wishlist|\bsave\b|\b(un|dis)?like[sd]?\b|follow|vote|report|reply|comment|apply|donate|\bbook\b|\bsend\b|submit|contact|quote|\bflag|\bhide\b|favou?rite|\bfave?\b|bookmark|\bblock\b|\bmute\b|[?&](auth|token|csrf|nonce|sig)=|\bpurchase|booking|mailto:|tel:|\.(pdf|zip|rar|7z|gz|tgz|tar|bz2|xz|iso|img|docx?|xlsx?|pptx?|odt|ods|csv|exe|msi|dmg|pkg|deb|rpm|appimage|apk|ipa|bin|torrent|mp4|mp3|mov|avi|mkv|wav|flac)(\?|$)/i;
const CALC = /calculat|\bcalc\b|comput|convert|estimat|\bsolve\b|recalc|result|^\s*=\s*$/i;
const PRIVATE = /card|cvv|cvc|phone|\btel\b|otp|\bpin\b|code|ssn|secur|qty|quantit|zip|postal|pass|mail/i;
const host = (h) => h.replace(/^www\./, '');
const inAd = (el) => !!el.closest(AD);
const label = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80);
// An inline element over several lines (a link round a picture and its caption) is drawn only in its line boxes, not in
// the gaps of the rectangle round them: its biggest line box is the part to aim at.
const box = (el) => { const parts = el.getClientRects(); const r = parts.length > 1 ? [...parts].reduce((a, c) => c.width * c.height > a.width * a.height ? c : a) : el.getBoundingClientRect();
  const x = Math.max(r.left, 0), y = Math.max(r.top, 0);
  return { x, y, width: Math.min(r.right, vw) - x, height: Math.min(r.bottom, vh) - y }; };
// The part of an element that is in the window, if it is drawn there and nothing lies over its middle.
const shown = (el, min = 8) => { const b = box(el); if (b.width < min || b.height < min) return null;
  const s = getComputedStyle(el); if (s.visibility !== 'visible' || +s.opacity < 0.1 || s.pointerEvents === 'none') return null;
  const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  return hit && (el === hit || el.contains(hit) || hit.contains(el)) ? b : null; };
const plain = (el) => !el.closest(USED + ', ' + FRAME) && !inAd(el);
// A link that stays on this site and leads to nothing a visitor has to answer for.
const safeLink = (a) => { if (inAd(a) || a.closest('form') || a.hasAttribute('download') || (a.target && a.target !== '_self') || /sponsored/i.test(a.rel)) return false;
  let u; try { u = new URL(a.href, location.href); } catch (e) { return false; }
  if (!/^https?:$/.test(u.protocol) || host(u.hostname) !== host(location.hostname)) return false;
  if (u.pathname === location.pathname && u.search === location.search) return false;
  return !RISKY.test(u.pathname + u.search) && !RISKY.test(label(a)); };
// A form no one's details go into: nothing but numbers, sliders, choices and ticks, sent nowhere else.
const safeForm = (f) => { if (!f) return true;
  if (f.querySelector('input[type=password], input[type=email], input[type=tel], input[type=file], textarea, [autocomplete*=cc-], [name*=card i], [name*=mail i], [name*=phone i]')) return false;
  // getAttribute: `f.action` is the form's own field when it has one named "action".
  try { return host(new URL(f.getAttribute('action') || location.href, location.href).hostname) === host(location.hostname); } catch (e) { return false; } };
const okImage = (i) => !inAd(i) && !i.closest('a[href], button, label, form, nav, header, footer, [role=button], [role=link]') && i.getBoundingClientRect().width >= 120 && i.getBoundingClientRect().height >= 90;
const okExpander = (e) => !inAd(e) && !e.closest('form, nav, header, footer') && !RISKY.test(label(e));
const figure = (t) => /^\s*\d[\d.,\s]*$/.test(t || '');
// A field for a figure: a number field or slider, or a plain text field that holds a number (many calculators use those).
const okNumber = (n) => (n.type === 'number' || n.type === 'range' || /numeric|decimal/.test(n.inputMode || '') || (n.type === 'text' && figure(n.value || n.placeholder)))
  && n.localName === 'input' && !n.disabled && !n.readOnly && !inAd(n)
  && !PRIVATE.test((n.name || '') + ' ' + (n.id || '') + ' ' + (n.autocomplete || '')) && safeForm(n.form);
const formOf = (el) => el.form ? [...document.forms].indexOf(el.form) : -1;
const okCalc = (c) => (c.localName === 'button' || c.type === 'button' || c.type === 'submit') && !c.disabled && !inAd(c) && CALC.test(label(c)) && !RISKY.test(label(c)) && safeForm(c.form);
// A pop-up over the page (a newsletter sign-up, an offer, a "before you go") and what closes it. Never a cookie banner
// (warm-up answers those itself), a bot check (left to the person) or an ad.
const MODAL = '[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open]';
const CLOSER = 'button, [role=button], a, [aria-label], [title], [class*=close i], [id*=close i], [class*=dismiss i], [data-dismiss], [data-bs-dismiss]';
const CLOSE = /^(close( this| the)?( dialog| window| pop-?up| modal| banner| message| overlay| form)?|dismiss|no,? thanks?( you)?|not now|maybe later|later|skip|not interested|continue (reading|to (the )?(site|article|website))|[×✕✖╳x]|schließen|nein,? danke|später|fermer|non,? merci|plus tard|cerrar|no,? gracias|ahora no|chiudi|no,? grazie|fechar|não,? obrigad[oa]|agora não|sluiten|nee,? bedankt|zamknij|nie,? dziękuję|закрыть|нет,? спасибо|не сейчас|kapat|hayır,? teşekkürler|閉じる|关闭|關閉|닫기|إغلاق|बंद करें|tutup|đóng|ปิด|lukk|stäng|sulje|luk|zavřít|bezárás|închide|κλείσιμο)$/i;
// "modal__close", "btn-close", "closeButton", "modalClose": not "disclosure".
const CLOSE_NAME = /(^|[^a-z])[cC]lose|[a-z]Close|dismiss|schlie|fermer|cerrar|chiud|fechar|sluit|zamkn|закры|kapat|閉じ|关闭|닫기/;
const NOT_POPUP = /cookie|consent|gdpr|\bcmp\b|onetrust|didomi|cookiebot|usercentrics|truste|qc-cmp|sp_message|captcha|challenge/i;
const POPUP_NAME = /modal|pop-?up|overlay|newsletter|subscri|lightbox|interstitial|sign-?up|paywall|offer|promo|exit-?intent|dialog/i;
const named = (el) => (el.id || '') + ' ' + (el.getAttribute('class') || '');
// A button or link the step names in Also press ("Run browser check"), found by what it says, its label or its title.
const PRESSABLE = 'a[href], button, input[type=button], input[type=submit], summary, [role=button], [role=link], [role=tab], [role=menuitem], [onclick]';
const norm = (t) => (t || '').toLowerCase().replace(/\s+/g, ' ').trim();
// 2 when what it says is the name, 1 when it says the name among a few other words, 0 not at all.
const says = (el, name) => { const n = norm(name); if (!n) return 0; let got = 0;
  for (const t of [el.innerText, el.value, el.getAttribute('aria-label'), el.getAttribute('title')]) { const s = norm(t);
    if (s === n) return 2; if (s && s.includes(n) && s.length <= n.length + 40) got = 1; }
  return got; };
// A link that goes nowhere: a close button made of a link to "#".
const stays = (a) => { const h = a.getAttribute('href'); if (!h || /^(#|javascript:)/i.test(h)) return true;
  try { const u = new URL(a.href, location.href); return u.origin === location.origin && u.pathname === location.pathname && u.search === location.search; } catch (e) { return false; } };
// What covers the middle of the window: the outermost fixed layer (or dialog) under a few spots there, when it is big
// enough to be in the way and is a pop-up, not the page's own fixed frame.
const popups = () => { const found = new Map();
  for (const [fx, fy] of [[0.5, 0.5], [0.5, 0.3], [0.5, 0.7], [0.25, 0.5], [0.75, 0.5]]) {
    const hit = document.elementFromPoint(vw * fx, vh * fy); let root = null, chain = '';
    for (let e = hit; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      chain += ' ' + named(e); if (e.matches(MODAL) || getComputedStyle(e).position === 'fixed') root = e; }
    if (root) found.set(root, (found.get(root) || '') + chain); }
  return [...found].filter(([p, chain]) => { const r = p.getBoundingClientRect(), text = p.innerText || '';
    if (r.width < vw * 0.25 || r.height < vh * 0.2 || p.querySelector('iframe[src*=captcha i], iframe[src*=challenge i], #px-captcha')) return false;
    if (NOT_POPUP.test(chain + ' ' + [...p.querySelectorAll('[id], [class]')].slice(0, 40).map(named).join(' ')) || /cookie/i.test(text.slice(0, 800))) return false;
    return p.matches(MODAL) || !!p.querySelector(MODAL) || POPUP_NAME.test(chain) || text.length < 1500; }).map(([p]) => p); };
// How surely a thing closes a pop-up: 2 by what it says, 1 by its name alone (an empty ×), 0 not at all. Never a
// field or a form's send button (a sign-up's "Subscribe"), an ad, or a link to another page.
const closes = (el) => { if (inAd(el) || (el.closest('form') && (el.type === 'submit' || el.localName === 'input')) || (el.localName === 'a' && !stays(el))) return 0;
  const said = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '').trim().replace(/\s+/g, ' ');
  if (said.length > 40) return 0;
  if (CLOSE.test(said)) return 2;
  // A page's own "dismiss" mark is on every button that closes the dialog, its "Sign me up" as well as its ×.
  if ((el.hasAttribute('data-dismiss') || el.hasAttribute('data-bs-dismiss')) && !RISKY.test(said)) return 2;
  return CLOSE_NAME.test(named(el)) && (el.innerText || '').trim().length <= 2 && !RISKY.test(said) ? 1 : 0; };
"""

# What is in the window now, by kind. Every item carries the part of it that shows: {x, y, width, height}.
SURVEY_JS = "(want) => {" + PRELUDE + r"""
  const out = {};
  const each = (sel, cap, fn) => { const got = []; for (const el of document.querySelectorAll(sel)) { if (got.length >= cap) break;
      const b = shown(el); if (!b) continue; const more = fn(el, b); if (more) got.push({ ...b, ...more }); } return got; };
  if (want.includes('text')) out.text = each(TEXT, 60, (el, b) => { const t = (el.innerText || '').trim(); if (t.length < 40 || !plain(el) || el.querySelector(TEXT)) return null;
    return { words: Math.round(t.split(/\s+/).length * Math.min(1, b.height / (el.getBoundingClientRect().height || 1))) }; });
  if (want.includes('links')) out.links = each('a[href]', 80, (el) => inAd(el) ? null : { safe: safeLink(el), pic: !!el.querySelector('img, picture'),
    href: el.href, label: label(el), blank: !!(el.target && el.target !== '_self'), form: !!el.closest('form'), dl: el.hasAttribute('download'),
    main: !!el.closest('main, article, [role=main], [class*=product i], [class*=card i], [class*=post i], [class*=item i]') && !el.closest('nav, header, footer, aside') });
  if (want.includes('images')) out.images = each('img', 60, (el, b) => inAd(el) || b.width < 60 || b.height < 60 ? null : { press: okImage(el) });
  if (want.includes('expanders')) out.expanders = each(EXPANDER, 20, (el) => okExpander(el) ? {} : null);
  if (want.includes('numbers')) out.numbers = each('input', 30, (el) => okNumber(el) ? { form: formOf(el), range: el.type === 'range', min: el.min, max: el.max, step: el.step, value: el.value, placeholder: el.placeholder } : null);
  if (want.includes('calc')) out.calc = each('button, input[type=button], input[type=submit]', 20, (el) => okCalc(el) ? { form: formOf(el) } : null);
  if (want.includes('video')) out.video = each('video', 6, (el, b) => b.width >= 200 && b.height >= 120 ? {} : null);
  return out; }"""

# A pop-up over the page, and the box of the surest thing in it that closes it (null when nothing does).
POPUP_JS = "() => {" + PRELUDE + r"""
  const over = popups(); if (!over.length) return null;
  let best = null, score = 0;
  for (const p of over) for (const el of p.querySelectorAll(CLOSER)) { const s = closes(el); if (s <= score) continue;
    const b = shown(el, 6); if (b) { best = b; score = s; } }
  return { close: best }; }"""

# The button or link a step named: the one that says it most plainly (the smallest, when several do, so a button rather
# than the box round it), wherever it is on the page. `box`: the part of it in view, null when it is off screen or under
# something. `off`: greyed out for now.
FIND_JS = "(name) => {" + PRELUDE + r"""
  let best = null, score = 0, area = Infinity;
  for (const el of document.querySelectorAll(PRESSABLE)) { if (inAd(el)) continue; const s = says(el, name); if (!s) continue;
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    if (s > score || (s === score && r.width * r.height < area)) { best = el; score = s; area = r.width * r.height; } }
  if (!best) return null;
  const r = best.getBoundingClientRect();
  return { box: shown(best, 6), top: r.top, bottom: r.bottom, off: !!(best.disabled || best.getAttribute('aria-disabled') === 'true') }; }"""

# Is the spot under the pointer still something of this kind that may be pressed?
AT_JS = "([x, y, kind, href]) => {" + PRELUDE + r"""
  const el = document.elementFromPoint(x, y); if (!el || inAd(el)) return false;
  if (kind === 'free') return true;
  if (kind === 'text') return plain(el) && (el.innerText || '').trim().length > 0;
  const near = (sel, ok) => { const e = el.closest(sel); return !!e && ok(e); };
  // The link itself is what is pressed: not a button inside it (a heart on a product card that adds to a wishlist).
  if (kind === 'link') return near('a[href]', safeLink) && el.closest(USED) === el.closest('a[href]');
  // A link chosen by its address (a post on a social site): that very link, and nothing inside it.
  if (kind === 'post') return near('a[href]', (a) => a.href === href && !a.closest('form')) && el.closest(USED) === el.closest('a[href]');
  // A mail in Gmail's inbox list (gmail.py), by its subject: never its tick box, star, the buttons that come up over
  // it (archive, delete…), a link, or a sponsored row.
  if (kind === 'mail') { const row = el.closest('tr.zA'); return !!row && !el.closest('a[href], button, input, [role="button"], [role="checkbox"], [role="link"], [data-tooltip]')
    && ![...row.querySelectorAll('span, div')].some((e) => !e.children.length && /^(ad|sponsored)$/i.test((e.textContent || '').trim())); }
  if (kind === 'image') return near('img', okImage);
  if (kind === 'expander') return near(EXPANDER, okExpander);
  if (kind === 'number') return near('input', okNumber);
  if (kind === 'calc') return near('button, input', okCalc);
  // A button the step named (its name comes in place of an address).
  if (kind === 'named') { for (let e = el.closest(PRESSABLE); e; e = e.parentElement && e.parentElement.closest(PRESSABLE)) if (says(e, href)) return true; return false; }
  if (kind === 'close') { for (let e = el, i = 0; e && i < 5; e = e.parentElement, i++) if (e.matches(CLOSER) && closes(e)) return popups().some((p) => p.contains(e)); return false; }
  return false; }"""

# A run of words in a paragraph in view, to select: where it starts and ends, and its first word's box.
PHRASE_JS = "([r1, r2, r3, r4]) => {" + PRELUDE + r"""
  const blocks = [...document.querySelectorAll(TEXT)].filter((el) => { const b = shown(el); return b && b.height > 14 && plain(el) && (el.innerText || '').trim().length >= 40 && !el.querySelector(TEXT); });
  if (!blocks.length) return null;
  const nodes = []; const walker = document.createTreeWalker(blocks[Math.floor(r1 * blocks.length)], NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/\S+\s+\S+\s+\S+/.test(n.data) && n.parentElement && plain(n.parentElement)) nodes.push(n);
  if (!nodes.length) return null;
  const node = nodes[Math.floor(r2 * nodes.length)]; const words = [...node.data.matchAll(/\S+/g)];
  const i = Math.floor(r3 * words.length), j = Math.min(words.length - 1, i + Math.floor(r4 * r4 * 9));
  const span = (a, b) => { const r = document.createRange(); r.setStart(node, words[a].index); r.setEnd(node, words[b].index + words[b][0].length); return r; };
  const rects = [...span(i, j).getClientRects()].filter((r) => r.width > 1 && r.height > 1); if (!rects.length) return null;
  const a = rects[0], z = rects[rects.length - 1]; if (a.top < 4 || z.bottom > vh - 4 || a.left < 0 || z.right > vw) return null;
  const on = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && plain(e); };
  const first = span(i, i).getBoundingClientRect();
  const got = { x1: a.left + 1, y1: a.top + a.height / 2, x2: z.right - 1, y2: z.top + z.height / 2, word: { x: first.left, y: first.top, width: first.width, height: first.height } };
  return on(got.x1, got.y1) && on(got.x2, got.y2) ? got : null; }"""

# One right-click's menu stays shut: a menu the browser draws itself can't be closed again from here. The page's own
# listeners were added before this one and so run first, and see an ordinary right-click.
NO_MENU_JS = ("() => { const shut = (e) => e.preventDefault(); addEventListener('contextmenu', shut, { once: true });"
              " setTimeout(() => removeEventListener('contextmenu', shut), 1500); }")


# ---------------------------------------------------------------------------
# The visit
# ---------------------------------------------------------------------------

class Visit:
    """One step under way: the hands and eyes on the page, the time left, and what has been done."""

    def __init__(self, run: Run, w: Any, weights: dict[str, Any]):
        self.run, self.w, self.rng = run, w, w.rng
        self.depth, self.stride = weights.get("depth", 0.4), weights.get("stride", (0.25, 0.7))
        self.ends: list[float] = []
        self.heading = 1                      # reading down the page (-1: back up it)
        self.done: dict[str, int] = {}
        self.home = ""
        self.links_at = float("-inf")       # no link opened yet (the monotonic clock can start near 0)
        self.trouble = 0                      # things in a row that failed outright
        self.popups = 0                       # pop-ups tried to close
        # Which links may be opened (social.py: posts only, chosen by address), and what is done on the page one leads
        # to, for how long. The defaults are the Browse step's: any safe link on the site, read for 8 to 25 s.
        self.link_ok: Callable[[dict], bool] | None = None
        self.inner: dict[str, Any] = {"read": 5.0, "mouse": 1.2, "hover": 1.0}
        self.stay: tuple[float, float] = (8.0, 25.0)
        # Also press: the buttons or links the step names, pressed once each, in order, from `press_at` on.
        self.to_press: list[str] = []
        self.press_at = 0.0
        self.press_tries = 0
        self.missed: list[tuple[str, str]] = []   # (name, why it wasn't pressed)

    async def tools(self) -> tuple[Any, handslib.Hands, Any, dict]:
        page, hands, d = await self.w.tools()
        return page, hands, d, await self.w.pointer(hands, d)

    def left(self) -> float:
        return min(self.ends) - time.monotonic()

    def count(self, what: str) -> None:
        self.done[what] = self.done.get(what, 0) + 1

    async def idle(self, lo: float, hi: float) -> None:
        """Does nothing for a moment, as people do between things, but never past the time the step has."""
        # Mostly nearer the short end, now and then longer: a person's pauses lean that way, they are never evenly spread.
        pause = handslib._lognorm(self.rng, math.sqrt(lo * hi) * self.w.persona.think, 0.45, lo * 0.8, hi * 1.5)
        await self.run.sleep(max(0.0, min(self.left(), pause * self.w.pace)))

    async def look(self, *kinds: str) -> dict:
        _page, _hands, d, _view = await self.tools()
        return await d.call(SURVEY_JS, list(kinds)) or {}

    async def press(self, x: float, y: float, width: float, kind: str, *, button: str = "left", count: int = 1, href: str | None = None) -> bool:
        """Moves to a spot and presses there, unless by then it is no longer what was aimed at (the page moved,
        or something slid over it)."""
        _page, hands, d, _view = await self.tools()
        await hands.move_to(x, y, width)
        await hands.rest(hands.p.dwell, 0.38, 48.0, 700.0)
        if not await d.call(AT_JS, [x, y, kind, href]):
            return False
        if button == "right":
            await d.call(NO_MENU_JS)
        for n in range(1, count + 1):
            if n > 1 and not await d.call(AT_JS, [x, y, kind, href]):
                return True                     # the first press changed what is there: no second one on something else
            await hands.press(button, n)
            try:
                await hands.hold(handslib._lognorm(self.rng, hands.p.hold, 0.24, 46.0, 190.0))
            finally:
                await hands.let_go(button, n)
            if n < count:
                await asyncio.sleep(max(45.0, self.rng.gauss(hands.p.dbl_gap, 22.0) - hands.p.hold) / 1000)   # ms: at least 45 between the clicks
        return True

    async def settle(self, since: float, stay: str | None = None) -> None:
        """After a press: a tab it opened is closed, and a page it led to by accident is left again. `stay`: the page
        the press was made on, when that isn't the visit's own page (one of the site's pages a link led to): it is
        gone back to, not the visit's page."""
        page, _hands, _d, _view = await self.tools()
        for at, tab in list(self.w.opened):
            if at >= since and tab is not page and not tab.is_closed():
                try:
                    await tab.close()
                except Exception:
                    pass
        if stay is not None and _bare(stay) != _bare(self.home):
            if _bare(page.url) != _bare(stay):
                try:
                    await page.go_back(wait_until="load", timeout=30_000)
                except Exception:
                    pass
            if _bare(page.url) == _bare(stay):
                return
        if _bare(page.url) != _bare(self.home):
            await self.back()

    async def back(self) -> None:
        page = self.w.page
        try:
            await page.go_back(wait_until="load", timeout=30_000)
        except Exception:
            pass
        if _bare(page.url) != _bare(self.home):
            try:
                await page.goto(self.home, wait_until="load", timeout=60_000)
            except Exception as e:
                raise FlowError("navigation", f"Couldn't get back to {self.home}: {first_line(e)}")
        await self.w.landed(self.run, "none")

    async def press_next(self) -> None:
        """Tries to press the next named button: a page that doesn't have it yet is asked again a few times, a bit
        later each time (it may still be loading), then it is given up and named in the log at the end."""
        name = self.to_press[0]
        try:
            did = await act_press(self, name)
        except (FlowError, Stopped, handslib.NotDrawn):
            raise
        except Exception:                     # the page changed under the question: the next round looks again
            did = False
        if did:
            self.to_press.pop(0)
            self.press_tries = 0
            self.count("press")
            self.run.log(f'Pressed "{name}".')
            self.press_at = time.monotonic() + self.rng.uniform(4.0, 12.0)
            return
        self.press_tries += 1
        if (did is None and self.press_tries >= 5) or self.press_tries >= 12:
            # A button that was there but stayed greyed out, covered or out of reach isn't one "nothing says".
            why = "nothing on the page says that" if did is None else "it stayed greyed out, covered or out of reach"
            self.missed.append((self.to_press.pop(0), why))
            self.press_tries = 0
        if did is None:
            self.press_at = time.monotonic() + 3.0

    async def spend(self, seconds: float, weights: dict[str, Any]) -> None:
        """Does things from `weights`, one after another, until the time is up."""
        self.ends.append(time.monotonic() + seconds)
        resting: dict[str, int] = {}          # a thing that found nothing to do sits out a few rounds
        try:
            while self.left() > 0.4:
                await self.run.gate()
                try:
                    await clear(self)
                except (FlowError, Stopped, handslib.NotDrawn):
                    raise
                except Exception:                 # the page changed under the question: the next round looks again
                    pass
                # A named button is pressed on the visit's own page (not on one a link led to), once the visit has
                # been going a while, or near the end at the latest.
                if self.to_press and len(self.ends) == 1 and (time.monotonic() >= self.press_at or self.left() < 8):
                    await self.press_next()
                    await self.idle(0.3, 1.4)
                    continue
                ready = {a: wt for a, wt in weights.items() if a in ACTS and wt > 0 and not resting.get(a)}
                resting = {a: n - 1 for a, n in resting.items() if n > 1}
                if not ready:
                    await self.idle(1.0, 3.0)
                    continue
                act = self.rng.choices(list(ready), list(ready.values()))[0]
                try:
                    did = await ACTS[act](self)
                    self.trouble = 0
                except (FlowError, Stopped, handslib.NotDrawn):
                    raise
                except Exception as e:            # the page changed under a question put to it, as a rule
                    did, self.trouble = False, self.trouble + 1
                    if self.trouble >= 4:
                        raise FlowError("script", f"Browsing kept failing on this page: {first_line(e)}")
                if did:
                    self.count(act)
                else:
                    resting[act] = 3
                await self.idle(0.3, 1.4)
            await self.run.sleep(max(0.0, self.left()))       # the last moment, too short for anything: the step lasts the time asked
        finally:
            self.ends.pop()


def _bare(url: str) -> str:
    return url.split("#", 1)[0]


def _spot(v: Visit, hands: handslib.Hands, item: dict) -> tuple[float, float, float]:
    x, y = handslib.aim(v.rng, item, hands.pos)
    return x, y, min(item["width"], item["height"])


# ---------------------------------------------------------------------------
# The things a visitor does
# ---------------------------------------------------------------------------

async def wander(run: Run, w: Any, seconds: float) -> None:
    """The pointer moves about the window for a while, tied to nothing: short drifts near where it is, now and then
    a longer move, and short rests between, so it is in motion for most of the time."""
    end = time.monotonic() + seconds
    while True:
        await run.gate()
        _page, hands, d = await w.tools()
        view = await w.pointer(hands, d)
        left = end - time.monotonic()
        if left < 0.5:
            await run.sleep(max(0.0, left))
            return
        x0, y0 = hands.pos or (view["w"] / 2, view["h"] / 2)
        if w.rng.random() < 0.65:
            x, y = x0 + w.rng.gauss(0, view["w"] * 0.12), y0 + w.rng.gauss(0, view["h"] * 0.12)
        else:
            x, y = view["w"] * w.rng.uniform(0.08, 0.92), view["h"] * w.rng.uniform(0.10, 0.90)
        await hands.move_to(min(max(x, 6.0), view["w"] - 6.0), min(max(y, 6.0), view["h"] - 6.0), w.rng.uniform(40.0, 220.0))
        await run.sleep(max(0.0, min(end - time.monotonic(), handslib._lognorm(w.rng, 380.0 * w.pace, 0.5, 120.0, 1500.0) / 1000)))


async def clear(v: Visit) -> bool:
    """A pop-up that has come up over the page (a newsletter sign-up, an offer, a "before you go") is closed as people
    close one: after a look at it, by its close button, or else with Escape. Without this everything under it is
    hidden, and the visit has nothing to do. Cookie banners, bot checks and ads are never touched here; a pop-up is
    tried a few times on a page at most."""
    if v.popups >= 4:
        return False
    _page, hands, d, _view = await v.tools()
    got = await d.call(POPUP_JS)
    if not got:
        return False
    v.popups += 1
    await v.idle(0.8, 2.5)
    if got.get("close"):
        since, was = time.monotonic(), _page.url
        x, y, width = _spot(v, hands, got["close"])
        if await v.press(x, y, width, "close"):
            await asyncio.sleep(0.8)
            await v.settle(since, stay=was)       # on one of the site's inner pages, that page is kept
    if await d.call(POPUP_JS):
        await hands.shortcut("Escape")
        await asyncio.sleep(0.8)
        if await d.call(POPUP_JS):
            return False
    v.count("close")
    return True


async def act_mouse(v: Visit) -> bool:
    await wander(v.run, v.w, min(v.left(), v.rng.uniform(1.0, 3.5)))
    return True


async def act_read(v: Visit) -> bool:
    """Reads what is in view for as long as its text takes, then scrolls on. At the bottom it turns and goes back up."""
    from actions import over_page, scrolled

    _page, hands, d, view = await v.tools()
    await over_page(v.w, hands, view)
    text = (await v.look("text")).get("text") or []
    words = sum(t["words"] for t in text)
    stay = min(14.0, max(0.8, words / (READ_WPM / hands.p.think) * 60 * v.depth * v.rng.uniform(0.7, 1.3)))
    if text and v.rng.random() < 0.3:                # the pointer keeps the place
        x, y, _ = _spot(v, hands, v.rng.choice(text))
        await hands.move_to(x, y, 120)
    await v.run.sleep(max(0.0, min(v.left(), stay * v.w.pace)))
    if v.left() < 0.6:
        return True
    up, down, _full = await scrolled(hands, d)
    if (down if v.heading > 0 else up) < 2:
        if up < 2 and down < 2:
            return bool(text)                        # a page with nowhere to scroll: it was read where it is
        v.heading = -v.heading
        await v.idle(0.8, 2.5)
    elif v.rng.random() < 0.08 and (up if v.heading > 0 else down) > view["h"] * 0.5:
        v.heading = -v.heading                       # back to something passed (at the very top there is nothing to go back to)
    distance = view["h"] * v.rng.uniform(*v.stride) * (0.6 if v.heading < 0 else 1.0)
    room = down if v.heading > 0 else up

    async def arrived() -> bool:
        return v.left() < 0.3 or v.run.stop_requested

    await hands.wheel(v.heading * min(distance, room + 40), arrived)
    if v.heading < 0 and v.rng.random() < 0.5:
        v.heading = 1
    return True


async def act_hover(v: Visit) -> bool:
    _page, hands, d, _view = await v.tools()
    seen = await v.look("links", "images")
    things = (seen.get("links") or []) + (seen.get("images") or [])
    if not things:
        return False
    x, y, width = _spot(v, hands, v.rng.choice(things))
    await hands.move_to(x, y, width)
    await v.idle(0.3, 1.6)
    return True


async def act_select(v: Visit) -> bool:
    """Selects a few words by dragging across them, or one word with a double click."""
    _page, hands, d, _view = await v.tools()
    got = await d.call(PHRASE_JS, [v.rng.random() for _ in range(4)])
    if not got:
        return False
    word = got["word"]
    since, was = time.monotonic(), _page.url
    if v.rng.random() < 0.3:
        if not await v.press(word["x"] + word["width"] / 2, word["y"] + word["height"] / 2, word["height"], "text", count=2):
            return False
    else:
        # Checked again where the button goes down, as every press is: an ad may have slid in under the pointer.
        start = (got["x1"], got["y1"])
        if not await hands.drag(start, (got["x2"], got["y2"]), grip=word["height"], land=word["height"] * 1.5,
                                check=lambda: d.call(AT_JS, [start[0], start[1], "text"])):
            return False
    await v.idle(0.6, 2.5)
    # A word in a link, or a drag that ended on one, may have opened something: as after any press.
    await v.settle(since, stay=was)
    return True


async def act_click(v: Visit) -> bool:
    """A click that changes nothing a visitor answers for: on the text being read, on a picture, or on something
    that opens more of the page (a "read more", a tab)."""
    page, hands, d, _view = await v.tools()
    seen = await v.look("images", "expanders")
    kinds = [("text", 4.5)]
    pictures = [i for i in seen.get("images") or [] if i["press"]]
    if pictures:
        kinds.append(("image", 3.0))
    if seen.get("expanders"):
        kinds.append(("expander", 2.5))
    kind = v.rng.choices([k for k, _ in kinds], [wt for _, wt in kinds])[0]
    since = time.monotonic()
    if kind == "text":
        got = await d.call(PHRASE_JS, [v.rng.random() for _ in range(4)])
        if not got:
            return False
        word = got["word"]
        pressed = await v.press(word["x"] + word["width"] / 2, word["y"] + word["height"] / 2, word["height"], "text")
    else:
        item = v.rng.choice(pictures if kind == "image" else seen["expanders"])
        x, y, width = _spot(v, hands, item)
        pressed = await v.press(x, y, width, kind)
        if pressed and kind == "image":
            await v.idle(1.0, 2.5)
            if not await d.call(AT_JS, [x, y, "image"]):      # it opened over the page: close it the way people do
                await hands.shortcut("Escape")
    if pressed:
        await asyncio.sleep(0.3)
        await v.settle(since)
    return pressed


async def act_rclick(v: Visit) -> bool:
    _page, hands, d, _view = await v.tools()
    seen = await v.look("text", "images")
    things = (seen.get("text") or []) + (seen.get("images") or [])
    if not things:
        return False
    x, y, width = _spot(v, hands, v.rng.choice(things))
    if not await v.press(x, y, width, "free", button="right"):
        return False
    await v.idle(0.8, 2.2)                                    # the menu is looked at, and nothing in it is chosen
    return True


async def act_links(v: Visit) -> bool:
    """Opens a link on this site, looks at the page it leads to, and comes back."""
    page, hands, _d, _view = await v.tools()
    if time.monotonic() - v.links_at < 20 or v.left() < 12 or len(v.ends) > 1:
        return False
    links = [a for a in (await v.look("links")).get("links") or [] if (v.link_ok(a) if v.link_ok else a["safe"])]
    if not links:
        return False
    link = v.rng.choices(links, [3.0 if a["main"] else 1.0 for a in links])[0]
    x, y, width = _spot(v, hands, link)
    since, was = time.monotonic(), page.url
    leaving: list[bool] = []

    def on_request(r: Any) -> None:
        if r.is_navigation_request() and r.frame == page.main_frame:
            leaving.append(True)
    page.on("request", on_request)
    try:
        if not await (v.press(x, y, width, "post", href=link["href"]) if v.link_ok else v.press(x, y, width, "link")):
            return False
        v.links_at = time.monotonic()
        # The address changes when the next page starts to arrive; through a slow proxy that can take a while
        # once the browser has asked for it. A link that asked for nothing within 3 s did nothing.
        end = time.monotonic() + 3.0
        while page.url == was and time.monotonic() < end:
            if leaving:
                end = max(end, since + 45.0)
            await asyncio.sleep(0.2)
    finally:
        page.remove_listener("request", on_request)
    if _bare(page.url) == _bare(v.home):
        await v.settle(since)
        return True
    if (urlparse(page.url).hostname or "").removeprefix("www.") != (urlparse(v.home).hostname or "").removeprefix("www."):
        await v.settle(since)                 # a link on this site that sent the browser elsewhere (a /go/ redirect): left at once
        return True
    await v.w.landed(v.run)
    await v.spend(min(v.left() * 0.5, v.rng.uniform(*v.stay)), v.inner)
    await v.settle(since)
    return True


async def act_inputs(v: Visit) -> bool:
    """Uses a calculator the way its visitors do: new figures in a field or two of one form, a slider moved, then
    that form's own button."""
    page, hands, d, _view = await v.tools()
    since = time.monotonic()
    fields = (await v.look("numbers")).get("numbers") or []
    if not fields:
        return False
    form = v.rng.choice(fields)["form"]                       # a page may hold several calculators: one at a time
    fields = [f for f in fields if f["form"] == form]
    used: list[dict] = []
    for field in v.rng.sample(fields, min(len(fields), v.rng.choice((1, 1, 2, 3)))):
        if v.left() < 2:
            break
        if field["range"]:
            if await _slide(v, hands, d, field):
                used.append(field)
            continue
        x, y, _ = _spot(v, hands, field)
        if not await v.press(x, y, field["height"], "number"):
            continue
        await asyncio.sleep(v.rng.uniform(0.15, 0.4))
        await hands.shortcut(handslib.SELECT_ALL)
        await asyncio.sleep(v.rng.uniform(0.1, 0.3))
        await hands.type(new_number(v.rng, field), exact=True)
        used.append(field)
        await v.idle(0.3, 1.2)
    if not used:
        return False
    buttons = [b for b in (await v.look("calc")).get("calc") or [] if b["form"] == form]
    if buttons and v.left() > 1:
        button = min(buttons, key=lambda b: abs(b["y"] - used[-1]["y"]))
        x, y, width = _spot(v, hands, button)
        was = page.url
        if await v.press(x, y, width, "calc"):
            for _ in range(12):                               # a calculator that answers on a page of its own
                if page.url != was:
                    await v.w.landed(v.run)
                    if _host(page.url) == _host(v.home):
                        v.home = page.url                     # that page, on this site, is where the visit is now
                    break                                     # another site: settle() takes the visit back home
                await asyncio.sleep(0.2)
            await v.idle(1.0, 3.0)                            # the answer is read
    await v.settle(since)
    return True


def _host(url: str) -> str:
    return (urlparse(url).hostname or "").removeprefix("www.")


async def _slide(v: Visit, hands: handslib.Hands, d: Any, field: dict) -> bool:
    try:
        lo, hi, now = float(field["min"] or 0), float(field["max"] or 100), float(field["value"] or 0)
    except ValueError:
        return False
    if hi <= lo or field["width"] < 60:
        return False
    track = field["width"] - 16.0                             # the knob's own width stays inside the track
    y = field["y"] + field["height"] / 2
    at = min(1.0, max(0.0, (now - lo) / (hi - lo)))
    to = v.rng.choice([f for f in (v.rng.uniform(0.08, 0.92) for _ in range(6)) if abs(f - at) > 0.12] or [1.0 - at])
    start = (field["x"] + 8.0 + at * track, y)
    # Asked once the pointer is on the knob, just before the button goes down, as every press is.
    return await hands.drag(start, (field["x"] + 8.0 + to * track, y + v.rng.uniform(-2.0, 2.0)), grip=14.0, land=18.0,
                            check=lambda: d.call(AT_JS, [start[0], start[1], "number"]))


async def act_press(v: Visit, name: str) -> bool | None:
    """Presses the button or link a step named in Also press. True: pressed. False: not yet (it was scrolled to, or
    something is over it, or it is greyed out). None: the page has nothing that says that.
    The person chose it, so the visit's own rules on buttons don't apply to it; an ad is still never pressed."""
    from actions import over_page

    page, hands, d, view = await v.tools()
    got = await d.call(FIND_JS, name)
    if not got:
        return None
    if got["off"]:
        return False
    if not got["box"]:
        # Up or down the page: scrolled to as a person would, and pressed on a later round, once it is in view.
        distance = (got["top"] + got["bottom"]) / 2 - view["h"] * v.rng.uniform(0.35, 0.6)
        if abs(distance) < 8:
            return False                                      # in view, but something lies over it

        async def arrived() -> bool:
            return v.left() < 0.3 or v.run.stop_requested

        await over_page(v.w, hands, view)
        await hands.wheel(distance, arrived)
        await v.idle(0.4, 1.2)
        return False
    x, y, width = _spot(v, hands, got["box"])
    since, was = time.monotonic(), page.url
    if not await v.press(x, y, width, "named", href=name):
        return False
    for _ in range(12):                                       # a button that answers on a page of its own
        if page.url != was:
            await v.w.landed(v.run)
            if _host(page.url) == _host(v.home):
                v.home = page.url                             # that page, on this site, is where the visit is now
            break
        await asyncio.sleep(0.2)
    await v.idle(1.0, 3.0)                                    # what it did is looked at
    await v.settle(since)
    return True


async def act_watch(v: Visit) -> bool:
    """Watches: mostly still, the pointer over the picture now and then. The player itself is never pressed
    (a press during an advertisement is a click on it)."""
    _page, hands, _d, _view = await v.tools()
    videos = (await v.look("video")).get("video") or []
    if videos and v.rng.random() < 0.6:
        x, y, _ = _spot(v, hands, max(videos, key=lambda b: b["width"] * b["height"]))
        await hands.move_to(x, y, 200)
    await v.idle(4.0, 14.0)
    return True


ACTS: dict[str, Callable[[Visit], Awaitable[bool]]] = {
    "read": act_read, "mouse": act_mouse, "hover": act_hover, "select": act_select, "click": act_click, "rclick": act_rclick,
    "links": act_links, "inputs": act_inputs, "watch": act_watch}
NAMES = {"read": "read and scrolled", "mouse": "moved the mouse", "hover": "hovered", "select": "selected text", "click": "clicked",
         "rclick": "right-clicked", "links": "opened a link", "inputs": "used the page's fields", "watch": "watched", "close": "closed a pop-up",
         "press": "pressed a button you named"}


async def browse(run: Run, w: Any, *, kind: str, seconds: float, do: list[str] | None = None,
                 press: list[str] | None = None) -> dict[str, int]:
    """The Browse like a person step. Returns how many times it did each thing. `press`: buttons or links to press
    once each (Also press), whatever `do` allows."""
    weights = plan(kind, do)
    v = Visit(run, w, weights)
    page, _hands, _d, _view = await v.tools()
    v.home = page.url
    v.to_press = [n for n in press or [] if n.strip()]
    v.press_at = time.monotonic() + max(1.5, seconds * v.rng.uniform(0.15, 0.4))
    try:
        await v.spend(seconds, weights)
    finally:
        if not page.is_closed() and _bare(page.url) != _bare(v.home) and not run.stop_requested:
            await v.back()
    did = ", ".join(f"{NAMES[a]} {n}×" for a, n in v.done.items()) or "nothing on this page to do"
    run.log(f"Browsed for {seconds:.0f} s: {did}.")
    for name, why in v.missed:
        run.log(f'Didn\'t press "{name}": {why}.', "warn")
    for name in v.to_press:
        run.log(f'Didn\'t press "{name}": the time ran out first. Give the step more time.', "warn")
    return v.done
