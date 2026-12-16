import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { API, type RecapVideoJob } from '@cgel/shared';
import { hostWithEvent, joinRider, json, setup } from '../../testing.js';
import { encodeEle, encodePng } from '../scene/testing.js';
import {
  buildVideoDestination,
  moveFileCrossDevice,
  sanitizePathSegment,
} from './service.js';
import type {
  Map3dRenderer,
  Map3dRequest,
  PaintedBaseRequest,
  PaintedPersonalRequest,
  PaintedRenderer,
  PaintedTimelineSummary,
} from './types.js';

const FLAT_TERRAIN_PNG = encodePng(256, 256, () => encodeEle(100));
const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

afterAll(() => {
  for (const d of tmpDirs) {
    try {
      fs.chmodSync(d, 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(d, { recursive: true, force: true });
  }
});

class StubMap3dRenderer implements Map3dRenderer {
  async render(req: Map3dRequest) {
    fs.writeFileSync(req.outFile, `MAP3D-${req.jobId}`);
    return { durationMs: 50_000 };
  }
}

const TIMELINE: PaintedTimelineSummary = {
  fps: 30,
  totalDurationMs: 60_000,
  totalFrames: 1800,
  finishEndMs: 45_000,
  finishEndFrame: 1350,
  distToVideoMsSamples: [{ distM: 0, videoMs: 5000 }],
};

class StubPaintedRenderer implements PaintedRenderer {
  personalCalls: PaintedPersonalRequest[] = [];
  async renderBase(req: PaintedBaseRequest) {
    fs.writeFileSync(req.outFile, `CUTE-BASE-${req.jobId}`);
    return { durationMs: 60_000, timeline: TIMELINE };
  }
  async renderPersonal(req: PaintedPersonalRequest) {
    this.personalCalls.push(req);
    fs.writeFileSync(req.outFile, `CUTE-PERSONAL-${req.jobId}`);
    return { durationMs: 62_000 };
  }
}

const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0xff, 0xd9,
]);

function makeHarness() {
  const dataDir = makeTmp('cgel-vs-data-');
  const volumesDir = makeTmp('cgel-vs-vols-');
  const painted = new StubPaintedRenderer();
  const ctx = setup({
    recap: {
      dataDir,
      terrainFetch: async () => new Response(new Uint8Array(FLAT_TERRAIN_PNG), { status: 200 }),
      osmFetcher: {
        nearFeatures: async () => ({ items: [], ok: true, error: null }),
        farFeatures: async () => ({ items: [], ok: true, error: null }),
        coastlines: async () => ({ lines: [], ok: true, error: null }),
        huananRoad: async () => ({ lines: [], ok: true, error: null }),
      },
    },
    hostSettings: { volumesDir },
    mapData: {
      fetchImpl: async () =>
        new Response(JSON.stringify({ elements: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
    video: { map3d: new StubMap3dRenderer(), painted, autoRun: true },
  });
  // 路名查詢會多打幾輪（每個 Overpass 請求節流 1.5 s）；這個檔案不測路名，直接給空的
  Object.assign(ctx.services.mapData, { roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }) });
  return { ctx, dataDir, volumesDir, painted };
}

describe('video storage path, naming, migration and errors', () => {
  it('sanitizes illegal characters and appends numeric suffix on duplicate filenames', () => {
    const root = makeTmp('cgel-vs-name-');
    expect(sanitizePathSegment('陽明山 / 巴拉卡:測試*?', '活動')).toBe('陽明山 巴拉卡 測試');
    expect(sanitizePathSegment('..', '活動')).toBe('活動');

    const startsAt = Date.UTC(2026, 10, 15, 0, 0, 0);
    const first = buildVideoDestination(root, { title: '陽明山/晨騎:1', startsAt }, null, 'cute');
    expect(first.mp4Path).toBe(path.join(root, '2026-11-15 陽明山 晨騎 1', '公版-手繪風.mp4'));
    expect(first.timelinePath).toBe(path.join(root, '2026-11-15 陽明山 晨騎 1', '公版-手繪風.timeline.json'));

    fs.mkdirSync(first.eventDir, { recursive: true });
    fs.writeFileSync(first.mp4Path, 'existing');
    const second = buildVideoDestination(root, { title: '陽明山/晨騎:1', startsAt }, null, 'cute');
    expect(second.mp4Path).toBe(path.join(root, '2026-11-15 陽明山 晨騎 1', '公版-手繪風-2.mp4'));
    expect(second.timelinePath).toBe(path.join(root, '2026-11-15 陽明山 晨騎 1', '公版-手繪風-2.timeline.json'));
  });

  it('names 3D map videos 公版-3D地圖 and 個人版-<名字>-3D地圖; legacy realistic keeps 衛星空拍', () => {
    const root = makeTmp('cgel-vs-name3d-');
    const startsAt = Date.UTC(2026, 10, 27, 0, 0, 0);
    const ev = { title: '週五夜騎', startsAt };
    expect(buildVideoDestination(root, ev, null, 'map3d').mp4Path).toBe(path.join(root, '2026-11-27 週五夜騎', '公版-3D地圖.mp4'));
    expect(buildVideoDestination(root, ev, '阿明/01', 'map3d').mp4Path).toBe(path.join(root, '2026-11-27 週五夜騎', '個人版-阿明 01-3D地圖.mp4'));
    expect(buildVideoDestination(root, ev, '阿明', 'cute').mp4Path).toBe(path.join(root, '2026-11-27 週五夜騎', '照片版-阿明-手繪風.mp4'));
    expect(buildVideoDestination(root, ev, null, 'realistic').mp4Path).toBe(path.join(root, '2026-11-27 週五夜騎', '公版-衛星空拍.mp4'));
  });

  it('writes new videos + timeline to configured directory, keeps legacy and previous-location videos downloadable', async () => {
    const { ctx, dataDir, painted } = makeHarness();
    const customDirA = makeTmp('cgel-vs-destA-');
    const customDirB = makeTmp('cgel-vs-destB-');

    const host = await hostWithEvent(ctx, { title: '西進武嶺/測試' });
    const rider = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: '阿明:01' });
    const cookie = { cookie: host.cookie };
    const riderAuth = { authorization: `Bearer ${rider.data.riderToken}` };

    // 活動進行中先傳一張照片給個人照片版使用
    ctx.clock.set(host.event.startsAt + 60_000);
    const form = new FormData();
    form.set('image', new File([TINY_JPEG], 'p.jpg', { type: 'image/jpeg' }));
    form.set('meta', JSON.stringify({ takenAt: null, gps: { lat: 25.03, lng: 121.57 }, manual: null, caption: '山景' }));
    expect((await ctx.app.request(API.eventRecapPhotos(host.event.id), { method: 'POST', headers: riderAuth, body: form })).status).toBe(201);

    ctx.clock.set(host.event.endsAt + 60_000);

    // 1. 插入一筆沒有 file_path 的舊工作（存在原本 DATA_DIR/recap/videos/<id>.mp4）
    const legacyId = '11111111-1111-4111-8111-111111111111';
    const legacyFile = path.join(dataDir, 'recap', 'videos', `${legacyId}.mp4`);
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, 'LEGACY-MP4');
    ctx.services.video.store.insert({
      id: legacyId,
      eventId: host.event.id,
      riderId: null,
      template: 'realistic',
      photosKey: 'legacy-key',
      status: 'done',
      progress: 1,
      error: null,
      createdAt: ctx.clock.now() - 1000,
      startedAt: ctx.clock.now() - 900,
      finishedAt: ctx.clock.now() - 800,
      durationMs: 7000,
      sizeBytes: 10,
    });
    // 舊工作沒有 file_path，仍可照原路徑下載
    const legacyRes = await ctx.app.request(API.recapVideoFile(legacyId), { headers: cookie });
    expect(legacyRes.status).toBe(200);
    expect(await legacyRes.text()).toBe('LEGACY-MP4');

    // 2. 設定存放位置到 customDirA，產生手繪風公版
    expect(
      (await ctx.app.request(API.hostSettings, json({ recapVideoDir: customDirA }, cookie, 'PATCH'))).status,
    ).toBe(200);
    const baseCreate = await ctx.app.request(
      API.eventRecapVideos(host.event.id),
      json({ template: 'cute', riderId: null }, cookie),
    );
    expect(baseCreate.status).toBe(201);
    const baseJob = (await baseCreate.json()) as RecapVideoJob;
    await ctx.services.video.whenIdle();

    const expectedBase = path.join(customDirA, '2026-11-15 西進武嶺 測試', '公版-手繪風.mp4');
    const expectedBaseTimeline = path.join(customDirA, '2026-11-15 西進武嶺 測試', '公版-手繪風.timeline.json');
    expect(ctx.services.video.videoPath(baseJob.id)).toBe(expectedBase);
    expect(ctx.services.video.timelinePath(baseJob.id)).toBe(expectedBaseTimeline);
    expect(fs.existsSync(expectedBase)).toBe(true);
    expect(fs.existsSync(expectedBaseTimeline)).toBe(true);

    // 3. 把存放位置改到 customDirB，再產生個人照片版：應讀取 customDirA 的公版，寫入到 customDirB
    expect(
      (await ctx.app.request(API.hostSettings, json({ recapVideoDir: customDirB }, cookie, 'PATCH'))).status,
    ).toBe(200);
    const personalCreate = await ctx.app.request(
      API.eventRecapVideos(host.event.id),
      json({ template: 'cute' }, riderAuth),
    );
    expect(personalCreate.status).toBe(201);
    const personalJob = (await personalCreate.json()) as RecapVideoJob;
    await ctx.services.video.whenIdle();

    expect(painted.personalCalls).toHaveLength(1);
    expect(painted.personalCalls[0]!.baseVideoFile).toBe(expectedBase);

    const expectedPersonal = path.join(customDirB, '2026-11-15 西進武嶺 測試', '照片版-阿明 01-手繪風.mp4');
    expect(ctx.services.video.videoPath(personalJob.id)).toBe(expectedPersonal);
    expect(fs.existsSync(expectedPersonal)).toBe(true);

    // 4. 舊位置（customDirA 的公版與 DATA_DIR 的 legacy）照樣可以下載
    expect((await ctx.app.request(API.recapVideoFile(baseJob.id), { headers: cookie })).status).toBe(200);
    expect((await ctx.app.request(API.recapVideoFile(legacyId), { headers: cookie })).status).toBe(200);
    expect((await ctx.app.request(API.recapVideoFile(personalJob.id), { headers: cookie })).status).toBe(200);
    // 單跑約 9 秒；全套並行時偶爾超過預設逾時，給寬一點
  }, 30_000);

  it('fails the job with clear message when destination is not writable and never falls back to DATA_DIR', async () => {
    const { ctx, dataDir } = makeHarness();
    const dest = makeTmp('cgel-vs-ro-');
    const host = await hostWithEvent(ctx, { title: '不可寫測試' });
    const cookie = { cookie: host.cookie };
    ctx.clock.set(host.event.endsAt + 60_000);

    // 設定時可寫，之後拔掉寫入權限（模擬硬碟變唯讀或無法寫入）
    expect((await ctx.app.request(API.hostSettings, json({ recapVideoDir: dest }, cookie, 'PATCH'))).status).toBe(200);
    fs.chmodSync(dest, 0o555);

    const res = await ctx.app.request(
      API.eventRecapVideos(host.event.id),
      json({ template: 'map3d', riderId: null }, cookie),
    );
    expect(res.status).toBe(201);
    const created = (await res.json()) as RecapVideoJob;
    await ctx.services.video.whenIdle();

    const failed = (await (
      await ctx.app.request(API.eventRecapVideo(host.event.id, created.id), { headers: cookie })
    ).json()) as RecapVideoJob;
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe(`存放位置無法寫入：${dest}，請確認外接硬碟已連接或到設定更改`);
    // 不可默默存到 DATA_DIR/recap/videos
    expect(fs.existsSync(path.join(dataDir, 'recap', 'videos'))).toBe(false);
  });

  it('returns 409 video_storage_unavailable when downloading from an unmounted volume and fails personal render cleanly', async () => {
    const { ctx, volumesDir } = makeHarness();
    const fakeSsd = path.join(volumesDir, 'TempSSD');
    const ssdVideoDir = path.join(fakeSsd, 'God-eye-rider', '紀念影片');
    fs.mkdirSync(ssdVideoDir, { recursive: true });

    const host = await hostWithEvent(ctx, { title: '外接硬碟拔除測試' });
    const rider = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: '小華' });
    const cookie = { cookie: host.cookie };
    const riderAuth = { authorization: `Bearer ${rider.data.riderToken}` };

    ctx.clock.set(host.event.startsAt + 60_000);
    const form = new FormData();
    form.set('image', new File([TINY_JPEG], 'p.jpg', { type: 'image/jpeg' }));
    form.set('meta', JSON.stringify({ takenAt: null, gps: { lat: 25.03, lng: 121.57 }, manual: null, caption: null }));
    expect((await ctx.app.request(API.eventRecapPhotos(host.event.id), { method: 'POST', headers: riderAuth, body: form })).status).toBe(201);

    ctx.clock.set(host.event.endsAt + 60_000);
    expect((await ctx.app.request(API.hostSettings, json({ recapVideoDir: ssdVideoDir }, cookie, 'PATCH'))).status).toBe(200);

    const baseRes = await ctx.app.request(
      API.eventRecapVideos(host.event.id),
      json({ template: 'cute', riderId: null }, cookie),
    );
    const baseJob = (await baseRes.json()) as RecapVideoJob;
    await ctx.services.video.whenIdle();
    const baseDone = (await (
      await ctx.app.request(API.eventRecapVideo(host.event.id, baseJob.id), { headers: cookie })
    ).json()) as RecapVideoJob;
    expect(baseDone.downloadUrl).toBeTruthy();

    // 拔除外接硬碟（移除 fakeSsd）
    fs.rmSync(fakeSsd, { recursive: true, force: true });

    // 主辦人與原本的簽章下載網址皆回 409 video_storage_unavailable
    const hostDl = await ctx.app.request(API.recapVideoFile(baseJob.id), { headers: cookie });
    expect(hostDl.status).toBe(409);
    expect(((await hostDl.json()) as { error: { code: string } }).error.code).toBe('video_storage_unavailable');

    const signedDl = await ctx.app.request(baseDone.downloadUrl!);
    expect(signedDl.status).toBe(409);
    expect(((await signedDl.json()) as { error: { code: string } }).error.code).toBe('video_storage_unavailable');

    // 公版在外接硬碟沒接時，建立個人照片版應回 409 recap_base_not_ready 且有清楚訊息
    const personalRes = await ctx.app.request(
      API.eventRecapVideos(host.event.id),
      json({ template: 'cute' }, riderAuth),
    );
    expect(personalRes.status).toBe(409);
    const errBody = (await personalRes.json()) as { error: { code: string; message: string } };
    expect(errBody.error.code).toBe('recap_base_not_ready');
    expect(errBody.error.message).toContain('外接硬碟');
  });

  it('simulates cross-disk EXDEV move between two temp directories using copy + delete', () => {
    const srcDir = makeTmp('cgel-vs-src-');
    const dstDir = makeTmp('cgel-vs-dst-');
    const src = path.join(srcDir, 'final.mp4');
    const dst = path.join(dstDir, '公版-手繪風.mp4');
    fs.writeFileSync(src, 'CROSS-DEVICE-VIDEO-PAYLOAD');

    let copyCalled = false;
    moveFileCrossDevice(src, dst, {
      renameSync: (from, to) => {
        if (from === src) {
          const err = Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
          throw err;
        }
        fs.renameSync(from, to);
      },
      copyFileSync: (from, to) => {
        copyCalled = true;
        fs.copyFileSync(from, to);
      },
    });

    expect(copyCalled).toBe(true);
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.readFileSync(dst, 'utf8')).toBe('CROSS-DEVICE-VIDEO-PAYLOAD');
    expect(fs.readdirSync(dstDir)).toEqual(['公版-手繪風.mp4']);
  });
});
