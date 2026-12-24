/**
 * 低多邊形卡通街景動態車流系統（純函式模擬）：
 * - 5 種台灣常見車種：小客車（sedan）、計程車（taxi）、公車（bus）、機車（scooter）、小貨車（truck）；
 * - 台灣靠右行駛（右手法線 (-dz, dx) 偏移）、依 OSM 道路等級決定車速、支援對向車與同向超車、車輪依里程轉動；
 * - 嚴格只走機動車道（絕不進自行車道、步道或水面）；山路車流較稀疏且不放大型公車；
 * - 偶爾出現輕鬆趣味的不守交通規則行為（約每 20–30 秒騎乘畫面一次）：
 *   機車鑽車縫、跨越車道線、未打方向燈急切車道、併排停車、紅線停車；
 * - 安全底線：絕不撞到、穿過或近距離逼近車手（與車手保持 ≥ 4.8 m 安全距離）、車與車絕不重疊、不長時間擋住主角。
 */
import type { RecapMapRoadKind } from '@cgel/shared';
import { buildTileClassGrid, TILE_CLASS, tileId, tileOf, type MapWorldIndex, type WorldRoad } from '../map3d/world.js';
import { hash2D } from '../toon/prng.js';
import { distSqPointToSegment2D, pointInPolygonXZ } from './buildingOcclusion.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

export type TrafficVehicleKind = 'sedan' | 'taxi' | 'bus' | 'scooter' | 'truck';

export type TrafficViolationKind =
  | 'none'
  | 'lane_split'
  | 'line_cross'
  | 'abrupt_lane_change'
  | 'double_park'
  | 'red_line_park';

export interface VehicleSpec {
  lengthM: number;
  widthM: number;
  wheelRadiusM: number;
  speedFactor: number;
}

export const VEHICLE_SPECS: Record<TrafficVehicleKind, VehicleSpec> = {
  sedan: { lengthM: 4.3, widthM: 1.84, wheelRadiusM: 0.34, speedFactor: 1.0 },
  taxi: { lengthM: 4.35, widthM: 1.86, wheelRadiusM: 0.34, speedFactor: 1.04 },
  bus: { lengthM: 8.6, widthM: 2.42, wheelRadiusM: 0.45, speedFactor: 0.78 },
  scooter: { lengthM: 1.95, widthM: 0.85, wheelRadiusM: 0.24, speedFactor: 1.12 },
  truck: { lengthM: 4.55, widthM: 1.84, wheelRadiusM: 0.34, speedFactor: 0.88 },
};

export const SEDAN_COLORS = [
  '#edf1f5', // 珍珠白
  '#6ea8d6', // 天空藍
  '#7ba887', // 鼠尾草綠
  '#d25e54', // 磚紅
  '#c6cdd5', // 銀灰
  '#496482', // 深藍灰
] as const;

export const SCOOTER_COLORS = [
  '#e05a4f',
  '#4593b8',
  '#f0f3f5',
  '#56a66a',
  '#e6a938',
  '#6a648a',
] as const;

export const BUS_ACCENT_COLORS = ['#2e858c', '#3c78b8', '#489660'] as const;

/** 允許機動車輛行駛的 OSM 道路種類（嚴格排除 cycleway 與 path） */
export const TRAFFIC_ROAD_KINDS = new Set<RecapMapRoadKind>([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'residential',
]);

const ROAD_BASE_SPEED_MPS: Record<RecapMapRoadKind, number> = {
  motorway: 16,
  trunk: 14,
  primary: 12.5,
  secondary: 11.0,
  tertiary: 9.5,
  residential: 7.2,
  cycleway: 0,
  path: 0,
};

/** 與任一車手之間必須維持的最小安全間距（公尺，不含車長半徑） */
export const TRAFFIC_MIN_RIDER_CLEARANCE_M = 5.0;

/** 同車道前後車最小安全淨距（公尺） */
export const TRAFFIC_MIN_VEHICLE_GAP_M = 2.6;

export interface TrafficRoadPolyline {
  id: number;
  kind: RecapMapRoadKind;
  widthM: number;
  pts: Float32Array;
  cumDist: Float32Array;
  totalLen: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  isMountain: boolean;
}

export interface TrafficAgent {
  id: number;
  roadIndex: number;
  kind: TrafficVehicleKind;
  color: string;
  /** +1 順向、-1 逆向（皆依行駛方向靠右行駛） */
  dir: 1 | -1;
  /** 初始里程位置（公尺） */
  initialDistM: number;
  /** 基礎巡航速度（公尺/秒；違停為 0） */
  speedMps: number;
  /** 不守交通規則行為（大多數為 'none'） */
  violation: TrafficViolationKind;
  /** 違規行為的相位偏移（秒） */
  violationPhaseSec: number;
  /** 若為紅線違停，標記車身旁需繪製紅線 */
  redCurb: boolean;
}

export interface TrafficPlan {
  roads: TrafficRoadPolyline[];
  agents: TrafficAgent[];
  waterBlocked: (x: number, z: number) => boolean;
}

/** Positive lateral distance is the right side in the direction of travel. */
export interface RoadAxis {
  x: number;
  z: number;
  rx: number;
  rz: number;
}
export function signedLaneOffset(axis: RoadAxis, x: number, z: number) {
  return (x - axis.x) * axis.rx + (z - axis.z) * axis.rz;
}

export interface EvaluatedVehicle {
  roadAxis?: RoadAxis;
  id: number;
  kind: TrafficVehicleKind;
  color: string;
  x: number;
  y: number;
  z: number;
  rotY: number;
  wheelAngle: number;
  violation: TrafficViolationKind;
  /** 若為併排／紅線違停或急切，可選擇顯示雙黃警示燈 */
  hazardBlink: boolean;
  redCurb: boolean;
  lengthM: number;
  widthM: number;
}

export interface ActiveRiderPoint {
  x: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep01(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** 沿道路折線依距離取樣位置與單位切線方向（彎道平滑朝向） */
export function sampleTrafficRoad(
  road: TrafficRoadPolyline,
  distM: number,
  dir: 1 | -1,
): { x: number; z: number; dx: number; dz: number; rx: number; rz: number } {
  const s = clamp(distM, 0, road.totalLen);
  const { pts, cumDist } = road;
  const n = cumDist.length;

  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumDist[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }

  const segStart = cumDist[lo]!;
  const segEnd = cumDist[lo + 1]!;
  const span = Math.max(1e-5, segEnd - segStart);
  const u = clamp((s - segStart) / span, 0, 1);

  const x0 = pts[lo * 2]!;
  const z0 = pts[lo * 2 + 1]!;
  const x1 = pts[(lo + 1) * 2]!;
  const z1 = pts[(lo + 1) * 2 + 1]!;
  const x = x0 + (x1 - x0) * u;
  const z = z0 + (z1 - z0) * u;

  // 取前後各 3 m 弦長求切線，讓彎道車頭朝向平滑不突跳
  const samplePt = (targetS: number): [number, number] => {
    const cs = clamp(targetS, 0, road.totalLen);
    let a = 0;
    let b = n - 2;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (cumDist[m]! <= cs) a = m;
      else b = m - 1;
    }
    const ss = cumDist[a]!;
    const se = cumDist[a + 1]!;
    const t = clamp((cs - ss) / Math.max(1e-5, se - ss), 0, 1);
    return [
      pts[a * 2]! + (pts[(a + 1) * 2]! - pts[a * 2]!) * t,
      pts[a * 2 + 1]! + (pts[(a + 1) * 2 + 1]! - pts[a * 2 + 1]!) * t,
    ];
  };

  const [px0, pz0] = samplePt(s - 2.5 * dir);
  const [px1, pz1] = samplePt(s + 2.5 * dir);
  let dx = px1 - px0;
  let dz = pz1 - pz0;
  const len = Math.hypot(dx, dz);
  if (len > 1e-4) {
    dx /= len;
    dz /= len;
  } else {
    const rawLen = Math.max(1e-4, Math.hypot(x1 - x0, z1 - z0));
    dx = ((x1 - x0) / rawLen) * dir;
    dz = ((z1 - z0) / rawLen) * dir;
  }

  // 台灣靠右行駛：面對前進方向 (dx, dz)，右手邊法線為 (-dz, dx)
  const rx = -dz;
  const rz = dx;
  return { x, z, dx, dz, rx, rz };
}

function buildPolyline(road: WorldRoad, id: number, isMountain: boolean): TrafficRoadPolyline | null {
  if (!TRAFFIC_ROAD_KINDS.has(road.kind) || road.pts.length < 4) return null;
  const n = road.pts.length / 2;
  const cumDist = new Float32Array(n);
  let total = 0;
  for (let i = 1; i < n; i++) {
    const dx = road.pts[i * 2]! - road.pts[(i - 1) * 2]!;
    const dz = road.pts[i * 2 + 1]! - road.pts[(i - 1) * 2 + 1]!;
    total += Math.hypot(dx, dz);
    cumDist[i] = total;
  }
  if (total < 32) return null;
  return {
    id,
    kind: road.kind,
    widthM: road.widthM,
    pts: road.pts,
    cumDist,
    totalLen: total,
    minX: road.minX,
    maxX: road.maxX,
    minZ: road.minZ,
    maxZ: road.maxZ,
    isMountain,
  };
}

/** 判斷一條道路是否處於山區環境（無寫死路線名，只看地貌分區與周邊建物密度） */
function isRoadMountain(road: WorldRoad, world: MapWorldIndex, adapted: AdaptedPaintedScene): boolean {
  const hasMountainZone = adapted.zones.some((z) => z.zone === 'mountain');
  const cx = (road.minX + road.maxX) * 0.5;
  const cz = (road.minZ + road.maxZ) * 0.5;
  let nearbyBuildings = 0;
  for (const b of world.buildings) {
    if (Math.abs(b.cx - cx) < 120 && Math.abs(b.cz - cz) < 120) {
      nearbyBuildings++;
      if (nearbyBuildings >= 6) return false;
    }
  }
  if (hasMountainZone && nearbyBuildings < 4) return true;
  // 若整體地形高低差顯著（> 60 m）且該道路周邊幾乎無建物，視為山路
  const heights = adapted.nearTerrain.heights;
  if (heights.length > 0 && nearbyBuildings < 3) {
    let minH = Infinity;
    let maxH = -Infinity;
    for (let i = 0; i < heights.length; i += Math.max(1, Math.floor(heights.length / 400))) {
      const h = heights[i]!;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    if (maxH - minH > 65) return true;
  }
  return false;
}

/**
 * 依 OSM 地圖圖層與路線範圍建立確定性車流配置（不依賴 Math.random）。
 * - 絕不在自行車道、步道或水面生成車輛
 * - 市區含 5 種車型與偶發違規；山路車流較稀疏且不放大型公車
 */
export function buildTrafficPlan(
  world: MapWorldIndex,
  adapted: AdaptedPaintedScene,
): TrafficPlan {
  const grids = new Map<string, Uint8Array>();
  const n = 128;
  const cell = world.tileSize / n;
  const waterAreas = world.areas.filter((a) => a.kind === 'water');
  const waterBlocked = (x: number, z: number) => {
    for (const a of waterAreas) {
      if (
        x >= a.minX &&
        x <= a.maxX &&
        z >= a.minZ &&
        z <= a.maxZ &&
        pointInPolygonXZ(x, z, a.ring) &&
        !a.holes.some((h) => pointInPolygonXZ(x, z, h))
      ) {
        return true;
      }
    }
    const { ix, iz } = tileOf(x, z, world.tileSize);
    const key = tileId(ix, iz);
    let grid = grids.get(key);
    if (!grid) {
      grid = buildTileClassGrid(world, ix, iz, n);
      grids.set(key, grid);
    }
    const gx = clamp(Math.floor((x - ix * world.tileSize) / cell), 0, n - 1);
    const gz = clamp(Math.floor((z - iz * world.tileSize) / cell), 0, n - 1);
    const c = grid[gz * n + gx]!;
    return c === TILE_CLASS.water || c === TILE_CLASS.building;
  };

  if (!world.roads.length) {
    return { roads: [], agents: [], waterBlocked };
  }

  // 取得路線邊界，僅在路線附近 280 m 內的機動車道生成車流以控制效能
  let rMinX = Infinity;
  let rMaxX = -Infinity;
  let rMinZ = Infinity;
  let rMaxZ = -Infinity;
  for (const p of adapted.route) {
    if (p.x < rMinX) rMinX = p.x;
    if (p.x > rMaxX) rMaxX = p.x;
    if (p.z < rMinZ) rMinZ = p.z;
    if (p.z > rMaxZ) rMaxZ = p.z;
  }

  const roads: TrafficRoadPolyline[] = [];
  for (let i = 0; i < world.roads.length; i++) {
    const r = world.roads[i]!;
    if (r.maxX < rMinX - 280 || r.minX > rMaxX + 280 || r.maxZ < rMinZ - 280 || r.minZ > rMaxZ + 280) {
      continue;
    }
    const poly = buildPolyline(r, i, isRoadMountain(r, world, adapted));
    if (poly) roads.push(poly);
  }

  const agents: TrafficAgent[] = [];
  let nextId = 1;
  const violationPool: readonly TrafficViolationKind[] = [
    'lane_split',
    'line_cross',
    'abrupt_lane_change',
    'double_park',
    'red_line_park',
  ];

  for (let ri = 0; ri < roads.length; ri++) {
    const road = roads[ri]!;
    const baseSpeed = ROAD_BASE_SPEED_MPS[road.kind] * (road.isMountain ? 0.72 : 1.0);
    // 山路車流明顯較少；市區主幹道車流較豐富
    const spacingM = road.isMountain
      ? 115
      : road.kind === 'primary' || road.kind === 'secondary' || road.kind === 'trunk'
        ? 44
        : road.kind === 'tertiary'
          ? 56
          : 72;

    const perDirCount = Math.min(road.isMountain ? 4 : 10, Math.max(1, Math.floor(road.totalLen / spacingM)));

    for (const dir of [1, -1] as const) {
      for (let k = 0; k < perDirCount; k++) {
        const id = nextId++;
        const rKind = hash2D(id * 17, ri * 31 + (dir > 0 ? 1 : 2));
        const rCol = hash2D(id * 43, ri * 13 + 7);
        const rViol = hash2D(id * 71, ri * 59 + 19);

        // 車種分佈：市區五車種齊全；山路絕不放大型公車
        let kind: TrafficVehicleKind;
        if (road.isMountain) {
          if (rKind < 0.42) kind = 'sedan';
          else if (rKind < 0.72) kind = 'scooter';
          else if (rKind < 0.88) kind = 'truck';
          else kind = 'taxi';
        } else {
          if (rKind < 0.30) kind = 'sedan';
          else if (rKind < 0.50) kind = 'taxi';
          else if (rKind < 0.72) kind = 'scooter';
          else if (rKind < 0.86) kind = 'truck';
          else kind = road.widthM >= 7.5 ? 'bus' : 'sedan';
        }

        let color: string;
        if (kind === 'taxi') {
          color = '#efc02e';
        } else if (kind === 'truck') {
          color = '#2e74c2';
        } else if (kind === 'bus') {
          color = BUS_ACCENT_COLORS[Math.floor(rCol * BUS_ACCENT_COLORS.length) % BUS_ACCENT_COLORS.length]!;
        } else if (kind === 'scooter') {
          color = SCOOTER_COLORS[Math.floor(rCol * SCOOTER_COLORS.length) % SCOOTER_COLORS.length]!;
        } else {
          color = SEDAN_COLORS[Math.floor(rCol * SEDAN_COLORS.length) % SEDAN_COLORS.length]!;
        }

        // 偶發不守交通規則（約 12% 車輛，對應約每 20–30 秒畫面出現一次，保持趣味且不失真）
        let violation: TrafficViolationKind = 'none';
        if (!road.isMountain && rViol < 0.13) {
          const picked = violationPool[id % violationPool.length]!;
          if (picked === 'lane_split') {
            kind = 'scooter';
            color = SCOOTER_COLORS[id % SCOOTER_COLORS.length]!;
            violation = 'lane_split';
          } else if ((picked === 'double_park' || picked === 'red_line_park') && kind !== 'bus') {
            violation = picked;
          } else if (picked === 'line_cross' || picked === 'abrupt_lane_change') {
            violation = kind === 'bus' ? 'none' : picked;
          }
        } else if (road.isMountain && rViol < 0.06 && kind !== 'truck') {
          violation = kind === 'scooter' ? 'lane_split' : 'line_cross';
        }

        const isParked = violation === 'double_park' || violation === 'red_line_park';
        const speedJitter = 0.88 + 0.24 * hash2D(id * 29, ri * 11);
        const speedMps = isParked ? 0 : baseSpeed * VEHICLE_SPECS[kind].speedFactor * speedJitter;
        const slotLen = road.totalLen / perDirCount;
        const initialDistM = (k + 0.18 + 0.64 * hash2D(id * 13, k * 37)) * slotLen;

        agents.push({
          id,
          roadIndex: ri,
          kind,
          color,
          dir,
          initialDistM: clamp(initialDistM, 6, Math.max(6, road.totalLen - 6)),
          speedMps,
          violation,
          violationPhaseSec: hash2D(id * 97, ri * 23) * 18,
          redCurb: violation === 'red_line_park',
        });
      }
    }
  }

  return { roads, agents, waterBlocked };
}

/**
 * 計算指定時間（秒）下鏡頭附近所有有效車輛的 3D 狀態：
 * - 完全確定性（同一時間與參數重算結果完全一致）
 * - 台灣靠右行駛、彎道車頭朝向正確、車輪旋轉
 * - 同向快車平滑超車或保持車距、全體車輛互不重疊、絕不逼近車手或進入水域
 */
export function evaluateTrafficAtTime(
  plan: TrafficPlan,
  timeSec: number,
  heightAt: (x: number, z: number) => number,
  activeRiders: readonly ActiveRiderPoint[],
  opts: {
    focusXZ: readonly [number, number];
    maxRadiusM?: number;
    maxVehicles?: number;
    cameraPos?: readonly [number, number, number];
    subjectPos?: readonly [number, number, number] | null;
  },
): EvaluatedVehicle[] {
  const maxRadius = opts.maxRadiusM ?? 185;
  const maxVehicles = opts.maxVehicles ?? 56;
  const [fx, fz] = opts.focusXZ;

  interface Candidate {
    agent: TrafficAgent;
    road: TrafficRoadPolyline;
    s: number;
    roadAxis: RoadAxis;
    extraLateral: number;
    extraYaw: number;
    x: number;
    z: number;
    rotY: number;
    wheelAngle: number;
    hazardBlink: boolean;
    distToFocusSq: number;
  }

  // 先對每一條道路×方向分組處理車距與同向超車
  const byRoadDir = new Map<string, Array<{ agent: TrafficAgent; road: TrafficRoadPolyline; s: number }>>();
  for (const agent of plan.agents) {
    const road = plan.roads[agent.roadIndex]!;
    if (
      road.maxX < fx - maxRadius ||
      road.minX > fx + maxRadius ||
      road.maxZ < fz - maxRadius ||
      road.minZ > fz + maxRadius
    ) {
      continue;
    }
    const usable = Math.max(8, road.totalLen - 8);
    const rawMove = agent.speedMps * timeSec;
    const rawS = agent.initialDistM + agent.dir * rawMove;
    // 在可用路段內循環移動（起始端與末端預留 4 m）
    const wrapped = ((((rawS - 4) % usable) + usable) % usable) + 4;
    const key = `${agent.roadIndex}:${agent.dir}`;
    const list = byRoadDir.get(key) ?? [];
    list.push({ agent, road, s: wrapped });
    byRoadDir.set(key, list);
  }

  const candidates: Candidate[] = [];

  for (const list of byRoadDir.values()) {
    // 依行進方向排序（後車在前、前車在後）
    list.sort((a, b) => (a.agent.dir > 0 ? a.s - b.s : b.s - a.s));

    for (let i = 0; i < list.length; i++) {
      const cur = list[i]!;
      const { agent, road } = cur;
      const spec = VEHICLE_SPECS[agent.kind];
      // 台灣靠右車道基準偏移（依道路寬度計算）
      const laneOffset = clamp(road.widthM * 0.24, 1.35, 2.55);
      let extraLateral = 0; // 正值靠右、負值往左（超車或跨線）
      let extraYaw = 0;

      // 檢查同車道前方是否有慢車或違停車輛 → 平滑往左超車
      for (let j = i + 1; j < list.length; j++) {
        const ahead = list[j]!;
        const aheadSpec = VEHICLE_SPECS[ahead.agent.kind];
        const gap = Math.abs(ahead.s - cur.s);
        const overtakeZone = (spec.lengthM + aheadSpec.lengthM) * 0.5 + 9.0;
        if (gap < overtakeZone && agent.speedMps > ahead.agent.speedMps + 0.5 && road.widthM >= 6.8) {
          const proximity = 1 - gap / overtakeZone;
          const shift = smoothstep01(proximity * 1.45);
          extraLateral = Math.min(extraLateral, -shift * Math.min(2.25, laneOffset * 0.92));
          extraYaw = -0.08 * shift * (1 - shift) * 4;
        }
      }

      // 偶發不守交通規則行為（輕鬆趣味，仍保持安全邊界）
      let hazardBlink = false;
      const phaseT = timeSec + agent.violationPhaseSec;
      if (agent.violation === 'lane_split') {
        // 機車在車道內側鑽車縫，輕微左右擺動
        const weave = Math.sin(phaseT * 1.55);
        extraLateral = -laneOffset * 0.68 + weave * 0.42;
        extraYaw = Math.cos(phaseT * 1.55) * 0.08;
      } else if (agent.violation === 'line_cross') {
        // 跨越中線一小段再飄回
        const cyc = (phaseT % 14) / 14;
        const drift = cyc < 0.35 ? smoothstep01(cyc / 0.14) * (1 - smoothstep01((cyc - 0.22) / 0.13)) : 0;
        extraLateral = Math.min(extraLateral, -drift * (laneOffset * 0.88));
        extraYaw += -drift * 0.05;
      } else if (agent.violation === 'abrupt_lane_change') {
        // 未打方向燈急切車道（約 1.1 秒快速切入）
        const cyc = phaseT % 12;
        const cut = cyc < 1.2 ? smoothstep01(cyc / 1.1) : cyc < 6.0 ? 1 : cyc < 7.4 ? 1 - smoothstep01((cyc - 6.0) / 1.2) : 0;
        extraLateral = -cut * Math.min(1.65, laneOffset * 0.72);
        if (cyc < 1.2) extraYaw = -0.14 * Math.sin((cyc / 1.2) * Math.PI);
      } else if (agent.violation === 'double_park') {
        // 併排臨停於外側車道並閃雙黃警示燈
        extraLateral = Math.min(0.65, road.widthM * 0.08);
        hazardBlink = Math.floor(phaseT * 2.2) % 2 === 0;
      } else if (agent.violation === 'red_line_park') {
        // 緊貼路邊紅線違停
        extraLateral = Math.min(1.15, road.widthM * 0.16);
        hazardBlink = Math.floor(phaseT * 2.2) % 2 === 0;
      }

      const sample = sampleTrafficRoad(road, cur.s, agent.dir);
      const margin = Math.min(road.widthM / 4, spec.widthM * 1.25 / 2 + 0.18);
      const totalLat = clamp(laneOffset + extraLateral, margin, road.widthM / 2 - margin);
      const x = sample.x + sample.rx * totalLat;
      const z = sample.z + sample.rz * totalLat;
      const distToFocusSq = (x - fx) ** 2 + (z - fz) ** 2;
      if (distToFocusSq > maxRadius * maxRadius) continue;

      if (plan.waterBlocked(x, z)) continue;

      // 安全底線 1：絕不撞到、穿過或逼近任何一位車手
      const riderSafeR = spec.lengthM * 0.5 + TRAFFIC_MIN_RIDER_CLEARANCE_M;
      const riderSafeSq = riderSafeR * riderSafeR;
      let tooCloseToRider = false;
      for (const r of activeRiders) {
        if ((x - r.x) ** 2 + (z - r.z) ** 2 < riderSafeSq) {
          tooCloseToRider = true;
          break;
        }
      }
      if (tooCloseToRider) continue;

      // 安全底線 2：不擋住鏡頭到主角的視線
      if (opts.cameraPos && opts.subjectPos) {
        const [cx, , cz] = opts.cameraPos;
        const [sx, , sz] = opts.subjectPos;
        const segLenSq = (sx - cx) ** 2 + (sz - cz) ** 2;
        if (segLenSq > 4) {
          const tProj = ((x - cx) * (sx - cx) + (z - cz) * (sz - cz)) / segLenSq;
          if (tProj > 0.02 && tProj < 0.97) {
            const blockRadius = Math.max(spec.widthM, spec.lengthM * 0.5) + 1.85;
            if (distSqPointToSegment2D(x, z, cx, cz, sx, sz) < blockRadius * blockRadius) {
              continue;
            }
          }
        }
      }

      const rotY = Math.atan2(sample.dx, sample.dz) + extraYaw;
      const traveledM = agent.speedMps * timeSec + agent.initialDistM;
      const wheelAngle = agent.speedMps > 0 ? (traveledM / spec.wheelRadiusM) % (Math.PI * 2) : 0;

      candidates.push({
        agent,
        road,
        s: cur.s,
        roadAxis: sample,
        extraLateral,
        extraYaw,
        x,
        z,
        rotY,
        wheelAngle,
        hazardBlink,
        distToFocusSq,
      });
    }
  }

  // 優先保留距離鏡頭較近且已排妥的車輛，並進行全域車與車防重疊檢核（含十字路口）
  candidates.sort((a, b) => a.distToFocusSq - b.distToFocusSq);
  const accepted: EvaluatedVehicle[] = [];

  for (const c of candidates) {
    if (accepted.length >= maxVehicles) break;
    const spec = VEHICLE_SPECS[c.agent.kind];
    let overlaps = false;
    for (const prev of accepted) {
      const minSep = (spec.lengthM + prev.lengthM) * 0.5 + TRAFFIC_MIN_VEHICLE_GAP_M * 0.45;
      if ((c.x - prev.x) ** 2 + (c.z - prev.z) ** 2 < minSep * minSep) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    accepted.push({
      id: c.agent.id,
      roadAxis: c.roadAxis,
      kind: c.agent.kind,
      color: c.agent.color,
      x: c.x,
      y: heightAt(c.x, c.z) + 0.34,
      z: c.z,
      rotY: c.rotY,
      wheelAngle: c.wheelAngle,
      violation: c.agent.violation,
      hazardBlink: c.hazardBlink,
      redCurb: c.agent.redCurb,
      lengthM: spec.lengthM,
      widthM: spec.widthM,
    });
  }

  return accepted;
}
