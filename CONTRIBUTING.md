# 參與與改造 / Contributing

歡迎 fork 回去改成自己要的樣子，也歡迎回報問題。這是個人專案，回覆可能比較慢，請見諒。
Forks and DIY are welcome. Issues are welcome too; replies may be slow.

## 回報問題

到 GitHub 的 Issues 開一則，寫上：

- 用的是**安裝包版**（dmg，版本號）還是**原始碼版**（`git log -1 --oneline` 的結果）。
- Mac 型號（Apple 晶片／Intel）與 macOS 版本（`sw_vers -productVersion`）。
- 做了什麼、預期什麼、實際看到什麼；有截圖更好。
- 紀錄檔的最後幾十行：
  - 安裝包版：`~/Library/Application Support/CycleEagleEye/data/logs/`（`server.log`、`brouter.log`）
  - 原始碼版：`data/logs/`；安裝精靈的問題附 `data/logs/install.log`

**貼之前請檢查**：不要貼 `.env` 的內容、API 金鑰、主辦人密碼、車手或觀戰連結裡的 token、`*.ts.net` 對外網址。

## Fork 改造的建議

- 先讀 [CLAUDE.md](CLAUDE.md)：架構、指令與規則都在裡面。用 Claude Code 等 AI 助理改程式時，它會自動讀這份檔案。
- 開發：`npm install` → `cp .env.example .env`（至少填 `ADMIN_PASSCODE`）→ `npm run dev`。
- 改完跑 `npm run typecheck`、`npm test`、`npm run build`。新邏輯請補測試（vitest，和原始碼放在一起的 `*.test.ts`）。
- 想發佈自己的 Mac 安裝包：`npm run release:mac` 產出 dmg、`SHA256SUMS` 與發佈說明，並印出建立草稿 Release 的指令。
  改了 App 名稱或 bundle id 的話，記得一起改移除精靈（`scripts/install/uninstall-mac.sh`）與 `DEPLOY_WITH_AI.md`。

## 規則

- **契約先行**：新增或修改 API、WebSocket 訊息、共用型別時，先改 `packages/shared`（`schemas.ts`、`api.ts`），server 與網頁都從那裡 import，不要兩邊各寫一份。
- **金鑰只放 `.env`**：`.env` 已在 `.gitignore`。金鑰只在 `apps/server/src/config.ts` 讀取，只有 `publicConfig()` 裡的東西可以送到瀏覽器。不小心 commit 了金鑰，請到該服務撤銷並重新申請，光刪掉 commit 不夠。
- **不造假**：沒有的資料就是 `null`；路線規劃失敗就回錯誤，不用直線頂替；估算的功率要標示是估算的。
- **隱私**：車手關掉「公開心率與功率」時，server 不可以把這些資料送給其他人。
- 外部資料（氣象、CCTV、Overpass、地名搜尋）一律經 server 代理並快取。
- 改寫自上游 [gods-eye-view](https://github.com/bilawalsidhu/gods-eye-view) 的檔案要在開頭註明出處，`LICENSE.gods-eye-view` 不可刪。

## Pull request

送 PR 前請確認上面三個檢查都通過，並在說明裡寫清楚改了什麼、怎麼驗證的。大的改動建議先開 Issue 討論。
送出的程式碼以本專案的 [MIT 授權](LICENSE)釋出。
