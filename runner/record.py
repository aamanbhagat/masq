"""Recording what a person does in a profile as flow steps, and picking an element for a step.

Capture follows the synchronizer (sync.py): a script in an isolated world of every page and frame
reports real input through a CDP binding that exists only in that world, so pages can't see it.
Here it reports what was done to which element, described in several ways (test id, role and name,
label, text, CSS) so replay can still find it when the page changes a little.

`Steps` turns those reports into steps and is pure: typing becomes one Type step, a click that
loads a page is marked as such, a password becomes a secret variable.

Firefox has no CDP. There Playwright's own scripts run in a sandbox the page can't see into (AliasMode Firefox keeps
evaluate apart from the page: its globals, listeners and calls aren't the page's), so the same capture script runs in
that sandbox of every frame, and its reports wait in a queue there that Masq reads with a call that answers as soon
as there is something in it (`firefox_js`, `Recorder.ff_loop`). Picking works the same way there (`_Sandboxes`).
"""
from __future__ import annotations

import asyncio
import json
import random
import string
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

WORLD = "masq-record"
BINDING = "masqRecord"
# A press held still this long (ms) or longer is recorded as Click and hold, not a click (see `capture_js`).
HOLD_MS = 600

# Names a build tool or the site made up (hashes, counters, framework prefixes): they change with each release or
# visit, so a way of finding an element never rests on one. Shared by both recorders, Pick and the scraper's picker.
# Words aren't made up: "feedback" (hex letters), "remember" and "screen" (start like a prefix), "card__title" (BEM).
MADE_JS = r"""const made = (s) => { s = String(s || '');
    const mixed = (t) => /\d/.test(t) || (/[a-z]/.test(t) && /[A-Z]/.test(t));
    if (/\d{4,}|^:r|^[a-z]{1,3}[0-9][a-z0-9]{3,}$|^ember\d+$|^(css|sc|jsx|svelte|emotion)-[a-z0-9]{4,}$/i.test(s)) return true;
    if ((s.match(/[0-9a-f]{6,}/gi) || []).some((h) => /\d/.test(h))) return true;
    const m = s.match(/^(?:chakra|mui|ng|r)-([a-z0-9]{4,})$/i) || s.match(/__([a-zA-Z0-9]{5,})$/);
    return !!(m && mixed(m[1])); };"""

# Describes an element in the ways a flow can find it again. Runs in our isolated world.
DESCRIBE_JS = r"""(el) => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const lines = (e) => (e.innerText || '').replace(/\r\n?/g, '\n').replace(/ /g, ' ');
  // An element's text as a run's finders read it: as written. innerText gives it as drawn, which a style may have
  // put in capitals; where the two differ by more than case (text that isn't shown) the drawn one is kept.
  const shown = (e) => { const drawn = clean(e.innerText), written = clean(e.textContent); return drawn.toLowerCase() === written.toLowerCase() ? written : drawn; };
  const esc = (s) => window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  """ + MADE_JS + r"""
  const root = (e) => e.getRootNode();
  const one = (sel, scope) => { try { return scope.querySelectorAll(sel).length === 1; } catch (x) { return false; } };
  const tag = el.localName, type = (el.getAttribute('type') || '').toLowerCase();
  const field = tag === 'textarea' || (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(type)) || el.isContentEditable;
  const label = (el.labels && el.labels[0] ? shown(el.labels[0]) : '') || clean(el.getAttribute('aria-label'))
    || clean((el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => { const l = id && document.getElementById(id); return l ? shown(l) : ''; }).join(' '));
  const text = (tag === 'input' ? clean(['button', 'submit', 'reset'].includes(type) ? el.value : '') : shown(el)).slice(0, 80);
  const role = el.getAttribute('role') || (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes(type)) ? 'button'
    : tag === 'a' && el.hasAttribute('href') ? 'link' : tag === 'select' ? 'combobox' : tag === 'input' && type === 'checkbox' ? 'checkbox'
    : tag === 'input' && type === 'radio' ? 'radio' : field && !el.isContentEditable ? 'textbox' : /^h[1-6]$/.test(tag) ? 'heading' : tag === 'img' ? 'img' : '');
  const name = label || (role === 'img' ? clean(el.getAttribute('alt')) : '') || (['button', 'link', 'heading', 'tab', 'menuitem', 'option'].includes(role) ? text : '') || clean(el.getAttribute('title'));
  const by = [];
  for (const a of ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy']) {
    const v = el.getAttribute(a);
    if (v) { by.push(a === 'data-testid' ? { testid: v } : { css: '[' + a + '="' + v.replace(/"/g, '\\"') + '"]' }); break; }
  }
  if (role && name && name.length <= 60) by.push({ role, name, exact: true });
  if (field && label && label.length <= 60) by.push({ label, exact: true });
  const ph = clean(el.getAttribute('placeholder'));
  if (ph) by.push({ placeholder: ph, exact: true });
  if (!field && text && text.length <= 60 && !el.querySelector('button, a, input, select, textarea') && (role || el.children.length === 0)) by.push({ text, exact: true });
  // A CSS path within the element's own tree (document or shadow root), then out through shadow hosts.
  const within = (e) => {
    const scope = root(e), parts = [];
    for (let n = e, depth = 0; n && n.nodeType === 1 && depth < 6; n = n.parentElement, depth++) {
      if (n.id && !made(n.id) && one('#' + esc(n.id), scope)) { parts.unshift('#' + esc(n.id)); break; }
      let s = n.localName;
      const nm = n.getAttribute('name');
      const cls = [...n.classList].filter((c) => !made(c) && c.length < 30).slice(0, 2);
      if (nm && !made(nm)) s += '[name="' + nm.replace(/"/g, '\\"') + '"]';
      else if (cls.length) s += '.' + cls.map(esc).join('.');
      if (parts.length === 0 && one(s, scope)) { parts.unshift(s); break; }
      const p = n.parentElement || (n.parentNode && n.parentNode.children ? n.parentNode : null);   // the top of a shadow tree has siblings too
      if (p) { const same = [...p.children].filter((c) => c.localName === n.localName); if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(n) + 1) + ')'; }
      parts.unshift(s);
      if (one(parts.join(' > '), scope)) break;
    }
    return parts.join(' > ');
  };
  const segments = [];
  for (let e = el, k = 0; e && k < 6; k++) { segments.unshift(within(e)); const r = root(e); e = r && r.host ? r.host : null; }
  by.push({ css: segments.join(' ') });
  const kind = role === 'button' ? 'button' : role === 'link' ? 'link' : role === 'combobox' ? 'dropdown' : role === 'checkbox' ? 'checkbox' : role === 'radio' ? 'option'
    : field ? 'field' : tag === 'img' ? 'image' : '';
  const short = (name || text || ph || el.getAttribute('name') || el.id || tag).slice(0, 40);
  const target = { by, name: kind ? (kind === 'field' || kind === 'dropdown' || kind === 'checkbox' ? short + ' ' + kind : '"' + short + '" ' + kind) : (name || text ? '"' + short + '"' : short) };
  // A frame by the name it was given, unless that was made up for this visit; else by its address (one without a
  // site of its own, about:srcdoc or a blob, has no origin to speak of).
  if (window !== window.top) target.frame = [window.name && !made(window.name) ? { name: window.name }
    : { url: /^https?:$/.test(location.protocol) ? location.origin + location.pathname : location.href.split(/[?#]/)[0] }];
  // A password stays one after "show password" turns its field into a text field.
  const secrets = window.__masqSecrets || (window.__masqSecrets = new WeakSet());
  const secret = tag === 'input' && (type === 'password' || /^cc-|one-time-code|current-password|new-password/.test((el.getAttribute('autocomplete') || '').toLowerCase())
    || secrets.has(el) || (field && /passw|pwd/i.test((el.getAttribute('name') || '') + ' ' + el.id)));
  if (secret) secrets.add(el);
  // A text box that isn't a field (contenteditable) keeps its lines: a run types each line end as Enter.
  return { target, tag, type, field, secret, role, checked: !!el.checked, value: 'value' in el ? String(el.value) : el.isContentEditable ? lines(el) : '',
           option: tag === 'select' && el.selectedOptions[0] ? clean(el.selectedOptions[0].textContent) : '', files: tag === 'input' && type === 'file' ? [...el.files].map((f) => f.name) : [] };
}"""

def capture_js(describe: str = DESCRIBE_JS, finish: str = "", binding: str = BINDING) -> str:
    """The script that reports what the person does through `binding`. `describe(el)` says how to find an element again;
    `finish(d, el)`, if given, adds to a description once per report sent (not on every key), and if it fails the
    report goes as `describe` made it."""
    return r"""(() => {
  // One recording at a time in this world: a later one takes over, and what an earlier one left here goes quiet.
  const BIND = """ + json.dumps(binding) + r""";
  if (window.__masqRec === BIND) return;
  window.__masqRec = BIND;
  const on = (type, fn) => addEventListener(type, (e) => { if (window.__masqRec === BIND) fn(e); }, true);
  const base = """ + describe + r""";
  const finish = """ + (finish or "null") + r""";
  const describe = (el) => { const d = base(el); Object.defineProperty(d, 'node', { value: el }); return d; };
  const done = (d) => { if (!finish || !d || !d.node) return d; try { return finish(d, d.node) || d; } catch (e) { return d; } };
  const send = (o) => { try { if (o.el) o.el = done(o.el); if (o.to) o.to = done(o.to); window[BIND](JSON.stringify(o)); } catch (e) {} };
  const top = (e) => { const p = e.composedPath && e.composedPath()[0]; return p && p.nodeType === 1 ? p : e.target; };
  // The thing a person meant to press: the button or link around the icon or text they hit.
  const pressed = (el) => { for (let e = el, k = 0; e && e.nodeType === 1 && k < 5; e = e.parentElement || (e.getRootNode().host || null), k++) {
    if (e.matches && e.matches('button, a[href], input, select, textarea, label, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=radio], [onclick]')) return e; }
    return el; };
  // Shift is named with a mouse press, a named key or a letter (Shift+Tab, Control+Shift+K); a character that needs
  // it ("?") already says so.
  const mods = (e, key = e.key) => (e.metaKey ? 'Meta+' : '') + (e.ctrlKey ? 'Control+' : '') + (e.altKey ? 'Alt+' : '')
    + (e.shiftKey && (key === undefined || key.length > 1 || /^[a-z]$/i.test(key)) ? 'Shift+' : '');
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;   // out through shadow hosts too
  // Scrolling the person does with the wheel (a trackpad is one too) or a scroll bar: one report once it settles, and
  // always before the press or key that follows. Keys that scroll (Page Down, Space, arrows) are recorded as keys; the
  // page scrolling itself (a link to a part of it, a field taking focus) is no step.
  const root = () => document.scrollingElement || document.documentElement;
  const where = new WeakMap();        // a scrolling area (the page: its root) -> how far down it was when last seen
  let wheeled = -1e9, barred = false, roll = null, acted = -1e9;
  const remember = (from) => { for (let n = from, k = 0; n && k < 60; n = up(n), k++) if (n.nodeType === 1 && n.scrollHeight > n.clientHeight + 1) where.set(n, n.scrollTop);
    where.set(root(), root().scrollTop); };
  const settle = () => {
    if (!roll) return;
    const r = roll, box = r.node || root();
    roll = null;
    clearTimeout(r.timer);
    const dy = Math.round(box.scrollTop - r.from), view = r.node ? box.clientHeight : (box.clientHeight || innerHeight);
    if (!dy || (r.node && !r.node.isConnected)) return;
    let el = null;
    if (r.node) { el = describe(r.node); if (!el.role) el.target.name = 'scrolling area'; }
    send({ t: 'scroll', el, dy, edge: box.scrollTop <= 0 ? 'top' : box.scrollHeight - view - box.scrollTop < 2 ? 'bottom' : '' });
  };
  on('wheel', (e) => { if (!e.isTrusted || e.ctrlKey) return;    // Control with the wheel (a pinch) zooms
    if (!roll) remember(top(e));
    wheeled = acted = performance.now(); });
  on('scroll', (e) => {
    const t = e.target, node = t === document || t === document.documentElement || t === root() ? null : t;
    if (node && node.nodeType !== 1) return;
    const box = node || root();
    if (barred || performance.now() - wheeled < 1000) {    // a wheel's scrolling glides on a while after its last step
      if (roll && roll.node !== node) settle();           // an area that reached its end hands the wheel on to the page
      if (!roll) roll = { node, from: where.has(box) ? where.get(box) : box.scrollTop };
      clearTimeout(roll.timer);
      roll.timer = setTimeout(settle, 700);
    }
    where.set(box, box.scrollTop);
  });
  addEventListener('pagehide', () => { if (window.__masqRec === BIND) settle(); }, true);
  // A press on a scroll bar is no click or drag: the scrolling it does is the step.
  // An element that can't scroll has no bar: an inline one (a link) has no client size, and Firefox gives it a scroll size.
  const bar = (e) => { const el = top(e), html = document.documentElement;
    if (el === html || el === root()) return e.clientX >= html.clientWidth || e.clientY >= html.clientHeight;
    if (el.nodeType !== 1 || !el.clientWidth || !el.clientHeight) return false;
    const style = getComputedStyle(el), scrolls = (v) => /auto|scroll|overlay/.test(v);
    return (el.scrollHeight > el.clientHeight + 1 && scrolls(style.overflowY) && e.offsetX >= el.clientWidth)
      || (el.scrollWidth > el.clientWidth + 1 && scrolls(style.overflowX) && e.offsetY >= el.clientHeight); };

  // Hovers that showed what the person then pressed: a menu that opens under the pointer, by the page's script or by
  // its style. While the pointer moves, what can be pressed is looked at; a press on something that came into sight
  // while the pointer rested on something nearby (nothing else done meanwhile) goes after a Hover step there.
  const SEEN = 'a[href], button, input, select, textarea, summary, label, li, [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], '
    + '[role=menuitemradio], [role=option], [role=tab], [role=treeitem], [aria-haspopup], [aria-expanded], [onclick], [tabindex]';
  const seen = new WeakMap(), trail = [];   // seen: element -> { v: shown at the last look, since: when it came into sight (0: from the start) }
  let looked = 0, stirred = -1e9, had = false, calm = document.readyState === 'complete' ? 0 : Infinity;
  addEventListener('load', () => { calm = performance.now() + 500; });   // what a loading page adds is no hover's doing
  const shows = (el) => { const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true })); };
  const look = () => {
    const now = performance.now(), fresh = looked++ > 0 && now > calm, all = document.querySelectorAll(SEEN);
    for (let i = 0; i < all.length && i < 4000; i++) {
      const el = all[i], v = shows(el), s = seen.get(el);
      if (!s) seen.set(el, { v, since: v && fresh ? now : 0 });
      else if (v !== s.v) { s.v = v; s.since = v && fresh ? now : 0; }
    }
  };
  // Looks only while the pointer moves (and a moment after, for a menu that opens late). Stops for good when this
  // recording is over: a later one took over, or the binding went with the recording's session.
  const ticker = setInterval(() => {
    if (window.__masqRec !== BIND) { clearInterval(ticker); return; }
    if (typeof window[BIND] === 'function') had = true;
    else if (had) { clearInterval(ticker); return; }
    if (looked === 0 || performance.now() - stirred < 1500) look();
  }, 200);
  on('mousemove', (e) => { if (e.isTrusted) stirred = performance.now(); });
  on('mouseover', (e) => {
    if (!e.isTrusted) return;
    const now = stirred = performance.now();
    for (let n = top(e), k = 0; n && n.nodeType === 1 && k < 6; n = n.parentElement, k++) {
      if (!n.matches(SEEN)) continue;
      if (!trail.length || trail[trail.length - 1].el !== n) { trail.push({ el: n, at: now }); if (trail.length > 40) trail.shift(); }
      break;
    }
  });
  const since = (el) => { for (let n = el, k = 0; n && n.nodeType === 1 && k < 6; n = n.parentElement, k++) { const s = seen.get(n); if (s) return s.v ? s.since : 0; } return 0; };
  const near = (a, b) => { if (a.contains(b)) return true; const r = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    return Math.max(r.left - q.right, q.left - r.right, r.top - q.bottom, q.top - r.bottom) < 400; };
  // The elements to hover, outermost first, for `el` to be in sight (a menu in a menu needs two).
  const shownBy = (el, depth) => {
    const at = since(el);
    if (!at || at <= acted || depth > 3) return [];
    for (let i = trail.length - 1; i >= 0; i--) {
      const h = trail[i], s = seen.get(h.el);
      if (h.at <= acted) break;                            // a press, key or scroll after it may be what showed `el`
      if (h.at > at || at - h.at > 2500) continue;
      // What came into sight with `el` (the rest of its menu) isn't what showed it.
      if (!s || !s.v || s.since >= at - 1 || h.el === el || el.contains(h.el) || !h.el.isConnected || !near(h.el, el)) continue;
      return [...shownBy(h.el, depth + 1), h.el];
    }
    return [];
  };

  // A press held still for HOLD ms or more is a Click and hold step, for as long as it was held: a person's click is
  // down for about a tenth of a second and a slow one under half a second, while a page that wants a long press
  // (hold to confirm, a menu that opens on a long press) asks for one. A press that moves more than a few pixels is
  // a drag, however long. A dropdown opens its list on the press, so a long one there is still the click that opened it.
  const HOLD = """ + str(HOLD_MS) + r""";
  const held = (p, e) => e.timeStamp - p.at >= HOLD && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 8 && p.d.tag !== 'select';
  const holding = (p, e, button) => send({ t: 'hold', el: p.d, ms: Math.round(e.timeStamp - p.at), n: p.n, button });
  let down = null, dragged = false, right = null;
  on('mousedown', (e) => {
    if (!e.isTrusted) return;
    settle();
    if (bar(e)) { barred = true; remember(top(e)); down = right = null; acted = performance.now(); return; }
    if (e.button === 0 || e.button === 2) for (const h of shownBy(pressed(top(e)), 0)) send({ t: 'hover', el: describe(h) });
    acted = performance.now();
    const p = { x: e.clientX, y: e.clientY, at: e.timeStamp, n: e.detail, el: top(e), d: describe(pressed(top(e))) };
    if (e.button === 0) down = p;
    else if (e.button === 2) right = p; });
  on('mouseup', (e) => { if (e.isTrusted && barred) { barred = false; dragged = true; setTimeout(() => { dragged = false; }, 0); } });
  on('mouseup', (e) => {
    if (!e.isTrusted || e.button !== 0 || !down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.hypot(dx, dy) > 8) { const under = document.elementFromPoint(e.clientX, e.clientY); send({ t: 'drag', el: down.d, dx: Math.round(dx), dy: Math.round(dy), to: under && under !== down.el ? describe(pressed(under)) : null });
      dragged = true; setTimeout(() => { dragged = false; }, 0); }     // the click the browser fires after it is part of the drag
    else if (held(down, e)) { holding(down, e, 'left'); dragged = true; setTimeout(() => { dragged = false; }, 0); }   // and after a hold
    down = null; });
  // A right press is a right click, or a hold when it was held. Where the browser's menu comes with it decides when
  // that is known. On Windows the menu comes after the let go, which has said which it was. On a Mac and on Linux
  // it comes on the press: a page that keeps the menu for itself (its own menu, or none) gets the let go too, and
  // that says which; the browser's own menu takes the let go, so that press is a right click, said at once.
  on('mouseup', (e) => {
    const r = right;
    if (!e.isTrusted || e.button !== 2 || !r) return;
    if (r.menu) { right = null; if (held(r, e)) holding(r, e, 'right'); else send({ t: 'right', el: r.d }); return; }
    r.up = true; r.long = held(r, e);                        // the menu comes next
    if (r.long) holding(r, e, 'right'); });
  on('contextmenu', (e) => {
    if (!e.isTrusted) return;
    const r = right;
    if (r && e.button === 2 && r.up) { right = null; if (!r.long) send({ t: 'right', el: r.d }); return; }
    if (r && e.button === 2) {                               // on the press: the page has had its say once this event is over
      setTimeout(() => {
        if (right !== r) return;
        if (r.up) { right = null; if (!r.long) send({ t: 'right', el: r.d }); }   // a quick press let go already
        else if (e.defaultPrevented) r.menu = true;
        else { right = null; send({ t: 'right', el: r.d }); }
      }, 0);
      return;
    }
    down = null;                                             // Control and a click on a Mac: the menu is the step, not a hold
    send({ t: 'right', el: describe(pressed(top(e))) });     // that, the menu key, or Shift+F10
  });
  // A click with no mouse press behind it (detail 0) is a key's doing: Enter on a button, Enter in a form's field.
  // The key is recorded, so the click would happen twice when played back. A double click's second press is the
  // double click; a third press on top of it adds nothing a run can do.
  on('click', (e) => { if (dragged) { dragged = false; return; } if (e.isTrusted && e.button === 0 && e.detail > 0 && e.detail < 3) send({ t: e.detail === 2 ? 'dbl' : 'click', el: describe(pressed(top(e))), m: mods(e).split('+').filter(Boolean) }); });
  // The browser's own drag and drop (draggable="true") ends with no mouseup or click: the drop, or where the pointer
  // let go, ends the drag instead.
  let lift = null;
  on('dragstart', (e) => { if (!e.isTrusted) return; const el = top(e);
    lift = { x: down ? down.x : e.clientX, y: down ? down.y : e.clientY, el, d: describe(el), to: null }; down = null; });
  on('drop', (e) => { if (e.isTrusted && lift) lift.to = { x: e.clientX, y: e.clientY, el: top(e), d: describe(pressed(top(e))) }; });   // as it was before the page took the drop
  on('dragend', (e) => {
    if (!e.isTrusted || !lift) return;
    const l = lift, end = l.to || { x: e.clientX, y: e.clientY };
    lift = null;
    const dx = end.x - l.x, dy = end.y - l.y;
    if (l.to || Math.hypot(dx, dy) > 8) send({ t: 'drag', el: l.d, dx: Math.round(dx), dy: Math.round(dy), to: l.to && l.to.el !== l.el ? l.to.d : null });
  });
  // A field's text when it was last reported. One the page has emptied since (a tag or a message it took on Enter or
  // a comma) starts a new entry: what is typed next goes after what the page left, not in place of the last entry.
  const said = new WeakMap();
  const holds = (el) => 'value' in el ? String(el.value) : el.isContentEditable ? (el.innerText || '') : '';
  let emptied = null;
  on('beforeinput', (e) => { const el = top(e), was = said.get(el);
    emptied = e.isTrusted && was !== undefined && was.trim() !== '' && holds(el).trim() === '' ? el : null; });
  on('input', (e) => { const el = top(e), d = describe(el);   // text only: boxes and dropdowns report a change
    if (e.isTrusted && d.field) { send({ t: 'input', el: d, fresh: emptied === el }); said.set(el, d.value); }
    emptied = null; });
  on('change', (e) => { const el = top(e); if (e.isTrusted) send({ t: 'change', el: describe(el) }); });
  on('keydown', (e) => {
    // Keys that only change other keys are no step: AltGr (Windows, Linux) is held to type "@" on a German keyboard.
    if (!e.isTrusted || e.repeat || e.isComposing || ['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock',
        'Hyper', 'Super', 'OS', 'Symbol', 'SymbolLock', 'Dead', 'Process', 'Unidentified'].includes(e.key)) return;
    settle();
    acted = performance.now();
    // A shortcut on a keyboard of other letters is named by the key's place, which is what a run presses: ⌘V is "м"
    // on a Russian keyboard, and ⌥A is "å" on a Mac. Not a letter typed with AltGr, which some Windows browsers
    // report as Ctrl+Alt.
    const key = (e.metaKey || e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph') && e.key.length === 1 && e.key > '~' && /^Key[A-Z]$/.test(e.code)
      ? e.code.slice(3).toLowerCase() : e.key;
    const el = top(e), d = describe(el), combo = mods(e, key);
    // Arrows move within the text, except up and down in a one-line field: there they walk a list of suggestions,
    // and the Enter that follows chooses whichever they stopped on.
    const walks = (e.key === 'ArrowUp' || e.key === 'ArrowDown') && d.tag === 'input' && ['', 'text', 'search', 'email', 'url', 'tel'].includes(d.type);
    const lined = d.field && (d.tag === 'textarea' || el.isContentEditable);   // a text of many lines
    const typing = d.field && !e.metaKey && !e.ctrlKey && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || (e.key === 'Enter' && lined) || (e.key.startsWith('Arrow') && !walks));
    // Paste, cut, copy, undo and select-all in a field: what they do to its text is recorded as typing. Pressed again
    // on playback, Paste would put that computer's clipboard in the page.
    const editing = d.field && (e.metaKey || e.ctrlKey) && ['v', 'x', 'c', 'z', 'a', 'y'].includes(key.toLowerCase());
    const name = key === ' ' ? 'Space' : key === ',' ? 'Comma' : key === '+' ? 'Plus' : key.length === 1 ? key.toUpperCase() : key;   // "," and "+" join keys in a step
    // Enter in a text of many lines starts a new line, which is part of the text (a run types it as Enter), unless
    // the page took the key for itself (to send a message, say): then it is a key of its own.
    if (typing && e.key === 'Enter') setTimeout(() => { if (e.defaultPrevented) send({ t: 'key', key: combo + name, el: d }); }, 0);
    else if (!typing && !editing && d.tag !== 'select') send({ t: 'key', key: combo + name, el: d });
  });
})()"""


CAPTURE_JS = capture_js()


def firefox_js(binding: str, script: str) -> str:
    """For Firefox: the capture script `script`, with what it reports through (`binding`) made in the sandbox it runs
    in. Reports wait in a queue there until `<binding>_poll()` takes them: at once if there are some, else the
    moment one comes (so a report sent as a page goes, a press on a link say, still gets out). `<binding>_stop()`
    ends this recording here: the listeners go quiet and a poll waiting answers null. The page's own moves (a link,
    a script, a timed refresh, history.back()) are reported as `asked` by the Navigation API, which the browser
    doesn't fire for the person's own (an address typed, Reload). Nothing here is the page's: a sandbox's globals are
    its own."""
    return r"""(() => {
  const BIND = """ + json.dumps(binding) + r""";
  if (typeof window[BIND] === 'function') return;
  const box = { q: [], wake: null };
  window[BIND] = (s) => { if (box.q.length < 2000) box.q.push(s); if (box.wake) { const w = box.wake; box.wake = null; w(box.q.splice(0)); } };
  window[BIND + '_poll'] = () => new Promise((r) => { if (box.wake) box.wake([]); if (box.q.length) r(box.q.splice(0)); else box.wake = r; });
  window[BIND + '_stop'] = () => { if (window.__masqRec === BIND) window.__masqRec = null;
    delete window[BIND]; delete window[BIND + '_poll']; const w = box.wake; box.wake = null; if (w) w(null); };
  try {
    if (window === window.top) navigation.addEventListener('navigate', (e) => {
      if (window.__masqRec === BIND && typeof window[BIND] === 'function')
        window[BIND](JSON.stringify({ t: 'asked', url: e.destination.url, how: e.navigationType, same: e.destination.sameDocument, user: e.userInitiated }));
    });
  } catch (x) {}
  """ + script + r""";
})()"""


def is_firefox(ctx: Any) -> bool:
    """The context is AliasMode Firefox's (no CDP)."""
    try:
        return ctx.browser.browser_type.name == "firefox"
    except Exception:
        return False


async def read_frame(frame: Any, poll_js: str, install: Callable[[], Awaitable[bool]], going: Callable[[], bool],
                     take: Callable[[list], Awaitable[None]]) -> None:
    """Firefox: reads one frame's reports (`poll_js`, see `firefox_js`) for as long as `going()` says and the frame
    lasts, handing each batch to `take`. The frame's next document gets the script (`install`) as soon as the last
    one goes. Only calls that fail before there was a script to read slow the reading down: a document that goes is
    no failure, however many the frame has (a tab the person takes to 30 addresses typed in a row still gets the
    script in each new page at once)."""
    misses, live = 0, False

    async def missed() -> None:
        nonlocal misses
        misses += 1
        await asyncio.sleep(0.03 if misses < 20 else 0.5)

    while going() and not frame.is_detached():
        try:
            got = await frame.evaluate(poll_js)
        except Exception:
            if live:
                misses = 0                       # the document being read went: a new one comes, and gets the script
            live = False
            await missed()                       # or it isn't ready yet
            continue
        if got == "none":
            if live:
                await missed()                   # put in a moment ago and gone already
            # Never put in once this reading is over: Stop may have taken it out of the document a moment ago.
            live = going() and await install()
            if not live:
                await missed()
            continue
        if got is None:
            break                                # this reading was stopped there
        misses = 0
        try:
            await take(got)
        except Exception as e:                   # one odd report never ends the reading of the frame
            import sys
            print(f"firefox reader: a report failed ({type(e).__name__})", file=sys.stderr)


# ---------------------------------------------------------------------------
# Reports -> steps (pure)
# ---------------------------------------------------------------------------

def same_target(a: dict | None, b: dict | None) -> bool:
    return bool(a and b) and a.get("by") == b.get("by") and a.get("frame") == b.get("frame")


def literal(v: Any) -> Any:
    """Text from a page, written so that a run reads it as that text. A step's fields are templates: `{{` in a
    button's name, an address or what the person typed would start an expression there."""
    if isinstance(v, str):
        return v.replace("{{", '{{ "{{" }}') if "{{" in v else v
    if isinstance(v, list):
        return [literal(x) for x in v]
    if isinstance(v, dict):
        return {k: literal(x) for k, x in v.items()}
    return v


# The browser's own shortcuts, and what each does. The page hears them, but a run's key presses never reach the
# browser itself, so the step that does the same is recorded in their place. ⌘← and ⌘→ go back and forward on a Mac
# (in a text field they move the caret instead, and then no page loads after them: they stay keys).
BROWSER_KEYS = {"Meta+R": "reload", "Control+R": "reload", "Meta+Shift+R": "reload", "Control+Shift+R": "reload", "F5": "reload",
                "Shift+F5": "reload", "Control+F5": "reload", "Meta+[": "back", "Alt+ArrowLeft": "back", "Meta+ArrowLeft": "back",
                "Meta+]": "forward", "Alt+ArrowRight": "forward", "Meta+ArrowRight": "forward", "Meta+L": "goto", "Control+L": "goto",
                "Alt+D": "goto", "F6": "goto"}


def browser_key(step: dict | None) -> str | None:
    """What a Press step did when every key in it is one of the browser's own shortcuts: "reload", "back",
    "forward" or "goto" (the address bar). None for any other step."""
    if not step or step["type"] != "press" or step["p"].get("target"):
        return None
    keys = [k.strip() for k in str(step["p"].get("keys", "")).split(",")]
    return BROWSER_KEYS[keys[-1]] if keys and all(k in BROWSER_KEYS for k in keys) else None


class Steps:
    """Turns capture reports into flow steps. `out` receives edits to the step list being built:
    {"op": "add", "step"}, {"op": "update", "id", "p"}, {"op": "remove", "id"}, {"op": "var", "var"}."""

    def __init__(self, out: Callable[[dict], None]):
        self.out = out
        self.steps: list[dict] = []
        self.vars: dict[str, str] = {}       # secret variable name -> the field it belongs to (by its css)
        self.taken: set[str] = set()         # names the flow being recorded into already has
        self.acted_at = -1e9                 # when the last step was made, to tell a click's page load from a typed address
        self.tab = 0
        self.clock = 0.0
        self.made: dict[str, float] = {}     # step id -> when it was recorded
        self.tags: dict[str, str] = {}       # a Click step's id -> the tag of what was clicked
        self.fresh: int | None = None        # a tab a press just opened, until its first address
        self.paused = False                  # the person paused the recording: what they do is not a step
        self.paused_url: str | None = None   # the address in front when they paused
        self.rolled: dict[str, int] = {}     # a Scroll step's id -> the pixels scrolled in it so far (down is more)

    def add(self, kind: str, **p: Any) -> dict:
        # An id no other step has, in this recording or any other: a flow can be recorded into many times, and the
        # editor takes steps that share an id for one step. Same form as the ids the app gives its own new steps.
        step = {"id": "s" + "".join(random.choices(string.ascii_lowercase + string.digits, k=7)), "type": kind,
                "p": {k: v for k, v in p.items() if v not in (None, "", [], False)}}
        self.made[step["id"]] = self.clock
        self.steps.append(step)
        self.out({"op": "add", "step": step})
        return step

    def update(self, step: dict, **p: Any) -> None:
        step["p"].update(p)
        self.out({"op": "update", "id": step["id"], "p": step["p"]})

    def remove(self, step: dict) -> None:
        self.steps.remove(step)
        self.out({"op": "remove", "id": step["id"]})

    @property
    def last(self) -> dict | None:
        return self.steps[-1] if self.steps else None

    def actor(self) -> dict | None:
        """The last step that is something the person did to the page: not a scroll or a hover."""
        return next((s for s in reversed(self.steps) if s["type"] not in ("scroll", "hover")), None)

    def same(self, step: dict | None, el: dict) -> bool:
        """`step` was done to the element the report `el` describes."""
        return bool(step) and same_target(step["p"].get("target"), el.get("target"))

    def follow_tab(self, ev: dict, tab: int) -> None:
        """A report from another tab than the last one: the person switched to it (a page moving in a tab they
        aren't on is the page's own doing, unless the report says it is in front)."""
        if tab != self.tab and (ev.get("t") != "nav" or ev.get("front")):
            self.tab = tab
            self.add("switch_tab", by="index", value=str(tab + 1))

    def secret_for(self, el: dict) -> str:
        key = json.dumps(el["target"].get("by"))
        for name, owner in self.vars.items():
            if owner == key:
                return name
        base = "card" if "card" in json.dumps(el["target"]).lower() or "cc-" in key else "password"
        # A name of its own: one the flow has (an earlier recording's password, a text variable) would be overwritten.
        name, n = base, 2
        while name in self.vars or name in self.taken:
            name, n = f"{base}{n}", n + 1
        self.vars[name] = key
        return name

    def secret_of(self, el: dict) -> bool:
        """This field already has a secret variable: what is typed in it stays secret whatever the field says of
        itself now ("show password" makes it a plain text field)."""
        return json.dumps((el.get("target") or {}).get("by")) in self.vars.values()

    def feed(self, ev: dict, now: float, tab: int = 0) -> None:
        """One report from the page (`ev`), at time `now` (seconds), from tab number `tab`. The recording's own
        `pause` and `resume` come in the same order as the page's reports, so all done before a pause is kept."""
        kind = ev.get("t")
        if kind == "pause":
            self.paused, self.paused_url = True, ev.get("url")
            return
        if kind == "resume":
            if self.paused:
                self.resumed(ev, now, tab)
            return
        if self.paused:
            return
        typed = (ev.get("el") or {}).get("value")
        ev = literal(ev)
        if typed is not None:
            ev["el"]["typed"] = typed        # as it was typed, for a secret variable's value (which is no template)
        self.turn(ev, now, tab)

    def scrolled(self, ev: dict, within: dict | None) -> None:
        """Scrolling of the page (`within` None) or of an area of it. Scrolling that goes on in the same place is one
        step, by the distance gone in all; one that ends at the bottom or the top goes to the bottom or top, so a run
        that finds the page longer or shorter still gets there."""
        dy, last = int(ev.get("dy") or 0), self.last
        same = bool(last) and last["type"] == "scroll" and last["id"] in self.rolled and (
            same_target(last["p"].get("within"), within) if within else not last["p"].get("within"))
        total = (self.rolled[last["id"]] if same else 0) + dy
        edge = ev.get("edge")
        p: dict[str, Any] = {"mode": "bottom"} if edge == "bottom" and total > 0 else {"mode": "top"} if edge == "top" and total < 0 \
            else {"mode": "by", "amount": total}
        if within:
            p["within"] = within
        if not same:
            if abs(total) >= 2:
                self.rolled[self.add("scroll", **p)["id"]] = total
        elif abs(total) < 2:
            self.remove(last)                # down and back up again: nothing a run needs to do
        else:
            self.rolled[last["id"]] = total
            last["p"].clear()
            self.update(last, **p)

    def resumed(self, ev: dict, now: float, tab: int) -> None:
        """The recording carries on after the last step it made. Nothing done before the pause caused what comes
        next; and if the person went to another tab or page meanwhile, the flow goes there too, so a run that
        follows the steps is where the person was when they carried on. Tabs closed and opened meanwhile (`closed`:
        their numbers then, from 0, of the `count` open at the pause; `opened`: their addresses) are closed and
        opened by the flow as well, or the tab numbers of later steps would name other tabs in a run."""
        self.paused, self.clock = False, now
        self.acted_at, self.fresh = -1e9, None
        count = int(ev.get("count") or self.tab + 1)
        for i in sorted((int(c) for c in ev.get("closed") or []), reverse=True):
            if i != self.tab:
                self.add("switch_tab", by="index", value=str(i + 1))
            self.add("close_tab")              # a run is then on the last tab left, as the browser is
            count -= 1
            self.tab = max(0, count - 1)
        opened = [str(u or "") for u in ev.get("opened") or []]
        for u in opened:
            self.add("new_tab", url=literal(u) if recordable(u) else None)
            count += 1
            self.tab = count - 1
        self.follow_tab({"t": "nav", "front": True}, tab)
        url, last = ev.get("url") or "", self.last
        new = tab >= count - len(opened)      # a tab opened meanwhile: its New tab step goes to its address
        if recordable(url) and not new and url != self.paused_url and not (last and last["type"] == "goto" and last["p"].get("url") == url):
            self.add("goto", url=literal(url))

    def turn(self, ev: dict, now: float, tab: int) -> None:
        """A report into steps."""
        self.clock = now
        kind = ev.get("t")
        if tab == self.fresh and kind != "tab_open":
            self.fresh = None
            if kind == "nav":
                return                       # the first address of a tab a press opened: Wait for new tab covers it
        self.follow_tab(ev, tab)
        el, last = ev.get("el") or {}, self.last
        target = el.get("target")
        if kind in ("click", "right"):
            if kind == "click" and el.get("tag") == "select":
                return                       # opening a dropdown: the choice that follows is the step
            step = self.add("rclick" if kind == "right" else "click", target=target, modifiers=ev.get("m"))
            self.tags[step["id"]] = el.get("tag") or ""
            self.acted_at = now
        elif kind == "dbl":
            # The page reports a double click's first press as a click and its second as this. A click made on
            # the same thing before that is a step of its own and stays.
            if last and last["type"] == "click" and self.same(last, el):
                self.remove(last)
            self.add("dblclick", target=target)
            self.acted_at = now
        elif kind == "hold":
            if el.get("tag") == "select":
                return                       # a dropdown opens on the press: the choice that follows is the step
            # A double click whose second press was held: the page reported the first press as a click. A right
            # press is never part of one (a run holds a double click and hold with the left button).
            right = ev.get("button") == "right"
            double = not right and ev.get("n") == 2 and bool(last) and last["type"] == "click" and self.same(last, el)
            if double:
                self.remove(last)
            seconds = max(round(float(ev.get("ms") or 0) / 1000, 1), HOLD_MS / 1000)
            step = self.add("dblhold" if double else "hold", target=target, button="right" if right else None, until="time", seconds=f"{seconds:g}")
            self.tags[step["id"]] = el.get("tag") or ""
            self.acted_at = now
        elif kind == "input" and el.get("field"):
            text = el.get("value", "")
            if el.get("secret") or self.secret_of(el):
                name = self.secret_for(el)
                self.out({"op": "var", "var": {"name": name, "type": "secret", "default": el.get("typed", text)}})
                text = "{{ " + name + " }}"
            # A field the page emptied since its last report (a tag taken on a comma or Enter) holds a new entry:
            # a step of its own, typed after what the page left there (clearing could take a tag away again).
            fresh = bool(ev.get("fresh"))
            if not fresh and last and last["type"] == "wait_load" and len(self.steps) > 1 and self.steps[-2]["type"] == "type" and self.same(self.steps[-2], el):
                self.remove(last)            # a page that rewrites its address while it is typed in: one Type step, one wait after it
                last = self.last
            if not fresh and last and last["type"] == "type" and self.same(last, el):
                self.update(last, text=text)
            else:
                if last and last["type"] in ("click", "hold") and self.same(last, el):
                    self.remove(last)        # Type text clicks the field itself (a slow press on it was only that)
                self.add("type", target=target, text=text, clear=not fresh)
            self.acted_at = now
        elif kind == "change":               # a text field's change (on leaving it) is no step: its typing was
            if el.get("tag") == "select":
                self.add("select", target=target, by="label", option=el.get("option"))
                self.acted_at = now
            elif el.get("type") in ("checkbox", "radio"):
                # The click that ticked it is the step: on the box, or on its label (which the browser follows with
                # one on the box). A click on anything else just before it is a step of its own.
                for _ in range(2):
                    c = self.last
                    if c and c["type"] in ("click", "hold") and now - self.made.get(c["id"], -1e9) < 0.6 and (self.same(c, el) or self.tags.get(c["id"]) == "label"):
                        self.remove(c)
                self.add("check", target=target, state="on" if el.get("checked") else "off")
                self.acted_at = now
            elif el.get("type") == "file":
                if last and last["type"] in ("click", "hold"):
                    self.remove(last)        # the button that opened the file dialog
                self.add("upload", target=target, files=el.get("files") or [])
                self.acted_at = now
        elif kind == "key":
            key = ev.get("key") or ""
            # A browser shortcut stays a step of its own: in one with other keys a run would press it, which does
            # nothing, where on its own it becomes what it did (Reload, Go back) when the page changes.
            if last and last["type"] == "press" and now - self.acted_at < 1.5 and not last["p"].get("target") \
                    and key not in BROWSER_KEYS and not browser_key(last):
                self.update(last, keys=f"{last['p']['keys']}, {key}")
            else:
                self.add("press", keys=key)
            self.acted_at = now
        elif kind == "hover":
            if not (last and last["type"] == "hover" and self.same(last, el)):
                self.add("hover", target=target)
        elif kind == "scroll":
            self.scrolled(ev, target)
        elif kind == "drag":
            if last and last["type"] == "click" and self.same(last, el):
                self.remove(last)
            to = ev.get("to")
            if to and to.get("target") and not same_target(to["target"], target):
                self.add("drag", target=target, to="element", dest=to["target"])
            else:
                self.add("drag", target=target, to="offset", dx=ev.get("dx") or 0, dy=ev.get("dy") or 0)
            self.acted_at = now
        elif kind == "nav":
            url = ev.get("url") or ""
            # What the person did last, past the scrolling and pointing recorded since: a link scrolled to, then
            # clicked, then pointed at while the page loads is still the click that loaded it.
            last = self.actor()
            caused = now - self.acted_at < 2.5 and last is not None
            did = browser_key(last)
            if did:
                self.remove(last)            # ⌘R, ⌘[, ⌘L: the step below does what the keys did
                last = self.actor()
            if did and did != "goto" and caused:
                self.add(did)
            elif did:
                if not (last and last["type"] == "goto" and last["p"].get("url") == url):
                    self.add("goto", url=url)
            elif caused and last["type"] in ("click", "dblclick"):
                self.update(last, expects_nav=True)
            elif caused and last["type"] in ("press", "type", "select", "check", "hold", "dblhold", "upload", "drag"):
                self.add("wait_load", state="load")
            elif caused and last["type"] == "wait_load":
                pass                         # the page went on once more (a redirect): the wait that key got covers it
            elif not (last and last["type"] == "goto" and last["p"].get("url") == url):
                self.add("goto", url=url)
        elif kind == "tab_open":
            # The page opened it (a link to a new tab, a popup) when the browser says it has an opener: a run waits
            # for the page to open it again. One the person opened (⌘T, the + button) has none, however soon after
            # a step: a run opens it. Without word from the browser, one opened just after a step is the page's.
            opener = ev.get("opener")
            opened = bool(opener) if opener is not None else now - self.acted_at < 3.0 and last is not None
            if opened:
                self.add("wait_tab", switch=True)
            else:
                self.add("new_tab", url=ev.get("url") if recordable(ev.get("url") or "") else None)
            self.tab = int(ev.get("tab", self.tab))
            self.fresh = self.tab if opened else None
        elif kind == "tab_close":
            closed = ev.get("closed")
            if closed is not None and int(closed) != self.tab:
                # A tab closed from the tab strip while on another one. A run closes the tab it is on, so it goes there first.
                self.add("switch_tab", by="index", value=str(int(closed) + 1))
            self.add("close_tab")
            self.tab = int(ev.get("tab", 0))


def recordable(url: str) -> bool:
    return urlparse(url).scheme in ("http", "https", "file")


# ---------------------------------------------------------------------------
# Capture
# ---------------------------------------------------------------------------

class Recorder:
    """Records the person's actions in a browser as steps, streamed through `emit` as `record` events."""

    steps_class: type[Steps] = Steps
    world, binding, describe, finish = WORLD, BINDING, DESCRIBE_JS, ""

    def __init__(self, ctx: Any, emit: Callable[[dict], None]):
        self.ctx, self.emit = ctx, emit
        self.pages: list[Any] = []
        self.sessions: dict[Any, Any] = {}
        self.frames: dict[str, tuple[Any, Any]] = {}    # a frame from another site's CDP target -> (its tab, its session)
        self.listening: list[tuple[Any, str, Any]] = []    # what this recording listens to on each tab, taken off at stop
        self.on = False
        self.held = False                   # paused by the person (Steps.paused follows, in report order)
        self.before: list[Any] = []         # the tabs open when the person paused
        self.switching = asyncio.Lock()
        # A binding of this recording's own. A document recorded before keeps that recording's script (its world
        # outlives the session that made it), and a binding of the same name would wake it: every press would be
        # reported twice.
        self.binding = f"{type(self).binding}_{''.join(random.choices(string.ascii_lowercase + string.digits, k=8))}"
        self.script = capture_js(self.describe, self.finish, self.binding)
        self.steps = self.steps_class(lambda op: self.emit({"event": "record", **op}))
        self.loop = asyncio.get_event_loop()
        self.firefox = is_firefox(ctx)
        self.ended = False                  # stopped: Firefox's readers end
        self.polling: set = set()           # Firefox: the frames whose reports are being read
        self.tasks: set = set()
        self.poll_js = "(() => { const p = window[" + json.dumps(self.binding + "_poll") + "]; return typeof p === 'function' ? p() : 'none'; })()"

    def now(self) -> float:
        return self.loop.time()

    async def start(self) -> dict:
        if self.on:
            return {"recording": True}
        self.pages = [p for p in self.ctx.pages if not p.is_closed()]
        for page in self.pages:             # one that fails leaves this off, so the next start tries them all again
            await self.attach(page)
        self.ctx.on("page", self.on_page)
        self.on = True
        # The tab the person is on, which need not be the newest: the steps start there.
        current = await _front(self.ctx, self.pages) if self.pages else None
        self.steps.tab = self.pages.index(current) if current in self.pages else max(0, len(self.pages) - 1)
        if current and recordable(current.url):
            self.steps.add("goto", url=literal(current.url))     # so the flow can be replayed from a fresh browser
        return {"recording": True, "url": current.url if current else None}

    async def stop(self) -> dict:
        self.on = False
        self.ended = True
        try:
            self.ctx.remove_listener("page", self.on_page)
        except Exception:
            pass
        if self.firefox:
            await self.ff_stop()
        for cdp in list(self.sessions.values()) + [cdp for _p, cdp in self.frames.values()]:
            if cdp is None:
                continue
            try:
                await cdp.detach()                       # takes the binding and the per-document script with it
            except Exception:
                pass
        self.sessions.clear()
        self.frames.clear()
        for page, event, handler in self.listening:
            try:
                page.remove_listener(event, handler)
            except Exception:
                pass
        self.listening.clear()
        return {"recording": False, "steps": len(self.steps.steps)}

    async def front(self) -> Any:
        live = [p for p in self.pages if not p.is_closed()]
        return await _front(self.ctx, live) if live else None

    async def pause(self, on: bool) -> dict:
        """Pauses (`on`) or resumes the recording. While paused, nothing the person does becomes a step; resumed,
        steps go on after the last one, from the tab and page in front then."""
        async with self.switching:          # a quick pause and resume reach the steps in the order they were asked
            if self.on and on != self.held:
                self.held = on
                page = await self.front()
                live = [p for p in self.pages if not p.is_closed()]
                ev: dict = {"t": "pause" if on else "resume", "url": page.url if page else None}
                if on:
                    self.before = live
                else:
                    ev.update(count=len(self.before), closed=[i for i, p in enumerate(self.before) if p not in live],
                              opened=[p.url for p in live if p not in self.before])
                self.report(ev, self.index(page) if page else self.steps.tab)
        return {"recording": self.on, "paused": self.held}

    def index(self, page: Any) -> int:
        live = [p for p in self.pages if not p.is_closed()]
        return live.index(page) if page in live else 0

    async def attach(self, page: Any) -> None:
        if page in self.sessions:           # attached by an earlier start that didn't finish: once is enough
            return
        if self.firefox:
            await self.ff_attach(page)
            return
        cdp = await self.ctx.new_cdp_session(page)
        self.sessions[page] = cdp
        cdp.on("Runtime.bindingCalled", lambda ev: ev.get("name") == self.binding and self.on and self.take(page, ev.get("payload")))
        self.watch(page, cdp)
        await self.inject(cdp)
        await self.bind(page)
        for frame in page.frames[1:]:                    # frames from other sites already open
            await self.frame(page, frame)

    async def inject(self, cdp: Any) -> None:
        """The capture script in every document the session `cdp` reaches, open now or to come."""
        await cdp.send("Page.enable")                    # needed for the per-document script to apply
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", {"source": self.script, "worldName": self.world})
        tree = await cdp.send("Page.getFrameTree")
        stack = [tree["frameTree"]]
        while stack:                                     # the documents already open
            node = stack.pop()
            stack.extend(node.get("childFrames") or [])
            try:
                w = await cdp.send("Page.createIsolatedWorld", {"frameId": node["frame"]["id"], "worldName": self.world})
                await cdp.send("Runtime.evaluate", {"expression": self.script, "contextId": w["executionContextId"]})
            except Exception:
                pass

    async def frame(self, page: Any, frame: Any) -> None:
        """A frame of tab `page`. One from another site (a payment form, a sign-in box) runs in a process of its own,
        which the tab's session doesn't reach: it gets a session, script and binding of its own, and what is done in
        it is reported as from the tab, found by the frame as in any other. One in the tab's process has no session
        of its own, and the tab's covers it."""
        if page not in self.sessions or frame.is_detached():
            return
        try:
            cdp = await self.ctx.new_cdp_session(frame)
        except Exception:
            return
        try:
            target = (await cdp.send("Target.getTargetInfo"))["targetInfo"]["targetId"]
        except Exception:
            target = None
        if target is None or target in self.frames or page not in self.sessions:
            try:                                          # one this recording already has, or the tab is gone
                await cdp.detach()
            except Exception:
                pass
            return
        self.frames[target] = (page, cdp)
        cdp.on("Runtime.bindingCalled", lambda ev: ev.get("name") == self.binding and self.on and self.take(page, ev.get("payload")))
        cdp.on("Page.domContentEventFired", lambda _ev: asyncio.ensure_future(self.bind_in(cdp)))   # a new document is a new world
        try:
            await self.inject(cdp)
            await self.bind_in(cdp)
        except Exception:
            pass

    def take(self, page: Any, payload: Any) -> None:
        """A report the page's script sent."""
        try:
            report = json.loads(payload)
        except (ValueError, TypeError):
            return
        if not isinstance(report, dict):
            return
        if report.get("t") == "asked":
            self.asked(page, report)
            return
        self.report(report, self.index(page))

    def asked(self, page: Any, report: dict) -> None:
        """Firefox: the page in tab `page` asked to go somewhere (see `firefox_js`). The Adaptive Recorder uses it."""

    # ---- Firefox: the capture script in Playwright's sandbox of each frame, read by a waiting call ----

    async def ff_attach(self, page: Any) -> None:
        self.sessions[page] = None
        self.listen(page, "close", lambda _p: self.on_close(page))
        # Each frame is read by one reader, which follows it from document to document and puts the script in each.
        self.listen(page, "frameattached", lambda f: self.ff_read(page, f))
        self.listen(page, "framenavigated", lambda f: self.ff_read(page, f))
        self.follow(page, None)
        await asyncio.gather(*(self.ff_install(f) for f in page.frames))     # the documents open now, before anything is done
        for f in page.frames:
            self.ff_read(page, f)

    async def ff_install(self, frame: Any) -> bool:
        if self.ended:
            return False                     # stopped: a document Stop has cleared stays clear
        try:
            await asyncio.wait_for(frame.evaluate(firefox_js(self.binding, self.script)), 5)
            return True
        except Exception:
            return False

    def ff_read(self, page: Any, frame: Any) -> None:
        if self.ended or frame in self.polling or page.is_closed() or len(self.polling) >= 60 * max(1, len(self.pages)):
            return
        self.polling.add(frame)
        task = asyncio.ensure_future(self.ff_loop(page, frame))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def ff_loop(self, page: Any, frame: Any) -> None:
        """Reads one frame's reports for as long as the recording and the frame last."""
        async def take(got: list) -> None:
            for payload in got:
                if self.on:
                    self.take(page, payload)
        try:
            await read_frame(frame, self.poll_js, lambda: self.ff_install(frame), lambda: not self.ended and not page.is_closed(), take)
        finally:
            self.polling.discard(frame)

    async def ff_stop(self) -> None:
        stop = "(() => { const s = window[" + json.dumps(self.binding + "_stop") + "]; if (typeof s === 'function') s(); })()"
        frames = [f for p in self.pages if not p.is_closed() for f in p.frames if not f.is_detached()]
        # The readers end first, so none puts the script in a document after Stop took it out (a page that was
        # going to another address as Stop came). A read still waiting in the page is answered by the stop.
        tasks = list(self.tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.gather(*(asyncio.wait_for(f.evaluate(stop), 2) for f in frames), return_exceptions=True)
        self.polling.clear()

    def report(self, ev: dict, tab: int) -> None:
        """Something that happened, from tab number `tab`, handed on in the order it happened."""
        self.steps.feed(ev, self.now(), tab)

    def listen(self, page: Any, event: str, handler: Any) -> None:
        page.on(event, handler)
        self.listening.append((page, event, handler))

    def watch(self, page: Any, cdp: Any) -> None:
        """The tab's own events the recording follows. Set up before the tab's CDP events are turned on."""
        self.listen(page, "domcontentloaded", lambda _p: asyncio.ensure_future(self.bind(page)))   # a new document is a new world
        self.listen(page, "close", lambda _p: self.on_close(page))
        # A frame that goes to another site moves to a process of its own (its own CDP target).
        self.listen(page, "framenavigated", lambda f: f != page.main_frame and asyncio.ensure_future(self.frame(page, f)))
        self.follow(page, cdp)

    def follow(self, page: Any, cdp: Any) -> None:
        """Where the tab goes."""
        self.listen(page, "framenavigated", lambda f: self.on and f == page.main_frame and recordable(f.url)
                    and asyncio.ensure_future(self.navigated(page, f.url)))

    async def navigated(self, page: Any, url: str) -> None:
        """A tab went to an address. In a tab the person isn't on, that is the page's own doing (a refresh, a
        redirect), not a step; in one they are looking at, they went there (and so switched to it)."""
        tab = self.index(page)
        front = tab == self.steps.tab or await _showing(self.ctx, page)
        if front and self.on:
            self.report({"t": "nav", "url": url, "front": tab != self.steps.tab}, tab)

    async def bind(self, page: Any) -> None:
        cdp = self.sessions.get(page)
        if cdp:
            await self.bind_in(cdp)

    async def bind_in(self, cdp: Any) -> None:
        try:
            await cdp.send("Runtime.addBinding", {"name": self.binding, "executionContextName": self.world})
        except Exception:
            pass

    def on_page(self, page: Any) -> None:
        if not self.on:
            return
        self.pages.append(page)
        asyncio.ensure_future(self.opened(page))

    async def opened(self, page: Any) -> None:
        """A new tab. Whether the page opened it (a link to a new tab, a popup) or the person did (⌘T, the + button)
        is what the browser says of its opener."""
        try:
            opener: bool | None = await page.opener() is not None
        except Exception:
            opener = None
        if not self.on or page not in self.pages:
            return
        self.report({"t": "tab_open", "tab": self.index(page), "url": page.url, "opener": opener}, self.steps.tab)
        await self.attach(page)

    def on_close(self, page: Any) -> None:
        if not self.on or page not in self.pages:
            return
        closed = [p for p in self.pages if p is page or not p.is_closed()].index(page)    # which tab it was
        self.pages.remove(page)
        self.sessions.pop(page, None)
        for target, (p, _cdp) in list(self.frames.items()):
            if p is page:
                del self.frames[target]
        live = [p for p in self.pages if not p.is_closed()]
        self.report({"t": "tab_close", "tab": max(0, len(live) - 1), "closed": closed}, self.steps.tab)


# ---------------------------------------------------------------------------
# Picking one element
# ---------------------------------------------------------------------------

HIGHLIGHT = {"showInfo": False, "contentColor": {"r": 226, "g": 187, "b": 107, "a": 0.35}, "borderColor": {"r": 226, "g": 187, "b": 107, "a": 0.9}}


# What a pick returns when no other `function` is given: how a flow finds the element (`this`) again.
DESCRIBE_FN = "function() { const el = this.nodeType === 1 ? this : this.parentElement; return (" + DESCRIBE_JS + ")(el).target; }"


async def pick(ctx: Any, page: Any, timeout: float = 120.0, *, function: str | None = None, arg: Any = None, image: bool = False,
               front: bool = True) -> dict | None:
    """Lets the person click one element in `page` and returns how a flow can find it. The highlight is the
    browser's own inspect mode, drawn outside the page; the click it takes never reaches the page.
    `function` (a `function(arg)` called with the element as `this`, in our world) describes it another way.
    `image`: a picture of the element instead (picture.py's spec), cut from the browser's own capture of the window.
    A frame from another site runs in a process of its own, which the tab's session doesn't reach: it gets inspect
    mode through a session of its own, or a press there would go to the frame and pick nothing."""
    cdp = await ctx.new_cdp_session(page)
    chosen: asyncio.Future = asyncio.get_event_loop().create_future()
    sessions: list[tuple[Any, Any]] = [(cdp, None)]
    for frame in page.frames[1:]:
        try:
            sessions.append((await ctx.new_cdp_session(frame), frame))    # one in the tab's own process has none
        except Exception:
            pass
    for s, frame in sessions:
        s.on("Overlay.inspectNodeRequested", lambda ev, s=s, frame=frame: chosen.done() or chosen.set_result((s, frame, ev.get("backendNodeId"))))
    try:
        for s, _frame in sessions:
            try:
                await s.send("DOM.enable")
                await s.send("Overlay.enable")
                await s.send("Overlay.setInspectMode", {"mode": "searchForNode", "highlightConfig": HIGHLIGHT})
            except Exception:
                if s is cdp:
                    raise
        if front:
            await page.bring_to_front()
        try:
            s, frame, node = await asyncio.wait_for(chosen, timeout)
        except asyncio.TimeoutError:
            return None
        for one, _frame in sessions:
            try:
                await one.send("Overlay.setInspectMode", {"mode": "none", "highlightConfig": HIGHLIGHT})
            except Exception:
                pass
        if image:
            return await _picture_of(s, node, cdp, frame)
        described = await s.send("DOM.describeNode", {"backendNodeId": node})
        frame_id = described["node"].get("frameId") or (await s.send("Page.getFrameTree"))["frameTree"]["frame"]["id"]
        world = await s.send("Page.createIsolatedWorld", {"frameId": frame_id, "worldName": WORLD})
        obj = await s.send("DOM.resolveNode", {"backendNodeId": node, "executionContextId": world["executionContextId"]})
        got = await s.send("Runtime.callFunctionOn", {
            "objectId": obj["object"]["objectId"], "returnByValue": True, "arguments": [{"value": arg}],
            "functionDeclaration": function or DESCRIBE_FN})
        if got.get("exceptionDetails"):
            raise RuntimeError(((got["exceptionDetails"].get("exception") or {}).get("description") or "script error").splitlines()[0])
        value = (got.get("result") or {}).get("value")
        # A button named "{{ total }}" is found by that text, as when it is recorded: not worked out as an expression.
        return literal(value) if function is None else value
    finally:
        for s, _frame in sessions:
            try:
                await s.send("Overlay.setInspectMode", {"mode": "none", "highlightConfig": HIGHLIGHT})
            except Exception:
                pass
            try:
                await s.detach()
            except Exception:
                pass


async def _picture_of(cdp: Any, node: int, window: Any = None, frame: Any = None) -> dict:
    """A picture of a picked element as the window shows it (after the inspect highlight is gone). `cdp` is the
    session the element was picked through; one in a frame from another site (`frame`) measures it within that
    frame, which is then placed in the window, and the window is captured through the tab's session (`window`)."""
    import picture

    model = (await cdp.send("DOM.getBoxModel", {"backendNodeId": node}))["model"]
    xs, ys = model["border"][0::2], model["border"][1::2]
    box = {"x": min(xs), "y": min(ys), "width": max(xs) - min(xs), "height": max(ys) - min(ys)}
    if frame is not None:
        dx, dy = await _frame_offset(frame)
        box["x"], box["y"] = box["x"] + dx, box["y"] + dy
    await cdp.send("Overlay.hideHighlight")
    await asyncio.sleep(0.15)               # let the window repaint without the highlight
    window = window or cdp
    view_w, _view_h = await _window_size(window)
    shot = await picture.capture(None, window)
    return await asyncio.to_thread(picture.crop, shot, view_w, box)


async def _window_size(cdp: Any) -> tuple[float, float]:
    """The window's size in CSS pixels with its scroll bars, which is what the browser's capture of it covers (a
    viewport's clientWidth leaves out a classic scroll bar, and the scale would be off by its width). Asked from
    our own world."""
    tree = await cdp.send("Page.getFrameTree")
    world = await cdp.send("Page.createIsolatedWorld", {"frameId": tree["frameTree"]["frame"]["id"], "worldName": WORLD})
    got = await cdp.send("Runtime.evaluate", {"expression": "[innerWidth, innerHeight]", "contextId": world["executionContextId"], "returnByValue": True})
    w, h = (got.get("result") or {}).get("value") or (0, 0)
    return float(w), float(h)


# ---------------------------------------------------------------------------
# Trying a step's element before a run
# ---------------------------------------------------------------------------

FOUND = {"color": {"r": 91, "g": 103, "b": 241, "a": 0.22}, "outlineColor": {"r": 91, "g": 103, "b": 241, "a": 0.95}}
_outlines: set = set()


async def _showing(ctx: Any, page: Any) -> bool:
    """Whether a tab's page is the one showing in its window. Asked from a script world of our own (Firefox:
    Playwright's sandbox, which is apart from the page there; never so on a Chromium engine)."""
    if is_firefox(ctx):
        try:
            return await asyncio.wait_for(page.evaluate("document.visibilityState"), 2) == "visible"
        except Exception:
            return False
    cdp = None
    try:
        cdp = await ctx.new_cdp_session(page)
        tree = await cdp.send("Page.getFrameTree")
        world = await cdp.send("Page.createIsolatedWorld", {"frameId": tree["frameTree"]["frame"]["id"], "worldName": WORLD})
        got = await cdp.send("Runtime.evaluate", {"expression": "document.visibilityState", "contextId": world["executionContextId"], "returnByValue": True})
        return (got.get("result") or {}).get("value") == "visible"
    except Exception:
        return False
    finally:
        if cdp is not None:
            try:
                await cdp.detach()
            except Exception:
                pass


async def _front(ctx: Any, pages: list) -> Any:
    """The tab the person has in front: the one whose page is showing, or the newest when none says it is."""
    for page in reversed(pages):
        if await _showing(ctx, page):
            return page
    return pages[-1]


async def _outline(ctx: Any, page: Any, box: dict, seconds: float) -> None:
    """Outlines a place on the page for a while. The browser draws it, as it does for its own inspector: the page
    gets no element and no event for it. Firefox has no such outline (one in the page would be the page's to see),
    so there it is left out."""
    if is_firefox(ctx):
        return
    cdp = None
    try:
        cdp = await ctx.new_cdp_session(page)
        await cdp.send("DOM.enable")
        await cdp.send("Overlay.enable")
        await cdp.send("Overlay.highlightRect", {"x": int(box["x"]), "y": int(box["y"]), "width": max(1, round(box["width"])), "height": max(1, round(box["height"])), **FOUND})
        await asyncio.sleep(seconds)
        await cdp.send("Overlay.hideHighlight")
    except Exception:
        pass
    finally:
        if cdp is not None:
            try:
                await cdp.detach()
            except Exception:
                pass


def _has_variable(v: Any) -> bool:
    if isinstance(v, str):
        return "{{" in v
    if isinstance(v, dict):
        return any(_has_variable(x) for x in v.values())
    return isinstance(v, list) and any(_has_variable(x) for x in v)


async def find(ctx: Any, target: Any, show: float = 6.0) -> dict:
    """Looks for a step's element the way a run would, in the tab the person has in front, and outlines it there for
    a few seconds. Nothing is pressed or typed. Returns {"found", "matches", "hidden", "way", "ways", "title", "url"}
    ("way" is which way of finding it worked, from 1), or {"found": False, "reason"}."""
    import dom as domlib

    pages = [p for p in ctx.pages if not p.is_closed()]
    if not pages:
        return {"found": False, "reason": "no_page"}
    if _has_variable(target):
        return {"found": False, "reason": "variable"}
    page = await _front(ctx, pages)
    t = domlib.normalize(target)
    about = {"title": await page.title(), "url": page.url, "ways": len(t.get("by") or [])}
    pictures = domlib.pictures(t)
    loc, info = None, {}
    if len(pictures) < len(t.get("by") or []):
        try:
            loc, info = await domlib.resolve(page, target)
        except ValueError:
            return {"found": False, "reason": "empty", **about}
    elif not pictures:
        return {"found": False, "reason": "empty", **about}
    if loc is None and pictures:
        return await _find_picture(ctx, page, t, show, about)
    if loc is None:
        return {"found": False, **about}
    hidden = bool(info.get("hidden"))
    if not hidden:
        try:
            await domlib.RAW["scroll_into_view_if_needed"](loc, timeout=1500)
            box = await domlib.RAW["bounding_box"](loc)
        except Exception:
            box = None
        if box:
            task = asyncio.ensure_future(_outline(ctx, page, box, show))
            _outlines.add(task)
            task.add_done_callback(_outlines.discard)
    return {"found": True, "matches": int(info.get("matches") or 1), "hidden": hidden, "way": int(info.get("used") or 0) + 1, **about}


async def _find_picture(ctx: Any, page: Any, t: dict, show: float, about: dict) -> dict:
    """Test for a target's pictures: every place each one matches in the window, a small copy of the window to show
    them on (so the person can choose which one a run uses), and the chosen one outlined in the browser."""
    import dom as domlib
    import picture

    cdp = None
    try:
        cdp = await ctx.new_cdp_session(page)
    except Exception:
        pass                                 # Firefox: Playwright's screenshot instead
    try:
        if cdp is not None:
            view = await _window_size(cdp)
        else:
            size = await page.evaluate("[innerWidth, innerHeight]")
            view = (float(size[0]), float(size[1]))
        shot = await picture.capture(page, cdp)
    finally:
        if cdp is not None:
            try:
                await cdp.detach()
            except Exception:
                pass
    seen = {"shot": await asyncio.to_thread(picture.preview, shot, *view), "view": list(view), "picture": True}
    ways = t.get("by") or []
    for spec in domlib.pictures(t):
        way = next(i for i, c in enumerate(ways) if isinstance(c, dict) and c.get("image") is spec) + 1
        try:
            hits = await asyncio.to_thread(picture.look, shot, view[0], view[1], spec)
        except ValueError as e:
            return {"found": False, "reason": "picture", "message": str(e), **about}
        if not hits:
            continue
        n = max(1, int(spec.get("nth") or 1))
        boxes = [[round(h["x"], 1), round(h["y"], 1), h["width"], h["height"]] for h in hits]
        if n > len(hits):
            return {"found": False, "reason": "nth", "matches": len(hits), "chosen": n, "boxes": boxes, "way": way, **seen, **about}
        task = asyncio.ensure_future(_outline(ctx, page, hits[n - 1], show))
        _outlines.add(task)
        task.add_done_callback(_outlines.discard)
        return {"found": True, "matches": len(hits), "chosen": n, "boxes": boxes, "way": way, "hidden": False, **seen, **about}
    return {"found": False, **seen, **about}


async def pick_any(ctx: Any, timeout: float = 120.0, *, function: str | None = None, arg: Any = None, image: bool = False) -> dict | None:
    """Pick in whichever tab the person clicks. In Firefox the pick runs in Playwright's sandbox of each frame
    (`_ff_pick`), with no highlight under the pointer."""
    pages = [p for p in ctx.pages if not p.is_closed()]
    if not pages:
        return None
    if is_firefox(ctx):
        return await _ff_pick(ctx, pages, timeout, function=function, arg=arg, image=image)
    # Every tab can be picked in; only the one the person has in front is brought forward (each in turn would leave
    # whichever came last in front).
    shown = await _front(ctx, pages) or pages[-1]
    tasks = [asyncio.ensure_future(pick(ctx, p, timeout, function=function, arg=arg, image=image, front=p is shown)) for p in pages]
    try:
        pending = set(tasks)
        while pending:
            done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                if not t.cancelled() and t.exception() is None:
                    return t.result()        # what was picked, or None when the time ran out
            # The tabs that finished failed (closed, or went to another page): the others can still be picked in.
        failed = [t.exception() for t in tasks if not t.cancelled() and t.exception() is not None]
        if failed:
            raise failed[0]
        return None
    finally:
        for t in tasks:
            t.cancel()


# ---------------------------------------------------------------------------
# Picking a place in the window
# ---------------------------------------------------------------------------

POINT_WORLD = "masq-point"

# Runs in our own world in each frame of the tab (nothing is added to the page). Reports where the pointer is, in
# CSS pixels of the whole window, and when the person chose: `keys` waits for Shift with ⌘ (or Ctrl) held, `click`
# for a press, which never reaches the page. A frame from another site gets no script: while picking, the pointer
# passes through it (pointer-events: none, put back after) to the document around it. Should one still take the
# pointer, it is reported as unknown rather than left where it was last seen. In Firefox it runs in Playwright's
# sandbox of each frame instead (`_ff_pick_point`), and the frame from another site is passed through the same way.
POINT_JS = r"""(binding, mode) => {
  if (globalThis.__masqPoint) globalThis.__masqPoint.stop(true);
  const offset = () => {
    let x = 0, y = 0, w = window;
    try {
      while (w !== w.top) {
        const f = w.frameElement, r = f.getBoundingClientRect();
        x += r.left + f.clientLeft; y += r.top + f.clientTop; w = w.parent;
      }
    } catch (e) { return null; }
    return [x, y];
  };
  // Each report says when it was made: in Firefox each frame's reports are read on their own, and may arrive out of turn.
  const send = (o) => { const f = globalThis[binding]; if (typeof f === "function") { o.ms = performance.timeOrigin + performance.now(); f(JSON.stringify(o)); } };
  const where = (e) => { const o = offset(); return o ? [e.clientX + o[0], e.clientY + o[1]] : null; };
  let down = false, ending = false, done = false;
  const on = [];
  const listen = (type, fn) => { addEventListener(type, fn, true); on.push([type, fn]); };
  // While picking, the pointer passes through a frame this script can't reach into (one from another site) to this
  // document, which says where it is and keeps the press from reaching the frame. Each gets its own pointer-events
  // back after.
  const shut = new Map();
  const frameish = (el) => el && el.nodeType === 1 && (el.tagName === "IFRAME" || el.tagName === "FRAME");
  const shield = (f) => {
    if (done || !frameish(f) || shut.has(f)) return shut.has(f);
    let inside = false;
    try { inside = !!f.contentDocument; } catch (x) {}
    if (inside) return false;
    try {
      shut.set(f, [f.style.getPropertyValue("pointer-events"), f.style.getPropertyPriority("pointer-events"), f.hasAttribute("style")]);
      f.style.setProperty("pointer-events", "none", "important");
      return true;
    } catch (x) { shut.delete(f); return false; }
  };
  const later = (f) => { if (frameish(f)) { shield(f); f.addEventListener("load", () => shield(f), { once: true }); } };
  const scan = (root) => { if (root.querySelectorAll) for (const f of root.querySelectorAll("iframe, frame")) later(f); };
  scan(document);
  const added = new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) { later(n); scan(n); } });
  added.observe(document, { childList: true, subtree: true });
  const off = () => {
    done = true;
    for (const [t, fn] of on) removeEventListener(t, fn, true); on.length = 0;
    added.disconnect();
    for (const [f, [value, priority, had]] of shut) {
      try {
        if (value) f.style.setProperty("pointer-events", value, priority); else f.style.removeProperty("pointer-events");
        if (!had && !f.getAttribute("style")) f.removeAttribute("style");
      } catch (x) {}
    }
    shut.clear();
    delete globalThis.__masqPoint;
  };
  listen("mousemove", (e) => send({ t: "move", at: where(e) }));
  listen("mouseover", (e) => {
    const el = (e.composedPath && e.composedPath()[0]) || e.target;
    // One shielded only now (added in a shadow tree, say) gives the pointer back to this document from here on.
    if (frameish(el) && !shield(el)) {
      let inside = false;
      try { inside = !!el.contentDocument; } catch (x) {}
      if (!inside) send({ t: "move", at: null });
    }
  });
  if (mode === "keys") {
    listen("keydown", (e) => { if (e.shiftKey && (e.metaKey || e.ctrlKey)) send({ t: "key" }); });
  } else {
    const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    listen("pointerdown", (e) => { swallow(e); if (!down) { down = true; send({ t: "pick", at: where(e) }); } });
    for (const t of ["mousedown", "pointerup", "mouseup", "auxclick", "contextmenu", "dblclick"]) listen(t, swallow);
    listen("click", (e) => { swallow(e); down = false; if (ending) off(); });
  }
  globalThis.__masqPoint = {
    // The press that chose the place still has its click to come: that is swallowed too before letting go.
    stop(now) { ending = true; if (now || !down) off(); else setTimeout(off, 1500); },
  };
}"""


async def pick_point(ctx: Any, mode: str = "click", timeout: float = 120.0) -> dict | None:
    """Lets the person point at a place in the tab in front: they hover it and press Shift with ⌘ (Ctrl off a Mac)
    when `mode` is `keys`, or click it when `mode` is `click` (the click never reaches the page). Returns `x`, `y`
    in CSS pixels of the page area (what a step's place in the window means), or None if the time ran out."""
    pages = [p for p in ctx.pages if not p.is_closed()]
    if not pages:
        return None
    page = await _front(ctx, pages)
    if is_firefox(ctx):
        return await _ff_pick_point(page, mode, timeout)
    cdp = await ctx.new_cdp_session(page)
    name = "masqPoint_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
    chosen: asyncio.Future = asyncio.get_event_loop().create_future()
    last: dict = {"at": None, "seen": False}

    def called(ev: dict) -> None:
        if ev.get("name") != name or chosen.done():
            return
        try:
            msg = json.loads(ev.get("payload") or "")
        except ValueError:
            return
        if msg.get("t") == "move":
            last["at"], last["seen"] = msg.get("at"), True
        elif msg.get("t") == "pick":
            chosen.set_result(msg.get("at"))
        elif msg.get("t") == "key":
            chosen.set_result(last["at"] if last["seen"] else "unmoved")
    cdp.on("Runtime.bindingCalled", called)
    worlds: list[int] = []
    try:
        tree = await cdp.send("Page.getFrameTree")
        stack = [tree["frameTree"]]
        while stack:
            node = stack.pop()
            stack.extend(node.get("childFrames") or [])
            try:
                w = await cdp.send("Page.createIsolatedWorld", {"frameId": node["frame"]["id"], "worldName": POINT_WORLD})
                worlds.append(w["executionContextId"])
            except Exception:
                pass                         # a frame from another site: the script says so when the pointer is there
        await cdp.send("Runtime.addBinding", {"name": name, "executionContextName": POINT_WORLD})
        for ctx_id in worlds:
            await cdp.send("Runtime.evaluate", {"expression": f"({POINT_JS})({json.dumps(name)}, {json.dumps(mode)})", "contextId": ctx_id})
        await page.bring_to_front()
        try:
            at = await asyncio.wait_for(chosen, timeout)
        except asyncio.TimeoutError:
            return None
        x, y = _place(at)
        task = asyncio.ensure_future(_outline(ctx, page, {"x": x - 6, "y": y - 6, "width": 12, "height": 12}, 2.5))
        _outlines.add(task)
        task.add_done_callback(_outlines.discard)
        return {"x": x, "y": y}
    finally:
        for ctx_id in worlds:
            try:
                await cdp.send("Runtime.evaluate", {"expression": "globalThis.__masqPoint && globalThis.__masqPoint.stop(false)", "contextId": ctx_id})
            except Exception:
                pass
        try:
            await cdp.detach()
        except Exception:
            pass


def _place(at: Any) -> tuple[int, int]:
    """The place a pick reported, in whole CSS pixels, or why there is none."""
    if at == "unmoved":
        raise RuntimeError("Masq didn't see the pointer over the page yet. Move it over the place, then press the keys again.")
    if not at:
        raise RuntimeError("The pointer was over a part of the page from another site, where Masq can't read it. Choose a place outside it.")
    return round(float(at[0])), round(float(at[1]))


# ---------------------------------------------------------------------------
# Picking in Firefox
# ---------------------------------------------------------------------------
# Firefox has no CDP, so no inspect mode and no bindings. A pick's script runs in Playwright's sandbox of every frame,
# as a recording's capture does (`firefox_js`): the page can't see its globals or listeners there. Its reports wait in
# a queue in that sandbox and are read by a call that answers as soon as there is one. Nothing is added to the page's
# DOM, so there is no highlight under the pointer (the browser draws none for us there).

def _ff_queue_js(name: str, script: str) -> str:
    """The pick script `script` in a frame's sandbox, with what it reports through: `send(o)` (or `<name>(json)`)
    queues a report until `<name>_poll()` takes them, at once if there are some, else the moment one comes.
    `<name>_stop()` ends the pick there: each function the script put in `ending` runs (its listeners come off), the
    names go and a poll waiting answers null. Once in a document is enough."""
    return r"""(() => {
  const NAME = """ + json.dumps(name) + r""";
  if (typeof globalThis[NAME + '_poll'] === 'function') return;
  const box = { q: [], wake: null }, ending = [];
  const put = (s) => { if (box.q.length < 2000) box.q.push(s); if (box.wake) { const w = box.wake; box.wake = null; w(box.q.splice(0)); } };
  const send = (o) => put(JSON.stringify(o));
  globalThis[NAME] = put;
  globalThis[NAME + '_poll'] = () => new Promise((r) => { if (box.wake) box.wake([]); if (box.q.length) r(box.q.splice(0)); else box.wake = r; });
  globalThis[NAME + '_stop'] = () => {
    for (const f of ending.splice(0)) { try { f(); } catch (x) {} }
    delete globalThis[NAME]; delete globalThis[NAME + '_poll']; delete globalThis[NAME + '_stop'];
    const w = box.wake; box.wake = null; if (w) w(null);
  };
  """ + script + r""";
})()"""


# Firefox's pick of an element, in each frame's sandbox. The press that picks is swallowed before the page has it (as
# POINT_JS does), and so is the rest of it: the click it ends in comes after the pick is over, so the listeners stay a
# moment for it. The element is described there, at once: `fn` is called with it as `this` and `arg`, as the
# Chromium pick does; `image` reports its box instead, in CSS pixels of the frame, with where the frame is in the
# window when this frame can say (one from another site can't: `off` is null).
PICK_FF_JS = r"""(send, ending, fn, arg, image) => {
  const offset = () => {
    let x = 0, y = 0, w = window;
    try {
      while (w !== w.top) {
        const f = w.frameElement, r = f.getBoundingClientRect();
        x += r.left + f.clientLeft; y += r.top + f.clientTop; w = w.parent;
      }
    } catch (e) { return null; }
    return [x, y];
  };
  const on = [];
  let picked = false, down = false, stopping = false;
  const listen = (type, f) => { addEventListener(type, f, true); on.push([type, f]); };
  const off = () => { for (const [t, f] of on) removeEventListener(t, f, true); on.length = 0; };
  const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  listen("pointerdown", (e) => {
    swallow(e);
    if (picked) return;
    picked = down = true;
    const p = e.composedPath && e.composedPath()[0];
    let el = p && p.nodeType === 1 ? p : e.target;
    if (el && el.nodeType !== 1) el = el.parentElement;
    if (!el) { send({ t: "pick", error: "Nothing to pick there." }); return; }
    if (image) {
      const r = el.getBoundingClientRect();
      send({ t: "pick", box: [r.left, r.top, r.width, r.height], off: offset() });
      return;
    }
    // Describing a password field marks it (DESCRIBE_JS's __masqSecrets): only for as long as this pick, unless a
    // recording here keeps it.
    const had = "__masqSecrets" in globalThis;
    try { send({ t: "pick", value: fn.call(el, arg) }); }
    catch (x) { send({ t: "pick", error: String(x && x.message ? (x.name || "Error") + ": " + x.message : x) }); }
    finally { if (!had) delete globalThis.__masqSecrets; }
  });
  for (const t of ["mousedown", "pointerup", "mouseup", "auxclick", "contextmenu", "dblclick"]) listen(t, swallow);
  listen("click", (e) => { swallow(e); down = false; if (stopping) off(); });
  ending.push(() => { stopping = true; if (!down) off(); else setTimeout(off, 1500); });
}"""


class _Sandboxes:
    """For Firefox: a pick's script in the sandbox of every frame of `pages` (frames that come later too, and the
    next document of each), and a reader per frame handing its reports to `report(page, frame, report)`. `close()`
    takes it all away: listeners off, names gone, any waiting read answered."""

    def __init__(self, pages: list, script: Callable[[str], str], report: Callable[[Any, Any, dict], None]):
        self.name = "masqPick_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
        self.js = _ff_queue_js(self.name, script(self.name))
        self.poll_js = "(() => { const p = globalThis[" + json.dumps(self.name + "_poll") + "]; return typeof p === 'function' ? p() : 'none'; })()"
        self.stop_js = "(() => { const s = globalThis[" + json.dumps(self.name + "_stop") + "]; if (typeof s === 'function') s(); })()"
        self.pages, self.report = pages, report
        self.ended = False
        self.reading: set = set()
        self.tasks: set = set()
        self.listening: list[tuple[Any, str, Any]] = []

    async def open(self) -> None:
        for page in self.pages:
            for event in ("frameattached", "framenavigated"):
                handler = (lambda f, page=page: self.read(page, f))
                page.on(event, handler)
                self.listening.append((page, event, handler))
        await asyncio.gather(*(self.install(f) for p in self.pages for f in p.frames))
        for page in self.pages:
            for f in page.frames:
                self.read(page, f)

    async def install(self, frame: Any) -> bool:
        if self.ended:
            return False
        try:
            await asyncio.wait_for(frame.evaluate(self.js), 5)
            return True
        except Exception:
            return False

    def read(self, page: Any, frame: Any) -> None:
        if self.ended or frame in self.reading or page.is_closed():
            return
        self.reading.add(frame)
        task = asyncio.ensure_future(self.loop(page, frame))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def loop(self, page: Any, frame: Any) -> None:
        """Reads one frame's reports for as long as the pick and the frame last (as `Recorder.ff_loop`)."""
        async def take(got: list) -> None:
            for payload in got:
                try:
                    msg = json.loads(payload)
                except (ValueError, TypeError):
                    continue
                if isinstance(msg, dict) and not self.ended:
                    self.report(page, frame, msg)
        try:
            await read_frame(frame, self.poll_js, lambda: self.install(frame), lambda: not self.ended and not page.is_closed(), take)
        finally:
            self.reading.discard(frame)

    async def close(self) -> None:
        self.ended = True
        for page, event, handler in self.listening:
            try:
                page.remove_listener(event, handler)
            except Exception:
                pass
        self.listening.clear()
        # The readers end first, so none puts the script in a document after it was taken out of it. A read still
        # waiting in the page is answered by the stop.
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*list(self.tasks), return_exceptions=True)
        frames = [f for p in self.pages if not p.is_closed() for f in p.frames if not f.is_detached()]
        await asyncio.gather(*(asyncio.wait_for(f.evaluate(self.stop_js), 2) for f in frames), return_exceptions=True)


async def _ff_pick(ctx: Any, pages: list, timeout: float, *, function: str | None, arg: Any, image: bool) -> dict | None:
    """`pick_any` in Firefox: the person clicks an element in any tab (in any frame, one from another site too)."""
    chosen: asyncio.Future = asyncio.get_event_loop().create_future()

    def got(page: Any, frame: Any, msg: dict) -> None:
        if msg.get("t") == "pick" and not chosen.done():
            chosen.set_result((page, frame, msg))

    shown = await _front(ctx, pages)
    picks = _Sandboxes(pages, lambda _name: f"({PICK_FF_JS})(send, ending, ({function or DESCRIBE_FN}), {json.dumps(arg)}, {json.dumps(image)})", got)
    try:
        await picks.open()
        try:
            await shown.bring_to_front()
        except Exception:
            pass
        try:
            page, frame, msg = await asyncio.wait_for(chosen, timeout)
        except asyncio.TimeoutError:
            return None
    finally:
        await picks.close()
    if msg.get("error"):
        raise RuntimeError(str(msg["error"]).splitlines()[0])
    if image:
        return await _ff_picture_of(page, frame, msg)
    value = msg.get("value")
    # A button named "{{ total }}" is found by that text, as when it is recorded: not worked out as an expression.
    return literal(value) if function is None else value


async def _frame_offset(frame: Any) -> tuple[float, float]:
    """Where a frame's page area is in the window, in CSS pixels: its frame elements' places, each asked in the
    sandbox of the frame around it (which reaches a frame from another site's element, where the frame's own script
    can't)."""
    x = y = 0.0
    while frame.parent_frame is not None:
        el = await frame.frame_element()
        try:
            at = await el.evaluate("(f) => { const r = f.getBoundingClientRect(); return [r.left + f.clientLeft, r.top + f.clientTop]; }")
        finally:
            try:
                await el.dispose()
            except Exception:
                pass
        x, y = x + float(at[0]), y + float(at[1])
        frame = frame.parent_frame
    return x, y


async def _ff_picture_of(page: Any, frame: Any, msg: dict) -> dict:
    """A picture of an element picked in Firefox, cut from Playwright's capture of the window (as Test looks for
    pictures there: `_find_picture`)."""
    import picture

    left, top, width, height = (float(v) for v in msg["box"])
    off = msg.get("off") or await _frame_offset(frame)
    box = {"x": left + float(off[0]), "y": top + float(off[1]), "width": width, "height": height}
    await asyncio.sleep(0.15)               # let the window show the page as it is after the press
    size = await page.evaluate("[innerWidth, innerHeight]")
    shot = await picture.capture(page, None)
    return await asyncio.to_thread(picture.crop, shot, float(size[0]), box)


async def _ff_pick_point(page: Any, mode: str, timeout: float) -> dict | None:
    """`pick_point` in Firefox: POINT_JS in the sandbox of each frame of the tab in front."""
    reports: asyncio.Queue = asyncio.Queue()
    picks = _Sandboxes([page], lambda name: f"({POINT_JS})({json.dumps(name)}, {json.dumps(mode)}); "
                       "ending.push(() => { if (globalThis.__masqPoint) globalThis.__masqPoint.stop(false); })",
                       lambda _page, _frame, msg: reports.put_nowait(msg))
    last: dict = {"at": None, "seen": False, "ms": float("-inf")}

    def moved(msg: dict) -> None:
        # Each frame's reports are read on their own, so the newest place is the one made last, not read last.
        ms = float(msg.get("ms") or 0)
        if ms >= last["ms"]:
            last.update(at=msg.get("at"), seen=True, ms=ms)

    async def chosen() -> Any:
        while True:
            msg = await reports.get()
            if msg.get("t") == "move":
                moved(msg)
            elif msg.get("t") == "pick":
                return msg.get("at")
            elif msg.get("t") == "key":
                # The keys may be read in one frame before the last moves in another: those come in a moment.
                await asyncio.sleep(0.1)
                while not reports.empty():
                    m = reports.get_nowait()
                    if m.get("t") == "move" and float(m.get("ms") or 0) <= float(msg.get("ms") or 0):
                        moved(m)
                return last["at"] if last["seen"] else "unmoved"

    try:
        await picks.open()
        try:
            await page.bring_to_front()
        except Exception:
            pass
        try:
            at = await asyncio.wait_for(chosen(), timeout)
        except asyncio.TimeoutError:
            return None
    finally:
        await picks.close()
    x, y = _place(at)
    return {"x": x, "y": y}
