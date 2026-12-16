/**
 * 團體功率榜、耐力榜與主辦人指定的登山王／衝刺站點榜。
 * 只用截斷前的樣本與軌跡；功率榜／耐力榜在 shareMetrics 為 false 時不列入。
 * 最佳平均功率重用 effort.ts 的切段與滑動平均。
 */
import {
  RECAP_BOARD_MAX_ENTRIES,
  RECAP_GROUP_POWER_WINDOWS_S,
  RECAP_KOM_REACH_RADIUS_M,
  RECAP_KOM_REACH_TOL_M,
  haversineM,
  pointAtDistance,
  projectOntoRoute,
  type KomTrackPoint,
  type RecapEnduranceBoard,
  type RecapMarkerBoard,
  type RecapPowerBoard,
  type RouteMarker,
  type RoutePoint,
} from '@cgel/shared';
import { ROUTE_MARKER_MAX_OFFSET_M } from '../../routes/store.js';
import { bestAverage, bestWindow, powerSecondSegments, powerSegments, type BestWindow, type EffortSample } from '../effort.js';

/** 耐力榜的基準：每人自己的 CP20（秒） */
export const ENDURANCE_BASE_WINDOW_S = 1200;
/** 耐力榜的功率平滑視窗（秒）：置中移動平均，避免一秒掉下來就斷掉 */
export const ENDURANCE_SMOOTH_S = 30;

export interface BoardRider {
  riderId: string;
  shareMetrics: boolean;
  /** 已截斷（只含截斷前）的樣本 */
  samples: readonly EffortSample[];
}

/** 最佳視窗與它是不是用到估算值（只看那個視窗，不看整場；Karoo 量測的車手偶爾幾秒估算值不會讓成績變「估」） */
export function bestPowerDetail(
  samples: readonly Pick<EffortSample, 't' | 'powerW' | 'powerEstimated'>[],
  windowS: number,
): { watts: number; estimated: boolean } | null {
  const b: BestWindow | null = bestWindow(powerSecondSegments(samples), windowS);
  return b === null ? null : { watts: Math.round(b.watts), estimated: b.estimated };
}

export function bestPowerOver(samples: readonly Pick<EffortSample, 't' | 'powerW'>[], windowS: number): number | null {
  let best: number | null = null;
  for (const seg of powerSegments(samples)) {
    const v = bestAverage(seg, windowS);
    if (v !== null && (best === null || v > best)) best = v;
  }
  return best === null ? null : Math.round(best);
}

export function computePowerBoards(riders: readonly BoardRider[], maxEntries = RECAP_BOARD_MAX_ENTRIES): RecapPowerBoard[] {
  return RECAP_GROUP_POWER_WINDOWS_S.map((windowS) => {
    const entries = riders
      .filter((r) => r.shareMetrics)
      .map((r) => ({ riderId: r.riderId, best: bestPowerDetail(r.samples, windowS) }))
      .filter((e): e is { riderId: string; best: { watts: number; estimated: boolean } } => e.best !== null)
      .map((e) => ({ riderId: e.riderId, watts: e.best.watts, estimated: e.best.estimated }))
      .sort((a, b) => b.watts - a.watts || a.riderId.localeCompare(b.riderId))
      .slice(0, maxEntries);
    return { windowS, entries };
  });
}

/** 置中移動平均（兩端用可用的點） */
export function smoothCentered(series: readonly number[], windowS: number): number[] {
  const half = Math.floor(windowS / 2);
  const prefix = [0];
  for (const v of series) prefix.push(prefix[prefix.length - 1]! + v);
  return series.map((_, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(series.length - 1, i + half);
    return (prefix[hi + 1]! - prefix[lo]!) / (hi - lo + 1);
  });
}

/**
 * 一位車手維持在自己 CP20 以上的最長連續時間（毫秒）。
 * 每一段連續資料（斷訊會切段）各自平滑；空檔不算維持。沒有 CP20 回 null。
 */
export function enduranceMs(samples: readonly Pick<EffortSample, 't' | 'powerW'>[]): number | null {
  return enduranceDetail(samples.map((s) => ({ ...s, powerEstimated: false })))?.durationMs ?? null;
}

/** 耐力榜一位車手的成績；estimated：CP20 的最佳視窗或最長那一段維持期間用到估算值 */
export function enduranceDetail(
  samples: readonly Pick<EffortSample, 't' | 'powerW' | 'powerEstimated'>[],
): { durationMs: number; estimated: boolean } | null {
  const cp20 = bestPowerDetail(samples, ENDURANCE_BASE_WINDOW_S);
  if (cp20 === null) return null;
  let longest = 0;
  let longestEst = false;
  for (const seg of powerSecondSegments(samples)) {
    const smooth = smoothCentered(seg.map((s) => s.w), ENDURANCE_SMOOTH_S);
    let run = 0;
    let runEst = false;
    for (let i = 0; i < smooth.length; i++) {
      if (smooth[i]! >= cp20.watts) {
        run++;
        runEst = runEst || seg[i]!.est;
        if (run > longest) {
          longest = run;
          longestEst = runEst;
        }
      } else {
        run = 0;
        runEst = false;
      }
    }
  }
  return { durationMs: longest * 1000, estimated: cp20.estimated || longestEst };
}

export function computeEnduranceBoard(riders: readonly BoardRider[], maxEntries = RECAP_BOARD_MAX_ENTRIES): RecapEnduranceBoard {
  const entries = riders
    .filter((r) => r.shareMetrics)
    .map((r) => ({ riderId: r.riderId, detail: enduranceDetail(r.samples) }))
    .filter((e): e is { riderId: string; detail: { durationMs: number; estimated: boolean } } => e.detail !== null)
    .map((e) => ({ riderId: e.riderId, durationMs: e.detail.durationMs, estimated: e.detail.estimated }))
    .sort((a, b) => b.durationMs - a.durationMs || a.riderId.localeCompare(b.riderId))
    .slice(0, maxEntries);
  return { entries };
}

interface ProjectedMarker {
  marker: RouteMarker;
  distM: number;
  orderIndex: number;
}

function resolveOnRouteMarkers(
  routePoints: readonly RoutePoint[] | null,
  markers: readonly RouteMarker[] | undefined,
): Array<ProjectedMarker & { displayName: string }> {
  if (!routePoints || routePoints.length < 2 || !markers || markers.length === 0) return [];
  const onRoute: ProjectedMarker[] = [];
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i]!;
    const p = projectOntoRoute(routePoints, { lat: m.lat, lng: m.lng }, { ts: 0, maxOffsetM: ROUTE_MARKER_MAX_OFFSET_M });
    if (!p) continue;
    onRoute.push({
      marker: m,
      distM: Math.round(p.routeDistM * 10) / 10,
      orderIndex: i,
    });
  }
  onRoute.sort((a, b) => a.distM - b.distM || a.orderIndex - b.orderIndex);
  let komCount = 0;
  let sprintCount = 0;
  return onRoute.map((item) => {
    const trimmed = item.marker.name.trim();
    const num = item.marker.kind === 'kom' ? ++komCount : ++sprintCount;
    const displayName = trimmed || (item.marker.kind === 'kom' ? `登山王 ${num}` : `衝刺 ${num}`);
    return { ...item, displayName };
  });
}

/** 用於比對快取場景與目前路線的站點設定是否一致 */
export function markerBoardsSignature(
  routePoints: readonly RoutePoint[] | null,
  markers: readonly RouteMarker[] | undefined,
): string {
  return resolveOnRouteMarkers(routePoints, markers)
    .map((m) => `${m.marker.id}:${m.marker.kind}:${m.displayName}:${m.distM}`)
    .join('|');
}

export function hasOnRouteKomMarker(boards: readonly RecapMarkerBoard[]): boolean {
  return boards.some((b) => b.kind === 'kom');
}

/**
 * 登山王／衝刺王站點榜：
 * - 離路線 > 200 m 的站點忽略不出榜；依路線里程排序。
 * - 名稱空白時依同類型順序補上「登山王 1」「衝刺 1」。
 * - 排名依每位車手（已截斷的軌跡）第一次通過該站點的先後，到達時刻以門檻線性內插（與 computeKomBoard 一致）。
 */
export function computeMarkerBoards(
  routePoints: readonly RoutePoint[] | null,
  markers: readonly RouteMarker[] | undefined,
  tracks: readonly { riderId: string; points: readonly KomTrackPoint[] }[],
  maxEntries = RECAP_BOARD_MAX_ENTRIES,
): RecapMarkerBoard[] {
  const resolved = resolveOnRouteMarkers(routePoints, markers);
  if (resolved.length === 0 || !routePoints) return [];

  return resolved.map(({ marker, distM, displayName }) => {
    const targetOnRoute = pointAtDistance(routePoints, distM) ?? { lat: marker.lat, lng: marker.lng };
    const threshold = Math.max(0, distM - RECAP_KOM_REACH_TOL_M);
    const entries: { riderId: string; reachedAt: number }[] = [];

    for (const tr of tracks) {
      const i = tr.points.findIndex((p, idx) => {
        if (p.distM === null || p.distM < threshold) return false;
        if (haversineM(p, targetOnRoute) < RECAP_KOM_REACH_RADIUS_M) return true;
        const prev = idx > 0 ? tr.points[idx - 1] : undefined;
        return Boolean(prev && prev.distM !== null && prev.distM <= distM && p.t - prev.t <= 30_000);
      });
      if (i < 0) continue;
      const hit = tr.points[i]!;
      const prev = tr.points[i - 1];
      let reachedAt = hit.t;
      if (prev && prev.distM !== null && hit.distM !== null && prev.distM < threshold && hit.distM > prev.distM && hit.t - prev.t <= 30_000) {
        reachedAt = Math.round(prev.t + ((threshold - prev.distM) / (hit.distM - prev.distM)) * (hit.t - prev.t));
      }
      entries.push({ riderId: tr.riderId, reachedAt });
    }

    entries.sort((a, b) => a.reachedAt - b.reachedAt || a.riderId.localeCompare(b.riderId));
    return {
      markerId: marker.id,
      kind: marker.kind,
      name: displayName,
      distM,
      lat: marker.lat,
      lng: marker.lng,
      entries: entries.slice(0, maxEntries),
    };
  });
}
