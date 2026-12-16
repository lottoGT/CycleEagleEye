import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  API,
  RECAP_RENDER_TOKEN_PARAM,
  RecapScene,
  elevationGainLoss,
  haversineM,
  type ReplayFrame,
  type Route,
  type RoutePoint,
  type WeatherSample,
} from '@cgel/shared';
import { openDb } from '../../db.js';
import { staticRoutes } from '../../room/routeProvider.js';
import { hostWithEvent, joinRider, offset, setup, T0 } from '../../testing.js';
import type { EffortSample } from '../effort.js';
import { LANDMARKS } from './landmarks.js';
import type { SceneOsmFetcher } from './features.js';
import { SCENE_BUDGET_VIDEO_MS, SCENE_OVERPASS_BUDGET_MS, thinRoutePreservingElevation } from './service.js';
import suhuaRoute from '../../../../../packages/shared/src/fixtures/suhua-route.json' with { type: 'json' };
import { encodeEle, encodePng } from './testing.js';

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** 往東 20 km，每 500 m 一點；前 10 km 平，後 10 km 4% 上坡到 410 m */
function longRoute(): Route {
  const points: RoutePoint[] = [];
  let d = 0;
  for (let i = 0; i <= 40; i++) {
    const p = offset(i * 500);
    if (i > 0) d += haversineM(points[i - 1]!, p);
    points.push({ ...p, eleM: i <= 20 ? 10 : 10 + (i - 20) * 20, distM: d, gradePct: i < 20 ? 0 : 4 });
  }
  return { id: 'route-long', name: 'Long', source: 'planned', profile: 'fastbike', waypoints: [], points, distanceM: d, ascentM: 400, descentM: 0, createdAt: T0, updatedAt: T0 };
}

const posAt = (route: Route, distM: number) => {
  const pts = route.points;
  let i = 0;
  while (i < pts.length - 2 && pts[i + 1]!.distM < distM) i++;
  const a = pts[i]!;
  const b = pts[i + 1]!;
  const k = Math.min(1, Math.max(0, (distM - a.distM) / (b.distM - a.distM)));
  return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k };
};

/** phases: [秒, 時速]；每秒一筆樣本，每 5 秒一筆重播 */
function simulate(route: Route, startDist: number, t0: number, phases: [number, number][], powerEstimated = false) {
  const samples: EffortSample[] = [];
  const frames: { t: number; lat: number; lng: number; distM: number }[] = [];
  let d = startDist;
  let t = t0;
  for (const [sec, kph] of phases) {
    for (let i = 0; i < sec; i++) {
      const distM = Math.min(d, route.distanceM);
      // 功率隨秒微幅波動，方便測試抽稀取平均而非單點
      const powerW = kph > 0 ? 190 + (i % 21) : 0;
      samples.push({ t, powerW, powerEstimated, speedKph: kph, routeDistM: distM, riddenM: distM, eleM: null });
      if ((t - t0) % 5000 === 0) frames.push({ t, ...posAt(route, distM), distM });
      d += kph / 3.6;
      t += 1000;
    }
  }
  return { samples, frames };
}

function emptyOsmFetcher(over: Partial<SceneOsmFetcher> = {}): SceneOsmFetcher {
  return {
    nearFeatures: async () => ({ items: [], ok: true, error: null }),
    farFeatures: async () => ({ items: [], ok: true, error: null }),
    coastlines: async () => ({ lines: [], ok: true, error: null }),
    huananRoad: async () => ({ lines: [], ok: true, error: null }),
    tunnels: async () => ({ ways: [], ok: true, error: null }),
    ...over,
  };
}

async function scenario(osmOver: Partial<SceneOsmFetcher> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-scene-'));
  tmp.push(dataDir);
  const route = longRoute();
  const png = encodePng(256, 256, () => encodeEle(500));
  const tileUrls: string[] = [];
  const p2 = posAt(route, 2000);
  const p6 = posAt(route, 6000);
  const p14 = posAt(route, 14_000);
  const t1a = posAt(route, 4200);
  const t1b = posAt(route, 4500);
  const t2a = posAt(route, 15_200);
  const t2b = posAt(route, 15_400);
  const tShortA = posAt(route, 8100);
  const tShortB = posAt(route, 8140);
  const tParA = posAt(route, 9000);
  const tParB = posAt(route, 9500);
  const osmFetcher = emptyOsmFetcher({
    nearFeatures: async () => ({
      items: [
        // 前 2 km 放一家超商在路線南側（往東行進的右側 → sideM > 0）與一棟房在北側（左側 → sideM < 0）
        { id: 'n1', kind: 'convenience_store', lat: p2.lat - 0.0004, lng: p2.lng, name: '街角超商', heightM: null, eleM: null, areaM2: null },
        { id: 'w1', kind: 'house', lat: p2.lat + 0.0005, lng: p2.lng, name: null, heightM: 9.6, eleM: null, areaM2: 240 },
        // 6 km 處放一所國小與一座距離約 400 m 的大型火車站（放寬至 500 m）
        { id: 'w2', kind: 'school', lat: p6.lat - 0.0006, lng: p6.lng, name: '福隆國小', heightM: 10, eleM: null, areaM2: 800 },
        // 教堂與未具名中性宗教場所
        { id: 'n4', kind: 'church', lat: p2.lat + 0.0003, lng: p2.lng, name: '雙連教會', heightM: null, eleM: null, areaM2: null },
        { id: 'n5', kind: 'place_of_worship', lat: p2.lat - 0.0006, lng: p2.lng, name: null, heightM: null, eleM: null, areaM2: null },
        // 紅綠燈（25 m 內納入；90 m 外超過 60 m 排除）
        { id: 'n6', kind: 'traffic_signal', lat: p2.lat + 0.0002, lng: p2.lng, name: null, heightM: null, eleM: null, areaM2: null, maxFromRouteM: 60 },
        { id: 'n7', kind: 'traffic_signal', lat: p2.lat + 0.0008, lng: p2.lng, name: null, heightM: null, eleM: null, areaM2: null, maxFromRouteM: 60 },
        {
          id: 'w3',
          kind: 'train_station',
          lat: p6.lat + 0.0036,
          lng: p6.lng,
          name: '瑞芳車站',
          heightM: 14,
          eleM: null,
          areaM2: 2200,
          maxFromRouteM: 500,
        },
      ],
      ok: true,
      error: null,
    }),
    farFeatures: async () => ({
      items: [{ id: 'n2', kind: 'peak', lat: p14.lat + 0.03, lng: p14.lng, name: '東峰', heightM: null, eleM: 2800, areaM2: null }],
      ok: true,
      error: null,
    }),
    tunnels: async () => ({
      ways: [
        // 刻意亂序，並附一段過短涵洞與一條平行道路隧道
        { name: null, points: [t2a, t2b] },
        { name: '龍洞隧道', points: [t1a, t1b] },
        { name: '短涵洞', points: [tShortA, tShortB] },
        { name: '平行隧道', points: [{ lat: tParA.lat + 0.0003, lng: tParA.lng }, { lat: tParB.lat + 0.0003, lng: tParB.lng }] },
      ],
      ok: true,
      error: null,
    }),
    ...osmOver,
  });
  const ctx = setup({
    db: openDb(':memory:'),
    routes: staticRoutes([route]),
    recap: {
      dataDir,
      terrainFetch: async (url) => (tileUrls.push(url), new Response(new Uint8Array(png), { status: 200 })),
      osmFetcher,
    },
  });
  const host = await hostWithEvent(ctx, { routeId: 'route-long' });
  const eventId = host.event.id;
  const join = async (name: string, shareMetrics: boolean) =>
    (await joinRider(ctx.app, eventId, host.links.riderInviteToken, { name, shareMetrics })).data;
  const a = await join('A', true);
  const b = await join('B', false);
  const c = await join('C', true);
  const v = await join('V', true);

  const start = host.event.startsAt + 5 * 60_000;
  const frames = new Map<number, ReplayFrame['p']>();
  const feed = (riderId: string, sim: ReturnType<typeof simulate>) => {
    ctx.services.recap.store.appendSamples(sim.samples.map((s) => ({ ...s, eventId, riderId })));
    for (const f of sim.frames) {
      const list = frames.get(f.t) ?? [];
      list.push([riderId, f.lat, f.lng, f.distM]);
      frames.set(f.t, list);
    }
  };
  // 主集團 27 km/h 騎完 20 km（C 為估算功率）；V 12 km/h 15 分鐘、靜止 5 分鐘、再 80 km/h
  feed(a.rider.id, simulate(route, 0, start, [[2700, 27]], false));
  feed(b.rider.id, simulate(route, 10, start, [[2700, 27]], false));
  feed(c.rider.id, simulate(route, 20, start, [[2700, 27]], true));
  feed(v.rider.id, simulate(route, 0, start, [[900, 12], [300, 0], [900, 80]], false));
  for (const [t, p] of [...frames.entries()].sort((x, y) => x[0] - y[0])) ctx.services.replay.append(eventId, { t, p });

  const mdStub = {
    areasOnly: async () => ({
      areas: [
        { startDistM: 0, endDistM: 8000, name: '沙鹿區', county: '臺中市' },
        { startDistM: 8000, endDistM: 20000, name: '獅潭鄉', county: '苗栗縣' },
      ],
      status: { source: 'overpass' as const, state: 'ok' as const, fetchedAt: 1, error: null },
    }),
    roadsOnly: async () => ({
      roads: [
        { startDistM: 0, endDistM: 9000, name: '中山路', ref: '台1線', roadClass: 'provincial' as const },
        { startDistM: 9000, endDistM: 20000, name: null, ref: '縣道128', roadClass: 'county' as const },
      ],
      areas: [],
      sources: [{ source: 'overpass' as const, state: 'ok' as const, fetchedAt: 1, error: null }],
    }),
  };
  Object.assign(ctx.services.mapData, mdStub);
  const landmarkTarget = posAt(route, 12_000);
  (ctx.services.scene as unknown as { deps: { landmarks: unknown } }).deps.landmarks = [
    { name: '獅潭', lat: landmarkTarget.lat, lng: landmarkTarget.lng, radiusM: 300, priority: 80 },
    { name: '遠方', lat: 24, lng: 120, radiusM: 300, priority: 80 },
  ];
  ctx.clock.set(host.event.endsAt + 60_000);
  return { ctx, host, route, riders: { a, b, c, v }, tileUrls, dataDir };
}

const sceneUrl = (eventId: string) => API.eventRecapScene(eventId);

describe('GET eventRecapScene：權限與時機', () => {
  it('未結束 409；沒有憑證 401；車手與觀戰者 403；主辦人與 rt 200', async () => {
    const { ctx, host, riders } = await scenario();
    const eventId = host.event.id;
    ctx.clock.set(host.event.endsAt - 1000);
    expect((await ctx.app.request(sceneUrl(eventId), { headers: { cookie: host.cookie } })).status).toBe(409);
    ctx.clock.set(host.event.endsAt + 1000);

    expect((await ctx.app.request(sceneUrl(eventId))).status).toBe(401);
    expect((await ctx.app.request(`${sceneUrl(eventId)}?t=${host.links.spectatorToken}`)).status).toBe(403);
    const rider = await ctx.app.request(sceneUrl(eventId), { headers: { authorization: `Bearer ${riders.a.riderToken}` } });
    expect(rider.status).toBe(403);
    expect((await ctx.app.request(`${sceneUrl(eventId)}?${RECAP_RENDER_TOKEN_PARAM}=bad.token`)).status).toBe(401);
    expect((await ctx.app.request(sceneUrl('nope'), { headers: { cookie: host.cookie } })).status).toBe(404);

    expect((await ctx.app.request(sceneUrl(eventId), { headers: { cookie: host.cookie } })).status).toBe(200);
    const rt = ctx.services.video.issueRenderToken({ eventId, riderId: null });
    expect((await ctx.app.request(`${sceneUrl(eventId)}?${RECAP_RENDER_TOKEN_PARAM}=${rt}`)).status).toBe(200);
    // 別的活動的 rt 不能用
    const other = await hostWithEvent(ctx, { routeId: 'route-long' });
    const rtOther = ctx.services.video.issueRenderToken({ eventId: other.event.id, riderId: null });
    expect((await ctx.app.request(`${sceneUrl(eventId)}?${RECAP_RENDER_TOKEN_PARAM}=${rtOther}`)).status).toBe(401);
  });
});

describe('RecapScene 內容', () => {
  it('截斷、團體榜、地名、地形、版權；通過契約；第二次讀存檔', async () => {
    const { ctx, host, riders, tileUrls, dataDir } = await scenario();
    const eventId = host.event.id;
    const res = await ctx.app.request(sceneUrl(eventId), { headers: { cookie: host.cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-recap-scene-cache')).toBe('miss');
    const raw = await res.text();
    const scene = RecapScene.parse(JSON.parse(raw));

    // 截斷：V 從靜止開始處（第 900 秒）截斷，其他人完整
    const start = host.event.startsAt + 5 * 60_000;
    const cutOf = (id: string) => scene.cuts.find((x) => x.riderId === id)!.trackEndsAt;
    expect(cutOf(riders.v.rider.id)).toBe(start + 900_000);
    for (const id of [riders.a, riders.b, riders.c]) expect(cutOf(id.rider.id)).toBeNull();
    const vTrack = scene.tracks.find((t) => t.riderId === riders.v.rider.id)!;
    expect(vTrack.points.at(-1)!.t).toBeLessThan(start + 900_000);
    expect(vTrack.points.length).toBeGreaterThan(50); // 截斷前的努力保留
    expect(JSON.stringify(scene)).not.toMatch(/搭車|vehicle|cheat/i);

    // 登山王：V 若沒截斷會最先到，截斷後不列；A、B、C 依先後
    const kom = scene.boards.kom!;
    expect(kom.summit.eleM).toBe(410);
    expect(kom.entries.map((e) => e.riderId)).toEqual([riders.c.rider.id, riders.b.rider.id, riders.a.rider.id]);

    // 功率榜隱私：B 不分享
    for (const b of scene.boards.power) for (const e of b.entries) expect(e.riderId).not.toBe(riders.b.rider.id);
    expect(scene.boards.power.map((b) => b.windowS)).toEqual([60, 300, 600, 1200]);
    expect(scene.boards.power[0]!.entries.map((e) => e.riderId).sort()).toEqual([riders.a.rider.id, riders.c.rider.id, riders.v.rider.id].sort());
    // V 截斷前只有 15 分鐘：沒有 CP20
    expect(scene.boards.power[3]!.entries.map((e) => e.riderId)).not.toContain(riders.v.rider.id);
    expect(scene.boards.endurance.entries.map((e) => e.riderId)).not.toContain(riders.b.rider.id);

    // 地名：獅潭 landmark 蓋過獅潭鄉；沙鹿 township；遠方不在半徑內
    expect(scene.places.map((p) => `${p.name}:${p.kind}`)).toEqual(['沙鹿:township', '獅潭:landmark']);

    // 地形：三個格網（near / mid / far）都不超過上限；版權
    expect(scene.terrain).not.toBeNull();
    expect(scene.terrain!.mid).toBeDefined();
    for (const g of [scene.terrain!.near, scene.terrain!.mid!, scene.terrain!.far]) {
      expect(g.heights).toHaveLength(g.cols * g.rows);
      expect(g.cols * g.rows).toBeLessThanOrEqual(256 * 256);
      expect(g.heights[0]).toBeCloseTo(500, 0);
    }

    // 軌跡功率：A 實測、C 估算、B 不分享（全為 null）
    const aTrack = scene.tracks.find((t) => t.riderId === riders.a.rider.id)!;
    const bTrack = scene.tracks.find((t) => t.riderId === riders.b.rider.id)!;
    const cTrack = scene.tracks.find((t) => t.riderId === riders.c.rider.id)!;
    expect(aTrack.points.every((p) => typeof p.powerW === 'number' && p.powerW >= 190 && p.powerW <= 210 && p.powerEstimated === false)).toBe(true);
    expect(bTrack.points.every((p) => p.powerW === null && p.powerEstimated === false)).toBe(true);
    expect(cTrack.points.every((p) => typeof p.powerW === 'number' && p.powerEstimated === true)).toBe(true);

    // 周邊物件、火車站／學校、隧道區間與地區分類都已填入
    expect(scene.features).toBeDefined();
    expect(scene.features!.map((f) => f.kind)).toEqual(
      expect.arrayContaining(['convenience_store', 'house', 'school', 'train_station', 'peak', 'church', 'place_of_worship']),
    );
    expect(scene.streetFurniture).toHaveLength(1);
    expect(scene.streetFurniture![0]!.kind).toBe('traffic_signal');
    expect(Math.abs(scene.streetFurniture![0]!.sideM)).toBeLessThanOrEqual(60);
    expect(scene.features!.find((f) => f.kind === 'convenience_store')!.sideM).toBeGreaterThan(0);
    expect(scene.features!.find((f) => f.kind === 'house')!.sideM).toBeLessThan(0);
    expect(scene.features!.find((f) => f.kind === 'train_station')!.name).toBe('瑞芳車站');
    expect(scene.features!.find((f) => f.kind === 'school')!.name).toBe('福隆國小');
    expect(scene.tunnels).toBeDefined();
    // 行政區區段原樣帶入（影片依里程顯示所在行政區）
    expect(scene.areas).toEqual([
      { startDistM: 0, endDistM: 8000, name: '沙鹿區', county: '臺中市' },
      { startDistM: 8000, endDistM: 20000, name: '獅潭鄉', county: '苗栗縣' },
    ]);
    expect(scene.tunnels).toHaveLength(2);
    expect(scene.tunnels![0]!.name).toBe('龍洞隧道');
    expect(scene.tunnels![0]!.fromDistM).toBeGreaterThanOrEqual(4190);
    expect(scene.tunnels![0]!.toDistM).toBeLessThanOrEqual(4510);
    expect(scene.tunnels![1]!.name).toBeNull();
    expect(scene.tunnels![1]!.fromDistM).toBeGreaterThanOrEqual(15_190);
    expect(scene.tunnels![1]!.toDistM).toBeLessThanOrEqual(15_410);
    expect(scene.tunnels![0]!.toDistM).toBeLessThanOrEqual(scene.tunnels![1]!.fromDistM);
    expect(scene.zones).toBeDefined();
    expect(scene.zones!.length).toBeGreaterThanOrEqual(2);
    expect(scene.zones![0]!.fromDistM).toBe(0);
    expect(scene.zones!.at(-1)!.toDistM).toBe(Math.round(scene.route!.at(-1)!.distM));
    expect(scene.zones![0]!.zone).toBe('plain');
    expect(scene.zones!.at(-1)!.zone).toBe('mountain');
    expect(tileUrls.every((u) => u.startsWith('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/'))).toBe(true);
    expect(scene.attributions.join('|')).toContain('Terrain Tiles');
    expect(scene.attributions.join('|')).toContain('OpenStreetMap');
    expect(scene.weather).toBeNull();
    expect(scene.route!.length).toBeLessThanOrEqual(2500);

    // 存檔：第二次不再下載圖磚，內容相同
    const files = fs.readdirSync(path.join(dataDir, 'recap', 'scene'));
    expect(files).toEqual([`${eventId}.json`]);
    const n = tileUrls.length;
    const again = await ctx.app.request(sceneUrl(eventId), { headers: { cookie: host.cookie } });
    expect(again.headers.get('x-recap-scene-cache')).toBe('hit');
    expect(await again.text()).toBe(raw);
    expect(tileUrls.length).toBe(n);
  });

  it('地形取不到：terrain 為 null，不存檔，下一次再試', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-scene-'));
    tmp.push(dataDir);
    let ok = false;
    const png = encodePng(256, 256, () => encodeEle(100));
    const ctx = setup({
      db: openDb(':memory:'),
      routes: staticRoutes([longRoute()]),
      recap: {
        dataDir,
        terrainFetch: async () => (ok ? new Response(new Uint8Array(png)) : new Response('x', { status: 503 })),
        osmFetcher: emptyOsmFetcher(),
      },
    });
    Object.assign(ctx.services.mapData, {
      areasOnly: async () => ({ areas: [], status: { source: 'overpass', state: 'ok', fetchedAt: 1, error: null } }),
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }),
    });
    const host = await hostWithEvent(ctx, { routeId: 'route-long' });
    ctx.clock.set(host.event.endsAt + 1000);
    const first = RecapScene.parse(await (await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } })).json());
    expect(first.terrain).toBeNull();
    expect(first.attributions.join()).not.toContain('Terrain');
    expect(fs.existsSync(path.join(dataDir, 'recap', 'scene'))).toBe(false);
    ok = true;
    const second = RecapScene.parse(await (await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } })).json());
    expect(second.terrain).not.toBeNull();
  });

  it('沒有路線的活動：route、terrain、kom 為 null', async () => {
    const ctx = setup({ db: openDb(':memory:'), recap: { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-scene-')) } });
    tmp.push((ctx.services.scene as unknown as { deps: { dataDir: string } }).deps.dataDir);
    const host = await hostWithEvent(ctx, { routeId: null });
    ctx.clock.set(host.event.endsAt + 1000);
    const scene = RecapScene.parse(await (await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } })).json());
    expect(scene.route).toBeNull();
    expect(scene.terrain).toBeNull();
    expect(scene.boards.kom).toBeNull();
    expect(scene.places).toEqual([]);
    expect(scene.features).toEqual([]);
    expect(scene.zones).toEqual([]);
    expect(scene.tunnels).toEqual([]);
  });

  it('活動結束後 tick() 在背景預先準備場景並存檔，之後 HTTP 請求直接命中快取', async () => {
    const { ctx, host } = await scenario();
    await ctx.services.scene.tick();
    const res = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-recap-scene-cache')).toBe('hit');
  });

  it('華南路（藍色公路）：沿華南路 ≥ 500 m 觸發藍色公路並記下進入里程', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-scene-'));
    tmp.push(dataDir);
    const mLng = 111_320 * Math.cos((24.156 * Math.PI) / 180);
    const pts: RoutePoint[] = Array.from({ length: 41 }, (_, i) => ({
      lat: 24.156,
      lng: 120.54 + (i * 100) / mLng,
      eleM: 50 + i * 5,
      distM: i * 100,
      gradePct: 5,
    }));
    const huananRoute: Route = {
      id: 'route-huanan',
      name: 'Huanan',
      source: 'planned',
      profile: 'fastbike',
      waypoints: [],
      points: pts,
      distanceM: 4000,
      ascentM: 200,
      descentM: 0,
      createdAt: T0,
      updatedAt: T0,
    };
    const png = encodePng(256, 256, () => encodeEle(150));
    const ctx = setup({
      db: openDb(':memory:'),
      routes: staticRoutes([huananRoute]),
      recap: {
        dataDir,
        terrainFetch: async () => new Response(new Uint8Array(png), { status: 200 }),
        osmFetcher: emptyOsmFetcher({
          huananRoad: async () => ({
            lines: [
              [
                { lat: 24.156, lng: 120.54 + 1200 / mLng },
                { lat: 24.156, lng: 120.54 + 2600 / mLng },
              ],
            ],
            ok: true,
            error: null,
          }),
        }),
      },
    });
    Object.assign(ctx.services.mapData, {
      areasOnly: async () => ({ areas: [], status: { source: 'overpass', state: 'ok', fetchedAt: 1, error: null } }),
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }),
    });
    const host = await hostWithEvent(ctx, { routeId: 'route-huanan' });
    ctx.clock.set(host.event.endsAt + 1000);
    const scene = RecapScene.parse(await (await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } })).json());
    const blue = scene.places.find((p) => p.name === '藍色公路');
    expect(blue).toBeDefined();
    expect(blue!.kind).toBe('landmark');
    expect(blue!.distM).toBeGreaterThanOrEqual(1150);
    expect(blue!.distM).toBeLessThanOrEqual(1250);
  });

  it('華南路只穿越不沿路（< 500 m）：不觸發藍色公路；Overpass 失敗部分回空陣列且不存檔', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-scene-'));
    tmp.push(dataDir);
    const mLng = 111_320 * Math.cos((24.156 * Math.PI) / 180);
    // 南北向穿越華南路
    const pts: RoutePoint[] = Array.from({ length: 21 }, (_, i) => ({
      lat: 24.146 + (i * 100) / 111_320,
      lng: 120.56,
      eleM: 120,
      distM: i * 100,
      gradePct: 1,
    }));
    const crossRoute: Route = {
      id: 'route-cross',
      name: 'Cross',
      source: 'planned',
      profile: 'fastbike',
      waypoints: [],
      points: pts,
      distanceM: 2000,
      ascentM: 0,
      descentM: 0,
      createdAt: T0,
      updatedAt: T0,
    };
    const png = encodePng(256, 256, () => encodeEle(120));
    const ctx = setup({
      db: openDb(':memory:'),
      routes: staticRoutes([crossRoute]),
      recap: {
        dataDir,
        terrainFetch: async () => new Response(new Uint8Array(png), { status: 200 }),
        osmFetcher: emptyOsmFetcher({
          nearFeatures: async () => ({ items: [], ok: false, error: 'overpass timeout' }),
          tunnels: async () => ({ ways: [], ok: false, error: 'overpass timeout' }),
          huananRoad: async () => ({
            lines: [
              [
                { lat: 24.156, lng: 120.56 - 600 / mLng },
                { lat: 24.156, lng: 120.56 + 600 / mLng },
              ],
            ],
            ok: true,
            error: null,
          }),
        }),
      },
    });
    Object.assign(ctx.services.mapData, {
      areasOnly: async () => ({ areas: [], status: { source: 'overpass', state: 'ok', fetchedAt: 1, error: null } }),
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }),
    });
    const host = await hostWithEvent(ctx, { routeId: 'route-cross' });
    ctx.clock.set(host.event.endsAt + 1000);
    const scene = RecapScene.parse(await (await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } })).json());
    expect(scene.places.some((p) => p.name === '藍色公路')).toBe(false);
    expect(scene.features).toEqual([]);
    expect(scene.tunnels).toEqual([]);
    // Overpass 失敗時不寫入快取檔
    expect(fs.existsSync(path.join(dataDir, 'recap', 'scene'))).toBe(false);
  });

  it('舊版快取（沒有 areas）會自動重建並補上行政區', async () => {
    const { ctx, host, dataDir } = await scenario();
    const first = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    const full = JSON.parse(await first.text()) as Record<string, unknown>;
    expect(full.areas).toHaveLength(2);
    delete full.areas;
    fs.writeFileSync(path.join(dataDir, 'recap', 'scene', `${host.event.id}.json`), JSON.stringify(full));

    const rebuilt = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(rebuilt.headers.get('x-recap-scene-cache')).toBe('miss');
    expect(RecapScene.parse(await rebuilt.json()).areas).toHaveLength(2);
  });

  it('舊版快取（沒有 roads）會自動重建並補上沿線道路', async () => {
    const { ctx, host, dataDir } = await scenario();
    const first = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    const full = JSON.parse(await first.text()) as Record<string, unknown>;
    expect(full.roads).toHaveLength(2);
    delete full.roads;
    fs.writeFileSync(path.join(dataDir, 'recap', 'scene', `${host.event.id}.json`), JSON.stringify(full));
    const rebuilt = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(rebuilt.headers.get('x-recap-scene-cache')).toBe('miss');
    expect(RecapScene.parse(await rebuilt.json()).roads).toHaveLength(2);
  });

  it('路名查詢沒取齊：場景標示未完整，不存檔（不拿殘缺的路名冒充）', async () => {
    const { ctx, host, dataDir } = await scenario();
    Object.assign(ctx.services.mapData, {
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'error', fetchedAt: null, error: '逾時' }] }),
    });
    const res = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(res.status).toBe(200); // 端點照舊回現有內容，但沒存檔：下次請求會重查
    expect(RecapScene.parse(await res.json()).roads).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, 'recap', 'scene', `${host.event.id}.json`))).toBe(false);
  });

  it('舊版快取（缺 features／zones／terrain.mid／tunnels）會自動重建', async () => {
    const { ctx, host, dataDir } = await scenario();
    const first = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    const full = JSON.parse(await first.text()) as Record<string, unknown>;
    delete full.tunnels;
    fs.writeFileSync(path.join(dataDir, 'recap', 'scene', `${host.event.id}.json`), JSON.stringify(full));

    const rebuilt = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(rebuilt.headers.get('x-recap-scene-cache')).toBe('miss');
    const parsed = RecapScene.parse(await rebuilt.json());
    expect(parsed.features).toBeDefined();
    expect(parsed.zones).toBeDefined();
    expect(parsed.tunnels).toHaveLength(2);
    expect(parsed.terrain?.mid).toBeDefined();
  });

  it('路線 updatedAt 改了，readCache 回 null 並重新建置場景；HTTP 回應不含 routeVersion', async () => {
    const { ctx, host, route, dataDir } = await scenario();
    const first = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(first.headers.get('x-recap-scene-cache')).toBe('miss');
    const firstBody = (await first.json()) as Record<string, unknown>;
    expect('routeVersion' in firstBody).toBe(false);

    const cacheFile = path.join(dataDir, 'recap', 'scene', `${host.event.id}.json`);
    const disk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Record<string, unknown>;
    expect(disk.routeVersion).toBe(`${route.id}:${route.updatedAt}`);

    const event = ctx.services.events.get(host.event.id)!;
    const readCache = (ctx.services.scene as unknown as { readCache(e: typeof event): RecapScene | null }).readCache.bind(
      ctx.services.scene,
    );
    expect(readCache(event)).not.toBeNull();

    // 更新路線海拔與 updatedAt
    route.points[25]!.eleM = 999;
    route.updatedAt += 1000;
    expect(readCache(event)).toBeNull();

    const rebuilt = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(rebuilt.headers.get('x-recap-scene-cache')).toBe('miss');
    const rebuiltDisk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Record<string, unknown>;
    expect(rebuiltDisk.routeVersion).toBe(`${route.id}:${route.updatedAt}`);
    expect((await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } })).headers.get('x-recap-scene-cache')).toBe('hit');
  });

  it('舊格式快取（沒有 routeVersion）被判定過期並重建補寫版本', async () => {
    const { ctx, host, route, dataDir } = await scenario();
    const first = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    const full = JSON.parse(await first.text()) as Record<string, unknown>;
    // 模擬舊版存檔：欄位齊全但沒有 routeVersion
    const cacheFile = path.join(dataDir, 'recap', 'scene', `${host.event.id}.json`);
    delete full.routeVersion;
    fs.writeFileSync(cacheFile, JSON.stringify(full));

    const event = ctx.services.events.get(host.event.id)!;
    const readCache = (ctx.services.scene as unknown as { readCache(e: typeof event): RecapScene | null }).readCache.bind(
      ctx.services.scene,
    );
    expect(readCache(event)).toBeNull();

    const rebuilt = await ctx.app.request(sceneUrl(host.event.id), { headers: { cookie: host.cookie } });
    expect(rebuilt.headers.get('x-recap-scene-cache')).toBe('miss');
    const upgraded = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Record<string, unknown>;
    expect(upgraded.routeVersion).toBe(`${route.id}:${route.updatedAt}`);
  });

  it('更新路線後，已結束活動的場景被作廢；進行中、未開始或不同路線的活動不受影響', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-scene-invalidate-'));
    tmp.push(dataDir);
    const png = encodePng(256, 256, () => encodeEle(100));
    const ctx = setup({
      db: openDb(':memory:'),
      routes: undefined,
      recap: {
        dataDir,
        terrainFetch: async () => new Response(new Uint8Array(png), { status: 200 }),
        osmFetcher: emptyOsmFetcher(),
      },
    });
    Object.assign(ctx.services.mapData, {
      areasOnly: async () => ({ areas: [], status: { source: 'overpass', state: 'ok', fetchedAt: 1, error: null } }),
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }),
    });

    const baseRoute = longRoute();
    const routeA = ctx.services.routeStore.create({
      name: baseRoute.name,
      source: baseRoute.source,
      profile: baseRoute.profile,
      waypoints: baseRoute.waypoints,
      points: baseRoute.points,
      distanceM: baseRoute.distanceM,
      ascentM: baseRoute.ascentM,
      descentM: baseRoute.descentM,
    }, T0);
    const routeB = ctx.services.routeStore.create({
      name: 'Other',
      source: baseRoute.source,
      profile: baseRoute.profile,
      waypoints: baseRoute.waypoints,
      points: baseRoute.points,
      distanceM: baseRoute.distanceM,
      ascentM: baseRoute.ascentM,
      descentM: baseRoute.descentM,
    }, T0);

    const endedA = await hostWithEvent(ctx, { routeId: routeA.id, startsAt: T0, endsAt: T0 + 3600_000 });
    const endedB = await hostWithEvent(ctx, { routeId: routeB.id, startsAt: T0, endsAt: T0 + 3600_000 });
    const liveA = await hostWithEvent(ctx, { routeId: routeA.id, startsAt: T0, endsAt: T0 + 10 * 3600_000 });
    const scheduledA = await hostWithEvent(ctx, {
      routeId: routeA.id,
      startsAt: T0 + 8 * 3600_000,
      endsAt: T0 + 12 * 3600_000,
    });

    ctx.clock.set(T0 + 5 * 3600_000);
    expect((await ctx.app.request(sceneUrl(endedA.event.id), { headers: { cookie: endedA.cookie } })).status).toBe(200);
    expect((await ctx.app.request(sceneUrl(endedB.event.id), { headers: { cookie: endedB.cookie } })).status).toBe(200);

    const cacheA = path.join(dataDir, 'recap', 'scene', `${endedA.event.id}.json`);
    const cacheB = path.join(dataDir, 'recap', 'scene', `${endedB.event.id}.json`);
    expect(fs.existsSync(cacheA)).toBe(true);
    expect(fs.existsSync(cacheB)).toBe(true);

    const invalidatedIds: string[] = [];
    const origInvalidate = ctx.services.scene.invalidate.bind(ctx.services.scene);
    ctx.services.scene.invalidate = (id: string) => {
      invalidatedIds.push(id);
      origInvalidate(id);
    };

    ctx.services.routeStore.replace({ ...routeA, name: 'Updated A' }, T0 + 6 * 3600_000);

    expect(invalidatedIds).toEqual([endedA.event.id]);
    expect(invalidatedIds).not.toContain(liveA.event.id);
    expect(invalidatedIds).not.toContain(scheduledA.event.id);
    expect(invalidatedIds).not.toContain(endedB.event.id);
    expect(fs.existsSync(cacheA)).toBe(false);
    expect(fs.existsSync(cacheB)).toBe(true);
    expect((await ctx.app.request(sceneUrl(endedA.event.id), { headers: { cookie: endedA.cookie } })).headers.get('x-recap-scene-cache')).toBe('miss');
    expect((await ctx.app.request(sceneUrl(endedB.event.id), { headers: { cookie: endedB.cookie } })).headers.get('x-recap-scene-cache')).toBe('hit');
  });

  it('路線有 kom 站點時 kom 為 null 並出 markers 榜（截斷後不算）；只有 sprint 站點時保留自動 kom 榜；站點變更使快取失效', async () => {
    const { ctx, host, route, riders } = await scenario();
    const eventId = host.event.id;

    // 1. 先只放一個衝刺站點（3 km 處，V 在 900s 截斷前約騎到 3 km，放 5 km 處確保 V 截斷後才經過）與一個 >200m 偏離的 kom 站點
    const p5 = posAt(route, 5000);
    const p16 = posAt(route, 16_000);
    route.markers = [
      { id: 'sp-5k', kind: 'sprint', name: '海風衝刺線', lat: p5.lat, lng: p5.lng },
      { id: 'kom-off', kind: 'kom', name: '偏離登山點', lat: p16.lat + 0.01, lng: p16.lng },
    ];
    const resSprintOnly = await ctx.app.request(sceneUrl(eventId), { headers: { cookie: host.cookie } });
    expect(resSprintOnly.headers.get('x-recap-scene-cache')).toBe('miss');
    const sceneSprintOnly = RecapScene.parse(await resSprintOnly.json());
    // 偏離路線的 kom 不算在路線上，因此自動 kom 榜維持保留
    expect(sceneSprintOnly.boards.kom).not.toBeNull();
    expect(sceneSprintOnly.boards.markers).toHaveLength(1);
    expect(sceneSprintOnly.boards.markers![0]!.name).toBe('海風衝刺線');
    expect(sceneSprintOnly.boards.markers![0]!.entries.map((e) => e.riderId)).toEqual([
      riders.c.rider.id,
      riders.b.rider.id,
      riders.a.rider.id,
    ]);
    // V 在第 900 秒（3000 m）截斷，5000 m 處是搭車高速通過，不可列入
    expect(sceneSprintOnly.boards.markers![0]!.entries.some((e) => e.riderId === riders.v.rider.id)).toBe(false);

    // 2. 主辦人事後在路線 16 km 處補上一個有效 kom 站點：快取自動失效重建，且 boards.kom 變為 null
    route.markers = [
      { id: 'kom-16k', kind: 'kom', name: '', lat: p16.lat, lng: p16.lng },
      { id: 'sp-5k', kind: 'sprint', name: '海風衝刺線', lat: p5.lat, lng: p5.lng },
    ];
    const resWithKom = await ctx.app.request(sceneUrl(eventId), { headers: { cookie: host.cookie } });
    expect(resWithKom.headers.get('x-recap-scene-cache')).toBe('miss');
    const sceneWithKom = RecapScene.parse(await resWithKom.json());
    expect(sceneWithKom.boards.kom).toBeNull();
    expect(sceneWithKom.boards.markers?.map((m) => `${m.kind}:${m.name}`)).toEqual([
      'sprint:海風衝刺線',
      'kom:登山王 1',
    ]);
    expect(sceneWithKom.boards.markers![1]!.entries.map((e) => e.riderId)).toEqual([
      riders.c.rider.id,
      riders.b.rider.id,
      riders.a.rider.id,
    ]);
  });
});

describe('天氣快照', () => {
  const samples = (over: Partial<WeatherSample>): WeatherSample[] => [
    { routeDistM: 0, lat: 25, lng: 121, time: 1, kind: 'forecast', tempC: 20, windSpeedMps: 2, windFromDeg: 0, windGustMps: 3, precipMm: 1.5, precipProbabilityPct: 90, provider: 'open-meteo', stationName: null, ...over },
  ];

  it('活動中依時機取快照，存進 SQLite；結束後的場景帶出天氣與版權；取不到不存', async () => {
    const { ctx, host } = await scenario();
    const event = host.event;
    let fail = true;
    let calls = 0;
    Object.assign(ctx.services.mapData, {
      weather: async (_p: unknown, departAt: number) => {
        calls++;
        if (fail) throw new Error('down');
        return { departAt, samples: samples({}), sources: [] };
      },
    });
    ctx.clock.set(event.startsAt + 5 * 60_000);
    await ctx.services.scene.tick();
    expect(calls).toBe(0); // 開始 10 分鐘前
    ctx.clock.set(event.startsAt + 11 * 60_000);
    await ctx.services.scene.tick();
    expect(calls).toBe(1);
    expect(ctx.services.scene.weather.resolve(event.id)).toBeNull(); // 失敗不存
    await ctx.services.scene.tick();
    expect(calls).toBe(1); // 5 分鐘內不重試
    fail = false;
    ctx.clock.advance(6 * 60_000);
    await ctx.services.scene.tick();
    expect(ctx.services.scene.weather.resolve(event.id)?.kind).toBe('rain');
    ctx.clock.set(event.endsAt + 1000);
    const scene = RecapScene.parse(await (await ctx.app.request(sceneUrl(event.id), { headers: { cookie: host.cookie } })).json());
    expect(scene.weather?.kind).toBe('rain');
    expect(scene.attributions).toContain('天氣資料：Open-Meteo');
  });
});

describe('地名庫', () => {
  it('每筆座標在台灣範圍、半徑與優先序合理；指定的地名都在', () => {
    for (const l of LANDMARKS) {
      expect(l.lat).toBeGreaterThan(21.5);
      expect(l.lat).toBeLessThan(25.5);
      expect(l.lng).toBeGreaterThan(119.5);
      expect(l.lng).toBeLessThan(122.2);
      expect(l.radiusM).toBeGreaterThanOrEqual(300);
      expect(l.source).toMatch(/^[nwr]\d+/);
    }
    const names = new Set(LANDMARKS.map((l) => l.name));
    // 藍色公路改由華南路幾何判斷，不再用單點代表點
    expect(names.has('藍色公路')).toBe(false);
    for (const n of ['大甲', '鯉魚潭', '獅潭', '赤崁頂', '仙山', '風櫃嘴', '望高寮', '地理中心碑', '人止關', '霧社', '清境', '最高小七', '翠峰', '鳶峰', '昆陽', '武嶺']) {
      expect(names.has(n), n).toBe(true);
    }
    expect(LANDMARKS.filter((l) => l.name === '鯉魚潭').length).toBeGreaterThanOrEqual(3);
    expect(LANDMARKS.filter((l) => l.name === '望高寮')).toHaveLength(2);
    expect(Math.max(...LANDMARKS.map((l) => l.priority))).toBe(LANDMARKS.find((l) => l.name === '武嶺')!.priority);
  });
});

describe('Overpass 總時間預算（T-30-04）', () => {
  it('預設 90 秒；影片工作傳 budgetMs 時整組查詢共用那個預算', async () => {
    const seen: number[] = [];
    const { ctx, host } = await scenario({
      tunnels: async (_points, budget) => (seen.push((budget?.deadlineAt ?? 0) - Date.now()), { ways: [], ok: true, error: null }),
    });
    const event = ctx.services.events.get(host.event.id)!;
    await ctx.services.scene.build(event);
    await ctx.services.scene.build(event, { budgetMs: SCENE_BUDGET_VIDEO_MS });
    expect(seen).toHaveLength(2);
    expect(seen[0]!).toBeGreaterThan(SCENE_OVERPASS_BUDGET_MS - 5000);
    expect(seen[0]!).toBeLessThanOrEqual(SCENE_OVERPASS_BUDGET_MS);
    expect(seen[1]!).toBeGreaterThan(SCENE_BUDGET_VIDEO_MS - 5000);
    expect(SCENE_BUDGET_VIDEO_MS).toBeGreaterThan(SCENE_OVERPASS_BUDGET_MS);
  });
});

describe('thinRoutePreservingElevation', () => {
  it('抽稀至 2500 點以內時保留海拔遲滯轉折點，爬升誤差 ≤ 1%', () => {
    const pts = (suhuaRoute as { points: RoutePoint[] }).points;
    const fullAscent = elevationGainLoss(pts).ascentM;
    const route: Route = {
      id: 'suhua',
      name: '蘇澳→墾丁',
      source: 'planned',
      profile: 'fastbike',
      waypoints: [],
      points: pts,
      distanceM: Math.round(pts[pts.length - 1]!.distM),
      ascentM: fullAscent,
      descentM: elevationGainLoss(pts).descentM,
      createdAt: T0,
      updatedAt: T0,
    };
    const thinned = thinRoutePreservingElevation(route, 2500);
    expect(thinned.length).toBeLessThanOrEqual(2500);
    const thinAscent = elevationGainLoss(thinned).ascentM;
    expect(Math.abs(thinAscent - fullAscent) / fullAscent).toBeLessThanOrEqual(0.01);
  });
});
