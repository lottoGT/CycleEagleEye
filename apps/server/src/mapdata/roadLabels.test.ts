import { describe, expect, it } from 'vitest';
import { API, haversineM, RouteRoadLabelsResponse, withCumulativeDistance, type Route, type RoutePoint } from '@cgel/shared';
import { staticRoutes } from '../room/routeProvider.js';
import { hostWithEvent, json, loginCookie, setup } from '../testing.js';
import { buildAreaQuery, buildRoadQuery, mergeAreas, parseAreas, parseRoads } from './roadLabels.js';
import {
  describeRoad,
  keyOf,
  matchRoute,
  mergeSamples,
  normalizeRef,
  RoadIndex,
  type OsmRoad,
  type RoadSample,
} from './roadMatch.js';
import { fakeFetch, fixture, jsonResponse, puliWuling, type FakeRequest } from './testing.js';

const OVERPASS_A = 'https://overpass-a.test/api/interpreter';
const OVERPASS_B = 'https://overpass-b.test/api/interpreter';
const NOW = Date.parse('2026-11-24T12:00:00+08:00');

// ───────────────────────── 純計算 ─────────────────────────

describe('道路編號正規化', () => {
  it('台灣 OSM 的實際寫法：只有數字，靠 highway 與編號範圍判斷', () => {
    expect(normalizeRef('3', { highway: 'motorway' })).toBe('國道3號');
    expect(normalizeRef('1', { highway: 'motorway_link' })).toBe('國道1號');
    expect(normalizeRef('1', { highway: 'primary' })).toBe('台1線');
    expect(normalizeRef('14', { highway: 'primary' })).toBe('台14線');
    expect(normalizeRef('14甲', { highway: 'primary' })).toBe('台14甲線');
    expect(normalizeRef('61', { highway: 'trunk' })).toBe('台61線');
    expect(normalizeRef('132', { highway: 'secondary' })).toBe('縣道132');
    expect(normalizeRef('137甲', { highway: 'secondary' })).toBe('縣道137甲');
  });

  it('臺統一寫成台，國道、省道、縣道、市道的各種寫法', () => {
    expect(normalizeRef('臺3線')).toBe('台3線');
    expect(normalizeRef('台3')).toBe('台3線');
    expect(normalizeRef('臺14甲')).toBe('台14甲線');
    expect(normalizeRef('台９線')).toBe('台9線'); // 全形數字
    expect(normalizeRef('國道3號')).toBe('國道3號');
    expect(normalizeRef('國1')).toBe('國道1號');
    expect(normalizeRef('國道1甲')).toBe('國道1甲');
    expect(normalizeRef('縣道139')).toBe('縣道139');
    expect(normalizeRef('縣139')).toBe('縣道139');
    expect(normalizeRef('市道106')).toBe('市道106');
  });

  it('有 network 標籤時以它為準', () => {
    expect(normalizeRef('3', { highway: 'trunk', network: 'TW:freeway' })).toBe('國道3號');
    expect(normalizeRef('9', { highway: 'tertiary', network: 'TW:provincial' })).toBe('台9線');
    expect(normalizeRef('150', { highway: 'tertiary', network: 'TW:county' })).toBe('縣道150');
  });

  it('鄉道代號照原樣保留；認不得的、無法判斷的回 null（不猜）', () => {
    expect(normalizeRef('中24', { highway: 'tertiary' })).toBe('中24');
    expect(normalizeRef('投83', { highway: 'tertiary' })).toBe('投83');
    expect(normalizeRef('投專10', { highway: 'tertiary' })).toBe('投專10');
    expect(normalizeRef('5', { highway: 'residential' })).toBeNull(); // 住宅街的數字不當成省道
    expect(normalizeRef('E-1', { highway: 'primary' })).toBeNull();
    expect(normalizeRef('')).toBeNull();
  });

  it('多個編號（19;164）取第一個認得的；等級依編號判斷', () => {
    expect(describeRoad({ highway: 'primary', name: '華南路', ref: '19;164', network: null })).toEqual({
      name: '華南路',
      ref: '台19線',
      roadClass: 'provincial',
    });
    expect(describeRoad({ highway: 'secondary', name: '三環路', ref: '132', network: null }).roadClass).toBe('county');
    expect(describeRoad({ highway: 'motorway', name: '福爾摩沙高速公路', ref: '3', network: null })).toMatchObject({
      ref: '國道3號',
      roadClass: 'national',
    });
    // 沒有編號：motorway 歸國道、其他有名字的歸 local
    expect(describeRoad({ highway: 'motorway', name: '某交流道', ref: null, network: null }).roadClass).toBe('national');
    expect(describeRoad({ highway: 'residential', name: '中山路', ref: null, network: null })).toEqual({
      name: '中山路',
      ref: null,
      roadClass: 'local',
    });
    expect(describeRoad({ highway: 'tertiary', name: '開元路', ref: '中24', network: null }).roadClass).toBe('local');
  });
});

/** 往東的直線路線，每 100 m 一點 */
function eastRoute(lengthM: number, lat = 24): CorridorRoute {
  const k = 111_320 * Math.cos((lat * Math.PI) / 180);
  return withCumulativeDistance(Array.from({ length: Math.floor(lengthM / 100) + 1 }, (_, i) => ({ lat, lng: 120 + (i * 100) / k })));
}
type CorridorRoute = ReturnType<typeof withCumulativeDistance>;

/** 在路線座標系放一條道路：x 為東向公尺，y 為北向公尺 */
function road(id: number, highway: string, name: string | null, ref: string | null, pts: [number, number][], lat = 24): OsmRoad {
  const k = 111_320 * Math.cos((lat * Math.PI) / 180);
  return { id, highway, name, ref, network: null, geom: pts.map(([x, y]) => [lat + y / 111_320, 120 + x / k]) };
}

function matchedKeys(route: CorridorRoute, roads: OsmRoad[]) {
  const samples = matchRoute(route, new RoadIndex(roads, route[0]!));
  return samples.map((s) => (s.road ? s.road.name : null));
}

describe('取樣配對', () => {
  it('方向相符的道路才算：垂直穿越的路不會被選', () => {
    const route = eastRoute(1000);
    const names = matchedKeys(route, [
      road(1, 'secondary', '中山路', null, [[-50, 5], [1050, 5]]),
      road(2, 'residential', '垂直路', null, [[500, -200], [500, 200]]),
    ]);
    expect(new Set(names)).toEqual(new Set(['中山路']));
  });

  it('反方向的路（相差 180°）也算同一條路', () => {
    const route = eastRoute(600);
    const names = matchedKeys(route, [road(1, 'secondary', '雙向路', null, [[650, 3], [-50, 3]])]);
    expect(new Set(names)).toEqual(new Set(['雙向路']));
  });

  it('夾角不到 45° 才算：路線往東，道路往東北 60° 的不採用', () => {
    const route = eastRoute(600);
    const names = matchedKeys(route, [road(1, 'secondary', '斜路', null, [[0, 0], [300, 520]])]);
    expect(names.every((n) => n === null)).toBe(true);
  });

  it('距離太遠、或沒有道路時就是沒有路，不用猜的名字補', () => {
    const route = eastRoute(600);
    expect(matchedKeys(route, [road(1, 'secondary', '遠路', null, [[-50, 60], [650, 60]])]).every((n) => n === null)).toBe(true);
    expect(matchedKeys(route, []).every((n) => n === null)).toBe(true);
  });

  it('平行道路選最近的', () => {
    const route = eastRoute(600);
    const names = matchedKeys(route, [
      road(1, 'secondary', '遠的平行路', null, [[-50, 18], [650, 18]]),
      road(2, 'tertiary', '近的平行路', null, [[-50, 4], [650, 4]]),
    ]);
    expect(new Set(names)).toEqual(new Set(['近的平行路']));
  });

  it('高架國道下方的省道：同位置時不選自行車不能上的國道；方向不同的國道也不會被選', () => {
    const route = eastRoute(600);
    // 國道正好在頭頂（同一個位置、同方向），省道在下面
    const same = matchedKeys(route, [
      road(1, 'motorway', '福爾摩沙高速公路', '3', [[-50, 0], [650, 0]]),
      road(2, 'primary', '中山路', '1', [[-50, 2], [650, 2]]),
    ]);
    expect(new Set(same)).toEqual(new Set(['中山路']));
    // 國道斜跨過省道上方（路線往東，國道往東北 70°）：只會有省道
    const cross = matchedKeys(route, [
      road(1, 'motorway', '福爾摩沙高速公路', '3', [[200, -200], [330, 160]]),
      road(2, 'primary', '中山路', '1', [[-50, 0], [650, 0]]),
    ]);
    expect(new Set(cross)).toEqual(new Set(['中山路']));
  });

  it('只有國道一個候選時仍然配對（路線真的在國道上）', () => {
    const route = eastRoute(400);
    expect(new Set(matchedKeys(route, [road(1, 'motorway', '國道', '1', [[-50, 0], [450, 0]])]))).toEqual(new Set(['國道']));
  });

  it('沒有名字也沒有編號的道路不標示', () => {
    const route = eastRoute(400);
    expect(matchedKeys(route, [road(1, 'residential', null, null, [[-50, 0], [450, 0]])]).every((n) => n === null)).toBe(true);
  });

  it('路口的短暫距離差不會讓路名來回跳（延續上一個取樣點的道路）', () => {
    const route = eastRoute(1000);
    const keys = matchRoute(
      route,
      new RoadIndex(
        [
          road(1, 'secondary', '主路', null, [[-50, 3], [1050, 3]]),
          road(2, 'secondary', '岔路', null, [[400, 1], [700, 1]]),
        ],
        route[0]!,
      ),
    ).map((s) => s.road?.name);
    expect(new Set(keys)).toEqual(new Set(['主路']));
  });
});

const R = (name: string | null, ref: string | null = null) =>
  name === null && ref === null ? null : ({ name, ref, roadClass: 'local' } as const);
const samples = (...names: (string | null)[]): RoadSample[] => names.map((n, i) => ({ distM: i * 50, road: R(n) }));

describe('合併路段', () => {
  it('相鄰同名同編號合併，分界取兩個取樣點的中點，沒有路的路段不輸出', () => {
    const s = samples('A', 'A', 'A', 'A', 'A', 'A', 'A', 'A', null, null, null, null, 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B');
    const out = mergeSamples(s, 950);
    expect(out.map((r) => [r.name, r.startDistM, r.endDistM])).toEqual([
      ['A', 0, 375],
      ['B', 575, 950],
    ]);
  });

  it('同名但編號不同是不同的路', () => {
    const s: RoadSample[] = [
      ...Array.from({ length: 6 }, (_, i) => ({ distM: i * 50, road: R('中山路', '台1線') })),
      ...Array.from({ length: 6 }, (_, i) => ({ distM: 300 + i * 50, road: R('中山路', '縣道132') })),
    ];
    expect(mergeSamples(s, 550).map((r) => r.ref)).toEqual(['台1線', '縣道132']);
  });

  it('兩側同一條路、中間夾短於 100 m 的別條路（路口連絡道）：併入兩側', () => {
    const s = samples(...Array(10).fill('A'), 'X', ...Array(10).fill('A'));
    const out = mergeSamples(s, 1050);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'A', startDistM: 0, endDistM: 1050 });
  });

  it('兩側同一條路、中間短於 100 m 的「沒有路」：視為取樣雜訊補起來；長於 100 m 的缺口保留', () => {
    const shortGap = mergeSamples(samples(...Array(8).fill('A'), null, ...Array(8).fill('A')), 850);
    expect(shortGap).toHaveLength(1);
    const longGap = mergeSamples(samples(...Array(8).fill('A'), null, null, null, null, ...Array(8).fill('A')), 1000);
    expect(longGap).toHaveLength(2);
  });

  it('短於 100 m 的路段併入相鄰較長的一側（A 長、B 短、C 更長 → 併入 C）', () => {
    const s = samples(...Array(8).fill('A'), 'B', ...Array(12).fill('C'));
    const out = mergeSamples(s, 1050);
    expect(out.map((r) => r.name)).toEqual(['A', 'C']);
    expect(out[0]!.endDistM).toBe(out[1]!.startDistM); // 沒有留縫
  });

  it('夾在兩個「沒有路」中間的短路段不憑空消失', () => {
    const out = mergeSamples(samples(null, null, null, null, 'A', null, null, null, null), 400);
    expect(out.map((r) => r.name)).toEqual(['A']);
  });

  it('台14線上 200 m 的橋、100 m 的隧道（同編號、名字不同）併入前後路段；不同編號的橋不併', () => {
    const on = (name: string, ref: string | null, structure = false) => ({ name, ref, roadClass: 'provincial' as const, ...(structure ? { structure } : {}) });
    const mk = (parts: [ReturnType<typeof on>, number][]): RoadSample[] => {
      const out: RoadSample[] = [];
      let d = 0;
      for (const [road, n] of parts) for (let i = 0; i < n; i++, d += 50) out.push({ distM: d, road });
      return out;
    };
    const bridge = mergeSamples(mk([[on('中正路', '台14線'), 30], [on('南豐橋', '台14線', true), 4], [on('中正路', '台14線'), 30]]), 3200);
    expect(bridge.map((r) => r.name)).toEqual(['中正路']);
    const tunnel = mergeSamples(mk([[on('中正路', '台14線'), 20], [on('人止關一號明隧道', '台14線', true), 2], [on('仁和路', '台14線'), 20]]), 2100);
    expect(tunnel.map((r) => r.name)).toEqual(['中正路', '仁和路']);
    // 一座 1 km 的長橋是自己的一段；不同編號的橋也不併入
    const long = mergeSamples(mk([[on('中正路', '台14線'), 20], [on('大橋', '台14線', true), 20], [on('中正路', '台14線'), 20]]), 3050);
    expect(long.map((r) => r.name)).toEqual(['中正路', '大橋', '中正路']);
    const other = mergeSamples(mk([[on('中正路', '台14線'), 20], [on('小橋', '縣道132', true), 4], [on('中正路', '台14線'), 20]]), 2250);
    expect(other.map((r) => r.name)).toEqual(['中正路', '小橋', '中正路']);
  });

  it('keyOf 區分名稱、編號、等級', () => {
    expect(keyOf({ name: 'A', ref: null, roadClass: 'local' })).not.toBe(keyOf({ name: 'A', ref: '台1線', roadClass: 'provincial' }));
  });
});

describe('Overpass 查詢語法', () => {
  it('道路：每個格子 name 與 ref 兩個鍵存在條件的聯集，不用鍵名正規表示式，也不查 service、track、步道', () => {
    const q = buildRoadQuery([{ key: 'k', south: 24, west: 121, north: 24.05, east: 121.05 }]);
    expect(q).toContain('["name"](24,121,24.05,121.05)');
    expect(q).toContain('["ref"](24,121,24.05,121.05)');
    expect(q).not.toContain('~"^(name|ref)$"');
    expect(q).toContain('out geom');
    expect(q).not.toMatch(/service|track|footway|path/);
  });

  it('行政區：每個點一個 is_in，只取 admin_level 4、7、8', () => {
    const q = buildAreaQuery([{ lat: 24.1, lng: 121.2 }, { lat: 24.2, lng: 121.3 }]);
    expect(q.match(/is_in\(/g)).toHaveLength(2);
    expect(q).toContain('admin_level~"^(4|7|8)$"');
    expect(q).toContain('idx="1"');
  });
});

describe('行政區', () => {
  it('is_in 回應：鄉鎮市區取 7 或 8（8 優先），縣市取 4；沒有鄉鎮市區的點為 null', () => {
    const text = JSON.stringify({
      elements: [
        { tags: { idx: '0', al: '4', name: '臺中市' } },
        { tags: { idx: '0', al: '7', name: '大安區' } },
        { tags: { idx: '1', al: '4', name: '雲林縣' } },
        { tags: { idx: '1', al: '8', name: '麥寮鄉' } },
        { tags: { idx: '3', al: '4', name: '南投縣' } },
      ],
    });
    expect(parseAreas(text, 4)).toEqual([
      { name: '大安區', county: '臺中市' },
      { name: '麥寮鄉', county: '雲林縣' },
      null,
      null,
    ]);
  });

  it('remark 說逾時就丟錯，不當成「沒有區」', () => {
    expect(() => parseAreas(JSON.stringify({ remark: 'runtime error: Query timed out', elements: [] }), 1)).toThrow();
    expect(() => parseRoads(JSON.stringify({ remark: 'runtime error: Query timed out', elements: [] }))).toThrow();
  });

  it('連續同區合併，分界取中點；中間沒有區的點讓同一區斷成兩段', () => {
    const a = { name: '外埔區', county: '臺中市' };
    const b = { name: '大安區', county: '臺中市' };
    const s = [a, a, b, b, b, null, b].map((area, i) => ({ distM: i * 1000, area }));
    expect(mergeAreas(s, 6200)).toEqual([
      { startDistM: 0, endDistM: 1500, name: '外埔區', county: '臺中市' },
      { startDistM: 1500, endDistM: 4500, name: '大安區', county: '臺中市' },
      { startDistM: 5500, endDistM: 6200, name: '大安區', county: '臺中市' },
    ]);
  });

  it('同名但縣市不同（例如兩個「中區」）不合併', () => {
    const s = [
      { distM: 0, area: { name: '中區', county: '臺中市' } },
      { distM: 1000, area: { name: '中區', county: '臺南市' } },
    ];
    expect(mergeAreas(s, 1500)).toHaveLength(2);
  });
});

// ───────────────────────── 真實資料 + 路由 ─────────────────────────

/** 埔里 → 霧社方向前 16 km（台14線，埔里鎮 → 仁愛鄉） */
function puliRoute(): Route {
  const full = puliWuling();
  const points: RoutePoint[] = full.points.filter((p) => p.distM <= 16_000);
  return { ...full, id: 'puli-16km', points, distanceM: points.at(-1)!.distM };
}

interface AreaFixture {
  points: { lat: number; lng: number }[];
  response: { elements: { tags: Record<string, string> }[] };
}

/** 假 Overpass：道路查詢回真實的 way 回應；is_in 查詢依最接近的錄製點回應 */
function overpassHandler(state: { fail?: 'roads' | 'areas' | 'all' | 'remark'; roadQueries: number; areaQueries: number }) {
  const roads = fixture('overpass-roads-puli.json');
  const areas = JSON.parse(fixture('overpass-areas-puli.json')) as AreaFixture;
  return (req: FakeRequest) => {
    const query = new URLSearchParams(req.body).get('data') ?? '';
    if (query.includes('is_in(')) {
      state.areaQueries++;
      if (state.fail === 'areas' || state.fail === 'all') return new Response('busy', { status: 502 });
      const asked = [...query.matchAll(/is_in\(([\d.]+),([\d.]+)\)/g)].map((m) => ({ lat: Number(m[1]), lng: Number(m[2]) }));
      const elements = asked.flatMap((p, idx) => {
        let best = 0;
        areas.points.forEach((q, i) => {
          if (haversineM(p, q) < haversineM(p, areas.points[best]!)) best = i;
        });
        return areas.response.elements.filter((e) => Number(e.tags.idx) === best).map((e) => ({ ...e, tags: { ...e.tags, idx: String(idx) } }));
      });
      return jsonResponse(JSON.stringify({ elements }));
    }
    state.roadQueries++;
    if (state.fail === 'roads' || state.fail === 'all') return new Response('busy', { status: 502 });
    if (state.fail === 'remark') return jsonResponse(JSON.stringify({ remark: 'runtime error: Query timed out in "query" at line 1', elements: [] }));
    return jsonResponse(roads);
  };
}

function harness(extraRoutes: Route[] = []) {
  const state: { fail?: 'roads' | 'areas' | 'all' | 'remark'; roadQueries: number; areaQueries: number } = { roadQueries: 0, areaQueries: 0 };
  const handler = overpassHandler(state);
  const fake = fakeFetch({ [OVERPASS_A]: handler, [OVERPASS_B]: handler });
  const route = puliRoute();
  const ctx = setup({
    routes: staticRoutes([route, ...extraRoutes]),
    mapData: { fetchImpl: fake.fetchImpl, overpassEndpoints: [OVERPASS_A, OVERPASS_B], sleep: async () => undefined },
  });
  ctx.clock.set(NOW);
  return { ...ctx, route, fake, state };
}

async function fetchLabels(h: ReturnType<typeof harness>) {
  const cookie = await loginCookie(h.app);
  const res = await h.app.request(API.routeRoadLabels('puli-16km'), { headers: { cookie } });
  expect(res.status).toBe(200);
  return RouteRoadLabelsResponse.parse(await res.json());
}

describe('沿線路名（真實 Overpass 回應當 fixture）', () => {
  it('埔里 → 霧社前 16 km：台14線與鄉鎮市區', async () => {
    const h = harness();
    const data = await fetchLabels(h);
    const total = h.route.distanceM;
    // 契約：依 startDistM 排序、不重疊、在路線範圍內
    for (const list of [data.roads, data.areas]) {
      list.forEach((s, i) => {
        expect(s.endDistM).toBeGreaterThan(s.startDistM);
        expect(s.startDistM).toBeGreaterThanOrEqual(0);
        expect(s.endDistM).toBeLessThanOrEqual(Math.ceil(total));
        if (i > 0) expect(s.startDistM).toBeGreaterThanOrEqual(list[i - 1]!.endDistM);
      });
    }
    // 離開埔里市區後一直是台14線
    const provincial = data.roads.filter((r) => r.ref === '台14線');
    expect(provincial.length).toBeGreaterThan(0);
    expect(provincial.every((r) => r.roadClass === 'provincial')).toBe(true);
    const covered = provincial.reduce((n, r) => n + r.endDistM - r.startDistM, 0);
    expect(covered).toBeGreaterThan(total * 0.6);
    // 橋、隧道不會把台14線切碎
    expect(data.roads.some((r) => /橋|隧道/.test(r.name ?? ''))).toBe(false);
    // 沒有任何短到不合理的雜訊段
    expect(data.roads.every((r) => r.endDistM - r.startDistM >= 100 || r === data.roads.at(-1) || r === data.roads[0])).toBe(true);
    // 每一段都有名字或編號：不會有猜的路名
    expect(data.roads.every((r) => r.name || r.ref)).toBe(true);
    // 行政區：埔里鎮 → 仁愛鄉（南投縣），分界在約 11 km
    expect(data.areas.map((a) => [a.name, a.county])).toEqual([
      ['埔里鎮', '南投縣'],
      ['仁愛鄉', '南投縣'],
    ]);
    expect(data.areas[0]!.startDistM).toBe(0);
    expect(data.areas[0]!.endDistM).toBeGreaterThan(9_500);
    expect(data.areas[0]!.endDistM).toBeLessThan(12_500);
    expect(data.areas.at(-1)!.endDistM).toBe(Math.round(total));
    expect(data.sources).toEqual([{ source: 'overpass', state: 'ok', fetchedAt: NOW, error: null }]);
  });

  it('同一條路線第二次用快取，不再打 Overpass', async () => {
    const h = harness();
    const first = await fetchLabels(h);
    const before = h.fake.requests.length;
    expect(before).toBeGreaterThan(0);
    expect(await fetchLabels(h)).toEqual(first);
    expect(h.fake.requests.length).toBe(before);
    // 格子快取共用：路線稍微不同但經過同樣的格子，道路不重查
    expect(h.state.roadQueries).toBeGreaterThan(0);
  });

  it('快取過期（14 天後）才重新查', async () => {
    const h = harness();
    await fetchLabels(h);
    const before = h.fake.requests.length;
    h.clock.advance(15 * 24 * 3600_000);
    await fetchLabels(h);
    expect(h.fake.requests.length).toBeGreaterThan(before);
  });

  it('Overpass 全部失敗：sources 是 error，沒有路也沒有區，而且失敗沒有被快取成「這裡沒有路」', async () => {
    const h = harness();
    h.state.fail = 'all';
    const bad = await fetchLabels(h);
    expect(bad.roads).toEqual([]);
    expect(bad.areas).toEqual([]);
    expect(bad.sources[0]).toMatchObject({ state: 'error', fetchedAt: null });
    expect(bad.sources[0]!.error).toBeTruthy();
    // 恢復之後馬上就有資料，代表失敗沒有存進快取
    h.state.fail = undefined;
    const good = await fetchLabels(h);
    expect(good.roads.length).toBeGreaterThan(0);
    expect(good.areas.length).toBe(2);
    expect(good.sources[0]).toMatchObject({ state: 'ok' });
  });

  it('只有行政區失敗：回傳查到的道路，sources 是 partial；之後只補查行政區', async () => {
    const h = harness();
    h.state.fail = 'areas';
    const part = await fetchLabels(h);
    expect(part.roads.length).toBeGreaterThan(0);
    expect(part.areas).toEqual([]);
    expect(part.sources[0]).toMatchObject({ state: 'partial' });
    expect(part.sources[0]!.error).toContain('行政區');
    const roadQueries = h.state.roadQueries;
    h.state.fail = undefined;
    const full = await fetchLabels(h);
    expect(full.areas.length).toBe(2);
    expect(full.sources[0]).toMatchObject({ state: 'ok' });
    expect(h.state.roadQueries).toBe(roadQueries); // 道路用快取
  });

  it('只有道路失敗：行政區照給，sources 是 partial', async () => {
    const h = harness();
    h.state.fail = 'roads';
    const part = await fetchLabels(h);
    expect(part.roads).toEqual([]);
    expect(part.areas.length).toBe(2);
    expect(part.sources[0]).toMatchObject({ state: 'partial' });
  });

  it('HTTP 200 但 remark 是 runtime error：視為失敗、不快取', async () => {
    const h = harness();
    h.state.fail = 'remark';
    const bad = await fetchLabels(h);
    expect(bad.roads).toEqual([]);
    expect(bad.sources[0]!.state).not.toBe('ok');
    h.state.fail = undefined;
    expect((await fetchLabels(h)).roads.length).toBeGreaterThan(0);
  });
});

describe('沿線路名的路由', () => {
  const oneEnd = (id: string): Route => ({ ...puliRoute(), id, points: puliRoute().points.slice(0, 1) });

  it('路線 API 只給主辦人', async () => {
    const h = harness();
    expect((await h.app.request(API.routeRoadLabels('puli-16km'))).status).toBe(401);
    const cookie = await loginCookie(h.app);
    expect((await h.app.request(API.routeRoadLabels('puli-16km'), { headers: { cookie } })).status).toBe(200);
    expect((await h.app.request(API.routeRoadLabels('nope'), { headers: { cookie } })).status).toBe(404);
  });

  it('活動端點：觀戰者、車手、主辦人可以讀，沒有憑證或憑證錯誤是 401', async () => {
    const h = harness();
    const { event, links, cookie } = await hostWithEvent(h, { routeId: 'puli-16km', startsAt: NOW + 3600_000, endsAt: NOW + 6 * 3600_000 });
    const path = API.eventRoadLabels(event.id);
    expect((await h.app.request(path)).status).toBe(401);
    expect((await h.app.request(`${path}?t=wrong`)).status).toBe(401);
    expect((await h.app.request(`${path}?t=${links.spectatorToken}`)).status).toBe(200);
    expect((await h.app.request(path, { headers: { cookie } })).status).toBe(200);
    const join = await h.app.request(
      API.joinEvent(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Luo', avatarId: 'wolf_68', acceptedRules: true }),
    );
    const { riderToken } = (await join.json()) as { riderToken: string };
    expect((await h.app.request(path, { headers: { authorization: `Bearer ${riderToken}` } })).status).toBe(200);
    // 路線端點不接受觀戰者憑證
    expect((await h.app.request(`${API.routeRoadLabels('puli-16km')}?t=${links.spectatorToken}`)).status).toBe(401);
  });

  it('活動沒有路線 404；路線少於兩點 422 route_too_short', async () => {
    const h = harness([oneEnd('one-point')]);
    const live = { startsAt: NOW + 3600_000, endsAt: NOW + 6 * 3600_000 };
    const none = await hostWithEvent(h, { routeId: null, ...live });
    expect((await h.app.request(`${API.eventRoadLabels(none.event.id)}?t=${none.links.spectatorToken}`)).status).toBe(404);
    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.routeRoadLabels('one-point'), { headers: { cookie } });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('route_too_short');
    const ev = await hostWithEvent(h, { routeId: 'one-point', ...live });
    expect((await h.app.request(`${API.eventRoadLabels(ev.event.id)}?t=${ev.links.spectatorToken}`)).status).toBe(422);
  });

  it('編輯中的路線：主辦人 POST；沒登入 401；少於兩點 400', async () => {
    const h = harness();
    const pts = h.route.points.slice(0, 200).map((p) => ({ lat: p.lat, lng: p.lng }));
    expect((await h.app.request(API.draftRoadLabels, json({ points: pts }))).status).toBe(401);
    const cookie = await loginCookie(h.app);
    const ok = await h.app.request(API.draftRoadLabels, json({ points: pts }, { cookie }));
    expect(ok.status).toBe(200);
    const data = RouteRoadLabelsResponse.parse(await ok.json());
    expect(data.roads.length).toBeGreaterThan(0);
    expect(data.areas[0]).toMatchObject({ name: '埔里鎮', county: '南投縣' });
    expect((await h.app.request(API.draftRoadLabels, json({ points: pts.slice(0, 1) }, { cookie }))).status).toBe(400);
  });
});
