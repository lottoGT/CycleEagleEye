import type { Context } from 'hono';
import type { Rider } from '@cgel/shared';
import { apiError } from '../errors.js';
import { riderFromBearer } from '../riders/routes.js';
import type { Services } from '../services.js';
import { isHost } from './hostSession.js';
import { safeEqual } from './safeEqual.js';

export const LINK_EXPIRED_MESSAGE = '這個連結已經過期，請向主辦人索取';

export function linkExpiredError(c: Context) {
  // HTTP 410 預設可被瀏覽器快取，必須標 no-store，主辦人「重新開放 7 天」後使用者重整才會立刻生效
  c.header('cache-control', 'no-store');
  return apiError(c, 410, 'link_expired', LINK_EXPIRED_MESSAGE);
}

export type EventAccess =
  | { ok: true; kind: 'host' }
  | { ok: true; kind: 'rider'; rider: Rider }
  | { ok: true; kind: 'spectator' }
  | { ok: false; code: 'unauthorized' | 'link_expired' };

/**
 * 解析活動存取憑證並檢查對外連結期限與垃圾桶狀態。
 * - 車手 Bearer 與觀戰 ?t= 在對外連結過期或活動在垃圾桶中時一律回 link_expired（410）
 * - 主辦人 cookie 不受期限與垃圾桶影響
 */
export function resolveEventAccess(c: Context, s: Services, eventId: string): EventAccess {
  const rider = riderFromBearer(c, s, eventId);
  if (rider) {
    if (s.events.isTrashed(eventId) || s.events.isExternalLinkExpired(eventId)) {
      return { ok: false, code: 'link_expired' };
    }
    return { ok: true, kind: 'rider', rider };
  }
  const t = c.req.query('t');
  if (t && safeEqual(t, s.events.links(eventId)?.spectatorToken)) {
    if (s.events.isTrashed(eventId) || s.events.isExternalLinkExpired(eventId)) {
      return { ok: false, code: 'link_expired' };
    }
    return { ok: true, kind: 'spectator' };
  }
  if (isHost(c)) return { ok: true, kind: 'host' };
  return { ok: false, code: 'unauthorized' };
}

export function eventAccessError(c: Context, code: 'unauthorized' | 'link_expired', unauthorizedMessage: string) {
  return code === 'link_expired' ? linkExpiredError(c) : apiError(c, 401, 'unauthorized', unauthorizedMessage);
}
