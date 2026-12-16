import { describe, expect, it } from 'vitest';
import {
  API,
  TELEMETRY_OPENS_BEFORE_START_MS,
  type ReplayLog,
  type RoomSnapshot,
  type ServerMessage,
  type TelemetryBatchResponse,
  type TrackerInfoResponse,
} from '@cgel/shared';
import { hostWithEvent, joinRider, json, offset, setup } from '../testing.js';
import { parseTimestamp, parseTraccarParams } from './parse.js';

async function arrange() {
  const ctx = setup();
  const host = await hostWithEvent(ctx);
  ctx.clock.set(host.event.startsAt + 60_000);
  const a = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken)).data;
  const bearer = { authorization: `Bearer ${a.riderToken}` };
  const info = (await (await ctx.app.request(API.riderTracker(host.event.id), { headers: bearer })).json()) as TrackerInfoResponse;
  const snapshot = async () =>
    (await (await ctx.app.request(API.snapshot(host.event.id), { headers: { cookie: host.cookie } })).json()) as RoomSnapshot;
  const nowSec = () => Math.floor(ctx.clock.now() / 1000);
  return { ...ctx, ...host, a, bearer, info, snapshot, nowSec };
}

const form = (o: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(o).toString(),
});

describe('riderTracker', () => {
  it('returns the same trackerId every time, with the public server url and a setup url', async () => {
    const r = await arrange();
    expect(r.info.trackerId).toMatch(/^[a-z0-9]{16}$/);
    const again = (await (
      await r.app.request(API.riderTracker(r.event.id), { headers: { ...r.bearer, 'x-forwarded-proto': 'https', host: 'x.ts.net' } })
    ).json()) as TrackerInfoResponse;
    expect(again.trackerId).toBe(r.info.trackerId);
    expect(again.serverUrl).toBe('https://x.ts.net/api/traccar');
    const u = new URL(again.setupUrl);
    expect(u.protocol).toBe('org.traccar.client:');
    expect(u.searchParams.get('id')).toBe(r.info.trackerId);
    expect(u.searchParams.get('url')).toBe(again.serverUrl);
  });

  it('needs a rider token and shows up in the host rider list', async () => {
    const r = await arrange();
    expect((await r.app.request(API.riderTracker(r.event.id))).status).toBe(401);
    const list = (await (await r.app.request(API.joinEvent(r.event.id), { headers: { cookie: r.cookie } })).json()) as {
      trackerId: string | null;
    }[];
    expect(list[0]!.trackerId).toBe(r.info.trackerId);
    expect(r.info.lastPingAt).toBeNull();
  });
});

describe('POST/GET /api/traccar', () => {
  const p = offset(1000);

  it('accepts a form POST (what the real SDK sends), converting knots to m/s', async () => {
    const r = await arrange();
    const res = await r.app.request(
      API.traccar,
      form({ id: r.info.trackerId, lat: String(p.lat), lon: String(p.lng), timestamp: String(r.nowSec()), speed: '10', bearing: '90', altitude: '12.5', accuracy: '4', batt: '80' }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { accepted: number }).accepted).toBe(1);
    const st = (await r.snapshot()).states[0]!;
    expect(st.lat).toBeCloseTo(p.lat, 6);
    expect(st.speedKph).toBeCloseTo(10 * 0.514444 * 3.6, 1);
    expect(st.headingDeg).toBe(90);
    expect(st.eleM).toBe(12.5);
    expect(st.source).toBe('phone');
    expect(st.hrBpm).toBeNull();
  });

  it('adds a delayed OsmAnd fix at its recorded time and ignores its retry', async () => {
    const r = await arrange();
    const t = r.clock.now();
    const send = (ts: number, meters: number) => {
      const pos = offset(meters);
      return r.app.request(API.traccar, form({
        id: r.info.trackerId, lat: String(pos.lat), lon: String(pos.lng), timestamp: String(ts / 1000),
      }));
    };
    await send(t, 500);
    await send(t - 20_000, 300);
    r.clock.advance(1100); // A retry should reach ingest past the rate limiter.
    await send(t - 20_000, 300);
    const log = await (await r.app.request(API.eventReplay(r.event.id), { headers: { cookie: r.cookie } })).json() as ReplayLog;
    expect(log.frames.map(f => f.t)).toEqual([t - 20_000, t]);
    expect(log.frames[0]!.p).toHaveLength(1);
    expect(log.frames[0]!.p[0]![3]).toBeCloseTo(300, -1);
    expect((await r.snapshot()).states[0]!.routeDistM).toBeCloseTo(500, -1);
  });

  it('accepts a GET query string (including ISO 8601 timestamp)', async () => {
    const r = await arrange();
    const iso = new Date(r.clock.now()).toISOString();
    const q = new URLSearchParams({ id: r.info.trackerId, lat: String(p.lat), lon: String(p.lng), timestamp: iso });
    const res = await r.app.request(`${API.traccar}?${q}`);
    expect(res.status).toBe(200);
    const st = (await r.snapshot()).states[0]!;
    expect(st.lat).toBeCloseTo(p.lat, 6);
  });

  it('accepts a JSON POST with deviceid and heading', async () => {
    const r = await arrange();
    const res = await r.app.request(API.traccar, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceid: r.info.trackerId, lat: p.lat, lon: p.lng, timestamp: r.clock.now(), heading: 45 }),
    });
    expect(res.status).toBe(200);
    expect((await r.snapshot()).states[0]!.headingDeg).toBe(45);
  });

  it('returns 404 for an unknown id and 400 for a missing id or bad coordinates', async () => {
    const r = await arrange();
    expect((await r.app.request(API.traccar, form({ id: 'nope', lat: '25', lon: '121' }))).status).toBe(404);
    expect((await r.app.request(API.traccar, form({ lat: '25', lon: '121' }))).status).toBe(400);
    expect((await r.app.request(API.traccar, form({ id: r.info.trackerId, lat: '95', lon: '121' }))).status).toBe(400);
    expect((await r.app.request(API.traccar, form({ id: r.info.trackerId, lat: '25' }))).status).toBe(400);
  });

  it('returns 200 but stores nothing after the ride ended or before it opens', async () => {
    const r = await arrange();
    r.clock.set(r.event.endsAt + 1000);
    const res = await r.app.request(API.traccar, form({ id: r.info.trackerId, lat: String(p.lat), lon: String(p.lng) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; accepted: number; reason: string; message: string };
    expect(body).toMatchObject({ ok: false, accepted: 0, reason: 'ride_ended' });
    expect(body.message).toContain('持續追蹤');
    expect((await r.snapshot()).states).toHaveLength(0);

    r.clock.set(r.event.startsAt - 3 * 60 * 60_000);
    const early = await r.app.request(API.traccar, form({ id: r.info.trackerId, lat: String(p.lat), lon: String(p.lng) }));
    expect(early.status).toBe(200);
    expect(((await early.json()) as { reason: string }).reason).toBe('ride_not_live');
  });

  it('drops more than 2 reports per second per id but still answers 200', async () => {
    const r = await arrange();
    const send = async (i: number) => {
      const res = await r.app.request(
        API.traccar,
        form({ id: r.info.trackerId, lat: String(p.lat), lon: String(p.lng), timestamp: String(r.nowSec() + i) }),
      );
      return { status: res.status, body: (await res.json()) as { accepted: number; reason?: string } };
    };
    expect(await send(0)).toMatchObject({ status: 200, body: { accepted: 1 } });
    expect(await send(1)).toMatchObject({ status: 200, body: { accepted: 1 } });
    expect(await send(2)).toMatchObject({ status: 200, body: { accepted: 0, reason: 'rate_limited' } });
    r.clock.advance(1100);
    expect(await send(3)).toMatchObject({ status: 200, body: { accepted: 1 } });
  });

  it('treats a heartbeat or SOS alarm without a position as 200 and does not invent one', async () => {
    const r = await arrange();
    const res = await r.app.request(API.traccar, form({ id: r.info.trackerId, batt: '50', alarm: 'sos' }));
    expect(res.status).toBe(200);
    expect((await r.snapshot()).states).toHaveLength(0);
    const info = (await (await r.app.request(API.riderTracker(r.event.id), { headers: r.bearer })).json()) as TrackerInfoResponse;
    expect(info.lastPingAt).toBeNull();
  });

  it('records lastPingAt on pre-ride test ping without writing ride data or broadcasting, and updates on live positions', async () => {
    const ctx = setup();
    const host = await hostWithEvent(ctx);
    ctx.clock.set(host.event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS - 60 * 60_000);
    const a = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken)).data;
    const bearer = { authorization: `Bearer ${a.riderToken}` };
    const info0 = (await (await ctx.app.request(API.riderTracker(host.event.id), { headers: bearer })).json()) as TrackerInfoResponse;
    expect(info0.lastPingAt).toBeNull();

    const messages: ServerMessage[] = [];
    const unsub = ctx.services.room.subscribe(host.event.id, {
      role: 'host',
      riderId: null,
      send: (m) => messages.push(m),
      close: () => {},
    });

    // 時段外純心跳不更新 lastPingAt
    const hb = await ctx.app.request(API.traccar, form({ id: info0.trackerId, batt: '90' }));
    expect(hb.status).toBe(200);
    const infoAfterHb = (await (await ctx.app.request(API.riderTracker(host.event.id), { headers: bearer })).json()) as TrackerInfoResponse;
    expect(infoAfterHb.lastPingAt).toBeNull();

    // 時段外測試位置：更新 lastPingAt，但回 ride_not_live、不寫快照、不寫重播、不廣播
    const pingTs = ctx.clock.now();
    const early = await ctx.app.request(
      API.traccar,
      form({ id: info0.trackerId, lat: String(p.lat), lon: String(p.lng), timestamp: String(Math.floor(pingTs / 1000)) }),
    );
    expect(early.status).toBe(200);
    expect(await early.json()).toMatchObject({ ok: false, accepted: 0, reason: 'ride_not_live' });
    const snapBefore = (await (await ctx.app.request(API.snapshot(host.event.id), { headers: { cookie: host.cookie } })).json()) as RoomSnapshot;
    expect(snapBefore.states).toHaveLength(0);
    const replayBefore = (await (await ctx.app.request(API.eventReplay(host.event.id), { headers: { cookie: host.cookie } })).json()) as ReplayLog;
    expect(replayBefore.frames).toHaveLength(0);
    expect(messages).toHaveLength(0);

    const infoAfterTest = (await (await ctx.app.request(API.riderTracker(host.event.id), { headers: bearer })).json()) as TrackerInfoResponse;
    expect(infoAfterTest.lastPingAt).toBe(pingTs);

    // 進入時段內後照常寫入並更新 lastPingAt
    ctx.clock.set(host.event.startsAt + 10_000);
    const liveTs = ctx.clock.now();
    const live = await ctx.app.request(
      API.traccar,
      form({ id: info0.trackerId, lat: String(p.lat), lon: String(p.lng), timestamp: String(Math.floor(liveTs / 1000)) }),
    );
    expect(live.status).toBe(200);
    expect(await live.json()).toMatchObject({ ok: true, accepted: 1 });
    const snapAfter = (await (await ctx.app.request(API.snapshot(host.event.id), { headers: { cookie: host.cookie } })).json()) as RoomSnapshot;
    expect(snapAfter.states).toHaveLength(1);
    const infoAfterLive = (await (await ctx.app.request(API.riderTracker(host.event.id), { headers: bearer })).json()) as TrackerInfoResponse;
    expect(infoAfterLive.lastPingAt).toBe(liveTs);

    // 結束後送位置也更新 lastPingAt，但拒收寫入
    ctx.clock.set(host.event.endsAt + 1000);
    const endPingTs = ctx.clock.now();
    const afterEnd = await ctx.app.request(
      API.traccar,
      form({ id: info0.trackerId, lat: String(p.lat), lon: String(p.lng) }),
    );
    expect(afterEnd.status).toBe(200);
    expect(await afterEnd.json()).toMatchObject({ ok: false, accepted: 0, reason: 'ride_ended' });
    const infoAfterEnd = (await (await ctx.app.request(API.riderTracker(host.event.id), { headers: bearer })).json()) as TrackerInfoResponse;
    expect(infoAfterEnd.lastPingAt).toBe(endPingTs);
    unsub();
  });

  it('continues accepting telemetry and Traccar positions after the host extends endsAt', async () => {
    const r = await arrange();
    const origEndsAt = r.event.endsAt;

    // 結束前 5 分鐘，主辦人延長 30 分鐘
    r.clock.set(origEndsAt - 5 * 60_000);
    const patchRes = await r.app.request(
      API.event(r.event.id),
      json({ endsAt: origEndsAt + 30 * 60_000 }, { cookie: r.cookie }, 'PATCH'),
    );
    expect(patchRes.status).toBe(200);

    // 超過原本的 endsAt 仍可收 Traccar 與 HTTP 遙測
    r.clock.set(origEndsAt + 5 * 60_000);
    const traccarRes = await r.app.request(
      API.traccar,
      form({ id: r.info.trackerId, lat: String(p.lat), lon: String(p.lng), timestamp: String(r.nowSec()) }),
    );
    expect(traccarRes.status).toBe(200);
    expect(await traccarRes.json()).toMatchObject({ ok: true, accepted: 1 });

    const p2 = offset(1200);
    const telRes = await r.app.request(
      API.telemetry(r.event.id),
      json({ reports: [{ ts: r.clock.now() + 1000, lat: p2.lat, lng: p2.lng, source: 'phone' }] }, r.bearer),
    );
    expect(telRes.status).toBe(200);
    expect((await telRes.json()) as TelemetryBatchResponse).toMatchObject({ accepted: 1, status: 'live' });
    expect((await r.snapshot()).states).toHaveLength(1);
  });
});

describe('parseTimestamp', () => {
  it('handles seconds, milliseconds, fractional seconds and ISO strings', () => {
    expect(parseTimestamp('1763769600')).toBe(1763769600_000);
    expect(parseTimestamp('1763769600123')).toBe(1763769600123);
    expect(parseTimestamp('1763769600.5')).toBe(1763769600500);
    expect(parseTimestamp('2025-11-22T00:00:00Z')).toBe(Date.UTC(2025, 10, 22));
    expect(parseTimestamp('garbage')).toBeUndefined();
  });
});

describe('parseTraccarParams', () => {
  it('omits missing fields instead of filling zeros, and rejects an unreadable timestamp', () => {
    const ok = parseTraccarParams({ id: 'a', lat: '25', lon: '121' }, 5000);
    expect(ok).toMatchObject({ ok: true, report: { ts: 5000, lat: 25, lng: 121, source: 'phone' } });
    if (ok.ok && ok.report) {
      expect(ok.report.speedMps).toBeUndefined();
      expect(ok.report.eleM).toBeUndefined();
    }
    expect(parseTraccarParams({ id: 'a', lat: '25', lon: '121', timestamp: 'zzz' }, 0).ok).toBe(false);
    const withSpeed = parseTraccarParams({ id: 'a', lat: '25', lon: '121', speed: '10', alarm: 'sos' }, 5000);
    expect(withSpeed.ok).toBe(true);
    if (withSpeed.ok) {
      expect(withSpeed.alarm).toBe('sos');
      expect(withSpeed.report?.speedMps).toBeCloseTo(10 * 0.514444, 6);
    }
  });
});
