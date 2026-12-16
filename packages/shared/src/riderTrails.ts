/**
 * 自由騎與偏離路線時的車手歷史軌跡組裝（純函式，無 Node/DOM 相依）。
 *
 * 資料來源一律為 server 已套用隱私遮罩（起終點距離＋自訂隱私區）的 ReplayLog 與 RoomSnapshot：
 * - 進入觀戰室時用 trailHistoryFromReplay 載入歷史一次
 * - 之後每次收到即時快照用 appendSnapshotToTrailHistory 接在尾端
 * - buildRiderTrails 依排名模式（free 全段／route 只取偏離段）、斷點切段、最近里程裁切與抽稀產出可繪製折線
 */
import { haversineM, type LatLng } from './geo.js';
import type { RankingMode, ReplayLog, RoomSnapshot } from './schemas.js';

/** 兩筆定位間隔超過此時間（ms）就切斷軌跡，不以直線跨越斷線區間 */
export const TRAIL_GAP_MAX_MS = 2 * 60_000;
/** 兩筆定位相距超過此距離（m）就切斷軌跡，避免異常跳點或隱私遮罩跨距拉出假直線 */
export const TRAIL_GAP_MAX_M = 1_000;
/** 小於此距離（m）的相鄰位移視為靜止 GPS 飄移，不重複堆點 */
export const TRAIL_MIN_STEP_M = 3;
/** 靜止在線上時每間隔這段時間（ms）仍留一筆時間標記，避免停等紅燈／超商被誤判為斷線 */
export const TRAIL_STATIONARY_HEARTBEAT_MS = 30_000;
/** 單一車手預設點數上限，超過時以 Douglas–Peucker 抽稀 */
export const TRAIL_DEFAULT_MAX_POINTS = 2_000;
/** 手機版單一車手點數上限 */
export const TRAIL_MOBILE_MAX_POINTS = 800;
/** 手機版預設只保留最近 N 公尺的軌跡（15 km）以兼顧效能 */
export const TRAIL_MOBILE_MAX_DIST_M = 15_000;

export interface TrailSample extends LatLng {
  t: number;
  /** 投影到路線的里程（公尺）；偏離路線或無路線活動為 null */
  routeDistM: number | null;
}

export type TrailPoint = LatLng;
export type RiderTrailSegment = TrailPoint[];

export interface RiderTrail {
  riderId: string;
  /** 每段至少 2 點，已依斷點切開並完成抽稀 */
  segments: RiderTrailSegment[];
}

export interface RiderTrailHistory {
  eventId: string;
  byRider: Record<string, TrailSample[]>;
}

export function emptyTrailHistory(eventId: string): RiderTrailHistory {
  return { eventId, byRider: {} };
}

function isValidLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function shouldKeepSample(
  last: TrailSample | undefined,
  next: TrailSample,
  gapMaxMs: number,
  minStepM: number,
): boolean {
  if (!last) return true;
  if (next.t <= last.t) return false;
  if (next.t - last.t > gapMaxMs) return true;
  if ((last.routeDistM === null) !== (next.routeDistM === null)) return true;
  if (haversineM(last, next) >= minStepM) return true;
  if (next.t - last.t >= TRAIL_STATIONARY_HEARTBEAT_MS) return true;
  return false;
}

/** 將 server 回傳的 ReplayLog（已隱私過濾）轉成依車手分組的軌跡歷史 */
export function trailHistoryFromReplay(log: ReplayLog): RiderTrailHistory {
  const byRider: Record<string, TrailSample[]> = {};
  const frames = log.frames;
  // 若影格未排序則先排序，確保每條時間軸嚴格遞增
  let sorted = true;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i]!.t < frames[i - 1]!.t) {
      sorted = false;
      break;
    }
  }
  const ordered = sorted ? frames : [...frames].sort((a, b) => a.t - b.t);

  for (const frame of ordered) {
    if (!Number.isFinite(frame.t)) continue;
    for (const [riderId, lat, lng, routeDistM] of frame.p) {
      if (!isValidLatLng(lat, lng)) continue;
      let list = byRider[riderId];
      if (!list) {
        list = [];
        byRider[riderId] = list;
      }
      const sample: TrailSample = { t: frame.t, lat, lng, routeDistM };
      if (shouldKeepSample(list.at(-1), sample, TRAIL_GAP_MAX_MS, TRAIL_MIN_STEP_M)) {
        list.push(sample);
      }
    }
  }
  return { eventId: log.eventId, byRider };
}

/**
 * 將剛從 server 取得的歷史 ReplayLog 與目前畫面上已收到的即時點合併：
 * 以歷史為底，把時間晚於歷史尾端的即時點接回尾端，避免載入歷史期間遺失即時快照。
 */
export function mergeReplayIntoTrailHistory(
  current: RiderTrailHistory,
  replay: ReplayLog,
): RiderTrailHistory {
  const base = trailHistoryFromReplay(replay);
  if (current.eventId !== replay.eventId) return base;

  const byRider: Record<string, TrailSample[]> = { ...base.byRider };
  for (const [riderId, liveSamples] of Object.entries(current.byRider)) {
    if (liveSamples.length === 0) continue;
    const hist = byRider[riderId];
    if (!hist || hist.length === 0) {
      byRider[riderId] = [...liveSamples];
      continue;
    }
    const merged = [...hist];
    for (const s of liveSamples) {
      if (shouldKeepSample(merged.at(-1), s, TRAIL_GAP_MAX_MS, TRAIL_MIN_STEP_M)) {
        merged.push(s);
      }
    }
    byRider[riderId] = merged;
  }
  return { eventId: replay.eventId, byRider };
}

/**
 * 將即時快照中在線、非暫停追蹤的車手位置接到軌跡尾端。
 * 使用 st.lastSeenAt 作為時間戳：車手若在自訂隱私區內被 server 凍結，lastSeenAt 不前進，不會產生重複點。
 */
export function appendSnapshotToTrailHistory(
  history: RiderTrailHistory,
  snapshot: RoomSnapshot,
): { history: RiderTrailHistory; changed: boolean } {
  if (snapshot.eventId !== history.eventId) return { history, changed: false };

  let nextByRider: Record<string, TrailSample[]> | null = null;
  for (const st of snapshot.states) {
    if (!st.online || st.trackingPaused) continue;
    if (!isValidLatLng(st.lat, st.lng) || !Number.isFinite(st.lastSeenAt)) continue;
    const existing = history.byRider[st.riderId];
    const sample: TrailSample = {
      t: st.lastSeenAt,
      lat: st.lat,
      lng: st.lng,
      routeDistM: st.routeDistM,
    };
    if (!shouldKeepSample(existing?.at(-1), sample, TRAIL_GAP_MAX_MS, TRAIL_MIN_STEP_M)) continue;
    if (!nextByRider) nextByRider = { ...history.byRider };
    nextByRider[st.riderId] = existing ? [...existing, sample] : [sample];
  }

  if (!nextByRider) return { history, changed: false };
  return { history: { eventId: history.eventId, byRider: nextByRider }, changed: true };
}

function toLocal(p: TrailPoint, lat0: number, lng0: number): { x: number; y: number } {
  const cos = Math.cos((lat0 * Math.PI) / 180);
  return {
    x: (p.lng - lng0) * cos * 111_320,
    y: (p.lat - lat0) * 111_320,
  };
}

/**
 * 等矩形投影 + 遞迴 Douglas–Peucker（顯式堆疊）抽稀單段折線至最多 maxPoints 點。
 * 保留原始起終點與原始點物件，絕不內插或改動座標。
 */
export function thinTrailSegment<T extends TrailPoint>(points: readonly T[], maxPoints: number): T[] {
  if (!Number.isInteger(maxPoints) || maxPoints < 2) {
    throw new RangeError('maxPoints must be an integer >= 2');
  }
  const n = points.length;
  if (n <= maxPoints) return [...points];

  const lat0 = points[0]!.lat;
  const lng0 = points[0]!.lng;
  const xy = points.map((p) => toLocal(p, lat0, lng0));

  const score: number[] = new Array(n).fill(0);
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    if (hi - lo < 2) continue;
    // 同一段的基線只算一次。保留原運算順序，避免接近同分時改變抽稀結果。
    const a = xy[lo]!;
    const b = xy[hi]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    let m = -1;
    let best = 0;
    for (let k = lo + 1; k < hi; k++) {
      const p = xy[k]!;
      const d = len === 0
        ? Math.hypot(p.x - a.x, p.y - a.y)
        : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
      if (d > best) {
        best = d;
        m = k;
      }
    }
    if (m === -1) continue;
    if (score[m] === 0) score[m] = best;
    stack.push([m, hi], [lo, m]);
  }

  const interior = points
    .map((p, i) => ({ p, i, s: score[i]! }))
    .slice(1, n - 1)
    .sort((a, b) => b.s - a.s)
    .slice(0, maxPoints - 2)
    .sort((a, b) => a.i - b.i)
    .map((e) => e.p);

  return [points[0]!, ...interior, points[n - 1]!];
}

function selectSamplesForMode(
  samples: readonly TrailSample[],
  rankingMode: RankingMode,
): readonly TrailSample[] {
  if (samples.length < 2) return [];
  if (rankingMode === 'free') return samples;
  // 有路線且處於路線排名模式時：只畫「目前偏離路線」的車手自偏離起的那一段
  if (samples.at(-1)!.routeDistM !== null) return [];
  let lastOnRoute = -1;
  for (let i = samples.length - 2; i >= 0; i--) {
    if (samples[i]!.routeDistM !== null) {
      lastOnRoute = i;
      break;
    }
  }
  return lastOnRoute === -1 ? samples : samples.slice(lastOnRoute + 1);
}

interface SplitTrail {
  samples: readonly TrailSample[];
  completed: RiderTrailSegment[];
  // 斷線後只有一點也要留下，等下次快照接上第二點才畫。
  tail: RiderTrailSegment;
}

function splitIntoSegments(
  samples: readonly TrailSample[],
  gapMaxMs: number,
  gapMaxM: number,
  minStepM: number,
  previous?: SplitTrail,
): SplitTrail {
  // appendSnapshotToTrailHistory 保留原始點的物件身分。重抓遮罩歷史、倒帶或
  // 切換偏離段時，只有整個前綴仍相同才可續接，不能只比對首尾座標。
  const resume = previous && previous.samples.length <= samples.length &&
    previous.samples.every((sample, i) => sample === samples[i]) ? previous : null;
  const start = resume?.samples.length ?? 1;
  const completed = resume ? [...resume.completed] : [];
  let prev = samples[start - 1]!;
  let tail = resume ? [...resume.tail] : [{ lat: prev.lat, lng: prev.lng }];

  for (let i = start; i < samples.length; i++) {
    const cur = samples[i]!;
    if (cur.t - prev.t > gapMaxMs || haversineM(prev, cur) > gapMaxM) {
      if (tail.length >= 2) completed.push(tail);
      tail = [{ lat: cur.lat, lng: cur.lng }];
    } else if (haversineM(tail.at(-1)!, cur) >= minStepM) {
      tail.push({ lat: cur.lat, lng: cur.lng });
    }
    prev = cur;
  }
  return { samples, completed, tail };
}

/** 從尾端往回累加各段實際騎乘距離，只保留最近 maxRecentDistM 公尺內的點（不造假新座標） */
function trimRecentSegments(
  segments: readonly RiderTrailSegment[],
  maxRecentDistM: number,
): RiderTrailSegment[] {
  if (segments.length === 0 || maxRecentDistM <= 0) return [];
  let remaining = maxRecentDistM;
  const outReversed: RiderTrailSegment[] = [];

  for (let si = segments.length - 1; si >= 0 && remaining > 0; si--) {
    const seg = segments[si]!;
    if (seg.length < 2) continue;
    const keptRev: TrailPoint[] = [seg[seg.length - 1]!];
    for (let pi = seg.length - 2; pi >= 0; pi--) {
      const d = haversineM(seg[pi]!, seg[pi + 1]!);
      if (d > remaining) {
        remaining = 0;
        break;
      }
      remaining -= d;
      keptRev.push(seg[pi]!);
    }
    if (keptRev.length >= 2) {
      keptRev.reverse();
      outReversed.push(keptRev);
    }
  }

  outReversed.reverse();
  return outReversed;
}

/** 跨多段分配單一車手的總點數預算並抽稀，確保合計點數 <= maxPoints */
function thinRiderSegments(
  segments: readonly RiderTrailSegment[],
  maxPoints: number,
): RiderTrailSegment[] {
  if (segments.length === 0) return [];
  let total = 0;
  for (const s of segments) total += s.length;
  if (total <= maxPoints) return segments.map((s) => [...s]);

  // 每段至少需 2 點；若段數過多則保留最近的段
  const maxSegs = Math.max(1, Math.floor(maxPoints / 2));
  const kept = segments.length > maxSegs ? segments.slice(segments.length - maxSegs) : segments;

  const extraPool = maxPoints - kept.length * 2;
  const excessWeights = kept.map((s) => Math.max(0, s.length - 2));
  const totalExcess = excessWeights.reduce((a, b) => a + b, 0);

  const budgets = kept.map((_, i) =>
    totalExcess > 0 ? 2 + Math.floor((extraPool * excessWeights[i]!) / totalExcess) : 2,
  );
  let leftover = maxPoints - budgets.reduce((a, b) => a + b, 0);
  // 餘數優先補給尚有壓縮空間且原始點數較多的段
  const order = kept
    .map((s, i) => ({ i, rem: s.length - budgets[i]! }))
    .sort((a, b) => b.rem - a.rem);
  for (const entry of order) {
    if (leftover <= 0) break;
    if (entry.rem <= 0) continue;
    const add = Math.min(leftover, entry.rem);
    budgets[entry.i]! += add;
    leftover -= add;
  }

  return kept.map((seg, i) => thinTrailSegment(seg, Math.min(seg.length, budgets[i]!)));
}

export interface BuildRiderTrailsInput {
  history: RiderTrailHistory;
  rankingMode: RankingMode;
  /** 重播時裁切至 <= upToTime（ms）；直播時省略或 null */
  upToTime?: number | null;
  /** 若指定，只輸出名單內的車手 */
  riderIds?: readonly string[] | ReadonlySet<string> | null;
  maxPointsPerRider?: number;
  maxRecentDistM?: number | null;
  gapMaxMs?: number;
  gapMaxM?: number;
  minStepM?: number;
}

/** 依目前模式與效能上限，產出每位車手可繪製的軌跡折線段 */
export function buildRiderTrails(input: BuildRiderTrailsInput): RiderTrail[] {
  return createRiderTrailBuilder(input)(input.history, input.upToTime);
}

type TrailOptions = Omit<BuildRiderTrailsInput, 'history' | 'upToTime'>;

/** 每個檢視器以固定選項建立一份，只快取上一輪。輸入歷史與回傳的折線須視為不可變。 */
export function createRiderTrailBuilder(options: TrailOptions) {
  const {
    rankingMode,
    riderIds = null,
    maxPointsPerRider = TRAIL_DEFAULT_MAX_POINTS,
    maxRecentDistM = null,
    gapMaxMs = TRAIL_GAP_MAX_MS,
    gapMaxM = TRAIL_GAP_MAX_M,
    minStepM = TRAIL_MIN_STEP_M,
  } = options;

  if (!Number.isInteger(maxPointsPerRider) || maxPointsPerRider < 2) {
    throw new RangeError('maxPointsPerRider must be an integer >= 2');
  }

  const allowSet =
    riderIds == null ? null : riderIds instanceof Set ? riderIds : new Set(riderIds);

  interface Entry {
    raw: readonly TrailSample[];
    upToTime: number | null;
    split: SplitTrail;
    trail: RiderTrail | null;
  }
  let cache = new Map<string, Entry>();

  return (history: RiderTrailHistory, upToTime: number | null = null): RiderTrail[] => {
    const next = new Map<string, Entry>();
    const out: RiderTrail[] = [];
    for (const [riderId, raw] of Object.entries(history.byRider)) {
      if (allowSet && !allowSet.has(riderId)) continue;
      const previous = cache.get(riderId);
      if (previous?.raw === raw && previous.upToTime === upToTime) {
        next.set(riderId, previous);
        if (previous.trail) out.push(previous.trail);
        continue;
      }

      const samples = upToTime === null ? raw : raw.filter((s) => s.t <= upToTime);
      const selected = selectSamplesForMode(samples, rankingMode);
      if (selected.length < 2) continue;

      const split = splitIntoSegments(selected, gapMaxMs, gapMaxM, minStepM, previous?.split);
      let segments = split.tail.length >= 2 ? [...split.completed, split.tail] : split.completed;
      if (maxRecentDistM !== null && maxRecentDistM > 0) {
        segments = trimRecentSegments(segments, maxRecentDistM);
      }
      const trail = segments.length ? { riderId, segments: thinRiderSegments(segments, maxPointsPerRider) } : null;
      next.set(riderId, { raw, upToTime, split, trail });
      if (trail) out.push(trail);
    }
    cache = next;
    return out;
  };
}
