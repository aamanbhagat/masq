"""Proxy data meter and optional data saver (image/video blocking).

Measures wire bytes transferred per browser session and per flow run:
- On Chromium engines (CloakBrowser, Clearcote, AliasMode Chromium, cloud browsers):
  attaches a lightweight CDP session per page with `Network.enable` and zero buffer
  retention, summing `encodedDataLength` from `Network.loadingFinished` plus WebSocket
  frame payloads.
- On Firefox (AliasMode Firefox, no CDP): sums non-negative fields from Playwright's
  `request.sizes()` on `requestfinished`, falling back to `content-length` + header size.

Data saver blocks images and videos via `context.route("**/*", ...)` when explicitly
turned on (off by default, because blocking media can break picture steps, captchas,
and some sites). Captcha hosts are never blocked.
"""
from __future__ import annotations

import asyncio
from typing import Any, Callable
from urllib.parse import urlparse

SKIP_SCHEMES = ("data:", "blob:", "file:", "about:", "chrome:", "chrome-extension:", "devtools:", "moz-extension:")
BLOCK_TYPES = frozenset({"image", "media"})
MEDIA_EXTENSIONS = (".mp4", ".webm", ".m3u8", ".mpd", ".mov", ".m4v", ".m4s", ".ogv")
CAPTCHA_HOST_PARTS = ("hcaptcha.com", "challenges.cloudflare.com")
REQUEST_MAP_CAP = 5000


def should_count_url(url: str | None) -> bool:
    """True for real network URLs (http/https/ws/wss) that traverse the proxy."""
    if not url:
        return False
    low = url.strip().lower()
    if low.startswith(SKIP_SCHEMES):
        return False
    return low.startswith(("http://", "https://", "ws://", "wss://"))


def _is_captcha_url(url: str) -> bool:
    u = urlparse(url)
    host = (u.hostname or "").lower()
    path = (u.path or "").lower()
    if any(host == h or host.endswith("." + h) for h in CAPTCHA_HOST_PARTS):
        return True
    if (host.endswith("google.com") or host.endswith("gstatic.com")) and "/recaptcha" in path:
        return True
    return False


def should_block_media(url: str | None, resource_type: str | None) -> bool:
    """True when Data saver should abort this request to save proxy bandwidth."""
    if not url or not should_count_url(url):
        return False
    if _is_captcha_url(url):
        return False
    if (resource_type or "").lower() in BLOCK_TYPES:
        return True
    path = (urlparse(url).path or "").lower()
    return path.endswith(MEDIA_EXTENSIONS)


def _header_bytes(headers: dict[str, Any] | None) -> int:
    if not headers:
        return 0
    return sum(len(str(k)) + len(str(v)) + 4 for k, v in headers.items())


def _content_length(headers: dict[str, Any] | None) -> int:
    if not headers:
        return 0
    for k, v in headers.items():
        if str(k).lower() == "content-length":
            try:
                return max(0, int(str(v).strip()))
            except ValueError:
                return 0
    return 0


class DataMeter:
    """Counts network bytes and optional Data saver blocks across a BrowserContext (and across reopens)."""

    def __init__(self, engine: str, emit: Callable[[dict], None] | None = None, *, block_media: bool = False):
        self.engine = engine
        self.emit = emit
        self.block_media = bool(block_media)
        self._flow_block_refs = 0  # ref-count for temporary flow-level Data saver overrides
        self.total_bytes = 0
        self.blocked_count = 0
        self._flushed_bytes = 0
        self._flushed_blocked = 0
        self._ctx: Any = None
        self._route_installed = False
        self._on_page_cb: Any = None
        self._page_listeners: list[tuple[Any, str, Any]] = []
        self._cdps: dict[Any, Any] = {}
        self._watched_pages: set[Any] = set()
        self._req_urls: dict[str, str] = {}
        self._tasks: set[asyncio.Task] = set()

    @property
    def blocking(self) -> bool:
        return self.block_media or self._flow_block_refs > 0

    def mark(self) -> tuple[int, int]:
        return (self.total_bytes, self.blocked_count)

    def since(self, mark: tuple[int, int]) -> tuple[int, int]:
        return (max(0, self.total_bytes - mark[0]), max(0, self.blocked_count - mark[1]))

    def flush(self) -> tuple[int, int]:
        """Emits any bytes/blocks accrued since the previous flush."""
        db = self.total_bytes - self._flushed_bytes
        dblk = self.blocked_count - self._flushed_blocked
        if db > 0 or dblk > 0:
            self._flushed_bytes = self.total_bytes
            self._flushed_blocked = self.blocked_count
            if self.emit is not None:
                self.emit({"event": "traffic", "bytes": db, "blocked": dblk})
        return (db, dblk)

    def _add_bytes(self, n: int) -> None:
        if n > 0:
            self.total_bytes += int(n)

    def _remember_url(self, req_id: str, url: str) -> None:
        if len(self._req_urls) >= REQUEST_MAP_CAP:
            # Drop oldest half so long sessions don't accumulate stale request IDs.
            drop = list(self._req_urls.keys())[: REQUEST_MAP_CAP // 2]
            for k in drop:
                self._req_urls.pop(k, None)
        self._req_urls[req_id] = url

    async def push_flow_block(self) -> None:
        """Turns Data saver on for the duration of one flow run (no-op if already on)."""
        self._flow_block_refs += 1
        await self._sync_route()

    async def pop_flow_block(self) -> None:
        self._flow_block_refs = max(0, self._flow_block_refs - 1)
        await self._sync_route()

    async def _route_handler(self, route: Any) -> None:
        try:
            req = route.request
            if self.blocking and should_block_media(req.url, req.resource_type):
                self.blocked_count += 1
                await route.abort("blockedbyclient")
                return
            await route.continue_()
        except Exception:
            try:
                await route.continue_()
            except Exception:
                pass

    async def _sync_route(self) -> None:
        ctx = self._ctx
        if ctx is None:
            return
        if self.blocking and not self._route_installed:
            try:
                await ctx.route("**/*", self._route_handler)
                self._route_installed = True
            except Exception:
                pass
        elif not self.blocking and self._route_installed:
            try:
                await ctx.unroute("**/*", self._route_handler)
            except Exception:
                pass
            self._route_installed = False

    def _spawn(self, coro: Any) -> None:
        try:
            task = asyncio.ensure_future(coro)
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
        except RuntimeError:
            pass

    async def attach(self, ctx: Any) -> None:
        """Attaches listeners (and Data saver route if enabled) to a BrowserContext."""
        if self._ctx is ctx:
            await self._sync_route()
            return
        await self.detach()
        self._ctx = ctx
        self._req_urls.clear()
        await self._sync_route()

        def on_page(page: Any) -> None:
            self._watch_page(page)

        self._on_page_cb = on_page
        try:
            ctx.on("page", on_page)
        except Exception:
            pass
        for page in list(getattr(ctx, "pages", []) or []):
            self._watch_page(page)

    def _watch_page(self, page: Any) -> None:
        if page in self._watched_pages or getattr(page, "is_closed", lambda: False)():
            return
        self._watched_pages.add(page)

        def on_close(_p: Any = None) -> None:
            cdp = self._cdps.pop(page, None)
            self._watched_pages.discard(page)
            if cdp is not None:
                self._spawn(self._quiet_detach(cdp))

        try:
            page.on("close", on_close)
            self._page_listeners.append((page, "close", on_close))
        except Exception:
            pass

        if self.engine != "aliasmode-firefox" and hasattr(self._ctx, "new_cdp_session"):
            self._spawn(self._attach_cdp(page))
        else:
            self._attach_playwright_fallback(page)

    async def _attach_cdp(self, page: Any) -> None:
        ctx = self._ctx
        if ctx is None or page not in self._watched_pages:
            return
        try:
            cdp = await ctx.new_cdp_session(page)
            if page not in self._watched_pages or self._ctx is not ctx:
                await self._quiet_detach(cdp)
                return
            self._cdps[page] = cdp

            def on_req(params: dict) -> None:
                rid = str(params.get("requestId") or "")
                url = str((params.get("request") or {}).get("url") or "")
                if rid:
                    self._remember_url(rid, url)
                req = params.get("request") or {}
                if should_count_url(url):
                    post = req.get("postData")
                    if isinstance(post, str) and post:
                        self._add_bytes(len(post.encode("utf-8", errors="ignore")))

            def on_fin(params: dict) -> None:
                rid = str(params.get("requestId") or "")
                url = self._req_urls.pop(rid, "")
                if url and not should_count_url(url):
                    return
                self._add_bytes(int(params.get("encodedDataLength") or 0))

            def on_fail(params: dict) -> None:
                rid = str(params.get("requestId") or "")
                self._req_urls.pop(rid, None)

            def on_ws(params: dict) -> None:
                payload = (params.get("response") or {}).get("payloadData")
                if isinstance(payload, str):
                    self._add_bytes(len(payload.encode("utf-8", errors="ignore")))

            cdp.on("Network.requestWillBeSent", on_req)
            cdp.on("Network.loadingFinished", on_fin)
            cdp.on("Network.loadingFailed", on_fail)
            cdp.on("Network.webSocketFrameReceived", on_ws)
            cdp.on("Network.webSocketFrameSent", on_ws)
            await cdp.send("Network.enable", {"maxTotalBufferSize": 0, "maxResourceBufferSize": 0})
        except Exception:
            # CDP unavailable (page closed mid-attach or engine rejected it): fall back cleanly.
            self._cdps.pop(page, None)
            if page in self._watched_pages and self._ctx is ctx:
                self._attach_playwright_fallback(page)

    def _attach_playwright_fallback(self, page: Any) -> None:
        def on_finished(req: Any) -> None:
            if not should_count_url(getattr(req, "url", "")):
                return
            self._spawn(self._record_request_sizes(req))

        try:
            page.on("requestfinished", on_finished)
            self._page_listeners.append((page, "requestfinished", on_finished))
        except Exception:
            pass

    async def _record_request_sizes(self, req: Any) -> None:
        try:
            sizes = await req.sizes()
            total = sum(max(0, int(sizes.get(k) or 0)) for k in (
                "requestBodySize", "requestHeadersSize", "responseBodySize", "responseHeadersSize",
            ))
            if total > 0:
                self._add_bytes(total)
                return
        except Exception:
            pass
        # Last-resort header estimate if `sizes()` fails or returns unknown (-1).
        try:
            resp = await req.response()
            if resp is not None:
                hdrs = resp.headers or {}
                self._add_bytes(_content_length(hdrs) + _header_bytes(hdrs) + _header_bytes(getattr(req, "headers", None)))
        except Exception:
            pass

    @staticmethod
    async def _quiet_detach(cdp: Any) -> None:
        try:
            await asyncio.wait_for(cdp.detach(), 2.0)
        except Exception:
            pass

    async def detach(self) -> None:
        """Flushes pending traffic and detaches all listeners/routes/CDP sessions."""
        self.flush()
        ctx = self._ctx
        self._ctx = None
        if ctx is not None:
            if self._on_page_cb is not None:
                try:
                    ctx.remove_listener("page", self._on_page_cb)
                except Exception:
                    pass
                self._on_page_cb = None
            if self._route_installed:
                try:
                    await ctx.unroute("**/*", self._route_handler)
                except Exception:
                    pass
                self._route_installed = False
        for src, ev, fn in self._page_listeners:
            try:
                src.remove_listener(ev, fn)
            except Exception:
                pass
        self._page_listeners.clear()
        self._watched_pages.clear()
        cdps = list(self._cdps.values())
        self._cdps.clear()
        for cdp in cdps:
            await self._quiet_detach(cdp)
        self._req_urls.clear()
