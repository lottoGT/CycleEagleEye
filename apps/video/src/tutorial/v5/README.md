# V5 參加者連線教學 v6

從 repo 根目錄執行。v6 沿用 v5 的十鏡結構、19 句音檔及未改動的各鏡母帶。只重配 S06-s0 和 S07-s0。BreezyVoice 範例人聲限內部審聽，公開前須更換或取得授權，見 [素材紀錄](../ASSET_CREDITS.md)。

## 建立工作副本

```sh
ROOT=/Volumes/AI-SSD/God-eye-rider
V="$ROOT/教學影片"
D="$V/V5-v6-已上架"
BOOK="$HOME/Obsidian/Wiki/個人/專案/God-eye-rider/README教學/分鏡/V5-參加者連線.md"
if [ ! -e "$D" ]; then
  cp -R "$V/V5-v5-新儀表" "$D"
fi
```

## 素材

S05 使用 V1 的 480×800 實機錄影。上方疊 1/4 縮放功率儀表板，自「聊天不彈窗」起整張切換到兩個獨立半頁欄位。用 Karoo 的 Robolectric 測試 `DashScreenshotTest.renderZoomDashboardScreensToPng` 產生 `karoo-chat.png`，截圖輸出目錄指定為 `$D/work/karoo`（JVM 參數 `-Dcgel.screenshotOutDir`）。

S06 用隔離 server 3923 和 Chrome 3924 驗證商店按鈕並擷取手機畫面。遮罩同時涵蓋配對碼與含網址的設定碼。S07 用固定尺寸 395×792 的 CIQ 半頁截圖，保留字形、擴充留白並依新版欄位比例合成到既有 754×1462 機身。畫面標為整頁示意。

```sh
cp "$V/V1-v3.3-Karoo實機/assets/karoo-map.mp4" "$D/assets/"
cp "$ROOT/驗收截圖/T-20261222-01/zoom-b-z2-to-z4.png" "$D/assets/karoo-dash.png"
cp "$D/work/karoo/karoo-chat.png" "$D/assets/"
npm run build
GARMIN_STORE_URL=https://apps.garmin.com/apps/80d5a6ce-d0db-4717-91ff-a83e821d4b70 \
  node --import tsx scripts/tutorial-capture/v5.ts "$D" --garmin-only
node --import tsx apps/video/scripts/v5-garmin.ts "$D" "$ROOT/驗收截圖/T-20261222-02" "$V/V5-v5-新儀表/assets"
```

## 旁白與字幕

沿用 V1 的 soft-ref-natural 原速、不升調、句間 0.42 秒。工作副本已有從 example.wav 9.30–16.80 秒切出的 prompt-soft.wav。若重新合成，需複聽兩句並核對 v5-audio.ts 中依本次錄音設定的分句權重。背景音樂使用原 CC0 曲目 Limit 70，亦可用 V5_MUSIC 指定本機副本。

```sh
node --import tsx apps/video/scripts/v5-jobs.ts "$BOOK" > "$D/jobs.json"
BV_THREADS=3 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
  --jobs "$D/jobs.json" --out "$D/voice" --only S06-s0,S07-s0 \
  --prompt-audio "$D/work/prompt-soft.wav" \
  --prompt-text "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"
if [ -f "$D/work/limit-70.ogg" ]; then
  export V5_MUSIC="$D/work/limit-70.ogg"
else
  node --import tsx apps/video/scripts/fetch-tutorial-music.ts
fi
node --import tsx apps/video/scripts/v5-audio.ts "$D"
```

## 驗收與匯出

渲染使用 3940–3949，concurrency 固定為 2。先看 work 內逐句 proof、shots 內代表畫面，再渲染母帶。若變更 S03 素材，也要將 S03 加入 render 清單。

```sh
render_v5() {
  node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v5-render.ts "$D" "$@"
}
render_v5 proof S03 S05 S06 S07
render_v5 stills S03 S05 S06 S07
render_v5 render S05 S06 S07
node --import tsx apps/video/scripts/v5-export.ts "$D"
```

成片為 `$D/CycleEagleEye-V5-v6.mp4`。匯出會核對尺寸、幀數、音畫長度與檔案大小，並完整解碼。再抽幀確認地圖、聊天切點、商店按鈕、示意碼 482915 與深淺兩種儀表板。
