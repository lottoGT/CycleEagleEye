/**
 * map-data 的 HTTP 路由。
 * - 主辦人：路線（routeId）、編輯中的路線（draft）、熱門補給點的新增修改刪除
 * - 車手、觀戰者、主辦人：活動範圍的補給點、CCTV、天氣（憑證規則與 API.eventRoute 相同）
 * - CCTV 單張畫面：簽章網址（三種身分都從清單拿到），或主辦人 cookie
 */
import { Hono, type Context } from 'hono';
import {
  API,
  DraftCorridorRequest,
  FavoritePoiInput,
  NEARBY_CCTV_DEFAULT_RADIUS_M,
  NEARBY_CCTV_MAX_RADIUS_M,
  type Route,
  type RoutePoint,
} from '@cgel/shared';
import { eventAccessError, resolveEventAccess } from '../auth/eventAccess.js';
import { isHost, requireHost } from '../auth/hostSession.js';
import { apiError, pathParam, readJson } from '../errors.js';
import type { Services } from '../services.js';
import { UpstreamError } from './http.js';
import { draftToRoutePoints, type MapData } from './service.js';

/** 天氣的出發時間：?at= 必須是合理的 epoch 毫秒 */
function departAtParam(c: Context, fallback: number): number | null {
  const raw = c.req.query('at');
  if (raw === undefined) return fallback;
  const at = Number(raw);
  return Number.isFinite(at) && at > 1e12 && at < 1e13 ? at : null;
}

export function mapDataRoutes(s: Services, md: MapData) {
  const app = new Hono();

  type Loaded = { ok: true; route: Route; departAt: number } | { ok: false; res: Response };

  const hostRoute = (c: Context): Loaded => {
    const route = s.routes.getRoute(pathParam(c, 'routeId'));
    if (!route) return { ok: false, res: apiError(c, 404, 'route_not_found', '找不到路線') };
    const departAt = departAtParam(c, s.clock());
    if (departAt === null) return { ok: false, res: apiError(c, 400, 'bad_request', 'at 必須是 epoch 毫秒') };
    return { ok: true, route, departAt };
  };

  const eventRoute = (c: Context): Loaded => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return { ok: false, res: apiError(c, 404, 'event_not_found', '找不到活動') };
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return { ok: false, res: eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證') };
    const route = event.routeId ? s.routes.getRoute(event.routeId) : null;
    if (!route) return { ok: false, res: apiError(c, 404, 'route_not_found', '這個活動沒有路線') };
    // 已結束的活動看現在的天氣；其他以活動開始時間為出發時間
    const departAt = s.clock() >= event.endsAt ? s.clock() : event.startsAt;
    return { ok: true, route, departAt };
  };

  const tooShort = (c: Context, points: readonly RoutePoint[]) =>
    points.length < 2 ? apiError(c, 422, 'route_too_short', '路線至少要有兩個點') : null;

  // ───── 補給點 ─────
  app.get(API.routePois(':routeId'), requireHost, async (c) => {
    const r = hostRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.pois(r.route.points));
  });
  app.get(API.eventPois(':eventId'), async (c) => {
    const r = eventRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.pois(r.route.points));
  });
  app.post(API.draftPois, requireHost, async (c) => {
    const body = await readJson(c, DraftCorridorRequest);
    if (!body.ok) return body.response;
    return c.json(await md.pois(draftToRoutePoints(body.data.points)));
  });

  // ───── 沿線路名與鄉鎮市區 ─────
  app.get(API.routeRoadLabels(':routeId'), requireHost, async (c) => {
    const r = hostRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.roadLabels(r.route.points));
  });
  app.get(API.eventRoadLabels(':eventId'), async (c) => {
    const r = eventRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.roadLabels(r.route.points));
  });
  app.post(API.draftRoadLabels, requireHost, async (c) => {
    const body = await readJson(c, DraftCorridorRequest);
    if (!body.ok) return body.response;
    return c.json(await md.roadLabels(draftToRoutePoints(body.data.points)));
  });

  // ───── 道路管制與即時事件（主辦人查路線／草稿；活動層級三種身分皆可讀） ─────
  app.get(API.routeRoadAlerts(':routeId'), requireHost, async (c) => {
    const r = hostRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.roadAlerts(r.route.points));
  });
  app.get(API.eventRoadAlerts(':eventId'), async (c) => {
    const r = eventRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.roadAlerts(r.route.points));
  });
  app.post(API.draftRoadAlerts, requireHost, async (c) => {
    const body = await readJson(c, DraftCorridorRequest);
    if (!body.ok) return body.response;
    return c.json(await md.roadAlerts(draftToRoutePoints(body.data.points)));
  });

  // ───── 活動即時車流（觀戰者 ?t=、車手 Bearer、主辦人 cookie 皆可讀） ─────
  app.get(API.eventTraffic(':eventId'), async (c) => {
    const r = eventRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.traffic(r.route.points));
  });

  // ───── CCTV ─────
  app.get(API.routeCctv(':routeId'), requireHost, async (c) => {
    const r = hostRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.cameras(r.route.points));
  });
  app.get(API.eventCctv(':eventId'), async (c) => {
    const r = eventRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.cameras(r.route.points));
  });
  app.get(API.eventCctvNear(':eventId'), async (c) => {
    const eventId = pathParam(c, 'eventId');
    if (!s.events.get(eventId)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證');
    const lat = Number(c.req.query('lat'));
    const lng = Number(c.req.query('lng'));
    const r = c.req.query('radiusM');
    const radiusM = r === undefined ? NEARBY_CCTV_DEFAULT_RADIUS_M : Number(r);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return apiError(c, 400, 'bad_request', 'lat、lng 必須是合法的經緯度');
    }
    if (!Number.isFinite(radiusM) || radiusM <= 0 || radiusM > NEARBY_CCTV_MAX_RADIUS_M) {
      return apiError(c, 400, 'bad_request', `radiusM 必須在 0 到 ${NEARBY_CCTV_MAX_RADIUS_M} 之間`);
    }
    return c.json(await md.camerasNearPoint(lat, lng, radiusM));
  });
  app.post(API.draftCctv, requireHost, async (c) => {
    const body = await readJson(c, DraftCorridorRequest);
    if (!body.ok) return body.response;
    return c.json(await md.cameras(draftToRoutePoints(body.data.points)));
  });

  // ───── 天氣 ─────
  app.get(API.routeWeather(':routeId'), requireHost, async (c) => {
    const r = hostRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.weather(r.route.points, r.departAt));
  });
  app.get(API.eventWeather(':eventId'), async (c) => {
    const r = eventRoute(c);
    if (!r.ok) return r.res;
    return tooShort(c, r.route.points) ?? c.json(await md.weather(r.route.points, r.departAt));
  });
  app.post(API.draftWeather, requireHost, async (c) => {
    const body = await readJson(c, DraftCorridorRequest);
    if (!body.ok) return body.response;
    return c.json(await md.weather(draftToRoutePoints(body.data.points), body.data.departAt ?? s.clock()));
  });

  // ───── 熱門補給點 ─────
  app.get(API.favoritePois, requireHost, (c) => c.json(md.favorites.list()));
  app.post(API.favoritePois, requireHost, async (c) => {
    const body = await readJson(c, FavoritePoiInput);
    if (!body.ok) return body.response;
    return c.json(md.favorites.create(body.data), 201);
  });
  app.patch(API.favoritePoi(':id'), requireHost, async (c) => {
    const body = await readJson(c, FavoritePoiInput.partial());
    if (!body.ok) return body.response;
    const updated = md.favorites.update(pathParam(c, 'id'), body.data);
    return updated ? c.json(updated) : apiError(c, 404, 'not_found', '找不到這個補給點');
  });
  app.delete(API.favoritePoi(':id'), requireHost, (c) => {
    return md.favorites.delete(pathParam(c, 'id')) ? c.body(null, 204) : apiError(c, 404, 'not_found', '找不到這個補給點');
  });

  // ───── CCTV 單張畫面與即時串流 ─────
  app.get(API.cctvSnapshot(':cameraId'), async (c) => {
    const id = pathParam(c, 'cameraId');
    if (!isHost(c) && !md.cctv.verify(id, c.req.query('exp'), c.req.query('sig'))) {
      return apiError(c, 403, 'forbidden', '畫面網址無效或已過期，請重新整理');
    }
    try {
      const frame = await md.cctv.frame(id);
      return c.body(frame.bytes as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'private, max-age=4',
        'X-Captured-At': String(frame.capturedAt),
      });
    } catch (err) {
      if (err instanceof UpstreamError && err.status === 404) return apiError(c, 404, 'camera_not_found', '找不到這支攝影機');
      const message = err instanceof UpstreamError ? err.message : '攝影機沒有回應';
      return apiError(c, 502, 'cctv_unavailable', `目前無法取得畫面（${message}）`);
    }
  });

  app.get(API.cctvStream(':cameraId'), async (c) => {
    const id = pathParam(c, 'cameraId');
    if (!isHost(c) && !md.cctv.verify(id, c.req.query('exp'), c.req.query('sig'))) {
      return apiError(c, 403, 'forbidden', '畫面網址無效或已過期，請重新整理');
    }
    try {
      const handle = await md.cctv.openStream(id, c.req.raw.signal);
      return new Response(handle.stream, {
        status: 200,
        headers: {
          'Content-Type': handle.contentType,
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache',
          'X-Accel-Buffering': 'no',
        },
      });
    } catch (err) {
      if (err instanceof UpstreamError && err.status === 404) return apiError(c, 404, 'camera_not_found', err.message);
      if (err instanceof UpstreamError && err.status === 503) return apiError(c, 503, 'cctv_busy', err.message);
      const message = err instanceof UpstreamError ? err.message : '攝影機沒有回應';
      return apiError(c, 502, 'cctv_unavailable', `目前無法取得即時畫面（${message}）`);
    }
  });

  return app;
}
