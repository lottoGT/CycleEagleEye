/**
 * 個人成績的純計算：最佳平均功率、移動時間、爬升。沒有 I/O，方便測試。
 */
import {
  elevationGainAtDist,
  RECAP_BEST_POWER_WINDOWS_S,
  type PowerSource,
  type RiderEffort,
  type RoutePoint,
} from '@cgel/shared';

/** 速度低於這個值算停車，不計入移動時間 */
export const MOVING_SPEED_KPH_MIN = 2;
/** 相鄰兩筆樣本間隔超過這麼久視為斷訊：功率序列要切段、移動時間不計 */
export const RECAP_MAX_SAMPLE_GAP_MS = 30_000;
/** 路線終點前這麼多公尺內算抵達終點（GPS 誤差與路線端點略有出入） */
export const FINISH_WITHIN_M = 50;
/** 裝置海拔的爬升計算：累積上升超過這個值才算數，濾掉氣壓計與 GPS 雜訊 */
export const ELEVATION_HYSTERESIS_M = 3;

export interface EffortSample {
  t: number;
  powerW: number | null;
  powerEstimated: boolean;
  speedKph: number | null;
  routeDistM: number | null;
  riddenM: number;
  eleM: number | null;
  lat?: number | null;
  lng?: number | null;
}

export interface PowerSecond {
  w: number;
  /** 這一秒的功率是估算值（不是功率計量測值） */
  est: boolean;
}

/** 每秒一筆（前值保持）、遇到超過 RECAP_MAX_SAMPLE_GAP_MS 的空檔就切段，回傳各段的每秒功率與來源（量測／估算） */
export function powerSecondSegments(
  samples: readonly { t: number; powerW: number | null; powerEstimated?: boolean }[],
): PowerSecond[][] {
  const runs: { t: number; w: number; est: boolean }[][] = [];
  let run: { t: number; w: number; est: boolean }[] = [];
  for (const s of samples) {
    if (s.powerW === null) continue;
    const prev = run[run.length - 1];
    if (prev && s.t - prev.t > RECAP_MAX_SAMPLE_GAP_MS) {
      runs.push(run);
      run = [];
    }
    run.push({ t: s.t, w: s.powerW, est: s.powerEstimated === true });
  }
  if (run.length > 0) runs.push(run);
  return runs.map((r) => {
    const t0 = r[0]!.t;
    const n = Math.floor((r[r.length - 1]!.t - t0) / 1000) + 1;
    const out: PowerSecond[] = [];
    let k = 0;
    for (let sec = 0; sec < n; sec++) {
      const at = t0 + sec * 1000;
      while (k + 1 < r.length && r[k + 1]!.t <= at) k++;
      out.push({ w: r[k]!.w, est: r[k]!.est });
    }
    return out;
  });
}

/** 每秒一筆（前值保持）、遇到超過 RECAP_MAX_SAMPLE_GAP_MS 的空檔就切段，回傳各段的每秒功率 */
export function powerSegments(samples: readonly { t: number; powerW: number | null }[]): number[][] {
  return powerSecondSegments(samples).map((seg) => seg.map((s) => s.w));
}

export interface BestWindow {
  watts: number;
  /** 最佳視窗裡有任何一秒是估算值：只有量測值的視窗是 false。不是「整場有沒有估算」 */
  estimated: boolean;
}

/**
 * 長度 window 秒的最佳滑動平均，以及這個最佳視窗是不是用到估算值。
 * 平手時優先採用全是量測值的視窗。（T-29-11：Karoo 功率計量測的車手整場只有 2 秒估算值，
 * 不能因此把整份成績標「估」。）
 */
export function bestWindow(segs: readonly (readonly PowerSecond[])[], window: number): BestWindow | null {
  let best: BestWindow | null = null;
  for (const seg of segs) {
    if (seg.length < window) continue;
    let sum = 0;
    let est = 0;
    for (let i = 0; i < window; i++) {
      sum += seg[i]!.w;
      if (seg[i]!.est) est++;
    }
    const consider = () => {
      const cand = { watts: sum / window, estimated: est > 0 };
      if (best === null || cand.watts > best.watts + 1e-9 || (Math.abs(cand.watts - best.watts) <= 1e-9 && best.estimated && !cand.estimated)) {
        best = cand;
      }
    };
    consider();
    for (let i = window; i < seg.length; i++) {
      sum += seg[i]!.w - seg[i - window]!.w;
      est += (seg[i]!.est ? 1 : 0) - (seg[i - window]!.est ? 1 : 0);
      consider();
    }
  }
  return best;
}

/** 一段每秒序列裡，長度 window 的最大滑動平均；不夠長回 null */
export function bestAverage(seg: readonly number[], window: number): number | null {
  if (seg.length < window) return null;
  let sum = 0;
  for (let i = 0; i < window; i++) sum += seg[i]!;
  let best = sum;
  for (let i = window; i < seg.length; i++) {
    sum += seg[i]! - seg[i - window]!;
    if (sum > best) best = sum;
  }
  return best / window;
}

export function bestPowers(samples: readonly { t: number; powerW: number | null }[]): RiderEffort['bestPowerW'] {
  const segs = powerSegments(samples);
  const out: Record<string, number | null> = {};
  for (const w of RECAP_BEST_POWER_WINDOWS_S) {
    let best: number | null = null;
    for (const seg of segs) {
      const v = bestAverage(seg, w);
      if (v !== null && (best === null || v > best)) best = v;
    }
    out[String(w)] = best === null ? null : Math.round(best);
  }
  return out as RiderEffort['bestPowerW'];
}

/**
 * 成績卡顯示的功率來源：看實際列出的最佳視窗（CP1 / CP3 / CP5 / CP20）用到的是量測值還是估算值。
 * 全是量測 → meter、全是估算 → estimated、兩者都有 → mixed；沒有任何視窗就退回整場的判斷。
 */
export function powerSourceOfBestWindows(samples: readonly Pick<EffortSample, 't' | 'powerW' | 'powerEstimated'>[]): PowerSource {
  const segs = powerSecondSegments(samples);
  let meter = false;
  let est = false;
  for (const w of RECAP_BEST_POWER_WINDOWS_S) {
    const b = bestWindow(segs, w);
    if (!b) continue;
    if (b.estimated) est = true;
    else meter = true;
  }
  if (!meter && !est) return powerSourceOf(samples);
  return meter && est ? 'mixed' : meter ? 'meter' : 'estimated';
}

export function powerSourceOf(samples: readonly Pick<EffortSample, 'powerW' | 'powerEstimated'>[]): PowerSource {
  let meter = false;
  let est = false;
  for (const s of samples) {
    if (s.powerW === null) continue;
    if (s.powerEstimated) est = true;
    else meter = true;
  }
  return meter && est ? 'mixed' : meter ? 'meter' : est ? 'estimated' : 'none';
}

/** 移動時間：相鄰樣本間隔在斷訊上限內、且速度（取後一筆，沒有就用前一筆）不低於門檻的時間總和。完全沒有速度資料為 null */
export function movingTimeMs(samples: readonly Pick<EffortSample, 't' | 'speedKph'>[]): number | null {
  if (samples.length < 2 || samples.every((s) => s.speedKph === null)) return null;
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    const dt = b.t - a.t;
    if (dt <= 0 || dt > RECAP_MAX_SAMPLE_GAP_MS) continue;
    const v = b.speedKph ?? a.speedKph;
    if (v !== null && v >= MOVING_SPEED_KPH_MIN) total += dt;
  }
  return total;
}

/** 路線海拔剖面累計爬升到 distM 為止（與 routeStats 共用 10 m 遲滯）；剖面沒有海拔回 null */
export function routeGainTo(points: readonly RoutePoint[], distM: number): number | null {
  const gain = elevationGainAtDist(points, distM);
  return gain === null ? null : Math.round(gain);
}

/** 裝置海拔的累計爬升，加上遲滯避免雜訊被累加；沒有任何海拔回 null */
export function deviceGain(samples: readonly Pick<EffortSample, 'eleM'>[]): number | null {
  let ref: number | null = null;
  let gain = 0;
  for (const s of samples) {
    if (s.eleM === null) continue;
    if (ref === null) {
      ref = s.eleM;
      continue;
    }
    if (s.eleM - ref >= ELEVATION_HYSTERESIS_M) {
      gain += s.eleM - ref;
      ref = s.eleM;
    } else if (s.eleM < ref) {
      ref = s.eleM;
    }
  }
  return ref === null ? null : Math.round(gain);
}

export interface EffortInput {
  riderId: string;
  samples: readonly EffortSample[];
  route: readonly RoutePoint[] | null;
  /** 抵達終點的時間（epoch ms），由整場資料算出；沒有為 null */
  finishedAt: number | null;
  finishRank: number | null;
}

export function computeEffort(input: EffortInput): RiderEffort {
  const { samples, route } = input;
  const base = {
    riderId: input.riderId,
    finishRank: input.finishRank,
    finishedAt: input.finishedAt,
  };
  if (samples.length === 0) {
    return {
      ...base,
      distanceM: null,
      elevationGainM: null,
      elapsedMs: null,
      movingMs: null,
      avgMovingSpeedKph: null,
      bestPowerW: bestPowers([]),
      powerSource: 'none',
    };
  }
  const last = samples[samples.length - 1]!;
  const routeDists = samples.map((s) => s.routeDistM).filter((v): v is number => v !== null);
  const maxRouteDist = routeDists.length > 0 ? Math.max(...routeDists) : null;
  const onRoute = route !== null && maxRouteDist !== null;
  const distanceM = onRoute ? Math.round(maxRouteDist) : Math.round(last.riddenM);
  const elevationGainM = onRoute ? routeGainTo(route, maxRouteDist) : deviceGain(samples);
  const movingMs = movingTimeMs(samples);
  const elapsedMs = samples.length >= 2 ? last.t - samples[0]!.t : null;
  // 平均移動速度用實際騎過的距離（累計移動距離），不是路線里程，避免繞路或抄捷徑時失真；
  // 累計移動距離是 0（例如採樣間隔太大被過濾）時退回用 distanceM
  const speedBasisM = last.riddenM > 0 ? last.riddenM : distanceM;
  const avgMovingSpeedKph =
    movingMs !== null && movingMs > 0 && speedBasisM > 0
      ? Math.round((speedBasisM / (movingMs / 1000)) * 3.6 * 10) / 10
      : null;
  return {
    ...base,
    distanceM,
    elevationGainM,
    elapsedMs,
    movingMs,
    avgMovingSpeedKph,
    bestPowerW: bestPowers(samples),
    powerSource: powerSourceOfBestWindows(samples),
  };
}
