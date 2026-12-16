import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API,
  EXTERNAL_LINK_TTL_AFTER_END_MS,
  RECAP_RENDER_TOKEN_PARAM,
  WS_PATH,
  type EventLinks,
  type JoinEventResponse,
  type RecapPhoto,
  type RecapVideoJob,
  type ReopenLinksResponse,
  type RideEvent,
} from '@cgel/shared';
import { openDb } from '../db.js';
import { staticRoutes } from '../room/routeProvider.js';
import { startServer, type RunningServer } from '../server.js';
import { eastboundRoute, eventBody, hostWithEvent, joinRider, json, makeClock, offset, PASSCODE, setup } from '../testing.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0xff, 0xd9,
]);

function makePhotoForm(): FormData {
  const form = new FormData();
  form.set('image', new File([TINY_JPEG], 'p.jpg', { type: 'image/jpeg' }));
  form.set('meta', JSON.stringify({ takenAt: null, gps: offset(1000, 3), manual: null, caption: '風景' }));
  return form;
}

describe('external link expiry (7 days after end) and reopen', () => {
  it('returns 410 link_expired across REST, signed photo/video URLs after TTL; host and rt unaffected; reopen restores access', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-expiry-'));
    tmpDirs.push(dataDir);
    const ctx = setup({
      recap: { dataDir },
      video: { autoRun: true },
    });
    const { cookie, event, links } = await hostWithEvent(ctx);
    ctx.clock.set(event.startsAt + 60_000);

    const rider = (await joinRider(ctx.app, event.id, links.riderInviteToken, { name: 'A' })).data;
    const riderHeaders = { authorization: `Bearer ${rider.riderToken}` };
    const hostHeaders = { cookie };
    const specQ = `?t=${links.spectatorToken}`;

    // 上傳照片（活動進行中）
    const photoRes = await ctx.app.request(API.eventRecapPhotos(event.id), {
      method: 'POST',
      headers: riderHeaders,
      body: makePhotoForm(),
    });
    expect(photoRes.status).toBe(201);
    const photo = (await photoRes.json()) as RecapPhoto;

    // 活動結束後有一部已完成的影片（直接放一筆完成的工作與檔案；實際渲染由 video 的測試涵蓋，這裡只測連結過期）
    ctx.clock.set(event.endsAt + 60_000);
    const videoId = randomUUID();
    const videoFile = path.join(dataDir, 'recap', 'videos', `${videoId}.mp4`);
    fs.mkdirSync(path.dirname(videoFile), { recursive: true });
    fs.writeFileSync(videoFile, 'FAKE-MP4');
    ctx.services.video.store.insert({
      id: videoId,
      eventId: event.id,
      riderId: null,
      template: 'map3d',
      photosKey: 'map3d:auto',
      status: 'queued',
      progress: null,
      error: null,
      createdAt: ctx.clock.now(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
    });
    ctx.services.video.store.markDone(videoId, ctx.clock.now(), 1000, 8, videoFile);
    const createdJob = { id: videoId };
    const doneJob = (await (
      await ctx.app.request(API.eventRecapVideo(event.id, createdJob.id), { headers: hostHeaders })
    ).json()) as RecapVideoJob;
    expect(doneJob.status).toBe('done');
    expect(doneJob.downloadUrl).toBeTruthy();

    // 檢查 GET links 回傳預設 externalLinksExpireAt = endsAt + 7d
    const linksInfo = (await (
      await ctx.app.request(API.eventLinks(event.id), { headers: hostHeaders })
    ).json()) as EventLinks & { externalLinksExpireAt: number };
    expect(linksInfo.externalLinksExpireAt).toBe(event.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS);

    // 尚未過期（到期前 1 秒）：車手與觀戰者皆可存取
    ctx.clock.set(event.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS - 1000);
    expect((await ctx.app.request(API.eventByToken(links.riderInviteToken))).status).toBe(200);
    expect((await ctx.app.request(API.eventByToken(links.spectatorToken))).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(event.id), { headers: riderHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(event.id) + specQ)).status).toBe(200);
    expect((await ctx.app.request(API.eventRecap(event.id), { headers: riderHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventRecap(event.id) + specQ)).status).toBe(200);
    expect((await ctx.app.request(API.eventReplay(event.id) + specQ)).status).toBe(200);
    expect((await ctx.app.request(API.eventChat(event.id) + specQ)).status).toBe(200);
    // 重新拿最新的簽章照片與影片網址（在有效期限內）
    const freshPhoto = ((await (await ctx.app.request(API.eventRecapPhotos(event.id) + specQ)).json()) as { photos: RecapPhoto[] }).photos[0]!;
    const freshVideo = (await (await ctx.app.request(API.eventRecapVideo(event.id, createdJob.id), { headers: hostHeaders })).json()) as RecapVideoJob;
    expect((await ctx.app.request(freshPhoto.imageUrl)).status).toBe(200);
    expect((await ctx.app.request(freshVideo.downloadUrl!)).status).toBe(200);

    // 過期（到達 endsAt + 7d）：對外憑證一律回 410 link_expired
    ctx.clock.set(event.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS);
    const expect410 = async (res: Response) => {
      expect(res.status).toBe(410);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toMatchObject({ error: { code: 'link_expired' } });
    };

    await expect410(await ctx.app.request(API.eventByToken(links.riderInviteToken)));
    await expect410(await ctx.app.request(API.eventByToken(links.spectatorToken)));
    await expect410(await ctx.app.request(API.joinEvent(event.id), json({ inviteToken: links.riderInviteToken, name: 'B', acceptedRules: true })));
    await expect410(await ctx.app.request(API.pairDevice, json({ pairingCode: rider.pairingCode })));
    await expect410(await ctx.app.request(API.riderMe(event.id), json({ name: 'A2' }, riderHeaders, 'PATCH')));
    await expect410(await ctx.app.request(API.riderMe(event.id), { method: 'DELETE', headers: riderHeaders }));
    await expect410(await ctx.app.request(API.riderTracker(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.telemetry(event.id), json({ reports: [{ ts: ctx.clock.now(), ...offset(0), source: 'phone' }] }, riderHeaders)));
    await expect410(await ctx.app.request(API.snapshot(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.snapshot(event.id) + specQ));
    await expect410(await ctx.app.request(API.eventReplay(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventReplay(event.id) + specQ));
    await expect410(await ctx.app.request(API.eventRoute(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventRoute(event.id) + specQ));
    await expect410(await ctx.app.request(API.eventChat(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventChat(event.id) + specQ));
    await expect410(await ctx.app.request(API.eventRecap(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventRecap(event.id) + specQ));
    await expect410(await ctx.app.request(API.eventRecapPhotos(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventRecapPhotos(event.id) + specQ));
    await expect410(await ctx.app.request(API.eventRiderEffort(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventRecapVideos(event.id), { headers: riderHeaders }));
    await expect410(await ctx.app.request(API.eventRecapVideos(event.id) + specQ));
    await expect410(await ctx.app.request(freshPhoto.imageUrl));
    await expect410(await ctx.app.request(freshVideo.downloadUrl!));
    // 超過簽章 24h 後，只要簽章 HMAC 合法且活動連結已過期，仍回 410；竄改簽章仍回 404/403
    expect((await ctx.app.request(doneJob.downloadUrl!)).status).toBe(410);
    expect((await ctx.app.request(API.recapVideoFile(createdJob.id) + '?exp=1&sig=bad')).status).toBe(404);
    expect((await ctx.app.request(API.recapPhotoImage(photo.id) + '?exp=1&sig=bad')).status).toBe(403);

    // 主辦人 cookie 不受影響
    expect((await ctx.app.request(API.event(event.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(event.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventReplay(event.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventRecap(event.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventRecapPhotos(event.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventRecapVideos(event.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.recapPhotoImage(photo.id), { headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.recapVideoFile(createdJob.id), { headers: hostHeaders })).status).toBe(200);

    // 影片產生器的 render token (rt) 不受過期影響（含回顧資料、照片列表與附帶 rt 的照片檔）
    const rt = ctx.services.video.issueRenderToken({ eventId: event.id, riderId: null });
    const rtRecap = await ctx.app.request(`${API.eventRecap(event.id)}?${RECAP_RENDER_TOKEN_PARAM}=${encodeURIComponent(rt)}`);
    expect(rtRecap.status).toBe(200);
    const rtData = (await rtRecap.json()) as { photos: RecapPhoto[] };
    expect(rtData.photos).toHaveLength(1);
    expect((await ctx.app.request(rtData.photos[0]!.imageUrl)).status).toBe(200);

    // 非主辦人不能重新開放
    expect((await ctx.app.request(API.eventReopenLinks(event.id), { method: 'POST' })).status).toBe(401);
    expect((await ctx.app.request(API.eventReopenLinks(event.id), { method: 'POST', headers: riderHeaders })).status).toBe(401);

    // 主辦人重新開放 7 天：回 ReopenLinksResponse，原本的車手與觀戰連結恢復正常
    const reopenNow = ctx.clock.now() + 60_000;
    ctx.clock.set(reopenNow);
    const reopenRes = await ctx.app.request(API.eventReopenLinks(event.id), { method: 'POST', headers: hostHeaders });
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as ReopenLinksResponse;
    expect(reopened.externalLinksExpireAt).toBe(reopenNow + EXTERNAL_LINK_TTL_AFTER_END_MS);

    expect((await ctx.app.request(API.eventByToken(links.riderInviteToken))).status).toBe(200);
    expect((await ctx.app.request(API.eventByToken(links.spectatorToken))).status).toBe(200);
    expect((await ctx.app.request(API.snapshot(event.id), { headers: riderHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventRecap(event.id) + specQ)).status).toBe(200);
    expect((await ctx.app.request(freshPhoto.imageUrl)).status).toBe(200);
    expect((await ctx.app.request(freshVideo.downloadUrl!)).status).toBe(200);
  });

  it('PATCHing endsAt to 8 days ago expires links immediately until reopened', async () => {
    const ctx = setup();
    const { cookie, event, links } = await hostWithEvent(ctx);
    const hostHeaders = { cookie };
    // 把 startsAt 與 endsAt 改到 8 天前
    const eightDaysAgo = ctx.clock.now() - 8 * 24 * 60 * 60_000;
    const patch = await ctx.app.request(
      API.event(event.id),
      json({ startsAt: eightDaysAgo - 3600_000, endsAt: eightDaysAgo }, hostHeaders, 'PATCH'),
    );
    expect(patch.status).toBe(200);
    expect((await ctx.app.request(API.eventByToken(links.spectatorToken))).status).toBe(410);
    expect((await ctx.app.request(API.eventByToken(links.riderInviteToken))).status).toBe(410);

    // 重新開放後立即恢復
    expect((await ctx.app.request(API.eventReopenLinks(event.id), { method: 'POST', headers: hostHeaders })).status).toBe(200);
    expect((await ctx.app.request(API.eventByToken(links.spectatorToken))).status).toBe(200);
  });
});

describe('external link expiry over WebSocket', () => {
  let running: RunningServer | null = null;
  afterEach(async () => {
    await running?.close();
    running = null;
  });

  function openAndHello(wsUrl: string, hello: Record<string, unknown>) {
    return new Promise<{ msg: Record<string, unknown>; closeCode: number | null }>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      let firstMsg: Record<string, unknown> | null = null;
      let resolved = false;
      const done = (closeCode: number | null) => {
        if (resolved) return;
        resolved = true;
        resolve({ msg: firstMsg ?? {}, closeCode });
      };
      ws.once('error', reject);
      ws.once('open', () => ws.send(JSON.stringify(hello)));
      ws.once('message', (data) => {
        firstMsg = JSON.parse(String(data)) as Record<string, unknown>;
        if (firstMsg.type === 'snapshot') {
          ws.close();
          done(1000);
        }
      });
      ws.once('close', (code) => done(code));
    });
  }

  it('rejects expired rider & spectator WS with link_expired while host WS stays allowed, and recovers after reopen', async () => {
    const clock = makeClock();
    running = await startServer({
      port: 0,
      hostname: '127.0.0.1',
      serviceOptions: {
        db: openDb(':memory:'),
        clock: clock.now,
        routes: staticRoutes([eastboundRoute()]),
        adminPasscode: PASSCODE,
        minBroadcastIntervalMs: 10,
      },
    });
    const base = running.url;
    const wsUrl = `ws://127.0.0.1:${running.port}${WS_PATH}`;
    const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    const login = await post(API.login, { passcode: PASSCODE });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const hostToken = cookie.slice('cgel_host='.length);
    const event = (await (await post(API.events, eventBody(), { cookie })).json()) as RideEvent;
    const links = (await (await fetch(base + API.eventLinks(event.id), { headers: { cookie } })).json()) as EventLinks;
    clock.set(event.startsAt + 60_000);
    const rider = (await (
      await post(API.joinEvent(event.id), { inviteToken: links.riderInviteToken, name: 'A', acceptedRules: true })
    ).json()) as JoinEventResponse;

    // 過期後
    clock.set(event.endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS + 1000);

    const specRes = await openAndHello(wsUrl, {
      type: 'hello',
      role: 'spectator',
      eventId: event.id,
      token: links.spectatorToken,
    });
    expect(specRes.msg).toMatchObject({ type: 'error', code: 'link_expired' });
    expect(specRes.closeCode).toBe(4410);

    const riderRes = await openAndHello(wsUrl, {
      type: 'hello',
      role: 'rider',
      eventId: event.id,
      token: rider.riderToken,
    });
    expect(riderRes.msg).toMatchObject({ type: 'error', code: 'link_expired' });
    expect(riderRes.closeCode).toBe(4410);

    // 主辦人不受影響
    const hostRes = await openAndHello(wsUrl, {
      type: 'hello',
      role: 'host',
      eventId: event.id,
      token: hostToken,
    });
    expect(hostRes.msg).toMatchObject({ type: 'snapshot' });

    // 重新開放後觀戰者與車手皆恢復
    expect((await fetch(base + API.eventReopenLinks(event.id), { method: 'POST', headers: { cookie } })).status).toBe(200);
    const specAfter = await openAndHello(wsUrl, {
      type: 'hello',
      role: 'spectator',
      eventId: event.id,
      token: links.spectatorToken,
    });
    expect(specAfter.msg).toMatchObject({ type: 'snapshot' });
    const riderAfter = await openAndHello(wsUrl, {
      type: 'hello',
      role: 'rider',
      eventId: event.id,
      token: rider.riderToken,
    });
    expect(riderAfter.msg).toMatchObject({ type: 'snapshot' });
  });
});
