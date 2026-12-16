/**
 * 路線里程、爬升累計、Catmull-Rom 曲線平滑採樣、地形高程採樣與 5 位車手隊形模擬的純函式。
 */
import type { ToonRoutePoint, ToonTerrainGrid } from './types.js';

export const FULL_PROTOTYPE_FPS = 30;
export const FULL_PROTOTYPE_DURATION_S = 12;
export const FULL_PROTOTYPE_FRAMES = FULL_PROTOTYPE_FPS * FULL_PROTOTYPE_DURATION_S;

/**
 * 影片時間壓縮倍率：1 秒影片 = 12 秒真實騎乘時間（12 秒影片 = 144 秒真實騎乘）。
 * 18 km/h（5 m/s）爬坡對應 60 m/s 影片推進，12 秒涵蓋 720 m 含大型髮夾彎的爬坡段。
 */
export const SIM_TIME_SCALE = 12;

/**
 * 12 秒內領頭車手在 2 km 路段上的起迄位置（520 m -> 1240 m），
 * 前 4 秒平穩爬升、中段（4–8 秒）完整經過 780–1020 m 明顯大彎道、後段平順出彎。
 */
export const RIDE_START_SEGMENT_M = 520;
export const RIDE_TRAVEL_DIST_M = 720;

export interface RoutePoint3D {
  x: number;
  y: number;
  z: number;
}

export interface RouteMetrics {
  cumulativeDistM: number[];
  cumulativeGainM: number[];
  totalDistM: number;
  totalGainM: number;
}

/** 計算折線的累計水平距離與累計正爬升（可設定雜訊過濾門檻） */
export function computeRouteMetrics(points: readonly RoutePoint3D[], gainThresholdM = 0): RouteMetrics {
  if (points.length === 0) {
    return { cumulativeDistM: [], cumulativeGainM: [], totalDistM: 0, totalGainM: 0 };
  }
  const cumulativeDistM: number[] = [0];
  const cumulativeGainM: number[] = [0];
  let dist = 0;
  let gain = 0;
  let refY = points[0]!.y;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    dist += Math.hypot(b.x - a.x, b.z - a.z);
    const dy = b.y - refY;
    if (dy > gainThresholdM) {
      gain += dy;
      refY = b.y;
    } else if (dy < -gainThresholdM) {
      refY = b.y;
    }
    cumulativeDistM.push(dist);
    cumulativeGainM.push(gain);
  }
  return { cumulativeDistM, cumulativeGainM, totalDistM: dist, totalGainM: gain };
}

/** 在高程格點上做雙線性內插，超出邊界時鉗制在邊緣 */
export function sampleTerrainHeight(grid: ToonTerrainGrid, x: number, z: number): number {
  const u = ((x - grid.minX) / Math.max(1e-6, grid.maxX - grid.minX)) * (grid.cols - 1);
  const v = ((z - grid.minZ) / Math.max(1e-6, grid.maxZ - grid.minZ)) * (grid.rows - 1);
  const c0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(u)));
  const r0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(v)));
  const fx = Math.max(0, Math.min(1, u - c0));
  const fz = Math.max(0, Math.min(1, v - r0));
  const h00 = grid.heights[r0 * grid.cols + c0] ?? 0;
  const h10 = grid.heights[r0 * grid.cols + c0 + 1] ?? h00;
  const h01 = grid.heights[(r0 + 1) * grid.cols + c0] ?? h00;
  const h11 = grid.heights[(r0 + 1) * grid.cols + c0 + 1] ?? h00;
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

/** 有限差分求地形法向量（單位向量，朝上） */
export function sampleTerrainNormal(grid: ToonTerrainGrid, x: number, z: number, eps = 6): [number, number, number] {
  const hL = sampleTerrainHeight(grid, x - eps, z);
  const hR = sampleTerrainHeight(grid, x + eps, z);
  const hU = sampleTerrainHeight(grid, x, z - eps);
  const hD = sampleTerrainHeight(grid, x, z + eps);
  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hU - hD;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export interface RouteSample {
  x: number;
  y: number;
  z: number;
  /** 單位前進切向量 */
  tx: number;
  ty: number;
  tz: number;
  /** 水平右側單位向量（Forward × Up） */
  rx: number;
  rz: number;
  /** Three.js Y 軸偏航角（讓 +Z 模型朝向前進方向時為 atan2(tx, tz)） */
  yaw: number;
  /** 上坡仰角（弧度，上坡為正） */
  pitch: number;
  /** 平滑坡度百分比（%） */
  gradePct: number;
  segmentDistM: number;
  totalDistM: number;
  totalGainM: number;
  eleM: number;
}

/** 一維均勻 Catmull-Rom 樣條內插（消除折線轉角） */
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** 使用 Catmull-Rom 樣條依弧長平滑採樣路線點（轉彎處圓滑不折角） */
function sampleSmoothPoint(route: readonly ToonRoutePoint[], targetDistM: number): ToonRoutePoint {
  const n = route.length;
  const first = route[0]!;
  const last = route[n - 1]!;
  if (n <= 1 || targetDistM <= first.segmentDistM) return first;
  if (targetDistM >= last.segmentDistM) return last;

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (route[mid]!.segmentDistM <= targetDistM) lo = mid;
    else hi = mid;
  }

  const p0 = route[Math.max(0, lo - 1)]!;
  const p1 = route[lo]!;
  const p2 = route[hi]!;
  const p3 = route[Math.min(n - 1, hi + 1)]!;
  const span = Math.max(1e-6, p2.segmentDistM - p1.segmentDistM);
  const t = Math.max(0, Math.min(1, (targetDistM - p1.segmentDistM) / span));

  // 座標用 Catmull-Rom 平滑，避免轉彎折角；距離與累計爬升保持線性單調遞增
  return {
    x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
    y: catmullRom(p0.y, p1.y, p2.y, p3.y, t),
    z: catmullRom(p0.z, p1.z, p2.z, p3.z, t),
    eleM: p1.eleM + (p2.eleM - p1.eleM) * t,
    segmentDistM: p1.segmentDistM + (p2.segmentDistM - p1.segmentDistM) * t,
    totalDistM: p1.totalDistM + (p2.totalDistM - p1.totalDistM) * t,
    totalGainM: p1.totalGainM + (p2.totalGainM - p1.totalGainM) * t,
  };
}

/** 依路段弧長採樣圓滑位置、切向、平滑坡度與累計里程／爬升 */
export function sampleRouteAtDistance(
  route: readonly ToonRoutePoint[],
  segmentDistM: number,
  tangentWindowM = 14,
): RouteSample {
  const lastDist = route[route.length - 1]!.segmentDistM;
  const clamped = Math.max(0, Math.min(lastDist, segmentDistM));
  const p = sampleSmoothPoint(route, clamped);
  const back = sampleSmoothPoint(route, Math.max(0, clamped - tangentWindowM));
  const ahead = sampleSmoothPoint(route, Math.min(lastDist, clamped + tangentWindowM));

  const dx = ahead.x - back.x;
  const dy = ahead.y - back.y;
  const dz = ahead.z - back.z;
  const horizLen = Math.hypot(dx, dz) || 1;
  const len3 = Math.hypot(dx, dy, dz) || 1;

  const tx = dx / len3;
  const ty = dy / len3;
  const tz = dz / len3;
  // Forward × Up = (-tz, 0, tx)
  const rx = -dz / horizLen;
  const rz = dx / horizLen;
  const yaw = Math.atan2(dx, dz);
  const pitch = Math.atan2(dy, horizLen);

  // 坡度改用寬視窗（±75 m）採樣真實海拔差，平滑反映陽明山爬坡感、避免 SRTM 雜訊造成劇烈跳動
  const gradeWin = 75;
  const gBack = sampleSmoothPoint(route, Math.max(0, clamped - gradeWin));
  const gAhead = sampleSmoothPoint(route, Math.min(lastDist, clamped + gradeWin));
  const gSpan = Math.max(1, gAhead.segmentDistM - gBack.segmentDistM);
  const gradePct = ((gAhead.eleM - gBack.eleM) / gSpan) * 100;

  return {
    x: p.x,
    y: p.y,
    z: p.z,
    tx,
    ty,
    tz,
    rx,
    rz,
    yaw,
    pitch,
    gradePct,
    segmentDistM: p.segmentDistM,
    totalDistM: p.totalDistM,
    totalGainM: p.totalGainM,
    eleM: p.eleM,
  };
}

/**
 * 固定以 12 秒基準計算領頭車手的路段進度，
 * 讓 4 秒天氣短片與 12 秒晴天片的前 4 秒畫面完全一致。
 */
export function leadDistanceForFrame(
  frame: number,
  routeLengthM: number,
  fullFrames = FULL_PROTOTYPE_FRAMES,
): number {
  const start = Math.min(RIDE_START_SEGMENT_M, Math.max(0, routeLengthM * 0.25));
  const maxTravel = Math.max(100, Math.min(RIDE_TRAVEL_DIST_M, routeLengthM - start - 140));
  const t = Math.max(0, Math.min(1, frame / Math.max(1, fullFrames - 1)));
  return start + t * maxTravel;
}

export type RiderRole = 'peloton' | 'chaser' | 'suspect-car';

export interface RiderSpec {
  id: string;
  name: string;
  color: string;
  role: RiderRole;
  /** t=0 時落後領頭車手的初始距離（公尺） */
  initialLagM: number;
  /** 基礎騎乘時速（km/h） */
  baseSpeedKmh: number;
  /** 道路橫向偏移（公尺，正為右） */
  lateralOffsetM: number;
  /** 踏頻（RPM） */
  cadenceRpm: number;
  /** 初始曲柄相位（弧度） */
  phaseOffsetRad: number;
  /** 若中途疑似改搭車：切換時刻（影片秒數）與搭車時速（km/h） */
  carSwitchVideoSec?: number;
  carSpeedKmh?: number;
}

/**
 * 雛形 5 位車友配置（符合 T-25-09 規格）：
 * - 前 3 位（阿明、小瑜、大凱）間距 14 m／27 m，組成主集團（<= 40 m）；
 * - 第 4 位（阿傑）落後約 88 m、正常爬坡（~17.5 km/h）；
 * - 第 5 位（小吳）前段遠遠落後 > 2.2 km（12 km/h），於 t=2.5s 改搭車飆至 70 km/h。
 */
export const PROTOTYPE_RIDERS: readonly RiderSpec[] = [
  {
    id: 'lead',
    name: '阿明',
    color: '#2563eb',
    role: 'peloton',
    initialLagM: 0,
    baseSpeedKmh: 18.0,
    lateralOffsetM: 0.3,
    cadenceRpm: 76,
    phaseOffsetRad: 0.2,
  },
  {
    id: 'peloton-2',
    name: '小瑜',
    color: '#d97706',
    role: 'peloton',
    initialLagM: 14,
    baseSpeedKmh: 18.0,
    lateralOffsetM: -1.7,
    cadenceRpm: 80,
    phaseOffsetRad: 2.1,
  },
  {
    id: 'peloton-3',
    name: '大凱',
    color: '#dc2626',
    role: 'peloton',
    initialLagM: 27,
    baseSpeedKmh: 17.9,
    lateralOffsetM: 1.7,
    cadenceRpm: 74,
    phaseOffsetRad: 4.3,
  },
  {
    id: 'chaser',
    name: '阿傑',
    color: '#059669',
    role: 'chaser',
    initialLagM: 88,
    baseSpeedKmh: 17.4,
    lateralOffsetM: -0.6,
    cadenceRpm: 72,
    phaseOffsetRad: 1.1,
  },
  {
    id: 'suspect',
    name: '小吳',
    color: '#9333ea',
    role: 'suspect-car',
    initialLagM: 2250,
    baseSpeedKmh: 12.0,
    lateralOffsetM: -1.1,
    cadenceRpm: 62,
    phaseOffsetRad: 3.4,
    carSwitchVideoSec: 2.5,
    carSpeedKmh: 70.0,
  },
];

export interface RiderPose extends RiderSpec {
  sample: RouteSample;
  /** 該車手目前相對於 2 km 路段起點的距離（可能為負，代表尚在 2 km 路段之前） */
  rawSegmentDistM: number;
  /** 該車手在整條路線上的累計距離（公尺） */
  routeTotalDistM: number;
  /** 目前即時時速（km/h） */
  speedKmh: number;
  /** 是否已進入 3D 2 km 路段範圍內 */
  onSegment: boolean;
  worldX: number;
  worldY: number;
  worldZ: number;
}

/** 計算單一車手在指定影片秒數下的累計位移與即時時速（純函式） */
export function evaluateRiderKinematics(
  spec: RiderSpec,
  videoTimeSec: number,
  leadStartDistM: number,
  segmentOriginTotalDistM: number,
): { rawSegmentDistM: number; routeTotalDistM: number; speedKmh: number } {
  const t = Math.max(0, videoTimeSec);
  const startSegDist = leadStartDistM - spec.initialLagM;
  const baseMps = spec.baseSpeedKmh / 3.6;

  let travelM: number;
  let speedKmh = spec.baseSpeedKmh;

  if (spec.carSwitchVideoSec !== undefined && spec.carSpeedKmh !== undefined && t > spec.carSwitchVideoSec) {
    const beforeRealSec = spec.carSwitchVideoSec * SIM_TIME_SCALE;
    const afterRealSec = (t - spec.carSwitchVideoSec) * SIM_TIME_SCALE;
    const carMps = spec.carSpeedKmh / 3.6;
    travelM = beforeRealSec * baseMps + afterRealSec * carMps;
    speedKmh = spec.carSpeedKmh;
  } else {
    travelM = t * SIM_TIME_SCALE * baseMps;
  }

  const rawSegmentDistM = startSegDist + travelM;
  const routeTotalDistM = segmentOriginTotalDistM + rawSegmentDistM;
  return { rawSegmentDistM, routeTotalDistM, speedKmh };
}

/** 計算該格 5 位車手在 3D 世界中的位置、速度與朝向（純函式） */
export function computeRiderPoses(
  frame: number,
  route: readonly ToonRoutePoint[],
  fullFrames = FULL_PROTOTYPE_FRAMES,
  fps = FULL_PROTOTYPE_FPS,
): RiderPose[] {
  const routeLen = route[route.length - 1]!.segmentDistM;
  const leadStart = Math.min(RIDE_START_SEGMENT_M, Math.max(0, routeLen * 0.25));
  const segOriginTotalDist = route[0]!.totalDistM - route[0]!.segmentDistM;
  // 確保領頭車手進度與 leadDistanceForFrame 對齊
  const maxDurationSec = (fullFrames - 1) / fps;
  const videoTimeSec = Math.max(0, Math.min(maxDurationSec, frame / fps));

  return PROTOTYPE_RIDERS.map((spec) => {
    const kin = evaluateRiderKinematics(spec, videoTimeSec, leadStart, segOriginTotalDist);
    const onSegment = kin.rawSegmentDistM >= 0 && kin.rawSegmentDistM <= routeLen;
    const clampedDist = Math.max(0, Math.min(routeLen, kin.rawSegmentDistM));
    const sample = sampleRouteAtDistance(route, clampedDist, 12);
    // 道路表面高於地形基準 0.44 m，確保車輪穩貼路面不穿模
    return {
      ...spec,
      sample,
      rawSegmentDistM: kin.rawSegmentDistM,
      routeTotalDistM: kin.routeTotalDistM,
      speedKmh: kin.speedKmh,
      onSegment,
      worldX: sample.x + sample.rx * spec.lateralOffsetM,
      worldY: sample.y + 0.44,
      worldZ: sample.z + sample.rz * spec.lateralOffsetM,
    };
  });
}
