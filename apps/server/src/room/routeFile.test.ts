import { describe, expect, it } from 'vitest';
import {
  API,
  decodeFit,
  FIT_COURSE_POINT_TYPE,
  fitCrc,
  parseGpx,
  parseGpxWaypoints,
  ROUTE_FILE_MAX_COURSE_POINTS,
  ROUTE_FILE_MIME,
  type Poi,
  type PoiCategory,
} from '@cgel/shared';
import { createApp } from '../app.js';
import { openDb } from '../db.js';
import { fakeFetch, jsonResponse } from '../mapdata/testing.js';
import { createServices } from '../services.js';
import { eastboundRoute, hostWithEvent, joinRider, json, makeClock, offset, PASSCODE, setup } from '../testing.js';
import { staticRoutes } from './routeProvider.js';
import { COURSE_POINT_MIN_GAP_M, formatCoursePointName, selectCoursePointPois } from './routeFile.js';

function makePoi(id: string, category: PoiCategory, routeDistM: number, overrides: Partial<Poi> = {}): Poi {
  return {
    id,
    category,
    name: `${category}-${id}`,
    brand: null,
    lat: 25.03,
    lng: 121.56,
    routeDistM,
    offRouteM: 10,
    origin: category === 'favorite' ? 'favorite' : 'osm',
    note: null,
    ...overrides,
  };
}

/** 簡單嚴格的 XML 標籤平衡驗證（不含外部相依） */
function assertWellFormedXml(xml: string): void {
  expect(xml.startsWith('<?xml ')).toBe(true);
  const body = xml.replace(/^<\?xml[^?]*\?>/, '');
  const tagRe = /<\/?([a-zA-Z_][\w:.-]*)(?:\s+[^<>]*?)?\s*(\/?)>/g;
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(body)) !== null) {
    const full = m[0]!;
    const name = m[1]!;
    const selfClosing = m[2] === '/';
    if (full.startsWith('</')) {
      const top = stack.pop();
      expect(top, `mismatched closing tag </${name}>`).toBe(name);
    } else if (!selfClosing) {
      stack.push(name);
    }
  }
  expect(stack).toEqual([]);
}

describe('formatCoursePointName', () => {
  it('normalizes 7-ELEVEN prefix to 7-11 and falls back to category label when name is blank', () => {
    expect(formatCoursePointName({ category: 'convenience', name: '7-ELEVEN 風櫃嘴門市' })).toBe('7-11 風櫃嘴門市');
    expect(formatCoursePointName({ category: 'convenience', name: '全家 劍潭店' })).toBe('全家 劍潭店');
    expect(formatCoursePointName({ category: 'toilet', name: '   ' })).toBe('廁所');
    expect(formatCoursePointName({ category: 'fuel', name: '' })).toBe('加油站');
    expect(formatCoursePointName({ category: 'water', name: '' })).toBe('飲水');
    expect(formatCoursePointName({ category: 'bike_shop', name: '' })).toBe('單車店');
    expect(formatCoursePointName({ category: 'police', name: '' })).toBe('警察局');
    expect(formatCoursePointName({ category: 'train_station', name: '' })).toBe('火車站');
    expect(formatCoursePointName({ category: 'favorite', name: '' })).toBe('補給點');
  });
});

describe('selectCoursePointPois', () => {
  it('keeps all POIs sorted by routeDistM when count is within limit', () => {
    const pois = [makePoi('b', 'toilet', 3000), makePoi('a', 'convenience', 500), makePoi('c', 'water', 1500)];
    const out = selectCoursePointPois(pois, 10);
    expect(out.map((p) => p.id)).toEqual(['a', 'c', 'b']);
  });

  it('prioritizes favorite POIs and caps at maxCount', () => {
    const favs = Array.from({ length: 4 }, (_, i) => makePoi(`fav-${i}`, 'favorite', (i + 1) * 1000));
    const stores = Array.from({ length: 10 }, (_, i) => makePoi(`s-${i}`, 'convenience', i * 3000));
    const out = selectCoursePointPois([...stores, ...favs], 6);
    expect(out).toHaveLength(6);
    for (const f of favs) {
      expect(out.some((p) => p.id === f.id)).toBe(true);
    }
    // 超過上限且全部是 favorite 時也不超過 maxCount
    const favOnly = selectCoursePointPois(favs, 2);
    expect(favOnly).toHaveLength(2);
    expect(favOnly.every((p) => p.category === 'favorite')).toBe(true);
  });

  it('picks round-robin by category and enforces >= 2 km spacing within the same category', () => {
    const pois: Poi[] = [
      // convenience：0m、400m、900m 擠在一起，後面 2500m、5000m 符合 2km 間距
      makePoi('c0', 'convenience', 0),
      makePoi('c1', 'convenience', 400),
      makePoi('c2', 'convenience', 900),
      makePoi('c3', 'convenience', 2500),
      makePoi('c4', 'convenience', 5000),
      // toilet：100m、600m 擠在一起，2600m 符合 2km 間距
      makePoi('t0', 'toilet', 100),
      makePoi('t1', 'toilet', 600),
      makePoi('t2', 'toilet', 2600),
      // water：200m、3000m
      makePoi('w0', 'water', 200),
      makePoi('w1', 'water', 3000),
    ];
    const out = selectCoursePointPois(pois, 6, COURSE_POINT_MIN_GAP_M);
    expect(out).toHaveLength(6);

    // 確認各分類都有被輪流挑到（每類各 2 點）
    const byCat = new Map<PoiCategory, Poi[]>();
    for (const p of out) {
      const list = byCat.get(p.category) ?? [];
      list.push(p);
      byCat.set(p.category, list);
    }
    expect(byCat.get('convenience')?.map((p) => p.id)).toEqual(['c0', 'c3']);
    expect(byCat.get('toilet')?.map((p) => p.id)).toEqual(['t0', 't2']);
    expect(byCat.get('water')?.map((p) => p.id)).toEqual(['w0', 'w1']);

    // 同一分類兩點之間至少隔 2 km
    for (const list of byCat.values()) {
      for (let i = 1; i < list.length; i++) {
        expect(list[i]!.routeDistM - list[i - 1]!.routeDistM).toBeGreaterThanOrEqual(COURSE_POINT_MIN_GAP_M);
      }
    }
    // 結果依里程排序
    for (let i = 1; i < out.length; i++) {
      expect(out[i]!.routeDistM).toBeGreaterThanOrEqual(out[i - 1]!.routeDistM);
    }
  });

  it('relaxes spacing when 2 km gap cannot fill maxCount', () => {
    // 6 個超商全在 1 km 內，限制挑 4 個：先挑 0m，放寬到 500m 挑 600m，再放寬補滿到 4 個
    const pois = [0, 200, 400, 600, 800, 1000].map((d, i) => makePoi(`c${i}`, 'convenience', d));
    const out = selectCoursePointPois(pois, 4, COURSE_POINT_MIN_GAP_M);
    expect(out).toHaveLength(4);
    expect(out[0]!.routeDistM).toBe(0);
  });

  it('enforces ROUTE_FILE_MAX_COURSE_POINTS when given > 100 POIs', () => {
    const pois: Poi[] = Array.from({ length: 160 }, (_, i) =>
      makePoi(`p-${i}`, i % 2 === 0 ? 'convenience' : 'toilet', i * 300),
    );
    const out = selectCoursePointPois(pois);
    expect(out).toHaveLength(ROUTE_FILE_MAX_COURSE_POINTS);
  });
});

describe('GET API.eventRouteFile', () => {
  it('allows rider Bearer, spectator ?t=, and host cookie; rejects invalid credentials with 401 and missing route with 404', async () => {
    const fake = fakeFetch({
      'https://overpass-api.de/': () => jsonResponse(JSON.stringify({ elements: [] })),
    });
    const clock = makeClock();
    const services = createServices({
      db: openDb(':memory:'),
      clock: clock.now,
      routes: staticRoutes([eastboundRoute()]),
      adminPasscode: PASSCODE,
      minBroadcastIntervalMs: 0,
      mapData: { fetchImpl: fake.fetchImpl, sleep: async () => {} },
    });
    const app = createApp(services);
    const host = await hostWithEvent({ clock, services, app });
    const rider = await joinRider(app, host.event.id, host.links.riderInviteToken, { name: 'Alice' });
    const other = await hostWithEvent({ clock, services, app }, { title: '另一場活動' });
    const otherRider = await joinRider(app, other.event.id, other.links.riderInviteToken, { name: 'Bob' });

    // 錯誤或缺少憑證 → 401
    expect((await app.request(API.eventRouteFile(host.event.id, 'gpx'))).status).toBe(401);
    expect((await app.request(API.eventRouteFile(host.event.id, 'fit'), { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await app.request(`${API.eventRouteFile(host.event.id, 'gpx')}?t=wrong`)).status).toBe(401);
    expect(
      (await app.request(API.eventRouteFile(host.event.id, 'fit'), {
        headers: { authorization: `Bearer ${otherRider.data.riderToken}` },
      })).status,
    ).toBe(401);

    // 不存在的活動 → 404
    expect(
      (await app.request(API.eventRouteFile('no-such-event', 'gpx'), { headers: { cookie: host.cookie } })).status,
    ).toBe(404);

    // 沒有路線的活動 → 404
    const noRouteEvent = await hostWithEvent({ clock, services, app }, { routeId: null });
    expect(
      (await app.request(API.eventRouteFile(noRouteEvent.event.id, 'fit'), { headers: { cookie: noRouteEvent.cookie } })).status,
    ).toBe(404);

    // 三種憑證都能下載，且快取為空時不打外部服務、回 X-Cgel-Pois: none
    for (const [label, init, query] of [
      ['rider', { headers: { authorization: `Bearer ${rider.data.riderToken}` } }, ''],
      ['spectator', {}, `?t=${host.links.spectatorToken}`],
      ['host', { headers: { cookie: host.cookie } }, ''],
    ] as const) {
      const gpxRes = await app.request(API.eventRouteFile(host.event.id, 'gpx') + query, init);
      expect(gpxRes.status, `${label} gpx`).toBe(200);
      expect(gpxRes.headers.get('content-type')).toContain(ROUTE_FILE_MIME.gpx);
      expect(gpxRes.headers.get('content-disposition')).toContain(encodeURIComponent('週日陽明山.gpx'));
      expect(gpxRes.headers.get('x-cgel-pois')).toBe('none');
      const gpxText = await gpxRes.text();
      assertWellFormedXml(gpxText);
      expect(parseGpx(gpxText).points.length).toBe(11);

      const fitRes = await app.request(API.eventRouteFile(host.event.id, 'fit') + query, init);
      expect(fitRes.status, `${label} fit`).toBe(200);
      expect(fitRes.headers.get('content-type')).toContain(ROUTE_FILE_MIME.fit);
      expect(fitRes.headers.get('content-disposition')).toContain(encodeURIComponent('週日陽明山.fit'));
      expect(fitRes.headers.get('x-cgel-pois')).toBe('none');
      const fitBytes = new Uint8Array(await fitRes.arrayBuffer());
      expect(fitCrc(fitBytes)).toBe(0);
      expect(decodeFit(fitBytes).points.length).toBe(11);
    }

    // 確認完全沒有打 Overpass
    expect(fake.requests).toHaveLength(0);
  });

  it('embeds cached POIs (Overpass + favorites) into GPX <wpt> and FIT course_point without extra external requests', async () => {
    const p1 = offset(1000, 20);
    const p2 = offset(2000, -15);
    const p3 = offset(3000, 10);
    const p4 = offset(3500, 5);
    const p5 = offset(4000, -10);
    const p6 = offset(4200, 15);
    const p7 = offset(4500, 0);

    const overpassPayload = JSON.stringify({
      elements: [
        { type: 'node', id: 101, lat: p1.lat, lon: p1.lng, tags: { shop: 'convenience', brand: '7-ELEVEN', branch: '風櫃嘴', opening_hours: '24/7' } },
        { type: 'node', id: 102, lat: p2.lat, lon: p2.lng, tags: { amenity: 'toilets' } },
        { type: 'node', id: 103, lat: p3.lat, lon: p3.lng, tags: { amenity: 'drinking_water', name: '涼亭飲水機' } },
        { type: 'node', id: 104, lat: p4.lat, lon: p4.lng, tags: { amenity: 'fuel', brand: '中油', name: '中油士林站' } },
        { type: 'node', id: 105, lat: p5.lat, lon: p5.lng, tags: { shop: 'bicycle', name: '阿明單車' } },
        { type: 'node', id: 106, lat: p6.lat, lon: p6.lng, tags: { railway: 'station', name: '松山車站' } },
        { type: 'node', id: 107, lat: p7.lat, lon: p7.lng, tags: { amenity: 'police', name: '坪林派出所' } },
      ],
    });

    const fake = fakeFetch({
      'https://overpass-api.de/': () => jsonResponse(overpassPayload),
    });
    const clock = makeClock();
    const services = createServices({
      db: openDb(':memory:'),
      clock: clock.now,
      routes: staticRoutes([eastboundRoute()]),
      adminPasscode: PASSCODE,
      minBroadcastIntervalMs: 0,
      mapData: { fetchImpl: fake.fetchImpl, sleep: async () => {} },
    });
    const app = createApp(services);
    const host = await hostWithEvent({ clock, services, app });
    const rider = await joinRider(app, host.event.id, host.links.riderInviteToken, { name: 'RiderOne' });

    // 主辦人新增一個熱門補給點
    const favPos = offset(2500, 0);
    const favRes = await app.request(
      API.favoritePois,
      json({ name: '老街豆花', lat: favPos.lat, lng: favPos.lng, note: '必吃冰豆花' }, { cookie: host.cookie }),
    );
    expect(favRes.status).toBe(201);

    // 先呼叫 API.eventPois 讓快取預熱
    const poisRes = await app.request(API.eventPois(host.event.id), {
      headers: { authorization: `Bearer ${rider.data.riderToken}` },
    });
    expect(poisRes.status).toBe(200);
    const reqsAfterWarm = fake.requests.length;
    expect(reqsAfterWarm).toBeGreaterThan(0);

    // 下載 GPX
    const gpxRes = await app.request(API.eventRouteFile(host.event.id, 'gpx'), {
      headers: { authorization: `Bearer ${rider.data.riderToken}` },
    });
    expect(gpxRes.status).toBe(200);
    expect(gpxRes.headers.get('x-cgel-pois')).toBeNull();
    const gpxXml = await gpxRes.text();
    assertWellFormedXml(gpxXml);
    const wpts = parseGpxWaypoints(gpxXml);
    // 2 個 routeMarks（起點、終點）+ 8 個地點（7 OSM + 1 favorite）
    expect(wpts).toHaveLength(10);
    expect(wpts.some((w) => w.name === '7-11 風櫃嘴門市' && w.type === 'store' && w.desc === '24 小時營業')).toBe(true);
    expect(wpts.some((w) => w.name === '廁所' && w.type === 'toilet')).toBe(true);
    expect(wpts.some((w) => w.name === '老街豆花' && w.type === 'food' && w.desc === '必吃冰豆花')).toBe(true);

    // 下載 FIT
    const fitRes = await app.request(API.eventRouteFile(host.event.id, 'fit'), {
      headers: { authorization: `Bearer ${rider.data.riderToken}` },
    });
    expect(fitRes.status).toBe(200);
    expect(fitRes.headers.get('x-cgel-pois')).toBeNull();
    const fitBytes = new Uint8Array(await fitRes.arrayBuffer());
    expect(fitCrc(fitBytes)).toBe(0);

    const decoded = decodeFit(fitBytes);
    // 2 個 routeMarks（起點、終點）+ 8 個地點
    expect(decoded.coursePoints).toHaveLength(10);
    for (let i = 1; i < decoded.coursePoints.length; i++) {
      expect(decoded.coursePoints[i]!.distM!).toBeGreaterThanOrEqual(decoded.coursePoints[i - 1]!.distM!);
    }

    const byName = new Map(decoded.coursePoints.map((cp) => [cp.name, cp]));
    expect(byName.get('7-11 風櫃嘴門市')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.store });
    expect(byName.get('7-11 風櫃嘴門市')!.distM!).toBeGreaterThan(900);
    expect(byName.get('7-11 風櫃嘴門市')!.distM!).toBeLessThan(1100);
    expect(byName.get('廁所')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.toilet });
    expect(byName.get('老街豆花')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.food });
    expect(byName.get('涼亭飲水機')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.water });
    expect(byName.get('中油士林站')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.generic });
    expect(byName.get('阿明單車')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.service });
    expect(byName.get('松山車站')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.transport });
    expect(byName.get('坪林派出所')).toMatchObject({ type: FIT_COURSE_POINT_TYPE.generic });

    // 下載 GPX 與 FIT 過程沒有多打任何 Overpass 請求
    expect(fake.requests).toHaveLength(reqsAfterWarm);
  });

  it('rejects unsupported formats like .tcx with 404', async () => {
    const ctx = setup();
    const host = await hostWithEvent(ctx);
    const res = await ctx.app.request(`/api/events/${host.event.id}/route.tcx`, {
      headers: { cookie: host.cookie },
    });
    expect(res.status).toBe(404);
  });
});
