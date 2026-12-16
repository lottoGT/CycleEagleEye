import { Hono } from 'hono';
import {
  API,
  CreateEventRequest,
  UpdateEventRequest,
  type EventByTokenResponse,
  type HostEventSummary,
  type ReopenLinksResponse,
  type RideEvent,
} from '@cgel/shared';
import { linkExpiredError } from '../auth/eventAccess.js';
import { requireHost } from '../auth/hostSession.js';
import { apiError, pathParam, readJson } from '../errors.js';
import type { Services } from '../services.js';

const validRange = (e: Pick<RideEvent, 'startsAt' | 'endsAt'>) => e.endsAt > e.startsAt;

export function eventRoutes(s: Services) {
  const app = new Hono();
  const eventPath = API.event(':eventId');
  const linksPath = API.eventLinks(':eventId');
  const reopenPath = API.eventReopenLinks(':eventId');
  const finishPath = API.eventFinish(':eventId');
  const trashPath = API.eventTrash(':eventId');

  for (const path of [API.events, eventPath, linksPath, reopenPath, finishPath, trashPath]) {
    app.use(path, requireHost);
  }

  app.get(API.events, (c) => {
    const counts = s.riders.countByEvent();
    return c.json(
      s.events.list().map((e): HostEventSummary => ({ ...e, riderCount: counts.get(e.id) ?? 0 })),
    );
  });

  app.post(API.events, async (c) => {
    const body = await readJson(c, CreateEventRequest);
    if (!body.ok) return body.response;
    if (!validRange(body.data)) return apiError(c, 400, 'invalid_time_range', '結束時間必須晚於開始時間');
    if (body.data.leaderRiderId != null) {
      return apiError(c, 400, 'invalid_leader', '領騎人必須是這個活動的車手');
    }
    return c.json(s.events.create(body.data), 201);
  });

  app.get(eventPath, (c) => {
    const event = s.events.get(pathParam(c, 'eventId'));
    return event ? c.json(event) : apiError(c, 404, 'event_not_found', '找不到活動');
  });

  app.patch(eventPath, async (c) => {
    const id = pathParam(c, 'eventId');
    const cur = s.events.get(id);
    if (!cur) return apiError(c, 404, 'event_not_found', '找不到活動');
    const body = await readJson(c, UpdateEventRequest);
    if (!body.ok) return body.response;
    if (!validRange({ ...cur, ...body.data })) {
      return apiError(c, 400, 'invalid_time_range', '結束時間必須晚於開始時間');
    }
    if (body.data.leaderRiderId !== undefined && body.data.leaderRiderId !== null) {
      const leader = s.riders.get(body.data.leaderRiderId);
      if (!leader || leader.eventId !== id) {
        return apiError(c, 400, 'invalid_leader', '領騎人必須是這個活動的車手');
      }
    }
    const updated = s.events.update(id, body.data) as RideEvent;
    if (body.data.privacyEndpointM !== undefined && body.data.privacyEndpointM !== cur.privacyEndpointM) {
      s.scene.invalidate(id);
    }
    s.room.eventUpdated(id);
    return c.json(updated);
  });

  app.delete(eventPath, (c) => {
    const id = pathParam(c, 'eventId');
    s.simulator.stop(id);
    s.room.closeRoom(id);
    s.replay.deleteEvent(id);
    s.chat.deleteEvent(id);
    s.recap.deleteEvent(id);
    if (!s.events.delete(id)) return apiError(c, 404, 'event_not_found', '找不到活動');
    return c.body(null, 204);
  });

  app.get(linksPath, (c) => {
    const id = pathParam(c, 'eventId');
    const links = s.events.links(id);
    const externalLinksExpireAt = s.events.externalLinksExpireAt(id);
    return links && externalLinksExpireAt !== null
      ? c.json({ ...links, externalLinksExpireAt })
      : apiError(c, 404, 'event_not_found', '找不到活動');
  });

  app.post(linksPath, (c) => {
    const id = pathParam(c, 'eventId');
    const links = s.events.regenerateLinks(id);
    if (!links) return apiError(c, 404, 'event_not_found', '找不到活動');
    s.room.closeSpectators(id);
    return c.json({ ...links, externalLinksExpireAt: s.events.externalLinksExpireAt(id)! });
  });

  app.post(reopenPath, (c) => {
    const externalLinksExpireAt = s.events.reopenLinks(pathParam(c, 'eventId'));
    if (externalLinksExpireAt === null) return apiError(c, 404, 'event_not_found', '找不到活動');
    return c.json({ externalLinksExpireAt } satisfies ReopenLinksResponse);
  });

  app.post(finishPath, (c) => {
    const id = pathParam(c, 'eventId');
    const result = s.events.finish(id);
    if (!result.ok) {
      if (result.code === 'event_not_found') return apiError(c, 404, 'event_not_found', '找不到活動');
      return apiError(c, 409, 'event_not_started', '活動還沒開始，若要取消請移到垃圾桶');
    }
    if (result.changed) {
      s.simulator.stop(id);
      s.room.syncEventStatus(id);
    }
    return c.json(result.event);
  });

  app.post(trashPath, (c) => {
    const id = pathParam(c, 'eventId');
    const result = s.events.trash(id);
    if (!result.ok) {
      if (result.code === 'event_not_found') return apiError(c, 404, 'event_not_found', '找不到活動');
      return apiError(c, 409, 'event_live', '活動進行中，請先完成活動再移到垃圾桶');
    }
    if (result.changed) s.simulator.stop(id);
    return c.json(result.event);
  });

  app.delete(trashPath, (c) => {
    const id = pathParam(c, 'eventId');
    const result = s.events.restore(id);
    if (!result.ok) return apiError(c, 404, 'event_not_found', '找不到活動');
    return c.json(result.event);
  });

  // 公開：用邀請或觀戰 token 讀活動資訊
  app.get(API.eventByToken(':token'), (c) => {
    const found = s.events.findByToken(pathParam(c, 'token'));
    if (!found) return apiError(c, 404, 'link_not_found', '連結無效或已重新產生');
    if (s.events.isExternalLinkExpired(found.event.id)) return linkExpiredError(c);
    const route = found.event.routeId ? s.routes.getRoute(found.event.routeId) : null;
    const summary = route ? { name: route.name, distanceM: route.distanceM, ascentM: route.ascentM } : null;
    return c.json({ ...found, route: summary } satisfies EventByTokenResponse);
  });

  return app;
}
