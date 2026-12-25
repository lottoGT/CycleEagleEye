# 主辦人桌面程式（Electron）

打開程式，server 就開著；從選單列按「結束」，server 就關掉。視窗裡就是主辦人儀表板（`/host`）。

## 怎麼開

在專案根目錄：

```bash
npm run app        # 編譯主行程（tsc → apps/desktop/dist）再啟動 Electron
```

`npm run app:dev` 一樣，只是多設 `CGEL_DESKTOP_DEV=1`（目前沒有額外行為，保留給之後除錯用）。

主行程是 TypeScript，`npm run app` 會先用 `tsc -p apps/desktop/tsconfig.build.json` 編譯到 `apps/desktop/dist/`，
再由 `dist/launch.js` 啟動 Electron（macOS 上會在 `dist/` 複製並快取一份改好 `Info.plist` 與圖示的 `CycleEagleEye Dev.app`，不修改 `node_modules`），
Electron 從 `dist/bootstrap.js` 進入；`bootstrap.ts` 註冊 `tsx`，讓主行程可以直接 import `@cgel/shared` 的 `.ts` 原始碼。

需要系統上有 **Node.js 24 以上**（server 用 Node 內建的 `node:sqlite`，不用 Electron 內建的 Node）。
程式依序找：`CGEL_NODE_PATH` → `PATH` → `/opt/homebrew/bin`、`/usr/local/bin`。從 Finder 或 Dock 開啟時 PATH 很短，這些目錄會自動補上。

## 啟動時做什麼

1. 從 `apps/desktop` 往上找專案根目錄（有 `workspaces` 的 `package.json`），讀 `.env`（或 `CGEL_ENV_FILE` 指定的檔案）的 `PORT`，預設 3300。
2. 如果 `data/brouter` 存在、17777 沒人在聽，用 `scripts/brouter-start.sh` 啟動 BRouter。沒安裝就略過（儀表板的系統狀態會顯示沒安裝）。
3. 看那個埠有沒有人在聽：
   - **沒人在聽 → 自己啟動 server（一般模式）**。`apps/web/dist` 不存在就先跑 `npm run build`（視窗顯示建置進度，只有第一次）。
     接著用 `node --env-file-if-exists=<.env> --import tsx src/index.ts`（在 `apps/server` 底下，和 `npm start` 同效果）啟動 server，
     環境變數加 `CGEL_SUPERVISED=1`，等 `/api/health` 最多 30 秒，然後載入 `http://127.0.0.1:<埠>/host`。
   - **已經有本專案的 server（`/api/health` 回 ok）→ 連到現有 server 模式**。不啟動、也不會關掉它；
     儀表板頂端顯示「已有伺服器在執行（不是由這個程式啟動的），重新啟動請先關掉它」，選單列的「重新啟動伺服器」是灰的。
   - **有別的程式佔用這個埠** → 顯示錯誤頁，請你關掉那個程式或改 `.env` 的 `PORT`，再按「重新啟動」。

## 監管

- server 以結束碼 **75**（`SETUP_RESTART_EXIT_CODE`，設定頁存檔後按「重新啟動」）結束 → 立刻重新啟動並重新載入視窗。
  每次啟動都重新讀 `.env`，所以設定頁改了 `PORT` 也會跟著換。
- 其他異常結束 → 1 分鐘內最多自動重試 3 次；超過就停下來，視窗顯示錯誤頁（最後 50 行 log、「重新啟動」「打開紀錄檔資料夾」「結束程式」）。
- 30 秒內沒通過健康檢查 → 關掉它並顯示錯誤頁。
- server 正常執行時用 `powerSaveBlocker.start('prevent-app-suspension')` 防止 Mac 睡眠，server 停了或程式結束就解除。

## 視窗與選單列

- 主視窗預設 1280×800，會記住大小與位置（存在 Electron 的 userData 資料夾 `window-state.json`）。
- **關閉視窗＝隱藏到選單列**，server 繼續跑。點 Dock 圖示或選單列「打開儀表板」叫回來。同時只能開一個程式，再開一次會把原本的視窗叫出來。
- 選單列（車輪圖示）：
  - 目前狀態（例如「伺服器執行中（埠 3300）」）
  - 打開儀表板
  - 複製對外網址：每 20 秒用視窗的登入 cookie 呼叫 `/api/setup/status` 取 Tailscale Funnel 網址；Funnel 沒開或還沒登入主辦人就是灰的
  - 重新啟動伺服器
  - 重設主辦人密碼…（也在頂端 App 選單「CycleEagleEye → 重設主辦人密碼…」與錯誤狀態頁提供）：跳出 App 內對話框輸入兩次新密碼（至少 8 字、不可含 `"` 或 `\`），原子化更新 `.env` 的 `ADMIN_PASSCODE` 並保留其餘設定與註解，再由 supervisor 重新啟動 server 使舊的登入 session 失效；連到現有外部 server 模式時不寫檔並顯示提示
  - 打開設定檔所在資料夾（也在頂端 App 選單與錯誤狀態頁提供）：用 `shell.showItemInFolder` 在 Finder 顯示 `.env`（尚未建立時先建好資料夾並打開）
  - 查看紀錄檔（打開 `data/logs`）
  - 結束：對自己啟動的 server 與 BRouter 送 SIGTERM，5 秒後還在就 SIGKILL（只針對自己啟動的 PID）。Cmd+Q、終端機 Ctrl+C、`kill <Electron PID>` 也走同一個流程。

## 安全

- 視窗 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；`preload`（`preload.cjs`）在本機 HTTP 頁面只提供「選擇資料夾…」與「在 Finder 中顯示」，另外只對 App 自己的 `data:` 對話框提供重設密碼 IPC（網頁儀表板拿不到），主行程端同時驗證呼叫者 URL 與視窗 `webContents.id`。
- 不新增任何重設密碼的 HTTP 路由；新密碼不會寫進任何 log。
- 只允許在主視窗內導航或轉址到 `http://127.0.0.1:<埠>` 與 `http://localhost:<埠>`；導向或轉址到 `https://www.strava.com/oauth/authorize` 時，改開共用同一個 session（帶得到主辦人 cookie）但**不掛 preload** 的專用授權視窗，只放行 `https://www.strava.com` 的 `/oauth/*`、`/login`、`/session` 與本機 `/api/strava/callback`，授權完成導回 `/routes/strava` 後自動關窗並重載主視窗；Google／Apple 第三方登入不在授權視窗內執行，改交系統瀏覽器並提示改用 Email 登入。其他 `https://` 連結與轉址（例如設定頁的金鑰申請網址）交由系統瀏覽器開，其餘一律擋下。
- 網頁權限（剪貼簿、定位等）只給本機 server 的頁面。
- 錯誤頁與進度頁是 `data:` 頁面（CSP 禁止腳本），按鈕是 `cgel-desktop://<動作>` 連結，由主行程攔截執行；只有主行程當下產生的狀態頁能觸發重啟、結束、重設密碼或打開設定檔等動作。

## 紀錄檔

都在 `DATA_DIR/logs/`（預設 `data/logs/`）：

| 檔案 | 內容 |
|---|---|
| `server.log` | server 的 stdout／stderr，以及每次啟動、結束（結束碼）的紀錄 |
| `brouter.log` | BRouter（只有由這個程式啟動時） |
| `build.log` | 第一次開啟時的 `npm run build` |

超過 10 MB 會改名成 `.1`（覆蓋舊的 `.1`）再寫新檔。

## 存在電腦上的其他東西（移除時用）

開發版（`npm run app`）與安裝包版分開，兩個可以同時開（各自的單一實例鎖）：

| | 開發版（`npm run app`） | 安裝包版（`.dmg`） |
|---|---|---|
| `app.setName()`（`src/packaged.ts` 的 `desktopAppName`） | `CycleEagleEye Dev` | `CycleEagleEye` |
| Electron userData | `~/Library/Application Support/CycleEagleEye Dev`（視窗位置、cookie、localStorage、單一實例鎖） | `~/Library/Application Support/CycleEagleEye`（同左，另外還有 `.env`、`data/`：DB、log、71 MB 路網，`video-tools/`：影片工具） |
| `app.getPath('logs')` | `~/Library/Logs/CycleEagleEye Dev` | `~/Library/Logs/CycleEagleEye` |
| bundle id／Dock 名稱 | `com.cycleeagleeye.desktop.dev`／`CycleEagleEye Dev`（`src/macBundle.ts`，`dist/` 裡的 Electron.app 複本） | `com.cycleeagleeye.desktop`／`CycleEagleEye`（`src/packageConfig.ts`） |

（userData 見 [Electron 文件 app.getPath](https://www.electronjs.org/docs/latest/api/app#appgetpathname)。）
macOS 另外可能用 bundle id 建 `~/Library/Caches`、`HTTPStorages`、`Preferences`、`Saved Application State` 底下的同名項目。

2026-12-05 以前的開發版用的是 `Cycle God's Eye Live` 與 `com.cyclegodseye.desktop`（和安裝包相同）。改名後第一次開開發版：
**視窗位置回到預設**、網頁的 localStorage 偏好（路線編輯器底圖、地圖圖層、聊天暱稱）回到預設；`.env` 與活動資料在專案的 `data/`，不受影響。
登入狀態本來就存在 server 記憶體，重啟就要重新登入，也不受影響。舊資料夾留在原處，之後安裝包版會沿用這個名稱的資料夾（裡面舊的視窗位置無害）。
`dist/` 裡舊名稱的 `Cycle God's Eye.app` 複本會在建新複本時刪掉。
點兩下 `.app` 的啟動器（`scripts/install/make-mac-app.sh` 建的 `CycleEagleEye Dev.app`，bundle id `com.cycleeagleeye.launcher`）預設在 `/Applications`，不可寫入時在 `~/Applications`。
2026-12-07 改名前它叫 `Cycle God's Eye (Dev).app`（bundle id `com.cyclegodseye.launcher`）；2026-12-06 以前叫 `Cycle God's Eye.app`，和安裝包版同名。
`make-mac-app.sh`（沒給 `--dest` 時）與安裝精靈第 10 步會把舊名稱的啟動器移到垃圾桶，
判斷方式是 Info.plist 的 bundle id（啟動器的新舊 id `com.cycleeagleeye.launcher`／`com.cyclegodseye.launcher` 才動，安裝包版與別人的 App 不動）。

2026-12-07 整個產品改名為 CycleEagleEye：安裝包版 `Cycle God's Eye Live` → `CycleEagleEye`、開發版 `Cycle God's Eye Live (Dev)` → `CycleEagleEye Dev`，
bundle id `com.cyclegodseye.desktop` → `com.cycleeagleeye.desktop`（開發版 `.dev` 同理）。新版第一次啟動時 `src/userDataMigrate.ts`
會把 userData 與 logs 資料夾從舊名稱搬到新名稱（新資料夾已存在或搬移失敗時保留舊資料夾並印出訊息，不影響啟動）；
`.env`、`data/`、視窗位置與 localStorage 都跟著保留。只有登入狀態（本來就存在 server 記憶體）和舊 bundle id 下的 macOS 快取需要重新建立。

專案根目錄的 `移除-Mac.command`（`scripts/install/uninstall-mac.sh`）會先問要不要備份，再把以上這些與專案資料夾移到垃圾桶（新舊兩個啟動器名稱都認得）；
它也認得安裝包版（`/Applications/CycleEagleEye.app`，看 Info.plist 的 bundle id `com.cycleeagleeye.desktop` 或舊的 `com.cyclegodseye.desktop`），備份步驟會把 userData 的 `.env` 與 `data/*.sqlite`、紀念影片
一起放進同一個 zip（zip 裡是 userData 資料夾；路網與 log 不備份），再把整個 userData 移到垃圾桶。
改了 app 名稱、bundle id 或存放位置時，記得一起更新移除精靈。

### 安裝包版的手動移除

只裝了 `.dmg`、手上沒有專案資料夾（沒有移除精靈）時：

1. 從選單列的車輪圖示按「結束」。
2. **先備份**：把 `~/Library/Application Support/CycleEagleEye` 裡的 `.env`（主辦人密碼與 API 金鑰）和 `data/` 底下的 `*.sqlite`（活動、路線、車手、聊天）複製到別的地方。
   在 Finder 按 Command-Shift-G，貼上 `~/Library/Application Support/CycleEagleEye` 就能打開這個資料夾（2026-12-07 改名前裝的，資料夾叫 `Cycle God's Eye Live`）。
3. 在「應用程式」把 `CycleEagleEye`（舊名 `Cycle God's Eye`）拖到垃圾桶。
4. 把 `~/Library/Application Support/CycleEagleEye` 整個資料夾拖到垃圾桶（裡面有 `.env`、`data/` 與 71 MB 台灣路網、`video-tools/` 影片工具，以及若曾手動下載更新版的 `video-pack/`）。
5. 想清乾淨的話，`~/Library/Logs/CycleEagleEye`，以及 `~/Library/Caches`、`HTTPStorages`、`Preferences`、`Saved Application State` 底下名稱含 `com.cycleeagleeye.desktop`（舊名 `com.cyclegodseye.desktop`）的項目也可以丟掉。

清空垃圾桶前都還能放回。重新安裝後把備份的 `.env` 與 `*.sqlite` 放回同一個位置（先結束程式）就能接著用。

## 環境變數（給測試與除錯）

| 變數 | 用途 |
|---|---|
| `PORT` | 覆寫 `.env` 的埠號（測試用 3650，不要碰正式的 3300） |
| `DATA_DIR` | 資料與 log 位置 |
| `CGEL_ENV_FILE` | 改用別的 `.env`（server 也會讀寫這個檔案） |
| `CGEL_NODE_PATH` | 指定 node 執行檔 |
| `BROUTER_PORT` | BRouter 埠號（預設 17777） |
| `CGEL_DESKTOP_USER_DATA` | Electron 的 userData 資料夾（視窗位置、cookie、單一實例鎖）；測試時指到暫存目錄 |
| `CGEL_DESKTOP_SCREENSHOT_DIR` | 每次頁面載入 3 秒後把視窗內容存成 `<序號>-<status|dashboard>.png`（只截這個視窗） |

測試範例（不碰正式 server 與根目錄 `.env`）：

```bash
T=$(mktemp -d)
printf 'ADMIN_PASSCODE=desktoptest123\n' > "$T/test.env"
PORT=3650 DATA_DIR="$T/data" CGEL_ENV_FILE="$T/test.env" CGEL_DESKTOP_USER_DATA="$T/userdata" \
  CGEL_DESKTOP_SCREENSHOT_DIR="$T/shots" npm run app
```

## 程式結構

| 檔案 | 內容 |
|---|---|
| `src/main.ts` | Electron 主行程：視窗、選單列、導航限制、啟動流程 |
| `src/supervisor.ts` | server 子行程監管（啟動、健康檢查、重啟、重試、停止） |
| `src/supervisorLogic.ts` | 結束後要重啟還是報錯、重試計數（純函式） |
| `src/services.ts` | server 啟動指令、網頁建置、BRouter |
| `src/childProcess.ts` | 啟動子行程並寫 log、SIGTERM→SIGKILL |
| `src/probe.ts` | 埠偵測與 `/api/health` |
| `src/config.ts` | 找專案根目錄、讀 `.env`、埠號、路徑、找 node |
| `src/logRotator.ts` | 10 MB 輪替 |
| `src/navigation.ts` | 主視窗導航／轉址分類、Strava 專用授權視窗白名單與決策函式 |
| `src/statusPage.ts` | 進度頁、錯誤頁、連到現有 server 提示列 |
| `src/resetDialogPage.ts` | 重設主辦人密碼對話框 HTML（含隨機 nonce CSP） |
| `src/envPasscode.ts` | 主辦人密碼驗證與 `.env` 原子化改寫 |
| `src/ipc.ts` | 主行程 IPC 處理與呼叫來源驗證 |
| `src/preload.cts` | 依頁面來源分流暴露最小 `contextBridge` API |
| `src/trayIcon.ts` | 用程式畫的選單列車輪圖示（PNG） |
| `src/windowState.ts` | 記住視窗大小與位置 |

`.app` 捷徑由安裝精靈（T-05-04）建立。給一般使用者的 `.dmg` 見下一節。

## Mac 安裝包（.dmg，未簽章雛形）

```bash
npm run package:mac                      # → build/package-mac/out/CycleEagleEye-<版本>-arm64.dmg
CGEL_DMG_OUT_DIR=/某處 npm run package:mac  # 另外複製一份 .dmg 過去
```

建置機器需要 Node 24、`npm install` 過的專案、含 `jlink` 的 JDK 21（Homebrew `openjdk@21`）。使用者的電腦什麼都不用裝（需要 Apple 晶片 Mac、**macOS 13 以上**；紀念影片需要的工具標示 **macOS 15 以上**，13、14 沒有實測）。
步驟在 `scripts/package-mac/package-mac.sh`：網頁 build → `bundle.ts`（esbuild 把 server 與主行程各打成一個 ESM 檔）
→ `fetch-brouter.sh`（brouter.jar＋profiles2）→ `make-jre.sh`（jlink，只放 `java.base`，約 28 MB）→ `pack:video`＋`stage-video-pack.ts`（內建影片製作套件放進 `Resources/video-pack` 並驗證 manifest；套件不含 FFmpeg）→ `build-dmg.ts`（打包前再驗證一次 manifest，打包 `.app` 後由 `check-macos-min.ts` 檢查主程式、Electron Framework、java、Chrome 的 minos 均不超過 Info.plist 的 `LSMinimumSystemVersion`，`check-forbidden-files.ts` 掃整個 `.app`，有 compositor／FFmpeg 檔案就讓打包失敗，再由 electron-builder 出 `.dmg`，設定在 `src/packageConfig.ts`）。

安裝包模式（`app.isPackaged`）和開發模式的差別，路徑表在 `src/packaged.ts` 開頭：

| | 開發模式（`npm run app`） | 安裝包 |
|---|---|---|
| server | 系統的 node＋tsx 跑 `apps/server/src/index.ts` | Electron 執行檔＋`ELECTRON_RUN_AS_NODE=1` 跑 `Resources/server/index.mjs` |
| `.env` | 專案根目錄（或 `CGEL_ENV_FILE`） | `~/Library/Application Support/CycleEagleEye/.env`；程式讀檔後放進子程序 env（不覆寫已有的環境變數，同 `--env-file-if-exists`） |
| 資料 | `data/` | `<userData>/data/`（傳 `DATA_DIR`） |
| 網頁、`.env.example` | `apps/web/dist`、根目錄 | `Resources/web`、`Resources/.env.example`（傳 `CGEL_WEB_DIST`、`CGEL_ENV_EXAMPLE`、`CGEL_APP_ROOT`） |
| BRouter | `scripts/brouter-start.sh`，路網要先 `npm run brouter:setup` | 主行程直接 spawn `Resources/jre/bin/java`；台灣路網第一次開啟時下載到 `<userData>/data/brouter/segments4` |
| 紀念影片 | 看 `.env`（`RECAP_VIDEO_ENABLED=1` 開啟） | 安裝包已內建唯讀套件 `Resources/video-pack`（傳 `VIDEO_PACK_BUNDLED_DIR`），啟動驗證通過即預設 `RECAP_VIDEO_ENABLED=1` 開箱即用（無效時降級為 `0` 並記 log）；`VIDEO_PACK_DIR=<userData>/video-pack` 保留給設定頁下載更新版，不複製到 userData 避免佔雙份空間，使用者下載版本較新時優先採用 |
| 影片工具（FFmpeg 等） | 用 `node_modules` 裡的與 `FFMPEG_PATH`，不下載 | 不在安裝包裡；server 啟動時從 npm 官方網址下載固定版本到 `<userData>/video-tools/<版本>/`（傳 `VIDEO_TOOLS_DIR`），sha512 相符才用（`apps/server/src/videoTools/`） |

路網下載（`src/brouterDownload.ts`、`src/brouterManager.ts`）：來源同 `scripts/brouter-setup.sh`。先下到 `<userData>/data/brouter-download/`，
四個檔都完成才整個搬成 `segments4`。已完成的檔重試時不重下。

下載進度怎麼讓 server 知道：主行程把 `BrouterSetupFile`（`packages/shared/src/setup.ts`）寫到 `<userData>/data/brouter-setup.json`，
路徑用環境變數 `CGEL_BROUTER_SETUP_FILE` 傳給 server。選檔案而不是 IPC：server 會被重新啟動（設定頁存檔、當掉），檔案不用重送；
檔案裡有主行程的 PID，程式當掉沒刪檔時 server 看到 PID 不在就忽略。下載完成、開始啟動 Java、程式結束都會刪掉這個檔。

- 系統狀態：`brouter: "downloading"`、`brouterDownloadPercent: 37` → 網頁顯示「路網下載中 37%」。
- 規劃路線：回 503 `engine_downloading`「台灣路網下載中（37%），下載完成後就能規劃路線。」
- 下載失敗：儀表板底部進度列與選單列有「重試下載台灣路網」；Java 停了則是「重新啟動路線引擎」。

server 的執行方式（`config.runtimeMode`，系統狀態的 `server.mode`）：`CGEL_PACKAGED=1` → `packaged`；否則 `CGEL_SUPERVISED=1`（桌面程式啟動）→ `desktop`；其他（`npm start`、`npm run dev`）→ `dev`。
`dev` 時路線引擎連不上的說明是「在終端機執行 `npm run brouter:start`」；`desktop`、`packaged` 是「請從選單列車輪圖示重新啟動，或結束後再打開程式」。
`packaged` 時系統狀態不執行 `git rev-parse`（沒裝 Xcode 命令列工具的 Mac 會跳安裝視窗），版本與 commit 從打包時寫入的 `Resources/server/package.json`（`version`、`gitCommit`）讀。

監聽位址：安裝包的 server 預設 `HOST=127.0.0.1`（userData 的 `.env` 寫了 `HOST` 才照寫的）。ad-hoc 簽章的 App 在 `0.0.0.0` listen 時，
開了防火牆的 Mac 會問「是否接受傳入連線」；本機視窗與 Tailscale Funnel（tailscaled 轉到 `127.0.0.1`）只需要 loopback。
手機只在 https 開放定位，區網的 `http://192.168.x.x` 車手頁本來就不能回報位置，所以不需要區網直連。開發模式維持 `0.0.0.0`。

簽章：ad-hoc（`identity: "-"`），沒有 hardened runtime。從網路下載後 Gatekeeper 會擋，正式發布要 Developer ID 簽章＋公證。
