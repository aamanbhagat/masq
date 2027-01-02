"""Clearcote (github.com/clearcotelabs/clearcote-browser): a stealth Chromium driven through its SDK.

Masq runs only the licensed build: every launch needs the user's Clearcote key, and the key's plan
decides how many Clearcote profiles can be open at once (Clearcote's server hands out the slots).
On a Mac only a macOS persona is coherent: fonts and text metrics stay the host's. The seed sets
the hardware, screen and GPU.
"""
from __future__ import annotations

import os
import re
import sys
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from engines import NO_CODE_SIGN_CLONE, NO_RESTORE_BUBBLE, Download, folder_size

ENGINE = "clearcote"
NO_KEY = "Add your Clearcote license key in Settings to launch Clearcote profiles."
PROXY_WAIT = 20.0  # seconds a launch waits for a proxy that is refusing connections
GEOIP_LAUNCH_TIMEOUT = "120"  # the first launch may need to download Clearcote's ~52 MB location database
GEOIP_TIMEOUT_ENV = "CLEARCOTE_GEOIP_TIMEOUT_SECONDS"

# Clearcote's licensed macOS build (r73, 159.0.8154.59) is a non-official build: Chromium's developer checks are in it
# and kill the tab where a normal Chrome has none ("Aw, Snap!"). The "dangling pointer" report (error code 5, SIGTRAP,
# blink::CdmSessionAdapter: ad iframes that ask for DRM and are removed mid-request, on news sites) is a feature and
# can be switched off; the memory protection behind it (BackupRefPtr) stays. Not page-visible.
# DCHECKs are fatal at compile time in this build (FeatureList::SetInstance never reads DcheckIsFatal), so no switch
# helps those: e.g. local("LastResort") in FontFace/@font-face aborts the tab (error code 6, FontPlatformDataFromCTFont,
# CanLoadInProcess). Only an official build from Clearcote fixes that class.
DEV_CHECKS_OFF = ("PartitionAllocDanglingPtr",)


def configure(engines_dir: str) -> None:
    """Browsers live with Masq's other engines; never fall back to Docker or the cloud."""
    if engines_dir:
        os.environ["CLEARCOTE_CACHE"] = str(Path(engines_dir) / "clearcote")
    os.environ["CLEARCOTE_DOCKER"] = "0"
    os.environ.pop("CLEARCOTE_CLOUD", None)


HOST_PLATFORM = {"win32": "windows", "darwin": "macos"}.get(sys.platform, "linux")


def proxy_option(proxy: str) -> dict | None:
    """Clearcote takes a Playwright-style proxy; HTTP and SOCKS5 with a login both work."""
    if not proxy:
        return None
    u = urlparse(proxy if "://" in proxy else f"http://{proxy}")
    scheme = "socks5" if u.scheme.lower() == "socks5h" else u.scheme.lower()
    host = f"[{u.hostname}]" if ":" in (u.hostname or "") else u.hostname   # an IPv6 address keeps its brackets
    opt: dict = {"server": f"{scheme}://{host}:{u.port or (1080 if scheme.startswith('socks') else 443 if scheme == 'https' else 80)}"}
    if u.username:
        opt.update(username=unquote(u.username), password=unquote(u.password or ""))
    return opt


def launch_options(profile: dict, key: str, *, headless: bool, cdp: bool, offline: bool) -> dict:
    from clearcote.async_api import DEFAULT_IGNORED_ARGS

    opts: dict[str, Any] = {
        "fingerprint": str(int(profile["fingerprint_seed"])),
        # The persona is the host's own OS: Clearcote's fonts and text metrics stay native, so only that is coherent.
        "platform": HOST_PLATFORM,
        "license_key": key,
        "headless": headless,
        "quiet": True,
        # Playwright otherwise adds --no-sandbox: sandbox off and a warning bar on every window.
        "chromium_sandbox": os.environ.get("MASQ_NO_SANDBOX", "").strip().lower() not in ("1", "true", "yes"),
        "humanize": bool(profile.get("humanize")),
    }
    proxy = proxy_option((profile.get("proxy") or "").strip())  # offline: the closed local port the runner gives
    if proxy:
        opts["proxy"] = proxy
    if offline or not profile.get("geoip"):
        opts["geoip"] = False  # Clearcote's default matches the exit IP
        if profile.get("timezone"):
            opts["timezone"] = profile["timezone"]
        if profile.get("locale"):
            opts["accept_language"] = profile["locale"]
    else:
        opts["geoip"] = True
    if profile.get("gpu_mode") == "custom":
        if profile.get("gpu_vendor"):
            opts["gpu_vendor"] = profile["gpu_vendor"]
        if profile.get("gpu_renderer"):
            opts["gpu_renderer"] = profile["gpu_renderer"]
    # The SDK folds every --disable-features (Playwright's, its own and these) into one switch.
    args = [a for a in profile.get("launch_args") or [] if a.strip()] + [
        "--disable-features=" + ",".join((NO_CODE_SIGN_CLONE, *DEV_CHECKS_OFF)), NO_RESTORE_BUBBLE]
    ignore = list(DEFAULT_IGNORED_ARGS)
    exts = [os.path.abspath(e) for e in profile.get("extension_paths") or [] if e.strip()]
    if exts:
        args += [f"--load-extension={','.join(exts)}", f"--disable-extensions-except={','.join(exts)}"]
        ignore.append("--disable-extensions")
    if cdp:
        args.append("--remote-debugging-port=0")
    opts["args"] = args
    opts["ignore_default_args"] = ignore
    return opts


async def _report(cache: Path, progress: Any) -> None:
    """The SDK works silently, and a first launch downloads about 800 MB of browser and then
    Google's Widevine module. Say which, from how the folders they land in grow."""
    import asyncio

    widevine = Path.home() / ".clearcote" / "WidevineCdm"
    geoip = cache / "geoip"
    last = {"browser": folder_size(cache) - folder_size(geoip), "widevine": folder_size(widevine)}
    progress("Checking your Clearcote license")
    still = 0
    while True:
        await asyncio.sleep(1.0)
        cache_size, geoip_size, widevine_size = await asyncio.gather(
            asyncio.to_thread(folder_size, cache), asyncio.to_thread(folder_size, geoip),
            asyncio.to_thread(folder_size, widevine))
        now = {"browser": cache_size - geoip_size, "widevine": widevine_size}
        if now["browser"] > last["browser"]:
            progress(f"Downloading Clearcote, {now['browser'] // 1_000_000} of about 800 MB (first launch only)")
            still = 0
        elif now["widevine"] > last["widevine"]:
            progress("Downloading Widevine for video playback")
            still = 0
        else:
            still += 1
            if still == 3:
                progress("Starting Clearcote")
        last = now


async def _wait_for_proxy(proxy: dict, progress: Any, budget: float = PROXY_WAIT, pause: float = 3.0) -> None:
    """Matching the exit IP needs one lookup through the proxy, and Clearcote gives up on the first
    refusal. Residential exits drop out for seconds at a time, so ask again until the proxy answers,
    with Clearcote's own lookup so the launch then finds what this one found."""
    import asyncio

    from clearcote.geoip import resolve_geo_detailed

    deadline = time.monotonic() + budget
    attempt = 0
    while True:
        attempt += 1
        left = deadline - time.monotonic()
        geo, reason, _ms = await asyncio.to_thread(resolve_geo_detailed, proxy, True, max(1.0, min(20.0, left)))
        if geo and geo.get("timezone"):
            return
        if time.monotonic() + pause >= deadline:
            raise RuntimeError(f"The proxy didn't connect within {budget:g} seconds ({reason}). A sticky session "
                               "ends when its exit goes offline: start a new session on the Network tab, or check "
                               "the proxy with Test proxy.")
        if progress:
            progress(f"The proxy didn't answer, trying again ({attempt})")
        await asyncio.sleep(pause)


def _install_resumable_geoip(geoip: Any, notify: Any) -> None:
    """Replace the SDK's first-use DB fetch with a persistent Range download.

    Clearcote currently downloads to a temporary zip and removes it after a failed transfer. Masq
    keeps the partial archive beside the cached DB so quitting/restarting can continue at its byte
    offset. The SDK still owns lookup, cache age and database parsing.
    """
    if getattr(geoip, "_masq_resumable_installed", False):
        geoip._masq_geoip_progress = notify
        return
    original = geoip._ensure_mmdb
    geoip._masq_original_ensure_mmdb = original

    def ensure(quiet: bool) -> str | None:
        def emit(message: str) -> None:
            callback = getattr(geoip, "_masq_geoip_progress", None)
            if callback:
                callback(message)

        if not geoip._HAVE_MAXMINDDB:
            return None
        root = Path(geoip._geo_cache_root())
        db = root / "geoip-aio-all.mmdb"
        if db.is_file() and (time.time() - db.stat().st_mtime) / 86400.0 < geoip.MMDB_MAX_AGE_DAYS:
            return str(db)
        root.mkdir(parents=True, exist_ok=True)
        part = root / "geoip-aio-all.mmdb.zip.part"
        etag_file = root / "geoip-aio-all.mmdb.zip.etag"
        url = geoip.MMDB_URL
        last_error: Exception | None = None
        for _attempt in range(5):
            have = part.stat().st_size if part.exists() else 0
            headers = {"User-Agent": "clearcote-sdk"}
            saved_etag = etag_file.read_text("utf-8").strip() if etag_file.exists() else ""
            if have:
                headers["Range"] = f"bytes={have}-"
                if saved_etag:
                    headers["If-Range"] = saved_etag
            try:
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=120) as response:
                    status = getattr(response, "status", response.getcode())
                    resumed = bool(have and status == 206)
                    if status not in (200, 206):
                        raise RuntimeError(f"GeoIP download answered HTTP {status}")
                    if status == 206:
                        match = re.match(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
                        if not match or int(match.group(1)) != (have if resumed else 0):
                            raise RuntimeError("GeoIP download returned an invalid byte range")
                        total = int(match.group(3))
                    else:
                        have = 0
                        total = int(response.headers.get("Content-Length") or 0)
                    etag = response.headers.get("ETag") or response.headers.get("Last-Modified") or ""
                    if etag:
                        etag_file.write_text(etag, "utf-8")
                    mode = "ab" if resumed else "wb"
                    done = have if resumed else 0
                    shown = -1
                    if total > 0:
                        emit(f"Downloading GeoIP database, {done * 100 // total}%")
                    with part.open(mode) as out:
                        while True:
                            chunk = response.read(512 * 1024)
                            if not chunk:
                                break
                            out.write(chunk)
                            done += len(chunk)
                            pct = min(100, done * 100 // total) if total else 0
                            if pct != shown:
                                shown = pct
                                emit(f"Downloading GeoIP database, {pct}%")
                if total and part.stat().st_size != total:
                    raise RuntimeError("GeoIP download ended before all bytes arrived")
                if not total:
                    raise RuntimeError("GeoIP server did not report the archive size")
                with zipfile.ZipFile(part) as archive:
                    member = next((name for name in archive.namelist() if name.lower().endswith(".mmdb")), None)
                    if not member:
                        raise RuntimeError("GeoIP archive did not contain a database")
                    db_part = db.with_name(db.name + ".part")
                    with archive.open(member) as source, db_part.open("wb") as target:
                        while chunk := source.read(1024 * 1024):
                            target.write(chunk)
                    os.replace(db_part, db)
                part.unlink(missing_ok=True)
                etag_file.unlink(missing_ok=True)
                emit("GeoIP database ready")
                return str(db)
            except Exception as error:
                last_error = error
                if getattr(error, "code", None) == 416:
                    part.unlink(missing_ok=True)
                    etag_file.unlink(missing_ok=True)
                    continue
                # A server that ignores Range responds 200 and our next attempt starts a fresh file.
                try:
                    geoip._log(quiet, f"geoip: resumable database fetch failed ({type(error).__name__}: {error})")
                except Exception:
                    pass
        try:
            geoip._log(quiet, f"geoip: database fetch failed ({type(last_error).__name__}: {last_error})")
        except Exception:
            pass
        return None

    geoip._ensure_mmdb = ensure
    geoip._masq_geoip_progress = notify
    geoip._masq_resumable_installed = True


PERSONA_TRIES = 3
PERSONA_TIMEOUT = 20.0  # seconds per persona host; the SDK's own 8 s fails launches while the service is slow
PERSONA_PAUSE = 2.0
UNANSWERED = "no persona service answered"  # the SDK's message when every host timed out or failed (not a refusal)


def patient_persona(progress: Any = None, tries: int = PERSONA_TRIES, timeout: float = PERSONA_TIMEOUT,
                    pause: float = PERSONA_PAUSE) -> None:
    """Every Clearcote launch (engine r51+) fetches a signed persona from Clearcote's persona service. The SDK tries
    each host once with 8 seconds, so one slow answer fails the launch. Give each host longer and ask again when no
    host answered; a refusal (bad key, rate limit) still fails at once. An SDK without this hook is left as it is."""
    try:
        from clearcote import _persona
    except ImportError:
        return
    original = getattr(_persona, "_masq_original_fetch", None) or getattr(_persona, "fetch_persona_token", None)
    if original is None:
        return

    def fetch(*args: Any, **kw: Any) -> Any:
        kw["timeout"] = max(float(kw.get("timeout") or 0), timeout)
        for attempt in range(1, tries + 1):
            try:
                return original(*args, **kw)
            except _persona.PersonaServiceError as e:
                if attempt == tries or not str(e).startswith(UNANSWERED):
                    raise
            if progress:
                progress(f"Clearcote's persona service didn't answer, trying again ({attempt})")
            time.sleep(pause)

    _persona._masq_original_fetch = original
    _persona.fetch_persona_token = fetch


async def launch(profile: dict, settings: dict, engines_dir: str, *, headless: bool = False, cdp: bool = False,
                 offline: bool = False, progress: Any = None) -> Any:
    import asyncio

    key = (settings.get("clearcote_key") or "").strip()
    if not key:
        raise RuntimeError(NO_KEY)
    configure(engines_dir)
    # Regular launches can encounter the SDK's first-use GeoIP database download. The SDK's error
    # message names this variable; the similarly named CLOAKBROWSER variable is for the other engine.
    if not offline and profile.get("geoip"):
        timeout = os.environ.get(GEOIP_TIMEOUT_ENV, "")
        try:
            enough_time = float(timeout) >= float(GEOIP_LAUNCH_TIMEOUT)
        except ValueError:
            enough_time = False
        if not enough_time:
            os.environ[GEOIP_TIMEOUT_ENV] = GEOIP_LAUNCH_TIMEOUT
    from clearcote.async_api import launch_persistent_context
    from clearcote import geoip
    from clearcote.geoip import GeoipError

    loop = asyncio.get_running_loop()  # the SDK fetches the persona on a worker thread; progress belongs to the loop
    patient_persona((lambda m: loop.call_soon_threadsafe(progress, m)) if progress else None)
    _install_resumable_geoip(geoip, (lambda m: loop.call_soon_threadsafe(progress, m)) if progress else None)

    opts = launch_options(profile, key, headless=headless, cdp=cdp, offline=offline)
    for attempt in (1, 2):  # the exit can drop again between the two lookups
        if opts.get("geoip") and opts.get("proxy"):
            if progress:
                progress("Connecting to the proxy")
            await _wait_for_proxy(opts["proxy"], progress)
        reporter = None
        if progress and engines_dir:
            reporter = asyncio.ensure_future(_report(Path(os.environ["CLEARCOTE_CACHE"]), progress))
        try:
            return await launch_persistent_context(profile["user_data_dir"], **opts)
        except GeoipError:
            if attempt == 2 or not opts.get("proxy"):
                raise
        finally:
            if reporter:
                reporter.cancel()


def error_code(e: BaseException) -> str | None:
    """`key_busy` when Clearcote has no seat free on the key, `key_invalid` when it rejects the key:
    the app then tries the next key. None for anything else (a rate limit or an unreachable licence
    server says nothing about the key)."""
    try:
        from clearcote._license import ConcurrencyLimitError, LicenseError, LicenseRevokedError
    except ImportError:
        return None
    if isinstance(e, ConcurrencyLimitError):
        return "key_busy"
    if isinstance(e, LicenseRevokedError):
        return "key_invalid"
    if isinstance(e, LicenseError):
        code = (getattr(e, "code", None) or "").upper()
        if code in ("RATE_LIMITED", "LICENSE_SERVER_CHALLENGE"):
            return None
        if getattr(e, "status", None) in (400, 401, 404) or "INVALID" in code or "MALFORMED" in code:
            return "key_invalid"
    return None


def keys_of(settings: dict) -> list[str]:
    keys = [k.strip() for k in settings.get("clearcote_keys") or [] if k and k.strip()]
    one = (settings.get("clearcote_key") or "").strip()
    return ([one] if one and one not in keys else []) + keys


def seats(keys: list[str]) -> list[dict]:
    """Each key's plan and seats in use (on any computer), without taking one."""
    from concurrent.futures import ThreadPoolExecutor

    from clearcote._license import get_session_seats

    def one(key: str) -> dict:
        r = get_session_seats(key)
        state = r.get("state")
        valid = True if state == "ok" else False if state in ("invalid", "no-key") else None
        return {"valid": valid, "plan": r.get("plan") or ("unknown" if valid is None else None), "used": r.get("used"),
                "limit": r.get("limit"), "state": state, "reason": r.get("reason")}

    if not keys:
        return []
    with ThreadPoolExecutor(max_workers=min(8, len(keys))) as pool:
        return list(pool.map(one, keys))


# Bytes the first download adds to the cache. Clearcote names no size ahead; this is what it took on a Mac.
DOWNLOAD_ESTIMATE = 800_000_000


def downloaded(cache: Path) -> bool:
    """Whether a build is fully there: the SDK marks each one `.verified` once its archive checked out."""
    return any(cache.glob("*/.verified"))


# When one process's build lookup fails, the SDK has every other process on this computer skip asking for 30 s and fail
# with "another launch on this machine just failed to reach it" instead: what a Try Again right after a failure got,
# never the reason. Waiting that out and asking once more gives the build, or the reason.
PEER_FAILED = "another launch on this machine just failed"
PEER_QUIET = 31.0


def _download(keys: list[str]) -> str:
    """The newest licensed build the first key Clearcote accepts allows; returns its executable."""
    import clearcote

    def one(key: str) -> str:
        try:
            return clearcote.download(quiet=True, auto_update=True, license_key=key)
        except Exception as e:
            if PEER_FAILED not in str(e):
                raise
        time.sleep(PEER_QUIET)
        return clearcote.download(quiet=True, auto_update=True, license_key=key)

    error: Exception | None = None
    for key in keys:
        try:
            return one(key)
        except Exception as e:
            error = e
    raise error or RuntimeError("No Clearcote key")


def download_job(settings: dict, engines_dir: str) -> list[Download]:
    """Clearcote's first download, once a key is in Settings. Keys Clearcote's server turns down are left out, so a
    wrong key doesn't stop every start; that key shows as not valid in Settings."""
    keys = keys_of(settings)
    if not keys:
        return []
    configure(engines_dir)
    cache = Path(os.environ["CLEARCOTE_CACHE"])
    if downloaded(cache):
        return []
    keys = [k for k, seat in zip(keys, seats(keys)) if seat["valid"] is not False]
    if not keys:
        return []
    before = folder_size(cache)

    def run() -> str:
        try:
            return _download(keys)
        except Exception as e:
            raise RuntimeError(f"Couldn't download Clearcote: {e}") from e

    return [Download("Clearcote", DOWNLOAD_ESTIMATE, lambda: folder_size(cache) - before, run, estimated=True)]


def update(settings: dict, engines_dir: str) -> dict:
    """Fetches the newest licensed build a key allows, ahead of the next launch."""
    keys = keys_of(settings)
    if not keys:
        return {"status": "skipped", "message": "No Clearcote key"}
    configure(engines_dir)
    cache = Path(os.environ["CLEARCOTE_CACHE"])
    if not downloaded(cache):  # like the other engines: the first download is the first start's or launch's
        return {"status": "skipped", "message": "Not downloaded yet"}
    before = sorted(p.name for p in cache.iterdir())
    try:
        exe = _download(keys)
    except Exception as e:
        return {"status": "failed", "message": f"Couldn't update: {e}"}
    build = Path(exe).relative_to(cache).parts[0] if str(exe).startswith(str(cache)) else Path(exe).name
    if build in before:
        return {"status": "current", "version": build}
    return {"status": "updated", "version": build, "from": before[-1] if before else None}
