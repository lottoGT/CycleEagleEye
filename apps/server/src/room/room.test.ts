import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API,
  FREE_RIDE_HYSTERESIS_MS,
  RIDER_OFFLINE_AFTER_MS,
  TELEMETRY_OPENS_BEFORE_START_MS,
  type PairDeviceResponse,
  type ReplayLog,
  type RoomSnapshot,
  type ServerMessage,
  type TelemetryReport,
} from '@cgel/shared';
import { RoomService } from './service.js';
import { hostWithEvent, joinRider, json, offset, setup } from '../testing.js';

function report(dxM: number, ts: number, extra: Partial<TelemetryReport> = {}): TelemetryReport {
  return { ts, ...offset(dxM, 5), speedMps: 8, source: 'karoo', ...extra };
}

async function liveRoom(overrides = {}) {
  const ctx = setup();
  const host = await hostWithEvent(ctx, overrides);
  ctx.clock.set(host.event.startsAt + 60_000);
  const a = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'A' });
  const b = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'B' });
  const send = (token: string, reports: TelemetryReport[]) =>
    ctx.app.request(API.telemetry(host.event.id), json({ reports }, { authorization: `Bearer ${token}` }));
  const snapshot = async (init: RequestInit = {}, query = '') =>
    (await (await ctx.app.request(API.snapshot(host.event.id) + query, init)).json()) as RoomSnapshot;
  return { ...ctx, ...host, a: a.data, b: b.data, send, snapshot };
}

describe('telemetry over HTTP', () => {
  it('requires a rider token for this event and validates the batch', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    expect((await r.send('nope', [report(0, now)])).status).toBe(401);
    expect((await r.send(r.a.riderToken, [])).status).toBe(400);
    expect((await r.send(r.a.riderToken, Array.from({ length: 51 }, (_, i) => report(i, now - i)))).status).toBe(400);
  });

  it('accepts from 30 minutes before start until endsAt', async () => {
    const r = await liveRoom();
    const at = async (t: number) => {
      r.clock.set(t);
      return r.send(r.a.riderToken, [report(0, t)]);
    };
    const early = await at(r.event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS - 1);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ error: { code: 'ride_not_live' } });
    expect(await (await at(r.event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS)).json()).toEqual({
      accepted: 1,
      status: 'scheduled',
    });
    expect(await (await at(r.event.startsAt)).json()).toEqual({ accepted: 1, status: 'live' });
    const late = await at(r.event.endsAt);
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: { code: 'ride_ended' } });
  });

  it.each(['phone', 'karoo'] as const)('backfills %s batches on the rider clock without rewinding standings', async (source) => {
    const r = await liveRoom();
    let token = r.a.riderToken;
    if (source === 'karoo') {
      const paired = await r.app.request(API.pairDevice, json({ pairingCode: r.a.pairingCode }));
      token = ((await paired.json()) as PairDeviceResponse).riderToken;
    }
    const auth = { authorization: `Bearer ${token}` };
    const spec = `?t=${r.links.spectatorToken}`;
    const replay = async () => (await (await r.app.request(API.eventReplay(r.event.id) + spec)).json()) as ReplayLog;
    const start = r.clock.now();
    const fix = (sec: number) => report(sec * 10, start + sec * 1000, { source, hrBpm: 157, powerW: 244 });
    await r.app.request(API.riderMe(r.event.id), json({ shareMetrics: false }, auth, 'PATCH'));
    const zone = await r.app.request(API.riderPrivacyZones(r.event.id), json({
      zones: [{ ...offset(350, 5), radiusM: 100, label: 'test' }],
    }, auth, 'PUT'));
    expect(zone.status).toBe(200);
    await r.send(token, [fix(0)]);
    r.clock.advance(60_000);
    // Another rider has already contributed a frame during the outage.
    await r.send(r.b.riderToken, [report(150, start + 15_000)]);
    await r.send(token, [fix(50), fix(15)]);
    await r.send(token, [fix(60)]);
    const before = await r.snapshot({}, spec);
    const late = [fix(35), fix(20), fix(10)];
    await r.send(token, late);
    const log = await replay();
    expect(log.frames.map(f => f.t)).toEqual([...new Set(log.frames.map(f => f.t))].sort((a, b) => a - b));
    const at = (sec: number) => log.frames.find(f => f.t === start + sec * 1000)?.p ?? [];
    for (const sec of [0, 10, 15, 20, 50, 60]) {
      const own = at(sec).filter(p => p[0] === r.a.rider.id);
      expect(own).toHaveLength(1);
      expect(own[0]).toHaveLength(4);
      expect(own[0]![3]).toBeCloseTo(sec * 10, -1);
    }
    expect(at(15).map(p => p[0])).toContain(r.b.rider.id);
    expect(at(10).map(p => p[0])).not.toContain(r.b.rider.id);
    const rawPrivate = r.services.replay.load(r.event.id).frames.find(f => f.t === fix(35).ts);
    expect(rawPrivate?.p.find(p => p[0] === r.a.rider.id)?.[3]).toBeCloseTo(350, -1);
    expect(at(35).map(p => p[0])).not.toContain(r.a.rider.id);
    expect(before.states[0]).toMatchObject({ riderId: r.a.rider.id, rank: 1, lastSeenAt: fix(60).ts, hrBpm: null, powerW: null });
    expect((await r.snapshot({}, spec)).states).toEqual(before.states);
    await r.send(token, [...late, fix(15), fix(35), fix(60)]);
    expect(await replay()).toEqual(log);
  });

  it('merges into persisted frames on the five-second cadence without replacing a later fix', async () => {
    const r = await liveRoom();
    const t = r.clock.now();
    const peer = r.b.rider.id;
    const peerPoint = report(500, t);
    for (const sec of [0, 6, 12]) {
      r.services.replay.append(r.event.id, { t: t + sec * 1000, p: [[peer, peerPoint.lat, peerPoint.lng, 500]] });
    }
    r.clock.advance(30_000);
    const send = (sec: number) => r.send(r.a.riderToken, [report(sec * 10, t + sec * 1000)]);
    await send(30);
    await send(10);
    await send(5);
    await send(3);
    await send(10);
    const frames = r.services.replay.load(r.event.id).frames;
    expect(frames.map(f => (f.t - t) / 1000)).toEqual([0, 6, 12, 30]);
    const dist = (idx: number) => frames[idx]!.p.find(p => p[0] === r.a.rider.id)?.[3];
    expect(dist(0)).toBeUndefined();
    expect(dist(1)).toBeCloseTo(50, -1);
    expect(dist(2)).toBeCloseTo(100, -1);
    expect(dist(3)).toBeCloseTo(300, -1);
    for (const frame of frames.slice(0, 3)) {
      expect(frame.p.filter(p => p[0] === peer)).toEqual([[peer, peerPoint.lat, peerPoint.lng, 500]]);
    }
  });

  it('counts a newly backfilled report once and skips far-future reports', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    await r.send(r.a.riderToken, [report(100, now)]);
    const res = await r.send(r.a.riderToken, [report(50, now - 5000), report(200, now + 10 * 60_000), report(150, now + 1000)]);
    expect(await res.json()).toMatchObject({ accepted: 2 });
    const retry = await r.send(r.a.riderToken, [report(50, now - 5000)]);
    expect(await retry.json()).toMatchObject({ accepted: 0 });
  });
});

describe('room snapshot', () => {
  it('projects, ranks, groups and estimates or measures power', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    await r.app.request(
      API.riderMe(r.event.id),
      json({ shareHeartRate: false, sharePower: false }, { authorization: `Bearer ${r.a.riderToken}` }, 'PATCH'),
    );
    await r.send(r.a.riderToken, [report(1000, now - 1000), report(1010, now, { powerW: 240, hrBpm: 150 })]);
    await r.send(r.b.riderToken, [report(700, now)]);
    const snap = await r.snapshot({ headers: { cookie: r.cookie } });

    expect(snap.status).toBe('live');
    expect(snap.riders.map((x) => x.name)).toEqual(['A', 'B']);
    const [first, second] = snap.states;
    expect(first).toMatchObject({ riderId: r.a.rider.id, rank: 1, gapToLeaderM: 0, online: true, source: 'karoo' });
    expect(first!.routeDistM).toBeCloseTo(1010, -1);
    expect(second).toMatchObject({ riderId: r.b.rider.id, rank: 2 });
    expect(second!.gapToLeaderM).toBeCloseTo(310, -1);
    expect(second!.gapToLeaderS).toBe(Math.round(second!.gapToLeaderM! / 8));
    expect(snap.groups.map((g) => [g.label, g.riderIds])).toEqual([
      ['主集團', [r.a.rider.id]],
      ['落後集團', [r.b.rider.id]],
    ]);
    // 主辦人也看不到沒公開的心率功率
    expect(first).toMatchObject({ hrBpm: null, powerW: null, wPerKg: null });
  });

  it('marks estimated power and never invents heart rate', async () => {
    const r = await liveRoom();
    await r.app.request(API.riderMe(r.event.id), json({ shareMetrics: true }, { authorization: `Bearer ${r.a.riderToken}` }, 'PATCH'));
    const now = r.clock.now();
    await r.send(r.a.riderToken, [report(3000, now, { source: 'phone' })]); // 5% 上坡段
    const s = (await r.snapshot({}, `?t=${r.links.spectatorToken}`)).states[0]!;
    expect(s.powerEstimated).toBe(true);
    expect(s.powerW).toBeGreaterThan(300);
    expect(s.hrBpm).toBeNull();

    await r.send(r.a.riderToken, [report(3010, now + 1000, { powerW: 280 })]);
    const m = (await r.snapshot({}, `?t=${r.links.spectatorToken}`)).states[0]!;
    expect(m).toMatchObject({ powerW: 280, powerEstimated: false, wPerKg: 4.12 });
  });

  it('re-acquires the route when a rider reappears far behind their last position', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    await r.send(r.a.riderToken, [report(4000, now - 60_000)]);
    // 回到起點附近重新出現（例如模擬器重開、掉頭回去找人）
    await r.send(r.a.riderToken, [report(300, now)]);
    const s = (await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!;
    expect(s.routeDistM).not.toBeNull();
    expect(s.routeDistM!).toBeLessThan(400);
  });

  it('treats a GPS jump as unknown speed instead of estimating absurd power', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    // 不帶速度，伺服器由前後兩點推算：1 秒跳 3 km
    await r.send(r.a.riderToken, [report(100, now - 1000, { speedMps: undefined, source: 'phone' })]);
    await r.send(r.a.riderToken, [report(3100, now, { speedMps: undefined, source: 'phone' })]);
    const s = (await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!;
    expect(s.speedKph).toBeNull();
    expect(s.powerW).toBeNull();
  });

  it('keeps a stopped rider online through heartbeats', async () => {
    const r = await liveRoom();
    const rider = r.services.riders.listByEvent(r.event.id).find((x) => x.name === 'A')!;
    r.services.room.heartbeat(rider); // 還沒有定位：忽略
    await r.send(r.a.riderToken, [report(500, r.clock.now())]);
    r.clock.advance(RIDER_OFFLINE_AFTER_MS + 5_000);
    expect((await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!.online).toBe(false);
    r.services.room.heartbeat(rider);
    const s = (await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!;
    expect(s.online).toBe(true);
    expect(s.lastSeenAt).toBeLessThan(r.clock.now() - RIDER_OFFLINE_AFTER_MS);
  });

  it('enforces all four (shareHeartRate, sharePower) combinations for spectators, host, other riders and self', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    const c = (await joinRider(r.app, r.event.id, r.links.riderInviteToken, { name: 'C', shareHeartRate: true, sharePower: false })).data;
    const d = (await joinRider(r.app, r.event.id, r.links.riderInviteToken, { name: 'D', shareHeartRate: false, sharePower: true })).data;
    await r.app.request(
      API.riderMe(r.event.id),
      json({ shareHeartRate: false, sharePower: false }, { authorization: `Bearer ${r.a.riderToken}` }, 'PATCH'),
    );
    await r.app.request(
      API.riderMe(r.event.id),
      json({ shareHeartRate: true, sharePower: true }, { authorization: `Bearer ${r.b.riderToken}` }, 'PATCH'),
    );

    await r.send(r.a.riderToken, [report(500, now, { hrBpm: 160, powerW: 250 })]); // false, false
    await r.send(r.b.riderToken, [report(450, now, { hrBpm: 140, powerW: 200 })]); // true, true
    await r.send(c.riderToken, [report(400, now, { hrBpm: 155, powerW: 230 })]); // true, false
    await r.send(d.riderToken, [report(350, now, { hrBpm: 165, powerW: 270 })]); // false, true

    const stateOf = (snap: RoomSnapshot, id: string) => snap.states.find((s) => s.riderId === id)!;
    const spectator = await r.snapshot({}, `?t=${r.links.spectatorToken}`);
    const asHost = await r.snapshot({ headers: { cookie: r.cookie } });
    const asB = await r.snapshot({ headers: { authorization: `Bearer ${r.b.riderToken}` } });

    // 觀戰者、主辦人與其他車手都受四種開關組合約束
    for (const snap of [spectator, asHost, asB]) {
      expect(stateOf(snap, r.a.rider.id)).toMatchObject({ hrBpm: null, powerW: null, wPerKg: null, powerEstimated: false });
      expect(stateOf(snap, r.b.rider.id)).toMatchObject({ hrBpm: 140, powerW: 200 });
      expect(stateOf(snap, r.b.rider.id).wPerKg).not.toBeNull();
      expect(stateOf(snap, c.rider.id)).toMatchObject({ hrBpm: 155, powerW: null, wPerKg: null, powerEstimated: false });
      expect(stateOf(snap, d.rider.id)).toMatchObject({ hrBpm: null, powerW: 270 });
      expect(stateOf(snap, d.rider.id).wPerKg).not.toBeNull();
    }

    // 車手本人不管怎麼關都看得到自己的心率與功率
    const asA = await r.snapshot({ headers: { authorization: `Bearer ${r.a.riderToken}` } });
    const asC = await r.snapshot({ headers: { authorization: `Bearer ${c.riderToken}` } });
    const asD = await r.snapshot({ headers: { authorization: `Bearer ${d.riderToken}` } });
    expect(stateOf(asA, r.a.rider.id)).toMatchObject({ hrBpm: 160, powerW: 250 });
    expect(stateOf(asC, c.rider.id)).toMatchObject({ hrBpm: 155, powerW: 230 });
    expect(stateOf(asD, d.rider.id)).toMatchObject({ hrBpm: 165, powerW: 270 });
  });

  it('populates cadenceRpm from the latest telemetry, returns null when absent, and hides it when shareMetrics is false', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    const c = (await joinRider(r.app, r.event.id, r.links.riderInviteToken, { name: 'C', shareMetrics: false })).data;

    // A 有迴轉、B 沒帶迴轉、C 有迴轉但 shareMetrics=false
    await r.send(r.a.riderToken, [report(500, now, { cadenceRpm: 92 })]);
    await r.send(r.b.riderToken, [report(450, now)]);
    await r.send(c.riderToken, [report(400, now, { cadenceRpm: 88 })]);

    const stateOf = (snap: RoomSnapshot, id: string) => snap.states.find((s) => s.riderId === id)!;
    const spectator = await r.snapshot({}, `?t=${r.links.spectatorToken}`);
    const asHost = await r.snapshot({ headers: { cookie: r.cookie } });
    const asB = await r.snapshot({ headers: { authorization: `Bearer ${r.b.riderToken}` } });

    for (const snap of [spectator, asHost, asB]) {
      expect(stateOf(snap, r.a.rider.id).cadenceRpm).toBe(92);
      expect(stateOf(snap, r.b.rider.id).cadenceRpm).toBeNull();
      expect(stateOf(snap, c.rider.id).cadenceRpm).toBeNull();
    }

    // C 本人仍看得到自己的迴轉
    const asC = await r.snapshot({ headers: { authorization: `Bearer ${c.riderToken}` } });
    expect(stateOf(asC, c.rider.id).cadenceRpm).toBe(88);

    // 0 rpm 是有效數值（滑行），不可誤判成 null；下一筆沒帶迴轉時回到 null
    await r.send(r.a.riderToken, [report(510, now + 1000, { cadenceRpm: 0 })]);
    expect(stateOf(await r.snapshot({}, `?t=${r.links.spectatorToken}`), r.a.rider.id).cadenceRpm).toBe(0);
    await r.send(r.a.riderToken, [report(520, now + 2000)]);
    expect(stateOf(await r.snapshot({}, `?t=${r.links.spectatorToken}`), r.a.rider.id).cadenceRpm).toBeNull();
  });

  it('estimates power from rider height and weight instead of avatar CdA', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    const tall = (
      await joinRider(r.app, r.event.id, r.links.riderInviteToken, {
        name: 'Tall',
        avatarId: 'letter',
        heightCm: 195,
        weightKg: 90,
      })
    ).data;
    const small = (
      await joinRider(r.app, r.event.id, r.links.riderInviteToken, {
        name: 'Small',
        avatarId: 'letter',
        heightCm: 155,
        weightKg: 50,
      })
    ).data;
    await r.send(tall.riderToken, [report(1000, now, { speedMps: 10, source: 'phone' })]);
    await r.send(small.riderToken, [report(1000, now, { speedMps: 10, source: 'phone' })]);
    const snap = await r.snapshot({}, `?t=${r.links.spectatorToken}`);
    const sTall = snap.states.find((s) => s.riderId === tall.rider.id)!;
    const sSmall = snap.states.find((s) => s.riderId === small.rider.id)!;
    expect(sTall.powerEstimated).toBe(true);
    expect(sSmall.powerEstimated).toBe(true);
    expect(sTall.powerW!).toBeGreaterThan(sSmall.powerW!);
  });

  it('uses free mode and still ranks/groups riders when the event has no route', async () => {
    const r = await liveRoom({ routeId: null });
    await r.send(r.a.riderToken, [report(500, r.clock.now())]);
    const snap = await r.snapshot({ headers: { cookie: r.cookie } });
    expect(snap.rankingMode).toBe('free');
    expect(snap.states[0]).toMatchObject({
      routeDistM: null,
      riddenM: 0,
      rank: 1,
      gapToLeaderM: 0,
      groupId: 'g1',
      powerW: null,
    });
    expect(snap.states[0]!.lat).toBeCloseTo(offset(500, 5).lat, 6);
    expect(snap.groups).toEqual([
      { id: 'g1', label: '主集團', riderIds: [r.a.rider.id], leadRouteDistM: 0, gapToAheadM: 0 },
    ]);
  });

  it('rejects snapshot requests without a valid credential for this event', async () => {
    const r = await liveRoom();
    expect((await r.app.request(API.snapshot(r.event.id))).status).toBe(401);
    expect((await r.app.request(API.snapshot(r.event.id) + `?t=${r.links.riderInviteToken}`)).status).toBe(401);
  });

  it('serves the event route to riders, spectators and the host, and to nobody else', async () => {
    const r = await liveRoom();
    const url = API.eventRoute(r.event.id);
    expect((await r.app.request(url)).status).toBe(401);
    expect((await r.app.request(`${url}?t=wrong`)).status).toBe(401);

    const asSpectator = await r.app.request(`${url}?t=${r.links.spectatorToken}`);
    expect(asSpectator.status).toBe(200);
    expect(await asSpectator.json()).toMatchObject({ id: 'route-east', name: 'East' });
    const asRider = await r.app.request(url, { headers: { authorization: `Bearer ${r.a.riderToken}` } });
    expect(asRider.status).toBe(200);
    expect((await r.app.request(url, { headers: { cookie: r.cookie } })).status).toBe(200);
    // 路線的主要 API 仍然只給主辦人
    expect((await r.app.request(API.route('route-east') + `?t=${r.links.spectatorToken}`)).status).toBe(401);
  });

  it('serves a thinned route when maxPoints is given, and 400 for values outside 2..100000', async () => {
    const r = await liveRoom();
    const url = API.eventRoute(r.event.id);

    const ok = await r.app.request(`${url}?maxPoints=3`, { headers: { cookie: r.cookie } });
    expect(ok.status).toBe(200);
    const thinned = (await ok.json()) as { points: unknown[] };
    expect(thinned.points.length).toBeLessThanOrEqual(3);

    expect((await r.app.request(`${url}?maxPoints=1`, { headers: { cookie: r.cookie } })).status).toBe(400);
    expect((await r.app.request(`${url}?maxPoints=abc`, { headers: { cookie: r.cookie } })).status).toBe(400);
  });

  it('answers 404 for the route of an event that has none', async () => {
    const r = await liveRoom({ routeId: null });
    const res = await r.app.request(API.eventRoute(r.event.id), { headers: { cookie: r.cookie } });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'route_not_found' } });
  });
});

describe('room broadcast', () => {
  afterEach(() => vi.useRealTimers());

  it('throttles snapshots to one per interval per room and sends ride_ended at endsAt', async () => {
    vi.useFakeTimers();
    const r = await liveRoom();
    const room = new RoomService({
      events: r.services.events,
      riders: r.services.riders,
      routes: r.services.routes,
      clock: r.clock.now,
      minBroadcastIntervalMs: 1000,
    });
    const got: ServerMessage[] = [];
    room.subscribe(r.event.id, { role: 'spectator', riderId: null, send: (m) => got.push(m), close: () => {} });
    const rider = r.services.riders.get(r.a.rider.id)!;

    for (let i = 0; i < 5; i++) {
      r.clock.advance(100);
      room.ingest(rider, [report(i * 10, r.clock.now())]);
    }
    expect(got.filter((m) => m.type === 'snapshot')).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(got.filter((m) => m.type === 'snapshot')).toHaveLength(2);

    r.clock.set(r.event.endsAt);
    room.tick();
    room.tick();
    expect(got.filter((m) => m.type === 'ride_ended')).toEqual([{ type: 'ride_ended', endedAt: r.event.endsAt }]);
    expect(got.at(-2)).toMatchObject({ type: 'snapshot', snapshot: { status: 'ended' } });
    room.stop();
  });

  it('redacts cadenceRpm in broadcast snapshots for other subscribers when shareMetrics is false', async () => {
    const r = await liveRoom();
    const hidden = (await joinRider(r.app, r.event.id, r.links.riderInviteToken, { name: 'Hidden', shareMetrics: false }))
      .data;
    const room = new RoomService({
      events: r.services.events,
      riders: r.services.riders,
      routes: r.services.routes,
      clock: r.clock.now,
      minBroadcastIntervalMs: 0,
    });
    const specMsgs: ServerMessage[] = [];
    const selfMsgs: ServerMessage[] = [];
    room.subscribe(r.event.id, { role: 'spectator', riderId: null, send: (m) => specMsgs.push(m), close: () => {} });
    room.subscribe(r.event.id, {
      role: 'rider',
      riderId: hidden.rider.id,
      send: (m) => selfMsgs.push(m),
      close: () => {},
    });

    const riderObj = r.services.riders.get(hidden.rider.id)!;
    room.ingest(riderObj, [report(200, r.clock.now(), { cadenceRpm: 85 })]);

    const specSnap = specMsgs.find((m) => m.type === 'snapshot');
    const selfSnap = selfMsgs.find((m) => m.type === 'snapshot');
    expect(specSnap?.type === 'snapshot' && specSnap.snapshot.states[0]?.cadenceRpm).toBeNull();
    expect(selfSnap?.type === 'snapshot' && selfSnap.snapshot.states[0]?.cadenceRpm).toBe(85);
    room.stop();
  });
});

describe('free-ride riddenM and rankingMode switching', () => {
  const offReport = (dxM: number, ts: number, dyM = 500, extra: Partial<TelemetryReport> = {}): TelemetryReport => ({
    ts,
    ...offset(dxM, dyM),
    speedMps: 8,
    source: 'karoo',
    ...extra,
  });

  it.each([0, undefined])('keeps stationary GPS drift private with speed %s, then counts a slow departure', async (speedMps) => {
    const r = await liveRoom({ privacyEndpointM: 300 });
    const spec = `?t=${r.links.spectatorToken}`;
    const sendStep = (x: number) => offReport(x, r.clock.advance(5000), 500, { speedMps });
    for (let batch = 0; batch < 3; batch++) {
      const fixes = Array.from({ length: 40 }, (_, i) => sendStep([0, 8, 2, -7][i % 4]!));
      expect((await r.send(r.a.riderToken, fixes)).status).toBe(200);
    }
    const own = await r.snapshot({ headers: { authorization: `Bearer ${r.a.riderToken}` } });
    expect(own.states[0]!.riddenM).toBeLessThan(300);
    expect((await r.snapshot({}, spec)).states.length).toBe(0);
    const replay = await r.app.request(API.eventReplay(r.event.id) + spec);
    expect(((await replay.json()) as ReplayLog).frames.length).toBe(0);
    for (let batch = 0; batch < 2; batch++) {
      await r.send(r.a.riderToken, Array.from({ length: 40 }, (_, i) => sendStep((batch * 40 + i) * 5)));
    }
    expect((await r.snapshot({}, spec)).states[0]?.riddenM).toBeGreaterThan(300);
  });

  it('accumulates riddenM starting at 0, ignoring drift < 3 m and overspeed jumps, but counting valid post-gap moves', async () => {
    const r = await liveRoom();
    const t0 = r.clock.now();
    // 第一筆：riddenM = 0
    await r.send(r.a.riderToken, [offReport(0, t0)]);
    expect((await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!.riddenM).toBe(0);

    // 靜止 GPS 飄移 2 m（< 3 m）：不累加
    r.clock.advance(2000);
    await r.send(r.a.riderToken, [offReport(2, r.clock.now())]);
    expect((await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!.riddenM).toBe(0);

    // 正常前進 100 m（10 秒，10 m/s <= 30 m/s）：累加
    r.clock.advance(10_000);
    await r.send(r.a.riderToken, [offReport(102, r.clock.now())]);
    expect((await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!.riddenM).toBeCloseTo(100, 0);

    // GPS 跳點 500 m / 1 秒（500 m/s > 30 m/s，即使裝置回報 speedMps=8）：不累加
    r.clock.advance(1000);
    await r.send(r.a.riderToken, [offReport(602, r.clock.now(), 500, { speedMps: 8 })]);
    expect((await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!.riddenM).toBeCloseTo(100, 0);

    // 斷訊 90 秒後移動 450 m（5 m/s <= 30 m/s，不設 speedMps）：速度合理仍要累加
    r.clock.advance(90_000);
    await r.send(r.a.riderToken, [offReport(1052, r.clock.now(), 500, { speedMps: undefined, source: 'phone' })]);
    expect((await r.snapshot({ headers: { cookie: r.cookie } })).states[0]!.riddenM).toBeCloseTo(550, -1);
  });

  it('keeps the last route rank after both riders leave, even when ridden distance reverses the order', async () => {
    const r = await liveRoom();
    const snap = () => r.snapshot({ headers: { cookie: r.cookie } });
    await r.send(r.a.riderToken, [report(3200, r.clock.now())]);
    await r.send(r.b.riderToken, [report(3000, r.clock.now())]);
    for (let i = 0; i < 6; i++) {
      const t = r.clock.advance(20_000);
      await r.send(r.a.riderToken, [offReport(3200, t, 150)]);
      await r.send(r.b.riderToken, [offReport(3000 + i * 120, t, 200)]);
      expect((await snap()).rankingMode).toBe('route');
    }
    const { states, groups } = await snap();
    expect(groups).toEqual([]);
    expect(states[0]).toMatchObject({ riderId: r.a.rider.id, routeDistM: null, rank: 1, groupId: null });
    expect(states[0]).toHaveProperty('lastRouteDistM', expect.closeTo(3200, -1));
    expect(states[1]!.riddenM!).toBeGreaterThan(states[0]!.riddenM!);
    await r.send(r.b.riderToken, [report(3650, r.clock.advance(10_000))]);
    const lead = (await snap()).states[0]!;
    expect(lead.riderId).toBe(r.b.rider.id);
    expect(lead).not.toHaveProperty('lastRouteDistM');
  });

  it('does not disclose a private projection when the first public fix is off-route', async () => {
    const r = await liveRoom({ privacyEndpointM: 300 });
    await r.send(r.a.riderToken, [report(2000, r.clock.now()), offReport(2000, r.clock.advance(25_000))]);
    const own = await r.snapshot({ headers: { authorization: `Bearer ${r.a.riderToken}` } });
    const other = await r.snapshot({ headers: { cookie: r.cookie } });
    expect(own.states[0]).toHaveProperty('lastRouteDistM');
    expect(other.states[0]).not.toHaveProperty('lastRouteDistM');
    expect(other.states[0]?.rank).toBeNull();
  });

  it('switches to free mode only after off-route ratio > 0.5 continuously for FREE_RIDE_HYSTERESIS_MS, and back at >= 0.7', async () => {
    const r = await liveRoom();
    const c = (await joinRider(r.app, r.event.id, r.links.riderInviteToken, { name: 'C' })).data;
    const snap = () => r.snapshot({ headers: { cookie: r.cookie } });
    // 連續推進時間並送出所有車手位置，確保途中沒有人因超過 RIDER_OFFLINE_AFTER_MS 而離線
    const step = async (totalMs: number, sendAll: (now: number) => Promise<void>) => {
      let left = totalMs;
      while (left > 0) {
        const dt = Math.min(left, 20_000);
        r.clock.advance(dt);
        await sendAll(r.clock.now());
        await snap();
        left -= dt;
      }
    };

    // 只有 1 位在線車手離線（< 2 人）：維持 route
    await r.send(r.a.riderToken, [offReport(0, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('route');
    let dx = 100;
    await step(FREE_RIDE_HYSTERESIS_MS + 1000, async (now) => {
      dx += 50;
      await r.send(r.a.riderToken, [offReport(dx, now)]);
    });
    expect((await snap()).rankingMode).toBe('route');

    // 2 位車手中只有 1 位不在路線上（0.5，不超過 0.5）：不切
    await r.send(r.b.riderToken, [report(500, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('route');
    await step(FREE_RIDE_HYSTERESIS_MS + 1000, async (now) => {
      dx += 50;
      await r.send(r.a.riderToken, [offReport(dx, now)]);
      await r.send(r.b.riderToken, [report(500 + dx / 5, now)]);
    });
    expect((await snap()).rankingMode).toBe('route');

    // 3 位中 2 位不在路線上（2/3 > 0.5）：開始計時，剛超過不切
    await r.send(c.riderToken, [offReport(0, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('route');

    // 過 30 秒仍維持 route
    await step(30_000, async (now) => {
      dx += 50;
      await r.send(r.a.riderToken, [offReport(dx, now)]);
      await r.send(r.b.riderToken, [report(600 + dx / 5, now)]);
      await r.send(c.riderToken, [offReport(dx / 2, now)]);
    });
    expect((await snap()).rankingMode).toBe('route');

    // 比例回落（c 離線，剩 1/2 沒有路線里程）：重置計時。曾上路線者離開後仍有最後里程。
    r.clock.advance(RIDER_OFFLINE_AFTER_MS + 1);
    await r.send(r.a.riderToken, [offReport(dx + 30, r.clock.now())]);
    await r.send(r.b.riderToken, [report(750, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('route');

    // 再次 2/3 不在路線上：需要重新滿 60 秒才切
    r.clock.advance(5_000);
    await r.send(r.a.riderToken, [offReport(dx + 60, r.clock.now())]);
    await r.send(r.b.riderToken, [report(800, r.clock.now())]);
    await r.send(c.riderToken, [offReport(dx / 2 + 30, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('route');

    // 59 秒時還沒切
    await step(FREE_RIDE_HYSTERESIS_MS - 1000, async (now) => {
      dx += 40;
      await r.send(r.a.riderToken, [offReport(dx + 60, now)]);
      await r.send(r.b.riderToken, [report(850 + dx / 10, now)]);
      await r.send(c.riderToken, [offReport(dx / 2 + 60, now)]);
    });
    expect((await snap()).rankingMode).toBe('route');

    // 滿 60 秒 → 切到 free，並依 riddenM 排名
    r.clock.advance(1000);
    await r.send(r.a.riderToken, [offReport(dx + 70, r.clock.now())]);
    await r.send(r.b.riderToken, [report(1010, r.clock.now())]);
    await r.send(c.riderToken, [offReport(dx / 2 + 70, r.clock.now())]);
    const freeSnap = await snap();
    expect(freeSnap.rankingMode).toBe('free');
    expect(freeSnap.states.every((s) => s.rank !== null)).toBe(true);
    expect(freeSnap.groups.length).toBeGreaterThanOrEqual(1);

    // 回到路線：2/3 = 0.667 < 0.7 不會切回 route
    await step(FREE_RIDE_HYSTERESIS_MS + 5_000, async (now) => {
      dx += 40;
      await r.send(r.a.riderToken, [offReport(dx + 100, now)]);
      await r.send(r.b.riderToken, [report(1100 + dx / 10, now)]);
      await r.send(c.riderToken, [report(1110 + dx / 10, now)]);
    });
    expect((await snap()).rankingMode).toBe('free');

    // 3/3 = 1.0 >= 0.7：剛達標不切，59 秒還沒切，滿 60 秒切回 route
    r.clock.advance(5_000);
    await r.send(r.a.riderToken, [report(1300, r.clock.now())]);
    await r.send(r.b.riderToken, [report(1280, r.clock.now())]);
    await r.send(c.riderToken, [report(1290, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('free');
    await step(FREE_RIDE_HYSTERESIS_MS - 1000, async (now) => {
      dx += 30;
      await r.send(r.a.riderToken, [report(1350 + dx / 10, now)]);
      await r.send(r.b.riderToken, [report(1330 + dx / 10, now)]);
      await r.send(c.riderToken, [report(1340 + dx / 10, now)]);
    });
    expect((await snap()).rankingMode).toBe('free');
    r.clock.advance(1000);
    await r.send(r.a.riderToken, [report(1610, r.clock.now())]);
    await r.send(r.b.riderToken, [report(1590, r.clock.now())]);
    await r.send(c.riderToken, [report(1600, r.clock.now())]);
    expect((await snap()).rankingMode).toBe('route');
  });
});

describe('calibrated power estimation in RoomService', () => {
  it('fuses device elevation to suppress DEM stair-steps and zeroes stationary GPS speed drift', async () => {
    const r = await liveRoom();
    await r.app.request(API.riderMe(r.event.id), json({ sharePower: true }, { authorization: `Bearer ${r.a.riderToken}` }, 'PATCH'));
    await r.app.request(API.riderMe(r.event.id), json({ sharePower: true }, { authorization: `Bearer ${r.b.riderToken}` }, 'PATCH'));
    const t0 = r.clock.now();

    // 路線在 2500 m 後轉為 5% 上坡（9 m/s 純 5% 約 524 W）；A 的裝置回報穩定平路海拔（10 m），B 不帶海拔只看路線 DEM
    for (let step = 0; step <= 6; step++) {
      const dx = 2500 + step * 45;
      await r.send(r.a.riderToken, [report(dx, t0 + step * 5000, { speedMps: 9, eleM: 10, source: 'phone' })]);
      await r.send(r.b.riderToken, [report(dx, t0 + step * 5000, { speedMps: 9, source: 'phone' })]);
    }
    const snap = await r.snapshot({}, `?t=${r.links.spectatorToken}`);
    const stateA = snap.states.find((s) => s.riderId === r.a.rider.id)!;
    const stateB = snap.states.find((s) => s.riderId === r.b.rider.id)!;
    expect(stateA.powerEstimated).toBe(true);
    expect(stateA.powerW!).toBeLessThan(stateB.powerW! - 200);

    // 停紅燈（位移 < 3 m），但手機 GPS 仍飄出 6.5 km/h（1.8 m/s）：估算功率應歸零
    await r.send(r.a.riderToken, [report(2771, t0 + 35_000, { speedMps: 1.8, eleM: 10, source: 'phone' })]);
    const stopped = (await r.snapshot({}, `?t=${r.links.spectatorToken}`)).states.find((s) => s.riderId === r.a.rider.id)!;
    expect(stopped).toMatchObject({ powerW: 0, powerEstimated: true, wPerKg: 0 });
  });
});

it('separates snapshot polling and heartbeats from position freshness, and recovers on a new fix', async () => {
  const r = await liveRoom();
  const who = r.a.rider;
  const snap = async () => (await r.snapshot({ headers: { authorization: `Bearer ${r.a.riderToken}` } })).states[0]!;
  const ts = r.clock.now();
  await r.send(r.a.riderToken, [report(600, ts, { speedMps: 4, powerW: 192, hrBpm: 140, cadenceRpm: 90 })]);
  r.clock.advance(45_000);
  expect(await snap()).toMatchObject({ online: false, powerW: 192, hrBpm: 140 });
  expect((await snap()).online).toBe(false);
  r.clock.advance(1);
  r.services.room.heartbeat(who);
  expect(await snap()).toMatchObject({
    online: true, lastSeenAt: ts, speedKph: null, powerW: null, powerEstimated: false, hrBpm: null,
    cadenceRpm: null, wPerKg: null, rank: 1,
  });
  r.clock.set(ts + 240_000);
  r.services.room.heartbeat(who);
  expect(await snap()).toMatchObject({ online: true, speedKph: null, lastSeenAt: ts });
  await r.send(r.a.riderToken, [report(800, r.clock.now(), { speedMps: 5, powerW: 100 })]);
  expect(await snap()).toMatchObject({ online: true, speedKph: 18, powerW: 100 });
});

describe('live-only device latency correction', () => {
  it('aligns a 9 s late Karoo and phone without moving the recorded fix', async () => {
    const r = await liveRoom();
    const now = r.clock.now();
    await r.send(r.b.riderToken, [report(1000, now - 9000, { speedMps: 10 })]);
    await r.send(r.a.riderToken, [report(1090, now, { source: 'phone', speedMps: 10 })]);
    const snap = await r.snapshot({}, `?t=${r.links.spectatorToken}`);
    expect(snap.states[1]?.gapToLeaderM).toBeLessThan(1);
    expect(snap.groups).toHaveLength(1);
    expect(snap.states.find(s => s.riderId === r.b.rider.id)).toMatchObject({
      ...offset(1000, 5), riddenM: 0, routeDistM: expect.closeTo(1000, -1),
      displayPosition: { routeDistM: expect.closeTo(1090, -1) },
    });
    expect(r.services.replay.load(r.event.id).frames[0]?.p[0]?.[3]).toBeCloseTo(1000, -1);
  });

  it('caps a free ride at 15 seconds, requires heading and stops on offline fixes', async () => {
    const r = await liveRoom({ routeId: null });
    const now = r.clock.now();
    await r.send(r.a.riderToken, [report(0, now - 25000, { speedMps: 10, headingDeg: 90 })]);
    await r.send(r.b.riderToken, [report(0, now - 25000, { speedMps: 10 })]);
    const snap = () => r.snapshot({}, `?t=${r.links.spectatorToken}`);
    const { states } = await snap();
    expect(states[0]).toMatchObject({ riderId: r.a.rider.id, displayPosition: {
      lng: expect.closeTo(offset(150).lng, 5), routeDistM: null,
    } });
    expect(states[1]).not.toHaveProperty('displayPosition');
    r.clock.advance(6000);
    expect((await snap()).states.every(s => !('displayPosition' in s))).toBe(true);
  });

  it.each([null, 'route-east'])('blocks even a projection passing straight through a zone (route %s)', async routeId => {
    const r = await liveRoom({ routeId });
    const t = r.clock.now();
    const auth = { authorization: `Bearer ${r.a.riderToken}` };
    const spec = `?t=${r.links.spectatorToken}`;
    await r.send(r.a.riderToken, [report(500, t - 15000, { speedMps: 20, headingDeg: 90 })]);
    expect((await r.snapshot({}, spec)).states[0]).toHaveProperty('displayPosition');
    const res = await r.app.request(API.riderPrivacyZones(r.event.id), json({
      zones: [{ ...offset(650), radiusM: 100, label: 'private-zone' }],
    }, auth, 'PUT'));
    expect(res.status).toBe(200);
    const blocked = await r.snapshot({}, spec);
    expect(blocked.states[0]).not.toHaveProperty('displayPosition');
    expect(JSON.stringify(blocked)).not.toContain('private-zone');
    await r.send(r.a.riderToken, [report(650, t)]);
    r.clock.advance(4000);
    const frozen = (await r.snapshot({}, spec)).states[0];
    expect(frozen).toMatchObject({ ...offset(500, 5), groupId: null });
    expect(frozen).not.toHaveProperty('displayPosition');
  });
});

describe('live groups', () => {
  it('keeps a phone (3 s) and Karoo (8 s) together despite a late 300 m start', async () => {
    const r = await liveRoom({ routeId: null });
    const start = r.clock.now();
    for (let sec = 0; sec <= 96; sec++) {
      const t = r.clock.set(start + sec * 1000);
      const fix = { speedMps: 10, headingDeg: 90 };
      if (sec % 3 === 0) await r.send(r.a.riderToken, [report(sec * 10, t, { ...fix, source: 'phone' })]);
      if (sec >= 30 && (sec - 30) % 8 === 0) await r.send(r.b.riderToken, [report(sec * 10, t, fix)]);
      if (sec < 30) continue;
      const snap = r.services.room.snapshotFor(r.event.id, null)!;
      expect(snap.groups.map(g => g.riderIds.length)).toEqual([2]);
      expect(snap.states[1]?.gapToLeaderM).toBeCloseTo(300, 0);
    }
  });

  it('counts only consecutive new fixes, independently of requests and rank swaps', async () => {
    const r = await liveRoom();
    const snap = () => r.services.room.snapshotFor(r.event.id, null)!.groups.length;
    const step = async (gap: number) => {
      const t = r.clock.advance(1000);
      await r.send(r.a.riderToken, [report(1000, t, { speedMps: 0 })]);
      await r.send(r.b.riderToken, [report(1000 + gap, t, { speedMps: 0 })]);
      return snap();
    };
    expect(await step(10)).toBe(1);
    expect(await step(110)).toBe(1);
    expect([snap(), snap(), snap()]).toEqual([1, 1, 1]);
    expect(await step(-90)).toBe(1);
    for (const expected of [1, 1, 2]) expect(await step(-110)).toBe(expected);
    expect(await step(-90)).toBe(2);
    expect(await step(-110)).toBe(2);
    for (const expected of [2, 2, 1]) expect(await step(-90)).toBe(expected);
  });

  it('uses physical proximity after leaving the route and preserves last public progress', async () => {
    const r = await liveRoom();
    const t = r.clock.now();
    await r.send(r.a.riderToken, [report(1500, t)]);
    await r.send(r.b.riderToken, [report(1000, t)]);
    const off = r.clock.advance(25000);
    await r.send(r.a.riderToken, [report(1500, off, offset(1500, 200))]);
    await r.send(r.b.riderToken, [report(1400, off, offset(1400, 200))]);
    const snap = r.services.room.snapshotFor(r.event.id, null)!;
    expect(snap.groups.map(g => g.riderIds.length)).toEqual([2]);
    expect(snap.states[1]).toMatchObject({ routeDistM: null, lastRouteDistM: expect.closeTo(1000, -1) });
  });
});

it('starts the ride clock on the first public position, even for a late viewer', async () => {
  const r = await liveRoom({ privacyEndpointM: 300 });
  const snap = () => r.services.room.snapshotFor(r.event.id, null);
  await r.send(r.a.riderToken, [report(0, r.clock.now())]);
  expect(snap()).toHaveProperty('firstPublicAt', null);
  expect(r.services.room.snapshotFor(r.event.id, r.a.rider.id)).toHaveProperty('firstPublicAt', null);
  const start = r.clock.advance(40000);
  await r.send(r.a.riderToken, [report(400, start)]);
  await r.send(r.a.riderToken, [report(450, r.clock.advance(5000))]);
  expect(snap()).toHaveProperty('firstPublicAt', start);
});

it('never extrapolates across the leader tracking radius or past the route end', async () => {
  const r = await liveRoom();
  const t = r.clock.now();
  r.services.events.update(r.event.id, { leaderRiderId: r.a.rider.id, leaderTrackingRadiusKm: 1 });
  await r.send(r.a.riderToken, [report(1000, t)]);
  await r.send(r.b.riderToken, [report(1950, t - 10000)]);
  const snap = () => r.services.room.snapshotFor(r.event.id, null)!;
  const wing = snap().states.find(s => s.riderId === r.b.rider.id);
  expect(wing?.trackingPaused).toBe(false);
  expect(wing).not.toHaveProperty('displayPosition');
  await r.send(r.a.riderToken, [report(4950, r.clock.advance(180000))]);
  r.clock.advance(15000);
  expect(snap().states.find(s => s.riderId === r.a.rider.id)).toMatchObject({
    displayPosition: { routeDistM: r.services.routes.getRoute('route-east')!.points.at(-1)!.distM },
  });
});
