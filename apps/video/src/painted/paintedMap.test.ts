import { describe, expect, it } from 'vitest';
import { buildPaintedBlock, createFacadeMaterial } from './paintedBuildings.js';
import { recolorBuildingsPainted } from './paintedMap.js';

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
