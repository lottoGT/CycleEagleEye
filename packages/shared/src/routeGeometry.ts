/**
 * 路線幾何的純函式：加密、依里程取位置與方位、取一段範圍、模擬騎乘時間軸。
 * 不依賴 Node 或 DOM，server、web、測試都可以用。
 */
import { bearingDeg, haversineM, type LatLng } from './geo.js';
import type { RoutePoint } from './schemas.js';

/** 加密後的點：比 RoutePoint 多一個該點沿線前進的方位 */
export interface DensePoint extends RoutePoint {
  /** 0 = 北，順時針 */
  headingDeg: number;
}

/** 依里程取得的位置 */
export interface RoutePosition {
  lat: number;
  lng: number;
  eleM: number | null;
  distM: number;
  gradePct: number;
  /** 所在路段的方位；路線少於兩點時為 0 */
  headingDeg: number;
  /** 所在路段起點在陣列中的索引 */
  index: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 海拔內插：任一端為 null 就回 null，不捏造 */
function lerpEle(a: number | null, b: number | null, t: number): number | null {
  if (a === null || b === null) return null;
  return lerp(a, b, t);
}

/** 依兩點經緯度內插（短距離用線性即可，誤差遠小於 GPS） */
function lerpLatLng(a: LatLng, b: LatLng, t: number): LatLng {
  return { lat: lerp(a.lat, b.lat, t), lng: lerp(a.lng, b.lng, t) };
}

/** 找到 distM 所在路段的起點索引 i，使 points[i].distM <= distM <= points[i+1].distM */
export function segmentIndexAt(points: readonly { distM: number }[], distM: number): number {
  if (points.length < 2) return 0;
  if (distM <= points[0]!.distM) return 0;
  const last = points.length - 1;
  if (distM >= points[last]!.distM) return last - 1;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * 路線加密：相鄰點超過 stepM 時在中間等距插點，海拔與坡度線性內插。
 * 原有的點全部保留（不會因重新取樣而削掉髮夾彎的頂點）。
 * distM 沿用原路線的里程，不重新計算，確保與伺服器的里程一致。
 */
export function densifyRoute(points: readonly RoutePoint[], stepM = 10): DensePoint[] {
  if (!(stepM > 0)) throw new Error('stepM 必須大於 0');
  const out: DensePoint[] = [];
  if (points.length === 0) return out;
  if (points.length === 1) {
    out.push({ ...points[0]!, headingDeg: 0 });
    return out;
  }
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const segM = b.distM - a.distM;
    const heading = haversineM(a, b) > 0.01 ? bearingDeg(a, b) : (out.at(-1)?.headingDeg ?? 0);
    const n = segM > stepM ? Math.ceil(segM / stepM) : 1;
    out.push({ ...a, headingDeg: heading });
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const ll = lerpLatLng(a, b, t);
      out.push({
        lat: ll.lat,
        lng: ll.lng,
        eleM: lerpEle(a.eleM, b.eleM, t),
        distM: lerp(a.distM, b.distM, t),
        gradePct: lerp(a.gradePct, b.gradePct, t),
        headingDeg: heading,
      });
    }
  }
  const last = points.at(-1)!;
  out.push({ ...last, headingDeg: out.at(-1)!.headingDeg });
  return out;
}

/** 依里程取位置；超出範圍時夾在起點或終點 */
export function positionAtDistance(points: readonly RoutePoint[], distM: number): RoutePosition {
  if (points.length === 0) throw new Error('路線沒有任何點');
  if (points.length === 1) {
    const p = points[0]!;
    return { lat: p.lat, lng: p.lng, eleM: p.eleM, distM: p.distM, gradePct: p.gradePct, headingDeg: 0, index: 0 };
  }
  const first = points[0]!.distM;
  const last = points.at(-1)!.distM;
  const d = Math.min(last, Math.max(first, distM));
  const i = segmentIndexAt(points, d);
  const a = points[i]!;
  const b = points[i + 1]!;
  const span = b.distM - a.distM;
  const t = span > 0 ? (d - a.distM) / span : 0;
  const ll = lerpLatLng(a, b, t);
  return {
    lat: ll.lat,
    lng: ll.lng,
    eleM: lerpEle(a.eleM, b.eleM, t),
    distM: d,
    gradePct: lerp(a.gradePct, b.gradePct, t),
    headingDeg: headingOfSegment(points, i),
    index: i,
  };
}

/** 第 i 段的方位；零長度路段往前後找最近的非零路段 */
function headingOfSegment(points: readonly RoutePoint[], i: number): number {
  for (let k = i; k < points.length - 1; k++) {
    if (haversineM(points[k]!, points[k + 1]!) > 0.01) return bearingDeg(points[k]!, points[k + 1]!);
  }
  for (let k = i - 1; k >= 0; k--) {
    if (haversineM(points[k]!, points[k + 1]!) > 0.01) return bearingDeg(points[k]!, points[k + 1]!);
  }
  return 0;
}

/**
 * 平滑後的行進方位：從 distM - behindM 指向 distM + aheadM。
 * 鏡頭用這個而不是單一路段的方位，髮夾彎時才不會瞬間轉 180°。
 */
export function smoothedHeadingAt(
  points: readonly RoutePoint[],
  distM: number,
  aheadM = 120,
  behindM = 60,
): number {
  if (points.length < 2) return 0;
  const a = positionAtDistance(points, distM - behindM);
  const b = positionAtDistance(points, distM + aheadM);
  if (haversineM(a, b) < 1) return positionAtDistance(points, distM).headingDeg;
  return bearingDeg(a, b);
}

/** 取 [fromM, toM] 這段路線，兩端以內插點補齊 */
export function sliceByDistance(points: readonly RoutePoint[], fromM: number, toM: number): RoutePoint[] {
  if (points.length === 0) return [];
  const lo = Math.min(fromM, toM);
  const hi = Math.max(fromM, toM);
  const start = positionAtDistance(points, lo);
  const end = positionAtDistance(points, hi);
  const pick = ({ lat, lng, eleM, distM, gradePct }: RoutePosition): RoutePoint => ({ lat, lng, eleM, distM, gradePct });
  const out: RoutePoint[] = [pick(start)];
  for (const p of points) {
    if (p.distM > start.distM && p.distM < end.distM) out.push(p);
  }
  if (end.distM > start.distM) out.push(pick(end));
  return out;
}

/** 從 distM 往前 lengthM 公尺的範圍（觀戰、CCTV、補給點用） */
export function aheadRange(points: readonly RoutePoint[], distM: number, lengthM: number): RoutePoint[] {
  return sliceByDistance(points, distM, distM + lengthM);
}

export interface BBox {
  minLat: number;
  minLng: number;
  maxLat: number;
  maxLng: number;
}

export function bboxOf(points: readonly LatLng[]): BBox | null {
  if (points.length === 0) return null;
  let minLat = Infinity;
  let minLng = Infinity;
  let maxLat = -Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  return { minLat, minLng, maxLat, maxLng };
}

// ───────────────────── 模擬騎乘（預覽用） ─────────────────────

/** 平路基準速度 */
export const PREVIEW_BASE_SPEED_KPH = 25;

/**
 * 簡單的坡度對速度模型（只用於預覽動畫，不是功率模型）：
 * 平路 25 km/h；爬坡每 1% 約慢 12%（8% 時約 12.7 km/h），最低 6 km/h；
 * 下坡每 1% 約快 6%，最高 55 km/h。
 */
export function simulatedSpeedKph(gradePct: number, baseKph = PREVIEW_BASE_SPEED_KPH): number {
  if (gradePct >= 0) return Math.max(6, baseKph / (1 + 0.12 * gradePct));
  return Math.min(55, baseKph * (1 + 0.06 * -gradePct));
}

/** 每個點的累積時間（秒），與 points 一一對應 */
export interface Timeline {
  distM: Float64Array;
  timeS: Float64Array;
  totalS: number;
}

export function buildTimeline(points: readonly RoutePoint[], baseKph = PREVIEW_BASE_SPEED_KPH): Timeline {
  const n = points.length;
  const distM = new Float64Array(n);
  const timeS = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    distM[i] = points[i]!.distM;
    if (i === 0) continue;
    const a = points[i - 1]!;
    const b = points[i]!;
    const mps = simulatedSpeedKph((a.gradePct + b.gradePct) / 2, baseKph) / 3.6;
    timeS[i] = timeS[i - 1]! + Math.max(0, b.distM - a.distM) / mps;
  }
  return { distM, timeS, totalS: n ? timeS[n - 1]! : 0 };
}

function interp(xs: Float64Array, ys: Float64Array, x: number): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  const span = xs[hi]! - xs[lo]!;
  return span > 0 ? ys[lo]! + ((ys[hi]! - ys[lo]!) * (x - xs[lo]!)) / span : ys[lo]!;
}

export const distanceAtTime = (tl: Timeline, timeS: number) => interp(tl.timeS, tl.distM, timeS);
export const timeAtDistance = (tl: Timeline, distM: number) => interp(tl.distM, tl.timeS, distM);
