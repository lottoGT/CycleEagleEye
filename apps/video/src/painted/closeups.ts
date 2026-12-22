import { smoothSymmetric, windowMax, type DroneCameraFrame } from '../shared/droneCamera.js';
import { NORTH_UP_YAW } from '../shared/overviewCamera.js';
import { buildLocalRoadCorridorXZ, unblockCameraLineOfSight } from '../shared/cameraClearance.js';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import { PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from './constants.js';
import { distSqPointToSegment2D } from './buildingOcclusion.js';
import { buildCheerCrowdPlacements } from './cheerCrowds.js';
import { buildRoadsidePlan } from './roadsideAssets.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import type { EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { sampleTrackingShot } from './riderMotion.js';
import type { PaintedTimeline } from './types.js';

type Vec = [number, number, number];
type Rider = PaintedRiderState;
const rad = Math.PI / 180;
export const PAINTED_MAX_YAW_DEG_S = 20;
const mix = (a: number, b: number, u: number) => a + (b - a) * u;
function ease(t: number) {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}
const blend = (a: Vec, b: Vec, u: number): Vec =>
  [mix(a[0], b[0], u), mix(a[1], b[1], u), mix(a[2], b[2], u)];
const point = (r: Rider): Vec => [r.worldX, r.worldY + 2, r.worldZ];
const visible = (r: Rider) => r.active && r.opacity > 0.05;

interface Shot {
  start: number;
  focus: number;
  end: number;
  id: string;
  angle: number;
  height: number;
}

/** Allocate by remaining opportunities so a rider whose track ends early gets a turn. */
function schedule(scene: AdaptedPaintedScene, states: Rider[][], start: number, end: number, fps: number, personal: string | null) {
  const span = end - start;
  const last = new Map<string, number>();
  for (let f = start; f < end; f++) {
    for (const r of states[f]!) if (visible(r)) last.set(r.id, f);
  }
  const count = Math.max(1, Math.round(span / (6 * fps)), Math.ceil(span / (7 * fps)),
    Math.min(personal ? 2 : last.size, Math.floor(span / (1.5 * fps))));
  const roadside = buildRoadsidePlan(scene);
  const scenery = [
    ...roadside.buildings.map(b => b.feature),
    ...roadside.animals,
    ...buildCheerCrowdPlacements(scene).spectators,
  ];
  const shots: Shot[] = [];
  const used = new Map<string, number>();
  let side = 1;
  for (let i = 0; i < count; i++) {
    const from = start + Math.round(i * span / count);
    const to = start + Math.round((i + 1) * span / count);
    // Approach from above on the recap clock before locking on at real speed.
    const focus = from + Math.round(Math.min(1.15 * fps, (to - from) / 3));
    const candidates = states[focus]!.filter(visible);
    const priority = (r: Rider) => r.id === personal ? -1 : used.get(r.id) ?? 0;
    candidates.sort((a, b) => priority(a) - priority(b) || last.get(a.id)! - last.get(b.id)!);
    const rider = candidates[0];
    if (!rider) continue;
    used.set(rider.id, (used.get(rider.id) ?? 0) + 1);
    // Look across the road towards the busier shoulder. One decision per shot avoids
    // oscillating as individual shops and spectators pass the camera.
    const lo = rider.distM;
    let balance = 0;
    for (const p of scenery) if (p.distM >= lo && p.distM <= lo + 75) balance += Math.sign(p.sideM);
    if (balance && (!personal || i === 0)) side = -Math.sign(balance);
    const angles = personal ? [32, 122, 58] : balance ? [20, 1, 8] : [20, 24, 36];
    shots.push({ start: from, focus, end: to, id: rider.id, angle: side * angles[i % 3]! * rad, height: [8, 7.5, 8.5][i % 3]! });
  }
  return shots;
}

/** Keep the unwrapped yaw inside the remaining turning budget, then round the
 * corners with a symmetric kernel. Reserve a stationary north-up tail. */
function headings(desired: number[], fps: number) {
  const step = PAINTED_MAX_YAW_DEG_S * rad / fps;
  const deadline = desired.length - 1 - Math.round(fps * 0.9);
  const angles: number[] = [];
  let yaw = NORTH_UP_YAW + wrapAngleRad(desired[0]! - NORTH_UP_YAW);
  for (let i = 0; i < desired.length; i++) {
    const delta = wrapAngleRad(desired[i]! - yaw);
    yaw += Math.max(-step, Math.min(step, delta));
    const budget = Math.max(0, deadline - i) * step;
    yaw = Math.max(NORTH_UP_YAW - budget, Math.min(NORTH_UP_YAW + budget, yaw));
    angles.push(yaw);
  }
  return smoothSymmetric(angles, Math.round(fps * 0.45));
}

function bounds(points: Vec[], tan: number) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y = -Infinity;
  for (const [px, py, pz] of points) {
    x0 = Math.min(x0, px);
    x1 = Math.max(x1, px);
    z0 = Math.min(z0, pz);
    z1 = Math.max(z1, pz);
    y = Math.max(y, py);
  }
  const center: Vec = [(x0 + x1) / 2, y, (z0 + z1) / 2];
  const height = Math.max((x1 - x0) * RECAP_VIDEO_HEIGHT / RECAP_VIDEO_WIDTH, z1 - z0) / (1.56 * tan);
  return { center, height };
}

interface Rig {
  center: Vec;
  height: number;
  back: number;
  yaw: number;
  ndc: number;
  subject: Rider;
  closeup: boolean;
  overview: number;
}

/** Cut back to the live clock under a fully opaque cloud. Both sides of the
 * cut are covered, including the last jump to the team shot. */
function shotClock(timeline: PaintedTimeline, f: number, shot?: Shot, previous?: Shot) {
  const hudMs = f / timeline.fps * 1000;
  const tracking = shot && f >= shot.focus && f < shot.end;
  const t0 = tracking ? shot.focus / timeline.fps * 1000 : hudMs;
  const sceneActivityMs = timeline.activityTimeAtVideoMs(t0) + (hudMs - t0);
  const toCut = (s?: Shot) => s ? Math.max(0, s.end - 1 - f, f - s.end) : Infinity;
  const distance = Math.min(toCut(shot), toCut(previous));
  const cloud = 1 - ease(distance / (timeline.fps * 0.23));
  return { hudMs, sceneActivityMs, cloud, tracking: Boolean(tracking) };
}

export function paintedFlight(
  scene: AdaptedPaintedScene, timeline: PaintedTimeline, base: DroneCameraFrame[],
  live: Rider[][], heightAt: (x: number, z: number) => number, personal: string | null,
  riderOpts?: EvaluateMap3dRidersOptions,
) {
  const { fps } = timeline;
  const ride = timeline.segments.find(s => s.kind === 'ride')!;
  const finish = timeline.segments.find(s => s.kind === 'finish')!;
  const start = ride.startFrame, end = ride.endFrame, total = timeline.finishEndFrame;
  const shots = schedule(scene, live, start, end, fps, personal);
  if (!shots.length) return base.map((frame, f) => ({
    ...frame, closeup: false, clock: shotClock(timeline, f), trackingRiders: undefined,
  }));
  let index = 0;
  const plan = live.map((row, f) => {
    while (shots[index + 1] && f >= shots[index + 1]!.start) index++;
    const shot = shots[index]!;
    const clock = shotClock(timeline, f, shot, shots[index - 1]);
    const riders = clock.tracking ? sampleTrackingShot(scene, clock.sceneActivityMs, riderOpts) : row;
    return { riders, clock, shot };
  });
  const tan = Math.tan(base[start]!.fov * rad / 2);
  const route: Vec[] = scene.route.map(p => [p.x, p.y, p.z]);
  for (const track of scene.riders) {
    for (const p of track.points) route.push([p.x, heightAt(p.x, p.z), p.z]);
  }
  const overview = bounds(route, tan);
  // Lock the altitude for the whole group shot, even as riders bunch up at the line.
  const teams = live.slice(end).map((row, i) => {
    const group = row.filter(visible).map(point);
    if (!group.length) group.push(base[end + i]!.base);
    const { center } = bounds(group, tan);
    const radius = Math.max(...group.map(p => Math.hypot(p[0] - center[0], p[2] - center[2])));
    return { center, radius };
  });
  const teamHeight = Math.max(26, ...teams.map(t => 13 + t.radius * 4.5));
  const rigs: Rig[] = [];
  const missing: number[] = [];
  for (let f = 0; f < total; f++) {
    const { riders, shot, clock } = plan[Math.max(start, f)]!;
    const subject = riders.find(r => r.id === shot.id)!;
    missing.push(visible(subject) ? 0 : 1);
    const high = f >= shot.end ? 1 : 1 - ease((f - shot.start) / (shot.focus - shot.start + fps * 0.25));
    const rig: Rig = {
      center: point(subject),
      height: mix(shot.height - 2, 42, high),
      back: mix(26, 58, high),
      yaw: subject.sample.yaw + shot.angle,
      ndc: mix(-0.32, -0.12, high),
      subject, closeup: clock.tracking && high < 0.01 && clock.cloud === 0 && visible(subject), overview: 0,
    };
    if (f < start) {
      const high = 1 - ease(f / start);
      rig.height = mix(rig.height, 900, high ** 2);
      rig.back = mix(rig.back, 240, high ** 2);
      rig.ndc *= 1 - high;
    }
    if (f >= end) {
      const team = teams[f - end]!;
      const rise = ease((f - end) / ((finish.startFrame - end) * 0.67));
      const zoom = ease((f - finish.startFrame) / (finish.durationFrames - fps * 0.85));
      // Logarithmic altitude: even a long ride keeps the first seconds of the
      // pull-out legible. Pan at the same spatial scale as the growing view.
      const ratio = Math.max(1, overview.height / teamHeight);
      const pan = ratio > 1.001 ? (ratio ** zoom - 1) / (ratio - 1) : zoom;
      rig.center = blend(blend(rig.center, team.center, rise), overview.center, pan);
      rig.height = mix(rig.height, teamHeight, rise) * ratio ** zoom;
      rig.back = mix(rig.back, teamHeight * 0.72, rise) * (1 - zoom) + zoom * 0.1;
      rig.yaw = rigs[end - 1]!.yaw;
      rig.yaw += wrapAngleRad(NORTH_UP_YAW - rig.yaw) * ease((f - end) / (total - end - fps));
      rig.ndc = mix(rig.ndc, -0.12, rise) * (1 - zoom);
      rig.overview = zoom;
    }
    rigs.push(rig);
  }

  // Tracking may pause inside a shot. Leave the close-up before the gap, using
  // the shared director's live group anchor until the rider is visible again.
  if (missing.includes(1)) {
    const margin = Math.round(fps * 0.35);
    const fallback = smoothSymmetric(windowMax(missing, margin, margin), margin);
    for (let f = 0; f < finish.startFrame; f++) {
      const rig = rigs[f]!;
      const u = fallback[f]! * (1 - ease((f - end) / (finish.startFrame - end)));
      if (!u) continue;
      const riders = plan[f]!.riders;
      const fallbackRider = riders.find(r => r.id === base[f]!.subjectId && visible(r)) ?? riders.find(visible);
      if (fallbackRider) rig.center = blend(rig.center, point(fallbackRider), u);
      rig.height = mix(rig.height, Math.max(28, rig.height), u);
      rig.back = mix(rig.back, Math.max(36, rig.back), u);
      rig.closeup = false;
      if (!visible(rig.subject)) {
        rig.subject = fallbackRider ?? rig.subject;
      }
    }
  }

  const yaws = headings(rigs.map(r => r.yaw), fps);
  const lifts = rigs.map((rig, f) => {
    const yaw = yaws[f]!, hx = Math.sin(yaw), hz = Math.cos(yaw);
    const [x, y, z] = rig.center;
    let minY = heightAt(x - hx * rig.back, z - hz * rig.back) + PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M;
    if (rig.height < 180 && rig.back >= 8.5) {
      const clear = unblockCameraLineOfSight({
        terrain: scene.nearTerrain, corridorXZ: buildLocalRoadCorridorXZ(scene.route, rig.subject.distM),
        anchorX: x, anchorY: y, anchorZ: z, hx, hz, rx: -hz, rz: hx,
        desiredBackDist: rig.back, desiredCamHeight: rig.height, desiredSideOffset: 0,
        subjectPoints: [point(rig.subject)],
      });
      minY = Math.max(minY, clear.camY);
      // The shared solver may have pulled in. Check the actual flight path too,
      // keeping our horizontal distance continuous across the transition.
      const [sx, sy, sz] = point(rig.subject);
      for (const u of [0.25, 0.5, 0.75]) {
        const ground = heightAt(mix(sx, x - hx * rig.back, u), mix(sz, z - hz * rig.back, u));
        minY = Math.max(minY, sy + (ground + 0.5 - sy) / u);
      }
    }
    return Math.max(0, minY - y - rig.height);
  });
  const w = Math.round(fps * 0.23);
  const lift = smoothSymmetric(windowMax(lifts, w, w), w);
  return rigs.map((rig, f) => {
    const yaw = yaws[f]!, hx = Math.sin(yaw), hz = Math.cos(yaw);
    const [x, y, z] = rig.center;
    const height = rig.height + lift[f]!;
    const position: Vec = [x - hx * rig.back, y + height, z - hz * rig.back];
    const pitch = Math.atan2(height, rig.back) + Math.atan(rig.ndc * tan);
    const target: Vec = [x, position[1] - rig.back * Math.tan(pitch), z];
    return {
      clock: plan[f]!.clock, trackingRiders: plan[f]!.clock.tracking ? plan[f]!.riders : undefined,
      ...base[f]!, position, target, yaw, pitchDeg: pitch / rad, heightM: height + 2,
      subjectId: visible(rig.subject) ? rig.subject.id : base[f]!.subjectId, closeup: rig.closeup, overview: rig.overview,
    };
  });
}

/** Leave a fixed corridor for the camera and palm fronds (up to ~5 m).
 * Filter procedural trees once for the whole flight so they never pop in and out. */
export function trackingCorridor(frames: readonly {
  position: Vec; target: Vec; clock: { tracking: boolean };
}[]) {
  const tracking = frames.filter(p => p.clock.tracking);
  return (x: number, z: number) => tracking.some(({ position: a, target: b }) =>
    distSqPointToSegment2D(x, z, a[0], a[2], b[0], b[2]) < 7 ** 2);
}
