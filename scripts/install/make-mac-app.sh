#!/bin/bash
# 建立「CycleEagleEye Dev.app」：點兩下就在專案資料夾執行 `npm run app`（主辦人桌面程式）。
# 名稱加 Dev，和 .dmg 安裝包版的「CycleEagleEye.app」分開，兩個可以並存。
# 不需要 Xcode：.app 只是一個資料夾（Info.plist ＋ shell 啟動器 ＋ 圖示）。
#
#   bash scripts/install/make-mac-app.sh                       # 建到 /Applications（不可寫入時 ~/Applications，不用 sudo）；
#                                                              # 舊名稱的啟動器（Cycle God's Eye (Dev).app 等）會移到垃圾桶
#   bash scripts/install/make-mac-app.sh --dest "$TMPDIR/apps"  # 建到別的資料夾（測試用；不清舊名稱的啟動器）
#   bash scripts/install/make-mac-app.sh --repo /path/to/repo   # 指定專案資料夾（預設是這個腳本所在的專案）
#
# 啟動器（Contents/MacOS/cycle-gods-eye）做的事：
#   1. 補 PATH（從 Finder 打開時 PATH 很短，找不到 Homebrew 的 node／npm）
#   2. cd 到專案資料夾，在背景執行 `npm run app`，輸出寫到 <DATA_DIR>/logs/desktop-launcher.log
#   3. 等 5 秒確認沒有立刻失敗；失敗就跳出對話框並附上 log 最後幾行
# 啟動器會把收到的環境變數（PORT、DATA_DIR、CGEL_ENV_FILE…）原樣傳給桌面程式。
# CGEL_LAUNCHER_FOREGROUND=1 時改成前景執行（測試時方便用 PID 關掉）；CGEL_LAUNCHER_NO_DIALOG=1 時錯誤只印到 stderr。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

DEST="$(cgel_pick_app_dir)"
DEST_GIVEN=0
REPO="$(cd "$SCRIPT_DIR/../.." && pwd)"
while [ $# -gt 0 ]; do
  case "$1" in
    --dest) DEST="$2"; DEST_GIVEN=1; shift 2 ;;
    --repo) REPO="$(cd "$2" && pwd)"; shift 2 ;;
    -h | --help) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "不認得的參數：${1}" >&2; exit 2 ;;
  esac
done

BUNDLE_ID="$CGEL_APP_BUNDLE_ID"
APP="$DEST/$CGEL_DEV_APP_NAME.app"
ICON="$REPO/assets/app-icon/AppIcon.icns"
VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$REPO/package.json" | head -n 1)"

[ -f "$REPO/package.json" ] || { echo "找不到專案：$REPO/package.json" >&2; exit 1; }

# 不覆蓋別人的同名 App：已存在時只在它是我們建的（bundle id 相同）才取代
if [ -e "$APP" ]; then
  if ! grep -qs "<string>$BUNDLE_ID</string>" "$APP/Contents/Info.plist"; then
    echo "「${APP}」已經存在，而且不是這個安裝精靈建立的，不會覆蓋。請先改名或移走它再重試。" >&2
    exit 1
  fi
fi

mkdir -p "$DEST"
WORK="$(mktemp -d "$DEST/.cgel-app.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
NEW="$WORK/$CGEL_DEV_APP_NAME.app"
mkdir -p "$NEW/Contents/MacOS" "$NEW/Contents/Resources"

cat >"$NEW/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>$CGEL_DEV_APP_NAME</string>
  <key>CFBundleDisplayName</key>
  <string>$CGEL_DEV_APP_NAME</string>
  <key>CFBundleIdentifier</key>
  <string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key>
  <string>cycle-gods-eye</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION:-0.0.0}</string>
  <key>CFBundleVersion</key>
  <string>$CGEL_APP_LAUNCHER_VERSION</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <!-- 啟動器只負責叫起桌面程式（Electron）就結束，不要在 Dock 多一個跳動的圖示 -->
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

LAUNCHER="$NEW/Contents/MacOS/cycle-gods-eye"
{
  echo '#!/bin/bash'
  echo "# CycleEagleEye 啟動器：由 scripts/install/make-mac-app.sh 產生，請不要手動修改。"
  echo '# 專案資料夾搬家後，請重新執行「安裝-Mac.command」（或 make-mac-app.sh）。'
  echo "CGEL_REPO=$(cgel_shell_quote "$REPO")"
  echo "CGEL_LAUNCHER_VERSION=$CGEL_APP_LAUNCHER_VERSION"
  cat <<'LAUNCHER'
set -u

alert() {
  # 用系統對話框顯示錯誤（從 Finder 打開時沒有終端機可以看）；測試時設 CGEL_LAUNCHER_NO_DIALOG=1 只印到 stderr
  if [ "${CGEL_LAUNCHER_NO_DIALOG:-}" = 1 ]; then printf '%s\n%s\n' "$1" "$2" >&2; return; fi
  /usr/bin/osascript - "$1" "$2" >/dev/null 2>&1 <<'OSA' || printf '%s\n%s\n' "$1" "$2" >&2
on run argv
  display alert (item 1 of argv) message (item 2 of argv) as critical
end run
OSA
}

# Finder 打開時 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，補上 Homebrew 與 CGEL_NODE_PATH 所在的資料夾
NODE_DIR=''
[ -n "${CGEL_NODE_PATH:-}" ] && NODE_DIR="$(dirname "$CGEL_NODE_PATH"):"
export PATH="${NODE_DIR}/opt/homebrew/bin:/usr/local/bin:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"

if [ ! -f "$CGEL_REPO/package.json" ]; then
  alert "找不到 CycleEagleEye 的專案資料夾" "原本在：${CGEL_REPO}
如果搬動過專案資料夾，請到新位置點兩下「安裝-Mac.command」重新建立這個程式。"
  exit 1
fi
cd "$CGEL_REPO" || exit 1

if ! command -v npm >/dev/null 2>&1; then
  alert "找不到 Node.js" "請在專案資料夾點兩下「安裝-Mac.command」，完成 Node.js 那一步。"
  exit 1
fi
if [ ! -d node_modules/electron ]; then
  alert "程式套件還沒安裝" "請在專案資料夾點兩下「安裝-Mac.command」，完成「程式套件」那一步。"
  exit 1
fi

# log 放在桌面程式同一個地方：DATA_DIR（相對路徑以專案為準）/logs
DATA="${DATA_DIR:-data}"
case "$DATA" in /*) ;; *) DATA="$CGEL_REPO/$DATA" ;; esac
LOG_DIR="$DATA/logs"
mkdir -p "$LOG_DIR" 2>/dev/null || LOG_DIR="${TMPDIR:-/tmp}"
LOG="$LOG_DIR/desktop-launcher.log"
# 超過 5 MB 就換新檔
if [ -f "$LOG" ] && [ "$(wc -c <"$LOG" | tr -d ' ')" -gt 5242880 ]; then mv -f "$LOG" "$LOG.1"; fi
printf '\n[%s] 啟動 npm run app（%s，node %s）\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$CGEL_REPO" "$(node --version 2>/dev/null || echo '?')" >>"$LOG"

if [ "${CGEL_LAUNCHER_FOREGROUND:-}" = 1 ]; then
  exec npm run app >>"$LOG" 2>&1 </dev/null
fi

nohup npm run app >>"$LOG" 2>&1 </dev/null &
pid=$!
printf '[%s] npm run app 的 PID：%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$pid" >>"$LOG"
# 等 5 秒：如果馬上失敗（編譯錯誤、缺套件），跳出對話框；之後的錯誤由桌面程式自己的錯誤頁顯示
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 0.5
  if ! kill -0 "$pid" 2>/dev/null; then
    status=0
    wait "$pid" || status=$?
    if [ "$status" != 0 ]; then
      alert "CycleEagleEye 啟動失敗" "結束碼 ${status}。最後幾行紀錄：
$(tail -n 8 "$LOG")

完整紀錄：${LOG}"
      exit 1
    fi
    exit 0
  fi
done
exit 0
LAUNCHER
} >"$LAUNCHER"
chmod 755 "$LAUNCHER"

if [ -f "$ICON" ]; then
  cp "$ICON" "$NEW/Contents/Resources/AppIcon.icns"
else
  echo "（找不到圖示 ${ICON}，App 會用預設圖示）" >&2
fi
printf 'APPL????' >"$NEW/Contents/PkgInfo"

# 換上新的 .app（舊的是我們建的才會走到這裡）
rm -rf "$APP"
mv "$NEW" "$APP"
# 讓 Finder 與 Launchpad 盡快認得新圖示（失敗不影響使用）
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
[ -x "$LSREGISTER" ] && "$LSREGISTER" -f "$APP" >/dev/null 2>&1 || true
touch "$APP"

echo "已建立：$APP"

# 2026-12-07 改名前的啟動器叫「Cycle God's Eye (Dev).app」，更早叫「Cycle God's Eye.app」（和安裝包版同名）：
# 只有 bundle id 是啟動器（新或舊）的才移到垃圾桶（安裝包版不動）。
# 給了 --dest（測試或安裝精靈）時不處理，安裝精靈第 10 步自己清。
if [ "$DEST_GIVEN" = 0 ]; then
  cgel_trash_legacy_launchers "$APP"
fi
echo "專案資料夾：$REPO"
echo "找不到圖示的話：按 ⌘ 空白鍵打開 Spotlight，輸入「CycleEagleEye」。"
