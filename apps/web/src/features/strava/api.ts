import {
  API,
  type Route,
  type StravaRoutesResponse,
  type StravaStatus,
} from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認伺服器有在執行。');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiRequestError(
      res.status,
      err?.code ?? `http_${res.status}`,
      err?.message ?? (res.status === 401 ? '需要主辦人登入' : `伺服器錯誤（${res.status}）`),
    );
  }
  return body as T;
}

export const stravaApi = {
  status: () => request<StravaStatus>(API.stravaStatus),
  routes: (refresh = false) => request<StravaRoutesResponse>(`${API.stravaRoutes}${refresh ? '?refresh=1' : ''}`),
  importRoute: (id: string) => request<Route>(API.stravaImport(id), { method: 'POST' }),
  disconnect: () => request<void>(API.stravaDisconnect, { method: 'POST' }),
};

/** callback 導回時 ?strava_error= 的代碼對應的說明 */
export const STRAVA_ERROR_TEXT: Record<string, string> = {
  denied: '你在 Strava 取消了授權，沒有連結。',
  bad_state: '授權的驗證碼已失效（可能超過 10 分鐘，或是重複使用），請重新按「連結 Strava」。',
  missing_scope: '授權時沒有勾選「查看你的私人路線」，匯入需要這項權限。請重新連結並保持勾選。',
  strava_forbidden: 'Strava 拒絕了這次授權，請重新連結。',
  strava_unavailable: '連不上 Strava 或 Strava 暫時有問題，請稍後再試。',
  strava_rate_limited: 'Strava 的 API 次數用完了，請稍後再試。',
};
