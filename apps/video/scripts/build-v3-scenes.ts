/**
 * 沿用 server 場景模組，補齊真實 OSM `features`、`zones`、`streetFurniture` 與 `places`：
 *   1. 市區（大稻埕河濱）：`work-city-v3/{scene.json,map.json}`
 *   2. 山路（風櫃嘴爬坡）：`work-climb-v3/{scene.json,map.json}`
 *   3. 真實地標示範（昆陽 → 武嶺，台14甲線經過武嶺碑 24.13711, 121.27614）：`work-landmark/{scene.json,map.json}`
 *
 * 所有 SQLite 快取與地形圖磚均放在輸出目錄下的暫存路徑，絕不碰 repo 的 data/ 與 .env。
 */
import { enrichRouteWithServerSceneModules } from './enrich-scene.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyGrades,
  buildRoutePoints,
  RecapMapLayer,
  RecapScene,
  RECAP_TERRAIN_FAR_MARGIN_M,
  RECAP_TERRAIN_MID_MARGIN_M,
  RECAP_TERRAIN_NEAR_MARGIN_M,
} from '@cgel/shared';
import { openDb } from '../../server/src/db.js';
import { KvCache } from '../../server/src/mapdata/http.js';
import { OverpassService } from '../../server/src/mapdata/overpass.js';
import { OverpassMapFetcher, mapCorridorsFor, MAP_BUDGET_VIDEO_MS } from '../../server/src/recap/map/service.js';
import { selectMapLayer } from '../../server/src/recap/map/mapLayer.js';
import { RECAP_OSM_ATTRIBUTION } from '../../server/src/recap/scene/landmarks.js';
import { buildTerrainGrid, expandBounds, TERRAIN_ATTRIBUTION, TerrainTileSource } from '../../server/src/recap/scene/terrain.js';

const outDir = process.argv[2] ?? '';
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}

const T02_WORK = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-02/work-v3';
const CLIMB_WORK = path.join(outDir, 'work-climb');
const CACHE_DIR = path.join(outDir, 'work', 'scene-enrich-cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

async function buildWulingLandmarkScene(overpass: OverpassService, cache: KvCache) {
  const landmarkDir = path.join(outDir, 'work-landmark');
  fs.mkdirSync(landmarkDir, { recursive: true });
  const sceneFile = path.join(landmarkDir, 'scene.json');
  const mapFile = path.join(landmarkDir, 'map.json');
  if (fs.existsSync(sceneFile) && fs.existsSync(mapFile)) {
    const existing = RecapScene.parse(JSON.parse(fs.readFileSync(sceneFile, 'utf8')));
    console.log('[landmark] cached:', {
      pts: existing.route?.length,
      features: existing.features?.length,
      landmarks: existing.features?.filter((f) => f.assetId).map((f) => `${f.assetId}@${f.distM}m`),
      zones: existing.zones,
    });
    return;
  }

  // 抓取台14甲線 昆陽 (24.12224, 121.27203) → 武嶺 (24.13711, 121.27614) 真實公開道路（約 2.1 km）
  const ql = `[out:json][timeout:30];
(
  way["highway"~"^(primary|secondary|tertiary|trunk)$"](24.119,121.266,24.142,121.284);
);
out body;
>;
out skel qt;`;
  type RawOverpass = {
    remark?: string;
    elements: Array<
      | { type: 'node'; id: number; lat: number; lon: number }
      | { type: 'way'; id: number; nodes: number[]; tags?: Record<string, string> }
    >;
  };
  const cacheKey = 'landmark-kunyang-wuling-v1';
  const cached = cache.get<RawOverpass>(cacheKey);
  const raw = cached?.value ?? (await overpass.fetchJson<RawOverpass>(ql, { retries: 2 }));
  if (!cached) cache.set(cacheKey, raw, Date.now());

  const nodes = new Map<number, { lat: number; lon: number }>();
  const ways: Array<{ id: number; nodes: number[] }> = [];
  for (const el of raw.elements) {
    if (el.type === 'node') nodes.set(el.id, { lat: el.lat, lon: el.lon });
    else if (el.type === 'way' && el.nodes.length >= 2) ways.push({ id: el.id, nodes: el.nodes });
  }
  const adj = new Map<number, number[]>();
  const addEdge = (a: number, b: number) => {
    const la = adj.get(a) ?? [];
    if (!la.includes(b)) la.push(b);
    adj.set(a, la);
  };
  for (const w of ways) {
    for (let i = 1; i < w.nodes.length; i++) {
      addEdge(w.nodes[i - 1]!, w.nodes[i]!);
      addEdge(w.nodes[i]!, w.nodes[i - 1]!);
    }
  }
  const nearestNode = (lat: number, lon: number) => {
    let best = -1;
    let bestD = Infinity;
    for (const [id, pt] of nodes.entries()) {
      if (!adj.has(id)) continue;
      const d = (pt.lat - lat) ** 2 + (pt.lon - lon) ** 2;
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    return best;
  };
  const startId = nearestNode(24.1225, 121.2722); // 昆陽起點
  const endId = nearestNode(24.1385, 121.2772);   // 經過武嶺碑 (24.13711, 121.27614) 再往前約 200 m

  const dist = new Map<number, number>([[startId, 0]]);
  const prev = new Map<number, number>();
  const visited = new Set<number>();
  while (true) {
    let cur = -1;
    let curD = Infinity;
    for (const [id, d] of dist.entries()) {
      if (!visited.has(id) && d < curD) {
        curD = d;
        cur = id;
      }
    }
    if (cur === -1 || cur === endId) break;
    visited.add(cur);
    const a = nodes.get(cur)!;
    for (const nb of adj.get(cur) ?? []) {
      if (visited.has(nb)) continue;
      const b = nodes.get(nb)!;
      const w = Math.hypot((b.lat - a.lat) * 111_320, (b.lon - a.lon) * 101_800);
      if (curD + w < (dist.get(nb) ?? Infinity)) {
        dist.set(nb, curD + w);
        prev.set(nb, cur);
      }
    }
  }
  if (!prev.has(endId)) throw new Error('Could not connect Kunyang to Wuling on OSM highway 14A');

  const chain: Array<{ lat: number; lng: number }> = [];
  for (let c: number | undefined = endId; c !== undefined; c = prev.get(c)) {
    const pt = nodes.get(c)!;
    chain.push({ lat: pt.lat, lng: pt.lon });
  }
  chain.reverse();

  const lats = chain.map((p) => p.lat);
  const lngs = chain.map((p) => p.lng);
  const bounds = { west: Math.min(...lngs), east: Math.max(...lngs), south: Math.min(...lats), north: Math.max(...lats) };
  const tiles = new TerrainTileSource(path.join(landmarkDir, 'terrain'));
  const near = await buildTerrainGrid(expandBounds(bounds, RECAP_TERRAIN_NEAR_MARGIN_M), tiles.load);
  const mid = await buildTerrainGrid(expandBounds(bounds, RECAP_TERRAIN_MID_MARGIN_M), tiles.load);
  const far = await buildTerrainGrid(expandBounds(bounds, RECAP_TERRAIN_FAR_MARGIN_M), tiles.load);
  const terrain = { near, mid, far };

  const eleAt = (lat: number, lng: number) => {
    const u = Math.max(0, Math.min(1, (lng - near.west) / Math.max(1e-6, near.east - near.west))) * (near.cols - 1);
    const v = Math.max(0, Math.min(1, (near.north - lat) / Math.max(1e-6, near.north - near.south))) * (near.rows - 1);
    const c0 = Math.floor(u), r0 = Math.floor(v);
    const c1 = Math.min(near.cols - 1, c0 + 1), r1 = Math.min(near.rows - 1, r0 + 1);
    const fu = u - c0, fv = v - r0;
    const h = (r: number, c: number) => near.heights[r * near.cols + c] ?? 0;
    return (h(r0, c0) * (1 - fu) + h(r0, c1) * fu) * (1 - fv) + (h(r1, c0) * (1 - fu) + h(r1, c1) * fu) * fv;
  };

  const route = buildRoutePoints(chain.map((p) => ({ lat: p.lat, lng: p.lng, eleM: Math.round(eleAt(p.lat, p.lng) * 10) / 10 })));
  console.log('[landmark] Kunyang->Wuling route:', {
    pts: route.length,
    distM: Math.round(route.at(-1)!.distM),
    startEleM: route[0]!.eleM,
    endEleM: route.at(-1)!.eleM,
  });

  const enriched = await enrichRouteWithServerSceneModules('landmark', route, overpass, cache);
  const mapRes = await new OverpassMapFetcher(overpass, cache).chunks(route, {
    deadlineAt: Date.now() + MAP_BUDGET_VIDEO_MS,
  });
  if (mapRes.failed) throw new Error(`Landmark Overpass map failed: ${mapRes.failed}/${mapRes.total} ${mapRes.error}`);
  const corridors = mapCorridorsFor(route);
  const map = RecapMapLayer.parse(
    selectMapLayer(mapRes.chunks, route, {
      groundCorridorM: corridors.ground,
      buildingCorridorM: corridors.buildings,
    }),
  );

  const startsAt = Date.parse('2026-12-24T01:00:00Z');
  const riders = ['小晴', '阿遠', '小藍'].map((name, i) => ({
    id: 'wl-' + i,
    name,
    color: ['#ed6042', '#ffc033', '#3376d6'][i]!,
  }));
  const tracks = riders.map(({ id }, i) => ({
    riderId: id,
    points: route.map(({ lat, lng, distM }) => ({
      lat,
      lng,
      distM,
      t: startsAt + Math.round(distM * (310 + i * 8)),
    })),
  }));
  const entries = tracks.map((t) => ({
    riderId: t.riderId,
    durationMs: t.points.at(-1)!.t - startsAt,
    estimated: false,
  }));

  const scene = RecapScene.parse({
    version: 1,
    event: { id: 'wuling-landmark-demo', title: '昆陽→武嶺（真實地標示範）', startsAt, endsAt: startsAt + entries.at(-1)!.durationMs },
    route,
    riders,
    tracks,
    cuts: riders.map((r) => ({ riderId: r.id, trackEndsAt: null })),
    places: enriched.places,
    features: enriched.features,
    streetFurniture: enriched.streetFurniture,
    zones: enriched.zones,
    terrain,
    boards: { kom: null, power: [], endurance: { entries } },
    weather: null,
    attributions: [TERRAIN_ATTRIBUTION, RECAP_OSM_ATTRIBUTION, ...map.attributions],
  });
  fs.writeFileSync(sceneFile, JSON.stringify(scene));
  fs.writeFileSync(mapFile, JSON.stringify(map));
}

// RecapScene strips gradePct. Restore it only for the route analysis helpers.
function analysisRoute(scene: RecapScene) {
  const points = scene.route!.map((p) => ({ ...p, gradePct: 0 }));
  applyGrades(points);
  return points;
}

const db = openDb(path.join(CACHE_DIR, 'cache.sqlite'));
try {
  const cache = new KvCache(db);
  const overpass = new OverpassService({ cache });

  // 1. 市區（大稻埕河濱）補齊真實 OSM features / zones / streetFurniture
  const cityDir = path.join(outDir, 'work-city-v3');
  fs.mkdirSync(cityDir, { recursive: true });
  const citySceneOut = path.join(cityDir, 'scene.json');
  const cityMapOut = path.join(cityDir, 'map.json');
  if (!fs.existsSync(citySceneOut)) {
    const baseCity = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(T02_WORK, 'scene.json'), 'utf8')));
    const enriched = await enrichRouteWithServerSceneModules('city-v3', analysisRoute(baseCity), overpass, cache);
    const updated = RecapScene.parse({
      ...baseCity,
      features: enriched.features,
      streetFurniture: enriched.streetFurniture,
      zones: enriched.zones.length ? enriched.zones : baseCity.zones,
      places: enriched.places.length ? enriched.places : baseCity.places,
      attributions: [...new Set([...baseCity.attributions, RECAP_OSM_ATTRIBUTION])],
    });
    fs.writeFileSync(citySceneOut, JSON.stringify(updated));
    fs.copyFileSync(path.join(T02_WORK, 'map.json'), cityMapOut);
  } else {
    console.log('[city-v3] already enriched');
  }

  // 2. 山路（風櫃嘴爬坡）補齊真實 OSM features / zones / streetFurniture
  const climbDir = path.join(outDir, 'work-climb-v3');
  fs.mkdirSync(climbDir, { recursive: true });
  const climbSceneOut = path.join(climbDir, 'scene.json');
  const climbMapOut = path.join(climbDir, 'map.json');
  if (!fs.existsSync(climbSceneOut)) {
    const baseClimb = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(CLIMB_WORK, 'scene.json'), 'utf8')));
    const enriched = await enrichRouteWithServerSceneModules('climb-v3', analysisRoute(baseClimb), overpass, cache);
    const updated = RecapScene.parse({
      ...baseClimb,
      features: enriched.features,
      streetFurniture: enriched.streetFurniture,
      zones: enriched.zones.length ? enriched.zones : baseClimb.zones,
      places: enriched.places.length ? enriched.places : baseClimb.places,
      attributions: [...new Set([...baseClimb.attributions, RECAP_OSM_ATTRIBUTION])],
    });
    fs.writeFileSync(climbSceneOut, JSON.stringify(updated));
    fs.copyFileSync(path.join(CLIMB_WORK, 'map.json'), climbMapOut);
  } else {
    console.log('[climb-v3] already enriched');
  }

  // 3. 真實地標（昆陽 → 武嶺）
  await buildWulingLandmarkScene(overpass, cache);
} finally {
  db.close();
}
