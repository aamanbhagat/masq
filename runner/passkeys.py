"""Built-in per-profile passkeys for Chromium engines via CDP WebAuthn.

Attaches a CTAP2 internal (platform) virtual authenticator to each page in the
BrowserContext using Playwright's CDP session (no `--remote-debugging-port`
needed). Existing credentials saved in Masq's encrypted SQLite vault are loaded
before the first page opens; newly created passkeys and updated sign counters
are sent back to the core through `ask_fn`.

AliasMode Firefox has no CDP WebAuthn interface, so this bridge is a no-op there.
"""
from __future__ import annotations

import asyncio
import sys
from typing import Any, Awaitable, Callable

FIREFOX_ENGINE = "aliasmode-firefox"

AUTHENTICATOR_OPTIONS = {
    "protocol": "ctap2",
    "transport": "internal",
    "hasResidentKey": True,
    "hasUserVerification": True,
    "isUserVerified": True,
    "automaticPresenceSimulation": True,
}

AskFn = Callable[[str, dict], Awaitable[dict]]


def _cred_key(rp_id: str | None, cred_id: str | None) -> tuple[str, str]:
    return ((rp_id or "").strip().lower(), (cred_id or "").strip())


def _normalize_cred(raw: dict) -> dict | None:
    rp_id = str(raw.get("rpId") or "").strip().lower()
    cred_id = str(raw.get("credentialId") or "").strip()
    priv = str(raw.get("privateKey") or "").strip()
    if not rp_id or not cred_id or not priv:
        return None
    out: dict[str, Any] = {
        "credentialId": cred_id,
        "isResidentCredential": bool(raw.get("isResidentCredential", True)),
        "rpId": rp_id,
        "privateKey": priv,
        "userHandle": str(raw.get("userHandle") or ""),
        "signCount": max(0, int(raw.get("signCount") or 0)),
    }
    if "backupEligibility" in raw and raw["backupEligibility"] is not None:
        out["backupEligibility"] = bool(raw["backupEligibility"])
    if "backupState" in raw and raw["backupState"] is not None:
        out["backupState"] = bool(raw["backupState"])
    return out


class PasskeyBridge:
    """Keeps a Chromium BrowserContext's virtual WebAuthn authenticators synced with Masq."""

    def __init__(
        self,
        engine: str,
        credentials: list[dict] | None,
        ask_fn: AskFn,
        *,
        enabled: bool = False,
    ):
        self.engine = engine
        self.enabled = bool(enabled)
        self.ask_fn = ask_fn
        self._creds: dict[tuple[str, str], dict] = {}
        for item in credentials or []:
            if isinstance(item, dict):
                norm = _normalize_cred(item)
                if norm is not None:
                    self._creds[_cred_key(norm["rpId"], norm["credentialId"])] = norm
        self._ctx: Any = None
        self._on_page_cb: Any = None
        self._sessions: dict[Any, tuple[Any, str]] = {}  # page -> (cdp_session, authenticator_id)
        self._watched_pages: set[Any] = set()
        self._tasks: set[asyncio.Task] = set()

    @property
    def active(self) -> bool:
        return self.enabled and self.engine != FIREFOX_ENGINE

    def _spawn(self, coro: Awaitable[Any]) -> None:
        task = asyncio.ensure_future(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def attach(self, ctx: Any) -> None:
        if not self.active:
            return
        self._ctx = ctx

        def on_page(page: Any) -> None:
            self._spawn(self._attach_page(page))

        self._on_page_cb = on_page
        ctx.on("page", on_page)
        for page in list(getattr(ctx, "pages", []) or []):
            await self._attach_page(page)

    async def detach(self) -> None:
        ctx = self._ctx
        if ctx is not None and self._on_page_cb is not None:
            try:
                ctx.remove_listener("page", self._on_page_cb)
            except Exception:
                pass
        self._ctx = None
        self._on_page_cb = None
        for task in list(self._tasks):
            task.cancel()
        self._tasks.clear()
        for page, (cdp, auth_id) in list(self._sessions.items()):
            try:
                await cdp.send("WebAuthn.removeVirtualAuthenticator", {"authenticatorId": auth_id})
            except Exception:
                pass
            try:
                await cdp.detach()
            except Exception:
                pass
        self._sessions.clear()
        self._watched_pages.clear()

    async def _attach_page(self, page: Any) -> None:
        if not self.active or page in self._watched_pages or self._ctx is None:
            return
        self._watched_pages.add(page)
        try:
            cdp = await self._ctx.new_cdp_session(page)
            await cdp.send("WebAuthn.enable", {"enableUI": False})
            res = await cdp.send("WebAuthn.addVirtualAuthenticator", {"options": dict(AUTHENTICATOR_OPTIONS)})
            auth_id = str(res["authenticatorId"])
        except Exception as e:
            self._watched_pages.discard(page)
            print(f"passkeys attach failed: {e}", file=sys.stderr)
            return

        self._sessions[page] = (cdp, auth_id)
        print(f"passkeys attached (engine={self.engine}, creds={len(self._creds)}, auth_id={auth_id})", file=sys.stderr)

        def on_added(ev: dict) -> None:
            self._spawn(self._on_credential_added(page, ev))

        def on_asserted(ev: dict) -> None:
            self._spawn(self._on_credential_asserted(ev))

        def on_close(*_args: Any) -> None:
            self._sessions.pop(page, None)
            self._watched_pages.discard(page)

        cdp.on("WebAuthn.credentialAdded", on_added)
        cdp.on("WebAuthn.credentialAsserted", on_asserted)
        try:
            page.on("close", on_close)
        except Exception:
            pass

        for cred in list(self._creds.values()):
            await self._add_to_session(cdp, auth_id, cred)

    async def _add_to_session(self, cdp: Any, auth_id: str, cred: dict) -> None:
        try:
            await cdp.send("WebAuthn.addCredential", {"authenticatorId": auth_id, "credential": dict(cred)})
        except Exception as e:
            msg = str(e).lower()
            if "already exists" not in msg and "duplicate" not in msg:
                print(f"passkeys addCredential failed: {e}", file=sys.stderr)

    async def _on_credential_added(self, source_page: Any, ev: dict) -> None:
        raw = (ev or {}).get("credential")
        if not isinstance(raw, dict):
            return
        cred = _normalize_cred(raw)
        if cred is None:
            return
        key = _cred_key(cred["rpId"], cred["credentialId"])
        existing = self._creds.get(key)
        if existing is not None and existing["signCount"] >= cred["signCount"]:
            return
        self._creds[key] = cred
        # Mirror new passkey into any other open tabs.
        for page, (cdp, auth_id) in list(self._sessions.items()):
            if page is source_page:
                continue
            await self._add_to_session(cdp, auth_id, cred)
        # Keep any display name field Chromium may include for UI labeling.
        payload = dict(cred)
        for extra in ("userName", "userDisplayName"):
            if isinstance(raw.get(extra), str) and raw[extra].strip():
                payload[extra] = raw[extra].strip()
        try:
            await self.ask_fn("passkey_save", {"credential": payload})
            print(f"passkeys saved ({cred['rpId']})", file=sys.stderr)
        except Exception as e:
            print(f"passkeys save failed: {e}", file=sys.stderr)

    async def _on_credential_asserted(self, ev: dict) -> None:
        raw = (ev or {}).get("credential")
        if not isinstance(raw, dict):
            return
        key = _cred_key(raw.get("rpId"), raw.get("credentialId"))
        sign_count = max(0, int(raw.get("signCount") or 0))
        existing = self._creds.get(key)
        if existing is not None:
            if sign_count <= existing["signCount"]:
                return
            existing["signCount"] = sign_count
        if not key[0] or not key[1]:
            return
        try:
            await self.ask_fn(
                "passkey_asserted",
                {"rp_id": key[0], "credential_id": key[1], "sign_count": sign_count},
            )
        except Exception as e:
            print(f"passkeys sign_count update failed: {e}", file=sys.stderr)

    async def remove(self, rp_id: str, credential_id: str) -> None:
        key = _cred_key(rp_id, credential_id)
        self._creds.pop(key, None)
        for _page, (cdp, auth_id) in list(self._sessions.items()):
            try:
                await cdp.send(
                    "WebAuthn.removeCredential",
                    {"authenticatorId": auth_id, "credentialId": credential_id},
                )
            except Exception:
                pass
