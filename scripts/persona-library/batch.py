"""Makes the ready-made persona library with Claude (see README.md). Costs real money on your Claude key.

    python batch.py briefs   # 5 ordinary, varied people per country → work/briefs.json (one request per country)
    python batch.py submit   # one Batch API job (half price): a pack for every brief → work/batch.txt
    python batch.py fetch    # waits for the job, then writes work/results.jsonl

Then `finish.ts` tidies the packs, checks every site resolves, and writes desktop/src/kit/personaLibrary.json.
The key: MASQ_EVAL_KEY, or Masq's Settings → AI.
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import anthropic

HERE = Path(__file__).resolve().parent
WORK = HERE / "work"
MODEL = "claude-opus-5-5"
PRICE_IN, PRICE_OUT = 4.0, 20.0     # per million tokens; a batch costs half

BRIEFS_SYSTEM = """You write short descriptions of ordinary people for a browser warm-up tool: each one becomes a persona pack of what that person searches for, watches and reads. Write the people a real cross-section of the country would include, not stereotypes or influencers.

For the country you are given, write 5 different people. Vary age (from about 19 to 75), gender, city or town or countryside (name the place), job or life stage, and family. Give each 3 or 4 ordinary interests that fit their life and place: hobbies, sports teams, cooking, gardening, cars, music, games, crafts, fitness, travel, studies, pets, DIY, local news, a side business. Each person gets a different mix.

Keep every interest safe and legal: nothing adult or sexual, no gambling or betting, no drugs, weapons, piracy, hacking, politics or religion as an interest. No real person's name.

Each brief is one or two sentences in English, the way the person setting up the profile would type it ("A 52-year-old bus driver in Leeds who follows Leeds United, grows vegetables on his allotment and restores old bikes."). Also give each a label of 3 to 6 words ("Leeds bus driver, allotment grower")."""

BRIEFS_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["people"],
    "properties": {"people": {"type": "array", "items": {
        "type": "object", "additionalProperties": False, "required": ["label", "brief"],
        "properties": {"label": {"type": "string"}, "brief": {"type": "string"}}}}},
}


def key() -> str:
    if os.environ.get("MASQ_EVAL_KEY"):
        return os.environ["MASQ_EVAL_KEY"]
    db = Path.home() / "Library/Application Support/Masq/masq.db"
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    return json.loads(c.execute("SELECT value FROM settings WHERE key='settings'").fetchone()[0])["claude_api_key"]


def client() -> anthropic.Anthropic:
    return anthropic.Anthropic(api_key=key(), max_retries=4, timeout=600)


def text_of(message) -> str:
    return "".join(getattr(b, "text", "") for b in message.content if getattr(b, "type", "") == "text")


def briefs() -> None:
    countries = json.loads((HERE / "countries.json").read_text())
    c = client()
    spent = [0.0]

    def one(entry: dict) -> list[dict]:
        m = c.messages.create(
            model=MODEL, max_tokens=16000, system=BRIEFS_SYSTEM,
            messages=[{"role": "user", "content": f"Country: {entry['country']}"}],
            extra_body={"output_config": {"effort": "medium", "format": {"type": "json_schema", "schema": BRIEFS_SCHEMA}}},
        )
        spent[0] += (m.usage.input_tokens * PRICE_IN + m.usage.output_tokens * PRICE_OUT) / 1e6
        if m.stop_reason != "end_turn":
            print(f"  {entry['country']}: stopped ({m.stop_reason})", file=sys.stderr)
            return []
        people = json.loads(text_of(m))["people"][:5]
        print(f"  {entry['country']}: {', '.join(p['label'] for p in people)}")
        return [{**p, "country": entry["country"], "lang": entry["lang"]} for p in people]

    with ThreadPoolExecutor(6) as pool:
        out = [p for group in pool.map(one, countries) for p in group]
    (WORK / "briefs.json").write_text(json.dumps(out, indent=1, ensure_ascii=False))
    print(f"{len(out)} briefs, ${spent[0]:.3f}")


def submit() -> None:
    prompt = json.loads((WORK / "prompt.json").read_text())
    people = json.loads((WORK / "briefs.json").read_text())
    requests = []
    for i, p in enumerate(people):
        brief = f"{p['brief']} (Lives in {p['country']}.)"
        requests.append({
            "custom_id": f"p{i:03d}",
            "params": {
                "model": MODEL, "max_tokens": 32000, "system": prompt["system"],
                "messages": [{"role": "user", "content": prompt["request"].replace(prompt["marker"], brief)}],
                "output_config": {"effort": "medium", "format": {"type": "json_schema", "schema": prompt["schema"]}},
            },
        })
    batch = client().messages.batches.create(requests=requests)
    (WORK / "batch.txt").write_text(batch.id)
    print(f"batch {batch.id}: {len(requests)} packs")


def fetch() -> None:
    c = client()
    bid = (WORK / "batch.txt").read_text().strip()
    while True:
        b = c.messages.batches.retrieve(bid)
        if b.processing_status == "ended":
            break
        print(f"  {b.request_counts.processing} still being made…", flush=True)
        time.sleep(30)
    spent, out = 0.0, []
    for r in c.messages.batches.results(bid):
        row = {"custom_id": r.custom_id, "type": r.result.type}
        if r.result.type == "succeeded":
            m = r.result.message
            spent += (m.usage.input_tokens * PRICE_IN + m.usage.output_tokens * PRICE_OUT) / 2e6
            row.update(stop=m.stop_reason, text=text_of(m))
        out.append(row)
    (WORK / "results.jsonl").write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in out) + "\n")
    print(f"{sum(r['type'] == 'succeeded' for r in out)}/{len(out)} made, ${spent:.3f}")


if __name__ == "__main__":
    WORK.mkdir(exist_ok=True)
    {"briefs": briefs, "submit": submit, "fetch": fetch}[sys.argv[1]]()
