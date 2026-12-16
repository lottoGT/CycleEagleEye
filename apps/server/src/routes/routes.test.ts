import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  MAX_ROUTE_FILE_BYTES,
  CompareRoutesResponse,
  routeToGpx,
  type PlanRouteResponse,
  type Route,
  type RouteSummary,
  type LatLng,
} from '@cgel/shared';
import { startHostSession } from '../auth/hostSession.js';
import { openDb } from '../db.js';
import { createBrouterClient, RoutingError, type LegPoint, type LegRouter } from './brouter.js';
import { createRoutesApp } from './index.js';
import { createPlanner } from './planner.js';
import { RouteStore } from './store.js';

async function hostCookie(): Promise<string> {
  const app = new Hono();
  app.get('/login', (c) => {
    startHostSession(c);
    return c.text('ok');
  });
  const res = await app.request('/login');
  return (res.headers.get('set-cookie') ?? '').split(';')[0] as string;
}

/** 假的 BRouter：兩點之間切 10 段直線，海拔隨緯度上升。只用在測試裡驗證流程 */
function fakeLegRouter(opts: { failWhen?: (from: LatLng, to: LatLng) => RoutingError | null } = {}) {
  const calls: string[] = [];
  const router: LegRouter = async (from, to) => {
    calls.push(`${from.lat},${from.lng}->${to.lat},${to.lng}`);
    const fail = opts.failWhen?.(from, to);
    if (fail) throw fail;
    const pts: LegPoint[] = [];
    for (let i = 0; i <= 10; i++) {
      const lat = from.lat + ((to.lat - from.lat) * i) / 10;
      const lng = from.lng + ((to.lng - from.lng) * i) / 10;
      pts.push({ lat, lng, eleM: (lat - 24) * 10_000 });
    }
    return pts;
  };
  return { router, calls };
}

const A = { lat: 24.0, lng: 121.0 };
const B = { lat: 24.01, lng: 121.0 };
const C = { lat: 24.02, lng: 121.01 };
const D = { lat: 24.03, lng: 121.01 };

let cookie: string;
let store: RouteStore;
let fake: ReturnType<typeof fakeLegRouter>;
let app: Hono;

function setup(failWhen?: (from: LatLng, to: LatLng) => RoutingError | null) {
  fake = fakeLegRouter({ failWhen });
  store = new RouteStore(openDb(':memory:'));
  app = createRoutesApp({ planner: createPlanner(fake.router), store: () => store });
}

const json = (body: unknown) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
});

beforeEach(async () => {
  cookie = await hostCookie();
  setup();
});

describe('auth', () => {
  it('requires the host for every route endpoint', async () => {
    for (const [method, path] of [
      ['GET', API.routes],
      ['POST', API.planRoute],
      ['POST', API.compareRoutes],
      ['POST', API.importRoute],
      ['GET', API.route('x')],
      ['DELETE', API.route('x')],
      ['GET', API.exportRoute('x', 'gpx')],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('plan', () => {
  it('plans leg by leg and reuses cached legs', async () => {
    let res = await app.request(API.planRoute, json({ waypoints: [A, B, C] }));
    expect(res.status).toBe(200);
    let plan = (await res.json()) as PlanRouteResponse;
    expect(plan.profile).toBe('fastbike');
    expect(plan.legs.map((l) => l.fresh)).toEqual([true, true]);
    expect(plan.points).toHaveLength(21);
    expect(plan.legs[0]).toMatchObject({ startPoint: 0, endPoint: 10 });
    expect(plan.legs[1]).toMatchObject({ startPoint: 10, endPoint: 20 });
    expect(plan.ascentM).toBeGreaterThan(190);
    expect(plan.maxEleM).toBeCloseTo(200, 0);

    // 加一根圖釘：只算新的一段
    res = await app.request(API.planRoute, json({ waypoints: [A, B, C, D] }));
    plan = (await res.json()) as PlanRouteResponse;
    expect(plan.legs.map((l) => l.fresh)).toEqual([false, false, true]);
    expect(fake.calls).toHaveLength(3);
  });

  it('fails with 422 naming the failed leg and never produces a route', async () => {
    setup((from) =>
      from.lat === B.lat ? new RoutingError('no_route', '兩根圖釘之間沒有連通的道路') : null,
    );
    const res = await app.request(API.planRoute, json({ waypoints: [A, B, C, D] }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; message: string; details: { failedLegs: unknown[] } }; points?: unknown };
    expect(body.error.code).toBe('no_route');
    expect(body.error.message).toContain('第 2 段');
    expect(body.error.details.failedLegs).toEqual([{ index: 1, code: 'no_route', message: '兩根圖釘之間沒有連通的道路' }]);
    expect(body.points).toBeUndefined();

    // 儲存時規劃失敗也不會建立路線
    const save = await app.request(API.routes, json({ name: 'x', waypoints: [A, B, C] }));
    expect(save.status).toBe(422);
    expect(store.list()).toHaveLength(0);
  });

  it('returns 503 when the engine is offline and 504 on timeout', async () => {
    setup(() => new RoutingError('engine_offline', 'offline'));
    let res = await app.request(API.planRoute, json({ waypoints: [A, B] }));
    expect(res.status).toBe(503);
    setup(() => new RoutingError('timeout', 'slow'));
    res = await app.request(API.planRoute, json({ waypoints: [A, B] }));
    expect(res.status).toBe(504);
  });

  it('does not cache failed legs', async () => {
    let fail = true;
    setup(() => (fail ? new RoutingError('engine_offline', 'offline') : null));
    expect((await app.request(API.planRoute, json({ waypoints: [A, B] }))).status).toBe(503);
    fail = false;
    expect((await app.request(API.planRoute, json({ waypoints: [A, B] }))).status).toBe(200);
  });

  it('rejects malformed requests', async () => {
    const res = await app.request(API.planRoute, json({ waypoints: [A] }));
    expect(res.status).toBe(400);
  });
});

describe('brouter client', () => {
  it('reports an offline engine', async () => {
    const leg = createBrouterClient({ baseUrl: 'http://127.0.0.1:9', timeoutMs: 2000 });
    await expect(leg(A, B, 'fastbike')).rejects.toMatchObject({ code: 'engine_offline' });
  });

  it('treats pins more than 300 m from the road as failures', async () => {
    const geo = (coords: number[][]) =>
      new Response(JSON.stringify({ features: [{ geometry: { coordinates: coords } }] }));
    const leg = createBrouterClient({
      fetchImpl: async () => geo([[121.0, 24.0, 10], [121.0, 24.005, 20]]),
    });
    // 終點圖釘在 24.01，道路只到 24.005（約 556 m）
    await expect(leg(A, B, 'fastbike')).rejects.toMatchObject({ code: 'to_not_on_road' });
  });

  it('maps BRouter error text and keeps missing elevation as null', async () => {
    const failing = createBrouterClient({
      fetchImpl: async () => new Response('to-position not mapped in existing datafile', { status: 400 }),
    });
    await expect(failing(A, B, 'fastbike')).rejects.toMatchObject({ code: 'to_not_on_road' });
    const ok = createBrouterClient({
      fetchImpl: async (url) => {
        expect(String(url)).toContain('profile=car-fast');
        return new Response(
          JSON.stringify({ features: [{ geometry: { coordinates: [[121, 24], [121, 24.01, 30]] } }] }),
        );
      },
    });
    const pts = await ok(A, B, 'moto');
    expect(pts.map((p) => p.eleM)).toEqual([null, 30]);
  });
});

describe('storage', () => {
  it('creates, lists, renames, re-plans and deletes', async () => {
    let res = await app.request(API.routes, json({ name: '測試路線', waypoints: [A, B] }));
    expect(res.status).toBe(201);
    const created = (await res.json()) as Route;
    expect(created).toMatchObject({ name: '測試路線', source: 'planned', profile: 'fastbike' });
    expect(created.points.length).toBeGreaterThan(2);

    res = await app.request(API.routes, { headers: { cookie } });
    const list = (await res.json()) as RouteSummary[];
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('points');

    res = await app.request(API.route(created.id), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '新名字', waypoints: [A, B, C] }),
    });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as Route;
    expect(updated.name).toBe('新名字');
    expect(updated.waypoints).toHaveLength(3);
    expect(updated.distanceM).toBeGreaterThan(created.distanceM);
    expect(store.get(created.id)?.waypoints).toHaveLength(3);

    res = await app.request(API.route(created.id), { method: 'DELETE', headers: { cookie } });
    expect(res.status).toBe(204);
    res = await app.request(API.route(created.id), { headers: { cookie } });
    expect(res.status).toBe(404);
  });
});

function upload(name: string, data: string | Uint8Array<ArrayBuffer>, extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set('file', new File([data], name));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return app.request(API.importRoute, { method: 'POST', headers: { cookie }, body: form });
}

const GPX_NO_ELE = `<?xml version="1.0"?><gpx version="1.1"><trk><name>河濱</name><trkseg>
<trkpt lat="25.05" lon="121.50"/><trkpt lat="25.06" lon="121.50"/><trkpt lat="25.07" lon="121.51"/>
</trkseg></trk></gpx>`;

describe('import / export', () => {
  it('imports a GPX without elevation as null elevation', async () => {
    const res = await upload('river.gpx', GPX_NO_ELE);
    expect(res.status).toBe(201);
    const route = (await res.json()) as Route;
    expect(route).toMatchObject({ name: '河濱', source: 'gpx', profile: null, waypoints: [], ascentM: 0 });
    expect(route.points.every((p) => p.eleM === null)).toBe(true);
    expect(route.distanceM).toBeGreaterThan(2000);
  });

  it('rejects files over the size limit with 413', async () => {
    const big = new Uint8Array(MAX_ROUTE_FILE_BYTES + 1);
    const res = await upload('big.gpx', big);
    expect(res.status).toBe(413);
    expect(store.list()).toHaveLength(0);
  });

  it('rejects unknown and broken files', async () => {
    expect((await upload('a.txt', 'hello')).status).toBe(415);
    expect((await upload('a.gpx', '<gpx></gpx>')).status).toBe(422);
    expect((await upload('a.fit', new Uint8Array(20))).status).toBe(422);
  });

  it('only allows renaming imported routes', async () => {
    const route = (await (await upload('river.gpx', GPX_NO_ELE)).json()) as Route;
    const res = await app.request(API.route(route.id), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ waypoints: [A, B] }),
    });
    expect(res.status).toBe(409);
  });

  for (const format of ['gpx', 'tcx', 'fit'] as const) {
    it(`round-trips a planned route through ${format} over HTTP`, async () => {
      const created = (await (await app.request(API.routes, json({ name: '來回', waypoints: [A, B, C] }))).json()) as Route;
      const res = await app.request(API.exportRoute(created.id, format), { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toContain(`.${format}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const imported = (await (await upload(`x.${format}`, bytes)).json()) as Route;
      expect(imported.source).toBe(format);
      expect(imported.points).toHaveLength(created.points.length);
      expect(Math.abs(imported.distanceM - created.distanceM)).toBeLessThanOrEqual(1);
      expect(Math.abs(imported.ascentM - created.ascentM)).toBeLessThanOrEqual(1);
      imported.points.forEach((p, i) => {
        expect(p.lat).toBeCloseTo(created.points[i]!.lat, 5);
        expect(p.eleM).toBeCloseTo(created.points[i]!.eleM!, 0);
      });
    });
  }

  it('uses the name field when given', async () => {
    const gpx = routeToGpx({
      name: 'from file',
      points: [
        { lat: 24, lng: 121, eleM: null, distM: 0, gradePct: 0 },
        { lat: 24.01, lng: 121, eleM: null, distM: 1112, gradePct: 0 },
      ],
      waypoints: [],
      distanceM: 1112,
      ascentM: 0,
      descentM: 0,
      createdAt: 0,
    });
    const route = (await (await upload('a.gpx', gpx, { name: '自訂名稱' })).json()) as Route;
    expect(route.name).toBe('自訂名稱');
  });
});

describe('route markers (KOM / sprint)', () => {
  const mLngAt24 = 111_320 * Math.cos((24 * Math.PI) / 180);

  it('projects distM with 200 m threshold, ignores client distM, and re-projects after re-planning', async () => {
    // A (24.00, 121.00) -> B (24.01, 121.00)：正北直線約 1112 m
    const created = (await (await app.request(API.routes, json({ name: '站點測試', waypoints: [A, B] }))).json()) as Route;
    expect(created.markers).toBeUndefined();

    const putMarkers = await app.request(API.route(created.id), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        markers: [
          // 離路線約 150 m（<= 200 m）：應投影到約一半里程
          { id: 'm-near', kind: 'kom', name: '大坑 5 號步道口', lat: 24.005, lng: 121 + 150 / mLngAt24, distM: 99_999 },
          // 離路線約 230 m（> 200 m）：distM 應為 null
          { id: 'm-far', kind: 'sprint', name: '偏離衝刺點', lat: 24.005, lng: 121 + 230 / mLngAt24, distM: 123 },
          // 在 C 點（24.02, 121.01），目前路線只到 B，離路線 > 1 km：先為 null，延伸到 C 後變有里程
          { id: 'm-at-c', kind: 'kom', name: '', lat: C.lat, lng: C.lng },
        ],
      }),
    });
    expect(putMarkers.status).toBe(200);
    const withMarkers = (await putMarkers.json()) as Route;
    expect(withMarkers.markers).toHaveLength(3);
    const near = withMarkers.markers!.find((m) => m.id === 'm-near')!;
    const far = withMarkers.markers!.find((m) => m.id === 'm-far')!;
    const atC = withMarkers.markers!.find((m) => m.id === 'm-at-c')!;
    expect(near.distM).not.toBeNull();
    expect(near.distM!).toBeGreaterThan(500);
    expect(near.distM!).toBeLessThan(620);
    expect(far.distM).toBeNull();
    expect(atC.distM).toBeNull();

    // GET 讀路線也會重新投影出相同 distM
    const fetched = (await (await app.request(API.route(created.id), { headers: { cookie } })).json()) as Route;
    expect(fetched.markers).toEqual(withMarkers.markers);

    // 重新規劃延伸到 C（不重送 markers）：原本存的經緯度保留，m-at-c 自動重新投影出有效里程
    const replanned = (await (
      await app.request(API.route(created.id), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ waypoints: [A, B, C] }),
      })
    ).json()) as Route;
    expect(replanned.markers).toHaveLength(3);
    const atCAfter = replanned.markers!.find((m) => m.id === 'm-at-c')!;
    expect(atCAfter.distM).not.toBeNull();
    expect(atCAfter.distM!).toBeCloseTo(replanned.distanceM, 0);
  });

  it('replaces the whole marker set, enforces max 10 limit, and allows editing markers on imported routes', async () => {
    const imported = (await (await upload('river.gpx', GPX_NO_ELE)).json()) as Route;

    // 匯入路線可設定 markers（最大 10 個）
    const tenMarkers = Array.from({ length: 10 }, (_, i) => ({
      id: `mk-${i + 1}`,
      kind: i % 2 === 0 ? ('kom' as const) : ('sprint' as const),
      name: i === 0 ? '河濱終點' : '',
      lat: 25.05 + i * 0.002,
      lng: 121.5,
    }));
    const ok10 = await app.request(API.route(imported.id), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ markers: tenMarkers }),
    });
    expect(ok10.status).toBe(200);
    const after10 = (await ok10.json()) as Route;
    expect(after10.markers).toHaveLength(10);
    expect(after10.markers![0]!.distM).toBe(0);

    // 超過 10 個上限回 400，原資料不變
    const over11 = await app.request(API.route(imported.id), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        markers: [...tenMarkers, { id: 'mk-11', kind: 'sprint', name: '第11個', lat: 25.06, lng: 121.5 }],
      }),
    });
    expect(over11.status).toBe(400);
    expect(store.get(imported.id)?.markers).toHaveLength(10);

    // 整組取代成單一站點，再清空成 []
    const rep1 = (await (
      await app.request(API.route(imported.id), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ markers: [{ id: 'only-1', kind: 'sprint', name: '衝刺線', lat: 25.06, lng: 121.5 }] }),
      })
    ).json()) as Route;
    expect(rep1.markers?.map((m) => m.id)).toEqual(['only-1']);
    expect(rep1.markers![0]!.distM).not.toBeNull();

    const cleared = (await (
      await app.request(API.route(imported.id), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ markers: [] }),
      })
    ).json()) as Route;
    expect(cleared.markers).toEqual([]);
  });
});

describe('compare signal routes', () => {
  it('omits a failed tier and overlapping geometry, preserves missing OSM and saves the selected geometry', async () => {
    const planner = createPlanner(async (from, to, profile) => {
      if (profile === 'fastbike_fewsignals_low') throw new RoutingError('no_route', '無路');
      const offset = profile === 'fastbike_fewsignals_high' ? 0.001 : 0;
      return [from, { lat: (from.lat + to.lat) / 2, lng: from.lng + offset }, to].map(p => ({ ...p, eleM: null }));
    });
    app = createRoutesApp({ planner, store: () => store, readSignals: () => null });
    const res = await app.request(API.compareRoutes, json({ waypoints: [A, B] }));
    expect(res.status).toBe(200);
    const { candidates } = CompareRoutesResponse.parse(await res.json());
    expect(candidates.map((c) => c.plan.profile))
      .toEqual(['fastbike', 'fastbike_fewsignals_high']);
    expect(candidates[1]!.signals).toBeNull();
    expect(candidates[0]!.detourPct).toBe(0);
    expect(candidates[1]!.detourPct).toBeGreaterThan(0);
    expect(candidates[1]!.plan.points[1]!.eleM).toBeNull();
    const saved = await app.request(API.routes, json({ waypoints: [A, B], name: '少燈測試', profile: candidates[1]!.plan.profile }));
    expect(((await saved.json()) as Route).points).toEqual(candidates[1]!.plan.points);
  });
});
