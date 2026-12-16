import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RECAP_TERRAIN_FAR_MARGIN_M, RECAP_TERRAIN_MAX_CELLS, RECAP_TERRAIN_MID_MARGIN_M, RECAP_TERRAIN_NEAR_MARGIN_M } from '@cgel/shared';
import {
  TILE_SIZE,
  TerrainTileSource,
  buildTerrainGrid,
  decodePng,
  expandBounds,
  lngLatToPixel,
  planGrid,
  terrariumHeights,
} from './terrain.js';
import { encodeEle, encodePng } from './testing.js';

const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('PNG 與 Terrarium 解碼', () => {
  it.each([0, 1, 2, 4] as const)('濾鏡 %i 解得出原本的像素，高度 = R×256 + G + B/256 − 32768', (filter) => {
    const ele = (x: number, y: number) => 100 + x * 37.5 + y * 11.25 - (x === 3 ? 200 : 0); // 含負值變化
    const png = encodePng(8, 6, (x, y) => encodeEle(ele(x, y)), filter);
    const dec = decodePng(png);
    expect([dec.width, dec.height, dec.channels]).toEqual([8, 6, 3]);
    const h = terrariumHeights(dec);
    for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) expect(h[y * 8 + x]!).toBeCloseTo(ele(x, y), 1);
  });
  it('RGBA 也能解；海平面以下的負高度', () => {
    const png = encodePng(4, 4, () => encodeEle(-12.5), 1, 4);
    const dec = decodePng(png);
    expect(dec.channels).toBe(4);
    expect(terrariumHeights(dec)[5]).toBeCloseTo(-12.5, 1);
  });
  it('不是 PNG、不支援的格式、資料截斷都丟錯', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow();
    const png = encodePng(4, 4, () => [0, 0, 0]);
    png[24] = 16; // bitDepth 16
    expect(() => decodePng(png)).toThrow(/不支援/);
    expect(() => decodePng(encodePng(4, 4, () => [1, 2, 3]).subarray(0, 45))).toThrow();
  });
});

describe('格點規劃與取樣', () => {
  const route = { west: 120.6, south: 24.1, east: 120.9, north: 24.25 };
  it('near、mid、far 格數都不超過上限，mid 範圍外擴 6 km 且解析度高於 far', () => {
    const nearB = expandBounds(route, RECAP_TERRAIN_NEAR_MARGIN_M);
    const midB = expandBounds(route, RECAP_TERRAIN_MID_MARGIN_M);
    const farB = expandBounds(route, RECAP_TERRAIN_FAR_MARGIN_M);
    for (const b of [nearB, midB, farB]) {
      const plan = planGrid(b);
      expect(plan.cols * plan.rows).toBeLessThanOrEqual(RECAP_TERRAIN_MAX_CELLS);
      expect(plan.zoom).toBeGreaterThanOrEqual(6);
      expect(plan.zoom).toBeLessThanOrEqual(14);
    }
    const nearPlan = planGrid(nearB);
    const midPlan = planGrid(midB);
    const farPlan = planGrid(farB);
    expect(midB.west).toBeLessThan(nearB.west);
    expect(midB.east).toBeGreaterThan(nearB.east);
    expect(midB.south).toBeLessThan(nearB.south);
    expect(midB.north).toBeGreaterThan(nearB.north);
    expect(midB.west).toBeGreaterThan(farB.west);
    expect(midB.east).toBeLessThan(farB.east);
    // mid 的單格公尺數必須嚴格小於 far（解析度較高）
    expect(midPlan.cellM).toBeLessThan(farPlan.cellM);
    expect(nearPlan.cellM).toBeLessThan(midPlan.cellM);
    expect(farPlan.zoom).toBeLessThan(nearPlan.zoom);
  });
  it('很長的路線（300 km）也不超過上限', () => {
    const b = expandBounds({ west: 120.2, south: 22.0, east: 121.8, north: 25.2 }, 18_000);
    const plan = planGrid(b);
    expect(plan.cols * plan.rows).toBeLessThanOrEqual(RECAP_TERRAIN_MAX_CELLS);
  });
  it('雙線性取樣：高度是全球像素 x 的線性函數時，格點值對得上', async () => {
    const b = expandBounds({ west: 121.0, south: 24.0, east: 121.05, north: 24.04 }, 500);
    const plan = planGrid(b);
    const loader = async (_z: number, x: number, y: number) => {
      const t = new Float32Array(TILE_SIZE * TILE_SIZE);
      for (let py = 0; py < TILE_SIZE; py++) for (let px = 0; px < TILE_SIZE; px++) t[py * TILE_SIZE + px] = (x * TILE_SIZE + px) * 0.5 + (y * TILE_SIZE + py) * 0.25;
      return t;
    };
    const grid = await buildTerrainGrid(b, loader, plan);
    expect(grid.heights).toHaveLength(grid.cols * grid.rows);
    const check = (c: number, r: number) => {
      const lng = b.west + ((b.east - b.west) * c) / (grid.cols - 1);
      const lat = b.north + ((b.south - b.north) * r) / (grid.rows - 1);
      const p = lngLatToPixel(lng, lat, plan.zoom);
      const want = (p.x - 0.5) * 0.5 + (p.y - 0.5) * 0.25;
      expect(Math.abs(grid.heights[r * grid.cols + c]! - want)).toBeLessThan(0.06);
    };
    check(0, 0);
    check(grid.cols - 1, grid.rows - 1);
    check(Math.floor(grid.cols / 2), Math.floor(grid.rows / 3));
  });
});

describe('TerrainTileSource', () => {
  it('下載後存檔，第二次從磁碟讀，不再下載；壞掉的快取檔會重抓', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-terrain-'));
    tmp.push(dir);
    const png = encodePng(TILE_SIZE, TILE_SIZE, () => encodeEle(1234.5));
    let calls = 0;
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls++;
      urls.push(url);
      return new Response(new Uint8Array(png), { status: 200 });
    };
    const src = new TerrainTileSource(dir, fetchImpl);
    const a = await src.load(10, 857, 437);
    expect(a[0]).toBeCloseTo(1234.5, 1);
    expect(urls[0]).toBe('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/857/437.png');
    await new TerrainTileSource(dir, fetchImpl).load(10, 857, 437);
    expect(calls).toBe(1);
    fs.writeFileSync(path.join(dir, '10', '857', '437.png'), 'broken');
    await new TerrainTileSource(dir, fetchImpl).load(10, 857, 437);
    expect(calls).toBe(2);
  });
  it('下載失敗丟錯，不寫入快取', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgel-terrain-'));
    tmp.push(dir);
    const src = new TerrainTileSource(dir, async () => new Response('x', { status: 503 }));
    await expect(src.load(9, 1, 1)).rejects.toThrow(/地形圖磚/);
    expect(fs.existsSync(path.join(dir, '9', '1', '1.png'))).toBe(false);
  });
});
