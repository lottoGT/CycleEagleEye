# DEPLOY_WITH_AI — 給 AI 助理的安裝說明 / Install guide for AI agents

> **給人類**：把下面這句話貼給會操作終端機的 AI 助理（Claude Code、Codex、Cursor 等），它會照這份文件一步一步幫你裝：
>
> 「請照 https://github.com/lottoGT/CycleEagleEye 的 DEPLOY_WITH_AI.md 幫我安裝 CycleEagleEye」
>
> **For humans**: paste the sentence above (or "Please install CycleEagleEye by following DEPLOY_WITH_AI.md in
> https://github.com/lottoGT/CycleEagleEye") into an AI agent that can run terminal commands.

這份文件寫給 AI agent 照做。使用者大多不會寫程式，請用**繁體中文**、簡短地說明每一步在做什麼。
This document is written for AI agents. The user is usually not a programmer: explain each step briefly in the user's
language (Traditional Chinese by default).

## 規則 / Rules（每一段都適用 / apply to every section）

1. **不可以**關閉 Gatekeeper 或其他系統安全設定：不執行 `spctl --master-disable`、`spctl --global-disable`，
   不用 `xattr -d com.apple.quarantine` / `xattr -cr` 移除隔離屬性，不改 SIP，不用 `sudo`。
   **Never** disable Gatekeeper or any other macOS security setting (no `spctl --master-disable`, no removing the
   quarantine attribute with `xattr`, no SIP changes, no `sudo`).
2. 被 macOS 擋下時（「無法打開」「Apple 無法驗證…」），請**使用者自己**到
   **系統設定 → 隱私權與安全性**，往下捲到「安全性」，按 **「強制打開」**，再依提示輸入登入密碼。
   If macOS blocks the app, ask the **user** to open System Settings → Privacy & Security and click **Open Anyway**.
3. 校驗碼不通過就**停下來**，告訴使用者，不要重試別的下載來源，也不要略過比對。
   If the checksum does not match, **stop** and tell the user. Do not skip verification or try other sources.
4. 只動這份文件提到的位置。刪除一律用「移到垃圾桶」，不用 `rm -rf` 刪使用者資料。
   Only touch the locations named here. Move things to the Trash instead of deleting user data.
5. 指令失敗就停下來，把錯誤訊息給使用者看，不要自己猜著改系統設定。
   If a command fails, stop and show the error; do not improvise system changes.

### 變數 / Variables

你的終端機工具若不會在兩次指令之間保留變數，每一步開頭都重新設定這幾行（下面每個區塊都已經寫上）。
If your shell tool does not keep variables between calls, re-run this header (every block below already includes it).

```bash
REPO=lottoGT/CycleEagleEye
DEST=/Applications                       # 安裝位置 / install location
APP_NAME="CycleEagleEye.app"
WORK="${TMPDIR:-/tmp}/cgel-install"      # 下載暫存 / download scratch dir
```

---

## A. 安裝發佈版（建議）/ Install the released app (recommended)

目前只有 **Apple 晶片（M1 以後）Mac** 的安裝包，未經 Apple 公證（ad-hoc 簽章）。
The release is an unsigned (ad-hoc) `.dmg` for **Apple silicon Macs only**.

### A1. 檢查這台 Mac / Check the Mac

```bash
uname -m                                  # 要是 arm64 / must be arm64
sw_vers -productVersion                   # 要 13 以上（紀念影片工具標示 15 以上） / must be 13.0+ (15.0+ for recap video tools)
df -g "$HOME" | awk 'NR==2 {print $4 " GB free"}'   # 要 2 GB 以上 / need >= 2 GB
```

- `uname -m` 不是 `arm64`（Intel Mac）：**停下來**。告訴使用者安裝包還不支援 Intel Mac，可以改走 **B. 從原始碼**。
  Not `arm64` → stop; offer section B instead.
- macOS 低於 13：停下來，請使用者先更新 macOS。若是 macOS 13 或 14，可繼續安裝，但請提醒使用者：紀念影片需要的工具標示 macOS 15 以上，且 13、14 沒有實測。
  Below 13 → stop. On macOS 13 or 14, continue but note that recap video tools target macOS 15+ and macOS 13/14 are untested.
- 剩餘空間不到 2 GB：停下來，請使用者先清出空間（App 約 845 MB，第一次開啟會下載 68 MB 台灣路網，下載暫存約 140 MB，另有約 8 MB 影片工具）。

### A2. 找最新版 / Find the latest release

```bash
REPO=lottoGT/CycleEagleEye; WORK="${TMPDIR:-/tmp}/cgel-install"
mkdir -p "$WORK"
curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" -o "$WORK/release.json"
grep -o '"tag_name": *"[^"]*"' "$WORK/release.json"
grep -o '"browser_download_url": *"[^"]*"' "$WORK/release.json" | sed 's/.*: *"\(.*\)"$/\1/' > "$WORK/urls.txt"
cat "$WORK/urls.txt"
```

`urls.txt` 裡要有一個結尾是 `-arm64.dmg` 的網址，和一個 `SHA256SUMS-<版本>.txt`。
缺任何一個就停下來（可能還沒有正式版本，或 repo 尚未公開；`curl` 回 404 也是同樣原因）。
`urls.txt` must contain one URL ending in `-arm64.dmg` and one `SHA256SUMS-<version>.txt`; otherwise stop.

### A3. 下載並比對校驗碼 / Download and verify

檔名是 `CycleEagleEye-<版本>-arm64.dmg`。
The file name is `CycleEagleEye-<version>-arm64.dmg`.

```bash
WORK="${TMPDIR:-/tmp}/cgel-install"
DMG_URL="$(grep -- '-arm64\.dmg$' "$WORK/urls.txt" | head -1)"
SUMS_URL="$(grep -- '/SHA256SUMS-[^/]*\.txt$' "$WORK/urls.txt" | head -1)"
curl -fL --retry 3 -o "$WORK/SHA256SUMS.txt" "$SUMS_URL"
DMG_NAME="$(grep -- '-arm64\.dmg$' "$WORK/SHA256SUMS.txt" | head -1 | sed 's/^[0-9a-f]\{64\} [ *]//')"
echo "dmg: $DMG_NAME"
curl -fL --retry 3 -o "$WORK/$DMG_NAME" "$DMG_URL"
cd "$WORK" && shasum -a 256 -c SHA256SUMS.txt
```

最後一行要印出 `<dmg 檔名>: OK`。印出 `FAILED` 或指令失敗 → **停下來**，刪掉 `$WORK` 裡的 dmg，告訴使用者檔案可能損壞或被換掉。
The last line must print `<dmg>: OK`. On `FAILED` → stop and tell the user.

### A4. 確認沒有在執行、沒有撞名 / Make sure it is not running and the name is free

```bash
DEST=/Applications; APP_NAME="CycleEagleEye.app"
pgrep -fl "$APP_NAME/Contents/MacOS/" || echo "沒有在執行 / not running"
if [ -e "$DEST/$APP_NAME" ]; then defaults read "$DEST/$APP_NAME/Contents/Info" CFBundleIdentifier; else echo "還沒有安裝 / not installed yet"; fi
```

- 有在執行：請使用者從選單列的**車輪圖示**按「結束」，再重新檢查。不要替使用者 `kill`。
  Running → ask the user to quit from the menu bar wheel icon.
- `$DEST` 已經有同名 App 時，看 bundle id：
  - `com.cycleeagleeye.desktop`：現行安裝包，A5 會覆蓋它（就是更新）。
  - `com.cyclegodseye.desktop`：2026-12-07 改名前的舊安裝包，A5 會換成新版（就是更新）。
  - `com.cycleeagleeye.launcher` 或 `com.cyclegodseye.launcher`：這是**原始碼安裝**建的啟動器（它會打開專案資料夾裡的程式；
    新版名稱是 `CycleEagleEye Dev.app`，改名前叫 `Cycle God's Eye (Dev).app`／`Cycle God's Eye.app`）。**停下來問使用者**：
    - 只用安裝包版：把這個啟動器移到垃圾桶。安裝包版的資料放在另一個位置，原始碼版的 `.env` 與 `data/` 不會自動搬過去。
    - 兩個都要：請使用者在專案資料夾重跑 `安裝-Mac.command`，它會建 `CycleEagleEye Dev.app` 並把舊啟動器移到垃圾桶，之後再繼續 A5。
  - 其他值：不是本程式，**不要覆蓋**，停下來告訴使用者。
  - `com.cycleeagleeye.desktop` = current release; `com.cyclegodseye.desktop` = pre-rename release (A5 replaces both).
    A `*.launcher` id means a source install exists: stop and ask the user. Anything else: not ours, do not overwrite.

### A5. 從 dmg 複製到「應用程式」/ Copy the app out of the dmg

```bash
REPO=lottoGT/CycleEagleEye; DEST=/Applications; APP_NAME="CycleEagleEye.app"; WORK="${TMPDIR:-/tmp}/cgel-install"
DMG_NAME="$(grep -- '-arm64\.dmg$' "$WORK/SHA256SUMS.txt" | head -1 | sed 's/^[0-9a-f]\{64\} [ *]//')"
MNT="$WORK/mnt"; mkdir -p "$MNT"
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$WORK/$DMG_NAME"
defaults read "$MNT/$APP_NAME/Contents/Info" CFBundleIdentifier        # 要是 com.cycleeagleeye.desktop
if [ -e "$DEST/$APP_NAME" ]; then mv "$DEST/$APP_NAME" "$WORK/previous.app"; fi   # A4 已確認是舊版安裝包
ditto "$MNT/$APP_NAME" "$DEST/$APP_NAME"
hdiutil detach "$MNT"
codesign --verify --deep --strict "$DEST/$APP_NAME" && echo "簽章完整 / signature intact"
```

- `ditto` 失敗時：把 `$WORK/previous.app` 搬回 `$DEST/$APP_NAME`，執行 `hdiutil detach "$MNT"`，停下來。
- 新版 macOS 會印出 `hdiutil: WARNING: ... is deprecated`，只是提醒，指令仍然有效，可以忽略。
- `hdiutil detach` 說資源忙碌（busy）：等幾秒再試一次；不要加 `-force`，除非使用者同意。
- `codesign --verify` 會通過（ad-hoc 簽章是完整的）；`spctl --assess` 一定會顯示 `rejected`，因為沒有公證，**這是正常的**，不要想辦法繞過。
- If `ditto` fails, move `previous.app` back and detach. `spctl --assess` reports `rejected` because the build is not
  notarized; that is expected — do not work around it.

### A6. 打開並帶使用者走設定頁 / Open and walk the user through setup

```bash
open "/Applications/CycleEagleEye.app"
```

- 用 `curl` 下載的檔案通常沒有隔離屬性，所以多半不會被擋。如果 macOS 還是擋下（「無法打開」「Apple 無法驗證…」），
  照「規則 2」請使用者到**系統設定 → 隱私權與安全性**按 **「強制打開」**。
  Files downloaded with `curl` are usually not quarantined. If macOS still blocks the app, follow Rule 2.
- 打開後是主辦人儀表板視窗，第一次會進**設定頁**，請使用者：
  1. 設定**主辦人密碼**（必填，之後用它登入儀表板）。
  2. 其他金鑰（地圖、氣象 CWA、交通 TDX、Strava）全部**可以先跳過**，每個旁邊都有申請網址，之後在設定頁補填。
  3. 存檔後程式會自己重新啟動伺服器，再用剛剛的密碼登入。
- 第一次開啟會在背景下載台灣路網（約 68 MB），視窗底部有進度列。**下載完才能規劃路線**，其他功能可以先用。
- 同時會在背景從 npm 官方網址下載影片工具（FFmpeg 等，約 8 MB；安裝包不含）。下載完才能產生紀念影片，狀態與「重試」在「設定」頁。
- 程式關掉視窗時會縮到選單列（車輪圖示），伺服器繼續跑；要完全結束請從車輪圖示按「結束」。
- 資料位置：`~/Library/Application Support/CycleEagleEye/`（`.env` 是密碼與金鑰，`data/` 是活動與路線）。
- The app opens the host dashboard; on first run it shows a setup page. The only required field is the host password;
  all API keys are optional. The Taiwan road network (68 MB) downloads in the background; route planning works once it finishes. The app also downloads the video tools (FFmpeg etc., ~8 MB) from the official npm registry; recap videos work once that is done.

### A7. Tailscale（讓外面的人連進來 / public link）

車友與親友從外面連進來需要 **Tailscale**，請使用者**自己**安裝並登入（需要帳號，AI 不要代替使用者登入）：

- 官網 <https://tailscale.com/download/mac>，或 Mac App Store 搜尋「Tailscale」。
- 安裝後打開 Tailscale，登入（Google、Apple、GitHub 等帳號都可以）。
- 回到 CycleEagleEye 的儀表板，打開「**對外網址**」，把網址分享給車友與親友。
- 只在自己電腦上試用的話，可以先不裝。

Ask the user to install Tailscale themselves (website or Mac App Store) and sign in, then turn on the public link
(“對外網址”) in the dashboard. Do not sign in on the user's behalf.

### A8. 清掉下載暫存 / Clean up

```bash
WORK="${TMPDIR:-/tmp}/cgel-install"
hdiutil info | grep -F "$WORK/mnt" && hdiutil detach "$WORK/mnt"   # 還掛著才卸載
mv "$WORK" ~/.Trash/cgel-install-$(date +%Y%m%d%H%M%S)
```

（`$WORK` 裡只有這次下載的 dmg、校驗碼檔與舊版 App；移到垃圾桶即可。）

---

## B. 從原始碼 DIY / Build from source (DIY welcome)

**歡迎 clone 下來改成你自己要的樣子**（MIT 授權）。這條路需要 Homebrew、Node 24、Java 21，安裝精靈會一步一步問。
**Forks and DIY are welcome** (MIT). This path installs Homebrew, Node 24 and Java 21 with a guided script.

```bash
git clone https://github.com/lottoGT/CycleEagleEye.git
cd CycleEagleEye
bash 安裝-Mac.command --dry-run      # 先看會做什麼 / preview only
bash 安裝-Mac.command                # 互動式安裝精靈 / interactive installer
```

- 安裝精靈是互動式的（每一步按 Enter 繼續、輸入 s 跳過）。AI 若無法操作互動式終端機，請使用者自己在「終端機」執行，
  或照 README「進階：手動安裝」逐條執行（`npm install`、`cp .env.example .env`、`npm run brouter:setup`、`npm run dev`）。
  The installer is interactive; if you cannot drive it, ask the user to run it, or follow README “進階：手動安裝”.
- 專案資料夾裝好後**不要搬動**，程式本體就在裡面。
- 從原始碼裝的会在「應用程式」建立 `CycleEagleEye Dev.app`（啟動器，bundle id `com.cycleeagleeye.launcher`），
  和安裝包版的 `CycleEagleEye.app` 分開，可以並存；但兩個預設都用 3300 埠，**不要同時開**。
  2026-12-07 改名前建的啟動器（`Cycle God's Eye (Dev).app`，更早叫 `Cycle God's Eye.app`）重跑安裝精靈會改建成
  `CycleEagleEye Dev.app` 並把舊的移到垃圾桶（安裝包版不動）。
  The source installer creates `CycleEagleEye Dev.app`, separate from the released `CycleEagleEye.app`; don't run both at once (both use port 3300).
- Linux（Ubuntu/Debian）：`bash scripts/install/install-linux.sh`（尚未實機測試）。Windows：製作中。

**改造的入口 / Where to start hacking**

| 想做什麼 | 從哪裡開始 |
|---|---|
| 了解架構與規則 | `CLAUDE.md`（給 AI 的專案說明，人也適合讀） |
| 改 API、WebSocket 訊息、共用型別 | **契約先行**：先改 `packages/shared`（`schemas.ts`、`api.ts`），server 與 web 都從那裡 import |
| 改後端 | `apps/server/src/<模組>/`（Hono 子 app，在 `app.ts` 掛上） |
| 改網頁 | `apps/web/src/features/<功能>/`，在 `src/routes.tsx` 註冊 |
| 開發模式 | `npm run dev`（server 3300、web 5173）；`npm test`、`npm run typecheck` |
| 打包自己的 dmg | `npm run package:mac`（需要 JDK 21 的 `jlink`），發佈檔用 `npm run release:mac` |

金鑰只放 `.env`（已在 `.gitignore`），不要 commit。Keep API keys in `.env` only; never commit them.

---

## C. 更新 / Update

- **安裝包版**：重做 **A2–A5**（下載新版、比對校驗碼、覆蓋 App）。資料在
  `~/Library/Application Support/CycleEagleEye/`，**不會不見**；覆蓋前請使用者先從車輪圖示按「結束」。
  Re-run A2–A5. User data lives in `~/Library/Application Support/CycleEagleEye/` and is kept.
- **原始碼版**：`git pull` 後再執行一次 `bash 安裝-Mac.command`（會重新安裝套件並重新建置）。

---

## D. 移除 / Uninstall

### 安裝包版 / Released app

1. 請使用者從選單列的**車輪圖示**按「結束」。確認 `pgrep -fl "CycleEagleEye.app/Contents/MacOS/"` 沒有輸出
   （2026-12-07 改名前裝的 App 叫 `Cycle God's Eye.app`，也確認它沒有在執行）。
2. **先備份**（問使用者要不要，預設要）：

   ```bash
   UD="$HOME/Library/Application Support/CycleEagleEye"   # 改名前裝的且沒開過新版：資料夾叫 "Cycle God's Eye Live"
   BK="$HOME/Downloads/CycleEagleEye-backup-$(date +%Y%m%d%H%M%S)"
   mkdir -p "$BK/data"
   [ -f "$UD/.env" ] && cp "$UD/.env" "$BK/"
   find "$UD/data" -maxdepth 1 -name "*.sqlite" -exec cp {} "$BK/data/" \;
   ls -la "$BK" "$BK/data"
   ```

   `.env` 是主辦人密碼與 API 金鑰，`*.sqlite` 是活動、路線、車手與聊天。路網與紀錄檔不用備份（重新安裝會再下載）。
3. 移到垃圾桶（清空垃圾桶前都還能放回）：

   ```bash
   TS=$(date +%Y%m%d%H%M%S)
   APP="/Applications/CycleEagleEye.app"   # 改名前裝的叫 "Cycle God's Eye.app"，bundle id com.cyclegodseye.desktop
   if [ "$(defaults read "$APP/Contents/Info" CFBundleIdentifier 2>/dev/null)" = com.cycleeagleeye.desktop ]; then mv "$APP" ~/.Trash/"CycleEagleEye-$TS.app"; fi
   for p in "$HOME/Library/Application Support/CycleEagleEye" "$HOME/Library/Logs/CycleEagleEye" \
            "$HOME/Library/Caches/CycleEagleEye" "$HOME/Library/Caches/com.cycleeagleeye.desktop" \
            "$HOME/Library/HTTPStorages/com.cycleeagleeye.desktop" "$HOME/Library/Preferences/com.cycleeagleeye.desktop.plist" \
            "$HOME/Library/Saved Application State/com.cycleeagleeye.desktop.savedState"; do
     if [ -e "$p" ]; then mv "$p" ~/.Trash/"$(basename "$(dirname "$p")")-$(basename "$p")-$TS"; fi
   done
   ```

   bundle id 不是 `com.cycleeagleeye.desktop` 時不要動那個 App（可能是原始碼安裝建的啟動器，見下一節）。
4. Tailscale 是另外裝的，要不要移除由使用者決定（從「應用程式」拖到垃圾桶；帳號到 <https://login.tailscale.com/admin/machines> 處理）。
   對外網址若還開著，使用者可以在 Tailscale 裡關掉，或執行 `tailscale funnel --https=443 off`。

Quit from the wheel icon, back up `.env` and `data/*.sqlite` from `~/Library/Application Support/CycleEagleEye`,
then move the app and the folders above to the Trash.

### 原始碼版 / Source install

在專案資料夾點兩下 `移除-Mac.command`（或 `bash 移除-Mac.command --dry-run` 先看會刪什麼）。它是互動式的，
會先問要不要備份，也認得安裝包版。The uninstaller in the project folder is interactive and also handles the released app.

---

給使用者複製的一句話 / The one sentence for users:

**「請照 https://github.com/lottoGT/CycleEagleEye 的 DEPLOY_WITH_AI.md 幫我安裝 CycleEagleEye」**
