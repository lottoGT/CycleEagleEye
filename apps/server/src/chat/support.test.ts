import { describe, expect, it } from 'vitest';
import { API, CHAT_MIN_INTERVAL_MS, RiderDashResponse, type SupportJoinResponse } from '@cgel/shared';
import { hostWithEvent, joinRider, json, setup } from '../testing.js';

async function fixture() {
  const ctx = setup();
  const { event, links } = await hostWithEvent(ctx);
  ctx.clock.set(event.startsAt);
  const store = ctx.services.room.support;
  const vehicle = store.create(event.id, '補給車 A', ctx.clock.now())!;
  const join = async () => {
    const response = await ctx.app.request(API.supportJoin, json({ inviteToken: vehicle.inviteToken }));
    const { supportToken } = await response.json() as SupportJoinResponse;
    return { authorization: `Bearer ${supportToken}` };
  };
  const headers = await join();
  const path = API.eventChat(event.id);
  const send = (id = event.id) => ctx.app.request(API.eventChat(id),
    json({ text: '前方補水', nickname: '主辦人', clientId: 'forged-id' }, headers));
  return { ctx, links, event, store, vehicle, join, headers, path, send };
}

describe('support chat', () => {
  it('uses server identity even while offline, rate limits per vehicle and shares history', async () => {
    const { ctx, event, vehicle, store, links, path, headers, send } = await fixture();
    expect((await ctx.app.request(path, json({ quickId: 'mechanical' }, headers))).status).toBe(400);
    const response = await send();
    expect(response.status).toBe(201);
    const message = await response.json();
    expect(message).toMatchObject({ kind: 'support', nickname: '補給車 A', clientId: null, riderId: null, text: '前方補水' });
    expect((await send()).status).toBe(429);
    for (const res of [await ctx.app.request(path, { headers }), await ctx.app.request(`${path}?t=${links.spectatorToken}`)]) {
      expect(await res.json()).toEqual({ messages: [message] });
    }
    store.rename(event.id, vehicle.id, '後勤');
    ctx.clock.advance(CHAT_MIN_INTERVAL_MS);
    expect(await (await send()).json()).toMatchObject({ nickname: '後勤' });
  });

  it('returns a valid rider dashboard containing the support message', async () => {
    const { ctx, event, links, send } = await fixture();
    const { data } = await joinRider(ctx.app, event.id, links.riderInviteToken);
    expect((await send()).status).toBe(201);
    const response = await ctx.app.request(API.riderDash(event.id), {
      headers: { authorization: `Bearer ${data.riderToken}` },
    });
    expect(response.status).toBe(200);
    const dash = RiderDashResponse.parse(await response.json());
    expect(dash.chat).toMatchObject([{ kind: 'support', nickname: '補給車 A', text: '前方補水' }]);
  });

  it('rejects cross-event, replaced and removed vehicle credentials', async () => {
    const { ctx, event, store, vehicle, headers, join, send, path } = await fixture();
    const other = await hostWithEvent(ctx);
    expect((await send(other.event.id)).status).toBe(401);
    expect((await ctx.app.request(API.eventChat(other.event.id), { headers })).status).toBe(401);
    const next = await join();
    expect((await send()).status).toBe(401);
    store.remove(event.id, vehicle.id);
    expect((await ctx.app.request(path, json({ text: '測試' }, next))).status).toBe(401);
  });

  it('closes at endsAt without the spectator grace period and honors link expiry', async () => {
    const { ctx, event, send, path, headers } = await fixture();
    ctx.clock.set(event.endsAt);
    expect((await send()).status).toBe(409);
    ctx.clock.advance(1000);
    expect(await (await send()).json()).toMatchObject({ error: { code: 'chat_closed' } });
    expect((await ctx.app.request(path, { headers })).status).toBe(200);
    ctx.clock.advance(30 * 86400_000);
    expect((await send()).status).toBe(410);
  });
});
