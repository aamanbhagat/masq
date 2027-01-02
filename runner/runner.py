"""Masq runner: the only code that drives the browsers (CloakBrowser and the AliasMode engines).

Protocol (JSON lines):
  runner.py launch            stdin line 1: {"profile": {...}, "settings": {...}, "state_dir": str, "cdp": bool}
                              stdout events: ready / closed / error / reply
                              further stdin lines: {"id": n, "cmd": "stop"|"cookies_export"|"cookies_import", ...}
  runner.py oneshot <cmd>     stdin line 1: JSON payload; stdout: one JSON result line
"""
from __future__ import annotations

import asyncio
import encodings.idna  # noqa: F401  (loaded up front: its first lookup from parallel threads fails in the bundled runner)
import json
import math
import os
import re
import shutil
import sys
import time
import warnings
from pathlib import Path
from typing import Any

# Apple's Python 3.9 (which also builds the Mac's bundled runner) has LibreSSL, and urllib3 said so in the log at
# every start. Only that line is silenced, before anything below can import urllib3.
warnings.filterwarnings("ignore", message="urllib3 v2 only supports OpenSSL")

# Development runs read the Camoufox packages that scripts/build-sidecar.sh puts in build/pydeps
# (the bundled runner has them built in).
_PYDEPS = Path(__file__).resolve().parent.parent / "build" / "pydeps"
if _PYDEPS.is_dir():
    sys.path.append(str(_PYDEPS))


def trust_bundled_roots() -> None:
    """Python's own HTTPS (urllib, which the Clearcote SDK uses for its downloads, leases and personas) trusts only the
    system's certificate store. A fresh Windows holds few roots and adds the others only when its own network code
    first needs one, so on a new computer Clearcote's hosts failed with "certificate verify failed" while httpx, which
    brings certifi's roots, worked. Every default context now trusts certifi's roots as well as the system's (so a
    company's own root still counts)."""
    import ssl
    try:
        import certifi
    except ImportError:
        return
    system_only = ssl.create_default_context

    def create_default_context(purpose=ssl.Purpose.SERVER_AUTH, *, cafile=None, capath=None, cadata=None):
        context = system_only(purpose, cafile=cafile, capath=capath, cadata=cadata)
        if purpose == ssl.Purpose.SERVER_AUTH and cafile is None and capath is None and cadata is None:
            context.load_verify_locations(certifi.where())
        return context

    ssl.create_default_context = create_default_context
    ssl._create_default_https_context = create_default_context  # what urlopen() uses when given no context


trust_bundled_roots()

# Updated SDKs (sdkupdate.update) go in front of the bundled ones, before anything imports them.
# The app tells every runner where the engines folder is.
import sdkupdate  # noqa: E402
sdkupdate.activate(os.environ.get("MASQ_ENGINES_DIR"))

# Keep the protocol channel clean: anything printed by libraries goes to stderr.
_PROTO = sys.stdout
sys.stdout = sys.stderr

TAB_SAVE_DELAY = 1.0
MAX_LINE = 256 << 20  # the longest command line read from the core
PREVIEW_INTERVAL = 30.0
# What a profile opens on when it has no start pages and no tabs to restore (rather than a blank tab).
HOME_URL = "https://www.google.com/"
SKIP_URL_PREFIXES = ("about:", "chrome://", "chrome-error://", "devtools://", "chrome-extension://", "moz-extension://", "resource://")


def _readable(v: Any) -> Any:
    """The core skips a whole line holding a NaN or Infinity (JSON has none: they go as null) or half a character (a
    site's own script can cut an emoji in two: the half goes as �)."""
    if isinstance(v, float) and not math.isfinite(v):
        return None
    if isinstance(v, str):
        return v.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    if isinstance(v, dict):
        return {_readable(k): _readable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_readable(x) for x in v]
    return v


def emit(obj: dict) -> bool:
    """Sends one line to the core. False once the core is gone (Masq quit or crashed while this ran): nothing reads the
    pipe any more, so lines are dropped and the runner ends as it always does, when its stdin closes."""
    global _PROTO
    if _PROTO is None:
        return False
    try:
        line = json.dumps(obj, allow_nan=False)
        fine = "\\ud" not in line  # an emoji is written as two of these; one alone is half of it
    except ValueError:  # a NaN or Infinity somewhere in it
        fine = False
    if not fine:
        line = json.dumps(_readable(obj), allow_nan=False)
    try:
        _PROTO.write(line + "\n")
        _PROTO.flush()
    except OSError:  # a closed pipe (Windows reports it as "Invalid argument")
        gone, _PROTO = _PROTO, None
        # What it still holds is written again when Python ends, which would fail (and say so) once more.
        os.dup2(os.open(os.devnull, os.O_WRONLY), gone.fileno())
        return False
    return True


def opening(message: str) -> None:
    """How far a launch is. With the core gone there is nobody to open the browser for, so the launch ends here."""
    if not emit({"event": "progress", "message": message}):
        raise ConnectionError("Masq closed while the browser was starting")


# The password runs to the last @ before the host: one may have an @ in it, and its tail must not be left showing.
# It may hold a / too, when the host after it has a port (a proxy always has): without one, a / ends it, so an
# address with an @ in its path (https://example.com:8080/@name) isn't taken for a login.
_LOGIN_IN_URL = re.compile(r"(?i)\b([a-z][a-z0-9+.-]*://)[^\s/@:]+:(?:[^\s'\"]*@(?=[\w.-]+:\d)|[^\s/]*@)")
# A proxy written without a scheme (`user:pass@host:port`), which Masq accepts too.
# (Never a scheme's "//": that is an address, which the line above has dealt with.)
_LOGIN_BARE = re.compile(r"(?<![\w/@:.-])[^\s/@:'\"(]+:(?!//)[^\s'\"]*@(?=[\w.-]+:\d+)")
# Clearcote's engine is given a proxy's login in a switch of its own.
_LOGIN_SWITCH = re.compile(r"(--(?:socks5-credentials|proxy-auth)=)[^\s'\"]+")


def redact(text: str) -> str:
    """A proxy's login must never reach the app (an error shown to the person, a warm-up's log): browsers and
    Playwright repeat the command line, proxy address and all, in their launch errors."""
    return _LOGIN_SWITCH.sub(r"\1•••", _LOGIN_BARE.sub("•••@", _LOGIN_IN_URL.sub(r"\1•••@", text)))


def plain(e: BaseException) -> str:
    """An error as the person reads it. Run from source, the runner uses whatever `python3` is (or Settings names), and
    one without the packages only said "No module named 'httpx'". (The bundled runner has them all.)"""
    text = redact(str(e))
    gone = re.search(r"No module named '([^'.]+)", text)
    if gone and not getattr(sys, "frozen", False):
        return (f"Masq runs from source here, and the Python it uses ({sys.executable}) doesn't have the package {gone.group(1)}. "
                "Run scripts/build-sidecar.sh --deps with that Python, or set one that has the packages in Settings → Browsers → Python interpreter.")
    return text


def redact_errors(d: dict) -> dict:
    """A flow's event or result with its error texts redacted (the data a flow made is left as it is)."""
    out = dict(d)
    for key in ("error", "message"):
        v = out.get(key)
        if isinstance(v, str):
            out[key] = redact(v)
        elif isinstance(v, dict) and isinstance(v.get("message"), str):
            out[key] = {**v, "message": redact(v["message"])}
    return out


# ---------------------------------------------------------------------------
# Profile -> cloakbrowser launch options
# ---------------------------------------------------------------------------

def build_launch(profile: dict, settings: dict, *, headless: bool = False, cdp: bool = False) -> tuple[dict, list[str]]:
    """Map a stored profile to (kwargs, args) for launch_persistent_context."""
    import engines

    args = [f"--fingerprint={int(profile['fingerprint_seed'])}"]
    if profile.get("screen_w") and profile.get("screen_h"):
        sw, sh = int(profile["screen_w"]), int(profile["screen_h"])
        # The wrapper maximizes the window unless it is given one, and maximized it fills the real display, not
        # the claimed screen (a 4K Mac made a 3840-wide page on a 1920 screen).
        args += [f"--fingerprint-screen-width={sw}", f"--fingerprint-screen-height={sh}", *engines.window_args(sw, sh)]
    if profile.get("gpu_mode") == "custom":
        if profile.get("gpu_vendor"):
            args.append(f"--fingerprint-gpu-vendor={profile['gpu_vendor']}")
        if profile.get("gpu_renderer"):
            args.append(f"--fingerprint-gpu-renderer={profile['gpu_renderer']}")
    if profile.get("allow_3p_cookies"):
        args.append("--fingerprint-allow-3p-cookies")
    if profile.get("transparent_proxy"):
        args.append("--fingerprint-transparent-proxy")
    if profile.get("portable_cookies"):
        args.append("--fingerprint-portable-cookies")
    if profile.get("search_engine"):
        args.append(f"--fingerprint-search-engine={profile['search_engine']}")
    args += [a for a in profile.get("launch_args") or [] if a.strip()]
    pw_features = engines.playwright_disabled_features()
    if pw_features is not None:
        # This engine runs with Playwright's own list, so the one switch keeps all of it. If the list can't be
        # read the launch stays as it was: Chromium then copies itself at start (see NO_CODE_SIGN_CLONE).
        args = engines.merge_disable_features(args, *pw_features, engines.NO_CODE_SIGN_CLONE)
    args.append(engines.NO_RESTORE_BUBBLE)
    if cdp:
        args.append("--remote-debugging-port=0")
    if engines.no_sandbox() and "--no-sandbox" not in args:
        args.append("--no-sandbox")

    proxy = (profile.get("proxy") or "").strip() or None
    kwargs: dict[str, Any] = {
        "headless": headless,
        "proxy": proxy,
        "humanize": bool(profile.get("humanize")),
        "human_preset": profile.get("human_preset") or "default",
    }
    if profile.get("geoip"):
        kwargs["geoip"] = True
    else:
        if profile.get("timezone"):
            kwargs["timezone"] = profile["timezone"]
        if profile.get("locale"):
            kwargs["locale"] = profile["locale"]
    exts = [e for e in profile.get("extension_paths") or [] if e.strip()]
    if exts:
        kwargs["extension_paths"] = exts
    if settings.get("license_key"):
        kwargs["license_key"] = settings["license_key"]
    if settings.get("release_channel"):
        kwargs["release_channel"] = settings["release_channel"]
    return kwargs, args


def engine_of(profile: dict) -> str:
    return profile.get("engine") or "cloak"


def validate_profile(profile: dict) -> None:
    if engine_of(profile) == "cloak" and profile.get("transparent_proxy"):
        proxy = (profile.get("proxy") or "").strip()
        if not proxy.startswith("http://") or "@" not in proxy:
            raise ValueError("Transparent proxy connection requires an http:// proxy with a username and password.")


# ---------------------------------------------------------------------------
# Cookies
# ---------------------------------------------------------------------------

MAX_COOKIE_AGE = 400 * 86400
_SAMESITE = {"strict": "Strict", "lax": "Lax", "none": "None", "no_restriction": "None"}


def _norm_cookie(c: dict) -> dict | None:
    name, domain = c.get("name"), c.get("domain") or c.get("host")
    if not name or not domain:
        return None
    out: dict[str, Any] = {
        "name": str(name),
        "value": str(c.get("value", "")),
        "domain": str(domain),
        "path": str(c.get("path") or "/"),
        "httpOnly": bool(c.get("httpOnly", False)),
        "secure": bool(c.get("secure", False)),
    }
    expires = c.get("expires", c.get("expirationDate"))
    try:
        when = float(expires) if expires not in (None, "") and not isinstance(expires, bool) else -1.0
    except (TypeError, ValueError):
        when = -1.0      # a date written some other way: kept for this browser session rather than failing the import
    if c.get("session") or not when > 0:
        # Some exporters write a session cookie's expiry as 0, as cookies.txt does: taken as a time, it was one long
        # past, and the browser dropped the cookie the moment it went in.
        out["expires"] = -1
    else:
        # Browsers keep a cookie 400 days at most: Chromium shortens a longer one, Firefox drops it.
        out["expires"] = min(when, time.time() + MAX_COOKIE_AGE)
    same =_SAMESITE.get(str(c.get("sameSite", "")).lower())
    if same == "None" and not out["secure"]:
        same = "Lax"  # Chromium rejects SameSite=None without Secure
    if same:
        out["sameSite"] = same
    return out


def parse_cookies(data: str) -> list[dict]:
    """Accept Playwright/EditThisCookie JSON or Netscape cookies.txt."""
    text = data.strip()
    if text.startswith("[") or text.startswith("{"):
        raw = json.loads(text)
        if isinstance(raw, dict):
            raw = raw.get("cookies", [])
        cookies = [_norm_cookie(c) for c in raw if isinstance(c, dict)]
        return [c for c in cookies if c]
    cookies = []
    for line in text.splitlines():
        http_only = line.startswith("#HttpOnly_")
        if http_only:
            line = line[len("#HttpOnly_"):]
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) < 7:
            continue
        domain, _flag, path, secure, expiry, name, value = parts[:7]
        exp = int(expiry) if expiry.strip().lstrip("-").isdigit() else 0
        cookies.append(_norm_cookie({
            "domain": domain, "path": path, "secure": secure.upper() == "TRUE",
            "expires": exp if exp > 0 else -1, "name": name, "value": value, "httpOnly": http_only,
        }))
    return [c for c in cookies if c]


def format_cookies(cookies: list[dict], fmt: str) -> str:
    if fmt == "json":
        return json.dumps(cookies, indent=2)
    lines = ["# Netscape HTTP Cookie File"]
    for c in cookies:
        domain = c["domain"]
        prefix = "#HttpOnly_" if c.get("httpOnly") else ""
        expires = int(c["expires"]) if c.get("expires", -1) and c.get("expires", -1) > 0 else 0
        lines.append("\t".join([
            prefix + domain, "TRUE" if domain.startswith(".") else "FALSE", c.get("path", "/"),
            "TRUE" if c.get("secure") else "FALSE", str(expires), c["name"], c["value"],
        ]))
    return "\n".join(lines) + "\n"


# Cookies a backup carried from another computer, waiting in the profile's state folder (the core writes this name).
CARRIED_COOKIES = "carried-cookies.json"


async def put_carried_cookies(ctx: Any, state_dir: Path) -> None:
    """Puts in the cookies a backup carried, then deletes their file. They came out of a browser that locked them with
    the other computer's key; this browser locks them again with this one's. The file must never stop the profile
    from opening at every launch: one that can't be read is set aside under another name, and when the browser
    refuses a cookie (it takes all or none) the others go in one at a time."""
    carried = state_dir / CARRIED_COOKIES
    if not carried.is_file():
        return
    try:
        cookies = parse_cookies(carried.read_text(encoding="utf-8"))
    except (ValueError, OSError) as e:
        print(f"carried cookies couldn't be read: {type(e).__name__}", file=sys.stderr)
        carried.replace(state_dir / (CARRIED_COOKIES + ".unread"))
        return
    if cookies:
        try:
            await ctx.add_cookies(cookies)
        except Exception:
            refused = 0
            for c in cookies:
                try:
                    await ctx.add_cookies([c])
                except Exception:
                    refused += 1
            if refused == len(cookies):
                raise  # none went in: the browser itself is in trouble, and the cookies wait for the next launch
            print(f"{refused} of {len(cookies)} carried cookies were refused by the browser", file=sys.stderr)
    carried.unlink()


async def cookies_command(ctx: Any, msg: dict) -> Any:
    if msg["cmd"] == "cookies_export":
        return format_cookies(await ctx.cookies(), msg.get("format", "json"))
    cookies = parse_cookies(msg.get("data", ""))
    if cookies:
        await ctx.add_cookies(cookies)
    return {"imported": len(cookies)}


# ---------------------------------------------------------------------------
# Launch mode
# ---------------------------------------------------------------------------

def _atomic_write(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def read_cdp(udd: str, timeout: float = 15.0) -> dict | None:
    path = Path(udd) / "DevToolsActivePort"
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            lines = path.read_text().split()
            if len(lines) >= 2:
                return {"cdp_http": f"http://127.0.0.1:{lines[0]}", "cdp_ws": f"ws://127.0.0.1:{lines[0]}{lines[1]}"}
        except FileNotFoundError:
            pass
        time.sleep(0.2)
    return None


class Session:
    def __init__(self, ctx: Any, profile: dict, state_dir: Path):
        self.ctx = ctx
        self.profile = profile
        self.state_dir = state_dir
        self.tabs_file = state_dir / "tabs.json"
        self.preview_file = state_dir / "preview.jpg"
        self.closing = False
        self.done = asyncio.Event()
        self._save_handle: asyncio.TimerHandle | None = None
        # The largest this window may be made (Arrange Windows), from the screen the profile claims.
        self.window_limit: tuple[int, int] | None = None
        self.opened_by_person = False
        self.captcha_watch: dict | None = None
        # How it was launched (run_launch), so a flow can open it again with a new seed or proxy (reopen).
        self.launch: dict = {}
        self.reopening = False
        self.broken = False                 # a reopen failed: no browser is left, and the runner ends after the flow
        self.asks: dict[int, asyncio.Future] = {}
        self._asked = 0
        self.meter: Any = None              # meter.DataMeter attached to self.ctx
        self.passkeys: Any = None           # passkeys.PasskeyBridge attached to self.ctx

    async def ask(self, what: str, payload: dict, timeout: float = 600) -> dict:
        """Asks Masq's core something (an `ask` event) and waits for its answer, which comes in as an `answer` line."""
        self._asked += 1
        n = self._asked
        fut = asyncio.get_running_loop().create_future()
        self.asks[n] = fut
        emit({"event": "ask", "id": n, "what": what, **payload})
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            raise RuntimeError("Masq didn't answer in time.") from None
        finally:
            self.asks.pop(n, None)

    def answered(self, msg: dict) -> None:
        fut = self.asks.get(msg.get("id"))
        if fut is None or fut.done():
            return
        if msg.get("ok"):
            fut.set_result(msg.get("data") or {})
        else:
            fut.set_exception(RuntimeError(str(msg.get("error") or "Masq refused.")))

    async def reopen(self, profile: dict, before_open: Callable[[], Awaitable[dict | None]] | None = None, *, save_tabs: bool = True) -> Any:
        """Closes the browser and opens it again with `profile` (a new fingerprint seed or proxy), in this same runner,
        so a flow going on keeps its place. A proxy that doesn't answer is found before the old browser closes.
        When `before_open` is given, it runs while the browser is closed (for example to clear profile data), and if it
        returns a dict containing `profile`, that updated profile is used to relaunch."""
        cfg = self.launch.get("cfg") or {}
        profile = for_launch(cfg, profile)
        validate_profile(profile)
        proxy = (profile.get("proxy") or "").strip()
        if proxy:
            await asyncio.get_running_loop().run_in_executor(None, check_proxy_reachable, proxy)
        self.reopening = True
        self.closing = True                 # its tabs closing must not stop the session or save an empty tab list
        try:
            if self.meter is not None:
                await self.meter.detach()
            if self.passkeys is not None:
                await self.passkeys.detach()
            try:
                if save_tabs:
                    self.save_tabs_now()
                await self.ctx.close()
            except Exception:
                pass
            udd = profile["user_data_dir"]
            stale = Path(udd) / "DevToolsActivePort"
            if stale.exists():
                stale.unlink()
            if before_open is not None:
                try:
                    got = await before_open()
                except Exception:
                    self.broken = True
                    raise
                if isinstance(got, dict) and isinstance(got.get("profile"), dict):
                    profile = for_launch(cfg, got["profile"])
                    validate_profile(profile)
                    udd = profile["user_data_dir"]
                    stale = Path(udd) / "DevToolsActivePort"
                    if stale.exists():
                        stale.unlink()
            self.profile = profile
            if engine_of(profile) == "clearcote":
                # Clearcote's free tier enforces one active browser and needs a brief beat to release the seat after close.
                await asyncio.sleep(1.0)
            import focus
            front = focus.front_app()
            ctx = None
            for attempt in range(4):
                try:
                    ctx = await open_context(profile, self.launch.get("settings") or {}, cfg, self.state_dir, cdp=self.launch.get("cdp", False),
                                             progress=opening)
                    break
                except Exception as e:
                    msg = str(e).lower()
                    if attempt < 3 and "already running" in msg and engine_of(profile) == "clearcote":
                        await asyncio.sleep(2.0 + attempt)
                        continue
                    self.broken = True
                    raise
            if front:
                focus.hand_back(front)
            self.ctx = ctx
            if self.meter is not None:
                self.meter.engine = engine_of(profile)
                self.meter.block_media = bool(profile.get("data_saver"))
                await self.meter.attach(ctx)
            if self.passkeys is not None:
                self.passkeys.engine = engine_of(profile)
                self.passkeys.enabled = bool(profile.get("passkeys"))
                await self.passkeys.attach(ctx)
            ctx.on("close", self.on_close)
            ctx.on("page", self.track)
            for page in ctx.pages:
                self.track(page)
            if not ctx.pages:
                await ctx.new_page()
            if engine_of(profile) != "aliasmode-firefox":
                import arrange
                opened = await arrange.size_now(ctx) if engine_of(profile) == "clearcote" else None
                self.window_limit = arrange.limit_for(profile, engine_of(profile), opened)
            endpoint = await asyncio.get_running_loop().run_in_executor(None, read_cdp, udd) if self.launch.get("cdp") else None
            emit({"event": "ready", **(endpoint or {})})
            return ctx
        finally:
            self.reopening = False
            self.closing = self.broken

    async def close_and_clear(self, clear_fn: Callable[[], Awaitable[dict | None]], *, save_tabs: bool = False) -> dict | None:
        """Closes the browser, runs `clear_fn` while its files are unlocked, and marks the session closed."""
        self.closing = True
        self.broken = True
        if self.meter is not None:
            await self.meter.detach()
        try:
            if save_tabs:
                self.save_tabs_now()
            await self.ctx.close()
        except Exception:
            pass
        udd = self.profile.get("user_data_dir")
        if udd:
            stale = Path(udd) / "DevToolsActivePort"
            if stale.exists():
                stale.unlink()
        return await clear_fn()

    def save_tabs_now(self) -> None:
        if self._save_handle:
            self._save_handle.cancel()
        self.save_tabs()

    def on_close(self, _ctx: Any = None) -> None:
        if not self.reopening:
            self.done.set()

    def track(self, page: Any) -> None:
        page.on("framenavigated", lambda frame: frame == page.main_frame and self.schedule_save())
        page.on("close", lambda _p: self.on_page_close())

    def on_page_close(self) -> None:
        if self.closing:
            return
        if not self.ctx.pages:
            # macOS keeps the app alive with no windows; closing the last tab stops the profile.
            asyncio.ensure_future(self.stop())
            return
        self.schedule_save()

    def schedule_save(self) -> None:
        if not self.profile.get("restore_tabs") or self.closing:
            return
        if self._save_handle:
            self._save_handle.cancel()
        self._save_handle = asyncio.get_event_loop().call_later(TAB_SAVE_DELAY, self.save_tabs)

    def save_tabs(self) -> None:
        if self.closing and not self.reopening:
            return
        urls = [p.url for p in self.ctx.pages if p.url and not p.url.startswith(SKIP_URL_PREFIXES)]
        if urls:
            _atomic_write(self.tabs_file, json.dumps(urls).encode())

    def initial_urls(self) -> list[str]:
        if self.profile.get("restore_tabs") and self.tabs_file.exists():
            try:
                urls = json.loads(self.tabs_file.read_text())
                if urls:
                    return urls
            except (ValueError, OSError):
                pass
        return [u for u in self.profile.get("start_urls") or [] if u.strip()] or [HOME_URL]

    async def open_initial(self) -> None:
        urls = self.initial_urls()
        pages = []
        for i in range(len(urls)):  # tabs made in order, so they keep it
            pages.append(self.ctx.pages[0] if i == 0 and self.ctx.pages else await self.ctx.new_page())

        async def load(page: Any, url: str) -> None:
            try:
                await page.goto(url, wait_until="commit", timeout=30000)
            except Exception as e:  # a dead start URL must not abort the launch
                print(f"start url failed: {url}: {e}", file=sys.stderr)
        # Side by side, so ten slow tabs take as long as one, not ten times as long.
        await asyncio.gather(*(load(p, u) for p, u in zip(pages, urls)))

    async def capture_preview(self) -> None:
        pages = [p for p in self.ctx.pages if not p.is_closed()]
        if not pages:
            return
        try:
            data = await pages[-1].screenshot(type="jpeg", quality=60, timeout=5000)
            _atomic_write(self.preview_file, data)
        except Exception as e:
            print(f"preview failed: {e}", file=sys.stderr)

    async def preview_loop(self) -> None:
        while not self.done.is_set():
            await asyncio.sleep(PREVIEW_INTERVAL)
            if not self.closing:
                await self.capture_preview()

    async def traffic_loop(self) -> None:
        while not self.done.is_set():
            await asyncio.sleep(10)
            if self.meter is not None and not self.closing:
                self.meter.flush()

    async def stop(self) -> None:
        if self.closing:
            return
        if self._save_handle:
            self._save_handle.cancel()
        try:
            self.save_tabs()
        except Exception as e:  # a full disk, a page gone this instant: the browser is closed all the same
            print(f"tabs not saved: {e}", file=sys.stderr)
        if self.profile.get("capture_preview"):
            await self.capture_preview()
        self.closing = True
        if self.meter is not None:
            await self.meter.detach()
        try:
            await self.ctx.close()
        except Exception:
            pass
        self.done.set()


class PhoneSession:
    """A runner for flows on one phone (Mobilerun). No browser of its own: the phone's Chrome is reached only for a
    flow with browser steps, and let go of again (Chrome stays on the phone) when the runner stops."""

    def __init__(self, phone: Any, profile: dict, state_dir: Path):
        self.phone, self.profile, self.state_dir = phone, profile, state_dir
        self.ctx: Any = None
        self._pw: Any = None
        self._browser: Any = None
        self.closing = False
        self.done = asyncio.Event()
        self.window_limit = None

    async def browser_for(self, flow: dict, flows: dict) -> None:
        """Connects to the phone's Chrome if this flow has browser steps and it isn't connected yet. An iPhone has no
        Chrome to reach: its browser steps fail one by one, saying so."""
        import phone as phonelib
        from flow import CORE

        if self.ctx is not None or self.phone.ios or not phonelib.needs_browser(flow, flows, set(CORE)):
            return
        self._pw, self._browser, self.ctx = await phonelib.connect_browser(self.phone)

    async def stop(self) -> None:
        if self.closing:
            return
        self.closing = True
        for close in (lambda: self._browser.close(), lambda: self._pw.stop(), lambda: self.phone.close()):
            try:
                await asyncio.wait_for(close(), 10)
            except Exception:
                pass
        self.done.set()


async def run_phone(cfg: dict) -> None:
    """A runner for flows on a phone: `{phone: {id, name, platform}, key, base?, state_dir}`."""
    import phone as phonelib

    info = cfg.get("phone") or {}
    pid = str(info.get("id") or "")
    if not pid or not cfg.get("key"):
        raise RuntimeError("No phone or Mobilerun key was given.")
    state_dir = Path(cfg["state_dir"])
    state_dir.mkdir(parents=True, exist_ok=True)
    device = phonelib.Phone(pid, str(info.get("platform") or "android"), str(info.get("name") or ""), str(cfg["key"]),
                            str(cfg.get("base") or phonelib.API_BASE))
    # What a flow sees as {{ profile }}, and what its browser steps go by: the phone's Chrome is Chromium.
    profile = {"id": f"phone:{pid}", "name": device.name or "Phone", "engine": "aliasmode-chromium", "tags": [], "notes": "", "proxy": ""}
    session = PhoneSession(device, profile, state_dir)
    emit({"event": "ready"})
    reader = asyncio.ensure_future(read_stdin_lines(session))
    await session.done.wait()
    reader.cancel()


class CloudSession:
    """A runner for flows on one Clearcote cloud browser. Masq's core holds the browser's one connection and relays
    this runner's CDP through it (`endpoint`, a local address), so the browser goes on when the runner stops."""

    def __init__(self, profile: dict, state_dir: Path):
        self.profile, self.state_dir = profile, state_dir
        self.ctx: Any = None
        self._pw: Any = None
        self._browser: Any = None
        self.closing = False
        self.done = asyncio.Event()
        self.window_limit = None

    async def connect(self, endpoint: str) -> None:
        from playwright.async_api import async_playwright

        self._pw = await async_playwright().start()
        try:
            self._browser = await self._pw.chromium.connect_over_cdp(endpoint, timeout=60_000)
        except Exception as e:
            await self._pw.stop()
            from flow import first_line
            raise RuntimeError(f"Couldn't reach the cloud browser: {first_line(e)}") from None
        # Its own window: the tabs the person sees on the live screen. A flow runs in the one in front.
        self.ctx = self._browser.contexts[0] if self._browser.contexts else await self._browser.new_context()
        self._browser.on("disconnected", lambda *_: self.done.set())

    async def stop(self) -> None:
        if self.closing:
            return
        self.closing = True
        # Over a CDP connection close() only lets go: the browser is the core's to end.
        for close in (lambda: self._browser.close(), lambda: self._pw.stop()):
            try:
                await asyncio.wait_for(close(), 10)
            except Exception:
                pass
        self.done.set()


async def run_cloud(cfg: dict) -> None:
    """A runner for flows on a cloud browser: `{endpoint, id, name?, state_dir}`."""
    endpoint = str(cfg.get("endpoint") or "")
    if not endpoint.startswith("ws://127.0.0.1:"):
        raise RuntimeError("No connection to the cloud browser was given.")
    state_dir = Path(cfg["state_dir"])
    state_dir.mkdir(parents=True, exist_ok=True)
    # What a flow sees as {{ profile }}. Its browser steps go by Chromium, which Clearcote and Bright Data both are.
    # `box_clicks`: Clearcote clicks "verify you are human" boxes there by itself (None: not known, Clearcote's default
    # is on). Solve captcha keeps its hands off those boxes then (captcha.clearcote_clicks).
    provider = str(cfg.get("provider") or "clearcote")
    profile = {"id": str(cfg.get("id") or "cloud"), "name": str(cfg.get("name") or "Cloud browser"), "engine": provider,
               "tags": [], "notes": "", "proxy": "", "cloud": True, "cloud_provider": provider,
               "box_clicks": False if provider != "clearcote" else cfg.get("box_clicks")}
    session = CloudSession(profile, state_dir)
    await session.connect(endpoint)
    emit({"event": "ready"})
    reader = asyncio.ensure_future(read_stdin_lines(session))
    await session.done.wait()
    reader.cancel()


async def stdin_reader() -> asyncio.StreamReader:
    """The manager's commands as they arrive on stdin, for `readline()`."""
    loop = asyncio.get_running_loop()
    # A command can be large: a cookie file to import, a flow with pictures in it.
    reader = asyncio.StreamReader(limit=MAX_LINE)
    if sys.platform != "win32":
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
        return reader

    # Windows' event loop can only watch a pipe opened for it (overlapped), which the one a program is started with
    # is not: asked to, it fails, and no command would ever be read. So a thread reads it and hands the lines over.
    def pump() -> None:
        try:
            while True:
                line = sys.stdin.buffer.readline()
                if not line:
                    break
                loop.call_soon_threadsafe(reader.feed_data, line)
        except (OSError, ValueError, RuntimeError):     # stdin closed under the read, or the loop has ended
            pass
        try:
            loop.call_soon_threadsafe(reader.feed_eof)  # the manager went away
        except RuntimeError:
            pass  # the loop has ended already

    import threading
    threading.Thread(target=pump, name="stdin", daemon=True).start()
    return reader


async def read_stdin_lines(session: Session) -> None:
    reader = await stdin_reader()
    background: set[asyncio.Task] = set()
    sync: dict[str, Any] = {}  # "leader": sync.Leader, "follower": sync.Follower
    flows: dict[str, Any] = {}  # run id -> flow.Run, while it runs
    # Runs told to stop before they had started here (the stop overtook the run being set up): they stop at once.
    early_stops: set[str] = set()
    warmups: set[asyncio.Task] = set()

    def busy() -> bool:
        """Something else drives this browser now: Solve captchas while I browse waits."""
        rec = sync.get("recorder")
        pick = sync.get("pick")
        return bool(flows or warmups or "leader" in sync or "follower" in sync or (rec is not None and rec.on)
                    or (pick is not None and not pick.done()))

    watcher = None
    if getattr(session, "opened_by_person", False):
        import captcha
        watcher = captcha.Watcher(session.ctx, session.profile, session.state_dir, engine_of(session.profile), emit, busy)
        watcher.set(getattr(session, "captcha_watch", None))

    def spawn(coro: Any) -> None:
        task = asyncio.ensure_future(coro)
        background.add(task)
        task.add_done_callback(background.discard)

    async def reply(rid: Any, coro: Any) -> None:
        try:
            emit({"event": "reply", "id": rid, "ok": True, "data": await coro})
        except asyncio.CancelledError:
            emit({"event": "reply", "id": rid, "ok": False, "error": "cancelled"})
        except Exception as e:
            emit({"event": "reply", "id": rid, "ok": False, "error": redact(str(e))})

    async def called_off(coro: Any) -> Any:
        """A pick the person called off answers null, as one they let run out does."""
        try:
            return await coro
        except asyncio.CancelledError:
            return None

    async def shutdown() -> None:
        if watcher is not None:
            watcher.close()
        for t in background:  # a warm-up in progress stops with the browser
            t.cancel()
        if "follower" in sync:
            sync.pop("follower").close()
        if "leader" in sync:
            await sync.pop("leader").stop()
        if "recorder" in sync:
            await sync.pop("recorder").stop()
        await session.stop()

    async def sync_capture(on: bool) -> Any:
        import sync as syncmod
        if on:
            leader = sync.setdefault("leader", syncmod.leader(session.ctx, emit))
            return await leader.start()
        if "leader" in sync:
            await sync.pop("leader").stop()
        return None

    def follower() -> Any:
        import sync as syncmod
        if "follower" not in sync:          # made once: each one starts a task of its own
            sync["follower"] = syncmod.follower(session.ctx)
        return sync["follower"]

    async def flow_run(msg: dict) -> dict:
        """Runs a flow in this browser. Steps and the log stream out as `flow` events; the reply is the result."""
        import actions
        import meter as meterlib

        run_id = str(msg.get("run_id") or "")
        flow_def = msg.get("flow") or {}
        flow_data_saver = bool((flow_def.get("settings") or {}).get("data_saver"))
        device = getattr(session, "phone", None)
        if device is not None:
            await session.browser_for(flow_def, msg.get("flows") or {})
        active_meter = getattr(session, "meter", None)
        temp_meter = None
        if active_meter is None and session.ctx is not None:
            temp_meter = meterlib.DataMeter(engine_of(session.profile), emit=None,
                                            block_media=bool(session.profile.get("data_saver")))
            await temp_meter.attach(session.ctx)
            active_meter = temp_meter
        start_mark = active_meter.mark() if active_meter is not None else (0, 0)
        if active_meter is not None and flow_data_saver:
            await active_meter.push_flow_block()
        # In the tab in front, even on a profile someone has open: a run never opens a tab of its own.
        run, world = await actions.run_flow(session.ctx, session.profile, session.state_dir, engine_of(session.profile), msg,
                                            lambda e: emit({"event": "flow", "run": run_id, **redact_errors(e)}), phone=device,
                                            out=emit)
        if isinstance(session, Session):
            # A profile's own browser: a step may change the profile (identity.py) and open the browser again.
            async def reopener(profile: dict, before_open: Any = None, *, save_tabs: bool = True) -> Any:
                ctx = await session.reopen(profile, before_open=before_open, save_tabs=save_tabs)
                if watcher is not None:
                    watcher.ctx, watcher.profile = ctx, session.profile     # its new proxy, not the one it had
                return ctx
            world.ask, world.reopener, world.closer = session.ask, reopener, session.close_and_clear
        flows[run_id] = run
        if run_id in early_stops:
            early_stops.discard(run_id)
            run.control("stop")

        async def report_run_traffic() -> None:
            while active_meter is not None and run_id in flows:
                await asyncio.sleep(5)
                if run_id in flows:
                    rb, rblk = active_meter.since(start_mark)
                    emit({"event": "flow", "run": run_id, "t": "traffic", "bytes": rb, "blocked": rblk})

        traffic_task = asyncio.ensure_future(report_run_traffic()) if active_meter is not None else None
        try:
            result = await run.run()
            if active_meter is not None:
                rb, rblk = active_meter.since(start_mark)
                result["traffic_bytes"] = rb
                result["traffic_blocked"] = rblk
            if result["status"] == "failed":
                try:  # what the page looked like when it failed
                    shots = session.state_dir / "runs"
                    shots.mkdir(parents=True, exist_ok=True)
                    shot = shots / f"{run_id.replace(':', '-') or 'run'}.png"
                    if device is not None:           # what the phone's screen showed
                        shot.write_bytes(await asyncio.wait_for(device.screenshot(), 15))
                    else:
                        await asyncio.wait_for(world.page.screenshot(path=str(shot)), 10)
                    result["screenshot"] = str(shot)
                except Exception:
                    pass
            if world.store_changed:
                result["store"] = world.store
            return redact_errors(result)
        finally:
            flows.pop(run_id, None)
            if traffic_task is not None:
                traffic_task.cancel()
            if active_meter is not None and flow_data_saver:
                await active_meter.pop_flow_block()
            if temp_meter is not None:
                await temp_meter.detach()
            elif active_meter is not None:
                active_meter.flush()
            world.stop()
            if getattr(session, "broken", False):
                # A reopen failed and left no browser: the reply goes out first, then this runner ends.
                asyncio.get_running_loop().call_later(1.0, session.done.set)

    while not session.done.is_set():
        try:
            line = await reader.readline()
        except (ValueError, asyncio.LimitOverrunError):  # longer than MAX_LINE: skipped, the channel stays open
            print("a command line was too long and was skipped", file=sys.stderr)
            continue
        except OSError as e:  # the channel itself broke: the same as the manager going away
            print(f"reading commands failed: {e}", file=sys.stderr)
            line = b""
        if not line:  # manager went away: shut the browser down
            await shutdown()
            return
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        rid = msg.get("id")
        if msg.get("cmd") == "stop":
            emit({"event": "reply", "id": rid, "ok": True, "data": None})
            await shutdown()
            return
        cmd = msg.get("cmd")
        if cmd == "answer":  # the core's answer to this runner's own `ask`
            if isinstance(session, Session):
                session.answered(msg)
            continue
        if cmd == "passkey_remove":
            if isinstance(session, Session) and session.passkeys is not None:
                spawn(session.passkeys.remove(str(msg.get("rp_id") or ""), str(msg.get("credential_id") or "")))
            continue
        if cmd == "sync_apply":  # high-volume, ordered, no reply
            follower().push(msg.get("action") or {})
            continue
        if cmd == "sync_capture":
            spawn(reply(rid, sync_capture(bool(msg.get("on")))))
            continue
        if cmd == "sync_align":
            spawn(reply(rid, follower().align(msg.get("state") or {})))
            continue
        if cmd == "sync_release":
            if "follower" in sync:
                sync.pop("follower").close()
            emit({"event": "reply", "id": rid, "ok": True, "data": None})
            continue
        if cmd == "record_start":
            import adaptive
            import record
            kind = adaptive.Recorder if msg.get("adaptive") else record.Recorder

            async def begin(kind: type = kind, taken: list = msg.get("taken") or []) -> dict:
                # One that is still recording carries on. One that isn't (its start failed, or the core let go of
                # the profile without a stop) or is the other recorder is stopped and a new one starts.
                rec = sync.get("recorder")
                if rec is not None and (type(rec) is not kind or not rec.on):
                    sync.pop("recorder", None)
                    await rec.stop()
                    rec = None
                rec = sync["recorder"] = rec or kind(session.ctx, emit)
                rec.steps.taken = set(taken)
                out = await rec.start()
                if rec.held:                     # a recording started again is a recording going on
                    await rec.pause(False)
                return out
            spawn(reply(rid, begin()))
            continue
        if cmd == "record_pause":
            async def paused(on: bool = bool(msg.get("on"))) -> dict:
                rec = sync.get("recorder")
                return await rec.pause(on) if rec else {"recording": False}
            spawn(reply(rid, paused()))
            continue
        if cmd == "record_stop":
            recorder = sync.pop("recorder", None)

            async def stopped() -> dict:
                return await recorder.stop() if recorder else {"recording": False}
            spawn(reply(rid, stopped()))
            continue
        if cmd == "pick":
            import record
            sync["pick"] = asyncio.ensure_future(reply(rid, called_off(record.pick_any(session.ctx, float(msg.get("timeout") or 120), image=bool(msg.get("image"))))))
            background.add(sync["pick"])
            sync["pick"].add_done_callback(background.discard)
            continue
        if cmd == "pick_point":
            import record
            sync["pick"] = asyncio.ensure_future(reply(rid, called_off(record.pick_point(session.ctx, str(msg.get("mode") or "click"), float(msg.get("timeout") or 120)))))
            background.add(sync["pick"])
            sync["pick"].add_done_callback(background.discard)
            continue
        if cmd == "find":
            import record
            spawn(reply(rid, record.find(session.ctx, msg.get("target"))))
            continue
        if cmd == "ai_look":
            import look
            spawn(reply(rid, look.look(session.ctx, engine_of(session.profile), bool(msg.get("shot", True)))))
            continue
        if cmd == "scrape_pick":
            import scrape
            sync["pick"] = asyncio.ensure_future(reply(rid, called_off(scrape.pick(session.ctx, str(msg.get("mode") or "one"), str(msg.get("within") or ""),
                                                                             list(msg.get("taken") or []), float(msg.get("timeout") or 120)))))
            background.add(sync["pick"])
            sync["pick"].add_done_callback(background.discard)
            continue
        if cmd in ("scrape_preview", "scrape_detect"):
            import scrape
            job = scrape.preview(session.ctx, engine_of(session.profile), msg.get("scraper") or {}) if cmd == "scrape_preview" else scrape.detect(session.ctx, engine_of(session.profile))
            spawn(reply(rid, job))
            continue
        if cmd == "window_place":
            import arrange
            spawn(reply(rid, arrange.place(session.ctx, msg.get("bounds") or {}, session.window_limit)))
            continue
        if cmd == "pick_cancel":
            if sync.get("pick"):
                sync.pop("pick").cancel()
            emit({"event": "reply", "id": rid, "ok": True, "data": None})
            continue
        if cmd == "flow_run":
            spawn(reply(rid, flow_run(msg)))  # runs as long as the flow does; flow_ctl and stop stay responsive
            continue
        if cmd == "flow_ctl":
            run_id, op = str(msg.get("run_id") or ""), str(msg.get("op") or "")
            run = flows.get(run_id)
            if run:
                run.control(op, msg.get("value"))
            elif op == "stop" and run_id:
                early_stops.add(run_id)  # its flow_run is still being set up
            known = bool(run) or op == "stop"
            emit({"event": "reply", "id": rid, "ok": known, **({"data": None} if known else {"error": "That run isn't going in this browser."})})
            continue
        if msg.get("cmd") == "warmup_session":
            # Runs for minutes, so it goes in the background; "stop" stays responsive.
            from warmup import run_session
            plan = {**(msg.get("plan") or {}), "proxy": (session.profile.get("proxy") or "").strip() or None,
                    "search_engine": session.profile.get("search_engine"), "engine": engine_of(session.profile),
                    "profile": session.profile, "state_dir": str(session.state_dir)}   # so it types and points as this profile's flows do
            task = asyncio.ensure_future(reply(rid, run_session(session.ctx, plan)))
            background.add(task)
            task.add_done_callback(background.discard)
            warmups.add(task)               # never a captcha solved under it
            task.add_done_callback(warmups.discard)
            continue
        if cmd == "captcha_watch":
            # Settings → Captcha → Solve captchas while I browse, changed while this browser is open.
            data = watcher.set(msg.get("watch")) if watcher is not None else {"on": False}
            emit({"event": "reply", "id": rid, "ok": True, "data": data})
            continue
        await reply(rid, cookies_command(session.ctx, msg))


async def open_context(profile: dict, settings: dict, cfg: dict, state_dir: Path, *, headless: bool = False,
                       cdp: bool = False, offline: bool = False, progress: Any = None) -> Any:
    """A persistent context on the profile's engine: CloakBrowser, Clearcote or an AliasMode engine.
    `offline` (cookies of a stopped profile): nothing in it may reach the network. Every request goes to a closed
    local port, never out through the Mac's own connection, and no extension or start page is loaded."""
    if offline:
        profile = {**profile, "proxy": OFFLINE_PROXY, "geoip": False, "transparent_proxy": False, "extension_paths": [],
                   "start_urls": [], "restore_tabs": False}
    import engines
    if engine_of(profile) != engines.FIREFOX:  # Firefox's own restore page is already off (Playwright's prefs)
        engines.mark_clean_exit(profile["user_data_dir"])
    if engine_of(profile) == "clearcote":
        import clearcote_engine
        return await clearcote_engine.launch(profile, settings, cfg.get("engines_dir") or os.environ.get("MASQ_ENGINES_DIR") or "",
                                             headless=headless, cdp=cdp, offline=offline, progress=progress)
    if engine_of(profile) != "cloak":
        import engines
        return await engines.launch(profile, cfg.get("engines_dir") or "", state_dir, headless=headless, cdp=cdp,
                                    offline=offline, progress=progress)
    from cloakbrowser import launch_persistent_context_async

    # Launch the build already installed. Left on, the wrapper downloads a new release (~200 MB) inside the launch,
    # so the profile sits at "Starting" for minutes. update_cloakbrowser's check_for_pro_update ignores this switch
    # and installs new builds in the background; with nothing installed yet the wrapper still downloads one.
    os.environ.setdefault("CLOAKBROWSER_AUTO_UPDATE", "false")
    kwargs, args = build_launch(profile, settings, headless=headless, cdp=cdp)
    return await launch_persistent_context_async(profile["user_data_dir"], args=args, **kwargs)


# Port 9 (discard) on this Mac, where nothing listens: a browser pointed at it can't reach anything.
OFFLINE_PROXY = "http://127.0.0.1:9"


def for_launch(cfg: dict, profile: dict) -> dict:
    """The profile as this launch opens it."""
    if (cfg.get("warmup") or cfg.get("automation")) and engine_of(profile) == "aliasmode-firefox":
        # Warm-up and flows are driven by Masq's own input: the same hand for this profile everywhere. Firefox's
        # built-in humanizing would re-path those moves, so it is off here (Chromium engines' only wraps calls we don't make).
        profile = {**profile, "humanize": False}
    return profile


async def run_launch(cfg: dict) -> None:
    settings = cfg.get("settings") or {}
    profile = for_launch(cfg, cfg["profile"])
    validate_profile(profile)
    proxy = (profile.get("proxy") or "").strip()
    if proxy:
        # A proxy that doesn't answer is found before the browser opens, not by the sites it would fail to load (or,
        # with no time zone from it, by a profile that opens set to this computer's).
        try:
            check_proxy_reachable(proxy)
        except RuntimeError as e:
            raise RuntimeError(f"{e} The profile wasn't opened.") from None
    state_dir = Path(cfg["state_dir"])
    state_dir.mkdir(parents=True, exist_ok=True)
    udd = profile["user_data_dir"]
    stale = Path(udd) / "DevToolsActivePort"
    if stale.exists():
        stale.unlink()

    cdp = bool(cfg.get("cdp")) and engine_of(profile) != "aliasmode-firefox"  # Firefox has no CDP
    import dom  # noqa: F401  (with hands: keeps Playwright's own input and read calls from before an engine SDK wraps them)
    import hands  # noqa: F401
    front = None
    if cfg.get("automation") or cfg.get("warmup"):
        # Opened for a flow or a warm-up, not by the person: its window shouldn't take the keyboard from whatever
        # they are doing.
        import focus
        front = focus.front_app()
    ctx = await open_context(profile, settings, cfg, state_dir, cdp=cdp,
                             progress=opening)
    if front:
        focus.hand_back(front)
    await put_carried_cookies(ctx, state_dir)  # before any page opens
    session = Session(ctx, profile, state_dir)
    import meter as meterlib
    session.meter = meterlib.DataMeter(engine_of(profile), emit=emit, block_media=bool(profile.get("data_saver")))
    await session.meter.attach(ctx)
    import passkeys as passkeyslib
    session.passkeys = passkeyslib.PasskeyBridge(
        engine_of(profile),
        cfg.get("passkeys") or [],
        session.ask,
        enabled=bool(profile.get("passkeys")),
    )
    await session.passkeys.attach(ctx)
    session.launch = {"cfg": cfg, "settings": settings, "cdp": cdp}
    # Opened by the person (not for a warm-up or a flow): Solve captchas while I browse may act in it.
    session.opened_by_person = not (cfg.get("warmup") or cfg.get("automation"))
    session.captcha_watch = cfg.get("captcha_watch")
    ctx.on("close", session.on_close)
    ctx.on("page", session.track)
    for page in ctx.pages:
        session.track(page)
    await session.open_initial()
    if engine_of(profile) != "aliasmode-firefox":
        import arrange
        opened = await arrange.size_now(ctx) if engine_of(profile) == "clearcote" else None
        session.window_limit = arrange.limit_for(profile, engine_of(profile), opened)

    endpoint = await asyncio.get_event_loop().run_in_executor(None, read_cdp, udd) if cdp else None
    emit({"event": "ready", **(endpoint or {})})

    tasks = [asyncio.ensure_future(read_stdin_lines(session)), asyncio.ensure_future(session.traffic_loop())]
    if profile.get("capture_preview"):
        tasks.append(asyncio.ensure_future(session.preview_loop()))
    await session.done.wait()
    for t in tasks:
        t.cancel()


# ---------------------------------------------------------------------------
# One-shot commands
# ---------------------------------------------------------------------------

def oneshot_info(payload: dict) -> dict:
    from cloakbrowser import binary_info, validate_license, __version__
    from cloakbrowser.license import resolve_license_key

    from concurrent.futures import ThreadPoolExecutor

    def check(key: str | None) -> dict:
        if not key:
            return {"plan": "none", "valid": False}
        try:
            info = validate_license(key)
        except Exception:
            info = None
        if info is None:  # the license server couldn't be reached and nothing is cached: not known, so not refused
            return {"plan": None, "valid": None, "reason": "The license server couldn't be reached. It is checked again later."}
        return {"plan": info.plan, "valid": bool(info.valid)}

    settings = payload.get("settings") or {}
    keys = [k for k in settings.get("license_keys") or [] if k]
    result: dict = {}
    if keys:
        # One entry per configured key, in order; the app matches them back to its list.
        with ThreadPoolExecutor(max_workers=min(8, len(keys))) as pool:
            result["licenses"] = list(pool.map(check, keys))
        best = next((l for l in result["licenses"] if l["valid"]), result["licenses"][0])
    else:
        best = check(resolve_license_key(settings.get("license_key") or None))
    try:  # Clearcote keys, one entry per key in Settings order
        import clearcote_engine
        cc = clearcote_engine.keys_of(settings)
        if cc:
            result["clearcote_licenses"] = clearcote_engine.seats(cc)
    except Exception as e:
        print(f"clearcote seats failed: {e}", file=sys.stderr)
    binary = binary_info(release_channel=settings.get("release_channel") or None)
    return {"wrapper_version": __version__, "binary_version": binary.get("version"),
            "binary_installed": binary.get("installed"), "license_plan": best["plan"],
            "license_valid": best["valid"], **result}


PROXY_CONNECT_TIMEOUT = 5.0
# Overall bound for the exit-IP lookup in a test; cloakbrowser's own default is 20 s.
TEST_GEOIP_TIMEOUT = "12"


def check_proxy_reachable(proxy: str, timeout: float = PROXY_CONNECT_TIMEOUT) -> None:
    """Fail fast with a clear message when the proxy host can't be reached at all.

    Without this, a dead proxy only shows up after the echo-service requests time out
    one after another (up to 20 s).
    """
    import socket
    from urllib.parse import urlparse

    u = urlparse(proxy if "://" in proxy else f"http://{proxy}")
    host = u.hostname
    if not host:
        raise RuntimeError("The proxy address has no host. Use scheme://user:pass@host:port.")
    try:
        port = u.port or {"socks5": 1080, "socks5h": 1080, "socks4": 1080, "https": 443}.get(u.scheme, 80)
    except ValueError:
        raise RuntimeError("The proxy port isn't a valid number.") from None
    try:
        socket.create_connection((host, port), timeout=timeout).close()
    except socket.gaierror:
        raise RuntimeError(f"Can't find the proxy host {host}. Check the address.") from None
    except socket.timeout:
        raise RuntimeError(f"The proxy at {host}:{port} didn't answer within {timeout:.0f} s.") from None
    except OSError as e:
        raise RuntimeError(f"Can't connect to the proxy at {host}:{port}: {e.strerror or e}.") from None


def oneshot_test_proxy(payload: dict) -> dict:
    os.environ.setdefault("CLOAKBROWSER_GEOIP_TIMEOUT_SECONDS", TEST_GEOIP_TIMEOUT)
    from cloakbrowser.geoip import resolve_proxy_geo_with_ip
    import engines

    proxy = engines.with_scheme((payload.get("proxy") or "").strip() or None)
    started = time.monotonic()
    if proxy:
        check_proxy_reachable(proxy)
    tz, locale, ip = resolve_proxy_geo_with_ip(proxy)
    if not ip:
        raise RuntimeError("Proxy did not respond (no exit IP).")
    return {"ip": ip, "timezone": tz, "locale": locale, "country": exit_country(ip), "latency_ms": int((time.monotonic() - started) * 1000)}


def oneshot_proxy_change_ip(payload: dict) -> dict:
    """Opens a mobile proxy's change-IP link, as the provider asks: a plain request from this computer, not through
    the proxy. What the link answers is not shown: it may carry the provider's key."""
    import httpx

    url = (payload.get("url") or "").strip()
    if not url.startswith(("https://", "http://")):
        raise RuntimeError("A change-IP link is a web address starting with https:// or http://.")
    try:
        r = httpx.get(url, timeout=30.0, follow_redirects=True)
    except httpx.HTTPError as e:
        raise RuntimeError(f"The change-IP link couldn't be opened: {type(e).__name__}.") from None
    if r.status_code >= 400:
        raise RuntimeError(f"The change-IP link answered {r.status_code}. Check the link your provider gave you.")
    return {"status": r.status_code}


def exit_country(ip: str | None) -> str | None:
    import region
    return region.exit_country(ip)


def oneshot_speech_check(payload: dict) -> dict:
    """Solve captcha's speech-to-text, checked where it runs (the bundled runner): which packages load, whether the
    model is here, and, given `audio` (base64) and a model folder, what it hears."""
    import base64

    import speech

    missing = speech.available()
    out: dict = {"missing": missing, "ready": False, "heard": None}
    if missing:
        return out
    folder = payload.get("folder") or ""
    try:
        out["ready"] = bool(folder) or speech.ready(payload.get("engines_dir"))
    except speech.SpeechError:
        out["ready"] = False
    if payload.get("audio") and out["ready"]:
        from pathlib import Path
        where = Path(folder) if folder else speech.models_dir(payload.get("engines_dir")) / speech.NAME
        out["heard"] = speech.transcribe(base64.b64decode(payload["audio"]), where)
    return out


def oneshot_warmup_plan(payload: dict) -> dict:
    """Where a new warm-up's profile lives (exit IP's time zone and country, the browser's language), who it is
    there (the persona) and the schedule of its build."""
    from datetime import datetime, timezone
    import engines
    import region
    import warmup

    profile = payload["profile"]
    days = max(1, min(warmup.MAX_DAYS, int(payload.get("days") or 14)))
    proxy = engines.with_scheme((profile.get("proxy") or "").strip() or None)
    if proxy and proxy.lower().startswith("socks4://"):
        raise RuntimeError(warmup.SOCKS4)   # said now, not by sessions that would each fail days later
    tz = locale = ip = country = None
    if profile.get("geoip", True):
        os.environ.setdefault("CLOAKBROWSER_GEOIP_TIMEOUT_SECONDS", TEST_GEOIP_TIMEOUT)
        from cloakbrowser.geoip import resolve_proxy_geo_with_ip
        if proxy:
            check_proxy_reachable(proxy)
        tz, locale, ip = resolve_proxy_geo_with_ip(proxy)
        # The engine's table of languages covers some forty countries and calls every other one en-US. The country
        # itself is read here, so a profile in any of the others still lives where its exit is.
        country = exit_country(ip)
    else:
        tz, locale = profile.get("timezone") or None, profile.get("locale") or None
    if not tz:
        raise RuntimeError("Couldn't work out this profile's time zone. Test the proxy, or set a time zone on the Network tab.")
    country = (country or region.country_of(tz, locale)).upper()
    lang = region.lang_of(locale)
    seed = int(profile.get("fingerprint_seed") or 1)
    return {
        "timezone": tz, "locale": locale or f"{lang}-{country}", "lang": lang, "country": country, "ip": ip,
        "persona": warmup.persona(seed, country, lang),
        "sessions": warmup.plan_schedule(seed, days, tz, datetime.now(timezone.utc), country=country),
    }


def oneshot_warmup_upkeep(payload: dict) -> dict:
    """The next weeks of upkeep for a warm-up whose build is over: two or three short sessions a week."""
    from datetime import datetime, timezone
    import warmup

    seed = int((payload.get("profile") or {}).get("fingerprint_seed") or 1)
    # The core writes a time with up to nine digits of a second; Python before 3.11 reads six at most, and the
    # warm-up was paused with "couldn't plan the next upkeep sessions".
    born = datetime.fromisoformat(re.sub(r"(\.\d{6})\d+", r"\1", str(payload["born"]).replace("Z", "+00:00"))) if payload.get("born") else None
    return {"sessions": warmup.plan_upkeep(seed, payload["timezone"], datetime.now(timezone.utc), country=payload.get("country") or "US", born=born)}


def _cloak_key(keys: list) -> str | None:
    """The first of `keys` CloakBrowser's server accepts."""
    from cloakbrowser import validate_license

    for key in keys:
        try:
            info = validate_license(key) if key else None
            if info and info.valid:
                return key
        except Exception:
            pass
    return None


def update_cloakbrowser(settings: dict) -> dict:
    """CloakBrowser's own signed updater; it needs a valid license key to reach its download server."""
    from cloakbrowser.download import binary_info, check_for_pro_update
    from cloakbrowser.license import resolve_license_key

    channel = settings.get("release_channel") or None
    info = binary_info(release_channel=channel)
    before = info.get("version")
    if not info.get("installed"):  # like the other engines: the first download is the first start's or launch's
        return {"status": "skipped", "version": before, "message": "Not downloaded yet"}
    key = _cloak_key([k for k in settings.get("license_keys") or [] if k] or [resolve_license_key(None)])
    if not key:
        return {"status": "skipped", "version": before, "message": "No valid license key, so it can't check for updates"}
    try:
        new = check_for_pro_update(key, channel)
    except Exception as e:
        return {"status": "failed", "version": before, "message": f"Couldn't update: {e}"}
    return {"status": "updated", "from": before, "version": new} if new else {"status": "current", "version": before}


# Bytes of CloakBrowser's download. Its server names no size ahead; its Chromium unpacks to about 400 MB.
CLOAK_DOWNLOAD_ESTIMATE = 200_000_000


def cloak_download(settings: dict, engines_dir: str) -> list:
    """CloakBrowser's first download, once a key in Settings is accepted. Only Settings' keys count here, never a
    key file another app left, and a key the server turns down is left out (Settings shows it as not valid)."""
    keys = [k for k in settings.get("license_keys") or [] if k]
    if not keys or not engines_dir:
        return []
    import tempfile

    import engines
    from cloakbrowser.download import binary_info, ensure_binary

    channel = settings.get("release_channel") or None
    if binary_info(release_channel=channel).get("installed"):
        return []
    key = _cloak_key(keys)
    if not key:
        return []
    # CloakBrowser saves its archive as a temporary file; giving this runner its own temporary folder is how the
    # bytes so far can be counted.
    spool = Path(engines_dir) / ".cloakbrowser-download"
    shutil.rmtree(spool, ignore_errors=True)
    spool.mkdir(parents=True)
    tempfile.tempdir = str(spool)

    def run() -> str:
        try:
            return ensure_binary(license_key=key, release_channel=channel)
        except Exception as e:
            raise RuntimeError(f"Couldn't download CloakBrowser: {e}") from e

    return [engines.Download("CloakBrowser", CLOAK_DOWNLOAD_ESTIMATE, lambda: engines.folder_size(spool), run, estimated=True)]


def oneshot_setup(payload: dict) -> dict:
    """A first start, or one after a license key was added: downloads each browser this Mac can have but doesn't yet,
    side by side, reporting `{"event": "setup", done, total, estimated, labels}` as it goes. Returns at once when
    there is nothing to fetch."""
    import clearcote_engine
    import engines

    engines_dir = payload.get("engines_dir") or os.environ.get("MASQ_ENGINES_DIR") or ""
    settings = payload.get("settings") or {}
    # Browsers Clean up took away that no profile uses: not downloaded again until one does.
    skip = set(payload.get("skip") or [])
    items = engines.downloads(engines_dir, skip)
    missing: ImportError | None = None
    for name, find in (("cloak", cloak_download), ("clearcote", clearcote_engine.download_job)):
        if name in skip:
            continue
        try:
            items += find(settings, engines_dir)
        except ImportError as e:  # a Python without the runner's packages: its first launch would fail too, so it is said
            missing = e
        except Exception as e:  # its check failed (offline, say): it downloads at its first launch instead
            print(f"setup: {find.__name__} failed: {e}", file=sys.stderr)

    def report(done: int, total: int, estimated: bool, labels: list[str]) -> None:
        if not emit({"event": "setup", "done": done, "total": total, "estimated": estimated, "labels": labels}):
            os._exit(0)  # Masq quit: the downloads stop with it, as they do when it ends this runner itself

    got = engines.fetch_all(items, report)
    if missing:
        raise missing
    return got


# Each update in its own runner finishes well inside the core's own limit for the whole check (20 minutes).
UPDATE_STEP_TIMEOUT = 15 * 60


def _or(result: dict, fallback: Any) -> dict:
    """`safe`'s failure for a job whose answer has two parts is the same failure for both."""
    return fallback(result) if result.get("status") == "failed" and "browser" not in result else result


def oneshot_update_browsers(payload: dict) -> dict:
    """Brings all three browsers up to date at once, without asking."""
    from concurrent.futures import ThreadPoolExecutor
    import engines

    def safe(fn: Any, *args: Any) -> dict:
        try:
            return fn(*args)
        except Exception as e:
            return {"status": "failed", "message": str(e)}

    engines_dir = payload.get("engines_dir") or os.environ.get("MASQ_ENGINES_DIR") or ""

    def cloak() -> dict:
        # Wrapper first; the browser update then runs in a fresh runner so a new wrapper does it.
        w = safe(sdkupdate.update, engines_dir, "cloakbrowser") if engines_dir else {"status": "skipped", "message": "no engines folder"}
        r = sdkupdate.run_self(["oneshot", "update_cloak"], {**os.environ, "MASQ_ENGINES_DIR": engines_dir},
                               {"settings": payload.get("settings") or {}}, timeout=UPDATE_STEP_TIMEOUT)
        return {"wrapper": w, "browser": r["data"] if r.get("ok") else {"status": "failed", "message": r.get("error")}}

    def clearcote() -> dict:
        # SDK first, then the browser build through a fresh runner that loads the new SDK.
        w = safe(sdkupdate.update, engines_dir, "clearcote") if engines_dir else {"status": "skipped", "message": "no engines folder"}
        r = sdkupdate.run_self(["oneshot", "update_clearcote"], {**os.environ, "MASQ_ENGINES_DIR": engines_dir},
                               {"settings": payload.get("settings") or {}}, timeout=UPDATE_STEP_TIMEOUT)
        return {"wrapper": w, "browser": r["data"] if r.get("ok") else {"status": "failed", "message": r.get("error")}}

    with ThreadPoolExecutor(max_workers=4) as pool:
        # Each one on its own: one that fails or runs long must not lose what the others did.
        fallback = lambda e: {"wrapper": e, "browser": e}
        jobs = {"cloak": pool.submit(lambda: _or(safe(cloak), fallback)), "clearcote": pool.submit(lambda: _or(safe(clearcote), fallback))}
        for e in (engines.CHROMIUM, engines.FIREFOX):
            jobs[e] = pool.submit(safe, engines.update, engines_dir, e)
        out = {name: job.result() for name, job in jobs.items()}
    c, cc = out.pop("cloak"), out.pop("clearcote")
    # After the updates, so a build just replaced goes at once unless a profile is still running from it.
    import oldbuilds
    old = safe(oldbuilds.prune, engines_dir, payload.get("settings") or {})
    return {"cloak": c["browser"], "cloak_wrapper": c["wrapper"], "clearcote": cc["browser"], "clearcote_sdk": cc["wrapper"],
            **out, "old_builds": old}


async def oneshot_cookies(cmd: str, payload: dict) -> Any:
    """Cookie I/O on a stopped profile via a short headless launch on the same data dir."""
    profile, settings = payload["profile"], payload.get("settings") or {}
    state_dir = Path(payload.get("state_dir") or ".")
    state_dir.mkdir(parents=True, exist_ok=True)
    ctx = await open_context(profile, settings, payload, state_dir, headless=True, offline=True)
    try:
        await put_carried_cookies(ctx, state_dir)
        out = await cookies_command(ctx, {"cmd": cmd, **payload})
        if cmd == "cookies_import":
            # A browser keeps session cookies (no expiry) only while it is open, so these are gone when this one closes.
            out["session"] = sum(1 for c in parse_cookies(payload.get("data", "")) if c.get("expires", -1) == -1)
        return out
    finally:
        await ctx.close()


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    mode = sys.argv[1]
    # As bytes: the manager writes UTF-8, and Windows would read a piped stdin in the system's own code page
    # (an account folder or a profile name with letters outside it then came out wrong, or not at all).
    cfg = json.loads(sys.stdin.buffer.readline() or b"{}")
    try:
        if mode == "launch":
            asyncio.run(run_launch(cfg))
            emit({"event": "closed"})
            return 0
        if mode in ("phone", "cloud"):
            asyncio.run(run_phone(cfg) if mode == "phone" else run_cloud(cfg))
            emit({"event": "closed"})
            return 0
        if mode == "oneshot":
            cmd = sys.argv[2]
            if cmd == "info":
                data = oneshot_info(cfg)
            elif cmd == "test_proxy":
                data = oneshot_test_proxy(cfg)
            elif cmd == "proxy_change_ip":
                data = oneshot_proxy_change_ip(cfg)
            elif cmd == "android_phones":
                import android
                data = android.phones(os.environ.get("MASQ_ENGINES_DIR") or "")
            elif cmd == "android_new_ip":
                import android
                data = android.new_ip(os.environ.get("MASQ_ENGINES_DIR") or "", cfg.get("serial") or "", cfg.get("way") or "")
            elif cmd == "profile_check":
                import check
                data = asyncio.run(check.run(cfg))
            elif cmd == "google_check":
                import googlecheck
                data = asyncio.run(googlecheck.check(cfg))
            elif cmd == "phone_gmail":
                import phone_gmail
                data = asyncio.run(phone_gmail.session(cfg))
            elif cmd == "speech_check":
                data = oneshot_speech_check(cfg)
            elif cmd == "warmup_plan":
                data = oneshot_warmup_plan(cfg)
            elif cmd == "warmup_upkeep":
                data = oneshot_warmup_upkeep(cfg)
            elif cmd == "cleanup_browsers":
                import cleanup
                data = cleanup.installed(cfg.get("engines_dir") or "", cfg.get("settings") or {})
            elif cmd == "cleanup_remove_browser":
                import cleanup
                data = cleanup.remove(cfg.get("engines_dir") or "", cfg.get("settings") or {}, cfg.get("engine") or "")
            elif cmd == "engines":
                import engines
                data = engines.status(cfg.get("engines_dir") or "")
            elif cmd == "sdk_check":
                data = sdkupdate.api_check(os.environ.get("MASQ_SDK_CHECK") or "cloakbrowser", os.environ.get("MASQ_SDK_EXPECT"))
            elif cmd == "update_clearcote":
                import clearcote_engine
                data = clearcote_engine.update(cfg.get("settings") or {}, os.environ.get("MASQ_ENGINES_DIR") or "")
            elif cmd == "update_cloak":
                data = update_cloakbrowser(cfg.get("settings") or {})
            elif cmd == "update_browsers":
                data = oneshot_update_browsers(cfg)
            elif cmd == "setup":
                data = oneshot_setup(cfg)
            elif cmd == "engine_install":
                import engines
                data = str(engines.ensure(cfg.get("engines_dir") or "", cfg.get("engine") or ""))
            elif cmd == "extension_install":
                import extensions
                data = extensions.install(cfg.get("dir") or "", cfg.get("link") or "", update=bool(cfg.get("update")))
            elif cmd == "extension_check":
                import extensions
                data = extensions.newer(cfg.get("have") or [])
            elif cmd == "flow_check":
                import flow
                data = flow.check(cfg.get("flow") or {}, cfg.get("flows") or {}, set(cfg.get("known") or []))
            elif cmd == "flow_preflight_urls":
                import flow
                data = flow.preflight_urls(cfg.get("flow") or {}, cfg.get("flows") or {}, cfg.get("profiles") or [])
            elif cmd == "bench":
                import bench
                import humanscore
                engine = cfg.get("engine") or "aliasmode-chromium"
                keys = (cfg.get("settings") or {}).get("clearcote_keys" if engine == "clearcote" else "license_keys") or []
                cap = asyncio.run(bench.run_engine(
                    engine, cfg.get("engines_dir") or os.environ.get("MASQ_ENGINES_DIR") or "",
                    headless=not cfg.get("visible"), reps=int(cfg.get("reps") or 2), key=keys[0] if keys else ""))
                data = humanscore.checks(cap)
            elif cmd == "ai_test":
                import llm
                data = asyncio.run(llm.test(cfg.get("connection") or {}))
            elif cmd == "ai_preflight":
                import llm
                data = asyncio.run(llm.preflight(cfg))
            elif cmd == "ai_models":
                import llm
                data = {"models": asyncio.run(llm.models(cfg.get("connection") or {}))}
            elif cmd == "ai_ask":
                import llm
                data = asyncio.run(llm.ask_once(cfg))
            elif cmd in ("cookies_export", "cookies_import"):
                data = asyncio.run(oneshot_cookies(cmd, cfg))
            else:
                raise ValueError(f"unknown command {cmd}")
            emit({"ok": True, "data": data})
            return 0
        raise ValueError(f"unknown mode {mode}")
    except Exception as e:
        if mode in ("phone", "cloud"):
            emit({"event": "error", "message": plain(e)})
        elif mode == "launch":
            import clearcote_engine
            emit({"event": "error", "message": plain(e), "code": clearcote_engine.error_code(e)})
        else:
            emit({"ok": False, "error": plain(e)})
        return 1


if __name__ == "__main__":
    # Camoufox makes a multiprocessing Lock, which starts Python's resource tracker by re-running this
    # executable with "-B -s -c ...". In the bundled runner that must run the tracker, not main().
    import multiprocessing
    multiprocessing.freeze_support()
    sys.exit(main())
