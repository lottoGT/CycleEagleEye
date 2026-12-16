import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  RouteTrafficResponse,
  TRAFFIC_QUOTA_PAUSED_WARNING,
  WS_PATH,
  withCumulativeDistance,
  type EventLinks,
  type JoinEventResponse,
  type RideEvent,
  type Route,
  type RoutePoint,
  type ServerMessage,
} from '@cgel/shared';
import { openDb } from '../../db.js';
import { staticRoutes } from '../../room/routeProvider.js';
import { startServer, type RunningServer } from '../../server.js';
import { PASSCODE, T0, eventBody, hostWithEvent, joinRider, loginCookie, makeClock, setup } from '../../testing.js';
import { fakeFetch, jsonResponse, type FakeRequest } from '../testing.js';

const OVERPASS_URL = 'https://overpass-test.invalid/api/interpreter';

function makeRoute(id: string, name: string, raw: { lat: number; lng: number }[]): Route {
  const points: RoutePoint[] = withCumulativeDistance(raw).map((p) => ({ ...p, eleM: 50, gradePct: 0 }));
  return {
    id,
    name,
    source: 'planned',
    profile: 'fastbike',
    waypoints: [],
    points,
    distanceM: points.at(-1)!.distM,
    ascentM: 0,
    descentM: 0,
    createdAt: T0,
    updatedAt: T0,
  };
}

/** 1. 台北河濱自行車道（大稻埕 → 社子 → 關渡），緊鄰高架/快速道路 */
function riversideRoute(): Route {
  return makeRoute('taipei-riverside', '大稻埕關渡河濱', [
    { lat: 25.0568, lng: 121.5078 },
    { lat: 25.0750, lng: 121.5030 },
    { lat: 25.0950, lng: 121.4880 },
    { lat: 25.1180, lng: 121.4640 },
  ]);
}

/** 2. 陽明山仰德大道（省道台2甲線），往北上山 */
function yangmingshanRoute(): Route {
  return makeRoute('yangmingshan-t2a', '陽明山仰德大道', [
    { lat: 25.1020, lng: 121.5330 },
    { lat: 25.1150, lng: 121.5390 },
    { lat: 25.1300, lng: 121.5460 },
  ]);
}

/** 3. 新北市區路線（TDX 無新北市路段與 VD 資料） */
function newTaipeiRoute(): Route {
  return makeRoute('new-taipei-local', '板橋文化路', [
    { lat: 25.0140, lng: 121.4640 },
    { lat: 25.0220, lng: 121.4720 },
    { lat: 25.0290, lng: 121.4800 },
  ]);
}

/** 4. 台北市區忠孝東路（往東），驗證 live_section + VD 重疊優先序與缺口 VD 補齊 */
function zhongxiaoRoute(): Route {
  return makeRoute('taipei-zhongxiao', '忠孝東路', [
    { lat: 25.0445, lng: 121.5230 }, // 0 km
    { lat: 25.0430, lng: 121.5330 }, // ~1 km
    { lat: 25.0415, lng: 121.5430 }, // ~2 km
  ]);
}

function overpassForCounty(county: string, roadName?: string) {
  return (req: FakeRequest) => {
    const query = decodeURIComponent(req.body);
    const elements: unknown[] = [];
    if (query.includes('is_in(')) {
      const idxMatches = [...query.matchAll(/idx="(\d+)"/g)];
      for (const m of idxMatches) {
        elements.push({ tags: { idx: m[1]!, al: '4', name: county } });
        elements.push({ tags: { idx: m[1]!, al: '7', name: '測試區' } });
      }
    }
    if (roadName && query.includes('way["highway"')) {
      elements.push({
        type: 'way',
        id: 9001,
        tags: { highway: 'primary', name: roadName },
        geometry: [
          { lat: 25.0445, lon: 121.5230 },
          { lat: 25.0430, lon: 121.5330 },
          { lat: 25.0415, lon: 121.5430 },
        ],
      });
    }
    return jsonResponse(JSON.stringify({ elements }));
  };
}

interface TdxMockData {
  highwaySections?: unknown[];
  highwayShapes?: unknown[];
  highwayLive?: unknown[];
  highwayVds?: unknown[];
  highwayVdLive?: unknown[];
  citySections?: Record<string, unknown[]>;
  cityShapes?: Record<string, unknown[]>;
  cityLive?: Record<string, unknown[]>;
  cityVds?: Record<string, unknown[]>;
  cityVdLive?: Record<string, unknown[]>;
  failPathPrefix?: string;
}

function buildTdxHarness(opts: {
  routes: Route[];
  county?: string;
  roadName?: string;
  tdx?: boolean;
  tdxQuota?: { monthlyCallLimit?: number; monthlyByteLimit?: number; warnRatio?: number; pauseRatio?: number };
  trafficPollIntervalMs?: number;
  data?: TdxMockData;
}) {
  const data = opts.data ?? {};
  const fake = fakeFetch({
    [OVERPASS_URL]: overpassForCounty(opts.county ?? '臺北市', opts.roadName),
    'https://tdx.transportdata.tw/auth/': () =>
      jsonResponse('{"access_token":"tdx-test-tok","expires_in":86400}'),
    'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/': (req) => {
      const u = new URL(req.url);
      if (data.failPathPrefix && u.pathname.includes(data.failPathPrefix)) {
        return new Response('upstream error', { status: 503 });
      }
      if (u.pathname.endsWith('/Section/Highway')) {
        return jsonResponse(JSON.stringify({ Sections: data.highwaySections ?? [] }));
      }
      if (u.pathname.endsWith('/SectionShape/Highway')) {
        return jsonResponse(JSON.stringify({ SectionShapes: data.highwayShapes ?? [] }));
      }
      if (u.pathname.endsWith('/Live/Highway')) {
        return jsonResponse(JSON.stringify({ LiveTraffics: data.highwayLive ?? [] }));
      }
      if (u.pathname.endsWith('/VD/Highway')) {
        return jsonResponse(JSON.stringify({ VDs: data.highwayVds ?? [] }));
      }
      if (u.pathname.endsWith('/Live/VD/Highway')) {
        return jsonResponse(JSON.stringify({ VDLives: data.highwayVdLive ?? [] }));
      }
      const cityMatch = /\/(Section|SectionShape|Live|VD|Live\/VD)\/City\/([^/]+)$/.exec(u.pathname);
      if (cityMatch) {
        const [, kind, city] = cityMatch;
        if (kind === 'Section') return jsonResponse(JSON.stringify({ Sections: data.citySections?.[city!] ?? [] }));
        if (kind === 'SectionShape') return jsonResponse(JSON.stringify({ SectionShapes: data.cityShapes?.[city!] ?? [] }));
        if (kind === 'Live') return jsonResponse(JSON.stringify({ LiveTraffics: data.cityLive?.[city!] ?? [] }));
        if (kind === 'VD') return jsonResponse(JSON.stringify({ VDs: data.cityVds?.[city!] ?? [] }));
        if (kind === 'Live/VD') return jsonResponse(JSON.stringify({ VDLives: data.cityVdLive?.[city!] ?? [] }));
      }
      return new Response('unexpected tdx path ' + u.pathname, { status: 404 });
    },
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/': () =>
      jsonResponse(JSON.stringify({ LiveEvents: [] })),
    'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/Live/News/Highway': () =>
      jsonResponse(JSON.stringify({ Newses: [] })),
  });

  const ctx = setup({
    routes: staticRoutes(opts.routes),
    mapData: {
      fetchImpl: fake.fetchImpl,
      sleep: async () => {},
      overpassEndpoints: [OVERPASS_URL],
      tdx: opts.tdx === false ? null : { clientId: 'test-id', clientSecret: 'test-secret' },
      tdxQuota: opts.tdxQuota,
      trafficPollIntervalMs: opts.trafficPollIntervalMs,
    },
  });
  return { ...ctx, fake };
}

describe('TDX 即時車流後端（T4）', () => {
  let running: RunningServer | null = null;

  afterEach(async () => {
    await running?.close();
    running = null;
  });

  it('河濱自行車道排除 RoadClass 0/1/2/7 與高架/快速/引道後，不會誤對到旁邊的快速道路', async () => {
    const h = buildTdxHarness({
      routes: [riversideRoute()],
      county: '臺北市',
      data: {
        citySections: {
          Taipei: [
            { SectionID: 'SEC-HUANHE', SectionName: '環河快速道路', RoadName: '環河快速道路', RoadClass: 2 },
            { SectionID: 'SEC-CIVIC-EL', SectionName: '市民大道高架道路', RoadName: '市民大道高架道路', RoadClass: 6 },
            { SectionID: 'SEC-ZHOUMEI', SectionName: '洲美快速道路', RoadName: '洲美快速道路', RoadClass: 1 },
            { SectionID: 'SEC-N1', SectionName: '國道1號', RoadName: '國道1號', RoadClass: 0 },
            { SectionID: 'SEC-RAMP', SectionName: '台北橋引道', RoadName: '台北橋引道', RoadClass: 6 },
            { SectionID: 'SEC-Z7', SectionName: '大業路匝道', RoadName: '大業路', RoadClass: 7 },
          ],
        },
        cityShapes: {
          Taipei: [
            { SectionID: 'SEC-HUANHE', Geometry: 'LINESTRING(121.5078 25.0568, 121.5030 25.0750)' },
            { SectionID: 'SEC-CIVIC-EL', Geometry: 'LINESTRING(121.5078 25.0568, 121.5030 25.0750)' },
            { SectionID: 'SEC-ZHOUMEI', Geometry: 'LINESTRING(121.5030 25.0750, 121.4880 25.0950)' },
            { SectionID: 'SEC-N1', Geometry: 'LINESTRING(121.5030 25.0750, 121.4880 25.0950)' },
            { SectionID: 'SEC-RAMP', Geometry: 'LINESTRING(121.4880 25.0950, 121.4640 25.1180)' },
            { SectionID: 'SEC-Z7', Geometry: 'LINESTRING(121.4880 25.0950, 121.4640 25.1180)' },
          ],
        },
        cityLive: {
          Taipei: [
            { SectionID: 'SEC-HUANHE', TravelSpeed: 65, CongestionLevel: 1, DataCollectTime: '2026-11-15T00:00:00+08:00' },
          ],
        },
        cityVds: {
          Taipei: [
            {
              VDID: 'VD-HUANHE',
              RoadName: '環河快速道路',
              RoadClass: 2,
              PositionLat: 25.0750,
              PositionLon: 121.5030,
              BiDirectional: 0,
              DetectionLinks: [{ LinkID: 'L1', Bearing: 345 }],
            },
            {
              VDID: 'VD-RAMP',
              RoadName: '重陽橋引道',
              RoadClass: 6,
              PositionLat: 25.0950,
              PositionLon: 121.4880,
              BiDirectional: 0,
              DetectionLinks: [{ LinkID: 'L2', Bearing: 325 }],
            },
          ],
        },
        cityVdLive: {
          Taipei: [
            {
              VDID: 'VD-HUANHE',
              Status: 0,
              DataCollectTime: '2026-11-15T00:00:00+08:00',
              LinkFlows: [{ LinkID: 'L1', Lanes: [{ LaneID: 1, Speed: 60, Vehicles: [{ VehicleType: 'S', Volume: 30 }] }] }],
            },
          ],
        },
      },
    });

    const { event, links } = await hostWithEvent(h, { routeId: 'taipei-riverside' });
    const res = await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = RouteTrafficResponse.parse(await res.json());
    expect(body.liveAvailable).toBe(true);
    expect(body.segments).toHaveLength(1);
    expect(body.segments[0]).toMatchObject({
      startDistM: 0,
      status: 'no_data',
      speedKmh: null,
      volumePerMin: null,
      direction: null,
      source: 'none',
      updatedAt: null,
    });
    // 所有靜態路段與 VD 都被過濾掉，不應該再多發 Live/City/Taipei 或 Live/VD/City/Taipei 請求
    expect(h.fake.requests.some((r) => r.url.includes('/Live/City/Taipei'))).toBe(false);
    expect(h.fake.requests.some((r) => r.url.includes('/Live/VD/City/Taipei'))).toBe(false);
  });

  it('陽明山仰德大道對到省道台2甲線路段（含同向與對向），且排除切線夾角 > 45° 的垂直道路', async () => {
    const h = buildTdxHarness({
      routes: [yangmingshanRoute()],
      county: '臺北市',
      data: {
        highwaySections: [
          { SectionID: 'THB-T2A-N', RoadName: '台2甲線', SectionName: '仰德大道北向', RoadClass: 3, RoadDirection: 'N' },
          { SectionID: 'THB-T2A-S', RoadName: '台2甲線', SectionName: '仰德大道南向', RoadClass: 3, RoadDirection: 'S' },
          { SectionID: 'THB-CROSS', RoadName: '垂直橫交路', SectionName: '橫交路', RoadClass: 3, RoadDirection: 'E' },
        ],
        highwayShapes: [
          // 路線往北東北 (約 23°)；同向線形偏移 ~40m（在 100m 容差內）
          { SectionID: 'THB-T2A-N', Geometry: 'LINESTRING(121.5334 25.1020, 121.5394 25.1150, 121.5464 25.1300)' },
          // 對向線形（頂點相反方向）
          { SectionID: 'THB-T2A-S', Geometry: 'LINESTRING(121.5460 25.1300, 121.5390 25.1150, 121.5330 25.1020)' },
          // 垂直橫交（東西向 ~90°，與路線夾角約 67° > 45°）
          { SectionID: 'THB-CROSS', Geometry: 'LINESTRING(121.5350 25.1150, 121.5430 25.1150)' },
        ],
        highwayLive: [
          { SectionID: 'THB-T2A-N', TravelSpeed: 52, CongestionLevel: 1, DataCollectTime: '2026-11-15T00:01:00+08:00' },
          { SectionID: 'THB-T2A-S', TravelSpeed: 38, CongestionLevel: 2, DataCollectTime: '2026-11-15T00:01:00+08:00' },
          { SectionID: 'THB-CROSS', TravelSpeed: 15, CongestionLevel: 4, DataCollectTime: '2026-11-15T00:01:00+08:00' },
        ],
      },
    });

    const { event, links } = await hostWithEvent(h, { routeId: 'yangmingshan-t2a' });
    const res = await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = RouteTrafficResponse.parse(await res.json());

    const sameSegs = body.segments.filter((s) => s.direction === 'same');
    const oppSegs = body.segments.filter((s) => s.direction === 'opposite');
    expect(sameSegs.length).toBeGreaterThan(0);
    expect(oppSegs.length).toBeGreaterThan(0);
    expect(sameSegs[0]).toMatchObject({
      status: 'flowing',
      speedKmh: 52,
      volumePerMin: null,
      direction: 'same',
      source: 'live_section',
      roadName: '台2甲線',
    });
    expect(oppSegs[0]).toMatchObject({
      status: 'busy',
      speedKmh: 38,
      volumePerMin: null,
      direction: 'opposite',
      source: 'live_section',
      roadName: '台2甲線',
    });
    // 垂直橫交路不應誤入（沒有任何 congested 路段）
    expect(body.segments.some((s) => s.roadName === '垂直橫交路')).toBe(false);
    // 確認送往 TDX 的查詢帶有 $select
    const liveReq = h.fake.requests.find((r) => r.url.includes('/Live/Highway'))!;
    expect(liveReq.url).toContain('$select=SectionID%2CTravelTime%2CTravelSpeed%2CCongestionLevel%2CDataCollectTime');
  });

  it('新北市路段誠實回傳 no_data，不對新北市發無效 City 請求也不內插', async () => {
    const h = buildTdxHarness({
      routes: [newTaipeiRoute()],
      county: '新北市',
      data: {
        highwaySections: [],
        highwayShapes: [],
      },
    });

    const { event, links } = await hostWithEvent(h, { routeId: 'new-taipei-local' });
    const res = await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = RouteTrafficResponse.parse(await res.json());

    expect(body.liveAvailable).toBe(true);
    expect(body.segments).toHaveLength(1);
    expect(body.segments[0]).toMatchObject({
      startDistM: 0,
      status: 'no_data',
      speedKmh: null,
      volumePerMin: null,
      direction: null,
      source: 'none',
      updatedAt: null,
    });
    expect(h.fake.requests.some((r) => r.url.includes('NewTaipei'))).toBe(false);
  });

  it('封閉區間回傳 closed 且 speedKmh/volumePerMin 為 null；-99/0 異常資料為 no_data', async () => {
    const h = buildTdxHarness({
      routes: [zhongxiaoRoute()],
      county: '臺北市',
      roadName: '忠孝東路',
      data: {
        citySections: {
          Taipei: [
            { SectionID: 'SEC-CLOSED', RoadName: '忠孝東路', RoadClass: 6 },
            { SectionID: 'SEC-BAD', RoadName: '忠孝東路', RoadClass: 6 },
          ],
        },
        cityShapes: {
          Taipei: [
            { SectionID: 'SEC-CLOSED', Geometry: 'LINESTRING(121.5230 25.0445, 121.5330 25.0430)' },
            { SectionID: 'SEC-BAD', Geometry: 'LINESTRING(121.5330 25.0430, 121.5430 25.0415)' },
          ],
        },
        cityLive: {
          Taipei: [
            { SectionID: 'SEC-CLOSED', TravelSpeed: -1, TravelTime: -1, CongestionLevel: -1, DataCollectTime: '2026-11-15T00:02:00+08:00' },
            { SectionID: 'SEC-BAD', TravelSpeed: -99, TravelTime: -99, CongestionLevel: -99, DataCollectTime: '2026-11-15T00:02:00+08:00' },
          ],
        },
      },
    });

    const { event, links } = await hostWithEvent(h, { routeId: 'taipei-zhongxiao' });
    const res = await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = RouteTrafficResponse.parse(await res.json());

    const closedSeg = body.segments.find((s) => s.status === 'closed');
    const noDataSeg = body.segments.find((s) => s.status === 'no_data');
    expect(closedSeg).toBeDefined();
    expect(closedSeg).toMatchObject({
      status: 'closed',
      speedKmh: null,
      volumePerMin: null,
      direction: 'same',
      source: 'live_section',
    });
    expect(noDataSeg).toBeDefined();
    expect(noDataSeg).toMatchObject({
      status: 'no_data',
      speedKmh: null,
      volumePerMin: null,
      direction: null,
      source: 'none',
    });
  });

  it('重疊時 live_section 優先於 vd；缺口由 300 m 內路名或方向相符的 vd 補齊', async () => {
    const h = buildTdxHarness({
      routes: [zhongxiaoRoute()],
      county: '臺北市',
      roadName: '忠孝東路',
      data: {
        citySections: {
          Taipei: [{ SectionID: 'SEC-ZX-1', RoadName: '忠孝東路一段', RoadClass: 6 }],
        },
        cityShapes: {
          // 只涵蓋前半段 (0..1 km)
          Taipei: [{ SectionID: 'SEC-ZX-1', Geometry: 'LINESTRING(121.5230 25.0445, 121.5330 25.0430)' }],
        },
        cityLive: {
          Taipei: [{ SectionID: 'SEC-ZX-1', TravelSpeed: 36, CongestionLevel: 2, DataCollectTime: '2026-11-15T00:05:00+08:00' }],
        },
        cityVds: {
          Taipei: [
            // 前半段 0.5 km 處的 VD（同向東行約 99°）
            {
              VDID: 'VD-ZX-1',
              RoadName: '忠孝東路一段',
              RoadClass: 6,
              PositionLat: 25.0437,
              PositionLon: 121.5280,
              BiDirectional: 0,
              DetectionLinks: [{ LinkID: 'L-ZX-1', Bearing: 99 }],
            },
            // 後半段 1.5 km 處：敦化南路垂直交叉 VD（距離較近但方向垂直且路名不符）
            {
              VDID: 'VD-DH-CROSS',
              RoadName: '敦化南路',
              RoadClass: 6,
              PositionLat: 25.0424,
              PositionLon: 121.5380,
              BiDirectional: 0,
              DetectionLinks: [{ LinkID: 'L-DH', Bearing: 0 }],
            },
            // 後半段 1.5 km 處：忠孝東路四段 VD（路名與方向皆相符）
            {
              VDID: 'VD-ZX-4',
              RoadName: '忠孝東路四段',
              RoadClass: 6,
              PositionLat: 25.0422,
              PositionLon: 121.5385,
              BiDirectional: 0,
              DetectionLinks: [{ LinkID: 'L-ZX-4', Bearing: 99 }],
            },
          ],
        },
        cityVdLive: {
          Taipei: [
            {
              VDID: 'VD-ZX-1',
              Status: 0,
              DataCollectTime: '2026-11-15T00:05:00+08:00',
              LinkFlows: [{ LinkID: 'L-ZX-1', Lanes: [{ LaneID: 1, Speed: 48, Vehicles: [{ VehicleType: 'S', Volume: 24 }] }] }],
            },
            {
              VDID: 'VD-DH-CROSS',
              Status: 0,
              DataCollectTime: '2026-11-15T00:05:00+08:00',
              LinkFlows: [{ LinkID: 'L-DH', Lanes: [{ LaneID: 1, Speed: 55, Vehicles: [{ VehicleType: 'S', Volume: 10 }] }] }],
            },
            {
              VDID: 'VD-ZX-4',
              Status: 0,
              DataCollectTime: '2026-11-15T00:05:00+08:00',
              LinkFlows: [{ LinkID: 'L-ZX-4', Lanes: [{ LaneID: 1, Speed: 24, Vehicles: [{ VehicleType: 'S', Volume: 35 }] }] }],
            },
          ],
        },
      },
    });

    const { event, links } = await hostWithEvent(h, { routeId: 'taipei-zhongxiao' });
    const res = await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = RouteTrafficResponse.parse(await res.json());

    const liveSegWithVd = body.segments.find((s) => s.source === 'live_section' && s.volumePerMin !== null);
    expect(liveSegWithVd).toBeDefined();
    expect(liveSegWithVd).toMatchObject({
      status: 'busy',
      speedKmh: 36,
      volumePerMin: 24,
      source: 'live_section',
    });

    const vdOnlySeg = body.segments.find((s) => s.source === 'vd');
    expect(vdOnlySeg).toBeDefined();
    expect(vdOnlySeg).toMatchObject({
      status: 'congested',
      speedKmh: 24,
      volumePerMin: 35,
      direction: 'same',
      source: 'vd',
      roadName: '忠孝東路四段',
    });
  });

  it('同城市多個活動共用靜態（24 小時）與動態（3 分鐘）快取，不重複打 TDX', async () => {
    const h = buildTdxHarness({
      routes: [zhongxiaoRoute()],
      county: '臺北市',
      roadName: '忠孝東路',
      data: {
        citySections: { Taipei: [{ SectionID: 'SEC-1', RoadName: '忠孝東路', RoadClass: 6 }] },
        cityShapes: { Taipei: [{ SectionID: 'SEC-1', Geometry: 'LINESTRING(121.5230 25.0445, 121.5430 25.0415)' }] },
        cityLive: { Taipei: [{ SectionID: 'SEC-1', TravelSpeed: 55, CongestionLevel: 1, DataCollectTime: '2026-11-15T00:05:00+08:00' }] },
      },
    });

    const cookie = await loginCookie(h.app);
    const ev1 = (await (await h.app.request(API.events, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(eventBody({ title: '活動一', routeId: 'taipei-zhongxiao' })) })).json()) as RideEvent;
    const ev2 = (await (await h.app.request(API.events, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(eventBody({ title: '活動二', routeId: 'taipei-zhongxiao' })) })).json()) as RideEvent;

    await h.app.request(API.eventTraffic(ev1.id), { headers: { cookie } });
    const callsAfterEv1 = h.fake.requests.filter((r) => r.url.includes('/v2/Road/Traffic/')).length;
    expect(callsAfterEv1).toBeGreaterThan(0);

    // 活動二在 1 分鐘內查詢：全部命中快取，TDX 請求數不增加
    h.clock.advance(60_000);
    await h.app.request(API.eventTraffic(ev2.id), { headers: { cookie } });
    expect(h.fake.requests.filter((r) => r.url.includes('/v2/Road/Traffic/')).length).toBe(callsAfterEv1);

    // 過了 3 分鐘後：只更新動態 Live（1 次），靜態 Section/SectionShape 仍命中 24 小時快取
    h.clock.advance(3 * 60_000);
    await h.app.request(API.eventTraffic(ev2.id), { headers: { cookie } });
    const addedAfter3Min = h.fake.requests.filter((r) => r.url.includes('/v2/Road/Traffic/')).length - callsAfterEv1;
    expect(addedAfter3Min).toBe(1);
    expect(h.fake.requests.at(-1)!.url).toContain('/Live/City/Taipei');
  });

  it('沒有觀戰或車手連線時不輪詢；有連線才每 3 分鐘更新並透過 WebSocket 廣播，斷線即停止', async () => {
    const clock = makeClock();
    const fake = fakeFetch({
      [OVERPASS_URL]: overpassForCounty('臺北市', '忠孝東路'),
      'https://tdx.transportdata.tw/auth/': () => jsonResponse('{"access_token":"tdx-tok","expires_in":86400}'),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/Section/Highway': () => jsonResponse('{"Sections":[]}'),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/SectionShape/Highway': () => jsonResponse('{"SectionShapes":[]}'),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/VD/Highway': () => jsonResponse('{"VDs":[]}'),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/Section/City/Taipei': () =>
        jsonResponse(JSON.stringify({ Sections: [{ SectionID: 'SEC-WS', RoadName: '忠孝東路', RoadClass: 6 }] })),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/SectionShape/City/Taipei': () =>
        jsonResponse(JSON.stringify({ SectionShapes: [{ SectionID: 'SEC-WS', Geometry: 'LINESTRING(121.5230 25.0445, 121.5430 25.0415)' }] })),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/VD/City/Taipei': () => jsonResponse('{"VDs":[]}'),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/Live/City/Taipei': () =>
        jsonResponse(JSON.stringify({ LiveTraffics: [{ SectionID: 'SEC-WS', TravelSpeed: 42, CongestionLevel: 2, DataCollectTime: '2026-11-15T00:03:00+08:00' }] })),
    });

    running = await startServer({
      port: 0,
      hostname: '127.0.0.1',
      serviceOptions: {
        db: openDb(':memory:'),
        clock: clock.now,
        routes: staticRoutes([zhongxiaoRoute()]),
        adminPasscode: PASSCODE,
        minBroadcastIntervalMs: 0,
        mapData: {
          fetchImpl: fake.fetchImpl,
          sleep: async () => {},
          overpassEndpoints: [OVERPASS_URL],
          tdx: { clientId: 'test-id', clientSecret: 'test-secret' },
          trafficPollIntervalMs: 40,
        },
      },
    });

    const base = running.url;
    const wsUrl = `ws://127.0.0.1:${running.port}${WS_PATH}`;
    const login = await fetch(`${base}${API.login}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: PASSCODE }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const event = (await (
      await fetch(`${base}${API.events}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(eventBody({ routeId: 'taipei-zhongxiao' })),
      })
    ).json()) as RideEvent;
    const links = (await (await fetch(`${base}${API.eventLinks(event.id)}`, { headers: { cookie } })).json()) as EventLinks;

    // 1. 無人連線時不輪詢，TDX 請求數為 0
    await new Promise((r) => setTimeout(r, 80));
    expect(running.services.trafficPoller.isPolling(event.id)).toBe(false);
    expect(fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw'))).toHaveLength(0);

    // 2. 只有主辦人連線（後台聊天面板）不觸發觀戰路況輪詢
    const hostWs = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => (hostWs.once('open', () => res()), hostWs.once('error', rej)));
    hostWs.send(JSON.stringify({ type: 'hello', role: 'host', eventId: event.id, token: '' }));
    await new Promise((r) => setTimeout(r, 60));
    expect(running.services.trafficPoller.isPolling(event.id)).toBe(false);
    expect(fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw'))).toHaveLength(0);

    // 3. 觀戰者連上線：啟動輪詢並透過 WS 收到 { type: 'traffic', traffic }
    const specWs = new WebSocket(wsUrl);
    const specMsgs: ServerMessage[] = [];
    let wake: (() => void) | null = null;
    specWs.on('message', (raw) => {
      specMsgs.push(JSON.parse(String(raw)) as ServerMessage);
      wake?.();
    });
    await new Promise<void>((res, rej) => (specWs.once('open', () => res()), specWs.once('error', rej)));
    specWs.send(JSON.stringify({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken }));

    const deadline = Date.now() + 3000;
    let trafficMsg: Extract<ServerMessage, { type: 'traffic' }> | undefined;
    while (Date.now() < deadline) {
      trafficMsg = specMsgs.find((m): m is Extract<ServerMessage, { type: 'traffic' }> => m.type === 'traffic');
      if (trafficMsg) break;
      await new Promise<void>((r) => {
        const t = setTimeout(r, 50);
        wake = () => (clearTimeout(t), r());
      });
      wake = null;
    }
    expect(running.services.trafficPoller.isPolling(event.id)).toBe(true);
    expect(trafficMsg).toBeDefined();
    expect(trafficMsg!.traffic.liveAvailable).toBe(true);
    expect(trafficMsg!.traffic.segments.some((s) => s.status === 'busy' && s.speedKmh === 42)).toBe(true);

    // 4. 觀戰者斷線：輪詢立即停止，不再發 TDX 請求
    specWs.close();
    await new Promise<void>((r) => specWs.once('close', () => r()));
    const poller = running.services.trafficPoller;
    await expect.poll(() => poller.isPolling(event.id)).toBe(false);
    const callsAfterClose = fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw')).length;
    await new Promise((r) => setTimeout(r, 100));
    expect(fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw')).length).toBe(callsAfterClose);

    hostWs.close();
  });

  it('配額達 95% 暫停：TdxClient 擋下 traffic 呼叫，回傳 liveAvailable: false 與暫停提示，並保留道路管制', async () => {
    const h = buildTdxHarness({
      routes: [yangmingshanRoute()],
      county: '臺北市',
      tdxQuota: { monthlyCallLimit: 10, monthlyByteLimit: 10_000_000, warnRatio: 0.8, pauseRatio: 0.95 },
      data: {
        highwaySections: [{ SectionID: 'THB-T2A', RoadName: '台2甲線', RoadClass: 3 }],
        highwayShapes: [{ SectionID: 'THB-T2A', Geometry: 'LINESTRING(121.5330 25.1020, 121.5460 25.1300)' }],
        highwayLive: [{ SectionID: 'THB-T2A', TravelSpeed: 50, CongestionLevel: 1 }],
      },
    });

    // 模擬本月已用 10 / 10 次（100% >= 95% 暫停門檻）
    for (let i = 0; i < 10; i++) {
      await h.services.mapData.tdx.getJson('/v1/Traffic/RoadEvent/LiveEvent/Highway', { category: 'road_alerts' });
    }
    expect(h.services.mapData.tdx.quotaStatus().paused).toBe(true);

    const { cookie, event, links } = await hostWithEvent(h, { routeId: 'yangmingshan-t2a' });
    const res = await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = RouteTrafficResponse.parse(await res.json());
    expect(body.liveAvailable).toBe(false);
    expect(body.warning).toBe(TRAFFIC_QUOTA_PAUSED_WARNING);

    // essential 的道路管制仍可正常呼叫
    const alertRes = await h.app.request(API.routeRoadAlerts('yangmingshan-t2a'), { headers: { cookie } });
    expect(alertRes.status).toBe(200);
  });

  it('權限檢查：觀戰 ?t=、車手 Bearer、主辦人 cookie 可讀；未驗證 401；無路線／不存在 404', async () => {
    const h = buildTdxHarness({
      routes: [newTaipeiRoute()],
      county: '新北市',
      tdx: false,
    });

    const { cookie, event, links } = await hostWithEvent(h, { routeId: 'new-taipei-local' });
    const { data: joined } = await joinRider(h.app, event.id, links.riderInviteToken);

    expect((await h.app.request(`${API.eventTraffic(event.id)}?t=${links.spectatorToken}`)).status).toBe(200);
    expect((await h.app.request(API.eventTraffic(event.id), { headers: { authorization: `Bearer ${joined.riderToken}` } })).status).toBe(200);
    expect((await h.app.request(API.eventTraffic(event.id), { headers: { cookie } })).status).toBe(200);

    expect((await h.app.request(API.eventTraffic(event.id))).status).toBe(401);
    expect((await h.app.request(`${API.eventTraffic(event.id)}?t=bad-token`)).status).toBe(401);
    expect((await h.app.request(API.eventTraffic('no-such-event'), { headers: { cookie } })).status).toBe(404);
  });

  it('TDX 未設金鑰或上游失敗時誠實回報 liveAvailable: false 與 warning', async () => {
    const hNoKey = buildTdxHarness({ routes: [zhongxiaoRoute()], county: '臺北市', tdx: false });
    const e1 = await hostWithEvent(hNoKey, { routeId: 'taipei-zhongxiao' });
    const r1 = await hNoKey.app.request(`${API.eventTraffic(e1.event.id)}?t=${e1.links.spectatorToken}`);
    expect(r1.status).toBe(200);
    const b1 = RouteTrafficResponse.parse(await r1.json());
    expect(b1.liveAvailable).toBe(false);
    expect(b1.warning).toContain('尚未設定 TDX 金鑰');
    expect(b1.segments.every((s) => s.status === 'no_data')).toBe(true);

    const hErr = buildTdxHarness({
      routes: [zhongxiaoRoute()],
      county: '臺北市',
      data: { failPathPrefix: '/v2/Road/Traffic/' },
    });
    const e2 = await hostWithEvent(hErr, { routeId: 'taipei-zhongxiao' });
    const r2 = await hErr.app.request(`${API.eventTraffic(e2.event.id)}?t=${e2.links.spectatorToken}`);
    expect(r2.status).toBe(200);
    const b2 = RouteTrafficResponse.parse(await r2.json());
    expect(b2.liveAvailable).toBe(false);
    expect(b2.warning).toContain('即時車流暫時無法取得');
    expect(b2.sources.find((s) => s.source === 'tdx')?.state).toBe('error');
  });

  it('車手 WebSocket 連線也會觸發輪詢，移除車手後立即停止', async () => {
    const h = buildTdxHarness({
      routes: [zhongxiaoRoute()],
      county: '臺北市',
      data: {
        citySections: { Taipei: [{ SectionID: 'SEC-R', RoadName: '忠孝東路', RoadClass: 6 }] },
        cityShapes: { Taipei: [{ SectionID: 'SEC-R', Geometry: 'LINESTRING(121.5230 25.0445, 121.5430 25.0415)' }] },
        cityLive: { Taipei: [{ SectionID: 'SEC-R', TravelSpeed: 55, CongestionLevel: 1 }] },
      },
    });
    const { event, links } = await hostWithEvent(h, { routeId: 'taipei-zhongxiao' });
    const { data: joined } = await joinRider(h.app, event.id, links.riderInviteToken);

    const received: ServerMessage[] = [];
    const unsub = h.services.room.subscribe(event.id, {
      role: 'rider',
      riderId: joined.rider.id,
      send: (m) => received.push(m),
      close: () => {},
    });
    expect(h.services.trafficPoller.isPolling(event.id)).toBe(true);
    const polled = await h.services.trafficPoller.pollOnce(event.id);
    expect(polled?.liveAvailable).toBe(true);
    expect(received.some((m) => m.type === 'traffic')).toBe(true);

    unsub();
    expect(h.services.trafficPoller.isPolling(event.id)).toBe(false);
  });
});
