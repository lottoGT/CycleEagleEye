import { describe, expect, it } from 'vitest';
import type { RecapMapLayer } from '@cgel/shared';
import { MAP3D_CLASS_GRID, MAP3D_LOAD_RADIUS_MAX_M, MAP3D_TILE_SIZE_M, MAP3D_TREE_MAX_PER_TILE, map3dLoadRadiusMaxM } from './constants.js';
import {
  ROAD_WIDTH_M,
  TILE_CLASS,
  buildMapWorldIndex,
  buildTileClassGrid,
  generateTileTrees,
  latLngToLocal,
  rasterizePolygon,
  tileId,
  tilesAround,
  type LocalFrame,
} from './world.js';

const frame: LocalFrame = { originLat: 25, originLng: 121, metersPerDegLat: 111_320, metersPerDegLng: 100_000 };
/** 局部公尺 → [lat, lng] */
const ll = (x: number, z: number): [number, number] => [frame.originLat - z / frame.metersPerDegLat, frame.originLng + x / frame.metersPerDegLng];
const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [ll(x0, z0), ll(x1, z0), ll(x1, z1), ll(x0, z1)];

function layer(over: Partial<RecapMapLayer> = {}): RecapMapLayer {
  return { buildings: [], areas: [], roads: [], truncated: false, attributions: ['© OpenStreetMap contributors (ODbL)'], ...over };
}

describe('局部座標與分塊索引', () => {
  it('+X 東、-Z 北', () => {
    const p = latLngToLocal(frame, 25.001, 121.001);
    expect(p.x).toBeCloseTo(100, 6);
    expect(p.z).toBeCloseTo(-111.32, 6);
  });

  it('建物依中心點登記到一個圖塊，區域與道路登記到所有碰到的圖塊', () => {
    const idx = buildMapWorldIndex(
      layer({
        buildings: [
          { ring: rect(100, 100, 120, 120), heightM: 9, heightSource: 'tag' },
          { ring: rect(600, 100, 620, 120), heightM: 7, heightSource: 'default' },
        ],
        areas: [{ kind: 'forest', ring: rect(400, 0, 700, 300) }],
        roads: [{ kind: 'primary', points: [ll(0, 50), ll(1200, 50)] }],
      }),
      frame,
    );
    expect(idx.tiles.get(tileId(0, 0))!.buildings).toEqual([0]);
    expect(idx.tiles.get(tileId(1, 0))!.buildings).toEqual([1]);
    expect(idx.tiles.get(tileId(0, 0))!.areas).toEqual([0]);
    expect(idx.tiles.get(tileId(1, 0))!.areas).toEqual([0]);
    expect(idx.tiles.get(tileId(2, 0))!.roads).toEqual([0]);
    expect(idx.tiles.get(tileId(0, 0))!.roads).toEqual([0]);
    expect(idx.buildings[0]!.heightSource).toBe('tag');
  });

  it('地面走廊：讀 corridorM.ground，舊快取沒有就當 400 m', () => {
    expect(buildMapWorldIndex(layer(), frame).groundCorridorM).toBe(400);
    expect(buildMapWorldIndex(layer({ corridorM: { ground: 3000, buildings: 1200 } }), frame).groundCorridorM).toBe(3000);
  });

  it('載入半徑上限：短途維持 1900 m，長途放大但不超過地面走廊', () => {
    expect(map3dLoadRadiusMaxM(583)).toBe(MAP3D_LOAD_RADIUS_MAX_M); // 11/27
    expect(map3dLoadRadiusMaxM(845)).toBe(MAP3D_LOAD_RADIUS_MAX_M); // 89 km
    expect(map3dLoadRadiusMaxM(2185)).toBe(2185); // 357 km
    expect(map3dLoadRadiusMaxM(3000)).toBe(3000); // 589 km
    expect(map3dLoadRadiusMaxM(400)).toBe(MAP3D_LOAD_RADIUS_MAX_M); // 舊快取
  });

  it('tilesAround：半徑內的圖塊（不論有沒有資料），近的在前，順序固定', () => {
    const a = tilesAround(10, 10, 700);
    expect(a[0]).toEqual({ ix: 0, iz: 0 });
    expect(a.length).toBeGreaterThanOrEqual(4);
    expect(tilesAround(10, 10, 700)).toEqual(a);
    expect(tilesAround(10, 10, 1).length).toBe(1);
  });
});

describe('分類格', () => {
  const n = MAP3D_CLASS_GRID;
  const cell = MAP3D_TILE_SIZE_M / n;
  const at = (grid: Uint8Array, x: number, z: number) => grid[Math.floor(z / cell) * n + Math.floor(x / cell)]!;

  it('掃描線填多邊形：內部有、外部沒有', () => {
    const grid = new Uint8Array(n * n);
    rasterizePolygon(grid, n, 0, 0, cell, new Float32Array([100, 100, 300, 100, 300, 200, 100, 200]), TILE_CLASS.park);
    expect(at(grid, 200, 150)).toBe(TILE_CLASS.park);
    expect(at(grid, 50, 150)).toBe(TILE_CLASS.ground);
    expect(at(grid, 200, 250)).toBe(TILE_CLASS.ground);
  });

  it('有洞（島）時洞中心不填，外環內其他格照填', () => {
    const grid = new Uint8Array(100);
    rasterizePolygon(
      grid,
      10,
      0,
      0,
      10,
      new Float32Array([0, 0, 100, 0, 100, 100, 0, 100]),
      7,
      [new Float32Array([40, 40, 60, 40, 60, 60, 40, 60])],
    );
    expect(grid[5 * 10 + 5]).toBe(0);
    expect(grid[1 * 10 + 1]).toBe(7);
  });

  it('疊加順序：水面蓋過森林，道路與建物再蓋過水面', () => {
    const idx = buildMapWorldIndex(
      layer({
        areas: [
          { kind: 'forest', ring: rect(0, 0, 500, 500) },
          { kind: 'water', ring: rect(200, 200, 400, 400) },
        ],
        roads: [{ kind: 'secondary', points: [ll(0, 300), ll(500, 300)] }],
        buildings: [{ ring: rect(220, 220, 240, 240), heightM: 10, heightSource: 'tag' }],
      }),
      frame,
    );
    const g = buildTileClassGrid(idx, 0, 0);
    expect(at(g, 50, 50)).toBe(TILE_CLASS.forest);
    expect(at(g, 350, 250)).toBe(TILE_CLASS.water);
    expect(at(g, 350, 300)).toBe(TILE_CLASS.road);
    expect(at(g, 230, 230)).toBe(TILE_CLASS.building);
    expect(ROAD_WIDTH_M.secondary).toBeGreaterThan(ROAD_WIDTH_M.path);
  });

  it('沒有資料的圖塊分類格全是 ground', () => {
    const idx = buildMapWorldIndex(layer(), frame);
    expect(buildTileClassGrid(idx, 5, 5).every((c) => c === TILE_CLASS.ground)).toBe(true);
  });
});

describe('種樹：確定性、只在綠地、避開道路建物水面', () => {
  const idx = buildMapWorldIndex(
    layer({
      areas: [
        { kind: 'forest', ring: rect(0, 0, 300, 512) },
        { kind: 'grass', ring: rect(300, 0, 512, 256) },
        { kind: 'farmland', ring: rect(300, 256, 512, 512) },
        { kind: 'water', ring: rect(100, 100, 160, 160) },
      ],
      roads: [{ kind: 'primary', points: [ll(0, 400), ll(512, 400)] }],
      buildings: [{ ring: rect(50, 200, 90, 240), heightM: 12, heightSource: 'levels' }],
    }),
    frame,
  );

  it('同一塊重複產生的結果完全相同（畫面每格不變）', () => {
    expect(generateTileTrees(idx, 0, 0)).toEqual(generateTileTrees(idx, 0, 0));
    expect(generateTileTrees(idx, 0, 0).length).toBeGreaterThan(300);
  });

  it('所有樹落在圖塊內，且所在格是森林／草地／公園／住宅；道路、建物、水面、農地沒有樹', () => {
    const grid = buildTileClassGrid(idx, 0, 0);
    const n = MAP3D_CLASS_GRID;
    const cell = MAP3D_TILE_SIZE_M / n;
    const trees = generateTileTrees(idx, 0, 0);
    const allowed = new Set<number>([TILE_CLASS.forest, TILE_CLASS.grass, TILE_CLASS.park, TILE_CLASS.residential]);
    for (const t of trees) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(MAP3D_TILE_SIZE_M);
      expect(t.z).toBeGreaterThanOrEqual(0);
      expect(t.z).toBeLessThan(MAP3D_TILE_SIZE_M);
      expect(allowed.has(grid[Math.floor(t.z / cell) * n + Math.floor(t.x / cell)]!)).toBe(true);
      expect(t.scale).toBeGreaterThan(0.4);
    }
  });

  it('森林比草地密；沒有任何綠地的圖塊沒有樹；不超過每塊上限', () => {
    const trees = generateTileTrees(idx, 0, 0);
    const forest = trees.filter((t) => t.x < 300).length / (300 * 512);
    const grass = trees.filter((t) => t.x >= 300 && t.z < 256).length / (212 * 256);
    expect(forest).toBeGreaterThan(grass * 3);
    expect(generateTileTrees(idx, 9, 9)).toEqual([]);
    expect(generateTileTrees(idx, 0, 0, { maxTrees: 50 })).toHaveLength(50);
    expect(generateTileTrees(idx, 0, 0).length).toBeLessThanOrEqual(MAP3D_TREE_MAX_PER_TILE);
  });

  it('不同圖塊的種子不同', () => {
    const idx2 = buildMapWorldIndex(layer({ areas: [{ kind: 'forest', ring: rect(-512, 0, 1024, 512) }] }), frame);
    const a = generateTileTrees(idx2, 0, 0).map((t) => [t.x, t.z]);
    const b = generateTileTrees(idx2, 1, 0).map((t) => [t.x - 512, t.z]);
    expect(a).not.toEqual(b);
  });
});
