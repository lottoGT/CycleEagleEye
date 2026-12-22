import { describe, expect, it } from 'vitest';
import { RouteSideIndex, type RoutePoint } from '@cgel/shared';
import { openDb } from '../../db.js';
import { KvCache } from '../../mapdata/http.js';
import { OverpassService } from '../../mapdata/overpass.js';
import { RoadLabelService } from '../../mapdata/roadLabels.js';
import { applyLandmarkAssets } from './assetMap.js';
import {
  OverpassSceneFetcher,
  buildCoastlineQuery,
  buildFarFeaturesQuery,
  buildHuananRoadQuery,
  buildNearFeaturesQuery,
  buildTunnelsQuery,
  chunkRouteForAround,
  chunkRouteForTunnels,
  isBetelNutStand,
  parseFarFeatures,
  parseNearFeatures,
  parseTunnelWays,
  routeOverlapsHuananBox,
} from './features.js';

describe('周邊物件標籤解析', () => {
  it('檳榔攤：辨識 shop=betel_nut/beetlenut、areca=yes、含檳榔名稱的 kiosk/tobacco；一般報攤不算', () => {
    expect(isBetelNutStand({ shop: 'betel_nut' })).toBe(true);
    expect(isBetelNutStand({ shop: 'beetlenut' })).toBe(true);
    expect(isBetelNutStand({ shop: 'kiosk', areca: 'yes' })).toBe(true);
    expect(isBetelNutStand({ shop: 'kiosk', name: '阿美檳榔' })).toBe(true);
    expect(isBetelNutStand({ shop: 'tobacco', name: '旺來檳榔攤' })).toBe(true);
    expect(isBetelNutStand({ shop: 'kiosk', name: '書報攤' })).toBe(false);
    expect(isBetelNutStand({ shop: 'convenience', name: '超商' })).toBe(false);
  });

  it('近景解析：超商、檳榔攤、宗教場所（道佛廟宇／教堂／其他含無名）、紅綠燈、路燈、加油站、學校、以及大建物分類並去重 POI 重疊建物', () => {
    const items = parseNearFeatures([
      { type: 'node', id: 1, lat: 24.0, lng: 121.0, lon: 121.0, tags: { shop: 'convenience', name: '清境超商' } } as never,
      { type: 'node', id: 2, lat: 24.001, lon: 121.0, tags: { shop: 'kiosk', areca: 'yes', name: '山腳檳榔' } },
      { type: 'node', id: 3, lat: 24.002, lon: 121.0, tags: { amenity: 'place_of_worship', religion: 'taoist', name: '福德宮' } },
      // 教堂與其他／無 religion／無名字的宗教場所皆納入
      { type: 'node', id: 4, lat: 24.003, lon: 121.0, tags: { amenity: 'place_of_worship', religion: 'christian', name: '教會' } },
      { type: 'node', id: 41, lat: 24.0031, lon: 121.0, tags: { amenity: 'place_of_worship', religion: 'muslim', name: '清真寺' } },
      { type: 'node', id: 42, lat: 24.0032, lon: 121.0, tags: { amenity: 'place_of_worship' } },
      // 紅綠燈與路燈（含 60 m 上限，且不蓋掉 15 m 內的建物）
      { type: 'node', id: 43, lat: 24.01602, lon: 121.00002, tags: { highway: 'traffic_signals' } },
      { type: 'node', id: 44, lat: 24.006, lon: 121.0, tags: { highway: 'street_lamp' } },
      { type: 'node', id: 5, lat: 24.004, lon: 121.0, tags: { amenity: 'fuel', name: '中油' } },
      { type: 'node', id: 6, lat: 24.005, lon: 121.0, tags: { amenity: 'school', name: '埔里國小' } },
      // 與 node 1 重疊的建物應略過
      {
        type: 'way',
        id: 10,
        bounds: { minlat: 23.99995, minlon: 120.99995, maxlat: 24.00005, maxlon: 121.00005 },
        tags: { building: 'yes', 'building:levels': '3' },
      },
      // 太小的鐵皮不收（約 5 m × 5 m = 25 m²）
      {
        type: 'way',
        id: 11,
        bounds: { minlat: 24.01, minlon: 121.0, maxlat: 24.01004, maxlon: 121.00005 },
        tags: { building: 'shed' },
      },
      // 夠大的鐵皮農舍（約 20 m × 15 m = 300 m²）→ shed
      {
        type: 'way',
        id: 12,
        bounds: { minlat: 24.012, minlon: 121.0, maxlat: 24.01215, maxlon: 121.0002 },
        tags: { building: 'warehouse' },
      },
      // 5 層大樓 → apartment，高度由樓層推算
      {
        type: 'way',
        id: 13,
        bounds: { minlat: 24.014, minlon: 121.0, maxlat: 24.0141, maxlon: 121.0001 },
        tags: { building: 'yes', 'building:levels': '5' },
      },
      // 3 層透天 → house
      {
        type: 'way',
        id: 14,
        bounds: { minlat: 24.016, minlon: 121.0, maxlat: 24.0161, maxlon: 121.0001 },
        tags: { building: 'house', 'building:levels': '3' },
      },
    ]);

    const byKind = new Map(items.map((x) => [x.id, x]));
    expect(byKind.get('n1')?.kind).toBe('convenience_store');
    expect(byKind.get('n2')?.kind).toBe('betel_nut_stand');
    expect(byKind.get('n3')?.kind).toBe('temple');
    expect(byKind.get('n4')?.kind).toBe('church');
    expect(byKind.get('n41')?.kind).toBe('place_of_worship');
    expect(byKind.get('n42')).toMatchObject({ kind: 'place_of_worship', name: null });
    expect(byKind.get('n43')).toMatchObject({ kind: 'traffic_signal', maxFromRouteM: 60 });
    expect(byKind.get('n44')).toMatchObject({ kind: 'street_lamp', maxFromRouteM: 60 });
    expect(byKind.get('n5')?.kind).toBe('gas_station');
    expect(byKind.get('n6')?.kind).toBe('school');
    expect(byKind.has('w10')).toBe(false);
    expect(byKind.has('w11')).toBe(false);
    expect(byKind.get('w12')?.kind).toBe('shed');
    expect(byKind.get('w13')?.kind).toBe('apartment');
    expect(byKind.get('w13')?.heightM).toBe(16);
    expect(byKind.get('w14')?.kind).toBe('house');
  });

  it('火車站解析：台鐵與捷運地面／高架站納入 train_station，排除地下站；大站放寬到 500 m；國小與國中皆為 school', () => {
    const items = parseNearFeatures([
      // 台鐵小站（node 名為「福隆」+ building=train_station 名為「福隆車站」同站合併，保留較完整站名且不重覆出 apartment）
      { type: 'node', id: 101, lat: 25.019, lon: 121.945, tags: { railway: 'station', name: '福隆', operator: '臺灣鐵路公司' } },
      {
        type: 'way',
        id: 102,
        bounds: { minlat: 25.0189, minlon: 121.9449, maxlat: 25.0191, maxlon: 121.9451 },
        tags: { railway: 'station', building: 'train_station', name: '福隆車站' },
      },
      // 捷運地面／高架站納入
      { type: 'node', id: 103, lat: 25.167, lon: 121.445, tags: { railway: 'station', station: 'subway', location: 'surface', name: '淡水站' } },
      { type: 'node', id: 104, lat: 25.084, lon: 121.525, tags: { railway: 'station', station: 'subway', elevated: 'yes', name: '劍潭站' } },
      // 地下捷運站排除（含顯式 underground、負層數、以及無地面提示的 subway）
      { type: 'node', id: 105, lat: 25.047, lon: 121.517, tags: { railway: 'station', station: 'subway', location: 'underground', name: '台北車站捷運' } },
      { type: 'node', id: 106, lat: 25.041, lon: 121.543, tags: { railway: 'station', station: 'subway', layer: '-2', name: '忠孝復興站' } },
      { type: 'node', id: 107, lat: 25.033, lon: 121.533, tags: { railway: 'station', station: 'subway', name: '大安森林公園站' } },
      // 大站（面積 ≥ 1500 m² 或多月台）放寬到 500 m
      {
        type: 'way',
        id: 108,
        bounds: { minlat: 25.047, minlon: 121.516, maxlat: 25.048, maxlon: 121.518 },
        tags: { railway: 'station', building: 'train_station', name: '台北車站' },
      },
      { type: 'node', id: 109, lat: 25.014, lon: 121.463, tags: { railway: 'station', platforms: '4', name: '板橋車站' } },
      // 國小與國中
      { type: 'way', id: 110, bounds: { minlat: 25.018, minlon: 121.946, maxlat: 25.0185, maxlon: 121.9465 }, tags: { amenity: 'school', name: '福隆國小', 'isced:level': '1' } },
      { type: 'node', id: 111, lat: 25.021, lon: 121.908, tags: { amenity: 'school', school: 'secondary', name: '貢寮國中' } },
    ]);

    const byName = new Map(items.map((x) => [x.name, x]));
    expect(items.filter((x) => x.name === '福隆車站')).toHaveLength(1);
    expect(byName.get('福隆車站')?.kind).toBe('train_station');
    expect(byName.get('福隆車站')?.maxFromRouteM).toBeUndefined();
    expect(byName.get('淡水站')?.kind).toBe('train_station');
    expect(byName.get('劍潭站')?.kind).toBe('train_station');
    expect(byName.has('台北車站捷運')).toBe(false);
    expect(byName.has('忠孝復興站')).toBe(false);
    expect(byName.has('大安森林公園站')).toBe(false);
    expect(byName.get('台北車站')?.maxFromRouteM).toBe(500);
    expect(byName.get('板橋車站')?.maxFromRouteM).toBe(500);
    expect(byName.get('福隆國小')?.kind).toBe('school');
    expect(byName.get('貢寮國中')?.kind).toBe('school');
  });

  it('遠景解析：山峰帶海拔、燈塔、觀景點、高塔篩除無名矮柱', () => {
    const items = parseFarFeatures([
      { type: 'node', id: 1, lat: 24.1425, lon: 121.2715, tags: { natural: 'peak', name: '合歡山主峰', ele: '3417' } },
      { type: 'node', id: 2, lat: 25.1, lon: 121.9, tags: { man_made: 'lighthouse', name: '三貂角燈塔', height: '16.5 m' } },
      { type: 'node', id: 3, lat: 24.15, lon: 120.58, tags: { tourism: 'viewpoint', name: '望高寮' } },
      { type: 'node', id: 4, lat: 24.15, lon: 120.59, tags: { man_made: 'tower', height: '40' } },
      { type: 'node', id: 5, lat: 24.15, lon: 120.6, tags: { man_made: 'tower', height: '5' } },
    ]);
    expect(items.map((x) => [x.kind, x.name, x.eleM, x.heightM])).toEqual([
      ['peak', '合歡山主峰', 3417, null],
      ['lighthouse', '三貂角燈塔', null, 16.5],
      ['viewpoint', '望高寮', null, null],
      ['tower', null, null, 40],
    ]);
  });

  it('沿海特色解析：風力發電機（wind_turbine）與魚塭（aquaculture）；排除太陽能與空資料不造假', () => {
    const farItems = parseFarFeatures([
      {
        type: 'node',
        id: 201,
        lat: 24.12,
        lon: 120.42,
        tags: { power: 'generator', 'generator:source': 'wind', height: '78 m' },
      },
      {
        type: 'node',
        id: 202,
        lat: 24.13,
        lon: 120.43,
        tags: { power: 'generator', 'generator:source': 'solar', name: '太陽能廠' },
      },
    ]);
    expect(farItems).toHaveLength(1);
    expect(farItems[0]).toMatchObject({ kind: 'wind_turbine', heightM: 78, maxFromRouteM: 1500 });

    const nearItems = parseNearFeatures([
      {
        type: 'way',
        id: 301,
        bounds: { minlat: 23.15, minlon: 120.1, maxlat: 23.1506, maxlon: 120.1008 },
        tags: { landuse: 'aquaculture', name: '七股魚塭' },
      },
      {
        type: 'way',
        id: 302,
        bounds: { minlat: 23.151, minlon: 120.1, maxlat: 23.15105, maxlon: 120.10005 },
        tags: { landuse: 'aquaculture' }, // 太小（~28 m²）應忽略
      },
    ]);
    expect(nearItems).toHaveLength(1);
    expect(nearItems[0]).toMatchObject({ kind: 'aquaculture', name: '七股魚塭', maxFromRouteM: 400 });

    // 沒有 OSM 資料時回空陣列，不造假風車或魚塭
    expect(parseFarFeatures([])).toEqual([]);
    expect(parseNearFeatures([])).toEqual([]);
  });
});

describe('applyLandmarkAssets：專屬素材對應表', () => {
  it('清境最高超商掛上 highest-convenience-store；Overpass 未回傳的武嶺自動補上 wuling-monument', () => {
    const pts: RoutePoint[] = [
      { lat: 24.066, lng: 121.167, eleM: 2040, distM: 0, gradePct: 5 },
      { lat: 24.067, lng: 121.168, eleM: 2055, distM: 150, gradePct: 5 },
      { lat: 24.1371, lng: 121.2761, eleM: 3275, distM: 14_000, gradePct: 7 },
    ];
    const sideIndex = new RouteSideIndex(pts);
    const out = applyLandmarkAssets(
      [
        {
          kind: 'convenience_store',
          lat: 24.06673,
          lng: 121.16785,
          distM: 100,
          sideM: 12,
          name: '某門市',
          heightM: null,
          eleM: null,
          assetId: null,
        },
      ],
      sideIndex,
    );
    expect(out.filter((f) => f.assetId === 'highest-convenience-store')).toHaveLength(1);
    expect(out.find((f) => f.assetId === 'highest-convenience-store')?.eleM).toBe(2050);
    expect(out.some((f) => f.assetId === 'wuling-monument')).toBe(true);
    // 沒經過嘉義水上，不該補北回歸線標誌
    expect(out.some((f) => f.assetId === 'tropic-of-cancer-marker')).toBe(false);
    // 沒經過七股，不該補七股鹽山
    expect(out.some((f) => f.assetId === 'qigu-salt-mountain')).toBe(false);
  });

  it('路線經過台17線七股段（2.5 km 內）會自動補上七股鹽山 salt_pile', () => {
    const tai17Pts: RoutePoint[] = [
      { lat: 23.145, lng: 120.116, eleM: 3, distM: 0, gradePct: 0 },
      { lat: 23.165, lng: 120.116, eleM: 3, distM: 2220, gradePct: 0 },
    ];
    const sideIndex = new RouteSideIndex(tai17Pts);
    const out = applyLandmarkAssets([], sideIndex);
    const salt = out.find((f) => f.assetId === 'qigu-salt-mountain');
    expect(salt).toBeDefined();
    expect(salt?.kind).toBe('salt_pile');
    expect(salt?.name).toBe('七股鹽山');
    expect(salt?.heightM).toBe(20);
  });
});

describe('OverpassSceneFetcher 與 areasOnly：重試、快取與拆分查詢', () => {
  const mkRoute = (): RoutePoint[] => [
    { lat: 24.155, lng: 120.55, eleM: 50, distM: 0, gradePct: 2 },
    { lat: 24.156, lng: 120.565, eleM: 180, distM: 1600, gradePct: 7 },
    { lat: 24.157, lng: 120.58, eleM: 290, distM: 3200, gradePct: 6 },
  ];

  it('HTTP 200 但 remark 逾時會自動換端點重試，成功後寫入快取；失敗回空陣列不快取', async () => {
    const db = openDb(':memory:');
    const cache = new KvCache(db);
    let calls = 0;
    const endpoints: string[] = [];
    const overpass = new OverpassService({
      cache,
      endpoints: ['https://ep1.test/api', 'https://ep2.test/api'],
      sleep: async () => undefined,
      fetchImpl: async (url) => {
        calls++;
        endpoints.push(url);
        if (calls === 1) {
          return new Response(JSON.stringify({ remark: 'runtime error: Query timed out', elements: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            elements: [
              {
                type: 'way',
                id: 99,
                tags: { highway: 'tertiary', name: '華南路' },
                geometry: [
                  { lat: 24.155, lon: 120.55 },
                  { lat: 24.157, lon: 120.58 },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const fetcher = new OverpassSceneFetcher(overpass, cache);
    const first = await fetcher.huananRoad();
    expect(first.ok).toBe(true);
    expect(first.lines).toHaveLength(1);
    expect(calls).toBe(2);
    expect(endpoints).toEqual(['https://ep1.test/api', 'https://ep2.test/api']);

    // 第二次讀快取，不再發請求
    const second = await fetcher.huananRoad();
    expect(second.ok).toBe(true);
    expect(calls).toBe(2);

    // 超過時間預算立即回傳空陣列與 ok: false，不發請求
    const timedOut = await fetcher.farFeatures(mkRoute(), { deadlineAt: Date.now() - 1 });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.items).toEqual([]);
    expect(calls).toBe(2);
  });

  it('areasOnly 只查行政區 is_in，不查道路 way[highway]', async () => {
    const db = openDb(':memory:');
    const cache = new KvCache(db);
    const queries: string[] = [];
    const overpass = new OverpassService({
      cache,
      endpoints: ['https://ep1.test/api'],
      sleep: async () => undefined,
      fetchImpl: async (_url, init) => {
        const q = new URLSearchParams(String(init?.body ?? '')).get('data') ?? '';
        queries.push(q);
        const count = (q.match(/is_in\(/g) ?? []).length;
        const elements = Array.from({ length: count }, (_, idx) => ({
          tags: { idx: String(idx), al: '7', name: '大肚區' },
        }));
        return new Response(JSON.stringify({ elements }), { status: 200 });
      },
    });
    const svc = new RoadLabelService({ overpass, cache, now: () => 1_000_000 });
    const res = await svc.areasOnly(mkRoute());
    expect(res.status.state).toBe('ok');
    expect(res.areas).toEqual([{ startDistM: 0, endDistM: 3200, name: '大肚區', county: null }]);
    expect(queries.every((q) => q.includes('is_in(') && !q.includes('highway'))).toBe(true);
  });

  it('查詢字串建構與華南路外框判斷', () => {
    const pts = mkRoute();
    expect(routeOverlapsHuananBox(pts)).toBe(true);
    expect(routeOverlapsHuananBox([{ lat: 25.0, lng: 121.5 }])).toBe(false);
    const chunks = chunkRouteForAround(pts);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(buildNearFeaturesQuery(chunks[0]!)).toContain('out bb tags qt');
    expect(buildNearFeaturesQuery(chunks[0]!)).toContain('"railway"="station"');
    expect(buildNearFeaturesQuery(chunks[0]!)).toContain('"landuse"="aquaculture"');
    expect(buildNearFeaturesQuery(chunks[0]!)).toContain('around:550,');
    expect(buildNearFeaturesQuery(chunks[0]!)).toContain('around:75,');
    expect(buildNearFeaturesQuery(chunks[0]!)).toContain('"highway"~"^(traffic_signals|street_lamp)$"');
    expect(buildFarFeaturesQuery([{ key: 'k', south: 24, west: 121, north: 24.25, east: 121.25 }])).toContain('natural"="peak');
    expect(buildFarFeaturesQuery([{ key: 'k', south: 24, west: 121, north: 24.25, east: 121.25 }])).toContain('"generator:source"="wind"');
    expect(buildCoastlineQuery([{ key: 'k', south: 24, west: 121, north: 24.25, east: 121.25 }])).toContain('natural"="coastline');
    expect(buildHuananRoadQuery()).toContain('華南路');
    const tunnelChunks = chunkRouteForTunnels(pts);
    expect(tunnelChunks).toHaveLength(1);
    expect(buildTunnelsQuery(tunnelChunks[0]!)).toContain('["highway"]["tunnel"="yes"];out geom qt;');
  });

  it('隧道解析與快取：保留道路與單車隧道（tunnel:name 優先、無名為 null），排除行人地下道與國道；失敗回空陣列不快取', async () => {
    const parsed = parseTunnelWays([
      {
        type: 'way',
        id: 201,
        tags: { highway: 'trunk', tunnel: 'yes', name: '北部濱海公路', 'tunnel:name': '鼻頭隧道' },
        geometry: [
          { lat: 25.121, lon: 121.914 },
          { lat: 25.1225, lon: 121.915 },
        ],
      },
      {
        type: 'way',
        id: 202,
        tags: { highway: 'primary', tunnel: 'yes' },
        geometry: [
          { lat: 25.1, lon: 121.92 },
          { lat: 25.101, lon: 121.921 },
        ],
      },
      {
        type: 'way',
        id: 203,
        tags: { highway: 'cycleway', tunnel: 'yes', name: '舊草嶺隧道' },
        geometry: [
          { lat: 24.99, lon: 121.96 },
          { lat: 24.97, lon: 121.97 },
        ],
      },
      // 行人地下道、階梯、國道隧道排除
      {
        type: 'way',
        id: 204,
        tags: { highway: 'footway', tunnel: 'yes', name: '人行地下道' },
        geometry: [
          { lat: 25.04, lon: 121.51 },
          { lat: 25.041, lon: 121.51 },
        ],
      },
      {
        type: 'way',
        id: 205,
        tags: { highway: 'steps', tunnel: 'yes' },
        geometry: [
          { lat: 25.04, lon: 121.52 },
          { lat: 25.0405, lon: 121.52 },
        ],
      },
      {
        type: 'way',
        id: 206,
        tags: { highway: 'motorway', tunnel: 'yes', name: '石碇隧道' },
        geometry: [
          { lat: 25.0, lon: 121.65 },
          { lat: 25.02, lon: 121.66 },
        ],
      },
    ]);
    expect(parsed.map((w) => [w.id, w.name])).toEqual([
      ['w201', '鼻頭隧道'],
      ['w202', null],
      ['w203', '舊草嶺隧道'],
    ]);

    const db = openDb(':memory:');
    const cache = new KvCache(db);
    let fail = true;
    let calls = 0;
    const overpass = new OverpassService({
      cache,
      endpoints: ['https://ep1.test/api'],
      sleep: async () => undefined,
      fetchImpl: async () => {
        calls++;
        if (fail) return new Response('overload', { status: 503 });
        return new Response(
          JSON.stringify({
            elements: [
              {
                type: 'way',
                id: 301,
                tags: { highway: 'trunk', tunnel: 'yes', name: '龍洞隧道' },
                geometry: [
                  { lat: 24.155, lon: 120.55 },
                  { lat: 24.156, lon: 120.565 },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      },
    });
    const fetcher = new OverpassSceneFetcher(overpass, cache);
    const r1 = await fetcher.tunnels(mkRoute());
    expect(r1.ok).toBe(false);
    expect(r1.ways).toEqual([]);

    fail = false;
    const r2 = await fetcher.tunnels(mkRoute());
    expect(r2.ok).toBe(true);
    expect(r2.ways).toHaveLength(1);
    expect(r2.ways[0]!.name).toBe('龍洞隧道');
    const callsAfterSuccess = calls;

    // 命中快取不再打 Overpass
    const r3 = await fetcher.tunnels(mkRoute());
    expect(r3.ok).toBe(true);
    expect(r3.ways).toHaveLength(1);
    expect(calls).toBe(callsAfterSuccess);
  });
});
