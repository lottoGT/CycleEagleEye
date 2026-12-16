#!/bin/bash
# 由 icon.svg 重新產生 AppIcon.icns（只有改圖示時才需要執行；產出的 .icns 已經放在 repo 裡）。
# 需要：npm 套件已安裝（用專案裡的 Electron 畫 PNG），macOS 內建的 sips、iconutil。
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cgel-icon.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

"$ROOT/node_modules/.bin/electron" "$DIR/render-png.cjs" "$DIR/icon.svg" "$WORK/icon-1024.png"
SET="$WORK/AppIcon.iconset"
mkdir -p "$SET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$WORK/icon-1024.png" --out "$SET/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$WORK/icon-1024.png" --out "$SET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$DIR/AppIcon.icns"
cp "$WORK/icon-1024.png" "$DIR/icon-1024.png"
echo "已產生 $DIR/AppIcon.icns 與 icon-1024.png"
