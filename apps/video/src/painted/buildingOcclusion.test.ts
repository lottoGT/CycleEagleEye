import { describe, expect, it } from 'vitest';
import type { WorldBuilding } from '../map3d/world.js';
import {
  buildingOcclusionFactor,
  computeBuildingBounds3D,
  pointInPolygonXZ,
  rayIntersectsBuilding,
  type BuildingBounds3D,
  type Vec3,
} from './buildingOcclusion.js';

function boxBuilding(id: number, minX: number, maxX: number, minZ: number, maxZ: number, heightM: number): WorldBuilding {
  const ring = new Float32Array([minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ]);
  return {
    id,
    ring,
    heightM,
    heightSource: 'levels',
    minX,
    maxX,
    minZ,
    maxZ,
    cx: (minX + maxX) / 2,
    cz: (minZ + maxZ) / 2,
  };
}

describe('painted/buildingOcclusion', () => {
  const cam: Vec3 = [0, 270, 400]; // 34° 俯角在車手南方 400 m、高 270 m
  const subj: Vec3 = [0, 2, 0]; // 車手在原點、高 2 m

  it('detects pointInPolygonXZ accurately for convex box', () => {
    const ring = [0, 0, 20, 0, 20, 20, 0, 20];
    expect(pointInPolygonXZ(10, 10, ring)).toBe(true);
    expect(pointInPolygonXZ(-1, 10, ring)).toBe(false);
    expect(pointInPolygonXZ(25, 25, ring)).toBe(false);
  });

  it('flags tall foreground building intersecting camera-to-rider sightline with occlusion = 1', () => {
    // 50 m 高大樓位在車手後方 40 m（視線在 z=40 處高度為 2 + 268*(40/400) = 28.8 m < 50 m）
    const tall = computeBuildingBounds3D(boxBuilding(1, -15, 15, 25, 55, 50), () => 0);
    expect(rayIntersectsBuilding(cam, subj, tall)).toBe(true);
    expect(buildingOcclusionFactor(cam, subj, tall)).toBe(1);
  });

  it('ignores low building completely below the 34° sightline', () => {
    // 10 m 低矮建築位在車手後方 80 m（視線在 z=80 處高度為 2 + 268*(80/400) = 55.6 m >> 10 m）
    const low = computeBuildingBounds3D(boxBuilding(2, -15, 15, 70, 90, 10), () => 0);
    expect(rayIntersectsBuilding(cam, subj, low)).toBe(false);
    expect(buildingOcclusionFactor(cam, subj, low)).toBe(0);
  });

  it('ignores buildings ahead of the rider (beyond subject along ray) and far off to the side', () => {
    const ahead: BuildingBounds3D = computeBuildingBounds3D(boxBuilding(3, -15, 15, -50, -10, 60), () => 0);
    expect(rayIntersectsBuilding(cam, subj, ahead)).toBe(false);
    expect(buildingOcclusionFactor(cam, subj, ahead)).toBe(0);

    const side: BuildingBounds3D = computeBuildingBounds3D(boxBuilding(4, 30, 60, 20, 60, 50), () => 0);
    expect(rayIntersectsBuilding(cam, subj, side)).toBe(false);
    expect(buildingOcclusionFactor(cam, subj, side)).toBe(0);
  });

  it('produces smooth transition in the horizontal fade band without snapping', () => {
    // 邊緣從 x=0（直接擋住）往旁移到 x=20（完全在視線外），遮擋係數單調遞減從 1 → 0
    const xs = [0, 4, 7, 10, 13, 20];
    const factors = xs.map((x) => {
      const b = computeBuildingBounds3D(boxBuilding(5, x, x + 15, 25, 55, 50), () => 0);
      return buildingOcclusionFactor(cam, subj, b);
    });
    expect(factors[0]).toBe(1);
    expect(factors[1]).toBe(1); // x=4 <= clearRadius 5.5 m
    expect(factors[2]!).toBeGreaterThan(0);
    expect(factors[2]!).toBeLessThan(1);
    expect(factors[5]).toBe(0);
    for (let i = 1; i < factors.length; i++) {
      expect(factors[i]!).toBeLessThanOrEqual(factors[i - 1]!);
    }
  });
});
