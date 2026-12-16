/**
 * 活動路線即時車流服務（T4）：
 * - 依路線經過縣市與省道（Highway）按需抓取靜態圖資（24 小時快取，過濾高架/快速/國道/引道）
 * - 僅抓取路線實際會用到的範圍之動態車流 Live / Live/VD（3 分鐘快取，跨活動共用城市快取）
 * - 路段 100 m + 45° 切線比對（live_section 優先），VD 300 m 路名/方向優先補齊，其餘誠實標為 no_data
 * - 配額達 95% 暫停或 TDX 失敗／未設金鑰時誠實降級，回報 liveAvailable: false 與 warning
 */
import {
  RouteCorridor,
  TRAFFIC_ATTRIBUTION,
  TRAFFIC_POLL_INTERVAL_MS,
  TRAFFIC_QUOTA_PAUSED_WARNING,
  TRAFFIC_SECTION_CORRIDOR_M,
  TRAFFIC_VD_CORRIDOR_M,
  bboxOf,
  type MapDataSourceStatus,
  type RoutePoint,
  type RouteRoadSegment,
  type RouteTrafficResponse,
  type RouteTrafficSegment,
} from '@cgel/shared';
import { InFlight, UpstreamError, type KvCache } from '../http.js';
import { inferCountiesFromPoints } from '../roadAlerts/tdxLive.js';
import type { RoadLabelService } from '../roadLabels.js';
import { TdxQuotaExceededError, type TdxClient } from '../tdx/client.js';
import {
  TDX_SELECT_LIVE,
  TDX_SELECT_VD_LIVE,
  extractTdxArray,
  planTrafficScopes,
  tdxScopePath,
} from './catalog.js';
import {
  indexLiveTraffic,
  matchTrafficToRoute,
  type ParsedLiveSection,
  type StaticTrafficSection,
  type StaticTrafficVd,
  type TdxLiveTrafficRow,
  type TdxVdLiveRow,
} from './match.js';
import { TrafficStaticCache } from './staticCache.js';

export interface TrafficServiceDeps {
  tdx: TdxClient;
  cache: KvCache;
  roadLabels?: Pick<RoadLabelService, 'labels'>;
  now?: () => number;
  pollIntervalMs?: number;
}

export interface RouteTrafficQueryOpts {
  counties?: readonly string[];
  routeRoads?: readonly RouteRoadSegment[];
}

interface DynamicFeedResult<T> {
  ok: boolean;
  rows: T[];
  fetchedAt: number | null;
  quotaPaused: boolean;
  error: string | null;
}

interface CachedRouteMeta {
  counties: string[];
  routeRoads: RouteRoadSegment[];
  cachedAt: number;
}

const ROUTE_META_CACHE_TTL_MS = 24 * 60 * 60_000;
const M_PER_DEG = 111_320;

function routeMetaKey(points: readonly RoutePoint[]): string {
  const first = points[0]!;
  const mid = points[Math.floor(points.length / 2)]!;
  const last = points.at(-1)!;
  return `${points.length}:${Math.round(last.distM)}:${first.lat.toFixed(4)},${first.lng.toFixed(4)}:${mid.lat.toFixed(4)},${mid.lng.toFixed(4)}:${last.lat.toFixed(4)},${last.lng.toFixed(4)}`;
}

function uniqueStrings(items: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of items) {
    const v = s?.trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function noDataSegments(totalM: number): RouteTrafficSegment[] {
  const end = Math.round(totalM);
  if (end <= 0) return [];
  return [
    {
      startDistM: 0,
      endDistM: end,
      status: 'no_data',
      speedKmh: null,
      volumePerMin: null,
      direction: null,
      source: 'none',
      updatedAt: null,
    },
  ];
}

function sectionIntersectsRouteBbox(
  sec: StaticTrafficSection,
  minLat: number,
  maxLat: number,
  minLng: number,
  maxLng: number,
): boolean {
  let sMinLat = Infinity;
  let sMaxLat = -Infinity;
  let sMinLng = Infinity;
  let sMaxLng = -Infinity;
  for (const line of sec.polylines) {
    for (const p of line) {
      if (p.lat < sMinLat) sMinLat = p.lat;
      if (p.lat > sMaxLat) sMaxLat = p.lat;
      if (p.lng < sMinLng) sMinLng = p.lng;
      if (p.lng > sMaxLng) sMaxLng = p.lng;
    }
  }
  return sMaxLat >= minLat && sMinLat <= maxLat && sMaxLng >= minLng && sMinLng <= maxLng;
}

export class TrafficService {
  private readonly now: () => number;
  private readonly dynamicTtlMs: number;
  private readonly staticCache: TrafficStaticCache;
  private readonly liveFlight = new InFlight<DynamicFeedResult<unknown>>();
  private readonly routeMetaCache = new Map<string, CachedRouteMeta>();

  constructor(private readonly deps: TrafficServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.dynamicTtlMs = deps.pollIntervalMs ?? TRAFFIC_POLL_INTERVAL_MS;
    this.staticCache = new TrafficStaticCache({
      tdx: deps.tdx,
      cache: deps.cache,
      now: this.now,
    });
  }

  async forRoute(
    points: readonly RoutePoint[],
    opts: RouteTrafficQueryOpts = {},
  ): Promise<RouteTrafficResponse> {
    if (points.length < 2) {
      return {
        segments: [],
        updatedAt: null,
        liveAvailable: this.deps.tdx.enabled,
        warning: null,
        sources: [
          {
            source: 'tdx',
            state: this.deps.tdx.enabled ? 'ok' : 'disabled',
            fetchedAt: null,
            error: null,
          },
        ],
        attribution: TRAFFIC_ATTRIBUTION,
      };
    }

    const totalM = points.at(-1)!.distM;

    if (!this.deps.tdx.enabled) {
      return {
        segments: noDataSegments(totalM),
        updatedAt: null,
        liveAvailable: false,
        warning: '即時車流暫時無法取得（尚未設定 TDX 金鑰）',
        sources: [{ source: 'tdx', state: 'disabled', fetchedAt: null, error: null }],
        attribution: TRAFFIC_ATTRIBUTION,
      };
    }

    // 1. 解析沿線縣市與道路（結果快取於記憶體，避免每 3 分鐘輪詢重打 Overpass）
    const { counties, routeRoads } = await this.resolveRouteMeta(points, opts);
    const plan = planTrafficScopes(counties);

    // 2. 載入靜態 Section/SectionShape 與 VD（24 小時快取，跨活動共用）
    const [staticSecResults, staticVdResults] = await Promise.all([
      Promise.all(plan.sectionScopes.map((scope) => this.staticCache.getSections(scope).then((r) => ({ scope, r })))),
      Promise.all(plan.vdScopes.map((scope) => this.staticCache.getVds(scope).then((r) => ({ scope, r })))),
    ]);

    let quotaPaused = false;
    const errors: string[] = [];
    const activeSectionScopes: string[] = [];
    const activeVdScopes: string[] = [];
    const allSections: StaticTrafficSection[] = [];
    const allVds: StaticTrafficVd[] = [];

    const bb = bboxOf(points)!;
    const secPadLat = (TRAFFIC_SECTION_CORRIDOR_M + 2000) / M_PER_DEG;
    const secPadLng = secPadLat / Math.max(0.2, Math.cos((((bb.minLat + bb.maxLat) / 2) * Math.PI) / 180));

    for (const { scope, r } of staticSecResults) {
      if (r.quotaPaused) quotaPaused = true;
      if (r.error) errors.push(r.error);
      if (r.ok && r.items.length > 0) {
        const nearby = r.items.filter((sec) =>
          sectionIntersectsRouteBbox(
            sec,
            bb.minLat - secPadLat,
            bb.maxLat + secPadLat,
            bb.minLng - secPadLng,
            bb.maxLng + secPadLng,
          ),
        );
        if (nearby.length > 0) {
          activeSectionScopes.push(scope);
          allSections.push(...nearby);
        }
      }
    }

    const corridor = new RouteCorridor(points);
    for (const { scope, r } of staticVdResults) {
      if (r.quotaPaused) quotaPaused = true;
      if (r.error) errors.push(r.error);
      if (r.ok && r.items.length > 0) {
        const nearby = r.items.filter((vd) => corridor.locate(vd, TRAFFIC_VD_CORRIDOR_M) !== null);
        if (nearby.length > 0) {
          activeVdScopes.push(scope);
          allVds.push(...nearby);
        }
      }
    }

    // 3. 只針對路線周圍確實有靜態圖資的範圍抓取動態 Live / Live/VD（3 分鐘快取，跨活動共用）
    const [liveSecResults, liveVdResults] = await Promise.all([
      Promise.all(
        activeSectionScopes.map((scope) =>
          this.fetchDynamicFeed<TdxLiveTrafficRow>(
            `traffic:live:sections:v1:${scope}`,
            tdxScopePath('Live', scope),
            `TDX 即時路況 (${scope})`,
            TDX_SELECT_LIVE,
            ['LiveTraffics', 'value'],
          ),
        ),
      ),
      Promise.all(
        activeVdScopes.map((scope) =>
          this.fetchDynamicFeed<TdxVdLiveRow>(
            `traffic:live:vd:v1:${scope}`,
            tdxScopePath('Live/VD', scope),
            `TDX 即時 VD (${scope})`,
            TDX_SELECT_VD_LIVE,
            ['VDLives', 'value'],
          ),
        ),
      ),
    ]);

    const liveSections = new Map<string, ParsedLiveSection>();
    const liveVds = new Map<string, { row: TdxVdLiveRow; fetchedAt: number | null }>();

    let okFeeds = 0;
    let failedFeeds = 0;
    let latestFetchedAt: number | null = null;

    for (const res of liveSecResults) {
      if (res.quotaPaused) quotaPaused = true;
      if (res.error) errors.push(res.error);
      if (res.ok) {
        okFeeds++;
        if (res.fetchedAt !== null) {
          latestFetchedAt = latestFetchedAt === null ? res.fetchedAt : Math.max(latestFetchedAt, res.fetchedAt);
        }
        for (const [id, parsed] of indexLiveTraffic(res.rows, res.fetchedAt)) {
          liveSections.set(id, parsed);
        }
      } else {
        failedFeeds++;
      }
    }

    for (const res of liveVdResults) {
      if (res.quotaPaused) quotaPaused = true;
      if (res.error) errors.push(res.error);
      if (res.ok) {
        okFeeds++;
        if (res.fetchedAt !== null) {
          latestFetchedAt = latestFetchedAt === null ? res.fetchedAt : Math.max(latestFetchedAt, res.fetchedAt);
        }
        for (const row of res.rows) {
          const id = row.VDID?.trim();
          if (id) liveVds.set(id, { row, fetchedAt: res.fetchedAt });
        }
      } else {
        failedFeeds++;
      }
    }

    // 若配額已達 95% 暫停門檻且本次有呼叫被擋或靜態載入被擋
    if (quotaPaused || this.deps.tdx.quotaStatus().paused) {
      const hasAnyData = okFeeds > 0;
      const segments = hasAnyData
        ? matchTrafficToRoute({ points, sections: allSections, liveSections, vds: allVds, liveVds, routeRoads })
        : noDataSegments(totalM);
      return {
        segments,
        updatedAt: latestFetchedAt,
        liveAvailable: false,
        warning: TRAFFIC_QUOTA_PAUSED_WARNING,
        sources: [
          {
            source: 'tdx',
            state: hasAnyData ? 'partial' : 'error',
            fetchedAt: latestFetchedAt,
            error: TRAFFIC_QUOTA_PAUSED_WARNING,
          },
        ],
        attribution: TRAFFIC_ATTRIBUTION,
      };
    }

    const staticFailed =
      staticSecResults.some((x) => !x.r.ok) || staticVdResults.some((x) => !x.r.ok);
    const totalDynamicFeeds = liveSecResults.length + liveVdResults.length;

    // 所有需要抓的動態或靜態都失敗
    if ((totalDynamicFeeds > 0 && okFeeds === 0) || (totalDynamicFeeds === 0 && staticFailed && allSections.length === 0 && allVds.length === 0)) {
      const errMsg = uniqueStrings(errors).join('；') || 'TDX 服務暫時無法連線';
      return {
        segments: noDataSegments(totalM),
        updatedAt: null,
        liveAvailable: false,
        warning: `即時車流暫時無法取得（${errMsg}）`,
        sources: [{ source: 'tdx', state: 'error', fetchedAt: null, error: errMsg }],
        attribution: TRAFFIC_ATTRIBUTION,
      };
    }

    const segments = matchTrafficToRoute({
      points,
      sections: allSections,
      liveSections,
      vds: allVds,
      liveVds,
      routeRoads,
    });

    const partial = failedFeeds > 0 || staticFailed;
    const errMsg = partial ? uniqueStrings(errors).join('；') || '部分即時車流資料無法取得' : null;
    const tdxStatus: MapDataSourceStatus = {
      source: 'tdx',
      state: partial ? 'partial' : 'ok',
      fetchedAt: latestFetchedAt ?? this.now(),
      error: errMsg,
    };

    return {
      segments,
      updatedAt: latestFetchedAt,
      liveAvailable: true,
      warning: partial ? `部分即時車流暫時無法取得（${errMsg}）` : null,
      sources: [tdxStatus],
      attribution: TRAFFIC_ATTRIBUTION,
    };
  }

  private async resolveRouteMeta(
    points: readonly RoutePoint[],
    opts: RouteTrafficQueryOpts,
  ): Promise<{ counties: string[]; routeRoads: RouteRoadSegment[] }> {
    if (opts.counties && opts.routeRoads) {
      return { counties: [...opts.counties], routeRoads: [...opts.routeRoads] };
    }

    const key = routeMetaKey(points);
    const now = this.now();
    const cached = this.routeMetaCache.get(key);
    if (cached && now - cached.cachedAt < ROUTE_META_CACHE_TTL_MS) {
      return {
        counties: opts.counties ? [...opts.counties] : cached.counties,
        routeRoads: opts.routeRoads ? [...opts.routeRoads] : cached.routeRoads,
      };
    }

    let counties: string[] = opts.counties ? [...opts.counties] : [];
    let routeRoads: RouteRoadSegment[] = opts.routeRoads ? [...opts.routeRoads] : [];

    if ((!opts.counties || !opts.routeRoads) && this.deps.roadLabels) {
      try {
        const labels = await this.deps.roadLabels.labels(points);
        if (!opts.counties) {
          counties = uniqueStrings(labels.areas.map((a) => a.county));
        }
        if (!opts.routeRoads) {
          routeRoads = labels.roads;
        }
      } catch {
        // 路名與行政區輔助查詢失敗時仍可退回座標框推測縣市
      }
    }

    if (counties.length === 0) {
      counties = inferCountiesFromPoints(points);
    }

    if (!opts.counties && !opts.routeRoads) {
      this.routeMetaCache.set(key, { counties, routeRoads, cachedAt: now });
    }
    return { counties, routeRoads };
  }

  private async fetchDynamicFeed<T>(
    cacheKey: string,
    path: string,
    label: string,
    select: readonly string[],
    arrayKeys: readonly string[],
  ): Promise<DynamicFeedResult<T>> {
    const now = this.now();
    const hit = this.deps.cache.get<{ rows: T[] }>(cacheKey);
    if (hit && now - hit.fetchedAt < this.dynamicTtlMs) {
      return { ok: true, rows: hit.value.rows, fetchedAt: hit.fetchedAt, quotaPaused: false, error: null };
    }

    return this.liveFlight.run(cacheKey, async () => {
      const latestNow = this.now();
      const latestHit = this.deps.cache.get<{ rows: T[] }>(cacheKey);
      if (latestHit && latestNow - latestHit.fetchedAt < this.dynamicTtlMs) {
        return { ok: true, rows: latestHit.value.rows, fetchedAt: latestHit.fetchedAt, quotaPaused: false, error: null };
      }

      try {
        const res = await this.deps.tdx.getJson<unknown>(path, {
          label,
          select,
          category: 'traffic',
          priority: 'normal',
          essential: false,
        });
        const rows = extractTdxArray<T>(res.data, arrayKeys);
        this.deps.cache.set(cacheKey, { rows }, res.fetchedAt);
        return { ok: true, rows, fetchedAt: res.fetchedAt, quotaPaused: false, error: null };
      } catch (err) {
        const quotaPaused = err instanceof TdxQuotaExceededError;
        const msg = err instanceof UpstreamError ? err.message : `${label} 查詢失敗`;
        return { ok: false, rows: [], fetchedAt: null, quotaPaused, error: msg };
      }
    }) as Promise<DynamicFeedResult<T>>;
  }
}
