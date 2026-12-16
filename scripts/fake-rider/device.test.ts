import { API, RoomSnapshot } from '@cgel/shared';
import { expect, it } from 'vitest';
import { hostWithEvent, offset, setup } from '../../apps/server/src/testing.js';
import { RiderClient } from './client.js';
import { connectDevice } from './device.js';

it.each(['web', 'karoo', 'traccar'] as const)('%s 真實端點：加入、離線、依序補傳、提早收車', async mode => {
  const ctx = setup();
  const { links, cookie } = await hostWithEvent(ctx, { startsAt: ctx.clock.now() });
  const paths: string[] = [];
  const client = new RiderClient({ origin: 'http://race.invalid', token: links.riderInviteToken }, async (url, init) => {
    paths.push(new URL(String(url)).pathname);
    return ctx.app.request(String(url), init);
  });
  const event = await client.event();
  const joined = await client.join(event.id, '測試車手', true);
  const { link, bearer } = await connectDevice(mode, client, joined, 1);
  if (mode === 'karoo') {
    expect(paths).toContain(API.pairDevice);
    expect(bearer).not.toBe(joined.riderToken);
  }
  const snapshot = async () => RoomSnapshot.parse(await client.request(API.snapshot(event.id), 'GET', undefined, bearer));
  const sampledAt: number[] = [];
  const sample = (meters: number, offline: boolean) => {
    sampledAt.push(ctx.clock.now());
    link.sample({ ts: ctx.clock.now(), ...offset(meters), speedMps: 8, source: mode === 'karoo' ? 'karoo' : 'phone' }, offline);
  };
  sample(0, false);
  await link.flush(ctx.clock.now);
  expect((await snapshot()).states[0]).toMatchObject({ online: true });
  const before = paths.length;
  for (let i = 1; i <= 4; i++) {
    ctx.clock.advance(10_000);
    sample(i * 80, true);
    await link.flush(ctx.clock.now);
  }
  expect(paths).toHaveLength(before);
  expect((await snapshot()).states[0]?.online).toBe(false);
  ctx.clock.advance(5000);
  sample(360, false);
  while (link.pending) {
    await link.flush(ctx.clock.now);
    ctx.clock.advance(1000);
  }
  ctx.services.recap.flush();
  const stored = ctx.services.recap.store.loadSamples(event.id, joined.rider.id);
  expect(stored.map(s => s.t)).toEqual(sampledAt);
  expect(stored.map(s => Math.round(s.routeDistM!))).toEqual([0, 80, 160, 240, 320, 360]);
  expect(link.stats).toMatchObject({ sent: 6, rejected: 0, replayed: 4 });
  expect((await snapshot()).states[0]).toMatchObject({ online: true, speedKph: 28.8 });
  if (mode === 'traccar') expect(paths.filter(p => p === API.traccar)).toHaveLength(6);
  expect((await ctx.app.request(API.eventFinish(event.id), { method: 'POST', headers: { cookie } })).status).toBe(200);
  sample(400, false);
  await link.flush(ctx.clock.now);
  expect(link.ended).toBe(true);
  const last = paths.length;
  sample(450, false);
  await link.flush(ctx.clock.now);
  expect(paths).toHaveLength(last);
});
