import { randomBytes } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

/**
 * 主辦人 session。登入路由（server-core 工作線）驗證 ADMIN_PASSCODE 後呼叫 startHostSession；
 * 其他模組只需要用 requireHost 保護自己的路由。
 * session 存在記憶體，server 重啟後主辦人要重新登入。
 */
const COOKIE = 'cgel_host';
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const sessions = new Map<string, number>();

export function startHostSession(c: Context): void {
  const token = randomBytes(32).toString('base64url');
  sessions.set(token, Date.now() + TTL_MS);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: TTL_MS / 1000,
    // Tailscale Funnel 是 https；本機開發是 http，所以依請求決定
    secure: new URL(c.req.url).protocol === 'https:' || c.req.header('x-forwarded-proto') === 'https',
  });
}

export function endHostSession(c: Context): void {
  const token = getCookie(c, COOKIE);
  if (token) sessions.delete(token);
  deleteCookie(c, COOKIE, { path: '/' });
}

/** 清除所有進行中的主辦人 session（密碼變更後呼叫，讓舊 session 立即失效） */
export function clearHostSessions(): void {
  sessions.clear();
}

export function isHostToken(token: string | undefined): boolean {
  if (!token) return false;
  const expiresAt = sessions.get(token);
  if (!expiresAt) return false;
  if (expiresAt < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

/** WebSocket 升級請求沒有 Hono Context，直接從 Cookie 標頭取主辦人 session */
export function hostTokenFromCookieHeader(header: string | undefined): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

export function isHost(c: Context): boolean {
  return isHostToken(getCookie(c, COOKIE));
}

export const requireHost: MiddlewareHandler = async (c, next) => {
  if (!isHost(c)) {
    return c.json({ error: { code: 'unauthorized', message: '需要主辦人登入' } }, 401);
  }
  await next();
};
