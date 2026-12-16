/**
 * 空拍鏡頭的地形淨空工具（純函式）：
 * - 二階臨界阻尼彈簧（位置與速度連續、不過衝）；
 * - 沿「鏡頭 → 車手」視線取樣地形與路旁草叢高度，被擋時抬高或拉近（T-29-07 的視線淨空）；
 * - 依 scroll-fisheye-dolly-zoom 第 3 點：先夾限鏡頭高度，再重投影主體求視線目標。
 * 手繪版與 3D 地圖版共用（由 droneCamera.ts 使用）。
 */
import { sampleRouteAtDistance, sampleTerrainHeight } from '../toon/routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid } from '../toon/types.js';
import {
  PAINTED_CAMERA_LOS_MARGIN_M,
  PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M,
  PAINTED_CAMERA_MIN_OBSTACLE_CLEARANCE_M,
  PAINTED_ROAD_ELEVATION_OFFSET_M,
  PAINTED_ROAD_HALF_WIDTH_M,
} from '../painted/constants.js';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * 二階臨界阻尼彈簧（ζ = 1.0）單步推進純函式：
 * 位置與一階導數（速度）皆連續平滑收斂至 target，絕不產生過衝（overshoot）或雜訊速度跳變。
 */
export function stepCriticallyDamped(
  current: number,
  velocity: number,
  target: number,
  omega: number,
  dt: number,
): { value: number; velocity: number } {
  const w = Math.max(0.05, omega);
  const exp = Math.exp(-w * dt);
  const delta = current - target;
  const temp = (velocity + w * delta) * dt;
  return {
    value: target + (delta + temp) * exp,
    velocity: (velocity - w * temp) * exp,
  };
}

/** 擷取焦點里程附近的局部道路中心線樣本，讓任何長度（含 600 km）路線皆以 O(1) 查詢路肩距離 */
export function buildLocalRoadCorridorXZ(
  route: readonly ToonRoutePoint[],
  focusDistM: number,
  backSpanM = 240,
  aheadSpanM = 120,
  stepM = 10,
): Array<{ x: number; z: number }> {
  if (route.length === 0) return [];
  const totalLen = route[route.length - 1]!.segmentDistM;
  const startD = Math.max(0, focusDistM - backSpanM);
  const endD = Math.min(totalLen, focusDistM + aheadSpanM);
  const out: Array<{ x: number; z: number }> = [];
  if (endD <= startD + 1e-3) {
    const s = sampleRouteAtDistance(route, clamp(focusDistM, 0, totalLen), 6);
    out.push({ x: s.x, z: s.z });
    return out;
  }
  const steps = Math.max(2, Math.ceil((endD - startD) / stepM));
  for (let i = 0; i <= steps; i++) {
    const d = startD + (i / steps) * (endD - startD);
    const s = sampleRouteAtDistance(route, d, 6);
    out.push({ x: s.x, z: s.z });
  }
  return out;
}

function minDistToCorridorSq(
  corridor: ReadonlyArray<{ x: number; z: number }>,
  x: number,
  z: number,
): number {
  let best = Infinity;
  for (let i = 0; i < corridor.length; i++) {
    const p = corridor[i]!;
    const dSq = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z);
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * 估算 `(x, z)` 處的地形高度與路旁植被／路面包絡頂高：
 * 柏油路內為路面高度（`groundY + 0.44`），路肩外依漸變長草高度計入遮擋包絡。
 */
export function sampleTerrainAndVergeCeilingY(
  terrain: ToonTerrainGrid,
  corridorXZ: ReadonlyArray<{ x: number; z: number }>,
  x: number,
  z: number,
): { groundY: number; ceilingY: number } {
  const groundY = sampleTerrainHeight(terrain, x, z);
  if (corridorXZ.length === 0) {
    return { groundY, ceilingY: groundY + 1.8 };
  }
  const roadDist = Math.sqrt(minDistToCorridorSq(corridorXZ, x, z));
  const roadEdge = PAINTED_ROAD_HALF_WIDTH_M + 1.1;
  if (roadDist <= roadEdge) {
    return { groundY, ceilingY: groundY + PAINTED_ROAD_ELEVATION_OFFSET_M };
  }
  const vergeFrac = clamp((roadDist - roadEdge) / 8.0, 0, 1);
  const vergeScale = 0.36 + 0.64 * smoothstep01(vergeFrac);
  const grassEnvelopeM = 2.45 * vergeScale;
  return { groundY, ceilingY: groundY + grassEnvelopeM };
}

export function sampleNeighborhoodGroundMaxY(terrain: ToonTerrainGrid, x: number, z: number, radiusM = 3.2): number {
  const c = sampleTerrainHeight(terrain, x, z);
  const e = sampleTerrainHeight(terrain, x + radiusM, z);
  const w = sampleTerrainHeight(terrain, x - radiusM, z);
  const n = sampleTerrainHeight(terrain, x, z - radiusM);
  const s = sampleTerrainHeight(terrain, x, z + radiusM);
  return Math.max(c, e, w, n, s);
}

export interface UnblockCameraLosParams {
  terrain: ToonTerrainGrid;
  corridorXZ: ReadonlyArray<{ x: number; z: number }>;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  hx: number;
  hz: number;
  rx: number;
  rz: number;
  desiredBackDist: number;
  desiredCamHeight: number;
  desiredSideOffset: number;
  subjectPoints: ReadonlyArray<[number, number, number]>;
  minGroundClearanceM?: number;
  minObstacleClearanceM?: number;
  losMarginM?: number;
}

export interface UnblockedCameraRig {
  camX: number;
  camY: number;
  camZ: number;
  effectiveBackDist: number;
  effectiveSideOffset: number;
  liftedByM: number;
  pulledInRatio: number;
}

/**
 * 沿「鏡頭 → 車手」視線取樣地形與路旁草叢高度：
 * - 先確保鏡頭高於鄰近地形與植被安全淨空；
 * - 若視線中段被坡頂／邊坡／路旁草叢擋住，計算所需抬升量 `liftedByM`；
 * - 若遮擋緊鄰車手後方（陡坡頂或急彎內側）導致單靠抬高過高，同步向車手拉近 `pulledInRatio` 再抬高。
 */
export function unblockCameraLineOfSight(params: UnblockCameraLosParams): UnblockedCameraRig {
  const minGroundClearanceM = params.minGroundClearanceM ?? PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M;
  const minObstacleClearanceM =
    params.minObstacleClearanceM ?? PAINTED_CAMERA_MIN_OBSTACLE_CLEARANCE_M;
  const losMarginM = params.losMarginM ?? PAINTED_CAMERA_LOS_MARGIN_M;

  const losFracs = [0.12, 0.22, 0.32, 0.42, 0.52, 0.62, 0.72, 0.80, 0.87];

  const evaluateAtPullIn = (pullIn: number) => {
    const effectiveBackDist = Math.max(8.5, params.desiredBackDist * (1 - pullIn));
    const effectiveSideOffset = params.desiredSideOffset * (1 - pullIn * 0.72);
    const camX = params.anchorX - params.hx * effectiveBackDist + params.rx * effectiveSideOffset;
    const camZ = params.anchorZ - params.hz * effectiveBackDist + params.rz * effectiveSideOffset;

    const neighborhoodGroundY = sampleNeighborhoodGroundMaxY(params.terrain, camX, camZ, 3.2);
    const camEnv = sampleTerrainAndVergeCeilingY(params.terrain, params.corridorXZ, camX, camZ);
    const baseCamY = Math.max(
      params.anchorY + params.desiredCamHeight,
      neighborhoodGroundY + minGroundClearanceM,
      camEnv.ceilingY + minObstacleClearanceM,
    );

    let maxReqLift = 0;
    for (const sub of params.subjectPoints) {
      for (let i = 0; i < losFracs.length; i++) {
        const u = losFracs[i]!;
        const sx = lerp(camX, sub[0], u);
        const sz = lerp(camZ, sub[2], u);
        const rayY = lerp(baseCamY, sub[1], u);
        const env = sampleTerrainAndVergeCeilingY(params.terrain, params.corridorXZ, sx, sz);
        // 靠近車手處（u > 0.72）主要防地形稜線遮擋，中前段同時防路旁高草遮擋
        const obstacleTop =
          u > 0.72 ? env.groundY + PAINTED_ROAD_ELEVATION_OFFSET_M + losMarginM * 0.75 : env.ceilingY + losMarginM;
        const deficit = obstacleTop - rayY;
        if (deficit > 0) {
          const reqLift = deficit / Math.max(0.16, 1 - u);
          if (reqLift > maxReqLift) maxReqLift = reqLift;
        }
      }
    }

    return {
      camX,
      camZ,
      baseCamY,
      effectiveBackDist,
      effectiveSideOffset,
      maxReqLift,
    };
  };

  const initial = evaluateAtPullIn(0);
  if (initial.maxReqLift <= 5.5) {
    const lift = Math.min(20, initial.maxReqLift);
    return {
      camX: initial.camX,
      camY: initial.baseCamY + lift,
      camZ: initial.camZ,
      effectiveBackDist: initial.effectiveBackDist,
      effectiveSideOffset: initial.effectiveSideOffset,
      liftedByM: lift,
      pulledInRatio: 0,
    };
  }

  // 遮擋較深時：拉近鏡距與收攏側移至道路走廊上方，再重算所需抬高
  const pulledInRatio = clamp((initial.maxReqLift - 4.5) / 18.0, 0.08, 0.42);
  const pulled = evaluateAtPullIn(pulledInRatio);
  const lift = Math.min(22, pulled.maxReqLift);
  return {
    camX: pulled.camX,
    camY: pulled.baseCamY + lift,
    camZ: pulled.camZ,
    effectiveBackDist: pulled.effectiveBackDist,
    effectiveSideOffset: pulled.effectiveSideOffset,
    liftedByM: lift,
    pulledInRatio,
  };
}

/**
 * 依 `scroll-fisheye-dolly-zoom` 第 3 點原則：
 * 在鏡頭高度已完成地形與視線淨空夾限後，重投影主體（車手軀幹中心）以決定視線目標高度 `targetY`，
 * 同時讓水平視線嚴格平行於受限速的 `yaw`（確保 `viewYaw` 絕不因重投影而左右晃動）。
 */
export function reprojectTargetAfterTerrainClamp(params: {
  camPos: [number, number, number];
  subjectPos: [number, number, number];
  yaw: number;
  lookDistanceM: number;
  fovDeg: number;
  desiredSubjectNdcY: number;
}): [number, number, number] {
  const { camPos, subjectPos, yaw, lookDistanceM, fovDeg, desiredSubjectNdcY } = params;
  const hx = Math.sin(yaw);
  const hz = Math.cos(yaw);
  const dist = Math.max(8, lookDistanceM);

  const tgtX = camPos[0] + hx * dist;
  const tgtZ = camPos[2] + hz * dist;

  const dx = subjectPos[0] - camPos[0];
  const dz = subjectPos[2] - camPos[2];
  const forwardSubDist = Math.max(6.0, dx * hx + dz * hz);
  const alphaSub = Math.atan2(subjectPos[1] - camPos[1], forwardSubDist);
  const tanHalfFovY = Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const rawPitch = alphaSub - Math.atan(desiredSubjectNdcY * tanHalfFovY);
  // 限制俯仰角在 [-62°, +5°]：平路保持遠山積雲天際線，高處跨越陡稜時仍能向下對準車手不掉出畫面底端
  const clampedPitch = clamp(rawPitch, -1.08, 0.09);
  const tgtY = camPos[1] + dist * Math.tan(clampedPitch);

  return [tgtX, tgtY, tgtZ];
}
