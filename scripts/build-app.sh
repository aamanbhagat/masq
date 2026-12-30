#!/usr/bin/env bash
# Builds build/Masq.app from its three parts:
#   Contents/MacOS/Masq              the Mac app (Swift, app/)
#   Contents/MacOS/masq-core         the core it talks to (Rust, core/)
#   Contents/Resources/masq-runner/  the runner that drives the browsers (Python, runner/)
# Usage: scripts/build-app.sh [--install]    --install also puts it in /Applications (the old copy goes to the Trash).
set -euo pipefail
cd "$(dirname "$0")/.."

# The Command Line Tools ship no SwiftUI macro plugin for the macOS 27 SDK, so the app builds against 26.5.
export SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk
VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' core/Cargo.toml | head -1)
APP=build/Masq.app
RUNNER=build/sidecar-bundle/masq-runner

# The runner takes minutes to bundle, so it is rebuilt only when its sources are newer than the bundle.
# The data files it carries (see build-sidecar.sh) count too: a changed test page or limits file alone must ship.
stale=0
[ -x "$RUNNER/masq-runner" ] || stale=1
[ -n "$(find runner -maxdepth 1 -name '*.py' -newer "$RUNNER/masq-runner" -print -quit 2>/dev/null)" ] && stale=1
for f in catalog.json humanize_spec.json bench.html regions.json; do cmp -s "runner/$f" "$RUNNER/_internal/$f" || stale=1; done
if [ "$stale" = 1 ]; then
  scripts/build-sidecar.sh
fi
(cd core && cargo build --release --bin masq-core)
(cd app && swift build -c release --product Masq)
BIN=$(cd app && swift build -c release --product Masq --show-bin-path)

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/masq-mcp/kit"
cp "$BIN/Masq" core/target/release/masq-core "$APP/Contents/MacOS/"
cp -R "$RUNNER" "$APP/Contents/Resources/masq-runner"
cp scripts/masq-mcp/server.mjs runner/catalog.json docs/claude-ai/PROJECT_INSTRUCTIONS.md docs/claude-ai/MASQ_FLOW_REFERENCE.md "$APP/Contents/Resources/masq-mcp/"
cp desktop/src/kit/searchBoost.ts desktop/src/kit/searchBoostAI.ts desktop/src/kit/searchBoostKeywords.ts desktop/src/kit/aiConnections.ts desktop/src/kit/flowTree.ts desktop/src/kit/json.ts desktop/src/kit/models.ts desktop/src/kit/accounts.ts "$APP/Contents/Resources/masq-mcp/kit/"
cp runner/catalog.json app/Resources/Masq.icns "$APP/Contents/Resources/"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Masq</string>
  <key>CFBundleDisplayName</key><string>Masq</string>
  <key>CFBundleIdentifier</key><string>app.masq.manager</string>
  <key>CFBundleExecutable</key><string>Masq</string>
  <key>CFBundleIconFile</key><string>Masq</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>15.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
# Signed for this Mac only (no developer identity). The runner's own files keep the signatures they were built with.
codesign --force --sign - "$APP/Contents/MacOS/masq-core"
codesign --force --sign - "$APP"
echo "built $APP ($VERSION)"

if [ "${1:-}" = "--install" ]; then
  if pgrep -x Masq >/dev/null || pgrep -x masq-core >/dev/null; then
    echo "Masq is open. Quit it first (its browsers close with it), then run this again." >&2
    exit 1
  fi
  if [ -d /Applications/Masq.app ]; then
    OLD="Masq-previous-$(date +%Y%m%d-%H%M%S).app"
    mv /Applications/Masq.app "$HOME/.Trash/$OLD"
    echo "the copy that was there is in the Trash as $OLD"
  fi
  cp -R "$APP" /Applications/Masq.app
  echo "installed /Applications/Masq.app"
fi
