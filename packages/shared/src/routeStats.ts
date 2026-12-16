/**
 * 路線的純計算：累積里程、平滑坡度、爬升 / 下降。server 建立路線時用，前端也可以拿來即時預估。
 * 不依賴 Node 或 DOM。
 */
import { haversineM } from './geo.js';
import type { RoutePoint } from './schemas.js';

export interface RawPoint {
  lat: number;
  lng: number;
  /** null = 來源沒有海拔，不可補假值 */
  eleM: number | null;
}

/** 坡度以「前後各 GRADE_HALF_WINDOW_M」的海拔差計算，避免 SRTM 相鄰點的雜訊造成鋸齒 */
export const GRADE_HALF_WINDOW_M = 50;
/** 坡度上下限（%）。超過的值幾乎都是資料雜訊 */
export const GRADE_LIMIT_PCT = 30;
/** 爬升 / 下降的遲滯門檻（公尺）：海拔要持續往同一方向變化超過這個值才計入。
 * 10 m 是對照 BRouter 的 filtered ascend 調的：埔里→武嶺 5 m 門檻得 3645 m（山區 SRTM 雜訊），10 m 得 3342 m，BRouter 3219 m */
export const ELEVATION_HYSTERESIS_M = 10;

const round = (v: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * 把原始座標串成 RoutePoint：去掉連續重複點、累積里程、計算坡度。
 * 座標取到小數 6 位（約 0.1 m），海拔取到 0.1 m。
 */
export function buildRoutePoints(raw: readonly RawPoint[]): RoutePoint[] {
  const points: RoutePoint[] = [];
  let dist = 0;
  for (const p of raw) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    const lat = round(p.lat, 6);
    const lng = round(p.lng, 6);
    const eleM = p.eleM != null && Number.isFinite(p.eleM) ? round(p.eleM, 1) : null;
    const prev = points[points.length - 1];
    if (prev) {
      if (prev.lat === lat && prev.lng === lng) {
        // 重複點：保留有海拔的那個
        if (prev.eleM == null && eleM != null) prev.eleM = eleM;
        continue;
      }
      dist += haversineM(prev, { lat, lng });
    }
    points.push({ lat, lng, eleM, distM: round(dist, 1), gradePct: 0 });
  }
  applyGrades(points);
  return points;
}

/**
 * 依里程內插某個位置的海拔。只在兩個都有海拔的點之間內插；
 * 找不到就回 null。`hint` 是搜尋起點的索引，讓連續呼叫維持 O(n)。
 */
function eleAtDist(points: readonly RoutePoint[], d: number, hint: number): { ele: number | null; idx: number } {
  let i = Math.max(0, Math.min(hint, points.length - 1));
  while (i > 0 && (points[i] as RoutePoint).distM > d) i--;
  while (i < points.length - 1 && (points[i + 1] as RoutePoint).distM <= d) i++;
  const a = points[i] as RoutePoint;
  const b = points[i + 1];
  if (!b || d <= a.distM) return { ele: a.eleM, idx: i };
  if (a.eleM == null || b.eleM == null) return { ele: null, idx: i };
  const span = b.distM - a.distM;
  const t = span > 0 ? (d - a.distM) / span : 0;
  return { ele: a.eleM + (b.eleM - a.eleM) * t, idx: i };
}

/**
 * 坡度：在里程上取 [d - W, d + W] 兩端的內插海拔相減。
 * 用里程內插而不是相鄰點，所以 BRouter 在直線路段相距數百公尺的點也能得到合理的值。
 * 沒有海拔的點坡度為 0（契約要求是數字，前端不應把無海拔路線的坡度當真）。
 */
export function applyGrades(points: RoutePoint[], halfWindowM = GRADE_HALF_WINDOW_M): void {
  if (points.length === 0) return;
  const total = (points[points.length - 1] as RoutePoint).distM;
  let backHint = 0;
  let fwdHint = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i] as RoutePoint;
    if (p.eleM == null) {
      p.gradePct = 0;
      continue;
    }
    const d0 = Math.max(0, p.distM - halfWindowM);
    const d1 = Math.min(total, p.distM + halfWindowM);
    const back = eleAtDist(points, d0, backHint);
    const fwd = eleAtDist(points, d1, Math.max(fwdHint, i));
    backHint = back.idx;
    fwdHint = fwd.idx;
    const span = d1 - d0;
    if (back.ele == null || fwd.ele == null || span < 1) {
      p.gradePct = 0;
      continue;
    }
    const grade = ((fwd.ele - back.ele) / span) * 100;
    p.gradePct = round(Math.max(-GRADE_LIMIT_PCT, Math.min(GRADE_LIMIT_PCT, grade)), 1);
  }
}

/**
 * 爬升與下降，用遲滯門檻過濾雜訊：從參考海拔往同一方向變化超過門檻才計入並移動參考點。
 * 沒有海拔的點略過；整條都沒有海拔時兩者皆為 0。
 */
export function elevationGainLoss(
  points: readonly { eleM: number | null }[],
  thresholdM = ELEVATION_HYSTERESIS_M,
): { ascentM: number; descentM: number } {
  let ascent = 0;
  let descent = 0;
  let ref: number | null = null;
  for (const p of points) {
    if (p.eleM == null) continue;
    if (ref == null) {
      ref = p.eleM;
      continue;
    }
    const diff = p.eleM - ref;
    if (diff >= thresholdM) {
      ascent += diff;
      ref = p.eleM;
    } else if (-diff >= thresholdM) {
      descent += -diff;
      ref = p.eleM;
    }
  }
  return { ascentM: Math.round(ascent), descentM: Math.round(descent) };
}

export interface RouteStats {
  distanceM: number;
  ascentM: number;
  descentM: number;
  /** 沒有任何海拔時為 null */
  minEleM: number | null;
  maxEleM: number | null;
}

export function routeStats(points: readonly RoutePoint[]): RouteStats {
  const last = points[points.length - 1];
  let min: number | null = null;
  let max: number | null = null;
  for (const p of points) {
    if (p.eleM == null) continue;
    if (min == null || p.eleM < min) min = p.eleM;
    if (max == null || p.eleM > max) max = p.eleM;
  }
  return {
    distanceM: last ? Math.round(last.distM) : 0,
    ...elevationGainLoss(points),
    minEleM: min,
    maxEleM: max,
  };
}

/** 路線是否有任何海拔資料 */
export function hasElevation(points: readonly { eleM: number | null }[]): boolean {
  return points.some((p) => p.eleM != null);
}

/** 路線上的里程區間（公尺） */
export interface ElevationSpan {
  startM: number;
  endM: number;
}

/** 去尖刺中位數濾波的半視窗（公尺）：前後各 30 m，總寬約 60 m */
export const DESPIKE_MEDIAN_HALF_WINDOW_M = 30;
/** 去尖刺坡度上限（%）：超過視為 DEM 懸崖跳點 */
export const DESPIKE_MAX_GRADE_PCT = GRADE_LIMIT_PCT;
/** 去尖刺短距離垂直容許誤差（公尺）：避免密集採樣的 DEM 量化步階被誤判 */
export const DESPIKE_GRADE_TOLERANCE_M = 3;

export interface DespikeElevationOptions {
  /** 中位數濾波半視窗（公尺），預設 DESPIKE_MEDIAN_HALF_WINDOW_M */
  halfWindowM?: number;
  /** 坡度上限（%），預設 DESPIKE_MAX_GRADE_PCT */
  maxGradePct?: number;
  /** 垂直容許誤差（公尺），預設 DESPIKE_GRADE_TOLERANCE_M */
  toleranceM?: number;
}

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * 將指定里程區間（例如隧道段）內的海拔改成兩端洞口海拔之間的線性內插，回傳新陣列（不改輸入）。
 * - 重疊或相鄰的區間會先合併。
 * - 洞口取區間外最近且非 null 的點；任一端找不到時整段維持原值，不猜。
 * - 原本 eleM 為 null 的點維持 null，不補假值。
 * - 完成後重算坡度（applyGrades）。
 */
export function interpolateElevationSpans(
  points: readonly RoutePoint[],
  spans: readonly ElevationSpan[],
): RoutePoint[] {
  const out = points.map((p) => ({ ...p }));
  if (out.length === 0 || spans.length === 0) return out;

  const valid = spans
    .filter((s) => Number.isFinite(s.startM) && Number.isFinite(s.endM) && s.endM > s.startM)
    .sort((a, b) => a.startM - b.startM || a.endM - b.endM);
  if (valid.length === 0) return out;

  const merged: ElevationSpan[] = [];
  for (const s of valid) {
    const last = merged[merged.length - 1];
    if (last && s.startM <= last.endM) {
      last.endM = Math.max(last.endM, s.endM);
    } else {
      merged.push({ startM: s.startM, endM: s.endM });
    }
  }

  const inside = new Uint8Array(out.length);
  let si = 0;
  for (let i = 0; i < out.length; i++) {
    const d = out[i]!.distM;
    while (si < merged.length && merged[si]!.endM < d) si++;
    if (si < merged.length && d >= merged[si]!.startM && d <= merged[si]!.endM) {
      inside[i] = 1;
    }
  }

  let changed = false;
  let i = 0;
  while (i < out.length) {
    if (!inside[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < out.length && inside[j + 1]) j++;

    let leftIdx = -1;
    for (let k = i - 1; k >= 0; k--) {
      if (!inside[k] && out[k]!.eleM !== null) {
        leftIdx = k;
        break;
      }
    }
    let rightIdx = -1;
    for (let k = j + 1; k < out.length; k++) {
      if (!inside[k] && out[k]!.eleM !== null) {
        rightIdx = k;
        break;
      }
    }

    if (leftIdx !== -1 && rightIdx !== -1) {
      const left = out[leftIdx]!;
      const right = out[rightIdx]!;
      const d0 = left.distM;
      const e0 = left.eleM!;
      const d1 = right.distM;
      const e1 = right.eleM!;
      const span = d1 - d0;
      for (let k = i; k <= j; k++) {
        const pt = out[k]!;
        if (pt.eleM === null) continue;
        const t = span > 0 ? (pt.distM - d0) / span : 0;
        pt.eleM = round(e0 + (e1 - e0) * t, 1);
        changed = true;
      }
    }
    i = j + 1;
  }

  if (changed) applyGrades(out);
  return out;
}

/**
 * 去除 DEM 懸崖跳點與單點雜訊，回傳新陣列（不改輸入）：
 * 1. 先做距離視窗（預設前後各 30 m，寬約 60 m）中位數濾波；
 * 2. 再以雙向坡度上限（預設 GRADE_LIMIT_PCT = 30%，加上 3 m 短距容許誤差）抓出超限跳點，
 *    以相鄰可信點線性內插取代；
 * 3. eleM 為 null 的點維持 null，不補假值；完成後重算坡度（applyGrades）。
 */
export function despikeElevation(
  points: readonly RoutePoint[],
  opts: DespikeElevationOptions = {},
): RoutePoint[] {
  const halfWindowM = opts.halfWindowM ?? DESPIKE_MEDIAN_HALF_WINDOW_M;
  const maxGradePct = opts.maxGradePct ?? DESPIKE_MAX_GRADE_PCT;
  const toleranceM = opts.toleranceM ?? DESPIKE_GRADE_TOLERANCE_M;

  const n = points.length;
  if (n === 0) return [];

  // 1. 距離視窗中位數濾波
  let lo = 0;
  let hi = 0;
  const out: RoutePoint[] = points.map((p, i) => {
    if (p.eleM === null) return { ...p };
    const d = p.distM;
    while (lo < i && d - points[lo]!.distM > halfWindowM) lo++;
    while (hi + 1 < n && points[hi + 1]!.distM - d <= halfWindowM) hi++;
    const vals: number[] = [];
    for (let k = lo; k <= hi; k++) {
      const e = points[k]!.eleM;
      if (e !== null) vals.push(e);
    }
    return {
      ...p,
      eleM: vals.length >= 3 ? round(medianOf(vals), 1) : p.eleM,
    };
  });

  // 2. 雙向坡度上限濾除跳點，改以兩端可信點線性內插
  const validIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (out[i]!.eleM !== null) validIdx.push(i);
  }
  if (validIdx.length < 3) {
    applyGrades(out);
    return out;
  }

  const maxSlope = maxGradePct / 100;
  const withinLimit = (kA: number, kB: number) => {
    const a = out[validIdx[kA]!]!;
    const b = out[validIdx[kB]!]!;
    const dd = Math.max(1, Math.abs(b.distM - a.distM));
    return Math.abs(b.eleM! - a.eleM!) <= dd * maxSlope + toleranceM;
  };

  const lastK = validIdx.length - 1;
  const startK = !withinLimit(0, 1) && withinLimit(1, 2) ? 1 : 0;
  const endK = !withinLimit(lastK - 1, lastK) && withinLimit(lastK - 2, lastK - 1) ? lastK - 1 : lastK;

  const fwdKeep = new Uint8Array(validIdx.length);
  let anchor = startK;
  fwdKeep[anchor] = 1;
  for (let k = startK + 1; k <= lastK; k++) {
    if (withinLimit(anchor, k)) {
      fwdKeep[k] = 1;
      anchor = k;
    }
  }

  const bwdKeep = new Uint8Array(validIdx.length);
  anchor = endK;
  bwdKeep[anchor] = 1;
  for (let k = endK - 1; k >= 0; k--) {
    if (withinLimit(k, anchor)) {
      bwdKeep[k] = 1;
      anchor = k;
    }
  }

  const kept: number[] = [];
  for (let k = 0; k < validIdx.length; k++) {
    if (fwdKeep[k] && bwdKeep[k]) kept.push(validIdx[k]!);
  }

  if (kept.length >= 2) {
    for (let m = 0; m < kept.length - 1; m++) {
      const i0 = kept[m]!;
      const i1 = kept[m + 1]!;
      if (i1 - i0 <= 1) continue;
      const d0 = out[i0]!.distM;
      const e0 = out[i0]!.eleM!;
      const d1 = out[i1]!.distM;
      const e1 = out[i1]!.eleM!;
      const span = d1 - d0;
      for (let idx = i0 + 1; idx < i1; idx++) {
        const pt = out[idx]!;
        if (pt.eleM === null) continue;
        const t = span > 0 ? (pt.distM - d0) / span : 0;
        pt.eleM = round(e0 + (e1 - e0) * t, 1);
      }
    }
    if (startK > 0) {
      const firstKept = kept[0]!;
      const fillEle = out[firstKept]!.eleM!;
      for (let idx = 0; idx < firstKept; idx++) {
        if (out[idx]!.eleM !== null) out[idx]!.eleM = fillEle;
      }
    }
    if (endK < lastK) {
      const lastKept = kept[kept.length - 1]!;
      const fillEle = out[lastKept]!.eleM!;
      for (let idx = lastKept + 1; idx < n; idx++) {
        if (out[idx]!.eleM !== null) out[idx]!.eleM = fillEle;
      }
    }
  }

  applyGrades(out);
  return out;
}

/**
 * 每個點的累計正爬升（公尺），與 elevationGainLoss 使用完全相同的遲滯規則（預設 10 m）。
 * 最後一點經四捨五入後恆等於 elevationGainLoss(points, thresholdM).ascentM。
 */
export function cumulativeElevationGain(
  points: readonly { eleM: number | null }[],
  thresholdM = ELEVATION_HYSTERESIS_M,
): number[] {
  const out = new Array<number>(points.length);
  let ascent = 0;
  let ref: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const ele = points[i]!.eleM;
    if (ele != null) {
      if (ref == null) {
        ref = ele;
      } else {
        const diff = ele - ref;
        if (diff >= thresholdM) {
          ascent += diff;
          ref = ele;
        } else if (-diff >= thresholdM) {
          ref = ele;
        }
      }
    }
    out[i] = ascent;
  }
  return out;
}

/** 以預先算好的 cumulativeElevationGain 陣列，在指定里程線性內插累計爬升（O(log n)） */
export function sampleCumulativeGainAtDist(
  points: readonly { distM: number }[],
  cumGain: readonly number[],
  distM: number,
): number {
  const n = Math.min(points.length, cumGain.length);
  if (n === 0) return 0;
  if (distM <= points[0]!.distM) return cumGain[0]!;
  if (distM >= points[n - 1]!.distM) return cumGain[n - 1]!;

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const d0 = points[lo]!.distM;
  const d1 = points[hi]!.distM;
  const g0 = cumGain[lo]!;
  const g1 = cumGain[hi]!;
  const span = d1 - d0;
  if (span <= 1e-6) return g0;
  const t = Math.max(0, Math.min(1, (distM - d0) / span));
  return g0 + (g1 - g0) * t;
}

/**
 * 路線在指定里程 distM 為止的累計爬升（公尺），與 elevationGainLoss 共用遲滯門檻。
 * 路線完全沒有海拔資料時回傳 null，不造假。
 */
export function elevationGainAtDist(
  points: readonly { distM: number; eleM: number | null }[],
  distM: number,
  thresholdM = ELEVATION_HYSTERESIS_M,
): number | null {
  if (!hasElevation(points)) return null;
  const cum = cumulativeElevationGain(points, thresholdM);
  return sampleCumulativeGainAtDist(points, cum, distM);
}
