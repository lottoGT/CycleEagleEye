# V1 手機版教學影片（v3.2 旁白規格 v2）

從 repo 根目錄執行。這是獨立的 Remotion 入口，與正式紀念片模板分開。素材、分鏡、旁白、試聽檔、Nano Banana 圖檔和 MP4 均不進 git。

## 旁白規格 v2（V1–V7 通用）

為修正 v3.1 旁白「斷句僵硬、語氣偏亮偏衝、部分鏡頭被 atempo 硬壓加速」的問題，後續所有教學影片（V2–V7）一律沿用以下旁白規格 v2（程式實作在 `apps/video/src/tutorial/v31/narration.ts`）：

1. **合成單位：完整句子（不以字幕分段切斷）**
   - `v31-jobs.ts` 只在句末標點（`。！？；`）切分 TTS 工作，句尾分號送進模型前轉為句號；逗號與頓號留在同一句內一次合成，讓模型自然保留連貫語調與約 `0.15–0.25` 秒的逗號微停頓。
   - 嚴禁使用 `shortenPauses` 縮短句內停頓。
   - 同一鏡內相鄰兩句之間以 `SENTENCE_GAP_SEC = 0.42` 秒（規格範圍 `0.35–0.5` 秒）銜接。
2. **語速與鏡頭秒數：絕不加速，聲音放不下就加長鏡頭**
   - 移除舊版 `1.06×` 加速與超時鏡頭的 `atempo > 1.0` 壓縮；`buildWarmFilterChain` 與 `assertNoSpeedup` 強制檢查 `atempo <= 1.0`。
   - 預設採用 **`soft-ref-natural`（原速 `1.00×`、不升調）**，不做任何 `asetrate`／`atempo` 時間拉伸，保留最自然柔和的人聲質地；每鏡依實際旁白長度加上前後呼吸空間（`leadIn 0.28s` + `minTail 0.34s`），以 0.5 秒（15 格）為單位向上取整（`recommendShotSeconds`），加長鏡頭時手機畫面、點擊光圈與標記以 `baseSeconds / seconds` 等比例同步放慢。
3. **柔聲參考音與溫暖後製**
   - 參考音使用 BreezyVoice 內附 `data/example.wav` 後半段較柔和的 7.5 秒片段（`9.30s–16.80s`：「只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。」），避免完整 17 秒參考音造成的語氣生硬與偶發重複字。
   - EQ 與壓縮改為溫暖柔化：
     - `highpass=f=80`（只濾低頻雜訊，保留胸腔厚度）
     - `equalizer=f=240:t=q:w=1.0:g=1.5`（微補溫暖度）
     - `equalizer=f=3500:t=q:w=1.2:g=-1.5`、`equalizer=f=7500:t=q:w=1.2:g=-1.5`（移除舊版 3.5 kHz +3 dB／8 kHz +2 dB 尖銳提升）
     - `acompressor=threshold=-20dB:ratio=2:attack=15:release=180:makeup=1.5`（輕柔 2:1 壓縮）
     - `loudnorm=I=-16:TP=-1.5`
   - 內建多組可試聽 preset（`orig-warm`、`half-semi-warm`、`soft-ref-warm`、`soft-ref-natural`），可用 `--audition <wav> --shots S05,S06` 快速產出 20–30 秒試聽檔比對。
4. **字幕對齊（誤差 ≤ 0.3 秒）**
   - 畫面上仍沿用易讀的雙行中英字幕分段，但時間軸改由 `alignSentenceCues` / `alignShotCues` 依據實際句子音檔計算：
     - 先依去除注音標記後的發音音節與標點權重（`estimateSpokenWeight`）估算每個斷點；
     - 再用 `detectPauseValleys` 偵測句子 WAV 內的實際低能量停頓谷點，將字幕切換點吸附到真實逗號停頓中點；
     - 句間 0.42 秒停頓則於中點切換，中英雙語字幕共用完全一致的 `startMs`／`endMs`。

## 執行流程

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V1-v3.2-旁白
mkdir -p "$D/work" "$D/assets" "$D/shots" "$D/試聽" "$D/nb"

# 1. 切出較柔的 7.5 秒參考音段
ffmpeg -v error -y -i ~/Projects/BreezyVoice/data/example.wav -ss 9.30 -to 16.80 -ar 22050 -ac 1 -c:a pcm_s16le "$D/work/prompt-soft.wav"

# 2. 由劇本產生整句 jobs.json（BOOK 指向 V1-這是什麼.md）
node --import tsx apps/video/scripts/v31-jobs.ts "$BOOK" > "$D/jobs.json"

# 3. BreezyVoice 合成（可分批跑，最後彙整到 $D/voice）
BV_THREADS=3 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
  --jobs "$D/jobs.json" --out "$D/voice" \
  --prompt-audio "$D/work/prompt-soft.wav" \
  --prompt-text "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"

# 4. 下載 CC0 背景音樂、先 --measure 取得各鏡建議秒數並更新 plan.ts 的 lengths，再正式組裝音軌與字幕
node --import tsx apps/video/scripts/fetch-tutorial-music.ts
node --import tsx apps/video/scripts/v31-audio.ts "$D" --preset soft-ref-natural --voice-dir voice --measure
node --import tsx apps/video/scripts/v31-audio.ts "$D" --preset soft-ref-natural --voice-dir voice

# 5. 渲染代表截圖、各鏡母帶與最終 MP4（port 限制在 3950–3999）
node --require ./scripts/tutorial-capture/v31-ports.cjs --import tsx apps/video/scripts/v31-render.ts "$D" stills
node --require ./scripts/tutorial-capture/v31-ports.cjs --import tsx apps/video/scripts/v31-render.ts "$D" render
node --import tsx apps/video/scripts/v31-export.ts "$D"
```

若只更換某鏡，在 `stills`、`render` 後加鏡號，例如 `S08 S16`。`v31-export.ts` 會依 `plan.ts` 的 `total`（v3.2 為 222.5 秒）檢查每段幀數、16 張 1920×1080 PNG、總長、每分鐘 ≤ 15 MB 檔案上限與雙聲道 AAC 音軌，完整解碼通過後才輸出 `CycleEagleEye-V1-v3.2.mp4`。

## 素材對照

- S01 是示意群組，使用保留的示範文案。S02–03 是 390×844 頁面依序操作後的 2x 截圖，配對內容在擷取前隱藏。Garmin 以無效示範商店網址啟用選項，沒有造訪商店。
- `scripts/tutorial-capture/v31-demo.ts` 的 `launch` 建立隔離臨時 server，`demo` 建立假車手、四種身分留言和補給車。屬性含短效憑證，不輸出物件。錄完必須停止計時器，依 handle 關閉獨立 Chrome 和 server。
- S04–12、S16 沿用 `V1-v3.1-初剪/assets` 的 `?capture=eox` CDP 錄影。鏡頭依新旁白加長時，Remotion 以 `baseSeconds / seconds` 等比例調整 `OffthreadVideo` 播速與 `cards.ts` 光圈時間。
- S13、S14 背景為 Karoo 3 實機原生地圖錄影 `karoo-map.mp4`（480×800、14 秒、示範騎乘，畫面無配對碼與伺服器網址）。S14 上方 `dash.png` 為 `DashScreenshotTest` 縮放功率儀表板 `zoom-b-z2-to-z4.png`（474×191）。v3.3 起輸出 `CycleEagleEye-V1-v3.3.mp4`（`--out` 指定）。
- S15 沿用隔離 server 產出之手繪版與 3D 地圖版並排影片（無 Google 圖磚，保留 EOX CC BY 4.0）。
- **S16 結尾卡背景圖（`V1-v3.2-旁白/nb/s16-bg.png`）**：以 Nano Banana 3（`image-generator`）產生之極簡深海藍綠山海晨光公路與車友剪影插畫，不含人臉、真實地址、文字或商標，低透明度疊加於 S16 背景層以維持白字高對比。
- 音樂為 Kevin MacLeod〈Limit 70〉，CC0 1.0，來源見 `../MUSIC_CREDITS.md`。BreezyVoice 的參考音源授權未明，v3.2 仍標示內審版。
