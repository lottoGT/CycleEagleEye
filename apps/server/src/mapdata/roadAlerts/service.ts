/**
 * 路線道路管制與即時事件整合服務（T2）：
 * 1. 比對固定管制表（fixedControls.json）
 * 2. 透過共用 TdxClient 抓 LiveEvent/Highway、News/Highway 與路線經過縣市的 LiveEvent/City（快取 12 分鐘）
 * 3. EventID 去重、錯放過濾、200 m 走廊與附近長區間比對、News 道路與地名比對
 * 4. TDX 失敗／未設金鑰／配額不足時誠實回報「即時事件暫時無法取得」，並附上授權顯名標示
 */
import {
  ROAD_ALERTS_ATTRIBUTION,
  RouteCorridor,
  type MapDataSourceStatus,
  type RoadAlert,
  type RoutePoint,
  type RouteRoadAlertsResponse,
} from '@cgel/shared';
import { InFlight, UpstreamError, type KvCache } from '../http.js';
import type { DecisionsClient } from '../../ai/decisions.js';
import type { RoadLabelService } from '../roadLabels.js';
import type { TdxClient } from '../tdx/client.js';
import { assessRoadAlerts, isNewsAlert } from './assess.js';
import { matchFixedControls } from './fixedControls.js';
import {
  TDX_LIVE_EVENT_CITIES,
  countyToTdxCity,
  deduplicateLiveEvents,
  inferCountiesFromPoints,
  matchLiveEventsWithMileage,
  matchNewsToRoute,
  type TdxLiveEventRow,
  type TdxNewsRow,
} from './tdxLive.js';

/** TDX 即時事件與最新消息快取時間：12 分鐘（規格 10–15 分鐘） */
export const ROAD_ALERTS_LIVE_TTL_MS = 12 * 60 * 1000;

export interface RoadAlertsDeps {
  tdx: TdxClient;
  cache: KvCache;
  roadLabels?: Pick<RoadLabelService, 'labels'>;
  decisions?: DecisionsClient | null;
  now?: () => number;
}

interface FeedResult<T> {
  ok: boolean;
  rows: T[];
  fetchedAt: number | null;
  error?: string;
}

function extractArray<T>(raw: unknown, keys: readonly string[]): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const k of keys) {
      if (Array.isArray(obj[k])) return obj[k] as T[];
    }
  }
  return [];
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

function isLowRelevanceNews(alert: RoadAlert): boolean {
  const prob = alert.aiAssessment?.relevantProb;
  return isNewsAlert(alert) && prob != null && prob < 0.2;
}

function aiPriorityScore(alert: RoadAlert): number | null {
  const ai = alert.aiAssessment;
  if (!ai) return null;
  const rel = ai.relevantProb ?? ai.onRouteProb ?? 0.5;
  const cyc = ai.affectsCyclingProb ?? 0.5;
  return rel * 0.6 + cyc * 0.4;
}

function sortAlerts(alerts: RoadAlert[]): RoadAlert[] {
  return [...alerts].sort((a, b) => {
    const aLowNews = isLowRelevanceNews(a);
    const bLowNews = isLowRelevanceNews(b);
    if (aLowNews !== bLowNews) return aLowNews ? 1 : -1;
    if (aLowNews && bLowNews) {
      const diff = (b.aiAssessment?.relevantProb ?? 0) - (a.aiAssessment?.relevantProb ?? 0);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    }

    if (a.routeKm !== null && b.routeKm !== null) {
      if (a.routeKm !== b.routeKm) return a.routeKm - b.routeKm;
      if (a.kind !== b.kind) return a.kind === 'fixed' ? -1 : 1;
      const sa = aiPriorityScore(a);
      const sb = aiPriorityScore(b);
      if (sa !== null && sb !== null && sa !== sb) return sb - sa;
      return a.id.localeCompare(b.id);
    }
    if (a.routeKm !== null) return -1;
    if (b.routeKm !== null) return 1;
    if (a.kind !== b.kind) return a.kind === 'fixed' ? -1 : 1;
    const sa = aiPriorityScore(a);
    const sb = aiPriorityScore(b);
    if (sa !== null && sb !== null && sa !== sb) return sb - sa;
    return a.id.localeCompare(b.id);
  });
}

export class RoadAlertsService {
  private readonly now: () => number;
  private readonly flight = new InFlight<FeedResult<unknown>>();

  constructor(private readonly deps: RoadAlertsDeps) {
    this.now = deps.now ?? Date.now;
  }

  async along(
    points: readonly RoutePoint[],
    opts: { roadNames?: readonly string[]; counties?: readonly string[] } = {},
  ): Promise<RouteRoadAlertsResponse> {
    const corridor = new RouteCorridor(points);
    const sources: MapDataSourceStatus[] = [];

    // 1. 取得沿線路名與縣市（有傳覆寫就用，否則向 roadLabels 查；失敗時以座標外框推估縣市）
    let labelRoads: string[] = [...(opts.roadNames ?? [])];
    let labelCounties: string[] = [...(opts.counties ?? [])];
    if ((!opts.roadNames || !opts.counties) && this.deps.roadLabels) {
      const labels = await this.deps.roadLabels.labels(points);
      if (!opts.roadNames) {
        labelRoads = uniqueStrings(labels.roads.flatMap((r) => [r.ref, r.name]));
      }
      if (!opts.counties) {
        labelCounties = uniqueStrings(labels.areas.map((a) => a.county));
      }
      for (const s of labels.sources) sources.push(s);
    }

    // 2. 固定管制表比對（永遠執行，不受 TDX 狀態影響）
    const fixedAlerts = matchFixedControls(corridor, labelRoads);
    const routeRoads = uniqueStrings([...labelRoads, ...fixedAlerts.map((a) => a.road)]);
    const routeCounties = labelCounties.length > 0 ? labelCounties : inferCountiesFromPoints(points);

    // 3. 整理支援／不支援的縣市與涵蓋缺口說明
    const tdxCities: string[] = [];
    const coverageNotices: string[] = [];
    for (const county of routeCounties) {
      const city = countyToTdxCity(county);
      if (city && TDX_LIVE_EVENT_CITIES.has(city)) {
        if (!tdxCities.includes(city)) tdxCities.push(city);
      } else {
        coverageNotices.push(`本路段經過「${county}」（TDX 不支援該縣市地方道路事件），僅含省道即時事件，地方縣／鄉道無 TDX 資料。`);
      }
    }

    // 4. 抓 TDX 即時事件與最新消息，並視設定進行 AI 輔助判讀（固定管制表不判讀）
    const { alerts: liveAlerts, liveAvailable, liveWarning, tdxSource } = await this.fetchLiveAlerts({
      corridor,
      routeRoads,
      // 外框可能同時涵蓋相鄰縣市，只用查到的行政區作為無座標新聞的依據。
      newsCounties: labelCounties,
      tdxCities,
    });
    sources.push(tdxSource);

    const assessedLiveAlerts = await assessRoadAlerts(this.deps.decisions, liveAlerts, routeRoads);

    return {
      alerts: sortAlerts([...fixedAlerts, ...assessedLiveAlerts]),
      routeRoads,
      routeCounties,
      liveAvailable,
      liveWarning,
      coverageNotices,
      sources,
      attribution: ROAD_ALERTS_ATTRIBUTION,
    };
  }

  private async fetchLiveAlerts(opts: {
    corridor: RouteCorridor;
    routeRoads: readonly string[];
    newsCounties: readonly string[];
    tdxCities: readonly string[];
  }): Promise<{
    alerts: RoadAlert[];
    liveAvailable: boolean;
    liveWarning: string | null;
    tdxSource: MapDataSourceStatus;
  }> {
    if (!this.deps.tdx.enabled) {
      return {
        alerts: [],
        liveAvailable: false,
        liveWarning: '即時事件暫時無法取得（尚未設定 TDX 金鑰，僅顯示固定管制表）',
        tdxSource: { source: 'tdx', state: 'disabled', fetchedAt: null, error: null },
      };
    }

    const tasks: Promise<FeedResult<TdxLiveEventRow> | FeedResult<TdxNewsRow>>[] = [
      this.fetchCachedFeed(
        'tdx:roadevent:highway:v1',
        '/v1/Traffic/RoadEvent/LiveEvent/Highway',
        'TDX 省道即時事件',
        (raw) => deduplicateLiveEvents(extractArray<TdxLiveEventRow>(raw, ['LiveEvents', 'Alerts', 'RoadEvents', 'Events', 'value'])),
      ),
      this.fetchCachedFeed(
        'tdx:news:highway:v1',
        '/v2/Road/Traffic/Live/News/Highway',
        'TDX 省道最新消息',
        (raw) => extractArray<TdxNewsRow>(raw, ['Newses', 'News', 'value']),
      ),
      ...opts.tdxCities.map((city) =>
        this.fetchCachedFeed(
          `tdx:roadevent:city:${city}:v1`,
          `/v1/Traffic/RoadEvent/LiveEvent/City/${city}`,
          `TDX ${city} 即時事件`,
          (raw) => deduplicateLiveEvents(extractArray<TdxLiveEventRow>(raw, ['LiveEvents', 'Alerts', 'RoadEvents', 'Events', 'value'])),
        ),
      ),
    ];

    const results = await Promise.all(tasks);
    const highwayEventsRes = results[0] as FeedResult<TdxLiveEventRow>;
    const newsRes = results[1] as FeedResult<TdxNewsRow>;
    const cityEventsRes = results.slice(2) as FeedResult<TdxLiveEventRow>[];

    let okCount = 0;
    let failCount = 0;
    const errors: string[] = [];
    let oldestFetchedAt: number | null = null;

    for (const r of results) {
      if (r.ok) {
        okCount++;
        if (r.fetchedAt !== null) {
          oldestFetchedAt = oldestFetchedAt === null ? r.fetchedAt : Math.min(oldestFetchedAt, r.fetchedAt);
        }
      } else {
        failCount++;
        if (r.error) errors.push(r.error);
      }
    }

    const allEvents = [
      ...(highwayEventsRes.ok ? highwayEventsRes.rows : []),
      ...cityEventsRes.flatMap((r) => (r.ok ? r.rows : [])),
    ];
    const now = this.now();
    const { alerts: eventAlerts, ranges } = matchLiveEventsWithMileage({
      events: allEvents,
      corridor: opts.corridor,
      routeRoads: opts.routeRoads,
      now,
    });
    const newsAlerts = newsRes.ok
      ? matchNewsToRoute({ news: newsRes.rows, routeRoads: opts.routeRoads, routeCounties: opts.newsCounties, ranges, now })
      : [];

    if (failCount === 0) {
      return {
        alerts: [...eventAlerts, ...newsAlerts],
        liveAvailable: true,
        liveWarning: null,
        tdxSource: { source: 'tdx', state: 'ok', fetchedAt: oldestFetchedAt, error: null },
      };
    }

    const errDetail = uniqueStrings(errors).join('；') || 'TDX 服務暫時無法連線';
    if (okCount === 0) {
      return {
        alerts: [],
        liveAvailable: false,
        liveWarning: `即時事件暫時無法取得（${errDetail}）`,
        tdxSource: { source: 'tdx', state: 'error', fetchedAt: null, error: errDetail },
      };
    }

    return {
      alerts: [...eventAlerts, ...newsAlerts],
      liveAvailable: false,
      liveWarning: `部分即時事件暫時無法取得（${errDetail}）`,
      tdxSource: { source: 'tdx', state: 'partial', fetchedAt: oldestFetchedAt, error: errDetail },
    };
  }

  private async fetchCachedFeed<T>(
    cacheKey: string,
    path: string,
    label: string,
    parse: (raw: unknown) => T[],
  ): Promise<FeedResult<T>> {
    const now = this.now();
    const hit = this.deps.cache.get<{ rows: T[] }>(cacheKey);
    if (hit && now - hit.fetchedAt < ROAD_ALERTS_LIVE_TTL_MS) {
      return { ok: true, rows: hit.value.rows, fetchedAt: hit.fetchedAt };
    }
    return this.flight.run(cacheKey, async () => {
      const latestNow = this.now();
      const latestHit = this.deps.cache.get<{ rows: T[] }>(cacheKey);
      if (latestHit && latestNow - latestHit.fetchedAt < ROAD_ALERTS_LIVE_TTL_MS) {
        return { ok: true, rows: latestHit.value.rows, fetchedAt: latestHit.fetchedAt };
      }
      try {
        const res = await this.deps.tdx.getJson<unknown>(path, {
          label,
          category: 'road_alerts',
          priority: 'high',
          essential: true,
        });
        const rows = parse(res.data);
        this.deps.cache.set(cacheKey, { rows }, res.fetchedAt);
        return { ok: true, rows, fetchedAt: res.fetchedAt };
      } catch (err) {
        const msg = err instanceof UpstreamError ? err.message : `${label} 查詢失敗`;
        return { ok: false, rows: [], fetchedAt: null, error: msg };
      }
    }) as Promise<FeedResult<T>>;
  }
}
