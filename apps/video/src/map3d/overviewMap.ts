/**
 * 終點拉遠的大範圍底圖（T-30-05）。
 * 全程俯瞰時鏡頭在數千公尺到數百公里高，走廊外沒有分塊地面。這裡用 `scene.terrain.far`（路線外框＋18 km）烘一張底圖貼圖：
 *   地形陰影（地形高度算坡度，西北光源）＋ 海（海拔 ≤ 0）＋ 都市／水域（RecapMapLayer.overview）＋ 主要道路（國道、快速道路、省道）。
 * 貼圖存的是白天底色，著色器照白天／黃昏／夜景同一套 gradeColor 調色；陰影烘在亮度裡，夜景仍有層次。
 * 純計算的部分（外框、貼圖尺寸、地形上色、陰影、道路線寬、網格）不依賴 DOM，可單元測試；畫 2D 向量與建 three 貼圖才用 canvas。
 */
import type { RecapMapOverview } from '@cgel/shared';
import * as THREE from 'three';
import type { AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import { latLngToLocal, type LocalFrame } from './world.js';

export interface BaseMapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** 貼圖最長邊的像素上限（2048：4 M 像素，烘焙約 1–2 秒） */
export const BASE_MAP_MAX_PX = 2048;
/** 底圖貼圖像素下限的長邊（短路線也要有一定的解析度） */
export const BASE_MAP_MIN_PX = 1024;

/** 底圖涵蓋範圍：遠景地形格點的外框（沒有就取軌跡外框加 18 km），再把軌跡外框也包進去 */
export function baseMapBounds(adapted: Pick<AdaptedPaintedScene, 'farTerrain' | 'nearTerrain' | 'riders'>): BaseMapBounds {
  const g = adapted.farTerrain ?? adapted.nearTerrain;
  const b: BaseMapBounds = { minX: g.minX, maxX: g.maxX, minZ: g.minZ, maxZ: g.maxZ };
  for (const r of adapted.riders) {
    for (const p of r.points) {
      b.minX = Math.min(b.minX, p.x);
      b.maxX = Math.max(b.maxX, p.x);
      b.minZ = Math.min(b.minZ, p.z);
      b.maxZ = Math.max(b.maxZ, p.z);
    }
  }
  return b;
}

/** 貼圖尺寸：長邊 = maxPx（最少 BASE_MAP_MIN_PX），短邊依比例（至少 64） */
export function baseMapSizePx(b: BaseMapBounds, maxPx = BASE_MAP_MAX_PX): { w: number; h: number } {
  const sx = Math.max(1, b.maxX - b.minX);
  const sz = Math.max(1, b.maxZ - b.minZ);
  const long = Math.max(BASE_MAP_MIN_PX, maxPx);
  const k = long / Math.max(sx, sz);
  return { w: Math.max(64, Math.round(sx * k)), h: Math.max(64, Math.round(sz * k)) };
}

type Rgb = readonly [number, number, number];

/** 海拔 ≤ 這個值算海（路線走廊內的格點在海上是 0 m，不是負值） */
export const SEA_LEVEL_M = 0.5;
const SEA_SHALLOW: Rgb = [112, 186, 222];
const SEA_DEEP: Rgb = [38, 96, 156];
/** 海拔（公尺）→ 陸地底色（白天色票）：低地淺綠、丘陵深綠、中高海拔褐、高山灰白 */
const LAND_STOPS: ReadonlyArray<readonly [number, Rgb]> = [
  [0, [164, 192, 128]],
  [250, [138, 176, 110]],
  [900, [112, 148, 94]],
  [1700, [150, 138, 108]],
  [2600, [190, 180, 164]],
  [3500, [236, 236, 236]],
];

const mix = (a: Rgb, b: Rgb, t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

export function landColor(eleM: number): [number, number, number] {
  const e = Math.max(0, eleM);
  for (let i = 1; i < LAND_STOPS.length; i++) {
    const [e1, c1] = LAND_STOPS[i]!;
    if (e <= e1) {
      const [e0, c0] = LAND_STOPS[i - 1]!;
      return mix(c0, c1, (e - e0) / (e1 - e0));
    }
  }
  return [...LAND_STOPS[LAND_STOPS.length - 1]![1]];
}

export function seaColor(eleM: number): [number, number, number] {
  // 路線走廊內的近景／中景地形在海上是 0 m（沒有海底地形），外圈才有負的海底高度：底色留 0.12 的深度底，兩邊不會差出一條直線
  return mix(SEA_SHALLOW, SEA_DEEP, 0.12 + 0.88 * smooth(0, 1500, -eleM));
}

/** 西北光源（x 東、z 南，光從西北上方來）；ZEXAG：地形垂直誇大，讓緩坡也看得出陰影 */
const SUN: readonly [number, number, number] = (() => {
  const v = [-0.5, 0.72, -0.5] as const;
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l] as const;
})();
const ZEXAG = 2.4;

/** 山體陰影倍率（約 0.55–1.25；平地 ≈ 1.0） */
export function hillshade(dhdx: number, dhdz: number): number {
  const nx = -dhdx * ZEXAG;
  const nz = -dhdz * ZEXAG;
  const len = Math.hypot(nx, 1, nz);
  const d = (nx * SUN[0] + SUN[1] + nz * SUN[2]) / len;
  const flat = SUN[1];
  return Math.min(1.3, Math.max(0.5, 1 + (d - flat) * 1.25));
}

/** 可分離的箱型模糊（半徑 r 格，邊界取最近的值） */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const n = 2 * r + 1;
  for (let j = 0; j < h; j++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[j * w + Math.min(w - 1, Math.max(0, i))]!;
    for (let i = 0; i < w; i++) {
      tmp[j * w + i] = acc / n;
      acc += src[j * w + Math.min(w - 1, i + r + 1)]! - src[j * w + Math.max(0, i - r)]!;
    }
  }
  for (let i = 0; i < w; i++) {
    let acc = 0;
    for (let j = -r; j <= r; j++) acc += tmp[Math.min(h - 1, Math.max(0, j)) * w + i]!;
    for (let j = 0; j < h; j++) {
      out[j * w + i] = acc / n;
      acc += tmp[Math.min(h - 1, j + r + 1) * w + i]! - tmp[Math.max(0, j - r) * w + i]!;
    }
  }
  return out;
}

/**
 * 烘焙地形底色（RGBA，列優先，第 0 列在北）：陸地依海拔上色＋陰影；海拔 ≤ 0 是海，岸邊 ±3 m 柔和過渡。
 * heightAbs 回傳海拔（公尺，已含 originEleM）。
 */
export function bakeTerrainRgba(heightAbs: (x: number, z: number) => number, b: BaseMapBounds, w: number, h: number, smoothPx = 0): Uint8ClampedArray<ArrayBuffer> {
  const dx = (b.maxX - b.minX) / w;
  const dz = (b.maxZ - b.minZ) / h;
  // 多取一圈格點（供中央差分）
  const gw = w + 2;
  const hh = new Float32Array(gw * (h + 2));
  for (let j = 0; j < h + 2; j++) {
    const z = b.minZ + (j - 0.5) * dz;
    for (let i = 0; i < gw; i++) hh[j * gw + i] = heightAbs(b.minX + (i - 0.5) * dx, z);
  }
  // 地形格點的雙線性內插在格線上坡度不連續，直接算山體陰影會看到方塊：先把高度做箱型模糊（半徑 ≈ 格距），只用來算坡度
  const sh = smoothPx > 0 ? boxBlur(hh, gw, h + 2, smoothPx) : hh;
  const out = new Uint8ClampedArray(new ArrayBuffer(w * h * 4));
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const k = (j + 1) * gw + (i + 1);
      const e = hh[k]!;
      const dhdx = (sh[k + 1]! - sh[k - 1]!) / (2 * dx);
      const dhdz = (sh[k + gw]! - sh[k - gw]!) / (2 * dz);
      const land = landColor(e);
      const shade = hillshade(dhdx, dhdz);
      const lc: Rgb = [land[0] * shade, land[1] * shade, land[2] * shade];
      const sc = seaColor(e);
      const t = smooth(SEA_LEVEL_M, SEA_LEVEL_M + 3, e); // 0 = 海、1 = 陸
      const o = (j * w + i) * 4;
      out[o] = lc[0] * t + sc[0] * (1 - t);
      out[o + 1] = lc[1] * t + sc[1] * (1 - t);
      out[o + 2] = lc[2] * t + sc[2] * (1 - t);
      out[o + 3] = 255;
    }
  }
  return out;
}

export const OVERVIEW_URBAN_FILL = 'rgb(226,214,196)';
export const OVERVIEW_URBAN_EDGE = 'rgba(184,166,146,0.9)';
export const OVERVIEW_WATER_FILL = 'rgb(98,172,216)';

export type OverviewRoadKind = 'motorway' | 'trunk' | 'primary';

/**
 * 道路在畫面上的線寬（畫面像素，1080×1920 時）與顏色。道路不烘進貼圖（貼圖在中段鏡高會糊成一條寬帶），
 * 改成 3D 帶狀網格（buildOverviewRoadRibbon），寬度隨鏡距縮放，任何高度都是同樣粗細的清楚線條。
 */
export const OVERVIEW_ROAD_STYLE: Record<OverviewRoadKind, { px: number; rgb: Rgb; kind: number }> = {
  motorway: { px: 5.2, rgb: [255, 170, 60], kind: 0 },
  trunk: { px: 4.2, rgb: [255, 206, 92], kind: 1 },
  primary: { px: 3.2, rgb: [255, 240, 168], kind: 2 },
};
/** 畫面 1 px 在鏡距 D 的世界大小 ≈ D × 這個比例（垂直視角 48°、高 1920 px） */
export const WORLD_PER_PX_PER_M = (2 * Math.tan((24 * Math.PI) / 180)) / 1920;

type Ctx2d = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 把 overview 的水域與都市畫進貼圖（座標：經緯度 → 局部公尺 → 貼圖像素） */
export function drawOverviewVectors(ctx: Ctx2d, overview: RecapMapOverview, frame: LocalFrame, b: BaseMapBounds, w: number, h: number): void {
  const sx = w / (b.maxX - b.minX);
  const sz = h / (b.maxZ - b.minZ);
  const toPx = (lat: number, lng: number): [number, number] => {
    const p = latLngToLocal(frame, lat, lng);
    return [(p.x - b.minX) * sx, (p.z - b.minZ) * sz];
  };
  const ringPath = (ring: ReadonlyArray<readonly [number, number]>) => {
    ring.forEach(([lat, lng], i) => {
      const [x, y] = toPx(lat, lng);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
  };
  const polys = (list: RecapMapOverview['urban'], fill: string, edge: string | null) => {
    for (const poly of list) {
      ctx.beginPath();
      ringPath(poly.ring);
      for (const hole of poly.holes ?? []) ringPath(hole);
      ctx.fillStyle = fill;
      ctx.fill('evenodd');
      if (edge) {
        ctx.strokeStyle = edge;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  };
  polys(overview.water, OVERVIEW_WATER_FILL, null);
  polys(overview.urban, OVERVIEW_URBAN_FILL, OVERVIEW_URBAN_EDGE);
}

export interface RoadRibbonData {
  centers: Float32Array;
  perps: Float32Array;
  sides: Float32Array;
  /** 每個頂點的道路種類（OVERVIEW_ROAD_STYLE[kind].kind：0 國道、1 快速道路、2 省道） */
  kinds: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
}

/** 道路帶狀網格：每條路一段帶子（頂點朝兩側展開，寬度在著色器依鏡距決定），高度取地形（海面上的橋取海平面） */
export function buildOverviewRoadRibbon(
  roads: RecapMapOverview['roads'],
  frame: LocalFrame,
  heightAt: (x: number, z: number) => number,
  originEleM: number,
): RoadRibbonData {
  let total = 0;
  for (const r of roads) total += r.points.length;
  const centers = new Float32Array(total * 2 * 3);
  const perps = new Float32Array(total * 2 * 2);
  const sides = new Float32Array(total * 2);
  const kinds = new Float32Array(total * 2);
  const indices = new Uint32Array(Math.max(0, total - roads.length) * 6);
  let v = 0;
  let w = 0;
  for (const r of roads) {
    const pts = r.points.map(([lat, lng]) => latLngToLocal(frame, lat, lng));
    const kind = OVERVIEW_ROAD_STYLE[r.kind].kind;
    const base = v;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]!;
      const c = pts[Math.min(pts.length - 1, i + 1)]!;
      let dx = c.x - a.x;
      let dz = c.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const p = pts[i]!;
      const y = Math.max(heightAt(p.x, p.z), -originEleM) + 1.5;
      for (let s = 0; s < 2; s++) {
        centers[v * 3] = p.x;
        centers[v * 3 + 1] = y;
        centers[v * 3 + 2] = p.z;
        perps[v * 2] = -dz;
        perps[v * 2 + 1] = dx;
        sides[v] = s === 0 ? -1 : 1;
        kinds[v] = kind;
        v++;
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices[w++] = a;
      indices[w++] = c;
      indices[w++] = b;
      indices[w++] = b;
      indices[w++] = c;
      indices[w++] = d;
    }
  }
  return { centers, perps, sides, kinds, indices, vertexCount: v };
}

export interface BaseMap {
  texture: THREE.CanvasTexture;
  bounds: BaseMapBounds;
  /** 烘焙耗時（毫秒），量測用 */
  bakeMs: number;
  widthPx: number;
  heightPx: number;
}

/** 建底圖貼圖（需要 DOM canvas） */
export function buildBaseMap(adapted: AdaptedPaintedScene, heightAt: (x: number, z: number) => number, overview: RecapMapOverview | undefined): BaseMap {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const bounds = baseMapBounds(adapted);
  const { w, h } = baseMapSizePx(bounds);
  const g = adapted.farTerrain ?? adapted.nearTerrain;
  const cellM = (g.maxX - g.minX) / Math.max(1, g.cols - 1);
  const smoothPx = Math.min(6, Math.max(1, Math.round(cellM / ((bounds.maxX - bounds.minX) / w))));
  const rgba = bakeTerrainRgba((x, z) => heightAt(x, z) + adapted.originEleM, bounds, w, h, smoothPx);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
  if (overview) drawOverviewVectors(ctx, overview, adapted, bounds, w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { texture, bounds, bakeMs: t1 - t0, widthPx: w, heightPx: h };
}

/** 底圖網格的格數：長邊最多 BASE_MESH_SEGMENTS 格，短邊依比例 */
export const BASE_MESH_SEGMENTS = 320;
/** 底圖比分塊地面低「這麼多公尺＋格距的 15%」：避免與分塊地面 z-fighting，也避免粗網格的內插把谷地裡的路線蓋住 */
export const BASE_MESH_SINK_M = 4;
export const BASE_MESH_SINK_CELL_RATIO = 0.15;

export interface BaseMeshData {
  positions: Float32Array;
  indices: Uint32Array;
  cols: number;
  rows: number;
}

/** 底圖網格：高度取地形高度（海面壓平到海平面，不畫海底），整體下沉 BASE_MESH_SINK_M */
export function buildBaseMeshData(
  b: BaseMapBounds,
  heightAt: (x: number, z: number) => number,
  originEleM: number,
  segments = BASE_MESH_SEGMENTS,
): BaseMeshData {
  const sx = b.maxX - b.minX;
  const sz = b.maxZ - b.minZ;
  const long = Math.max(sx, sz);
  const cols = Math.max(2, Math.round((sx / long) * segments));
  const rows = Math.max(2, Math.round((sz / long) * segments));
  const sink = BASE_MESH_SINK_M + (long / segments) * BASE_MESH_SINK_CELL_RATIO;
  const positions = new Float32Array((cols + 1) * (rows + 1) * 3);
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const x = b.minX + (sx * i) / cols;
      const z = b.minZ + (sz * j) / rows;
      const rel = heightAt(x, z);
      const sea = rel + originEleM <= 0;
      const k = (j * (cols + 1) + i) * 3;
      positions[k] = x;
      positions[k + 1] = (sea ? -originEleM : rel) - sink;
      positions[k + 2] = z;
    }
  }
  const indices = new Uint32Array(cols * rows * 6);
  let w = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i;
      const bb = a + 1;
      const c = a + cols + 1;
      const d = c + 1;
      indices[w++] = a;
      indices[w++] = c;
      indices[w++] = bb;
      indices[w++] = bb;
      indices[w++] = c;
      indices[w++] = d;
    }
  }
  return { positions, indices, cols, rows };
}
