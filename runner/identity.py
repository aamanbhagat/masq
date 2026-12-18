"""Steps that change the profile a flow runs in: New fingerprint, Change proxy, New Mobilerun proxy.

The change itself is made by Masq's core, which owns the stored profile: the step asks it (World.ask, an `ask`
event that the core answers on this runner's input) and gets the profile back as it is now. Then, unless the step
says to leave it for the next launch, the browser is closed and opened again with it (World.reopen), in this same
runner, so the flow carries on at the next step with its variables, its loops and its place in them.
"""
from __future__ import annotations

from typing import Any

from flow import FlowError, Run, first_line, to_text

# A new Mobilerun proxy is waited for this long by default, at most MOST (seconds; the core caps it too).
MOBILERUN_WAIT, MOBILERUN_MOST = 120, 300


def _world(run: Run) -> Any:
    w = run.world
    if w is None or getattr(w, "phone", None) is not None:
        raise FlowError("failed", "This step changes a profile's own browser: it can't run on a phone or a cloud browser.")
    if w.ask is None:
        raise FlowError("failed", "This step works only in a flow run by Masq, in a profile's browser.")
    return w


def _yes(v: Any, default: bool = True) -> bool:
    if v is None or v == "":
        return default
    if isinstance(v, str):
        return v.strip().lower() not in ("false", "no", "0", "off")
    return bool(v)


LATER = " It takes effect the next time the browser opens."


async def _change(run: Run, change: dict, reopen: bool, done: str, later: str = LATER) -> dict:
    """`later` is said when the browser isn't opened again: empty when nothing on the profile changed (a proxy only
    added to the list)."""
    w = _world(run)
    try:
        answer = await w.ask("profile_change", {"change": change})
    except FlowError:
        raise
    except Exception as e:      # the core's own words: no free proxy, Mobilerun refused, a bad address
        raise FlowError("failed", str(e)) from None
    if reopen:
        run.log(f"{done} Opening the browser again with it…")
        try:
            await w.reopen(answer["profile"])
        except Exception as e:
            raise FlowError("failed", f"{done} But the browser couldn't open again with it: {first_line(e)}") from None
        run.log("The browser is open again; the flow carries on.")
    else:
        run.log(done + later)
    return answer


async def do_new_seed(run: Run, _step: dict, p: dict) -> None:
    answer = await _change(run, {"kind": "seed"}, _yes(p.get("reopen")), "The profile has a new fingerprint.")
    if p.get("into"):
        run.set_var(p["into"], answer.get("seed"))


async def do_set_proxy(run: Run, _step: dict, p: dict) -> None:
    use = to_text(p.get("use") or "random").strip()
    change: dict = {"kind": "proxy", "use": use}
    if use == "pool":
        change["proxy_id"] = to_text(p.get("proxy")).strip()
    elif use == "random":
        change.update(unused=_yes(p.get("unused")), working=_yes(p.get("working"), False), country=to_text(p.get("country")).strip())
    elif use == "address":
        change["address"] = to_text(p.get("address")).strip()
    done = {"none": "The profile now goes online without a proxy.", "ip": "The proxy has a new IP."}.get(use, "The profile has another proxy.")
    # A new IP is the proxy's own, so it is in use at once; what was set from the old one when the browser opened isn't.
    later = " The browser's time zone and language follow it the next time it opens." if use == "ip" else LATER
    answer = await _change(run, change, _yes(p.get("reopen")), done, later)
    if answer.get("proxy"):
        ip = ((answer.get("check") or {}).get("ip"))
        run.log(f"Proxy: {answer['proxy']}" + (f", IP {ip}" if ip else ""))
    if p.get("into"):
        run.set_var(p["into"], answer.get("proxy") or "")


async def do_mobilerun_proxy(run: Run, _step: dict, p: dict) -> None:
    country = to_text(p.get("country")).strip()
    if not country:
        raise FlowError("value", "Choose the country for the Mobilerun proxy.")
    wait = int(min(MOBILERUN_MOST, max(10, run.seconds(p.get("wait") or str(MOBILERUN_WAIT)))))
    use = _yes(p.get("use"))
    run.log(f"Asking Mobilerun for a new residential proxy in {country.upper()}…")
    answer = await _change(run, {"kind": "mobilerun", "country": country, "wait": wait, "use": use}, use and _yes(p.get("reopen")),
                           "The new Mobilerun proxy is in your list" + (" and on this profile." if use else "."), LATER if use else "")
    run.log(f"Proxy: {answer.get('proxy')}")
    if p.get("into"):
        run.set_var(p["into"], answer.get("proxy") or "")


HANDLERS = {"new_seed": do_new_seed, "set_proxy": do_set_proxy, "mobilerun_proxy": do_mobilerun_proxy}
