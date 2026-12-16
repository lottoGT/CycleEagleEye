import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  API,
  EXTERNAL_LINK_TTL_AFTER_END_MS,
  RideLogResponse,
  haversineM,
  type RideEvent,
  type Route,
  type RoutePoint,
} from '@cgel/shared';
import { staticRoutes } from '../room/routeProvider.js';
import { eastboundRoute, eventBody, joinRider, json, loginCookie, offset, setup, T0 } from '../testing.js';
import { RIDE_LOG_MAX_PATH_POINTS } from './service.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function longRoute(id: string, count = 600): Route {
  const points: RoutePoint[] = [];
  let distM = 0;
  for (let i = 0; i < count; i++) {
    const p = offset(i * 50, Math.sin(i / 20) * 120);
    if (i > 0) distM += haversineM(points[i - 1]!, p);
    points.push({ ...p, eleM: 100 + i, distM, gradePct: 2 });
  }
  return {
    id,
    name: 'Long',
    source: 'planned',
    profile: 'fastbike',
    waypoints: [],
    points,
    distanceM: distM,
    ascentM: count - 1,
    descentM: 0,
    createdAt: T0,
    updatedAt: T0,
  };
}

const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0xff, 0xd9,
]);

describe('GET API.hostRideLog', () => {
  it('requires host authentication', async () => {
    const ctx = setup();
    expect((await ctx.app.request(API.hostRideLog)).status).toBe(401);
  });

  it('lists only ended events newest first, thins routes to ~300 pts, reads cached places without calling Overpass, and counts riders/photos/videos', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-ridelog-'));
    tmpDirs.push(dataDir);
    let overpassCalled = false;
    const ctx = setup({
      recap: {
        dataDir,
        osmFetcher: {
          nearFeatures: async () => {
            overpassCalled = true;
            return { items: [], ok: true, error: null };
          },
          farFeatures: async () => {
            overpassCalled = true;
            return { items: [], ok: true, error: null };
          },
          coastlines: async () => {
            overpassCalled = true;
            return { lines: [], ok: true, error: null };
          },
          huananRoad: async () => {
            overpassCalled = true;
            return { lines: [], ok: true, error: null };
          },
        },
      },
      mapData: {
        fetchImpl: async () => {
          overpassCalled = true;
          return new Response('should not be called', { status: 500 });
        },
      },
      routes: staticRoutes([eastboundRoute(), longRoute('route-long', 600)]),
    });
    const cookie = await loginCookie(ctx.app);
    const hostHeaders = { cookie };

    const createEv = async (overrides: Parameters<typeof eventBody>[0]) =>
      (await (await ctx.app.request(API.events, json(eventBody(overrides), hostHeaders))).json()) as RideEvent;

    const hour = 3600_000;
    const day = 24 * hour;

    // 1. 較早結束的活動（有長路線、有場景快取、有照片、有完成與失敗影片）
    const oldEv = await createEv({
      title: '上週陽明山',
      startsAt: T0 - 10 * day,
      endsAt: T0 - 10 * day + 4 * hour,
      routeId: 'route-long',
    });
    // 2. 較晚結束的活動（有短路線、沒有場景快取）
    const newEv = await createEv({
      title: '昨天河濱',
      startsAt: T0 - 2 * day,
      endsAt: T0 - 2 * day + 3 * hour,
      routeId: 'route-east',
    });
    // 3. 進行中與未開始的活動不應出現在騎乘紀錄
    await createEv({ title: '進行中', startsAt: T0 - hour, endsAt: T0 + hour });
    await createEv({ title: '下週活動', startsAt: T0 + 3 * day, endsAt: T0 + 3 * day + 4 * hour });

    // 幫 oldEv 加入 2 位車手、1 張照片、1 支完成影片 + 1 支失敗影片
    ctx.services.riders.create({ eventId: oldEv.id, name: 'A' });
    ctx.services.riders.create({ eventId: oldEv.id, name: 'B' });
    const form = new FormData();
    form.set('image', new File([TINY_JPEG], 'p.jpg', { type: 'image/jpeg' }));
    form.set('meta', JSON.stringify({ takenAt: null, gps: offset(500), manual: null, caption: null }));
    expect(
      (await ctx.app.request(API.eventRecapPhotos(oldEv.id), { method: 'POST', headers: hostHeaders, body: form })).status,
    ).toBe(201);
    ctx.services.video.store.insert({
      id: 'v-done',
      eventId: oldEv.id,
      riderId: null,
      template: 'cute',
      photosKey: 'k1',
      status: 'done',
      progress: 1,
      error: null,
      createdAt: T0,
      startedAt: T0,
      finishedAt: T0,
      durationMs: 60_000,
      sizeBytes: 1234,
    });
    ctx.services.video.store.insert({
      id: 'v-fail',
      eventId: oldEv.id,
      riderId: null,
      template: 'realistic',
      photosKey: 'k2',
      status: 'failed',
      progress: null,
      error: 'err',
      createdAt: T0,
      startedAt: T0,
      finishedAt: T0,
      durationMs: null,
      sizeBytes: null,
    });

    // 寫入 oldEv 的場景快取檔（含 places，故意亂序與重複測去重排序）
    const sceneDir = path.join(dataDir, 'recap', 'scene');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(
      path.join(sceneDir, `${oldEv.id}.json`),
      JSON.stringify({
        places: [
          { name: '武嶺', distM: 50000 },
          { name: '埔里鎮', distM: 1000 },
          { name: '埔里鎮', distM: 2000 },
          { name: '霧社', distM: 20000 },
        ],
      }),
    );

    const res = await ctx.app.request(API.hostRideLog, { headers: hostHeaders });
    expect(res.status).toBe(200);
    const parsed = RideLogResponse.parse(await res.json());
    expect(overpassCalled).toBe(false);
    expect(parsed.entries.map((e) => e.eventId)).toEqual([newEv.id, oldEv.id]);

    const newest = parsed.entries[0]!;
    expect(newest.title).toBe('昨天河濱');
    expect(newest.distanceM).toBeGreaterThan(4900);
    expect(newest.gainM).toBe(125);
    expect(newest.riderCount).toBe(0);
    expect(newest.photoCount).toBe(0);
    expect(newest.videoCount).toBe(0);
    expect(newest.places).toEqual([]);
    expect(newest.externalLinksExpireAt).toBe(newEv.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS);

    const older = parsed.entries[1]!;
    expect(older.title).toBe('上週陽明山');
    expect(older.riderCount).toBe(2);
    expect(older.photoCount).toBe(1);
    expect(older.videoCount).toBe(1);
    expect(older.path.length).toBeLessThanOrEqual(RIDE_LOG_MAX_PATH_POINTS);
    expect(older.path.length).toBe(RIDE_LOG_MAX_PATH_POINTS);
    expect(older.places).toEqual(['埔里鎮', '霧社', '武嶺']);
    expect(older.externalLinksExpireAt).toBe(oldEv.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS);

    // 重新開放後 externalLinksExpireAt 跟著更新
    const reopen = await ctx.app.request(API.eventReopenLinks(oldEv.id), { method: 'POST', headers: hostHeaders });
    expect(reopen.status).toBe(200);
    const after = RideLogResponse.parse(await (await ctx.app.request(API.hostRideLog, { headers: hostHeaders })).json());
    expect(after.entries[1]!.externalLinksExpireAt).toBe(T0 + EXTERNAL_LINK_TTL_AFTER_END_MS);
  });

  it('uses main peloton replay track (thinned to <= 300 pts) when the event has no route, and [] when neither exists', async () => {
    const ctx = setup();
    const cookie = await loginCookie(ctx.app);
    const hostHeaders = { cookie };
    const hour = 3600_000;

    // 活動 1：沒路線、有重播軌跡（400 格，3 人主集團 + 1 人遠離）
    const freeEv = (await (
      await ctx.app.request(
        API.events,
        json(eventBody({ title: '自由騎', startsAt: T0 - 5 * hour, endsAt: T0 - hour, routeId: null }), hostHeaders),
      )
    ).json()) as RideEvent;
    for (let i = 0; i < 400; i++) {
      const p1 = offset(i * 20, 0);
      const p2 = offset(i * 20 + 2, 1);
      const p3 = offset(i * 20 - 2, -1);
      const outlier = offset(i * 20, 5000); // 偏離 5 km
      ctx.services.replay.append(freeEv.id, {
        t: freeEv.startsAt + i * 5000,
        p: [
          ['r1', p1.lat, p1.lng, null],
          ['r2', p2.lat, p2.lng, null],
          ['r3', p3.lat, p3.lng, null],
          ['r4', outlier.lat, outlier.lng, null],
        ],
      });
    }

    // 活動 2：沒路線也沒軌跡
    const emptyEv = (await (
      await ctx.app.request(
        API.events,
        json(eventBody({ title: '空活動', startsAt: T0 - 10 * hour, endsAt: T0 - 6 * hour, routeId: null }), hostHeaders),
      )
    ).json()) as RideEvent;

    const res = await ctx.app.request(API.hostRideLog, { headers: hostHeaders });
    expect(res.status).toBe(200);
    const parsed = RideLogResponse.parse(await res.json());
    const freeEntry = parsed.entries.find((e) => e.eventId === freeEv.id)!;
    const emptyEntry = parsed.entries.find((e) => e.eventId === emptyEv.id)!;

    expect(freeEntry.distanceM).toBeNull();
    expect(freeEntry.gainM).toBeNull();
    expect(freeEntry.path.length).toBeGreaterThan(2);
    expect(freeEntry.path.length).toBeLessThanOrEqual(RIDE_LOG_MAX_PATH_POINTS);
    // 中位數軌跡應貼近主集團（lat ≈ offset(0,0).lat），不被偏離 5 km 的離群車手拉走
    for (const [lat] of freeEntry.path) {
      expect(Math.abs(lat - offset(0, 0).lat)).toBeLessThan(0.005);
    }

    expect(emptyEntry.path).toEqual([]);
  });
});
