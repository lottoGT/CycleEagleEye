# 教學影片素材授權

V1 定剪配樂為 Kevin MacLeod 的〈Limit 70〉，採 CC0 1.0。音源與 FreePD 授權查證紀錄見同資料夾的 `MUSIC_CREDITS.md`。

## V1 three.js 角色與場景（T-20261205-04 雛形）

**全部程式建模，無外部模型。**

- 四個角色（小光、阿嬤、阿傑、小騾）、公路車、沙發、辦公桌椅、桌機螢幕、筆電、滑鼠、手機、山路、樹、山、辦公室，
  全部用 three.js 內建的基本幾何（球、膠囊、圓柱、圓錐、方塊、圓環、平面）在程式裡組合：
  `apps/video/src/tutorial/characters/`、`apps/video/src/tutorial/v1proto/`。
- 沒有下載任何 3D 模型、貼圖、HDRI 或字型檔；顏色寫在 `characters/palette.ts`。
- 筆電不畫任何品牌標誌。
- 踩踏動作沿用本 repo 紀念影片的兩段 IK（`apps/video/src/toon/pedalIk.ts`），也是本專案自己寫的。

## 螢幕上的畫面（本專案自己的錄影與截圖）

| 用在哪 | 檔案 | 來源 | 版權標示 |
|---|---|---|---|
| S03 阿傑的螢幕、切全螢幕錄影 | `public/local-assets/tutorial/v1proto/spectator-frames/`（不進 git） | 從 V1 舊預覽 `教學影片/V1-預覽.mp4` 14.0–18.6 秒裁出（去掉燒入字幕），原始素材是 T-20261204-05 錄的示範約騎觀戰室（假車手、無 Google 3D 圖磚、無 OSM 官方圖磚） | 畫面標出 EOX Sentinel-2 cloudless（CC BY 4.0）、修改自 Copernicus Sentinel 2016 的資料、Cesium ion 地形與交通部公路局 CCTV |
| S04b 觀戰室 3D 即時模擬車流 | `public/local-assets/tutorial/v1/screen/traffic-live.mp4`（不進 git，另存於 SSD `教學影片/V1-定剪/實錄素材/`） | T-20261210-02 以隔離測試 server 與假車手實錄台 10／台 17 線示範約騎 3D 觀戰室（`?capture=eox`，無 Google 3D 圖磚、無 OSM 官方圖磚，真實 TDX 即時路況 API） | 畫面標出 EOX Sentinel-2 cloudless（CC BY 4.0）、Cesium ion 地形與交通部 TDX（政府資料開放授權第 1 版） |
| S04b 主辦人道路管制提醒 | `public/local-assets/tutorial/v1/screen/road-alerts.png`（不進 git，另存於 SSD `教學影片/V1-定剪/實錄素材/`） | T-20261210-02 以隔離測試 server 實拍主辦人活動頁之 `HostRoadAlertsSection`（台 21 線新中橫示範路線，真實公路局固定管制表與 TDX 省道即時事件 API，不含底圖圖磚與個資） | 畫面標出交通部 TDX、交通部公路局（政府資料開放授權第 1 版） |
| 角色一覽：阿嬤的手機、小騾的筆電、阿傑的螢幕 | `docs/tutorial/storyboard/refs/spectator-phone.jpg`、`host-dashboard.jpg`、`spectator-live.jpg` | 本專案的分鏡參考截圖 | 只在一覽圖裡縮得很小；`spectator-live.jpg` 底圖是 OSM，**只供審稿，V1 成片要換成無 OSM 底圖的錄影** |

## 旁白試配（BreezyVoice）

- 引擎：BreezyVoice（MediaTek Research，Apache-2.0，模型 `MediaTek-Research/BreezyVoice-300M`）。
- 參考人聲：BreezyVoice 內附範例 `data/example.wav`（其 README 與 `run_single_inference.sh` 用的同一段）。
- 範例人聲的授權未明。定剪採升一半音女聲，限內部審聽。**公開前須更換或取得授權**。

## V1 定剪

- S03、S04、S05 使用同一場假車手示範約騎。取舊預覽的觀戰室、名次、攝影機、坡度圖與聊天室局部，保留 EOX／Copernicus、Cesium ion 與公路局的燒錄歸屬標示。
- S04b 使用隔離測試 server 實錄的 3D 觀戰室即時車流（EOX＋Cesium ion＋TDX）與主辦人頁公路局道路管制提醒截圖（台 21 線新中橫示範路線），畫面燒錄對應來源歸屬。
- 裝置訊息為專案繪製的圖解。
