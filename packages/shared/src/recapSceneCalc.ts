/**
 * 團騎紀念片場景資料的純計算（契約見 recapScene.ts）：軌跡截斷、登山王、地名。
 * 不依賴 Node 或 DOM。server 算團體成績與 apps/video 畫軌跡都用同一份。
 *
 * 原則：友善約騎不是比賽。截斷前的努力全部保留；這裡的名稱、註解與輸出都不標示截斷的原因。
 */
import { haversineM, type LatLng } from './geo.js';
import { computeGroups } from './groups.js';
import { sampleAlongRoute, type CorridorVertex } from './corridor.js';
import {
  RECAP_FEATURE_MAX_COUNT,
  RECAP_FEATURE_MAX_FROM_ROUTE_M,
  RECAP_KOM_MIN_RISE_M,
  RECAP_STILL_MAX_KPH,
  RECAP_STILL_MIN_MS,
  RECAP_STREET_FURNITURE_MAX_COUNT,
  RECAP_TUNNEL_MIN_LENGTH_M,
  RECAP_VEHICLE_ANY_KPH,
  RECAP_VEHICLE_BEHIND_M,
  RECAP_VEHICLE_CLIMB_GRADE_PCT,
  RECAP_VEHICLE_CLIMB_KPH,
  RECAP_VEHICLE_SUSTAIN_MS,
  type RecapFeatureKind,
  type RecapKomBoard,
  type RecapPlaceTitle,
  type RecapSceneFeature,
  type RecapSceneTrackPoint,
  type RecapStreetFurniture,
  type RecapTunnelSpan,
  type RecapZoneKind,
  type RecapZoneSpan,
  type RiderTrackCut,
} from './recapScene.js';
import type { RouteArea, RoutePoint } from './schemas.js';

// ───────────────────────── 截斷 ─────────────────────────

/** 偵測用的取樣間隔：每位車手的序列先對齊到這個格點 */
export const RECAP_CUT_STEP_MS = 5000;
/** 超過這麼久沒有新樣本，該格點視為沒有資料（斷訊） */
export const RECAP_CUT_MAX_GAP_MS = 30_000;
/** 爬坡超速要連續這麼久才算，避免單點 GPS 跳動 */
export const RECAP_CUT_CLIMB_SUSTAIN_MS = 20_000;

export interface CutSample {
  /** epoch ms */
  t: number;
  /** 路線里程；沒有路線或偏離為 null（該筆不參與判定） */
  distM: number | null;
  speedKph: number | null;
}

export interface CutRiderInput {
  riderId: string;
  /** 依 t 排序 */
  samples: readonly CutSample[];
}

interface GridPoint {
  t: number;
  distM: number | null;
  speedKph: number | null;
}

/** 把序列對齊到固定格點：distM 在前後兩筆都不超過斷訊上限時線性內插，速度取前一筆 */
function alignToGrid(samples: readonly CutSample[], t0: number, t1: number): GridPoint[] {
  const out: GridPoint[] = [];
  let k = 0;
  for (let t = t0; t <= t1; t += RECAP_CUT_STEP_MS) {
    while (k + 1 < samples.length && samples[k + 1]!.t <= t) k++;
    const a = samples[k];
    if (!a || a.t > t || t - a.t > RECAP_CUT_MAX_GAP_MS) {
      out.push({ t, distM: null, speedKph: null });
      continue;
    }
    const b = samples[k + 1];
    let distM = a.distM;
    if (a.distM !== null && b && b.distM !== null && b.t > a.t && b.t - a.t <= RECAP_CUT_MAX_GAP_MS) {
      distM = a.distM + ((b.distM - a.distM) * (t - a.t)) / (b.t - a.t);
    }
    out.push({ t, distM, speedKph: a.speedKph });
  }
  return out;
}

/** 依里程取坡度的函式（二分搜尋）；沒有路線時給 () => 0 */
export function gradeLookup(points: readonly Pick<RoutePoint, 'distM' | 'gradePct'>[]): (distM: number) => number {
  return (distM) => {
    if (points.length === 0) return 0;
    let lo = 0;
    let hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (points[mid]!.distM <= distM) lo = mid;
      else hi = mid - 1;
    }
    return points[lo]!.gradePct;
  };
}

/**
 * 每位車手的軌跡在哪裡結束（epoch ms；null = 完整保留）。
 *
 * 判定（所有條件同時成立才算）：
 *   落後主集團 > RECAP_VEHICLE_BEHIND_M，而且速度不合理：
 *     - 坡度 ≥ RECAP_VEHICLE_CLIMB_GRADE_PCT 的路段 > RECAP_VEHICLE_CLIMB_KPH，連續 RECAP_CUT_CLIMB_SUSTAIN_MS；
 *     - 或任何路段連續 RECAP_VEHICLE_SUSTAIN_MS > RECAP_VEHICLE_ANY_KPH。
 * 異常起點 = 該段超速開始的格點。
 * 截斷點：從異常起點往前，找最後一段 ≥ RECAP_STILL_MIN_MS、速度 < RECAP_STILL_MAX_KPH 的靜止，從靜止開始處截斷；
 *   靜止之前必須先有移動（排除起點前的等待），找不到就從異常起點截斷。
 * 沒有路線里程的樣本不參與判定（無法知道落後多少、坡度多少）。
 */
export function computeTrackCuts(
  riders: readonly CutRiderInput[],
  gradeAt: (distM: number) => number,
): RiderTrackCut[] {
  const withSamples = riders.filter((r) => r.samples.length > 0);
  if (withSamples.length === 0) return riders.map((r) => ({ riderId: r.riderId, trackEndsAt: null }));
  const t0 = Math.min(...withSamples.map((r) => r.samples[0]!.t));
  const t1 = Math.max(...withSamples.map((r) => r.samples[r.samples.length - 1]!.t));
  const grids = new Map<string, GridPoint[]>();
  for (const r of withSamples) grids.set(r.riderId, alignToGrid(r.samples, t0, t1));
  const steps = grids.values().next().value!.length;

  // 每個格點的主集團前緣里程（人數最多的一群；同樣多取最前面）
  const mainLead: (number | null)[] = [];
  for (let i = 0; i < steps; i++) {
    const present = [...grids.entries()]
      .map(([riderId, g]) => ({ riderId, routeDistM: g[i]!.distM }))
      .filter((p): p is { riderId: string; routeDistM: number } => p.routeDistM !== null);
    const main = computeGroups(present).find((g) => g.label === '主集團');
    mainLead.push(main ? main.leadRouteDistM : null);
  }

  const cuts = new Map<string, number | null>();
  for (const [riderId, g] of grids) cuts.set(riderId, cutOne(g, mainLead, gradeAt));
  return riders.map((r) => ({ riderId: r.riderId, trackEndsAt: cuts.get(r.riderId) ?? null }));
}

function cutOne(grid: readonly GridPoint[], mainLead: readonly (number | null)[], gradeAt: (distM: number) => number): number | null {
  const sustainAnyN = Math.ceil(RECAP_VEHICLE_SUSTAIN_MS / RECAP_CUT_STEP_MS);
  const sustainClimbN = Math.ceil(RECAP_CUT_CLIMB_SUSTAIN_MS / RECAP_CUT_STEP_MS);
  let anyRun = 0;
  let climbRun = 0;
  let onset: number | null = null; // grid index
  for (let i = 0; i < grid.length; i++) {
    const p = grid[i]!;
    const v = p.speedKph;
    if (v === null || p.distM === null) {
      anyRun = 0;
      climbRun = 0;
      continue;
    }
    anyRun = v > RECAP_VEHICLE_ANY_KPH ? anyRun + 1 : 0;
    const climbing = gradeAt(p.distM) >= RECAP_VEHICLE_CLIMB_GRADE_PCT && v > RECAP_VEHICLE_CLIMB_KPH;
    climbRun = climbing ? climbRun + 1 : 0;
    const lead = mainLead[i];
    const behind = lead === null || lead === undefined ? 0 : lead - p.distM;
    if (behind <= RECAP_VEHICLE_BEHIND_M) continue;
    // 持續 N 格才算：run 長度是「連續格數」，持續時間 = (N - 1) × 間隔，所以門檻用 N 格以上
    if (anyRun > sustainAnyN) {
      onset = i - anyRun + 1;
      break;
    }
    if (climbRun > sustainClimbN) {
      onset = i - climbRun + 1;
      break;
    }
  }
  if (onset === null) return null;

  // 往前找最後一段長時間靜止
  const stillMinN = Math.ceil(RECAP_STILL_MIN_MS / RECAP_CUT_STEP_MS);
  let end = onset - 1; // 靜止段的最後一格
  while (end >= 0) {
    const v = grid[end]!.speedKph;
    if (v !== null && v < RECAP_STILL_MAX_KPH) {
      let start = end;
      while (start - 1 >= 0 && grid[start - 1]!.speedKph !== null && grid[start - 1]!.speedKph! < RECAP_STILL_MAX_KPH) start--;
      const len = end - start + 1;
      const movedBefore = grid.slice(0, start).some((q) => q.speedKph !== null && q.speedKph >= RECAP_STILL_MAX_KPH);
      if (len >= stillMinN && movedBefore) return grid[start]!.t;
      end = start - 1;
    } else {
      end--;
    }
  }
  return grid[onset]!.t;
}

// ───────────────────────── 登山王 ─────────────────────────

/** 抵達最高點的判定：里程至少到最高點前這麼多公尺（終點端點的 GPS 誤差），而且實際距離小於 RECAP_KOM_REACH_RADIUS_M */
export const RECAP_KOM_REACH_TOL_M = 50;
export const RECAP_KOM_REACH_RADIUS_M = 100;

export interface KomTrackPoint {
  t: number;
  lat: number;
  lng: number;
  distM: number | null;
}

/** 路線最高點；沒有海拔或太平（最高點比起點高不到 RECAP_KOM_MIN_RISE_M）回 null */
export function routeSummit(points: readonly RoutePoint[]): RecapKomBoard['summit'] | null {
  let best: RoutePoint | null = null;
  for (const p of points) if (p.eleM !== null && (best === null || p.eleM > best.eleM!)) best = p;
  const startEle = points.find((p) => p.eleM !== null)?.eleM ?? null;
  if (!best || startEle === null || best.eleM! - startEle < RECAP_KOM_MIN_RISE_M) return null;
  return { lat: best.lat, lng: best.lng, eleM: best.eleM!, distM: best.distM };
}

/**
 * 登山王：依「軌跡第一次到達最高點附近」的先後排名（到達時刻用前一點內插）。軌跡必須是已截斷的（截斷之後才到的人不會出現）。
 * 同一時刻以 riderId 排序，結果才穩定。
 */
export function computeKomBoard(
  points: readonly RoutePoint[] | null,
  tracks: readonly { riderId: string; points: readonly KomTrackPoint[] }[],
  maxEntries: number,
): RecapKomBoard | null {
  if (!points) return null;
  const summit = routeSummit(points);
  if (!summit) return null;
  const entries: { riderId: string; reachedAt: number }[] = [];
  for (const tr of tracks) {
    const threshold = summit.distM - RECAP_KOM_REACH_TOL_M;
    const i = tr.points.findIndex((p) => p.distM !== null && p.distM >= threshold && haversineM(p, summit) < RECAP_KOM_REACH_RADIUS_M);
    if (i < 0) continue;
    const hit = tr.points[i]!;
    // 軌跡只有幾秒一筆：用前一點內插「里程剛好達到門檻」的時刻，同一個取樣格內的先後才分得出來
    const prev = tr.points[i - 1];
    let reachedAt = hit.t;
    if (prev && prev.distM !== null && hit.distM !== null && prev.distM < threshold && hit.distM > prev.distM && hit.t - prev.t <= 30_000) {
      reachedAt = Math.round(prev.t + ((threshold - prev.distM) / (hit.distM - prev.distM)) * (hit.t - prev.t));
    }
    entries.push({ riderId: tr.riderId, reachedAt });
  }
  entries.sort((a, b) => a.reachedAt - b.reachedAt || a.riderId.localeCompare(b.riderId));
  return { summit, entries: entries.slice(0, maxEntries) };
}

// ───────────────────────── 地名 ─────────────────────────

/** 鄉鎮市區名去掉最後一個「區、鄉、鎮、市」字；只剩一個字時不去 */
export function stripTownshipSuffix(name: string): string {
  const n = name.trim();
  return n.length > 1 && /[區鄉鎮市]$/.test(n) ? n.slice(0, -1) : n;
}

export interface LandmarkDef {
  name: string;
  lat: number;
  lng: number;
  /** 路線經過距離這個點 radiusM 內才算 */
  radiusM: number;
  priority: number;
}

export const RECAP_TOWNSHIP_PRIORITY = 10;

/** 點到路線折線的最近距離與該處里程（局部平面近似；路線點很多時仍是線性掃描，一次一個地名） */
export function nearestOnRoute(points: readonly RoutePoint[], pos: LatLng): { distM: number; offM: number } | null {
  if (points.length === 0) return null;
  if (points.length === 1) return { distM: points[0]!.distM, offM: haversineM(points[0]!, pos) };
  const mLat = 111_320;
  const mLng = 111_320 * Math.cos((pos.lat * Math.PI) / 180);
  let best: { distM: number; offM: number } | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const ax = (a.lng - pos.lng) * mLng;
    const ay = (a.lat - pos.lat) * mLat;
    const bx = (b.lng - pos.lng) * mLng;
    const by = (b.lat - pos.lat) * mLat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const off = Math.hypot(ax + dx * t, ay + dy * t);
    if (best === null || off < best.offM) best = { distM: a.distM + (b.distM - a.distM) * t, offM: off };
  }
  return best;
}

/**
 * 地名大字。landmark（路線經過觸發半徑內，distM = 路線上最近點的里程）優先；
 * township 用沿線鄉鎮市區（去字尾，distM = 進入該區的里程）。
 * 同一個名字同時是 landmark 和 township 時只留 landmark；同名的多筆 landmark 只留里程最前的。依 distM 排序。
 */
export function buildPlaces(
  points: readonly RoutePoint[],
  areas: readonly RouteArea[],
  landmarks: readonly LandmarkDef[],
): RecapPlaceTitle[] {
  const out: RecapPlaceTitle[] = [];
  const landmarkNames = new Set(landmarks.map((l) => l.name));
  // 同名的多筆（全台有好幾個鯉魚潭）只留里程最前的一筆
  const hits = new Map<string, RecapPlaceTitle>();
  for (const l of landmarks) {
    const hit = nearestOnRoute(points, l);
    if (!hit || hit.offM > l.radiusM) continue;
    const place: RecapPlaceTitle = { name: l.name, kind: 'landmark', distM: Math.round(hit.distM), lat: l.lat, lng: l.lng, priority: l.priority };
    const prev = hits.get(l.name);
    if (!prev || place.distM < prev.distM) hits.set(l.name, place);
  }
  out.push(...hits.values());
  const seen = new Set<string>();
  for (const a of [...areas].sort((x, y) => x.startDistM - y.startDistM)) {
    const name = stripTownshipSuffix(a.name);
    if (landmarkNames.has(name) || seen.has(name)) continue;
    seen.add(name);
    const at = nearestPointAtDist(points, a.startDistM);
    if (!at) continue;
    out.push({ name, kind: 'township', distM: Math.round(a.startDistM), lat: at.lat, lng: at.lng, priority: RECAP_TOWNSHIP_PRIORITY });
  }
  return out.sort((a, b) => a.distM - b.distM || b.priority - a.priority);
}

function nearestPointAtDist(points: readonly RoutePoint[], distM: number): LatLng | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM < distM) lo = mid + 1;
    else hi = mid;
  }
  const p = points[lo]!;
  return { lat: p.lat, lng: p.lng };
}

// ───────────────────────── 軌跡功率與抽稀 ─────────────────────────

/** 單側平均視窗上限（毫秒）：避免斷訊時把很久以前的功率平均進來 */
export const RECAP_TRACK_POWER_MAX_HALF_MS = 15_000;

export interface RawTrackPoint {
  t: number;
  lat: number;
  lng: number;
  distM: number | null;
}

export interface TrackPowerSample {
  t: number;
  powerW: number | null;
  powerEstimated: boolean;
}

/**
 * 抽稀軌跡並附上每個保留點所代表區間的平均功率。
 * - 抽稀規則：相鄰兩點至少隔 minStepMs，第一與最後一點必保留。
 * - shareMetrics 為 false：全部 powerW 為 null、powerEstimated 為 false。
 * - 區間為前後保留點的中點 [lo, hi)（最後一點閉區間），單側不超過 maxHalfWindowMs；
 *   區間內無有效功率為 null，不造假；只要含估算樣本即標 powerEstimated: true。
 */
export function attachAndThinTrack(
  rawPoints: readonly RawTrackPoint[],
  powerSamples: readonly TrackPowerSample[],
  opts: { minStepMs: number; shareMetrics: boolean; maxHalfWindowMs?: number },
): RecapSceneTrackPoint[] {
  if (rawPoints.length === 0) return [];
  const kept: RawTrackPoint[] = [];
  for (const p of rawPoints) {
    const last = kept[kept.length - 1];
    if (!last || p.t - last.t >= opts.minStepMs) kept.push(p);
  }
  const end = rawPoints[rawPoints.length - 1]!;
  if (kept[kept.length - 1] !== end) kept.push(end);

  if (!opts.shareMetrics) {
    return kept.map((p) => ({ t: p.t, lat: p.lat, lng: p.lng, distM: p.distM, powerW: null, powerEstimated: false }));
  }

  const maxHalf = opts.maxHalfWindowMs ?? RECAP_TRACK_POWER_MAX_HALF_MS;
  const out: RecapSceneTrackPoint[] = [];
  let j = 0;
  for (let k = 0; k < kept.length; k++) {
    const cur = kept[k]!;
    const lo = k === 0 ? cur.t - maxHalf : Math.max((kept[k - 1]!.t + cur.t) / 2, cur.t - maxHalf);
    const hi = k === kept.length - 1 ? cur.t + maxHalf : Math.min((cur.t + kept[k + 1]!.t) / 2, cur.t + maxHalf);
    const inclusiveHi = k === kept.length - 1;
    while (j < powerSamples.length && powerSamples[j]!.t < lo) j++;
    let m = j;
    let sum = 0;
    let count = 0;
    let estimated = false;
    while (m < powerSamples.length) {
      const s = powerSamples[m]!;
      if (inclusiveHi ? s.t > hi : s.t >= hi) break;
      if (s.powerW !== null) {
        sum += s.powerW;
        count++;
        if (s.powerEstimated) estimated = true;
      }
      m++;
    }
    j = m;
    out.push({
      t: cur.t,
      lat: cur.lat,
      lng: cur.lng,
      distM: cur.distM,
      powerW: count > 0 ? Math.round(sum / count) : null,
      powerEstimated: count > 0 ? estimated : false,
    });
  }
  return out;
}

// ───────────────────────── 周邊物件：投影（含左右正負）與挑選 ─────────────────────────

const M_PER_DEG_LAT = 111_320;

export interface RouteSideHit {
  /** 路線上最近點的里程（公尺） */
  distM: number;
  /** 離路線的距離（公尺，非負） */
  offM: number;
  /** 橫向距離（公尺）：正值在前進方向右側，負值在左側 */
  sideM: number;
}

function unitTangent(points: readonly CorridorVertex[], segIdx: number, mLng: number): { ux: number; uy: number } | null {
  const a = points[segIdx]!;
  const b = points[segIdx + 1]!;
  const dx = (b.lng - a.lng) * mLng;
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy);
  return len > 1e-6 ? { ux: dx / len, uy: dy / len } : null;
}

function projectOntoSegmentWithSide(
  points: readonly CorridorVertex[],
  segIdx: number,
  pos: LatLng,
  mLng: number,
): RouteSideHit {
  const a = points[segIdx]!;
  const b = points[segIdx + 1]!;
  const ax = (a.lng - pos.lng) * mLng;
  const ay = (a.lat - pos.lat) * M_PER_DEG_LAT;
  const bx = (b.lng - pos.lng) * mLng;
  const by = (b.lat - pos.lat) * M_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  // 由最近點 Q 指向物件 pos 的向量
  const vx = -(ax + dx * t);
  const vy = -(ay + dy * t);
  const offM = Math.hypot(vx, vy);

  let fx = dx;
  let fy = dy;
  if (t === 0 && segIdx > 0) {
    const prevU = unitTangent(points, segIdx - 1, mLng);
    const curU = unitTangent(points, segIdx, mLng);
    if (prevU && curU && Math.hypot(prevU.ux + curU.ux, prevU.uy + curU.uy) > 1e-3) {
      fx = prevU.ux + curU.ux;
      fy = prevU.uy + curU.uy;
    }
  } else if (t === 1 && segIdx < points.length - 2) {
    const curU = unitTangent(points, segIdx, mLng);
    const nextU = unitTangent(points, segIdx + 1, mLng);
    if (curU && nextU && Math.hypot(curU.ux + nextU.ux, curU.uy + nextU.uy) > 1e-3) {
      fx = curU.ux + nextU.ux;
      fy = curU.uy + nextU.uy;
    }
  }
  // 局部平面東(+x)北(+y)中，前進方向 (fx, fy) 的右手法向量為 (fy, -fx)
  const rightDot = fy * vx - fx * vy;
  const sideM = offM === 0 ? 0 : rightDot >= 0 ? offM : -offM;
  return { distM: a.distM + (b.distM - a.distM) * t, offM, sideM };
}

/** 計算點到路線最近點的里程與左右橫向距離（正值在右側，負值在左側） */
export function projectFeatureOntoRoute(points: readonly CorridorVertex[], pos: LatLng): RouteSideHit | null {
  if (points.length === 0) return null;
  if (points.length === 1) {
    const d = haversineM(points[0]!, pos);
    return { distM: points[0]!.distM, offM: d, sideM: d };
  }
  const mLng = M_PER_DEG_LAT * Math.cos((pos.lat * Math.PI) / 180);
  let best: RouteSideHit | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const hit = projectOntoSegmentWithSide(points, i, pos, mLng);
    if (
      best === null ||
      hit.offM < best.offM - 0.5 ||
      (Math.abs(hit.offM - best.offM) <= 0.5 && hit.distM < best.distM)
    ) {
      best = hit;
    }
  }
  return best;
}

/** 帶空間格子的路線投影索引（供大量近景建物快速查詢；遠景自動退回線性掃描） */
export class RouteSideIndex {
  private readonly cells = new Map<string, number[]>();
  private readonly kx: number;

  constructor(
    private readonly points: readonly CorridorVertex[],
    private readonly cellM = 300,
  ) {
    const lat0 = points.length ? points[0]!.lat : 0;
    this.kx = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG_LAT;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const x0 = Math.floor((Math.min(a.lng, b.lng) * this.kx) / cellM);
      const x1 = Math.floor((Math.max(a.lng, b.lng) * this.kx) / cellM);
      const y0 = Math.floor((Math.min(a.lat, b.lat) * M_PER_DEG_LAT) / cellM);
      const y1 = Math.floor((Math.max(a.lat, b.lat) * M_PER_DEG_LAT) / cellM);
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = `${x},${y}`;
          const list = this.cells.get(key);
          if (list) list.push(i);
          else this.cells.set(key, [i]);
        }
      }
    }
  }

  locate(pos: LatLng, maxOffsetM: number): RouteSideHit | null {
    if (this.points.length < 2) return projectFeatureOntoRoute(this.points, pos);
    const r = Math.ceil(maxOffsetM / this.cellM);
    if (r > 6) {
      const hit = projectFeatureOntoRoute(this.points, pos);
      return hit && hit.offM <= maxOffsetM ? hit : null;
    }
    const cx = Math.floor((pos.lng * this.kx) / this.cellM);
    const cy = Math.floor((pos.lat * M_PER_DEG_LAT) / this.cellM);
    const mLng = M_PER_DEG_LAT * Math.cos((pos.lat * Math.PI) / 180);
    const seen = new Set<number>();
    let best: RouteSideHit | null = null;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const list = this.cells.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (const i of list) {
          if (seen.has(i)) continue;
          seen.add(i);
          const hit = projectOntoSegmentWithSide(this.points, i, pos, mLng);
          if (hit.offM > maxOffsetM) continue;
          if (
            best === null ||
            hit.offM < best.offM - 0.5 ||
            (Math.abs(hit.offM - best.offM) <= 0.5 && hit.distM < best.distM)
          ) {
            best = hit;
          }
        }
      }
    }
    return best;
  }
}

export interface FeatureCandidate extends RecapSceneFeature {
  /** 建物約略面積（平方公尺），僅用於挑選排序，不會輸出到 RecapSceneFeature */
  areaM2?: number | null;
}

const GENERIC_BUILDING_KINDS = new Set<RecapFeatureKind>(['house', 'apartment', 'shed']);
const FAR_FEATURE_KINDS = new Set<RecapFeatureKind>(['peak', 'lighthouse', 'viewpoint', 'tower', 'wind_turbine']);

/** 周邊物件重要性分數：專屬素材 > 地標／燈塔 > 有名山峰 > 觀景點／高塔 > 店家廟宇 > 一般建物 */
export function featureImportance(f: FeatureCandidate): number {
  if (f.assetId) return 1000;
  const off = Math.abs(f.sideM);
  switch (f.kind) {
    case 'landmark':
      return 920;
    case 'lighthouse':
      return 900;
    case 'salt_pile':
      return 880;
    case 'wind_turbine':
      return 660 + (f.heightM ? Math.min(30, f.heightM / 3) : 0) - Math.min(50, off / 100);
    case 'aquaculture':
      return 500 + (f.areaM2 ? Math.min(40, f.areaM2 / 2500) : 0) - Math.min(40, off / 15);
    case 'peak':
      return 760 + (f.name ? 110 : 0) + (f.eleM !== null ? Math.min(80, Math.max(0, f.eleM / 50)) : 0) - Math.min(60, off / 250);
    case 'viewpoint':
      return 720 + (f.name ? 50 : 0) - Math.min(40, off / 400);
    case 'tower':
      return 680 + (f.name ? 50 : 0) + (f.heightM ? Math.min(40, f.heightM / 5) : 0) - Math.min(40, off / 400);
    case 'betel_nut_stand':
      return 630 - Math.min(30, off / 10);
    case 'convenience_store':
      return 610 - Math.min(30, off / 10);
    case 'temple':
    case 'church':
    case 'place_of_worship':
      return 590 + (f.name ? 20 : 0) - Math.min(30, off / 10);
    case 'traffic_signal':
      return 400 - Math.min(30, off);
    case 'street_lamp':
      return 300 - Math.min(30, off);
    case 'gas_station':
      return 540 - Math.min(30, off / 10);
    case 'train_station':
      return 700 + (f.name ? 40 : 0) - Math.min(40, off / 10);
    case 'school':
      return 520 + (f.name ? 20 : 0) - Math.min(30, off / 10);
    case 'apartment':
      return 340 + (f.heightM ? Math.min(40, f.heightM) : 0) + (f.areaM2 ? Math.min(30, f.areaM2 / 100) : 0) - Math.min(40, off / 6);
    case 'house':
      return 260 + (f.areaM2 ? Math.min(30, f.areaM2 / 50) : 0) - Math.min(40, off / 6);
    case 'shed':
      return 230 + (f.areaM2 ? Math.min(25, f.areaM2 / 50) : 0) - Math.min(40, off / 6);
  }
}

const stripFeature = (f: FeatureCandidate): RecapSceneFeature => ({
  kind: f.kind,
  lat: f.lat,
  lng: f.lng,
  distM: f.distM,
  sideM: f.sideM,
  name: f.name,
  heightM: f.heightM,
  eleM: f.eleM,
  assetId: f.assetId,
});

/**
 * 依重要性與沿線空間分布挑選物件，總數不超過 maxCount。
 * 路線依里程分成等距桶，採跨桶輪流（round-robin）挑選，避免市區把配額全吃掉。
 */
export function selectSceneFeatures(
  candidates: readonly FeatureCandidate[],
  routeLengthM: number,
  maxCount = RECAP_FEATURE_MAX_COUNT,
): RecapSceneFeature[] {
  if (candidates.length === 0 || maxCount <= 0) return [];
  const chosen: FeatureCandidate[] = [];
  const rest: FeatureCandidate[] = [];
  for (const c of candidates) {
    if (c.assetId) chosen.push(c);
    else rest.push(c);
  }
  chosen.sort((a, b) => featureImportance(b) - featureImportance(a) || a.distM - b.distM);
  if (chosen.length >= maxCount) {
    return chosen.slice(0, maxCount).map(stripFeature).sort((a, b) => a.distM - b.distM || Math.abs(a.sideM) - Math.abs(b.sideM));
  }

  const len = Math.max(1, routeLengthM);
  const numBuckets = Math.min(25, Math.max(1, Math.ceil(len / 2000)));
  const buckets: FeatureCandidate[][] = Array.from({ length: numBuckets }, () => []);
  for (const c of rest) {
    const idx = Math.min(numBuckets - 1, Math.max(0, Math.floor((c.distM / len) * numBuckets)));
    buckets[idx]!.push(c);
  }
  for (const b of buckets) {
    b.sort((a, b2) => featureImportance(b2) - featureImportance(a) || Math.abs(a.sideM) - Math.abs(b2.sideM) || a.distM - b2.distM);
  }

  const maxPeaks = Math.floor(maxCount * 0.25);
  const maxFar = Math.floor(maxCount * 0.35);
  let peaksPicked = chosen.filter((c) => c.kind === 'peak').length;
  let farPicked = chosen.filter((c) => FAR_FEATURE_KINDS.has(c.kind) && Math.abs(c.sideM) > RECAP_FEATURE_MAX_FROM_ROUTE_M).length;

  const isCrowdedBuilding = (c: FeatureCandidate) => {
    if (!GENERIC_BUILDING_KINDS.has(c.kind)) return false;
    return chosen.some(
      (x) =>
        GENERIC_BUILDING_KINDS.has(x.kind) &&
        Math.abs(x.distM - c.distM) < 25 &&
        Math.sign(x.sideM) === Math.sign(c.sideM) &&
        Math.abs(x.sideM - c.sideM) < 30,
    );
  };

  // 第一輪：跨桶輪流挑選，並限制遠景與山峰配額不擠壓近景物件
  const deferred: FeatureCandidate[][] = Array.from({ length: numBuckets }, () => []);
  const cursors = new Array<number>(numBuckets).fill(0);
  while (chosen.length < maxCount) {
    let progressed = false;
    for (let bi = 0; bi < numBuckets && chosen.length < maxCount; bi++) {
      const b = buckets[bi]!;
      while (cursors[bi]! < b.length) {
        const c = b[cursors[bi]!]!;
        cursors[bi]!++;
        const isFar = FAR_FEATURE_KINDS.has(c.kind) && Math.abs(c.sideM) > RECAP_FEATURE_MAX_FROM_ROUTE_M;
        if ((c.kind === 'peak' && peaksPicked >= maxPeaks) || (isFar && farPicked >= maxFar) || isCrowdedBuilding(c)) {
          deferred[bi]!.push(c);
          continue;
        }
        chosen.push(c);
        if (c.kind === 'peak') peaksPicked++;
        if (isFar) farPicked++;
        progressed = true;
        break;
      }
    }
    if (!progressed) break;
  }

  // 第二輪：若還有名額（例如全是山峰的純山區），從保留候選依桶輪流補齊
  const defCursors = new Array<number>(numBuckets).fill(0);
  while (chosen.length < maxCount) {
    let progressed = false;
    for (let bi = 0; bi < numBuckets && chosen.length < maxCount; bi++) {
      const b = deferred[bi]!;
      while (defCursors[bi]! < b.length) {
        const c = b[defCursors[bi]!]!;
        defCursors[bi]!++;
        if (isCrowdedBuilding(c)) continue;
        chosen.push(c);
        progressed = true;
        break;
      }
    }
    if (!progressed) break;
  }

  return chosen
    .map(stripFeature)
    .sort((a, b) => a.distM - b.distM || Math.abs(a.sideM) - Math.abs(b.sideM));
}

/**
 * 篩選路線旁紅綠燈／路燈：去重極近重複點（同種相距 < 8 m），超過上限時沿線分桶平均保留並依里程排序。
 */
export function selectStreetFurniture(
  candidates: readonly RecapStreetFurniture[],
  routeLengthM: number,
  maxCount = RECAP_STREET_FURNITURE_MAX_COUNT,
): RecapStreetFurniture[] {
  if (candidates.length === 0 || maxCount <= 0) return [];
  const sorted = [...candidates].sort((a, b) => a.distM - b.distM || Math.abs(a.sideM) - Math.abs(b.sideM));
  const deduped: RecapStreetFurniture[] = [];
  for (const c of sorted) {
    const tooClose = deduped.some(
      (p) => p.kind === c.kind && Math.abs(p.distM - c.distM) < 8 && haversineM(p, c) < 8,
    );
    if (!tooClose) deduped.push(c);
  }
  if (deduped.length <= maxCount) return deduped;

  const len = Math.max(1, routeLengthM);
  const numBuckets = Math.min(25, Math.max(1, Math.ceil(len / 2000)));
  const buckets: RecapStreetFurniture[][] = Array.from({ length: numBuckets }, () => []);
  for (const c of deduped) {
    const idx = Math.min(numBuckets - 1, Math.max(0, Math.floor((c.distM / len) * numBuckets)));
    buckets[idx]!.push(c);
  }
  for (const b of buckets) {
    b.sort((a, b2) => (a.kind === b2.kind ? Math.abs(a.sideM) - Math.abs(b2.sideM) : a.kind === 'traffic_signal' ? -1 : 1));
  }
  const chosen: RecapStreetFurniture[] = [];
  const cursors = new Array<number>(numBuckets).fill(0);
  while (chosen.length < maxCount) {
    let progressed = false;
    for (let bi = 0; bi < numBuckets && chosen.length < maxCount; bi++) {
      const b = buckets[bi]!;
      const idx = cursors[bi]!;
      if (idx < b.length) {
        chosen.push(b[idx]!);
        cursors[bi] = idx + 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return chosen.sort((a, b) => a.distM - b.distM || Math.abs(a.sideM) - Math.abs(b.sideM));
}

// ───────────────────────── 地區分類 zones ─────────────────────────

/** 地區分類的基礎切窗長度（公尺） */
export const RECAP_ZONE_WINDOW_M = 500;
/** 地區分類最小段落長度（公尺），短於此長度併入相鄰段 */
export const RECAP_ZONE_MIN_SPAN_M = 1000;
/** 距離海岸線多少公尺內視為靠海 */
export const RECAP_ZONE_COAST_MAX_DIST_M = 1200;
/** 靠海判定最高海拔（公尺，含海濱懸崖公路） */
export const RECAP_ZONE_COAST_MAX_ELE_M = 120;
/** 高海拔直接歸山區 */
export const RECAP_ZONE_MOUNTAIN_HIGH_ELE_M = 800;
/** 中海拔且非市區歸山區 */
export const RECAP_ZONE_MOUNTAIN_MID_ELE_M = 400;
/** 中海拔加爬坡直接歸山區 */
export const RECAP_ZONE_MOUNTAIN_CLIMB_ELE_M = 350;
export const RECAP_ZONE_MOUNTAIN_CLIMB_GRADE_PCT = 3.5;
/** 陡坡丘陵歸山區 */
export const RECAP_ZONE_MOUNTAIN_STEEP_GRADE_PCT = 4.0;
/** 近景市區建物與 POI 每公里加權密度門檻 */
export const RECAP_ZONE_URBAN_DENSITY_PER_KM = 15;

export interface ZoneFeatureHint {
  distM: number;
  kind: RecapFeatureKind;
}

const URBAN_FEATURE_WEIGHT: Partial<Record<RecapFeatureKind, number>> = {
  apartment: 2,
  convenience_store: 2,
  school: 2,
  house: 1,
  gas_station: 1,
  temple: 1,
  church: 1,
  place_of_worship: 1,
  betel_nut_stand: 1,
};

function pointToPolylineDistM(pos: LatLng, polylines: readonly (readonly LatLng[])[]): number {
  const mLng = M_PER_DEG_LAT * Math.cos((pos.lat * Math.PI) / 180);
  let best = Infinity;
  for (const line of polylines) {
    if (line.length === 0) continue;
    if (line.length === 1) {
      const d = haversineM(pos, line[0]!);
      if (d < best) best = d;
      continue;
    }
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const ax = (a.lng - pos.lng) * mLng;
      const ay = (a.lat - pos.lat) * M_PER_DEG_LAT;
      const bx = (b.lng - pos.lng) * mLng;
      const by = (b.lat - pos.lat) * M_PER_DEG_LAT;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + dx * t, ay + dy * t);
      if (d < best) best = d;
    }
  }
  return best;
}

function interpolateRoutePoint(points: readonly RoutePoint[], distM: number): { lat: number; lng: number; eleM: number | null; gradePct: number } {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  const span = b.distM - a.distM;
  const t = span > 0 ? Math.max(0, Math.min(1, (distM - a.distM) / span)) : 0;
  const eleM = a.eleM !== null && b.eleM !== null ? a.eleM + (b.eleM - a.eleM) * t : (a.eleM ?? b.eleM);
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lng: a.lng + (b.lng - a.lng) * t,
    eleM,
    gradePct: a.gradePct,
  };
}

/**
 * 依里程將路線分段為 mountain、urban、plain、coast，涵蓋整條路線 [0, totalDistM]、
 * 不重疊且不碎裂（除整條路線短於 minSpanM 外，每段長度皆 ≥ minSpanM）。
 */
export function classifyRouteZones(
  points: readonly RoutePoint[],
  nearFeatures: readonly ZoneFeatureHint[],
  coastPolylines: readonly (readonly LatLng[])[] = [],
  minSpanM = RECAP_ZONE_MIN_SPAN_M,
): RecapZoneSpan[] {
  if (points.length < 2) return [];
  const total = points[points.length - 1]!.distM;
  if (total <= 0) return [];
  const totalRounded = Math.round(total);
  if (totalRounded <= 0) return [];

  const nWin = total < minSpanM ? 1 : Math.max(1, Math.round(total / RECAP_ZONE_WINDOW_M));
  const winLen = total / nWin;

  // 依里程排序特徵以便滑動統計
  const weighted = nearFeatures
    .map((f) => ({ distM: f.distM, w: URBAN_FEATURE_WEIGHT[f.kind] ?? 0 }))
    .filter((f) => f.w > 0)
    .sort((a, b) => a.distM - b.distM);

  const raw: RecapZoneSpan[] = [];
  for (let i = 0; i < nWin; i++) {
    const fromDistM = i * winLen;
    const toDistM = i === nWin - 1 ? total : (i + 1) * winLen;
    const midDist = (fromDistM + toDistM) / 2;

    // 收集此視窗內與中點的海拔與坡度
    let eleSum = 0;
    let eleN = 0;
    let gradeSum = 0;
    let gradeN = 0;
    for (const p of points) {
      if (p.distM >= fromDistM && p.distM <= toDistM) {
        if (p.eleM !== null) {
          eleSum += p.eleM;
          eleN++;
        }
        gradeSum += Math.abs(p.gradePct);
        gradeN++;
      }
    }
    const midPt = interpolateRoutePoint(points, midDist);
    if (eleN === 0 && midPt.eleM !== null) {
      eleSum = midPt.eleM;
      eleN = 1;
    }
    if (gradeN === 0) {
      gradeSum = Math.abs(midPt.gradePct);
      gradeN = 1;
    }
    const avgEleM = eleN > 0 ? eleSum / eleN : null;
    const avgAbsGradePct = gradeN > 0 ? gradeSum / gradeN : 0;

    // 市區建物與 POI 密度（±250 m 緩衝避免邊界抖動）
    const dLo = Math.max(0, fromDistM - 250);
    const dHi = Math.min(total, toDistM + 250);
    const spanKm = Math.max(0.25, (dHi - dLo) / 1000);
    let wSum = 0;
    for (const f of weighted) {
      if (f.distM < dLo) continue;
      if (f.distM > dHi) break;
      wSum += f.w;
    }
    const urbanDensity = wSum / spanKm;

    const coastDistM = coastPolylines.length > 0 ? pointToPolylineDistM(midPt, coastPolylines) : Infinity;

    let zone: RecapZoneKind = 'plain';
    if (
      coastDistM <= RECAP_ZONE_COAST_MAX_DIST_M &&
      (avgEleM === null || avgEleM <= RECAP_ZONE_COAST_MAX_ELE_M) &&
      urbanDensity < RECAP_ZONE_URBAN_DENSITY_PER_KM * 2
    ) {
      zone = 'coast';
    } else if (
      (avgEleM !== null && avgEleM >= RECAP_ZONE_MOUNTAIN_HIGH_ELE_M) ||
      (avgEleM !== null && avgEleM >= RECAP_ZONE_MOUNTAIN_CLIMB_ELE_M && avgAbsGradePct >= RECAP_ZONE_MOUNTAIN_CLIMB_GRADE_PCT)
    ) {
      zone = 'mountain';
    } else if (urbanDensity >= RECAP_ZONE_URBAN_DENSITY_PER_KM) {
      zone = 'urban';
    } else if (
      (avgEleM !== null && avgEleM >= RECAP_ZONE_MOUNTAIN_MID_ELE_M) ||
      avgAbsGradePct >= RECAP_ZONE_MOUNTAIN_STEEP_GRADE_PCT
    ) {
      zone = 'mountain';
    }
    raw.push({ fromDistM, toDistM, zone });
  }

  const mergeSame = (list: RecapZoneSpan[]): RecapZoneSpan[] => {
    const out: RecapZoneSpan[] = [];
    for (const s of list) {
      const last = out[out.length - 1];
      if (last && last.zone === s.zone) last.toDistM = s.toDistM;
      else out.push({ ...s });
    }
    return out;
  };

  let spans = mergeSame(raw);
  // 將短於 minSpanM 的碎段吸收進相鄰段
  while (spans.length > 1) {
    let shortestIdx = -1;
    let shortestLen = Infinity;
    for (let i = 0; i < spans.length; i++) {
      const len = spans[i]!.toDistM - spans[i]!.fromDistM;
      if (len < minSpanM && len < shortestLen) {
        shortestLen = len;
        shortestIdx = i;
      }
    }
    if (shortestIdx < 0) break;
    const prev = spans[shortestIdx - 1];
    const next = spans[shortestIdx + 1];
    if (prev && next && prev.zone === next.zone) {
      spans[shortestIdx]!.zone = prev.zone;
    } else if (prev && next) {
      const prevLen = prev.toDistM - prev.fromDistM;
      const nextLen = next.toDistM - next.fromDistM;
      spans[shortestIdx]!.zone = prevLen >= nextLen ? prev.zone : next.zone;
    } else if (prev) {
      spans[shortestIdx]!.zone = prev.zone;
    } else if (next) {
      spans[shortestIdx]!.zone = next.zone;
    }
    spans = mergeSame(spans);
  }

  // 四捨五入並維持嚴格銜接 [0, totalRounded]
  const rounded: RecapZoneSpan[] = spans.map((s, i) => ({
    fromDistM: i === 0 ? 0 : Math.round(s.fromDistM),
    toDistM: i === spans.length - 1 ? totalRounded : Math.round(s.toDistM),
    zone: s.zone,
  }));
  for (let i = 1; i < rounded.length; i++) rounded[i]!.fromDistM = rounded[i - 1]!.toDistM;
  // 若四捨五入造成最後一步微幅低於 minSpanM（整條路線 ≥ minSpanM 時），再合併一次
  let final = mergeSame(rounded.filter((s) => s.toDistM > s.fromDistM));
  while (final.length > 1 && totalRounded >= minSpanM) {
    const idx = final.findIndex((s) => s.toDistM - s.fromDistM < minSpanM);
    if (idx < 0) break;
    const prev = final[idx - 1];
    const next = final[idx + 1];
    final[idx]!.zone =
      prev && next ? (prev.toDistM - prev.fromDistM >= next.toDistM - next.fromDistM ? prev.zone : next.zone) : (prev ?? next)!.zone;
    final = mergeSame(final);
  }
  if (final.length > 0) {
    final[0]!.fromDistM = 0;
    final[final.length - 1]!.toDistM = totalRounded;
  }
  return final;
}

// ───────────────────────── 線狀地標比對（華南路／藍色公路） ─────────────────────────

/** 沿線地標需連續沿著道路走至少這麼長才觸發 */
export const RECAP_LINEAR_LANDMARK_MIN_RUN_M = 500;
/** 路線取樣點離目標道路折線多遠以內算在路上 */
export const RECAP_LINEAR_LANDMARK_MAX_OFFSET_M = 35;
/** 路口短暫斷開不超過此距離仍視為連續 */
export const RECAP_LINEAR_LANDMARK_MAX_GAP_M = 100;
/** 線狀地標沿線取樣間距 */
export const RECAP_LINEAR_LANDMARK_SAMPLE_M = 25;

/**
 * 判斷路線是否有一段連續 ≥ minRunM 沿著指定道路（roadPolylines）行駛。
 * 若成立，回傳進入該段的里程與座標；否則回傳 null。
 */
export function matchLinearLandmark(
  points: readonly CorridorVertex[],
  roadPolylines: readonly (readonly LatLng[])[],
  opts: { minRunM?: number; maxOffsetM?: number; maxGapM?: number; sampleM?: number } = {},
): { distM: number; lat: number; lng: number } | null {
  if (points.length < 2 || roadPolylines.length === 0) return null;
  const minRunM = opts.minRunM ?? RECAP_LINEAR_LANDMARK_MIN_RUN_M;
  const maxOffsetM = opts.maxOffsetM ?? RECAP_LINEAR_LANDMARK_MAX_OFFSET_M;
  const maxGapM = opts.maxGapM ?? RECAP_LINEAR_LANDMARK_MAX_GAP_M;
  const sampleM = opts.sampleM ?? RECAP_LINEAR_LANDMARK_SAMPLE_M;

  // 先用目標道路外框粗篩，加速遠離該區的點
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const line of roadPolylines) {
    for (const p of line) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
  }
  if (!Number.isFinite(minLat)) return null;
  const padDeg = (maxOffsetM + 100) / M_PER_DEG_LAT;
  const samples = sampleAlongRoute(points, sampleM);
  const hits = samples.map((s) => {
    if (s.lat < minLat - padDeg || s.lat > maxLat + padDeg || s.lng < minLng - padDeg * 1.5 || s.lng > maxLng + padDeg * 1.5) {
      return false;
    }
    return pointToPolylineDistM(s, roadPolylines) <= maxOffsetM;
  });

  // 補起不超過 maxGapM 的路口短間斷
  let lastTrue = -1;
  for (let i = 0; i < hits.length; i++) {
    if (hits[i]) {
      if (lastTrue >= 0 && i - lastTrue > 1 && samples[i]!.routeDistM - samples[lastTrue]!.routeDistM <= maxGapM) {
        for (let k = lastTrue + 1; k < i; k++) hits[k] = true;
      }
      lastTrue = i;
    }
  }

  let runStart = -1;
  for (let i = 0; i <= hits.length; i++) {
    if (i < hits.length && hits[i]) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      const runEnd = i - 1;
      const len = samples[runEnd]!.routeDistM - samples[runStart]!.routeDistM;
      if (len >= minRunM) {
        const entry = samples[runStart]!;
        return { distM: Math.round(entry.routeDistM), lat: entry.lat, lng: entry.lng };
      }
      runStart = -1;
    }
  }
  return null;
}

// ───────────────────────── 隧道區間偵測 ─────────────────────────

/** 路線點到隧道 way 中心線的最大容許距離（公尺），兼顧 GPS 誤差與排除平行道路 */
export const RECAP_TUNNEL_MAX_OFFSET_M = 15;
/** 路線方向與隧道 way 方向夾角餘弦門檻（|cos| ≥ 0.80 ≈ 36.9° 以內，正反方向皆算） */
export const RECAP_TUNNEL_MIN_COS_ALIGN = 0.8;
/** 相鄰隧道區間間距不超過此值（且名稱相容）時合併 */
export const RECAP_TUNNEL_MERGE_GAP_M = 30;
/** 隧道偵測沿線取樣間距（公尺） */
export const RECAP_TUNNEL_SAMPLE_M = 5;

export interface TunnelWay {
  name: string | null;
  points: readonly LatLng[];
}

interface PreparedTunnelWay {
  name: string | null;
  points: readonly LatLng[];
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

function prepareTunnelWays(ways: readonly TunnelWay[], maxOffsetM: number): PreparedTunnelWay[] {
  const out: PreparedTunnelWay[] = [];
  const padLat = (maxOffsetM + 50) / M_PER_DEG_LAT;
  for (const w of ways) {
    if (w.points.length < 2) continue;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of w.points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
    if (!Number.isFinite(minLat)) continue;
    const midLat = (minLat + maxLat) / 2;
    const padLng = (maxOffsetM + 50) / Math.max(1000, M_PER_DEG_LAT * Math.cos((midLat * Math.PI) / 180));
    const trimmed = w.name?.trim() || null;
    out.push({
      name: trimmed,
      points: w.points,
      minLat: minLat - padLat,
      maxLat: maxLat + padLat,
      minLng: minLng - padLng,
      maxLng: maxLng + padLng,
    });
  }
  return out;
}

function routePosAndTangentAtDist(
  points: readonly CorridorVertex[],
  distM: number,
): { lat: number; lng: number; ux: number; uy: number } | null {
  if (points.length < 2) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  const span = b.distM - a.distM;
  const t = span > 0 ? Math.max(0, Math.min(1, (distM - a.distM) / span)) : 0;
  const lat = a.lat + (b.lat - a.lat) * t;
  const lng = a.lng + (b.lng - a.lng) * t;
  const mLng = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

  // 取前後數個節點或當前線段計算法向，避免極短重複點造成零向量
  let idxA = lo;
  let idxB = hi;
  while (idxA > 0 && haversineM(points[idxA]!, points[idxB]!) < 2) idxA--;
  while (idxB < points.length - 1 && haversineM(points[idxA]!, points[idxB]!) < 2) idxB++;
  const pa = points[idxA]!;
  const pb = points[idxB]!;
  const dx = (pb.lng - pa.lng) * mLng;
  const dy = (pb.lat - pa.lat) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return null;
  return { lat, lng, ux: dx / len, uy: dy / len };
}

function matchTunnelAtPoint(
  pt: { lat: number; lng: number; ux: number; uy: number },
  ways: readonly PreparedTunnelWay[],
  maxOffsetM: number,
  minCosAlign: number,
  requiredName?: string | null,
): { name: string | null; offM: number } | null {
  const mLng = M_PER_DEG_LAT * Math.cos((pt.lat * Math.PI) / 180);
  let bestOff = Infinity;
  let bestName: string | null = null;
  let matched = false;
  for (const w of ways) {
    if (requiredName !== undefined && requiredName !== null && w.name !== null && w.name !== requiredName) continue;
    if (pt.lat < w.minLat || pt.lat > w.maxLat || pt.lng < w.minLng || pt.lng > w.maxLng) continue;
    for (let i = 0; i < w.points.length - 1; i++) {
      const a = w.points[i]!;
      const b = w.points[i + 1]!;
      const ax = (a.lng - pt.lng) * mLng;
      const ay = (a.lat - pt.lat) * M_PER_DEG_LAT;
      const bx = (b.lng - pt.lng) * mLng;
      const by = (b.lat - pt.lat) * M_PER_DEG_LAT;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      if (len2 <= 1e-12) continue;
      const len = Math.sqrt(len2);
      // 洞口兩端投影必須落在線段內（容許 1 m 誤差）避免前後拉長；中段折點外側則容許 maxOffsetM 銜接彎道
      const proj = -(ax * dx + ay * dy) / len;
      const minProj = i === 0 ? -1 : -maxOffsetM;
      const maxProj = i === w.points.length - 2 ? len + 1 : len + maxOffsetM;
      if (proj < minProj || proj > maxProj) continue;
      const t = Math.max(0, Math.min(1, proj / len));
      const off = Math.hypot(ax + dx * t, ay + dy * t);
      if (off > maxOffsetM || off >= bestOff) continue;
      const cos = Math.abs(pt.ux * (dx / len) + pt.uy * (dy / len));
      if (cos < minCosAlign) continue;
      bestOff = off;
      bestName = w.name;
      matched = true;
    }
  }
  return matched ? { name: bestName, offM: bestOff } : null;
}

/**
 * 偵測路線穿過的隧道里程區間：
 * - 依距離門檻（maxOffsetM）與方向餘弦門檻（minCosAlign）比對，避免平行的另一條路隧道或交叉地下道誤判；
 * - 合併相鄰且名稱相容的區間（間距 ≤ mergeGapM）；
 * - 捨棄長度小於 minLengthM（預設 RECAP_TUNNEL_MIN_LENGTH_M = 60 m）的區間；
 * - 回傳依里程排序、不重疊的 RecapTunnelSpan 陣列。
 */
export function detectRouteTunnels(
  points: readonly CorridorVertex[],
  tunnelWays: readonly TunnelWay[],
  opts: {
    maxOffsetM?: number;
    minCosAlign?: number;
    mergeGapM?: number;
    minLengthM?: number;
    sampleM?: number;
  } = {},
): RecapTunnelSpan[] {
  if (points.length < 2 || tunnelWays.length === 0) return [];
  const maxOffsetM = opts.maxOffsetM ?? RECAP_TUNNEL_MAX_OFFSET_M;
  const minCosAlign = opts.minCosAlign ?? RECAP_TUNNEL_MIN_COS_ALIGN;
  const mergeGapM = opts.mergeGapM ?? RECAP_TUNNEL_MERGE_GAP_M;
  const minLengthM = opts.minLengthM ?? RECAP_TUNNEL_MIN_LENGTH_M;
  const sampleM = opts.sampleM ?? RECAP_TUNNEL_SAMPLE_M;

  const prepared = prepareTunnelWays(tunnelWays, maxOffsetM);
  if (prepared.length === 0) return [];

  const samples = sampleAlongRoute(points, sampleM);
  if (samples.length === 0) return [];

  const hits: ({ name: string | null } | null)[] = new Array(samples.length).fill(null);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    let ux = 0;
    let uy = 0;
    let hasTan = false;
    if (samples.length >= 2) {
      const p0 = samples[Math.max(0, i - 1)]!;
      const p1 = samples[Math.min(samples.length - 1, i + 1)]!;
      const mLng = M_PER_DEG_LAT * Math.cos((s.lat * Math.PI) / 180);
      const dx = (p1.lng - p0.lng) * mLng;
      const dy = (p1.lat - p0.lat) * M_PER_DEG_LAT;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        ux = dx / len;
        uy = dy / len;
        hasTan = true;
      }
    }
    const tan = hasTan ? { lat: s.lat, lng: s.lng, ux, uy } : routePosAndTangentAtDist(points, s.routeDistM);
    if (!tan) continue;
    const hit = matchTunnelAtPoint(tan, prepared, maxOffsetM, minCosAlign);
    if (hit) hits[i] = { name: hit.name };
  }

  // 先切出連續命中的原始區間（相鄰點出現不同非空名稱時在此邊界切開）
  const rawSpans: { startIdx: number; endIdx: number; fromDistM: number; toDistM: number; name: string | null }[] = [];
  let cur: { startIdx: number; endIdx: number; fromDistM: number; toDistM: number; name: string | null } | null = null;
  for (let i = 0; i < samples.length; i++) {
    const h = hits[i];
    if (!h) {
      if (cur) {
        rawSpans.push(cur);
        cur = null;
      }
      continue;
    }
    const d = samples[i]!.routeDistM;
    if (!cur) {
      cur = { startIdx: i, endIdx: i, fromDistM: d, toDistM: d, name: h.name };
      continue;
    }
    if (cur.name !== null && h.name !== null && cur.name !== h.name) {
      const mid = (samples[i - 1]!.routeDistM + d) / 2;
      cur.toDistM = mid;
      rawSpans.push(cur);
      cur = { startIdx: i, endIdx: i, fromDistM: mid, toDistM: d, name: h.name };
      continue;
    }
    cur.endIdx = i;
    cur.toDistM = d;
    if (cur.name === null && h.name !== null) cur.name = h.name;
  }
  if (cur) rawSpans.push(cur);

  // 用二分搜尋微調各區間進出洞口里程（降低取樣格距誤差）
  const testAt = (distM: number, name: string | null) => {
    const pt = routePosAndTangentAtDist(points, distM);
    return pt ? matchTunnelAtPoint(pt, prepared, maxOffsetM, minCosAlign, name) !== null : false;
  };
  for (const span of rawSpans) {
    if (span.startIdx > 0 && hits[span.startIdx - 1] === null) {
      let lo = samples[span.startIdx - 1]!.routeDistM;
      let hi = span.fromDistM;
      for (let k = 0; k < 5; k++) {
        const mid = (lo + hi) / 2;
        if (testAt(mid, span.name)) hi = mid;
        else lo = mid;
      }
      span.fromDistM = hi;
    }
    if (span.endIdx < samples.length - 1 && hits[span.endIdx + 1] === null) {
      let lo = span.toDistM;
      let hi = samples[span.endIdx + 1]!.routeDistM;
      for (let k = 0; k < 5; k++) {
        const mid = (lo + hi) / 2;
        if (testAt(mid, span.name)) lo = mid;
        else hi = mid;
      }
      span.toDistM = lo;
    }
  }

  // 合併相鄰區間（間距 ≤ mergeGapM 且名稱相同或其中一側無名稱）
  const merged: { fromDistM: number; toDistM: number; name: string | null }[] = [];
  for (const s of rawSpans) {
    const prev = merged[merged.length - 1];
    const compatibleName = prev && (prev.name === null || s.name === null || prev.name === s.name);
    if (prev && compatibleName && s.fromDistM - prev.toDistM <= mergeGapM) {
      prev.toDistM = Math.max(prev.toDistM, s.toDistM);
      if (prev.name === null && s.name !== null) prev.name = s.name;
    } else {
      merged.push({ fromDistM: s.fromDistM, toDistM: s.toDistM, name: s.name });
    }
  }

  // 四捨五入、確保不重疊，並丟掉短於 minLengthM 的區間
  const out: RecapTunnelSpan[] = [];
  for (const s of merged) {
    let fromDistM = Math.round(s.fromDistM);
    const toDistM = Math.round(s.toDistM);
    const prev = out[out.length - 1];
    if (prev && fromDistM < prev.toDistM) fromDistM = prev.toDistM;
    if (toDistM - fromDistM >= minLengthM) {
      out.push({ fromDistM, toDistM, name: s.name });
    }
  }
  return out;
}
