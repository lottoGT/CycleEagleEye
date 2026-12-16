import { describe, expect, it } from 'vitest';
import type { Route, RoutePoint } from './schemas.js';
import { thinRoute } from './routeThinning.js';

const O = { lat: 25.03, lng: 121.56 };

/** 起點東 dxM、北 dyM 公尺 */
function offsetM(dxM: number, dyM: number): { lat: number; lng: number } {
  return {
    lat: O.lat + dyM / 111_320,
    lng: O.lng + dxM / (111_320 * Math.cos((O.lat * Math.PI) / 180)),
  };
}

function makeRoute(coords: Array<{ lat: number; lng: number }>): Route {
  let d = 0;
  const points: RoutePoint[] = coords.map((c, i) => {
    if (i > 0) {
      const a = coords[i - 1]!;
      d += Math.hypot(
        (c.lng - a.lng) * 111_320 * Math.cos((O.lat * Math.PI) / 180),
        (c.lat - a.lat) * 111_320,
      );
    }
    return { lat: c.lat, lng: c.lng, eleM: null, distM: Math.round(d * 10) / 10, gradePct: 0 };
  });
  return {
    id: 'r',
    name: 'T',
    source: 'planned',
    profile: null,
    waypoints: [],
    points,
    distanceM: points[points.length - 1]!.distM,
    ascentM: 0,
    descentM: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('thinRoute', () => {
  it('returns the route unchanged when it has no more points than maxPoints', () => {
    const route = makeRoute([O, offsetM(100, 0), offsetM(200, 10), offsetM(300, 0), offsetM(400, 5)]);
    expect(thinRoute(route, 10)).toBe(route);
    expect(thinRoute(route, 5)).toBe(route);
    expect(thinRoute(route, 5).points).toBe(route.points);
  });

  it('never exceeds maxPoints and keeps the original first and last point objects', () => {
    const route = makeRoute(Array.from({ length: 100 }, (_, i) => offsetM(i * 10, Math.sin(i) * 5)));
    const thinned = thinRoute(route, 10);
    expect(thinned.points.length).toBeLessThanOrEqual(10);
    expect(thinned.points[0]).toBe(route.points[0]);
    expect(thinned.points[thinned.points.length - 1]).toBe(route.points[route.points.length - 1]);
  });

  it('keeps only original point objects, in their original order', () => {
    const route = makeRoute(Array.from({ length: 50 }, (_, i) => offsetM(i * 20, Math.cos(i * 0.7) * 30)));
    const thinned = thinRoute(route, 7);
    let prev = -Infinity;
    for (const p of thinned.points) {
      expect(route.points).toContain(p);
      expect(p.distM).toBeGreaterThan(prev);
      prev = p.distM;
    }
  });

  it('keeps start, the sharp corner, and end when thinning an L line to 3 points', () => {
    const coords: Array<{ lat: number; lng: number }> = [];
    for (let i = 0; i <= 49; i++) coords.push(offsetM(i * 10, 0)); // 0..49：往東
    for (let i = 1; i <= 50; i++) coords.push(offsetM(490, i * 10)); // 50..99：往北
    const route = makeRoute(coords);
    expect(route.points.length).toBe(100);

    const thinned = thinRoute(route, 3);
    expect(thinned.points.length).toBe(3);
    expect(thinned.points[0]).toBe(route.points[0]);
    expect(thinned.points[1]).toBe(route.points[49]); // 拐角
    expect(thinned.points[2]).toBe(route.points[99]);
  });

  it('throws RangeError when maxPoints is below 2 or not an integer', () => {
    const route = makeRoute([O, offsetM(10, 0), offsetM(20, 5)]);
    for (const bad of [1, 0, 2.5]) {
      expect(() => thinRoute(route, bad)).toThrow(RangeError);
    }
  });
});
