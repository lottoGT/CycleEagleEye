# 測試模擬器用法（`fake-rider` 與 `fake-support`）

用來在測試或隔離伺服器上模擬多位車手與補給車沿活動路線行進，驗證即時追蹤、集團、補給車跟隊與活動結束後拒收。

## 模擬車手：`scripts/fake-rider`

```bash
npm run fake:rider -- --invite http://127.0.0.1:3905/join/<riderInviteToken> [選項]
```

常用選項：

- `--name <暱稱>`、`--count <人數>`：建立多位車手。
  - 只有帶 `--set-leader` 時第 1 位才會加上「（領騎）」後綴（或用 `--leader-name <暱稱>` 自訂第 1 位名字）；否則 `--count > 1` 時依序命名為 `X 1`、`X 2`…。
- `--set-leader`、`--host-cookie <cookie 檔>`：將第 1 位設為活動領騎者（也可透過環境變數 `HOST_COOKIE_FILE`、`HOST_COOKIE` 或 `ADMIN_PASSCODE` 提供主辦人憑證）。
- `--device web|karoo|traccar`：切換上傳協定（預設 `web`）。
- `--speed-kmh <時速>`、`--speed-spread <比例>`：平路基準時速（預設 28）與隊伍速差（預設 0.1 即 ±10%）。
- `--regroup-km <最小>-<最大>`：沿線隨機產生集結點，全員到齊後停留再出發。
- `--dropout <長度>km@<起點>`、`--random-dropouts`：模擬斷訊排隊與補傳。
- `--after-end-probe`：活動到達 `endsAt` 後補送 1 次遙測（HTTP 與 WebSocket 各測一次），確認皆因 `ride_ended` 被拒且 WebSocket 收到 `ride_ended`；若未被拒則印出「驗證失敗」並以非 0 結束。
- `--hr`、`--power`、`--leave-on-exit`、`--seed <整數>`、`--gpx <軌跡檔>`。

範例（A 群含領騎＋結束驗證）：

```bash
npm run fake:rider -- \
  --invite "http://127.0.0.1:3905/join/<token>" \
  --name "A 群" --count 3 --set-leader --host-cookie tmp/host.cookie \
  --after-end-probe
```

## 模擬補給車：`scripts/fake-support`

以 `API.supportJoin` 加入，透過 `/api/traccar`（OsmAnd 協定）每 5 秒回報位置，並每 30 秒以主辦人 cookie 輪詢 `GET /api/events/:id/snapshot` 追蹤車隊位置。路線距離絕不超過路線全長，到達終點即停。

可用既有補給車邀請連結（`--invite`），或以主辦人憑證指定活動（`--server` + `--event`，會自動沿用同名補給車或新建）：

```bash
# 使用補給車邀請連結
npx tsx scripts/fake-support/index.ts \
  --role front \
  --invite "http://127.0.0.1:3905/support#<supportInviteToken>" \
  --host-cookie tmp/host.cookie \
  --after-end-probe

# 或以主辦人憑證直接指定活動建立／沿用補給車
npx tsx scripts/fake-support/index.ts \
  --role sweep \
  --server http://127.0.0.1:3905 --event <eventId> --name "收容車 B" \
  --host-cookie tmp/host.cookie \
  --offline-test 10:00-10:20 \
  --after-end-probe
```

角色與選項：

- `--role front`：前方補給。每輪以全隊第一名的路線距離加 5–15 km 為目標（不超過終點），抵達後路邊停留 10–20 分鐘再前往下一點。
- `--role sweep`：隊尾收容。目標為最後一名的路線距離減 0.5–2 km，跟隨區間內車速不超過最後一名，且絕不超越最後一名。
- `--host-cookie <cookie 檔>`：輪詢 snapshot 必填（也可用環境變數 `HOST_COOKIE_FILE`、`HOST_COOKIE` 或 `ADMIN_PASSCODE`）。
- `--speed-kmh <時速>`：最高行駛時速（預設 45）。
- `--poll-sec <秒數>`、`--report-sec <秒數>`：快照輪詢與 Traccar 回報間隔（預設 30 秒與 5 秒）。
- `--offline-test HH:MM-HH:MM`：於指定本機時段呼叫分享開關模擬下線再上線（支援跨午夜，如 `23:55-00:05`）。
- `--after-end-probe`：活動到達 `endsAt` 後補送 1 筆 Traccar 定位，確認回應 `reason: "ride_ended"`；若未被拒則印出「驗證失敗」並以非 0 結束。
- `--seed <整數>`：固定亂數種子以便重現測試。
