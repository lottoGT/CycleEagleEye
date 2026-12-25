/** 影片工具還沒好時，影片 API 與佇列的行為（用假的工具套件與假渲染器） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { API, VideoToolsStatusResponse, type RecapVideoJob } from '@cgel/shared';
import { encodeEle, encodePng } from '../recap/scene/testing.js';
import { hostWithEvent, json, setup } from '../testing.js';
import type { Map3dRenderer, Map3dRequest } from '../recap/video/types.js';
import { VideoError } from '../recap/video/types.js';
import { fakeSpec, fakeTgz, respondWith } from './testFixtures.js';

const tmp: string[] = [];
const FLAT = encodePng(256, 256, () => encodeEle(100));
afterAll(() => {
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

async function scene() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-gate-'));
  tmp.push(root);
  const tgz = fakeTgz();
  const net = { online: false };
  const calls: Map3dRequest[] = [];
  const hooks = { beforeFinish: (): void => {} };
  const map3d: Map3dRenderer = {
    async render(req) {
      calls.push(req);
      hooks.beforeFinish();
      fs.writeFileSync(req.outFile, 'FAKE');
      return { durationMs: 1000 };
    },
  };
  const ctx = setup({
    recap: {
      dataDir: path.join(root, 'data'),
      mapFetcher: { chunks: async () => ({ chunks: [], total: 1, failed: 0, error: null }) },
      terrainFetch: async () => new Response(new Uint8Array(FLAT), { status: 200 }),
      osmFetcher: {
        nearFeatures: async () => ({ items: [], ok: true, error: null }),
        farFeatures: async () => ({ items: [], ok: true, error: null }),
        coastlines: async () => ({ lines: [], ok: true, error: null }),
        huananRoad: async () => ({ lines: [], ok: true, error: null }),
      },
    },
    mapData: { fetchImpl: async () => new Response(JSON.stringify({ elements: [] }), { status: 200 }) },
    video: { map3d, autoRun: true },
    videoTools: {
      dir: path.join(root, 'video-tools'),
      isRequired: () => true,
      spec: fakeSpec(tgz),
      platformSupported: true,
      log: () => {},
      fetchImpl: async () => (net.online ? respondWith(tgz) : Promise.reject(new TypeError('fetch failed'))),
    },
  });
  Object.assign(ctx.services.mapData, { roadsOnly: async () => ({ roads: [], areas: [], sources: [] }) });
  const host = await hostWithEvent(ctx);
  ctx.clock.set(host.event.endsAt + 60_000);
  const cookie = { cookie: host.cookie };
  const create = () => ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d', riderId: null }, cookie));
  return { ctx, cookie, create, net, calls, hooks, tools: ctx.services.videoTools, video: ctx.services.video, root };
}

const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error;

describe('影片工具閘門', () => {
  it('狀態與重試只給主辦人', async () => {
    const s = await scene();
    expect((await s.ctx.app.request(API.videoTools)).status).toBe(401);
    expect((await s.ctx.app.request(API.videoToolsRetry, { method: 'POST' })).status).toBe(401);
    const res = await s.ctx.app.request(API.videoTools, { headers: s.cookie });
    expect(VideoToolsStatusResponse.parse(await res.json())).toMatchObject({ required: true });
    s.ctx.services.dispose();
  });

  it('工具沒好：建立影片回 503 與清楚原因，不建立工作；重試成功後就能建立', async () => {
    const s = await scene();
    s.tools.ensure();
    await s.tools.whenIdle();
    const res = await s.create();
    expect(res.status).toBe(503);
    const err = await errorOf(res);
    expect(err.code).toBe('video_tools_not_ready');
    expect(err.message).toMatch(/影片工具下載失敗/);
    expect(s.calls).toEqual([]);

    s.net.online = true;
    const retry = await s.ctx.app.request(API.videoToolsRetry, { method: 'POST', headers: s.cookie });
    expect(retry.status).toBe(200);
    await s.tools.whenIdle();
    expect((await s.create()).status).toBe(201);
    await s.video.whenIdle();
    expect(s.calls).toHaveLength(1);
    s.ctx.services.dispose();
  });

  it('排隊中的工作等工具就緒才開始，不會失敗', async () => {
    const s = await scene();
    s.net.online = true;
    s.tools.ensure();
    await s.tools.whenIdle();
    s.video.enabled = true;
    // 先讓工具壞掉再放一個排隊中的工作（等同重啟後工具不在、佇列裡還有工作）
    fs.rmSync(path.join(s.root, 'video-tools'), { recursive: true });
    s.net.online = false;
    s.video.store.insert({
      id: 'q1', eventId: s.video['deps'].events.list()[0]!.id, riderId: null, template: 'map3d', photosKey: 'k',
      status: 'queued', progress: null, error: null, createdAt: 1, startedAt: null, finishedAt: null,
      durationMs: null, sizeBytes: null,
    });
    s.video.kick();
    await s.tools.whenIdle();
    expect(s.video.store.get('q1')!.status).toBe('queued');
    s.net.online = true;
    s.tools.retry();
    await s.tools.whenIdle();
    await s.video.whenIdle();
    expect(s.video.store.get('q1')!.status).toBe('done');
    s.ctx.services.dispose();
  });

  it('渲染中途工具壞掉：回到排隊，修好後重做，不標永久失敗', async () => {
    const s = await scene();
    s.net.online = true;
    s.tools.ensure();
    await s.tools.whenIdle();
    let first = true;
    s.hooks.beforeFinish = () => {
      if (!first) return;
      first = false;
      s.net.online = false;
      fs.rmSync(path.join(s.root, 'video-tools'), { recursive: true });
      throw new VideoError('影片合成失敗');
    };
    const job = (await (await s.create()).json()) as RecapVideoJob;
    await s.video.whenIdle();
    await s.tools.whenIdle();
    expect(s.video.store.get(job.id)!.status).toBe('queued');
    s.net.online = true;
    s.tools.retry();
    await s.tools.whenIdle();
    await s.video.whenIdle();
    expect(s.video.store.get(job.id)!.status).toBe('done');
    s.ctx.services.dispose();
  });
});
