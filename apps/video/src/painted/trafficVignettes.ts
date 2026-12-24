/**
 * 台灣味車流違規情境（Stage F / Round 4 升級）：
 * - 嚴格依真實 OSM 機動車道（TRAFFIC_ROAD_KINDS：motorway/trunk/primary/secondary/tertiary/residential）擺放，
 *   絕不進入 cycleway 或 path（自行車道／步道）；當車手在河濱自行車道時，情境精準錨定於鄰近平行 OSM 機動車道；
 * - 確保每段特寫鏡頭內至少出現 1 次清晰可辨的趣味違規情境（持續 ≥ 1.5 秒、汽車／發財車／計程車畫面寬 ≥ 220 px、
 *   機車 ≥ 130 px、附跟車漫畫字泡 ≥ 34 px），市區三段特寫各自採用不同情境：
 *   1. double_park_swerve：小客車併排停車閃雙黃燈＋紅線，後方白車打左方向燈繞過
 *   2. scooter_cargo_dog：戴安全帽騎士機車，腳踏板載小黃狗＋後座疊高紙箱／中性鋼瓶
 *   3. overloaded_truck：藍色發財車高疊水果箱與紙箱微微搖晃
 *   （山路優先：overloaded_truck → scooter_cargo_dog → taxi_sudden_stop）
 * - 安全底線：
 *   1. 全程與任一車手保持 ≥ TRAFFIC_MIN_RIDER_CLEARANCE_M + 縮放後車長半徑，絕不撞到或逼近車手；
 *   2. 絕不擋住鏡頭到主角的視線；
 *   3. 車輛互不重疊；所有機車騎士均戴安全帽；絕無車禍、受傷、辱罵或真實品牌／車牌。
 */
import type { MapWorldIndex, WorldRoad } from '../map3d/world.js';
import { projectToScreen } from '../shared/droneCamera.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { distSqPointToSegment2D } from './buildingOcclusion.js';
import {
  PAINTED_ROAD_HALF_WIDTH_M,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
  RECAP_VIDEO_HEIGHT,
  RECAP_VIDEO_WIDTH,
} from './constants.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import {
  TRAFFIC_MIN_RIDER_CLEARANCE_M,
  TRAFFIC_ROAD_KINDS,
  VEHICLE_SPECS,
  type ActiveRiderPoint,
  type EvaluatedVehicle,
  type TrafficVehicleKind,
} from './traffic.js';

export type TaiwanViolationScenario =
  | 'scooter_lane_split'
  | 'scooter_sidewalk_wrongway'
  | 'taxi_sudden_stop'
  | 'double_park_swerve'
  | 'overloaded_truck'
  | 'scooter_cargo_dog'
  | 'bus_pullout'
  | 'stop_line_swarm';

/** 市區特寫優先順序（三段特寫各自採用辨識度最高的三種不同情境：發財車→靜止併排→機車載狗） */
export const ALL_VIOLATION_SCENARIOS: readonly TaiwanViolationScenario[] = [
  'overloaded_truck',
  'double_park_swerve',
  'scooter_cargo_dog',
  'taxi_sudden_stop',
  'scooter_lane_split',
  'bus_pullout',
  'stop_line_swarm',
  'scooter_sidewalk_wrongway',
];

/** 山路特寫優先順序（三段特寫皆有清楚違規／台灣山路味車流） */
export const MOUNTAIN_VIOLATION_SCENARIOS: readonly TaiwanViolationScenario[] = [
  'overloaded_truck',
  'scooter_cargo_dog',
  'taxi_sudden_stop',
  'double_park_swerve',
  'scooter_lane_split',
  'scooter_sidewalk_wrongway',
];

/** 搭配 2.35× 卡通車手比例的微縮玩具感車輛視覺縮放，確保特寫中汽機車輪廓與細節一眼可辨 */
export const VIGNETTE_VEHICLE_VISUAL_SCALE: Record<TrafficVehicleKind, number> = {
  sedan: 1.88,
  taxi: 1.56,
  bus: 1.35,
  truck: 1.12,
  scooter: 1.85,
};

// 側拍的貨車較遠，山路的機車則常接近正後視角。保留轉彎時的投影寬度。
function vignetteScale(kind: TrafficVehicleKind, sameRoad: boolean): number {
  if (kind === 'truck') return sameRoad ? 1.19 : 1.16;
  if (kind === 'sedan' && !sameRoad) return 1.96;
  if (kind === 'scooter' && sameRoad) return 1.88;
  return VIGNETTE_VEHICLE_VISUAL_SCALE[kind];
}

export const SCENARIO_META: Record<
  TaiwanViolationScenario,
  { titleZh: string; bubble: string; heroKind: TrafficVehicleKind; minHeroWidthPx: number }
> = {
  scooter_lane_split: { titleZh: '1. 機車鑽車縫', bubble: '借過～', heroKind: 'scooter', minHeroWidthPx: 130 },
  scooter_sidewalk_wrongway: { titleZh: '2. 機車逆向靠邊／騎人行道', bubble: '逆向啦！', heroKind: 'scooter', minHeroWidthPx: 130 },
  taxi_sudden_stop: { titleZh: '3. 計程車急停載客・後車煞停', bubble: '叭！急停啦', heroKind: 'taxi', minHeroWidthPx: 220 },
  double_park_swerve: { titleZh: '4. 併排停車閃雙黃燈・後車繞過', bubble: '臨停一下！', heroKind: 'sedan', minHeroWidthPx: 220 },
  overloaded_truck: { titleZh: '5. 滿載水果紙箱發財車', bubble: '滿載喔！', heroKind: 'truck', minHeroWidthPx: 220 },
  scooter_cargo_dog: { titleZh: '6. 機車載狗＋高疊貨物', bubble: '汪！出發', heroKind: 'scooter', minHeroWidthPx: 130 },
  bus_pullout: { titleZh: '7. 公車未打燈切出・機車閃開', bubble: '哇！切出來', heroKind: 'bus', minHeroWidthPx: 220 },
  stop_line_swarm: { titleZh: '8. 路口機車群停過停止線', bubble: '衝第一！', heroKind: 'scooter', minHeroWidthPx: 130 },
};

export type VehicleTurnSignal = 'none' | 'left' | 'right';
export type VehicleCargoProp = 'none' | 'overloaded_boxes' | 'dog_and_cargo' | 'stop_line_stripe';

export interface VignetteVehicle extends EvaluatedVehicle {
  brakeLight: boolean;
  turnSignal: VehicleTurnSignal;
  cargoProp: VehicleCargoProp;
  cargoSwayRad: number;
  pitchRad: number;
  scenario: TaiwanViolationScenario;
  /** 3D 渲染視覺縮放倍率（與 PaintedRider 2.35× 卡通比例協調） */
  visualScale: number;
  /** 是否為本情境的主角車輛（供像素寬度驗證與字泡追蹤） */
  isHero?: boolean;
  dogLooksBack?: boolean;
  /** 同向車輛短暫跨過中線超車中（超車前後必回到右側車道）。 */
  overtaking?: boolean;
}

export interface TrafficComicBubble {
  shotIndex: number;
  scenario: TaiwanViolationScenario;
  text: string;
  worldPos: [number, number, number];
  opacity: number;
}

export interface MotorRoadPolyline {
  roadIndex: number;
  kind: WorldRoad['kind'];
  widthM: number;
  pts: Float32Array;
  cumDist: Float32Array;
  totalLen: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface MotorRoadAnchor {
  road: MotorRoadPolyline;
  /** 沿折線前進方向（+1 順折線、-1 逆折線） */
  dir: 1 | -1;
  /** 特寫起點（startFrame）的折線距離（公尺） */
  startDistM: number;
  /** 情境基準行進速度（m/s；靜止錨定情境為 0） */
  paceMps: number;
  /** 是否鎖定為跟拍節奏（線性平滑跟隨鏡頭） */
  paced: boolean;
  /** 同一條路上的車依實際取景里程行進，避免髮夾彎折線突然換邊。 */
  routeDistances?: number[];
}

export interface ShotVignette {
  shotIndex: number;
  scenario: TaiwanViolationScenario;
  startFrame: number;
  endFrame: number;
  /** 無 OSM 地圖時沿主路線的退回基準里程（公尺） */
  baseDistM: number;

  /** 真實 OSM 機動車道錨點（有 mapIndex 時必定存在，絕不放進自行車道） */
  motorAnchor?: MotorRoadAnchor;
  bubbleText: string;
  bubbleStartFrame: number;
  bubbleEndFrame: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smooth01(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** 建立所有 OSM 機動車道折線索引（嚴格排除 cycleway 與 path） */
export function collectMotorRoadPolylines(mapIndex: MapWorldIndex): MotorRoadPolyline[] {
  const out: MotorRoadPolyline[] = [];
  for (let ri = 0; ri < mapIndex.roads.length; ri++) {
    const r = mapIndex.roads[ri]!;
    if (!TRAFFIC_ROAD_KINDS.has(r.kind) || r.pts.length < 4) continue;
    const n = r.pts.length / 2;
    const cumDist = new Float32Array(n);
    let total = 0;
    for (let i = 1; i < n; i++) {
      const dx = r.pts[i * 2]! - r.pts[(i - 1) * 2]!;
      const dz = r.pts[i * 2 + 1]! - r.pts[(i - 1) * 2 + 1]!;
      total += Math.hypot(dx, dz);
      cumDist[i] = total;
    }
    if (total < 10) continue;
    out.push({
      roadIndex: ri,
      kind: r.kind,
      widthM: Math.max(5.5, r.widthM),
      pts: r.pts,
      cumDist,
      totalLen: total,
      minX: r.minX,
      maxX: r.maxX,
      minZ: r.minZ,
      maxZ: r.maxZ,
    });
  }
  return out;
}

/** 沿真實 OSM 機動車道折線取樣座標、方向與右手法線 */
export function sampleMotorRoad(
  road: MotorRoadPolyline,
  distM: number,
  dir: 1 | -1,
): { x: number; z: number; tx: number; tz: number; rx: number; rz: number; yaw: number } {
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

  // 以 ±3 m 平滑切線，避免折線節點處車頭突跳
  const sampleRaw = (d: number): [number, number] => {
    const dd = clamp(d, 0, road.totalLen);
    let a = 0;
    let b = n - 2;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (cumDist[m]! <= dd) a = m;
      else b = m - 1;
    }
    const ds = Math.max(1e-5, cumDist[a + 1]! - cumDist[a]!);
    const t = clamp((dd - cumDist[a]!) / ds, 0, 1);
    return [
      pts[a * 2]! + (pts[(a + 1) * 2]! - pts[a * 2]!) * t,
      pts[a * 2 + 1]! + (pts[(a + 1) * 2 + 1]! - pts[a * 2 + 1]!) * t,
    ];
  };
  const step = Math.min(3.5, road.totalLen * 0.25);
  const [px0, pz0] = sampleRaw(s - step * dir);
  const [px1, pz1] = sampleRaw(s + step * dir);
  let tx = px1 - px0;
  let tz = pz1 - pz0;
  const len = Math.hypot(tx, tz);
  if (len > 1e-4) {
    tx /= len;
    tz /= len;
  } else {
    const rawL = Math.max(1e-4, Math.hypot(x1 - x0, z1 - z0));
    tx = ((x1 - x0) / rawL) * dir;
    tz = ((z1 - z0) / rawL) * dir;
  }
  // 台灣靠右行駛：面對前進方向 (tx, tz)，右手邊法線為 (-tz, tx)
  const rx = -tz;
  const rz = tx;
  const yaw = Math.atan2(tx, tz);
  return { x, z, tx, tz, rx, rz, yaw };
}

/** 檢查座標 (x, z) 是否落在真實 OSM 機動車道寬度內（嚴格排除 cycleway / path） */
export function isPointOnMotorRoad(
  x: number,
  z: number,
  mapIndex: MapWorldIndex,
  extraMarginM = 0.6,
): boolean {
  for (const r of mapIndex.roads) {
    if (!TRAFFIC_ROAD_KINDS.has(r.kind)) continue;
    const halfW = Math.max(2.75, r.widthM * 0.5) + extraMarginM;
    if (x < r.minX - halfW || x > r.maxX + halfW || z < r.minZ - halfW || z > r.maxZ + halfW) continue;
    const pts = r.pts;
    const halfWSq = halfW * halfW;
    for (let i = 0; i < pts.length - 2; i += 2) {
      if (distSqPointToSegment2D(x, z, pts[i]!, pts[i + 1]!, pts[i + 2]!, pts[i + 3]!) <= halfWSq) {
        return true;
      }
    }
  }
  return false;
}

/** 檢查座標 (x, z) 是否落入 OSM 自行車道／步道（cycleway / path）且不在機動車道上 */
export function isPointOnCyclewayOnly(
  x: number,
  z: number,
  mapIndex: MapWorldIndex,
): boolean {
  if (isPointOnMotorRoad(x, z, mapIndex, 0.3)) return false;
  for (const r of mapIndex.roads) {
    if (r.kind !== 'cycleway' && r.kind !== 'path') continue;
    const halfW = Math.max(1.8, r.widthM * 0.5);
    if (x < r.minX - halfW || x > r.maxX + halfW || z < r.minZ - halfW || z > r.maxZ + halfW) continue;
    const pts = r.pts;
    const halfWSq = halfW * halfW;
    for (let i = 0; i < pts.length - 2; i += 2) {
      if (distSqPointToSegment2D(x, z, pts[i]!, pts[i + 1]!, pts[i + 2]!, pts[i + 3]!) <= halfWSq) {
        return true;
      }
    }
  }
  return false;
}

// 以車手當下的道路法線量兩側淨距。車手含手把及卡通倍率，半寬預留 70 cm。
export function lateralRiderGap(rider: {worldX: number; worldZ: number; sample: {rx: number; rz: number}},
  vehicle: {x: number; z: number; widthM: number}) {
  const dx = vehicle.x - rider.worldX;
  const dz = vehicle.z - rider.worldZ;
  return Math.abs(dx * rider.sample.rx + dz * rider.sample.rz) - vehicle.widthM / 2 - 0.7;
}

const TRUCK_OFFSET_M = 1.46;

// The right normal already contains the travel direction. Camera azimuth must
// never select a lane. A wrong-way scooter faces back along the same lane.
function rightLaneOffset(width: number, vehicleWidth: number, desired: number) {
  const margin = Math.min(width / 4, vehicleWidth / 2 + 0.36);
  return clamp(desired, margin, width / 2 - margin);
}

/** 計算 3D 車輛包圍盒在指定鏡頭下投影到 1080×1920 畫面的像素寬高與螢幕範圍 */
export function measureVehicleScreenBounds(
  cam: PaintedCameraFrame,
  x: number,
  y: number,
  z: number,
  rotY: number,
  kind: TrafficVehicleKind,
  visualScale: number,
  width = RECAP_VIDEO_WIDTH,
  height = RECAP_VIDEO_HEIGHT,
): {
  visible: boolean;
  widthPx: number;
  heightPx: number;
  centerX: number;
  centerY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  camDistM: number;
} {
  const spec = VEHICLE_SPECS[kind];
  const halfW = spec.widthM * 0.5 * visualScale;
  const halfL = spec.lengthM * 0.5 * visualScale;
  const vh = (kind === 'bus' ? 3.05 : kind === 'truck' ? 2.85 : kind === 'scooter' ? 1.85 : 1.55) * visualScale;
  const sinY = Math.sin(rotY);
  const cosY = Math.cos(rotY);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let allFront = true;
  for (const lx of [-halfW, halfW]) {
    for (const ly of [0, vh]) {
      for (const lz of [-halfL, halfL]) {
        const wx = x + lx * cosY + lz * sinY;
        const wy = y + ly;
        const wz = z - lx * sinY + lz * cosY;
        const p = projectToScreen(cam, [wx, wy, wz], width, height);
        if (p.depth <= 0.8) {
          allFront = false;
          break;
        }
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (!allFront) break;
    }
    if (!allFront) break;
  }

  const camDistM = Math.hypot(x - cam.position[0], y - cam.position[1], z - cam.position[2]);
  if (!allFront) {
    return {
      visible: false,
      widthPx: 0,
      heightPx: 0,
      centerX: -999,
      centerY: -999,
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      camDistM,
    };
  }
  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const visible =
    maxX >= 40 &&
    minX <= width - 40 &&
    centerX >= 80 &&
    centerX <= width - 80 &&
    centerY >= 240 &&
    centerY <= height - 180;
  return {
    visible,
    widthPx: Math.max(0, maxX - minX),
    heightPx: Math.max(0, maxY - minY),
    centerX,
    centerY,
    minX,
    maxX,
    minY,
    maxY,
    camDistM,
  };
}

function isStationaryScenario(sc: TaiwanViolationScenario): boolean {
  return sc === 'double_park_swerve' || sc === 'stop_line_swarm';
}

function blocksSightline(
  x: number,
  z: number,
  camPos: readonly [number, number, number],
  subPos: readonly [number, number, number],
  radiusM: number,
): boolean {
  const [cx, , cz] = camPos;
  const [sx, , sz] = subPos;
  const segLenSq = (sx - cx) ** 2 + (sz - cz) ** 2;
  if (segLenSq <= 4) return false;
  const tProj = ((x - cx) * (sx - cx) + (z - cz) * (sz - cz)) / segLenSq;
  if (tProj <= 0.02 || tProj >= 0.96) return false;
  const px = cx + (sx - cx) * tProj;
  const pz = cz + (sz - cz) * tProj;
  return (x - px) ** 2 + (z - pz) ** 2 < radiusM * radiusM;
}

/**
 * 若該特寫區段的主路線本身就是真實 OSM 機動車道（例如山路被 OSM 拆成多條短 tertiary way），
 * 串接出連續的路線機動車道折線供錨定，同時在每格仍嚴格驗證 isPointOnMotorRoad。
 */
function buildRouteMotorRoadIfApplicable(
  adapted: AdaptedPaintedScene,
  mapIndex: MapWorldIndex,
  centerDistM: number,
): MotorRoadPolyline | null {
  const fromD = Math.max(0, centerDistM - 60);
  const toD = Math.min(adapted.totalRouteDistM, centerDistM + 160);
  if (toD - fromD < 30) return null;
  const stepM = 4;
  const coords: number[] = [];
  let onMotor = 0;
  let totalPts = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let d = fromD; d <= toD; d += stepM) {
    const p = sampleRouteAtDistance(adapted.route, d, PAINTED_ROUTE_TANGENT_WINDOW_M);
    totalPts++;
    if (isPointOnMotorRoad(p.x, p.z, mapIndex, 1.2)) onMotor++;
    coords.push(p.x, p.z);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  if (totalPts < 5 || onMotor / totalPts < 0.85) return null;
  const n = coords.length / 2;
  const pts = new Float32Array(coords);
  const cumDist = new Float32Array(n);
  let total = 0;
  for (let i = 1; i < n; i++) {
    total += Math.hypot(pts[i * 2]! - pts[(i - 1) * 2]!, pts[i * 2 + 1]! - pts[(i - 1) * 2 + 1]!);
    cumDist[i] = total;
  }
  return {
    roadIndex: -1,
    kind: 'tertiary',
    widthM: 8.2,
    pts,
    cumDist,
    totalLen: total,
    minX,
    maxX,
    minZ,
    maxZ,
  };
}

/**
 * 針對單一特寫段落，在真實 OSM 機動車道上挑選最佳錨點與跟拍節奏：
 * - 確保主角車輛 100% 位於真實機動車道內、遠離所有車手、不擋主角視線；
 * - 確保在 1080×1920 畫面內清楚可辨（汽車 >= 220 px、機車 >= 130 px），持續 >= 1.5 秒。
 */
function pickMotorRoadAnchorForShot(
  adapted: AdaptedPaintedScene,
  mapIndex: MapWorldIndex,
  motorRoads: readonly MotorRoadPolyline[],
  cameraTrack: readonly PaintedCameraFrame[],
  startFrame: number,
  endFrame: number,
  fps: number,
  scenario: TaiwanViolationScenario,
  heightAt?: (x: number, z: number) => number,
): MotorRoadAnchor | null {
  if (!motorRoads.length) return null;
  const meta = SCENARIO_META[scenario];
  const spec = VEHICLE_SPECS[meta.heroKind];
  const durFrames = endFrame - startFrame + 1;
  const midF = Math.round((startFrame + endFrame) * 0.5);
  const midCam = cameraTrack[midF]!;
  const midSub =
    midCam.trackingRiders?.find((r) => r.id === midCam.subjectId) ??
    midCam.trackingRiders?.find((r) => r.active);
  if (!midSub) return null;

  const yAt = (x: number, z: number) => (heightAt ? heightAt(x, z) + 0.34 : midSub.worldY + 0.34);

  // 先過濾出距離本段特寫主角 85 m 內的真實 OSM 機動車道；若主路線本身為連續 OSM 機動車道（山路），一併納入串接折線
  const nearRoads: MotorRoadPolyline[] = motorRoads.filter(
    (r) =>
      midSub.worldX >= r.minX - 85 &&
      midSub.worldX <= r.maxX + 85 &&
      midSub.worldZ >= r.minZ - 85 &&
      midSub.worldZ <= r.maxZ + 85,
  );
  const stitchedRoute = buildRouteMotorRoadIfApplicable(adapted, mapIndex, midSub.distM);
  if (stitchedRoute) {
    if (meta.heroKind === 'truck') nearRoads.length = 0;
    nearRoads.unshift(stitchedRoute);
  }
  if (!nearRoads.length) return null;

  const subHeadingX = Math.sin(midSub.sample.yaw);
  const subHeadingZ = Math.cos(midSub.sample.yaw);

  // 輔助：檢查單一畫格中 road 距離 s 處的畫質分數（是否入鏡、寬度達標、安全無遮擋）
  const evalPointAtFrame = (
    road: MotorRoadPolyline,
    s: number,
    dir: 1 | -1,
    f: number,
  ): { ok: boolean; widthPx: number; camD: number; centerErr: number } => {
    const cam = cameraTrack[f]!;
    const riders = (cam.trackingRiders ?? []).filter((r) => r.active && r.opacity > 0.05);
    const sub = riders.find((r) => r.id === cam.subjectId) ?? riders[0];
    if (!sub) return { ok: false, widthPx: 0, camD: 999, centerErr: 999 };
    const pt = sampleMotorRoad(road, s, dir);
    const laneLat = rightLaneOffset(road.widthM, spec.widthM * vignetteScale(meta.heroKind, road.roadIndex === -1),
      road.roadIndex === -1 ? (meta.heroKind === 'truck' ? TRUCK_OFFSET_M : 2.5) : 1.35);
    const px = pt.x + pt.rx * laneLat;
    const pz = pt.z + pt.rz * laneLat;
    if (!isPointOnMotorRoad(px, pz, mapIndex, 0.5)) {
      return { ok: false, widthPx: 0, camD: 999, centerErr: 999 };
    }
    // 同路山路（roadIndex === -1）拉開更充裕的 3D 與畫面間距，絕不讓車輛視覺上緊貼車手前輪
    const vScale = vignetteScale(meta.heroKind, road.roadIndex === -1);
    const safeRiderR = spec.lengthM * 0.5 * vScale + TRAFFIC_MIN_RIDER_CLEARANCE_M + 1.4;
    const sightR = Math.max(spec.widthM, spec.lengthM * 0.5) * vScale + 1.8;
    const minR = road.roadIndex === -1 ? safeRiderR + 3.2 : safeRiderR;
    for (const r of riders) {
      if ((px - r.worldX) ** 2 + (pz - r.worldZ) ** 2 < minR * minR) {
        return { ok: false, widthPx: 0, camD: 999, centerErr: 999 };
      }
    }
    if (blocksSightline(px, pz, cam.position, [sub.worldX, sub.worldY + 2, sub.worldZ], sightR)) {
      return { ok: false, widthPx: 0, camD: 999, centerErr: 999 };
    }
    const bounds = measureVehicleScreenBounds(cam, px, yAt(px, pz), pz, pt.yaw, meta.heroKind, vScale);
    const marginX = isStationaryScenario(scenario) ? 95 : 140;
    if (
      !bounds.visible ||
      bounds.centerX < marginX ||
      bounds.centerX > RECAP_VIDEO_WIDTH - marginX ||
      bounds.widthPx < meta.minHeroWidthPx * 0.88
    ) {
      return { ok: false, widthPx: bounds.widthPx, camD: bounds.camDistM, centerErr: 999 };
    }
    // 2D 畫面避讓檢查：不與車手身體與頭盔視覺重疊
    const subProj = projectToScreen(cam, [sub.worldX, sub.worldY + 2.0, sub.worldZ], RECAP_VIDEO_WIDTH, RECAP_VIDEO_HEIGHT);
    if (subProj.depth > 0) {
      const dxPx = Math.abs(bounds.centerX - subProj.x);
      const dyPx = Math.abs(bounds.centerY - subProj.y);
      if (dxPx < 135 && dyPx < 175) {
        return { ok: false, widthPx: bounds.widthPx, camD: bounds.camDistM, centerErr: 999 };
      }
    }
    const centerErr = Math.abs(bounds.centerX - RECAP_VIDEO_WIDTH * 0.5);
    return { ok: true, widthPx: bounds.widthPx, camD: bounds.camDistM, centerErr };
  };

  // 輔助：找特定畫格 f 在指定道路上最理想的入鏡位置 s
  const bestDistAtFrame = (
    road: MotorRoadPolyline,
    dir: 1 | -1,
    f: number,
  ): { s: number; score: number } | null => {
    let best: { s: number; score: number } | null = null;
    const step = 2.0;
    for (let s = 4; s <= road.totalLen - 4; s += step) {
      const ev = evalPointAtFrame(road, s, dir, f);
      if (!ev.ok) continue;
      const score = ev.widthPx * 1.4 - ev.centerErr * 0.4 - Math.abs(ev.camD - 25) * 4;
      if (!best || score > best.score) best = { s, score };
    }
    return best;
  };

  const evaluateAnchor = (anchor: MotorRoadAnchor): { validFrames: number; avgWidth: number; score: number } => {
    let validFrames = 0;
    let bestRun = 0;
    let curRun = 0;
    let sumW = 0;
    let sumErr = 0;
    const stride = 2;
    const vScale = vignetteScale(meta.heroKind, anchor.road.roadIndex === -1);
    const laneLat = rightLaneOffset(anchor.road.widthM, spec.widthM * vScale,
      anchor.road.roadIndex === -1 ? (meta.heroKind === 'truck' ? TRUCK_OFFSET_M : 2.5) : 1.35);
    for (let f = startFrame; f <= endFrame; f += stride) {
      const tSec = (f - startFrame) / Math.max(1, fps);
      const s = anchor.startDistM + anchor.paceMps * tSec * anchor.dir;
      if (s < 2 || s > anchor.road.totalLen - 2) { curRun = 0; continue; }
      const ev = evalPointAtFrame(anchor.road, s, anchor.dir, f);
      if (ev.ok && ev.widthPx >= meta.minHeroWidthPx) {
        validFrames += stride;
        sumW += ev.widthPx;
        sumErr += ev.centerErr;
      }
      // 同步追蹤真實連續達標長度（與正式量測一致，避免單因短暫掠過主角頭頂而誤選過遠位置）
      const pt = sampleMotorRoad(anchor.road, s, anchor.dir);
      const px = pt.x + pt.rx * laneLat;
      const pz = pt.z + pt.rz * laneLat;
      const bounds = measureVehicleScreenBounds(cameraTrack[f]!, px, yAt(px, pz), pz, pt.yaw, meta.heroKind, vScale);
      if (bounds.visible && bounds.widthPx >= meta.minHeroWidthPx && isPointOnMotorRoad(px, pz, mapIndex, 0.5)) {
        curRun += stride;
        if (curRun > bestRun) bestRun = curRun;
      } else {
        curRun = 0;
      }
    }
    const samples = Math.max(1, validFrames / stride);
    const avgWidth = sumW / samples;
    const avgErr = sumErr / samples;
    const runBonus = Math.min(bestRun, Math.round(fps * 2.0)) * 120;
    return { validFrames, avgWidth, score: runBonus + validFrames * 60 + avgWidth * 1.0 - avgErr * 0.25 };
  };

  let bestAnchor: MotorRoadAnchor | null = null;
  let bestScore = -Infinity;
  const stationary = isStationaryScenario(scenario);

  for (const road of nearRoads) {
    const midPt = sampleMotorRoad(road, road.totalLen * 0.5, 1);
    const dot = midPt.tx * subHeadingX + midPt.tz * subHeadingZ;
    const primaryDir: 1 | -1 = road.roadIndex === -1 || dot >= 0 ? 1 : -1;
    if (road.roadIndex === -1 && !stationary) {
      const routeDistances: number[] = [];
      for (let f = startFrame; f <= endFrame; f++) {
        const camera = cameraTrack[f]!;
        const rider = camera.trackingRiders?.find(r => r.id === camera.subjectId);
        routeDistances.push(rider?.distM ?? midSub.distM);
      }
      const paceMps = (routeDistances.at(-1)! - routeDistances[0]!) * fps / Math.max(1, durFrames - 1);
      return { road, dir: 1, startDistM: routeDistances[0]!, paceMps, paced: true, routeDistances };
    }
    if (stationary) {
      // 靜止型情境（併排停車、計程車急停、停止線機車群）：細密搜尋整段特寫中停留在鏡頭內最久且 >= 220px 的真實固定點
      const candidateSet = new Set<number>();
      for (const u of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]) {
        const f = Math.round(startFrame + (durFrames - 1) * u);
        const found = bestDistAtFrame(road, primaryDir, f);
        if (found) {
          for (const delta of [-12, -8, -4, -2, 0, 2, 4, 8, 12]) {
            candidateSet.add(Math.round((found.s + delta) / 2) * 2);
          }
        }
      }
      for (const s0 of candidateSet) {
        if (s0 < 4 || s0 > road.totalLen - 4) continue;
        const cand: MotorRoadAnchor = {
          road,
          dir: primaryDir,
          startDistM: s0,
          paceMps: 0,
          paced: false,
        };
        const res = evaluateAnchor(cand);
        if (res.score > bestScore) {
          bestScore = res.score;
          bestAnchor = cand;
        }
      }
    }

    // 移動型情境（發財車、機車載狗、鑽車縫、計程車急停、公車切出）以等速平滑跟拍節奏沿真實 OSM 機動車道行駛
    // 注意：double_park_swerve（併排停車）絕不偽裝移動！
    if (!stationary) {
      let f0 = startFrame + Math.round(durFrames * 0.12);
      let b0: { s: number; score: number } | null = null;
      for (const u0 of [0.12, 0.20, 0.28, 0.36]) {
        const cf = startFrame + Math.round(durFrames * u0);
        const found = bestDistAtFrame(road, primaryDir, cf);
        if (found) {
          f0 = cf;
          b0 = found;
          break;
        }
      }
      let f1 = startFrame + Math.round(durFrames * 0.88);
      let b1: { s: number; score: number } | null = null;
      for (const u1 of [0.88, 0.78, 0.68, 0.58]) {
        const cf = startFrame + Math.round(durFrames * u1);
        if (cf <= f0 + 12) break;
        const found = bestDistAtFrame(road, primaryDir, cf);
        if (found) {
          f1 = cf;
          b1 = found;
          break;
        }
      }
      if (b0 && b1) {
        const dt = Math.max(0.4, (f1 - f0) / Math.max(1, fps));
        const rawDelta = (b1.s - b0.s) * primaryDir;
        const paceMps = clamp(rawDelta / dt, 2.5, 36);
        const startDistM = clamp(
          b0.s - paceMps * ((f0 - startFrame) / Math.max(1, fps)) * primaryDir,
          4,
          Math.max(4, road.totalLen - 4),
        );
        const cand: MotorRoadAnchor = {
          road,
          dir: primaryDir,
          startDistM,
          paceMps,
          paced: true,
        };
        const res = evaluateAnchor(cand);
        if (res.score > bestScore) {
          bestScore = res.score;
          bestAnchor = cand;
        }
      }
    }
  }

  return bestAnchor;
}

/**
 * 依攝影機特寫段落確定性排程台灣味違規情境：
 * - 有 OSM 地圖時，每段特寫嚴格錨定於真實 OSM 機動車道（絕不進自行車道）；
 * - 確保持續 ≥ 1.5 秒、主角畫面寬度汽車 >= 220 px / 機車 >= 130 px。
 */
export function buildShotVignettes(
  adapted: AdaptedPaintedScene,
  cameraTrack: readonly PaintedCameraFrame[],
  fps: number,
  isMountain = false,
  mapIndex?: MapWorldIndex | null,
  heightAt?: (x: number, z: number) => number,
): ShotVignette[] {
  const scenarios = isMountain ? MOUNTAIN_VIOLATION_SCENARIOS : ALL_VIOLATION_SCENARIOS;
  const vignettes: ShotVignette[] = [];
  const motorRoads = mapIndex?.roads.length ? collectMotorRoadPolylines(mapIndex) : [];

  // 找出所有連續特寫區段
  const shots: Array<{ startFrame: number; endFrame: number }> = [];
  let runStart = -1;
  for (let f = 0; f < cameraTrack.length; f++) {
    const cam = cameraTrack[f]!;
    // 坡頂逐人特寫段落絕不同時插入違規情境與字泡
    const active = cam.clock.tracking && !cam.summitSpotlight && cam.clock.cloud < 0.25 && (cam.overview ?? 0) < 0.1;
    if (active && runStart === -1) {
      runStart = f;
    } else if (!active && runStart !== -1) {
      if (f - runStart >= Math.round(fps * 1.0)) {
        shots.push({ startFrame: runStart, endFrame: f - 1 });
      }
      runStart = -1;
    }
  }
  if (runStart !== -1 && cameraTrack.length - runStart >= Math.round(fps * 1.0)) {
    shots.push({ startFrame: runStart, endFrame: cameraTrack.length - 1 });
  }

  for (let idx = 0; idx < shots.length; idx++) {
    const shot = shots[idx]!;
    const midF = Math.round((shot.startFrame + shot.endFrame) * 0.5);
    const cam = cameraTrack[midF]!;
    const subject =
      cam.trackingRiders?.find((r) => r.id === cam.subjectId) ??
      cam.trackingRiders?.find((r) => r.active);
    if (!subject) continue;



    const baseDistM = clamp(subject.distM + 16, 25, Math.max(25, adapted.totalRouteDistM - 25));
    const scenario = scenarios[idx % scenarios.length]!;
    const motorAnchor =
      mapIndex && motorRoads.length > 0
        ? pickMotorRoadAnchorForShot(
            adapted,
            mapIndex,
            motorRoads,
            cameraTrack,
            shot.startFrame,
            shot.endFrame,
            fps,
            scenario,
            heightAt,
          ) ?? undefined
        : undefined;

    // 若有真實 OSM 地圖（含道路）但該段特寫附近完全沒有機動車道，寧可跳過也不違規放在自行車道上
    if (mapIndex?.roads.length && !motorAnchor) continue;

    const durFrames = shot.endFrame - shot.startFrame + 1;
    const bubbleLen = Math.min(Math.round(fps * 2.2), Math.max(Math.round(fps * 1.6), Math.floor(durFrames * 0.78)));
    const bubbleStartFrame = shot.startFrame + Math.min(Math.round(fps * 0.25), Math.floor(durFrames * 0.12));
    const bubbleEndFrame = Math.min(shot.endFrame, bubbleStartFrame + bubbleLen);

    vignettes.push({
      shotIndex: idx,
      scenario,
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      baseDistM,
      motorAnchor,
      bubbleText: SCENARIO_META[scenario].bubble,
      bubbleStartFrame,
      bubbleEndFrame,
    });
  }

  return vignettes;
}

interface LocalActor {
  localId: number;
  kind: TrafficVehicleKind;
  color: string;
  /** 沿道路前進方向的相對位移（公尺；跟拍移動情境下主角為 0，其餘配角相對主角偏移） */
  alongM: number;
  /** 橫向偏移（公尺，0 為車道中心，正值往外側路邊展開） */
  latM: number;
  /** 相對道路切線的額外偏航角（弧度） */
  extraYaw: number;
  /** +1 順向、-1 逆向 */
  dir: 1 | -1;
  speedMps: number;
  brakeLight: boolean;
  hazardBlink: boolean;
  turnSignal: VehicleTurnSignal;
  redCurb: boolean;
  cargoProp: VehicleCargoProp;
  cargoSwayRad: number;
  pitchRad: number;
  isBubbleAnchor?: boolean;
  /** 同向超車繞道（超車過程可暫時跨中線，超車後回到右側車道）。 */
  overtakePullM?: number;
}

/**
 * 計算單一情境在相對時間 `uSec`（秒，從 0 起算，約 0..3.5s）的所有局部車輛動作。
 * 當 `paced = true` 時，主角沿道路的絕對位移由 `MotorRoadAnchor` 推進，此處 `alongM` 僅為相對編隊位移。
 */
export function choreographScenarioLocal(
  scenario: TaiwanViolationScenario,
  uSec: number,
  blinkOn: boolean,
  paced = false,
): LocalActor[] {
  const t = Math.max(0, uSec);

  switch (scenario) {
    case 'scooter_lane_split': {
      const carAlong = paced ? -1.5 : t * 2.8 - 2.0;
      const scootAlong = paced ? clamp(-4.8 + t * 4.0, -4.8, 5.2) : t * 8.2 - 7.8;
      const weave = Math.sin(t * 4.2) * 0.16;
      return [
        {
          localId: 1,
          kind: 'sedan',
          color: '#edf1f5',
          alongM: carAlong,
          latM: -1.65,
          extraYaw: 0,
          dir: 1,
          speedMps: 4.5,
          brakeLight: true,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
        {
          localId: 2,
          kind: 'sedan',
          color: '#6ea8d6',
          alongM: carAlong + 1.6,
          latM: 2.15,
          extraYaw: 0,
          dir: 1,
          speedMps: 4.5,
          brakeLight: true,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
        {
          localId: 3,
          kind: 'scooter',
          color: '#e05a4f',
          alongM: scootAlong,
          latM: 0.25 + weave,
          extraYaw: Math.cos(t * 4.2) * 0.08,
          dir: 1,
          speedMps: 9.5,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
      ];
    }

    case 'scooter_sidewalk_wrongway': {
      return [
        {
          localId: 1,
          kind: 'scooter',
          color: '#e6a938',
          alongM: paced ? 0 : 7.0 - t * 5.2,
          latM: 2.6 + Math.sin(t * 2.4) * 0.14,
          extraYaw: 0,
          dir: -1,
          speedMps: 5.8,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
        {
          localId: 2,
          kind: 'sedan',
          color: '#7ba887',
          alongM: paced ? -6.5 + t * 5.2 : -4.0 + t * 4.2,
          latM: -1.1,
          extraYaw: 0,
          dir: 1,
          speedMps: 6.2,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
      ];
    }

    case 'taxi_sudden_stop': {
      // 黃色計程車 0..1.0s 沒打方向燈突然斜切靠邊急停（煞車燈＋雙黃燈亮），後方小客車急煞點頭亮鮮紅煞車燈
      const cut = smooth01(t / 1.0);
      const stopped = t >= 0.85;
      const taxiAlong = paced ? 0 : cut * 3.8 + 1.0;
      const taxiLat = -0.35 + cut * 1.95;
      const taxiYaw = t < 0.95 ? 0.22 * Math.sin(cut * Math.PI) : 0;
      const followerBrake = smooth01((t - 0.3) / 0.8);
      const followerAlong = taxiAlong - 8.8 + followerBrake * 0.6;
      return [
        {
          localId: 1,
          kind: 'taxi',
          color: '#efc02e',
          alongM: taxiAlong,
          latM: taxiLat,
          extraYaw: taxiYaw,
          dir: 1,
          speedMps: stopped ? 0 : 5.2,
          brakeLight: t >= 0.4,
          hazardBlink: stopped && blinkOn,
          turnSignal: 'none', // 刻意沒打方向燈
          redCurb: true,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: t >= 0.5 && t <= 1.3 ? 0.05 : 0,
          isBubbleAnchor: true,
        },
        {
          localId: 2,
          kind: 'sedan',
          color: '#496482',
          alongM: followerAlong,
          latM: 0.45,
          extraYaw: 0,
          dir: 1,
          speedMps: t < 1.1 ? 3.5 : 0,
          brakeLight: t >= 0.35,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: t >= 0.5 && t <= 1.4 ? 0.06 : 0,
        },
      ];
    }

    case 'double_park_swerve': {
      // 紅線路邊停 1 台銀灰車（往後錯開 -17.0 m，留出清楚路面間隔絕不與紅車輪廓重疊）＋1 台磚紅車併排臨停閃雙黃燈，
      // 後方白車自右側車道出發、打左方向燈暫時跨中線繞過後再切回右側車道。
      const passStart = 0.20;
      const passDur = 1.45;
      const swerve = smooth01((t - passStart) / passDur);
      const passAlong = -9.5 + t * 16.5;
      const overtakePullM = t > passStart && t < passStart + passDur ? Math.sin(swerve * Math.PI) * 4.45 : 0;
      return [
        {
          localId: 1,
          kind: 'sedan',
          color: '#c6cdd5',
          alongM: -17.0,
          latM: 3.4,
          extraYaw: 0,
          dir: 1,
          speedMps: 0,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: true,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
        {
          localId: 2,
          kind: 'sedan',
          color: '#d25e54',
          alongM: 0,
          latM: 1.75,
          extraYaw: 0,
          dir: 1,
          speedMps: 0,
          brakeLight: false,
          hazardBlink: blinkOn,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
        {
          localId: 3,
          kind: 'sedan',
          color: '#edf1f5',
          alongM: passAlong,
          latM: 1.75,
          extraYaw: overtakePullM > 0.05 ? -Math.cos(swerve * Math.PI) * 0.16 : 0,
          dir: 1,
          speedMps: 16.5,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: blinkOn && t >= passStart - 0.15 && t <= passStart + passDur ? 'left' : 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
          overtakePullM,
        },
      ];
    }

    case 'overloaded_truck': {
      // 經典台灣藍色發財車滿載高疊水果箱與紙箱，隨行駛左右搖晃
      return [
        {
          localId: 1,
          kind: 'truck',
          color: '#2c74c2',
          alongM: paced ? 0 : -4.5 + t * 4.8,
          latM: 1.15,
          extraYaw: Math.sin(t * 3.2) * 0.02,
          dir: 1,
          speedMps: 9.0,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'overloaded_boxes',
          cargoSwayRad: Math.sin(t * 4.8) * 0.105,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
      ];
    }

    case 'scooter_cargo_dog': {
      // 戴安全帽騎士機車，腳踏板載著可愛小黃狗＋後座疊高紙箱／中性鋼瓶
      return [
        {
          localId: 1,
          kind: 'scooter',
          color: '#4593b8',
          alongM: paced ? 0 : -4.5 + t * 5.6,
          latM: 1.35,
          extraYaw: Math.sin(t * 2.8) * 0.035,
          dir: 1,
          speedMps: 10.5,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'dog_and_cargo',
          cargoSwayRad: Math.sin(t * 5.4) * 0.065,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
      ];
    }

    case 'bus_pullout': {
      const pull = smooth01(t / 1.45);
      const busLat = 2.4 - pull * 2.0;
      const busYaw = -0.18 * Math.sin(pull * Math.PI);
      const dodge = smooth01((t - 0.15) / 1.15);
      const scootLat = -0.6 - Math.sin(dodge * Math.PI) * 1.4;
      return [
        {
          localId: 1,
          kind: 'bus',
          color: '#2e858c',
          alongM: paced ? 0 : -2.0 + t * 3.8,
          latM: busLat,
          extraYaw: busYaw,
          dir: 1,
          speedMps: 6.0,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
        {
          localId: 2,
          kind: 'scooter',
          color: '#56a66a',
          alongM: paced ? -2.2 + t * 3.2 : -4.2 + t * 6.5,
          latM: scootLat,
          extraYaw: -Math.cos(dodge * Math.PI) * 0.16 * (t < 1.5 ? 1 : 0),
          dir: 1,
          speedMps: 9.2,
          brakeLight: false,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
      ];
    }

    case 'stop_line_swarm': {
      const creep = Math.sin(t * 3.0) * 0.22;
      return [
        {
          localId: 1,
          kind: 'sedan',
          color: '#edf1f5',
          alongM: -4.2,
          latM: 0.4,
          extraYaw: 0,
          dir: 1,
          speedMps: 0,
          brakeLight: true,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'stop_line_stripe',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
        {
          localId: 2,
          kind: 'scooter',
          color: '#e05a4f',
          alongM: 1.65 + creep,
          latM: -1.1,
          extraYaw: 0.06,
          dir: 1,
          speedMps: 0,
          brakeLight: true,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
          isBubbleAnchor: true,
        },
        {
          localId: 3,
          kind: 'scooter',
          color: '#4593b8',
          alongM: 2.35 - creep * 0.6,
          latM: 0.35,
          extraYaw: -0.05,
          dir: 1,
          speedMps: 0,
          brakeLight: true,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
        {
          localId: 4,
          kind: 'scooter',
          color: '#e6a938',
          alongM: 1.45 + creep * 0.8,
          latM: 1.75,
          extraYaw: 0.08,
          dir: 1,
          speedMps: 0,
          brakeLight: true,
          hazardBlink: false,
          turnSignal: 'none',
          redCurb: false,
          cargoProp: 'none',
          cargoSwayRad: 0,
          pitchRad: 0,
        },
      ];
    }
  }
}

/**
 * 評估當前畫格的所有活躍台灣味違規情境車輛與最多一個跟車漫畫字泡。
 */
export function evaluateVignettesAtFrame(
  vignettes: readonly ShotVignette[],
  adapted: AdaptedPaintedScene,
  heightAt: (x: number, z: number) => number,
  frame: number,
  fps: number,
  activeRiders: readonly ActiveRiderPoint[],
  opts?: {
    mapIndex?: MapWorldIndex | null;
    waterBlocked?: (x: number, z: number) => boolean;
    cameraPos?: readonly [number, number, number];
    subjectPos?: readonly [number, number, number] | null;
  },
): { vehicles: VignetteVehicle[]; bubble: TrafficComicBubble | null } {
  const vehicles: VignetteVehicle[] = [];
  let bubble: TrafficComicBubble | null = null;
  const timeSec = frame / Math.max(1, fps);
  const blinkOn = Math.floor(timeSec * 2.6) % 2 === 0;

  for (const v of vignettes) {
    if (frame < v.startFrame - Math.round(fps * 0.25) || frame > v.endFrame + Math.round(fps * 0.25)) continue;

    const uSec = Math.max(0, (frame - v.startFrame) / Math.max(1, fps));
    const paced = Boolean(v.motorAnchor?.paced);
    const actors = choreographScenarioLocal(v.scenario, uSec, blinkOn, paced);

    // 若無 motorAnchor（純無地圖測試情境），沿用安全領先偏移
    let fallbackShift = 0;
    if (!v.motorAnchor) {
      const baseSample = sampleRouteAtDistance(adapted.route, v.baseDistM, PAINTED_ROUTE_TANGENT_WINDOW_M);
      for (const r of activeRiders) {
        const dx = r.x - baseSample.x;
        const dz = r.z - baseSample.z;
        const riderAlong = dx * baseSample.tx + dz * baseSample.tz;
        if (Math.abs(riderAlong) < 12) {
          fallbackShift = Math.max(fallbackShift, riderAlong + 12.5);
        }
      }
    }

    // 讓主角車輛優先進入清單，絕不會被配角車輛擠掉
    const orderedActors = [...actors].sort((a, b) => Number(Boolean(b.isBubbleAnchor)) - Number(Boolean(a.isBubbleAnchor)));

    for (const actor of orderedActors) {
      const spec = VEHICLE_SPECS[actor.kind];
      const visualScale = vignetteScale(actor.kind, v.motorAnchor?.road.roadIndex === -1);
      const scaledLen = spec.lengthM * visualScale;
      const scaledWidth = spec.widthM * visualScale;

      let x = 0;
      let z = 0;
      let roadYaw = 0;
      let roadAxis: EvaluatedVehicle['roadAxis'];
      let effectiveSpeedMps = actor.speedMps;

      if (v.motorAnchor) {
        const anc = v.motorAnchor;
        const baseRoadDist = anc.startDistM + anc.paceMps * uSec * anc.dir;
        const wrongWay = actor.dir < 0 && v.scenario === 'scooter_sidewalk_wrongway';
        const subjectDist = anc.routeDistances?.[clamp(frame - v.startFrame, 0, v.endFrame - v.startFrame)];
        const lead = v.scenario === 'overloaded_truck' ? 14 : v.scenario === 'taxi_sudden_stop' ? 18.5 : 10.5;
        const actorDist = wrongWay
          ? anc.startDistM + (lead - actor.speedMps * uSec) * anc.dir
          : subjectDist != null ? subjectDist + lead + actor.alongM : baseRoadDist + actor.alongM * anc.dir;
        if (actorDist < 1 || actorDist > (subjectDist != null ? adapted.totalRouteDistM : anc.road.totalLen) - 1) continue;
        const sp = subjectDist != null
          ? sampleRouteAtDistance(adapted.route, actorDist, PAINTED_ROUTE_TANGENT_WINDOW_M)
          : sampleMotorRoad(anc.road, actorDist, anc.dir);
        const allowCurb = wrongWay;
        const desired = anc.road.roadIndex === -1
          ? actor.kind === 'truck' ? TRUCK_OFFSET_M : actor.kind === 'scooter' ? 2.5 : actor.latM + 1.9
          : actor.latM;
        const baseRight = rightLaneOffset(anc.road.widthM, scaledWidth, desired);
        const maxOver = Math.max(0.4, anc.road.widthM * 0.5 - scaledWidth * 0.5 - 0.15);
        const offset = actor.overtakePullM
          ? clamp(baseRight - actor.overtakePullM, -maxOver, baseRight)
          : baseRight;
        x = sp.x + sp.rx * offset;
        z = sp.z + sp.rz * offset;
        roadYaw = sp.yaw;
        roadAxis = sp;
        if (anc.paced && anc.paceMps > 0.1) {
          effectiveSpeedMps = Math.max(actor.speedMps, anc.paceMps);
        }
        // 嚴格驗證：除人行道機車外，每輛車中心必在真實 OSM 機動車道內，且絕不落入自行車道
        if (opts?.mapIndex) {
          if (!allowCurb && !isPointOnMotorRoad(x, z, opts.mapIndex, 0.5)) continue;
          if (isPointOnCyclewayOnly(x, z, opts.mapIndex)) continue;
        }
      } else {
        const distM = clamp(
          v.baseDistM + fallbackShift + actor.alongM,
          8,
          Math.max(8, adapted.totalRouteDistM - 8),
        );
        const s = sampleRouteAtDistance(adapted.route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
        const baseRight = rightLaneOffset(PAINTED_ROAD_HALF_WIDTH_M * 2, scaledWidth, actor.latM + 1.5);
        const maxOver = Math.max(0.4, PAINTED_ROAD_HALF_WIDTH_M - scaledWidth * 0.5 - 0.15);
        const sideOff = actor.overtakePullM
          ? clamp(baseRight - actor.overtakePullM, -maxOver, baseRight)
          : baseRight;
        x = s.x + s.rx * sideOff;
        z = s.z + s.rz * sideOff;
        roadYaw = s.yaw;
        roadAxis = s;
      }

      if (opts?.waterBlocked?.(x, z)) continue;

      // 嚴格安全底線：絕不撞到、穿過或逼近任何一位車手（山路同路段再加寬安全距離）
      const safeR = scaledLen * 0.5 + TRAFFIC_MIN_RIDER_CLEARANCE_M + (v.motorAnchor?.road.roadIndex === -1 ? 2.2 : 0);
      let tooClose = false;
      for (const r of activeRiders) {
        if ((x - r.x) ** 2 + (z - r.z) ** 2 < safeR * safeR) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      // 絕不擋住鏡頭到主角的視線
      if (opts?.cameraPos && opts?.subjectPos) {
        const blockR = Math.max(scaledWidth, scaledLen * 0.5) + 1.35;
        if (blocksSightline(x, z, opts.cameraPos, opts.subjectPos, blockR)) continue;
      }

      // 避免與已加入的同場景車輛重疊（依車寬與實際朝向留出安全縫隙）
      let overlaps = false;
      for (const other of vehicles) {
        const minSep = (scaledWidth + other.widthM) * 0.42;
        const dx = x - other.x;
        const dz = z - other.z;
        if (dx * dx + dz * dz < minSep * minSep) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;

      const dirYaw = actor.dir > 0 ? roadYaw : roadYaw + Math.PI;
      const rotY = dirYaw + actor.extraYaw;
      const y = heightAt(x, z) + (v.motorAnchor?.road.roadIndex === -1 ? 0.53 : 0.34);
      const wheelAngle =
        effectiveSpeedMps > 0 ? ((effectiveSpeedMps * uSec) / (spec.wheelRadiusM * visualScale)) % (Math.PI * 2) : 0;

      const veh: VignetteVehicle = {
        roadAxis: { x: roadAxis.x, z: roadAxis.z, rx: roadAxis.rx * actor.dir, rz: roadAxis.rz * actor.dir },
        id: 100_000 + v.shotIndex * 16 + actor.localId,
        kind: actor.kind,
        color: actor.color,
        x,
        y,
        z,
        rotY,
        wheelAngle,
        violation:
          v.scenario === 'scooter_lane_split'
            ? 'lane_split'
            : v.scenario === 'double_park_swerve'
              ? 'double_park'
              : 'abrupt_lane_change',
        hazardBlink: actor.hazardBlink,
        redCurb: actor.redCurb,
        lengthM: scaledLen,
        widthM: scaledWidth,
        brakeLight: actor.brakeLight,
        turnSignal: actor.turnSignal,
        cargoProp: actor.cargoProp,
        cargoSwayRad: actor.cargoSwayRad,
        pitchRad: actor.pitchRad,
        scenario: v.scenario,
        visualScale,
        isHero: Boolean(actor.isBubbleAnchor),
        dogLooksBack: actor.cargoProp === 'dog_and_cargo' && v.motorAnchor?.road.roadIndex === -1,
        overtaking: Boolean(actor.overtakePullM && actor.overtakePullM > 0.05),
      };
      vehicles.push(veh);

      if (
        actor.isBubbleAnchor &&
        !bubble &&
        frame >= v.bubbleStartFrame &&
        frame <= v.bubbleEndFrame
      ) {
        const fadeIn = smooth01((frame - v.bubbleStartFrame) / 5);
        const fadeOut = smooth01((v.bubbleEndFrame - frame) / 5);
        const bubbleH =
          (actor.kind === 'bus' ? 3.5 : actor.kind === 'truck' ? 3.35 : actor.kind === 'scooter' ? 2.45 : 2.35) *
          visualScale;
        bubble = {
          shotIndex: v.shotIndex,
          scenario: v.scenario,
          text: v.bubbleText,
          worldPos: [x, y + bubbleH, z],
          opacity: Math.min(fadeIn, fadeOut),
        };
      }
    }
  }

  return { vehicles, bubble };
}

/** 供 `violations-sheet.png` 在原點展示單一違規情境（無需完整路線） */
export function evaluateShowcaseScenario(
  scenario: TaiwanViolationScenario,
  uSec = 1.05,
): { vehicles: VignetteVehicle[]; bubble: TrafficComicBubble | null } {
  const blinkOn = true;
  const actors = choreographScenarioLocal(scenario, uSec, blinkOn, false);
  const vehicles: VignetteVehicle[] = [];
  let bubble: TrafficComicBubble | null = null;

  for (const actor of actors) {
    const spec = VEHICLE_SPECS[actor.kind];
    const visualScale = 1.0;
    const x = actor.latM - (actor.overtakePullM ?? 0);
    const z = actor.alongM;
    const y = 0.04;
    const rotY = (actor.dir > 0 ? 0 : Math.PI) + actor.extraYaw;
    const veh: VignetteVehicle = {
      roadAxis: { x: 0, z, rx: actor.dir, rz: 0 },
      id: 200_000 + actor.localId,
      kind: actor.kind,
      color: actor.color,
      x,
      y,
      z,
      rotY,
      wheelAngle: actor.speedMps * uSec,
      violation: 'lane_split',
      hazardBlink: actor.hazardBlink,
      redCurb: actor.redCurb,
      lengthM: spec.lengthM,
      widthM: spec.widthM,
      brakeLight: actor.brakeLight,
      turnSignal: actor.turnSignal,
      cargoProp: actor.cargoProp,
      cargoSwayRad: actor.cargoSwayRad,
      pitchRad: actor.pitchRad,
      scenario,
      visualScale,
      isHero: Boolean(actor.isBubbleAnchor),
      overtaking: Boolean(actor.overtakePullM && actor.overtakePullM > 0.05),
    };
    vehicles.push(veh);
    if (actor.isBubbleAnchor) {
      bubble = {
        shotIndex: 0,
        scenario,
        text: SCENARIO_META[scenario].bubble,
        worldPos: [x, y + (actor.kind === 'bus' ? 4.1 : actor.kind === 'truck' ? 3.5 : 2.65), z],
        opacity: 1,
      };
    }
  }

  return { vehicles, bubble };
}
