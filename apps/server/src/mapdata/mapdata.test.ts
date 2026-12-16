import { describe, expect, it } from 'vitest';
import {
  API,
  NEARBY_CCTV_MAX,
  NearbyCctvResponse,
  RouteCctvResponse,
  RoutePoisResponse,
  RouteWeatherResponse,
  type FavoritePoi,
  type Route,
} from '@cgel/shared';
import { staticRoutes } from '../room/routeProvider.js';
import { hostWithEvent, json, loginCookie, setup } from '../testing.js';
import { fakeFetch, fixture, jsonResponse, puliWuling, TINY_JPEG, type FakeRequest } from './testing.js';

const OVERPASS_A = 'https://overpass-a.test/api/interpreter';
const OVERPASS_B = 'https://overpass-b.test/api/interpreter';
/** CWA 樣本的觀測時間是 2026-11-16 19:00（台北） */
const NOW = Date.parse('2026-11-16T20:00:00+08:00');

/** 在路線第 i 點北邊 dy 公尺放一個 Overpass 節點 */
function nodeNear(route: Route, i: number, dyM: number, id: number, tags: Record<string, string>) {
  const p = route.points[i]!;
  return { type: 'node', id, lat: p.lat + dyM / 111_320, lon: p.lng, tags };
}

function harness(opts: { overpass?: (req: FakeRequest) => Response | Promise<Response>; cwa?: boolean; tdx?: boolean; budgetMs?: number } = {}) {
  const route = puliWuling();
  const overpassBody = JSON.stringify({
    elements: [
      nodeNear(route, 50, 80, 1, { shop: 'convenience', brand: '7-Eleven', name: '7-ELEVEN 測試門市' }),
      nodeNear(route, 1200, -150, 2, { amenity: 'fuel', name: '台灣中油 測試站' }),
      nodeNear(route, 2000, 1500, 3, { shop: 'convenience', name: '太遠的超商' }),
    ],
  });
  let frameStatus = 200;
  const fake = fakeFetch({
    [OVERPASS_A]: opts.overpass ?? (() => jsonResponse(overpassBody)),
    [OVERPASS_B]: () => jsonResponse(overpassBody),
    'https://cctv-maintain.thb.gov.tw/': () => new Response(fixture('thb-cctv.xml')),
    'https://tisvcloud.freeway.gov.tw/': () => new Response(fixture('freeway-cctv.xml')),
    'https://cctv-ss04.thb.gov.tw/': () =>
      frameStatus === 200 ? new Response(TINY_JPEG, { headers: { 'content-type': 'image/jpeg' } }) : new Response('down', { status: frameStatus }),
    'https://api.open-meteo.com/': (req) => {
      // 依請求的位置數回傳同樣多份（時間軸以 NOW 為中心）
      const n = new URL(req.url).searchParams.get('latitude')!.split(',').length;
      const t0 = Math.floor(NOW / 3_600_000) * 3600 - 24 * 3600;
      const hours = 48;
      const time = Array.from({ length: hours }, (_, i) => t0 + i * 3600);
      const one = {
        hourly: {
          time,
          temperature_2m: time.map(() => 12.5),
          wind_speed_10m: time.map(() => 4),
          wind_direction_10m: time.map(() => 270),
          wind_gusts_10m: time.map(() => 9),
          precipitation: time.map(() => 0.4),
          precipitation_probability: time.map(() => 35),
        },
      };
      return jsonResponse(JSON.stringify(n === 1 ? one : Array.from({ length: n }, () => one)));
    },
    'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0001-001': () => jsonResponse(fixture('cwa-O-A0001-001.json')),
    'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0003-001': () => jsonResponse(fixture('cwa-O-A0003-001.json')),
    'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001': () => jsonResponse(fixture('cwa-O-A0002-001.json')),
    'https://tdx.transportdata.tw/auth/': () => jsonResponse('{"access_token":"tdx-token","expires_in":86400}'),
  });
  const ctx = setup({
    routes: staticRoutes([route]),
    mapData: {
      fetchImpl: fake.fetchImpl,
      overpassEndpoints: [OVERPASS_A, OVERPASS_B],
      cwaApiKey: opts.cwa ? 'cwa-test-key' : '',
      tdx: opts.tdx ? { clientId: 'id', clientSecret: 'secret' } : null,
      sleep: async () => undefined,
      overpassBudgetMs: opts.budgetMs,
    },
  });
  ctx.clock.set(NOW);
  return { ...ctx, route, fake, setFrameStatus: (s: number) => (frameStatus = s) };
}

async function getJson(app: ReturnType<typeof setup>['app'], path: string, headers: Record<string, string> = {}) {
  const res = await app.request(path, { headers });
  return { res, body: (await res.json()) as unknown };
}

describe('沿線補給點', () => {
  it('Overpass 的店家只留走廊內的，熱門補給點一起帶出，依里程排序', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const fav = (await (
      await h.app.request(API.favoritePois, json({ name: '神山愛玉', lat: h.route.points[800]!.lat, lng: h.route.points[800]!.lng, note: '假日才開' }, { cookie }))
    ).json()) as FavoritePoi;
    const { res, body } = await getJson(h.app, API.routePois('puli-wuling'), { cookie });
    expect(res.status).toBe(200);
    const data = RoutePoisResponse.parse(body);
    expect(data.pois.map((p) => p.name)).toEqual(['7-ELEVEN 測試門市', '神山愛玉', '台灣中油 測試站']);
    expect(data.pois[0]).toMatchObject({ category: 'convenience', brand: '7-ELEVEN', origin: 'osm' });
    expect(data.pois[0]!.offRouteM).toBeCloseTo(80, -1);
    expect(data.pois[1]).toMatchObject({ id: fav.id, category: 'favorite', origin: 'favorite', note: '假日才開' });
    const ds = data.pois.map((p) => p.routeDistM);
    expect([...ds].sort((a, b) => a - b)).toEqual(ds);
    expect(data.sources.find((s) => s.source === 'overpass')).toMatchObject({ state: 'ok', fetchedAt: NOW, error: null });
  });

  it('同一區第二次查詢用快取，不再打 Overpass；請求帶通用的 User-Agent', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    await h.app.request(API.routePois('puli-wuling'), { headers: { cookie } });
    const first = h.fake.requests.filter((r) => r.url === OVERPASS_A).length;
    expect(first).toBeGreaterThan(0);
    // 56 km 的山路約二十幾格，每次請求合併 6 格
    expect(first).toBeLessThanOrEqual(6);
    await h.app.request(API.routePois('puli-wuling'), { headers: { cookie } });
    expect(h.fake.requests.filter((r) => r.url === OVERPASS_A).length).toBe(first);
    expect(h.fake.requests[0]!.headers['user-agent']).toMatch(/^CycleGodEyeLive\//);
  });

  it('第一台滿載就換下一台', async () => {
    const h = harness({ overpass: () => new Response('busy', { status: 502 }) });
    const cookie = await loginCookie(h.app);
    const data = RoutePoisResponse.parse((await getJson(h.app, API.routePois('puli-wuling'), { cookie })).body);
    expect(data.pois.length).toBe(2);
    expect(h.fake.requests.some((r) => r.url === OVERPASS_B)).toBe(true);
  });

  it('Overpass 全部失敗：狀態 error 並附原因、不快取，熱門補給點照樣列出', async () => {
    const h = harness({ overpass: () => new Response('busy', { status: 504 }) });
    const cookie = await loginCookie(h.app);
    // 第二台也失敗
    const ctx = setup({
      routes: staticRoutes([h.route]),
      mapData: {
        fetchImpl: async () => new Response('busy', { status: 504 }),
        overpassEndpoints: [OVERPASS_A, OVERPASS_B],
        sleep: async () => undefined,
      },
    });
    void cookie;
    const c2 = await loginCookie(ctx.app);
    const p = h.route.points[10]!;
    await ctx.app.request(API.favoritePois, json({ name: '水蜜桃冰沙', lat: p.lat, lng: p.lng, note: null }, { cookie: c2 }));
    const data = RoutePoisResponse.parse((await getJson(ctx.app, API.routePois('puli-wuling'), { cookie: c2 })).body);
    expect(data.pois.map((x) => x.name)).toEqual(['水蜜桃冰沙']);
    expect(data.sources[0]).toMatchObject({ source: 'overpass', state: 'error', fetchedAt: null });
    expect(data.sources[0]!.error).toMatch(/Overpass/);
  });

  it('時間預算用完先回部分結果，標成 partial 或 error', async () => {
    const h = harness({ overpass: () => new Promise<Response>(() => undefined), budgetMs: 20 });
    const cookie = await loginCookie(h.app);
    const data = RoutePoisResponse.parse((await getJson(h.app, API.routePois('puli-wuling'), { cookie })).body);
    expect(data.sources[0]!.state).toBe('error');
    expect(data.sources[0]!.error).toMatch(/太慢/);
  });
});

describe('熱門補給點', () => {
  it('只有主辦人可以新增、修改、刪除', async () => {
    const h = harness();
    const body = { name: '羊奶頭茶葉蛋', lat: 24.1, lng: 121.2, note: '' };
    expect((await h.app.request(API.favoritePois, json(body))).status).toBe(401);
    const cookie = await loginCookie(h.app);
    const created = (await (await h.app.request(API.favoritePois, json(body, { cookie }))).json()) as FavoritePoi;
    expect(created).toMatchObject({ name: '羊奶頭茶葉蛋', note: null });
    expect((await h.app.request(API.favoritePoi(created.id), json({ note: '週末早上' }, {}, 'PATCH'))).status).toBe(401);
    const patched = (await (await h.app.request(API.favoritePoi(created.id), json({ note: '週末早上' }, { cookie }, 'PATCH'))).json()) as FavoritePoi;
    expect(patched).toMatchObject({ name: '羊奶頭茶葉蛋', note: '週末早上' });
    const list = (await (await h.app.request(API.favoritePois, { headers: { cookie } })).json()) as FavoritePoi[];
    expect(list).toHaveLength(1);
    expect((await h.app.request(API.favoritePoi(created.id), { method: 'DELETE' })).status).toBe(401);
    expect((await h.app.request(API.favoritePoi(created.id), { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    expect((await h.app.request(API.favoritePoi(created.id), { method: 'DELETE', headers: { cookie } })).status).toBe(404);
  });

  it('名稱不可空白', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.favoritePois, json({ name: '  ', lat: 24, lng: 121, note: null }, { cookie }));
    expect(res.status).toBe(400);
  });
});

describe('沿線 CCTV', () => {
  it('只回走廊內的攝影機，依里程排序，畫面網址經過伺服器且有簽章', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const data = RouteCctvResponse.parse((await getJson(h.app, API.routeCctv('puli-wuling'), { cookie })).body);
    const names = data.cameras.map((c) => c.name);
    // 樣本裡在這條路線上的：霧社（台14）、清境（台14甲 6K）、昆陽、武嶺亭；台62 與國道不在路線上
    expect(names).toContain('合歡山武嶺亭');
    expect(names).toContain('合歡山昆陽停車場');
    expect(names.some((n) => n.includes('快速公路62號'))).toBe(false);
    const ds = data.cameras.map((c) => c.routeDistM);
    expect([...ds].sort((a, b) => a - b)).toEqual(ds);
    for (const c of data.cameras) {
      expect(c.offRouteM).toBeLessThanOrEqual(200);
      expect(c.snapshotUrl).toMatch(new RegExp(`^/api/cctv/${c.id}/snapshot\\?exp=\\d+&sig=[\\w-]+$`));
      expect(c.streamUrl).toMatch(new RegExp(`^/api/cctv/${c.id}/stream\\?exp=\\d+&sig=[\\w-]+$`));
    }
    expect(data.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'thb', state: 'ok' }),
        expect.objectContaining({ source: 'freeway', state: 'ok' }),
        expect.objectContaining({ source: 'tdx', state: 'disabled' }),
      ]),
    );
  });

  it('清單快取一天，不重複下載', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    await h.app.request(API.routeCctv('puli-wuling'), { headers: { cookie } });
    await h.app.request(API.routeCctv('puli-wuling'), { headers: { cookie } });
    expect(h.fake.requests.filter((r) => r.url.startsWith('https://cctv-maintain.thb.gov.tw/')).length).toBe(1);
  });

  it('單張畫面：觀戰者用清單裡的簽章網址拿得到，短時間內只打一次來源站', async () => {
    const h = harness();
    const { event, links } = await hostWithEvent(h, { routeId: 'puli-wuling' });
    const data = RouteCctvResponse.parse((await getJson(h.app, `${API.eventCctv(event.id)}?t=${links.spectatorToken}`)).body);
    const wuling = data.cameras.find((c) => c.name === '合歡山武嶺亭')!;
    const r1 = await h.app.request(wuling.snapshotUrl!);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await r1.arrayBuffer())).toEqual(TINY_JPEG);
    await h.app.request(wuling.snapshotUrl!);
    expect(h.fake.requests.filter((r) => r.url.startsWith('https://cctv-ss04.thb.gov.tw/T14A-31K+500')).length).toBe(1);
    // 過了快取時間再抓一次
    h.clock.advance(5000);
    await h.app.request(wuling.snapshotUrl!);
    expect(h.fake.requests.filter((r) => r.url.startsWith('https://cctv-ss04.thb.gov.tw/T14A-31K+500')).length).toBe(2);
  });

  it('單張畫面：沒有簽章、簽章被改、過期都拒絕', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const data = RouteCctvResponse.parse((await getJson(h.app, API.routeCctv('puli-wuling'), { cookie })).body);
    const url = data.cameras[0]!.snapshotUrl!;
    const id = data.cameras[0]!.id;
    expect((await h.app.request(API.cctvSnapshot(id))).status).toBe(403);
    expect((await h.app.request(url.replace(/sig=.{4}/, 'sig=AAAA'))).status).toBe(403);
    // 別支攝影機的簽章不能拿來用
    const other = data.cameras[1]!;
    expect((await h.app.request(url.replace(id, other.id))).status).toBe(403);
    h.clock.advance(26 * 3600_000);
    expect((await h.app.request(url)).status).toBe(403);
    // 主辦人不用簽章
    h.clock.set(NOW);
    expect((await h.app.request(API.cctvSnapshot(id), { headers: { cookie } })).status).toBe(200);
  });

  it('來源站失敗時回 502，不給假畫面；失敗也短暫快取', async () => {
    const h = harness();
    h.setFrameStatus(503);
    const cookie = await loginCookie(h.app);
    const data = RouteCctvResponse.parse((await getJson(h.app, API.routeCctv('puli-wuling'), { cookie })).body);
    const wuling = data.cameras.find((c) => c.name === '合歡山武嶺亭')!;
    const res = await h.app.request(wuling.snapshotUrl!);
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toMatch(/json/);
    const err = (await res.json()) as { error: { code: string; message: string } };
    expect(err.error.code).toBe('cctv_unavailable');
    expect(err.error.message).toMatch(/目前無法取得畫面/);
    const before = h.fake.requests.length;
    await h.app.request(wuling.snapshotUrl!);
    expect(h.fake.requests.length).toBe(before);
  });

  it('不在清單裡的攝影機 id 不會變成任意網址代理', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    expect((await h.app.request(API.cctvSnapshot('thb-not-a-camera'), { headers: { cookie } })).status).toBe(404);
    expect((await h.app.request('/api/cctv/..%2F..%2Fetc/snapshot', { headers: { cookie } })).status).toBe(404);
  });

  it('有 TDX 金鑰時取 token，token 不會出現在回應裡', async () => {
    const h = harness({ tdx: true });
    const cookie = await loginCookie(h.app);
    const res = await h.app.request(API.routeCctv('puli-wuling'), { headers: { cookie } });
    const text = await res.text();
    expect(text).not.toContain('tdx-token');
    // 這條路線不經過已設定的縣市（台東、彰化），不需要打 TDX
    expect(h.fake.requests.some((r) => r.url.includes('tdx.transportdata.tw'))).toBe(false);
    const draft = await h.app.request(
      API.draftCctv,
      json({ points: [{ lat: 22.75, lng: 121.14 }, { lat: 22.76, lng: 121.15 }] }, { cookie }),
    );
    const body = RouteCctvResponse.parse(await draft.json());
    const auth = h.fake.requests.find((r) => r.url.includes('/api/basic/v2/Road/Traffic/CCTV/City/TaitungCounty'));
    expect(auth?.headers.authorization).toBe('Bearer tdx-token');
    // 假的 TDX 沒有回清單：標成失敗，不影響其他來源
    expect(body.sources.find((s) => s.source === 'tdx')?.state).toBe('error');
  });

  it('附近 CCTV：沒有路線的活動也查得到，依距離排序且有簽章', async () => {
    const h = harness();
    const { event, links } = await hostWithEvent(h, { routeId: null });
    const { res, body } = await getJson(
      h.app,
      `${API.eventCctvNear(event.id)}?lat=24.137219&lng=121.276621&t=${links.spectatorToken}`,
    );
    expect(res.status).toBe(200);
    const data = NearbyCctvResponse.parse(body);
    expect(data.cameras.map((c) => c.name)).toContain('合歡山武嶺亭');
    expect(data.cameras[0]!.distanceM).toBeLessThan(50);
    const ds = data.cameras.map((c) => c.distanceM);
    expect([...ds].sort((a, b) => a - b)).toEqual(ds);
    expect(data.cameras.length).toBeLessThanOrEqual(NEARBY_CCTV_MAX);
    for (const c of data.cameras) {
      expect(c.snapshotUrl).toMatch(new RegExp(`^/api/cctv/${c.id}/snapshot\\?exp=\\d+&sig=[\\w-]+$`));
    }
  });

  it('附近 CCTV：依 radiusM 過濾距離', async () => {
    const h = harness();
    const { event, links } = await hostWithEvent(h, { routeId: null });
    const { res, body } = await getJson(
      h.app,
      `${API.eventCctvNear(event.id)}?lat=24.137219&lng=121.276621&radiusM=10&t=${links.spectatorToken}`,
    );
    expect(res.status).toBe(200);
    const data = NearbyCctvResponse.parse(body);
    for (const c of data.cameras) {
      expect(c.distanceM).toBeLessThanOrEqual(10);
    }
  });

  it('附近 CCTV：參數錯誤回 400', async () => {
    const h = harness();
    const { event, links } = await hostWithEvent(h, { routeId: null });
    const base = API.eventCctvNear(event.id);
    expect((await h.app.request(`${base}?lng=121.276621&t=${links.spectatorToken}`)).status).toBe(400);
    expect((await h.app.request(`${base}?lat=999&lng=121.276621&t=${links.spectatorToken}`)).status).toBe(400);
    expect((await h.app.request(`${base}?lat=24.137219&lng=121.276621&radiusM=0&t=${links.spectatorToken}`)).status).toBe(400);
    expect((await h.app.request(`${base}?lat=24.137219&lng=121.276621&radiusM=20000&t=${links.spectatorToken}`)).status).toBe(400);
  });

  it('附近 CCTV：需要活動憑證，主辦人 cookie 也可存取', async () => {
    const h = harness();
    const { event, cookie } = await hostWithEvent(h, { routeId: null });
    const qs = `${API.eventCctvNear(event.id)}?lat=24.137219&lng=121.276621`;
    expect((await h.app.request(qs)).status).toBe(401);
    expect((await h.app.request(`${qs}&t=wrong`)).status).toBe(401);
    expect((await h.app.request(qs, { headers: { cookie } })).status).toBe(200);
  });

  it('附近 CCTV：不存在的活動回 404', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    expect(
      (await h.app.request(`${API.eventCctvNear('no-such-event')}?lat=24.137219&lng=121.276621`, { headers: { cookie } })).status,
    ).toBe(404);
  });
});

describe('沿線天氣', () => {
  it('預報沿線每 5 km 一點，標出出發時間；沒有 CWA 金鑰時觀測標成 disabled', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const data = RouteWeatherResponse.parse((await getJson(h.app, `${API.routeWeather('puli-wuling')}?at=${NOW}`, { cookie })).body);
    expect(data.departAt).toBe(NOW);
    const forecast = data.samples.filter((s) => s.kind === 'forecast');
    expect(forecast.length).toBeGreaterThanOrEqual(12);
    expect(forecast[0]).toMatchObject({ provider: 'open-meteo', windSpeedMps: 4, windFromDeg: 270, precipProbabilityPct: 35, offRouteM: 0 });
    // 抵達時間隨里程往後
    expect(forecast.at(-1)!.time).toBeGreaterThan(forecast[0]!.time);
    expect(data.sources).toEqual([
      expect.objectContaining({ source: 'open-meteo', state: 'ok' }),
      { source: 'cwa', state: 'disabled', fetchedAt: null, error: null },
    ]);
    // 只發一次 Open-Meteo 請求（多個位置合併）
    expect(h.fake.requests.filter((r) => r.url.startsWith('https://api.open-meteo.com/')).length).toBe(1);
  });

  it('出發時間超出預報範圍：沒有預報樣本，說明原因', async () => {
    const h = harness();
    const cookie = await loginCookie(h.app);
    const data = RouteWeatherResponse.parse(
      (await getJson(h.app, `${API.routeWeather('puli-wuling')}?at=${NOW + 30 * 86_400_000}`, { cookie })).body,
    );
    expect(data.samples.filter((s) => s.kind === 'forecast')).toEqual([]);
    expect(data.sources[0]).toMatchObject({ source: 'open-meteo', state: 'error' });
    expect(data.sources[0]!.error).toMatch(/預報範圍/);
  });

  it('有 CWA 金鑰時加上路線附近測站的觀測；金鑰放標頭，不出現在網址', async () => {
    const h = harness({ cwa: true });
    const cookie = await loginCookie(h.app);
    const data = RouteWeatherResponse.parse((await getJson(h.app, API.routeWeather('puli-wuling'), { cookie })).body);
    const obs = data.samples.filter((s) => s.kind === 'observation');
    const names = obs.map((s) => s.stationName);
    expect(names).toEqual(expect.arrayContaining(['合歡山', '昆陽', '埔里']));
    // 崇德在花蓮海邊，離路線很遠
    expect(names).not.toContain('崇德');
    // 大禹嶺全部缺值（-99），不列
    expect(names).not.toContain('大禹嶺');
    const kunyang = obs.find((s) => s.stationName === '昆陽')!;
    expect(kunyang).toMatchObject({ provider: 'cwa', time: Date.parse('2026-11-16T19:00:00+08:00') });
    expect(kunyang.offRouteM).toBeLessThan(5000);
    const cwaReqs = h.fake.requests.filter((r) => r.url.includes('opendata.cwa.gov.tw'));
    expect(cwaReqs).toHaveLength(3);
    for (const r of cwaReqs) {
      expect(r.url).not.toContain('cwa-test-key');
      expect(r.headers.authorization).toBe('cwa-test-key');
    }
    expect(JSON.stringify(data)).not.toContain('cwa-test-key');
  });

  it('測站觀測太舊就不列', async () => {
    const h = harness({ cwa: true });
    h.clock.set(NOW + 5 * 3600_000);
    const cookie = await loginCookie(h.app);
    const data = RouteWeatherResponse.parse((await getJson(h.app, API.routeWeather('puli-wuling'), { cookie })).body);
    expect(data.samples.filter((s) => s.kind === 'observation')).toEqual([]);
  });
});

describe('活動範圍的端點', () => {
  it('觀戰者、車手、主辦人都可以讀；沒有憑證 401', async () => {
    const h = harness();
    const { event, links, cookie } = await hostWithEvent(h, { routeId: 'puli-wuling', startsAt: NOW + 3600_000, endsAt: NOW + 6 * 3600_000 });
    for (const path of [API.eventPois(event.id), API.eventCctv(event.id), API.eventWeather(event.id)]) {
      expect((await h.app.request(path)).status).toBe(401);
      expect((await h.app.request(`${path}?t=wrong`)).status).toBe(401);
      expect((await h.app.request(`${path}?t=${links.spectatorToken}`)).status).toBe(200);
      expect((await h.app.request(path, { headers: { cookie } })).status).toBe(200);
    }
    const join = await h.app.request(
      API.joinEvent(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Luo', avatarId: 'wolf_68', acceptedRules: true }),
    );
    const { riderToken } = (await join.json()) as { riderToken: string };
    expect((await h.app.request(API.eventPois(event.id), { headers: { authorization: `Bearer ${riderToken}` } })).status).toBe(200);
    // 天氣以活動開始時間為出發時間
    const w = RouteWeatherResponse.parse(
      (await getJson(h.app, `${API.eventWeather(event.id)}?t=${links.spectatorToken}`)).body,
    );
    expect(w.departAt).toBe(NOW + 3600_000);
  });

  it('路線 API 本身仍只給主辦人', async () => {
    const h = harness();
    const { links } = await hostWithEvent(h, { routeId: 'puli-wuling' });
    expect((await h.app.request(`${API.routePois('puli-wuling')}?t=${links.spectatorToken}`)).status).toBe(401);
    expect((await h.app.request(API.draftPois, json({ points: [{ lat: 24, lng: 121 }, { lat: 24.1, lng: 121 }] }))).status).toBe(401);
  });

  it('活動沒有路線回 404', async () => {
    const h = harness();
    const { event, links } = await hostWithEvent(h, { routeId: null });
    const res = await h.app.request(`${API.eventPois(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(404);
  });
});
