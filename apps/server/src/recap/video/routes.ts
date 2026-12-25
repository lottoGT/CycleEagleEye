import fs from 'node:fs';
import { Hono, type MiddlewareHandler } from 'hono';
import { API, CreateRecapVideoRequest, type RecapVideoJob, type RecapVideosResponse } from '@cgel/shared';
import { eventAccessError, linkExpiredError, resolveEventAccess } from '../../auth/eventAccess.js';
import { isHost } from '../../auth/hostSession.js';
import { apiError, pathParam, readJson } from '../../errors.js';
import type { Services } from '../../services.js';

const STATUS_BY_CODE = {
  ride_not_ended: 409,
  recap_base_not_ready: 409,
  video_template_unavailable: 400,
  video_queue_full: 429,
  video_tools_not_ready: 503,
} as const;

export function videoRoutes(s: Services) {
  const app = new Hono();
  const video = s.video;
  const requireEnabled: MiddlewareHandler = async (c, next) => {
    if (!video.enabled) return apiError(c, 404, 'feature_disabled', '紀念影片功能尚未開放');
    return next();
  };

  app.post(API.eventRecapVideos(':eventId'), requireEnabled, async (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const actor = resolveEventAccess(c, s, eventId);
    if (!actor.ok) return eventAccessError(c, actor.code, '需要車手或主辦人憑證');
    if (actor.kind === 'spectator') return apiError(c, 403, 'forbidden', '觀戰者不能產生影片');
    const body = await readJson(c, CreateRecapVideoRequest);
    if (!body.ok) return body.response;

    let riderId: string | null;
    if (actor.kind === 'rider') {
      if (body.data.riderId !== undefined && body.data.riderId !== actor.rider.id) {
        return apiError(c, 403, 'forbidden', '車手只能產生自己的影片');
      }
      riderId = actor.rider.id;
    } else {
      riderId = body.data.riderId ?? null;
      if (riderId !== null && s.riders.get(riderId)?.eventId !== eventId) {
        return apiError(c, 404, 'rider_not_found', '找不到這位車手');
      }
    }
    const result = video.create(event, riderId, body.data.template);
    if (!result.ok) return apiError(c, STATUS_BY_CODE[result.code], result.code, result.message);
    return c.json(video.toJob(result.job) satisfies RecapVideoJob, result.reused ? 200 : 201);
  });

  app.get(API.eventRecapVideos(':eventId'), requireEnabled, (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const actor = resolveEventAccess(c, s, eventId);
    if (!actor.ok) return eventAccessError(c, actor.code, '需要車手、觀戰或主辦人憑證');
    if (actor.kind === 'spectator') {
      // 觀戰者只能看到已完成的公版（riderId === null 的 3D 地圖版、手繪版與舊的衛星空拍版），不可看到個人版或未完成工作
      const jobs = video.store
        .listByEvent(eventId)
        .filter((r) => r.riderId === null && r.status === 'done')
        .map((r) => video.toJob(r))
        .filter((j) => j.downloadUrl !== null);
      return c.json({ jobs } satisfies RecapVideosResponse);
    }
    const rows =
      actor.kind === 'rider'
        ? video.store.listByEventForRider(eventId, actor.rider.id)
        : video.store.listByEvent(eventId);
    return c.json({ jobs: rows.map((r) => video.toJob(r)) } satisfies RecapVideosResponse);
  });

  app.get(API.eventRecapVideo(':eventId', ':jobId'), requireEnabled, (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const actor = resolveEventAccess(c, s, eventId);
    if (!actor.ok) return eventAccessError(c, actor.code, '需要車手或主辦人憑證');
    if (actor.kind === 'spectator') return apiError(c, 403, 'forbidden', '觀戰者不能查看影片工作');
    const row = video.store.get(pathParam(c, 'jobId'));
    if (!row || row.eventId !== eventId) return apiError(c, 404, 'video_not_found', '找不到影片工作');
    const isPublicBase = row.riderId === null;
    if (actor.kind === 'rider' && row.riderId !== actor.rider.id && !isPublicBase) {
      return apiError(c, 404, 'video_not_found', '找不到影片工作');
    }
    return c.json(video.toJob(row) satisfies RecapVideoJob);
  });

  // 取消：只有主辦人。等待地圖資料、排隊或產生中的工作都可以取消，取消後不會再自動重試
  app.post(API.eventRecapVideoCancel(':eventId', ':jobId'), requireEnabled, (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const actor = resolveEventAccess(c, s, eventId);
    if (!actor.ok) return eventAccessError(c, actor.code, '需要主辦人憑證');
    if (actor.kind !== 'host') return apiError(c, 403, 'forbidden', '只有主辦人可以取消影片');
    const row = video.store.get(pathParam(c, 'jobId'));
    if (!row || row.eventId !== eventId) return apiError(c, 404, 'video_not_found', '找不到影片工作');
    const result = video.cancel(row.id);
    if (!result.ok) return apiError(c, result.code === 'video_not_found' ? 404 : 409, result.code, result.message);
    return c.json(video.toJob(result.job) satisfies RecapVideoJob);
  });

  // MP4：主辦人 cookie 不受期限限制；對外簽章網址在活動連結過期後回 410，無效或逾時簽章回 404
  app.get('/api/recap/videos/:file', requireEnabled, (c) => {
    const m = /^([0-9a-f-]{36})\.mp4$/.exec(pathParam(c, 'file'));
    if (!m) return apiError(c, 404, 'not_found', '找不到影片');
    const id = m[1]!;
    const row = video.store.get(id);
    if (!isHost(c)) {
      const sigState = video.verifyDownloadSignature(id, c.req.query('exp'), c.req.query('sig'));
      if (sigState === 'invalid') return apiError(c, 404, 'not_found', '找不到影片');
      if (row && s.events.isExternalLinkExpired(row.eventId)) return linkExpiredError(c);
      if (sigState === 'expired') return apiError(c, 404, 'not_found', '找不到影片');
    }
    if (!row || row.status !== 'done') return apiError(c, 404, 'not_found', '找不到影片');
    const file = video.resolveVideoPath(row);
    if (!fs.existsSync(file)) {
      if (video.isStorageVolumeUnavailable(file)) {
        return apiError(c, 409, 'video_storage_unavailable', '影片所在的存放磁碟未連接，請確認外接硬碟已接上後再試');
      }
      return apiError(c, 404, 'not_found', '找不到影片');
    }
    const size = fs.statSync(file).size;
    const headers: Record<string, string> = {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename="recap-${id.slice(0, 8)}.mp4"`,
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '');
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, size - Number(range[2]));
      }
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
      }
      status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['content-length'] = String(end - start + 1);
    const stream = fs.createReadStream(file, { start, end });
    const web = new ReadableStream<Uint8Array>({
      start(controller) {
        stream.on('data', (chunk) => controller.enqueue(new Uint8Array(chunk as Buffer)));
        stream.on('end', () => controller.close());
        stream.on('error', (err) => controller.error(err));
      },
      cancel() {
        stream.destroy();
      },
    });
    return new Response(web, { status, headers });
  });

  return app;
}
