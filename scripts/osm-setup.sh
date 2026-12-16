#!/usr/bin/env bash
# 下載台灣 OSM 資料（Geofabrik，ODbL）並建成本機查詢資料庫 data/osm/taiwan.sqlite（已列入 .gitignore）。
# 之後 server 偵測到這個檔案就用本機資料取代公用 Overpass；沒有檔案就照舊用 Overpass。
#
#   bash scripts/osm-setup.sh            # 首次：下載 PBF 並建庫（PBF 已存在就不重新下載）
#   bash scripts/osm-setup.sh --update   # 更新：重新下載最新 PBF 並重建（建議每週一次，不自動排程）
#   bash scripts/osm-setup.sh --rebuild  # 不下載，只用現有 PBF 重建資料庫（改了過濾條件時）
#
# 需要：osmium-tool（brew install osmium-tool）、Node（內建 node:sqlite）。不需要 Java、Docker。
# 建庫期間 server 可以照常執行：新資料庫建好後以 rename 換上，server 重啟才會讀到新檔。
#
# 環境變數：
#   OSM_DIR    資料夾（預設 data/osm）
#   OSM_PBF_URL  PBF 網址（預設 Geofabrik 台灣）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${OSM_DIR:-$ROOT/data/osm}"
URL="${OSM_PBF_URL:-https://download.geofabrik.de/asia/taiwan/taiwan-latest.osm.pbf}"
PBF="$DIR/taiwan-latest.osm.pbf"
DB="$DIR/taiwan.sqlite"
WORK="$DIR/.work"
MODE="${1:-}"

command -v osmium >/dev/null || { echo "找不到 osmium。請先執行：brew install osmium-tool" >&2; exit 1; }
mkdir -p "$DIR"

# ───── 1. 下載（只連 Geofabrik） ─────
if [ "$MODE" = "--rebuild" ] && [ -f "$PBF" ]; then
  echo "==> 使用現有 PBF"
elif [ ! -f "$PBF" ] || [ "$MODE" = "--update" ]; then
  echo "==> 下載 $URL"
  curl -fL --retry 3 -o "$PBF.part" "$URL"
  curl -fsL --retry 3 -o "$PBF.md5" "$URL.md5"
  expected="$(awk '{print $1}' "$PBF.md5")"
  actual="$(md5 -q "$PBF.part" 2>/dev/null || md5sum "$PBF.part" | awk '{print $1}')"
  [ "$expected" = "$actual" ] || { echo "md5 不符（預期 $expected，實際 $actual），已保留 $PBF.part 供檢查" >&2; exit 1; }
  mv "$PBF.part" "$PBF"
else
  echo "==> PBF 已存在，略過下載（要更新請加 --update）"
fi

TS="$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$PBF" 2>/dev/null || true)"
[ -n "$TS" ] || TS="$(osmium fileinfo -g header.option.timestamp "$PBF" 2>/dev/null || true)"
echo "==> 資料時間 ${TS:-不明}"

# ───── 2. 過濾：只留查詢層用得到的標籤（想多收別的種類，改這裡後 --rebuild） ─────
# 橋（T-20261202-01）：道路上的橋靠 `w/highway` 已經帶著 bridge、bridge:name、name 標籤；man_made=bridge 的橋區域要另外收（下面的 man_made 行）。
rm -rf "$WORK" && mkdir -p "$WORK"
trap 'rm -rf "$WORK"' EXIT
echo "==> 過濾標籤"
osmium tags-filter "$PBF" \
  nwr/building \
  nwr/landuse \
  nwr/leisure \
  nwr/natural=peak,wood,water,scrub,grassland,heath,wetland,coastline,beach,bay,cape,volcano \
  nwr/waterway=riverbank \
  w/highway \
  n/highway=traffic_signals,street_lamp \
  nwr/amenity=school,college,university,townhall,police,fire_station,courthouse,hospital,place_of_worship,fuel,drinking_water,toilets \
  nwr/shop=convenience,bicycle,betel_nut,beetlenut,betelnut,kiosk,tobacco \
  nwr/office=government \
  nwr/railway=station,halt \
  nwr/aeroway=aerodrome \
  wr/boundary=national_park,administrative \
  nwr/areca=yes \
  nwr/man_made=lighthouse,tower,communications_tower,bridge \
  nwr/tourism=viewpoint,attraction,museum,theme_park \
  n/place=city,town,village,suburb,hamlet,island \
  -o "$WORK/filtered.osm.pbf" --overwrite

# ───── 3. 匯出幾何（multipolygon 帶洞由 osmium 組好）並匯入 SQLite ─────
cat > "$WORK/export.json" <<'JSON'
{
  "attributes": { "type": true, "id": true },
  "linear_tags": ["highway", "railway", "waterway", "man_made", "barrier", "natural=coastline"],
  "area_tags": ["building", "landuse", "leisure", "amenity", "shop", "aeroway", "boundary", "tourism", "natural", "waterway=riverbank", "man_made"],
  "exclude_tags": []
}
JSON
echo "==> 匯出並匯入 SQLite（幾分鐘）"
osmium export "$WORK/filtered.osm.pbf" -f geojsonseq -c "$WORK/export.json" \
  --geometry-types=point,linestring,polygon --index-type=sparse_file_array,"$WORK/index.bin" 2>"$WORK/export.log" \
  | (cd "$ROOT" && npx tsx apps/server/scripts/osm-import.ts --out="$DB.building" --timestamp="$TS" --source="$(basename "$PBF")" --url="$URL")
# 幾何組不起來的 relation（例如海上不封閉的行政界）osmium 會警告並略過，記錄筆數
echo "==> osmium 警告筆數：$(grep -ciE 'warning|error|geometry' "$WORK/export.log" || true)"

# 原子換上；舊檔留到換完才刪
mv "$DB.building" "$DB"
du -sh "$DIR" | awk '{print "佔用空間（含 PBF）： " $1}'
echo "完成。重啟 server 後生效。資料版權：© OpenStreetMap contributors (ODbL)。"
