/**
 * 3D 地圖版每一格的「載入範圍與霧」規劃（純函式；T-20261201-03）。
 *
 * 鏡頭俯角改平之後，畫面上半部看的是車手前方很遠的地方（俯角 34° 時畫面上緣附近離車手 2–10 km），
 * 所以載入範圍的中心要往前移（鏡頭後方看不到，不必載入），霧也要拉遠到車手前方；
 * 載入圓的半徑與之前相同（圖塊數、記憶體不變），只是圓心往前。
 *
 * - 圓心 C = 視線目標 T 沿鏡頭朝向往前 shift：shift = R − (鏡頭到 T 的水平距離) − 餘裕，夾在 [0, 0.6 R]；
 *   也就是鏡頭本身（與它後方一小段）仍在圓內，其餘的圓都用在前方。
 * - 淡出（分塊地面、建物、樹、路線在載入範圍外淡出成霧色）以 C 為圓心，R×0.72 起、R×0.96 全淡出；
 *   霧（距離鏡頭）遠端取到「鏡頭 → 圓前緣」的距離，近端不早於「鏡頭 → 車手」的 1.4 倍，所以車手身上不會有霧，
 *   前方地面由近到遠漸漸變成霧色，與天空地平線的顏色（霧色）接起來，沒有硬邊。
 * - 俯角陡（> 52°，終點拉遠看全程、片頭）時回到舊公式：中心不動、霧用舊的比例。
 */
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface Map3dViewRegionInput {
  camPos: readonly [number, number, number];
  camTarget: readonly [number, number, number];
  /** 鏡頭水平朝向（弧度，atan2(x, z)） */
  yaw: number;
  /** 鏡頭相對車手的仰角（度，DroneCameraFrame.pitchDeg） */
  pitchDeg: number;
  /** 車手（構圖錨點）位置 */
  subjectPos: readonly [number, number, number];
  /** 鏡頭離正下方地面的高度（公尺） */
  aboveGroundM: number;
  /** 載入半徑上限（map3dLoadRadiusMaxM） */
  radiusMaxM: number;
  /** 俯瞰權重 0..1（終點拉遠看全程） */
  overview: number;
}

export interface Map3dViewRegion {
  /** 載入與淡出的圓心（世界 X、Z） */
  centerX: number;
  centerZ: number;
  /** 載入半徑 */
  radius: number;
  /** 圓心相對視線目標往前移了多少公尺 */
  shiftM: number;
  fogNear: number;
  fogFar: number;
  fadeNear: number;
  fadeFar: number;
  /** 從鏡頭看，載入圓前緣的距離（公尺）；除錯與測試用 */
  frontEdgeFromCameraM: number;
}

/** 載入半徑：鏡高 × 2.3 + 480，夾在 760 與上限之間（與 T-20261201-02 之前相同） */
export function map3dLoadRadius(aboveGroundM: number, radiusMaxM: number): number {
  return clamp(aboveGroundM * 2.3 + 480, 760, radiusMaxM);
}

const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 圓心往前移時，鏡頭後方至少保留的餘裕（公尺） */
export const REGION_BEHIND_MARGIN_M = 150;
/** 圓心最多往前移半徑的幾倍 */
export const REGION_MAX_SHIFT_RATIO = 0.6;
/** 霧近端不早於鏡頭到車手距離的幾倍 */
export const REGION_FOG_NEAR_SUBJECT_RATIO = 1.4;

export function planMap3dViewRegion(input: Map3dViewRegionInput): Map3dViewRegion {
  const h = input.aboveGroundM;
  const radius = map3dLoadRadius(h, input.radiusMaxM);
  const ov = clamp(input.overview, 0, 1);
  const fadeScale = 1 - 0.95 * ov;
  const hx = Math.sin(input.yaw);
  const hz = Math.cos(input.yaw);
  // 鏡頭到視線目標的水平距離
  const bbT = Math.hypot(input.camTarget[0] - input.camPos[0], input.camTarget[2] - input.camPos[2]);
  // 平的鏡頭才往前移：俯角 ≤ 52° 全額，72° 起不移
  const flat = (1 - smooth(52, 72, input.pitchDeg)) * (1 - ov);
  const shiftM = flat * clamp(radius - bbT - REGION_BEHIND_MARGIN_M, 0, REGION_MAX_SHIFT_RATIO * radius);
  const centerX = input.camTarget[0] + hx * shiftM;
  const centerZ = input.camTarget[2] + hz * shiftM;

  // 舊公式（俯角陡、終點拉遠看全程時維持）
  const oldNear = Math.max(radius * 0.5, h * 1.3);
  const oldFar = Math.max(radius * 0.98, h * 2.6);
  const frontEdge = bbT + shiftM + radius;
  const subjectDist = Math.hypot(input.subjectPos[0] - input.camPos[0], input.subjectPos[1] - input.camPos[1], input.subjectPos[2] - input.camPos[2]);
  const newFar = Math.max(oldFar, frontEdge * 0.98);
  const newNear = Math.max(oldNear, subjectDist * REGION_FOG_NEAR_SUBJECT_RATIO, newFar * 0.45);
  const fogFar = oldFar + (newFar - oldFar) * flat;
  const fogNear = oldNear + (Math.min(newNear, fogFar * 0.8) - oldNear) * flat;
  return {
    centerX,
    centerZ,
    radius,
    shiftM,
    fogNear,
    fogFar,
    fadeNear: radius * 0.72 * fadeScale,
    fadeFar: radius * 0.96 * fadeScale,
    frontEdgeFromCameraM: frontEdge,
  };
}
