import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { API, LoginRequest, type MeResponse } from '@cgel/shared';
import { apiError, readJson } from '../errors.js';
import { endHostSession, isHost, startHostSession } from './hostSession.js';
import { FailureLimiter } from './failureLimiter.js';

/** 比對前先各自雜湊成固定長度，timingSafeEqual 才不會因長度不同而洩漏資訊 */
export function passcodeMatches(given: string, expected: string): boolean {
  if (!expected) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export interface AuthRoutesOptions {
  adminPasscode: string | (() => string);
}

export function authRoutes(opts: AuthRoutesOptions) {
  const app = new Hono();
  const limiter = new FailureLimiter(10, 60_000);
  const rawPasscode = opts.adminPasscode;
  const getPasscode = typeof rawPasscode === 'function' ? rawPasscode : () => rawPasscode;

  app.post(API.login, async (c) => {
    const expected = getPasscode();
    if (!expected) {
      return apiError(c, 503, 'login_disabled', '伺服器沒有設定 ADMIN_PASSCODE，無法登入');
    }
    if (limiter.blocked()) return apiError(c, 429, 'too_many_attempts', '嘗試太多次，請一分鐘後再試');
    const body = await readJson(c, LoginRequest);
    if (!body.ok) return body.response;
    if (!passcodeMatches(body.data.passcode, expected)) {
      limiter.fail();
      return apiError(c, 401, 'invalid_passcode', '密碼錯誤');
    }
    startHostSession(c);
    return c.json({ host: true } satisfies MeResponse);
  });

  app.post(API.logout, (c) => {
    endHostSession(c);
    return c.json({ host: false } satisfies MeResponse);
  });

  app.get(API.me, (c) => c.json({ host: isHost(c) } satisfies MeResponse));

  return app;
}
