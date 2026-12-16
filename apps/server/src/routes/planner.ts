/**
 * 逐段規劃：圖釘 i → i+1 各自向 BRouter 計算並快取，新增或拖動一根圖釘只會重算相鄰路段。
 * 參考舊版 RouteService 的 snapWaypointsToRoads / routeLegCached / buildRouteFromLegs。
 * 任何一段失敗就整體失敗（PlanFailure），不拼接假路段。
 */
import {
  buildRoutePoints,
  type LegFailure,
  type PlannedLeg,
  type PlanRouteResponse,
  type RoutingProfile,
  type Waypoint,
} from '@cgel/shared';
import { RoutingError, type LegPoint, type LegRouter } from './brouter.js';
import { cleanRouteElevation, type RouteElevationCleaner } from './elevation.js';

const CACHE_MAX = 800;
const CONCURRENCY = 4;

export class PlanFailure extends Error {
  constructor(public readonly failedLegs: LegFailure[]) {
    super(failedLegs[0]?.message ?? '路線規劃失敗');
    this.name = 'PlanFailure';
  }
  /** 路網下載中優先，其次引擎離線、逾時，其餘都是規劃失敗 */
  get code() {
    if (this.failedLegs.some((f) => f.code === 'engine_downloading')) return 'engine_downloading';
    if (this.failedLegs.some((f) => f.code === 'engine_offline')) return 'engine_offline';
    if (this.failedLegs.some((f) => f.code === 'timeout')) return 'timeout';
    return this.failedLegs[0]?.code ?? 'routing_failed';
  }
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function normalizeWaypoint(w: Waypoint): Waypoint {
  const out: Waypoint = { lat: r6(w.lat), lng: r6(w.lng) };
  const name = w.name?.trim();
  if (name) out.name = name;
  return out;
}

export interface Planner {
  plan(waypoints: Waypoint[], profile: RoutingProfile): Promise<PlanRouteResponse>;
}

export interface PlannerOptions {
  cleanElevation?: RouteElevationCleaner;
}

export function createPlanner(routeLeg: LegRouter, opts: PlannerOptions = {}): Planner {
  const cleanElevation = opts.cleanElevation ?? cleanRouteElevation;
  /** LRU：Map 的插入順序就是使用順序。存 Promise，同一段同時被要求時只算一次 */
  const cache = new Map<string, Promise<LegPoint[]>>();

  function legCached(from: Waypoint, to: Waypoint, profile: RoutingProfile): { promise: Promise<LegPoint[]>; fresh: boolean } {
    const key = `${profile}|${from.lat},${from.lng}|${to.lat},${to.lng}`;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return { promise: hit, fresh: false };
    }
    const promise = routeLeg(from, to, profile);
    cache.set(key, promise);
    // 失敗的不快取，下次重試（例如引擎剛啟動）
    promise.catch(() => {
      if (cache.get(key) === promise) cache.delete(key);
    });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
    return { promise, fresh: true };
  }

  return {
    async plan(rawWaypoints, profile) {
      const waypoints = rawWaypoints.map(normalizeWaypoint);
      const n = waypoints.length - 1;
      const results: ({ ok: true; points: LegPoint[]; fresh: boolean } | { ok: false; failure: LegFailure })[] =
        new Array(n);

      let next = 0;
      const worker = async () => {
        while (next < n) {
          const i = next++;
          const { promise, fresh } = legCached(waypoints[i] as Waypoint, waypoints[i + 1] as Waypoint, profile);
          try {
            results[i] = { ok: true, points: await promise, fresh };
          } catch (err) {
            const e = err instanceof RoutingError ? err : new RoutingError('routing_failed', String(err));
            results[i] = { ok: false, failure: { index: i, code: e.code, message: e.message } };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, n) }, worker));

      const failed = results.flatMap((r) => (r.ok ? [] : [r.failure]));
      if (failed.length) throw new PlanFailure(failed);

      // 串接：每段的第一點與上一段最後一點是同一個位置
      const raw: LegPoint[] = [];
      const ranges: { start: number; end: number; fresh: boolean }[] = [];
      results.forEach((r, i) => {
        if (!r.ok) return;
        const start = Math.max(0, raw.length - 1);
        raw.push(...(i === 0 ? r.points : r.points.slice(1)));
        ranges.push({ start, end: raw.length - 1, fresh: r.fresh });
      });
      // buildRoutePoints 會去掉相鄰的重複點，段落索引要換算到去重後的位置
      const rawPoints = buildRoutePoints(raw);
      const { points, stats } = cleanElevation(rawPoints);
      const legs: PlannedLeg[] = remapLegs(raw, points.length, ranges).map((l, i) => {
        const a = points[l.start];
        const b = points[l.end];
        return {
          index: i,
          startPoint: l.start,
          endPoint: l.end,
          distanceM: a && b ? Math.round(b.distM - a.distM) : 0,
          fresh: l.fresh,
        };
      });
      return { profile, waypoints, points, legs, ...stats };
    },
  };
}

/** 依照 buildRoutePoints 的去重規則（座標取 6 位後與前一點相同就略過）換算段落索引 */
function remapLegs(raw: LegPoint[], outLength: number, ranges: { start: number; end: number; fresh: boolean }[]) {
  const map: number[] = new Array(raw.length);
  let out = -1;
  let prevKey = '';
  raw.forEach((p, i) => {
    const key = `${r6(p.lat)},${r6(p.lng)}`;
    if (key !== prevKey) out++;
    prevKey = key;
    map[i] = Math.min(out, outLength - 1);
  });
  return ranges.map((r) => ({ start: map[r.start] as number, end: map[r.end] as number, fresh: r.fresh }));
}
