"""Flows: the step language of Masq's automator, and the executor that runs it.

A flow is a tree of steps. Plain steps do one thing (click, type, read); block steps hold other steps
in branches (If, Loop, Retry, Try, Group, Switch). Text fields may contain `{{ expressions }}` over
the flow's variables. Expressions are parsed with Python's own parser and evaluated by a whitelist
walker here: nothing is ever passed to eval or exec.

This file is the browser-free core (expressions, variables, control flow, errors, events). What each
browser action does lives in actions.py.
"""
from __future__ import annotations

import ast
import asyncio
import base64
import ipaddress
import json
import math
import random
import re
import secrets
import string
import time
import uuid
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import quote, unquote, urlparse

MAX_EXPR = 4000        # characters in one expression
MAX_NODES = 600        # syntax nodes in one expression
MAX_ITEMS = 200_000    # items or characters an expression may build
MAX_INT_BITS = 10_000  # about 3000 digits: past that, a whole number takes long to work with or to show
MAX_SIZE = 20_000_000  # characters and items one value may hold altogether, nested
MAX_DEPTH = 20         # flows calling flows
MAX_ROUNDS = 10_000    # rounds of one loop unless the loop says otherwise
MAX_STEPS = 2_000_000  # steps in one run
STEP_TIMEOUT = 30.0     # seconds a step waits on the page (an element to appear) unless it says otherwise
STEP_CEILING = 3600.0   # no single step runs longer than this, whatever it is doing


# ---------------------------------------------------------------------------
# Errors and control signals
# ---------------------------------------------------------------------------

class ExprError(ValueError):
    """A problem in an expression, worded for the person who wrote it."""


def first_line(e: BaseException) -> str:
    """An error's first line, or its kind when it has no text (a timeout often has none)."""
    text = str(e).strip()
    return text.splitlines()[0] if text else type(e).__name__


class FlowError(Exception):
    """A step failed. `kind`: timeout, not_found, navigation, challenge, script, value, failed, limit."""

    def __init__(self, kind: str, message: str, step: str | None = None):
        super().__init__(message)
        self.kind, self.message, self.step = kind, message, step

    def as_value(self) -> dict:
        return {"type": self.kind, "message": self.message, "step": self.step}


class Stopped(Exception):
    """The person stopped the run, or the flow reached a Stop step."""

    def __init__(self, ok: bool = False, message: str = "", by_user: bool = False, close: bool = False):
        super().__init__(message)
        self.ok, self.message, self.by_user = ok, message, by_user
        self.close = close        # a Close the browser step: whoever runs the flow closes the browser after it


class _Break(Exception):
    pass


class _Continue(Exception):
    pass


class _Return(Exception):
    def __init__(self, values: dict):
        self.values = values


# ---------------------------------------------------------------------------
# Expressions
# ---------------------------------------------------------------------------

def to_text(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    if isinstance(v, (list, dict)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


def to_number(v: Any) -> float | int:
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, str):
        # Commas that group digits (1,299 and 1,00,000) are dropped; "0,5" is no number rather than 5.
        s = v.strip().replace(",", "") if re.fullmatch(r"\s*-?\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?\s*", v) else v.strip()
        try:
            return int(s)
        except ValueError:
            try:
                f = float(s)
                if math.isfinite(f):      # "nan", "inf" and "1e999" are words or overflow, not numbers to work with
                    return f
            except ValueError:
                pass
    raise ExprError(f"{to_text(v)!r} is not a number")


def truthy(v: Any) -> bool:
    if isinstance(v, str):
        return v.strip().lower() not in ("", "false", "0", "no", "null", "none")
    return bool(v)


def _numeric(v: Any) -> bool:
    """A number, or a text `to_number` reads as one ("1,299", ".5"), so arithmetic and comparison agree with it."""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return True
    if not isinstance(v, str) or not v.strip():
        return False
    try:
        to_number(v)
        return True
    except ExprError:
        return False


def _pair(a: Any, b: Any) -> tuple[Any, Any]:
    """A number and a numeric text compare as numbers ("5" > 3), so values read from pages just work."""
    na, nb = isinstance(a, (int, float)) and not isinstance(a, bool), isinstance(b, (int, float)) and not isinstance(b, bool)
    if na and isinstance(b, str) and _numeric(b):
        return a, to_number(b)
    if nb and isinstance(a, str) and _numeric(a):
        return to_number(a), b
    return a, b


def _sized(v: Any) -> Any:
    if isinstance(v, (str, list, dict)) and len(v) > MAX_ITEMS:
        raise ExprError("That would build a value that is too large.")
    return v


def _weight(v: Any, cap: int = MAX_SIZE) -> int:
    """About how much a value holds, nested: characters plus items. Stops counting past `cap`."""
    total, todo = 0, [v]
    while todo and total <= cap:
        x = todo.pop()
        total += 1
        if isinstance(x, str):
            total += len(x)
        elif isinstance(x, (list, tuple)):
            todo.extend(x)
        elif isinstance(x, dict):
            total += sum(len(str(k)) for k in x)
            todo.extend(x.values())
    return total


def _too_big(size: int) -> None:
    if size > MAX_SIZE:
        raise ExprError("That would build a value that is too large.")


def _replace(v: Any, a: Any, b: Any) -> str:
    v, a, b = to_text(v), to_text(a), to_text(b)
    _too_big(len(v) + (v.count(a) if a else len(v) + 1) * len(b))   # checked before it is built
    return v.replace(a, b)


def _join(v: Any, sep: Any = "") -> str:
    parts, sep = [to_text(x) for x in (v or [])], to_text(sep)
    _too_big(sum(map(len, parts)) + len(sep) * max(0, len(parts) - 1))
    return sep.join(parts)


def _date(v: Any) -> datetime:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return datetime.fromtimestamp(v)
    s = to_text(v).strip()
    try:
        # Python 3.9 (what the runner may be built with) reads only 3 or 6 digits of a second's fraction, so a time
        # from an API with 9 ("...05.123456789Z") or 1 or 2 wasn't a date at all: they go as 6.
        iso = re.sub(r"(?<=:\d\d)\.(\d+)", lambda m: "." + (m.group(1) + "000000")[:6], s.replace("Z", "+00:00"), count=1)
        return datetime.fromisoformat(iso)
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%d %b %Y", "%d %B %Y", "%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    raise ExprError(f"{s!r} is not a date I can read; give parse_date a format, like parse_date(text, '%d.%m.%Y')")


def _fmt(template: Any, *args: Any, **named: Any) -> str:
    """format("{} of {}", a, b): placeholders only, never attribute or index access."""
    out, auto = [], 0
    for part in re.split(r"(\{[^{}]*\})", to_text(template)):
        if part.startswith("{") and part.endswith("}"):
            key = part[1:-1].strip()
            if key == "":
                if auto >= len(args):
                    raise ExprError("format() has more {} than values")
                out.append(to_text(args[auto]))
                auto += 1
            elif key.isdigit():
                if int(key) >= len(args):
                    raise ExprError(f"format() has no value {key}")
                out.append(to_text(args[int(key)]))
            elif key.isidentifier() and key in named:
                out.append(to_text(named[key]))
            else:
                raise ExprError(f"format() can't fill {part}")
        else:
            out.append(part)
    return "".join(out)


def _regex(pattern: Any) -> "re.Pattern[str]":
    try:
        return re.compile(to_text(pattern))
    except re.error as e:
        raise ExprError(f"The pattern {to_text(pattern)!r} isn't valid: {e}")


def _extract(pattern: Any, text: Any, group: Any = None) -> Any:
    m = _regex(pattern).search(to_text(text))
    if not m:
        return None
    if group is not None:
        return m.group(int(group) if _numeric(group) else to_text(group))
    return m.group(1) if m.re.groups else m.group(0)


def _extract_all(pattern: Any, text: Any) -> list:
    rx = _regex(pattern)
    return [(m.group(1) if rx.groups == 1 else list(m.groups()) if rx.groups else m.group(0)) for m in rx.finditer(to_text(text))][:MAX_ITEMS]


def _slice(v: Any, start: Any = 0, end: Any = None) -> Any:
    if not isinstance(v, (str, list)):
        v = to_text(v)
    return v[int(to_number(start)): None if end is None else int(to_number(end))]


def _range(*a: Any) -> list:
    n = [int(to_number(x)) for x in a]
    r = range(*n)
    if len(r) > MAX_ITEMS:
        raise ExprError("That range is too long.")
    return list(r)


def _url_part(url: Any, part: Any = "host") -> Any:
    u = urlparse(to_text(url))
    parts = {"scheme": u.scheme, "host": u.hostname or "", "port": u.port, "path": u.path, "query": u.query, "hash": u.fragment,
             "origin": f"{u.scheme}://{u.netloc}" if u.scheme else ""}
    key = to_text(part)
    if key not in parts:
        raise ExprError(f"url_part() knows {', '.join(parts)}; not {key!r}")
    return parts[key]


def _sort(v: Any, key: Any = None, reverse: Any = False) -> list:
    items = list(v or [])
    k = to_text(key) if key is not None else None

    def rank(x: Any) -> tuple:
        x = x.get(k) if k and isinstance(x, dict) else x
        return (0, to_number(x), "") if _numeric(x) else (1, 0, to_text(x).lower())

    return sorted(items, key=rank, reverse=truthy(reverse))


def _unique(v: Any) -> list:
    seen, out = set(), []
    for x in v or []:
        k = json.dumps(x, sort_keys=True, default=str)
        if k not in seen:
            seen.add(k)
            out.append(x)
    return out


def _is_empty(v: Any) -> bool:
    return v is None or (isinstance(v, (str, list, dict)) and len(v.strip() if isinstance(v, str) else v) == 0)


def _title(v: Any) -> str:
    """Each word with a capital: "it's the 3rd" → "It's The 3rd" (Python's own title() gives "It'S The 3Rd")."""
    return re.sub(r"\w[\w'’]*", lambda m: m.group(0)[:1].upper() + m.group(0)[1:].lower(), to_text(v))


def _days_between(a: Any, b: Any) -> float:
    a, b = _date(a), _date(b)
    if (a.tzinfo is None) != (b.tzinfo is None):   # only one names its time zone: the other is this computer's time
        a, b = a.astimezone(), b.astimezone()
    return (b - a).total_seconds() / 86400


def _among(v: Any, items: list) -> bool:
    """Whether a list holds a value: "5" and 5 are the same one, as they are when compared by themselves."""
    return v in items or (_numeric(v) and (to_number(v) if isinstance(v, str) else to_text(v)) in items)


def _add_time(d: Any, days: Any = 0, hours: Any = 0, minutes: Any = 0, seconds: Any = 0) -> str:
    return (_date(d) + timedelta(days=to_number(days), hours=to_number(hours), minutes=to_number(minutes), seconds=to_number(seconds))).isoformat(timespec="seconds")


def _round(v: Any, n: Any = 0) -> float | int:
    """Halves go away from zero (2.5 → 3, -2.5 → -3), as on paper, not to the even neighbour as Python's round does."""
    x, places = to_number(v), int(to_number(n))
    if isinstance(x, float) and not math.isfinite(x):
        return x
    q = Decimal(str(x)).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    return int(q) if places <= 0 else float(q)


def _type_of(v: Any) -> str:
    return ("empty" if v is None else "true/false" if isinstance(v, bool) else "number" if isinstance(v, (int, float))
            else "text" if isinstance(v, str) else "list" if isinstance(v, list) else "object")


def _get(o: Any, key: Any, default: Any = None) -> Any:
    if isinstance(o, dict):
        return o.get(to_text(key), default)
    if isinstance(o, (list, str)) and _numeric(key):
        i = int(to_number(key))
        return o[i] if -len(o) <= i < len(o) else default
    return default


def _tz_now_minute(tz: Any = "") -> int:
    name = to_text(tz).strip()
    if name:
        try:
            from zoneinfo import ZoneInfo

            now_dt = datetime.now(ZoneInfo(name))
            return now_dt.hour * 60 + now_dt.minute
        except Exception:
            pass
    now_dt = datetime.now()
    return now_dt.hour * 60 + now_dt.minute


FUNCTIONS: dict[str, Callable[..., Any]] = {
    # text
    "len": lambda v: len(v) if isinstance(v, (str, list, dict)) else len(to_text(v)),
    "lower": lambda v: to_text(v).lower(), "upper": lambda v: to_text(v).upper(), "title": _title,
    "trim": lambda v: to_text(v).strip(),
    "replace": _replace,
    "split": lambda v, sep=None: to_text(v).split(None if sep is None else to_text(sep)),
    "lines": lambda v: [ln for ln in to_text(v).splitlines() if ln.strip()],
    "join": _join,
    "contains": lambda v, x: _among(x, v) if isinstance(v, list) else (x in v) if isinstance(v, dict) else to_text(x) in to_text(v),
    "starts_with": lambda v, x: to_text(v).startswith(to_text(x)), "ends_with": lambda v, x: to_text(v).endswith(to_text(x)),
    "slice": _slice,
    "pad_left": lambda v, n, ch=" ": to_text(v).rjust(min(int(to_number(n)), 10_000), to_text(ch)[:1] or " "),
    "pad_right": lambda v, n, ch=" ": to_text(v).ljust(min(int(to_number(n)), 10_000), to_text(ch)[:1] or " "),
    "format": _fmt,
    # patterns
    "regex_test": lambda p, v: bool(_regex(p).search(to_text(v))),
    "regex_extract": _extract, "regex_extract_all": _extract_all,
    "regex_replace": lambda p, v, r: _sized(_regex(p).sub(to_text(r), to_text(v))),
    # numbers
    "number": to_number, "int": lambda v: int(to_number(v)), "float": lambda v: float(to_number(v)),
    "text": to_text, "str": to_text, "bool": truthy,
    "round": lambda v, n=0: _round(v, n),
    "abs": lambda v: abs(to_number(v)), "floor": lambda v: math.floor(to_number(v)), "ceil": lambda v: math.ceil(to_number(v)),
    "min": lambda *a: min(to_number(x) for x in (a[0] if len(a) == 1 and isinstance(a[0], list) else a)),
    "max": lambda *a: max(to_number(x) for x in (a[0] if len(a) == 1 and isinstance(a[0], list) else a)),
    "sum": lambda v: sum(to_number(x) for x in (v or [])),
    # lists and objects
    "first": lambda v, default=None: v[0] if v else default, "last": lambda v, default=None: v[-1] if v else default,
    "sort": _sort, "reverse": lambda v: (v[::-1] if isinstance(v, (str, list)) else list(v or [])[::-1]), "unique": _unique,
    "range": _range, "index_of": lambda v, x: (v.index(x) if x in v else -1) if isinstance(v, list) else to_text(v).find(to_text(x)),
    "count": lambda v, x: v.count(x) if isinstance(v, list) else to_text(v).count(to_text(x)),
    "keys": lambda o: list(o.keys()) if isinstance(o, dict) else [], "values": lambda o: list(o.values()) if isinstance(o, dict) else [],
    "get": _get, "has": lambda o, k: (to_text(k) in o) if isinstance(o, dict) else False,
    "is_empty": _is_empty, "default": lambda v, d: d if _is_empty(v) else v, "type_of": _type_of,
    "json_parse": lambda v: json.loads(to_text(v)), "json_text": lambda v, pretty=False: json.dumps(v, ensure_ascii=False, indent=2 if truthy(pretty) else None),
    # dates
    "now": lambda fmt=None: datetime.now().isoformat(timespec="seconds") if fmt is None else datetime.now().strftime(to_text(fmt)),
    "tz_now_minute": _tz_now_minute,
    "today": lambda: datetime.now().strftime("%Y-%m-%d"), "timestamp": lambda: int(time.time()),
    "format_date": lambda d, fmt="%Y-%m-%d %H:%M": _date(d).strftime(to_text(fmt)),
    "parse_date": lambda v, fmt=None: (_date(v) if fmt is None else datetime.strptime(to_text(v).strip(), to_text(fmt))).isoformat(timespec="seconds"),
    "add_time": _add_time, "days_between": _days_between,
    # random
    "random_int": lambda a, b: random.randint(*sorted((int(to_number(a)), int(to_number(b))))),
    "random_float": lambda a=0, b=1: random.uniform(to_number(a), to_number(b)),
    "random_choice": lambda v: random.choice(list(v)) if v else None,
    "shuffle": lambda v: random.sample(list(v or []), len(v or [])), "uuid": lambda: str(uuid.uuid4()),
    # web
    "url_encode": lambda v: quote(to_text(v), safe=""), "url_decode": lambda v: unquote(to_text(v)), "url_part": _url_part,
    "base64_encode": lambda v: base64.b64encode(to_text(v).encode()).decode(),
    "base64_decode": lambda v: base64.b64decode(to_text(v)).decode("utf-8", "replace"),
}

CONSTANTS = {"true": True, "false": False, "null": None, "none": None, "True": True, "False": False, "None": None}

_BIN = {
    ast.Sub: lambda a, b: to_number(a) - to_number(b), ast.Div: lambda a, b: to_number(a) / to_number(b),
    ast.FloorDiv: lambda a, b: to_number(a) // to_number(b), ast.Mod: lambda a, b: to_number(a) % to_number(b),
}


def _add(a: Any, b: Any) -> Any:
    if isinstance(a, list) and isinstance(b, list):
        return _sized(a + b)
    if _numeric(a) and _numeric(b) and not (isinstance(a, str) and isinstance(b, str)):
        return to_number(a) + to_number(b)
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a + b
    return _sized(to_text(a) + to_text(b))  # anything else joins as text


def _mul(a: Any, b: Any) -> Any:
    if isinstance(a, (str, list)) and not _numeric(a):
        n = max(int(to_number(b)), 0)
        if len(a) * n > MAX_ITEMS:
            raise ExprError("That would build a value that is too large.")
        _too_big(_weight(a) * n)      # a list of long texts repeated is large though it has few items
        return a * n
    product = to_number(a) * to_number(b)
    if isinstance(product, int) and product.bit_length() > MAX_INT_BITS:    # squaring a number again and again in a loop
        raise ExprError("That number is too big.")
    return product


def _compare(op: ast.cmpop, a: Any, b: Any) -> bool:
    if isinstance(op, (ast.In, ast.NotIn)):
        inside = (to_text(a) in b) if isinstance(b, str) else _among(a, b) if isinstance(b, list) else (a in b) if isinstance(b, dict) else False
        return inside if isinstance(op, ast.In) else not inside
    a, b = _pair(a, b)
    if isinstance(op, ast.Eq):
        return a == b
    if isinstance(op, ast.NotEq):
        return a != b
    if isinstance(a, str) != isinstance(b, str):  # ordering text against a number: compare as text
        a, b = to_text(a), to_text(b)
    try:
        if isinstance(op, ast.Lt):
            return a < b
        if isinstance(op, ast.LtE):
            return a <= b
        if isinstance(op, ast.Gt):
            return a > b
        if isinstance(op, ast.GtE):
            return a >= b
    except TypeError:
        raise ExprError(f"Can't compare {_type_of(a)} with {_type_of(b)}")
    raise ExprError("That comparison isn't supported.")


def parse(src: str) -> ast.expr:
    src = src.strip()
    if len(src) > MAX_EXPR:
        raise ExprError("That expression is too long.")
    try:
        tree = ast.parse(src, mode="eval")
    except SyntaxError as e:
        raise ExprError(f"Can't read the expression {src!r}: {e.msg}")
    if sum(1 for _ in ast.walk(tree)) > MAX_NODES:
        raise ExprError("That expression is too complex.")
    return tree.body


def names_in(src: str) -> set[str]:
    """The variables an expression reads (for the check before a run)."""
    tree = parse(src)
    called = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    return {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and id(n) not in called and n.id not in CONSTANTS}


def evaluate(src: str, lookup: Callable[[str], Any]) -> Any:
    """The value of one expression. `lookup(name)` supplies variables and raises ExprError for unknown ones."""

    def ev(n: ast.AST) -> Any:
        if isinstance(n, ast.Constant):
            if isinstance(n.value, (str, int, float, bool)) or n.value is None:
                return n.value
            raise ExprError("That kind of value isn't supported.")
        if isinstance(n, ast.Name):
            return CONSTANTS[n.id] if n.id in CONSTANTS else lookup(n.id)
        if isinstance(n, ast.BinOp):
            a, b = ev(n.left), ev(n.right)
            if isinstance(n.op, ast.Add):
                return _add(a, b)
            if isinstance(n.op, ast.Mult):
                return _mul(a, b)
            f = _BIN.get(type(n.op))
            if not f:
                raise ExprError("That operator isn't supported. Use + - * / // %.")
            try:
                return f(a, b)
            except ZeroDivisionError:
                raise ExprError("Division by zero.")
        if isinstance(n, ast.UnaryOp):
            v = ev(n.operand)
            if isinstance(n.op, ast.Not):
                return not truthy(v)
            if isinstance(n.op, ast.USub):
                return -to_number(v)
            if isinstance(n.op, ast.UAdd):
                return to_number(v)
            raise ExprError("That operator isn't supported.")
        if isinstance(n, ast.BoolOp):
            v: Any = None
            for part in n.values:
                v = ev(part)
                if truthy(v) != isinstance(n.op, ast.And):  # and stops at the first false, or at the first true
                    return v
            return v
        if isinstance(n, ast.Compare):
            left = ev(n.left)
            for op, right_node in zip(n.ops, n.comparators):
                right = ev(right_node)
                if not _compare(op, left, right):
                    return False
                left = right
            return True
        if isinstance(n, ast.IfExp):
            return ev(n.body) if truthy(ev(n.test)) else ev(n.orelse)
        if isinstance(n, (ast.List, ast.Tuple)):
            return [ev(x) for x in n.elts]
        if isinstance(n, ast.Dict):
            out: dict = {}
            for k, v in zip(n.keys, n.values):
                if k is None:                       # {**other, ...}
                    spread = ev(v)
                    if not isinstance(spread, dict):
                        raise ExprError("Only an object can be spread into an object with **.")
                    out.update(spread)
                else:
                    out[to_text(ev(k))] = ev(v)
            return _sized(out)
        if isinstance(n, ast.Attribute):  # a.b reads a key of an object, nothing else
            o = ev(n.value)
            if isinstance(o, dict):
                return o.get(n.attr)
            if o is None:
                return None
            raise ExprError(f".{n.attr} needs an object, and this is {_type_of(o)}. For text use functions such as upper(x).")
        if isinstance(n, ast.Subscript):
            o = ev(n.value)
            if isinstance(n.slice, ast.Slice):
                lo, hi, st = (None if x is None else int(to_number(ev(x))) for x in (n.slice.lower, n.slice.upper, n.slice.step))
                if not isinstance(o, (str, list)):
                    raise ExprError("Only text and lists can be sliced.")
                return o[lo:hi:st]
            key = ev(n.slice)
            if isinstance(o, dict):
                return o.get(to_text(key))
            if isinstance(o, (list, str)):
                i = int(to_number(key))
                if not -len(o) <= i < len(o):
                    raise ExprError(f"There is no item {i}: it has {len(o)}.")
                return o[i]
            if o is None:
                return None
            raise ExprError(f"Can't take [{to_text(key)}] of {_type_of(o)}.")
        if isinstance(n, ast.Call):
            if not isinstance(n.func, ast.Name) or n.func.id not in FUNCTIONS:
                name = n.func.id if isinstance(n.func, ast.Name) else "that"
                raise ExprError(f"There is no function called {name}.")
            if any(isinstance(a, ast.Starred) for a in n.args) or any(k.arg is None for k in n.keywords):
                raise ExprError("That way of passing values isn't supported.")
            try:
                return _sized(FUNCTIONS[n.func.id](*[ev(a) for a in n.args], **{k.arg: ev(k.value) for k in n.keywords}))
            except ExprError:
                raise
            except (TypeError, ValueError, IndexError, KeyError, ArithmeticError, OSError, re.error) as e:
                raise ExprError(f"{n.func.id}(): {e}")
        raise ExprError("That kind of expression isn't supported.")

    try:
        return ev(parse(src))
    except ExprError:
        raise
    except (TypeError, ValueError, ArithmeticError, re.error) as e:     # `[1] in {...}`, `x[::0]`: said as a value error
        raise ExprError(f"Can't work out {src.strip()!r}: {e}")


def _templates(text: str) -> list[tuple[int, int, str]]:
    """The `{{ expression }}` parts of `text`: (start, end, expression). An expression may hold braces and
    strings of its own (`{{ {"a": {"b": 1}}["a"] }}`, `{{ "}}" }}`), so it ends at the first `}}` outside them."""
    out: list[tuple[int, int, str]] = []
    i = text.find("{{")
    while i >= 0:
        j, depth, quote, end = i + 2, 0, None, -1
        while j < len(text):
            c = text[j]
            if quote:
                if c == "\\":
                    j += 1
                elif c == quote:
                    quote = None
            elif c in "'\"":
                quote = c
            elif c == "{":
                depth += 1
            elif c == "}":
                if depth == 0 and text.startswith("}}", j):
                    end = j
                    break
                depth = max(0, depth - 1)
            j += 1
        if end < 0:                          # a string or brace never closed: the first `}}` ends it, as written
            end = text.find("}}", i + 2)
            if end < 0:
                break
        if text[i + 2:end].strip():
            out.append((i, end + 2, text[i + 2:end]))
            i = text.find("{{", end + 2)
        else:                                # `{{}}` is text
            i = text.find("{{", i + 2)
    return out


def render(value: Any, lookup: Callable[[str], Any]) -> Any:
    """Fills `{{ expression }}` in text (and in the text inside lists and objects). Text that is exactly one
    expression keeps the value's type, so `{{ items }}` stays a list."""
    if isinstance(value, str):
        if "{{" not in value:
            return value
        parts = _templates(value)
        lead = len(value) - len(value.lstrip())
        if len(parts) == 1 and parts[0][0] == lead and parts[0][1] == len(value.rstrip()):
            return evaluate(parts[0][2], lookup)
        out, at = [], 0
        for start, end, src in parts:
            out += [value[at:start], to_text(evaluate(src, lookup))]
            at = end
        return "".join(out) + value[at:]
    if isinstance(value, list):
        return [render(v, lookup) for v in value]
    if isinstance(value, dict):
        return {k: render(v, lookup) for k, v in value.items()}
    return value


def template_names(value: Any) -> set[str]:
    out: set[str] = set()
    if isinstance(value, str):
        for _, _, src in _templates(value):
            try:
                out |= names_in(src)
            except ExprError:
                pass
    elif isinstance(value, list):
        for v in value:
            out |= template_names(v)
    elif isinstance(value, dict):
        for v in value.values():
            out |= template_names(v)
    return out


# ---------------------------------------------------------------------------
# Conditions
# ---------------------------------------------------------------------------

def _matches(left: Any, right: Any) -> bool:
    return bool(_regex(right).search(to_text(left)))


VALUE_OPS: dict[str, Callable[[Any, Any], bool]] = {
    "eq": lambda a, b: _compare(ast.Eq(), a, b) or to_text(a) == to_text(b),
    "ne": lambda a, b: not (_compare(ast.Eq(), a, b) or to_text(a) == to_text(b)),
    "gt": lambda a, b: _compare(ast.Gt(), *_pair2(a, b)), "ge": lambda a, b: _compare(ast.GtE(), *_pair2(a, b)),
    "lt": lambda a, b: _compare(ast.Lt(), *_pair2(a, b)), "le": lambda a, b: _compare(ast.LtE(), *_pair2(a, b)),
    "contains": lambda a, b: _among(b, a) if isinstance(a, list) else to_text(b).lower() in to_text(a).lower(),
    "not_contains": lambda a, b: not (_among(b, a) if isinstance(a, list) else to_text(b).lower() in to_text(a).lower()),
    "starts": lambda a, b: to_text(a).startswith(to_text(b)), "ends": lambda a, b: to_text(a).endswith(to_text(b)),
    "matches": _matches,
    "empty": lambda a, _b: _is_empty(a), "not_empty": lambda a, _b: not _is_empty(a),
    "in": lambda a, b: _among(a, b) if isinstance(b, list) else to_text(a) in [s.strip() for s in to_text(b).split(",")],
    "true": lambda a, _b: truthy(a), "false": lambda a, _b: not truthy(a),
}


def _pair2(a: Any, b: Any) -> tuple[Any, Any]:
    """Greater/less on two numeric texts compares numbers ("10" > "9")."""
    return (to_number(a), to_number(b)) if _numeric(a) and _numeric(b) else (a, b)


# ---------------------------------------------------------------------------
# Variables
# ---------------------------------------------------------------------------

# Fields of a run's events that are about the run itself, never the flow's data: they are not searched for secrets.
_PLAIN_FIELDS = frozenset({"step", "kind", "status", "level", "reason", "ms", "round", "attempt", "wait", "error_type", "steps_run", "warn_kind"})


def _clip(v: Any, depth: int = 0, limit: int = 201, secrets: list[str] | tuple = ()) -> Any:
    """Enough of a value to show it in 200 characters, without turning all of a large one into text first. A text is
    never cut inside one of `secrets`: the part before the cut would no longer be hidden, and an earlier secret,
    hidden as •••, can pull that part into what is shown."""
    if isinstance(v, str):
        if len(v) <= limit:
            return v
        cut = limit
        for s in secrets:
            at = v.find(s, max(0, cut - len(s) + 1))
            if 0 <= at < cut:
                cut = max(cut, at + len(s))
        return v[:cut]
    if isinstance(v, list):
        return [_clip(x, depth + 1, limit, secrets) for x in v[:40]] + (["…"] if len(v) > 40 else []) if depth < 4 else "…"
    if isinstance(v, dict):
        items = list(v.items())[:40]
        return {str(k)[:60]: _clip(x, depth + 1, limit, secrets) for k, x in items} if depth < 4 else "…"
    return v


class Scope:
    """One flow's variables. `fixed` holds read-only context (profile, run, loop, error)."""

    def __init__(self, values: dict | None = None, fixed: dict | None = None):
        self.values: dict[str, Any] = dict(values or {})
        self.fixed: dict[str, Any] = dict(fixed or {})
        self.answer: str | None = None          # the person's answer to a question the run paused on (control "answer")

    def lookup(self, name: str) -> Any:
        if name in self.values:
            return self.values[name]
        if name in self.fixed:
            return self.fixed[name]
        raise ExprError(f"There is no variable called {name}.")

    def set(self, name: str, value: Any) -> None:
        name = (name or "").strip()
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
            raise FlowError("value", f"{name!r} isn't a usable variable name. Use letters, digits and _.")
        if name in CONSTANTS or name in self.fixed:     # a variable may share a function's name (count, title): calls and values don't mix
            raise FlowError("value", f"{name!r} is reserved; choose another variable name.")
        self.values[name] = value


# ---------------------------------------------------------------------------
# The catalogue: every action's fields, shared with the app's builder
# ---------------------------------------------------------------------------

_CATALOG: dict | None = None
RAW_KINDS = {"var", "cond", "code", "flow", "choice", "bool", "vars", "image", "proxy", "ai"}  # fields that are not `{{ }}` templates


def catalog() -> dict:
    global _CATALOG
    if _CATALOG is None:
        # The action list lives beside this file; the Mac app reads the same one.
        path = Path(__file__).resolve().parent / "catalog.json"
        if not path.exists():
            raise FileNotFoundError("catalog.json is missing from the runner")
        _CATALOG = {a["type"]: a for a in json.loads(path.read_text(encoding="utf-8"))["actions"]}
    return _CATALOG


# ---------------------------------------------------------------------------
# The executor
# ---------------------------------------------------------------------------

Handler = Callable[["Run", dict, dict], Awaitable[Any]]


class Run:
    """One run of one flow in one browser. Emits an event for everything the app's console shows."""

    def __init__(self, flow: dict, *, handlers: dict[str, Handler], emit: Callable[[dict], None], flows: dict | None = None,
                 values: dict | None = None, fixed: dict | None = None, secrets: list[str] | None = None,
                 step_mode: bool = False, from_step: str | None = None, world: Any = None):
        self.flow, self.flows, self.handlers, self._emit = flow, flows or {}, handlers, emit
        self.world = world                      # the browser side (actions.World); None in browser-free tests
        self.settings = flow.get("settings") or {}
        self.scope = Scope(values, fixed)
        self.scopes: list[Scope] = []           # callers' scopes while a sub-flow runs
        self.secrets = sorted({s for s in (secrets or []) if s and len(s) >= 3}, key=len, reverse=True)
        self.step_mode, self.from_step = step_mode, from_step
        self.paused = False
        self._wake: asyncio.Event | None = None  # made inside the running loop, on first pause
        self.stop_requested = False
        self.steps_run = 0
        self.active_s = 0.0
        self.depth = 0
        self.loop_stack: list[dict] = []
        self.guarded = 0                    # inside a Retry body or a Try that catches: failures go to the block
        self.pause_reason: str | None = None
        self._waiting: str | None = None
        self.waiting_missing = False            # whether what the step waits on is an element that can't be found
        self.wait_started: float | None = None
        self.waited = 0.0                       # this step's waiting so far, before the wait going on now
        self.wait_limit: float | None = None    # seconds a step may spend waiting on the page (not doing its own work)
        self.step_starts: list[float] = [0.0, 0.0]   # when the step before this one began, and this one
        self.current_step: str | None = None    # active step id, attached to log events automatically

    @property
    def waiting_for(self) -> str | None:
        """What the current step is waiting on (an element to appear, a download). Only time spent waiting counts
        against a step's time limit: typing a page of text or scrolling a long way is work, not waiting."""
        return self._waiting

    @waiting_for.setter
    def waiting_for(self, what: str | None) -> None:
        # The waits of one step add up: finding an element, then waiting for it to be uncovered, then finding it
        # again is one wait, so a banner that never goes away still ends the step at its limit.
        now = time.monotonic()
        if what is None and self._waiting is not None and self.wait_started is not None:
            self.waited += now - self.wait_started
        if (what is None) != (self._waiting is None):
            self.wait_started = None if what is None else now
        self._waiting = what

    # ---- events ----
    def redact(self, v: Any) -> Any:
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return "•••" if self.secrets and to_text(v) in self.secrets else v       # a secret PIN held as a number
        if isinstance(v, str):
            for s in self.secrets:
                if s in v:
                    v = v.replace(s, "•••")
            return v
        if isinstance(v, list):
            return [self.redact(x) for x in v]
        if isinstance(v, dict):
            return {k: self.redact(x) for k, x in v.items()}
        return v

    def emit(self, t: str, **data: Any) -> None:
        if t == "log" and data.get("step") is None and self.current_step:
            data["step"] = self.current_step
        # The event's own fields (its kind, step id, status, timings) are never a secret, even one that looks like them.
        self._emit({"t": t, **{k: v if k in _PLAIN_FIELDS else self.redact(v) for k, v in data.items()}})

    def log(self, message: str, level: str = "info", step: str | None = None) -> None:
        self.emit("log", level=level, message=message, **({"step": step} if step else {}))

    def preview(self, v: Any) -> str:
        # Hidden before the cut: a secret across it would no longer match whole, and its start would show.
        longest = len(self.secrets[0]) if self.secrets else 0
        s = to_text(self.redact(_clip(v, limit=201 + longest, secrets=self.secrets)))
        return s if len(s) <= 200 else s[:197] + "…"

    def keep_secret(self, value: Any) -> None:
        """From now on this value is shown as ••• in everything the run reports, and typed exactly."""
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            value = to_text(value)
        if isinstance(value, str) and len(value) >= 3 and value not in self.secrets:
            self.secrets = sorted(self.secrets + [value], key=len, reverse=True)

    def set_var(self, name: str, value: Any) -> None:
        self.scope.set(name, value)
        declared = next((d for d in self.flow.get("vars") or [] if d.get("name") == name), None)
        if declared and declared.get("type") == "secret":
            self.keep_secret(value)
        self.emit("vars", changed={name: self.preview(value)})

    # ---- pause, resume, stop ----
    def control(self, op: str, value: Any = None) -> None:
        if op == "answer":                    # an answer to a question the run paused on (the sign-up engine's AI rescue)
            self.answer = str(value or "")
            op = "resume"
        if op == "pause":
            self.pause_reason, self.paused = "user", True
        elif op in ("resume", "step"):
            self.step_mode = op == "step"
            self.pause_reason, self.paused = None, False
        elif op == "stop":
            self.stop_requested = True
        if self._wake:
            self._wake.set()

    async def _held(self, reason: str, message: str = "") -> None:
        self.emit("paused", reason=reason, **({"message": message} if message else {}))
        self._wake = self._wake or asyncio.Event()
        try:
            while self.paused and not self.stop_requested:
                self._wake.clear()
                await self._wake.wait()
        except asyncio.CancelledError:
            # A time limit ended the wait (a Pause step's, or a block's around a bot check): the run isn't paused
            # any more, or the next step would wait again with no limit and nothing said.
            self.pause_reason, self.paused = None, False
            self.emit("resumed")
            raise
        if self.stop_requested:
            raise Stopped(False, "Stopped", by_user=True)
        self.emit("resumed")

    async def gate(self) -> None:
        """Between steps: honour stop, and wait while paused."""
        if self.stop_requested:
            raise Stopped(False, "Stopped", by_user=True)
        if self.paused:
            await self._held(self.pause_reason or "user")

    async def pause_for(self, reason: str, message: str = "") -> None:
        """Stops here until the person resumes (a Pause step, or a bot check they need to deal with)."""
        self.pause_reason, self.paused = reason, True
        await self._held(reason, message)

    # ---- values ----
    def value(self, v: Any) -> Any:
        try:
            return render(v, self.scope.lookup)
        except ExprError as e:
            raise FlowError("value", str(e))

    def params(self, step: dict) -> dict:
        """A step's fields with `{{ }}` filled in, except the fields that aren't templates."""
        spec = catalog().get(step["type"]) or {}
        raw = {f["key"] for f in spec.get("fields") or [] if f.get("kind") in RAW_KINDS}
        return {k: (v if k in raw else self.value(v)) for k, v in (step.get("p") or {}).items()}

    def seconds(self, v: Any, default: float = 0.0) -> float:
        """"2", "2-5" (a random time in that range), or a number."""
        v = self.value(v)
        if v is None or v == "":
            return default
        m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)\s*", to_text(v))
        if m:
            lo, hi = sorted((float(m.group(1)), float(m.group(2))))
            return random.uniform(lo, hi)
        try:
            return max(0.0, float(to_number(v)))
        except ExprError:
            raise FlowError("value", f"{to_text(v)!r} isn't a time in seconds (use 2 or 2-5).")

    async def test(self, cond: dict | None) -> bool:
        """A condition: rows joined by all or any; a row may be a nested group."""
        if not cond or not cond.get("rows"):
            return True
        results = []
        for row in cond["rows"]:
            if row.get("rows") is not None:
                ok = await self.test(row)
            else:
                ok = await self.test_row(row)
            if row.get("not"):
                ok = not ok
            results.append(ok)
            if ok == bool(cond.get("any")):   # any: first true decides; all: first false decides
                return ok
        return not cond.get("any")

    async def test_row(self, row: dict) -> bool:
        op = row.get("op") or "true"
        if op == "expr":
            return truthy(self.value("{{" + to_text(row.get("left")) + "}}"))
        if op in VALUE_OPS:
            try:
                return VALUE_OPS[op](self.value(row.get("left")), self.value(row.get("right")))
            except ExprError as e:
                raise FlowError("value", str(e))
        if self.world is None:
            raise FlowError("value", f"The condition {op!r} needs a browser.")
        return await self.world.test(self, op, row)

    # ---- running steps ----
    async def run(self) -> dict:
        started = time.monotonic()
        status, error, outputs, close = "ok", None, {}, False
        try:
            try:
                await self.steps(self.flow.get("steps") or [])
            except _Return as r:
                outputs = r.values
            except (_Break, _Continue):
                pass
            if self.from_step:
                raise FlowError("script", "The step this run was to start from was never reached: it is in a part of the flow that "
                                          "didn't run this time (a Catch, an Else, a case that didn't match). Run the whole flow, or start from a step outside it.",
                                self.from_step)
            if not outputs:
                outputs = {name: self.scope.values.get(name) for name in self.flow.get("outputs") or []}
        except Stopped as s:
            status, close = "ok" if s.ok else "stopped" if s.by_user else "failed", s.close
            if s.ok and not outputs:         # a Stop step or a stop point: the run ended well, with what it has
                outputs = {name: self.scope.values.get(name) for name in self.flow.get("outputs") or []}
            if not s.ok and not s.by_user:
                error = {"type": "failed", "message": s.message or "The flow stopped as failed.", "step": None}
        except FlowError as e:
            status, error = "failed", e.as_value()
        except asyncio.CancelledError:
            status = "stopped"
        result = {"status": status, "error": self.redact(error), "outputs": self.redact(outputs), "steps_run": self.steps_run,
                  "ms": int((time.monotonic() - started) * 1000), **({"close": True} if close else {})}
        self.emit("done", **result)
        return result

    async def steps(self, steps: list[dict]) -> None:
        for step in steps:
            if self.from_step:                  # "run from here": skip until that step, looking inside blocks
                if step.get("id") == self.from_step:
                    self.from_step = None
                elif _holds(step, self.from_step):
                    await self.step(step)
                    continue
                else:
                    continue
            await self.step(step)

    async def step(self, step: dict) -> None:
        sid, kind = step.get("id"), step.get("type")
        if step.get("disabled") or kind == "define":
            return                              # a named block runs only when a Run block step calls it
        if kind == "comment":
            self.stop_point(step)               # a comment does nothing, but a stop point on it still ends the run
            return
        await self.gate()
        self.steps_run += 1
        if self.steps_run > MAX_STEPS:
            raise FlowError("limit", "This run passed the limit on steps; it looks like an endless loop.", sid)
        # The flow's own "carry on" isn't for steps a Retry or Try is there to catch: those fail to the block.
        # A step's own setting still wins.
        inherited = self.settings.get("on_error") or "stop"
        policy = step.get("on_error") or {"mode": "stop" if inherited == "continue" and self.guarded else inherited}
        attempts = max(1, int(policy.get("attempts") or 3)) if policy.get("mode") == "retry" else 1
        started = time.monotonic()
        if not hasattr(self, f"block_{kind}"):     # a block's start isn't an action a Wait for response follows
            self.step_starts = [self.step_starts[1], started]
        self.emit("step_start", step=sid, kind=kind, **({"round": self.loop_stack[-1]["round"]} if self.loop_stack else {}))
        prev_step = self.current_step
        self.current_step = sid
        try:
            for attempt in range(1, attempts + 1):
                try:
                    await self.think(step.get("before"))
                    await self.dispatch(step)
                    await self.think(step.get("after"))
                    self.emit("step_end", step=sid, status="ok", ms=int((time.monotonic() - started) * 1000))
                    break
                except (_Break, _Continue, _Return):
                    self.emit("step_end", step=sid, status="ok", ms=int((time.monotonic() - started) * 1000))
                    self.stop_point(step)         # a stop point on a Break, Continue or Return ends the run instead
                    raise
                except Stopped as s:
                    if s.ok or s.by_user:
                        self.emit("step_end", step=sid, status="ok" if s.ok else "stopped", ms=int((time.monotonic() - started) * 1000))
                    else:
                        self.emit("step_end", step=sid, status="failed", ms=int((time.monotonic() - started) * 1000),
                                  error=s.message or "The flow stopped as failed.", error_type="failed")
                    raise
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    err = e if isinstance(e, FlowError) else FlowError("script" if not isinstance(e, ExprError) else "value", first_line(e))
                    err.step = err.step or sid
                    if attempt < attempts:
                        wait = backoff(policy, attempt)
                        self.emit("step_end", step=sid, status="retry", attempt=attempt, error=err.message, wait=round(wait, 2))
                        await self.sleep(wait)
                        continue
                    self.emit("step_end", step=sid, status="failed", ms=int((time.monotonic() - started) * 1000), error=err.message, error_type=err.kind)
                    if policy.get("mode") == "continue":
                        self.scope.fixed["last_error"] = err.as_value()
                        break
                    raise err
        finally:
            self.current_step = prev_step
        self.stop_point(step)
        if self.step_mode:
            self.pause_reason, self.paused = "step", True

    def stop_point(self, step: dict) -> None:
        """A stop point (the red dot on a step's number): the run ends here, as a finished run, wherever the step
        sits. Like a Stop step, Finally branches still run on the way out."""
        if step.get("stop_here"):
            self.log("Reached a stop point: the run ends here.", step=step.get("id"))
            raise Stopped(True, "Reached a stop point.")

    async def dispatch(self, step: dict) -> None:
        kind = step["type"]
        block = getattr(self, f"block_{kind}", None)
        if block:
            return await self.timed(step, block(step), default=None)
        handler = self.handlers.get(kind)
        if not handler:
            raise FlowError("script", f"This version of Masq doesn't know the action {kind!r}.")
        spec = catalog().get(kind) or {}
        if spec.get("timeout") is False:          # a plain wait or pause: a limit, if given, is on the whole step
            return await self.timed(step, handler(self, step, self.params(step)), default=None)
        limit = step.get("timeout")
        self.wait_limit = self.seconds(limit) if limit not in (None, "") else float(self.settings.get("step_timeout") or STEP_TIMEOUT)
        self.waiting_for = None
        self.waited = 0.0
        try:
            await self.bounded(handler(self, step, self.params(step)), STEP_CEILING, step,
                               f"This step was still going after {STEP_CEILING / 60:g} minutes.")
        finally:
            self.waiting_for, self.wait_limit = None, None
            self.waited = 0.0

    async def timed(self, step: dict, coro: Awaitable[Any], default: float | None) -> None:
        limit = step.get("timeout")
        limit = self.seconds(limit) if limit not in (None, "") else default
        if not limit:                        # empty or 0: the whole step has no limit
            await coro
            return
        await self.bounded(coro, limit, step, f"This step took longer than {limit:g} seconds.")

    async def bounded(self, coro: Awaitable[Any], limit: float, step: dict, message: str) -> Any:
        """Runs `coro` for at most `limit` seconds. A timeout of its own inside (the page not answering a call) is
        said as that, not as this limit."""
        task = asyncio.ensure_future(coro)
        try:
            done, _ = await asyncio.wait({task}, timeout=limit)
            if not done:
                raise FlowError("timeout", message, step.get("id"))
            try:
                return task.result()
            except asyncio.TimeoutError:
                raise FlowError("timeout", "The page didn't answer in time: it may be busy, or frozen.", step.get("id"))
        finally:
            if not task.done():
                task.cancel()
                await asyncio.wait({task})     # its own clean-up (a pause letting go) is done before the run goes on

    async def think(self, spec: Any) -> None:
        if spec not in (None, ""):
            await self.sleep(self.seconds(spec))

    def check(self) -> None:
        """Raises if Stop was pressed, or the step has waited as long as it may."""
        if self.stop_requested:
            raise Stopped(False, "Stopped", by_user=True)
        # A limit of 0 looks once and doesn't wait (None: no limit).
        if self._waiting and self.wait_limit is not None and self.wait_started and self.waited + time.monotonic() - self.wait_started > self.wait_limit:
            what, missing = self._waiting, self.waiting_missing
            raise FlowError("not_found" if missing else "timeout", f"Waited {self.wait_limit:g} seconds for {what}.")

    async def sleep(self, seconds: float) -> None:
        """Sleeps in short slices so Stop is felt at once."""
        end = time.monotonic() + seconds
        while True:
            self.check()
            left = end - time.monotonic()
            if left <= 0:
                return
            await asyncio.sleep(min(left, 0.2))

    async def until(self, work: Awaitable[Any], *, limit: bool = True) -> Any:
        """Waits for one long call (a page load, a download, a script) while Stop, and with `limit` the step's time
        limit, still end it."""
        task = asyncio.ensure_future(work)
        try:
            while True:
                done, _ = await asyncio.wait({task}, timeout=0.2)
                if done:
                    return task.result()
                if limit:
                    self.check()
                elif self.stop_requested:
                    raise Stopped(False, "Stopped", by_user=True)
        finally:
            if not task.done():
                task.cancel()

    def branch(self, step: dict, kind: str) -> list[dict]:
        return next((b.get("steps") or [] for b in step.get("branches") or [] if b.get("k") == kind), [])

    # ---- blocks ----
    async def block_if(self, step: dict) -> None:
        for b in step.get("branches") or []:
            if b.get("k") == "else" or await self.test(b.get("cond")):
                await self.steps(b.get("steps") or [])
                return

    async def block_switch(self, step: dict) -> None:
        value = self.value((step.get("p") or {}).get("value"))
        fallback = None
        for b in step.get("branches") or []:
            if b.get("k") == "default":
                fallback = b
                continue
            options = self.value(b.get("match"))
            options = options if isinstance(options, list) else [options]
            if any(VALUE_OPS["eq"](value, o) for o in options):
                await self.steps(b.get("steps") or [])
                return
        if fallback:
            await self.steps(fallback.get("steps") or [])

    async def block_loop(self, step: dict) -> None:
        p = step.get("p") or {}
        mode, body = p.get("mode") or "times", self.branch(step, "body")
        cap = int(to_number(self.value(p.get("max")))) if p.get("max") not in (None, "") else MAX_ROUNDS
        items: list | None = None
        if mode == "times":
            items = range(max(0, int(to_number(self.value(p.get("count") or 0)))))   # not a list: a count may be huge
        elif mode == "each":
            got = self.value(p.get("list"))
            if isinstance(got, dict):
                got = [{"key": k, "value": v} for k, v in got.items()]
            if isinstance(got, str):
                got = [ln for ln in got.splitlines() if ln.strip()]
            if not isinstance(got, list):
                raise FlowError("value", "For each needs a list. This is " + _type_of(got) + ".", step.get("id"))
            items = got
        elif mode == "elements":
            if self.world is None:
                raise FlowError("value", "For each element needs a browser.")
            items = await self.world.elements(self, self.value(p.get("target")))
        until = time.monotonic() + self.seconds(p.get("seconds")) if mode == "time" else None
        saved = self.scope.fixed.get("loop")
        frame = {"round": 0}
        self.loop_stack.append(frame)
        try:
            i = 0
            while True:
                if items is not None:
                    if i >= len(items):
                        break
                elif mode == "while" and not await self.test(p.get("cond")):
                    break
                elif until is not None:
                    await self.sleep(0.01)                  # a round with nothing in it still lets Stop through
                    if time.monotonic() >= until:
                        break
                endless = items is None and until is None          # a list, a count or a time ends a loop by itself
                if i >= cap and (endless or p.get("max") not in (None, "")):
                    if p.get("max") in (None, ""):
                        raise FlowError("limit", f"This loop ran {cap} rounds; it looks endless. Give it a maximum if that is intended.", step.get("id"))
                    break
                frame["round"] = i + 1
                self.scope.fixed["loop"] = {"index": i, "round": i + 1, "first": i == 0, "last": items is not None and i == len(items) - 1}
                if items is not None and (p.get("as") or mode != "times"):
                    self.set_var(p.get("as") or "item", items[i])
                if p.get("index"):
                    self.set_var(p["index"], i)
                try:
                    await self.steps(body)
                except _Continue:
                    pass
                except _Break:
                    break
                i += 1
                if i % 1000 == 0:           # rounds with nothing in them that waits still let Stop through
                    await asyncio.sleep(0)
                    await self.gate()
                if mode == "until" and await self.test(p.get("cond")):
                    break
                more = (i < len(items)) if items is not None else True
                if more and p.get("pause") not in (None, ""):
                    await self.sleep(self.seconds(p.get("pause")))
        finally:
            self.loop_stack.pop()
            if saved is None:
                self.scope.fixed.pop("loop", None)
            else:
                self.scope.fixed["loop"] = saved

    async def block_retry(self, step: dict) -> None:
        p = step.get("p") or {}
        attempts = max(1, int(to_number(self.value(p.get("attempts") or 3))))
        body = self.branch(step, "body")
        saved = self.scope.fixed.get("attempt")
        try:
            for attempt in range(1, attempts + 1):
                self.scope.fixed["attempt"] = attempt
                try:
                    self.guarded += 1
                    try:
                        await self.steps(body)
                    finally:
                        self.guarded -= 1
                    if p.get("until") and p["until"].get("rows") and not await self.test(p["until"]):
                        raise FlowError("failed", "The Retry block's condition isn't met yet.", step.get("id"))
                    return
                except FlowError as e:
                    if attempt == attempts:
                        raise
                    wait = backoff({"delay": self.seconds(p.get("delay"), 1.0), "backoff": p.get("backoff")}, attempt)
                    self.log(f"Attempt {attempt} of {attempts} failed: {e.message.rstrip('.')}. Trying again in {wait:.1f} s.", "warn", step.get("id"))
                    await self.sleep(wait)
        finally:
            if saved is None:
                self.scope.fixed.pop("attempt", None)
            else:
                self.scope.fixed["attempt"] = saved

    async def block_try(self, step: dict) -> None:
        name = ((step.get("p") or {}).get("as") or "error").strip() or "error"
        if name in CONSTANTS or name in ("profile", "run", "loop", "globals", "attempt", "logins"):    # Masq's own values
            raise FlowError("value", f"{name!r} is reserved; choose another name to put the error in.", step.get("id"))
        catches = any(b.get("k") == "catch" for b in step.get("branches") or [])
        try:
            try:
                self.guarded += catches
                try:
                    await self.steps(self.branch(step, "try"))
                finally:
                    self.guarded -= catches
            except FlowError as e:
                handler = self.branch(step, "catch")
                if not catches:
                    raise
                self.scope.fixed.pop(name, None)
                self.scope.values[name] = e.as_value()
                self.emit("vars", changed={name: self.preview(e.as_value())})
                self.log(f"Caught: {e.message}", "warn", step.get("id"))
                await self.steps(handler)
        finally:
            final = self.branch(step, "finally")
            if final and not self.stop_requested:
                await self.steps(final)

    async def block_group(self, step: dict) -> None:
        await self.steps(self.branch(step, "body"))

    async def block_sometimes(self, step: dict) -> None:
        """The steps inside run only that share of the time, so runs differ the way people do."""
        percent = (step.get("p") or {}).get("percent")
        share = 50.0 if percent in (None, "") else float(to_number(self.value(percent)))
        if random.uniform(0, 100) < share:
            await self.steps(self.branch(step, "body"))
        else:
            self.log("Not this time.", step=step.get("id"))

    async def block_one_of(self, step: dict) -> None:
        """One of the branches, picked at random with equal chances. An empty one is "nothing this time"."""
        options = step.get("branches") or []
        if options:
            pick = random.randrange(len(options))
            self.log(f"Option {pick + 1} of {len(options)}.", step=step.get("id"))
            await self.steps(options[pick].get("steps") or [])

    async def block_if_picture(self, step: dict) -> None:
        p = step.get("p") or {}
        row = {"target": {"by": [{"image": p.get("image") if isinstance(p.get("image"), dict) else {}}], "name": "the picture"},
               "op": "hidden" if p.get("state") == "hidden" else "visible"}
        await self.steps(self.branch(step, "then" if await self.test({"rows": [row]}) else "else"))

    async def block_if_phone(self, step: dict) -> None:
        import phone
        await phone.block_if_phone(self, step)

    def find_block(self, name: str) -> dict | None:
        """The named block (a Block step, at any depth) of the flow running now."""
        def walk(steps: list[dict]) -> dict | None:
            for st in steps:
                if st.get("type") == "define" and not st.get("disabled") and to_text((st.get("p") or {}).get("name")).strip() == name:
                    return st
                for b in st.get("branches") or []:
                    got = walk(b.get("steps") or [])
                    if got:
                        return got
            return None
        return walk(self.flow.get("steps") or [])

    async def block_run_block(self, step: dict) -> None:
        """Runs a named block of this flow, like calling a function: its inputs are variables while it runs (what
        they held before comes back after), it sees and changes the flow's other variables, and Return ends it early
        with values for the step's outputs."""
        p = step.get("p") or {}
        name = to_text(self.value(p.get("block"))).strip()
        block = self.find_block(name) if name else None
        if not block:
            raise FlowError("script", f"There is no block called {name!r} in this flow." if name else "Choose the block to run.", step.get("id"))
        if self.depth >= MAX_DEPTH:
            raise FlowError("limit", f"Blocks and flows are running each other more than {MAX_DEPTH} deep; one of them is probably running itself.", step.get("id"))
        args = {k: self.value(v) for k, v in (p.get("args") or {}).items() if k and v not in ("", None)}   # a box left empty gives nothing
        missing = [n for n in block_inputs(block) if n not in args]
        if missing:
            raise FlowError("value", f"The block {name} needs a value for {', '.join(missing)}.", step.get("id"))
        before = {k: self.scope.values[k] for k in args if k in self.scope.values}
        for k, v in args.items():
            self.set_var(k, v)
        self.depth += 1
        outputs: dict = {}
        loops, self.loop_stack = self.loop_stack, []      # a Break in the block is not one for the loop around the call
        try:
            try:
                await self.steps(self.branch(block, "body"))
            except _Return as r:
                outputs = r.values
        finally:
            self.depth -= 1
            self.loop_stack = loops
            for k in args:
                if k in before:
                    self.scope.values[k] = before[k]
                else:
                    self.scope.values.pop(k, None)
            self.emit("vars", changed={k: self.preview(self.scope.values.get(k)) for k in args})
        for out_name, var in (p.get("into") or {}).items():
            if var:
                self.set_var(var, outputs.get(out_name))

    async def block_call(self, step: dict) -> None:
        p = step.get("p") or {}
        flow = self.flows.get(p.get("flow") or "")
        if not flow:
            raise FlowError("script", "The flow this step runs no longer exists.", step.get("id"))
        if self.depth >= MAX_DEPTH:
            raise FlowError("limit", f"Flows are calling each other more than {MAX_DEPTH} deep; one of them is probably calling itself.", step.get("id"))
        args = {k: self.value(v) for k, v in (p.get("args") or {}).items() if v not in ("", None)}   # a box left empty: its default
        values = {d["name"]: d.get("default") for d in flow.get("vars") or [] if d.get("name")}
        missing = [n for n in flow.get("inputs") or [] if n not in args and _is_empty(values.get(n))]
        if missing:
            raise FlowError("value", f"{flow.get('name') or 'The flow'} needs a value for {', '.join(missing)}.", step.get("id"))
        values.update(args)
        for d in flow.get("vars") or []:                 # the called flow's secrets are hidden as the caller's are
            if d.get("type") == "secret" and d.get("name"):
                self.keep_secret(to_text(values.get(d["name"])))
        outer_flow, outer_settings = self.flow, self.settings
        self.scopes.append(self.scope)
        fixed = {k: v for k, v in self.scope.fixed.items() if k not in ("loop", "attempt")}
        self.scope, self.flow, self.settings = Scope(values, fixed), flow, {**outer_settings, **(flow.get("settings") or {})}
        self.depth += 1
        outputs: dict = {}
        loops, self.loop_stack = self.loop_stack, []      # Break and Continue stay inside the called flow
        try:
            try:
                await self.steps(flow.get("steps") or [])
            except _Return as r:
                outputs = r.values
            if not outputs:
                outputs = {n: self.scope.values.get(n) for n in flow.get("outputs") or []}
        finally:
            self.depth -= 1
            self.loop_stack = loops
            self.scope, self.flow, self.settings = self.scopes.pop(), outer_flow, outer_settings
        for out_name, var in (p.get("into") or {}).items():
            if var:
                self.set_var(var, outputs.get(out_name))


def _holds(step: dict, sid: str) -> bool:
    return any(s.get("id") == sid or _holds(s, sid) for b in step.get("branches") or [] for s in b.get("steps") or [])


def backoff(policy: dict, attempt: int) -> float:
    """Seconds before the next attempt: fixed, growing (doubling) or random around the delay."""
    delay = float(policy.get("delay") if policy.get("delay") not in (None, "") else 1.0)
    kind = policy.get("backoff") or "fixed"
    if kind == "grow":
        return min(delay * (2 ** (attempt - 1)), 300.0)
    if kind == "random":
        return delay * random.uniform(0.5, 1.5)
    return delay


# ---------------------------------------------------------------------------
# Actions that need no browser
# ---------------------------------------------------------------------------

async def do_set(run: Run, _step: dict, p: dict) -> None:
    run.set_var(p.get("name") or "", p.get("value"))


async def do_change(run: Run, _step: dict, p: dict) -> None:
    name = p.get("name") or ""
    current = run.scope.values.get(name, 0)
    by = to_number(p.get("by") if p.get("by") not in (None, "") else 1)
    run.set_var(name, to_number(current if current not in (None, "") else 0) + (-by if p.get("dir") == "down" else by))


def _number(p: dict, key: str, default: float | int, what: str) -> float | int:
    v = p.get(key)
    try:
        return default if v in (None, "") else to_number(v)
    except ExprError:
        raise FlowError("value", f"{what}: {to_text(v)!r} isn't a number.")


async def do_random_number(run: Run, _step: dict, p: dict) -> None:
    if p.get("pick") == "list":
        items = p.get("numbers")
        items = items if isinstance(items, list) else [x for x in re.split(r"[,;\s]+", to_text(items)) if x]
        if not items:
            raise FlowError("value", "Random number: list the numbers to pick from.")
        value = _number({"n": random.choice(items)}, "n", 0, "Random number")
    else:
        lo, hi = sorted((_number(p, "min", 1, "Random number"), _number(p, "max", 100, "Random number")))
        places = max(0, min(10, int(_number(p, "decimals", 0, "Random number"))))
        if places:
            value = round(random.uniform(lo, hi), places)
        elif math.ceil(lo) > math.floor(hi):
            raise FlowError("value", f"Random number: there is no whole number from {lo} to {hi}.")
        else:
            value = random.randint(math.ceil(lo), math.floor(hi))
    run.set_var(p.get("into") or "", value)


TEXT_KINDS = {"lower": string.ascii_lowercase, "upper": string.ascii_uppercase, "digits": string.digits, "special": "!@#$%^&*()-_=+[]{}?"}


async def do_random_text(run: Run, _step: dict, p: dict) -> None:
    """Characters from a secure generator; each kind asked for appears at least once (password rules)."""
    length = int(_number(p, "length", 12, "Random text"))
    if not 1 <= length <= 10_000:
        raise FlowError("value", "Random text: the length must be from 1 to 10000.")
    custom = "".join(dict.fromkeys(to_text(p.get("chars") or "")))
    pools = [custom] if custom else [TEXT_KINDS[k] for k in (p.get("use") or ["lower", "upper", "digits"]) if k in TEXT_KINDS]
    if not pools:
        raise FlowError("value", "Random text: choose which characters to use.")
    rng, every = secrets.SystemRandom(), "".join(pools)
    out = [rng.choice(pool) for pool in pools][:length]
    out += [rng.choice(every) for _ in range(length - len(out))]
    rng.shuffle(out)
    run.set_var(p.get("into") or "", "".join(out))


def lines_of(text: str) -> list[str]:
    """Each non-empty line of a text, as list items (a file read as lines, a list typed in)."""
    return [ln for ln in to_text(text).splitlines() if ln.strip()][:MAX_ITEMS]


async def do_list_create(run: Run, _step: dict, p: dict) -> None:
    items = p.get("items")
    run.set_var(p.get("name") or "", items[:MAX_ITEMS] if isinstance(items, list) else [] if items in (None, "") else lines_of(items))


async def do_list_add(run: Run, _step: dict, p: dict) -> None:
    name = p.get("list") or ""
    items = run.scope.values.get(name)
    items = [] if items in (None, "") else items
    if not isinstance(items, list):
        raise FlowError("value", f"{name} isn't a list.")
    if len(items) >= MAX_ITEMS:
        raise FlowError("limit", f"{name} is too long.")
    run.set_var(name, items + [p.get("value")])


async def do_list_remove(run: Run, _step: dict, p: dict) -> None:
    name = p.get("list") or ""
    items = run.scope.values.get(name)
    if not isinstance(items, list):
        raise FlowError("value", f"{name} isn't a list.")
    if p.get("by") == "index":
        i = int(to_number(p.get("value")))
        at = i if i >= 0 else len(items) + i
        if not 0 <= at < len(items):
            raise FlowError("value", f"There is no item {i} in {name} (it has {len(items)}; the first is 0).")
        items = items[:at] + items[at + 1:]
    else:
        items = [x for x in items if not VALUE_OPS["eq"](x, p.get("value"))]
    run.set_var(name, items)


async def do_wait(run: Run, step: dict, _p: dict) -> None:
    await run.sleep(run.seconds((step.get("p") or {}).get("seconds"), 1.0))


async def do_log(run: Run, step: dict, p: dict) -> None:
    run.log(to_text(p.get("message")), p.get("level") or "info", step.get("id"))


async def do_fail(_run: Run, step: dict, p: dict) -> None:
    raise FlowError("failed", to_text(p.get("message")) or "Failed on purpose.", step.get("id"))


async def do_stop(_run: Run, _step: dict, p: dict) -> None:
    raise Stopped((p.get("status") or "success") == "success", to_text(p.get("message")))


async def do_break(_run: Run, step: dict, _p: dict) -> None:
    if not _run.loop_stack:
        raise FlowError("script", "Break is only for inside a loop.", step.get("id"))
    raise _Break()


async def do_continue(_run: Run, step: dict, _p: dict) -> None:
    if not _run.loop_stack:
        raise FlowError("script", "Continue is only for inside a loop.", step.get("id"))
    raise _Continue()


async def do_return(run: Run, _step: dict, p: dict) -> None:
    raise _Return({k: v for k, v in (p.get("values") or {}).items()})


async def do_pause(run: Run, _step: dict, p: dict) -> None:
    await run.pause_for("user", to_text(p.get("message")))


async def do_breakpoint(run: Run, _step: dict, _p: dict) -> None:
    await run.pause_for("breakpoint")


CORE: dict[str, Handler] = {
    "set": do_set, "change": do_change, "random_number": do_random_number, "random_text": do_random_text, "list_create": do_list_create, "list_add": do_list_add, "list_remove": do_list_remove, "wait": do_wait, "log": do_log,
    "fail": do_fail, "stop": do_stop, "break": do_break, "continue": do_continue, "return": do_return, "pause": do_pause,
    "breakpoint": do_breakpoint,
}
BLOCKS = ("if", "switch", "loop", "retry", "try", "group", "call", "sometimes", "one_of", "if_picture", "if_phone", "define", "run_block")


def block_inputs(block: dict) -> list[str]:
    """A Block step's input names, from its comma-separated list."""
    return [n.strip() for n in re.split(r"[,\s]+", to_text((block.get("p") or {}).get("inputs"))) if n.strip()]


# ---------------------------------------------------------------------------
# The check before a run
# ---------------------------------------------------------------------------

def check(flow: dict, flows: dict | None = None, known: set[str] | None = None) -> list[dict]:
    """Problems that would stop a run, each with the step to jump to: unknown variables, empty required
    fields, Break outside a loop, a flow that calls itself."""
    flows = flows or {}
    cat = catalog()
    problems: list[dict] = []
    declared = {d["name"] for d in flow.get("vars") or [] if d.get("name")} | set(known or ()) | {
        "profile", "run", "loop", "error", "last_error", "attempt", "globals", "logins"}

    def note(step: dict, message: str) -> None:
        problems.append({"step": step.get("id"), "message": message})

    def assigned(steps: list[dict], acc: set[str]) -> set[str]:
        for s in steps:
            spec = cat.get(s.get("type")) or {}
            p = s.get("p") or {}
            for f in spec.get("fields") or []:
                if f.get("kind") == "var" and p.get(f["key"]):
                    acc.add(p[f["key"]])
                if f.get("kind") == "vars":
                    acc.update(v for v in (p.get(f["key"]) or {}).values() if v)
            if s.get("type") == "loop":
                mode = p.get("mode") or "times"
                if mode in ("each", "elements") or p.get("as"):    # a count, a condition or a time sets no item
                    acc.add(p.get("as") or "item")
            if s.get("type") == "try":
                acc.add(p.get("as") or "error")
            if s.get("type") == "define":
                acc.update(block_inputs(s))
            if s.get("type") == "scrape" and p.get("mode") != "value":
                acc.update(("scrape", p.get("rows_into") or "scraped"))
            for b in s.get("branches") or []:
                assigned(b.get("steps") or [], acc)
        return acc

    names = declared | assigned(flow.get("steps") or [], set())
    blocks: dict[str, int] = {}

    def named(steps: list[dict]) -> None:
        for s in steps:
            if s.get("type") == "define" and not s.get("disabled"):
                n = to_text((s.get("p") or {}).get("name")).strip()
                blocks[n] = blocks.get(n, 0) + 1
            for b in s.get("branches") or []:
                named(b.get("steps") or [])
    named(flow.get("steps") or [])

    def walk(steps: list[dict], in_loop: bool) -> None:
        for s in steps:
            if s.get("disabled"):
                continue
            kind = s.get("type")
            spec = cat.get(kind)
            if not spec:
                note(s, f"Unknown action {kind!r}.")
                continue
            p = s.get("p") or {}
            for f in spec.get("fields") or []:
                v = p.get(f["key"])
                if not applies(spec, f, p):
                    continue
                if f.get("required") and (not (isinstance(v, dict) and v.get("png")) if f.get("kind") == "image"
                                          else _blank_cond(v) if f.get("kind") == "cond" else _is_empty(v)):
                    note(s, f"{spec['label']}: {f['label']} is empty.")
                if f.get("kind") not in RAW_KINDS:
                    for name in sorted(template_names(v) - names):
                        note(s, f"{spec['label']}: there is no variable called {name}.")
                    if isinstance(v, str):
                        for _, _, src in _templates(v):
                            try:
                                parse(src)
                            except ExprError as e:
                                note(s, f"{spec['label']}: {e}")
            if kind == "scrape":
                import scrape
                for message in scrape.problems(p):
                    note(s, message)
            for message in _picture_problems(spec, p):
                note(s, message)
            for message in _step_url_problems(s, None):
                note(s, message)
            if kind in ("break", "continue") and not in_loop:
                note(s, f"{spec['label']} is only for inside a loop.")
            if kind == "define" and blocks.get(to_text(p.get("name")).strip(), 0) > 1:
                note(s, f"Block: two blocks are called {to_text(p.get('name')).strip()!r}; give each its own name.")
            if kind == "run_block" and p.get("block") and "{{" not in to_text(p.get("block")) and to_text(p.get("block")).strip() not in blocks:
                note(s, f"Run block: there is no block called {to_text(p.get('block')).strip()!r} in this flow.")
            if kind == "call":
                target = flows.get(p.get("flow") or "")
                if not target:
                    note(s, "Run flow: choose a flow.")
                elif _reaches(target, flow.get("id"), flows, set()):
                    note(s, f"Run flow: {target.get('name')} leads back to this flow, so it would never end.")
            if kind == "if" and any(b.get("k") != "else" and _blank_cond(b.get("cond")) for b in s.get("branches") or []):
                note(s, f"{spec['label']}: a condition is empty.")
            for b in s.get("branches") or []:
                walk(b.get("steps") or [], (in_loop or kind == "loop") and kind != "define")   # a block may be run from anywhere

    walk(flow.get("steps") or [], False)
    return problems


SEEKS = ("scroll", "view")


def _picture_problems(spec: dict, p: dict) -> list[str]:
    """What would stop a picture search: an "If it's not in view" that is neither choice (a flow written by hand or
    by something else), and a scrolling area found only by its picture, which can't be pointed at until it is
    found, while the search needs the mouse over it first."""
    out = []
    for f in spec.get("fields") or []:
        if not applies(spec, f, p):
            continue
        v = p.get(f["key"])
        if f["key"] == "seek" and v not in (None, "") and v not in SEEKS:
            out.append(f"{spec['label']}: {f['label']} must be Scroll to look for it or Only look at what's showing.")
        ways = (v.get("by") or []) if f.get("kind") == "target" and isinstance(v, dict) else []
        # (A Scroll step's panel may be a picture: it is pointed at where it shows, with no search for it.)
        if f["key"] == "within" and spec.get("type") in ("image", "wait_picture") and ways and all(isinstance(w, dict) and "image" in w for w in ways):
            out.append(f"{spec['label']}: {f['label']} needs a way of finding the panel other than its picture.")
        for w in ways:
            seek = w.get("image", {}).get("seek") if isinstance(w, dict) and isinstance(w.get("image"), dict) else None
            if seek not in (None, "") and seek not in SEEKS:
                out.append(f"{spec['label']}: a picture of {f['label'].lower()} has an unknown choice for when it's not in view.")
    return out


def _blank_cond(c: Any) -> bool:
    """A condition with nothing filled in: no rows, or only rows comparing two empty boxes (what a new one starts as)."""
    rows = (c or {}).get("rows") if isinstance(c, dict) else None
    if not rows:
        return True
    def blank(r: dict) -> bool:
        if r.get("rows") is not None:
            return _blank_cond(r)
        return (r.get("op") or "true") in VALUE_OPS and _is_empty(r.get("left")) and _is_empty(r.get("right"))
    return all(blank(r) for r in rows)


def applies(spec: dict, field: dict, p: dict, depth: int = 0) -> bool:
    """Whether a field counts, given the step's choices: its `when` holds, and so does that of the field it depends on
    (a setting under a hidden choice is hidden too)."""
    when = field.get("when")
    if not when:
        return True
    if (p.get(when["key"]) or _default(spec, when["key"])) not in when["in"]:
        return False
    other = next((f for f in spec.get("fields") or [] if f["key"] == when["key"]), None)
    return other is None or depth > 8 or applies(spec, other, p, depth + 1)


def _default(spec: dict, key: str) -> Any:
    return next((f.get("default") for f in spec.get("fields") or [] if f["key"] == key), None)


def _reaches(flow: dict, target: str | None, flows: dict, seen: set[str]) -> bool:
    if not target or flow.get("id") in seen:
        return False
    seen.add(flow.get("id") or "")
    if flow.get("id") == target:
        return True

    def calls(steps: list[dict]) -> list[str]:
        out = []
        for s in steps:
            if s.get("type") == "call" and (s.get("p") or {}).get("flow"):
                out.append(s["p"]["flow"])
            for b in s.get("branches") or []:
                out += calls(b.get("steps") or [])
        return out

    return any(fid == target or (fid in flows and _reaches(flows[fid], target, flows, seen)) for fid in calls(flow.get("steps") or []))


# ---------------------------------------------------------------------------
# URL validation (shared between static flow_check and per-profile preflight)
# ---------------------------------------------------------------------------

_SPECIAL_BROWSER_URL = re.compile(r"^(about|data|javascript|blob|mailto|view-source):", re.I)
_HAS_SCHEME = re.compile(r"^([a-z][a-z0-9+.-]*)://", re.I)
_ASCII_LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", re.I)
_LOCAL_PREFIX = re.compile(r"^(localhost|127\.|0\.0\.0\.0|\[::1\])", re.I)


def url_issue(
    raw: Any,
    *,
    allow_bare_domain: bool = False,
    allow_browser_special: bool = False,
    allow_custom_scheme: bool = False,
) -> str | None:
    """Returns a plain-language reason when `raw` isn't a valid address, or None when it is valid or templated."""
    s = to_text(raw).strip()
    if not s or "{{" in s or "}}" in s:
        return None
    if any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in s):
        return f"'{s}' contains invalid control characters."
    if allow_browser_special and _SPECIAL_BROWSER_URL.match(s):
        return None
    has_scheme = _HAS_SCHEME.match(s)
    if has_scheme:
        scheme = has_scheme.group(1).lower()
        if allow_custom_scheme and scheme not in ("http", "https"):
            return None
        if scheme not in ("http", "https"):
            return f"'{s}' uses unsupported scheme '{scheme}://'. Use http:// or https://."
        candidate = s
    elif allow_bare_domain:
        if re.match(r"^[a-z][a-z0-9+.-]*:", s, re.I) and not re.match(r"^(localhost|\[::1\]|[0-9.]+):\d+(?:/|$)", s, re.I):
            return f"'{s}' isn't a valid web address. Use http:// or https://."
        candidate = ("http://" if _LOCAL_PREFIX.match(s) else "https://") + s
    else:
        return f"'{s}' must start with http:// or https://."

    parsed = urlparse(candidate)
    if any(ch.isspace() for ch in parsed.netloc):
        return f"'{s}' has spaces in the domain name."
    try:
        _ = parsed.port
    except ValueError:
        return f"'{s}' has an invalid port number."
    host = (parsed.hostname or "").strip()
    if not host:
        return f"'{s}' is missing a domain name."
    if host.lower() == "localhost":
        return None
    try:
        ipaddress.ip_address(host)
        return None
    except ValueError:
        pass
    if "." not in host:
        return f"'{s}' isn't a valid web address (check the domain, like https://example.com)."
    try:
        ascii_host = host.encode("idna").decode("ascii")
    except UnicodeError:
        return f"'{s}' has an invalid domain name."
    labels = ascii_host.split(".")
    if any(not _ASCII_LABEL.match(lbl) for lbl in labels):
        return f"'{s}' has an invalid domain name."
    if labels[-1].isdigit():
        return f"'{s}' isn't a valid web address or IP address."
    return None


def _split_url_list(raw: Any, *, commas: bool = False) -> list[str]:
    if isinstance(raw, list):
        return [to_text(x).strip() for x in raw if to_text(x).strip()]
    text = to_text(raw)
    if not text.strip():
        return []
    parts = re.split(r"[\r\n,]+", text) if commas else text.splitlines()
    return [x.strip() for x in parts if x.strip()]


def _step_url_problems(step: dict, scope: Scope | None) -> list[str]:
    """Checks URL fields of one step. When `scope` is provided, renders `{{ expressions }}` first."""
    kind = step.get("type")
    p = step.get("p") or {}
    cat = catalog()
    label = (cat.get(kind) or {}).get("label") or kind or "Step"

    def resolve(val: Any) -> Any:
        if scope is None:
            return val
        if isinstance(val, str):
            try:
                return render(val, scope.lookup)
            except ExprError:
                return ""
        if isinstance(val, list):
            return [resolve(x) for x in val]
        return val

    out: list[str] = []
    if kind in ("goto", "new_tab"):
        val = resolve(p.get("url"))
        why = url_issue(val, allow_bare_domain=True, allow_browser_special=True)
        if why:
            out.append(f"{label}: {why}")
    elif kind == "http":
        val = resolve(p.get("url"))
        why = url_issue(val, allow_bare_domain=False)
        if why:
            out.append(f"{label}: {why}")
    elif kind in ("signup", "login", "account_check"):
        val = resolve(p.get("url"))
        why = url_issue(val, allow_bare_domain=True)
        if why:
            out.append(f"{label}: {why}")
    elif kind == "signup_sites":
        val = resolve(p.get("sites"))
        for item in _split_url_list(val, commas=True):
            why = url_issue(item, allow_bare_domain=True)
            if why:
                out.append(f"{label}: {why}")
    elif kind == "scrape":
        val = resolve(p.get("urls"))
        for item in _split_url_list(val, commas=False):
            why = url_issue(item, allow_bare_domain=True)
            if why:
                out.append(f"{label}: {why}")
    elif kind == "phone_link":
        val = resolve(p.get("url"))
        why = url_issue(val, allow_bare_domain=False, allow_custom_scheme=True)
        if why:
            out.append(f"{label}: {why}")
    return out


def preflight_urls(flow: dict, flows: dict | None = None, profiles: list[dict] | None = None) -> list[dict]:
    """Validates URL fields both statically and after rendering per-profile variables (`{{ expr }}`)."""
    flows = flows or {}
    out: list[dict] = []
    seen_keys: set[tuple[str | None, str | None, str]] = set()

    def walk_flow(cur: dict, scope: Scope | None, pid: str | None, pname: str | None, visited: set[str]) -> None:
        fid = to_text(cur.get("id"))
        if fid and fid in visited:
            return
        if fid:
            visited = visited | {fid}

        def walk_steps(steps: list[dict]) -> None:
            for s in steps:
                if s.get("disabled"):
                    continue
                sid = s.get("id")
                for message in _step_url_problems(s, scope):
                    key = (sid, pid if scope is not None else None, message)
                    if key not in seen_keys:
                        seen_keys.add(key)
                        out.append({
                            "step": sid,
                            "profile_id": pid if scope is not None else None,
                            "profile_name": pname if scope is not None else None,
                            "message": message,
                        })
                if s.get("type") == "call":
                    target_id = to_text((s.get("p") or {}).get("flow"))
                    if target_id and target_id in flows:
                        walk_flow(flows[target_id], scope, pid, pname, visited)
                for b in s.get("branches") or []:
                    walk_steps(b.get("steps") or [])

        walk_steps(cur.get("steps") or [])

    walk_flow(flow, None, None, None, set())
    for prof in profiles or []:
        pid = to_text(prof.get("id")) or None
        pname = to_text(prof.get("name")) or pid
        vals = dict(prof.get("vars") or {})
        fixed = dict(prof.get("fixed") or {})
        walk_flow(flow, Scope(vals, fixed), pid, pname, set())
    return out
