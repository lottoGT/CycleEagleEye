import { expect, it } from 'vitest';
import { wrapAngleRad } from '../toon/cameraDirector.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { YANGMINGSHAN_SCENE_FIXTURE as fixture } from './fixtures/yangmingshanScene.js';
import { alignPaintedRiders, paintedRoadScene, computeCorneringLeanRad, sampleTrackingShot } from './riderMotion.js';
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

it('leans naturally into turns and stays level on straights within ±13 deg', () => {
  const straight = [
    { x: 0, y: 0, z: 0, segmentDistM: 0, totalDistM: 0, totalGainM: 0, lat: 0, lng: 0, eleM: 0, gradePct: 0 },
    { x: 0, y: 0, z: 100, segmentDistM: 100, totalDistM: 100, totalGainM: 0, lat: 0, lng: 0, eleM: 0, gradePct: 0 },
  ];
  expect(computeCorneringLeanRad(straight, 50)).toBe(0);

  const scene = adaptRecapScene(fixture);
  let maxLean = 0;
  for (let d = 50; d < scene.totalRouteDistM - 50; d += 20) {
    const lean = Math.abs(computeCorneringLeanRad(scene.route, d));
    expect(lean).toBeLessThanOrEqual(0.22 + 1e-6);
    maxLean = Math.max(maxLean, lean);
  }
  expect(maxLean).toBeGreaterThan(0.05);
});

it('keeps all painted riders to the right through bends, preserving bike paths and one-way lanes', async () => {
  const { computePaintedCameraTrack } = await import('./paintedDirector.js');
  const { buildMapWorldIndex } = await import('../map3d/world.js');
  const { signedLaneOffset } = await import('./traffic.js');
  const scene = adaptRecapScene(fixture);
  const timeline = buildPaintedTimeline(fixture, 30, scene);
  const map = buildMapWorldIndex({
    roads: [{ kind: 'tertiary', points: fixture.route!.map(p => [p.lat, p.lng]) }],
    areas: [], buildings: [], attributions: [], truncated: false,
  }, scene);
  const frames = computePaintedCameraTrack(scene, timeline, { mapIndex: map });
  let checks = 0;
  for (const frame of frames) {
    if (frame.trackingRiders) expect(frame.trackingRiders).toBe(frame.sceneRiders);
    for (const rider of frame.sceneRiders!) {
      if (!rider.active) continue;
      const lateral = signedLaneOffset(rider.sample, rider.worldX, rider.worldZ);
      expect(lateral - 0.7).toBeGreaterThan(0.33);
      expect(lateral + 0.7).toBeLessThan(3.96);
      checks++;
    }
  }
  expect(checks).toBeGreaterThan(100);
  const active = frames.find(f => f.sceneRiders?.some(r => r.active))!.sceneRiders!.find(r => r.active)!;
  const original = { ...active, lateralOffsetM: 0, worldX: active.sample.x, worldZ: active.sample.z };
  for (const kind of ['cycleway', 'path', 'residential'] as const) {
    Object.assign(map.roads[0]!, { kind, oneway: kind === 'residential' });
    expect(alignPaintedRiders(scene, [original], undefined, map)[0]!.lateralOffsetM).toBe(0);
  }
});

it('keeps distance and elevation samples while preventing spline reversal after a long straight', () => {
  const scene = adaptRecapScene(fixture);
  const route = [0, 116, 124, 129, 140].map(x => ({...scene.route[0]!, x, z: 0, segmentDistM: x, totalDistM: x}));
  const road = paintedRoadScene({...scene,route});
  expect(road.route.map(p => p.segmentDistM)).toEqual(expect.arrayContaining(route.map(p => p.segmentDistM)));
  expect(road.elevationProfile).toBe(scene.elevationProfile);
  for (let x = 116; x < 129; x++) {
    expect(sampleRouteAtDistance(road.route, x + 1).x).toBeGreaterThan(sampleRouteAtDistance(road.route, x).x);
  }
});

it('turns continuously between right lanes at a retraced apex', () => {
  const scene = adaptRecapScene(fixture);
  const route = [0, 10, 20, 10, 0].map((x, i) => ({...scene.route[0]!, x, z: 0, segmentDistM: i*10}));
  const state = sampleTrackingShot(scene,scene.riders[0]!.points[0]!.t)[0]!;
  const at = (distM: number) => alignPaintedRiders({...scene,route}, [{
    ...state, distM, active:true, sample:sampleRouteAtDistance(route,distM),
  }])[0]!;
  expect(at(15).worldZ).toBeGreaterThan(1);
  expect(at(25).worldZ).toBeLessThan(-1);
  for (let d = 15; d < 25; d+=0.25) {
    const a=at(d), b=at(d+0.25);
    expect(Math.hypot(a.worldX-b.worldX,a.worldZ-b.worldZ)).toBeLessThan(0.3);
  }
});
