#!/usr/bin/env bash
# 下載自架 BRouter（路由引擎）與台灣路網 .rd5 檔到 data/brouter/（已列入 .gitignore）。
# 可重複執行：已存在的檔案會略過。加上 --update 會重新下載路網（brouter.de 每週更新）。
#
#   bash scripts/brouter-setup.sh            # 首次安裝
#   bash scripts/brouter-setup.sh --update   # 更新路網資料
#
# 可用環境變數覆寫：
#   BROUTER_VERSION   BRouter 版本（預設 1.7.10）
#   BROUTER_SEGMENTS  要下載的 5°x5° 圖磚，空白分隔（預設涵蓋台灣本島、澎湖、金門、馬祖）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/data/brouter"
VERSION="${BROUTER_VERSION:-1.7.10}"
# E120_N20: 本島北緯 25° 以南  E120_N25: 台北/基隆/北海岸
# E115_N20: 澎湖、金門         E115_N25: 馬祖
SEGMENTS="${BROUTER_SEGMENTS:-E120_N20 E120_N25 E115_N20 E115_N25}"
UPDATE=0
[ "${1:-}" = "--update" ] && UPDATE=1

mkdir -p "$DIR/segments4" "$DIR/customprofiles"

if [ ! -f "$DIR/brouter.jar" ]; then
  echo "==> 下載 BRouter $VERSION"
  TMP="$DIR/.download"
  rm -rf "$TMP" && mkdir -p "$TMP"
  trap 'rm -rf "$TMP"' EXIT
  curl -fL --retry 3 -o "$TMP/brouter.zip" \
    "https://github.com/abrensch/brouter/releases/download/v$VERSION/brouter-$VERSION.zip"
  unzip -q "$TMP/brouter.zip" -d "$TMP"
  SRC="$TMP/brouter-$VERSION"
  cp "$SRC/brouter-$VERSION-all.jar" "$DIR/brouter.jar"
  rm -rf "$DIR/profiles2"
  cp -R "$SRC/profiles2" "$DIR/profiles2"
  echo "$VERSION" > "$DIR/VERSION"
else
  echo "==> BRouter 已存在（$(cat "$DIR/VERSION" 2>/dev/null || echo '?')），略過"
fi

cp "$ROOT"/apps/server/brouter-profiles/*.brf "$DIR/profiles2/"

for seg in $SEGMENTS; do
  out="$DIR/segments4/$seg.rd5"
  if [ -f "$out" ] && [ "$UPDATE" = 0 ]; then
    echo "==> 路網 $seg 已存在，略過"
    continue
  fi
  echo "==> 下載路網 $seg.rd5"
  curl -fL --retry 3 -o "$out.part" "https://brouter.de/brouter/segments4/$seg.rd5"
  mv "$out.part" "$out"
done

echo
echo "完成。啟動路由服務： bash scripts/brouter-start.sh"
du -sh "$DIR" | awk '{print "佔用空間： " $1}'
