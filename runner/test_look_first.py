"""A flow's look at a page that has just loaded, before its first pointer action (actions.World.look)."""
import asyncio
import random
import time

import actions
import hands


def test_a_look_is_longer_on_a_page_with_more_text():
    rng = random.Random(3)
    short = sorted(actions.look_pause(80, 1.0, rng) for _ in range(400))
    long = sorted(actions.look_pause(3000, 1.0, rng) for _ in range(400))
    assert 0.6 <= short[0] and long[-1] <= 4.5
    assert 0.7 < short[200] < 1.3 and 3.0 < long[200] < 4.3


def test_a_slow_thinker_looks_longer():
    a = [actions.look_pause(1500, 0.8, random.Random(s)) for s in range(200)]
    b = [actions.look_pause(1500, 1.3, random.Random(s)) for s in range(200)]
    assert sum(b) > sum(a) * 1.3


class _Dom:
    def __init__(self, chars):
        self.chars, self.calls = chars, 0

    async def call(self, fn, arg=None, *, timeout=10.0, again=True):
        self.calls += 1
        if isinstance(self.chars, Exception):
            raise self.chars
        return self.chars


def _world(pace="normal"):
    w = actions.World.__new__(actions.World)
    w.ctx, w.page, w.loaded, w.look_first = object(), object(), {}, True
    w.persona, w.rng, w.pace = hands.persona(5), random.Random(1), actions.PACE[pace]
    w.run_stopping = lambda: False
    return w


def _look(w, d):
    t = time.monotonic()
    asyncio.run(w.look(d))
    return time.monotonic() - t


def test_only_a_page_that_has_just_loaded_is_looked_at_and_only_once():
    w, d = _world("quick"), _Dom(0)
    assert _look(w, d) < 0.05 and d.calls == 0           # nothing has loaded
    w.loaded[w.page] = time.monotonic()
    assert 0.25 < _look(w, d) < 3.0 and d.calls == 1
    assert _look(w, d) < 0.05 and d.calls == 1           # the next action on the same page goes straight on


def test_the_time_since_the_load_counts_as_looking():
    w, d = _world(), _Dom(3000)
    w.loaded[w.page] = time.monotonic() - 30.0           # the flow waited 30 s for the element
    assert _look(w, d) < 0.05


def test_switched_off_or_stopped_there_is_no_look():
    w, d = _world(), _Dom(3000)
    w.look_first = False
    w.loaded[w.page] = time.monotonic()
    assert _look(w, d) < 0.05
    w = _world()
    w.loaded[w.page] = time.monotonic()
    w.run_stopping = lambda: True
    assert _look(w, d) < 0.05


def test_a_page_that_cant_be_read_still_gets_a_short_look():
    w, d = _world("quick"), _Dom(RuntimeError("gone"))
    w.loaded[w.page] = time.monotonic()
    assert 0.2 < _look(w, d) < 3.0


def test_distracted_is_a_pace_of_its_own():
    assert actions.PACE["distracted"] > actions.PACE["normal"]
    p = hands.persona(5)
    assert hands.paced(p, "distracted").wander > 1 and hands.paced(p, "normal") is p
