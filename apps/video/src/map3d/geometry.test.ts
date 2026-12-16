import { describe, expect, it } from 'vitest';
import type { ToonTerrainGrid } from '../toon/types.js';
import { MAP3D_TILE_MESH_SEGMENTS, MAP3D_TILE_SIZE_M } from './constants.js';
import { buildBuildingsMesh, buildRouteRibbon, buildTerrainTileMesh, makeHeightAt } from './geometry.js';
import type { WorldBuilding } from './world.js';

/** 簡單斜面 + 起伏：h = 0.02x + 5 sin(z/90) */
const hill = (x: number, z: number) => 0.02 * x + 5 * Math.sin(z / 90);

function grid(minX: number, maxX: number, minZ: number, maxZ: number, cols: number, value: (x: number, z: number) => number): ToonTerrainGrid {
  const heights: number[] = [];
  for (let r = 0; r < cols; r++) {
    for (let c = 0; c < cols; c++) {
      heights.push(value(minX + ((maxX - minX) * c) / (cols - 1), minZ + ((maxZ - minZ) * r) / (cols - 1)));
    }
  }
  return { cols, rows: cols, minX, maxX, minZ, maxZ, heights };
}

function building(id: number, ring: number[], heightM: number): WorldBuilding {
  const f = new Float32Array(ring);
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < f.length; i += 2) {
    cx += f[i]!;
    cz += f[i + 1]!;
  }
  const n = f.length / 2;
  return { id, ring: f, heightM, heightSource: 'tag', minX: 0, maxX: 0, minZ: 0, maxZ: 0, cx: cx / n, cz: cz / n };
}

describe('高度函式', () => {
  it('近景範圍內取近景；往外交給中景、遠景，交界處沒有懸崖', () => {
    const near = grid(0, 2000, 0, 2000, 41, () => 100);
    const mid = grid(-3000, 5000, -3000, 5000, 41, () => 60);
    const far = grid(-20000, 20000, -20000, 20000, 41, () => 30);
    const h = makeHeightAt({ near, mid, far });
    expect(h(1000, 1000)).toBeCloseTo(100, 6);
    expect(h(-1000, 1000)).toBeCloseTo(60, 0);
    // 沿著 near 邊界走：相鄰兩點（5 m）的高度差遠小於整個落差 40 m
    let maxStep = 0;
    let prev = h(-100, 1000);
    for (let x = -95; x <= 400; x += 5) {
      const v = h(x, 1000);
      maxStep = Math.max(maxStep, Math.abs(v - prev));
      prev = v;
    }
    expect(maxStep).toBeLessThan(2);
    // 沒有中景與遠景時，不在近景範圍的地方高度為 0，不會丟錯
    expect(makeHeightAt({ near, mid: null, far: null })(-5000, 0)).toBe(0);
  });
});

describe('地形網格', () => {
  it('頂點數、索引、uv 正確；相鄰圖塊共用邊界高度與法向量（沒有接縫）', () => {
    const a = buildTerrainTileMesh(0, 0, hill);
    const b = buildTerrainTileMesh(1, 0, hill);
    const n = MAP3D_TILE_MESH_SEGMENTS + 1;
    expect(a.positions.length).toBe(n * n * 3);
    expect(a.indices.length).toBe(MAP3D_TILE_MESH_SEGMENTS ** 2 * 6);
    expect(Math.max(...a.indices)).toBe(n * n - 1);
    for (let j = 0; j < n; j++) {
      const east = (j * n + (n - 1)) * 3;
      const west = (j * n) * 3;
      expect(a.positions[east]).toBeCloseTo(MAP3D_TILE_SIZE_M, 3);
      expect(b.positions[west]).toBeCloseTo(MAP3D_TILE_SIZE_M, 3);
      expect(a.positions[east + 1]).toBeCloseTo(b.positions[west + 1]!, 5);
      expect(a.normals[east + 1]).toBeCloseTo(b.normals[west + 1]!, 5);
    }
    // 法向量朝上、單位長度
    for (let i = 0; i < a.normals.length; i += 3) {
      expect(a.normals[i + 1]).toBeGreaterThan(0);
      expect(Math.hypot(a.normals[i]!, a.normals[i + 1]!, a.normals[i + 2]!)).toBeCloseTo(1, 5);
    }
  });

  it('正面朝上：三角形法向量（由繞序算出）朝 +Y', () => {
    const m = buildTerrainTileMesh(0, 0, () => 0, 4);
    const p = m.positions;
    for (let t = 0; t < m.indices.length; t += 3) {
      const [i, j, k] = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
      const ux = p[j * 3]! - p[i * 3]!;
      const uz = p[j * 3 + 2]! - p[i * 3 + 2]!;
      const vx = p[k * 3]! - p[i * 3]!;
      const vz = p[k * 3 + 2]! - p[i * 3 + 2]!;
      expect(uz * vx - ux * vz).toBeGreaterThan(0); // cross.y = uz*vx - ux*vz
    }
  });
});

describe('建物擠出', () => {
  const square = (x: number, z: number, s: number, ccw = true) =>
    ccw ? [x, z, x + s, z, x + s, z + s, x, z + s] : [x, z, x, z + s, x + s, z + s, x + s, z];

  it('頂點數 = 每條邊 6 個 + 屋頂 (n-2) 個三角形；屋頂在平地上方 heightM、牆底在地面下方', () => {
    const mesh = buildBuildingsMesh([building(1, square(10, 10, 20), 15)], () => 100);
    expect(mesh.vertexCount).toBe(4 * 6 + 2 * 3);
    let maxY = -Infinity;
    let minY = Infinity;
    for (let i = 1; i < mesh.positions.length; i += 3) {
      maxY = Math.max(maxY, mesh.positions[i]!);
      minY = Math.min(minY, mesh.positions[i]!);
    }
    expect(maxY).toBeCloseTo(115, 5);
    expect(minY).toBeLessThan(100);
  });

  it('牆的法向量朝外（兩種繞序）；屋頂法向量朝上', () => {
    for (const ccw of [true, false]) {
      const mesh = buildBuildingsMesh([building(2, square(0, 0, 10, ccw), 9)], () => 0);
      const cx = 5;
      const cz = 5;
      for (let v = 0; v < mesh.vertexCount; v++) {
        if (mesh.wall[v] === 1) {
          const dx = mesh.positions[v * 3]! - cx;
          const dz = mesh.positions[v * 3 + 2]! - cz;
          expect(mesh.normals[v * 3]! * dx + mesh.normals[v * 3 + 2]! * dz).toBeGreaterThan(0);
          expect(mesh.normals[v * 3 + 1]).toBe(0);
        } else {
          expect(mesh.normals[v * 3 + 1]).toBe(1);
        }
      }
    }
  });

  it('坡地：牆底沉到範圍內最低的地面之下，屋頂高於最高地面 heightM', () => {
    const slope = (x: number) => x * 0.5;
    const mesh = buildBuildingsMesh([building(3, square(0, 0, 20), 10)], slope);
    let maxY = -Infinity;
    let minY = Infinity;
    for (let i = 1; i < mesh.positions.length; i += 3) {
      maxY = Math.max(maxY, mesh.positions[i]!);
      minY = Math.min(minY, mesh.positions[i]!);
    }
    expect(minY).toBeLessThan(slope(0));
    expect(maxY).toBeCloseTo(slope(20) + 10, 5);
  });

  it('同一棟顏色與亂數種子固定、不同棟不全相同；非凸多邊形也能三角化', () => {
    const l = [0, 0, 20, 0, 20, 20, 10, 20, 10, 10, 0, 10];
    const a = buildBuildingsMesh([building(7, l, 8)], () => 0);
    const b = buildBuildingsMesh([building(7, l, 8)], () => 0);
    expect(Array.from(a.colors)).toEqual(Array.from(b.colors));
    expect(a.vertexCount).toBe(6 * 6 + 4 * 3);
    const seeds = new Set(buildBuildingsMesh([1, 2, 3, 4, 5].map((i) => building(i, square(i * 30, 0, 10), 8)), () => 0).seeds);
    expect(seeds.size).toBeGreaterThan(1);
  });
});

describe('路線帶', () => {
  it('貼地：中心線高度 = 地形高度 + 抬高；索引有效；左右頂點成對', () => {
    const pts = Array.from({ length: 50 }, (_, i) => ({ x: i * 6, z: 20 * Math.sin(i / 8), distM: i * 6 }));
    const r = buildRouteRibbon(pts, hill, 0.9);
    expect(r.pointCount).toBe(50);
    for (let i = 0; i < 50; i++) {
      const y = r.centers[i * 2 * 3 + 1]!;
      expect(y).toBeCloseTo(hill(pts[i]!.x, pts[i]!.z) + 0.9, 4);
      expect(r.centers[(i * 2 + 1) * 3 + 1]).toBeCloseTo(y, 6);
      expect(r.sides[i * 2]).toBe(-1);
      expect(r.sides[i * 2 + 1]).toBe(1);
      expect(Math.hypot(r.perps[i * 4]!, r.perps[i * 4 + 1]!)).toBeCloseTo(1, 5);
    }
    expect(r.indices.length).toBe(49 * 6);
    expect(Math.max(...r.indices)).toBe(99);
  });
});
