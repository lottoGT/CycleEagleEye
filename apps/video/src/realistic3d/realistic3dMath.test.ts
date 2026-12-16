import { describe, expect, it } from 'vitest';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptRecapScene } from '../painted/sceneAdapter.js';
import { sampleTerrainHeight } from '../toon/routeMath.js';
import { createProceduralPbrSet, createProceduralWaterNormals } from './assets.js';
import {
  computeRealisticCameraFrame,
  computeRealisticCameraTrack,
  evaluateRealisticRidersAtFrame,
} from './cameraPath.js';
import { REALISTIC_TOTAL_FRAMES, RECAP_VIDEO_FPS } from './constants.js';
import { evaluateTimeOfDay, sphericalDir } from './timeOfDay.js';

describe('realistic3d timeOfDay', () => {
  it('transitions smoothly from dusk to night with monotonically rising stars and dimming sun', () => {
    const start = evaluateTimeOfDay(0, REALISTIC_TOTAL_FRAMES);
    const mid = evaluateTimeOfDay(Math.floor(REALISTIC_TOTAL_FRAMES / 2), REALISTIC_TOTAL_FRAMES);
    const end = evaluateTimeOfDay(REALISTIC_TOTAL_FRAMES - 1, REALISTIC_TOTAL_FRAMES);

    expect(start.progress).toBe(0);
    expect(end.progress).toBe(1);
    expect(start.sunElevationDeg).toBeGreaterThan(1.5);
    expect(end.sunElevationDeg).toBeLessThan(-5);
    expect(start.sunLightIntensity).toBeGreaterThan(mid.sunLightIntensity);
    expect(mid.sunLightIntensity).toBeGreaterThan(end.sunLightIntensity);

    expect(start.starVisibility).toBe(0);
    expect(mid.starVisibility).toBeGreaterThan(0.1);
    expect(end.starVisibility).toBe(1);

    expect(end.headlightIntensity).toBeGreaterThan(start.headlightIntensity);
    expect(end.taillightIntensity).toBeGreaterThan(start.taillightIntensity);
    expect(end.lighthouseBeamOpacity).toBeGreaterThan(start.lighthouseBeamOpacity);
  });

  it('produces unit vectors for sphericalDir', () => {
    const [x, y, z] = sphericalDir(22, -94);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
  });
});

describe('realistic3d cameraPath and riders', () => {
  const adapted = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);

  it('is strictly deterministic for any given frame', () => {
    const a = computeRealisticCameraFrame(adapted, 123, REALISTIC_TOTAL_FRAMES);
    const b = computeRealisticCameraFrame(adapted, 123, REALISTIC_TOTAL_FRAMES);
    expect(a).toEqual(b);

    const ra = evaluateRealisticRidersAtFrame(adapted, 123, REALISTIC_TOTAL_FRAMES);
    const rb = evaluateRealisticRidersAtFrame(adapted, 123, REALISTIC_TOTAL_FRAMES);
    expect(ra.length).toBe(5);
    expect(ra.map((r) => [r.worldX, r.worldY, r.worldZ])).toEqual(
      rb.map((r) => [r.worldX, r.worldY, r.worldZ]),
    );
  });

  it('descends from high altitude, stays above terrain, and keeps yaw rotation smooth (< 15 deg/s)', () => {
    const track = computeRealisticCameraTrack(adapted, REALISTIC_TOTAL_FRAMES);
    expect(track.length).toBe(REALISTIC_TOTAL_FRAMES);

    const first = track[0]!;
    const mid = track[Math.floor(REALISTIC_TOTAL_FRAMES * 0.55)]!;
    expect(first.position[1]).toBeGreaterThan(mid.position[1] + 60);

    let maxYawRateDegPerSec = 0;
    for (let i = 0; i < track.length; i++) {
      const f = track[i]!;
      const groundY = sampleTerrainHeight(adapted.nearTerrain, f.position[0], f.position[2]);
      expect(f.position[1]).toBeGreaterThanOrEqual(groundY + 15.5);

      if (i > 0) {
        const prev = track[i - 1]!;
        let dyaw = f.viewYawRad - prev.viewYawRad;
        while (dyaw > Math.PI) dyaw -= Math.PI * 2;
        while (dyaw < -Math.PI) dyaw += Math.PI * 2;
        const rateDeg = Math.abs(dyaw) * (180 / Math.PI) * RECAP_VIDEO_FPS;
        if (rateDeg > maxYawRateDegPerSec) maxYawRateDegPerSec = rateDeg;
      }
    }
    expect(maxYawRateDegPerSec).toBeLessThan(15);
  });
});

describe('realistic3d procedural fallback textures', () => {
  it('generates valid procedural PBR sets and water normal maps without external files', () => {
    const grass = createProceduralPbrSet('grass', 32);
    const rock = createProceduralPbrSet('rock', 32);
    const asphalt = createProceduralPbrSet('asphalt', 32);
    const water = createProceduralWaterNormals(32);

    expect(grass.isProcedural).toBe(true);
    expect(rock.isProcedural).toBe(true);
    expect(asphalt.isProcedural).toBe(true);
    expect((grass.map.image as { width: number }).width).toBe(32);
    expect(water.image.width).toBe(32);

    grass.map.dispose();
    grass.normalMap.dispose();
    grass.roughnessMap.dispose();
    rock.map.dispose();
    rock.normalMap.dispose();
    rock.roughnessMap.dispose();
    asphalt.map.dispose();
    asphalt.normalMap.dispose();
    asphalt.roughnessMap.dispose();
    water.dispose();
  });
});
