import { describe, expect, it } from 'vitest';
import type { RecapMapLayer } from '@cgel/shared';
import * as THREE from 'three';
import { createGroundMaterial, createLookUniforms } from './materials.js';
import { buildMapWorldIndex, type LocalFrame } from './world.js';
import {
  WATER_DEFAULT_FLOW,
  WATER_FRAG_GLSL,
  WATER_PALETTE,
  WATER_SHORE_MAX_M,
  buildTileWaterField,
  computeWaterFlow,
  createEmptyWaterTexture,
  decodeFlowByte,
  encodeFlowByte,
  tileHasWater,
  tileNeedsWaterField,
} from './water.js';

const frame: LocalFrame = { originLat: 24.2, originLng: 120.6, metersPerDegLat: 111_320, metersPerDegLng: 101_000 };
const ll = (x: number, z: number): [number, number] => [frame.originLat - z / frame.metersPerDegLat, frame.originLng + x / frame.metersPerDegLng];
const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [ll(x0, z0), ll(x1, z0), ll(x1, z1), ll(x0, z1)];
const layer = (over: Partial<RecapMapLayer> = {}): RecapMapLayer => ({
  buildings: [],
  areas: [],
  roads: [],
  truncated: false,
  attributions: ['© OpenStreetMap contributors (ODbL)'],
  ...over,
});
const luma = (c: readonly [number, number, number]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

describe('水域流向推算 computeWaterFlow', () => {
  it('長條河道沿長邊流動；有高度坡度時由高往低流', () => {
    // 東西向長河：x 0..400, z 0..30
    const river = new Float32Array([0, 0, 400, 0, 400, 30, 0, 30]);
    const eastToWest = computeWaterFlow(river, (x) => (x > 200 ? 15 : 5));
    expect(eastToWest.directed).toBe(true);
    expect(eastToWest.elongation).toBeGreaterThan(5);
    expect(eastToWest.dirX).toBeLessThan(-0.98);
    expect(Math.abs(eastToWest.dirZ)).toBeLessThan(0.1);

    const westToEast = computeWaterFlow(river, (x) => (x < 200 ? 15 : 5));
    expect(westToEast.dirX).toBeGreaterThan(0.98);
    expect(Math.abs(westToEast.dirZ)).toBeLessThan(0.1);
  });

  it('平坦長條河道依固定象限統一符號，兩段方向一致不對撞', () => {
    const segA = new Float32Array([0, 0, 30, 0, 30, 300, 0, 300]);
    const segB = new Float32Array([0, 300, 30, 300, 30, 600, 0, 600]);
    const fa = computeWaterFlow(segA, () => 2);
    const fb = computeWaterFlow(segB, () => 2);
    expect(fa.directed).toBe(true);
    expect(fa.dirX * fb.dirX + fa.dirZ * fb.dirZ).toBeGreaterThan(0.99);
    expect(Math.hypot(fa.dirX, fa.dirZ)).toBeCloseTo(1, 6);
  });

  it('近似正方形或圓形湖泊回落到統一微風流向', () => {
    const pond = new Float32Array([0, 0, 100, 0, 100, 100, 0, 100]);
    const f = computeWaterFlow(pond);
    expect(f.directed).toBe(false);
    expect(f.dirX).toBeCloseTo(WATER_DEFAULT_FLOW[0], 5);
    expect(f.dirZ).toBeCloseTo(WATER_DEFAULT_FLOW[1], 5);
  });

  it('編碼與解碼流向分量對稱且誤差 < 0.01', () => {
    for (const v of [-1, -0.707, 0, 0.5, 1]) {
      expect(decodeFlowByte(encodeFlowByte(v))).toBeCloseTo(v, 2);
    }
    expect(encodeFlowByte(0)).toBe(128);
  });
});

describe('分塊水面資料場 buildTileWaterField', () => {
  it('tileHasWater 只對含水域圖塊回傳 true；tileNeedsWaterField 亦涵蓋沿海低地市區', () => {
    const idx = buildMapWorldIndex(
      layer({
        areas: [
          { kind: 'forest', ring: rect(0, 0, 400, 400) },
          { kind: 'water', ring: rect(600, 100, 900, 300) },
        ],
        roads: [{ kind: 'primary', points: [ll(50, 50), ll(300, 50)] }],
      }),
      frame,
    );
    expect(tileHasWater(idx, 0, 0)).toBe(false);
    expect(tileHasWater(idx, 1, 0)).toBe(true);
    expect(tileNeedsWaterField(idx, 0, 0, () => 20, 0)).toBe(false);
    expect(tileNeedsWaterField(idx, 0, 0, () => -2, 0)).toBe(true);
    expect(tileNeedsWaterField(idx, 1, 0, () => 20, 0)).toBe(true);
  });

  it('離岸距離在岸邊小、水中央大；有洞（沙洲島）時島周圍也有岸邊距離遞減', () => {
    const idx = buildMapWorldIndex(
      layer({
        areas: [
          {
            kind: 'water',
            ring: rect(64, 64, 448, 448),
            holes: [rect(224, 224, 288, 288)],
          },
        ],
      }),
      frame,
    );
    const grid = 64; // 8 m/格
    const rgba = buildTileWaterField(idx, 0, 0, undefined, { grid, margin: 8, shoreMaxM: WATER_SHORE_MAX_M });
    const at = (gx: number, gz: number) => {
      const o = (gz * grid + gx) * 4;
      return { shore: rgba[o]!, fx: decodeFlowByte(rgba[o + 1]!), fz: decodeFlowByte(rgba[o + 2]!), seaAllow: rgba[o + 3]! };
    };
    // 陸地外圍（沒有道路建物，允許自動海面判斷但 OSM 離岸距離為 0）
    expect(at(2, 2).shore).toBe(0);
    expect(at(2, 2).seaAllow).toBe(255);
    // 貼近外岸（x=64 對應 gx=8）
    const nearOuter = at(8, 32);
    expect(nearOuter.shore).toBeGreaterThan(0);
    expect(nearOuter.shore).toBeLessThan(120);
    // 開闊水中央（gx=16, gz=32，離外岸 64 m、離洞 96 m → 已達深水上限）
    const deep = at(16, 32);
    expect(deep.shore).toBe(255);
    // 島內是陸地
    const island = at(32, 32);
    expect(island.shore).toBe(0);
    // 緊鄰島岸（島 x=224..288 → gx=28..35，gx=27 是島旁水格）
    const nearIsland = at(27, 32);
    expect(nearIsland.shore).toBeGreaterThan(0);
    expect(nearIsland.shore).toBeLessThan(120);
  });

  it('道路與建物周邊標記為禁止自動海面（A=0），避免低地市區被 DEM 誤差塗成海；遠離道路的外海仍允許（A=255）', () => {
    const idx = buildMapWorldIndex(
      layer({
        roads: [{ kind: 'secondary', points: [ll(50, 100), ll(200, 100)] }],
        buildings: [{ ring: rect(80, 120, 110, 150), heightM: 12, heightSource: 'tag' }],
      }),
      frame,
    );
    const grid = 64; // 8 m/格
    const rgba = buildTileWaterField(idx, 0, 0, () => -5, { grid, margin: 8 });
    const allowAt = (x: number, z: number) => rgba[(Math.floor(z / 8) * grid + Math.floor(x / 8)) * 4 + 3]!;
    // 街道與建物旁
    expect(allowAt(100, 108)).toBe(0);
    expect(allowAt(95, 135)).toBe(0);
    // 遠離道路建物的開闊外海
    expect(allowAt(420, 420)).toBe(255);
  });

  it('跨圖塊大河在邊界連續無接縫（不會把圖塊邊當岸邊）', () => {
    // 橫跨 tile (0,0) 與 tile (1,0) 的寬河（z 100..400, x 100..900）
    const idx = buildMapWorldIndex(layer({ areas: [{ kind: 'water', ring: rect(100, 100, 900, 400) }] }), frame);
    const grid = 64;
    const left = buildTileWaterField(idx, 0, 0, undefined, { grid, margin: 8 });
    const right = buildTileWaterField(idx, 1, 0, undefined, { grid, margin: 8 });
    // tile (0,0) 最右欄 gx=63 與 tile (1,0) 最左欄 gx=0，在河中央 gz=32 應都是深水 255 且流向一致
    const oL = (32 * grid + (grid - 1)) * 4;
    const oR = (32 * grid + 0) * 4;
    expect(left[oL]).toBe(255);
    expect(right[oR]).toBe(255);
    expect(left[oL + 1]).toBe(right[oR + 1]);
    expect(left[oL + 2]).toBe(right[oR + 2]);
  });

  it('確定性：相同輸入算兩次完全逐位元一致', () => {
    const idx = buildMapWorldIndex(layer({ areas: [{ kind: 'water', ring: rect(40, 80, 460, 220) }] }), frame);
    const a = buildTileWaterField(idx, 0, 0, (x) => x * 0.02, { grid: 64, margin: 8 });
    const b = buildTileWaterField(idx, 0, 0, (x) => x * 0.02, { grid: 64, margin: 8 });
    expect(a).toEqual(b);
  });
});

describe('水面日夜色盤與著色器規格', () => {
  it('白天是藍綠色（B、G 顯著高於 R），黃昏天空反射為暖色（R 顯著高於 B）', () => {
    const dayMid = WATER_PALETTE.day.mid;
    expect(dayMid[2]).toBeGreaterThan(dayMid[0] * 2);
    expect(dayMid[1]).toBeGreaterThan(dayMid[0] * 2);

    const duskSkyLow = WATER_PALETTE.dusk.skyLow;
    expect(duskSkyLow[0]).toBeGreaterThan(duskSkyLow[2] * 2);
  });

  it('夜晚水面深、淺、天空反光與岸邊全數暗於夜晚陸地（luma ≈ 0.34）', () => {
    const nightLandLuma = 0.34;
    expect(luma(WATER_PALETTE.night.deep)).toBeLessThan(0.12);
    expect(luma(WATER_PALETTE.night.mid)).toBeLessThan(0.14);
    expect(luma(WATER_PALETTE.night.shallow)).toBeLessThan(0.16);
    expect(luma(WATER_PALETTE.night.skyLow)).toBeLessThan(nightLandLuma * 0.65);
    expect(luma(WATER_PALETTE.night.foam)).toBeLessThan(nightLandLuma * 0.7);
  });

  it('著色器 GLSL 保持 GLSL ES 1.00 相容且只依賴 uTime（無亂數呼叫）', () => {
    expect(WATER_FRAG_GLSL).not.toContain('transpose(');
    expect(WATER_FRAG_GLSL).toContain('uTime');
    expect(WATER_FRAG_GLSL).toContain('shadeWaterSurface');
  });

  it('沿海無資料分塊（plain=true）與相鄰有資料分塊（plain=false）交界連續：地面著色器不以離散 uPlain 做分塊色階跳變，且相鄰海面 A 通道一致', () => {
    // 模擬 589 km 枋山海岸：tile(0,0) 有道路與魚塭（plain=false），相鄰 tile(1,0) 為純海岸沙灘與海域（plain=true，無 OSM 要素）
    const idx = buildMapWorldIndex(
      layer({
        roads: [{ kind: 'primary', points: [ll(80, 100), ll(80, 400)] }],
        areas: [{ kind: 'water', ring: rect(120, 150, 220, 250) }],
      }),
      frame,
    );
    expect(idx.tiles.has('0,0')).toBe(true);
    expect(idx.tiles.has('1,0')).toBe(false);

    // 高度隨 x 由陸地斜降入海：tile(0,0) 與 tile(1,0) 交界（x=512）遠離道路 36 m 保護區，兩側皆允許自動海面（A=255）
    const heightAt = (x: number) => 3 - x * 0.008;
    const grid = 64;
    const leftField = buildTileWaterField(idx, 0, 0, heightAt, { grid, margin: 8, originEleM: 0 });
    const rightEmpty = createEmptyWaterTexture().image.data as Uint8Array;
    // tile(0,0) 最右欄（x ≈ 508）與 tile(1,0) 共用 emptyWaterTexture 的 A 通道皆為 255、流向一致
    const oEdge = (32 * grid + (grid - 1)) * 4;
    expect(leftField[oEdge + 3]).toBe(255);
    expect(rightEmpty[3]).toBe(255);
    expect(leftField[oEdge + 1]).toBe(rightEmpty[1]);
    expect(leftField[oEdge + 2]).toBe(rightEmpty[2]);

    // 地面著色器不得以離散 uPlain（0/1）對陸地做整塊 baseShaded 跳色，否則 512 m 格線會出現筆直楔形色塊
    const u = createLookUniforms();
    const dummy = new THREE.DataTexture(new Uint8Array([232, 236, 220, 255]), 1, 1);
    const matPlain = createGroundMaterial(u, dummy, true);
    const matData = createGroundMaterial(u, dummy, false);
    expect(matPlain.fragmentShader).toBe(matData.fragmentShader);
    expect(matPlain.fragmentShader).not.toMatch(/\buPlain\s*\*\s*uBaseOn\b/);
    expect(matPlain.fragmentShader).not.toMatch(/max\s*\(\s*uPlain\b/);
    matPlain.dispose();
    matData.dispose();
    dummy.dispose();
  });
});
