/**
 * 觀戰室與活動路線預覽用到的 API。觀戰者的憑證是 ?t=<spectatorToken>，車手是 Bearer riderToken。
 * 不用主辦人的 cookie。
 */
import { API, EventByTokenResponse, ReplayLog, Route } from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';

export { ApiRequestError };

/** 讀活動路線用的憑證 */
export type EventCredential = { kind: 'spectator'; token: string } | { kind: 'rider'; token: string };
/** 讀活動路線或重播用的憑證（含主辦人 cookie，不受對外連結過期影響） */
export type ReplayCredential = EventCredential | { kind: 'host' };

async function getJson(
  path: string,
  opts: { bearer?: string; credentials?: RequestCredentials; signal?: AbortSignal } = {},
): Promise<unknown> {
  const headers = new Headers();
  if (opts.bearer) headers.set('authorization', `Bearer ${opts.bearer}`);
  let res: Response;
  try {
    res = await fetch(path, { headers, credentials: opts.credentials ?? 'omit', signal: opts.signal });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '連不上伺服器，請確認網路後再試。');
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? `http_${res.status}`, err?.message ?? `伺服器錯誤（${res.status}）`);
  }
  return body;
}

export async function fetchEventByToken(token: string, signal?: AbortSignal): Promise<EventByTokenResponse> {
  const body = await getJson(API.eventByToken(encodeURIComponent(token)), { signal });
  const parsed = EventByTokenResponse.safeParse(body);
  if (!parsed.success) throw new ApiRequestError(200, 'bad_response', '伺服器回傳的活動資料格式不正確');
  return parsed.data;
}

/** 活動沒有路線時回 null（伺服器回 404 route_not_found）；其他錯誤丟出 */
export async function fetchEventRoute(
  eventId: string,
  cred: ReplayCredential,
  signal?: AbortSignal,
): Promise<Route | null> {
  const base = API.eventRoute(encodeURIComponent(eventId));
  const path = cred.kind === 'spectator' ? `${base}?t=${encodeURIComponent(cred.token)}` : base;
  try {
    const body = await getJson(path, {
      bearer: cred.kind === 'rider' ? cred.token : undefined,
      credentials: cred.kind === 'host' ? 'same-origin' : 'omit',
      signal,
    });
    const parsed = Route.safeParse(body);
    if (!parsed.success) throw new ApiRequestError(200, 'bad_response', '伺服器回傳的路線格式不正確');
    return parsed.data;
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === 'route_not_found') return null;
    throw err;
  }
}

/** 伺服器記錄的重播軌跡 */
export async function fetchReplay(
  eventId: string,
  cred: ReplayCredential,
  signal?: AbortSignal,
): Promise<ReplayLog> {
  const base = API.eventReplay(encodeURIComponent(eventId));
  const path = cred.kind === 'spectator' ? `${base}?t=${encodeURIComponent(cred.token)}` : base;
  const body = await getJson(path, {
    bearer: cred.kind === 'rider' ? cred.token : undefined,
    credentials: cred.kind === 'host' ? 'same-origin' : 'omit',
    signal,
  });
  const parsed = ReplayLog.safeParse(body);
  if (!parsed.success) throw new ApiRequestError(200, 'bad_response', '伺服器回傳的重播資料格式不正確');
  return parsed.data;
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
