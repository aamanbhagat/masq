"""Check a profile: what sites see when it browses, and whether any of it gives away where this computer really is.

It opens a hidden, throwaway copy of the profile (same engine, fingerprint, proxy and location settings, an empty data
folder), so it works while the profile itself is open and leaves nothing in its history. From there it reads the IP a
site sees, the time zone and languages, the addresses WebRTC hands out, and which DNS server looked a name up; this
computer's own IP is read directly, without the proxy, to compare with. `judge` turns what was found into the list
the app shows: each check `ok`, `warn` or `bad`, with what it found and what to do about it.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore

IP_ECHO = "https://api.ipify.org?format=json"
# Answers with the DNS server that looked its (random, redirected-to) name up: from the browser, that is the lookup
# the profile's own browsing makes.
DNS_ECHO = "http://edns.ip-api.com/json"
STUN = "stun:stun.l.google.com:19302"

WEBRTC = """async (stun) => {
  const found = new Set();
  try {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
    pc.createDataChannel("check");
    pc.onicecandidate = (e) => {
      const c = e.candidate && e.candidate.candidate;
      if (c) { const f = c.split(" "); if (f[4]) found.add(f[4]); }
    };
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => setTimeout(r, 4000));
    pc.close();
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
  return { ips: [...found] };
}"""


# ---------------------------------------------------------------------------
# What the findings mean
# ---------------------------------------------------------------------------

def _public(ip: str) -> bool:
    try:
        return ipaddress.ip_address(ip).is_global
    except ValueError:
        return False   # a name like 3f2a….local: WebRTC hiding the address, as it should


def _version(ip: str) -> int:
    return ipaddress.ip_address(ip).version


def _same_ip(a: str | None, b: str | None) -> bool:
    """The same address, however it is written (an IPv6 one has a short and a long form)."""
    if not a or not b:
        return False
    try:
        return ipaddress.ip_address(a) == ipaddress.ip_address(b)
    except ValueError:
        return a == b


def _offset(tz: str | None) -> Any:
    if not tz or ZoneInfo is None:
        return None
    try:
        return datetime.now(timezone.utc).astimezone(ZoneInfo(tz)).utcoffset()
    except Exception:
        return None


def same_zone(a: str | None, b: str | None) -> bool:
    """The same time zone, or one that keeps the same time today (Asia/Calcutta is Asia/Kolkata)."""
    if not a or not b:
        return False
    return a == b or (_offset(a) is not None and _offset(a) == _offset(b))


def _where(country: str | None) -> str:
    return f" ({country})" if country else ""


def judge(f: dict) -> list[dict]:
    """The checks, in the order the app lists them. `f` holds what was found: proxy (the address or None),
    proxy_error, real_ip/real_country (this computer, without the proxy), exit_ip/exit_country/exit_tz (the proxy's
    exit, by the proxy test), browser_ip, browser_tz, browser_langs, webrtc (the addresses, or None with
    webrtc_error), dns_ip/dns_country, and geoip (the profile takes its time zone and language from the exit)."""
    import region

    out: list[dict] = []

    def add(key: str, state: str, title: str, detail: str = "") -> None:
        out.append({"key": key, "state": state, "title": title, "detail": detail})

    proxy = f.get("proxy")
    if proxy:
        if f.get("proxy_error"):
            add("proxy", "bad", "The proxy doesn't answer", f"{f['proxy_error']} Nothing else could be checked.")
            return out
        add("proxy", "ok", "The proxy answers", f"Its exit IP is {f.get('exit_ip')}{_where(f.get('exit_country'))}.")
    else:
        add("proxy", "warn", "No proxy", f"Sites see this computer's own IP, {f.get('real_ip') or 'unknown'}{_where(f.get('real_country'))}. "
                                          "Set a proxy on the Network tab to browse from somewhere else.")

    seen, real, exit_ip = f.get("browser_ip"), f.get("real_ip"), f.get("exit_ip")
    if f.get("browser_error") and not seen:
        add("ip", "bad", "The browser couldn't load a page", f"{f['browser_error']}")
        return out
    if not seen:
        add("ip", "warn", "Couldn't read the IP sites see", "The page that tells it didn't answer. Run the check again.")
    elif proxy and real and seen == real and real != exit_ip:
        add("ip", "bad", "Sites see this computer's own IP", f"{seen}{_where(f.get('real_country'))}: the browser isn't using the proxy.")
    elif proxy and exit_ip and seen != exit_ip:
        add("ip", "warn", f"Sites see {seen}, the proxy test saw {exit_ip}",
            "A rotating proxy changes its IP between connections, which is normal for it. A profile that signs in somewhere "
            "is safer on a proxy that keeps one IP (a sticky session).")
    else:
        add("ip", "ok", f"Sites see {seen}{_where(f.get('exit_country') if proxy else f.get('real_country'))}", "The proxy's IP, not this computer's." if proxy else "")

    tz, want = f.get("browser_tz"), f.get("exit_tz")
    if not tz:
        add("timezone", "warn", "Couldn't read the time zone")
    elif not want:
        add("timezone", "warn", f"Time zone {tz}", "Where the IP is couldn't be worked out, so it couldn't be compared.")
    elif same_zone(tz, want):
        add("timezone", "ok", f"Time zone matches the IP: {tz}")
    else:
        fix = ("Test the proxy and launch again: the time zone is set from it at each launch." if f.get("geoip")
               else "Turn on Match the exit IP on the Network tab, or set the IP's time zone there.")
        add("timezone", "bad", f"The time zone is {tz}, but the IP is in {want}", f"Sites compare the two. {fix}")

    langs = [l for l in (f.get("browser_langs") or []) if isinstance(l, str)]
    country = (f.get("exit_country") if proxy else f.get("real_country")) or ""
    if not langs:
        add("language", "warn", "Couldn't read the browser's languages")
    else:
        lang = region.lang_of(langs[0])
        pack = region.pack(country) if country else None
        spoken = {code for code, _ in pack["langs"]} if pack and pack.get("known") else set()
        if not spoken or lang in spoken or lang == "en":
            add("language", "ok", f"Language {langs[0]} fits {'the IP' + _where(country) if country else 'the profile'}")
        else:
            add("language", "warn", f"Language {langs[0]} is unusual for an IP in {country}",
                f"People there mostly use {', '.join(sorted(spoken))}. "
                + ("It is set from the IP at each launch: launch again after testing the proxy." if f.get("geoip") else "Set the language on the Network tab, or turn on Match the exit IP."))

    ips = f.get("webrtc")
    if ips is None:
        add("webrtc", "warn", "WebRTC couldn't be checked", f.get("webrtc_error") or "")
    else:
        public = [ip for ip in ips if _public(ip)]
        others = [ip for ip in public if not any(_same_ip(ip, known) for known in (seen, exit_ip))]
        own = any(_same_ip(ip, real) for ip in others)
        # A rotating proxy had yet another exit when the browser opened, and that is the address WebRTC was given.
        # Only an IPv4 one is taken for it: this computer's IPv4 is known and isn't it, its IPv6 isn't known.
        rotated = bool(exit_ip and seen and not _same_ip(seen, exit_ip)) and not own and all(_version(ip) == 4 for ip in others)
        if proxy and others and rotated:
            add("webrtc", "warn", "WebRTC shows another of the proxy's addresses",
                f"{', '.join(others)}: not this computer's, but not the IP the page saw either. A rotating proxy changes its IP "
                "between connections; on a proxy that keeps one IP the two are the same.")
        elif proxy and others:
            add("webrtc", "bad", "WebRTC shows " + ("this computer's own IP" if own else "an address that isn't the proxy's"),
                f"{', '.join(others)}. Sites can read it without asking. Launch the profile again; if it stays, tell us which engine it is on.")
        elif public:
            add("webrtc", "ok", "WebRTC shows only the IP sites already see" if proxy else "WebRTC shows this computer's own address, as it does without a proxy")
        else:
            add("webrtc", "ok", "WebRTC shows no public address")

    dns_country = f.get("dns_country")
    if not f.get("dns_ip"):
        add("dns", "warn", "Couldn't check where DNS lookups go", f.get("dns_error") or "")
    elif proxy and dns_country and dns_country == f.get("real_country") and dns_country != f.get("exit_country"):
        add("dns", "bad", "DNS lookups go through this computer's own internet provider",
            f"Answered by {f['dns_ip']}{_where(dns_country)}, while the IP is in {f.get('exit_country')}. Use a socks5:// proxy, which looks names up at its end.")
    else:
        add("dns", "ok", f"DNS lookups are answered from {dns_country or 'the proxy'}" + ("" if proxy else ", by this computer's own provider"))
    return out


# ---------------------------------------------------------------------------
# Finding it out
# ---------------------------------------------------------------------------

def _own_ip() -> str | None:
    import httpx
    try:
        return httpx.get(IP_ECHO, timeout=10.0).json().get("ip")   # this computer's connection, never the proxy
    except Exception:
        return None


async def _browse(ctx: Any, facts: dict) -> None:
    page = await ctx.new_page()
    try:
        r = await page.goto(IP_ECHO, timeout=30000)
        facts["browser_ip"] = json.loads(await r.text()).get("ip") if r else None
    except Exception as e:
        facts["browser_error"] = str(e).splitlines()[0][:200]
        return
    try:
        facts["browser_tz"], facts["browser_langs"] = await page.evaluate("[Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.languages]")
    except Exception:
        pass
    try:
        got = await page.evaluate(WEBRTC, STUN)
        facts["webrtc"], facts["webrtc_error"] = got.get("ips"), got.get("error")
    except Exception as e:
        facts["webrtc"], facts["webrtc_error"] = None, str(e).splitlines()[0][:200]
    try:
        r = await page.goto(DNS_ECHO, timeout=25000)
        facts["dns_ip"] = (json.loads(await r.text()).get("dns") or {}).get("ip") if r else None
    except Exception as e:
        facts["dns_error"] = f"The DNS test page didn't answer ({str(e).splitlines()[0][:120]})."


async def run(payload: dict) -> dict:
    """The oneshot: payload has the profile, its settings (with a key leased for this check) and engines_dir."""
    import os

    import runner

    profile, settings = dict(payload["profile"]), payload.get("settings") or {}
    proxy = (profile.get("proxy") or "").strip() or None
    facts: dict = {"proxy": proxy, "geoip": bool(profile.get("geoip", True))}
    facts["real_ip"] = await asyncio.to_thread(_own_ip)
    facts["real_country"] = runner.exit_country(facts["real_ip"])
    os.environ.setdefault("CLOAKBROWSER_GEOIP_TIMEOUT_SECONDS", runner.TEST_GEOIP_TIMEOUT)
    try:
        got = await asyncio.to_thread(runner.oneshot_test_proxy, {"proxy": proxy or ""})
        facts["exit_ip"], facts["exit_tz"], facts["exit_country"] = got["ip"], got.get("timezone"), got.get("country")
    except Exception as e:
        if proxy:
            facts["proxy_error"] = runner.redact(str(e))
            return {"checks": judge(facts), "facts": _shown(facts)}
    if not proxy:
        facts["exit_ip"], facts["exit_country"] = facts["real_ip"], facts["real_country"]

    tmp = Path(tempfile.mkdtemp(prefix="masq-check-"))
    try:
        copy = {**profile, "user_data_dir": str(tmp / "profile"), "restore_tabs": False, "start_urls": [], "extension_paths": []}
        Path(copy["user_data_dir"]).mkdir()
        (tmp / "state").mkdir()
        try:
            ctx = await runner.open_context(copy, settings, payload, tmp / "state", headless=True)
        except Exception as e:
            facts["browser_error"] = f"The profile's browser didn't open: {runner.redact(str(e).splitlines()[0])}"
        else:
            try:
                await _browse(ctx, facts)
            finally:
                await ctx.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    facts["dns_country"] = runner.exit_country(facts.get("dns_ip"))
    return {"checks": judge(facts), "facts": _shown(facts)}


def _shown(facts: dict) -> dict:
    """What the app shows beside the checks. The proxy's address stays out: it may carry a password."""
    keep = ("real_ip", "real_country", "exit_ip", "exit_country", "exit_tz", "browser_ip", "browser_tz", "browser_langs", "webrtc", "dns_ip", "dns_country")
    return {k: facts.get(k) for k in keep}
