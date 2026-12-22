import { expect, it } from 'vitest';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { YANGMINGSHAN_SCENE_FIXTURE as fixture } from './fixtures/yangmingshanScene.js';
import { alignPaintedRiders, sampleTrackingShot } from './riderMotion.js';
import { adaptRecapScene, evaluateSceneRidersAtVideoMs } from './sceneAdapter.js';
import { buildPaintedTimeline } from './timeline.js';

it('keeps the bike on the local tangent through Yangmingshan hairpins at recap speed', () => {
  const scene = adaptRecapScene(fixture);
  const timeline = buildPaintedTimeline(fixture, 30, scene);
  const ride = timeline.segments.find(s => s.kind === 'ride')!;
  let worst = 0, turns = 0;
  for (let f = ride.startFrame; f < ride.endFrame; f++) {
    const states = evaluateSceneRidersAtVideoMs(scene, timeline, f / timeline.fps * 1000);
    for (const r of alignPaintedRiders(scene, states)) {
      if (!r.active) continue;
      const at = (d: number) => sampleRouteAtDistance(scene.route, r.distM + d);
      const a = at(-0.5), b = at(0.5);
      const yaw = Math.atan2(b.x - a.x, b.z - a.z);
      if (Math.abs(wrapAngleRad(at(25).yaw - at(-25).yaw)) > Math.PI / 2) turns++;
      worst = Math.max(worst, Math.abs(wrapAngleRad(r.sample.yaw - yaw)));
    }
  }
  expect(turns).toBeGreaterThan(0);
  expect(worst * 180 / Math.PI).toBeLessThanOrEqual(10);
});

it('follows the actual free-ride segment and never bridges a masked gap during a shot', () => {
  const scene = adaptRecapScene(fixture);
  const { riderId, color } = scene.riders[0]!;
  const t = scene.activityStartMs;
  const trail = {
    riderId, color, totalDistM: 20, startT: t, endT: t + 6000,
    segments: [
      [{ x: 0, z: 0, t, distM: 0 }, { x: 10, z: 0, t: t + 2000, distM: 10 }],
      [{ x: 15, z: 5, t: t + 4000, distM: 10 }, { x: 15, z: 15, t: t + 6000, distM: 20 }],
    ],
  };
  const at = (ms: number) => sampleTrackingShot(scene, t + ms, {
    localTrailsById: new Map([[riderId, trail]]), heightAt: () => 12,
  })[0]!;
  expect(at(1000)).toMatchObject({ worldX: 5, worldZ: 0, sample: { yaw: Math.PI / 2 } });
  expect(at(3000).active).toBe(false);
  expect(at(5000)).toMatchObject({ worldX: 15, worldZ: 10, sample: { yaw: 0 } });
});
