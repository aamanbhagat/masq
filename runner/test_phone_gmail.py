"""Gmail warm-up on a phone against a fake Mobilerun whose screen is a fake Gmail app: what a session taps (mails
only, on their subject), that it scrolls straight, reads unread mail first, skips ads, and which screens end it."""
import asyncio
import json
import random

import httpx

import phone_gmail
from phone_gmail import APP

KEY = "dr_sk_test"
W, H = 1080, 2400


def node(text="", desc="", rid="", box=(50, 100, 1000, 200), kids=(), visible=True):
    left, top, right, bottom = box
    return {"text": text, "contentDescription": desc, "hint": "", "resourceId": f"{APP}:id/{rid}" if rid else "",
            "boundsInScreen": {"left": left, "top": top, "right": right, "bottom": bottom}, "children": list(kids),
            "isVisibleToUser": visible}


def screen(*kids, app=APP):
    return {"a11y_tree": node(box=(0, 0, W, H), kids=kids), "device_context": {"screen_bounds": {"width": W, "height": H}},
            "phone_state": {"packageName": app}}


def row(i, sender, subject, unread=False, ad=False):
    top = 300 + i * 220
    kids = [node(rid="contact_image", box=(30, top + 20, 150, top + 140)),
            node(text=sender, rid="senders", box=(180, top + 20, 800, top + 80)),
            node(text=subject, rid="subject", box=(180, top + 90, 900, top + 150)),
            node(desc="Not starred", rid="star", box=(960, top + 20, 1050, top + 100))]
    if ad:
        kids.append(node(text="Ad", box=(180, top + 160, 230, top + 200)))
    desc = f"{'Unread, ' if unread else ''}{sender}, {subject}"
    return node(desc=desc, rid="viewified_conversation_item_view", box=(0, top, W, top + 210), kids=kids)


INBOX = [row(0, "Promo", "Big sale", ad=True), row(1, "Google", "Verify it's you: security alert"),
         row(2, "Ana", "Lunch?", unread=True), row(3, "Bank", "Statement"), row(4, "Shop", "Order shipped", unread=True)]
MAIL = screen(node(rid="conversation_pager", box=(0, 0, W, H)), node(desc="Reply", box=(100, 2200, 300, 2300)))


class Fake:
    """Mobilerun with a Gmail app on the phone. Taps on a row open its mail; Back returns to the inbox."""

    def __init__(self, first=None, inbox=INBOX, app_status=204, tz="Asia/Kolkata"):
        self.asked, self.where, self.first, self.inbox, self.app_status, self.tz = [], "home", list(first or []), inbox, app_status, tz
        self.opened = []

    def screen(self):
        if self.first:
            return self.first.pop(0)
        if self.where == "inbox":
            return screen(*self.inbox)
        if self.where == "mail":
            return MAIL
        return screen(app="com.google.android.apps.nexuslauncher")

    def __call__(self, req: httpx.Request) -> httpx.Response:
        assert req.headers["authorization"] == f"Bearer {KEY}"
        body = json.loads(req.content) if req.content else None
        path = req.url.path.removeprefix("/v1/devices/d1")
        self.asked.append((req.method, path, body))
        if path == "/fingerprint":
            return httpx.Response(200, json={"carrier": {"PersistSysTimezone": self.tz}})
        if path == f"/apps/{APP}" and req.method == "PUT":
            if self.app_status != 204:
                return httpx.Response(self.app_status, json={"detail": "package not installed"})
            self.where = "inbox"
            return httpx.Response(204)
        if path == "/ui-state":
            return httpx.Response(200, json=self.screen())
        if path == "/tap":
            hit = next((r for r in self.inbox if r["boundsInScreen"]["top"] <= body["y"] <= r["boundsInScreen"]["bottom"]), None)
            if self.where == "inbox" and hit is not None:
                self.opened.append(hit["contentDescription"])
                self.where = "mail"
            return httpx.Response(204)
        if path == "/global":
            self.where = {1: "inbox" if self.where == "mail" else self.where, 2: "home"}.get(body["action"], self.where)
            return httpx.Response(204)
        return httpx.Response(204)


def go(fake, day=8, upkeep=False, seed=3):
    t = [0.0]

    async def sleep(s):
        t[0] += s

    cfg = {"phone": {"id": "d1", "name": "Shop phone", "platform": "android"}, "key": KEY, "base": "https://api.mobilerun.ai/v1",
           "day": day, "upkeep": upkeep}
    return asyncio.run(phone_gmail.session(cfg, transport=httpx.MockTransport(fake), rnd=random.Random(seed), clock=lambda: t[0], sleep=sleep))


def test_reads_unread_mail_first_taps_only_mails_on_their_subject_and_scrolls_straight():
    fake = Fake()
    got = go(fake, day=8)
    assert got["state"] == "ok" and 2 <= got["mails"] <= 4, got
    assert got["timezone"] == "Asia/Kolkata" and got["offset"] == 330
    assert fake.opened[:2] == ["Unread, Ana, Lunch?", "Unread, Shop, Order shipped"], fake.opened
    assert not any("Promo" in o for o in fake.opened), "an ad is never opened"
    for method, path, body in fake.asked:
        if path == "/tap":
            r = next(r for r in INBOX if r["boundsInScreen"]["top"] <= body["y"] <= r["boundsInScreen"]["bottom"])
            subject = r["children"][2]["boundsInScreen"]
            assert subject["left"] <= body["x"] <= subject["right"] and subject["top"] <= body["y"] <= subject["bottom"], body
        if path == "/swipe":
            assert body["startX"] == body["endX"] and body["endY"] < body["startY"], "straight up, never sideways"
        assert path not in ("/keyboard",), "it never types"
    assert fake.asked[-1] == ("POST", "/global", {"action": 2}), "it ends on the home screen"
    assert got["seconds"] >= 180, "day 8 visits last 3 minutes or more"


def test_the_first_days_are_short():
    got = go(Fake(), day=1)
    assert got["state"] == "ok" and 1 <= got["mails"] <= 2 and got["seconds"] <= 3 * 60 + 60, got


def test_a_first_run_screen_is_passed_with_its_own_button():
    welcome = screen(node(text="Welcome to Gmail"), node(text="Got it", box=(400, 2000, 700, 2100)))
    fake = Fake(first=[welcome])
    got = go(fake)
    assert got["state"] == "ok"
    assert ("POST", "/tap", {"x": 550, "y": 2050, "humanize": True}) in fake.asked


def test_screens_that_want_the_person_end_it_and_say_what_to_do():
    verify = screen(node(text="Verify it's you"), node(text="Next", box=(700, 2000, 1000, 2100)), app="com.google.android.gms")
    got = go(Fake(first=[verify]))
    assert got["state"] == "check" and "Try Again" in got["detail"]
    disabled = screen(node(text="Your account has been disabled"))
    assert go(Fake(first=[disabled]))["state"] == "disabled"
    signed_out = screen(node(text="Add your email address"), node(text="Google", box=(100, 600, 900, 700)))
    assert go(Fake(first=[signed_out]))["state"] == "out"
    assert go(Fake(app_status=404))["state"] == "no_app"


def test_a_mail_that_says_verify_is_not_a_check():
    # Its subject is in the inbox: only a screen without the inbox is read for those words.
    got = go(Fake(inbox=[row(0, "Google", "Verify it's you: security alert", unread=True)]))
    assert got["state"] == "ok" and got["mails"] >= 1


def test_an_inbox_that_never_shows_is_an_error_not_a_hold():
    loading = screen(node(text="Loading…"))
    fake = Fake(first=[loading] * 200)
    got = go(fake)
    assert got["state"] == "error" and "inbox" in got["detail"], got


def test_a_mail_that_back_never_leaves_ends_the_wait_for_the_inbox():
    """The time the inbox gets was looked at only on a screen it knew nothing of: on a mail that stayed (a phone that
    took no input) Back was pressed every two seconds for as long as the session was left alone."""
    fake = Fake(first=[MAIL] * 400)
    got = go(fake)
    assert got["state"] == "error" and "inbox" in got["detail"], got
    assert len(fake.first) > 300, "it gave up after its 45 seconds, not when the mails ran out"


def test_a_tap_that_selects_a_mail_is_let_go_with_back_not_followed_by_more_taps():
    class Selecting(Fake):
        """The first tap on a mail selects it (the selection bar comes up) instead of opening it."""

        def __init__(self):
            super().__init__()
            self.selected = False
            self.taps = 0

        def screen(self):
            if self.where == "inbox" and self.selected:
                return screen(*self.inbox, node(desc="Archive", rid="archive", box=(700, 80, 800, 180)))
            return super().screen()

        def __call__(self, req):
            path = req.url.path.removeprefix("/v1/devices/d1")
            body = json.loads(req.content) if req.content else None
            if path == "/tap" and self.where == "inbox":
                self.taps += 1
                if self.taps == 1:
                    self.asked.append((req.method, path, body))
                    self.selected = True
                    return httpx.Response(204)
                assert not self.selected, "a tap while a mail is selected would select more"
            if path == "/global" and body["action"] == 1 and self.selected:
                self.asked.append((req.method, path, body))
                self.selected = False
                return httpx.Response(204)
            return super().__call__(req)

    fake = Selecting()
    got = go(fake)
    assert got["state"] == "ok" and got["mails"] >= 1, got
    assert not fake.selected
    assert phone_gmail.selecting(screen(*INBOX, node(desc="Archive", box=(700, 80, 800, 180))))
    assert not phone_gmail.selecting(screen(*INBOX)), "the plain list"
    assert not phone_gmail.selecting(screen(row(0, "Ana", "Delete"))), "a mail's own words aren't the bar"
