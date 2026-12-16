import { describe, expect, it } from 'vitest';
import {
  baseMapBounds,
  baseMapSizePx,
  bakeTerrainRgba,
  boxBlur,
  buildBaseMeshData,
  buildOverviewRoadRibbon,
  hillshade,
  landColor,
  OVERVIEW_ROAD_STYLE,
  SEA_LEVEL_M,
  seaColor,
} from './overviewMap.js';

const frame = { originLat: 22, originLng: 120, metersPerDegLat: 111_000, metersPerDegLng: 103_000 };

describe('底圖範圍與尺寸', () => {
  it('範圍取遠景地形外框，並把軌跡外框包進去', () => {
    const b = baseMapBounds({
      farTerrain: { cols: 2, rows: 2, minX: -1000, maxX: 1000, minZ: -500, maxZ: 500, heights: [0, 0, 0, 0] },
      nearTerrain: { cols: 2, rows: 2, minX: -10, maxX: 10, minZ: -10, maxZ: 10, heights: [0, 0, 0, 0] },
      riders: [{ points: [{ x: 3000, z: -2000 }] }] as never,
    });
    expect(b).toEqual({ minX: -1000, maxX: 3000, minZ: -2000, maxZ: 500 });
  });
  it('貼圖長邊 2048、短邊依比例；範圍很小也至少 1024', () => {
    expect(baseMapSizePx({ minX: 0, maxX: 200_000, minZ: 0, maxZ: 100_000 })).toEqual({ w: 2048, h: 1024 });
    expect(baseMapSizePx({ minX: 0, maxX: 1000, minZ: 0, maxZ: 1000 }, 512)).toEqual({ w: 1024, h: 1024 });
  });
});

describe('地形上色', () => {
  it('海拔 ≤ 0 是海：藍色、越深越暗；陸地由綠到灰白', () => {
    const shallow = seaColor(0);
    const deep = seaColor(-2000);
    expect(shallow[2]).toBeGreaterThan(shallow[0]);
    expect(deep[0]).toBeLessThan(shallow[0]);
    const low = landColor(10);
    const high = landColor(3600);
    expect(low[1]).toBeGreaterThan(low[0]); // 低地偏綠
    expect(high[0]).toBeGreaterThan(220); // 高山灰白
  });
  it('山體陰影：平地 ≈ 1；朝西北的坡（亮面）> 1；朝東南的坡（背光）< 1', () => {
    expect(hillshade(0, 0)).toBeCloseTo(1, 1);
    // 高度向東南增加 → 坡面朝西北
    expect(hillshade(0.3, 0.3)).toBeGreaterThan(1);
    expect(hillshade(-0.3, -0.3)).toBeLessThan(1);
  });
  it('烘焙：海拔 ≤ SEA_LEVEL_M 的像素是海色、陸地是陸色；alpha 全不透明', () => {
    const b = { minX: 0, maxX: 1000, minZ: 0, maxZ: 1000 };
    // 西半邊是海（-50 m），東半邊是 300 m 的平地
    const rgba = bakeTerrainRgba((x) => (x < 500 ? -50 : 300), b, 64, 64, 0);
    const px = (i: number, j: number) => [rgba[(j * 64 + i) * 4]!, rgba[(j * 64 + i) * 4 + 1]!, rgba[(j * 64 + i) * 4 + 2]!, rgba[(j * 64 + i) * 4 + 3]!];
    const sea = px(8, 32);
    const land = px(56, 32);
    expect(sea[2]!).toBeGreaterThan(sea[0]!); // 藍
    expect(land[1]!).toBeGreaterThan(land[2]!); // 綠
    expect(sea[3]).toBe(255);
    expect(SEA_LEVEL_M).toBeGreaterThan(0);
    // 走廊內的海是 0 m：算海，不是陸地
    const flatSea = bakeTerrainRgba(() => 0, b, 16, 16, 0);
    expect(flatSea[2]!).toBeGreaterThan(flatSea[0]!);
  });
  it('箱型模糊：常數不變、階梯被攤平', () => {
    const flat = new Float32Array(25).fill(7);
    expect([...boxBlur(flat, 5, 5, 1)].every((v) => Math.abs(v - 7) < 1e-6)).toBe(true);
    const step = new Float32Array(25).map((_, i) => (i % 5 < 2 ? 0 : 10));
    const out = boxBlur(step, 5, 5, 1);
    expect(out[2]!).toBeGreaterThan(0);
    expect(out[2]!).toBeLessThan(10);
  });
});

describe('底圖網格', () => {
  it('海面壓平到海平面（局部高度 = -originEleM），陸地依地形；整體下沉', () => {
    const b = { minX: 0, maxX: 1000, minZ: 0, maxZ: 1000 };
    const originEleM = 20;
    // 相對高度：x < 500 是 -30 + (-20)… 取海拔 = rel + 20：rel = -40（海拔 -20）為海，rel = 100（海拔 120）為陸
    const mesh = buildBaseMeshData(b, (x) => (x < 500 ? -40 : 100), originEleM, 10);
    const ys = new Set<number>();
    for (let i = 1; i < mesh.positions.length; i += 3) ys.add(Math.round(mesh.positions[i]! * 10) / 10);
    const sorted = [...ys].sort((a, c) => a - c);
    expect(sorted[0]).toBeCloseTo(-originEleM - (4 + 100 * 0.15), 0); // 海面（下沉）
    expect(sorted.at(-1)!).toBeLessThan(100); // 陸地也比真實地形低
    expect(mesh.indices.length).toBe(mesh.cols * mesh.rows * 6);
  });
});

describe('道路帶狀網格', () => {
  it('每條路兩排頂點、段數 = 點數 - 1；種類編碼對應 OVERVIEW_ROAD_STYLE；海面上的橋取海平面', () => {
    const roads = [
      { kind: 'motorway' as const, points: [[22, 120], [22.01, 120.01], [22.02, 120.02]] as [number, number][] },
      { kind: 'primary' as const, points: [[22.1, 120.1], [22.11, 120.11]] as [number, number][] },
    ];
    const r = buildOverviewRoadRibbon(roads, frame, () => -80, 30);
    expect(r.vertexCount).toBe((3 + 2) * 2);
    expect(r.indices.length).toBe((2 + 1) * 6);
    expect(r.kinds[0]).toBe(OVERVIEW_ROAD_STYLE.motorway.kind);
    expect(r.kinds[6]).toBe(OVERVIEW_ROAD_STYLE.primary.kind);
    expect(r.centers[1]).toBeCloseTo(-30 + 1.5, 5); // 海拔 < 0 取海平面 -originEleM
    expect(new Set([...r.sides])).toEqual(new Set([-1, 1]));
  });
});
