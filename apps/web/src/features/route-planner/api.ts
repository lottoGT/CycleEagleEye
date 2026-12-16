import {
  API,
  BrouterRecoveryStatus,
  type CompareRoutesResponse,
  type PlaceSearchResponse,
  type PlanRouteErrorDetails,
  type PlanRouteResponse,
  type ResolveMapLinkResponse,
  type Route,
  type RouteSummary,
  type RoutingProfile,
  type SaveRouteRequest,
  type UpdateRouteRequest,
  type Waypoint,
} from '@cgel/shared';

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
  get unauthorized() {
    return this.status === 401;
  }
  /** 規劃失敗時哪幾段失敗 */
  get failedLegs(): PlanRouteErrorDetails['failedLegs'] {
    const d = this.details as Partial<PlanRouteErrorDetails> | undefined;
    return Array.isArray(d?.failedLegs) ? d.failedLegs : [];
  }
}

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

export const routesApi = {
  brouterStatus: async (signal: AbortSignal) =>
    BrouterRecoveryStatus.parse(await request(API.brouterStatus, { signal })),
  brouterAction: async (action: 'start' | 'download', signal: AbortSignal) =>
    BrouterRecoveryStatus.parse(await request(action === 'start' ? API.brouterStart : API.brouterDownload, { method: 'POST', signal })),
  list: () => request<RouteSummary[]>(API.routes),
  get: (id: string) => request<Route>(API.route(id)),
  create: (body: SaveRouteRequest) => request<Route>(API.routes, jsonInit('POST', body)),
  update: (id: string, body: UpdateRouteRequest) => request<Route>(API.route(id), jsonInit('PUT', body)),
  remove: (id: string) => request<void>(API.route(id), { method: 'DELETE' }),
  plan: (waypoints: Waypoint[], profile: RoutingProfile, signal?: AbortSignal) =>
    request<PlanRouteResponse>(API.planRoute, { ...jsonInit('POST', { waypoints, profile }), signal }),
  compareSignals: (waypoints: Waypoint[], signal: AbortSignal) =>
    request<CompareRoutesResponse>(API.compareRoutes, { ...jsonInit('POST', { waypoints }), signal }),
  importFile: (file: File) => {
    const form = new FormData();
    form.set('file', file);
    return request<Route>(API.importRoute, { method: 'POST', body: form });
  },
  searchPlaces: (q: string, near: { lat: number; lng: number } | null) => {
    const params = new URLSearchParams({ q });
    if (near) {
      params.set('lat', near.lat.toFixed(4));
      params.set('lng', near.lng.toFixed(4));
    }
    return request<PlaceSearchResponse>(`${API.searchPlaces}?${params}`);
  },
  resolveMapLink: (url: string) => request<ResolveMapLinkResponse>(API.resolveMapLink, jsonInit('POST', { url })),
};
