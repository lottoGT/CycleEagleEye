# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 專案

CycleEagleEye：公路車約騎與 3D 觀戰室。主辦人建立活動與路線，車手用邀請連結加入並回報位置（手機網頁或 Karoo 3），親友用觀戰連結看 3D 即時戰況。第一版跑在主辦人自己的 Mac 上，用 Tailscale Funnel 對外；之後可能搬到 Cloudflare。

2026-11-15 起整個重寫。舊版（上游 `gods-eye-view` 的複製加上單車外掛）不在這個 repo。

## 指令

```bash
npm install
npm run dev            # server (3300) + web (5173，/api 與 /ws 代理到 3300)
npm run dev:server     # 只跑 server
npm run dev:web        # 只跑 web
npm run build          # 建置 web 到 apps/web/dist
npm start              # 正式模式：server 在 3300 同時供應 API 與 dist
npm test               # vitest，全部
npx vitest run packages/shared/src/geo.test.ts   # 單一測試檔
npx vitest run -t "health check"                 # 依測試名稱
npm run typecheck      # shared、server、web 三個 tsc
npm run brouter:setup  # 下載 BRouter 與台灣路網到 data/brouter/（一次）
npm run brouter:start  # 啟動路由引擎 127.0.0.1:17777（需要 Java，會自動找 Homebrew openjdk@21）
```

沒有 lint / formatter。Karoo 擴充是獨立的 Gradle 專案：`cd apps/karoo && ./gradlew assembleDebug`。

設定複製 `.env.example` 成 `.env`。只有 `ADMIN_PASSCODE` 必填；地圖、CWA、TDX、Strava 金鑰都是選填，沒填時該功能降級或隱藏。

## 架構

npm workspaces，全部 TypeScript ESM。套件之間直接 import `.ts` 原始碼（`@cgel/shared` 的 `exports` 指向 `src/index.ts`），沒有建置步驟；server 用 `tsx` 執行。相對 import 寫 `.js` 副檔名。

- `packages/shared`：**資料契約**。`schemas.ts`（zod schema 與型別：路線、活動、車手、遙測、房間快照、WebSocket 訊息、POI、CCTV、天氣）、`api.ts`（所有 REST 路徑、`WS_PATH`、共用常數）、`avatars.ts`（內建頭像與車手色盤）、`geo.ts`。功率估算與集團分組這類純計算也放這裡。不可依賴 Node 或 DOM。
- `apps/server`：Hono + `ws` 的單一 Node 進程。`app.ts` 的 `createApp()` 組路由（測試用 `app.request()` 直接打），`index.ts` 負責監聽與供應 `apps/web/dist`，`config.ts` 是唯一讀環境變數的地方。持久化用 Node 內建的 `node:sqlite`：`db.ts` 的 `getDb()` 是共用連線，各模組用 `migrate(db, '<模組>/001_…', sql)` 建自己的資料表，檔案在 `data/`（已 gitignore）。每個功能是 `src/<模組>/` 下的一個 Hono 子 app，在 `app.ts` 用 `app.route()` 掛上。主辦人專用的路由用 `auth/hostSession.ts` 的 `requireHost` 保護。
- `apps/web`：Vite + React。3D 觀戰與預覽用 CesiumJS，2D 路線編輯用 Leaflet。頁面放 `src/features/<工作線>/`，在 `src/routes.tsx` 的路由表註冊（用 `lazy`）；路由是自製的 `src/router.tsx`（`Link`、`navigate`、`useParams`），沒有用 react-router。靜態資源在 `apps/web/public`（頭像在 `public/avatars/<avatarId>.svg`）。
- `apps/video`：紀念影片的 Remotion 模板（React）。server 的影片產生器用 `@remotion/bundler` 打包 `apps/video/src/index.ts`，再用 `@remotion/renderer` 渲染成 MP4。Remotion 不是開源授權（個人、3 人以內公司免費），README 有說明。
- `apps/karoo`：Kotlin 的 Karoo 3 擴充（`hammerheadnav/karoo-ext`）。只透過 HTTP 與 server 溝通：`API.pairDevice` 換 token、`API.telemetry` 上傳、`API.snapshot` 輪詢。JSON 格式以 `schemas.ts` 為準，Kotlin 端手動對齊。

資料流：車手裝置送 `TelemetryReport`（WebSocket 或 HTTP）→ server 投影到路線、算排名、估功率、分組 → 廣播 `RoomSnapshot` 給同一活動的所有連線。鏡頭與自動導播在每個觀眾自己的瀏覽器計算，server 不管鏡頭。

三種身分各有憑證：主辦人（`ADMIN_PASSCODE` 登入後的 cookie）、車手（加入時拿到的 `riderToken`）、觀戰者（連結裡的 `spectatorToken`）。活動到 `endsAt` 後 server 拒收遙測並廣播 `ride_ended`，車手端必須停止定位。

## 規則

- **契約先行**：新增或修改 API、WebSocket 訊息、共用型別，先改 `packages/shared`，server 與 web 都從那裡 import。不要在兩邊各寫一份路徑字串或型別。
- **不造假**：路由失敗就回錯誤並保留上一條成功路線，絕不用直線或曲線頂替；沒有海拔、心率、功率就是 `null`，不填假值；估算的功率必須標 `powerEstimated: true`；沒有真的上傳到 Strava / Garmin 就不能顯示成功。
- **金鑰**：這個 repo 之後會公開。金鑰只放 `.env`，只在 `apps/server/src/config.ts` 讀取，只有 `publicConfig()` 裡的東西可以送到瀏覽器。
- **隱私**：車手的 `shareMetrics` 為 false 時，server 不得把心率與功率送給其他連線。
- **3D 裡不編輯路線**：路線只在 2D 編輯器修改。3D 路線要貼地（`clampToGround`），不可浮空。
- 外部資料來源（Overpass、CCTV、氣象、Nominatim）一律經 server 代理並快取，前端不直連。
- 搬自上游 `gods-eye-view` 的程式碼是 MIT 授權，檔案開頭註明出處；`LICENSE.gods-eye-view` 不可刪。

## 多 session 分工

維護者用多個 AI session 分工開發；你 fork 後可以刪掉這節。
