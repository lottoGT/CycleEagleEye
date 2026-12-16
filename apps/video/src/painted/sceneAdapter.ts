/**
 * RecapScene 契約 → 局部 3D 公尺座標與車手即時姿態的純函式適配層（第二版）。
 *
 * 設計重點：
 * 1. 所有座標採 Three.js 右手 Y 軸朝上（+X = 東、+Y = 相對基準海拔、-Z = 北）；
 * 2. 地形支援 `near`、`mid`（optional 中景）與 `far` 三層；`scene.terrain` 為 null 時降級為微起伏草地；
 * 3. 車手位置嚴格沿用與道路網格相同的 Catmull-Rom 採樣，橫向偏移限制在 ±1.35 m 內；
 * 4. 支援 `RecapSceneTrackPoint.powerW`／`powerEstimated`（optional），提供 3 秒平滑即時功率查詢，
 *    無功率或 null 時誠實回傳 null，不造假；
 * 5. 提供坡度進度條所需的真實海拔剖面、第一名領先者狀態與前後約 200 m 坡度計算（無海拔時退化）；
 * 6. 轉換 `scene.features` 中的山峰（`peak`）至局部 3D 座標，供鏡頭偏向與山名大字判斷。
 */
import type {
  RecapScene,
  RecapSceneFeature,
  RecapStreetFurniture,
  RecapTerrainGrid,
  RecapZoneSpan,
} from '@cgel/shared';
import { GROUP_CLUSTER_GAP_M, groupRidersByDistance } from '../toon/cameraDirector.js';
import { sampleRouteAtDistance, sampleTerrainHeight, type RouteSample } from '../toon/routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid } from '../toon/types.js';
import {
  PAINTED_CO_DEPARTURE_TOLERANCE_MS,
  PAINTED_GRADE_HALF_WINDOW_M,
  PAINTED_MAX_RIDER_LATERAL_OFFSET_M,
  PAINTED_POWER_SMOOTH_WINDOW_MS,
  PAINTED_RIDER_FADEIN_ACT_MS,
  PAINTED_RIDER_FADEOUT_MS,
  PAINTED_ROAD_ELEVATION_OFFSET_M,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
  PAINTED_VIDEO_HEADING_SMOOTH_HALF_MS,
  PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS,
} from './constants.js';
import type { PaintedTimeline } from './types.js';

const EARTH_R = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export interface AdaptedRiderTrackPoint {
  t: number;
  x: number;
  z: number;
  distM: number;
  /** 即時功率（瓦），未提供或 null 時為 null */
  powerW: number | null;
  powerEstimated: boolean;
}

export interface AdaptedRiderTrack {
  riderId: string;
  name: string;
  color: string;
  /** 該車手專屬固定車道偏移（公尺，嚴格落在 [-PAINTED_MAX_RIDER_LATERAL_OFFSET_M, +PAINTED_MAX_RIDER_LATERAL_OFFSET_M]） */
  lateralOffsetM: number;
  /** 基礎踩踏踏頻與曲柄初始相位（確定性，依索引決定） */
  baseCadenceRpm: number;
  phaseOffsetRad: number;
  /** 截斷時刻（epoch ms），null 表示完整保留 */
  trackEndsAt: number | null;
  /** 是否晚於開場同批容許視窗才出發（true 時於自身首點前完全隱藏不畫） */
  departedAfterStart?: boolean;
  /** 偵測 trackingPaused／離線中斷的最小時間缺口門檻（毫秒） */
  pauseGapThresholdMs?: number;
  points: readonly AdaptedRiderTrackPoint[];
}

export interface AdaptedPeakFeature {
  name: string;
  lat: number;
  lng: number;
  x: number;
  y: number;
  z: number;
  distM: number;
  sideM: number;
  eleM: number | null;
}

export interface ElevationProfilePoint {
  distM: number;
  eleM: number;
}

export interface AdaptedPaintedScene {
  originLat: number;
  originLng: number;
  originEleM: number;
  metersPerDegLat: number;
  metersPerDegLng: number;
  /** 供 3D 道路、鏡頭與車手共用的局部平滑路線 */
  route: ToonRoutePoint[];
  totalRouteDistM: number;
  totalRouteGainM: number;
  /** 路線是否具備真實海拔資料（至少 2 點 eleM !== null）；false 時坡度條退化為純里程條 */
  hasElevation: boolean;
  /** 僅含真實海拔點的里程–海拔剖面（hasElevation 為 false 時為空陣列） */
  elevationProfile: readonly ElevationProfilePoint[];
  minElevationM: number | null;
  maxElevationM: number | null;
  /** 局部近景地形（真實 near 或 null 降級微起伏平地） */
  nearTerrain: ToonTerrainGrid;
  /** 中景山巒地形（真實 mid；舊場景或 terrain 為 null 時為 null） */
  midTerrain: ToonTerrainGrid | null;
  /** 遠景山巒地形（真實 far；terrain 為 null 時為 null） */
  farTerrain: ToonTerrainGrid | null;
  /** 是否為 terrain=null 時的平地微起伏降級模式 */
  isFallbackTerrain: boolean;
  /** 活動軌跡時間窗（epoch ms） */
  activityStartMs: number;
  activityEndMs: number;
  /** 可選領騎人 ID（由活動設定傳入，不修改 RecapScene 契約） */
  leaderRiderId: string | null;
  riders: AdaptedRiderTrack[];
  /** 終點位置（路線終點；無路線時取最後抵達者位置） */
  finishPoint: { x: number; y: number; z: number; distM: number };
  /** 契約可選欄位（舊場景沒有時為空陣列） */
  features: readonly RecapSceneFeature[];
  streetFurniture: readonly RecapStreetFurniture[];
  zones: readonly RecapZoneSpan[];
  /** 具名稱的山峰清單（轉為局部 3D 座標，供鏡頭微偏與山名大字） */
  peaks: readonly AdaptedPeakFeature[];
}

export interface PaintedRiderState {
  id: string;
  name: string;
  color: string;
  /** 是否仍在畫面與追蹤有效期間（截斷後為 false） */
  active: boolean;
  /** 視覺不透明度 [0, 1]（截斷前 1 秒柔和淡出，片頭出現時柔和淡入） */
  opacity: number;
  distM: number;
  totalGainM: number;
  eleM: number;
  speedKmh: number;
  /** 經短暫平滑（預設 3 秒）的即時功率（瓦）；無資料或隱私隱藏時為 null */
  powerW: number | null;
  powerEstimated: boolean;
  lateralOffsetM: number;
  cadenceRpm: number;
  phaseOffsetRad: number;
  sample: RouteSample;
  worldX: number;
  worldY: number;
  worldZ: number;
}

export interface LeaderProgressSummary {
  leader: PaintedRiderState | null;
  distM: number;
  totalDistM: number;
  /** 0..1 */
  progressRatio: number;
  /** 無海拔時為 null，不造假 */
  gainM: number | null;
  /** 無海拔時為 null，不造假 */
  eleM: number | null;
  /** 第一名所在位置前後約 200 m 計算出的當下坡度（%）；無海拔時為 null */
  gradePct: number | null;
  hasElevation: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function convertContractGridToLocal(
  grid: RecapTerrainGrid,
  originLat: number,
  originLng: number,
  originEleM: number,
  metersPerDegLat: number,
  metersPerDegLng: number,
): ToonTerrainGrid {
  const minX = (grid.west - originLng) * metersPerDegLng;
  const maxX = (grid.east - originLng) * metersPerDegLng;
  // north 在 -Z 方向（較小 Z），south 在 +Z 方向（較大 Z）
  const minZ = -(grid.north - originLat) * metersPerDegLat;
  const maxZ = -(grid.south - originLat) * metersPerDegLat;
  const heights = grid.heights.map((h) => h - originEleM);
  return {
    cols: grid.cols,
    rows: grid.rows,
    minX: Math.min(minX, maxX),
    maxX: Math.max(minX, maxX),
    minZ: Math.min(minZ, maxZ),
    maxZ: Math.max(minZ, maxZ),
    heights,
  };
}

/**
 * 當 `scene.terrain === null` 時，產生「平地加簡單起伏」（±5.5 m 柔和緩波），
 * 不假裝成真實高山地形。
 */
function buildFallbackUndulatingTerrain(routePts: ReadonlyArray<{ x: number; z: number }>): ToonTerrainGrid {
  let minX = -600;
  let maxX = 600;
  let minZ = -600;
  let maxZ = 600;
  for (const p of routePts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const margin = 900;
  minX -= margin;
  maxX += margin;
  minZ -= margin;
  maxZ += margin;

  const cols = 81;
  const rows = 81;
  const heights = new Array<number>(cols * rows);
  for (let r = 0; r < rows; r++) {
    const z = minZ + (r / (rows - 1)) * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const x = minX + (c / (cols - 1)) * (maxX - minX);
      const h =
        Math.sin(x * 0.0042 + 0.5) * Math.cos(z * 0.0038 - 0.3) * 3.8 +
        Math.sin((x + z) * 0.0021) * 1.7;
      heights[r * cols + c] = Math.round(h * 100) / 100;
    }
  }
  return { cols, rows, minX, maxX, minZ, maxZ, heights };
}

/** 決定車手固定車道偏移，嚴格保持在 [-PAINTED_MAX_RIDER_LATERAL_OFFSET_M, +PAINTED_MAX_RIDER_LATERAL_OFFSET_M] */
export function computeBoundedLaneOffset(riderIndex: number, totalRiders: number): number {
  if (totalRiders <= 1) return 0;
  const lanes = [0.25, -1.05, 1.15, -0.45, 0.85, -1.25, 0.55, -0.8];
  const raw = lanes[riderIndex % lanes.length] ?? 0;
  return clamp(raw, -PAINTED_MAX_RIDER_LATERAL_OFFSET_M, PAINTED_MAX_RIDER_LATERAL_OFFSET_M);
}

interface LocalPreTrimPoint {
  t: number;
  x: number;
  z: number;
  rawDistM: number | null;
  powerW: number | null;
  powerEstimated: boolean;
}

/** 找出局部座標序列中「真正開始連續移動」的第一筆索引；若全程僅室內隨機微幅飄移回傳 -1 */
function findLocalMovementStartIndex(pts: readonly LocalPreTrimPoint[]): number {
  const n = pts.length;
  if (n < 2) return -1;

  for (let i = 0; i < n - 1; i++) {
    const start = pts[i]!;
    const next = pts[i + 1]!;
    const stepDtS = (next.t - start.t) / 1000;
    if (stepDtS <= 0) continue;

    const stepDx = next.x - start.x;
    const stepDz = next.z - start.z;
    const stepDistM = Math.hypot(stepDx, stepDz);
    const stepSpeedKph = (stepDistM / stepDtS) * 3.6;
    if (stepSpeedKph < 4.5) continue;
    if (stepDtS <= 60 && stepDistM < 4) continue;

    if (stepDistM >= 45 && stepSpeedKph >= 4.5) {
      return i;
    }

    let pathLenM = 0;
    for (let j = i + 1; j < n; j++) {
      const prev = pts[j - 1]!;
      const cur = pts[j]!;
      pathLenM += Math.hypot(cur.x - prev.x, cur.z - prev.z);
      const spanS = (cur.t - start.t) / 1000;
      const netDx = cur.x - start.x;
      const netDz = cur.z - start.z;
      const netDispM = Math.hypot(netDx, netDz);
      const efficiency = pathLenM > 0 ? netDispM / pathLenM : 1;
      const avgKph = spanS > 0 ? (netDispM / spanS) * 3.6 : 0;
      if (spanS >= 18 && (netDispM < 18 || efficiency < 0.55 || avgKph < 4.5)) {
        break;
      }
      if (netDispM >= 45 && spanS > 0) {
        const dirCos =
          stepDistM > 1e-6 && netDispM > 1e-6
            ? (stepDx * netDx + stepDz * netDz) / (stepDistM * netDispM)
            : 1;
        if (avgKph >= 4.5 && efficiency >= 0.55 && dirCos >= 0.6) {
          return i;
        }
      }
      if (cur.t - start.t > 60_000) break;
    }
  }

  const first = pts[0]!;
  const last = pts[n - 1]!;
  const totalDtS = (last.t - first.t) / 1000;
  const totalNetM = Math.hypot(last.x - first.x, last.z - first.z);
  if (totalDtS > 0 && totalNetM >= 15) {
    let totalPathM = 0;
    for (let i = 1; i < n; i++) {
      totalPathM += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
    }
    const efficiency = totalPathM > 0 ? totalNetM / totalPathM : 1;
    const avgKph = (totalNetM / totalDtS) * 3.6;
    if (efficiency >= 0.78 && avgKph >= 6) return 0;
  }

  return -1;
}

/** 剔除環狀／折返路線進入起點前的尾端誤吸附與出發前靜止飄移樣本 */
function trimLocalPreDeparturePoints(
  pts: readonly LocalPreTrimPoint[],
  hasPlannedRoute: boolean,
  totalRouteDistM: number,
): LocalPreTrimPoint[] {
  if (pts.length === 0) return [];
  let slice = pts;

  if (hasPlannedRoute && totalRouteDistM >= 1000) {
    const minDropM = Math.max(800, totalRouteDistM * 0.15);
    let maxPriorDistM = -Infinity;
    let entryIdx = 0;
    for (let i = 0; i < slice.length; i++) {
      const d = slice[i]!.rawDistM;
      if (d === null) continue;
      if (maxPriorDistM - d >= minDropM && d <= totalRouteDistM * 0.35) {
        let maxForwardAdvanceM = 0;
        for (let j = i + 1; j < slice.length && j <= i + 40; j++) {
          const dj = slice[j]!.rawDistM;
          if (dj !== null && dj - d > maxForwardAdvanceM) maxForwardAdvanceM = dj - d;
        }
        if (maxForwardAdvanceM >= 80 || i === slice.length - 1) {
          entryIdx = i;
          break;
        }
      }
      if (d > maxPriorDistM) maxPriorDistM = d;
    }
    if (entryIdx > 0) slice = slice.slice(entryIdx);

    const firstOnRouteIdx = slice.findIndex((p) => p.rawDistM !== null);
    if (firstOnRouteIdx > 0 && slice[firstOnRouteIdx]!.rawDistM! <= totalRouteDistM * 0.25) {
      slice = slice.slice(firstOnRouteIdx);
    }
  }

  const moveIdx = findLocalMovementStartIndex(slice);
  if (moveIdx < 0) return [];
  return slice.slice(moveIdx);
}

function computePauseGapThresholdMs(pts: readonly AdaptedRiderTrackPoint[]): number {
  if (pts.length < 3) return 300_000;
  const dts: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i]!.t - pts[i - 1]!.t;
    if (dt > 0) dts.push(dt);
  }
  if (dts.length === 0) return 300_000;
  dts.sort((a, b) => a - b);
  const medianStepMs = dts[dts.length >> 1]!;
  return Math.max(180_000, medianStepMs * 6);
}

export interface AdaptRecapSceneOptions {
  leaderRiderId?: string | null;
}

/** 將 RecapScene 轉為確定性 3D 局部場景結構（純函式，無副作用） */
export function adaptRecapScene(
  scene: RecapScene,
  opts?: AdaptRecapSceneOptions,
): AdaptedPaintedScene {
  // 1. 決定參考原點（優先以路線幾何中心，無路線時以所有軌跡點中心）
  const sourceCoords: Array<{ lat: number; lng: number; eleM: number | null }> = [];
  if (scene.route && scene.route.length >= 2) {
    for (const p of scene.route) {
      sourceCoords.push({ lat: p.lat, lng: p.lng, eleM: p.eleM });
    }
  } else {
    for (const tr of scene.tracks) {
      for (const p of tr.points) {
        sourceCoords.push({ lat: p.lat, lng: p.lng, eleM: null });
      }
    }
  }

  let sumLat = 0;
  let sumLng = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;
  let validEleCount = 0;
  for (const c of sourceCoords) {
    sumLat += c.lat;
    sumLng += c.lng;
    if (c.eleM !== null && Number.isFinite(c.eleM)) {
      validEleCount++;
      if (c.eleM < minEle) minEle = c.eleM;
      if (c.eleM > maxEle) maxEle = c.eleM;
    }
  }
  const hasElevation = scene.route !== null && validEleCount >= 2;
  const originLat = sourceCoords.length > 0 ? sumLat / sourceCoords.length : 25.157;
  const originLng = sourceCoords.length > 0 ? sumLng / sourceCoords.length : 121.563;
  const originEleM = Number.isFinite(minEle) ? Math.floor(minEle) : 0;

  const metersPerDegLat = (Math.PI / 180) * EARTH_R;
  const metersPerDegLng = metersPerDegLat * Math.cos(toRad(originLat));
  const toLocalXZ = (lat: number, lng: number) => ({
    x: (lng - originLng) * metersPerDegLng,
    z: -(lat - originLat) * metersPerDegLat,
  });

  // 2. 建立基礎路徑與真實海拔剖面（無路線時取點數最長軌跡拼出平滑路徑）
  let baseRawRoute: Array<{ x: number; z: number; eleM: number; distM: number }> = [];
  const elevationProfile: ElevationProfilePoint[] = [];

  if (scene.route && scene.route.length >= 2) {
    baseRawRoute = scene.route.map((p) => {
      const xz = toLocalXZ(p.lat, p.lng);
      if (p.eleM !== null && Number.isFinite(p.eleM)) {
        elevationProfile.push({ distM: p.distM, eleM: p.eleM });
      }
      return {
        x: xz.x,
        z: xz.z,
        eleM: p.eleM ?? originEleM,
        distM: p.distM,
      };
    });
  } else {
    const longestTrack = [...scene.tracks].sort((a, b) => b.points.length - a.points.length)[0];
    if (longestTrack && longestTrack.points.length >= 2) {
      let accDist = 0;
      let prevXZ: { x: number; z: number } | null = null;
      baseRawRoute = longestTrack.points.map((pt) => {
        const xz = toLocalXZ(pt.lat, pt.lng);
        if (prevXZ) accDist += Math.hypot(xz.x - prevXZ.x, xz.z - prevXZ.z);
        prevXZ = xz;
        return { x: xz.x, z: xz.z, eleM: originEleM, distM: pt.distM ?? accDist };
      });
    } else {
      baseRawRoute = [
        { x: 0, z: 200, eleM: originEleM, distM: 0 },
        { x: 0, z: -200, eleM: originEleM, distM: 400 },
      ];
    }
  }

  // 3. 轉換地形格點（near / optional mid / far，terrain === null 時降級微起伏平地）
  const isFallbackTerrain = scene.terrain === null;
  const nearTerrain: ToonTerrainGrid = scene.terrain
    ? convertContractGridToLocal(
        scene.terrain.near,
        originLat,
        originLng,
        originEleM,
        metersPerDegLat,
        metersPerDegLng,
      )
    : buildFallbackUndulatingTerrain(baseRawRoute);
  const midTerrain: ToonTerrainGrid | null =
    scene.terrain && scene.terrain.mid
      ? convertContractGridToLocal(
          scene.terrain.mid,
          originLat,
          originLng,
          originEleM,
          metersPerDegLat,
          metersPerDegLng,
        )
      : null;
  const farTerrain: ToonTerrainGrid | null = scene.terrain
    ? convertContractGridToLocal(
        scene.terrain.far,
        originLat,
        originLng,
        originEleM,
        metersPerDegLat,
        metersPerDegLng,
      )
    : null;

  // 4. 將路線高度平滑對齊地形，並累計正爬升
  const rawRoadY = baseRawRoute.map((p) => sampleTerrainHeight(nearTerrain, p.x, p.z));
  const smoothRoadY = rawRoadY.map((_, i) => {
    let sum = 0;
    let wSum = 0;
    for (let k = -2; k <= 2; k++) {
      const idx = clamp(i + k, 0, rawRoadY.length - 1);
      const w = 3 - Math.abs(k);
      sum += rawRoadY[idx]! * w;
      wSum += w;
    }
    return sum / wSum;
  });

  let cumGain = 0;
  let refEle = baseRawRoute[0]!.eleM;
  const route: ToonRoutePoint[] = baseRawRoute.map((p, i) => {
    if (hasElevation) {
      const dEle = p.eleM - refEle;
      if (dEle > 1.0) {
        cumGain += dEle;
        refEle = p.eleM;
      } else if (dEle < -1.0) {
        refEle = p.eleM;
      }
    }
    return {
      x: p.x,
      y: smoothRoadY[i]!,
      z: p.z,
      eleM: p.eleM,
      segmentDistM: p.distM,
      totalDistM: p.distM,
      totalGainM: cumGain,
    };
  });

  const totalRouteDistM = route[route.length - 1]!.segmentDistM;
  const totalRouteGainM = route[route.length - 1]!.totalGainM;

  // 5. 決定活動軌跡時間窗與各車手軌跡（先裁剪出發前靜止／環狀尾端誤吸附樣本，保留可選功率欄位）
  const cutMap = new Map<string, number | null>();
  for (const c of scene.cuts) {
    cutMap.set(c.riderId, c.trackEndsAt);
  }
  const trackMap = new Map(scene.tracks.map((tr) => [tr.riderId, tr.points]));
  const hasPlannedRoute = Boolean(scene.route && scene.route.length >= 2);

  const trimmedByRider = scene.riders.map((r) => {
    const rawPts = trackMap.get(r.id) ?? [];
    const trackEndsAt = cutMap.get(r.id) ?? null;
    const filteredPts = trackEndsAt !== null ? rawPts.filter((p) => p.t <= trackEndsAt) : rawPts;
    const localPts: LocalPreTrimPoint[] = filteredPts.map((p) => {
      const xz = toLocalXZ(p.lat, p.lng);
      const validPower =
        typeof p.powerW === 'number' && Number.isFinite(p.powerW) && p.powerW >= 0 ? p.powerW : null;
      return {
        t: p.t,
        x: xz.x,
        z: xz.z,
        rawDistM: p.distM,
        powerW: validPower,
        powerEstimated: Boolean(p.powerEstimated),
      };
    });
    const trimmed = trimLocalPreDeparturePoints(localPts, hasPlannedRoute, totalRouteDistM);
    return { rider: r, trackEndsAt, trimmed };
  });

  let minT = Infinity;
  let maxT = -Infinity;
  for (const item of trimmedByRider) {
    for (const pt of item.trimmed) {
      if (pt.t < minT) minT = pt.t;
      if (pt.t > maxT) maxT = pt.t;
    }
  }
  const activityStartMs = Number.isFinite(minT) ? minT : scene.event.startsAt;
  const activityEndMs =
    Number.isFinite(maxT) && maxT > activityStartMs
      ? maxT
      : Math.max(activityStartMs + 60_000, scene.event.endsAt);

  const riders: AdaptedRiderTrack[] = trimmedByRider.map(({ rider: r, trackEndsAt, trimmed }, idx) => {
    let fallbackDist = 0;
    let prevXZ: { x: number; z: number } | null = null;
    const points: AdaptedRiderTrackPoint[] = trimmed.map((p) => {
      if (prevXZ) fallbackDist += Math.hypot(p.x - prevXZ.x, p.z - prevXZ.z);
      prevXZ = { x: p.x, z: p.z };
      return {
        t: p.t,
        x: p.x,
        z: p.z,
        distM: p.rawDistM ?? fallbackDist,
        powerW: p.powerW,
        powerEstimated: p.powerEstimated,
      };
    });

    const departedAfterStart =
      points.length > 0 && points[0]!.t > activityStartMs + PAINTED_CO_DEPARTURE_TOLERANCE_MS;

    return {
      riderId: r.id,
      name: r.name,
      color: r.color,
      lateralOffsetM: computeBoundedLaneOffset(idx, scene.riders.length),
      baseCadenceRpm: 72 + ((idx * 7) % 14),
      phaseOffsetRad: (idx * 1.37) % (Math.PI * 2),
      trackEndsAt,
      departedAfterStart,
      pauseGapThresholdMs: computePauseGapThresholdMs(points),
      points,
    };
  });

  // 6. 終點位置（有路線則取路線終點，沒有路線時取最後抵達者位置）
  const lastRouteSample = sampleRouteAtDistance(route, totalRouteDistM, PAINTED_ROUTE_TANGENT_WINDOW_M);
  let finishPoint = {
    x: lastRouteSample.x,
    y: lastRouteSample.y + PAINTED_ROAD_ELEVATION_OFFSET_M,
    z: lastRouteSample.z,
    distM: totalRouteDistM,
  };
  if (scene.route === null) {
    let latestT = -Infinity;
    for (const r of riders) {
      const lastPt = r.points[r.points.length - 1];
      if (lastPt && lastPt.t > latestT) {
        latestT = lastPt.t;
        const y = sampleTerrainHeight(nearTerrain, lastPt.x, lastPt.z) + PAINTED_ROAD_ELEVATION_OFFSET_M;
        finishPoint = { x: lastPt.x, y, z: lastPt.z, distM: lastPt.distM };
      }
    }
  }

  // 7. 轉換 features（特別抽出具名稱的 peak 供鏡頭偏向與山名大字使用）
  const features = scene.features ?? [];
  const streetFurniture = scene.streetFurniture ?? [];
  const zones = scene.zones ?? [];
  const peaks: AdaptedPeakFeature[] = [];
  for (const feat of features) {
    if (feat.kind !== 'peak') continue;
    const trimmed = feat.name?.trim();
    if (!trimmed) continue;
    const xz = toLocalXZ(feat.lat, feat.lng);
    let peakY = feat.eleM !== null ? feat.eleM - originEleM : 0;
    if (feat.eleM === null) {
      const refGrid = midTerrain ?? farTerrain ?? nearTerrain;
      peakY = sampleTerrainHeight(refGrid, xz.x, xz.z);
    }
    peaks.push({
      name: trimmed,
      lat: feat.lat,
      lng: feat.lng,
      x: xz.x,
      y: peakY,
      z: xz.z,
      distM: feat.distM,
      sideM: feat.sideM,
      eleM: feat.eleM,
    });
  }

  return {
    originLat,
    originLng,
    originEleM,
    metersPerDegLat,
    metersPerDegLng,
    route,
    totalRouteDistM,
    totalRouteGainM,
    hasElevation,
    elevationProfile: hasElevation ? elevationProfile : [],
    minElevationM: hasElevation ? minEle : null,
    maxElevationM: hasElevation ? maxEle : null,
    nearTerrain,
    midTerrain,
    farTerrain,
    isFallbackTerrain,
    activityStartMs,
    activityEndMs,
    leaderRiderId: opts?.leaderRiderId ?? null,
    riders,
    finishPoint,
    features,
    streetFurniture,
    zones,
    peaks,
  };
}

// ───────────────────────── 真實海拔與坡度計算純函式 ─────────────────────────

/** 依里程內插路線的真實海拔（無海拔時回傳 null，絕不造假） */
export function sampleRouteElevationAtDist(
  adapted: Pick<AdaptedPaintedScene, 'hasElevation' | 'elevationProfile'>,
  distM: number,
): number | null {
  if (!adapted.hasElevation || adapted.elevationProfile.length < 2) return null;
  const prof = adapted.elevationProfile;
  const first = prof[0]!;
  const last = prof[prof.length - 1]!;
  if (distM <= first.distM) return first.eleM;
  if (distM >= last.distM) return last.eleM;

  let lo = 0;
  let hi = prof.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (prof[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = prof[lo]!;
  const b = prof[hi]!;
  const span = b.distM - a.distM;
  if (span <= 1e-6) return a.eleM;
  const t = clamp((distM - a.distM) / span, 0, 1);
  return a.eleM + (b.eleM - a.eleM) * t;
}

/**
 * 計算指定里程處的當下坡度（%）：預設取該位置前後約 200 m（共 ~400 m）的真實海拔差。
 * 若路線無海拔資料，回傳 null（不造假）。
 */
export function computeGradePercentAtDist(
  adapted: Pick<AdaptedPaintedScene, 'hasElevation' | 'elevationProfile' | 'totalRouteDistM'>,
  distM: number,
  halfWindowM = PAINTED_GRADE_HALF_WINDOW_M,
): number | null {
  if (!adapted.hasElevation || adapted.elevationProfile.length < 2 || adapted.totalRouteDistM < 1) {
    return null;
  }
  const clamped = clamp(distM, 0, adapted.totalRouteDistM);
  const d0 = Math.max(0, clamped - halfWindowM);
  const d1 = Math.min(adapted.totalRouteDistM, clamped + halfWindowM);
  const span = d1 - d0;
  if (span < 1) return null;

  const ele0 = sampleRouteElevationAtDist(adapted, d0);
  const ele1 = sampleRouteElevationAtDist(adapted, d1);
  if (ele0 === null || ele1 === null) return null;

  return ((ele1 - ele0) / span) * 100;
}

/**
 * 依領騎人所在集團（若有設定且活躍）或第一名（里程最遠、未截斷的活躍車手）計算坡度進度條的整體進度、累積爬升與當下坡度。
 * 若路線無海拔，gainM、eleM、gradePct 一律為 null。
 */
export function computeLeaderProgress(
  adapted: Pick<AdaptedPaintedScene, 'hasElevation' | 'elevationProfile' | 'totalRouteDistM'> & {
    leaderRiderId?: string | null;
  },
  riders: readonly PaintedRiderState[],
): LeaderProgressSummary {
  const activeRiders = riders.filter((r) => r.active);
  let candidates = activeRiders;
  if (adapted.leaderRiderId && activeRiders.some((r) => r.id === adapted.leaderRiderId)) {
    const groups = groupRidersByDistance(
      activeRiders.map((r) => ({
        id: r.id,
        distanceM: r.distM,
        worldX: r.worldX,
        worldY: r.worldY,
        worldZ: r.worldZ,
        state: r,
      })),
      GROUP_CLUSTER_GAP_M,
      adapted.leaderRiderId,
    );
    const mainGroup = groups.find((g) => g.isMainGroup);
    if (mainGroup && mainGroup.riders.length > 0) {
      candidates = mainGroup.riders.map((m) => m.state);
    }
  }

  let leader: PaintedRiderState | null = null;
  for (const r of candidates) {
    if (!leader || r.distM > leader.distM) {
      leader = r;
    }
  }

  const distM = leader ? clamp(leader.distM, 0, adapted.totalRouteDistM) : 0;
  const progressRatio = adapted.totalRouteDistM > 1e-3 ? clamp(distM / adapted.totalRouteDistM, 0, 1) : 0;

  if (!adapted.hasElevation) {
    return {
      leader,
      distM,
      totalDistM: adapted.totalRouteDistM,
      progressRatio,
      gainM: null,
      eleM: null,
      gradePct: null,
      hasElevation: false,
    };
  }

  return {
    leader,
    distM,
    totalDistM: adapted.totalRouteDistM,
    progressRatio,
    gainM: leader ? Math.max(0, leader.totalGainM) : 0,
    eleM: leader ? sampleRouteElevationAtDist(adapted, distM) : sampleRouteElevationAtDist(adapted, 0),
    gradePct: computeGradePercentAtDist(adapted, distM, PAINTED_GRADE_HALF_WINDOW_M),
    hasElevation: true,
  };
}

// ───────────────────────── 即時功率短暫平滑與標籤格式化 ─────────────────────────

/** 在單一時刻線性內插車手功率（若鄰近點為 null 則回傳 null，絕不造假） */
function sampleInstantPowerAtTime(
  pts: readonly AdaptedRiderTrackPoint[],
  tMs: number,
): { powerW: number | null; estimated: boolean } {
  if (pts.length === 0) return { powerW: null, estimated: false };
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  if (tMs <= first.t) {
    return { powerW: first.powerW, estimated: first.powerEstimated };
  }
  if (tMs >= last.t) {
    return { powerW: last.powerW, estimated: last.powerEstimated };
  }

  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t <= tMs) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  if (a.powerW === null && b.powerW === null) {
    return { powerW: null, estimated: false };
  }
  if (a.powerW === null || b.powerW === null) {
    // 僅在接近有值那端點（≤ 2 秒內）才使用該端點，避免把 null 缺口填成假值
    const valid = a.powerW !== null ? a : b;
    if (Math.abs(tMs - valid.t) <= 2000) {
      return { powerW: valid.powerW, estimated: valid.powerEstimated };
    }
    return { powerW: null, estimated: false };
  }

  const dt = Math.max(1, b.t - a.t);
  const f = clamp((tMs - a.t) / dt, 0, 1);
  return {
    powerW: a.powerW + (b.powerW - a.powerW) * f,
    estimated: a.powerEstimated || b.powerEstimated,
  };
}

/**
 * 計算車手於指定活動時間的短暫平滑即時功率（預設 3 秒視窗 [t - 1.5s, t + 1.5s]）。
 * - 若區間內有實際功率取樣點，對視窗內連續內插值做 7 點加權平均，避免跳動；
 * - 若全部為 null（例如 shareMetrics = false 或無功率計且無估算），回傳 `{ powerW: null, estimated: false }`。
 */
export function sampleSmoothedRiderPower(
  rider: Pick<AdaptedRiderTrack, 'points'>,
  activityTimeMs: number,
  windowMs = PAINTED_POWER_SMOOTH_WINDOW_MS,
): { powerW: number | null; estimated: boolean } {
  const pts = rider.points;
  if (pts.length === 0) return { powerW: null, estimated: false };

  const half = Math.max(0, windowMs * 0.5);
  const steps = half > 0 ? 7 : 1;
  let weightedSum = 0;
  let weightTotal = 0;
  let anyEstimated = false;

  for (let i = 0; i < steps; i++) {
    const frac = steps === 1 ? 0 : (i / (steps - 1)) * 2 - 1; // -1 .. +1
    const sampleT = activityTimeMs + frac * half;
    const s = sampleInstantPowerAtTime(pts, sampleT);
    if (s.powerW !== null) {
      // 三角平滑權重：中心點權重最高、邊緣柔和遞減
      const w = 1 - Math.abs(frac) * 0.45;
      weightedSum += s.powerW * w;
      weightTotal += w;
      if (s.estimated) anyEstimated = true;
    }
  }

  if (weightTotal <= 1e-6) {
    return { powerW: null, estimated: false };
  }
  return {
    powerW: Math.round(weightedSum / weightTotal),
    estimated: anyEstimated,
  };
}

/**
 * 格式化車手頭上的功率文字（規格：估算加「估」，powerW 為 null 時回傳 null 不顯示數字）。
 */
export function formatRiderPowerLabel(powerW: number | null, estimated: boolean): string | null {
  if (powerW === null || !Number.isFinite(powerW)) return null;
  const rounded = Math.max(0, Math.round(powerW));
  return estimated ? `⚡ ${rounded} W 估` : `⚡ ${rounded} W`;
}

// ───────────────────────── 車手即時姿態取樣 ─────────────────────────

/** 依活動時間內插單一車手的路線里程與即時速度（純函式） */
export function sampleRiderTrackAtTime(
  rider: AdaptedRiderTrack,
  activityTimeMs: number,
): { active: boolean; distM: number; speedKmh: number; opacity: number } {
  const pts = rider.points;
  if (pts.length === 0) {
    return { active: false, distM: 0, speedKmh: 0, opacity: 0 };
  }

  // 截斷處理：超過 trackEndsAt 後完全消失，截斷前柔和淡出
  let opacity = 1;
  if (rider.trackEndsAt !== null) {
    if (activityTimeMs > rider.trackEndsAt) {
      return { active: false, distM: pts[pts.length - 1]!.distM, speedKmh: 0, opacity: 0 };
    }
    const remainingMs = rider.trackEndsAt - activityTimeMs;
    const fadeWindowMs = Math.max(PAINTED_RIDER_FADEOUT_MS * 15, 18_000);
    if (remainingMs < fadeWindowMs) {
      const f = clamp(remainingMs / fadeWindowMs, 0, 1);
      opacity = f * f * (3 - 2 * f);
    }
  }

  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  if (activityTimeMs < first.t) {
    if (rider.departedAfterStart || first.t - activityTimeMs > PAINTED_CO_DEPARTURE_TOLERANCE_MS) {
      return { active: false, distM: first.distM, speedKmh: 0, opacity: 0 };
    }
    return { active: true, distM: first.distM, speedKmh: 16, opacity };
  }
  if (rider.departedAfterStart && activityTimeMs < first.t + PAINTED_RIDER_FADEIN_ACT_MS) {
    const fIn = clamp((activityTimeMs - first.t) / PAINTED_RIDER_FADEIN_ACT_MS, 0, 1);
    opacity *= fIn * fIn * (3 - 2 * fIn);
  }
  if (activityTimeMs === first.t) {
    const stepSpeedKmh =
      pts.length >= 2 && pts[1]!.t > first.t
        ? Math.max(8, ((pts[1]!.distM - first.distM) / ((pts[1]!.t - first.t) / 1000)) * 3.6)
        : 16;
    return { active: true, distM: first.distM, speedKmh: Math.min(32, stepSpeedKmh), opacity };
  }
  if (activityTimeMs >= last.t) {
    return { active: true, distM: last.distM, speedKmh: 0, opacity };
  }

  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t <= activityTimeMs) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  const dtMs = Math.max(1, b.t - a.t);

  // trackingPaused／離線長缺口處理：缺口中間隱藏不畫，避免幽靈移動或干擾領騎人主集團判斷
  const pauseGapMs = rider.pauseGapThresholdMs ?? Infinity;
  if (dtMs > pauseGapMs) {
    const gapFadeMs = Math.min(8_000, dtMs * 0.15);
    if (activityTimeMs <= a.t + gapFadeMs) {
      const f = clamp(1 - (activityTimeMs - a.t) / Math.max(1, gapFadeMs), 0, 1);
      return { active: true, distM: a.distM, speedKmh: 0, opacity: opacity * f * f * (3 - 2 * f) };
    }
    if (activityTimeMs >= b.t - gapFadeMs) {
      const f = clamp((activityTimeMs - (b.t - gapFadeMs)) / Math.max(1, gapFadeMs), 0, 1);
      return { active: true, distM: b.distM, speedKmh: 0, opacity: opacity * f * f * (3 - 2 * f) };
    }
    return { active: false, distM: a.distM, speedKmh: 0, opacity: 0 };
  }

  const t = clamp((activityTimeMs - a.t) / dtMs, 0, 1);
  const distM = a.distM + (b.distM - a.distM) * t;
  const speedMps = Math.max(0, (b.distM - a.distM) / (dtMs / 1000));
  return {
    active: true,
    distM,
    speedKmh: speedMps * 3.6,
    opacity,
  };
}

/**
 * 計算指定活動時間下所有車手的 3D 世界位置、姿態與 3 秒平滑功率（純函式）。
 */
export function evaluateSceneRidersAtTime(
  adapted: AdaptedPaintedScene,
  activityTimeMs: number,
  introAppearanceAlpha = 1,
): PaintedRiderState[] {
  return adapted.riders.map((r) => {
    const trackState = sampleRiderTrackAtTime(r, activityTimeMs);
    const clampedDist = clamp(trackState.distM, 0, adapted.totalRouteDistM);
    const sample = sampleRouteAtDistance(adapted.route, clampedDist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const lateral = clamp(
      r.lateralOffsetM,
      -PAINTED_MAX_RIDER_LATERAL_OFFSET_M,
      PAINTED_MAX_RIDER_LATERAL_OFFSET_M,
    );

    const cadenceRpm =
      trackState.speedKmh < 1.5
        ? 0
        : clamp(r.baseCadenceRpm * (0.78 + Math.min(trackState.speedKmh, 32) / 60), 58, 96);

    const power = trackState.active
      ? sampleSmoothedRiderPower(r, activityTimeMs, PAINTED_POWER_SMOOTH_WINDOW_MS)
      : { powerW: null, estimated: false };

    return {
      id: r.riderId,
      name: r.name,
      color: r.color,
      active: trackState.active,
      opacity: clamp(trackState.opacity * introAppearanceAlpha, 0, 1),
      distM: clampedDist,
      totalGainM: adapted.hasElevation ? sample.totalGainM : 0,
      eleM: sample.eleM,
      speedKmh: trackState.speedKmh,
      powerW: power.powerW,
      powerEstimated: power.estimated,
      lateralOffsetM: lateral,
      cadenceRpm,
      phaseOffsetRad: r.phaseOffsetRad,
      sample,
      worldX: sample.x + sample.rx * lateral,
      worldY: sample.y + PAINTED_ROAD_ELEVATION_OFFSET_M,
      worldZ: sample.z + sample.rz * lateral,
    };
  });
}

/**
 * 車手位置與朝向在影片時間上的平滑核（高斯，13 點，涵蓋 ±PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS）。
 * 位置與朝向共用同一組取樣，鏡頭跟的也是這個結果，所以車手在畫面上不會相對鏡頭晃動。
 */
const MOTION_KERNEL_TAPS = 13;
const MOTION_KERNEL_OFFSETS: readonly number[] = Array.from({ length: MOTION_KERNEL_TAPS }, (_, k) => (k / (MOTION_KERNEL_TAPS - 1)) * 2 - 1);
const MOTION_KERNEL_WEIGHTS: readonly number[] = MOTION_KERNEL_OFFSETS.map((u) => Math.exp(-0.5 * (u / 0.45) ** 2));
/** 車手模型朝向用更寬的核（髮夾彎裡模型朝向不會每格轉幾十度） */
const HEADING_KERNEL_TAPS = 17;
const HEADING_KERNEL_OFFSETS: readonly number[] = Array.from({ length: HEADING_KERNEL_TAPS }, (_, k) => (k / (HEADING_KERNEL_TAPS - 1)) * 2 - 1);
const HEADING_KERNEL_WEIGHTS: readonly number[] = HEADING_KERNEL_OFFSETS.map((u) => Math.exp(-0.5 * (u / 0.45) ** 2));

/** 車手模型朝向的最大角速度（度/秒）與臨界阻尼自然頻率（rad/s）：髮夾彎時模型不會瞬間轉向 */
export const RIDER_HEADING_MAX_RATE_DEG = 100;
export const RIDER_HEADING_OMEGA = 5;

interface HeadingSeries {
  yaw: Float64Array;
  pitch: Float64Array;
}

const headingSeriesCache = new WeakMap<object, WeakMap<object, Map<string, HeadingSeries>>>();

/**
 * 每位車手整段影片逐格的模型朝向：先取寬高斯核上的路線切線圓形平均，再做臨界阻尼＋最大角速度限制。
 * 逐格序列（不是單點即時計算），所以相鄰兩格的朝向變化有上限；結果依 (timeline, adapted) 快取，內容只由它們決定。
 */
function riderHeadingSeries(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  rider: AdaptedRiderTrack,
): HeadingSeries {
  let byAdapted = headingSeriesCache.get(timeline);
  if (!byAdapted) headingSeriesCache.set(timeline, (byAdapted = new WeakMap()));
  let byRider = byAdapted.get(adapted);
  if (!byRider) byAdapted.set(adapted, (byRider = new Map()));
  const hit = byRider.get(rider.riderId);
  if (hit) return hit;

  const fps = timeline.fps;
  const n = Math.max(2, timeline.finishEndFrame + 1);
  const dt = 1 / fps;
  const maxStep = (RIDER_HEADING_MAX_RATE_DEG * Math.PI) / 180 / fps;
  const yaw = new Float64Array(n);
  const pitch = new Float64Array(n);
  let cur = 0;
  let vel = 0;
  let curPitch = 0;
  let initialised = false;
  for (let f = 0; f < n; f++) {
    const videoMs = (f / fps) * 1000;
    let sinSum = 0;
    let cosSum = 0;
    let pitchSum = 0;
    let w = 0;
    for (let k = 0; k < HEADING_KERNEL_TAPS; k++) {
      const actMs = timeline.activityTimeAtVideoMs(Math.max(0, videoMs + HEADING_KERNEL_OFFSETS[k]! * PAINTED_VIDEO_HEADING_SMOOTH_HALF_MS));
      const st = sampleRiderTrackAtTime(rider, actMs);
      if (!st.active) continue;
      const ts = sampleRouteAtDistance(adapted.route, clamp(st.distM, 0, adapted.totalRouteDistM), PAINTED_ROUTE_TANGENT_WINDOW_M);
      const wk = HEADING_KERNEL_WEIGHTS[k]!;
      sinSum += Math.sin(ts.yaw) * wk;
      cosSum += Math.cos(ts.yaw) * wk;
      pitchSum += ts.pitch * wk;
      w += wk;
    }
    if (w > 1e-6 && Math.hypot(sinSum, cosSum) > 1e-6) {
      const raw = Math.atan2(sinSum, cosSum);
      const rawPitch = pitchSum / w;
      if (!initialised) {
        cur = raw;
        curPitch = rawPitch;
        initialised = true;
      }
      const goal = cur + Math.atan2(Math.sin(raw - cur), Math.cos(raw - cur));
      const e = Math.exp(-RIDER_HEADING_OMEGA * dt);
      const delta = cur - goal;
      const temp = (vel + RIDER_HEADING_OMEGA * delta) * dt;
      let next = goal + (delta + temp) * e;
      vel = (vel - RIDER_HEADING_OMEGA * temp) * e;
      if (Math.abs(next - cur) > maxStep) {
        next = cur + Math.sign(next - cur) * maxStep;
        vel = Math.sign(vel) * Math.min(Math.abs(vel), maxStep / dt);
      }
      cur = next;
      curPitch += (rawPitch - curPitch) * (1 - Math.exp(-dt / 0.3));
    }
    yaw[f] = cur;
    pitch[f] = curPitch;
  }
  const series = { yaw, pitch };
  byRider.set(rider.riderId, series);
  return series;
}

/**
 * 在影片時間軸上計算所有車手的平滑 3D 狀態（位置與朝向）：
 * - 里程：對影片時間做高斯加權平均（正權重平均不會讓里程倒退），讓 5 秒一筆的 GPS 折線、被壓縮的紅燈停等
 *   都平順通過，而且不會因為壓縮倍率高（數百 m/s）而每格忽快忽慢；
 * - 朝向（yaw、pitch）：更寬的高斯核（±PAINTED_VIDEO_HEADING_SMOOTH_HALF_MS）上的路線切線做圓形平均，髮夾彎時車手不會每格轉幾十度。
 * 片頭與終點慶祝的影片時間也走同一條平滑，進出騎乘段時位置不會跳。
 */
export function evaluateSceneRidersAtVideoMs(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  videoMs: number,
  introAppearanceAlpha = 1,
): PaintedRiderState[] {
  const actT = timeline.activityTimeAtVideoMs(videoMs);
  const rideSeg = timeline.segments.find((s) => s.kind === 'ride');
  if (!rideSeg) return evaluateSceneRidersAtTime(adapted, actT, introAppearanceAlpha);

  const halfMs = PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS;
  const tapActMs = MOTION_KERNEL_OFFSETS.map((u) => timeline.activityTimeAtVideoMs(Math.max(0, videoMs + u * halfMs)));

  return adapted.riders.map((r) => {
    const baseState = sampleRiderTrackAtTime(r, actT);
    const lateral = clamp(r.lateralOffsetM, -PAINTED_MAX_RIDER_LATERAL_OFFSET_M, PAINTED_MAX_RIDER_LATERAL_OFFSET_M);

    let distWeighted = 0;
    let speedWeighted = 0;
    let wTotal = 0;
    let minKernelDist = Infinity;
    let maxKernelDist = -Infinity;

    if (baseState.active) {
      for (let k = 0; k < MOTION_KERNEL_TAPS; k++) {
        // 短片壓縮倍率高，直接移除越過截斷的取樣會讓加權中心突然向後跳。
        // 只限制平滑的取樣，是否仍可見由當前格的 baseState 決定。
        const t = tapActMs[k]!;
        const st = sampleRiderTrackAtTime(r, timeline.holdAtTrackCut && r.trackEndsAt !== null ? Math.min(t, r.trackEndsAt) : t);
        if (!st.active) continue;
        const w = MOTION_KERNEL_WEIGHTS[k]!;
        distWeighted += st.distM * w;
        speedWeighted += st.speedKmh * w;
        wTotal += w;
        if (st.distM < minKernelDist) minKernelDist = st.distM;
        if (st.distM > maxKernelDist) maxKernelDist = st.distM;
      }
    }

    const smoothedDist = wTotal > 1e-6 ? distWeighted / wTotal : baseState.distM;
    let effectiveSpeedKmh = wTotal > 1e-6 ? speedWeighted / wTotal : baseState.speedKmh;
    if (baseState.active && maxKernelDist - minKernelDist > 2.5 && effectiveSpeedKmh < 10) {
      effectiveSpeedKmh = 10;
    }

    const clampedDist = clamp(smoothedDist, 0, adapted.totalRouteDistM);
    const sample = sampleRouteAtDistance(adapted.route, clampedDist, PAINTED_ROUTE_TANGENT_WINDOW_M);

    // 朝向：逐格序列（寬核圓形平均＋臨界阻尼＋最大角速度），在相鄰兩格間線性內插
    let smoothSample: RouteSample = sample;
    if (baseState.active) {
      const series = riderHeadingSeries(adapted, timeline, r);
      const fpos = clamp((videoMs / 1000) * timeline.fps, 0, series.yaw.length - 1);
      const i0 = Math.floor(fpos);
      const i1 = Math.min(series.yaw.length - 1, i0 + 1);
      const u = fpos - i0;
      const y0 = series.yaw[i0]!;
      const y1 = series.yaw[i1]!;
      smoothSample = {
        ...sample,
        yaw: y0 + Math.atan2(Math.sin(y1 - y0), Math.cos(y1 - y0)) * u,
        pitch: series.pitch[i0]! + (series.pitch[i1]! - series.pitch[i0]!) * u,
      };
    }

    const cadenceRpm =
      !baseState.active || effectiveSpeedKmh < 1.5
        ? 0
        : clamp(r.baseCadenceRpm * (0.78 + Math.min(effectiveSpeedKmh, 32) / 60), 58, 96);
    const power = baseState.active ? sampleSmoothedRiderPower(r, actT, PAINTED_POWER_SMOOTH_WINDOW_MS) : { powerW: null, estimated: false };

    return {
      id: r.riderId,
      name: r.name,
      color: r.color,
      active: baseState.active,
      opacity: baseState.active ? clamp(baseState.opacity * introAppearanceAlpha, 0, 1) : 0,
      distM: clampedDist,
      totalGainM: adapted.hasElevation ? sample.totalGainM : 0,
      eleM: sample.eleM,
      speedKmh: baseState.active ? effectiveSpeedKmh : 0,
      powerW: power.powerW,
      powerEstimated: power.estimated,
      lateralOffsetM: lateral,
      cadenceRpm,
      phaseOffsetRad: r.phaseOffsetRad,
      sample: smoothSample,
      worldX: sample.x + sample.rx * lateral,
      worldY: sample.y + PAINTED_ROAD_ELEVATION_OFFSET_M,
      worldZ: sample.z + sample.rz * lateral,
    };
  });
}
