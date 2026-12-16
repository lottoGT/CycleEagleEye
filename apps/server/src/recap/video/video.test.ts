import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  API,
  RECAP_RENDER_TOKEN_TTL_MS,
  RECAP_VIDEO_QUEUE_MAX,
  RECAP_VIDEO_RETENTION_MS,
  type RecapData,
  type RecapVideoJob,
} from '@cgel/shared';
import { hostWithEvent, joinRider, json, offset, setup } from '../../testing.js';
import { encodeEle, encodePng } from '../scene/testing.js';
import type { MapChunkResult, MapOsmFetcher } from '../map/service.js';
import {
  AVAILABLE_TEMPLATES,
  MAP_RETRY_MAX_MS,
  MAP_WAIT_CANCELLED_MESSAGE,
  MAP_WAIT_GIVE_UP_MS,
  mapRetryDelayMs,
} from './service.js';
import {
  VideoError,
  type Map3dRenderer,
  type Map3dRequest,
  type PaintedBaseRequest,
  type PaintedPersonalRequest,
  type PaintedRenderer,
  type PaintedTimelineSummary,
} from './types.js';

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

/** 可以手動放行的假 3D 地圖版渲染器：記錄呼叫順序與同時進行的數量 */
class FakeMap3dRenderer implements Map3dRenderer {
  calls: Map3dRequest[] = [];
  active = 0;
  maxActive = 0;
  gates: (() => void)[] = [];
  gated = true;
  fail: Error | null = null;
  async render(req: Map3dRequest) {
    this.calls.push(req);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      req.onProgress(0.5);
      if (this.gated) await new Promise<void>((resolve) => this.gates.push(resolve));
      if (this.fail) throw this.fail;
      fs.writeFileSync(req.outFile, 'FAKE-MP4-0123456789');
      return { durationMs: 42_000 };
    } finally {
      this.active--;
    }
  }
  release() {
    this.gates.shift()?.();
  }
}

/** 假的 Overpass 地圖來源：可設定要不要取齊 */
class FakeMapFetcher implements MapOsmFetcher {
  calls = 0;
  result: MapChunkResult = { chunks: [], total: 2, failed: 0, error: null };
  async chunks() {
    this.calls++;
    return this.result;
  }
}

const FAKE_TIMELINE: PaintedTimelineSummary = {
  fps: 30,
  totalDurationMs: 60_000,
  totalFrames: 1800,
  finishEndMs: 45_000,
  finishEndFrame: 1350,
  distToVideoMsSamples: [
    { distM: 0, videoMs: 5500 },
    { distM: 5000, videoMs: 40_500 },
  ],
};

class FakePaintedRenderer implements PaintedRenderer {
  baseCalls: PaintedBaseRequest[] = [];
  personalCalls: PaintedPersonalRequest[] = [];
  baseFail: Error | null = null;
  personalFail: Error | null = null;
  async renderBase(req: PaintedBaseRequest) {
    this.baseCalls.push(req);
    req.onProgress(0.5);
    if (this.baseFail) throw this.baseFail;
    fs.writeFileSync(req.outFile, 'FAKE-PAINTED-BASE-MP4');
    req.onProgress(1);
    return { durationMs: 60_000, timeline: FAKE_TIMELINE };
  }
  async renderPersonal(req: PaintedPersonalRequest) {
    this.personalCalls.push(req);
    req.onProgress(0.5);
    if (this.personalFail) throw this.personalFail;
    fs.writeFileSync(req.outFile, `FAKE-PAINTED-PERSONAL-${req.photos.length}`);
    req.onProgress(1);
    return { durationMs: 60_000 + req.photos.length * 2000 };
  }
}

const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0xff, 0xd9,
]);

const FLAT_TERRAIN_PNG = encodePng(256, 256, () => encodeEle(100));

async function scene(opts: { autoRun?: boolean; recapVideoEnabled?: boolean } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-video-'));
  tmpDirs.push(dataDir);
  const map3d = new FakeMap3dRenderer();
  const mapFetcher = new FakeMapFetcher();
  const painted = new FakePaintedRenderer();
  const osm = { nearOk: true };
  const ctx = setup({
    recapVideoEnabled: opts.recapVideoEnabled,
    recap: {
      dataDir,
      mapFetcher,
      terrainFetch: async () => new Response(new Uint8Array(FLAT_TERRAIN_PNG), { status: 200 }),
      // 場景第二版會查沿線物件；測試不打 Overpass
      osmFetcher: {
        nearFeatures: async () => ({ items: [], ok: osm.nearOk, error: osm.nearOk ? null : 'Overpass 逾時' }),
        farFeatures: async () => ({ items: [], ok: true, error: null }),
        coastlines: async () => ({ lines: [], ok: true, error: null }),
        huananRoad: async () => ({ lines: [], ok: true, error: null }),
      },
    },
    mapData: { fetchImpl: async () => new Response(JSON.stringify({ elements: [] }), { status: 200, headers: { 'content-type': 'application/json' } }) },
    video: { map3d, painted, autoRun: opts.autoRun ?? false },
  });
  // 路名查詢會多打幾輪（每個 Overpass 請求節流 1.5 s）；這個檔案不測路名，直接給空的
  Object.assign(ctx.services.mapData, { roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }) });
  const host = await hostWithEvent(ctx);
  const a = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'A', shareMetrics: true });
  const b = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'B' });
  const eventId = host.event.id;
  const auth = (r: typeof a) => ({ authorization: `Bearer ${r.data.riderToken}` });
  // 新工作預設用 3D 地圖版（shared 的預設 template 仍是已停用的 realistic，見 video_template_unavailable 的測試）
  const create = (headers: Record<string, string>, body: Record<string, unknown> = {}) =>
    ctx.app.request(API.eventRecapVideos(eventId), json({ template: 'map3d', ...body }, headers));
  const uploadPhoto = (
    headers: Record<string, string>,
    meta: { gps?: { lat: number; lng: number } | null; manual?: { lat: number; lng: number } | null; caption?: string | null } = {},
  ) => {
    const form = new FormData();
    form.set('image', new File([TINY_JPEG], 'p.jpg', { type: 'image/jpeg' }));
    form.set(
      'meta',
      JSON.stringify({
        takenAt: null,
        gps: meta.gps === undefined ? { lat: 25.03, lng: 121.57 } : meta.gps,
        manual: meta.manual ?? null,
        caption: meta.caption ?? null,
      }),
    );
    return ctx.app.request(API.eventRecapPhotos(eventId), { method: 'POST', headers, body: form });
  };
  const ended = () => ctx.clock.set(host.event.endsAt + 60_000);
  return {
    osm,
    ctx,
    host,
    a,
    b,
    eventId,
    dataDir,
    map3d,
    mapFetcher,
    painted,
    auth,
    create,
    uploadPhoto,
    ended,
    video: ctx.services.video,
    cookie: { cookie: host.cookie },
  };
}

const jobOf = async (res: Response) => (await res.json()) as RecapVideoJob;

/** 等佇列裡所有工作都處理完（whenIdle 只等目前這一支，後面的工作是處理完上一支才開始的） */
async function drain(video: { whenIdle(): Promise<void>; store: { queued(): unknown[]; countRendering(): number } }) {
  for (let i = 0; i < 20; i++) {
    await video.whenIdle();
    await new Promise((r) => setTimeout(r, 5));
    if (video.store.queued().length === 0 && video.store.countRendering() === 0) return;
  }
  throw new Error('影片佇列沒有處理完');
}

describe('video job API: permissions and validation', () => {
  it('requires the ride to be over', async () => {
    const s = await scene();
    const res = await s.create(s.auth(s.a));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('ride_not_ended');
  });

  it('rider creates own video; cannot create for another rider or the group', async () => {
    const s = await scene();
    s.ended();
    const res = await s.create(s.auth(s.a));
    expect(res.status).toBe(201);
    const job = await jobOf(res);
    expect(job.riderId).toBe(s.a.data.rider.id);
    expect(job.template).toBe('map3d');
    expect(job.status).toBe('queued');
    expect((await s.create(s.auth(s.a), { riderId: s.b.data.rider.id })).status).toBe(403);
    // 車手帶 null（想產生團體版）也不行
    expect((await s.create(s.auth(s.a), { riderId: null })).status).toBe(403);
  });

  it('host creates group (null / omitted) and per-rider videos; unknown rider is 404', async () => {
    const s = await scene();
    s.ended();
    const group = await jobOf(await s.create(s.cookie, { riderId: null }));
    expect(group.riderId).toBeNull();
    const one = await jobOf(await s.create(s.cookie, { riderId: s.b.data.rider.id }));
    expect(one.riderId).toBe(s.b.data.rider.id);
    expect((await s.create(s.cookie, { riderId: 'nobody' })).status).toBe(404);
  });

  it('spectators can only list done public videos (map3d, cute & legacy realistic), cannot create, and obey link expiry; anonymous gets 401', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.ended();
    const spec = `${API.eventRecapVideos(s.eventId)}?t=${s.host.links.spectatorToken}`;

    // 未帶憑證 → 401；觀戰者建立影片 → 403
    expect((await s.create({})).status).toBe(401);
    expect((await s.ctx.app.request(API.eventRecapVideos(s.eventId))).status).toBe(401);
    expect((await s.ctx.app.request(spec, json({}))).status).toBe(403);
    expect((await s.ctx.app.request(spec, json({ template: 'cute', riderId: null }))).status).toBe(403);

    // 還沒有完成的公版時，觀戰者看到空列表
    const emptyRes = await s.ctx.app.request(spec);
    expect(emptyRes.status).toBe(200);
    expect(((await emptyRes.json()) as { jobs: RecapVideoJob[] }).jobs).toEqual([]);

    // 建立：個人 3D 地圖版（done）、3D 地圖公版（done）、手繪公版（done）、失敗公版（failed）、排隊中公版（queued）
    const personal = await jobOf(await s.create(s.auth(s.a), { template: 'map3d' }));
    const pubReal = await jobOf(await s.create(s.cookie, { template: 'map3d', riderId: null }));
    const pubCute = await jobOf(await s.create(s.cookie, { template: 'cute', riderId: null }));
    await drain(s.video);

    // 插入失敗與排隊中的公版，都不應該出現在觀戰者列表
    s.video.store.insert({
      id: 'failed-public-id',
      eventId: s.eventId,
      riderId: null,
      template: 'cute',
      photosKey: 'k-fail',
      status: 'failed',
      progress: null,
      error: 'boom',
      createdAt: s.ctx.clock.now() + 1,
      startedAt: null,
      finishedAt: s.ctx.clock.now() + 2,
      durationMs: null,
      sizeBytes: null,
    });
    s.video.store.insert({
      id: 'queued-public-id',
      eventId: s.eventId,
      riderId: null,
      template: 'map3d',
      photosKey: 'k-queue',
      status: 'queued',
      progress: null,
      error: null,
      createdAt: s.ctx.clock.now() + 3,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
    });

    const listRes = await s.ctx.app.request(spec);
    expect(listRes.status).toBe(200);
    const specJobs = ((await listRes.json()) as { jobs: RecapVideoJob[] }).jobs;
    expect(specJobs.map((j) => j.id).sort()).toEqual([pubReal.id, pubCute.id].sort());
    expect(specJobs.every((j) => j.riderId === null && j.status === 'done' && Boolean(j.downloadUrl))).toBe(true);
    // 觀戰者不能查單一工作（特別是個人版）
    expect((await s.ctx.app.request(`${API.eventRecapVideo(s.eventId, personal.id)}?t=${s.host.links.spectatorToken}`)).status).toBe(403);
    // 觀戰者可用 downloadUrl 下載公版
    for (const j of specJobs) {
      expect((await s.ctx.app.request(j.downloadUrl!)).status).toBe(200);
    }

    // 過期後（7 天）：觀戰者列表與下載網址都回 410 link_expired
    s.ctx.clock.set(s.host.event.endsAt + 7 * 24 * 60 * 60_000);
    expect((await s.ctx.app.request(spec)).status).toBe(410);
    expect((await s.ctx.app.request(specJobs[0]!.downloadUrl!)).status).toBe(410);
  });

  it("template 'cute' base is host-only; personal returns 409 recap_base_not_ready until base is done", async () => {
    const s = await scene();
    s.ended();
    // 車手試圖產生 cute 公版（riderId: null）→ 403
    expect((await s.create(s.auth(s.a), { template: 'cute', riderId: null })).status).toBe(403);
    // 公版還沒產生時，車手或主辦人產生個人版皆回 409 recap_base_not_ready
    const personalRes = await s.create(s.auth(s.a), { template: 'cute' });
    expect(personalRes.status).toBe(409);
    expect(((await personalRes.json()) as { error: { code: string } }).error.code).toBe('recap_base_not_ready');
    const hostPersonal = await s.create(s.cookie, { template: 'cute', riderId: s.a.data.rider.id });
    expect(hostPersonal.status).toBe(409);
    expect(((await hostPersonal.json()) as { error: { code: string } }).error.code).toBe('recap_base_not_ready');

    // 主辦人可以建立 cute 公版
    const baseRes = await s.create(s.cookie, { template: 'cute', riderId: null });
    expect(baseRes.status).toBe(201);
    const baseJob = await jobOf(baseRes);
    expect(baseJob.template).toBe('cute');
    expect(baseJob.riderId).toBeNull();
    // 公版還在 queued 時，個人版仍回 409 recap_base_not_ready
    expect((await s.create(s.auth(s.a), { template: 'cute' })).status).toBe(409);
  });

  it('same person + template returns the same job; photos do not matter for map3d (no photos in it)', async () => {
    const s = await scene();
    s.ended();
    const first = await s.create(s.auth(s.a));
    const again = await s.create(s.auth(s.a));
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const firstJob = await jobOf(first);
    expect((await jobOf(again)).id).toBe(firstJob.id);
    // 上傳照片：3D 地圖版不放照片，所以不會因此重新渲染
    const form = new FormData();
    form.set('image', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0xff, 0xd9])], 'p.jpg', { type: 'image/jpeg' }));
    form.set('meta', JSON.stringify({ takenAt: null, gps: { lat: 25.03, lng: 121.57 }, manual: null, caption: null }));
    const up = await s.ctx.app.request(API.eventRecapPhotos(s.eventId), { method: 'POST', headers: s.cookie, body: form });
    expect(up.status).toBe(201);
    const third = await s.create(s.auth(s.a));
    expect(third.status).toBe(200);
    expect((await jobOf(third)).id).toBe(firstJob.id);
  });

  it('a failed job does not block creating a new one', async () => {
    const s = await scene();
    s.ended();
    const job = await jobOf(await s.create(s.auth(s.a)));
    s.video.store.markFailed(job.id, s.ctx.clock.now(), 'x');
    const next = await s.create(s.auth(s.a));
    expect(next.status).toBe(201);
  });

  it('queue limit returns 429 video_queue_full', async () => {
    const s = await scene();
    s.ended();
    for (let i = 0; i < RECAP_VIDEO_QUEUE_MAX; i++) {
      s.video.store.insert({
        id: `q${i}`, eventId: s.eventId, riderId: `x${i}`, template: 'map3d', photosKey: 'k', status: 'queued',
        progress: null, error: null, createdAt: s.ctx.clock.now() + i, startedAt: null, finishedAt: null, durationMs: null, sizeBytes: null,
      });
    }
    const res = await s.create(s.auth(s.a));
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('video_queue_full');
  });

  it('riders list only their own jobs, host lists all; others get 404 for a single job', async () => {
    const s = await scene();
    s.ended();
    const ja = await jobOf(await s.create(s.auth(s.a)));
    const jb = await jobOf(await s.create(s.auth(s.b)));
    const listOf = async (headers: Record<string, string>) =>
      ((await (await s.ctx.app.request(API.eventRecapVideos(s.eventId), { headers })).json()) as { jobs: RecapVideoJob[] }).jobs;
    expect((await listOf(s.auth(s.a))).map((j) => j.id)).toEqual([ja.id]);
    expect((await listOf(s.cookie)).map((j) => j.id).sort()).toEqual([ja.id, jb.id].sort());
    expect((await s.ctx.app.request(API.eventRecapVideo(s.eventId, jb.id), { headers: s.auth(s.a) })).status).toBe(404);
    expect((await s.ctx.app.request(API.eventRecapVideo(s.eventId, jb.id), { headers: s.cookie })).status).toBe(200);
  });
});

describe('video queue', () => {
  it('runs one job at a time in order, reports queue position and progress, then done', async () => {
    const s = await scene({ autoRun: true });
    s.ended();
    const ja = await jobOf(await s.create(s.auth(s.a)));
    const jb = await jobOf(await s.create(s.auth(s.b)));
    const status = async (id: string) => jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, id), { headers: s.cookie }));
    await expect.poll(async () => (await status(ja.id)).status).toBe('rendering');
    const sa = await status(ja.id);
    const sb = await status(jb.id);
    expect(sa.status).toBe('rendering');
    expect(sa.progress).toBeGreaterThan(0);
    expect(sb.status).toBe('queued');
    expect(sb.queuePosition).toBe(1);
    expect(s.map3d.active).toBe(1);

    s.map3d.release();
    await expect.poll(async () => (await status(ja.id)).status).toBe('done');
    await expect.poll(async () => (await status(jb.id)).status).toBe('rendering');
    s.map3d.release();
    await drain(s.video);
    const done = await status(jb.id);
    expect(done.status).toBe('done');
    expect(s.map3d.maxActive).toBe(1);
    expect(done.downloadUrl).toMatch(/^\/api\/recap\/videos\/.+\.mp4\?exp=\d+&sig=/);
    expect(done.sizeBytes).toBe('FAKE-MP4-0123456789'.length);
    expect(done.durationMs).toBe(42_000);
    // 暫存目錄與中間檔已清掉，只剩成品（依活動日期與名稱資料夾存放）
    expect(fs.existsSync(path.join(s.dataDir, 'recap', 'video-tmp', jb.id))).toBe(false);
    expect(fs.readdirSync(path.join(s.dataDir, 'recap', 'videos'))).toEqual(['2026-11-15 週日陽明山']);
    expect(fs.readdirSync(path.join(s.dataDir, 'recap', 'videos', '2026-11-15 週日陽明山')).sort()).toEqual(
      ['個人版-A-3D地圖.mp4', '個人版-B-3D地圖.mp4'].sort(),
    );
    // 個人版整段重新渲染，鏡頭跟這位車手；場景與地圖圖層都從 server 取，不經過瀏覽器頁面
    const call = s.map3d.calls[0]!;
    expect(call.riderId).toBe(s.a.data.rider.id);
    expect(call.template).toBe('map3d');
    expect(call.scene.event.id).toBe(s.eventId);
    expect(call.map.buildings).toEqual([]);
  });

  it('renderer failure marks the job failed with a readable reason; the queue moves on', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.map3d.fail = new VideoError('Chrome 沒有回應');
    s.ended();
    const ja = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    const failed = jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, ja.id), { headers: s.cookie }));
    expect(await failed).toMatchObject({ status: 'failed', error: 'Chrome 沒有回應', downloadUrl: null });
    s.map3d.fail = null;
    const jb = await jobOf(await s.create(s.auth(s.b)));
    await drain(s.video);
    expect((await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, jb.id), { headers: s.cookie }))).status).toBe('done');
  });

  it('unexpected errors give a generic message, not internals; renderer failure leaves no mp4', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.map3d.fail = new Error('secret path /Users/x/.env exploded');
    s.ended();
    const ja = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    const job = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, ja.id), { headers: s.cookie }));
    expect(job.status).toBe('failed');
    expect(job.error).not.toContain('secret');
    expect(fs.existsSync(path.join(s.dataDir, 'recap', 'videos', `${ja.id}.mp4`))).toBe(false);
  });

  it('on restart a rendering job goes back to queued and is rendered again', async () => {
    const s = await scene({ autoRun: false });
    s.ended();
    const ja = await jobOf(await s.create(s.auth(s.a)));
    s.video.store.markRendering(ja.id, s.ctx.clock.now());
    expect(s.video.store.get(ja.id)!.status).toBe('rendering');
    s.map3d.gated = false;
    // 另開一個 VideoService 模擬重啟（autoRun 打開）
    const { VideoService } = await import('./service.js');
    const again = new VideoService({
      db: (s.video as unknown as { deps: { db: never } }).deps.db,
      events: s.ctx.services.events,
      riders: s.ctx.services.riders,
      recap: s.ctx.services.recap,
      clock: s.ctx.clock.now,
      dataDir: s.dataDir,
      scene: s.ctx.services.scene,
      map: s.ctx.services.map,
      map3d: s.map3d,
      autoRun: true,
      enabled: true,
    });
    again.start();
    expect(again.store.get(ja.id)!.status).toBe('rendering'); // start() 立即接手重錄
    await drain(again);
    expect(again.store.get(ja.id)!.status).toBe('done');
    again.dispose();
  });
});

describe('render token rt', () => {
  const grant = async (s: Awaited<ReturnType<typeof scene>>, riderId: string | null) =>
    s.video.issueRenderToken({ eventId: s.eventId, riderId });

  it('reads RecapData: rider token returns only that rider effort, group token no effort', async () => {
    const s = await scene();
    const rt = encodeURIComponent(await grant(s, s.a.data.rider.id));
    const personal = (await (await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=${rt}`)).json()) as RecapData;
    expect(personal.focusRiderId).toBe(s.a.data.rider.id);
    expect(personal.effort?.riderId).toBe(s.a.data.rider.id);
    const grt = encodeURIComponent(await grant(s, null));
    const group = (await (await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=${grt}`)).json()) as RecapData;
    expect(group.focusRiderId).toBeNull();
    expect(group.effort).toBeNull();
    // 帶 riderId 也不能改變範圍
    const sneaky = (await (await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=${grt}&riderId=${s.b.data.rider.id}`)).json()) as RecapData;
    expect(sneaky.effort).toBeNull();
    expect((await s.ctx.app.request(`${API.eventRecapPhotos(s.eventId)}?rt=${rt}`)).status).toBe(200);
  });

  it('is read-only and limited to recap routes', async () => {
    const s = await scene();
    s.ended();
    const rt = encodeURIComponent(await grant(s, s.a.data.rider.id));
    const q = `?rt=${rt}`;
    expect((await s.ctx.app.request(`${API.eventRiderEffort(s.eventId)}${q}`)).status).toBe(401);
    expect((await s.ctx.app.request(`${API.eventRecapVideos(s.eventId)}${q}`)).status).toBe(401);
    expect((await s.ctx.app.request(`${API.eventRecapVideos(s.eventId)}${q}`, json({}))).status).toBe(401);
    expect((await s.ctx.app.request(`${API.eventRecapPhotos(s.eventId)}${q}`, { method: 'POST', body: new FormData() })).status).toBe(401);
    expect((await s.ctx.app.request(`/api/events/${s.eventId}/links${q}`)).status).toBe(401);
    expect((await s.ctx.app.request(`/api/events/${s.eventId}/riders${q}`)).status).not.toBe(200);
  });

  it('is bound to its event, expires, and rejects tampering', async () => {
    const s = await scene();
    const other = await hostWithEvent(s.ctx);
    const rt = await grant(s, s.a.data.rider.id);
    expect((await s.ctx.app.request(`${API.eventRecap(other.event.id)}?rt=${encodeURIComponent(rt)}`)).status).toBe(401);
    const bad = rt.slice(0, -2) + (rt.endsWith('AA') ? 'BB' : 'AA');
    expect((await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=${encodeURIComponent(bad)}`)).status).toBe(401);
    expect((await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=garbage`)).status).toBe(401);
    s.ctx.clock.advance(RECAP_RENDER_TOKEN_TTL_MS + 1000);
    expect((await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=${encodeURIComponent(rt)}`)).status).toBe(401);
  });

  it('stops working once the rider is removed', async () => {
    const s = await scene();
    const rt = await grant(s, s.b.data.rider.id);
    s.ctx.services.riders.delete(s.b.data.rider.id);
    expect((await s.ctx.app.request(`${API.eventRecap(s.eventId)}?rt=${encodeURIComponent(rt)}`)).status).toBe(401);
  });
});

describe('signed download', () => {
  async function doneJob() {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.ended();
    const job = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    const done = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }));
    return { s, job, done };
  }

  it('serves the mp4 with a valid signature (and ranges)', async () => {
    const { s, done } = await doneJob();
    const res = await s.ctx.app.request(done.downloadUrl!);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(await res.text()).toBe('FAKE-MP4-0123456789');
    const part = await s.ctx.app.request(done.downloadUrl!, { headers: { range: 'bytes=5-9' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('MP4-0');
    expect((await s.ctx.app.request(done.downloadUrl!, { headers: { range: 'bytes=999-' } })).status).toBe(416);
  });

  it('wrong or missing signature, expired signature and unknown ids are 404', async () => {
    const { s, job, done } = await doneJob();
    const base = API.recapVideoFile(job.id);
    expect((await s.ctx.app.request(base)).status).toBe(404);
    expect((await s.ctx.app.request(done.downloadUrl!.replace(/sig=(.)/, (_, c: string) => `sig=${c === 'a' ? 'b' : 'a'}`))).status).toBe(404);
    expect((await s.ctx.app.request(API.recapVideoFile('00000000-0000-0000-0000-000000000000') + '?exp=1&sig=x')).status).toBe(404);
    s.ctx.clock.advance(25 * 3600_000);
    expect((await s.ctx.app.request(done.downloadUrl!)).status).toBe(404);
  });

  it('host can download without a signature', async () => {
    const { s, job } = await doneJob();
    expect((await s.ctx.app.request(API.recapVideoFile(job.id), { headers: s.cookie })).status).toBe(200);
  });
});

describe('cleanup', () => {
  it('deletes videos past retention and keeps newer ones', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.ended();
    const old = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    s.ctx.clock.advance(RECAP_VIDEO_RETENTION_MS / 2);
    const fresh = await jobOf(await s.create(s.cookie, { riderId: s.b.data.rider.id }));
    await drain(s.video);
    s.ctx.clock.advance(RECAP_VIDEO_RETENTION_MS / 2 + 1000);
    s.video.prune();
    expect(s.video.store.get(old.id)).toBeNull();
    expect(fs.existsSync(s.video.videoPath(old.id))).toBe(false);
    expect(s.video.store.get(fresh.id)?.status).toBe('done');
    expect(fs.existsSync(s.video.videoPath(fresh.id))).toBe(true);
  });

  it('deleting the event removes its jobs and files', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.ended();
    const job = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    expect(fs.existsSync(s.video.videoPath(job.id))).toBe(true);
    const del = await s.ctx.app.request(`/api/events/${s.eventId}`, { method: 'DELETE', headers: s.cookie });
    expect(del.status).toBe(204);
    expect(s.video.store.get(job.id)).toBeNull();
    expect(fs.existsSync(s.video.videoPath(job.id))).toBe(false);
  });
});

describe('painted (cute) base and personal pipeline', () => {
  it('hands the real map layer to the painted base; an incomplete layer fails the job instead of rendering a partial map', async () => {
    const s = await scene({ autoRun: true });
    s.ended();
    const first = await jobOf(await s.create(s.cookie, { template: 'cute', riderId: null }));
    await drain(s.video);
    expect((await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, first.id), { headers: s.cookie }))).status).toBe('done');
    const layer = s.painted.baseCalls[0]!.map;
    expect(Array.isArray(layer.buildings)).toBe(true);
    expect(Array.isArray(layer.areas)).toBe(true);
    expect(Array.isArray(layer.roads)).toBe(true);
  });

  it('painted base: map data not complete yet → job waits for map data (not failed), renders nothing, and finishes by itself once the data is complete', async () => {
    const s = await scene({ autoRun: true });
    s.mapFetcher.result = { chunks: [], total: 5, failed: 2, error: 'Overpass 逾時' };
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { template: 'cute', riderId: null }));
    await drain(s.video);
    const waiting = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }));
    expect(waiting.status).toBe('waiting_map');
    expect(waiting.error).toBeNull();
    expect(waiting.mapWait?.attempt).toBe(1);
    expect(s.painted.baseCalls).toHaveLength(0);
    // 資料補齊後，時間一到就自動接著產生，不用再按
    s.mapFetcher.result = { chunks: [], total: 5, failed: 0, error: null };
    s.ctx.clock.set(s.ctx.clock.now() + 31_000);
    s.video.retryDueWaiting();
    await drain(s.video);
    const done = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }));
    expect(done.status).toBe('done');
    expect(done.mapWait).toBeNull();
    expect(s.painted.baseCalls).toHaveLength(1);
  });

  it('renders cute base once per event (unaffected by photo changes) and exposes it to riders for download', async () => {
    const s = await scene({ autoRun: true });
    s.ended();
    const first = await s.create(s.cookie, { template: 'cute', riderId: null });
    expect(first.status).toBe(201);
    await drain(s.video);
    const base = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, (await jobOf(first)).id), { headers: s.cookie }));
    expect(base.status).toBe('done');
    expect(base.durationMs).toBe(60_000);
    expect(base.downloadUrl).toMatch(/^\/api\/recap\/videos\/.+\.mp4\?exp=\d+&sig=/);
    expect(s.painted.baseCalls).toHaveLength(1);
    expect(fs.existsSync(s.video.timelinePath(base.id))).toBe(true);

    // 上傳照片後，再產生 cute 公版仍直接回原本的公版（200，不重錄 3D）
    s.ctx.clock.set(s.host.event.startsAt + 60_000);
    expect((await s.uploadPhoto(s.auth(s.a), { caption: '風景' })).status).toBe(201);
    s.ended();
    const again = await s.create(s.cookie, { template: 'cute', riderId: null });
    expect(again.status).toBe(200);
    expect((await jobOf(again)).id).toBe(base.id);
    expect(s.painted.baseCalls).toHaveLength(1);

    // 車手列表與單一查詢都看得到公版（手繪版與 3D 地圖版），但看不到其他車手的個人版
    s.map3d.gated = false;
    const mapTeam = await jobOf(await s.create(s.cookie, { template: 'map3d', riderId: null }));
    const mapOfA = await jobOf(await s.create(s.auth(s.a), { template: 'map3d' }));
    await drain(s.video);
    const riderJobs = ((await (await s.ctx.app.request(API.eventRecapVideos(s.eventId), { headers: s.auth(s.b) })).json()) as {
      jobs: RecapVideoJob[];
    }).jobs;
    expect(riderJobs.map((j) => j.id).sort()).toEqual([base.id, mapTeam.id].sort());
    expect((await s.ctx.app.request(API.eventRecapVideo(s.eventId, base.id), { headers: s.auth(s.b) })).status).toBe(200);
    expect((await s.ctx.app.request(API.eventRecapVideo(s.eventId, mapTeam.id), { headers: s.auth(s.b) })).status).toBe(200);
    expect((await s.ctx.app.request(API.eventRecapVideo(s.eventId, mapOfA.id), { headers: s.auth(s.b) })).status).toBe(404);
  });

  it('returns base job directly when rider has no photos; renders personal with own photos only and respects recapPhotosPerRider', async () => {
    const s = await scene({ autoRun: true });
    // 設定每人最多 2 張
    expect(
      (await s.ctx.app.request(API.event(s.eventId), json({ recapPhotosPerRider: 2 }, s.cookie, 'PATCH'))).status,
    ).toBe(200);
    // A 上傳 2 張（1 張路線內、1 張路線外無位置），主辦人上傳 1 張，B 不傳
    s.ctx.clock.set(s.host.event.startsAt + 60_000);
    expect((await s.uploadPhoto(s.auth(s.a), { gps: { lat: 25.03, lng: 121.57 }, caption: '第一張' })).status).toBe(201);
    expect((await s.uploadPhoto(s.auth(s.a), { gps: { lat: 25.2, lng: 121.8 }, caption: '遠方' })).status).toBe(201);
    expect((await s.uploadPhoto(s.cookie, { caption: '主辦照' })).status).toBe(201);

    s.ended();
    const baseCreated = await jobOf(await s.create(s.cookie, { template: 'cute', riderId: null }));
    await drain(s.video);

    // B 沒有照片 → 直接回 200 並給公版下載連結，不呼叫 renderPersonal
    const bRes = await s.create(s.auth(s.b), { template: 'cute' });
    expect(bRes.status).toBe(200);
    const bJob = await jobOf(bRes);
    expect(bJob.id).toBe(baseCreated.id);
    expect(bJob.riderId).toBeNull();
    expect(bJob.downloadUrl).toMatch(/^\/api\/recap\/videos\/.+\.mp4\?exp=\d+&sig=/);
    expect(s.painted.personalCalls).toHaveLength(0);

    // A 有 2 張自己上傳的照片 → 建立個人版工作，只包含 A 的照片（不含主辦照）
    const aRes = await s.create(s.auth(s.a), { template: 'cute' });
    expect(aRes.status).toBe(201);
    await drain(s.video);
    expect(s.painted.personalCalls).toHaveLength(1);
    const call = s.painted.personalCalls[0]!;
    expect(call.baseVideoFile).toBe(s.video.videoPath(baseCreated.id));
    expect(call.photos).toHaveLength(2);
    expect(call.photos.every((p) => p.uploaderName === 'A')).toBe(true);
    expect(call.photos.some((p) => p.routeDistM === null)).toBe(true);
    expect(call.photos.every((p) => fs.existsSync(p.filePath))).toBe(true);

    const aJob = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, (await jobOf(aRes)).id), { headers: s.auth(s.a) }));
    expect(aJob.status).toBe('done');
    expect(aJob.durationMs).toBe(64_000);
    expect(aJob.downloadUrl).toBeTruthy();

    // 重複請求個人版 → 直接回同一個工作（200）
    const aAgain = await s.create(s.auth(s.a), { template: 'cute' });
    expect(aAgain.status).toBe(200);
    expect((await jobOf(aAgain)).id).toBe(aJob.id);

    // 刪除活動連同 timeline.json 一起清掉
    expect((await s.ctx.app.request(API.event(s.eventId), { method: 'DELETE', headers: s.cookie })).status).toBe(204);
    expect(fs.existsSync(s.video.timelinePath(baseCreated.id))).toBe(false);
    expect(fs.existsSync(s.video.videoPath(baseCreated.id))).toBe(false);
  });

  it('passes host-uploaded photos and leaderRiderId into cute base while keeping rider photos isolated', async () => {
    const s = await scene({ autoRun: true });
    // 設定領騎人為車手 B
    expect(
      (await s.ctx.app.request(API.event(s.eventId), json({ leaderRiderId: s.b.data.rider.id }, s.cookie, 'PATCH'))).status,
    ).toBe(200);

    s.ctx.clock.set(s.host.event.startsAt + 120_000);
    // 主辦人上傳 2 張（1 張在路線上、1 張路線外），車手 A 上傳 1 張個人照
    expect((await s.uploadPhoto(s.cookie, { gps: { lat: 25.03, lng: 121.57 }, caption: '主辦路線照' })).status).toBe(201);
    expect((await s.uploadPhoto(s.cookie, { gps: { lat: 25.25, lng: 121.85 }, caption: '主辦終點照' })).status).toBe(201);
    expect((await s.uploadPhoto(s.auth(s.a), { gps: { lat: 25.03, lng: 121.57 }, caption: 'A個人照' })).status).toBe(201);

    s.ended();
    const base1 = await jobOf(await s.create(s.cookie, { template: 'cute', riderId: null }));
    await drain(s.video);

    expect(s.painted.baseCalls).toHaveLength(1);
    const baseCall = s.painted.baseCalls[0]!;
    expect(baseCall.leaderRiderId).toBe(s.b.data.rider.id);
    expect(baseCall.photos).toHaveLength(2);
    expect(baseCall.photos!.map((p) => p.caption)).toEqual(['主辦路線照', '主辦終點照']);
    expect(baseCall.photos!.every((p) => fs.existsSync(p.filePath))).toBe(true);

    // 車手 B 再上傳個人照不會讓公版失效重錄
    s.ctx.clock.set(s.host.event.startsAt + 180_000);
    expect((await s.uploadPhoto(s.auth(s.b), { caption: 'B個人照' })).status).toBe(201);
    s.ended();
    const reuseRes = await s.create(s.cookie, { template: 'cute', riderId: null });
    expect(reuseRes.status).toBe(200);
    expect((await jobOf(reuseRes)).id).toBe(base1.id);

    // 主辦人補傳新的公開照片時，可產生含新照片的新公版
    s.ctx.clock.set(s.host.event.startsAt + 240_000);
    expect((await s.uploadPhoto(s.cookie, { caption: '主辦補照' })).status).toBe(201);
    s.ended();
    const base2Res = await s.create(s.cookie, { template: 'cute', riderId: null });
    expect(base2Res.status).toBe(201);
    expect((await jobOf(base2Res)).id).not.toBe(base1.id);
    await drain(s.video);
    expect(s.painted.baseCalls).toHaveLength(2);
    expect(s.painted.baseCalls[1]!.photos).toHaveLength(3);
  });
});

describe('3D map template (map3d)', () => {
  it('the retired realistic template and the not-yet-open sunset template return 400 video_template_unavailable', async () => {
    const s = await scene();
    s.ended();
    for (const headers of [s.cookie, s.auth(s.a)]) {
      for (const template of ['realistic', 'sunset']) {
        const res = await s.create(headers, { template });
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('video_template_unavailable');
      }
    }
    expect(AVAILABLE_TEMPLATES).toEqual(['map3d', 'cute']);
    // 被拒絕的請求不會留下工作
    expect(s.video.store.listByEvent(s.eventId)).toHaveLength(0);
    // 沒帶 template 時用 shared 的預設值 map3d
    const noTemplate = await s.ctx.app.request(API.eventRecapVideos(s.eventId), json({}, s.cookie));
    expect(noTemplate.status).toBe(201);
    expect(((await noTemplate.json()) as { template: string }).template).toBe('map3d');
    // 活動還沒結束時仍先回 409，不洩漏風格是否開放
    const early = await scene();
    expect((await early.create(early.cookie, { template: 'realistic' })).status).toBe(409);
  });

  it('public video follows the leader, personal video re-renders following the rider; both use the full map layer', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    expect((await s.ctx.app.request(API.event(s.eventId), json({ leaderRiderId: s.b.data.rider.id }, s.cookie, 'PATCH'))).status).toBe(200);
    s.ended();
    const pub = await jobOf(await s.create(s.cookie, { riderId: null }));
    const mine = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    expect(s.map3d.calls).toHaveLength(2);
    const [pubCall, personalCall] = s.map3d.calls;
    expect(pubCall!.riderId).toBeNull();
    expect(pubCall!.leaderRiderId).toBe(s.b.data.rider.id);
    expect(personalCall!.riderId).toBe(s.a.data.rider.id);
    // 個人版不依賴公版（不用先產生公版），而且照樣有 map 與 scene
    expect(personalCall!.scene.event.id).toBe(s.eventId);
    expect(personalCall!.scene.route).not.toBeNull();
    expect(personalCall!.map).toEqual(pubCall!.map);
    for (const j of [pub, mine]) {
      const done = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, j.id), { headers: s.cookie }));
      expect(done.status).toBe('done');
      expect(done.template).toBe('map3d');
    }
    const files = fs.readdirSync(path.join(s.dataDir, 'recap', 'videos', '2026-11-15 週日陽明山')).sort();
    expect(files).toEqual(['公版-3D地圖.mp4', '個人版-A-3D地圖.mp4'].sort());
    // 沒有時間軸檔（照片停格才需要）
    expect(files.some((f) => f.endsWith('.timeline.json'))).toBe(false);
  });

  it.each(['map3d', 'map3d:v2', 'map3d:v3'])('regenerates an older %s result once and keeps the previous download', async prefix => {
    const s = await scene();
    s.ended();
    const oldId = '11111111-1111-4111-8111-111111111111';
    const event = s.ctx.services.events.get(s.eventId)!;
    const rv = s.ctx.services.scene.routeVersion(event) ?? 'none';
    s.video.store.insert({
      id: oldId, eventId: s.eventId, riderId: null, template: 'map3d', photosKey: `${prefix}:auto:rv:${rv}`,
      status: 'queued', progress: null, error: null, createdAt: s.ctx.clock.now(),
      startedAt: null, finishedAt: null, durationMs: null, sizeBytes: null,
    });
    const oldFile = path.join(s.dataDir, 'previous.mp4');
    fs.writeFileSync(oldFile, 'previous');
    s.video.store.markDone(oldId, s.ctx.clock.now(), 1000, 8, oldFile);

    const fresh = await s.create(s.cookie, { riderId: null });
    expect(fresh.status).toBe(201);
    const freshId = (await jobOf(fresh)).id;
    expect(freshId).not.toBe(oldId);
    expect((await jobOf(await s.create(s.cookie, { riderId: null }))).id).toBe(freshId);
    expect(fs.readFileSync(s.video.videoPath(oldId), 'utf8')).toBe('previous');
  });

  it('dedupes per leader setting: same job reused, a new leader makes a new public video, personal is once per rider', async () => {
    const s = await scene();
    s.ended();
    const first = await s.create(s.cookie, { riderId: null });
    expect(first.status).toBe(201);
    const firstId = (await jobOf(first)).id;
    const again = await s.create(s.cookie, { riderId: null });
    expect(again.status).toBe(200);
    expect((await jobOf(again)).id).toBe(firstId);
    // 上傳照片不影響（3D 地圖版不放照片）
    s.ctx.clock.set(s.host.event.startsAt + 60_000);
    expect((await s.uploadPhoto(s.auth(s.a), { caption: '風景' })).status).toBe(201);
    s.ended();
    expect((await s.create(s.cookie, { riderId: null })).status).toBe(200);
    // 換領騎人 → 新的公版
    expect((await s.ctx.app.request(API.event(s.eventId), json({ leaderRiderId: s.a.data.rider.id }, s.cookie, 'PATCH'))).status).toBe(200);
    const other = await s.create(s.cookie, { riderId: null });
    expect(other.status).toBe(201);
    expect((await jobOf(other)).id).not.toBe(firstId);
    // 個人版：同一位車手只排一部
    const p1 = await s.create(s.auth(s.b));
    const p2 = await s.create(s.auth(s.b));
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(200);
  });

  it('route update invalidates video dedup for map3d and cute while keeping old MP4 files', async () => {
    const { openDb } = await import('../../db.js');
    const { eastboundRoute } = await import('../../testing.js');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-video-rv-'));
    tmpDirs.push(dataDir);
    const map3d = new FakeMap3dRenderer();
    map3d.gated = false;
    const mapFetcher = new FakeMapFetcher();
    const painted = new FakePaintedRenderer();

    const ctx = setup({
      db: openDb(':memory:'),
      routes: undefined,
      recap: {
        dataDir,
        mapFetcher,
        terrainFetch: async () => new Response(new Uint8Array(FLAT_TERRAIN_PNG), { status: 200 }),
        osmFetcher: {
          nearFeatures: async () => ({ items: [], ok: true, error: null }),
          farFeatures: async () => ({ items: [], ok: true, error: null }),
          coastlines: async () => ({ lines: [], ok: true, error: null }),
          huananRoad: async () => ({ lines: [], ok: true, error: null }),
        },
      },
      mapData: { fetchImpl: async () => new Response(JSON.stringify({ elements: [] }), { status: 200, headers: { 'content-type': 'application/json' } }) },
      video: { map3d, painted, autoRun: true },
    });
    Object.assign(ctx.services.mapData, {
      areasOnly: async () => ({ areas: [], status: { source: 'overpass', state: 'ok', fetchedAt: 1, error: null } }),
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }),
    });

    const baseRoute = eastboundRoute();
    const route = ctx.services.routeStore.create(
      {
        name: baseRoute.name,
        source: baseRoute.source,
        profile: baseRoute.profile,
        waypoints: baseRoute.waypoints,
        points: baseRoute.points,
        distanceM: baseRoute.distanceM,
        ascentM: baseRoute.ascentM,
        descentM: baseRoute.descentM,
      },
      1000,
    );
    const host = await hostWithEvent(ctx, { routeId: route.id });
    const riderA = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'A' });
    const cookie = { cookie: host.cookie };
    const authA = { authorization: `Bearer ${riderA.data.riderToken}` };
    ctx.clock.set(host.event.endsAt + 60_000);

    // 1. 舊路線產生 map3d 公版、map3d 個人版與 cute 公版
    const m3dPub1 = await jobOf(await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d', riderId: null }, cookie)));
    const m3dPer1 = await jobOf(await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d' }, authA)));
    const cutePub1 = await jobOf(await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'cute', riderId: null }, cookie)));
    await drain(ctx.services.video);

    const oldMap3dFile = ctx.services.video.videoPath(m3dPub1.id);
    const oldCuteFile = ctx.services.video.videoPath(cutePub1.id);
    expect(fs.existsSync(oldMap3dFile)).toBe(true);
    expect(fs.existsSync(oldCuteFile)).toBe(true);

    // 相同路線再次按產生 → 重用舊工作
    const reuseRes = await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d', riderId: null }, cookie));
    expect(reuseRes.status).toBe(200);
    expect((await jobOf(reuseRes)).id).toBe(m3dPub1.id);

    // 2. 更新路線（例如重算海拔 / 改路線），updatedAt 改變
    ctx.services.routeStore.replace({ ...route, ascentM: route.ascentM + 50 }, 2000);

    // 新路線產生 → 建立新 job id，不會回傳舊工作
    const m3dPub2Res = await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d', riderId: null }, cookie));
    expect(m3dPub2Res.status).toBe(201);
    const m3dPub2 = await jobOf(m3dPub2Res);
    expect(m3dPub2.id).not.toBe(m3dPub1.id);

    const m3dPer2Res = await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d' }, authA));
    expect(m3dPer2Res.status).toBe(201);
    expect((await jobOf(m3dPer2Res)).id).not.toBe(m3dPer1.id);

    // 手繪風公版尚未重產前，車手按手繪個人版會提示公版未就緒（不拿舊路線公版頂替）
    const cuteWaitRes = await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'cute' }, authA));
    expect(cuteWaitRes.status).toBe(409);

    const cutePub2Res = await ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'cute', riderId: null }, cookie));
    expect(cutePub2Res.status).toBe(201);
    const cutePub2 = await jobOf(cutePub2Res);
    expect(cutePub2.id).not.toBe(cutePub1.id);

    await drain(ctx.services.video);
    // 舊影片與新影片都保留在磁碟
    expect(fs.existsSync(oldMap3dFile)).toBe(true);
    expect(fs.existsSync(oldCuteFile)).toBe(true);
    expect(fs.existsSync(ctx.services.video.videoPath(m3dPub2.id))).toBe(true);
    expect(fs.existsSync(ctx.services.video.videoPath(cutePub2.id))).toBe(true);
    expect(ctx.services.video.store.get(m3dPub1.id)?.status).toBe('done');
    expect(ctx.services.video.store.get(m3dPub2.id)?.status).toBe('done');
  });

  it('incomplete map data: job waits (not failed) and renders nothing; once the data is complete it continues by itself', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.mapFetcher.result = { chunks: [], total: 5, failed: 2, error: 'Overpass 逾時' };
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    const waiting = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }));
    expect(waiting.status).toBe('waiting_map');
    expect(waiting.error).toBeNull();
    expect(s.map3d.calls).toHaveLength(0);
    const written = fs.existsSync(path.join(s.dataDir, 'recap', 'videos'))
      ? fs.readdirSync(path.join(s.dataDir, 'recap', 'videos'), { recursive: true }).map(String)
      : [];
    expect(written.filter((f) => f.endsWith('.mp4'))).toEqual([]);
    // 補齊後同一個工作自動接著產生（不用再按、不會多出新工作）
    s.mapFetcher.result = { chunks: [], total: 5, failed: 0, error: null };
    s.ctx.clock.set(s.ctx.clock.now() + 31_000);
    s.video.retryDueWaiting();
    await drain(s.video);
    const done = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }));
    expect(done.status).toBe('done');
    expect(s.video.store.listByEvent(s.eventId)).toHaveLength(1);
  });

  it('incomplete scene (nearby features not fetched): job waits instead of rendering a map-less video, then continues by itself', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.osm.nearOk = false;
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    const waiting = await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }));
    expect(waiting.status).toBe('waiting_map');
    expect(waiting.error).toBeNull();
    expect(waiting.mapWait?.message).toContain('不用一直按');
    expect(s.map3d.calls).toHaveLength(0);
    s.osm.nearOk = true;
    s.ctx.clock.set(s.ctx.clock.now() + 31_000);
    s.video.retryDueWaiting();
    await drain(s.video);
    expect((await jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, job.id), { headers: s.cookie }))).status).toBe('done');
    expect(s.map3d.calls).toHaveLength(1);
  });

  it('on start, queued jobs of retired templates fail instead of blocking the queue; old realistic videos stay downloadable', async () => {
    const s = await scene({ autoRun: false });
    s.ended();
    const base = {
      eventId: s.eventId,
      riderId: null,
      progress: null,
      error: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
    };
    s.video.store.insert({ ...base, id: 'old-queued', template: 'realistic', photosKey: 'a', status: 'queued', createdAt: s.ctx.clock.now() });
    // 舊的已完成 realistic 影片（有檔案）照常下載
    const doneId = '22222222-2222-4222-8222-222222222222';
    const file = path.join(s.dataDir, 'recap', 'videos', `${doneId}.mp4`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'OLD-REALISTIC');
    s.video.store.insert({ ...base, id: doneId, template: 'realistic', photosKey: 'b', status: 'queued', createdAt: s.ctx.clock.now() + 1 });
    s.video.store.markDone(doneId, s.ctx.clock.now(), 5000, 13, file);

    s.video.start();
    const failed = s.video.store.get('old-queued')!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('3D 地圖版');
    expect((await s.ctx.app.request(API.recapVideoFile(doneId), { headers: s.cookie })).status).toBe(200);
    s.video.dispose();

    // 之後新的 map3d 工作照常進佇列並被處理
    s.map3d.gated = false;
    const { VideoService } = await import('./service.js');
    const again = new VideoService({
      db: (s.video as unknown as { deps: { db: never } }).deps.db,
      events: s.ctx.services.events,
      riders: s.ctx.services.riders,
      recap: s.ctx.services.recap,
      clock: s.ctx.clock.now,
      dataDir: s.dataDir,
      scene: s.ctx.services.scene,
      map: s.ctx.services.map,
      map3d: s.map3d,
      autoRun: true,
      enabled: true,
    });
    const created = again.create(s.ctx.services.events.get(s.eventId)!, null, 'map3d');
    expect(created.ok).toBe(true);
    await drain(again);
    if (created.ok) expect(again.store.get(created.job.id)!.status).toBe('done');
    again.dispose();
  });
});

describe('recapVideo feature flag disabled', () => {
  it('defaults to disabled in createServices and publicConfig', async () => {
    const { openDb } = await import('../../db.js');
    const { createServices } = await import('../../services.js');
    const { createApp } = await import('../../app.js');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-video-flag-default-'));
    tmpDirs.push(dataDir);
    const services = createServices({ db: openDb(':memory:'), recap: { dataDir } });
    try {
      expect(services.video.enabled).toBe(false);
      const app = createApp(services);
      const cfgRes = await app.request(API.config);
      expect(cfgRes.status).toBe(200);
      expect(await cfgRes.json()).toMatchObject({ features: { recapVideo: false } });
      expect((await app.request(API.eventRecapVideos('any'))).status).toBe(404);
      expect((await app.request(API.eventRecapVideo('any', 'job'))).status).toBe(404);
      expect((await app.request(API.recapVideoFile('00000000-0000-4000-8000-000000000000'))).status).toBe(404);
    } finally {
      services.dispose();
    }
  });

  it('returns 404 feature_disabled on all video APIs even with valid credentials and existing files', async () => {
    const s = await scene({ autoRun: true, recapVideoEnabled: false });
    s.ended();

    const jobId = '11111111-1111-4111-8111-111111111111';
    const mp4 = path.join(s.dataDir, 'recap', 'videos', `${jobId}.mp4`);
    fs.mkdirSync(path.dirname(mp4), { recursive: true });
    fs.writeFileSync(mp4, 'FAKE-MP4');
    s.video.store.insert({
      id: jobId,
      eventId: s.eventId,
      riderId: null,
      template: 'map3d',
      photosKey: 'map3d:auto',
      status: 'queued',
      progress: null,
      error: null,
      createdAt: s.ctx.clock.now(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
    });
    s.video.store.markDone(jobId, s.ctx.clock.now(), 1000, 8, mp4);

    const expectDisabled = async (res: Response) => {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: { code: 'feature_disabled' } });
    };

    await expectDisabled(await s.create(s.cookie, { riderId: null }));
    await expectDisabled(await s.create(s.auth(s.a)));
    await expectDisabled(await s.ctx.app.request(API.eventRecapVideos(s.eventId), { headers: s.cookie }));
    await expectDisabled(await s.ctx.app.request(API.eventRecapVideos(s.eventId), { headers: s.auth(s.a) }));
    await expectDisabled(
      await s.ctx.app.request(`${API.eventRecapVideos(s.eventId)}?t=${s.host.links.spectatorToken}`),
    );
    await expectDisabled(await s.ctx.app.request(API.eventRecapVideo(s.eventId, jobId), { headers: s.cookie }));
    await expectDisabled(await s.ctx.app.request(API.eventRecapVideo(s.eventId, jobId), { headers: s.auth(s.a) }));
    await expectDisabled(await s.ctx.app.request(API.recapVideoFile(jobId), { headers: s.cookie }));
    await expectDisabled(await s.ctx.app.request(s.video.signedDownloadUrl(jobId)));
  });

  it('does not start queue, requeue rendering jobs, clean tmp, or run worker when disabled', async () => {
    const s = await scene({ autoRun: true, recapVideoEnabled: false });
    s.map3d.gated = false;
    s.ended();

    const tmpMarker = path.join(s.dataDir, 'recap', 'video-tmp', 'keep.txt');
    fs.mkdirSync(path.dirname(tmpMarker), { recursive: true });
    fs.writeFileSync(tmpMarker, 'keep');

    const renderingId = '33333333-3333-4333-8333-333333333333';
    s.video.store.insert({
      id: renderingId,
      eventId: s.eventId,
      riderId: null,
      template: 'map3d',
      photosKey: 'map3d:auto',
      status: 'queued',
      progress: null,
      error: null,
      createdAt: s.ctx.clock.now(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
    });
    s.video.store.markRendering(renderingId, s.ctx.clock.now());

    const queuedId = '44444444-4444-4444-8444-444444444444';
    s.video.store.insert({
      id: queuedId,
      eventId: s.eventId,
      riderId: null,
      template: 'cute',
      photosKey: 'cute-base',
      status: 'queued',
      progress: null,
      error: null,
      createdAt: s.ctx.clock.now() + 1,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      sizeBytes: null,
    });

    s.video.start();
    s.video.kick();
    await s.video.whenIdle();

    expect(s.video.store.get(renderingId)?.status).toBe('rendering');
    expect(s.video.store.get(queuedId)?.status).toBe('queued');
    expect(fs.existsSync(tmpMarker)).toBe(true);
    expect(s.map3d.calls).toHaveLength(0);
    expect(s.painted.baseCalls).toHaveLength(0);
  });
});

describe('waiting for map data (Overpass busy): background retry, auto-continue, cancel', () => {
  const fetchJob = async (s: Awaited<ReturnType<typeof scene>>, id: string) =>
    jobOf(await s.ctx.app.request(API.eventRecapVideo(s.eventId, id), { headers: s.cookie }));
  const cancel = (s: Awaited<ReturnType<typeof scene>>, id: string, headers: Record<string, string> = s.cookie) =>
    s.ctx.app.request(API.eventRecapVideoCancel(s.eventId, id), json({}, headers));
  const incomplete = { chunks: [], total: 5, failed: 2, error: 'Overpass 回應是網頁' };

  it('retry delay doubles from 30 s and is capped at 10 minutes', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(mapRetryDelayMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000]);
    expect(MAP_RETRY_MAX_MS).toBe(600_000);
  });

  it('shows attempt number and next retry time; keeps waiting with longer back-off while the data stays incomplete', async () => {
    const s = await scene({ autoRun: true });
    s.mapFetcher.result = incomplete;
    s.ended();
    const t0 = s.ctx.clock.now();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    let j = await fetchJob(s, job.id);
    expect(j).toMatchObject({ status: 'waiting_map', error: null, progress: null, queuePosition: null });
    expect(j.mapWait).toMatchObject({ attempt: 1, nextRetryAt: t0 + 30_000 });
    expect(j.mapWait?.message).toBe('公用地圖服務目前忙碌，系統會自動重試，資料齊了就會開始產生影片，不用一直按。');

    // 時間還沒到不會重試
    const calls = s.mapFetcher.calls;
    s.ctx.clock.set(t0 + 29_000);
    s.video.retryDueWaiting();
    await drain(s.video);
    expect(s.mapFetcher.calls).toBe(calls);

    // 到了重試、還是沒齊 → 第 2 次，等 60 秒
    s.ctx.clock.set(t0 + 31_000);
    s.video.retryDueWaiting();
    await drain(s.video);
    j = await fetchJob(s, job.id);
    expect(s.mapFetcher.calls).toBe(calls + 1);
    expect(j.status).toBe('waiting_map');
    expect(j.mapWait).toMatchObject({ attempt: 2, nextRetryAt: t0 + 31_000 + 60_000 });
    expect(s.map3d.calls).toHaveLength(0);
  });

  it('a retry that is due shows as "retrying now" (no countdown) until it succeeds', async () => {
    const s = await scene({ autoRun: false });
    s.mapFetcher.result = incomplete;
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    s.video.store.markWaitingMap(job.id, 3, s.ctx.clock.now() - 1, s.ctx.clock.now() - 100_000);
    expect(s.video.toJob(s.video.store.get(job.id)!).mapWait).toMatchObject({ attempt: 3, nextRetryAt: s.ctx.clock.now() - 1 });
    s.video.retryDueWaiting(); // autoRun 關著：只回到排隊
    const queued = s.video.toJob(s.video.store.get(job.id)!);
    expect(queued.status).toBe('queued');
    expect(queued.mapWait).toMatchObject({ attempt: 3, nextRetryAt: null });
    expect(queued.mapWait?.message).toContain('正在重試');
  });

  it('pressing generate again while waiting returns the same job (no duplicate)', async () => {
    const s = await scene({ autoRun: true });
    s.mapFetcher.result = incomplete;
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    const again = await s.create(s.cookie, { riderId: null });
    expect(again.status).toBe(200);
    expect((await jobOf(again)).id).toBe(job.id);
    expect(s.video.store.listByEvent(s.eventId)).toHaveLength(1);
  });

  it('waiting job does not block other jobs in the queue', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.mapFetcher.result = incomplete;
    s.ended();
    const first = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    expect((await fetchJob(s, first.id)).status).toBe('waiting_map');
    // 另一支（沒有路線需要的地圖，改走已經取齊的情境）可以照常處理：把地圖補齊後新工作先完成
    s.mapFetcher.result = { chunks: [], total: 5, failed: 0, error: null };
    const second = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    expect((await fetchJob(s, second.id)).status).toBe('done');
    expect((await fetchJob(s, first.id)).status).toBe('waiting_map');
  });

  it('host can cancel a waiting job: it fails with a clear reason and is never retried', async () => {
    const s = await scene({ autoRun: true });
    s.mapFetcher.result = incomplete;
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    const res = await cancel(s, job.id);
    expect(res.status).toBe(200);
    const cancelled = await jobOf(res);
    expect(cancelled).toMatchObject({ status: 'failed', error: MAP_WAIT_CANCELLED_MESSAGE, mapWait: null });
    const calls = s.mapFetcher.calls;
    s.mapFetcher.result = { chunks: [], total: 5, failed: 0, error: null };
    s.ctx.clock.set(s.ctx.clock.now() + 24 * 3600_000);
    s.video.retryDueWaiting();
    await drain(s.video);
    expect(s.mapFetcher.calls).toBe(calls);
    expect((await fetchJob(s, job.id)).status).toBe('failed');
    expect(s.map3d.calls).toHaveLength(0);
    // 已結束的工作不能再取消
    expect((await cancel(s, job.id)).status).toBe(409);
  });

  it('only the host can cancel; unknown job is 404', async () => {
    const s = await scene({ autoRun: true });
    s.mapFetcher.result = incomplete;
    s.ended();
    const job = await jobOf(await s.create(s.auth(s.a)));
    await drain(s.video);
    expect((await cancel(s, job.id, s.auth(s.a))).status).toBe(403);
    expect((await cancel(s, job.id, {})).status).toBe(401);
    expect((await cancel(s, 'nope')).status).toBe(404);
    expect((await fetchJob(s, job.id)).status).toBe('waiting_map');
  });

  it('cancelling a job that is rendering aborts it and keeps the cancel reason', async () => {
    const s = await scene({ autoRun: true });
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    for (let i = 0; i < 100 && s.map3d.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(s.map3d.calls).toHaveLength(1);
    const res = await cancel(s, job.id);
    expect(res.status).toBe(200);
    expect(s.map3d.calls[0]!.signal.aborted).toBe(true);
    s.map3d.release();
    await s.video.whenIdle();
    const j = await fetchJob(s, job.id);
    expect(j).toMatchObject({ status: 'failed', error: MAP_WAIT_CANCELLED_MESSAGE });
    expect(s.video.store.get(job.id)?.filePath).toBeNull();
  });

  it('gives up after waiting too long and tells the host to press generate again', async () => {
    const s = await scene({ autoRun: true });
    s.mapFetcher.result = incomplete;
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    s.ctx.clock.set(s.ctx.clock.now() + MAP_WAIT_GIVE_UP_MS + 1);
    s.video.retryDueWaiting();
    await drain(s.video);
    const j = await fetchJob(s, job.id);
    expect(j.status).toBe('failed');
    expect(j.error).toContain('停止等待');
    expect(j.error).toContain('再按一次');
  });

  it('after a server restart, a waiting job whose time has come continues by itself', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.mapFetcher.result = incomplete;
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.video);
    expect((await fetchJob(s, job.id)).status).toBe('waiting_map');
    s.mapFetcher.result = { chunks: [], total: 5, failed: 0, error: null };
    s.ctx.clock.set(s.ctx.clock.now() + 40_000);
    s.video.start();
    await drain(s.video);
    expect((await fetchJob(s, job.id)).status).toBe('done');
    s.video.dispose();
  });
});

describe('no-route map3d video', () => {
  async function noRouteSetup(eventOverrides: Record<string, unknown> = {}) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-noroute-video-'));
    tmpDirs.push(dataDir);
    const map3d = new FakeMap3dRenderer();
    map3d.gated = false;
    const mapFetcher = new FakeMapFetcher();
    const painted = new FakePaintedRenderer();
    const ctx = setup({
      recap: {
        dataDir,
        mapFetcher,
        terrainFetch: async () => new Response(new Uint8Array(FLAT_TERRAIN_PNG), { status: 200 }),
        osmFetcher: {
          nearFeatures: async () => ({ items: [], ok: true, error: null }),
          farFeatures: async () => ({ items: [], ok: true, error: null }),
          coastlines: async () => ({ lines: [], ok: true, error: null }),
          huananRoad: async () => ({ lines: [], ok: true, error: null }),
        },
      },
      mapData: { fetchImpl: async () => new Response(JSON.stringify({ elements: [] }), { status: 200, headers: { 'content-type': 'application/json' } }) },
      video: { map3d, painted, autoRun: true },
    });
    Object.assign(ctx.services.mapData, {
      areasOnly: async () => ({ areas: [], status: { source: 'overpass', state: 'ok', fetchedAt: 1, error: null } }),
      roadsOnly: async () => ({ roads: [], areas: [], sources: [{ source: 'overpass', state: 'ok', fetchedAt: 1, error: null }] }),
    });
    const host = await hostWithEvent(ctx, { routeId: null, ...eventOverrides });
    const a = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'LeaderA', shareMetrics: true });
    const b = await joinRider(ctx.app, host.event.id, host.links.riderInviteToken, { name: 'FarB', shareMetrics: false });
    const cookie = { cookie: host.cookie };
    const auth = (r: typeof a) => ({ authorization: `Bearer ${r.data.riderToken}` });
    const create = (headers: Record<string, string>, body: Record<string, unknown> = {}) =>
      ctx.app.request(API.eventRecapVideos(host.event.id), json({ template: 'map3d', ...body }, headers));
    const ended = () => ctx.clock.set(host.event.endsAt + 60_000);
    return { ctx, host, a, b, map3d, mapFetcher, cookie, auth, create, ended, dataDir };
  }

  function recordReplayTrack(
    ctx: ReturnType<typeof setup>,
    eventId: string,
    tStart: number,
    riders: Array<{ id: string; count: number; stepM: number; dyM: number; powerW?: number }>,
  ) {
    const maxCount = Math.max(...riders.map((r) => r.count));
    const samples: Array<{
      eventId: string;
      riderId: string;
      t: number;
      powerW: number | null;
      powerEstimated: boolean;
      speedKph: number | null;
      routeDistM: number | null;
      riddenM: number;
      eleM: number | null;
      lat: number;
      lng: number;
    }> = [];
    for (let i = 0; i < maxCount; i++) {
      const t = tStart + i * 5_000;
      const p: Array<[string, number, number, number | null]> = [];
      for (const r of riders) {
        if (i >= r.count) continue;
        const pos = offset(i * r.stepM, r.dyM);
        p.push([r.id, pos.lat, pos.lng, null]);
        samples.push({
          eventId,
          riderId: r.id,
          t,
          powerW: r.powerW ?? null,
          powerEstimated: false,
          speedKph: 28,
          routeDistM: null,
          riddenM: i * r.stepM,
          eleM: null,
          lat: pos.lat,
          lng: pos.lng,
        });
      }
      if (p.length > 0) ctx.services.replay.append(eventId, { t, p });
    }
    if (samples.length > 0) ctx.services.recap.store.appendSamples(samples);
  }

  it('derives group video route from leader track, personal route from own track, and respects shareMetrics=false', async () => {
    const s = await noRouteSetup();
    const { event } = s.host;
    // LeaderA 騎 1 km（dy=0），FarB 騎 2 km（dy=400 m）且 shareMetrics=false
    recordReplayTrack(s.ctx, event.id, event.startsAt + 10_000, [
      { id: s.a.data.rider.id, count: 25, stepM: 40, dyM: 0, powerW: 210 },
      { id: s.b.data.rider.id, count: 50, stepM: 40, dyM: 400, powerW: 260 },
    ]);
    // 指定 LeaderA 為領騎人
    expect(
      (await s.ctx.app.request(API.event(event.id), json({ leaderRiderId: s.a.data.rider.id }, s.cookie, 'PATCH'))).status,
    ).toBe(200);
    s.ended();

    const groupJob = await jobOf(await s.create(s.cookie, { riderId: null }));
    const personalB = await jobOf(await s.create(s.auth(s.b)));
    await drain(s.ctx.services.video);

    expect(s.map3d.calls).toHaveLength(2);
    const [groupCall, personalCall] = s.map3d.calls;

    // 團體版：路線來自 LeaderA（~960 m，dy=0），且附帶兩位車手各自的 riderTrails
    expect(groupCall!.riderId).toBeNull();
    expect(groupCall!.leaderRiderId).toBe(s.a.data.rider.id);
    expect(groupCall!.scene.route).not.toBeNull();
    const groupRouteLen = groupCall!.scene.route![groupCall!.scene.route!.length - 1]!.distM;
    expect(groupRouteLen).toBeGreaterThan(800);
    expect(groupRouteLen).toBeLessThan(1200);
    expect(groupCall!.scene.terrain).not.toBeNull();
    expect(groupCall!.map.riderTrails).toBeDefined();
    expect(groupCall!.map.riderTrails!.map((t) => t.riderId).sort()).toEqual(
      [s.a.data.rider.id, s.b.data.rider.id].sort(),
    );

    // 隱私：FarB 的 shareMetrics=false，在團體版與個人版場景中 powerW 皆為 null
    const trackBInGroup = groupCall!.scene.tracks.find((t) => t.riderId === s.b.data.rider.id);
    expect(trackBInGroup).toBeDefined();
    expect(trackBInGroup!.points.every((p) => p.powerW === null || p.powerW === undefined)).toBe(true);
    const trackAInGroup = groupCall!.scene.tracks.find((t) => t.riderId === s.a.data.rider.id);
    expect(trackAInGroup!.points.some((p) => p.powerW !== null && p.powerW !== undefined)).toBe(true);

    // 個人版（FarB）：路線來自 FarB 自己的軌跡（~1960 m，dy=400 m）
    expect(personalCall!.riderId).toBe(s.b.data.rider.id);
    const personalRouteLen = personalCall!.scene.route![personalCall!.scene.route!.length - 1]!.distM;
    expect(personalRouteLen).toBeGreaterThan(1700);
    expect(personalCall!.scene.route![0]!.lat).toBeCloseTo(offset(0, 400).lat, 4);

    // 兩個工作皆完成
    expect((await jobOf(await s.ctx.app.request(API.eventRecapVideo(event.id, groupJob.id), { headers: s.cookie }))).status).toBe('done');
    expect((await jobOf(await s.ctx.app.request(API.eventRecapVideo(event.id, personalB.id), { headers: s.auth(s.b) }))).status).toBe('done');
  });

  it('derives group video route from the farthest rider when leaderRiderId is not set', async () => {
    const s = await noRouteSetup();
    const { event } = s.host;
    recordReplayTrack(s.ctx, event.id, event.startsAt + 10_000, [
      { id: s.a.data.rider.id, count: 15, stepM: 40, dyM: 0 }, // ~560 m
      { id: s.b.data.rider.id, count: 40, stepM: 40, dyM: 300 }, // ~1560 m
    ]);
    s.ended();
    const groupJob = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.ctx.services.video);
    const done = await jobOf(await s.ctx.app.request(API.eventRecapVideo(event.id, groupJob.id), { headers: s.cookie }));
    expect(done.status).toBe('done');
    expect(s.map3d.calls).toHaveLength(1);
    const call = s.map3d.calls[0]!;
    // 路線應取較遠的 FarB（~1560 m，dy=300 m）
    expect(call.scene.route![0]!.lat).toBeCloseTo(offset(0, 300).lat, 4);
    expect(call.scene.route![call.scene.route!.length - 1]!.distM).toBeGreaterThan(1400);
  });

  it('passes the endpoint distance but only public positions to the 3D renderer', async () => {
    const s = await noRouteSetup({ privacyEndpointM: 300 });
    const { event } = s.host;
    recordReplayTrack(s.ctx, event.id, event.startsAt + 10_000, [
      { id: s.a.data.rider.id, count: 51, stepM: 40, dyM: 0 },
      { id: s.b.data.rider.id, count: 51, stepM: 40, dyM: 0 },
    ]);
    s.ended();
    await s.create(s.cookie, { riderId: null });
    await drain(s.ctx.services.video);
    const call = s.map3d.calls[0]!;
    expect(call.privacyEndpointM).toBe(300);
    expect(call.map.riderTrails).toHaveLength(2);
    for (const points of [
      call.scene.route!,
      ...call.scene.tracks.map(t => t.points),
      ...call.map.riderTrails!.flatMap(t => t.segments),
    ]) {
      expect(points.length).toBeGreaterThan(1);
      expect(points.every(p => p.lng > offset(300, 0).lng && p.lng < offset(1700, 0).lng)).toBe(true);
    }
  });

  it('uses privacy-masked tracks only and fails with a clear error when track points are insufficient', async () => {
    // 起終點隱藏 500 m：總長 600 m 遮完後不剩有效點 → 應清楚報錯、不造假
    const s = await noRouteSetup({ privacyEndpointM: 500 });
    const { event } = s.host;
    recordReplayTrack(s.ctx, event.id, event.startsAt + 10_000, [
      { id: s.a.data.rider.id, count: 15, stepM: 40, dyM: 0 }, // 總長 560 m，頭尾各遮 500 m → 全被遮掉
    ]);
    s.ended();
    const job = await jobOf(await s.create(s.cookie, { riderId: null }));
    await drain(s.ctx.services.video);
    const failed = await jobOf(await s.ctx.app.request(API.eventRecapVideo(event.id, job.id), { headers: s.cookie }));
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('軌跡');
    expect(s.map3d.calls).toHaveLength(0);
  });

  it('keeps planned-route events completely unchanged (no riderTrails attached)', async () => {
    const s = await scene({ autoRun: true });
    s.map3d.gated = false;
    s.ended();
    await s.create(s.cookie, { riderId: null });
    await drain(s.video);
    expect(s.map3d.calls).toHaveLength(1);
    expect(s.map3d.calls[0]!.map.riderTrails).toBeUndefined();
  });
});
