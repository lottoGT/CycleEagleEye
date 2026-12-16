import { describe, expect, it } from 'vitest';
import { API, type ReplayLog, type TelemetryReport } from '@cgel/shared';
import { openDb } from '../db.js';
import { hostWithEvent, joinRider, json, offset, setup } from '../testing.js';
import { ReplayStore } from './store.js';

describe('ReplayStore', () => {
  it('appends and loads frames sorted by timestamp, prunes old ones, and deletes by event', () => {
    const store = new ReplayStore(openDb(':memory:'));
    store.append('e1', { t: 20_000, p: [['r1', 25.03, 121.56, 200]] });
    store.append('e1', { t: 10_000, p: [['r1', 25.03, 121.56, 100]] });
    store.append('e2', { t: 15_000, p: [['r2', 25.04, 121.57, 150]] });

    expect(store.load('e1')).toEqual({
      version: 1,
      eventId: 'e1',
      frames: [
        { t: 10_000, p: [['r1', 25.03, 121.56, 100]] },
        { t: 20_000, p: [['r1', 25.03, 121.56, 200]] },
      ],
    });

    expect(store.prune(12_000)).toBe(1);
    expect(store.load('e1').frames.map((f) => f.t)).toEqual([20_000]);
    expect(store.load('e2').frames.map((f) => f.t)).toEqual([15_000]);

    store.deleteEvent('e1');
    expect(store.load('e1').frames).toEqual([]);
    expect(store.load('e2').frames).toHaveLength(1);
  });
});

describe('API.eventReplay', () => {
  const report = (dxM: number, ts: number, extra: Partial<TelemetryReport> = {}): TelemetryReport => ({
    ts,
    ...offset(dxM, 5),
    speedMps: 8,
    source: 'karoo',
    ...extra,
  });

  it('records every 5 s without heart rate or power, and enforces auth & 404', async () => {
    const ctx = setup();
    const { event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);
    const { data: rider } = await joinRider(ctx.app, event.id, links.riderInviteToken, {
      name: 'A',
      shareMetrics: true,
    });

    const send = (dxM: number) =>
      ctx.app.request(
        API.telemetry(event.id),
        json(
          { reports: [report(dxM, ctx.clock.now(), { hrBpm: 150, powerW: 200 })] },
          { authorization: `Bearer ${rider.riderToken}` },
        ),
      );

    expect((await send(100)).status).toBe(200);
    ctx.clock.advance(2000);
    expect((await send(120)).status).toBe(200);
    ctx.clock.advance(6000);
    expect((await send(180)).status).toBe(200);

    const res = await ctx.app.request(`${API.eventReplay(event.id)}?t=${links.spectatorToken}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReplayLog;
    expect(body.version).toBe(1);
    expect(body.eventId).toBe(event.id);
    expect(body.frames).toHaveLength(2);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain('"hrBpm"');
    expect(raw).not.toContain('"powerW"');
    for (const frame of body.frames) {
      for (const pt of frame.p) {
        expect(pt).toHaveLength(4);
        expect(pt).not.toContain(150);
        expect(pt).not.toContain(200);
      }
    }

    expect((await ctx.app.request(API.eventReplay(event.id))).status).toBe(401);
    expect((await ctx.app.request(`${API.eventReplay('missing')}?t=${links.spectatorToken}`)).status).toBe(404);
  });
});
