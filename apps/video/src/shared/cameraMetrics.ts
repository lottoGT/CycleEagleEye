/**
 * 空拍鏡頭的量化指標（純函式，不渲染、不依賴 three）：
 * - 鏡頭朝向與「車手前後各 300 m 的平均前進方向」的夾角（T-30-01 規格 2）；
 * - 長直路（前後 1 km 方向變化 < 20°）上的夾角；
 * - 相鄰格鏡頭位移的尖峰（規格 4：終點前不失焦、沒有瞬移）。
 * 驗收腳本 `scripts/analyze-camera.ts` 與單元測試共用。
 */
import { sampleRouteAtDistance } from '../toon/routeMath.js';

type Route = Parameters<typeof sampleRouteAtDistance>[0];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const toDeg = (rad: number) => (rad * 180) / Math.PI;

/** 兩個方位（弧度，atan2(x, z)）的夾角（度，0–180） */
export function bearingDiffDeg(a: number, b: number): number {
  return Math.abs(toDeg(Math.atan2(Math.sin(a - b), Math.cos(a - b))));
}

/** 路線上 fromM 到 toM（里程）的弦方位（弧度）；兩點太近（< minChordM）回 null */
export function routeChordBearing(route: Route, totalDistM: number, fromM: number, toM: number, minChordM = 30): number | null {
  const a = sampleRouteAtDistance(route, clamp(fromM, 0, totalDistM), 10);
  const b = sampleRouteAtDistance(route, clamp(toM, 0, totalDistM), 10);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  if (Math.hypot(dx, dz) < minChordM) return null;
  return Math.atan2(dx, dz);
}

/** 車手在 distM 處「前後各 halfM 公尺的平均前進方向」 */
export function forwardBearing(route: Route, totalDistM: number, distM: number, halfM = 300): number | null {
  return routeChordBearing(route, totalDistM, distM - halfM, distM + halfM);
}

/** distM 前後各 spanM 公尺兩段方向的差（度）；任一段太短回 null */
export function directionChangeDeg(route: Route, totalDistM: number, distM: number, spanM = 1000): number | null {
  if (distM - spanM < 0 || distM + spanM > totalDistM) return null;
  const before = routeChordBearing(route, totalDistM, distM - spanM, distM);
  const after = routeChordBearing(route, totalDistM, distM, distM + spanM);
  if (before === null || after === null) return null;
  return bearingDiffDeg(before, after);
}

export interface YawSample {
  yaw: number;
  distM: number;
}

export interface YawErrorOptions {
  forwardHalfM?: number;
  /** 一般路段的門檻（度）：夾角超過的格數比例 */
  errThresholdDeg?: number;
  /** 長直路的定義：前後 straightSpanM 方向變化小於這個角度 */
  straightMaxChangeDeg?: number;
  straightSpanM?: number;
  /** 長直路的門檻（度） */
  straightErrThresholdDeg?: number;
}

export interface YawErrorStats {
  frames: number;
  medianDeg: number;
  p90Deg: number;
  maxDeg: number;
  /** 夾角 > errThresholdDeg 的格數比例（%） */
  overThresholdPct: number;
  straightFrames: number;
  straightMedianDeg: number;
  straightMaxDeg: number;
  /** 長直路上夾角 > straightErrThresholdDeg 的格數比例（%） */
  straightOverThresholdPct: number;
}

const quantile = (sorted: readonly number[], p: number) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!);
const round1 = (v: number) => Math.round(v * 10) / 10;

export function yawErrorStats(route: Route, totalDistM: number, samples: readonly YawSample[], opts: YawErrorOptions = {}): YawErrorStats {
  const half = opts.forwardHalfM ?? 300;
  const thr = opts.errThresholdDeg ?? 30;
  const straightMax = opts.straightMaxChangeDeg ?? 20;
  const straightSpan = opts.straightSpanM ?? 1000;
  const straightThr = opts.straightErrThresholdDeg ?? 15;
  const all: number[] = [];
  const straight: number[] = [];
  for (const s of samples) {
    const fwd = forwardBearing(route, totalDistM, s.distM, half);
    if (fwd === null) continue;
    const err = bearingDiffDeg(s.yaw, fwd);
    all.push(err);
    const change = directionChangeDeg(route, totalDistM, s.distM, straightSpan);
    if (change !== null && change < straightMax) straight.push(err);
  }
  const sorted = [...all].sort((a, b) => a - b);
  const sortedS = [...straight].sort((a, b) => a - b);
  const pct = (arr: readonly number[], t: number) => (arr.length === 0 ? 0 : round1((arr.filter((v) => v > t).length / arr.length) * 100));
  return {
    frames: all.length,
    medianDeg: round1(quantile(sorted, 0.5)),
    p90Deg: round1(quantile(sorted, 0.9)),
    maxDeg: round1(sorted[sorted.length - 1] ?? 0),
    overThresholdPct: pct(all, thr),
    straightFrames: straight.length,
    straightMedianDeg: round1(quantile(sortedS, 0.5)),
    straightMaxDeg: round1(sortedS[sortedS.length - 1] ?? 0),
    straightOverThresholdPct: pct(straight, straightThr),
  };
}

export interface YawMotionStats {
  frames: number;
  /** 每秒最大轉角（度/秒） */
  maxYawRateDegPerSec: number;
  /** 每秒平均轉角（度/秒，取絕對值平均） */
  meanYawRateDegPerSec: number;
  /** 朝向變化方向反轉的次數（忽略 ≤ deadRateDegPerSec 的微幅雜訊） */
  yawReversals: number;
  /** 有顯著轉動（|角速度| > movingThresholdDegPerSec）的格數比例（%） */
  movingPct: number;
}

/** 計算鏡頭朝向序列的轉動速率與方向反轉次數 */
export function yawMotionStats(
  yaws: readonly number[],
  fps: number,
  opts: { deadRateDegPerSec?: number; movingThresholdDegPerSec?: number } = {},
): YawMotionStats {
  const deadRate = opts.deadRateDegPerSec ?? 0.2;
  const movingThr = opts.movingThresholdDegPerSec ?? 0.5;
  let maxRate = 0;
  let sumRate = 0;
  let reversals = 0;
  let moving = 0;
  let prevSign = 0;
  const n = Math.max(0, yaws.length - 1);
  for (let i = 1; i < yaws.length; i++) {
    const signedRate = toDeg(Math.atan2(Math.sin(yaws[i]! - yaws[i - 1]!), Math.cos(yaws[i]! - yaws[i - 1]!))) * fps;
    const absRate = Math.abs(signedRate);
    if (absRate > maxRate) maxRate = absRate;
    sumRate += absRate;
    if (absRate > movingThr) moving++;
    if (absRate > deadRate) {
      const sign = Math.sign(signedRate);
      if (prevSign !== 0 && sign !== prevSign) reversals++;
      prevSign = sign;
    }
  }
  return {
    frames: yaws.length,
    maxYawRateDegPerSec: Math.round(maxRate * 100) / 100,
    meanYawRateDegPerSec: Math.round((sumRate / Math.max(1, n)) * 100) / 100,
    yawReversals: reversals,
    movingPct: n === 0 ? 0 : round1((moving / n) * 100),
  };
}

export interface YawAccelStats {
  frames: number;
  /** 朝向角加速度平均值（度/秒²） */
  meanYawAccelDegPerSec2: number;
  /** 朝向角加速度 p95（度/秒²） */
  p95YawAccelDegPerSec2: number;
  /** 朝向角加速度最大值（度/秒²） */
  maxYawAccelDegPerSec2: number;
}

/** 計算鏡頭朝向序列的逐格角加速度（度/秒²） */
export function yawAccelStats(yaws: readonly number[], fps: number): YawAccelStats {
  const accels: number[] = [];
  for (let i = 1; i + 1 < yaws.length; i++) {
    const wPrev = toDeg(Math.atan2(Math.sin(yaws[i]! - yaws[i - 1]!), Math.cos(yaws[i]! - yaws[i - 1]!))) * fps;
    const wNext = toDeg(Math.atan2(Math.sin(yaws[i + 1]! - yaws[i]!), Math.cos(yaws[i + 1]! - yaws[i]!))) * fps;
    accels.push(Math.abs(wNext - wPrev) * fps);
  }
  const sorted = [...accels].sort((a, b) => a - b);
  const mean = accels.reduce((s, v) => s + v, 0) / Math.max(1, accels.length);
  return {
    frames: yaws.length,
    meanYawAccelDegPerSec2: Math.round(mean * 100) / 100,
    p95YawAccelDegPerSec2: Math.round(quantile(sorted, 0.95) * 100) / 100,
    maxYawAccelDegPerSec2: Math.round((sorted[sorted.length - 1] ?? 0) * 100) / 100,
  };
}

export interface BackgroundJitterSampleFrame extends MetricPose {
  /** 這一格畫面內取樣的幾個固定地面世界座標 */
  groundPoints: ReadonlyArray<readonly [number, number, number]>;
}

export interface BackgroundJitterStats {
  samples: number;
  /** 地面固定點畫面位置二階差平均值（px/frame²） */
  d2MeanPx: number;
  /** 地面固定點畫面位置二階差 p95（px/frame²） */
  d2P95Px: number;
  /** 地面固定點畫面位置二階差最大值（px/frame²） */
  d2MaxPx: number;
}

function projectPosePoint(pose: MetricPose, point: readonly [number, number, number], width: number, height: number): { x: number; y: number; depth: number } {
  const [px, py, pz] = pose.position;
  let fx = pose.target[0] - px;
  let fy = pose.target[1] - py;
  let fz = pose.target[2] - pz;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  let rx = -fz;
  let rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  const ux = -rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy;
  const dx = point[0] - px;
  const dy = point[1] - py;
  const dz = point[2] - pz;
  const depth = dx * fx + dy * fy + dz * fz;
  const cx = dx * rx + dz * rz;
  const cy = dx * ux + dy * uy + dz * uz;
  const tanHalf = Math.tan(((pose.fov * Math.PI) / 180) / 2);
  const ndcX = cx / (depth * tanHalf * (width / height));
  const ndcY = cy / (depth * tanHalf);
  return { x: (ndcX * 0.5 + 0.5) * width, y: (-ndcY * 0.5 + 0.5) * height, depth };
}

/**
 * 背景平移與旋轉抖動：對每格取地面上的幾個固定世界點，分別投影到前、當、後三格畫面，
 * 計算畫面位置的逐格加速度（二階差）之平均、p95 與最大值。
 */
export function backgroundJitterStats(
  frames: readonly BackgroundJitterSampleFrame[],
  opts: { width?: number; height?: number } = {},
): BackgroundJitterStats {
  const width = opts.width ?? 1080;
  const height = opts.height ?? 1920;
  const d2: number[] = [];
  for (let i = 1; i + 1 < frames.length; i++) {
    const prev = frames[i - 1]!;
    const curr = frames[i]!;
    const next = frames[i + 1]!;
    for (const pt of curr.groundPoints) {
      const a = projectPosePoint(prev, pt, width, height);
      const b = projectPosePoint(curr, pt, width, height);
      const c = projectPosePoint(next, pt, width, height);
      if (a.depth <= 0 || b.depth <= 0 || c.depth <= 0) continue;
      if (b.x < 0 || b.x > width || b.y < 0 || b.y > height) continue;
      d2.push(Math.hypot(c.x - 2 * b.x + a.x, c.y - 2 * b.y + a.y));
    }
  }
  const sorted = [...d2].sort((a, b) => a - b);
  const mean = d2.reduce((s, v) => s + v, 0) / Math.max(1, d2.length);
  return {
    samples: d2.length,
    d2MeanPx: Math.round(mean * 1000) / 1000,
    d2P95Px: Math.round(quantile(sorted, 0.95) * 1000) / 1000,
    d2MaxPx: Math.round((sorted[sorted.length - 1] ?? 0) * 1000) / 1000,
  };
}

export interface DisplacementStats {
  /** 相鄰格位移的最大值（公尺） */
  maxStepM: number;
  /** 某格位移 ÷ 前後各 window 格（不含自己）位移平均 的最大值；越接近 1 越平順 */
  maxSpikeRatio: number;
  /** 位移超過鄰近平均 ratio 倍、且大於 minStepM 的格數 */
  spikeFrames: number;
}

/** 相鄰格位移的尖峰：位移序列 d[i] = |p[i] − p[i−1]|，找某一格突然比前後大很多 */
export function displacementSpikes(
  positions: ReadonlyArray<readonly [number, number, number]>,
  opts: { window?: number; ratio?: number; minStepM?: number } = {},
): DisplacementStats {
  const window = opts.window ?? 8;
  const ratio = opts.ratio ?? 2.5;
  const minStep = opts.minStepM ?? 8;
  const d: number[] = [];
  for (let i = 1; i < positions.length; i++) {
    const a = positions[i - 1]!;
    const b = positions[i]!;
    d.push(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  let maxStep = 0;
  let maxRatio = 0;
  let spikes = 0;
  for (let i = 0; i < d.length; i++) {
    maxStep = Math.max(maxStep, d[i]!);
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - window); k <= Math.min(d.length - 1, i + window); k++) {
      if (k === i) continue;
      sum += d[k]!;
      n++;
    }
    const mean = n > 0 ? sum / n : 0;
    const r = mean > 1e-6 ? d[i]! / mean : d[i]! > minStep ? Infinity : 0;
    if (Number.isFinite(r)) maxRatio = Math.max(maxRatio, r);
    if (d[i]! > minStep && r > ratio) spikes++;
  }
  return { maxStepM: round1(maxStep), maxSpikeRatio: Math.round(maxRatio * 100) / 100, spikeFrames: spikes };
}

// ───────────────────────── 前方可見距離與地形遮擋（T-20261201-03） ─────────────────────────

type Vec3 = [number, number, number];
export interface MetricPose {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  /** 垂直視角（度） */
  fov: number;
}

/**
 * 畫面像素 (px, py)（左上為原點）對應的世界座標視線方向（單位向量）。
 * 與 `projectToScreen`、three 的 lookAt＋透視相同：right = forward × up，垂直視角 fov。
 */
export function screenRayDirection(pose: MetricPose, px: number, py: number, width: number, height: number): Vec3 {
  let fx = pose.target[0] - pose.position[0];
  let fy = pose.target[1] - pose.position[1];
  let fz = pose.target[2] - pose.position[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  // right = forward × (0,1,0) = (-fz, 0, fx)
  let rx = -fz;
  let rz = fx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  // up' = right × forward
  const ux = 0 * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - 0 * fx;
  const tanHalf = Math.tan(((pose.fov * Math.PI) / 180) / 2);
  const ndcX = (px / width) * 2 - 1;
  const ndcY = 1 - (py / height) * 2;
  const sx = ndcX * tanHalf * (width / height);
  const sy = ndcY * tanHalf;
  const dx = fx + sx * rx + sy * ux;
  const dy = fy + sy * uy;
  const dz = fz + sx * rz + sy * uz;
  const dl = Math.hypot(dx, dy, dz) || 1;
  return [dx / dl, dy / dl, dz / dl];
}

/**
 * 視線沿地形行進，回傳第一次碰到地面的水平距離（離出發點，公尺）；一直到 maxM 都沒碰到（看到天空或超出範圍）回 null。
 * 步長隨距離放大（遠處地形變化慢），碰到之後二分求交點。
 */
export function rayGroundHit(origin: readonly [number, number, number], dir: readonly [number, number, number], heightAt: (x: number, z: number) => number, maxM = 30_000): { horizontalM: number; point: Vec3 } | null {
  if (dir[1] >= 0) return null;
  const hor = Math.hypot(dir[0], dir[2]);
  const at = (t: number): Vec3 => [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
  const below = (t: number) => {
    const p = at(t);
    return p[1] <= heightAt(p[0], p[2]);
  };
  let prev = 0;
  let t = 5;
  while (prev < maxM) {
    if (below(t)) {
      let lo = prev;
      let hi = t;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        if (below(mid)) hi = mid;
        else lo = mid;
      }
      return { horizontalM: hor * hi, point: at(hi) };
    }
    prev = t;
    t += Math.max(8, t * 0.012);
  }
  return null;
}

/**
 * 畫面上緣往下 fracFromTop（0–1）那一列、水平置中的視線，碰到地面的點離 anchor（車手）多遠（沿鏡頭朝向的水平投影，公尺）。
 * 這一列看到天空（沒碰到地面，或碰到的點超過 capM）回 null。
 */
export function forwardVisibleDistanceM(
  pose: MetricPose,
  anchor: readonly [number, number, number],
  heightAt: (x: number, z: number) => number,
  opts: { fracFromTop?: number; width?: number; height?: number; capM?: number } = {},
): number | null {
  const w = opts.width ?? 1080;
  const h = opts.height ?? 1920;
  const dir = screenRayDirection(pose, w / 2, (opts.fracFromTop ?? 0.15) * h, w, h);
  const hit = rayGroundHit(pose.position, dir, heightAt, opts.capM ?? 30_000);
  if (!hit) return null;
  const hx = pose.target[0] - pose.position[0];
  const hz = pose.target[2] - pose.position[2];
  const hl = Math.hypot(hx, hz) || 1;
  const ahead = ((hit.point[0] - anchor[0]) * hx + (hit.point[2] - anchor[2]) * hz) / hl;
  return ahead;
}

/** from → to 的線段是否被地形擋住（沿線取樣，任何一點低於地面 − 容許值就算擋住） */
export function segmentBlockedByTerrain(from: readonly [number, number, number], to: readonly [number, number, number], heightAt: (x: number, z: number) => number, opts: { stepM?: number; toleranceM?: number; endMarginM?: number } = {}): boolean {
  const step = opts.stepM ?? 12;
  const tol = opts.toleranceM ?? 0;
  const len = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  // 最後 endMarginM 不檢查：終點本身貼著地面
  const usable = Math.max(0, len - (opts.endMarginM ?? 6));
  const n = Math.max(2, Math.ceil(usable / step));
  for (let i = 1; i <= n; i++) {
    const u = (usable * i) / n / (len || 1);
    const x = from[0] + (to[0] - from[0]) * u;
    const y = from[1] + (to[1] - from[1]) * u;
    const z = from[2] + (to[2] - from[2]) * u;
    if (y < heightAt(x, z) - tol) return true;
  }
  return false;
}
