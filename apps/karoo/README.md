# Karoo 擴充（apps/karoo）

Karoo 3 上的約騎擴充：配對車手、上傳遙測、在地圖上看車友。獨立的 Gradle 專案，和 npm workspaces 無關。

## 模組

| 模組 | 內容 | 需要 |
|---|---|---|
| `core` | 純 Kotlin/JVM：契約模型（對齊 `packages/shared/src/schemas.ts`）、API 用戶端、上傳狀態機（未配對 → 待開始 → 上傳中 → 已結束）、斷線暫存與退避、快照輪詢、路線載入、地圖投影 | JDK 17+ |
| `app` | Android：Karoo 擴充服務、感測器訂閱、Karoo 地圖圖層、設定 / 配對畫面、車友地圖畫面 | Android SDK、karoo-ext 權杖 |

## 需要準備

1. **JDK 17 以上**（本機有 Homebrew `openjdk@21`）。
2. **Android SDK**（platform 34、build-tools）。最簡單是裝 Android Studio；或只裝命令列工具：
   ```bash
   brew install --cask android-commandlinetools
   sdkmanager "platforms;android-34" "build-tools;34.0.0" "platform-tools"
   ```
   然後在 `apps/karoo/local.properties`（已 gitignore）寫 `sdk.dir=/path/to/sdk`，或設定 `ANDROID_HOME`。
   本機：`sdk.dir=/opt/homebrew/share/android-commandlinetools`。
3. **karoo-ext**（擇一）：
   - **從原始碼建置（建議，不需要權杖）**：`./scripts/build-karoo-ext.sh`。它把 karoo-ext 原始碼（`<repo>/vendor/karoo-ext`，沒有就從官方 GitHub clone 固定 commit）複製到暫存目錄，執行 `:lib:publishToMavenLocal`，發佈 `io.hammerhead:karoo-ext:1.1.9` 到 `~/.m2`。建置會先查 `mavenLocal()`（只限 `io.hammerhead`）。
   - **GitHub Packages**：即使公開也必須驗證。建立只勾 `read:packages` 的 classic 權杖，在 `apps/karoo/local.properties` 寫 `gpr.user=…`、`gpr.key=…`（或 `~/.gradle/gradle.properties`、環境變數 `GPR_USER` / `GPR_KEY`）。不要 commit。
4. **預設伺服器網址（選填，強烈建議）**：建置前在 `apps/karoo/local.properties`（已 gitignore，不可寫進任何會 commit 的檔案）加上：
   ```properties
   cgel.serverUrl=https://demo-mac.example.ts.net
   ```
   建置時會寫入 `BuildConfig.DEFAULT_SERVER_URL`。未配對畫面會把網址欄位收合為一行小字「伺服器：…（變更）」，讓車手在車錶上只需要輸入 6 位數配對碼；必要時點「變更」仍可手動修改網址，設定畫面也會提供「恢復預設網址」按鈕。另外若上次存的是本機 loopback 網址（`127.0.0.1`、`localhost`、`10.0.2.2`），有設定預設網址的建置在開啟時會自動改回預設並提示。未設定時則維持顯示網址輸入框。

## 建置與測試

```bash
cd apps/karoo
./gradlew :core:test -PcoreOnly   # 只跑 JVM 單元測試，不需要 Android SDK 與權杖
./gradlew :core:test :app:assembleDebug
# APK：app/build/outputs/apk/debug/app-debug.apk
```

Gradle 需要本機 socket，在 Claude Code 的沙盒裡跑不起來，要在沙盒外執行。

`app` 建置時會產生 1552 個地圖圖示資源（`generateRiderIcons`：20 色 × A–Z/0–9 × 在線/離線，加上底圖與字形），約增加 1 MB APK、clean build 約 9 秒。

## 本機端到端測試（不需要公開網址）

1. 在 repo 根目錄啟動測試伺服器：`cd apps/server && PORT=3340 ADMIN_PASSCODE=<測試值> DATA_DIR=$TMPDIR/e2e-data npx tsx src/index.ts`
2. `adb reverse tcp:3340 tcp:3340`，車錶上的網址填 `http://127.0.0.1:3340`。App 只對 127.0.0.1 / localhost 允許明文（`res/xml/network_security_config.xml`），其他網址必須 https。
3. 以主辦人身分建立活動、取得邀請 token、加入車手拿配對碼；`POST /api/events/<id>/simulator` 可放假車手；要測試相對風向時先打一次 `GET /api/events/<id>/weather` 預熱伺服器天氣快取。
4. 測試快速發話（僅 debug 版有效，直接走 `CgelExtension.onBonusAction`）：
   ```bash
   adb shell am startservice -n com.cgel.karoo/.extension.CgelExtension \
     -a com.cgel.karoo.DEBUG_BONUS_ACTION --es actionId quick-left
   ```
   可用的 `actionId`：`quick-ok`、`quick-turn_wait`、`quick-left`、`quick-right`、`quick-look`、`quick-pull`、`quick-custom-1`、`quick-custom-2`、`quick-custom-3`。
5. 診斷 log：`adb logcat -s cgel cgel-http cgel-speed`（`cgel-http` 只記方法、狀態碼、回應大小，不記網址與 token）。
6. **測完務必把車錶的網址改回預設，或按「恢復預設網址」**：避免實機測試留下的 `http://127.0.0.1:…` 蓋掉正式伺服器網址（有 `cgel.serverUrl` 的建置開啟時也會自動把 loopback 網址改回預設）。

這台 Mac（Darwin 27）上的 adb 37.0.1 server 會隨機 abort（`libunwind: invalid compact unwind encoding`），`adb reverse` 會跟著消失；執行 adb 前加上 `ADB_MDNS=0` 可避開（遇到中斷時 `ADB_MDNS=0 adb kill-server; ADB_MDNS=0 adb start-server` 再重設 reverse）。

## 安裝到 Karoo 3（側載）

1. Karoo：Settings → About，連點 Build number 開啟開發者選項，再到開發者選項開啟 USB debugging。
2. USB 接電腦，`adb devices` 看得到裝置。
3. `adb install -r app/build/outputs/apk/debug/app-debug.apk`
4. 在 Karoo 的 App 列表打開「CycleEagleEye」，輸入主辦人給的網址與手機上的 6 位數配對碼。連不上時先檢查設定畫面的伺服器網址，或按「恢復預設網址」。
5. 地圖圖層：Karoo 的地圖頁面設定裡啟用「CycleEagleEye」圖層（依 Karoo 版本，位置可能在 Extensions 設定）。圖層會畫活動路線與其他車友（顏色 + 名字首字；名字不是英數字開頭時是純色圓點，並顯示方向）。
6. 資料欄位：在 Karoo 的「設定檔」→ 選擇設定檔 →「個資料頁面」→「新增欄位」→ 捲動至「CycleEagleEye」分類，精簡為 2 個欄位：
   - **約騎儀表板**（`dash-combined`）：依格子尺寸自動切換四種版面。
     - **整頁（例如 `480×800 px`）** 顯示 3 秒功率、90 秒功率走勢、速度與風向、踏頻、心率和坡度。底部由左至右是單圈 NP（W）、總距離（km）和單圈時間（`MM:SS`，滿一小時顯示 `H:MM:SS`）。
     - **半頁（例如 `478×405 px`）** 在功率走勢下方顯示兩排指標，右下角的單圈 NP 下方有單圈時間。
     - **地圖頁 1 欄置頂（`474×191 px`）** 將功率與走勢圖並排，底排顯示總距離、坡度、單圈 NP 和單圈時間。
     - **極矮或窄格（高 < 120 px 或寬 < 260 px，例地圖頁 2×2 四格）**：單行精簡文字 `245W 32.4 1.2% 逆4.2`。
     - **心率依區間上色**：優先讀取 Karoo 使用者設定檔的 `heartRateZones`；未設定區間時以 `maxHr` 百分比（`<60%` / `60–70%` / `70–80%` / `80–90%` / `≥90%`）估算 5 區；連 `maxHr` 都沒有則不上色。色系與功率錶一致（Z1 灰、Z2 藍、Z3 綠、Z4 橘、Z5 紅）。
     - 無功率計時以 Karoo 串流狀態（`Idle`／`Searching`／`NotAvailable`）判別，顯示 `--` 與灰色空錶，絕不顯示 `0`；只有在功率感測器實際連線串流（`Streaming`）且讀數為 0 W 時才顯示 `0`。
   - **約騎聊天**（`dash-chat`）：依欄位高度顯示最新 1–5 則訊息；依發話者底色區分（車手淺藍、主辦人淺橘、觀眾白底，自己發的名字加粗），新訊息於左側標示黃色粗線 30 秒，機械故障於左側標示紅色粗線與紅字。
   - 若舊設定檔曾加入已移除的欄位（如所在集團、功率轉速錶等），更新後 Karoo 會以「未知」佔位格顯示，不會閃退；點該格按垃圾桶刪除或改選上述欄位即可。
7. 資料頁「儀表板大、聊天小」設定步驟（實機查證）：
   - Karoo 3 資料頁放 2 個圖形欄位時，**不支援手動拖拉分隔線調高度，也沒有 50/50 版面**，系統固定配給 **上格約 35%（`478×212 px`）、下格約 65%（`478×405 px`）**。
   - 要讓儀表板放大佔約 2/3、聊天佔約 1/3：新增「資料」頁面時，**先勾選「約騎聊天」再勾選「約騎儀表板」**（讓聊天在上格、儀表板在下格）；若原本已經放反，在頁面編輯畫面**長按「約騎儀表板」往下拖曳到下格**即可對調，再按右下「✓」儲存。
8. 把「約騎儀表板」放到地圖頁上方（實機步驟）：
   - Karoo 地圖頁最多可放 4 個資料欄位，且不支援手動拖拉調高度（無法設成單一欄位佔半頁 50%）；**單欄最大空間是只放 1 個欄位並置頂（`474×191 px`，佔騎乘區約 26%，下方約 74% 為地圖）**。
   - 步驟：主畫面左下「應用程式」→「設定檔」→ 選你的設定檔 →「個資料頁面」→ 右下「+」→ 選「地圖」→「確認」→ 展開「CycleEagleEye」只勾選 **約騎儀表板** → 右下「✓」→ 在地圖預覽點右側的 **`↑`** 按鈕將欄位移到地圖上方 → 右下「✓」儲存。
   - 若想在地圖頁同時看聊天，可再加 `約騎聊天` 等欄位（最多 4 欄，`2×2` 每格為 `236×125 px`，約騎儀表板會自動切為單行精簡顯示）。
9. 聊天不彈窗與快速發話回饋：
   - 收到別人的聊天訊息（含機械故障）**不會彈出 `InRideAlert`**，以免遮擋騎乘欄位；新訊息僅在 `約騎聊天` 欄位以左側黃色粗線（機械故障為紅色粗線）提示。
   - 快速發話按鍵（BonusAction）保留約 **1.5 秒**的短暫 `InRideAlert` 確認（「已送出：左轉」或失敗原因）作為按鍵回饋。
10. 快速發話按鍵（BonusAction）：本擴充註冊了六個固定動作「收到」「待轉」「左轉」「右轉」「注意路邊有妹子」「沒力了換人破風」，以及三個「自訂快速話 1」「自訂快速話 2」「自訂快速話 3」。
   - 自訂快速話可在「CycleEagleEye」設定畫面下方填寫（每則最多 30 字、自動去掉前後空白，換活動或重新配對都會保留）；沒填寫時按下會提示去設定填寫、不會送出訊息。
   - **注意：在 Karoo 綁定按鍵時，清單裡看到的是「自訂快速話 1」（～3），不是你填的內容**，因為 `extension_info.xml` 的 `BonusAction` 顯示名稱在安裝後不能動態更改。
   - **SRAM AXS 控制器（Bonus Button / Wireless Blips，依 Hammerhead 官方文件）**：Karoo 主畫面開啟「感應器（Sensors）」→ 選擇已配對的 **AXS Groupset** → 往下滑點選「Configure Controls」→ 實際按下想綁定的 Bonus Button 或 Blip → 選「Karoo Action」→ 選擇擴充動作並按「✓」儲存（可分別設定短按、長按或組合鍵）。
   - **Karoo 機身按鍵或騎乘中快捷選單綁定**：待實機確認（需搭配對應控制器或韌體選單確認實際入口）。

## 行為重點

- **只在 Karoo 記錄騎乘時上傳**（記錄中或暫停），且在活動開始前 30 分鐘到結束之間。儀表板（`API.riderDash`）同樣只在上傳中約每 15 秒輪詢一次（帶 `afterChatId`）。
- 約每 2.5 秒取樣一次；沒有感測器的欄位不送（不補 0）。斷線時暫存在記憶體（上限 1200 筆，約 50 分鐘，滿了丟最舊的），以 2 秒起、最多 60 秒的指數退避重送。
- 快速發話只送一次、失敗不重送，避免重複發話；未配對或沒有進行中的約騎時提示「沒有進行中的約騎」。
- **結束即停止**：伺服器回 `ride_ended`、快照狀態為 `ended`、或車錶時鐘到 `endsAt`（沒網路也一樣）時，立刻取消感測器訂閱、清空暫存、不再發任何請求，並以騎乘中提示與系統通知告知車手。已結束的活動記在私有儲存，重開機也不會恢復。
- `riderToken` 存在 app 私有的 SharedPreferences，manifest 關閉 `allowBackup`。
