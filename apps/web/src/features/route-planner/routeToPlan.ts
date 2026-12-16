import { haversineM, routeStats, type PlanRouteResponse, type Route } from '@cgel/shared';

/**
 * 把存好的路線轉成編輯器用的規劃結果，不必重新向 BRouter 要路線。
 * 段落邊界以「依序最接近每根圖釘的路線點」推回；匯入的路線（沒有圖釘）整條算一段。
 */
export function planFromRoute(route: Route): PlanRouteResponse {
  const pts = route.points;
  const stats = routeStats(pts);
  const bounds: number[] = [0];
  if (route.waypoints.length >= 2) {
    let from = 0;
    for (let i = 1; i < route.waypoints.length - 1; i++) {
      const w = route.waypoints[i]!;
      let best = from;
      let bestD = Infinity;
      for (let j = from; j < pts.length; j++) {
        const d = haversineM(w, pts[j]!);
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      bounds.push(best);
      from = best;
    }
  }
  bounds.push(Math.max(0, pts.length - 1));
  const legs = bounds.slice(1).map((end, i) => {
    const start = bounds[i]!;
    return {
      index: i,
      startPoint: start,
      endPoint: end,
      distanceM: Math.round((pts[end]?.distM ?? 0) - (pts[start]?.distM ?? 0)),
      fresh: false,
    };
  });
  return {
    profile: route.profile ?? 'fastbike',
    waypoints: route.waypoints,
    points: pts,
    legs,
    distanceM: route.distanceM,
    ascentM: route.ascentM,
    descentM: route.descentM,
    minEleM: stats.minEleM,
    maxEleM: stats.maxEleM,
  };
}
