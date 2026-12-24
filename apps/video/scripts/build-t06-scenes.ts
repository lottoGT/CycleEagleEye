import fs from 'node:fs';
import path from 'node:path';
// node --import tsx apps/video/scripts/build-t06-scenes.ts OUT [DACB]
// 可先用 OSM_DIR=OUT/work/osm 建置本機圖層。公開道路拓撲仍取自 Overpass 快取。
import { openOsmLocal } from '../../server/src/mapdata/osmLocal/index.js';
import { OverpassService } from '../../server/src/mapdata/overpass.js';
import { filterPublicSequence } from '../../server/src/privacy/filter.js';
import { cases, db, osm, cache, geometry, work, type Key } from './t06-roads.js';
import { enrichRouteWithServerSceneModules } from './enrich-scene.js';
import {
  detectClimbs,
  sampleAlongRoute,
  TelemetryReport,
  buildRoutePoints,
  RecapMapLayer,
  RecapScene,
  RECAP_TERRAIN_FAR_MARGIN_M,
  RECAP_TERRAIN_MID_MARGIN_M,
  RECAP_TERRAIN_NEAR_MARGIN_M,
} from '@cgel/shared';
import { OverpassMapFetcher, mapCorridorsFor, MAP_BUDGET_VIDEO_MS } from '../../server/src/recap/map/service.js';
import { selectMapLayer } from '../../server/src/recap/map/mapLayer.js';
import { RECAP_OSM_ATTRIBUTION } from '../../server/src/recap/scene/landmarks.js';
import {
  buildTerrainGrid,
  expandBounds,
  TERRAIN_ATTRIBUTION,
  TerrainTileSource,
} from '../../server/src/recap/scene/terrain.js';

let nextTile = 0;
const local = openOsmLocal(path.join(work, 'osm', 'taiwan.sqlite'));
const layers = local ? new OverpassService({ cache, local }) : osm;
const tiles = new TerrainTileSource(path.join(work, 'terrain'), async (url, init) => {
  const when = Math.max(nextTile, Date.now());
  nextTile = when + 650;
  await new Promise((resolve) => setTimeout(resolve, when - Date.now()));
  return fetch(url, init);
});

async function build(key: Key) {
  const dir = path.join(work, key);
  fs.mkdirSync(dir, { recursive: true });
  const chain = await geometry(key);
  console.log(key, chain.length, 'OSM points');
  const lats = chain.map((p) => p.lat);
  const lngs = chain.map((p) => p.lng);
  const bounds = {
    west: Math.min(...lngs),
    east: Math.max(...lngs),
    south: Math.min(...lats),
    north: Math.max(...lats),
  };

  const near = await buildTerrainGrid(expandBounds(bounds, RECAP_TERRAIN_NEAR_MARGIN_M), tiles.load);
  const mid = await buildTerrainGrid(expandBounds(bounds, RECAP_TERRAIN_MID_MARGIN_M), tiles.load);
  const far = await buildTerrainGrid(expandBounds(bounds, RECAP_TERRAIN_FAR_MARGIN_M), tiles.load);
  const terrain = { near, mid, far };

  const eleAt = (lat: number, lng: number) => {
    const u = Math.max(0, Math.min(1, (lng - near.west) / Math.max(1e-6, near.east - near.west))) * (near.cols - 1);
    const v = Math.max(0, Math.min(1, (near.north - lat) / Math.max(1e-6, near.north - near.south))) * (near.rows - 1);
    const c0 = Math.floor(u),
      r0 = Math.floor(v);
    const c1 = Math.min(near.cols - 1, c0 + 1),
      r1 = Math.min(near.rows - 1, r0 + 1);
    const fu = u - c0,
      fv = v - r0;
    const h = (r: number, c: number) => near.heights[r * near.cols + c] ?? 0;
    return (h(r0, c0) * (1 - fu) + h(r0, c1) * fu) * (1 - fv) + (h(r1, c0) * (1 - fu) + h(r1, c1) * fu) * fv;
  };

  const route = buildRoutePoints(
    chain.map((p) => ({ lat: p.lat, lng: p.lng, eleM: Math.round(eleAt(p.lat, p.lng) * 10) / 10 })),
  );
  console.log(
    key,
    detectClimbs(route).climbs.map((c) => [c.summit.distM, c.gainM, c.averageGradePct]),
  );
  const [title, count] = cases[key];
  const startsAt = Date.UTC(2026, 11, 24, 1);
  const names =
    '小橘 阿墨 芋圓 小溪 阿霧 米粒 糖豆 星河 松果 奶茶 海鹽 阿沫 曙光 丹青 小麥 蘇打 青瓜 小鹿 山雀 北風'.split(' ');
  const colors = ['#d54828', '#354879', '#9050b2', '#128570', '#ae3c60', '#eb9821', '#4f79cd', '#3d9452'];
  const riders = names.slice(0, count).map((name, i) => ({ id: key + i, name, color: colors[i % colors.length] }));
  const samples = sampleAlongRoute(route, 25);
  const total = route.at(-1)!.distM;
  const retired = key === 'B' ? 'B7' : null;
  const durations = new Map<string, number>();
  const tracks = riders.map(({ id }, i) => {
    // RecapScene 只保存共用路線高度。先驗證一位實際缺少高度欄位的輸入，再轉為公開軌跡。
    const reports = samples
      .filter((p) => id !== retired || p.routeDistM < total * 0.42)
      .map(({ lat, lng, routeDistM }) =>
        TelemetryReport.parse({
          lat,
          lng,
          source: 'simulator',
          ts: startsAt + Math.round(routeDistM * (165 + i * (key === 'D' ? 1.65 : 5)) + i * 700),
          ...(id === 'C1' ? {} : { eleM: eleAt(lat, lng) }),
        }),
      );
    if (key === 'C') fs.writeFileSync(path.join(dir, id + '-telemetry.json'), JSON.stringify(reports));
    // The public track is trimmed, but the recorded ride duration is not.
    durations.set(id, reports.at(-1)!.ts - reports[0]!.ts);
    const points = reports.map(({ ts, lat, lng }, j) => ({ lat, lng, distM: samples[j]!.routeDistM, t: ts }));
    return {
      riderId: id,
      points: id === 'D4' ? filterPublicSequence(points, { endpointM: 300, hideEnd: true, zones: [] }) : points,
    };
  });
  const entries = tracks
    .filter((t) => t.riderId !== retired)
    .map((t) => ({ riderId: t.riderId, durationMs: durations.get(t.riderId)!, estimated: false }));
  const scene = RecapScene.parse({
    version: 1,
    event: { title, id: key, startsAt, endsAt: Math.max(...tracks.map((t) => t.points.at(-1)!.t)) },
    riders,
    tracks,
    route,
    terrain,
    cuts: tracks.map((t) => ({ riderId: t.riderId, trackEndsAt: t.riderId === retired ? t.points.at(-1)!.t : null })),
    places: [],
    boards: { kom: null, power: [], endurance: { entries } },
    weather: null,
    attributions: [TERRAIN_ATTRIBUTION, RECAP_OSM_ATTRIBUTION],
  });
  fs.writeFileSync(path.join(dir, 'base.json'), JSON.stringify(scene));
}

async function enrich(key: Key) {
  const dir = path.join(work, key);
  const scene = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(dir, 'base.json'), 'utf8')));
  const route = buildRoutePoints(scene.route!);
  const extras = await enrichRouteWithServerSceneModules(key, route, layers, cache);
  const result = await new OverpassMapFetcher(layers, cache).chunks(route, {
    deadlineAt: Date.now() + MAP_BUDGET_VIDEO_MS,
  });
  if (result.failed) throw Error(key + ' ' + result.error);
  const c = mapCorridorsFor(route);
  const map = RecapMapLayer.parse(
    selectMapLayer(result.chunks, route, { groundCorridorM: c.ground, buildingCorridorM: c.buildings }),
  );
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(map));
  fs.writeFileSync(
    path.join(dir, 'scene.json'),
    JSON.stringify(
      RecapScene.parse({
        ...scene,
        ...extras,
        attributions: [...new Set([...scene.attributions, ...map.attributions])],
      }),
    ),
  );
  console.log(key, 'ready', map.roads.length);
}
try {
  const keys = (process.argv[3] ?? 'DACB').split('') as Key[];
  for (const key of keys) await build(key);
  if (!process.argv.includes('--base-only')) for (const key of keys) await enrich(key);
} finally {
  db.close();
}
