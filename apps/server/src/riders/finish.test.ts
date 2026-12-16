import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  WS_PATH,
  type EventLinks,
  type JoinEventResponse,
  type ReplayLog,
  type RideEvent,
  type Rider,
  type RoomSnapshot,
  type ServerMessage,
  type TrackerInfoResponse,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { staticRoutes } from '../room/routeProvider.js';
import { startServer, type RunningServer } from '../server.js';
import { eastboundRoute, eventBody, hostWithEvent, joinRider, json, makeClock, offset, PASSCODE, setup } from '../testing.js';

describe('POST / DELETE API.riderFinish', () => {
  it('requires rider auth, is idempotent, enforces event_not_live on DELETE, and rejects HTTP/Traccar telemetry while keeping rank & replay', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    const a = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Finisher' })).data;
    const b = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'StillRiding' })).data;
    const authA = { authorization: `Bearer ${a.riderToken}` };
    const authB = { authorization: `Bearer ${b.riderToken}` };

    // 無憑證 → 401
    expect((await ctx.app.request(API.riderFinish(event.id), { method: 'POST' })).status).toBe(401);
    expect((await ctx.app.request(API.riderFinish(event.id), { method: 'DELETE' })).status).toBe(401);

    // 活動尚未開始（scheduled）：DELETE 回 409 event_not_live
    const delBeforeStart = await ctx.app.request(API.riderFinish(event.id), { method: 'DELETE', headers: authA });
    expect(delBeforeStart.status).toBe(409);
    expect(await delBeforeStart.json()).toMatchObject({ error: { code: 'event_not_live' } });

    // 進入活動進行中並上傳遙測
    ctx.clock.set(event.startsAt + 60_000);
    const tracker = (await (
      await ctx.app.request(API.riderTracker(event.id), { headers: authA })
    ).json()) as TrackerInfoResponse;

    const p1 = offset(1200, 5);
    const p2 = offset(800, 5);
    expect(
      (await ctx.app.request(API.telemetry(event.id), json({ reports: [{ ts: ctx.clock.now(), ...p1, speedMps: 9, source: 'phone' }] }, authA))).status,
    ).toBe(200);
    expect(
      (await ctx.app.request(API.telemetry(event.id), json({ reports: [{ ts: ctx.clock.now(), ...p2, speedMps: 8, source: 'phone' }] }, authB))).status,
    ).toBe(200);

    // POST 完成約騎 → 200 並設 finishedAt
    const finishAt = event.startsAt + 120_000;
    ctx.clock.set(finishAt);
    const fin1 = await ctx.app.request(API.riderFinish(event.id), { method: 'POST', headers: authA });
    expect(fin1.status).toBe(200);
    const riderFin1 = (await fin1.json()) as Rider;
    expect(riderFin1.finishedAt).toBe(finishAt);

    // 冪等：時間前進後再 POST，維持原本的 finishedAt
    ctx.clock.advance(10_000);
    const fin2 = await ctx.app.request(API.riderFinish(event.id), { method: 'POST', headers: authA });
    expect(fin2.status).toBe(200);
    expect(((await fin2.json()) as Rider).finishedAt).toBe(finishAt);

    // 完成後 HTTP 遙測回 409 rider_finished
    const httpTel = await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: ctx.clock.now(), ...offset(2000, 5), speedMps: 10, source: 'phone' }] }, authA),
    );
    expect(httpTel.status).toBe(409);
    expect(await httpTel.json()).toMatchObject({ error: { code: 'rider_finished' } });

    // 完成後 Traccar 位置與心跳都拒收（回 200 ok:false reason:rider_finished，避免 App 無限重送）
    const pNew = offset(2500, 5);
    const traccarPos = await ctx.app.request(API.traccar, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: tracker.trackerId, lat: String(pNew.lat), lon: String(pNew.lng) }).toString(),
    });
    expect(traccarPos.status).toBe(200);
    expect(await traccarPos.json()).toMatchObject({ ok: false, accepted: 0, reason: 'rider_finished' });

    const traccarBeat = await ctx.app.request(API.traccar, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: tracker.trackerId, batt: '80' }).toString(),
    });
    expect(traccarBeat.status).toBe(200);
    expect(await traccarBeat.json()).toMatchObject({ ok: false, accepted: 0, reason: 'rider_finished' });

    // 名次與最後位置照常保留，重播資料不動
    const snap = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })
    ).json()) as RoomSnapshot;
    const riderInSnap = snap.riders.find((r) => r.id === a.rider.id)!;
    const stateInSnap = snap.states.find((s) => s.riderId === a.rider.id)!;
    expect(riderInSnap.finishedAt).toBe(finishAt);
    expect(stateInSnap.rank).toBe(1);
    expect(stateInSnap.routeDistM).toBeCloseTo(1200, -1);

    const replayBefore = (await (
      await ctx.app.request(API.eventReplay(event.id), { headers: { cookie } })
    ).json()) as ReplayLog;
    expect(replayBefore.frames.some((f) => f.p.some((pt) => pt[0] === a.rider.id))).toBe(true);

    // 活動進行中 DELETE 繼續騎 → 冪等、清掉 finishedAt、恢復收遙測
    const resume1 = await ctx.app.request(API.riderFinish(event.id), { method: 'DELETE', headers: authA });
    expect(resume1.status).toBe(200);
    expect(((await resume1.json()) as Rider).finishedAt).toBeNull();

    const resume2 = await ctx.app.request(API.riderFinish(event.id), { method: 'DELETE', headers: authA });
    expect(resume2.status).toBe(200);
    expect(((await resume2.json()) as Rider).finishedAt).toBeNull();

    ctx.clock.advance(2000);
    const resumedTel = await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: ctx.clock.now(), ...offset(1500, 5), speedMps: 9, source: 'phone' }] }, authA),
    );
    expect(resumedTel.status).toBe(200);

    // 再按完成，然後活動結束 → 結束後 DELETE 回 409 event_not_live
    expect((await ctx.app.request(API.riderFinish(event.id), { method: 'POST', headers: authA })).status).toBe(200);
    ctx.clock.set(event.endsAt + 1000);
    const delAfterEnd = await ctx.app.request(API.riderFinish(event.id), { method: 'DELETE', headers: authA });
    expect(delAfterEnd.status).toBe(409);
    expect(await delAfterEnd.json()).toMatchObject({ error: { code: 'event_not_live' } });
  });
});

describe('rider_finished over WebSocket', () => {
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
          if (left <= 0) throw new Error(`timed out; got ${JSON.stringify(messages)}`);
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, left);
            wake = () => (clearTimeout(t), resolve());
          });
          wake = null;
        }
      },
    };
  }

  it('sends error rider_finished on WS telemetry without closing the connection, and accepts telemetry again after DELETE', async () => {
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
    const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    const login = await post(API.login, { passcode: PASSCODE });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const event = (await (await post(API.events, eventBody(), { cookie })).json()) as RideEvent;
    const links = (await (await fetch(base + API.eventLinks(event.id), { headers: { cookie } })).json()) as EventLinks;
    clock.set(event.startsAt + 60_000);

    const a = (await (
      await post(API.joinEvent(event.id), { inviteToken: links.riderInviteToken, name: 'WsFinisher', acceptedRules: true })
    ).json()) as JoinEventResponse;

    const riderWs = wsClient(wsUrl);
    await riderWs.open();
    riderWs.send({ type: 'hello', role: 'rider', eventId: event.id, token: a.riderToken });
    await riderWs.next((m) => m.type === 'snapshot');

    // 先按完成約騎
    const fin = await fetch(base + API.riderFinish(event.id), {
      method: 'POST',
      headers: { authorization: `Bearer ${a.riderToken}` },
    });
    expect(fin.status).toBe(200);

    // 接著送 WS telemetry → 收到 error rider_finished，連線維持開啟
    riderWs.send({ type: 'telemetry', report: { ts: clock.now(), ...offset(500, 3), speedMps: 8, source: 'phone' } });
    const err = await riderWs.next((m) => m.type === 'error');
    expect(err).toMatchObject({ type: 'error', code: 'rider_finished' });
    expect(riderWs.ws.readyState).toBe(WebSocket.OPEN);

    // 按繼續騎後，WS telemetry 恢復接受並收到含自己位置的快照
    const res = await fetch(base + API.riderFinish(event.id), {
      method: 'DELETE',
      headers: { authorization: `Bearer ${a.riderToken}` },
    });
    expect(res.status).toBe(200);

    clock.advance(2000);
    riderWs.send({ type: 'telemetry', report: { ts: clock.now(), ...offset(600, 3), speedMps: 8, source: 'phone' } });
    const snap = (await riderWs.next(
      (m) => m.type === 'snapshot' && m.snapshot.states.some((s) => s.riderId === a.rider.id),
    )) as Extract<ServerMessage, { type: 'snapshot' }>;
    expect(snap.snapshot.states[0]!.routeDistM).toBeCloseTo(600, -1);

    riderWs.ws.close();
  });
});
