import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { sampleLocalTrailAtTime } from '../map3d/cometTrails.js';
import type { EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { PAINTED_ROAD_ELEVATION_OFFSET_M } from './constants.js';
import { evaluateSceneRidersAtTime, type AdaptedPaintedScene, type PaintedRiderState } from './sceneAdapter.js';

/** The bike faces +Z. Use a wheelbase-sized chord at the displayed distance,
 * independent of how many turns fall in the camera's smoothing window. */
export function alignPaintedRiders(
  scene: AdaptedPaintedScene, riders: PaintedRiderState[],
  localTrails?: ReadonlyMap<string, unknown>,
): PaintedRiderState[] {
  return riders.map(r => {
    if (!r.active || localTrails?.has(r.id)) return r;
    const tangent = sampleRouteAtDistance(scene.route, r.distM, 2);
    return { ...r, sample: { ...r.sample, yaw: tangent.yaw, pitch: tangent.pitch } };
  });
}

/** Sample the recorded activity directly. The recap time mapping skips stops,
 * and even a short smoothing window in video time can span hundreds of metres. */
export function sampleTrackingShot(
  scene: AdaptedPaintedScene, activityMs: number, opts?: EvaluateMap3dRidersOptions,
) {
  const riders = evaluateSceneRidersAtTime(scene, activityMs);
  const trails = opts?.localTrailsById;
  if (trails && opts.heightAt) {
    for (const r of riders) {
      const trail = trails.get(r.id);
      if (!trail || !r.active) continue;
      const p = sampleLocalTrailAtTime(trail, activityMs);
      if (!p) {
        r.active = false;
        r.opacity = 0;
        continue;
      }
      r.worldX = p.x;
      r.worldZ = p.z;
      r.worldY = opts.heightAt(p.x, p.z) + PAINTED_ROAD_ELEVATION_OFFSET_M;
      r.distM = p.distM;
      r.sample = { ...r.sample, yaw: Math.atan2(p.dirX, p.dirZ), pitch: 0 };
    }
  }
  return alignPaintedRiders(scene, riders, trails);
}
