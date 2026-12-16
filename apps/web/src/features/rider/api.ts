/** 車手端用到的 API。憑證是 riderToken（Bearer），不用主辦人的 cookie。 */
import {
  API,
  type EventByTokenResponse,
  type JoinEventRequest,
  type JoinEventResponse,
  type RecoverRiderRequest,
  type PlaceSearchResponse,
  type RiderPlaceSearchRequest,
  type Rider,
  type RiderPrivacyZones,
  type RoomSnapshot,
  type Route,
  type TrackerInfoResponse,
  type UpdateRiderSettingsRequest,
} from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';
import { isApkHeadAvailable } from './karooShare.js';
import type { HttpResult } from './rideSession.js';

export { ApiRequestError };

async function request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set('authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, credentials: 'omit' });
  } catch {
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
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
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? `http_${res.status}`, err?.message ?? `伺服器錯誤（${res.status}）`, err?.details);
  }
  return body as T;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** 給 RideSession 用：不丟例外，回 HttpResult */
async function result<T>(p: Promise<T>): Promise<HttpResult<T>> {
  try {
    return { ok: true, data: await p };
  } catch (err) {
    if (err instanceof ApiRequestError) return { ok: false, status: err.status, code: err.code };
    return { ok: false, status: 0, code: 'network' };
  }
}

/** 從 Content-Disposition 標頭取出檔名（優先 RFC 5987 UTF-8） */
export function parseAttachmentFilename(disposition: string | null): string | null {
  if (!disposition) return null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // 忽略解碼失敗，退回 ASCII filename
    }
  }
  const asciiMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(disposition);
  const raw = asciiMatch?.[1] ?? asciiMatch?.[2];
  return raw ? raw.trim() : null;
}

export interface DownloadedRouteFile {
  blob: Blob;
  filename: string | null;
  hasPois: boolean;
}

async function requestBinary(path: string, token: string): Promise<DownloadedRouteFile> {
  const headers = new Headers();
  if (token) headers.set('authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(path, { headers, credentials: 'omit' });
  } catch {
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
  }
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiRequestError(
      res.status,
      err?.code ?? `http_${res.status}`,
      err?.message ?? `伺服器錯誤（${res.status}）`,
      err?.details,
    );
  }
  return {
    blob: await res.blob(),
    filename: parseAttachmentFilename(res.headers.get('content-disposition')),
    hasPois: res.headers.get('x-cgel-pois') !== 'none',
  };
}

export const riderApi = {
  eventByToken: (token: string) => request<EventByTokenResponse>(API.eventByToken(encodeURIComponent(token))),
  join: (eventId: string, body: JoinEventRequest) =>
    request<JoinEventResponse>(API.joinEvent(eventId), jsonInit('POST', body)),
  recover: (eventId: string, body: RecoverRiderRequest) =>
    request<JoinEventResponse>(API.riderRecover(eventId), jsonInit('POST', body)),
  route: (eventId: string, token: string) => request<Route>(API.eventRoute(eventId), {}, token),
  downloadRouteFile: (eventId: string, format: 'gpx' | 'fit', token: string) =>
    requestBinary(API.eventRouteFile(eventId, format), token),
  updateSettings: (eventId: string, token: string, patch: UpdateRiderSettingsRequest) =>
    request<Rider>(API.riderMe(eventId), jsonInit('PATCH', patch), token),
  searchPlaces: (eventId: string, token: string, body: RiderPlaceSearchRequest) =>
    request<PlaceSearchResponse>(API.riderPlaceSearch(eventId), jsonInit('POST', body), token),
  privacyZones: (eventId: string, token: string) =>
    request<RiderPrivacyZones>(API.riderPrivacyZones(eventId), { cache: 'no-store' }, token),
  savePrivacyZones: (eventId: string, token: string, body: RiderPrivacyZones) =>
    request<RiderPrivacyZones>(API.riderPrivacyZones(eventId), jsonInit('PUT', body), token),
  finish: (eventId: string, token: string) =>
    request<Rider>(API.riderFinish(eventId), { method: 'POST' }, token),
  resume: (eventId: string, token: string) =>
    request<Rider>(API.riderFinish(eventId), { method: 'DELETE' }, token),
  leave: (eventId: string, token: string) =>
    request<void>(API.riderMe(eventId), { method: 'DELETE' }, token),
  tracker: (eventId: string, token: string) =>
    request<TrackerInfoResponse>(API.riderTracker(eventId), {}, token),
  snapshot: (eventId: string, token: string) => result(request<RoomSnapshot>(API.snapshot(eventId), {}, token)),
  hasKarooApk: async () => {
    try {
      const res = await fetch(API.karooApk, { method: 'HEAD', credentials: 'omit' });
      return isApkHeadAvailable(res);
    } catch {
      return false;
    }
  },
};

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
