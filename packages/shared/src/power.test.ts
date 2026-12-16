import { describe, expect, it } from 'vitest';
import { estimatePowerW, resolvePower } from './power.js';

const rider = { riderKg: 68, bikeKg: 7.8, cdaM2: 0.32 };

describe('estimatePowerW', () => {
  it('gives a plausible flat-road figure at 32 km/h', () => {
    const w = estimatePowerW({ ...rider, speedMps: 32 / 3.6, gradePct: 0 });
    // 0.5·1.204·0.32·8.89³ ≈ 136 W 風阻 + 約 30 W 滾阻
    expect(w).toBeGreaterThan(150);
    expect(w).toBeLessThan(190);
  });

  it('is dominated by gravity on a climb', () => {
    const w = estimatePowerW({ ...rider, speedMps: 12 / 3.6, gradePct: 8 });
    // 75.8 kg · 9.81 · sin(atan 0.08) · 3.33 ≈ 197 W
    expect(w).toBeGreaterThan(200);
    expect(w).toBeLessThan(250);
  });

  it('never goes negative when coasting downhill, and is 0 when stopped or drifting at walking speed', () => {
    expect(estimatePowerW({ ...rider, speedMps: 15, gradePct: -10 })).toBe(0);
    expect(estimatePowerW({ ...rider, speedMps: 0.3, gradePct: 5 })).toBe(0);
    expect(estimatePowerW({ ...rider, speedMps: 1.1, gradePct: 8 })).toBe(0);
    expect(estimatePowerW({ ...rider, speedMps: Number.NaN, gradePct: 0 })).toBe(0);
  });

  it('clamps extreme DEM/GPS grade spikes at ±25%', () => {
    const atCap = estimatePowerW({ ...rider, speedMps: 4, gradePct: 25 });
    const spike = estimatePowerW({ ...rider, speedMps: 4, gradePct: 45 });
    expect(spike).toBe(atCap);
    expect(estimatePowerW({ ...rider, speedMps: 10, gradePct: -45 })).toBe(0);
  });

  it('heavier riders need more power uphill', () => {
    const light = estimatePowerW({ riderKg: 48, bikeKg: 7.2, cdaM2: 0.29, speedMps: 3, gradePct: 7 });
    const heavy = estimatePowerW({ riderKg: 100, bikeKg: 9, cdaM2: 0.39, speedMps: 3, gradePct: 7 });
    expect(heavy).toBeGreaterThan(light * 1.8);
  });
});

describe('resolvePower', () => {
  it('drops an implausible estimate instead of reporting it', () => {
    expect(resolvePower({ ...rider, speedMps: 400, gradePct: 0 })).toEqual({
      powerW: null,
      powerEstimated: false,
      wPerKg: null,
    });
  });

  it('prefers measured power and marks it as not estimated', () => {
    expect(resolvePower({ ...rider, measuredW: 250, speedMps: 8, gradePct: 0 })).toEqual({
      powerW: 250,
      powerEstimated: false,
      wPerKg: 3.68,
    });
  });

  it('estimates when there is no power meter and marks it', () => {
    const r = resolvePower({ ...rider, speedMps: 8, gradePct: 2 });
    expect(r.powerEstimated).toBe(true);
    expect(r.powerW).toBeGreaterThan(0);
    expect(r.wPerKg).toBeCloseTo(r.powerW! / 68, 2);
  });

  it('returns null instead of guessing when grade or speed is unknown', () => {
    expect(resolvePower({ ...rider, speedMps: 8, gradePct: null })).toEqual({
      powerW: null,
      powerEstimated: false,
      wPerKg: null,
    });
    expect(resolvePower({ ...rider, speedMps: null, gradePct: 0 }).powerW).toBeNull();
  });
});
