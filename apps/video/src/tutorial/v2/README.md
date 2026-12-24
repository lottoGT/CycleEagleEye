# V2 主辦人：安裝與啟動（v1 初剪）

1920×1080、30 fps，中英雙語字幕＋中文旁白（BreezyVoice `soft-ref-natural`，原速不升調）＋背景輕音樂 Kevin MacLeod〈Limit 70〉（CC0 1.0）。

所有指令皆從 repo 根目錄執行。輸出目錄：

```sh
D=/Volumes/AI-SSD/God-eye-rider/教學影片/V2-v1-初剪
```

## 1. 產生旁白與配樂混音

使用與 V4–V6 相同的 BreezyVoice 參考音段（`prompt-soft.wav`）與共用鎖（避免雙 session 同時載入 TTS 爆記憶體）：

```sh
mkdir -p "$D/work" "$D/voice"
node --import tsx apps/video/scripts/v2-jobs.ts > "$D/jobs.json"

# 取得 TTS 鎖後合成（跑完務必 rmdir）
mkdir /tmp/god-eye-rider-tts.lock && {
  BV_THREADS=3 ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
    --jobs "$D/jobs.json" --out "$D/voice" \
    --prompt-audio "/Volumes/AI-SSD/God-eye-rider/教學影片/V5-v6-已上架/work/prompt-soft.wav" \
    --prompt-text "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"
  rmdir /tmp/god-eye-rider-tts.lock
}

# 對時與混音（輸出 captions.json、narration.wav、mix.m4a）
node --import tsx apps/video/scripts/v2-audio.ts "$D"
```

## 2. 靜態圖、架構圖與完整初剪渲染

預載腳本 `scripts/tutorial-capture/v2-ports.cjs` 強制將 Remotion 埠號限在 `3920–3928`、瀏覽器偵錯埠固定 `3929`；渲染併發固定 `concurrency: 2`。

```sh
render_v2() {
  node --require ./scripts/tutorial-capture/v2-ports.cjs --import tsx apps/video/scripts/v2-render.ts "$D" "$@"
}

# 12 鏡代表靜態圖 + README 用乾淨架構圖
render_v2 stills
render_v2 arch

# 全部 cue 驗收圖（選用）
render_v2 proof

# 逐鏡渲染母檔（masters/S01.mp4 .. S12.mp4）並匯出成片
render_v2 render
node --import tsx apps/video/scripts/v2-export.ts "$D"
```

成片：`"$D/CycleEagleEye-V2-v1.mp4"`；README 架構圖：`"$D/v2-architecture.png"`。

## 3. 待補鏡頭單獨替換（免改程式、免重算整支）

S03 與 S06 為待補鏡頭，已留好可自動替換的素材格（Slot）：

| slotId | 鏡號 | 建議尺寸 | 放置路徑 |
|---|---|---|---|
| `s03-github-releases` | S03 | 1760×616 | `apps/video/public/local-assets/tutorial/v2/slots/s03-github-releases.png`（或 `.mp4`） |
| `s06-first-run` | S06 前半 | 1760×650 | `apps/video/public/local-assets/tutorial/v2/slots/s06-first-run.png`（或 `.mp4`） |
| `s06-route-editor` | S06 後半 | 1760×650 | `apps/video/public/local-assets/tutorial/v2/slots/s06-route-editor.png`（或 `.mp4`） |

替換步驟（**不需要修改任何程式碼**）：

1. 把真實截圖或錄影放進 `apps/video/public/local-assets/tutorial/v2/slots/<slotId>.png|mp4`。
2. 執行單鏡重出並自動接回成片（只重出那一鏡，其餘 11 鏡 `masters/*.mp4` 完全不動）：

```sh
# 例如只替換 S03：
node --require ./scripts/tutorial-capture/v2-ports.cjs --import tsx apps/video/scripts/v2-render.ts "$D" replace S03

# 或同時替換 S03 與 S06：
node --require ./scripts/tutorial-capture/v2-ports.cjs --import tsx apps/video/scripts/v2-render.ts "$D" replace S03 S06
```

## 4. 打包數字集中常數

版本號、`.dmg` / App / 路網大小皆集中於 `apps/video/src/tutorial/v2/constants.ts`；旁白已刻意避開會變動的精確 MB 數字。
