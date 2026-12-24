import { MathUtils } from 'three';

// Tile coverage follows altitude. Only the closing pull-out changes the
// palette, even though the opening dive passes through the same heights.
export function paintedAtmosphere(introProgress: number, heightM: number, overview = 0) {
  return {
    introCloudOpacity: 0.64 * (1 - MathUtils.smoothstep(introProgress, 0.18, 0.56)),
    overviewMix: MathUtils.smoothstep(heightM, 550, 1050),
    overviewPalette: MathUtils.smoothstep(overview, 0.32, 0.90),
  };
}

/**
 * 高空俯瞰的大氣霧抑制與收尾陸地色盤混合（不影響低空水平遠山透視）：
 * - `fogSuppress`：鏡頭高於 220..820 m 向下俯瞰地表時，平滑淡出天藍色水平空氣霧，
 *   避免把未覆蓋地圖圖塊的內陸田野、市區與遠處山坡染成淺藍色像海（真實海面與水庫仍維持藍色）；
 * - `landWashMix`：僅於收尾拉升與全覽（closing = true）隨高度 380..1050 m 提前與 overviewMix
 *   同步過渡至全覽陸地暖綠／淺米色，確保拉升全程與正北全覽之間無接縫、無跳色；
 *   開場俯衝（closing = false）保持 0，不提前套用收尾全覽色盤。
 */
export function paintedHighAltitudeAtmosphere(
  heightM: number,
  closing: boolean,
  overviewPalette: number,
): { fogSuppress: number; landWashMix: number } {
  const fogSuppress = Math.max(overviewPalette, MathUtils.smoothstep(heightM, 220, 820));
  const landWashMix = Math.max(overviewPalette, closing ? MathUtils.smoothstep(heightM, 380, 1050) : 0);
  return { fogSuppress, landWashMix };
}

const hash01 = (n: number): number => {
  let h = Math.imul(n + 1, 0x9e3779b1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** 乾淨低多邊形街景建築色盤：溫暖米色、奶油白、砂岩米、象牙白為主（遠處高樓再由大氣透視染藍） */
export const PAINTED_WALL_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.95, 0.90, 0.80], // 暖米白
  [0.91, 0.85, 0.74], // 砂岩米
  [0.96, 0.94, 0.89], // 象牙白
  [0.90, 0.87, 0.81], // 淺暖石灰
  [0.93, 0.87, 0.76], // 奶油杏
  [0.94, 0.92, 0.86], // 暖灰白
];

/** 屋頂混凝土與淺灰石材色盤 */
export const PAINTED_ROOF_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.78, 0.77, 0.74],
  [0.73, 0.75, 0.77],
  [0.82, 0.79, 0.74],
  [0.70, 0.73, 0.76],
];

/** 把 buildBuildingsMesh 的頂點色換成乾淨低多邊形的米色牆與淺灰屋頂（同一棟用同一個 seed，顏色固定） */
export function recolorBuildingsPainted(colors: Float32Array, wall: Float32Array, seeds: Float32Array): void {
  for (let v = 0; v < wall.length; v++) {
    const s = seeds[v]!;
    const pal = wall[v]! > 0.5 ? PAINTED_WALL_PALETTE : PAINTED_ROOF_PALETTE;
    const c = pal[Math.min(pal.length - 1, Math.floor(s * pal.length))]!;
    const shade = 0.95 + hash01(Math.floor(s * 1e6)) * 0.08;
    colors[v * 3] = Math.min(1, c[0] * shade);
    colors[v * 3 + 1] = Math.min(1, c[1] * shade);
    colors[v * 3 + 2] = Math.min(1, c[2] * shade);
  }
}

export function insideFootprint(x: number, z: number, ring: Float32Array) {
  let hit = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = ring[i]!, az = ring[i + 1]!, bx = ring[j]!, bz = ring[j + 1]!;
    if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) hit = !hit;
  }
  return hit;
}
