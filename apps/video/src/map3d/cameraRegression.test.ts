/// <reference types="node" />
import { createHash } from 'node:crypto';
import { RECAP_VIDEO_FPS } from '@cgel/shared';
import { expect, it } from 'vitest';
import { YANGMINGSHAN_SCENE_FIXTURE as scene } from '../painted/fixtures/yangmingshanScene.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D } from '../shared/droneCamera.js';
import { makeHeightAt } from './geometry.js';
import { adaptMap3dScene } from './raceProgress.js';
import { buildMap3dTimeline } from './uniformTimeline.js';

it('preserves every map3d camera frame from 165ce7e on Yangmingshan', () => {
  const adapted = adaptMap3dScene(scene, null, false);
  const timeline = buildMap3dTimeline(scene, RECAP_VIDEO_FPS, adapted, { riderId: null, leaderRiderId: null, freeRide: false });
  const heightAt = makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const frames = computeDroneCameraTrack(adapted, timeline, { riderId: null, heightAt, preset: DRONE_PRESET_MAP3D });
  // One fingerprint per full frame, in order. Ignore sub-nanometre libm differences across CPUs.
  expect(frames.map(frame => {
    const json = JSON.stringify(frame, (_, v) => typeof v === 'number' ? +v.toFixed(9) : v);
    return createHash('sha256').update(json).digest('base64url').slice(0, 16);
  })).toMatchSnapshot();
});
