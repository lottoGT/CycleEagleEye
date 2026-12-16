import { describe, expect, it } from 'vitest';
import fixtureData from './fixtures/yangmingshan.json' with { type: 'json' };
import {
  ANOMALY_BEHIND_MAIN_GROUP_M,
  ANOMALY_SUSTAINED_DURATION_S,
  ANOMALY_SUSTAINED_SPEED_KMH,
  ANOMALY_UPHILL_SPEED_KMH,
  CAMERA_MAX_YAW_RATE_RAD_PER_SEC,
  computeDirectorCameraTrack,
  computeRouteLookaheadDirection,
  GROUP_CLUSTER_GAP_M,
  groupRidersByDistance,
  isRiderAnomalous,
  wrapAngleRad,
} from './cameraDirector.js';
import { computeCameraPose } from './cameraMath.js';
import { computePedalPose, DEFAULT_BIKE_RIG, solveTwoBoneIK } from './pedalIk.js';
import { createRng, fbm2D } from './prng.js';
import {
  computeRiderPoses,
  computeRouteMetrics,
  FULL_PROTOTYPE_FRAMES,
  leadDistanceForFrame,
  sampleRouteAtDistance,
  sampleTerrainHeight,
} from './routeMath.js';
import type { ToonFixture } from './types.js';
import {
  computeCloudPositions,
  computeRainDrops,
  computeSunState,
  computeWindLeaves,
  getWeatherPalette,
} from './weatherMath.js';

const fixture = fixtureData as ToonFixture;

describe('toon prng & noise', () => {
  it('produces identical deterministic sequences for the same seed', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 20; i++) {
      expect(a()).toBe(b());
    }
    expect(fbm2D(12.3, -45.6, 3, 99)).toBe(fbm2D(12.3, -45.6, 3, 99));
  });
});

describe('routeMath: distance, elevation gain, Catmull-Rom smoothing & 5-rider simulation', () => {
  it('accumulates horizontal distance and positive elevation gain accurately', () => {
    const metrics = computeRouteMetrics([
      { x: 0, y: 100, z: 0 },
      { x: 30, y: 105, z: 40 },
      { x: 30, y: 102, z: 90 },
      { x: 30, y: 112, z: 140 },
    ]);
    expect(metrics.totalDistM).toBeCloseTo(150, 5);
    expect(metrics.totalGainM).toBeCloseTo(15, 5);
    expect(metrics.cumulativeDistM).toEqual([0, 50, 100, 150]);
    expect(metrics.cumulativeGainM).toEqual([0, 5, 5, 15]);
  });

  it('samples Yangmingshan fixture smoothly with Catmull-Rom curves and bounded grade', () => {
    const s0 = sampleRouteAtDistance(fixture.route, 520);
    const s1 = sampleRouteAtDistance(fixture.route, 850);
    const s2 = sampleRouteAtDistance(fixture.route, 1200);
    expect(s1.totalDistM).toBeGreaterThan(s0.totalDistM);
    expect(s2.totalDistM).toBeGreaterThan(s1.totalDistM);
    expect(s2.totalGainM).toBeGreaterThan(s0.totalGainM);
    expect(Math.hypot(s1.tx, s1.ty, s1.tz)).toBeCloseTo(1, 5);
    expect(Math.hypot(s1.rx, s1.rz)).toBeCloseTo(1, 5);
    // Smoothed grade should stay realistic (no spiky 23% artifacts)
    for (let d = 520; d <= 1240; d += 30) {
      const s = sampleRouteAtDistance(fixture.route, d);
      expect(s.gradePct).toBeGreaterThan(-6);
      expect(s.gradePct).toBeLessThan(18);
    }
  });

  it('simulates 5 riders: 3 peloton, 1 normal chaser, 1 suspect switching to 70 km/h car', () => {
    const r0 = computeRiderPoses(0, fixture.route);
    const rMid = computeRiderPoses(180, fixture.route);
    expect(r0).toHaveLength(5);
    // 3 peloton riders clustered within 30 m
    expect(r0[0]!.rawSegmentDistM - r0[2]!.rawSegmentDistM).toBeLessThan(35);
    // 4th rider slightly behind (~88 m) and normal speed
    expect(r0[0]!.rawSegmentDistM - r0[3]!.rawSegmentDistM).toBeGreaterThan(60);
    expect(r0[0]!.rawSegmentDistM - r0[3]!.rawSegmentDistM).toBeLessThan(150);
    expect(r0[3]!.speedKmh).toBeLessThan(25);
    // 5th rider starts > 2 km behind at normal slow speed, then jumps to 70 km/h
    expect(r0[0]!.routeTotalDistM - r0[4]!.routeTotalDistM).toBeGreaterThan(ANOMALY_BEHIND_MAIN_GROUP_M);
    expect(r0[4]!.speedKmh).toBeLessThan(20);
    expect(rMid[4]!.speedKmh).toBe(70);
    // Pure determinism
    expect(computeRiderPoses(95, fixture.route)).toEqual(computeRiderPoses(95, fixture.route));
  });

  it('keeps 4-second weather clip frame progress identical to first 4 seconds of 12-second clip', () => {
    const routeLen = fixture.route[fixture.route.length - 1]!.segmentDistM;
    expect(leadDistanceForFrame(60, routeLen)).toBe(leadDistanceForFrame(60, routeLen, FULL_PROTOTYPE_FRAMES));
  });
});

describe('cameraDirector: grouping, isRiderAnomalous & steady yaw-rate-limited camera', () => {
  it('groups riders within 40 m into peloton clusters and identifies the main group', () => {
    const groups = groupRidersByDistance(
      [
        { id: 'r1', distanceM: 1000, worldX: 0, worldY: 0, worldZ: 0 },
        { id: 'r2', distanceM: 984, worldX: -2, worldY: 0, worldZ: 16 },
        { id: 'r3', distanceM: 966, worldX: 2, worldY: 0, worldZ: 34 },
        { id: 'r4', distanceM: 880, worldX: 0, worldY: 0, worldZ: 120 },
        { id: 'r5', distanceM: 855, worldX: 1, worldY: 0, worldZ: 145 },
      ],
      GROUP_CLUSTER_GAP_M,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]!.riders.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(groups[0]!.isMainGroup).toBe(true);
    expect(groups[0]!.spanM).toBe(34);
    expect(groups[1]!.riders.map((r) => r.id)).toEqual(['r4', 'r5']);
    expect(groups[1]!.isMainGroup).toBe(false);
  });

  it('isRiderAnomalous: normal lagging rider is NOT anomalous', () => {
    const normalLagHistory = [
      { timeSec: 0, behindMainGroupM: 2600, speedKmh: 16, gradePct: 6 },
      { timeSec: 30, behindMainGroupM: 2800, speedKmh: 18, gradePct: 5 },
      { timeSec: 90, behindMainGroupM: 3100, speedKmh: 24, gradePct: 0.5 },
      { timeSec: 150, behindMainGroupM: 3200, speedKmh: 52, gradePct: -4.0 }, // downhill < 60 km/h
    ];
    expect(isRiderAnomalous(normalLagHistory, 150).anomalous).toBe(false);
  });

  it('isRiderAnomalous: flags uphill overspeed while far behind and stays excluded permanently after anomaly start', () => {
    const carHistory = [
      { timeSec: 0, behindMainGroupM: 2200, speedKmh: 12, gradePct: 6.0 },
      { timeSec: 20, behindMainGroupM: 2300, speedKmh: 13, gradePct: 6.0 },
      { timeSec: 40, behindMainGroupM: 2350, speedKmh: 70, gradePct: 6.0 }, // anomaly starts here!
      { timeSec: 100, behindMainGroupM: 800, speedKmh: 70, gradePct: 5.0 },
      { timeSec: 140, behindMainGroupM: 50, speedKmh: 18, gradePct: 5.0 }, // slowed down & caught up
    ];
    // Before anomaly: eligible
    expect(isRiderAnomalous(carHistory, 20)).toEqual({
      anomalous: false,
      anomalousSinceSec: null,
      reason: null,
    });
    // At anomaly start: flagged
    const atStart = isRiderAnomalous(carHistory, 40);
    expect(atStart.anomalous).toBe(true);
    expect(atStart.anomalousSinceSec).toBe(40);
    expect(atStart.reason).toBe('uphill-overspeed');
    // Later even after slowing down and catching up: still excluded from t=40 onward
    const later = isRiderAnomalous(carHistory, 140);
    expect(later.anomalous).toBe(true);
    expect(later.anomalousSinceSec).toBe(40);
  });

  it('isRiderAnomalous: flags sustained > 60 km/h for >= 60 s on flat/downhill when far behind, ignores brief bursts', () => {
    const flatCarHistory = [
      { timeSec: 0, behindMainGroupM: 2500, speedKmh: 65, gradePct: 0.0 },
      { timeSec: 30, behindMainGroupM: 2400, speedKmh: 68, gradePct: 0.0 },
      { timeSec: 59, behindMainGroupM: 2200, speedKmh: 70, gradePct: 0.0 },
      { timeSec: 60, behindMainGroupM: 2150, speedKmh: 70, gradePct: 0.0 },
    ];
    expect(ANOMALY_SUSTAINED_DURATION_S).toBe(60);
    expect(ANOMALY_SUSTAINED_SPEED_KMH).toBe(60);
    expect(ANOMALY_UPHILL_SPEED_KMH).toBe(35);
    // 59s is just under the 1-minute sustained threshold on flat road
    expect(isRiderAnomalous(flatCarHistory, 59).anomalous).toBe(false);
    // At 60s it triggers sustained-overspeed
    const at60 = isRiderAnomalous(flatCarHistory, 60);
    expect(at60.anomalous).toBe(true);
    expect(at60.anomalousSinceSec).toBe(60);
    expect(at60.reason).toBe('sustained-overspeed');
  });

  it('enforces max yaw rate per second, stays above terrain, follows main 3-rider group and excludes suspect', () => {
    const track = computeDirectorCameraTrack(FULL_PROTOTYPE_FRAMES, fixture.route, fixture.terrain, 30, 12);
    expect(track).toHaveLength(FULL_PROTOTYPE_FRAMES);

    const maxAllowedStepRad = CAMERA_MAX_YAW_RATE_RAD_PER_SEC / 30 + 1e-6;
    let maxObservedYawRateRad = 0;

    for (let f = 0; f < track.length; f++) {
      const curr = track[f]!;
      // Main 3-rider peloton stays active throughout
      expect(curr.activeGroupIds).toEqual(['lead', 'peloton-2', 'peloton-3']);

      // Before t=2.5s (frame 75), suspect has not switched to car yet
      if (f < 75) {
        expect(curr.excludedRiderIds).toEqual([]);
      }
      // After t=2.6s (frame 78), suspect is permanently excluded
      if (f >= 78) {
        expect(curr.excludedRiderIds).toContain('suspect');
        expect(curr.activeGroupIds).not.toContain('suspect');
      }

      // Terrain clearance
      const groundY = sampleTerrainHeight(fixture.terrain, curr.position[0], curr.position[2]);
      expect(curr.position[1]).toBeGreaterThanOrEqual(groundY + 3.19);

      if (f > 0) {
        const prev = track[f - 1]!;
        const dYaw = Math.abs(wrapAngleRad(curr.yaw - prev.yaw));
        expect(dYaw).toBeLessThanOrEqual(maxAllowedStepRad);
        const yawRate = dYaw * 30;
        if (yawRate > maxObservedYawRateRad) maxObservedYawRateRad = yawRate;

        // Smooth camera position continuity
        const stepDist = Math.hypot(
          curr.position[0] - prev.position[0],
          curr.position[1] - prev.position[1],
          curr.position[2] - prev.position[2],
        );
        expect(stepDist).toBeLessThan(6.5);
      }
    }

    // Verify the route actually curves enough to exercise the camera steering
    expect(maxObservedYawRateRad).toBeGreaterThan(0.05);
    expect(maxObservedYawRateRad).toBeLessThanOrEqual(CAMERA_MAX_YAW_RATE_RAD_PER_SEC + 1e-4);

    // Verify lookahead curvature detects the bend around dist=820m vs straighter stretch at dist=120m
    const straightInfo = computeRouteLookaheadDirection(fixture.route, 120);
    const curveInfo = computeRouteLookaheadDirection(fixture.route, 820);
    expect(curveInfo.curvature).toBeGreaterThan(straightInfo.curvature);

    // Pure function check
    expect(computeCameraPose(120, fixture.route, fixture.terrain)).toEqual(track[120]);
  });

  it('frames the entire 3-rider main group inside the 9:16 portrait frustum through curves', () => {
    const track = computeDirectorCameraTrack(FULL_PROTOTYPE_FRAMES, fixture.route, fixture.terrain, 30, 12);

    const projectPoint = (
      pose: (typeof track)[number],
      px: number,
      py: number,
      pz: number,
    ): { ndcX: number; ndcY: number; depth: number } => {
      const [cx, cy, cz] = pose.position;
      const [tx, ty, tz] = pose.target;
      const fLen = Math.hypot(tx - cx, ty - cy, tz - cz) || 1;
      const fx = (tx - cx) / fLen;
      const fy = (ty - cy) / fLen;
      const fz = (tz - cz) / fLen;
      const rLen = Math.hypot(-fz, fx) || 1;
      const rx = -fz / rLen;
      const rz = fx / rLen;
      const ux = -rz * fy;
      const uy = rz * fx - rx * fz;
      const uz = rx * fy;

      const dx = px - cx;
      const dy = py - cy;
      const dz = pz - cz;
      const depth = dx * fx + dy * fy + dz * fz;
      const vx = dx * rx + dz * rz;
      const vy = dx * ux + dy * uy + dz * uz;
      const tanHalfY = Math.tan(((pose.fov * Math.PI) / 180) / 2);
      const aspect = 1080 / 1920;
      return {
        ndcX: vx / (depth * tanHalfY * aspect),
        ndcY: vy / (depth * tanHalfY),
        depth,
      };
    };

    for (let f = 0; f < FULL_PROTOTYPE_FRAMES; f += 15) {
      const pose = track[f]!;
      const riders = computeRiderPoses(f, fixture.route).slice(0, 3);
      for (const r of riders) {
        const p = projectPoint(pose, r.worldX, r.worldY + 2.0, r.worldZ);
        expect(p.depth).toBeGreaterThan(6);
        expect(Math.abs(p.ndcX)).toBeLessThan(0.92);
        expect(Math.abs(p.ndcY)).toBeLessThan(0.92);
      }
    }
  });
});

describe('pedalIk: two-bone IK and deterministic pedaling cycle', () => {
  it('preserves exact thigh and shin bone lengths and bends knee forward', () => {
    const { hip, thighLen, shinLen } = DEFAULT_BIKE_RIG;
    const foot = { x: 0.08, y: 0.32 };
    const ik = solveTwoBoneIK(hip, foot, thighLen, shinLen, 1);

    const dThigh = Math.hypot(ik.knee.x - hip.x, ik.knee.y - hip.y);
    const dShin = Math.hypot(foot.x - ik.knee.x, foot.y - ik.knee.y);
    expect(dThigh).toBeCloseTo(thighLen, 4);
    expect(dShin).toBeCloseTo(shinLen, 4);
    expect(ik.knee.x).toBeGreaterThan((hip.x + foot.x) / 2);
  });

  it('is a pure periodic function of frame with opposing left/right pedals', () => {
    const p0 = computePedalPose(0, 30, 60, 0);
    const p30 = computePedalPose(30, 30, 60, 0);
    expect(p0.rightLeg.pedal.x).toBeCloseTo(p30.rightLeg.pedal.x, 5);
    expect(p0.rightLeg.pedal.y).toBeCloseTo(p30.rightLeg.pedal.y, 5);
    expect(p0.rightLeg.knee.x).toBeCloseTo(p30.rightLeg.knee.x, 5);

    const midX = (p0.leftLeg.pedal.x + p0.rightLeg.pedal.x) / 2;
    const midY = (p0.leftLeg.pedal.y + p0.rightLeg.pedal.y) / 2;
    expect(midX).toBeCloseTo(DEFAULT_BIKE_RIG.bb.x, 5);
    expect(midY).toBeCloseTo(DEFAULT_BIKE_RIG.bb.y, 5);

    expect(computePedalPose(42, 30, 78, 0.5)).toEqual(computePedalPose(42, 30, 78, 0.5));
  });
});

describe('weatherMath: deterministic particles and weather presets', () => {
  it('computes pure deterministic rain drops that move downward and slant left with frame', () => {
    const a = computeRainDrops(10, 40, 1080, 1920);
    const b = computeRainDrops(10, 40, 1080, 1920);
    const next = computeRainDrops(11, 40, 1080, 1920);
    expect(a).toEqual(b);
    expect(a).toHaveLength(40);
    for (const d of a) {
      expect(d.y2).toBeGreaterThan(d.y1);
      expect(d.x2).toBeLessThan(d.x1);
    }
    expect(next[0]!.y1).not.toBe(a[0]!.y1);
  });

  it('computes pure deterministic wind leaves that drift and rotate with frame', () => {
    const l0 = computeWindLeaves(0, 20, 1080, 1920);
    const l0Again = computeWindLeaves(0, 20, 1080, 1920);
    const l15 = computeWindLeaves(15, 20, 1080, 1920);
    expect(l0).toEqual(l0Again);
    expect(l0).toHaveLength(20);
    expect(l15[0]!.rotationDeg).not.toBe(l0[0]!.rotationDeg);
    expect(l15[0]!.x).not.toBe(l0[0]!.x);
  });

  it('moves clouds faster in windy weather and darkens terrain in cloudy/rain', () => {
    const sunC0 = computeCloudPositions(0, 'sunny');
    const sunC30 = computeCloudPositions(30, 'sunny');
    const windC0 = computeCloudPositions(0, 'windy');
    const windC30 = computeCloudPositions(30, 'windy');

    const deltaSun = (sunC30[0]!.x - sunC0[0]!.x + 4800) % 4800;
    const deltaWind = (windC30[0]!.x - windC0[0]!.x + 4800) % 4800;
    expect(deltaWind).toBeGreaterThan(deltaSun * 3);

    expect(getWeatherPalette('rain').roadDarken).toBeLessThan(getWeatherPalette('sunny').roadDarken);
    expect(getWeatherPalette('cloudy').sunLightIntensity).toBeLessThan(getWeatherPalette('sunny').sunLightIntensity);
    expect(getWeatherPalette('windy').windStrength).toBeGreaterThan(getWeatherPalette('sunny').windStrength * 2);
    expect(getWeatherPalette('cloudy').sunVisible).toBe(0);
    expect(getWeatherPalette('sunny').sunVisible).toBe(1);
    expect(computeSunState(10)).toEqual(computeSunState(10));
    expect(computeSunState(20).rotationDeg).toBeGreaterThan(computeSunState(10).rotationDeg);

    // Distant terrain covers ±15-20 km around the route for atmospheric mountain horizons
    expect(fixture.distantTerrain).toBeDefined();
    expect(fixture.distantTerrain!.maxX - fixture.distantTerrain!.minX).toBeGreaterThanOrEqual(30_000);
    expect(fixture.distantTerrain!.maxZ - fixture.distantTerrain!.minZ).toBeGreaterThanOrEqual(30_000);
  });
});
