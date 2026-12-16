# 安全性政策 / Security Policy

[English section below ↓](#security-policy-english)

## 支援版本

本專案目前僅對以下版本提供安全性修正：

| 版本 | 是否支援 |
|---|---|
| 最新的 `main` 分支 | ✅ 支援 |
| 最新的 GitHub Release | ✅ 支援 |
| 較舊版本與已封存的 `legacy-baseline` | ❌ 不再支援 |

## 回報安全漏洞

**請勿在公開的 GitHub Issue 揭露或討論安全漏洞。**

若你發現任何安全問題，請透過 GitHub 儲存庫的 **Security → Advisories → Report a vulnerability**（**Private vulnerability reporting**）私下回報，並盡可能附上重現步驟與影響範圍說明。

本專案為個人維護的開源專案，我們會在能力所及範圍內盡快處理，預計於 **7 天內**初步回覆。確認問題與修正後，會於發佈修補版本時一併公告致謝（若你不希望具名可於回報時註明）。

## 安全設計摘要

CycleEagleEye 在設計與實作上採取以下防護措施：

- **三種身分的憑證隔離**：
  - **主辦人**：以 `ADMIN_PASSCODE` 登入後核發隨機高熵 session token，透過 `httpOnly`、`SameSite=Lax` cookie 驗證；設定與金鑰管理頁面僅允許來自本機（`localhost` / `127.0.0.1` / `[::1]`）的直接連線存取，經由反向代理或對外 Tunnel 進入會回傳 `403`。
  - **車手**：加入活動時透過 `riderInviteToken` 驗證後取得專屬 `riderToken`（以雜湊存於資料庫，透過 `Authorization: Bearer` 傳送）；換裝置取回身分時使用的取回密碼以 `crypto.scrypt` 加上獨立隨機 salt 雜湊儲存。
  - **觀戰者**：透過活動專屬的 `spectatorToken` 讀取即時狀態，沒有發送遙測、變更設定或呼叫主辦人路由的權限。
  - **對外連結管制與撤銷**：車手與觀戰連結受活動結束後的有效期限控制，主辦人亦可隨時重新產生連結使舊憑證立即失效。
- **定時比對與簽章驗證**：token、密碼與簽章驗證採用定時比對（`crypto.timingSafeEqual`）或固定長度雜湊比對，降低時序側信道風險；CCTV 畫面與紀念照片／影片下載連結使用 HMAC-SHA256 簽章並設有時效。
- **SQL 全部參數化**：資料庫使用 Node 內建 `node:sqlite`，所有查詢皆以參數綁定（`?`）執行，不將使用者輸入拼接進 SQL 字串。
- **速率限制與大小上限**：主辦人密碼登入、6 位數裝置配對碼、車手取回密碼、以及聊天室發言（個人發言間隔與觀戰者總量突發上限）皆設有速率限制；API 請求與 WebSocket 訊息亦設有 body 大小限制。
- **活動人數上限**：每個活動皆設有車手人數上限（`maxRiders`），達到上限後拒絕新增加入請求。
- **隱私保護**：
  - 車手可自由決定是否公開心率與功率（`shareMetrics`、`shareHeartRate`、`sharePower`），關閉時伺服器不會將相關數值傳給其他連線或納入公開排行。
  - 支援起終點隱藏距離（預設 300 公尺）與自訂隱私區，在即時快照、重播與紀念影片中遮罩敏感位置；活動結束時間（`endsAt`）一到伺服器即停止接收定位。
  - 聊天訊息與彈幕一律以純文字呈現，不嵌入原始 HTML。
- **外部資料一律經由伺服器代理**：Overpass、CCTV、氣象（中央氣象署 / Open-Meteo）、地名搜尋（Nominatim）、Strava 與 TDX 皆由伺服器代理請求並快取，瀏覽器前端不直接連線第三方服務。
- **金鑰只放 `.env`**：所有 API 金鑰與主辦人密碼僅儲存在本機 `.env`（已列入 `.gitignore`），只由伺服器設定模組讀取，不會將私密金鑰回傳給瀏覽器。

## 自架者的安全提醒

如果你在自己的電腦上執行 CycleEagleEye，請特別注意以下事項：

1. **`ADMIN_PASSCODE` 要夠長且不要重複使用**：最少需 8 個字元，建議使用 12 字元以上高強度密碼或密碼片語，避免與其他服務共用密碼。重設密碼只能在主機本機操作（透過桌面程式的 App 選單／狀態頁，或直接修改主機上的 `.env`），不會提供任何網頁或遠端 API 入口。
2. **Tailscale Funnel 或其他 Tunnel 網址是公開的**：開啟對外網址後，網路上任何取得該網址的人都能連到你的伺服器；分享**車手邀請連結**與**觀戰連結**時請只傳給參與者與親友，活動結束後可視需要關閉 Funnel 或重新產生連結，並避免在公開截圖或 Issue 中貼出完整連結與 token。
3. **為 Google 地圖金鑰設定網站限制**：若有申請並填入 `GOOGLE_MAPS_API_KEY`，請務必在 Google Cloud Console 為該金鑰設定 **HTTP 參照網址（網站限制）**，僅允許你自己的網址（如本機與你的對外網域）使用，同時限制 API 範圍（僅 Map Tiles API）並設定帳單預算提醒，以免金鑰被他人盜用產生費用。
4. **妥善保管 `.env` 與資料庫備份**：`.env` 內含密碼與第三方金鑰，`data/` 內的 SQLite 資料庫含有活動與軌跡資料，請勿提交到版本控制或上傳至公開空間。

---

<a id="security-policy-english"></a>

## Security Policy (English)

### Supported Versions

Security updates are provided only for:

| Version | Supported |
|---|---|
| Latest `main` branch | ✅ Yes |
| Latest GitHub Release | ✅ Yes |
| Older releases & `legacy-baseline` | ❌ No |

### Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

Instead, please report vulnerabilities privately through GitHub's **Private vulnerability reporting** (**Security → Advisories → Report a vulnerability**) with reproduction steps and impact details if possible.

CycleEagleEye is a personal open-source project maintained on a best-effort basis. We aim to respond initially within **7 days** and will coordinate a fix and advisory once verified.

### Security Architecture Summary

- **Role-separated credentials**:
  - **Host**: Authenticates with `ADMIN_PASSCODE` to receive a high-entropy `httpOnly`, `SameSite=Lax` session cookie. Setup and API-key configuration routes are restricted to direct localhost connections (`403` when accessed through reverse proxies or tunnels).
  - **Rider**: Joins using an event `riderInviteToken` and receives a `riderToken` (stored hashed in SQLite, sent via `Authorization: Bearer`). Optional rider recovery passwords are hashed with per-rider random salts using `crypto.scrypt`.
  - **Spectator**: Read-only access scoped to a single event via `spectatorToken`; cannot submit telemetry, mutate settings, or invoke host endpoints.
  - **Link expiration & rotation**: External links expire after an event ends, and hosts can regenerate invite/spectator tokens at any time to revoke prior links immediately.
- **Constant-time comparisons & signed URLs**: Token and signature checks use `crypto.timingSafeEqual` (or fixed-length digest comparison); CCTV frames and recap media URLs use time-limited HMAC-SHA256 signatures.
- **Parameterized SQL**: Built on Node's `node:sqlite` with parameterized (`?`) queries throughout, preventing SQL injection.
- **Rate limits & payload caps**: Login attempts, 6-digit device pairing codes, rider password recovery, and chat messages (per-sender cooldown plus per-event spectator burst limits) are rate-limited, alongside HTTP body and WebSocket payload size limits.
- **Per-event rider cap**: Events enforce a `maxRiders` limit to prevent unbounded room growth.
- **Privacy controls**: Riders can disable sharing heart rate and power (`shareMetrics`, `shareHeartRate`, `sharePower`), hide start/finish segments (300 m by default), and define custom privacy zones filtered from live snapshots, replays, and recap videos. Telemetry ingestion stops at `endsAt`. Chat and danmaku render strictly as plain text.
- **Server-side proxying for external APIs**: Overpass, roadside CCTV, weather, geocoding, Strava, and TDX requests are proxied and cached on the server; clients never connect directly with host API keys.
- **Secrets stay in `.env`**: API keys and passcodes live only in `.env` (gitignored), are read solely by server configuration, and are never returned to browsers.

### Reminders for Self-Hosters

1. **Use a strong `ADMIN_PASSCODE`**: At least 8 characters are required, and a longer, unique passphrase (12+ characters) is strongly recommended. Password resets can only be performed locally on the host machine (via the desktop app's menu/status page or by editing `.env` on the host), with no web UI or remote API endpoint.
2. **Tunnel / Funnel URLs are public**: When Tailscale Funnel (or any public tunnel) is enabled, anyone with the URL can reach the public endpoints. Share invite and spectator links only with intended participants, avoid posting URLs containing tokens in public issues or screenshots, and disable Funnel or rotate links after your event if needed.
3. **Restrict your Google Maps API key**: If you configure `GOOGLE_MAPS_API_KEY`, restrict it in Google Cloud Console by **HTTP referrer** (to your localhost and public tunnel domain), limit it to the **Map Tiles API**, and set billing alerts.
4. **Protect `.env` and `data/`**: Never commit `.env` or share backups containing your secrets or rider location databases publicly.
