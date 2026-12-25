#!/usr/bin/env bash
# 建置 Mac 安裝包（未簽章雛形，ad-hoc 簽章，arm64）：npm run package:mac
#
# 步驟：網頁 build → esbuild 打包 server 與主行程 → 下載 BRouter 程式 → jlink 精簡 Java → 內建影片製作套件 → electron-builder 出 .dmg
# 建置暫存在 build/package-mac/（已 gitignore），輸出在 build/package-mac/out/。
# 設定 CGEL_DMG_OUT_DIR 時，另外把 .dmg 複製一份到那個資料夾。
#
# 建置機器需要：Node 24+、npm install 過的專案、JDK 21（含 jlink；Homebrew openjdk@21）。
# 使用者的電腦什麼都不需要裝（Node 用 Electron 內建的、Java 與影片製作套件都在安裝包裡）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
B="${CGEL_PACKAGE_DIR:-$ROOT/build/package-mac}"
STAGE="$B/stage"
RES="$STAGE/resources"
cd "$ROOT"

echo "==> 1/6 建置網頁"
npm run build

echo "==> 2/6 esbuild 打包 server 與 Electron 主行程"
node --import tsx scripts/package-mac/bundle.ts "$STAGE"

echo "==> 3/6 BRouter 程式（路網不放進安裝包，第一次開啟時下載）"
bash scripts/package-mac/fetch-brouter.sh "$B/cache" "$RES/brouter"

echo "==> 4/6 jlink 精簡 Java"
bash scripts/package-mac/make-jre.sh "$RES/brouter/brouter.jar" "$RES/jre"

echo "==> 5/6 影片製作套件（放進 Resources/video-pack，開箱即用）"
npm run pack:video -- --out "$B/cache/video-pack"
node --import tsx scripts/package-mac/stage-video-pack.ts "$B/cache/video-pack" "$RES/video-pack"

rm -rf "$RES/web" "$RES/licenses"
cp -R apps/web/dist "$RES/web"
cp .env.example "$RES/.env.example"
mkdir -p "$RES/licenses"
cp LICENSE.gods-eye-view "$RES/licenses/"
[ -f LICENSE ] && cp LICENSE "$RES/licenses/"

echo "==> 6/6 electron-builder（.app → .dmg）"
# 新版 electron 套件沒有 postinstall，剛 npm install 完還沒有程式本體；缺少時用它自己的安裝程式下載（版本由 lock 檔決定，會驗證 checksum）
if [ ! -d node_modules/electron/dist/Electron.app ]; then
  echo "    下載 Electron 程式本體"
  node node_modules/electron/install.js
fi
# 產出第三方授權總表（含各 npm 套件授權原文）並附帶大型上游授權原文檔（Electron、Chromium、CesiumJS、Remotion）
node --import tsx scripts/package-mac/generate-notices.ts --stage "$STAGE" --include-npm-texts --out "$RES/licenses/THIRD_PARTY_NOTICES.md"
[ -f node_modules/electron/dist/LICENSE ] && cp node_modules/electron/dist/LICENSE "$RES/licenses/LICENSE.electron"
[ -f node_modules/electron/dist/LICENSES.chromium.html ] && cp node_modules/electron/dist/LICENSES.chromium.html "$RES/licenses/LICENSES.chromium.html"
[ -f node_modules/cesium/LICENSE.md ] && cp node_modules/cesium/LICENSE.md "$RES/licenses/LICENSE.cesium.md"
[ -f node_modules/remotion/LICENSE.md ] && cp node_modules/remotion/LICENSE.md "$RES/licenses/LICENSE.remotion.md"
node --import tsx scripts/package-mac/build-dmg.ts "$STAGE" "$B/out"

DMG="$(ls "$B"/out/*.dmg | head -1)"
if [ -n "${CGEL_DMG_OUT_DIR:-}" ]; then
  mkdir -p "$CGEL_DMG_OUT_DIR"
  cp "$DMG" "$CGEL_DMG_OUT_DIR/"
  echo "==> 已複製到 $CGEL_DMG_OUT_DIR/$(basename "$DMG")"
fi
echo "完成：${DMG}（$(du -h "$DMG" | awk '{print $1}')）"
