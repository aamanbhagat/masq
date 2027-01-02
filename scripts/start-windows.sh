#!/usr/bin/env bash
# Starts an automated Windows 11 VM (via dockur/windows) that silently installs Masq
# and launches it automatically on Windows login.
#
# Usage:
#   bash scripts/start-windows.sh
#   bash scripts/start-windows.sh --installer /path/to/Masq_x64-setup.exe
#   bash scripts/start-windows.sh --url https://example.com/Masq_x64-setup.exe
#   bash scripts/start-windows.sh --ram 6G --cpus 4 --disk 64G
#   bash scripts/start-windows.sh --no-kvm   # software emulation (very slow!)
set -euo pipefail
cd "$(dirname "$0")/.."

INSTALLER=""
INSTALLER_URL=""
NO_KVM=0
WIN_VERSION="${WINDOWS_VERSION:-11}"
WIN_RAM="${WINDOWS_RAM:-4G}"
WIN_CPUS="${WINDOWS_CPUS:-2}"
WIN_DISK="${WINDOWS_DISK:-64G}"

while [ $# -gt 0 ]; do
  case "$1" in
    --installer) INSTALLER="${2:-}"; shift 2 ;;
    --url) INSTALLER_URL="${2:-}"; shift 2 ;;
    --no-kvm) NO_KVM=1; shift ;;
    --version) WIN_VERSION="${2:-}"; shift 2 ;;
    --ram) WIN_RAM="${2:-}"; shift 2 ;;
    --cpus) WIN_CPUS="${2:-}"; shift 2 ;;
    --disk) WIN_DISK="${2:-}"; shift 2 ;;
    -h|--help)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: Docker is required but not installed." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "ERROR: Docker Compose v2 ('docker compose') is required." >&2
  exit 1
fi

mkdir -p windows/oem windows/storage windows/shared

# Check /dev/kvm unless explicitly bypassed.
COMPOSE_ARGS=(-f docker-compose.windows.yml)
TMP_OVERRIDE=""
cleanup() {
  if [ -n "$TMP_OVERRIDE" ] && [ -f "$TMP_OVERRIDE" ]; then
    rm -f "$TMP_OVERRIDE"
  fi
}
trap cleanup EXIT

if [ "$NO_KVM" -eq 0 ] && [ ! -e /dev/kvm ]; then
  cat >&2 <<'EOF'
ERROR: /dev/kvm is not available on this host.

dockur/windows needs hardware/nested virtualization (/dev/kvm) for usable speed.
On standard GitHub Codespaces, /dev/kvm is usually disabled.

Options:
  1. Run the native Linux Masq Web Mode instead (recommended on Codespaces):
       bash scripts/start-codespace.sh
  2. Run this script on a Linux VPS/machine with /dev/kvm enabled.
  3. Force software emulation (very slow, ~10x slower):
       bash scripts/start-windows.sh --no-kvm
EOF
  exit 1
fi

if [ "$NO_KVM" -eq 1 ]; then
  echo "WARN: Starting Windows VM without KVM (KVM=N). Software emulation is very slow."
  TMP_OVERRIDE="$(mktemp)"
  cat > "$TMP_OVERRIDE" <<'EOF'
services:
  windows:
    environment:
      KVM: "N"
    devices: !override
      - /dev/net/tun
EOF
  COMPOSE_ARGS+=(-f "$TMP_OVERRIDE")
fi

# Stage the Masq Windows installer into windows/oem/ if provided or downloadable.
if [ -n "$INSTALLER" ]; then
  if [ ! -f "$INSTALLER" ]; then
    echo "ERROR: Installer file not found: $INSTALLER" >&2
    exit 1
  fi
  case "$INSTALLER" in
    *.msi|*.MSI) cp -f "$INSTALLER" windows/oem/masq-setup.msi ;;
    *) cp -f "$INSTALLER" windows/oem/masq-setup.exe ;;
  esac
  echo "==> Staged installer into windows/oem/"
elif [ -n "$INSTALLER_URL" ]; then
  printf '%s\n' "$INSTALLER_URL" > windows/oem/installer-url.txt
  echo "==> Saved installer URL to windows/oem/installer-url.txt"
elif [ ! -f windows/oem/masq-setup.exe ] && [ ! -f windows/oem/masq-setup.msi ] && ! compgen -G "windows/oem/Masq*setup*.exe" >/dev/null && ! compgen -G "windows/oem/Masq*.msi" >/dev/null; then
  if command -v gh >/dev/null 2>&1; then
    echo "==> No local Windows installer in windows/oem/; checking GitHub releases via gh..."
    TAG="$(gh release list --limit 1 --json tagName --jq '.[0].tagName' 2>/dev/null || true)"
    if [ -n "$TAG" ]; then
      if gh release download "$TAG" --pattern "*x64-setup.exe" --dir windows/oem --clobber >/dev/null 2>&1; then
        echo "==> Downloaded Windows installer from release $TAG into windows/oem/"
      elif gh release download "$TAG" --pattern "*.msi" --dir windows/oem --clobber >/dev/null 2>&1; then
        echo "==> Downloaded Windows MSI installer from release $TAG into windows/oem/"
      else
        echo "WARN: Release $TAG has no downloadable Windows installer yet. Windows OEM setup will check latest.json on boot."
      fi
    else
      echo "WARN: Could not find a GitHub release via gh. Place Masq_<version>_x64-setup.exe in windows/oem/ or pass --installer."
    fi
  else
    echo "WARN: No local installer in windows/oem/. Place Masq_<version>_x64-setup.exe there (or pass --installer / --url) before booting."
  fi
fi

export WINDOWS_VERSION="$WIN_VERSION"
export WINDOWS_RAM="$WIN_RAM"
export WINDOWS_CPUS="$WIN_CPUS"
export WINDOWS_DISK="$WIN_DISK"

echo "==> Starting dockur/windows (VERSION=$WINDOWS_VERSION, RAM=$WINDOWS_RAM, CPUS=$WINDOWS_CPUS, DISK=$WINDOWS_DISK)..."
docker compose "${COMPOSE_ARGS[@]}" up -d

WEB_PORT="${WINDOWS_WEB_PORT:-8006}"
RDP_PORT="${WINDOWS_RDP_PORT:-3389}"
WIN_USER="${WINDOWS_USER:-Masq}"
WIN_PASS="${WINDOWS_PASS:-masq}"

echo ""
echo "Windows VM is starting up! First boot automatically downloads & installs Windows,"
echo "then runs C:\\OEM\\install.bat -> install.ps1 to silently install and launch Masq."
echo ""
echo "  Web Viewer:  http://127.0.0.1:${WEB_PORT}/"
echo "  RDP:         127.0.0.1:${RDP_PORT}  (user: ${WIN_USER}, password: ${WIN_PASS})"
echo "  Install log: windows/oem/install.log (inside VM: C:\\OEM\\install.log)"
if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  echo "  Codespace:   https://${CODESPACE_NAME}-${WEB_PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}/"
fi
echo ""
echo "Follow container logs with: docker compose -f docker-compose.windows.yml logs -f"
