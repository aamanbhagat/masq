#!/bin/zsh
# Grades the AI flow maker on real tasks (see README.md). Costs real money on your Claude key.
#   scripts/ai-eval/run.sh --models claude-opus-5-5:medium,claude-sonnet-5-5:medium --workers 3
set -e
here=${0:A:h}
root=${here:h:h}
out=$(mktemp -d)/eval.mjs
"$root/desktop/node_modules/.bin/esbuild" "$here/eval.ts" --bundle --platform=node --format=esm --outfile="$out" --log-level=warning
# The bundle lives in a temp folder; it finds tasks.json and site.py through MASQ_EVAL_HERE.
env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN MASQ_EVAL_HERE="$here" node "$out" "$@"
