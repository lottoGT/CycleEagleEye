/**
 * 寫實黃昏風 10 秒雛形的確定性車隊動態與平穩電影感鏡頭軌跡（純函式）。
 *
 * 鏡頭設計原則（對應 T-20261126-05 規格 7 & 10）：
 * - 以「高處、遠處、側面」為主，避免近距離特寫露出車手模型細節；
 * - 鏡頭從高空緩緩下降並平滑跟隨車隊，尾段輕柔抬升收尾望向海灣、星空、月亮與燈塔；
 * - 全程使用平滑樣條／低通參數混合，絕不猛甩，每秒轉角受嚴格限制；
 * - 鏡頭與車隊皆面向陽明山西偏南（WSW）開闊海岸視野，確保海、遠山、霧、落日／星月、燈塔同框。
 */
import type { AdaptedPaintedScene, PaintedRiderState } from '../painted/sceneAdapter.js';
import { sampleRouteAtDistance, sampleTerrainHeight } from '../toon/routeMath.js';
import {
  REALISTIC_LIGHTHOUSE_POS,
  REALISTIC_PELOTON_END_DIST_M,
  REALISTIC_PELOTON_START_DIST_M,
  REALISTIC_ROAD_ELEVATION_OFFSET_M,
  REALISTIC_ROUTE_TANGENT_WINDOW_M,
} from './constants.js';

export interface RealisticCameraFrame {
  frame: number;
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  /** 該格車隊中心里程（公尺） */
  pelotonDistM: number;
  /** 鏡頭視線水平方位角（弧度） */
  viewYawRad: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

/** 計算第 frame 格時，5 位主要車友在陽明山山腰路段上的位置與姿態（純函式） */
export function evaluateRealisticRidersAtFrame(
  adapted: AdaptedPaintedScene,
  frame: number,
  totalFrames: number,
): PaintedRiderState[] {
  const u = clamp(frame / Math.max(1, totalFrames - 1), 0, 1);
  const maxDist = adapted.totalRouteDistM;
  const startDist = Math.min(REALISTIC_PELOTON_START_DIST_M, maxDist * 0.42);
  const endDist = Math.min(REALISTIC_PELOTON_END_DIST_M, maxDist - 80);
  const leadDist = lerp(startDist, endDist, u);

  // 5 位車友組成緊密自然的小集團（間距 6 ~ 28 m），前燈與尾燈在彎道上連成流動光帶
  const formationOffsets = [
    { lagM: 0, lateralM: 0.75, speedKmh: 21.5 },
    { lagM: 7.5, lateralM: -0.95, speedKmh: 21.4 },
    { lagM: 14.5, lateralM: 1.05, speedKmh: 21.2 },
    { lagM: 22.5, lateralM: -0.65, speedKmh: 21.0 },
    { lagM: 31.0, lateralM: 0.45, speedKmh: 20.8 },
  ];

  // 取前 5 位車友（排除第 6 位已設定中段截斷的測試角色）
  const activeSpecs = adapted.riders.slice(0, formationOffsets.length);

  return activeSpecs.map((r, idx) => {
    const f = formationOffsets[idx]!;
    // 細微配速起伏（確定性正弦波）
    const microWave = Math.sin(u * Math.PI * 2 + r.phaseOffsetRad) * 1.4;
    const distM = clamp(leadDist - f.lagM + microWave, 0, maxDist);
    const sample = sampleRouteAtDistance(adapted.route, distM, REALISTIC_ROUTE_TANGENT_WINDOW_M);
    const lateral = clamp(f.lateralM, -1.35, 1.35);

    return {
      id: r.riderId,
      name: r.name,
      color: r.color,
      active: true,
      opacity: 1,
      distM,
      totalGainM: sample.totalGainM,
      eleM: sample.eleM,
      speedKmh: f.speedKmh,
      powerW: null,
      powerEstimated: false,
      lateralOffsetM: lateral,
      cadenceRpm: r.baseCadenceRpm,
      phaseOffsetRad: r.phaseOffsetRad,
      sample,
      worldX: sample.x + sample.rx * lateral,
      worldY: sample.y + REALISTIC_ROAD_ELEVATION_OFFSET_M,
      worldZ: sample.z + sample.rz * lateral,
    };
  });
}

/**
 * 計算第 frame 格的平滑電影鏡頭位置與注視點（純函式）。
 *
 * 路徑規劃（面向西偏南海岸、落日／星月、遠山與燈塔）：
 * - Frame 0..105（0–3.5s）：高空俯瞰海岸山脈與蜿蜒公路，平滑下降靠近山腰；
 * - Frame 105..225（3.5–7.5s）：高處側面偏後穩穩跟拍車隊，車手小小地帶著明亮前後燈騎行，
 *   背景完整展開海灣、層層遠山與薄霧；
 * - Frame 225..299（7.5–10s）：鏡頭微幅柔和上浮並微轉向海灣岬角，讓星空、月亮、
 *   燈塔旋轉光束與公路車燈光帶在夜色中收尾。
 */
export function computeRealisticCameraFrame(
  adapted: AdaptedPaintedScene,
  frame: number,
  totalFrames: number,
): RealisticCameraFrame {
  const u = clamp(frame / Math.max(1, totalFrames - 1), 0, 1);
  const riders = evaluateRealisticRidersAtFrame(adapted, frame, totalFrames);

  // 計算車隊中心點（世界座標）
  let cx = adapted.route[0]!.x;
  let cy = adapted.route[0]!.y + REALISTIC_ROAD_ELEVATION_OFFSET_M;
  let cz = adapted.route[0]!.z;
  let pelotonDistM = REALISTIC_PELOTON_START_DIST_M;

  if (riders.length > 0) {
    cx = riders.reduce((s, r) => s + r.worldX, 0) / riders.length;
    cy = riders.reduce((s, r) => s + r.worldY, 0) / riders.length;
    cz = riders.reduce((s, r) => s + r.worldZ, 0) / riders.length;
    pelotonDistM = riders.reduce((s, r) => s + r.distM, 0) / riders.length;
  }

  // 寬視窗平滑注視點（避免彎道切向波動帶動鏡頭左右甩動）
  const aheadSample = sampleRouteAtDistance(
    adapted.route,
    clamp(pelotonDistM + 18, 0, adapted.totalRouteDistM),
    28,
  );

  // 下降曲線（0 -> 0.48 從高空平滑降到山腰側拍高度）
  const descendT = easeInOutCubic(clamp(u / 0.48, 0, 1));
  // 尾段微升展開夜空與燈塔（0.64 -> 1.0）
  const finaleLiftT = smoothstep(0.64, 1.0, u);

  // 鏡頭相對於車隊中心的固定世界方位偏移（置於車隊東北／東側高處，朝西南偏西看海、落日與燈塔）
  // 如此即使公路微彎，鏡頭朝向依然如電影空拍機般平穩不甩！
  const offsetEast = lerp(190, 62, descendT) + lerp(0, 28, finaleLiftT);
  const offsetNorth = lerp(-150, -48, descendT) + lerp(0, -24, finaleLiftT); // -Z = 北
  const offsetHeight = lerp(112, 26, descendT) + lerp(0, 24, finaleLiftT);

  const camX = cx + offsetEast;
  const camZ = cz + offsetNorth;
  // 確保鏡頭永遠高於下方地形至少 16 m，絕不穿地
  const groundBelowCam = sampleTerrainHeight(adapted.nearTerrain, camX, camZ);
  const camY = Math.max(cy + offsetHeight, groundBelowCam + 16);

  // 注視點：
  // - 開頭高空略抬高視線，讓上半部完整納入黃昏天際、落日、海灣與遠山，下半部是蜿蜒山路與車隊；
  // - 中段穩穩落在車隊與前方蜿蜒公路之間，車手小小地帶著車燈騎行；
  // - 尾段柔和抬升視線，讓星空、月亮、燈塔光束與發光車隊同時收進畫面！
  const trackTargetX = lerp(cx, aheadSample.x, 0.14);
  const trackTargetY = lerp(cy, aheadSample.y, 0.14) + 6;
  const trackTargetZ = lerp(cz, aheadSample.z, 0.14);

  const introHorizonBias = (1 - descendT) * 0.16;
  const finaleHorizonBias = finaleLiftT * 0.15;
  const bayPull = introHorizonBias + finaleHorizonBias;

  const bayAnchorX = lerp(trackTargetX, REALISTIC_LIGHTHOUSE_POS[0], 0.28);
  const bayAnchorY = trackTargetY + lerp(78, 56, descendT) + lerp(0, 52, finaleLiftT);
  const bayAnchorZ = lerp(trackTargetZ, REALISTIC_LIGHTHOUSE_POS[2], 0.28);

  const targetX = lerp(trackTargetX, bayAnchorX, bayPull);
  const targetY = lerp(trackTargetY, bayAnchorY, bayPull) + lerp(36, 12, descendT) + lerp(0, 22, finaleLiftT);
  const targetZ = lerp(trackTargetZ, bayAnchorZ, bayPull);

  // FOV：高空稍廣（52°），中段中焦電影感（45°），尾段微微展開（50°）拍進月亮、星空與燈塔
  const fov = lerp(52, 45, descendT) + lerp(0, 5, finaleLiftT);
  const viewYawRad = Math.atan2(targetX - camX, targetZ - camZ);

  return {
    frame,
    position: [camX, camY, camZ],
    target: [targetX, targetY, targetZ],
    fov,
    pelotonDistM,
    viewYawRad,
  };
}

/** 批次計算整支影片的鏡頭軌跡，供場景與測試共用 */
export function computeRealisticCameraTrack(
  adapted: AdaptedPaintedScene,
  totalFrames: number,
): RealisticCameraFrame[] {
  const track: RealisticCameraFrame[] = [];
  for (let f = 0; f < totalFrames; f++) {
    track.push(computeRealisticCameraFrame(adapted, f, totalFrames));
  }
  return track;
}
