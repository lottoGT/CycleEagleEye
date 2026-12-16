import { describe, expect, it } from 'vitest';
import { computeFireworksFrame } from './fireworks.js';

describe('computeFireworksFrame', () => {
  it('同一個 elapsedMs 每次呼叫結果完全一致（純函式，可供逐格錄影）', () => {
    const a = computeFireworksFrame(2600, 1080, 1920, false);
    const b = computeFireworksFrame(2600, 1080, 1920, false);
    expect(a).toEqual(b);
    expect(a.sparks.length).toBeGreaterThan(20);
  });

  it('在 8 秒終點階段內會有多種顏色的煙火', () => {
    const colors = new Set<string>();
    for (let ms = 300; ms <= 7500; ms += 700) {
      const frame = computeFireworksFrame(ms, 390, 844, false);
      for (const s of frame.sparks) colors.add(s.color);
    }
    expect(colors.size).toBeGreaterThanOrEqual(4);
  });

  it('prefers-reduced-motion 時不產生動態粒子，改為靜態亮光', () => {
    const frame = computeFireworksFrame(2500, 390, 844, true);
    expect(frame.reducedMotion).toBe(true);
    expect(frame.sparks).toHaveLength(0);
    expect(frame.staticGlows.length).toBeGreaterThan(0);
  });
});
