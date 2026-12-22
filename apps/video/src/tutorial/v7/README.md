# V7 完騎紀念影片（v3 劇本，旁白規格 v2）

獨立 Remotion 入口 `V7-RecapVideo`，1920×1080、30 fps，從 repo 根目錄執行。素材、旁白、Nano Banana 3 測試照、逐鏡 PNG 與輸出 MP4 均放在 `/Volumes/AI-SSD/God-eye-rider/教學影片/V7-v3-初剪/`，不進 git。

## 連接埠與隔離規定

- 擷取伺服器：`127.0.0.1:3951`、無頭 Chrome：`127.0.0.1:3952`（`scripts/tutorial-capture/v7.ts`）。
- Remotion 靜態伺服器與瀏覽器埠：由 `--require ./scripts/tutorial-capture/v31-ports.cjs` 強制限制在 **3950–3999**，不碰正式 3300、BRouter 17777 或 V6 的 3920–3949。
- 不讀取 `.env`、不碰 `data/`；所有實機畫面加 `?capture=eox`，不錄 Google 3D 圖磚。

## 旁白規格 v2（與 V1 v3.2 完全一致）

直接 import `apps/video/src/tutorial/v31/narration.ts`：
- 參考音段：`~/Projects/BreezyVoice/data/example.wav` 的 `9.30–16.80 s`（`SOFT_PROMPT_TEXT`）。
- Preset：`soft-ref-natural`（不升調、原速 `1.00×`、`atempo <= 1.0`、溫暖 EQ `highpass=80 / 240Hz +1.5dB / 3500Hz -1.5dB / 7500Hz -1.5dB`、2:1 壓縮、loudnorm `-16 LUFS`）。
- 完整句子合成、句間停頓 `0.42 s`、不縮短停頓；聲音放不進基準秒數時以 0.5 秒（15 格）向上加長鏡頭，影片播速按 `baseSeconds / seconds` 同步調整。
- 配樂：Kevin MacLeod〈Limit 70〉（CC0 1.0，見 `../MUSIC_CREDITS.md`）。

## 重製指令

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V7-v3-初剪
BOOK="<你的劇本路徑>/V7-完騎紀念影片.md"
mkdir -p "$D"/{assets,shots,work,nb}

# 1. 切出柔聲參考音、備妥背景音樂與建置前端
ffmpeg -v error -y -i ~/Projects/BreezyVoice/data/example.wav -ss 9.30 -to 16.80 -ar 22050 -ac 1 -c:a pcm_s16le "$D/work/prompt-soft.wav"
node --import tsx apps/video/scripts/fetch-tutorial-music.ts
npm run build

# 2. 擷取實機畫面（先備妥 $D/nb/ 內 Nano Banana 3 生成之無臉測試照）
cp docs/tutorial/media/recap-waiting-map.png "$D/assets/recap-waiting-map.png"
node --import tsx scripts/tutorial-capture/v7.ts "$D"

# 3. BreezyVoice 整句合成旁白並量測各鏡長度
node --import tsx apps/video/scripts/v7-jobs.ts "$BOOK" > "$D/jobs.json"
BV_THREADS=3 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
  --jobs "$D/jobs.json" --out "$D/voice" \
  --prompt-audio "$D/work/prompt-soft.wav" \
  --prompt-text "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"

# 4. 先 --measure 更新 plan.ts 的 lengths，再正式組裝字幕與音軌
node --import tsx apps/video/scripts/v7-audio.ts "$D" --preset soft-ref-natural --measure
node --import tsx apps/video/scripts/v7-audio.ts "$D" --preset soft-ref-natural

# 5. 渲染代表截圖、逐鏡母檔與匯出最終 MP4（port 限制於 3950–3999）
node --require ./scripts/tutorial-capture/v31-ports.cjs --import tsx apps/video/scripts/v7-render.ts "$D" stills
node --require ./scripts/tutorial-capture/v31-ports.cjs --import tsx apps/video/scripts/v7-render.ts "$D" render
node --import tsx apps/video/scripts/v7-export.ts "$D"
```

## 素材對照

- **S01–S02**：沿用 SSD 上 V1 示範活動（`山海晨騎｜示範`，無 Google 圖磚）實產之 `map3d.mp4` 與 `cute-no-photo.mp4` 精華片段；S02 右框穿插 Nano Banana 3 測試照（`photo-coast.jpg`、`photo-bikes.jpg`）之手繪拍立得停格卡片。
- **S03**：實拍 `/host/settings`（注入 `cgelDesktop` 橋接與示範安裝包狀態，外接硬碟路徑以 `/Volumes/CycleSSD/紀念影片` 示意，不暴露本機硬碟與帳號）。
- **S04**：左手機實拍車手頁 `/ride/:eventId` 活動照片區，右桌面實拍主辦人頁 `/host/events/:id` 活動照片區與 `LocationPickerModal` 地圖定位，照片全為 Nano Banana 3 生成之無真人臉風景／單車照（來源見 `$D/nb/SOURCES.md`）。
- **S05**：實拍 `/host/events/:id` `RecapVideoHostPanel` 與 `/host/events/:id/recap?capture=eox` `RecapVideoCard`（含團體版進度與個人版卡片）。
- **S06**：使用 repo 既有截圖 `docs/tutorial/media/recap-waiting-map.png` 搭配 Remotion 標註與說明卡。
- **S07**：實拍手機 `/ride/:eventId/recap?capture=eox`（公版下載 → 我的照片版 2 張照片 → 完成與「分享／存到相簿」＋系統分享選單示意）與觀戰回顧頁 `/watch/:token/recap?capture=eox`。
- **S08**：Finder 資料夾分類示意與「不含 Google 3D 圖磚」「Remotion 授權」重點卡。
- **S09**：七支教學縮圖牆（含 V1、V4 實片代表圖與 Nano Banana 3 `s09-bg.jpg` 深色背景）＋ MIT 開源標章與祝福字卡。
