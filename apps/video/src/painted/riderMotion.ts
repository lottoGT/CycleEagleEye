import { cumulativeElevationGain, sampleCumulativeGainAtDist } from '@cgel/shared';
import { tileId, tileOf, type MapWorldIndex, type WorldRoad } from '../map3d/world.js';
import { distSqPointToSegment2D } from './buildingOcclusion.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import { sampleLocalTrailAtTime, type LocalRiderTrail } from '../map3d/cometTrails.js';
import { map3dRouteGainAtDist, type EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import type { ToonRoutePoint } from '../toon/types.js';
import { PAINTED_ROAD_ELEVATION_OFFSET_M } from './constants.js';
import { evaluateSceneRidersAtTime, type AdaptedPaintedScene, type PaintedRiderState } from './sceneAdapter.js';

const trackingTrailGainCache = new WeakMap<LocalRiderTrail, { profile: Array<{ distM: number; eleM: number }>; cum: number[] }>();

function trackingTrailGainAtDist(
  trail: LocalRiderTrail,
  heightAt: (x: number, z: number) => number,
  originEleM: number,
  distM: number,
): number {
  let cached = trackingTrailGainCache.get(trail);
  if (!cached) {
    const profile: Array<{ distM: number; eleM: number }> = [];
    for (const seg of trail.segments) {
      for (const p of seg) {
        profile.push({ distM: p.distM, eleM: heightAt(p.x, p.z) + originEleM });
      }
    }
    const cum = profile.length > 0 ? cumulativeElevationGain(profile) : [];
    cached = { profile, cum };
    trackingTrailGainCache.set(trail, cached);
  }
  if (cached.profile.length === 0) return 0;
  return sampleCumulativeGainAtDist(cached.profile, cached.cum, distM);
}

/** 依路線局部曲率計算車手過彎微傾角（弧度，正值右傾、負值左傾，上限約 ±12.6°） */
export function computeCorneringLeanRad(route: readonly ToonRoutePoint[], distM: number): number {
  if (route.length < 2) return 0;
  const total = route[route.length - 1]!.segmentDistM;
  if (total < 12) return 0;
  const span = 6;
  const d0 = Math.max(0, distM - span);
  const d1 = Math.min(total, distM + span);
  if (d1 - d0 < 2) return 0;
  const a = sampleRouteAtDistance(route, d0, 2);
  const b = sampleRouteAtDistance(route, d1, 2);
  // Three.js +Z 前進、+Y 朝上，yaw 增加為左轉（彎向 +X）；過彎內傾繞局部 +Z 旋轉
  const dYaw = wrapAngleRad(b.yaw - a.yaw);
  if (Math.abs(dYaw) < 1e-6) return 0;
  const curvature = dYaw / (d1 - d0);
  const raw = -curvature * 3.6;
  return Math.max(-0.22, Math.min(0.22, raw));
}

// Match the travelled road, not a crossing or a parallel carriageway.
// The current shared layer omits oneway. Respect it when supplied by the caller.
export function ridesOnTwoWayRoad(
  sample: Pick<PaintedRiderState['sample'], 'x' | 'z' | 'rx' | 'rz'>,
  map?: MapWorldIndex | null,
): boolean {
  if (!map?.roads.length) return true;
  const { x, z, rx, rz } = sample;
  const { ix, iz } = tileOf(x, z, map.tileSize);
  let best = Infinity;
  let match: (WorldRoad & { oneway?: unknown }) | undefined;
  for (const i of map.tiles.get(tileId(ix, iz))?.roads ?? []) {
    const road = map.roads[i]!;
    if (x < road.minX || x > road.maxX || z < road.minZ || z > road.maxZ) continue;
    const p = road.pts;
    for (let j = 2; j < p.length; j += 2) {
      const ax = p[j - 2]!, az = p[j - 1]!, bx = p[j]!, bz = p[j + 1]!;
      const length = Math.hypot(bx - ax, bz - az);
      if (!length) continue;
      const cross = ((bx - ax) * rx + (bz - az) * rz) / length;
      if (Math.abs(cross) > 0.72) continue;
      const d2 = distSqPointToSegment2D(x, z, ax, az, bx, bz);
      const score = d2 + 12 * cross * cross;
      if (d2 <= (road.widthM / 2 + 0.8) ** 2 && score < best) {
        best = score;
        match = road;
      }
    }
  }
  if (!match) return true;
  return match.kind !== 'cycleway' && match.kind !== 'path' && match.kind !== 'motorway' &&
    !['yes', 'true', '1', '-1'].includes(String(match.oneway));
}

// Positive is the rider's right, independent of camera orientation.
// Keep the handlebar clear of the 0.33 m stripe and the 3.96 m edge marking.
const rightSlots = [3.05, 1.18, 2.14, 2.63, 1.65];

// Exact retraces have no tangent at the apex. Rotate the right normal over
// one bike turn instead of teleporting across both lanes on the next frame.
const turnarounds = new WeakMap<readonly ToonRoutePoint[], number[]>();
function turnSample(route: readonly ToonRoutePoint[], r: PaintedRiderState) {
  let turns = turnarounds.get(route);
  if (!turns) {
    turns = [];
    for (let i = 1; i + 1 < route.length; i++) {
      const a = route[i - 1]!, b = route[i + 1]!;
      if (Math.hypot(a.x - b.x, a.z - b.z) < 0.1) turns.push(route[i]!.segmentDistM);
    }
    turnarounds.set(route, turns);
  }
  const halfSpan = 5;
  const apex = turns.find(d => Math.abs(r.distM - d) <= halfSpan);
  if (apex === undefined) return null;
  const incoming = sampleRouteAtDistance(route, apex - halfSpan, 2);
  const yaw = incoming.yaw + Math.PI * (r.distM - apex + halfSpan) / (2 * halfSpan);
  const tx = Math.sin(yaw), tz = Math.cos(yaw);
  return { ...r.sample, x: incoming.x, z: incoming.z, yaw, tx, tz, rx: -tz, rz: tx, pitch: 0 };
}

/** The bike faces +Z. Use a wheelbase-sized chord at the displayed distance,
 * independent of how many turns fall in the camera's smoothing window. */
export function alignPaintedRiders(
  scene: AdaptedPaintedScene, riders: PaintedRiderState[],
  localTrails?: ReadonlyMap<string, unknown>, map?: MapWorldIndex | null,
): PaintedRiderState[] {
  return riders.map((r, index) => {
    if (!r.active || localTrails?.has(r.id)) return r;
    const tangent = sampleRouteAtDistance(scene.route, r.distM, 2);
    const sample = turnSample(scene.route, r) ?? { ...r.sample, yaw: tangent.yaw, pitch: tangent.pitch };
    if (!ridesOnTwoWayRoad(sample, map)) return { ...r, sample };
    const lateralOffsetM = rightSlots[index % rightSlots.length]!;
    return { ...r, sample, lateralOffsetM,
      worldX: sample.x + sample.rx * lateralOffsetM,
      worldZ: sample.z + sample.rz * lateralOffsetM,
    };
  });
}

/** Sample the recorded activity directly. The recap time mapping skips stops,
 * and even a short smoothing window in video time can span hundreds of metres. */
export function sampleTrackingShot(
  scene: AdaptedPaintedScene, activityMs: number, opts?: EvaluateMap3dRidersOptions, map?: MapWorldIndex | null,
) {
  const riders = evaluateSceneRidersAtTime(scene, activityMs);
  const trails = opts?.localTrailsById;
  for (const r of riders) {
    if (!r.active) {
      r.totalGainM = 0;
      continue;
    }
    const trail = trails?.get(r.id);
    if (trail && opts?.heightAt) {
      const p = sampleLocalTrailAtTime(trail, activityMs);
      if (!p) {
        r.active = false;
        r.opacity = 0;
        r.totalGainM = 0;
        continue;
      }
      r.worldX = p.x;
      r.worldZ = p.z;
      const groundY = opts.heightAt(p.x, p.z);
      r.worldY = groundY + PAINTED_ROAD_ELEVATION_OFFSET_M;
      r.distM = p.distM;
      r.eleM = scene.hasElevation ? groundY + scene.originEleM : r.eleM;
      r.totalGainM = scene.hasElevation ? trackingTrailGainAtDist(trail, opts.heightAt, scene.originEleM, p.distM) : 0;
      r.sample = { ...r.sample, yaw: Math.atan2(p.dirX, p.dirZ), pitch: 0, totalGainM: r.totalGainM };
    } else {
      // 與主線 map3d/riderStates.ts 共用同一套 10 m 遲滯累計爬升，避免進出特寫或坡頂段時爬升跳動或倒退
      r.totalGainM = scene.hasElevation ? map3dRouteGainAtDist(scene, r.distM) : 0;
    }
  }
  return alignPaintedRiders(scene, riders, trails, map);
}

/** OSM can put a 100 m straight immediately before a 5 m bend. A uniform
 * Catmull-Rom spline then doubles back through the short segment. Subdivide
 * long chords for painted geometry only, preserving all original vertices,
 * mileage, elevation and the independent telemetry/profile arrays. */
export function paintedRoadScene(scene: AdaptedPaintedScene): AdaptedPaintedScene {
  const route: ToonRoutePoint[] = [];
  for (const [i, b] of scene.route.entries()) {
    const a = scene.route[i - 1];
    if (a) {
      const n = Math.ceil((b.segmentDistM - a.segmentDistM) / 10);
      for (let j = 1; j < n; j++) {
        const at = (key: keyof ToonRoutePoint) => a[key] + (b[key] - a[key]) * j / n;
        route.push({
          x: at('x'), y: at('y'), z: at('z'), eleM: at('eleM'),
          segmentDistM: at('segmentDistM'), totalDistM: at('totalDistM'), totalGainM: at('totalGainM'),
        });
      }
    }
    route.push(b);
  }
  // Smooth only the display height of the roadbed. Adjacent bends can
  // otherwise put a high terrain tile through the inside of the lower lane.
  const bed = route.map((p,i) => {
    let sum = 0, weight = 0;
    for (let j = Math.max(0,i-6); j <= Math.min(route.length-1,i+6); j++) {
      const q = route[j]!;
      const w = Math.max(0, 26 - Math.abs(q.segmentDistM - p.segmentDistM));
      sum += q.y * w;
      weight += w;
    }
    return { ...p, y: sum / weight };
  });
  return { ...scene, route: bed };
}
