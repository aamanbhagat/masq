# AI flow maker test set

Grades the AI flow maker (the Claude chat in the flow editor) on real work. Each task, for each model:

1. The app's own models (`createApp` → `FlowModel` → `AiModel`, from `desktop/src`) talk to the installed
   `masq-core` in a throwaway data folder. Your Masq data, profiles and lock are never touched.
2. Claude builds the flow in a real browser profile on a local test site (`site.py`, `site/`), the way it does for a
   person: it looks at pages, tries steps, checks and fixes. Approvals are given and questions answered with "go ahead".
3. The flow is saved, then **run for real** the way the Run button runs it.
4. The grade comes only from that run: its outputs, and what the test site received (form posts are logged). What
   Claude says doesn't count. "false ok" counts the chats where Claude said it worked and the run didn't.

It costs real money on your own Claude key (Masq's Settings → AI, or `MASQ_EVAL_KEY`). As a guide, on 10 tasks:
Haiku 5.5 about $0.10, Sonnet 5.5 about $1–2, Opus 5.5 about $3.

## Run

Needs the app installed in /Applications (its `masq-core` and bundled runner), a browser downloaded in Masq,
`desktop/node_modules` (`npm install` in desktop/) and macOS (the browsers are copied with APFS clones).

```sh
scripts/ai-eval/run.sh --models claude-opus-5-5:medium,claude-sonnet-5-5:medium --workers 4
scripts/ai-eval/run.sh --models claude-haiku-5-5:low --tasks contact,shop      # some tasks only
```

Options: `--models model:effort,…`, `--tasks id,…` (from tasks.json), `--workers` (browsers side by side),
`--repeat` (runs of each), `--budget` (dollars a chat may spend, default 3), `--minutes` (per chat, default 15),
`--out` (default `results/<time>`, ignored by git), `--work` (data folders, default the temp folder), `--core`,
`--engines`.

Each chat leaves `<task>-<model>-<effort>-<n>.log` (the chat and the real run) and `.flow.json` (the saved flow) in
the out folder, and `results.json` with every grade.

## Tasks

`tasks.json`: `ask` is what the person types (`{SITE}` becomes the test site's address); `grade` says what the real run
must show: `posts` (forms the site must receive; `exact_posts` for exactly that many), `list` (an output list with
`count` items, containing and lacking some text), `text`, `number` (`$1,284.50` counts as 1284.5) or `bool`.

A new task needs a page in `site/` (or a route in `site.py`) and a line here. Keep tasks to work a person really asks
for, and grade what the site or the run shows, never Claude's words.
