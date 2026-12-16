import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  RECAP_MAP_OVERVIEW_CORRIDOR_M,
  RECAP_MAP_OVERVIEW_MIN_AREA_M2,
  RecapMapOverview,
  type RecapMapLayer,
  withCumulativeDistance,
  type RoutePoint,
} from '@cgel/shared';
import { openDb } from '../../db.js';
import { KvCache } from '../../mapdata/http.js';
import { OverpassService } from '../../mapdata/overpass.js';
import { staticRoutes } from '../../room/routeProvider.js';
import { eastboundRoute, hostWithEvent, offset, setup } from '../../testing.js';
import type { LatLngTuple, OverpassMapElement } from './mapLayer.js';
import {
  OverpassOverviewFetcher,
  buildOverviewQuery,
  classifyOverviewArea,
  classifyOverviewRoad,
  overviewVertexCount,
  parseOverviewElements,
  selectOverview,
  type OverviewFetcher,
  type RawOverviewChunk,
} from './overview.js';
import { MapLayerService, type MapOsmFetcher } from './service.js';

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const ll = (dx: number, dy: number): LatLngTuple => {
  const c = offset(dx, dy);
  return [Math.round(c.lat * 1e6) / 1e6, Math.round(c.lng * 1e6) / 1e6];
};
const geom = (pts: LatLngTuple[]) => pts.map(([lat, lon]) => ({ lat, lon }));
/** 以 (cx, cy) 為中心、邊長 sideM 的正方形（封閉，首尾重複） */
const squareGeom = (cx: number, cy: number, sideM: number) => {
  const h = sideM / 2;
  const ring = [ll(cx - h, cy - h), ll(cx + h, cy - h), ll(cx + h, cy + h), ll(cx - h, cy + h)];
  return geom([...ring, ring[0]!]);
};
const way = (id: number, tags: Record<string, string>, geometry: ReturnType<typeof geom>): OverpassMapElement => ({ type: 'way', id, tags, geometry });

// 往東 40 km 的直線路線（每 1 km 一點）
const route = withCumulativeDistance(Array.from({ length: 41 }, (_, i) => offset(i * 1000)));

describe('overview：分類', () => {
  it('道路：motorway/trunk/primary（_link 併入），其他不收', () => {
    expect(classifyOverviewRoad({ highway: 'motorway' })).toBe('motorway');
    expect(classifyOverviewRoad({ highway: 'motorway_link' })).toBe('motorway');
    expect(classifyOverviewRoad({ highway: 'trunk_link' })).toBe('trunk');
    expect(classifyOverviewRoad({ highway: 'primary' })).toBe('primary');
    expect(classifyOverviewRoad({ highway: 'secondary' })).toBeNull();
    expect(classifyOverviewRoad({})).toBeNull();
  });
  it('面：水域優先於都市區；森林、農地不收', () => {
    expect(classifyOverviewArea({ natural: 'water' })).toBe('water');
    expect(classifyOverviewArea({ waterway: 'riverbank' })).toBe('water');
    expect(classifyOverviewArea({ landuse: 'reservoir' })).toBe('water');
    expect(classifyOverviewArea({ landuse: 'residential', natural: 'water' })).toBe('water');
    expect(classifyOverviewArea({ landuse: 'industrial' })).toBe('urban');
    expect(classifyOverviewArea({ landuse: 'retail' })).toBe('urban');
    expect(classifyOverviewArea({ landuse: 'forest' })).toBeNull();
    expect(classifyOverviewArea({ landuse: 'farmland' })).toBeNull();
  });
});

describe('overview：查詢字串', () => {
  it('around 半徑 18 km、只查大尺度要素、place 要 name', () => {
    const q = buildOverviewQuery([{ lat: 24, lng: 121 }, { lat: 24.01, lng: 121.02 }]);
    expect(q).toContain(`around:${RECAP_MAP_OVERVIEW_CORRIDOR_M},24.00000,121.00000,24.01000,121.02000`);
    expect(q).toContain('motorway|motorway_link|trunk|trunk_link|primary|primary_link');
    expect(q).toContain('["natural"="water"]');
    expect(q).toContain('["waterway"="riverbank"]');
    expect(q).toContain('residential|commercial|retail|industrial');
    expect(q).toContain('["name"]["place"~"^(city|town)$"]');
    expect(q).not.toContain('building');
    expect(q.match(/out geom qt;/g)).toHaveLength(1);
  });
});

describe('overview：解析', () => {
  it('面積下限：小於 RECAP_MAP_OVERVIEW_MIN_AREA_M2 的面丟掉', () => {
    const small = Math.floor(Math.sqrt(RECAP_MAP_OVERVIEW_MIN_AREA_M2) * 0.8); // 面積約 0.64 倍下限
    const big = Math.ceil(Math.sqrt(RECAP_MAP_OVERVIEW_MIN_AREA_M2) * 1.3);
    const out = parseOverviewElements([
      way(1, { natural: 'water' }, squareGeom(0, 0, small)),
      way(2, { natural: 'water' }, squareGeom(2000, 0, big)),
      way(3, { landuse: 'residential' }, squareGeom(4000, 0, small)),
      way(4, { landuse: 'residential' }, squareGeom(6000, 0, big)),
    ]);
    expect(out.water.map((w) => w.id)).toEqual(['w2:0']);
    expect(out.urban.map((w) => w.id)).toEqual(['w4:0']);
  });

  it('place：沒有 name 不收；只收 city 與 town；名字用原文', () => {
    const c = ll(0, 0);
    const node = (id: number, tags: Record<string, string>): OverpassMapElement => ({ type: 'node', id, lat: c[0], lon: c[1], tags });
    const out = parseOverviewElements([
      node(1, { place: 'city', name: ' 臺中市 ' }),
      node(2, { place: 'town' }),
      node(3, { place: 'town', name: '  ' }),
      node(4, { place: 'village', name: '某村' }),
      node(5, { place: 'town', name: '清水區' }),
    ]);
    expect(out.places.map((p) => [p.name, p.kind])).toEqual([
      ['臺中市', 'city'],
      ['清水區', 'town'],
    ]);
  });

  it('簡化：共線的中間點被去掉，首尾保留', () => {
    const line = geom(Array.from({ length: 50 }, (_, i) => ll(i * 100, 0)));
    const out = parseOverviewElements([way(9, { highway: 'trunk_link' }, line)]);
    expect(out.roads).toHaveLength(1);
    expect(out.roads[0]!.kind).toBe('trunk');
    expect(out.roads[0]!.points).toHaveLength(2);
  });

  it('multipolygon：洞留在外環內，洞外的丟掉；洞太小也丟', () => {
    const big = 1200;
    const outer = squareGeom(0, 0, big);
    const hole = squareGeom(0, 0, 500); // 25 萬 m²，≥ 下限的 1/4
    const tiny = squareGeom(300, 0, 40);
    const outside = squareGeom(3000, 0, 500);
    const rel: OverpassMapElement = {
      type: 'relation',
      id: 77,
      tags: { type: 'multipolygon', natural: 'water' },
      members: [
        { type: 'way', ref: 1, role: 'outer', geometry: outer },
        { type: 'way', ref: 2, role: 'inner', geometry: hole },
        { type: 'way', ref: 3, role: 'inner', geometry: tiny },
        { type: 'way', ref: 4, role: 'inner', geometry: outside },
      ],
    };
    const out = parseOverviewElements([rel]);
    expect(out.water).toHaveLength(1);
    expect(out.water[0]!.holes).toHaveLength(1);
  });
});

const road = (id: string, kind: 'motorway' | 'trunk' | 'primary', pts: LatLngTuple[]) => ({ id, kind, points: pts });
const lake = (id: string, cx: number, cy: number, side: number) => ({ id, ring: squareGeom(cx, cy, side).slice(0, 4).map((g) => [g.lat, g.lon] as LatLngTuple) });
const chunkOf = (p: Partial<RawOverviewChunk>): RawOverviewChunk => ({ roads: [], water: [], urban: [], places: [], ...p });

describe('overview：選取', () => {
  it('分塊合併去重：相鄰塊重疊處的同一個 OSM id 只留一個', () => {
    const r = road('w1', 'primary', [ll(0, 500), ll(20000, 500)]);
    const a = chunkOf({ roads: [r], water: [lake('w9:0', 5000, 3000, 900)], places: [{ id: 'n1', name: '甲鎮', kind: 'town', lat: ll(1000, 2000)[0], lng: ll(1000, 2000)[1] }] });
    const b = chunkOf({ roads: [r], water: [lake('w9:0', 5000, 3000, 900)], places: [{ id: 'n1', name: '甲鎮', kind: 'town', lat: ll(1000, 2000)[0], lng: ll(1000, 2000)[1] }] });
    const merged = selectOverview([a, b], route);
    expect(merged.roads).toHaveLength(1);
    expect(merged.water).toHaveLength(1);
    expect(merged.places).toHaveLength(1);
    expect(merged.truncated).toBe(false);
    RecapMapOverview.parse(merged);
  });

  it('走廊：離路線超過 18 km 的丟掉；道路只留走廊內的片段', () => {
    const farY = RECAP_MAP_OVERVIEW_CORRIDOR_M + 4000;
    const out = selectOverview(
      [
        chunkOf({
          roads: [
            road('w1', 'trunk', [ll(0, farY), ll(30000, farY)]), // 整條在走廊外
            road('w2', 'motorway', [ll(5000, 1000), ll(5000, farY + 8000)]), // 一端在內、一端在外
          ],
          water: [lake('w3:0', 10000, farY + 3000, 900), lake('w4:0', 10000, 6000, 900)],
          places: [
            { id: 'n1', name: '遠鎮', kind: 'town', lat: ll(0, farY + 1000)[0], lng: ll(0, farY + 1000)[1] },
            { id: 'n2', name: '近鎮', kind: 'town', lat: ll(0, 3000)[0], lng: ll(0, 3000)[1] },
          ],
        }),
      ],
      route,
    );
    expect(out.roads.map((r) => r.kind)).toEqual(['motorway']);
    // 片段兩端各多留一個點（讓線條不會在走廊邊界突然斷掉），但不會整條都留
    const keptMaxLat = Math.max(...out.roads[0]!.points.map((p) => p[0]));
    expect(keptMaxLat).toBeLessThan(ll(0, farY + 8000)[0] + 1e-9);
    expect(out.water).toHaveLength(1);
    expect(out.places.map((p) => p.name)).toEqual(['近鎮']);
  });

  it('place 同名同種類只留離路線最近的一個；沒有 name 的在解析時就沒了', () => {
    const p = (id: string, dy: number) => ({ id, name: '同名鎮', kind: 'town' as const, lat: ll(2000, dy)[0], lng: ll(2000, dy)[1] });
    const out = selectOverview([chunkOf({ places: [p('n1', 9000), p('n2', 1000)] })], route);
    expect(out.places).toHaveLength(1);
    expect(out.places[0]!.lat).toBeCloseTo(ll(2000, 1000)[0], 6);
  });

  it('頂點上限：超過就保留離路線近的，truncated 為 true；道路先於面', () => {
    const near = road('w1', 'primary', [ll(0, 200), ll(500, 200), ll(1000, 300), ll(1500, 200)]); // 4 點
    const far = road('w2', 'primary', [ll(0, 9000), ll(500, 9100), ll(1000, 9000), ll(1500, 9100)]); // 4 點
    const lakeNear = lake('w3:0', 3000, 400, 900); // 4 點
    const out = selectOverview([chunkOf({ roads: [near, far], water: [lakeNear] })], route, { maxPoints: 8 });
    expect(out.truncated).toBe(true);
    expect(overviewVertexCount(out)).toBeLessThanOrEqual(8);
    // 兩條道路先拿名額；放不下的是較遠的那條
    expect(out.roads).toHaveLength(2);
    expect(out.water).toHaveLength(0);
    const tight = selectOverview([chunkOf({ roads: [near, far] })], route, { maxPoints: 4 });
    expect(tight.roads).toHaveLength(1);
    expect(tight.roads[0]!.points[0]![0]).toBeCloseTo(ll(0, 200)[0], 5);
  });

  it('沒有要素也通過契約（空的 overview，不是 undefined）', () => {
    const out = selectOverview([], route);
    expect(out).toEqual({ roads: [], water: [], urban: [], places: [], truncated: false });
    RecapMapOverview.parse(out);
  });
});

// ───────────────────────── 取得（分塊、快取、失敗） ─────────────────────────

const longRoute = (km: number): RoutePoint[] =>
  Array.from({ length: km + 1 }, (_, i) => ({ ...offset(i * 1000), eleM: 10, distM: i * 1000, gradePct: 0 }));

function fakeOverpass(opts: { failAfter?: number } = {}) {
  const cache = new KvCache(openDb(':memory:'));
  const queries: string[] = [];
  const overpass = new OverpassService({
    cache,
    endpoints: ['https://ep1.test/api'],
    sleep: async () => undefined,
    fetchImpl: async (_url, init) => {
      const q = decodeURIComponent(String((init as { body?: unknown })?.body ?? '')).replace(/^data=/, '');
      queries.push(q);
      if (opts.failAfter !== undefined && queries.length > opts.failAfter) return new Response('busy', { status: 504 });
      const wayEl = { type: 'way', id: 1000 + queries.length, tags: { highway: 'primary' }, geometry: geom([ll(queries.length * 100, 200), ll(queries.length * 100 + 5000, 200)]) };
      return new Response(JSON.stringify({ elements: [wayEl] }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { overpass, cache, queries };
}

describe('OverpassOverviewFetcher', () => {
  it('沿路線切成約 40 km 一塊，各塊都成功就合併成一份；第二次全部命中快取', async () => {
    const { overpass, cache, queries } = fakeOverpass();
    const fetcher = new OverpassOverviewFetcher(overpass, cache);
    const pts = longRoute(100);
    const res = await fetcher.fetch(pts);
    expect(res.chunksTotal).toBeGreaterThanOrEqual(3);
    expect(res.chunksTotal).toBeLessThanOrEqual(4);
    expect(res.chunksFailed).toBe(0);
    expect(res.queried).toBe(res.chunksTotal);
    expect(res.overview).not.toBeNull();
    expect(res.overview!.roads.length).toBeGreaterThanOrEqual(res.chunksTotal);
    RecapMapOverview.parse(res.overview);
    expect(queries.every((q) => q.includes(`around:${RECAP_MAP_OVERVIEW_CORRIDOR_M},`))).toBe(true);
    const again = await fetcher.fetch(pts);
    expect(again.queried).toBe(0);
    expect(queries).toHaveLength(res.chunksTotal);
  });

  it('有一塊取不到：整份省略（overview null），不回缺一塊的資料', async () => {
    const f = fakeOverpass({ failAfter: 1 });
    const fetcher = new OverpassOverviewFetcher(f.overpass, f.cache);
    const pts = longRoute(100);
    const res = await fetcher.fetch(pts);
    expect(res.overview).toBeNull();
    expect(res.chunksFailed).toBeGreaterThanOrEqual(1);
    expect(res.error).toBeTruthy();
  });

  it('時間預算用完：剩下的塊算失敗', async () => {
    const f = fakeOverpass();
    const res = await new OverpassOverviewFetcher(f.overpass, f.cache).fetch(longRoute(100), { deadlineAt: Date.now() - 1 });
    expect(res.overview).toBeNull();
    expect(res.chunksFailed).toBe(res.chunksTotal);
    expect(f.queries).toHaveLength(0);
  });
});

// ───────────────────────── 與地圖圖層服務的關係 ─────────────────────────

describe('MapLayerService：overview 失敗不讓地圖圖層變成未完成', () => {
  const okMap: MapOsmFetcher = {
    async chunks() {
      return { chunks: [{ buildings: [], areas: [], roads: [], labels: [] }], total: 1, failed: 0, error: null };
    },
  };
  const goodOverview = (): RecapMapOverview => ({ roads: [{ kind: 'primary', points: [ll(0, 0), ll(100, 0)] }], water: [], urban: [], places: [], truncated: false });
  const ovFetcher = (results: Array<RecapMapOverview | null>): OverviewFetcher & { calls: number } => {
    const f = {
      calls: 0,
      async fetch() {
        const overview = results[Math.min(f.calls, results.length - 1)] ?? null;
        f.calls++;
        return { overview, chunksTotal: 2, chunksFailed: overview ? 0 : 1, queried: 2, retries: 0, error: overview ? null : '逾時', elapsedMs: 5 };
      },
    };
    return f;
  };

  async function scenario(overview: OverviewFetcher) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-ov-'));
    tmp.push(dataDir);
    const ctx = setup({ routes: staticRoutes([eastboundRoute()]), recap: { dataDir, mapFetcher: okMap } });
    const host = await hostWithEvent(ctx);
    ctx.clock.set(host.event.endsAt + 60_000);
    const svc = new MapLayerService({ routes: staticRoutes([eastboundRoute()]), clock: ctx.clock.now, dataDir, fetcher: okMap, overview });
    return { svc, event: ctx.services.events.get(host.event.id)!, dataDir };
  }

  it('取到：layer.overview 有內容並存檔，第二次命中', async () => {
    const f = ovFetcher([goodOverview()]);
    const { svc, event, dataDir } = await scenario(f);
    const built = await svc.layer(event);
    expect(built!.complete).toBe(true);
    expect(built!.layer.overview).toEqual(goodOverview());
    expect(built!.overviewStats).toMatchObject({ chunksTotal: 2, chunksFailed: 0 });
    expect(fs.existsSync(path.join(dataDir, 'recap', 'map', `${event.id}.json`))).toBe(true);
    const second = await svc.layer(event);
    expect(second!.cached).toBe(true);
    expect(second!.layer.overview).toEqual(goodOverview());
    expect(f.calls).toBe(1);
  });

  it('沒取齊：地圖圖層仍 complete，overview 缺席；之後補查成功才寫進檔案', async () => {
    const f = ovFetcher([null, goodOverview()]);
    const { svc, event, dataDir } = await scenario(f);
    const first = await svc.layer(event);
    expect(first!.complete).toBe(true);
    expect(first!.layer.overview).toBeUndefined();
    expect(first!.overviewStats?.chunksFailed).toBe(1);
    // 冷卻期內（10 分鐘）不會每次請求都重打一輪
    const cooling = await svc.layer(event);
    expect(cooling!.layer.overview).toBeUndefined();
    expect(f.calls).toBe(1);
    // 換新的服務（冷卻記憶體不跨進程）、同一個資料夾：補查成功，寫回檔案，其他欄位不動
    const again = new MapLayerService({ routes: staticRoutes([eastboundRoute()]), clock: () => Date.now(), dataDir, fetcher: okMap, overview: ovFetcher([goodOverview()]) });
    const supplemented = await again.layer(event);
    expect(supplemented!.cached).toBe(true);
    expect(supplemented!.layer.overview).toEqual(goodOverview());
    const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'recap', 'map', `${event.id}.json`), 'utf8')) as { layer: RecapMapLayer };
    expect(onDisk.layer.overview).toEqual(goodOverview());
  });

  it('overview 的 fetcher 丟例外：同樣只是缺席', async () => {
    const boom: OverviewFetcher = {
      async fetch() {
        throw new Error('爆了');
      },
    };
    const { svc, event } = await scenario(boom);
    const built = await svc.layer(event);
    expect(built!.complete).toBe(true);
    expect(built!.layer.overview).toBeUndefined();
  });
});
