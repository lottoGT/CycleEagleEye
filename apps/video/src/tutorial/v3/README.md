# V3 主辦人：設定密碼與金鑰（v1 初剪）

17 鏡，1920×1080、30 fps、中英字幕。旁白文字的唯一來源是 `plan.ts`。所有指令從 repo 根目錄執行。

BreezyVoice 範例人聲限內部審聽，公開前須更換或取得授權，見 [素材紀錄](../ASSET_CREDITS.md)。配樂沿用 CC0 曲目 Limit 70。

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V3-v1-初剪
```

## 素材格（先完整、後替換）

有金鑰的半邊畫面與五個申請網站截圖還沒有，成片先放標了「示意畫面」的圖。把檔案放進下面的資料夾就會取代示意圖，不用改程式：

```
apps/video/public/local-assets/tutorial/v3/slots/<slotId>.png 或 .mp4
apps/video/public/local-assets/tutorial/v3/slots/<slotId>.json   （紅框與打碼，選附；申請網站截圖必附）
```

`<slotId>.json` 的格式是 `{"focus": [[x,y,w,h]], "masks": [[x,y,w,h]]}`，數值是相對於素材本身的 0–1。`focus` 是紅框（省略則用 `plan.ts` 的預設位置，該位置是照示意圖排的，換真截圖通常要重標），`masks` 是打碼區。申請網站截圖沒附 `masks` 會直接報錯，圖已先打好碼就寫 `"masks": []`。

每格的尺寸、秒數、要拍什麼、要遮什麼見輸出資料夾的 `待補清單.md`（`node --import tsx apps/video/scripts/v3-todo.ts "$D"` 產生）。這個資料夾在 gitignore 內，換工作樹要自己複製。

### 換一鏡

```sh
sh apps/video/scripts/v3-replace.sh "$D" S05        # 可一次給多個鏡號
```

只重算指定鏡頭的母檔與靜態圖，再和其他母檔、原混音接回 `$D/CycleEagleEye-V3-v1.mp4`。秒數不變。

## 錄「有申請」的半邊（總管）

`<env 檔>` 是含金鑰的檔案，腳本只讀當鏡需要的那幾列，值只進暫存 server 的環境變數。功能沒有真的生效就中止，不寫素材。

```sh
npm run build
node --import tsx scripts/tutorial-capture/v3.ts "$D" compare --side with --keys <env 檔> --only S05,S07,S09,S11
node --import tsx scripts/tutorial-capture/v3.ts "$D" compare --side with --only S13   # 不需要真金鑰
sh apps/video/scripts/v3-replace.sh "$D" S05 S07 S09 S11 S13
```

S07 是 Google 實景的 mp4：影片最多用 5 秒，疊「Google Maps Platform 畫面，僅供教學示範」，Google 標誌與 credit 行不可裁掉。README 用的 GIF 不放 Google 3D。

有金鑰的錄影路徑（S05、S07、S09、S11）寫好了但沒有實跑過，第一次跑要逐張看。

## 從頭重做

```sh
npm ci && npm run build
node --import tsx scripts/tutorial-capture/v3.ts "$D" setup
node --import tsx scripts/tutorial-capture/v3.ts "$D" compare --side without
node --import tsx apps/video/scripts/v3-jobs.ts > "$D/jobs.json"
BV_THREADS=3 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
  --jobs "$D/jobs.json" --out "$D/voice" \
  --prompt-audio "$D/work/prompt-soft.wav" \
  --prompt-text "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"
node --import tsx apps/video/scripts/v3-audio.ts "$D"
v3() { node --require ./scripts/tutorial-capture/v4-ports.cjs --import tsx apps/video/scripts/v3-render.ts "$D" "$@"; }
v3 stills    # 每鏡一張，另出 v3-compare.png
v3 proof     # 每句字幕一張
v3 render
node --import tsx apps/video/scripts/v3-export.ts "$D"
```

另需 `$D/voice/strava.wav`（沿用 V4 確認過的 Strava 發音）、`$D/work/prompt-soft.wav`、`$D/work/limit-70.ogg`。跑 TTS 前先 `mkdir /tmp/god-eye-rider-tts.lock` 成功才開始，跑完 `rmdir`。錄影用 port 3935／3936，算圖用 3940–3949。

重新合成旁白後要核對字幕切點：`v3-audio.ts` 的 `CUE_STARTS` 是針對本次錄音手動核定的四個起點（S04 兩個、S08、S16），換了 take 就要重核或刪掉。

## 劇本與現況的差異

- S14：回呼網域照 Strava 匯入頁顯示的值填，不一定是公開網址（本機使用時是 `localhost`）。
- S15：設定頁是每張卡片各自「儲存」（另有「全部儲存」）。Garmin 商店網址欄位是空白的，預設連到官方商店頁，旁白改成「商店網址不用填」。
- S11：攝影機面板沒有「TDX 未啟用」的字樣，沒申請的差別是攝影機比較少。
