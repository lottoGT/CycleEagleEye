import { afterEach, expect, it, vi } from 'vitest';
import { API } from '@cgel/shared';
import { hostWithEvent, joinRider, json, setup } from '../testing.js';

afterEach(() => vi.unstubAllGlobals());

it('authenticates this event, isolates cache and limits every rider to ten searches per minute', async () => {
  const upstream = vi.fn(async () => Response.json([{ lat: '23', lon: '121', name: '虛構公園' }]));
  vi.stubGlobal('fetch', upstream);
  const ctx = setup();
  const { event, links, cookie } = await hostWithEvent(ctx);
  const a = await joinRider(ctx.app, event.id, links.riderInviteToken);
  const b = await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'B' });
  const path = API.riderPlaceSearch(event.id);
  const search = (token: string, url = path, q = '虛構街道') =>
    ctx.app.request(url, json({ q }, { authorization: `Bearer ${token}` }));
  expect((await search(links.spectatorToken)).status).toBe(401);
  expect((await search(a.data.riderToken, API.riderPlaceSearch('other'))).status).toBe(401);
  expect((await ctx.app.request(path, json({ q: '測試' }, { cookie }))).status).toBe(401);
  expect((await search(a.data.riderToken, path, '  ')).status).toBe(400);
  expect(upstream.mock.calls.length).toBe(0);
  for (let i = 0; i < 10; i++) {
    const res = await search(a.data.riderToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect((await res.json() as { results: unknown[] }).results.length).toBe(1);
  }
  expect(upstream.mock.calls.length).toBe(1);
  const secondToken = ctx.services.riders.issueToken(a.data.rider.id);
  expect((await search(secondToken)).status).toBe(429);
  expect((await search(b.data.riderToken)).status).toBe(200);
  expect(upstream.mock.calls.length).toBe(2);
  ctx.clock.advance(60_000);
  expect((await search(secondToken)).status).toBe(200);
});

it('suppresses private upstream errors in responses and logs', async () => {
  const q = '測試用虛構地名';
  vi.stubGlobal('fetch', async () => new Response(q));
  const ctx = setup();
  const { event, links } = await hostWithEvent(ctx);
  const { data } = await joinRider(ctx.app, event.id, links.riderInviteToken);
  const logs = ['log', 'error', 'warn', 'info'].map((key) =>
    vi.spyOn(console, key as 'log').mockImplementation(() => {}));
  try {
    const res = await ctx.app.request(API.riderPlaceSearch(event.id), json({ q }, { authorization: `Bearer ${data.riderToken}` }));
    expect(res.status).toBe(502);
    expect((await res.text()).includes(q)).toBe(false);
    expect(logs.every((spy) => !spy.mock.calls.length)).toBe(true);
  } finally {
    logs.forEach((spy) => spy.mockRestore());
  }
});
