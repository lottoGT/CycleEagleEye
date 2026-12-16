/**
 * 地圖圖層（RecapMapLayer，經緯度）→ 局部公尺座標的分塊索引、分類格與種樹（純函式，確定性，沒有 Math.random）。
 *
 * 局部座標與手繪版相同：+X 東、+Y 上、-Z 北（見 painted/sceneAdapter.ts）。每塊 MAP3D_TILE_SIZE_M 見方，
 * 鏡頭附近的幾塊才建貼圖與網格。種樹用分類格（每格 4 m）判斷：只種在森林、公園、草地與住宅區，
 * 避開道路、建物、水面；固定種子，同一塊每次都長一樣。
 */
import type { RecapMapAreaKind, RecapMapLayer, RecapMapRoadKind } from '@cgel/shared';
import { createRng } from '../toon/prng.js';
import {
  MAP3D_CLASS_GRID,
  MAP3D_LEGACY_GROUND_CORRIDOR_M,
  MAP3D_TILE_SIZE_M,
  MAP3D_TREE_MAX_PER_TILE,
  MAP3D_TREE_PROBABILITY,
  MAP3D_TREE_SPACING_M,
} from './constants.js';

export interface LocalFrame {
  originLat: number;
  originLng: number;
  metersPerDegLat: number;
  metersPerDegLng: number;
}

export function latLngToLocal(frame: LocalFrame, lat: number, lng: number): { x: number; z: number } {
  return { x: (lng - frame.originLng) * frame.metersPerDegLng, z: -(lat - frame.originLat) * frame.metersPerDegLat };
}

export interface Bbox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface WorldBuilding extends Bbox {
  id: number;
  /** x0, z0, x1, z1, …（封閉外環，首尾不重複） */
  ring: Float32Array;
  heightM: number;
  heightSource: 'tag' | 'levels' | 'default';
  cx: number;
  cz: number;
}
export interface WorldArea extends Bbox {
  kind: RecapMapAreaKind;
  ring: Float32Array;
  /** 洞（島），與 ring 同格式 */
  holes: Float32Array[];
}
export interface WorldRoad extends Bbox {
  kind: RecapMapRoadKind;
  /** x0, z0, x1, z1, … */
  pts: Float32Array;
  widthM: number;
}

/** 道路寬度（公尺），畫貼圖與種樹避讓共用 */
export const ROAD_WIDTH_M: Record<RecapMapRoadKind, number> = {
  motorway: 15,
  trunk: 13,
  primary: 11,
  secondary: 9,
  tertiary: 7.5,
  residential: 6,
  cycleway: 3.2,
  path: 2.2,
};

export interface TileRefs {
  ix: number;
  iz: number;
  buildings: number[];
  areas: number[];
  roads: number[];
}

export interface MapWorldIndex {
  frame: LocalFrame;
  tileSize: number;
  buildings: WorldBuilding[];
  areas: WorldArea[];
  roads: WorldRoad[];
  tiles: Map<string, TileRefs>;
  /** 地面（區域、道路、水域、樹）資料實際涵蓋的路線兩側寬度（公尺）；舊快取沒有 corridorM，視為 400 */
  groundCorridorM: number;
}

export const tileId = (ix: number, iz: number) => `${ix},${iz}`;

export function tileOf(x: number, z: number, tileSize = MAP3D_TILE_SIZE_M): { ix: number; iz: number } {
  return { ix: Math.floor(x / tileSize), iz: Math.floor(z / tileSize) };
}

function bboxOfFlat(pts: Float32Array, pad = 0): Bbox {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i]!;
    const z = pts[i + 1]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
}

function toFlat(frame: LocalFrame, pts: ReadonlyArray<readonly [number, number]>): Float32Array {
  const out = new Float32Array(pts.length * 2);
  for (let i = 0; i < pts.length; i++) {
    const p = latLngToLocal(frame, pts[i]![0], pts[i]![1]);
    out[i * 2] = p.x;
    out[i * 2 + 1] = p.z;
  }
  return out;
}

export function buildMapWorldIndex(layer: RecapMapLayer, frame: LocalFrame, tileSize = MAP3D_TILE_SIZE_M): MapWorldIndex {
  const tiles = new Map<string, TileRefs>();
  const refs = (ix: number, iz: number): TileRefs => {
    const id = tileId(ix, iz);
    let t = tiles.get(id);
    if (!t) tiles.set(id, (t = { ix, iz, buildings: [], areas: [], roads: [] }));
    return t;
  };
  const eachTile = (b: Bbox, fn: (t: TileRefs) => void) => {
    const x0 = Math.floor(b.minX / tileSize);
    const x1 = Math.floor(b.maxX / tileSize);
    const z0 = Math.floor(b.minZ / tileSize);
    const z1 = Math.floor(b.maxZ / tileSize);
    // 超大區域（例如整片森林）也只登記到範圍內有限的格子（上限避免病態資料吃光記憶體）
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 40_000) return;
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) fn(refs(ix, iz));
  };

  const buildings: WorldBuilding[] = layer.buildings.map((b, id) => {
    const ring = toFlat(frame, b.ring);
    const bb = bboxOfFlat(ring);
    return { id, ring, ...bb, heightM: b.heightM, heightSource: b.heightSource, cx: (bb.minX + bb.maxX) / 2, cz: (bb.minZ + bb.maxZ) / 2 };
  });
  buildings.forEach((b, i) => {
    const t = tileOf(b.cx, b.cz, tileSize);
    refs(t.ix, t.iz).buildings.push(i);
  });

  const areas: WorldArea[] = layer.areas.map((a) => {
    const ring = toFlat(frame, a.ring);
    const holes = (a.holes ?? []).map((h) => toFlat(frame, h));
    return { kind: a.kind, ring, holes, ...bboxOfFlat(ring) };
  });
  areas.forEach((a, i) => eachTile(a, (t) => t.areas.push(i)));

  const roads: WorldRoad[] = layer.roads.map((r) => {
    const pts = toFlat(frame, r.points);
    const widthM = ROAD_WIDTH_M[r.kind];
    return { kind: r.kind, pts, widthM, ...bboxOfFlat(pts, widthM) };
  });
  roads.forEach((r, i) => eachTile(r, (t) => t.roads.push(i)));

  return { frame, tileSize, buildings, areas, roads, tiles, groundCorridorM: layer.corridorM?.ground ?? MAP3D_LEGACY_GROUND_CORRIDOR_M };
}

// ───────────────────────── 分類格 ─────────────────────────

export const TILE_CLASS = {
  ground: 0,
  farmland: 1,
  grass: 2,
  park: 3,
  forest: 4,
  residential: 5,
  industrial: 6,
  water: 7,
  road: 8,
  building: 9,
} as const;
export type TileClass = (typeof TILE_CLASS)[keyof typeof TILE_CLASS];

const AREA_CLASS: Record<RecapMapAreaKind, TileClass> = {
  farmland: TILE_CLASS.farmland,
  grass: TILE_CLASS.grass,
  park: TILE_CLASS.park,
  forest: TILE_CLASS.forest,
  residential: TILE_CLASS.residential,
  industrial: TILE_CLASS.industrial,
  water: TILE_CLASS.water,
};

/** 區域的繪製順序（後面蓋前面）：水面蓋過其他土地利用，道路與建物再蓋過水面（橋、水上建物） */
export const AREA_DRAW_ORDER: readonly RecapMapAreaKind[] = [
  'residential',
  'industrial',
  'farmland',
  'grass',
  'park',
  'forest',
  'water',
];

/** 把多邊形填進分類格（掃描線，格子中心點在多邊形內就算）；holes 是洞（偶奇規則自然挖空） */
export function rasterizePolygon(
  grid: Uint8Array,
  n: number,
  originX: number,
  originZ: number,
  cell: number,
  ring: Float32Array,
  cls: number,
  holes: readonly Float32Array[] = [],
): void {
  const count = ring.length / 2;
  if (count < 3) return;
  const bb = bboxOfFlat(ring);
  const j0 = Math.max(0, Math.floor((bb.minZ - originZ) / cell));
  const j1 = Math.min(n - 1, Math.floor((bb.maxZ - originZ) / cell));
  const xs: number[] = [];
  const crossingsOf = (r: Float32Array, z: number, out: number[]) => {
    const c = r.length / 2;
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
    crossingsOf(ring, z, xs);
    for (const h of holes) crossingsOf(h, z, xs);
    xs.sort((a, b) => a - b);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const c0 = Math.max(0, Math.ceil((xs[s]! - originX) / cell - 0.5));
      const c1 = Math.min(n - 1, Math.floor((xs[s + 1]! - originX) / cell - 0.5));
      for (let c = c0; c <= c1; c++) grid[j * n + c] = cls;
    }
  }
}

/** 把一段有寬度的線段填進分類格 */
export function rasterizeSegment(
  grid: Uint8Array,
  n: number,
  originX: number,
  originZ: number,
  cell: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  halfWidth: number,
  cls: number,
): void {
  const minX = Math.min(ax, bx) - halfWidth;
  const maxX = Math.max(ax, bx) + halfWidth;
  const minZ = Math.min(az, bz) - halfWidth;
  const maxZ = Math.max(az, bz) + halfWidth;
  const c0 = Math.max(0, Math.floor((minX - originX) / cell));
  const c1 = Math.min(n - 1, Math.floor((maxX - originX) / cell));
  const j0 = Math.max(0, Math.floor((minZ - originZ) / cell));
  const j1 = Math.min(n - 1, Math.floor((maxZ - originZ) / cell));
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const hw2 = halfWidth * halfWidth;
  for (let j = j0; j <= j1; j++) {
    const z = originZ + (j + 0.5) * cell;
    for (let c = c0; c <= c1; c++) {
      const x = originX + (c + 0.5) * cell;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
      const px = ax + dx * t - x;
      const pz = az + dz * t - z;
      if (px * px + pz * pz <= hw2) grid[j * n + c] = cls;
    }
  }
}

/** 一塊的分類格（n×n，列優先，row 0 在北邊＝較小的 z） */
export function buildTileClassGrid(index: MapWorldIndex, ix: number, iz: number, n = MAP3D_CLASS_GRID): Uint8Array {
  const grid = new Uint8Array(n * n);
  const refs = index.tiles.get(tileId(ix, iz));
  if (!refs) return grid;
  const size = index.tileSize;
  const originX = ix * size;
  const originZ = iz * size;
  const cell = size / n;

  for (const kind of AREA_DRAW_ORDER) {
    for (const ai of refs.areas) {
      const a = index.areas[ai]!;
      if (a.kind === kind) rasterizePolygon(grid, n, originX, originZ, cell, a.ring, AREA_CLASS[kind], a.holes);
    }
  }
  for (const ri of refs.roads) {
    const r = index.roads[ri]!;
    const hw = Math.max(r.widthM / 2, cell * 0.6);
    for (let i = 0; i + 3 < r.pts.length; i += 2) {
      rasterizeSegment(grid, n, originX, originZ, cell, r.pts[i]!, r.pts[i + 1]!, r.pts[i + 2]!, r.pts[i + 3]!, hw, TILE_CLASS.road);
    }
  }
  // 蓋到邊界的建物也要避讓：除了本塊登記的，再掃相鄰塊的建物（包含邊緣超出的）
  const seen = new Set<number>();
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      const nb = index.tiles.get(tileId(ix + di, iz + dj));
      if (!nb) continue;
      for (const bi of nb.buildings) {
        if (seen.has(bi)) continue;
        seen.add(bi);
        const b = index.buildings[bi]!;
        if (b.maxX < originX || b.minX > originX + size || b.maxZ < originZ || b.minZ > originZ + size) continue;
        rasterizePolygon(grid, n, originX, originZ, cell, b.ring, TILE_CLASS.building);
        const c = Math.floor((b.cx - originX) / cell);
        const j = Math.floor((b.cz - originZ) / cell);
        if (c >= 0 && c < n && j >= 0 && j < n) grid[j * n + c] = TILE_CLASS.building;
      }
    }
  }
  return grid;
}

// ───────────────────────── 種樹 ─────────────────────────

export interface TreeInstance {
  x: number;
  z: number;
  /** 0.5–1.6 的大小倍率 */
  scale: number;
  /** 0..1 的色調偏移（深淺不同的綠） */
  tint: number;
  /** 0 針葉樹（錐形）、1 闊葉樹（圓形） */
  kind: 0 | 1;
}

export function tileSeed(ix: number, iz: number): number {
  return (Math.imul(ix, 73_856_093) ^ Math.imul(iz, 19_349_663) ^ 20_261_129) >>> 0;
}

const TREE_PROB: Partial<Record<number, number>> = {
  [TILE_CLASS.forest]: MAP3D_TREE_PROBABILITY.forest,
  [TILE_CLASS.park]: MAP3D_TREE_PROBABILITY.park,
  [TILE_CLASS.grass]: MAP3D_TREE_PROBABILITY.grass,
  [TILE_CLASS.residential]: MAP3D_TREE_PROBABILITY.residential,
};

/**
 * 在一塊的綠地範圍撒樹。固定種子、固定走訪順序（抖動格點），所以每一格畫面都一樣。
 * 所有候選點都會消耗相同次數的亂數，與分類格內容無關，這樣圖層小改動也只影響改動處的樹。
 */
export function generateTileTrees(
  index: MapWorldIndex,
  ix: number,
  iz: number,
  opts: { spacingM?: number; maxTrees?: number } = {},
): TreeInstance[] {
  const spacing = opts.spacingM ?? MAP3D_TREE_SPACING_M;
  const maxTrees = opts.maxTrees ?? MAP3D_TREE_MAX_PER_TILE;
  const refs = index.tiles.get(tileId(ix, iz));
  if (!refs) return [];
  const grid = buildTileClassGrid(index, ix, iz);
  const n = MAP3D_CLASS_GRID;
  const size = index.tileSize;
  const cell = size / n;
  const originX = ix * size;
  const originZ = iz * size;
  const rng = createRng(tileSeed(ix, iz));
  const steps = Math.floor(size / spacing);
  const out: TreeInstance[] = [];
  for (let gj = 0; gj < steps; gj++) {
    for (let gi = 0; gi < steps; gi++) {
      const jx = rng();
      const jz = rng();
      const pr = rng();
      const sc = rng();
      const tn = rng();
      const kd = rng();
      const x = originX + (gi + 0.1 + jx * 0.8) * spacing;
      const z = originZ + (gj + 0.1 + jz * 0.8) * spacing;
      const c = Math.min(n - 1, Math.floor((x - originX) / cell));
      const j = Math.min(n - 1, Math.floor((z - originZ) / cell));
      const cls = grid[j * n + c]!;
      const p = TREE_PROB[cls];
      if (p === undefined || pr >= p) continue;
      const scale = cls === TILE_CLASS.forest ? 0.85 + sc * 0.75 : cls === TILE_CLASS.park ? 0.7 + sc * 0.5 : 0.5 + sc * 0.4;
      out.push({ x, z, scale, tint: tn, kind: kd < (cls === TILE_CLASS.forest ? 0.7 : 0.35) ? 0 : 1 });
      if (out.length >= maxTrees) return out;
    }
  }
  return out;
}

export interface TileCoord {
  ix: number;
  iz: number;
}

/** 鏡頭位置（公尺）周圍 radiusM 內的圖塊座標（不論有沒有地圖資料，地形都要畫），近的在前 */
export function tilesAround(x: number, z: number, radiusM: number, tileSize = MAP3D_TILE_SIZE_M): TileCoord[] {
  const out: Array<{ t: TileCoord; d: number }> = [];
  const x0 = Math.floor((x - radiusM) / tileSize);
  const x1 = Math.floor((x + radiusM) / tileSize);
  const z0 = Math.floor((z - radiusM) / tileSize);
  const z1 = Math.floor((z + radiusM) / tileSize);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iz = z0; iz <= z1; iz++) {
      // 圖塊最近點到鏡頭位置的距離
      const dx = Math.max(Math.abs(x - (ix + 0.5) * tileSize) - tileSize / 2, 0);
      const dz = Math.max(Math.abs(z - (iz + 0.5) * tileSize) - tileSize / 2, 0);
      const d = Math.hypot(dx, dz);
      if (d <= radiusM) out.push({ t: { ix, iz }, d });
    }
  }
  return out.sort((a, b) => a.d - b.d || a.t.ix - b.t.ix || a.t.iz - b.t.iz).map((e) => e.t);
}
