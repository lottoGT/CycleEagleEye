/**
 * 鏡頭取用入口（薄封裝 cameraDirector，維持確定性純函式介面）。
 */
import {
  computeDirectorCameraTrack,
  type DirectorCameraFrame,
} from './cameraDirector.js';
import { FULL_PROTOTYPE_DURATION_S, FULL_PROTOTYPE_FPS } from './routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid } from './types.js';

export type CameraPose = DirectorCameraFrame;

export function computeCameraPose(
  frame: number,
  route: readonly ToonRoutePoint[],
  terrain?: ToonTerrainGrid,
  fps = FULL_PROTOTYPE_FPS,
  fullDurationSec = FULL_PROTOTYPE_DURATION_S,
): CameraPose {
  const clampedFrame = Math.max(0, Math.round(frame));
  const track = computeDirectorCameraTrack(clampedFrame + 1, route, terrain, fps, fullDurationSec);
  return track[clampedFrame]!;
}
