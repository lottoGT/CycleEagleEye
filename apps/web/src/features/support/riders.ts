import {
  haversineM, projectOntoRoute, type RoomSnapshot, type RoutePoint, type SupportPosition,
} from '@cgel/shared';

export function nearbyRiders(snap: RoomSnapshot | null, points: RoutePoint[], position?: SupportPosition) {
  if (!snap) return [];
  const progress = position ? projectOntoRoute(points, position, position)?.routeDistM : undefined;
  const states = new Map(snap.states.map(s => [s.riderId, s]));
  return snap.riders.map(rider => {
    const state = states.get(rider.id);
    const distance = position && state ? haversineM(position, state) : null;
    const delta = progress != null && state?.routeDistM != null ? state.routeDistM - progress : null;
    const direction = delta == null || Math.abs(delta) < 1 ? '' : delta > 0 ? '前方' : '後方';
    return { rider, state, distance, direction };
  }).sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
}

export type NearbyRiders = ReturnType<typeof nearbyRiders>;
