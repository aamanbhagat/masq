import sync


def test_same_page_ignores_each_browsers_own_query_parts_and_hash_but_not_path_site_or_search():
    assert sync.same_page("https://www.google.com/search?q=a&ei=1", "https://www.google.com/search?q=a&ei=2")
    assert not sync.same_page("https://www.google.com/search?q=cats", "https://www.google.com/search?q=dogs")
    assert not sync.same_page("https://www.youtube.com/watch?v=A", "https://www.youtube.com/watch?v=B")
    assert sync.same_page("https://a.com/p?page=2&sid=abc", "https://a.com/p?page=2&sid=xyz"), "never sent to the main profile's session"
    assert sync.same_page("https://a.com/p?utm_source=x&x=Qz5aZb3KJr8a9Lp0Q", "https://a.com/p?x=Pd1bTc7Lm2n4Qk3R")
    assert sync.same_page("https://x.com/a/", "https://x.com/a#top")
    assert not sync.same_page("https://x.com/a", "https://x.com/b")
    assert not sync.same_page("https://x.com/a", "https://y.com/a")


def test_only_web_pages_are_mirrored():
    assert sync.mirrorable("https://example.com")
    assert not sync.mirrorable("about:blank")
    assert not sync.mirrorable("chrome://settings")


def test_capture_script_only_reports_real_input():
    # Every listener checks isTrusted, so page-generated (synthetic) events never mirror.
    js = sync.CAPTURE_JS
    for event in ("mousemove", "mousedown", "wheel", "keydown", "change"):
        assert event in js
    assert js.count("isTrusted") >= 5
