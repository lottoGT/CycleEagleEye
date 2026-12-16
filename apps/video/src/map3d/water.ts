/**
 * 3D 地圖版水面資料場與著色器邏輯（純函式與確定性 GLSL，無外部貼圖、無 Math.random）。
 *
 * - 每個有水域的圖塊建立一張輕量 RGBA 資料貼圖（256×256，2 m/格，外擴 32 m 邊界消去圖塊接縫）：
 *   R = 離岸距離（0..WATER_SHORE_MAX_M → 0..255，用來畫淺水帶與岸邊細白邊）
 *   G/B = 水流單位向量（河流依水域長邊主軸流動，並依地形高低決定下游方向；湖泊／近圓池塘用統一微風方向）
 *   A = 水域多邊形遮罩
 * - 著色器以多層交叉程序式雜訊計算解析波浪法線（依 fwidth 自動 LOD 淡出高頻，消除摩爾紋與閃爍），
 *   加上菲涅耳天空反光、岸邊淺水與細白浪、以及白天／黃昏／夜晚各自的水色與太陽／月光／星光高光。
 */
import * as THREE from 'three';
import { tileId, type MapWorldIndex, type WorldArea } from './world.js';

/** 每塊水面資料貼圖解析度（512 m ÷ 128 = 4 m/格，單張僅 64 KB 且搭配雙線性濾波對離岸漸層與流向足夠平滑） */
export const WATER_FIELD_GRID = 128;
/** 計算離岸距離時向四周多算的格數（8 格 = 32 m，大於 WATER_SHORE_MAX_M，跨塊零接縫） */
export const WATER_FIELD_MARGIN = 8;
/** 離岸距離編碼上限（公尺）：超過此距離視為深水（R = 255） */
export const WATER_SHORE_MAX_M = 28;
/** 沒有明顯長邊的水域（湖泊、池塘、魚塭、海面）的統一微風流向（單位向量，偏西南） */
export const WATER_DEFAULT_FLOW: readonly [number, number] = (() => {
  const x = -0.64;
  const z = 0.7684;
  const l = Math.hypot(x, z);
  return [x / l, z / l] as const;
})();
/** 水域長寬比門檻：低於 LO 用統一方向、高於 HI 完全依長邊主軸流，之間平滑過渡 */
export const WATER_ELONGATION_LO = 1.45;
export const WATER_ELONGATION_HI = 2.3;
/** 沿主軸兩端地形高差大於此值（公尺）時，依高往低流決定下游符號 */
export const WATER_FLOW_ELE_DIFF_M = 0.35;

/** 日夜水色與反射色盤（sRGB 0..1，直接內嵌進 GLSL，並供測試驗證亮度與色調規格） */
export const WATER_PALETTE = {
  day: {
    shallow: [0.25, 0.66, 0.66] as readonly [number, number, number],
    mid: [0.11, 0.45, 0.56] as readonly [number, number, number],
    deep: [0.07, 0.34, 0.48] as readonly [number, number, number],
    foam: [0.88, 0.96, 0.96] as readonly [number, number, number],
    skyLow: [0.78, 0.90, 0.98] as readonly [number, number, number],
    skyHigh: [0.28, 0.56, 0.90] as readonly [number, number, number],
    spec: [1.0, 0.98, 0.92] as readonly [number, number, number],
  },
  dusk: {
    shallow: [0.30, 0.40, 0.44] as readonly [number, number, number],
    mid: [0.17, 0.25, 0.36] as readonly [number, number, number],
    deep: [0.11, 0.17, 0.28] as readonly [number, number, number],
    foam: [0.96, 0.77, 0.60] as readonly [number, number, number],
    skyLow: [1.0, 0.62, 0.34] as readonly [number, number, number],
    skyHigh: [0.46, 0.33, 0.54] as readonly [number, number, number],
    spec: [1.0, 0.72, 0.36] as readonly [number, number, number],
  },
  night: {
    shallow: [0.096, 0.130, 0.262] as readonly [number, number, number],
    mid: [0.074, 0.102, 0.228] as readonly [number, number, number],
    deep: [0.056, 0.078, 0.186] as readonly [number, number, number],
    foam: [0.175, 0.212, 0.350] as readonly [number, number, number],
    skyLow: [0.155, 0.182, 0.350] as readonly [number, number, number],
    skyHigh: [0.052, 0.066, 0.172] as readonly [number, number, number],
    moonSpec: [0.72, 0.82, 1.0] as readonly [number, number, number],
    starSpec: [0.46, 0.56, 0.86] as readonly [number, number, number],
  },
} as const;

export interface WaterFlow {
  dirX: number;
  dirZ: number;
  elongation: number;
  /** true 表示有顯著長邊並已納入主軸流向 */
  directed: boolean;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * 由水域多邊形外環推算流向（邊長加權 2D PCA 主軸）：
 * - 長條狀河道／運河（長寬比 > WATER_ELONGATION_LO）沿長邊流；若提供 heightAt 且兩端高差明顯，由高往低流，否則依固定象限統一符號避免相鄰段對撞。
 * - 近圓形湖泊／方形魚塭平滑回落到統一微風流向 WATER_DEFAULT_FLOW。
 */
export function computeWaterFlow(ring: Float32Array, heightAt?: (x: number, z: number) => number): WaterFlow {
  const n = Math.floor(ring.length / 2);
  if (n < 3) {
    return { dirX: WATER_DEFAULT_FLOW[0], dirZ: WATER_DEFAULT_FLOW[1], elongation: 1, directed: false };
  }

  let sumW = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, k = n - 1; i < n; k = i++) {
    const x0 = ring[k * 2]!;
    const z0 = ring[k * 2 + 1]!;
    const x1 = ring[i * 2]!;
    const z1 = ring[i * 2 + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len <= 1e-6) continue;
    sumW += len;
    cx += (x0 + x1) * 0.5 * len;
    cz += (z0 + z1) * 0.5 * len;
  }
  if (sumW <= 1e-6) {
    return { dirX: WATER_DEFAULT_FLOW[0], dirZ: WATER_DEFAULT_FLOW[1], elongation: 1, directed: false };
  }
  cx /= sumW;
  cz /= sumW;

  let cxx = 0;
  let czz = 0;
  let cxz = 0;
  for (let i = 0, k = n - 1; i < n; k = i++) {
    const x0 = ring[k * 2]!;
    const z0 = ring[k * 2 + 1]!;
    const x1 = ring[i * 2]!;
    const z1 = ring[i * 2 + 1]!;
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len <= 1e-6) continue;
    const ax = x0 - cx;
    const az = z0 - cz;
    const bx = x1 - cx;
    const bz = z1 - cz;
    // 線段精確二階矩（與頂點細分密度無關）
    cxx += ((ax * ax + ax * bx + bx * bx) / 3) * len;
    czz += ((az * az + az * bz + bz * bz) / 3) * len;
    cxz += ((2 * ax * az + ax * bz + bx * az + 2 * bx * bz) / 6) * len;
  }
  cxx /= sumW;
  czz /= sumW;
  cxz /= sumW;

  const tr = cxx + czz;
  const diff = cxx - czz;
  const disc = Math.hypot(diff, 2 * cxz);
  const lambda1 = Math.max(0, 0.5 * (tr + disc));
  const lambda2 = Math.max(0, 0.5 * (tr - disc));
  const elongation = lambda2 > 1e-6 ? Math.sqrt(lambda1 / lambda2) : lambda1 > 1e-6 ? 10 : 1;

  const blend = smoothstep(WATER_ELONGATION_LO, WATER_ELONGATION_HI, elongation);
  if (blend <= 1e-4) {
    return { dirX: WATER_DEFAULT_FLOW[0], dirZ: WATER_DEFAULT_FLOW[1], elongation, directed: false };
  }

  const angle = 0.5 * Math.atan2(2 * cxz, diff);
  let ex = Math.cos(angle);
  let ez = Math.sin(angle);

  // 決定主軸正負號：優先高往低流，地形平坦則對齊預設下游象限
  let flipped = false;
  if (heightAt) {
    let minProj = Infinity;
    let maxProj = -Infinity;
    let minX = cx;
    let minZ = cz;
    let maxX = cx;
    let maxZ = cz;
    for (let i = 0; i < n; i++) {
      const px = ring[i * 2]!;
      const pz = ring[i * 2 + 1]!;
      const proj = (px - cx) * ex + (pz - cz) * ez;
      if (proj < minProj) {
        minProj = proj;
        minX = px;
        minZ = pz;
      }
      if (proj > maxProj) {
        maxProj = proj;
        maxX = px;
        maxZ = pz;
      }
    }
    const hMin = heightAt(minX, minZ);
    const hMax = heightAt(maxX, maxZ);
    if (Math.abs(hMin - hMax) > WATER_FLOW_ELE_DIFF_M) {
      // 正方向為 min → max；若 max 較高，則反轉成 max → min（高往低流）
      if (hMax > hMin) {
        ex = -ex;
        ez = -ez;
      }
      flipped = true;
    }
  }
  if (!flipped) {
    const dotDef = ex * WATER_DEFAULT_FLOW[0] + ez * WATER_DEFAULT_FLOW[1];
    if (dotDef < -1e-6 || (Math.abs(dotDef) <= 1e-6 && ex + ez < 0)) {
      ex = -ex;
      ez = -ez;
    }
  }

  const bx = WATER_DEFAULT_FLOW[0] * (1 - blend) + ex * blend;
  const bz = WATER_DEFAULT_FLOW[1] * (1 - blend) + ez * blend;
  const bl = Math.hypot(bx, bz);
  if (bl <= 1e-6) {
    return { dirX: ex, dirZ: ez, elongation, directed: true };
  }
  return { dirX: bx / bl, dirZ: bz / bl, elongation, directed: true };
}

export function encodeFlowByte(v: number): number {
  const c = Math.max(-1, Math.min(1, v));
  return Math.max(0, Math.min(255, Math.round(c * 127 + 128)));
}

export function decodeFlowByte(b: number): number {
  return (b - 128) / 127;
}

/** 檢查某塊 tile 本身是否登記了任何水域多邊形 */
export function tileHasWater(index: MapWorldIndex, ix: number, iz: number): boolean {
  const refs = index.tiles.get(tileId(ix, iz));
  if (!refs) return false;
  for (const ai of refs.areas) {
    if (index.areas[ai]!.kind === 'water') return true;
  }
  return false;
}

/**
 * 檢查某塊有地圖資料的 tile 是否同時具有低海拔（靠近海平面）與道路／建物，
 * 這類沿海低地圖塊也需要建水面資料場，才能把街廓空地從自動海面排除（避免 DEM 負海拔把市區塗成海）。
 */
export function tileNeedsWaterField(
  index: MapWorldIndex,
  ix: number,
  iz: number,
  heightAt?: (x: number, z: number) => number,
  originEleM = 0,
): boolean {
  if (tileHasWater(index, ix, iz)) return true;
  if (!heightAt) return false;
  const refs = index.tiles.get(tileId(ix, iz));
  if (!refs || (refs.roads.length === 0 && refs.buildings.length === 0)) return false;
  const size = index.tileSize;
  const x0 = ix * size;
  const z0 = iz * size;
  // 採樣 5×5 格點，只要任一點落在自動海面高度（≤ 0.85 m）內就需要保護市區街廓
  for (let j = 0; j <= 4; j++) {
    for (let i = 0; i <= 4; i++) {
      if (heightAt(x0 + (size * i) / 4, z0 + (size * j) / 4) + originEleM <= 0.85) return true;
    }
  }
  return false;
}

/** 禁止自動海面覆蓋道路／建物周邊的保護半徑（公尺）：排除沿海低地市區街廓空地，但不影響開闊海面與 OSM 港灣水域 */
export const WATER_URBAN_SEA_GUARD_M = 36;

const flowCache = new WeakMap<MapWorldIndex, Map<number, { fx: number; fz: number }>>();

function getCachedFlowBytes(index: MapWorldIndex, ai: number, area: WorldArea, heightAt?: (x: number, z: number) => number): { fx: number; fz: number } {
  let byArea = flowCache.get(index);
  if (!byArea) {
    byArea = new Map();
    flowCache.set(index, byArea);
  }
  let entry = byArea.get(ai);
  if (!entry) {
    const flow = computeWaterFlow(area.ring, heightAt);
    entry = { fx: encodeFlowByte(flow.dirX), fz: encodeFlowByte(flow.dirZ) };
    byArea.set(ai, entry);
  }
  return entry;
}

/** 把水域多邊形（含洞）光柵化進帶 margin 的遮罩與流向格 */
function rasterizeWaterPolygon(
  mask: Uint8Array,
  flowX: Uint8Array,
  flowZ: Uint8Array,
  w: number,
  originX: number,
  originZ: number,
  cell: number,
  area: WorldArea,
  fxByte: number,
  fzByte: number,
): void {
  const count = Math.floor(area.ring.length / 2);
  if (count < 3) return;
  const j0 = Math.max(0, Math.floor((area.minZ - originZ) / cell));
  const j1 = Math.min(w - 1, Math.floor((area.maxZ - originZ) / cell));
  if (j0 > j1) return;

  const xs: number[] = [];
  const crossingsOf = (r: Float32Array, z: number, out: number[]) => {
    const c = Math.floor(r.length / 2);
    for (let i = 0, k = c - 1; i < c; k = i++) {
      const x0 = r[k * 2]!;
      const z0 = r[k * 2 + 1]!;
      const x1 = r[i * 2]!;
      const z1 = r[i * 2 + 1]!;
      if (z0 > z !== z1 > z) out.push(x0 + ((z - z0) / (z1 - z0)) * (x1 - x0));
    }
  };
  for (let j = j0; j <= j1; j++) {
    const z = originZ + (j + 0.5) * cell;
    xs.length = 0;
    crossingsOf(area.ring, z, xs);
    for (const h of area.holes) crossingsOf(h, z, xs);
    xs.sort((a, b) => a - b);
    const row = j * w;
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const c0 = Math.max(0, Math.ceil((xs[s]! - originX) / cell - 0.5));
      const c1 = Math.min(w - 1, Math.floor((xs[s + 1]! - originX) / cell - 0.5));
      for (let c = c0; c <= c1; c++) {
        const idx = row + c;
        mask[idx] = 1;
        flowX[idx] = fxByte;
        flowZ[idx] = fzByte;
      }
    }
  }
}

export interface WaterFieldOptions {
  grid?: number;
  margin?: number;
  shoreMaxM?: number;
  /** 原點海拔（公尺），用來判斷此圖塊是否觸及海平面；只有近海圖塊才需計算市區保護罩 */
  originEleM?: number;
}

function tileTouchesSeaLevel(
  ix: number,
  iz: number,
  tileSize: number,
  heightAt?: (x: number, z: number) => number,
  originEleM = 0,
): boolean {
  if (!heightAt) return false;
  const x0 = ix * tileSize;
  const z0 = iz * tileSize;
  for (let j = 0; j <= 4; j++) {
    for (let i = 0; i <= 4; i++) {
      if (heightAt(x0 + (tileSize * i) / 4, z0 + (tileSize * j) / 4) + originEleM <= 0.85) return true;
    }
  }
  return false;
}

/** 重用暫存緩衝區，避免重建圖塊時反覆配置短命 TypedArray 推高峰值記憶體 */
interface WaterFieldScratch {
  w: number;
  mask: Uint8Array;
  flowX: Uint8Array;
  flowZ: Uint8Array;
  dist: Float32Array;
  filledA: Uint8Array;
  filledB: Uint8Array;
  fxB: Uint8Array;
  fzB: Uint8Array;
  guardGrid: number;
  urbanGuard: Uint8Array;
}
let scratch: WaterFieldScratch | null = null;

function getScratch(w: number, guardGrid: number): WaterFieldScratch {
  if (scratch && scratch.w === w && scratch.guardGrid === guardGrid) return scratch;
  const n = w * w;
  scratch = {
    w,
    mask: new Uint8Array(n),
    flowX: new Uint8Array(n),
    flowZ: new Uint8Array(n),
    dist: new Float32Array(n),
    filledA: new Uint8Array(n),
    filledB: new Uint8Array(n),
    fxB: new Uint8Array(n),
    fzB: new Uint8Array(n),
    guardGrid,
    urbanGuard: new Uint8Array(guardGrid * guardGrid),
  };
  return scratch;
}

/**
 * 計算單塊圖塊的水面資料場（RGBA，grid × grid，列優先、row 0 在北邊）。
 * 同時掃描相鄰 8 塊的水域並外擴 margin，讓跨圖塊的大河與湖泊離岸距離與流向完全連續無接縫。
 */
export function buildTileWaterField(
  index: MapWorldIndex,
  ix: number,
  iz: number,
  heightAt?: (x: number, z: number) => number,
  opts: WaterFieldOptions = {},
): Uint8Array {
  const grid = opts.grid ?? WATER_FIELD_GRID;
  const margin = opts.margin ?? WATER_FIELD_MARGIN;
  const shoreMaxM = opts.shoreMaxM ?? WATER_SHORE_MAX_M;
  const size = index.tileSize;
  const cell = size / grid;
  const w = grid + margin * 2;
  const originX = ix * size - margin * cell;
  const originZ = iz * size - margin * cell;
  const maxX = originX + w * cell;
  const maxZ = originZ + w * cell;

  const defFx = encodeFlowByte(WATER_DEFAULT_FLOW[0]);
  const defFz = encodeFlowByte(WATER_DEFAULT_FLOW[1]);
  const guardGrid = Math.min(grid, 64);
  const sc = getScratch(w, guardGrid);
  const { mask, flowX, flowZ, dist, urbanGuard } = sc;
  mask.fill(0);
  flowX.fill(defFx);
  flowZ.fill(defFz);
  urbanGuard.fill(0);

  // 收集九宮格內所有碰得到擴展範圍的不重複水域多邊形
  const seen = new Set<number>();
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const refs = index.tiles.get(tileId(ix + di, iz + dj));
      if (!refs) continue;
      for (const ai of refs.areas) {
        if (seen.has(ai)) continue;
        seen.add(ai);
        const area = index.areas[ai]!;
        if (area.kind !== 'water') continue;
        if (area.maxX < originX || area.minX > maxX || area.maxZ < originZ || area.minZ > maxZ) continue;
        const f = getCachedFlowBytes(index, ai, area, heightAt);
        rasterizeWaterPolygon(mask, flowX, flowZ, w, originX, originZ, cell, area, f.fx, f.fz);
      }
    }
  }

  // 2-pass Chamfer 距離變換：水格距離最近陸地格的格數（不把擴展陣列外緣當陸地，避免大湖中央假岸邊）
  const INF = 1e6;
  const SQRT2 = Math.SQRT2;
  for (let i = 0; i < w * w; i++) dist[i] = mask[i] ? INF : 0;

  for (let j = 0; j < w; j++) {
    const row = j * w;
    for (let i = 0; i < w; i++) {
      let d = dist[row + i]!;
      if (d === 0) continue;
      if (i > 0) d = Math.min(d, dist[row + i - 1]! + 1);
      if (j > 0) {
        const prev = row - w;
        d = Math.min(d, dist[prev + i]! + 1);
        if (i > 0) d = Math.min(d, dist[prev + i - 1]! + SQRT2);
        if (i + 1 < w) d = Math.min(d, dist[prev + i + 1]! + SQRT2);
      }
      dist[row + i] = d;
    }
  }
  for (let j = w - 1; j >= 0; j--) {
    const row = j * w;
    for (let i = w - 1; i >= 0; i--) {
      let d = dist[row + i]!;
      if (d === 0) continue;
      if (i + 1 < w) d = Math.min(d, dist[row + i + 1]! + 1);
      if (j + 1 < w) {
        const next = row + w;
        d = Math.min(d, dist[next + i]! + 1);
        if (i > 0) d = Math.min(d, dist[next + i - 1]! + SQRT2);
        if (i + 1 < w) d = Math.min(d, dist[next + i + 1]! + SQRT2);
      }
      dist[row + i] = d;
    }
  }

  // 將水域流向往岸外擴展 2 格，避免 GPU 雙線性取樣在岸邊把流向與預設方向混濁（重用 scratch 不額外配置）
  let filled = sc.filledA;
  let nextFilled = sc.filledB;
  filled.set(mask);
  const { fxB, fzB } = sc;
  for (let pass = 0; pass < 2; pass++) {
    nextFilled.set(filled);
    fxB.set(flowX);
    fzB.set(flowZ);
    for (let j = 1; j < w - 1; j++) {
      const row = j * w;
      for (let i = 1; i < w - 1; i++) {
        const idx = row + i;
        if (filled[idx]) continue;
        const nb = filled[idx - 1]
          ? idx - 1
          : filled[idx + 1]
            ? idx + 1
            : filled[idx - w]
              ? idx - w
              : filled[idx + w]
                ? idx + w
                : -1;
        if (nb >= 0) {
          nextFilled[idx] = 1;
          fxB[idx] = flowX[nb]!;
          fzB[idx] = flowZ[nb]!;
        }
      }
    }
    const tmp = filled;
    filled = nextFilled;
    nextFilled = tmp;
    flowX.set(fxB);
    flowZ.set(fzB);
  }

  // 只有觸及海平面的圖塊才需計算「道路與建物禁止自動海面保護罩」（64×64 = 8 m/格，省 16× 運算；內陸圖塊直接跳過）
  const guardCell = size / guardGrid;
  if (tileTouchesSeaLevel(ix, iz, size, heightAt, opts.originEleM ?? 0)) {
    const tileOriginX = ix * size;
    const tileOriginZ = iz * size;
    const guardM = WATER_URBAN_SEA_GUARD_M;
    const markSegment = (ax: number, az: number, bx: number, bz: number, hw: number) => {
      const c0 = Math.max(0, Math.floor((Math.min(ax, bx) - hw - tileOriginX) / guardCell));
      const c1 = Math.min(guardGrid - 1, Math.floor((Math.max(ax, bx) + hw - tileOriginX) / guardCell));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - hw - tileOriginZ) / guardCell));
      const j1 = Math.min(guardGrid - 1, Math.floor((Math.max(az, bz) + hw - tileOriginZ) / guardCell));
      if (c0 > c1 || j0 > j1) return;
      const dx = bx - ax;
      const dz = bz - az;
      const len2 = dx * dx + dz * dz;
      const hw2 = hw * hw;
      for (let j = j0; j <= j1; j++) {
        const z = tileOriginZ + (j + 0.5) * guardCell;
        const row = j * guardGrid;
        for (let c = c0; c <= c1; c++) {
          if (urbanGuard[row + c]) continue;
          const x = tileOriginX + (c + 0.5) * guardCell;
          const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
          const px = ax + dx * t - x;
          const pz = az + dz * t - z;
          if (px * px + pz * pz <= hw2) urbanGuard[row + c] = 1;
        }
      }
    };
    const seenRoads = new Set<number>();
    const seenBlds = new Set<number>();
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const refs = index.tiles.get(tileId(ix + di, iz + dj));
        if (!refs) continue;
        for (const ri of refs.roads) {
          if (seenRoads.has(ri)) continue;
          seenRoads.add(ri);
          const r = index.roads[ri]!;
          if (r.maxX + guardM < tileOriginX || r.minX - guardM > tileOriginX + size || r.maxZ + guardM < tileOriginZ || r.minZ - guardM > tileOriginZ + size) continue;
          const hw = r.widthM * 0.5 + guardM;
          for (let k = 0; k + 3 < r.pts.length; k += 2) {
            markSegment(r.pts[k]!, r.pts[k + 1]!, r.pts[k + 2]!, r.pts[k + 3]!, hw);
          }
        }
        for (const bi of refs.buildings) {
          if (seenBlds.has(bi)) continue;
          seenBlds.add(bi);
          const b = index.buildings[bi]!;
          if (b.maxX + guardM < tileOriginX || b.minX - guardM > tileOriginX + size || b.maxZ + guardM < tileOriginZ || b.minZ - guardM > tileOriginZ + size) continue;
          const c0 = Math.max(0, Math.floor((b.minX - guardM - tileOriginX) / guardCell));
          const c1 = Math.min(guardGrid - 1, Math.floor((b.maxX + guardM - tileOriginX) / guardCell));
          const j0 = Math.max(0, Math.floor((b.minZ - guardM - tileOriginZ) / guardCell));
          const j1 = Math.min(guardGrid - 1, Math.floor((b.maxZ + guardM - tileOriginZ) / guardCell));
          for (let j = j0; j <= j1; j++) {
            const row = j * guardGrid;
            for (let c = c0; c <= c1; c++) urbanGuard[row + c] = 1;
          }
        }
      }
    }
  }

  // 裁切中央 grid × grid 輸出 RGBA（A = 允許自動海面：陸地市區道路建物旁為 0，其餘為 255）
  const out = new Uint8Array(grid * grid * 4);
  for (let j = 0; j < grid; j++) {
    const srcRow = (j + margin) * w + margin;
    const dstRow = j * grid;
    const gjRow = Math.min(guardGrid - 1, Math.floor((j * guardGrid) / grid)) * guardGrid;
    for (let i = 0; i < grid; i++) {
      const si = srcRow + i;
      const gi = dstRow + i;
      const o = gi * 4;
      const dm = mask[si] ? Math.min(shoreMaxM, dist[si]! * cell) : 0;
      const guardIdx = gjRow + Math.min(guardGrid - 1, Math.floor((i * guardGrid) / grid));
      out[o] = Math.max(0, Math.min(255, Math.round((dm / shoreMaxM) * 255)));
      out[o + 1] = flowX[si]!;
      out[o + 2] = flowZ[si]!;
      out[o + 3] = urbanGuard[guardIdx] ? 0 : 255;
    }
  }
  return out;
}

/** 包裝成 three.js DataTexture（線性濾波、不開 mipmap 省記憶體、flipY=false 與地面貼圖對齊） */
export function createWaterDataTexture(rgba: Uint8Array, size = WATER_FIELD_GRID): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 沒有 OSM 水域且無海平面保護需求的圖塊共用的 1×1 空資料貼圖（A=255 允許海面、帶預設流向） */
export function createEmptyWaterTexture(): THREE.DataTexture {
  const data = new Uint8Array([0, encodeFlowByte(WATER_DEFAULT_FLOW[0]), encodeFlowByte(WATER_DEFAULT_FLOW[1]), 255]);
  return createWaterDataTexture(data, 1);
}

// ───────────────────────── 水面著色器片段（GLSL） ─────────────────────────

const v3 = (c: readonly [number, number, number]) => `vec3(${c[0].toFixed(4)}, ${c[1].toFixed(4)}, ${c[2].toFixed(4)})`;

/**
 * 嵌入於地面著色器（materials.ts）的水面計算片段。
 * 依賴 COMMON_FRAG 的 uniforms（uTime, uLightDir, uFogColor, uWDay, uWDusk, uWNight, uMoonLight）與 hash21。
 */
export const WATER_FRAG_GLSL = /* glsl */ `
const float WATER_SHORE_MAX_M = ${WATER_SHORE_MAX_M.toFixed(1)};
const vec2 WATER_DEF_FLOW = vec2(${WATER_DEFAULT_FLOW[0].toFixed(5)}, ${WATER_DEFAULT_FLOW[1].toFixed(5)});

// Quintic C2 平滑雜訊與解析導數：回傳 vec3(value, d/dx, d/dy)，完全確定性
vec3 waterNoiseD(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;
  float val = a + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}

// 三層交叉移動波紋（沿 flow 方向緩慢流動，依螢幕像素寬度 pxM 自動淡出高頻避免摩爾紋與閃爍）
vec3 waterWaveNormal(vec2 wp, vec2 flow, float shoreT, float pxM, out float crest) {
  vec2 fdir = length(flow) > 0.05 ? normalize(flow) : WATER_DEF_FLOW;
  vec2 perp = vec2(-fdir.y, fdir.x);
  vec2 fp = vec2(dot(wp, fdir), dot(wp, perp));

  // 層 1：大尺度緩湧主波（波長 ~24 m，高空仍清晰無摩爾紋）
  float lod1 = 1.0 - smoothstep(7.0, 24.0, pxM);
  vec2 q1 = fp * vec2(0.044, 0.068) - vec2(uTime * 0.16, uTime * 0.025);
  vec3 n1 = waterNoiseD(q1);

  // 層 2：交叉中波（偏轉 ~28°，波長 ~10 m）
  float lod2 = 1.0 - smoothstep(2.8, 10.0, pxM);
  mat2 rot1 = mat2(0.8829, -0.4695, 0.4695, 0.8829);
  vec2 q2 = (rot1 * fp) * vec2(0.098, 0.128) - vec2(uTime * 0.24, -uTime * 0.08);
  vec3 n2 = waterNoiseD(q2);

  // 層 3：近景細波紋（偏轉 ~-33°，波長 ~4.5 m）
  float lod3 = 1.0 - smoothstep(1.0, 3.8, pxM);
  mat2 rot2 = mat2(0.8387, 0.5446, -0.5446, 0.8387);
  vec2 q3 = (rot2 * fp) * vec2(0.215, 0.255) - vec2(uTime * 0.34, uTime * 0.12);
  vec3 n3 = waterNoiseD(q3);

  // 導數轉回流向座標系（不用 transpose，保持 GLSL ES 1.00 相容）
  mat2 rot1Inv = mat2(0.8829, 0.4695, -0.4695, 0.8829);
  mat2 rot2Inv = mat2(0.8387, -0.5446, 0.5446, 0.8387);
  vec2 g1 = n1.yz * vec2(0.044, 0.068);
  vec2 g2 = rot1Inv * (n2.yz * vec2(0.098, 0.128));
  vec2 g3 = rot2Inv * (n3.yz * vec2(0.215, 0.255));

  vec2 grad = g1 * (5.2 * lod1) + g2 * (3.2 * lod2) + g3 * (1.7 * lod3);
  crest = clamp(0.5 + (n1.x - 0.5) * 0.55 * lod1 + (n2.x - 0.5) * 0.32 * lod2 + (n3.x - 0.5) * 0.18 * lod3, 0.0, 1.0);

  vec2 wg = fdir * grad.x + perp * grad.y;
  float amp = mix(0.25, 0.42, smoothstep(0.0, 0.45, shoreT));
  return normalize(vec3(-wg.x * amp, 1.0, -wg.y * amp));
}

// 計算單一水面像素的最終顯示色（含深淺色帶、岸邊細白邊、菲涅耳天空反光、日／夕／月星高光）
vec3 shadeWaterSurface(vec3 worldPos, vec3 viewDir, vec2 flowDir, float shoreM, float foamStrength, float pxM) {
  float shoreT = clamp(shoreM / WATER_SHORE_MAX_M, 0.0, 1.0);
  float crest = 0.5;
  vec3 wn = waterWaveNormal(worldPos.xz, flowDir, shoreT, pxM, crest);
  // sun.ts 的 uWDusk 最高值為 0.5（太陽 0° 時），轉成 0..1 方便黃昏暖反光充分顯色
  float duskGlow = clamp(uWDusk * 2.0, 0.0, 1.0);

  // 深淺水體漸層（白天藍綠、黃昏暮藍帶暖、夜晚沉暗深靛藍）
  float midT = smoothstep(0.8, 9.5, shoreM);
  float deepT = smoothstep(8.0, 26.0, shoreM);
  vec3 dayBody = mix(mix(${v3(WATER_PALETTE.day.shallow)}, ${v3(WATER_PALETTE.day.mid)}, midT), ${v3(WATER_PALETTE.day.deep)}, deepT);
  vec3 duskBody = mix(mix(${v3(WATER_PALETTE.dusk.shallow)}, ${v3(WATER_PALETTE.dusk.mid)}, midT), ${v3(WATER_PALETTE.dusk.deep)}, deepT);
  vec3 nightBody = mix(mix(${v3(WATER_PALETTE.night.shallow)}, ${v3(WATER_PALETTE.night.mid)}, midT), ${v3(WATER_PALETTE.night.deep)}, deepT);
  vec3 body = dayBody * uWDay + duskBody * uWDusk + nightBody * uWNight;

  // 波面微明暗層次（白天溫和自然、夜晚稍提高對比讓高空夜海也看得出波紋起伏）
  body *= mix(mix(0.94, 1.08, crest), mix(0.84, 1.24, crest), uWNight);

  // 岸邊柔和細白邊／泡沫（加低頻雜訊讓邊緣自然起伏，不生硬；夜晚極微弱不搶亮）
  float foamNoise = waterNoiseD(worldPos.xz * 0.11 + vec2(uTime * 0.07, -uTime * 0.05)).x;
  float shoreLine = (1.0 - smoothstep(0.5, 2.1 + foamNoise * 1.4, shoreM)) * foamStrength;
  float shoreAa = 1.0 - smoothstep(3.5, 11.0, pxM);
  float foamAmt = shoreLine * shoreAa * (0.54 * uWDay + 0.44 * uWDusk + 0.22 * uWNight);
  vec3 foamCol = ${v3(WATER_PALETTE.day.foam)} * uWDay + ${v3(WATER_PALETTE.dusk.foam)} * uWDusk + ${v3(WATER_PALETTE.night.foam)} * uWNight;
  vec3 col = mix(body, foamCol, clamp(foamAmt, 0.0, 0.82));

  // 菲涅耳天空反光（低視角反射更多天空色；34° 俯角下畫面上方水面明顯映出天空）
  float cosV = clamp(dot(wn, viewDir), 0.0, 1.0);
  float fresnel = mix(0.06, 0.88, pow(1.0 - cosV, 2.7));
  vec3 refl = reflect(-viewDir, wn);
  float skyT = smoothstep(-0.02, 0.52, refl.y);
  vec3 daySky = mix(mix(uFogColor, ${v3(WATER_PALETTE.day.skyLow)}, 0.45), ${v3(WATER_PALETTE.day.skyHigh)}, skyT);
  vec3 duskSky = mix(${v3(WATER_PALETTE.dusk.skyLow)}, ${v3(WATER_PALETTE.dusk.skyHigh)}, skyT);
  vec3 nightSky = mix(${v3(WATER_PALETTE.night.skyLow)}, ${v3(WATER_PALETTE.night.skyHigh)}, skyT);
  // 黃昏時天空反光額外混入暮霞暖色，避免被 day/night 權重稀釋
  vec3 baseSky = daySky * uWDay + duskSky * uWDusk + nightSky * uWNight;
  vec3 skyCol = mix(baseSky, duskSky, duskGlow * 0.72);

  float reflWeight = fresnel * (0.84 * uWDay + 0.96 * uWDusk + 0.68 * uWNight) + duskGlow * 0.22 * (1.0 - cosV);
  col = mix(col, skyCol, clamp(reflWeight, 0.0, 0.92));

  // 鏡面高光：白天太陽、黃昏暖陽、夜晚月光＋微弱星光（依 pxM 抗閃爍）
  float aa = smoothstep(0.8, 8.0, pxM);
  vec3 L = normalize(uLightDir);
  vec3 H = normalize(L + viewDir);
  float ndh = max(dot(wn, H), 0.0);

  float daySpec = pow(ndh, mix(96.0, 30.0, aa)) * mix(0.46, 0.20, aa);
  float duskSpec = pow(ndh, mix(26.0, 11.0, aa)) * mix(0.82, 0.46, aa);
  float moonSpec = pow(ndh, mix(44.0, 15.0, aa)) * mix(0.36, 0.20, aa) * uMoonLight;
  // 無月光時也有細緻星光點綴在波峰，高空與近景都看得出夜水質感，且嚴格暗於陸地
  vec3 starH = normalize(vec3(0.0, 1.0, 0.0) + viewDir);
  float starGlint = pow(max(dot(wn, starH), 0.0), mix(30.0, 10.0, aa)) * smoothstep(0.42, 0.86, crest) * mix(0.28, 0.16, aa) * (0.72 + 0.28 * uMoonLight);

  vec3 spec =
    ${v3(WATER_PALETTE.day.spec)} * daySpec * uWDay +
    ${v3(WATER_PALETTE.dusk.spec)} * duskSpec * duskGlow +
    (${v3(WATER_PALETTE.night.moonSpec)} * moonSpec + ${v3(WATER_PALETTE.night.starSpec)} * starGlint) * uWNight;
  col += spec;

  // 純夜景安全夾限（只壓純夜段，不壓掉黃昏的暖霞反光）：確保夜水面絕不比陸地（luma ≈ 0.34）亮
  float nightClampK = smoothstep(0.55, 1.0, uWNight);
  if (nightClampK > 0.001) {
    float lum = lumaOf(col);
    float maxNightLum = mix(1.0, 0.26, nightClampK);
    if (lum > maxNightLum) col *= maxNightLum / lum;
  }

  return col;
}
`;
