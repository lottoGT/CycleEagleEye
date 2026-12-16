/**
 * 把車手的經緯度投影到路線上，得到路線里程（routeDistM）。
 *
 * 車手只會往前騎，所以有上一次的投影（anchor）時只在它附近的一段里程內找：
 * 往回最多 BACKTRACK_M，往前依經過時間放寬。這樣路線折返或交叉時，
 * 地理上重疊的另一段因為里程差太多不會被選中；也不用每次掃整條路線。
 */
import { bearingDeg, haversineM, type LatLng } from './geo.js';
import { ROUTE_MAX_OFFSET_M } from './api.js';

/** 投影只需要路線點的這幾個欄位（RoutePoint 相容） */
export interface RouteVertex {
  lat: number;
  lng: number;
  distM: number;
  eleM?: number | null;
  gradePct?: number;
}

export interface ProjectionAnchor {
  /** 上一次成功投影的里程 */
  routeDistM: number;
  /** 上一次成功投影的時間（epoch ms） */
  ts: number;
}

export interface ProjectOptions {
  anchor?: ProjectionAnchor | null;
  /** 這筆定位的時間，用來決定往前搜尋多遠 */
  ts: number;
  /** 回報的速度，用來估計預期里程 */
  speedMps?: number | null;
  /** 回報的方向，只在沒有 anchor 的第一次投影用來分辨重疊路段 */
  headingDeg?: number | null;
  maxOffsetM?: number;
}

export interface Projection {
  routeDistM: number;
  /** 離路線的垂直距離 */
  offsetM: number;
  segmentIndex: number;
}

/** 有 anchor 時，往回容許的里程（GPS 漂移、停車時的雜訊） */
export const BACKTRACK_M = 60;
/** 有 anchor 時，往前至少搜尋這麼遠 */
const MIN_LOOKAHEAD_M = 1000;
/** 搜尋視窗用的最高速度（90 km/h 下坡） */
const MAX_SPEED_MPS = 25;
/** 選段時，里程偏離預期每公尺的成本（相對於離路線每公尺） */
const PROGRESS_WEIGHT = 0.3;
/** 比上一次里程還後退時，每公尺的額外成本（車手只會往前） */
const BACKWARD_WEIGHT = 1;

const M_PER_DEG_LAT = 111_320;

/** 以 origin 為中心的局部平面座標（公尺），在數公里內誤差可忽略 */
function toLocal(origin: LatLng, p: LatLng): { x: number; y: number } {
  const k = Math.cos((origin.lat * Math.PI) / 180) * M_PER_DEG_LAT;
  return { x: (p.lng - origin.lng) * k, y: (p.lat - origin.lat) * M_PER_DEG_LAT };
}

function projectOnSegment(
  pos: LatLng,
  a: RouteVertex,
  b: RouteVertex,
): { t: number; offsetM: number } {
  const pa = toLocal(pos, a);
  const pb = toLocal(pos, b);
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const len2 = dx * dx + dy * dy;
  // pos 在原點，求原點到線段 a→b 的最近點
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(pa.x * dx + pa.y * dy) / len2));
  const cx = pa.x + dx * t;
  const cy = pa.y + dy * t;
  return { t, offsetM: Math.hypot(cx, cy) };
}

/** 第一個 distM >= d 的點的索引（points 依 distM 遞增） */
function lowerBound(points: readonly RouteVertex[], d: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((points[mid] as RouteVertex).distM < d) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function projectOntoRoute(
  points: readonly RouteVertex[],
  pos: LatLng,
  opts: ProjectOptions,
): Projection | null {
  if (points.length < 2) return null;
  const maxOffset = opts.maxOffsetM ?? ROUTE_MAX_OFFSET_M;
  const anchor = opts.anchor ?? null;

  let firstSeg = 0;
  let lastSeg = points.length - 2;
  let expected: number | null = null;
  let minDist = -Infinity;
  let maxDist = Infinity;

  if (anchor) {
    const dtS = Math.max(0, (opts.ts - anchor.ts) / 1000);
    minDist = anchor.routeDistM - BACKTRACK_M;
    maxDist = anchor.routeDistM + Math.max(MIN_LOOKAHEAD_M, dtS * MAX_SPEED_MPS);
    expected = anchor.routeDistM + (opts.speedMps ?? 0) * dtS;
    firstSeg = Math.max(0, lowerBound(points, minDist) - 1);
    lastSeg = Math.min(points.length - 2, lowerBound(points, maxDist));
  }

  let best: (Projection & { cost: number }) | null = null;
  const candidates: (Projection & { heading: number })[] = [];

  for (let i = firstSeg; i <= lastSeg; i++) {
    const a = points[i] as RouteVertex;
    const b = points[i + 1] as RouteVertex;
    const { t, offsetM } = projectOnSegment(pos, a, b);
    if (offsetM > maxOffset) continue;
    const routeDistM = a.distM + (b.distM - a.distM) * t;
    if (routeDistM < minDist || routeDistM > maxDist) continue;

    if (expected !== null) {
      const back = Math.max(0, (anchor as ProjectionAnchor).routeDistM - routeDistM);
      const cost = offsetM + PROGRESS_WEIGHT * Math.abs(routeDistM - expected) + BACKWARD_WEIGHT * back;
      if (!best || cost < best.cost) best = { routeDistM, offsetM, segmentIndex: i, cost };
    } else {
      candidates.push({ routeDistM, offsetM, segmentIndex: i, heading: bearingDeg(a, b) });
    }
  }

  if (expected !== null) {
    if (!best) return null;
    return { routeDistM: best.routeDistM, offsetM: best.offsetM, segmentIndex: best.segmentIndex };
  }

  // 第一次投影：取最近的段；有幾段幾乎一樣近（折返、交叉）時，先看方向，再取里程最小的
  if (candidates.length === 0) return null;
  const nearest = Math.min(...candidates.map((c) => c.offsetM));
  let close = candidates.filter((c) => c.offsetM <= nearest + 20);
  const heading = opts.headingDeg;
  if (close.length > 1 && heading != null) {
    const aligned = close.filter((c) => angleDiff(c.heading, heading) <= 60);
    if (aligned.length > 0) close = aligned;
  }
  // 同一個轉角相鄰兩段都會命中，只留每個「位置」最近的那一個：依里程排序，取第一群中最近的
  close.sort((x, y) => x.routeDistM - y.routeDistM);
  const first = close[0] as (typeof close)[number];
  const cluster = close.filter((c) => c.routeDistM - first.routeDistM <= maxOffset * 2);
  const pick = cluster.reduce((m, c) => (c.offsetM < m.offsetM ? c : m));
  return { routeDistM: pick.routeDistM, offsetM: pick.offsetM, segmentIndex: pick.segmentIndex };
}

export interface PointOnRoute {
  lat: number;
  lng: number;
  eleM: number | null;
  gradePct: number;
  headingDeg: number;
}

/** 依里程內插出路線上的位置（模擬器、補海拔、取坡度用）。超出範圍時夾在起點或終點。 */
export function pointAtDistance(points: readonly RouteVertex[], distM: number): PointOnRoute | null {
  if (points.length === 0) return null;
  const first = points[0] as RouteVertex;
  if (points.length === 1) {
    return { lat: first.lat, lng: first.lng, eleM: first.eleM ?? null, gradePct: first.gradePct ?? 0, headingDeg: 0 };
  }
  const last = points[points.length - 1] as RouteVertex;
  const d = Math.max(first.distM, Math.min(last.distM, distM));
  const idx = Math.min(points.length - 1, Math.max(1, lowerBound(points, d)));
  const a = points[idx - 1] as RouteVertex;
  const b = points[idx] as RouteVertex;
  const span = b.distM - a.distM;
  const t = span > 0 ? (d - a.distM) / span : 0;
  const eleA = a.eleM ?? null;
  const eleB = b.eleM ?? null;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lng: a.lng + (b.lng - a.lng) * t,
    eleM: eleA !== null && eleB !== null ? eleA + (eleB - eleA) * t : (eleA ?? eleB),
    gradePct: (a.gradePct ?? 0) + ((b.gradePct ?? 0) - (a.gradePct ?? 0)) * t,
    headingDeg: haversineM(a, b) > 0 ? bearingDeg(a, b) : 0,
  };
}
