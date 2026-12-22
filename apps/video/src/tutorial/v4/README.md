# V4 主辦人開團與畫路線

獨立入口 V4-Host，1920×1080、30 fps。從 repo 根目錄執行。影片、逐鏡 PNG、工作檔與聲音都放 SSD，不進 git。完整裁切與字幕時間由程式和外部資料決定。

## 重拍

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V4-v3-初剪
mkdir -p "$D"/{assets,shots,work}
npm run build
node --import tsx scripts/tutorial-capture/v4.ts "$D" draw
node --import tsx scripts/tutorial-capture/v4.ts "$D" host
for mode in preview layers alerts; do
  node --import tsx scripts/tutorial-capture/v4.ts "$D" "$mode" ~/Projects/god_eye_rider/.env
done
```

- 使用已保留的 `work/router`。重建時將 BRouter 1.7.10 的 all.jar 改名 brouter.jar，連同 profiles2、customprofiles、segments4 放進該資料夾。在 profiles2 補上 apps/server/brouter-profiles 的 brf，segments4 放 E120_N20 與 E120_N25 的 rd5。不要沿用正式服務。
- 3931 是暫存 SQLite 服務、3932 是獨立無頭 Chrome、3939 是該次啟動的 BRouter。分次執行。只有最後三個模式可讀指定檔案中的兩個 TDX 欄位。關閉服務輸出，禁用真實剪貼簿、Google 圖磚與 Strava。無金鑰可省略最後的檔案參數，須重查圖層及管制內容。
- S02–04、S07–10 是實際操作截圖、逐字輸入與 Remotion 游標重播。Tailscale 是攔截狀態查詢後注入的示範值，無真實公開服務。S04 用模擬定位在台北雙擊圖釘。S05 完全是示意。S06 以 capture=eox 錄製蘇花預覽，管制另用固定管制表的台 21 線範例範圍匯入檢查，不可當成導航軌跡。S07–08 是另建週六活動，S10 回到有四種身分的進行中活動。
- UI 若有改版，核對 work 內各張截圖同名 JSON 的 CSS 座標，再調整 index.tsx。重拍 S08 會一併更新 v4-share-links.png。

## 合成

```sh
# 已有聲音可略過前兩行。BOOK 指向 V4 v3 劇本。
node --import tsx apps/video/scripts/v4-jobs.ts "$BOOK" > "$D/jobs.json"
BV_THREADS=4 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py --jobs "$D/jobs.json" --out "$D/voice"
node --import tsx apps/video/scripts/fetch-tutorial-music.ts
node --import tsx apps/video/scripts/v4-audio.ts "$D"
for mode in proof stills render; do
  node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v4-render.ts "$D" "$mode"
done
node --import tsx apps/video/scripts/v4-export.ts "$D"
```

19 個完整句子。去頭尾靜音，句間加 400 ms，標點附近有靜音可供切分時補足到 200 ms，長停頓保留。找不到靜音時保留連讀並按發音長度估字幕切點。無調速、移調或高頻提升。2:1 壓縮，配樂為 Kevin MacLeod〈Limit 70〉，CC0 1.0，見 ../MUSIC_CREDITS.md。BreezyVoice 內附參考聲音授權待確認，初剪供內審。

旁白未齊時 audio 可多傳已完成的前 N 鏡數，只生成部分字幕。正式輸出須重跑完整 audio。proof 每字幕取一幀到 work，stills 輸出 shots，render 產生逐鏡母檔。可在模式後指定鏡號。預載腳本限制 Remotion 服務在 3940–3948，瀏覽器偵錯埠 3949。export 驗證逐鏡長度、尺寸、音軌、總大小與完整解碼，再替換 MP4。

全套 Vitest 需單工，設 VITEST_MAX_WORKERS=1、NODE_OPTIONS=--require=./scripts/tutorial-capture/v4-test-ports.cjs（跨工作目錄時用絕對路徑）、BROUTER_URL=http://127.0.0.1:3939。隔離 BRouter 未啟動時，兩個 live 測試會略過。
