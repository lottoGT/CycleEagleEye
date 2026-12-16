/**
 * 儀表板時速與功率的 3 秒平均（T-30-03）。
 *
 * 在「活動時間」上取 [t − 3 s, t] 的平均，不是影片時間；影片跳過靜止時，活動時間會跳，平均照樣只看真實的前三秒。
 * - 只用真實取樣點之間的線性內插：視窗落在兩個相鄰取樣點之間（取樣間隔 > 3 秒）時，平均就是那一段的值；
 * - 視窗內沒有資料（超出軌跡範圍、落在中斷缺口、功率欄位為 null）就回 null，絕不補 0；
 * - 覆蓋不到 MIN_COVER_MS 的資料太少不算數，回 null。
 */
import type { AdaptedRiderTrack, AdaptedRiderTrackPoint } from '../painted/sceneAdapter.js';

export const MAP3D_AVG_WINDOW_MS = 3000;
/** 視窗內至少要有這麼長的有效資料才回數字 */
export const MAP3D_AVG_MIN_COVER_MS = 1000;
/** 功率只有一端有值時，只信任離有值端點這麼近的區間（與 sampleInstantPowerAtTime 相同） */
const POWER_ONE_SIDED_MAX_MS = 2000;

type TrackLike = Pick<AdaptedRiderTrack, 'points' | 'pauseGapThresholdMs'>;

/** 第一個 t ≥ ms 的索引（沒有則回傳 length） */
function lowerBound(pts: readonly AdaptedRiderTrackPoint[], ms: number): number {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 與視窗 [from, to] 相交的取樣區段（跳過中斷缺口與時間不遞增的區段） */
function* overlappingSegments(track: TrackLike, from: number, to: number): Generator<{ a: AdaptedRiderTrackPoint; b: AdaptedRiderTrackPoint; s: number; e: number }> {
  const pts = track.points;
  if (pts.length < 2 || to <= from) return;
  const gapMs = track.pauseGapThresholdMs ?? Infinity;
  // 包含 from 的區段起點是最後一個 t ≤ from 的點
  let i = Math.max(0, lowerBound(pts, from) - 1);
  for (; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (a.t >= to) break;
    if (b.t <= a.t) continue;
    if (b.t - a.t > gapMs) continue;
    const s = Math.max(a.t, from);
    const e = Math.min(b.t, to);
    if (e > s) yield { a, b, s, e };
  }
}

/** [t − windowMs, t] 的平均時速（km/h）；視窗內沒有足夠資料回 null */
export function trailingAverageSpeedKmh(track: TrackLike, tMs: number, windowMs = MAP3D_AVG_WINDOW_MS): number | null {
  let distM = 0;
  let coverMs = 0;
  for (const { a, b, s, e } of overlappingSegments(track, tMs - windowMs, tMs)) {
    // 里程投影有雜訊時相鄰兩點可能倒退，這一段算 0，不讓時速變負（與 sampleRiderTrackAtTime 一致）
    distM += Math.max(0, b.distM - a.distM) * ((e - s) / (b.t - a.t));
    coverMs += e - s;
  }
  if (coverMs < Math.min(MAP3D_AVG_MIN_COVER_MS, windowMs)) return null;
  return (distM / (coverMs / 1000)) * 3.6;
}

/** [t − windowMs, t] 的平均功率（W）；只平均有資料的部分，沒有資料回 null。估算標記：任何一個用到的端點是估算就算估算 */
export function trailingAveragePower(track: TrackLike, tMs: number, windowMs = MAP3D_AVG_WINDOW_MS): { powerW: number | null; estimated: boolean } {
  let weighted = 0;
  let coverMs = 0;
  let estimated = false;
  for (const { a, b, s, e } of overlappingSegments(track, tMs - windowMs, tMs)) {
    const pa = a.powerW;
    const pb = b.powerW;
    if (pa === null && pb === null) continue;
    const segMs = b.t - a.t;
    if (pa !== null && pb !== null) {
      // 線性內插的梯形積分
      const va = pa + ((pb - pa) * (s - a.t)) / segMs;
      const vb = pa + ((pb - pa) * (e - a.t)) / segMs;
      weighted += ((va + vb) / 2) * (e - s);
      coverMs += e - s;
      if (a.powerEstimated || b.powerEstimated) estimated = true;
      continue;
    }
    // 只有一端有值：只信任離該端點 2 秒內的那一小段
    const valid = pa !== null ? a : b;
    const lo = valid.t - POWER_ONE_SIDED_MAX_MS;
    const hi = valid.t + POWER_ONE_SIDED_MAX_MS;
    const ss = Math.max(s, lo);
    const ee = Math.min(e, hi);
    if (ee > ss) {
      weighted += valid.powerW! * (ee - ss);
      coverMs += ee - ss;
      if (valid.powerEstimated) estimated = true;
    }
  }
  if (coverMs < Math.min(MAP3D_AVG_MIN_COVER_MS, windowMs)) return { powerW: null, estimated: false };
  return { powerW: Math.round(weighted / coverMs), estimated };
}
