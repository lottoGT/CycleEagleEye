#!/usr/bin/env bash
# Mac 安裝包：下載 BRouter 程式（brouter.jar 與 profiles2）放進打包目錄。來源與版本同 scripts/brouter-setup.sh。
# 台灣路網（segments4）不放進安裝包，第一次開啟時才下載到使用者資料夾（apps/desktop/src/brouterDownload.ts）。
#
#   bash scripts/package-mac/fetch-brouter.sh <cacheDir> <outDir>
#   → <outDir>/brouter.jar、<outDir>/profiles2/、<outDir>/VERSION
set -euo pipefail

CACHE="${1:?cacheDir}"
OUT="${2:?outDir}"
VERSION="${BROUTER_VERSION:-1.7.10}"
ZIP="$CACHE/brouter-$VERSION.zip"

mkdir -p "$CACHE"
if [ ! -f "$ZIP" ]; then
  echo "==> 下載 BRouter $VERSION"
  curl -fL --retry 3 -o "$ZIP.part" \
    "https://github.com/abrensch/brouter/releases/download/v$VERSION/brouter-$VERSION.zip"
  mv "$ZIP.part" "$ZIP"
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/cgel-brouter.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
unzip -q "$ZIP" -d "$TMP"
SRC="$TMP/brouter-$VERSION"
rm -rf "$OUT"
mkdir -p "$OUT"
cp "$SRC/brouter-$VERSION-all.jar" "$OUT/brouter.jar"
cp -R "$SRC/profiles2" "$OUT/profiles2"
cp "$(dirname "$0")"/../../apps/server/brouter-profiles/*.brf "$OUT/profiles2/"

echo "$VERSION" > "$OUT/VERSION"
echo "==> BRouter $VERSION → ${OUT}（$(du -sh "$OUT" | awk '{print $1}')）"
