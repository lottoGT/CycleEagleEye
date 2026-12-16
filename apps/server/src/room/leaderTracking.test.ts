import { describe, expect, it } from 'vitest';
import {
  API,
  REPLAY_SAMPLE_MS,
  type ReplayLog,
  type RideEvent,
  type RoomSnapshot,
  type TelemetryReport,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { EventStore } from '../events/store.js';
import { ReplayStore } from '../replay/store.js';
import { RiderStore } from '../riders/store.js';
import { eastboundRoute, hostWithEvent, joinRider, json, makeClock, offset, setup } from '../testing.js';
import {
  LEADER_TRACKING_RESUME_RATIO,
  distanceToLeaderM,
  evaluateTrackingPaused,
  type TrackingPosition,
} from './leaderTracking.js';
import { staticRoutes } from './routeProvider.js';
import { RoomService } from './service.js';

describe('leaderTracking pure functions', () => {
  it('uses routeDistM difference when both are projected onto the route, otherwise haversine straight-line distance', () => {
    const a: TrackingPosition = { ...offset(0, 0), routeDistM: 1000 };
    const b: TrackingPosition = { ...offset(200, 0), routeDistM: 4500 }; // 彎路：直線 200 m，但路線里程差 3500 m
    expect(distanceToLeaderM(a, b)).toBe(3500);

    // 任一人不在路線上（routeDistM === null）改用直線距離
    const offRoute: TrackingPosition = { ...offset(1500, 0), routeDistM: null };
    expect(distanceToLeaderM(offRoute, a)).toBeCloseTo(1500, -1);
    expect(distanceToLeaderM(a, offRoute)).toBeCloseTo(1500, -1);
  });

  it('never pauses when leaderRiderId, radiusKm, or leaderPos is missing, or for the leader itself', () => {
    const farRider: TrackingPosition = { ...offset(50_000, 0), routeDistM: 50_000 };
    const leaderPos: TrackingPosition = { ...offset(0, 0), routeDistM: 0 };

    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: null,
        radiusKm: 2,
        riderPos: farRider,
        leaderPos,
        currentlyPaused: true,
      }),
    ).toBe(false);

    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm: null,
        riderPos: farRider,
        leaderPos,
        currentlyPaused: true,
      }),
    ).toBe(false);

    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm: 2,
        riderPos: farRider,
        leaderPos: null,
        currentlyPaused: true,
      }),
    ).toBe(false);

    // 領騎人永遠不暫停
    expect(
      evaluateTrackingPaused({
        riderId: 'r1',
        leaderRiderId: 'r1',
        radiusKm: 2,
        riderPos: farRider,
        leaderPos,
        currentlyPaused: true,
      }),
    ).toBe(false);
  });

  it('applies strict > radius to pause and <= 80% hysteresis to resume (route and straight-line)', () => {
    expect(LEADER_TRACKING_RESUME_RATIO).toBe(0.8);
    const leader: TrackingPosition = { ...offset(0, 0), routeDistM: 1000 };
    const radiusKm = 2; // 2000 m 暫停，1600 m 恢復

    // 剛好等於半徑（2000 m）不暫停
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(2000, 0), routeDistM: 3000 },
        leaderPos: leader,
        currentlyPaused: false,
      }),
    ).toBe(false);

    // 超過半徑（2001 m）→ 暫停
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(2001, 0), routeDistM: 3001 },
        leaderPos: leader,
        currentlyPaused: false,
      }),
    ).toBe(true);

    // 已暫停時回到 1800 m（介於 80% 與 100% 之間）→ 維持暫停（遲滯）
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(1800, 0), routeDistM: 2800 },
        leaderPos: leader,
        currentlyPaused: true,
      }),
    ).toBe(true);

    // 回到 1601 m → 仍暫停
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(1601, 0), routeDistM: 2601 },
        leaderPos: leader,
        currentlyPaused: true,
      }),
    ).toBe(true);

    // 回到剛好 1600 m（80%）→ 恢復追蹤
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(1600, 0), routeDistM: 2600 },
        leaderPos: leader,
        currentlyPaused: true,
      }),
    ).toBe(false);

    // 偏離路線（直線距離）：離領騎人 2500 m 暫停，回到 1500 m 恢復
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(0, 2500), routeDistM: null },
        leaderPos: leader,
        currentlyPaused: false,
      }),
    ).toBe(true);
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(0, 1800), routeDistM: null },
        leaderPos: leader,
        currentlyPaused: true,
      }),
    ).toBe(true);
    expect(
      evaluateTrackingPaused({
        riderId: 'r2',
        leaderRiderId: 'r1',
        radiusKm,
        riderPos: { ...offset(0, 1500), routeDistM: null },
        leaderPos: leader,
        currentlyPaused: true,
      }),
    ).toBe(false);
  });
});

describe('RoomService leader tracking integration', () => {
  const report = (dxM: number, dyM: number, ts: number): TelemetryReport => ({
    ts,
    ...offset(dxM, dyM),
    speedMps: 8,
    source: 'phone',
  });

  it('freezes paused rider position, skips replay & recap samples, excludes from groups, and resumes at 80%', async () => {
    const db = openDb(':memory:');
    const clock = makeClock();
    const events = new EventStore(db, clock.now);
    const riders = new RiderStore(db, clock.now);
    const replay = new ReplayStore(db);
    const sampled: { riderId: string; ts: number; lat: number }[] = [];

    const ev = events.create({
      title: '領騎測試',
      description: '',
      rules: [],
      meetingPoint: '捷運劍潭站',
      startsAt: clock.now(),
      endsAt: clock.now() + 3 * 3600_000,
      routeId: 'route-east',
      region: 'TW',
      leaderTrackingRadiusKm: 1, // 1 km 暫停，800 m 恢復
      privacyEndpointM: 0,
    });
    const leader = riders.create({ eventId: ev.id, name: '領騎' }).rider;
    const wing = riders.create({ eventId: ev.id, name: '偏離者' }).rider;
    events.update(ev.id, { leaderRiderId: leader.id });

    const room = new RoomService({
      events,
      riders,
      routes: staticRoutes([eastboundRoute()]),
      clock: clock.now,
      minBroadcastIntervalMs: 0,
      replay,
      onSample: (r, st, ts) => sampled.push({ riderId: r.id, ts, lat: st.lat }),
    });

    // t0：兩人都靠近起點（相距 100 m）→ 都正常追蹤
    const t0 = clock.now() + 10_000;
    clock.set(t0);
    room.ingest(leader, [report(500, 0, t0)]);
    room.ingest(wing, [report(600, 0, t0)]);

    const snap0 = room.snapshotFor(ev.id, null)!;
    const wing0 = snap0.states.find((s) => s.riderId === wing.id)!;
    expect(wing0.trackingPaused).toBe(false);
    expect(wing0.groupId).not.toBeNull();
    expect(sampled.filter((s) => s.riderId === wing.id)).toHaveLength(1);

    // t1（過 REPLAY_SAMPLE_MS）：wing 往北偏離 1500 m（超過 1 km）→ 進入暫停追蹤
    const t1 = t0 + REPLAY_SAMPLE_MS + 1000;
    clock.set(t1);
    const resPaused = room.ingest(wing, [report(600, 1500, t1)]);
    expect(resPaused).toMatchObject({ ok: true, accepted: 1 });
    room.ingest(leader, [report(550, 0, t1)]);

    const snap1 = room.snapshotFor(ev.id, null)!;
    const wing1 = snap1.states.find((s) => s.riderId === wing.id)!;
    expect(wing1.trackingPaused).toBe(true);
    // 快照位置與路線里程凍結在暫停前最後位置
    expect(wing1.lat).toBeCloseTo(wing0.lat, 6);
    expect(wing1.lng).toBeCloseTo(wing0.lng, 6);
    expect(wing1.routeDistM).toBe(wing0.routeDistM);
    // 不參與分組
    expect(wing1.groupId).toBeNull();
    expect(snap1.groups.flatMap((g) => g.riderIds)).toEqual([leader.id]);
    // 暫停期間不寫 recap sample
    expect(sampled.filter((s) => s.riderId === wing.id)).toHaveLength(1);
    // 暫停期間不寫進重播
    const frames1 = replay.load(ev.id).frames;
    const frameAtT1 = frames1.find((f) => f.t === t1);
    expect(frameAtT1).toBeDefined();
    expect(frameAtT1!.p.map((pt) => pt[0])).toEqual([leader.id]);

    // t2：wing 回到離領騎人 900 m（仍在 800 m 外，遲滯）→ 仍暫停
    const t2 = t1 + REPLAY_SAMPLE_MS + 1000;
    clock.set(t2);
    room.ingest(wing, [report(550, 900, t2)]);
    const snap2 = room.snapshotFor(ev.id, null)!;
    expect(snap2.states.find((s) => s.riderId === wing.id)!.trackingPaused).toBe(true);
    expect(sampled.filter((s) => s.riderId === wing.id)).toHaveLength(1);

    // t3：wing 回到離領騎人 700 m（<= 800 m，回到路線上）→ 解除暫停並恢復記錄
    const t3 = t2 + REPLAY_SAMPLE_MS + 1000;
    clock.set(t3);
    room.ingest(wing, [report(1200, 0, t3)]); // routeDistM ~1200, leader ~550 -> 650 m <= 800 m
    const snap3 = room.snapshotFor(ev.id, null)!;
    const wing3 = snap3.states.find((s) => s.riderId === wing.id)!;
    expect(wing3.trackingPaused).toBe(false);
    expect(wing3.routeDistM).toBeCloseTo(1200, -1);
    expect(wing3.groupId).not.toBeNull();
    expect(sampled.filter((s) => s.riderId === wing.id)).toHaveLength(2);
    const frameAtT3 = replay.load(ev.id).frames.find((f) => f.t === t3);
    expect(frameAtT3!.p.map((pt) => pt[0]).sort()).toEqual([leader.id, wing.id].sort());

    room.stop();
  });

  it('validates leaderRiderId on PATCH (400 invalid_leader), clears it when leader leaves or is removed, and unpauses paused riders', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx, { title: '別場活動' });
    ctx.clock.set(event.startsAt + 60_000);

    const a = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'LeaderA' })).data;
    const b = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'FollowerB' })).data;
    const stranger = (await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, { name: 'Stranger' })).data;

    // 不存在的車手或別場活動的車手 → 400 invalid_leader
    const badMissing = await ctx.app.request(
      API.event(event.id),
      json({ leaderRiderId: 'non-existent' }, { cookie }, 'PATCH'),
    );
    expect(badMissing.status).toBe(400);
    expect(await badMissing.json()).toMatchObject({ error: { code: 'invalid_leader' } });

    const badForeign = await ctx.app.request(
      API.event(event.id),
      json({ leaderRiderId: stranger.rider.id }, { cookie }, 'PATCH'),
    );
    expect(badForeign.status).toBe(400);
    expect(await badForeign.json()).toMatchObject({ error: { code: 'invalid_leader' } });

    // 建活動時帶 leaderRiderId 也回 400 invalid_leader
    const badCreate = await ctx.app.request(
      API.events,
      json(
        {
          title: 'Bad',
          description: '',
          rules: [],
          meetingPoint: '捷運劍潭站',
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          routeId: null,
          region: 'TW',
          leaderRiderId: a.rider.id,
        },
        { cookie },
      ),
    );
    expect(badCreate.status).toBe(400);
    expect(await badCreate.json()).toMatchObject({ error: { code: 'invalid_leader' } });

    // 合法設定領騎人與 1 km 半徑
    const okPatch = await ctx.app.request(
      API.event(event.id),
      json({ leaderRiderId: a.rider.id, leaderTrackingRadiusKm: 1 }, { cookie }, 'PATCH'),
    );
    expect(okPatch.status).toBe(200);
    expect((await okPatch.json()) as RideEvent).toMatchObject({
      leaderRiderId: a.rider.id,
      leaderTrackingRadiusKm: 1,
    });

    // 讓 FollowerB 偏離並進入暫停追蹤
    const t0 = ctx.clock.now();
    await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [report(500, 0, t0)] }, { authorization: `Bearer ${a.riderToken}` }),
    );
    await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [report(550, 0, t0)] }, { authorization: `Bearer ${b.riderToken}` }),
    );
    ctx.clock.advance(REPLAY_SAMPLE_MS + 1000);
    await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [report(550, 2000, ctx.clock.now())] }, { authorization: `Bearer ${b.riderToken}` }),
    );
    const snapPaused = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })
    ).json()) as RoomSnapshot;
    expect(snapPaused.states.find((s) => s.riderId === b.rider.id)!.trackingPaused).toBe(true);

    // 主辦人移除領騎人 A → leaderRiderId 清為 null，且原本暫停的 B 立即解除暫停
    expect((await ctx.app.request(API.eventRider(event.id, a.rider.id), { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    const evAfterRemove = (await (
      await ctx.app.request(API.event(event.id), { headers: { cookie } })
    ).json()) as RideEvent;
    expect(evAfterRemove.leaderRiderId).toBeNull();
    expect(evAfterRemove.leaderTrackingRadiusKm).toBe(1);

    const snapUnpaused = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })
    ).json()) as RoomSnapshot;
    expect(snapUnpaused.states.find((s) => s.riderId === b.rider.id)!.trackingPaused).toBe(false);

    // 改指定 B 為領騎人，B 自己退出（DELETE riderMe）→ leaderRiderId 也清為 null
    expect(
      (await ctx.app.request(API.event(event.id), json({ leaderRiderId: b.rider.id }, { cookie }, 'PATCH'))).status,
    ).toBe(200);
    expect(
      (await ctx.app.request(API.riderMe(event.id), { method: 'DELETE', headers: { authorization: `Bearer ${b.riderToken}` } })).status,
    ).toBe(204);
    const evAfterLeave = (await (
      await ctx.app.request(API.event(event.id), { headers: { cookie } })
    ).json()) as RideEvent;
    expect(evAfterLeave.leaderRiderId).toBeNull();

    // 確認重播沒有寫入 B 暫停期間的點
    const replayLog = (await (
      await ctx.app.request(API.eventReplay(event.id), { headers: { cookie } })
    ).json()) as ReplayLog;
    const pausedPoints = replayLog.frames.flatMap((f) => f.p).filter((pt) => pt[0] === b.rider.id && pt[3] === null);
    expect(pausedPoints).toEqual([]);
  });
});
