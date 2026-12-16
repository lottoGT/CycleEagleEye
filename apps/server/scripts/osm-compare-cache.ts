/**
 * 等價比對（逐單位版）：公用 Overpass 當天常逾時，整條路線比總數會不公平。
 * 這支腳本比兩邊「都成功取得」的快取單位（地圖區段、補給點格子、遠景格子、近景區段、行政區取樣點），
 * 同一個單位用同一個查詢與解析函式，所以差異只會來自資料本身（日期）或本機查詢層。
 *   npx tsx apps/server/scripts/osm-compare-cache.ts --overpass=<osm-compare 的 Overpass 快取> --local=<本機快取>
 * 兩個快取檔都由 osm-compare.ts 產生（OSM_COMPARE_OVERPASS_CACHE、OSM_COMPARE_LOCAL_CACHE）。只印統計與 OSM 編號。
 */
import { DatabaseSync } from 'node:sqlite';
import { selectMapLayer, type RawMapChunk } from '../src/recap/map/mapLayer.js';
import { RouteStore } from '../src/routes/store.js';

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)!;
const load = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  const m = new Map<string, unknown>();
  for (const r of db.prepare('SELECT key, value FROM mapdata_cache').all() as { key: string; value: string }[]) {
    m.set(r.key.replace(/^osmlocal:[^:]*:[^:]*:[^:]*:/, '').replace(/^osmlocal:[^:]+Z:/, ''), JSON.parse(r.value));
  }
  return m;
};
const op = load(arg('overpass'));
const lo = load(arg('local'));

const fam = (k: string) => (k.match(/^(recap:map:v3|overpass:v3|scene:far:v1|scene:near:v2|roadlabels:area:v1|scene:coast|scene:tunnel)/)?.[1] ?? null);
interface Acc { units: number; onlyLocal: number; onlyOp: number; both: number; mismatchUnits: number; examples: string[] }
const stats = new Map<string, Acc>();
const acc = (f: string) => stats.get(f) ?? (stats.set(f, { units: 0, onlyLocal: 0, onlyOp: 0, both: 0, mismatchUnits: 0, examples: [] }), stats.get(f)!);

function ids(f: string, v: unknown): string[] {
  const o = v as never as Record<string, unknown> & unknown[];
  if (f === 'recap:map:v3') {
    const c = v as { buildings: { id: string }[]; areas: { id: string }[]; roads: { id: string }[]; labels?: { id: string }[] };
    return [
      ...c.buildings.map((b) => `b:${b.id}`),
      ...c.areas.map((a) => `a:${a.id}`),
      ...c.roads.map((r) => `r:${r.id}`),
      ...(c.labels ?? []).map((l) => `l:${l.id}`),
    ];
  }
  if (f === 'overpass:v3') return (o as unknown as { id: string }[]).map((p) => p.id);
  if (f === 'scene:far:v1' || f === 'scene:near:v2') return (o as unknown as { id: string; kind: string }[]).map((p) => `${p.kind}:${p.id}`);
  if (f === 'roadlabels:area:v1') {
    const a = (v as { area: { name: string; county: string | null } | null }).area;
    return a ? [`${a.county}/${a.name}`] : [];
  }
  return [JSON.stringify(v)];
}

for (const [key, v] of op) {
  const f = fam(key);
  if (!f) continue;
  const a = acc(f);
  const l = lo.get(key);
  if (l === undefined) {
    a.onlyOp++;
    continue;
  }
  a.units++;
  const A = new Set(ids(f, l));
  const B = new Set(ids(f, v));
  const onlyL = [...A].filter((x) => !B.has(x));
  const onlyO = [...B].filter((x) => !A.has(x));
  a.onlyLocal += onlyL.length;
  a.onlyOp += onlyO.length;
  a.both += [...A].filter((x) => B.has(x)).length;
  if (onlyL.length + onlyO.length > 0) {
    a.mismatchUnits++;
    if (a.examples.length < 4) a.examples.push(`本機獨有 ${onlyL.slice(0, 3).join('/') || '-'}；OP 獨有 ${onlyO.slice(0, 3).join('/') || '-'}`);
  }
}
console.log('| 單位種類 | 兩邊都有的單位數 | 兩邊共有物件 | 只在本機 | 只在 Overpass | 有差異的單位 | 例 |\n|---|---|---|---|---|---|---|');
for (const [f, a] of stats) console.log(`| ${f} | ${a.units} | ${a.both} | ${a.onlyLocal} | ${a.onlyOp} | ${a.mismatchUnits} | ${a.examples.join(' ‖ ')} |`);

// ── 選圖層之後（影片實際用的）：兩邊都有的地圖區段，套同一個 selectMapLayer（走廊精確裁切）再比 ──
const dbArg = process.argv.find((a) => a.startsWith('--db='));
const routeArg = process.argv.find((a) => a.startsWith('--route='));
if (dbArg && routeArg) {
  const route = new RouteStore(new DatabaseSync(dbArg.slice(5))).get(routeArg.slice(8))!;
  const keys = [...op.keys()].filter((k) => k.startsWith('recap:map:v3:') && lo.has(k));
  const L = selectMapLayer(keys.map((k) => lo.get(k) as RawMapChunk), route.points);
  const O = selectMapLayer(keys.map((k) => op.get(k) as RawMapChunk), route.points);
  const shoe = (r: readonly (readonly number[])[]) => {
    let s = 0;
    for (let i = 0; i < r.length; i++) {
      const j = (i + 1) % r.length;
      s += r[i]![1]! * r[j]![0]! - r[j]![1]! * r[i]![0]!;
    }
    return (Math.abs(s) / 2) * 111320 * 111320 * Math.cos((r[0]![0]! * Math.PI) / 180);
  };
  const area = (l: typeof L, k: 'buildings' | 'areas') => Math.round(l[k].reduce((a, x) => a + shoe(x.ring), 0));
  const roadLen = (l: typeof L) =>
    Math.round(l.roads.reduce((a, x) => a + x.points.reduce((d, p, i) => (i === 0 ? 0 : d + Math.hypot((p[0] - x.points[i - 1]![0]) * 111320, (p[1] - x.points[i - 1]![1]) * 111320 * 0.91)), 0), 0));
  const names = (l: typeof L) => new Set((l.labels ?? []).map((x) => x.name));
  console.log(`\n選圖層之後（${keys.length} 個共有區段）：`);
  console.log('| 項目 | 本機 | Overpass |\n|---|---|---|');
  console.log(`| 建物數／總面積 m² | ${L.buildings.length}／${area(L, 'buildings')} | ${O.buildings.length}／${area(O, 'buildings')} |`);
  console.log(`| 區域數／總面積 m² | ${L.areas.length}／${area(L, 'areas')} | ${O.areas.length}／${area(O, 'areas')} |`);
  console.log(`| 道路數／總長 m | ${L.roads.length}／${roadLen(L)} | ${O.roads.length}／${roadLen(O)} |`);
  console.log(`| 地名標籤數 | ${L.labels?.length ?? 0} | ${O.labels?.length ?? 0}（名稱集合${[...names(L)].every((n) => names(O).has(n)) && names(L).size === names(O).size ? '完全相同' : '有差異'}） |`);
}
