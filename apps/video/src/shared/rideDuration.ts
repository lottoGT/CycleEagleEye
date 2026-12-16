/**
 * 手繪版騎乘段片長（T-30-04 依使用者決定縮短，原本 60 s + 200 s/100 km 的 36.6 km 片長 2:42 太長）。
 *
 * 騎乘段 = clamp(65 秒 + 82 秒 × 公里數 ÷ 100, 75 秒, 300 秒)
 *   36.6 km → 約 95 秒（總片長約 2:00），100 km → 147 秒（約 3:00），200 km → 229 秒（約 4:30）。
 *   300 秒上限約在 287 km 碰到，600 km 時為上限。
 *
 * 騎乘段之後的「接近終點」（ascend）段承接整場活動最後 10% 的時間（見 PAINTED_RIDE_PROGRESS_RATIO）。
 * 如果它仍固定 4.5 秒，最後 10% 會以騎乘段 2–3 倍的速度掃過，鏡頭追不上車手。
 * 所以這一段的長度跟著騎乘段等比例放大（讓兩段的影片速度相同），上限 30 秒。
 */
export const RIDE_FORMULA_BASE_MS = 65_000;
export const RIDE_FORMULA_PER_100KM_MS = 82_000;
export const RIDE_DURATION_MIN_MS = 75_000;
export const RIDE_DURATION_MAX_MS = 300_000;
/** 接近終點段的長度下限與上限（毫秒） */
export const ASCEND_DURATION_MIN_MS = 4_500;
export const ASCEND_DURATION_MAX_MS = 30_000;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function computeRideDurationMs(totalRouteDistM: number): number {
  const km = Math.max(0, totalRouteDistM) / 1000;
  const raw = RIDE_FORMULA_BASE_MS + RIDE_FORMULA_PER_100KM_MS * (km / 100);
  return Math.round(clamp(raw, RIDE_DURATION_MIN_MS, RIDE_DURATION_MAX_MS));
}

/**
 * 接近終點段長度：讓它的影片速度與騎乘段相同。
 * `progressRatio` 是騎乘段進度佔整場活動的比例（0.9）；ascend 承接剩下的 1 − ratio。
 */
export function computeAscendDurationMs(rideMs: number, progressRatio: number): number {
  const ratio = clamp(progressRatio, 0.05, 0.98);
  return Math.round(clamp((rideMs * (1 - ratio)) / ratio, ASCEND_DURATION_MIN_MS, ASCEND_DURATION_MAX_MS));
}
