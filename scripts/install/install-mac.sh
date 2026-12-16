#!/bin/bash
# CycleEagleEye 安裝精靈（macOS）。
# 一般人從 Finder 點兩下 repo 根目錄的「安裝-Mac.command」就會執行這個檔。
#
#   bash scripts/install/install-mac.sh              # 一步一步安裝（每步都會先說明再問）
#   bash scripts/install/install-mac.sh --dry-run    # 預覽：只檢查並印出會執行的指令，不安裝任何東西
#   bash scripts/install/install-mac.sh --dry-run --assume-missing   # 預覽「什麼都還沒裝」時的完整流程
#   bash scripts/install/install-mac.sh --yes        # 不問，全部用預設（選用的本機 OSM 會跳過）
#
# 環境變數（測試用）：
#   CGEL_APP_DIR           .app 放哪裡（預設 /Applications；不可寫入時 ~/Applications）
#   CGEL_INSTALL_LOG       log 位置（預設 data/logs/install.log）
#   CGEL_INSTALL_MANIFEST  安裝紀錄位置（預設 data/install-manifest.txt，移除-Mac.command 會讀）
#
# 可以重複執行：已完成的步驟會自動略過並顯示 ✓。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

usage() {
  sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) CGEL_DRY_RUN=1 ;;
    --yes | -y) CGEL_ASSUME_YES=1 ;;
    --assume-missing) CGEL_ASSUME_MISSING=1 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "不認得的參數：${arg}（用 --help 看說明）" >&2; exit 2 ;;
  esac
done
if [ "$CGEL_ASSUME_MISSING" = 1 ] && [ "$CGEL_DRY_RUN" != 1 ]; then
  echo "--assume-missing 只能和 --dry-run 一起用（避免重裝已經裝好的東西）" >&2
  exit 2
fi

CGEL_LOG="${CGEL_INSTALL_LOG:-$ROOT/data/logs/install.log}"
mkdir -p "$(dirname "$CGEL_LOG")"
CGEL_MANIFEST="${CGEL_INSTALL_MANIFEST:-$ROOT/data/install-manifest.txt}"
APP_DIR="${CGEL_APP_DIR:-$(cgel_pick_app_dir)}"
APP_PATH="$APP_DIR/$CGEL_DEV_APP_NAME.app"
CGEL_STEP_TOTAL=11
ARCH="$(uname -m)"
BREW_PREFIX="$(cgel_brew_prefix_for_arch "$ARCH")"
BREW=''

cd "$ROOT"

# 目前這個終端機也要找得到 Homebrew 裝的東西（Finder 打開的終端機 PATH 不一定有）
load_brew_env() {
  BREW="$(cgel_find_brew || true)"
  if [ -n "$BREW" ]; then
    eval "$("$BREW" shellenv)"
    hash -r
  fi
}

need_brew() {
  [ -n "$BREW" ] && return 0
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    cgel_info "（預覽：Homebrew 還沒裝，假設第 2 步會裝在 ${BREW_PREFIX}）"
    BREW="$BREW_PREFIX/bin/brew"
    return 0
  fi
  cgel_err "這一步需要 Homebrew，但還沒有安裝（第 2 步被跳過或失敗）。"
  cgel_info "請結束後重新執行安裝精靈，在第 2 步安裝 Homebrew。"
  return 1
}

# ───── 1. 系統檢查 ─────
step_system() {
  printf '\n%s[1/%s] 檢查這台 Mac%s\n' "$CGEL_B" "$CGEL_STEP_TOTAL" "$CGEL_0"
  cgel_log "── 步驟 1：檢查這台 Mac"
  local ver free problems=0 translated
  ver="$(sw_vers -productVersion 2>/dev/null || echo '?')"
  if cgel_macos_supported "$ver"; then
    cgel_ok "macOS $ver"
  else
    cgel_warn "macOS ${ver}：Homebrew 官方只支援 macOS 15（Sequoia）以上，舊版可能裝不起來。"
    cgel_info "建議先到「系統設定 → 一般 → 軟體更新」更新 macOS。"
    problems=1
  fi
  case "$ARCH" in
    arm64) cgel_ok "Apple 晶片（arm64），Homebrew 會裝在 /opt/homebrew" ;;
    x86_64)
      translated="$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)"
      if [ "$translated" = 1 ]; then
        cgel_warn "終端機正在用 Rosetta 模擬 Intel 執行。請在 Finder 對「終端機」按右鍵 → 取得資訊 → 取消勾選「使用 Rosetta 打開」，再重新執行。"
        problems=1
      else
        cgel_ok "Intel 晶片（x86_64），Homebrew 會裝在 /usr/local"
      fi
      ;;
    *) cgel_warn "沒看過的晶片類型：$ARCH" ; problems=1 ;;
  esac
  free="$(cgel_disk_free_gb "$ROOT")"
  if cgel_disk_enough "$free"; then
    cgel_ok "磁碟剩餘 ${free:-?} GB（全部裝完約需 ${CGEL_DISK_MIN_GB} GB；選裝本機 OSM 再加約 1 GB）"
  else
    cgel_warn "磁碟只剩 ${free} GB，全部裝完約需 ${CGEL_DISK_MIN_GB} GB，可能會裝到一半失敗。建議先清出空間。"
    problems=1
  fi
  cgel_ok "專案資料夾：$ROOT"
  check_volume || problems=1
  if [ "$problems" = 1 ]; then
    printf '  %s還是要繼續嗎？按 Enter 繼續，q 結束：%s' "$CGEL_B" "$CGEL_0"
    cgel_read ''
    [ "$CGEL_ANSWER" = q ] && cgel_quit
    CGEL_RESULTS+=("! 系統檢查（有警告）")
  else
    CGEL_RESULTS+=("✓ 系統檢查")
  fi
}

# 專案資料夾所在硬碟：exFAT／FAT／NTFS 直接停止；外接硬碟提醒要一直接著。
check_volume() {
  local info fs mp
  info="$(cgel_fs_info "$ROOT" || true)"
  fs="${info%%$'\t'*}"
  mp="${info#*$'\t'}"
  if [ -z "$info" ]; then
    cgel_warn "讀不到專案資料夾所在硬碟的格式，先繼續。"
    return 0
  fi
  if ! cgel_fs_supported "$fs"; then
    cgel_err "專案資料夾在 ${mp}，硬碟格式是 ${fs}。"
    cgel_err "這個格式不支援安裝需要的捷徑檔，請放到內建硬碟或 APFS 格式的外接硬碟。"
    cgel_info "做法：把整個專案資料夾搬到內建硬碟（例如「文件」），或用「磁碟工具程式」把外接硬碟格式化成 APFS（會清空硬碟），"
    cgel_info "      再到新位置點兩下「安裝-Mac.command」。"
    cgel_log "════ 安裝精靈停止：不支援的硬碟格式 ${fs}"
    exit 1
  fi
  if cgel_is_external_path "$mp" || cgel_is_external_path "$ROOT"; then
    cgel_warn "專案資料夾在外接硬碟（${mp}，${fs}）。可以這樣用，但請注意："
    cgel_info "  • 使用時硬碟要接著；活動進行中不要拔"
    cgel_info "  • 建議關掉硬碟休眠（系統設定 → 能源 → 取消「可行時將硬碟置於睡眠狀態」）"
    cgel_info "  • Homebrew、Node、Java 等系統工具與程式圖示仍然裝在內建硬碟"
    return 0
  fi
  cgel_ok "硬碟格式：${fs}"
}

# ───── 2. Homebrew ─────
check_brew() {
  local b
  b="$(cgel_find_brew)" || return 1
  CGEL_CHECK_DETAIL="$("$b" --version 2>/dev/null | head -n 1)（${b}）"
}
explain_brew() {
  cgel_info "要做什麼：安裝 Homebrew（Mac 上最常用的軟體安裝工具），後面的 Node、Java、Tailscale 都靠它安裝。"
  cgel_info "會執行官方網站 brew.sh 上的安裝指令："
  cgel_info "  /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""
  cgel_info "過程中會："
  cgel_info "  • 要你輸入這台 Mac 的登入密碼（輸入時畫面不會顯示任何字，打完按 Enter 就好；帳號要是「管理者」）"
  cgel_info "  • 要你按 Return 確認"
  cgel_info "  • 可能順便下載蘋果的「Command Line Tools」"
  cgel_info "大概多久、多大：5–15 分鐘，約 0.5–1 GB（含 Command Line Tools，視網路而定）。"
}
install_brew() {
  # brew.sh 官方指令原文，交給 bash 執行（$(curl …) 由裡面那層 bash 展開）
  # shellcheck disable=SC2016
  local official='/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
  CGEL_RUN_DISPLAY="$official" cgel_run_tty /bin/bash -c "$official" || return 1
  [ "$CGEL_DRY_RUN" = 1 ] && BREW="$BREW_PREFIX/bin/brew" || load_brew_env
  [ -n "$BREW" ] && cgel_manifest_add homebrew "$BREW_PREFIX"
  # brew.sh 安裝完的「Next steps」：把 brew shellenv 加進 shell 設定，之後開的終端機才找得到 brew
  local line="eval \"\$($BREW_PREFIX/bin/brew shellenv)\""
  if ! grep -qsF "$line" "$HOME/.zprofile" "$HOME/.zshrc"; then
    cgel_info "把 Homebrew 加到終端機設定（~/.zprofile），之後開新的終端機也能用 brew："
    # shellcheck disable=SC2016
    if cgel_run /bin/bash -c 'printf "\n%s\n" "$1" >> "$HOME/.zprofile"' _ "$line"; then
      cgel_manifest_add zprofile_line "$line"
    fi
  fi
  [ "$CGEL_DRY_RUN" = 1 ] || [ -n "$BREW" ]
}

# ───── 3. Node.js ─────
check_node() {
  local out
  out="$(cgel_check_node)" || return 1
  CGEL_CHECK_DETAIL="Node ${out##* }"
}
explain_node() {
  local out status=0
  out="$(cgel_check_node)" || status=$?
  if [ "$status" = 1 ]; then
    cgel_info "這台 Mac 已經有 Node（${out}），但版本太舊；本程式需要 Node ${CGEL_NODE_MIN_MAJOR} 以上。"
  fi
  cgel_info "要做什麼：安裝 Node.js（執行伺服器與網頁建置用），用 Homebrew：brew install node"
  cgel_info "大概多久、多大：1–3 分鐘，約 100–200 MB（含相依套件，約略）。"
}
install_node() {
  need_brew || return 1
  if [ "$CGEL_DRY_RUN" != 1 ] && "$BREW" list --versions node >/dev/null 2>&1; then
    cgel_run "$BREW" upgrade node || return 1
  else
    cgel_brew_install_tracked "$BREW" formula node || return 1
  fi
  hash -r
  [ "$CGEL_DRY_RUN" = 1 ] && return 0
  local out
  if ! out="$(cgel_check_node "$BREW_PREFIX/bin/node")"; then
    cgel_err "裝完了，但 $BREW_PREFIX/bin/node 的版本還是不對：${out:-找不到}"
    return 1
  fi
  local inpath
  inpath="$(cgel_check_node || true)"
  if [ "${inpath%% *}" != "$BREW_PREFIX/bin/node" ]; then
    cgel_warn "終端機目前優先用的是另一個 Node（${inpath:-無}）。桌面程式會優先用 Homebrew 的 Node，不影響使用。"
  fi
}

# ───── 4. Java 21 ─────
check_java() {
  local out
  out="$(cgel_find_java)" || return 1
  CGEL_CHECK_DETAIL="Java ${out##* }（${out% *}）"
}
explain_java() {
  cgel_info "要做什麼：安裝 Java 21（路線規劃引擎 BRouter 需要）：brew install openjdk@21"
  cgel_info "只給本程式用，不會改系統的 Java 設定（不需要另外執行 Homebrew 提示的 sudo ln 指令）。"
  cgel_info "大概多久、多大：1–3 分鐘，約 330 MB（含相依套件，實測）。"
}
install_java() {
  need_brew || return 1
  cgel_brew_install_tracked "$BREW" formula openjdk@21 || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_find_java >/dev/null
}

# ───── 5. Tailscale ─────
check_tailscale() {
  local app variant
  app="$(cgel_find_tailscale_app)" || return 1
  variant="$(cgel_tailscale_variant "$app")"
  case "$variant" in
    standalone) CGEL_CHECK_DETAIL="Tailscale（Standalone 版，${app}）" ;;
    appstore) CGEL_CHECK_DETAIL="Tailscale（App Store 版，${app}）"
      cgel_warn "你裝的是 App Store 版 Tailscale。官方文件對 App Store 版能不能用 Funnel（對外網址）說法不一；"
      cgel_warn "如果之後打不開對外網址，請改裝官方建議的 Standalone 版（兩個版本不能同時裝）。" ;;
    *) CGEL_CHECK_DETAIL="Tailscale（${app}）" ;;
  esac
}
explain_tailscale() {
  cgel_info "要做什麼：安裝 Tailscale，讓外面的車友與親友用一個 https 網址連到這台 Mac（Tailscale Funnel）。"
  cgel_info "安裝 Tailscale 官方建議的 Standalone 版：brew install --cask tailscale-app"
  cgel_info "（這是 Homebrew 上的官方安裝包，舊名是 tailscale；會要你輸入 Mac 登入密碼。）"
  cgel_info "大概多久、多大：1–2 分鐘，約 75 MB（實測）。"
  cgel_info "裝完要做（安裝精靈會提醒）：打開 Tailscale → 登入（可用 Google 帳號）→ 依畫面允許 VPN 設定。"
}
install_tailscale() {
  need_brew || return 1
  cgel_brew_install_tracked "$BREW" cask tailscale-app || return 1
  cgel_info ""
  cgel_info "下一步請你自己做（只要一次）："
  cgel_info "  1. 打開「應用程式」裡的 Tailscale，選單列會出現 Tailscale 圖示"
  cgel_info "  2. 按「Log in」登入（沒有帳號可以用 Google、Microsoft 或 GitHub 帳號建立）"
  cgel_info "  3. 依畫面允許「系統延伸功能」與「VPN 設定」"
  cgel_info "  對外網址之後在 CycleEagleEye 的儀表板一鍵打開，不用打指令。"
  printf '  %s要現在打開 Tailscale 嗎？輸入 y 打開，Enter 稍後再說：%s' "$CGEL_B" "$CGEL_0"
  cgel_read ''
  if [ "$CGEL_ANSWER" = y ]; then
    cgel_run open -a Tailscale || cgel_warn "打不開 Tailscale，請到「應用程式」資料夾手動打開。"
  fi
  return 0
}

# ───── 6. npm 套件與 Electron ─────
check_deps() {
  cgel_deps_ready "$ROOT" || return 1
  CGEL_CHECK_DETAIL="套件與桌面程式元件都已安裝"
}
explain_deps() {
  cgel_info "要做什麼：下載本程式用到的套件（npm ci）與桌面程式元件 Electron。"
  cgel_info "大概多久、多大：3–10 分鐘，約 750 MB（套件約 490 MB＋Electron 約 260 MB，實測）。"
}
install_deps() {
  if [ "$CGEL_DRY_RUN" != 1 ] && ! command -v npm >/dev/null 2>&1; then
    cgel_err "找不到 npm（Node 還沒裝好，請先完成第 3 步）。"
    return 1
  fi
  cgel_run npm ci || return 1
  # npm 不一定會執行 Electron 的下載腳本；先下載好，第一次開程式才不會等很久
  cgel_run node node_modules/electron/install.js || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || cgel_deps_ready "$ROOT"
}

# ───── 7. BRouter 與台灣路網 ─────
check_brouter() {
  cgel_brouter_ready "$ROOT" || return 1
  CGEL_CHECK_DETAIL="BRouter $(cat "$ROOT/data/brouter/VERSION" 2>/dev/null || echo '?')＋台灣路網"
}
explain_brouter() {
  cgel_info "要做什麼：下載路線規劃引擎 BRouter 與台灣（含澎湖、金門、馬祖）路網，畫路線時自動貼著道路走。"
  cgel_info "放在專案的 data/brouter/，只在這台 Mac 上執行，不會對外開放。"
  cgel_info "大概多久、多大：1–5 分鐘，約 70 MB（實測）。"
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
  cgel_info "（選用，預設跳過）建立本機台灣 OpenStreetMap 資料庫。"
  cgel_info "好處：紀念影片的 3D 地圖（建物、道路、地名）改在本機查詢，長路線（約 90 km 以上）也取得齊；"
  cgel_info "      沒裝也能用，只是改向公用 Overpass 查詢，忙碌時可能缺資料。"
  cgel_info "會執行：brew install osmium-tool，再 npm run osm:setup（下載 Geofabrik 台灣資料並建庫）。"
  cgel_info "大概多久、多大：5–15 分鐘，約 730 MB（下載檔約 315 MB＋資料庫約 415 MB，實測）。"
  cgel_info "資料更新：之後建議每週執行一次 npm run osm:setup -- --update。"
}
install_osm() {
  if [ "$CGEL_DRY_RUN" = 1 ] || ! command -v osmium >/dev/null 2>&1; then
    need_brew || return 1
    cgel_brew_install_tracked "$BREW" formula osmium-tool || return 1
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
  cgel_info "要做什麼：把網頁建置好（npm run build），主辦人儀表板、車手與觀戰頁面都靠它。"
  cgel_info "更新程式（git pull）之後再執行一次安裝精靈，會自動重新建置。"
  cgel_info "大概多久、多大：1–2 分鐘，約 15 MB。"
}
install_build() {
  cgel_run npm run build || return 1
  [ "$CGEL_DRY_RUN" = 1 ] || [ -f "$ROOT/apps/web/dist/index.html" ]
}

# ───── 10. 桌面程式 ─────
check_app() {
  cgel_app_ready "$APP_PATH" "$ROOT" || return 1
  # 還有舊名稱或舊位置的啟動器時，要走一次安裝把它清掉
  [ -z "$(cgel_legacy_launchers "$APP_PATH")" ] || return 1
  CGEL_CHECK_DETAIL="$APP_PATH"
}
explain_app() {
  cgel_info "要做什麼：建立「${CGEL_DEV_APP_NAME}」程式圖示：$APP_PATH"
  cgel_info "（名稱加 (Dev)，和 .dmg 安裝包版的「${CGEL_APP_NAME}」分開，兩個可以並存。）"
  if [ "$APP_DIR" != "${CGEL_SYSTEM_APPS_DIR:-/Applications}" ] && [ -z "${CGEL_APP_DIR:-}" ]; then
    cgel_info "（這個帳號不能寫入 /Applications，所以放在自己的「應用程式」資料夾 ~/Applications。）"
  fi
  cgel_info "點開它就會啟動伺服器與路線規劃引擎，並打開主辦人儀表板；結束程式時一起關掉。"
  cgel_info "（這個圖示只是捷徑，程式本體還是在這個專案資料夾，請不要搬動或刪除專案資料夾。）"
  cgel_info "大概多久、多大：幾秒，不到 1 MB。"
}
install_app() {
  cgel_run bash "$SCRIPT_DIR/make-mac-app.sh" --dest "$APP_DIR" --repo "$ROOT" || return 1
  if [ "$CGEL_DRY_RUN" != 1 ]; then
    cgel_app_ready "$APP_PATH" "$ROOT" || return 1
    cgel_manifest_add app "$APP_PATH"
  fi
  # 舊的啟動器：2026-12-07 改名前叫「Cycle God's Eye (Dev).app」，更早叫「Cycle God's Eye.app」（和安裝包版同名），更早的版本放在 ~/Applications。
  # 只動 bundle id 是啟動器的，安裝包版與別人的 App 不動（預覽模式只列出來）
  cgel_trash_legacy_launchers "$APP_PATH"
  [ "$CGEL_DRY_RUN" = 1 ] && return 0
  cgel_info "程式圖示在：$APP_PATH"
  cgel_info "找不到的話：按 ⌘ 空白鍵打開 Spotlight，輸入「CycleEagleEye」。"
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
  cgel_info "1. 打開「${CGEL_DEV_APP_NAME}」（${APP_PATH}；也可以用 Spotlight 搜尋 CycleEagleEye；第一次會花 10–30 秒啟動）"
  cgel_info "2. 第一次會進設定精靈：設定主辦人密碼，需要的話填入地圖、氣象等金鑰（每個旁邊都有申請網址）"
  cgel_info "3. 打開 Tailscale 並登入，再到儀表板的系統狀態打開「對外網址」，把網址分享給車友與親友"
  cgel_info "紀錄檔：$CGEL_LOG"
  [ -f "$CGEL_MANIFEST" ] && cgel_info "安裝紀錄（移除時用）：$CGEL_MANIFEST"
  cgel_info "不想用了：點兩下專案資料夾裡的「移除-Mac.command」，只會移除本程式裝的東西。"
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    cgel_say ''
    cgel_say '（預覽模式：以上沒有安裝任何東西。）'
    return 0
  fi
  if [ -d "$APP_PATH" ]; then
    printf '  %s要現在打開「%s」嗎？輸入 y 打開，Enter 結束：%s' "$CGEL_B" "$CGEL_DEV_APP_NAME" "$CGEL_0"
    cgel_read ''
    if [ "$CGEL_ANSWER" = y ]; then
      cgel_run open "$APP_PATH" || cgel_warn "打不開，請到「應用程式」資料夾手動打開。"
    fi
  fi
}

# ───── 主流程 ─────
cgel_log "════ 安裝精靈開始（$(date '+%Y-%m-%d %H:%M:%S')，dry-run=${CGEL_DRY_RUN}，assume-missing=${CGEL_ASSUME_MISSING}）"
cgel_say "${CGEL_B}CycleEagleEye 安裝精靈（Mac）${CGEL_0}"
[ "$CGEL_DRY_RUN" = 1 ] && cgel_say "${CGEL_Y}預覽模式：只檢查並列出會執行的指令，不會安裝任何東西。${CGEL_0}"
[ "$CGEL_ASSUME_MISSING" = 1 ] && cgel_say "${CGEL_Y}（假設全部都還沒安裝，用來看完整流程）${CGEL_0}"
cgel_say '每一步都會先說明要做什麼，再問你要不要繼續。已經裝好的會自動略過（顯示 ✓）。'
cgel_say '隨時可以關掉這個視窗，之後再點兩下「安裝-Mac.command」會從沒完成的地方繼續。'

step_system
load_brew_env
cgel_step 2 'Homebrew（軟體安裝工具）' explain_brew check_brew install_brew
cgel_step 3 "Node.js ${CGEL_NODE_MIN_MAJOR} 以上" explain_node check_node install_node
cgel_step 4 'Java 21（路線規劃用）' explain_java check_java install_java
cgel_step 5 'Tailscale（對外網址）' explain_tailscale check_tailscale install_tailscale
cgel_step 6 '程式套件（npm）與桌面程式元件' explain_deps check_deps install_deps
cgel_step 7 'BRouter 路線規劃引擎與台灣路網' explain_brouter check_brouter install_brouter
cgel_step 8 '（選用）本機台灣 OSM 資料' explain_osm check_osm install_osm optional
cgel_step 9 '建置網頁' explain_build check_build install_build
cgel_step 10 "建立「${CGEL_DEV_APP_NAME}」桌面程式" explain_app check_app install_app
step_finish
cgel_log "════ 安裝精靈結束"
