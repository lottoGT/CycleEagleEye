/**
 * 鏡頭導演純函式模組（T-20261125-09）：
 * 1. `isRiderAnomalous`：偵測落後主集團過多且時速異常（疑似搭車）的車手，從異常起點永久排除於鏡頭外；
 * 2. `groupRidersByDistance`：依路線里程分群（<= 40 m 算同一群），以群中心為目標並依群大小調整距離；
 * 3. `computeDirectorCameraTrack`：以 80–150 m 前方平均方向＋時間平滑＋每秒最大轉角限制＋彎道自動拉高拉遠，
 *    徹底消除雲霄飛車甩動感。
 */
import {
  computeRiderPoses,
  FULL_PROTOTYPE_DURATION_S,
  FULL_PROTOTYPE_FPS,
  sampleRouteAtDistance,
  sampleTerrainHeight,
  SIM_TIME_SCALE,
  type RiderPose,
} from './routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid } from './types.js';

// ───────────────────────── 門檻常數（規格要求常數化） ─────────────────────────

/** 落後主集團超過此距離（公尺）才列入疑似搭車判定 */
export const ANOMALY_BEHIND_MAIN_GROUP_M = 2000;
/** 爬坡段速度門檻（km/h）：高於此值視為不合理 */
export const ANOMALY_UPHILL_SPEED_KMH = 35;
/** 判定為「爬坡段」的最小坡度（%） */
export const ANOMALY_UPHILL_MIN_GRADE_PCT = 3.0;
/** 任何路段持續超速門檻（km/h） */
export const ANOMALY_SUSTAINED_SPEED_KMH = 60;
/** 持續超速最短時間（真實秒數，1 分鐘） */
export const ANOMALY_SUSTAINED_DURATION_S = 60;

/** 里程相差在此範圍內（公尺）視為同一集團（規格 30–50 m） */
export const GROUP_CLUSTER_GAP_M = 40;

/** 鏡頭朝向參考的前方路線平均視窗（公尺，規格 80–150 m） */
export const CAMERA_LOOKAHEAD_MIN_M = 80;
export const CAMERA_LOOKAHEAD_MAX_M = 150;

/** 鏡頭每秒最大偏航轉角上限（度／秒 與 弧度／秒） */
export const CAMERA_MAX_YAW_RATE_DEG_PER_SEC = 18;
export const CAMERA_MAX_YAW_RATE_RAD_PER_SEC = (CAMERA_MAX_YAW_RATE_DEG_PER_SEC * Math.PI) / 180;

/** 時間平滑係數（秒）：較大值代表更沉穩、抗抖動 */
const YAW_SMOOTH_TAU_S = 0.9;
const POS_SMOOTH_TAU_S = 0.36;
const TARGET_SMOOTH_TAU_S = 0.16;
const CURVATURE_SMOOTH_TAU_S = 0.75;

// ───────────────────────── 異常偵測（疑似搭車） ─────────────────────────

export interface RiderAnomalySample {
  /** 真實經過時間（秒） */
  timeSec: number;
  /** 落後主集團的距離（公尺，正值代表落後） */
  behindMainGroupM: number;
  /** 當時速度（km/h） */
  speedKmh: number;
  /** 當時路段坡度（%，正值代表上坡） */
  gradePct: number;
}

export type AnomalyReason = 'uphill-overspeed' | 'sustained-overspeed' | null;

export interface AnomalyEvaluation {
  anomalous: boolean;
  /** 開始判定異常的時刻（真實秒數）；若未異常為 null */
  anomalousSinceSec: number | null;
  reason: AnomalyReason;
}

/**
 * 判斷車手在 `atTimeSec` 是否已進入異常狀態（疑似改搭車）。
 * 純函式：依時間順序掃描歷史取樣至 `atTimeSec`，一旦滿足：
 *   落後主集團 > ANOMALY_BEHIND_MAIN_GROUP_M (2000 m)
 *   且 (爬坡 >= 3% 且時速 > 35 km/h  或  連續 >= 60 s 時速 > 60 km/h)
 * 即從該時刻起永久標記為異常（之後即使減速或追上，鏡頭與特寫仍不再選他）。
 */
export function isRiderAnomalous(
  history: readonly RiderAnomalySample[],
  atTimeSec: number,
): AnomalyEvaluation {
  if (history.length === 0) {
    return { anomalous: false, anomalousSinceSec: null, reason: null };
  }

  let highSpeedStartSec: number | null = null;

  for (let i = 0; i < history.length; i++) {
    const s = history[i]!;
    if (s.timeSec > atTimeSec + 1e-6) break;

    if (s.speedKmh > ANOMALY_SUSTAINED_SPEED_KMH) {
      if (highSpeedStartSec === null) highSpeedStartSec = s.timeSec;
    } else {
      highSpeedStartSec = null;
    }

    const farBehind = s.behindMainGroupM > ANOMALY_BEHIND_MAIN_GROUP_M;
    if (!farBehind) continue;

    const uphillOverspeed =
      s.gradePct >= ANOMALY_UPHILL_MIN_GRADE_PCT && s.speedKmh > ANOMALY_UPHILL_SPEED_KMH;
    if (uphillOverspeed) {
      return {
        anomalous: true,
        anomalousSinceSec: s.timeSec,
        reason: 'uphill-overspeed',
      };
    }

    const sustainedDuration = highSpeedStartSec !== null ? s.timeSec - highSpeedStartSec : 0;
    if (sustainedDuration >= ANOMALY_SUSTAINED_DURATION_S && s.speedKmh > ANOMALY_SUSTAINED_SPEED_KMH) {
      return {
        anomalous: true,
        anomalousSinceSec: s.timeSec,
        reason: 'sustained-overspeed',
      };
    }
  }

  return { anomalous: false, anomalousSinceSec: null, reason: null };
}

// ───────────────────────── 車友分群 ─────────────────────────

export interface GroupableRider {
  id: string;
  distanceM: number;
  worldX?: number;
  worldY?: number;
  worldZ?: number;
}

export interface RiderGroup<T extends GroupableRider = GroupableRider> {
  groupIndex: number;
  riders: T[];
  /** 群內最小與最大里程（公尺） */
  minDistM: number;
  maxDistM: number;
  /** 群中心里程（公尺） */
  centerDistM: number;
  /** 群縱向跨距（公尺） */
  spanM: number;
  /** 3D 世界中心與水平包圍半徑（若提供世界座標） */
  centerWorld: [number, number, number];
  boundingRadiusM: number;
  isMainGroup: boolean;
}

/**
 * 依里程將車友分群：相鄰車友里程差 <= clusterGapM（預設 40 m）歸為同一群。
 * 若提供 `leaderRiderId` 且該領騎人位於某群中，則以領騎人所在群為主集團；
 * 否則（未指定或領騎人目前不在活躍清單中）主集團定義為人數最多的一群（同人數時取最前方的一群）。
 */
export function groupRidersByDistance<T extends GroupableRider>(
  riders: readonly T[],
  clusterGapM = GROUP_CLUSTER_GAP_M,
  leaderRiderId?: string | null,
): RiderGroup<T>[] {
  if (riders.length === 0) return [];

  // 依里程由大到小（前到後）排序，不改動原陣列
  const sorted = [...riders].sort((a, b) => b.distanceM - a.distanceM);
  const clusters: T[][] = [[sorted[0]!]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    if (prev.distanceM - curr.distanceM <= clusterGapM) {
      clusters[clusters.length - 1]!.push(curr);
    } else {
      clusters.push([curr]);
    }
  }

  // 找出主集團：預設人數最多，平手取最前（centerDistM 最大）；若有活躍領騎人則優先取領騎人所在群
  let mainIdx = 0;
  let leaderClusterIdx = -1;
  let bestSize = -1;
  let bestCenter = -Infinity;

  const groups: RiderGroup<T>[] = clusters.map((members, idx) => {
    let minD = Infinity;
    let maxD = -Infinity;
    let sumD = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const m of members) {
      if (leaderRiderId && m.id === leaderRiderId) {
        leaderClusterIdx = idx;
      }
      if (m.distanceM < minD) minD = m.distanceM;
      if (m.distanceM > maxD) maxD = m.distanceM;
      sumD += m.distanceM;
      cx += m.worldX ?? 0;
      cy += m.worldY ?? 0;
      cz += m.worldZ ?? 0;
    }
    const n = members.length;
    const centerDistM = sumD / n;
    cx /= n;
    cy /= n;
    cz /= n;

    let maxR = 0;
    for (const m of members) {
      const r = Math.hypot((m.worldX ?? 0) - cx, (m.worldZ ?? 0) - cz);
      if (r > maxR) maxR = r;
    }

    if (n > bestSize || (n === bestSize && centerDistM > bestCenter)) {
      bestSize = n;
      bestCenter = centerDistM;
      mainIdx = idx;
    }

    return {
      groupIndex: idx,
      riders: members,
      minDistM: minD,
      maxDistM: maxD,
      centerDistM,
      spanM: maxD - minD,
      centerWorld: [cx, cy, cz],
      boundingRadiusM: Math.max(maxR, (maxD - minD) * 0.5),
      isMainGroup: false,
    };
  });

  const chosenMainIdx = leaderClusterIdx >= 0 ? leaderClusterIdx : mainIdx;
  if (groups[chosenMainIdx]) {
    groups[chosenMainIdx]!.isMainGroup = true;
  }
  return groups;
}

// ───────────────────────── 前方路線平均方向與曲率估算 ─────────────────────────

export function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export interface RouteLookaheadInfo {
  /** 單位水平平均方向 */
  dirX: number;
  dirZ: number;
  /** 對應偏航角 atan2(dirX, dirZ) */
  yaw: number;
  /** 彎道強度 [0, 1]（0 = 直路，1 = 明顯大彎或髮夾彎） */
  curvature: number;
}

/**
 * 計算前方 [minAheadM, maxAheadM]（預設 80–150 m）路段的平均前進方向與彎道曲率。
 * 以長距離平均方向取代瞬時切線，讓鏡頭在急彎前就柔和轉向，完全不會甩來甩去。
 */
export function computeRouteLookaheadDirection(
  route: readonly ToonRoutePoint[],
  distM: number,
  minAheadM = CAMERA_LOOKAHEAD_MIN_M,
  maxAheadM = CAMERA_LOOKAHEAD_MAX_M,
): RouteLookaheadInfo {
  const routeLen = route[route.length - 1]!.segmentDistM;
  const origin = sampleRouteAtDistance(route, Math.max(0, Math.min(routeLen, distM)), 12);

  // 取多個前方遠點（80 m ~ 150 m）計算加權平均弦向量
  const sampleCount = 5;
  let sumX = 0;
  let sumZ = 0;
  for (let i = 0; i < sampleCount; i++) {
    const frac = i / (sampleCount - 1);
    const aheadDist = Math.min(routeLen, distM + minAheadM + (maxAheadM - minAheadM) * frac);
    const pt = sampleRouteAtDistance(route, aheadDist, 14);
    const dx = pt.x - origin.x;
    const dz = pt.z - origin.z;
    const len = Math.hypot(dx, dz);
    if (len > 1e-3) {
      sumX += dx / len;
      sumZ += dz / len;
    }
  }

  const avgLen = Math.hypot(sumX, sumZ);
  const dirX = avgLen > 1e-4 ? sumX / avgLen : origin.tx;
  const dirZ = avgLen > 1e-4 ? sumZ / avgLen : origin.tz;
  const yaw = Math.atan2(dirX, dirZ);

  // 計算當前位置周圍（-20 m 到 +100 m）的累計轉向角，轉成 [0, 1] 彎道強度
  let totalTurnRad = 0;
  let prevYaw: number | null = null;
  const stepM = 20;
  for (let offset = -20; offset <= 100; offset += stepM) {
    const d = Math.max(0, Math.min(routeLen, distM + offset));
    const s = sampleRouteAtDistance(route, d, 18);
    const hYaw = Math.atan2(s.tx, s.tz);
    if (prevYaw !== null) {
      totalTurnRad += Math.abs(wrapAngleRad(hYaw - prevYaw));
    }
    prevYaw = hYaw;
  }
  // 累計轉角 2.6 rad (~150°) 以上視為滿彎道強度 1.0
  const curvature = Math.max(0, Math.min(1, totalTurnRad / 2.6));

  return { dirX, dirZ, yaw, curvature };
}

// ───────────────────────── 完整平穩鏡頭導演軌跡（純函式） ─────────────────────────

export interface DirectorRiderStatus {
  id: string;
  anomalous: boolean;
  anomalousSinceSec: number | null;
}

export interface DirectorCameraFrame {
  frame: number;
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
  /** 經過平滑與轉速限制後的鏡頭水平朝向角（弧度） */
  yaw: number;
  /** 彎道平滑強度 [0, 1] */
  curvature: number;
  /** 結尾漸進全景程度 [0, 1] */
  revealProgress: number;
  /** 目前鎖定拍攝的集團車手 id */
  activeGroupIds: string[];
  /** 已被異常規則排除於鏡頭外的車手 id */
  excludedRiderIds: string[];
  /** 所有車手的異常狀態 */
  riderStatuses: DirectorRiderStatus[];
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

function expAlpha(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / Math.max(1e-4, tau));
}

/**
 * 確定性地推演整段影片（0..totalFrames-1）的平穩鏡頭軌跡。
 * 純函式：無外部狀態、無 Math.random、逐格嚴格遵守每秒最大轉角限制。
 */
export function computeDirectorCameraTrack(
  totalFrames: number,
  route: readonly ToonRoutePoint[],
  terrain?: ToonTerrainGrid,
  fps = FULL_PROTOTYPE_FPS,
  fullDurationSec = FULL_PROTOTYPE_DURATION_S,
): DirectorCameraFrame[] {
  const fullFrames = Math.round(fps * fullDurationSec);
  const count = Math.max(1, totalFrames);
  const dt = 1 / fps;
  const maxStepYaw = CAMERA_MAX_YAW_RATE_RAD_PER_SEC * dt;
  const routeLen = route[route.length - 1]!.segmentDistM;

  // 先建立每位車手的時間歷程（供 isRiderAnomalous 嚴格依真實時間判定）
  const allPosesByFrame: RiderPose[][] = [];
  const histories = new Map<string, RiderAnomalySample[]>();

  for (let f = 0; f < count; f++) {
    const poses = computeRiderPoses(f, route, fullFrames, fps);
    allPosesByFrame.push(poses);

    // 以所有正常或前段群組算出主集團中心（使用初步距離分群）
    const rawGroups = groupRidersByDistance(
      poses.map((p) => ({
        id: p.id,
        distanceM: p.routeTotalDistM,
        worldX: p.worldX,
        worldY: p.worldY,
        worldZ: p.worldZ,
      })),
      GROUP_CLUSTER_GAP_M,
    );
    const mainGroupDist = rawGroups.find((g) => g.isMainGroup)?.centerDistM ?? poses[0]!.routeTotalDistM;
    const realTimeSec = (f / fps) * SIM_TIME_SCALE;

    for (const p of poses) {
      let arr = histories.get(p.id);
      if (!arr) {
        arr = [];
        histories.set(p.id, arr);
      }
      // 尚未進入 2 km 路段前（陽明山前段同樣是爬坡），以路段起點坡度下限 5% 作為爬坡參考
      const effectiveGradePct = p.onSegment ? p.sample.gradePct : Math.max(5.5, p.sample.gradePct);
      arr.push({
        timeSec: realTimeSec,
        behindMainGroupM: mainGroupDist - p.routeTotalDistM,
        speedKmh: p.speedKmh,
        gradePct: effectiveGradePct,
      });
    }
  }

  const frames: DirectorCameraFrame[] = [];
  let curYaw = 0;
  let curCurvature = 0;
  let curCamX = 0;
  let curCamY = 0;
  let curCamZ = 0;
  let curTargetX = 0;
  let curTargetY = 0;
  let curTargetZ = 0;

  for (let f = 0; f < count; f++) {
    const poses = allPosesByFrame[f]!;
    const realTimeSec = (f / fps) * SIM_TIME_SCALE;

    // 1. 檢查每位車手是否異常（疑似搭車），異常者從異常時刻起永久排除
    const riderStatuses: DirectorRiderStatus[] = [];
    const excludedRiderIds: string[] = [];
    const eligiblePoses: RiderPose[] = [];

    for (const p of poses) {
      const hist = histories.get(p.id) ?? [];
      const evalRes = isRiderAnomalous(hist, realTimeSec);
      riderStatuses.push({
        id: p.id,
        anomalous: evalRes.anomalous,
        anomalousSinceSec: evalRes.anomalousSinceSec,
      });
      if (evalRes.anomalous) {
        excludedRiderIds.push(p.id);
      } else {
        eligiblePoses.push(p);
      }
    }

    // 2. 對合格車手做集團分群，挑選主集團（3 人成群拍在一起）
    const groups = groupRidersByDistance(
      eligiblePoses.map((p) => ({
        id: p.id,
        distanceM: p.rawSegmentDistM,
        worldX: p.worldX,
        worldY: p.worldY,
        worldZ: p.worldZ,
        pose: p,
      })),
      GROUP_CLUSTER_GAP_M,
    );
    const activeGroup = groups.find((g) => g.isMainGroup) ?? groups[0]!;
    const activeGroupIds = activeGroup.riders.map((r) => r.id);
    const [gx, gy, gz] = activeGroup.centerWorld;
    const groupSpanM = activeGroup.spanM;
    const groupRadiusM = activeGroup.boundingRadiusM;

    // 3. 取前方 80–150 m 的平均方向與彎道曲率
    const clampedGroupDist = Math.max(0, Math.min(routeLen, activeGroup.centerDistM));
    const lookahead = computeRouteLookaheadDirection(
      route,
      clampedGroupDist,
      CAMERA_LOOKAHEAD_MIN_M,
      CAMERA_LOOKAHEAD_MAX_M,
    );

    // 4. 時間平滑＋嚴格限制每秒最大轉角（消除雲霄飛車甩動）
    if (f === 0) {
      curYaw = lookahead.yaw;
      curCurvature = lookahead.curvature;
    } else {
      const yawAlpha = expAlpha(dt, YAW_SMOOTH_TAU_S);
      const rawDelta = wrapAngleRad(lookahead.yaw - curYaw);
      const smoothedStep = rawDelta * yawAlpha;
      const clampedStep = Math.max(-maxStepYaw, Math.min(maxStepYaw, smoothedStep));
      curYaw = wrapAngleRad(curYaw + clampedStep);
      curCurvature += (lookahead.curvature - curCurvature) * expAlpha(dt, CURVATURE_SMOOTH_TAU_S);
    }

    const hx = Math.sin(curYaw);
    const hz = Math.cos(curYaw);
    // 水平右側向量（Forward × Up = (-hz, 0, hx)）
    const rx = -hz;
    const rz = hx;

    // 5. 依「群的橫向投影寬度與半徑」＋「彎道曲率」＋「結尾微拉高」計算理想鏡距與高度
    // 直式 9:16 視野較窄（aspect = 9/16），以群中心為目標，確保過急彎時 3 位車手全數舒服入鏡
    const timeSec = f / fps;
    const reveal = easeInOutCubic((timeSec - (fullDurationSec - 2.5)) / 2.5);

    // 計算群內成員在目前平穩鏡頭右側軸（rx, rz）上的最大橫向展幅，過彎側看時自動留出安全距離
    let maxLateralSpread = 0;
    for (const m of activeGroup.riders) {
      const mx = (m.worldX ?? gx) - gx;
      const mz = (m.worldZ ?? gz) - gz;
      const lat = Math.abs(mx * rx + mz * rz);
      if (lat > maxLateralSpread) maxLateralSpread = lat;
    }

    const fov = 52 + curCurvature * 3.0 + reveal * 2.0;
    const tanHalfX = Math.tan(((fov * Math.PI) / 180) / 2) * (9 / 16);
    // 確保最外側車手落在水平 NDC ~0.50 以內（保留充裕邊界與時間平滑餘裕）
    const minDistForGroup = (maxLateralSpread + 4.0) / Math.max(0.2, tanHalfX * 0.50);
    const groupPullBack = Math.max(0, groupRadiusM - 8) * 1.15 + groupSpanM * 0.2;
    const curvePullBack = curCurvature * 18.0;
    const curveLiftY = curCurvature * 10.5;

    const backDist = Math.max(24.0 + groupPullBack, minDistForGroup) + curvePullBack + reveal * 11.0;
    // 較低貼近草海的視角，讓遠山與大片藍天巨型積雲在直式畫面中自然展開（彎道時自動拉高）
    const camHeight = 4.6 + groupRadiusM * 0.12 + curveLiftY * 0.75 + reveal * 8.5;
    const sideOffset = -2.4 - curCurvature * 2.4 - reveal * 2.6;

    const desiredCamX = gx - hx * backDist + rx * sideOffset;
    const desiredCamZ = gz - hz * backDist + rz * sideOffset;
    let desiredCamY = gy + camHeight;

    if (terrain) {
      const groundY = sampleTerrainHeight(terrain, desiredCamX, desiredCamZ);
      desiredCamY = Math.max(desiredCamY, groundY + 3.4);
    }

    // 視線以群中心為水平目標，垂直略微抬高望向天際線：下 30% 長草與集團、中段遠山、上 45% 藍天與巨型積雲
    const desiredTargetX = gx + hx * 3.0;
    const desiredTargetZ = gz + hz * 3.0;
    const desiredTargetY = gy + 11.4 + curCurvature * 1.4 - reveal * 2.4;

    if (f === 0) {
      curCamX = desiredCamX;
      curCamY = desiredCamY;
      curCamZ = desiredCamZ;
      curTargetX = desiredTargetX;
      curTargetY = desiredTargetY;
      curTargetZ = desiredTargetZ;
    } else {
      const posA = expAlpha(dt, POS_SMOOTH_TAU_S);
      const tgtA = expAlpha(dt, TARGET_SMOOTH_TAU_S);
      curCamX += (desiredCamX - curCamX) * posA;
      curCamY += (desiredCamY - curCamY) * posA;
      curCamZ += (desiredCamZ - curCamZ) * posA;
      curTargetX += (desiredTargetX - curTargetX) * tgtA;
      curTargetY += (desiredTargetY - curTargetY) * tgtA;
      curTargetZ += (desiredTargetZ - curTargetZ) * tgtA;

      if (terrain) {
        const groundY = sampleTerrainHeight(terrain, curCamX, curCamZ);
        if (curCamY < groundY + 3.2) curCamY = groundY + 3.2;
      }
    }

    frames.push({
      frame: f,
      position: [curCamX, curCamY, curCamZ],
      target: [curTargetX, curTargetY, curTargetZ],
      fov,
      yaw: curYaw,
      curvature: curCurvature,
      revealProgress: reveal,
      activeGroupIds,
      excludedRiderIds,
      riderStatuses,
    });
  }

  return frames;
}
