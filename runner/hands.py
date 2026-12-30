"""Hands: Masq's own mouse, wheel and keyboard for automated flows.

One motor model on every engine, so the same test (humanscore.py) can hold all of them to what real
input looks like. It plans what a hand would do and sends it as raw browser input:

- travel is a chain of overlapping sub-moves (a big first one, then corrections about every 110 ms),
  timed by distance and target size (Fitts), ending on a point spread around the target's middle;
- every move is delivered one per screen frame with a device-like timestamp, which is how a real
  mouse reaches a page (measured on real captures, fixtures/human); positions step in mouse counts,
  a held button reports a mouse's pressure, and presses, keys and wheel steps carry the time they
  were made, as a device's do;
- wheel steps use the two shapes a real wheel produces that browser input can also produce;
- keys go down and up one by one with per-pair timing, overlap, Shift, and corrected typos.

Each profile has its own persona (speed, rhythm, typing), drawn once from its fingerprint seed.
The engines' own humanize layers are never used here: flows call these raw sends only.
"""
from __future__ import annotations

import asyncio
import json
import math
import random
import sys
import time
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any, Awaitable, Callable

# ---------------------------------------------------------------------------
# Persona
# ---------------------------------------------------------------------------


@dataclass
class Persona:
    seed: int
    fitts_a: float        # ms: time for the easiest move
    fitts_b: float        # ms per bit of difficulty
    rhythm: float         # ms between sub-moves
    first_share: float    # how much of the way the first sub-move covers
    aim_error: float      # radians: how far off each sub-move points
    bow: float            # how far the hand swings to one side, as a share of the move
    skew: float           # shape of each sub-move (higher peaks earlier)
    tremor: float         # px of hand noise
    react: float          # ms before starting to move
    dwell: float          # ms on the target before pressing
    hold: float           # ms a button stays down
    dbl_gap: float        # ms between the two clicks of a double click
    wpm: float
    key_hold: float       # ms a key stays down
    key_sigma: float      # spread of key timing
    typo: float           # share of keys mistyped (and fixed)
    shift_lead: float     # ms Shift goes down before the key
    flick_gap: float      # ms between wheel steps in a flick
    flick_pause: float    # ms between flicks
    think: float          # multiplier on pauses between actions
    wander: float = 1.0   # how often attention drifts (look-backs, scroll pauses, overshoots): set by the run's pace, never saved


def persona(seed: int) -> Persona:
    """A stable, plausible hand for one profile. Ranges span ordinary mouse and keyboard users."""
    r = random.Random(f"masq-motor-{int(seed)}")
    return Persona(
        seed=int(seed), fitts_a=r.uniform(250, 420), fitts_b=r.uniform(150, 215), rhythm=r.uniform(100, 135),
        first_share=r.uniform(0.84, 0.95), aim_error=r.uniform(0.10, 0.19), bow=r.choice((-1, 1)) * r.uniform(0.02, 0.07),
        skew=r.uniform(0.22, 0.31), tremor=r.uniform(0.35, 0.8),
        react=r.uniform(150, 260), dwell=r.uniform(60, 120), hold=r.uniform(84, 112), dbl_gap=r.uniform(170, 230),
        wpm=min(82.0, max(34.0, r.gauss(54, 11))), key_hold=r.uniform(82, 118), key_sigma=r.uniform(0.30, 0.42),
        typo=r.uniform(0.02, 0.04), shift_lead=r.uniform(110, 260), flick_gap=r.uniform(31, 42), flick_pause=r.uniform(280, 400),
        think=r.uniform(0.85, 1.25))


def load_persona(state_dir: Path | str | None, seed: int) -> Persona:
    """The profile's persona, saved on first use so later versions of the model don't change its rhythm."""
    fresh = persona(seed)
    if not state_dir:
        return fresh
    path = Path(state_dir) / "motor.json"
    try:
        saved = json.loads(path.read_text())
        if saved.get("seed") == int(seed):
            return Persona(**{**asdict(fresh), **{k: v for k, v in saved.items() if k in asdict(fresh)}})
    except (OSError, ValueError, TypeError):
        pass
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(asdict(fresh)))
    except OSError:
        pass
    return fresh


def paced(p: Persona, pace: str) -> Persona:
    """The profile's hand at a flow's pace. "distracted": the same hand, whose attention drifts more often (longer
    looks back at the text, more slips, pauses mid-scroll, scrolling past a thing and back). Not saved."""
    if pace != "distracted":
        return p
    return replace(p, wander=1.8, think=p.think * 1.15, typo=min(0.06, p.typo * 1.35))


def _lognorm(rng: random.Random, median: float, sigma: float, lo: float, hi: float) -> float:
    return min(hi, max(lo, median * math.exp(rng.gauss(0, sigma))))


# ---------------------------------------------------------------------------
# Pointer travel
# ---------------------------------------------------------------------------

def _phi(z: float) -> float:
    return 0.5 * (1 + math.erf(z / math.sqrt(2)))


class Path_:
    """Where the pointer is at each moment of one move: a sum of sub-moves plus a little hand noise."""

    def __init__(self, start: tuple[float, float], strokes: list[tuple], end: tuple[float, float],
                 noise: list[tuple[float, float]], step_ms: float, tremor_until: float):
        self.start, self.strokes, self.end = start, strokes, end   # stroke: (t0, duration, dx, dy, sigma, bow_x, bow_y)
        self.noise, self.step_ms, self.tremor_until = noise, step_ms, tremor_until
        self.duration = max(st[0] + st[1] for st in strokes) if strokes else 0.0

    @staticmethod
    def _progress(tau: float, sigma: float) -> float:
        """Share of a sub-move done at `tau` (0..1 of its time): fast early, a long tail (a lognormal speed curve)."""
        if tau <= 0:
            return 0.0
        if tau >= 1:
            return 1.0
        return min(1.0, _phi((math.log(tau) + 2.576 * sigma) / sigma) / 0.995)

    def at(self, t: float) -> tuple[float, float]:
        if t >= self.duration:
            return self.end
        x, y = self.start
        for t0, d, dx, dy, sigma, bx, by in self.strokes:
            g = self._progress((t - t0) / d, sigma)
            bow = 4 * g * (1 - g)                       # the hand swings out mid-move and comes back
            x += dx * g + bx * bow
            y += dy * g + by * bow
        if self.noise and t < self.tremor_until:
            k = t / self.step_ms
            i = min(len(self.noise) - 2, int(k))
            f = k - i
            fade = min(1.0, t / 60.0, (self.tremor_until - t) / 120.0)   # none at rest; the hand steadies as it settles
            x += (self.noise[i][0] * (1 - f) + self.noise[i + 1][0] * f) * fade
            y += (self.noise[i][1] * (1 - f) + self.noise[i + 1][1] * f) * fade
        return x, y


MOVE_TIME_SPREAD = 0.23    # how much one move's time differs from the next of the same difficulty (a person's: about a quarter)


def plan_travel(p: Persona, rng: random.Random, start: tuple[float, float], end: tuple[float, float], width: float, *,
                held: bool = False) -> Path_:
    """A move from `start` to `end`, aimed at something `width` px wide. `held`: dragging, which is slower.
    One large sub-move covers most of the way (often a little short or long), then small corrections
    follow at the hand's rhythm until it is on the point."""
    (x0, y0), (x1, y1) = start, end
    dist = math.hypot(x1 - x0, y1 - y0)
    if dist < 1.0:
        return Path_(start, [(0.0, 40.0, x1 - x0, y1 - y0, p.skew, 0.0, 0.0)], end, [], 16.0, 0.0)
    bits = math.log2(dist / max(width, 4.0) + 1)
    total = max(130.0, (p.fitts_a + p.fitts_b * bits) * math.exp(rng.gauss(0, MOVE_TIME_SPREAD)) * (1.3 if held else 1.0))
    rhythm = p.rhythm * math.exp(rng.gauss(0, 0.12))
    fixes = 0 if dist < 10 else max(1 if bits > 1.0 else 0, min(9, round((total * 0.46 - rhythm) / rhythm)))
    first = total if not fixes else total * rng.uniform(0.56, 0.72)
    points = [(x0, y0)]
    for k in range(fixes):
        px, py = points[-1]
        rx, ry = x1 - px, y1 - py
        share = min(1.16, max(0.55, rng.gauss(p.first_share, 0.12))) if k == 0 else rng.uniform(0.42, 0.82)
        turn = rng.gauss(0, p.aim_error if k == 0 else p.aim_error * 1.6)   # past 1.0 is an overshoot the next one brings back
        c, s_ = math.cos(turn), math.sin(turn)
        points.append((px + (rx * c - ry * s_) * share, py + (rx * s_ + ry * c) * share))
    points.append((x1, y1))
    strokes = []
    lead = math.hypot(points[1][0] - x0, points[1][1] - y0) or 1.0
    bow = rng.gauss(p.bow, 0.085) * lead * min(1.0, dist / 130.0)
    ux, uy = (points[1][0] - x0) / lead, (points[1][1] - y0) / lead
    strokes.append((0.0, first, points[1][0] - x0, points[1][1] - y0, min(0.42, max(0.18, p.skew * math.exp(rng.gauss(0, 0.1)))), -uy * bow, ux * bow))
    t0 = first * rng.uniform(0.70, 0.84)
    for k in range(1, fixes + 1):
        left = total - t0
        d = left if k == fixes else min(left, rhythm * rng.uniform(1.5, 2.1))
        strokes.append((t0, max(60.0, d), points[k + 1][0] - points[k][0], points[k + 1][1] - points[k][1],
                        min(0.42, max(0.18, p.skew * math.exp(rng.gauss(0, 0.15)))), 0.0, 0.0))
        t0 += rhythm * math.exp(rng.gauss(0, 0.16)) if k < fixes - 1 else max(40.0, (total - t0) * rng.uniform(0.35, 0.6))
    duration = max(st[0] + st[1] for st in strokes)
    step = 16.0
    noise, nx, ny = [], 0.0, 0.0
    amp = p.tremor * (1.0 + min(2.5, dist / 300.0))    # longer, faster moves wobble more
    for _ in range(int(duration / step) + 3):          # slow-changing noise (each value leans on the last)
        nx = 0.88 * nx + 0.47 * amp * rng.gauss(0, 1)
        ny = 0.88 * ny + 0.47 * amp * rng.gauss(0, 1)
        noise.append((nx, ny))
    return Path_(start, strokes, end, noise, step, duration - 30.0)


def frame_samples(path: Path_, first_frame: float, period: float, next_lag: Callable[[], float], snap: Callable[[float, float], tuple[float, float]],
                  last_stamp: float = 0.0):
    """What a mouse reports while making `path`: for each screen frame from `first_frame` (ms), the device time
    of the reading that frame shows and its position, skipping frames in which the pointer didn't move a
    count. A mouse has to travel a little to turn round, so a lone count back the way it came (hand noise,
    not movement) isn't reported either. Yields (frame_ms, stamp_ms, x, y, done)."""
    origin = first_frame - next_lag()
    last = snap(*path.start)
    way = [0.0, 0.0]                       # the direction of the last step on each axis
    frame = first_frame
    while True:
        stamp = max(frame - next_lag(), last_stamp + 5.0)
        done = stamp - origin >= path.duration
        new = list(snap(*(path.end if done else path.at(stamp - origin))))
        for a in (0, 1):
            step = new[a] - last[a]
            if not done and step and abs(step) < 1.5 * POINTER_STEP and way[a] and (step > 0) != (way[a] > 0):
                new[a] = last[a]
        x, y = new
        if (x, y) != last:
            way = [x - last[0] or way[0], y - last[1] or way[1]]
            last, last_stamp = (x, y), stamp
            yield frame, stamp, x, y, done
        if done:
            return
        frame += period


# A mouse moves the pointer in counts, not pixels. Measured on this Mac: every step of a real pointer is a whole
# number of counts of 0.2545 page px, and where the grid sits differs from one session to the next.
POINTER_STEP = 0.2545


def on_grid(x: float, y: float, origin: tuple[float, float] = (0.0, 0.0)) -> tuple[float, float]:
    """The pointer position a mouse can report that is nearest to (x, y)."""
    u = POINTER_STEP
    return origin[0] + math.floor((x - origin[0]) / u + 0.5) * u, origin[1] + math.floor((y - origin[1]) / u + 0.5) * u


def aim(rng: random.Random, box: dict, came_from: tuple[float, float] | None = None, kind: str = "button") -> tuple[float, float]:
    """Where in an element a person presses: spread around the middle, never outside, rarely dead centre.
    Text fields are pressed nearer their start."""
    w, h = max(1.0, box["width"]), max(1.0, box["height"])
    cx, cy = box["x"] + w / 2, box["y"] + h / 2
    if kind == "field" and w > 2.5 * h:
        cx = box["x"] + min(w * 0.38, max(14.0, min(w - 8, 30 + rng.uniform(0, 70))))
        sx = min(w / 6, 22.0)
    else:
        sx = min(1.5 + 0.085 * w, w / 4.2)
    sy = min(1.5 + 0.085 * h, h / 4.2)
    if came_from:                                       # people stop a touch short of the middle on the side they came from
        dx, dy = cx - came_from[0], cy - came_from[1]
        d = math.hypot(dx, dy) or 1.0
        cx -= dx / d * min(w, h) * 0.04
        cy -= dy / d * min(w, h) * 0.04
    mx, my = min(3.0, w * 0.2), min(3.0, h * 0.2)
    mid = (box["x"] + w / 2, box["y"] + h / 2)
    for _ in range(24):
        x, y = rng.gauss(cx, sx), rng.gauss(cy, sy)
        if kind == "round" and ((x - mid[0]) / max(w / 2 - 1, 0.5)) ** 2 + ((y - mid[1]) / max(h / 2 - 1, 0.5)) ** 2 > 0.92:
            continue                                    # the corners of a round control's box aren't part of it
        if box["x"] + mx <= x <= box["x"] + w - mx and box["y"] + my <= y <= box["y"] + h - my:
            return x, y
    return min(box["x"] + w - mx, max(box["x"] + mx, cx)), min(box["y"] + h - my, max(box["y"] + my, cy))


# ---------------------------------------------------------------------------
# Wheel
# ---------------------------------------------------------------------------

# A real wheel on macOS: a slow step is 4 px; a second step soon after is larger the sooner it comes
# (the system's acceleration). Measured pairs of (ms since the last step, px). Later steps in a fast
# flick report several "ticks" at once, which browser input can't express, so flicks stop at two.
WHEEL_CURVE = [(18, 64.5), (21, 62.6), (28, 58.0), (31, 56.0), (36, 52.8), (40, 52.0), (45, 47.1), (51, 43.4), (53, 39.8), (64, 35.6), (103, 33.3)]
WHEEL_SLOW = 4.0


FLICK_GAP_SPREAD = 0.36    # real second steps come 28 to 120 ms after the first (measured), not at one steady gap


def wheel_step(dt_ms: float) -> float:
    """Pixels of the second wheel step that follows the first after `dt_ms`."""
    if dt_ms <= WHEEL_CURVE[0][0]:
        return WHEEL_CURVE[0][1]
    for (a, va), (b, vb) in zip(WHEEL_CURVE, WHEEL_CURVE[1:]):
        if dt_ms <= b:
            return va + (vb - va) * (dt_ms - a) / (b - a)
    return WHEEL_SLOW


SCROLL_PAST = 0.14          # share of scrolls to a thing that go past it and come back (a person's quick flick overshoots)
SCROLL_PAUSE = 0.07         # share of flicks in a long scroll after which the reader stops a while (HumanJS's mid-scroll pause)


def plan_wheel(p: Persona, rng: random.Random, distance: float, *, lines: bool = False) -> list[tuple[float, float]]:
    """(ms, px) wheel steps that scroll about `distance` px (negative scrolls up): short flicks with pauses.
    `lines`: Firefox's shape, where a step is a whole number of 16 px lines and grows through a flick
    (16, 32, then 64-112, then 144-176, as measured); otherwise Chromium's two-step flick."""
    sign = 1.0 if distance >= 0 else -1.0
    left, t, out = min(abs(distance), 200_000.0), 0.0, []     # a typo of a distance can't plan billions of steps
    if lines:
        while left > 8.0:
            sizes = [16.0]
            gaps: list[float] = []
            want = rng.choices((2, 3, 4), (0.3, 0.45, 0.25))[0] if left > 60 else 1
            for k in range(1, want):
                dt = _lognorm(rng, p.flick_gap + 8 if k == 1 else p.flick_gap + 2, FLICK_GAP_SPREAD, 14.0 if k > 1 else 28.0, 76.0)
                size = (16.0 if dt > 66 else 32.0) if k == 1 else (112.0 if dt < 20 else 96.0 if dt < 35 else 80.0 if dt < 50 else 64.0) if k == 2 \
                    else (176.0 if dt < 25 else 144.0 if dt < 46 else 96.0)
                if sum(sizes) + size > left + 24:
                    break
                sizes.append(size)
                gaps.append(dt)
            for k, size in enumerate(sizes):
                t += gaps[k - 1] if k else 0.0
                out.append((t, sign * size))
            left -= sum(sizes)
            t += _lognorm(rng, p.flick_pause + 90 if left > 60 else 120.0, 0.25, 175.0 if left > 60 else 78.0, 1100.0 if left > 60 else 168.0)
            if left > 300.0 and rng.random() < SCROLL_PAUSE * p.wander:
                t += _lognorm(rng, 900.0, 0.45, 450.0, 2600.0)
        return out
    while left > 2.0:
        out.append((t, sign * WHEEL_SLOW))
        left -= WHEEL_SLOW
        if left > 26.0:
            dt = _lognorm(rng, p.flick_gap, FLICK_GAP_SPREAD, 22.0, 125.0)
            size = wheel_step(dt)                              # past the curve's end the wheel has slowed: an exact small step again
            out.append((t + dt, sign * (size if size == WHEEL_SLOW else round(size * rng.uniform(0.985, 1.015), 3))))
            left -= out[-1][1] * sign
            t += dt
        t += _lognorm(rng, p.flick_pause if left > 26.0 else 230.0, 0.28, 175.0, 1100.0)
        if left > 300.0 and rng.random() < SCROLL_PAUSE * p.wander:
            t += _lognorm(rng, 900.0, 0.45, 450.0, 2600.0)     # a look at what has scrolled into view before going on
    return out


# A Mac trackpad in Chromium (measured, fixtures/people PG7M4C): one wheel step per screen frame, whole pixels; a swipe
# rises over 4-8 frames to its peak (26-215 px, median 123), then glides on, each frame about 5 % less than the last
# (0.92-0.96), down to a pixel or two. A new swipe often starts before the glide has ended (the finger lands again and
# stops it), 50-130 ms after its last step. About a third of steps carry a pixel or two of sideways drift.
TRACKPAD_ENGINES = {"clearcote"}   # Chromium builds that report a trackpad's wheelDelta (3 x the pixels) for sent steps


@dataclass
class Swipe:
    decay: float     # share of each glide step that the next keeps
    rise: float      # frames from touching to the peak
    peak: float      # px: the fastest a swipe of this hand goes
    tilt: float      # radians: how far off vertical the hand swipes


def swipe_traits(p: Persona) -> Swipe:
    r = random.Random(f"masq-swipe-{p.seed}")       # its own stream: the persona's other traits stay as they were
    return Swipe(decay=r.uniform(0.932, 0.958), rise=r.uniform(4.6, 7.4), peak=r.uniform(150.0, 235.0), tilt=r.gauss(0, 0.02))


def plan_trackpad(p: Persona, rng: random.Random, distance: float, period: float = 1000 / 60) -> list[tuple[float, float, float]]:
    """(ms, dy, dx) wheel steps of a trackpad that scroll exactly `distance` px (negative scrolls up), one per frame
    of `period` ms: swipes that rise and glide, the next one now and then catching the last before its glide ends."""
    sw = swipe_traits(p)
    sign = 1.0 if distance >= 0 else -1.0
    left = round(min(abs(distance), 200_000.0))
    t, out = 0.0, []
    while left >= 1:
        decay = min(0.97, max(0.9, rng.gauss(sw.decay, 0.007)))
        rise = max(2, round(rng.gauss(sw.rise, 1.1)))
        ramp = [((k + 1) / rise) ** 1.7 for k in range(rise)]
        glide = decay / (1 - decay)                             # the glide's sum, in peaks
        most = sw.peak * math.exp(rng.gauss(0, 0.12)) * (sum(ramp) + glide)
        want = left if left <= most else max(1, round(min(most, left * rng.uniform(0.45, 0.8))))
        if want < 150:                                          # a nudge: the finger moves the page, with little glide after
            decay = rng.uniform(0.62, 0.82)
            glide = decay / (1 - decay)
        peak = want / (sum(ramp) + glide)
        shape = [peak * f * min(1.25, max(0.8, math.exp(rng.gauss(0, 0.1)))) for f in ramp]
        v = peak
        while len(shape) < 400 and v >= 1.0:
            v *= decay * math.exp(rng.gauss(0, 0.02))
            shape.append(v)
        scale = want / sum(shape)                               # the swipe carries exactly what was planned
        shape = [x * scale for x in shape]
        steps, carried, sent = [], 0.0, 0
        for x in shape:                                         # whole pixels, the remainder carried on
            carried += x
            px = min(round(carried) - sent, want - sent)
            if px > 0:
                steps.append(px)
                sent += px
            if sent >= want:
                break
        if sent < want:
            steps.append(want - sent)
        caught = left - want >= 1 and rng.random() < 0.6           # the next swipe stops this one's glide
        if caught:
            cut = next((i for i, x in enumerate(steps) if i > rise and x < peak * rng.uniform(0.25, 0.6)), len(steps))
            steps = steps[:cut]
        tilt = rng.gauss(sw.tilt, 0.015)
        for k, px in enumerate(steps):
            drift = round(px * math.tan(tilt) + rng.gauss(0, 0.33))
            drift = max(-2, min(2, drift))                      # never enough to move a carousel under the pointer
            out.append((t + k * period, sign * px, float(drift)))
        left -= sum(steps)
        t += len(steps) * period
        if left >= 1:
            t += rng.uniform(50.0, 130.0) if caught else _lognorm(rng, 330.0 * p.think, 0.5, 120.0, 1500.0)
            if left > 300 and rng.random() < SCROLL_PAUSE * p.wander:
                t += _lognorm(rng, 900.0, 0.45, 450.0, 2600.0)
    return out


# ---------------------------------------------------------------------------
# Keyboard
# ---------------------------------------------------------------------------

_ROWS = ["`1234567890-=", "qwertyuiop[]\\", "asdfghjkl;'", "zxcvbnm,./"]
_SHIFTED = ["~!@#$%^&*()_+", "QWERTYUIOP{}|", 'ASDFGHJKL:"', "ZXCVBNM<>?"]
_CODES = {"`": "Backquote", "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", ";": "Semicolon",
          "'": "Quote", ",": "Comma", ".": "Period", "/": "Slash", " ": "Space", "\n": "Enter", "\t": "Tab"}
KEYS: dict[str, tuple[str, bool]] = {}        # character -> (key code, needs Shift) on a US layout
for _plain, _shift in zip(_ROWS, _SHIFTED):
    for _a, _b in zip(_plain, _shift):
        _code = _CODES.get(_a) or (f"Digit{_a}" if _a.isdigit() else f"Key{_a.upper()}")
        KEYS[_a], KEYS[_b] = (_code, False), (_code, True)
for _ch in " \n\t":
    KEYS[_ch] = (_CODES[_ch], False)

# Which finger types each key (0-3 left little..index, 4-7 right index..little, 8 thumb), by keyboard column.
FINGER: dict[str, int] = {" ": 8}
for _row in _ROWS:
    _cols = [0, 0, 1, 2, 3, 3, 4, 4, 5, 6, 7, 7, 7] if _row is _ROWS[0] else [0, 1, 2, 3, 3, 4, 4, 5, 6, 7, 7, 7, 7]
    for _i, _a in enumerate(_row):
        FINGER[_a] = _cols[_i]
NEIGHBOURS: dict[str, str] = {}
for _r, _row in enumerate(_ROWS[1:], 1):
    for _i, _a in enumerate(_row):
        if _a.isalpha():
            near = [_row[j] for j in (_i - 1, _i + 1) if 0 <= j < len(_row) and _row[j].isalpha()]
            for _other in (_ROWS[_r - 1], _ROWS[_r + 1] if _r + 1 < len(_ROWS) else ""):
                near += [_other[j] for j in (_i, _i + 1 if _other is _ROWS[_r - 1] else _i - 1) if 0 <= j < len(_other) and _other[j].isalpha()]
            NEIGHBOURS[_a] = "".join(near)


# What the browser is told for each typing key: the same fields stock Playwright sends, so a page can't tell the two
# apart, plus the moment the key was struck (which Playwright can't give). code -> (key code, key, key with Shift).
_KEY_CODES = {"Backquote": 192, "Minus": 189, "Equal": 187, "BracketLeft": 219, "BracketRight": 221, "Backslash": 220, "Semicolon": 186,
              "Quote": 222, "Comma": 188, "Period": 190, "Slash": 191, "Space": 32, "Enter": 13, "Tab": 9}
RAW_KEYS: dict[str, tuple[int, str, str]] = {"Backspace": (8, "Backspace", "Backspace")}
for _ch, (_code, _shifted) in KEYS.items():
    _vk = _KEY_CODES.get(_code) or ord(_code[-1])            # KeyA and Digit4 carry their own letter or digit
    _name = {"\n": "Enter", "\t": "Tab"}.get(_ch, _ch)
    _was = RAW_KEYS.get(_code, (_vk, _name, _name))
    RAW_KEYS[_code] = (_vk, _was[1], _name) if _shifted else (_vk, _name, _was[2] if _was[2] != _was[1] else _name)
ON_MAC = sys.platform == "darwin"                            # where the browser runs, whatever its profile says it is
SELECT_ALL = "Meta+A" if ON_MAC else "Control+A"             # the host browser's own shortcut, not the profile's
WORD_MOD = "Alt" if ON_MAC else "Control"                    # held with Backspace, deletes the word before the cursor


def key_message(op: str, key: str, mods: int) -> dict[str, Any] | None:
    """The browser message for one key going down or up with `mods` held, or None if this isn't a plain typing key
    (shortcuts and navigation keys stay with Playwright, which knows the editing commands they stand for)."""
    if mods & ~MOD_BITS["Shift"] and not (mods == MOD_BITS[WORD_MOD] and key in ("Backspace", WORD_MOD)):
        return None                                           # (the one shortcut typing makes: a word deleted, see plan_typing)
    if key == "Shift":
        code, vk, name, text, where = "ShiftLeft", 16, "Shift", "", 1
    elif key == WORD_MOD:
        code, vk, name, text, where = f"{key}Left", 18 if key == "Alt" else 17, key, "", 1
    elif key in RAW_KEYS:
        vk, plain, shifted = RAW_KEYS[key]
        code, where = key, 0
        name = shifted if mods & MOD_BITS["Shift"] else plain
        text = "\r" if key == "Enter" else name if len(name) == 1 else ""
    else:
        return None
    if op == "up":
        return {"type": "keyUp", "modifiers": mods, "key": name, "windowsVirtualKeyCode": vk, "code": code, "location": where}
    return {"type": "keyDown" if text else "rawKeyDown", "modifiers": mods, "windowsVirtualKeyCode": vk, "code": code,
            "commands": (["deleteWordBackward" if mods else "deleteBackward"] if key == "Backspace" and ON_MAC else []), "key": name,
            "text": text, "unmodifiedText": text,
            "autoRepeat": False, "location": where, "isKeypad": False}


def _all_raw(plan: list[tuple[float, str, str]]) -> bool:
    """Whether every key of `plan` has a raw message, with the modifiers held at that point of it (a shortcut such as
    Control+Shift+K does not: it stays with Playwright)."""
    mods = 0
    for _at, op, key in plan:
        if op == "insert":
            continue
        if key in MOD_BITS:
            mods = (mods | MOD_BITS[key]) if op == "down" else (mods & ~MOD_BITS[key])
        if key_message(op, key, mods) is None:
            return False
    return True


def _pair_factor(prev: str | None, cur: str) -> float:
    """How much slower or faster a key follows another: alternating hands is quickest, one finger twice slowest."""
    if prev is None:
        return 1.0
    a, b = prev.lower(), cur.lower()
    base_a, base_b = KEYS.get(a, ("", False))[0], KEYS.get(b, ("", False))[0]
    plain_a = next((k for k, v in KEYS.items() if v == (base_a, False)), a)
    plain_b = next((k for k, v in KEYS.items() if v == (base_b, False)), b)
    fa, fb = FINGER.get(plain_a), FINGER.get(plain_b)
    f = 1.0
    if plain_a == plain_b:
        f = 0.82
    elif fa is not None and fb is not None and fa != 8 and fb != 8:
        if fa == fb:
            f = 1.32
        elif (fa < 4) == (fb < 4):
            f = 1.10
        else:
            f = 0.84
    if prev == " ":
        f *= AFTER_SPACE
    if not cur.isalpha() and cur != " ":
        f *= 1.3
    return f


STRUCK_TOGETHER = 0.12     # share of rolled pairs that land within 20 ms of each other (a person's: about 1 key in 100)
# How often a typist stops: after a space, and mid-word. Five people copying the bench's lines paused over 600 ms on
# 7-23 % of their keys, and their 90th-percentile gap was 3-4.6 times their median (the model was 3-8 % and 2 times).
WORD_PAUSE = 0.40
LOOK_BACK = 0.05
AFTER_SPACE = 1.6          # the first key of a word comes slower than the rest (people: 1.3-4 times the in-word gap)
WORD_FIX = 0.4             # share of slips noticed late that are fixed by deleting the whole word
# Whether the field with the keyboard is one where a word can't be deleted at once. A password field is one word to the
# browser, whatever is in it (⌥⌫ empties it); a field inside a frame can't be seen from the page.
ONE_WORD_JS = """() => { let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return !a || a.localName === 'iframe' || a.localName === 'frame' || a.type === 'password'; }"""
SLIPS = 1.6                # the persona's slip rate, scaled: people pressed Backspace on 5-11 % of their keys, the model on 1-4 %


def plan_typing(p: Persona, rng: random.Random, text: str, *, exact: bool = False, memory: dict | None = None,
                shift_outlasts_key: bool = False, word_fix: bool = False) -> list[tuple[float, str, str]]:
    """(ms, "down" | "up" | "insert", key) for typing `text`. Mistakes are made and fixed unless `exact`;
    the result always spells `text`. Characters a US keyboard has no key for are inserted whole.
    `memory` carries the count of letters until the next mistake from one field to the next.
    `shift_outlasts_key`: Shift comes up only after the key it shifted (Firefox needs this, see Hands.type).
    `word_fix`: a slip noticed a letter or two late is now and then fixed by deleting the whole word (⌥⌫, Ctrl+⌫ off a
    Mac) and typing it again, as people do; only inside a word of small letters that this typing began after a space,
    so nothing that was in the field before is touched."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")   # a Windows line end is one Enter, not two
    strokes: list[tuple[str, str]] = []          # ("char", c) | ("back", "")
    i = 0
    memory = memory if memory is not None else {}
    slip = min(0.09, p.typo * SLIPS)
    until_slip = memory.get("until_slip") or max(3, round(_lognorm(rng, 0.7 / slip, 0.45, 4, 2.2 / slip)))
    while i < len(text):
        c = text[i]
        until_slip -= (not exact) and c.lower() in NEIGHBOURS
        if not exact and c.lower() in NEIGHBOURS and until_slip <= 0:
            until_slip = max(3, round(_lognorm(rng, 1.0 / slip, 0.45, 4, 2.2 / slip)))
            wrong = rng.choice(NEIGHBOURS[c.lower()])
            wrong = wrong.upper() if c.isupper() else wrong
            late = rng.random() < 0.3 and i + 1 < len(text) and text[i + 1].isalpha()
            extra = text[i + 1: i + 1 + (rng.randint(1, 2) if late else 0)]
            extra = extra if extra.isalpha() else ""
            start = i
            while start > 0 and text[start - 1].isalpha():
                start -= 1
            word = text[start:i]
            # Latin letters only: the browser's word ends where the script changes ("我的iphone" is two words to it),
            # so only part of it would go, and all of it be typed again.
            if (word_fix and extra and start > 0 and text[start - 1] == " " and (word + c + extra).isalpha()
                    and (word + c + extra).islower() and max(word + c + extra) < "\u0250" and rng.random() < WORD_FIX):
                strokes += [("char", wrong)] + [("char", e) for e in extra] + [("word", "")] + [("char", e) for e in word + c + extra]
            else:
                strokes += [("char", wrong)] + [("char", e) for e in extra] + [("back", "")] * (1 + len(extra)) + [("char", c)] + [("char", e) for e in extra]
            i += 1 + len(extra)
            continue
        strokes.append(("char", c))
        i += 1
    memory["until_slip"] = until_slip

    median = 60000.0 / (p.wpm * 5) * 0.92
    out: list[tuple[float, str, str]] = []
    t = _lognorm(rng, 420 * p.think, 0.35, 180, 1500)        # a moment before the first key
    prev: str | None = None
    prev_kind = ""
    shift = False
    not_before = 0.0                                          # the next key can't go down before this
    last_down = -1e9
    free_at: dict[str, float] = {}                            # when each key was last released
    for n, (kind, c) in enumerate(strokes):
        if kind == "word":                                    # ⌥ (Ctrl) down, Backspace, ⌥ up: the word typed so far is gone
            t += max(8.0, median * rng.uniform(1.8, 3.0) * math.exp(rng.gauss(0, 0.2)))
            t = max(t, not_before, free_at.get("Backspace", 0.0) + 14.0)
            out.append((t, "down", WORD_MOD))
            t += _lognorm(rng, 110.0, 0.3, 50.0, 260.0)
            hold = _lognorm(rng, p.key_hold, 0.24, 38.0, 240.0)
            out.append((t, "down", "Backspace"))
            out.append((t + hold, "up", "Backspace"))
            up = t + hold + rng.uniform(20.0, 90.0)
            out.append((up, "up", WORD_MOD))
            free_at["Backspace"], last_down, not_before = t + hold, t, up + 10.0
            prev, prev_kind = None, "back"
            continue
        if kind == "back":
            gap = median * (rng.uniform(1.6, 2.7) if prev_kind != "back" else rng.uniform(0.6, 0.85)) * math.exp(rng.gauss(0, 0.2))
            code, needs_shift = "Backspace", False
        else:
            factor = _pair_factor(prev, c)
            gap = median * factor * math.exp(rng.gauss(0, p.key_sigma))
            if factor < 0.9 and prev and prev.isalpha() and c.isalpha() and rng.random() < 0.16:
                gap = rng.uniform(52.0, 104.0)                # a familiar pair rolled off two hands: the keys overlap
                if prev.lower() != c.lower() and rng.random() < STRUCK_TOGETHER:
                    gap = rng.uniform(10.0, 22.0)             # now and then both fingers land at once
            if prev == " " and rng.random() < WORD_PAUSE * p.wander:
                gap += _lognorm(rng, 470.0, 0.55, 180.0, 1700.0) * p.think   # thinking of the next word, or finding it again
            elif prev and prev.isalpha() and c.isalpha() and rng.random() < LOOK_BACK * p.wander:
                gap += _lognorm(rng, 320.0, 0.5, 120.0, 1100.0) * p.think    # a glance back at the text mid-word
            if (prev and prev in ".!?\n") or (prev == " " and n >= 2 and strokes[n - 2][1] and strokes[n - 2][1] in ".!?"):
                gap += rng.uniform(250, 1000) * p.think if rng.random() < 0.5 else 0.0
            if prev_kind == "back":
                gap *= rng.uniform(1.1, 1.6)
            if c not in KEYS:
                t += max(30.0, gap)
                out.append((t, "insert", c))
                prev, prev_kind = c, kind
                continue
            code, needs_shift = KEYS[c]
        if prev is not None or prev_kind:
            t += max(8.0, gap)
        if needs_shift and not shift:
            lead = _lognorm(rng, p.shift_lead, 0.4, 45.0, 700.0)
            t = max(t, not_before + lead + 12.0, last_down + lead + 10.0)   # Shift goes down after the key before it
            out.append((t - lead, "down", "Shift"))
            shift = True
        t = max(t, not_before, free_at.get(code, 0.0) + 14.0)
        hold = _lognorm(rng, p.key_hold, 0.24, 38.0, 240.0)
        out.append((t, "down", code))
        out.append((t + hold, "up", code))
        free_at[code], last_down = t + hold, t
        if shift and not (n + 1 < len(strokes) and strokes[n + 1][0] == "char" and KEYS.get(strokes[n + 1][1], ("", False))[1]):
            up = t + rng.uniform(35.0, 130.0)                 # Shift comes up before the next plain key
            if shift_outlasts_key:
                up = max(up, t + hold + rng.uniform(8.0, 40.0))
            out.append((up, "up", "Shift"))
            shift = False
            not_before = up + 10.0
        prev, prev_kind = (c if kind == "char" else None), kind
    out.sort(key=lambda e: e[0])
    return out


_KEY_NAMES = {"cmd": "Meta", "command": "Meta", "ctrl": "Control", "option": "Alt", "opt": "Alt", "return": "Enter", "esc": "Escape",
              "space": "Space", "del": "Delete", "up": "ArrowUp", "down": "ArrowDown", "left": "ArrowLeft", "right": "ArrowRight",
              "pageup": "PageUp", "pagedown": "PageDown", "plus": "+", "comma": ","}
# Key names written any way round ("enter", "TAB") mean the key itself.
_KEY_NAMES.update({n.lower(): n for n in ("Enter", "Tab", "Shift", "Meta", "Control", "Alt", "Escape", "Backspace", "Delete", "Home", "End",
                                          "Insert", "CapsLock", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown",
                                          *(f"F{i}" for i in range(1, 13)))})


def _combo_parts(combo: str) -> list[str]:
    """ "Meta+A" → Meta, A. The + key itself: "+" or a final "++" ("Meta++")."""
    combo = combo.strip()
    if combo == "+":
        return ["+"]
    if combo.endswith("++"):
        return [k.strip() for k in combo[:-2].split("+") if k.strip()] + ["+"]
    return [k.strip() for k in combo.split("+") if k.strip()]


# A Mac's moves through text, and what does the same on Windows and Linux: ⌘← and ⌘→ go to the line's start and end
# (Home, End), ⌘↑ and ⌘↓ to the text's (Control+Home, Control+End), ⌥← and ⌥→ a word at a time (Control+← and →).
_MAC_MOVES = {("Meta", "ArrowLeft"): ("Home", None), ("Meta", "ArrowRight"): ("End", None), ("Meta", "ArrowUp"): ("Home", "Control"),
              ("Meta", "ArrowDown"): ("End", "Control"), ("Alt", "ArrowLeft"): ("ArrowLeft", "Control"),
              ("Alt", "ArrowRight"): ("ArrowRight", "Control")}


def off_mac(parts: list[str]) -> list[str]:
    """A combination written on a Mac, as Windows and Linux do the same: its moves through text as theirs
    (`_MAC_MOVES`, Shift kept, so a selection is still made); anything else as it is (Meta with a letter is
    Control in `plan_keys`)."""
    names = [_KEY_NAMES.get(k.lower(), k) for k in parts]
    *mods, key = names
    held = [m for m in ("Meta", "Alt") if m in mods]
    if len(held) == 1 and "Control" not in mods and (held[0], key) in _MAC_MOVES:
        key, add = _MAC_MOVES[(held[0], key)]
        mods = [m for m in mods if m != held[0]]
        if add:
            mods = [add] + mods
        return mods + [key]
    return parts


def plan_keys(p: Persona, rng: random.Random, combo: str) -> list[tuple[float, str, str]]:
    """A shortcut such as "Meta+A" or a single key: modifiers go down first and come up last. A character typed with
    Shift on a Mac keyboard ("?" is Shift and /) gets its Shift; a letter is the key itself (Meta+A is not Meta+Shift+A).
    Meta held with another key is the command key: off a Mac that is Control, so a flow made on a Mac ("Meta+A",
    "Meta+V") does the same on Windows and Linux, where Meta with a letter does nothing in a page. A Mac's moves
    through text (⌘←, ⌥→...) become what does the same there (`off_mac`)."""
    parts = _combo_parts(combo)
    if not parts:
        return []
    if not ON_MAC:
        parts = off_mac(parts)
    keys: list[str] = []
    for k in parts:
        k = _KEY_NAMES.get(k.lower(), k)
        if k == "Meta" and not ON_MAC and len(parts) > 1:
            k = "Control"
        if len(k) == 1 and k in KEYS:
            code, shifted = KEYS[k]
            if shifted and not k.isalpha() and "Shift" not in keys:
                keys.append("Shift")
            keys.append(code)
        else:
            keys.append(k if len(k) > 1 else k.upper())
    out, t = [], 0.0
    for k in keys[:-1]:
        out.append((t, "down", k))
        t += _lognorm(rng, 95, 0.3, 45, 260)
    hold = _lognorm(rng, p.key_hold, 0.24, 40, 220)
    out.append((t, "down", keys[-1]))
    out.append((t + hold, "up", keys[-1]))
    t += hold
    for k in reversed(keys[:-1]):
        t += rng.uniform(20, 90)
        out.append((t, "up", k))
    return out


# ---------------------------------------------------------------------------
# Raw input: the stock Playwright calls, kept from before any SDK wraps them
# ---------------------------------------------------------------------------

def _stock() -> dict[str, Callable[..., Awaitable[Any]]]:
    from playwright.async_api import Keyboard, Mouse

    raw = {f"mouse_{n}": Mouse.__dict__[n] for n in ("move", "down", "up", "wheel")}
    raw.update({f"key_{n}": Keyboard.__dict__[n] for n in ("down", "up", "insert_text")})
    return raw


try:
    RAW = _stock()        # taken at import, which runner.py does before it loads an engine SDK
except Exception:         # pragma: no cover - no Playwright (pure tests)
    RAW = {}

SEND_TIMEOUT = 8.0


class NotDrawn(RuntimeError):
    """The page isn't producing frames, so input can't reach it the way real input does."""


HOLD_DRIFT = 0.12          # share of presses during which the pointer creeps (measured: 0.12 in both browsers)
BUTTON_BITS = {"left": 1, "right": 2, "middle": 4}
MOD_BITS = {"Alt": 1, "Control": 2, "Meta": 4, "Shift": 8}


# How far everything under the pointer is scrolled: each scrollable box it is in, and the page. One sum, so a box at its
# end that hands the scroll on to the page still counts as moving.
SCROLLED_JS = """() => { let e = document.elementFromPoint(%.1f, %.1f), n = 0;
  if (!e) return Math.round(Math.abs(scrollX) + Math.abs(scrollY));
  for (; e && e.nodeType === 1; e = e.parentElement) n += Math.abs(e.scrollTop) + Math.abs(e.scrollLeft);
  return Math.round(n); }"""


def _scrolled_out(reads: list[tuple[float, float, Any]], began: float, lag: float = 50.0) -> bool:
    """Whether a swipe's steps have stopped moving anything: the latest reading is the same as one taken at least
    `lag` ms before it, steps were sent in between, and both were taken once the first steps could have landed
    (a page shows a step about 26 ms after it is sent, so two early readings can agree while it is moving)."""
    if len(reads) < 2:
        return False
    at, sent, now = reads[-1]
    for at0, sent0, then in reversed(reads[:-1]):
        if at - at0 >= lag:
            return at0 >= began + lag and sent - sent0 >= 4 and now == then
    return False


class FrameClock:
    """When the page's next screen frames start, in this computer's clock (ms). A move sent mid-frame is
    handled at the next frame start, exactly as a real one is."""

    def __init__(self, first_ms: float, period_ms: float):
        self.first, self.period, self.made = first_ms, period_ms, time.time()

    def index_after(self, wall_ms: float) -> int:
        return math.floor((wall_ms - self.first) / self.period) + 1

    def start(self, k: int) -> float:
        return self.first + k * self.period

    PROBE = """() => new Promise((done) => { let n = 0, first = 0;
      const tick = (t) => { if (n === 0) first = t; if (++n < 7) requestAnimationFrame(tick);
        else done([Date.now() - (performance.now() - t), (t - first) / 6]); };
      requestAnimationFrame(tick); })"""


class Hands:
    """Human-like input into one page. `finder` supplies isolated-world scripts (dom.py); tests pass fakes."""

    def __init__(self, page: Any, who: Persona, *, engine: str = "aliasmode-chromium", rng: random.Random | None = None,
                 cdp: Any = None, probe: Callable[[str], Awaitable[Any]] | None = None, dpr: float = 2.0):
        self.page, self.p, self.engine = page, who, engine
        self.rng = rng or random.Random()
        self.cdp, self.probe, self.dpr = cdp, probe, dpr
        self.chromium = engine != "aliasmode-firefox"
        # Chromium holds a move until the next frame starts, so mid-frame is the safe moment to send. Firefox handles
        # it on arrival (about 3 ms later), so it is sent just before the frame starts.
        self.lead = 0.5 if self.chromium else 0.2
        self.pos: tuple[float, float] | None = None
        self.buttons = 0
        self.mods = 0
        self.halted: Callable[[], bool] | None = None   # set by a flow: Stop pressed, so a long typing ends early
        self.clock: FrameClock | None = None
        self.lag = 24.4
        self.last_stamp = 0.0
        self.pending: list[Any] = []
        self.typing_memory: dict = {}
        self.grid = (self.rng.uniform(0, POINTER_STEP), self.rng.uniform(0, POINTER_STEP))   # where this mouse's counts fall
        self.settled = 0.0                 # when the pointer last came to rest on its target (ms, this computer's clock)
        self.raw_keys = self.chromium and cdp is not None
        # A Mac persona on an engine that reports a sent wheel step as a trackpad's scrolls like a trackpad: a mouse's
        # notch-shaped steps would carry a trackpad's wheelDelta there, which no real device sends.
        self.trackpad = engine in TRACKPAD_ENGINES and ON_MAC and cdp is not None
        # The browser's own drag and drop (draggable="true", a link or picture dragged). A Chromium browser starts it
        # with the system's drag, which follows the real mouse, not the one sent here: in a window on the screen the
        # drag would hang or drop at once. So while the left button is down the browser is asked to hand any drag it
        # starts to Masq, and the moves and the let go that follow go to it as drag events: the page sees what a
        # person's drag gives it (dragstart, dragenter, dragover, drop, dragend). Firefox's own driver does this itself.
        self.dragging: dict | None = None     # the drag the browser handed over, while it goes on
        self.drag_entered = False
        self.intercepting = False
        self.drags_heard = False

    # ---- raw sends ----
    def _send(self, coro: Awaitable[Any]) -> None:
        self.pending.append(asyncio.ensure_future(coro))

    async def flush(self) -> None:
        """Waits until the browser has taken everything sent. It stops answering pointer moves when its window
        isn't being drawn (minimized, or on another desktop), so that is said plainly instead of hanging."""
        pending, self.pending = self.pending, []
        if not pending:
            return
        try:
            await asyncio.wait_for(asyncio.gather(*pending), SEND_TIMEOUT)
        except asyncio.TimeoutError:
            for task in pending:
                task.cancel()
            raise NotDrawn("The browser stopped taking input. Its window is probably minimized or on another desktop; "
                           "bring it into view to continue.")

    async def _quiet(self, coro: Awaitable[Any]) -> None:
        try:
            await coro
        except Exception:
            pass                                           # a browser without it: its drags stay its own

    def _handed(self, ev: dict) -> None:
        if self.intercepting and self.buttons & BUTTON_BITS["left"] and self.dragging is None:
            self.dragging, self.drag_entered = ev.get("data") or {"items": [], "dragOperationsMask": 1}, False

    def _intercept(self, on: bool) -> None:
        """Asks the browser to hand over (`on`) or keep (off) the drags it starts. Sent in order with the presses."""
        if not self.drags_heard:
            self.drags_heard = True
            try:
                self.cdp.on("Input.dragIntercepted", self._handed)
            except Exception:
                pass
        self.intercepting = on
        self._send(self._quiet(self.cdp.send("Input.setInterceptDrags", {"enabled": on})))

    async def _mouse(self, kind: str, x: float, y: float, *, stamp_ms: float | None = None, button: str = "none", count: int = 0,
                     dx: float = 0.0, dy: float = 0.0) -> None:
        if self.chromium and self.cdp is not None and self.dragging is not None and kind in ("mouseMoved", "mouseReleased"):
            # A drag the browser handed over: the pointer's moves are drag moves, and letting go drops.
            if kind == "mouseReleased" and not self.drag_entered:    # let go before any move after the drag began
                self._send(self.cdp.send("Input.dispatchDragEvent", {"type": "dragEnter", "x": x, "y": y, "data": self.dragging, "modifiers": self.mods}))
            kind_ = "drop" if kind == "mouseReleased" else "dragOver" if self.drag_entered else "dragEnter"
            self.drag_entered = True
            self._send(self.cdp.send("Input.dispatchDragEvent", {"type": kind_, "x": x, "y": y, "data": self.dragging, "modifiers": self.mods}))
            if kind == "mouseReleased":
                self.dragging = None
            return
        if self.chromium and self.cdp is not None:
            if kind == "mouseMoved" and self.buttons:      # a move with a button down names that button, as a real drag does
                button = next(b for b, bit in BUTTON_BITS.items() if self.buttons & bit)
            msg: dict[str, Any] = {"type": kind, "x": x, "y": y, "button": button, "buttons": self.buttons, "modifiers": self.mods}
            if count:
                msg["clickCount"] = count
            if kind == "mouseWheel":
                msg.update(deltaX=dx, deltaY=dy)
            elif self.buttons and kind != "mouseReleased":
                msg["force"] = 0.5                         # a mouse with a button down reports half pressure; without this it reads 0
            if stamp_ms is None and kind in ("mousePressed", "mouseReleased"):
                stamp_ms = time.time() * 1000              # stamped as it leaves: the trip to the page then takes what a real press's does
            # A wheel step is left unstamped. The browser holds an injected one for about a frame longer than a real one, and
            # stamping it later to hide that is unsafe: some are handled sooner, and would then seem to come from the future.
            if stamp_ms is not None:
                msg["timestamp"] = stamp_ms / 1000.0
            self._send(self.cdp.send("Input.dispatchMouseEvent", msg))
            return
        m = self.page.mouse
        if kind == "mouseMoved":
            self._send(RAW["mouse_move"](m, x, y))
        elif kind == "mousePressed":
            self._send(RAW["mouse_down"](m, button=button, click_count=count or 1))
        elif kind == "mouseReleased":
            self._send(RAW["mouse_up"](m, button=button, click_count=count or 1))
        else:
            self._send(RAW["mouse_wheel"](m, dx, dy))

    async def _key(self, op: str, key: str, *, raw: bool = False) -> None:
        kb = self.page.keyboard
        if op == "insert":
            self._send(RAW["key_insert_text"](kb, key))
            return
        if key in MOD_BITS:
            self.mods = (self.mods | MOD_BITS[key]) if op == "down" else (self.mods & ~MOD_BITS[key])
        msg = key_message(op, key, self.mods) if raw else None
        if msg is not None:
            self._send(self.cdp.send("Input.dispatchKeyEvent", {**msg, "timestamp": time.time()}))
            return
        self._send(RAW["key_down" if op == "down" else "key_up"](kb, key))

    # ---- frames ----
    async def sync(self) -> FrameClock:
        now = time.time()
        if self.last_stamp > now * 1000 + 1000:
            # The computer's clock was set back (a time sync, the person). Every reading is stamped after the one
            # before, so each would be stamped ahead of the clock, where a move's time is up at once: a jump.
            self.last_stamp, self.clock = 0.0, None
        if self.clock and 0 <= now - self.clock.made < 4.0:
            return self.clock
        first, period = None, 1000 / 60
        if self.probe:
            try:
                first, period = await asyncio.wait_for(self.probe(FrameClock.PROBE), 2.0)
                period = 1000 / 120 if period < 11 else 1000 / 60 if period < 25 else period
            except Exception:
                first = None
        self.clock = FrameClock(first if first is not None else time.time() * 1000, period)
        return self.clock

    def _next_lag(self) -> float:
        """ms from a device reading to the frame that shows it: mostly steady, now and then shorter."""
        r = self.rng
        target = r.uniform(4.0, 19.0) if r.random() < 0.035 else r.gauss(24.4, 1.5)
        self.lag = min(27.6, max(3.0, 0.45 * self.lag + 0.55 * target))
        return self.lag

    def _snap(self, x: float, y: float) -> tuple[float, float]:
        return on_grid(x, y, self.grid)    # a mouse reports finer than a page pixel, so some moves repeat a pixel

    async def _walk(self, path: Path_) -> None:
        """Sends one move per frame along `path`, each stamped as a device reading a little earlier."""
        clock = await self.sync()
        perf = getattr(time, "perf_counter", time.monotonic)
        wall0, mono0 = time.time() * 1000, perf()
        now_ms = lambda: wall0 + (perf() - mono0) * 1000
        k = clock.index_after(wall0 + clock.period * self.lead + 2.0)
        frame = clock.start(k)
        end, rested = self._snap(*path.end), None
        samples = list(frame_samples(path, clock.start(k), clock.period, self._next_lag, self._snap, self.last_stamp))
        last_sent: float | None = None
        for i, (frame, stamp, x, y, _done) in enumerate(samples):
            due = lambda f: (f - clock.period * self.lead - now_ms()) / 1000
            wait = due(frame)                       # so that it is handled as that frame starts
            if wait > 0:
                await asyncio.sleep(wait)
                wait = due(frame)
                if wait > 0.001:
                    # The loop's clock is coarse on Windows (about 15 ms), and a sleep there can end that early:
                    # the rest is slept in a thread, whose sleep is precise, or two moves land in one frame.
                    await asyncio.to_thread(time.sleep, wait)
            if last_sent is not None:
                gap = (clock.period * 0.5 - (now_ms() - last_sent)) / 1000
                if gap > 0:
                    if i + 1 < len(samples):
                        continue
                    await asyncio.to_thread(time.sleep, gap)
            if i + 1 < len(samples) and due(samples[i + 1][0]) <= clock.period / 2000:
                # Held up (a busy moment), and the next move is due within half a frame: this one is dropped, so a
                # frame never gets two moves.
                continue
            await self._mouse("mouseMoved", x, y, stamp_ms=stamp)
            await asyncio.sleep(0)                  # let the scheduled send run now rather than bundling with the next move
            last_sent = now_ms()                    # stamped after the send task has actually run, not when it was queued
            self.last_stamp, self.pos = stamp, (x, y)
            if math.hypot(x - end[0], y - end[1]) > 2.0:
                rested = None
            elif rested is None:
                rested = frame                                 # within 2 px of where it stops: to anyone watching, it has arrived
        self.settled = rested if rested is not None else frame
        tail = (frame - time.time() * 1000) / 1000 + 0.004
        if tail > 0:
            await asyncio.sleep(tail)                          # until the frame that shows the last move
        await self.flush()

    # ---- what flows use ----
    async def enter(self, viewport: tuple[float, float]) -> None:
        """First move on a page: the pointer comes in from an edge rather than appearing mid-page."""
        if self.pos is not None:
            return
        w, h = viewport
        side = self.rng.random()
        self.pos = (self.rng.uniform(w * 0.2, w * 0.8), 2.0) if side < 0.6 else (2.0, self.rng.uniform(h * 0.2, h * 0.7)) if side < 0.8 else (w - 3.0, self.rng.uniform(h * 0.2, h * 0.7))

    async def move_to(self, x: float, y: float, width: float = 40.0, *, held: bool = False) -> None:
        start = self.pos or (x - 120.0, max(2.0, y - 160.0))
        await self._walk(plan_travel(self.p, self.rng, start, (x, y), width, held=held))
        self.pos = self._snap(x, y)

    async def pause(self, median_ms: float, sigma: float = 0.35, lo: float = 40.0, hi: float = 4000.0) -> None:
        await asyncio.sleep(_lognorm(self.rng, median_ms * self.p.think, sigma, lo, hi) / 1000)

    async def press(self, button: str = "left", count: int = 1) -> None:
        x, y = self.pos or (0.0, 0.0)
        if button == "left" and self.chromium and self.cdp is not None:
            self.dragging = None
            self._intercept(True)
        self.buttons |= BUTTON_BITS[button]
        await self._mouse("mousePressed", x, y, button=button, count=count)

    async def release(self, button: str = "left", count: int = 1) -> None:
        x, y = self.pos or (0.0, 0.0)
        self.buttons &= ~BUTTON_BITS[button]
        try:
            await self._mouse("mouseReleased", x, y, button=button, count=count)
        finally:
            if button == "left" and self.intercepting:
                self.dragging = None
                self._intercept(False)       # the person's own drags in this window are the browser's again
        await self.flush()

    async def rest(self, median_ms: float, sigma: float, lo: float, hi: float) -> None:
        """The pause on a target before pressing, counted from when the pointer arrived there: the last creep of the
        move and the wait for its frame are part of it, not added to it."""
        wait = self.settled + _lognorm(self.rng, median_ms, sigma, lo, hi) - time.time() * 1000
        if wait > 0:
            await asyncio.sleep(wait / 1000)

    async def hold(self, ms: float) -> None:
        """Keeps the button down for `ms`. A hand isn't perfectly still on a button: about one press in eight the
        pointer creeps a count or two meanwhile (measured in real clicks; never over 2 px)."""
        began = time.time()
        until = began + ms / 1000
        if self.pos is not None and self.clock is not None and ms >= 60 and self.rng.random() < HOLD_DRIFT:
            await asyncio.sleep(max(0.03, ms / 1000 * self.rng.uniform(0.3, 0.8)))
            step = POINTER_STEP * self.rng.choice((1, 1, 2, 2, 3, 4)) if self.chromium else 1.0   # Firefox drops a move within one pixel
            ang = self.rng.uniform(0, 2 * math.pi)
            x, y = self._snap(self.pos[0] + math.cos(ang) * step, self.pos[1] + math.sin(ang) * step)
            if (x, y) != self.pos:
                k = self.clock.index_after(time.time() * 1000 + self.clock.period * self.lead + 2.0)
                frame = self.clock.start(k)
                wait = (frame - self.clock.period * self.lead - time.time() * 1000) / 1000
                if wait > 0:
                    await asyncio.sleep(wait)
                stamp = max(frame - self._next_lag(), self.last_stamp + 5.0, began * 1000 + 3.0)   # a reading taken after the press
                await self._mouse("mouseMoved", x, y, stamp_ms=stamp)
                self.last_stamp, self.pos = stamp, (x, y)
                until = max(until, frame / 1000 + 0.006)       # the page sees the creep before the button comes up
        left = until - time.time()
        if left > 0:
            await asyncio.sleep(left)

    async def click_at(self, x: float, y: float, width: float, *, button: str = "left", count: int = 1) -> None:
        await self.move_to(x, y, width)
        await self.rest(self.p.dwell, 0.38, 48.0, 700.0)
        for n in range(1, count + 1):
            await self.press(button, n)
            try:
                await self.hold(_lognorm(self.rng, self.p.hold, 0.24, 46.0, 190.0))
            finally:
                await self.let_go(button, n)
            if n < count:
                await asyncio.sleep(max(45.0, self.rng.gauss(self.p.dbl_gap, 22.0) - self.p.hold) / 1000)   # ms: at least 45 between the clicks

    async def click(self, box: dict, *, button: str = "left", count: int = 1, kind: str = "button") -> tuple[float, float]:
        x, y = aim(self.rng, box, self.pos, kind)
        await self.click_at(x, y, min(box["width"], box["height"]) if kind != "field" else box["height"], button=button, count=count)
        return x, y

    async def hover(self, box: dict, seconds: float = 0.0) -> None:
        x, y = aim(self.rng, box, self.pos)
        await self.move_to(x, y, min(box["width"], box["height"]))
        if seconds > 0:
            await asyncio.sleep(seconds)

    async def let_go(self, button: str = "left", count: int = 1) -> None:
        """Releases the button whatever happened while it was down; if the page is gone, it is up as far as we know."""
        try:
            await self.release(button, count)
        except Exception:
            self.buttons &= ~BUTTON_BITS[button]

    async def drag(self, start: tuple[float, float], end: tuple[float, float], grip: float = 24.0, land: float = 40.0,
                   check: Callable[[], Awaitable[Any]] | None = None) -> bool:
        """Presses at `start`, moves to `end` and lets go. `check()`, asked once the pointer is at `start`, may say no
        (something else arrived there), and then nothing is pressed: False."""
        await self.move_to(*start, grip)
        await self.rest(self.p.dwell, 0.35, 60.0, 600.0)
        if check is not None and not await check():
            return False
        await self.press()
        try:
            await asyncio.sleep(_lognorm(self.rng, 190.0, 0.3, 110.0, 520.0) / 1000)
            await self.move_to(*end, land, held=True)
            await asyncio.sleep(_lognorm(self.rng, 170.0, 0.35, 90.0, 600.0) / 1000)
        finally:
            await self.let_go()
        return True

    async def wheel(self, distance: float, settle: Callable[[], Awaitable[bool]] | None = None) -> None:
        """Scrolls about `distance` px at the pointer. `settle()` may return True to stop early (the target is in view)."""
        if self.trackpad:
            await self.swipe(distance, settle)
            return
        x, y = self.pos or (200.0, 200.0)
        plan = plan_wheel(self.p, self.rng, distance, lines=not self.chromium)
        t0 = time.monotonic()
        for i, (at, dy) in enumerate(plan):
            wait = t0 + at / 1000 - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            elif wait < -0.004:
                t0 -= wait
            await self._mouse("mouseWheel", x, y, dy=dy)
            last_of_flick = i + 1 == len(plan) or plan[i + 1][0] - at > 170
            if last_of_flick:
                await self.flush()
                if settle and await settle():
                    return
        await self.flush()

    async def swipe(self, distance: float, settle: Callable[[], Awaitable[bool]] | None = None) -> None:
        """A trackpad's scroll: one step as each screen frame starts (`plan_trackpad`). `settle()` is asked when a
        swipe's glide ends. A swipe stops once what is under the pointer has stopped scrolling: going on into the
        page's end (a glide's last second) made Clearcote deliver held-button moves seconds later two to a frame."""
        x, y = self.pos or (200.0, 200.0)
        clock = await self.sync()
        plan = plan_trackpad(self.p, self.rng, distance, clock.period)
        k0 = clock.index_after(time.time() * 1000 + clock.period * self.lead + 2.0)
        where = SCROLLED_JS % (x, y)
        reads: list[tuple[float, float, Any]] = []      # (when asked, pixels sent by then, how far it was scrolled)
        asking: asyncio.Task | None = None
        sent, began = 0.0, time.time() * 1000
        try:
            for i, (at, dy, dx) in enumerate(plan):
                due = clock.start(k0 + round(at / clock.period)) - clock.period * self.lead
                if due > time.time() * 1000:
                    await asyncio.sleep((due - time.time() * 1000) / 1000)
                late = time.time() * 1000 - due
                if late > clock.period * self.lead - 1.5:
                    # Held up past its frame's start (a settle check, a busy loop, a sleep that overran): this step
                    # lands a frame later, and the rest move on with it, or the next would land in the same frame.
                    k0 += math.ceil((late - clock.period * self.lead + 1.5) / clock.period)
                await self._mouse("mouseWheel", x, y, dx=dx, dy=dy)
                sent += abs(dy)
                if asking is not None and asking.done():
                    if not asking.cancelled() and asking.exception() is None and asking.result() is not None:
                        reads.append((*asked, asking.result()))
                    asking = None
                    if _scrolled_out(reads, began):
                        break                                         # the page has gone as far as it goes
                if asking is None and self.probe:
                    asking, asked = asyncio.ensure_future(self.probe(where)), (time.time() * 1000, sent)
                if i + 1 == len(plan) or plan[i + 1][0] - at > 1.5 * clock.period:
                    await self.flush()
                    if settle and await settle():
                        return
        finally:
            if asking is not None:
                asking.cancel()
        await self.flush()

    async def bring_into_view(self, box: Callable[[], Awaitable[dict | None]], height: float, *, top: float = 70.0, bottom: float = 40.0) -> dict | None:
        """Wheels until the element `box()` measures sits clear of the window's edges (and of a header `top` px
        tall), the way a person scrolls to something before using it. Stops when the page can't scroll further.
        Returns the element's final box, or None if it is gone."""
        def placed(b: dict) -> bool:
            return b["y"] >= top and b["y"] + min(b["height"], height * 0.6) <= height - bottom

        stuck = 0
        past = self.rng.random() < SCROLL_PAST * self.p.wander     # this time the hand goes too far, and comes back
        for _ in range(40):
            b = await box()
            if b is None or placed(b):
                return b
            want = b["y"] + min(b["height"], height * 0.5) / 2 - height * self.rng.uniform(0.40, 0.66)
            going_past = past and height * 0.7 < abs(want) <= 900.0     # on the last stretch to it
            if going_past:
                want += math.copysign(height * self.rng.uniform(0.5, 0.75), want)   # the thing goes up past the top
                past = False

            async def settled() -> bool:
                await asyncio.sleep(self.rng.uniform(0.11, 0.2))      # the smooth scroll lands, the eye checks
                now = await box()
                return now is None or placed(now)

            await self.wheel(max(-900.0 - height, min(900.0 + height, want)) if going_past else max(-900.0, min(900.0, want)),
                             None if going_past else settled)
            await asyncio.sleep(self.rng.uniform(0.12, 0.28))
            after = await box()
            if after is None:
                return None
            stuck = stuck + 1 if abs(after["y"] - b["y"]) < 2 else 0
            if stuck >= 2:                                             # the end of the page: this is as close as it gets
                return after
        return await box()

    async def keys(self, plan: list[tuple[float, str, str]]) -> None:
        # One way for the whole plan, so the keys held are known to whichever side sends them.
        raw = self.raw_keys and not self.mods and _all_raw(plan)
        t0 = time.monotonic()
        held: list[str] = []
        try:
            for at, op, key in plan:
                if self.halted and self.halted():
                    break
                wait = t0 + at / 1000 - time.monotonic()
                if wait > 0:
                    await asyncio.sleep(wait)
                elif wait < -0.004:
                    t0 -= wait            # running late: push the rest back rather than squeeze a hold or a gap
                await self._key(op, key, raw=raw)
                if op == "down":
                    held.append(key)
                elif op == "up" and key in held:
                    held.remove(key)
        finally:
            # Stopped, out of time or failed part way: nothing is left held down (a held Shift would shift
            # whatever the next step types).
            for k in reversed(held):
                try:
                    await self._key("up", k, raw=raw)
                except Exception:
                    break                 # the page is gone, and its keys with it
        await self.flush()

    async def type(self, text: str, *, exact: bool = False) -> None:
        # Firefox takes a key that comes up after its Shift for a different key from the one that went down, leaves the
        # first one held, and repeats it until the next key (measured: a line ending in "?" grew a tail of them).
        # A word deleted at once goes only by raw keys, whose meaning (⌥⌫ is deleteWordBackward) is given here.
        word_fix = self.raw_keys and not exact
        if word_fix and self.probe:
            try:
                word_fix = not await asyncio.wait_for(self.probe(ONE_WORD_JS), 2.0)
            except Exception:
                word_fix = False          # can't tell: not risked
        await self.keys(plan_typing(self.p, self.rng, text, exact=exact, memory=self.typing_memory, shift_outlasts_key=not self.chromium,
                                    word_fix=word_fix))

    async def shortcut(self, combo: str) -> None:
        await self.keys(plan_keys(self.p, self.rng, combo))

    async def choose(self, box: dict, labels: list[str], index: int, chosen: Callable[[], Awaitable[bool]] | None = None) -> None:
        """Picks option `index` of a native dropdown the way a person does without the mouse: open it, type the
        start of the option's name until only it matches, Enter. The page then gets one real change event.
        `chosen()` says whether the option is already selected after typing: with no list open (a hidden window)
        the letters select it directly, and Enter would then submit the form instead."""
        want = labels[index].strip().lower()
        others = [lab.strip().lower() for i, lab in enumerate(labels) if i != index]
        prefix = next((want[:n] for n in range(1, len(want) + 1) if not any(o.startswith(want[:n]) for o in others)), want)
        await self.click(box)
        await asyncio.sleep(_lognorm(self.rng, 310.0 * self.p.think, 0.25, 200.0, 800.0) / 1000)
        t, plan = 0.0, []
        for ch in prefix:
            code, shifted = KEYS.get(ch, (None, False))
            if code is None:
                plan.append((t, "insert", ch))
            else:
                hold = _lognorm(self.rng, self.p.key_hold, 0.24, 40.0, 200.0)
                if shifted and not ch.isalpha():      # "(" and "+" are Shift and 9, Shift and =
                    plan += [(t, "down", "Shift"), (t + 30, "down", code), (t + 30 + hold, "up", code), (t + 60 + hold, "up", "Shift")]
                    t += 60
                else:
                    plan += [(t, "down", code), (t + hold, "up", code)]
            t += _lognorm(self.rng, 135.0, 0.3, 70.0, 320.0)     # well inside the list's one-second search window
        await self.keys(sorted(plan, key=lambda e: e[0]))
        await asyncio.sleep(_lognorm(self.rng, 230.0, 0.3, 120.0, 600.0) / 1000)
        if chosen is None or not await chosen():
            await self.shortcut("Enter")
