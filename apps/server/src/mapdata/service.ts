/**
 * map-data 的組合層：給一條路線（存好的、活動的、或編輯中的），回傳走廊內的補給點、CCTV、天氣。
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  bboxOf,
  CCTV_CORRIDOR_M,
  FAVORITE_CORRIDOR_M,
  POI_CORRIDOR_M,
  RouteCorridor,
  withCumulativeDistance,
  type LatLng,
  type MapDataSourceStatus,
  type Poi,
  type RouteCctvResponse,
  type RouteRoadLabelsResponse,
  type RoutePoint,
  type RoutePoisResponse,
  type RouteWeatherResponse,
  haversineM,
  NEARBY_CCTV_MAX,
  type NearbyCctvCamera,
  type NearbyCctvResponse,
} from '@cgel/shared';
import { config } from '../config.js';
import { DecisionsClient } from '../ai/decisions.js';
import { CctvService } from './cctv.js';
import { FavoriteStore } from './favorites.js';
import { KvCache, type FetchLike } from './http.js';
import { OverpassService } from './overpass.js';
import type { OsmLocalQuery } from './osmLocal/index.js';
import { RoadLabelService } from './roadLabels.js';
import { RoadAlertsService } from './roadAlerts/service.js';
import { TdxClient, type TdxQuotaConfig } from './tdx/client.js';
import { TrafficService, type RouteTrafficQueryOpts } from './traffic/service.js';
import { WeatherService } from './weather.js';

export interface MapDataOptions {
  db: DatabaseSync;
  clock?: () => number;
  fetchImpl?: FetchLike;
  cwaApiKey?: string;
  tdx?: { clientId: string; clientSecret: string } | null;
  tdxQuota?: Partial<TdxQuotaConfig>;
  overpassEndpoints?: readonly string[];
  /** 測試用：節流不要真的等 */
  sleep?: (ms: number) => Promise<void>;
  overpassBudgetMs?: number;
  /** 本機 OSM 資料；有就取代公用 Overpass（services.ts 依 config 開啟，測試不傳） */
  osmLocal?: OsmLocalQuery | null;
  /** 測試用：覆寫即時車流輪詢／快取週期（毫秒） */
  trafficPollIntervalMs?: number;
  /** Gemini Decisions API（選填；測試可傳假 fetch 或覆寫 client） */
  geminiApiKey?: string;
  geminiDecisionsDailyLimit?: number;
  decisions?: DecisionsClient | null;
}

export type MapData = ReturnType<typeof createMapData>;

/** 編輯中的路線只有經緯度：補上里程，沒有海拔與坡度（天氣的抵達時間以平路估） */
export function draftToRoutePoints(points: readonly LatLng[]): RoutePoint[] {
  return withCumulativeDistance(points).map((p) => ({ ...p, eleM: null, gradePct: 0 }));
}

export function createMapData(opts: MapDataOptions) {
  const clock = opts.clock ?? Date.now;
  // CCTV 與天氣的快取不受 OSM 資料來源影響；OSM 相關的快取在換成本機資料或資料更新時用新的 key 前綴，不混用舊結果
  const baseCache = new KvCache(opts.db);
  const osmLocal = opts.osmLocal ?? null;
  const cache = osmLocal ? new KvCache(opts.db, `osmlocal:${osmLocal.meta.dataTimestamp ?? 'unknown'}:`) : baseCache;
  const deps = { fetchImpl: opts.fetchImpl, now: clock, sleep: opts.sleep };
  const favorites = new FavoriteStore(opts.db, clock);
  const overpass = new OverpassService({ ...deps, cache, endpoints: opts.overpassEndpoints, budgetMs: opts.overpassBudgetMs, local: osmLocal });
  const roadLabelService = new RoadLabelService({ overpass, cache, now: clock });
  const tdx = new TdxClient({
    db: opts.db,
    ...deps,
    tdx: opts.tdx ?? null,
    quota: { ...config.tdxQuota, ...opts.tdxQuota },
  });
  const cctv = new CctvService({ ...deps, cache: baseCache, tdx: opts.tdx ?? null, tdxClient: tdx });
  const weather = new WeatherService({ fetchImpl: opts.fetchImpl, now: clock, cwaApiKey: opts.cwaApiKey });
  const decisions =
    opts.decisions !== undefined
      ? opts.decisions
      : new DecisionsClient({
          apiKey: opts.geminiApiKey,
          dailyLimit: opts.geminiDecisionsDailyLimit,
          db: opts.db,
          cache: baseCache,
          fetchImpl: opts.fetchImpl,
          now: clock,
        });
  const roadAlertsService = new RoadAlertsService({
    tdx,
    cache: baseCache,
    roadLabels: roadLabelService,
    decisions,
    now: clock,
  });
  const trafficService = new TrafficService({
    tdx,
    cache: baseCache,
    roadLabels: roadLabelService,
    now: clock,
    pollIntervalMs: opts.trafficPollIntervalMs,
  });

  async function pois(points: readonly RoutePoint[]): Promise<RoutePoisResponse> {
    const corridor = new RouteCorridor(points);
    const out: Poi[] = [];
    for (const f of favorites.list()) {
      const hit = corridor.locate(f, FAVORITE_CORRIDOR_M);
      if (!hit) continue;
      out.push({
        id: f.id,
        category: 'favorite',
        name: f.name,
        brand: null,
        lat: f.lat,
        lng: f.lng,
        routeDistM: hit.routeDistM,
        offRouteM: hit.offRouteM,
        origin: 'favorite',
        note: f.note,
      });
    }
    const osm = await overpass.placesAlong(points, POI_CORRIDOR_M);
    for (const p of osm.places) {
      const hit = corridor.locate(p, POI_CORRIDOR_M);
      if (!hit) continue;
      out.push({ ...p, routeDistM: hit.routeDistM, offRouteM: hit.offRouteM, origin: 'osm' });
    }
    out.sort((a, b) => a.routeDistM - b.routeDistM);
    const favStatus: MapDataSourceStatus = { source: 'favorites', state: 'ok', fetchedAt: clock(), error: null };
    return { pois: out, sources: [osm.status, favStatus] };
  }

  /** 只讀快取的沿線地點（含主辦人熱門補給點），絕不打 Overpass 或其他外部服務 */
  function poisCached(points: readonly RoutePoint[]): RoutePoisResponse {
    const corridor = new RouteCorridor(points);
    const out: Poi[] = [];
    for (const f of favorites.list()) {
      const hit = corridor.locate(f, FAVORITE_CORRIDOR_M);
      if (!hit) continue;
      out.push({
        id: f.id,
        category: 'favorite',
        name: f.name,
        brand: null,
        lat: f.lat,
        lng: f.lng,
        routeDistM: hit.routeDistM,
        offRouteM: hit.offRouteM,
        origin: 'favorite',
        note: f.note,
      });
    }
    const osm = overpass.placesAlongCached(points, POI_CORRIDOR_M);
    for (const p of osm.places) {
      const hit = corridor.locate(p, POI_CORRIDOR_M);
      if (!hit) continue;
      out.push({ ...p, routeDistM: hit.routeDistM, offRouteM: hit.offRouteM, origin: 'osm' });
    }
    out.sort((a, b) => a.routeDistM - b.routeDistM);
    const favStatus: MapDataSourceStatus = { source: 'favorites', state: 'ok', fetchedAt: clock(), error: null };
    return { pois: out, sources: [osm.status, favStatus] };
  }

  
  async function camerasNearPoint(lat: number, lng: number, radiusM: number): Promise<NearbyCctvResponse> {
    // Convert radius to latitude/longitude deltas
    const dLat = radiusM / 111_320;
    const dLng = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
    const near = await cctv.camerasNear({
      south: lat - dLat,
      west: lng - dLng,
      north: lat + dLat,
      east: lng + dLng,
    });
    const list: NearbyCctvCamera[] = [];
    for (const cam of near.cameras) {
      const distanceM = haversineM({ lat, lng }, cam);
      if (distanceM > radiusM) continue;
      const { routeDistM: _r, offRouteM: _o, ...pub } = cctv.toPublic(cam, { routeDistM: 0, offRouteM: 0 });
      list.push({ ...pub, distanceM: Math.round(distanceM) });
    }
    list.sort((a, b) => a.distanceM - b.distanceM);
    return { cameras: list.slice(0, NEARBY_CCTV_MAX), sources: near.sources };
  }

  async function cameras(points: readonly RoutePoint[]): Promise<RouteCctvResponse> {
    const bb = bboxOf(points);
    if (!bb) return { cameras: [], sources: [] };
    const pad = 0.01;
    const near = await cctv.camerasNear({
      south: bb.minLat - pad,
      west: bb.minLng - pad,
      north: bb.maxLat + pad,
      east: bb.maxLng + pad,
    });
    const corridor = new RouteCorridor(points);
    const list = [];
    for (const cam of near.cameras) {
      if (cam.lat < bb.minLat - pad || cam.lat > bb.maxLat + pad || cam.lng < bb.minLng - pad || cam.lng > bb.maxLng + pad) continue;
      const hit = corridor.locate(cam, CCTV_CORRIDOR_M);
      if (hit) list.push(cctv.toPublic(cam, hit));
    }
    list.sort((a, b) => a.routeDistM - b.routeDistM);
    return { cameras: list, sources: near.sources };
  }


  async function weatherAlong(points: readonly RoutePoint[], departAt: number): Promise<RouteWeatherResponse> {
    const r = await weather.along(points, departAt);
    return { departAt, samples: r.samples, sources: r.sources };
  }

  function weatherAlongCached(points: readonly RoutePoint[], departAt: number): RouteWeatherResponse {
    const r = weather.alongCached(points, departAt);
    return { departAt, samples: r.samples, sources: r.sources };
  }

  const roadLabels = (points: readonly RoutePoint[]): Promise<RouteRoadLabelsResponse> => roadLabelService.labels(points);
  const areasOnly = (points: readonly RoutePoint[], opts?: { deadlineAt?: number }) => roadLabelService.areasOnly(points, opts);
  const roadsOnly = (points: readonly RoutePoint[]): Promise<RouteRoadLabelsResponse> => roadLabelService.roadsOnly(points);
  const roadAlerts = (
    points: readonly RoutePoint[],
    alertOpts?: { roadNames?: readonly string[]; counties?: readonly string[] },
  ) => roadAlertsService.along(points, alertOpts);
  const traffic = (points: readonly RoutePoint[], trafficOpts?: RouteTrafficQueryOpts) =>
    trafficService.forRoute(points, trafficOpts);

  return {
    favorites,
    tdx,
    decisions,
    cctv,
    overpass,
    cache,
    pois,
    poisCached,
    cameras,
    camerasNearPoint,
    weather: weatherAlong,
    weatherCached: weatherAlongCached,
    roadLabels,
    areasOnly,
    roadsOnly,
    roadAlerts,
    traffic,
    stats: () => ({
      osmSource: overpass.sourceLabel,
      osmLocalQueries: overpass.localQueries,
      overpassRequests: overpass.requests,
      overpassFailures: { ...overpass.failures },
      ...roadLabelService.stats,
      ...cctv.stats,
      ...weather.stats,
      tdxQuota: tdx.quotaStatus(),
    }),
  };
}
