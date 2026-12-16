#!/bin/bash
# CycleEagleEye 移除精靈（Mac）：只移除本程式裝的東西，你原本就有的 Homebrew、Node、Java、Tailscale 不動。
#
#   點兩下專案資料夾裡的「移除-Mac.command」，或在終端機執行：
#   bash scripts/install/uninstall-mac.sh            # 一步一步問
#   bash scripts/install/uninstall-mac.sh --dry-run  # 預覽：只列出會做什麼、會刪哪些路徑，什麼都不刪
#   bash scripts/install/uninstall-mac.sh --yes      # 不問，全部用預設（備份資料、移除程式圖示與專案資料夾；系統工具保留）
#
# 依安裝精靈寫的 data/install-manifest.txt 判斷哪些是本程式裝的；沒有這個紀錄（舊版安裝）時，系統工具一律保留。
# 程式圖示：原始碼版的啟動器「CycleEagleEye Dev.app」（2026-12-07 改名前叫「Cycle God's Eye (Dev).app」／「Cycle God's Eye.app」，bundle id com.cyclegodseye.launcher）。
# 也認得 .dmg 安裝包版（/Applications/CycleEagleEye.app，bundle id com.cycleeagleeye.desktop）：
# 它的設定與資料都在 ~/Library/Application Support/CycleEagleEye（.env、data/：DB、log、路網），備份步驟會一起打包。
# 改名前裝的舊名稱資料夾與 bundle id 也認得，一併清理。
# 刪除一律是「移到垃圾桶」（清空垃圾桶前都可以放回），不用 rm。
#
# 環境變數（測試用）：
#   CGEL_SYSTEM_APPS_DIR、CGEL_USER_APPS_DIR  程式圖示可能的位置（預設 /Applications、~/Applications）
#   CGEL_BACKUP_DIR       備份 zip 放哪裡（預設 ~/Downloads）
#   CGEL_UNINSTALL_LOG    log 位置（預設暫存資料夾，專案資料夾會被移走）
#   CGEL_TAILSCALE_CLI    tailscale 指令位置（空字串＝沒有）
#   CGEL_BREW_CANDIDATES  brew 候選位置（空字串＝沒有）
#   CGEL_OSASCRIPT        設成空字串就不請 Finder 丟垃圾桶，直接 mv 到 ~/.Trash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 這個腳本就在專案資料夾裡，最後一步要把整個資料夾移到垃圾桶：先把自己複製到暫存資料夾，從那裡執行。
if [ -z "${CGEL_UNINSTALL_ROOT:-}" ]; then
  root="$(cd "$SCRIPT_DIR/../.." && pwd)"
  work="$(mktemp -d "${TMPDIR:-/tmp}/cgel-uninstall.XXXXXX")"
  cp "$SCRIPT_DIR/uninstall-mac.sh" "$SCRIPT_DIR/lib.sh" "$work/"
  export CGEL_UNINSTALL_ROOT="$root" CGEL_UNINSTALL_WORK="$work"
  cd "$work"
  exec "${BASH:-/bin/bash}" "$work/uninstall-mac.sh" "$@"
fi
ROOT="$CGEL_UNINSTALL_ROOT"
WORK="${CGEL_UNINSTALL_WORK:-}"
cleanup() {
  # 只刪自己建的暫存資料夾（腳本複本）
  case "$WORK" in
    */cgel-uninstall.*) rm -rf -- "$WORK" ;;
  esac
  if [ "${CGEL_FROM_COMMAND:-0}" = 1 ]; then
    echo
    echo "（可以關掉這個視窗了）"
  fi
}
trap cleanup EXIT
cd "${WORK:-$HOME}"

# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

usage() {
  sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) CGEL_DRY_RUN=1 ;;
    --yes | -y) CGEL_ASSUME_YES=1 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "不認得的參數：${arg}（用 --help 看說明）" >&2; exit 2 ;;
  esac
done

STAMP="$(date '+%Y%m%d-%H%M%S')"
CGEL_LOG="${CGEL_UNINSTALL_LOG:-${TMPDIR:-/tmp}/cgel-uninstall-$STAMP.log}"
mkdir -p "$(dirname "$CGEL_LOG")"
CGEL_MANIFEST="$ROOT/data/install-manifest.txt"
STEP_TOTAL=7
PORT="$(cgel_env_value "$ROOT/.env" PORT 3300)"
# apps/desktop/src/packaged.ts 的 desktopAppName()：安裝包版與開發版（2026-12-07 改名）
ELECTRON_NAME="CycleEagleEye"
DEV_ELECTRON_NAME="CycleEagleEye Dev"
# 改名前的舊名稱：userData 資料夾與 bundle id。移除精靈也認得並清理這些舊的
LEGACY_ELECTRON_NAMES=("Cycle God's Eye Live" "Cycle God's Eye Live (Dev)")
DESKTOP_BUNDLE_ID='com.cycleeagleeye.desktop'         # 安裝包版（apps/desktop/src/packageConfig.ts）
DEV_DESKTOP_BUNDLE_ID='com.cycleeagleeye.desktop.dev' # 開發版（apps/desktop/src/macBundle.ts）
LEGACY_DESKTOP_BUNDLE_IDS=('com.cyclegodseye.desktop' 'com.cyclegodseye.desktop.dev')
APP_SUPPORT="$HOME/Library/Application Support"
# 安裝包版的 userData：.env、data/（DB、log、台灣路網）都在這裡；2026-12-07 改名前裝的看舊名稱資料夾
PKG_DATA="$APP_SUPPORT/$ELECTRON_NAME"
PKG_UD_LABEL="$ELECTRON_NAME"
if [ ! -d "$PKG_DATA" ] && [ -d "$APP_SUPPORT/${LEGACY_ELECTRON_NAMES[0]}" ]; then
  PKG_DATA="$APP_SUPPORT/${LEGACY_ELECTRON_NAMES[0]}"
  PKG_UD_LABEL="${LEGACY_ELECTRON_NAMES[0]}"
fi
PKG_PORT="$(cgel_env_value "$PKG_DATA/.env" PORT 3300)"
BACKUP_DIR="${CGEL_BACKUP_DIR:-$HOME/Downloads}"
BACKUP_ZIP="$BACKUP_DIR/CycleEagleEye-備份-$STAMP.zip"
BACKUP_DONE=0
REMOVED=()
KEPT=()

removed() { REMOVED+=("$*"); }
kept() { KEPT+=("$*"); }

# ── 讀安裝紀錄（專案資料夾最後會被移走，先讀進記憶體） ──
HAS_MANIFEST=0
M_HOMEBREW=''
M_APPS=()
M_FORMULAS=()
M_CASKS=()
M_ZPROFILE=()
if [ -f "$CGEL_MANIFEST" ]; then
  HAS_MANIFEST=1
  while IFS= read -r v; do [ -n "$v" ] && M_APPS+=("$v"); done < <(cgel_manifest_get app)
  while IFS= read -r v; do [ -n "$v" ] && M_FORMULAS+=("$v"); done < <(cgel_manifest_get formula)
  while IFS= read -r v; do [ -n "$v" ] && M_CASKS+=("$v"); done < <(cgel_manifest_get cask)
  while IFS= read -r v; do [ -n "$v" ] && M_ZPROFILE+=("$v"); done < <(cgel_manifest_get zprofile_line)
  M_HOMEBREW="$(cgel_manifest_get homebrew | head -n 1)"
fi

BREW="$(cgel_find_brew || true)"

header() {
  printf '\n%s[%s/%s] %s%s\n' "$CGEL_B" "$1" "$STEP_TOTAL" "$2" "$CGEL_0"
  cgel_log "── 步驟 ${1}：$2"
}

# 問「要不要做」：Enter 做、s 跳過、q 結束。回傳 0＝做。
ask_do() {
  printf '  %s按 Enter 繼續，輸入 s 跳過，q 結束：%s' "$CGEL_B" "$CGEL_0"
  cgel_read ''
  case "$CGEL_ANSWER" in
    s) cgel_info "已跳過"; return 1 ;;
    q) quit ;;
  esac
  return 0
}

# 問「要不要移除」（預設保留）：y 移除、Enter 保留。回傳 0＝移除。
ask_optin() {
  printf '  %s輸入 y 再按 Enter 移除；直接按 Enter 保留：%s' "$CGEL_B" "$CGEL_0"
  cgel_read ''
  [ "$CGEL_ANSWER" = y ] && return 0
  cgel_info "保留"
  return 1
}

quit() {
  cgel_say ''
  cgel_say "已結束移除精靈，還沒做的步驟都沒動。之後可以再點兩下「移除-Mac.command」。紀錄檔：$CGEL_LOG"
  exit 1
}

# 預覽模式：選用的步驟預設保留，也把「輸入 y 的話」會做的事列出來
preview_if_yes() {
  [ "$CGEL_DRY_RUN" = 1 ] || return 0
  printf '  %s[預覽] 輸入 y 的話會執行：%s%s\n' "$CGEL_C" "$*" "$CGEL_0"
}

# 列出一個路徑與大小
show_path() {
  local size
  size="$(cgel_size_of "$1")"
  cgel_info "  • $1${size:+（${size}）}"
}

# 安裝包版的程序：.app 執行檔本身（主行程與 ELECTRON_RUN_AS_NODE 的 server）與內建 Java，路徑都在 <App>.app/Contents/ 底下
packaged_app_pids() {
  local pid cmd out=''
  while read -r pid cmd; do
    [ "$pid" = "$$" ] && continue
    case "$cmd" in
      *uninstall-mac.sh*) continue ;;
      *"/$CGEL_APP_NAME.app/Contents/MacOS/$CGEL_APP_NAME"* | *"/$CGEL_APP_NAME.app/Contents/Resources/"* | \
      *"/Cycle God's Eye.app/Contents/MacOS/Cycle God's Eye"* | *"/Cycle God's Eye.app/Contents/Resources/"*)
        out="${out:+$out }$pid"
        ;;
    esac
  done < <(ps -axww -o pid= -o command= 2>/dev/null)
  echo "$out"
}

# 是不是安裝包版（bundle id com.cycleeagleeye.desktop 或舊的 com.cyclegodseye.desktop；開發版 .dev 不會裝在 Applications）
is_packaged_app() {
  local id
  for id in "$DESKTOP_BUNDLE_ID" "${LEGACY_DESKTOP_BUNDLE_IDS[@]}"; do
    grep -qs "<string>$id</string>" "${1:?app}/Contents/Info.plist" && return 0
  done
  return 1
}

# ───── 移除前：程式還開著嗎 ─────
check_running() {
  printf '\n%s移除前檢查%s\n' "$CGEL_B" "$CGEL_0"
  local desktop listen packaged
  while true; do
    desktop="$(cgel_desktop_pids "$ROOT")"
    packaged="$(packaged_app_pids)"
    if [ -n "$packaged" ]; then desktop="${desktop:+$desktop }$packaged"; fi
    listen="$(cgel_port_listen_pids "$PORT")"
    if [ "$PKG_PORT" != "$PORT" ]; then
      local more
      more="$(cgel_port_listen_pids "$PKG_PORT")"
      if [ -n "$more" ]; then listen="${listen:+$listen }$more"; fi
    fi
    if [ -z "$desktop" ] && [ -z "$listen" ]; then
      cgel_ok "桌面程式和伺服器都沒有在執行"
      return 0
    fi
    [ -n "$desktop" ] && cgel_warn "「${CGEL_APP_NAME}」桌面程式或伺服器還在執行（PID ${desktop}）。"
    local ports="$PORT"
    [ "$PKG_PORT" != "$PORT" ] && ports="${PORT}／${PKG_PORT}"
    [ -n "$listen" ] && cgel_warn "埠 ${ports} 有程式在執行（PID ${listen}），可能是本程式的伺服器。"
    cgel_info "請先從選單列的車輪圖示按「結束」；如果是在終端機用 npm start 開的，到那個視窗按 Control-C。"
    cgel_info "（移除精靈不會替你關掉程式。）"
    if [ "$CGEL_DRY_RUN" = 1 ]; then
      cgel_info "（預覽模式：先繼續列出要移除的東西。真的移除前要先結束程式。）"
      return 0
    fi
    if [ "$CGEL_ASSUME_YES" = 1 ]; then
      cgel_err "程式還在執行，什麼都沒有移除。請先結束程式再重新執行。"
      exit 1
    fi
    printf '  %s結束之後按 Enter 重新檢查，輸入 q 離開：%s' "$CGEL_B" "$CGEL_0"
    cgel_read ''
    [ "$CGEL_ANSWER" = q ] && quit
  done
}

# ───── 1. 對外網址 ─────
step_funnel() {
  header 1 '關掉對外網址（Tailscale Funnel）'
  local ts json=''
  ts="$(cgel_find_tailscale_cli || true)"
  if [ -z "$ts" ]; then
    cgel_ok "沒有安裝 Tailscale，略過"
    return 0
  fi
  json="$("$ts" funnel status --json 2>/dev/null || true)"
  if ! cgel_funnel_serves_port "$json" "$PORT"; then
    cgel_ok "沒有開著轉到本程式（埠 ${PORT}）的對外網址，略過"
    return 0
  fi
  cgel_info "要做什麼：關掉儀表板開的對外網址（Funnel 轉到本機埠 ${PORT}），車友和親友的舊連結會失效。"
  cgel_info "會執行：tailscale funnel --https=443 off（和儀表板「關閉對外網址」相同）"
  cgel_info "不會登出 Tailscale 帳號，也不會移除 Tailscale App（第 5 步再決定）。"
  if ask_do && cgel_run "$ts" funnel --https=443 off; then
    if [ "$CGEL_DRY_RUN" = 1 ]; then return 0; fi
    removed "對外網址（Tailscale Funnel，埠 ${PORT}）"
  else
    kept "對外網址（Tailscale Funnel，埠 ${PORT}）：可以在 Tailscale 選單或用 tailscale funnel --https=443 off 關掉"
  fi
}

# ───── 2. 備份 ─────
BACKUP_ITEMS=()
# 安裝包版要備份的（相對於 ~/Library/Application Support，zip 裡的路徑是「${PKG_UD_LABEL}/…」；改名前裝的是舊名稱）。
# 路網（71 MB，重新打開程式會再下載）與 log 不備份。
PKG_BACKUP_ITEMS=()
collect_backup_items() {
  local f
  BACKUP_ITEMS=()
  PKG_BACKUP_ITEMS=()
  [ -f "$ROOT/.env" ] && BACKUP_ITEMS+=(.env)
  for f in "$ROOT"/data/*.sqlite "$ROOT"/data/*.sqlite-wal "$ROOT"/data/*.sqlite-shm; do
    [ -f "$f" ] && BACKUP_ITEMS+=("data/${f##*/}")
  done
  [ -d "$ROOT/data/recap/videos" ] && BACKUP_ITEMS+=(data/recap/videos)
  [ -f "$PKG_DATA/.env" ] && PKG_BACKUP_ITEMS+=("$PKG_UD_LABEL/.env")
  for f in "$PKG_DATA"/data/*.sqlite "$PKG_DATA"/data/*.sqlite-wal "$PKG_DATA"/data/*.sqlite-shm; do
    [ -f "$f" ] && PKG_BACKUP_ITEMS+=("$PKG_UD_LABEL/data/${f##*/}")
  done
  [ -d "$PKG_DATA/data/recap/videos" ] && PKG_BACKUP_ITEMS+=("$PKG_UD_LABEL/data/recap/videos")
  return 0
}

backup_count() {
  echo $((${#BACKUP_ITEMS[@]} + ${#PKG_BACKUP_ITEMS[@]}))
}

step_backup() {
  header 2 '備份資料'
  collect_backup_items
  if [ "$(backup_count)" -eq 0 ]; then
    cgel_ok "沒有設定檔或活動資料要備份，略過"
    return 0
  fi
  cgel_info "要做什麼：把下面這些壓成一個 zip 放到「下載」，之後重新安裝可以放回來："
  local i
  if [ "${#BACKUP_ITEMS[@]}" -gt 0 ]; then
    for i in "${BACKUP_ITEMS[@]}"; do
      case "$i" in
        .env) show_path "$ROOT/.env"; cgel_info "      ↑ 主辦人密碼與各種 API 金鑰（請妥善保管這個 zip）" ;;
        data/recap/videos) show_path "$ROOT/$i"; cgel_info "      ↑ 紀念影片" ;;
        *) show_path "$ROOT/$i" ;;
      esac
    done
  fi
  if [ "${#PKG_BACKUP_ITEMS[@]}" -gt 0 ]; then
    cgel_info "  安裝包版（.dmg 裝的「${CGEL_APP_NAME}」）的設定與資料，在 zip 裡的「${PKG_UD_LABEL}/」資料夾："
    for i in "${PKG_BACKUP_ITEMS[@]}"; do
      case "$i" in
        */.env) show_path "$APP_SUPPORT/$i"; cgel_info "      ↑ 安裝包版的主辦人密碼與 API 金鑰" ;;
        *) show_path "$APP_SUPPORT/$i" ;;
      esac
    done
    cgel_info "  （安裝包版的台灣路網與紀錄檔不備份，重新安裝後打開程式會再下載路網）"
  fi
  cgel_info "  （data/*.sqlite 是活動、路線、車手、聊天等所有資料）"
  cgel_info "備份檔：$BACKUP_ZIP"
  cgel_info "如果你在設定裡把紀念影片存到外接硬碟，那些影片不在專案資料夾裡，不會被備份也不會被刪。"
  if ! ask_do; then
    kept "沒有備份（跳過）"
    return 0
  fi
  [ "$CGEL_DRY_RUN" = 1 ] || mkdir -p "$BACKUP_DIR" 2>/dev/null || true
  local zipped=1
  if [ "${#BACKUP_ITEMS[@]}" -gt 0 ]; then
    (cd "$ROOT" && cgel_run zip -r -q -y "$BACKUP_ZIP" "${BACKUP_ITEMS[@]}") || zipped=0
  fi
  if [ "$zipped" = 1 ] && [ "${#PKG_BACKUP_ITEMS[@]}" -gt 0 ]; then
    # 同一個 zip 再加安裝包版的檔案（zip 對已存在的 zip 是新增）
    (cd "$APP_SUPPORT" && cgel_run zip -r -q -y "$BACKUP_ZIP" "${PKG_BACKUP_ITEMS[@]}") || zipped=0
  fi
  if [ "$zipped" = 1 ]; then
    [ "$CGEL_DRY_RUN" = 1 ] && return 0
    if [ -s "$BACKUP_ZIP" ]; then
      BACKUP_DONE=1
      cgel_ok "已備份：${BACKUP_ZIP}（$(cgel_size_of "$BACKUP_ZIP")）"
      return 0
    fi
  fi
  cgel_err "備份失敗。後面移除專案資料夾前會再提醒你。"
}

# ───── 3. 程式圖示 ─────
APPS=()
collect_apps() {
  local c a seen
  APPS=()
  local -a cands=()
  [ "${#M_APPS[@]}" -gt 0 ] && cands+=("${M_APPS[@]}")
  local sys="${CGEL_SYSTEM_APPS_DIR:-/Applications}" user="${CGEL_USER_APPS_DIR:-$HOME/Applications}"
  # 新名稱（Dev／安裝包版）與 2026-12-07 改名前的舊名稱都找；舊名稱的可能是啟動器，也可能是安裝包版
  cands+=("$sys/$CGEL_DEV_APP_NAME.app" "$user/$CGEL_DEV_APP_NAME.app" "$sys/$CGEL_APP_NAME.app" "$user/$CGEL_APP_NAME.app"
          "$sys/Cycle God's Eye (Dev).app" "$user/Cycle God's Eye (Dev).app" "$sys/Cycle God's Eye.app" "$user/Cycle God's Eye.app")
  for c in "${cands[@]}"; do
    [ -d "$c" ] || continue
    seen=0
    if [ "${#APPS[@]}" -gt 0 ]; then
      for a in "${APPS[@]}"; do [ "$a" = "$c" ] && seen=1; done
    fi
    [ "$seen" = 1 ] && continue
    if cgel_is_our_app "$c" || is_packaged_app "$c"; then
      APPS+=("$c")
    else
      cgel_warn "$c 不是本程式建立的（識別碼不同），不動它。"
    fi
  done
  return 0
}

step_app() {
  header 3 '移除程式圖示'
  collect_apps
  if [ "${#APPS[@]}" -eq 0 ]; then
    cgel_ok "找不到「${CGEL_DEV_APP_NAME}.app」或「${CGEL_APP_NAME}.app」，略過"
    return 0
  fi
  cgel_info "要做什麼：把程式圖示移到垃圾桶："
  local a ok=1
  for a in "${APPS[@]}"; do
    show_path "$a"
    if is_packaged_app "$a"; then
      cgel_info "      ↑ 安裝包版（.dmg 裝的，程式本體；設定與資料在第 4 步）"
    else
      cgel_info "      ↑ 啟動器（安裝精靈建的，點兩下執行專案資料夾裡的程式）"
    fi
  done
  if ! ask_do; then
    for a in "${APPS[@]}"; do kept "程式圖示 $a"; done
    return 0
  fi
  for a in "${APPS[@]}"; do
    if cgel_trash "$a"; then
      [ "$CGEL_DRY_RUN" = 1 ] || removed "程式圖示 $a"
    else
      ok=0
      cgel_err "移不走 ${a}，可以自己在 Finder 把它拖到垃圾桶。"
      kept "程式圖示 ${a}（移除失敗）"
    fi
  done
  [ "$ok" = 1 ]
}

# ───── 4. 桌面程式的使用者資料 ─────
# Electron 的 userData＝~/Library/Application Support/<app 名稱>，logs＝~/Library/Logs/<app 名稱>
# （https://www.electronjs.org/docs/latest/api/app#appgetpathname）；Chromium 快取與 macOS 的偏好設定、視窗狀態用 bundle id。
USER_DATA=()
collect_user_data() {
  local p id name
  USER_DATA=()
  local -a cands=()
  for name in "$ELECTRON_NAME" "$DEV_ELECTRON_NAME" "${LEGACY_ELECTRON_NAMES[@]}"; do
    cands+=(
      "$APP_SUPPORT/$name"
      "$HOME/Library/Caches/$name"
      "$HOME/Library/Logs/$name"
    )
  done
  for id in "$DESKTOP_BUNDLE_ID" "$DEV_DESKTOP_BUNDLE_ID" "${LEGACY_DESKTOP_BUNDLE_IDS[@]}" "$CGEL_APP_BUNDLE_ID" $CGEL_LEGACY_APP_BUNDLE_IDS; do
    cands+=(
      "$HOME/Library/Caches/$id"
      "$HOME/Library/HTTPStorages/$id"
      "$HOME/Library/Preferences/$id.plist"
      "$HOME/Library/Saved Application State/$id.savedState"
    )
  done
  for p in "${cands[@]}"; do
    [ -e "$p" ] && USER_DATA+=("$p")
  done
  return 0
}

step_user_data() {
  header 4 '移除桌面程式的設定與快取'
  collect_user_data
  if [ "${#USER_DATA[@]}" -eq 0 ]; then
    cgel_ok "沒有桌面程式的設定或快取，略過"
    return 0
  fi
  local p ok=1 has_pkg=0
  if [ -f "$PKG_DATA/.env" ] || [ -d "$PKG_DATA/data" ]; then has_pkg=1; fi
  if [ "$has_pkg" = 1 ]; then
    cgel_info "要做什麼：把桌面程式自己存的視窗位置、登入狀態、快取與紀錄，以及安裝包版的設定與資料移到垃圾桶："
  else
    cgel_info "要做什麼：把桌面程式自己存的視窗位置、登入狀態、快取與紀錄移到垃圾桶（活動資料不在這裡）："
  fi
  for p in "${USER_DATA[@]}"; do
    show_path "$p"
    if [ "$p" = "$PKG_DATA" ] && [ "$has_pkg" = 1 ]; then
      [ -f "$PKG_DATA/.env" ] && cgel_info "      ↑ 裡面有安裝包版的設定檔 .env（主辦人密碼與 API 金鑰）"
      [ -d "$PKG_DATA/data" ] && cgel_info "      ↑ 裡面有安裝包版的 data/：活動資料（*.sqlite）、紀錄檔（logs）、台灣路網（brouter）"
    fi
  done
  if [ "$has_pkg" = 1 ] && [ "$BACKUP_DONE" != 1 ] && [ "$CGEL_DRY_RUN" != 1 ]; then
    collect_backup_items
    [ "${#PKG_BACKUP_ITEMS[@]}" -gt 0 ] && cgel_warn "你沒有備份資料：安裝包版的主辦人密碼、金鑰、活動與路線會跟著一起進垃圾桶。"
  fi
  if ! ask_do; then
    kept "桌面程式的設定與快取（~/Library 底下）"
    return 0
  fi
  for p in "${USER_DATA[@]}"; do
    if cgel_trash "$p"; then
      [ "$CGEL_DRY_RUN" = 1 ] || removed "$p"
    else
      ok=0
      kept "${p}（移除失敗）"
    fi
  done
  [ "$ok" = 1 ]
}

# ───── 5. Homebrew 套件 ─────
pkg_desc() {
  case "$1" in
    node) echo 'Node.js（執行伺服器用）' ;;
    openjdk@21) echo 'Java 21（路線規劃引擎用）' ;;
    osmium-tool) echo 'osmium（產生本機 OSM 資料用）' ;;
    tailscale-app) echo 'Tailscale App（對外網址用）' ;;
    *) echo "$1" ;;
  esac
}

# 移除一個 formula／cask：remove_pkg formula|cask <名稱>
remove_pkg() {
  local kind="$1" name="$2" flag=''
  [ "$kind" = cask ] && flag='--cask'
  printf '\n  %s%s%s（%s）\n' "$CGEL_B" "$name" "$CGEL_0" "$(pkg_desc "$name")"
  if [ -x "$BREW" ] && ! cgel_brew_has "$BREW" "$name" "$kind"; then
    cgel_ok "已經不在了"
    return 0
  fi
  cgel_info "安裝精靈當初裝了它。別的程式可能也在用，所以預設保留。"
  [ "$name" = tailscale-app ] && cgel_info "移除 App 不會刪你的 Tailscale 帳號。"
  preview_if_yes "$(cgel_format_cmd "$BREW" uninstall ${flag:+"$flag"} "$name")"
  if ask_optin && cgel_run "$BREW" uninstall ${flag:+"$flag"} "$name"; then
    [ "$CGEL_DRY_RUN" = 1 ] || removed "brew 套件 $name"
  else
    kept "brew 套件 ${name}（要移除可以自己執行：brew uninstall ${flag:+$flag }${name}）"
  fi
}

step_brew_pkgs() {
  header 5 '本程式用 Homebrew 裝的工具'
  local n
  if [ "$HAS_MANIFEST" != 1 ]; then
    cgel_info "找不到安裝紀錄（${CGEL_MANIFEST}），可能是舊版安裝精靈裝的，不知道哪些是本程式裝的，一律保留。"
    if [ -n "$BREW" ]; then
      for n in node openjdk@21 osmium-tool; do
        cgel_brew_has "$BREW" "$n" && kept "brew 套件 ${n}（不確定是誰裝的；不需要的話可以自己執行：brew uninstall ${n}）"
      done
      cgel_brew_has "$BREW" tailscale-app cask &&
        kept "Tailscale App（不確定是誰裝的；不需要的話可以自己執行：brew uninstall --cask tailscale-app）"
    fi
    return 0
  fi
  if [ "${#M_FORMULAS[@]}" -eq 0 ] && [ "${#M_CASKS[@]}" -eq 0 ]; then
    cgel_ok "安裝精靈沒有用 Homebrew 裝任何東西（原本就有），略過"
    return 0
  fi
  if [ -z "$BREW" ]; then
    if [ "$CGEL_DRY_RUN" = 1 ]; then
      BREW=brew
    else
      cgel_ok "Homebrew 已經不在了，略過"
      return 0
    fi
  fi
  [ "${#M_FORMULAS[@]}" -gt 0 ] && for n in "${M_FORMULAS[@]}"; do remove_pkg formula "$n"; done
  [ "${#M_CASKS[@]}" -gt 0 ] && for n in "${M_CASKS[@]}"; do remove_pkg cask "$n"; done
  return 0
}

# ───── 6. Homebrew 本身 ─────
step_homebrew() {
  header 6 'Homebrew 本身'
  if [ -z "$M_HOMEBREW" ]; then
    if [ "$HAS_MANIFEST" = 1 ]; then
      cgel_ok "Homebrew 不是本程式裝的，保留"
    else
      cgel_ok "沒有安裝紀錄，Homebrew 保留"
    fi
    [ -n "$BREW" ] && kept "Homebrew（${BREW}）"
    return 0
  fi
  if [ -z "$BREW" ] && [ "$CGEL_DRY_RUN" != 1 ]; then
    cgel_ok "Homebrew 已經不在了"
    remove_zprofile_lines
    return 0
  fi
  local official='/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/uninstall.sh)"'
  cgel_info "安裝精靈當初裝了 Homebrew（${M_HOMEBREW}）。"
  cgel_warn "移除 Homebrew 會連同所有用 Homebrew 裝的東西一起移除，包括別的程式需要、或你自己後來裝的。"
  cgel_info "會執行 Homebrew 官方的移除指令（會問你 Mac 登入密碼）："
  cgel_info "  $official"
  if [ "${#M_ZPROFILE[@]}" -gt 0 ]; then
    cgel_info "並從 ~/.zprofile 刪掉安裝時加的那一行（其他行不動，刪之前先備份）："
    local l
    for l in "${M_ZPROFILE[@]}"; do cgel_info "  $l"; done
  fi
  preview_if_yes "$official"
  if [ "${#M_ZPROFILE[@]}" -gt 0 ]; then
    for l in "${M_ZPROFILE[@]}"; do preview_if_yes "從 ~/.zprofile 刪掉這一行（先備份成 ~/.zprofile.cgel-backup-<時間>）：$l"; done
  fi
  if ! ask_optin; then
    kept "Homebrew（${M_HOMEBREW}；要移除可以自己執行：${official}）"
    return 0
  fi
  if ! CGEL_RUN_DISPLAY="$official" cgel_run_tty /bin/bash -c "$official"; then
    cgel_err "Homebrew 官方移除指令沒有成功，~/.zprofile 不動。"
    kept "Homebrew（移除失敗）"
    return 1
  fi
  if [ "$CGEL_DRY_RUN" != 1 ]; then
    if cgel_find_brew >/dev/null; then
      cgel_warn "Homebrew 好像還在（$(cgel_find_brew)），~/.zprofile 不動。"
      kept "Homebrew（移除後還在）"
      return 1
    fi
    removed "Homebrew（${M_HOMEBREW}）"
  fi
  remove_zprofile_lines
}

remove_zprofile_lines() {
  local l backup zp="$HOME/.zprofile"
  [ "${#M_ZPROFILE[@]}" -gt 0 ] || return 0
  for l in "${M_ZPROFILE[@]}"; do
    if [ "$CGEL_DRY_RUN" = 1 ]; then
      printf '  %s[預覽] 會從 ~/.zprofile 刪掉這一行（先備份成 ~/.zprofile.cgel-backup-<時間>）：%s%s\n' "$CGEL_C" "$l" "$CGEL_0"
      continue
    fi
    if backup="$(cgel_remove_line_from_file "$zp" "$l")"; then
      cgel_ok "已從 ~/.zprofile 刪掉那一行（原檔備份在 ${backup}）"
      removed "~/.zprofile 裡的 Homebrew 設定那一行（備份：${backup}）"
    else
      cgel_info "~/.zprofile 裡已經沒有那一行"
    fi
  done
}

# ───── 7. 專案資料夾 ─────
step_project() {
  header 7 '專案資料夾'
  # 2026-12-07 改名前裝的專案資料夾裡是舊名稱 cycle-god-eye-live，也認得
  if [ ! -f "$ROOT/package.json" ] || ! grep -q '"name": "cycle-eagle-eye"\|"name": "cycle-god-eye-live"' "$ROOT/package.json" ||
    [ "$ROOT" = "$HOME" ] || [ "$ROOT" = / ]; then
    cgel_err "$ROOT 看起來不是本程式的專案資料夾，不動它。"
    kept "專案資料夾 $ROOT"
    return 1
  fi
  cgel_info "要做什麼：把整個專案資料夾移到垃圾桶（程式、下載的套件與路網、活動資料都在裡面）："
  show_path "$ROOT"
  case "$ROOT" in
    /Volumes/*) cgel_info "（在外接硬碟上，會移到那顆硬碟自己的垃圾桶；硬碟要接著才看得到。）" ;;
  esac
  cgel_info "清空垃圾桶之前都可以從垃圾桶「放回原處」。"
  if [ "$BACKUP_DONE" != 1 ] && [ "$CGEL_DRY_RUN" != 1 ]; then
    collect_backup_items
    [ "${#BACKUP_ITEMS[@]}" -gt 0 ] && cgel_warn "你沒有備份資料：主辦人密碼、金鑰、活動與路線都會跟著專案資料夾一起進垃圾桶。"
  fi
  if ! ask_do; then
    kept "專案資料夾 $ROOT"
    return 0
  fi
  if cgel_trash "$ROOT"; then
    if [ "$CGEL_DRY_RUN" != 1 ]; then
      if [ -e "$ROOT" ]; then
        cgel_err "專案資料夾還在：$ROOT"
        kept "專案資料夾 ${ROOT}（移除失敗）"
        return 1
      fi
      removed "專案資料夾 ${ROOT}（在垃圾桶）"
    fi
    return 0
  fi
  cgel_err "移不走專案資料夾，可以自己在 Finder 把它拖到垃圾桶：$ROOT"
  kept "專案資料夾 ${ROOT}（移除失敗）"
  return 1
}

# ───── 結尾 ─────
finish() {
  local r
  printf '\n%s結果%s\n' "$CGEL_B" "$CGEL_0"
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    cgel_say '（預覽模式：以上什麼都沒有刪，也沒有備份。）'
  fi
  if [ "${#REMOVED[@]}" -gt 0 ]; then
    cgel_say '已移除（在垃圾桶的可以放回）：'
    for r in "${REMOVED[@]}"; do cgel_info "✓ $r"; done
  fi
  if [ "${#KEPT[@]}" -gt 0 ]; then
    cgel_say '保留：'
    for r in "${KEPT[@]}"; do cgel_info "– $r"; done
  fi
  [ "$BACKUP_DONE" = 1 ] && cgel_say "備份：$BACKUP_ZIP"
  cgel_say ''
  cgel_say '還要你自己到網站上處理的：'
  cgel_info '• Tailscale：到 https://login.tailscale.com/admin/machines 移除這台 Mac；不用 Tailscale 了可以在 Settings 刪帳號'
  cgel_info '• API 金鑰（.env 裡有填的才需要）：Google Maps（Google Cloud Console）、Cesium ion、氣象署 CWA、TDX、Strava（https://www.strava.com/settings/api）'
  cgel_info '  不再使用就到各網站刪除或停用金鑰，避免外流被盜用'
  cgel_info "紀錄檔：$CGEL_LOG"
}

# ───── 主流程 ─────
cgel_log "════ 移除精靈開始（$(date '+%Y-%m-%d %H:%M:%S')，dry-run=${CGEL_DRY_RUN}，專案=${ROOT}，安裝紀錄=${HAS_MANIFEST}）"
cgel_say "${CGEL_B}CycleEagleEye 移除精靈（Mac）${CGEL_0}"
[ "$CGEL_DRY_RUN" = 1 ] && cgel_say "${CGEL_Y}預覽模式：只列出會做什麼、會刪哪些路徑，什麼都不會刪。${CGEL_0}"
cgel_say "專案資料夾：$ROOT"
if [ "$HAS_MANIFEST" = 1 ]; then
  cgel_say "安裝紀錄：${CGEL_MANIFEST}（只移除紀錄上是本程式裝的東西）"
else
  cgel_say '沒有安裝紀錄（舊版安裝精靈裝的）：Homebrew、Node、Java、Tailscale 等系統工具一律保留。'
fi
cgel_say '每一步都會先說明要做什麼、會刪哪些路徑，再問你。刪除都是移到垃圾桶，不會直接消失。'

check_running
step_funnel || true
step_backup || true
step_app || true
step_user_data || true
step_brew_pkgs || true
step_homebrew || true
step_project || true
finish
