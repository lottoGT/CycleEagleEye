import { expect, it } from 'vitest';
import { buildRoutePoints, haversineM } from '@cgel/shared';
import { gpsDrift, Motion, seededRandom, speedKmh, stopDistances } from './motion.js';

it('同種子 GPS 可重現，正常相鄰偏移平滑，包含偶發飄點', () => {
  const sample = () => {
    const fix = gpsDrift(seededRandom(721));
    return Array.from({ length: 1000 }, () => fix(24, 121));
  };
  const fixes = sample();
  expect(fixes).toEqual(sample());
  expect(fixes.some(p => p.accuracyM > 30)).toBe(true);
  fixes.forEach((p, i) => {
    const d = haversineM(p, { lat: 24, lng: 121 });
    expect(d > 2.9 && d < 8.1 || d > 29 && d < 81).toBe(true);
    const prev = fixes[i - 1];
    if (prev && prev.accuracyM < 10 && p.accuracyM < 10) expect(haversineM(prev, p)).toBeLessThan(2);
  });
});

it('坡度調速，紅燈停在路口、20 秒後繼續，無感測器不填零', () => {
  expect(speedKmh(28, 5)).toBeLessThan(28);
  expect(speedKmh(28, -6)).toBeGreaterThan(28);
  expect(speedKmh(28, -90)).toBe(75);
  const points = buildRoutePoints([{ lat: 24, lng: 121, eleM: null }, { lat: 24.02, lng: 121, eleM: null }]);
  const ride = new Motion(points, { flatKmh: 36, stops: [50], hr: false, power: false, source: 'phone', drift: false }, () => 0);
  expect(ride.sample(6, 1000)).toMatchObject({ speedMps: 0 });
  expect(ride.distanceM).toBe(50);
  expect(ride.sample(18, 2000).hrBpm).toBeUndefined();
  expect(ride.sample(2, 3000).powerW).toBeUndefined();
  expect(ride.distanceM).toBeCloseTo(60);
  expect(stopDistances(2000, [], () => 0)).toEqual([]);
  expect(stopDistances(2000, null, () => 0)).toEqual([450, 900, 1350, 1800]);
});
