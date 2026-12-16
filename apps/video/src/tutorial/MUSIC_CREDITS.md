# 教學影片背景音樂授權

影片放 YouTube，背景音樂必須是 CC0 或 Pixabay Content License。音檔不進 git，用
`npx tsx apps/video/scripts/fetch-tutorial-music.ts` 下載到 `apps/video/public/local-assets/tutorial/music/`。

## 使用中

| 項目 | 內容 |
|---|---|
| 曲名 | Limit 70 |
| 作者 | Kevin MacLeod |
| 授權 | CC0 1.0 Universal Public Domain Dedication |
| 原始發布 | FreePD.com「Upbeat」分類（`/music/Limit 70.mp3`）。FreePD 已於 2025 年關站，查證用 Wayback 快照：https://web.archive.org/web/20241231185827/https://freepd.com/ |
| 下載來源 | Wikimedia Commons：https://commons.wikimedia.org/wiki/File:Kevin_MacLeod_-_Limit_70.ogg（Ogg Vorbis，6,920,088 bytes，301.7 秒） |
| 曲風 | Commons 說明：「Moog and Ukulele.」輕快的烏克麗麗＋合成器 |
| 標示 | CC0 不需標示；README 與 YouTube 說明欄仍寫 `Music: "Limit 70" by Kevin MacLeod (CC0 1.0)` |

### 查證紀錄（2026-12-04）

1. **FreePD 首頁（Wayback 2024-12-31 快照）原文**：
   - 「FreePD.com - Free Public Domain Music Creative Commons 0 Completely Royalty Free」
   - 「⚖️👩🏻‍⚖️ Legal This music is all licensed CC0 1.0 Universal Public Domain Dedication.」
   - 常見問題：「Can I use this music on YouTube? Yes.」「Must I credit the musician in my film? Nope - but we do like it.」
   - 註腳：「* It is "copyright free" to the extent that the law allows.」
2. **FreePD Upbeat 分類頁（Wayback 2024 快照）**：列有「Limit 70」，下載連結 `/music/Limit 70.mp3`。
3. **Wikimedia Commons 檔案頁原文**：「This file is made available under the Creative Commons CC0 1.0 Universal Public Domain Dedication. The person who associated a work with this deed has dedicated the work to the public domain by waiving all of their rights to the work worldwide under copyright law, including all related and neighboring rights, to the extent allowed by law. You can copy, modify, distribute and perform the work, even for commercial purposes, all without asking permission.」
   - 注意：Commons 標示此檔「has not yet been reviewed by an administrator or reviewer」（License review needed），所以授權以第 1、2 點 FreePD 原站文字為準，Commons 只當下載來源。
4. **CC0 官方說明頁**（https://creativecommons.org/publicdomain/zero/1.0/）原文：「No Copyright The person who associated a work with this deed has dedicated the work to the public domain by waiving all of his or her rights to the work worldwide under copyright law, including all related and neighboring rights, to the extent allowed by law. You can copy, modify, distribute and perform the work, even for commercial purposes, all without asking permission.」

### 沒選的來源

- **FreePD.com 直接下載**：2025 年關站（首頁現在寫「is now permanently closed」），只能用 Wayback 查證。
- **Pixabay**：授權摘要（https://pixabay.com/service/license-summary/）寫「Use Content for free」「Use Content without having to attribute the author」，但沒有明文提到 YouTube，而且要逐曲確認、網站擋自動下載，這次不採用。
- **候補（同樣 CC0、同樣 Commons 尚未授權審查）**：John Bartmann〈Somewhere Nice〉（142 秒，原發布於 Free Music Archive）、〈Allez! Allez!〉（80 秒，太短）。要換曲時改 `music.ts` 與本檔，並重新查證原站授權。
