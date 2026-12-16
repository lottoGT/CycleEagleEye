import { Hono, type Context } from 'hono';
import { API, RECAP_RENDER_TOKEN_PARAM } from '@cgel/shared';
import { isHost } from '../../auth/hostSession.js';
import { safeEqual } from '../../auth/safeEqual.js';
import { apiError, pathParam } from '../../errors.js';
import { riderFromBearer } from '../../riders/routes.js';
import type { Services } from '../../services.js';

/**
 * GET API.eventRecapScene：團騎紀念片的場景資料。
 * 只給主辦人 cookie 與影片產生器的渲染憑證 ?rt=；車手與觀戰者看得到活動，但不能拿場景（403），沒有憑證 401。
 * 活動結束後才回，否則 409 ride_not_ended。
 */
export function recapSceneRoutes(s: Services) {
  const app = new Hono();

  const hasRenderGrant = (c: Context, eventId: string) => {
    const grant = s.video.verifyRenderToken(c.req.query(RECAP_RENDER_TOKEN_PARAM));
    return grant !== null && grant.eventId === eventId;
  };

  app.get(API.eventRecapScene(':eventId'), async (c) => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    if (!isHost(c) && !hasRenderGrant(c, eventId)) {
      const t = c.req.query('t');
      const viewer = riderFromBearer(c, s, eventId) || (t && safeEqual(t, s.events.links(eventId)?.spectatorToken));
      return viewer
        ? apiError(c, 403, 'forbidden', '場景資料只給主辦人與影片產生器')
        : apiError(c, 401, 'unauthorized', '需要主辦人憑證');
    }
    if (s.clock() < event.endsAt) return apiError(c, 409, 'ride_not_ended', '活動還沒結束，結束後才有場景資料');
    const { scene, cached } = await s.scene.scene(event);
    c.header('x-recap-scene-cache', cached ? 'hit' : 'miss');
    return c.json(scene);
  });

  return app;
}
