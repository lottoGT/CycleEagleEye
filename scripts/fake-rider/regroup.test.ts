import { describe, expect, it } from 'vitest';
import { buildRoutePoints, type TelemetryBatchRequest } from '@cgel/shared';
import { hostWithEvent, setup } from '../../apps/server/src/testing.js';
import { RiderClient } from './client.js';
import { Motion, seededRandom } from './motion.js';
import { RegroupCoordinator, regroupDistances, type RegroupEvent } from './regroup.js';
import { ride } from './ride.js';
import { Uplink } from './uplink.js';

function straightRoute(lengthM: number, stepM = 500) {
  const pts = [];
  for (let d = 0; d <= lengthM; d += stepM) {
    pts.push({ lat: 24 + d / 111_320, lng: 121, eleM: null });
  }
  return buildRoutePoints(pts);
}

describe('regroupDistances', () => {
  it('集合點間距落在 min–max km，終點也算一個集合點，且同一個 seed 結果一樣', () => {
    const endM = 20_000;
    const a = regroupDistances(endM, 5, 8, seededRandom(42));
    const b = regroupDistances(endM, 5, 8, seededRandom(42));
    expect(a).toEqual(b);
    expect(a.at(-1)).toBe(endM);
    expect(a.length).toBeGreaterThanOrEqual(3);

    // 除最後一段到終點外，各集合點間距都在 5–8 km 之間
    let prev = 0;
    for (let i = 0; i < a.length - 1; i++) {
      const gap = a[i]! - prev;
      expect(gap).toBeGreaterThanOrEqual(5000);
      expect(gap).toBeLessThanOrEqual(8000);
      prev = a[i]!;
    }
  });
});

describe('Motion + RegroupCoordinator', () => {
  it('快的車手在集合點等、持續送出原地位置，慢的到齊後停留 2–5 分鐘再一起出發', () => {
    const points = straightRoute(10_000);
    const endM = points.at(-1)!.distM;
    const scale = 1;
    const events: RegroupEvent[] = [];
    const distances = [4000, endM];
    const coordinator = new RegroupCoordinator(distances, 2, scale, seededRandom(99), ev => events.push(ev));

    // 快車手 72 km/h (20 m/s)，慢車手 36 km/h (10 m/s)
    const fast = new Motion(points, {
      flatKmh: 72, stops: [], drift: false, hr: true, power: true, source: 'phone',
      regroup: { coordinator, riderIndex: 0 },
    }, seededRandom(1));
    const slow = new Motion(points, {
      flatKmh: 36, stops: [], drift: false, hr: true, power: true, source: 'phone',
      regroup: { coordinator, riderIndex: 1 },
    }, seededRandom(2));

    let ts = 1_000_000;
    const fastWaitingReports: { ts: number; distM: number; speedMps: number | undefined; powerW: number | undefined }[] = [];

    // 每 10 秒取樣一次
    for (let step = 0; step < 30; step++) {
      ts += 10_000;
      const rFast = fast.sample(10, ts);
      const rSlow = slow.sample(10, ts);
      if (fast.isRegrouping && slow.distanceM < 4000) {
        fastWaitingReports.push({ ts, distM: fast.distanceM, speedMps: rFast.speedMps, powerW: rFast.powerW });
      }
      // 檢查兩個車手都沒有在全員到齊前越過 4000m
      if (events.filter(e => e.index === 0 && e.allArrived).length === 0) {
        expect(fast.distanceM).toBeLessThanOrEqual(4000);
        expect(slow.distanceM).toBeLessThanOrEqual(4000);
      }
      void rSlow;
    }

    // 快車手在 200s 到達 4000m，慢車手在 400s 才到達（我們上面跑了 300s），再跑到 400s
    while (!events.some(e => e.index === 0 && e.allArrived)) {
      ts += 10_000;
      const rFast = fast.sample(10, ts);
      if (fast.isRegrouping) {
        fastWaitingReports.push({ ts, distM: fast.distanceM, speedMps: rFast.speedMps, powerW: rFast.powerW });
      }
      slow.sample(10, ts);
    }

    // 等待期間有持續採樣原地（4000m）且速度為 0、功率為 0
    expect(fastWaitingReports.length).toBeGreaterThanOrEqual(15);
    for (const r of fastWaitingReports) {
      expect(r.distM).toBe(4000);
      expect(r.speedMps).toBe(0);
      expect(r.powerW).toBe(0);
    }

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ number: 1, arrived: 1, total: 2, allArrived: false });
    expect(events[1]).toMatchObject({ number: 1, arrived: 2, total: 2, allArrived: true });
    const dwellS = events[1]!.dwellS;
    expect(dwellS).toBeGreaterThanOrEqual(120);
    expect(dwellS).toBeLessThanOrEqual(300);

    // 停留期間雙方都還在 4000m 且 speed=0
    const departAt = coordinator.departAtTs(0)!;
    while (ts + 10_000 < departAt) {
      ts += 10_000;
      const r1 = fast.sample(10, ts);
      const r2 = slow.sample(10, ts);
      expect(fast.distanceM).toBe(4000);
      expect(slow.distanceM).toBe(4000);
      expect(r1.speedMps).toBe(0);
      expect(r2.speedMps).toBe(0);
    }

    // 跨過 departAt 後一起出發
    ts = departAt + 10_000;
    const after1 = fast.sample(10, ts);
    const after2 = slow.sample(10, ts);
    expect(fast.distanceM).toBeGreaterThan(4000);
    expect(slow.distanceM).toBeGreaterThan(4000);
    expect(after1.speedMps).toBeGreaterThan(0);
    expect(after2.speedMps).toBeGreaterThan(0);

    // 繼續騎到終點，終點也要等齊並停留 2–5 分鐘後才算 finished
    while (!fast.finished || !slow.finished) {
      ts += 10_000;
      fast.sample(10, ts);
      slow.sample(10, ts);
      if (fast.distanceM >= endM && !events.some(e => e.index === 1 && e.allArrived)) {
        expect(fast.finished).toBe(false);
      }
    }
    expect(fast.distanceM).toBe(endM);
    expect(slow.distanceM).toBe(endM);
    expect(events.filter(e => e.index === 1)).toHaveLength(2);
    expect(events[3]).toMatchObject({ number: 2, arrived: 2, total: 2, allArrived: true });
  });

  it('同一個 seed 產生的集結點與停留秒數完全一致', () => {
    const run = (seed: number) => {
      const rand = seededRandom(seed);
      const distances = regroupDistances(20_000, 5, 8, rand);
      const arrivedEvents: RegroupEvent[] = [];
      const coord = new RegroupCoordinator(distances, 2, 10, rand, ev => arrivedEvents.push(ev));
      coord.arrive(0, 0, 1000);
      coord.arrive(0, 1, 2000);
      return { distances, departAt: coord.departAtTs(0), arrivedEvents };
    };
    expect(run(12345)).toEqual(run(12345));
    expect(run(12345)).not.toEqual(run(54321));
  });

  it('等待期間透過 Uplink 與 ride() 持續上傳原地（speedMps: 0）位置', async () => {
    const ctx = setup({ clock: () => Date.now() });
    const now = Date.now();
    const { links } = await hostWithEvent(ctx, { routeId: null, startsAt: now, endsAt: now + 3_600_000 });
    const uploadedByRider: Record<string, { ts: number; speedMps?: number }[]> = {};
    const client = new RiderClient({ origin: 'http://race.invalid', token: links.riderInviteToken }, async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith('/telemetry') && typeof init?.body === 'string') {
        const parsed = JSON.parse(init.body) as TelemetryBatchRequest;
        const auth = new Headers(init.headers).get('authorization') ?? '';
        (uploadedByRider[auth] ??= []).push(...parsed.reports.map(r => ({ ts: r.ts, speedMps: r.speedMps })));
      }
      return ctx.app.request(String(url), init);
    });
    const event = await client.event();
    const points = straightRoute(3_000, 500);
    const endM = points.at(-1)!.distM;
    const scale = 600;
    const coord = new RegroupCoordinator([1500, endM], 2, scale, seededRandom(7));
    const j1 = await client.join(event.id, '快手（領騎）', true);
    const j2 = await client.join(event.id, '慢手 2', true);

    const makeSession = (riderIndex: number, joined: typeof j1, flatKmh: number) => {
      const link = new Uplink(async reports => {
        const ack = await client.upload(event.id, joined.riderToken, reports);
        return { accepted: ack.accepted, ended: ack.status === 'ended' };
      });
      const motion = new Motion(points, {
        flatKmh, stops: [], drift: false, hr: false, power: false, source: 'phone',
        regroup: { coordinator: coord, riderIndex },
      }, seededRandom(riderIndex + 1));
      return ride({
        motion, link, client, event, bearer: joined.riderToken, scale,
        sampleMs: 50, uploadMs: 50, replayMs: 50, dropouts: [],
        signal: new AbortController().signal, log: () => {},
      });
    };

    await Promise.all([makeSession(0, j1, 72), makeSession(1, j2, 18)]);

    const fastFixes = uploadedByRider[`Bearer ${j1.riderToken}`] ?? [];
    const zeroSpeedFixes = fastFixes.filter(f => f.speedMps === 0);
    // 快手在兩個集合點都必須多次上傳 speedMps === 0 的等待定位
    expect(zeroSpeedFixes.length).toBeGreaterThanOrEqual(4);
  });
});
