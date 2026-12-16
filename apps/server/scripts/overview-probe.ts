/**
 * 大範圍底圖與景點標籤的快速量測（T-30-05）：GPX → 路線 → 本機 OSM 查 overview 與 map 標籤（不查建物以外的地圖、不開 port）。
 *   OSM_LOCAL_DB=<taiwan.sqlite> npx tsx apps/server/scripts/overview-probe.ts --gpx=<檔案> [--labels]
 * 輸出：overview 要素數、頂點數、truncated、塊數、耗時、JSON 大小；--labels 另外列各種類標籤數與景點名單。
 * GPX 與座標只在本機使用，輸出只有統計（景點名字是 OSM 公開資料）。
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (name: string) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name: string) => process.argv.slice(2).includes(`--${name}`);
const gpx = path.resolve(arg('gpx')!);
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'ovprobe-'));
process.env.DATA_DIR = tmp;

const { buildRoutePoints, haversineM } = await import('@cgel/shared');
const { config } = await import('../src/config.js');
const { openOsmLocal } = await import('../src/mapdata/osmLocal/index.js');
const { openDb } = await import('../src/db.js');
const { KvCache } = await import('../src/mapdata/http.js');
const { OverpassService } = await import('../src/mapdata/overpass.js');
const { OverpassOverviewFetcher, overviewVertexCount } = await import('../src/recap/map/overview.js');
const { OverpassMapFetcher } = await import('../src/recap/map/service.js');
const { selectMapLayer } = await import('../src/recap/map/mapLayer.js');

const xml = fs.readFileSync(gpx, 'utf8');
const raw: Array<{ lat: number; lng: number; eleM: number | null }> = [];
for (const m of xml.matchAll(/<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"/g)) raw.push({ lat: Number(m[1]), lng: Number(m[2]), eleM: null });
const thinned: typeof raw = [];
for (const p of raw) if (!thinned.length || haversineM(thinned.at(-1)!, p) >= 12) thinned.push(p);
const points = buildRoutePoints(thinned);

const local = openOsmLocal(config.osmLocalDb);
if (!local) throw new Error(`沒有本機 OSM：${config.osmLocalDb}`);
const cache = new KvCache(openDb(path.join(tmp, 'probe.sqlite')));
const overpass = new OverpassService({ cache, local });

const t0 = Date.now();
const ov = await new OverpassOverviewFetcher(overpass, cache).fetch(points);
const info: Record<string, unknown> = {
  routeKm: Math.round(points.at(-1)!.distM / 100) / 10,
  chunks: ov.chunksTotal,
  failed: ov.chunksFailed,
  ms: ov.elapsedMs,
};
if (ov.overview) {
  const o = ov.overview;
  Object.assign(info, {
    roads: o.roads.length,
    roadsByKind: Object.fromEntries(['motorway', 'trunk', 'primary'].map((k) => [k, o.roads.filter((r) => r.kind === k).length])),
    water: o.water.length,
    urban: o.urban.length,
    places: o.places.length,
    cities: o.places.filter((p) => p.kind === 'city').length,
    vertices: overviewVertexCount(o),
    truncated: o.truncated,
    jsonKB: Math.round(JSON.stringify(o).length / 1024),
  });
}
console.log(JSON.stringify(info));

if (flag('labels')) {
  const res = await new OverpassMapFetcher(overpass, cache).chunks(points);
  const layer = selectMapLayer(res.chunks, points);
  const labels = layer.labels ?? [];
  const byKind: Record<string, number> = {};
  for (const l of labels) byKind[l.kind] = (byKind[l.kind] ?? 0) + 1;
  console.log(JSON.stringify({ chunks: res.total, failed: res.failed, labels: labels.length, byKind, truncated: layer.truncated }));
  if (flag('scenic')) for (const l of labels.filter((x) => ['attraction', 'beach', 'bay'].includes(x.kind))) console.log(`${l.kind}\t${l.name}\t${Math.round(l.distM / 100) / 10} km\toff ${l.offRouteM} m`);
}
fs.rmSync(tmp, { recursive: true, force: true });
