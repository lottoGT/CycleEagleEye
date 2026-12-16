# shellcheck shell=bash
# 安裝精靈共用函式（install-mac.sh、install-linux.sh、make-mac-app.sh 都會 source 這個檔）。
#
# 分兩部分：
#   1. 判斷邏輯：版本比較、磁碟空間門檻、已安裝偵測。都是「只讀」的檢查，不會安裝任何東西，
#      scripts/install/lib.test.ts 會用 bash 直接呼叫測試。
#   2. 介面：問答、執行指令（支援 --dry-run 預覽）、log、步驟流程。
#
# 這個檔案要能在 Node 還沒安裝時就使用，所以只用 bash 與系統內建指令。
# 函式都以 cgel_ 開頭，避免和使用者環境衝突。

# ───────────────────────── 常數 ─────────────────────────

CGEL_NODE_MIN_MAJOR=24
CGEL_JAVA_MIN_MAJOR=21
CGEL_DISK_MIN_GB=6
# Homebrew 官方支援的最低 macOS（docs.brew.sh/Installation：macOS Sequoia 15 以上）
CGEL_MACOS_MIN_MAJOR=15
# scripts/brouter-setup.sh 預設下載的路網圖磚
CGEL_BROUTER_SEGMENTS="E120_N20 E120_N25 E115_N20 E115_N25"
# .app 啟動器格式版本；make-mac-app.sh 改了啟動器內容就加 1，安裝精靈會重建舊的 .app
CGEL_APP_LAUNCHER_VERSION=1
# 產品名稱，也是 .dmg 安裝包版的 App 名稱（/Applications/CycleEagleEye.app）；2026-12-07 改名，以前叫 Cycle God's Eye
CGEL_APP_NAME="CycleEagleEye"
# 原始碼版啟動器的 App 名稱（make-mac-app.sh 建立）；和安裝包版分開，兩個可以並存。2026-12-07 改名
CGEL_DEV_APP_NAME="CycleEagleEye Dev"

# ───────────────────────── 判斷邏輯（純函式） ─────────────────────────

# 取主版本號："v24.3.1" → 24、"21.0.5" → 21、"26" → 26；看不懂的輸出空字串。
cgel_version_major() {
  local v="${1:-}"
  v="${v#v}"
  v="${v%%[!0-9.]*}"
  v="${v%%.*}"
  case "$v" in
    '' | *[!0-9]*) echo '' ;;
    *) echo "$((10#$v))" ;;
  esac
}

# 比較以點分隔的數字版本：$1 >= $2 回傳 0。開頭的 v 與 -後綴會忽略；少的位數視為 0。
cgel_version_ge() {
  local a="${1#v}" b="${2#v}"
  a="${a%%[!0-9.]*}"
  b="${b%%[!0-9.]*}"
  [ -n "$a" ] && [ -n "$b" ] || return 2
  local IFS=.
  # shellcheck disable=SC2206
  local -a pa=($a) pb=($b)
  local i n=${#pa[@]}
  [ ${#pb[@]} -gt "$n" ] && n=${#pb[@]}
  for ((i = 0; i < n; i++)); do
    local x="${pa[i]:-0}" y="${pb[i]:-0}"
    x=$((10#${x:-0}))
    y=$((10#${y:-0}))
    if ((x > y)); then return 0; fi
    if ((x < y)); then return 1; fi
  done
  return 0
}

# 從 `java -version` 的輸出（stderr）取主版本：
#   openjdk version "21.0.5" 2024-10-15 → 21
#   java version "1.8.0_292"            → 8
#   openjdk version "17" 2021-09-14     → 17
cgel_java_major() {
  local out="${1:-}" ver
  ver="$(printf '%s\n' "$out" | sed -n 's/.*version "\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$ver" ] || { echo ''; return; }
  case "$ver" in
    1.*) ver="${ver#1.}" ;;
  esac
  cgel_version_major "$ver"
}

# 指定路徑所在磁碟的剩餘空間（GB，無條件捨去）。讀不到輸出空字串。
cgel_disk_free_gb() {
  local path="${1:-.}" kb
  kb="$(df -Pk "$path" 2>/dev/null | awk 'NR==2 {print $4}')"
  case "$kb" in
    '' | *[!0-9]*) echo '' ;;
    *) echo $((kb / 1024 / 1024)) ;;
  esac
}

# 剩餘空間是否足夠：cgel_disk_enough <剩餘 GB> [門檻 GB]；剩餘未知時視為足夠（只警告不擋）。
cgel_disk_enough() {
  local free="${1:-}" min="${2:-$CGEL_DISK_MIN_GB}"
  [ -z "$free" ] && return 0
  [ "$free" -ge "$min" ]
}

# macOS 版本是否在 Homebrew 支援範圍：cgel_macos_supported "15.3" → 0
cgel_macos_supported() {
  local major
  major="$(cgel_version_major "${1:-}")"
  [ -n "$major" ] && [ "$major" -ge "$CGEL_MACOS_MIN_MAJOR" ]
}

# Homebrew 依晶片的預設位置（brew.sh：Apple 晶片 /opt/homebrew，Intel /usr/local）
cgel_brew_prefix_for_arch() {
  case "${1:-}" in
    arm64) echo /opt/homebrew ;;
    *) echo /usr/local ;;
  esac
}

# 找 brew 執行檔：PATH → /opt/homebrew → /usr/local。找到就印出路徑並回傳 0。
# 測試可設 CGEL_BREW_CANDIDATES（空白分隔）取代預設候選路徑。
cgel_find_brew() {
  local c
  if [ -z "${CGEL_BREW_CANDIDATES+x}" ] && command -v brew >/dev/null 2>&1; then
    command -v brew
    return 0
  fi
  for c in ${CGEL_BREW_CANDIDATES-/opt/homebrew/bin/brew /usr/local/bin/brew}; do
    if [ -x "$c" ]; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

# 找可用的 node 並檢查版本：印出「路徑 版本」，版本夠新回傳 0；有 node 但太舊回傳 1；沒有回傳 2。
cgel_check_node() {
  local node="${1:-}" ver major
  [ -n "$node" ] || node="$(command -v node 2>/dev/null || true)"
  [ -n "$node" ] && [ -x "$node" ] || return 2
  ver="$("$node" --version 2>/dev/null || true)"
  major="$(cgel_version_major "$ver")"
  echo "$node $ver"
  [ -n "$major" ] && [ "$major" -ge "$CGEL_NODE_MIN_MAJOR" ] && return 0
  return 1
}

# 找 Java 21 以上（順序同 scripts/brouter-start.sh：JAVA_HOME → Homebrew openjdk → PATH）。
# 找到印出「路徑 主版本」並回傳 0。測試可設 CGEL_JAVA_CANDIDATES（空白分隔）。
cgel_find_java() {
  local c out major
  local -a cands=()
  if [ -n "${CGEL_JAVA_CANDIDATES+x}" ]; then
    # shellcheck disable=SC2206
    cands=(${CGEL_JAVA_CANDIDATES})
  else
    [ -n "${JAVA_HOME:-}" ] && cands+=("$JAVA_HOME/bin/java")
    cands+=(/opt/homebrew/opt/openjdk@21/bin/java /opt/homebrew/opt/openjdk/bin/java
      /usr/local/opt/openjdk@21/bin/java /usr/local/opt/openjdk/bin/java)
    local inpath
    inpath="$(command -v java 2>/dev/null || true)"
    [ -n "$inpath" ] && cands+=("$inpath")
  fi
  for c in "${cands[@]}"; do
    [ -x "$c" ] || continue
    # macOS 的 /usr/bin/java 在沒有 JDK 時會失敗（並跳出安裝提示視窗），所以只看輸出
    out="$("$c" -version 2>&1 </dev/null || true)"
    major="$(cgel_java_major "$out")"
    if [ -n "$major" ] && [ "$major" -ge "$CGEL_JAVA_MIN_MAJOR" ]; then
      echo "$c $major"
      return 0
    fi
  done
  return 1
}

# 找 Tailscale 的 macOS App（Standalone 或 App Store 版都裝在 /Applications/Tailscale.app）。
# 測試可設 CGEL_TAILSCALE_APP_CANDIDATES。
cgel_find_tailscale_app() {
  local c
  for c in ${CGEL_TAILSCALE_APP_CANDIDATES-/Applications/Tailscale.app "$HOME/Applications/Tailscale.app"}; do
    if [ -d "$c" ]; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

# Tailscale App 的版本別：Standalone（io.tailscale.ipn.macsys）、App Store（io.tailscale.ipn.macos）或 unknown。
cgel_tailscale_variant() {
  local plist="${1:-}/Contents/Info.plist" id=''
  [ -f "$plist" ] || { echo unknown; return; }
  id="$(sed -n '/<key>CFBundleIdentifier<\/key>/{n;s/.*<string>\(.*\)<\/string>.*/\1/p;}' "$plist" 2>/dev/null | head -n 1)"
  if [ -z "$id" ] && command -v defaults >/dev/null 2>&1; then
    id="$(defaults read "${1}/Contents/Info" CFBundleIdentifier 2>/dev/null || true)"
  fi
  case "$id" in
    io.tailscale.ipn.macsys) echo standalone ;;
    io.tailscale.ipn.macos) echo appstore ;;
    *) echo unknown ;;
  esac
}

# BRouter 與台灣路網是否都已下載（brouter.jar ＋ 四塊 .rd5）
cgel_brouter_ready() {
  local dir="${1:?repo}/data/brouter" seg
  [ -f "$dir/brouter.jar" ] || return 1
  for seg in $CGEL_BROUTER_SEGMENTS; do
    [ -s "$dir/segments4/$seg.rd5" ] || return 1
  done
  return 0
}

# 本機 OSM 資料庫是否存在
cgel_osm_ready() {
  [ -s "${1:?repo}/data/osm/taiwan.sqlite" ]
}

# npm 套件是否已安裝且跟 package-lock.json 一致（npm 安裝後會寫 node_modules/.package-lock.json），
# 而且 Electron 執行檔已下載（npm 不一定會跑 electron 的下載，首次開程式才下載會很久）。
cgel_deps_ready() {
  local root="${1:?repo}"
  local hidden="$root/node_modules/.package-lock.json"
  [ -f "$hidden" ] || return 1
  [ "$root/package-lock.json" -nt "$hidden" ] && return 1
  cgel_electron_ready "$root"
}

cgel_electron_ready() {
  local e="${1:?repo}/node_modules/electron"
  [ -f "$e/path.txt" ] || return 1
  [ -e "$e/dist/$(cat "$e/path.txt")" ]
}

# 網頁是否已建置，而且比原始碼新（git pull 之後要重新建置）
cgel_web_fresh() {
  local root="${1:?repo}" index="$1/apps/web/dist/index.html" newer
  [ -f "$index" ] || return 1
  newer="$(cd "$root" && find apps/web/src apps/web/public apps/web/index.html packages/shared/src \
    -newer "$index" -type f -print 2>/dev/null | head -n 1)"
  [ -z "$newer" ]
}

# .app 是否已存在、指向這個專案、而且啟動器是目前的版本
cgel_app_ready() {
  local app="${1:?app}" root="${2:?repo}" launcher="$1/Contents/MacOS/cycle-gods-eye"
  [ -x "$launcher" ] || return 1
  grep -qxF "CGEL_REPO=$(cgel_shell_quote "$root")" "$launcher" || return 1
  grep -qxF "CGEL_LAUNCHER_VERSION=$CGEL_APP_LAUNCHER_VERSION" "$launcher"
}

# ── 程式圖示放哪裡 ──

# .app 預設放 /Applications（Finder 側欄的「應用程式」）；不可寫入（不是管理者帳號）時退回 ~/Applications。
# 不用 sudo。測試可設 CGEL_SYSTEM_APPS_DIR、CGEL_USER_APPS_DIR 取代兩個位置。
cgel_pick_app_dir() {
  local sys="${CGEL_SYSTEM_APPS_DIR:-/Applications}" user="${CGEL_USER_APPS_DIR:-$HOME/Applications}"
  if [ -d "$sys" ] && [ -w "$sys" ]; then
    echo "$sys"
  else
    echo "$user"
  fi
}

# .app 是不是本程式建立的啟動器（Info.plist 的 bundle id；安裝包版是 com.cycleeagleeye.desktop，不算）
CGEL_APP_BUNDLE_ID='com.cycleeagleeye.launcher'
# 2026-12-07 改名前的啟動器 bundle id：舊啟動器仍認得是我們的（升級、移除時移到垃圾桶）
CGEL_LEGACY_APP_BUNDLE_IDS='com.cyclegodseye.launcher'
cgel_is_our_app() {
  local id
  for id in "$CGEL_APP_BUNDLE_ID" $CGEL_LEGACY_APP_BUNDLE_IDS; do
    grep -qs "<string>$id</string>" "${1:?app}/Contents/Info.plist" && return 0
  done
  return 1
}

# 舊名稱或舊位置的原始碼版啟動器（換行分隔）：2026-12-07 改名前叫「Cycle God's Eye (Dev).app」，
# 2026-12-06 以前叫「Cycle God's Eye.app」（和安裝包版同名）；更早的安裝精靈把它放在 ~/Applications
# （所以 ~/Applications 裡的舊啟動器也算舊位置）。/Applications 裡的 Dev 版不算：目前的不在那裡，
# 表示那裡不可寫入，也移不走。只列出 bundle id 是啟動器（新或舊）的，安裝包版與別人的 App 不列。
# 用法：cgel_legacy_launchers <目前的 .app 路徑>
cgel_legacy_launchers() {
  local current="${1:?app}" sys="${CGEL_SYSTEM_APPS_DIR:-/Applications}" user="${CGEL_USER_APPS_DIR:-$HOME/Applications}" c
  for c in "$sys/Cycle God's Eye.app" "$user/Cycle God's Eye.app" "$user/Cycle God's Eye (Dev).app"; do
    [ "$c" = "$current" ] && continue
    [ -d "$c" ] && cgel_is_our_app "$c" && printf '%s\n' "$c"
  done
  return 0
}

# 把舊名稱或舊位置的啟動器移到垃圾桶並告知（安裝包版與別人的 App 不動）。用法：cgel_trash_legacy_launchers <目前的 .app 路徑>
cgel_trash_legacy_launchers() {
  local current="${1:?app}" old
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    cgel_info "舊的程式圖示還在 ${old}（現在改叫「${CGEL_DEV_APP_NAME}」），移到垃圾桶，免得出現兩個："
    cgel_trash "$old" || cgel_warn "移不走 ${old}，可以自己把它拖到垃圾桶。"
  done < <(cgel_legacy_launchers "$current")
  return 0
}

# ── 磁碟格式 ──

# 路徑所在磁碟的檔案系統與掛載點：印出「格式<TAB>掛載點」（例如 apfs	/、exfat	/Volumes/T7）。
# 用 df 找掛載點，再從 mount 的輸出取格式；讀不到回傳 1。
cgel_fs_info() {
  local path="${1:?path}" mp line rest mnt=mount
  # mount 在 /sbin，Finder 打開的終端機或測試的 PATH 不一定有
  command -v mount >/dev/null 2>&1 || mnt=/sbin/mount
  mp="$(df -P "$path" 2>/dev/null | awk 'NR==2 { s=$6; for (i=7; i<=NF; i++) s=s" "$i; print s }')"
  [ -n "$mp" ] || return 1
  while IFS= read -r line; do
    case "$line" in
      *" on $mp ("*)
        rest="${line##*" on $mp ("}"
        rest="${rest%%[,)]*}"
        printf '%s\t%s\n' "$rest" "$mp"
        return 0
        ;;
    esac
  done < <("$mnt" 2>/dev/null)
  return 1
}

# 這個格式能不能放專案資料夾：exFAT／FAT／NTFS 不支援 npm 需要的捷徑檔（symlink），回傳 1。
cgel_fs_supported() {
  local t
  t="$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')"
  case "$t" in
    exfat | msdos | fat | fat16 | fat32 | vfat | *ntfs*) return 1 ;;
  esac
  return 0
}

# 是不是在外接硬碟（macOS 的外接碟掛在 /Volumes/ 底下）
cgel_is_external_path() {
  case "${1:-}" in
    /Volumes/*) return 0 ;;
  esac
  return 1
}

# ── 安裝紀錄（manifest） ──
# 安裝精靈把「這是本程式裝的」記在 data/install-manifest.txt，移除-Mac.command 依此決定能移除什麼。
# 格式：UTF-8 純文字，# 開頭是註解，其他每行「欄位<TAB>值」，同一行不重複寫。欄位：
#   installed_at   第一次寫入的時間（YYYY-MM-DD HH:MM:SS）
#   project        專案資料夾路徑
#   homebrew       本程式安裝了 Homebrew（值是安裝位置，例如 /opt/homebrew）
#   zprofile_line  本程式加進 ~/.zprofile 的那一行（原文）
#   formula        本程式用 brew install 裝的 formula（node、openjdk@21、osmium-tool）
#   cask           本程式用 brew install --cask 裝的 cask（tailscale-app）
#   app            本程式建立的 .app 路徑
# 原本就有、安裝精靈打 ✓ 跳過的東西不記。檔案位置由 CGEL_MANIFEST 指定；預覽模式（--dry-run）不寫。
CGEL_MANIFEST="${CGEL_MANIFEST:-}"

cgel_manifest_add() {
  local key="${1:?key}" value="${2-}" file="$CGEL_MANIFEST"
  [ "$CGEL_DRY_RUN" = 1 ] && return 0
  [ -n "$file" ] || return 0
  if [ ! -f "$file" ]; then
    mkdir -p "$(dirname "$file")" || return 1
    {
      echo "# CycleEagleEye 安裝紀錄：安裝精靈自動寫入，「移除-Mac.command」依此判斷哪些是本程式裝的。"
      echo '# 格式：每行「欄位<TAB>值」；欄位說明見 scripts/install/lib.sh 的 cgel_manifest_add。請不要手動修改。'
      printf 'installed_at\t%s\n' "$(date '+%Y-%m-%d %H:%M:%S')"
      if [ -n "${ROOT:-}" ]; then printf 'project\t%s\n' "$ROOT"; fi
    } >"$file" || return 1
  fi
  grep -qxF "$(printf '%s\t%s' "$key" "$value")" "$file" 2>/dev/null && return 0
  printf '%s\t%s\n' "$key" "$value" >>"$file"
  cgel_log "安裝紀錄：$key = $value"
}

# 印出某個欄位的所有值（一行一個）；檔案不存在時什麼都不印並回傳 1。
cgel_manifest_get() {
  local key="${1:?key}" file="${2:-$CGEL_MANIFEST}" k v
  [ -n "$file" ] && [ -f "$file" ] || return 1
  while IFS=$'\t' read -r k v; do
    case "$k" in '' | '#'*) continue ;; esac
    [ "$k" = "$key" ] && printf '%s\n' "$v"
  done <"$file"
  return 0
}

# 從紀錄刪掉一行（移除了某個東西之後用）
cgel_manifest_remove() {
  local key="${1:?key}" value="${2-}" file="${3:-$CGEL_MANIFEST}" tmp
  [ "$CGEL_DRY_RUN" = 1 ] && return 0
  [ -n "$file" ] && [ -f "$file" ] || return 0
  tmp="$file.tmp.$$"
  awk -v l="$(printf '%s\t%s' "$key" "$value")" '$0 != l' "$file" >"$tmp" && mv "$tmp" "$file"
}

# Homebrew 是否已安裝某個 formula／cask：cgel_brew_has <brew> <名稱> [cask]
cgel_brew_has() {
  local brew="${1:?brew}" name="${2:?name}"
  if [ "${3:-}" = cask ]; then
    "$brew" list --cask --versions "$name" >/dev/null 2>&1
  else
    "$brew" list --formula --versions "$name" >/dev/null 2>&1
  fi
}

# brew install 並記錄：裝之前就已經有的不記（例如別的程式先裝了）。
#   cgel_brew_install_tracked <brew> formula|cask <名稱>
cgel_brew_install_tracked() {
  local brew="${1:?brew}" kind="${2:?kind}" name="${3:?name}" had=0
  if [ "$CGEL_DRY_RUN" != 1 ] && cgel_brew_has "$brew" "$name" "$kind"; then
    had=1
  fi
  if [ "$kind" = cask ]; then
    cgel_run "$brew" install --cask "$name" || return 1
  else
    cgel_run "$brew" install "$name" || return 1
  fi
  [ "$had" = 1 ] || cgel_manifest_add "$kind" "$name"
  return 0
}

# 讀 .env 的某個值（最後一個為準，去掉引號）；沒有就印出預設值。
cgel_env_value() {
  local file="${1:?file}" key="${2:?key}" default="${3-}" line
  line="$(grep -E "^[[:space:]]*${key}=" "$file" 2>/dev/null | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line#\"}"
  line="${line%\"}"
  line="${line#\'}"
  line="${line%\'}"
  if [ -n "$line" ]; then echo "$line"; else echo "$default"; fi
}

# 移到垃圾桶（不是 rm）：先請 Finder 丟（可以「放回原處」），不行就 mv 到 ~/.Trash。
# 測試可設 CGEL_OSASCRIPT=''（不用 Finder）或指向假的 osascript。
cgel_trash() {
  local p="${1:?path}" osa="${CGEL_OSASCRIPT-osascript}" trash base dest
  cgel_log "移到垃圾桶：$p"
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    printf '  %s[預覽] 會移到垃圾桶：%s%s\n' "$CGEL_C" "$p" "$CGEL_0"
    return 0
  fi
  [ -e "$p" ] || return 0
  printf '  %s→ 移到垃圾桶：%s%s\n' "$CGEL_DIM" "$p" "$CGEL_0"
  if [ -n "$osa" ] && "$osa" -e 'on run argv' \
    -e 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)' \
    -e 'end run' "$p" >/dev/null 2>&1 && [ ! -e "$p" ]; then
    return 0
  fi
  trash="$HOME/.Trash"
  mkdir -p "$trash" || return 1
  base="$(basename "$p")"
  dest="$trash/$base"
  [ -e "$dest" ] && dest="$trash/$base $(date '+%H.%M.%S')"
  [ -e "$dest" ] && dest="$trash/$base $$"
  mv "$p" "$dest"
}

# ── 移除（uninstall-mac.sh 用） ──

# 路徑佔多少空間（du -sh 的第一欄，例如 1.2G）；不存在印出空字串。
cgel_size_of() {
  [ -e "${1:?path}" ] || { echo ''; return 0; }
  du -sh "$1" 2>/dev/null | awk '{print $1}'
}

# 從檔案刪掉完全相同的那一行（其他行不動），刪之前先把原檔複製成 <檔名>.cgel-backup-<時間>。
# 印出備份檔路徑；檔案裡沒有那一行就什麼都不做並回傳 1。
cgel_remove_line_from_file() {
  local file="${1:?file}" line="${2:?line}" backup tmp
  [ -f "$file" ] && grep -qxF -- "$line" "$file" || return 1
  backup="$file.cgel-backup-$(date '+%Y%m%d-%H%M%S')"
  [ -e "$backup" ] && backup="$backup-$$"
  cp -p "$file" "$backup" || return 2
  tmp="$file.cgel-tmp.$$"
  awk -v l="$line" '$0 != l' "$file" >"$tmp" && cat "$tmp" >"$file" && rm -f "$tmp" || return 2
  echo "$backup"
}

# 找 tailscale 指令（順序同 apps/server/src/setup/tailscale.ts）。測試可設 CGEL_TAILSCALE_CLI（空字串＝沒有）。
cgel_find_tailscale_cli() {
  local c
  if [ -n "${CGEL_TAILSCALE_CLI+x}" ]; then
    [ -n "$CGEL_TAILSCALE_CLI" ] && [ -x "$CGEL_TAILSCALE_CLI" ] && echo "$CGEL_TAILSCALE_CLI" && return 0
    return 1
  fi
  if command -v tailscale >/dev/null 2>&1; then
    command -v tailscale
    return 0
  fi
  for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do
    [ -x "$c" ] && echo "$c" && return 0
  done
  return 1
}

# `tailscale funnel status --json` 的輸出裡，有沒有一個開著 Funnel、轉給本機這個埠的網址
# （主辦人儀表板用 `tailscale funnel --bg <埠>` 開的就是這種）。
cgel_funnel_serves_port() {
  local json="${1-}" port="${2:?port}"
  printf '%s' "$json" | grep -q '"AllowFunnel"' || return 1
  printf '%s' "$json" | grep -Eq "\"Proxy\"[[:space:]]*:[[:space:]]*\"https?://(127\\.0\\.0\\.1|localhost):${port}/?\""
}

# 列出還在執行的本專案桌面程式或伺服器的 PID（空白分隔）：看指令列是否含專案裡的路徑。
cgel_desktop_pids() {
  local root="${1:?root}" pid cmd out=''
  while read -r pid cmd; do
    [ "$pid" = "$$" ] && continue
    case "$cmd" in
      *uninstall-mac.sh*) continue ;;
      *"$root/apps/desktop/"* | *"$root/node_modules/electron/"* | *"$root/apps/server/"* | *"$root/.env"* | \
        *"$CGEL_DEV_APP_NAME.app/Contents/MacOS/cycle-gods-eye"* | \
        *"/Cycle God's Eye (Dev).app/Contents/MacOS/cycle-gods-eye"* | *"/Cycle God's Eye.app/Contents/MacOS/cycle-gods-eye"*)
        out="${out:+$out }$pid"
        ;;
    esac
  done < <(ps -axww -o pid= -o command= 2>/dev/null)
  echo "$out"
}

# 哪些程序在聽這個 TCP 埠（PID 空白分隔）；只查，不連線。
cgel_port_listen_pids() {
  local port="${1:?port}" lsof=lsof
  command -v lsof >/dev/null 2>&1 || lsof=/usr/sbin/lsof
  command -v "$lsof" >/dev/null 2>&1 || { echo ''; return 0; }
  # 沒有人在聽時 lsof 回傳 1，不算錯誤
  { "$lsof" -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true; } | tr '\n' ' ' | sed 's/ *$//'
}

# ── Linux ──

# 讀 /etc/os-release 的欄位：cgel_os_release_field ID [檔案] → ubuntu
cgel_os_release_field() {
  local key="${1:?key}" file="${2:-/etc/os-release}" line
  [ -f "$file" ] || return 1
  line="$(grep -E "^${key}=" "$file" | head -n 1)"
  line="${line#*=}"
  line="${line#\"}"
  line="${line%\"}"
  line="${line#\'}"
  line="${line%\'}"
  echo "$line"
}

# 是不是 Debian 系（Ubuntu、Debian、Linux Mint…）：看 ID 與 ID_LIKE
cgel_is_debian_like() {
  local file="${1:-/etc/os-release}" id like
  id="$(cgel_os_release_field ID "$file")" || return 1
  like="$(cgel_os_release_field ID_LIKE "$file" || true)"
  case " $id $like " in
    *" debian "* | *" ubuntu "*) return 0 ;;
  esac
  return 1
}

# 是不是在 Windows 的 WSL 裡（/proc/version 含 microsoft）
cgel_is_wsl() {
  grep -qi microsoft "${1:-/proc/version}" 2>/dev/null
}

# 產生 Linux 桌面捷徑（freedesktop .desktop）內容：cgel_desktop_entry <啟動腳本> <圖示 PNG>
# Exec 依規格用雙引號包住，並跳脫 " ` $ \
cgel_desktop_entry() {
  local exec="${1:?launcher}" icon="${2:?icon}" e
  e="$(printf '%s' "$exec" | sed -e 's/[\\"`$]/\\&/g')"
  cat <<DESKTOP
[Desktop Entry]
Type=Application
Version=1.0
Name=$CGEL_APP_NAME
Comment=公路車約騎與 3D 觀戰室：主辦人儀表板
Exec="$e"
Icon=$icon
Terminal=false
Categories=Utility;Network;
StartupNotify=true
DESKTOP
}

# 把字串包成可以安全貼進 bash 的單引號字串
cgel_shell_quote() {
  local s="${1-}" q="'" r="'\\''"
  printf "'%s'" "${s//$q/$r}"
}

# 把指令陣列印成一行可以複製貼上的文字
cgel_format_cmd() {
  local out='' a
  for a in "$@"; do
    case "$a" in
      '' | *[!A-Za-z0-9_./:=@%+,-]*) out+=" $(cgel_shell_quote "$a")" ;;
      *) out+=" $a" ;;
    esac
  done
  echo "${out# }"
}

# ───────────────────────── 介面 ─────────────────────────

CGEL_DRY_RUN="${CGEL_DRY_RUN:-0}"
CGEL_ASSUME_YES="${CGEL_ASSUME_YES:-0}"
CGEL_ASSUME_MISSING="${CGEL_ASSUME_MISSING:-0}"
CGEL_LOG="${CGEL_LOG:-/dev/null}"

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  CGEL_B=$'\033[1m' CGEL_DIM=$'\033[2m' CGEL_G=$'\033[32m' CGEL_Y=$'\033[33m' CGEL_R=$'\033[31m' CGEL_C=$'\033[36m' CGEL_0=$'\033[0m'
else
  CGEL_B='' CGEL_DIM='' CGEL_G='' CGEL_Y='' CGEL_R='' CGEL_C='' CGEL_0=''
fi

cgel_log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$CGEL_LOG" 2>/dev/null || true
}
cgel_say() { printf '%s\n' "$*"; cgel_log "$*"; }
cgel_ok() { printf '  %s✓%s %s\n' "$CGEL_G" "$CGEL_0" "$*"; cgel_log "✓ $*"; }
cgel_warn() { printf '  %s!%s %s\n' "$CGEL_Y" "$CGEL_0" "$*"; cgel_log "! $*"; }
cgel_err() { printf '  %s✗%s %s\n' "$CGEL_R" "$CGEL_0" "$*"; cgel_log "✗ $*"; }
cgel_info() { printf '  %s\n' "$*"; cgel_log "  $*"; }

# 讀一行回答。--yes 或預覽模式時直接用預設值（第一個參數）。
cgel_read() {
  local default="${1-}" ans=''
  if [ "$CGEL_ASSUME_YES" = 1 ] || [ "$CGEL_DRY_RUN" = 1 ]; then
    printf '%s（自動選：%s）%s\n' "$CGEL_DIM" "${default:-Enter}" "$CGEL_0"
    CGEL_ANSWER="$default"
    return 0
  fi
  if [ "${CGEL_READ_STDIN:-0}" = 1 ]; then
    # 測試用：從 stdin 讀回答（不碰終端機）
    IFS= read -r ans || ans="$default"
  elif ! IFS= read -r ans </dev/tty 2>/dev/null; then
    IFS= read -r ans || ans="$default"
  fi
  ans="$(printf '%s' "$ans" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  CGEL_ANSWER="${ans:-$default}"
  cgel_log "回答：${CGEL_ANSWER:-（Enter）}"
}

# 執行（或預覽）一個指令，輸出同時寫進 log。回傳指令的結束碼。
cgel_run() {
  cgel_log "指令：$(cgel_format_cmd "$@")"
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    printf '  %s[預覽] 會執行：%s%s\n' "$CGEL_C" "$(cgel_format_cmd "$@")" "$CGEL_0"
    return 0
  fi
  printf '  %s→ %s%s\n' "$CGEL_DIM" "$(cgel_format_cmd "$@")" "$CGEL_0"
  local status=0
  { "$@" 2>&1; } | tee -a "$CGEL_LOG" || true
  status=${PIPESTATUS[0]}
  cgel_log "結束碼：$status"
  return "$status"
}

# 需要互動的指令（會問密碼或按 Return 的官方安裝程式）：不經過 tee，直接接終端機。
# 顯示的文字可以用 CGEL_RUN_DISPLAY 覆寫（例如官方安裝指令原文）。
cgel_run_tty() {
  local shown="${CGEL_RUN_DISPLAY:-$(cgel_format_cmd "$@")}"
  cgel_log "指令（互動）：${shown}"
  if [ "$CGEL_DRY_RUN" = 1 ]; then
    printf '  %s[預覽] 會執行：%s%s\n' "$CGEL_C" "$shown" "$CGEL_0"
    return 0
  fi
  printf '  %s→ %s%s\n' "$CGEL_DIM" "$shown" "$CGEL_0"
  local status=0
  "$@" || status=$?
  cgel_log "結束碼：$status"
  return "$status"
}

# 步驟流程：
#   cgel_step <編號> <標題> <說明函式> <檢查函式> <執行函式> [optional]
# 檢查函式回傳 0 → 顯示 ✓ 並略過（CGEL_CHECK_DETAIL 會一起印出）。
# 一般步驟：Enter 繼續、s 跳過、q 結束。選用步驟（optional）：y 安裝、Enter 跳過。
# 執行失敗：r 重試、s 跳過、q 結束。結果記在 CGEL_RESULTS。
CGEL_RESULTS=()
CGEL_STEP_TOTAL="${CGEL_STEP_TOTAL:-?}"

cgel_check() {
  CGEL_CHECK_DETAIL=''
  if [ "$CGEL_ASSUME_MISSING" = 1 ]; then
    return 1
  fi
  "$@"
}

cgel_step() {
  local num="$1" title="$2" explain="$3" check="$4" action="$5" optional="${6:-}"
  printf '\n%s[%s/%s] %s%s\n' "$CGEL_B" "$num" "$CGEL_STEP_TOTAL" "$title" "$CGEL_0"
  cgel_log "── 步驟 ${num}：$title"
  if cgel_check "$check"; then
    cgel_ok "已完成${CGEL_CHECK_DETAIL:+：$CGEL_CHECK_DETAIL}，略過"
    CGEL_RESULTS+=("✓ ${title}（已完成）")
    return 0
  fi
  "$explain"
  if [ -n "$optional" ]; then
    printf '  %s輸入 y 再按 Enter 安裝；直接按 Enter 跳過：%s' "$CGEL_B" "$CGEL_0"
    cgel_read ''
    if [ "$CGEL_ANSWER" != y ]; then
      cgel_info "已跳過（之後可以再執行一次安裝精靈來安裝）"
      CGEL_RESULTS+=("– ${title}（跳過）")
      return 0
    fi
  else
    printf '  %s按 Enter 繼續，輸入 s 跳過，q 結束：%s' "$CGEL_B" "$CGEL_0"
    cgel_read ''
    case "$CGEL_ANSWER" in
      s) cgel_info "已跳過"; CGEL_RESULTS+=("– ${title}（跳過）"); return 0 ;;
      q) cgel_quit ;;
    esac
  fi
  while true; do
    if "$action"; then
      if [ "$CGEL_DRY_RUN" = 1 ]; then
        CGEL_RESULTS+=("· ${title}（預覽）")
      else
        cgel_ok "完成"
        CGEL_RESULTS+=("✓ $title")
      fi
      return 0
    fi
    cgel_err "「${title}」這一步沒有成功。"
    cgel_info "上面的訊息與完整紀錄在：$CGEL_LOG"
    cgel_info "常見原因：網路不穩、密碼輸入錯誤、磁碟空間不足。可以先處理後重試。"
    printf '  %s輸入 r 重試、s 跳過、q 結束（預設 r）：%s' "$CGEL_B" "$CGEL_0"
    cgel_read r
    case "$CGEL_ANSWER" in
      s) CGEL_RESULTS+=("✗ ${title}（失敗後跳過）"); return 0 ;;
      q) cgel_quit ;;
      *) cgel_info "重試「${title}」…" ;;
    esac
  done
}

cgel_quit() {
  cgel_say ''
  cgel_say "已結束安裝精靈。之後隨時可以再執行一次，已完成的步驟會自動略過。紀錄檔：$CGEL_LOG"
  exit 1
}

cgel_print_results() {
  local r
  # bash 3.2（macOS 內建）在 set -u 時展開空陣列會報錯，先檢查長度
  [ "${#CGEL_RESULTS[@]}" -gt 0 ] || return 0
  for r in "${CGEL_RESULTS[@]}"; do
    cgel_info "$r"
  done
}
