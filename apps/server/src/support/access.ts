import type { Context } from 'hono';
import { bearerToken } from '../errors.js';
import type { Services } from '../services.js';

/** 只在聊天和指定的沿線查詢接受補給車憑證。沒有此身分時沿用原端點的驗證。 */
export function supportAccess(c: Context, s: Services, eventId: string) {
  const vehicle = s.room.support.authenticate(bearerToken(c));
  if (!vehicle) return null;
  if (vehicle.eventId !== eventId) return { ok: false, code: 'unauthorized' } as const;
  if (s.events.isExternalLinkExpired(eventId)) return { ok: false, code: 'link_expired' } as const;
  return { ok: true, kind: 'support', vehicle } as const;
}
