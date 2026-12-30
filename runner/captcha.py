"""Solve captcha: reCAPTCHA v2 and Cloudflare Turnstile, in the profile's own browser: flows' Solve captcha steps
and their "When a bot check shows" setting, and, when the person turns it on, browsers they opened (Watcher).

Order (the step's "auto"): first on this computer, then the person's captcha service (Settings → Captcha) if one is
set up.
- reCAPTCHA, here: the checkbox is pressed with the flow's hands; a good profile often passes on that alone. When
  a picture challenge comes, it switches to the audio challenge, fetches the clip inside Google's frame from an
  isolated world (so through this browser and its proxy, with its cookies), hears it with Whisper on this
  computer (speech.py) and types the words. Picture grids are not solved here.
- Turnstile, here: waits for it to pass by itself, then presses its box like a person.
- Service (2Captcha, Anti-Captcha, CapSolver): sends the page address and site key, gets a token back, puts it in
  the page's field and calls the site's callback.

Rules kept from the rest of Masq:
- Never in warm-up, Browse or social steps (World.leaves_bot_checks; those never call this), and the Watcher
  never in a browser opened for a warm-up or a flow.
- Pages are read from Masq's isolated world or Playwright's own (frame locators), never the page's. The one
  exception is the service path: the token goes in, and the site's callback is called, from the page's world,
  because that is where the callback lives. It runs once, and only after a service solve.
- The service key and the tokens are never logged (the key is one of the run's secrets).
- A run spends on at most `max_paid` service solves (Settings → Captcha).
"""
from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from flow import FlowError, Run, Stopped, first_line, to_text

ANCHOR = re.compile(r"/recaptcha/(api2|enterprise)/anchor")
BFRAME = re.compile(r"/recaptcha/(api2|enterprise)/bframe")
TURNSTILE_HOST = "challenges.cloudflare.com"
TURNSTILE_KEY = re.compile(r"/(0x[0-9A-Za-z_-]{10,})/")
HCAPTCHA_HOST = "hcaptcha.com"
TURNSTILE_FIRST_PRESS = 1.5  # seconds a Turnstile gets to pass by itself before its box is pressed
AUDIO_ROUNDS = 4            # Google may ask for several clips in a row ("Multiple correct solutions required")
SERVICE_LIMIT = 180.0       # seconds a service gets for one solve
DEFAULT_MAX_PAID = 10

PROVIDERS: dict[str, dict[str, Any]] = {
    # Task names as each service's docs give them (read 2026-12-15). Only 2Captcha takes the person's own proxy.
    "2captcha": {"name": "2Captcha", "base": "https://api.2captcha.com", "poll": 5.0,
                 "recaptcha": "RecaptchaV2TaskProxyless", "recaptcha_proxy": "RecaptchaV2Task",
                 "enterprise": "RecaptchaV2EnterpriseTaskProxyless", "enterprise_proxy": "RecaptchaV2EnterpriseTask",
                 "turnstile": "TurnstileTaskProxyless", "turnstile_proxy": "TurnstileTask",
                 "hcaptcha": "HCaptchaTaskProxyless", "hcaptcha_proxy": "HCaptchaTask"},
    "anticaptcha": {"name": "Anti-Captcha", "base": "https://api.anti-captcha.com", "poll": 5.0,
                    "recaptcha": "RecaptchaV2TaskProxyless", "enterprise": "RecaptchaV2EnterpriseTaskProxyless",
                    "turnstile": "TurnstileTaskProxyless", "hcaptcha": "HCaptchaTaskProxyless"},
    "capsolver": {"name": "CapSolver", "base": "https://api.capsolver.com", "poll": 2.0,
                  "recaptcha": "ReCaptchaV2TaskProxyLess", "enterprise": "ReCaptchaV2EnterpriseTaskProxyLess",
                  "turnstile": "AntiTurnstileTaskProxyLess", "hcaptcha": "HCaptchaTaskProxyLess"},
}
BAD_KEY = {"ERROR_KEY_DOES_NOT_EXIST", "ERROR_KEY_DENIED_ACCESS", "ERROR_WRONG_USER_KEY", "ERROR_IP_NOT_ALLOWED"}
NO_MONEY = {"ERROR_ZERO_BALANCE"}

# Read in Masq's isolated world: what the page's own markup says about its widget.
PAGE_FACTS_JS = """() => { const g = document.querySelector('.g-recaptcha'), t = document.querySelector('.cf-turnstile'), h = document.querySelector('.h-captcha');
  const v = (sel) => { const e = document.querySelector(sel); return e ? (e.value || '') : ''; };
  return {s: g ? g.getAttribute('data-s') || '' : '', action: t ? t.getAttribute('data-action') || '' : '',
          cdata: t ? t.getAttribute('data-cdata') || '' : '', tkey: t ? t.getAttribute('data-sitekey') || '' : '',
          rkey: g ? g.getAttribute('data-sitekey') || '' : '', hkey: h ? h.getAttribute('data-sitekey') || '' : '',
          rvalue: v('textarea[name="g-recaptcha-response"]'), tvalue: v('input[name="cf-turnstile-response"]'),
          hvalue: v('textarea[name="h-captcha-response"], input[name="h-captcha-response"]')}; }"""

# Fetched inside Google's challenge frame from an isolated world: same origin as the clip, this browser's network.
FETCH_JS = """async (u) => { const r = await fetch(u, {credentials: 'include'}); const b = new Uint8Array(await r.arrayBuffer());
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return [r.status, btoa(s)]; }"""

# The page's world (see the module notes): the token into the widget's field, then the site's callback.
# On AliasMode Firefox this runs in Playwright's sandbox, where the page's own objects are window.wrappedJSObject.
INJECT_JS = """(arg) => { const kind = arg[0], token = arg[1]; const W = window.wrappedJSObject || window; let called = false;
  const call = (fn) => { if (typeof fn === 'string') fn = fn.split('.').reduce((o, k) => (o ? o[k] : undefined), W);
    if (typeof fn === 'function') { fn(token); called = true; } };
  if (kind === 'recaptcha') {
    document.querySelectorAll('textarea[name="g-recaptcha-response"]').forEach((t) => { t.value = token; t.textContent = token; });
    const host = document.querySelector('.g-recaptcha[data-callback]'); if (host) call(host.getAttribute('data-callback'));
    const cfg = W.___grecaptcha_cfg; if (!called && cfg && cfg.clients) { const seen = new Set();
      const walk = (o, d) => { if (called || !o || typeof o !== 'object' || d > 5 || seen.has(o)) return; seen.add(o);
        for (const k of Object.keys(o)) { const x = o[k]; if (k === 'callback' && (typeof x === 'function' || typeof x === 'string')) call(x); else walk(x, d + 1); if (called) return; } };
      walk(cfg.clients, 0); }
  } else if (kind === 'hcaptcha') {
    document.querySelectorAll('textarea[name="h-captcha-response"], input[name="h-captcha-response"]').forEach((i) => { i.value = token; i.textContent = token; });
    const host = document.querySelector('.h-captcha[data-callback]'); if (host) call(host.getAttribute('data-callback'));
  } else {
    document.querySelectorAll('input[name="cf-turnstile-response"], input[name="g-recaptcha-response"]').forEach((i) => { i.value = token; });
    const host = document.querySelector('.cf-turnstile[data-callback]'); if (host) call(host.getAttribute('data-callback'));
  }
  return called; }"""


@dataclass
class Found:
    kind: str                       # "recaptcha" | "turnstile"
    frame: Any                      # the widget's frame (reCAPTCHA's anchor, Turnstile's box)
    box: dict | None                # where it is in the window, None when hidden (invisible reCAPTCHA)
    sitekey: str = ""
    invisible: bool = False
    enterprise: bool = False
    interstitial: bool = False      # Cloudflare's full-page check ("Just a moment…"), not a widget in a form
    challenge_open: bool = False    # reCAPTCHA's picture/audio window is showing
    facts: dict = field(default_factory=dict)

    @property
    def label(self) -> str:
        if self.kind == "recaptcha":
            return "reCAPTCHA" + (" (invisible)" if self.invisible else "") + (" Enterprise" if self.enterprise else "")
        if self.kind == "hcaptcha":
            return "hCaptcha"
        return "Cloudflare's full-page check" if self.interstitial else "Cloudflare Turnstile"


# ---------------------------------------------------------------------------
# Finding
# ---------------------------------------------------------------------------

async def _shown(frame: Any) -> dict | None:
    try:
        el = await frame.frame_element()
        box = await el.bounding_box()
        if box and box["width"] > 2 and box["height"] > 2 and await el.is_visible():
            return box
    except Exception:
        pass
    return None


async def _attr(frame: Any, selector: str, name: str) -> str | None:
    try:
        loc = frame.locator(selector).first
        return await loc.get_attribute(name, timeout=1500) if await loc.count() else None
    except Exception:
        return None


async def _visible(frame: Any, selector: str) -> bool:
    try:
        return await frame.locator(selector).first.is_visible()
    except Exception:
        return False


async def bframe(page: Any) -> Any:
    """reCAPTCHA's challenge frame: the one showing. After a wrong answer Google may draw the widget again (seen
    live on its /sorry/ page), leaving the old challenge frame hidden in the page, so the first one isn't it."""
    frames = [f for f in page.frames if BFRAME.search(f.url) and not f.is_detached()]
    for f in reversed(frames):
        if await _shown(f) is not None:
            return f
    return frames[-1] if frames else None


async def _anchor(found: "Found", seconds: float = 0.0) -> Any:
    """The reCAPTCHA box's frame as it is now (Google may have replaced it), waiting up to `seconds` for one."""
    page = found.frame.page
    end = time.monotonic() + seconds
    while True:
        for f in reversed(page.frames):
            if f.is_detached() or not ANCHOR.search(f.url):
                continue
            if found.sitekey and (parse_qs(urlparse(f.url).query).get("k") or [""])[0] != found.sitekey:
                continue
            if await _shown(f) is not None and await _visible(f, "#recaptcha-anchor"):
                found.frame = f
                return f
        if time.monotonic() >= end:
            return None
        await asyncio.sleep(0.3)


async def find(page: Any, d: Any, want: str = "auto") -> Found | None:
    """The captcha on the page that still needs solving, if any (the first one in frame order)."""
    try:
        facts = await d.call(PAGE_FACTS_JS)
    except Exception:
        facts = {}
    facts = facts or {}
    if want in ("auto", "recaptcha") and not facts.get("rvalue"):     # a token in the form: done (by hand or by a service)
        bf = await bframe(page)
        open_ = bool(bf) and (await _shown(bf)) is not None and await _visible(bf, "#rc-imageselect, .rc-audiochallenge, .rc-doscaptcha-header")
        for f in page.frames:
            if not ANCHOR.search(f.url):
                continue
            q = parse_qs(urlparse(f.url).query)
            sitekey, invisible = (q.get("k") or [""])[0], (q.get("size") or [""])[0] == "invisible"
            box = await _shown(f)
            if box and not invisible:
                if await _attr(f, "#recaptcha-anchor", "aria-checked") == "true":
                    continue                # this one is done
            elif not open_ and not invisible:
                continue                    # hidden and not asking anything now
            return Found("recaptcha", f, box if not invisible else None, sitekey, invisible, "/enterprise/" in f.url,
                         challenge_open=open_, facts=facts)
    if want in ("auto", "turnstile"):
        from warmup import CHALLENGE_TITLE

        for f in page.frames:
            if f is page.main_frame or TURNSTILE_HOST not in f.url:
                continue
            box = await _shown(f)
            if not box:
                continue
            if facts.get("tvalue"):
                return None                 # already passed
            m = TURNSTILE_KEY.search(f.url)
            try:
                title = await page.title()
            except Exception:
                title = ""
            interstitial = bool(CHALLENGE_TITLE.search(title or "")) or "__cf_chl" in page.url
            return Found("turnstile", f, box, facts.get("tkey") or (m[1] if m else ""), interstitial=interstitial, facts=facts)
    if want in ("auto", "hcaptcha") and not facts.get("hvalue"):
        for f in page.frames:
            if f is page.main_frame or HCAPTCHA_HOST not in f.url:
                continue
            box = await _shown(f)
            if not box:
                continue
            q = parse_qs(urlparse(f.url).query)
            frag = parse_qs(urlparse(f.url).fragment)
            sitekey = facts.get("hkey") or (q.get("sitekey") or [""])[0] or (frag.get("sitekey") or [""])[0]
            return Found("hcaptcha", f, box, sitekey, facts=facts)
    return None


async def wait_for(run: Run, page: Any, d: Any, want: str, seconds: float) -> Found | None:
    end = time.monotonic() + seconds
    while True:
        found = await find(page, d, want)
        if found or time.monotonic() >= end:
            return found
        await run.sleep(0.4)


def has_step(steps: list[dict] | None) -> bool:
    """A Solve captcha step anywhere in these steps (inside blocks too)."""
    for s in steps or []:
        if s.get("type") == "captcha" and not s.get("disabled"):
            return True
        if any(has_step(b.get("steps")) for b in s.get("branches") or []):
            return True
    return False


# ---------------------------------------------------------------------------
# On this computer
# ---------------------------------------------------------------------------

async def _frame_world(w: Any, frame: Any) -> tuple[Any, Any, bool]:
    """(how to call, its context or None, own session to detach) for an isolated world in `frame`.
    A cross-site frame has its own CDP session; a same-site one is reached through the page's, by its frame id."""
    _page, _hands, d = await w.tools()
    if not d.chromium:
        return frame, None, False
    try:
        s = await w.ctx.new_cdp_session(frame)
        own = True
    except Exception:
        s, own = d.cdp, False
    def walk(n: dict) -> str | None:
        if own or n["frame"].get("url") == frame.url:
            return n["frame"]["id"]
        for c in n.get("childFrames") or []:
            got = walk(c)
            if got:
                return got
        return None

    try:
        fid = walk((await s.send("Page.getFrameTree"))["frameTree"])
        if not fid:
            raise FlowError("failed", "Couldn't reach reCAPTCHA's challenge window.")
        made = await s.send("Page.createIsolatedWorld", {"frameId": fid, "worldName": "masq-captcha"})
    except Exception:
        if own:                      # the frame went meanwhile: its session isn't left behind
            try:
                await s.detach()
            except Exception:
                pass
        raise
    return s, made["executionContextId"], own


AUDIO_FETCH = 40.0           # seconds an audio clip may take to come


async def fetch_in_frame(w: Any, frame: Any, url: str) -> bytes:
    how, ctx_id, own = await _frame_world(w, frame)
    try:
        if ctx_id is None:          # AliasMode Firefox: Playwright's evaluate is a sandbox the page can't see
            status, data = await frame.evaluate(FETCH_JS, url)
        else:
            got = await how.send("Runtime.evaluate", {"expression": f"({FETCH_JS})({json.dumps(url)})", "contextId": ctx_id,
                                                      "awaitPromise": True, "returnByValue": True})
            if got.get("exceptionDetails"):
                raise FlowError("failed", "Couldn't fetch the audio challenge.")
            status, data = got["result"]["value"]
    finally:
        if own:
            try:
                await how.detach()
            except Exception:
                pass
    if status != 200:
        raise FlowError("failed", f"The audio challenge answered HTTP {status}.")
    return base64.b64decode(data)


async def _press(w: Any, run: Run, frame: Any, selector: str) -> bool:
    page, hands, d = await w.tools()
    try:
        loc = frame.locator(selector).first
        if not await loc.is_visible():
            return False
        box = await loc.bounding_box()
    except Exception:
        return False
    if not box:
        return False
    await w.pointer(hands, d)
    await hands.click(box)
    await w.breathe(hands)
    return True


async def _settle_recaptcha(run: Run, found: Found, seconds: float) -> str:
    """After a press: 'passed', 'challenge', 'blocked' or 'nothing' (still waiting when time ran out)."""
    start = time.monotonic()
    end = start + seconds
    while True:
        if found.box and await _attr(found.frame, "#recaptcha-anchor", "aria-checked") == "true":
            return "passed"
        bf = await bframe(found.frame.page)
        if bf and await _visible(bf, ".rc-doscaptcha-header"):
            return "blocked"
        if bf and await _visible(bf, "#rc-imageselect, .rc-audiochallenge"):
            return "challenge"
        # A challenge opened a second time can show its window a while before what's in it (seen live on Google's demo).
        if bf and time.monotonic() - start > 4 and await _shown(bf) is not None:
            return "challenge"
        if time.monotonic() >= end:
            return "nothing"
        await run.sleep(0.3)


async def _token_in_form(w: Any) -> bool:
    try:
        _page, _hands, d = await w.tools()
        return bool((await d.call(PAGE_FACTS_JS) or {}).get("rvalue"))
    except Exception:
        return False


async def _after_verify(run: Run, w: Any, found: Found, bf: Any, old_src: str, seconds: float = 10.0) -> str:
    """What Verify led to: 'passed'; 'closed' (Google shut the window without ticking the box: it didn't accept the
    answer, or this browser); 'blocked'; 'again' (an error under the answer, or a new clip); 'nothing'."""
    end = time.monotonic() + seconds
    hidden_since = None
    while True:
        if found.box and await _attr(found.frame, "#recaptcha-anchor", "aria-checked") == "true":
            return "passed"
        if await _token_in_form(w):
            return "passed"
        if await _visible(bf, ".rc-doscaptcha-header"):
            return "blocked"
        now = await bframe(found.frame.page)
        if now is not None and now is not bf and await _shown(now) is not None:
            return "again"          # Google drew the widget again and opened a new challenge in a new frame
        if await _shown(bf) is None:
            # The window goes before the tick shows on a pass, so a moment's grace before calling it closed.
            hidden_since = hidden_since or time.monotonic()
            if time.monotonic() - hidden_since > 2.5:
                return "closed"
        else:
            hidden_since = None
            err = await _visible(bf, ".rc-audiochallenge-error-message")
            src = await _attr(bf, "#audio-source", "src")
            if (err and (await bf.locator(".rc-audiochallenge-error-message").first.inner_text()).strip()) or (src and src != old_src):
                return "again"
        if time.monotonic() >= end:
            return "nothing"
        await run.sleep(0.3)


async def _anchor_says(found: Found) -> str:
    """Google's own words under the box after it shut a challenge ("Verification expired…"), if any."""
    try:
        loc = found.frame.locator(".rc-anchor-error-msg").first
        if await loc.count() and await loc.is_visible():
            return (await loc.inner_text()).strip()
    except Exception:
        pass
    return ""


def _brisk(p: Any) -> Any:
    """The profile's own hand, as it moves on a captcha: the same paths and rhythm, quicker. Someone who knows where
    the box is and wants past it reaches, presses and reads faster than when browsing."""
    import dataclasses

    return dataclasses.replace(p, fitts_a=p.fitts_a * 0.65, fitts_b=p.fitts_b * 0.7, react=p.react * 0.7, dwell=p.dwell * 0.75,
                               think=p.think * 0.6)


async def _type_heard(hands: Any, text: str) -> None:
    """Types words just heard: a short phrase in mind goes in faster, and with fewer slips, than the profile's
    typing of ordinary text (its own rhythm, sped up; still a person's, never pasted)."""
    import dataclasses

    p = hands.p
    hands.p = dataclasses.replace(p, wpm=min(120.0, p.wpm * 2.0), typo=p.typo * 0.4, think=p.think * 0.5)
    try:
        await hands.type(text)
    finally:
        hands.p = p


async def _reopened(run: Run, found: Found, seconds: float = 4.0) -> bool:
    """After a challenge closed: did Google open a new one by itself (a few seconds later, maybe in a new frame)?"""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        bf = await bframe(found.frame.page)
        if bf and await _shown(bf) is not None and await _visible(bf, "#rc-imageselect, .rc-audiochallenge"):
            return True
        await run.sleep(0.3)
    return False


def _address(url: str) -> str:
    return (url or "").split("#", 1)[0]


async def _moved_on(run: Run, w: Any, found: Found, start_url: str) -> bool:
    """Did the page itself move on (a new page, or the box's frame gone with the old one), with no captcha asking any
    more once it has loaded? Google's /sorry/ page sends itself the moment the box passes: the box's frame goes with
    the old page, so the tick can't be read and the box can't be pressed again, and that is a pass, not a refusal
    (seen live 2026-12-17 on a cloud browser: the results were loading while the solve was called failed)."""
    page = found.frame.page
    if page.is_closed():
        return False                # a closed tab went nowhere
    if not found.frame.is_detached() and _address(page.url) == _address(start_url):
        return False
    try:
        await run.until(page.wait_for_load_state("load", timeout=20_000), limit=False)
    except Stopped:
        raise
    except Exception:
        pass
    _page, _hands, d = await w.tools()
    return await still_checking(page, d) is None


async def local_recaptcha(run: Run, w: Any, found: Found) -> tuple[bool, str]:
    import speech

    if found.invisible and not found.challenge_open:
        return False, "this is an invisible reCAPTCHA and its challenge isn't open (it opens when the form is sent)"
    starts = 0
    start_url = found.frame.page.url

    async def press_box() -> tuple[bool, str] | None:
        """Presses the box: (True, why) passed, (False, why) failed, None: a challenge is showing."""
        # The box as it is now: Google may have drawn it again in a new frame (and it may still be loading).
        if not await _anchor(found, 6.0) or not await _press(w, run, found.frame, "#recaptcha-anchor"):
            if await _moved_on(run, w, found, start_url):
                return True, "the page moved on"
            return False, "the reCAPTCHA box couldn't be pressed"
        state = await _settle_recaptcha(run, found, 10)
        if state == "passed":
            return True, "the box passed on its own"
        if state == "blocked":
            return False, "Google refused this browser a challenge (\"try again later\"): the IP is likely flagged"
        if state == "nothing":
            if await _moved_on(run, w, found, start_url):
                return True, "the box passed and the page moved on"
            return False, "reCAPTCHA didn't answer the press"
        return None

    if not found.challenge_open:
        run.log("Pressing the reCAPTCHA box.")
        done = await press_box()
        if done:
            return done
    missing = speech.available()
    if missing:
        return False, f"the speech-to-text part ({missing}) isn't in this Masq build"
    loop = asyncio.get_running_loop()
    try:
        if not speech.ready():
            run.log("Downloading the speech model once (about 145 MB)…")
        folder = await run.until(loop.run_in_executor(None, speech.ensure), limit=False)      # Stop ends the wait for it
    except Stopped:
        raise
    except Exception as e:
        return False, f"the speech model isn't ready ({e})"
    clips = reopened = 0
    while clips < AUDIO_ROUNDS:
        bf = await bframe(found.frame.page)
        if not bf or await _shown(bf) is None:
            if found.box and await _anchor(found) and await _attr(found.frame, "#recaptcha-anchor", "aria-checked") == "true":
                return True, "the box passed"
            if await _moved_on(run, w, found, start_url):
                return True, "the page moved on"
            if await _reopened(run, found, 2.0):     # Google is opening a new one by itself
                continue
            # A click outside the challenge closes it (a mis-click, or the page's own doing): the box is pressed
            # again, as a person would, a couple of times at most.
            if not found.box or reopened >= 2:
                return False, "the challenge window went away"
            reopened += 1
            run.log("The challenge window closed (a click outside it closes it); pressing the box again.")
            done = await press_box()
            if done:
                return done
            continue
        if not await _visible(bf, ".rc-audiochallenge") and await _visible(bf, "#recaptcha-audio-button"):
            run.log("Switching to the audio challenge.")
            await _press(w, run, bf, "#recaptcha-audio-button")
        src = None
        end = time.monotonic() + 12
        while time.monotonic() < end:
            if await _visible(bf, ".rc-doscaptcha-header"):
                return False, "Google refused the audio challenge (\"your computer or network may be sending automated queries\"): the IP is likely flagged"
            src = await _attr(bf, "#audio-source", "src")
            if src:
                break
            await run.sleep(0.3)
        if not src:
            return False, "the audio challenge didn't load"
        clips += 1
        try:
            clip = await run.until(asyncio.wait_for(fetch_in_frame(w, bf, src), AUDIO_FETCH), limit=False)
        except Stopped:
            raise
        except Exception as e:      # the clip didn't come, or its window went: the service, if any, can still take over
            return False, f"the audio clip couldn't be fetched ({e.message if isinstance(e, FlowError) else first_line(e)})"
        try:
            text = await run.until(loop.run_in_executor(None, speech.transcribe, clip, folder), limit=False)
        except Stopped:
            raise
        except Exception as e:      # a damaged model or a library error: the service, if any, can still take over
            return False, f"the audio couldn't be heard ({str(e).splitlines()[0] if str(e) else type(e).__name__})"
        answer = speech.as_answer(text)
        if not answer:
            run.log("Heard nothing clear; asking for another clip.")
            await _press(w, run, bf, "#recaptcha-reload-button")
            end = time.monotonic() + 6
            while time.monotonic() < end and await _attr(bf, "#audio-source", "src") == src:
                await run.sleep(0.3)
            continue
        run.log(f"Heard: \u201c{answer}\u201d.")
        if not await _press(w, run, bf, "#audio-response"):
            return False, "the answer box wasn't there"
        _page, hands, _d = await w.tools()
        await _type_heard(hands, answer)
        await w.breathe(hands)
        await _press(w, run, bf, "#recaptcha-verify-button")
        state = await _after_verify(run, w, found, bf, src)
        if state in ("closed", "nothing") and await _moved_on(run, w, found, start_url):
            state = "passed"        # Google took the answer and the page sent itself (its /sorry/ page does)
        if state == "passed":
            return True, f"audio challenge, {clips} clip{'s' if clips > 1 else ''}"
        if state == "blocked":
            return False, "Google refused further challenges from this browser"
        if state == "closed":
            said = await _anchor_says(found)
            if starts >= 1 or not found.box:
                return False, "Google closed the challenge without accepting the answer" + (f" (\u201c{said}\u201d)" if said else "") + \
                    ": it may not trust this browser or its IP"
            starts += 1
            if await _reopened(run, found):
                run.log("Google didn't accept the answer and opened a new challenge.")
                continue
            run.log("Google closed the challenge without accepting the answer" + (f" (\u201c{said}\u201d)" if said else "") + "; pressing the box again.")
            done = await press_box()
            if done:
                return done
            continue
        if state == "nothing":
            return False, "Google didn't answer the Verify press"
        run.log("Google wanted another clip.")
    return False, f"Google kept asking after {AUDIO_ROUNDS} clips"


async def local_turnstile(run: Run, w: Any, found: Found, seconds: float = 25.0) -> tuple[bool, str]:
    page, hands, d = await w.tools()

    async def passed() -> bool:
        if found.interstitial:
            from warmup import challenged
            return not await challenged(page)
        try:
            return bool((await d.call(PAGE_FACTS_JS) or {}).get("tvalue"))
        except Exception:
            return False

    end = time.monotonic() + seconds
    pressed_at = None
    presses = 0
    next_press = time.monotonic() + TURNSTILE_FIRST_PRESS    # many pass by themselves in a second or two
    start_url = page.url
    while time.monotonic() < end:
        if await passed():
            return True, "passed on its own" if pressed_at is None else "passed after a press"
        # A form that sends itself once the widget passes: the token went with the old page (as reCAPTCHA's does).
        if _address(page.url) != _address(start_url) and await _moved_on(run, w, found, start_url):
            return True, "it passed and the page moved on"
        # A press while it is still checking (its spinner) does nothing: it is pressed again a few seconds later.
        if presses < 3 and time.monotonic() >= next_press:
            box = await _shown(found.frame)
            if box:
                await w.pointer(hands, d)
                # The box sits near the widget's left edge, in the middle of its height (its insides can't be read:
                # Cloudflare keeps them in a closed shadow root).
                x = box["x"] + min(30.0, box["width"] * 0.12)
                y = box["y"] + box["height"] / 2
                run.log("Pressing the Turnstile box." if not presses else "It hasn't passed; pressing the Turnstile box again.")
                await hands.click_at(x, y, 22.0)
                await w.breathe(hands)
                pressed_at = time.monotonic()
                presses += 1
                next_press = pressed_at + 5.0
        await run.sleep(0.25)
    return False, "it didn't pass in the browser"


CLEARCOTE_WAIT = 20.0        # seconds Clearcote's own box clicker gets to pass a captcha in a cloud browser


def clearcote_clicks(w: Any) -> bool:
    """A Clearcote cloud browser that clicks "verify you are human" boxes by itself (its solveCheckboxes, on unless
    Masq started the browser with it off). Masq's hands must keep off the box there: on an open reCAPTCHA challenge
    the box still reads "not ticked", so Clearcote clicks it again (up to three times a page), which shuts the
    challenge being answered, and Masq presses it open again, until the captcha expires (seen live 2026-12-17)."""
    profile = getattr(w, "profile", None) or {}
    if profile.get("cloud_provider", "clearcote") != "clearcote":
        return False
    return bool(profile.get("cloud")) and profile.get("box_clicks") is not False


async def clearcote_box(run: Run, w: Any, found: Found, seconds: float | None = None) -> tuple[bool, str]:
    """In a cloud browser whose own clicker is on: nothing is pressed here. Clearcote's click often passes it on its
    own; if it doesn't, or a challenge opens, it is left (for the service, which only puts a token in: no clicks)."""
    page, _hands, d = await w.tools()
    why = ("this cloud browser clicks are-you-human boxes itself (Clearcote's box clicker), which shuts a challenge "
           "while it is being answered, so Masq doesn't press or answer it there. Start a new cloud browser from Masq: "
           "the box clicker is off unless you turn it on")
    run.log("This cloud browser's own box clicker (Clearcote's) is on: letting it press the box, hands off.")
    seconds = CLEARCOTE_WAIT if seconds is None else seconds
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if found.kind == "recaptcha":
            if await _token_in_form(w):
                return True, "Clearcote's click passed it"
            anchor = await _anchor(found)
            if anchor is not None and await _attr(anchor, "#recaptcha-anchor", "aria-checked") == "true":
                return True, "Clearcote's click passed it"
            bf = await bframe(page)
            if bf and await _shown(bf) is not None and await _visible(bf, "#rc-imageselect, .rc-audiochallenge, .rc-doscaptcha-header"):
                return False, "Clearcote's click opened a challenge; " + why
        else:
            if found.interstitial:
                from warmup import challenged
                if not await challenged(page):
                    return True, "it passed (Clearcote's click)"
            else:
                try:
                    if (await d.call(PAGE_FACTS_JS) or {}).get("tvalue"):
                        return True, "it passed (Clearcote's click)"
                except Exception:
                    pass
        await run.sleep(0.4)
    return False, f"it didn't pass in {seconds:g} seconds; " + why


# ---------------------------------------------------------------------------
# Service
# ---------------------------------------------------------------------------

def proxy_fields(proxy: str) -> dict | None:
    """2Captcha's proxy fields for the profile's proxy address, or None if it has none or of a kind they don't take."""
    if not proxy:
        return None
    u = urlparse(proxy if "://" in proxy else f"http://{proxy}")
    kind = {"http": "http", "https": "http", "socks5": "socks5", "socks5h": "socks5", "socks4": "socks4"}.get(u.scheme.lower())
    if not kind or not u.hostname:
        return None
    out = {"proxyType": kind, "proxyAddress": u.hostname, "proxyPort": u.port or (1080 if kind.startswith("socks") else 80)}
    if u.username:
        out.update(proxyLogin=unquote(u.username), proxyPassword=unquote(u.password or ""))
    return out


def task_for(provider: str, found: Found, page_url: str, *, proxy: str = "", user_agent: str = "") -> dict:
    spec = PROVIDERS[provider]
    via = proxy_fields(proxy) if proxy and provider == "2captcha" else None
    if found.kind == "recaptcha":
        base = "enterprise" if found.enterprise else "recaptcha"
        task: dict = {"type": spec[f"{base}_proxy" if via else base], "websiteURL": page_url, "websiteKey": found.sitekey}
        if found.invisible:
            task["isInvisible"] = True
        if found.facts.get("s"):
            if found.enterprise:          # all three take an Enterprise widget's data-s this way (their API pages, read 2026-12-18)
                task["enterprisePayload"] = {"s": found.facts["s"]}
            else:
                task["recaptchaDataSValue"] = found.facts["s"]
        if user_agent and provider == "2captcha":
            task["userAgent"] = user_agent
    elif found.kind == "hcaptcha":
        task = {"type": spec["hcaptcha_proxy" if via else "hcaptcha"], "websiteURL": page_url, "websiteKey": found.sitekey}
        if user_agent and provider == "2captcha":
            task["userAgent"] = user_agent
    else:
        task = {"type": spec["turnstile_proxy" if via else "turnstile"], "websiteURL": page_url, "websiteKey": found.sitekey}
        action, cdata = found.facts.get("action"), found.facts.get("cdata")
        if provider == "capsolver":
            meta = {k: v for k, v in (("action", action), ("cdata", cdata)) if v}
            if meta:
                task["metadata"] = meta
        else:
            if action:
                task["action"] = action
            if cdata:
                task["data" if provider == "2captcha" else "cData"] = cdata
    if via:
        task.update(via)
    return task


class ServiceError(Exception):
    free = False              # True: no task was made, so nothing was paid for


class Unreachable(ServiceError):
    """The service didn't answer (no connection, or a fault on its side): asking again may work."""
    sent = True               # False: the connection was never made, so the service was asked nothing


def _explain(provider: str, reply: dict | None, status: int = 200) -> str:
    name = PROVIDERS[provider]["name"]
    code = to_text((reply or {}).get("errorCode"))
    if status == 401 or code in BAD_KEY:
        return f"{name} didn't accept your key. Check it in Settings → Captcha."
    if code in NO_MONEY:
        return f"Your {name} account is out of money. Add funds on their site."
    if code == "ERROR_CAPTCHA_UNSOLVABLE":
        return f"{name}'s workers couldn't solve this one."
    desc = to_text((reply or {}).get("errorDescription")).strip()
    return f"{name} answered {code or f'HTTP {status}'}" + (f": {desc}" if desc else "") + "."


async def _post(client: Any, provider: str, path: str, body: dict) -> dict:
    try:
        r = await client.post(PROVIDERS[provider]["base"] + path, json=body)
    except Exception as e:
        lost = Unreachable(f"Couldn't reach {PROVIDERS[provider]['name']}: {type(e).__name__}.")
        lost.sent = type(e).__name__ not in ("ConnectError", "ConnectTimeout")
        raise lost from None
    try:
        reply = r.json()
    except ValueError:
        reply = None
    if r.status_code >= 500 and not isinstance(reply, dict):
        raise Unreachable(_explain(provider, None, r.status_code))
    if r.status_code >= 400 or not isinstance(reply, dict) or reply.get("errorId"):
        raise ServiceError(_explain(provider, reply if isinstance(reply, dict) else None, r.status_code))
    return reply


async def service_token(run: Run | None, cfg: dict, task: dict, *, limit: float = SERVICE_LIMIT, client: Any = None) -> str:
    """Sends the task and waits for the token. `run` (when given) lets Stop end the wait."""
    import httpx

    provider, key = cfg.get("provider") or "", to_text(cfg.get("key")).strip()
    if provider not in PROVIDERS:
        raise ServiceError("No captcha service is chosen in Settings → Captcha.")
    own = client is None
    client = client or httpx.AsyncClient(timeout=httpx.Timeout(30.0))
    try:
        try:
            made = await _post(client, provider, "/createTask", {"clientKey": key, "task": task})
            task_id = made.get("taskId")
            if not task_id:
                raise ServiceError(_explain(provider, made))
        except ServiceError as e:
            # Free when the service refused the task or was never reached. An answer lost on the way may have left a
            # task made, and charged: that one stays one of the run's paid solves.
            e.free = not getattr(e, "sent", False)
            raise
        poll = float(cfg.get("poll") or PROVIDERS[provider]["poll"])
        end = time.monotonic() + limit
        while True:
            await (run.sleep(poll) if run else asyncio.sleep(poll))
            try:
                got = await _post(client, provider, "/getTaskResult", {"clientKey": key, "taskId": task_id})
            except Unreachable:           # one lost answer doesn't throw away a solve already paid for
                if time.monotonic() >= end:
                    raise
                continue
            status = got.get("status")
            if status == "ready":
                sol = got.get("solution") or {}
                token = sol.get("gRecaptchaResponse") or sol.get("token")
                if not token:
                    raise ServiceError(f"{PROVIDERS[provider]['name']} said it was done but sent no token.")
                return to_text(token)
            if status == "failed":
                raise ServiceError(_explain(provider, got))
            if time.monotonic() >= end:
                raise ServiceError(f"{PROVIDERS[provider]['name']} hadn't solved it after {limit:g} seconds.")
    finally:
        if own:
            await client.aclose()


async def balance(cfg: dict, *, client: Any = None) -> float:
    """The account's balance in US dollars (Settings' Save checks the key with this; it is free)."""
    import httpx

    provider = cfg.get("provider") or ""
    if provider not in PROVIDERS:
        raise ServiceError("Choose a captcha service.")
    own = client is None
    client = client or httpx.AsyncClient(timeout=httpx.Timeout(20.0))
    try:
        got = await _post(client, provider, "/getBalance", {"clientKey": to_text(cfg.get("key")).strip()})
        return float(got.get("balance") or 0)
    finally:
        if own:
            await client.aclose()


async def inject(w: Any, kind: str, token: str) -> bool:
    """The token into the page and the site's callback called, in the page's world (see the module notes)."""
    page, _hands, d = await w.tools()
    if not d.chromium:
        return bool(await page.evaluate(INJECT_JS, [kind, token]))
    got = await d.cdp.send("Runtime.evaluate", {"expression": f"({INJECT_JS})({json.dumps([kind, token])})", "returnByValue": True})
    if got.get("exceptionDetails"):
        raise FlowError("failed", "The site's captcha callback failed after the token went in.")
    return bool((got.get("result") or {}).get("value"))


# ---------------------------------------------------------------------------
# The step, and the flow setting
# ---------------------------------------------------------------------------

def max_paid(cfg: dict) -> int:
    """Service solves one run may ask for: Settings' number, 0 = none; not set = DEFAULT_MAX_PAID."""
    try:
        return max(0, int(cfg["max_paid"])) if cfg.get("max_paid") not in (None, "") else DEFAULT_MAX_PAID
    except (TypeError, ValueError):
        return DEFAULT_MAX_PAID


async def solve(run: Run, want: str = "auto", method: str = "auto", wait: float = 5.0, found: Found | None = None) -> str:
    """Solves the captcha showing (or that shows within `wait`). Returns how: 'local', 'service' or 'none' (none showed)."""
    from actions import W

    w = W(run)
    if w.leaves_bot_checks:
        raise FlowError("challenge", "Captchas are never solved here.")
    page, _hands, d = await w.tools()
    found = found or await wait_for(run, page, d, want, wait)
    if not found:
        run.log("No captcha showed.")
        return "none"
    cfg = w.captcha or {}
    service = cfg.get("provider") in PROVIDERS and bool(to_text(cfg.get("key")).strip())
    if method == "service" and not service:
        raise FlowError("failed", "This step uses a captcha service, and none is set up. Add one in Settings → Captcha.")
    run.log(f"Solving {found.label}.")
    why: list[str] = []
    if method in ("auto", "local"):
        _page, hands, _d = await w.tools()
        own = hands.p
        hands.p = _brisk(own)
        try:
            if clearcote_clicks(w) and not found.invisible:    # an invisible one has no box for Clearcote to click
                ok, note = await clearcote_box(run, w, found)
            elif found.kind == "hcaptcha":
                ok, note = False, "hCaptcha needs a captcha service (Settings → Captcha)"
            else:
                ok, note = await (local_recaptcha(run, w, found) if found.kind == "recaptcha" else local_turnstile(run, w, found))
        except Stopped:
            raise
        except Exception as e:           # its frame went, or the tab moved, under the hands: the service, if any, can still take over
            ok, note = False, e.message if isinstance(e, FlowError) else first_line(e)
        finally:
            hands.p = own
        if ok:
            run.log(f"Solved {found.label} in the browser ({note}).")
            return "local"
        why.append(f"in the browser: {note}")
        run.log(f"Couldn't solve it in the browser: {note}.", "warn")
    if method in ("auto", "service"):
        if not service:
            why.append("no captcha service is set up in Settings → Captcha to fall back on")
        elif found.interstitial:
            why.append("Cloudflare's full-page check can only pass in the browser itself, not with a service's token")
        elif not found.sitekey:
            why.append("the captcha's site key couldn't be read, so a service can't be asked")
        elif getattr(found.frame, "parent_frame", None) not in (None, page.main_frame):
            # inject() reaches the page's own document only: a token paid for would go nowhere
            why.append("the captcha sits in a frame inside the page, where a service's token can't be put")
        elif w.paid >= max_paid(cfg):
            why.append("paid solves are off (Settings → Captcha)" if not max_paid(cfg) else
                       f"this run already used its {max_paid(cfg)} paid solve{'s' if max_paid(cfg) > 1 else ''} (Settings → Captcha)")
        else:
            name = PROVIDERS[cfg["provider"]]["name"]
            share = cfg.get("share_proxy") and cfg["provider"] == "2captcha"
            run.log(f"Asking {name}" + (" on this profile's proxy" if share else "") + "…")
            ua = ""
            try:
                ua = await page.evaluate("navigator.userAgent") if not d.chromium else (await d.call("() => navigator.userAgent"))
            except Exception:
                pass
            task = task_for(cfg["provider"], found, page.url, proxy=to_text(w.profile.get("proxy")) if share else "", user_agent=ua)
            w.paid += 1
            try:
                token = await service_token(run, cfg, task)
            except ServiceError as e:
                if e.free:
                    w.paid -= 1           # refused before any work (the key, no money, no connection): not one of the run's paid solves
                why.append(str(e))
            else:
                run.keep_secret(token)
                called = await inject(w, found.kind, token)
                run.log(f"Solved {found.label} with {name}" + ("; the site's callback ran." if called else
                        "; the token is in the form (the site has no callback to call, so the form's own button sends it)."))
                return "service"
    raise FlowError("failed", f"Couldn't solve {found.label}: " + "; ".join(why) + ".")


async def do_captcha(run: Run, _step: dict, p: dict) -> None:
    how = await solve(run, p.get("kind") or "auto", p.get("method") or "auto", run.seconds(p.get("wait") or "5"))
    if p.get("into"):
        run.set_var(p["into"], how)


async def still_checking(page: Any, d: Any, check: str | None = None) -> str | None:
    """warmup.challenged, except that a reCAPTCHA or Turnstile already solved (ticked, or its token in the form)
    no longer counts. Anything else it names (hCaptcha, a press-and-hold check, a blocked page) still does."""
    from warmup import challenged

    check = check if check is not None else await challenged(page)
    if not check:
        return None
    if check.endswith("hcaptcha.com"):
        try:     # solved by a solver or by hand: the box stays, its token is in the form
            if await d.call("""() => [...document.querySelectorAll('[name="h-captcha-response"]')].some(e => e.value)"""):
                return None
        except Exception:
            pass
    ours = {urlparse(f.url).netloc for f in page.frames if ANCHOR.search(f.url) or BFRAME.search(f.url) or TURNSTILE_HOST in f.url}
    if check not in ours:
        return check
    found = await find(page, d)
    if found and found.invisible and not found.challenge_open:
        return None     # an invisible reCAPTCHA (or v3's badge) asking nothing now: not a check to stop for
    return check if found else None


# The flow setting "When a bot check shows" (settings.bot_checks), also set mid-run by a "Bot checks from here" step:
#   pause     Pause for me (the default)
#   solve     Try to solve it, then pause: a reCAPTCHA or Turnstile is solved, anything else (or a failed solve) pauses
#   solve_go  Try to solve it, never pause: as solve, but a check left showing is left to the flow's own steps
#   ignore    Ignore it: no solving, no pause; the flow's own steps (an If, a Solve captcha step) deal with it
BOT_CHECKS = ("pause", "solve", "solve_go", "ignore")


def bot_checks(run: Run) -> str:
    """What this run does when a bot check shows (BOT_CHECKS); anything unknown is the default, pause."""
    mode = to_text(run.settings.get("bot_checks") or "pause")
    return mode if mode in BOT_CHECKS else "pause"


async def do_bot_checks(run: Run, _step: dict, p: dict) -> None:
    """Bot checks from here: changes the flow's "When a bot check shows" for the rest of this flow. A flow it runs
    after this goes by it too, unless that flow has its own setting; a step inside a run flow lasts until it ends."""
    mode = to_text(run.value(p.get("mode")) or "ignore").strip()
    if mode not in BOT_CHECKS:
        raise FlowError("value", f"Unknown choice for bot checks: {mode}. It is one of {', '.join(BOT_CHECKS)}.")
    run.settings = {**run.settings, "bot_checks": mode}
    run.log({"pause": "From here a bot check pauses the run for you.",
             "solve": "From here a reCAPTCHA or Turnstile is solved when it shows; anything else pauses for you.",
             "solve_go": "From here a reCAPTCHA or Turnstile is solved when it shows, and the run never pauses for a bot check.",
             "ignore": "From here bot checks are ignored: the run never solves or pauses for one by itself."}[mode])


async def on_bot_check(run: Run, w: Any) -> str | None:
    """Called where a flow meets a bot check (World.landed): 'solved', 'failed' (a solve was tried and didn't
    pass), 'left' (for the flow's own step) or None (nothing was tried).
    - The flow's setting "When a bot check shows" is a "Try to solve it": solve it, local first.
    - Otherwise, when the flow has a Solve captcha step, a captcha widget inside a page is left for that step.
    (Ignore it never gets here: World.landed returns first.)"""
    if w.leaves_bot_checks:
        return None
    page, _hands, d = await w.tools()
    found = await find(page, d)
    if not found or (found.invisible and not found.challenge_open):
        return None
    if bot_checks(run) in ("solve", "solve_go"):
        try:
            await solve(run, found=found)
        except FlowError as e:
            run.log(e.message, "warn")
            return "failed"
        await run.sleep(1.0)
        return "solved"
    if not found.interstitial and has_step(run.flow.get("steps")):
        run.log(f"{found.label} is on the page; the flow's Solve captcha step will deal with it.")
        return "left"
    return None


HANDLERS = {"captcha": do_captcha, "bot_checks": do_bot_checks}


# ---------------------------------------------------------------------------
# Solve captchas while I browse (Settings → Captcha)
# ---------------------------------------------------------------------------

WATCH_EVERY = 0.5                       # seconds between looks at the open tabs (frame addresses only: nothing is asked of a page)
WATCH_BACKOFF = (2.0, 6.0, 15.0, 30.0, 60.0)   # after a failed try on a page: a mis-click is tried again at once
WATCH_TRIES = 6                         # tries on one page address before it is left to the person (said once)
WATCH_ATTEMPT = 300.0                   # seconds one try may take (a service solve is up to SERVICE_LIMIT)
WATCH_FLOW = {"id": "captcha-watch", "name": "Solve captchas while I browse", "steps": [], "settings": {}}


def _has_widget(page: Any) -> bool:
    """A reCAPTCHA box or a Turnstile in the tab, from the frames' addresses alone: nothing is asked of the page."""
    try:
        frames = page.frames
        main = page.main_frame
    except Exception:
        return False
    return any(ANCHOR.search(f.url) or (f is not main and TURNSTILE_HOST in f.url) for f in frames)


class _WatchRun(Run):
    """The run a watcher solves in: it stops the moment the switch goes off or something else takes the browser."""

    watcher: "Watcher"

    def check(self) -> None:
        if self.watcher.cfg is None or self.watcher.busy():
            self.stop_requested = True
        super().check()


class Watcher:
    """"Solve captchas while I browse": in a browser the person opened, every tab is looked at once a second, from
    its frames' addresses only. When a reCAPTCHA v2 box or a Turnstile that still needs solving shows (in any tab, the
    person at the keyboard or not), it is solved as a Solve captcha step would: in the browser first, then the
    captcha service, if one is set up. When a mis-click closes the challenge, or a solved box expires, the box is
    pressed again and solved again.
    - Never in a warm-up's or a flow's launch (runner.py starts it only for a browser the person opened), and it
      waits while a flow, a warm-up, a recording, Sync or a pick is going on in the browser.
    - An invisible reCAPTCHA (and v3's badge) is left alone until its challenge opens.
    - Paid solves: the same limit as a run, counted from when the browser opened."""

    def __init__(self, ctx: Any, profile: dict, state_dir: Any, engine: str, emit: Any, busy: Any = None, persona: Any = None):
        self.ctx, self.profile, self.state_dir, self.engine, self.persona = ctx, profile, state_dir, engine, persona
        self.emit = emit                 # {"event": "captcha", "text", "error"} for the app's notice
        self.busy = busy or (lambda: False)
        self.cfg: dict | None = None     # None: off; {"service": {...} | None}
        self.paid = 0
        self.pages: dict[Any, dict] = {}
        self.task: asyncio.Task | None = None
        self.solving = False
        self.waiting = False
        self.warm: asyncio.Task | None = None

    @property
    def on(self) -> bool:
        return self.cfg is not None

    def set(self, watch: Any) -> dict:
        self.cfg = watch if isinstance(watch, dict) else None
        if self.cfg is not None and (self.task is None or self.task.done()):
            self.task = asyncio.ensure_future(self._loop())
            self.warm = asyncio.ensure_future(self._warm_speech())
        return {"on": self.on}

    async def _warm_speech(self) -> None:
        """Downloads the speech model (once) now, in the background, so the first audio challenge doesn't wait on
        145 MB. It isn't loaded: that takes a tenth of a second at the challenge, and ~320 MB per open profile."""
        import speech

        if speech.available():
            return
        loop = asyncio.get_running_loop()
        try:
            if not speech.ready():
                await loop.run_in_executor(None, speech.ensure)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            self._note(f"the speech model isn't ready yet ({e}); it is tried again at the first audio challenge.")

    def close(self) -> None:
        self.cfg = None
        for t in (self.task, self.warm):
            if t is not None:
                t.cancel()

    async def _loop(self) -> None:
        while self.cfg is not None:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self._note(f"{type(e).__name__}: {e}")
            await asyncio.sleep(WATCH_EVERY)

    def _tell(self, text: str, error: bool = False) -> None:
        name = to_text(self.profile.get("name")) or "This profile"
        try:
            self.emit({"event": "captcha", "text": f"{name}: {text}", "error": error})
        except Exception:
            pass

    def _log(self, e: dict) -> None:
        if e.get("t") == "log" and e.get("message"):   # already without the key (the run's secret)
            self._note(e["message"])

    def _note(self, text: str) -> None:
        """A line in the profile's runner.log, with the time, so a solve that went wrong can be followed."""
        import sys
        print(f"captcha watch {time.strftime('%H:%M:%S')}: {text}", file=sys.stderr, flush=True)

    async def tick(self) -> None:
        if self.cfg is None:
            return
        if self.busy():
            if not self.waiting:
                self.waiting = True
                self._note("waiting: a flow, warm-up, recording, Sync or pick is going on in this browser.")
            return
        self.waiting = False
        try:
            pages = [p for p in self.ctx.pages if not p.is_closed()]
        except Exception:
            return
        for gone in [p for p in self.pages if p not in pages]:
            self.pages.pop(gone, None)
        for page in pages:
            if self.cfg is None or self.busy():
                return
            if not _has_widget(page):
                continue
            st = self.pages.get(page)
            if st is None or st["url"] != page.url:     # a new page in this tab: a fresh count
                st = self.pages[page] = {"url": page.url, "tries": 0, "next": 0.0}
            if st["tries"] >= WATCH_TRIES or time.monotonic() < st["next"]:
                continue
            try:    # one stuck look at a page mustn't stop the watching
                await asyncio.wait_for(self.attempt(page, st), WATCH_ATTEMPT)
            except asyncio.TimeoutError:
                st["tries"] += 1
                st["next"] = time.monotonic() + WATCH_BACKOFF[min(st["tries"], len(WATCH_BACKOFF)) - 1]
                self._note(f"a try took over {WATCH_ATTEMPT:g} seconds and was ended.")

    async def attempt(self, page: Any, st: dict) -> str | None:
        """Solves the captcha in this tab if one needs it: 'local' / 'service', or None (nothing to do, or stopped)."""
        import random

        from actions import World
        from flow import Stopped

        world = World(self.ctx, self.profile, self.state_dir, engine=self.engine, page=page, persona=self.persona, pace="quick")
        world.look_first = False     # the person is the one looking at the page
        service = (self.cfg or {}).get("service") or None
        world.captcha, world.paid = service, self.paid
        run = _WatchRun(WATCH_FLOW, handlers={}, emit=self._log, world=world,
                        secrets=[to_text(service.get("key"))] if service and service.get("key") else [])
        run.watcher = self
        world.run_stopping = lambda: run.stop_requested
        host = urlparse(page.url).hostname or "this page"
        self.solving = True
        try:
            _page, _hands, d = await world.tools()
            found = await asyncio.wait_for(find(page, d), 30)
            if not found or (found.invisible and not found.challenge_open):
                if st["tries"] and not st.get("said_nothing"):
                    st["said_nothing"] = True
                    self._note(f"looked again on {host}: nothing to solve now"
                               + (" (an invisible reCAPTCHA, its challenge not open)." if found else "."))
                return None
            await run.sleep(random.uniform(0.25, 0.6))  # a person's moment to see it; the widget finishes drawing
            found = await find(page, d)
            if not found or (found.invisible and not found.challenge_open):
                return None
            how = await solve(run, found=found)
            if how == "none":
                return None
            st["tries"], st["next"] = 0, time.monotonic() + 3.0
            self._tell(f"solved {found.label} on {host}" + (" with the captcha service." if how == "service" else "."))
            return how
        except Stopped:
            return None             # switched off, or a flow (or warm-up, recording, Sync) took the browser
        except FlowError as e:
            st["tries"] += 1
            st["next"] = time.monotonic() + WATCH_BACKOFF[min(st["tries"], len(WATCH_BACKOFF)) - 1]
            self._note(f"try {st['tries']} of {WATCH_TRIES} failed: {run.redact(e.message)}")
            if st["tries"] >= WATCH_TRIES:
                self._tell(f"gave up on the captcha on {host} after {WATCH_TRIES} tries. {run.redact(e.message)} "
                           "Solve it in the browser; on a new page Masq tries again.", True)
            return None
        except Exception as e:      # the tab closed or moved under the look: a try, with its wait, not a new look every half second
            st["tries"] += 1
            st["next"] = time.monotonic() + WATCH_BACKOFF[min(st["tries"], len(WATCH_BACKOFF)) - 1]
            self._note(f"try {st['tries']} of {WATCH_TRIES} failed: {type(e).__name__}: {run.redact(first_line(e))}")
            return None
        finally:
            self.solving = False
            self.paid = world.paid
            world.stop()            # lets go of the tab's CDP session: nothing of Masq's stays in the page
