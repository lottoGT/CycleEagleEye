/**
 * 讀取活動回顧資料（RecapData）的 API 封裝。
 * 支援三種憑證：車手 Bearer、觀戰 ?t=、主辦人 cookie（可選擇指定 riderId）。
 */
import { API, RECAP_RENDER_TOKEN_PARAM, RecapData, RecapMarkerBoard, type RecapMarkerBoard as RecapMarkerBoardType } from '@cgel/shared';
import { z } from 'zod';
import { ApiRequestError } from '../../route-planner/api.js';
import { fetchEventByToken } from '../../spectator/api.js';

export { ApiRequestError };

export type RecapPageData = RecapData & {
  markers?: RecapMarkerBoardType[];
  leaderRiderId?: string | null;
};

const RecapPageDataSchema = RecapData.extend({
  markers: z.array(RecapMarkerBoard).optional(),
  leaderRiderId: z.string().nullable().optional(),
});

export type RecapSource =
  | { kind: 'rider'; eventId: string; riderToken: string }
  | { kind: 'spectator'; token: string }
  | { kind: 'host'; eventId: string; riderId?: string | null }
  /** 影片產生器的渲染憑證 ?rt=（只能讀回顧資料）。個人版或團體版由憑證決定 */
  | { kind: 'render'; eventId: string; renderToken: string };

async function getRecapJson(
  url: string,
  opts: { bearer?: string; includeCredentials?: boolean; signal?: AbortSignal },
): Promise<RecapPageData> {
  const headers = new Headers();
  if (opts.bearer) headers.set('authorization', `Bearer ${opts.bearer}`);
  let res: Response;
  try {
    res = await fetch(url, {
      headers,
      credentials: opts.includeCredentials ? 'include' : 'omit',
      signal: opts.signal,
    });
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
    throw new ApiRequestError(
      res.status,
      err?.code ?? `http_${res.status}`,
      err?.message ?? `伺服器錯誤（${res.status}）`,
    );
  }

  const parsed = RecapPageDataSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiRequestError(200, 'bad_response', '伺服器回傳的回顧資料格式不正確');
  }
  return parsed.data;
}

export async function fetchRecapData(source: RecapSource, signal?: AbortSignal): Promise<RecapPageData> {
  if (source.kind === 'render') {
    const url = `${API.eventRecap(encodeURIComponent(source.eventId))}?${RECAP_RENDER_TOKEN_PARAM}=${encodeURIComponent(source.renderToken)}`;
    return getRecapJson(url, { signal });
  }
  if (source.kind === 'rider') {
    const url = API.eventRecap(encodeURIComponent(source.eventId));
    return getRecapJson(url, { bearer: source.riderToken, signal });
  }
  if (source.kind === 'spectator') {
    const info = await fetchEventByToken(source.token, signal);
    const base = API.eventRecap(encodeURIComponent(info.event.id));
    const url = `${base}?t=${encodeURIComponent(source.token)}`;
    const recap = await getRecapJson(url, { signal });
    if (recap.leaderRiderId === undefined && info.event.leaderRiderId !== undefined) {
      return { ...recap, leaderRiderId: info.event.leaderRiderId };
    }
    return recap;
  }
  const base = API.eventRecap(encodeURIComponent(source.eventId));
  const url = source.riderId ? `${base}?riderId=${encodeURIComponent(source.riderId)}` : base;
  return getRecapJson(url, { includeCredentials: true, signal });
}
