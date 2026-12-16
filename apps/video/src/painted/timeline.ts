/**
 * 手繪風團騎紀念片時間軸與個人照片插入點純函式（無副作用、無 Math.random、無真實時間）。
 *
 * 騎乘段（intro / ride / ascend）、跟拍對象推進曲線與地名大字排程皆與 3D 地圖版共用
 * `shared/uniformTimeline.ts` 與 `shared/placeTitles.ts`：
 * - 等速時間軸：騎乘與升空段每一格被跟拍對象在路線上前進同樣距離，靜止自然跳過；
 * - 地名排程：候選來自 `scene.places` 與沿線 3 km 內具名山峰，在被跟拍對象實際騎經該里程時出現；
 * - 終點慶祝後接續手繪 2D 排行榜卡片（登山王／站點榜／功率榜／耐力榜）與片尾卡。
 */
import { RECAP_PHOTOS_PER_RIDER_LIMIT, type RecapScene } from '@cgel/shared';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { computeRideDurationMs as computeSharedRideDurationMs } from '../shared/rideDuration.js';
import {
  buildUniformTimeline,
  type PostFinishSegmentDef,
  type UniformTimeline,
} from '../shared/uniformTimeline.js';
import {
  PAINTED_BOARD_ENDURANCE_MS,
  PAINTED_BOARD_KOM_MS,
  PAINTED_BOARD_POWER_MS,
  PAINTED_FINISH_MS,
  PAINTED_OUTRO_MS,
  PAINTED_PHOTO_TIME_BUFFER_MS,
  RECAP_PHOTO_PAUSE_MS,
  RECAP_VIDEO_FPS,
} from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import type {
  ActivityTimeVideoMsSample,
  DistVideoMsSample,
  PaintedTimeline,
  PaintedTimelineSummary,
  PersonalPhotoInsert,
  PersonalPhotoPlan,
  PersonalVideoSlice,
  RecapPersonalPhoto,
} from './types.js';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function msToFrames(ms: number, fps: number): number {
  return Math.round((ms / 1000) * fps);
}

/** 依總里程計算舊版公式騎乘段片長（毫秒），保留給相容性查詢與 shared/rideDuration.ts 測試使用。 */
export const computeRideDurationMs = computeSharedRideDurationMs;

/** 依主集團距離查表線性內插出單調遞增的影片毫秒 */
export function interpolateVideoMsFromSamples(
  samples: readonly DistVideoMsSample[],
  distM: number,
): number {
  if (samples.length === 0) return 0;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (distM <= first.distM) return first.videoMs;
  if (distM >= last.distM) return last.videoMs;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.distM <= distM) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = b.distM - a.distM;
  if (span <= 1e-6) return a.videoMs;
  const t = clamp((distM - a.distM) / span, 0, 1);
  return a.videoMs + (b.videoMs - a.videoMs) * t;
}

/** 由可序列化的時間軸摘要查詢里程對應的影片毫秒 */
export function videoMsAtRouteDistFromSummary(
  summary: Pick<PaintedTimelineSummary, 'distToVideoMsSamples'>,
  distM: number,
): number {
  return interpolateVideoMsFromSamples(summary.distToVideoMsSamples, distM);
}

/** 依活動時間查表線性內插出單調遞增的影片毫秒 */
export function interpolateVideoMsFromActivitySamples(
  samples: readonly ActivityTimeVideoMsSample[],
  activityMs: number,
): number {
  if (samples.length === 0) return 0;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (activityMs <= first.activityMs) return first.videoMs;
  if (activityMs >= last.activityMs) return last.videoMs;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.activityMs <= activityMs) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = b.activityMs - a.activityMs;
  if (span <= 1e-6) return a.videoMs;
  const t = clamp((activityMs - a.activityMs) / span, 0, 1);
  return a.videoMs + (b.videoMs - a.videoMs) * t;
}

/** 依影片毫秒查表反求單調遞增的活動時間（epoch ms） */
export function interpolateActivityMsFromVideoSamples(
  samples: readonly ActivityTimeVideoMsSample[],
  videoMs: number,
): number {
  if (samples.length === 0) return 0;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (videoMs <= first.videoMs) return first.activityMs;
  if (videoMs >= last.videoMs) return last.activityMs;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.videoMs <= videoMs) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = b.videoMs - a.videoMs;
  if (span <= 1e-9) return a.activityMs;
  const t = clamp((videoMs - a.videoMs) / span, 0, 1);
  return a.activityMs + (b.activityMs - a.activityMs) * t;
}

// ───────────────────────── 主時間軸建置（共用 3D 地圖版等速核心） ─────────────────────────

export interface BuildPaintedTimelineOptions {
  leaderRiderId?: string | null;
  riderId?: string | null;
  stepMs?: number;
  privacyEndpointM?: number;
  freeRide?: boolean;
}

/**
 * 建立團騎紀念片手繪風公版完整時間軸（純函式）。
 * - 3D 騎乘段（intro / ride / ascend）與 3D 地圖版共用等速時間軸與地名排程；
 * - 終點慶祝後保留手繪 2D 排行榜卡片（登山王／站點榜／功率榜／耐力榜）與片尾。
 */
export function buildPaintedTimeline(
  scene: RecapScene,
  fps = RECAP_VIDEO_FPS,
  preAdapted?: AdaptedPaintedScene,
  opts?: BuildPaintedTimelineOptions,
): UniformTimeline {
  const riderId = opts?.riderId ?? null;
  const leaderRiderId = riderId ?? opts?.leaderRiderId ?? preAdapted?.leaderRiderId ?? null;
  const freeRide = Boolean(opts?.freeRide);
  const adapted = preAdapted ?? adaptMap3dScene(scene, leaderRiderId, freeRide);

  const hasKom = scene.boards.kom !== null;
  const markerBoards = scene.boards.markers ?? [];
  const postFinishSegments: PostFinishSegmentDef[] = [
    ...(hasKom ? [{ kind: 'board-kom' as const, durationMs: PAINTED_BOARD_KOM_MS }] : []),
    ...markerBoards.map((_, markerIndex) => ({
      kind: 'board-marker' as const,
      durationMs: PAINTED_BOARD_KOM_MS,
      markerIndex,
    })),
    { kind: 'board-power', durationMs: PAINTED_BOARD_POWER_MS },
    { kind: 'board-endurance', durationMs: PAINTED_BOARD_ENDURANCE_MS },
    { kind: 'outro', durationMs: PAINTED_OUTRO_MS },
  ];

  return buildUniformTimeline(scene, fps, adapted, {
    leaderRiderId,
    riderId,
    stepMs: opts?.stepMs,
    privacyEndpointM: opts?.privacyEndpointM,
    freeRide,
    finishDurationMs: PAINTED_FINISH_MS,
    postFinishSegments,
  });
}

/** 將 PaintedTimeline 轉為可透過 JSON inputProps 傳遞的精簡摘要 */
export function toTimelineSummary(timeline: PaintedTimeline): PaintedTimelineSummary {
  return {
    fps: timeline.fps,
    totalDurationMs: timeline.totalDurationMs,
    totalFrames: timeline.totalFrames,
    finishEndMs: timeline.finishEndMs,
    finishEndFrame: timeline.finishEndFrame,
    distToVideoMsSamples: timeline.distToVideoMsSamples,
    activityTimeToVideoMsSamples: timeline.activityTimeToVideoMsSamples,
  };
}

/**
 * 依「GPS 路線里程（routeDistM） → 拍攝時間（takenAt） → 終點後結尾」三段順序決定照片插入位置。
 */
function resolvePhotoInsertTiming(
  timeline: PaintedTimelineSummary | PaintedTimeline,
  photo: RecapPersonalPhoto,
): { baseMs: number; afterFinish: boolean } {
  if (photo.routeDistM !== null && Number.isFinite(photo.routeDistM)) {
    const baseMs = clamp(
      videoMsAtRouteDistFromSummary(timeline, photo.routeDistM),
      0,
      timeline.finishEndMs,
    );
    return { baseMs, afterFinish: false };
  }

  if (photo.takenAt !== null && photo.takenAt !== undefined && Number.isFinite(photo.takenAt)) {
    const actSamples = timeline.activityTimeToVideoMsSamples;
    if (actSamples && actSamples.length >= 2) {
      const minAct = actSamples[0]!.activityMs;
      const maxAct = actSamples[actSamples.length - 1]!.activityMs;
      if (
        photo.takenAt >= minAct - PAINTED_PHOTO_TIME_BUFFER_MS &&
        photo.takenAt <= maxAct + PAINTED_PHOTO_TIME_BUFFER_MS
      ) {
        const baseMs = clamp(
          interpolateVideoMsFromActivitySamples(actSamples, photo.takenAt),
          0,
          timeline.finishEndMs,
        );
        return { baseMs, afterFinish: false };
      }
    }
  }

  return { baseMs: timeline.finishEndMs, afterFinish: true };
}

/**
 * 計算照片停格插播計畫（純函式，供公版主辦照片與個人照片版共用）。
 * 對齊優先順序：routeDistM → takenAt → 終點慶祝後結尾。
 */
export function buildPersonalPhotoPlan(
  timeline: PaintedTimelineSummary | PaintedTimeline,
  photos: readonly RecapPersonalPhoto[],
  pauseMs = RECAP_PHOTO_PAUSE_MS,
): PersonalPhotoPlan {
  const fps = timeline.fps;
  const baseTotalFrames = Math.max(1, timeline.totalFrames);
  const pauseFrames = Math.max(1, msToFrames(pauseMs, fps));

  // 張數由 server 依活動設定控制；這裡只防呆到可設定的上限
  const capped = photos.slice(0, RECAP_PHOTOS_PER_RIDER_LIMIT);
  const resolved = capped.map((photo, originalIdx) => {
    const timing = resolvePhotoInsertTiming(timeline, photo);
    const baseFrame = timing.afterFinish
      ? clamp(timeline.finishEndFrame - 1, 0, Math.max(0, baseTotalFrames - 1))
      : clamp(msToFrames(timing.baseMs, fps), 0, Math.max(0, baseTotalFrames - 1));
    return {
      photo,
      baseMs: timing.baseMs,
      baseFrame,
      afterFinish: timing.afterFinish,
      originalIdx,
    };
  });

  const located = resolved
    .filter((item) => !item.afterFinish)
    .sort((a, b) => a.baseFrame - b.baseFrame || a.originalIdx - b.originalIdx);
  const unlocated = resolved.filter((item) => item.afterFinish);

  const ordered = [...located, ...unlocated];
  const inserts: PersonalPhotoInsert[] = [];
  const slices: PersonalVideoSlice[] = [];

  let baseCursor = 0;
  let outCursor = 0;

  for (const item of ordered) {
    const targetPlayEnd = item.afterFinish ? timeline.finishEndFrame : item.baseFrame;
    if (targetPlayEnd > baseCursor) {
      const playLen = targetPlayEnd - baseCursor;
      slices.push({
        kind: 'play',
        outputStartFrame: outCursor,
        durationFrames: playLen,
        baseFrame: baseCursor,
      });
      outCursor += playLen;
      baseCursor = targetPlayEnd;
    }

    inserts.push({
      photo: item.photo,
      baseMs: item.baseMs,
      baseFrame: item.baseFrame,
      outputStartFrame: outCursor,
      pauseFrames,
      afterFinish: item.afterFinish,
    });

    slices.push({
      kind: 'freeze',
      outputStartFrame: outCursor,
      durationFrames: pauseFrames,
      baseFrame: item.baseFrame,
      photo: item.photo,
      afterFinish: item.afterFinish,
    });
    outCursor += pauseFrames;
  }

  if (baseCursor < baseTotalFrames) {
    const remain = baseTotalFrames - baseCursor;
    slices.push({
      kind: 'play',
      outputStartFrame: outCursor,
      durationFrames: remain,
      baseFrame: baseCursor,
    });
    outCursor += remain;
  }

  return {
    fps,
    baseTotalFrames,
    outputTotalFrames: outCursor,
    outputDurationMs: (outCursor / fps) * 1000,
    inserts,
    slices,
  };
}

/**
 * 當公版（cute base）已先插入主辦照片停格段時，將 `PaintedTimelineSummary` 的格數與毫秒對應平移對齊至公版成片，
 * 讓後續車手個人照片版（recap-personal）仍能在精確格號停格插入個人照片。
 */
export function applyPhotoPlanToTimelineSummary(
  summary: PaintedTimelineSummary,
  plan: PersonalPhotoPlan,
): PaintedTimelineSummary {
  if (plan.inserts.length === 0) return summary;

  const fps = summary.fps;
  const shiftInRideMs = (rawVideoMs: number): number => {
    const f = msToFrames(rawVideoMs, fps);
    let addedFrames = 0;
    for (const ins of plan.inserts) {
      if (!ins.afterFinish && ins.baseFrame <= f) {
        addedFrames += ins.pauseFrames;
      }
    }
    return rawVideoMs + (addedFrames / fps) * 1000;
  };

  const totalPauseFrames = plan.inserts.reduce((sum, ins) => sum + ins.pauseFrames, 0);
  const finishShiftMs = (totalPauseFrames / fps) * 1000;

  return {
    fps,
    totalFrames: plan.outputTotalFrames,
    totalDurationMs: plan.outputDurationMs,
    finishEndFrame: summary.finishEndFrame + totalPauseFrames,
    finishEndMs: summary.finishEndMs + finishShiftMs,
    distToVideoMsSamples: summary.distToVideoMsSamples.map((s) => ({
      distM: s.distM,
      videoMs: shiftInRideMs(s.videoMs),
    })),
    ...(summary.activityTimeToVideoMsSamples
      ? {
          activityTimeToVideoMsSamples: summary.activityTimeToVideoMsSamples.map((s) => ({
            activityMs: s.activityMs,
            videoMs: shiftInRideMs(s.videoMs),
          })),
        }
      : {}),
  };
}
