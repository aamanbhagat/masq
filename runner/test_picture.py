"""Finding a picture on a screenshot (pure: made-up images, no browser)."""
import base64
import io
import random
import time

import numpy as np
import pytest
from PIL import Image, ImageDraw

import picture


def png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def spec_of(img: Image.Image, scale: float = 1.0, **kw) -> dict:
    return {"png": base64.b64encode(png(img)).decode(), "scale": scale, "w": round(img.size[0] / scale), "h": round(img.size[1] / scale), **kw}


def button(label_colour=(40, 90, 220), size=(120, 40)) -> Image.Image:
    b = Image.new("RGB", size, label_colour)
    d = ImageDraw.Draw(b)
    d.rectangle((6, 6, size[0] - 7, size[1] - 7), outline=(255, 255, 255), width=2)
    d.text((18, 12), "Add to cart", fill=(255, 255, 255))
    return b


def page(places, size=(1280, 800), seed=3, scale=1) -> Image.Image:
    """A busy page (text-like noise on white) with the button pasted at `places` (CSS pixels)."""
    rng = random.Random(seed)
    img = Image.new("RGB", (size[0] * scale, size[1] * scale), (255, 255, 255))
    d = ImageDraw.Draw(img)
    for _ in range(900):
        x, y = rng.randrange(0, size[0] * scale), rng.randrange(0, size[1] * scale)
        d.text((x, y), rng.choice(["lorem", "ipsum", "dolor", "42", "Shop"]), fill=(rng.randrange(0, 120),) * 3)
    for x, y in places:
        b = button()
        img.paste(b.resize((b.size[0] * scale, b.size[1] * scale)) if scale != 1 else b, (x * scale, y * scale))
    return img


def test_finds_every_copy_in_reading_order():
    shot = page([(700, 500), (100, 120), (400, 118), (90, 500)])
    t0 = time.monotonic()
    hits = picture.look(png(shot), 1280, 800, spec_of(button()))
    took = time.monotonic() - t0
    assert [(round(h["x"]), round(h["y"])) for h in hits] == [(100, 120), (400, 118), (90, 500), (700, 500)]
    assert all(h["score"] > 0.97 for h in hits)
    assert took < 3.0, f"matching a 1280 x 800 window took {took:.2f} s"


def test_a_retina_screenshot_and_a_retina_picture_match_in_css_pixels():
    shot = page([(300, 260)], scale=2)
    b = button()
    retina = spec_of(b.resize((240, 80)), scale=2.0)
    hits = picture.look(png(shot), 1280, 800, retina)
    assert [(round(h["x"]), round(h["y"]), h["width"], h["height"]) for h in hits] == [(300, 260, 120.0, 40.0)]
    plain = picture.look(png(shot), 1280, 800, spec_of(b))   # a picture from a plain screen on a Retina window
    assert len(plain) == 1 and abs(plain[0]["x"] - 300) <= 1


def test_another_colour_is_not_the_same_button_and_the_match_setting_matters():
    shot = page([(300, 260)])
    green = spec_of(button((40, 170, 80)))
    assert picture.look(png(shot), 1280, 800, green) == []
    blurred = spec_of(button().resize((60, 20)).resize((120, 40)), match="close")
    assert picture.look(png(shot), 1280, 800, blurred) == []
    assert len(picture.look(png(shot), 1280, 800, {**blurred, "match": "loose"})) == 1


def test_plain_colour_huge_and_unreadable_pictures_are_refused_plainly():
    with pytest.raises(ValueError, match="one plain colour"):
        picture.template(spec_of(Image.new("RGB", (50, 20), (200, 30, 30))))
    with pytest.raises(ValueError, match="at most"):
        picture.template(spec_of(page([], size=(900, 300))))
    with pytest.raises(ValueError, match="can't be read"):
        picture.template({"png": base64.b64encode(b"not a png").decode(), "scale": 1})
    with pytest.raises(ValueError, match="no picture"):
        picture.template({})


def test_the_press_point_is_the_one_asked_for_or_near_the_middle():
    hit = picture.Hit({"x": 100.0, "y": 200.0, "width": 120.0, "height": 40.0}, 1, 1, {"point": [0.9, 0.25]})
    rng = random.Random(1)
    for _ in range(50):
        x, y = picture.point(hit, rng, (0, 0))
        assert abs(x - 208) <= 2 and abs(y - 210) <= 2
    hit.spec = {}
    xs, ys = zip(*(picture.point(hit, rng, (0, 0)) for _ in range(200)))
    assert 130 < np.mean(xs) < 190 and 205 < np.mean(ys) < 235 and min(xs) > 100 and max(xs) < 220


def test_cropping_an_element_from_a_retina_screenshot():
    shot = page([(300, 260)], scale=2)
    spec = picture.crop(png(shot), 1280, {"x": 300, "y": 260, "width": 120, "height": 40})
    assert (spec["w"], spec["h"], spec["scale"]) == (120, 40, 2.0)
    assert [(round(h["x"]), round(h["y"])) for h in picture.look(png(shot), 1280, 800, spec)] == [(300, 260)]
    with pytest.raises(ValueError, match="isn't showing"):
        picture.crop(png(shot), 1280, {"x": 1400, "y": 10, "width": 50, "height": 50})


def test_a_preview_of_a_window_of_unknown_size_uses_the_picture():
    import base64, io
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (40, 20), "white").save(buf, "PNG")
    out = Image.open(io.BytesIO(base64.b64decode(picture.preview(buf.getvalue(), 0, 0))))
    assert out.size == (40, 20)
