"""What the tab in front shows, for the AI flow maker: its address and title, the other tabs, the elements a flow
can use (each with a way to find it again, the same ways the recorder writes), the page's text, and a picture.

Everything is read from Masq's own isolated script world (dom.Dom.call), as the recorder and the scraper read: the
page's own scripts can't see it, and nothing is pressed, typed or scrolled.
"""
from __future__ import annotations

import asyncio
from typing import Any

import record

# Elements a flow may want: things to press or type into, and the headings that say where on the page they are.
# Gathered in the document and every open shadow tree, in page order.
LOOK_JS = r"""(opts) => {
  const describe = """ + record.DESCRIBE_JS + r""";
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],'
    + '[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=""],'
    + '[contenteditable=true],h1,h2,h3,[aria-haspopup]';
  const found = [];
  const walk = (root, depth) => {
    for (const el of root.querySelectorAll(SEL)) found.push(el);
    if (depth > 6) return;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
  };
  walk(document, 0);
  const W = innerWidth, H = innerHeight;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return null;
    return r;
  };
  const seen = new Set(), inView = [], below = [];
  for (const el of found) {
    if (seen.has(el)) continue;
    seen.add(el);
    // An element inside one already listed (an icon in a button) adds nothing of its own.
    const parent = el.parentElement && el.parentElement.closest('a[href],button,[role=button],[role=link]');
    if (parent && seen.has(parent) && !/^(input|select|textarea)$/.test(el.localName)) continue;
    const r = shown(el);
    if (!r) continue;
    let d;
    try { d = describe(el); } catch (e) { continue; }
    const visible = r.bottom > 0 && r.top < H && r.right > 0 && r.left < W;
    const item = {
      target: d.target, tag: d.tag, role: d.role || undefined, type: d.type || undefined,
      field: d.field || undefined, secret: d.secret || undefined,
      box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    };
    // A field named for a password (or a code, a PIN) is one, whatever its type says now ("show password").
    const secret = d.secret || (d.field && /passw|pass ?code|pass ?phrase|\bpin\b(?![\s_-]*code)|\bpwd\b/i.test([d.target.name, el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), el.id].join(' ')));
    if (secret) item.secret = true;
    if (d.field && !secret && d.value) item.value = d.value.slice(0, 80);
    if (d.option) item.option = d.option.slice(0, 60);
    if (d.role === 'checkbox' || d.role === 'radio' || d.role === 'switch') item.checked = d.checked;
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
    if (el.localName === 'a') { const href = el.getAttribute('href') || ''; if (href && !href.startsWith('javascript:')) item.href = href.slice(0, 120); }
    if (el.localName === 'select') item.options = [...el.options].slice(0, 25).map((o) => clean(o.textContent).slice(0, 40));
    (visible ? inView : below).push(item);
  }
  const max = opts.max || 120;
  const items = inView.slice(0, max).concat(below.slice(0, Math.max(0, max - inView.length)));
  const text = clean((document.body && document.body.innerText) || '').slice(0, opts.text || 6000);
  return {
    items, more: Math.max(0, inView.length + below.length - items.length), text,
    view: [W, H], scroll: [Math.round(scrollY), Math.round(document.documentElement.scrollHeight)],
  };
}"""


async def look(ctx: Any, engine: str, shot: bool = True, max_items: int = 120, text: int = 6000) -> dict:
    """The tab in front, read for the AI. `shot`: also a JPEG of the window (base64), at most 1280 pixels wide, its
    pixels the page's own CSS pixels when the window is narrower than that (so an element's box can be found on it)."""
    import picture
    import scrape

    pages = [p for p in ctx.pages if not p.is_closed()]
    if not pages:
        return {"url": "", "title": "", "tabs": [], "items": [], "text": "", "note": "The browser has no tab open."}
    page, d = await scrape._front_dom(ctx, engine)
    try:
        tabs, front_title = [], ""
        for i, p in enumerate(pages):
            try:
                title = await asyncio.wait_for(p.title(), 3)
            except Exception:
                title = ""                 # a page that is loading, or going away
            if p is page:
                front_title = title
            tabs.append({"number": i + 1, "title": title[:80], "url": p.url[:200], "front": p is page})
        try:
            got = await d.call(LOOK_JS, {"max": max_items, "text": text}, timeout=30.0) or {}
        except asyncio.TimeoutError:
            got = {"items": [], "text": "", "note": "The page took too long to answer, so its elements weren't read. Try again once it has loaded."}
        except Exception as e:  # a page that is going away under it, a document that refuses scripts (a PDF)
            got = {"items": [], "text": "", "note": f"The page couldn't be read: {str(e).splitlines()[0] if str(e) else type(e).__name__}"}
        out = {"url": page.url, "title": front_title, "tabs": tabs, **got}
        if shot:
            try:
                view = got.get("view") or [0, 0]
                data = await picture.capture(page, d.cdp)
                out["shot"] = picture.preview(data, float(view[0] or 0), float(view[1] or 0), width=1280)
                out["shot_width"] = min(1280, round(view[0] or 1280))
            except Exception:
                out["shot_note"] = "No picture: the window couldn't be captured (is it minimized?)."
        return out
    finally:
        await scrape._done(d)
