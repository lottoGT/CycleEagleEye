import { describe, expect, it } from 'vitest';
import { buildRoutePoints } from '@cgel/shared';
import { countTrafficSignals } from './trafficSignals.js';

const pos = (x: number, y = 0) => ({ lng: x / 111320, lat: y / 111320, eleM: null });
const road = buildRoutePoints([pos(0), pos(1000)]);

describe('traffic signal intersections', () => {
  it('matches segment interiors within 15 m, clusters connected nodes within 30 m', () => {
    const result = countTrafficSignals(road, [pos(100, 14.9), pos(130, 14.9), pos(160, 14.9), pos(400, 15.1), pos(800)]);
    expect(result.count).toBe(2);
    expect(result.positions).toHaveLength(2);
    expect(result.perKm).toBeCloseTo(2, 1);
    expect(result.warning).toBe(false);
  });

  it('counts an intersection once on an out-and-back', () => {
    expect(countTrafficSignals(buildRoutePoints([pos(0), pos(1000), pos(0)]), [pos(500)]).count).toBe(1);
  });

  it('distinguishes sparse mapping from a signal-free road in a mapped neighbourhood', () => {
    expect(countTrafficSignals(road, []).warning).toBe(true);
    expect(countTrafficSignals(road, [pos(500, 160)])).toMatchObject({ count: 0, warning: false });
  });
});
