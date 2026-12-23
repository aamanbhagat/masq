"""What a sign-up screen shows, read for the sign-up engine: its fields (each with what it is for), its buttons and
links, pop-ups over the page, error messages, headings and text, in the page and in the frames a hosted sign-up sits
in (Auth0, Clerk, Okta and the like often put the form in a frame).

Everything is read from Masq's own isolated script world, as the recorder, the scraper and the AI flow maker read:
the page's own scripts can't see it, and nothing is pressed or typed here. Each element comes with a `target` (the
recorder's ways of finding it again, with its frame), so the flow's own humanized steps press and type it."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any

import record
import signup_words as words

WORLD = "masq-signup"

READ_JS = r"""(opts) => {
  const describe = """ + record.DESCRIBE_JS + r""";
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const W = innerWidth, H = innerHeight;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    if (r.right < -50 || r.bottom < -50 - scrollY || r.left > W + 50) return null;   // parked off the page: a trap for bots
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return null;
    if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(50%)') return null;
    for (let p = el.parentElement, k = 0; p && k < 8; p = p.parentElement, k++) {
      const ps = getComputedStyle(p);
      if (Number(ps.opacity) < 0.05 || ps.visibility === 'hidden') return null;
      if (p.getAttribute('aria-hidden') === 'true' && !p.querySelector('[aria-modal=true]')) return null;
    }
    return r;
  };
  const all = [];
  const walk = (root, depth) => {
    for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot && depth < 6) walk(el.shadowRoot, depth + 1); }
  };
  walk(document, 0);
  const isField = (el) => {
    const t = el.localName, type = (el.getAttribute('type') || 'text').toLowerCase();
    if (t === 'textarea' || t === 'select') return true;
    if (t === 'input') return !['hidden', 'submit', 'button', 'reset', 'image', 'file', 'range', 'color'].includes(type);
    const role = el.getAttribute('role');
    return el.isContentEditable && el.getAttribute('contenteditable') !== null || role === 'textbox' || role === 'combobox' && !el.querySelector('input')
      || role === 'checkbox' || role === 'radio' || role === 'switch';
  };
  const isButton = (el) => {
    const t = el.localName, type = (el.getAttribute('type') || '').toLowerCase(), role = el.getAttribute('role');
    return t === 'button' || (t === 'input' && ['submit', 'button', 'image'].includes(type)) || (t === 'a' && el.hasAttribute('href'))
      || role === 'button' || role === 'link' || role === 'tab' || role === 'menuitem' || role === 'option' || t === 'summary';
  };
  const labelOf = (el) => {
    const parts = [];
    if (el.labels) for (const l of el.labels) parts.push(clean(l.innerText || l.textContent));
    parts.push(clean(el.getAttribute('aria-label')));
    const by = el.getAttribute('aria-labelledby');
    if (by) parts.push(clean(by.split(/\s+/).map((id) => { const l = document.getElementById(id); return l ? (l.innerText || l.textContent) : ''; }).join(' ')));
    if (!parts.join('').trim()) {          // a label drawn next to the field, not tied to it
      const box = el.closest('label, .field, .form-group, .input-group, [class*=field], [class*=Field], [class*=input], div');
      if (box) { const l = box.querySelector('label, legend, [class*=label], [class*=Label]'); if (l && !l.contains(el)) parts.push(clean(l.innerText)); }
    }
    return clean(parts.filter(Boolean).join(' · ')).slice(0, 160);
  };
  const before = (el) => {     // text just before a field (a label in another box, a question)
    let out = '';
    for (let p = el, k = 0; p && k < 3 && out.length < 40; p = p.parentElement, k++) {
      let s = p.previousElementSibling;
      for (let j = 0; s && j < 3 && out.length < 40; s = s.previousElementSibling, j++) {
        if (s.matches && s.matches('input, select, textarea, button')) break;
        const t = clean(s.innerText);
        if (t) out = t + ' ' + out;
      }
    }
    return clean(out).slice(-120);
  };
  const errorOf = (el) => {
    const out = [];
    const by = el.getAttribute('aria-describedby') || el.getAttribute('aria-errormessage');
    if (by) for (const id of by.split(/\s+/)) { const e = id && document.getElementById(id); if (e && shown(e)) out.push(clean(e.innerText)); }
    const box = el.closest('.field, .form-group, [class*=field], [class*=Field], [class*=input-wrap], [class*=formItem], div');
    if (box) for (const e of box.querySelectorAll('[role=alert], [class*=error], [class*=Error], [class*=invalid], [class*=danger], [class*=helper-text], small')) {
      if (e !== el && !e.contains(el) && shown(e)) { const t = clean(e.innerText); if (t && t.length < 200) out.push(t); }
    }
    return [...new Set(out)].join(' ').slice(0, 240);
  };
  const areaOf = (el) => {
    const d = el.closest('[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open]');
    if (d) return 'dialog';
    const a = el.closest('header, nav, footer, aside, [role=banner], [role=navigation], [role=contentinfo]');
    if (!a) return 'main';
    const n = a.localName, r = a.getAttribute('role');
    return n === 'footer' || r === 'contentinfo' ? 'footer' : n === 'aside' ? 'aside' : 'header';
  };
  const filled = (cs) => { const m = (cs.backgroundColor || '').match(/rgba?\(([^)]+)\)/); if (!m) return false;
    const [r, g, b, a] = m[1].split(',').map(Number); if (a === 0) return false; return !(r > 235 && g > 235 && b > 235) && !(a !== undefined && a < 0.3); };
  const forms = [...document.forms];
  const fields = [], buttons = [], headings = [];
  let n = 0;
  for (const el of all) {
    if (fields.length + buttons.length > (opts.max || 260)) break;
    if (/^h[1-3]$/.test(el.localName) || el.getAttribute('role') === 'heading') {
      const r = shown(el); if (r) { const t = clean(el.innerText); if (t) headings.push(t.slice(0, 140)); }
      continue;
    }
    const f = isField(el), b = !f && isButton(el);
    if (!f && !b) continue;
    if (b && el.parentElement && el.parentElement.closest('button, a[href], [role=button]') && el.localName !== 'a') continue;
    const r = shown(el);
    if (!r) continue;
    let d;
    try { d = describe(el); } catch (e) { continue; }
    const cs = getComputedStyle(el);
    const base = { i: n++, target: d.target, tag: el.localName, box: [Math.round(r.left), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)],
      inview: r.bottom > 0 && r.top < H, area: areaOf(el), form: el.form ? forms.indexOf(el.form) : (el.closest('form') ? forms.indexOf(el.closest('form')) : -1),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true' };
    if (f) {
      const type = (el.getAttribute('type') || (el.localName === 'input' ? 'text' : el.localName)).toLowerCase();
      const role = el.getAttribute('role') || '';
      const item = Object.assign(base, {
        type: role === 'checkbox' || role === 'switch' ? 'checkbox' : role === 'radio' ? 'radio' : role === 'combobox' ? 'combobox' : type,
        ac: clean(el.getAttribute('autocomplete')).toLowerCase(), name: el.getAttribute('name') || '', id: el.id || '',
        label: labelOf(el), ph: clean(el.getAttribute('placeholder')), title: clean(el.getAttribute('title')), near: before(el),
        required: el.required === true || el.getAttribute('aria-required') === 'true', mode: el.getAttribute('inputmode') || '',
        max: el.maxLength > 0 ? el.maxLength : 0, min: el.minLength > 0 ? el.minLength : 0, pattern: el.getAttribute('pattern') || '',
        secret: !!d.secret, invalid: el.getAttribute('aria-invalid') === 'true' || (el.matches && el.matches(':invalid') && el.value !== ''),
        error: errorOf(el),
      });
      if (item.type === 'checkbox' || item.type === 'radio') {
        item.checked = el.localName === 'input' ? el.checked : el.getAttribute('aria-checked') === 'true';
        const box = el.closest('label') || el.parentElement;
        item.text = clean((box && box.innerText) || item.label).slice(0, 300);
        item.value = el.value || '';
        item.group = el.getAttribute('name') || '';
      } else if (el.localName === 'select') {
        item.options = [...el.options].slice(0, 300).map((o) => [o.value, clean(o.textContent).slice(0, 60)]);
        item.value = el.value;
      } else {
        item.value = d.secret ? (el.value ? '•' : '') : String(el.value || el.innerText || '').slice(0, 120);
      }
      fields.push(item);
    } else {
      const type = (el.getAttribute('type') || '').toLowerCase();
      const text = clean(d.target.name && d.target.name.startsWith('"') ? d.target.name.replace(/^"|" \w+$/g, '') : (el.innerText || el.value || ''))
        || clean(el.getAttribute('aria-label')) || clean(el.getAttribute('title')) || clean(el.value)
        || clean((el.querySelector('img[alt]') || {}).alt || '') || clean((el.querySelector('svg title') || {}).textContent || '');
      buttons.push(Object.assign(base, {
        text: text.slice(0, 120), aria: clean(el.getAttribute('aria-label')).slice(0, 80), title: clean(el.getAttribute('title')).slice(0, 80),
        kind: el.localName === 'a' || el.getAttribute('role') === 'link' ? 'link' : 'button',
        submit: type === 'submit' || (el.localName === 'button' && !type && !!el.form),
        href: el.localName === 'a' ? (el.getAttribute('href') || '').slice(0, 300) : '',
        primary: filled(cs) || /primary|cta|submit|btn-main|button--main/i.test(el.className && el.className.baseVal === undefined ? el.className : ''),
        cls: (typeof el.className === 'string' ? el.className : '').slice(0, 120),
        icon: !clean(el.innerText) && !!el.querySelector('svg, img, i'),
      }));
    }
  }
  // Pop-ups over the page: dialogs, and boxes fixed over a good part of the window (a tour step, a welcome window,
  // a newsletter offer). Each says which of the buttons above are in it.
  const TOUR = /tour|onboard|walkthrough|shepherd|introjs|joyride|popover|tooltip|coachmark|driver-|reactour|appcues|pendo|userpilot|chameleon|whatfix|intercom-tour|modal|dialog|overlay|popup|lightbox/i;
  const overlays = [];
  for (const el of all) {
    if (overlays.length > 8) break;
    const role = el.getAttribute('role');
    const isDialog = role === 'dialog' || role === 'alertdialog' || el.getAttribute('aria-modal') === 'true' || (el.localName === 'dialog' && el.open);
    let cs = null;
    if (!isDialog) {
      if (el.localName === 'header' || el.localName === 'nav' || role === 'banner' || role === 'navigation' || el.closest('header, nav, [role=banner], [role=navigation]')) continue;
      cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && !(cs.position === 'absolute' && TOUR.test(typeof el.className === 'string' ? el.className : ''))) continue;
    }
    const r = shown(el);
    if (!r) continue;
    const area = r.width * r.height, big = area > W * H * 0.04;
    if (!isDialog && (!big || (cs && Number(cs.zIndex || 0) < 1 && !TOUR.test(typeof el.className === 'string' ? el.className : '')))) continue;
    if (overlays.some((o) => o.el.contains(el))) continue;
    overlays.push({ el, box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], dialog: isDialog,
      cover: area > W * H * 0.6, text: clean(el.innerText).slice(0, 600), cls: (typeof el.className === 'string' ? el.className : '').slice(0, 120) });
  }
  // Which buttons and fields sit in each pop-up (by their place on the page).
  const pops = overlays.map((o, k) => {
    const [x, y, w, h] = o.box;
    const inBox = (b) => b.box[0] >= x - 2 && b.box[0] + b.box[2] <= x + w + 2 && b.box[1] - scrollY >= y - 2 && b.box[1] - scrollY + b.box[3] <= y + h + 2;
    return { k, box: o.box, dialog: o.dialog, cover: o.cover, text: o.text, cls: o.cls,
      buttons: buttons.filter(inBox).map((b) => b.i), fields: fields.filter(inBox).map((f) => f.i) };
  });
  const errors = [];
  for (const el of all) {
    if (errors.length > 8) break;
    const role = el.getAttribute('role'), live = el.getAttribute('aria-live');
    if (!(role === 'alert' || (live && live !== 'off') || /(^|[\s_-])(error|alert-danger|errors|invalid-feedback|form-error|notification--error|toast-error)([\s_-]|$)/i.test(typeof el.className === 'string' ? el.className : ''))) continue;
    if (!shown(el)) continue;
    const t = clean(el.innerText);
    if (t && t.length < 300 && !errors.includes(t)) errors.push(t);
  }
  // Boxes of one character each, in a row: a code entered one figure per box.
  const singles = fields.filter((f) => f.max === 1 && f.type !== 'checkbox' && f.type !== 'radio');
  const frames = [...document.querySelectorAll('iframe')].map((f) => { const r = shown(f); return r ? { src: f.src || '', name: f.name || '', box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] } : null; }).filter(Boolean);
  const text = clean((document.body && document.body.innerText) || '').slice(0, opts.text || 5000);
  return { url: location.href, title: document.title, lang: (document.documentElement.lang || navigator.language || '').toLowerCase(),
    top: window === window.top, headings: headings.slice(0, 12), fields, buttons, pops, errors, singles: singles.length, frames, text,
    view: [W, H], scroll: [Math.round(scrollY), Math.round(document.documentElement.scrollHeight)] };
}"""

# Frames that are never a sign-up form (captchas, ads, chat widgets, payment, analytics).
SKIP_FRAMES = re.compile(r"recaptcha|hcaptcha|challenges\.cloudflare|turnstile|doubleclick|googlesyndication|adservice|"
                         r"facebook\.com/plugins|youtube|vimeo|intercom|drift|zendesk|crisp|tawk|hotjar|stripe\.com|"
                         r"paypal|braintree|adyen|googletagmanager|about:blank$", re.I)


@dataclass
class Screen:
    """One look at the tab: every frame's elements, numbered across frames."""
    url: str = ""
    title: str = ""
    lang: str = ""
    text: str = ""
    headings: list[str] = field(default_factory=list)
    fields: list[dict] = field(default_factory=list)
    buttons: list[dict] = field(default_factory=list)
    pops: list[dict] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    singles: int = 0
    frames: list[dict] = field(default_factory=list)
    captcha: bool = False
    view: list[int] = field(default_factory=lambda: [0, 0])
    note: str = ""

    def by_id(self, i: int) -> dict | None:
        for e in self.fields + self.buttons:
            if e["id"] == i:
                return e
        return None

    @property
    def all_text(self) -> str:
        """Headings, the page's text and errors, as one lower-case string for word checks."""
        return words.norm(" ".join(self.headings + [self.title, self.text] + self.errors))

    def signature(self) -> str:
        """What tells this screen from another on the same site: the address without its query, the headings, and
        which kinds of field and which buttons it has. Two looks at one screen give the same signature even as
        fields are filled in."""
        path = re.sub(r"[?#].*$", "", self.url)
        path = re.sub(r"/[0-9a-f-]{12,}|/\d{3,}", "/*", path)
        kinds = sorted({f.get("role", "") + ":" + f.get("type", "") for f in self.fields})
        labels = sorted({words.norm(b["text"])[:30] for b in self.buttons if b.get("area") in ("main", "dialog")})[:30]
        raw = json.dumps([path, self.headings[:4], kinds, labels], ensure_ascii=False)
        return hashlib.sha1(raw.encode()).hexdigest()[:16]

    def progress_key(self) -> str:
        """Changes whenever the screen moves on, or shows a new message: the signature, plus errors and text size."""
        pops = [(p.get("text") or "")[:300] for p in self.pops]       # a tour's "Step 2 of 3"
        return self.signature() + "|" + hashlib.sha1(json.dumps([self.errors, self.headings, len(self.text) // 80, pops]).encode()).hexdigest()[:8]

    def for_ai(self, budget: int = 9000) -> str:
        """The screen as plain text for the AI: numbered elements it may name, the headings, errors and page text.
        Field values are never shown for secret fields; only whether they are filled."""
        lines = [f"Address: {self.url}", f"Title: {self.title}"]
        if self.headings:
            lines.append("Headings: " + " | ".join(self.headings[:8]))
        if self.errors:
            lines.append("Messages on the page: " + " | ".join(self.errors[:6]))
        if self.pops:
            for p in self.pops:
                lines.append(f"Pop-up over the page ({'covers most of it' if p['cover'] else 'part of it'}): {p['text'][:300]!r}, "
                             f"holds elements {p['buttons'] + p['fields']}")
        lines.append("Fields:")
        for f in self.fields:
            bits = [f"#{f['id']}", f.get("role") or "?", f"type={f['type']}"]
            for k in ("label", "ph", "near", "name"):
                if f.get(k):
                    bits.append(f"{k}={f[k][:60]!r}")
            if f.get("required"):
                bits.append("required")
            if f.get("type") in ("checkbox", "radio"):
                bits.append("checked" if f.get("checked") else "not checked")
                if f.get("text"):
                    bits.append(f"text={f['text'][:120]!r}")
            elif f.get("options"):
                opts = [o[1] for o in f["options"][:12]]
                bits.append(f"options={opts}{'…' if len(f['options']) > 12 else ''}")
            elif f.get("secret"):
                bits.append("filled" if f.get("value") else "empty")
            else:
                bits.append(f"value={f.get('value', '')[:40]!r}")
            if f.get("error"):
                bits.append(f"error={f['error'][:100]!r}")
            if f.get("disabled"):
                bits.append("disabled")
            if f.get("frame"):
                bits.append("in a frame")
            lines.append("  " + " ".join(bits))
        lines.append("Buttons and links:")
        for b in self.buttons:
            bits = [f"#{b['id']}", b["kind"], repr(b["text"][:60] or b.get("aria") or b.get("title") or ("(icon)" if b.get("icon") else ""))]
            if b.get("href") and b["kind"] == "link":
                bits.append(f"href={b['href'][:80]!r}")
            if b.get("area") != "main":
                bits.append(f"in {b['area']}")
            if b.get("submit"):
                bits.append("submits its form")
            if b.get("primary"):
                bits.append("highlighted")
            if b.get("disabled"):
                bits.append("disabled")
            lines.append("  " + " ".join(bits))
        out = "\n".join(lines)
        room = max(800, budget - len(out))
        return out + "\n\nPage text:\n" + self.text[:room]


def _skip_frame(url: str) -> bool:
    return not url or bool(SKIP_FRAMES.search(url))


async def _frame_call(w: Any, frame: Any, function: str, arg: Any) -> Any:
    """Runs `function(arg)` in an isolated world of a child frame (its own session when it is cross-site)."""
    _page, _hands, d = await w.tools()
    expr = f"({function})({json.dumps(arg)})"
    if not d.chromium:
        return await asyncio.wait_for(frame.evaluate(expr), 15)     # AliasMode Firefox: evaluate is kept apart from the page
    own = False
    try:
        s = await w.ctx.new_cdp_session(frame)
        own = True
    except Exception:
        s = d.cdp
    try:
        tree = await s.send("Page.getFrameTree")

        def find(n: dict) -> str | None:
            if own or n["frame"].get("url") == frame.url:
                return n["frame"]["id"]
            for c in n.get("childFrames") or []:
                got = find(c)
                if got:
                    return got
            return None

        fid = find(tree["frameTree"])
        if not fid:
            return None
        made = await s.send("Page.createIsolatedWorld", {"frameId": fid, "worldName": WORLD})
        got = await asyncio.wait_for(s.send("Runtime.evaluate", {"expression": expr, "contextId": made["executionContextId"],
                                                                 "awaitPromise": True, "returnByValue": True}), 15)
        if got.get("exceptionDetails"):
            return None
        return (got.get("result") or {}).get("value")
    finally:
        if own:
            try:
                await s.detach()
            except Exception:
                pass


async def read(w: Any, *, text: int = 5000) -> Screen:
    """Reads the tab the run is on: the page, then each frame big enough to hold a form."""
    page, _hands, d = await w.tools()
    try:
        main = await d.call(READ_JS, {"text": text}, timeout=20.0) or {}
    except Exception as e:
        return Screen(url=getattr(page, "url", ""), note=f"The page couldn't be read: {str(e).splitlines()[0] if str(e) else type(e).__name__}")
    parts = [(main, None)]
    for f in main.get("frames") or []:
        _x, _y, fw, fh = f["box"]
        if fw < 200 or fh < 120 or _skip_frame(f.get("src") or ""):
            continue
        frame = next((fr for fr in page.frames if fr is not page.main_frame and (fr.url == f["src"] or (f.get("name") and fr.name == f["name"]))), None)
        if frame is None:
            continue
        try:
            got = await _frame_call(w, frame, READ_JS, {"text": 2500, "max": 120})
        except Exception:
            got = None
        if got:
            for coll in ("fields", "buttons"):
                for e in got.get(coll) or []:
                    e["frame"] = True
                    if e["form"] >= 0:
                        e["form"] += 1000 * len(parts)       # its first form is not the page's first form
                    e["box"] = [e["box"][0] + _x, e["box"][1] + _y, e["box"][2], e["box"][3]]
            parts.append((got, frame))
    s = Screen(url=main.get("url") or page.url, title=main.get("title") or "", lang=main.get("lang") or "",
               view=main.get("view") or [0, 0], frames=main.get("frames") or [])
    s.captcha = any(re.search(r"recaptcha/api2/anchor|recaptcha/enterprise/anchor|challenges\.cloudflare\.com|hcaptcha\.com", f.get("src") or "")
                    for f in s.frames)
    n = 0
    texts = []
    for got, _frame in parts:
        remap: dict[int, int] = {}
        for coll, dest in (("fields", s.fields), ("buttons", s.buttons)):
            for e in got.get(coll) or []:
                remap[e["i"]] = n
                e["dom_id"], e["id"] = e.get("id") or "", n
                n += 1
                dest.append(e)
        for p in got.get("pops") or []:
            p["buttons"] = [remap[i] for i in p["buttons"] if i in remap]
            p["fields"] = [remap[i] for i in p["fields"] if i in remap]
            s.pops.append(p)
        s.headings += got.get("headings") or []
        s.errors += [e for e in got.get("errors") or [] if e not in s.errors]
        s.singles += int(got.get("singles") or 0)
        texts.append(got.get("text") or "")
    s.text = "\n".join(t for t in texts if t)[: text + 2500]
    for f in s.fields:
        f["role"] = field_role(f, s.fields)
    return s


# ---------------------------------------------------------------------------
# What each field is for
# ---------------------------------------------------------------------------

AC_ROLES = {
    "email": "email", "username": "username", "new-password": "password", "current-password": "current_password",
    "given-name": "first_name", "family-name": "last_name", "name": "full_name", "nickname": "username",
    "bday": "birthday", "bday-day": "birth_day", "bday-month": "birth_month", "bday-year": "birth_year",
    "country": "country", "country-name": "country", "tel": "phone", "tel-national": "phone", "tel-local": "phone",
    "one-time-code": "code", "organization": "company", "sex": "gender",
    "postal-code": "address", "address-line1": "address", "address-line2": "address", "address-level1": "address",
    "address-level2": "address", "street-address": "address",
    "cc-number": "card", "cc-name": "card", "cc-exp": "card", "cc-csc": "card", "cc-exp-month": "card", "cc-exp-year": "card",
}


def _about(f: dict) -> str:
    return " ".join(str(f.get(k) or "") for k in ("label", "ph", "name", "dom_id", "title", "near"))


def field_role(f: dict, everything: list[dict] | None = None) -> str:
    """What a field is for: email, password, confirm_password, first_name, last_name, full_name, username, birthday,
    birth_day/month/year, country, phone, code, gender, company, address, card, referral, terms, age, marketing,
    search, choice (another checkbox/radio), or other."""
    t = f.get("type") or ""
    about = _about(f)
    low = words.norm(about)
    if words.has(low, words.REFERRAL):
        return "referral"
    if t in ("checkbox", "radio"):
        txt = words.norm(f.get("text") or about)
        if t == "checkbox" and words.has(txt, words.MARKETING) and not words.has(txt, ["terms", "privacy policy", "agb", "conditions"]):
            return "marketing"
        if words.has(txt, words.AGE):
            return "age"
        if t == "checkbox" and words.has(txt, words.TERMS):
            return "terms"
        if words.has(txt, words.FIELD_WORDS["gender"]) or words.has(txt, ["male", "female", "man", "woman", "männlich", "weiblich"]):
            return "gender"
        return "choice"
    if t == "search" or "search" in low and not words.has(low, words.FIELD_WORDS["email"]):
        return "search"
    for token in (f.get("ac") or "").split():
        if token in AC_ROLES:
            role = AC_ROLES[token]
            if role == "password" and everything is not None and _second_password(f, everything):
                return "confirm_password"
            if role == "email" and words.has(low, words.FIELD_WORDS["confirm_email"]):
                return "confirm_email"
            return role
    if t == "password" or f.get("secret") and t != "text" and words.has(low, words.FIELD_WORDS["password"]):
        if words.has(low, words.FIELD_WORDS["confirm_password"]) or (everything is not None and _second_password(f, everything)):
            return "confirm_password"
        if words.has(low, words.FIELD_WORDS["code"]) and not words.has(low, words.FIELD_WORDS["password"]):
            return "code"
        return "password"
    if f.get("max") == 1 and t not in ("checkbox", "radio"):
        return "code"
    if t == "email":
        return "confirm_email" if words.has(low, words.FIELD_WORDS["confirm_email"]) else "email"
    if t == "tel":
        return "code" if words.has(low, words.FIELD_WORDS["code"]) and not words.has(low, words.FIELD_WORDS["phone"]) else "phone"
    if t == "date":
        return "birthday" if not low or words.has(low, words.FIELD_WORDS["birthday"]) else "other"
    if f.get("tag") == "select" or t in ("select", "select-one", "combobox"):
        opts = " ".join(o[1] for o in (f.get("options") or [])[:40])
        if words.has(low, words.FIELD_WORDS["country"]) or _country_options(f.get("options") or []):
            return "country"
        if words.has(low, words.FIELD_WORDS["birth_month"]) or _month_options(f.get("options") or []):
            return "birth_month"
        if words.has(low, words.FIELD_WORDS["birth_year"]) or _year_options(f.get("options") or []):
            return "birth_year"
        if words.has(low, words.FIELD_WORDS["birth_day"]) or _day_options(f.get("options") or []):
            return "birth_day"
        if words.has(low, words.FIELD_WORDS["gender"]) or words.has(opts, ["male", "female"]):
            return "gender"
        if words.has(low, words.FIELD_WORDS["phone"]):
            return "phone_country"
        return "other"
    # Text fields, by what they are called. Order matters: "email" before "name", "username" before "name".
    if words.has(low, words.FIELD_WORDS["confirm_email"]):
        return "confirm_email"
    if words.has(low, words.FIELD_WORDS["email"]) and not words.has(low, ["or phone", "or mobile", "oder telefon", "o teléfono"]):
        return "email"
    if words.has(low, words.FIELD_WORDS["email"]):
        return "email"        # "email or phone": the email goes in
    if words.has(low, words.FIELD_WORDS["code"]) and not words.has(low, ["zip", "postal", "post code", "postcode", "country code", "area code"]):
        return "code"
    if words.has(low, words.FIELD_WORDS["birthday"]):
        return "birthday"
    if words.has(low, words.FIELD_WORDS["username"]):
        return "username"
    if words.has(low, words.FIELD_WORDS["phone"]):
        return "phone"
    if words.has(low, words.FIELD_WORDS["last_name"]) and not words.has(low, words.FIELD_WORDS["full_name"][:2]):
        return "last_name"
    if words.has(low, words.FIELD_WORDS["first_name"]):
        return "first_name"
    if words.has(low, words.FIELD_WORDS["full_name"]):
        return "full_name"
    if words.has(low, words.FIELD_WORDS["company"]):
        return "company"
    if words.has(low, words.FIELD_WORDS["address"]):
        return "address"
    if words.has(low, ["card", "cvc", "cvv", "expiry"]):
        return "card"
    if words.has(low, words.FIELD_WORDS["birth_day"]) and f.get("max") in (2,) or words.norm(f.get("ph")) in ("dd", "tt", "jj"):
        return "birth_day"
    if words.has(low, words.FIELD_WORDS["birth_month"]) and f.get("max") in (2,) or words.norm(f.get("ph")) == "mm":
        return "birth_month"
    if words.has(low, words.FIELD_WORDS["birth_year"]) and f.get("max") in (4,) or words.norm(f.get("ph")) in ("yyyy", "jjjj", "aaaa"):
        return "birth_year"
    return "other"


def _second_password(f: dict, everything: list[dict]) -> bool:
    """The second of two password fields in one form is the one that repeats it."""
    pw = [g for g in everything if (g.get("type") == "password" or "password" in (g.get("ac") or "")) and g.get("form") == f.get("form")
          and not words.has(_about(g), words.FIELD_WORDS["code"])]
    return len(pw) >= 2 and pw[1] is f


_ISO = re.compile(r"^[A-Za-z]{2,3}$")


def _country_options(opts: list) -> bool:
    if len(opts) < 30:
        return False
    names = " ".join(words.norm(o[1]) for o in opts)
    hits = sum(1 for n in ("germany", "france", "india", "brazil", "japan", "canada", "australia", "spain", "mexico", "united states",
                           "deutschland", "frankreich", "allemagne", "alemania", "brasil", "indien", "inde") if n in names)
    codes = sum(1 for o in opts if _ISO.match(o[0] or ""))
    return hits >= 3 or codes > len(opts) * 0.7 and len(opts) > 100


def _month_options(opts: list) -> bool:
    if not 12 <= len(opts) <= 14:
        return False
    names = " ".join(words.norm(o[1]) for o in opts)
    return any(m in names for m in ("jan", "feb", "mar", "janv", "ene", "gen", "янв", "1月")) or \
        sum(1 for o in opts if re.fullmatch(r"0?([1-9]|1[0-2])", (o[1] or "").strip())) >= 12


def _year_options(opts: list) -> bool:
    ys = [o for o in opts if re.fullmatch(r"(19|20)\d\d", (o[1] or "").strip())]
    return len(ys) >= 20


def _day_options(opts: list) -> bool:
    ds = [o for o in opts if re.fullmatch(r"0?([1-9]|[12]\d|3[01])", (o[1] or "").strip())]
    return 28 <= len(ds) <= 31 and len(opts) <= 33


async def act(run: Any, work: Any, wait: float = 12.0) -> Any:
    """Runs one of the flow's own steps (a click, typing) from inside a longer step, with its waits for the page
    capped at `wait` seconds: an element that has gone fails it instead of waiting for ever."""
    old = (run.wait_limit, run.waited)
    run.waiting_for = None
    run.wait_limit, run.waited = wait, 0.0
    try:
        return await work
    finally:
        run.waiting_for = None
        run.wait_limit, run.waited = old
