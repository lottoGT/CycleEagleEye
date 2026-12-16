/**
 * 路線經過的橋（T-20261202-01 B；契約見 shared/recapMap3d.ts 的 RecapMapLabelKind 'bridge'）。純函式，不連網路。
 *
 * 名字只用 OSM 原文，來源依序：
 *   1. `man_made=bridge` 區域的 `name`
 *   2. `bridge=yes`（有 bridge 標籤且不是 no）的道路的 `bridge:name`
 *   3. `bridge=yes` 的道路中 `name` 以「橋」結尾的
 * 沒名字的橋不標，不自己編。
 *
 * 只收「路線真的走在橋上」的：橋的中心線每 10 m 取一點，路線在 RECAP_MAP_BRIDGE_CORRIDOR_M（30 m）以內、
 * 而且路線方向與橋大致平行（≤ 30°，不分去回），並且這一點上路線離橋比離「同方向的平面道路」近（路線從橋下穿過、
 * 或在高架橋下的平面道路上走，都不算）。有 ≥ 60% 的取樣點符合才收（路線只是在旁邊平行走一小段不算）。
 * 區域（man_made=bridge 的多邊形）用主軸當中心線。同一座橋只標一次由呼叫端依名字去重（契約：名字唯一，取離路線最近的）。
 */
import { RECAP_MAP_BRIDGE_CORRIDOR_M, RouteCorridor, type CorridorVertex } from '@cgel/shared';
import type { LatLngTuple, RawMapLabelCandidate, RawMapRoad } from './mapLayer.js';

const M_PER_DEG_LAT = 111_320;

/** 橋的名字來源：man_made=bridge 區域、bridge:name、name 以「橋」結尾 */
export type BridgeSource = 'area' | 'bridge_name' | 'road_name';

/** 取樣間距（公尺） */
export const BRIDGE_SAMPLE_STEP_M = 10;
/** 路線與橋的方向最多差幾度（不分去回） */
export const BRIDGE_MAX_ANGLE_DEG = 30;
/** 取樣點中至少多少比例要符合 */
export const BRIDGE_MIN_COVERAGE = 0.6;
/** 路線離橋要比離同方向平面道路近這麼多公尺，才算走在橋上（高架橋與其下方的平面道路常常幾乎重疊，分不出來就不標） */
export const BRIDGE_AT_GRADE_MARGIN_M = 3;
/**
 * 橋的兩端各這麼長的範圍不做「橋下平面道路」比較：橋頭的引道就是接在橋端的平面道路，離橋只有幾公尺，
 * 會讓短橋（30–60 m，台灣山路、鄉道很多）的端點被誤判成「路線在平面道路上」。真正的高架橋下平面道路是沿著整座橋並行，內部的點照樣判得出來。
 */
export const BRIDGE_END_ZONE_M = 15;
/** 平面道路的查找格子大小（公尺） */
const GRID_CELL_M = 50;

/** 橋的名字與來源；不是橋、或沒有可用的名字回 null */
export function bridgeLabelOf(tags: Record<string, string>): { name: string; source: BridgeSource } | null {
  if (tags.man_made === 'bridge') {
    const name = tags.name?.trim();
    return name ? { name, source: 'area' } : null;
  }
  if (!tags.highway || !tags.bridge || tags.bridge === 'no') return null;
  const bridgeName = tags['bridge:name']?.trim();
  if (bridgeName) return { name: bridgeName, source: 'bridge_name' };
  const name = tags.name?.trim();
  if (name && name.endsWith('橋')) return { name, source: 'road_name' };
  return null;
}

// ───────────────────────── 幾何（公尺座標） ─────────────────────────

interface Xy {
  x: number;
  y: number;
}
interface Proj {
  kx: number;
  xy(lat: number, lng: number): Xy;
}
function projector(lat0: number): Proj {
  const kx = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG_LAT;
  return { kx, xy: (lat, lng) => ({ x: lng * kx, y: lat * M_PER_DEG_LAT }) };
}

/** 方位（度，0..180：不分去回） */
function axisDeg(dx: number, dy: number): number {
  const d = (Math.atan2(dx, dy) * 180) / Math.PI;
  return ((d % 180) + 180) % 180;
}
function axisDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

function distToSegment(p: Xy, a: Xy, b: Xy): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** 折線每隔約 stepM 取一點（含端點），回傳點與該處的方位（度，不分去回） */
function densifyWithAxis(points: readonly LatLngTuple[], stepM: number, proj: Proj): Array<{ p: LatLngTuple; axis: number; along: number; total: number }> {
  const out: Array<{ p: LatLngTuple; axis: number; along: number; total: number }> = [];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const A = proj.xy(a[0], a[1]);
    const B = proj.xy(b[0], b[1]);
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    if (len === 0) continue;
    const axis = axisDeg(B.x - A.x, B.y - A.y);
    const n = Math.max(1, Math.ceil(len / stepM));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) out.push({ p: [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], axis, along: acc + (len * k) / n, total: 0 });
    acc += len;
  }
  for (const o of out) o.total = acc;
  return out;
}

/** 橋的中心線：線直接用；多邊形用主軸（共變異數矩陣最大特徵向量）兩端；其他形狀（點、外框）沒有方向，回 null */
export function bridgeCenterline(shape: RawMapLabelCandidate['shape']): LatLngTuple[] | null {
  if (shape.type === 'line') return shape.points.length >= 2 ? shape.points : null;
  if (shape.type !== 'ring' || shape.ring.length < 3) return null;
  const proj = projector(shape.ring[0]![0]);
  const pts = shape.ring.map((p) => proj.xy(p[0], p[1]));
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of pts) {
    sxx += (p.x - cx) ** 2;
    sxy += (p.x - cx) * (p.y - cy);
    syy += (p.y - cy) ** 2;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(theta);
  const uy = Math.sin(theta);
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const p of pts) {
    const t = (p.x - cx) * ux + (p.y - cy) * uy;
    tMin = Math.min(tMin, t);
    tMax = Math.max(tMax, t);
  }
  if (!(tMax - tMin > 1)) return null;
  const at = (t: number): LatLngTuple => [(cy + uy * t) / M_PER_DEG_LAT, (cx + ux * t) / proj.kx];
  return [at(tMin), at(tMax)];
}

// ───────────────────────── 路線與平面道路 ─────────────────────────

/** 路線上某里程的點（線性內插；里程超出範圍夾在兩端） */
function routePointAt(route: readonly CorridorVertex[], distM: number): { lat: number; lng: number } {
  let lo = 0;
  let hi = route.length - 1;
  if (distM <= route[0]!.distM) return route[0]!;
  if (distM >= route[hi]!.distM) return route[hi]!;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (route[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = route[lo]!;
  const b = route[hi]!;
  const t = b.distM === a.distM ? 0 : (distM - a.distM) / (b.distM - a.distM);
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** 路線在某里程的行進方位（度，不分去回）：取前後各 25 m 的兩點，免得被單一 GPS 抖動點帶偏 */
function routeAxisAt(route: readonly CorridorVertex[], distM: number, proj: Proj): number | null {
  const a = routePointAt(route, distM - 25);
  const b = routePointAt(route, distM + 25);
  const A = proj.xy(a.lat, a.lng);
  const B = proj.xy(b.lat, b.lng);
  if (Math.hypot(B.x - A.x, B.y - A.y) < 5) return null;
  return axisDeg(B.x - A.x, B.y - A.y);
}

/** 平面道路（沒有 bridge 標籤的道路）的線段格子索引 */
export class AtGradeIndex {
  private readonly cells = new Map<string, number[]>();
  private readonly segs: Array<{ a: Xy; b: Xy; axis: number }> = [];

  constructor(roads: readonly RawMapRoad[], private readonly proj: Proj) {
    for (const r of roads) {
      if (r.bridge) continue;
      for (let i = 1; i < r.points.length; i++) {
        const a = proj.xy(r.points[i - 1]![0], r.points[i - 1]![1]);
        const b = proj.xy(r.points[i]![0], r.points[i]![1]);
        if (a.x === b.x && a.y === b.y) continue;
        const idx = this.segs.push({ a, b, axis: axisDeg(b.x - a.x, b.y - a.y) }) - 1;
        for (let cx = Math.floor(Math.min(a.x, b.x) / GRID_CELL_M); cx <= Math.floor(Math.max(a.x, b.x) / GRID_CELL_M); cx++) {
          for (let cy = Math.floor(Math.min(a.y, b.y) / GRID_CELL_M); cy <= Math.floor(Math.max(a.y, b.y) / GRID_CELL_M); cy++) {
            const key = `${cx},${cy}`;
            const list = this.cells.get(key);
            if (list) list.push(idx);
            else this.cells.set(key, [idx]);
          }
        }
      }
    }
  }

  /** 離 p 最近、方向與 axis 差 ≤ 30° 的平面道路的距離（公尺）；maxM 以內沒有回 null */
  nearestParallelM(p: Xy, axis: number, maxM: number): number | null {
    const r = Math.ceil(maxM / GRID_CELL_M);
    const cx = Math.floor(p.x / GRID_CELL_M);
    const cy = Math.floor(p.y / GRID_CELL_M);
    const seen = new Set<number>();
    let best: number | null = null;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (const i of this.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const s = this.segs[i]!;
          if (axisDiffDeg(s.axis, axis) > BRIDGE_MAX_ANGLE_DEG) continue;
          const d = distToSegment(p, s.a, s.b);
          if (d <= maxM && (best === null || d < best)) best = d;
        }
      }
    }
    return best;
  }
}

export interface BridgeOnRoute {
  /** 橋上被路線走過的點（取中間那個）：標籤位置 */
  lat: number;
  lng: number;
  /** 該點在路線上的里程 */
  distM: number;
  /** 該點路線離橋中心線的距離（公尺） */
  offRouteM: number;
  /** 符合的取樣點比例 0..1 */
  coverage: number;
}

export interface BridgeRouteContext {
  route: readonly CorridorVertex[];
  corridor: RouteCorridor;
  proj: Proj;
  /** 沒給道路（測試、舊資料）就不做「橋下平面道路」的排除 */
  atGrade: AtGradeIndex | null;
}

export function bridgeRouteContext(route: readonly CorridorVertex[], corridor: RouteCorridor, roads: readonly RawMapRoad[] | undefined): BridgeRouteContext {
  const proj = projector(route[0]?.lat ?? 0);
  return { route, corridor, proj, atGrade: roads && roads.length > 0 ? new AtGradeIndex(roads, proj) : null };
}

export interface BridgeTally {
  /** 中心線取樣點數 */
  samples: number;
  /** 路線在 30 m 內的點數 */
  near: number;
  /** 其中方向平行（≤ 30°）的點數 */
  parallel: number;
  /** 其中橋面比平面道路近（或下面沒有平面道路）的點數 = 符合 */
  onBridge: number;
  result: BridgeOnRoute | null;
}

/**
 * 路線是不是真的走在這座橋上（規則見檔頭）。是就回橋上被走過的位置，否則 null。
 * 中心線每 10 m 取一點，逐點檢查：路線在 30 m 內、方向平行、離橋比離同方向的平面道路近。
 * 回傳每一關的點數（診斷用：scripts/bridges-probe.ts）。
 */
export function bridgeTally(centerline: readonly LatLngTuple[], ctx: BridgeRouteContext): BridgeTally {
  const samples = densifyWithAxis(centerline, BRIDGE_SAMPLE_STEP_M, ctx.proj);
  const tally: BridgeTally = { samples: samples.length, near: 0, parallel: 0, onBridge: 0, result: null };
  if (samples.length < 2) return tally;
  const line = centerline.map((p) => ctx.proj.xy(p[0], p[1]));
  const covered: Array<{ p: LatLngTuple; distM: number; offM: number }> = [];
  for (const s of samples) {
    const hit = ctx.corridor.locate({ lat: s.p[0], lng: s.p[1] }, RECAP_MAP_BRIDGE_CORRIDOR_M);
    if (!hit) continue;
    const routeAxis = routeAxisAt(ctx.route, hit.routeDistM, ctx.proj);
    const rp = routePointAt(ctx.route, hit.routeDistM);
    const R = ctx.proj.xy(rp.lat, rp.lng);
    let offM = Infinity;
    for (let i = 1; i < line.length; i++) offM = Math.min(offM, distToSegment(R, line[i - 1]!, line[i]!));
    if (offM > RECAP_MAP_BRIDGE_CORRIDOR_M) continue;
    tally.near++;
    if (routeAxis === null || axisDiffDeg(routeAxis, s.axis) > BRIDGE_MAX_ANGLE_DEG) continue;
    tally.parallel++;
    const inEndZone = s.along < BRIDGE_END_ZONE_M || s.total - s.along < BRIDGE_END_ZONE_M;
    if (ctx.atGrade && !inEndZone) {
      const ground = ctx.atGrade.nearestParallelM(R, routeAxis, offM + BRIDGE_AT_GRADE_MARGIN_M + 1);
      if (ground !== null && ground <= offM + BRIDGE_AT_GRADE_MARGIN_M) continue; // 路線其實在橋下的平面道路上（或兩者分不出來）
    }
    tally.onBridge++;
    covered.push({ p: s.p, distM: hit.routeDistM, offM });
  }
  const coverage = covered.length / samples.length;
  if (covered.length >= 2 && coverage >= BRIDGE_MIN_COVERAGE) {
    const mid = covered[Math.floor(covered.length / 2)]!;
    tally.result = { lat: mid.p[0], lng: mid.p[1], distM: mid.distM, offRouteM: mid.offM, coverage };
  }
  return tally;
}

export function bridgeOnRoute(centerline: readonly LatLngTuple[], ctx: BridgeRouteContext): BridgeOnRoute | null {
  return bridgeTally(centerline, ctx).result;
}
