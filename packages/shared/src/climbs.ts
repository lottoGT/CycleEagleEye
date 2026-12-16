import type { RoutePoint } from './schemas.js';

const SMOOTH_RADIUS_M = 40;
const GRADE_WINDOW_M = 200;
const MIN_GAIN_M = 50;
const MIN_AVERAGE_PCT = 3;
const DIP_M = 20;
const DIP_FRACTION = 0.1;

// 分數 = 長度（公尺）× 平均坡度（百分比）。小而達偵測門檻的坡也列為 4 級。
const CATEGORIES = [[80_000, 'HC'], [64_000, '1'], [32_000, '2'], [16_000, '3'], [0, '4']] as const;

export interface DetectedClimb {
  startIndex: number;
  summitIndex: number;
  startKm: number;
  summitKm: number;
  lengthM: number;
  gainM: number;
  averageGradePct: number;
  maxGradePct: number;
  summit: RoutePoint;
  score: number;
  category: (typeof CATEGORIES)[number][1];
}

/** 路線順序保留重複經過的山頭；缺海拔時切段，平滑與坡度都不跨缺口。 */
export function detectClimbs(points: readonly RoutePoint[]) {
  const climbs: DetectedClimb[] = [];
  let partialElevation = false;
  let first = 0;
  for (let i = 0; i <= points.length; i++) {
    if (i < points.length && points[i]!.eleM !== null) continue;
    if (i - first >= 2) detectRun(points, first, i, climbs);
    if (i < points.length) partialElevation = true;
    first = i + 1;
  }
  return { climbs, partialElevation };
}

function detectRun(points: readonly RoutePoint[], first: number, end: number, climbs: DetectedClimb[]) {
  const run = points.slice(first, end);
  // 梯形積分算距離加權移動平均，避免密集取樣的髮夾彎被過度加權。
  const area = [0];
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1]!, b = run[i]!;
    area.push(area[i - 1]! + (b.distM - a.distM) * (a.eleM! + b.eleM!) / 2);
  }
  function integralAt(d: number, i: number) {
    const a = run[i]!, b = run[i + 1];
    const dx = d - a.distM;
    if (!b || dx === 0) return area[i]!;
    const slope = (b.eleM! - a.eleM!) / (b.distM - a.distM);
    return area[i]! + dx * (a.eleM! + slope * dx / 2);
  }
  let left = 0, right = 0;
  const heights = run.map(p => {
    const radius = Math.min(SMOOTH_RADIUS_M, p.distM - run[0]!.distM, run.at(-1)!.distM - p.distM);
    if (radius <= 0) return p.eleM!;
    const lo = p.distM - radius, hi = p.distM + radius;
    while (left + 1 < run.length && run[left + 1]!.distM <= lo) left++;
    while (right + 1 < run.length && run[right + 1]!.distM <= hi) right++;
    return (integralAt(hi, right) - integralAt(lo, left)) / (2 * radius);
  });

  let base = 0, peak = 0;
  function finish() {
    const summit = run[peak]!;
    const start = run[base]!;
    const lengthM = summit.distM - start.distM;
    const gainM = heights[peak]! - heights[base]!;
    if (lengthM <= 0 || gainM < MIN_GAIN_M) return;
    const averageGradePct = 100 * gainM / lengthM;
    if (averageGradePct < MIN_AVERAGE_PCT) return;
    let maxGradePct = averageGradePct;
    let back = base;
    const window = Math.min(GRADE_WINDOW_M, lengthM);
    for (let i = base + 1; i <= peak; i++) {
      const d = run[i]!.distM - window;
      if (d < start.distM) continue;
      while (back + 1 < i && run[back + 1]!.distM <= d) back++;
      const span = run[back + 1]!.distM - run[back]!.distM;
      const t = span > 0 ? (d - run[back]!.distM) / span : 0;
      const h = heights[back]! + t * (heights[back + 1]! - heights[back]!);
      maxGradePct = Math.max(maxGradePct, 100 * (heights[i]! - h) / window);
    }
    const score = lengthM * averageGradePct;
    climbs.push({
      startIndex: first + base, summitIndex: first + peak, startKm: start.distM / 1000,
      summitKm: summit.distM / 1000, lengthM, gainM, averageGradePct, maxGradePct, summit, score,
      category: CATEGORIES.find(([threshold]) => score >= threshold)![1],
    });
  }
  for (let i = 1; i < run.length; i++) {
    if (heights[i]! > heights[peak]!) {
      peak = i;
    } else if (heights[i]! <= heights[base]! ||
      heights[peak]! - heights[i]! >= Math.max(DIP_M, DIP_FRACTION * (heights[peak]! - heights[base]!))) {
      finish();
      base = peak = i;
    }
  }
  finish();
}
