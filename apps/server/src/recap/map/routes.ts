import { Hono, type Context } from 'hono';
import { API, RECAP_RENDER_TOKEN_PARAM } from '@cgel/shared';
import { isHost } from '../../auth/hostSession.js';
import { safeEqual } from '../../auth/safeEqual.js';
import { apiError, pathParam } from '../../errors.js';
import { riderFromBearer } from '../../riders/routes.js';
import type { Services } from '../../services.js';

/**
 * GET API.eventRecapMap：3D 地圖版紀念影片的地圖圖層（RecapMapLayer）。權限與 eventRecapScene 相同：
 * 只給主辦人 cookie 與影片產生器的渲染憑證 ?rt=；車手與觀戰者 403，沒有憑證 401。
 * 活動結束後才回（409 ride_not_ended）；沒有路線 404 route_not_found；
 * 地圖資料沒有取齊 503 map_incomplete（已取得的區段會保留，稍後重試只補缺的），不回殘缺資料冒充完整。
 */
export function recapMapRoutes(s: Services) {
  const app = new Hono();

  const hasRenderGrant = (c: Context, eventId: string) => {
    const grant = s.video.verifyRenderToken(c.req.query(RECAP_RENDER_TOKEN_PARAM));
    return grant !== null && grant.eventId === eventId;
  };

  app.get(API.eventRecapMap(':eventId'), async (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    if (!isHost(c) && !hasRenderGrant(c, eventId)) {
      const t = c.req.query('t');
      const viewer = riderFromBearer(c, s, eventId) || (t && safeEqual(t, s.events.links(eventId)?.spectatorToken));
      return viewer
        ? apiError(c, 403, 'forbidden', '地圖圖層只給主辦人與影片產生器')
        : apiError(c, 401, 'unauthorized', '需要主辦人憑證');
    }
    if (s.clock() < event.endsAt) return apiError(c, 409, 'ride_not_ended', '活動還沒結束，結束後才有地圖圖層');
    const built = await s.map.layer(event);
    if (!built) return apiError(c, 404, 'route_not_found', '這場活動沒有路線，沒有地圖圖層');
    if (!built.complete) {
      return apiError(
        c,
        503,
        'map_incomplete',
        `地圖資料還沒取齊（${built.chunksTotal - built.chunksFailed}/${built.chunksTotal} 段），請稍後再試`,
      );
    }
    c.header('x-recap-map-cache', built.cached ? 'hit' : 'miss');
    return c.json(built.layer);
  });

  return app;
}
