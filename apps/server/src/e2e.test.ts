/**
 * 端到端：真的啟動 HTTP + WebSocket server，只用 fetch 與 ws 用戶端走完整流程：
 * 主辦人登入 → 建活動 → 拿連結 → 車手加入 → 上傳定位 → 觀戰者收到含排名與分組的快照
 * → 到結束時間 ride_ended、定位被拒收。
 */
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  FREE_RIDE_HYSTERESIS_MS,
  WS_PATH,
  type EventByTokenResponse,
  type EventLinks,
  type JoinEventResponse,
  type RideEvent,
  type ServerMessage,
  type TelemetryReport,
} from '@cgel/shared';
import { openDb } from './db.js';
import { staticRoutes } from './room/routeProvider.js';
import { startServer, type RunningServer } from './server.js';
import { eastboundRoute, eventBody, makeClock, offset, PASSCODE } from './testing.js';

/** 收集一條 WebSocket 的訊息；next() 依序取出下一則符合條件的（已收到但還沒取過的也算） */
function client(url: string) {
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

let running: RunningServer | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
});

describe('end to end over HTTP and WebSocket', () => {
  it('runs a whole ride from login to ride_ended', async () => {
    const clock = makeClock();
    running = await startServer({
      port: 0,
      hostname: '127.0.0.1',
      serviceOptions: {
        db: openDb(':memory:'),
        clock: clock.now,
        routes: staticRoutes([eastboundRoute()]),
        adminPasscode: PASSCODE,
        minBroadcastIntervalMs: 50,
      },
    });
    const base = running.url;
    const wsUrl = `ws://127.0.0.1:${running.port}${WS_PATH}`;
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    // 1. 主辦人登入
    const login = await post(API.login, { passcode: PASSCODE });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;

    // 2. 建活動（一小時後開始），3. 拿連結
    const event = (await (await post(API.events, eventBody(), { cookie })).json()) as RideEvent;
    const links = (await (await fetch(base + API.eventLinks(event.id), { headers: { cookie } })).json()) as EventLinks;
    const invite = (await (await fetch(base + API.eventByToken(links.riderInviteToken))).json()) as EventByTokenResponse;
    expect(invite).toMatchObject({ role: 'rider', event: { id: event.id, status: 'scheduled' } });

    // 4. 兩位車手加入；B 用 Karoo 配對且關閉心率與功率公開
    const join = async (name: string, extra: Record<string, unknown> = {}) =>
      (await (
        await post(API.joinEvent(event.id), {
          inviteToken: links.riderInviteToken,
          name,
          avatarId: 'falcon_62',
          acceptedRules: true,
          ...extra,
        })
      ).json()) as JoinEventResponse;
    const a = await join('A');
    const b = await join('B', { shareHeartRate: false, sharePower: false });
    const pair = (await (await post(API.pairDevice, { pairingCode: b.pairingCode })).json()) as { riderToken: string };

    // 觀戰者與車手 A 用 WebSocket 連線；錯誤的 hello 會被拒絕
    const bad = client(wsUrl);
    await bad.open();
    bad.send({ type: 'hello', role: 'spectator', eventId: event.id, token: 'wrong' });
    expect(await bad.next((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });
    await bad.closed();

    const notHello = client(wsUrl);
    await notHello.open();
    notHello.send({ type: 'set_share_metrics', shareMetrics: true });
    expect(await notHello.next((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });
    await notHello.closed();

    const spectator = client(wsUrl);
    await spectator.open();
    spectator.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    const first = await spectator.next((m) => m.type === 'snapshot');
    expect(first).toMatchObject({ snapshot: { eventId: event.id, status: 'scheduled', states: [] } });

    const riderA = client(wsUrl);
    await riderA.open();
    riderA.send({ type: 'hello', role: 'rider', eventId: event.id, token: a.riderToken });
    await riderA.next((m) => m.type === 'snapshot');

    // 太早上傳被拒
    const tooEarly = await post(API.telemetry(event.id), { reports: [{ ts: clock.now(), ...offset(0), source: 'karoo' }] }, { authorization: `Bearer ${pair.riderToken}` });
    expect(tooEarly.status).toBe(409);
    expect(await tooEarly.json()).toMatchObject({ error: { code: 'ride_not_live' } });

    // 5. 活動開始：A 用 WebSocket 公開數據並上傳，B 用 Karoo（HTTP）上傳
    clock.set(event.startsAt + 5 * 60_000);
    riderA.send({ type: 'set_share_metrics', shareMetrics: true });
    const reportA: TelemetryReport = { ts: clock.now(), ...offset(1200, 3), speedMps: 9, hrBpm: 155, source: 'phone' };
    riderA.send({ type: 'telemetry', report: reportA });
    const batch = await post(
      API.telemetry(event.id),
      { reports: [{ ts: clock.now() - 1000, ...offset(790), speedMps: 8, powerW: 230, hrBpm: 148, source: 'karoo' }, { ts: clock.now(), ...offset(800), speedMps: 8, powerW: 235, hrBpm: 149, source: 'karoo' }] },
      { authorization: `Bearer ${pair.riderToken}` },
    );
    expect(await batch.json()).toEqual({ accepted: 2, status: 'live' });

    // 6. 觀戰者收到含排名與分組的快照；B 沒公開心率功率
    const live = (await spectator.next(
      (m) => m.type === 'snapshot' && m.snapshot.states.length === 2,
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    const snap = live.snapshot;
    expect(snap.status).toBe('live');
    expect(snap.states.map((s) => [s.riderId, s.rank])).toEqual([[a.rider.id, 1], [b.rider.id, 2]]);
    expect(snap.states[0]!.routeDistM).toBeCloseTo(1200, -1);
    expect(snap.states[0]).toMatchObject({ hrBpm: 155, powerEstimated: true, source: 'phone' });
    expect(snap.states[1]).toMatchObject({ hrBpm: null, powerW: null, source: 'karoo' });
    expect(snap.states[1]!.gapToLeaderM).toBeCloseTo(400, -1);
    expect(snap.groups.map((g) => [g.label, g.riderIds])).toEqual([
      ['主集團', [a.rider.id]],
      ['落後集團', [b.rider.id]],
    ]);

    // 6b. 車手透過 WebSocket set_privacy 只關閉心率：觀戰者看不到心率但仍看得到功率
    riderA.send({ type: 'set_privacy', shareHeartRate: false });
    const hrHidden = (await spectator.next(
      (m) => m.type === 'snapshot' && m.snapshot.riders.find((r) => r.id === a.rider.id)?.shareHeartRate === false,
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    const stateA = hrHidden.snapshot.states.find((s) => s.riderId === a.rider.id)!;
    expect(stateA).toMatchObject({ hrBpm: null, powerEstimated: true });
    expect(stateA.powerW).not.toBeNull();

    // 7. 到結束時間：所有連線收到 ride_ended，定位被拒收
    clock.set(event.endsAt);
    running.services.room.tick();
    expect(await spectator.next((m) => m.type === 'ride_ended')).toEqual({ type: 'ride_ended', endedAt: event.endsAt });
    expect(await riderA.next((m) => m.type === 'ride_ended')).toEqual({ type: 'ride_ended', endedAt: event.endsAt });

    riderA.send({ type: 'telemetry', report: { ...reportA, ts: clock.now() } });
    expect(await riderA.next((m) => m.type === 'error')).toMatchObject({ code: 'ride_ended' });
    const late = await post(API.telemetry(event.id), { reports: [{ ts: clock.now(), ...offset(900), source: 'karoo' }] }, { authorization: `Bearer ${pair.riderToken}` });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: { code: 'ride_ended' } });

    // 結束後才連線的人也會立刻收到 ride_ended
    const lateViewer = client(wsUrl);
    await lateViewer.open();
    lateViewer.send({ type: 'hello', role: 'host', eventId: event.id, token: '' });
    // host 沒帶 cookie 也沒帶 token → 拒絕
    expect(await lateViewer.next((m) => m.type === 'error')).toMatchObject({ code: 'unauthorized' });

    const hostWs = new WebSocket(wsUrl, { headers: { cookie } });
    const hostMsgs: ServerMessage[] = [];
    hostWs.on('message', (d) => hostMsgs.push(JSON.parse(String(d)) as ServerMessage));
    await new Promise((r) => hostWs.once('open', r));
    hostWs.send(JSON.stringify({ type: 'hello', role: 'host', eventId: event.id, token: '' }));
    await expect.poll(() => hostMsgs.map((m) => m.type)).toEqual(['snapshot', 'ride_ended']);
    expect(hostMsgs[0]).toMatchObject({ snapshot: { status: 'ended' } });

    for (const c of [spectator.ws, riderA.ws, hostWs]) c.close();
  });

  it('switches to free mode over WebSocket after riders stay off-route for 60s, with ranks and geo groups', async () => {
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

    const join = async (name: string) =>
      (await (
        await post(API.joinEvent(event.id), {
          inviteToken: links.riderInviteToken,
          name,
          acceptedRules: true,
        })
      ).json()) as JoinEventResponse;
    const a = await join('A');
    const b = await join('B');
    const c = await join('C');

    clock.set(event.startsAt + 60_000);
    const spectator = client(wsUrl);
    await spectator.open();
    spectator.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    await spectator.next((m) => m.type === 'snapshot');

    const sendPos = (token: string, dxM: number, dyM: number) =>
      post(
        API.telemetry(event.id),
        { reports: [{ ts: clock.now(), ...offset(dxM, dyM), speedMps: 8, source: 'phone' }] },
        { authorization: `Bearer ${token}` },
      );

    // t=0：三位車手全部偏離路線 500 m，還沒滿 60 秒仍是 route 模式
    await sendPos(a.riderToken, 300, 500);
    await sendPos(b.riderToken, 0, 500);
    await sendPos(c.riderToken, 8, 500);
    const initial = (await spectator.next(
      (m) => m.type === 'snapshot' && m.snapshot.states.length === 3,
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    expect(initial.snapshot.rankingMode).toBe('route');

    // 中途更新一次位置以累積 riddenM（A 騎最多，B、C 結伴在後方約 300 m）
    clock.advance(30_000);
    await sendPos(a.riderToken, 600, 500);
    await sendPos(b.riderToken, 200, 500);
    await sendPos(c.riderToken, 208, 500);
    const midTs = clock.now();
    const mid = (await spectator.next(
      (m) =>
        m.type === 'snapshot' &&
        m.snapshot.serverTime === midTs &&
        m.snapshot.states.length === 3 &&
        m.snapshot.states.every((s) => s.lastSeenAt === midTs),
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    expect(mid.snapshot.rankingMode).toBe('route');

    // 滿 60 秒：切到 free 模式，有名次與兩個地理集團
    clock.advance(FREE_RIDE_HYSTERESIS_MS - 30_000);
    await sendPos(a.riderToken, 900, 500);
    await sendPos(b.riderToken, 400, 500);
    await sendPos(c.riderToken, 408, 500);
    const freeTs = clock.now();
    const free = (await spectator.next(
      (m) =>
        m.type === 'snapshot' &&
        m.snapshot.rankingMode === 'free' &&
        m.snapshot.states.length === 3 &&
        m.snapshot.states.every((s) => s.lastSeenAt === freeTs),
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    expect(free.snapshot.rankingMode).toBe('free');
    expect(free.snapshot.states.find((s) => s.riderId === a.rider.id)?.rank).toBe(1);
    expect(free.snapshot.states.every((s) => s.rank !== null && s.riddenM !== null && s.riddenM > 0)).toBe(true);
    expect(free.snapshot.groups.map((g) => [g.label, g.riderIds.length])).toEqual([
      ['領先集團', 1],
      ['主集團', 2],
    ]);

    spectator.ws.close();
  });
});
