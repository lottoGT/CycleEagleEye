/**
 * 路線經過的橋診斷（T-20261202-01 B，不寫任何正式資料）：從 RecapScene 的路線出發，用本機 OSM 走與正式流程相同的
 * 查詢與解析（OverpassMapFetcher → parseMapElements），列出路線附近所有「有名字的橋」候選，
 * 以及每一座被收或被排除的原因（路線在 30 m 內的取樣點數、其中方向平行的、其中橋面比平面道路近的）。
 *   OSM_LOCAL_DB=<taiwan.sqlite> node --import tsx apps/server/scripts/bridges-probe.ts --scene=<scene.json> [--all]
 * 預設只列「路線在 30 m 內有取樣點」的候選（才有可能被收）；--all 連 30 m 外的也列。
 * 場景含座標，只放暫存；輸出只有橋名與里程。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RouteCorridor, RecapScene, withCumulativeDistance, type RoutePoint } from '@cgel/shared';

const arg = (name: string, def?: string) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const all = process.argv.includes('--all');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridges-probe-'));
process.env.DATA_DIR = tmp;

const { openDb } = await import('../src/db.js');
const { createMapData } = await import('../src/mapdata/service.js');
const { openOsmLocal } = await import('../src/mapdata/osmLocal/index.js');
const { OverpassMapFetcher, mapCorridorsFor } = await import('../src/recap/map/service.js');
const { bridgeCenterline, bridgeRouteContext, bridgeTally } = await import('../src/recap/map/bridges.js');

const dbPath = process.env.OSM_LOCAL_DB;
if (!dbPath) throw new Error('請設定 OSM_LOCAL_DB=<taiwan.sqlite>');
const osmLocal = openOsmLocal(dbPath);
if (!osmLocal) throw new Error(`找不到本機 OSM：${dbPath}`);
const scene = RecapScene.parse(JSON.parse(fs.readFileSync(arg('scene')!, 'utf8')));
if (!scene.route) throw new Error('場景沒有路線');
const points: RoutePoint[] = withCumulativeDistance(scene.route.map((p) => ({ lat: p.lat, lng: p.lng, eleM: p.eleM })));
const mapData = createMapData({ db: openDb(path.join(tmp, 'probe.sqlite')), clock: Date.now, osmLocal });
const fetcher = new OverpassMapFetcher(mapData.overpass, mapData.cache, Date.now);
const res = await fetcher.chunks(points);
console.log(`路線 ${(points[points.length - 1]!.distM / 1000).toFixed(1)} km，走廊 ${JSON.stringify(mapCorridorsFor(points))}，${res.total - res.failed}/${res.total} 段`);

// 與 selectMapLayer 相同：合併各段（同 id 只留一個）
const byId = new Map<string, NonNullable<(typeof res.chunks)[number]['labels']>[number]>();
const roadById = new Map<string, (typeof res.chunks)[number]['roads'][number]>();
for (const c of res.chunks) {
  for (const l of c.labels ?? []) if (l.kind === 'bridge') byId.set(l.id, l);
  for (const r of c.roads) roadById.set(r.id, r);
}
const route = points;
const corridor = new RouteCorridor(route, 300);
const ctx = bridgeRouteContext(route, corridor, [...roadById.values()]);
const rows: Array<{ id: string; name: string; src: string; shape: string; tally: ReturnType<typeof bridgeTally> }> = [];
for (const c of byId.values()) {
  const cl = bridgeCenterline(c.shape);
  if (!cl) continue;
  rows.push({ id: c.id, name: c.name, src: c.bridgeSource ?? '?', shape: c.shape.type, tally: bridgeTally(cl, ctx) });
}
const near = rows.filter((r) => r.tally.near > 0);
console.log(`有名字的橋候選 ${byId.size}（有幾何方向 ${rows.length}）；路線在 30 m 內有取樣點 ${near.length}；收 ${rows.filter((r) => r.tally.result).length}`);
const fmt = (r: (typeof rows)[number]) =>
  `${r.tally.result ? '收  ' : '排除'} ${r.name}\t${r.src}/${r.shape}\t取樣 ${r.tally.samples}\t30m內 ${r.tally.near}\t平行 ${r.tally.parallel}\t橋面 ${r.tally.onBridge}\t${r.tally.result ? `里程 ${(r.tally.result.distM / 1000).toFixed(2)} km` : ''}`;
for (const r of (all ? rows : near).sort((a, b) => (a.tally.result?.distM ?? 1e12) - (b.tally.result?.distM ?? 1e12))) console.log(fmt(r));
fs.rmSync(tmp, { recursive: true, force: true });
