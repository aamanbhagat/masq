#!/usr/bin/env bash
# Launches Masq's full Web UI + core server for GitHub Codespaces (or any Linux box with noVNC).
# Usage: bash scripts/start-codespace.sh [--rebuild] [--port 35200] [--host 0.0.0.0] [--token <secret>]
set -euo pipefail
cd "$(dirname "$0")/.."

REBUILD=0
PASS_ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--rebuild" ]; then
    REBUILD=1
  else
    PASS_ARGS+=("$arg")
  fi
done

PORT="${MASQ_WEB_PORT:-35200}"
HOST="${MASQ_WEB_HOST:-0.0.0.0}"
DATA_DIR="${MASQ_DATA_DIR:-/workspaces/.masq-data}"

if [ -d /workspaces ] && mkdir -p "$DATA_DIR" 2>/dev/null; then
  export MASQ_DATA_DIR="$DATA_DIR"
fi

# Make sure X11 display is set for live browsers on desktop-lite / noVNC.
export DISPLAY="${DISPLAY:-:1}"

# Rebuild desktop/dist if missing, --rebuild was passed, or any source file is newer.
NEED_UI=0
if [ "$REBUILD" -eq 1 ] || [ ! -f desktop/dist/index.html ]; then
  NEED_UI=1
elif [ -n "$(find desktop/src desktop/index.html desktop/vite.config.ts -type f -newer desktop/dist/index.html 2>/dev/null | head -n 1)" ]; then
  NEED_UI=1
fi
if [ "$NEED_UI" -eq 1 ]; then
  echo "==> Building Masq Web UI (desktop/dist)..."
  if [ -d desktop/node_modules ]; then
    (cd desktop && npm run build)
  else
    (cd desktop && npm ci --no-audit --no-fund && npm run build)
  fi
fi

# Rebuild masq-core if missing, --rebuild was passed, or any Rust source file is newer.
CORE_BIN="core/target/release/masq-core"
if [ ! -x "$CORE_BIN" ] && [ -x "core/target/debug/masq-core" ] && [ "$REBUILD" -eq 0 ]; then
  CORE_BIN="core/target/debug/masq-core"
fi
NEED_CORE=0
if [ "$REBUILD" -eq 1 ] || [ ! -x "$CORE_BIN" ]; then
  NEED_CORE=1
elif [ -n "$(find core/src core/Cargo.toml -type f -newer "$CORE_BIN" 2>/dev/null | head -n 1)" ]; then
  NEED_CORE=1
fi
if [ "$NEED_CORE" -eq 1 ]; then
  echo "==> Building masq-core (release)..."
  (cd core && cargo build --release)
  CORE_BIN="core/target/release/masq-core"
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
exec "$CORE_BIN" --web --host "$HOST" --port "$PORT" --static "$PWD/desktop/dist" "${PASS_ARGS[@]}"
