#!/usr/bin/env bash
# Launches Masq's full Web UI + core server for GitHub Codespaces (or any Linux box with noVNC).
# Usage: bash scripts/start-codespace.sh [--port 35200] [--host 0.0.0.0] [--token <secret>]
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${MASQ_WEB_PORT:-35200}"
HOST="${MASQ_WEB_HOST:-0.0.0.0}"
DATA_DIR="${MASQ_DATA_DIR:-/workspaces/.masq-data}"

if [ -d /workspaces ] && mkdir -p "$DATA_DIR" 2>/dev/null; then
  export MASQ_DATA_DIR="$DATA_DIR"
fi

# Make sure X11 display is set for live browsers on desktop-lite / noVNC.
export DISPLAY="${DISPLAY:-:1}"

if [ ! -f desktop/dist/index.html ]; then
  echo "==> Building Masq Web UI (desktop/dist)..."
  (cd desktop && npm ci --no-audit --no-fund && npm run build)
fi

CORE_BIN="core/target/release/masq-core"
if [ ! -x "$CORE_BIN" ]; then
  if [ -x "core/target/debug/masq-core" ]; then
    CORE_BIN="core/target/debug/masq-core"
  else
    echo "==> Building masq-core..."
    (cd core && cargo build --release)
    CORE_BIN="core/target/release/masq-core"
  fi
fi

# Reuse a persisted token across restarts when running in a Codespace so bookmarked links keep working.
if [ -z "${MASQ_WEB_TOKEN:-}" ] && [ -n "${MASQ_DATA_DIR:-}" ]; then
  TOKEN_FILE="$MASQ_DATA_DIR/web.token"
  if [ -f "$TOKEN_FILE" ]; then
    export MASQ_WEB_TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"
  else
    TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
    umask 077
    printf '%s\n' "$TOKEN" > "$TOKEN_FILE"
    export MASQ_WEB_TOKEN="$TOKEN"
  fi
fi

echo "==> Starting Masq Web Mode (DISPLAY=$DISPLAY, MASQ_DATA_DIR=${MASQ_DATA_DIR:-default}, MASQ_NO_SANDBOX=${MASQ_NO_SANDBOX:-0})"
echo "==> Keep Codespaces forwarded ports 35200 (Masq Web UI) and 6080 (Live Browsers) set to Private."
exec "$CORE_BIN" --web --host "$HOST" --port "$PORT" --static "$PWD/desktop/dist" "$@"
