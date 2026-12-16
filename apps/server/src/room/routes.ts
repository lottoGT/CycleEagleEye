import { Hono } from 'hono';
import { API, TelemetryBatchRequest, thinRoute, type ReplayLog, type TelemetryBatchResponse } from '@cgel/shared';
import { eventAccessError, linkExpiredError, resolveEventAccess } from '../auth/eventAccess.js';
import { apiError, pathParam, readJson } from '../errors.js';
import { filterReplayFramesForPrivacy } from '../privacy/filter.js';
import { riderFromBearer } from '../riders/routes.js';
import type { Services } from '../services.js';
import { dashRoutes } from './dash.js';
import { eventRouteFileRoutes } from './routeFile.js';

const REJECT_MESSAGES = {
  event_not_found: [404, '找不到活動'],
  ride_not_live: [409, '活動還沒開始（開始前 30 分鐘才接受定位）'],
  ride_ended: [409, '活動已結束，請停止定位'],
  rider_finished: [409, '你已完成約騎，已停止接收位置'],
} as const;

export function roomRoutes(s: Services) {
  const app = new Hono();

  app.post(API.telemetry(':eventId'), async (c) => {
    const rider = riderFromBearer(c, s, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要車手 token');
    if (s.events.isExternalLinkExpired(rider.eventId)) return linkExpiredError(c);
    const body = await readJson(c, TelemetryBatchRequest);
    if (!body.ok) return body.response;
    const result = s.room.ingest(rider, body.data.reports);
    if (!result.ok) {
      const [status, message] = REJECT_MESSAGES[result.code];
      return apiError(c, status, result.code, message);
    }
    return c.json({ accepted: result.accepted, status: result.status } satisfies TelemetryBatchResponse);
  });

  // 車手（Bearer）、觀戰者（?t=）、主辦人（cookie）都可以讀；心率功率依身分遮蔽
  app.get(API.snapshot(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證');
    const viewer = access.kind === 'rider' ? access.rider.id : null;
    return c.json(s.room.snapshotFor(eventId, viewer));
  });

  // 重播軌跡：和快照同樣的憑證。只有位置與里程，不含心率、功率，並套用起終點與自訂隱私區過濾
  app.get(API.eventReplay(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證');
    const raw = s.replay.load(eventId);
    const frames = filterReplayFramesForPrivacy(
      raw.frames,
      event,
      s.riders.listByEvent(eventId),
      s.privacy.getSettingsByEvent(eventId),
    );
    const log: ReplayLog = { ...raw, frames };
    return c.json(log);
  });

  // 路線本身的 API 只給主辦人；車手與觀戰者只能透過所屬活動讀到那一條路線
  app.get(API.eventRoute(':eventId'), (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證');
    const route = event.routeId ? s.routes.getRoute(event.routeId) : null;
    if (!route) return apiError(c, 404, 'route_not_found', '這個活動沒有路線');
    const maxPointsRaw = c.req.query('maxPoints');
    if (maxPointsRaw !== undefined) {
      const maxPoints = Number(maxPointsRaw);
      if (!Number.isInteger(maxPoints) || maxPoints < 2 || maxPoints > 100_000) {
        return apiError(c, 400, 'bad_request', 'maxPoints 必須是 2 到 100000 的整數');
      }
      return c.json(thinRoute(route, maxPoints));
    }
    return c.json(route);
  });

  app.route('/', dashRoutes(s));
  app.route('/', eventRouteFileRoutes(s));

  return app;
}
