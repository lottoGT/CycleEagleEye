import { describe, expect, it } from 'vitest';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { projectToScreen } from '../shared/droneCamera.js';
import { NORTH_UP_YAW } from '../shared/overviewCamera.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import { buildCheerCrowdPlacements, cheerVisibility } from './cheerCrowds.js';
import { generateMountainDecorPlacements } from './mountainFeatures.js';
import { computePedalPose } from '../toon/pedalIk.js';
import { shotSpeed, PAINTED_MAX_YAW_DEG_S, trackingCorridor } from './closeups.js';
import { RECAP_VIDEO_FPS as fps, RECAP_VIDEO_HEIGHT as H, RECAP_VIDEO_WIDTH as W } from './constants.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import { SYNTHETIC_300KM_SCENE_FIXTURE } from './fixtures/syntheticLongRouteScene.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { evaluateSceneRidersAtVideoMs, sampleRiderTrackAtTime } from './sceneAdapter.js';
import { buildPaintedTimeline } from './timeline.js';

const showcase = buildReadmeShowcaseSceneFixture();

function prepare(scene: typeof showcase, riderId: string | null = null) {
  const adapted = adaptMap3dScene(scene, riderId, false);
  const timeline = buildPaintedTimeline(scene, fps, adapted, { riderId });
  const times: number[] = [];
  const evaluateRiders = (ms: number) => {
    times.push(ms);
    return evaluateSceneRidersAtVideoMs(adapted, timeline, ms);
  };
  const frames = computePaintedCameraTrack(adapted, timeline, { riderId, evaluateRiders });
  const ridersAt = (f: number) => frames[f]!.trackingRiders ?? evaluateSceneRidersAtVideoMs(adapted, timeline, times[f]!);
  return { adapted, timeline, times, frames, ridersAt };
}

for (const [name, scene] of [['showcase', showcase], ['Yangmingshan', YANGMINGSHAN_SCENE_FIXTURE]] as const) {
  describe(name, () => {
    const { adapted, timeline, times, frames, ridersAt } = prepare(scene);

    it('gives every visible rider a medium shot with the horizon in frame, including early departures', () => {
      const counts = new Map<string, number>();
      expect(times).toEqual(frames.map((_, f) => f / fps * 1000));
      for (const pose of frames.filter(p => p.closeup && !p.summitSpotlight)) {
        const r = ridersAt(pose.frame).find(r => r.id === pose.subjectId)!;
        expect(r.active).toBe(true);
        const head = projectToScreen(pose, [r.worldX, r.worldY + 4.1, r.worldZ], W, H);
        const feet = projectToScreen(pose, [r.worldX, r.worldY, r.worldZ], W, H);
        expect(head.depth).toBeGreaterThan(0);
        expect(head.x).toBeGreaterThan(W * 0.35);
        expect(head.x).toBeLessThan(W * 0.65);
        expect((feet.y - head.y) / H).toBeGreaterThanOrEqual(1 / 6);
        expect((feet.y - head.y) / H).toBeLessThanOrEqual(1 / 5);
        expect(pose.pitchDeg).toBeLessThan(pose.fov / 2);
        counts.set(r.id, (counts.get(r.id) ?? 0) + 1);
      }
      for (const r of scene.riders) expect(counts.get(r.id) ?? 0, r.id).toBeGreaterThan(fps / 3);
    });

    it('advances the HUD normally, tracks all riders at 5× and hides every return to live time', () => {
      let cuts = 0, moving = 0;
      for (const p of frames) {
        const { hudMs, sceneActivityMs, tracking, cloud } = p.clock;
        const prev = frames[p.frame - 1];
        expect(hudMs).toBe(times[p.frame]);
        if (prev) expect(hudMs).toBeGreaterThan(prev.clock.hudMs);
        if (p.summitSpotlight) {
          // 坡頂特寫段落進入邊界由不透明雲霧遮蓋；段落內各車手之間為乾淨短切（不閃白畫面）
          if (prev && !prev.summitSpotlight) {
            expect([prev.clock.cloud, cloud]).toEqual([1, 1]);
          }
          continue;
        }
        if (prev?.summitSpotlight) {
          // 坡頂特寫結束返回主時間軸也由不透明雲霧遮蓋
          expect([prev.clock.cloud, cloud]).toEqual([1, 1]);
          continue;
        }
        if (!tracking || !prev?.clock.tracking) {
          expect(sceneActivityMs).toBe(timeline.activityTimeAtVideoMs(hudMs));
          if (prev?.clock.tracking) {
            expect([prev.clock.cloud, cloud]).toEqual([1, 1]);
            cuts++;
          }
          continue;
        }
        expect(p.segment).toBe('ride');
        expect(sceneActivityMs - prev.clock.sceneActivityMs).toBeCloseTo(5000 / fps, 3);
        for (const [i, r] of p.trackingRiders!.entries()) {
          const before = prev.trackingRiders![i]!;
          if (!r.active || !before.active) continue;
          const distance = r.distM - before.distM;
          // A frame can straddle a speed change or the start of a rest stop.
          const expected = sampleRiderTrackAtTime(adapted.riders[i]!, prev.clock.sceneActivityMs + 5000 / fps);
          expect(r.distM).toBeCloseTo(expected.distM, 4);
          const angle = computePedalPose(p.frame, fps, r.cadenceRpm, r.phaseOffsetRad).crankAngle;
          const last = computePedalPose(prev.frame, fps, before.cadenceRpm, before.phaseOffsetRad).crankAngle;
          expect((last - angle) * fps * 30 / Math.PI).toBeCloseTo(before.cadenceRpm, 6);
          expect(before.cadenceRpm).toBeLessThanOrEqual(96);
          if (distance > 0.01) moving++;
          const tangent = sampleRouteAtDistance(adapted.route, r.distM, 0.5);
          expect(Math.abs(wrapAngleRad(r.sample.yaw - tangent.yaw))).toBeLessThan(10 * Math.PI / 180);
        }
      }
      expect(moving).toBeGreaterThan(fps * scene.riders.length);
      expect(cuts).toBe(scene.riders.length);
    });

    it('limits actual view yaw through every transition, including the last pull-out', () => {
      const rates = frames.slice(1).flatMap((p, i) => {
        const prev = frames[i]!;
        // 坡頂固定機位進出（雲霧遮蔽）與坡頂段落內不列入主線平滑角速限
        if (p.summitSpotlight || prev.summitSpotlight) return [];
        return [Math.abs(wrapAngleRad(p.viewYaw - prev.viewYaw)) * fps];
      });
      expect(Math.max(...rates)).toBeLessThanOrEqual(PAINTED_MAX_YAW_DEG_S * Math.PI / 180 + 1e-8);
      expect(frames.at(-1)!.yaw).toBeCloseTo(NORTH_UP_YAW, 9);
      expect(Math.abs(frames.at(-1)!.viewYaw)).toBeCloseTo(Math.PI, 9);
    });

    it('frames the whole team before the centered north-up route with margins', () => {
      const group = frames[timeline.segments.find(s => s.kind === 'finish')!.startFrame - fps]!;
      const last = frames.at(-1)!;
      expect(last.heightM).toBeGreaterThan(group.heightM);
      const riders = ridersAt(group.frame).filter(r => r.active);
      expect(riders.length).toBeGreaterThan(1);
      const projected = [
        ...riders.map(r => projectToScreen(group, [r.worldX, r.worldY + 4, r.worldZ], W, H)),
        ...adapted.route.map(p => projectToScreen(last, [p.x, p.y, p.z], W, H)),
      ];
      for (const { x, y, depth } of projected) {
        expect(depth).toBeGreaterThan(0);
        expect(Math.abs(x / W - 0.5)).toBeLessThan(0.42);
        expect(Math.abs(y / H - 0.5)).toBeLessThan(0.42);
      }
    });
  });
}

it('flies from behind to a front quarter view of the same personal rider deterministically', () => {
  const { frames, ridersAt } = prepare(showcase, 'd2');
  const shots = frames.filter(p => p.closeup);
  expect(new Set(shots.map(p => p.subjectId))).toEqual(new Set(['d2']));
  const angles = shots.map(p => Math.abs(wrapAngleRad(p.viewYaw - ridersAt(p.frame)[1]!.sample.yaw)));
  expect(Math.min(...angles)).toBeLessThan(Math.PI / 4);
  expect(Math.max(...angles)).toBeGreaterThan(Math.PI / 2);
  expect(frames).toEqual(prepare(showcase, 'd2').frames);
});

it('leaves a personal close-up ahead of a tracking gap and returns afterwards', () => {
  const adapted = adaptMap3dScene(showcase, 'd2', false);
  const timeline = buildPaintedTimeline(showcase, fps, adapted, { riderId: 'd2' });
  // A missing interval in the actual track, independent of the fast HUD.
  const rider = adapted.riders[1]!;
  const original = computePaintedCameraTrack(adapted, timeline, { riderId: 'd2' });
  const center = original[258]!.clock.sceneActivityMs;
  const point = rider.points[1]!;
  rider.points = Array.from({ length: 61 }, (_, i) => ({
    ...point, t: center + (i - 30) * 500, distM: 160 + i * 1,
  })).filter(p => Math.abs(p.t - center) >= 2500);
  rider.pauseGapThresholdMs = 2500;
  const frames = computePaintedCameraTrack(adapted, timeline, { riderId: 'd2' });
  expect(frames[223]!.closeup).toBe(true);
  expect(frames[243]!.heightM).toBeGreaterThan(15);
  expect(frames[258]!.subjectId).not.toBe('d2');
  expect(frames[258]!.closeup).toBe(false);
  expect(frames[297]!.subjectId).toBe('d2');
  expect(frames[297]!.closeup).toBe(true);
});

it('fits a 300 km route and distributes multiple full-length turns on a long ride', () => {
  const { adapted, frames, timeline } = prepare(SYNTHETIC_300KM_SCENE_FIXTURE);
  const ride = timeline.segments.find(s => s.kind === 'ride')!;
  const starts = frames.filter(p => p.segment === 'ride' && frames[p.frame - 1]!.subjectId !== p.subjectId);
  expect(starts.length).toBeGreaterThan(adapted.riders.length * 2);
  const seconds = ride.durationFrames / (starts.length + 1) / fps;
  expect(seconds).toBeGreaterThanOrEqual(4);
  expect(seconds).toBeLessThanOrEqual(7);
  for (const p of adapted.route) {
    const { x, y, depth } = projectToScreen(frames.at(-1)!, [p.x, p.y, p.z], W, H);
    expect(depth).toBeGreaterThan(0);
    expect(Math.abs(x / W - 0.5)).toBeLessThan(0.42);
    expect(Math.abs(y / H - 0.5)).toBeLessThan(0.42);
  }
});

it('clears signs in the sightline but keeps the roadside crowd', () => {
  const { adapted, frames, ridersAt } = prepare(showcase);
  const view = frames[304]!;
  const rider = ridersAt(304).find(r => r.id === view.subjectId)!;
  const signs = buildCheerCrowdPlacements(adapted).spectators.filter(s => s.action === 'sign');
  const scales = signs.map(s => cheerVisibility(s, view.position, [rider.worldX, rider.worldY + 2, rider.worldZ]));
  const foreground = { x: (rider.worldX + view.position[0]) / 2, y: rider.worldY,
    z: (rider.worldZ + view.position[2]) / 2 };
  expect(cheerVisibility(foreground, view.position, [rider.worldX, rider.worldY + 2, rider.worldZ])).toBe(0);
  expect(Math.max(...scales)).toBe(1);
});

it('keeps procedural palms out of the moving camera path without clearing the hillside', () => {
  const { adapted, frames } = prepare(YANGMINGSHAN_SCENE_FIXTURE);
  const { betelPalms } = generateMountainDecorPlacements(adapted);
  const inShot = trackingCorridor(frames);
  const nearLens = betelPalms.filter(p => frames.some(pose =>
    pose.clock.tracking && Math.hypot(p.x - pose.position[0], p.z - pose.position[2]) < 7));
  expect(nearLens.length).toBeGreaterThan(0);
  expect(nearLens.every(p => inShot(p.x, p.z))).toBe(true);
  expect(betelPalms.filter(p => inShot(p.x, p.z)).length).toBeLessThan(betelPalms.length / 5);
});

it('fixes the multiplier for the whole shot including a later descent and ignores tracking gaps', () => {
  const points = [{ t: 0, distM: 0 }, { t: 3600, distM: 8 }, { t: 7200, distM: 48 }];
  expect(shotSpeed([points], 0, 500)).toBe(5);
  expect(shotSpeed([points], 0, 2000)).toBe(2.5);
  expect(shotSpeed([points], 0, 2000, 8, 3000)).toBe(8);
  expect(shotSpeed([points.slice(0, 2), points.slice(2)], 0, 2000, 3)).toBe(3);
});
