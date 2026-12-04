import asyncio
import base64

import flow
from flow import Run
from logins import Logins, code_at, site_key
from test_flow import st


def b32(raw: bytes) -> str:
    return base64.b32encode(raw).decode().rstrip("=")


def test_codes_match_the_rfc_6238_examples():
    sha1 = {"secret": b32(b"12345678901234567890"), "digits": 8, "period": 30, "algorithm": "SHA1"}
    sha256 = {**sha1, "secret": b32(b"12345678901234567890123456789012"), "algorithm": "SHA256"}
    sha512 = {**sha1, "secret": b32(b"1234567890123456789012345678901234567890123456789012345678901234"), "algorithm": "SHA512"}
    for t, a, b, c in [(59, "94287082", "46119246", "90693936"), (1111111109, "07081804", "68084774", "25091201"), (20000000000, "65353130", "77737706", "47863826")]:
        assert (code_at(sha1, t), code_at(sha256, t), code_at(sha512, t)) == (a, b, c)


def test_a_site_is_found_however_its_address_is_written():
    assert site_key("https://www.Example.com/login?x=1") == "example.com"
    assert site_key("accounts.google.com:443") == "accounts.google.com"
    got = Logins({"example.com": {"username": "ann", "password": "pa55word", "totp": None}})
    assert got["https://www.example.com/"]["username"] == "ann" and "WWW.example.com" in got


def go(steps, logins):
    events = []
    r = Run({"id": "main", "name": "Main", "steps": steps}, handlers=flow.CORE, emit=events.append, fixed={"logins": logins},
            secrets=logins.secrets())
    logins.keep_secret = r.keep_secret
    return asyncio.run(r.run()), r.scope.values, events


def test_a_flow_reads_a_login_and_its_live_code_and_neither_shows_in_the_log():
    logins = Logins({"example.com": {"username": "ann", "password": "pa55word", "totp": {"secret": "JBSWY3DPEHPK3PXP", "digits": 6, "period": 30, "algorithm": "SHA1"}}})
    result, values, events = go([st("set", name="code", value='{{ logins["example.com"].code }}'),
                                 st("log", message='{{ logins["example.com"].username }} / {{ logins["example.com"].password }} / {{ code }}'),
                                 st("log", message="{{ logins }}")], logins)
    assert result["status"] == "ok", result
    assert len(values["code"]) == 6 and values["code"].isdigit()
    logged = [e["message"] for e in events if e["t"] == "log"]
    assert logged[0] == "ann / ••• / •••", logged
    assert "pa55word" not in str(events) and values["code"] not in str(events)


def test_a_missing_login_or_one_that_couldnt_be_unlocked_says_what_to_do():
    result, _, _ = go([st("log", message='{{ logins["shop.com"].password }}')], Logins({"example.com": {"username": "ann", "password": "x"}}))
    assert result["status"] == "failed" and "no saved login for 'shop.com'" in result["error"]["message"] and "example.com" in result["error"]["message"]
    result, _, _ = go([st("log", message='{{ logins["example.com"].code }}')], Logins({"example.com": {"username": "ann", "password": "x"}}))
    assert "no 2FA secret" in result["error"]["message"]
    result, _, _ = go([st("log", message='{{ logins["example.com"].password }}')], Logins({}, "the keychain said no"))
    assert "couldn't be unlocked: the keychain said no" in result["error"]["message"]


def test_logins_is_a_name_a_flow_cant_take():
    result, _, _ = go([st("set", name="logins", value="1")], Logins({}))
    assert result["status"] == "failed" and "reserved" in result["error"]["message"]
