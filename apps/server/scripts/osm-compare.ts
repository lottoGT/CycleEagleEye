/**
 * 本機 OSM 與公用 Overpass 的等價比對（T-30-06）：同一條路線，同一組查詢與解析函式，各取一次，印出比對表。
 *
 *   OSM_LOCAL_DB=<taiwan.sqlite> npx tsx apps/server/scripts/osm-compare.ts --db=<含路線的資料庫副本> --route=<routeId> [--skip-overpass]
 *
 * --db 必須是副本（RouteStore 會 migrate）。路線座標只在記憶體，輸出只有統計數字與 OSM 物件編號，不含座標。
 * 公用 Overpass 這邊用全新的記憶體快取（真的連網），一次比對最多送約二十幾個請求；取不到的項目記錄為「Overpass 失敗」，不重試。
 */
import { DatabaseSync } from 'node:sqlite';
import { corridorTiles } from '@cgel/shared';
import { OverpassMapFetcher } from '../src/recap/map/service.js';
import { selectMapLayer } from '../src/recap/map/mapLayer.js';
import { OverpassSceneFetcher } from '../src/recap/scene/features.js';
import { createMapData } from '../src/mapdata/service.js';
import { openOsmLocal } from '../src/mapdata/osmLocal/index.js';
import { openDb } from '../src/db.js';
import { RouteStore } from '../src/routes/store.js';

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const dbPath = arg('db')!;
const routeId = arg('route')!;
const skipOverpass = process.argv.includes('--skip-overpass');
const osmPath = process.env.OSM_LOCAL_DB!;
if (!dbPath || !routeId || !osmPath) {
  console.error('需要 --db、--route 與環境變數 OSM_LOCAL_DB');
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
const route = new RouteStore(db).get(routeId);
if (!route) throw new Error('找不到路線');
const points = route.points;
console.log(`路線 ${(points[points.length - 1]!.distM / 1000).toFixed(1)} km、${points.length} 點`);

const localOsm = openOsmLocal(osmPath)!;
const overpassCacheDb = openDb(process.env.OSM_COMPARE_OVERPASS_CACHE ?? ':memory:');
const localCacheDb = openDb(process.env.OSM_COMPARE_LOCAL_CACHE ?? ':memory:');
const mk = (local: typeof localOsm | null) => {
  const md = createMapData({ db: local ? localCacheDb : overpassCacheDb, osmLocal: local });
  return {
    md,
    map: new OverpassMapFetcher(md.overpass, md.cache),
    scene: new OverpassSceneFetcher(md.overpass, md.cache),
  };
};

interface Sides<T> {
  local: T | null;
  overpass: T | null;
  tLocal: number;
  tOverpass: number;
  errOverpass?: string;
}

async function both<T>(fn: (s: ReturnType<typeof mk>) => Promise<T>): Promise<Sides<T>> {
  const L = mk(localOsm);
  let t = Date.now();
  const local = await fn(L);
  const tLocal = Date.now() - t;
  if (skipOverpass) return { local, overpass: null, tLocal, tOverpass: 0 };
  const O = mk(null);
  t = Date.now();
  try {
    const overpass = await fn(O);
    return { local, overpass, tLocal, tOverpass: Date.now() - t };
  } catch (err) {
    return { local, overpass: null, tLocal, tOverpass: Date.now() - t, errOverpass: err instanceof Error ? err.message : String(err) };
  }
}

/** 建物／區域沒有 OSM 編號（選取圖層時已去掉），用外環第一點（約 1 m 精度）當鍵 */
const ringKey = (ring: readonly (readonly number[])[]) => `${ring[0]![0]!.toFixed(5)},${ring[0]![1]!.toFixed(5)}`;

const rows: string[][] = [['項目', '本機', 'Overpass', '差異說明']];
const set = <T,>(a: Iterable<T>) => new Set(a);
function jaccardNote<T>(a: Set<T>, b: Set<T>): string {
  const onlyA = [...a].filter((x) => !b.has(x));
  const onlyB = [...b].filter((x) => !a.has(x));
  return `只在本機 ${onlyA.length}、只在 Overpass ${onlyB.length}` + (onlyA.length + onlyB.length > 0 ? `（例：本機 ${onlyA.slice(0, 3).join('/')}；OP ${onlyB.slice(0, 3).join('/')}）` : '');
}
function row(name: string, l: string | number, o: string | number, note: string) {
  rows.push([name, String(l), String(o), note]);
}

// ── 地圖圖層 ──
const deadline = () => Date.now() + 10 * 60_000;
const mapRes = await both(async (s) => {
  const r = await s.map.chunks(points, { deadlineAt: deadline() });
  return { layer: selectMapLayer(r.chunks, points), total: r.total, failed: r.failed, error: r.error };
});
if (mapRes.overpass) {
  const L = mapRes.local!.layer;
  const O = mapRes.overpass.layer;
  row('地圖段數（取到／總）', `${mapRes.local!.total - mapRes.local!.failed}/${mapRes.local!.total}`, `${mapRes.overpass.total - mapRes.overpass.failed}/${mapRes.overpass.total}`, mapRes.overpass.error ?? '');
  row('建物數', L.buildings.length, O.buildings.length, jaccardNote(set(L.buildings.map((b) => ringKey(b.ring))), set(O.buildings.map((b) => ringKey(b.ring)))));
  row('區域數', L.areas.length, O.areas.length, jaccardNote(set(L.areas.map((a) => ringKey(a.ring))), set(O.areas.map((a) => ringKey(a.ring)))));
  row('道路數', L.roads.length, O.roads.length, '');
  const names = (x: typeof L) => set((x.labels ?? []).map((l) => l.name));
  row('地名標籤數', L.labels?.length ?? 0, O.labels?.length ?? 0, jaccardNote(names(L), names(O)));
  row('truncated', L.truncated, O.truncated, '');
  const kinds = (x: typeof L) => {
    const m: Record<string, number> = {};
    for (const a of x.areas) m[a.kind] = (m[a.kind] ?? 0) + 1;
    return JSON.stringify(m);
  };
  row('區域種類分布', kinds(L), kinds(O), '');
  row('耗時 s', (mapRes.tLocal / 1000).toFixed(1), (mapRes.tOverpass / 1000).toFixed(0), '');
} else {
  row('地圖圖層', `${mapRes.local!.layer.buildings.length} 建物／${mapRes.local!.layer.areas.length} 區域／${mapRes.local!.layer.roads.length} 道路`, 'Overpass 失敗', mapRes.errOverpass ?? '');
}

// ── 場景查詢 ──
const nearRes = await both((s) => s.scene.nearFeatures(points, { deadlineAt: deadline() }));
if (nearRes.overpass) {
  const key = (r: NonNullable<typeof nearRes.local>) => set(r.items.map((i) => `${i.kind}:${i.id}`));
  row('近景物件', nearRes.local!.items.length, nearRes.overpass.items.length, jaccardNote(key(nearRes.local!), key(nearRes.overpass)) + (nearRes.overpass.ok ? '' : `；OP 未完整：${nearRes.overpass.error}`));
} else row('近景物件', nearRes.local!.items.length, 'Overpass 失敗', nearRes.errOverpass ?? '');

const farRes = await both((s) => s.scene.farFeatures(points, { deadlineAt: deadline() }));
if (farRes.overpass) {
  const key = (r: NonNullable<typeof farRes.local>) => set(r.items.map((i) => `${i.kind}:${i.id}`));
  row('遠景物件（山峰、燈塔、觀景點、高塔）', farRes.local!.items.length, farRes.overpass.items.length, jaccardNote(key(farRes.local!), key(farRes.overpass)));
}

const coastRes = await both((s) => s.scene.coastlines(points, { deadlineAt: deadline() }));
if (coastRes.overpass) {
  const n = (r: NonNullable<typeof coastRes.local>) => r.lines.reduce((s, l) => s + l.length, 0);
  row('海岸線（線數／點數）', `${coastRes.local!.lines.length}／${n(coastRes.local!)}`, `${coastRes.overpass.lines.length}／${n(coastRes.overpass)}`, '');
}

const tunRes = await both((s) => s.scene.tunnels!(points, { deadlineAt: deadline() }));
if (tunRes.overpass) {
  const key = (r: NonNullable<typeof tunRes.local>) => set(r.ways.map((w) => w.id));
  row('隧道 way', tunRes.local!.ways.length, tunRes.overpass.ways.length, jaccardNote(key(tunRes.local!), key(tunRes.overpass)) + '；名稱：' + [...set(tunRes.local!.ways.map((w) => w.name ?? '(無名)'))].join('、'));
}

const areaRes = await both((s) => s.md.areasOnly(points, { deadlineAt: deadline() }));
if (areaRes.overpass) {
  const key = (r: NonNullable<typeof areaRes.local>) => r.areas.map((a) => `${a.county ?? '?'}/${a.name}`);
  row('行政區段（縣市/區）', areaRes.local!.areas.length, areaRes.overpass.areas.length, `本機：${[...set(key(areaRes.local!))].join('、')}；${jaccardNote(set(key(areaRes.local!)), set(key(areaRes.overpass)))}`);
}

const roadRes = await both((s) => s.md.roadLabels(points));
if (roadRes.overpass) {
  const key = (r: NonNullable<typeof roadRes.local>) => set(r.roads.map((x) => `${x.name ?? ''}|${x.ref ?? ''}`));
  row('路名段', roadRes.local!.roads.length, roadRes.overpass.roads.length, jaccardNote(key(roadRes.local!), key(roadRes.overpass)));
  row('路名查詢的行政區段', roadRes.local!.areas.length, roadRes.overpass.areas.length, '');
}

const poiRes = await both((s) => s.md.pois(points));
if (poiRes.overpass) {
  const key = (r: NonNullable<typeof poiRes.local>) => set(r.pois.filter((p) => p.origin === 'osm').map((p) => p.id));
  const cat = (r: NonNullable<typeof poiRes.local>) => {
    const m: Record<string, number> = {};
    for (const p of r.pois) if (p.origin === 'osm') m[p.category] = (m[p.category] ?? 0) + 1;
    return JSON.stringify(m);
  };
  row('補給點（OSM）', key(poiRes.local!).size, key(poiRes.overpass).size, jaccardNote(key(poiRes.local!), key(poiRes.overpass)));
  row('補給點種類', cat(poiRes.local!), cat(poiRes.overpass), '');
}

void corridorTiles;
const w = [0, 1, 2, 3].map((i) => Math.max(...rows.map((r) => [...r[i]!].length)));
console.log('\n| ' + rows[0]!.join(' | ') + ' |\n|---|---|---|---|');
for (const r of rows.slice(1)) console.log('| ' + r.join(' | ') + ' |');
void w;
console.log(`\n資料來源：本機 ${localOsm.meta.dataTimestamp}；Overpass 為執行當下的資料（${new Date().toISOString()}）`);
