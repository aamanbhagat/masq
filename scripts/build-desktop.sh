#!/usr/bin/env bash
# Builds Masq's installer for the computer it runs on, from its three parts:
#   the window      Tauri shell + web UI (desktop/)
#   masq-core       the core it talks to (Rust, core/), bundled beside the window's program
#   masq-runner/    the runner that drives the browsers (Python, runner/), bundled among the app's resources
#
# macOS   → desktop/src-tauri/target/release/bundle/dmg/Masq_<version>_aarch64.dmg (and macos/Masq.app)
# Windows → …/bundle/nsis/Masq_<version>_x64-setup.exe and …/bundle/msi/Masq_<version>_x64_en-US.msi
# Linux   → …/bundle/appimage/Masq_<version>_amd64.AppImage and …/bundle/deb/Masq_<version>_amd64.deb
#
# Each system builds only its own installer (PyInstaller can't build for another system), so Windows and Linux
# installers come from a Windows or Linux computer, or from .github/workflows/release.yml.
# On Windows run it from Git Bash. Usage: scripts/build-desktop.sh
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' core/Cargo.toml | head -1)
TRIPLE=$(rustc -vV | sed -n 's/^host: //p')
EXE=""
case "$TRIPLE" in *windows*) EXE=".exe" ;; esac
RUNNER=build/sidecar-bundle/masq-runner

# The runner takes minutes to bundle, so it is rebuilt only when its sources are newer than the bundle.
stale=0
[ -f "$RUNNER/masq-runner$EXE" ] || stale=1
[ -n "$(find runner -maxdepth 1 -name '*.py' -newer "$RUNNER/masq-runner$EXE" -print -quit 2>/dev/null)" ] && stale=1
for f in catalog.json humanize_spec.json bench.html regions.json; do cmp -s "runner/$f" "$RUNNER/_internal/$f" || stale=1; done
if [ "$stale" = 1 ]; then
  scripts/build-sidecar.sh
fi

node scripts/build-mcp.mjs

(cd core && cargo build --release --bin masq-core)
mkdir -p desktop/src-tauri/binaries
cp "core/target/release/masq-core$EXE" "desktop/src-tauri/binaries/masq-core-$TRIPLE$EXE"

# Linux AppImage: linuxdeploy resolves every library in the bundle, the runner's private ones too (Pillow and
# numpy keep theirs in *.libs folders found through $ORIGIN, which it doesn't follow), so it is told where they are.
case "$TRIPLE" in *linux*)
  LIBDIRS=$(find "$PWD/$RUNNER" -name '*.so*' -exec dirname {} \; | sort -u | paste -sd: -)
  export LD_LIBRARY_PATH="$LIBDIRS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  ;;
esac

cd desktop
[ -d node_modules ] || npm ci --no-audit --no-fund
# The app's version is the core's. Enable updater artifacts only when a signing key is configured.
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  TAURI_CONFIG="{\"version\":\"$VERSION\",\"bundle\":{\"createUpdaterArtifacts\":true}}"
else
  TAURI_CONFIG="{\"version\":\"$VERSION\"}"
fi
npx tauri build --config "$TAURI_CONFIG"
echo "built Masq $VERSION for $TRIPLE:"
find src-tauri/target/release/bundle -maxdepth 2 \( -name '*.dmg' -o -name '*.app' -o -name '*.exe' -o -name '*.msi' -o -name '*.AppImage' -o -name '*.deb' -o -name '*.rpm' \) -print
