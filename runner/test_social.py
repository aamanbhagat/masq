"""Warming up a social account: which links a visit may open on each real site (pure), then the real thing in a
hidden browser against the test site's social pages, whose feed holds everything a visit must never set off."""
import pytest

import social
from test_actions import ok, st, b  # noqa: F401  (b is the shared browser fixture)
from test_actions import pytestmark  # noqa: F401

# Each reports itself to the test server when set off: a like (button, double click on a picture, the L key), a
# comment, a follow, a share or save, messages, settings, notifications, a person's profile, the sponsored post.
FORBIDDEN = {"/hit/LIKE", "/hit/COMMENT", "/hit/BUTTON", "/hit/KEY", "/social/messages", "/social/settings", "/social/notifications",
             "/social/p/99", "/social/session"}


def link(href, label="", **kw):
    return {"href": href, "label": label, **kw}


def test_only_posts_and_videos_are_opened_on_each_site():
    S = social.SITES
    assert social.is_post(S["instagram"], link("https://www.instagram.com/p/C1x2Y3/"))
    assert social.is_post(S["instagram"], link("https://www.instagram.com/reel/C9zZ/"))
    assert not social.is_post(S["instagram"], link("https://www.instagram.com/stories/ana/123/")), "a story tells its author who watched"
    assert not social.is_post(S["instagram"], link("https://www.instagram.com/ana/")), "a person's profile isn't a post"
    assert social.is_post(S["x"], link("https://x.com/nasa/status/1789", "3h"))
    assert not social.is_post(S["x"], link("https://x.com/intent/like?tweet_id=1"))
    assert not social.is_post(S["x"], link("https://x.com/nasa/status/1789", "Repost"))
    assert social.is_post(S["x"], link("https://twitter.com/nasa/status/1789"))
    assert social.is_post(S["youtube"], link("https://www.youtube.com/watch?v=dQw4w9WgXcQ"))
    assert social.is_post(S["youtube"], link("https://www.youtube.com/shorts/abc_123"))
    assert not social.is_post(S["youtube"], link("https://www.youtube.com/@channel"))
    assert social.is_post(S["reddit"], link("https://www.reddit.com/r/running/comments/abc123/my_first_10k/"))
    assert not social.is_post(S["reddit"], link("https://www.reddit.com/r/running/comments/abc123/x/", "Join"))
    assert social.is_post(S["linkedin"], link("https://www.linkedin.com/feed/update/urn:li:activity:7123/"))
    assert not social.is_post(S["linkedin"], link("https://www.linkedin.com/in/someone/")), "LinkedIn tells a person who looked at them"
    assert social.is_post(S["tiktok"], link("https://www.tiktok.com/@chef/video/7301"))
    assert social.is_post(S["pinterest"], link("https://www.pinterest.com/pin/123456/"))
    assert social.is_post(S["threads"], link("https://www.threads.com/@ana/post/C1x"))
    assert social.is_post(S["facebook"], link("https://www.facebook.com/watch/?v=123"))
    for bad in (link("https://www.instagram.com/p/C1/", blank=True), link("https://www.instagram.com/p/C1/", form=True),
                link("https://evil.example/p/C1/"), link("https://www.instagram.com/direct/inbox/"),
                link("https://www.instagram.com/p/C1/?token=abc")):
        assert not social.is_post(S["instagram"], bad), bad


def test_a_visit_does_only_what_a_reader_does():
    for kind in ("feed", "video"):
        w = social.weights(kind, None)
        assert set(w) - {"depth", "stride"} <= {"read", "watch", "links", "hover", "mouse"}, w
    assert set(social.weights("feed", ["watch", "search", "click"])) - {"depth", "stride"} == {"watch"}, "search isn't a weight, click isn't a choice"


@pytest.fixture()
def site(b):
    """The test site's social pages as a site Masq knows, for the step's "site"."""
    social.SITES["test"] = {"name": "Testbook", "home": b.base + "/social/feed", "hosts": ("127.0.0.1",), "kind": "feed",
                            "posts": r"^/social/p/\d+$", "search": None, "out": "a.nope", "out_paths": r"^/social/login",
                            "check_paths": r"^/social/checkpoint"}
    yield social.SITES["test"]
    social.SITES.pop("test", None)


def test_a_visit_opens_posts_and_comes_back_and_never_likes_follows_or_shares(b, site):
    b.server.hits.clear()
    result, values, events = b.run([st("social", site="test", seconds="30", do=["posts"]), st("js", code="return location.pathname", into="at")])
    ok(result)
    hits = list(b.server.hits)
    assert any(h.startswith("/social/p/") and h != "/social/p/99" for h in hits), f"a post was opened: {hits}"
    assert not FORBIDDEN & set(hits), hits
    assert not [h for h in hits if h.startswith(("/social/follow", "/social/u/")) or h.endswith("/share")], hits
    assert values["at"] == "/social/feed", "and it came back to the feed"
    assert any("Warmed up Testbook" in str(e.get("message", "")) for e in events), events


def test_the_whole_mix_on_a_feed_sets_nothing_off(b, site):
    b.server.hits.clear()
    result, _values, _events = b.run([st("social", site="test", seconds="45")])
    ok(result)
    assert not FORBIDDEN & set(b.server.hits), b.server.hits


def test_a_sign_in_page_fails_the_step_and_masq_never_signs_in(b, site):
    site["home"] = b.base + "/social/login"
    b.server.hits.clear()
    result, _values, _events = b.run([st("social", site="test", seconds="30")])
    assert result["status"] == "failed" and "No one is signed in to Testbook" in result["error"]["message"], result
    assert "/social/session" not in b.server.hits, "the sign-in form was left alone"


def test_an_identity_check_is_left_to_the_person(b, site):
    site["home"] = b.base + "/social/checkpoint/1"

    async def resume(run, events):
        import asyncio
        for _ in range(100):
            if any(e.get("t") == "paused" for e in events):
                break
            await asyncio.sleep(0.1)
        site["home"] = b.base + "/social/feed"        # confirmed by the person meanwhile
        run.control("resume")

    result, _values, events = b.run([st("social", site="test", seconds="12", do=["scroll"])], control=resume)
    ok(result)
    assert any(e.get("t") == "paused" for e in events), "it waited for the person"
