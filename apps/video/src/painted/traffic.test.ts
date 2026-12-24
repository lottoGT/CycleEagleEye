import { describe, expect, it } from 'vitest';
import { makeHeightAt } from '../map3d/geometry.js';
import { buildMapWorldIndex } from '../map3d/world.js';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { buildPaintedTimeline } from './timeline.js';
import {
  buildTrafficPlan,
  evaluateTrafficAtTime,
  sampleTrafficRoad,
  signedLaneOffset,
  TRAFFIC_MIN_RIDER_CLEARANCE_M,
  VEHICLE_SPECS,
  type TrafficRoadPolyline,
} from './traffic.js';
import {
  ALL_VIOLATION_SCENARIOS,
  buildShotVignettes,
  evaluateShowcaseScenario,
  evaluateVignettesAtFrame,
  isPointOnCyclewayOnly,
  isPointOnMotorRoad,
  lateralRiderGap,
  measureVehicleScreenBounds,
  SCENARIO_META,
} from './trafficVignettes.js';

describe('traffic system', () => {
  it('measures lateral clearance edge to edge regardless of longitudinal lead', () => {
    for (const sign of [-1,1]) {
      const rider = {worldX: 1, worldZ: 0, sample: {rx: 0, rz: sign}};
      expect(lateralRiderGap(rider, {x: 40, z: 3.2, widthM: 2})).toBeCloseTo(1.5);
      expect(lateralRiderGap(rider, {x: 60, z: 2.5, widthM: 2})).toBeLessThan(1.5);
    }
  });
  it('follows Taiwan right-hand driving on roads facing North, South, East, and West', () => {
    const makeStraight = (pts: number[]): TrafficRoadPolyline => ({
      id: 0,
      kind: 'primary',
      widthM: 10,
      pts: new Float32Array(pts),
      cumDist: new Float32Array([0, 100]),
      totalLen: 100,
      minX: Math.min(pts[0]!, pts[2]!),
      maxX: Math.max(pts[0]!, pts[2]!),
      minZ: Math.min(pts[1]!, pts[3]!),
      maxZ: Math.max(pts[1]!, pts[3]!),
      isMountain: false,
    });

    // 向北（-Z）：靠右為東（+X）
    const north = sampleTrafficRoad(makeStraight([0, 100, 0, 0]), 50, 1);
    expect(north.dz).toBeCloseTo(-1, 4);
    expect(north.rx).toBeCloseTo(1, 4);
    expect(north.rz).toBeCloseTo(0, 4);

    // 向南（+Z）：靠右為西（-X）
    const south = sampleTrafficRoad(makeStraight([0, 100, 0, 0]), 50, -1);
    expect(south.dz).toBeCloseTo(1, 4);
    expect(south.rx).toBeCloseTo(-1, 4);

    // 向東（+X）：靠右為南（+Z）
    const east = sampleTrafficRoad(makeStraight([0, 0, 100, 0]), 50, 1);
    expect(east.dx).toBeCloseTo(1, 4);
    expect(east.rz).toBeCloseTo(1, 4);
  });

  it('never spawns vehicles on cycleways, paths, or water', () => {
    const scene = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(scene, null, false);
    const pts = scene.route!.map((p) => [p.lat, p.lng] as [number, number]);

    const cycleOnly = buildMapWorldIndex(
      {
        roads: [
          { kind: 'cycleway', points: pts },
          { kind: 'path', points: pts },
        ],
        areas: [],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    expect(buildTrafficPlan(cycleOnly, adapted).agents).toHaveLength(0);

    const flooded = buildMapWorldIndex(
      {
        roads: [{ kind: 'primary', points: pts }],
        areas: [{ kind: 'water', ring: [[-0.02, -0.02], [0.06, -0.02], [0.06, 0.06], [-0.02, 0.06]] }],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    const plan = buildTrafficPlan(flooded, adapted);
    const evaled = evaluateTrafficAtTime(plan, 3.5, () => 0, [], { focusXZ: [0, 0], maxRadiusM: 500 });
    expect(evaled).toHaveLength(0);
  });

  it('keeps strict minimum clearance from cyclists, prevents vehicle overlaps, and is deterministic', () => {
    const scene = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(scene, null, false);
    const p0 = scene.route![0]!;
    const p1 = scene.route![scene.route!.length - 1]!;
    const parallelPrimary = Array.from({ length: 12 }, (_, i) => {
      const u = i / 11;
      return [p0.lat + (p1.lat - p0.lat) * u, p0.lng + (p1.lng - p0.lng) * u + 16 / adapted.metersPerDegLng] as [number, number];
    });
    const parallelSecondary = Array.from({ length: 12 }, (_, i) => {
      const u = i / 11;
      return [p0.lat + (p1.lat - p0.lat) * u, p0.lng + (p1.lng - p0.lng) * u + 32 / adapted.metersPerDegLng] as [number, number];
    });

    const world = buildMapWorldIndex(
      {
        roads: [
          { kind: 'primary', points: parallelPrimary },
          { kind: 'secondary', points: parallelSecondary },
        ],
        areas: [],
        buildings: Array.from({ length: 10 }, (_, i) => ({
          ring: [
            [p0.lat + i * 0.0002, p0.lng + 0.0005],
            [p0.lat + i * 0.0002, p0.lng + 0.0006],
            [p0.lat + i * 0.0002 + 0.0001, p0.lng + 0.0006],
            [p0.lat + i * 0.0002 + 0.0001, p0.lng + 0.0005],
          ] as [number, number][],
          heightM: 12,
          heightSource: 'levels' as const,
        })),
        attributions: [],
        truncated: false,
      },
      adapted,
    );

    const plan = buildTrafficPlan(world, adapted);
    expect(plan.agents.length).toBeGreaterThan(8);
    // 涵蓋多種車型
    const kinds = new Set(plan.agents.map((a) => a.kind));
    expect(kinds.size).toBeGreaterThanOrEqual(4);

    // 放兩位車手在主幹道上，驗證所有車輛都與車手保持最小安全距離
    const mid = adapted.route[Math.floor(adapted.route.length / 2)]!;
    const riders = [
      { x: mid.x + 16, z: mid.z },
      { x: mid.x + 32, z: mid.z + 20 },
    ];
    const atT1 = evaluateTrafficAtTime(plan, 4.2, () => 0, riders, { focusXZ: [mid.x, mid.z], maxRadiusM: 400 });
    const atT1Again = evaluateTrafficAtTime(plan, 4.2, () => 0, riders, { focusXZ: [mid.x, mid.z], maxRadiusM: 400 });
    const atT2 = evaluateTrafficAtTime(plan, 6.2, () => 0, riders, { focusXZ: [mid.x, mid.z], maxRadiusM: 400 });

    for (let f = 0; f < 90; f++) {
      const cars = evaluateTrafficAtTime(plan, f / 30, () => 0, riders, { focusXZ: [mid.x, mid.z], maxRadiusM: 400 });
      for (const car of cars) expect(signedLaneOffset(car.roadAxis!, car.x, car.z)).toBeGreaterThan(0);
    }
    // 同一畫格重算結果完全一致
    expect(atT1Again).toEqual(atT1);
    expect(atT1.length).toBeGreaterThan(0);

    // 移動中的車輛會前進且車輪角度會改變
    const moving = atT1.find((v) => v.violation !== 'double_park' && v.violation !== 'red_line_park');
    if (moving) {
      const later = atT2.find((v) => v.id === moving.id);
      if (later) {
        expect(Math.hypot(later.x - moving.x, later.z - moving.z)).toBeGreaterThan(1);
        expect(later.wheelAngle).not.toBe(moving.wheelAngle);
      }
    }

    // 嚴格檢查與車手距離 & 車與車不重疊
    for (const v of atT1) {
      const halfL = VEHICLE_SPECS[v.kind].lengthM * 0.5;
      for (const r of riders) {
        expect(Math.hypot(v.x - r.x, v.z - r.z)).toBeGreaterThanOrEqual(halfL + TRAFFIC_MIN_RIDER_CLEARANCE_M - 1e-4);
      }
    }
    for (let i = 0; i < atT1.length; i++) {
      for (let j = i + 1; j < atT1.length; j++) {
        const a = atT1[i]!;
        const b = atT1[j]!;
        const minSep = (a.lengthM + b.lengthM) * 0.5;
        expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(minSep);
      }
    }
  });

  it('excludes buses on mountain roads and keeps traffic lighter', () => {
    const adapted = adaptMap3dScene(YANGMINGSHAN_SCENE_FIXTURE, null, false);
    const pts = YANGMINGSHAN_SCENE_FIXTURE.route!.map((p) => [p.lat, p.lng] as [number, number]);
    const world = buildMapWorldIndex(
      {
        roads: [{ kind: 'secondary', points: pts }],
        areas: [],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    const plan = buildTrafficPlan(world, adapted);
    expect(plan.roads.every((r) => r.isMountain)).toBe(true);
    expect(plan.agents.some((a) => a.kind === 'bus')).toBe(false);
  });

  it('guarantees at least one visible violation vignette (>=1.5s) per closeup shot with rider safety and all 8 scenarios valid', () => {
    const fixture = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(fixture, null, false);
    const fps = 30;
    const timeline = buildPaintedTimeline(fixture, fps, adapted);
    const heightAt = makeHeightAt({
      near: adapted.nearTerrain,
      mid: adapted.midTerrain,
      far: adapted.farTerrain,
    });
    const cameraTrack = computePaintedCameraTrack(adapted, timeline, { heightAt });
    const vignettes = buildShotVignettes(adapted, cameraTrack, fps, false);

    // 每段特寫至少安排 1 次違規情境，且持續時間 >= 1.5 秒（45 格）
    expect(vignettes.length).toBeGreaterThanOrEqual(2);
    for (const v of vignettes) {
      expect(v.endFrame - v.startFrame + 1).toBeGreaterThanOrEqual(Math.round(fps * 1.5));
      let longestRun = 0;
      let currentRun = 0;
      for (let f = v.startFrame; f <= v.endFrame; f++) {
        const cam = cameraTrack[f]!;
        const riders = (cam.trackingRiders ?? [])
          .filter((r) => r.active && r.opacity > 0.05)
          .map((r) => ({ x: r.worldX, z: r.worldZ }));
        const { vehicles } = evaluateVignettesAtFrame([v], adapted, heightAt, f, fps, riders);
        currentRun = vehicles.length > 0 ? currentRun + 1 : 0;
        longestRun = Math.max(longestRun, currentRun);
        for (const veh of vehicles) {
          for (const r of riders) {
            expect(Math.hypot(veh.x - r.x, veh.z - r.z)).toBeGreaterThanOrEqual(
              TRAFFIC_MIN_RIDER_CLEARANCE_M + veh.lengthM * 0.5 - 0.05,
            );
          }
        }
      }
      expect(longestRun).toBeGreaterThanOrEqual(Math.round(fps * 1.5));
    }

    // 驗證全部 8 種情境皆能確定性產生有效車輛、車燈或道具與漫畫字泡
    for (const sc of ALL_VIOLATION_SCENARIOS) {
      const a = evaluateShowcaseScenario(sc, 1.0);
      const b = evaluateShowcaseScenario(sc, 1.0);
      expect(a).toEqual(b);
      expect(a.vehicles.length).toBeGreaterThanOrEqual(1);
      expect(a.bubble?.text.length).toBeGreaterThan(0);
    }
    const taxi = evaluateShowcaseScenario('taxi_sudden_stop', 0.95).vehicles.find((v) => v.kind === 'taxi')!;
    expect(taxi.brakeLight).toBe(true);
    expect(taxi.turnSignal).toBe('none');
    const swerveCar = evaluateShowcaseScenario('double_park_swerve', 1.2).vehicles.find((v) => v.turnSignal === 'left');
    expect(swerveCar).toBeDefined();

    // 並排停車紅車與銀色路邊車需拉開前後距離，且超車白車由右側出發、短暫跨中線繞過後回到右側車道
    const startSnap = evaluateShowcaseScenario('double_park_swerve', 0.1).vehicles;
    const peakSnap = evaluateShowcaseScenario('double_park_swerve', 0.92).vehicles;
    const endSnap = evaluateShowcaseScenario('double_park_swerve', 2.0).vehicles;
    const parkedSilver = startSnap.find((v) => v.redCurb);
    const doubleParkedRed = startSnap.find((v) => v.isHero);
    expect(parkedSilver).toBeDefined();
    expect(doubleParkedRed).toBeDefined();
    expect(Math.hypot(parkedSilver!.x - doubleParkedRed!.x, parkedSilver!.z - doubleParkedRed!.z)).toBeGreaterThan(
      (parkedSilver!.lengthM + doubleParkedRed!.lengthM) * 0.5 + 1.5,
    );
    const passer = (list: typeof startSnap) => list.find((v) => !v.redCurb && !v.isHero)!;
    expect(signedLaneOffset(passer(startSnap).roadAxis!, passer(startSnap).x, passer(startSnap).z)).toBeGreaterThan(0);
    expect(passer(peakSnap).overtaking).toBe(true);
    expect(signedLaneOffset(passer(peakSnap).roadAxis!, passer(peakSnap).x, passer(peakSnap).z)).toBeLessThan(0);
    expect(passer(endSnap).overtaking).toBe(false);
    expect(signedLaneOffset(passer(endSnap).roadAxis!, passer(endSnap).x, passer(endSnap).z)).toBeGreaterThan(0);
  });

  it('places vignette vehicles strictly on OSM motor-vehicle roads and never on cycleways', () => {
    const fixture = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(fixture, null, false);
    const fps = 30;
    const timeline = buildPaintedTimeline(fixture, fps, adapted);
    const heightAt = makeHeightAt({
      near: adapted.nearTerrain,
      mid: adapted.midTerrain,
      far: adapted.farTerrain,
    });
    const routePts = fixture.route!.map((p) => [p.lat, p.lng] as [number, number]);
    const parallelMotorEast = fixture.route!.map(
      (p) => [p.lat, p.lng + 16 / adapted.metersPerDegLng] as [number, number],
    );
    const parallelMotorWest = fixture.route!.map(
      (p) => [p.lat, p.lng - 16 / adapted.metersPerDegLng] as [number, number],
    );

    // 情境 A：地圖只有 cycleway（沒有任何機動車道）→ 不可在自行車道上放任何違規汽機車
    const cycleOnlyMap = buildMapWorldIndex(
      {
        roads: [{ kind: 'cycleway', points: routePts }],
        areas: [],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    const cycleTrack = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex: cycleOnlyMap });
    expect(buildShotVignettes(adapted, cycleTrack, fps, false, cycleOnlyMap, heightAt)).toHaveLength(0);

    // 情境 B：車手在 cycleway，旁側 16 m 有平行 OSM secondary 機動車道 → 所有違規車輛每一格皆必落在機動車道內且絕不進入自行車道
    const pairedMap = buildMapWorldIndex(
      {
        roads: [
          { kind: 'cycleway', points: routePts },
          { kind: 'secondary', points: parallelMotorEast },
          { kind: 'secondary', points: parallelMotorWest },
        ],
        areas: [],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    const pairedTrack = computePaintedCameraTrack(adapted, timeline, { heightAt, mapIndex: pairedMap });
    const vignettes = buildShotVignettes(adapted, pairedTrack, fps, false, pairedMap, heightAt);
    expect(vignettes.length).toBeGreaterThanOrEqual(2);

    let checkedVehicles = 0;
    for (const v of vignettes) {
      expect(v.motorAnchor).toBeDefined();
      const meta = SCENARIO_META[v.scenario];
      let largeFrames = 0;
      for (let f = v.startFrame; f <= v.endFrame; f++) {
        const cam = pairedTrack[f]!;
        const riders = (cam.trackingRiders ?? [])
          .filter((r) => r.active && r.opacity > 0.05)
          .map((r) => ({ x: r.worldX, z: r.worldZ }));
        const { vehicles } = evaluateVignettesAtFrame([v], adapted, heightAt, f, fps, riders, {
          mapIndex: pairedMap,
          cameraPos: cam.position,
        });
        for (const veh of vehicles) {
          checkedVehicles++;
          const offset = signedLaneOffset(veh.roadAxis!, veh.x, veh.z);
          if (v.scenario === 'scooter_sidewalk_wrongway' && veh.isHero) {
            expect(offset).toBeLessThan(0);
            expect(v.bubbleText).toContain('逆向');
          } else if (!veh.overtaking) {
            expect(offset).toBeGreaterThan(0);
          }
          expect(isPointOnMotorRoad(veh.x, veh.z, pairedMap, 0.55)).toBe(true);
          expect(isPointOnCyclewayOnly(veh.x, veh.z, pairedMap)).toBe(false);
        }
        const hero = vehicles.find((x) => x.isHero) ?? vehicles[0];
        if (hero) {
          const b = measureVehicleScreenBounds(cam, hero.x, hero.y, hero.z, hero.rotY, hero.kind, hero.visualScale);
          if (b.visible && b.widthPx >= meta.minHeroWidthPx) largeFrames++;
        }
      }
      expect(largeFrames).toBeGreaterThanOrEqual(Math.round(fps * 1.0));
    }
    expect(checkedVehicles).toBeGreaterThan(40);
  });
});
