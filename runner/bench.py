"""The input bench: a local page that records everything a site can observe about input.

Two uses. A person does the tasks by hand (`python3 bench.py serve`, open the printed address with
`?mode=human&label=trackpad`): the capture is the ground truth the scorer's limits are calibrated on.
Masq's own input (`hands`) does the same tasks on each engine and has to pass the same scorer.

    python3 bench.py run <engine> [--visible] [--save]    the scorer's table for Masq's hands on that engine
    python3 bench.py gate <engine> [--visible] [--save]   the same, then judge.py's sweep; exits 1 on a failed check
    python3 bench.py human <engine> [--short]             opens the bench for a person to do by hand (about ten minutes)
    python3 bench.py serve [port]                         only serves it: open the printed address in any browser here
    python3 bench.py add <file>...                        takes in recordings people sent back (bench.html opened as a file
                                                          hands them one), and says whether each is whole
    python3 bench.py people                               everyone collected so far, and whose is not whole

A person's full session has four parts an automated run doesn't (more typing, reading, choosing, six small things);
the scorer and the sweep leave those out, so people and Masq are compared on the same tasks. Recordings collected
from people are kept in fixtures/people; fixtures/human stays the set the scorer's limits are held to.
"""
from __future__ import annotations

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
PAGE = HERE / "bench.html"
CAPTURES = HERE / "fixtures" / "human"     # the recordings the scorer's limits are held to (tests read these)
PEOPLE = HERE / "fixtures" / "people"      # every recording collected from people, until the model is fitted to them


def _safe(label: str) -> str:
    return "".join(c for c in label if c.isalnum() or c in "-_")[:40] or "capture"


def serve(port: int = 0, captures: Path = PEOPLE) -> tuple[ThreadingHTTPServer, int]:
    """Serves the bench on 127.0.0.1 and stores posted captures. Returns the server and its port."""

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_a: Any) -> None:
            pass

        def do_GET(self) -> None:
            if urlparse(self.path).path not in ("/", "/bench.html"):
                self.send_error(404)
                return
            body = PAGE.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:
            u = urlparse(self.path)
            if u.path != "/capture":
                self.send_error(404)
                return
            n = int(self.headers.get("Content-Length") or 0)
            if not 0 < n < 60_000_000:
                self.send_error(413)
                return
            try:
                data = json.loads(self.rfile.read(n))
            except ValueError:
                self.send_error(400)
                return
            q = parse_qs(u.query)
            if (q.get("mode") or [""])[0] == "human":  # a person's recording is kept
                label = _safe((q.get("label") or ["capture"])[0])
                sid = _safe((q.get("sid") or [""])[0]) if q.get("sid") else time.strftime("%Y%m%d-%H%M%S")
                captures.mkdir(parents=True, exist_ok=True)
                part = captures / f"{label}-{sid}.partial"      # sent after each part, so a tab closed early still leaves what was done
                if q.get("part"):
                    part.write_text(json.dumps(data, separators=(",", ":")))
                else:
                    out = captures / f"{label}-{sid}.json"
                    out.write_text(json.dumps(data, separators=(",", ":")))
                    part.unlink(missing_ok=True)
                    print(f"saved {out} ({len(data.get('events') or [])} events)", file=sys.stderr, flush=True)
            else:  # an automated run collects its own
                run = (q.get("run") or [""])[0]
                server.results[run] = data
                waiter = server.waiters.pop(run, None)
                if waiter:
                    waiter.set()
            self.send_response(204)
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.results, server.waiters = {}, {}  # type: ignore[attr-defined]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


async def collect(page: Any, server: Any, run: str = "", timeout: float = 15.0) -> dict:
    """What the bench page recorded so far in an automated run."""
    import asyncio

    done = threading.Event()
    server.results.pop(run, None)
    server.waiters[run] = done
    await page.evaluate("document.dispatchEvent(new CustomEvent('masq-bench-dump'))")
    if not await asyncio.get_event_loop().run_in_executor(None, done.wait, timeout):
        raise TimeoutError("The bench page didn't report its recording.")
    return server.results.pop(run)


from focus import front_app, hand_back, refocus  # noqa: E402,F401


def load(path: Path | str) -> dict:
    """A recording from disk: plain, or the gzipped file the page hands a person when no bench server is behind it."""
    import gzip

    raw = Path(path).read_bytes()
    return json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)


def summary(cap: dict) -> dict:
    """What a person's recording holds, and what is missing from it for fitting the model: `missing` empty means it
    is whole and they needn't do it again. `notes` are things worth knowing that don't spoil it."""
    import humanscore

    ev, marks = cap.get("events") or [], cap.get("marks") or []
    count: dict[str, int] = {}
    for e in ev:
        count[e["k"]] = count.get(e["k"], 0) + 1
    named: dict[str, int] = {}
    for m in marks:
        named[m["n"]] = named.get(m["n"], 0) + 1
    parts: dict[str, float] = {}
    for name, a, b in humanscore.spans(cap):
        parts[name] = round(parts.get(name, 0.0) + (b - a) / 1000, 1)
    keys = [e for e in ev if e["k"] == "kd" and not e.get("rep")]
    own = sum(1 for e in keys if e.get("g") in ("w-4", "w-5"))
    ua = cap.get("ua") or ""
    browser = next((f"{name} {ua.split(tag)[1].split('.')[0]}" for name, tag in (("Firefox", "Firefox/"), ("Edge", "Edg/"), ("Chrome", "Chrome/")) if tag in ua), "another browser")
    system = "Windows" if "Windows" in ua else "macOS" if "Mac OS X" in ua else "Linux" if "Linux" in ua else "another system"
    skipped = [m["what"] for m in marks if m["n"] == "did" and m.get("how") == "skipped"]
    out = {"label": cap.get("label") or "", "sid": cap.get("sid") or "", "device": cap.get("device") or "", "who": cap.get("who") or {}, "browser": browser,
           "system": system, "dpr": cap.get("dpr"), "minutes": round(max([e["t"] for e in ev] or [0]) / 60000, 1), "parts": parts,
           "trials": named.get("hit", 0), "keys": len(keys), "keys_own_words": own, "moves": count.get("pm", 0) or count.get("mm", 0),
           "wheel_steps": count.get("wh", 0), "scrolls": count.get("sc", 0), "drags": named.get("drop", 0), "double_clicks": count.get("dc", 0),
           "right_clicks": count.get("cm", 0), "long_presses": named.get("hold_full", 0), "skipped": skipped}
    missing, notes = [], []
    whole = cap.get("v", 1) >= 2 and cap.get("mode") == "human" and not cap.get("short")
    if not whole:
        notes.append("an older or short recording: it has the drills only, not the four longer parts")
    else:
        if not cap.get("complete"):
            missing.append(f"stopped before the end (the last part reached was {list(parts)[-1] if parts else 'the start'})")
        absent = [x for x in cap.get("parts") or [] if x not in parts]
        if absent and cap.get("complete"):
            missing.append("parts not done: " + ", ".join(absent))
        if any(not (cap.get("who") or {}).get(k) for k in ("device", "hand", "keyboard", "typing")):
            missing.append("the four questions at the start weren't all answered")
        for what, got, need in (("pointing targets", out["trials"], 40), ("keys typed", out["keys"], 450), ("keys in their own words", own, 100),
                                ("pointer moves", out["moves"], 1500), ("drags", out["drags"], 3)):
            if got < need:
                missing.append(f"{what}: {got}, where a whole session has {need} or more")
        if not out["wheel_steps"] and not out["scrolls"]:
            missing.append("no scrolling was recorded")
    if browser == "another browser" or "Mobi" in ua or "Android" in ua:
        missing.append("done in a browser or on a device Masq doesn't imitate (it needs Chrome, Edge or Firefox on a computer)")
    if out["scrolls"] and not out["wheel_steps"]:
        notes.append("scrolled without a wheel or trackpad (the scrollbar or the keyboard)")
    if skipped:
        notes.append("left out: " + ", ".join(skipped))
    if (cap.get("env") or {}).get("zoom") not in (None, 1):
        notes.append("the page was zoomed")
    lay = (cap.get("env") or {}).get("layout") or {}
    if lay and (lay.get("KeyQ"), lay.get("KeyW"), lay.get("KeyY")) != ("q", "w", "y"):
        notes.append("not a QWERTY keyboard")
    return {**out, "missing": missing, "notes": notes, "ok": not missing}


def told(s: dict) -> str:
    """A recording's summary in a few lines a person can read."""
    who = s["who"]
    head = f"{s['label'] or 'unnamed'}: {s['device'] or 'device not said'}, {s['system']}, {s['browser']}, {s['minutes']} min"
    said = ", ".join(str(who[k]) for k in ("hand", "keyboard", "typing") if who.get(k))
    body = (f"  {s['trials']} targets, {s['keys']} keys ({s['keys_own_words']} in their own words), {s['moves']} pointer moves, {s['wheel_steps']} wheel steps, "
            f"{s['drags']} drags, {s['double_clicks']} double clicks, {s['right_clicks']} right clicks, {s['long_presses']} long presses")
    lines = [head + (f" ({said})" if said else ""), body]
    lines += [f"  MISSING: {m}" for m in s["missing"]] + [f"  note: {n}" for n in s["notes"]]
    lines.append("  whole: nothing more is needed from this person" if s["ok"] else "  not whole: ask them to do it again")
    return "\n".join(lines)


def add(paths: list[str], into: Path = PEOPLE) -> list[dict]:
    """Takes in recordings people sent back as files. One file per session (a second copy of the same session replaces the first)."""
    out = []
    into.mkdir(parents=True, exist_ok=True)
    for path in paths:
        cap = load(path)
        s = summary(cap)
        name = _safe("-".join(x for x in (s["label"] or "person", s["device"]) if x)) + "-" + (_safe(s["sid"]) or time.strftime("%Y%m%d-%H%M%S"))
        (into / f"{name}.json").write_text(json.dumps(cap, separators=(",", ":")))
        out.append({**s, "file": str(into / f"{name}.json")})
    return out


def people(folder: Path = PEOPLE) -> list[dict]:
    """Every recording collected so far, whole or cut short, newest last."""
    out = []
    for path in sorted(list(folder.glob("*.json")) + list(folder.glob("*.partial")), key=lambda f: f.stat().st_mtime) if folder.is_dir() else []:
        try:
            out.append({**summary(load(path)), "file": str(path)})
        except (ValueError, KeyError, OSError) as e:
            out.append({"file": str(path), "ok": False, "missing": [f"can't be read: {e}"], "notes": []})
    return out


LINE_A = "the quick brown fox jumps over the lazy dog near the quiet river bank"
LINE_B = "On Tuesday, Maria paid $45.90 for 3 tickets to Lisbon. Isn't that great?"


def simulate(seed: int, *, trials: int = 48, model: Any = None, rng_seed: int | None = None, gecko: bool = False,
             trackpad: bool = False) -> dict:
    """A recording as the bench page would make it, built from the model's plans with no browser: pointing
    trials, the typed lines and a scroll. For tests and for tuning. `model`: hands, or a stand-in with the same
    planning functions (the tests swap parts of it out)."""
    import math
    import random

    import hands as real

    H = model or real
    who = H.persona(seed)
    rng = random.Random(seed * 7 + 1 if rng_seed is None else rng_seed)
    ev: list[dict] = []
    marks: list[dict] = []
    period, lag, last = 1000 / 60, [24.4], [0.0]

    def next_lag() -> float:
        target = rng.uniform(4.0, 19.0) if rng.random() < 0.035 else rng.gauss(24.4, 1.5)
        lag[0] = min(27.6, max(3.0, 0.45 * lag[0] + 0.55 * target))
        return lag[0]

    snap = getattr(H, "on_grid", real.on_grid)
    creep = getattr(H, "HOLD_DRIFT", real.HOLD_DRIFT)

    def mouse(k: str, t: float, ts: float, x: float, y: float, bs: int, g: str, **more: Any) -> None:
        px, py = (x, y) if k == "pm" and not gecko else (math.floor(x), math.floor(y))   # pointer events keep the fraction (Chromium)
        prev = next((e for e in reversed(ev) if e["k"] == "mm"), None) if k == "mm" else None
        ev.append({"t": t, "ts": ts, "k": k, "x": px, "y": py, "sx": px, "sy": py + 87, "mx": px - prev["x"] if prev else 0,
                   "my": py - prev["y"] if prev else 0, "b": 0, "bs": bs, "tr": 1, "g": g, **more})

    t, pos = 1000.0, (600.0, 380.0)
    combos = [(w, d) for _ in range(max(1, trials // 12)) for w in (14, 28, 56, 110) for d in (130, 320, 620)]
    rng.shuffle(combos)
    frames: list[float] = []
    for i, (w, d) in enumerate(combos):
        ang = rng.uniform(0, 2 * math.pi)
        cx, cy = pos[0] + math.cos(ang) * d, pos[1] + math.sin(ang) * d
        marks.append({"t": t, "n": "shown", "i": i, "cx": cx, "cy": cy, "w": w})
        t += H._lognorm(rng, who.react * who.think, 0.33, 90, 1200) + 45
        tx, ty = H.aim(rng, {"x": cx - w / 2, "y": cy - w / 2, "width": w, "height": w}, pos, "round")
        path = H.plan_travel(who, rng, pos, (tx, ty), w)
        pos, rested = snap(tx, ty), None
        for frame, stamp, x, y, _done in H.frame_samples(path, math.ceil(t / period) * period, period, next_lag, snap, last[0]):
            mouse("mm", frame + 0.3, stamp, x, y, 0, "arena")
            mouse("pm", frame + 0.3, stamp, x, y, 0, "arena", ce=1, pt="mouse", pr=0)
            frames.append(frame)
            last[0], t = stamp, frame
            rested = None if math.hypot(x - pos[0], y - pos[1]) > 2.0 else frame if rested is None else rested
        t = max(t + 4.0, (t if rested is None else rested) + H._lognorm(rng, who.dwell, 0.38, 48, 700))   # as hands.rest: from arrival
        lag_ = rng.uniform(1.8, 3.4)                     # a press reaches the page a few ms after it is made
        mouse("pd", t + lag_, t, pos[0], pos[1], 1, "target", pt="mouse", pr=0.5)
        mouse("md", t + lag_, t, pos[0], pos[1], 1, "target")
        held = H._lognorm(rng, who.hold, 0.24, 46, 190)
        if held >= 60 and rng.random() < creep:          # as hands.hold: the pointer creeps a count or two under the finger
            ang = rng.uniform(0, 2 * math.pi)
            step = real.POINTER_STEP * rng.choice((1, 1, 2, 2, 3, 4)) if not gecko else 1.0
            pos = snap(pos[0] + math.cos(ang) * step, pos[1] + math.sin(ang) * step)
            at = math.ceil((t + max(30.0, held * rng.uniform(0.3, 0.8))) / period) * period
            mouse("mm", at + 0.3, max(at - 24.4, t + 3.0), pos[0], pos[1], 1, "target")
            mouse("pm", at + 0.3, max(at - 24.4, t + 3.0), pos[0], pos[1], 1, "target", ce=1, pt="mouse", pr=0.5)
            held = max(held, at + 6.0 - t)
        t += held
        lag_ = rng.uniform(1.4, 2.8)
        mouse("pu", t + lag_, t, pos[0], pos[1], 0, "target", pt="mouse", pr=0)
        mouse("mu", t + lag_, t, pos[0], pos[1], 0, "target")
        mouse("cl", t + lag_, t, pos[0], pos[1], 0, "target", d=1)
        marks.append({"t": t + lag_ + 0.5, "n": "hit", "i": i})

    typed = {}
    memory: dict = {}
    for field, text in (("f-a", LINE_A), ("f-b", LINE_B)):
        t += 900
        value: list[str] = []
        shift = word = False
        for at, op, key in H.plan_typing(who, rng, text, memory=memory, word_fix=not gecko):
            if key in ("Alt", "Control"):                # held with Backspace: a whole word goes
                word = op == "down"
                ev.append({"t": t + at + rng.uniform(1.6, 3.2), "ts": t + at, "k": "kd" if word else "ku", "key": key, "code": f"{key}Left", "rep": 0, "sh": 0, "tr": 1, "g": field})
                continue
            if key == "Shift":
                shift = op == "down"
                ev.append({"t": t + at + rng.uniform(1.6, 3.2), "ts": t + at, "k": "kd" if op == "down" else "ku", "key": "Shift", "code": "ShiftLeft", "rep": 0, "sh": int(shift), "tr": 1, "g": field})
                continue
            ch = next((c for c, (code, sh) in H.KEYS.items() if code == key and sh == shift), None) if op != "insert" else key
            name = "Backspace" if key == "Backspace" else ch or key
            if op == "up":
                ev.append({"t": t + at + rng.uniform(1.6, 3.2), "ts": t + at, "k": "ku", "key": name, "code": key, "rep": 0, "sh": int(shift), "tr": 1, "g": field})
                continue
            ev.append({"t": t + at + rng.uniform(1.6, 3.2), "ts": t + at, "k": "kd", "key": name, "code": key, "rep": 0, "sh": int(shift), "tr": 1, "g": field})
            if key == "Backspace" and word:
                while value and value[-1] != " ":
                    value.pop()
                ev.append({"t": t + at, "ts": t + at, "k": "in", "it": "deleteWordBackward", "tr": 1, "g": field})
            elif key == "Backspace":
                value[-1:] = []
                ev.append({"t": t + at, "ts": t + at, "k": "in", "it": "deleteContentBackward", "tr": 1, "g": field})
            elif ch:
                value.append(ch)
                ev.append({"t": t + at, "ts": t + at, "k": "in", "it": "insertText", "data": ch, "tr": 1, "g": field})
        typed[field[-1]] = "".join(value)
        t = max(e["t"] for e in ev) + 400
    marks.append({"t": t, "n": "typed", **typed})

    t += 1200
    y = 0.0
    steps = [(at, dy, dx) for at, dy, dx in H.plan_trackpad(who, rng, 2600)] if trackpad else [(at, dy, 0.0) for at, dy in H.plan_wheel(who, rng, 2600, lines=gecko)]
    for at, dy, dx in steps:
        wy = -3 * dy if gecko or trackpad else (-120 if dy > 0 else 120)
        ev.append({"t": t + at + rng.uniform(1.3, 6.0), "ts": t + at, "k": "wh", "x": 600, "y": 400, "dx": dx, "dy": dy, "dm": 0, "wy": wy, "tr": 1, "g": "article"})
        y += dy
        ev.append({"t": t + at + 20, "k": "sc", "y": y, "x": 0})
    ev.sort(key=lambda e: e["t"])
    frame_list = []
    f = 0.0
    end = ev[-1]["t"] + 50
    while f < end:
        frame_list.append(f)
        f += period
    return {"v": 1, "mode": "simulated", "ua": "Gecko/20100101 Firefox/156.0" if gecko else "Chrome/155.0.0.0 Safari/537.36", "events": ev, "marks": marks, "frames": frame_list, "expect": {"a": LINE_A, "b": LINE_B}}


async def drive(page: Any, hands: Any, server: Any, port: int, run: str = "auto", reps: int = 4) -> dict:
    """Does every bench task with `hands` and returns what the page recorded."""
    import asyncio

    import hands as hands_mod

    await page.goto(f"http://127.0.0.1:{port}/?run={run}&reps={reps}")
    w, h, dpr = await page.evaluate("[innerWidth, innerHeight, devicePixelRatio]")
    hands.dpr = dpr
    await hands.enter((w, h))

    async def box(sel: str) -> dict:
        b = await page.locator(sel).bounding_box()
        if not b:
            raise RuntimeError(f"The bench has no {sel}")
        return b

    async def task() -> str:
        return await page.evaluate("document.documentElement.dataset.task || ''")

    async def into_view(sel: str) -> dict:
        return await hands.bring_into_view(lambda: page.locator(sel).bounding_box(), h) or await box(sel)

    began = time.time()

    def note(what: str) -> None:
        print(f"bench: {time.time() - began:5.0f}s {what}", file=sys.stderr, flush=True)

    note(f"window {w}x{h} dpr {dpr}")
    await hands.pause(700)
    await hands.click(await box("#start"))
    seen, waited = None, 0.0
    while await task() == "point":
        count = await page.locator("#count").inner_text()
        if count == seen:
            await asyncio.sleep(0.02)
            waited += 0.02
            if waited < 3.0:
                continue
            note(f"no progress at {count}: pressing the target again")   # a press that missed (the window was moved or covered)
        seen, waited, shown = count, 0.0, time.time()
        target = await box("#target")
        await hands.sync()                               # the frame probe too is part of reacting, not added to it
        react = hands_mod._lognorm(hands.rng, hands.p.react * hands.p.think, 0.33, 90, 1200) / 1000
        await asyncio.sleep(max(0.0, shown + react - time.time()))
        await hands.click(target, kind="round")
        await asyncio.sleep(0.03)
    note("pointing done")

    for sel, text, exact in (("#f-name", "Marina", False), ("#f-a", LINE_A, False), ("#f-b", LINE_B, False),
                             ("#f-mail", "marina.k82@example.com", False), ("#f-pass", "Tr4vel!2026x", True)):
        await hands.click(await into_view(sel), kind="field")
        await hands.type(text, exact=exact)
        await hands.pause(450)
    await hands.click(await into_view("#type-next"))
    await hands.pause(900)
    note("typing done")

    await hands.move_to(w * hands.rng.uniform(0.35, 0.6), h * hands.rng.uniform(0.4, 0.7), 300)
    await hands.click(await into_view("#scroll-goal"))
    await hands.pause(800)
    note("scrolling done")

    grip, zone = await box("#handle"), await box("#zone")
    start = (grip["x"] + grip["width"] * hands.rng.uniform(0.35, 0.65), grip["y"] + grip["height"] * hands.rng.uniform(0.35, 0.65))
    await hands.drag(start, (zone["x"] + zone["width"] * hands.rng.uniform(0.3, 0.7), start[1] + hands.rng.uniform(-4, 4)), land=zone["width"])
    await hands.pause(500)
    card, bin_ = await box("#card"), await box("#bin")
    start = (card["x"] + card["width"] * hands.rng.uniform(0.3, 0.7), card["y"] + card["height"] * hands.rng.uniform(0.3, 0.7))
    await hands.drag(start, (bin_["x"] + bin_["width"] * hands.rng.uniform(0.35, 0.65), bin_["y"] + bin_["height"] * hands.rng.uniform(0.35, 0.65)), land=80)
    for _ in range(100):
        if await task() == "misc":
            break
        await asyncio.sleep(0.05)
    await hands.pause(700)
    note("dragging done")

    await hands.hover(await box("#menu > span"), hands.rng.uniform(0.25, 0.5))
    await hands.click(await box("#menu-item"))
    await hands.pause(500)
    await hands.click(await into_view("#dbl"), count=2)
    await hands.pause(500)
    note("menu and double click done")
    labels = await page.locator("#sel option").all_inner_texts()
    await hands.choose(await into_view("#sel"), labels, labels.index("Portugal"))
    await hands.pause(500)
    note("dropdown done: " + await page.locator("#sel").input_value())
    await hands.click(await into_view("#chk"))
    await hands.pause(400)
    await hands.click(await into_view("#finish"))
    for _ in range(200):
        if run in server.results:
            break
        await asyncio.sleep(0.05)
    cap = server.results.pop(run) if run in server.results else await collect(page, server, run)
    cap["expect"] = {"a": LINE_A, "b": LINE_B}
    return cap


async def run_engine(engine: str, engines_dir: str, *, headless: bool = True, seed: int = 51234, reps: int = 4,
                     state_dir: Path | None = None, keep_focus: bool = True, key: str = "") -> dict:
    """Runs the whole bench with Masq's hands in a throwaway profile on `engine`; returns the recording.
    `key`: the license key for CloakBrowser or Clearcote (a seat is held for the few minutes this takes)."""
    import random
    import shutil
    import tempfile

    import engines
    import hands as hands_mod

    server, port = serve(0)
    udd = tempfile.mkdtemp(prefix="masq-bench-")
    profile = {"engine": engine, "fingerprint_seed": seed, "user_data_dir": udd, "proxy": "", "geoip": False, "timezone": "", "locale": "",
               "screen_w": 0, "screen_h": 0, "humanize": False, "launch_args": [], "extension_paths": []}
    front = front_app() if not headless and keep_focus else None
    if engine in ("cloak", "clearcote"):
        import runner   # the same launch path a profile takes

        settings = {"license_key": key, "license_keys": [key], "clearcote_key": key, "clearcote_keys": [key], "release_channel": "stable"}
        ctx = await runner.open_context(profile, settings, {"engines_dir": engines_dir}, Path(udd), headless=headless, offline=True)
    else:
        ctx = await engines.launch(profile, engines_dir, Path(udd), headless=headless, offline=True)
    stop = hand_back(front)      # a new window takes the keyboard about a second after launch: hand it back
    try:
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        cdp = await ctx.new_cdp_session(page) if engine != "aliasmode-firefox" else None
        h = hands_mod.Hands(page, hands_mod.load_persona(state_dir, seed), engine=engine, cdp=cdp, probe=page.evaluate, rng=random.Random())
        return await drive(page, h, server, port, reps=reps)
    finally:
        stop.set()
        try:
            await ctx.close()
        except Exception:
            pass
        server.shutdown()
        shutil.rmtree(udd, ignore_errors=True)


async def human_session(engine: str, engines_dir: str, wait_s: float = 2700.0, short: bool = False) -> Path | None:
    """Opens the bench in a throwaway profile on `engine` for a person to do by hand; returns the saved capture."""
    import asyncio
    import shutil
    import tempfile

    import engines

    server, port = serve(0)
    before = set(PEOPLE.glob("*.json")) if PEOPLE.is_dir() else set()
    udd = tempfile.mkdtemp(prefix="masq-bench-")
    profile = {"engine": engine, "fingerprint_seed": 51234, "user_data_dir": udd, "proxy": "", "geoip": False,
               "timezone": "", "locale": "", "screen_w": 0, "screen_h": 0, "humanize": False, "launch_args": [], "extension_paths": []}
    ctx = await engines.launch(profile, engines_dir, Path(udd), offline=True)
    try:
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        await page.goto(f"http://127.0.0.1:{port}/?mode=human&label={_safe(engine)}{'&short=1' if short else ''}")
        deadline = time.time() + wait_s
        while time.time() < deadline and not page.is_closed():
            new = (set(PEOPLE.glob("*.json")) if PEOPLE.is_dir() else set()) - before
            if new:
                await asyncio.sleep(1.5)
                return sorted(new)[-1]
            await asyncio.sleep(0.5)
        return None
    finally:
        try:
            await ctx.close()
        except Exception:
            pass
        server.shutdown()
        shutil.rmtree(udd, ignore_errors=True)


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] in ("run", "gate"):
        import asyncio
        import os

        import humanscore

        _pydeps = HERE.parent / "build" / "pydeps"
        if _pydeps.is_dir():
            sys.path.append(str(_pydeps))
        _dir = os.environ.get("MASQ_ENGINES_DIR") or os.path.expanduser("~/Library/Application Support/Masq/engines")
        _cap = asyncio.run(run_engine(sys.argv[2], _dir, headless="--visible" not in sys.argv, reps=int(os.environ.get("BENCH_REPS") or 4),
                                      key=os.environ.get("MASQ_BENCH_KEY") or ""))
        if "--save" in sys.argv:
            (HERE / "fixtures").mkdir(exist_ok=True)
            (HERE / "fixtures" / f"hands-{_safe(sys.argv[2])}.json").write_text(json.dumps(_cap, separators=(",", ":")))
        _res = humanscore.checks(_cap)
        sys.stdout = sys.__stdout__   # importing the runner sends prints to its log
        print(humanscore.table(_res), flush=True)
        _known = [c for c in _res if c.get("known")]
        print(f"\n{sum(1 for c in _res if c['ok'])} passed, {sum(1 for c in _res if c['ok'] is False and not c.get('known'))} failed, "
              f"{len(_known)} known engine limit{'' if len(_known) == 1 else 's'}, {sum(1 for c in _res if c['ok'] is None)} not measured", flush=True)
        for c in _known:
            print(f"  known limit: {c['label']}: {c['known']}", flush=True)
        if sys.argv[1] == "gate":   # before a release, and after any engine or browser update: the checks, then everything else
            import judge

            _theirs = judge.people(judge.family(_cap))
            print("\nAnything else that tells this run from a person's (0.5 can't, 0 or 1 always can):", flush=True)
            print(judge.report(judge.sweep(_cap, _theirs)) if _theirs else "no recording by a person for this browser family", flush=True)
            sys.exit(1 if any(c["ok"] is False and not c.get("known") for c in _res) else 0)
    elif len(sys.argv) > 2 and sys.argv[1] == "human":
        import asyncio
        import os

        _pydeps = HERE.parent / "build" / "pydeps"
        if _pydeps.is_dir():
            sys.path.append(str(_pydeps))
        _dir = os.environ.get("MASQ_ENGINES_DIR") or os.path.expanduser("~/Library/Application Support/Masq/engines")
        _saved = asyncio.run(human_session(sys.argv[2], _dir, short="--short" in sys.argv))
        print(f"{_saved}\n{told(summary(load(_saved)))}" if _saved else "no recording was saved", flush=True)
    elif len(sys.argv) > 2 and sys.argv[1] == "add":
        for _s in add(sys.argv[2:]):
            print(f"{told(_s)}\n  kept as {_s['file']}", flush=True)
    elif len(sys.argv) > 1 and sys.argv[1] == "people":
        _all = people()
        for _s in _all:
            print(told(_s) if "label" in _s else f"{_s['file']}: {_s['missing'][0]}", flush=True)
        print(f"\n{sum(1 for x in _all if x['ok'])} whole, {sum(1 for x in _all if not x['ok'])} not, in {PEOPLE}", flush=True)
    elif len(sys.argv) > 1 and sys.argv[1] == "serve":
        _server, _port = serve(int(sys.argv[2]) if len(sys.argv) > 2 else 8765)
        print(f"http://127.0.0.1:{_port}/", flush=True)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
