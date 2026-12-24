import { smoothSymmetric, windowMax, type DroneCameraFrame } from '../shared/droneCamera.js';
import { NORTH_UP_YAW } from '../shared/overviewCamera.js';
import { buildLocalRoadCorridorXZ, unblockCameraLineOfSight } from '../shared/cameraClearance.js';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import { PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M, PAINTED_ROAD_HALF_WIDTH_M, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from './constants.js';
import { distSqPointToSegment2D } from './buildingOcclusion.js';
import { buildCheerCrowdPlacements } from './cheerCrowds.js';
import { buildRoadsidePlan } from './roadsideAssets.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import type { EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { insideFootprint } from './paintedMap.js';
import { streetView } from './streetView.js';
import type { MapWorldIndex } from '../map3d/world.js';
import { sampleTrackingShot } from './riderMotion.js';
import { SUMMIT_MAIN_CLOSEUP_AVOID_DIST_M } from './summitSpotlight.js';
import { detectCoastalSeaSide } from './terrainStyle.js';
import type { PaintedTimeline, ScheduledSummitSpotlight } from './types.js';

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

export const PAINTED_CLOSEUP_SPEED = 5;
const MAX_SCREEN_KMH = 100;

// Bound the fastest recorded interval in the subject's shot, including descents
// after the cut. Never measure across a pause or between masked trail segments.
export function shotSpeed(
  segments: readonly (readonly { distM: number; t: number }[])[],
  startMs: number, durationMs: number, requested = PAINTED_CLOSEUP_SPEED, gapMs = Infinity,
) {
  let rate = Number.isFinite(requested) && requested > 0 ? requested : PAINTED_CLOSEUP_SPEED;
  for (const points of segments) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      if (a.t >= startMs + durationMs * rate) break;
      const dt = b.t - a.t;
      if (b.t <= startMs || dt <= 0 || dt > gapMs) continue;
      const kmh = Math.abs(b.distM - a.distM) * 3600 / dt;
      if (kmh > 0) rate = Math.min(rate, MAX_SCREEN_KMH / kmh);
    }
  }
  return rate;
}

interface Shot {
  view?: ReturnType<typeof streetView>;
  rate: number;
  start: number;
  focus: number;
  end: number;
  id: string;
  angle: number;
  height: number;
}

/** Allocate by remaining opportunities so a rider whose track ends early gets a turn. */
function schedule(scene: AdaptedPaintedScene, states: Rider[][], start: number, end: number,
  timeline: PaintedTimeline, heightAt: (x: number, z: number) => number,
  personal: string | null, opts?: EvaluateMap3dRidersOptions, speed?: number, map?: MapWorldIndex | null,
  summitSpotlights?: readonly ScheduledSummitSpotlight[]) {
  const { fps } = timeline;
  const span = end - start;
  const last = new Map<string, number>();
  for (let f = start; f < end; f++) {
    for (const r of states[f]!) if (visible(r)) last.set(r.id, f);
  }
  const count = Math.max(1, Math.round(span / (6 * fps)), Math.ceil(span / (7 * fps)),
    Math.min(personal ? 2 : last.size, Math.floor(span / (1.5 * fps))));
  const roadside = buildRoadsidePlan(scene, !!map?.roads.length, map);
  // 鏡頭選邊權重：專屬地標（+6）、路邊動物（+4）、特色店家／廟宇（+3）、一般建物與加油民眾（+1）
  const weightedScenery: Array<{ distM: number; sideM: number; weight: number }> = [
    ...roadside.buildings.map((b) => ({
      distM: b.feature.distM,
      sideM: b.feature.sideM,
      weight: b.feature.assetId
        ? 6
        : ['temple', 'convenience_store', 'betel_nut_stand', 'gas_station'].includes(b.feature.kind)
          ? 3
          : 1,
    })),
    ...roadside.animals.map((a) => ({ distM: a.distM, sideM: a.sideM, weight: 4 })),
    ...buildCheerCrowdPlacements(scene).spectators.map((s) => ({ distM: s.distM, sideM: s.sideM, weight: 1 })),
  ];
  const shots: Shot[] = [];
  const used = new Map<string, number>();
  let side = 1;
  for (let i = 0; i < count; i++) {
    const from = start + Math.round(i * span / count);
    let to = start + Math.round((i + 1) * span / count);
    // 若中途有坡頂特寫段落落在這段主線特寫中，先在坡頂插入點前乾淨收尾，避免鏡頭被硬切或重拍同坡頂
    if (summitSpotlights?.length) {
      for (const sp of summitSpotlights) {
        if (sp.baseInsertFrame > from + Math.round(fps * 1.2) && sp.baseInsertFrame < to) {
          to = sp.baseInsertFrame;
        }
      }
    }
    // Approach from above on the recap clock before locking on at a fixed rate.
    const focus = from + Math.round(Math.min(1.15 * fps, (to - from) / 3));
    const candidates = states[focus]!.filter(visible);
    // 主線特寫若剛好鄰近坡頂段落（時間近且里程在 85 m 內），優先改拍尚未到坡頂的車手，避免同一畫面連播兩次
    const nearSummit = (r: Rider) =>
      summitSpotlights?.some(
        (sp) =>
          Math.abs(focus - sp.baseInsertFrame) <= Math.round(fps * 3.0) &&
          Math.abs(r.distM - sp.anchorDistM) <= SUMMIT_MAIN_CLOSEUP_AVOID_DIST_M,
      ) ?? false;
    const priority = (r: Rider) => (r.id === personal ? -1 : used.get(r.id) ?? 0) + (nearSummit(r) ? 10 : 0);
    candidates.sort((a, b) => priority(a) - priority(b) || last.get(a.id)! - last.get(b.id)!);
    const rider = candidates[0];
    if (!rider) continue;
    // 若連唯一候選也在緊鄰坡頂前（< 1.5 s）且距離坡頂 85 m 內，提早結束特寫拉高轉場，不重複拍坡頂
    if (
      summitSpotlights?.some(
        (sp) =>
          sp.baseInsertFrame > focus &&
          sp.baseInsertFrame - focus <= Math.round(fps * 2.2) &&
          Math.abs(rider.distM - sp.anchorDistM) <= SUMMIT_MAIN_CLOSEUP_AVOID_DIST_M,
      )
    ) {
      to = Math.min(to, Math.max(focus + 1, from + Math.round(fps * 0.8)));
    }
    used.set(rider.id, (used.get(rider.id) ?? 0) + 1);
    // Look across the road towards landmarks, animals, and busier shoulders.
    const lo = rider.distM - 15;
    let balance = 0;
    for (const p of weightedScenery) {
      if (p.distM >= lo && p.distM <= lo + 115) balance += Math.sign(p.sideM) * p.weight;
    }
    if (balance && (!personal || i === 0)) side = -Math.sign(balance);
    // 正式版特寫輪替：有地圖時輪替「車後低角度（i%3=0）→ 側面平移（i%3=1）→ 斜角街景（i%3=2）」，
    // 保留街景選邊與 5× 時間規則；無地圖或個人版沿用既有角度配置。
    const angles = personal ? [32, 122, 58] : balance ? [20, 1, 8] : [20, 24, 36];
    const track = scene.riders.find(r => r.riderId === rider.id)!;
    const trail = opts?.localTrailsById?.get(rider.id);
    const rate = shotSpeed(trail?.segments ?? [track.points], timeline.activityTimeAtVideoMs(focus / fps * 1000),
      (to - focus) / fps * 1000, speed, trail ? Infinity : track.pauseGapThresholdMs);
    const fallback = side * angles[i % 3]! * rad;
    const view = map && streetView(map, [0, 0.5, 1].flatMap(u => {
      const ms = timeline.activityTimeAtVideoMs(focus / fps * 1000) + u * (to - 1 - focus) / fps * 1000 * rate;
      return sampleTrackingShot(scene, ms, opts, map).filter(r => r.id === rider.id && visible(r));
    }), side, Math.abs(fallback) > Math.PI / 2);
    let viewSide = view ? (Math.sign(view.angle) || side) : side;
    // 沿海路段：若一側在可視距離內鄰近海面，鏡頭移往靠陸側斜向望海，讓藍色海面自然入鏡
    let seaDir: -1 | 0 | 1 = 0;
    if (!personal && !view?.dense && !scene.isFallbackTerrain) {
      let seaVote = 0;
      const focusMs = timeline.activityTimeAtVideoMs((focus / fps) * 1000);
      const durMs = ((to - 1 - focus) / fps) * 1000 * rate;
      for (const u of [0, 0.5, 1]) {
        const sr =
          sampleTrackingShot(scene, focusMs + u * durMs, opts, map).find((r) => r.id === rider.id && visible(r)) ?? rider;
        seaVote += detectCoastalSeaSide(sr.worldX, sr.worldZ, sr.sample.yaw, heightAt, scene.originEleM, scene.isFallbackTerrain);
      }
      if (seaVote >= 2) seaDir = 1;
      else if (seaVote <= -2) seaDir = -1;
    }
    // 山坡路段（非密集街區且非沿海望海）：沿整段特寫（0..1 五點投票）評估兩側地形高差，優先選下坡山谷側，避免鏡頭落入上坡山壁或擋土牆後
    if (map && !personal && !view?.dense && seaDir === 0) {
      let sumPos = 0;
      let sumNeg = 0;
      let samplesN = 0;
      const focusMs = timeline.activityTimeAtVideoMs((focus / fps) * 1000);
      const durMs = ((to - 1 - focus) / fps) * 1000 * rate;
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        const sr =
          sampleTrackingShot(scene, focusMs + u * durMs, opts, map).find((r) => r.id === rider.id && visible(r)) ?? rider;
        const yPos = sr.sample.yaw + 74 * rad;
        const yNeg = sr.sample.yaw - 74 * rad;
        sumPos += roadside.heights.carvedAt(sr.worldX - Math.sin(yPos) * 20, sr.worldZ - Math.cos(yPos) * 20);
        sumNeg += roadside.heights.carvedAt(sr.worldX - Math.sin(yNeg) * 20, sr.worldZ - Math.cos(yNeg) * 20);
        samplesN++;
      }
      const hPos = sumPos / Math.max(1, samplesN);
      const hNeg = sumNeg / Math.max(1, samplesN);
      if (Math.abs(hPos - hNeg) > 2.2) {
        viewSide = hPos < hNeg ? 1 : -1;
      }
    }
    const shotAngle = seaDir !== 0
      ? seaDir * [36, 52, 32][i % 3]! * rad
      : !map || personal
        ? (view?.angle ?? fallback)
        : i % 3 === 0
          ? (view?.dense ? viewSide * 24 : 25) * rad
          : i % 3 === 1
            ? (view?.dense ? viewSide * 34 : 24) * rad
            : (view?.dense ? view.angle : viewSide * 15 * rad);
    const shotHeight = seaDir !== 0
      ? [8.5, 10.2, 10.8][i % 3]!
      : !map || personal
        ? [8, 7.5, 8.5][i % 3]!
        : [6.4, 6.8, 8.2][i % 3]!;
    shots.push({ rate, start: from, focus, end: to, id: rider.id, view,
      angle: shotAngle, height: shotHeight });
  }
  return { shots, roadside };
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
  wide: number;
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
  const sceneActivityMs = timeline.activityTimeAtVideoMs(t0) + (hudMs - t0) * (shot?.rate ?? 1);
  const toCut = (s?: Shot) => s ? Math.max(0, s.end - 1 - f, f - s.end) : Infinity;
  const distance = Math.min(toCut(shot), toCut(previous));
  const cloud = 1 - ease(distance / (timeline.fps * 0.23));
  return { hudMs, sceneActivityMs, cloud, tracking: Boolean(tracking) };
}

export function paintedFlight(
  scene: AdaptedPaintedScene, timeline: PaintedTimeline, base: DroneCameraFrame[],
  live: Rider[][], heightAt: (x: number, z: number) => number, personal: string | null,
  riderOpts?: EvaluateMap3dRidersOptions, speed?: number, map?: MapWorldIndex | null,
  summitSpotlights?: readonly ScheduledSummitSpotlight[],
) {
  const { fps } = timeline;
  const ride = timeline.segments.find(s => s.kind === 'ride')!;
  const finish = timeline.segments.find(s => s.kind === 'finish')!;
  const start = ride.startFrame, end = ride.endFrame, total = timeline.finishEndFrame;
  const { shots, roadside } = schedule(scene, live, start, end, timeline, heightAt, personal, riderOpts, speed, map, summitSpotlights);
  if (!shots.length) return base.map((frame, f) => ({
    ...frame, closeup: false, clock: shotClock(timeline, f), trackingRiders: undefined,
  }));
  let index = 0;
  let lastRiders: Rider[] = [];
  const plan = live.map((row, f) => {
    while (shots[index + 1] && f >= shots[index + 1]!.start) index++;
    const shot = shots[index]!;
    const clock = shotClock(timeline, f, shot, shots[index - 1]);
    const riders = clock.tracking ? sampleTrackingShot(scene, clock.sceneActivityMs, riderOpts, map) : row;
    // computePedalPose multiplies absolute video time by the current rpm.
    // Compensate changes in rpm so the crank phase stays continuous.
    if (clock.tracking) {
      const previous = f === shot.focus ? row : lastRiders;
      for (const [i, r] of riders.entries()) {
        const prev = previous[i]!;
        r.phaseOffsetRad = prev.phaseOffsetRad + (r.cadenceRpm - prev.cadenceRpm) * f / fps * Math.PI / 30;
      }
    }
    lastRiders = riders;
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
    const wide = shot.view?.dense ? 1 - high : 0;
    // Begin lining up during the descent, before the viewer sees the tracking shot.
    const entry = shot.view && f < shot.focus ? plan[shot.focus]!.riders.find(r => r.id === shot.id) : null;
    // 市區近距特寫若同行車友在 14 m 內，取景中心略往車隊中點微移，避免伴行車手被畫面左右邊緣切半。
    let center = point(subject);
    if (wide > 0.01) {
      const subPt = center;
      let minX = subPt[0], maxX = subPt[0], minZ = subPt[2], maxZ = subPt[2];
      let hasCompanion = false;
      for (const r of riders) {
        if (r.id === subject.id || !visible(r)) continue;
        if (Math.hypot(r.worldX - subPt[0], r.worldZ - subPt[2]) <= 14) {
          minX = Math.min(minX, r.worldX);
          maxX = Math.max(maxX, r.worldX);
          minZ = Math.min(minZ, r.worldZ);
          maxZ = Math.max(maxZ, r.worldZ);
          hasCompanion = true;
        }
      }
      if (hasCompanion) {
        center = blend(subPt, [(minX + maxX) * 0.5, subPt[1], (minZ + maxZ) * 0.5], 0.85 * Math.min(1, wide * 1.25));
      }
    }
    // 非密集路段先近拍，再平順拉遠，延長路肩小動物的入鏡時間。
    const rig: Rig = {
      wide,
      center,
      height: mix(shot.height - 2, 42, high) + 5 * wide,
      back: mix(shot.view && !shot.view.dense ? 14 + 8 * ease((f - shot.focus - 1.15 * fps) / (1.4 * fps)) : 26, 58, high) - 2 * wide,
      yaw: (entry ?? subject).sample.yaw + shot.angle,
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
      for (const u of [0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) {
        const ground = heightAt(mix(sx, x - hx * rig.back, u), mix(sz, z - hz * rig.back, u));
        minY = Math.max(minY, sy + (ground + 1.8 - sy) / u);
      }
    }
    // A switchback can put another stretch of raised roadway between the
    // camera and the bike. Check the rendered roadbed as well as the raw DEM.
    const camX = x - hx * rig.back, camZ = z - hz * rig.back;
    const { carvedAt } = roadside.heights;
    const targets = f >= end && f < finish.startFrame ? live[f]!.filter(visible) : [rig.subject];
    for (const r of targets) {
      const sx = r.worldX, sz = r.worldZ, sy = r.worldY + 0.35;
      const distance = Math.hypot(camX - sx, camZ - sz);
      const steps = Math.min(60, Math.max(10, Math.ceil(distance / 1.5)));
      for (let i = 1; i < steps; i++) {
        const u = i / steps;
        const px = mix(sx, camX, u), pz = mix(sz, camZ, u);
        const ground = carvedAt(px, pz);
        // Include the guardrail at the edge, but never raise the camera for
        // the pavement directly under the rider.
        const edge = map && u * distance > 1.5 && u * distance < 12 &&
          roadside.heights.distToRouteSq(px, pz) > PAINTED_ROAD_HALF_WIDTH_M ** 2;
        const top = ground + (edge ? 2.55 : 0.65);
        minY = Math.max(minY, sy + (top - sy) / u);
      }
    }
    // Only nearby footprints can cross a low tracking shot.
    if (map && rig.height < 40) {
      const { worldX: sx, worldZ: sz, worldY: sy } = rig.subject;
      for (const b of map.buildings) {
        if (b.minX > Math.max(sx, camX) || b.maxX < Math.min(sx, camX) ||
            b.minZ > Math.max(sz, camZ) || b.maxZ < Math.min(sz, camZ)) continue;
        for (let i = 2; i <= 20; i++) {
          const u = i / 20;
          if (!insideFootprint(mix(sx, camX, u), mix(sz, camZ, u), b.ring)) continue;
          const roof = carvedAt(b.cx, b.cz) + b.heightM + 0.6;
          minY = Math.max(minY, sy + (roof - sy) / u);
          break;
        }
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
    const fov = base[f]!.fov + 6 * rig.wide;
    // When terrain clearance raises the camera, tilt up enough to keep the
    // far street below the HUD. Reserve the lower fifth for wheels and trail.
    const ndc = rig.ndc - rig.wide * Math.min(0.27, lift[f]! * 0.045);
    const pitch = Math.atan2(height, rig.back) + Math.atan(ndc * Math.tan(fov * rad / 2));
    const target: Vec = [x, position[1] - rig.back * Math.tan(pitch), z];
    return {
      clock: plan[f]!.clock, trackingRiders: plan[f]!.clock.tracking ? plan[f]!.riders : undefined,
      ...base[f]!, position, target, yaw, fov, pitchDeg: pitch / rad, heightM: height + 2,
      subjectId: visible(rig.subject) ? rig.subject.id : base[f]!.subjectId, closeup: rig.closeup, overview: rig.overview,
    };
  });
}

/** Leave a fixed corridor for the camera and palm fronds (up to ~5 m).
 * Filter procedural trees once for the whole flight so they never pop in and out. */
export function trackingCorridor(frames: readonly {
  position: Vec; target: Vec; clock: { tracking: boolean }; heightM?: number;
}[]) {
  // A tile may hold thousands of trees. Only check rays crossing the same 32 m cell.
  const bucket = (v: number) => Math.floor(v / 32);
  const cells = new Map<string, { ax: number; az: number; bx: number; bz: number; rSq: number }[]>();
  const addSegment = (ax: number, az: number, bx: number, bz: number, r: number) => {
    const seg = { ax, az, bx, bz, rSq: r * r };
    for (let i = bucket(Math.min(ax, bx) - r); i <= bucket(Math.max(ax, bx) + r); i++) {
      for (let j = bucket(Math.min(az, bz) - r); j <= bucket(Math.max(az, bz) + r); j++) {
        const key = `${i},${j}`;
        const list = cells.get(key) ?? [];
        list.push(seg);
        cells.set(key, list);
      }
    }
  };
  for (const frame of frames) {
    const { position: a, target: b } = frame;
    if (frame.clock.tracking) {
      addSegment(a[0], a[2], b[0], b[2], 7);
    } else if (frame.heightM !== undefined && frame.heightM < 75) {
      // 低空進出鏡頭或拉升初期（非 tracking 段）：只保護鏡頭前方短距內不撞進樹冠，不清空整片山坡
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const len = Math.hypot(dx, dz);
      const u = len > 1e-3 ? Math.min(1, 18 / len) : 0;
      addSegment(a[0], a[2], a[0] + dx * u, a[2] + dz * u, 7.5);
    }
  }
  return (x: number, z: number) => cells.get(`${bucket(x)},${bucket(z)}`)?.some((s) =>
    distSqPointToSegment2D(x, z, s.ax, s.az, s.bx, s.bz) < s.rSq) ?? false;
}
