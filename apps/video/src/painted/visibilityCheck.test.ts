import { describe, expect, it } from 'vitest';
import { makeHeightAt } from '../map3d/geometry.js';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { buildMapWorldIndex } from '../map3d/world.js';
import { README_SHOWCASE_SCENE_FIXTURE } from './fixtures/readmeShowcaseScene.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import { planLowpolyStreetProps } from './lowpolyProps.js';
import { buildMountainRoadPlan } from './mountainRoad.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { buildRoadsidePlan } from './roadsideAssets.js';
import { buildPaintedTimeline } from './timeline.js';
import { vergePlan } from './verge.js';
import { buildSightlineIndex, evaluateSceneVisibility } from './visibilityCheck.js';

describe('visibilityCheck', () => {
  it('keeps rider visibility >= 85% across all closeup and group frames on showcase and mountain fixtures', () => {
    for (const fixture of [README_SHOWCASE_SCENE_FIXTURE, YANGMINGSHAN_SCENE_FIXTURE]) {
      const adapted = adaptMap3dScene(fixture, null, false);
      const fps = 30;
      const timeline = buildPaintedTimeline(fixture, fps, adapted);
      const heightAt = makeHeightAt({
        near: adapted.nearTerrain,
        mid: adapted.midTerrain,
        far: adapted.farTerrain,
      });
      const mapIndex = buildMapWorldIndex(
        { buildings: [], areas: [], roads: [], truncated: false, attributions: [] },
        adapted,
      );
      const cameraTrack = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex });
      const roadside = buildRoadsidePlan(adapted, false);
      const sightline = buildSightlineIndex(adapted, timeline, cameraTrack, fps);
      const mountainRoad = buildMountainRoadPlan(adapted, mapIndex, roadside.heights.carvedAt, sightline.inShot, sightline);
      const verge = vergePlan(mapIndex, adapted, roadside, cameraTrack, sightline);
      const streetProps = planLowpolyStreetProps(
        mapIndex,
        adapted,
        roadside,
        cameraTrack,
        verge,
        mountainRoad.weightAtDist,
        sightline,
      );

      const report = evaluateSceneVisibility({
        adapted,
        timeline,
        cameraTrack,
        fps,
        mapIndex,
        roadside,
        sightline,
        mountainRoad,
        vergeItems: verge.items,
        vergeClearForTree: verge.clearForTree,
        streetProps,
      });

      expect(report.totalEvaluated).toBeGreaterThan(100);
      expect(report.minVisibleRatio).toBeGreaterThanOrEqual(0.85);
      expect(report.below85Count).toBe(0);
    }
  });
});
