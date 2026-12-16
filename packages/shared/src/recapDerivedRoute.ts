/**
 * 無路線活動的 3D 地圖版紀念影片：從已隱私遮罩的車手軌跡推導「影片路線」與各車手分段軌跡（純函式，無 Node/DOM 相依）。
 *
 * 規則：
 * - 團體版（riderId === null）：優先用領騎人（leaderRiderId）的遮罩後軌跡；沒有領騎人或領騎人軌跡不足時，用騎最遠的車手。
 * - 個人版（riderId !== null）：用該車手自己的遮罩後軌跡，絕不改拿別人的軌跡頂替。
 * - 推導不出有效軌跡（少於 DERIVED_ROUTE_MIN_POINTS 點或總長短於 DERIVED_ROUTE_MIN_LENGTH_M）時回明確錯誤，絕不造假。
 * - 各車手軌跡沿用 riderTrails.ts 的斷點切段（時間／距離缺口）與 Douglas–Peucker 抽稀，保留真實時間戳與累計距離。
 */
import { haversineM } from './geo.js';
import type { RecapMapRiderTrail, RecapMapRiderTrailPoint, RecapMapRiderTrailSegment } from './recapMap3d.js';
import {
  TRAIL_DEFAULT_MAX_POINTS,
  TRAIL_GAP_MAX_M,
  TRAIL_GAP_MAX_MS,
  TRAIL_MIN_STEP_M,
  thinTrailSegment,
} from './riderTrails.js';
import type { RoutePoint } from './schemas.js';

/** 推導影片路線所需的最少有效點數 */
export const DERIVED_ROUTE_MIN_POINTS = 2;
/** 推導影片路線所需的最小總里程（公尺），排除僅原地靜止或極短 GPS 飄移 */
export const DERIVED_ROUTE_MIN_LENGTH_M = 100;
/** 3D 地圖影片中每位車手軌跡的點數上限 */
export const RECAP_RIDER_TRAIL_MAX_POINTS = TRAIL_DEFAULT_MAX_POINTS;

export interface DerivedRouteTrackPoint {
  t: number;
  lat: number;
  lng: number;
}

export interface DerivedRouteRiderTrack {
  riderId: string;
  /** 已套用隱私遮罩與截斷的軌跡點 */
  points: readonly DerivedRouteTrackPoint[];
}

export interface DeriveVideoRouteInput {
  tracks: readonly DerivedRouteRiderTrack[];
  /** 個人版指定車手；團體版為 null */
  riderId: string | null;
  /** 活動指定的領騎人；沒有為 null */
  leaderRiderId: string | null;
  minPoints?: number;
  minLengthM?: number;
  minStepM?: number;
}

export type DeriveVideoRouteResult =
  | {
      ok: true;
      sourceRiderId: string;
      sourceReason: 'personal' | 'leader' | 'farthest';
      points: RoutePoint[];
      totalLengthM: number;
    }
  | {
      ok: false;
      code: 'insufficient_track' | 'rider_track_missing';
      message: string;
    };

function isValidPoint(p: DerivedRouteTrackPoint): boolean {
  return (
    Number.isFinite(p.t) &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lng >= -180 &&
    p.lng <= 180
  );
}

function sortChronological(points: readonly DerivedRouteTrackPoint[]): DerivedRouteTrackPoint[] {
  const valid: DerivedRouteTrackPoint[] = [];
  let sorted = true;
  for (const p of points) {
    if (!isValidPoint(p)) continue;
    if (valid.length > 0 && p.t < valid[valid.length - 1]!.t) sorted = false;
    valid.push(p);
  }
  if (!sorted) valid.sort((a, b) => a.t - b.t);
  return valid;
}

function buildRoutePointsFromTrack(
  rawPoints: readonly DerivedRouteTrackPoint[],
  minStepM: number,
): { points: RoutePoint[]; totalLengthM: number } {
  const ordered = sortChronological(rawPoints);
  if (ordered.length === 0) return { points: [], totalLengthM: 0 };

  const kept: DerivedRouteTrackPoint[] = [ordered[0]!];
  for (let i = 1; i < ordered.length; i++) {
    const cur = ordered[i]!;
    const prev = kept[kept.length - 1]!;
    if (cur.t <= prev.t) continue;
    if (haversineM(prev, cur) >= minStepM) {
      kept.push(cur);
    }
  }
  // 盡可能保留最後一個有效點（只要與前一點座標不同且時間較晚）
  const end = ordered[ordered.length - 1]!;
  const lastKept = kept[kept.length - 1]!;
  if (end.t > lastKept.t && haversineM(lastKept, end) > 0) {
    kept.push(end);
  }

  let accM = 0;
  const routePoints: RoutePoint[] = kept.map((p, idx) => {
    if (idx > 0) accM += haversineM(kept[idx - 1]!, p);
    return {
      lat: p.lat,
      lng: p.lng,
      eleM: null,
      distM: Math.round(accM * 10) / 10,
      gradePct: 0,
    };
  });

  return { points: routePoints, totalLengthM: accM };
}

/** 從遮罩後的車手軌跡推導無路線活動的 3D 地圖影片路線 */
export function deriveVideoRoute(input: DeriveVideoRouteInput): DeriveVideoRouteResult {
  const minPoints = input.minPoints ?? DERIVED_ROUTE_MIN_POINTS;
  const minLengthM = input.minLengthM ?? DERIVED_ROUTE_MIN_LENGTH_M;
  const minStepM = input.minStepM ?? TRAIL_MIN_STEP_M;
  const isValid = (built: { points: RoutePoint[]; totalLengthM: number }) =>
    built.points.length >= minPoints && built.totalLengthM >= minLengthM;

  if (input.riderId !== null) {
    const track = input.tracks.find((t) => t.riderId === input.riderId);
    if (!track || track.points.length === 0) {
      return {
        ok: false,
        code: 'rider_track_missing',
        message: '這位車手沒有公開騎乘軌跡，無法產生個人 3D 地圖影片',
      };
    }
    const built = buildRoutePointsFromTrack(track.points, minStepM);
    if (!isValid(built)) {
      return {
        ok: false,
        code: 'insufficient_track',
        message: '這位車手的公開騎乘軌跡太短或點數不足，無法產生個人 3D 地圖影片',
      };
    }
    return {
      ok: true,
      sourceRiderId: input.riderId,
      sourceReason: 'personal',
      points: built.points,
      totalLengthM: built.totalLengthM,
    };
  }

  // 團體版：優先領騎人，否則騎最遠的車手
  if (input.leaderRiderId !== null) {
    const leaderTrack = input.tracks.find((t) => t.riderId === input.leaderRiderId);
    if (leaderTrack && leaderTrack.points.length > 0) {
      const built = buildRoutePointsFromTrack(leaderTrack.points, minStepM);
      if (isValid(built)) {
        return {
          ok: true,
          sourceRiderId: input.leaderRiderId,
          sourceReason: 'leader',
          points: built.points,
          totalLengthM: built.totalLengthM,
        };
      }
    }
  }

  let best: { riderId: string; points: RoutePoint[]; totalLengthM: number } | null = null;
  for (const track of input.tracks) {
    const built = buildRoutePointsFromTrack(track.points, minStepM);
    if (!isValid(built)) continue;
    if (
      !best ||
      built.totalLengthM > best.totalLengthM ||
      (built.totalLengthM === best.totalLengthM && track.riderId < best.riderId)
    ) {
      best = { riderId: track.riderId, points: built.points, totalLengthM: built.totalLengthM };
    }
  }

  if (!best) {
    return {
      ok: false,
      code: 'insufficient_track',
      message: '這場無路線活動沒有足夠的公開騎乘軌跡，無法產生 3D 地圖影片',
    };
  }

  return {
    ok: true,
    sourceRiderId: best.riderId,
    sourceReason: 'farthest',
    points: best.points,
    totalLengthM: best.totalLengthM,
  };
}

export interface BuildRecapRiderTrailsOptions {
  maxPointsPerRider?: number;
  gapMaxMs?: number;
  gapMaxM?: number;
  minStepM?: number;
}

function thinTimedSegments(
  segments: readonly RecapMapRiderTrailSegment[],
  maxPoints: number,
): RecapMapRiderTrailSegment[] {
  if (segments.length === 0) return [];
  let total = 0;
  for (const s of segments) total += s.length;
  if (total <= maxPoints) return segments.map((s) => [...s]);

  const maxSegs = Math.max(1, Math.floor(maxPoints / 2));
  const kept = segments.length > maxSegs ? segments.slice(segments.length - maxSegs) : segments;

  const extraPool = maxPoints - kept.length * 2;
  const excessWeights = kept.map((s) => Math.max(0, s.length - 2));
  const totalExcess = excessWeights.reduce((a, b) => a + b, 0);

  const budgets = kept.map((_, i) =>
    totalExcess > 0 ? 2 + Math.floor((extraPool * excessWeights[i]!) / totalExcess) : 2,
  );
  let leftover = maxPoints - budgets.reduce((a, b) => a + b, 0);
  const order = kept
    .map((s, i) => ({ i, rem: s.length - budgets[i]! }))
    .sort((a, b) => b.rem - a.rem);
  for (const entry of order) {
    if (leftover <= 0) break;
    if (entry.rem <= 0) continue;
    const add = Math.min(leftover, entry.rem);
    budgets[entry.i]! += add;
    leftover -= add;
  }

  return kept.map((seg, i) => thinTrailSegment(seg, Math.min(seg.length, budgets[i]!)));
}

/**
 * 將已隱私遮罩且截斷的各車手軌跡轉為 3D 地圖版影片用的 RecapMapRiderTrail[]：
 * - 依時間與距離缺口切段（避免隱私區或斷訊拉出假直線）；
 * - 每位車手沿自己連續段累計 distM（跨缺口不計直線跳躍）；
 * - 抽稀至點數上限，保留真實起終點、時間戳與累計距離。
 */
export function buildRecapMapRiderTrails(
  tracks: readonly DerivedRouteRiderTrack[],
  opts: BuildRecapRiderTrailsOptions = {},
): RecapMapRiderTrail[] {
  const maxPointsPerRider = opts.maxPointsPerRider ?? RECAP_RIDER_TRAIL_MAX_POINTS;
  const gapMaxMs = opts.gapMaxMs ?? TRAIL_GAP_MAX_MS;
  const gapMaxM = opts.gapMaxM ?? TRAIL_GAP_MAX_M;
  const minStepM = opts.minStepM ?? TRAIL_MIN_STEP_M;

  if (!Number.isInteger(maxPointsPerRider) || maxPointsPerRider < 2) {
    throw new RangeError('maxPointsPerRider must be an integer >= 2');
  }

  const out: RecapMapRiderTrail[] = [];
  for (const track of tracks) {
    const ordered = sortChronological(track.points);
    if (ordered.length < 2) continue;

    const segments: RecapMapRiderTrailSegment[] = [];
    let accDistM = 0;
    let prev = ordered[0]!;
    let lastKept: RecapMapRiderTrailPoint = { t: prev.t, lat: prev.lat, lng: prev.lng, distM: 0 };
    let current: RecapMapRiderTrailPoint[] = [lastKept];

    for (let i = 1; i < ordered.length; i++) {
      const cur = ordered[i]!;
      if (cur.t <= prev.t) continue;
      const dt = cur.t - prev.t;
      const stepFromPrev = haversineM(prev, cur);
      prev = cur;

      if (dt > gapMaxMs || stepFromPrev > gapMaxM) {
        if (current.length >= 2) segments.push(current);
        lastKept = { t: cur.t, lat: cur.lat, lng: cur.lng, distM: Math.round(accDistM * 10) / 10 };
        current = [lastKept];
        continue;
      }

      const dFromKept = haversineM(lastKept, cur);
      if (dFromKept >= minStepM) {
        accDistM += dFromKept;
        lastKept = { t: cur.t, lat: cur.lat, lng: cur.lng, distM: Math.round(accDistM * 10) / 10 };
        current.push(lastKept);
      }
    }
    if (current.length >= 2) segments.push(current);
    if (segments.length === 0) continue;

    const thinned = thinTimedSegments(segments, maxPointsPerRider);
    if (thinned.length > 0) {
      out.push({ riderId: track.riderId, segments: thinned });
    }
  }

  return out;
}
