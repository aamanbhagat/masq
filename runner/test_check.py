import check

# A Greek proxy seen from a computer in India: what a profile that is set up right finds.
GOOD = {
    "proxy": "socks5://u:p@gr.example:1080", "geoip": True,
    "real_ip": "49.36.10.5", "real_country": "IN",
    "exit_ip": "94.66.20.14", "exit_country": "GR", "exit_tz": "Europe/Athens",
    "browser_ip": "94.66.20.14", "browser_tz": "Europe/Athens", "browser_langs": ["el-GR", "el", "en"],
    "webrtc": ["3f2a0c1e-1111-2222-3333-444455556666.local", "94.66.20.14"],
    "dns_ip": "94.66.1.200", "dns_country": "GR",
}


def states(facts):
    return {c["key"]: c["state"] for c in check.judge(facts)}


def test_a_profile_set_up_right_passes_every_check():
    got = check.judge(GOOD)
    assert [c["key"] for c in got] == ["proxy", "ip", "timezone", "language", "webrtc", "dns"]
    assert all(c["state"] == "ok" for c in got), got
    assert "94.66.20.14 (GR)" in got[1]["title"]


def test_a_dead_proxy_says_so_and_nothing_else_is_judged():
    got = check.judge({**GOOD, "proxy_error": "The proxy at gr.example:1080 didn't answer within 5 s."})
    assert [(c["key"], c["state"]) for c in got] == [("proxy", "bad")] and "5 s" in got[0]["detail"]


def test_a_browser_that_bypasses_the_proxy_is_caught():
    assert states({**GOOD, "browser_ip": "49.36.10.5"})["ip"] == "bad"
    # A rotating proxy: another IP of the proxy's, not this computer's.
    assert states({**GOOD, "browser_ip": "94.66.20.99"})["ip"] == "warn"


def test_time_zone_and_language_must_fit_the_ip():
    assert states({**GOOD, "browser_tz": "Asia/Calcutta"})["timezone"] == "bad"
    assert states({**GOOD, "browser_tz": "Europe/Bucharest"})["timezone"] == "ok", "the same time as Athens all year"
    assert states({**GOOD, "exit_tz": "Asia/Kolkata", "browser_tz": "Asia/Calcutta", "exit_country": "IN", "browser_langs": ["hi-IN"]}) \
        == {**states(GOOD), "timezone": "ok", "language": "ok"}
    said = {c["key"]: c for c in check.judge({**GOOD, "browser_langs": ["ja-JP"]})}
    assert said["language"]["state"] == "warn" and "el" in said["language"]["detail"]
    assert states({**GOOD, "browser_langs": ["en-US"]})["language"] == "ok", "English passes anywhere"


def test_webrtc_showing_another_address_is_a_leak():
    leak = {c["key"]: c for c in check.judge({**GOOD, "webrtc": ["94.66.20.14", "49.36.10.5"]})}
    assert leak["webrtc"]["state"] == "bad" and "own IP" in leak["webrtc"]["title"]
    # This computer's IPv6 address, which the IPv4 echo never showed.
    assert states({**GOOD, "webrtc": ["2401:4900:8814:e2fb::1", "2a00:1450:4001:80e::200e"]})["webrtc"] == "bad"
    assert states({**GOOD, "webrtc": ["x.local", "10.0.0.4"]})["webrtc"] == "ok", "private and hidden addresses aren't leaks"
    # The same IPv6 address written long and short is one address.
    six = {**GOOD, "exit_ip": "2a02:587:1::7", "browser_ip": "2a02:587:1::7", "webrtc": ["2a02:0587:0001:0000:0000:0000:0000:0007"]}
    assert states(six)["webrtc"] == "ok"
    # A rotating proxy: the address WebRTC was given is the exit the browser opened with, a third one. Not a leak,
    # unless it is this computer's own, or an IPv6 one (this computer's IPv6 isn't known, so it can't be ruled out).
    rotating = {**GOOD, "browser_ip": "94.66.20.99"}
    assert states({**rotating, "webrtc": ["94.66.21.7"]})["webrtc"] == "warn"
    assert states({**rotating, "webrtc": ["94.66.21.7", "49.36.10.5"]})["webrtc"] == "bad"
    assert states({**rotating, "webrtc": ["2401:4900:8814:e2fb::1"]})["webrtc"] == "bad"
    assert states({**GOOD, "webrtc": None, "webrtc_error": "RTCPeerConnection is not defined"})["webrtc"] == "warn"


def test_dns_through_this_computers_provider_is_a_leak():
    assert states({**GOOD, "dns_ip": "49.36.10.53", "dns_country": "IN"})["dns"] == "bad"
    assert states({**GOOD, "dns_ip": "8.8.8.8", "dns_country": "US"})["dns"] == "ok", "a public resolver near the proxy"
    assert states({**GOOD, "dns_ip": None, "dns_error": "no answer"})["dns"] == "warn"


def test_no_proxy_is_a_warning_and_its_own_ip_is_not_a_leak():
    direct = {**GOOD, "proxy": None, "exit_ip": "49.36.10.5", "exit_country": "IN", "exit_tz": "Asia/Kolkata", "browser_ip": "49.36.10.5",
              "browser_tz": "Asia/Kolkata", "browser_langs": ["hi-IN", "en"], "webrtc": ["49.36.10.5"], "dns_ip": "49.36.10.53", "dns_country": "IN"}
    assert states(direct) == {"proxy": "warn", "ip": "ok", "timezone": "ok", "language": "ok", "webrtc": "ok", "dns": "ok"}


def test_a_browser_that_wouldnt_open_stops_the_list_there():
    got = check.judge({**GOOD, "browser_ip": None, "browser_error": "The profile's browser didn't open: no license key"})
    assert [(c["key"], c["state"]) for c in got] == [("proxy", "ok"), ("ip", "bad")]


def test_a_browser_error_without_words_is_named():
    """A timeout often has no text at all, and the check itself then ended with "list index out of range"."""
    import asyncio

    class Page:
        async def goto(self, url, timeout):
            raise asyncio.TimeoutError()

    class Ctx:
        async def new_page(self):
            return Page()

    facts = {}
    asyncio.run(check._browse(Ctx(), facts))
    assert facts["browser_error"] == "TimeoutError"
