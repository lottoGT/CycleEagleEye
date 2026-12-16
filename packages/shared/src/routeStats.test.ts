import { describe, expect, it } from 'vitest';
import { buildRoutePoints, elevationGainLoss, routeStats } from './routeStats.js';

/** 沿經線往北，每點相距約 stepM 公尺 */
function line(eles: (number | null)[], stepM = 10) {
  const dLat = stepM / 111_195;
  return eles.map((eleM, i) => ({ lat: 24 + i * dLat, lng: 121, eleM }));
}

describe('buildRoutePoints', () => {
  it('accumulates distance and drops consecutive duplicates', () => {
    const raw = line([0, 0, 0]);
    const pts = buildRoutePoints([raw[0]!, raw[0]!, raw[1]!, raw[2]!]);
    expect(pts).toHaveLength(3);
    expect(pts[0]!.distM).toBe(0);
    expect(pts[2]!.distM).toBeCloseTo(20, 0);
  });

  it('computes a steady 8% grade', () => {
    // 每 10 m 升 0.8 m
    const pts = buildRoutePoints(line(Array.from({ length: 50 }, (_, i) => i * 0.8)));
    for (const p of pts.slice(5, -5)) expect(p.gradePct).toBeCloseTo(8, 0);
  });

  it('smooths single-point SRTM spikes', () => {
    const eles = Array.from({ length: 40 }, (_, i) => (i === 20 ? 108 : 100));
    const pts = buildRoutePoints(line(eles));
    // 單點 8 m 的尖刺，相鄰點計算若不平滑會是 ±80%
    expect(Math.max(...pts.map((p) => Math.abs(p.gradePct)))).toBeLessThan(10);
  });

  it('handles sparse points hundreds of metres apart (BRouter straight segments)', () => {
    // 0、500、1000 m，各升 30 m → 6%
    const pts = buildRoutePoints(line([0, 30, 60], 500));
    expect(pts[1]!.gradePct).toBeCloseTo(6, 1);
    expect(pts[0]!.gradePct).toBeCloseTo(6, 1);
  });

  it('keeps missing elevation as null and grade 0', () => {
    const pts = buildRoutePoints(line([null, null, null]));
    expect(pts.every((p) => p.eleM === null && p.gradePct === 0)).toBe(true);
    expect(routeStats(pts)).toMatchObject({ ascentM: 0, descentM: 0, minEleM: null, maxEleM: null });
  });
});

describe('elevationGainLoss', () => {
  it('ignores noise below the threshold', () => {
    const noisy = Array.from({ length: 200 }, (_, i) => ({ eleM: 100 + (i % 2 ? 2 : -2) }));
    expect(elevationGainLoss(noisy)).toEqual({ ascentM: 0, descentM: 0 });
  });

  it('counts a real climb and descent', () => {
    const up = Array.from({ length: 101 }, (_, i) => ({ eleM: 100 + i * 5 }));
    const down = Array.from({ length: 61 }, (_, i) => ({ eleM: 600 - i * 5 }));
    expect(elevationGainLoss([...up, ...down])).toEqual({ ascentM: 500, descentM: 300 });
  });

  it('counts a climb with noise on top', () => {
    const pts = Array.from({ length: 1001 }, (_, i) => ({ eleM: i * 0.5 + (i % 2 ? 1.5 : -1.5) }));
    const { ascentM, descentM } = elevationGainLoss(pts);
    expect(ascentM).toBeGreaterThan(490);
    expect(ascentM).toBeLessThan(505);
    expect(descentM).toBe(0);
  });

  it('skips points without elevation', () => {
    expect(elevationGainLoss([{ eleM: 0 }, { eleM: null }, { eleM: 20 }])).toEqual({ ascentM: 20, descentM: 0 });
  });
});
