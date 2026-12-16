import { describe, expect, it } from 'vitest';
import { photoCardMotion } from './PhotoCard.js';

describe('photoCardMotion', () => {
  it('開頭從光點錨點放大彈出、中段完整靜止、尾段收回到錨點', () => {
    const start = photoCardMotion(0, false);
    const mid = photoCardMotion(0.5, false);
    const end = photoCardMotion(1, false);

    expect(start.opacity).toBe(0);
    expect(start.anchorWeight).toBeCloseTo(1, 5);
    expect(start.scale).toBeLessThan(0.3);

    expect(mid.opacity).toBe(1);
    expect(mid.anchorWeight).toBe(0);
    expect(mid.scale).toBe(1);

    expect(end.opacity).toBe(0);
    expect(end.anchorWeight).toBeCloseTo(1, 5);
    expect(end.scale).toBeLessThan(0.3);
  });

  it('prefers-reduced-motion 時不位移也不縮放', () => {
    for (const p of [0, 0.04, 0.5, 0.96, 1]) {
      const m = photoCardMotion(p, true);
      expect(m.scale).toBe(1);
      expect(m.anchorWeight).toBe(0);
    }
    expect(photoCardMotion(0.5, true).opacity).toBe(1);
    expect(photoCardMotion(0, true).opacity).toBe(0);
  });
});
