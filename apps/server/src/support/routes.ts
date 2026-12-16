import { Hono, type Context } from 'hono';
import {
  API, MAX_SUPPORT_VEHICLES, SupportJoinRequest, SupportNameRequest, SupportPosition,
  SupportSharingRequest, type SupportJoinResponse,
} from '@cgel/shared';
import { eventAccessError, linkExpiredError } from '../auth/eventAccess.js';
import { requireHost } from '../auth/hostSession.js';
import { apiError, bearerToken, pathParam, readJson } from '../errors.js';
import type { Services } from '../services.js';
import { supportAccess } from './access.js';
import { trackerSettings } from '../traccar/settings.js';

export function supportRoutes(s: Services) {
  const app = new Hono();
  const store = s.room.support;
  const collection = API.supportVehicles(':eventId');
  const item = API.supportVehicle(':eventId', ':id');
  const missing = (c: Context) => apiError(c, 404, 'support_not_found', '找不到補給車');

  app.get(collection, requireHost, c => {
    const id = pathParam(c, 'eventId');
    const event = s.events.get(id);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    if (event.status === 'ended') store.clear(id);
    c.header('cache-control', 'no-store');
    return c.json(store.list(id, s.clock()));
  });
  app.post(collection, requireHost, async c => {
    const body = await readJson(c, SupportNameRequest);
    if (!body.ok) return body.response;
    const id = pathParam(c, 'eventId');
    if (!s.events.get(id)) return apiError(c, 404, 'event_not_found', '找不到活動');
    const invite = store.create(id, body.data.name, s.clock());
    if (!invite) return apiError(c, 409, 'support_full', `每場最多 ${MAX_SUPPORT_VEHICLES} 台補給車`);
    c.header('cache-control', 'no-store');
    return c.json(invite, 201);
  });
  app.patch(item, requireHost, async c => {
    const body = await readJson(c, SupportNameRequest);
    if (!body.ok) return body.response;
    const eventId = pathParam(c, 'eventId');
    if (!store.rename(eventId, pathParam(c, 'id'), body.data.name)) return missing(c);
    s.room.notifyChanged(eventId);
    return c.body(null, 204);
  });
  app.delete(item, requireHost, c => {
    const eventId = pathParam(c, 'eventId');
    const id = pathParam(c, 'id');
    if (!store.remove(eventId, id)) return missing(c);
    s.room.closeSupport(eventId, id);
    return c.body(null, 204);
  });

  app.post(API.supportJoin, async c => {
    const body = await readJson(c, SupportJoinRequest);
    if (!body.ok) return body.response;
    const vehicle = store.invited(body.data.inviteToken);
    const event = vehicle && s.events.get(vehicle.eventId);
    if (!vehicle || !event) return apiError(c, 401, 'unauthorized', '補給車邀請已失效，請向主辦人索取新連結');
    if (s.events.isExternalLinkExpired(event.id)) return linkExpiredError(c);
    const points = event.routeId ? s.routes.getRoute(event.routeId)?.points ?? [] : [];
    const { supportToken, trackerId } = store.exchange(vehicle);
    s.room.closeSupport(event.id, vehicle.id);
    c.header('cache-control', 'no-store');
    return c.json({ ...vehicle, supportToken, ...trackerSettings(c, trackerId), endsAt: event.endsAt, points } satisfies SupportJoinResponse);
  });

  // 僅這五個活動端點接受補給車 Bearer，其他身分交回原本的 mapDataRoutes。
  // 直接使用同一個 MapData 實例，無須把觀戰憑證發給補給車。
  const md = s.mapData;
  const queries = [
    [API.eventPois, 'pois'],
    [API.eventCctv, 'cameras'],
    [API.eventRoadAlerts, 'roadAlerts'],
    [API.eventTraffic, 'traffic'],
    [API.eventWeather, 'weather'],
  ] as const;
  for (const [path, query] of queries) {
    app.get(path(':eventId'), async (c, next) => {
      const eventId = pathParam(c, 'eventId');
      const access = supportAccess(c, s, eventId);
      if (!access) return next();
      if (!access.ok) return eventAccessError(c, access.code, '補給車憑證無效');
      const event = s.events.get(eventId);
      const route = event?.routeId && s.routes.getRoute(event.routeId);
      if (!event || !route) return apiError(c, 404, 'route_not_found', '這個活動沒有路線');
      if (route.points.length < 2) return apiError(c, 422, 'route_too_short', '路線至少要有兩個點');
      const now = s.clock();
      const result = query === 'weather'
        ? await md[query](route.points, now >= event.endsAt ? now : event.startsAt)
        : await md[query](route.points);
      return c.json(result);
    });
  }

  function authorize(c: Context) {
    const vehicle = store.authenticate(bearerToken(c));
    const event = vehicle && s.events.get(vehicle.eventId);
    if (!vehicle || !event) return apiError(c, 401, 'unauthorized', '連結已失效或已在其他頁面開啟');
    if (s.events.isExternalLinkExpired(event.id)) return linkExpiredError(c);
    if (event.status === 'ended') return apiError(c, 409, 'ride_ended', '活動已結束，已停止定位');
    return vehicle;
  }

  app.post(API.supportSharing, async c => {
    const body = await readJson(c, SupportSharingRequest);
    if (!body.ok) return body.response;
    const vehicle = authorize(c);
    if (vehicle instanceof Response) return vehicle;
    store.setSharing(vehicle, body.data.sharing, s.clock());
    s.room.notifyChanged(vehicle.eventId);
    return c.body(null, 204);
  });
  app.post(API.supportPosition, async c => {
    const body = await readJson(c, SupportPosition);
    if (!body.ok) return body.response;
    const vehicle = authorize(c);
    if (vehicle instanceof Response) return vehicle;
    const result = store.report(vehicle, body.data, s.clock());
    if (result === 'offline') return apiError(c, 409, 'offline', '補給車尚未開啟分享');
    if (result === 'stale') return apiError(c, 409, 'stale', '定位已過期，請檢查手機時間與定位訊號');
    s.room.notifyChanged(vehicle.eventId);
    return c.body(null, 204);
  });
  return app;
}
