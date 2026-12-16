import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  DEFAULT_MAX_RIDERS,
  DEFAULT_RIDER_WEIGHT_KG,
  LETTER_AVATAR_ID,
  RIDER_COLORS,
  WS_PATH,
  type EventLinks,
  type HostRider,
  type JoinEventResponse,
  type PairDeviceResponse,
  type RideEvent,
  type Rider,
  type RoomSnapshot,
  type ServerMessage,
  type TrackerInfoResponse,
} from '@cgel/shared';
import { migrate, openDb } from '../db.js';
import { EventStore } from '../events/store.js';
import { staticRoutes } from '../room/routeProvider.js';
import { startServer, type RunningServer } from '../server.js';
import { eastboundRoute, eventBody, hostWithEvent, joinRider, json, makeClock, offset, PASSCODE, setup } from '../testing.js';
import { RiderStore } from './store.js';

describe('riders', () => {
  it('joins with avatar defaults, a join-order color and a 6-digit pairing code', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const a = await joinRider(ctx.app, event.id, links.riderInviteToken);
    expect(a.res.status).toBe(201);
    expect(a.data.rider).toMatchObject({
      name: 'Luo',
      avatarId: 'wolf_68',
      heightCm: null,
      weightKg: 68,
      ftpW: 255,
      color: RIDER_COLORS[0],
      shareHeartRate: true,
      sharePower: true,
      shareMetrics: true,
    });
    expect(a.data.pairingCode).toMatch(/^\d{6}$/);
    expect(a.data.riderToken.length).toBeGreaterThanOrEqual(40);

    const b = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'B', weightKg: 61, ftpW: 300 });
    expect(b.data.rider).toMatchObject({ weightKg: 61, ftpW: 300, color: RIDER_COLORS[1] });
    expect(b.data.pairingCode).not.toBe(a.data.pairingCode);
  });

  it('defaults to letter avatar, 70 kg, weight*3.5 FTP, and both privacy toggles on when omitted', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const res = await ctx.app.request(
      API.joinEvent(event.id),
      json({ inviteToken: links.riderInviteToken, name: '新車手', acceptedRules: true }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { rider: Rider };
    expect(body.rider).toMatchObject({
      avatarId: LETTER_AVATAR_ID,
      heightCm: null,
      weightKg: DEFAULT_RIDER_WEIGHT_KG,
      ftpW: Math.round(DEFAULT_RIDER_WEIGHT_KG * 3.5),
      shareHeartRate: true,
      sharePower: true,
      shareMetrics: true,
    });

    const withBody = await ctx.app.request(
      API.joinEvent(event.id),
      json({
        inviteToken: links.riderInviteToken,
        name: '有填身高體重',
        avatarId: LETTER_AVATAR_ID,
        heightCm: 172,
        weightKg: 64,
        acceptedRules: true,
      }),
    );
    expect(withBody.status).toBe(201);
    expect(((await withBody.json()) as { rider: Rider }).rider).toMatchObject({
      avatarId: LETTER_AVATAR_ID,
      heightCm: 172,
      weightKg: 64,
      ftpW: Math.round(64 * 3.5),
    });
  });

  it('lists riders with pairing codes for the host only', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    const a = await joinRider(ctx.app, event.id, links.riderInviteToken);
    expect((await ctx.app.request(API.joinEvent(event.id))).status).toBe(401);
    const asRider = await ctx.app.request(API.joinEvent(event.id), {
      headers: { authorization: `Bearer ${a.data.riderToken}` },
    });
    expect(asRider.status).toBe(401);
    const res = await ctx.app.request(API.joinEvent(event.id), { headers: { cookie } });
    expect(res.status).toBe(200);
    const list = (await res.json()) as HostRider[];
    expect(list).toEqual([
      { ...a.data.rider, pairingCode: a.data.pairingCode, hasRecoveryPassword: false, simulated: false, trackerId: null },
    ]);
    expect((await ctx.app.request(API.joinEvent('nope'), { headers: { cookie } })).status).toBe(404);
  });

  it('handles legacy shareMetrics and split privacy toggles when joining', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const legacyOff = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'LegacyOff', shareMetrics: false });
    expect(legacyOff.data.rider).toMatchObject({ shareHeartRate: false, sharePower: false, shareMetrics: false });

    const hrOnly = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'HrOnly', sharePower: false });
    expect(hrOnly.data.rider).toMatchObject({ shareHeartRate: true, sharePower: false, shareMetrics: false });

    const powerOnly = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: 'PowerOnly',
      shareHeartRate: false,
      shareMetrics: true, // 有明確給分開欄位時忽略舊欄位
    });
    expect(powerOnly.data.rider).toMatchObject({ shareHeartRate: false, sharePower: true, shareMetrics: false });
  });

  it('rejects a bad invite, unknown avatar, unaccepted rules and ended rides', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    expect((await joinRider(ctx.app, event.id, 'wrong')).res.status).toBe(403);
    const badAvatar = await joinRider(ctx.app, event.id, links.riderInviteToken, { avatarId: 'nope' });
    expect(badAvatar.res.status).toBe(400);
    expect(badAvatar.data).toMatchObject({ error: { code: 'unknown_avatar' } });
    expect((await joinRider(ctx.app, event.id, links.riderInviteToken, { acceptedRules: false })).res.status).toBe(400);
    ctx.clock.set(event.endsAt);
    const ended = await joinRider(ctx.app, event.id, links.riderInviteToken);
    expect(ended.res.status).toBe(409);
    expect(ended.data).toMatchObject({ error: { code: 'ride_ended' } });
  });

  it('pairs a device by code and the new token works alongside the phone token', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const { data } = await joinRider(ctx.app, event.id, links.riderInviteToken);

    const miss = await ctx.app.request(API.pairDevice, json({ pairingCode: data.pairingCode === '000000' ? '000001' : '000000' }));
    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ error: { code: 'pairing_not_found' } });

    const pair = await ctx.app.request(API.pairDevice, json({ pairingCode: data.pairingCode }));
    expect(pair.status).toBe(200);
    const paired = (await pair.json()) as PairDeviceResponse;
    expect(paired).toMatchObject({ eventId: event.id, rider: { id: data.rider.id }, event: { id: event.id } });
    expect(paired.riderToken).not.toBe(data.riderToken);

    for (const token of [data.riderToken, paired.riderToken]) {
      const res = await ctx.app.request(API.snapshot(event.id), { headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(200);
    }
  });

  it('lets a rider update shareMetrics, split privacy, height and weight with their own token only', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    const { data } = await joinRider(ctx.app, event.id, links.riderInviteToken, { shareMetrics: false });
    const path = API.riderMe(event.id);
    const auth = { authorization: `Bearer ${data.riderToken}` };
    expect((await ctx.app.request(path, json({ shareMetrics: true }, {}, 'PATCH'))).status).toBe(401);
    expect((await ctx.app.request(path, json({}, auth, 'PATCH'))).status).toBe(400);

    // 舊版 Karoo：shareMetrics 同時設定兩者
    const legacyOn = await ctx.app.request(path, json({ shareMetrics: true }, auth, 'PATCH'));
    expect((await legacyOn.json()) as Rider).toMatchObject({ shareHeartRate: true, sharePower: true, shareMetrics: true });

    // 分開關閉功率
    const hrOnly = await ctx.app.request(path, json({ sharePower: false }, auth, 'PATCH'));
    expect((await hrOnly.json()) as Rider).toMatchObject({ shareHeartRate: true, sharePower: false, shareMetrics: false });

    // 修改身高與體重，再清空身高
    const bodyMetrics = await ctx.app.request(path, json({ heightCm: 175, weightKg: 66 }, auth, 'PATCH'));
    expect((await bodyMetrics.json()) as Rider).toMatchObject({ heightCm: 175, weightKg: 66 });

    const clearHeight = await ctx.app.request(path, json({ heightCm: null }, auth, 'PATCH'));
    expect((await clearHeight.json()) as Rider).toMatchObject({ heightCm: null, weightKg: 66 });
  });

  it('migrates legacy riders rows so share_hr and share_power match share_metrics and height_cm is null', () => {
    const db = openDb(':memory:');
    const clock = makeClock();
    const events = new EventStore(db, clock.now);
    const ev = events.create({
      title: 'Legacy',
      description: '',
      rules: [],
      meetingPoint: '捷運劍潭站',
      startsAt: clock.now(),
      endsAt: clock.now() + 3600_000,
      routeId: null,
      region: 'TW',
    });
    // 模擬只套用過 001_init 的舊資料庫
    migrate(
      db,
      'riders/001_init',
      `CREATE TABLE riders (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        join_index INTEGER NOT NULL,
        name TEXT NOT NULL,
        avatar_id TEXT NOT NULL,
        color TEXT NOT NULL,
        weight_kg REAL NOT NULL,
        ftp_w REAL NOT NULL,
        share_metrics INTEGER NOT NULL,
        pairing_code TEXT NOT NULL UNIQUE,
        simulated INTEGER NOT NULL DEFAULT 0,
        joined_at INTEGER NOT NULL,
        UNIQUE (event_id, join_index)
      );
      CREATE TABLE rider_tokens (
        token_hash TEXT PRIMARY KEY,
        rider_id TEXT NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX riders_event ON riders(event_id, join_index);`,
    );
    const insert = db.prepare(
      `INSERT INTO riders (id, event_id, join_index, name, avatar_id, color, weight_kg, ftp_w,
         share_metrics, pairing_code, simulated, joined_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    insert.run('r-off', ev.id, 0, 'OldOff', 'wolf_68', '#38bdf8', 68, 255, 0, '111111', clock.now());
    insert.run('r-on', ev.id, 1, 'OldOn', 'falcon_62', '#f59e0b', 62, 235, 1, '222222', clock.now());

    // 建 RiderStore 會自動跑 riders/002_profile_and_privacy
    const store = new RiderStore(db, clock.now);
    expect(store.get('r-off')).toMatchObject({
      avatarId: 'wolf_68',
      heightCm: null,
      shareHeartRate: false,
      sharePower: false,
      shareMetrics: false,
    });
    expect(store.get('r-on')).toMatchObject({
      avatarId: 'falcon_62',
      heightCm: null,
      shareHeartRate: true,
      sharePower: true,
      shareMetrics: true,
    });
  });

  it('lets a rider rename and update ftpW, validates bounds, and rejects foreign tokens', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx);
    const a = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: '舊名字', ftpW: 220 });
    const foreign = await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, { name: 'Other' });
    const path = API.riderMe(event.id);
    const auth = { authorization: `Bearer ${a.data.riderToken}` };

    // 別的活動的 token 不可改這個活動的車手
    expect(
      (await ctx.app.request(path, json({ name: '偷改' }, { authorization: `Bearer ${foreign.data.riderToken}` }, 'PATCH'))).status,
    ).toBe(401);

    // 驗證規則：空白名字、超過 24 字、FTP 超出 50–600
    expect((await ctx.app.request(path, json({ name: '   ' }, auth, 'PATCH'))).status).toBe(400);
    expect((await ctx.app.request(path, json({ name: '一'.repeat(25) }, auth, 'PATCH'))).status).toBe(400);
    expect((await ctx.app.request(path, json({ ftpW: 49 }, auth, 'PATCH'))).status).toBe(400);
    expect((await ctx.app.request(path, json({ ftpW: 601 }, auth, 'PATCH'))).status).toBe(400);

    const res = await ctx.app.request(path, json({ name: '  阿哲  ', ftpW: 295 }, auth, 'PATCH'));
    expect(res.status).toBe(200);
    expect((await res.json()) as Rider).toMatchObject({ id: a.data.rider.id, name: '阿哲', ftpW: 295 });

    const snap = (await (await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })).json()) as RoomSnapshot;
    expect(snap.riders.map((r) => [r.id, r.name, r.ftpW])).toEqual([[a.data.rider.id, '阿哲', 295]]);
    const hostList = (await (await ctx.app.request(API.joinEvent(event.id), { headers: { cookie } })).json()) as HostRider[];
    expect(hostList[0]).toMatchObject({ id: a.data.rider.id, name: '阿哲', ftpW: 295 });
  });

  it('lets a rider leave via DELETE riderMe (even after ride ends), invalidating all tokens, pairingCode, trackerId and snapshot state', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);

    const a = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Leaving' })).data;
    const b = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Staying' })).data;
    const foreign = (await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, { name: 'Foreign' })).data;

    // 同時配對 Karoo token、啟用 Traccar trackerId、送出定位進快照
    const paired = (await (
      await ctx.app.request(API.pairDevice, json({ pairingCode: a.pairingCode }))
    ).json()) as PairDeviceResponse;
    const tracker = (await (
      await ctx.app.request(API.riderTracker(event.id), { headers: { authorization: `Bearer ${a.riderToken}` } })
    ).json()) as TrackerInfoResponse;
    const p = offset(600, 5);
    await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: ctx.clock.now(), ...p, speedMps: 8, source: 'phone' }] }, { authorization: `Bearer ${a.riderToken}` }),
    );
    await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: ctx.clock.now(), ...offset(400, 5), speedMps: 8, source: 'phone' }] }, { authorization: `Bearer ${b.riderToken}` }),
    );
    const before = (await (await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })).json()) as RoomSnapshot;
    expect(before.riders.map((r) => r.id)).toEqual([a.rider.id, b.rider.id]);
    expect(before.states.map((s) => s.riderId)).toEqual([a.rider.id, b.rider.id]);

    // 沒有憑證、別的活動的 token、或只帶主辦人 cookie 打 /riders/me 都應回 401（確認 'me' 不會落入 :riderId）
    expect((await ctx.app.request(API.riderMe(event.id), { method: 'DELETE' })).status).toBe(401);
    expect(
      (await ctx.app.request(API.riderMe(event.id), { method: 'DELETE', headers: { authorization: `Bearer ${foreign.riderToken}` } }))
        .status,
    ).toBe(401);
    expect((await ctx.app.request(API.riderMe(event.id), { method: 'DELETE', headers: { cookie } })).status).toBe(401);

    // 車手本人退出 → 204
    const del = await ctx.app.request(API.riderMe(event.id), {
      method: 'DELETE',
      headers: { authorization: `Bearer ${a.riderToken}` },
    });
    expect(del.status).toBe(204);

    // 手機與 Karoo 的舊 token 一律 401
    for (const oldToken of [a.riderToken, paired.riderToken]) {
      const h = { authorization: `Bearer ${oldToken}` };
      expect(
        (await ctx.app.request(API.telemetry(event.id), json({ reports: [{ ts: ctx.clock.now() + 1000, ...p, source: 'phone' }] }, h)))
          .status,
      ).toBe(401);
      expect((await ctx.app.request(API.riderTracker(event.id), { headers: h })).status).toBe(401);
      expect((await ctx.app.request(API.riderMe(event.id), json({ name: 'Ghost' }, h, 'PATCH'))).status).toBe(401);
      expect((await ctx.app.request(API.riderMe(event.id), { method: 'DELETE', headers: h })).status).toBe(401);
      expect((await ctx.app.request(API.snapshot(event.id), { headers: h })).status).toBe(401);
    }

    // 配對碼與 Traccar 裝置識別碼也一起失效
    expect((await ctx.app.request(API.pairDevice, json({ pairingCode: a.pairingCode }))).status).toBe(404);
    expect(
      (
        await ctx.app.request(`${API.traccar}?${new URLSearchParams({ id: tracker.trackerId, lat: String(p.lat), lon: String(p.lng) })}`)
      ).status,
    ).toBe(404);

    // 快照與主辦人名單不再有 A，只剩 B；重新加入也不會撞 join_index
    const after = (await (await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })).json()) as RoomSnapshot;
    expect(after.riders.map((r) => r.id)).toEqual([b.rider.id]);
    expect(after.states.map((s) => s.riderId)).toEqual([b.rider.id]);
    expect(after.groups.flatMap((g) => g.riderIds)).toEqual([b.rider.id]);

    const rejoined = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Rejoined' });
    expect(rejoined.res.status).toBe(201);

    // 活動結束後仍可退出
    ctx.clock.set(event.endsAt + 1000);
    const leaveAfterEnd = await ctx.app.request(API.riderMe(event.id), {
      method: 'DELETE',
      headers: { authorization: `Bearer ${b.riderToken}` },
    });
    expect(leaveAfterEnd.status).toBe(204);
  });

  it('lets only the host remove a rider belonging to that event via DELETE eventRider', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);

    const a = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Target' })).data;
    const b = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Peer' })).data;
    const inOther = (await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, { name: 'OtherEventRider' })).data;

    await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: ctx.clock.now(), ...offset(500, 5), speedMps: 8, source: 'phone' }] }, { authorization: `Bearer ${a.riderToken}` }),
    );

    // 未登入與一般車手都無權移除（401）
    expect((await ctx.app.request(API.eventRider(event.id, a.rider.id), { method: 'DELETE' })).status).toBe(401);
    expect(
      (await ctx.app.request(API.eventRider(event.id, a.rider.id), { method: 'DELETE', headers: { authorization: `Bearer ${b.riderToken}` } }))
        .status,
    ).toBe(401);
    expect(
      (await ctx.app.request(API.eventRider(event.id, a.rider.id), { method: 'DELETE', headers: { authorization: `Bearer ${a.riderToken}` } }))
        .status,
    ).toBe(401);

    // 活動不存在、車手不存在、車手屬於別的活動都回 404，且不會誤刪別的活動的車手
    expect((await ctx.app.request(API.eventRider('nope', a.rider.id), { method: 'DELETE', headers: { cookie } })).status).toBe(404);
    expect((await ctx.app.request(API.eventRider(event.id, 'nope'), { method: 'DELETE', headers: { cookie } })).status).toBe(404);
    expect((await ctx.app.request(API.eventRider(event.id, inOther.rider.id), { method: 'DELETE', headers: { cookie } })).status).toBe(404);
    expect(ctx.services.riders.get(inOther.rider.id)).not.toBeNull();

    // 主辦人移除成功 → 204，舊 token 回 401，快照與主辦人名單都不再有這位車手
    const ok = await ctx.app.request(API.eventRider(event.id, a.rider.id), { method: 'DELETE', headers: { cookie } });
    expect(ok.status).toBe(204);
    expect(
      (await ctx.app.request(API.riderMe(event.id), json({ name: 'Nope' }, { authorization: `Bearer ${a.riderToken}` }, 'PATCH'))).status,
    ).toBe(401);
    const snap = (await (await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })).json()) as RoomSnapshot;
    expect(snap.riders.map((r) => r.id)).toEqual([b.rider.id]);
    expect(snap.states).toEqual([]);
  });
});

describe('rider deletion over WebSocket', () => {
  let running: RunningServer | null = null;
  afterEach(async () => {
    await running?.close();
    running = null;
  });

  function wsClient(url: string) {
    const ws = new WebSocket(url);
    const messages: ServerMessage[] = [];
    let cursor = 0;
    let wake: (() => void) | null = null;
    ws.on('message', (data) => {
      messages.push(JSON.parse(String(data)) as ServerMessage);
      wake?.();
    });
    return {
      ws,
      open: () => new Promise<void>((resolve, reject) => (ws.once('open', () => resolve()), ws.once('error', reject))),
      send: (m: unknown) => ws.send(JSON.stringify(m)),
      async next(pred: (m: ServerMessage) => boolean, timeoutMs = 3000): Promise<ServerMessage> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          while (cursor < messages.length) {
            const m = messages[cursor++]!;
            if (pred(m)) return m;
          }
          const left = deadline - Date.now();
          if (left <= 0) throw new Error(`timed out; got ${JSON.stringify(messages.map((m) => m.type))}`);
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, left);
            wake = () => (clearTimeout(t), resolve());
          });
          wake = null;
        }
      },
      closed: () =>
        new Promise<void>((resolve) => (ws.readyState === ws.CLOSED ? resolve() : ws.once('close', () => resolve()))),
    };
  }

  it('closes the deleted rider WebSocket with unauthorized and broadcasts a snapshot without them', async () => {
    const clock = makeClock();
    running = await startServer({
      port: 0,
      hostname: '127.0.0.1',
      serviceOptions: {
        db: openDb(':memory:'),
        clock: clock.now,
        routes: staticRoutes([eastboundRoute()]),
        adminPasscode: PASSCODE,
        minBroadcastIntervalMs: 10,
      },
    });
    const base = running.url;
    const wsUrl = `ws://127.0.0.1:${running.port}${WS_PATH}`;
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    const login = await post(API.login, { passcode: PASSCODE });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const event = (await (await post(API.events, eventBody(), { cookie })).json()) as RideEvent;
    const links = (await (await fetch(base + API.eventLinks(event.id), { headers: { cookie } })).json()) as EventLinks;
    clock.set(event.startsAt + 60_000);

    const a = (await (await post(API.joinEvent(event.id), { inviteToken: links.riderInviteToken, name: 'Ghost', acceptedRules: true })).json()) as JoinEventResponse;
    const b = (await (await post(API.joinEvent(event.id), { inviteToken: links.riderInviteToken, name: 'Keep', acceptedRules: true })).json()) as JoinEventResponse;

    const spectator = wsClient(wsUrl);
    await spectator.open();
    spectator.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    await spectator.next((m) => m.type === 'snapshot');

    const riderA = wsClient(wsUrl);
    await riderA.open();
    riderA.send({ type: 'hello', role: 'rider', eventId: event.id, token: a.riderToken });
    await riderA.next((m) => m.type === 'snapshot');
    riderA.send({ type: 'telemetry', report: { ts: clock.now(), ...offset(800, 3), speedMps: 8, source: 'phone' } });

    const riderB = wsClient(wsUrl);
    await riderB.open();
    riderB.send({ type: 'hello', role: 'rider', eventId: event.id, token: b.riderToken });
    await riderB.next((m) => m.type === 'snapshot');
    riderB.send({ type: 'telemetry', report: { ts: clock.now(), ...offset(500, 3), speedMps: 8, source: 'phone' } });

    await spectator.next((m) => m.type === 'snapshot' && m.snapshot.states.length === 2);

    // 主辦人移除車手 A：A 的 WebSocket 收到 unauthorized 並被關閉，觀戰者收到沒有 A 的快照
    const del = await fetch(base + API.eventRider(event.id, a.rider.id), { method: 'DELETE', headers: { cookie } });
    expect(del.status).toBe(204);

    expect(await riderA.next((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });
    await riderA.closed();

    const updated = (await spectator.next(
      (m) => m.type === 'snapshot' && m.snapshot.riders.every((r) => r.id !== a.rider.id),
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    expect(updated.snapshot.riders.map((r) => r.id)).toEqual([b.rider.id]);
    expect(updated.snapshot.states.map((s) => s.riderId)).toEqual([b.rider.id]);
    expect(updated.snapshot.groups.flatMap((g) => g.riderIds)).toEqual([b.rider.id]);

    // 用舊 token 重新連 WebSocket 也會被拒
    const retryA = wsClient(wsUrl);
    await retryA.open();
    retryA.send({ type: 'hello', role: 'rider', eventId: event.id, token: a.riderToken });
    expect(await retryA.next((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });
    await retryA.closed();

    spectator.ws.close();
    riderB.ws.close();
  });

  it('allows up to 200 riders by default and rejects the 201st with 409 event_full before name_taken', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    for (let i = 0; i < DEFAULT_MAX_RIDERS; i++) {
      const { res } = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: `Rider-${i}` });
      expect(res.status).toBe(201);
    }

    // 201st with a brand new name -> 409 event_full
    const over = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Rider-200' });
    expect(over.res.status).toBe(409);
    expect(over.data).toMatchObject({
      error: { code: 'event_full', message: `活動人數已滿（上限 ${DEFAULT_MAX_RIDERS} 人）` },
    });

    // 201st with an already-taken name -> still 409 event_full (checked before isNameTaken)
    const takenWhileFull = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Rider-0' });
    expect(takenWhileFull.res.status).toBe(409);
    expect(takenWhileFull.data).toMatchObject({ error: { code: 'event_full' } });
  });

  it('enforces maxRiders atomically under 50 concurrent joins with cap 10', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx, { maxRiders: 10 });

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        joinRider(ctx.app, event.id, links.riderInviteToken, {
          name: `Concurrent-${i}`,
          recoveryPassword: `pw-${i}-1234`,
        }),
      ),
    );
    const created = results.filter((r) => r.res.status === 201);
    const full = results.filter((r) => r.res.status === 409);
    expect(created).toHaveLength(10);
    expect(full).toHaveLength(40);
    for (const r of full) {
      expect(r.data).toMatchObject({ error: { code: 'event_full', message: '活動人數已滿（上限 10 人）' } });
    }
    expect(ctx.services.riders.listByEvent(event.id)).toHaveLength(10);
  });

  it('allows lowering maxRiders below current count without kicking riders, blocks new joins, and does not block recover/pair/simulator', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx, { maxRiders: 5 });
    const joined: JoinEventResponse[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await joinRider(ctx.app, event.id, links.riderInviteToken, {
        name: `Keep-${i}`,
        recoveryPassword: 'pass-word',
      });
      expect(r.res.status).toBe(201);
      joined.push(r.data);
    }

    // 下修上限到 2（小於目前的 3 人）
    const patch = await ctx.app.request(API.event(event.id), json({ maxRiders: 2 }, { cookie }, 'PATCH'));
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as RideEvent).maxRiders).toBe(2);
    expect(ctx.services.riders.listByEvent(event.id)).toHaveLength(3);

    // 新加入被擋
    const blocked = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Newcomer' });
    expect(blocked.res.status).toBe(409);
    expect(blocked.data).toMatchObject({ error: { code: 'event_full', message: '活動人數已滿（上限 2 人）' } });

    // recover 不受影響
    const rec = await ctx.app.request(
      API.riderRecover(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'Keep-0', recoveryPassword: 'pass-word' }),
    );
    expect(rec.status).toBe(200);

    // pairDevice 不受影響
    const pair = await ctx.app.request(API.pairDevice, json({ pairingCode: joined[0]!.pairingCode }));
    expect(pair.status).toBe(200);

    // simulator 不受 maxRiders 擋住
    ctx.clock.set(event.startsAt);
    const sim = await ctx.app.request(API.simulator(event.id), json({ riders: 4 }, { cookie }));
    expect(sim.status).toBe(200);
    ctx.services.simulator.stop(event.id);
  });

  it('does not count simulated riders toward maxRiders (5 simulated riders with cap 3 allows 3 real riders, rejects 4th with 409)', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx, { maxRiders: 3 });

    ctx.clock.set(event.startsAt);
    const sim = await ctx.app.request(API.simulator(event.id), json({ riders: 5 }, { cookie }));
    expect(sim.status).toBe(200);
    ctx.services.simulator.stop(event.id);
    expect(ctx.services.riders.listSimulated(event.id)).toHaveLength(5);
    expect(ctx.services.riders.countForEvent(event.id)).toBe(0);

    // 3 位真人可以加入
    for (let i = 1; i <= 3; i++) {
      const r = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: `Real-${i}` });
      expect(r.res.status).toBe(201);
    }
    expect(ctx.services.riders.countForEvent(event.id)).toBe(3);

    // 第 4 位真人得到 409
    const fourth = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Real-4' });
    expect(fourth.res.status).toBe(409);
    expect(fourth.data).toMatchObject({
      error: { code: 'event_full', message: '活動人數已滿（上限 3 人）' },
    });
  });
});
