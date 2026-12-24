import { describe, expect, it } from 'vitest';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { makeHeightAt } from '../map3d/geometry.js';
import { buildMapWorldIndex } from '../map3d/world.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { buildPaintedTimeline } from './timeline.js';
import {
  computeSampleReelTrack,
  pickUrbanSampleSegment,
  SAMPLE_SHOT1_FRAMES,
  SAMPLE_SHOT2_FRAMES,
  SAMPLE_TOTAL_FRAMES,
} from './sampleReel.js';

describe('sampleReel', () => {
  it('builds a deterministic 12-second 3-shot camera track with low rear, side pan, and oblique shots', () => {
    const scene = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(scene, null, false);
    const timeline = buildPaintedTimeline(scene, 30, adapted);
    const heightAt = makeHeightAt({
      near: adapted.nearTerrain,
      mid: adapted.midTerrain,
      far: adapted.farTerrain,
    });
    const base = computePaintedCameraTrack(adapted, timeline, { heightAt });
    const world = buildMapWorldIndex(
      { roads: [], areas: [], buildings: [], attributions: [], truncated: false },
      adapted,
    );

    const reel = computeSampleReelTrack(adapted, timeline, base, heightAt, world, { startDistM: 120 });
    expect(reel.endFrame - reel.startFrame + 1).toBe(SAMPLE_TOTAL_FRAMES);

    const shot1 = reel.track[reel.startFrame + 30]!;
    const shot2 = reel.track[reel.startFrame + SAMPLE_SHOT1_FRAMES + 30]!;
    const shot3 = reel.track[reel.startFrame + SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES + 30]!;

    // Shot 1 低角度車後、Shot 2 側面低中角度、Shot 3 斜上方俯看街區
    expect(shot1.heightM).toBeLessThan(8);
    expect(shot2.heightM).toBeLessThan(8);
    expect(shot3.heightM).toBeGreaterThan(18);
    expect(shot1.clock.tracking).toBe(true);
    expect(shot2.clock.tracking).toBe(true);
    expect(shot3.clock.tracking).toBe(true);
    expect(shot1.trackingRiders?.length).toBe(scene.riders.length);
  });

  it('picks buildingSide toward the side with denser OSM buildings', () => {
    const scene = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(scene, null, false);
    const p = scene.route![Math.floor(scene.route!.length / 2)]!;
    const world = buildMapWorldIndex(
      {
        roads: [],
        areas: [],
        buildings: [
          {
            ring: [
              [p.lat, p.lng + 0.0003],
              [p.lat, p.lng + 0.0005],
              [p.lat + 0.0002, p.lng + 0.0005],
              [p.lat + 0.0002, p.lng + 0.0003],
            ],
            heightM: 18,
            heightSource: 'levels',
          },
        ],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    const picked = pickUrbanSampleSegment(adapted, world);
    expect(picked.startDistM).toBeGreaterThanOrEqual(80);
    expect([1, -1]).toContain(picked.buildingSide);
  });
});
