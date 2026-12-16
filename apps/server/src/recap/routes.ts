import { Hono, type Context } from 'hono';
import {
  API,
  PatchRecapPhotoRequest,
  RECAP_PHOTO_MAX_BYTES,
  UploadRecapPhotoMeta,
  thinRoute,
  type RecapData,
  type RecapPhotosResponse,
} from '@cgel/shared';
import { eventAccessError, linkExpiredError, resolveEventAccess } from '../auth/eventAccess.js';
import { isHost } from '../auth/hostSession.js';
import { apiError, pathParam, readJson } from '../errors.js';
import type { Services } from '../services.js';
import { RECAP_RENDER_TOKEN_PARAM } from '@cgel/shared';

/** 表單開銷（欄位名稱、meta、邊界字串）的餘裕 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
/** 照片上傳路由自己的請求大小上限（取代一般的 256 KB／32 MB 上限） */
export const RECAP_UPLOAD_MAX_BODY_BYTES = RECAP_PHOTO_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;
/** 回顧資料的路線抽稀點數 */
const RECAP_ROUTE_MAX_POINTS = 2000;

const UPLOAD_PATH = /^\/api\/events\/[^/]+\/recap\/photos$/;
/** app.ts 用來判斷這個請求要套用照片上傳專屬的大小上限 */
export function isRecapPhotoUpload(c: Context): boolean {
  return c.req.method === 'POST' && UPLOAD_PATH.test(c.req.path);
}

const STATUS_BY_CODE = {
  ride_not_started: 409,
  recap_closed: 409,
  photo_limit_reached: 409,
  invalid_image: 400,
  photo_needs_location: 422,
} as const;

export function recapRoutes(s: Services) {
  const app = new Hono();
  const recap = s.recap;

  /** 影片產生器的渲染憑證 rt：只用在「讀 RecapData」與「讀照片列表／照片檔」，不受連結期限影響 */
  const renderGrantOf = (c: Context, eventId: string) => {
    const raw = c.req.query(RECAP_RENDER_TOKEN_PARAM);
    const grant = s.video.verifyRenderToken(raw);
    return grant && grant.eventId === eventId ? { grant, raw: raw! } : null;
  };

  /** 給影片產生器（rt）用的照片清單，把 rt 附在 imageUrl 後讓錄影瀏覽器不受對外連結過期限制 */
  const listPhotosFor = (eventId: string, renderToken: string | null) => {
    const photos = recap.listPhotos(eventId);
    if (!renderToken) return photos;
    const suffix = `&${RECAP_RENDER_TOKEN_PARAM}=${encodeURIComponent(renderToken)}`;
    return photos.map((p) => ({ ...p, imageUrl: `${p.imageUrl}${suffix}` }));
  };

  app.get(API.eventRecapPhotos(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const render = renderGrantOf(c, eventId);
    if (render) return c.json({ photos: listPhotosFor(eventId, render.raw) } satisfies RecapPhotosResponse);
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證');
    return c.json({ photos: recap.listPhotos(eventId) } satisfies RecapPhotosResponse);
  });

  app.post(API.eventRecapPhotos(':eventId'), async (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    // 先驗身分再讀 body：沒有資格的人不會讓伺服器去解析大檔案
    const viewer = resolveEventAccess(c, s, eventId);
    if (!viewer.ok) return eventAccessError(c, viewer.code, '需要車手或主辦人憑證');
    if (viewer.kind === 'spectator') return apiError(c, 403, 'forbidden', '觀戰者不能上傳照片');

    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return apiError(c, 400, 'bad_request', '必須是 multipart/form-data');
    }
    const image = form.get('image');
    const metaRaw = form.get('meta');
    if (!(image instanceof Blob) || typeof metaRaw !== 'string') {
      return apiError(c, 400, 'bad_request', '需要 image 與 meta 欄位');
    }
    if (image.type !== 'image/jpeg') return apiError(c, 400, 'invalid_image', '只接受 image/jpeg');
    if (image.size > RECAP_PHOTO_MAX_BYTES) {
      return apiError(c, 413, 'payload_too_large', `照片不可超過 ${Math.floor(RECAP_PHOTO_MAX_BYTES / 1024 / 1024)} MB`);
    }
    let metaJson: unknown;
    try {
      metaJson = JSON.parse(metaRaw);
    } catch {
      return apiError(c, 400, 'bad_request', 'meta 必須是 JSON');
    }
    const meta = UploadRecapPhotoMeta.safeParse(metaJson);
    if (!meta.success) return apiError(c, 400, 'bad_request', 'meta 格式錯誤', meta.error.issues);

    const bytes = new Uint8Array(await image.arrayBuffer());
    const result = recap.upload(
      event,
      viewer.kind === 'rider' ? { kind: 'rider', rider: viewer.rider } : { kind: 'host' },
      meta.data,
      bytes,
    );
    if (!result.ok) return apiError(c, STATUS_BY_CODE[result.code], result.code, result.message);
    return c.json(result.photo, 201);
  });

  /** 上傳者本人或主辦人才能改、刪 */
  const editablePhoto = (c: Context) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return { error: apiError(c, 404, 'event_not_found', '找不到活動') };
    const viewer = resolveEventAccess(c, s, eventId);
    if (!viewer.ok) return { error: eventAccessError(c, viewer.code, '需要車手或主辦人憑證') };
    const photo = recap.store.getPhoto(pathParam(c, 'photoId'));
    if (!photo || photo.eventId !== eventId) return { error: apiError(c, 404, 'photo_not_found', '找不到照片') };
    const mine = viewer.kind === 'rider' && photo.uploaderRiderId === viewer.rider.id;
    if (viewer.kind !== 'host' && !mine) return { error: apiError(c, 403, 'forbidden', '只有上傳者或主辦人可以修改照片') };
    return { event, photo };
  };

  app.patch(API.eventRecapPhoto(':eventId', ':photoId'), async (c) => {
    const found = editablePhoto(c);
    if (found.error) return found.error;
    const body = await readJson(c, PatchRecapPhotoRequest);
    if (!body.ok) return body.response;
    return c.json(recap.patchPhoto(found.event, found.photo, body.data));
  });

  app.delete(API.eventRecapPhoto(':eventId', ':photoId'), (c) => {
    const found = editablePhoto(c);
    if (found.error) return found.error;
    recap.deletePhoto(found.photo);
    return c.body(null, 204);
  });

  // 照片檔：主辦人 cookie、影片產生器 rt、或有效簽章（活動對外連結過期時簽章回 410）
  app.get('/api/recap/photos/:file', (c) => {
    const m = /^([0-9a-f-]{36})\.jpg$/.exec(pathParam(c, 'file'));
    if (!m) return apiError(c, 404, 'not_found', '找不到照片');
    const id = m[1]!;
    const photo = recap.store.getPhoto(id);
    if (!isHost(c)) {
      const grant = s.video.verifyRenderToken(c.req.query(RECAP_RENDER_TOKEN_PARAM));
      const renderAllowed = Boolean(photo && grant && grant.eventId === photo.eventId);
      if (!renderAllowed) {
        const sigState = recap.verifyImageSignature(id, c.req.query('exp'), c.req.query('sig'));
        if (sigState === 'invalid') return apiError(c, 403, 'invalid_signature', '照片網址無效或已過期');
        if (!photo) return apiError(c, 404, 'not_found', '找不到照片');
        if (s.events.isExternalLinkExpired(photo.eventId)) return linkExpiredError(c);
        if (sigState === 'expired') return apiError(c, 403, 'invalid_signature', '照片網址無效或已過期');
      }
    }
    if (!photo) return apiError(c, 404, 'not_found', '找不到照片');
    let data: Buffer;
    try {
      data = recap.readPhotoFile(photo);
    } catch {
      return apiError(c, 404, 'not_found', '找不到照片');
    }
    return new Response(new Uint8Array(data), {
      headers: {
        'content-type': 'image/jpeg',
        'content-length': String(data.length),
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  // 成績：只給車手本人與主辦人（主辦人要指定 riderId）。觀戰者一律 403
  app.get(API.eventRiderEffort(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const viewer = resolveEventAccess(c, s, eventId);
    if (!viewer.ok) return eventAccessError(c, viewer.code, '需要車手或主辦人憑證');
    if (viewer.kind === 'spectator') return apiError(c, 403, 'forbidden', '成績只給車手本人與主辦人');
    let riderId: string;
    if (viewer.kind === 'rider') {
      riderId = viewer.rider.id;
    } else {
      const q = c.req.query('riderId');
      if (!q) return apiError(c, 400, 'bad_request', '主辦人需要指定 riderId');
      if (s.riders.get(q)?.eventId !== eventId) return apiError(c, 404, 'rider_not_found', '找不到這位車手');
      riderId = q;
    }
    return c.json(recap.effort(event, riderId));
  });

  app.get(API.eventRecap(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const render = renderGrantOf(c, eventId);
    const access = render ? null : resolveEventAccess(c, s, eventId);
    if (!render && (!access || !access.ok)) {
      return eventAccessError(c, access?.ok === false ? access.code : 'unauthorized', '需要車手、觀戰或主辦人憑證');
    }
    const viewer = access && access.ok ? access : null;
    // rt：個人版只回該車手的成績，團體版不回成績
    let focusRiderId: string | null = render ? render.grant.riderId : null;
    if (viewer?.kind === 'rider') focusRiderId = viewer.rider.id;
    if (viewer?.kind === 'host') {
      const q = c.req.query('riderId');
      if (q) {
        if (s.riders.get(q)?.eventId !== eventId) return apiError(c, 404, 'rider_not_found', '找不到這位車手');
        focusRiderId = q;
      }
    }
    const route = event.routeId ? s.routes.getRoute(event.routeId) : null;
    const thin = route && route.points.length >= 2 ? thinRoute(route, RECAP_ROUTE_MAX_POINTS) : null;
    const markers = recap.markerBoards(event);
    const payload: RecapData & { leaderRiderId?: string | null } = {
      event: { id: event.id, title: event.title, startsAt: event.startsAt, endsAt: event.endsAt },
      route: thin ? thin.points.map((p) => ({ lat: p.lat, lng: p.lng, eleM: p.eleM, distM: p.distM })) : null,
      riders: s.riders.listByEvent(eventId).map((r) => ({ id: r.id, name: r.name, color: r.color, avatarId: r.avatarId })),
      frames: recap.publicFrames(event),
      photos: listPhotosFor(eventId, render ? render.raw : null),
      focusRiderId,
      effort: focusRiderId ? recap.effort(event, focusRiderId) : null,
      markers,
      ...(event.leaderRiderId ? { leaderRiderId: event.leaderRiderId } : {}),
    };
    return c.json(payload);
  });

  return app;
}
