import { describe, expect, it } from 'vitest';
import type { ToonTerrainGrid } from '../toon/types.js';
import {
  buildOuterFloorTextureData,
  buildTerrainStyleTextureData,
  computeUrbanPavingWeight,
  detectCoastalSeaSide,
  gridHasSea,
  residentialHillsideMix,
  sampleRawTerrainSlope,
} from './terrainStyle.js';

function makeSlopeGrid(slopeX: number, baseEle = 100): ToonTerrainGrid {
  const cols = 11;
  const rows = 11;
  const heights: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -500 + (c / (cols - 1)) * 1000;
      heights.push(baseEle + x * slopeX);
    }
  }
  return { cols, rows, minX: -500, maxX: 500, minZ: -500, maxZ: 500, heights };
}

describe('terrainStyle', () => {
  it('gridHasSea detects coherent ocean and ignores isolated DEM artifacts or fallback terrain', () => {
    const seaGrid = { heights: Array.from({ length: 100 }, (_, i) => (i < 40 ? -10 : 30)) };
    expect(gridHasSea(seaGrid, 10, false)).toBe(true);
    expect(gridHasSea(seaGrid, 10, true)).toBe(false);

    // 2 stray negative pixels in a mountain grid should not trigger sea rendering
    const artifactGrid = { heights: Array.from({ length: 100 }, (_, i) => (i < 2 ? -600 : 100)) };
    expect(gridHasSea(artifactGrid, 600, false)).toBe(false);
  });

  it('keeps flat dense urban paving at 1 while turning sloped or sparse hillsides green', () => {
    expect(computeUrbanPavingWeight(0.01, 15, 12)).toBeGreaterThan(0.95);
    expect(computeUrbanPavingWeight(0.14, 15, 12)).toBe(0);
    expect(computeUrbanPavingWeight(0.02, 0, 120)).toBe(0);
  });

  it('samples uncarved terrain slope and builds urban style texture accurately', () => {
    const flat = makeSlopeGrid(0.01, 0);
    const steep = makeSlopeGrid(0.18, 0);
    expect(sampleRawTerrainSlope(flat, 0, 0)).toBeCloseTo(0.01, 2);
    expect(sampleRawTerrainSlope(steep, 0, 0)).toBeCloseTo(0.18, 2);

    const bldgs = Array.from({ length: 12 }, (_, i) => ({ cx: (i % 4) * 18 - 27, cz: Math.floor(i / 4) * 18 - 18 }));
    const flatTex = buildTerrainStyleTextureData(flat, bldgs, false, 16);
    const steepTex = buildTerrainStyleTextureData(steep, bldgs, false, 16);
    const centerIdx = (8 * 16 + 8) * 4;
    expect(flatTex[centerIdx]!).toBeGreaterThan(220);
    expect(steepTex[centerIdx]!).toBeLessThan(20);
  });

  it('classifies flat dense residential vs sloped/sparse hillside residential', () => {
    const area = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }; // 40,000 m² = 4 ha
    const denseBldgs = Array.from({ length: 60 }, (_, i) => ({
      cx: -80 + (i % 10) * 17,
      cz: -80 + Math.floor(i / 10) * 28,
    }));
    const sparseBldgs = [{ cx: 0, cz: 0 }, { cx: 30, cz: 20 }];

    expect(residentialHillsideMix(area, denseBldgs, () => 0.01)).toBeLessThan(0.1);
    expect(residentialHillsideMix(area, denseBldgs, () => 0.16)).toBeGreaterThan(0.9);
    expect(residentialHillsideMix(area, sparseBldgs, () => 0.02)).toBeGreaterThan(0.75);
  });

  it('detectCoastalSeaSide finds ocean side along any compass heading', () => {
    // Sea is to the East (x > 200)
    const eastSeaHeight = (x: number) => (x > 200 ? -20 : 25);
    // Riding North (yaw = PI): +90° is West, -90° is East -> should return -1
    expect(detectCoastalSeaSide(0, 0, Math.PI, eastSeaHeight, 10, false)).toBe(-1);
    // Riding South (yaw = 0): +90° is East, -90° is West -> should return +1
    expect(detectCoastalSeaSide(0, 0, 0, eastSeaHeight, 10, false)).toBe(1);
    // Inland terrain everywhere -> returns 0
    expect(detectCoastalSeaSide(0, 0, Math.PI, () => 150, 10, false)).toBe(0);
    // Fallback terrain -> returns 0
    expect(detectCoastalSeaSide(0, 0, Math.PI, eastSeaHeight, 10, true)).toBe(0);
  });

  it('buildOuterFloorTextureData preserves sea/land boundary around perimeter', () => {
    const coastal = makeSlopeGrid(-0.08, 0); // West (x<0) is high land, East (x>0) is negative sea
    const tex = buildOuterFloorTextureData(coastal, 0, true, 16);
    const westEdge = (8 * 16 + 0) * 4;
    const eastEdge = (8 * 16 + 15) * 4;
    expect(tex[westEdge]!).toBe(0); // land
    expect(tex[eastEdge]!).toBe(255); // sea
  });
});
