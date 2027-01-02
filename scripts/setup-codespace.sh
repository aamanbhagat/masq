#!/usr/bin/env bash
# Prepares a GitHub Codespace (or Linux container) to run Masq in Web Mode with live browsers on noVNC.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Installing browser system libraries..."
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends \
  unzip zstd \
  libnss3 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 \
  libasound2 libatk-bridge2.0-0 libcups2 libgtk-3-0 libpango-1.0-0 \
  libpangocairo-1.0-0 libdrm2 libdbus-glib-1-2 libxt6 libnspr4 \
  libxfixes3 libatk1.0-0 libcairo2 libx11-xcb1

echo "==> Installing Python runner dependencies (build/pydeps + numpy + cloakbrowser)..."
python3 -m pip install --quiet pytest pytest-asyncio
bash scripts/build-sidecar.sh --deps

echo "==> Building Masq Web UI (desktop/dist)..."
(cd desktop && npm ci --no-audit --no-fund && npm run build)

echo "==> Building masq-core (release)..."
(cd core && cargo build --release)

DATA_DIR="${MASQ_DATA_DIR:-/workspaces/.masq-data}"
if mkdir -p "$DATA_DIR" 2>/dev/null; then
  echo "==> Data directory ready: $DATA_DIR"
else
  echo "==> Note: could not create $DATA_DIR; masq-core will use default data directory unless MASQ_DATA_DIR is set."
fi

echo ""
echo "Masq Codespace setup complete!"
echo "Start Masq Web UI + automation with:"
echo "  bash scripts/start-codespace.sh"
