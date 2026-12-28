"""Many AIs behind one call: Claude (as the person's own key) and any other AI connection set up in Settings → AI
(OpenAI, Gemini, Grok, DeepSeek, Mistral, Groq, OpenRouter, Ollama, LM Studio, or a custom address).

Plain httpx, no provider SDKs. Two ways of asking: Anthropic's Messages API, and the OpenAI-style chat completions
API that every other provider here speaks. `ask` walks a chain of connections (the job's own, then the backups) and
moves on when one refuses the key, is rate limited, is down, answers in the wrong form or refuses the request.

Keys never appear in an error, a log line or a returned value: every text that could hold one is scrubbed.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import random
import re
import time
from dataclasses import dataclass
from typing import Any, Callable

import httpx

PRESETS: dict[str, dict] = {
    "anthropic": {"name": "Claude", "base_url": "https://api.anthropic.com", "style": "anthropic", "needs_key": True,
                  "models_hint": ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"]},
    "openai": {"name": "OpenAI", "base_url": "https://api.openai.com/v1", "style": "openai", "needs_key": True,
               "models_hint": ["gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o-mini"]},
    "gemini": {"name": "Gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai", "style": "openai",
               "needs_key": True, "models_hint": ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash-lite"]},
    "xai": {"name": "Grok", "base_url": "https://api.x.ai/v1", "style": "openai", "needs_key": True,
            "models_hint": ["grok-4", "grok-3-mini"]},
    "deepseek": {"name": "DeepSeek", "base_url": "https://api.deepseek.com/v1", "style": "openai", "needs_key": True,
                 "models_hint": ["deepseek-chat", "deepseek-reasoner"]},
    "mistral": {"name": "Mistral", "base_url": "https://api.mistral.ai/v1", "style": "openai", "needs_key": True,
                "models_hint": ["mistral-large-latest", "mistral-medium-latest", "mistral-small-latest"]},
    "groq": {"name": "Groq", "base_url": "https://api.groq.com/openai/v1", "style": "openai", "needs_key": True,
             "models_hint": ["llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct"]},
    "openrouter": {"name": "OpenRouter", "base_url": "https://openrouter.ai/api/v1", "style": "openai", "needs_key": True,
                   "models_hint": ["openai/gpt-5-mini", "google/gemini-2.5-flash", "anthropic/claude-sonnet-5-5"]},
    "ollama": {"name": "Ollama", "base_url": "http://localhost:11434/v1", "style": "openai", "needs_key": False,
               "models_hint": ["qwen3.5:9b", "gemma4:e4b", "qwen3-vl:8b"]},
    "lmstudio": {"name": "LM Studio", "base_url": "http://localhost:1234/v1", "style": "openai", "needs_key": False,
                 "models_hint": []},
    "custom": {"name": "Custom AI", "base_url": "", "style": "openai", "needs_key": False, "models_hint": []},
}
NO_KEY_NEEDED = ("ollama", "lmstudio", "custom")
# Models on this computer: "low" effort means no thinking at all. A small local model thinks for a long time, and its
# thinking counts against the answer's length, so a short JSON answer was cut off before it began.
THINK_OFF_LOCAL = ("ollama", "lmstudio")
CLAUDE_DEFAULT_MODEL = "claude-opus-5-5"
ANTHROPIC_VERSION = "2023-06-01"
# Models whose refused answers the Claude API can hand to another model itself (as in ai_step.py).
FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"}
FALLBACK_BETA = "server-side-fallback-2026-07-01"
EFFORTS = ("low", "medium", "high", "xhigh", "max")
TIMEOUT = httpx.Timeout(180.0, connect=15.0)

# Claude list prices, US$ per 1M tokens: the same table as desktop/src/kit/aiFlow.ts (`costOf`, `costOfReply`).
CLAUDE_PRICES: dict[str, dict[str, float]] = {
    "claude-opus-5-5": {"input": 4, "output": 20, "cacheRead": 0.2},
    "claude-sonnet-5-5": {"input": 2, "output": 10, "cacheRead": 0.1},
    "claude-fable-5-2": {"input": 8, "output": 40, "cacheRead": 0.2},
    "claude-haiku-5-5": {"input": 0.1, "output": 0.5, "cacheRead": 0.01},
    "claude-opus-5": {"input": 5, "output": 25, "cacheRead": 0.5},
    "claude-opus-4-8": {"input": 5, "output": 25, "cacheRead": 0.5},
    "claude-sonnet-5": {"input": 2, "output": 10, "cacheRead": 0.2},
}


class AiError(Exception):
    """What went wrong, in plain words naming the connection. `kind`: auth | rate | network | refused | bad | budget |
    none | format."""

    def __init__(self, kind: str, message: str, *, conn: dict | None = None, status: int | None = None,
                 cost: float | None = None):
        super().__init__(message)
        self.kind = kind
        self.status = status
        self.cost = cost
        self.conn_id = to_text((conn or {}).get("id"))
        self.name = label(conn) if conn else ""
        self.model = to_text((conn or {}).get("model"))


@dataclass
class Answer:
    value: Any
    text: str
    conn_id: str
    name: str
    model: str
    cost: float | None
    tokens_in: int
    tokens_out: int
    ms: int
    provider: str = ""


class Budget:
    """Money one run may spend on AI calls, US$; 0 = no limit."""

    def __init__(self, limit: float):
        try:
            self.limit = max(0.0, float(limit or 0))
        except (TypeError, ValueError):
            self.limit = 0.0
        self.spent = 0.0

    def charge(self, a: Answer | None) -> None:
        if a is not None and a.cost:
            self.spent += float(a.cost)

    def add(self, cost: float | None) -> None:
        if cost:
            self.spent += float(cost)

    def left(self) -> float | None:
        return None if self.limit <= 0 else max(0.0, self.limit - self.spent)

    def over(self) -> bool:
        return self.limit > 0 and self.spent >= self.limit


# MARK: Small helpers

def to_text(v: Any) -> str:
    return "" if v is None else str(v)


def label(conn: dict | None) -> str:
    """"OpenAI (gpt-5)": the connection's shown name and its model."""
    conn = conn or {}
    name = to_text(conn.get("name")).strip() or (PRESETS.get(to_text(conn.get("provider"))) or {}).get("name") or "The AI"
    model = to_text(conn.get("model")).strip()
    return f"{name} ({model})" if model else name


_KEY_LIKE = re.compile(r"\b(sk-[A-Za-z0-9_\-]{8,}|sk_[A-Za-z0-9_\-]{8,}|AIza[0-9A-Za-z_\-]{20,}|xai-[A-Za-z0-9_\-]{8,}|"
                       r"gsk_[A-Za-z0-9_\-]{8,}|Bearer\s+[A-Za-z0-9._\-]{8,})")


def scrub(text: Any, conn: dict | None = None) -> str:
    """`text` without the connection's key, its extra headers' values, or anything that looks like an API key."""
    s = to_text(text)
    conn = conn or {}
    secrets = [to_text(conn.get("key"))] + [to_text(v) for v in (conn.get("headers") or {}).values()]
    for k in sorted({x for x in secrets if len(x) >= 6}, key=len, reverse=True):
        s = s.replace(k, "•••")
    return _KEY_LIKE.sub("•••", s)


def _usable(c: dict) -> bool:
    if not isinstance(c, dict) or not to_text(c.get("model")).strip():
        return False
    return bool(to_text(c.get("key")).strip()) or to_text(c.get("provider")) in NO_KEY_NEEDED


def _claude_conn(ai: dict) -> dict:
    return {"id": "claude", "provider": "anthropic", "name": "Claude", "base_url": PRESETS["anthropic"]["base_url"],
            "style": "anthropic", "key": to_text(ai.get("key")), "model": to_text(ai.get("model")).strip() or CLAUDE_DEFAULT_MODEL,
            "headers": {}, "price_in": 0, "price_out": 0, "json_mode": "schema", "vision": True}


def connections(ai: dict | None) -> list[dict]:
    """Every connection in a run's `ai` (4.1 form), with Claude made from the legacy {"key","model"} when it isn't
    listed. The dicts are the ones in `ai`, so what a call learns (json_mode) lasts for the run."""
    if not isinstance(ai, dict):
        return []
    conns = [c for c in ai.get("connections") or [] if isinstance(c, dict)]
    if not any(to_text(c.get("id")) == "claude" for c in conns) and to_text(ai.get("key")).strip():
        conns.insert(0, _claude_conn(ai))
    for c in conns:
        if to_text(c.get("id")) == "claude" and not to_text(c.get("model")).strip():
            c["model"] = to_text(ai.get("model")).strip() or CLAUDE_DEFAULT_MODEL
    return conns


def chain(ai: dict | None, job: str) -> list[dict]:
    """The connections to try for `job`, in order: the job's own, then the backups; each once, usable ones only."""
    if not isinstance(ai, dict):
        return []
    by_id = {to_text(c.get("id")): c for c in connections(ai)}
    first = to_text((ai.get("jobs") or {}).get(job)).strip() or "claude"
    out: list[dict] = []
    seen: set[str] = set()
    for cid in [first] + [to_text(x) for x in ai.get("backup") or []]:
        c = by_id.get(cid)
        if cid in seen or c is None:
            continue
        seen.add(cid)
        if _usable(c):
            out.append(c)
    return out


# MARK: The AI a flow step uses

LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1", "0.0.0.0")


def is_local(conn: dict) -> bool:
    """It runs on this computer: Ollama, LM Studio, or a Custom AI at a localhost address. (Only Ollama and LM Studio
    answer without thinking and get no pictures in the sign-up helper: a Custom one at localhost may be a gateway to
    an online model.)"""
    if to_text(conn.get("provider")) in THINK_OFF_LOCAL:
        return True
    if to_text(conn.get("provider")) != "custom":
        return False
    from urllib.parse import urlparse
    try:
        host = (urlparse(to_text(conn.get("base_url")).strip()).hostname or "").lower()
    except ValueError:
        return False
    return host in LOCAL_HOSTS or host.startswith("127.")


def choice_of(p: dict | None, settings: dict | None) -> str:
    """A step's "Which AI": its own, else its flow's (Flow settings → Which AI), else "" for Settings → AI's."""
    own = to_text((p or {}).get("ai")).strip()
    if own and own != "flow":
        return own
    flow = to_text((settings or {}).get("ai")).strip()
    return "" if flow in ("", "flow", "settings") else flow


def for_step(ai: dict | None, job: str, choice: str) -> list[dict]:
    """The AIs to try for a flow step, in order. "" follows Settings → AI (the job's AI, then the backups). "local"
    and "online" keep only AIs of that kind: the job's chain first, then the others in Settings' order, so a local
    choice never reaches the internet. An AI's id puts it first, with the job's backups of its own kind after it."""
    choice = to_text(choice).strip()
    base = chain(ai, job)
    if choice in ("", "settings", "flow"):
        return base
    usable = [c for c in connections(ai) if _usable(c)]
    out: list[dict] = []
    if choice in ("local", "online"):
        want = choice == "local"
        for c in base + usable:
            if is_local(c) == want and not any(c is x for x in out):
                out.append(c)
        return out
    first = next((c for c in usable if to_text(c.get("id")) == choice), None)
    if first is None:
        return []
    return [first] + [c for c in base if c is not first and is_local(c) == is_local(first)]


def why_none(ai: dict | None, choice: str) -> str | None:
    """Why `for_step` found nothing for a choice made in the flow, in plain words; None for Settings' own choice."""
    choice = to_text(choice).strip()
    if choice in ("", "settings", "flow"):
        return None
    if choice == "local":
        return "it is set to use an AI on this computer, and none is set up. Add Ollama or LM Studio, with a model, in Settings → AI."
    if choice == "online":
        return "it is set to use an online AI, and none is set up. Add your Claude key or another AI in Settings → AI."
    named = next((c for c in connections(ai) if to_text(c.get("id")) == choice), None)
    if named is None:
        return "the AI it names was removed from Settings → AI. Choose another in the step or in Flow settings."
    return f"{label(named)} has no model or key yet. Finish it in Settings → AI."


def pick(ai: dict | None, ids: list[str]) -> list[dict]:
    """The usable connections named in `ids`, in that order."""
    by_id = {to_text(c.get("id")): c for c in connections(ai)}
    out: list[dict] = []
    for cid in ids or []:
        c = by_id.get(to_text(cid))
        if c is not None and _usable(c) and c not in out:
            out.append(c)
    return out


def is_claude_model(model: str) -> bool:
    return to_text(model).startswith("claude")


def _claude_cost_of(model: str, u: dict) -> float:
    price = CLAUDE_PRICES.get(model) or CLAUDE_PRICES[CLAUDE_DEFAULT_MODEL]
    inp = int(u.get("input_tokens") or 0)
    write = int(u.get("cache_creation_input_tokens") or 0)
    read = int(u.get("cache_read_input_tokens") or 0)
    out = int(u.get("output_tokens") or 0)
    if model == "claude-haiku-5-5" and inp + write + read > 100_000:
        price = {"input": 0.5, "output": 2.5, "cacheRead": 0.05}
    return (inp * price["input"] + write * price["input"] * 1.25 + read * price["cacheRead"] + out * price["output"]) / 1_000_000


def claude_cost(model: str, usage: dict) -> float:
    """What one Claude reply cost (costOfReply in aiFlow.ts): every model that ran for it, at its own price."""
    runs = [it for it in usage.get("iterations") or [] if isinstance(it, dict) and it.get("type") in ("message", "fallback_message")]
    if not runs:
        return _claude_cost_of(model, usage)
    return sum(_claude_cost_of(to_text(it.get("model")) or model, it) for it in runs)


def cost_of(conn: dict, model: str, usage: dict, tokens_in: int, tokens_out: int) -> float | None:
    """US$: the connection's own prices when it has them, Claude's list prices for a Claude model on the Anthropic
    style, else unknown."""
    try:
        pin, pout = float(conn.get("price_in") or 0), float(conn.get("price_out") or 0)
    except (TypeError, ValueError):
        pin = pout = 0.0
    if pin > 0 or pout > 0:
        return (tokens_in * pin + tokens_out * pout) / 1_000_000
    if style_of(conn) == "anthropic" and is_claude_model(model):
        return claude_cost(model, usage or {})
    return None


def style_of(conn: dict) -> str:
    s = to_text(conn.get("style")).strip()
    if s in ("openai", "anthropic"):
        return s
    return (PRESETS.get(to_text(conn.get("provider"))) or {}).get("style") or "openai"


def base_of(conn: dict) -> str:
    b = to_text(conn.get("base_url")).strip() or (PRESETS.get(to_text(conn.get("provider"))) or {}).get("base_url") or ""
    return b.rstrip("/")


def _anthropic_url(conn: dict, path: str) -> str:
    base = base_of(conn)
    return (base if base.endswith("/v1") else base + "/v1") + path


def first_json(text: str, schema: dict | None = None) -> Any:
    """The JSON object in a reply (also inside ```json fences, in a list, or after some words): the first one with the
    schema's parts when a schema is given, else the first of all; ValueError when none."""
    t = text.strip()
    try:
        v = json.loads(t)
        if isinstance(v, dict):
            return v
    except ValueError:
        pass
    dec = json.JSONDecoder()
    first: Any = None
    for m in re.finditer(r"\{", t):
        try:
            v, _end = dec.raw_decode(t, m.start())
        except ValueError:
            continue
        if isinstance(v, dict):
            if schema is None or fits(v, schema):
                return v
            first = v if first is None else first      # a model may repeat the schema before its answer
    if first is None:
        raise ValueError("no JSON object")
    return first


def fits(value: Any, schema: dict) -> bool:
    """The answer is an object with the schema's required keys (a light check; the providers enforce the rest)."""
    if not isinstance(schema, dict):
        return True
    if schema.get("type") == "object" or "properties" in schema:
        if not isinstance(value, dict):
            return False
        return all(k in value for k in schema.get("required") or [])
    return True


_THINK = re.compile(r"<think>.*?</think>", re.S)


def _strip_think(text: str) -> str:
    """The answer without the model's thinking: also when only the closing tag came (the opening one was in the
    prompt), or the answer was cut off before the thinking ended."""
    text = _THINK.sub("", text)
    if "</think>" in text:
        text = text.rsplit("</think>", 1)[1]
    return text.split("<think>", 1)[0].strip()


def _server_message(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return resp.text[:300]
    if isinstance(body, list) and body:
        body = body[0]
    if isinstance(body, dict):
        err = body.get("error") if isinstance(body.get("error"), (dict, str)) else body
        if isinstance(err, str):
            return err
        if isinstance(err, dict):
            return to_text(err.get("message") or err.get("type") or "")
    return ""


def _status_error(conn: dict, resp: httpx.Response) -> AiError:
    """An HTTP error answer as an AiError, in plain words."""
    code = resp.status_code
    said = scrub(_server_message(resp), conn)[:300]
    low = said.lower()
    who = label(conn)
    credit = any(w in low for w in ("credit balance", "billing", "insufficient_quota", "quota", "insufficient balance", "payment"))
    if code == 402 or (code in (400, 403, 429) and credit):
        return AiError("auth", f"The account behind {who}'s key is out of credit or over its quota. Check it with the provider.", conn=conn, status=code)
    if code == 401:
        return AiError("auth", f"{who} refused the key. Check it in Settings → AI.", conn=conn, status=code)
    if code == 403:
        return AiError("auth", f"{who} won't let this key use that model. Check the key and model in Settings → AI.", conn=conn, status=code)
    if code == 429:
        return AiError("rate", f"{who} is getting too many requests from this key right now.", conn=conn, status=code)
    if code == 404:
        return AiError("bad", f"{who} doesn't know that model or address (404). Check the model and address in Settings → AI."
                       + (f" It said: {said}" if said else ""), conn=conn, status=code)
    if code in (408, 409) or code >= 500:
        return AiError("network", f"{who} had a problem on its side ({code}). Try again in a minute.", conn=conn, status=code)
    return AiError("bad", f"{who} couldn't take this request ({code})" + (f": {said}" if said else "."), conn=conn, status=code)


async def _post(client: httpx.AsyncClient, conn: dict, url: str, headers: dict, body: dict) -> httpx.Response:
    try:
        return await client.post(url, headers=headers, json=body)
    except httpx.TimeoutException:
        raise AiError("network", f"{label(conn)} took too long to answer.", conn=conn) from None
    except (httpx.HTTPError, OSError):
        if conn.get("provider") == "ollama" and is_local(conn):
            raise AiError("network", f"Couldn't reach {label(conn)}. Is Ollama on? Turn it on in Settings → AI (Ollama on this computer).", conn=conn) from None
        raise AiError("network", f"Couldn't reach {label(conn)}. Check the internet connection and its address in Settings → AI.", conn=conn) from None


def _extra_headers(conn: dict) -> dict:
    return {to_text(k): to_text(v) for k, v in (conn.get("headers") or {}).items() if to_text(k).strip()}


def _schema_prompt(schema: dict) -> str:
    return ("\n\nAnswer with only one JSON object, no other words and no code fences. It must follow this JSON schema:\n"
            + json.dumps(schema, ensure_ascii=False))


# MARK: Anthropic Messages

async def _ask_anthropic(client: httpx.AsyncClient, conn: dict, system: str, parts: list[dict], schema: dict | None,
                         max_tokens: int, effort: str) -> tuple[Any, str, dict, int, int, str]:
    model = to_text(conn.get("model")).strip()
    content: list[dict] = []
    for p in parts:
        if p.get("type") == "image":
            content.append({"type": "image", "source": {"type": "base64", "media_type": to_text(p.get("media_type")) or "image/jpeg",
                                                        "data": to_text(p.get("data"))}})
        elif to_text(p.get("text")):
            content.append({"type": "text", "text": to_text(p.get("text"))})
    body: dict[str, Any] = {"model": model, "max_tokens": int(max_tokens), "messages": [{"role": "user", "content": content}]}
    if system:
        body["system"] = system
    output: dict[str, Any] = {}
    if is_claude_model(model):
        output["effort"] = effort if effort in EFFORTS else "low"
    if schema is not None:
        output["format"] = {"type": "json_schema", "schema": schema}
    if output:
        body["output_config"] = output
    headers = {"x-api-key": to_text(conn.get("key")), "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json",
               **_extra_headers(conn)}
    fallbacks = model in FALLBACK_MODELS and base_of(conn).startswith("https://api.anthropic.com")
    if fallbacks:
        body["fallbacks"] = "default"     # a refused answer is tried on another Claude model by the API itself
        headers["anthropic-beta"] = FALLBACK_BETA
    url = _anthropic_url(conn, "/messages")
    resp = await _post(client, conn, url, headers, body)
    if resp.status_code == 400 and fallbacks:
        # An account or model without server-side fallbacks: asked once more without them (as ai_step.py does).
        body.pop("fallbacks", None)
        headers.pop("anthropic-beta", None)
        resp = await _post(client, conn, url, headers, body)
    if resp.status_code >= 400:
        raise _status_error(conn, resp)
    try:
        data = resp.json()
    except ValueError:
        raise AiError("format", f"{label(conn)} sent back something that isn't an answer.", conn=conn) from None
    usage = data.get("usage") or {}
    tin = int(usage.get("input_tokens") or 0) + int(usage.get("cache_creation_input_tokens") or 0) + int(usage.get("cache_read_input_tokens") or 0)
    tout = int(usage.get("output_tokens") or 0)
    used = to_text(data.get("model")) or model
    cost = cost_of(conn, used, usage, tin, tout)
    if data.get("stop_reason") == "refusal":
        why = to_text(((data.get("stop_details") or {}).get("explanation")) or "").strip()
        raise AiError("refused", f"{label(conn)} declined to answer this." + (f" {scrub(why, conn)[:200]}" if why else ""), conn=conn, cost=cost)
    text = "".join(to_text(b.get("text")) for b in data.get("content") or [] if isinstance(b, dict) and b.get("type") == "text").strip()
    if data.get("stop_reason") == "max_tokens" and (schema is not None or not text):
        raise AiError("format", f"{label(conn)}'s answer was too long and was cut off.", conn=conn, cost=cost)
    value: Any = text
    if schema is not None:
        try:
            value = first_json(text, schema)
        except ValueError:
            raise AiError("format", f"{label(conn)}'s answer wasn't in the form asked for.", conn=conn, cost=cost) from None
        if not fits(value, schema):
            raise AiError("format", f"{label(conn)}'s answer was missing parts that were asked for.", conn=conn, cost=cost)
    return value, text, usage, tin, tout, used


# MARK: OpenAI-style chat completions

MODES = ("schema", "object", "text")


def _openai_messages(system: str, parts: list[dict], schema: dict | None, mode: str) -> list[dict]:
    sys_text = system or ""
    if schema is not None and mode in ("object", "text"):
        sys_text += _schema_prompt(schema)
    images = [p for p in parts if p.get("type") == "image"]
    texts = [to_text(p.get("text")) for p in parts if p.get("type") != "image" and to_text(p.get("text"))]
    if images:
        content: Any = []
        for p in parts:
            if p.get("type") == "image":
                mt = to_text(p.get("media_type")) or "image/jpeg"
                content.append({"type": "image_url", "image_url": {"url": f"data:{mt};base64,{to_text(p.get('data'))}"}})
            elif to_text(p.get("text")):
                content.append({"type": "text", "text": to_text(p.get("text"))})
    else:
        content = "\n\n".join(texts)    # plain string: some servers (DeepSeek, older local ones) take nothing else
    out: list[dict] = []
    if sys_text.strip():
        out.append({"role": "system", "content": sys_text.strip()})
    out.append({"role": "user", "content": content})
    return out


def _guess_cause(said: str, body: dict) -> str:
    """Which part of a refused (400) request to change next: effort | maxkey | format | ''."""
    low = said.lower()
    if "reasoning" in low and "reasoning_effort" in body:
        return "effort"
    if "max_completion_tokens" in low and "max_tokens" in body:
        return "maxkey"
    if "max_tokens" in low and "max_completion_tokens" in body and ("unsupported" in low or "unrecognized" in low or "unknown" in low):
        return "maxkey"
    if any(w in low for w in ("response_format", "json_schema", "json_object", "json mode", "structured output", "schema")) and "response_format" in body:
        return "format"
    if "reasoning_effort" in body:
        return "effort"
    if "response_format" in body:
        return "format"
    return ""


async def _ask_openai(client: httpx.AsyncClient, conn: dict, system: str, parts: list[dict], schema: dict | None,
                      max_tokens: int, effort: str, *, start_mode: str | None = None) -> tuple[Any, str, dict, int, int, str]:
    model = to_text(conn.get("model")).strip()
    mode = start_mode or (to_text(conn.get("json_mode")) if to_text(conn.get("json_mode")) in MODES else "schema")
    max_key = to_text(conn.get("_max_key")) or ("max_completion_tokens" if to_text(conn.get("provider")) == "openai" else "max_tokens")
    send_effort = conn.get("_effort") is not False and effort in ("low", "medium", "high")
    think_off = bool(conn.get("_think_off")) or (effort == "low" and to_text(conn.get("provider")) in THINK_OFF_LOCAL)
    headers = {"content-type": "application/json", **({"authorization": f"Bearer {to_text(conn.get('key'))}"} if to_text(conn.get("key")) else {}),
               **_extra_headers(conn)}
    url = base_of(conn) + "/chat/completions"
    effort_tried = maxkey_tried = False
    for _attempt in range(6):
        body: dict[str, Any] = {"model": model, "messages": _openai_messages(system, parts, schema, mode), max_key: int(max_tokens)}
        if send_effort:
            body["reasoning_effort"] = "none" if think_off else effort
        if schema is not None and mode == "schema":
            body["response_format"] = {"type": "json_schema", "json_schema": {"name": "answer", "strict": True, "schema": schema}}
        elif schema is not None and mode == "object":
            body["response_format"] = {"type": "json_object"}
        resp = await _post(client, conn, url, headers, body)
        if resp.status_code in (400, 422):
            cause = _guess_cause(_server_message(resp), body)
            if cause == "effort" and not effort_tried:
                effort_tried, send_effort = True, False
                conn["_effort"] = False
                continue
            if cause == "maxkey" and not maxkey_tried:
                maxkey_tried = True
                max_key = "max_tokens" if max_key == "max_completion_tokens" else "max_completion_tokens"
                conn["_max_key"] = max_key
                continue
            if cause == "format" and mode != "text":
                mode = MODES[MODES.index(mode) + 1]
                continue
        if resp.status_code >= 400:
            raise _status_error(conn, resp)
        if send_effort and conn.get("_effort") is None:
            conn["_effort"] = True
        break
    else:
        raise AiError("bad", f"{label(conn)} couldn't take this request.", conn=conn)
    try:
        data = resp.json()
        choice = (data.get("choices") or [{}])[0] or {}
        msg = choice.get("message") or {}
    except (ValueError, AttributeError, IndexError, TypeError):
        raise AiError("format", f"{label(conn)} sent back something that isn't an answer.", conn=conn) from None
    failed = data.get("error") or choice.get("error")
    if failed and not msg.get("content"):     # an error under a 200 (OpenRouter, when the model behind it fails): said as that error
        code = failed.get("code") if isinstance(failed, dict) else None
        raise _status_error(conn, httpx.Response(code if isinstance(code, int) and 400 <= code < 600 else 502, json={"error": failed}))
    usage = data.get("usage") or {}
    tin, tout = int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0)
    used = to_text(data.get("model")) or model
    cost = cost_of(conn, used, usage, tin, tout)
    if msg.get("refusal"):
        raise AiError("refused", f"{label(conn)} declined to answer this. {scrub(msg.get('refusal'), conn)[:200]}".strip(), conn=conn, cost=cost)
    if choice.get("finish_reason") == "content_filter":
        raise AiError("refused", f"{label(conn)} declined to answer this (its content filter stopped it).", conn=conn, cost=cost)
    raw = msg.get("content")
    if isinstance(raw, list):     # a few servers send content as parts
        raw = "".join(to_text(x.get("text")) for x in raw if isinstance(x, dict))
    text = _strip_think(to_text(raw))
    thought = msg.get("reasoning") or msg.get("reasoning_content") or "<think>" in to_text(raw)
    if (choice.get("finish_reason") == "length" and not text and thought and send_effort and not think_off
            and not conn.get("_think_off")):
        conn["_think_off"] = True      # it spent the whole answer thinking: once more without, and so for the rest of the run
        return await _ask_openai(client, conn, system, parts, schema, max_tokens, effort, start_mode=mode)
    if choice.get("finish_reason") == "length" and (schema is not None or not text):
        raise AiError("format", f"{label(conn)}'s answer was too long and was cut off.", conn=conn, cost=cost)
    value: Any = text
    if schema is not None:
        try:
            value = first_json(text, schema)
        except ValueError:
            raise AiError("format", f"{label(conn)}'s answer wasn't in the form asked for.", conn=conn, cost=cost) from None
        if not fits(value, schema):
            raise AiError("format", f"{label(conn)}'s answer was missing parts that were asked for.", conn=conn, cost=cost)
        if not to_text(conn.get("json_mode")):
            conn["json_mode"] = mode       # what worked, for the rest of this run
    elif not text:
        raise AiError("format", f"{label(conn)} sent back an empty answer.", conn=conn, cost=cost)
    return value, text, usage, tin, tout, used


# MARK: Asking

FALL_THROUGH = ("auth", "rate", "network", "format", "refused")


async def ask_one(conn: dict, *, system: str, parts: list[dict], schema: dict | None = None, max_tokens: int = 2000,
                  effort: str = "low", start_mode: str | None = None) -> Answer:
    """One connection, no fallbacks. Images are left out for a connection that can't see them."""
    if not conn.get("vision"):
        parts = [p for p in parts if p.get("type") != "image"]
    t0 = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            if style_of(conn) == "anthropic":
                value, text, usage, tin, tout, used = await _ask_anthropic(client, conn, system, parts, schema, max_tokens, effort)
            else:
                value, text, usage, tin, tout, used = await _ask_openai(client, conn, system, parts, schema, max_tokens, effort, start_mode=start_mode)
    except AiError as e:
        e.args = (scrub(str(e), conn),)
        raise
    except asyncio.CancelledError:
        raise
    except Exception as e:   # anything unexpected, without its text (it could hold a request detail)
        raise AiError("network", f"Asking {label(conn)} failed ({type(e).__name__}).", conn=conn) from None
    return Answer(value=value, text=text, conn_id=to_text(conn.get("id")), name=to_text(conn.get("name")) or label(conn),
                  model=used or to_text(conn.get("model")), cost=cost_of(conn, used, usage, tin, tout), tokens_in=tin,
                  tokens_out=tout, ms=int((time.monotonic() - t0) * 1000), provider=to_text(conn.get("provider")))


async def ask(conns: list[dict], *, system: str, parts: list[dict], schema: dict | None = None, max_tokens: int = 2000,
              effort: str = "low", budget: Budget | None = None, log: Callable[[str], None] | None = None,
              local_pictures: bool = True) -> Answer:
    """Asks the first connection; on a refused key, a rate limit, an outage, an answer in the wrong form or a refusal,
    the next. Raises AiError("none") for an empty chain, AiError("budget") before a call once the budget is spent,
    else the last error. local_pictures=False leaves the pictures out for an AI on this computer only."""
    if not conns:
        raise AiError("none", "No AI is set up for this. Add one in Settings → AI.")
    last: AiError | None = None
    for i, conn in enumerate(conns):
        if budget is not None and budget.over():
            raise AiError("budget", f"This run has spent its AI budget (${budget.limit:.2f}). Raise it in Settings → Sign up.", conn=conn)
        try:
            own = parts
            if not local_pictures and to_text(conn.get("provider")) in THINK_OFF_LOCAL:
                own = [p for p in parts if p.get("type") != "image"]
            a = await ask_one(conn, system=system, parts=own, schema=schema, max_tokens=max_tokens, effort=effort)
        except AiError as e:
            if budget is not None:
                budget.add(e.cost)
            if e.kind not in FALL_THROUGH:
                raise
            last = e
            if log is not None and i + 1 < len(conns):
                try:
                    log(scrub(f"{e} Trying {label(conns[i + 1])} instead.", conn))
                except Exception:
                    pass
            continue
        if budget is not None:
            budget.charge(a)
        return a
    assert last is not None
    raise last


# MARK: Models and Test

async def models(conn: dict) -> list[str]:
    """The models the connection offers, sorted."""
    headers = _extra_headers(conn)
    anthropic = style_of(conn) == "anthropic"
    if anthropic:
        headers.update({"x-api-key": to_text(conn.get("key")), "anthropic-version": ANTHROPIC_VERSION})
        url = _anthropic_url(conn, "/models")
    else:
        if to_text(conn.get("key")):
            headers["authorization"] = f"Bearer {to_text(conn.get('key'))}"
        url = base_of(conn) + "/models"
    out: set[str] = set()
    params: dict[str, Any] = {"limit": 1000} if anthropic else {}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0)) as client:
            for _page in range(10):
                try:
                    resp = await client.get(url, headers=headers, params=params)
                except httpx.TimeoutException:
                    raise AiError("network", f"{label(conn)} took too long to list its models.", conn=conn) from None
                except (httpx.HTTPError, OSError):
                    raise AiError("network", f"Couldn't reach {label(conn)}. Check the internet connection and its address in Settings → AI.", conn=conn) from None
                if resp.status_code >= 400:
                    raise _status_error(conn, resp)
                try:
                    data = resp.json()
                except ValueError:
                    raise AiError("format", f"{label(conn)} didn't send a list of models.", conn=conn) from None
                items = data.get("data") if isinstance(data, dict) else data
                if items is None and isinstance(data, dict):
                    items = data.get("models")
                for m in items or []:
                    mid = to_text(m.get("id") or m.get("name") if isinstance(m, dict) else m).strip()
                    if mid.startswith("models/"):
                        mid = mid[len("models/"):]
                    if mid:
                        out.add(mid)
                if anthropic and isinstance(data, dict) and data.get("has_more") and data.get("last_id"):
                    params = {"limit": 1000, "after_id": data["last_id"]}
                    continue
                break
    except AiError as e:
        e.args = (scrub(str(e), conn),)
        raise
    except Exception as e:   # a key or address that can't be sent at all, without its text (as ask_one)
        raise AiError("network", f"Asking {label(conn)} for its models failed ({type(e).__name__}).", conn=conn) from None
    return sorted(out)


def digit_picture(digit: str) -> str:
    """A small JPEG (base64) showing one big digit, for the vision check."""
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGB", (240, 240), "white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.load_default(size=180)
        draw.text((120, 120), digit, fill="black", font=font, anchor="mm")
    except (TypeError, ValueError, OSError):   # an old Pillow without scalable default fonts: a small one blown up
        small = Image.new("RGB", (12, 12), "white")
        ImageDraw.Draw(small).text((3, 0), digit, fill="black")
        img = small.resize((240, 240), Image.NEAREST)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode("ascii")


TEST_SCHEMA = {"type": "object", "properties": {"answer": {"type": "string"}}, "required": ["answer"], "additionalProperties": False}


async def test(conn: dict) -> dict:
    """A tiny real call: does it answer, which JSON way works, can it see pictures, and its models."""
    c = dict(conn)
    c["json_mode"] = ""
    out: dict[str, Any] = {"ok": False, "error": "", "json_mode": "", "vision": False, "models": [], "reply_ms": 0}
    try:
        out["models"] = await models(c)
    except AiError:
        pass
    if not to_text(c.get("model")).strip():
        out["error"] = f"Choose a model for {label(c)} first."
        return out
    try:
        a = await ask_one(c, system="You are checking that a connection works.", parts=[{"type": "text", "text": "Reply with the single word: ready"}],
                          max_tokens=1000, effort="low")
        out["ok"], out["reply_ms"] = True, a.ms
    except AiError as e:
        out["error"] = scrub(str(e), conn)
        return out
    # JSON: the Anthropic style always has the schema way; the OpenAI style tries schema → object → text.
    schema_parts = [{"type": "text", "text": "Give the answer \"blue\"."}]
    modes = ("schema",) if style_of(c) == "anthropic" else MODES
    for mode in modes:
        try:
            c["json_mode"] = ""
            a = await ask_one(c, system="Answer in JSON.", parts=schema_parts, schema=TEST_SCHEMA, max_tokens=1000, effort="low", start_mode=mode)
            out["json_mode"] = c.get("json_mode") or mode
            break
        except AiError as e:
            if e.kind != "format":
                break
    # Vision: a picture of a digit; it can see only if it names the right one.
    try:
        digit = random.choice("345689")
        pic = digit_picture(digit)
    except Exception:
        pic = ""
    if pic:
        try:
            c["vision"] = True
            a = await ask_one(c, system="", parts=[{"type": "image", "data": pic},
                                                    {"type": "text", "text": "Which single digit is shown in this picture? Answer with just the digit."}],
                              max_tokens=1000, effort="low")
            found = re.findall(r"\d", a.text)
            out["vision"] = bool(found) and found[0] == digit
        except AiError:
            out["vision"] = False
    return out


async def ask_once(cfg: dict) -> dict:
    """The `ai_ask` oneshot: {ai, job, connection_ids?, system, prompt, schema?, max_tokens?} →
    {value, text, provider, model, cost, name, conn_id}."""
    ai = cfg.get("ai") or {}
    ids = cfg.get("connection_ids")
    conns = pick(ai, ids) if ids else chain(ai, to_text(cfg.get("job")) or "ask")
    a = await ask(conns, system=to_text(cfg.get("system")), parts=[{"type": "text", "text": to_text(cfg.get("prompt"))}],
                  schema=cfg.get("schema") or None, max_tokens=int(cfg.get("max_tokens") or 2000),
                  effort=to_text(cfg.get("effort")) or "low")
    return {"value": a.value, "text": a.text, "provider": a.provider, "model": a.model, "cost": a.cost, "name": a.name, "conn_id": a.conn_id}


def _is_credit_message(msg: str, status: int | None) -> bool:
    low = msg.lower()
    return status == 402 or any(w in low for w in ("out of credit", "credit balance", "billing", "insufficient_quota", "quota", "insufficient balance", "payment"))


async def _probe_connection(conn: dict) -> dict:
    """Checks that one AI connection authenticates and has credit left, without printing or returning its key."""
    cid = to_text(conn.get("id"))
    who = label(conn)
    model = to_text(conn.get("model")).strip()
    provider = to_text(conn.get("provider"))
    if not model:
        return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": "bad",
                "message": f"Choose a model for {who} in Settings → AI.", "balance": None}
    if not to_text(conn.get("key")).strip() and provider not in NO_KEY_NEEDED:
        return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": "auth",
                "message": f"{who} has no API key set in Settings → AI.", "balance": None}

    # OpenRouter provides a free key & remaining-credit endpoint.
    if provider == "openrouter" or base_of(conn).startswith("https://openrouter.ai/api"):
        headers = {**_extra_headers(conn), "authorization": f"Bearer {to_text(conn.get('key'))}"}
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=10.0)) as client:
                resp = await client.get(base_of(conn) + "/auth/key", headers=headers)
        except httpx.TimeoutException:
            return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": "network",
                    "message": f"{who} took too long to answer.", "balance": None}
        except (httpx.HTTPError, OSError):
            return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": "network",
                    "message": f"Couldn't reach {who}. Check the internet connection.", "balance": None}
        if resp.status_code >= 400:
            err = _status_error(conn, resp)
            kind = "credit" if _is_credit_message(str(err), err.status) else err.kind
            return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": kind,
                    "message": scrub(str(err), conn), "balance": None}
        try:
            data = (resp.json() or {}).get("data") or {}
        except ValueError:
            data = {}
        limit = data.get("limit")
        remaining = data.get("limit_remaining")
        if limit is not None and remaining is not None:
            try:
                rem = float(remaining)
            except (TypeError, ValueError):
                rem = None
            if rem is not None and rem <= 0:
                return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": "credit",
                        "message": f"The account behind {who}'s key has no credit remaining.", "balance": 0.0}
            return {"id": cid, "name": who, "model": model, "provider": provider, "status": "ok", "kind": "",
                    "message": f"{who} key is valid" + (f" (${rem:.2f} remaining)." if rem is not None else "."), "balance": rem}
        return {"id": cid, "name": who, "model": model, "provider": provider, "status": "ok", "kind": "",
                "message": f"{who} key is valid.", "balance": None}

    # Other providers don't expose a universal free balance endpoint, so make a tiny probe call.
    probe = dict(conn)
    probe["vision"] = False
    try:
        await ask_one(probe, system="", parts=[{"type": "text", "text": "ok"}], max_tokens=16, effort="low")
        return {"id": cid, "name": who, "model": model, "provider": provider, "status": "ok", "kind": "",
                "message": f"{who} answered and has credit.", "balance": None}
    except AiError as e:
        # Format/refusal means auth succeeded and billing allowed the call to execute (e.g. reasoning model hit 16 tokens).
        if e.kind in ("format", "refused"):
            return {"id": cid, "name": who, "model": model, "provider": provider, "status": "ok", "kind": "",
                    "message": f"{who} accepted the key and has credit.", "balance": None}
        kind = "credit" if _is_credit_message(str(e), e.status) else e.kind
        return {"id": cid, "name": who, "model": model, "provider": provider, "status": "fail", "kind": kind,
                "message": scrub(str(e), conn), "balance": None}


async def preflight(cfg: dict) -> dict:
    """Checks AI keys and credit for each unique `{job, choice}` used by a flow, deduplicating connection probes."""
    ai = cfg.get("ai")
    jobs = cfg.get("checks") or []
    cache: dict[str, dict] = {}
    results: list[dict] = []
    seen_chains: set[tuple[str, str]] = set()
    ok = True
    has_warnings = False

    for entry in jobs:
        job = to_text(entry.get("job")) or "ask"
        choice = to_text(entry.get("choice")).strip()
        key = (job, choice)
        if key in seen_chains:
            continue
        seen_chains.add(key)
        conns = for_step(ai, job, choice)
        if not conns:
            msg = why_none(ai, choice) or "No AI key is configured for this flow. Add one in Settings → AI."
            ok = False
            results.append({"job": job, "choice": choice, "status": "fail", "kind": "none", "name": choice or job,
                            "message": msg, "balance": None})
            continue
        probed: list[dict] = []
        for c in conns:
            cid = to_text(c.get("id"))
            if cid not in cache:
                cache[cid] = await _probe_connection(c)
            probed.append(cache[cid])
        first = probed[0]
        if first["status"] == "ok":
            results.append({"job": job, "choice": choice, "status": "ok", "kind": "", "name": first["name"],
                            "message": first["message"], "balance": first.get("balance")})
            continue
        backup = next((p for p in probed[1:] if p["status"] == "ok"), None)
        if backup is not None:
            has_warnings = True
            results.append({"job": job, "choice": choice, "status": "warn", "kind": first["kind"], "name": first["name"],
                            "message": f"{first['message']} Backup {backup['name']} is ready.", "balance": backup.get("balance")})
        else:
            ok = False
            results.append({"job": job, "choice": choice, "status": "fail", "kind": first["kind"], "name": first["name"],
                            "message": first["message"], "balance": first.get("balance")})

    return {"ok": ok, "has_warnings": has_warnings, "checks": results}
