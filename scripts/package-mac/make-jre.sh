#!/usr/bin/env bash
# Mac 安裝包：用 jlink 從 JDK 21 做 BRouter 專用的精簡 Java runtime。只讀取已安裝的 JDK，不安裝任何東西。
#
#   bash scripts/package-mac/make-jre.sh <brouter.jar> <outDir>
#
# 模組清單（2026-12-05 用 jdeps 查 BRouter 1.7.10）：
#   jdeps --print-module-deps brouter.jar → java.base,java.desktop,java.sql,jdk.unsupported
#   但 java.desktop（ImageIO）、java.sql、jdk.unsupported（protobuf）只有 btools.mapcreator（建路網工具）用到；
#   RouteServer 用到的 btools.server／router／mapaccess／expressions／codec／util 只依賴 java.base。
#   → 預設只放 java.base（可用 JRE_MODULES 覆寫）。
#
# JDK 位置：JAVA_HOME → Homebrew openjdk@21（/opt/homebrew 或 /usr/local）。
set -euo pipefail

JAR="${1:?brouter.jar}"
OUT="${2:?outDir}"
MODULES="${JRE_MODULES:-java.base}"

JDK=""
for c in "${JAVA_HOME:-}" \
         /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
         /usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home; do
  if [ -n "$c" ] && [ -x "$c/bin/jlink" ] && [ -d "$c/jmods" ]; then JDK="$c"; break; fi
done
if [ -z "$JDK" ]; then
  echo "找不到含 jlink 與 jmods 的 JDK 21（設定 JAVA_HOME，或在建置機器上 brew install openjdk@21）" >&2
  exit 1
fi

echo "==> JDK：$JDK"
echo "==> jdeps（整個 jar，含建路網工具）：$("$JDK/bin/jdeps" --multi-release 21 --ignore-missing-deps --print-module-deps "$JAR" 2>/dev/null)"
echo "==> 放進 runtime 的模組：$MODULES"
rm -rf "$OUT"
"$JDK/bin/jlink" \
  --add-modules "$MODULES" \
  --strip-debug --no-man-pages --no-header-files \
  --compress=zip-9 \
  --output "$OUT"
# 用剛做好的 runtime 跑一次，確認可以載入 BRouter 的主類別
"$OUT/bin/java" -cp "$JAR" btools.server.RouteServer 2>&1 | head -1 || true
echo "==> JRE → ${OUT}（$(du -sh "$OUT" | awk '{print $1}')）"
