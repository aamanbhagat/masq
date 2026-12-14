"""The Ask AI step: a question for Claude, with the page's text or a picture of the window if the step says so, and
the answer saved into a variable. It uses the person's own Claude API key (Settings → AI), which the core sends with
a run only when the flow has such a step, and only reads: nothing on the page is pressed, typed or scrolled.

Written against the official `anthropic` package, with only calls that both its 0.x releases (the newest one that
installs on Python 3.9, which a Mac's own Python is) and its current releases have; what is newer than 0.x knows
(fallbacks, the answer's format) goes in `extra_body`.
"""
from __future__ import annotations

import json
from typing import Any

from flow import FlowError, Run, to_number, to_text

# Models whose refused answers the API can hand to another model itself (Claude Haiku 5.5 has no such fallback).
FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"}
DEFAULT_MODEL = "claude-opus-5-5"
PAGE_TEXT = 30_000  # characters of the page's text the AI is shown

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


async def do_ai(run: Run, step: dict, p: dict) -> None:
    config = getattr(run.world, "ai", None) if run.world is not None else None
    if not config or not to_text(config.get("key")).strip():
        raise FlowError("failed", "Ask AI needs your Claude API key. Add it in Settings → AI.")
    prompt = to_text(p.get("prompt")).strip()
    if not prompt:
        raise FlowError("value", "Ask AI: write the question.")
    try:
        import anthropic
    except ImportError:
        raise FlowError("failed", "This copy of Masq was built without the AI package, so Ask AI can't run.") from None
    kind = to_text(p.get("answer")).strip() or "text"
    page = await page_now(run, to_text(p.get("look")).strip() or "text")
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
        raise FlowError("failed", "Claude didn't accept the API key. Check it in Settings → AI.") from None
    except anthropic.PermissionDeniedError as e:
        raise FlowError("failed", f"This API key can't use {kwargs['model']}: {_message(e)}") from None
    except anthropic.RateLimitError:
        raise FlowError("failed", "Claude is getting too many requests from this key right now. Try again in a minute.") from None
    except anthropic.BadRequestError as e:
        said = _message(e)
        if "credit balance" in said.lower():
            raise FlowError("failed", "The Claude account behind your API key is out of credit. Add credit at platform.claude.com.") from None
        raise FlowError("failed", f"Claude couldn't take this request: {said}") from None
    except anthropic.APIStatusError as e:
        code = getattr(e, "status_code", None)
        if code == 402:
            raise FlowError("failed", "The Claude account behind your API key is out of credit. Add credit at platform.claude.com.") from None
        if code == 529:
            raise FlowError("failed", "Claude is overloaded just now. Try again in a few minutes.") from None
        raise FlowError("failed", f"Claude answered with an error ({code}): {_message(e)}") from None
    except anthropic.APIConnectionError:
        raise FlowError("failed", "Couldn't reach Claude. Check the internet connection.") from None
    finally:
        try:
            await client.close()
        except Exception:
            pass
    value = read_answer(message, kind)
    run.set_var(p.get("into") or "answer", value)


def _message(e: Any) -> str:
    body = getattr(e, "body", None)
    if isinstance(body, dict):
        err = body.get("error") if isinstance(body.get("error"), dict) else body
        if isinstance(err, dict) and err.get("message"):
            return to_text(err["message"])
    return str(e).splitlines()[0] if str(e) else type(e).__name__


HANDLERS = {"ai": do_ai}
