# CycleEagleEye（Garmin Edge Connect IQ 儀表板資料欄位）

讓 Garmin Edge 車手使用內建騎乘模式時，透過加在資料頁上的 **Connect IQ 資料欄位**（建議設為 1 格整頁資料頁），自動回報位置、速度、海拔、方向、心率、功率與迴轉到 CycleEagleEye 伺服器，同時在車錶上即時查看大字體 90 秒功率走勢圖、坡度、相對風向、單圈 NP 與時間、總距離、目前時間以及車隊聊天室。

網路請求會經由藍牙交給車手手機上的 Garmin Connect App 轉發，正式環境伺服器必須使用 **HTTPS**（例如 Tailscale Funnel）。

---

## 儀表板版面（自動依欄位高度切換）

欄位會依 Garmin 分配的高度自動切換三種顯示模式：

- **整頁模式**（建議設成 **1 格整頁資料頁**，欄位高度 ≥ 螢幕高度的 75%）：
  - **標頭**：左側以大字體顯示 3 秒平均功率（無功率計時為 `-- W`）；右側以單行色塊標籤顯示 Coggan 7 區與上下限瓦數（例如 `Z4 225-263`、`Z7 375+`；FTP 優先讀取裝置 `UserProfile`，讀不到時備援使用設定中的 `FTP（W）`，皆未設定則不顯示區間並提示 `Set FTP in app settings`，絕不用假值）。
  - **90 秒功率走勢圖**：每秒一根直條，依該秒所屬區間上色、每個區間等高（分段線性 Y 軸，上限 200% FTP）、目前區間上下限加粗並在右側標出色條與分界瓦數，時間軸標示 `-90s`／`now`；缺值秒數留白不補 0，無功率時顯示 `No Power`。
  - **2×2 四格**：`SPD`（單位 `km/h`，右上附相對風向箭頭與風速：紅逆風 `H`／綠順風 `T`／橘側風 `C`，時速低於 3 km/h 不畫箭頭）、`CAD`（`rpm`）、`HR`（`bpm`）、`GRADE`（`%`）；數值盡量填滿各格。
  - **底部列**：顯示 `Lap NP`（`W`）＋單圈時間（按 Lap 鍵重算，拿不到顯示 `--`）、`DIST`（`km`）、`TIME`（目前 24 小時制時間 `HH:MM`）；若 `整頁下半部` 設為 `聊天` 且收到車隊訊息，則改顯示最新聊天訊息（新訊息黃底高亮 30 秒，機械故障紅底醒目標示）。
  - **訊號中斷警示條**：手機斷線、配對失效或長時間未上傳時於底部顯示警示條（正常時不佔版面）。
- **半頁模式**（高度 ≥ 120 px 且 < 螢幕高度 75%，保留支援）：
  - 精簡標頭＋90 秒功率走勢圖（省略右側瓦數數字）＋第一排（速度・踏頻・心率）＋第二排（風・坡度・總距離・單圈 NP＋單圈時間）。
- **小格模式**（高度 < 120 px 或寬度 < 160 px）：
  - 精簡顯示 3 秒功率與區間色條／標籤。

---

## 設定說明（Garmin Connect App）

在手機打開 **Garmin Connect App → 裝置 → 外觀／活動與應用程式管理 → 資料欄位 → CycleEagleEye → 設定**：

| 設定項目 | 說明 | 預設值 |
| --- | --- | --- |
| **配對碼**（`pairingCode`） | 從約騎活動加入頁取得的 6 位數配對碼 | （空） |
| **FTP（W）**（`ftpW`） | 手動 FTP 備援（1–600 W）；優先採用裝置 `UserProfile` FTP，讀不到時（例如 Edge 530 / 830 / 1030 Plus）改用此值；`0` 表示未設定（不顯示功率區間） | `0` |
| **整頁下半部**（`bottomMode`） | 選擇 `聊天`（顯示最新訊息）或 `留白`（固定顯示底部三欄數據） | `聊天` |
| **伺服器**（`serverUrl`） | 伺服器網址（若打包時已內建正式網址，通常不用改） | 由 `local.properties` 決定 |

---

## 建議設定方式（1 格整頁資料頁）

為了讓車手在騎乘中以最大字體清楚查看 3 秒功率、90 秒走勢圖、四格數據與目前時間，**建議建立獨立的「1 格整頁」資料頁來放置「CycleEagleEye」**：

1. 在 Garmin Edge 進入你使用的 **騎乘模式（活動設定檔） → 資料畫面 → 新增畫面 → 資料畫面**。
2. 版面選擇 **1 個欄位（整頁）**。
3. 點選該欄位格子，類別選 **Connect IQ → CycleEagleEye**。
4. 騎乘中透過翻頁鍵在內建地圖頁與「CycleEagleEye」整頁儀表板之間切換。

> 註：實機測試顯示部分機型（例如 Edge 530）地圖頁下方欄位僅為細長格，畫面空間不足以顯示完整儀表板，細長格將自動退回精簡顯示（3 秒功率＋區間色條），因此建議改以獨立的 1 格整頁資料頁使用。

---

## 支援裝置（共 14 款，API 3.3+）

本資料欄位以 `minApiLevel="3.3.0"` 透過 `monkey.jungle` 條件編譯，同時支援新款 API 5.0+ 與舊款 API 3.3 Edge 車錶：

### 即時前景模式（API 5.0+，11 款）
支援於前景直接呼叫 `Communications.makeWebRequest()`，約每 **10 秒**上傳遙測、每 **15 秒**更新儀表板（FTP、風況、聊天室）：
- **API 6.0.0**：Edge 540、Edge 840、Edge 1040
- **API 6.0.3**：Edge 550、Edge 850、Edge 1050、Edge 1060、Edge Explore 3、Edge Explore 3 Plus、Edge MTB
- **API 5.1.0**：Edge Explore 2

### 背景批次模式（API 3.3，3 款）
- **API 3.3.x**：**Edge 530、Edge 830、Edge 1030 Plus**

> **Edge 530 / 830 / 1030 Plus 的平台限制與差異（CIQ 3.3）**：
> - Connect IQ 3.x 資料欄位**不允許於前景呼叫網路請求**（強制透過 `Toybox.Background` Temporal Event 經 Garmin Connect App 轉送），Garmin 系統限制背景事件最短間隔為 **5 分鐘（300 秒）**。
> - **位置回報改為每 5 分鐘批次上傳**：騎乘中前景每 15 秒取樣並存入佇列（佇列容量 240 筆，可緩衝約 60 分鐘離線軌跡），每次背景喚醒一次上傳最多 25 個點（完整涵蓋該 5 分鐘軌跡）。
> - **觀戰室效果**：觀戰室會每 5 分鐘收到一批軌跡並跳至最新位置；因伺服器目前以 30 秒判定在線，兩批之間光點會暫時變暗，但**重播、回顧、爬坡／衝刺榜與累計里程**皆完整保留該 5 分鐘內所有軌跡點。
> - **儀表板更新頻率**：本地感測器數據（3 秒功率、單圈 NP、心率、踏頻、時速、平均時速、距離、平滑坡度、計時與現在時間）仍**每秒即時更新**；需連網取得的 **FTP、風況與聊天室** 則於配對成功當下立即取得一次（7 色功率走勢圖立即啟用），之後每 **5 分鐘**隨遙測上傳一併同步更新（而非 540+ 的每 15 秒）。
> - **完成約騎探測**：亦配合 5 分鐘背景週期執行（而非 540+ 的每 60 秒）。
> - **較舊機型**（Edge 520 / 820 / 1000 / 130 等 API 3.2 以下）因背景程序不支援 `Application.Storage` 或記憶體不足，不支援。

---

## 事前準備

### 1. 安裝 Connect IQ SDK 與 Java

1. 安裝 [Garmin Connect IQ SDK Manager](https://developer.garmin.com/connect-iq/sdk/)，下載 SDK（本專案使用 9.3.0 開發測試）與上述 Edge 裝置檔。
2. 安裝 Java 21（macOS 可用 `brew install openjdk@21`，建置腳本會自動偵測 `/opt/homebrew/opt/openjdk@21/bin`）。

### 2. 產生開發者金鑰（**不可 commit 進 repo**）

建議放在 `~/.garmin/developer_key.der`（建置腳本預設會讀取此路徑，也可用環境變數 `GARMIN_DEV_KEY` 覆寫）：

```bash
mkdir -p ~/.garmin
openssl genrsa -out ~/.garmin/developer_key.pem 4096
openssl pkcs8 -topk8 -inform PEM -outform DER \
  -in ~/.garmin/developer_key.pem \
  -out ~/.garmin/developer_key.der \
  -nocrypt
chmod 600 ~/.garmin/developer_key.pem ~/.garmin/developer_key.der
```

### 3. 設定預設伺服器網址（選填，**不可 commit**）

上架正式版或編譯給車友側載時，可在 `apps/garmin/local.properties`（已被 `.gitignore` 忽略）寫入你的正式 HTTPS 網址，車手安裝後就不需要手動輸入伺服器網址：

```properties
cgel.serverUrl=https://your-server.example.com
```

若未建立 `local.properties`，預設伺服器網址為空，欄位會提示「請設定伺服器網址」（車手仍可在 Garmin Connect App 設定中手動填入）。

---

## 建置與測試

### 建置 `.prg`（模擬器或側載用）

```bash
apps/garmin/scripts/build.sh edge530
# 產出：apps/garmin/bin/cgel-garmin-edge530.prg

apps/garmin/scripts/build.sh edge540
# 產出：apps/garmin/bin/cgel-garmin-edge540.prg

apps/garmin/scripts/build.sh edge1050
# 產出：apps/garmin/bin/cgel-garmin-edge1050.prg
```

### 建置 `.iq`（上架 Connect IQ 商店用）

```bash
apps/garmin/scripts/build.sh --export
# 產出：apps/garmin/bin/cgel-garmin.iq（含全部 14 款支援裝置、Release 簽章）
```

### 執行 Connect IQ 單元測試

1. 啟動模擬器：
   ```bash
   SDK="$(cat "$HOME/Library/Application Support/Garmin/ConnectIQ/current-sdk.cfg")"
   "$SDK/bin/connectiq"
   ```
2. 建置測試檔並執行：
   ```bash
   export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"
   apps/garmin/scripts/build.sh --test edge540
   "$SDK/bin/monkeydo" apps/garmin/bin/cgel-garmin-edge540-test.prg edge540 -t
   ```

### 模擬器端到端測試

1. 啟動本機測試 server（使用獨立 port 3350 與暫存 `DATA_DIR`，避免影響正式 server）：
   ```bash
   PORT=3350 ADMIN_PASSCODE=test-pass DATA_DIR="$TMPDIR/garmin-e2e" npx tsx apps/server/src/index.ts
   ```
2. 在 Connect IQ 模擬器選單關閉 **Settings → Use Device HTTPS Requirements**（允許連線 `http://127.0.0.1:3350`）。
3. 編譯並載入資料欄位：
   ```bash
   apps/garmin/scripts/build.sh edge540
   "$SDK/bin/monkeydo" apps/garmin/bin/cgel-garmin-edge540.prg edge540
   ```
4. 在模擬器選單 **File → Edit Persistent Storage → Edit Application.Properties data** 填入：
   - `serverUrl`：`http://127.0.0.1:3350`
   - `pairingCode`：從活動加入頁取得的 6 位數配對碼
5. 在模擬器選單 **Simulation → Activity Data** 點擊播放（或載入 GPX/FIT 檔），即可在 `GET http://127.0.0.1:3350/api/events/<eventId>/snapshot` 看到 `source: "garmin"` 且位置持續移動。
6. 若想檢視記憶體用量，可在模擬器選單開啟 **File → View Memory**。

---

## USB 側載到實機（測試用）

1. 依你的車錶型號編譯 `.prg`（例如 `apps/garmin/scripts/build.sh edge530` 或 `edge1040`）。
2. 用 USB 線連接 Garmin Edge 至電腦：
   - **macOS**：
     - **Edge 530 / 830 / 1030 Plus**：採 USB 大量儲存模式，Finder 可直接掛載 `GARMIN` 磁碟。
     - **Edge 540 / 840 / 1040 / 1050 等新款**：採 MTP 模式，macOS Finder 無法直接掛載，請使用 **[OpenMTP](https://openmtp.ganeshrvel.com/)** 或 Android File Transfer 連接。
   - **Windows**：檔案總管會直接顯示裝置儲存空間。
3. 將 `apps/garmin/bin/cgel-garmin-<device>.prg` 複製到車錶的 `GARMIN/APPS/` 資料夾，安全退出並拔線。
4. 在車錶的騎乘模式 → 資料畫面 → 新增「Connect IQ」欄位 → 選擇「CycleEagleEye」。
5. 打開手機 **Garmin Connect App → 裝置 → 外觀／活動與應用程式管理 → 資料欄位 → CycleEagleEye → 設定**，輸入 6 位數配對碼。

---

## 上架 Connect IQ 商店步驟（給主辦人／維護者）

1. **準備開發者帳號**：前往 [Connect IQ Developer Portal](https://apps.garmin.com/developer/dashboard) 以 Garmin 帳號登入並完成開發者驗證。
2. **設定正式伺服器網址並打包 `.iq`**：
   - 在 `apps/garmin/local.properties` 填入你的正式 HTTPS 網址（例如 `cgel.serverUrl=https://your-server.example.com`）。
   - 執行 `apps/garmin/scripts/build.sh --export`，產生 `apps/garmin/bin/cgel-garmin.iq`。
3. **上傳與填寫商店資訊**：
   - 在 Developer Portal 點選 **Upload a New App**，上傳 `cgel-garmin.iq`。
   - 類別選擇 **Data Field**，語言勾選繁體中文（與英文）。
   - 貼上下方的商店說明草稿，並上傳從模擬器（建議 Edge 540 與 Edge 1050）截取的圖片與應用程式圖示。
   - 送出審查（通常約 1–3 個工作天；也可先設為 Beta App 供內部測試）。
4. **取得商店網址並設定到 server**：
   - 通過審查後，從商店頁面取得網址：`https://apps.garmin.com/apps/<app-store-uuid>`。
   - 填入主機 `.env` 的 `GARMIN_STORE_URL=https://apps.garmin.com/apps/<app-store-uuid>` 並重啟 server，加入頁就會自動顯示「到 Garmin 商店安裝」按鈕。

---

## Connect IQ 商店文案草稿（中文）

### 應用程式名稱
`CycleEagleEye`

### 簡短說明（Short Description）
`搭配「CycleEagleEye」約騎觀戰室，騎乘中自動將位置、速度、海拔、心率、功率與迴轉回報給同行車友與觀戰親友。`

### 詳細說明（Description）
```text
「CycleEagleEye」是專為公路車團騎與約騎活動設計的即時位置回報資料欄位。

【使用方式】
1. 透過主辦人分享的約騎邀請連結加入活動，取得 6 位數配對碼。
2. 在 Garmin Edge 騎乘資料頁加入「CycleEagleEye」資料欄位。
3. 開啟手機 Garmin Connect App → 裝置 → 資料欄位 → CycleEagleEye → 設定，填入 6 位數配對碼並儲存。
4. 照常使用 Edge 內建騎乘模式按下開始計時，系統就會自動回報即時位置與騎乘數據。

【功能與隱私保護】
- 僅在活動開始前 30 分鐘至活動結束時間之間，且車錶計時器啟動時才取樣與回報。
- 活動時間結束或主辦人結束活動後立即清空暫存並停止回報，重新開機也不會恢復。
- 斷線時於記憶體暫存最多約 10 分鐘軌跡，恢復藍牙／網路連線後自動補傳。
- 不需要額外背景定位 App，直接在原本的騎乘畫面即可查看上傳狀態。

【系統需求】
- 支援即時回報（API 5.0+）：Edge 540 / 840 / 1040 / 550 / 850 / 1050 / 1060 / Explore 2 / Explore 3 / MTB。
- 支援背景批次模式（API 3.3，每 5 分鐘批次上傳一次並同步儀表板）：Edge 530 / 830 / 1030 Plus。
- 騎乘時需與手機 Garmin Connect App 保持藍牙連線以透過手機網路傳送資料。
```

### 商店截圖建議清單
1. **Edge 1040 / 1050（整頁儀表板）**：顯示大字體 3 秒功率、90 秒 7 色功率走勢圖、2×2 四格數據與底部單圈 NP／距離／目前時間（或即時聊天室）。
2. **Edge 530 / 540（整頁儀表板）**：顯示 246×322 螢幕下的大字體整頁版面（白底／黑底）。
3. **Garmin Connect App 設定頁**：顯示「配對碼」、「FTP（W）」與「整頁下半部（聊天／留白）」設定。
4. **3D 觀戰室搭配示意圖**（選填）：呈現車錶回報後在觀戰室地圖上出現光點的效果。

---

## 程式碼架構

核心邏輯與畫面完全分離，所有純計算模組皆無 `WatchUi` / `Graphics` 依賴，便於單元測試與控制 128 KB DataField 記憶體上限：

- `source/CgelLogic.mc`：既有純函式（網址／配對碼正規化、64 位元 `Long` 毫秒轉換、弧度轉 0–360 度、時段判斷、指數退避、409 分類、`TelemetryReport` JSON 組裝）。
- `source/CgelQueue.mc`：240 筆固定容量環狀佇列（平行陣列結構）。
- `source/CgelStore.mc`：`Application.Storage` 抽象層（保存配對資訊與已結束的 `eventId` 清單）。
- `source/CgelHttpClient.mc`：HTTP 介面與 API 5.0+ 前景實作 `CgelCommHttpClient`（`(:modern)`，使用 `Communications.makeWebRequest` 執行 `postJson` 與 `getJson`）。
- `source-ciq3/CgelBackground.mc`：CIQ 3.3 專用背景網路實作（僅編譯進 Edge 530／830／1030 Plus）：`CgelBackgroundHttpClient` 排程一次性 `Time.Moment` Temporal Event（最短 5 分鐘）並透過 `Application.Storage` 傳遞批次請求；`CgelPostService`（`(:background)`，32 KB 背景 VM）執行批次 POST 並於同一喚醒內串接 `GET riderDash`，經 `Background.exit()` → `onBackgroundData()` 回傳前景。
- `source/CgelSession.mc`：配對、取樣（API 5.0+ 每 2.5 秒／CIQ 3.3 每 15 秒）、上傳、退避、409 處理與儀表板資料同步（共用單飛 HTTP 限制，不 import `WatchUi` / `Graphics`）。
- `source/CgelDashLogic.mc`：儀表板純函式（整頁／半頁／小格版面判斷、Z1–Z7 功率區間與 90 秒走勢圖分段線性 Y 軸、相對風向與箭頭角度計算、單圈時間／24 小時制時鐘／距離格式化、訊號中斷警示）。
- `source/CgelMetrics.mc`：即時指標估算（3 秒滾動平均功率、90 秒功率走勢環形緩衝、單圈 NP 與單圈時間含 Lap／Start／Reset 重算、50–100 m 距離視窗平滑坡度估算）。
- `source/CgelDashState.mc`：`API.riderDash` 回應解析與記憶體狀態（FTP、風況、最多保留 5 則聊天與 30 秒新訊息高亮）。
- `source/GodEyeRiderView.mc`：`WatchUi.DataField` 自適應儀表板畫面層（整頁／半頁／小格、90 秒 7 色功率走勢圖、風向向量箭頭、底部單圈 NP／距離／24 小時制時鐘與 2 行換行聊天室）。
- `source/GodEyeRiderApp.mc`：`Application.AppBase` 進入點（同步 `serverUrl`、`pairingCode`、`bottomMode` 設定）。
- `source/CgelTests.mc`、`source/CgelDashTests.mc`：Connect IQ `(:test)` 單元測試與最壞情況記憶體／渲染測試（正式建置自動排除）。
