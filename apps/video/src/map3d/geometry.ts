/**
 * 3D 地圖版的幾何資料產生（純函式，回傳 typed array，不依賴 React 或 WebGL；three 只用 ShapeUtils 做多邊形三角化）。
 * - 地形：每塊 8 m 一格，高度取自與路線共用的同一個高度函式，相鄰塊的邊界高度一致（沒有接縫）。
 * - 建物：多邊形擠出，牆與屋頂；牆底沉到該建物範圍最低的地形下方，屋頂在最高地形之上 heightM。
 * - 路線與軌跡：沿路線貼地（clampToGround）的帶狀幾何，寬度在著色器依鏡頭距離縮放。
 */
import * as THREE from 'three';
import { sampleTerrainHeight } from '../toon/routeMath.js';
import type { ToonTerrainGrid } from '../toon/types.js';
import { MAP3D_TILE_MESH_SEGMENTS, MAP3D_TILE_SIZE_M } from './constants.js';
import type { WorldBuilding } from './world.js';

export interface HeightSource {
  near: ToonTerrainGrid;
  mid: ToonTerrainGrid | null;
  far: ToonTerrainGrid | null;
}

const BLEND_BAND_M = 250;

const inBounds = (g: ToonTerrainGrid, x: number, z: number) => x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ;
const edgeDist = (g: ToonTerrainGrid, x: number, z: number) => Math.min(x - g.minX, g.maxX - x, z - g.minZ, g.maxZ - z);
const smooth = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

/**
 * 地形高度函式：路線周邊用 near，往外交給 mid 再交給 far。交界處在 BLEND_BAND_M 內平滑過渡，不會有懸崖。
 * 路線、建物、貼圖與地形網格都用這一個函式，所以路線永遠貼著同一個地面。
 */
export function makeHeightAt(src: HeightSource): (x: number, z: number) => number {
  return (x, z) => {
    const outer = (): number => {
      if (src.mid && inBounds(src.mid, x, z)) {
        const hm = sampleTerrainHeight(src.mid, x, z);
        if (src.far) {
          const w = smooth(edgeDist(src.mid, x, z) / BLEND_BAND_M);
          return sampleTerrainHeight(src.far, x, z) * (1 - w) + hm * w;
        }
        return hm;
      }
      return src.far ? sampleTerrainHeight(src.far, x, z) : 0;
    };
    if (inBounds(src.near, x, z)) {
      const hn = sampleTerrainHeight(src.near, x, z);
      const e = edgeDist(src.near, x, z);
      if (e >= BLEND_BAND_M) return hn;
      const w = smooth(e / BLEND_BAND_M);
      return outer() * (1 - w) + hn * w;
    }
    return outer();
  };
}

// ───────────────────────── 地形網格 ─────────────────────────

export interface TerrainTileMesh {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

export function buildTerrainTileMesh(
  ix: number,
  iz: number,
  heightAt: (x: number, z: number) => number,
  segments = MAP3D_TILE_MESH_SEGMENTS,
  tileSize = MAP3D_TILE_SIZE_M,
): TerrainTileMesh {
  const n = segments + 1;
  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const uvs = new Float32Array(n * n * 2);
  const x0 = ix * tileSize;
  const z0 = iz * tileSize;
  const step = tileSize / segments;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = x0 + i * step;
      const z = z0 + j * step;
      const k = j * n + i;
      positions[k * 3] = x;
      positions[k * 3 + 1] = heightAt(x, z);
      positions[k * 3 + 2] = z;
      // 法向量：中央差分（取網格外一格，邊界處與相鄰塊一致）
      const hl = heightAt(x - step, z);
      const hr = heightAt(x + step, z);
      const hu = heightAt(x, z - step);
      const hd = heightAt(x, z + step);
      const nx = hl - hr;
      const ny = 2 * step;
      const nz = hu - hd;
      const len = Math.hypot(nx, ny, nz) || 1;
      normals[k * 3] = nx / len;
      normals[k * 3 + 1] = ny / len;
      normals[k * 3 + 2] = nz / len;
      uvs[k * 2] = i / segments;
      uvs[k * 2 + 1] = j / segments;
    }
  }
  const indices = new Uint32Array(segments * segments * 6);
  let w = 0;
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      // 由上往下看（+Y）逆時針為正面
      indices[w++] = a;
      indices[w++] = c;
      indices[w++] = b;
      indices[w++] = b;
      indices[w++] = c;
      indices[w++] = d;
    }
  }
  return { positions, normals, uvs, indices };
}

// ───────────────────────── 建物 ─────────────────────────

export interface BuildingMeshData {
  positions: Float32Array;
  normals: Float32Array;
  /** 基底色（白天） */
  colors: Float32Array;
  /** 1 = 牆、0 = 屋頂 */
  wall: Float32Array;
  /** 牆面沿邊累計長度（公尺），窗格用 */
  uCoord: Float32Array;
  /** 離牆底的高度（公尺），窗格用 */
  hCoord: Float32Array;
  /** 每棟固定的 0..1 亂數，窗光與色調變化用 */
  seeds: Float32Array;
  vertexCount: number;
}

const WALL_PALETTE: ReadonlyArray<[number, number, number]> = [
  [0.91, 0.89, 0.85],
  [0.86, 0.84, 0.79],
  [0.9, 0.86, 0.8],
  [0.83, 0.86, 0.9],
  [0.94, 0.92, 0.88],
  [0.88, 0.82, 0.76],
];

function hash01(n: number): number {
  let h = Math.imul(n + 1, 0x9e3779b1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 多邊形面積（x-z 平面，有號） */
function signedArea(ring: Float32Array): number {
  let a = 0;
  const n = ring.length / 2;
  for (let i = 0, k = n - 1; i < n; k = i++) a += ring[k * 2]! * ring[i * 2 + 1]! - ring[i * 2]! * ring[k * 2 + 1]!;
  return a / 2;
}

/** 建物 → 三角形（不共用頂點）。heightScale 讓夜景或預覽可以整體縮放高度，預設 1（照實際高度） */
export function buildBuildingsMesh(
  buildings: readonly WorldBuilding[],
  heightAt: (x: number, z: number) => number,
  heightScale = 1,
  visitWall?: (firstVertex: number, x0: number, z0: number, x1: number, z1: number, nx: number, nz: number) => void,
  visitBuilding?: (building: WorldBuilding, startVertex: number, vertexCount: number, baseY: number, topY: number) => void,
): BuildingMeshData {
  // 先估頂點數，一次配好
  let verts = 0;
  for (const b of buildings) {
    const n = b.ring.length / 2;
    verts += n * 6 + Math.max(0, n - 2) * 3;
  }
  const positions = new Float32Array(verts * 3);
  const normals = new Float32Array(verts * 3);
  const colors = new Float32Array(verts * 3);
  const wall = new Float32Array(verts);
  const uCoord = new Float32Array(verts);
  const hCoord = new Float32Array(verts);
  const seeds = new Float32Array(verts);
  let v = 0;

  const push = (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    col: readonly [number, number, number],
    isWall: number,
    u: number,
    h: number,
    seed: number,
  ) => {
    positions[v * 3] = x;
    positions[v * 3 + 1] = y;
    positions[v * 3 + 2] = z;
    normals[v * 3] = nx;
    normals[v * 3 + 1] = ny;
    normals[v * 3 + 2] = nz;
    colors[v * 3] = col[0];
    colors[v * 3 + 1] = col[1];
    colors[v * 3 + 2] = col[2];
    wall[v] = isWall;
    uCoord[v] = u;
    hCoord[v] = h;
    seeds[v] = seed;
    v++;
  };

  for (const b of buildings) {
    const n = b.ring.length / 2;
    if (n < 3) continue;
    const startVertex = v;
    const seed = hash01(b.id * 7 + 3);
    const palette = WALL_PALETTE[Math.floor(hash01(b.id * 13 + 1) * WALL_PALETTE.length)]!;
    const tall = Math.min(1, b.heightM / 60);
    const wallColor: [number, number, number] = [
      palette[0] * (1 - tall * 0.12),
      palette[1] * (1 - tall * 0.06),
      palette[2] * (1 + tall * 0.04 > 1 ? 1 : 1 + tall * 0.04),
    ];
    const roofColor: [number, number, number] = [wallColor[0] * 0.78, wallColor[1] * 0.78, wallColor[2] * 0.8];

    let minGround = Infinity;
    let maxGround = -Infinity;
    for (let i = 0; i < n; i++) {
      const y = heightAt(b.ring[i * 2]!, b.ring[i * 2 + 1]!);
      if (y < minGround) minGround = y;
      if (y > maxGround) maxGround = y;
    }
    const baseY = minGround - 1;
    const topY = maxGround + b.heightM * heightScale;
    const height = topY - baseY;

    // 外牆法向量朝外：環是逆時針（面積為正）時，邊 (dx,dz) 的外側是 (dz,-dx)
    const ccw = signedArea(b.ring) > 0 ? 1 : -1;
    let u = 0;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const x0 = b.ring[i * 2]!;
      const z0 = b.ring[i * 2 + 1]!;
      const x1 = b.ring[k * 2]!;
      const z1 = b.ring[k * 2 + 1]!;
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (dz / len) * ccw;
      const nz = (-dx / len) * ccw;
      const u1 = u + len;
      visitWall?.(v, x0, z0, x1, z1, nx, nz);
      // 兩個三角形（雙面渲染，不依賴繞序）
      push(x0, baseY, z0, nx, 0, nz, wallColor, 1, u, 0, seed);
      push(x1, baseY, z1, nx, 0, nz, wallColor, 1, u1, 0, seed);
      push(x1, topY, z1, nx, 0, nz, wallColor, 1, u1, height, seed);
      push(x0, baseY, z0, nx, 0, nz, wallColor, 1, u, 0, seed);
      push(x1, topY, z1, nx, 0, nz, wallColor, 1, u1, height, seed);
      push(x0, topY, z0, nx, 0, nz, wallColor, 1, u, height, seed);
      u = u1;
    }

    // 屋頂：earcut 三角化（x-z 平面）
    const contour: THREE.Vector2[] = [];
    for (let i = 0; i < n; i++) contour.push(new THREE.Vector2(b.ring[i * 2]!, b.ring[i * 2 + 1]!));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const f of faces) {
      for (const idx of f) push(b.ring[idx * 2]!, topY, b.ring[idx * 2 + 1]!, 0, 1, 0, roofColor, 0, 0, height, seed);
    }
    visitBuilding?.(b, startVertex, v - startVertex, baseY, topY);
  }
  return {
    positions: positions.subarray(0, v * 3),
    normals: normals.subarray(0, v * 3),
    colors: colors.subarray(0, v * 3),
    wall: wall.subarray(0, v),
    uCoord: uCoord.subarray(0, v),
    hCoord: hCoord.subarray(0, v),
    seeds: seeds.subarray(0, v),
    vertexCount: v,
  };
}

// ───────────────────────── 路線與軌跡帶 ─────────────────────────

export interface RouteRibbonData {
  /** 帶中心線（已貼地、含抬高） */
  centers: Float32Array;
  /** 每個頂點往左右展開的水平單位向量（x, z） */
  perps: Float32Array;
  /** +1 / -1：左右 */
  sides: Float32Array;
  /** 路線里程（公尺） */
  dists: Float32Array;
  indices: Uint32Array;
  pointCount: number;
}

/** 沿密集路線點（x,z,distM）產生貼地的帶狀幾何。寬度在著色器：center + perp × side × halfWidth */
export function buildRouteRibbon(
  pts: ReadonlyArray<{ x: number; z: number; distM: number }>,
  heightAt: (x: number, z: number) => number,
  liftM: number,
): RouteRibbonData {
  const n = pts.length;
  const centers = new Float32Array(n * 2 * 3);
  const perps = new Float32Array(n * 2 * 2);
  const sides = new Float32Array(n * 2);
  const dists = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(n - 1, i + 1)]!;
    let dx = b.x - a.x;
    let dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const px = -dz;
    const pz = dx;
    const p = pts[i]!;
    const y = heightAt(p.x, p.z) + liftM;
    for (let s = 0; s < 2; s++) {
      const k = i * 2 + s;
      centers[k * 3] = p.x;
      centers[k * 3 + 1] = y;
      centers[k * 3 + 2] = p.z;
      perps[k * 2] = px;
      perps[k * 2 + 1] = pz;
      sides[k] = s === 0 ? -1 : 1;
      dists[k] = p.distM;
    }
  }
  const indices = new Uint32Array(Math.max(0, n - 1) * 6);
  let w = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = (i + 1) * 2;
    const d = (i + 1) * 2 + 1;
    indices[w++] = a;
    indices[w++] = c;
    indices[w++] = b;
    indices[w++] = b;
    indices[w++] = c;
    indices[w++] = d;
  }
  return { centers, perps, sides, dists, indices, pointCount: n };
}
