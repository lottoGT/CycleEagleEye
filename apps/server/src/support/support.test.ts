import { expect, it } from 'vitest';
import { API, ROAD_ALERTS_ATTRIBUTION, TRAFFIC_ATTRIBUTION, SupportInvite, SupportJoinResponse, type ServerMessage } from '@cgel/shared';
import { POSITION_MAX_AGE_MS } from '../../../../packages/shared/src/liveSnapshot.js';
import { hostWithEvent, joinRider, json, offset, setup } from '../testing.js';
import { SupportStore } from './store.js';

async function fixture() {
  const ctx = setup();
  const { app, clock, services } = ctx;
  const { event, links, cookie } = await hostWithEvent(ctx);
  clock.set(event.startsAt);
  const collection = API.supportVehicles(event.id);
  const create = () => app.request(collection, json({ name: '補給車 A' }, { cookie }));
  const invite = SupportInvite.parse(await (await create()).json());
  const item = API.supportVehicle(event.id, invite.id);
  const join = () => app.request(API.supportJoin, json({ inviteToken: invite.inviteToken }));
  const joined = SupportJoinResponse.parse(await (await join()).json());
  const auth = { authorization: 'Bearer ' + joined.supportToken };
  const share = (sharing: boolean) => app.request(API.supportSharing, json({ sharing }, auth));
  const position = (extra = {}) =>
    app.request(API.supportPosition, json({ ...offset(800), ts: clock.now(), ...extra }, auth));
  const snapshot = () => services.room.snapshotFor(event.id, null)!;
  return { ...ctx, event, links, cookie, invite, item, collection, create, join, joined, share, position, snapshot };
}

it('重建 store 保留分享起點但不保留座標，原 Traccar 識別碼可繼續回報', async () => {
  const r = await fixture();
  const since = r.clock.now();
  await r.share(true);
  await r.position();
  r.clock.advance(2000);
  await r.share(true); // 重複開啟不應重設起點。
  const store = new SupportStore(r.services.events);
  const vehicle = store.findByTrackerId(r.joined.trackerId)!;
  const now = r.clock.now();
  expect(store.list(r.event.id, now)).toEqual([{ ...r.invite, sharing: true, lastReportAt: since }]);
  expect(store.visible(r.event.id, now)).toEqual([]);
  expect(store.report(vehicle, { ...offset(100), ts: since - 1 }, now)).toBe('stale');
  expect(store.report(vehicle, { ...offset(200), ts: since + 1 }, now)).toBe('ok');
  expect(store.visible(r.event.id, now)).toMatchObject([{ id: r.invite.id, ...offset(200) }]);
});

it.each(['停止分享', '重開邀請', '清除活動'] as const)('%s後重建 store 仍下線，拒收原 Traccar 的位置', async action => {
  const r = await fixture();
  await r.share(true);
  await r.position();
  if (action === '停止分享') await r.share(false);
  if (action === '重開邀請') await r.join();
  if (action === '清除活動') r.services.room.support.clear(r.event.id);

  const store = new SupportStore(r.services.events);
  const vehicle = store.findByTrackerId(r.joined.trackerId)!;
  const now = r.clock.advance(1000);
  expect(store.list(r.event.id, now)).toMatchObject([{ sharing: false }]);
  expect(store.report(vehicle, { ...offset(100), ts: now }, now)).toBe('offline');
  expect(store.visible(r.event.id, now)).toEqual([]);
});

it('活動到 endsAt 即不顯示，未經 tick 就重建 store 也不恢復分享', async () => {
  const r = await fixture();
  const { id, endsAt } = r.event;
  r.clock.set(endsAt - 1);
  await r.share(true);
  await r.position();
  expect(r.services.room.support.visible(id, r.clock.now())).toHaveLength(1);
  r.clock.set(endsAt);
  expect(r.services.room.support.visible(id, endsAt)).toEqual([]);
  const store = new SupportStore(r.services.events);
  const vehicle = store.findByTrackerId(r.joined.trackerId)!;
  expect(store.list(id, endsAt)).toMatchObject([{ sharing: false }]);
  expect(store.report(vehicle, { ...offset(100), ts: endsAt }, endsAt)).toBe('offline');
  expect(store.visible(id, endsAt)).toEqual([]);
});

it('重啟服務後原 Traccar 下一筆定位就能恢復快照，無須重新開啟分享', async () => {
  const r = await fixture();
  await r.share(true);
  await r.position();
  r.services.dispose();
  const { app, services, clock } = setup({ db: r.services.events.db });
  clock.set(r.clock.now() + 1000);
  const snapshot = () => services.room.snapshotFor(r.event.id, null)!;
  expect(snapshot().supportVehicles).toEqual([]);
  const res = await app.request(API.traccar, json({ id: r.joined.trackerId, ...offset(900), timestamp: clock.now() }));
  expect(await res.json()).toMatchObject({ accepted: 1 });
  expect(snapshot().supportVehicles).toMatchObject([{ id: r.invite.id, ...offset(900) }]);
  services.dispose();
});

it('僅主辦人管理，每場上限 10，刪除即撤銷邀請與既有憑證', async () => {
  const r = await fixture();
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    const url = ['GET', 'POST'].includes(method) ? r.collection : r.item;
    expect((await r.app.request(url, { method })).status).toBe(401);
  }
  for (let i = 1; i < 10; i++) expect((await r.create()).status).toBe(201);
  expect((await r.create()).status).toBe(409);
  const second = await hostWithEvent(r);
  expect((await r.app.request(API.supportVehicles(second.event.id), json({ name: 'B' }, { cookie: r.cookie }))).status).toBe(201);
  await r.share(true);
  await r.position();
  const headers = { cookie: r.cookie };
  expect((await r.app.request(r.item, json({ name: '車 B' }, headers, 'PATCH'))).status).toBe(204);
  expect(r.snapshot().supportVehicles?.[0]?.name).toBe('車 B');
  expect((await r.app.request(r.item, { method: 'DELETE', headers })).status).toBe(204);
  expect(r.snapshot().supportVehicles).toEqual([]);
  expect((await r.join()).status).toBe(401);
  expect((await r.position()).status).toBe(401);
  expect((await r.create()).status).toBe(201);
});

it('未開啟、無定位、下線、重開連結或定位過期都不公開位置，過期主動廣播', async () => {
  const r = await fixture();
  const msgs: ServerMessage[] = [];
  r.services.room.subscribe(r.event.id, { role: 'spectator', riderId: null, send: m => msgs.push(m), close() {} });
  expect((await r.position()).status).toBe(409);
  expect((await r.share(true)).status).toBe(204);
  expect(r.snapshot().supportVehicles).toEqual([]);
  expect((await r.position({ powerW: 100 })).status).toBe(400);
  expect((await r.position({ hrBpm: 120 })).status).toBe(400);
  expect((await r.position()).status).toBe(204);
  expect(r.snapshot().supportVehicles).toEqual([{
    ...offset(800), ts: r.clock.now(), id: r.invite.id, name: r.invite.name,
    color: r.invite.color, sharing: true, headingDeg: null, speedMps: null,
  }]);
  await r.share(false);
  expect(r.snapshot().supportVehicles).toEqual([]);
  expect((await r.position()).status).toBe(409);
  const host = await (await r.app.request(r.collection, { headers: { cookie: r.cookie } })).json();
  expect(host).toEqual([{ ...r.invite, sharing: false, lastReportAt: r.clock.now() }]);
  await r.share(true);
  expect(r.snapshot().supportVehicles).toEqual([]);
  await r.position();
  r.clock.advance(POSITION_MAX_AGE_MS + 1);
  expect(r.snapshot().supportVehicles).toEqual([]);
  r.services.room.tick();
  expect(msgs.at(-1)).toMatchObject({ type: 'snapshot', snapshot: { supportVehicles: [] } });
  expect((await r.position({ ts: r.event.startsAt })).status).toBe(409);
  await r.position();
  await r.join();
  expect(r.snapshot().supportVehicles).toEqual([]);
  expect((await r.position()).status).toBe(401);
});

it('補給車不進車手、排名、分組或重播，收到觀戰版快照與活動結束通知', async () => {
  const r = await fixture();
  const { data } = await joinRider(r.app, r.event.id, r.links.riderInviteToken, { shareMetrics: false });
  r.services.room.ingest(data.rider, [{ ...offset(100), ts: r.clock.now(), source: 'karoo', hrBpm: 130, powerW: 200 }]);
  const before = r.snapshot();
  const msgs: ServerMessage[] = [];
  r.services.room.subscribe(r.event.id, { role: 'support', riderId: null, send: m => msgs.push(m), close() {} });
  await r.share(true);
  await r.position();
  const snap = r.snapshot();
  expect(snap.supportVehicles).toHaveLength(1);
  expect(snap.riders).toEqual(before.riders);
  expect(snap.states).toEqual(before.states);
  expect(snap.groups).toEqual(before.groups);
  expect(msgs.at(-1)).toMatchObject({ type: 'snapshot', snapshot: { states: [{ hrBpm: null, powerW: null, rank: 1 }] } });
  expect(JSON.stringify(r.services.replay.load(r.event.id))).not.toContain(r.invite.id);
  r.clock.set(r.event.endsAt);
  expect((await r.position()).status).toBe(409);
  expect((await r.share(true)).status).toBe(409);
  expect(r.snapshot().supportVehicles).toEqual([]);
  r.services.room.tick();
  expect(msgs.at(-1)).toEqual({ type: 'ride_ended', endedAt: r.event.endsAt });
});

it('補給車有固定且獨立的 Traccar 識別碼，不影響車手、其他車輛或快照隱私', async () => {
  const r = await fixture();
  const { trackerId, setupUrl, serverUrl } = r.joined;
  expect(new URL(setupUrl).searchParams.get('id')).toBe(trackerId);
  expect(new URL(setupUrl).searchParams.get('url')).toBe(serverUrl);
  expect(new URL(serverUrl).pathname).toBe(API.traccar);
  const second = SupportInvite.parse(await (await r.create()).json());
  const join2 = await r.app.request(API.supportJoin, json({ inviteToken: second.inviteToken }));
  expect(SupportJoinResponse.parse(await join2.json()).trackerId).not.toBe(trackerId);
  const { data } = await joinRider(r.app, r.event.id, r.links.riderInviteToken);
  const riderId = r.services.riders.ensureTrackerId(data.rider.id)!;
  expect(r.services.riders.findByTrackerId(trackerId)).toBeFalsy();
  expect(r.services.room.support.findByTrackerId(riderId)).toBeUndefined();
  await r.share(true);
  const send = async (id: string, meters: number) => {
    const { lat, lng } = offset(meters);
    const body = new URLSearchParams({ id, lat: String(lat), lon: String(lng), bearing: '45' });
    return (await r.app.request(API.traccar, { method: 'POST', body })).json();
  };
  expect(await send(riderId, 300)).toMatchObject({ accepted: 1 });
  expect(r.snapshot().supportVehicles).toEqual([]);
  const before = r.snapshot().states;
  expect(await send(trackerId, 800)).toMatchObject({ accepted: 1 });
  expect(r.snapshot().states).toEqual(before);
  expect(r.snapshot().supportVehicles).toMatchObject([{ id: r.joined.id, ...offset(800), headingDeg: 45 }]);
  expect(JSON.stringify(r.snapshot())).not.toContain(trackerId);
  expect(SupportJoinResponse.parse(await (await r.join()).json()).trackerId).toBe(trackerId);
  await r.app.request(r.item, { method: 'DELETE', headers: { cookie: r.cookie } });
  expect((await r.app.request(API.traccar, json({ id: trackerId, ...offset(800) }))).status).toBe(404);
});

it('下線不留位置，重開分享不接收下線時暫存的定位，活動結束拒收', async () => {
  const r = await fixture();
  const ping = async (timestamp = r.clock.now()) =>
    (await r.app.request(API.traccar, json({ id: r.joined.trackerId, ...offset(100), timestamp }))).json();
  expect(await ping()).toMatchObject({ accepted: 0, reason: 'offline' });
  expect(r.services.room.support.list(r.event.id, r.clock.now())[0]?.lastReportAt).toBeNull();
  await r.share(true);
  expect(await ping()).toMatchObject({ accepted: 1 });
  await r.share(false);
  r.clock.advance(2000);
  const offlineTime = r.clock.now();
  expect(await ping()).toMatchObject({ accepted: 0, reason: 'offline' });
  expect(r.snapshot().supportVehicles).toEqual([]);
  r.clock.advance(2000);
  await r.share(true);
  expect(await ping(offlineTime)).toMatchObject({ accepted: 0, reason: 'stale' });
  expect(r.snapshot().supportVehicles).toEqual([]);
  expect(await ping()).toMatchObject({ accepted: 1 });
  r.clock.set(r.event.endsAt);
  expect(await ping()).toMatchObject({ ok: false, accepted: 0, reason: 'ride_ended' });
  expect(r.snapshot().supportVehicles).toEqual([]);
});

it('補給車只能讀取同場沿線情報，重開後舊憑證無效', async () => {
  const r = await fixture();
  const other = await hostWithEvent(r);
  const get = (url: string) => r.app.request(url, { headers: { authorization: `Bearer ${r.joined.supportToken}` } });
  const md = r.services.mapData;
  md.pois = async () => ({ pois: [], sources: [] });
  md.cameras = async () => ({ cameras: [], sources: [] });
  md.weather = async (_, departAt) => ({ samples: [], sources: [], departAt });
  md.traffic = async () => ({
    segments: [], updatedAt: null, liveAvailable: true, warning: null, sources: [], attribution: TRAFFIC_ATTRIBUTION,
  });
  md.roadAlerts = async () => ({
    alerts: [], routeRoads: [], routeCounties: [], liveAvailable: true, liveWarning: null,
    coverageNotices: [], sources: [], attribution: ROAD_ALERTS_ATTRIBUTION,
  });
  const routes = [API.eventPois, API.eventCctv, API.eventWeather, API.eventRoadAlerts, API.eventTraffic];
  for (const path of routes) expect((await get(path(other.event.id))).status).toBe(401);
  expect((await get(API.eventReplay(r.event.id))).status).toBe(401);
  expect(await (await get(API.eventPois(r.event.id))).json()).toMatchObject({ pois: [] });
  expect(await (await get(API.eventCctv(r.event.id))).json()).toMatchObject({ cameras: [] });
  expect(await (await get(API.eventWeather(r.event.id))).json()).toMatchObject({ departAt: r.event.startsAt });
  expect(await (await get(API.eventTraffic(r.event.id))).json()).toMatchObject({ segments: [] });
  expect(await (await get(API.eventRoadAlerts(r.event.id))).json()).toMatchObject({ alerts: [] });
  await r.join();
  for (const path of routes) expect((await get(path(r.event.id))).status).toBe(401);
});
