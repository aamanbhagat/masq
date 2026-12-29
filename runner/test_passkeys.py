"""Unit tests for runner/passkeys.py using fake Playwright/CDP objects."""
from __future__ import annotations

import asyncio
import unittest

import passkeys


class FakeCDP:
    def __init__(self, auth_id: str):
        self.auth_id = auth_id
        self.calls: list[tuple[str, dict]] = []
        self.handlers: dict[str, list] = {}
        self.detached = False

    def on(self, event: str, cb) -> None:
        self.handlers.setdefault(event, []).append(cb)

    def emit(self, event: str, payload: dict) -> None:
        for cb in list(self.handlers.get(event, [])):
            cb(payload)

    async def send(self, method: str, params: dict | None = None) -> dict:
        self.calls.append((method, params or {}))
        if method == "WebAuthn.addVirtualAuthenticator":
            return {"authenticatorId": self.auth_id}
        return {}

    async def detach(self) -> None:
        self.detached = True


class FakePage:
    def __init__(self):
        self.handlers: dict[str, list] = {}

    def on(self, event: str, cb) -> None:
        self.handlers.setdefault(event, []).append(cb)


class FakeContext:
    def __init__(self, pages=()):
        self.pages = list(pages)
        self.handlers: dict[str, list] = {}
        self.cdps: list[FakeCDP] = []

    def on(self, event: str, cb) -> None:
        self.handlers.setdefault(event, []).append(cb)

    def remove_listener(self, event: str, cb) -> None:
        if event in self.handlers and cb in self.handlers[event]:
            self.handlers[event].remove(cb)

    async def new_cdp_session(self, page: FakePage) -> FakeCDP:
        cdp = FakeCDP(f"auth-{len(self.cdps) + 1}")
        self.cdps.append(cdp)
        return cdp

    def open_page(self) -> FakePage:
        p = FakePage()
        self.pages.append(p)
        for cb in list(self.handlers.get("page", [])):
            cb(p)
        return p


class PasskeyBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_firefox_and_disabled_are_noops(self):
        asked = []

        async def ask(what, payload):
            asked.append((what, payload))
            return {}

        ctx = FakeContext([FakePage()])
        b_ff = passkeys.PasskeyBridge("aliasmode-firefox", [], ask, enabled=True)
        await b_ff.attach(ctx)
        self.assertEqual(ctx.cdps, [])

        b_off = passkeys.PasskeyBridge("aliasmode-chromium", [], ask, enabled=False)
        await b_off.attach(ctx)
        self.assertEqual(ctx.cdps, [])
        self.assertEqual(asked, [])

    async def test_preload_add_mirror_assert_remove_and_reattach(self):
        asked: list[tuple[str, dict]] = []

        async def ask(what, payload):
            asked.append((what, payload))
            return {}

        initial = [{
            "credentialId": "Y3JlZDE=",
            "isResidentCredential": True,
            "rpId": "example.com",
            "privateKey": "cHJpdjE=",
            "userHandle": "dXNlcg==",
            "signCount": 2,
        }]
        page1 = FakePage()
        ctx = FakeContext([page1])
        bridge = passkeys.PasskeyBridge("aliasmode-chromium", initial, ask, enabled=True)
        await bridge.attach(ctx)
        self.assertEqual(len(ctx.cdps), 1)
        cdp1 = ctx.cdps[0]
        self.assertEqual(cdp1.calls[0][0], "WebAuthn.enable")
        self.assertEqual(cdp1.calls[1][0], "WebAuthn.addVirtualAuthenticator")
        self.assertEqual(cdp1.calls[2][0], "WebAuthn.addCredential")
        self.assertEqual(cdp1.calls[2][1]["credential"]["credentialId"], "Y3JlZDE=")

        # Open a second tab; it should also get the credential.
        ctx.open_page()
        await asyncio.sleep(0)
        self.assertEqual(len(ctx.cdps), 2)
        cdp2 = ctx.cdps[1]
        self.assertTrue(any(m == "WebAuthn.addCredential" and p["credential"]["credentialId"] == "Y3JlZDE=" for m, p in cdp2.calls))

        # Registering a new passkey on tab 1 saves once and mirrors to tab 2.
        new_cred = {
            "credentialId": "Y3JlZDI=",
            "isResidentCredential": True,
            "rpId": "Example.ORG",
            "privateKey": "cHJpdjI=",
            "userHandle": "YWxpY2U=",
            "signCount": 0,
            "userName": "alice@example.org",
        }
        cdp1.emit("WebAuthn.credentialAdded", {"credential": new_cred})
        cdp1.emit("WebAuthn.credentialAdded", {"credential": new_cred})  # duplicate ignored
        await asyncio.sleep(0)
        saves = [p for w, p in asked if w == "passkey_save"]
        self.assertEqual(len(saves), 1)
        self.assertEqual(saves[0]["credential"]["rpId"], "example.org")
        self.assertEqual(saves[0]["credential"]["userName"], "alice@example.org")
        self.assertTrue(any(m == "WebAuthn.addCredential" and p["credential"]["credentialId"] == "Y3JlZDI=" for m, p in cdp2.calls))

        # Asserting increments signCount monotonically.
        cdp2.emit("WebAuthn.credentialAsserted", {"credential": {"rpId": "example.com", "credentialId": "Y3JlZDE=", "signCount": 5}})
        cdp2.emit("WebAuthn.credentialAsserted", {"credential": {"rpId": "example.com", "credentialId": "Y3JlZDE=", "signCount": 3}})
        await asyncio.sleep(0)
        updates = [p for w, p in asked if w == "passkey_asserted"]
        self.assertEqual(updates, [{"rp_id": "example.com", "credential_id": "Y3JlZDE=", "sign_count": 5}])

        # Removing removes from all live authenticators and from cache.
        await bridge.remove("example.com", "Y3JlZDE=")
        self.assertTrue(any(m == "WebAuthn.removeCredential" and p["credentialId"] == "Y3JlZDE=" for m, p in cdp1.calls))
        self.assertTrue(any(m == "WebAuthn.removeCredential" and p["credentialId"] == "Y3JlZDE=" for m, p in cdp2.calls))

        # Detach + reattach keeps only the remaining credential.
        await bridge.detach()
        self.assertTrue(cdp1.detached and cdp2.detached)
        ctx2 = FakeContext([FakePage()])
        await bridge.attach(ctx2)
        added_after = [p["credential"]["credentialId"] for m, p in ctx2.cdps[0].calls if m == "WebAuthn.addCredential"]
        self.assertEqual(added_after, ["Y3JlZDI="])


if __name__ == "__main__":
    unittest.main()
