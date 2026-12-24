import { describe, expect, it } from 'vitest';
import { buildPaintedBlock, createFacadeMaterial } from './paintedBuildings.js';
import { paintedAtmosphere, paintedHighAltitudeAtmosphere, recolorBuildingsPainted } from './paintedMap.js';

describe('手繪街景', () => {
  it('手繪配色：牆與屋頂顏色固定、在 0..1', () => {
    const colors = new Float32Array(12);
    recolorBuildingsPainted(colors, new Float32Array([1, 1, 0, 0]), new Float32Array([0.1, 0.1, 0.1, 0.1]));
    for (const c of colors) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
    const again = new Float32Array(12);
    recolorBuildingsPainted(again, new Float32Array([1, 1, 0, 0]), new Float32Array([0.1, 0.1, 0.1, 0.1]));
    expect([...again]).toEqual([...colors]);
  });
});

it('同一個圖塊保留全部 180 棟的實際外框、高度與牆面資訊', () => {
  const buildings = Array.from({ length: 180 }, (_, i) => {
    const x = (i % 18) * 12;
    const z = Math.floor(i / 18) * 16;
    return {
      id: i, ring: new Float32Array([x, z, x + 8, z, x + 8, z + 12, x, z + 12]),
      heightM: i % 2 ? 9.6 : 7, heightSource: i % 2 ? 'levels' as const : 'default' as const,
      minX: x, maxX: x + 8, minZ: z, maxZ: z + 12, cx: x + 4, cz: z + 6,
    };
  });
  const material = createFacadeMaterial();
  const { mesh, disposables } = buildPaintedBlock(buildings, () => 0, material, () => null, () => null);
  const positions = mesh.geometry.getAttribute('position');
  const facade = mesh.geometry.getAttribute('facade');
  expect(positions.count).toBe(180 * 30);
  for (const [i, b] of buildings.entries()) {
    expect(positions.getX(i * 30)).toBe(b.minX);
    expect(positions.getY(i * 30 + 2)).toBeCloseTo(b.heightM);
    expect(facade.getZ(i * 30)).toBe(1);
    expect(facade.getZ(i * 30 + 24)).toBe(0);
  }
  for (const resource of disposables) resource.dispose();
  material.dispose();
});

it('dissolves the opening clouds without applying the closing palette at the same altitude', () => {
  const opening = paintedAtmosphere(0, 900);
  expect(opening.introCloudOpacity).toBeGreaterThan(0);
  expect(opening.introCloudOpacity).toBeLessThan(1);
  expect(opening.overviewPalette).toBe(0);
  expect(paintedAtmosphere(0.6, 180).introCloudOpacity).toBe(0);
  expect(paintedAtmosphere(2, 14)).toEqual({ introCloudOpacity: 0, overviewMix: 0, overviewPalette: 0 });
  const closing = paintedAtmosphere(5, 900, 1);
  expect(closing.overviewPalette).toBe(1);
  expect(closing.overviewMix).toBe(opening.overviewMix);
  for (let i = 1; i <= 100; i++) {
    const a = paintedAtmosphere((i - 1) / 100, 900, (i - 1) / 100);
    const b = paintedAtmosphere(i / 100, 900, i / 100);
    expect(a.introCloudOpacity - b.introCloudOpacity).toBeGreaterThanOrEqual(0);
    expect(a.introCloudOpacity - b.introCloudOpacity).toBeLessThan(0.03);
    expect(b.overviewPalette - a.overviewPalette).toBeGreaterThanOrEqual(0);
    expect(b.overviewPalette - a.overviewPalette).toBeLessThan(0.03);
  }
});

it('suppresses sky-blue aerial haze smoothly during high-altitude pull-out without jumping or changing ride altitude', () => {
  // 低空騎乘完全維持 0，不影響水平遠山大氣透視
  expect(paintedHighAltitudeAtmosphere(18, false, 0)).toEqual({ fogSuppress: 0, landWashMix: 0 });
  expect(paintedHighAltitudeAtmosphere(200, true, 0)).toEqual({ fogSuppress: 0, landWashMix: 0 });

  // 開場高空俯衝抑制天藍霧，但不套用收尾全覽陸地洗色
  const introHigh = paintedHighAltitudeAtmosphere(950, false, 0);
  expect(introHigh.fogSuppress).toBe(1);
  expect(introHigh.landWashMix).toBe(0);

  // 收尾拉升隨高度平滑遞增至 1，與正北全覽無接縫、無跳色
  let prev = paintedHighAltitudeAtmosphere(100, true, 0);
  for (let h = 120; h <= 1400; h += 20) {
    const cur = paintedHighAltitudeAtmosphere(h, true, 0);
    expect(cur.fogSuppress).toBeGreaterThanOrEqual(prev.fogSuppress);
    expect(cur.fogSuppress - prev.fogSuppress).toBeLessThan(0.06);
    expect(cur.landWashMix).toBeGreaterThanOrEqual(prev.landWashMix);
    expect(cur.landWashMix - prev.landWashMix).toBeLessThan(0.06);
    prev = cur;
  }
  expect(prev).toEqual({ fogSuppress: 1, landWashMix: 1 });
});
