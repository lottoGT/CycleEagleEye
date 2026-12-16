/**
 * 地點搜尋：代理 OpenStreetMap Nominatim，限定台灣。
 * - 伺服器端快取（24 小時），同一個查詢不重複打 Nominatim
 * - 全域節流：對 Nominatim 每秒最多一次請求（使用政策要求）
 * - User-Agent 用通用的應用程式名稱，不帶任何個人資訊
 */
import { Hono } from 'hono';
import { API, RiderPlaceSearchRequest, ResolveMapLinkRequest, type PlaceResult, type PlaceSearchResponse } from '@cgel/shared';
import { apiError, pathParam, readJson } from '../errors.js';
import { linkExpiredError } from '../auth/eventAccess.js';
import { KeyedFailureLimiter } from '../riders/recoverLimiter.js';
import { riderFromBearer } from '../riders/routes.js';
import type { Services } from '../services.js';
import { requireHost } from '../auth/hostSession.js';
import { createMapLinkResolver, MapLinkError, PLACE_USER_AGENT, type MapLinkResolver } from './mapLink.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = PLACE_USER_AGENT;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;
const MIN_INTERVAL_MS = 1000;
const LIMIT = 8;
/** 地圖中心附近的偏好範圍（度），只影響排序，不限制結果 */
const VIEWBOX_HALF_DEG = 0.3;

export class PlaceSearchError extends Error {}

export interface PlaceSearchDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export function createPlaceSearch(deps: PlaceSearchDeps = {}) {
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cache = new Map<string, { at: number; results: PlaceResult[] }>();
  let queue: Promise<unknown> = Promise.resolve();
  let lastRequestAt = -Infinity;

  /** 排隊執行，前後兩次請求至少相隔 MIN_INTERVAL_MS */
  function throttled<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const wait = lastRequestAt + MIN_INTERVAL_MS - now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = now();
      return task();
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return async function search(query: string, near: { lat: number; lng: number } | null, scope = 'host'): Promise<PlaceResult[]> {
    const q = query.trim().slice(0, 120);
    if (!q) return [];

    // 直接輸入座標「24.1, 121.2」
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        return [{ name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, address: '座標', lat, lng, kind: 'coordinate' }];
      }
    }

    // 中心取到 0.1 度，附近的查詢共用快取
    const center = near ? { lat: Math.round(near.lat * 10) / 10, lng: Math.round(near.lng * 10) / 10 } : null;
    const key = `${scope}|${q.toLowerCase()}|${center ? `${center.lat},${center.lng}` : ''}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_TTL_MS) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.results;
    }

    const params = new URLSearchParams({
      q,
      format: 'jsonv2',
      countrycodes: 'tw',
      'accept-language': 'zh-TW,zh,en',
      limit: String(LIMIT),
    });
    if (center) {
      params.set(
        'viewbox',
        [
          center.lng - VIEWBOX_HALF_DEG,
          center.lat + VIEWBOX_HALF_DEG,
          center.lng + VIEWBOX_HALF_DEG,
          center.lat - VIEWBOX_HALF_DEG,
        ].join(','),
      );
      params.set('bounded', '0');
    }

    const results = await throttled(async () => {
      let res: Response;
      try {
        res = await doFetch(`${NOMINATIM_URL}?${params}`, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        throw new PlaceSearchError('連不上地點搜尋服務，請稍後再試。');
      }
      if (!res.ok) throw new PlaceSearchError(`地點搜尋服務回應錯誤（${res.status}），請稍後再試。`);
      const rows = (await res.json()) as {
        lat?: string;
        lon?: string;
        name?: string;
        display_name?: string;
        type?: string;
        category?: string;
      }[];
      return (Array.isArray(rows) ? rows : []).flatMap((r): PlaceResult[] => {
        const lat = Number(r.lat);
        const lng = Number(r.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
        const address = String(r.display_name ?? '');
        return [{ name: r.name || address.split(',')[0] || q, address, lat, lng, kind: r.type || r.category || '' }];
      });
    });

    cache.set(key, { at: now(), results });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    return results;
  };
}

export function createPlacesApp(
  services: Services,
  search = createPlaceSearch(),
  resolveMapLink: MapLinkResolver = createMapLinkResolver(),
) {
  const app = new Hono();
  const limiter = new KeyedFailureLimiter(10, 60_000, services.clock);
  app.post(API.riderPlaceSearch(':eventId'), async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const rider = riderFromBearer(c, services, pathParam(c, 'eventId'));
    if (!rider) return apiError(c, 401, 'unauthorized', '需要本活動的車手 token');
    if (services.events.isTrashed(rider.eventId) || services.events.isExternalLinkExpired(rider.eventId)) {
      return linkExpiredError(c);
    }
    const body = await readJson(c, RiderPlaceSearchRequest);
    if (!body.ok) return body.response;
    if (limiter.blocked(rider.id)) return apiError(c, 429, 'rate_limited', '搜尋次數已達上限，請稍後再試。');
    limiter.fail(rider.id); // 每次查詢都算，包含快取命中與上游錯誤
    try {
      // 共用全域節流，按車手隔離快取，不傳裝置位置。
      const results = await search(body.data.q, null, rider.id);
      return c.json({ results } satisfies PlaceSearchResponse);
    } catch {
      // 上游錯誤可能包含完整網址、搜尋字串或回應，不能傳給預設錯誤記錄器。
      return apiError(c, 502, 'upstream_failed', '地點搜尋暫時無法使用，請改用地圖或座標。');
    }
  });

  app.get(API.searchPlaces, requireHost, async (c) => {
    const q = c.req.query('q') ?? '';
    const lat = Number(c.req.query('lat'));
    const lng = Number(c.req.query('lng'));
    const near =
      c.req.query('lat') != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
        ? { lat, lng }
        : null;
    try {
      const body: PlaceSearchResponse = { results: await search(q, near) };
      return c.json(body);
    } catch (err) {
      if (err instanceof PlaceSearchError) {
        return c.json({ error: { code: 'upstream_failed', message: err.message } }, 502);
      }
      throw err;
    }
  });

  app.post(API.resolveMapLink, requireHost, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: 'bad_request', message: '請求內容不是 JSON' } }, 400);
    }
    const parsed = ResolveMapLinkRequest.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'bad_request', message: '請貼 Google 地圖的分享連結', details: parsed.error.issues } }, 400);
    }
    try {
      const result = await resolveMapLink(parsed.data.url);
      return c.json(result);
    } catch (err) {
      if (err instanceof MapLinkError) {
        return c.json({ error: { code: err.code, message: err.message } }, err.status);
      }
      throw err;
    }
  });

  return app;
}
