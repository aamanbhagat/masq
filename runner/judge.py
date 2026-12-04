"""Looks for anything that tells Masq's input from a person's, field by field.

The scorer (humanscore.py) checks the things we thought of. This sweep checks the rest: for every kind of
event the bench records, every number on it (and a few made from it: how long the event took to reach the
page, where in the screen frame it was handled, the gap since the last one), it asks how well that one
number separates the person's recordings from ours. 0.5 means it can't; 0 or 1 means it always can.
Values that only one side ever shows are listed too. Pure: no browser, numpy only.

    python3 judge.py                       every saved hands capture against the people's, same browser family
    python3 judge.py ours.json theirs.json [more of theirs...]
"""
from __future__ import annotations

import bisect
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np

import humanscore

HERE = Path(__file__).resolve().parent
# What was done, not how: positions, which key, which element, and the clocks themselves.
SKIP = {"t", "ts", "k", "x", "y", "sx", "sy", "g", "key", "code", "kc", "data", "tr", "v", "cs", "el", "op", "w", "h", "dpr", "pid"}
MIN_ROWS = 20
LISTED = 0.85            # a number separates when its score is this far from even (or 1 - this)


def separation(a: list[float], b: list[float]) -> float:
    """The chance that a value drawn from `a` is larger than one drawn from `b` (ties count half)."""
    both = np.concatenate([np.asarray(a, float), np.asarray(b, float)])
    _, inverse, counts = np.unique(both, return_inverse=True, return_counts=True)
    ends = np.cumsum(counts)
    ranks = (ends - (counts - 1) / 2.0)[inverse]          # tied values share the middle of their ranks
    return float((ranks[:len(a)].sum() - len(a) * (len(a) + 1) / 2.0) / (len(a) * len(b)))


def rows(cap: dict) -> dict[str, list[Any]]:
    """Every observed value, by "<event kind>.<name>", over the tasks people and Masq both do."""
    cap = humanscore.drills(cap)
    out: dict[str, list[Any]] = {}
    frames = cap.get("frames") or []
    last: dict[str, float] = {}
    for e in cap["events"]:
        k = e["k"]
        for name, v in e.items():
            if name not in SKIP and v is not None:
                out.setdefault(f"{k}.{name}", []).append(v)
        if "ts" not in e:
            continue
        out.setdefault(f"{k}.lag", []).append(round(e["t"] - e["ts"], 3))
        if frames:
            i = bisect.bisect_right(frames, e["t"]) - 1
            if i >= 0 and e["t"] - frames[i] < 40:
                out.setdefault(f"{k}.frame_phase", []).append(round(e["t"] - frames[i], 3))
        if k in last and 0 <= e["ts"] - last[k] < 250:
            out.setdefault(f"{k}.gap", []).append(round(e["ts"] - last[k], 3))
        last[k] = e["ts"]
        if k in ("pm", "pr", "mm"):
            out.setdefault(f"{k}.half_pixel_part", []).append(round((e["x"] * 2) % 1, 4))
    return out


def sweep(ours: dict, theirs: list[dict]) -> dict[str, list[dict]]:
    """`numbers`: every number that separates, strongest first. `only`: values one side shows and the other never does."""
    mine, people = rows(ours), {}
    for cap in theirs:
        for name, vals in rows(cap).items():
            people.setdefault(name, []).extend(vals)
    numbers, only = [], []
    for name in sorted(set(mine) | set(people)):
        a, b = people.get(name, []), mine.get(name, [])
        if len(a) < MIN_ROWS or len(b) < MIN_ROWS:
            if (len(a) >= MIN_ROWS) != (len(b) >= MIN_ROWS):
                only.append({"name": name, "person": len(a), "masq": len(b), "what": "recorded on one side only"})
            continue
        if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in a + b):
            if len(set(a) | set(b)) > 12:
                s = separation(a, b)
                if s >= LISTED or s <= 1 - LISTED:
                    numbers.append({"name": name, "score": round(s, 3), "person": float(np.median(a)), "masq": float(np.median(b)),
                                    "person_range": [float(np.quantile(a, 0.1)), float(np.quantile(a, 0.9))],
                                    "masq_range": [float(np.quantile(b, 0.1)), float(np.quantile(b, 0.9))]})
                continue
        sa, sb = {json.dumps(v) for v in a}, {json.dumps(v) for v in b}
        if sa != sb and len(sa | sb) <= 40:
            only.append({"name": name, "person": sorted(sa - sb)[:8], "masq": sorted(sb - sa)[:8], "what": "values the other never shows"})
    numbers.sort(key=lambda r: -abs(r["score"] - 0.5))
    return {"numbers": numbers, "only": only}


def report(found: dict[str, list[dict]]) -> str:
    lines = []
    for r in found["numbers"]:
        lines.append(f"{r['score']:5.2f}  {r['name']:<22} person {r['person']:9.2f} ({r['person_range'][0]:.1f}..{r['person_range'][1]:.1f})"
                     f"   masq {r['masq']:9.2f} ({r['masq_range'][0]:.1f}..{r['masq_range'][1]:.1f})")
    for r in found["only"]:
        lines.append(f"  --   {r['name']:<22} {r['what']}: person {r['person']}, masq {r['masq']}")
    return "\n".join(lines) or "nothing separates"


def family(cap: dict) -> str:
    return "firefox" if "Firefox/" in (cap.get("ua") or "") else "chromium"


def people(kind: str, folder: Path = HERE / "fixtures" / "human") -> list[dict]:
    caps = [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]
    return [c for c in caps if family(c) == kind]


if __name__ == "__main__":
    if len(sys.argv) > 2:
        pairs = [(sys.argv[1], json.loads(Path(sys.argv[1]).read_text()), [json.loads(Path(p).read_text()) for p in sys.argv[2:]])]
    else:
        pairs = []
        for path in sorted((HERE / "fixtures").glob("hands-*.json")):
            cap = json.loads(path.read_text())
            pairs.append((path.name, cap, people(family(cap))))
    for name, cap, theirs in pairs:
        print(f"== {name} against {len(theirs)} recording(s) by people")
        print(report(sweep(cap, theirs)) if theirs else "no recording by a person for this browser family")
        print()
