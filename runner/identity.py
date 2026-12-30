"""Steps that change the profile a flow runs in: New fingerprint, Change proxy, New Mobilerun proxy.

The change itself is made by Masq's core, which owns the stored profile: the step asks it (World.ask, an `ask`
event that the core answers on this runner's input) and gets the profile back as it is now. Then, unless the step
says to leave it for the next launch, the browser is closed and opened again with it (World.reopen), in this same
runner, so the flow carries on at the next step with its variables, its loops and its place in them.
"""
from __future__ import annotations

from typing import Any

from flow import FlowError, Run, Stopped, first_line, to_text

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
    reopen = _yes(p.get("reopen"))
    w = _world(run)
    try:
        answer = await w.ask("profile_change", {"change": change})
    except FlowError:
        raise
    except Exception as e:
        raise FlowError("failed", str(e)) from None
    unchanged = use in ("none", "pool", "address") and answer.get("changed") is False
    done = {"none": "The profile now goes online without a proxy.", "ip": "The proxy has a new IP."}.get(use, "The profile has another proxy.")
    later = " The browser's time zone and language follow it the next time it opens." if use == "ip" else LATER
    if unchanged:
        run.log("Already on direct connection (no proxy)." if use == "none" else "The profile already uses this proxy.")
    elif reopen:
        run.log(f"{done} Opening the browser again with it…")
        try:
            await w.reopen(answer["profile"])
        except Exception as e:
            raise FlowError("failed", f"{done} But the browser couldn't open again with it: {first_line(e)}") from None
        run.log("The browser is open again; the flow carries on.")
    else:
        run.log(done + later)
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


async def do_clear_data(run: Run, _step: dict, p: dict) -> None:
    w = _world(run)
    raw = p.get("categories")
    if isinstance(raw, str):
        cats = [x.strip() for x in raw.split(",") if x.strip()]
    elif isinstance(raw, list):
        cats = [to_text(x).strip() for x in raw if to_text(x).strip()]
    else:
        cats = []
    if not cats:
        cats = ["cache", "cookies"]
    reopen = _yes(p.get("reopen"), True)
    save_tabs = not any(c in ("session", "everything") for c in cats)
    label = ", ".join(cats)
    got_box: dict[str, Any] = {}

    async def clear_now() -> dict | None:
        answer = await w.ask("profile_clear", {"categories": cats})
        got_box["answer"] = answer
        return answer

    if reopen:
        run.log(f"Closing browser to clear data ({label})…")
        try:
            await w.reopen(w.profile, before_open=clear_now, save_tabs=save_tabs)
        except FlowError:
            raise
        except Exception as e:
            raise FlowError("failed", f"Couldn't clear profile data: {first_line(e)}") from None
        removed = (got_box.get("answer") or {}).get("removed", 0)
        if p.get("into"):
            run.set_var(p["into"], removed)
        run.log(f"Cleared {removed} item(s) ({label}). Browser is open again.")
    else:
        run.log(f"Closing browser and clearing data ({label})…")
        try:
            await w.close_and_clear(clear_now, save_tabs=save_tabs)
        except FlowError:
            raise
        except Exception as e:
            raise FlowError("failed", f"Couldn't clear profile data: {first_line(e)}") from None
        removed = (got_box.get("answer") or {}).get("removed", 0)
        if p.get("into"):
            run.set_var(p["into"], removed)
        run.log(f"Cleared {removed} item(s) ({label}).")
        raise Stopped(True, f"Cleared {removed} item(s) ({label})", close=True)


async def do_search_db(run: Run, _step: dict, p: dict) -> None:
    """Queries Masq's SQLite search ledger (parallel lease queue, daily click caps, proxy cooldowns).
    Returns {"available": False} gracefully when running standalone outside Masq."""
    w = run.world
    op = to_text(p.get("op")).strip()
    into = to_text(p.get("into")).strip()
    if w is None or getattr(w, "ask", None) is None or not op:
        if into:
            run.set_var(into, {"available": False})
        return
    req: dict[str, Any] = {"op": op}
    for key in ("flow_id", "round", "keyword", "keywords", "owner", "lease_sec", "done", "date", "proxy", "cooldown_min", "reason"):
        if key in p and p.get(key) not in (None, ""):
            req[key] = p.get(key)
    try:
        answer = await w.ask("search_ledger", req)
    except Exception:
        answer = {"available": False}
    if into:
        run.set_var(into, answer if isinstance(answer, dict) else {"available": False})


HANDLERS = {"new_seed": do_new_seed, "set_proxy": do_set_proxy, "mobilerun_proxy": do_mobilerun_proxy, "clear_data": do_clear_data, "search_db": do_search_db}
