/**
 * 3D 地圖版（無路線與有路線共用）的彗星粒子軌跡純計算（無 React、無 WebGL 副作用，確定性無 Math.random）。
 *
 * 視覺結構：
 * 1. 每位車手有自己的彗星光頭（0..COMET_HEAD_FULL_M）與發光拖尾（COMET_TAIL_LEN_M）；
 * 2. 只有「保留軌跡車手」（團體版＝領騎者或騎最遠者；個人版＝主角）在拖尾之後保留完整已走過軌跡線（COMET_HISTORY_OPACITY）；
 * 3. 其他車友拖尾淡出至 0 後不留線（COMET_NON_RETAINED_HISTORY_OPACITY = 0）；
 * 4. 明顯的粒子拖尾沿彗星尾端散開流動並漸淡，總粒子數受 COMET_MAX_TOTAL_PARTICLES 上限保護（6 人每人 ≥ 40 顆，30 人仍有可見拖尾）。
 */
import type { RecapMapRiderTrail } from '@cgel/shared';
import * as THREE from 'three';
import { PAINTED_CO_DEPARTURE_TOLERANCE_MS } from '../painted/constants.js';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonRoutePoint } from '../toon/types.js';
import type { RouteRibbonData } from './geometry.js';
import { latLngToLocal, type LocalFrame } from './world.js';

// ───────────────────────── 彗星與粒子參數（實驗與日誌記錄用） ─────────────────────────

/** 彗頭滿亮長度（公尺）：車手目前位置往後這段維持最寬最亮 */
export const COMET_HEAD_FULL_M = 110;
/** 彗尾漸淡總長度（公尺）：從車手位置往後平滑衰減（高空鏡頭下仍明顯可見） */
export const COMET_TAIL_LEN_M = 900;
/** 彗尾強度衰減指數（> 1 時近頭飽滿、尾端柔和收斂） */
export const COMET_TAIL_DECAY_POWER = 1.65;
/** 保留軌跡車手的已走過完整歷史軌跡線透明度（團體版領騎者／個人版主角） */
export const COMET_HISTORY_OPACITY = 0.72;
/** 非保留軌跡車手在拖尾之後的歷史線透明度（固定為 0，不留線） */
export const COMET_NON_RETAINED_HISTORY_OPACITY = 0;
/** 個人版中非主角車手淡化彗星透明度倍率（無歷史線，只留淡彗星） */
export const COMET_DIMMED_OPACITY = 0.42;
/** 個人版中非主角車手光點透明度倍率 */
export const COMET_DIMMED_DOT_FACTOR = 0.45;

/** 彗星寬度：高空鏡頭下仍保有清楚可見的最小畫面像素寬度（1080×1920 座標系） */
export const COMET_HEAD_MIN_PX = 38;
export const COMET_TAIL_MIN_PX = 12;
export const COMET_HISTORY_MIN_PX = 18;
export const COMET_OVERVIEW_MIN_PX = 22;

/** 粒子拖尾分布長度（公尺） */
export const COMET_PARTICLE_TAIL_M = 820;
/** 每位車手預設粒子數量（6 人時每人 48 顆 ≥ 40 顆） */
export const COMET_PARTICLES_PER_RIDER = 48;
/** 全畫面所有車手的粒子總數硬上限（6 人 288 顆全額；30 人每人 14 顆仍有清楚拖尾） */
export const COMET_MAX_TOTAL_PARTICLES = 420;
/** 粒子往尾端流動的速度（每秒走過彗尾比例） */
export const COMET_PARTICLE_FLOW_SPEED = 0.34;
/** 粒子尾端最大橫向散開半徑（公尺） */
export const COMET_PARTICLE_LATERAL_SPREAD_M = 24;
/** 粒子尾端最大微浮高度（公尺） */
export const COMET_PARTICLE_ALT_MAX_M = 16;
/** 單一車手帶狀幾何最大頂點組數 */
export const COMET_RIBBON_MAX_POINTS_PER_RIDER = 3000;
/** 帶狀幾何彎道插值步長下限（公尺） */
export const COMET_RIBBON_MIN_STEP_M = 15;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fract = (x: number) => x - Math.floor(x);

// ───────────────────────── 局部座標車手軌跡 ─────────────────────────

export interface LocalRiderTrailPoint {
  t: number;
  x: number;
  z: number;
  /** 沿該車手自身軌跡的累計距離（公尺） */
  distM: number;
}

export type LocalRiderTrailSegment = LocalRiderTrailPoint[];

export interface LocalRiderTrail {
  riderId: string;
  color: string;
  segments: LocalRiderTrailSegment[];
  totalDistM: number;
  startT: number;
  endT: number;
}

/** 將契約中的 RecapMapRiderTrail（經緯度）轉為與 3D 場景一致的局部公尺座標 */
export function buildLocalRiderTrails(
  riderTrails: readonly RecapMapRiderTrail[],
  riders: ReadonlyArray<{ id: string; color: string }>,
  frame: LocalFrame,
): LocalRiderTrail[] {
  const colorById = new Map(riders.map((r) => [r.id, r.color]));
  const out: LocalRiderTrail[] = [];
  for (const trail of riderTrails) {
    const color = colorById.get(trail.riderId);
    if (!color) continue;
    const segments: LocalRiderTrailSegment[] = [];
    let totalDistM = 0;
    let startT = Infinity;
    let endT = -Infinity;
    for (const seg of trail.segments) {
      if (seg.length < 2) continue;
      const localSeg: LocalRiderTrailSegment = seg.map((p) => {
        const xz = latLngToLocal(frame, p.lat, p.lng);
        if (p.t < startT) startT = p.t;
        if (p.t > endT) endT = p.t;
        if (p.distM > totalDistM) totalDistM = p.distM;
        return { t: p.t, x: xz.x, z: xz.z, distM: p.distM };
      });
      segments.push(localSeg);
    }
    if (segments.length > 0 && Number.isFinite(startT) && Number.isFinite(endT)) {
      out.push({ riderId: trail.riderId, color, segments, totalDistM, startT, endT });
    }
  }
  return out;
}

export interface LocalTrailSample {
  x: number;
  z: number;
  distM: number;
  segmentIndex: number;
  dirX: number;
  dirZ: number;
}

function segmentDirection(seg: LocalRiderTrailSegment, idx: number): { dirX: number; dirZ: number } {
  const a = seg[Math.max(0, idx)]!;
  const b = seg[Math.min(seg.length - 1, idx + 1)]!;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len > 1e-6) return { dirX: dx / len, dirZ: dz / len };
  const prev = seg[Math.max(0, idx - 1)]!;
  const dx2 = b.x - prev.x;
  const dz2 = b.z - prev.z;
  const len2 = Math.hypot(dx2, dz2);
  return len2 > 1e-6 ? { dirX: dx2 / len2, dirZ: dz2 / len2 } : { dirX: 0, dirZ: -1 };
}

/**
 * 依活動時刻取樣單一車手在自己軌跡上的位置與切線方向。
 * 落在斷線／隱私缺口區間（段與段之間）時回傳 null，絕不在缺口內插假直線。
 */
export function sampleLocalTrailAtTime(
  trail: LocalRiderTrail,
  actT: number,
  coDepartureToleranceMs = PAINTED_CO_DEPARTURE_TOLERANCE_MS,
): LocalTrailSample | null {
  const segs = trail.segments;
  if (segs.length === 0) return null;

  const firstSeg = segs[0]!;
  const firstPt = firstSeg[0]!;
  if (actT < firstPt.t) {
    if (firstPt.t - actT > coDepartureToleranceMs) return null;
    const dir = segmentDirection(firstSeg, 0);
    return { x: firstPt.x, z: firstPt.z, distM: firstPt.distM, segmentIndex: 0, ...dir };
  }

  const lastSegIdx = segs.length - 1;
  const lastSeg = segs[lastSegIdx]!;
  const lastPt = lastSeg[lastSeg.length - 1]!;
  if (actT >= lastPt.t) {
    const dir = segmentDirection(lastSeg, lastSeg.length - 2);
    return { x: lastPt.x, z: lastPt.z, distM: lastPt.distM, segmentIndex: lastSegIdx, ...dir };
  }

  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si]!;
    const s0 = seg[0]!;
    const s1 = seg[seg.length - 1]!;
    if (actT < s0.t) return null; // 落在前一段與本段之間的缺口
    if (actT > s1.t) continue;

    let lo = 0;
    let hi = seg.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (seg[mid]!.t <= actT) lo = mid;
      else hi = mid;
    }
    const a = seg[lo]!;
    const b = seg[hi]!;
    const dt = b.t - a.t;
    const f = dt > 0 ? clamp((actT - a.t) / dt, 0, 1) : 0;
    const dir = segmentDirection(seg, lo);
    return {
      x: a.x + (b.x - a.x) * f,
      z: a.z + (b.z - a.z) * f,
      distM: a.distM + (b.distM - a.distM) * f,
      segmentIndex: si,
      ...dir,
    };
  }
  return null;
}

/** 依沿軌跡的累計距離 distM 取樣位置與單位切線方向；超出範圍回 null */
export function sampleLocalTrailAtDist(trail: LocalRiderTrail, distM: number): Omit<LocalTrailSample, 'segmentIndex'> | null {
  if (distM < 0 || distM > trail.totalDistM + 1e-3) return null;
  const target = clamp(distM, 0, trail.totalDistM);
  for (const seg of trail.segments) {
    const first = seg[0]!;
    const last = seg[seg.length - 1]!;
    if (target < first.distM - 1e-3 || target > last.distM + 1e-3) continue;
    let lo = 0;
    let hi = seg.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (seg[mid]!.distM <= target) lo = mid;
      else hi = mid;
    }
    const a = seg[lo]!;
    const b = seg[hi]!;
    const span = b.distM - a.distM;
    const f = span > 1e-6 ? clamp((target - a.distM) / span, 0, 1) : 0;
    const dir = segmentDirection(seg, lo);
    return {
      x: a.x + (b.x - a.x) * f,
      z: a.z + (b.z - a.z) * f,
      distM: target,
      ...dir,
    };
  }
  return null;
}

// ───────────────────────── 保留軌跡規則（純函式） ─────────────────────────

export interface RetainedTrailRiderInput {
  /** 個人版主角 riderId；團體版為 null */
  riderId: string | null;
  /** 活動指定的領騎者 riderId；未指定為 null */
  leaderRiderId: string | null;
  /** 各車手的 id 與最大騎乘距離（公尺） */
  riders: ReadonlyArray<{ id: string; maxDistM: number }>;
}

/**
 * 決定哪一位車手騎過的軌跡要保留在地圖上（3D 地圖與右上小地圖共用）：
 * - 個人版（riderId !== null）：主角自己（riderId）；
 * - 團體版（riderId === null）：
 *   1. 若有指定領騎者（leaderRiderId）且該車手在名單內且有騎乘紀錄（或全員皆 0 m 時在名單內），保留領騎者；
 *   2. 沒有領騎者（或領騎者沒有有效騎乘紀錄）時，保留騎最遠的車手（里程相同時依陣列順序）。
 * - 名單為空且非個人版時回傳 null。
 */
export function resolveRetainedTrailRiderId(input: RetainedTrailRiderInput): string | null {
  if (input.riderId !== null) return input.riderId;
  if (input.riders.length === 0) return null;
  const anyPositive = input.riders.some((r) => r.maxDistM > 0);
  if (input.leaderRiderId !== null) {
    const leader = input.riders.find((r) => r.id === input.leaderRiderId);
    if (leader && (!anyPositive || leader.maxDistM > 0)) {
      return leader.id;
    }
  }
  let best = input.riders[0]!;
  for (let i = 1; i < input.riders.length; i++) {
    const cur = input.riders[i]!;
    if (cur.maxDistM > best.maxDistM) best = cur;
  }
  return best.id;
}

// ───────────────────────── 彗星透明度與粒子上限純計算 ─────────────────────────

export interface CometOpacityOptions {
  headFullM?: number;
  tailLenM?: number;
  /** 是否保留拖尾之後的歷史軌跡線（預設 true；false 時拖尾過後歸零不留線） */
  retainHistory?: boolean;
  historyOpacity?: number;
  decayPower?: number;
}

/**
 * 彗星軌跡帶的透明度衰減（純函式，與著色器公式一致）：
 * - 車頭前方（behindM < 0）：0（尚未走過）
 * - 彗頭滿亮段（0..headFullM）：1.0
 * - 彗尾衰減段（headFullM..tailLenM）：從 1.0 平滑衰減至 historyOpacity（非保留車手為 0）
 * - 已走過更遠的歷史段（>= tailLenM）：保留車手維持 historyOpacity，非保留車手為 0（不留線）
 */
export function cometTrailOpacity(behindM: number, opts: CometOpacityOptions = {}): number {
  if (!Number.isFinite(behindM) || behindM < 0) return 0;
  const headFullM = opts.headFullM ?? COMET_HEAD_FULL_M;
  const tailLenM = Math.max(headFullM + 1, opts.tailLenM ?? COMET_TAIL_LEN_M);
  const retainHistory = opts.retainHistory ?? true;
  const defaultHistory = retainHistory ? COMET_HISTORY_OPACITY : COMET_NON_RETAINED_HISTORY_OPACITY;
  const historyOpacity = clamp(opts.historyOpacity ?? defaultHistory, 0, 1);
  const power = opts.decayPower ?? COMET_TAIL_DECAY_POWER;
  if (behindM <= headFullM) return 1;
  if (behindM >= tailLenM) return historyOpacity;
  const u = (behindM - headFullM) / (tailLenM - headFullM);
  return historyOpacity + (1 - historyOpacity) * Math.pow(1 - u, power);
}

/**
 * 彗星粒子的透明度衰減（純函式）：
 * - behindM <= 0 或 >= tailLenM 為 0；
 * - 貼近彗頭（前 4%）柔和淡入，之後隨距離單調遞減至 0。
 */
export function cometParticleOpacity(behindM: number, tailLenM = COMET_PARTICLE_TAIL_M): number {
  if (!Number.isFinite(behindM) || tailLenM <= 0 || behindM <= 0 || behindM >= tailLenM) return 0;
  const u = behindM / tailLenM;
  const fadeIn = u < 0.04 ? u / 0.04 : 1;
  return clamp(fadeIn * Math.pow(1 - u, 1.55), 0, 1);
}

/**
 * 依活躍車手人數分配每人粒子配額，保證總數絕不超過 maxTotal。
 */
export function allocateParticleBudgets(
  riderCount: number,
  perRider = COMET_PARTICLES_PER_RIDER,
  maxTotal = COMET_MAX_TOTAL_PARTICLES,
): number[] {
  if (riderCount <= 0 || perRider <= 0 || maxTotal <= 0) return [];
  const totalBudget = Math.min(maxTotal, riderCount * perRider);
  const base = Math.floor(totalBudget / riderCount);
  const rem = totalBudget - base * riderCount;
  return Array.from({ length: riderCount }, (_, i) => base + (i < rem ? 1 : 0));
}

export interface CometParticle {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  size: number;
  alpha: number;
}

interface ParticleRiderSource {
  riderId: string;
  color: string;
  seedIdx: number;
  headDistM: number;
  opacity: number;
  sampleAtDist: (distM: number) => { x: number; z: number; dirX: number; dirZ: number } | null;
}

function generateParticlesFromSources(
  eligible: readonly ParticleRiderSource[],
  heightAt: (x: number, z: number) => number,
  timeSec: number,
  overview: number,
  opts: { perRider?: number; maxTotal?: number; tailLenM?: number; liftM?: number },
): CometParticle[] {
  const maxTotal = opts.maxTotal ?? COMET_MAX_TOTAL_PARTICLES;
  const perRider = opts.perRider ?? COMET_PARTICLES_PER_RIDER;
  const tailLenM = opts.tailLenM ?? COMET_PARTICLE_TAIL_M;
  const liftM = opts.liftM ?? 2.2;
  const overviewFade = clamp(1 - overview * 1.15, 0, 1);
  if (overviewFade <= 0.01 || maxTotal <= 0 || eligible.length === 0) return [];

  const budgets = allocateParticleBudgets(eligible.length, perRider, maxTotal);
  const out: CometParticle[] = [];
  const tmpColor = new THREE.Color();

  for (let ei = 0; ei < eligible.length; ei++) {
    const src = eligible[ei]!;
    const count = budgets[ei]!;
    if (count <= 0) continue;

    tmpColor.set(src.color);
    const cr = tmpColor.r;
    const cg = tmpColor.g;
    const cb = tmpColor.b;
    const rng = createRng((2026_1210 ^ Math.imul(src.seedIdx + 1, 2654435761)) >>> 0);

    for (let k = 0; k < count; k++) {
      const phaseSeed = rng();
      const sideSeed = rng() * 2 - 1;
      const altSeed = rng();
      const sizeSeed = rng();
      const speedJitter = 0.78 + rng() * 0.48;
      const swayPhase = rng() * Math.PI * 2;

      const u = fract(phaseSeed + k / count + timeSec * COMET_PARTICLE_FLOW_SPEED * speedJitter);
      // 平方根偏密分布（u^1.6）：彗頭附近密集閃耀、尾端拉長有層次
      const behindM = Math.max(1, Math.pow(u, 1.6) * tailLenM);
      const sampleDist = src.headDistM - behindM;
      if (sampleDist < 0) continue;

      const s = src.sampleAtDist(sampleDist);
      if (!s) continue;

      const perpX = -s.dirZ;
      const perpZ = s.dirX;
      const lateral =
        sideSeed * (3.2 + u * COMET_PARTICLE_LATERAL_SPREAD_M) +
        Math.sin(timeSec * 2.6 + swayPhase) * u * 3.8;
      const px = s.x + perpX * lateral;
      const pz = s.z + perpZ * lateral;
      const py = heightAt(px, pz) + liftM + altSeed * (2.0 + u * COMET_PARTICLE_ALT_MAX_M);

      const alpha = cometParticleOpacity(behindM, tailLenM) * src.opacity * overviewFade;
      if (alpha <= 0.01) continue;

      // 靠近彗頭偏白亮、往尾端呈現高飽和車手色
      const whiteMix = clamp(1 - u / 0.35, 0, 1) * 0.76;
      const r = cr + (1 - cr) * whiteMix;
      const g = cg + (1 - cg) * whiteMix;
      const b = cb + (1 - cb) * whiteMix;
      const size = (0.85 + sizeSeed * 0.95) * (1.45 - u * 0.65);

      out.push({ x: px, y: py, z: pz, r, g, b, size, alpha });
      if (out.length >= maxTotal) return out;
    }
  }
  return out;
}

export interface ComputeCometParticlesInput {
  trails: readonly LocalRiderTrail[];
  /** 每位車手當格的狀態（distM、active、opacity） */
  riderHeadById: ReadonlyMap<string, { distM: number; active: boolean; opacity: number }>;
  heightAt: (x: number, z: number) => number;
  timeSec: number;
  /** 全程俯瞰權重 0..1（拉到數十公里高空時粒子淡出） */
  overview: number;
  /** 個人版主角 riderId（只畫主角的粒子）；團體版為 null（全員畫粒子） */
  focusRiderId: string | null;
  perRider?: number;
  maxTotal?: number;
  tailLenM?: number;
  liftM?: number;
}

/** 確定性計算當格所有無路線車手的彗星拖尾粒子（總數嚴格 ≤ maxTotal） */
export function computeCometParticles(input: ComputeCometParticlesInput): CometParticle[] {
  const eligible: ParticleRiderSource[] = [];
  for (let ti = 0; ti < input.trails.length; ti++) {
    const trail = input.trails[ti]!;
    if (input.focusRiderId !== null && trail.riderId !== input.focusRiderId) continue;
    const head = input.riderHeadById.get(trail.riderId);
    if (!head || !head.active || head.opacity <= 0.02 || head.distM <= 2) continue;
    eligible.push({
      riderId: trail.riderId,
      color: trail.color,
      seedIdx: ti,
      headDistM: head.distM,
      opacity: head.opacity,
      sampleAtDist: (d) => sampleLocalTrailAtDist(trail, d),
    });
  }
  return generateParticlesFromSources(eligible, input.heightAt, input.timeSec, input.overview, input);
}

export interface ComputeRouteCometParticlesInput {
  route: readonly ToonRoutePoint[];
  riders: ReadonlyArray<{ id: string; color: string; distM: number; active: boolean; opacity: number }>;
  heightAt: (x: number, z: number) => number;
  timeSec: number;
  overview: number;
  /** 個人版主角 riderId（只畫主角的粒子）；團體版為 null（全員畫粒子） */
  focusRiderId: string | null;
  perRider?: number;
  maxTotal?: number;
  tailLenM?: number;
  liftM?: number;
}

/** 確定性計算有路線活動中各車手沿路線的彗星拖尾粒子（總數嚴格 ≤ maxTotal） */
export function computeRouteCometParticles(input: ComputeRouteCometParticlesInput): CometParticle[] {
  if (input.route.length < 2) return [];
  const sampleRoute = (d: number) => {
    const s = sampleRouteAtDistance(input.route, d, 20);
    return { x: s.x, z: s.z, dirX: s.tx, dirZ: s.tz };
  };
  const eligible: ParticleRiderSource[] = [];
  for (let i = 0; i < input.riders.length; i++) {
    const r = input.riders[i]!;
    if (input.focusRiderId !== null && r.id !== input.focusRiderId) continue;
    if (!r.active || r.opacity <= 0.02 || r.distM <= 2) continue;
    eligible.push({
      riderId: r.id,
      color: r.color,
      seedIdx: i,
      headDistM: r.distM,
      opacity: r.opacity,
      sampleAtDist: sampleRoute,
    });
  }
  return generateParticlesFromSources(eligible, input.heightAt, input.timeSec, input.overview, input);
}

// ───────────────────────── 分段貼地帶狀幾何與繪製區間 ─────────────────────────

export interface RiderTrailRibbonData extends RouteRibbonData {
  /** 每個四邊形的起點與終點里程（單調遞增），用於非保留軌跡車手只畫彗星區間的 drawRange */
  quadStartDist: Float32Array;
  quadEndDist: Float32Array;
}

/**
 * 在單調遞增的四邊形里程表裡找出涵蓋 [minDistM, maxDistM] 的索引區間（startIndex、count），
 * 讓非保留軌跡車手（最多 29 位）只送出彗星尾巴那幾百公尺的三角形給 GPU，兼顧效能。
 */
export function computeCometDrawRange(
  quadStartDist: ArrayLike<number>,
  quadEndDist: ArrayLike<number>,
  minDistM: number,
  maxDistM: number,
): { start: number; count: number } {
  const qCount = quadStartDist.length;
  if (qCount === 0 || maxDistM < minDistM) return { start: 0, count: 0 };

  // 第一個 quadEndDist[q] >= minDistM
  let lo = 0;
  let hi = qCount;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (quadEndDist[mid]! < minDistM) lo = mid + 1;
    else hi = mid;
  }
  const firstQ = lo;
  if (firstQ >= qCount) return { start: 0, count: 0 };

  // 第一個 quadStartDist[q] > maxDistM
  lo = firstQ;
  hi = qCount;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (quadStartDist[mid]! <= maxDistM) lo = mid + 1;
    else hi = mid;
  }
  const endQ = lo;
  if (endQ <= firstQ) return { start: 0, count: 0 };
  return { start: firstQ * 6, count: (endQ - firstQ) * 6 };
}

/**
 * 依單一車手的分段軌跡建立貼地帶狀幾何（不跨段連線，避免隱私缺口出現假線）。
 * 寬度由著色器依鏡頭距離與落後車頭距離縮放；點數受 maxPoints 限制以兼顧效能。
 */
export function buildRiderTrailRibbon(
  trail: LocalRiderTrail,
  heightAt: (x: number, z: number) => number,
  liftM: number,
  maxPoints = COMET_RIBBON_MAX_POINTS_PER_RIDER,
): RiderTrailRibbonData {
  // 先依總長度決定最大插值步長，確保所有段合計不超過 maxPoints
  const stepM = Math.max(COMET_RIBBON_MIN_STEP_M, trail.totalDistM / Math.max(100, maxPoints - trail.segments.length * 2));

  const resampledSegs: Array<Array<{ x: number; z: number; distM: number }>> = [];
  let totalPts = 0;
  for (const seg of trail.segments) {
    if (seg.length < 2) continue;
    const pts: Array<{ x: number; z: number; distM: number }> = [{ x: seg[0]!.x, z: seg[0]!.z, distM: seg[0]!.distM }];
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1]!;
      const b = seg[i]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len > stepM * 1.5 && totalPts + pts.length < maxPoints - 2) {
        const sub = Math.min(20, Math.ceil(len / stepM));
        for (let s = 1; s < sub; s++) {
          const f = s / sub;
          pts.push({
            x: a.x + (b.x - a.x) * f,
            z: a.z + (b.z - a.z) * f,
            distM: a.distM + (b.distM - a.distM) * f,
          });
        }
      }
      pts.push({ x: b.x, z: b.z, distM: b.distM });
    }
    if (pts.length >= 2) {
      resampledSegs.push(pts);
      totalPts += pts.length;
    }
  }

  const centers = new Float32Array(totalPts * 2 * 3);
  const perps = new Float32Array(totalPts * 2 * 2);
  const sides = new Float32Array(totalPts * 2);
  const dists = new Float32Array(totalPts * 2);
  let quadCount = 0;
  for (const seg of resampledSegs) quadCount += Math.max(0, seg.length - 1);
  const indices = new Uint32Array(quadCount * 6);
  const quadStartDist = new Float32Array(quadCount);
  const quadEndDist = new Float32Array(quadCount);

  let vOffset = 0;
  let iWrite = 0;
  let qWrite = 0;
  for (const seg of resampledSegs) {
    const n = seg.length;
    for (let i = 0; i < n; i++) {
      const a = seg[Math.max(0, i - 1)]!;
      const b = seg[Math.min(n - 1, i + 1)]!;
      let dx = b.x - a.x;
      let dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const px = -dz;
      const pz = dx;
      const p = seg[i]!;
      const y = heightAt(p.x, p.z) + liftM;
      for (let s = 0; s < 2; s++) {
        const k = (vOffset + i) * 2 + s;
        centers[k * 3] = p.x;
        centers[k * 3 + 1] = y;
        centers[k * 3 + 2] = p.z;
        perps[k * 2] = px;
        perps[k * 2 + 1] = pz;
        sides[k] = s === 0 ? -1 : 1;
        dists[k] = p.distM;
      }
    }
    for (let i = 0; i < n - 1; i++) {
      const a = (vOffset + i) * 2;
      const b = a + 1;
      const c = (vOffset + i + 1) * 2;
      const d = c + 1;
      indices[iWrite++] = a;
      indices[iWrite++] = c;
      indices[iWrite++] = b;
      indices[iWrite++] = b;
      indices[iWrite++] = c;
      indices[iWrite++] = d;
      const d0 = seg[i]!.distM;
      const d1 = seg[i + 1]!.distM;
      quadStartDist[qWrite] = Math.min(d0, d1);
      quadEndDist[qWrite] = Math.max(d0, d1);
      qWrite++;
    }
    vOffset += n;
  }

  return { centers, perps, sides, dists, indices, pointCount: totalPts, quadStartDist, quadEndDist };
}
