/**
 * 沿線資料（補給點、CCTV、天氣、沿線路名、熱門補給點）的 API。
 * 主辦人用路線 id 或編輯中的路線點；車手與觀戰者用活動範圍的端點（憑證與 eventRoute 相同）。
 */
import {
  API,
  FavoritePoi,
  NEARBY_CCTV_DEFAULT_RADIUS_M,
  NearbyCctvResponse,
  RouteCctvResponse,
  RoutePoisResponse,
  RouteRoadAlertsResponse,
  RouteRoadLabelsResponse,
  RouteTrafficResponse,
  RouteWeatherResponse,
  type FavoritePoiInput,
  type LatLng,
} from '@cgel/shared';
import { ApiRequestError } from '../route-planner/api.js';
import type { EventCredential, ReplayCredential } from '../spectator/api.js';

export { ApiRequestError };

/** 這份沿線資料是哪一條路線的 */
export type MapDataScope =
  | { kind: 'route'; routeId: string; departAt?: number }
  | { kind: 'event'; eventId: string; cred: EventCredential }
  | { kind: 'draft'; points: readonly LatLng[]; departAt?: number };

export type MapDataKind = 'pois' | 'cctv' | 'weather' | 'roadLabels';

/** 草稿路線最多送這麼多點（伺服器上限 5000） */
export const DRAFT_MAX_POINTS = 2000;

/** 等距抽點，保留頭尾 */
export function thinForDraft(points: readonly LatLng[], max = DRAFT_MAX_POINTS): LatLng[] {
  if (points.length <= max) return points.map((p) => ({ lat: p.lat, lng: p.lng }));
  const out: LatLng[] = [];
  const step = (points.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) {
    const p = points[Math.round(i * step)]!;
    out.push({ lat: p.lat, lng: p.lng });
  }
  return out;
}

/** 依 scope 組出請求 */
export function requestFor(scope: MapDataScope, kind: MapDataKind): { path: string; init: RequestInit } {
  if (scope.kind === 'route') {
    const base = {
      pois: API.routePois,
      cctv: API.routeCctv,
      weather: API.routeWeather,
      roadLabels: API.routeRoadLabels,
    }[kind](encodeURIComponent(scope.routeId));
    const path = kind === 'weather' && scope.departAt !== undefined ? `${base}?at=${Math.round(scope.departAt)}` : base;
    return { path, init: { credentials: 'same-origin' } };
  }
  if (scope.kind === 'event') {
    const base = {
      pois: API.eventPois,
      cctv: API.eventCctv,
      weather: API.eventWeather,
      roadLabels: API.eventRoadLabels,
    }[kind](encodeURIComponent(scope.eventId));
    if (scope.cred.kind === 'spectator') {
      return { path: `${base}?t=${encodeURIComponent(scope.cred.token)}`, init: { credentials: 'omit' } };
    }
    return { path: base, init: { credentials: 'omit', headers: { authorization: `Bearer ${scope.cred.token}` } } };
  }
  const path = {
    pois: API.draftPois,
    cctv: API.draftCctv,
    weather: API.draftWeather,
    roadLabels: API.draftRoadLabels,
  }[kind];
  return {
    path,
    init: {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ points: thinForDraft(scope.points), ...(scope.departAt !== undefined ? { departAt: scope.departAt } : {}) }),
    },
  };
}

async function call(path: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '連不上伺服器');
  }
  if (res.status === 204) return null;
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

interface Schema<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false };
}

function parsed<T>(schema: Schema<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new ApiRequestError(200, 'bad_response', '伺服器回傳的資料格式不正確');
  return r.data;
}

export interface MapDataResponses {
  pois: RoutePoisResponse;
  cctv: RouteCctvResponse;
  weather: RouteWeatherResponse;
  roadLabels: RouteRoadLabelsResponse;
}
export type MapDataResponse<K extends MapDataKind> = MapDataResponses[K];

const SCHEMAS: { [K in MapDataKind]: Schema<MapDataResponses[K]> } = {
  pois: RoutePoisResponse,
  cctv: RouteCctvResponse,
  weather: RouteWeatherResponse,
  roadLabels: RouteRoadLabelsResponse,
};

export async function fetchMapData<K extends MapDataKind>(scope: MapDataScope, kind: K, signal?: AbortSignal): Promise<MapDataResponse<K>> {
  const { path, init } = requestFor(scope, kind);
  return parsed(SCHEMAS[kind] as Schema<MapDataResponse<K>>, await call(path, init, signal));
}

// ───────────── 活動路線即時車流（觀戰 ?t=、車手 Bearer、主辦人 cookie） ─────────────

export async function fetchEventTraffic(
  eventId: string,
  cred: ReplayCredential,
  signal?: AbortSignal,
): Promise<RouteTrafficResponse> {
  const base = API.eventTraffic(encodeURIComponent(eventId));
  const path = cred.kind === 'spectator' ? `${base}?t=${encodeURIComponent(cred.token)}` : base;
  const init: RequestInit =
    cred.kind === 'rider'
      ? { credentials: 'omit', headers: { authorization: `Bearer ${cred.token}` } }
      : cred.kind === 'host'
        ? { credentials: 'same-origin' }
        : { credentials: 'omit' };
  return parsed(RouteTrafficResponse, await call(path, init, signal));
}

// ───────────── 路線上的管制與事件（主辦人查路線／草稿；活動層級三種身分皆可讀） ─────────────

export type RoadAlertsScope =
  | { kind: 'route'; routeId: string }
  | { kind: 'event'; eventId: string; cred: ReplayCredential }
  | { kind: 'draft'; points: readonly LatLng[] };

export function roadAlertsScopeFromMapScope(scope: MapDataScope | null): RoadAlertsScope | null {
  if (!scope) return null;
  if (scope.kind === 'route') return { kind: 'route', routeId: scope.routeId };
  if (scope.kind === 'event') return { kind: 'event', eventId: scope.eventId, cred: scope.cred };
  return { kind: 'draft', points: scope.points };
}

export async function fetchRoadAlerts(
  scope: RoadAlertsScope,
  signal?: AbortSignal,
): Promise<RouteRoadAlertsResponse> {
  if (scope.kind === 'route') {
    const body = await call(API.routeRoadAlerts(encodeURIComponent(scope.routeId)), { credentials: 'same-origin' }, signal);
    return parsed(RouteRoadAlertsResponse, body);
  }
  if (scope.kind === 'event') {
    const base = API.eventRoadAlerts(encodeURIComponent(scope.eventId));
    const path = scope.cred.kind === 'spectator' ? `${base}?t=${encodeURIComponent(scope.cred.token)}` : base;
    const init: RequestInit =
      scope.cred.kind === 'rider'
        ? { credentials: 'omit', headers: { authorization: `Bearer ${scope.cred.token}` } }
        : scope.cred.kind === 'host'
          ? { credentials: 'same-origin' }
          : { credentials: 'omit' };
    return parsed(RouteRoadAlertsResponse, await call(path, { ...init, priority: 'high' }, signal));
  }
  const body = await call(
    API.draftRoadAlerts,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ points: thinForDraft(scope.points) }),
    },
    signal,
  );
  return parsed(RouteRoadAlertsResponse, body);
}

// ───────────── 位置附近 CCTV（點車手時使用） ─────────────

export function nearbyCctvRequest(
  eventId: string,
  cred: EventCredential,
  pos: LatLng,
  radiusM = NEARBY_CCTV_DEFAULT_RADIUS_M,
): { path: string; init: RequestInit } {
  const base = API.eventCctvNear(encodeURIComponent(eventId));
  const params = new URLSearchParams({
    lat: String(pos.lat),
    lng: String(pos.lng),
    radiusM: String(radiusM),
  });
  if (cred.kind === 'spectator') {
    params.set('t', cred.token);
    return { path: `${base}?${params.toString()}`, init: { credentials: 'omit' } };
  }
  return {
    path: `${base}?${params.toString()}`,
    init: { credentials: 'omit', headers: { authorization: `Bearer ${cred.token}` } },
  };
}

export async function fetchNearbyCctv(
  eventId: string,
  cred: EventCredential,
  pos: LatLng,
  radiusM = NEARBY_CCTV_DEFAULT_RADIUS_M,
  signal?: AbortSignal,
): Promise<NearbyCctvResponse> {
  const { path, init } = nearbyCctvRequest(eventId, cred, pos, radiusM);
  return parsed(NearbyCctvResponse, await call(path, init, signal));
}

// ───────────── 熱門補給點（主辦人） ─────────────

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const favoritesApi = {
  async list(): Promise<FavoritePoi[]> {
    return parsed(FavoritePoi.array(), await call(API.favoritePois, { credentials: 'same-origin' }));
  },
  async create(input: FavoritePoiInput): Promise<FavoritePoi> {
    return parsed(FavoritePoi, await call(API.favoritePois, jsonInit('POST', input)));
  },
  async update(id: string, patch: Partial<FavoritePoiInput>): Promise<FavoritePoi> {
    return parsed(FavoritePoi, await call(API.favoritePoi(encodeURIComponent(id)), jsonInit('PATCH', patch)));
  },
  async remove(id: string): Promise<void> {
    await call(API.favoritePoi(encodeURIComponent(id)), { method: 'DELETE', credentials: 'same-origin' });
  },
};

// ───────────── CCTV 單張畫面 ─────────────

export interface SnapshotFrame {
  /** URL.createObjectURL 產生的，用完要 revoke */
  objectUrl: string;
  capturedAt: number | null;
}

/** 用 fetch 抓畫面（而不是 <img src>），失敗時才讀得到伺服器說的原因 */
export async function fetchSnapshot(url: string, signal?: AbortSignal): Promise<SnapshotFrame> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin', signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiRequestError(0, 'network', '目前無法取得畫面（連不上伺服器）');
  }
  if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) {
    let message = '目前無法取得畫面';
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      // 不是 JSON 就用預設訊息
    }
    throw new ApiRequestError(res.status, 'cctv_unavailable', message);
  }
  const blob = await res.blob();
  const captured = Number(res.headers.get('x-captured-at'));
  return { objectUrl: URL.createObjectURL(blob), capturedAt: Number.isFinite(captured) && captured > 0 ? captured : null };
}
