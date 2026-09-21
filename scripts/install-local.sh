#!/bin/zsh
# Builds the arm64 app bundle and swaps it into /Applications without killing a running
# instance: the old bundle is moved to the Trash (a running process keeps its files),
# so the user only has to quit and relaunch Agent Desk.
set -euo pipefail
cd "$(dirname "$0")/.."
npx electron-vite build >/dev/null
npx electron-builder --mac --arm64 --dir 2>&1 | grep -iE "error|packaging" || true
SRC="dist/mac-arm64/Agent Desk.app"
DST="/Applications/Agent Desk.app"
[ -d "$SRC" ] || { echo "Build fehlgeschlagen: $SRC fehlt"; exit 1; }
if [ -d "$DST" ]; then
  mv "$DST" "$HOME/.Trash/Agent Desk-$(date +%Y%m%d-%H%M%S).app"
fi
ditto "$SRC" "$DST"
echo "Installiert: $DST ($(date +%H:%M)). Agent Desk beenden und neu starten."
