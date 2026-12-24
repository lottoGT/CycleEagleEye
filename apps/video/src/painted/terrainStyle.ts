/**
 * 手繪風地形與地圖樣式的純計算工具（無 Three.js / DOM 依賴，方便單元測試）：
 * 1. 海平面偵測（依 server/overview 契約：絕對海拔 <= 0.5 m 為海，排除零星 1–2 格高程雜訊）；
 * 2. 原始未削整地形坡度與建物密度遮罩（讓平地市區維持石磚鋪面，坡地與稀疏住宅自動混入草地樹叢）；
 * 3. 無限延伸外圍底面的邊界海拔／海陸貼圖資料（避免任何路線收尾全覽露出白色空洞）；
 * 4. 海岸近景視角方向偵測（偵測道路哪一側在可視距離內鄰海，讓沿海路段自然把海帶入鏡）。
 */
import type { WorldArea, WorldBuilding } from '../map3d/world.js';
import { sampleTerrainHeight } from '../toon/routeMath.js';
import type { ToonTerrainGrid } from '../toon/types.js';

/** 與 server overview 契約一致：海拔 <= 0.5 m 判定為海面 */
export const PAINTED_SEA_LEVEL_M = 0.5;
/** 避免單一高程磚塊雜訊誤判為海：至少需要這麼多格點 <= 海平面才啟用海面著色 */
export const PAINTED_MIN_SEA_GRID_SAMPLES = 25;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** 判斷這張地形網格是否包含真實海面（非降級地形且具連片低於海平面的格點） */
export function gridHasSea(
  grid: Pick<ToonTerrainGrid, 'heights'> | null | undefined,
  originEleM: number,
  isFallbackTerrain = false,
  minSamples = PAINTED_MIN_SEA_GRID_SAMPLES,
): boolean {
  if (!grid || isFallbackTerrain) return false;
  let count = 0;
  for (let i = 0; i < grid.heights.length; i++) {
    if (grid.heights[i]! + originEleM <= PAINTED_SEA_LEVEL_M) {
      count++;
      if (count >= minSamples) return true;
    }
  }
  return false;
}

/** 計算未經道路削整的原始地形坡度（無因次，例如 0.10 = 10% 坡） */
export function sampleRawTerrainSlope(
  grid: ToonTerrainGrid,
  x: number,
  z: number,
  stepM = 36,
): number {
  const half = Math.max(8, stepM * 0.5);
  const hx0 = sampleTerrainHeight(grid, x - half, z);
  const hx1 = sampleTerrainHeight(grid, x + half, z);
  const hz0 = sampleTerrainHeight(grid, x, z - half);
  const hz1 = sampleTerrainHeight(grid, x, z + half);
  return Math.hypot((hx1 - hx0) / (2 * half), (hz1 - hz0) / (2 * half));
}

/**
 * 依原始地形坡度與周圍建物分布，回傳該點適合鋪設市區石磚鋪面的權重（0 = 自然草坡，1 = 都市石磚）：
 * - 平地（坡度 <= 4.5%）且附近有建物聚落 → 維持 1.0（平地市區不變）；
 * - 坡度超過 6%–12% 的山坡（如仰德大道、山城聚落）或遠離建物的空地 → 平滑退回自然草地。
 */
export function computeUrbanPavingWeight(
  rawSlope: number,
  nearbyBuildings: number,
  nearestBuildingDistM: number,
): number {
  const flatFactor = 1 - smoothstep(0.045, 0.115, rawSlope);
  const distFactor = 1 - smoothstep(26, 58, nearestBuildingDistM);
  const densityFactor = smoothstep(1, 7, nearbyBuildings);
  const bldgFactor = Math.max(distFactor * 0.85, densityFactor);
  return clamp01(flatFactor * bldgFactor);
}

/**
 * 為 `nearTerrain` 烘焙 128×128 樣式遮罩貼圖（RGBA8，row-major 與 `nearTerrain` UV 對齊）：
 * - R：平地都市石磚權重（0..255）
 * - G：原始地形坡度強度（0..255，對應 0..25% 坡）
 * - B：鄰近建物權重（0..255，18 m 內為 1，52 m 外為 0）
 * - A：255
 */
export function buildTerrainStyleTextureData(
  grid: ToonTerrainGrid,
  buildings: readonly Pick<WorldBuilding, 'cx' | 'cz'>[],
  isFallbackTerrain: boolean,
  size = 128,
): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const spanX = Math.max(1e-6, grid.maxX - grid.minX);
  const spanZ = Math.max(1e-6, grid.maxZ - grid.minZ);

  // 用 96 m 空間桶加速查詢每個紋素周圍的建物
  const cellM = 96;
  const buckets = new Map<string, Array<{ cx: number; cz: number }>>();
  for (const b of buildings) {
    const key = `${Math.floor(b.cx / cellM)},${Math.floor(b.cz / cellM)}`;
    const list = buckets.get(key);
    if (list) list.push(b);
    else buckets.set(key, [b]);
  }

  for (let r = 0; r < size; r++) {
    const z = grid.minZ + ((r + 0.5) / size) * spanZ;
    const bz = Math.floor(z / cellM);
    for (let c = 0; c < size; c++) {
      const x = grid.minX + ((c + 0.5) / size) * spanX;
      const bx = Math.floor(x / cellM);

      let nearby = 0;
      let nearestSq = Infinity;
      if (buildings.length > 0) {
        for (let gz = bz - 1; gz <= bz + 1; gz++) {
          for (let gx = bx - 1; gx <= bx + 1; gx++) {
            const list = buckets.get(`${gx},${gz}`);
            if (!list) continue;
            for (const b of list) {
              const dSq = (b.cx - x) * (b.cx - x) + (b.cz - z) * (b.cz - z);
              if (dSq < 90 * 90) nearby++;
              if (dSq < nearestSq) nearestSq = dSq;
            }
          }
        }
      }

      const slope = isFallbackTerrain ? 0 : sampleRawTerrainSlope(grid, x, z);
      const nearestDist = Math.sqrt(nearestSq);
      const urban = buildings.length > 0 ? computeUrbanPavingWeight(slope, nearby, nearestDist) : 0;
      const bldgProx = buildings.length > 0 ? 1 - smoothstep(18, 52, nearestDist) : 0;

      const idx = (r * size + c) * 4;
      data[idx] = Math.round(urban * 255);
      data[idx + 1] = Math.round(clamp01(slope / 0.25) * 255);
      data[idx + 2] = Math.round(bldgProx * 255);
      data[idx + 3] = 255;
    }
  }
  return data;
}

/**
 * 為無限延伸的外圍底面烘焙邊界海陸與高度貼圖（RGBA8，搭配 ClampToEdgeWrapping）：
 * - R：海面權重（0 = 陸地，255 = 海面）
 * - G：深海程度（0 = 淺海，255 = 深海 -1500 m）
 * - B：陸地高度（0 = 平地，255 = 2500 m）
 * - A：255
 */
export function buildOuterFloorTextureData(
  grid: ToonTerrainGrid,
  originEleM: number,
  hasSea: boolean,
  size = 64,
): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const spanX = Math.max(1e-6, grid.maxX - grid.minX);
  const spanZ = Math.max(1e-6, grid.maxZ - grid.minZ);
  for (let r = 0; r < size; r++) {
    const z = grid.minZ + (r / Math.max(1, size - 1)) * spanZ;
    for (let c = 0; c < size; c++) {
      const x = grid.minX + (c / Math.max(1, size - 1)) * spanX;
      const absEle = sampleTerrainHeight(grid, x, z) + originEleM;
      const sea = hasSea ? 1 - smoothstep(PAINTED_SEA_LEVEL_M - 0.2, PAINTED_SEA_LEVEL_M + 2.5, absEle) : 0;
      const deep = hasSea ? smoothstep(0, 1200, Math.max(0, -absEle)) : 0;
      const high = smoothstep(0, 2200, Math.max(0, absEle));
      const idx = (r * size + c) * 4;
      data[idx] = Math.round(sea * 255);
      data[idx + 1] = Math.round(deep * 255);
      data[idx + 2] = Math.round(high * 255);
      data[idx + 3] = 255;
    }
  }
  return data;
}

/**
 * 評估一塊 OSM 住宅用地（residential）有多偏向「坡地／低密度聚落」（0 = 平地密集市區，1 = 坡地或大片無建物空地）：
 * - 平地密集市區：維持整齊淺色石磚；
 * - 坡地或建物稀疏的住宅用地：改以草地樹影為底，只在建物與道路緊鄰處保留石磚庭院。
 */
export function residentialHillsideMix(
  area: Pick<WorldArea, 'minX' | 'maxX' | 'minZ' | 'maxZ'>,
  buildings: readonly Pick<WorldBuilding, 'cx' | 'cz'>[],
  slopeAt?: (x: number, z: number) => number,
): number {
  const w = Math.max(1, area.maxX - area.minX);
  const h = Math.max(1, area.maxZ - area.minZ);
  const boxAreaM2 = w * h;

  let bldgCount = 0;
  for (const b of buildings) {
    if (b.cx >= area.minX && b.cx <= area.maxX && b.cz >= area.minZ && b.cz <= area.maxZ) {
      bldgCount++;
    }
  }

  // 每萬平方公尺（100×100 m）的建物棟數：都會住宅區通常 >= 12，山坡散落別墅常 < 6
  const densityPerHa = (bldgCount * 10_000) / Math.max(2500, boxAreaM2);
  const sparseFactor = boxAreaM2 > 6000 ? 1 - smoothstep(3.5, 11, densityPerHa) : 0;

  let slopeFactor = 0;
  if (slopeAt) {
    // 取多點最大與平均坡度，避免跨山腰的大住宅區因中心剛好較緩而漏判
    let sum = 0;
    let maxS = 0;
    const pts = [
      [0.5, 0.5],
      [0.25, 0.25],
      [0.75, 0.25],
      [0.25, 0.75],
      [0.75, 0.75],
    ] as const;
    for (const [u, v] of pts) {
      const s = slopeAt(area.minX + w * u, area.minZ + h * v);
      sum += s;
      if (s > maxS) maxS = s;
    }
    const effSlope = Math.max(sum / pts.length, maxS * 0.72);
    slopeFactor = smoothstep(0.055, 0.13, effSlope);
  }

  return clamp01(Math.max(slopeFactor, sparseFactor * 0.9));
}

/**
 * 偵測路線某位置左右哪一側在可視距離內鄰近海面（海拔 <= 0.5 m）：
 * - 回傳 +1 表示海在 `yaw + 90°` 側；-1 表示海在 `yaw - 90°` 側；0 表示非沿海或兩側皆海／皆陸。
 */
export function detectCoastalSeaSide(
  x: number,
  z: number,
  yaw: number,
  heightAt: (x: number, z: number) => number,
  originEleM: number,
  isFallbackTerrain = false,
): -1 | 0 | 1 {
  if (isFallbackTerrain) return 0;
  const probeDists = [100, 240, 420, 680, 1000, 1400];
  const probeSide = (sign: 1 | -1): number => {
    const ang = yaw + sign * (Math.PI / 2);
    const dx = Math.sin(ang);
    const dz = Math.cos(ang);
    let seaHits = 0;
    let firstSeaDist = Infinity;
    for (const d of probeDists) {
      const ele = heightAt(x + dx * d, z + dz * d) + originEleM;
      if (ele <= PAINTED_SEA_LEVEL_M) {
        seaHits++;
        if (d < firstSeaDist) firstSeaDist = d;
      }
    }
    // 至少兩個探測點都在海平面以下，確保是真的出海而不是一條窄河道
    return seaHits >= 2 ? firstSeaDist : Infinity;
  };
  const posDist = probeSide(1);
  const negDist = probeSide(-1);
  if (posDist < Infinity && negDist === Infinity) return 1;
  if (negDist < Infinity && posDist === Infinity) return -1;
  if (posDist < Infinity && negDist < Infinity && Math.abs(posDist - negDist) > 350) {
    return posDist < negDist ? 1 : -1;
  }
  return 0;
}
