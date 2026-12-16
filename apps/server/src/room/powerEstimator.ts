/**
 * 即時房間的車手功率估算器（因果濾波，不偷看未來資料）：
 * 1. 路線坡度改以 ±150 m（全長 300 m）的海拔視窗計算，跨過 BRouter 90 m SRTM 網格的階梯假坡。
 * 2. 裝置有回報海拔時，追蹤垂直步進殘差估計雜訊程度，計算過去 60 m 的裝置因果坡度，並與路線坡度依反變異數加權融合；
 *    純氣壓／融合高度（如 iPhone、Karoo）會主導坡度以消除 DEM 假山丘，高雜訊純 GPS 高度則自動退回依賴路線剖面。
 * 3. 過濾定點 GPS 都卜勒速度漂移、對速度做輕量因果平滑（τ = 3.5 s），並加入阻尼加減速功率項以反映動能變化。
 * 4. 修正有填身高時的公路車握變把（hoods）風阻係數（avatars.ts 的 estimateCdA 乘了 0.88 計時姿勢係數）。
 */
import {
  DEFAULT_BIKE_KG,
  estimateCdA,
  pointAtDistance,
  resolvePower,
  type ResolvedPower,
  type RoutePoint,
} from '@cgel/shared';

const GRAVITY = 9.80665;
const SQRT2 = Math.SQRT2;

/** BRouter .rd5 使用 90 m SRTM 網格；前後各 150 m（共 300 m，跨 >3 格）可消除單格邊界的 10–14% 假陡坡 */
export const ROUTE_GRADE_HALF_WINDOW_M = 150;
/** 裝置海拔因果坡度的目標回看騎乘距離（公尺）與最短有效距離 */
export const DEVICE_GRADE_WINDOW_M = 60;
const DEVICE_GRADE_MIN_SPAN_M = 25;
const DEVICE_GRADE_MAX_AGE_MS = 35_000;
const MAX_ELE_HISTORY = 40;
/** 公路柏油路面合理坡度上限（%） */
const MAX_ROAD_GRADE_PCT = 22;
/** 離路線時，裝置垂直步進雜訊（m）不高於此門檻才採用裝置坡度估算 */
const MAX_OFFROUTE_ELE_NOISE_M = 2.0;

/** estimateCdA 在有身高時乘了 0.88（空力／下把位）；一般外騎握變把（Cd ≈ 1.0）還原此係數，與預設 0.32 一致 */
const AERO_TUCK_FACTOR = 0.88;

/** 速度因果指數平滑時間常數（秒）與重置間隔上限（毫秒） */
const SPEED_EMA_TAU_S = 3.5;
const MAX_CONTINUOUS_GAP_MS = 15_000;
const STOPPED_SPEED_MPS = 1.25;
/** 前後兩點實際位移 < 3 m 且回報速度低於此值（9 km/h）視為定點 GPS 漂移 */
const STATIONARY_DRIFT_MAX_MPS = 2.5;

/** 阻尼加減速係數與加速度夾限（m/s²），抑制 5 秒採樣的 GPS 速度微分放大雜訊 */
const ACCEL_WEIGHT = 0.65;
const ACCEL_CLAMP_MPS2 = 0.5;
const MAX_EFFECTIVE_SIN_THETA = 0.38;

/** 150 m 半視窗 SRTM 路線坡度對實測氣壓坡度的經驗均方根誤差（%） */
const ROUTE_GRADE_SIGMA_PCT = 1.6;

export interface EleSample {
  ts: number;
  riddenM: number;
  eleM: number;
}

export interface RiderPowerState {
  lastTs: number | null;
  lastRiddenM: number;
  prevRawEleM: number | null;
  smoothEleM: number | null;
  eleStepNoiseM: number;
  smoothSpeedMps: number | null;
  lastDeviceGradePct: number;
  eleHistory: EleSample[];
}

export function createPowerState(): RiderPowerState {
  return {
    lastTs: null,
    lastRiddenM: 0,
    prevRawEleM: null,
    smoothEleM: null,
    eleStepNoiseM: 0.5,
    smoothSpeedMps: null,
    lastDeviceGradePct: 0,
    eleHistory: [],
  };
}

/** 公路車一般握把姿勢的 CdA（m²） */
export function roadHoodsCdA(heightCm: number | null, weightKg: number): number {
  const base = estimateCdA(heightCm, weightKg);
  if (heightCm == null) return base;
  return Math.round((base / AERO_TUCK_FACTOR) * 1000) / 1000;
}

/**
 * 以 [distM - halfWindowM, distM + halfWindowM] 兩端內插海拔計算平滑路線坡度（%）。
 * 路線沒有海拔資料時回傳 null（不拿 0% 假坡度估算功率）。
 */
export function routeGradeAtDistance(
  points: readonly RoutePoint[],
  distM: number,
  halfWindowM = ROUTE_GRADE_HALF_WINDOW_M,
): number | null {
  if (points.length < 2) return null;
  const total = points[points.length - 1]!.distM;
  const d0 = Math.max(0, distM - halfWindowM);
  const d1 = Math.min(total, distM + halfWindowM);
  const span = d1 - d0;
  if (span < 1) return null;
  const p0 = pointAtDistance(points, d0);
  const p1 = pointAtDistance(points, d1);
  if (!p0 || !p1 || p0.eleM === null || p1.eleM === null) return null;
  const grade = ((p1.eleM - p0.eleM) / span) * 100;
  return Math.max(-MAX_ROAD_GRADE_PCT, Math.min(MAX_ROAD_GRADE_PCT, grade));
}

export interface StepRiderPowerInput {
  prevState?: RiderPowerState;
  ts: number;
  /** 裝置回報或前後點推算出的速度（已過濾 > MAX_PLAUSIBLE_SPEED_MPS 為 null） */
  speedMps: number | null;
  /** 與上一筆定位的實際球面距離（公尺），用來判斷定點漂移 */
  movedM: number;
  /** 累計騎乘距離（公尺） */
  riddenM: number;
  /** 是否發生超速跳點（跳點時重置海拔與速度濾波器） */
  gpsJumped: boolean;
  /** 裝置本身回報的海拔（公尺）；不傳入路線補上的海拔以免自我印證 */
  deviceEleM: number | null;
  routePoints: readonly RoutePoint[] | null;
  routeDistM: number | null;
  measuredW: number | null;
  riderKg: number;
  bikeKg?: number;
  cdaM2: number;
}

export function stepRiderPower(input: StepRiderPowerInput): {
  power: ResolvedPower;
  state: RiderPowerState;
  gradePct: number | null;
} {
  const prev = input.prevState ?? createPowerState();
  const dtMs = prev.lastTs !== null ? input.ts - prev.lastTs : 0;
  const dtS = dtMs / 1000;
  const dRiddenM = prev.lastTs !== null ? Math.max(0, input.riddenM - prev.lastRiddenM) : 0;
  const bikeKg = input.bikeKg ?? DEFAULT_BIKE_KG;

  let prevRawEleM = prev.prevRawEleM;
  let smoothEleM = prev.smoothEleM;
  let eleStepNoiseM = prev.eleStepNoiseM;
  let eleHistory = prev.eleHistory;

  if (input.gpsJumped || dtMs > DEVICE_GRADE_MAX_AGE_MS || dtMs < 0) {
    prevRawEleM = null;
    smoothEleM = null;
    eleHistory = [];
  }

  // 1. 速度：定點漂移歸零 + 因果指數平滑
  let rawV = input.speedMps;
  if (
    rawV !== null &&
    prev.lastTs !== null &&
    !input.gpsJumped &&
    dtMs >= 2000 &&
    dtMs <= MAX_CONTINUOUS_GAP_MS &&
    input.movedM < 3 &&
    rawV < STATIONARY_DRIFT_MAX_MPS
  ) {
    rawV = 0;
  }

  const prevSmoothV = input.gpsJumped ? null : prev.smoothSpeedMps;
  let smoothSpeedMps: number | null;
  if (rawV === null) {
    smoothSpeedMps = null;
  } else if (rawV < STOPPED_SPEED_MPS) {
    smoothSpeedMps = 0;
  } else if (prevSmoothV === null || dtMs <= 0 || dtMs > MAX_CONTINUOUS_GAP_MS) {
    smoothSpeedMps = rawV;
  } else {
    const alpha = 1 - Math.exp(-dtS / SPEED_EMA_TAU_S);
    smoothSpeedMps = prevSmoothV + alpha * (rawV - prevSmoothV);
  }

  // 2. 裝置海拔平滑、垂直雜訊估計與 60 m 因果坡度
  let deviceGradePct: number | null = null;
  const reportEle = input.deviceEleM;
  if (reportEle !== null && Number.isFinite(reportEle)) {
    if (prevRawEleM !== null && smoothEleM !== null && dtMs > 0 && dtMs <= DEVICE_GRADE_MAX_AGE_MS) {
      const rawDelta = reportEle - prevRawEleM;
      const expectedDelta = (prev.lastDeviceGradePct / 100) * dRiddenM;
      const stepInnov = Math.abs(rawDelta - expectedDelta);
      eleStepNoiseM = 0.85 * eleStepNoiseM + 0.15 * Math.min(20, stepInnov);

      const maxPlausibleDelta = dRiddenM * (MAX_ROAD_GRADE_PCT / 100) + 1.5;
      const clampedDelta = Math.max(-maxPlausibleDelta, Math.min(maxPlausibleDelta, reportEle - smoothEleM));
      const eleAlpha = eleStepNoiseM > MAX_OFFROUTE_ELE_NOISE_M ? 0.25 : 0.65;
      smoothEleM = smoothEleM + eleAlpha * clampedDelta;
    } else {
      smoothEleM = reportEle;
    }
    prevRawEleM = reportEle;

    eleHistory = [...eleHistory, { ts: input.ts, riddenM: input.riddenM, eleM: smoothEleM }];
    if (eleHistory.length > MAX_ELE_HISTORY) {
      eleHistory = eleHistory.slice(eleHistory.length - MAX_ELE_HISTORY);
    }

    let ref: { sample: EleSample; spanM: number } | null = null;
    for (let i = eleHistory.length - 2; i >= 0; i--) {
      const h = eleHistory[i]!;
      if (input.ts - h.ts > DEVICE_GRADE_MAX_AGE_MS) break;
      const spanM = input.riddenM - h.riddenM;
      ref = { sample: h, spanM };
      if (spanM >= DEVICE_GRADE_WINDOW_M) break;
    }
    if (ref && ref.spanM >= DEVICE_GRADE_MIN_SPAN_M) {
      const rawGrade = ((smoothEleM - ref.sample.eleM) / ref.spanM) * 100;
      deviceGradePct = Math.max(-MAX_ROAD_GRADE_PCT, Math.min(MAX_ROAD_GRADE_PCT, rawGrade));
    }
  } else {
    prevRawEleM = null;
  }

  // 3. 路線平滑坡度與反變異數融合
  const routeGradePct =
    input.routePoints && input.routeDistM !== null
      ? routeGradeAtDistance(input.routePoints, input.routeDistM, ROUTE_GRADE_HALF_WINDOW_M)
      : null;

  let gradePct: number | null = null;
  if (deviceGradePct !== null && routeGradePct !== null) {
    const sigmaDevPct = ((SQRT2 * eleStepNoiseM) / DEVICE_GRADE_WINDOW_M) * 100;
    const wDev = Math.max(
      0.02,
      Math.min(0.85, ROUTE_GRADE_SIGMA_PCT ** 2 / (sigmaDevPct ** 2 + ROUTE_GRADE_SIGMA_PCT ** 2)),
    );
    gradePct = wDev * deviceGradePct + (1 - wDev) * routeGradePct;
  } else if (routeGradePct !== null) {
    gradePct = routeGradePct;
  } else if (deviceGradePct !== null && eleStepNoiseM <= MAX_OFFROUTE_ELE_NOISE_M) {
    gradePct = deviceGradePct;
  }

  const lastDeviceGradePct = deviceGradePct ?? (input.gpsJumped ? 0 : prev.lastDeviceGradePct);

  // 4. 將阻尼加速度（m·a·v）轉為等效坡度後交由共用 resolvePower 計算
  let effectiveGradePct = gradePct;
  if (
    input.measuredW == null &&
    gradePct !== null &&
    smoothSpeedMps !== null &&
    smoothSpeedMps >= STOPPED_SPEED_MPS &&
    prevSmoothV !== null &&
    dtMs >= 1000 &&
    dtMs <= MAX_CONTINUOUS_GAP_MS
  ) {
    const rawAccel = (smoothSpeedMps - prevSmoothV) / dtS;
    const accel = Math.max(-ACCEL_CLAMP_MPS2, Math.min(ACCEL_CLAMP_MPS2, rawAccel));
    const theta = Math.atan(gradePct / 100);
    const sinEff = Math.max(
      -MAX_EFFECTIVE_SIN_THETA,
      Math.min(MAX_EFFECTIVE_SIN_THETA, Math.sin(theta) + (ACCEL_WEIGHT * accel) / GRAVITY),
    );
    effectiveGradePct = Math.tan(Math.asin(sinEff)) * 100;
  }

  // 停車時各項阻力功率都乘以零速，不依賴坡度。坡度資料斷續也維持 0 W（估）。
  // 速度未知不等於停車，功率計實測仍優先。
  const power = smoothSpeedMps === 0 && input.measuredW == null
    ? { powerW: 0, powerEstimated: true, wPerKg: 0 }
    : resolvePower({
        measuredW: input.measuredW,
        speedMps: smoothSpeedMps,
        gradePct: effectiveGradePct,
        riderKg: input.riderKg,
        bikeKg,
        cdaM2: input.cdaM2,
      });

  return {
    power,
    gradePct,
    state: {
      lastTs: input.ts,
      lastRiddenM: input.riddenM,
      prevRawEleM,
      smoothEleM,
      eleStepNoiseM,
      smoothSpeedMps,
      lastDeviceGradePct,
      eleHistory,
    },
  };
}
