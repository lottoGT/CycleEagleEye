/** 本機查詢用的小幾何函式（公尺平面近似，範圍在幾十公里內誤差可忽略） */
import type { Pt } from './codec.js';

const M_PER_DEG = 111_320;

export interface Proj {
  kx: number;
  ky: number;
}

export function projFor(latDeg: number): Proj {
  return { kx: M_PER_DEG * Math.cos((latDeg * Math.PI) / 180), ky: M_PER_DEG };
}

/** 點到線段的距離平方（公尺平面） */
function pointSegDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + t * dx - px;
  const cy = ay + t * dy - py;
  return cx * cx + cy * cy;
}

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsIntersect(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** 兩線段距離是否 ≤ r（r2 = r²） */
function segSegWithin(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
  r2: number,
): boolean {
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return true;
  return (
    pointSegDist2(ax, ay, cx, cy, dx, dy) <= r2 ||
    pointSegDist2(bx, by, cx, cy, dx, dy) <= r2 ||
    pointSegDist2(cx, cy, ax, ay, bx, by) <= r2 ||
    pointSegDist2(dx, dy, ax, ay, bx, by) <= r2
  );
}

function pointNearPolyline(x: number, y: number, qx: number[], qy: number[], r2: number): boolean {
  if (qx.length === 1) {
    const dx = qx[0]! - x;
    const dy = qy[0]! - y;
    return dx * dx + dy * dy <= r2;
  }
  for (let k = 1; k < qx.length; k++) {
    if (pointSegDist2(x, y, qx[k - 1]!, qy[k - 1]!, qx[k]!, qy[k]!) <= r2) return true;
  }
  return false;
}

/**
 * 一組折線（物件的各個部分）與查詢折線（或單點）的最短距離是否 ≤ radiusM。
 * 與 Overpass 的 around 相同：只比邊界（線段／點），不看多邊形內部。
 */
export function withinAround(
  featureParts: readonly (readonly Pt[])[],
  query: readonly { lat: number; lon: number }[],
  radiusM: number,
  proj: Proj,
): boolean {
  const r2 = radiusM * radiusM;
  const qx: number[] = [];
  const qy: number[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const q of query) {
    const x = q.lon * proj.kx;
    const y = q.lat * proj.ky;
    qx.push(x);
    qy.push(y);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  minX -= radiusM;
  maxX += radiusM;
  minY -= radiusM;
  maxY += radiusM;
  for (const part of featureParts) {
    let px = 0;
    let py = 0;
    for (let i = 0; i < part.length; i++) {
      const x = part[i]![1] * proj.kx;
      const y = part[i]![0] * proj.ky;
      if (i === 0) {
        px = x;
        py = y;
        if (part.length === 1 && x >= minX && x <= maxX && y >= minY && y <= maxY && pointNearPolyline(x, y, qx, qy, r2)) {
          return true;
        }
        continue;
      }
      // 線段的外框完全在（放大後的）查詢外框外就略過
      if (Math.max(px, x) >= minX && Math.min(px, x) <= maxX && Math.max(py, y) >= minY && Math.min(py, y) <= maxY) {
        if (qx.length === 1) {
          if (pointSegDist2(qx[0]!, qy[0]!, px, py, x, y) <= r2) return true;
        } else {
          for (let k = 1; k < qx.length; k++) {
            if (segSegWithin(px, py, x, y, qx[k - 1]!, qy[k - 1]!, qx[k]!, qy[k]!, r2)) return true;
          }
        }
      }
      px = x;
      py = y;
    }
  }
  return false;
}

export interface BoxS {
  south: number;
  west: number;
  north: number;
  east: number;
}

const inBox = (p: Pt, b: BoxS) => p[0] >= b.south && p[0] <= b.north && p[1] >= b.west && p[1] <= b.east;

/** 與 Overpass 的範圍條件相同：節點在框內，或線段穿過框（不看多邊形內部） */
export function touchesBox(featureParts: readonly (readonly Pt[])[], b: BoxS): boolean {
  const edges: [number, number, number, number][] = [
    [b.west, b.south, b.east, b.south],
    [b.east, b.south, b.east, b.north],
    [b.east, b.north, b.west, b.north],
    [b.west, b.north, b.west, b.south],
  ];
  for (const part of featureParts) {
    for (let i = 0; i < part.length; i++) {
      const p = part[i]!;
      if (inBox(p, b)) return true;
      if (i === 0) continue;
      const q = part[i - 1]!;
      if (Math.max(p[0], q[0]) < b.south || Math.min(p[0], q[0]) > b.north) continue;
      if (Math.max(p[1], q[1]) < b.west || Math.min(p[1], q[1]) > b.east) continue;
      // x = 經度、y = 緯度
      for (const [ex1, ey1, ex2, ey2] of edges) {
        if (segmentsIntersect(q[1], q[0], p[1], p[0], ex1, ey1, ex2, ey2)) return true;
      }
    }
  }
  return false;
}

export function pointInRing(lat: number, lon: number, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i]!;
    const [yj, xj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
