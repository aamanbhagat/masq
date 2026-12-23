"""The Ask AI step: a question for Claude, with the page's text or a picture of the window if the step says so, and
the answer saved into a variable. It uses the person's own Claude API key (Settings → AI), which the core sends with
a run only when the flow has such a step, and only reads: nothing on the page is pressed, typed or scrolled. When
Settings → AI gives the Ask AI job another AI (OpenAI, Gemini, a local one…), the step asks it through `llm.py`
instead, with the backups after it; a Claude that fails on its key, a rate limit or an outage also hands over to them.

Written against the official `anthropic` package, with only calls that both its 0.x releases (the newest one that
installs on Python 3.9, which a Mac's own Python is) and its current releases have; what is newer than 0.x knows
(fallbacks, the answer's format) goes in `extra_body`.
"""
from __future__ import annotations

import json
from typing import Any

import llm
from flow import FlowError, Run, to_number, to_text

# Models whose refused answers the API can hand to another model itself (Claude Haiku 5.5 has no such fallback).
FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"}
DEFAULT_MODEL = "claude-opus-5-5"
PAGE_TEXT = 30_000  # characters of the page's text the AI is shown
OTHER_MAX_TOKENS = 8000  # for AIs other than Claude: several cap an answer at 8K tokens

SYSTEM = (
    "You are one step inside a browser automation that runs without a person watching. You are given a question or "
    "job, and sometimes what the browser shows right now (its text, a picture of the window, or both). Answer from "
    "what you are given; when it doesn't hold the answer, say so plainly in the answer rather than guessing. Keep the "
    "answer to what was asked, with no greeting or explanation around it, because the flow uses it as a value."
)

TEXT_PAGE_JS = "() => [location.href, document.title, ((document.body && document.body.innerText) || '').replace(/\\n{3,}/g, '\\n\\n').slice(0, %d)]" % PAGE_TEXT


def split_list(text: str) -> list[str]:
    """"a, b, c" or one per line → ["a", "b", "c"], each once (a schema's names and choices can't repeat)."""
    out: list[str] = []
    for x in to_text(text).replace("\n", ",").split(","):
        x = x.strip()
        if x and x not in out:
            out.append(x)
    return out


def answer_schema(kind: str, fields: list[str], options: list[str]) -> dict | None:
    """The JSON schema the answer must follow, wrapped as {"answer": …}; None for plain text."""
    if kind == "text":
        return None
    if kind == "fields":
        if not fields:
            raise FlowError("value", "Ask AI: write the names of the values to give back.")
        inner: dict = {"type": "object", "properties": {f: {"type": "string"} for f in fields}, "required": fields, "additionalProperties": False}
    elif kind == "yesno":
        inner = {"type": "boolean"}
    elif kind == "number":
        inner = {"type": "number"}
    elif kind == "pick":
        if not options:
            raise FlowError("value", "Ask AI: write the choices, separated by commas.")
        inner = {"type": "string", "enum": options}
    elif kind == "list":
        inner = {"type": "array", "items": {"type": "string"}}
    else:
        raise FlowError("value", f"Ask AI: unknown kind of answer {kind!r}.")
    return {"type": "object", "properties": {"answer": inner}, "required": ["answer"], "additionalProperties": False}


def request(config: dict, p: dict, prompt: str, page: dict | None) -> dict:
    """The keyword arguments for `client.messages.create`."""
    model = to_text(p.get("model")).strip() or to_text(config.get("model")).strip() or DEFAULT_MODEL
    kind = to_text(p.get("answer")).strip() or "text"
    schema = answer_schema(kind, split_list(p.get("fields")), split_list(p.get("options")))
    content: list[dict] = []
    if page:
        if page.get("shot"):
            content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": page["shot"]}})
        about = f"The browser shows {page.get('title') or 'a page'} at {page.get('url') or 'an unknown address'}."
        if page.get("text") is not None:
            about += "\n\nThe page's text:\n<page_text>\n" + page["text"] + "\n</page_text>"
        content.append({"type": "text", "text": about})
    content.append({"type": "text", "text": prompt})
    think = to_text(p.get("think")).strip() or "medium"
    extra: dict[str, Any] = {"output_config": {"effort": think if think in ("low", "medium", "high") else "medium"}}
    if schema is not None:
        extra["output_config"]["format"] = {"type": "json_schema", "schema": schema}
    headers: dict[str, str] = {}
    if model in FALLBACK_MODELS:
        extra["fallbacks"] = "default"   # a refused answer is tried on another model by the API itself
        headers["anthropic-beta"] = "server-side-fallback-2026-07-01"
    kwargs: dict[str, Any] = {"model": model, "max_tokens": 16000, "system": SYSTEM, "messages": [{"role": "user", "content": content}],
                              "extra_body": extra}
    if headers:
        kwargs["extra_headers"] = headers
    return kwargs


def plain(kwargs: dict) -> dict:
    """The same request without server-side fallbacks (and their beta header)."""
    extra = {k: v for k, v in kwargs["extra_body"].items() if k != "fallbacks"}
    out = {k: v for k, v in kwargs.items() if k != "extra_headers"}
    out["extra_body"] = extra
    return out


def read_answer(message: Any, kind: str) -> Any:
    """The value to save from Claude's reply."""
    if getattr(message, "stop_reason", None) == "refusal":
        details = getattr(message, "stop_details", None)
        why = to_text(getattr(details, "explanation", None) or "").strip()
        raise FlowError("failed", "Claude declined to answer this." + (f" {why}" if why else ""))
    text = "".join(getattr(b, "text", "") for b in getattr(message, "content", []) or [] if getattr(b, "type", "") == "text").strip()
    if getattr(message, "stop_reason", None) == "max_tokens":
        raise FlowError("failed", "Claude's answer was too long and was cut off. Ask for something shorter.")
    if kind == "text":
        return text
    try:
        value = json.loads(text)["answer"]
    except (ValueError, KeyError, TypeError):
        raise FlowError("failed", "Claude's answer wasn't in the form asked for.") from None
    if kind == "number":
        return to_number(value)
    return value


async def page_now(run: Run, look: str) -> dict | None:
    """What the step shows Claude of the page in front: its text, a picture, both, or nothing (also on a run with no
    browser, a phone's)."""
    world = run.world
    if look == "none" or world is None or world.ctx is None:
        return None
    page, _hands, d = await world.tools()
    out: dict[str, Any] = {"url": page.url}
    if look in ("text", "both"):
        try:
            url, title, text = await d.call(TEXT_PAGE_JS, timeout=20.0)
            out.update(url=url, title=title, text=text)
        except Exception:
            out["text"] = "(The page's text couldn't be read.)"
    if look in ("picture", "both"):
        import picture
        try:
            view = await d.view()
            data = await picture.capture(page, d.cdp)
            out["shot"] = picture.preview(data, float(view["w"]), float(view["h"]), width=1280)
        except Exception:
            raise FlowError("failed", "Ask AI: the window couldn't be captured for its picture (is it minimized?).") from None
    if "title" not in out:
        try:
            out["title"] = await page.title()
        except Exception:
            pass
    return out


class _CanFallBack(FlowError):
    """Claude failed in a way another AI could cover: a refused key, a rate limit, an outage, no connection."""


async def ask_chat(run: Run, step: dict, p: dict, prompt: str, kind: str, page: dict | None) -> Any:
    """Ask an active MCP chat client (e.g. Claude Desktop): pause with the question payload and wait for `op: 'answer'`."""
    fields = split_list(p.get("fields"))
    options = split_list(p.get("options"))
    payload: dict[str, Any] = {
        "question": prompt,
        "answer": kind,
        "fields": fields,
        "options": options,
        "step_id": step.get("id"),
        "into": to_text(p.get("into")).strip() or "answer",
    }
    if page:
        if page.get("url"):
            payload["page_url"] = page["url"]
        if page.get("title"):
            payload["page_title"] = page["title"]
        if page.get("text") is not None:
            payload["page_text"] = page["text"]
        if page.get("shot"):
            payload["has_screenshot"] = True
            # Keep payload compact; full base64 JPEG can be omitted unless explicitly requested.
            payload["screenshot_jpeg_base64"] = page["shot"]
    run.log("Waiting for Claude chat (MCP) to answer…", step=step.get("id"))
    run.answer = None
    run.pause_reason, run.paused = "chat_question", True
    await run._held("chat_question", json.dumps(payload, ensure_ascii=False))
    raw = run.answer
    run.answer = None
    if raw is None or (kind != "text" and to_text(raw).strip() == ""):
        raise FlowError("failed", "Ask AI (chat): no answer was provided.")
    if kind == "text":
        return to_text(raw).strip()
    try:
        parsed = json.loads(raw)
        obj = parsed if isinstance(parsed, dict) and "answer" in parsed else {"answer": parsed}
    except (ValueError, TypeError):
        obj = {"answer": raw}
    return value_of(obj, to_text(raw), kind, "Claude chat", fields, options)


async def do_ai(run: Run, step: dict, p: dict) -> None:
    prompt = to_text(p.get("prompt")).strip()
    if not prompt:
        raise FlowError("value", "Ask AI: write the question.")
    kind = to_text(p.get("answer")).strip() or "text"
    choice = llm.choice_of(p, getattr(run, "settings", None))
    config = getattr(run.world, "ai", None) if run.world is not None else None
    if not isinstance(config, dict):
        config = {}
    job = to_text((config.get("jobs") or {}).get("ask")).strip() or "claude"
    if choice == "chat" or (choice == "" and job == "chat"):
        page = await page_now(run, to_text(p.get("look")).strip() or "text")
        value = await ask_chat(run, step, p, prompt, kind, page)
        run.set_var(p.get("into") or "answer", value)
        return
    conns = llm.for_step(config, "ask", choice)
    on_claude = bool(conns) and to_text(conns[0].get("id")) == "claude"
    if not conns and llm.why_none(config, choice):
        raise FlowError("failed", f"Ask AI can't run: {llm.why_none(config, choice)}")
    if not on_claude and not conns:
        if job == "claude" or not config.get("connections"):
            raise FlowError("failed", "Ask AI needs your Claude API key. Add it in Settings → AI.")
        own = next((c for c in config.get("connections") or [] if isinstance(c, dict) and to_text(c.get("id")) == job), None)
        raise FlowError("failed", (f"Ask AI is set to use {llm.label(own)}, which has no key or model yet. Finish it in Settings → AI."
                                   if own else "Ask AI's AI was removed. Choose another for Ask AI in Settings → AI."))
    page = await page_now(run, to_text(p.get("look")).strip() or "text")
    if on_claude:
        backups = [c for c in conns if to_text(c.get("id")) != "claude"]
        try:
            value = await ask_claude(run, step, p, config, prompt, kind, page)
        except _CanFallBack as e:
            if not backups:
                raise FlowError("failed", e.message) from None
            run.log(f"{e.message} Trying {llm.label(backups[0])} instead.", level="warn", step=step.get("id"))
            value = await ask_other(run, step, p, backups, prompt, kind, page)
    else:
        value = await ask_other(run, step, p, conns, prompt, kind, page)
    run.set_var(p.get("into") or "answer", value)


def parts_of(prompt: str, page: dict | None) -> list[dict]:
    """The same content as `request` builds for Claude, as llm parts: the picture, the page, then the question."""
    parts: list[dict] = []
    if page:
        if page.get("shot"):
            parts.append({"type": "image", "data": page["shot"]})
        about = f"The browser shows {page.get('title') or 'a page'} at {page.get('url') or 'an unknown address'}."
        if page.get("text") is not None:
            about += "\n\nThe page's text:\n<page_text>\n" + page["text"] + "\n</page_text>"
        parts.append({"type": "text", "text": about})
    parts.append({"type": "text", "text": prompt})
    return parts


def value_of(obj: Any, text: str, kind: str, who: str, fields: list[str] | None = None, options: list[str] | None = None) -> Any:
    """The value to save from another AI's answer (as `read_answer` does for Claude's). Claude's API holds an answer
    to its schema; many others only read it in the prompt, so the answer's own shape is checked here: a "No" saved
    as text would count as yes in an If."""
    if kind == "text":
        return text.strip()
    bad = FlowError("failed", f"{who}'s answer wasn't in the form asked for.")
    if not isinstance(obj, dict) or "answer" not in obj:
        raise bad
    value = obj["answer"]
    if kind == "number":
        return to_number(value)
    if kind == "yesno":
        said = to_text(value).strip().lower() if isinstance(value, (str, bool, int)) else ""
        if said not in ("true", "yes", "1", "false", "no", "0"):
            raise bad
        return said in ("true", "yes", "1")
    if kind == "pick":
        same = [o for o in options or [] if o.lower() == to_text(value).strip().lower()]
        if not same:
            raise bad
        return same[0]
    if kind == "list":
        if not isinstance(value, list):
            raise bad
        return [to_text(v) for v in value]
    if kind == "fields" and (not isinstance(value, dict) or any(f not in value for f in fields or [])):
        raise bad
    return value


async def ask_other(run: Run, step: dict, p: dict, conns: list[dict], prompt: str, kind: str, page: dict | None) -> Any:
    """Ask AI on the `ask` job's own AI (not Claude), with the backups after it. The step's model is Claude's only."""
    schema = answer_schema(kind, split_list(p.get("fields")), split_list(p.get("options")))
    think = to_text(p.get("think")).strip() or "medium"
    first = conns[0]
    if page and page.get("shot") and not first.get("vision"):
        run.log(f"{llm.label(first)} can't see pictures, so it isn't shown the window's picture.", level="warn", step=step.get("id"))
    run.log(f"Asking {llm.label(first)}…", step=step.get("id"))
    try:
        answer = await run.until(llm.ask(conns, system=SYSTEM, parts=parts_of(prompt, page), schema=schema, max_tokens=OTHER_MAX_TOKENS,
                                         effort=think if think in ("low", "medium", "high") else "medium",
                                         log=lambda line: run.log(line, level="warn", step=step.get("id"))), limit=False)
    except llm.AiError as e:
        raise FlowError("failed", str(e)) from None
    return value_of(answer.value, answer.text, kind, llm.label({"name": answer.name, "model": answer.model}),
                    split_list(p.get("fields")), split_list(p.get("options")))


async def ask_claude(run: Run, step: dict, p: dict, config: dict, prompt: str, kind: str, page: dict | None) -> Any:
    try:
        import anthropic
    except ImportError:
        raise FlowError("failed", "This copy of Masq was built without the AI package, so Ask AI can't run.") from None
    kwargs = request(config, p, prompt, page)
    client = anthropic.AsyncAnthropic(api_key=to_text(config["key"]), max_retries=2, timeout=600.0)
    run.log(f"Asking {kwargs['model']}…", step=step.get("id"))
    try:
        try:
            message = await run.until(client.messages.create(**kwargs), limit=False)
        except anthropic.BadRequestError:
            if "fallbacks" not in kwargs["extra_body"]:
                raise
            # An account or model without server-side fallbacks: asked once more without them (as the app does).
            kwargs = plain(kwargs)
            message = await run.until(client.messages.create(**kwargs), limit=False)
    except anthropic.AuthenticationError:
        raise _CanFallBack("failed", "Claude didn't accept the API key. Check it in Settings → AI.") from None
    except anthropic.PermissionDeniedError as e:
        raise FlowError("failed", f"This API key can't use {kwargs['model']}: {_message(e)}") from None
    except anthropic.RateLimitError:
        raise _CanFallBack("failed", "Claude is getting too many requests from this key right now. Try again in a minute.") from None
    except anthropic.BadRequestError as e:
        said = _message(e)
        if "credit balance" in said.lower():
            raise _CanFallBack("failed", "The Claude account behind your API key is out of credit. Add credit at platform.claude.com.") from None
        raise FlowError("failed", f"Claude couldn't take this request: {said}") from None
    except anthropic.APIStatusError as e:
        code = getattr(e, "status_code", None)
        if code == 402:
            raise _CanFallBack("failed", "The Claude account behind your API key is out of credit. Add credit at platform.claude.com.") from None
        if code == 529:
            raise _CanFallBack("failed", "Claude is overloaded just now. Try again in a few minutes.") from None
        if isinstance(code, int) and code >= 500:
            raise _CanFallBack("failed", f"Claude answered with an error ({code}): {_message(e)}") from None
        raise FlowError("failed", f"Claude answered with an error ({code}): {_message(e)}") from None
    except anthropic.APIConnectionError:
        raise _CanFallBack("failed", "Couldn't reach Claude. Check the internet connection.") from None
    finally:
        try:
            await client.close()
        except Exception:
            pass
    return read_answer(message, kind)


def _message(e: Any) -> str:
    body = getattr(e, "body", None)
    if isinstance(body, dict):
        err = body.get("error") if isinstance(body.get("error"), dict) else body
        if isinstance(err, dict) and err.get("message"):
            return to_text(err["message"])
    return str(e).splitlines()[0] if str(e) else type(e).__name__


HANDLERS = {"ai": do_ai}
