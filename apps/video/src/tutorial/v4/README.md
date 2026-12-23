# V4 主辦人開團與畫路線 · v4

獨立入口 V4-Host，1920×1080、30 fps。從 repo 根目錄執行。媒體和原始聲音留在 SSD。以 v4 資料夾重建時，保留 v3 的 jobs.json 和 voice/ 作為剪接來源，成片文字與時間以 captions.json 為準。

## 重拍

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V4-v4-斷句修正
npm run build
node --import tsx scripts/tutorial-capture/v4.ts "$D" status
node --import tsx scripts/tutorial-capture/v4.ts "$D" host
```

- 3931 暫存 SQLite、3932 獨立無頭 Chrome、3939 使用 work/router 內的 BRouter。逐次執行，無須金鑰。status 重拍示範狀態列，host 建立週六活動並只擷取兩張整頁。兩個邀請欄在拍攝前改成 your-mac.example.ts.net 示範值及省略號，未產生 QR 圖。
- assets/eventForm.png、eventLinks.png 各自配同名 JSON，以 CSS 像素記錄頁面尺寸與欄位範圍。FullPage 以同一張圖顯示全頁和放大區，表單沿垂直方向平移，連結固定。S07、S08 的欄位 cue 對應原始錄音中的字詞時間，重錄時須重測。
- 其餘沿用 v3 素材。S04 地圖示範使用模擬定位，S05 是示意。S06 的台 21 線管制示例並非導航軌跡，這次未重拍圖層、道路管制或 3D 預覽。

## 聲音與輸出

```sh
node --import tsx apps/video/scripts/v4-audio.ts "$D"
for mode in proof stills render; do
  node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v4-render.ts "$D" "$mode" || break
done
node --import tsx apps/video/scripts/v4-export.ts "$D"
```

- 19 句中只有 S01-1、S03-1、S04-0、S05-0 使用 v4-retakes.ts。切點以原始 WAV 秒數表示。需要 SSD 內的 intro、parts、brand、試聽及 work/kevin-macleod-limit-70.ogg。四句混音前樣本另存試聽/*_成片.wav。配樂為 Kevin MacLeod〈Limit 70〉，CC0 1.0，見 ../MUSIC_CREDITS.md。
- 聲音使用 BreezyVoice 原參考片段。work/{try,intro,parts,brand}.json 是這次的候選與短句稿，可用 scripts/breezyvoice/synth_v1.py 分批合成至新資料夾。每次合成時間不同，需要重新校對，勿在既有素材上直接覆寫。v4-jobs.ts 產生全句參考稿，不能取代短句剪輯。
- 試聽目錄附 Whisper 轉錄和字母間距。work/space.py 依這批音檔的低能量切點補靜音，work/metrics.py 以母音能量峰估計節奏。Strava 取原字候選 1.39 秒後的單次發音。V4_BREEZY_RULES 只供新合成的 V4 唸稿使用。
- 每鏡開頭留 160 ms，結尾留約 900 ms 後向上取整至影格。句間插入 600 ms，改錄句內用 PCM 控制。字幕和紅框跟隨音訊時間，不在 Studio 逐項手調。
- proof 每個 cue 取一幀至 work，stills 輸出 shots，render 產生逐鏡母檔。可在模式後指定鏡號。預載腳本將 Remotion 服務限制在 3940–3948，瀏覽器偵錯埠為 3949。export 驗證長度、尺寸、音軌、大小、完整解碼及乾聲和混音的 1.5 秒靜音門檻，再替換 CycleEagleEye-V4-v4.mp4。
- 測試以 VITEST_MAX_WORKERS=1、BROUTER_URL=http://127.0.0.1:3939、NODE_OPTIONS="--require=$D/work/test-ports.cjs" 執行。這份預載檔將動態監聽埠限制為 3930–3938。
