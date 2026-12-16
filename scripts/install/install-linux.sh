#!/bin/bash
# CycleEagleEye 安裝精靈（Linux：Ubuntu／Debian，也給 Windows 的 WSL2 Ubuntu 用）。
#
# ⚠ 尚未在實機測試。流程與 Mac 版相同，指令依各官方文件撰寫；遇到問題請回報。
#
#   bash scripts/install/install-linux.sh              # 一步一步安裝
#   bash scripts/install/install-linux.sh --dry-run    # 預覽：只檢查並印出會執行的指令
#   bash scripts/install/install-linux.sh --dry-run --assume-missing   # 預覽全新電腦的完整流程
#   bash scripts/install/install-linux.sh --yes        # 不問，全部用預設（選用的本機 OSM 會跳過）
#
# 環境變數（測試用）：
#   CGEL_DESKTOP_DIR   .desktop 捷徑放哪裡（預設 ~/.local/share/applications）
#   CGEL_INSTALL_LOG   log 位置（預設 data/logs/install.log）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

for arg in "$@"; do
  case "$arg" in
    --dry-run) CGEL_DRY_RUN=1 ;;
    --yes | -y) CGEL_ASSUME_YES=1 ;;
    --assume-missing) CGEL_ASSUME_MISSING=1 ;;
    -h | --help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "不認得的參數：${arg}（用 --help 看說明）" >&2; exit 2 ;;
  esac
done
if [ "$CGEL_ASSUME_MISSING" = 1 ] && [ "$CGEL_DRY_RUN" != 1 ]; then
  echo "--assume-missing 只能和 --dry-run 一起用（避免重裝已經裝好的東西）" >&2
  exit 2
fi

CGEL_LOG="${CGEL_INSTALL_LOG:-$ROOT/data/logs/install.log}"
mkdir -p "$(dirname "$CGEL_LOG")"
DESKTOP_DIR="${CGEL_DESKTOP_DIR:-$HOME/.local/share/applications}"
DESKTOP_FILE="$DESKTOP_DIR/cycle-gods-eye.desktop"
LAUNCH_DIR="$HOME/.local/share/cycle-gods-eye"
LAUNCH_SCRIPT="$LAUNCH_DIR/launch.sh"
CGEL_STEP_TOTAL=11
SUDO='sudo'
[ "$(id -u)" = 0 ] && SUDO=''
DL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cgel-install.XXXXXX")"
trap 'rm -rf "$DL_DIR"' EXIT

cd "$ROOT"

# 以 sudo 執行（已經是 root 就直接執行）
as_root() {
  if [ -n "$SUDO" ]; then cgel_run sudo "$@"; else cgel_run "$@"; fi
}

# 官方安裝腳本：先下載、顯示開頭與 SHA-256，問過再執行（spec：先顯示再執行）
show_then_run_script() {
  local url="$1" file="$2"
  shift 2
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    cgel_run curl -fsSL "$url" -o "$DL_DIR/$file"
    cgel_info "（實際執行時會先顯示腳本開頭與 SHA-256，問過才執行）"
    cgel_run "$@" "$DL_DIR/$file"
    return 0
  fi
  cgel_run curl -fsSL "$url" -o "$DL_DIR/$file" || return 1
  cgel_info "下載好的官方腳本：${url}（$(wc -l <"$DL_DIR/$file" | tr -d ' ') 行）"
  cgel_info "SHA-256：$(sha256sum "$DL_DIR/$file" 2>/dev/null | awk '{print $1}')"
  cgel_info "開頭 25 行："
  sed -n '1,25p' "$DL_DIR/$file" | sed 's/^/      │ /'
  printf '  %s要執行這個腳本嗎？按 Enter 執行，輸入 v 用 less 看全文，s 不執行：%s' "$CGEL_B" "$CGEL_0"
  cgel_read ''
  if [ "$CGEL_ANSWER" = v ]; then
    less "$DL_DIR/$file" </dev/tty >/dev/tty || true
    printf '  %s要執行嗎？按 Enter 執行，s 不執行：%s' "$CGEL_B" "$CGEL_0"
    cgel_read ''
  fi
  [ "$CGEL_ANSWER" = s ] && { cgel_info "沒有執行。"; return 1; }
  cgel_run "$@" "$DL_DIR/$file"
}

# ───── 1. 系統檢查 ─────
step_system() {
  printf '\n%s[1/%s] 檢查這台電腦%s\n' "$CGEL_B" "$CGEL_STEP_TOTAL" "$CGEL_0"
  cgel_log "── 步驟 1：檢查這台電腦"
  local problems=0 name free
  cgel_warn "Linux 版安裝精靈尚未在實機測試，遇到問題請回報（附上 ${CGEL_LOG}）。"
  if [ "$(uname -s)" != Linux ]; then
    cgel_warn "這台不是 Linux（$(uname -s)）。Mac 請改用「安裝-Mac.command」。"
    problems=1
  elif cgel_is_debian_like; then
    name="$(cgel_os_release_field PRETTY_NAME || echo Linux)"
    cgel_ok "${name}（apt）"
  else
    cgel_warn "這個安裝精靈只支援 Ubuntu／Debian 系（apt）。其他發行版請參考 README 的「進階：手動安裝」。"
    problems=1
  fi
  if cgel_is_wsl; then
    cgel_ok "在 Windows 的 WSL 裡執行"
    cgel_info "桌面程式需要 WSLg（Windows 11 或新版 WSL 內建）才能顯示視窗；沒有的話可以改用 npm start。"
  fi
  cgel_ok "CPU：$(uname -m)"
  free="$(cgel_disk_free_gb "$ROOT")"
  if cgel_disk_enough "$free"; then
    cgel_ok "磁碟剩餘 ${free:-?} GB（全部裝完約需 ${CGEL_DISK_MIN_GB} GB）"
  else
    cgel_warn "磁碟只剩 ${free} GB，全部裝完約需 ${CGEL_DISK_MIN_GB} GB。"
    problems=1
  fi
  cgel_ok "專案資料夾：$ROOT"
  if [ "$problems" = 1 ]; then
    printf '  %s還是要繼續嗎？按 Enter 繼續，q 結束：%s' "$CGEL_B" "$CGEL_0"
    cgel_read ''
    [ "$CGEL_ANSWER" = q ] && cgel_quit
    CGEL_RESULTS+=("! 系統檢查（有警告）")
  else
    CGEL_RESULTS+=("✓ 系統檢查")
  fi
}

# ───── 2. 基本工具 ─────
BASE_TOOLS='curl unzip git'
check_base() {
  local t
  for t in $BASE_TOOLS; do command -v "$t" >/dev/null 2>&1 || return 1; done
  CGEL_CHECK_DETAIL="$BASE_TOOLS"
}
explain_base() {
  cgel_info "要做什麼：用 apt 安裝基本工具（curl、unzip、git、ca-certificates），下載與更新需要。"
  cgel_info "會要你輸入這台電腦的密碼（sudo）。大概多久、多大：1 分鐘內，幾 MB。"
}
install_base() {
  as_root apt-get update || return 1
  as_root apt-get install -y curl unzip git ca-certificates
}

# ───── 3. Node.js 24 ─────
check_node() {
  local out
  out="$(cgel_check_node)" || return 1
  CGEL_CHECK_DETAIL="Node ${out##* }"
}
explain_node() {
  local out status=0
  out="$(cgel_check_node)" || status=$?
  [ "$status" = 1 ] && cgel_info "已經有 Node（${out}），但版本太舊；需要 ${CGEL_NODE_MIN_MAJOR} 以上。"
  cgel_info "要做什麼：用 NodeSource 的官方套件庫安裝 Node.js 24（Ubuntu 內建的版本太舊）："
  cgel_info "  curl -fsSL https://deb.nodesource.com/setup_24.x -o nodesource_setup.sh"
  cgel_info "  sudo -E bash nodesource_setup.sh"
  cgel_info "  sudo apt-get install -y nodejs"
  cgel_info "大概多久、多大：1–3 分鐘，約 100–200 MB（約略）。"
}
install_node() {
  if [ -n "$SUDO" ]; then
    show_then_run_script https://deb.nodesource.com/setup_24.x nodesource_setup.sh sudo -E bash || return 1
  else
    show_then_run_script https://deb.nodesource.com/setup_24.x nodesource_setup.sh bash || return 1
  fi
  as_root apt-get install -y nodejs || return 1
  hash -r
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_check_node >/dev/null
}

# ───── 4. Java 21 ─────
check_java() {
  local out
  out="$(cgel_find_java)" || return 1
  CGEL_CHECK_DETAIL="Java ${out##* }（${out% *}）"
}
explain_java() {
  cgel_info "要做什麼：安裝 Java 21 執行環境（路線規劃引擎 BRouter 需要）：apt-get install openjdk-21-jre-headless"
  cgel_info "大概多久、多大：1–3 分鐘，約 200 MB（約略）。"
}
install_java() {
  as_root apt-get install -y openjdk-21-jre-headless || return 1
  hash -r
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_find_java >/dev/null
}

# ───── 5. Tailscale ─────
check_tailscale() {
  command -v tailscale >/dev/null 2>&1 || return 1
  CGEL_CHECK_DETAIL="Tailscale $(tailscale version 2>/dev/null | head -n 1)"
}
explain_tailscale() {
  cgel_info "要做什麼：安裝 Tailscale，讓外面的車友與親友用 https 網址連進來（Tailscale Funnel）。"
  cgel_info "用 Tailscale 官方安裝腳本（會先顯示內容再問你要不要執行）："
  cgel_info "  curl -fsSL https://tailscale.com/install.sh | sh"
  cgel_info "裝完執行 sudo tailscale up 登入（會給你一個網址，用瀏覽器打開登入）。"
  cgel_info "大概多久、多大：1–2 分鐘，約 50 MB（約略）。"
}
install_tailscale() {
  show_then_run_script https://tailscale.com/install.sh tailscale-install.sh sh || return 1
  cgel_info ""
  cgel_info "下一步請你自己做（只要一次）：執行 sudo tailscale up，用瀏覽器打開它給的網址登入。"
  cgel_info "（Linux 上切換 Funnel 可能需要 sudo；儀表板的一鍵開關在 Linux 尚未測試。）"
  return 0
}

# ───── 6. npm 套件與 Electron ─────
check_deps() {
  cgel_deps_ready "$ROOT" || return 1
  CGEL_CHECK_DETAIL="套件與桌面程式元件都已安裝"
}
explain_deps() {
  cgel_info "要做什麼：下載本程式用到的套件（npm ci）與桌面程式元件 Electron。"
  cgel_info "大概多久、多大：3–10 分鐘，約 750 MB（Mac 實測；Linux 約略相同）。"
}
install_deps() {
  if [ "$CGEL_DRY_RUN" != 1 ] && ! command -v npm >/dev/null 2>&1; then
    cgel_err "找不到 npm（Node 還沒裝好，請先完成第 3 步）。"
    return 1
  fi
  cgel_run npm ci || return 1
  cgel_run node node_modules/electron/install.js || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_deps_ready "$ROOT"
}

# ───── 7. BRouter ─────
check_brouter() {
  cgel_brouter_ready "$ROOT" || return 1
  CGEL_CHECK_DETAIL="BRouter $(cat "$ROOT/data/brouter/VERSION" 2>/dev/null || echo '?')＋台灣路網"
}
explain_brouter() {
  cgel_info "要做什麼：下載路線規劃引擎 BRouter 與台灣路網（npm run brouter:setup），只在本機執行。"
  cgel_info "大概多久、多大：1–5 分鐘，約 70 MB。"
}
install_brouter() {
  cgel_run npm run brouter:setup || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_brouter_ready "$ROOT"
}

# ───── 8. （選）本機 OSM ─────
check_osm() {
  cgel_osm_ready "$ROOT" || return 1
  CGEL_CHECK_DETAIL="data/osm/taiwan.sqlite"
}
explain_osm() {
  cgel_info "（選用，預設跳過）建立本機台灣 OpenStreetMap 資料庫，紀念影片的 3D 地圖改在本機查詢，長路線也取得齊。"
  cgel_info "會執行：apt-get install osmium-tool，再 npm run osm:setup。"
  cgel_info "大概多久、多大：5–15 分鐘，約 730 MB。"
}
install_osm() {
  if [ "$CGEL_DRY_RUN" = 1 ] || ! command -v osmium >/dev/null 2>&1; then
    as_root apt-get install -y osmium-tool || return 1
  fi
  cgel_run npm run osm:setup || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_osm_ready "$ROOT"
}

# ───── 9. 建置網頁 ─────
check_build() {
  cgel_web_fresh "$ROOT" || return 1
  CGEL_CHECK_DETAIL="apps/web/dist 是最新的"
}
explain_build() {
  cgel_info "要做什麼：建置網頁（npm run build）。大概多久、多大：1–2 分鐘，約 15 MB。"
}
install_build() {
  cgel_run npm run build || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || [ -f "$ROOT/apps/web/dist/index.html" ]
}

# ───── 10. 桌面捷徑 ─────
check_desktop() {
  [ -f "$DESKTOP_FILE" ] && [ -x "$LAUNCH_SCRIPT" ] || return 1
  grep -qxF "cd $(cgel_shell_quote "$ROOT") || exit 1" "$LAUNCH_SCRIPT" || return 1
  CGEL_CHECK_DETAIL="$DESKTOP_FILE"
}
explain_desktop() {
  cgel_info "要做什麼：在應用程式選單建立「${CGEL_APP_NAME}」捷徑（${DESKTOP_FILE}），點開就啟動伺服器並打開主辦人儀表板。"
  cgel_info "啟動腳本：${LAUNCH_SCRIPT}（只負責 cd 到專案資料夾並執行 npm run app）"
}
write_desktop_files() {
  mkdir -p "$LAUNCH_DIR" "$DESKTOP_DIR"
  {
    echo '#!/bin/bash'
    echo "# CycleEagleEye 啟動腳本：由 scripts/install/install-linux.sh 產生。"
    echo "cd $(cgel_shell_quote "$ROOT") || exit 1"
    echo 'mkdir -p data/logs'
    echo 'exec npm run app >>data/logs/desktop-launcher.log 2>&1'
  } >"$LAUNCH_SCRIPT"
  chmod 755 "$LAUNCH_SCRIPT"
  cgel_desktop_entry "$LAUNCH_SCRIPT" "$ROOT/assets/app-icon/icon-1024.png" >"$DESKTOP_FILE"
  chmod 755 "$DESKTOP_FILE"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
}
install_desktop() {
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    cgel_info "${CGEL_C}[預覽] 會寫入：${LAUNCH_SCRIPT}、${DESKTOP_FILE}${CGEL_0}"
    return 0
  fi
  write_desktop_files
  check_desktop
}

# ───── 11. 完成 ─────
step_finish() {
  printf '\n%s[11/%s] 完成%s\n' "$CGEL_B" "$CGEL_STEP_TOTAL" "$CGEL_0"
  cgel_log "── 步驟 11：完成"
  cgel_say ''
  cgel_say '這次的結果：'
  cgel_print_results
  cgel_say ''
  cgel_say "${CGEL_B}接下來：${CGEL_0}"
  cgel_info "1. 從應用程式選單打開「${CGEL_APP_NAME}」（或在專案資料夾執行 npm run app；沒有桌面環境就用 npm start）"
  cgel_info "2. 第一次會進設定精靈：設定主辦人密碼與需要的金鑰"
  cgel_info "3. sudo tailscale up 登入後，在儀表板打開「對外網址」"
  cgel_info "紀錄檔：$CGEL_LOG"
  [ "$CGEL_DRY_RUN" = 1 ] && { cgel_say ''; cgel_say '（預覽模式：以上沒有安裝任何東西。）'; }
  return 0
}

cgel_log "════ Linux 安裝精靈開始（dry-run=${CGEL_DRY_RUN}，assume-missing=${CGEL_ASSUME_MISSING}）"
cgel_say "${CGEL_B}CycleEagleEye 安裝精靈（Linux，尚未在實機測試）${CGEL_0}"
[ "$CGEL_DRY_RUN" = 1 ] && cgel_say "${CGEL_Y}預覽模式：只檢查並列出會執行的指令，不會安裝任何東西。${CGEL_0}"
[ "$CGEL_ASSUME_MISSING" = 1 ] && cgel_say "${CGEL_Y}（假設全部都還沒安裝，用來看完整流程）${CGEL_0}"
cgel_say '每一步都會先說明要做什麼，再問你要不要繼續。已經裝好的會自動略過（顯示 ✓）。'

step_system
cgel_step 2 '基本工具（apt）' explain_base check_base install_base
cgel_step 3 "Node.js ${CGEL_NODE_MIN_MAJOR} 以上" explain_node check_node install_node
cgel_step 4 'Java 21（路線規劃用）' explain_java check_java install_java
cgel_step 5 'Tailscale（對外網址）' explain_tailscale check_tailscale install_tailscale
cgel_step 6 '程式套件（npm）與桌面程式元件' explain_deps check_deps install_deps
cgel_step 7 'BRouter 路線規劃引擎與台灣路網' explain_brouter check_brouter install_brouter
cgel_step 8 '（選用）本機台灣 OSM 資料' explain_osm check_osm install_osm optional
cgel_step 9 '建置網頁' explain_build check_build install_build
cgel_step 10 "建立「${CGEL_APP_NAME}」桌面捷徑" explain_desktop check_desktop install_desktop
step_finish
cgel_log "════ Linux 安裝精靈結束"
