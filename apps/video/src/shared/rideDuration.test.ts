import { describe, expect, it } from 'vitest';
import {
  ASCEND_DURATION_MAX_MS,
  ASCEND_DURATION_MIN_MS,
  computeAscendDurationMs,
  computeRideDurationMs,
  RIDE_DURATION_MAX_MS,
  RIDE_DURATION_MIN_MS,
} from './rideDuration.js';

describe('騎乘段片長 clamp(65 s + 82 s × km/100, 75 s, 300 s)', () => {
  it('36.6 km 約 95 秒、100 km 147 秒、200 km 229 秒，過短與過長各自夾到下限與上限', () => {
    expect(computeRideDurationMs(36_600)).toBe(95_012);
    expect(computeRideDurationMs(100_000)).toBe(147_000);
    expect(computeRideDurationMs(200_000)).toBe(229_000);
    expect(computeRideDurationMs(600_000)).toBe(RIDE_DURATION_MAX_MS);
    expect(computeRideDurationMs(5_000)).toBe(RIDE_DURATION_MIN_MS);
    expect(computeRideDurationMs(300_000)).toBe(RIDE_DURATION_MAX_MS);
  });
  it('單調不減', () => {
    let prev = 0;
    for (let km = 0; km <= 400; km += 5) {
      const ms = computeRideDurationMs(km * 1000);
      expect(ms).toBeGreaterThanOrEqual(prev);
      prev = ms;
    }
  });
});

describe('接近終點段長度：與騎乘段同速（最後 10% 的活動時間）', () => {
  it('騎乘 95 秒 → 約 10.6 秒；有下限與上限', () => {
    expect(computeAscendDurationMs(95_012, 0.9)).toBe(10_557);
    expect(computeAscendDurationMs(10_000, 0.9)).toBe(ASCEND_DURATION_MIN_MS);
    expect(computeAscendDurationMs(RIDE_DURATION_MAX_MS * 3, 0.9)).toBe(ASCEND_DURATION_MAX_MS);
  });
});
