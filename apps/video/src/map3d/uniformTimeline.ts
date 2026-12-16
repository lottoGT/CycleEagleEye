/**
 * 3D 地圖版的等速時間軸（核心已抽至 shared/uniformTimeline.ts，供 3D 地圖版與手繪版共用）。
 */
import type { RecapScene } from '@cgel/shared';
import { RECAP_VIDEO_FPS } from '../painted/constants.js';
import type { AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import {
  buildProgressCurve,
  buildUniformTimeline,
  progressAtBaseDist,
  progressAtTime,
  timeAtProgress,
  UNIFORM_PROGRESS_STEP_MS,
  type BuildUniformTimelineOptions,
  type ProgressCurve,
  type ProgressCurveOptions,
  type UniformTimeline,
} from '../shared/uniformTimeline.js';

export const MAP3D_PROGRESS_STEP_MS = UNIFORM_PROGRESS_STEP_MS;
export type { ProgressCurve, ProgressCurveOptions };
export type Map3dTimeline = UniformTimeline;
export type BuildMap3dTimelineOptions = Pick<
  BuildUniformTimelineOptions,
  'leaderRiderId' | 'riderId' | 'stepMs' | 'privacyEndpointM' | 'freeRide'
>;
export { buildProgressCurve, progressAtBaseDist, progressAtTime, timeAtProgress };

export function buildMap3dTimeline(
  scene: RecapScene,
  fps: number = RECAP_VIDEO_FPS,
  adapted: AdaptedPaintedScene,
  opts: BuildMap3dTimelineOptions = {},
): Map3dTimeline {
  return buildUniformTimeline(scene, fps, adapted, opts);
}
