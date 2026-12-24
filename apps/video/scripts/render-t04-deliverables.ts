/**
 * T-20261224-04 驗收產出腳本：
 *   --city        輸出 city-v2.mp4（12 秒）、compare-target-city.png、traffic-check.png
 *   --climb       從 OSM 抓取風櫃嘴真實道路與海拔，輸出 climb-v1.mp4（12 秒）、compare-target-climb.png
 *   --full-city   輸出 recap-city-full.mp4 與每 2 秒抽幀拼圖 recap-city-grid-2s.png
 *   --full-climb  輸出 recap-climb-full.mp4 與每 2 秒抽幀拼圖 recap-climb-grid-2s.png
 * 嚴格使用 port 3974（3950–3999）、concurrency 2，不碰 repo data/ 與 .env。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import {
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
import { buildTerrainGrid, expandBounds, TERRAIN_ATTRIBUTION, TerrainTileSource } from '../../server/src/recap/scene/terrain.js';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { makeHeightAt } from '../src/map3d/geometry.js';
import { buildMapWorldIndex } from '../src/map3d/world.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';
import { computePaintedCameraTrack } from '../src/painted/paintedDirector.js';
import {
  computeSampleReelTrack,
  SAMPLE_HUD_SETTLE_FRAMES,
  SAMPLE_SHOT1_FRAMES,
  SAMPLE_SHOT2_FRAMES,
  SAMPLE_TOTAL_FRAMES,
} from '../src/painted/sampleReel.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import { buildTrafficPlan, evaluateTrafficAtTime } from '../src/painted/traffic.js';

const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Specify an absolute output directory');
}
const runCity = process.argv.includes('--city');
const runClimb = process.argv.includes('--climb');
const runFullCity = process.argv.includes('--full-city');
const runFullClimb = process.argv.includes('--full-climb');
const runV2 = process.argv.includes('--v2');
const probeClimb = process.argv.includes('--probe-climb');
const stillsOnly = process.argv.includes('--stills');
const scaleArg = process.argv.find((a) => a.startsWith('--scale='));
const renderScale = scaleArg ? Number(scaleArg.slice('--scale='.length)) : 1;
const probeTagArg = process.argv.find((a) => a.startsWith('--tag='));
const probeTag = probeTagArg ? probeTagArg.slice('--tag='.length) : '1';

const T02_WORK = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-02/work-v3';
const REF_DIR = '/Volumes/AI-SSD/God-eye-rider/驗收截圖/T-20261224-03/ref';
const TARGET_CITY = path.join(REF_DIR, 'target-style.png');
const TARGET_CLIMB = path.join(REF_DIR, 'target-climb.png');

fs.mkdirSync(outDir, { recursive: true });
const workDir = path.join(outDir, 'work');
fs.mkdirSync(workDir, { recursive: true });

function makeSideBySide(leftPath: string, rightPath: string, outPath: string) {
  const filter = [
    '[0:v]scale=-2:1200,pad=iw+14:ih:0:0:color=0x16202c[l]',
    '[1:v]scale=-2:1200[r]',
    '[l][r]hstack=inputs=2,pad=iw+24:ih+24:12:12:color=0x16202c',
  ].join(';');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', leftPath, '-i', rightPath, '-filter_complex', filter, '-frames:v', '1', outPath]);
}

function loadCityData() {
  const scene = RecapScene.parse(JSON.parse(fs.readFileSync(path.join(T02_WORK, 'scene.json'), 'utf8')));
  const map = RecapMapLayer.parse(JSON.parse(fs.readFileSync(path.join(T02_WORK, 'map.json'), 'utf8')));
  return { scene, map };
}

/**
 * 從公開 OSM 道路抓取風櫃嘴真實爬坡路段（萬溪產業道路往風櫃嘴，約 3.5–4.5 km），
 * 搭配真實 AWS Terrain Tiles 海拔與合成示範車手（不用直線頂替、不取用真實車手紀錄）。
 */
async function loadOrBuildClimbData() {
  const climbWork = path.join(outDir, 'work-climb');
  fs.mkdirSync(climbWork, { recursive: true });
  const sceneFile = path.join(climbWork, 'scene.json');
  const mapFile = path.join(climbWork, 'map.json');
  if (fs.existsSync(sceneFile) && fs.existsSync(mapFile)) {
    return {
      scene: RecapScene.parse(JSON.parse(fs.readFileSync(sceneFile, 'utf8'))),
      map: RecapMapLayer.parse(JSON.parse(fs.readFileSync(mapFile, 'utf8'))),
    };
  }

  const db = openDb(path.join(climbWork, 'cache.sqlite'));
  try {
    const cache = new KvCache(db);
    const overpass = new OverpassService({ cache });

    // 抓取萬溪產業道路（楓林橋 25.1145,121.5844 → 風櫃嘴 25.1342,121.6001）真實 OSM 連通山路（約 4–4.5 km）
    const ql = `[out:json][timeout:30];
(
  way["highway"~"^(tertiary|secondary|unclassified)$"](25.108,121.574,25.140,121.606);
);
out body;
>;
out skel qt;`;
    type RawOverpass = {
      elements: Array<
        | { type: 'node'; id: number; lat: number; lon: number }
        | { type: 'way'; id: number; nodes: number[]; tags?: Record<string, string> }
      >;
    };
    const cacheKey = 'climb-fengguizui-wanxi-v2';
    const cached = cache.get<RawOverpass>(cacheKey);
    const raw = cached?.value ?? (await overpass.fetchJson<RawOverpass>(ql, { retries: 2 }));
    if (!cached) cache.set(cacheKey, raw, Date.now());
    const nodes = new Map<number, { lat: number; lon: number }>();
    const ways: Array<{ id: number; nodes: number[] }> = [];
    for (const el of raw.elements) {
      if (el.type === 'node') nodes.set(el.id, { lat: el.lat, lon: el.lon });
      else if (el.type === 'way' && el.nodes.length >= 2) ways.push({ id: el.id, nodes: el.nodes });
    }
    if (!ways.length) throw new Error('Overpass returned no Wanxi / Fengguizui road ways');

    // 建立無向節點鄰接表並找一條從楓林橋附近一路爬升到風櫃嘴頂的真實連通道路路徑（約 3.5–4.8 km）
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
      let bestId = -1;
      let bestD = Infinity;
      for (const [id, pt] of nodes.entries()) {
        if (!adj.has(id)) continue;
        const d = (pt.lat - lat) ** 2 + (pt.lon - lon) ** 2;
        if (d < bestD) {
          bestD = d;
          bestId = id;
        }
      }
      return bestId;
    };
    const startId = nearestNode(25.1132, 121.5855); // 楓林橋起爬點（約 220 m 海拔）
    const endId = nearestNode(25.1342, 121.6001);   // 風櫃嘴涼亭頂點（約 600 m 海拔）

    // Dijkstra 最短路徑（沿真實 OSM 道路節點）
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
        const w = Math.hypot((b.lat - a.lat) * 111_320, (b.lon - a.lon) * 100_900);
        const nd = curD + w;
        if (nd < (dist.get(nb) ?? Infinity)) {
          dist.set(nb, nd);
          prev.set(nb, cur);
        }
      }
    }
    if (!prev.has(endId)) throw new Error('Could not connect Wanxi start to Fengguizui summit on OSM road graph');

    const chain: Array<{ lat: number; lng: number }> = [];
    for (let c: number | undefined = endId; c !== undefined; c = prev.get(c)) {
      const pt = nodes.get(c)!;
      chain.push({ lat: pt.lat, lng: pt.lon });
    }
    chain.reverse();

    // 下載 AWS 真實地形圖磚並為每個道路節點填入真實海拔
    const lats = chain.map((p) => p.lat);
    const lngs = chain.map((p) => p.lng);
    const bounds = { west: Math.min(...lngs), east: Math.max(...lngs), south: Math.min(...lats), north: Math.max(...lats) };
    const tiles = new TerrainTileSource(path.join(climbWork, 'terrain'));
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
    const totalDistM = route.at(-1)!.distM;
    console.log('Fengguizui OSM climb route:', {
      pts: route.length,
      distM: Math.round(totalDistM),
      startEleM: route[0]!.eleM,
      endEleM: route.at(-1)!.eleM,
    });

    // 取得路線走廊真實 OSM 地圖圖層（含道路、樹林、建物）
    const mapRes = await new OverpassMapFetcher(overpass, cache).chunks(route, {
      deadlineAt: Date.now() + MAP_BUDGET_VIDEO_MS,
    });
    if (mapRes.failed) throw new Error(`Climb Overpass failed: ${mapRes.failed}/${mapRes.total} ${mapRes.error}`);
    const corridors = mapCorridorsFor(route);
    const map = RecapMapLayer.parse(
      selectMapLayer(mapRes.chunks, route, {
        groundCorridorM: corridors.ground,
        buildingCorridorM: corridors.buildings,
      }),
    );

    const startsAt = Date.parse('2026-12-24T00:30:00Z');
    const riders = ['小晴', '阿遠', '小藍'].map((name, i) => ({
      id: 'climb-' + i,
      name,
      color: ['#ed6042', '#ffc033', '#3376d6'][i]!,
    }));
    // 合成爬坡速度（約 12–13.5 km/h）
    const tracks = riders.map(({ id }, i) => ({
      riderId: id,
      points: route.map(({ lat, lng, distM }) => ({
        lat,
        lng,
        distM,
        t: startsAt + Math.round(distM * (280 + i * 7)),
      })),
    }));
    const entries = tracks.map((t) => ({
      riderId: t.riderId,
      durationMs: t.points.at(-1)!.t - startsAt,
      estimated: false,
    }));
    const scene = RecapScene.parse({
      version: 1,
      event: { id: 'climb-demo', title: '風櫃嘴爬坡（示範）', startsAt, endsAt: startsAt + entries.at(-1)!.durationMs },
      route,
      riders,
      tracks,
      cuts: riders.map((r) => ({ riderId: r.id, trackEndsAt: null })),
      places: [],
      zones: [{ fromDistM: 0, toDistM: totalDistM, zone: 'mountain' }],
      terrain,
      boards: { kom: null, power: [], endurance: { entries } },
      weather: null,
      attributions: [TERRAIN_ATTRIBUTION, ...map.attributions],
    });
    fs.writeFileSync(sceneFile, JSON.stringify(scene));
    fs.writeFileSync(mapFile, JSON.stringify(map));
    return { scene, map };
  } finally {
    db.close();
  }
}

const serveUrl = await bundle({
  entryPoint: path.resolve('apps/video/src/index.ts'),
  webpackOverride: (c) => ({
    ...c,
    resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
  }),
});

const browser = await openBrowser('chrome', {
  browserExecutable: process.env.RECAP_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing',
  chromiumOptions: { gl: 'angle' },
});

try {
  const timings: Record<string, { frames: number; totalMs: number; msPerFrame: number }> = {};

  if (runCity) {
    const { scene, map } = loadCityData();
    const adapted = adaptMap3dScene(scene, null, false);
    const timeline = buildPaintedTimeline(scene, 30, adapted);
    const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
    const mapIndex = buildMapWorldIndex(map, adapted);
    const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
    const startFrame = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
    const endFrame = startFrame + SAMPLE_TOTAL_FRAMES - 1;
    const sampleProps = { scene, map, sampleReel: { startDistM: 1380 } };
    const common = { serveUrl, port: 3974, puppeteerInstance: browser, inputProps: sampleProps, logLevel: 'warn' as const };
    const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });

    // 找出最豐富的車流格（五車種＋違規車輛同框）
    const baseTrack = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex });
    const reel = computeSampleReelTrack(adapted, timeline, baseTrack, heightAt, mapIndex, { startDistM: 1380 });
    const trafficPlan = buildTrafficPlan(mapIndex, adapted);
    const trafficHits: Array<{ frame: number; kinds: Set<string>; violations: string[]; count: number }> = [];
    for (let f = startFrame; f <= endFrame; f += 6) {
      const cam = reel.track[f]!;
      const riders = (cam.trackingRiders ?? []).map((r) => ({ x: r.worldX, z: r.worldZ }));
      const vs = evaluateTrafficAtTime(trafficPlan, f / 30, heightAt, riders, {
        focusXZ: [cam.target[0], cam.target[2]],
        maxRadiusM: 150,
        cameraPos: cam.position,
        subjectPos: cam.target,
      });
      const kinds = new Set(vs.map((v) => v.kind));
      const violations = vs.filter((v) => v.violation !== 'none').map((v) => `${v.kind}:${v.violation}`);
      trafficHits.push({ frame: f, kinds, violations, count: vs.length });
    }
    const pickBest = (pred: (h: (typeof trafficHits)[number]) => number) =>
      trafficHits.reduce((a, b) => (pred(b) > pred(a) ? b : a)).frame;
    const tcFrames = [
      pickBest((h) => h.kinds.size * 10 + (h.kinds.has('bus') ? 15 : 0) + (h.kinds.has('truck') ? 8 : 0)),
      pickBest((h) => (h.violations.length > 0 ? 30 : 0) + h.kinds.size * 5 + (h.frame > startFrame + 150 ? 10 : 0)),
      pickBest((h) => (h.frame >= startFrame + SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES ? 40 : 0) + h.kinds.size * 6 + h.violations.length * 8),
    ];
    console.log('traffic-check frames:', tcFrames.map((f) => {
      const h = trafficHits.find((x) => x.frame === f)!;
      return { frame: f, kinds: [...h.kinds], violations: h.violations.slice(0, 4), count: h.count };
    }));

    const shot1Path = path.join(workDir, 'city-shot1.png');
    if (stillsOnly) {
      await renderStill({ ...common, composition: comp, frame: startFrame + 55, output: shot1Path });
    } else {
      const mp4 = path.join(outDir, 'city-v2.mp4');
      const t0 = performance.now();
      await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4,
        frameRange: [startFrame, endFrame],
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
      });
      const elapsed = performance.now() - t0;
      timings.cityV2 = { frames: SAMPLE_TOTAL_FRAMES, totalMs: Math.round(elapsed), msPerFrame: Number((elapsed / SAMPLE_TOTAL_FRAMES).toFixed(2)) };
      console.log('city-v2:', timings.cityV2);

      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-vf', 'trim=start_frame=55,setpts=PTS-STARTPTS', '-frames:v', '1', shot1Path]);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4,
        '-vf', `select='not(mod(n,40))',scale=450:800,tile=3x3:padding=6:color=0x1b2633`,
        '-frames:v', '1', path.join(outDir, 'city-v2-grid.png'),
      ]);
    }

    if (fs.existsSync(TARGET_CITY)) {
      makeSideBySide(TARGET_CITY, shot1Path, path.join(outDir, 'compare-target-city.png'));
    }

    // 產出 traffic-check.png（3 張精選車流與違規格橫向拼圖）
    const tcPngs: string[] = [];
    for (let i = 0; i < tcFrames.length; i++) {
      const p = path.join(workDir, `tc-${i}.png`);
      await renderStill({ ...common, composition: comp, frame: tcFrames[i]!, output: p });
      tcPngs.push(p);
    }
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-i', tcPngs[0]!, '-i', tcPngs[1]!, '-i', tcPngs[2]!,
      '-filter_complex', '[0:v]scale=-2:1100,pad=iw+12:ih:0:0:color=0x16202c[a];[1:v]scale=-2:1100,pad=iw+12:ih:0:0:color=0x16202c[b];[2:v]scale=-2:1100[c];[a][b][c]hstack=inputs=3,pad=iw+20:ih+20:10:10:color=0x16202c',
      '-frames:v', '1', path.join(outDir, 'traffic-check.png'),
    ]);
  }

  if (runClimb) {
    const { scene, map } = await loadOrBuildClimbData();
    const adapted = adaptMap3dScene(scene, null, false);
    const timeline = buildPaintedTimeline(scene, 30, adapted);
    const rideSeg = timeline.segments.find((s) => s.kind === 'ride')!;
    const startFrame = rideSeg.startFrame + SAMPLE_HUD_SETTLE_FRAMES;
    const endFrame = startFrame + SAMPLE_TOTAL_FRAMES - 1;
    // 挑中段含彎道爬坡（約 1200 m 起，涵蓋髮夾彎與山谷景色）
    const sampleProps = { scene, map, sampleReel: { startDistM: Math.min(1200, Math.max(200, adapted.totalRouteDistM * 0.3)) } };
    const common = { serveUrl, port: 3974, puppeteerInstance: browser, inputProps: sampleProps, logLevel: 'warn' as const };
    const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });

    const shot1Path = path.join(workDir, 'climb-shot1.png');
    if (stillsOnly) {
      await renderStill({ ...common, composition: comp, frame: startFrame + 50, output: shot1Path });
      await renderStill({ ...common, composition: comp, frame: startFrame + SAMPLE_SHOT1_FRAMES + 50, output: path.join(workDir, 'climb-shot2.png') });
      await renderStill({ ...common, composition: comp, frame: startFrame + SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES + 45, output: path.join(workDir, 'climb-shot3.png') });
    } else {
      const mp4 = path.join(outDir, 'climb-v1.mp4');
      const t0 = performance.now();
      await renderMedia({
        ...common,
        composition: comp,
        outputLocation: mp4,
        frameRange: [startFrame, endFrame],
        codec: 'h264',
        crf: 19,
        concurrency: 2,
        overwrite: true,
      });
      const elapsed = performance.now() - t0;
      timings.climbV1 = { frames: SAMPLE_TOTAL_FRAMES, totalMs: Math.round(elapsed), msPerFrame: Number((elapsed / SAMPLE_TOTAL_FRAMES).toFixed(2)) };
      console.log('climb-v1:', timings.climbV1);

      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-vf', 'trim=start_frame=50,setpts=PTS-STARTPTS', '-frames:v', '1', shot1Path]);
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', mp4,
        '-vf', `select='not(mod(n,40))',scale=450:800,tile=3x3:padding=6:color=0x1b2633`,
        '-frames:v', '1', path.join(outDir, 'climb-v1-grid.png'),
      ]);
    }
    if (fs.existsSync(TARGET_CLIMB)) {
      makeSideBySide(TARGET_CLIMB, shot1Path, path.join(outDir, 'compare-target-climb.png'));
    }
  }

  const renderFull = async (
    label: string,
    scene: RecapScene,
    map: RecapMapLayer,
    outPath: string,
    gridPath: string | null,
    gridEveryFrames: number,
    scale = 1,
  ) => {
    const common = { serveUrl, port: 3974, puppeteerInstance: browser, inputProps: { scene, map }, logLevel: 'warn' as const };
    const comp = await selectComposition({ ...common, id: COMPOSITION_RECAP_PAINTED });
    const t0 = performance.now();
    let last = -1;
    await renderMedia({
      ...common,
      composition: comp,
      outputLocation: outPath,
      codec: 'h264',
      crf: 19,
      concurrency: 2,
      ...(scale !== 1 ? { scale } : {}),
      overwrite: true,
      onProgress: ({ renderedFrames }) => {
        const b = Math.floor(renderedFrames / 120);
        if (b > last) {
          last = b;
          console.log(label, renderedFrames, '/', comp.durationInFrames, Math.round(performance.now() - t0), 'ms');
        }
      },
    });
    const elapsed = performance.now() - t0;
    timings[label] = {
      frames: comp.durationInFrames,
      totalMs: Math.round(elapsed),
      msPerFrame: Number((elapsed / comp.durationInFrames).toFixed(2)),
    };
    console.log(label, timings[label]);

    if (gridPath) {
      const samples = Math.ceil(comp.durationInFrames / gridEveryFrames);
      const cols = gridEveryFrames <= 30 ? 8 : 6;
      const rows = Math.ceil(samples / cols);
      const tileW = gridEveryFrames <= 30 ? 216 : 270;
      const tileH = gridEveryFrames <= 30 ? 384 : 480;
      execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', outPath,
        '-vf', `select='not(mod(n,${gridEveryFrames}))',scale=${tileW}:${tileH},tile=${cols}x${rows}:padding=4:color=0x16202c`,
        '-frames:v', '1', gridPath,
      ]);
    }
  };

  if (probeClimb) {
    const { scene, map } = await loadOrBuildClimbData();
    const probeMp4 = path.join(workDir, `probe-climb-${probeTag}.mp4`);
    await renderFull(`probeClimb_${probeTag}`, scene, map, probeMp4, null, 30, renderScale);
  }
  if (runFullCity) {
    const { scene, map } = loadCityData();
    if (runV2) {
      await renderFull(
        'cityFullV2',
        scene,
        map,
        path.join(outDir, 'recap-city-full-v2.mp4'),
        path.join(outDir, 'recap-city-grid-1s.png'),
        30,
        renderScale,
      );
    } else {
      await renderFull(
        'cityFull',
        scene,
        map,
        path.join(outDir, 'recap-city-full.mp4'),
        path.join(outDir, 'recap-city-grid-2s.png'),
        60,
        renderScale,
      );
    }
  }
  if (runFullClimb) {
    const { scene, map } = await loadOrBuildClimbData();
    if (runV2) {
      await renderFull(
        'climbFullV2',
        scene,
        map,
        path.join(outDir, 'recap-climb-full-v2.mp4'),
        path.join(outDir, 'recap-climb-grid-1s.png'),
        30,
        renderScale,
      );
    } else {
      await renderFull(
        'climbFull',
        scene,
        map,
        path.join(outDir, 'recap-climb-full.mp4'),
        path.join(outDir, 'recap-climb-grid-2s.png'),
        60,
        renderScale,
      );
    }
  }

  const timingFile = path.join(workDir, 'timings.json');
  const prev = fs.existsSync(timingFile) ? JSON.parse(fs.readFileSync(timingFile, 'utf8')) : {};
  fs.writeFileSync(timingFile, JSON.stringify({ ...prev, ...timings }, null, 2));
} finally {
  await browser.close({ silent: true });
  fs.rmSync(serveUrl, { recursive: true, force: true });
}
