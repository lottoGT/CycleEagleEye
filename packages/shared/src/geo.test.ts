import { describe, expect, it } from 'vitest';
import { bearingDeg, haversineM } from './geo.js';

describe('geo', () => {
  it('measures one degree of latitude as about 111 km', () => {
    const d = haversineM({ lat: 24, lng: 121 }, { lat: 25, lng: 121 });
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('gives cardinal bearings', () => {
    expect(bearingDeg({ lat: 24, lng: 121 }, { lat: 25, lng: 121 })).toBeCloseTo(0, 5);
    expect(bearingDeg({ lat: 24, lng: 121 }, { lat: 24, lng: 122 })).toBeCloseTo(90, 0);
  });
});
