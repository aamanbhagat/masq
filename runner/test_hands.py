import asyncio
import json
import math
import random
import time
import types
from pathlib import Path

import pytest

import bench
import hands as H
import humanscore as hs

HUMAN = sorted((Path(__file__).parent / "fixtures" / "human").glob("*.json"))
SEEDS = [10000, 23456, 31337, 44001, 58210, 60606, 71717, 88123, 90210, 99999]


def failing(cap):
    return sorted(c["id"] for c in hs.failed(cap))


def variant(**swap):
    """hands with some of its planning swapped out (a control, or the model with a part switched off)."""
    return types.SimpleNamespace(**{**{k: getattr(H, k) for k in ("persona", "_lognorm", "aim", "plan_travel", "frame_samples", "plan_typing", "plan_wheel", "KEYS")}, **swap})


# ---- the test is fair: it accepts people ---------------------------------------------------------

@pytest.mark.parametrize("path", HUMAN, ids=lambda p: p.name)
def test_real_captures_pass_every_check(path):
    cap = json.loads(path.read_text())
    assert failing(cap) == []
    measured = sum(1 for c in hs.checks(cap) if c["ok"])
    assert measured >= 55, "a real capture should be measured on nearly every check"


def test_there_is_a_real_capture_to_calibrate_on():
    assert HUMAN, "fixtures/human is empty: the limits would rest on published ranges alone"


# ---- ...and rejects scripts ------------------------------------------------------------------------

def straight_line(p, rng, start, end, width, held=False):          # the classic bot: even steps along a ruler
    d = math.hypot(end[0] - start[0], end[1] - start[1])
    return H.Path_(start, [(0.0, max(80.0, d * 1.2), end[0] - start[0], end[1] - start[1], 0.0, 0.0, 0.0)], end, [], 16.0, 0.0)


class Linear(H.Path_):
    @staticmethod
    def _progress(tau, sigma):
        return min(1.0, max(0.0, tau))


class Smooth(H.Path_):                                             # one symmetric ease-in-out curve, no corrections, no noise
    @staticmethod
    def _progress(tau, sigma):
        tau = min(1.0, max(0.0, tau))
        return tau * tau * (3 - 2 * tau)


def linear_move(p, rng, start, end, width, held=False):
    d = math.hypot(end[0] - start[0], end[1] - start[1])
    return Linear(start, [(0.0, max(80.0, d * 1.2), end[0] - start[0], end[1] - start[1], 0.0, 0.0, 0.0)], end, [], 16.0, 0.0)


def smooth_move(p, rng, start, end, width, held=False):
    d = math.hypot(end[0] - start[0], end[1] - start[1])
    bow = 0.08 * d
    ux, uy = (end[0] - start[0]) / max(d, 1), (end[1] - start[1]) / max(d, 1)
    return Smooth(start, [(0.0, 500.0, end[0] - start[0], end[1] - start[1], 0.0, -uy * bow, ux * bow)], end, [], 16.0, 0.0)


def teleport(p, rng, start, end, width, held=False):
    return H.Path_(start, [(0.0, 1.0, end[0] - start[0], end[1] - start[1], 0.3, 0.0, 0.0)], end, [], 16.0, 0.0)


def dead_centre(rng, box, came_from=None, kind="button"):
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def metronome(p, rng, text, exact=False, memory=None, **_):             # every key the same time apart, held the same time
    out, t, shift = [], 0.0, False
    for c in text:
        code, needs = H.KEYS[c]
        if needs != shift:
            out.append((t - 5, "down" if needs else "up", "Shift"))
            shift = needs
        out += [(t, "down", code), (t + 50, "up", code)]
        t += 90
    return sorted(out + ([(t, "up", "Shift")] if shift else []), key=lambda e: e[0])


def one_jump(p, rng, distance, lines=False):
    return [(0.0, float(distance))]


def even_wheel(p, rng, distance, lines=False):
    return [(i * 20.0, 100.0) for i in range(int(distance // 100))]


@pytest.mark.parametrize("swap, must_fail", [
    ({"plan_travel": teleport}, {"moves_with_a_path"}),
    ({"plan_travel": linear_move}, {"speed_peaks", "speed_variation", "ruler_straight", "straightness"}),
    ({"plan_travel": smooth_move}, {"speed_peaks", "speed_variation", "ruler_straight", "straightness", "move_time_variation"}),
    ({"aim": dead_centre}, {"dead_centre", "end_spread_along", "end_spread_across"}),
    ({"plan_typing": metronome}, {"key_gap_variation", "key_hold_spread", "corrections", "same_hand_slower", "pause_at_words", "rollover"}),
    ({"plan_wheel": one_jump}, set()),      # a single wheel event can't be scored as a pattern; the bench catches it as scrolling shape below
    ({"plan_wheel": even_wheel}, {"wheel_shape", "wheel_burst_start", "wheel_gap_variation"}),
], ids=["teleport", "straight even steps", "one smooth curve", "exact centre", "metronome typing", "one wheel jump", "even wheel"])
def test_scripted_input_is_rejected(swap, must_fail):
    got = set(failing(bench.simulate(31337, model=variant(**swap))))
    assert must_fail <= got, f"expected {sorted(must_fail - got)} to fail too"
    if must_fail:
        assert got, "a control must not pass"


def test_instant_presses_and_scripted_scrolling_are_rejected():
    cap = bench.simulate(31337)
    for e in cap["events"]:                       # press the instant the pointer arrives, release at once
        if e["k"] in ("mu", "pu", "cl"):
            down = max((d for d in cap["events"] if d["k"] == "md" and d["ts"] <= e["ts"]), key=lambda d: d["ts"])
            e["ts"] = e["t"] = down["ts"] + 2
    got = failing(cap)
    assert "click_hold_ms" in got and "click_hold_shortest_ms" in got
    cap = bench.simulate(31337)
    last = max(e["t"] for e in cap["events"])
    cap["events"].append({"t": last + 5000, "k": "sc", "y": 4000, "x": 0})   # scrollIntoView: the page moves with no input
    assert "scroll_without_cause" in failing(cap)
    cap = bench.simulate(31337)
    for e in cap["events"]:
        if "tr" in e:
            e["tr"] = 0                            # element.click() and dispatchEvent are not real input
    assert "trusted" in failing(cap)


# ---- every part of the model earns its place -------------------------------------------------------

def test_switching_off_a_part_of_the_model_fails_its_check():
    def no_corrections(p, rng, start, end, width, held=False):
        whole = H.plan_travel(p, rng, start, end, width, held=held)      # the same time, made in one push that lands exactly
        return H.Path_(start, [(0.0, whole.duration, end[0] - start[0], end[1] - start[1], p.skew, 0.0, 0.0)], end, [], 16.0, 0.0)
    assert {"speed_peaks", "ruler_straight"} <= set(failing(bench.simulate(44001, model=variant(plan_travel=no_corrections))))

    def no_spread(p, rng, text, exact=False, memory=None, **_):
        return H.plan_typing(p, rng, text, exact=True)
    assert "corrections" in failing(bench.simulate(44001, model=variant(plan_typing=no_spread)))

    def every_frame(path, first, period, next_lag, snap, last=0.0):
        yield from H.frame_samples(path, first, period, lambda: 24.4, lambda x, y: (round(x), round(y)), last)
    assert "zero_steps" in failing(bench.simulate(44001, model=variant(frame_samples=every_frame)))

    def half_pixels(x, y, origin=(0.0, 0.0)):
        return math.floor(x * 2 + 0.5) / 2, math.floor(y * 2 + 0.5) / 2
    assert failing(bench.simulate(44001, model=variant(on_grid=half_pixels))) == ["fine_positions"]
    assert failing(bench.simulate(44001, model=variant(HOLD_DRIFT=0.0))) == ["hold_moves"]


def test_input_without_a_devices_marks_is_rejected():
    """What a device stamps on an event and a bare script doesn't: when it happened, and a held button's pressure."""
    cap = bench.simulate(31337)
    for e in cap["events"]:
        if e["k"] in ("pd", "md", "pu", "mu", "kd", "ku", "wh"):
            e["t"] = e["ts"] + 0.4                 # handled the instant it was made: sent with no device time
        if e["k"] in ("pd", "pm"):
            e["pr"] = 0
    assert {"press_lag_ms", "key_lag_ms", "wheel_lag_ms", "press_pressure"} <= set(failing(cap))
    cap = bench.simulate(31337)
    for e in cap["events"]:
        if e["k"] == "wh":
            e["t"] = e["ts"] + 18.0                # held about a frame longer than a real one: what Chromium does to an injected step
    assert failing(cap) == ["wheel_lag_ms"] and "wheel_lag_ms" in hs.known_limits(cap)
    assert hs.failed(cap, unexpected=True) == []


# ---- the model itself -----------------------------------------------------------------------------

@pytest.mark.parametrize("seed", SEEDS)
def test_every_persona_passes_the_scorer(seed):
    assert failing(bench.simulate(seed)) == []
    assert failing(bench.simulate(seed, gecko=True)) == [], "Firefox's wheel shape"


def test_firefox_wheel_steps_are_whole_lines_that_grow_through_a_flick():
    for seed in range(30):
        for distance in (300, 1500, -800, 40):
            plan = H.plan_wheel(H.persona(seed), random.Random(seed), distance, lines=True)
            assert all(abs(dy) % 16 == 0 and dy != 0 for _t, dy in plan) and abs(plan[0][1]) == 16
            assert abs(sum(dy for _t, dy in plan) - distance) <= 40
            for (ta, da), (tb, db) in zip(plan, plan[1:]):
                assert tb - ta >= 13
                if tb - ta > 170:
                    assert abs(db) == 16, "after a pause a flick starts with one line"
    assert failing(bench.simulate(31337, gecko=True, model=variant(plan_wheel=lambda p, rng, d, lines=False: H.plan_wheel(p, rng, d)))) == ["wheel_burst_start", "wheel_shape"]


def test_personas_are_stable_and_differ():
    assert H.persona(4321) == H.persona(4321)
    a, b = H.persona(4321), H.persona(4322)
    assert a != b and abs(a.wpm - b.wpm) + abs(a.fitts_b - b.fitts_b) > 1


def test_a_profile_keeps_its_persona_across_model_changes(tmp_path):
    first = H.load_persona(tmp_path, 777)
    saved = json.loads((tmp_path / "motor.json").read_text())
    saved["wpm"] = 61.5
    (tmp_path / "motor.json").write_text(json.dumps(saved))
    assert H.load_persona(tmp_path, 777).wpm == 61.5, "the saved rhythm wins over a newer formula"
    assert H.load_persona(tmp_path, 778) == H.persona(778), "another seed gets its own"
    assert first.seed == 777


def test_two_runs_of_one_profile_differ_but_stay_in_character():
    a, b = bench.simulate(60606, rng_seed=1), bench.simulate(60606, rng_seed=2)
    assert [e["x"] for e in a["events"] if e["k"] == "mm"][:300] != [e["x"] for e in b["events"] if e["k"] == "mm"][:300]
    fa, fb = hs.features(a), hs.features(b)
    assert abs(fa["key_gap_ms"] - fb["key_gap_ms"]) < 0.25 * fa["key_gap_ms"]
    slow, fast = H.Persona(**{**H.persona(1).__dict__, "wpm": 36}), H.Persona(**{**H.persona(1).__dict__, "wpm": 78})
    gap = lambda p: [b[0] - a[0] for a, b in zip(*[[e for e in H.plan_typing(p, random.Random(5), bench.LINE_A, exact=True) if e[1] == "down"]] * 2)]
    downs = lambda p: [e[0] for e in H.plan_typing(p, random.Random(5), bench.LINE_A, exact=True) if e[1] == "down"]
    assert downs(slow)[-1] > 1.6 * downs(fast)[-1]
    del gap


def spelled(plan):
    out, shift, word = [], False, False
    for _t, op, key in plan:
        if key == "Shift":
            shift = op == "down"
        elif key == H.WORD_MOD:
            word = op == "down"
        elif op == "insert":
            out.append(key)
        elif op == "down":
            if key == "Backspace" and word:
                while out and out[-1] != " ":
                    out.pop()
            elif key == "Backspace":
                out[-1:] = []
            else:
                out.append(next(c for c, (code, sh) in H.KEYS.items() if code == key and sh == shift))
    return "".join(out)


@pytest.mark.parametrize("text", [bench.LINE_A, bench.LINE_B, "Hello, World! (v2.0) <a@b.co> #1 ~50% {ok} \"q\" it's A_B+C=D|E\\F", "MiXeD CaSe & $ymb0ls\tTab\nNew", "naïve café 東京 ok", "aaa bbb  cc"])
def test_typing_always_spells_the_text(text):
    for seed in range(80):
        plan = H.plan_typing(H.persona(seed), random.Random(seed), text, memory={}, word_fix=seed % 2 == 0)
        assert spelled(plan) == text, seed
        assert plan == sorted(plan, key=lambda e: e[0])
        held = {}
        for t, op, key in plan:               # a key is never pressed while it is still down, and every key comes up
            if op == "down":
                assert key not in held, (seed, key)
                held[key] = t
            elif op == "up":
                assert t - held.pop(key) >= 30 or key == "Shift"
        assert not held


def test_secrets_are_typed_without_mistakes():
    for seed in range(30):
        plan = H.plan_typing(H.persona(seed), random.Random(seed), "Tr4vel!2026x", exact=True)
        assert not any(key == "Backspace" for _t, _op, key in plan) and spelled(plan) == "Tr4vel!2026x"


def test_typos_happen_and_are_fixed_over_a_page_of_text():
    text = (bench.LINE_A + " ") * 6
    backs = [sum(1 for _t, op, k in H.plan_typing(H.persona(s), random.Random(s), text, memory={}) if op == "down" and k == "Backspace") for s in range(20)]
    assert min(backs) >= 2 and max(backs) <= 0.12 * len(text)


def test_shortcuts_hold_modifiers_around_the_key(monkeypatch):
    monkeypatch.setattr(H, "ON_MAC", True)
    plan = H.plan_keys(H.persona(1), random.Random(1), "Meta+Shift+A")
    assert [(op, k) for _t, op, k in plan] == [("down", "Meta"), ("down", "Shift"), ("down", "KeyA"), ("up", "KeyA"), ("up", "Shift"), ("up", "Meta")]
    assert [(op, k) for _t, op, k in H.plan_keys(H.persona(1), random.Random(1), "Enter")] == [("down", "Enter"), ("up", "Enter")]
    assert H.plan_keys(H.persona(1), random.Random(1), "cmd+a")[0][2] == "Meta"


def test_the_command_key_of_a_flow_is_control_off_a_mac(monkeypatch):
    monkeypatch.setattr(H, "ON_MAC", False)
    keys = lambda combo: [k for _t, op, k in H.plan_keys(H.persona(1), random.Random(1), combo) if op == "down"]
    assert keys("Meta+A") == ["Control", "KeyA"] and keys("cmd+shift+v") == ["Control", "Shift", "KeyV"]
    assert keys("Control+A") == ["Control", "KeyA"]
    assert keys("Meta") == ["Meta"], "the key by itself is still that key"
    # A Mac's moves through text: to the line's or the text's start and end, a word at a time; Shift still selects.
    assert keys("Meta+ArrowLeft") == ["Home"] and keys("Meta+Shift+ArrowRight") == ["Shift", "End"]
    assert keys("cmd+up") == ["Control", "Home"] and keys("Meta+Shift+ArrowDown") == ["Control", "Shift", "End"]
    assert keys("Alt+ArrowLeft") == ["Control", "ArrowLeft"] and keys("Alt+Shift+ArrowRight") == ["Control", "Shift", "ArrowRight"]
    assert keys("Control+ArrowLeft") == ["Control", "ArrowLeft"] and keys("Meta+Alt+ArrowLeft") == ["Control", "Alt", "ArrowLeft"]


def test_a_macs_moves_through_text_stay_as_they_are_on_a_mac(monkeypatch):
    monkeypatch.setattr(H, "ON_MAC", True)
    keys = lambda combo: [k for _t, op, k in H.plan_keys(H.persona(1), random.Random(1), combo) if op == "down"]
    assert keys("Meta+ArrowLeft") == ["Meta", "ArrowLeft"] and keys("Alt+ArrowRight") == ["Alt", "ArrowRight"]


def test_the_two_clicks_of_a_double_click_are_at_least_45_ms_apart(monkeypatch):
    import asyncio
    import dataclasses
    who = dataclasses.replace(H.persona(1), dbl_gap=60, hold=110)    # a quick person: the gap left after the hold is short
    h = H.Hands(None, who, rng=random.Random(3))
    async def nothing(*_a, **_k):
        return None
    for name in ("move_to", "rest", "press", "hold", "let_go"):
        monkeypatch.setattr(h, name, nothing)
    slept = []
    real = asyncio.sleep
    monkeypatch.setattr(asyncio, "sleep", lambda s, *a: slept.append(s) or real(0))
    for _ in range(20):
        asyncio.run(h.click_at(10, 10, 20, count=2))
    assert slept and min(slept) >= 0.045, min(slept)


def test_wheel_plans_cover_the_distance_with_real_shapes():
    for seed in range(30):
        for distance in (300, 1500, -800, 40):
            plan = H.plan_wheel(H.persona(seed), random.Random(seed), distance)
            total = sum(dy for _t, dy in plan)
            assert abs(total - distance) <= 62 and (total > 0) == (distance > 0)
            for (ta, da), (tb, db) in zip(plan, plan[1:]):
                assert tb - ta >= 20
                if abs(db) != 4.0:                       # a bigger step only ever follows a small one, quickly, at the measured size
                    assert abs(da) == 4.0 and tb - ta <= 103 and abs(abs(db) - H.wheel_step(tb - ta)) <= 1.2
            assert abs(plan[0][1]) == 4.0


def test_travel_starts_and_ends_exactly_and_takes_longer_for_harder_targets():
    p, rng = H.persona(5), random.Random(5)
    for _ in range(200):
        a, b = (rng.uniform(0, 1200), rng.uniform(0, 700)), (rng.uniform(0, 1200), rng.uniform(0, 700))
        path = H.plan_travel(p, rng, a, b, rng.choice((14, 40, 120)))
        assert path.at(0) == pytest.approx(a, abs=1.5) and path.at(path.duration + 1) == b
    easy = sum(H.plan_travel(p, rng, (0, 0), (200, 0), 150).duration for _ in range(200))
    hard = sum(H.plan_travel(p, rng, (0, 0), (900, 0), 12).duration for _ in range(200))
    assert hard > 1.8 * easy
    assert sum(H.plan_travel(p, rng, (0, 0), (400, 0), 30, held=True).duration for _ in range(200)) > 1.15 * sum(H.plan_travel(p, rng, (0, 0), (400, 0), 30).duration for _ in range(200))


def test_presses_land_inside_the_element():
    rng = random.Random(9)
    for _ in range(3000):
        box = {"x": rng.uniform(0, 900), "y": rng.uniform(0, 600), "width": rng.choice((8, 14, 40, 300)), "height": rng.choice((8, 14, 30, 60))}
        kind = rng.choice(("button", "field", "round"))
        x, y = H.aim(rng, box, (rng.uniform(0, 900), rng.uniform(0, 600)), kind)
        assert box["x"] < x < box["x"] + box["width"] and box["y"] < y < box["y"] + box["height"]
        if kind == "round":
            assert ((x - box["x"] - box["width"] / 2) / (box["width"] / 2)) ** 2 + ((y - box["y"] - box["height"] / 2) / (box["height"] / 2)) ** 2 <= 1.0


def test_one_move_per_frame_with_device_like_timestamps():
    p, rng = H.persona(3), random.Random(3)
    path = H.plan_travel(p, rng, (100, 100), (800, 500), 30)
    snap = lambda x, y: (math.floor(x * 2 + 0.5) / 2, math.floor(y * 2 + 0.5) / 2)
    out = list(H.frame_samples(path, 5000.0, 1000 / 60, lambda: rng.gauss(24.4, 1.5), snap))
    frames = [f for f, *_ in out]
    assert len(set(frames)) == len(frames), "never two moves in one frame"
    stamps = [s for _f, s, *_ in out]
    assert all(b - a >= 5 for a, b in zip(stamps, stamps[1:])) and all(14 <= f - s <= 32 for f, s, *_ in out)
    assert out[-1][2:4] == snap(800, 500)
    assert all(a[2:4] != b[2:4] for a, b in zip(out, out[1:])), "no report without movement"


# ---- sending: what reaches the browser -------------------------------------------------------------

class FakeCdp:
    def __init__(self):
        self.sent = []

    async def send(self, method, params):
        self.sent.append((method, params))


def test_hands_send_raw_browser_input_only(monkeypatch):
    async def scenario():
        cdp = FakeCdp()
        keys = []

        async def down(kb, key):
            keys.append(("down", key))

        async def up(kb, key):
            keys.append(("up", key))
        monkeypatch.setitem(H.RAW, "key_down", down)
        monkeypatch.setitem(H.RAW, "key_up", up)
        page = types.SimpleNamespace(keyboard=object(), mouse=object())
        h = H.Hands(page, H.persona(8), cdp=cdp, rng=random.Random(8), dpr=2)
        h.pos = (50.0, 50.0)
        await h.click({"x": 300, "y": 200, "width": 80, "height": 30})
        asked = [(i, p["enabled"]) for i, (m, p) in enumerate(cdp.sent) if m == "Input.setInterceptDrags"]
        pressed_at = next(i for i, (m, p) in enumerate(cdp.sent) if p.get("type") == "mousePressed")
        assert [on for _i, on in asked] == [True, False] and asked[0][0] == pressed_at - 1 and asked[1][0] == len(cdp.sent) - 1, \
            "the browser hands over a drag it starts only while the left button is down"
        cdp.sent[:] = [x for x in cdp.sent if x[0] != "Input.setInterceptDrags"]
        sent = [p for _m, p in cdp.sent]
        kinds = [p["type"] for p in sent]
        assert set(m for m, _p in cdp.sent) == {"Input.dispatchMouseEvent"}
        at = kinds.index("mousePressed")
        assert kinds[-1] == "mouseReleased" and kinds.count("mousePressed") == 1 and at > 8 and len(kinds) - at <= 3
        moves = sent[:at]
        assert all(p["type"] == "mouseMoved" and "timestamp" in p and p["buttons"] == 0 and p["button"] == "none" and "force" not in p for p in moves)
        counts = [((p["x"] - h.grid[0]) / H.POINTER_STEP, (p["y"] - h.grid[1]) / H.POINTER_STEP) for p in moves]
        assert all(abs(cx - round(cx)) < 1e-6 and abs(cy - round(cy)) < 1e-6 for cx, cy in counts), "positions step in mouse counts"
        assert len({round((p["x"] * 2) % 1, 3) for p in moves}) > 4, "and so fall anywhere within a pixel, as a real mouse's do"
        press, release = sent[at], sent[-1]
        assert 300 < press["x"] < 380 and 200 < press["y"] < 230 and press["buttons"] == 1 and press["clickCount"] == 1
        assert press["force"] == 0.5 and "force" not in release, "a held button reports a mouse's pressure, a released one none"
        assert abs(press["timestamp"] - time.time()) < 5 and release["timestamp"] >= press["timestamp"], "presses carry the time they were made"
        cdp.sent.clear()
        await h.drag((320, 215), (600, 215))
        held = [p for _m, p in cdp.sent if p.get("type") == "mouseMoved" and p["buttons"] == 1]
        assert held and all(p["button"] == "left" and p["force"] == 0.5 for p in held), "a held move names the button, or the page loses the drag"
        await h.shortcut("Meta+A")
        mod = "Meta" if H.ON_MAC else "Control"     # off a Mac, Meta+key goes to the browser as Control+key
        assert keys == [("down", mod), ("down", "KeyA"), ("up", "KeyA"), ("up", mod)] and h.mods == 0
        cdp.sent.clear()
        await h.type("Hi, ok", exact=True)
        typed = [p for m, p in cdp.sent if m == "Input.dispatchKeyEvent"]
        assert len(typed) == len(cdp.sent) and len(keys) == 4, "typing keys go straight to the browser, each with the time it was struck"
        assert all(abs(p["timestamp"] - time.time()) < 20 for p in typed)
        assert "".join(p["text"] for p in typed if p["type"] == "keyDown") == "Hi, ok" and h.mods == 0
        first = typed[1]
        assert typed[0]["key"] == "Shift" and typed[0]["type"] == "rawKeyDown" and typed[0]["modifiers"] == 8 and typed[0]["location"] == 1
        assert (first["key"], first["code"], first["windowsVirtualKeyCode"], first["modifiers"]) == ("H", "KeyH", 72, 8)
        cdp.sent.clear()
        await h.shortcut("Backspace")
        assert [(p["type"], p["key"], p["commands"] if p["type"] != "keyUp" else None) for _m, p in cdp.sent] == \
            [("rawKeyDown", "Backspace", ["deleteBackward"] if H.ON_MAC else []), ("keyUp", "Backspace", None)]
    asyncio.run(scenario())


class DraggingCdp(FakeCdp):
    """A browser whose page starts its own drag (draggable="true") once the pointer moves a few pixels with the button down."""

    def __init__(self):
        super().__init__()
        self.handlers, self.intercept = {}, False

    def on(self, event, fn):
        self.handlers[event] = fn

    async def send(self, method, params):
        await super().send(method, params)
        if method == "Input.setInterceptDrags":
            self.intercept = params["enabled"]
        elif params.get("type") == "mousePressed":
            self.at = (params["x"], params["y"])
        elif params.get("type") == "mouseMoved" and params.get("buttons") == 1 and self.intercept and abs(params["x"] - self.at[0]) + abs(params["y"] - self.at[1]) > 4:
            self.handlers["Input.dragIntercepted"]({"data": {"items": [{"mimeType": "text/plain", "data": "card"}], "dragOperationsMask": 1}})


def test_a_drag_the_browser_starts_goes_on_as_drag_events_along_the_same_path():
    async def scenario():
        cdp = DraggingCdp()
        page = types.SimpleNamespace(keyboard=object(), mouse=object())
        h = H.Hands(page, H.persona(8), cdp=cdp, rng=random.Random(8), dpr=2)
        h.pos = (50.0, 50.0)
        await h.drag((320, 215), (600, 215))
        seq = [(m.split(".")[1], p.get("type") or p.get("enabled")) for m, p in cdp.sent]
        at = seq.index(("dispatchMouseEvent", "mousePressed"))
        assert seq[at - 1] == ("setInterceptDrags", True) and seq[-1] == ("setInterceptDrags", False)
        after = seq[at + 1:-1]
        first = after.index(("dispatchDragEvent", "dragEnter"))
        assert first >= 1 and set(after[:first]) == {("dispatchMouseEvent", "mouseMoved")}, "the pointer moves with the button down until the page's drag starts"
        assert set(after[first + 1:-1]) == {("dispatchDragEvent", "dragOver")} and after[-1] == ("dispatchDragEvent", "drop")
        overs = [p for m, p in cdp.sent if m == "Input.dispatchDragEvent" and p["type"] == "dragOver"]
        assert len(overs) > 8 and all(p["data"]["items"][0]["data"] == "card" for p in overs), "one drag move per frame, as the pointer's were"
        assert ("dispatchMouseEvent", "mouseReleased") not in after, "a drop ends a drag: the page gets no mouseup after it"
        drop = cdp.sent[-2][1]
        assert 560 < drop["x"] < 640 and h.buttons == 0 and h.dragging is None
        cdp.sent.clear()
        await h.click({"x": 300, "y": 200, "width": 80, "height": 30})
        assert not any(m == "Input.dispatchDragEvent" for m, _p in cdp.sent), "a click after it is a click"
    asyncio.run(scenario())


def test_typing_keys_match_what_playwright_sends():
    """The fields for each typing key are the ones Playwright's own keyboard sends (its US layout), so a page sees
    the same events either way. Keys with editing commands or other modifiers are left to Playwright."""
    assert H.key_message("down", "KeyA", 0) == {"type": "keyDown", "modifiers": 0, "windowsVirtualKeyCode": 65, "code": "KeyA", "commands": [],
                                                "key": "a", "text": "a", "unmodifiedText": "a", "autoRepeat": False, "location": 0, "isKeypad": False}
    assert H.key_message("up", "Digit1", 8) == {"type": "keyUp", "modifiers": 8, "key": "!", "windowsVirtualKeyCode": 49, "code": "Digit1", "location": 0}
    for ch, (code, shifted) in H.KEYS.items():
        msg = H.key_message("down", code, 8 if shifted else 0)
        assert msg["key"] == {"\n": "Enter", "\t": "Tab"}.get(ch, ch) and msg["text"] == {"\n": "\r", "\t": ""}.get(ch, ch), ch
    codes = {"Backquote": 192, "Minus": 189, "Equal": 187, "BracketLeft": 219, "BracketRight": 221, "Backslash": 220, "Semicolon": 186, "Quote": 222,
             "Comma": 188, "Period": 190, "Slash": 191, "Space": 32, "Enter": 13, "Tab": 9, "Backspace": 8, "KeyZ": 90, "Digit0": 48}
    assert all(H.RAW_KEYS[c][0] == vk for c, vk in codes.items())
    assert H.key_message("down", "Tab", 0)["type"] == "rawKeyDown" and H.key_message("down", "Enter", 0)["text"] == "\r"
    assert H.key_message("down", "ArrowLeft", 0) is None and H.key_message("down", "KeyA", 4) is None and H.key_message("down", "Meta", 4) is None


def test_the_pointer_creeps_during_some_presses_and_never_far(monkeypatch):
    async def presses(share: float) -> list[float]:
        monkeypatch.setattr(H, "HOLD_DRIFT", share)
        cdp = FakeCdp()
        h = H.Hands(types.SimpleNamespace(keyboard=object(), mouse=object()), H.persona(3), cdp=cdp, rng=random.Random(3))
        h.pos, h.clock = (200.0, 200.0), H.FrameClock(time.time() * 1000, 1000 / 60)
        out = []
        for _ in range(40):
            await h.press()
            at = h.pos
            await h.hold(60.0)
            await h.release()
            out.append(math.hypot(h.pos[0] - at[0], h.pos[1] - at[1]))
        drift = [p for _m, p in cdp.sent if p.get("type") == "mouseMoved"]
        assert all(p["buttons"] == 1 and p["button"] == "left" and p["force"] == 0.5 and "timestamp" in p for p in drift)
        return out

    async def right_presses() -> list[dict]:
        monkeypatch.setattr(H, "HOLD_DRIFT", 1.0)
        cdp = FakeCdp()
        h = H.Hands(types.SimpleNamespace(keyboard=object(), mouse=object()), H.persona(3), cdp=cdp, rng=random.Random(5))
        h.pos, h.clock = (200.0, 200.0), H.FrameClock(time.time() * 1000, 1000 / 60)
        for _ in range(6):
            await h.press("right")
            await h.hold(80.0)
            await h.release("right")
        assert h.buttons == 0 and not any(m == "Input.setInterceptDrags" for m, _p in cdp.sent), "only the left button's drags are handed over"
        return [p for _m, p in cdp.sent]

    sent = asyncio.run(right_presses())
    assert all(p["button"] == "right" for p in sent if p["type"] in ("mousePressed", "mouseReleased"))
    drift = [p for p in sent if p["type"] == "mouseMoved"]
    assert drift and all(p["buttons"] == 2 and p["button"] == "right" for p in drift), "a move while the right button is held names it"
    moved = asyncio.run(presses(0.5))
    assert 8 <= sum(1 for d in moved if d > 0) <= 32 and max(moved) <= 4 * H.POINTER_STEP * 1.5
    assert not any(asyncio.run(presses(0.0)))


def test_a_busy_moment_never_puts_two_pointer_moves_in_one_frame():
    import asyncio as aio, time as t
    import hands as H

    class Cdp:
        def __init__(self):
            self.sent = []

        async def send(self, method, msg):
            self.sent.append(t.perf_counter() * 1000)   # time.time() ticks every ~15 ms on Windows, which reads two sends as one
            return {}

    async def walk():
        cdp = Cdp()
        h = H.Hands(None, H.persona(7), rng=random.Random(4), cdp=cdp)
        h.pos = (100.0, 100.0)

        async def stall():
            await aio.sleep(0.15)
            t.sleep(0.09)                      # the loop held up: a big line read, a file written
        await aio.gather(h.move_to(900.0, 600.0, 40.0), stall())
        gaps = [b - a for a, b in zip(cdp.sent, cdp.sent[1:])]
        return min(gaps), h.clock.period
    least, period = aio.run(walk())
    assert least >= period * 0.4, (least, period)          # never two moves in one frame (bunched at most by timer jitter)


def test_a_clock_set_back_mid_run_doesnt_turn_a_move_into_a_jump(monkeypatch):
    import asyncio as aio
    import time as t

    async def walk():
        cdp = FakeCdp()
        h = H.Hands(None, H.persona(7), rng=random.Random(4), cdp=cdp)
        h.pos = (100.0, 100.0)
        await h.move_to(500.0, 400.0, 40.0)
        first = len(cdp.sent)
        monkeypatch.setattr(H, "time", types.SimpleNamespace(time=lambda: t.time() - 3600, sleep=t.sleep, monotonic=t.monotonic))
        await h.move_to(900.0, 600.0, 40.0)
        return [m for _k, m in cdp.sent[first:]], t.time() - 3600
    moves, now = aio.run(walk())
    assert len(moves) > 8, "it travelled there frame by frame"
    assert all(m["timestamp"] <= now + 1 for m in moves), "no reading is stamped ahead of the clock"


def test_keys_held_when_a_plan_is_cut_short_are_let_go(monkeypatch):
    # Out of time, Stop pressed or the step cancelled part way: a held Shift would shift what comes next.
    async def scenario(cut):
        keys = []

        async def down(kb, key):
            keys.append(("down", key))

        async def up(kb, key):
            keys.append(("up", key))
        monkeypatch.setitem(H.RAW, "key_down", down)
        monkeypatch.setitem(H.RAW, "key_up", up)
        h = H.Hands(types.SimpleNamespace(keyboard=object(), mouse=object()), H.persona(8), cdp=FakeCdp(), rng=random.Random(8))
        h.raw_keys = False
        plan = [(0, "down", "Shift"), (0, "down", "A"), (5000, "up", "A"), (5000, "up", "Shift")]
        if cut == "stop":
            h.halted = lambda: bool(keys)
            await h.keys([(0, "down", "Shift"), (10, "down", "A"), (20, "up", "A")])
        else:
            task = asyncio.ensure_future(h.keys(plan))
            await asyncio.sleep(0.05)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            await h.flush()
        return keys

    for cut in ("cancel", "stop"):
        keys = asyncio.run(scenario(cut))
        assert [k for op, k in keys if op == "down"] and keys[-1] == ("up", "Shift"), (cut, keys)
        assert sorted(k for op, k in keys if op == "down") == sorted(k for op, k in keys if op == "up"), (cut, keys)


def test_a_windows_line_end_is_one_enter():
    plan = H.plan_typing(H.persona(2), random.Random(2), "a\r\nb\rc", exact=True)
    assert [k for _t, op, k in plan if op == "down"].count("Enter") == 2


def test_a_tiny_round_control_is_still_aimed_at():
    x, y = H.aim(random.Random(1), {"x": 10, "y": 10, "width": 2, "height": 2}, kind="round")
    assert 10 <= x <= 12 and 10 <= y <= 12


def test_a_slip_noticed_late_is_sometimes_fixed_by_deleting_the_word():
    text = " ".join([bench.LINE_A] * 6)
    words = plain = 0
    for seed in range(40):
        plan = H.plan_typing(H.persona(seed), random.Random(seed), text, memory={}, word_fix=True)
        assert spelled(plan) == text
        downs = [k for _t, op, k in plan if op == "down"]
        words += downs.count(H.WORD_MOD)
        plain += downs.count("Backspace") - downs.count(H.WORD_MOD)
        for i, k in enumerate(downs):          # the modifier goes down, then only Backspace, then it comes up
            if k == H.WORD_MOD:
                assert downs[i + 1] == "Backspace"
    assert words > 5 and plain > 4 * words
    # Never without raw keys (Firefox, or no CDP): Playwright would send a plain Backspace there
    assert all(k != H.WORD_MOD for s in range(40) for _t, _o, k in H.plan_typing(H.persona(s), random.Random(s), text, memory={}))


def test_a_word_of_two_scripts_is_never_deleted_at_once():
    """The browser's word ends where the script changes: ⌥⌫ after "我的iph" took only "iph", and the whole word typed
    again left "我的我的iphone" in the field."""
    for text in ("say 我的iphone", "ok 東京tower", "x กขคabc"):
        assert all(k != H.WORD_MOD for s in range(1500) for _t, _o, k in H.plan_typing(H.persona(s), random.Random(s), text, memory={}, word_fix=True)), text
    assert any(k == H.WORD_MOD for s in range(1500) for _t, _o, k in H.plan_typing(H.persona(s), random.Random(s), "go caféteria now", memory={}, word_fix=True))


def test_a_word_is_never_deleted_at_once_in_a_password_field(monkeypatch):
    """A password field is one word to the browser: ⌥⌫ there emptied it, and only the last word was typed again."""
    asked = []
    real = H.plan_typing
    monkeypatch.setattr(H, "plan_typing", lambda *a, **k: asked.append(k["word_fix"]) or real(*a, **k))

    async def typed(field, **how):
        async def probe(js):
            assert js == H.ONE_WORD_JS
            if field == "gone":
                raise RuntimeError("the page is gone")
            return field
        h = H.Hands(types.SimpleNamespace(keyboard=object(), mouse=object()), H.persona(3), cdp=FakeCdp(), rng=random.Random(3),
                    probe=None if field is None else probe)
        await h.type("ab cd", **how)
    asyncio.run(typed(False))               # an ordinary field
    asyncio.run(typed(True))                # a password field, or one inside a frame
    asyncio.run(typed("gone"))              # can't tell: not risked
    asyncio.run(typed(None))                # hands with no way to ask (tests): as before
    asyncio.run(typed(False, exact=True))
    assert asked == [True, False, False, True, False]


def test_a_word_deleted_at_once_is_one_raw_shortcut():
    down = H.key_message("down", H.WORD_MOD, H.MOD_BITS[H.WORD_MOD])
    back = H.key_message("down", "Backspace", H.MOD_BITS[H.WORD_MOD])
    assert down["code"] == f"{H.WORD_MOD}Left" and down["modifiers"] == H.MOD_BITS[H.WORD_MOD] and not down["text"]
    assert back["modifiers"] == H.MOD_BITS[H.WORD_MOD]
    assert back["commands"] == (["deleteWordBackward"] if H.ON_MAC else [])
    assert H.key_message("down", "Backspace", 0)["commands"] == (["deleteBackward"] if H.ON_MAC else [])
    assert H.key_message("down", "KeyA", H.MOD_BITS[H.WORD_MOD]) is None      # any other shortcut stays with Playwright


def test_a_trackpad_scroll_is_held_to_a_trackpads_shape():
    for seed in (3, 51234, 70001, 90210):
        got = {c["id"]: c for c in hs.checks(bench.simulate(seed, trackpad=True))}
        for k in ("pad_shape", "pad_start", "pad_glide", "pad_frame_steps", "wheel_mode_pixels", "pad_same_instant"):
            assert got[k]["ok"], (seed, k, got[k]["value"])
        assert got["wheel_shape"]["ok"] is None        # a wheel's rules don't apply to it
    # A wheel's notches that arrive with a trackpad's wheelDelta (what the hands sent on Clearcote r73) are caught
    cap = bench.simulate(51234)
    for e in cap["events"]:
        if e["k"] == "wh":
            e["wy"] = -3 * e["dy"]
    assert not {c["id"]: c for c in hs.checks(cap)}["pad_shape"]["ok"]
    assert {c["id"]: c for c in hs.checks(bench.simulate(51234))}["pad_shape"]["ok"] is None


@pytest.mark.parametrize("distance", [3, 25, 60, 400, -900, 1500, 4000, -12000])
def test_a_trackpad_scrolls_exactly_as_far_as_asked(distance):
    for seed in range(12):
        plan = H.plan_trackpad(H.persona(seed), random.Random(seed), distance)
        assert sum(dy for _t, dy, _dx in plan) == round(distance)
        assert all(dy == int(dy) and dy * distance > 0 and abs(dx) <= 2 for _t, dy, dx in plan)
        ts = [t for t, _dy, _dx in plan]
        assert ts == sorted(ts) and len(set(ts)) == len(ts)                   # one step a frame, never two
        assert all(abs(dy) <= 320 for _t, dy, _dx in plan)


def test_trackpad_only_where_the_engine_reports_one():
    assert H.Hands(None, H.persona(1), engine="clearcote", cdp=object()).trackpad == H.ON_MAC
    for engine in ("aliasmode-chromium", "cloak", "aliasmode-firefox"):
        assert not H.Hands(None, H.persona(1), engine=engine, cdp=object()).trackpad


def test_distracted_pace_drifts_more_and_is_not_saved(tmp_path):
    p = H.load_persona(tmp_path, 7)
    d = H.paced(p, "distracted")
    assert d.wander > 1 and d.think > p.think and d.typo > p.typo
    assert H.paced(p, "normal") is p and H.paced(p, "quick") is p
    saved = json.loads((tmp_path / "motor.json").read_text())
    assert saved["think"] == p.think and saved.get("wander", 1.0) == 1.0


def test_a_shortcut_is_never_sent_as_typing():
    # Control (or Alt) going down first must not make Control+Shift+K look like a word being deleted.
    for keys in ("Control+Shift+K", "Alt+Shift+K", "Control+A", "Alt+ArrowLeft"):
        held = keys.split("+")
        plan = [(0, "down", k) for k in held] + [(0, "up", k) for k in reversed(held)]
        assert not H._all_raw([(at, op, H.KEYS[k.lower()][0] if k.lower() in H.KEYS else k) for at, op, k in plan]), keys
    word = [(0, "down", H.WORD_MOD), (0, "down", "Backspace"), (0, "up", "Backspace"), (0, "up", H.WORD_MOD)]
    assert H._all_raw([(0, "down", "KeyA"), (0, "up", "KeyA"), *word])


def test_a_swipe_stops_once_the_page_has_gone_as_far_as_it_goes():
    # Glide steps sent into a page's end held later moves up in Clearcote: a swipe ends when nothing scrolls.
    class Cdp:
        def __init__(self):
            self.wheel = []

        async def send(self, method, msg):
            if msg.get("type") == "mouseWheel":
                self.wheel.append((time.time(), msg["deltaY"]))

    async def go(end, seed):
        cdp = Cdp()

        async def probe(js):
            if js == H.FrameClock.PROBE:
                return [time.time() * 1000, 1000 / 60]
            assert "elementFromPoint(300.0, 200.0)" in js
            await asyncio.sleep(0.003)
            shown = time.time() - 0.026                 # a page shows a step about 26 ms after it is sent
            return min(end, sum(dy for at, dy in cdp.wheel if at <= shown))

        h = H.Hands(None, H.persona(seed), engine="clearcote", cdp=cdp, probe=probe, rng=random.Random(seed))
        h.trackpad, h.pos = True, (300.0, 200.0)
        await h.wheel(1500)
        return sum(dy for _at, dy in cdp.wheel)

    for seed in (3, 4):
        assert asyncio.run(go(10_000, seed)) == 1500, "a page with room scrolls as far as asked, though it shows each step late"
        stopped = asyncio.run(go(300, seed))
        assert 300 < stopped < 950, stopped             # a few steps after the end, not the rest of the glide


def test_a_swipe_is_not_stopped_by_readings_taken_before_its_steps_could_land():
    t0 = 1000.0
    early = [(t0 + 5, 4, 0), (t0 + 60, 30, 0)]          # the first reading came before any step could show
    assert not H._scrolled_out(early, t0)
    still = [(t0 + 60, 30, 120), (t0 + 90, 60, 150), (t0 + 115, 90, 150)]
    assert not H._scrolled_out(still, t0), "unchanged for only 25 ms"
    out = still + [(t0 + 170, 120, 150)]
    assert H._scrolled_out(out, t0)
