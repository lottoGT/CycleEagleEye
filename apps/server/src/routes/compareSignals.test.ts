import { expect, it } from 'vitest';
import { buildRoutePoints, routeStats, type PlanRouteResponse } from '@cgel/shared';
import { compareSignalRoutes, detourPercent, sameGeometry } from './compareSignals.js';
import { createPlanner } from './planner.js';

function plan(coords: [number, number][]): PlanRouteResponse {
  const points = buildRoutePoints(coords.map(([lat, lng]) => ({ lat, lng, eleM: null })));
  return { points, legs: [], waypoints: [], profile: 'fastbike', ...routeStats(points) };
}

it('compares detour to fastbike, including shorter routes and a zero-length baseline', () => {
  expect(detourPercent(1100, 1000)).toBe(10);
  expect(detourPercent(980, 1000)).toBe(-2);
  expect(detourPercent(10, 0)).toBeNull();
});

it('recognises the same geometry sampled differently and distinguishes a parallel road', () => {
  const a = plan([[24, 121], [24.02, 121]]);
  expect(sameGeometry(a, plan([[24, 121], [24.01, 121], [24.02, 121]]))).toBe(true);
  expect(sameGeometry(a, plan([[24, 121], [24.002, 121.0004], [24.018, 121.0004], [24.02, 121]]))).toBe(false);
});

it('keeps only the baseline when all other routes exceed their budgets', async () => {
  const planner = createPlanner(async (a, b, profile) => {
    const via = profile === 'fastbike' ? [] : [{ lat: 24.05, lng: 121.05 }];
    return [a, ...via, b].map(p => ({ ...p, eleM: null }));
  });
  const result = await compareSignalRoutes([{ lat: 24, lng: 121 }, { lat: 24.01, lng: 121 }], planner, () => []);
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]?.signals).toMatchObject({ count: 0, warning: true });
});
