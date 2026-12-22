# V5「參加者連線」教學影片（v3 劇本，旁白規格 v2）

從 repo 根目錄執行。沿用 V1 旁白規格 v2（`../v31/narration.ts`，`soft-ref-natural`：原速 1.00×、不升調、較柔參考音段 `example.wav 9.30–16.80s`、溫暖 EQ、2:1 壓縮、句間 0.42 秒）與 V4／V6 共用元件（`../common/Phone.tsx`、`../common/Desktop.tsx`）。

## 執行流程

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V5-v3-初剪
mkdir -p "$D/work" "$D/assets" "$D/shots" "$D/voice"

# 1. 切出 V1 規格 v2 的較柔參考音段
ffmpeg -v error -y -i ~/Projects/BreezyVoice/data/example.wav -ss 9.30 -to 16.80 -ar 22050 -ac 1 -c:a pcm_s16le "$D/work/prompt-soft.wav"

# 2. 產生整句 jobs.json（BOOK 指向 V5-參加者連線.md）
node --import tsx apps/video/scripts/v5-jobs.ts "$BOOK" > "$D/jobs.json"

# 3. BreezyVoice 合成（21 句完整句）
BV_THREADS=3 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
  --jobs "$D/jobs.json" --out "$D/voice" \
  --prompt-audio "$D/work/prompt-soft.wav" \
  --prompt-text "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"

# 4. 下載 CC0 音樂並混音、對齊字幕
node --import tsx apps/video/scripts/fetch-tutorial-music.ts
node --import tsx apps/video/scripts/v5-audio.ts "$D"

# 5. 隔離測試 server（port 3923／Chrome 3924）擷取手機畫面與車錶模擬圖
node --import tsx scripts/tutorial-capture/v5.ts "$D"

# 6. 渲染 10 張代表截圖、各鏡母帶與最終 MP4（port 限制在 3940–3949）
node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v5-render.ts "$D" stills
node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v5-render.ts "$D" render
node --import tsx apps/video/scripts/v5-export.ts "$D"
```

## Karoo 3 實機補拍自動替換規格

`v5-render.ts` 會自動偵測 `$D/assets/` 內是否存在以下檔案，放入後直接重跑 `stills`／`render`（可只帶 `S04 S05`）與 `v5-export.ts` 即可自動替換佔位卡：

| 檔名 | 對應鏡號 | 建議尺寸與內容 |
| --- | --- | --- |
| `assets/karoo-map.png` | S05（必補） | `480×800` 直式 adb 截圖：Karoo 3 騎乘中地圖頁，**上方 1/4 置頂 1 欄約騎儀表板**（含 90 秒彩色功率走勢圖，無「距第一名」），**下方 3/4 原生地圖**同時看得到路線、車友點位與 **補給車圖示** |
| `assets/karoo-chat.png` | S05（必補） | `480×800` 直式 adb 截圖：Karoo 3 騎乘中「約騎聊天」畫面（無彈窗、含發話者顏色區分，如主辦人／補給車／車友） |
| `assets/karoo-pair.png` | S04（選補） | `480×800` 直式 adb 截圖：Karoo 3「擴充功能 → CycleEagleEye」配對輸入頁（假網址 `https://demo-mac.example.ts.net`、假配對碼 `482915`；未放時自動使用 `KarooScreenshotTest` 模擬 UI） |
