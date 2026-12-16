import { describe, expect, it } from 'vitest';
import { REGION_BOUNDS } from '@cgel/shared';
import {
  boundsCenter,
  clampToBounds,
  initialBoundsView,
  isWithinBounds,
  MAX_REGION_ZOOM_DISTANCE_M,
} from './bounds.js';

const TW = REGION_BOUNDS.TW;

describe('bounds（鏡頭國家範圍限制）', () => {
  it('範圍內不動', () => {
    expect(isWithinBounds(24.1, 121.0, TW)).toBe(true);
    expect(clampToBounds(24.1, 121.0, TW)).toEqual({ lat: 24.1, lng: 121.0, clamped: false });
    // 剛好在邊界上也算範圍內
    expect(clampToBounds(TW.south, TW.west, TW)).toEqual({ lat: TW.south, lng: TW.west, clamped: false });
  });

  it('超出經度時只夾經度、保持緯度', () => {
    expect(isWithinBounds(24.0, 125.0, TW)).toBe(false);
    expect(clampToBounds(24.0, 125.0, TW)).toEqual({ lat: 24.0, lng: TW.east, clamped: true });
    expect(clampToBounds(24.0, 115.0, TW)).toEqual({ lat: 24.0, lng: TW.west, clamped: true });
  });

  it('超出緯度時只夾緯度、保持經度', () => {
    expect(isWithinBounds(30.0, 121.0, TW)).toBe(false);
    expect(clampToBounds(30.0, 121.0, TW)).toEqual({ lat: TW.north, lng: 121.0, clamped: true });
    expect(clampToBounds(18.0, 121.0, TW)).toEqual({ lat: TW.south, lng: 121.0, clamped: true });
  });

  it('經緯度兩邊都超出時一起夾回邊界角', () => {
    expect(isWithinBounds(35.0, 139.0, TW)).toBe(false);
    expect(clampToBounds(35.0, 139.0, TW)).toEqual({ lat: TW.north, lng: TW.east, clamped: true });
    expect(clampToBounds(10.0, 100.0, TW)).toEqual({ lat: TW.south, lng: TW.west, clamped: true });
  });

  it('initialBoundsView 落在各國範圍與最大高度內', () => {
    for (const region of Object.values(REGION_BOUNDS)) {
      const view = initialBoundsView(region);
      expect(isWithinBounds(view.lat, view.lng, region)).toBe(true);
      expect(view.heightM).toBeLessThanOrEqual(MAX_REGION_ZOOM_DISTANCE_M);
      expect(boundsCenter(region)).toEqual({ lat: view.lat, lng: view.lng });
    }
  });
});
