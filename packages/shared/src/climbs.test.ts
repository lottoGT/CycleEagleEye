import { expect, it } from 'vitest';
import wuling from '../../../apps/web/src/features/god-eye/fixtures/puli-wuling.json';
import { detectClimbs } from './climbs.js';

function profile(heights: (number | null)[], stepM = 200) {
  return heights.map((eleM, i) => ({ eleM, lat: 24, lng: 121 + i / 1000, distM: i * stepM, gradePct: 0 }));
}

it('merges a short dip and calculates the peak, net gain and windowed grades', () => {
  const points = profile([0, 20, 45, 39, 60, 80, 100]);
  const { climbs, partialElevation } = detectClimbs(points);
  expect(partialElevation).toBe(false);
  expect(climbs).toHaveLength(1);
  expect(climbs[0]).toMatchObject({ startKm: 0, summitKm: 1.2, lengthM: 1200, gainM: 100 });
  expect(climbs[0]!.summit).toBe(points.at(-1));
  expect(climbs[0]!.averageGradePct).toBeCloseTo(100 / 12);
  expect(climbs[0]!.maxGradePct).toBeGreaterThan(10);
});

it('preserves separate ascents even when the route returns over the same summit', () => {
  const points = profile([0, 60, 120, 40, 0, 40, 120, 60, 0]);
  expect(detectClimbs(points).climbs.map(c => c.summitIndex)).toEqual([2, 6]);
  points.forEach((p, i) => { if (i > 4) p.lng = points[8 - i]!.lng; });
  const climbs = detectClimbs(points).climbs;
  expect(climbs.map(c => c.summitKm)).toEqual([0.4, 1.2]);
  expect(climbs[0]!.summit.lng).toBe(climbs[1]!.summit.lng);
});

it('filters both low gain and gentle grades', () => {
  expect(detectClimbs(profile([0, 20, 40])).climbs).toEqual([]);
  expect(detectClimbs(profile([0, 30, 60], 1500)).climbs).toEqual([]);
});

it('never smooths or merges across a missing elevation', () => {
  const result = detectClimbs(profile([0, 30, null, 80, 110, null, 0, 60, 100]));
  expect(result.partialElevation).toBe(true);
  expect(result.climbs.map(c => [c.startIndex, c.summitIndex])).toEqual([[6, 8]]);
});

it('does not interpret a narrow DEM spike as a summit', () => {
  const points = profile([0, 0, 0, 80, 0, 0, 0]);
  [0, 50, 99, 100, 101, 150, 200].forEach((d, i) => { points[i]!.distM = d; });
  expect(detectClimbs(points).climbs).toEqual([]);
});

it('finds the Wuling pass at the end of the Puli fixture', () => {
  const { climbs } = detectClimbs(wuling.points);
  const pass = climbs.at(-1)!;
  expect(pass.summitKm).toBeCloseTo(56.2, 1);
  expect(pass.category).toBe('HC');
  expect(pass.summit.eleM).toBeGreaterThan(3250);
  expect(pass.summit.lat).toBeCloseTo(24.137, 2);
  expect(pass.summit.lng).toBeCloseTo(121.276, 2);
});

it('dampens a narrow DEM spike on a long steady climb', () => {
  const points = Array.from({ length: 201 }, (_, i) => {
    const distM = i * 10;
    const spike = distM >= 1000 && distM <= 1050 ? 6 : 0;
    return { eleM: distM * 0.06 + spike, lat: 24, lng: 121 + i / 1000, distM, gradePct: 0 };
  });
  const { climbs } = detectClimbs(points);
  expect(climbs).toHaveLength(1);
  expect(climbs[0]!.maxGradePct).toBeLessThan(12);
});

it('preserves a genuine 300 m 14% steep pitch', () => {
  const points = Array.from({ length: 61 }, (_, i) => {
    const distM = i * 25;
    let eleM: number;
    if (distM <= 500) eleM = distM * 0.05;
    else if (distM <= 800) eleM = 25 + (distM - 500) * 0.14;
    else eleM = 67 + (distM - 800) * 0.05;
    return { eleM, lat: 24, lng: 121 + i / 1000, distM, gradePct: 0 };
  });
  const { climbs } = detectClimbs(points);
  expect(climbs).toHaveLength(1);
  expect(climbs[0]!.maxGradePct).toBeGreaterThanOrEqual(13);
});
