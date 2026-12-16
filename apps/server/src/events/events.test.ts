import { describe, expect, it } from 'vitest';
import { API, DEFAULT_MAX_RIDERS, type EventLinks, type RideEvent } from '@cgel/shared';
import { migrate, openDb } from '../db.js';
import { EventStore } from './store.js';
import { eventBody, hostWithEvent, joinRider, json, loginCookie, makeClock, setup, T0 } from '../testing.js';

async function hostSetup() {
  const ctx = setup();
  const cookie = await loginCookie(ctx.app);
  return { ...ctx, cookie };
}

describe('events', () => {
  it('requires the host for CRUD and links', async () => {
    const { app } = setup();
    expect((await app.request(API.events)).status).toBe(401);
    expect((await app.request(API.events, json(eventBody()))).status).toBe(401);
    expect((await app.request(API.eventLinks('x'))).status).toBe(401);
  });

  it('creates, lists, reads, updates and deletes events', async () => {
    const { app, cookie } = await hostSetup();
    const res = await app.request(API.events, json(eventBody(), { cookie }));
    expect(res.status).toBe(201);
    const ev = (await res.json()) as RideEvent;
    expect(ev).toMatchObject({ title: '週日陽明山', rules: ['戴安全帽', '自負風險'], status: 'scheduled', createdAt: T0 });

    const list = (await (await app.request(API.events, { headers: { cookie } })).json()) as RideEvent[];
    expect(list.map((e) => e.id)).toEqual([ev.id]);

    const patched = await app.request(API.event(ev.id), json({ title: '改名', routeId: null }, { cookie }, 'PATCH'));
    expect(await patched.json()).toMatchObject({ title: '改名', routeId: null, meetingPoint: '捷運劍潭站' });

    expect((await app.request(API.event(ev.id), { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    expect((await app.request(API.event(ev.id), { headers: { cookie } })).status).toBe(404);
  });

  it('requires non-empty meetingPoint (trimmed 1..120 chars) on create and update while keeping legacy empty events readable', async () => {
    const ctx = await hostSetup();
    const { app, cookie } = ctx;

    for (const bad of ['', '   ', '\t\n', '站'.repeat(121)]) {
      const res = await app.request(API.events, json(eventBody({ meetingPoint: bad }), { cookie }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        error: { code: 'bad_request', message: '欄位格式錯誤' },
      });
    }

    const created = await app.request(
      API.events,
      json(eventBody({ meetingPoint: '  新店捷運站 2 號出口  ' }), { cookie }),
    );
    expect(created.status).toBe(201);
    const ev = (await created.json()) as RideEvent;
    expect(ev.meetingPoint).toBe('新店捷運站 2 號出口');

    // PATCH 沒帶 meetingPoint 時不應被擋，帶空白則回 400
    const badPatch = await app.request(API.event(ev.id), json({ meetingPoint: '   ' }, { cookie }, 'PATCH'));
    expect(badPatch.status).toBe(400);
    expect(await badPatch.json()).toMatchObject({ error: { code: 'bad_request', message: '欄位格式錯誤' } });

    const okPatch = await app.request(API.event(ev.id), json({ title: '改標題' }, { cookie }, 'PATCH'));
    expect(okPatch.status).toBe(200);
    expect(await okPatch.json()).toMatchObject({ title: '改標題', meetingPoint: '新店捷運站 2 號出口' });

    // 舊資料庫裡空集合點的活動仍可讀取、列表、用邀請連結查詢，且只改其他欄位時不被擋
    const legacy = ctx.services.events.create(eventBody({ meetingPoint: '' }));
    const legacyList = (await (await app.request(API.events, { headers: { cookie } })).json()) as RideEvent[];
    expect(legacyList.find((e) => e.id === legacy.id)).toMatchObject({ id: legacy.id, meetingPoint: '' });

    const legacyGet = await app.request(API.event(legacy.id), { headers: { cookie } });
    expect(legacyGet.status).toBe(200);
    expect(await legacyGet.json()).toMatchObject({ id: legacy.id, meetingPoint: '' });

    const legacyLinks = (await (await app.request(API.eventLinks(legacy.id), { headers: { cookie } })).json()) as EventLinks;
    const legacyByToken = await app.request(API.eventByToken(legacyLinks.riderInviteToken));
    expect(legacyByToken.status).toBe(200);
    expect(await legacyByToken.json()).toMatchObject({ event: { id: legacy.id, meetingPoint: '' } });

    const legacyPatchOther = await app.request(
      API.event(legacy.id),
      json({ title: '舊活動改名' }, { cookie }, 'PATCH'),
    );
    expect(legacyPatchOther.status).toBe(200);
    expect(await legacyPatchOther.json()).toMatchObject({ title: '舊活動改名', meetingPoint: '' });
  });

  it('stores the region, defaults to Taiwan, and keeps it when other fields are patched', async () => {
    const { app, cookie } = await hostSetup();
    const { region: _omit, ...noRegion } = eventBody();
    const tw = (await (await app.request(API.events, json(noRegion, { cookie }))).json()) as RideEvent;
    expect(tw.region).toBe('TW');
    const jp = (await (await app.request(API.events, json(eventBody({ region: 'JP' }), { cookie }))).json()) as RideEvent;
    expect(jp.region).toBe('JP');
    const patched = (await (await app.request(API.event(jp.id), json({ title: '改名' }, { cookie }, 'PATCH'))).json()) as RideEvent;
    expect(patched.region).toBe('JP');
    const moved = (await (await app.request(API.event(jp.id), json({ region: 'KR' }, { cookie }, 'PATCH'))).json()) as RideEvent;
    expect(moved.region).toBe('KR');
    expect((await app.request(API.events, json(eventBody({ region: 'US' as never }), { cookie }))).status).toBe(400);
  });

  it('stores recapPhotosPerRider (0..30), preserves it on partial patch, and rejects out-of-range values', async () => {
    const { app, cookie } = await hostSetup();
    const unset = (await (await app.request(API.events, json(eventBody(), { cookie }))).json()) as RideEvent;
    expect(unset.recapPhotosPerRider).toBeUndefined();

    const zero = (
      await (await app.request(API.events, json(eventBody({ recapPhotosPerRider: 0 }), { cookie }))).json()
    ) as RideEvent;
    expect(zero.recapPhotosPerRider).toBe(0);

    // 改其他欄位時 0 要被保留，不能被當 falsy 清掉
    const kept = (await (await app.request(API.event(zero.id), json({ title: '保留零張' }, { cookie }, 'PATCH'))).json()) as RideEvent;
    expect(kept.recapPhotosPerRider).toBe(0);

    const updated = (
      await (await app.request(API.event(zero.id), json({ recapPhotosPerRider: 30 }, { cookie }, 'PATCH'))).json()
    ) as RideEvent;
    expect(updated.recapPhotosPerRider).toBe(30);

    expect((await app.request(API.events, json(eventBody({ recapPhotosPerRider: -1 }), { cookie }))).status).toBe(400);
    expect((await app.request(API.events, json(eventBody({ recapPhotosPerRider: 31 }), { cookie }))).status).toBe(400);
    expect((await app.request(API.events, json(eventBody({ recapPhotosPerRider: 3.5 }), { cookie }))).status).toBe(400);
    expect((await app.request(API.event(zero.id), json({ recapPhotosPerRider: 31 }, { cookie }, 'PATCH'))).status).toBe(400);
  });

  it('stores maxRiders (1..1000), defaults to 200, preserves on partial patch, and rejects out-of-range values', async () => {
    const { app, cookie } = await hostSetup();
    const def = (await (await app.request(API.events, json(eventBody(), { cookie }))).json()) as RideEvent;
    expect(def.maxRiders).toBe(DEFAULT_MAX_RIDERS);

    const custom = (await (
      await app.request(API.events, json(eventBody({ maxRiders: 50 }), { cookie }))
    ).json()) as RideEvent;
    expect(custom.maxRiders).toBe(50);

    const kept = (await (
      await app.request(API.event(custom.id), json({ title: '保留上限' }, { cookie }, 'PATCH'))
    ).json()) as RideEvent;
    expect(kept.maxRiders).toBe(50);

    const updated = (await (
      await app.request(API.event(custom.id), json({ maxRiders: 1000 }, { cookie }, 'PATCH'))
    ).json()) as RideEvent;
    expect(updated.maxRiders).toBe(1000);

    for (const bad of [0, -1, 1001, 10.5]) {
      expect((await app.request(API.events, json(eventBody({ maxRiders: bad }), { cookie }))).status).toBe(400);
      expect((await app.request(API.event(custom.id), json({ maxRiders: bad }, { cookie }, 'PATCH'))).status).toBe(400);
    }
  });

  it('migrates legacy events rows so max_riders defaults to 200', () => {
    const db = openDb(':memory:');
    const clock = makeClock();
    for (const [name, sql] of [
      [
        'events/001_init',
        `CREATE TABLE events (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          rules_json TEXT NOT NULL,
          meeting_point TEXT NOT NULL,
          starts_at INTEGER NOT NULL,
          ends_at INTEGER NOT NULL,
          route_id TEXT,
          rider_invite_token TEXT NOT NULL UNIQUE,
          spectator_token TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );`,
      ],
      ['events/002_region', `ALTER TABLE events ADD COLUMN region TEXT NOT NULL DEFAULT 'TW';`],
      ['events/003_recap_photos_per_rider', `ALTER TABLE events ADD COLUMN recap_photos_per_rider INTEGER;`],
      ['events/004_external_links_expire_at', `ALTER TABLE events ADD COLUMN external_links_expire_at INTEGER;`],
      ['events/005_trashed_at', `ALTER TABLE events ADD COLUMN trashed_at INTEGER;`],
      [
        'events/006_leader_tracking',
        `ALTER TABLE events ADD COLUMN leader_rider_id TEXT;
ALTER TABLE events ADD COLUMN leader_tracking_radius_km REAL;`,
      ],
      ['events/007_privacy_endpoint', `ALTER TABLE events ADD COLUMN privacy_endpoint_m INTEGER;`],
    ] as const) {
      migrate(db, name, sql);
    }
    db.prepare(
      `INSERT INTO events (id, title, description, rules_json, meeting_point, starts_at, ends_at,
         route_id, region, rider_invite_token, spectator_token, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('ev-old', 'Old Event', '', '[]', '', T0, T0 + 3600_000, null, 'TW', 'inv-old', 'spec-old', T0, T0);

    const store = new EventStore(db, clock.now);
    expect(store.get('ev-old')).toMatchObject({ id: 'ev-old', maxRiders: 200 });
  });

  it('includes the rider count in the event list', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    for (let i = 0; i < 2; i++) {
      await joinRider(ctx.app, event.id, links.riderInviteToken, { name: `Rider ${i}` });
    }
    const listRes = await ctx.app.request(API.events, { headers: { cookie } });
    expect(listRes.status).toBe(200);
    const withRiders = (await listRes.json()) as { id: string; riderCount: number }[];
    expect(withRiders.find((e) => e.id === event.id)).toMatchObject({ riderCount: 2 });

    const empty = (await (
      await ctx.app.request(API.events, json(eventBody({ title: '無人活動' }), { cookie }))
    ).json()) as { id: string };
    const list2 = (await (await ctx.app.request(API.events, { headers: { cookie } })).json()) as {
      id: string;
      riderCount: number;
    }[];
    expect(list2.find((e) => e.id === empty.id)).toMatchObject({ riderCount: 0 });
  });

  it('rejects an end time that is not after the start', async () => {
    const { app, cookie } = await hostSetup();
    const bad = await app.request(API.events, json(eventBody({ endsAt: T0 }), { cookie }));
    expect(bad.status).toBe(400);
    const ev = (await (await app.request(API.events, json(eventBody(), { cookie }))).json()) as RideEvent;
    const res = await app.request(API.event(ev.id), json({ endsAt: ev.startsAt - 1 }, { cookie }, 'PATCH'));
    expect(await res.json()).toMatchObject({ error: { code: 'invalid_time_range' } });
  });

  it('derives status from time', async () => {
    const { app, cookie, clock } = await hostSetup();
    const ev = (await (await app.request(API.events, json(eventBody(), { cookie }))).json()) as RideEvent;
    const status = async () =>
      ((await (await app.request(API.event(ev.id), { headers: { cookie } })).json()) as RideEvent).status;
    expect(await status()).toBe('scheduled');
    clock.set(ev.startsAt);
    expect(await status()).toBe('live');
    clock.set(ev.endsAt);
    expect(await status()).toBe('ended');
  });

  it('returns a null route summary when the event has no route', async () => {
    const { app, cookie } = await hostSetup();
    const ev = (await (await app.request(API.events, json(eventBody({ routeId: null }), { cookie }))).json()) as RideEvent;
    const links = (await (await app.request(API.eventLinks(ev.id), { headers: { cookie } })).json()) as EventLinks;
    expect(await (await app.request(API.eventByToken(links.riderInviteToken))).json()).toMatchObject({ route: null });
  });

  it('resolves invite and spectator tokens and invalidates old ones on regenerate', async () => {
    const { app, cookie } = await hostSetup();
    const ev = (await (await app.request(API.events, json(eventBody(), { cookie }))).json()) as RideEvent;
    const links = (await (await app.request(API.eventLinks(ev.id), { headers: { cookie } })).json()) as EventLinks;
    expect(links.riderInviteToken).not.toBe(links.spectatorToken);
    expect(links.riderInviteToken.length).toBeGreaterThanOrEqual(32);

    expect(await (await app.request(API.eventByToken(links.riderInviteToken))).json()).toMatchObject({
      role: 'rider',
      event: { id: ev.id, title: ev.title },
    });
    expect(await (await app.request(API.eventByToken(links.spectatorToken))).json()).toMatchObject({
      role: 'spectator',
    });
    // 尚未加入的車手看得到路線摘要（不含路線點）
    const byInvite = (await (await app.request(API.eventByToken(links.riderInviteToken))).json()) as Record<string, unknown>;
    expect(byInvite.route).toEqual({ name: 'East', distanceM: expect.any(Number), ascentM: 125 });

    const fresh = (await (await app.request(API.eventLinks(ev.id), { method: 'POST', headers: { cookie } })).json()) as EventLinks;
    expect(fresh.riderInviteToken).not.toBe(links.riderInviteToken);
    expect(fresh.spectatorToken).not.toBe(links.spectatorToken);
    expect((await app.request(API.eventByToken(links.riderInviteToken))).status).toBe(404);
    expect((await app.request(API.eventByToken(links.spectatorToken))).status).toBe(404);
    expect((await app.request(API.eventByToken(fresh.spectatorToken))).status).toBe(200);
  });
});
