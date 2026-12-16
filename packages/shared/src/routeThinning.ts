import type { Route, RoutePoint } from './schemas.js';

/** 等矩形投影：以 (lat0, lng0) 為原點的平面公尺座標 */
function toLocal(p: RoutePoint, lat0: number, lng0: number): { x: number; y: number } {
  const cos = Math.cos((lat0 * Math.PI) / 180);
  return {
    x: (p.lng - lng0) * cos * 111_320,
    y: (p.lat - lat0) * 111_320,
  };
}

/** p 到 a→b 直線的垂直距離（公尺） */
function perpM(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(px - ax, py - ay);
  return Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
}

/**
 * Return a copy of `route` whose `points` has at most `maxPoints` entries.
 * - If route.points.length <= maxPoints, return the route unchanged (same object is fine).
 * - Otherwise keep a subset of the ORIGINAL point objects (never create, move or average points),
 *   in their original order, always including the first and the last point.
 * - Choose which points to keep with the Douglas–Peucker idea: points that deviate most from
 *   the straight line between their neighbours are the most important. A simple, correct
 *   approach: compute an importance score for every point using recursive Douglas–Peucker
 *   (the score of a point is the perpendicular distance at which it would be selected),
 *   then keep the first point, the last point and the (maxPoints - 2) highest-scoring others.
 * - Distances: convert lat/lng to local metres with an equirectangular projection around the
 *   route's first point (x = dLng * cos(lat0) * 111320, y = dLat * 111320). Ignore elevation.
 * - All other Route fields (id, name, distanceM, ascentM, descentM, waypoints, etc.) stay unchanged.
 * - Throws RangeError if maxPoints < 2 or is not an integer.
 * - Must not use any Node or DOM API (this package runs in browsers too).
 */
export function thinRoute(route: Route, maxPoints: number): Route {
  if (!Number.isInteger(maxPoints) || maxPoints < 2) {
    throw new RangeError('maxPoints must be an integer >= 2');
  }
  const pts = route.points;
  if (pts.length <= maxPoints) return route;

  const n = pts.length;
  const lat0 = pts[0]!.lat;
  const lng0 = pts[0]!.lng;
  const xy = pts.map((p) => toLocal(p, lat0, lng0));

  // 每個點的重要性分數 = 遞迴 Douglas–Peucker 第一次選到它時的垂直距離
  // （用顯式堆疊走同一個遞迴，避免路線很長時爆呼叫堆疊）
  const score: number[] = new Array(n).fill(0);
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    if (hi - lo < 2) continue;
    let m = -1;
    let best = 0;
    for (let k = lo + 1; k < hi; k++) {
      const d = perpM(xy[k]!.x, xy[k]!.y, xy[lo]!.x, xy[lo]!.y, xy[hi]!.x, xy[hi]!.y);
      if (d > best) {
        best = d;
        m = k;
      }
    }
    if (m === -1) continue; // 全部共線，分數都是 0，沒有子區段要再算
    if (score[m] === 0) score[m] = best;
    stack.push([m, hi], [lo, m]);
  }

  const interior = pts
    .map((p, i) => ({ p, i, s: score[i]! }))
    .slice(1, n - 1)
    .sort((a, b) => b.s - a.s)
    .slice(0, maxPoints - 2)
    .sort((a, b) => a.i - b.i)
    .map((e) => e.p);

  return { ...route, points: [pts[0]!, ...interior, pts[n - 1]!] };
}
