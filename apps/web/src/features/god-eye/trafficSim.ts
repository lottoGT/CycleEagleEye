/**
 * 觀戰室／車手地圖的即時車流純計算（不依賴 Cesium、Leaflet 或 DOM）：
 * - 路況色階（綠／琥珀／橘紅／紫紅虛線／中性灰）
 * - 路線依路況切段（同向優先、對向補齊、無資料誠實標示）
 * - 密度與車速推算（有 VD 流量時依 k = q / v 縮放；無流量時採示意車距；總車數上限 400）
 * - 台灣靠右行駛側向偏移（same 右側 +3.5 m、opposite 左側 -3.5 m）
 * - 非閃爍車輛模擬器（更新時保留既有位置、不全部重生）
 */
import {
  positionAtDistance,
  sliceByDistance,
  smoothedHeadingAt,
  type LatLng,
  type RoutePoint,
  type RouteTrafficSegment,
  type TrafficDirection,
  type TrafficStatus,
} from '@cgel/shared';

// ───────────────────────── 常數與色階 ─────────────────────────

export const TRAFFIC_MAX_TOTAL_VEHICLES = 400;
export const TRAFFIC_MAX_VEHICLES_PER_KM = 35;
export const TRAFFIC_VOLUME_SCALE = 0.35;
export const TRAFFIC_MIN_SPEED_MPS = 1.5;
export const TRAFFIC_LANE_OFFSET_M = 3.5;
export const TRAFFIC_CAR_HEIGHT_OFFSET_M = 1.5;
export const TRAFFIC_DISPLAY_MAX_DIST_M = 15_000;

export const TRAFFIC_SCHEMATIC_SPACING_M: Record<Exclude<TrafficStatus, 'closed' | 'no_data'>, number> = {
  flowing: 150,
  busy: 80,
  congested: 35,
};

export const TRAFFIC_FALLBACK_SPEED_KMH: Record<Exclude<TrafficStatus, 'closed' | 'no_data'>, number> = {
  flowing: 55,
  busy: 35,
  congested: 15,
};

export interface TrafficStatusMeta {
  status: TrafficStatus;
  label: string;
  color: string;
  dashed: boolean;
  description: string;
}

export const TRAFFIC_STATUS_ORDER: readonly TrafficStatus[] = [
  'flowing',
  'busy',
  'congested',
  'closed',
  'no_data',
] as const;

export const TRAFFIC_STATUS_META: Record<TrafficStatus, TrafficStatusMeta> = {
  flowing: {
    status: 'flowing',
    label: '順暢',
    color: '#22c55e',
    dashed: false,
    description: '車流順暢',
  },
  busy: {
    status: 'busy',
    label: '車多',
    color: '#f59e0b',
    dashed: false,
    description: '車多漸慢',
  },
  congested: {
    status: 'congested',
    label: '壅塞',
    color: '#ea4315',
    dashed: false,
    description: '壅塞緩行',
  },
  closed: {
    status: 'closed',
    label: '封閉',
    color: '#c026d3',
    dashed: true,
    description: '道路封閉',
  },
  no_data: {
    status: 'no_data',
    label: '無資料',
    color: '#94a3b8',
    dashed: false,
    description: '無資料路段',
  },
};

export function trafficStatusMeta(status: TrafficStatus): TrafficStatusMeta {
  return TRAFFIC_STATUS_META[status];
}

export function trafficStatusColor(status: TrafficStatus): string {
  return TRAFFIC_STATUS_META[status].color;
}

/** 路線上至少有一段不是 no_data 時回傳 true */
export function hasActiveTrafficData(segments: readonly Pick<RouteTrafficSegment, 'status'>[]): boolean {
  return segments.some((s) => s.status !== 'no_data');
}

// ───────────────────────── 路線變色切段 ─────────────────────────

export interface TrafficRouteRun {
  startDistM: number;
  endDistM: number;
  status: TrafficStatus;
  color: string;
  dashed: boolean;
  points: RoutePoint[];
}

function pickRouteLineStatusAt(segments: readonly RouteTrafficSegment[], midDistM: number): TrafficStatus {
  let oppStatus: TrafficStatus | null = null;
  for (const s of segments) {
    if (midDistM < s.startDistM || midDistM > s.endDistM) continue;
    if (s.status === 'no_data') continue;
    if (s.direction === 'same') return s.status;
    if (s.direction === 'opposite' && oppStatus === null) oppStatus = s.status;
  }
  return oppStatus ?? 'no_data';
}

/**
 * 將後端回傳的路況區段對應到路線點位，產出供 3D / 2D 著色的連續段落。
 * 重疊時以同向（same）為主，沒有同向有效資料時退回對向（opposite），否則標為無資料（no_data）。
 */
export function buildTrafficRouteRuns(
  points: readonly RoutePoint[],
  segments: readonly RouteTrafficSegment[],
): TrafficRouteRun[] {
  if (points.length < 2) return [];
  const firstM = points[0]!.distM;
  const lastM = points.at(-1)!.distM;
  if (!(lastM > firstM)) return [];

  if (segments.length === 0) {
    const meta = TRAFFIC_STATUS_META.no_data;
    return [
      {
        startDistM: firstM,
        endDistM: lastM,
        status: 'no_data',
        color: meta.color,
        dashed: meta.dashed,
        points: [...points],
      },
    ];
  }

  const breaks = new Set<number>([firstM, lastM]);
  for (const s of segments) {
    const a = Math.max(firstM, Math.min(lastM, s.startDistM));
    const b = Math.max(firstM, Math.min(lastM, s.endDistM));
    if (b > a) {
      breaks.add(a);
      breaks.add(b);
    }
  }
  const sorted = [...breaks].sort((a, b) => a - b);

  const merged: { startDistM: number; endDistM: number; status: TrafficStatus }[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (!(b > a)) continue;
    const status = pickRouteLineStatusAt(segments, (a + b) / 2);
    const prev = merged.at(-1);
    if (prev && prev.status === status && Math.abs(prev.endDistM - a) < 1e-6) {
      prev.endDistM = b;
    } else {
      merged.push({ startDistM: a, endDistM: b, status });
    }
  }

  return merged
    .map((m) => {
      const meta = TRAFFIC_STATUS_META[m.status];
      return {
        startDistM: m.startDistM,
        endDistM: m.endDistM,
        status: m.status,
        color: meta.color,
        dashed: meta.dashed,
        points: sliceByDistance(points, m.startDistM, m.endDistM),
      };
    })
    .filter((r) => r.points.length >= 2);
}

// ───────────────────────── 速度與密度計算 ─────────────────────────

export function effectiveTrafficSpeedMps(status: TrafficStatus, speedKmh: number | null): number {
  if (status === 'closed' || status === 'no_data') return 0;
  if (speedKmh !== null && Number.isFinite(speedKmh) && speedKmh > 0) {
    return Math.max(TRAFFIC_MIN_SPEED_MPS, speedKmh / 3.6);
  }
  return Math.max(TRAFFIC_MIN_SPEED_MPS, TRAFFIC_FALLBACK_SPEED_KMH[status] / 3.6);
}

export interface DensityCalcOptions {
  volumeScale?: number;
  maxPerKm?: number;
}

/**
 * 計算單一路況區段應繪製的模擬車數量：
 * - no_data 與 closed 一律回 0
 * - 有 volumePerMin 時：k = (volumePerMin / 60) / v，乘上視覺縮放係數，受每公里上限限制
 * - 無 volumePerMin 時：依狀態採示意車距（順暢 150 m、車多 80 m、壅塞 35 m）
 */
export function computeSegmentVehicleCount(
  seg: Pick<RouteTrafficSegment, 'startDistM' | 'endDistM' | 'status' | 'speedKmh' | 'volumePerMin' | 'direction'>,
  opts: DensityCalcOptions = {},
): number {
  if (seg.status === 'no_data' || seg.status === 'closed' || seg.direction === null) return 0;
  const lengthM = seg.endDistM - seg.startDistM;
  if (!Number.isFinite(lengthM) || lengthM < 20) return 0;

  const volumeScale = opts.volumeScale ?? TRAFFIC_VOLUME_SCALE;
  const maxPerKm = opts.maxPerKm ?? TRAFFIC_MAX_VEHICLES_PER_KM;
  const maxForLen = Math.max(1, Math.floor((lengthM / 1000) * maxPerKm));

  if (seg.volumePerMin !== null && Number.isFinite(seg.volumePerMin) && seg.volumePerMin >= 0) {
    if (seg.volumePerMin === 0) return 0;
    const q = seg.volumePerMin / 60;
    const v = effectiveTrafficSpeedMps(seg.status, seg.speedKmh);
    if (!(v > 0)) return 0;
    const nTheory = (q / v) * lengthM;
    const scaled = Math.round(nTheory * volumeScale);
    const minCount = lengthM >= 40 ? 1 : 0;
    return Math.min(maxForLen, Math.max(minCount, scaled));
  }

  const spacing = TRAFFIC_SCHEMATIC_SPACING_M[seg.status];
  const raw = Math.round(lengthM / spacing);
  return Math.min(maxForLen, raw);
}

/**
 * 將各區段的期望車數限制在總上限（預設 400 台）內，超過時依比例縮減並以最大餘數法分配。
 */
export function allocateVehicleCounts(
  segments: readonly Pick<
    RouteTrafficSegment,
    'startDistM' | 'endDistM' | 'status' | 'speedKmh' | 'volumePerMin' | 'direction'
  >[],
  maxTotal = TRAFFIC_MAX_TOTAL_VEHICLES,
  opts: DensityCalcOptions = {},
): number[] {
  const raw = segments.map((s) => computeSegmentVehicleCount(s, opts));
  if (maxTotal <= 0) return raw.map(() => 0);
  const sum = raw.reduce((a, b) => a + b, 0);
  if (sum <= maxTotal) return raw;

  const scale = maxTotal / sum;
  const floored = raw.map((c) => Math.floor(c * scale));
  let remainder = maxTotal - floored.reduce((a, b) => a + b, 0);
  const order = raw
    .map((c, idx) => ({ idx, frac: c * scale - floored[idx]! }))
    .sort((a, b) => b.frac - a.frac);

  for (const item of order) {
    if (remainder <= 0) break;
    if (raw[item.idx]! > 0) {
      floored[item.idx]! += 1;
      remainder--;
    }
  }
  return floored;
}

// ───────────────────────── 側向偏移與車輛定位 ─────────────────────────

const M_PER_DEG_LAT = 111_320;

export function laneLateralOffsetM(direction: TrafficDirection, laneOffsetM = TRAFFIC_LANE_OFFSET_M): number {
  return direction === 'same' ? laneOffsetM : -laneOffsetM;
}

/**
 * 依路線切線方位角 bearingDeg（0 = 北，順時針）與側向偏移 offsetM（正值為右側，負值為左側）偏移座標。
 */
export function offsetLatLngLateral(point: LatLng, bearingDeg: number, offsetM: number): LatLng {
  if (offsetM === 0) return { lat: point.lat, lng: point.lng };
  const rad = (bearingDeg * Math.PI) / 180;
  // 前進單位向量 (East, North) = (sin, cos)，右手法線（右側 +90°）= (cos, -sin)
  const dEastM = offsetM * Math.cos(rad);
  const dNorthM = -offsetM * Math.sin(rad);
  const cosLat = Math.max(0.01, Math.cos((point.lat * Math.PI) / 180));
  return {
    lat: point.lat + dNorthM / M_PER_DEG_LAT,
    lng: point.lng + dEastM / (M_PER_DEG_LAT * cosLat),
  };
}

export interface LocatedTrafficVehicle {
  lat: number;
  lng: number;
  eleM: number;
  headingDeg: number;
}

/**
 * 將路線里程與方向換算成實際世界座標、高度與車頭方位角（完全不做 terrain sampleHeight）。
 */
export function locateTrafficVehicle(
  points: readonly RoutePoint[],
  distM: number,
  direction: TrafficDirection,
  opts: { useRouteElevation?: boolean; heightOffsetM?: number; laneOffsetM?: number } = {},
): LocatedTrafficVehicle | null {
  if (points.length < 2) return null;
  const pos = positionAtDistance(points, distM);
  const roadBearing = smoothedHeadingAt(points, pos.distM, 35, 35);
  const offsetM = laneLateralOffsetM(direction, opts.laneOffsetM);
  const shifted = offsetLatLngLateral(pos, roadBearing, offsetM);
  const baseEle = opts.useRouteElevation !== false && pos.eleM !== null ? pos.eleM : 0;
  const heightOffset = opts.heightOffsetM ?? TRAFFIC_CAR_HEIGHT_OFFSET_M;
  const headingDeg = direction === 'same' ? roadBearing : (roadBearing + 180) % 360;
  return {
    lat: shifted.lat,
    lng: shifted.lng,
    eleM: baseEle + heightOffset,
    headingDeg,
  };
}

// ───────────────────────── 模擬車運動狀態機 ─────────────────────────

export interface SimTrafficLane {
  startDistM: number;
  endDistM: number;
  direction: TrafficDirection;
  status: Exclude<TrafficStatus, 'closed' | 'no_data'>;
  speedMps: number;
  targetCount: number;
  corridorStartM: number;
  corridorEndM: number;
}

export interface SimTrafficCar {
  id: number;
  direction: TrafficDirection;
  distM: number;
  speedMps: number;
  status: Exclude<TrafficStatus, 'closed' | 'no_data'>;
  corridorStartM: number;
  corridorEndM: number;
}

function buildActiveLanes(
  segments: readonly RouteTrafficSegment[],
  maxTotal = TRAFFIC_MAX_TOTAL_VEHICLES,
  opts: DensityCalcOptions = {},
): SimTrafficLane[] {
  const counts = allocateVehicleCounts(segments, maxTotal, opts);
  const lanes: SimTrafficLane[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const targetCount = counts[i] ?? 0;
    if (seg.status === 'no_data' || seg.status === 'closed' || seg.direction === null) continue;
    if (!(seg.endDistM > seg.startDistM)) continue;
    lanes.push({
      startDistM: seg.startDistM,
      endDistM: seg.endDistM,
      direction: seg.direction,
      status: seg.status,
      speedMps: effectiveTrafficSpeedMps(seg.status, seg.speedKmh),
      targetCount,
      corridorStartM: seg.startDistM,
      corridorEndM: seg.endDistM,
    });
  }

  // 將同方向且相連的區段串成連續可通行走廊，讓車子跨段不瞬移
  for (const dir of ['same', 'opposite'] as const) {
    const dirLanes = lanes.filter((l) => l.direction === dir).sort((a, b) => a.startDistM - b.startDistM);
    let group: SimTrafficLane[] = [];
    const flush = () => {
      if (group.length === 0) return;
      const cStart = group[0]!.startDistM;
      const cEnd = group.at(-1)!.endDistM;
      for (const l of group) {
        l.corridorStartM = cStart;
        l.corridorEndM = cEnd;
      }
      group = [];
    };
    for (const lane of dirLanes) {
      const prev = group.at(-1);
      if (!prev || Math.abs(prev.endDistM - lane.startDistM) <= 1) {
        group.push(lane);
      } else {
        flush();
        group.push(lane);
      }
    }
    flush();
  }

  return lanes;
}

function findLaneFor(lanes: readonly SimTrafficLane[], direction: TrafficDirection, distM: number): SimTrafficLane | null {
  for (const l of lanes) {
    if (l.direction !== direction) continue;
    if (distM >= l.startDistM && distM <= l.endDistM) return l;
  }
  return null;
}

function wrapInRange(value: number, start: number, end: number): number {
  const span = end - start;
  if (!(span > 0)) return start;
  const offset = (((value - start) % span) + span) % span;
  return start + offset;
}

/**
 * 維護所有模擬車位置與速度：
 * - 更新路況時保留仍在有效區段內的車輛（只調速與局部增減，不全部重生閃爍）
 * - 以真實時間 dt（秒）前進，不隨重播倍速改變
 */
export class TrafficSimulator {
  private lanes: SimTrafficLane[] = [];
  private cars: SimTrafficCar[] = [];
  private nextId = 1;

  constructor(
    private readonly maxTotal = TRAFFIC_MAX_TOTAL_VEHICLES,
    private readonly opts: DensityCalcOptions = {},
  ) {}

  get vehicles(): readonly SimTrafficCar[] {
    return this.cars;
  }

  get activeLanes(): readonly SimTrafficLane[] {
    return this.lanes;
  }

  clear(): void {
    this.lanes = [];
    this.cars = [];
  }

  sync(segments: readonly RouteTrafficSegment[]): void {
    const nextLanes = buildActiveLanes(segments, this.maxTotal, this.opts);
    const buckets = new Map<SimTrafficLane, SimTrafficCar[]>();
    for (const l of nextLanes) buckets.set(l, []);

    // 保留仍在有效區段內的既有車輛
    for (const car of this.cars) {
      const hit = findLaneFor(nextLanes, car.direction, car.distM);
      if (!hit) continue;
      car.speedMps = hit.speedMps;
      car.status = hit.status;
      car.corridorStartM = hit.corridorStartM;
      car.corridorEndM = hit.corridorEndM;
      buckets.get(hit)!.push(car);
    }

    const updated: SimTrafficCar[] = [];
    for (const lane of nextLanes) {
      const existing = buckets.get(lane)!;
      if (existing.length > lane.targetCount) {
        // 均勻保留需要的數量，避免全部閃退
        existing.sort((a, b) => a.distM - b.distM);
        updated.push(...existing.slice(0, lane.targetCount));
      } else {
        updated.push(...existing);
        const need = lane.targetCount - existing.length;
        const span = lane.endDistM - lane.startDistM;
        for (let k = 0; k < need; k++) {
          const frac = (k + 0.5) / need;
          const distM = lane.startDistM + span * frac;
          updated.push({
            id: this.nextId++,
            direction: lane.direction,
            distM,
            speedMps: lane.speedMps,
            status: lane.status,
            corridorStartM: lane.corridorStartM,
            corridorEndM: lane.corridorEndM,
          });
        }
      }
    }

    this.lanes = nextLanes;
    this.cars = updated;
  }

  step(dtS: number): void {
    if (!Number.isFinite(dtS) || dtS <= 0 || this.cars.length === 0) return;
    for (const car of this.cars) {
      const sign = car.direction === 'same' ? 1 : -1;
      const rawNext = car.distM + sign * car.speedMps * dtS;
      car.distM = wrapInRange(rawNext, car.corridorStartM, car.corridorEndM);
      const lane = findLaneFor(this.lanes, car.direction, car.distM);
      if (lane) {
        car.speedMps = lane.speedMps;
        car.status = lane.status;
      }
    }
  }
}
