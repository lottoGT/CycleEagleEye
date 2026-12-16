import { describe, expect, it } from 'vitest';
import { speedClass, speedTier, type SpeedTier } from './labelSpeed.js';

describe('speedTier', () => {
  it('升級必須超過門檻，可直接跳級', () => {
    expect(speedTier(30)).toBe('normal');
    expect(speedTier(30.01)).toBe('fast');
    expect(speedTier(35, 'fast')).toBe('fast');
    expect(speedTier(35.01)).toBe('sprint');
    expect(speedTier(27, 'sprint')).toBe('normal');
    expect(speedTier(29, 'sprint')).toBe('fast');
  });

  it('上下震盪時維持級距，低於 33、28 才降級', () => {
    let tier: SpeedTier = 'normal';
    const samples = [31, 30, 29.9, 28, 36, 35, 34.9, 33, 32.9, 34, 27.9, 29];
    expect(samples.map((kph) => (tier = speedTier(kph, tier)))).toEqual([
      'fast', 'fast', 'fast', 'fast', 'sprint', 'sprint', 'sprint', 'sprint', 'fast', 'fast', 'normal', 'normal',
    ]);
  });

  it.each([null, NaN, Infinity, 0])('沒有有效速度或停車時清除特效 (%s)', (kph) => {
    expect(speedTier(kph, 'sprint')).toBe('normal');
  });

  it('每一級都有對應的標籤樣式', () => {
    expect([28, 32, 38].map((kph) => speedClass[speedTier(kph)])).toEqual([
      'sp-rider-label--normal', 'sp-rider-label--fast', 'sp-rider-label--sprint',
    ]);
  });
});
