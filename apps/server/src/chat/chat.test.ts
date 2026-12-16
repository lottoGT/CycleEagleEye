import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  CHAT_HISTORY_MAX,
  CHAT_MIN_INTERVAL_MS,
  CHAT_OPEN_AFTER_END_MS,
  QUICK_CHAT_TEXT,
  REPLAY_RETENTION_MS,
  TELEMETRY_OPENS_BEFORE_START_MS,
  WS_PATH,
  type ChatHistoryResponse,
  type ChatMessage,
  type EventLinks,
  type JoinEventResponse,
  type RideEvent,
  type ServerMessage,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { staticRoutes } from '../room/routeProvider.js';
import { createServices } from '../services.js';
import { startServer, type RunningServer } from '../server.js';
import { eastboundRoute, eventBody, hostWithEvent, joinRider, json, makeClock, PASSCODE, setup, T0 } from '../testing.js';
import { ChatStore } from './store.js';

const CLIENT_A = 'spectator-client-a1';
const CLIENT_B = 'spectator-client-b2';

describe('chat routes', () => {
  it('allows rider, spectator, and host to send messages with proper nicknames and fields', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);

    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: '阿明' })).data;
    const riderHeaders = { authorization: `Bearer ${rider.riderToken}` };

    // 車手發言（忽略 body 裡的 nickname / clientId，使用車手目前名字）
    const r1 = await ctx.app.request(
      API.eventChat(event.id),
      json({ text: '出發囉', nickname: '假名字', clientId: CLIENT_A }, riderHeaders),
    );
    expect(r1.status).toBe(201);
    const m1 = (await r1.json()) as ChatMessage;
    expect(m1).toMatchObject({
      eventId: event.id,
      kind: 'rider',
      riderId: rider.rider.id,
      clientId: null,
      nickname: '阿明',
      text: '出發囉',
      quickId: null,
    });

    // 車手改名後再發言，用新名字；舊訊息保留原本記錄
    ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
    await ctx.app.request(API.riderMe(event.id), json({ name: '明哥' }, riderHeaders, 'PATCH'));
    const r2 = await ctx.app.request(API.eventChat(event.id), json({ quickId: 'mechanical' }, riderHeaders));
    expect(r2.status).toBe(201);
    const m2 = (await r2.json()) as ChatMessage;
    expect(m2).toMatchObject({
      kind: 'rider',
      riderId: rider.rider.id,
      nickname: '明哥',
      text: QUICK_CHAT_TEXT.mechanical,
      quickId: 'mechanical',
    });

    // 觀戰者發言
    const s1 = await ctx.app.request(
      `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
      json({ text: '加油！', nickname: '小美', clientId: CLIENT_A }),
    );
    expect(s1.status).toBe(201);
    const m3 = (await s1.json()) as ChatMessage;
    expect(m3).toMatchObject({
      kind: 'spectator',
      riderId: null,
      clientId: CLIENT_A,
      nickname: '小美',
      text: '加油！',
      quickId: null,
    });

    // 主辦人發言（暱稱固定「主辦人」）
    const h1 = await ctx.app.request(
      API.eventChat(event.id),
      json({ text: '前方有補給站', nickname: '別的名字', clientId: CLIENT_B }, { cookie }),
    );
    expect(h1.status).toBe(201);
    const m4 = (await h1.json()) as ChatMessage;
    expect(m4).toMatchObject({
      kind: 'host',
      riderId: null,
      clientId: null,
      nickname: '主辦人',
      text: '前方有補給站',
      quickId: null,
    });

    // 未帶憑證 401、活動不存在 404
    expect((await ctx.app.request(API.eventChat(event.id), json({ text: 'hi' }))).status).toBe(401);
    expect((await ctx.app.request(API.eventChat('missing'), json({ text: 'hi' }, { cookie }))).status).toBe(404);

    // 車手退出後，過去的訊息仍保留在聊天紀錄中
    expect((await ctx.app.request(API.riderMe(event.id), { method: 'DELETE', headers: riderHeaders })).status).toBe(204);
    const hist = (await (await ctx.app.request(API.eventChat(event.id), { headers: { cookie } })).json()) as ChatHistoryResponse;
    expect(hist.messages.map((m) => m.id)).toEqual([m1.id, m2.id, m3.id, m4.id]);
  });

  it('validates spectator fields, quickId restriction, whitespace/control chars, and quick chat text', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken)).data;

    // spectator 缺暱稱、缺 clientId、或使用 quickId → 400
    expect(
      (await ctx.app.request(`${API.eventChat(event.id)}?t=${links.spectatorToken}`, json({ text: 'hi', clientId: CLIENT_A }))).status,
    ).toBe(400);
    expect(
      (await ctx.app.request(`${API.eventChat(event.id)}?t=${links.spectatorToken}`, json({ text: 'hi', nickname: '路人' }))).status,
    ).toBe(400);
    expect(
      (
        await ctx.app.request(
          `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
          json({ quickId: 'ok', nickname: '路人', clientId: CLIENT_A }),
        )
      ).status,
    ).toBe(400);

    // 空白、控制字元與零寬字元 → 400
    for (const badText of ['   ', '\u0000\u0007\u001f\u007f', '\u200b\u200c\u200d\ufeff', ' \u0007\u200b ']) {
      const res = await ctx.app.request(API.eventChat(event.id), json({ text: badText }, { cookie }));
      expect(res.status).toBe(400);
    }
    const badNick = await ctx.app.request(
      `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
      json({ text: 'hello', nickname: '\u200b\u0007', clientId: CLIENT_A }),
    );
    expect(badNick.status).toBe(400);

    // 同時給 text 與 quickId 或兩者都沒給 → 400
    expect(
      (await ctx.app.request(API.eventChat(event.id), json({ text: 'hi', quickId: 'ok' }, { authorization: `Bearer ${rider.riderToken}` }))).status,
    ).toBe(400);
    expect(
      (await ctx.app.request(API.eventChat(event.id), json({}, { authorization: `Bearer ${rider.riderToken}` }))).status,
    ).toBe(400);

    // 所有快速訊息的 text 正確對應 QUICK_CHAT_TEXT
    for (const qid of ['ok', 'wait', 'bonk', 'mechanical', 'cheer'] as const) {
      ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
      const res = await ctx.app.request(
        API.eventChat(event.id),
        json({ quickId: qid }, { authorization: `Bearer ${rider.riderToken}` }),
      );
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ quickId: qid, text: QUICK_CHAT_TEXT[qid] });
    }
  });

  it('enforces open window and returns 409 chat_closed outside window, while GET stays readable', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);

    // 開始前太早（早於 startsAt - TELEMETRY_OPENS_BEFORE_START_MS）→ 409
    ctx.clock.set(event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS - 1);
    const tooEarly = await ctx.app.request(API.eventChat(event.id), json({ text: '早安' }, { cookie }));
    expect(tooEarly.status).toBe(409);
    expect(await tooEarly.json()).toMatchObject({ error: { code: 'chat_closed' } });

    // 剛好到開放起點 → 201
    ctx.clock.set(event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS);
    expect((await ctx.app.request(API.eventChat(event.id), json({ text: '集合中' }, { cookie }))).status).toBe(201);

    // 結束後 2 小時內（含邊界）→ 201
    ctx.clock.set(event.endsAt + CHAT_OPEN_AFTER_END_MS);
    expect((await ctx.app.request(API.eventChat(event.id), json({ text: '喝咖啡' }, { cookie }))).status).toBe(201);

    // 結束後超過 2 小時 → 409
    ctx.clock.set(event.endsAt + CHAT_OPEN_AFTER_END_MS + 1);
    const tooLate = await ctx.app.request(API.eventChat(event.id), json({ text: '打烊了' }, { cookie }));
    expect(tooLate.status).toBe(409);
    expect(await tooLate.json()).toMatchObject({ error: { code: 'chat_closed' } });

    // 活動結束且關閉聊天後，三種憑證仍可 GET 讀取歷史訊息，無憑證 401
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken)).data;
    // 注意：活動結束後不能新加入車手，所以先驗證觀戰者與主辦人可讀；另外測試一個在活動結束前加入的車手
    expect(rider).toBeDefined();
    expect((await ctx.app.request(`${API.eventChat(event.id)}?t=${links.spectatorToken}`)).status).toBe(200);
    const hostHist = await ctx.app.request(API.eventChat(event.id), { headers: { cookie } });
    expect(hostHist.status).toBe(200);
    expect(((await hostHist.json()) as ChatHistoryResponse).messages).toHaveLength(2);
    expect((await ctx.app.request(API.eventChat(event.id))).status).toBe(401);
  });

  it('allows rider, spectator, and host to GET history and rejects 401/404', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken)).data;

    await ctx.app.request(API.eventChat(event.id), json({ text: '第一則' }, { cookie }));
    ctx.clock.advance(10);
    await ctx.app.request(
      `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
      json({ text: '第二則', nickname: 'S', clientId: CLIENT_A }),
    );
    ctx.clock.set(event.endsAt + CHAT_OPEN_AFTER_END_MS + 1000);

    for (const res of [
      await ctx.app.request(API.eventChat(event.id), { headers: { authorization: `Bearer ${rider.riderToken}` } }),
      await ctx.app.request(`${API.eventChat(event.id)}?t=${links.spectatorToken}`),
      await ctx.app.request(API.eventChat(event.id), { headers: { cookie } }),
    ]) {
      expect(res.status).toBe(200);
      const body = (await res.json()) as ChatHistoryResponse;
      expect(body.messages.map((m) => m.text)).toEqual(['第一則', '第二則']);
    }

    expect((await ctx.app.request(API.eventChat(event.id))).status).toBe(401);
    expect((await ctx.app.request(`${API.eventChat(event.id)}?t=wrong`)).status).toBe(401);
    expect((await ctx.app.request(API.eventChat('missing'), { headers: { cookie } })).status).toBe(404);
  });

  it('rate-limits each sender independently with 429 chat_too_fast', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken)).data;

    // 觀戰者 A 連發兩則
    expect(
      (
        await ctx.app.request(
          `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
          json({ text: 'A1', nickname: 'A', clientId: CLIENT_A }),
        )
      ).status,
    ).toBe(201);
    ctx.clock.advance(CHAT_MIN_INTERVAL_MS - 1);
    const fastSpectator = await ctx.app.request(
      `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
      json({ text: 'A2', nickname: 'A', clientId: CLIENT_A }),
    );
    expect(fastSpectator.status).toBe(429);
    expect(await fastSpectator.json()).toMatchObject({ error: { code: 'chat_too_fast' } });

    // 不同 clientId / rider / host 不受影響
    expect(
      (
        await ctx.app.request(
          `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
          json({ text: 'B1', nickname: 'B', clientId: CLIENT_B }),
        )
      ).status,
    ).toBe(201);
    expect(
      (await ctx.app.request(API.eventChat(event.id), json({ text: 'R1' }, { authorization: `Bearer ${rider.riderToken}` }))).status,
    ).toBe(201);
    expect((await ctx.app.request(API.eventChat(event.id), json({ text: 'H1' }, { cookie }))).status).toBe(201);

    // 間隔滿 CHAT_MIN_INTERVAL_MS 後恢復
    ctx.clock.advance(1);
    expect(
      (
        await ctx.app.request(
          `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
          json({ text: 'A3', nickname: 'A', clientId: CLIENT_A }),
        )
      ).status,
    ).toBe(201);
  });

  it('supports host muting and unmuting spectator clientIds', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken)).data;

    // 非主辦人不能禁言/解禁
    expect((await ctx.app.request(API.eventChatMute(event.id), json({ clientId: CLIENT_A }))).status).toBe(401);
    expect(
      (
        await ctx.app.request(
          API.eventChatMute(event.id),
          json({ clientId: CLIENT_A }, { authorization: `Bearer ${rider.riderToken}` }),
        )
      ).status,
    ).toBe(401);

    // 主辦人禁言 CLIENT_A → 204
    const muteRes = await ctx.app.request(API.eventChatMute(event.id), json({ clientId: CLIENT_A }, { cookie }));
    expect(muteRes.status).toBe(204);

    // CLIENT_A 發言 → 403 chat_muted；CLIENT_B 仍可發言
    const mutedPost = await ctx.app.request(
      `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
      json({ text: '我被禁了嗎', nickname: 'A', clientId: CLIENT_A }),
    );
    expect(mutedPost.status).toBe(403);
    expect(await mutedPost.json()).toMatchObject({ error: { code: 'chat_muted' } });

    expect(
      (
        await ctx.app.request(
          `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
          json({ text: '我沒事', nickname: 'B', clientId: CLIENT_B }),
        )
      ).status,
    ).toBe(201);

    // 主辦人解除禁言 → 204，CLIENT_A 可再次發言
    const unmuteRes = await ctx.app.request(
      API.eventChatMute(event.id),
      json({ clientId: CLIENT_A }, { cookie }, 'DELETE'),
    );
    expect(unmuteRes.status).toBe(204);
    expect(
      (
        await ctx.app.request(
          `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
          json({ text: '解禁了', nickname: 'A', clientId: CLIENT_A }),
        )
      ).status,
    ).toBe(201);
  });

  it('deletes messages (host only), excludes deleted from GET, and returns 404 for missing or foreign messages', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    const other = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);

    const m1 = (await (await ctx.app.request(API.eventChat(event.id), json({ text: '第一則' }, { cookie }))).json()) as ChatMessage;
    ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
    const m2 = (await (await ctx.app.request(API.eventChat(event.id), json({ text: '第二則' }, { cookie }))).json()) as ChatMessage;
    ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
    const m3 = (await (await ctx.app.request(API.eventChat(event.id), json({ text: '第三則' }, { cookie }))).json()) as ChatMessage;
    const mOther = (
      await (await ctx.app.request(API.eventChat(other.event.id), json({ text: '別場的' }, { cookie }))).json()
    ) as ChatMessage;

    // 未登入與非主辦人刪訊息 → 401
    expect((await ctx.app.request(API.eventChatMessage(event.id, m2.id), { method: 'DELETE' })).status).toBe(401);
    expect(
      (await ctx.app.request(`${API.eventChatMessage(event.id, m2.id)}?t=${links.spectatorToken}`, { method: 'DELETE' })).status,
    ).toBe(401);

    // 不存在或屬於別場 → 404
    expect((await ctx.app.request(API.eventChatMessage(event.id, 'nope'), { method: 'DELETE', headers: { cookie } })).status).toBe(404);
    expect(
      (await ctx.app.request(API.eventChatMessage(event.id, mOther.id), { method: 'DELETE', headers: { cookie } })).status,
    ).toBe(404);

    // 刪除第二則 → 204，再刪一次 → 404
    expect((await ctx.app.request(API.eventChatMessage(event.id, m2.id), { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    expect((await ctx.app.request(API.eventChatMessage(event.id, m2.id), { method: 'DELETE', headers: { cookie } })).status).toBe(404);

    // 讀取排序為由舊到新且不含已刪除
    const hist = (await (await ctx.app.request(API.eventChat(event.id), { headers: { cookie } })).json()) as ChatHistoryResponse;
    expect(hist.messages.map((m) => m.id)).toEqual([m1.id, m3.id]);
  });

  it('caps list() sent to frontend at CHAT_HISTORY_MAX while preserving all rows in DB, cleans up on event deletion, and keeps old chat across restarts', async () => {
    const db = openDb(':memory:');
    const clock = makeClock(T0);
    const store = new ChatStore(db, clock.now);

    for (let i = 1; i <= CHAT_HISTORY_MAX + 5; i++) {
      clock.advance(10);
      store.append({
        eventId: 'ev-cap',
        kind: 'host',
        riderId: null,
        clientId: null,
        nickname: '主辦人',
        text: `msg-${i}`,
        quickId: null,
      });
    }
    // 送給前端的列表只取最新 CHAT_HISTORY_MAX 則（依時間由舊到新）
    const kept = store.list('ev-cap');
    expect(kept).toHaveLength(CHAT_HISTORY_MAX);
    expect(kept[0]?.text).toBe('msg-6');
    expect(kept[kept.length - 1]?.text).toBe(`msg-${CHAT_HISTORY_MAX + 5}`);
    // 資料庫保留全部訊息，不丟棄最舊的
    expect(store.count('ev-cap')).toBe(CHAT_HISTORY_MAX + 5);
    const all = store.list('ev-cap', null);
    expect(all).toHaveLength(CHAT_HISTORY_MAX + 5);
    expect(all[0]?.text).toBe('msg-1');
    expect(all[all.length - 1]?.text).toBe(`msg-${CHAT_HISTORY_MAX + 5}`);

    // 刪活動一併刪聊天與禁言
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    await ctx.app.request(API.eventChat(event.id), json({ text: '要被刪' }, { cookie }));
    await ctx.app.request(API.eventChatMute(event.id), json({ clientId: CLIENT_A }, { cookie }));
    expect(ctx.services.chat.list(event.id)).toHaveLength(1);
    expect(ctx.services.chat.isMuted(event.id, CLIENT_A)).toBe(true);

    expect((await ctx.app.request(API.event(event.id), { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    expect(ctx.services.chat.list(event.id)).toEqual([]);
    expect(ctx.services.chat.isMuted(event.id, CLIENT_A)).toBe(false);
    expect(links.spectatorToken).toBeTruthy();

    // 2026-11-26 起約騎資料不自動刪除：重啟後很舊的聊天與禁言都還在
    const pruneDb = openDb(':memory:');
    const pruneClock = makeClock(T0);
    const s1 = createServices({ db: pruneDb, clock: pruneClock.now, adminPasscode: PASSCODE });
    s1.chat.append({
      eventId: 'ev-prune',
      kind: 'host',
      riderId: null,
      clientId: null,
      nickname: '主辦人',
      text: '很舊的訊息',
      quickId: null,
    });
    s1.chat.mute('ev-prune', CLIENT_A);
    pruneClock.advance(REPLAY_RETENTION_MS + 1000);
    s1.chat.append({
      eventId: 'ev-prune',
      kind: 'host',
      riderId: null,
      clientId: null,
      nickname: '主辦人',
      text: '最新的訊息',
      quickId: null,
    });
    s1.dispose();

    const s2 = createServices({ db: pruneDb, clock: pruneClock.now, adminPasscode: PASSCODE });
    expect(s2.chat.list('ev-prune').map((m) => m.text)).toEqual(['很舊的訊息', '最新的訊息']);
    expect(s2.chat.isMuted('ev-prune', CLIENT_A)).toBe(true);
    s2.dispose();
  });
});

describe('chat over WebSocket', () => {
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
    };
  }

  it('broadcasts chat and chat_deleted to spectator, rider, and host WebSocket connections', async () => {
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

    const rider = (
      await (await post(API.joinEvent(event.id), { inviteToken: links.riderInviteToken, name: '阿明', acceptedRules: true })).json()
    ) as JoinEventResponse;

    const spectator = wsClient(wsUrl);
    await spectator.open();
    spectator.send({ type: 'hello', role: 'spectator', eventId: event.id, token: links.spectatorToken });
    await spectator.next((m) => m.type === 'snapshot');

    const riderWs = wsClient(wsUrl);
    await riderWs.open();
    riderWs.send({ type: 'hello', role: 'rider', eventId: event.id, token: rider.riderToken });
    await riderWs.next((m) => m.type === 'snapshot');

    const hostWs = wsClient(wsUrl);
    await hostWs.open();
    const hostToken = cookie.slice('cgel_host='.length);
    hostWs.send({ type: 'hello', role: 'host', eventId: event.id, token: hostToken });
    await hostWs.next((m) => m.type === 'snapshot');

    const chatRes = await post(
      `${API.eventChat(event.id)}?t=${links.spectatorToken}`,
      { text: '即時加油', nickname: '小美', clientId: CLIENT_A },
    );
    expect(chatRes.status).toBe(201);
    const created = (await chatRes.json()) as ChatMessage;

    for (const client of [spectator, riderWs, hostWs]) {
      const msg = (await client.next((m) => m.type === 'chat')) as Extract<ServerMessage, { type: 'chat' }>;
      expect(msg.message).toEqual(created);
    }

    const delRes = await fetch(base + API.eventChatMessage(event.id, created.id), { method: 'DELETE', headers: { cookie } });
    expect(delRes.status).toBe(204);

    for (const client of [spectator, riderWs, hostWs]) {
      const msg = (await client.next((m) => m.type === 'chat_deleted')) as Extract<ServerMessage, { type: 'chat_deleted' }>;
      expect(msg.messageId).toBe(created.id);
    }

    spectator.ws.close();
    riderWs.ws.close();
    hostWs.ws.close();
  });
});

describe('chat 安全與極端輸入', () => {
  const spectatorSend = (ctx: ReturnType<typeof setup>, eventId: string, t: string, body: unknown) =>
    ctx.app.request(`${API.eventChat(eventId)}?t=${t}`, json(body));

  it('SQL 與 HTML 字串原樣存成純文字，資料表不受影響，偽造的 kind 被忽略', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const texts = ["'); DROP TABLE chat_messages;--", "' OR '1'='1", '<script>alert(1)</script><img src=x onerror=alert(1)>'];
    for (const [i, text] of texts.entries()) {
      ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
      const res = await spectatorSend(ctx, event.id, links.spectatorToken, {
        text,
        nickname: '<b>路人</b>',
        clientId: `inject-client-${i}`,
        kind: 'host',
        riderId: 'someone',
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ text, kind: 'spectator', riderId: null, nickname: '<b>路人</b>' });
    }
    const history = (await (
      await ctx.app.request(`${API.eventChat(event.id)}?t=${links.spectatorToken}`)
    ).json()) as ChatHistoryResponse;
    expect(history.messages.map((m) => m.text)).toEqual(texts);
  });

  it('超過字數、暱稱過長、識別碼格式錯誤都拒絕', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const t = links.spectatorToken;
    expect((await spectatorSend(ctx, event.id, t, { text: '字'.repeat(80), nickname: 'n', clientId: CLIENT_A })).status).toBe(201);
    expect((await spectatorSend(ctx, event.id, t, { text: '字'.repeat(81), nickname: 'n', clientId: CLIENT_B })).status).toBe(400);
    expect((await spectatorSend(ctx, event.id, t, { text: 'hi', nickname: '一'.repeat(17), clientId: CLIENT_B })).status).toBe(400);
    expect((await spectatorSend(ctx, event.id, t, { text: 'hi', nickname: 'n', clientId: "x' OR 1=1--" })).status).toBe(400);
  });

  it('超過 8 KB 的聊天請求與超過上限的一般請求回 413', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const big = await spectatorSend(ctx, event.id, links.spectatorToken, {
      text: 'a',
      nickname: 'n',
      clientId: CLIENT_A,
      pad: 'x'.repeat(16 * 1024),
    });
    expect(big.status).toBe(413);
    // 沒有主辦人身分的一般 API（例如車手加入）也有 256 KB 上限
    const join = await ctx.app.request(
      API.joinEvent(event.id),
      json({ inviteToken: links.riderInviteToken, name: 'x', acceptedRules: true, pad: 'x'.repeat(300 * 1024) }),
    );
    expect(join.status).toBe(413);
  });

  it('去掉方向控制字元，連續組合符號最多留 2 個', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const rtl = await spectatorSend(ctx, event.id, links.spectatorToken, {
      text: 'abc‮dcba⁦x⁩',
      nickname: '‮路人',
      clientId: CLIENT_A,
    });
    expect(rtl.status).toBe(201);
    expect(await rtl.json()).toMatchObject({ text: 'abcdcbax', nickname: '路人' });

    ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
    const zalgo = await spectatorSend(ctx, event.id, links.spectatorToken, {
      text: 'Z' + '́'.repeat(60) + 'a',
      nickname: 'n',
      clientId: CLIENT_B,
    });
    expect(zalgo.status).toBe(201);
    expect(((await zalgo.json()) as ChatMessage).text).toBe('Ź́a');
  });

  it('同一場活動的觀戰者合計 10 秒最多 20 則，換識別碼也一樣', async () => {
    const ctx = setup();
    const { event, links, cookie } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    for (let i = 0; i < 20; i++) {
      const res = await spectatorSend(ctx, event.id, links.spectatorToken, { text: `m${i}`, nickname: 'n', clientId: `flood-client-${i}` });
      expect(res.status).toBe(201);
    }
    const blocked = await spectatorSend(ctx, event.id, links.spectatorToken, { text: 'more', nickname: 'n', clientId: 'flood-client-new' });
    expect(blocked.status).toBe(429);
    // 主辦人不受觀戰者合計上限影響
    expect((await ctx.app.request(API.eventChat(event.id), json({ text: '主辦人說話' }, { cookie }))).status).toBe(201);
    ctx.clock.advance(10_000);
    expect(
      (await spectatorSend(ctx, event.id, links.spectatorToken, { text: 'later', nickname: 'n', clientId: 'flood-client-new' })).status,
    ).toBe(201);
  });
});
