import type { Context, MiddlewareHandler } from 'hono';
import { requireHost } from '../auth/hostSession.js';
import { apiError } from '../errors.js';

const FORWARDED_HEADERS = ['x-forwarded-for', 'forwarded', 'x-forwarded-host'] as const;
const LOCAL_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i;

/**
 * 判斷 Host 字串是不是本機位址：localhost、127.0.0.1、[::1]（可帶合法埠號 1–65535）。
 */
export function isLocalHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const trimmed = host.trim();
  const match = LOCAL_HOST_RE.exec(trimmed);
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

type HeaderSource = Headers | Record<string, string | undefined>;

function hasHeader(headers: HeaderSource, name: string): boolean {
  if (headers instanceof Headers) return headers.has(name);
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && value !== undefined) return true;
  }
  return false;
}

function getHeader(headers: HeaderSource, name: string): string | null {
  if (headers instanceof Headers) return headers.get(name);
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && value !== undefined) return value;
  }
  return null;
}

/** 只要有任一個反向代理／Funnel 轉送標頭，就不是直接本機請求 */
export function hasForwardedHeaders(headers: HeaderSource): boolean {
  return FORWARDED_HEADERS.some((h) => hasHeader(headers, h));
}

/**
 * 判斷請求是否為本機直接連線（規則見 packages/shared/src/setup.ts 檔頭規則 1）：
 * Host 是 localhost / 127.0.0.1 / [::1]（可帶埠），且沒有 X-Forwarded-For / Forwarded / X-Forwarded-Host。
 */
export function isLocalRequest(req: { host?: string | null; headers: HeaderSource }): boolean {
  if (hasForwardedHeaders(req.headers)) return false;
  const host = req.host !== undefined ? req.host : getHeader(req.headers, 'host');
  return isLocalHost(host);
}

function extractRequestHost(c: Context): string | null {
  const headerHost = c.req.header('host');
  if (headerHost !== undefined) return headerHost;
  // Hono app.request('/path') 或 HTTP/2 :authority 沒有 host 標頭時，URL 裡就是來源主機
  try {
    return new URL(c.req.url).host;
  } catch {
    return null;
  }
}

/** 只允許本機請求；Tailscale Funnel 或其他外部 Host 回 403 setup_local_only */
export const localOnly: MiddlewareHandler = async (c, next) => {
  const host = extractRequestHost(c);
  if (!isLocalRequest({ host, headers: c.req.raw.headers })) {
    return apiError(c, 403, 'setup_local_only', '設定與系統狀態只開放本機存取');
  }
  await next();
};

/**
 * 設定路由的授權中介層：
 * - 先強制本機（localOnly 應先掛上，這裡仍以非首次設定時呼叫 requireHost 為主）。
 * - allowFirstRun 為 true 且目前是首次設定（.env 與執行中 config 都沒有 ADMIN_PASSCODE）時放行；
 *   否則要求主辦人登入 cookie（requireHost）。
 */
export function requireSetupAuth(
  isFirstRun: () => boolean,
  opts: { allowFirstRun?: boolean } = {},
): MiddlewareHandler {
  return async (c, next) => {
    if (opts.allowFirstRun && isFirstRun()) {
      await next();
      return;
    }
    return requireHost(c, next);
  };
}
