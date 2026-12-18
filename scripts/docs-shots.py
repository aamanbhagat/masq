"""Draws the screenshots in docs/images: Masq's screens from the mock backend (`#screen=<name>` in desktop/src/mock.ts),
with numbered highlight boxes and arrows that docs/HOW_TO_USE.md and docs/HOW_TO_USE.hinglish.md explain.

    cd desktop && npx vite --port 5183 --strictPort        # in one terminal
    python3 scripts/docs-shots.py [shot ...]               # in another; no names = every shot

Needs Python Playwright. MASQ_SHOTS_CHROME may name a Chromium or headless-shell binary when Playwright's own
download doesn't fit the installed Playwright. With Pillow importable, the PNGs are reduced to 256 colours.

A mark is (number, locator, side[, pad[, gap]]). Locators: "text=…" (exact), "sub=…" (part of the text),
"label=…" (aria-label), "role=button:Name", "css=…"; " >> nth=N" picks one; "a | b" boxes several together.
Side is where the numbered badge sits: l, r, t, b, or g (the gutter left of the page content).
"""
import asyncio, os, sys
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXE = os.environ.get("MASQ_SHOTS_CHROME")
URL = "http://localhost:5183/#screen={}"

DRAW_JS = r"""
(marks) => {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", innerWidth); svg.setAttribute("height", innerHeight);
  svg.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none";
  const C = "#F2551D";
  svg.innerHTML = `<defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M0,0 L10,5 L0,10 z" fill="${C}"/></marker>
    <filter id="sh" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="1" stdDeviation="1.5" flood-opacity=".35"/></filter></defs>`;
  for (const m of marks) {
    const p = m.pad ?? 4, x = m.x - p, y = m.y - p, w = m.w + 2 * p, h = m.h + 2 * p;
    const r = document.createElementNS(ns, "rect");
    Object.entries({x, y, width: w, height: h, rx: 7, fill: "rgba(242,85,29,0.10)", stroke: C, "stroke-width": 2.5}).forEach(([k, v]) => r.setAttribute(k, v));
    svg.appendChild(r);
    const gap = m.gap ?? 46, R = 13;
    let bx, by, ex, ey;
    if (Array.isArray(m.side)) { bx = x + w / 2 + m.side[0]; by = y + h / 2 + m.side[1]; ex = Math.max(x, Math.min(x + w, bx)); ey = Math.max(y, Math.min(y + h, by)); }
    else if (m.side === "g") { bx = 239; by = y + h / 2; ex = x - 2; ey = by; }
    else if (m.side === "l") { bx = x - gap; by = y + h / 2; ex = x - 2; ey = by; }
    else if (m.side === "r") { bx = x + w + gap; by = y + h / 2; ex = x + w + 2; ey = by; }
    else if (m.side === "t") { bx = x + Math.min(w / 2, 60); by = y - gap; ex = bx; ey = y - 2; }
    else { bx = x + Math.min(w / 2, 60); by = y + h + gap; ex = bx; ey = y + h + 2; }
    bx = Math.max(R + 3, Math.min(innerWidth - R - 3, bx)); by = Math.max(R + 3, Math.min(innerHeight - R - 3, by));
    const dx = ex - bx, dy = ey - by, len = Math.hypot(dx, dy) || 1;
    const line = document.createElementNS(ns, "line");
    Object.entries({x1: bx + dx / len * R, y1: by + dy / len * R, x2: ex, y2: ey, stroke: C, "stroke-width": 2.5, "marker-end": "url(#ah)"}).forEach(([k, v]) => line.setAttribute(k, v));
    svg.appendChild(line);
    const c = document.createElementNS(ns, "circle");
    Object.entries({cx: bx, cy: by, r: R, fill: C, stroke: "#fff", "stroke-width": 2, filter: "url(#sh)"}).forEach(([k, v]) => c.setAttribute(k, v));
    svg.appendChild(c);
    const t = document.createElementNS(ns, "text");
    Object.entries({x: bx, y: by + 4.5, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: "#fff", "font-family": "-apple-system, Helvetica, Arial"}).forEach(([k, v]) => t.setAttribute(k, v));
    t.textContent = m.n; svg.appendChild(t);
  }
  document.body.appendChild(svg);
}
"""

# MARK: the shots. name: (screen, window height, actions before drawing, marks); actions: ("click", locator) | ("wait", ms)
S = {
 "01-first-setup": ("first-setup", 880, [], [(1, "sub=Downloading AliasMode", "t", 4, 40), (2, "text=46% | text=141 of 305 MB", "b", 6, 40)]),
 "02-profiles": ("profiles", 880, [], [
    (1, "text=All profiles >> nth=0", "r", 4, 36), (2, "text=Groups", "r", 4, 60), (3, "text=Flows >> nth=0", "r", 4, 36),
    (4, "css=input[placeholder^='Search']", "b"), (5, "role=button:Stop All (2)", "b"), (6, "role=button:New Profile", "b"),
    (7, "text=Running >> nth=1", "l", 4, 40), (8, "role=button:Launch >> nth=0", "l"), (9, "label=More for Shop B", "r", 4, 24),
    (10, "text=1 of 2 keys free", "r", 8), (11, "role=button:Settings", "r", 4, 64), (12, "label=Appearance", "t", 4, 34)]),
 "03-new-profile-menu": ("profiles", 880, [("click", "label=More to make")], [
    (1, "role=button:New Profile", "l"), (2, "role=menuitem:Create Several…", "l"), (3, "role=menuitem:New Group…", "l")]),
 "04-row-menu": ("profiles", 880, [("click", "label=More for Shop B")], [(1, "css=[role=menu]", "l", 4, 60)]),
 "05-profiles-selected": ("profiles-several", 880, [], [
    (1, "label=Select all", "l", 4, 26), (2, "label=Deselect Shop A", "l", 4, 26), (3, "text=3 selected", "t", 4, 40),
    (4, "role=button:Launch >> nth=-1", "t", 4, 40), (5, "role=button:Warm Up", "t", 4, 40), (6, "role=button:Synchronize", "t", 4, 40),
    (7, "role=button:Clear Data", "t", 4, 40), (8, "role=button:Proxy", "t", 4, 40), (9, "role=button:Change Seed", "t", 4, 40), (10, "role=button:Delete", "t", 4, 40)]),
 "06-create-several": ("sheet-bulk", 880, [], [
    (1, "text=Name >> nth=-1", "l"), (2, "text=How many", "l"), (3, "text=Group >> nth=-1", "l"), (4, "text=Proxies (optional)", "l"), (5, "role=button:Create 5 Profiles", "b")]),
 "07-profile-identity": ("profile-identity", 1180, [], [
    (1, "role=button:Profiles", "l", 4, 30), (2, "role=tablist", "l", 2, 26), (3, "text=Browser >> nth=0", "g"),
    (4, "role=button:New Seed", "r", 4, 40), (5, "text=Group >> nth=0", "g"), (6, "css=input[placeholder='New tag']", "b"),
    (7, "text=Notes", "g"), (8, "text=What sites see", "l", 4, 40), (9, "text=Automation endpoint", "r", 4, 50), (10, "role=button:Stop", "b")]),
 "08-profile-network": ("profile-network", 880, [], [
    (1, "sub=The browser didn't start.", "g"), (2, "css=input[value^='http://customer']", "g"), (3, "role=button:New Session", "b"),
    (4, "role=button:Test Proxy", "b"), (5, "text=Match the exit IP", "g"), (6, "text=Time zone >> nth=0 | text=Language >> nth=0", "g"),
    (7, "text=2 unsaved changes", "t", 4, 40), (8, "role=button:Revert", "t", 4, 40), (9, "role=button:Save Changes", "t", 4, 40), (10, "role=button:Save and Launch", "b")]),
 "09-profile-hardware": ("profile-hardware", 880, [], [(1, "text=Screen resolution", "g"), (2, "text=GPU", "g"), (3, "text=WebGL vendor | text=WebGL renderer", "g")]),
 "10-profile-behavior": ("profile-behavior", 880, [], [
    (1, "text=Human-like input", "g"), (2, "text=Pace", "g"), (3, "text=Open when Masq starts", "g"),
    (4, "text=Restore tabs from last time", "g"), (5, "text=Keep a preview screenshot", "g"), (6, "text=Start pages", "g"), (7, "role=button:Add Page", "b")]),
 "11-profile-compatibility": ("profile-compatibility", 880, [], [
    (1, "text=Allow third-party cookies", "g"), (2, "text=Transparent proxy connection", "g"), (3, "text=Portable cookies", "g"), (4, "text=Default search engine", "g")]),
 "12-profile-extensions": ("profile-extensions", 880, [], [(1, "label=Chrome Web Store link", "g"), (2, "text=uBlock Origin Lite", "g"), (3, "text=Unpacked folders", "g"),
    (4, "role=button:Choose Folder…", "r", 4, 28), (5, "text=Launch arguments", "g")]),
 "13-profile-warmup": ("profile-warmup", 1560, [], [
    (1, "text=Day 6 of the 14-day build. 7 of 14 sessions done.", "g"), (2, "role=button:Run Next Now", "t", 4, 28), (3, "role=button:Pause", "t", 4, 28),
    (4, "role=button:Stop", "t", 4, 28), (5, "text=Upkeep is on", "g"), (6, "text=What it has built", "g"), (7, "text=Who it is", "g"),
    (8, "text=Schedule >> nth=0", "g")]),
 "14-profile-data": ("profile-data", 880, [], [
    (1, "role=button:Clear…", "l"), (2, "role=button:Import…", "b"), (3, "role=button:Export…", "b"),
    (4, "text=Data folder", "g"), (5, "role=button:Clone", "l"), (6, "role=button:Delete…", "l")]),
 "15-warmup-sheet": ("sheet-warmup", 880, [], [(1, "text=7 days | text=21 days", "r", 4, 30), (2, "label=Upkeep", "r", 4, 30), (3, "css=input[placeholder='https://example.com']", "l", 4, 30),
    (4, "role=button:Start Warm-ups", "b", 4, 40)]),
 "16-sync-sheet": ("sheet-sync", 880, [], [(1, "text=You act here", "r", 4, 30), (2, "text=Opens, follows >> nth=0", "r", 4, 30), (3, "sub=Research uses AliasMode Firefox", "r", 12, 32), (4, "role=button:Start Sync", "b", 4, 40)]),
 "17-sync-running": ("profiles-sync", 880, [], [
    (1, "sub=Mirroring", "b"), (2, "role=button:Shop B", "b"), (3, "role=button:Match Main Window", "b"), (4, "role=button:Stop Sync", "b"), (5, "sub=Launched 2 of 3.", "t", 12)]),
 "18-clear-data": ("sheet-clear", 880, [], [(1, "text=Browsing history", "l", 4, 30), (2, "text=Cookies and site data", "l", 4, 30), (3, "text=Reset everything", "l", 4, 30), (4, "role=button:Review…", "b", 4, 40)]),
 "19-proxy-sheet": ("sheet-proxy-one", 880, [], [(1, "css=input[value^='socks5']", "l", 4, 30), (2, "role=button:Change Proxy", "b", 4, 40)]),
 "20-settings-licenses": ("settings-licenses", 880, [], [
    (1, "text=Licenses | text=Automation API", "l", 4, 40), (2, "text=cb_demo…a1b2", "g"), (3, "text=Invalid", "l", 4, 40), (4, "text=In use by Shop A", "t", 4, 28),
    (5, "css=input[placeholder='Paste another key'] >> nth=0", "g"), (6, "role=button:Add >> nth=0", "r", 4, 40), (7, "text=Clearcote keys", "g"), (8, "role=button:Save Changes", "t", 4, 40)]),
 "21-settings-browsers": ("settings-browsers", 880, [], [(1, "text=Ready", "r", 4, 40), (2, "role=button:Download", "r", 4, 40), (3, "text=Release channel", "g"), (4, "text=Python interpreter", "g"), (5, "text=Delete the cache when a profile closes", "g")]),
 "22-settings-api": ("settings-api", 880, [], [(1, "text=Turn on the local API", "g"), (2, "text=Port", "g"), (3, "text=Access token", "g"), (4, "text=Example", "g")]),
 "23-flows": ("flows", 880, [], [(1, "role=button:Import…", "b"), (2, "role=button:New Flow", "b"), (3, "label=Run Restock check", "t", 4, 30), (4, "role=button:Open >> nth=0", "t", 4, 30), (5, "text=Used as an action", "t", 4, 26), (6, "label=More for Restock check", "r", 4, 24)]),
 "24-flow-editor": ("flow-steps", 880, [], [
    (1, "role=button:Flows", "l", 4, 30), (2, "role=tablist", "l", 2, 26), (3, "role=button:Record", "b"), (4, "role=button:Step Through", "b"),
    (5, "role=button:Run", "b"), (6, "sub=Running, 0 of 3 done", "l", 4, 34), (7, "css=input[placeholder='Find an action']", "l", 4, 30),
    (8, "text=Browser", "l", 4, 30), (9, "text=Run Log in", "r", 4, 40), (10, "text=For each item in {{ products }}", "r", 4, 40), (11, "text=Else", "l", 4, 36),
    (12, "text=Else if", "r", 4, 36), (13, "text=End loop", "r", 4, 40)]),
 "25-step-inspector": ("flow-step", 880, [], [
    (1, "text=Step", "b", 4, 30), (2, "text=Placeholder >> nth=0", "l", 4, 38), (3, "css=input[value='Search']", "t", 4, 26),
    (4, "text=Pick in Shop A | text=Use a variable | text=It's inside a frame", "l", 4, 38), (5, "css=input[placeholder^='What to call it']", "l", 4, 38),
    (6, "label=Insert a variable >> nth=0", "r", 4, 6), (7, "text=Clear the field first", "l", 4, 38), (8, "text=No typing mistakes", "l", 4, 38),
    (9, "text=Timing, errors and notes", "l", 4, 38), (10, "role=button:Run from Here", "r", 4, 40), (11, "text=Unsaved changes", "t", 4, 40), (12, "role=button:Save Changes", "t", 4, 40)]),
 "26-step-timing": ("flow-step", 980, [("click", "text=Timing, errors and notes")], [
    (1, "text=Give up after", "l", 4, 38), (2, "text=If this step fails", "l", 4, 38), (3, "text=Pause before", "l", 4, 38), (4, "text=Pause after", "l", 4, 38), (5, "text=Note >> nth=-1", "l", 4, 38)]),
 "27-condition": ("flow-condition", 880, [], [(1, "text=A value", "l", 4, 38), (2, "text=is less than >> nth=-1", "t", 4, 30), (3, "role=button:not", "r", 4, 30),
    (4, "css=input[value='{{ price }}'] | css=input[value='{{ limit }}']", "l", 4, 38), (5, "text=Add a Condition", "l", 4, 38), (6, "role=button:Remove Block, Keep Steps", "b")]),
 "28-flow-running": ("flow-running", 880, [], [
    (1, "role=button:Shop A >> nth=0", "t", 4, 26), (2, "role=button:Pause", "b", 4, 30), (3, "role=button:Stop", "b", 4, 30), (4, "text=Step 3, Type text: the text is empty.", "r", 4, 40),
    (5, "label=Show the step >> nth=0", "t", 4, 30), (6, "text=2 steps selected", "t", 4, 30), (7, "text=Put them in a", "t", 4, 30), (8, "sub=wasn't found. Trying again.", "r", 4, 40), (9, "text=Variables >> nth=-1", "t", 4, 30)]),
 "29-run-sheet": ("flow-run", 880, [], [(1, "text=Profiles >> nth=-1", "l", 4, 30), (2, "text=Select All", "r", 4, 30), (3, "text=Open: uses the tab in front", "r", 4, 30), (4, "text=Leave the browser open afterwards", "l", 4, 30)]),
 "30-record-sheet": ("flow-record", 880, [], [(1, "text=Firefox can't record", "r", 4, 30), (2, "text=Adaptive", "t", 4, 34), (3, "text=Standard", "r", 4, 34), (4, "role=button:Start Recording", "b", 4, 40)]),
 "31-recording": ("flow-recording", 880, [], [(1, "role=button:Pause Recording", "b"), (2, "role=button:Stop Recording", "b")]),
 "32-variables": ("flow-variables", 1260, [], [
    (1, "css=input[value='products']", "g"), (2, "text=List >> nth=0", "t", 4, 30), (3, "css=input[value='[]']", "t", 4, 30), (4, "text=Per profile >> nth=0 | text=Output >> nth=0", "r", 4, 40),
    (5, "text=Secret", "t", 4, 30), (6, "role=button:Add Variable", "r", 4, 40), (7, "text=How it runs", "g"), (8, "text=Shared with every flow", "g")]),
 "33-data": ("flow-data", 880, [], [(1, "text=1 stored value", "b", 4, 30), (2, "css=input[value='shop-a@example.com']", "t", 4, 22), (3, "role=button:Paste from a Spreadsheet…", "b", 4, 40), (4, "text=Add a row for", "b", 4, 30), (5, "role=button:Save Data", "b", 4, 40)]),
 "34-schedule": ("flow-schedule", 880, [], [(1, "role=switch >> nth=0", "g"), (2, "sub=Mon, Tue, Wed", "t", 4, 22), (3, "role=button:Edit… >> nth=0", "l", 4, 40), (4, "role=button:Add Schedule…", "b", 4, 40)]),
 "35-schedule-sheet": ("flow-schedule", 880, [("click", "role=button:Add Schedule…")], [(1, "text=On days, at a time", "l", 4, 30), (2, "css=[role=dialog] input[type=time]", "t", 4, 26),
    (3, "role=button:Mon | role=button:Sun", "l", 4, 30), (4, "text=Profiles >> nth=-1", "l", 4, 30), (5, "text=At the same time", "l", 4, 30), (6, "role=button:Save Schedule", "b", 4, 36)]),
 "36-runs": ("flow-runs", 880, [], [(1, "sub=3 profiles, started by you", "r", 4, 30), (2, "sub=2 profiles, 1 done, by schedule", "r", 4, 30), (3, "text=Shop A >> nth=-1", "t", 4, 24), (4, "text=Log", "g")]),
 "37-stop-point": ("flow-hold-4", 880, [], [(1, "sub=Runs end after step 2.", "b", 4, 30), (2, "role=button:Remove All", "b", 4, 30), (3, "label=Step 2, stop point: runs end after it", "l", 4, 6),
    (4, "text=A place in the window", "l", 4, 38), (5, "css=input[value='120'] | css=input[value='64']", "l", 4, 38), (6, "text=Hover + keys | text=Hover + click", "t", 4, 28), (7, "text=Choose in Shop A", "r", 4, 40)]),
 "38-picture": ("flow-picture-2", 880, [], [(1, "text=Way 2: its picture on the screen", "l", 4, 38), (2, "text=Take Again in Shop A | text=Choose Another File…", "l", 4, 38), (3, "text=Find in Shop A | text=Remove Picture", "l", 4, 38),
    (4, "text=Closely", "l", 4, 38), (5, "sub=If several look alike", "b", 4, 30), (6, "text=Go button", "r", 4, 40)]),
 "39-blocks": ("flow-blocks-2", 880, [], [(1, "text=Block Log in", "r", 4, 40), (2, "text=Return values", "r", 4, 40), (3, "text=End block", "r", 4, 40), (4, "text=Wait until the picture shows", "r", 4, 80), (5, "text=If the picture isn't showing", "r", 4, 80), (6, "text=Run block Log in", "r", 4, 40)]),
 "40-scraper-step": ("flow-scraper-2", 880, [], [(1, "sub=Scrape the page open now", "r", 4, 40), (2, "text=Pull out one value into a variable", "l", 4, 38), (3, "text=All the text on the page", "l", 4, 38), (4, "text=A code (a one-time password)", "l", 4, 38), (5, "text=Keep looking for up to (seconds)", "l", 4, 38), (6, "sub=into Code", "r", 4, 40)]),
 "41-scrapers": ("scrapers", 880, [], [(1, "role=button:New Scraper", "b"), (2, "role=button:Import…", "b")]),
 "42-scraper-setup": ("scraper", 1760, [], [
    (1, "text=Addresses >> nth=0", "g"), (2, "role=button:Choose File… >> nth=0", "l", 4, 34), (3, "text=Share the addresses out between profiles", "g"),
    (4, "text=Things I pick on the page", "t", 4, 26), (5, "css=input[value='#grid > li.card']", "b", 4, 30), (6, "css=input[value='h3'] | css=input[value='img']", "g"),
    (7, "text=Text >> nth=0", "r", 4, 34), (8, "role=button:Find Items", "b"), (9, "role=button:Preview", "b"), (10, "role=button:Output Folder", "b"),
    (11, "text=More pages", "g"), (12, "text=Each item's own page", "g"), (13, "text=Pace and limits", "g"), (14, "text=Last run", "l", 4, 40)]),
 "43-scraper-pages": ("scraper-pages", 880, [], [(1, "text=Whole pages", "t", 4, 26), (2, "text=Title and description", "r", 4, 40), (3, "text=Text as Markdown", "r", 4, 40), (4, "text=Tables", "r", 4, 40)]),
 "44-proxies": ("proxies", 880, [], [(1, "role=button:Add Proxies", "b", 4, 30), (2, "css=.px-col-where >> nth=1 | text=Working >> nth=0", "t", 4, 30),
    (3, "text=Used by Shop A", "g"), (4, "sub=free to give out", "b", 4, 30), (5, "css=.px-mobile", "r", 4, 40), (6, "css=[aria-label^='More for'] >> nth=0", "l", 4, 30)]),
 "45-profile-check": ("profile-check", 880, [("wait", 1500)], [(1, "text=The proxy answers", "l", 4, 38), (2, "sub=Language el-GR", "l", 4, 38), (3, "role=button:Check Again", "b")]),
 "46-logins": ("logins", 880, [], [(1, "role=button:Add Login", "b"), (2, "label=Show the password for amazon.com", "t", 4, 26), (3, "label=Copy the password for amazon.com", "t", 4, 26),
    (4, "css=.lg-codebtn >> nth=1", "t", 4, 26), (5, "label=More for amazon.com", "r", 4, 30)]),
 "47-backup": ("backup", 880, [], [(1, "text=Password >> nth=0 | label=Password again", "l", 4, 38), (2, "role=button:Choose Where to Save…", "b")])
}

def locate(page, s):
    parts = s.split(" >> nth=")
    base, nth = parts[0], (int(parts[1]) if len(parts) > 1 else None)
    kind, _, val = base.partition("=")
    if kind == "text": loc = page.get_by_text(val, exact=True)
    elif kind == "sub": loc = page.get_by_text(val, exact=False)
    elif kind == "label": loc = page.get_by_label(val, exact=True)
    elif kind == "css": loc = page.locator(val)
    elif kind == "role":
        role, _, name = val.partition(":")
        loc = page.get_by_role(role, name=name, exact=True) if name else page.get_by_role(role)
    else: raise ValueError(s)
    if nth is not None: loc = loc.nth(nth)
    else: loc = loc.first
    return loc

async def shoot(browser, out, name, spec):
    screen, height, actions, marks = spec
    page = await browser.new_page(viewport={"width": 1400, "height": height}, device_scale_factor=1, color_scheme="light")
    await page.goto(URL.format(screen)); await page.wait_for_timeout(1300)
    for a in actions:
        if a[0] == "click": await locate(page, a[1]).click(timeout=3000); await page.wait_for_timeout(500)
        elif a[0] == "wait": await page.wait_for_timeout(a[1])
    found, missing = [], []
    for m in marks:
        n, loc_s, side = m[0], m[1], m[2]
        pad = m[3] if len(m) > 3 else 4
        gap = m[4] if len(m) > 4 else 46
        try:
            bs = [await locate(page, part.strip()).bounding_box(timeout=2500) for part in loc_s.split(" | ")]
            b = None if None in bs else {"x": min(q["x"] for q in bs), "y": min(q["y"] for q in bs),
                 "width": max(q["x"] + q["width"] for q in bs) - min(q["x"] for q in bs),
                 "height": max(q["y"] + q["height"] for q in bs) - min(q["y"] for q in bs)}
        except Exception:
            b = None
        if not b: missing.append((n, loc_s)); continue
        found.append({"n": n, "x": b["x"], "y": b["y"], "w": b["width"], "h": b["height"], "side": side, "pad": pad, "gap": gap})
    await page.evaluate(DRAW_JS, found)
    path = f"{out}/{name}.png"
    await page.screenshot(path=path)
    await page.close()
    try:
        from PIL import Image
        Image.open(path).convert("RGB").quantize(256, method=Image.Quantize.MEDIANCUT).save(path, optimize=True)
    except ImportError:
        pass
    return missing

async def main():
    out = os.path.join(ROOT, "docs", "images"); want = sys.argv[1:] or list(S)
    os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=EXE) if EXE else await p.chromium.launch()
        for name in want:
            miss = await shoot(b, out, name, S[name])
            print(name, "ok" if not miss else f"marks not found: {miss}")
        await b.close()

asyncio.run(main())
