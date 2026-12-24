/**
 * 手繪版近景地形網格（純資料，不依賴 three）。
 *
 * T-29-11 修正「爬坡處路面缺一段」：近景高程格點每格約 46 m，路肩平整（carve）只調整距路 32 m 內的「格點」，
 * 但一個三角形的三個頂點可以離路 46–65 m。山坡上（例如 6.1 km 處 +9%）路旁的格點仍是原本的山坡高度，
 * 三角形在路中心的內插高度就高過路面（+0.44 m），整段柏油被地形蓋住，車手看起來站在草地上。
 * 作法：路線附近的格子細分成約 6 m 的小格（沿用雙線性內插，再用同一個平整公式），其餘格子不變。
 * 被細分的格子判定：格子中心到路線的距離 < 平整半徑 + 格子半對角線，所以細分區邊界上的頂點一定在平整半徑外
 * （高度不變），與沒細分的相鄰格子接縫不會裂開。
 */
import { sampleRouteAtDistance, sampleTerrainHeight } from '../toon/routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid } from '../toon/types.js';
import { PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';

/** 路面平整：距路 NEAR 內貼齊路面下 0.25 m，到 FAR 才回到原本地形 */
export const TERRAIN_CARVE_NEAR_M = 10.5;
export const TERRAIN_CARVE_FAR_M = 32;
/** 細分後的目標格寬（公尺） */
export const TERRAIN_SUBDIVIDE_TARGET_CELL_M = 6;
export const TERRAIN_SUBDIVIDE_MAX = 10;

interface DensePoint {
  x: number;
  y: number;
  z: number;
}

/** 先以 Catmull-Rom 採樣產生密集平滑路線點，供路基削整與草木避讓共用 */
export function buildPaintedDenseRoute(route: readonly ToonRoutePoint[], stepM = 4): DensePoint[] {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const pts: DensePoint[] = [];
  for (let i = 0; i < count; i++) {
    const d = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
    pts.push({ x: s.x, y: s.y, z: s.z });
  }
  return pts;
}

/** 路線線段的格狀索引：查附近最近的路線點（半徑上限 = 格寬） */
export class RouteSpatialIndex {
  private readonly cells = new Map<number, number[]>();
  constructor(
    private readonly dense: readonly DensePoint[],
    private readonly cell = 64,
  ) {
    for (let i = 0; i < dense.length - 1; i++) {
      const a = dense[i]!;
      const b = dense[i + 1]!;
      const c0 = Math.floor(Math.min(a.x, b.x) / cell);
      const c1 = Math.floor(Math.max(a.x, b.x) / cell);
      const r0 = Math.floor(Math.min(a.z, b.z) / cell);
      const r1 = Math.floor(Math.max(a.z, b.z) / cell);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = this.key(c, r);
          const arr = this.cells.get(key);
          if (arr) arr.push(i);
          else this.cells.set(key, [i]);
        }
      }
    }
  }

  private key(c: number, r: number): number {
    return (r + 100000) * 200003 + (c + 100000);
  }

  /** 查詢點 (x, z) 到路線最近的距離平方與該處路面高度；半徑（<= cell）內沒有路線回 null */
  nearest(x: number, z: number): { distSq: number; roadY: number } | null {
    const cc = Math.floor(x / this.cell);
    const cr = Math.floor(z / this.cell);
    let bestDistSq = Infinity;
    let bestY = 0;
    for (let r = cr - 1; r <= cr + 1; r++) {
      for (let c = cc - 1; c <= cc + 1; c++) {
        const arr = this.cells.get(this.key(c, r));
        if (!arr) continue;
        for (const i of arr) {
          const a = this.dense[i]!;
          const b = this.dense[i + 1]!;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const lenSq = dx * dx + dz * dz;
          let t = 0;
          if (lenSq > 1e-6) t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lenSq));
          const px = a.x + dx * t;
          const pz = a.z + dz * t;
          const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestY = a.y + (b.y - a.y) * t;
          }
        }
      }
    }
    return bestDistSq === Infinity ? null : { distSq: bestDistSq, roadY: bestY };
  }
}

export interface TerrainMeshData {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** 被細分的格子數（診斷與測試用） */
  subdividedCells: number;
}

/** 由路肩到原地形的平滑混合權重。 */
function shoulderBlend(d: number, start: number, end: number) {
  const t = Math.max(0, Math.min(1, (d - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// Let parallel roads share the level shoulder on low-relief terrain. Preserve
// steep banks and the existing profile on rides without mapped roads.
const STREET_FAR_M = 60;
export function carveHeight(yOrig: number, distSq: number, roadY: number, streets = false): number {
  const farSq = (streets ? STREET_FAR_M : TERRAIN_CARVE_FAR_M) ** 2;
  if (distSq >= farSq) return yOrig;
  const d = Math.sqrt(distSq);
  let smooth = shoulderBlend(d, TERRAIN_CARVE_NEAR_M, TERRAIN_CARVE_FAR_M);
  if (streets) {
    const bank = shoulderBlend(Math.abs(roadY - yOrig), 6, 12);
    smooth = smooth * bank + shoulderBlend(d, 32, STREET_FAR_M) * (1 - bank);
  }
  return (roadY - 0.25) * (1 - smooth) + yOrig * smooth;
}

/**
 * 地圖圖塊網格（tileMesh）相對平整地形的抬升量：
 * - 主路線路面帶下方（<= 4.8 m）壓低至 +0.04 m：一方面維持嚴格高於近景地形（0 m），
 *   避免市區人行道與草地交界（d ≈ 6–7 m）因圖塊穿入底層地形產生不規則鋸齒；
 *   另一方面比主路面帶（roadY + 0.44 = carvedAt + 0.69 m）仍低 0.65 m，
 *   配合 96 格細化與主路面 renderOrder=2，山路急彎凹處仍絕不刺穿主路面；
 * - 離開路面帶（>= 8.5 m）回到 +0.30 m，正常覆蓋地形底面。
 */
export function paintedTileGroundLiftM(distToRouteSq: number, offRoadLiftM = 0.3): number {
  const d = Math.sqrt(Math.max(0, distToRouteSq));
  const t = shoulderBlend(d, 4.8, 8.5);
  return 0.04 * (1 - t) + offRoadLiftM * t;
}

export function buildLocalTerrainMeshData(
  grid: ToonTerrainGrid,
  route: readonly ToonRoutePoint[],
  opts: { subdivide?: boolean; streets?: boolean } = {},
): TerrainMeshData {
  const { cols, rows, minX, maxX, minZ, maxZ, heights } = grid;
  const dense = buildPaintedDenseRoute(route, 3);
  const index = new RouteSpatialIndex(dense);
  const cellW = (maxX - minX) / Math.max(1, cols - 1);
  const cellH = (maxZ - minZ) / Math.max(1, rows - 1);
  const halfDiag = Math.hypot(cellW, cellH) / 2;
  const subdivideRadiusSq = ((opts.streets ? STREET_FAR_M : TERRAIN_CARVE_FAR_M) + halfDiag) ** 2;
  let n = opts.subdivide === false ? 1 : Math.max(1, Math.min(TERRAIN_SUBDIVIDE_MAX, Math.ceil(Math.max(cellW, cellH) / TERRAIN_SUBDIVIDE_TARGET_CELL_M)));
  if (n > 4) {
    let subCount = 0;
    for (let r = 0; r < rows - 1; r++) {
      const cz = minZ + ((r + 0.5) / (rows - 1)) * (maxZ - minZ);
      for (let c = 0; c < cols - 1; c++) {
        const cx = minX + ((c + 0.5) / (cols - 1)) * (maxX - minX);
        const nr = index.nearest(cx, cz);
        if (nr !== null && nr.distSq < subdivideRadiusSq) subCount++;
      }
    }
    // 長距離路線（40+ km）限制總細分面數，避免單一近景地形超過數十萬三角造成雙分頁 GPU/VRAM 壓力
    if (subCount * n * n > 90_000) {
      n = Math.max(4, Math.floor(Math.sqrt(90_000 / Math.max(1, subCount))));
    }
  }

  const pos: number[] = [];
  const uv: number[] = [];
  const addVertex = (x: number, z: number, y: number): number => {
    pos.push(x, y, z);
    uv.push((x - minX) / Math.max(1e-6, maxX - minX), (z - minZ) / Math.max(1e-6, maxZ - minZ));
    return pos.length / 3 - 1;
  };
  const carvedAt = (x: number, z: number, yOrig: number): number => {
    const nr = index.nearest(x, z);
    return nr ? carveHeight(yOrig, nr.distSq, nr.roadY, opts.streets) : yOrig;
  };

  // 粗格點（與原本相同）
  for (let r = 0; r < rows; r++) {
    const z = minZ + (r / (rows - 1)) * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const x = minX + (c / (cols - 1)) * (maxX - minX);
      addVertex(x, z, carvedAt(x, z, heights[r * cols + c] ?? 0));
    }
  }

  const indices: number[] = [];
  const lattice = new Map<number, number>();
  const latticeIndex = (I: number, J: number): number => {
    if (I % n === 0 && J % n === 0) return (J / n) * cols + I / n;
    const key = J * (cols * n + 1) + I;
    const hit = lattice.get(key);
    if (hit !== undefined) return hit;
    const x = minX + (I / n / (cols - 1)) * (maxX - minX);
    const z = minZ + (J / n / (rows - 1)) * (maxZ - minZ);
    const v = addVertex(x, z, carvedAt(x, z, sampleTerrainHeight(grid, x, z)));
    lattice.set(key, v);
    return v;
  };

  let subdividedCells = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      let subdivide = false;
      if (n > 1) {
        const cx = minX + ((c + 0.5) / (cols - 1)) * (maxX - minX);
        const cz = minZ + ((r + 0.5) / (rows - 1)) * (maxZ - minZ);
        const nr = index.nearest(cx, cz);
        subdivide = nr !== null && nr.distSq < subdivideRadiusSq;
      }
      if (!subdivide) {
        const a = r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
        continue;
      }
      subdividedCells++;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = latticeIndex(c * n + i, r * n + j);
          const b = latticeIndex(c * n + i + 1, r * n + j);
          const d = latticeIndex(c * n + i, r * n + j + 1);
          const e = latticeIndex(c * n + i + 1, r * n + j + 1);
          indices.push(a, d, b, b, d, e);
        }
      }
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: Uint32Array.from(indices), subdividedCells };
}

/**
 * 診斷：沿路線每隔 stepM 取一點，回傳「網格表面在路中心的內插高度 − 路面高度（route y）」的最大值。
 * 大於 +0.44 m（路面抬升量）就代表地形把路面蓋住了。只在測試與驗證腳本用（暴力找三角形，慢）。
 */
export function maxTerrainAboveRoad(
  mesh: TerrainMeshData,
  route: readonly ToonRoutePoint[],
  stepM = 8,
): { maxAboveM: number; atDistM: number; samples: Array<{ distM: number; aboveM: number }> } {
  const total = route[route.length - 1]!.segmentDistM;
  const { positions: p, indices: ix } = mesh;
  // 把三角形放進格子加速
  const cell = 64;
  const buckets = new Map<number, number[]>();
  const key = (c: number, r: number) => (r + 100000) * 200003 + (c + 100000);
  for (let t = 0; t < ix.length; t += 3) {
    const xs = [p[ix[t]! * 3]!, p[ix[t + 1]! * 3]!, p[ix[t + 2]! * 3]!];
    const zs = [p[ix[t]! * 3 + 2]!, p[ix[t + 1]! * 3 + 2]!, p[ix[t + 2]! * 3 + 2]!];
    for (let r = Math.floor(Math.min(...zs) / cell); r <= Math.floor(Math.max(...zs) / cell); r++) {
      for (let c = Math.floor(Math.min(...xs) / cell); c <= Math.floor(Math.max(...xs) / cell); c++) {
        const k = key(c, r);
        const arr = buckets.get(k);
        if (arr) arr.push(t);
        else buckets.set(k, [t]);
      }
    }
  }
  let maxAbove = -Infinity;
  let at = 0;
  const samples: Array<{ distM: number; aboveM: number }> = [];
  for (let d = 0; d <= total; d += stepM) {
    const s = sampleRouteAtDistance(route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const tris = buckets.get(key(Math.floor(s.x / cell), Math.floor(s.z / cell))) ?? [];
    let y: number | null = null;
    for (const t of tris) {
      const [i0, i1, i2] = [ix[t]! * 3, ix[t + 1]! * 3, ix[t + 2]! * 3];
      const x0 = p[i0]!, z0 = p[i0 + 2]!, x1 = p[i1]!, z1 = p[i1 + 2]!, x2 = p[i2]!, z2 = p[i2 + 2]!;
      const den = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2);
      if (Math.abs(den) < 1e-9) continue;
      const w0 = ((z1 - z2) * (s.x - x2) + (x2 - x1) * (s.z - z2)) / den;
      const w1 = ((z2 - z0) * (s.x - x2) + (x0 - x2) * (s.z - z2)) / den;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
      y = w0 * p[i0 + 1]! + w1 * p[i1 + 1]! + w2 * p[i2 + 1]!;
      break;
    }
    if (y === null) continue;
    const above = y - s.y;
    samples.push({ distM: d, aboveM: above });
    if (above > maxAbove) {
      maxAbove = above;
      at = d;
    }
  }
  return { maxAboveM: maxAbove, atDistM: at, samples };
}

/**
 * 路面平整後的高度函式：與近景地形網格用同一條 `carveHeight`，地圖圖層（貼圖、建物、樹）貼著它，
 * 就不會蓋住路面帶。路線 64 m 以外的點原樣回傳。
 */
export function makeCarvedHeightAt(
  heightAt: (x: number, z: number) => number,
  route: readonly ToonRoutePoint[],
  streets = false,
): { carvedAt: (x: number, z: number) => number; distToRouteSq: (x: number, z: number) => number } {
  const index = new RouteSpatialIndex(buildPaintedDenseRoute(route, 3));
  return {
    carvedAt: (x, z) => {
      const y = heightAt(x, z);
      const n = index.nearest(x, z);
      return n ? carveHeight(y, n.distSq, n.roadY, streets) : y;
    },
    distToRouteSq: (x, z) => index.nearest(x, z)?.distSq ?? Infinity,
  };
}
