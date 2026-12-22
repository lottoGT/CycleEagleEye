/**
 * 手繪版鏡頭與車手之間的建物遮擋判定（純函式，無 React／Three 依賴）：
 * 檢測從攝影機位置到被跟拍車手（及周圍安全半徑）的 3D 視線段，是否與擠出建物多邊形相交。
 * - `rayIntersectsBuilding`：精確 3D 射線段 vs 擠出多邊形（水平多邊形區間 × 垂直 [baseY, topY] 區間）。
 * - `buildingOcclusionFactor`：依視線段到建物外框與屋頂的最小餘裕回傳 [0, 1] 遮擋係數：
 *   - 真正擋住視線（含車手身體安全半徑）時回傳 1（完全隱藏／壓低不擋車手）；
 *   - 在外圍過渡帶（margin → margin + fadeBand）平滑從 1 降到 0，避免進出場景時突兀閃現。
 */
import type { WorldBuilding } from '../map3d/world.js';

export type Vec3 = readonly [number, number, number];

export interface BuildingBounds3D {
  building: WorldBuilding;
  baseY: number;
  topY: number;
}

/** 車手周圍保留的水平與垂直視線淨空（公尺）：確保整台手繪車手與緊鄰路面不被前景建物遮住，且不誤傷路旁未擋視線的民宅 */
export const OCCLUSION_CLEAR_RADIUS_M = 5.5;
export const OCCLUSION_CLEAR_TOP_M = 2.5;
/** 過渡帶寬度（公尺）：離開淨空帶這麼多公尺後建物恢復完整高度 */
export const OCCLUSION_FADE_BAND_M = 8;
export const OCCLUSION_VERT_FADE_M = 6;

/** 2D 點是否在簡單多邊形內（射線奇偶法）；ring 為 [x0, z0, x1, z1, ...] */
export function pointInPolygonXZ(x: number, z: number, ring: ArrayLike<number>): boolean {
  const n = ring.length >> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!;
    const zi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const zj = ring[j * 2 + 1]!;
    const intersects = (zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 2D 線段 AB 與線段 CD 相交參數 t ∈ [0, 1]（在 AB 上）；不相交回 null */
function segmentIntersectParam2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): number | null {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = cx - ax;
  const qpz = cz - az;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
    return Math.max(0, Math.min(1, t));
  }
  return null;
}

/** 2D 點 P 到線段 AB 的最短距離平方 */
export function distSqPointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-12) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + dx * t;
  const cz = az + dz * t;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

/** 2D 線段 AB 與線段 CD 的最短距離 */
export function distSegmentToSegment2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): number {
  if (segmentIntersectParam2D(ax, az, bx, bz, cx, cz, dx, dz) !== null) return 0;
  const d2 = Math.min(
    distSqPointToSegment2D(ax, az, cx, cz, dx, dz),
    distSqPointToSegment2D(bx, bz, cx, cz, dx, dz),
    distSqPointToSegment2D(cx, cz, ax, az, bx, bz),
    distSqPointToSegment2D(dx, dz, ax, az, bx, bz),
  );
  return Math.sqrt(d2);
}

/**
 * 計算 3D 射線段 P(t) = cam + t*(subj - cam)（t ∈ [0, 1]）與 2D 多邊形 ring 在 XZ 平面上的重疊參數區間 [tEnter, tExit] 集合。
 * 回傳排序後的進出點；若完全不重疊回空陣列。
 */
function polygonOverlapIntervalsXZ(
  camX: number,
  camZ: number,
  subjX: number,
  subjZ: number,
  ring: ArrayLike<number>,
): Array<[number, number]> {
  const n = ring.length >> 1;
  if (n < 3) return [];
  const ts: number[] = [];
  if (pointInPolygonXZ(camX, camZ, ring)) ts.push(0);
  if (pointInPolygonXZ(subjX, subjZ, ring)) ts.push(1);
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n;
    const hit = segmentIntersectParam2D(
      camX,
      camZ,
      subjX,
      subjZ,
      ring[i * 2]!,
      ring[i * 2 + 1]!,
      ring[k * 2]!,
      ring[k * 2 + 1]!,
    );
    if (hit !== null) ts.push(hit);
  }
  if (ts.length < 2) return [];
  ts.sort((a, b) => a - b);
  const intervals: Array<[number, number]> = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const a = ts[i]!;
    const b = ts[i + 1]!;
    if (b - a < 1e-6) continue;
    const mid = (a + b) * 0.5;
    if (pointInPolygonXZ(camX + (subjX - camX) * mid, camZ + (subjZ - camZ) * mid, ring)) {
      intervals.push([a, b]);
    }
  }
  return intervals;
}

/**
 * 精確 3D 射線段（cam → subj）是否貫穿擠出建物（多邊形 ring × 高度 [baseY, topY]）。
 * 若建物剛好就在車手背後（t >= 0.999）或攝影機後方不算遮擋。
 */
export function rayIntersectsBuilding(
  cam: Vec3,
  subj: Vec3,
  b: BuildingBounds3D,
): boolean {
  const { ring, minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ } = b.building;
  const minX = Math.min(cam[0], subj[0]);
  const maxX = Math.max(cam[0], subj[0]);
  const minZ = Math.min(cam[2], subj[2]);
  const maxZ = Math.max(cam[2], subj[2]);
  if (bMaxX < minX || bMinX > maxX || bMaxZ < minZ || bMinZ > maxZ) return false;
  if (Math.min(cam[1], subj[1]) > b.topY || Math.max(cam[1], subj[1]) < b.baseY) return false;

  const intervals = polygonOverlapIntervalsXZ(cam[0], cam[2], subj[0], subj[2], ring);
  if (intervals.length === 0) return false;

  const dy = subj[1] - cam[1];
  for (const [t0, t1] of intervals) {
    if (t0 >= 0.999) continue;
    const y0 = cam[1] + dy * t0;
    const y1 = cam[1] + dy * t1;
    const segMinY = Math.min(y0, y1);
    const segMaxY = Math.max(y0, y1);
    if (segMaxY >= b.baseY && segMinY <= b.topY) return true;
  }
  return false;
}

/**
 * 計算單一建物對「鏡頭 → 車手」視線的平滑遮擋係數 ∈ [0, 1]：
 * - 1.0：建物直接擋住車手（或落在車手視線半徑 clearRadiusM、垂直 clearTopM 內）；
 * - 0..1：落在外圍 fadeBandM 過渡帶內，隨距離平滑過渡，避免建築進出鏡頭視線時突兀彈跳；
 * - 0.0：完全未遮擋。
 */
export function buildingOcclusionFactor(
  cam: Vec3,
  subj: Vec3,
  b: BuildingBounds3D,
  opts?: {
    clearRadiusM?: number;
    clearTopM?: number;
    fadeBandM?: number;
    vertFadeM?: number;
  },
): number {
  const clearR = opts?.clearRadiusM ?? OCCLUSION_CLEAR_RADIUS_M;
  const clearTop = opts?.clearTopM ?? OCCLUSION_CLEAR_TOP_M;
  const fadeBand = opts?.fadeBandM ?? OCCLUSION_FADE_BAND_M;
  const vertFade = opts?.vertFadeM ?? OCCLUSION_VERT_FADE_M;
  const maxR = clearR + fadeBand;
  const { ring, minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ } = b.building;

  // 1. 快速 AABB 預篩（含最大半徑與過渡帶）
  const segMinX = Math.min(cam[0], subj[0]) - maxR;
  const segMaxX = Math.max(cam[0], subj[0]) + maxR;
  const segMinZ = Math.min(cam[2], subj[2]) - maxR;
  const segMaxZ = Math.max(cam[2], subj[2]) + maxR;
  if (bMaxX < segMinX || bMinX > segMaxX || bMaxZ < segMinZ || bMinZ > segMaxZ) {
    return 0;
  }

  // 2. 計算水平面 [cam → subj] 到多邊形的最短距離，並只取實際在視線走廊內的射線高度
  const dx = subj[0] - cam[0];
  const dz = subj[2] - cam[2];
  const horizLenSq = dx * dx + dz * dz;
  if (horizLenSq < 1e-6) return 0;

  const overlaps = polygonOverlapIntervalsXZ(cam[0], cam[2], subj[0], subj[2], ring);
  let horizDist = Infinity;
  let rayLowYAtBuilding = Infinity;

  if (overlaps.length > 0) {
    horizDist = 0;
    for (const [t0, t1] of overlaps) {
      if (t0 >= 0.999) continue;
      const y0 = cam[1] + (subj[1] - cam[1]) * t0;
      const y1 = cam[1] + (subj[1] - cam[1]) * t1;
      rayLowYAtBuilding = Math.min(rayLowYAtBuilding, y0, y1);
    }
    if (!Number.isFinite(rayLowYAtBuilding)) return 0;
  } else {
    const n = ring.length >> 1;
    let bestT = 0;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const x0 = ring[i * 2]!;
      const z0 = ring[i * 2 + 1]!;
      const x1 = ring[k * 2]!;
      const z1 = ring[k * 2 + 1]!;
      const d = distSegmentToSegment2D(cam[0], cam[2], subj[0], subj[2], x0, z0, x1, z1);
      if (d < horizDist) {
        horizDist = d;
        // 以邊上最靠近射線的那端估計參數 t（限制在嚴格介於鏡頭與車手之間）
        const t0 = Math.max(0, Math.min(1, ((x0 - cam[0]) * dx + (z0 - cam[2]) * dz) / horizLenSq));
        const t1 = Math.max(0, Math.min(1, ((x1 - cam[0]) * dx + (z1 - cam[2]) * dz) / horizLenSq));
        const d0 = distSqPointToSegment2D(x0, z0, cam[0], cam[2], subj[0], subj[2]);
        const d1 = distSqPointToSegment2D(x1, z1, cam[0], cam[2], subj[0], subj[2]);
        bestT = d0 <= d1 ? t0 : t1;
      }
    }
    if (horizDist >= maxR) return 0;
    // 若建物最接近點已超出車手位置（停在車手身旁或前方，並未擋在鏡頭前），不誤藏路邊民宅
    if (bestT >= 0.995) return 0;
    rayLowYAtBuilding = cam[1] + (subj[1] - cam[1]) * bestT;
  }

  // 3. 垂直高度判定：屋頂是否高到靠近或超過視線
  const vertClearance = rayLowYAtBuilding - b.topY;
  const maxVert = clearTop + vertFade;
  if (vertClearance >= maxVert) return 0;

  if (b.baseY > Math.max(cam[1], subj[1]) + maxVert) return 0;

  const smoothstep01 = (x: number) => {
    const c = Math.max(0, Math.min(1, x));
    return c * c * (3 - 2 * c);
  };
  const hFactor = horizDist <= clearR ? 1 : 1 - smoothstep01((horizDist - clearR) / Math.max(1e-6, fadeBand));
  const vFactor =
    vertClearance <= clearTop ? 1 : 1 - smoothstep01((vertClearance - clearTop) / Math.max(1e-6, vertFade));
  return hFactor * vFactor;
}

/** 計算建物在 carvedAt 地形上的 [baseY, topY]（與 buildBuildingsMesh 完全一致） */
export function computeBuildingBounds3D(
  building: WorldBuilding,
  heightAt: (x: number, z: number) => number,
): BuildingBounds3D {
  const n = building.ring.length >> 1;
  let minGround = Infinity;
  let maxGround = -Infinity;
  for (let i = 0; i < n; i++) {
    const y = heightAt(building.ring[i * 2]!, building.ring[i * 2 + 1]!);
    if (y < minGround) minGround = y;
    if (y > maxGround) maxGround = y;
  }
  if (!Number.isFinite(minGround)) {
    minGround = 0;
    maxGround = 0;
  }
  return {
    building,
    baseY: minGround - 1,
    topY: maxGround + building.heightM,
  };
}

/** 素材的旋轉矩形與 OSM 外框可能彼此包含，或僅有邊相交。 */
export function footprintsOverlap(a: WorldBuilding, b: WorldBuilding): boolean {
  if (a.maxX < b.minX || a.minX > b.maxX || a.maxZ < b.minZ || a.minZ > b.maxZ) return false;
  const p = a.ring;
  const q = b.ring;
  if (pointInPolygonXZ(p[0]!, p[1]!, q) || pointInPolygonXZ(q[0]!, q[1]!, p)) return true;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    for (let k = 0, l = q.length - 2; k < q.length; l = k, k += 2) {
      if (segmentIntersectParam2D(
        p[j]!, p[j + 1]!, p[i]!, p[i + 1]!, q[l]!, q[l + 1]!, q[k]!, q[k + 1]!,
      ) !== null) return true;
    }
  }
  return false;
}
