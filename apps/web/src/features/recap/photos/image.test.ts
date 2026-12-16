import { describe, expect, it } from 'vitest';
import { RECAP_PHOTO_MAX_EDGE_PX } from '@cgel/shared';
import { computeResizedDimensions, orientationTransform } from './image.js';

describe('computeResizedDimensions', () => {
  it('未超過上限且方向為 1 時保持原尺寸', () => {
    expect(computeResizedDimensions(1600, 1200, 1)).toEqual({
      targetW: 1600,
      targetH: 1200,
      swapped: false,
      scale: 1,
    });
  });

  it('長邊超過 RECAP_PHOTO_MAX_EDGE_PX 時等比例縮小', () => {
    const res = computeResizedDimensions(4096, 3072, 1);
    expect(res.targetW).toBe(RECAP_PHOTO_MAX_EDGE_PX);
    expect(res.targetH).toBe(1536);
    expect(res.swapped).toBe(false);
    expect(res.scale).toBeCloseTo(0.5, 5);
  });

  it('Orientation 6（直立旋轉 90 度）對調寬高並依視覺長邊縮小', () => {
    // 原始像素 4000x3000 加上 Orientation 6，視覺上應是 1536x2048（直立）
    const res = computeResizedDimensions(4000, 3000, 6);
    expect(res.swapped).toBe(true);
    expect(res.targetW).toBe(1536);
    expect(res.targetH).toBe(RECAP_PHOTO_MAX_EDGE_PX);
  });

  it('Orientation 5、7、8 也會對調寬高，2、3、4 則維持原本寬高比', () => {
    expect(computeResizedDimensions(1200, 800, 8)).toMatchObject({ targetW: 800, targetH: 1200, swapped: true });
    expect(computeResizedDimensions(1200, 800, 3)).toMatchObject({ targetW: 1200, targetH: 800, swapped: false });
  });
});

describe('orientationTransform', () => {
  it('Orientation 6 將原始右下角與左上角正確旋轉 90 度順時針到直立畫布', () => {
    const tf = orientationTransform(6, 1536, 2048);
    expect(tf.drawW).toBe(2048);
    expect(tf.drawH).toBe(1536);
    expect(tf.matrix).toEqual([0, 1, -1, 0, 1536, 0]);
    // 驗證矩陣映射：(0, 0) -> (1536, 0), (0, 1536) -> (0, 0), (2048, 0) -> (1536, 2048)
    const [a, b, c, d, e, f] = tf.matrix;
    const map = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
    expect(map(0, 0)).toEqual([1536, 0]);
    expect(map(0, 1536)).toEqual([0, 0]);
    expect(map(2048, 0)).toEqual([1536, 2048]);
  });

  it('Orientation 1 維持單位矩陣', () => {
    expect(orientationTransform(1, 800, 600)).toEqual({
      matrix: [1, 0, 0, 1, 0, 0],
      drawW: 800,
      drawH: 600,
    });
  });
});
