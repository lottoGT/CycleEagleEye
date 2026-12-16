/**
 * 紀念影片共用的等速時間軸（3D 地圖版與手繪版共用同一套核心，無第二份實作）。
 *
 * 核心：騎乘段與接近終點段（ride + ascend）的影片時間，線性對應「被跟拍對象的累積里程」。
 * 也就是影片每一格，跟拍對象在路線上前進同樣的距離；再由里程反推活動時刻 t，其他車手畫在該時刻 t 的位置。
 * 靜止（紅綠燈、休息、補給）時累積里程幾乎不增加，沒有任何一格會落在那段時間，所以時間軸直接跳過它。
 *
 * 累積里程 P(t)（單調不減，單位公尺）的定義：
 * - 取樣：在活動時間上等間距取樣（預設 250 ms）；
 * - 基準車手：每個取樣時刻跟 `selectGlowSubject`（鏡頭與軌跡跟拍的同一個規則，含 35 m hysteresis）選同一個人；
 * - P 每格增加的量 = 基準車手「歷史最大里程」的增量。取歷史最大值，GPS 雜訊造成的倒退、抖動都不會讓時間軸倒退，
 *   也不會讓靜止時的漂移被當成前進；
 * - 跟拍對象換人：P 是各格增量的累加，不是某個人的里程，所以換人當下 P 連續、沒有跳格；
 * - 跟拍對象已經抵達（過了他最後一個資料點）、但還有車手資料沒走完：改用「還有資料的車手中最前面的」
 *   的增量，所以隊友抵達的最後一段也是等速，不會在終點慶祝的第一格瞬移到終點。
 *
 * 反推時間用「首次通過」：P 達到 p 的最早活動時刻。跟拍對象在該刻的里程剛好是 p（路線里程，連續函數的首次通過），
 * 所以他在影片裡每格前進量等於 ΔP，且因為取首次通過，P 水平的區段（靜止、倒退、抖動）不會被任何一格落到。
 */
import type { RecapScene } from '@cgel/shared';
import { MAP3D_OUTRO_MS } from '../map3d/constants.js';
import { computeMap3dFinishDurationMs } from '../map3d/leaderboard.js';
import { raceTracks, type RaceTrack } from '../map3d/raceProgress.js';
import {
  PAINTED_INTRO_MS,
  PAINTED_RIDE_PROGRESS_RATIO,
  PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS,
  RECAP_VIDEO_FPS,
} from '../painted/constants.js';
import { sampleRiderTrackAtTime, type AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import type {
  ActivityTimeVideoMsSample,
  DistVideoMsSample,
  PaintedSegmentKind,
  PaintedTimeline,
  PaintedTimelineSegment,
} from '../painted/types.js';
import { scheduleUniformPlaceTitles } from './placeTitles.js';
import { ASCEND_DURATION_MIN_MS } from './rideDuration.js';
import { selectGlowSubject } from './subject.js';

/** 活動時間取樣間隔（毫秒） */
export const UNIFORM_PROGRESS_STEP_MS = 250;
/** 取樣點數上限（超長活動時放寬間隔） */
const MAX_SAMPLES = 400_000;

export interface ProgressCurve {
  /** 取樣起點與間隔（活動時間，epoch ms） */
  t0Ms: number;
  stepMs: number;
  count: number;
  /** 累積里程 P（公尺），單調不減，P[0] = 0 */
  progress: Float64Array;
  /** 基準車手的路線里程（取歷史最大，單調不減）；沒有基準車手的取樣沿用前一個值 */
  baseDist: Float64Array;
  totalM: number;
}

export interface ProgressCurveOptions {
  /** 個人版的車手；公版為 null */
  riderId: string | null;
  leaderRiderId: string | null;
  stepMs?: number;
  /** 無路線活動個人版：時間軸只依主角自己的起訖時間推進，不跳到別人 */
  freeRide?: boolean;
  /** 各車手最後一個需要播放的活動時刻（含未完成的最後定位） */
  riderEndMs?: ReadonlyMap<string, number>;
}

export function buildProgressCurve(
  adapted: Pick<AdaptedPaintedScene, 'riders' | 'activityStartMs' | 'activityEndMs'>,
  opts: ProgressCurveOptions,
): ProgressCurve {
  const personalOnly = Boolean(opts.freeRide && opts.riderId !== null);
  const personalTrack = personalOnly ? adapted.riders.find((r) => r.riderId === opts.riderId) : undefined;
  const t0 =
    personalTrack && personalTrack.points.length > 0
      ? personalTrack.points[0]!.t
      : adapted.activityStartMs;
  const endTimes = adapted.riders.map(
    (r) => opts.riderEndMs?.get(r.riderId) ?? r.points.at(-1)?.t ?? -Infinity,
  );
  const t1Raw = personalTrack
    ? opts.riderEndMs?.get(personalTrack.riderId) ?? personalTrack.points.at(-1)?.t ?? t0
    : Math.max(t0, ...endTimes);
  const t1 = Math.max(t1Raw, t0 + 1);
  const span = t1 - t0;
  const baseStep = opts.stepMs ?? UNIFORM_PROGRESS_STEP_MS;
  const cells = Math.max(1, Math.min(MAX_SAMPLES - 1, Math.ceil(span / baseStep)));
  const stepMs = span / cells;
  const count = cells + 1;
  const riders = adapted.riders;
  const nR = riders.length;

  // 每位車手每個取樣時刻的狀態與歷史最大里程
  const active: Uint8Array[] = riders.map(() => new Uint8Array(count));
  const dist: Float64Array[] = riders.map(() => new Float64Array(count));
  const runMax: Float64Array[] = riders.map(() => new Float64Array(count));
  for (let r = 0; r < nR; r++) {
    let m = -Infinity;
    for (let i = 0; i < count; i++) {
      const st = sampleRiderTrackAtTime(riders[r]!, t0 + i * stepMs);
      active[r]![i] = st.active ? 1 : 0;
      dist[r]![i] = st.distM;
      if (st.active && st.distM > m) m = st.distM;
      runMax[r]![i] = m;
    }
  }

  // 停在原地但仍持續上報的人，最後一次推進後即可把時鐘交給隊友。
  const lastT = riders.map((_, k) => {
    const peak = runMax[k]![count - 1]!;
    return peak === -Infinity ? -Infinity : t0 + firstAtLeast(runMax[k]!, peak) * stepMs;
  });
  const progress = new Float64Array(count);
  const baseDist = new Float64Array(count);
  const progressRider = new Int32Array(count).fill(-1);
  const indexOf = new Map(riders.map((r, i) => [r.riderId, i]));
  let prevId: string | null = null;
  let lastBase = 0;
  for (let i = 0; i < count; i++) {
    const t = t0 + i * stepMs;
    const choice = selectGlowSubject({
      riderId: opts.riderId,
      leaderRiderId: opts.leaderRiderId,
      riders: riders.map((r, k) => ({ id: r.riderId, active: active[k]![i] === 1, distM: dist[k]![i]! })),
      previousId: prevId,
    });
    prevId = choice.riderId;
    let pr = choice.riderId !== null ? indexOf.get(choice.riderId) ?? -1 : -1;
    // 跟拍對象已經沒有資料了，但還有人在跑：讓還有資料的車手中最前面的人接手推進時間軸（無路線個人版不跳給別人）
    if (!personalOnly && pr >= 0 && t >= lastT[pr]!) {
      let best = -1;
      for (let k = 0; k < nR; k++) {
        if (active[k]![i] !== 1 || t >= lastT[k]! || i + 1 >= count) continue;
        if (active[k]![i + 1] !== 1 || runMax[k]![i + 1]! <= runMax[k]![i]!) continue;
        if (
          best < 0 ||
          dist[k]![i]! > dist[best]![i]! ||
          (dist[k]![i] === dist[best]![i] && riders[k]!.riderId < riders[best]!.riderId)
        ) {
          best = k;
        }
      }
      pr = best;
    }
    progressRider[i] = pr;
    if (pr >= 0 && active[pr]![i] === 1) lastBase = Math.max(lastBase, runMax[pr]![i]!);
    baseDist[i] = lastBase;
  }
  for (let i = 0; i + 1 < count; i++) {
    const pr = progressRider[i]!;
    let inc = 0;
    if (pr >= 0 && active[pr]![i] === 1 && active[pr]![i + 1] === 1) {
      inc = Math.max(0, runMax[pr]![i + 1]! - runMax[pr]![i]!);
    }
    progress[i + 1] = progress[i]! + inc;
  }
  return { t0Ms: t0, stepMs, count, progress, baseDist, totalM: progress[count - 1]! };
}

/** 第一個 arr[i] ≥ v 的索引（沒有則 length） */
function firstAtLeast(arr: Float64Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 累積里程首次達到 p 的活動時刻（p ≤ 0 → 起點；p ≥ 總里程 → 首次達到總里程的時刻） */
export function timeAtProgress(curve: ProgressCurve, p: number): number {
  if (p <= 0) return curve.t0Ms;
  const target = Math.min(p, curve.totalM);
  const i = firstAtLeast(curve.progress, target);
  if (i <= 0) return curve.t0Ms;
  if (i >= curve.count) return curve.t0Ms + (curve.count - 1) * curve.stepMs;
  const a = curve.progress[i - 1]!;
  const b = curve.progress[i]!;
  const f = b > a ? (target - a) / (b - a) : 1;
  return curve.t0Ms + (i - 1 + f) * curve.stepMs;
}

/** 活動時刻 t 的累積里程（取樣點之間線性內插） */
export function progressAtTime(curve: ProgressCurve, tMs: number): number {
  const x = (tMs - curve.t0Ms) / curve.stepMs;
  if (x <= 0) return 0;
  if (x >= curve.count - 1) return curve.totalM;
  const i = Math.floor(x);
  return curve.progress[i]! + (curve.progress[i + 1]! - curve.progress[i]!) * (x - i);
}

/** 基準車手第一次到達路線里程 distM 時的累積里程（超過終點取總里程） */
export function progressAtBaseDist(curve: ProgressCurve, distM: number): number {
  if (distM <= curve.baseDist[0]!) return 0;
  const i = firstAtLeast(curve.baseDist, distM);
  if (i >= curve.count) return curve.totalM;
  const a = curve.baseDist[i - 1]!;
  const b = curve.baseDist[i]!;
  const f = b > a ? (distM - a) / (b - a) : 1;
  return curve.progress[i - 1]! + (curve.progress[i]! - curve.progress[i - 1]!) * f;
}

export interface UniformTimeline extends PaintedTimeline {
  standings: ReadonlyMap<string, RaceTrack>;
  /** 累積里程總長（公尺）；整段騎乘與接近終點的影片時間線性對應 0..totalProgressM */
  totalProgressM: number;
  /** 等速移動到此格結束，接近終點段的剩餘格讓位置平滑核完全落在抵達時刻。 */
  arrivalFrame: number;
  videoMsAtActivityTime: (activityMs: number) => number;
  /** 影片毫秒 → 累積里程（公尺） */
  progressAtVideoMs: (videoMs: number) => number;
  curve: ProgressCurve;
}

export interface PostFinishSegmentDef {
  kind: PaintedSegmentKind;
  durationMs: number;
  markerIndex?: number;
}

export interface BuildUniformTimelineOptions {
  leaderRiderId?: string | null;
  /** 個人版的車手；公版為 null */
  riderId?: string | null;
  stepMs?: number;
  privacyEndpointM?: number;
  /** 無路線活動標記 */
  freeRide?: boolean;
  /** 終點段長度（毫秒）；預設使用 3D 地圖版的 computeMap3dFinishDurationMs(riderCount) */
  finishDurationMs?: number;
  /** 終點段之後的 2D 段落（排行榜卡片＋片尾）；預設為單一 outro（MAP3D_OUTRO_MS） */
  postFinishSegments?: readonly PostFinishSegmentDef[];
}

const msToFrames = (ms: number, fps: number) => Math.round((ms / 1000) * fps);

export function buildUniformTimeline(
  scene: RecapScene,
  fps: number = RECAP_VIDEO_FPS,
  adapted: AdaptedPaintedScene,
  opts: BuildUniformTimelineOptions = {},
): UniformTimeline {
  const leaderRiderId = opts.riderId ?? opts.leaderRiderId ?? adapted.leaderRiderId ?? null;
  // 騎乘＋升空預算與 3D 地圖版完全一致：30 秒起每公里加 1 秒，150 km 封頂，扣掉標準 intro／finish／outro。
  const totalBaseSeconds = Math.min(180, 30 + Math.max(0, adapted.totalRouteDistM) / 1000);
  const totalBaseFrames = Math.round(totalBaseSeconds * fps);
  const riderCount = Math.max(scene.riders?.length ?? 0, adapted.riders.length);
  const introFrames = msToFrames(PAINTED_INTRO_MS, fps);
  const map3dFinishFrames = msToFrames(computeMap3dFinishDurationMs(riderCount), fps);
  const baseOutroFrames = msToFrames(MAP3D_OUTRO_MS, fps);
  const followFrames = totalBaseFrames - introFrames - map3dFinishFrames - baseOutroFrames;
  const ascendFrames = Math.max(
    msToFrames(ASCEND_DURATION_MIN_MS, fps),
    Math.round(followFrames * (1 - PAINTED_RIDE_PROGRESS_RATIO)),
  );
  const finishFrames =
    opts.finishDurationMs !== undefined
      ? Math.max(1, msToFrames(opts.finishDurationMs, fps))
      : map3dFinishFrames;
  const tailDefs: Array<{ kind: PaintedSegmentKind; durationFrames: number; markerIndex?: number }> =
    opts.postFinishSegments
      ? opts.postFinishSegments.map((s) => ({
          kind: s.kind,
          durationFrames: Math.max(1, msToFrames(s.durationMs, fps)),
          ...(s.markerIndex !== undefined ? { markerIndex: s.markerIndex } : {}),
        }))
      : [{ kind: 'outro', durationFrames: baseOutroFrames }];

  const defs: Array<{ kind: PaintedSegmentKind; durationFrames: number; markerIndex?: number }> = [
    { kind: 'intro', durationFrames: introFrames },
    { kind: 'ride', durationFrames: followFrames - ascendFrames },
    { kind: 'ascend', durationFrames: ascendFrames },
    { kind: 'finish', durationFrames: finishFrames },
    ...tailDefs,
  ];
  const segments: PaintedTimelineSegment[] = [];
  let cursorFrame = 0;
  for (const { kind, durationFrames, markerIndex } of defs) {
    segments.push({
      kind,
      startMs: (cursorFrame / fps) * 1000,
      endMs: ((cursorFrame + durationFrames) / fps) * 1000,
      startFrame: cursorFrame,
      endFrame: cursorFrame + durationFrames,
      durationFrames,
      ...(markerIndex !== undefined ? { markerIndex } : {}),
    });
    cursorFrame += durationFrames;
  }
  const rideSeg = segments.find((s) => s.kind === 'ride')!;
  const ascendSeg = segments.find((s) => s.kind === 'ascend')!;
  const finishSeg = segments.find((s) => s.kind === 'finish')!;
  const followStartMs = rideSeg.startMs;
  const settleFrames = Math.ceil((PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS * fps) / 1000) + 1;
  const arrivalFrame = Math.max(rideSeg.endFrame, ascendSeg.endFrame - settleFrames);
  const followSpanMs = Math.max(1, (arrivalFrame / fps) * 1000 - followStartMs);

  const riderEndMs = new Map<string, number>();
  const standings = raceTracks(adapted, opts.freeRide ?? false, opts.privacyEndpointM);
  for (const { track, arrivalMs } of standings.values()) {
    const last = track.points.at(-1);
    if (!last) continue;
    // 保留穿線後直到該車手最遠位置的移動，剪去終點繼續回報的靜止尾段。
    // 中斷者則保留到最後一筆可公開定位，供排行榜在正確時刻標記未完成。
    let endMs = last.t;
    if (arrivalMs !== null) {
      const farthest = track.points.reduce((best, p) => (p.distM > best.distM ? p : best));
      endMs = Math.max(arrivalMs, farthest.t);
    }
    riderEndMs.set(track.riderId, endMs);
  }
  const curve = buildProgressCurve(adapted, {
    riderId: opts.riderId ?? null,
    leaderRiderId,
    stepMs: opts.stepMs,
    freeRide: opts.freeRide,
    riderEndMs,
  });
  const total = curve.totalM;
  const degenerate = total < 1; // 沒有任何前進（只有一個點、或全程不動）：退回在活動時間上線性對應，不除以 0
  const tEnd = curve.t0Ms + (curve.count - 1) * curve.stepMs;
  const fracOfVideo = (videoMs: number) => Math.min(1, Math.max(0, (videoMs - followStartMs) / followSpanMs));

  const progressAtVideoMs = (videoMs: number) => (degenerate ? 0 : fracOfVideo(videoMs) * total);
  const activityTimeAtVideoMs = (videoMs: number) => {
    const f = fracOfVideo(videoMs);
    // 最後一筆可能是在水平段（例如隊友停車後才斷訊），首次通過 P 的時刻會漏掉這筆。
    if (f >= 1) return tEnd;
    return degenerate ? curve.t0Ms + f * (tEnd - curve.t0Ms) : timeAtProgress(curve, f * total);
  };
  const videoMsAtActivityTime = (actMs: number) => {
    const f = degenerate
      ? (actMs - curve.t0Ms) / Math.max(1, tEnd - curve.t0Ms)
      : progressAtTime(curve, actMs) / total;
    return followStartMs + Math.min(1, Math.max(0, f)) * followSpanMs;
  };
  const videoMsAtRouteDist = (distM: number) => {
    if (degenerate) return followStartMs;
    return followStartMs + (progressAtBaseDist(curve, distM) / total) * followSpanMs;
  };

  // 里程 → 影片毫秒查表（嚴格遞增的里程；最多約 600 點）
  const distToVideoMsSamples: DistVideoMsSample[] = [];
  const nSamples = 600;
  for (let k = 0; k <= nSamples; k++) {
    const p = (k / nSamples) * total;
    const i = Math.min(curve.count - 1, Math.max(0, firstAtLeast(curve.progress, p)));
    const distM = curve.baseDist[i]!;
    const last = distToVideoMsSamples[distToVideoMsSamples.length - 1];
    if (!last || distM > last.distM + 1e-4) {
      distToVideoMsSamples.push({
        distM,
        videoMs: followStartMs + (degenerate ? 0 : (p / total) * followSpanMs),
      });
    }
  }

  // 活動時間 → 影片毫秒查表（供個人照片版無 GPS 照片依拍攝時間對齊）
  const activityTimeToVideoMsSamples: ActivityTimeVideoMsSample[] = [];
  const maxActSamples = 400;
  const actSteps = Math.min(maxActSamples - 1, Math.max(1, curve.count - 1));
  for (let k = 0; k <= actSteps; k++) {
    const actMs = curve.t0Ms + (k / actSteps) * (tEnd - curve.t0Ms);
    activityTimeToVideoMsSamples.push({
      activityMs: actMs,
      videoMs: videoMsAtActivityTime(actMs),
    });
  }

  const placeTitles = scheduleUniformPlaceTitles({
    scene,
    adapted,
    rideStartMs: rideSeg.startMs,
    ascendStartMs: ascendSeg.startMs,
    videoMsAtRouteDist,
    fps,
  });

  return {
    fps,
    standings,
    holdAtTrackCut: true,
    totalDurationMs: (cursorFrame / fps) * 1000,
    totalFrames: cursorFrame,
    activityStartMs: curve.t0Ms,
    activityEndMs: tEnd,
    totalRouteDistM: adapted.totalRouteDistM,
    segments,
    placeTitles,
    distToVideoMsSamples,
    activityTimeToVideoMsSamples,
    finishEndMs: finishSeg.endMs,
    finishEndFrame: finishSeg.endFrame,
    videoMsAtRouteDist,
    activityTimeAtVideoMs,
    videoMsAtActivityTime,
    totalProgressM: total,
    arrivalFrame,
    progressAtVideoMs,
    curve,
  };
}
