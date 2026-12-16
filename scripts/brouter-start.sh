#!/usr/bin/env bash
# 啟動本機自架 BRouter 路由服務（需先執行 scripts/brouter-setup.sh）。
# 預設只綁定 127.0.0.1，僅供本機後端呼叫，不對外網開放。
#
#   bash scripts/brouter-start.sh
#
# 可用環境變數覆寫：
#   BROUTER_PORT     埠號（預設 17777）
#   BROUTER_BIND     綁定位址（預設 127.0.0.1）
#   BROUTER_THREADS  同時計算的路由數上限（預設 8）
#   BROUTER_XMX      Java 記憶體上限（預設 512M）
#   JAVA_HOME        指定 Java 安裝位置
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/data/brouter"
PORT="${BROUTER_PORT:-17777}"
BIND="${BROUTER_BIND:-127.0.0.1}"
THREADS="${BROUTER_THREADS:-8}"
XMX="${BROUTER_XMX:-512M}"

# server 僅用固定的檢查模式，或以設定檔的 loopback 埠啟動。exec 讓 Java 沿用此 PID。
if [ "${1:-}" = "--check" ]; then
  [ -f "$DIR/brouter.jar" ] || exit 2
  for seg in ${BROUTER_SEGMENTS:-E120_N20 E120_N25 E115_N20 E115_N25}; do
    [ -f "$DIR/segments4/$seg.rd5" ] || exit 2
  done
elif [ "${1:-}" = "--server" ]; then
  BIND=127.0.0.1
  PORT="$2"
fi

if [ ! -f "$DIR/brouter.jar" ]; then
  echo "找不到 $DIR/brouter.jar，請先執行： bash scripts/brouter-setup.sh" >&2
  exit 1
fi

# 尋找 Java：JAVA_HOME → Homebrew openjdk → PATH
JAVA=""
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then
  JAVA="$JAVA_HOME/bin/java"
else
  for c in /opt/homebrew/opt/openjdk@21/bin/java /opt/homebrew/opt/openjdk/bin/java \
           /usr/local/opt/openjdk@21/bin/java /usr/local/opt/openjdk/bin/java; do
    [ -x "$c" ] && JAVA="$c" && break
  done
  if [ -z "$JAVA" ] && command -v java >/dev/null 2>&1 && java -version >/dev/null 2>&1; then
    JAVA="$(command -v java)"
  fi
fi
if [ "${1:-}" = "--check" ]; then
  [ -n "$JAVA" ] || exit 3
  exit 0
fi
if [ -z "$JAVA" ]; then
  echo "找不到 Java Runtime。macOS 請執行： brew install openjdk@21" >&2
  exit 1
fi

echo "BRouter $(cat "$DIR/VERSION" 2>/dev/null || echo '?') → http://$BIND:$PORT  (Java: $JAVA)"
exec "$JAVA" -Xmx"$XMX" -Xms"$XMX" -Xmn8M \
  -DmaxRunningTime=300 -DuseRFCMimeType=false \
  -cp "$DIR/brouter.jar" btools.server.RouteServer \
  "$DIR/segments4" "$DIR/profiles2" "$DIR/customprofiles" "$PORT" "$THREADS" "$BIND"
