"""A profile's saved logins as a flow reads them: `{{ logins["example.com"].username }}`, `.password`, `.code`.

The app sends them unlocked for this run only. Every password is a secret of the run from the start (shown as •••
in its log and typed exactly); a 2FA code is worked out at the moment it is read, so it is the one the site expects
right then, and becomes a secret too.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import struct
import time
from typing import Any


def code_at(totp: dict, unix: float) -> str:
    """RFC 6238: the code for a 2FA secret at a moment."""
    secret = totp["secret"]
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    digits, period = int(totp.get("digits") or 6), int(totp.get("period") or 30)
    algo = {"SHA256": hashlib.sha256, "SHA512": hashlib.sha512}.get(str(totp.get("algorithm") or "SHA1").upper(), hashlib.sha1)
    h = hmac.new(key, struct.pack(">Q", int(unix) // period), algo).digest()
    o = h[-1] & 0x0F
    n = struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF
    return str(n % 10 ** digits).zfill(digits)


def site_key(s: str) -> str:
    """The site part of an address, as the app keeps it: `https://www.Example.com/login` is `example.com`."""
    s = str(s or "").strip().lower()
    if "://" in s:
        s = s.split("://", 1)[1]
    for c in "/?#":
        s = s.split(c, 1)[0]
    s = s.rsplit("@", 1)[-1]
    host, _, port = s.rpartition(":")
    if host and port.isdigit():
        s = host
    if s.startswith("www."):
        s = s[4:]
    return s.rstrip(".")


class Login(dict):
    """username and password as plain keys; `code` made when read."""

    def __init__(self, site: str, data: dict, owner: "Logins"):
        super().__init__(site=site, username=data.get("username") or "", password=data.get("password") or "")
        self._totp = data.get("totp")
        self._owner = owner

    def get(self, key: Any, default: Any = None) -> Any:
        if key == "code":
            if not self._totp:
                from flow import ExprError
                raise ExprError(f"The login for {self['site']} has no 2FA secret. Add one in the profile's Logins tab.")
            code = code_at(self._totp, time.time())
            self._owner.keep_secret(code)
            return code
        return super().get(key, default)

    def __getitem__(self, key: Any) -> Any:
        return self.get(key) if key == "code" else super().__getitem__(key)


class Logins(dict):
    """The profile's logins by site. A site is found however its address is written."""

    def __init__(self, logins: dict | None, error: str | None = None):
        super().__init__()
        self.error = error
        self.keep_secret = lambda value: None     # the run's, once there is one
        for site, data in (logins or {}).items():
            if isinstance(data, dict):
                super().__setitem__(site_key(site), Login(site_key(site), data, self))

    def secrets(self) -> list[str]:
        return [login["password"] for login in self.values() if login["password"]]

    def get(self, key: Any, default: Any = None) -> Any:
        found = super().get(site_key(key))
        if found is not None:
            return found
        from flow import ExprError
        if self.error:
            raise ExprError(f"The profile's saved logins couldn't be unlocked: {self.error}")
        known = ", ".join(sorted(self)) or "none yet"
        raise ExprError(f"This profile has no saved login for {site_key(key) or key!r} (it has: {known}). Add one in the profile's Logins tab.")

    def __getitem__(self, key: Any) -> Any:
        return self.get(key)

    def __contains__(self, key: object) -> bool:
        return super().__contains__(site_key(str(key)))
