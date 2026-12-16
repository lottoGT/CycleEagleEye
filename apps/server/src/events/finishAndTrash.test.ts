import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  EXTERNAL_LINK_TTL_AFTER_END_MS,
  RideLogResponse,
  RideLogTrashResponse,
  WS_PATH,
  type EventLinks,
  type HostEventSummary,
  type JoinEventResponse,
  type RideEvent,
  type ServerMessage,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { staticRoutes } from '../room/routeProvider.js';
import { startServer, type RunningServer } from '../server.js';
import { eastboundRoute, eventBody, hostWithEvent, joinRider, json, makeClock, offset, PASSCODE, setup } from '../testing.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

async function expect410(res: Response) {
  expect(res.status).toBe(410);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.json()).toMatchObject({ error: { code: 'link_expired' } });
}

describe('POST API.eventFinish', () => {
  it('requires host auth (401 for unauthenticated, rider, spectator)', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'A' })).data;

    expect((await ctx.app.request(API.eventFinish(event.id), { method: 'POST' })).status).toBe(401);
    expect(
      (
        await ctx.app.request(API.eventFinish(event.id), {
          method: 'POST',
          headers: { authorization: `Bearer ${rider.riderToken}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (await ctx.app.request(`${API.eventFinish(event.id)}?t=${links.spectatorToken}`, { method: 'POST' })).status,
    ).toBe(401);
  });

  it('returns 404 for missing event and 409 event_not_started before startsAt', async () => {
    const ctx = setup();
    const { cookie, event } = await hostWithEvent(ctx);
    const hostHeaders = { cookie };

    expect((await ctx.app.request(API.eventFinish('missing'), { method: 'POST', headers: hostHeaders })).status).toBe(404);

    // 活動還沒開始（T0 < startsAt）
    const res = await ctx.app.request(API.eventFinish(event.id), { method: 'POST', headers: hostHeaders });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'event_not_started' } });
    // endsAt 沒有被改動
    const after = (await (await ctx.app.request(API.event(event.id), { headers: hostHeaders })).json()) as RideEvent;
    expect(after.endsAt).toBe(event.endsAt);
    expect(after.status).toBe('scheduled');
  });

  it('ends a live event immediately, broadcasts ride_ended, rejects further telemetry, and is idempotent', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    const hostHeaders = { cookie };
    ctx.clock.set(event.startsAt + 60_000);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'A' })).data;
    const riderHeaders = { authorization: `Bearer ${rider.riderToken}` };

    // 進行中可以正常送遙測
    const okTel = await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: ctx.clock.now(), ...offset(100), speedMps: 8, source: 'phone' }] }, riderHeaders),
    );
    expect(okTel.status).toBe(200);

    // 訂閱房間，驗證 finish 會立刻送出最終快照與 ride_ended（不需等 tick）
    const got: ServerMessage[] = [];
    ctx.services.room.subscribe(event.id, {
      role: 'spectator',
      riderId: null,
      send: (m) => got.push(m),
      close: () => {},
    });

    const finishAt = event.startsAt + 120_000;
    ctx.clock.set(finishAt);
    const res = await ctx.app.request(API.eventFinish(event.id), { method: 'POST', headers: hostHeaders });
    expect(res.status).toBe(200);
    const finished = (await res.json()) as RideEvent;
    expect(finished.endsAt).toBe(finishAt);
    expect(finished.status).toBe('ended');

    // 房間立刻收到 status='ended' 快照與 ride_ended，且後續 tick 不重複發
    expect(got.filter((m) => m.type === 'ride_ended')).toEqual([{ type: 'ride_ended', endedAt: finishAt }]);
    expect(got.some((m) => m.type === 'snapshot' && m.snapshot.status === 'ended')).toBe(true);
    ctx.services.room.tick();
    expect(got.filter((m) => m.type === 'ride_ended')).toHaveLength(1);

    // 之後的遙測回 409 ride_ended
    const lateTel = await ctx.app.request(
      API.telemetry(event.id),
      json({ reports: [{ ts: finishAt + 1000, ...offset(200), speedMps: 8, source: 'phone' }] }, riderHeaders),
    );
    expect(lateTel.status).toBe(409);
    expect(await lateTel.json()).toMatchObject({ error: { code: 'ride_ended' } });

    // 對外連結期限從新的 endsAt 起算
    const linksInfo = (await (
      await ctx.app.request(API.eventLinks(event.id), { headers: hostHeaders })
    ).json()) as EventLinks & { externalLinksExpireAt: number };
    expect(linksInfo.externalLinksExpireAt).toBe(finishAt + EXTERNAL_LINK_TTL_AFTER_END_MS);

    // 已結束再按完成：冪等，不改 endsAt、不重複發 ride_ended
    ctx.clock.set(finishAt + 600_000);
    const again = await ctx.app.request(API.eventFinish(event.id), { method: 'POST', headers: hostHeaders });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as RideEvent;
    expect(againBody.endsAt).toBe(finishAt);
    expect(againBody.status).toBe('ended');
    expect(got.filter((m) => m.type === 'ride_ended')).toHaveLength(1);
  });
});

describe('POST API.eventFinish over WebSocket', () => {
  let running: RunningServer | null = null;
  afterEach(async () => {
    await running?.close();
    running = null;
  });

  it('pushes ride_ended immediately to connected rider and spectator sockets', async () => {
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
    const rider = (await (
      await post(API.joinEvent(event.id), { inviteToken: links.riderInviteToken, name: 'R', acceptedRules: true })
    ).json()) as JoinEventResponse;

    const connect = (hello: Record<string, unknown>) =>
      new Promise<{ ws: WebSocket; msgs: ServerMessage[] }>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const msgs: ServerMessage[] = [];
        ws.once('error', reject);
        ws.once('open', () => ws.send(JSON.stringify(hello)));
        ws.on('message', (d) => {
          const m = JSON.parse(String(d)) as ServerMessage;
          msgs.push(m);
          if (msgs.length === 1) resolve({ ws, msgs });
        });
      });

    const spec = await connect({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    const rdr = await connect({ type: 'hello', role: 'rider', eventId: event.id, token: rider.riderToken });

    const waitRideEnded = (ws: WebSocket) =>
      new Promise<ServerMessage>((resolve) => {
        ws.on('message', (d) => {
          const m = JSON.parse(String(d)) as ServerMessage;
          if (m.type === 'ride_ended') resolve(m);
        });
      });

    const pSpec = waitRideEnded(spec.ws);
    const pRdr = waitRideEnded(rdr.ws);

    const finishAt = event.startsAt + 90_000;
    clock.set(finishAt);
    const finRes = await fetch(base + API.eventFinish(event.id), { method: 'POST', headers: { cookie } });
    expect(finRes.status).toBe(200);

    expect(await pSpec).toEqual({ type: 'ride_ended', endedAt: finishAt });
    expect(await pRdr).toEqual({ type: 'ride_ended', endedAt: finishAt });

    spec.ws.close();
    rdr.ws.close();
  });
});

describe('event trash bin (POST / DELETE API.eventTrash and rideLog?trash=1)', () => {
  it('requires host auth and returns 404 for unknown events', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'A' })).data;

    expect((await ctx.app.request(API.eventTrash(event.id), { method: 'POST' })).status).toBe(401);
    expect((await ctx.app.request(API.eventTrash(event.id), { method: 'DELETE' })).status).toBe(401);
    expect(
      (
        await ctx.app.request(API.eventTrash(event.id), {
          method: 'POST',
          headers: { authorization: `Bearer ${rider.riderToken}` },
        })
      ).status,
    ).toBe(401);
    expect((await ctx.app.request(`${API.hostRideLog}?trash=1`)).status).toBe(401);

    expect((await ctx.app.request(API.eventTrash('missing'), { method: 'POST', headers: { cookie } })).status).toBe(404);
    expect((await ctx.app.request(API.eventTrash('missing'), { method: 'DELETE', headers: { cookie } })).status).toBe(404);
  });

  it('rejects trashing a live event with 409 event_live', async () => {
    const ctx = setup();
    const { cookie, event } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);

    const res = await ctx.app.request(API.eventTrash(event.id), { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'event_live' } });

    const list = (await (await ctx.app.request(API.events, { headers: { cookie } })).json()) as HostEventSummary[];
    expect(list.map((e) => e.id)).toEqual([event.id]);
  });

  it('hides trashed events from lists and ride log, exposes them via ?trash=1 (including scheduled), returns 410 externally, preserves host access and data, restores cleanly, and is idempotent', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-trash-'));
    tmpDirs.push(dataDir);
    const ctx = setup({ recap: { dataDir } });
    const { cookie, event: endedEv, links: endedLinks } = await hostWithEvent(ctx, { title: '測試已結束' });
    const hostHeaders = { cookie };

    // 幫 endedEv 加車手與重播資料，確認丟進垃圾桶不會刪資料
    ctx.clock.set(endedEv.startsAt + 60_000);
    const rider = (await joinRider(ctx.app, endedEv.id, endedLinks.riderInviteToken, { name: 'A' })).data;
    const riderHeaders = { authorization: `Bearer ${rider.riderToken}` };
    const specQ = `?t=${endedLinks.spectatorToken}`;
    await ctx.app.request(
      API.telemetry(endedEv.id),
      json({ reports: [{ ts: ctx.clock.now(), ...offset(150), speedMps: 8, source: 'phone' }] }, riderHeaders),
    );

    // 活動自然結束（仍在 7 天對外連結期限內）
    ctx.clock.set(endedEv.endsAt + 60_000);

    // 再建一個未開始的活動，用來測未開始丟進垃圾桶也會出現在 ?trash=1
    const schedEv = (await (
      await ctx.app.request(
        API.events,
        json(
          eventBody({
            title: '測試未開始',
            startsAt: ctx.clock.now() + 2 * 3600_000,
            endsAt: ctx.clock.now() + 5 * 3600_000,
          }),
          hostHeaders,
        ),
      )
    ).json()) as RideEvent;
    const schedLinks = (await (
      await ctx.app.request(API.eventLinks(schedEv.id), { headers: hostHeaders })
    ).json()) as EventLinks;

    // 移入前：列表有 2 筆、騎乘紀錄有 1 筆、垃圾桶空
    const beforeList = (await (await ctx.app.request(API.events, { headers: hostHeaders })).json()) as HostEventSummary[];
    expect(beforeList.map((e) => e.id).sort()).toEqual([endedEv.id, schedEv.id].sort());
    const beforeLog = RideLogResponse.parse(await (await ctx.app.request(API.hostRideLog, { headers: hostHeaders })).json());
    expect(beforeLog.entries.map((e) => e.eventId)).toEqual([endedEv.id]);
    const beforeTrash = RideLogTrashResponse.parse(
      await (await ctx.app.request(`${API.hostRideLog}?trash=1`, { headers: hostHeaders })).json(),
    );
    expect(beforeTrash.entries).toEqual([]);

    // 把已結束活動移入垃圾桶
    const trashAt1 = ctx.clock.now();
    const tr1 = await ctx.app.request(API.eventTrash(endedEv.id), { method: 'POST', headers: hostHeaders });
    expect(tr1.status).toBe(200);
    expect(((await tr1.json()) as RideEvent).trashedAt).toBe(trashAt1);

    // 冪等：時間前進後再 POST 一次，維持原 trashedAt
    ctx.clock.advance(5_000);
    const tr1Again = await ctx.app.request(API.eventTrash(endedEv.id), { method: 'POST', headers: hostHeaders });
    expect(tr1Again.status).toBe(200);
    expect(((await tr1Again.json()) as RideEvent).trashedAt).toBe(trashAt1);

    // 把未開始活動也移入垃圾桶
    const trashAt2 = ctx.clock.now();
    const tr2 = await ctx.app.request(API.eventTrash(schedEv.id), { method: 'POST', headers: hostHeaders });
    expect(tr2.status).toBe(200);
    expect(((await tr2.json()) as RideEvent).trashedAt).toBe(trashAt2);

    // 活動列表與騎乘紀錄都排除了垃圾桶項目
    expect((await (await ctx.app.request(API.events, { headers: hostHeaders })).json()) as HostEventSummary[]).toEqual([]);
    expect(
      RideLogResponse.parse(await (await ctx.app.request(API.hostRideLog, { headers: hostHeaders })).json()).entries,
    ).toEqual([]);

    // ?trash=1 同時列出兩個垃圾桶項目（含未開始的），最新的在前
    const trashLog = RideLogTrashResponse.parse(
      await (await ctx.app.request(`${API.hostRideLog}?trash=1`, { headers: hostHeaders })).json(),
    );
    expect(trashLog.entries.map((e) => ({ id: e.eventId, trashedAt: e.trashedAt }))).toEqual([
      { id: schedEv.id, trashedAt: trashAt2 },
      { id: endedEv.id, trashedAt: trashAt1 },
    ]);
    expect(trashLog.entries.find((e) => e.eventId === endedEv.id)!.riderCount).toBe(1);

    // 對外連結一律 410 link_expired（邀請、觀戰、快照、重播、回顧、聊天、加入）
    await expect410(await ctx.app.request(API.eventByToken(endedLinks.riderInviteToken)));
    await expect410(await ctx.app.request(API.eventByToken(endedLinks.spectatorToken)));
    await expect410(await ctx.app.request(API.eventByToken(schedLinks.riderInviteToken)));
    await expect410(await ctx.app.request(API.eventByToken(schedLinks.spectatorToken)));
    await expect410(await ctx.app.request(API.snapshot(endedEv.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.snapshot(endedEv.id) + specQ));
    await expect410(await ctx.app.request(API.eventReplay(endedEv.id) + specQ));
    await expect410(await ctx.app.request(API.eventRecap(endedEv.id) + specQ));
    await expect410(await ctx.app.request(API.eventChat(endedEv.id) + specQ));
    await expect410(
      await ctx.app.request(
        API.joinEvent(schedEv.id),
        json({ inviteToken: schedLinks.riderInviteToken, name: 'B', acceptedRules: true }),
      ),
    );

    // 主辦人存取不受影響，且資料都還在
    expect((await ctx.app.request(API.event(endedEv.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(endedEv.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventReplay(endedEv.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventRecap(endedEv.id), { headers: hostHeaders })).status).toBe(200);
    expect(ctx.services.riders.listByEvent(endedEv.id)).toHaveLength(1);
    expect(ctx.services.replay.load(endedEv.id).frames.length).toBeGreaterThanOrEqual(1);

    // 還原 endedEv（冪等）
    const res1 = await ctx.app.request(API.eventTrash(endedEv.id), { method: 'DELETE', headers: hostHeaders });
    expect(res1.status).toBe(200);
    expect(((await res1.json()) as RideEvent).trashedAt).toBeNull();
    const res1Again = await ctx.app.request(API.eventTrash(endedEv.id), { method: 'DELETE', headers: hostHeaders });
    expect(res1Again.status).toBe(200);
    expect(((await res1Again.json()) as RideEvent).trashedAt).toBeNull();

    // 還原後回到活動列表與騎乘紀錄、離開垃圾桶、對外連結恢復正常
    const afterList = (await (await ctx.app.request(API.events, { headers: hostHeaders })).json()) as HostEventSummary[];
    expect(afterList.map((e) => e.id)).toEqual([endedEv.id]);
    const afterLog = RideLogResponse.parse(await (await ctx.app.request(API.hostRideLog, { headers: hostHeaders })).json());
    expect(afterLog.entries.map((e) => e.eventId)).toEqual([endedEv.id]);
    const afterTrash = RideLogTrashResponse.parse(
      await (await ctx.app.request(`${API.hostRideLog}?trash=1`, { headers: hostHeaders })).json(),
    );
    expect(afterTrash.entries.map((e) => e.eventId)).toEqual([schedEv.id]);

    expect((await ctx.app.request(API.eventByToken(endedLinks.riderInviteToken))).status).toBe(200);
    expect((await ctx.app.request(API.eventByToken(endedLinks.spectatorToken))).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(endedEv.id), { headers: riderHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(endedEv.id) + specQ)).status).toBe(200);
    expect((await ctx.app.request(API.eventRecap(endedEv.id) + specQ)).status).toBe(200);

    // 還原後原本的過期期限規則依然有效（超過 7 天一樣回 410）
    ctx.clock.set(endedEv.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS);
    await expect410(await ctx.app.request(API.eventByToken(endedLinks.spectatorToken)));
    await expect410(await ctx.app.request(API.snapshot(endedEv.id) + specQ));
  });
});
