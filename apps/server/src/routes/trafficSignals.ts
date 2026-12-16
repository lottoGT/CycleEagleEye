import { haversineM, projectOntoRoute, type LatLng, type RoutePoint } from '@cgel/shared';
import type { Bounds } from '../mapdata/osmLocal/codec.js';

const CORRIDOR_M = 200;
const MERGE_M = 30;
const DEGREE_M = 111_000;

interface Stretch {
  points: RoutePoint[];
  box: Bounds;
  lengthM: number;
}

/** Shared endpoints keep the entire polyline inside the union of query boxes. */
export function routeStretches(points: readonly RoutePoint[]): Stretch[] {
  const stretches: Stretch[] = [];
  let start = 0;
  for (let end = 1; end < points.length; end++) {
    const lengthM = points[end]!.distM - points[start]!.distM;
    if (lengthM < 1000 && end < points.length - 1) continue;
    const vertices = points.slice(start, end + 1);
    const lat = vertices.map(p => p.lat);
    const lng = vertices.map(p => p.lng);
    const dy = CORRIDOR_M / DEGREE_M;
    const dx = dy / Math.cos(Math.max(...lat.map(Math.abs)) * Math.PI / 180);
    stretches.push({ points: vertices, lengthM, box: {
      minLat: Math.min(...lat) - dy, maxLat: Math.max(...lat) + dy,
      minLon: Math.min(...lng) - dx, maxLon: Math.max(...lng) + dx,
    } });
    start = end;
  }
  return stretches;
}

/** One representative OSM node per connected group, including when the route doubles back. */
function mergeIntersections(points: LatLng[]): LatLng[] {
  points.sort((a, b) => a.lat - b.lat || a.lng - b.lng);
  const parent = points.map((_, index) => index);
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  }
  points.forEach((point, i) => {
    for (let j = i - 1; j >= 0 && point.lat - points[j]!.lat <= MERGE_M / DEGREE_M; j--) {
      if (haversineM(point, points[j]!) <= MERGE_M) parent[root(i)] = root(j);
    }
  });
  return points.filter((_, index) => root(index) === index);
}

export function countTrafficSignals(points: RoutePoint[], signals: LatLng[]) {
  const matched = new Set<LatLng>();
  let sparseM = 0;
  for (const stretch of routeStretches(points)) {
    const b = stretch.box;
    let hasNearbySignal = false;
    for (const signal of signals) {
      if (signal.lat < b.minLat || signal.lat > b.maxLat || signal.lng < b.minLon || signal.lng > b.maxLon) continue;
      if (projectOntoRoute(stretch.points, signal, { ts: 0, maxOffsetM: 15 })) {
        matched.add(signal);
        hasNearbySignal = true;
      } else if (!hasNearbySignal) {
        hasNearbySignal = !!projectOntoRoute(stretch.points, signal, { ts: 0, maxOffsetM: CORRIDOR_M });
      }
    }
    if (!hasNearbySignal) sparseM += stretch.lengthM;
  }
  const positions = mergeIntersections([...matched]);
  const distanceM = points.at(-1)?.distM ?? 0;
  return {
    positions, count: positions.length,
    perKm: distanceM > 0 ? positions.length * 1000 / distanceM : null,
    warning: sparseM > 0 && sparseM >= distanceM / 2,
  };
}
