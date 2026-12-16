import {
  haversineM, pointAtDistance, RIDER_OFFLINE_AFTER_MS,
  type LatestRiderState, type PrivacyZone, type RoutePoint,
} from '@cgel/shared';
import { POSITION_MAX_AGE_MS } from '../../../../packages/shared/src/liveSnapshot.js';

// server 是唯一知道隱私區的地方。只回傳這份快照可用的座標，不下發區域、邊界距離或凍結原因。
export function displayPosition(
  state: LatestRiderState, points: readonly RoutePoint[] | null, now: number,
  zones: readonly PrivacyZone[],
) {
  const age = now - state.lastSeenAt;
  if (!state.speedKph || age <= 0 || age > POSITION_MAX_AGE_MS ||
      now - Math.max(state.lastSeenAt, state.aliveAt ?? 0) > RIDER_OFFLINE_AFTER_MS) return null;

  let advanceM = state.speedKph / 3.6 * Math.min(15, age / 1000);
  let routeDistM = state.routeDistM;
  let lat: number, lng: number;
  if (routeDistM !== null) {
    if (!points?.length) return null;
    advanceM = Math.min(advanceM, points.at(-1)!.distM - routeDistM);
    if (advanceM <= 0) return null;
    routeDistM += advanceM;
    const target = pointAtDistance(points, routeDistM);
    if (!target) return null;
    ({ lat, lng } = target);
  } else {
    if (state.headingDeg === null) return null;
    const rad = Math.PI / 180;
    const heading = state.headingDeg * rad;
    lat = state.lat + Math.cos(heading) * advanceM / 111195;
    lng = state.lng + Math.sin(heading) * advanceM / (111195 * Math.cos(state.lat * rad));
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  }

  if (zones.length) {
    // 整條外推折線都必須安全（含 GPS 到投影點的偏移）。保守用可達半徑，
    // 即使終點已穿出圓外也不放行，亦不把光點停在隱私區邊界。
    let reach = Math.max(advanceM, haversineM(state, { lat, lng }));
    if (points && state.routeDistM !== null && routeDistM !== null) {
      const start = pointAtDistance(points, state.routeDistM)!;
      reach = Math.max(reach, haversineM(state, start) + advanceM);
      for (const p of points) {
        if (p.distM > routeDistM) break;
        if (p.distM > state.routeDistM) reach = Math.max(reach, haversineM(state, p));
      }
    }
    if (zones.some(z => haversineM(state, z) <= z.radiusM + reach + 1)) return null;
  }
  return { lat, lng, routeDistM, riddenM: state.riddenM === null ? null : state.riddenM + advanceM };
}
