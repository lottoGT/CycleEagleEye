import { describe, expect, it } from 'vitest';
import { API, RouteRoadAlertsResponse, withCumulativeDistance, type Route, type RoutePoint } from '@cgel/shared';
import { staticRoutes } from '../../room/routeProvider.js';
import { hostWithEvent, joinRider, json, loginCookie, setup, T0 } from '../../testing.js';
import { fakeFetch, jsonResponse, puliWuling, type FakeRequest } from '../testing.js';
import { FixedControlsTable, loadFixedControls } from './fixedControls.js';
import { portEvents, portHighwayEvents, portNews, portPoints } from './taichungPort.fixture.js';

const NOW = Date.parse('2026-12-07T10:00:00+08:00');
const OVERPASS_URL = 'https://overpass-test.invalid/api/interpreter';

function makeRoute(id: string, name: string, raw: { lat: number; lng: number }[]): Route {
  const points: RoutePoint[] = withCumulativeDistance(raw).map((p) => ({ ...p, eleM: 500, gradePct: 0 }));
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

/** 台21線 水里 -> 草坪頭 -> 132.3K 和社二號明隧道 -> 夫妻樹 -> 塔塔加 */
function shueiliTatakaRoute(): Route {
  return makeRoute('t21-shueili-tataka', '水里到塔塔加', [
    { lat: 23.814, lng: 120.855 }, // 水里
    { lat: 23.695, lng: 120.858 }, // 信義
    { lat: 23.567, lng: 120.888 }, // 草坪頭 110K
    { lat: 23.513, lng: 120.884 }, // 132.3K 和社二號明隧道
    { lat: 23.495, lng: 120.882 }, // 夫妻樹
    { lat: 23.487, lng: 120.890 }, // 塔塔加 144K
  ]);
}

/** 台北市區路線：台北車站 -> 忠孝東路 -> 南港 */
function taipeiCityRoute(): Route {
  return makeRoute('taipei-zhongxiao', '台北忠孝東西路', [
    { lat: 25.0462, lng: 121.5175 }, // 台北車站附近
    { lat: 25.0457, lng: 121.5196 }, // 忠孝東路一段
    { lat: 25.0417, lng: 121.5439 }, // 忠孝復興
    { lat: 25.0522, lng: 121.6070 }, // 南港
  ]);
}

function overpassResponseFor(opts: { roads?: Array<{ id: number; name?: string; ref?: string; geom: [number, number][] }>; county?: string }) {
  return (req: FakeRequest) => {
    const query = decodeURIComponent(req.body);
    if (query.includes('is_in(')) {
      const idxMatches = [...query.matchAll(/idx="(\d+)"/g)];
      const elements = idxMatches.flatMap((m) => [
        { tags: { idx: m[1]!, al: '4', name: opts.county ?? '臺北市' } },
        { tags: { idx: m[1]!, al: '7', name: '中正區' } },
      ]);
      return jsonResponse(JSON.stringify({ elements }));
    }
    const elements = (opts.roads ?? []).map((r) => ({
      type: 'way',
      id: r.id,
      tags: { highway: r.ref ? 'primary' : 'residential', ...(r.name ? { name: r.name } : {}), ...(r.ref ? { ref: r.ref } : {}) },
      geometry: r.geom.map(([lat, lon]) => ({ lat, lon })),
    }));
    return jsonResponse(JSON.stringify({ elements }));
  };
}

function harness(opts: {
  routes?: Route[];
  tdx?: boolean;
  liveEventHighway?: unknown;
  newsHighway?: unknown;
  liveEventTaipei?: unknown;
  tdxStatus?: number;
  overpass?: (req: FakeRequest) => Response;
  geminiApiKey?: string;
  decisionsHandler?: (req: FakeRequest) => Response | Promise<Response>;
} = {}) {
  const routes = opts.routes ?? [shueiliTatakaRoute(), taipeiCityRoute(), puliWuling()];
  const fake = fakeFetch({
    [OVERPASS_URL]: opts.overpass ?? (() => jsonResponse(JSON.stringify({ elements: [] }))),
    'https://tdx.transportdata.tw/auth/': () => jsonResponse('{"access_token":"tdx-test-tok","expires_in":86400}'),
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/Highway': () =>
      opts.tdxStatus && opts.tdxStatus >= 400
        ? new Response('tdx error', { status: opts.tdxStatus })
        : jsonResponse(JSON.stringify(opts.liveEventHighway ?? { LiveEvents: [] })),
    'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/Live/News/Highway': () =>
      opts.tdxStatus && opts.tdxStatus >= 400
        ? new Response('tdx error', { status: opts.tdxStatus })
        : jsonResponse(JSON.stringify(opts.newsHighway ?? { Newses: [] })),
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/City/Taipei': () =>
      opts.tdxStatus && opts.tdxStatus >= 400
        ? new Response('tdx error', { status: opts.tdxStatus })
        : jsonResponse(JSON.stringify(opts.liveEventTaipei ?? { LiveEvents: [] })),
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/City/NewTaipei': () =>
      opts.tdxStatus && opts.tdxStatus >= 400
        ? new Response('tdx error', { status: opts.tdxStatus })
        : jsonResponse(JSON.stringify({ LiveEvents: [] })),
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/City/Taichung': () =>
      opts.tdxStatus && opts.tdxStatus >= 400
        ? new Response('tdx error', { status: opts.tdxStatus })
        : jsonResponse(JSON.stringify({ LiveEvents: [] })),
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/City/PingtungCounty': () =>
      jsonResponse(JSON.stringify({ LiveEvents: [] })),
    'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/City/ChiayiCounty': () =>
      opts.tdxStatus && opts.tdxStatus >= 400
        ? new Response('tdx error', { status: opts.tdxStatus })
        : jsonResponse(JSON.stringify({ LiveEvents: [] })),
    ...(opts.decisionsHandler
      ? { 'https://generativelanguage.googleapis.com/v1beta/decisions': opts.decisionsHandler }
      : {}),
  });
  const ctx = setup({
    routes: staticRoutes(routes),
    mapData: {
      fetchImpl: fake.fetchImpl,
      overpassEndpoints: [OVERPASS_URL],
      tdx: opts.tdx === false ? null : { clientId: 'test-id', clientSecret: 'test-secret' },
      geminiApiKey: opts.geminiApiKey,
      sleep: async () => undefined,
    },
  });
  ctx.clock.set(NOW);
  return { ...ctx, fake };
}

describe('台中港 32 km 路線', () => {
  const route = { roadNames: ['台17線', '台61線'], counties: ['臺中市'] };

  it('真實台61公告由幾何命中推估 146.5～156K，排除 85～130K 及 175～177K，保留各工項與日期', async () => {
    const h = harness({ liveEventHighway: { LiveEvents: [...portHighwayEvents, ...portHighwayEvents] } });
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts.map((a) => [a.road, a.mileageRange, a.routeKm])).toEqual([
      ['台61', '156K~152K', 13.2],
      ['台61', '156K~152K', 16.8],
      ['台61', '147K~146K+500', 22.7],
      ['台61', '130K+860~163K+508', null],
      ['台61', '130K+860~163K+508', null],
    ]);
    expect(new Set(alerts.map((a) => a.description)).size).toBe(5);
  });

  it('同路推估前後各放寬 3 km，先後順序不影響，可能相關不能擴大範圍或越過 15 km', async () => {
    const nearby = 'POINT(120.566227 24.3664)';
    const h = harness({
      liveEventHighway: { LiveEvents: [
        { EventID: 'before', EventTitle: '台61 143K～144K', Positions: nearby },
        { EventID: 'after', EventTitle: '台61線 151K～150K', Positions: nearby },
        { EventID: 'out', EventTitle: '台61線 150K+001～151K', Positions: nearby },
        { EventID: 'far', EventTitle: '台61線 146K～151K', Positions: 'POINT(120.566227 24.46)' },
        { EventID: 'missing', EventTitle: '台61線 146K～151K' },
        { EventID: 'exact', EventTitle: '施工', Positions: 'POINT(120.566227 24.32148)',
          Location: { FreeExpressHighway: { Road: '臺61', StartKM: '147K' } } },
      ] },
      newsHighway: { Newses: [
        { NewsID: 'local', Title: '台中市台61線 144K～146K 施工' },
        { NewsID: 'outside', Title: '台中市台61線 175K～177K 施工' },
      ] },
    });
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts.map((a) => a.id)).toEqual(['tdx-event-exact', 'tdx-event-after', 'tdx-event-before', 'tdx-news-local']);
  });

  it('同路無精確里程時只用 15 km，過期事件及無里程的精確命中不參與推估', async () => {
    const h = harness({ liveEventHighway: { LiveEvents: [
      { EventID: 'expired', EventTitle: '台61線 147K', Positions: 'POINT(120.566227 24.32148)', ExpireTime: '2026-12-01' },
      { EventID: 'no-km', EventTitle: '台61線施工', Positions: 'POINT(120.566227 24.32148)' },
      { EventID: 'near', EventTitle: '台61線 175K～177K', Positions: 'POINT(120.566227 24.3664)' },
      { EventID: 'far', EventTitle: '台61線 175K～177K', Positions: 'POINT(120.566227 24.46)' },
    ] } });
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts.map((a) => a.id)).toEqual(['tdx-event-no-km', 'tdx-event-near']);
  });

  it('單點事件在折返路線來回命中，保留兩個里程且不畫成一個長區間', async () => {
    const start = { lat: 24.2, lng: 120.5 };
    const outAndBack = makeRoute('fold', '折返', [start, { lat: 24.3, lng: 120.5 }, start]);
    const h = harness({ liveEventHighway: { LiveEvents: [
      { EventID: 'single', EventTitle: '施工', Positions: 'POINT(120.5 24.24)' },
    ] } });
    const data = RouteRoadAlertsResponse.parse(await h.services.mapData.roadAlerts(outAndBack.points, route));
    expect(data.alerts).toMatchObject([{
      routeKm: 4.4, routeEndKm: null,
      routePasses: [{ routeKm: 4.4, routeEndKm: null }, { routeKm: 17.8, routeEndKm: null }],
    }]);
  });

  it('同 ID 同一版保留不同點位，較舊版本的位置不再列入', async () => {
    const ev = { EventID: 'same', EventTitle: '施工', LastUpdateTime: '2026-12-07T08:00:00+08:00' };
    const h = harness({ liveEventHighway: { LiveEvents: [
      { ...ev, Positions: 'POINT(120.5456 24.2718)' },
      { ...ev, Positions: 'POINT(120.5327 24.2418)' },
      { ...ev, Positions: 'POINT(120.518 24.245)', LastUpdateTime: '2026-12-06T08:00:00+08:00' },
    ] } });
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts).toMatchObject([{ routeKm: 13.2, routePasses: [{ routeKm: 13.2 }, { routeKm: 16.8 }] }]);
  });

  it('同路同里程同描述跨 ID 合併，優先取精確位置，保留不同說明', async () => {
    const ev = { EventTitle: '台61線 156K～152K', Description: '路燈汰換', Positions: 'POINT(120.5456 24.2718)' };
    const h = harness({ liveEventHighway: { LiveEvents: [
      { ...ev, EventID: 'possible', Positions: 'POINT(120.566227 24.3664)' },
      { ...ev, EventID: 'b' },
      { ...ev, EventID: 'c' },
      { ...ev, EventID: 'a', EventTitle: '臺61線 152K～156K', Positions: 'POINT(120.5327 24.2418)' },
      { ...ev, EventID: 'other', Description: '路面修補' },
    ] } });
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts).toMatchObject([
      { id: 'tdx-event-a', routeKm: 13.2, routeEndKm: null, routePasses: [{ routeKm: 13.2 }, { routeKm: 16.8 }] },
      { id: 'tdx-event-other', routeKm: 16.8 },
    ]);
  });

  it('只將附近事件及同縣市同路新聞交給 AI，重查時重新比對快取中的原始資料', async () => {
    const titles: string[] = [];
    const h = harness({
      liveEventHighway: { LiveEvents: portEvents },
      newsHighway: { Newses: portNews },
      geminiApiKey: 'test-gemini-key',
      decisionsHandler: (req) => {
        titles.push(JSON.parse(JSON.parse(req.body).input).alert.title);
        const high = { type: 'noul', noul: 1, confidence: 1 };
        return jsonResponse(JSON.stringify({ answers: { on_route: high, relevant: high, affects_cycling: high } }));
      },
    });
    const { roadAlerts } = h.services.mapData;
    const first = await roadAlerts(portPoints, route);
    expect(first.alerts.map((a) => a.id)).toEqual(['tdx-event-on-route', 'tdx-event-near', 'tdx-news-local']);
    expect(titles.sort()).toEqual(first.alerts.map((a) => a.title).sort());
    const highwayCalls = () => h.fake.requests.filter((r) => r.url.includes('/Highway'));
    expect(highwayCalls()).toHaveLength(2);

    // 換成林邊附近路線後，同一批省道資料應只留下屏東的事件與新聞。
    const linbian = makeRoute('linbian', '林邊', [{ lat: 22.43, lng: 120.51 }, { lat: 22.44, lng: 120.51 }]);
    const second = await roadAlerts(linbian.points, { roadNames: ['台17線'], counties: ['屏東縣'] });
    expect(second.alerts.map((a) => a.id)).toEqual(['tdx-event-pingtung', 'tdx-news-far']);
    expect(highwayCalls()).toHaveLength(2);
  });

  it('查不到沿線行政區時，不以重疊的縣市外框推測新聞位置', async () => {
    const h = harness({ newsHighway: { Newses: portNews } });
    const result = await h.services.mapData.roadAlerts(portPoints, { ...route, counties: [] });
    expect(result.routeCounties).toContain('臺中市');
    expect(result.alerts).toEqual([]);
  });

  it('保留 22.7 km 的台61與距路線 5 km 的台17長區間，排除屏東及無座標事件', async () => {
    const h = harness({ liveEventHighway: { LiveEvents: portEvents } });
    expect(portPoints.at(-1)!.distM / 1000).toBeCloseTo(32, 1);
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts).toMatchObject([
      { id: 'tdx-event-on-route', matchConfidence: 'exact', routeKm: 22.7 },
      { id: 'tdx-event-near', matchConfidence: 'possible', routeKm: null },
    ]);
  });

  it('同公路長區間以距路線 15 km 為限，線段實際穿過路線仍算精確命中', async () => {
    const h = harness({
      liveEventHighway: {
        LiveEvents: [
          { EventID: 'inside', EventTitle: '台17線 1K～3K', Geometry: 'POINT(120.566227 24.45)' },
          { EventID: 'outside', EventTitle: '台17線 1K～3K', Geometry: 'POINT(120.566227 24.46)' },
          { EventID: 'cross', EventTitle: '台17線施工', Geometry: 'LINESTRING(120.566227 24.46, 120.566227 24.30)' },
        ],
      },
    });
    const { alerts } = await h.services.mapData.roadAlerts(portPoints, route);
    expect(alerts).toMatchObject([
      { id: 'tdx-event-cross', matchConfidence: 'exact' },
      { id: 'tdx-event-inside', matchConfidence: 'possible' },
    ]);
  });
});

describe('固定管制表 fixedControls.json', () => {
  it('通過 zod schema 並完整收錄報告 B5 六大路段與官方來源', () => {
    const entries = loadFixedControls();
    expect(FixedControlsTable.parse(entries).length).toBeGreaterThanOrEqual(6);
    const roads = entries.map((e) => e.road);
    expect(roads).toEqual(expect.arrayContaining(['台8臨37線', '台8線', '台20臨105線', '台21線', '台18線', '台14甲線']));
    for (const e of entries) {
      expect(e.lastVerified).toBe('2026-12-07');
      expect(e.officialUrl).toMatch(/^https:\/\//);
    }
  });
});

describe('路線道路管制後端 GET /api/routes/:id/road-alerts', () => {
  it('台21線水里到塔塔加路線命中夜間封閉與日間施工，且不誤中台18線或台北市路線', async () => {
    const h = harness({
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.567, 120.888], [23.487, 120.890]] }],
      }),
    });
    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = RouteRoadAlertsResponse.parse(await res.json());

    const night = data.alerts.find((a) => a.id === 'fixed-t21-night-closure');
    expect(night).toBeDefined();
    expect(night).toMatchObject({
      kind: 'fixed',
      road: '台21線',
      source: 'fixed_table',
      lastVerified: '2026-12-07',
      affectsBicycle: true,
      bicycleImpact: 'prohibited',
    });
    expect(night!.schedule).toMatchObject({
      kind: 'daily_window',
      dailyWindows: [{ start: '17:30', end: '07:00' }],
    });
    expect(night!.routeKm).toBeGreaterThan(20);
    expect(night!.officialUrl).toContain('ysnp.gov.tw');

    // 也命中 132K+300 施工，不誤中台18線或台8線
    expect(data.alerts.some((a) => a.id === 'fixed-t21-heshe-construction')).toBe(true);
    expect(data.alerts.some((a) => a.road === '台18線')).toBe(false);
    expect(data.alerts.some((a) => a.road === '台8線')).toBe(false);

    // 南投縣無 TDX 地方事件 API：應附上涵蓋缺口說明與授權標示
    expect(data.coverageNotices.some((n) => n.includes('南投縣'))).toBe(true);
    expect(data.attribution.text).toContain('政府資料開放授權條款第 1 版');
    expect(data.attribution.licenseUrl).toBe('https://data.gov.tw/license');
  });

  it('台北市區路線沒有命中固定管制表，且正確去重並過濾警廣錯置花蓮事件', async () => {
    const h = harness({
      overpass: overpassResponseFor({
        county: '臺北市',
        roads: [
          { id: 10, name: '忠孝東路一段', geom: [[25.0462, 121.5175], [25.0457, 121.5196]] },
          { id: 11, name: '基隆路一段', geom: [[25.0417, 121.5439], [25.0522, 121.6070]] },
        ],
      }),
      liveEventTaipei: {
        LiveEvents: [
          // 重複 EventID（兩筆只留一筆）
          {
            EventID: 'TPE-DUP-001',
            EventTitle: '忠孝東路一段路面銑鋪施工',
            Description: '忠孝東路一段部分車道施工，請慢行',
            EventType: 2,
            EffectiveTime: '2026-12-07T08:00:00+08:00',
            ExpireTime: '2026-12-07T20:00:00+08:00',
            Positions: 'POINT(121.51962 25.045685)',
            Location: { Other: '台北市中正區忠孝東路一段' },
            Source: '臺北市交控中心',
          },
          {
            EventID: 'TPE-DUP-001',
            EventTitle: '忠孝東路一段路面銑鋪施工',
            Description: '忠孝東路一段部分車道施工，請慢行',
            EventType: 2,
            EffectiveTime: '2026-12-07T08:00:00+08:00',
            ExpireTime: '2026-12-07T20:00:00+08:00',
            Positions: 'POINT(121.51962 25.045685)',
            Location: { Other: '台北市中正區忠孝東路一段' },
            Source: '臺北市交控中心',
            LastUpdateTime: '2026-12-07T09:30:00+08:00',
          },
          // 警廣錯置：文字寫花蓮臺九 182.5K~186.5K 新城路段，座標卻放在忠孝東路一段！
          {
            EventID: 'PBR-MISPLACED-1',
            EventTitle: '花蓮臺九182.5K~186.5K新城路段施工',
            Description: '（臺九）花蓮新城路段及馬太鞍溪鋼便橋施工管制',
            EventType: 2,
            ExpireTime: '2026-12-08T18:00:00+08:00',
            Positions: 'POINT(121.51962 25.045685)',
            Location: { Other: '花蓮縣新城鄉' },
            Source: '警廣',
          },
          // 台北的路名含「基隆路」不應被誤當成基隆市錯置而濾掉
          {
            EventID: 'TPE-KEELUNG-RD',
            EventTitle: '基隆路一段管線工程',
            Description: '基隆路一段南往北慢車道施工',
            EventType: 2,
            ExpireTime: '2026-12-08T18:00:00+08:00',
            Positions: 'POINT(121.5439 25.0417)',
            Source: '臺北市交控中心',
          },
          // 距離路線太遠（> 200 m）的市區事件不應列入
          {
            EventID: 'TPE-FAR-001',
            EventTitle: '北投大度路施工',
            Description: '北投區大度路施工',
            EventType: 2,
            ExpireTime: '2026-12-08T18:00:00+08:00',
            Positions: 'POINT(121.4800 25.1200)',
          },
        ],
      },
    });
    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.routeRoadAlerts('taipei-zhongxiao'), { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = RouteRoadAlertsResponse.parse(await res.json());

    // 沒有任何固定管制表項目
    expect(data.alerts.filter((a) => a.kind === 'fixed')).toEqual([]);
    expect(data.liveAvailable).toBe(true);
    expect(data.liveWarning).toBeNull();

    // 應去重並過濾錯置與過遠事件，保留忠孝東路（1 筆）與基隆路一段（1 筆）
    const ids = data.alerts.map((a) => a.id);
    expect(ids).toEqual(['tdx-event-TPE-DUP-001', 'tdx-event-TPE-KEELUNG-RD']);
    expect(data.alerts[0]!.routeKm).toBeCloseTo(0.2, 1);
    expect(data.alerts[0]!.lastVerified).toBeNull();
  });

  it('埔里到武嶺路線命中台14甲高乘載（不影響單車）與雪季（禁行單車），並匹配同公路長區間與 News', async () => {
    const h = harness({
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [
          { id: 20, ref: '14', geom: [[23.9663, 120.9691], [24.0237, 121.1345]] },
          { id: 21, ref: '14甲', geom: [[24.0237, 121.1345], [24.1373, 121.2757]] },
        ],
      }),
      liveEventHighway: {
        LiveEvents: [
          // 單點座標在合歡山大禹嶺端（離武嶺 > 200m），但描述涵蓋台14甲線 18K~41.5K 長區間
          {
            EventID: 'THB-T14A-LONG',
            EventTitle: '台14甲線 18K+000~41K+500 翠峰至大禹嶺結冰預警管制',
            Description: '台14甲線18K~41.5K路面結冰預警性封閉，禁止自行車通行',
            EventType: 4,
            ExpireTime: '2026-12-08T07:00:00+08:00',
            Positions: 'POINT(121.314 24.180)',
            Location: { FreeExpressHighway: { Road: '台14甲線', StartKM: '41K+500', EndKM: '41K+500' } },
          },
        ],
      },
      newsHighway: {
        Newses: [
          {
            NewsID: 'NEWS-T14A-1',
            Title: '台14甲線合歡山雪季管制公告',
            Description: '台14甲線翠峰至大禹嶺路段雪季管制提醒',
            NewsCategory: 1,
            EndTime: '2026-12-31T23:59:59+08:00',
          },
          {
            NewsID: 'NEWS-UNRELATED',
            Title: '台9線蘇花公路施工',
            Description: '台9線160K施工',
            NewsCategory: 4,
            EndTime: '2026-12-31T23:59:59+08:00',
          },
        ],
      },
    });
    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.routeRoadAlerts('puli-wuling'), { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = RouteRoadAlertsResponse.parse(await res.json());

    const hov = data.alerts.find((a) => a.id === 'fixed-t14a-hov');
    const snow = data.alerts.find((a) => a.id === 'fixed-t14a-snow-season');
    expect(hov).toMatchObject({ affectsBicycle: false, bicycleImpact: 'unaffected' });
    expect(snow).toMatchObject({ affectsBicycle: true, bicycleImpact: 'prohibited' });

    // 同一路線不應誤中台8線東段或台21線
    expect(data.alerts.some((a) => a.road === '台8線' || a.road === '台21線')).toBe(false);

    // 長區間事件與台14甲 News 應標為 possible；台9線 News 不應列入
    const longEvent = data.alerts.find((a) => a.id === 'tdx-event-THB-T14A-LONG');
    expect(longEvent).toMatchObject({ matchConfidence: 'possible', routeKm: null, bicycleImpact: 'prohibited' });
    const newsHit = data.alerts.find((a) => a.id === 'tdx-news-NEWS-T14A-1');
    expect(newsHit).toMatchObject({ matchConfidence: 'possible', routeKm: null });
    expect(data.alerts.some((a) => a.id === 'tdx-news-NEWS-UNRELATED')).toBe(false);
  });

  it('TDX 失敗或未設金鑰時誠實標示「即時事件暫時無法取得」，同時保留固定管制表，且快取 12 分鐘', async () => {
    // 1. TDX 失敗 (503)
    const hFail = harness({ tdxStatus: 503 });
    const cFail = await loginCookie(hFail.app);
    const resFail = await hFail.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cFail } });
    expect(resFail.status).toBe(200);
    const bodyFail = RouteRoadAlertsResponse.parse(await resFail.json());
    expect(bodyFail.liveAvailable).toBe(false);
    expect(bodyFail.liveWarning).toContain('即時事件暫時無法取得');
    expect(bodyFail.sources.find((s) => s.source === 'tdx')?.state).toBe('error');
    // 固定管制表照常命中
    expect(bodyFail.alerts.some((a) => a.id === 'fixed-t21-night-closure')).toBe(true);

    // 2. 未設金鑰
    const hNoKey = harness({ tdx: false });
    const cNoKey = await loginCookie(hNoKey.app);
    const resNoKey = await hNoKey.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cNoKey } });
    const bodyNoKey = RouteRoadAlertsResponse.parse(await resNoKey.json());
    expect(bodyNoKey.liveAvailable).toBe(false);
    expect(bodyNoKey.liveWarning).toContain('即時事件暫時無法取得');
    expect(bodyNoKey.sources.find((s) => s.source === 'tdx')?.state).toBe('disabled');

    // 3. 快取驗證（12 分鐘內不重打 TDX）
    const hCache = harness({
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.487, 120.890]] }],
      }),
    });
    const cCache = await loginCookie(hCache.app);
    await hCache.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cCache } });
    const firstTdxCalls = hCache.fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw/api/basic')).length;
    expect(firstTdxCalls).toBe(2); // LiveEvent/Highway + News/Highway（南投無 City API）
    hCache.clock.advance(10 * 60_000);
    await hCache.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cCache } });
    expect(hCache.fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw/api/basic')).length).toBe(firstTdxCalls);
    hCache.clock.advance(3 * 60_000); // 共過 13 分鐘 > 12 分鐘
    await hCache.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cCache } });
    expect(hCache.fake.requests.filter((r) => r.url.includes('tdx.transportdata.tw/api/basic')).length).toBeGreaterThan(firstTdxCalls);
  });

  it('只限主辦人可查詢；無憑證或觀戰者回 401；不存在路線回 404；支援草稿路線查詢', async () => {
    const h = harness();
    const { links, cookie } = await hostWithEvent(h, { routeId: 't21-shueili-tataka' });

    expect((await h.app.request(API.routeRoadAlerts('t21-shueili-tataka'))).status).toBe(401);
    expect((await h.app.request(`${API.routeRoadAlerts('t21-shueili-tataka')}?t=${links.spectatorToken}`)).status).toBe(401);
    expect((await h.app.request(API.draftRoadAlerts, json({ points: [{ lat: 23.567, lng: 120.888 }, { lat: 23.487, lng: 120.89 }] }))).status).toBe(401);

    expect((await h.app.request(API.routeRoadAlerts('no-such-route'), { headers: { cookie } })).status).toBe(404);

    const draftRes = await h.app.request(
      API.draftRoadAlerts,
      json({ points: [{ lat: 23.567, lng: 120.888 }, { lat: 23.487, lng: 120.89 }] }, { cookie }),
    );
    expect(draftRes.status).toBe(200);
    const draftData = RouteRoadAlertsResponse.parse(await draftRes.json());
    expect(draftData.alerts.some((a) => a.id === 'fixed-t21-night-closure')).toBe(true);
  });

  it('部分 TDX 端點失敗時標為 partial 且誠實提示「即時事件暫時無法取得」，同時保留其餘已取得之事件與固定表', async () => {
    const fake = fakeFetch({
      [OVERPASS_URL]: overpassResponseFor({ county: '臺北市', roads: [{ id: 1, name: '忠孝東路一段', geom: [[25.0462, 121.5175], [25.0457, 121.5196]] }] }),
      'https://tdx.transportdata.tw/auth/': () => jsonResponse('{"access_token":"tok","expires_in":86400}'),
      'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/Highway': () =>
        jsonResponse(JSON.stringify({ LiveEvents: [] })),
      'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/Live/News/Highway': () =>
        new Response('news unavailable', { status: 502 }),
      'https://tdx.transportdata.tw/api/basic/v1/Traffic/RoadEvent/LiveEvent/City/Taipei': () =>
        jsonResponse(JSON.stringify({
          LiveEvents: [{
            EventID: 'TPE-POLY-1',
            EventTitle: '忠孝東路施工封閉一車道',
            Description: '施工警示',
            EventType: 2,
            Geometry: 'POLYGON((121.5190 25.0450, 121.5200 25.0450, 121.5200 25.0465, 121.5190 25.0465, 121.5190 25.0450))',
          }],
        })),
    });
    const ctx = setup({
      routes: staticRoutes([taipeiCityRoute()]),
      mapData: {
        fetchImpl: fake.fetchImpl,
        overpassEndpoints: [OVERPASS_URL],
        tdx: { clientId: 'id', clientSecret: 'sec' },
        sleep: async () => undefined,
      },
    });
    ctx.clock.set(NOW);
    const cookie = await loginCookie(ctx.app);
    const res = await ctx.app.request(API.routeRoadAlerts('taipei-zhongxiao'), { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = RouteRoadAlertsResponse.parse(await res.json());
    expect(data.liveAvailable).toBe(false);
    expect(data.liveWarning).toContain('即時事件暫時無法取得');
    expect(data.sources.find((s) => s.source === 'tdx')?.state).toBe('partial');
    expect(data.alerts.some((a) => a.id === 'tdx-event-TPE-POLY-1')).toBe(true);
  });

  it('其餘四大山區固定管制（台8臨37、台8線東段、台20臨105、台18線）皆可依草稿路線命中', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const cases = [
      { id: 'fixed-t8-37-zhongheng', pts: [{ lat: 24.205, lng: 121.008 }, { lat: 24.254, lng: 121.164 }] },
      { id: 'fixed-t8-east', pts: [{ lat: 24.187, lng: 121.341 }, { lat: 24.181, lng: 121.495 }] },
      { id: 'fixed-t20-105-nanheng', pts: [{ lat: 23.266, lng: 120.822 }, { lat: 23.249, lng: 120.985 }] },
      { id: 'fixed-t18-alishan-construction', pts: [{ lat: 23.437, lng: 120.631 }, { lat: 23.486, lng: 120.728 }] },
    ];
    for (const c of cases) {
      const res = await h.app.request(API.draftRoadAlerts, json({ points: c.pts }, { cookie }));
      expect(res.status).toBe(200);
      const data = RouteRoadAlertsResponse.parse(await res.json());
      expect(data.alerts.some((a) => a.id === c.id), `expected ${c.id}`).toBe(true);
    }
  });

  it('有設定 GEMINI_API_KEY 時只判讀即時事件與新聞（固定表不判讀）、不送座標，並保留全部筆數與排序', async () => {
    const decisionInputs: string[] = [];
    const h = harness({
      geminiApiKey: 'test-gemini-key',
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.567, 120.888], [23.487, 120.890]] }],
      }),
      liveEventHighway: {
        LiveEvents: [
          {
            EventID: 'EV-T21-LANDSLIDE',
            EventTitle: '台21線 132K+300 邊坡坍方阻斷通行',
            Description: '雙向封閉搶修中',
            EventType: 6,
            Positions: 'POINT (120.884 23.513)',
            Location: { FreeExpressHighway: { Road: '台21線', StartKM: '132K+300', EndKM: '132K+300' } },
          },
        ],
      },
      newsHighway: {
        Newses: [
          {
            NewsID: 'NEWS-IRRELEVANT',
            Title: '南投縣台21線國道聯絡道出口號誌調整宣導',
            Description: '國道汽車通行宣導與路邊停車規定',
            NewsCategory: 99,
          },
          {
            NewsID: 'NEWS-RELEVANT',
            Title: '台21線 125K–140K 預警性封閉通知',
            Description: '豪雨致台21線信義至塔塔加路段實施預警封閉，自行車禁止進入。',
            NewsCategory: 1,
          },
        ],
      },
      decisionsHandler: (req) => {
        const body = JSON.parse(req.body) as { input: string; questions: Record<string, unknown> };
        decisionInputs.push(body.input);
        const parsedInput = JSON.parse(body.input) as { alert: { type: string; title: string } };
        if (parsedInput.alert.type === 'live_event') {
          return jsonResponse(JSON.stringify({
            answers: {
              on_route: { type: 'noul', noul: 0.94, confidence: 0.94 },
              affects_cycling: { type: 'noul', noul: 0.96, confidence: 0.96 },
            },
          }));
        }
        if (parsedInput.alert.title.includes('預警性封閉')) {
          return jsonResponse(JSON.stringify({
            answers: {
              relevant: { type: 'noul', noul: 0.89, confidence: 0.89 },
              on_route: { type: 'noul', noul: 0.91, confidence: 0.91 },
              affects_cycling: { type: 'noul', noul: 0.93, confidence: 0.93 },
            },
          }));
        }
        return jsonResponse(JSON.stringify({
          answers: {
            relevant: { type: 'noul', noul: 0.12, confidence: 0.88 },
            on_route: { type: 'noul', noul: 0.15, confidence: 0.85 },
            affects_cycling: { type: 'noul', noul: 0.08, confidence: 0.92 },
          },
        }));
      },
    });

    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = RouteRoadAlertsResponse.parse(await res.json());

    // 固定管制表不判讀
    const fixed = data.alerts.find((a) => a.kind === 'fixed');
    expect(fixed).toBeDefined();
    expect(fixed?.aiAssessment).toBeUndefined();

    // 即時事件只有 onRouteProb / affectsCyclingProb（無 relevantProb）
    const liveEv = data.alerts.find((a) => a.id === 'tdx-event-EV-T21-LANDSLIDE');
    expect(liveEv?.aiAssessment).toEqual({
      onRouteProb: 0.94,
      affectsCyclingProb: 0.96,
      model: 'gemini-decision-1',
    });

    // 兩則新聞都有保留（不刪除），低相關排在最後
    const relNews = data.alerts.find((a) => a.id === 'tdx-news-NEWS-RELEVANT');
    const irrelNews = data.alerts.find((a) => a.id === 'tdx-news-NEWS-IRRELEVANT');
    expect(relNews?.aiAssessment).toEqual({
      onRouteProb: 0.91,
      affectsCyclingProb: 0.93,
      relevantProb: 0.89,
      model: 'gemini-decision-1',
    });
    expect(irrelNews?.aiAssessment?.relevantProb).toBe(0.12);
    expect(data.alerts.indexOf(relNews!)).toBeLessThan(data.alerts.indexOf(irrelNews!));

    // 固定表未送 AI（1 筆即時事件 + 2 則新聞 = 3 次呼叫）
    expect(decisionInputs).toHaveLength(3);
    // 不可以送路線座標、車手資料或活動資訊
    for (const raw of decisionInputs) {
      expect(raw).not.toContain('23.814');
      expect(raw).not.toContain('120.855');
      expect(raw).not.toContain('lat');
      expect(raw).not.toContain('lng');
    }
  });

  it('未設 GEMINI_API_KEY 或 Decisions API 失敗時不顯示 aiAssessment，主流程照常成功', async () => {
    const hNoKey = harness({
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.487, 120.890]] }],
      }),
      liveEventHighway: {
        LiveEvents: [
          {
            EventID: 'EV-NO-AI',
            EventTitle: '台21線 132K+300 施工',
            Description: '施工',
            EventType: 2,
            Positions: 'POINT (120.884 23.513)',
          },
        ],
      },
    });
    const cookie1 = await loginCookie(hNoKey.app);
    const res1 = await hNoKey.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cookie1 } });
    expect(res1.status).toBe(200);
    const data1 = RouteRoadAlertsResponse.parse(await res1.json());
    expect(data1.alerts.every((a) => a.aiAssessment == null)).toBe(true);
    expect(hNoKey.fake.requests.some((r) => r.url.includes('generativelanguage.googleapis.com'))).toBe(false);

    // Decisions API 回 500 也不影響 road-alerts
    const hErr = harness({
      geminiApiKey: 'test-gemini-key',
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.487, 120.890]] }],
      }),
      liveEventHighway: {
        LiveEvents: [
          {
            EventID: 'EV-AI-ERR',
            EventTitle: '台21線 132K+300 施工',
            Description: '施工',
            EventType: 2,
            Positions: 'POINT (120.884 23.513)',
          },
        ],
      },
      decisionsHandler: () => new Response('ai down', { status: 500 }),
    });
    const cookie2 = await loginCookie(hErr.app);
    const res2 = await hErr.app.request(API.routeRoadAlerts('t21-shueili-tataka'), { headers: { cookie: cookie2 } });
    expect(res2.status).toBe(200);
    const data2 = RouteRoadAlertsResponse.parse(await res2.json());
    expect(data2.alerts.some((a) => a.id === 'tdx-event-EV-AI-ERR')).toBe(true);
    expect(data2.alerts.every((a) => a.aiAssessment == null)).toBe(true);

    // publicConfig 不可含金鑰
    const cfgRes = await hErr.app.request(API.config);
    const cfgText = await cfgRes.text();
    expect(cfgText).not.toContain('gemini');
    expect(cfgText).not.toContain('test-gemini-key');
  });
});

describe('活動道路管制後端 GET /api/events/:id/road-alerts', () => {
  it('觀戰者 ?t=、車手 Bearer、主辦人 cookie 皆可讀；無憑證或錯誤憑證回 401；不存在活動回 404', async () => {
    const h = harness({
      geminiApiKey: 'test-gemini-key',
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.487, 120.890]] }],
      }),
      liveEventHighway: {
        LiveEvents: [
          {
            EventID: 'EV-EVENT-1',
            EventTitle: '台21線 132K+300 邊坡落石',
            Description: '單線雙向通行',
            EventType: 2,
            Positions: 'POINT (120.884 23.513)',
          },
        ],
      },
      decisionsHandler: () =>
        jsonResponse(
          JSON.stringify({
            answers: {
              on_route: { type: 'noul', noul: 0.92, confidence: 0.92 },
              affects_cycling: { type: 'noul', noul: 0.88, confidence: 0.88 },
            },
          }),
        ),
    });

    const { cookie, event, links } = await hostWithEvent(h, {
      routeId: 't21-shueili-tataka',
      startsAt: NOW,
      endsAt: NOW + 4 * 3600_000,
    });
    const { data: joined } = await joinRider(h.app, event.id, links.riderInviteToken);

    const specRes = await h.app.request(`${API.eventRoadAlerts(event.id)}?t=${links.spectatorToken}`);
    expect(specRes.status).toBe(200);
    const specBody = RouteRoadAlertsResponse.parse(await specRes.json());
    expect(specBody.alerts.some((a) => a.id === 'fixed-t21-night-closure')).toBe(true);
    expect(specBody.alerts.find((a) => a.id === 'tdx-event-EV-EVENT-1')?.aiAssessment).toEqual({
      onRouteProb: 0.92,
      affectsCyclingProb: 0.88,
      model: 'gemini-decision-1',
    });

    const riderRes = await h.app.request(API.eventRoadAlerts(event.id), {
      headers: { authorization: `Bearer ${joined.riderToken}` },
    });
    expect(riderRes.status).toBe(200);
    const riderBody = RouteRoadAlertsResponse.parse(await riderRes.json());
    expect(riderBody.alerts).toHaveLength(specBody.alerts.length);

    const hostRes = await h.app.request(API.eventRoadAlerts(event.id), {
      headers: { cookie },
    });
    expect(hostRes.status).toBe(200);

    // 沒有憑證或憑證錯誤回 401
    expect((await h.app.request(API.eventRoadAlerts(event.id))).status).toBe(401);
    expect((await h.app.request(`${API.eventRoadAlerts(event.id)}?t=invalid-token`)).status).toBe(401);
    expect(
      (await h.app.request(API.eventRoadAlerts(event.id), { headers: { authorization: 'Bearer bad-token' } })).status,
    ).toBe(401);

    // 不存在活動或無路線回 404
    expect((await h.app.request(API.eventRoadAlerts('no-such-event'), { headers: { cookie } })).status).toBe(404);
    const noRouteEvent = await hostWithEvent(h, {
      routeId: null,
      startsAt: NOW,
      endsAt: NOW + 4 * 3600_000,
    });
    expect((await h.app.request(API.eventRoadAlerts(noRouteEvent.event.id), { headers: { cookie } })).status).toBe(404);
  });

  it('多人多次讀取同一活動不會增加 TDX 或 AI 呼叫次數，無 AI 金鑰時不帶 aiAssessment', async () => {
    const h = harness({
      overpass: overpassResponseFor({
        county: '南投縣',
        roads: [{ id: 1, ref: '21', geom: [[23.814, 120.855], [23.487, 120.890]] }],
      }),
      liveEventHighway: {
        LiveEvents: [
          {
            EventID: 'EV-CACHE-1',
            EventTitle: '台21線 132K+300 施工',
            Description: '施工',
            EventType: 2,
            Positions: 'POINT (120.884 23.513)',
          },
        ],
      },
    });
    const { cookie, event, links } = await hostWithEvent(h, {
      routeId: 't21-shueili-tataka',
      startsAt: NOW,
      endsAt: NOW + 4 * 3600_000,
    });
    const { data: joined } = await joinRider(h.app, event.id, links.riderInviteToken);

    const first = await h.app.request(`${API.eventRoadAlerts(event.id)}?t=${links.spectatorToken}`);
    expect(first.status).toBe(200);
    const firstBody = RouteRoadAlertsResponse.parse(await first.json());
    expect(firstBody.alerts.every((a) => a.aiAssessment == null)).toBe(true);

    const tdxCallsAfterFirst = h.fake.requests.filter((r) =>
      r.url.includes('tdx.transportdata.tw/api/basic'),
    ).length;
    expect(tdxCallsAfterFirst).toBe(2); // LiveEvent/Highway + News/Highway

    // 模擬多位觀眾、車手與主辦人重複讀取，不應多打 TDX
    h.clock.advance(5 * 60_000);
    await Promise.all([
      h.app.request(`${API.eventRoadAlerts(event.id)}?t=${links.spectatorToken}`),
      h.app.request(`${API.eventRoadAlerts(event.id)}?t=${links.spectatorToken}`),
      h.app.request(API.eventRoadAlerts(event.id), { headers: { authorization: `Bearer ${joined.riderToken}` } }),
      h.app.request(API.eventRoadAlerts(event.id), { headers: { cookie } }),
    ]);

    const tdxCallsAfterMany = h.fake.requests.filter((r) =>
      r.url.includes('tdx.transportdata.tw/api/basic'),
    ).length;
    expect(tdxCallsAfterMany).toBe(tdxCallsAfterFirst);
  });
});
