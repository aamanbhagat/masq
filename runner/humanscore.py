"""Scores a bench recording (bench.html) against what real input looks like.

`features()` turns everything the page observed into numbers; `checks()` compares each with the limits
in humanize_spec.json. The limits start from published human-factors results and are widened to hold
every real capture in fixtures/human, so the same scorer accepts people and rejects scripts.
Pure: no browser, no clock, no randomness.
"""
from __future__ import annotations

import bisect
import json
import math
import re
import statistics as st
from collections import Counter
from pathlib import Path
from typing import Any

SPEC = Path(__file__).resolve().parent / "humanize_spec.json"
LEFT = set("qwertasdfgzxcvb12345`~!@#$%")
RIGHT = set("yuiophjklnm67890-=[]\\;',./^&*()_+{}|:\"<>?")


def _q(v: list[float], p: float) -> float | None:
    if not v:
        return None
    s = sorted(v)
    return s[min(len(s) - 1, int(len(s) * p))]


def _med(v: list[float]) -> float | None:
    return st.median(v) if v else None


def _cv(v: list[float]) -> float | None:
    return st.pstdev(v) / st.mean(v) if len(v) > 1 and st.mean(v) else None


def _sd(v: list[float]) -> float | None:
    return st.pstdev(v) if len(v) > 1 else None


def _frac(hits: int, total: int) -> float | None:
    return hits / total if total else None


def _regress(xs: list[float], ys: list[float]) -> tuple[float, float, float] | None:
    if len(xs) < 8 or len(set(round(x, 3) for x in xs)) < 3:
        return None
    mx, my = st.mean(xs), st.mean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    if not sxx or not syy:
        return None
    slope = sxy / sxx
    return my - slope * mx, slope, sxy * sxy / (sxx * syy)


def _speeds(path: list[dict], end_ts: float) -> list[float]:
    """Speed on a 10 ms grid (px per 10 ms), lightly smoothed, so recordings at different rates compare."""
    ts = [e["ts"] for e in path]
    grid, t = [], ts[0]
    while t <= end_ts and len(grid) < 2000:
        j = min(len(ts) - 2, max(0, bisect.bisect_right(ts, t) - 1))
        a, b = path[j], path[j + 1]
        f = 0.0 if b["ts"] == a["ts"] else min(1.0, max(0.0, (t - a["ts"]) / (b["ts"] - a["ts"])))
        grid.append((a["x"] + (b["x"] - a["x"]) * f, a["y"] + (b["y"] - a["y"]) * f))
        t += 10
    v = [math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(grid, grid[1:])]
    return [(v[max(0, k - 1)] + v[k] + v[min(len(v) - 1, k + 1)]) / 3 for k in range(len(v))]


def _bursts(vs: list[float], vmax: float) -> int:
    """Separate pushes in a speed profile: a peak counts when speed fell by a quarter between it and the last
    one (so sampling ripple on one smooth push is not counted)."""
    count, last_peak, low = 0, 0.0, 0.0
    for k in range(1, len(vs) - 1):
        low = min(low, vs[k]) if count else 0.0
        if vs[k] > vs[k - 1] and vs[k] >= vs[k + 1] and vs[k] > 0.12 * vmax:
            if not count or low < 0.75 * min(last_peak, vs[k]):
                count += 1
                last_peak, low = vs[k], vs[k]
            elif vs[k] > last_peak:
                last_peak, low = vs[k], vs[k]
    return count


# The parts only a person's full session has (bench.html): more typing, reading, choosing, six small things. They are
# there for fitting the model to many people; the checks below are about the tasks Masq's hands do too.
EXTRA = ("words", "read", "shop", "more")


def trackpad(wh: list[dict]) -> dict[str, Any]:
    """A Mac trackpad's wheel stream (measured, fixtures/people PG7M4C): swipes of steps one screen frame apart, in whole
    pixels with a wheelDelta 3 times as large, that start small, peak, and glide down."""
    swipes, cur = [], []
    for e in wh:
        if cur and (e["ts"] - cur[-1]["ts"] > 40 or (e["dy"] > 0) != (cur[-1]["dy"] > 0) and e["dy"] and cur[-1]["dy"]):
            swipes.append(cur)
            cur = []
        cur.append(e)
    swipes.append(cur)
    real = [sw for sw in swipes if len(sw) >= 3]
    shaped = sum(1 for sw in real for e in sw if abs(e["dy"] - round(e["dy"])) < 0.01 and abs(abs(e["wy"]) - 3 * abs(e["dy"])) <= 0.6)
    glides = []
    for sw in real:
        d = [abs(e["dy"]) for e in sw]
        tail = d[d.index(max(d)):]
        if len(tail) >= 6:
            glides.append(sum(1 for a, b in zip(tail, tail[1:]) if b <= a) / (len(tail) - 1))
    gaps = [b["ts"] - a["ts"] for sw in real for a, b in zip(sw, sw[1:])]
    return {"pad_shape": shaped / len(wh), "pad_start": _frac(sum(1 for sw in real if abs(sw[0]["dy"]) <= 8), len(real)),
            "pad_glide": _med(glides), "pad_frame_steps": _frac(sum(1 for g in gaps if 10 <= g <= 24), len(gaps))}


def spans(cap: dict) -> list[tuple[str, float, float]]:
    """(part, start, end) in page ms for each part of a session, in the order they were done."""
    tasks = [m for m in cap.get("marks") or [] if m.get("n") == "task"]
    last = max([e["t"] for e in cap.get("events") or []] + [m["t"] for m in cap.get("marks") or []], default=0.0) + 1
    return [(m["name"], m["t"], tasks[i + 1]["t"] if i + 1 < len(tasks) else last) for i, m in enumerate(tasks)]


def drills(cap: dict) -> dict:
    """The recording without the parts only a person's full session has."""
    cut = [(a, b) for name, a, b in spans(cap) if name in EXTRA]
    if not cut:
        return cap

    def kept(t: float) -> bool:
        return not any(a <= t < b for a, b in cut)
    return {**cap, "events": [e for e in cap["events"] if kept(e["t"])], "marks": [m for m in cap["marks"] if kept(m["t"])],
            "frames": [f for f in cap.get("frames") or [] if kept(f)]}


def trials(cap: dict) -> list[dict]:
    """One row per pointing trial: how the pointer got from the last click to the target and pressed."""
    ev, marks = cap["events"], cap["marks"]
    shown = {m["i"]: m for m in marks if m["n"] == "shown"}
    hits = {m["i"]: m for m in marks if m["n"] == "hit"}
    mm = [e for e in ev if e["k"] == "mm"]
    md = [e for e in ev if e["k"] == "md"]
    mu = [e for e in ev if e["k"] == "mu"]
    mmt = [e["ts"] for e in mm]
    rows = []
    for i in sorted(hits):
        if i not in shown:
            continue
        s, h = shown[i], hits[i]
        press = max((e for e in md if e["ts"] <= h["t"] + 1 and e.get("g") == "target"), key=lambda e: e["ts"], default=None)
        if not press:
            continue
        rel = next((e for e in mu if e["ts"] >= press["ts"]), None)
        a, b = bisect.bisect_left(mmt, s["t"] - 5), bisect.bisect_right(mmt, press["ts"])
        seg = mm[a:b]
        if len(seg) < 4:
            rows.append({"i": i, "teleport": True, "W": s["w"]})
            continue
        start = mm[a - 1] if a > 0 else seg[0]
        x0, y0 = start["x"], start["y"]
        dist, width = math.hypot(s["cx"] - x0, s["cy"] - y0), s["w"]
        onset = next((e for e in seg if math.hypot(e["x"] - x0, e["y"] - y0) > 3), seg[0])
        path = [e for e in seg if e["ts"] >= onset["ts"]]
        if len(path) < 3:
            rows.append({"i": i, "teleport": True, "W": width})
            continue
        end = path[-1]
        for e in reversed(path):  # the move ends where the pointer last settles before the press
            if math.hypot(e["x"] - path[-1]["x"], e["y"] - path[-1]["y"]) > 2:
                break
            end = e
        mt = end["ts"] - onset["ts"]
        length = sum(math.hypot(q["x"] - p["x"], q["y"] - p["y"]) for p, q in zip(path, path[1:]))
        net = math.hypot(path[-1]["x"] - x0, path[-1]["y"] - y0)
        vs = _speeds(path, end["ts"])
        vmax = max(vs) if vs else 0.0
        peaks = _bursts(vs, vmax)
        ux, uy = (s["cx"] - x0) / max(dist, 1e-9), (s["cy"] - y0) / max(dist, 1e-9)
        ex, ey = press["x"] - s["cx"], press["y"] - s["cy"]
        rows.append({
            "i": i, "teleport": False, "D": dist, "W": width, "ID": math.log2(dist / width + 1), "react": onset["ts"] - s["t"], "mt": mt,
            "dwell": press["ts"] - end["ts"], "hold": rel["ts"] - press["ts"] if rel else None,
            "hold_move": math.hypot(rel["x"] - press["x"], rel["y"] - press["y"]) if rel else None,
            "straight": net / length if length else 1.0, "peak": vs.index(vmax) / max(1, len(vs) - 1) if vs and vmax else None,
            "peaks": peaks, "speed_cv": _cv(vs), "along": (ex * ux + ey * uy) / width, "across": (-ex * uy + ey * ux) / width,
            "centre_px": math.hypot(ex, ey), "steps": [(q["x"] - p["x"], q["y"] - p["y"], round(q["ts"] - p["ts"])) for p, q in zip(path, path[1:])],
        })
    return rows


def features(cap: dict) -> dict[str, Any]:
    cap = drills(cap)
    ev, marks, frames = cap["events"], cap["marks"], cap.get("frames") or []
    by: dict[str, list[dict]] = {}
    for e in ev:
        by.setdefault(e["k"], []).append(e)
    f: dict[str, Any] = {}
    mm, pm = by.get("mm", []), by.get("pm", [])

    # ---- integrity: things no motor model can fix ----
    with_flag = [e for e in ev if "tr" in e]
    f["trusted"] = _frac(sum(e["tr"] for e in with_flag), len(with_flag))
    f["whole_pixels"] = _frac(sum(1 for e in mm if e["x"] == int(e["x"]) and e["y"] == int(e["y"])), len(mm))
    offsets = Counter((round(e["sx"] - e["x"]), round(e["sy"] - e["y"])) for e in mm)
    f["screen_offset_steady"] = _frac(offsets.most_common(1)[0][1], len(mm)) if mm else None
    near = [(a, b) for a, b in zip(mm, mm[1:]) if b["ts"] - a["ts"] < 60]
    f["movement_consistent"] = _frac(sum(1 for a, b in near if abs((b["x"] - a["x"]) - b["mx"]) <= 1.01 and abs((b["y"] - a["y"]) - b["my"]) <= 1.01), len(near))
    f["zero_steps"] = _frac(sum(1 for a, b in near if a["x"] == b["x"] and a["y"] == b["y"]), len(near))
    f["teleports"] = sum(1 for a, b in near if math.hypot(b["x"] - a["x"], b["y"] - a["y"]) > 450)
    if frames and pm:
        per: Counter = Counter()
        phase = []
        idx = []
        for e in pm:                       # the frame an event belongs to is the nearest frame start (clocks round to 1 ms in some browsers)
            i = bisect.bisect_right(frames, e["t"]) - 1
            if i + 1 < len(frames) and frames[i + 1] - e["t"] < e["t"] - frames[i]:
                i += 1
            if i >= 0:
                per[i] += 1
                phase.append(abs(e["t"] - frames[i]))
                idx.append(i)
        f["one_per_frame"] = _frac(sum(1 for c in per.values() if c == 1), len(per))
        f["frame_phase_ms"] = _med(phase)
        gaps = [b - a for a, b in zip(idx, idx[1:]) if 0 < b - a < 30]
        f["every_frame_while_moving"] = _frac(sum(1 for g in gaps if g == 1), len(gaps))
        f["event_lag_ms"] = _med([e["t"] - e["ts"] for e in pm])
    # What a device stamps on each event and a script by default doesn't: when it happened, a little before the page
    # heard of it; the pressure of a held button; and positions in mouse counts, which fall anywhere within a pixel.
    gecko = "Firefox/" in (cap.get("ua") or "")
    for name, kind in (("press_lag_ms", "pd"), ("key_lag_ms", "kd"), ("wheel_lag_ms", "wh")):
        if len(by.get(kind, [])) >= 8:
            f[name] = _med([e["t"] - e["ts"] for e in by[kind]])
    pd = [e for e in by.get("pd", []) if e.get("pt") == "mouse"]
    if pd:
        f["press_pressure"] = _frac(sum(1 for e in pd if e.get("pr") == 0.5), len(pd))
    if pm and not gecko:                 # Firefox reports whole pixels to the page, for people too
        f["fine_positions"] = _frac(sum(1 for e in pm if abs((e["x"] * 2) % 1) > 1e-3 or abs((e["y"] * 2) % 1) > 1e-3), len(pm))
    pu, pmt = by.get("pu", []), [e["ts"] for e in pm]
    short = crept = 0
    for d in by.get("pd", []):
        u = next((e for e in pu if e["ts"] >= d["ts"]), None)
        if u and u["ts"] - d["ts"] <= 400:                       # a click, not a drag
            short += 1
            crept += any(e["bs"] for e in pm[bisect.bisect_right(pmt, d["ts"]):bisect.bisect_left(pmt, u["ts"])])
    if short >= 20:
        f["hold_moves"] = crept / short
    hidden, vis_now = 0, "visible"
    for e in ev:
        if e["k"] == "vis":
            vis_now = e.get("v")
        elif vis_now == "hidden" and e["k"] in ("mm", "md", "kd", "wh"):
            hidden += 1
    f["input_while_hidden"] = hidden

    # ---- pointing ----
    rows = trials(cap)
    done = [r for r in rows if not r["teleport"]]
    f["trials"] = len(rows)
    if rows:
        f["moves_with_a_path"] = _frac(len(done), len(rows))
    if len(done) >= 8:
        fit = _regress([r["ID"] for r in done], [r["mt"] for r in done]) if len(done) >= 24 else None   # a dozen moves can't show a trend
        if fit:
            f["fitts_intercept_ms"], f["fitts_slope"], f["fitts_r2"] = fit
        f["throughput"] = st.mean(r["ID"] / (r["mt"] / 1000) for r in done if r["mt"] > 0)
        f["peak_speed_at"] = _med([r["peak"] for r in done if r["peak"] is not None])
        hard = [r for r in done if r["ID"] >= 3.5] or done
        f["speed_peaks"] = _med([r["peaks"] for r in hard])
        f["speed_variation"] = _med([r["speed_cv"] for r in done if r["speed_cv"] is not None])
        f["straightness"] = _med([r["straight"] for r in done])
        f["ruler_straight"] = _frac(sum(1 for r in done if r["straight"] > 0.9985), len(done))
        f["move_time_variation"] = _cv([r["mt"] for r in done])
        shapes = Counter(json.dumps(r["steps"]) for r in done)
        f["repeated_paths"] = sum(c - 1 for c in shapes.values())
        f["end_spread_along"] = _sd([r["along"] for r in done])
        f["end_spread_across"] = _sd([r["across"] for r in done])
        f["dead_centre"] = _frac(sum(1 for r in done if r["centre_px"] <= 1.0), len(done))
        f["reaction_ms"] = _med([r["react"] for r in done])
        f["reaction_fastest_ms"] = _q([r["react"] for r in done], 0.1)
        f["dwell_ms"] = _med([r["dwell"] for r in done])
        f["dwell_shortest_ms"] = min(r["dwell"] for r in done)
        holds = [r["hold"] for r in done if r["hold"] is not None]
        f["click_hold_ms"], f["click_hold_variation"], f["click_hold_shortest_ms"] = _med(holds), _cv(holds), min(holds) if holds else None
        f["hold_drift_px"] = _q([r["hold_move"] for r in done if r["hold_move"] is not None], 0.9)
    misses = sum(1 for m in marks if m["n"] == "miss")
    if rows:
        f["on_target"] = len(rows) / (len(rows) + misses)

    # ---- click event order, hover before press, double clicks ----
    order = "".join({"pd": "P", "md": "M", "pu": "p", "mu": "m", "cl": "C"}.get(e["k"], "") for e in ev)
    presses = order.count("M")
    # pointer down, mouse down, (pointer up,) mouse up: a dropdown that opens swallows the pointer-up, in people's input too
    f["click_order"] = _frac(len(re.findall(r"PMp?m", order)), presses) if presses else None
    md = by.get("md", [])
    if md:
        moves_before = 0
        mmt = [e["ts"] for e in mm]
        for e in md:
            k = bisect.bisect_right(mmt, e["ts"]) - 1
            if k >= 0 and abs(mm[k]["x"] - e["x"]) <= 2 and abs(mm[k]["y"] - e["y"]) <= 2:
                moves_before += 1
        f["arrives_before_press"] = moves_before / len(md)
    cl = by.get("cl", [])
    dbl = [b["ts"] - a["ts"] for a, b in zip(cl, cl[1:]) if b.get("d") == 2 and a.get("d") == 1]
    if dbl:
        f["double_click_gap_ms"] = _med(dbl)

    # ---- typing ----
    keys = [e for e in ev if e["k"] in ("kd", "ku") and not e.get("rep")]
    kd = [e for e in keys if e["k"] == "kd"]
    chars = [e for e in kd if len(e["key"]) == 1 or e["key"] == "Backspace"]
    if len(chars) >= 30:
        iki = [b["ts"] - a["ts"] for a, b in zip(chars, chars[1:]) if a.get("g") == b.get("g")]
        flow = [x for x in iki if x < 2000]
        f["key_gap_ms"], f["key_gap_variation"], f["key_gap_shortest_ms"] = _med(flow), _cv(flow), min(flow) if flow else None
        if len(flow) > 3 and st.pstdev(flow):
            m, sd = st.mean(flow), st.pstdev(flow)
            f["key_gap_skew"] = sum((x - m) ** 3 for x in flow) / len(flow) / sd ** 3
        down: dict[str, list[float]] = {}     # by key, whatever element has focus (Tab is released in the next field)
        holds, ups = [], {}
        for e in sorted(keys, key=lambda e: e["ts"]):
            code = e["code"]
            if e["k"] == "kd":
                down.setdefault(code, []).append(e["ts"])
            elif down.get(code):
                holds.append(e["ts"] - down[code].pop(0))
                ups.setdefault(code, []).append(e["ts"])
        typed = [h for h in holds if h < 1000]
        if typed:
            q1, q3 = _q(typed, 0.25), _q(typed, 0.75)
            f["key_hold_ms"], f["key_hold_spread"] = _med(typed), (q3 - q1) / _med(typed) if _med(typed) else None
            f["key_hold_shortest_ms"] = min(typed)
        f["keys_left_down"] = sum(len(v) for code, v in down.items() if not code.startswith(("Shift", "Meta", "Alt", "Control", "OS", "CapsLock")))   # switching apps eats a modifier's release
        roll = pairs = 0
        for a, b in zip(chars, chars[1:]):
            if a.get("g") != b.get("g") or a["code"] == "*" or a["code"] == b["code"]:
                continue
            up = next((t for t in ups.get(a["code"], []) if t > a["ts"]), None)
            if up is not None:
                pairs += 1
                roll += b["ts"] < up
        f["rollover"] = _frac(roll, pairs)
        alt, same, after_space, in_word = [], [], [], []
        for a, b in zip(chars, chars[1:]):
            if a.get("g") != b.get("g") or len(a["key"]) != 1 or len(b["key"]) != 1:
                continue
            gap = b["ts"] - a["ts"]
            ka, kb = a["key"].lower(), b["key"].lower()
            if a["key"] == " " and gap < 2500:
                after_space.append(gap)
            elif b["key"] != " " and gap < 2500:
                in_word.append(gap)
            if gap < 600 and ka != kb:
                if (ka in LEFT and kb in RIGHT) or (ka in RIGHT and kb in LEFT):
                    alt.append(gap)
                elif (ka in LEFT and kb in LEFT) or (ka in RIGHT and kb in RIGHT):
                    same.append(gap)
        if len(alt) >= 8 and len(same) >= 8:
            f["same_hand_slower"] = _med(same) / _med(alt)
        if len(after_space) >= 5 and in_word:
            f["pause_at_words"] = _med(after_space) / _med(in_word)
        open_text = [e for e in chars if e["key"] != "*" and e["code"] != "*"]
        f["corrections"] = _frac(sum(1 for e in open_text if e["key"] == "Backspace"), len(open_text))
        shifted = [e for e in kd if e["code"] != "*" and len(e["key"]) == 1 and (e["key"].isupper() or e["key"] in '~!@#$%^&*()_+{}|:"<>?')]
        f["shift_held_for_capitals"] = _frac(sum(1 for e in shifted if e.get("sh")), len(shifted))
        ins = [e for e in by.get("in", []) if e.get("it") == "insertText"]
        printable = [e for e in kd if len(e["key"]) == 1 and not (e.get("me") or e.get("ct"))]
        f["input_per_key"] = len(ins) / len(printable) if printable else None
    want = cap.get("expect") or {}
    typed_mark = next((m for m in marks if m["n"] == "typed"), None)
    if typed_mark and want:
        f["text_exact"] = 1.0 if all(typed_mark.get(k) == v for k, v in want.items()) else 0.0

    # ---- scrolling ----
    wh = by.get("wh", [])
    small = 16.0 if gecko else 4.0           # the slow wheel step: this Mac's mouse gives 4 px in Chromium, one 16 px line in Firefox
    ratios = [abs(e["wy"]) / abs(e["dy"]) for e in wh if e.get("wy") is not None and e["dy"]]
    if len(wh) >= 6 and not gecko and ratios and 2.9 <= (_med(ratios) or 0) <= 3.1:
        # A Mac trackpad's steps (the page's wheelDelta is 3 x the pixels): held to a trackpad's shape, not a wheel's.
        f["wheel_mode_pixels"] = _frac(sum(1 for e in wh if e["dm"] == 0), len(wh))
        f.update(trackpad(wh))
        # Two trackpad steps taken in at once happen to people too (1.6 % and 0.9 % of steps in the two captures):
        # held to a share, not to none as a mouse wheel is.
        f["pad_same_instant"] = _frac(sum(1 for a, b in zip(wh, wh[1:]) if b["ts"] - a["ts"] < 4), len(wh) - 1)
    elif len(wh) >= 6:
        f["wheel_mode_pixels"] = _frac(sum(1 for e in wh if e["dm"] == 0), len(wh))
        shaped = first_small = bursts = 0
        gaps = []
        prev = None
        for e in wh:
            dy, ticks = abs(e["dy"]), abs(e["wy"]) / 120 if e.get("wy") is not None else None
            dt = e["ts"] - prev["ts"] if prev else 1e9
            new_burst = dt > 170 or (prev is not None and (prev["dy"] > 0) != (e["dy"] > 0))
            if gecko:                         # whole 16 px lines, and the old-style delta is three times the new one
                shaped += dy > 0 and dy % 16 == 0 and e.get("wy") is not None and abs(abs(e["wy"]) - 3 * dy) < 0.6
            elif ticks is not None and ((ticks == 1 and (abs(dy - 4) < 0.05 or 4 < dy <= 70)) or (ticks >= 2 and dy >= 90 and 25 <= dy / ticks <= 60)):
                shaped += 1
            if new_burst:
                bursts += 1
                first_small += abs(dy - small) < 0.05
            elif dt < 170:
                gaps.append(dt)
            prev = e
        f["wheel_shape"] = shaped / len(wh)
        f["wheel_burst_start"] = _frac(first_small, bursts)
        f["wheel_gap_ms"], f["wheel_gap_variation"] = _med(gaps), _cv(gaps)
        f["wheel_same_instant"] = sum(1 for a, b in zip(wh, wh[1:]) if b["ts"] - a["ts"] < 4)
    sc = by.get("sc", [])
    if sc:
        causes = sorted([e["t"] for e in wh] + [e["t"] for e in kd] + [e["t"] for e in md] + [m["t"] for m in marks if m["n"] in ("auto_scroll", "task")]
                        + [e["t"] for e in by.get("fi", [])])
        unexplained = 0
        for e in sc:
            k = bisect.bisect_right(causes, e["t"]) - 1
            if k < 0 or e["t"] - causes[k] > 1500:
                unexplained += 1
        f["scroll_without_cause"] = unexplained

    # ---- other controls ----
    sel = [m for m in marks if m["n"] == "select"]
    if sel:
        f["select_trusted"] = _frac(sum(1 for m in sel if m.get("tr")), len(sel))
    drops = [m for m in marks if m["n"] == "drop"]
    grabs = {m["g"]: m for m in marks if m["n"] == "grab"}
    if drops:
        f["drags_done"] = _frac(sum(1 for m in drops if m.get("ok")), len(drops))
        f["drag_hold_ms"] = _med([m["t"] - grabs[m["g"]]["t"] for m in drops if m["g"] in grabs])
    return f


def spec() -> dict:
    return json.loads(SPEC.read_text(encoding="utf-8"))["checks"]


def known_limits(cap: dict) -> dict:
    """Checks this engine can't meet for a reason outside the model, each with that reason."""
    family = "firefox" if "Firefox/" in (cap.get("ua") or "") else "chromium"
    return (json.loads(SPEC.read_text(encoding="utf-8")).get("known_limits") or {}).get(family) or {}


def checks(cap: dict, limits: dict | None = None) -> list[dict]:
    """Every limit, with the measured value and whether it holds. A value the recording can't give is `skipped`.
    A failure the engine can't avoid carries `known` (the reason); it still counts as a failure."""
    limits = limits or spec()
    f = features(cap)
    known = known_limits(cap) if cap.get("mode") != "human" else {}
    out = []
    for key, c in limits.items():
        v = f.get(key)
        lo, hi = c.get("lo"), c.get("hi")
        if v is None:
            out.append({"id": key, **c, "value": None, "ok": None})
            continue
        ok = (lo is None or v >= lo) and (hi is None or v <= hi)
        out.append({"id": key, **c, "value": round(v, 4) if isinstance(v, float) else v, "ok": ok,
                    **({"known": known[key]} if not ok and key in known else {})})
    return out


def failed(cap: dict, limits: dict | None = None, *, unexpected: bool = False) -> list[dict]:
    """The checks that fail. `unexpected`: leave out the engine's known limits."""
    return [c for c in checks(cap, limits) if c["ok"] is False and not (unexpected and c.get("known"))]


def table(results: list[dict]) -> str:
    lines = []
    for c in results:
        mark = "skip" if c["ok"] is None else "ok  " if c["ok"] else "known" if c.get("known") else "FAIL"
        rng = f"{'' if c.get('lo') is None else c['lo']}..{'' if c.get('hi') is None else c['hi']}"
        lines.append(f"{mark} {c['area']:<9} {c['label']:<46} {str(c['value']):>10}  [{rng}] {c.get('unit', '')}")
    return "\n".join(lines)


if __name__ == "__main__":
    import sys

    _cap = json.loads(Path(sys.argv[1]).read_text())
    _res = checks(_cap)
    print(table(_res))
    print(f"\n{sum(1 for c in _res if c['ok'])} passed, {sum(1 for c in _res if c['ok'] is False)} failed, {sum(1 for c in _res if c['ok'] is None)} not measured")
