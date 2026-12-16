/**
 * 活動回顧動畫的時間軸純函式（不依賴 Cesium 或 DOM）。
 *
 * 將真實的重播軌跡線性壓縮成 RECAP_RIDE_SEGMENT_MS，在光點經過照片位置（或拍攝時刻）處
 * 插入 RECAP_PHOTO_PAUSE_MS 的停留（停留期間光點靜止），接續 RECAP_FINISH_ORBIT_MS 終點盤旋
 * 與 RECAP_STATS_CARD_MS 成績卡。
 *
 * 所有輸出（車手內插位置、短尾跡、鏡頭目標、照片進度、煙火與成績卡進度）皆為 ms 的純函式，
 * 並且以二分搜尋查詢影格，確保逐格錄影（?render=1）與長時活動（3600+ frame）皆精準流暢。
 */
import {
  bearingDeg,
  haversineM,
  RECAP_FINISH_ORBIT_MS,
  RECAP_PHOTO_PAUSE_MS,
  RECAP_RIDE_SEGMENT_MS,
  RECAP_STATS_CARD_MS,
  smoothedHeadingAt,
  type RecapData,
  type RecapPhoto,
  type ReplayFrame,
  type RoutePoint,
} from '@cgel/shared';
import { circularMeanDeg, DEFAULT_FOLLOW, frameTargets, type GeoTarget } from '../../god-eye/cameraPose.js';

/** 每位車手尾跡最多保留幾個點（避免長距離重播拖慢繪製） */
export const TRAIL_MAX_POINTS = 24;
/** 相鄰兩筆軌跡相距超過這個時間就不線性內插，避免光點橫越地圖 */
export const RECAP_MAX_INTERP_GAP_MS = 60_000;
/** 領先集團判定：與領先者里程差在這個範圍內的車手都一起框進團體版鏡頭 */
export const LEAD_GROUP_GAP_M = 150;
/** 網頁回顧從第一位車手開始連續移動前最多保留的暖場秒數（避免長時間空等） */
export const RECAP_PRE_MOVE_LEAD_MS = 8_000;
/** 同批出發容許視窗（毫秒）：晚於此視窗才開始移動的車手在自身起騎前不畫光點 */
const RECAP_CO_DEPARTURE_WINDOW_MS = 15_000;
/** 判定靜止的速度門檻（km/h） */
const RECAP_STOP_SPEED_KPH = 2.2;
/** 連續全體靜止達此時間（毫秒）直接剪除 */
const RECAP_FULL_STOP_CUT_MIN_MS = 50_000;
/** 連續停等達此時間（毫秒）但未達剪除門檻視為紅燈，加速帶過 */
const RECAP_SHORT_PAUSE_MIN_MS = 10_000;
const RECAP_SHORT_PAUSE_WEIGHT = 0.18;
/** 尾跡涵蓋的真實時間佔比（最少 15 秒） */
const TRAIL_WINDOW_RATIO = 0.03;
const TRAIL_MIN_WINDOW_MS = 15_000;
/** 沒有路線時取方位回溯的最短水平距離 */
const HEADING_MIN_DIST_M = 5;
/** 沒有任何位置資料時的備援座標（台北） */
const FALLBACK_POINT = { lat: 25.033, lng: 121.565, eleM: null as number | null };

export type RecapPhase = 'ride' | 'photo' | 'finish' | 'stats';

export interface TrailPoint {
  lat: number;
  lng: number;
}

export interface RecapRiderFrameState {
  id: string;
  name: string;
  color: string;
  avatarId: string | null;
  lat: number;
  lng: number;
  eleM: number | null;
  routeDistM: number | null;
  headingDeg: number | null;
  speedKph: number | null;
  online: boolean;
  isFocus: boolean;
  /** 依時間順序排列的近期尾跡，最後一點為目前位置，長度不超過 TRAIL_MAX_POINTS */
  trail: TrailPoint[];
}

export interface RecapCameraPoseSeed {
  lat: number;
  lng: number;
  eleM: number | null;
  headingDeg: number;
  rangeM: number;
  pitchDeg: number;
}

export interface RecapCameraTarget extends RecapCameraPoseSeed {
  kind: 'follow' | 'orbit';
  /** 終點盤旋進度 0..1（ride/photo 為 0，stats 為 1） */
  orbitProgress: number;
  /** 進入終點盤旋前的最後追蹤姿態，用來平滑過渡到盤旋鏡頭 */
  orbitStartPose: RecapCameraPoseSeed | null;
}

export interface RecapPhotoDisplay {
  photo: RecapPhoto;
  /** 該照片停留區間內的進度 0..1 */
  progress: number;
  /** 第幾張（0-based） */
  index: number;
  /** 全部照片數 */
  total: number;
}

export interface RecapTimelineState {
  ms: number;
  phase: RecapPhase;
  /** 當前階段進度 0..1（ride 為整段騎乘進度；photo/finish/stats 為該區段進度） */
  phaseProgress: number;
  /** 騎乘移動段進度 0..1 */
  rideProgress: number;
  /** 對應的真實時間（epoch ms）；沒有軌跡時為 null */
  realTimeMs: number | null;
  riders: RecapRiderFrameState[];
  activePhoto: RecapPhotoDisplay | null;
  camera: RecapCameraTarget;
  /** 終點階段已過毫秒（0..RECAP_FINISH_ORBIT_MS），其他階段為 null */
  fireworksElapsedMs: number | null;
  /** 成績卡階段進度 0..1，其他階段為 null */
  statsProgress: number | null;
}

export interface RecapPhotoScheduleItem {
  photo: RecapPhoto;
  matchedBy: 'routeDist' | 'takenAt' | 'unmatched';
  /** 對應在壓縮後騎乘段 [0, rideDurationMs] 的時刻 */
  rideMs: number;
  /** 對應的真實時間（epoch ms）；沒有軌跡時為 null */
  realTimeMs: number | null;
  timelineStartMs: number;
  timelineEndMs: number;
}

export interface RecapTimeline {
  readonly durationMs: number;
  readonly rideDurationMs: number;
  readonly rideStartRealMs: number | null;
  readonly rideEndRealMs: number | null;
  /** 真實騎乘時長 ÷ RECAP_RIDE_SEGMENT_MS；無時間跨度時為 0 */
  readonly compressionRatio: number;
  readonly finishStartMs: number;
  readonly statsStartMs: number;
  readonly finishPoint: { lat: number; lng: number; eleM: number | null };
  readonly photoSchedule: readonly RecapPhotoScheduleItem[];
  stateAt(ms: number): RecapTimelineState;
}

// ───────────────────────── 內部結構 ─────────────────────────

interface RiderSample {
  t: number;
  lat: number;
  lng: number;
  routeDistM: number | null;
}

interface RiderMeta {
  id: string;
  name: string;
  color: string;
  avatarId: string | null;
}

interface RiderTrack {
  meta: RiderMeta;
  samples: RiderSample[];
}

type TimelineSegment =
  | { kind: 'ride'; startMs: number; endMs: number; rideStartMs: number; rideEndMs: number }
  | { kind: 'photo'; startMs: number; endMs: number; rideMs: number; photo: RecapPhoto; photoIndex: number }
  | { kind: 'finish'; startMs: number; endMs: number }
  | { kind: 'stats'; startMs: number; endMs: number };

const SMOOTH_OFFSETS = [-3, -2, -1, 0, 1, 2, 3] as const;
const SMOOTH_WEIGHTS = [0.06, 0.12, 0.2, 0.24, 0.2, 0.12, 0.06] as const;

/** 二分搜尋：最後一筆 t <= target 的索引；皆大於時回 -1 */
function findLastIndexAtOrBefore(samples: readonly { t: number }[], target: number): number {
  let lo = 0;
  let hi = samples.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.t <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 二分搜尋：找出包含 ms 的區段（左閉右開，最後一段含右端點） */
function findSegment(segments: readonly TimelineSegment[], ms: number): TimelineSegment {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid]!;
    if (ms < seg.startMs) {
      hi = mid - 1;
    } else if (ms >= seg.endMs && mid < segments.length - 1) {
      lo = mid + 1;
    } else {
      return seg;
    }
  }
  return segments[segments.length - 1]!;
}

/** 把 RecapData.route（不含 gradePct）轉成 RoutePoint 供 smoothedHeadingAt 與海拔查詢使用 */
function toRoutePoints(route: RecapData['route']): RoutePoint[] | null {
  if (!route || route.length < 2) return null;
  return route.map((p) => ({
    lat: p.lat,
    lng: p.lng,
    eleM: p.eleM,
    distM: p.distM,
    gradePct: 0,
  }));
}

/** 二分搜尋路線點的海拔（兩端都有海拔才內插，不造假） */
function routeEleAtDist(points: readonly RoutePoint[] | null, distM: number | null): number | null {
  if (!points || points.length === 0 || distM === null) return null;
  if (distM <= points[0]!.distM) return points[0]!.eleM;
  const last = points[points.length - 1]!;
  if (distM >= last.distM) return last.eleM;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  if (a.eleM === null || b.eleM === null) return a.eleM ?? b.eleM;
  const span = b.distM - a.distM;
  const k = span > 0 ? (distM - a.distM) / span : 0;
  return a.eleM + (b.eleM - a.eleM) * k;
}

/** 建立排序後的影格陣列（若已排序則直接沿用） */
function sortFrames(frames: readonly ReplayFrame[]): readonly ReplayFrame[] {
  let sorted = true;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i]!.t < frames[i - 1]!.t) {
      sorted = false;
      break;
    }
  }
  return sorted ? frames : [...frames].sort((a, b) => a.t - b.t);
}

/** 找出車手（或團體領先者）第一次到達 targetDistM 的內插時間；未到達回 null */
function firstReachDistTime(series: readonly { t: number; distM: number }[], targetDistM: number): number | null {
  if (series.length === 0) return null;
  const first = series[0]!;
  if (first.distM >= targetDistM) return first.t;
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1]!;
    const cur = series[i]!;
    if (cur.distM >= targetDistM) {
      const spanDist = cur.distM - prev.distM;
      if (spanDist <= 0) return cur.t;
      const k = Math.min(1, Math.max(0, (targetDistM - prev.distM) / spanDist));
      return prev.t + (cur.t - prev.t) * k;
    }
  }
  return null;
}

/** 依車手軌跡建立點位內插與尾跡 */
function sampleRiderTrack(
  track: RiderTrack,
  realTimeMs: number,
  routePoints: readonly RoutePoint[] | null,
  trailWindowMs: number,
  isFocus: boolean,
): RecapRiderFrameState | null {
  const { samples, meta } = track;
  const idx = findLastIndexAtOrBefore(samples, realTimeMs);
  if (idx < 0) return null;

  const a = samples[idx]!;
  const b = samples[idx + 1];
  const canInterp = b !== undefined && b.t > a.t && b.t - a.t <= RECAP_MAX_INTERP_GAP_MS;

  let lat = a.lat;
  let lng = a.lng;
  let routeDistM = a.routeDistM;
  let speedKph: number | null = null;
  let online = true;

  if (canInterp && b) {
    const k = Math.min(1, Math.max(0, (realTimeMs - a.t) / (b.t - a.t)));
    lat = a.lat + (b.lat - a.lat) * k;
    lng = a.lng + (b.lng - a.lng) * k;
    routeDistM =
      a.routeDistM !== null && b.routeDistM !== null
        ? a.routeDistM + (b.routeDistM - a.routeDistM) * k
        : a.routeDistM;
    if (a.routeDistM !== null && b.routeDistM !== null && b.routeDistM >= a.routeDistM) {
      speedKph = Math.round(((b.routeDistM - a.routeDistM) / ((b.t - a.t) / 1000)) * 3.6 * 10) / 10;
    } else {
      const dM = haversineM(a, b);
      speedKph = Math.round((dM / ((b.t - a.t) / 1000)) * 3.6 * 10) / 10;
    }
  } else if (realTimeMs - a.t > RECAP_MAX_INTERP_GAP_MS) {
    online = false;
  }

  // 行進方位：有路線里程時用路線平滑方位，否則由軌跡前後點算方位
  let headingDeg: number | null = null;
  if (routePoints && routeDistM !== null) {
    headingDeg = smoothedHeadingAt(routePoints, routeDistM);
  } else {
    headingDeg = trackHeadingAt(samples, idx, { lat, lng });
  }

  const eleM = routeEleAtDist(routePoints, routeDistM);
  const trail = buildTrail(samples, idx, realTimeMs, trailWindowMs, { lat, lng });

  return {
    id: meta.id,
    name: meta.name,
    color: meta.color,
    avatarId: meta.avatarId,
    lat,
    lng,
    eleM,
    routeDistM,
    headingDeg,
    speedKph,
    online,
    isFocus,
    trail,
  };
}

/** 沒有路線時從軌跡前後找足夠距離的兩點算方位 */
function trackHeadingAt(samples: readonly RiderSample[], idx: number, cur: TrailPoint): number | null {
  // 往前找下一個足夠遠的點
  for (let j = idx + 1; j < samples.length && j <= idx + 6; j++) {
    const p = samples[j]!;
    if (haversineM(cur, p) >= HEADING_MIN_DIST_M) return bearingDeg(cur, p);
  }
  // 否則往回找上一個足夠遠的點
  for (let j = idx; j >= 0 && j >= idx - 6; j--) {
    const p = samples[j]!;
    if (haversineM(p, cur) >= HEADING_MIN_DIST_M) return bearingDeg(p, cur);
  }
  return null;
}

/** 收集最近 trailWindowMs 內的尾跡點，嚴格限制點數 <= TRAIL_MAX_POINTS */
function buildTrail(
  samples: readonly RiderSample[],
  idx: number,
  realTimeMs: number,
  trailWindowMs: number,
  current: TrailPoint,
): TrailPoint[] {
  const cutoff = realTimeMs - trailWindowMs;
  // 先找出窗口起點（從 idx 往回掃或二分）
  let start = idx;
  if (samples[start]!.t > cutoff) {
    const found = findLastIndexAtOrBefore(samples, cutoff);
    start = Math.max(0, found);
  }
  const available = idx - start + 1;
  const maxHistorical = Math.max(0, TRAIL_MAX_POINTS - 1);
  const points: TrailPoint[] = [];

  if (available <= maxHistorical) {
    for (let i = start; i <= idx; i++) {
      const s = samples[i]!;
      if (s.t < cutoff && i < idx) continue;
      points.push({ lat: s.lat, lng: s.lng });
    }
  } else {
    // 均勻抽樣歷史點，確保總點數（含最後的 current）不超過 TRAIL_MAX_POINTS
    const stride = (available - 1) / Math.max(1, maxHistorical - 1);
    for (let k = 0; k < maxHistorical; k++) {
      const si = Math.min(idx, start + Math.round(k * stride));
      const s = samples[si]!;
      points.push({ lat: s.lat, lng: s.lng });
    }
  }

  const last = points[points.length - 1];
  if (!last || last.lat !== current.lat || last.lng !== current.lng) {
    if (points.length >= TRAIL_MAX_POINTS) points.shift();
    points.push(current);
  }
  return points;
}

// ───────────────────────── 出發前飄移裁剪與靜止壓縮輔助純函式 ─────────────────────────

function findWebTrueRouteEntryIndex(samples: readonly RiderSample[], routeLenM: number | null): number {
  const n = samples.length;
  if (n < 2 || !routeLenM || routeLenM < 1000) return 0;

  const minDropM = Math.max(800, routeLenM * 0.15);
  let maxPriorDistM = -Infinity;
  for (let i = 0; i < n; i++) {
    const d = samples[i]!.routeDistM;
    if (d === null) continue;
    if (maxPriorDistM - d >= minDropM && d <= routeLenM * 0.35) {
      let maxForwardAdvanceM = 0;
      for (let j = i + 1; j < n && j <= i + 40; j++) {
        const dj = samples[j]!.routeDistM;
        if (dj !== null && dj - d > maxForwardAdvanceM) maxForwardAdvanceM = dj - d;
      }
      if (maxForwardAdvanceM >= 80 || i === n - 1) return i;
    }
    if (d > maxPriorDistM) maxPriorDistM = d;
  }
  return 0;
}

function findWebMovementStartIndex(samples: readonly RiderSample[]): number {
  const n = samples.length;
  if (n < 2) return -1;

  for (let i = 0; i < n - 1; i++) {
    const start = samples[i]!;
    const next = samples[i + 1]!;
    const stepDtS = (next.t - start.t) / 1000;
    if (stepDtS <= 0) continue;

    const stepDistM = haversineM(start, next);
    const stepSpeedKph = (stepDistM / stepDtS) * 3.6;
    if (stepSpeedKph < 4.5) continue;
    if (stepDtS <= 60 && stepDistM < 4) continue;

    if (stepDistM >= 45 && stepSpeedKph >= 4.5) return i;

    const cosLat = Math.cos((start.lat * Math.PI) / 180);
    const stepNorth = next.lat - start.lat;
    const stepEast = (next.lng - start.lng) * cosLat;
    const stepVecLen = Math.hypot(stepNorth, stepEast);

    let pathLenM = 0;
    for (let j = i + 1; j < n; j++) {
      const prev = samples[j - 1]!;
      const cur = samples[j]!;
      pathLenM += haversineM(prev, cur);
      const spanS = (cur.t - start.t) / 1000;
      const netDispM = haversineM(start, cur);
      const efficiency = pathLenM > 0 ? netDispM / pathLenM : 1;
      const avgKph = spanS > 0 ? (netDispM / spanS) * 3.6 : 0;

      if (spanS >= 18 && (netDispM < 18 || efficiency < 0.55 || avgKph < 4.5)) {
        break;
      }
      if (netDispM >= 45 && spanS > 0) {
        const netNorth = cur.lat - start.lat;
        const netEast = (cur.lng - start.lng) * cosLat;
        const netVecLen = Math.hypot(netNorth, netEast);
        const dirCos =
          stepVecLen > 1e-12 && netVecLen > 1e-12
            ? (stepNorth * netNorth + stepEast * netEast) / (stepVecLen * netVecLen)
            : 1;
        if (avgKph >= 4.5 && efficiency >= 0.55 && dirCos >= 0.6) {
          return i;
        }
      }
      if (cur.t - start.t > 60_000) break;
    }
  }

  const first = samples[0]!;
  const last = samples[n - 1]!;
  const totalDtS = (last.t - first.t) / 1000;
  const totalNetM = haversineM(first, last);
  if (totalDtS > 0 && totalNetM >= 15) {
    let totalPathM = 0;
    for (let i = 1; i < n; i++) totalPathM += haversineM(samples[i - 1]!, samples[i]!);
    const efficiency = totalPathM > 0 ? totalNetM / totalPathM : 1;
    const avgKph = (totalNetM / totalDtS) * 3.6;
    if (efficiency >= 0.78 && avgKph >= 6) return 0;
  }
  return -1;
}

interface RealRideTimeTable {
  realMs: number[];
  rideMs: number[];
}

function interpolatePiecewise(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  const span = xs[hi]! - xs[lo]!;
  if (span <= 1e-9) return ys[lo]!;
  const k = Math.min(1, Math.max(0, (x - xs[lo]!) / span));
  return ys[lo]! + (ys[hi]! - ys[lo]!) * k;
}

// ───────────────────────── 主建立函式 ─────────────────────────

export function buildRecapTimeline(data: RecapData & { leaderRiderId?: string | null }): RecapTimeline {
  const frames = sortFrames(data.frames);
  const routePoints = toRoutePoints(data.route);
  const routeLenM =
    routePoints && routePoints.length >= 2 ? routePoints[routePoints.length - 1]!.distM : null;
  const configuredLeaderId = data.leaderRiderId ?? null;

  // 建立車手基本資料表（包含只出現在 frames 裡的車手，做防禦性處理）
  const riderMetaById = new Map<string, RiderMeta>();
  for (const r of data.riders) {
    riderMetaById.set(r.id, { id: r.id, name: r.name, color: r.color, avatarId: r.avatarId });
  }

  const rawTrackMap = new Map<string, RiderSample[]>();
  for (const frame of frames) {
    for (const [id, lat, lng, distM] of frame.p) {
      let arr = rawTrackMap.get(id);
      if (!arr) {
        arr = [];
        rawTrackMap.set(id, arr);
        if (!riderMetaById.has(id)) {
          riderMetaById.set(id, { id, name: id, color: '#38bdf8', avatarId: null });
        }
      }
      arr.push({ t: frame.t, lat, lng, routeDistM: distM });
    }
  }

  // 對每位車手剔除環狀路線進入起點前的尾端誤吸附，並找出真正開始連續移動的時刻
  interface PreparedRider {
    id: string;
    routeCleaned: RiderSample[];
    moveIdx: number;
    moveStartMs: number | null;
  }
  const prepared: PreparedRider[] = [];
  let firstRiderMoveMs = Infinity;

  for (const [id, rawSamples] of rawTrackMap) {
    const entryIdx = findWebTrueRouteEntryIndex(rawSamples, routeLenM);
    let routeCleaned = entryIdx > 0 ? rawSamples.slice(entryIdx) : rawSamples;
    if (routeLenM && routeLenM >= 1000) {
      const firstOnRoute = routeCleaned.findIndex((s) => s.routeDistM !== null);
      if (firstOnRoute > 0 && routeCleaned[firstOnRoute]!.routeDistM! <= routeLenM * 0.25) {
        routeCleaned = routeCleaned.slice(firstOnRoute);
      }
    }
    const moveIdx = findWebMovementStartIndex(routeCleaned);
    const moveStartMs = moveIdx >= 0 ? routeCleaned[moveIdx]!.t : null;
    if (moveStartMs !== null && moveStartMs < firstRiderMoveMs) {
      firstRiderMoveMs = moveStartMs;
    }
    prepared.push({ id, routeCleaned, moveIdx, moveStartMs });
  }

  const tracks: RiderTrack[] = [];
  if (Number.isFinite(firstRiderMoveMs)) {
    const preRollCutoffMs = firstRiderMoveMs - RECAP_PRE_MOVE_LEAD_MS;
    for (const item of prepared) {
      if (item.moveIdx < 0 || item.moveStartMs === null) continue;
      const meta = riderMetaById.get(item.id)!;
      const isCoDeparting = item.moveStartMs <= firstRiderMoveMs + RECAP_CO_DEPARTURE_WINDOW_MS;
      const samples = isCoDeparting
        ? item.routeCleaned.filter((s) => s.t >= preRollCutoffMs)
        : item.routeCleaned.slice(item.moveIdx);
      if (samples.length > 0) {
        tracks.push({ meta, samples });
      }
    }
  } else {
    // 退化備援：若所有點皆不足以構成連續移動（如極短單格快照），保留原點避免空白崩潰
    for (const [id, samples] of rawTrackMap) {
      if (samples.length > 0) {
        tracks.push({ meta: riderMetaById.get(id)!, samples });
      }
    }
  }

  // 收集裁剪後的有效時間窗與時間格點
  const frameTimeSet = new Set<number>();
  let minSampleT = Infinity;
  let maxSampleT = -Infinity;
  for (const tr of tracks) {
    for (const s of tr.samples) {
      frameTimeSet.add(s.t);
      if (s.t < minSampleT) minSampleT = s.t;
      if (s.t > maxSampleT) maxSampleT = s.t;
    }
  }
  const activeFrameTimes = [...frameTimeSet].sort((a, b) => a - b);

  const hasFrames = activeFrameTimes.length > 0;
  const rideStartRealMs = hasFrames ? minSampleT : frames.length > 0 ? frames[0]!.t : null;
  const rideEndRealMs = hasFrames ? maxSampleT : frames.length > 0 ? frames[frames.length - 1]!.t : null;
  const realDurationMs =
    rideStartRealMs !== null && rideEndRealMs !== null ? Math.max(0, rideEndRealMs - rideStartRealMs) : 0;
  const rideDurationMs = hasFrames || frames.length > 0 ? RECAP_RIDE_SEGMENT_MS : 0;
  const compressionRatio = realDurationMs > 0 ? realDurationMs / RECAP_RIDE_SEGMENT_MS : 0;
  const trailWindowMs = Math.max(TRAIL_MIN_WINDOW_MS, realDurationMs * TRAIL_WINDOW_RATIO);

  // 建立團體版主集團（或領騎人集團）的里程推進序列，供照片依路線位置觸發
  const leaderDistSeries: { t: number; distM: number }[] = [];
  for (const t of activeFrameTimes) {
    const activeAtT: Array<{ id: string; distM: number }> = [];
    for (const tr of tracks) {
      const idx = findLastIndexAtOrBefore(tr.samples, t);
      if (idx < 0) continue;
      const a = tr.samples[idx]!;
      const b = tr.samples[idx + 1];
      const online =
        (b !== undefined && b.t > a.t && b.t - a.t <= RECAP_MAX_INTERP_GAP_MS) ||
        t - a.t <= RECAP_MAX_INTERP_GAP_MS;
      if (!online) continue;
      let d = a.routeDistM;
      if (b && b.t > a.t && b.t - a.t <= RECAP_MAX_INTERP_GAP_MS && a.routeDistM !== null && b.routeDistM !== null) {
        const k = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
        d = a.routeDistM + (b.routeDistM - a.routeDistM) * k;
      }
      if (d !== null) activeAtT.push({ id: tr.meta.id, distM: d });
    }
    if (activeAtT.length === 0) continue;

    const leaderEntry = configuredLeaderId ? activeAtT.find((e) => e.id === configuredLeaderId) : undefined;
    let groupMaxDist: number;
    if (leaderEntry) {
      const inLeaderGroup = activeAtT.filter(
        (e) => Math.abs(e.distM - leaderEntry.distM) <= LEAD_GROUP_GAP_M,
      );
      groupMaxDist = Math.max(...inLeaderGroup.map((e) => e.distM));
    } else {
      groupMaxDist = Math.max(...activeAtT.map((e) => e.distM));
    }
    leaderDistSeries.push({ t, distM: groupMaxDist });
  }

  // 建立真實時間 ↔ 壓縮騎乘時間映射（無靜止時嚴格等於線性壓縮；有長停等自動剪除、紅燈短停加速帶過）
  const timeWarpTable: RealRideTimeTable | null = (() => {
    if (
      activeFrameTimes.length < 3 ||
      rideStartRealMs === null ||
      rideEndRealMs === null ||
      realDurationMs <= 0 ||
      rideDurationMs <= 0
    ) {
      return null;
    }
    const spanCount = activeFrameTimes.length - 1;
    const dts = new Array<number>(spanCount);
    const allStoppedFlags = new Array<boolean>(spanCount).fill(false);
    const pelotonPausedFlags = new Array<boolean>(spanCount).fill(false);

    for (let i = 0; i < spanCount; i++) {
      const t0 = activeFrameTimes[i]!;
      const t1 = activeFrameTimes[i + 1]!;
      const dt = Math.max(1, t1 - t0);
      dts[i] = dt;
      const midT = (t0 + t1) * 0.5;

      const riderSpeeds: Array<{ id: string; speedKph: number; distM: number | null }> = [];
      let hasLargeJumpGap = false;
      for (const tr of tracks) {
        const idx = findLastIndexAtOrBefore(tr.samples, midT);
        if (idx < 0) continue;
        const a = tr.samples[idx]!;
        const b = tr.samples[idx + 1];
        if (!b || b.t <= a.t) continue;
        const segDtMs = b.t - a.t;
        const dM = haversineM(a, b);
        if (segDtMs > RECAP_MAX_INTERP_GAP_MS && dM >= 30) {
          hasLargeJumpGap = true;
          continue;
        }
        if (segDtMs > RECAP_MAX_INTERP_GAP_MS * 3 && dM >= 15) continue;
        const kph = (dM / (segDtMs / 1000)) * 3.6;
        riderSpeeds.push({ id: tr.meta.id, speedKph: kph, distM: a.routeDistM });
      }
      if (hasLargeJumpGap || riderSpeeds.length === 0) continue;

      if (data.focusRiderId) {
        const fSpd = riderSpeeds.find((r) => r.id === data.focusRiderId);
        if (fSpd && fSpd.speedKph < RECAP_STOP_SPEED_KPH) {
          allStoppedFlags[i] = true;
          pelotonPausedFlags[i] = true;
        }
      } else {
        const leaderSpd = configuredLeaderId
          ? riderSpeeds.find((r) => r.id === configuredLeaderId)
          : undefined;
        if (leaderSpd) {
          const leaderGroup =
            leaderSpd.distM !== null
              ? riderSpeeds.filter(
                  (r) => r.distM !== null && Math.abs(r.distM - leaderSpd.distM!) <= LEAD_GROUP_GAP_M,
                )
              : [leaderSpd];
          const maxKph = Math.max(...leaderGroup.map((r) => r.speedKph));
          if (maxKph < RECAP_STOP_SPEED_KPH) {
            allStoppedFlags[i] = true;
            pelotonPausedFlags[i] = true;
          }
        } else {
          const maxAllKph = Math.max(...riderSpeeds.map((r) => r.speedKph));
          const withDist = riderSpeeds.filter((r) => r.distM !== null);
          let leadMaxKph = maxAllKph;
          if (withDist.length > 0) {
            const maxD = Math.max(...withDist.map((r) => r.distM!));
            const leadGrp = withDist.filter((r) => maxD - r.distM! <= LEAD_GROUP_GAP_M);
            leadMaxKph = Math.max(...leadGrp.map((r) => r.speedKph));
          }
          if (maxAllKph < RECAP_STOP_SPEED_KPH) allStoppedFlags[i] = true;
          if (leadMaxKph < RECAP_STOP_SPEED_KPH) pelotonPausedFlags[i] = true;
        }
      }
    }

    type IntervalKind = 'move' | 'pause' | 'cut';
    const kinds = new Array<IntervalKind>(spanCount).fill('move');
    let hasStopAdjustment = false;

    let idx = 0;
    while (idx < spanCount) {
      if (!allStoppedFlags[idx]) {
        idx++;
        continue;
      }
      let end = idx;
      let dur = 0;
      while (end < spanCount && allStoppedFlags[end]) {
        dur += dts[end]!;
        end++;
      }
      if (dur >= RECAP_FULL_STOP_CUT_MIN_MS) {
        for (let k = idx; k < end; k++) kinds[k] = 'cut';
        hasStopAdjustment = true;
      }
      idx = end;
    }

    idx = 0;
    while (idx < spanCount) {
      if (kinds[idx] === 'cut' || !pelotonPausedFlags[idx]) {
        idx++;
        continue;
      }
      let end = idx;
      let dur = 0;
      while (end < spanCount && kinds[end] !== 'cut' && pelotonPausedFlags[end]) {
        dur += dts[end]!;
        end++;
      }
      if (dur >= RECAP_SHORT_PAUSE_MIN_MS) {
        for (let k = idx; k < end; k++) kinds[k] = 'pause';
        hasStopAdjustment = true;
      }
      idx = end;
    }

    if (!hasStopAdjustment) return null;

    const weights = kinds.map((k) =>
      k === 'cut' ? 0.0002 : k === 'pause' ? RECAP_SHORT_PAUSE_WEIGHT : 1.0,
    );
    let weightedTotal = 0;
    for (let i = 0; i < spanCount; i++) weightedTotal += weights[i]! * dts[i]!;
    if (weightedTotal <= 1e-9) return null;

    const realMsArr = new Array<number>(spanCount + 1);
    const rideMsArr = new Array<number>(spanCount + 1);
    realMsArr[0] = activeFrameTimes[0]!;
    rideMsArr[0] = 0;
    let acc = 0;
    for (let i = 0; i < spanCount; i++) {
      acc += ((weights[i]! * dts[i]!) / weightedTotal) * rideDurationMs;
      realMsArr[i + 1] = activeFrameTimes[i + 1]!;
      rideMsArr[i + 1] = i === spanCount - 1 ? rideDurationMs : acc;
    }
    return { realMs: realMsArr, rideMs: rideMsArr };
  })();

  const rideMsForRealTime = (realT: number): number => {
    if (rideStartRealMs === null || rideEndRealMs === null || realDurationMs <= 0) return 0;
    const clampedT = Math.min(rideEndRealMs, Math.max(rideStartRealMs, realT));
    if (timeWarpTable) {
      return interpolatePiecewise(timeWarpTable.realMs, timeWarpTable.rideMs, clampedT);
    }
    return ((clampedT - rideStartRealMs) / realDurationMs) * rideDurationMs;
  };

  // 焦點車手的里程序列（團體版用領先集團或領騎人集團序列）
  const focusTrack = data.focusRiderId ? tracks.find((t) => t.meta.id === data.focusRiderId) ?? null : null;
  const distSeriesForPhotos: { t: number; distM: number }[] = focusTrack
    ? focusTrack.samples
        .filter((s): s is RiderSample & { routeDistM: number } => s.routeDistM !== null)
        .map((s) => ({ t: s.t, distM: s.routeDistM }))
    : leaderDistSeries;

  // 計算每張照片的插入時刻
  interface ScheduledDraft {
    photo: RecapPhoto;
    originalIndex: number;
    matchedBy: 'routeDist' | 'takenAt' | 'unmatched';
    rideMs: number;
    realTimeMs: number | null;
  }

  const drafts: ScheduledDraft[] = data.photos.map((photo, originalIndex) => {
    // 1. 有 routeDistM 時，以焦點車手（或領騎／領先集團）第一次到達該里程的時間
    if (rideDurationMs > 0 && photo.routeDistM !== null && distSeriesForPhotos.length > 0) {
      const hitT = firstReachDistTime(distSeriesForPhotos, photo.routeDistM);
      if (hitT !== null && rideStartRealMs !== null) {
        const clampedT = Math.min(rideEndRealMs!, Math.max(rideStartRealMs, hitT));
        const rideMs = rideMsForRealTime(clampedT);
        return { photo, originalIndex, matchedBy: 'routeDist', rideMs, realTimeMs: clampedT };
      }
    }
    // 2. 沒有 routeDistM（或對不到里程）時，用 takenAt（需落在活動軌跡時間內）
    if (
      rideDurationMs > 0 &&
      photo.takenAt !== null &&
      rideStartRealMs !== null &&
      rideEndRealMs !== null &&
      photo.takenAt >= rideStartRealMs &&
      photo.takenAt <= rideEndRealMs
    ) {
      const rideMs = rideMsForRealTime(photo.takenAt);
      return { photo, originalIndex, matchedBy: 'takenAt', rideMs, realTimeMs: photo.takenAt };
    }
    // 3. 兩者都對不上：在終點前依序顯示
    return {
      photo,
      originalIndex,
      matchedBy: 'unmatched',
      rideMs: rideDurationMs,
      realTimeMs: rideEndRealMs,
    };
  });

  // 依 rideMs 穩定排序（同一個時刻或同為對不上的照片，維持原順序）
  drafts.sort((a, b) => a.rideMs - b.rideMs || a.originalIndex - b.originalIndex);

  // 建構分段時間軸
  const segments: TimelineSegment[] = [];
  const photoSchedule: RecapPhotoScheduleItem[] = [];
  let curTimelineMs = 0;
  let curRideMs = 0;

  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i]!;
    if (d.rideMs > curRideMs) {
      const span = d.rideMs - curRideMs;
      segments.push({
        kind: 'ride',
        startMs: curTimelineMs,
        endMs: curTimelineMs + span,
        rideStartMs: curRideMs,
        rideEndMs: d.rideMs,
      });
      curTimelineMs += span;
      curRideMs = d.rideMs;
    }
    const photoStart = curTimelineMs;
    const photoEnd = photoStart + RECAP_PHOTO_PAUSE_MS;
    segments.push({
      kind: 'photo',
      startMs: photoStart,
      endMs: photoEnd,
      rideMs: d.rideMs,
      photo: d.photo,
      photoIndex: i,
    });
    photoSchedule.push({
      photo: d.photo,
      matchedBy: d.matchedBy,
      rideMs: d.rideMs,
      realTimeMs: d.realTimeMs,
      timelineStartMs: photoStart,
      timelineEndMs: photoEnd,
    });
    curTimelineMs = photoEnd;
  }

  if (rideDurationMs > curRideMs) {
    const span = rideDurationMs - curRideMs;
    segments.push({
      kind: 'ride',
      startMs: curTimelineMs,
      endMs: curTimelineMs + span,
      rideStartMs: curRideMs,
      rideEndMs: rideDurationMs,
    });
    curTimelineMs += span;
  }

  const finishStartMs = curTimelineMs;
  const statsStartMs = finishStartMs + RECAP_FINISH_ORBIT_MS;
  const durationMs = statsStartMs + RECAP_STATS_CARD_MS;

  segments.push({ kind: 'finish', startMs: finishStartMs, endMs: statsStartMs });
  segments.push({ kind: 'stats', startMs: statsStartMs, endMs: durationMs });

  const realTimeForRideMs = (rideMs: number): number | null => {
    if (rideStartRealMs === null || rideEndRealMs === null) return null;
    if (rideDurationMs <= 0 || realDurationMs <= 0) return rideStartRealMs;
    const clampedRideMs = Math.min(rideDurationMs, Math.max(0, rideMs));
    if (timeWarpTable) {
      return interpolatePiecewise(timeWarpTable.rideMs, timeWarpTable.realMs, clampedRideMs);
    }
    const k = clampedRideMs / rideDurationMs;
    return rideStartRealMs + realDurationMs * k;
  };

  /** 某真實時間點所有車手狀態 */
  const ridersAtRealTime = (realTimeMs: number | null): RecapRiderFrameState[] => {
    if (realTimeMs === null) return [];
    const out: RecapRiderFrameState[] = [];
    for (const track of tracks) {
      const st = sampleRiderTrack(track, realTimeMs, routePoints, trailWindowMs, track.meta.id === data.focusRiderId);
      if (st) out.push(st);
    }
    return out;
  };

  /** 決定單一真實時間點鏡頭應追蹤的目標框 */
  const rawCameraFrameAt = (realTimeMs: number | null): { center: GeoTarget; rangeM: number } | null => {
    const rs = ridersAtRealTime(realTimeMs);
    if (rs.length === 0) return null;

    let selected: RecapRiderFrameState[];
    if (data.focusRiderId) {
      const focus = rs.find((r) => r.id === data.focusRiderId);
      selected = focus ? [focus] : rs;
    } else {
      // 團體版：排除 trackingPaused／離線車手干擾；有指定領騎人且在線時追蹤領騎人集團，否則追蹤領先集團
      const online = rs.filter((r) => r.online);
      const pool = online.length > 0 ? online : rs;
      const leaderRider = configuredLeaderId
        ? pool.find((r) => r.id === configuredLeaderId)
        : undefined;

      if (leaderRider) {
        if (leaderRider.routeDistM !== null) {
          const nearLeader = pool.filter(
            (r) =>
              r.routeDistM !== null &&
              Math.abs(r.routeDistM - leaderRider.routeDistM!) <= LEAD_GROUP_GAP_M,
          );
          selected = nearLeader.length > 0 ? nearLeader : [leaderRider];
        } else {
          const nearLeader = pool.filter((r) => haversineM(r, leaderRider) <= LEAD_GROUP_GAP_M);
          selected = nearLeader.length > 0 ? nearLeader : [leaderRider];
        }
      } else {
        const withDist = pool.filter((r) => r.routeDistM !== null);
        if (withDist.length > 0) {
          let maxDist = -Infinity;
          for (const r of withDist) if (r.routeDistM! > maxDist) maxDist = r.routeDistM!;
          selected = withDist.filter((r) => maxDist - r.routeDistM! <= LEAD_GROUP_GAP_M);
        } else {
          selected = pool;
        }
      }
    }

    const targets: GeoTarget[] = selected.map((r) => ({
      lat: r.lat,
      lng: r.lng,
      heightM: r.eleM ?? 0,
      headingDeg: r.headingDeg,
    }));
    return frameTargets(targets, DEFAULT_FOLLOW.rangeM);
  };

  // 終點座標：優先路線終點 → 焦點車手最後位置 → 最後影格車手中心 → 最後一張照片 → 預設點
  const finishPoint = (() => {
    if (routePoints && routePoints.length >= 2) {
      const last = routePoints[routePoints.length - 1]!;
      return { lat: last.lat, lng: last.lng, eleM: last.eleM };
    }
    if (focusTrack && focusTrack.samples.length > 0) {
      const last = focusTrack.samples[focusTrack.samples.length - 1]!;
      return { lat: last.lat, lng: last.lng, eleM: null };
    }
    if (rideEndRealMs !== null) {
      const endFrame = rawCameraFrameAt(rideEndRealMs);
      if (endFrame) return { lat: endFrame.center.lat, lng: endFrame.center.lng, eleM: null };
    }
    if (data.photos.length > 0) {
      const lastPhoto = data.photos[data.photos.length - 1]!;
      return { lat: lastPhoto.lat, lng: lastPhoto.lng, eleM: null };
    }
    return FALLBACK_POINT;
  })();

  /** 計算平滑且確定性的追蹤鏡頭種子（對稱時間窗加權，避免 GPS 與髮夾彎瞬間甩動） */
  const smoothFollowSeedAt = (realTimeMs: number | null): RecapCameraPoseSeed => {
    if (realTimeMs === null || rideStartRealMs === null || rideEndRealMs === null) {
      return {
        lat: finishPoint.lat,
        lng: finishPoint.lng,
        eleM: finishPoint.eleM,
        headingDeg: 0,
        rangeM: DEFAULT_FOLLOW.rangeM,
        pitchDeg: DEFAULT_FOLLOW.pitchDeg,
      };
    }

    const stepMs = realDurationMs > 0 ? Math.max(1000, realDurationMs * 0.005) : 0;
    let latSum = 0;
    let lngSum = 0;
    let eleSum = 0;
    let eleWeight = 0;
    let rangeSum = 0;
    let totalWeight = 0;
    const headings: (number | null)[] = [];

    for (let i = 0; i < SMOOTH_OFFSETS.length; i++) {
      const offset = SMOOTH_OFFSETS[i]!;
      const w = SMOOTH_WEIGHTS[i]!;
      const sampleT = Math.min(rideEndRealMs, Math.max(rideStartRealMs, realTimeMs + offset * stepMs));
      const framed = rawCameraFrameAt(sampleT);
      if (!framed) continue;
      latSum += framed.center.lat * w;
      lngSum += framed.center.lng * w;
      rangeSum += framed.rangeM * w;
      totalWeight += w;
      if (Number.isFinite(framed.center.heightM)) {
        eleSum += framed.center.heightM * w;
        eleWeight += w;
      }
      headings.push(framed.center.headingDeg);
    }

    if (totalWeight <= 0) {
      return {
        lat: finishPoint.lat,
        lng: finishPoint.lng,
        eleM: finishPoint.eleM,
        headingDeg: 0,
        rangeM: DEFAULT_FOLLOW.rangeM,
        pitchDeg: DEFAULT_FOLLOW.pitchDeg,
      };
    }

    return {
      lat: latSum / totalWeight,
      lng: lngSum / totalWeight,
      eleM: eleWeight > 0 ? eleSum / eleWeight : null,
      headingDeg: circularMeanDeg(headings) ?? 0,
      rangeM: rangeSum / totalWeight,
      pitchDeg: DEFAULT_FOLLOW.pitchDeg,
    };
  };

  // 預先算好進入終點盤旋前的鏡頭姿態
  const endFollowSeed = smoothFollowSeedAt(rideEndRealMs);

  const stateAt = (rawMs: number): RecapTimelineState => {
    const ms = Number.isFinite(rawMs) ? Math.min(durationMs, Math.max(0, rawMs)) : 0;
    const seg = findSegment(segments, ms);

    if (seg.kind === 'ride') {
      const segSpan = seg.endMs - seg.startMs;
      const k = segSpan > 0 ? Math.min(1, Math.max(0, (ms - seg.startMs) / segSpan)) : 1;
      const rideMs = seg.rideStartMs + (seg.rideEndMs - seg.rideStartMs) * k;
      const rideProgress = rideDurationMs > 0 ? Math.min(1, Math.max(0, rideMs / rideDurationMs)) : 1;
      const realTimeMs = realTimeForRideMs(rideMs);
      const riders = ridersAtRealTime(realTimeMs);
      const seed = smoothFollowSeedAt(realTimeMs);
      return {
        ms,
        phase: 'ride',
        phaseProgress: rideProgress,
        rideProgress,
        realTimeMs,
        riders,
        activePhoto: null,
        camera: {
          ...seed,
          kind: 'follow',
          orbitProgress: 0,
          orbitStartPose: null,
        },
        fireworksElapsedMs: null,
        statsProgress: null,
      };
    }

    if (seg.kind === 'photo') {
      const progress = Math.min(1, Math.max(0, (ms - seg.startMs) / RECAP_PHOTO_PAUSE_MS));
      const rideProgress = rideDurationMs > 0 ? Math.min(1, Math.max(0, seg.rideMs / rideDurationMs)) : 1;
      const realTimeMs = realTimeForRideMs(seg.rideMs);
      const riders = ridersAtRealTime(realTimeMs);
      const seed = smoothFollowSeedAt(realTimeMs);
      return {
        ms,
        phase: 'photo',
        phaseProgress: progress,
        rideProgress,
        realTimeMs,
        riders,
        activePhoto: {
          photo: seg.photo,
          progress,
          index: seg.photoIndex,
          total: photoSchedule.length,
        },
        camera: {
          ...seed,
          kind: 'follow',
          orbitProgress: 0,
          orbitStartPose: null,
        },
        fireworksElapsedMs: null,
        statsProgress: null,
      };
    }

    if (seg.kind === 'finish') {
      const elapsed = Math.min(RECAP_FINISH_ORBIT_MS, Math.max(0, ms - finishStartMs));
      const progress = elapsed / RECAP_FINISH_ORBIT_MS;
      const riders = ridersAtRealTime(rideEndRealMs);
      return {
        ms,
        phase: 'finish',
        phaseProgress: progress,
        rideProgress: 1,
        realTimeMs: rideEndRealMs,
        riders,
        activePhoto: null,
        camera: {
          lat: finishPoint.lat,
          lng: finishPoint.lng,
          eleM: finishPoint.eleM,
          headingDeg: (endFollowSeed.headingDeg + progress * 360) % 360,
          rangeM: 1000,
          pitchDeg: -32,
          kind: 'orbit',
          orbitProgress: progress,
          orbitStartPose: endFollowSeed,
        },
        fireworksElapsedMs: elapsed,
        statsProgress: null,
      };
    }

    // stats
    const statsElapsed = Math.min(RECAP_STATS_CARD_MS, Math.max(0, ms - statsStartMs));
    const statsProgress = statsElapsed / RECAP_STATS_CARD_MS;
    const riders = ridersAtRealTime(rideEndRealMs);
    return {
      ms,
      phase: 'stats',
      phaseProgress: statsProgress,
      rideProgress: 1,
      realTimeMs: rideEndRealMs,
      riders,
      activePhoto: null,
      camera: {
        lat: finishPoint.lat,
        lng: finishPoint.lng,
        eleM: finishPoint.eleM,
        headingDeg: endFollowSeed.headingDeg,
        rangeM: 1000,
        pitchDeg: -32,
        kind: 'orbit',
        orbitProgress: 1,
        orbitStartPose: endFollowSeed,
      },
      fireworksElapsedMs: null,
      statsProgress,
    };
  };

  return {
    durationMs,
    rideDurationMs,
    rideStartRealMs,
    rideEndRealMs,
    compressionRatio,
    finishStartMs,
    statsStartMs,
    finishPoint,
    photoSchedule,
    stateAt,
  };
}
