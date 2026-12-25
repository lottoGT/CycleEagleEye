**繁體中文** | [English](README.en.md)

# CycleEagleEye

公路車約騎與 3D 觀戰室。

> 目前正在整個重寫，以下功能大多還在開發中。

車友出門騎車輕鬆回報位置，在家或上班的親友打開連結就能 3D 追車、看沿線即時路況、在聊天室加油；車友回話還會變成彈幕飛過畫面！

[![觀戰室精華：手機 3D 觀戰室即時顯示每位車友的時速與功率、名次、補給車與坡度圖（點擊觀看 V1 介紹影片）](docs/tutorial/media/v1-spectator.gif)](https://youtu.be/R3n94uPQCv4)

▶️ [看 V1 介紹影片（3 分 42 秒，YouTube）](https://youtu.be/R3n94uPQCv4)　畫面為示範資料，衛星底圖 EOX Sentinel-2 cloudless CC BY 4.0

- [我是車友：怎麼連上 →](#4-車友怎麼連上看這節就好)
- [我是主辦人：安裝與啟動 →](#5-主辦人安裝與啟動)
- [看五支教學影片一覽 →](#3-教學影片一覽中英字幕中文旁白)

---

## 2. 三種人 10 秒看懂

> 🖼️ [三種人一圖看懂圖示製作中]（預計路徑：`docs/tutorial/media/v1-roles.png`）

| 身分 | 只要做什麼 | 需不需要裝程式 |
|---|---|---|
| **主辦人** | 在自己的電腦打開 CycleEagleEye，畫路線、建立活動、傳連結 | 要（Mac 安裝包即可） |
| **車友** | 點邀請連結加入，選 Garmin／Karoo 車錶、Traccar App 或手機網頁回報位置 | 手機不用裝 Tailscale |
| **親友（觀戰者）** | 點觀戰連結打開瀏覽器，看 3D 追車、沿線即時 CCTV、發聊天加油 | 不用登入、不用裝任何東西 |

**隱私與結束保護**：活動結束時間一到，伺服器立刻停止接收定位；車手可預設隱藏起終點各 300 公尺，也能自由決定是否公開心率與功率。

---

## 3. 教學影片一覽（中英字幕＋中文旁白）

每支 1–4 分鐘，影片完成上架後會把連結補在這裡。

| 編號 | 主題 | 長度 | 連結 |
|---|---|---:|---|
| **V1** | 這是什麼（用途＋觀戰室實況） | 3:42 | [YouTube](https://youtu.be/R3n94uPQCv4) |
| **V2** | 主辦人：安裝與啟動 | 2:48 | （影片上架後補） |
| **V3** | 主辦人：設定密碼與選填金鑰 | 3:24 | （影片上架後補） |
| **V4** | 主辦人：開團、畫路線、傳連結 | 2:34 | [YouTube](https://youtu.be/lefQnYhlklY) |
| **V5** | 參加者：Karoo／Garmin 車錶與 Traccar 手機連線 | 2:43 | [YouTube](https://youtu.be/Q_flrTu2iqc) |
| **V6** | 補給車：司機分享位置、大地圖與聊天 | 2:08 | [YouTube](https://youtu.be/u2WOZMJ0yUs) |

---

## 4. 車友：怎麼連上（看這節就好）

> ▶️ [看 V5 車友連線教學（2 分 43 秒，YouTube）](https://youtu.be/Q_flrTu2iqc)：Karoo 0:40、Garmin 1:12、手機 Traccar 1:55

點開主辦人分享的**車手邀請連結**後，填寫名字、設定一組 4 字以上的「取回密碼」（換手機或重開網頁時找回身分用）、調整隱私開關並同意規則，就能選擇回報位置的方式。**車友的手機不用安裝 Tailscale**。

| 推薦順序 | 方式 | 優點與適合情況 |
|---:|---|---|
| **1（最推薦）** | **Garmin / Karoo 車錶** | 支援最完整：有專屬儀表板與路線／地圖整合，車錶上看得到聊天 |
| **2（沒車錶推薦）** | **Traccar Client App** | 免費 App，關閉手機螢幕也能背景回報，省電穩定 |
| **3（臨時用）** | **這支手機的網頁** | 免安裝，但螢幕必須一直開著並停留在網頁前景，比較耗電 |

<details>
<summary><b>各裝置詳細連線步驟（Garmin / Karoo / Traccar / 手機網頁）</b></summary>

1. **Garmin Edge 車錶**（Connect IQ 資料欄位名稱顯示為 **CycleEagleEye**）
   - 支援新款 API 5.0 以上機型：Edge 540、550、840、850、1040、1050、1060、Explore 2／3／3 Plus、Edge MTB（不支援舊款 Edge 530／830／1030）。
   - 第一次使用：從加入頁按鈕到 Connect IQ 商店安裝 **CycleEagleEye** 資料欄位（[詳細說明見 apps/garmin/README.md](apps/garmin/README.md)），並加進車錶資料頁或地圖頁上方。
   - 每次活動：打開手機 **Garmin Connect App → 裝置 → 你的 Edge → Connect IQ 應用程式 → CycleEagleEye → 設定**，貼上加入頁的 **6 位數配對碼**。騎車時手機帶著、藍牙開著即可。
2. **Hammerhead Karoo 3 車錶**（擴充名稱顯示為 **CycleEagleEye**）
   - 第一次使用：若主辦人有放置 APK，可從加入頁按「分享到 Hammerhead 安裝」，透過 Hammerhead App 連 Wi-Fi 自動安裝（或 USB `adb install`）。
   - 每次活動：打開 Karoo 上的 **CycleEagleEye**，輸入加入頁顯示的 **6 位數配對碼**；也可順手把活動路線分享到 Hammerhead 導航。
   - 支援地圖車友圖層、整合儀表板與聊天欄位；車錶只顯示聊天，發話請用手機網頁聊天室（詳細設定見 [apps/karoo/README.md](apps/karoo/README.md)）。
3. **Traccar Client App（iOS / Android）**
   - 在加入頁選「Traccar Client App」後點「開啟 Traccar 設定教學」，頁面提供 6 步驟引導：免費安裝 App → 一鍵帶入伺服器網址與專屬裝置識別碼 → 開啟「持續追蹤」與「永遠允許」背景定位 → 按「傳送位置」測試成功即可。騎完記得關掉「持續追蹤」。
4. **這支手機的網頁**
   - 選「這支手機的網頁」進入騎乘頁，允許瀏覽器定位權限即可（開騎前 30 分鐘開始回報）。騎車期間螢幕需保持常亮且留在前景；騎完按「完成約騎」即可停止。

</details>

---

## 5. 主辦人：安裝與啟動

> 🎬 [V2 主辦人安裝與啟動 GIF 製作中]（預計路徑：`docs/tutorial/media/v2-install.gif`）

> 🖼️ [白話架構圖製作中]（預計路徑：`docs/tutorial/media/v2-architecture.png`：主辦人電腦＝伺服器、Tailscale＝任意門、車友與親友用一般網址進來）

三條路，選一條：

| 路線 | 適合對象 | 做法與重點 |
|---|---|---|
| **① 下載安裝包（推薦）** | 想直接用的人 | Apple 晶片（M1 以後）Mac，下載 `.dmg` 拖進「應用程式」即可，**不用自己裝 Node 或 Java** |
| **② 請 AI 幫你裝** | 有用 Claude Code、Codex、Cursor 等 AI 助理的人 | 貼一句話給 AI，照 [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md) 安裝 |
| **③ 從原始碼安裝、改造** | 想看程式或改成自己要的樣子的人 | clone 後執行 `安裝-Mac.command`（MIT 授權，歡迎 DIY） |

Windows 與 Linux 的安裝包**製作中**；目前只能用原始碼腳本（**尚未實機測試**）。

### ① 下載安裝包（Mac，主流程）

需要：**Apple 晶片（M1 以後）Mac**、**macOS 13 以上**（紀念影片需要的工具標示 **macOS 15 以上**；macOS 13、14 沒有實測）、8 GB 記憶體以上、硬碟剩餘 **2 GB 以上**（安裝包 `.dmg` 約 285 MB，解壓後程式約 845 MB；第一次開啟再下載台灣路網約 70 MB 與影片工具約 8 MB）。Intel Mac 的安裝包製作中，請先走 ③。

1. 到 [Releases](https://github.com/<owner>/<repo>/releases/latest) 下載 `CycleEagleEye-<版本>-arm64.dmg`（附 `SHA256SUMS-<版本>.txt`）。
2. 點兩下 `.dmg`，把 **CycleEagleEye** 拖到旁邊的 **Applications（應用程式）** 資料夾，再退出安裝包。
3. 打開「應用程式」裡的 **CycleEagleEye**。第一次打開會被 macOS 擋下，照下面「強制打開」做一次即可。
4. 第一次開啟會進設定頁請你設**主辦人密碼**（必填）；同時會在背景自動下載台灣路網（約 68 MB，解壓約 71 MB），視窗底部看得到進度，下載完才能規劃路線，其他功能可以先用。
   另外也會在背景從 npm 官方網址下載**影片工具**（FFmpeg 等，約 8 MB），下載完才能產生紀念影片；安裝包本身不含 FFmpeg。離線時會自動重試，也可以在「設定」頁按「重試」。
5. **設定對外網址（四步引導）**：程式會自動偵測 Tailscale，照畫面引導安裝、登入，按一下就開啟對外網址。第一次使用時，會提示你到 Tailscale 網站按一下「啟用」。**車友與親友的手機不用安裝 Tailscale，只有主辦人的電腦需要**。

![對外網址四步引導：第一次到 Tailscale 網站按啟用](docs/tutorial/media/funnel-guide-approve.png)

![對外網址四步引導完成（圖中 demo-mac.example.ts.net 為示範網址）](docs/tutorial/media/funnel-guide-done.png)

程式開著，伺服器就開著；關閉視窗會縮到選單列的**車輪圖示**繼續跑，從選單列按「結束」才會停止。資料存在 `~/Library/Application Support/CycleEagleEye/`。

#### 第一次打開被擋下：「強制打開」

這是免費開源的個人專案，沒有購買付費的 Apple Developer 簽章與公證，所以第一次打開網路下載的安裝包時，macOS 會顯示「無法打開『CycleEagleEye』」或「Apple 無法驗證…」。這不是病毒，**請不要**關閉系統的 Gatekeeper 安全設定。

1. 按「完成」關掉提示（**不要**按「移到垃圾桶」）。
2. 打開 **「蘋果」選單 → 系統設定 → 隱私權與安全性**，往下捲到「安全性」。
3. 找到被阻擋的「CycleEagleEye」，按 **「強制打開」** 並輸入登入密碼確認（此按鈕在被擋下後約一小時內有效）。之後就能直接點兩下打開。

<details>
<summary><b>比對下載校驗碼（選用）</b></summary>

每個版本都附 `SHA256SUMS-<版本>.txt`。把 `.dmg` 與校驗碼檔放在同一個資料夾，在「終端機」執行：

```bash
cd ~/Downloads
shasum -a 256 -c SHA256SUMS-<版本>.txt   # 看到「…dmg: OK」就是正確的
```

</details>

### ② 請 AI 幫你裝

把這句話貼給會操作終端機的 AI 助理（Claude Code、Codex、Cursor 等）：

> 請照 https://github.com/<owner>/<repo> 的 DEPLOY_WITH_AI.md 幫我安裝 CycleEagleEye

AI 會照 [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md) 檢查你的 Mac、下載安裝包、比對 `SHA256SUMS`、裝進「應用程式」，再帶你走設定頁。規範禁止 AI 關閉 Gatekeeper 或代為登入 Tailscale，被擋下時會請你自己按「強制打開」。

### ③ 從原始碼安裝、改造（歡迎 fork／DIY）

本專案採 [MIT 授權](LICENSE)，**歡迎 clone 或 fork 回去改成自己要的樣子**（換成跑步、登山、划船，或改地圖與頭像都可以），回報問題與貢獻方式見 [CONTRIBUTING.md](CONTRIBUTING.md)。

<details>
<summary><b>從原始碼安裝步驟（Mac 點兩下精靈 / 下載清單 / Linux 與 Windows 說明）</b></summary>

#### 需要的電腦（從原始碼安裝）
- **Mac**（macOS 15 Sequoia 以上，Apple 晶片或 Intel 皆可；目前只在 Mac 實測）。
- 記憶體 8 GB 以上（本機編譯／執行紀念影片建議 16 GB）、硬碟剩餘 **6 GB 以上**（加裝本機 OSM 再多約 1 GB）。
- 管理者帳號（安裝 Homebrew、Node 24、Java 21、Tailscale 時需要）。

#### Mac：點兩下 `安裝-Mac.command`
1. 在 GitHub 按 **Code → Download ZIP** 解壓放到固定位置（或 `git clone https://github.com/<owner>/<repo>.git`）。裝好後**不要再搬動資料夾**。
2. 點兩下資料夾裡的 `安裝-Mac.command`（被擋下同樣到「隱私權與安全性 → 強制打開」，或用終端機執行 `bash 安裝-Mac.command`）。
3. 11 步安裝精靈每步都會用中文說明用途與大小，按 **Enter** 繼續、**s** 跳過、**q** 結束；已裝好的項目自動略過，紀錄存在 `data/logs/install.log`。

想先預覽不安裝任何東西：

```bash
bash 安裝-Mac.command --dry-run
bash 安裝-Mac.command --dry-run --assume-missing
```

裝完後會建立 `CycleEagleEye Dev.app` 啟動器（和安裝包版 `CycleEagleEye.app` 分開，可並存，但預設都用 3300 埠，**不要同時開**）。

#### 會下載哪些東西（Mac Apple 晶片實測）

| 名稱 | 用途 | 大小 |
|---|---|---|
| [Homebrew](https://brew.sh) | Mac 套件管理工具 | 約 0.5–1 GB（含 Command Line Tools，約略） |
| Node.js 24+（`brew install node`） | 執行伺服器、建置網頁 | 約 100–200 MB（約略；Node 本體 77 MB） |
| Java 21（`brew install openjdk@21`） | 執行 BRouter 路線引擎 | 333 MB（含相依套件） |
| [Tailscale](https://tailscale.com)（`brew install --cask tailscale-app`） | 產生對外 https 網址（Funnel） | 75 MB |
| npm 套件（`npm ci`） | 前後端與地圖等相依套件 | 485 MB |
| Electron | 桌面程式介面 | 259 MB |
| BRouter 與台灣路網（`npm run brouter:setup`） | 畫路線時自動貼著道路走 | 70 MB |
| 建置好的網頁（`npm run build`） | 儀表板、車手與觀戰頁面 | 13 MB |
| （選用）osmium-tool ＋ 本機台灣 OSM（`npm run osm:setup`） | 紀念影片 3D 地圖本機查詢，長路線不卡公用站 | 730 MB（下載 314 MB＋資料庫 416 MB） |

#### Linux 與 Windows（安裝包製作中；腳本尚未實測）
- **Linux（Ubuntu／Debian）**：`bash scripts/install/install-linux.sh`（支援 `--dry-run`）。**尚未在實機上測試**。
- **Windows**：先以系統管理員身分在 PowerShell 執行 `wsl --install` 安裝 WSL2（Ubuntu），在 Ubuntu 內照 Linux 步驟執行 `bash scripts/install/install-linux.sh`。視窗介面需 WSLg（Windows 11 內建），或執行 `npm start` 後用 Windows 瀏覽器開 `http://localhost:3300`。**尚未測試**。

</details>

### 更新、移除與外接硬碟

- **更新（安裝包版）**：有新版時，主辦人畫面最上方會出現通知，按「**立即更新**」就會下載、檢查簽章、換上新版並自動重新開啟；新版起不來會自動換回舊版。有進行中或 30 分鐘內要開始的活動、或正在產生紀念影片時不能安裝。也可以從選單「檢查更新…」手動檢查，或到「設定」頁關掉自動檢查。如果程式放在不能寫入的位置，會改為打開新版的 `.dmg`，請先結束程式，再把它拖進「應用程式」覆蓋；資料與設定不會遺失。
- **更新（原始碼版）**：在資料夾執行 `git pull` 後重跑 `安裝-Mac.command`。

<details>
<summary><b>怎麼移除（備份資料後移到垃圾桶）</b></summary>

**安裝包版**：
1. 從選單列車輪圖示按「結束」。
2. **先備份**：在 Finder 按 `⇧⌘G` 前往 `~/Library/Application Support/CycleEagleEye`，備份裡面的 `.env` 與 `data/*.sqlite`。
3. 將「應用程式」裡的 **CycleEagleEye** 拖到垃圾桶。
4. 將 `~/Library/Application Support/CycleEagleEye`（含 `.env`、`data/`、71 MB 路網、`video-tools/` 影片工具及若有下載更新版的 `video-pack/`）拖到垃圾桶。
5. 若要清乾淨，也可將 `~/Library/Logs/CycleEagleEye` 與 `~/Library/Caches`、`HTTPStorages`、`Preferences`、`Saved Application State` 底下名稱含 `com.cycleeagleeye.desktop`（改名前舊版為 `Cycle God's Eye Live` 與 `com.cyclegodseye.desktop`）的項目拖到垃圾桶。

**原始碼版**：點兩下專案資料夾裡的 `移除-Mac.command`（或 `bash 移除-Mac.command --dry-run` 預覽）。精靈會確認程式已結束、詢問是否備份成 zip 到「下載」、只針對 `data/install-manifest.txt` 記錄由精靈安裝的工具逐一詢問（預設保留），並把資料夾移到垃圾桶。

也可以請 AI 照 [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md) 的 D 段協助移除。

</details>

<details>
<summary><b>可以裝在外接硬碟嗎</b></summary>

- **程式與活動資料**：安裝包版固定存在內建硬碟 `~/Library/Application Support/CycleEagleEye/`；原始碼版可以把專案資料夾放在 **APFS**（或 Mac OS 擴充）格式的外接硬碟（exFAT／FAT／NTFS 不支援 symlink 會被擋下；活動進行中不要拔除，建議關閉硬碟休眠）。
- **紀念影片輸出位置**：不管是安裝包版或原始碼版，都可以在設定頁用「**選擇資料夾…**」直接把產出的紀念影片存到外接硬碟（見第 7 節）。

</details>

### 硬體與網路需求

主程式本身相當輕量，在 Apple Silicon Mac 上資源占用低，即時快照也**已啟用壓縮**（WebSocket `permessage-deflate` 與 JSON API 的 HTTP `gzip`），大幅降低**主辦人家中的網路上傳頻寬**需求。

- **建議硬體**：Apple Silicon（M1 以後）Mac、**8 GB 記憶體**即可順暢舉辦 200 人以內活動的即時追蹤；若同時要在電腦本機產出完騎紀念影片，建議 **16 GB 記憶體**以上。
- **實測環境**：Apple M6、32 GB 記憶體、macOS 27.0.1、Node.js v26.12.1，在本機隔離伺服器（`127.0.0.1`）以實際 20.8 km 路線、車手每 5 秒回報一次實測。

#### 觀眾人數對上傳頻寬（實測）

伺服器最多每秒廣播一次房間快照（`RoomSnapshot`），**已啟用壓縮**（WebSocket `permessage-deflate`，壓縮率約 83%–89%；HTTP 快照輪詢亦支援 `gzip`）。以下為車手走 HTTP 回報（模擬 Garmin／Karoo／Traccar，僅觀眾開 WebSocket）實測到的壓縮後實際傳輸頻寬：

| 車手人數 | 單筆快照大小（壓縮後／原始） | 10 位觀眾上傳頻寬 | 50 位觀眾上傳頻寬 | 200 位觀眾上傳頻寬 |
|---:|---:|---:|---:|---:|
| **10 人** | 約 1.2 KB（原始 7.2 KB） | 0.10 Mbps（12 KB/s） | 0.51 Mbps（62 KB/s） | 2.02 Mbps（247 KB/s） |
| **50 人** | 約 3.8 KB（原始 34.9 KB） | 0.31 Mbps（38 KB/s） | 1.55 Mbps（189 KB/s） | 6.20 Mbps（757 KB/s） |
| **200 人** | 約 19.0 KB（原始 139.0 KB） | 1.55 Mbps（189 KB/s） | 7.76 Mbps（948 KB/s） | 31.36 Mbps（3,828 KB/s） |

> - **家用網路建議**：已啟用壓縮後，10 人小團配 200 位觀眾只需約 **2.0 Mbps**；常見的 50 人約騎配 200 位觀眾只需約 **6.2 Mbps**；即使辦到 200 人大團配 200 位同時在線觀眾也只需約 **31.4 Mbps**，**一般家用網路上傳 50 Mbps（保留約 2 成餘裕）就能穩穩撐住 200 位車手＋200 位觀眾**。
> - **手機網頁車手也會收快照**：若車手使用手機網頁（而非 Garmin／Karoo／Traccar），手機本身也會連著 WebSocket 收即時快照，上傳頻寬計算需把手機網頁車手一起算進連線數（例如實測 50 位手機車手＋50 位觀眾＝100 條即時連線時為 **3.10 Mbps**；200 位手機車手＋200 位觀眾＝400 條即時連線時為 **61.96 Mbps**，此時建議上傳 100 Mbps 以上網路）。若有觀眾同時開啟沿線 CCTV 即時串流，也會額外增加上傳頻寬。

#### 車手人數對 CPU 與記憶體（實測）

以下為啟用壓縮後、車手每 5 秒回報一次並搭配 10–200 位觀眾 WebSocket 連線時的伺服器進程實測：

| 車手人數 | 單核 CPU 使用率 | 記憶體 RSS（平均／峰值） |
|---:|---:|---:|
| **10 人** | 0.6%–2.4% | 121–162 MB（峰值 166 MB） |
| **50 人** | 1.7%–6.2% | 131–234 MB（峰值 244 MB） |
| **200 人** | 5.6%–21.4%（車手全走 WS＋200 觀眾時 31.4%） | 180–288 MB（峰值 299 MB；400 條連線峰值 435 MB） |

#### 系統各項限制

- **車手人數上限**：每場活動預設 **200 人**，主辦人建立或編輯活動時最高可設至 **1,000 人**。
- **觀眾連線限制**：即時戰況 WebSocket 沒有寫死連線數上限，主要取決於主辦人的上傳頻寬（快照廣播最密每秒 1 次）；沿線 **CCTV 即時影像串流**則同時最多開啟 **6 支**攝影機上游、每支最多 **30 位**觀眾共用，每位觀眾最高 **2 fps**、單次串流最長 **10 分鐘**。
- **聊天室發言頻率與長度**：每位發言者每 **2 秒**最多發 1 則，同場所有觀戰者合計每 **10 秒**最多 **20 則**；單則最多 **80 字**、暱稱最多 **16 字**，讀取歷史訊息預設最新 **2,000 則**。
- **API 請求大小上限**：車手／觀戰者一般 API 上限 **256 KB**（單次 HTTP 遙測最多 **50 筆**）、聊天室發言請求上限 **8 KB**、WebSocket 單則訊息上限 **64 KB**、回顧照片單張上限 **3 MB**（含表單上限約 3 MB＋64 KB）、匯入路線檔（GPX／TCX／FIT）上限 **25 MB**、主辦人一般 API 上限 **32 MB**。

### 常見問題

1. **要花錢嗎？**
   本專案免費開源（MIT）。Tailscale 個人免費方案包含 Funnel；地圖、氣象、交通、Strava 等外部金鑰**全部選填**，不申請也能開團（若申請：Cesium Community 與中央氣象署、TDX 一般會員、Strava 個人 App 均有免費額度，Google Map Tiles API 每月有 1,000 次免費 Root 請求但需綁帳單）。紀念影片的 Remotion 對個人、3 人以內公司與非營利組織免費。
2. **電腦要一直開著嗎？**
   約騎進行期間主辦人電腦要開著、不能休眠。桌面程式執行時會自動防止 Mac 睡眠，關閉視窗也會縮到選單列繼續跑；活動結束後可從車輪圖示按「結束」。
3. **外面的人看得到我電腦裡的檔案嗎？**
   看不到。安裝包版伺服器預設只監聽本機 `127.0.0.1`，Tailscale Funnel 只把 `CycleEagleEye` 的網頁服務對外開放；設定頁與金鑰頁面更鎖定只能從主辦人本機開啟，從對外網址進入會被擋下（403）。
4. **忘記主辦人密碼怎麼辦？**
   - **桌面版（`.dmg` 安裝包或 `npm run app`）**：從畫面頂端的 App 選單選 **「CycleEagleEye → 重設主辦人密碼…」**（選單列車輪圖示與錯誤狀態頁也有入口），輸入兩次新密碼（至少 8 個字）即可原子化更新 `.env` 並自動重啟伺服器，讓舊的主辦人登入失效；若連到外部既有的伺服器，則不會改寫檔案，請改在該伺服器的 `.env` 修改。進階使用者也可從選單或狀態頁按 **「打開設定檔所在資料夾」** 直接在 Finder 顯示 `.env`。
   - **npm 版（終端機 `npm start`／`npm run dev`）**：直接在主機編輯 repo 根目錄的 `.env`，修改 `ADMIN_PASSCODE=` 那一行（至少 8 個字，不可含雙引號 `"` 與反斜線 `\`），存檔後重新啟動伺服器。

---

## 6. 主辦人：設定密碼與金鑰（除了密碼全部選填）

> 🎬 [V3 設定密碼與金鑰 GIF 製作中]（預計路徑：`docs/tutorial/media/v3-setup.gif`）

> 🖼️ [有／沒有申請金鑰對比圖製作中]（預計路徑：`docs/tutorial/media/v3-compare.png`）

第一次打開程式會進入「步驟 1：設定主辦人密碼」（至少 8 個字，不可含雙引號 `"` 與反斜線 `\`）。

其他外部服務金鑰**全部選填**，不用自己編輯檔案，直接在設定頁的卡片填寫即可：每張卡片都寫了「沒填會怎樣、填了多什麼」並附「去申請」按鈕。貼上按「儲存」→「立即重新啟動」→ 用密碼重新登入就生效。金鑰只存在你電腦上的 `.env`，存好後畫面不會再顯示內容。

| 設定頁卡片 | 沒填時（自動降級） | 填了多什麼 | 申請網址（設定頁內建） |
|---|---|---|---|
| **主辦人密碼**（`ADMIN_PASSCODE`，必填） | 不能建立活動 | 可開團、畫路線、管理車手 | 自行設定（至少 8 個字） |
| **Cesium ion 金鑰**（`CESIUM_ION_TOKEN`） | 地圖是平的，看不出爬坡 | 3D 山脈地形，看得到爬坡起伏 | <https://ion.cesium.com/signup/> |
| **Google 地圖金鑰**（`GOOGLE_MAPS_API_KEY`） | 一般衛星圖／平面地圖 | 3D 實景建築，像飛在空中看比賽 | <https://console.cloud.google.com/google/maps-apis/> |
| **中央氣象署金鑰**（`CWA_API_KEY`） | 沿線只用 Open-Meteo 預報 | 加上沿線 5 km 內氣象站即時觀測 | <https://opendata.cwa.gov.tw/userLogin> |
| **TDX 用戶 ID＋密鑰**（`TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`） | 僅顯示國道與省道公開 CCTV | 多了各縣市市區路口即時攝影機 | <https://tdx.transportdata.tw/register> |
| **Strava 用戶端 ID＋密鑰**（`STRAVA_CLIENT_ID`、`STRAVA_CLIENT_SECRET`） | 自己在地圖畫或上傳 GPX 檔 | 一鍵匯入 Strava 路線（需有 Strava 訂閱才能下載路線） | <https://www.strava.com/settings/api> |

<details>
<summary><b>設定頁其他選填欄位（Garmin 商店網址與埠號）</b></summary>

- **Garmin 商店網址**（`GARMIN_STORE_URL`）：填入 Connect IQ 商店頁面網址後，車手加入頁才會顯示 Garmin 車錶安裝選項。
- **伺服器埠號**（`PORT`）：預設 `3300`，一般不用改。

</details>

---

## 7. 主辦人：開團、畫路線、傳連結與紀念影片

> ▶️ [看 V4 主辦人開團教學（2 分 34 秒，YouTube）](https://youtu.be/lefQnYhlklY)：畫路線 0:37、建立活動 1:17、分享連結 1:31

![活動頁的分享連結：車手邀請連結與觀戰連結已自動換成對外網址，下方可新增補給車（示範網址）](docs/tutorial/media/v4-share-links.png)

1. **準備路線**：在 2D 編輯器點選起終點自動沿著公路規劃、上傳 GPX／TCX／FIT 檔、或從 Strava 匯入。
2. **新增活動**：設定日期時間、集合點、規則與免責條款，掛上路線。
3. **傳送連結**：在儀表板開啟對外網址後，活動頁的**車手邀請連結**與**觀戰連結**會自動換成 Tailscale 對外網址，複製或秀 QR code 就能分享。

### 要分享哪個連結？

開啟對外網址後，系統會有一組主機根網址（例如 `https://your-mac.example.ts.net`），**不要直接把這個主機網址分享給車友或親友**：

- **給車友**：分享活動詳細頁的「**車手邀請連結**」（`/join/…`），點開才能加入活動並回報位置。
- **給補給車司機**：分享「補給車」區塊裡每台車的邀請連結（流程見 [V6 補給車教學影片](https://youtu.be/u2WOZMJ0yUs)）。
- **給親友**：分享活動詳細頁的「**觀戰連結**」（`/watch/…`），點開才能看 3D 即時戰況。
- **主辦人自己登入**：在主辦人電腦本機打開 `http://127.0.0.1:3300/host`，或從別台電腦／手機打開 `<對外網址>/host`（例如 `https://your-mac.example.ts.net/host`）。

### 完騎紀念影片

![手繪風完騎紀念影片示範畫面：示範車友在公路上騎乘並顯示姓名與即時功率標籤，路旁有舉著「轉個彎就到了」「Allez!」與加油牌的加油團、吠叫流浪狗，右側為台灣透天厝鐵皮加蓋、水塔、單字招牌、機車、電線桿與霓虹檳榔攤，左側與遠景有魚塭水車、沿海風力發電機與山坡茶園](docs/tutorial/media/recap-painted-showcase.png)

*手繪風完騎紀念影片示範畫面（純合成示範資料，正式輸出為 1080×1920 直式）：自動呈現車手與即時功率標籤、路旁加油團舉牌、台灣街景透天厝與霓虹檳榔攤、沿海魚塭風車、山坡茶園與路旁小動物。*

- **安裝版內建紀念影片模板**：Mac `.dmg` 已含影片製作套件（預先打包的模板與 headless Chrome），不需要自己裝 Chrome 或 ffmpeg。**FFmpeg 等影片工具不放在安裝包裡**，第一次開啟 App 時在背景從 npm 官方套件庫下載固定版本（約 8 MB）並驗證校驗碼，下載完就能產生紀念影片；下載中或失敗時，設定頁與活動頁會顯示進度、原因與「重試」。目前只支援 Apple 晶片 Mac，紀念影片需要的工具標示 **macOS 15 以上**，macOS 13、14 沒有實測。日後若有發佈新版套件，可在主辦人「設定」頁按「**下載更新版套件**」更新。
- **固定風格、不挑電腦環境**：目前提供「**3D 地圖版**」與「**手繪版**」兩種直式（1080×1920）風格，畫面版面固定一致。
- **Remotion 授權提醒**：影片產生使用 Remotion，**個人與 3 人以內公司（及非營利組織）免費**，其他情況請見 [remotion.dev/license](https://www.remotion.dev/license)。
- **指定存放位置（可放外接硬碟）**：主辦人可在設定頁選擇外接磁碟，或按「**選擇資料夾…**」自訂影片儲存資料夾（依 `YYYY-MM-DD 活動名稱 / 公版或照片版-車手名-風格.mp4` 整理）。
- **地圖資料自動重試**：公用 Overpass 忙碌或暫時出錯時，系統會自動切換站台並在背景排程重試，資料補齊後自動接著產生影片，**不需要一直手動重按**。

![公用 Overpass 忙碌時自動重試等待畫面](docs/tutorial/media/recap-waiting-map.png)

---

## 8. 進階與開發者

<details>
<summary><b>手動安裝與完整 npm 指令（package.json）</b></summary>

環境需要 Node.js 24 以上、JDK 21（執行 BRouter 用）。

```bash
npm install
cp .env.example .env      # 至少設定 ADMIN_PASSCODE
npm run brouter:setup     # 第一次：下載 BRouter 與台灣路網到 data/brouter/
npm run brouter:start     # 啟動 BRouter（127.0.0.1:17777）
npm run dev               # 開發模式：server (3300) + web (5173)
```

正式執行與其他指令：

```bash
npm run dev:server        # 只啟動後端
npm run dev:web           # 只啟動前端
npm run build             # 建置網頁到 apps/web/dist
npm start                 # 正式模式（server 在 3300 供應 API 與 dist）
tailscale funnel 3300     # 手動開啟 Tailscale Funnel
npm run app               # 啟動開發版主辦人桌面程式（Electron）
npm run app:dev           # 同上，附加 CGEL_DESKTOP_DEV=1
npm run typecheck         # shared / server / web / video / desktop 五個 tsc
npm test                  # 執行全部 vitest 測試
npm run test:watch        # vitest 監聽模式
npm run demo:ride         # 執行示範約騎模擬腳本
npm run package:mac       # 打包 Mac .dmg 安裝包（需 JDK 21 jlink）
npm run release:mac       # 產出 Mac 發佈檔、SHA256SUMS 與 Release 草稿指令
npm run pack:video        # 打包影片製作套件 zip 與 .sha256
```

</details>

<details>
<summary><b>環境變數一覽（.env.example 與 apps/server/src/config.ts）</b></summary>

| 變數名稱 | 預設值／說明 |
|---|---|
| `ADMIN_PASSCODE` | **必填**，主辦人登入密碼（至少 8 個字，不可含 `"` 與 `\`） |
| `PORT` | `3300`，HTTP 與 WebSocket 埠號 |
| `HOST` | `0.0.0.0`（Mac 安裝包模式預設 `127.0.0.1`） |
| `BROUTER_URL` | `http://127.0.0.1:17777`，BRouter 路由引擎位址 |
| `OSM_LOCAL` / `OSM_LOCAL_DB` | `auto`（設 `off` 停用）／`data/osm/taiwan.sqlite`（本機台灣 OSM 資料庫） |
| `OVERPASS_ENDPOINTS` | 逗號或空白分隔的公用 Overpass 站台清單（留白用內建三台） |
| `GOOGLE_MAPS_API_KEY` | Google Map Tiles API 金鑰（3D 實景） |
| `CESIUM_ION_TOKEN` | Cesium ion Token（3D 地形） |
| `CWA_API_KEY` | 中央氣象署開放資料授權碼 |
| `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET` | TDX 運輸資料用戶端 ID 與密鑰（市區路口 CCTV） |
| `STRAVA_CLIENT_ID` / `STRAVA_CLIENT_SECRET` | Strava API 應用程式 ID 與密鑰 |
| `KAROO_APK_PATH` | `data/karoo/cgel-karoo.apk`，開放加入頁分享安裝的 Karoo APK |
| `GARMIN_STORE_URL` | Garmin Connect IQ 商店頁面網址 |
| `RECAP_VIDEO_ENABLED` | 原始碼模式設 `1` 開啟紀念影片（安裝包版在內建套件有效時預設 `1`，無效時降級 `0`） |
| `RECAP_CHROME_PATH` / `FFMPEG_PATH` | 本機 Chrome 與 ffmpeg 執行檔路徑（預設 `/opt/homebrew/bin/ffmpeg`） |
| `RECAP_VIDEO_BASE_URL` / `RECAP_VIDEO_NICE` | 錄影頁網址前綴（預設 `http://127.0.0.1:<PORT>`）／背景 `nice` 值（預設 `10`） |
| `DATA_DIR` / `CGEL_ENV_FILE` | 資料目錄（預設 `data/`）／自訂 `.env` 檔案路徑 |
| `VIDEO_PACK_DIR` / `VIDEO_PACK_BUNDLED_DIR` / `VIDEO_PACK_URL` | 使用者下載的影片套件目錄／安裝包內建唯讀套件目錄／套件下載網址覆寫（測試或桌面程式用） |
| `VIDEO_TOOLS_DIR` | 影片工具（FFmpeg 等）下載位置（安裝包版由桌面程式設成 userData 下的 `video-tools/`）；下載來源與版本寫死，不能覆寫 |

（其餘由桌面程式或打包模式內部傳遞的變數：`CGEL_APP_ROOT`、`CGEL_WEB_DIST`、`CGEL_ENV_EXAMPLE`、`CGEL_SUPERVISED`、`CGEL_PACKAGED`、`CGEL_BROUTER_SETUP_FILE`。）

</details>

<details>
<summary><b>本機台灣 OSM 資料（選用，長途路線或大量出片推薦）</b></summary>

紀念影片的 3D 場景預設向公用 Overpass 查詢；90 km 以上長路線可建立本機 SQLite 資料庫加速查詢：

```bash
brew install osmium-tool            # 一次（不需 Java 或 Docker）
npm run osm:setup                   # 下載 Geofabrik 台灣 PBF（約 314 MB）並建庫（約 416 MB）
npm run osm:setup -- --update       # 更新資料後重新建庫
npm run osm:setup -- --rebuild      # 不重新下載，僅重建資料庫
```

</details>

<details>
<summary><b>專案結構與各模組文件</b></summary>

| 目錄 | 內容 | 文件 |
|---|---|---|
| `packages/shared` | 資料契約（zod schema、API 路徑）與純計算 | [CLAUDE.md](CLAUDE.md) |
| `apps/server` | Node 後端（Hono、WebSocket、`node:sqlite`） | [CLAUDE.md](CLAUDE.md) |
| `apps/web` | 前端（Vite、React、CesiumJS、Leaflet） | [CLAUDE.md](CLAUDE.md) |
| `apps/video` | 紀念影片與教學模板（Remotion） | [package.json](apps/video/package.json) |
| `apps/desktop` | 主辦人桌面程式（Electron）與 Mac 安裝包設定 | [apps/desktop/README.md](apps/desktop/README.md) |
| `apps/karoo` | Hammerhead Karoo 3 擴充（Kotlin） | [apps/karoo/README.md](apps/karoo/README.md) |
| `apps/garmin` | Garmin Edge 資料欄位（Connect IQ Monkey C） | [apps/garmin/README.md](apps/garmin/README.md) |
| `scripts` | 安裝／移除精靈、BRouter、OSM、打包與發佈腳本 | [CONTRIBUTING.md](CONTRIBUTING.md) |

</details>

---

## 9. 授權與第三方聲明

- **本專案程式碼**：採 [MIT License](LICENSE) 釋出；部分程式碼改寫自 [gods-eye-view](https://github.com/bilawalsidhu/gods-eye-view)（MIT），原授權保留於 [LICENSE.gods-eye-view](LICENSE.gods-eye-view)。
- **第三方套件與內建元件授權**：完整清單與授權原文見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)（同步收錄於 Mac 安裝包 `Contents/Resources/licenses/`）。
- **安全性回報**：請勿在公開 Issue 揭露安全漏洞，回報方式與安全設計說明見 [SECURITY.md](SECURITY.md)。
- **Remotion（紀念影片渲染引擎）**：[Remotion](https://www.remotion.dev) 為「公開原始碼、自訂授權」，並非傳統開源授權。個人、3 人以內公司與非營利組織可免費使用（含商業用途）；4 人以上的營利公司請至 [remotion.dev/license](https://www.remotion.dev/license) 取得 Company License。
- **Google Photorealistic 3D Tiles**：僅供網頁版即時互動 3D 觀戰使用；依 Google Map Tiles API 條款規定，不得將圖磚內容匯出或錄製為紀念影片。
- **Poly Haven**：寫實黃昏風紀念片素材來自 [Poly Haven](https://polyhaven.com)（CC0 1.0 Public Domain），僅於本機使用（`npm run fetch:polyhaven -w @cgel/video`），不納入 git。
- **EOX Sentinel-2 cloudless**：無 Google 金鑰模式與教學影片影像底圖採 CC BY 4.0。
- **OpenStreetMap**：沿線地點與台灣路網資料來源為 © OpenStreetMap contributors（ODbL 1.0）。
- **教學影片背景音樂**：`Music: "Limit 70" by Kevin MacLeod (CC0 1.0)`（授權查證見 [apps/video/src/tutorial/MUSIC_CREDITS.md](apps/video/src/tutorial/MUSIC_CREDITS.md)）。
