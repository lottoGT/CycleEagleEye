import net from 'node:net';
import { API } from '@cgel/shared';

/**
 * 檢查 host:port 有沒有程式在聽（能建立 TCP 連線就算有）。
 */
export function isPortListening(port: number, host = '127.0.0.1', timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (result: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export function healthUrl(port: number): string {
  return `http://127.0.0.1:${port}${API.health}`;
}

/**
 * GET /api/health 回 200 且 JSON 的 ok 為 true 才算健康。
 */
export async function checkHealth(port: number, timeoutMs = 2000): Promise<boolean> {
  try {
    const res = await fetch(healthUrl(port), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}

export interface WaitForHealthOptions {
  timeoutMs?: number;
  intervalMs?: number;
  /** 回傳 true 就提早放棄（例如子行程已經結束） */
  shouldAbort?: () => boolean;
}

/**
 * 每 intervalMs 檢查一次 /api/health，直到健康（回傳 true）、逾時或被中止（回傳 false）。
 */
export async function waitForHealth(port: number, options: WaitForHealthOptions = {}): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const intervalMs = options.intervalMs ?? 500;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (options.shouldAbort?.()) return false;
    if (await checkHealth(port, Math.min(2000, intervalMs * 4))) return true;
    if (options.shouldAbort?.()) return false;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

export type ExistingServerState =
  /** 沒人在聽，可以自己啟動 */
  | 'free'
  /** 已有本專案 server（/api/health ok）→ 連到現有 server */
  | 'healthy-server'
  /** 有別的程式佔用這個埠 */
  | 'occupied';

export async function detectExistingServer(port: number): Promise<ExistingServerState> {
  if (!(await isPortListening(port))) return 'free';
  return (await checkHealth(port)) ? 'healthy-server' : 'occupied';
}

/** RouteServer 的 /brouter/profile 預檢有固定回應，不上傳設定、不需要路網或算路線。 */
export async function detectExistingBrouter(port: number): Promise<'free' | 'external' | 'conflict'> {
  if (!(await isPortListening(port))) return 'free';
  try {
    const response = await fetch(`http://127.0.0.1:${port}/brouter/profile`, {
      method: 'OPTIONS',
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    if (
      response.status === 200 &&
      response.headers.get('access-control-allow-origin') === '*' &&
      response.headers.get('access-control-allow-methods') === 'GET, POST' &&
      response.headers.get('access-control-allow-headers')?.toLowerCase() === 'content-type' &&
      response.headers.get('content-type')?.startsWith('text/plain')
    ) return 'external';
  } catch {
    // TCP 有回應，但不是可辨識的 BRouter（含逾時與非 HTTP 的服務）。
  }
  return 'conflict';
}
