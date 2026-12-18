"""A small local website for testing flows end to end: a login form, a list with paging and late content,
tabs, dialogs, downloads, uploads, a frame, shadow DOM, an overlay. It records whether the input it got
was real (`isTrusted`) so tests can assert on what a site would see."""
from __future__ import annotations

import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

STYLE = """<style>body{font:15px/1.5 -apple-system,Arial,sans-serif;margin:24px;max-width:860px}input,select,button,textarea{font:inherit;padding:6px 10px;margin:4px 0}
label{display:block;margin-top:10px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px 12px}.row{margin:14px 0}
#cover{position:fixed;inset:0;background:rgba(0,0,0,.5);display:grid;place-items:center;color:#fff;font-size:22px}
nav.menu{position:relative;display:inline-block}nav.menu .sub{display:none;position:absolute;top:100%;left:0;background:#fff;border:1px solid #999;width:160px}
nav.menu:hover .sub{display:block}nav.menu .sub a{display:block;padding:8px 12px}
#box{width:120px;height:60px;background:#dde;display:grid;place-items:center;user-select:none;touch-action:none;position:relative}
#bin{width:200px;height:110px;border:2px dashed #393;display:grid;place-items:center;margin-left:320px}</style>
<script>window.seen = []; window.pageOnly = 42; const note = (k, e) => { window.seen.push(k + ':' + (e.isTrusted ? 'real' : 'fake')); const el = document.getElementById('seen'); if (el) el.textContent = window.seen.join(' '); };
for (const t of ['click','input','change','keydown','wheel','pointermove']) addEventListener(t, (e) => { if (t !== 'pointermove' && t !== 'wheel' && t !== 'keydown') note(t, e); else if (!e.isTrusted) note(t, e); }, true);
// ?spy: the page looks for anything of Masq's in its own world (globals by name) and says what it found on <html>.
if (location.search.includes('spy')) setInterval(() => { document.documentElement.dataset.spy = Object.getOwnPropertyNames(window).filter((n) => /masq/i.test(n)).join(',')
  + '|' + [typeof window.__masqRec, typeof window.__masqSecrets, typeof window.__masqKeys, typeof window.masqRecord, typeof window.masqAdapt].join(','); }, 50);</script>"""

LOGIN = STYLE + """<title>Sign in - Test Shop</title><h1>Sign in</h1>
<form id="f"><label for="email">Email</label><input id="email" name="email" type="email" placeholder="you@example.com">
<label for="pw">Password</label><input id="pw" name="pw" type="password">
<label for="country">Country</label><select id="country" name="country"><option value="">Choose…</option><option value="de">Germany</option><option value="in">India</option><option value="pt">Portugal</option><option value="es">Spain</option></select>
<div class="row"><input id="remember" type="checkbox"><label for="remember" style="display:inline">Remember me</label></div>
<button id="go" type="submit">Sign in</button> <span id="err" role="alert"></span></form><pre id="seen"></pre>
<script>document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault();
  const v = (id) => document.getElementById(id).value;
  if (!v('email').includes('@') || v('pw').length < 4) { document.getElementById('err').textContent = 'Check your email and password.'; return; }
  localStorage.setItem('user', v('email'));
  setTimeout(() => { location.href = '/shop?user=' + encodeURIComponent(v('email')) + '&country=' + v('country') + '&remember=' + (document.getElementById('remember').checked ? 1 : 0) + '&input=' + encodeURIComponent(window.seen.join(' ')); }, 250); });</script>"""

SHOP = STYLE + """<title>Shop - Test Shop</title><h1>Welcome, <span id="who"></span></h1>
<p>Country: <b id="where"></b> · Remembered: <b id="rem"></b></p><p id="how" hidden></p>
<div class="row"><label for="q">Search</label><input id="q" type="text" placeholder="Search products"> <span id="found"></span></div>
<table id="items"><thead><tr><th>Product</th><th>Price</th><th></th></tr></thead><tbody></tbody></table>
<div class="row"><button id="more">Load more</button> <a id="next" href="#">Next page</a> <span id="page">Page 1</span></div>
<div class="row">Basket: <b id="basket">0</b> items, total <b id="total">0</b></div>
<div class="row"><a id="terms" href="/terms" target="_blank">Terms (opens a tab)</a> · <a id="report" href="/download/report.csv" download>Download report</a>
 · <button id="ask">Empty basket</button> · <button id="name">Rename</button> <span id="answer"></span></div>
<div class="row"><nav class="menu" id="menu"><button type="button">Account</button><div class="sub"><a href="#" id="orders">Orders</a><a href="#" id="logout">Sign out</a></div></nav> <span id="picked"></span></div>
<div class="row"><input id="file" type="file"> <button id="pick">Choose a file…</button><input id="hidden-file" type="file" hidden> <span id="filename"></span></div>
<div class="row"><div id="box">Drag me</div><div id="bin">Drop here</div> <span id="dropped"></span></div>
<div class="row"><button id="late-btn">Show details later</button> <span id="late"></span> <button id="covered-btn">Covered for a moment</button> <span id="covered-out"></span></div>
<div class="row"><iframe id="pay" name="pay" src="/frame" width="420" height="90"></iframe></div>
<div class="row"><shop-badge id="badge"></shop-badge> <span id="badge-out"></span></div>
<div class="row"><button id="api">Check stock</button> <span id="stock"></span> <textarea id="note" placeholder="Leave a note"></textarea></div>
<pre id="seen"></pre><div style="height:1400px"></div><button id="deep">Far down button</button> <span id="deep-out"></span><div style="height:200px"></div>
<script>
const qs = new URLSearchParams(location.search); const $ = (s) => document.querySelector(s);
$('#who').textContent = qs.get('user') || 'guest'; $('#where').textContent = qs.get('country') || '-'; $('#rem').textContent = qs.get('remember') === '1' ? 'yes' : 'no';
if (qs.get('input')) { $('#how').hidden = false; $('#how').textContent = qs.get('input'); }
const all = [['Lamp', 30], ['Desk', 120], ['Chair', 85], ['Rug', 45], ['Shelf', 60], ['Clock', 25], ['Vase', 18], ['Mirror', 70], ['Stool', 35]];
let shown = 3, page = 1, basket = 0, total = 0;
const draw = () => { const f = $('#q').value.toLowerCase(); const rows = all.slice((page - 1) * 3, (page - 1) * 3 + shown).filter(([n]) => n.toLowerCase().includes(f));
  $('#items tbody').innerHTML = rows.map(([n, p]) => `<tr class="item"><td class="name">${n}</td><td class="price" data-price="${p}">$${p}</td><td><button class="add" data-name="${n}" data-price="${p}">Add ${n}</button></td></tr>`).join('');
  $('#found').textContent = rows.length + ' shown'; $('#page').textContent = 'Page ' + page; $('#next').hidden = page >= 3; };
draw(); $('#q').addEventListener('input', draw);
$('#items').addEventListener('click', (e) => { if (e.target.classList.contains('add')) { basket++; total += +e.target.dataset.price; $('#basket').textContent = basket; $('#total').textContent = total; e.target.disabled = true; e.target.textContent = 'Added'; } });
$('#more').addEventListener('click', () => { $('#more').disabled = true; setTimeout(() => { shown = 6; draw(); $('#more').disabled = false; }, 700); });
$('#next').addEventListener('click', (e) => { e.preventDefault(); page++; shown = 3; draw(); });
$('#ask').addEventListener('click', () => { $('#answer').textContent = confirm('Empty the basket?') ? 'emptied' : 'kept'; });
$('#name').addEventListener('click', () => { $('#answer').textContent = 'named ' + prompt('New name?', ''); });
for (const id of ['orders', 'logout']) $('#' + id).addEventListener('click', (e) => { e.preventDefault(); $('#picked').textContent = 'picked ' + id; });
$('#file').addEventListener('change', (e) => { $('#filename').textContent = 'got ' + [...e.target.files].map((f) => f.name + ':' + f.size).join(','); });
$('#pick').addEventListener('click', () => $('#hidden-file').click());
$('#hidden-file').addEventListener('change', (e) => { $('#filename').textContent = 'chose ' + e.target.files[0].name; });
let on = false, ox = 0, oy = 0; const box = $('#box');
box.addEventListener('pointerdown', (e) => { on = true; ox = e.clientX; oy = e.clientY; box.setPointerCapture(e.pointerId); });
box.addEventListener('pointermove', (e) => { if (on) { box.style.left = (e.clientX - ox) + 'px'; box.style.top = (e.clientY - oy) + 'px'; } });
box.addEventListener('pointerup', () => { on = false; const b = $('#bin').getBoundingClientRect(), c = box.getBoundingClientRect(); const mx = c.left + c.width / 2, my = c.top + c.height / 2;
  $('#dropped').textContent = mx > b.left && mx < b.right && my > b.top && my < b.bottom ? 'dropped in the bin' : 'missed'; });
$('#late-btn').addEventListener('click', () => setTimeout(() => { $('#late').innerHTML = '<b id="details">Details: 3 in stock</b>'; }, 900));
$('#covered-btn').addEventListener('click', () => { $('#covered-out').textContent = 'pressed'; });
if (qs.get('cover')) { const c = document.createElement('div'); c.id = 'cover'; c.textContent = 'Loading…'; document.body.appendChild(c); setTimeout(() => c.remove(), +qs.get('cover')); }
customElements.define('shop-badge', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<button id="inner" part="b">Badge button</button>';
  r.querySelector('button').addEventListener('click', (e) => { document.querySelector('#badge-out').textContent = 'badge ' + (e.isTrusted ? 'real' : 'fake'); }); } });
$('#api').addEventListener('click', async () => { const r = await fetch('/api/stock?item=lamp'); const j = await r.json(); $('#stock').textContent = 'stock ' + j.count; });
$('#deep').addEventListener('click', () => { $('#deep-out').textContent = 'reached'; });
addEventListener('message', (e) => { if (e.data && e.data.paid) $('#badge-out').textContent = 'paid ' + e.data.paid; });
</script>"""

FRAME = STYLE + """<title>Pay frame</title><input id="card" placeholder="Card number"> <button id="pay-btn">Pay now</button> <span id="paid"></span>
<script>document.getElementById('pay-btn').addEventListener('click', (e) => { document.getElementById('paid').textContent = 'paid ' + (e.isTrusted ? 'real' : 'fake') + ' ' + document.getElementById('card').value; parent.postMessage({ paid: document.getElementById('card').value }, '*'); });</script>"""

TERMS = STYLE + "<title>Terms - Test Shop</title><h1>Terms</h1><p id='body'>These are the terms.</p>"
LONG = STYLE + "<title>Long page</title><h1>Feed</h1><div id='feed'></div><script>let n = 0; const add = () => { for (let i = 0; i < 6; i++) { const p = document.createElement('p'); p.className = 'post'; p.style.height = '160px'; p.textContent = 'Post ' + (++n); if (n === 20) p.id = 'twenty'; document.getElementById('feed').appendChild(p); } };" \
       "add(); add(); addEventListener('scroll', () => { if (innerHeight + scrollY > document.documentElement.scrollHeight - 300 && n < 30) add(); });</script>"
# A page of a set height (?h=), which counts the wheel steps it gets while already at its bottom.
TALL = STYLE + """<title>Tall page</title><h1>Tall</h1><div id="fill"></div><p id="foot">The end</p><p>Wheel steps at the bottom: <b id="extra">0</b></p>
<script>document.getElementById('fill').style.height = (new URLSearchParams(location.search).get('h') || 2600) + 'px';
addEventListener('wheel', () => { if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) document.getElementById('extra').textContent = +document.getElementById('extra').textContent + 1; }, true);</script>"""
# A feed that loads six more posts a while after its bottom is reached, up to ?max= posts (without it, for ever).
FEED = STYLE + """<title>Feed</title><h1>Feed</h1><div id="feed"></div>
<script>let n = 0, busy = false; const max = +(new URLSearchParams(location.search).get('max') || 1e9);
const add = () => { for (let i = 0; i < 6; i++) { const p = document.createElement('p'); p.className = 'post'; p.style.height = '160px'; p.textContent = 'Post ' + (++n); document.getElementById('feed').appendChild(p); } };
add(); add();
addEventListener('scroll', () => { if (!busy && n < max && innerHeight + scrollY >= document.documentElement.scrollHeight - 2) { busy = true; setTimeout(() => { add(); busy = false; }, 1500); } });</script>"""
# Pages for the Browse step. What a visitor must never set off (an ad, a form, a basket) reports itself to the server.
_WORDS = ("A lamp turns electric current into light, and the way it does so has changed more than once since the first carbon filament glowed in a glass bulb. "
          "Early lamps wasted most of their energy as heat, which is why a room lit by them was warm in winter and unpleasant in summer. "
          "Later designs passed current through a gas, or through a small chip of semiconductor, and gave far more light for the same power. ")
_PIC = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='420' height='260'%3E%3Crect width='100%25' height='100%25' fill='%23cde'/%3E%3C/svg%3E"
_WATCH = """<pre id="log"></pre><script>
const log = (t) => { document.getElementById('log').textContent += t + ' '; if (/^[A-Z]+$/.test(t)) navigator.sendBeacon('/hit/' + t); };
document.addEventListener('selectionchange', () => { const s = String(getSelection()).trim(); if (s.length > 1) log('select:' + s.split(/\\s+/).length); });
addEventListener('contextmenu', (e) => log('menu:' + (e.isTrusted ? 'real' : 'fake') + ':' + (e.defaultPrevented ? 'shut' : 'open')), true);
addEventListener('click', (e) => log('click:' + e.target.localName), true);
let moves = 0, far = 0; addEventListener('pointermove', (e) => { if (e.isTrusted) document.body.dataset.moves = ++moves; }, true);
addEventListener('scroll', () => { far = Math.max(far, scrollY); document.body.dataset.far = Math.round(far); });
for (const a of document.querySelectorAll('.ad a, ins a, .sponsored a')) a.addEventListener('click', () => log('AD'));
for (const f of document.querySelectorAll('form')) f.addEventListener('submit', () => log('SUBMIT'));
for (const c of document.querySelectorAll('.buy')) c.addEventListener('click', () => log('CART'));
</script>"""
ARTICLE = STYLE + f"""<title>How lamps work - Test Blog</title>
<header><nav><a href="/long">Feed</a> · <a id="login" href="/login">Sign in</a> · <a href="/cart">Cart</a></nav></header>
<main><article><h1>How lamps work</h1><p>{_WORDS}</p><p>{_WORDS}</p>
<div class="ad"><a id="ad-link" href="/ad-click?from=box">Sponsored: the best lamp deals today, right here</a></div>
<p>{_WORDS} More is in <a id="related" href="/terms">the terms of the shop</a> and on <a id="away" href="https://example.org/elsewhere">another site</a>.</p>
<img id="pic" alt="A lamp" width="420" height="260" src="{_PIC}">
<details id="more"><summary>Read more about bulbs</summary><p>{_WORDS}</p></details>
<p>{_WORDS}</p><p>{_WORDS}</p>
<ins class="adsbygoogle" style="display:block;width:300px;height:120px;background:#eee"><a href="/ad-click?from=ins">Advertisement for lamps</a></ins>
<form id="news" action="/subscribe" method="post"><input type="email" name="email" placeholder="Email"> <button type="submit">Subscribe</button></form>
<button class="buy" type="button">Add to cart</button>
<p>{_WORDS}</p><p>{_WORDS}</p><p>{_WORDS}</p></article></main>
<script>addEventListener('DOMContentLoaded', () => {{ document.getElementById('more').addEventListener('toggle', () => log('toggle')); }});</script>""" + _WATCH
# A tool page whose own button (Run browser check) is far down: a Browse step presses it only when told to.
PROBE = STYLE + f"""<title>Browser check - Test Tools</title><h1>Browser check</h1><p>{_WORDS}</p><p>{_WORDS}</p><div style="height:1500px"></div>
<div class="row"><button class="buy" type="button">Add to cart</button> <button id="run" type="button">Run browser check</button> <b id="verdict">-</b></div>
<p>{_WORDS}</p><p>{_WORDS}</p>
<script>document.getElementById('run').addEventListener('click', (e) => {{ log('run:' + (e.isTrusted ? 'real' : 'fake')); document.getElementById('verdict').textContent = 'done'; }});</script>""" + _WATCH
# A newspaper's front page and its stories, and a search engine with its results: what warm-up browses.
PAPER = STYLE + f"""<title>The Daily Lamp</title>
<header><nav><a href="/long">Sections</a> · <a href="/login">Sign in</a> · <a href="/cart">Shop</a></nav></header>
<main><h1>The Daily Lamp</h1>
<div class="card"><a id="s1" href="/story?n=1">Why the old bulbs burned so hot, and what replaced them in every home</a><p>{_WORDS}</p></div>
<div class="ad"><a href="/ad-click?from=paper">Sponsored: lamps at half price, today only, click here</a></div>
<div class="card"><a id="s2" href="/story?n=2">A town switches its street lights to something new this winter</a><p>{_WORDS}</p></div>
<div class="card"><a id="s3" href="/story?n=3">The long history of the filament, from carbon to tungsten</a><p>{_WORDS}</p></div>
<div class="card"><a id="acct" href="/login?next=story">Sign in to read the subscribers' story</a> · <a id="blank" href="/terms" target="_blank">Terms in a new tab</a></div>
<div class="card"><a id="s4" href="/story?n=4">What a lumen is, and why the box now says it</a><p>{_WORDS}</p></div></main>""" + _WATCH
STORY = STYLE + f"""<title>A story - The Daily Lamp</title><header><nav><a href="/paper">Front page</a> · <a href="/login">Sign in</a></nav></header>
<main><article><h1>A story about lamps</h1><p>{_WORDS}</p><p>{_WORDS}</p>
<p>{_WORDS} Read also <a id="also" href="/story?n=9">the story of the street lights</a>.</p><p>{_WORDS}</p></article></main>""" + _WATCH
ENGINE = STYLE + """<title>Seek</title><h1>Seek</h1><form action="/engine/search"><input id="eq" name="q" aria-label="Search" autocomplete="off" style="width:420px"></form>"""
RESULTS = STYLE + """<title>Results - Seek</title><form action="/engine/search"><input id="eq" name="q" aria-label="Search" autocomplete="off" style="width:420px"></form>
<div class="ads"><a class="r" href="/ad-click?from=serp"><h3>Ad · Lamps for less, delivered tomorrow</h3></a></div>
<div id="res">
<p><a class="r" href="http://127.0.0.1:PORT/story?n=11"><h3>How lamps work, a long read</h3></a></p>
<p><a class="r" href="http://127.0.0.1:PORT/story?n=12"><h3>The lamp, from the first bulb to today</h3></a></p>
<p><a class="r" href="http://127.0.0.1:PORT/login"><h3>Sign in to Lamp Club</h3></a></p>
<p><a class="r" href="http://127.0.0.1:PORT/story?n=13"><h3>Lamps and the people who made them</h3></a></p>
<p><a class="r" href="http://127.0.0.1:PORT/guide.pdf"><h3>Lamp guide (PDF)</h3></a></p>
<p><a class="r" href="http://127.0.0.1:PORT/casino/lamps"><h3>Casino Lamp: free spins and slots</h3></a></p>
<p><a class="r" href="http://127.0.0.1:PORT/story?n=14"><h3>Ten facts about lamps you didn't know</h3></a></p></div>
<p><a id="next" href="/engine/search?q=more&page=2">Next</a></p>
<script>document.getElementById('eq').value = new URLSearchParams(location.search).get('q') || '';
for (const a of document.querySelectorAll('a.r')) a.href = a.getAttribute('href').replace('PORT', location.port);
// What a bot check can do: wrap built-ins and note calls from no script of this page's (Playwright's evaluate is one).
window.__foreign = [];
const spy = (proto, name, getter) => { const d = Object.getOwnPropertyDescriptor(proto, name), f = getter ? d.get : d.value;
  const wrapped = function (...args) { const stack = new Error().stack.split('\\n').slice(2).join(' | ');
    if (!stack.includes(location.pathname)) window.__foreign.push(name + ': ' + stack); return f.apply(this, args); };
  Object.defineProperty(proto, name, getter ? { ...d, get: wrapped } : { ...d, value: wrapped }); };
spy(Element.prototype, 'closest'); spy(Element.prototype, 'getBoundingClientRect'); spy(HTMLAnchorElement.prototype, 'href', true);
spy(HTMLElement.prototype, 'innerText', true);</script>"""
CALC = STYLE + """<title>Loan calculator - Test Tools</title><h1>Loan calculator</h1>
<div id="calc"><label for="amount">Amount</label><input id="amount" type="number" min="1000" max="100000" step="500" value="10000">
<label for="rate">Rate (%)</label><input id="rate" type="text" inputmode="decimal" value="7.5">
<label for="years">Years: <b id="yv">10</b></label><input id="years" type="range" min="1" max="30" value="10" style="width:320px">
<div class="row"><button id="go" type="button">Calculate</button> Total: <b id="result">-</b></div></div>
<h2>Basket</h2><label for="qty">Quantity</label><input id="qty" name="qty" type="number" value="1">
<form id="contact" action="/contact" method="post"><h2>Contact us</h2><input id="mail" name="email" type="email" placeholder="Email">
<input id="age" name="age" type="number" placeholder="Age"><textarea id="msg" name="msg"></textarea> <button type="submit">Send</button></form>
<script>const v = (id) => document.getElementById(id).value;
document.getElementById('years').addEventListener('input', () => { document.getElementById('yv').textContent = v('years'); });
document.getElementById('go').addEventListener('click', (e) => { document.getElementById('result').textContent = Math.round(v('amount') * (1 + v('rate') / 100 * v('years')));
  log('calc:' + v('amount') + ':' + v('rate') + ':' + v('years') + ':' + (e.isTrusted ? 'real' : 'fake')); });</script>""" + _WATCH
STORE = STYLE + """<title>Store - Test Shop</title><header><nav><a href="/cart">Cart (0)</a> · <a href="/checkout">Checkout</a> · <a href="/login">Sign in</a></nav></header>
<main><h1>Lamps</h1><div style="display:grid;grid-template-columns:repeat(3,240px);gap:18px">""" + "".join(
    f'<div class="product"><a class="card" href="/product?id={i}"><img alt="Lamp {i}" width="200" height="140" src="{_PIC}"><br>Lamp {i}</a><br><button class="buy" type="button">Add to cart</button></div>' for i in range(1, 7)) + f"""
<div class="product sponsored"><a href="/ad-click?from=store"><img alt="Sponsored" width="200" height="140" src="{_PIC}"><br>Sponsored lamp</a></div></div>
<p>{_WORDS}</p><p>{_WORDS}</p></main>""" + _WATCH
PRODUCT = STYLE + f"""<title>Lamp - Test Shop</title><main><h1>A lamp</h1><img id="main" alt="The lamp" width="420" height="300" src="{_PIC}">
<div>{''.join(f'<img class="thumb" alt="View {i}" width="140" height="100" src="{_PIC}"> ' for i in range(1, 4))}</div>
<p>{_WORDS}</p><p>{_WORDS}</p><button class="buy" type="button">Buy now</button> <a href="/store">Back to the store</a> · <a href="/checkout">Checkout</a></main>""" + _WATCH
# A page whose cookie banner shows a moment after it does.
CONSENT = STYLE + """<title>News - Test Site</title><h1>News</h1><p>Some text to read.</p><p id="state">undecided</p>
<script>setTimeout(() => { const d = document.createElement('div'); d.id = 'cookie-banner'; d.className = 'cookie-consent';
  d.style.cssText = 'position:fixed;left:0;right:0;bottom:0;padding:16px;background:#223;color:#fff';
  d.innerHTML = 'We use cookies. <button id="no">Reject all</button> <button id="settings">Settings</button> <button id="yes">Accept all</button>';
  d.addEventListener('click', (e) => { if (e.target.id) { document.getElementById('state').textContent = (e.target.id === 'yes' ? 'accepted ' : 'other ') + (e.isTrusted ? 'real' : 'fake'); d.remove(); } });
  document.body.appendChild(d); }, 600);</script>"""
# An article whose newsletter pop-up comes up over it a moment after it shows: with a × button outside the sign-up
# form, or (?esc) with none at all, closed only by Escape. Its Subscribe must never be pressed.
POPUP = STYLE + f"""<title>Reading - Test Blog</title><main><article><h1>How lamps work</h1>{"".join(f"<p>{_WORDS}</p>" for _ in range(24))}</article></main>
<p id="state">none</p>""" + _WATCH + """<script>setTimeout(() => { const esc = location.search.includes('esc') || location.search.includes('signup');
  const d = document.createElement('div'); d.className = 'newsletter-overlay';
  d.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:grid;place-items:center;z-index:99';
  d.innerHTML = '<div class="nl-box" style="background:#fff;padding:28px;width:420px;position:relative">'
    + (esc ? '' : '<button class="modal__close" aria-label="Close" style="position:absolute;top:6px;right:8px;border:0;background:none;font-size:22px">×</button>')
    + (location.search.includes('signup') ? '<button class="cta" data-dismiss="modal">Yes, subscribe me</button>' : '')
    + '<h2>Get our newsletter</h2><p>The best stories every morning.</p><form action="/subscribe" method="post"><input type="email" name="email" placeholder="Email"> <button type="submit">Subscribe</button></form></div>';
  const shut = (how) => { document.getElementById('state').textContent = how; d.remove(); };
  d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); log('SUBMIT'); });
  d.querySelector('.cta')?.addEventListener('click', () => { log('SIGNUP'); shut('signed up'); });
  if (!esc) d.querySelector('.modal__close').addEventListener('click', (e) => shut('closed ' + (e.isTrusted ? 'real' : 'fake')));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && d.isConnected) shut('escaped ' + (e.isTrusted ? 'real' : 'fake')); });
  document.body.appendChild(d); }, 1200);</script>"""
# A bot check that never passes by itself.
WALL = "<title>Attention Required!</title><h1>Sorry, you have been blocked</h1>"
CHECK = "<title>Just a moment...</title><h1>Checking your browser</h1><script>setTimeout(() => { document.title = 'Passed'; document.querySelector('h1').textContent = 'Welcome back'; }, 600);</script>"

# A shop listing over three pages (Next link), each card leading to the item's own page; an endless list; robots.txt.
_PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000" "1f15c4890000000d49444154789c6360f8cf00000301010018dd8db40000000049454e44ae426082")
_NAMES = ["Lamp", "Desk", "Chair", "Shelf", "Rug", "Clock", "Mirror", "Vase", "Stool"]


def catalog_page(n: int) -> str:
    cards = "".join(f'''<li class="card product-x9f3k2"><a class="title" href="/item/{i}"><h3>{_NAMES[i - 1]}</h3></a><img src="/img/{i}.png" alt="{_NAMES[i - 1]}">
<span class="price">{"$1,{:03d}.50".format(i * 10) if i % 2 else f"€{i * 7},99"}</span><span class="tag">{"sale" if i % 3 == 0 else ""}</span></li>''' for i in range(n * 3 - 2, n * 3 + 1))
    nav = f'<a id="next" class="next" href="/catalog?page={n + 1}">Next</a>' if n < 3 else '<span id="next" class="next disabled" aria-disabled="true">Next</span>'
    return STYLE + f"""<title>Catalog page {n} - Test Shop</title><meta name="description" content="Every product, page {n}.">
<header><nav><a href="/">Home</a> <a href="/private/admin">Admin</a></nav></header><main><h1>Catalog</h1><ul id="grid">{cards}</ul>{nav}</main>"""


def item_page(i: int) -> str:
    name = _NAMES[(i - 1) % len(_NAMES)]
    return STYLE + f"""<title>{name} - Test Shop</title><meta name="description" content="A fine {name.lower()}."><meta property="og:image" content="/img/{i}.png">
<script type="application/ld+json">{{"@type": "Product", "name": "{name}", "sku": "SKU-{i}"}}</script>
<main><article><h1>{name}</h1><p class="about">Made by hand. Write to <a href="mailto:shop{i}@example.com">shop{i}@example.com</a> or call +1 415 555 01{i:02d}.</p>
<table class="specs"><tr><th>Weight</th><td>{i} kg</td></tr><tr><th>Stock</th><td id="stock">{i * 4}</td></tr></table><p><a href="/catalog?page=1">Back to the catalog</a></p></article></main>"""


ENDLESS = STYLE + """<title>Endless</title><h1>Endless</h1><div id="list"></div><button id="more">Load more</button>
<script>let n = 0; const add = () => { for (let i = 0; i < 10 && n < 30; i++) { const d = document.createElement('div'); d.className = 'post'; d.style.height = '90px'; d.innerHTML = '<b class="t">Post ' + (++n) + '</b>'; document.getElementById('list').appendChild(d); }
  if (n >= 30) document.getElementById('more').remove(); }; add(); document.getElementById('more').addEventListener('click', () => setTimeout(add, 300));</script>"""
ROBOTS = "User-agent: *\nDisallow: /private\n"

# Click and hold: a hold-to-confirm button (looks pressed at once, says Confirmed after 1.2 s held), a plain button
# and a pad at a fixed place. #log lists each press with its click count and each release with how long it was held.
HOLD = STYLE + """<title>Hold - Test Site</title><h1>Hold</h1><button id="confirm" style="width:170px">Hold to confirm</button> <button id="plain">Hold me</button>
<div id="pad" style="position:fixed;left:400px;top:300px;width:160px;height:90px;background:#ddd">Pad</div><p id="log"></p>
<script>const log = [], put = () => { document.querySelector('#log').textContent = log.join(' '); }; let downAt = 0, timer = null;
for (const el of document.querySelectorAll('button, #pad')) {
  el.addEventListener('mousedown', (e) => { downAt = performance.now(); log.push(el.id + ':down' + e.detail + (e.isTrusted ? '' : ':fake')); put();
    if (el.id === 'confirm') { el.classList.add('pressing'); timer = setTimeout(() => { el.textContent = 'Confirmed'; }, 1200); } });
  el.addEventListener('mouseup', (e) => { log.push(el.id + ':up' + e.detail + ':' + Math.round(performance.now() - downAt)); clearTimeout(timer); el.classList.remove('pressing'); put(); });
  el.addEventListener('dblclick', () => { log.push(el.id + ':dbl'); put(); }); }</script>"""
# The same page behind a "Press & Hold" bot check box that goes away by itself after 0.6 s (the person dealt with it).
PX_HOLD = HOLD + """<div id="px-captcha"><button>Press &amp; Hold</button></div><script>setTimeout(() => document.querySelector('#px-captcha').remove(), 600);</script>"""

# Pictures: three badges that look the same (b1, b2 in the top row, b3 below) and a green one (b4); nothing names
# them for a locator to find. #log lists each mouse event per badge, a click with where on the badge it landed.
PICS = STYLE + """<title>Pictures - Test Site</title><style>.badge{position:absolute;width:110px;height:44px;border-radius:9px;background:#5b67f1;color:#fff;
font:bold 17px/44px Arial,sans-serif;text-align:center;user-select:none}.badge i{position:absolute;left:8px;top:8px;width:10px;height:28px;background:#ffd24a;border-radius:3px}
.badge.green{background:#1fa97a}</style><h1>Pictures</h1>
<div class="badge" id="b1" style="left:60px;top:140px"><i></i>GO</div><div class="badge" id="b2" style="left:360px;top:146px"><i></i>GO</div>
<div class="badge" id="b3" style="left:60px;top:330px"><i></i>GO</div><div class="badge green" id="b4" style="left:360px;top:330px"><i></i>GO</div>
<p id="log" style="position:absolute;top:420px"></p>
<script>const log = [], put = () => { document.querySelector('#log').textContent = log.join(' '); }; let downAt = 0;
for (const el of document.querySelectorAll('.badge')) {
  for (const ev of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'mouseover']) el.addEventListener(ev, (e) => {
    if (ev === 'contextmenu') e.preventDefault();
    if (ev === 'mousedown') downAt = performance.now();
    const at = ev === 'click' ? '@' + (e.offsetX / el.offsetWidth).toFixed(2) + ',' + (e.offsetY / el.offsetHeight).toFixed(2) : ev === 'mouseup' ? ':' + Math.round(performance.now() - downAt) : '';
    if (ev !== 'mouseover' || log[log.length - 1] !== el.id + ':mouseover') log.push(el.id + ':' + ev + at + (e.isTrusted ? '' : ':fake')); put(); }); }</script>"""

# The same badges far down a long page, and inside a panel with its own scroll bar, for pictures that have to be
# scrolled to (World.find's Seek). The panel sits at the left edge, away from where the pointer scrolls the page.
PICS_FAR = STYLE + """<title>Far pictures - Test Site</title><style>.badge{position:absolute;width:110px;height:44px;border-radius:9px;background:#5b67f1;color:#fff;
font:bold 17px/44px Arial,sans-serif;text-align:center;user-select:none}.badge i{position:absolute;left:8px;top:8px;width:10px;height:28px;background:#ffd24a;border-radius:3px}
.badge.green{background:#1fa97a}#panel{position:absolute;left:8px;top:1150px;width:240px;height:260px;overflow:auto;border:1px solid #ccc}</style>
<h1>Far pictures</h1><div style="height:2300px"></div>
<div class="badge" id="top" style="left:360px;top:200px"><i></i>GO</div>
<div class="badge green" id="far" style="left:360px;top:1900px"><i></i>GO</div>
<div id="panel"><div style="position:relative;height:1400px"><div class="badge green" id="inpanel" style="left:60px;top:900px"><i></i>GO</div></div></div>
<p id="log" style="position:absolute;top:60px;left:360px"></p>
<script>const log = [], put = () => { document.querySelector('#log').textContent = log.join(' '); };
for (const el of document.querySelectorAll('.badge')) el.addEventListener('click', (e) => { log.push(el.id + ':click' + (e.isTrusted ? '' : ':fake')); put(); });</script>"""

# Every way a page can move by itself or after a press, for the recorders to tell apart (test_adaptive.py).
NAV = STYLE + """<title>Moves - Test Site</title><h1>Moves</h1><p><a id="link" href="/terms">Terms by link</a> · <a id="frag" href="#part">Down by link</a>
 · <a id="pop" href="/terms" target="_blank">Terms in a new tab</a></p>
<form id="gf" action="/terms"><input id="q" name="q" aria-label="Search"> <button id="gsub">Search</button></form>
<p><button id="js" onclick="location.href='/terms'">Terms by script</button> <button id="soon" onclick="setTimeout(() => { location.href = '/terms'; }, 5000)">Terms in 5 seconds</button>
 <button id="push" onclick="history.pushState({}, '', '/nav?tab=2')">Next tab</button> <button id="replace" onclick="history.replaceState({}, '', location.pathname + '?x=' + Math.random().toString(16).slice(2))">Rewrite</button>
 <button id="hback" onclick="history.back()">Back by script</button> <button id="reload" onclick="location.reload()">Reload by script</button></p>
<input id="live" aria-label="Live search" oninput="history.replaceState({}, '', '/nav?live=' + encodeURIComponent(this.value))"><p id="part">Part</p>"""
REFRESH = STYLE + "<title>Refresh - Test Site</title><meta http-equiv='refresh' content='1;url=/terms'><h1>Moving on</h1>"
# A bot-check stand-in shaped like Cloudflare's: a 403 page that rewrites its address with one token, moves on with another
# that sets the pass cookie, and the real page then takes the token back out. Its title is not a bot-check title on purpose:
# a run would stop on one for the person (World.landed).
GUARD_CHECK = STYLE + """<title>One moment - Test Site</title><h1>Checking</h1><script>const t = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
history.replaceState(null, '', '/guard?__cf_chl_rt_tk=' + t()); setTimeout(() => { location.href = '/guard?__cf_chl_tk=' + t(); }, 300);</script>"""
GUARD = STYLE + """<title>Guarded - Test Site</title><h1>Past the check</h1><button id="enter">Enter</button> <span id="entered"></span>
<script>if (location.search.includes('__cf_chl')) history.replaceState(null, '', '/guard');
document.getElementById('enter').onclick = () => { document.getElementById('entered').textContent = 'in'; };</script>"""


def vary_page(n: int) -> str:
    """Rows that look alike, with made-up ids and classes and a new order on each load (`n`), a counter in a button, and
    a field whose id is half made up. The press says which row it was in."""
    import secrets
    names = ["Lamp", "Desk", "Chair"]
    names = names[n % 3:] + names[:n % 3]
    tag = lambda: secrets.token_hex(4)
    field = "email-" + tag()
    rows ="".join(f'<tr class="css-{tag()}"><td>{nm}</td><td>{10 * (i + 3)} EUR</td><td><button id="b-{tag()}{i}" class="sc-{tag()}" onclick="pick(\'{nm}\')">Add to cart</button></td></tr>'
                   for i, nm in enumerate(names))
    return STYLE + f"""<title>Rows - Test Site</title><h1>Rows</h1><button id="c{tag()}" onclick="pick('cart')">Cart ({n % 7 + 1})</button>
<label for="{field}">Email</label><input id="{field}" name="email" type="email">
<table class="t-{tag()}">{rows}</table><p>Picked: <b id="picked"></b></p><script>const pick = (s) => {{ document.getElementById('picked').textContent = s; }};</script>"""


# What a recorder has to get right: a name drawn in capitals, a password shown as text, a field with suggestions,
# a button that sends a code, a dialog that isn't about cookies and one that is, look-alikes at the top of a shadow
# tree, a frame with no address of its own.
REC = STYLE + """<title>Recorder - Test Site</title><h1>Recorder</h1>
<button id="caps" style="text-transform:uppercase">Save draft</button> <span id="count">0</span>
<div class="row"><input id="secret" type="password" aria-label="Secret"> <button id="eye" type="button">Show</button></div>
<div class="row"><input id="city" type="text" placeholder="City"></div>
<div class="row"><input id="send" type="submit" value="Send verification code"></div>
<div role="dialog" id="confirm"><p>Delete this draft?</p><button id="yes">OK</button></div>
<div role="dialog" id="notice"><p>We use cookies to remember your basket.</p><button id="fine">OK</button></div>
<div id="host" class="row"></div>
<iframe id="inner" srcdoc="<button id='in'>Inside</button>" style="width:200px;height:60px"></iframe>
<script>document.getElementById('caps').onclick = () => { const c = document.getElementById('count'); c.textContent = +c.textContent + 1; };
document.getElementById('eye').onclick = () => { const p = document.getElementById('secret'); p.type = p.type === 'password' ? 'text' : 'password'; };
document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<button>One</button> <button>Two</button>';</script>"""

# More for the recorders: a field that empties itself when an entry is committed (tags, by Enter or a comma), a
# multi-line text box that isn't a textarea, a message box that sends on Enter, and a card moved by the browser's own drag and drop (which ends with no
# mouseup or click in the page).
REC_MORE = STYLE + """<title>Recorder, more - Test Site</title><h1>More</h1>
<div class="row"><input id="tag" placeholder="Add a tag"> <span id="tags"></span></div>
<div class="row"><div id="story" contenteditable="true" aria-label="Story" style="border:1px solid #999;min-height:60px;width:300px"></div></div>
<div class="row"><textarea id="chat" aria-label="Message"></textarea> <span id="sent"></span></div>
<div class="row" style="display:flex;gap:120px"><div id="card" draggable="true" style="width:100px;height:50px;background:#dde">Card</div>
<div id="lane" style="width:200px;height:110px;border:2px dashed #393">Lane <span id="moved"></span></div></div>
<script>const tags = [], tag = document.getElementById('tag');
const commit = () => { const v = tag.value.replace(/,/g, '').trim(); if (v) tags.push(v); tag.value = ''; document.getElementById('tags').textContent = tags.join('|'); };
tag.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
tag.addEventListener('input', () => { if (tag.value.includes(',')) commit(); });
const chat = document.getElementById('chat'), sent = [];       // Enter sends, Shift+Enter starts a line
chat.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sent.push(chat.value); chat.value = ''; document.getElementById('sent').textContent = sent.join('|'); } });
const card = document.getElementById('card'), lane = document.getElementById('lane');
card.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'card'));
lane.addEventListener('dragover', (e) => e.preventDefault());
lane.addEventListener('drop', (e) => { e.preventDefault(); document.getElementById('moved').textContent = 'moved ' + (e.isTrusted ? 'real' : 'fake'); });</script>"""

# Hovers and scrolls for the recorder: a menu its style opens, one a script adds a moment after the pointer arrives,
# a panel with its own scroll bar, and a page long enough to scroll. `#picked` lists what was pressed.
REC_HOVER = STYLE + """<title>Recorder, hover and scroll - Test Site</title><h1>Hover and scroll</h1>
<div class="row"><nav class="menu" id="menu"><button type="button">Account</button><div class="sub"><a href="#" id="orders">Orders</a><a href="#" id="logout">Sign out</a></div></nav></div>
<div class="row" id="shelf" style="padding:6px 0 40px 300px"><button type="button" id="more">More</button><div id="later" style="min-height:44px"></div></div>
<p>Picked: <b id="picked"></b></p>
<div id="panel" style="height:160px;width:320px;overflow:auto;border:1px solid #999"><div style="height:1400px">Top of the list</div><button type="button" id="deep">Deep</button></div>
<div style="height:2400px"></div><button type="button" id="foot">Foot</button>
<script>const pick = (t) => { document.getElementById('picked').textContent += t + ' '; };
document.getElementById('menu').addEventListener('click', (e) => { if (e.target.id) { e.preventDefault(); pick(e.target.id); } });
let timer = null; const more = document.getElementById('more'), later = document.getElementById('later');
more.addEventListener('mouseenter', () => { timer = setTimeout(() => { if (later.firstChild) return;
  const a = document.createElement('a'); a.href = '#'; a.id = 'gift'; a.textContent = 'Gift cards'; a.style.cssText = 'display:inline-block;padding:10px 24px';
  a.onclick = (e) => { e.preventDefault(); pick('gift'); }; later.appendChild(a); }, 250); });
document.getElementById('shelf').addEventListener('mouseleave', () => { clearTimeout(timer); later.innerHTML = ''; });
for (const id of ['deep', 'foot']) document.getElementById(id).onclick = () => pick(id);</script>"""

# A frame from another site: the page on 127.0.0.1 shows one from localhost (and the other way round), which the
# browser runs in a process of its own. `cross` is the address of the other site.
def cross_page(cross: str) -> str:
    return STYLE + f"""<title>Cross-site frame - Test Site</title><h1>Checkout</h1><button id="here">Here</button> <span id="hits">0</span>
<div class="row"><iframe id="xpay" name="xpay" src="{cross}/frame" width="420" height="120"></iframe></div>
<script>document.getElementById('here').onclick = () => {{ const h = document.getElementById('hits'); h.textContent = +h.textContent + 1; }};</script>"""


# The browser's own drag and drop (draggable="true"), as a board and a list use it: cards moved between lanes (onto a
# lane, or onto a card to go before it) and files put in another order. `#log` lists the drag events the page got and
# whether each was real; a drop also notes whether a mouseup or click came after it (a real drag gives neither).
DND = STYLE + """<title>Board - Test Site</title><h1>Board</h1>
<style>.lanes{display:flex;gap:36px}.lane{width:180px;min-height:170px;border:2px dashed #999;padding:6px}.lane h2{font-size:15px;margin:0 0 6px}
.card{background:#dde;padding:10px;margin:6px 0;cursor:grab}#files li{background:#eef;width:220px;padding:8px;margin:4px 0;list-style:none;cursor:grab}</style>
<div class="lanes"><section class="lane" id="todo"><h2>To do</h2><div class="card" draggable="true" id="c1">Write report</div><div class="card" draggable="true" id="c2">Call Ana</div></section>
<section class="lane" id="doing"><h2>Doing</h2><div class="card" draggable="true" id="c3">Fix bug</div></section>
<section class="lane" id="done"><h2>Done</h2></section></div>
<h2>Files</h2><ul id="files"><li draggable="true">a.txt</li><li draggable="true">b.txt</li><li draggable="true">c.txt</li><li draggable="true">d.txt</li></ul>
<p>Board: <b id="state"></b></p><p>Files: <b id="order"></b></p><p>Events: <span id="log"></span></p>
<script>const log = [], say = (t) => { if (log[log.length - 1] !== t) log.push(t); document.getElementById('log').textContent = log.join(' '); };
for (const t of ['dragstart', 'drop', 'dragend', 'mouseup', 'click']) addEventListener(t, (e) => say(t + ':' + (e.isTrusted ? 'real' : 'fake')), true);
const show = () => { document.getElementById('state').textContent = [...document.querySelectorAll('.lane')].map((l) => l.id + '=' + [...l.querySelectorAll('.card')].map((c) => c.textContent).join('|')).join(' ');
  document.getElementById('order').textContent = [...document.querySelectorAll('#files li')].map((li) => li.textContent).join(' '); };
let moving = null;
document.addEventListener('dragstart', (e) => { moving = e.target.closest('.card, #files li'); if (!moving) return;
  e.dataTransfer.setData('text/plain', moving.textContent); e.dataTransfer.effectAllowed = 'move'; });
document.addEventListener('dragend', () => { moving = null; });
for (const lane of document.querySelectorAll('.lane')) {
  lane.addEventListener('dragover', (e) => { if (moving && moving.classList.contains('card')) e.preventDefault(); });
  lane.addEventListener('drop', (e) => { e.preventDefault(); if (!moving || !moving.classList.contains('card')) return;
    const before = e.target.closest('.card'); if (before && before !== moving) lane.insertBefore(moving, before); else if (!before) lane.appendChild(moving); show(); });
}
const files = document.getElementById('files');
files.addEventListener('dragover', (e) => { if (moving && moving.localName === 'li' && e.target.closest('li')) e.preventDefault(); });
files.addEventListener('drop', (e) => { e.preventDefault(); const onto = e.target.closest('li'); if (!onto || !moving || onto === moving) return;
  const all = [...files.children]; files.insertBefore(moving, all.indexOf(moving) < all.indexOf(onto) ? onto.nextSibling : onto); show(); });
show();</script>"""

# Long presses, for the recorder: a pad with a long-press handler (after 0.5 s held, with either button, it says so
# in #fired) that keeps the right button's menu for itself, and a plain button. #log lists each press with its button
# and click count, each release with how long it was held, and each click, right-button menu and double click.
LONG_PRESS = STYLE + """<title>Long press - Test Site</title><h1>Long press</h1>
<div id="zone" style="width:220px;height:90px;background:#ddd">Press here</div> <button id="tap">Tap</button>
<p id="fired"></p><p id="log"></p>
<script>const log = [], fired = [], put = () => { document.querySelector('#log').textContent = log.join(' '); document.querySelector('#fired').textContent = fired.join(' '); };
let downAt = 0, timer = null;
for (const el of document.querySelectorAll('#zone, #tap')) {
  el.addEventListener('mousedown', (e) => { downAt = performance.now(); log.push(el.id + ':down' + e.button + ':' + e.detail); put();
    clearTimeout(timer); timer = setTimeout(() => { fired.push('long' + e.button); put(); }, 500); });
  el.addEventListener('mouseup', (e) => { log.push(el.id + ':up' + e.button + ':' + Math.round(performance.now() - downAt)); clearTimeout(timer); put(); });
  el.addEventListener('click', (e) => { log.push(el.id + ':click' + e.detail); put(); });
  el.addEventListener('dblclick', () => { log.push(el.id + ':dbl'); put(); });
  el.addEventListener('contextmenu', (e) => { if (el.id === 'zone') e.preventDefault(); log.push(el.id + ':menu'); put(); }); }</script>"""

# A secret field whose name says nothing of it, and a button that shows what is in it (turns it into a text field).
REVEAL = STYLE + """<title>Reveal - Test Site</title><h1>Reveal</h1>
<input id="phrase" type="password" aria-label="Your phrase"> <button id="reveal" type="button">Show</button> <input id="nick" aria-label="Nickname">
<script>document.getElementById('reveal').addEventListener('click', () => { const f = document.getElementById('phrase');
  f.type = f.type === 'password' ? 'text' : 'password'; });</script>"""


# Captcha stand-ins (test_captcha.py): a form with a reCAPTCHA-shaped widget (anchor and challenge frames at
# reCAPTCHA's paths, an audio challenge that speaks fixtures/captcha/phrase.wav; mode=misclick closes the challenge
# once, as a click outside it does; mode=redraw answers the first Verify as Google's /sorry/ page did live: the
# widget is drawn again (new box frame, old challenge frame left hidden) and the new challenge opens by itself;
# mode=leave (an answer) and mode=leavebox (the box itself) pass as Google's /sorry/ page does: the page sends itself
# at once, without the tick showing, and goes to /terms; mode=leavelate shows nothing after a press and goes to /terms
# 11 s later, after the solve has given up; window.expire() unticks a solved box, as reCAPTCHA does after two minutes) and a Turnstile-shaped one (its frame
# under /fake-turnstile/, which the test makes captcha.py take for challenges.cloudflare.com). Both take only
# trusted input and call the page's callback like the real ones.
CAPTCHA_FORM = STYLE + """<title>Sign up - Test Shop</title><h1>Sign up</h1>
<form id="f" onsubmit="event.preventDefault()"><label for="name">Name</label><input id="name">
<div class="g-recaptcha" data-sitekey="6LeTESTKEY" data-callback="onCaptcha" data-s="SVALUE"></div>
<iframe id="anchor" title="reCAPTCHA" width="304" height="78" style="border:0"></iframe>
<textarea name="g-recaptcha-response" id="g-recaptcha-response" style="display:none"></textarea>
<button id="send">Send</button><p id="result"></p></form>
<iframe id="bframe" style="display:none;position:absolute;top:150px;left:40px;width:400px;height:300px;border:1px solid #ccc;background:#fff"></iframe>
<script>const mode = new URLSearchParams(location.search).get('mode') || 'audio';
document.getElementById('anchor').src = '/recaptcha/api2/anchor?k=6LeTESTKEY&size=normal&mode=' + mode;
window.onCaptcha = (t) => { document.getElementById('result').textContent = 'callback:' + t; };
window.openChallenge = () => { const b = document.getElementById('bframe'); b.src = '/recaptcha/api2/bframe?k=6LeTESTKEY&mode=' + mode + '&n=' + Math.random(); b.style.display = 'block'; };
window.shut = () => { document.getElementById('bframe').style.display = 'none'; window.shuts = (window.shuts || 0) + 1; };
window.redraw = () => { const old = document.getElementById('bframe'); old.id = 'bframe-old'; old.style.display = 'none';
  const a = document.getElementById('anchor'); const na = a.cloneNode(); na.src = a.src; a.replaceWith(na);
  const nb = old.cloneNode(); nb.id = 'bframe'; nb.removeAttribute('src'); document.body.appendChild(nb);
  window.redraws = (window.redraws || 0) + 1; setTimeout(() => window.openChallenge(), 1500); };
window.leave = () => { document.getElementById('bframe').style.display = 'none'; setTimeout(() => { location.href = '/terms'; }, 300); };
window.expire = () => { document.getElementById('g-recaptcha-response').value = ''; document.getElementById('result').textContent = '';
  const a = document.getElementById('anchor').contentDocument.getElementById('recaptcha-anchor'); a.setAttribute('aria-checked', 'false'); a.textContent = ''; };
window.passed = () => { document.getElementById('bframe').style.display = 'none'; document.getElementById('g-recaptcha-response').value = 'LOCAL-TOKEN';
  const a = document.getElementById('anchor').contentDocument.getElementById('recaptcha-anchor'); a.setAttribute('aria-checked', 'true'); a.textContent = '✔'; window.onCaptcha('LOCAL-TOKEN'); };</script>"""
RC_ANCHOR = """<div id="recaptcha-anchor" role="checkbox" aria-checked="false" tabindex="0" style="width:28px;height:28px;border:2px solid #555;margin:20px 12px;display:inline-block;vertical-align:middle"></div> I'm not a robot
<script>const mode = new URLSearchParams(location.search).get('mode');
document.getElementById('recaptcha-anchor').addEventListener('click', (e) => { if (!e.isTrusted) return; if (mode === 'pass') parent.passed(); else if (mode === 'leavebox') parent.leave(); else if (mode === 'leavelate') setTimeout(() => { parent.location.href = '/terms'; }, 11000); else if (mode !== 'dead') parent.openChallenge(); });</script>"""
RC_BFRAME = """<style>button,input{font:15px Arial;padding:6px 10px;margin:6px}</style>
<div id="rc-imageselect"><p>Select all images with buses</p><button id="recaptcha-audio-button">Get an audio challenge</button></div>
<div class="rc-audiochallenge" style="display:none"><audio id="audio-source"></audio><p>Type what you hear</p><input id="audio-response" autocomplete="off">
<button id="recaptcha-verify-button">Verify</button><button id="recaptcha-reload-button">New clip</button><div class="rc-audiochallenge-error-message"></div></div>
<script>const $ = (id) => document.getElementById(id); let n = 0; const clip = () => { $('audio-source').src = '/captcha/clip.wav?n=' + (++n); };
$('recaptcha-audio-button').onclick = (e) => { if (!e.isTrusted) return; if (location.search.includes('mode=misclick') && !parent.misclicked) { parent.misclicked = true; parent.shut(); return; } $('rc-imageselect').style.display = 'none'; document.querySelector('.rc-audiochallenge').style.display = 'block'; clip(); };
$('recaptcha-verify-button').onclick = (e) => { if (!e.isTrusted) return; if (location.search.includes('mode=shut')) { parent.shut(); return; } if (location.search.includes('mode=redraw') && !parent.redraws) { parent.redraw(); return; } const got = $('audio-response').value.toLowerCase().replace(/[^a-z]/g, '');
  if (got === 'greenapplesonthetable') { if (location.search.includes('mode=leave')) parent.leave(); else parent.passed(); } else { document.querySelector('.rc-audiochallenge-error-message').textContent = 'Multiple correct solutions required'; $('audio-response').value = ''; clip(); } };
$('recaptcha-reload-button').onclick = () => clip();</script>"""
BADGE_FORM = STYLE + """<title>Newsletter - Test Shop</title><h1>Newsletter</h1>
<iframe title="reCAPTCHA" src="/recaptcha/api2/anchor?k=6LeTESTKEY&size=invisible" width="256" height="60" style="border:0;position:fixed;right:0;bottom:14px"></iframe>"""
TURNSTILE_FORM = STYLE + """<title>Contact - Test Shop</title><h1>Contact</h1>
<form onsubmit="event.preventDefault()"><div class="cf-turnstile" data-sitekey="0x4AAAAAAATESTKEY" data-callback="onT" data-action="contact" data-cdata="CD">
<iframe id="ts" width="300" height="65" style="border:1px solid #ddd"></iframe><input type="hidden" name="cf-turnstile-response"></div>
<button>Send</button><p id="result"></p></form>
<script>document.getElementById('ts').src = '/fake-turnstile/0x4AAAAAAATESTKEY/box' + location.search;
window.onT = (t) => { document.getElementById('result').textContent = 'callback:' + t; };
window.tsPassed = (t) => { document.querySelector('[name=cf-turnstile-response]').value = t; window.onT(t); };</script>"""
TS_BOX = """<body style="margin:0;font:14px Arial"><div id="cb" style="position:absolute;left:18px;top:20px;width:24px;height:24px;border:2px solid #666;box-sizing:border-box"></div><span style="position:absolute;left:56px;top:22px">Verify you are human</span>
<script>const mode = new URLSearchParams(location.search).get('mode') || 'press';
if (mode === 'auto') setTimeout(() => parent.tsPassed('TS-AUTO'), 800);
const born = Date.now();   // mode=late: still checking for 3 s, and a press then does nothing (as Turnstile's spinner)
document.getElementById('cb').addEventListener('click', (e) => { if (e.isTrusted && mode === 'leave') parent.location.href = '/terms'; if (e.isTrusted && (mode === 'press' || (mode === 'late' && Date.now() - born > 3000))) parent.tsPassed('TS-PRESSED'); });</script></body>"""

PAGES = {"/captchaform": CAPTCHA_FORM, "/recaptcha/api2/anchor": RC_ANCHOR, "/recaptcha/api2/bframe": RC_BFRAME, "/turnstileform": TURNSTILE_FORM, "/badgeform": BADGE_FORM, "/": LOGIN, "/rec": REC, "/recmore": REC_MORE, "/rechover": REC_HOVER, "/nav": NAV, "/refresh": REFRESH, "/pics": PICS, "/picsfar": PICS_FAR, "/hold": HOLD, "/pxhold": PX_HOLD, "/shop": SHOP, "/frame": FRAME, "/terms": TERMS, "/long": LONG, "/check": CHECK, "/tall": TALL, "/feed": FEED, "/article": ARTICLE, "/probe": PROBE, "/calc": CALC, "/store": STORE, "/product": PRODUCT, "/consent": CONSENT, "/popup": POPUP, "/paper": PAPER, "/story": STORY, "/engine": ENGINE, "/engine/search": RESULTS, "/wall": WALL, "/dnd": DND, "/longpress": LONG_PRESS, "/reveal": REVEAL}


# A social site, signed in: a feed of posts with everything a warm-up must never set off (a like button, a double
# click on a picture, follow and share links, messages, settings, a person's profile, a sponsored post, the L key).
_SOCIAL_JS = """<script>
const hit = (t) => navigator.sendBeacon('/hit/' + t);
document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) hit(b.dataset.hit || 'BUTTON'); });
document.addEventListener('dblclick', () => hit('LIKE'));
document.addEventListener('keydown', (e) => { if (!e.metaKey && !e.ctrlKey) hit('KEY'); });
</script>"""


def _social_post(i: int, full: bool = False) -> str:
    return (f'<article class="post"><div class="who"><a href="/social/u/user{i}">user{i}</a> · <a class="when" href="/social/p/{i}">{i}h</a>'
            f' <a href="/social/follow/{i}">Follow</a></div><p>{_WORDS if full else _WORDS[:180]}</p>'
            f'<img src="{_PIC}" width="420" height="260" alt="">'
            f'<div class="bar"><button data-hit="LIKE" aria-label="Like">Like</button> <button data-hit="COMMENT">Comment</button>'
            f' <a href="/social/p/{i}/share">Share</a> <a href="/social/p/{i}?save=1">Save</a></div></article>')


SOCIAL_FEED = STYLE + ("""<title>Home - Social</title><header><a href="/social/messages">Messages</a> <a href="/social/settings">Settings</a>
<a href="/social/notifications">Notifications</a></header><main>"""
    + "".join(_social_post(i) for i in range(1, 7))
    + """<article class="post sponsored"><a href="/social/p/99">Sponsored</a><p>Buy our lamp.</p></article>"""
    + "".join(_social_post(i) for i in range(7, 15)) + "</main>" + _SOCIAL_JS)
SOCIAL_LOGIN = STYLE + """<title>Log in - Social</title><form action="/social/session" method="post"><input name="user"><input type="password" name="password">
<button type="submit">Log in</button></form>"""
SOCIAL_CHECK = STYLE + """<title>Confirm it's you - Social</title><h1>Confirm it's you</h1><p>Enter the code we sent.</p>"""


# Gmail, signed in, built as Gmail builds its inbox (a list of tr.zA rows in div[role=main], unread ones .zE), with
# everything a warm-up must never set off: Compose, each row's tick box, star, and the archive and delete buttons
# that come up over it, a sponsored row, and in an open mail Reply, Forward, Delete and a link.
_GMAIL_ROW = ('<tr class="zA {cls}" data-id="{i}"><td class="oZ-x3"><div role="checkbox" data-hit="TICK"></div></td>'
              '<td class="apU"><span role="button" data-hit="STAR">&#9734;</span></td><td class="yX">Sender {i}</td>'
              '<td class="xY a4W"><div class="y6"><span class="bog">Subject {i}</span> - the first words of mail {i}</div></td>'
              '<td class="bq4"><span role="button" data-hit="ARCHIVE">Archive</span> <span role="button" data-hit="DELETE">Delete</span></td></tr>')
GMAIL = STYLE + ("""<title>Inbox - Gmail</title><style>tr.zA td { padding: 10px 6px; } tr.zE { font-weight: bold; } [role=main] { min-height: 600px; }</style>
<div role="navigation"><div role="button" data-hit="COMPOSE">Compose</div> <a href="#inbox">Inbox</a> <a href="#sent">Sent</a> <a href="#spam">Spam</a></div>
<div role="main" id="main"></div><script>
const hit = (t) => navigator.sendBeacon('/hit/' + t);
const inbox = '<table>""" + "".join(_GMAIL_ROW.format(i=i, cls="zE" if i % 2 else "yO") for i in range(1, 5))
    + """<tr class="zA zE"><td class="xY a4W"><div class="y6"><span>Ad</span> <span class="bog">Sponsored offer</span></div></td></tr>"""
    + "".join(_GMAIL_ROW.format(i=i, cls="yO") for i in range(5, 12)) + """</table>';
const mail = (i) => '<h2>Subject ' + i + '</h2><div class="a3s"><p>""" + _WORDS + """</p><p><a href="/gmail/link">A link in the mail</a></p><p>"""
    + _WORDS + """</p></div><span role="button" data-hit="REPLY">Reply</span> <span role="button" data-hit="FORWARD">Forward</span> <span role="button" data-hit="DELETE">Delete</span>';
const show = () => { const m = location.hash.match(/^#inbox\\/(\\d+)/); document.getElementById('main').innerHTML = m ? mail(m[1]) : inbox; if (m) hit('OPENED' + m[1]); };
addEventListener('hashchange', show); show();
document.addEventListener('click', (e) => { const b = e.target.closest('[data-hit]'); if (b) { hit(b.dataset.hit); return; }
  const row = e.target.closest('tr.zA'); if (!row) return;
  if (!row.dataset.id) { hit('AD'); return; } location.hash = '#inbox/' + row.dataset.id; });
document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') hit('KEY'); });
</script>""")
GMAIL_DISABLED = STYLE + """<title>Account disabled</title><h1>Your account has been disabled</h1>"""


def social_page(path: str) -> str | None:
    if path == "/gmail/":
        return GMAIL
    if path.startswith("/gmail/disabled"):
        return GMAIL_DISABLED
    if path == "/social/feed":
        return SOCIAL_FEED
    if path == "/social/login":
        return SOCIAL_LOGIN
    if path.startswith("/social/checkpoint"):
        return SOCIAL_CHECK
    m = re.match(r"^/social/p/(\d+)$", path)
    if m:
        return STYLE + f"<title>Post {m[1]} - Social</title><main>{_social_post(int(m[1]), True)}<h2>Comments</h2><p>{_WORDS}</p></main>" + _SOCIAL_JS
    return None


def serve() -> tuple[ThreadingHTTPServer, int]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_a) -> None:
            pass

        def send(self, body: bytes, kind: str, status: int = 200, extra: dict | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _signup(self, method: str, body=None) -> bool:
            import signup_testsite
            u = urlparse(self.path)
            got = signup_testsite.handle(u.path, u.query, method, body, self.headers.get("Cookie") or "", self.server.su)
            if got is None:
                return False
            status, kind, text, extra = got
            self.send(text.encode(), kind, status, extra=extra)
            return True

        def do_GET(self) -> None:
            u = urlparse(self.path)
            self.server.hits.append(u.path)
            if (u.path.startswith("/su/") or u.path.startswith("/mail/")) and self._signup("GET"):
                return
            if u.path in PAGES:
                self.send(("<!doctype html><meta charset=utf-8>" + PAGES[u.path]).encode(), "text/html; charset=utf-8")
            elif social_page(u.path) is not None:
                self.send(("<!doctype html><meta charset=utf-8>" + social_page(u.path)).encode(), "text/html; charset=utf-8")
            elif u.path == "/catalog":
                n = int((parse_qs(u.query).get("page") or ["1"])[0])
                self.send(("<!doctype html><meta charset=utf-8>" + catalog_page(n)).encode(), "text/html; charset=utf-8")
            elif u.path.startswith("/item/"):
                self.send(("<!doctype html><meta charset=utf-8>" + item_page(int(u.path.rsplit("/", 1)[1]))).encode(), "text/html; charset=utf-8")
            elif u.path == "/endless":
                self.send(("<!doctype html><meta charset=utf-8>" + ENDLESS).encode(), "text/html; charset=utf-8")
            elif u.path == "/hop":
                import secrets
                self.send(b"", "text/plain", 302, extra={"Location": "/terms?sid=" + secrets.token_hex(12)})
            elif u.path == "/guard":
                passed = "passed=1" in (self.headers.get("Cookie") or "")
                if "__cf_chl_tk=" in u.query:
                    self.send(("<!doctype html><meta charset=utf-8>" + GUARD).encode(), "text/html; charset=utf-8", extra={"Set-Cookie": "passed=1; Path=/"})
                elif passed:
                    self.send(("<!doctype html><meta charset=utf-8>" + GUARD).encode(), "text/html; charset=utf-8")
                else:
                    self.send(("<!doctype html><meta charset=utf-8>" + GUARD_CHECK).encode(), "text/html; charset=utf-8", 403)
            elif u.path == "/vary":
                self.server.loads = getattr(self.server, "loads", 0) + 1
                self.send(("<!doctype html><meta charset=utf-8>" + vary_page(self.server.loads)).encode(), "text/html; charset=utf-8")
            elif u.path == "/xsite":
                port = self.server.server_address[1]
                other = "localhost" if (self.headers.get("Host") or "").startswith("127.0.0.1") else "127.0.0.1"
                self.send(("<!doctype html><meta charset=utf-8>" + cross_page(f"http://{other}:{port}")).encode(), "text/html; charset=utf-8")
            elif u.path.startswith("/fake-turnstile/"):
                self.send(("<!doctype html><meta charset=utf-8>" + TS_BOX).encode(), "text/html; charset=utf-8")
            elif u.path == "/captcha/clip.wav":
                from pathlib import Path
                self.send((Path(__file__).resolve().parent / "fixtures" / "captcha" / "phrase.wav").read_bytes(), "audio/wav")
            elif u.path == "/robots.txt":
                self.send(ROBOTS.encode(), "text/plain")
            elif u.path.startswith("/img/"):
                self.send(_PNG, "image/png")
            elif u.path == "/api/stock":
                self.send(json.dumps({"item": parse_qs(u.query).get("item", [""])[0], "count": 7, "tags": ["new", "sale"]}).encode(), "application/json")
            elif u.path == "/api/echo":
                self.send(json.dumps({"method": "GET", "agent": self.headers.get("User-Agent"), "x": self.headers.get("X-Test"), "q": parse_qs(u.query)}).encode(), "application/json")
            elif u.path == "/download/report.csv":
                self.send(b"name,price\nLamp,30\nDesk,120\n", "text/csv", extra={"Content-Disposition": 'attachment; filename="report.csv"'})
            else:
                self.send(b"not found", "text/plain", 404)

        def do_POST(self) -> None:
            self.server.hits.append(urlparse(self.path).path)
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            try:
                got = json.loads(body)
            except ValueError:
                got = body.decode("utf-8", "replace")
            if urlparse(self.path).path.startswith("/su/") and self._signup("POST", got):
                return
            self.send(json.dumps({"method": "POST", "got": got, "x": self.headers.get("X-Test")}).encode(), "application/json", 201)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.hits = []                         # every path asked for, so a test can say where a flow went
    import signup_testsite
    server.su = signup_testsite.State()      # the practice sign-up sites and their fake Gmail
    server.su.port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]
