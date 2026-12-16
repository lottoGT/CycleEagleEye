import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  API,
  PRIVACY_ENDPOINT_DEFAULT_M,
  REPLAY_SAMPLE_MS,
  WS_PATH,
  haversineM,
  type HostRider,
  type PrivacyZone,
  type RecapData,
  type ReplayLog,
  type RideEvent,
  type RideLogResponse,
  type RiderEffort,
  type RiderPrivacyZones,
  type RoomSnapshot,
  type ServerMessage,
  type TelemetryReport,
} from '@cgel/shared';
import { attachRoomSocket } from '../room/ws.js';
import { migrate, openDb } from '../db.js';
import { EventStore } from '../events/store.js';
import { RiderStore } from '../riders/store.js';
import { PrivacyZoneStore } from './store.js';
import {
  hostWithEvent,
  joinRider,
  json,
  offset,
  setup,
} from '../testing.js';
import {
  effectivePrivacyEndpointM,
  evaluateLivePrivacy,
  filterPublicSequence,
  isInPrivacyZone,
  shouldHideEnd,
} from './filter.js';

function pointEast(distM: number, dyM = 0) {
  return offset(distM, dyM);
}

function telemetryAt(distM: number, ts: number, overrides: Partial<TelemetryReport> = {}): TelemetryReport {
  return {
    ts,
    ...pointEast(distM),
    speedMps: 10,
    hrBpm: 145,
    powerW: 220,
    source: 'phone',
    ...overrides,
  };
}

describe('privacy pure filter functions', () => {
  it('resolves effective endpoint distance and end-hiding rules', () => {
    expect(effectivePrivacyEndpointM({})).toBe(PRIVACY_ENDPOINT_DEFAULT_M);
    expect(effectivePrivacyEndpointM({ privacyEndpointM: 0 })).toBe(0);
    expect(effectivePrivacyEndpointM({ privacyEndpointM: 500 })).toBe(500);

    expect(shouldHideEnd({ status: 'scheduled' }, { finishedAt: null })).toBe(false);
    expect(shouldHideEnd({ status: 'live' }, { finishedAt: null })).toBe(false);
    expect(shouldHideEnd({ status: 'live' }, { finishedAt: 12345 })).toBe(true);
    expect(shouldHideEnd({ status: 'ended' }, { finishedAt: null })).toBe(true);
    expect(shouldHideEnd({ status: 'live' }, { finishedAt: 12345 }, false)).toBe(false);
    expect(shouldHideEnd({ status: 'ended' }, { finishedAt: null }, false)).toBe(false);
  });

  it('evaluates live privacy for start hiding and custom privacy zone freezing', () => {
    const home = pointEast(600);
    const zones: PrivacyZone[] = [{ lat: home.lat, lng: home.lng, radiusM: 150, label: '家' }];

    expect(isInPrivacyZone(pointEast(600), zones)).toBe(true);
    expect(isInPrivacyZone(pointEast(740), zones)).toBe(true);
    expect(isInPrivacyZone(pointEast(800), zones)).toBe(false);

    // 起點未滿 300 m：預設 hideStart = true 不公開；hideStart = false 或 endpointM = 0 則立即公開
    const p250 = pointEast(250);
    const beforeStart = evaluateLivePrivacy({
      riddenM: 250,
      current: p250,
      lastPublic: null,
      endpointM: 300,
      zones,
    });
    expect(beforeStart).toEqual({ visible: false, frozen: false, publicState: null });

    const startShown = evaluateLivePrivacy({
      riddenM: 0,
      current: pointEast(0),
      lastPublic: null,
      endpointM: 300,
      hideStart: false,
      zones,
    });
    expect(startShown).toEqual({ visible: true, frozen: false, publicState: pointEast(0) });

    const disabledEndpoint = evaluateLivePrivacy({
      riddenM: 0,
      current: pointEast(0),
      lastPublic: null,
      endpointM: 0,
      hideStart: true,
      zones,
    });
    expect(disabledEndpoint).toEqual({ visible: true, frozen: false, publicState: pointEast(0) });

    // 超過 300 m 且不在隱私區：公開
    const p400 = pointEast(400);
    const open = evaluateLivePrivacy({
      riddenM: 400,
      current: p400,
      lastPublic: null,
      endpointM: 300,
      zones,
    });
    expect(open).toEqual({ visible: true, frozen: false, publicState: p400 });

    // 進入隱私區：凍結在進區前最後公開位置
    const frozen = evaluateLivePrivacy({
      riddenM: 600,
      current: pointEast(600),
      lastPublic: p400,
      endpointM: 300,
      zones,
    });
    expect(frozen).toEqual({ visible: true, frozen: true, publicState: p400 });

    // 從未有公開位置就在隱私區內：直接隱藏
    const hiddenInZone = evaluateLivePrivacy({
      riddenM: 600,
      current: pointEast(600),
      lastPublic: null,
      endpointM: 0,
      zones,
    });
    expect(hiddenInZone).toEqual({ visible: false, frozen: true, publicState: null });

    // 新加的隱私區包住原本的 lastPublic：不可回傳區內舊點，改隱藏
    const newlyCovered = evaluateLivePrivacy({
      riddenM: 600,
      current: pointEast(600),
      lastPublic: pointEast(610),
      endpointM: 0,
      zones,
    });
    expect(newlyCovered).toEqual({ visible: false, frozen: true, publicState: null });

    // 離開隱私區：恢復公開
    const p900 = pointEast(900);
    const resumed = evaluateLivePrivacy({
      riddenM: 900,
      current: p900,
      lastPublic: p400,
      endpointM: 300,
      zones,
    });
    expect(resumed).toEqual({ visible: true, frozen: false, publicState: p900 });
  });

  it('filters start, end, stationary GPS hover, and privacy zones from sequences', () => {
    // 模擬起點在家裡 GPS 原地晃動 5 筆（位移 < 3m），再往東騎 2000 m，最後再晃 3 筆
    const seq = [
      { t: 0, tag: 0, ...pointEast(0) },
      { t: 1000, tag: 1, ...pointEast(1) },
      { t: 2000, tag: 2, ...pointEast(0.5) },
      { t: 3000, tag: 3, ...pointEast(1.5) },
      { t: 4000, tag: 4, ...pointEast(0) },
      ...[200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000].map((d, i) => ({
        t: 10_000 + i * 5000,
        tag: d,
        ...pointEast(d),
      })),
      { t: 60_000, tag: 2001, ...pointEast(2001) },
      { t: 61_000, tag: 2002, ...pointEast(2000) },
    ];
    const midZone: PrivacyZone = { ...pointEast(1000), radiusM: 150, label: '公司' };

    // 進行中（hideStart = true, hideEnd = false）：拿掉起點 <= 300 m 與隱私區內（1000 m），保留尾端
    const liveFiltered = filterPublicSequence(seq, { endpointM: 300, hideStart: true, hideEnd: false, zones: [midZone] });
    expect(liveFiltered.map((p) => p.tag)).toEqual([400, 600, 800, 1200, 1400, 1600, 1800, 2000, 2001, 2002]);

    // 結束後（hideStart = true, hideEnd = true）：頭尾各 300 m（<= 300 與 >= 1700）與隱私區內（1000 m）都拿掉
    const endedFiltered = filterPublicSequence(seq, { endpointM: 300, hideStart: true, hideEnd: true, zones: [midZone] });
    expect(endedFiltered.map((p) => p.tag)).toEqual([400, 600, 800, 1200, 1400, 1600]);

    // 只隱藏終點（hideStart = false, hideEnd = true）：保留起點（含 0 m），拿掉尾端與隱私區
    const onlyEndFiltered = filterPublicSequence(seq, { endpointM: 300, hideStart: false, hideEnd: true, zones: [midZone] });
    expect(onlyEndFiltered.map((p) => p.tag)).toEqual([0, 1, 2, 3, 4, 200, 400, 600, 800, 1200, 1400, 1600]);

    // 都不隱藏（hideStart = false, hideEnd = false）：頭尾皆保留，仍拿掉自訂隱私區
    const noneFiltered = filterPublicSequence(seq, { endpointM: 300, hideStart: false, hideEnd: false, zones: [midZone] });
    expect(noneFiltered.map((p) => p.tag)).toEqual([
      0, 1, 2, 3, 4, 200, 400, 600, 800, 1200, 1400, 1600, 1800, 2000, 2001, 2002,
    ]);

    // 活動距離為 0：即使 hideStart/hideEnd 都為 true 也無效，頭尾皆保留
    const zeroEndpoint = filterPublicSequence(seq, { endpointM: 0, hideStart: true, hideEnd: true, zones: [midZone] });
    expect(zeroEndpoint.map((p) => p.tag)).toEqual(noneFiltered.map((p) => p.tag));
  });
});

describe('privacy routes, live snapshots, replay, recap, scene, rideLog, and zero-leak checks', () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it('enforces auth, validation, max count, replacement, and cascade delete on privacy zones API', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    const alice = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Alice' })).data;
    const bob = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Bob' })).data;
    const other = await hostWithEvent(ctx, { title: '別場' });

    // 未登入、主辦人 cookie、觀戰 token、別場 eventId 都不可讀寫
    expect((await ctx.app.request(API.riderPrivacyZones(event.id))).status).toBe(401);
    expect((await ctx.app.request(API.riderPrivacyZones(event.id), { headers: { cookie } })).status).toBe(401);
    expect(
      (await ctx.app.request(`${API.riderPrivacyZones(event.id)}?t=${links.spectatorToken}`)).status,
    ).toBe(401);
    expect(
      (
        await ctx.app.request(API.riderPrivacyZones(other.event.id), {
          headers: { authorization: `Bearer ${alice.riderToken}` },
        })
      ).status,
    ).toBe(401);

    // 初始為空陣列且 hideStart／hideEnd 預設都為 true
    const initRes = await ctx.app.request(API.riderPrivacyZones(event.id), {
      headers: { authorization: `Bearer ${alice.riderToken}` },
    });
    expect(initRes.status).toBe(200);
    expect((await initRes.json()) as RiderPrivacyZones).toEqual({ zones: [], hideStart: true, hideEnd: true });

    // 驗證上限與欄位範圍
    const fourZones: PrivacyZone[] = [1, 2, 3, 4].map((i) => ({
      ...pointEast(i * 500),
      radiusM: 200,
      label: `Z${i}`,
    }));
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json({ zones: fourZones }, { authorization: `Bearer ${alice.riderToken}` }, 'PUT'),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json(
            { zones: [{ ...pointEast(100), radiusM: 50 }] },
            { authorization: `Bearer ${alice.riderToken}` },
            'PUT',
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json(
            { zones: [{ ...pointEast(100), radiusM: 1200 }] },
            { authorization: `Bearer ${alice.riderToken}` },
            'PUT',
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json(
            { zones: [{ ...pointEast(100), radiusM: 300, label: 'x'.repeat(21) }] },
            { authorization: `Bearer ${alice.riderToken}` },
            'PUT',
          ),
        )
      ).status,
    ).toBe(400);

    // 合法 PUT：整組取代、修剪空白、空白標籤省略
    const putRes = await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json(
        {
          zones: [
            { ...pointEast(500), radiusM: 250, label: '  我家  ' },
            { ...pointEast(1500), radiusM: 500, label: '   ' },
          ],
        },
        { authorization: `Bearer ${alice.riderToken}` },
        'PUT',
      ),
    );
    expect(putRes.status).toBe(200);
    const saved = (await putRes.json()) as RiderPrivacyZones;
    expect(saved.zones).toHaveLength(2);
    expect(saved.zones[0]!.label).toBe('我家');
    expect(saved.zones[1]!.label).toBeUndefined();
    expect(saved.hideStart).toBe(true);
    expect(saved.hideEnd).toBe(true);

    // PUT 只改 hideStart 時，hideEnd 維持原值；之後 PUT 沒帶 hideStart／hideEnd 也維持原值
    const putStartFalse = await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: saved.zones, hideStart: false }, { authorization: `Bearer ${alice.riderToken}` }, 'PUT'),
    );
    expect(putStartFalse.status).toBe(200);
    expect((await putStartFalse.json()) as RiderPrivacyZones).toEqual({
      zones: saved.zones,
      hideStart: false,
      hideEnd: true,
    });

    const putOmitBoth = await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: [saved.zones[0]!] }, { authorization: `Bearer ${alice.riderToken}` }, 'PUT'),
    );
    expect(putOmitBoth.status).toBe(200);
    expect((await putOmitBoth.json()) as RiderPrivacyZones).toEqual({
      zones: [saved.zones[0]!],
      hideStart: false,
      hideEnd: true,
    });

    const putEndFalse = await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: [], hideEnd: false }, { authorization: `Bearer ${alice.riderToken}` }, 'PUT'),
    );
    expect(putEndFalse.status).toBe(200);
    expect((await putEndFalse.json()) as RiderPrivacyZones).toEqual({
      zones: [],
      hideStart: false,
      hideEnd: false,
    });

    const getAfter = await ctx.app.request(API.riderPrivacyZones(event.id), {
      headers: { authorization: `Bearer ${alice.riderToken}` },
    });
    expect(getAfter.status).toBe(200);
    expect((await getAfter.json()) as RiderPrivacyZones).toEqual({
      zones: [],
      hideStart: false,
      hideEnd: false,
    });

    // Bob 看不到 Alice 的隱私區與開關設定，預設仍是 true
    const bobRes = await ctx.app.request(API.riderPrivacyZones(event.id), {
      headers: { authorization: `Bearer ${bob.riderToken}` },
    });
    expect((await bobRes.json()) as RiderPrivacyZones).toEqual({ zones: [], hideStart: true, hideEnd: true });

    // 另一場活動的同名車手不沿用這場設定
    const aliceOther = (await joinRider(ctx.app, other.event.id, other.links.riderInviteToken, { name: 'Alice' })).data;
    const otherRes = await ctx.app.request(API.riderPrivacyZones(other.event.id), {
      headers: { authorization: `Bearer ${aliceOther.riderToken}` },
    });
    expect((await otherRes.json()) as RiderPrivacyZones).toEqual({ zones: [], hideStart: true, hideEnd: true });

    // 車手退出後隱私區資料一併串聯刪除（恢復預設）
    expect(
      (
        await ctx.app.request(API.riderMe(event.id), {
          method: 'DELETE',
          headers: { authorization: `Bearer ${alice.riderToken}` },
        })
      ).status,
    ).toBe(204);
    expect(ctx.services.privacy.get(alice.rider.id)).toEqual([]);
    expect(ctx.services.privacy.getSettings(alice.rider.id)).toEqual({ zones: [], hideStart: true, hideEnd: true });
  });

  it('persists event.privacyEndpointM (default 300, 0 disables, PATCH updates)', async () => {
    const ctx = setup();
    const { cookie } = await hostWithEvent(ctx);

    // 不帶 privacyEndpointM 建立活動：回傳不帶或預設 300 生效
    const createDefault = await ctx.app.request(
      API.events,
      json(
        {
          title: '預設隱私距離',
          description: '',
          rules: [],
          meetingPoint: '捷運劍潭站',
          startsAt: ctx.clock.now(),
          endsAt: ctx.clock.now() + 3 * 3600_000,
          routeId: null,
          region: 'TW',
        },
        { cookie },
      ),
    );
    expect(createDefault.status).toBe(201);
    const evDefault = (await createDefault.json()) as RideEvent;
    expect(effectivePrivacyEndpointM(evDefault)).toBe(300);

    // PATCH 改成 600，再改回 0
    const p600 = await ctx.app.request(API.event(evDefault.id), json({ privacyEndpointM: 600 }, { cookie }, 'PATCH'));
    expect(p600.status).toBe(200);
    expect(((await p600.json()) as RideEvent).privacyEndpointM).toBe(600);

    const p0 = await ctx.app.request(API.event(evDefault.id), json({ privacyEndpointM: 0 }, { cookie }, 'PATCH'));
    expect(p0.status).toBe(200);
    expect(((await p0.json()) as RideEvent).privacyEndpointM).toBe(0);

    // 超出範圍（> 2000 或負數）回 400
    expect(
      (await ctx.app.request(API.event(evDefault.id), json({ privacyEndpointM: 2500 }, { cookie }, 'PATCH'))).status,
    ).toBe(400);
    expect(
      (await ctx.app.request(API.event(evDefault.id), json({ privacyEndpointM: -10 }, { cookie }, 'PATCH'))).status,
    ).toBe(400);
  });

  it('hides start in public live snapshots (HTTP + WS), freezes inside privacy zone without leaking reason, and lets rider see self', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx, { privacyEndpointM: 300 });
    ctx.clock.set(event.startsAt + 60_000);

    const alice = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Alice' })).data;
    const bob = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Bob' })).data;

    // Alice 設一個隱私區在 1000 m 處（半徑 200 m）
    const secretLabel = 'SECRET_HOME_9911';
    const zoneCenter = pointEast(1000);
    const zonePut = await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json(
        { zones: [{ lat: zoneCenter.lat, lng: zoneCenter.lng, radiusM: 200, label: secretLabel }] },
        { authorization: `Bearer ${alice.riderToken}` },
        'PUT',
      ),
    );
    expect(zonePut.status).toBe(200);

    // 啟動 WebSocket server 測試即時廣播
    const server = http.createServer();
    const wss = attachRoomSocket(server, ctx.services);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const connectWs = async (hello: { role: 'rider' | 'spectator'; token: string }) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`);
      const msgs: ServerMessage[] = [];
      ws.on('message', (raw) => msgs.push(JSON.parse(String(raw)) as ServerMessage));
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      cleanups.push(() => ws.close());
      ws.send(JSON.stringify({ type: 'hello', eventId: event.id, ...hello }));
      await waitFor(() => msgs.some((m) => m.type === 'snapshot'));
      return { ws, msgs };
    };

    const wsAlice = await connectWs({ role: 'rider', token: alice.riderToken });
    const wsSpec = await connectWs({ role: 'spectator', token: links.spectatorToken });

    // t0：Alice 在起點 0 m、200 m（riddenM = 200 <= 300）
    let t = ctx.clock.now();
    await sendTelemetry(ctx.app, event.id, alice.riderToken, [telemetryAt(0, t)]);
    t += 20_000;
    ctx.clock.set(t);
    await sendTelemetry(ctx.app, event.id, alice.riderToken, [telemetryAt(200, t)]);

    // HTTP 快照：主辦人、觀戰者、Bob 都看不到 Alice；Alice 本人看得到自己
    const hostSnap0 = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })
    ).json()) as RoomSnapshot;
    const specSnap0 = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    const bobSnap0 = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { authorization: `Bearer ${bob.riderToken}` } })
    ).json()) as RoomSnapshot;
    const aliceSnap0 = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { authorization: `Bearer ${alice.riderToken}` } })
    ).json()) as RoomSnapshot;

    expect(hostSnap0.states.find((s) => s.riderId === alice.rider.id)).toBeUndefined();
    expect(specSnap0.states.find((s) => s.riderId === alice.rider.id)).toBeUndefined();
    expect(bobSnap0.states.find((s) => s.riderId === alice.rider.id)).toBeUndefined();
    const aliceOwn0 = aliceSnap0.states.find((s) => s.riderId === alice.rider.id);
    expect(aliceOwn0).toBeDefined();
    expect(aliceOwn0!.riddenM).toBeCloseTo(200, -1);

    // WebSocket 快照：觀戰者看不到 Alice，Alice 本人看得到自己
    await waitFor(() =>
      wsAlice.msgs.some(
        (m) => m.type === 'snapshot' && m.snapshot.states.some((s) => s.riderId === alice.rider.id && (s.riddenM ?? 0) >= 190),
      ),
    );
    const lastSpecSnap0 = lastSnapshot(wsSpec.msgs);
    expect(lastSpecSnap0.states.find((s) => s.riderId === alice.rider.id)).toBeUndefined();

    // t2：Alice 騎到 500 m（> 300 m 且不在隱私區內）→ 公開可見
    t += 30_000;
    ctx.clock.set(t);
    await sendTelemetry(ctx.app, event.id, alice.riderToken, [telemetryAt(500, t)]);

    const specSnap500 = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    const pub500 = specSnap500.states.find((s) => s.riderId === alice.rider.id)!;
    expect(pub500).toBeDefined();
    expect(pub500.lat).toBeCloseTo(pointEast(500).lat, 5);
    expect(pub500.lng).toBeCloseTo(pointEast(500).lng, 5);
    expect(pub500.trackingPaused).toBe(false);

    // t3：Alice 進入隱私區（1000 m）→ 對外凍結在 500 m、不設 trackingPaused、不參與分組；本人看到 1000 m
    t += 50_000;
    ctx.clock.set(t);
    await sendTelemetry(ctx.app, event.id, alice.riderToken, [telemetryAt(1000, t)]);

    const specSnapFrozen = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    const pubFrozen = specSnapFrozen.states.find((s) => s.riderId === alice.rider.id)!;
    expect(pubFrozen.lat).toBeCloseTo(pub500.lat, 6);
    expect(pubFrozen.lng).toBeCloseTo(pub500.lng, 6);
    expect(pubFrozen.trackingPaused).toBe(false);
    expect(pubFrozen.groupId).toBeNull();

    const aliceSnapFrozen = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { authorization: `Bearer ${alice.riderToken}` } })
    ).json()) as RoomSnapshot;
    const ownFrozen = aliceSnapFrozen.states.find((s) => s.riderId === alice.rider.id)!;
    expect(ownFrozen.lng).toBeCloseTo(pointEast(1000).lng, 5);

    // t4：Alice 離開隱私區（1400 m）→ 恢復更新
    t += 40_000;
    ctx.clock.set(t);
    await sendTelemetry(ctx.app, event.id, alice.riderToken, [telemetryAt(1400, t)]);
    const specSnapOut = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    expect(specSnapOut.states.find((s) => s.riderId === alice.rider.id)!.lng).toBeCloseTo(pointEast(1400).lng, 5);

    // 確認隱私區絕不出現在 Rider、主辦人車手列表、快照、WebSocket 訊息裡
    const hostRiders = (await (
      await ctx.app.request(API.joinEvent(event.id), { headers: { cookie } })
    ).json()) as HostRider[];
    const patchedMe = await (
      await ctx.app.request(
        API.riderMe(event.id),
        json({ ftpW: 260 }, { authorization: `Bearer ${alice.riderToken}` }, 'PATCH'),
      )
    ).json();

    for (const payload of [
      hostRiders,
      patchedMe,
      hostSnap0,
      specSnapFrozen,
      aliceSnapFrozen,
      wsSpec.msgs,
      wsAlice.msgs,
    ]) {
      const text = JSON.stringify(payload);
      expect(text).not.toContain(secretLabel);
      expect(text).not.toContain('privacyZones');
      expect(text).not.toContain('radiusM');
    }
  });

  it('filters replay, recap frames/effort/finish, scene, and rideLog path without leaking privacy zones', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-privacy-test-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    // 預設路線 eastboundRoute 全長 5000 m，沿正東前進
    const emptyOsm = {
      huananRoad: async () => ({ ok: true, lines: [], error: null }),
      tunnels: async () => ({ ok: true, ways: [], error: null }),
      nearFeatures: async () => ({ ok: true, items: [], error: null }),
      farFeatures: async () => ({ ok: true, items: [], error: null }),
      coastlines: async () => ({ ok: true, lines: [], error: null }),
    };
    const ctx = setup({
      recap: {
        dataDir: tmpDir,
        terrainFetch: async () => new Response('', { status: 404 }),
        osmFetcher: emptyOsm,
      },
      mapData: {
        fetchImpl: async () => new Response(JSON.stringify({ elements: [] }), { status: 200 }),
      },
    });
    const { cookie, event, links } = await hostWithEvent(ctx, {
      routeId: 'route-east',
      privacyEndpointM: 300,
    });
    ctx.clock.set(event.startsAt + 60_000);

    const alice = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Alice' })).data;
    const bob = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Bob' })).data;

    // Alice 在 2000 m 設一個 250 m 隱私區（涵蓋 1750..2250 m）
    const secretLabel = 'SECRET_CORNER_42';
    await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json(
        {
          zones: [
            { ...pointEast(2000), radiusM: 250, label: secretLabel },
          ],
        },
        { authorization: `Bearer ${alice.riderToken}` },
        'PUT',
      ),
    );

    // 兩人從 0 m 騎到 5000 m（每步 250 m，交錯超過 REPLAY_SAMPLE_MS 讓兩人每一步都進重播影格）
    let t = ctx.clock.now();
    for (let d = 0; d <= 5000; d += 250) {
      ctx.clock.set(t);
      await sendTelemetry(ctx.app, event.id, alice.riderToken, [telemetryAt(d, t)]);
      t += REPLAY_SAMPLE_MS + 1000;
      ctx.clock.set(t);
      await sendTelemetry(ctx.app, event.id, bob.riderToken, [telemetryAt(d, t)]);
      t += REPLAY_SAMPLE_MS + 15_000;
    }

    // 活動進行中（未結束、車手未完成）：重播拿掉起點 <= 300 m 與 2000 m 隱私區，保留尾端 5000 m
    const liveReplay = (await (
      await ctx.app.request(API.eventReplay(event.id), { headers: { cookie } })
    ).json()) as ReplayLog;
    const aliceLiveDists = liveReplay.frames
      .flatMap((f) => f.p)
      .filter((pt) => pt[0] === alice.rider.id)
      .map((pt) => Math.round(pt[3] ?? -1));
    expect(Math.min(...aliceLiveDists)).toBeGreaterThan(300);
    expect(Math.max(...aliceLiveDists)).toBeGreaterThanOrEqual(4950);
    expect(aliceLiveDists.some((d) => d >= 1800 && d <= 2200)).toBe(false);

    // Alice 按「完成約騎」→ 即使活動還在進行中，Alice 的終點 300 m 也立刻被拿掉；Bob 仍保留尾端
    expect(
      (
        await ctx.app.request(API.riderFinish(event.id), {
          method: 'POST',
          headers: { authorization: `Bearer ${alice.riderToken}` },
        })
      ).status,
    ).toBe(200);
    const afterAliceFinish = (await (
      await ctx.app.request(API.eventReplay(event.id), { headers: { cookie } })
    ).json()) as ReplayLog;
    const aliceFinDists = afterAliceFinish.frames
      .flatMap((f) => f.p)
      .filter((pt) => pt[0] === alice.rider.id)
      .map((pt) => Math.round(pt[3] ?? -1));
    const bobLiveDists = afterAliceFinish.frames
      .flatMap((f) => f.p)
      .filter((pt) => pt[0] === bob.rider.id)
      .map((pt) => Math.round(pt[3] ?? -1));
    expect(Math.max(...aliceFinDists)).toBeLessThan(4700);
    expect(Math.max(...bobLiveDists)).toBeGreaterThanOrEqual(4950);

    // 活動結束：兩人的頭尾 300 m 都拿掉，Alice 2000 m 隱私區拿掉
    ctx.clock.set(event.endsAt + 60_000);
    const endedReplay = (await (
      await ctx.app.request(API.eventReplay(event.id), { headers: { cookie } })
    ).json()) as ReplayLog;
    const bobEndedDists = endedReplay.frames
      .flatMap((f) => f.p)
      .filter((pt) => pt[0] === bob.rider.id)
      .map((pt) => Math.round(pt[3] ?? -1));
    expect(Math.min(...bobEndedDists)).toBeGreaterThan(300);
    expect(Math.max(...bobEndedDists)).toBeLessThan(4700);

    // 原始重播紀錄在本機仍完整保留（含 0 m 與 5000 m）
    const rawFrames = ctx.services.replay.load(event.id).frames;
    const rawAliceDists = rawFrames
      .flatMap((f) => f.p)
      .filter((pt) => pt[0] === alice.rider.id)
      .map((pt) => Math.round(pt[3] ?? -1));
    expect(Math.min(...rawAliceDists)).toBe(0);
    expect(Math.max(...rawAliceDists)).toBeGreaterThanOrEqual(4950);

    // 回顧（RecapData）：frames 拿掉頭尾與隱私區；effort 依過濾後樣本判定到達（尾端 300 m 被隱藏，不含 4950+ m）
    const recapRes = await ctx.app.request(`${API.eventRecap(event.id)}?riderId=${alice.rider.id}`, {
      headers: { cookie },
    });
    expect(recapRes.status).toBe(200);
    const recap = (await recapRes.json()) as RecapData;
    const recapAliceDists = recap.frames
      .flatMap((f) => f.p)
      .filter((pt) => pt[0] === alice.rider.id)
      .map((pt) => Math.round(pt[3] ?? -1));
    expect(Math.min(...recapAliceDists)).toBeGreaterThan(300);
    expect(Math.max(...recapAliceDists)).toBeLessThan(4700);
    expect(recapAliceDists.some((d) => d >= 1800 && d <= 2200)).toBe(false);
    expect(recap.effort?.finishedAt).toBeNull();
    expect(recap.effort?.distanceM).toBeLessThan(4700);

    // 把起終點隱私關成 0，但 Alice 加一個覆蓋終點 5000 m 的隱私區 → Bob 到達、Alice 仍不暴露到達時間
    expect(
      (await ctx.app.request(API.event(event.id), json({ privacyEndpointM: 0 }, { cookie }, 'PATCH'))).status,
    ).toBe(200);
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json(
            {
              zones: [
                { ...pointEast(2000), radiusM: 250, label: secretLabel },
                { ...pointEast(5000), radiusM: 200, label: '終點住家' },
              ],
            },
            { authorization: `Bearer ${alice.riderToken}` },
            'PUT',
          ),
        )
      ).status,
    ).toBe(200);

    const aliceEffort = (await (
      await ctx.app.request(`${API.eventRiderEffort(event.id)}?riderId=${alice.rider.id}`, { headers: { cookie } })
    ).json()) as RiderEffort;
    const bobEffort = (await (
      await ctx.app.request(`${API.eventRiderEffort(event.id)}?riderId=${bob.rider.id}`, { headers: { cookie } })
    ).json()) as RiderEffort;
    expect(aliceEffort.finishedAt).toBeNull();
    expect(bobEffort.finishedAt).not.toBeNull();
    expect(bobEffort.finishRank).toBe(1);

    // 場景（RecapScene）套用隱私過濾且快取在隱私區變更時自動作廢
    const built = await ctx.services.scene.build(ctx.services.events.get(event.id)!);
    const aliceSceneTrack = built.scene.tracks.find((tr) => tr.riderId === alice.rider.id)!;
    expect(aliceSceneTrack.points.some((p) => haversineM(p, pointEast(2000)) <= 250)).toBe(false);
    expect(aliceSceneTrack.points.some((p) => haversineM(p, pointEast(5000)) <= 200)).toBe(false);

    // 確認回顧與場景 JSON 不洩漏隱私區設定
    for (const payload of [recap, aliceEffort, built.scene]) {
      const text = JSON.stringify(payload);
      expect(text).not.toContain(secretLabel);
      expect(text).not.toContain('終點住家');
      expect(text).not.toContain('privacyZones');
    }

    // 騎乘紀錄（沒有路線的自由騎）：軌跡也套用起終點＋隱私區
    const freeEv = await hostWithEvent(ctx, { routeId: null, privacyEndpointM: 300, title: '自由騎隱私' });
    ctx.clock.set(freeEv.event.startsAt + 60_000);
    const carol = (await joinRider(ctx.app, freeEv.event.id, freeEv.links.riderInviteToken, { name: 'Carol' })).data;
    await ctx.app.request(
      API.riderPrivacyZones(freeEv.event.id),
      json(
        { zones: [{ ...pointEast(1000), radiusM: 200, label: 'CAROL_SECRET' }] },
        { authorization: `Bearer ${carol.riderToken}` },
        'PUT',
      ),
    );
    let ft = ctx.clock.now();
    for (let d = 0; d <= 2000; d += 200) {
      ctx.clock.set(ft);
      await sendTelemetry(ctx.app, freeEv.event.id, carol.riderToken, [telemetryAt(d, ft)]);
      ft += REPLAY_SAMPLE_MS + 20_000;
    }
    ctx.clock.set(freeEv.event.endsAt + 60_000);

    const logRes = await ctx.app.request(API.hostRideLog, { headers: { cookie: freeEv.cookie } });
    expect(logRes.status).toBe(200);
    const rideLog = (await logRes.json()) as RideLogResponse;
    expect(JSON.stringify(rideLog)).not.toContain('CAROL_SECRET');
    const freeEntry = rideLog.entries.find((e) => e.eventId === freeEv.event.id)!;
    expect(freeEntry.path.length).toBeGreaterThan(0);
    for (const [lat, lng] of freeEntry.path) {
      const distFromStart = haversineM(pointEast(0), { lat, lng });
      expect(distFromStart).toBeGreaterThan(300);
      expect(distFromStart).toBeLessThan(1700);
      expect(haversineM(pointEast(1000), { lat, lng })).toBeGreaterThan(200);
    }
  });

  it('applies all 4 per-rider hideStart/hideEnd combinations to live snapshots, replay, recap, effort, scene cache, and respects endpointM=0 without leaking flags', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-privacy-flags-test-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const emptyOsm = {
      huananRoad: async () => ({ ok: true, lines: [], error: null }),
      tunnels: async () => ({ ok: true, ways: [], error: null }),
      nearFeatures: async () => ({ ok: true, items: [], error: null }),
      farFeatures: async () => ({ ok: true, items: [], error: null }),
      coastlines: async () => ({ ok: true, lines: [], error: null }),
    };
    const ctx = setup({
      recap: {
        dataDir: tmpDir,
        terrainFetch: async () => new Response('', { status: 404 }),
        osmFetcher: emptyOsm,
      },
      mapData: {
        fetchImpl: async () => new Response(JSON.stringify({ elements: [] }), { status: 200 }),
      },
    });
    const { cookie, event, links } = await hostWithEvent(ctx, {
      routeId: 'route-east',
      privacyEndpointM: 300,
    });
    ctx.clock.set(event.startsAt + 60_000);

    const both = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'Both' })).data;
    const onlyStart = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'OnlyStart' })).data;
    const onlyEnd = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'OnlyEnd' })).data;
    const none = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'None' })).data;

    // 預設（Both）不呼叫 PUT，驗證預設兩者皆 true；其餘三位設定不同組合
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json({ zones: [], hideStart: true, hideEnd: false }, { authorization: `Bearer ${onlyStart.riderToken}` }, 'PUT'),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json({ zones: [], hideStart: false, hideEnd: true }, { authorization: `Bearer ${onlyEnd.riderToken}` }, 'PUT'),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await ctx.app.request(
          API.riderPrivacyZones(event.id),
          json({ zones: [], hideStart: false, hideEnd: false }, { authorization: `Bearer ${none.riderToken}` }, 'PUT'),
        )
      ).status,
    ).toBe(200);

    // 1. 起點段（0 m、150 m，皆 <= 300 m）的即時快照：
    //    觀戰者、主辦人、其他車手只看得到 onlyEnd 與 none，看不到 both 與 onlyStart
    let t = ctx.clock.now();
    for (const d of [0, 150]) {
      for (const r of [both, onlyStart, onlyEnd, none]) {
        ctx.clock.set(t);
        await sendTelemetry(ctx.app, event.id, r.riderToken, [telemetryAt(d, t)]);
        t += REPLAY_SAMPLE_MS + 1000;
      }
      t += 15_000;
    }

    const specSnapEarly = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    const hostSnapEarly = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { cookie } })
    ).json()) as RoomSnapshot;
    const otherRiderSnapEarly = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { authorization: `Bearer ${none.riderToken}` } })
    ).json()) as RoomSnapshot;
    const bothOwnSnapEarly = (await (
      await ctx.app.request(API.snapshot(event.id), { headers: { authorization: `Bearer ${both.riderToken}` } })
    ).json()) as RoomSnapshot;

    const earlyPublicIds = new Set(specSnapEarly.states.map((s) => s.riderId));
    expect(earlyPublicIds.has(both.rider.id)).toBe(false);
    expect(earlyPublicIds.has(onlyStart.rider.id)).toBe(false);
    expect(earlyPublicIds.has(onlyEnd.rider.id)).toBe(true);
    expect(earlyPublicIds.has(none.rider.id)).toBe(true);
    expect(new Set(hostSnapEarly.states.map((s) => s.riderId))).toEqual(earlyPublicIds);
    expect(new Set(otherRiderSnapEarly.states.map((s) => s.riderId))).toEqual(earlyPublicIds);
    // 本人永遠看得到自己
    expect(bothOwnSnapEarly.states.some((s) => s.riderId === both.rider.id)).toBe(true);

    // 進行中把 Both 的 hideStart 改成 false，即時快照立即公開；改回 true 立刻再隱藏
    await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: [], hideStart: false }, { authorization: `Bearer ${both.riderToken}` }, 'PUT'),
    );
    const specAfterToggleOn = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    expect(specAfterToggleOn.states.some((s) => s.riderId === both.rider.id)).toBe(true);

    await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: [], hideStart: true }, { authorization: `Bearer ${both.riderToken}` }, 'PUT'),
    );
    const specAfterToggleBack = (await (
      await ctx.app.request(`${API.snapshot(event.id)}?t=${links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    expect(specAfterToggleBack.states.some((s) => s.riderId === both.rider.id)).toBe(false);

    // 2. 四人騎完全程到 5000 m，活動結束後檢查重播、回顧、成績、場景
    for (let d = 500; d <= 5000; d += 500) {
      for (const r of [both, onlyStart, onlyEnd, none]) {
        ctx.clock.set(t);
        await sendTelemetry(ctx.app, event.id, r.riderToken, [telemetryAt(d, t)]);
        t += REPLAY_SAMPLE_MS + 1000;
      }
      t += 20_000;
    }
    ctx.clock.set(event.endsAt + 60_000);

    const endedReplay = (await (
      await ctx.app.request(`${API.eventReplay(event.id)}?t=${links.spectatorToken}`)
    ).json()) as ReplayLog;
    const distsOf = (replay: ReplayLog, riderId: string) =>
      replay.frames
        .flatMap((f) => f.p)
        .filter((pt) => pt[0] === riderId)
        .map((pt) => Math.round(pt[3] ?? -1));

    const bothDists = distsOf(endedReplay, both.rider.id);
    const onlyStartDists = distsOf(endedReplay, onlyStart.rider.id);
    const onlyEndDists = distsOf(endedReplay, onlyEnd.rider.id);
    const noneDists = distsOf(endedReplay, none.rider.id);

    // 都隱藏：去頭去尾
    expect(Math.min(...bothDists)).toBeGreaterThan(300);
    expect(Math.max(...bothDists)).toBeLessThan(4700);
    // 只隱藏起點：去頭、保留終點
    expect(Math.min(...onlyStartDists)).toBeGreaterThan(300);
    expect(Math.max(...onlyStartDists)).toBeGreaterThanOrEqual(4950);
    // 只隱藏終點：保留起點、去尾
    expect(Math.min(...onlyEndDists)).toBe(0);
    expect(Math.max(...onlyEndDists)).toBeLessThan(4700);
    // 都不隱藏：保留頭尾
    expect(Math.min(...noneDists)).toBe(0);
    expect(Math.max(...noneDists)).toBeGreaterThanOrEqual(4950);

    // 回顧（RecapData）與成績（RiderEffort）同樣反映四種組合
    const recapRes = await ctx.app.request(`${API.eventRecap(event.id)}?t=${links.spectatorToken}`);
    expect(recapRes.status).toBe(200);
    const recap = (await recapRes.json()) as RecapData;
    const recapDistsOf = (riderId: string) =>
      recap.frames
        .flatMap((f) => f.p)
        .filter((pt) => pt[0] === riderId)
        .map((pt) => Math.round(pt[3] ?? -1));
    expect(Math.min(...recapDistsOf(onlyEnd.rider.id))).toBe(0);
    expect(Math.max(...recapDistsOf(onlyEnd.rider.id))).toBeLessThan(4700);
    expect(Math.min(...recapDistsOf(onlyStart.rider.id))).toBeGreaterThan(300);
    expect(Math.max(...recapDistsOf(onlyStart.rider.id))).toBeGreaterThanOrEqual(4950);

    const efforts = await Promise.all(
      [both, onlyStart, onlyEnd, none].map(
        async (r) =>
          (await (
            await ctx.app.request(`${API.eventRiderEffort(event.id)}?riderId=${r.rider.id}`, { headers: { cookie } })
          ).json()) as RiderEffort,
      ),
    );
    expect(efforts[0]!.finishedAt).toBeNull(); // Both: 終點隱藏
    expect(efforts[1]!.finishedAt).not.toBeNull(); // OnlyStart: 終點保留
    expect(efforts[2]!.finishedAt).toBeNull(); // OnlyEnd: 終點隱藏
    expect(efforts[3]!.finishedAt).not.toBeNull(); // None: 終點保留

    // 場景快取作廢：先放一份已存在的快取檔，呼叫 PUT 切換 hideEnd 後快取檔被移除且重建後的場景保留終點
    const sceneCacheFile = path.join(tmpDir, 'recap', 'scene', `${event.id}.json`);
    fs.mkdirSync(path.dirname(sceneCacheFile), { recursive: true });
    fs.writeFileSync(sceneCacheFile, '{}');
    expect(fs.existsSync(sceneCacheFile)).toBe(true);

    await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: [], hideEnd: false }, { authorization: `Bearer ${both.riderToken}` }, 'PUT'),
    );
    expect(fs.existsSync(sceneCacheFile)).toBe(false);
    const builtAfterPut = await ctx.services.scene.build(ctx.services.events.get(event.id)!);
    const bothScenePts = builtAfterPut.scene.tracks.find((tr) => tr.riderId === both.rider.id)!.points;
    expect(Math.max(...bothScenePts.map((p) => p.distM ?? 0))).toBeGreaterThanOrEqual(4950);
    // 還原 Both 為都隱藏以便測後續 endpointM = 0
    await ctx.app.request(
      API.riderPrivacyZones(event.id),
      json({ zones: [], hideStart: true, hideEnd: true }, { authorization: `Bearer ${both.riderToken}` }, 'PUT'),
    );

    // 3. 零洩漏檢查：其他車手、觀戰者、主辦人的所有回應都不包含 hideStart／hideEnd
    const hostRiders = (await (
      await ctx.app.request(API.joinEvent(event.id), { headers: { cookie } })
    ).json()) as HostRider[];
    const hostEvent = await (await ctx.app.request(API.event(event.id), { headers: { cookie } })).json();
    const rideLog = (await (
      await ctx.app.request(API.hostRideLog, { headers: { cookie } })
    ).json()) as RideLogResponse;
    const patchedMe = await (
      await ctx.app.request(
        API.riderMe(event.id),
        json({ ftpW: 255 }, { authorization: `Bearer ${both.riderToken}` }, 'PATCH'),
      )
    ).json();

    for (const payload of [
      hostRiders,
      hostEvent,
      hostSnapEarly,
      specSnapEarly,
      otherRiderSnapEarly,
      bothOwnSnapEarly,
      endedReplay,
      recap,
      efforts,
      builtAfterPut.scene,
      rideLog,
      patchedMe,
    ]) {
      const text = JSON.stringify(payload);
      expect(text).not.toContain('hideStart');
      expect(text).not.toContain('hideEnd');
    }

    // 4. 活動距離為 0 時，開關全部無效（即時快照與重播都保留起終點）
    const evZero = await hostWithEvent(ctx, { routeId: 'route-east', privacyEndpointM: 0, title: '零距離活動' });
    ctx.clock.set(evZero.event.startsAt + 60_000);
    const zeroRider = (await joinRider(ctx.app, evZero.event.id, evZero.links.riderInviteToken, { name: 'Z' })).data;
    await ctx.app.request(
      API.riderPrivacyZones(evZero.event.id),
      json({ zones: [], hideStart: true, hideEnd: true }, { authorization: `Bearer ${zeroRider.riderToken}` }, 'PUT'),
    );

    let zt = ctx.clock.now();
    await sendTelemetry(ctx.app, evZero.event.id, zeroRider.riderToken, [telemetryAt(0, zt)]);
    zt += REPLAY_SAMPLE_MS + 1000;
    ctx.clock.set(zt);
    await sendTelemetry(ctx.app, evZero.event.id, zeroRider.riderToken, [telemetryAt(100, zt)]);

    const zeroLiveSnap = (await (
      await ctx.app.request(`${API.snapshot(evZero.event.id)}?t=${evZero.links.spectatorToken}`)
    ).json()) as RoomSnapshot;
    expect(zeroLiveSnap.states.some((s) => s.riderId === zeroRider.rider.id)).toBe(true);

    for (let d = 500; d <= 2000; d += 500) {
      zt += REPLAY_SAMPLE_MS + 15_000;
      ctx.clock.set(zt);
      await sendTelemetry(ctx.app, evZero.event.id, zeroRider.riderToken, [telemetryAt(d, zt)]);
    }
    ctx.clock.set(evZero.event.endsAt + 60_000);

    const zeroReplay = (await (
      await ctx.app.request(`${API.eventReplay(evZero.event.id)}?t=${evZero.links.spectatorToken}`)
    ).json()) as ReplayLog;
    const zeroDists = distsOf(zeroReplay, zeroRider.rider.id);
    expect(Math.min(...zeroDists)).toBe(0);
    expect(Math.max(...zeroDists)).toBeGreaterThanOrEqual(1950);
  });

  it('migrates existing privacy/001_init rows cleanly with hideStart/hideEnd defaulting to true', () => {
    const db = openDb(':memory:');
    const clock = () => 1_700_000_000_000;
    const events = new EventStore(db, clock);
    const riders = new RiderStore(db, clock);
    const ev = events.create({
      title: '舊資料庫升級',
      description: '',
      rules: [],
      meetingPoint: '捷運劍潭站',
      startsAt: clock(),
      endsAt: clock() + 3600_000,
      routeId: null,
      region: 'TW',
    });
    const joined = riders.create({ eventId: ev.id, name: 'Legacy', avatarId: 'letter' });

    // 先跑舊的 001 migration 並寫入一筆既有資料
    migrate(
      db,
      'privacy/001_init',
      `CREATE TABLE rider_privacy_zones (
        rider_id TEXT PRIMARY KEY REFERENCES riders(id) ON DELETE CASCADE,
        zones_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );`,
    );
    const legacyZone: PrivacyZone = { ...pointEast(500), radiusM: 200, label: '舊家' };
    db.prepare('INSERT INTO rider_privacy_zones (rider_id, zones_json, updated_at) VALUES (?, ?, ?)').run(
      joined.rider.id,
      JSON.stringify([legacyZone]),
      clock(),
    );

    // 啟動 PrivacyZoneStore 應自動執行 privacy/002_endpoint_flags，既有資料保留且 hideStart/hideEnd 為 true
    const store = new PrivacyZoneStore(db, clock);
    expect(store.getSettings(joined.rider.id)).toEqual({
      zones: [legacyZone],
      hideStart: true,
      hideEnd: true,
    });
    expect(store.getSettingsByEvent(ev.id).get(joined.rider.id)).toEqual({
      zones: [legacyZone],
      hideStart: true,
      hideEnd: true,
    });
  });
});

async function sendTelemetry(
  app: ReturnType<typeof setup>['app'],
  eventId: string,
  riderToken: string,
  reports: TelemetryReport[],
) {
  const res = await app.request(
    API.telemetry(eventId),
    json({ reports }, { authorization: `Bearer ${riderToken}` }),
  );
  expect(res.status).toBe(200);
}

function lastSnapshot(msgs: ServerMessage[]): RoomSnapshot {
  const snaps = msgs.filter((m): m is Extract<ServerMessage, { type: 'snapshot' }> => m.type === 'snapshot');
  return snaps[snaps.length - 1]!.snapshot;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for condition');
}

it('hides a home departure beyond the start cutoff and never publishes zone details', async () => {
  const ctx = setup();
  const { event, links, cookie } = await hostWithEvent(ctx, { privacyEndpointM: 300 });
  ctx.clock.set(event.startsAt);
  const { data } = await joinRider(ctx.app, event.id, links.riderInviteToken);
  const auth = { authorization: `Bearer ${data.riderToken}` };
  const home = { ...offset(137, 219), radiusM: 500, label: '假車手私人標記' };
  const put = await ctx.app.request(API.riderPrivacyZones(event.id), json({ zones: [home] }, auth, 'PUT'));
  expect(put.status).toBe(200);
  const spec = `?t=${links.spectatorToken}`;
  const readPublic = async (path: string, host = false) => {
    const res = await ctx.app.request(path, host ? { headers: { cookie } } : {});
    expect(res.status).toBe(200);
    const raw = await res.text();
    for (const secret of [home.label, String(home.lat), String(home.lng), 'privacyZones', 'zones_json']) {
      expect(raw.includes(secret)).toBe(false);
    }
    return JSON.parse(raw);
  };
  for (const d of [0, 400, 650]) {
    const fix = telemetryAt(137 + d, ctx.clock.advance(30_000), { ...offset(137 + d, 219 + d / 10) });
    const send = await ctx.app.request(API.telemetry(event.id), json({ reports: [fix] }, auth));
    expect(send.status).toBe(200);
    for (const host of [true, false]) {
      const snap: RoomSnapshot = await readPublic(API.snapshot(event.id) + (host ? '' : spec), host);
      expect(snap.states.length).toBe(d < 500 ? 0 : 1);
    }
  }
  await readPublic(API.joinEvent(event.id), true);
  await readPublic(API.event(event.id), true);
  await readPublic(API.eventByToken(links.spectatorToken));
  const replay: ReplayLog = await readPublic(API.eventReplay(event.id) + spec);
  const points = replay.frames.flatMap((frame) => frame.p);
  expect(points.length).toBeGreaterThan(0);
  expect(points.every(([, lat, lng]) => haversineM(home, { lat, lng }) > home.radiusM)).toBe(true);
});
