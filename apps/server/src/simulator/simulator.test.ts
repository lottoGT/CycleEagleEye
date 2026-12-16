import { describe, expect, it } from 'vitest';
import { API, type RoomSnapshot, type SimulatorStatus } from '@cgel/shared';
import { hostWithEvent, json, setup } from '../testing.js';
import { simulatedName } from './service.js';

describe('simulator', () => {
  it('is host-only and needs a route and an open telemetry window', async () => {
    const ctx = setup();
    const { cookie, event } = await hostWithEvent(ctx);
    expect((await ctx.app.request(API.simulator(event.id), json({}))).status).toBe(401);
    const early = await ctx.app.request(API.simulator(event.id), json({}, { cookie }));
    expect(await early.json()).toMatchObject({ error: { code: 'ride_not_live' } });

    const noRoute = await hostWithEvent(ctx, { routeId: null });
    ctx.clock.set(noRoute.event.startsAt);
    const res = await ctx.app.request(API.simulator(noRoute.event.id), json({}, { cookie }));
    expect(await res.json()).toMatchObject({ error: { code: 'route_required' } });
  });

  it('moves simulated riders along the route through the normal telemetry path', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt);
    const start = ctx.services.simulator.start(event.id, { riders: 6, timeScale: 1, intervalMs: 1000, autoRun: false });
    expect(start.ok).toBe(true);

    for (let i = 0; i < 120; i++) {
      ctx.clock.advance(1000);
      ctx.services.simulator.tick(event.id);
    }
    const snap = (await (await ctx.app.request(API.snapshot(event.id) + `?t=${links.spectatorToken}`)).json()) as RoomSnapshot;
    expect(snap.riders).toHaveLength(6);
    expect(snap.states.every((s) => s.source === 'simulator' && s.online)).toBe(true);
    expect(snap.states.map((s) => s.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    // 兩分鐘大約騎了 1 km，能力最強的在前面，且已經拉開
    expect(snap.states[0]!.routeDistM).toBeGreaterThan(900);
    expect(snap.states[0]!.riderId).toBe(snap.riders[0]!.id);
    expect(snap.states[5]!.gapToLeaderM).toBeGreaterThan(150);
    expect(snap.groups.length).toBeGreaterThan(1);
    // 有功率計的送量測值，其他估算
    expect(snap.states.some((s) => s.powerEstimated)).toBe(true);
    expect(snap.states.some((s) => !s.powerEstimated && s.powerW !== null)).toBe(true);

    // 重新啟動沿用同一批假車手，停止後 purge 刪除
    const again = await ctx.app.request(API.simulator(event.id), json({ riders: 6 }, { cookie }));
    expect(((await again.json()) as SimulatorStatus).riderIds).toEqual(start.ok ? start.status.riderIds : []);
    const stopped = await ctx.app.request(API.simulator(event.id) + '?purge=1', { method: 'DELETE', headers: { cookie } });
    expect(await stopped.json()).toMatchObject({ running: false, riderIds: [] });
    expect(ctx.services.riders.listByEvent(event.id)).toEqual([]);
  });

  it('stops by itself when the ride ends', () => {
    const ctx = setup();
    const ev = ctx.services.events.create({
      title: 't', description: '', rules: [], meetingPoint: '捷運劍潭站', routeId: 'route-east', region: 'TW',
      startsAt: ctx.clock.now(), endsAt: ctx.clock.now() + 10_000,
    });
    ctx.services.simulator.start(ev.id, { riders: 2, timeScale: 1, intervalMs: 1000 });
    expect(ctx.services.simulator.status(ev.id).running).toBe(true);
    ctx.clock.advance(10_000);
    ctx.services.simulator.tick(ev.id);
    expect(ctx.services.simulator.status(ev.id).running).toBe(false);
    ctx.services.dispose();
  });
});

describe('simulatedName', () => {
  it('mixes Latin and Chinese initials and stays unique past the list length', () => {
    const names = Array.from({ length: 30 }, (_, i) => simulatedName(i));
    expect(new Set(names).size).toBe(30);
    expect(names[0]).toMatch(/^[A-Z]/);
    expect(names[1]).toMatch(/^[\u4e00-\u9fff]/);
    expect(names.every((n) => n.endsWith('（模擬）'))).toBe(true);
  });
});
