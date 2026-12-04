"""Finding an element by its picture: the picture is looked for on a screenshot of the window.

A picture, as steps keep it: {"png": base64 PNG, "scale": device pixels per CSS pixel it was taken at, "w", "h": its
size in CSS pixels, "point": [fx, fy] where to press as fractions of the picture (absent: anywhere near the middle),
"nth": which match to use when several look alike (from 1, in reading order), "match": close | normal | loose}.

Matching is normalized cross-correlation over the three colour channels, computed with FFTs, in CSS pixels: the
screenshot is shrunk by the window's pixel ratio and the picture by its own, so a picture taken on a Retina screen
matches on a plain one. Taking the screenshot is the browser's own capture (CDP), which the page can't see.
"""
from __future__ import annotations

import base64
import hashlib
import io
import math
from dataclasses import dataclass
from typing import Any

import numpy as np
from PIL import Image

# How alike the picture and a place on the page must be (1 = identical pixels).
THRESHOLDS = {"close": 0.95, "normal": 0.86, "loose": 0.72}
MAX_SIDE = 800          # CSS pixels: a bigger picture is a section of the page, not an element
MAX_MATCHES = 40
MIN_STD = 2.0           # grey levels: flatter than this is one plain colour, which could be anywhere

_templates: dict[str, np.ndarray] = {}


@dataclass
class Hit:
    """Where a picture was found: its box in CSS pixels of the window, and which of how many matches it is."""
    box: dict
    matches: int
    n: int
    spec: dict


def _rgb(img: Image.Image) -> np.ndarray:
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        back = Image.new("RGBA", img.size, (255, 255, 255, 255))
        img = Image.alpha_composite(back, img)
    return np.asarray(img.convert("RGB"), dtype=np.float64)


def _resized(img: Image.Image, w: int, h: int) -> Image.Image:
    if img.size == (w, h):
        return img
    return img.resize((max(1, w), max(1, h)), Image.BOX if w <= img.size[0] else Image.LANCZOS)


def threshold(spec: dict) -> float:
    return THRESHOLDS.get(str(spec.get("match") or "normal"), THRESHOLDS["normal"])


def template(spec: Any) -> np.ndarray:
    """The picture as an RGB array in CSS pixels. Raises ValueError with a sentence for the person."""
    if not isinstance(spec, dict) or not spec.get("png"):
        raise ValueError("This step has no picture yet.")
    scale = float(spec.get("scale") or 1.0)
    key = hashlib.sha1(f"{scale}:{spec['png']}".encode()).hexdigest()
    if key in _templates:
        return _templates[key]
    try:
        img = Image.open(io.BytesIO(base64.b64decode(spec["png"])))
        img.load()
    except Exception:
        raise ValueError("The step's picture can't be read. Take or choose it again.")
    w, h = round(img.size[0] / scale), round(img.size[1] / scale)
    if w < 4 or h < 4:
        raise ValueError("The picture is too small to look for (under 4 pixels).")
    if max(w, h) > MAX_SIDE:
        raise ValueError(f"The picture is {w} × {h} pixels; use one at most {MAX_SIDE} pixels on each side (just the element).")
    arr = _rgb(_resized(img, w, h))
    if float(arr.std(axis=(0, 1)).max()) < MIN_STD:
        raise ValueError("The picture is one plain colour, which could be anywhere on the page. Use a picture with some detail in it.")
    if len(_templates) > 64:
        _templates.clear()
    _templates[key] = arr
    return arr


def screen(data: bytes, view_w: float, view_h: float) -> np.ndarray:
    """A screenshot as an RGB array in the window's CSS pixels."""
    img = Image.open(io.BytesIO(data))
    img.load()
    return _rgb(_resized(img, round(view_w), round(view_h)))


def _fast(n: int) -> int:
    """The smallest size of the form 2^a 3^b 5^c at least n (FFTs of these sizes are quick)."""
    best = 1 << max(0, (n - 1).bit_length())
    p5 = 1
    while p5 < best:
        p35 = p5
        while p35 < best:
            m = p35
            while m < n:
                m *= 2
            best = min(best, m)
            p35 *= 3
        p5 *= 5
    return best


def _window_sums(a: np.ndarray, h: int, w: int) -> np.ndarray:
    s = np.zeros((a.shape[0] + 1, a.shape[1] + 1))
    s[1:, 1:] = a.cumsum(0).cumsum(1)
    return s[h:, w:] - s[:-h, w:] - s[h:, :-w] + s[:-h, :-w]


def scores(img: np.ndarray, tpl: np.ndarray) -> np.ndarray:
    """How alike the picture is to every place it fits on the screen, -1 to 1; [y, x] is the top-left corner."""
    H, W = img.shape[:2]
    h, w = tpl.shape[:2]
    if h > H or w > W:
        return np.zeros((0, 0))
    shape = (_fast(H), _fast(W))
    n = h * w
    tz = tpl - tpl.mean(axis=(0, 1))
    num = np.zeros((H - h + 1, W - w + 1))
    var = np.zeros_like(num)
    for c in range(3):
        i = img[:, :, c]
        f = np.fft.rfft2(i, s=shape) * np.fft.rfft2(tz[::-1, ::-1, c], s=shape)
        num += np.fft.irfft2(f, s=shape)[h - 1:H, w - 1:W]
        s1 = _window_sums(i, h, w)
        var += _window_sums(i * i, h, w) - s1 * s1 / n
    den = np.sqrt(np.maximum(var, 0.0)) * float(np.sqrt((tz * tz).sum()))
    flat = var < n * 3 * MIN_STD * MIN_STD / 4          # a plain area can't be the picture, whatever rounding says
    out = np.where((den > 1e-9) & ~flat, num / np.where(den > 1e-9, den, 1.0), 0.0)
    return np.clip(out, -1.0, 1.0)


def find(img: np.ndarray, tpl: np.ndarray, at_least: float) -> list[dict]:
    """Every place the picture is, best first suppressed around, returned in reading order (rows top to bottom,
    left to right in a row). Boxes are in CSS pixels of the window."""
    s = scores(img, tpl)
    if not s.size:
        return []
    h, w = tpl.shape[:2]
    found = []
    work = s.copy()
    for _ in range(MAX_MATCHES):
        k = int(work.argmax())
        y, x = divmod(k, work.shape[1])
        best = float(work[y, x])
        if best < at_least:
            break
        found.append({"x": float(x), "y": float(y), "width": float(w), "height": float(h), "score": round(best, 3)})
        work[max(0, y - h // 2):y + h // 2 + 1, max(0, x - w // 2):x + w // 2 + 1] = -1.0
    found.sort(key=lambda b: b["y"])
    rows: list[list[dict]] = []
    for b in found:
        if rows and abs(b["y"] - rows[-1][0]["y"]) < h / 2:
            rows[-1].append(b)
        else:
            rows.append([b])
    return [b for row in rows for b in sorted(row, key=lambda b: b["x"])]


def look(data: bytes, view_w: float, view_h: float, spec: dict) -> list[dict]:
    """The picture's places on a screenshot. CPU work: callers run it off the event loop."""
    return find(screen(data, view_w, view_h), template(spec), threshold(spec))


def point(hit: Hit, rng: Any, came_from: tuple[float, float] | None, kind: str = "button") -> tuple[float, float]:
    """Where to press on a found picture: the point the step names (a pixel or so of a hand's spread), or a
    person's usual spot near the middle."""
    import hands as handslib

    b = hit.box
    at = hit.spec.get("point")
    if isinstance(at, list) and len(at) == 2:
        fx, fy = (min(1.0, max(0.0, float(v))) for v in at)
        jx, jy = (max(-2.0, min(2.0, rng.gauss(0.0, 0.8))) for _ in range(2))
        return (min(b["x"] + b["width"] - 0.5, max(b["x"] + 0.5, b["x"] + fx * b["width"] + jx)),
                min(b["y"] + b["height"] - 0.5, max(b["y"] + 0.5, b["y"] + fy * b["height"] + jy)))
    return handslib.aim(rng, b, came_from, kind)


async def capture(page: Any, cdp: Any = None, timeout: float = 10.0) -> bytes:
    """A PNG of what the window shows. With CDP it is the browser's own capture; otherwise Playwright's."""
    import asyncio

    if cdp is not None:
        got = await asyncio.wait_for(cdp.send("Page.captureScreenshot", {"format": "png"}), timeout)
        return base64.b64decode(got["data"])
    return await asyncio.wait_for(page.screenshot(), timeout)


def crop(data: bytes, view_w: float, box: dict) -> dict:
    """A picture of one element, cut from a screenshot of the window: a step's picture spec (no point, nth or match)."""
    img = Image.open(io.BytesIO(data))
    img.load()
    if view_w <= 0:
        raise ValueError("The window has no size (is it minimized?). Show it, then try again.")
    scale = img.size[0] / float(view_w)
    # Cut on whole CSS pixels, where a run's matching looks (screen() works in CSS pixels): a cut starting on an odd
    # device pixel, or at 125 % or 150 % scaling, would sit between them and score too low to be found.
    if abs(scale - round(scale)) > 1e-6:
        img = _resized(img, round(view_w), round(img.size[1] / scale))
        scale = 1.0
    scale = float(round(scale)) or 1.0
    s = int(scale)
    x0, y0 = max(0, math.floor(box["x"])) * s, max(0, math.floor(box["y"])) * s
    x1, y1 = min(img.size[0], math.ceil(box["x"] + box["width"]) * s), min(img.size[1], math.ceil(box["y"] + box["height"]) * s)
    if x1 - x0 < 4 or y1 - y0 < 4:
        raise ValueError("That element isn't showing in the window, so there is nothing to take a picture of. Scroll it into view first.")
    w, h = round((x1 - x0) / scale), round((y1 - y0) / scale)
    if max(w, h) > MAX_SIDE:
        raise ValueError(f"That element is {w} × {h} pixels, too big for a picture (at most {MAX_SIDE}). Pick something smaller, such as the button itself.")
    out = io.BytesIO()
    img.crop((x0, y0, x1, y1)).save(out, "PNG", optimize=True)
    spec = {"png": base64.b64encode(out.getvalue()).decode(), "scale": round(scale, 4), "w": w, "h": h}
    template(spec)                         # refuses a plain colour now rather than at run time
    return spec


def preview(data: bytes, view_w: float, view_h: float, width: int = 900) -> str:
    """A small JPEG of the window for the editor to draw the matches on."""
    img = Image.open(io.BytesIO(data)).convert("RGB")
    if view_w <= 0 or view_h <= 0:                  # the window's size unknown: the picture's own
        view_w, view_h = img.size
    w = max(1, min(width, round(view_w)))
    img = img.resize((w, max(1, round(view_h * w / view_w))), Image.BOX)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=72)
    return base64.b64encode(out.getvalue()).decode()
