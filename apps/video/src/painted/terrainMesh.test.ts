import { describe, expect, it } from 'vitest';
import type { ToonRoutePoint, ToonTerrainGrid } from '../toon/types.js';
import { buildLocalTerrainMeshData, carveHeight, maxTerrainAboveRoad, paintedTileGroundLiftM } from './terrainMesh.js';

/** 一條沿 x 方向、位在陡峭橫坡（z 方向每公尺升 0.45 m）上的路，路面高度對應路中心的地形 */
function slopedScene() {
  const cols = 21;
  const rows = 21;
  const minX = 0;
  const maxX = 920; // 46 m 一格
  const minZ = -460;
  const maxZ = 460;
  const heights = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const z = minZ + ((maxZ - minZ) * r) / (rows - 1);
    for (let c = 0; c < cols; c++) heights[r * cols + c] = 100 + 0.45 * z + (c % 2 === 0 ? 0 : 3);
  }
  const grid = { cols, rows, minX, maxX, minZ, maxZ, heights } as unknown as ToonTerrainGrid;
  const route: ToonRoutePoint[] = [];
  for (let x = 100; x <= 800; x += 20) {
    const t = (x - 100) / 700;
    const z = 20 + 10 * Math.sin(t * Math.PI * 2); // 路不對齊格線
    route.push({ x, z, y: 100 + 0.45 * z + 1.5, eleM: 100, segmentDistM: x - 100, totalDistM: x - 100, totalGainM: 0 });
  }
  return { grid, route };
}

describe('terrainMesh（手繪版近景地形）', () => {
  it('路面平整曲線：路上貼齊路面下 0.25 m，遠處回到原高度', () => {
    expect(carveHeight(120, 0, 100)).toBeCloseTo(99.75, 5);
    expect(carveHeight(120, 40 ** 2, 100)).toBe(120);
    const mid = carveHeight(120, 20 ** 2, 100);
    expect(mid).toBeGreaterThan(99.75);
    expect(mid).toBeLessThan(120);
  });

  it('路邊細分後，路中心的地形不會高過路面（6.1 km 路面被地形蓋住的回歸）', () => {
    const { grid, route } = slopedScene();
    const coarse = buildLocalTerrainMeshData(grid, route, { subdivide: false });
    const fine = buildLocalTerrainMeshData(grid, route);
    expect(fine.subdividedCells).toBeGreaterThan(0);
    expect(coarse.subdividedCells).toBe(0);
    const before = maxTerrainAboveRoad(coarse, route, 4);
    const after = maxTerrainAboveRoad(fine, route, 4);
    expect(after.maxAboveM).toBeLessThan(0.44);
    expect(after.maxAboveM).toBeLessThan(before.maxAboveM);
  });

  it('網格索引都在頂點範圍內、沒有退化三角形以外的壞值', () => {
    const { grid, route } = slopedScene();
    const m = buildLocalTerrainMeshData(grid, route);
    const nv = m.positions.length / 3;
    expect(m.uvs.length / 2).toBe(nv);
    for (const i of m.indices) expect(i).toBeLessThan(nv);
    for (const v of m.positions) expect(Number.isFinite(v)).toBe(true);
  });
});

it('levels adjacent streets only in mapped low-relief terrain and rejoins the DEM', () => {
  expect(carveHeight(105, 28 ** 2, 100, true)).toBe(99.75);
  expect(carveHeight(105, 28 ** 2, 100)).toBeGreaterThan(104);
  expect(carveHeight(120, 28 ** 2, 100, true)).toBe(carveHeight(120, 28 ** 2, 100));
  expect(carveHeight(105, 60 ** 2, 100, true)).toBe(105);
});

it('suppresses map tile lift underneath the painted road ribbon without dipping below terrain', () => {
  expect(paintedTileGroundLiftM(0)).toBeCloseTo(0.04, 5);
  expect(paintedTileGroundLiftM(4.8 ** 2)).toBeCloseTo(0.04, 5);
  expect(paintedTileGroundLiftM(6.65 ** 2)).toBeGreaterThan(0.04);
  expect(paintedTileGroundLiftM(6.65 ** 2)).toBeLessThan(0.3);
  expect(paintedTileGroundLiftM(9.0 ** 2)).toBeCloseTo(0.3, 5);
});
