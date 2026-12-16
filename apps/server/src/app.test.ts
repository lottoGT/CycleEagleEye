import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { API, type JoinEventResponse, type RoomSnapshot, type TelemetryReport, type UploadRecapPhotoMeta } from '@cgel/shared';
import { createApp } from './app.js';
import { hostWithEvent, joinRider, json, offset, setup } from './testing.js';

describe('server app', () => {
  it('answers the health check', async () => {
    const res = await createApp().request(API.health);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it('returns a JSON error for unknown API paths', async () => {
    const res = await createApp().request('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });
});

describe('HTTP gzip compression', () => {
  it('compresses large JSON snapshots with gzip when Accept-Encoding: gzip is sent, and gunzips cleanly', async () => {
    const ctx = setup();
    const host = await hostWithEvent(ctx);
    ctx.clock.set(host.event.startsAt + 60_000);

    // Join 10 riders (first with shareMetrics: false) so snapshot JSON > 1024 bytes
    const riders: JoinEventResponse[] = [];
    for (let i = 0; i < 10; i++) {
      const joined = (
        await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, {
          name: `車手${String(i + 1).padStart(2, '0')}`,
          shareMetrics: i !== 0,
        })
      ).data;
      riders.push(joined);
      const rep: TelemetryReport = {
        ts: ctx.clock.now(),
        ...offset(200 + i * 50, 5),
        speedMps: 8.5,
        hrBpm: 155,
        powerW: 240,
        cadenceRpm: 90,
        source: 'karoo',
      };
      await ctx.app.request(
        API.telemetry(host.event.id),
        json({ reports: [rep] }, { authorization: `Bearer ${joined.riderToken}` }),
      );
    }

    const url = `${API.snapshot(host.event.id)}?t=${host.links.spectatorToken}`;

    // Without Accept-Encoding: plain JSON
    const plainRes = await ctx.app.request(url);
    expect(plainRes.status).toBe(200);
    expect(plainRes.headers.get('content-encoding')).toBeNull();
    const plainText = await plainRes.text();
    const plainSnap = JSON.parse(plainText) as RoomSnapshot;
    expect(Buffer.byteLength(plainText, 'utf8')).toBeGreaterThan(1024);

    // With Accept-Encoding: gzip
    const gzipRes = await ctx.app.request(url, { headers: { 'accept-encoding': 'gzip' } });
    expect(gzipRes.status).toBe(200);
    expect(gzipRes.headers.get('content-encoding')).toBe('gzip');
    expect(gzipRes.headers.get('vary')?.toLowerCase()).toContain('accept-encoding');

    const compressedBuf = Buffer.from(await gzipRes.arrayBuffer());
    expect(compressedBuf.byteLength).toBeLessThan(Buffer.byteLength(plainText, 'utf8') * 0.5);

    const decoded = JSON.parse(zlib.gunzipSync(compressedBuf).toString('utf8')) as RoomSnapshot;
    expect(decoded).toEqual(plainSnap);
    // Privacy check on gunzipped snapshot: rider 0 has shareMetrics: false
    const privateState = decoded.states.find((s) => s.riderId === riders[0]!.rider.id)!;
    expect(privateState).toMatchObject({ hrBpm: null, powerW: null, wPerKg: null, cadenceRpm: null });
  });

  it('skips gzip for small JSON responses below threshold and for Range requests', async () => {
    const ctx = setup();
    const host = await hostWithEvent(ctx);
    ctx.clock.set(host.event.startsAt + 60_000);

    // Small JSON (< 1024 B)
    const healthRes = await ctx.app.request(API.health, { headers: { 'accept-encoding': 'gzip' } });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('content-encoding')).toBeNull();
    expect(await healthRes.json()).toMatchObject({ ok: true });

    // Range request header bypasses compression even on a large JSON response
    for (let i = 0; i < 6; i++) {
      await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: `R${i}` });
    }
    const rangeRes = await ctx.app.request(`${API.snapshot(host.event.id)}?t=${host.links.spectatorToken}`, {
      headers: { 'accept-encoding': 'gzip', range: 'bytes=0-500' },
    });
    expect(rangeRes.status).toBe(200);
    expect(rangeRes.headers.get('content-encoding')).toBeNull();
  });

  it('does not compress non-JSON binary responses such as JPEG images', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-app-gzip-'));
    try {
      const ctx = setup({ recap: { dataDir } });
      const host = await hostWithEvent(ctx);
      ctx.clock.set(host.event.startsAt + 60_000);
      const rider = (await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'PhotoRider' })).data;

      // Valid minimal JPEG (> 2 KB)
      const seg = (marker: number, payload: number[]) => [
        0xff,
        marker,
        (payload.length + 2) >> 8,
        (payload.length + 2) & 0xff,
        ...payload,
      ];
      const header = [
        0xff,
        0xd8,
        ...seg(0xe0, [...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
        ...seg(0xc0, [8, 0, 64, 0, 64, 1, 1, 0x11, 0]),
        ...seg(0xda, [1, 1, 0, 0, 63, 0]),
      ];
      const jpegBytes = new Uint8Array(header.length + 2048 + 2);
      jpegBytes.set(header, 0);
      jpegBytes.set([0xff, 0xd9], header.length + 2048);

      const meta: UploadRecapPhotoMeta = { takenAt: null, gps: null, manual: offset(100, 0), caption: null };
      const form = new FormData();
      form.set('image', new File([jpegBytes], 'p.jpg', { type: 'image/jpeg' }));
      form.set('meta', JSON.stringify(meta));
      const uploadRes = await ctx.app.request(API.eventRecapPhotos(host.event.id), {
        method: 'POST',
        headers: { authorization: `Bearer ${rider.riderToken}` },
        body: form,
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as { imageUrl: string };

      const imgRes = await ctx.app.request(uploaded.imageUrl, {
        headers: { cookie: host.cookie, 'accept-encoding': 'gzip' },
      });
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get('content-type')).toBe('image/jpeg');
      expect(imgRes.headers.get('content-encoding')).toBeNull();
      expect((await imgRes.arrayBuffer()).byteLength).toBeGreaterThan(2000);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
