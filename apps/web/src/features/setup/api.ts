import {
  API,
  type MeResponse,
  type SetupFieldsResponse,
  type SystemStatusResponse,
  type UpdateSetupFieldsRequest,
} from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';

export { ApiRequestError };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認伺服器有在執行。');
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiRequestError(
      res.status,
      err?.code ?? `http_${res.status}`,
      err?.message ?? (res.status === 401 ? '需要主辦人登入' : `伺服器錯誤（${res.status}）`),
      err?.details,
    );
  }
  return body as T;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const setupApi = {
  fields: () => request<SetupFieldsResponse>(API.setupFields),
  updateFields: (body: UpdateSetupFieldsRequest) =>
    request<SetupFieldsResponse>(API.setupFields, jsonInit('PUT', body)),
  restart: () => request<{ ok: true }>(API.setupRestart, { method: 'POST' }),
  status: () => request<SystemStatusResponse>(API.systemStatus),
  setFunnel: (on: boolean) => request<SystemStatusResponse>(API.systemFunnel, jsonInit('POST', { on })),
  /** 重新啟動時輪詢用：伺服器活著就回 true */
  health: async (): Promise<boolean> => {
    try {
      const res = await fetch(API.health, { cache: 'no-store' });
      return res.ok;
    } catch {
      return false;
    }
  },
  /** 重新啟動時輪詢用：目前 cookie 還算不算主辦人；失敗回 null */
  hostSession: async (): Promise<boolean | null> => {
    try {
      return (await request<MeResponse>(API.me)).host;
    } catch {
      return null;
    }
  },
};

/** 不是本機（例如從 Tailscale 網址打開）時 server 回 403 setup_local_only */
export const isLocalOnlyError = (err: unknown) => err instanceof ApiRequestError && err.code === 'setup_local_only';
export const isUnauthorizedError = (err: unknown) => err instanceof ApiRequestError && err.status === 401;
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
