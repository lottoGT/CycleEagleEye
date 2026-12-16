import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  API,
  RECAP_PHOTOS_PER_EVENT_MAX,
  RECAP_PHOTOS_PER_RIDER_MAX,
  RECAP_PHOTO_MAX_BYTES,
  type RecapData,
  type RecapPhoto,
  type RiderEffort,
  type UploadRecapPhotoMeta,
} from '@cgel/shared';
import { PUBLIC_MAX_BODY_BYTES } from '../app.js';
import { hostWithEvent, joinRider, json, offset, setup, type TestApp } from '../testing.js';
import { parseJpeg } from './jpeg.js';
import { UPLOAD_GRACE_AFTER_END_MS } from './service.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

/** 最小的合法 JPEG：SOI、含 GPS 字串的 APP1、COM、SOF0、SOS、資料、EOI */
function makeJpeg(width = 640, height = 480, extra = 0): Uint8Array {
  const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
  const exif = [...Buffer.from('Exif\0\0SECRET-GPS-25.03N')];
  const bytes = [
    0xff, 0xd8,
    ...seg(0xe0, [...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xe1, exif),
    ...seg(0xfe, [...Buffer.from('comment')]),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...seg(0xda, [1, 1, 0, 0, 63, 0]),
    0x12, 0x34, 0x56,
  ];
  const out = new Uint8Array(bytes.length + extra + 2);
  out.set(bytes, 0);
  out.set([0xff, 0xd9], bytes.length + extra);
  return out;
}

function uploadForm(meta: Partial<UploadRecapPhotoMeta>, image: Uint8Array = makeJpeg(), type = 'image/jpeg'): FormData {
  const full: UploadRecapPhotoMeta = { takenAt: null, gps: null, manual: null, caption: null, ...meta };
  const form = new FormData();
  form.set('image', new File([image as unknown as ArrayBuffer], 'p.jpg', { type }));
  form.set('meta', JSON.stringify(full));
  return form;
}

async function scene() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-recap-'));
  tmpDirs.push(dataDir);
  const ctx = setup({ recap: { dataDir } });
  const host = await hostWithEvent(ctx);
  const a = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'A', shareMetrics: true });
  const b = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'B' });
  ctx.clock.set(host.event.startsAt + 60_000);
  const eventId = host.event.id;
  const auth = (r: typeof a) => ({ authorization: `Bearer ${r.data.riderToken}` });
  const post = (headers: Record<string, string>, form: FormData) =>
    ctx.app.request(API.eventRecapPhotos(eventId), { method: 'POST', headers, body: form });
  const send = (r: typeof a, dxM: number, ts: number, extra: Record<string, unknown> = {}) =>
    ctx.app.request(
      API.telemetry(eventId),
      json({ reports: [{ ts, ...offset(dxM, 3), speedMps: 8, source: 'karoo', ...extra }] }, auth(r)),
    );
  return { ctx, host, a, b, eventId, dataDir, auth, post, send, spectator: `?t=${host.links.spectatorToken}` };
}

const photoFiles = (dataDir: string, eventId: string) => {
  const dir = path.join(dataDir, 'recap', 'photos', eventId);
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

describe('parseJpeg', () => {
  it('reads dimensions and strips EXIF / COM but keeps image data', () => {
    const raw = makeJpeg(1234, 567);
    expect(Buffer.from(raw).includes('SECRET-GPS')).toBe(true);
    const parsed = parseJpeg(raw)!;
    expect(parsed.width).toBe(1234);
    expect(parsed.height).toBe(567);
    expect(Buffer.from(parsed.bytes).includes('SECRET-GPS')).toBe(false);
    expect(Buffer.from(parsed.bytes).includes('comment')).toBe(false);
    expect(parseJpeg(parsed.bytes)).not.toBeNull();
    expect(parsed.bytes.at(-1)).toBe(0xd9);
  });
  it('rejects non-JPEG, truncated and zero-size files', () => {
    expect(parseJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).toBeNull();
    expect(parseJpeg(makeJpeg().subarray(0, 20))).toBeNull();
    expect(parseJpeg(makeJpeg(0, 0))).toBeNull();
    expect(parseJpeg(new Uint8Array())).toBeNull();
  });
});

describe('photo upload: placement', () => {
  it('uses GPS first, and projects it onto the route', async () => {
    const t = await scene();
    const res = await t.post(t.auth(t.a), uploadForm({ gps: offset(2000, 3), takenAt: 123, manual: offset(100) }));
    expect(res.status).toBe(201);
    const photo = (await res.json()) as RecapPhoto;
    expect(photo.placement).toBe('gps');
    expect(photo.uploader).toEqual({ kind: 'rider', riderId: t.a.data.rider.id, name: 'A' });
    expect(photo.routeDistM).toBeGreaterThan(1990);
    expect(photo.routeDistM).toBeLessThan(2010);
    expect(photo.width).toBe(640);
    expect(photo.imageUrl).toContain('/api/recap/photos/');
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([`${photo.id}.jpg`]);
  });

  it('matches takenAt against the uploader’s own trail, interpolating between frames', async () => {
    const t = await scene();
    const t0 = t.ctx.clock.now();
    await t.send(t.a, 1000, t0);
    t.ctx.clock.advance(10_000);
    await t.send(t.a, 1200, t.ctx.clock.now());
    // 對到 B 的軌跡不應影響 A
    await t.send(t.b, 4000, t.ctx.clock.now());
    const res = await t.post(t.auth(t.a), uploadForm({ takenAt: t0 + 5000 }));
    expect(res.status).toBe(201);
    const photo = (await res.json()) as RecapPhoto;
    expect(photo.placement).toBe('time');
    expect(photo.routeDistM).toBeGreaterThan(1090);
    expect(photo.routeDistM).toBeLessThan(1110);
  });

  it('uses the nearest frame within the gap, and refuses a takenAt that is too far', async () => {
    const t = await scene();
    const t0 = t.ctx.clock.now();
    await t.send(t.a, 1000, t0);
    const near = await t.post(t.auth(t.a), uploadForm({ takenAt: t0 + 3 * 60_000 }));
    expect(near.status).toBe(201);
    expect(((await near.json()) as RecapPhoto).routeDistM).toBeGreaterThan(990);
    const far = await t.post(t.auth(t.a), uploadForm({ takenAt: t0 + 6 * 60_000 }));
    expect(far.status).toBe(422);
    expect(((await far.json()) as { error: { code: string } }).error.code).toBe('photo_needs_location');
    // 補上手動位置後重送成功，來源是 manual
    const retry = await t.post(t.auth(t.a), uploadForm({ takenAt: t0 + 6 * 60_000, manual: offset(3000, 3) }));
    expect(retry.status).toBe(201);
    expect(((await retry.json()) as RecapPhoto).placement).toBe('manual');
  });

  it('returns 422 photo_needs_location when there is no GPS, no usable time and no manual point', async () => {
    const t = await scene();
    const res = await t.post(t.auth(t.a), uploadForm({}));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('photo_needs_location');
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([]);
  });

  it('host upload matches takenAt against the rider named by matchRiderId only', async () => {
    const t = await scene();
    const t0 = t.ctx.clock.now();
    await t.send(t.b, 2500, t0);
    const headers = { cookie: t.host.cookie };
    const noRider = await t.post(headers, uploadForm({ takenAt: t0 }));
    expect(noRider.status).toBe(422);
    const ok = await t.post(headers, uploadForm({ takenAt: t0, matchRiderId: t.b.data.rider.id }));
    expect(ok.status).toBe(201);
    const photo = (await ok.json()) as RecapPhoto;
    expect(photo.uploader).toEqual({ kind: 'host', riderId: null, name: '主辦' });
    expect(photo.placement).toBe('time');
    expect(photo.routeDistM).toBeGreaterThan(2490);
  });

  it('routeDistM is null when the photo is far from the route', async () => {
    const t = await scene();
    const res = await t.post(t.auth(t.a), uploadForm({ gps: offset(1000, 6000) }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as RecapPhoto).routeDistM).toBeNull();
  });
});

describe('photo upload: validation and limits', () => {
  it('rejects non-JPEG content (type or bytes), and oversize photos', async () => {
    const t = await scene();
    const png = await t.post(t.auth(t.a), uploadForm({ manual: offset(10) }, makeJpeg(), 'image/png'));
    expect(png.status).toBe(400);
    const fake = await t.post(t.auth(t.a), uploadForm({ manual: offset(10) }, new Uint8Array(500).fill(7)));
    expect(fake.status).toBe(400);
    expect(((await fake.json()) as { error: { code: string } }).error.code).toBe('invalid_image');
    // 超過照片上限但還沒超過請求上限：由路由擋
    const over = await t.post(t.auth(t.a), uploadForm({ manual: offset(10) }, makeJpeg(640, 480, RECAP_PHOTO_MAX_BYTES + 100)));
    expect(over.status).toBe(413);
    // 4 MB：被請求大小上限擋（也是 413）
    const big = await t.post(t.auth(t.a), uploadForm({ manual: offset(10) }, makeJpeg(640, 480, 4 * 1024 * 1024)));
    expect(big.status).toBe(413);
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([]);
    // 剛好在上限內可以
    const ok = await t.post(t.auth(t.a), uploadForm({ manual: offset(10) }, makeJpeg(640, 480, RECAP_PHOTO_MAX_BYTES - 200)));
    expect(ok.status).toBe(201);
  });

  it('does not loosen the 256 KB limit on other routes', async () => {
    const t = await scene();
    const pad = 'x'.repeat(PUBLIC_MAX_BODY_BYTES + 1024);
    const res = await t.ctx.app.request(API.telemetry(t.eventId), json({ reports: [], pad }, t.auth(t.a)));
    expect(res.status).toBe(413);
    // 照片路由以外的路徑就算有 multipart 也一樣
    const chat = await t.ctx.app.request(`/api/events/${t.eventId}/recap/effort`, {
      method: 'POST',
      headers: t.auth(t.a),
      body: uploadForm({}, makeJpeg(640, 480, 1024 * 1024)),
    });
    expect(chat.status).toBe(413);
  });

  it('caps photos per rider and per event', async () => {
    const t = await scene();
    for (let i = 0; i < RECAP_PHOTOS_PER_RIDER_MAX; i++) {
      const r = await t.post(t.auth(t.a), uploadForm({ manual: offset(i * 10, 3) }));
      expect(r.status).toBe(201);
    }
    const over = await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }));
    expect(over.status).toBe(409);
    expect(((await over.json()) as { error: { code: string } }).error.code).toBe('photo_limit_reached');
    // 另一位車手不受影響
    expect((await t.post(t.auth(t.b), uploadForm({ manual: offset(5) }))).status).toBe(201);

    // 每場上限：主辦人沒有個人上限，但受每場上限
    const store = t.ctx.services.recap.store;
    const have = store.countPhotos(t.eventId);
    for (let i = have; i < RECAP_PHOTOS_PER_EVENT_MAX; i++) {
      store.insertPhoto({
        id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
        eventId: t.eventId,
        uploaderKind: 'host',
        uploaderRiderId: null,
        uploaderName: '主辦',
        takenAt: null,
        lat: 25,
        lng: 121,
        routeDistM: null,
        placement: 'manual',
        caption: null,
        width: 1,
        height: 1,
        createdAt: 1,
      });
    }
    const full = await t.post({ cookie: t.host.cookie }, uploadForm({ manual: offset(5) }));
    expect(full.status).toBe(409);
  });

  it('enforces per-event recapPhotosPerRider setting (including 0 and custom limit above default)', async () => {
    const t = await scene();
    // 改成每人最多 2 張
    const set2 = await t.ctx.app.request(API.event(t.eventId), json({ recapPhotosPerRider: 2 }, { cookie: t.host.cookie }, 'PATCH'));
    expect(set2.status).toBe(200);
    expect((await t.post(t.auth(t.a), uploadForm({ manual: offset(10, 3) }))).status).toBe(201);
    expect((await t.post(t.auth(t.a), uploadForm({ manual: offset(20, 3) }))).status).toBe(201);
    const third = await t.post(t.auth(t.a), uploadForm({ manual: offset(30, 3) }));
    expect(third.status).toBe(409);
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe('photo_limit_reached');

    // 調高到 10 張（高於預設 8 張）→ 可繼續上傳到第 10 張，第 11 張被擋
    const set10 = await t.ctx.app.request(API.event(t.eventId), json({ recapPhotosPerRider: 10 }, { cookie: t.host.cookie }, 'PATCH'));
    expect(set10.status).toBe(200);
    for (let i = 2; i < 10; i++) {
      expect((await t.post(t.auth(t.a), uploadForm({ manual: offset((i + 1) * 10, 3) }))).status).toBe(201);
    }
    expect((await t.post(t.auth(t.a), uploadForm({ manual: offset(200, 3) }))).status).toBe(409);

    // 調成 0 張 → 車手 b 連第 1 張都不能傳，主辦人仍可上傳
    const set0 = await t.ctx.app.request(API.event(t.eventId), json({ recapPhotosPerRider: 0 }, { cookie: t.host.cookie }, 'PATCH'));
    expect(set0.status).toBe(200);
    const blocked = await t.post(t.auth(t.b), uploadForm({ manual: offset(15, 3) }));
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('photo_limit_reached');
    expect((await t.post({ cookie: t.host.cookie }, uploadForm({ manual: offset(15, 3) }))).status).toBe(201);
  });

  it('only opens after startsAt and closes 30 days after the end', async () => {
    const t = await scene();
    t.ctx.clock.set(t.host.event.startsAt - 1000);
    const early = await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }));
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe('ride_not_started');
    t.ctx.clock.set(t.host.event.endsAt + UPLOAD_GRACE_AFTER_END_MS - 1000);
    // 超過 7 天後車手連結已過期（410），但主辦人不受影響仍可在 30 天內上傳
    expect((await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }))).status).toBe(410);
    expect((await t.post({ cookie: t.host.cookie }, uploadForm({ manual: offset(5) }))).status).toBe(201);
    t.ctx.clock.set(t.host.event.endsAt + UPLOAD_GRACE_AFTER_END_MS + 1000);
    const late = await t.post({ cookie: t.host.cookie }, uploadForm({ manual: offset(5) }));
    expect(late.status).toBe(409);
    expect(((await late.json()) as { error: { code: string } }).error.code).toBe('recap_closed');
  });

  it('sanitizes the caption to plain text', async () => {
    const t = await scene();
    const res = await t.post(t.auth(t.a), uploadForm({ manual: offset(5), caption: 'a‮b\u0000c​d' }));
    expect(((await res.json()) as RecapPhoto).caption).toBe('abcd');
    const blank = await t.post(t.auth(t.a), uploadForm({ manual: offset(5), caption: '‮\u0000' }));
    expect(((await blank.json()) as RecapPhoto).caption).toBeNull();
  });

  it('stores the file without EXIF', async () => {
    const t = await scene();
    const photo = (await (await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }))).json()) as RecapPhoto;
    const stored = fs.readFileSync(path.join(t.dataDir, 'recap', 'photos', t.eventId, `${photo.id}.jpg`));
    expect(stored.includes('SECRET-GPS')).toBe(false);
    expect(parseJpeg(stored)).not.toBeNull();
  });
});

describe('photo credentials', () => {
  it('spectators can read but not upload; no credential is 401; removed riders cannot upload', async () => {
    const t = await scene();
    const form = () => uploadForm({ manual: offset(5) });
    expect((await t.post({}, form())).status).toBe(401);
    const spec = await t.ctx.app.request(`${API.eventRecapPhotos(t.eventId)}${t.spectator}`, { method: 'POST', body: form() });
    expect(spec.status).toBe(403);
    expect((await t.post(t.auth(t.a), form())).status).toBe(201);
    const list = await t.ctx.app.request(`${API.eventRecapPhotos(t.eventId)}${t.spectator}`);
    expect(list.status).toBe(200);
    expect(((await list.json()) as { photos: RecapPhoto[] }).photos).toHaveLength(1);
    expect((await t.ctx.app.request(API.eventRecapPhotos(t.eventId))).status).toBe(401);

    expect(t.ctx.services.riders.delete(t.b.data.rider.id)).toBe(true);
    expect((await t.post(t.auth(t.b), form())).status).toBe(401);
  });

  it('only the uploader or the host can patch / delete', async () => {
    const t = await scene();
    const photo = (await (await t.post(t.auth(t.a), uploadForm({ gps: offset(1000, 3), caption: 'hi' }))).json()) as RecapPhoto;
    const url = API.eventRecapPhoto(t.eventId, photo.id);
    const patch = (headers: Record<string, string>, body: unknown, q = '') =>
      t.ctx.app.request(url + q, json(body, headers, 'PATCH'));

    expect((await patch(t.auth(t.b), { caption: 'x' })).status).toBe(403);
    expect((await patch({}, { caption: 'x' }, t.spectator)).status).toBe(403);
    expect((await t.ctx.app.request(url + t.spectator, { method: 'DELETE' })).status).toBe(403);
    expect((await t.ctx.app.request(url, { method: 'DELETE', headers: t.auth(t.b) })).status).toBe(403);
    expect(photoFiles(t.dataDir, t.eventId)).toHaveLength(1);

    const moved = await patch(t.auth(t.a), { manual: offset(3000, 3), caption: '  <b>new</b>‮ ' });
    expect(moved.status).toBe(200);
    const body = (await moved.json()) as RecapPhoto;
    expect(body.placement).toBe('manual');
    expect(body.routeDistM).toBeGreaterThan(2990);
    expect(body.caption).toBe('<b>new</b>'); // 純文字存放，不做 HTML 處理；前端以文字顯示
    expect((await patch(t.auth(t.a), {})).status).toBe(400);

    expect((await t.ctx.app.request(url, { method: 'DELETE', headers: t.auth(t.a) })).status).toBe(204);
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([]);

    const again = (await (await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }))).json()) as RecapPhoto;
    const hostDelete = await t.ctx.app.request(API.eventRecapPhoto(t.eventId, again.id), {
      method: 'DELETE',
      headers: { cookie: t.host.cookie },
    });
    expect(hostDelete.status).toBe(204);
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([]);
    expect((await t.ctx.app.request(url, { method: 'DELETE', headers: { cookie: t.host.cookie } })).status).toBe(404);
  });
});

describe('signed photo URLs', () => {
  it('serves with a valid signature, refuses tampered or expired ones, host needs none', async () => {
    const t = await scene();
    const photo = (await (await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }))).json()) as RecapPhoto;
    const ok = await t.ctx.app.request(photo.imageUrl);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/jpeg');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    const bytes = new Uint8Array(await ok.arrayBuffer());
    expect(parseJpeg(bytes)).not.toBeNull();

    const bare = photo.imageUrl.split('?')[0]!;
    expect((await t.ctx.app.request(bare)).status).toBe(403);
    expect((await t.ctx.app.request(photo.imageUrl.replace(/sig=(.)/, (_m, ch: string) => `sig=${ch === 'Z' ? 'Y' : 'Z'}`))).status).toBe(403);
    expect((await t.ctx.app.request(bare, { headers: { cookie: t.host.cookie } })).status).toBe(200);

    t.ctx.clock.advance(26 * 3600_000);
    expect((await t.ctx.app.request(photo.imageUrl)).status).toBe(403);
    // 重新取得清單就有新的簽章
    const list = (await (await t.ctx.app.request(`${API.eventRecapPhotos(t.eventId)}${t.spectator}`)).json()) as { photos: RecapPhoto[] };
    expect((await t.ctx.app.request(list.photos[0]!.imageUrl)).status).toBe(200);
  });

  it('a signature does not work for another photo or path tricks', async () => {
    const t = await scene();
    const p1 = (await (await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }))).json()) as RecapPhoto;
    const p2 = (await (await t.post(t.auth(t.a), uploadForm({ manual: offset(6) }))).json()) as RecapPhoto;
    const q = p1.imageUrl.split('?')[1]!;
    expect((await t.ctx.app.request(`${API.recapPhotoImage(p2.id)}?${q}`)).status).toBe(403);
    expect((await t.ctx.app.request(`/api/recap/photos/..%2F..%2Fcgel.sqlite?${q}`)).status).toBe(404);
  });
});

describe('effort and recap data', () => {
  async function ridden() {
    const t = await scene();
    const start = t.ctx.clock.now();
    // A 有功率計：每秒一筆，共 70 秒，從 0 m 騎到接近終點；B 沒有功率計，在 2000 m 處停止
    const reports = Array.from({ length: 70 }, (_, i) => ({
      ts: start - 69_000 + i * 1000,
      ...offset(4400 + i * 8, 3),
      speedMps: 8,
      powerW: 250,
      source: 'karoo',
    }));
    for (const batch of [reports.slice(0, 35), reports.slice(35)]) {
      const res = await t.ctx.app.request(API.telemetry(t.eventId), json({ reports: batch }, t.auth(t.a)));
      expect(res.status).toBe(200);
    }
    await t.send(t.b, 4980, start + 1000);
    return t;
  }
  const effortOf = async (t: Awaited<ReturnType<typeof scene>>, init: RequestInit, q = '') =>
    t.ctx.app.request(API.eventRiderEffort(t.eventId) + q, init);

  it('rider sees own effort: best power, finish rank, power source', async () => {
    const t = await ridden();
    const res = await effortOf(t, { headers: t.auth(t.a) });
    expect(res.status).toBe(200);
    const e = (await res.json()) as RiderEffort;
    expect(e.riderId).toBe(t.a.data.rider.id);
    expect(e.bestPowerW).toEqual({ '60': 250, '180': null, '300': null, '1200': null });
    expect(e.powerSource).toBe('meter');
    expect(e.distanceM).toBeGreaterThan(4900);
    expect(e.finishRank).toBe(1);
    expect(e.finishedAt).not.toBeNull();
    expect(e.elevationGainM).toBeGreaterThan(0);
    const eb = (await (await effortOf(t, { headers: t.auth(t.b) })).json()) as RiderEffort;
    expect(eb.finishRank).toBe(2);
    expect(eb.powerSource).toBe('estimated');
    expect(eb.bestPowerW['60']).toBeNull();
  });

  it('spectators get 403, anonymous 401, host needs riderId; another rider’s id is ignored', async () => {
    const t = await ridden();
    expect((await effortOf(t, {}, t.spectator)).status).toBe(403);
    expect((await effortOf(t, {})).status).toBe(401);
    expect((await effortOf(t, { headers: { cookie: t.host.cookie } })).status).toBe(400);
    const h = await effortOf(t, { headers: { cookie: t.host.cookie } }, `?riderId=${t.a.data.rider.id}`);
    expect(((await h.json()) as RiderEffort).riderId).toBe(t.a.data.rider.id);
    expect((await effortOf(t, { headers: { cookie: t.host.cookie } }, '?riderId=nope')).status).toBe(404);
    const sneaky = await effortOf(t, { headers: t.auth(t.b) }, `?riderId=${t.a.data.rider.id}`);
    expect(((await sneaky.json()) as RiderEffort).riderId).toBe(t.b.data.rider.id);
  });

  it('recap data: focus and effort follow the credential', async () => {
    const t = await ridden();
    const get = async (init: RequestInit, q = '') => {
      const r = await t.ctx.app.request(API.eventRecap(t.eventId) + q, init);
      expect(r.status).toBe(200);
      return (await r.json()) as RecapData;
    };
    const own = await get({ headers: t.auth(t.a) });
    expect(own.focusRiderId).toBe(t.a.data.rider.id);
    expect(own.effort?.riderId).toBe(t.a.data.rider.id);
    expect(own.riders.map((r) => r.name).sort()).toEqual(['A', 'B']);
    expect(own.route!.length).toBeLessThanOrEqual(2000);
    expect(own.route![0]).toHaveProperty('distM');
    expect(own.frames.length).toBeGreaterThan(0);
    const framesJson = JSON.stringify(own.frames);
    expect(framesJson).not.toContain('"powerW"');
    expect(framesJson).not.toContain('"hrBpm"');
    for (const frame of own.frames) {
      expect(Object.keys(frame).sort()).toEqual(['p', 't']);
      for (const pt of frame.p) {
        expect(pt).toHaveLength(4);
        expect(pt.slice(1)).not.toContain(250);
      }
    }

    const spec = await get({}, t.spectator);
    expect(spec.focusRiderId).toBeNull();
    expect(spec.effort).toBeNull();

    const group = await get({ headers: { cookie: t.host.cookie } });
    expect(group.focusRiderId).toBeNull();
    expect(group.effort).toBeNull();
    const forB = await get({ headers: { cookie: t.host.cookie } }, `?riderId=${t.b.data.rider.id}`);
    expect(forB.focusRiderId).toBe(t.b.data.rider.id);
    expect(forB.effort?.riderId).toBe(t.b.data.rider.id);
    // 觀戰者帶 riderId 也沒用
    const trick = await get({}, `${t.spectator}&riderId=${t.a.data.rider.id}`);
    expect(trick.effort).toBeNull();

    expect((await t.ctx.app.request(API.eventRecap(t.eventId))).status).toBe(401);
    expect((await t.ctx.app.request(API.eventRecap('nope') + t.spectator)).status).toBe(404);
  });

  it('recap data includes photos with signed URLs, ordered along the route', async () => {
    const t = await scene();
    await t.post(t.auth(t.a), uploadForm({ gps: offset(3000, 3) }));
    await t.post(t.auth(t.a), uploadForm({ gps: offset(500, 3) }));
    const data = (await (await t.ctx.app.request(API.eventRecap(t.eventId) + t.spectator)).json()) as RecapData;
    expect(data.photos.map((p) => Math.round(p.routeDistM! / 100))).toEqual([5, 30]);
    expect((await t.ctx.app.request(data.photos[0]!.imageUrl)).status).toBe(200);
  });

  it('recap data returns marker boards when the event route defines markers', async () => {
    const t = await ridden();
    t.ctx.clock.advance(6000);
    await t.send(t.b, 4980, t.ctx.clock.now());
    const ev = t.ctx.services.events.get(t.eventId)!;
    const route = t.ctx.services.routes.getRoute(ev.routeId!)!;
    route.markers = [
      { id: 'mk-kom', kind: 'kom', name: '終點坡頂', ...offset(4950, 0) },
      { id: 'mk-off', kind: 'sprint', name: '太遠不算', ...offset(2500, 300) },
    ];
    const res = await t.ctx.app.request(API.eventRecap(t.eventId) + t.spectator);
    expect(res.status).toBe(200);
    const body = (await res.json()) as RecapData & { markers?: { markerId: string; name: string; entries: { riderId: string }[] }[] };
    expect(body.markers).toHaveLength(1);
    expect(body.markers![0]!.markerId).toBe('mk-kom');
    expect(body.markers![0]!.name).toBe('終點坡頂');
    expect(body.markers![0]!.entries.map((e) => e.riderId)).toEqual([t.a.data.rider.id, t.b.data.rider.id]);
  });
});

describe('cleanup', () => {
  it('deleting the event removes samples, photo rows and the photo files', async () => {
    const t = await scene();
    await t.send(t.a, 100, t.ctx.clock.now());
    await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }));
    await t.post({ cookie: t.host.cookie }, uploadForm({ manual: offset(6) }));
    expect(photoFiles(t.dataDir, t.eventId)).toHaveLength(2);
    t.ctx.services.recap.flush();
    const del = await t.ctx.app.request(API.event(t.eventId), { method: 'DELETE', headers: { cookie: t.host.cookie } });
    expect(del.status).toBe(204);
    expect(fs.existsSync(path.join(t.dataDir, 'recap', 'photos', t.eventId))).toBe(false);
    expect(t.ctx.services.recap.store.listPhotos(t.eventId)).toEqual([]);
    expect(t.ctx.services.recap.store.loadSamples(t.eventId, t.a.data.rider.id)).toEqual([]);
  });

  it('prune removes expired photos together with their files', async () => {
    const t = await scene();
    const photo = (await (await t.post(t.auth(t.a), uploadForm({ manual: offset(5) }))).json()) as RecapPhoto;
    t.ctx.services.recap.prune(t.ctx.clock.now() + 29 * 24 * 3600_000);
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([`${photo.id}.jpg`]);
    t.ctx.services.recap.prune(t.ctx.clock.now() + 31 * 24 * 3600_000);
    expect(photoFiles(t.dataDir, t.eventId)).toEqual([]);
    expect(t.ctx.services.recap.store.getPhoto(photo.id)).toBeNull();
  });
});

export type { TestApp };
