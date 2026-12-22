import { describe, expect, it } from 'vitest';
import { hostWithEvent, PASSCODE, setup } from '../../apps/server/src/testing.js';
import { resolveSupportHostCookie, SupportClient } from './client.js';
import { probeSupportAfterEnd } from './run.js';

describe('SupportClient 與結束後驗證', () => {
  it('主辦人建立補給車、以 API.supportJoin 加入、透過 /api/traccar 回報並切換分享開關', async () => {
    const ctx = setup();
    const { event } = await hostWithEvent(ctx, { startsAt: ctx.clock.now(), endsAt: ctx.clock.now() + 600_000 });
    const client = new SupportClient('http://race.invalid',
      (url, init) => Promise.resolve(ctx.app.request(String(url), init)));

    const hostCookie = await resolveSupportHostCookie(client, {}, { ADMIN_PASSCODE: PASSCODE });
    expect(hostCookie).toMatch(/^cgel_host=/);

    const inviteToken = await client.ensureInviteToken(event.id, '前方補給車', hostCookie!);
    // 重複呼叫應沿用同一台補給車而不重複建立
    expect(await client.ensureInviteToken(event.id, '前方補給車', hostCookie!)).toBe(inviteToken);

    const joined = await client.join(inviteToken);
    expect(joined.eventId).toBe(event.id);
    expect(joined.points.length).toBeGreaterThanOrEqual(2);

    await client.setSharing(joined.supportToken, true);
    const ack1 = await client.sendTraccar(joined.trackerId, {
      lat: joined.points[0]!.lat,
      lng: joined.points[0]!.lng,
      ts: ctx.clock.now(),
      speedMps: 10,
      headingDeg: 90,
    });
    expect(ack1).toMatchObject({ ok: true, accepted: 1 });

    const snapOnline = await client.snapshot(event.id, hostCookie!);
    expect(snapOnline.supportVehicles?.some(v => v.id === joined.id && v.sharing)).toBe(true);

    // 關閉分享（下線測試）
    await client.setSharing(joined.supportToken, false);
    const snapOffline = await client.snapshot(event.id, hostCookie!);
    expect(snapOffline.supportVehicles ?? []).toHaveLength(0);

    // 重新開啟分享並回報新座標
    ctx.clock.advance(5_000);
    await client.setSharing(joined.supportToken, true);
    const ack2 = await client.sendTraccar(joined.trackerId, {
      lat: joined.points[0]!.lat,
      lng: joined.points[0]!.lng,
      ts: ctx.clock.now(),
      speedMps: 8,
      headingDeg: 90,
    });
    expect(ack2).toMatchObject({ ok: true, accepted: 1 });
    const snapBack = await client.snapshot(event.id, hostCookie!);
    expect(snapBack.supportVehicles?.some(v => v.id === joined.id)).toBe(true);
  });

  it('probeSupportAfterEnd：活動結束後驗證 Traccar 回傳 ride_ended，未拒收時失敗並拋錯', async () => {
    const ctx = setup();
    const { event, cookie } = await hostWithEvent(ctx, { startsAt: ctx.clock.now(), endsAt: ctx.clock.now() + 60_000 });
    const client = new SupportClient('http://race.invalid',
      (url, init) => Promise.resolve(ctx.app.request(String(url), init)));

    const inviteToken = await client.ensureInviteToken(event.id, '收容車', cookie);
    const joined = await client.join(inviteToken);
    await client.setSharing(joined.supportToken, true);

    // 尚未結束卻執行 probe -> 未被拒，應印出「驗證失敗」並拋錯
    const failLogs: string[] = [];
    await expect(probeSupportAfterEnd({
      client,
      trackerId: joined.trackerId,
      endsAt: ctx.clock.now() - 1000,
      fix: () => ({ lat: 24, lng: 121, ts: ctx.clock.now(), speedMps: 0, headingDeg: 0 }),
      log: m => failLogs.push(m),
      now: ctx.clock.now,
      graceMs: 0,
    })).rejects.toThrow(/驗證失敗/);
    expect(failLogs.some(l => l.includes('驗證失敗'))).toBe(true);

    // 推進時間超過 endsAt -> 驗證通過
    ctx.clock.advance(61_000);
    const passLogs: string[] = [];
    const res = await probeSupportAfterEnd({
      client,
      trackerId: joined.trackerId,
      endsAt: event.endsAt,
      fix: () => ({ lat: 24, lng: 121, ts: ctx.clock.now(), speedMps: 0, headingDeg: 0 }),
      log: m => passLogs.push(m),
      now: ctx.clock.now,
      graceMs: 0,
    });
    expect(res.ok).toBe(true);
    expect(res.ack).toMatchObject({ ok: false, accepted: 0, reason: 'ride_ended' });
    expect(passLogs.some(l => l.includes('結束後驗證通過'))).toBe(true);
  });
});
