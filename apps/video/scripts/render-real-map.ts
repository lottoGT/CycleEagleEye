/** node --import tsx apps/video/scripts/render-real-map.ts /absolute/output/dir
 * --v2 and --v3 isolate exports. --v3 renders painted only, with opening and overview checks. --stills renders a local preview.
 * Keep all intermediate data outside git. Only the public GPX and synthetic riders are used.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { adaptMap3dScene } from '../src/map3d/raceProgress.js';
import { buildPaintedTimeline } from '../src/painted/timeline.js';
import path from 'node:path';
import {
  buildRoutePoints, parseGpx, RecapMapLayer, RecapScene,
  RECAP_TERRAIN_NEAR_MARGIN_M, RECAP_TERRAIN_MID_MARGIN_M, RECAP_TERRAIN_FAR_MARGIN_M,
} from '@cgel/shared';
import { openDb } from '../../server/src/db.js';
import { KvCache } from '../../server/src/mapdata/http.js';
import { OverpassService } from '../../server/src/mapdata/overpass.js';
import { OverpassMapFetcher, mapCorridorsFor, MAP_BUDGET_VIDEO_MS } from '../../server/src/recap/map/service.js';
import { selectMapLayer } from '../../server/src/recap/map/mapLayer.js';
import { buildTerrainGrid, expandBounds, TERRAIN_ATTRIBUTION, TerrainTileSource } from '../../server/src/recap/scene/terrain.js';

import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { COMPOSITION_RECAP_MAP3D } from '../src/map3d/constants.js';
import { COMPOSITION_RECAP_PAINTED } from '../src/painted/constants.js';

const out = process.argv[2];
if (!out || !path.isAbsolute(out)) throw new Error('Specify an absolute output directory');
const v3 = process.argv.includes('--v3');
const suffix = v3 ? '-v3' : process.argv.includes('--v2') ? '-v2' : '';
const work = path.join(out, 'work' + suffix);
fs.mkdirSync(work, { recursive: true });
const route = buildRoutePoints(parseGpx(fs.readFileSync('scripts/demo/dadaocheng-tamsui.gpx', 'utf8')).points)
  .filter(p => p.distM <= 5000);
const length = route.at(-1)!.distM;

async function mapData() {
  const db = openDb(path.join(work, 'cache.sqlite'));
  try {
    const cache = new KvCache(db);
    const overpass = new OverpassService({ cache });
    const result = await new OverpassMapFetcher(overpass, cache).chunks(route, { deadlineAt: Date.now() + MAP_BUDGET_VIDEO_MS });
    if (result.failed) throw new Error(`Missing ${result.failed}/${result.total} chunks: ${result.error}`);
    const corridors = mapCorridorsFor(route);
    const map = RecapMapLayer.parse(selectMapLayer(result.chunks, route, {
      groundCorridorM: corridors.ground, buildingCorridorM: corridors.buildings,
    }));
    fs.writeFileSync(path.join(work, 'map.json'), JSON.stringify(map));
    console.log({ length, buildings: map.buildings.length, roads: map.roads.length, areas: map.areas.length, water: map.areas.filter(a => a.kind === 'water').length,
      truncated: map.truncated, heights: Object.fromEntries(["tag", "levels", "default"].map(h => [h, map.buildings.filter(b => b.heightSource === h).length])) });
    return map;
  } finally {
    db.close();
  }
}

async function terrainData() {
  const lat = route.map(p => p.lat), lng = route.map(p => p.lng);
  const bounds = { west: Math.min(...lng), east: Math.max(...lng), south: Math.min(...lat), north: Math.max(...lat) };
  const tiles = new TerrainTileSource(path.join(work, 'terrain'));
  const grid = (margin: number) => buildTerrainGrid(expandBounds(bounds, margin), tiles.load);
  const terrain = {
    near: await grid(RECAP_TERRAIN_NEAR_MARGIN_M),
    mid: await grid(RECAP_TERRAIN_MID_MARGIN_M),
    far: await grid(RECAP_TERRAIN_FAR_MARGIN_M),
  };
  console.log(tiles.stats);
  return terrain;
}

const [map, terrain] = await Promise.all([mapData(), terrainData()]);
const startsAt = Date.parse('2026-12-04T00:00:00Z');
const riders = ['小晴', '阿遠', '小藍'].map((name, i) => ({
  id: 'demo-' + i, name, color: ['#ed6042', '#ffc033', '#3376d6'][i]!,
}));
const tracks = riders.map(({ id }, i) => ({
  riderId: id,
  points: route.map(({ lat, lng, distM }) => ({
    lat, lng, distM, t: startsAt + Math.round(distM * (200 + i * 0.9)),
  })),
}));
const entries = tracks.map(t => ({ riderId: t.riderId, durationMs: t.points.at(-1)!.t - startsAt, estimated: false }));
const scene = RecapScene.parse({
  version: 1, event: { id: 'demo', title: '大稻埕河濱（示範）', startsAt, endsAt: startsAt + entries.at(-1)!.durationMs },
  route, riders, tracks, cuts: riders.map(r => ({ riderId: r.id, trackEndsAt: null })),
  places: [], terrain, boards: { kom: null, power: [], endurance: { entries } }, weather: null,
  attributions: [TERRAIN_ATTRIBUTION, ...map.attributions],
});
fs.writeFileSync(path.join(work, 'scene.json'), JSON.stringify(scene));

const serveUrl = await bundle({
  entryPoint: path.resolve('apps/video/src/index.ts'),
  webpackOverride: c => ({ ...c, resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } } }),
});
const browser = await openBrowser('chrome', {
  browserExecutable: process.env.RECAP_CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing', chromiumOptions: { gl: 'angle' },
});
try {
  const common = { serveUrl, port: 3971, puppeteerInstance: browser, inputProps: { scene, map }, logLevel: 'warn' as const };
  for (const id of [COMPOSITION_RECAP_PAINTED, COMPOSITION_RECAP_MAP3D]) {
    if ((v3 || process.argv.includes('--painted-only')) && id === COMPOSITION_RECAP_MAP3D) continue;
    if (process.argv.includes('--map-only') && id === COMPOSITION_RECAP_PAINTED) continue;
    const composition = await selectComposition({ ...common, id });
    const overviewFrame = v3
      ? buildPaintedTimeline(scene, composition.fps, adaptMap3dScene(scene, null, false)).finishEndFrame - 1
      : 0;
    if (process.argv.includes('--stills')) {
      const frames = v3 ? [0, 45, 75, 90, 750, 770, 780, overviewFrame]
        : id === COMPOSITION_RECAP_PAINTED ? [283, 339, 467, 520, 800] : [207, 330, 457];
      for (const frame of frames) {
        await renderStill({ ...common, composition, frame, output: path.join(work, id + '-' + frame + '.png') });
      }
      continue;
    }
    const start = performance.now();
    let last = -1;
    await renderMedia({
      ...common, composition, outputLocation: path.join(out, id + suffix + '.mp4'),
      codec: 'h264', crf: 19, concurrency: 2, overwrite: true,
      onProgress: ({ renderedFrames }) => {
        if (Math.floor(renderedFrames / 100) > last) {
          last = Math.floor(renderedFrames / 100);
          console.log(id, renderedFrames, '/', composition.durationInFrames, Math.round(performance.now() - start));
        }
      },
    });
    console.log(id, 'ms/frame', (performance.now() - start) / composition.durationInFrames);
    if (v3) {
      const extract = (name: string, filter: string) => execFileSync('ffmpeg', [
        '-v', 'error', '-y', '-i', path.join(out, id + suffix + '.mp4'), '-vf', filter,
        '-frames:v', '1', path.join(out, name + suffix + '.png'),
      ]);
      extract('overview', 'trim=start_frame=' + overviewFrame);
      extract('intro', `select='not(mod(n,${composition.fps / 2}))*lte(n,${composition.fps * 4})',scale=540:960,tile=3x3:padding=6:color=0x233749`);
      const offline = { ...common, inputProps: { scene } };
      const noMap = await selectComposition({ ...offline, id });
      await renderStill({ ...offline, composition: noMap, frame: overviewFrame,
        output: path.join(out, 'overview-no-map' + suffix + '.png') });
    }
  }
} finally {
  await browser.close({ silent: true });
  fs.rmSync(serveUrl, { recursive: true, force: true });
}
