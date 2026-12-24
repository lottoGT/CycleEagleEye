import { describe, expect, it } from 'vitest';
import { buildMapWorldIndex } from '../map3d/world.js';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { buildRoadsidePlan } from './roadsideAssets.js';
import { buildPaintedTimeline } from './timeline.js';
import { vergePlan } from './verge.js';
import {
  createBenchGeo,
  createCompactCarGeo,
  createParkedBikesGeo,
  createPlanterShrubGeo,
  createTaxiGeo,
  planLowpolyStreetProps,
} from './lowpolyProps.js';

describe('lowpolyProps', () => {
  it('builds valid non-empty lowpoly geometries with vertex colors and normals', () => {
    const geos = [
      createPlanterShrubGeo(),
      createBenchGeo(),
      createParkedBikesGeo(),
      createTaxiGeo(),
      createCompactCarGeo(),
    ];
    for (const g of geos) {
      const count = g.getAttribute('position').count;
      expect(count).toBeGreaterThan(0);
      expect(g.getAttribute('normal').count).toBe(count);
      expect(g.getAttribute('color').count).toBe(count);
      g.dispose();
    }
  });

  it('places sidewalk props clear of route/water and vehicles only on adjacent vehicle streets', () => {
    const scene = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(scene, null, false);
    const cameras = computePaintedCameraTrack(adapted, buildPaintedTimeline(scene, 30, adapted));
    const roadside = buildRoadsidePlan(adapted, true);
    const routePts = scene.route!.map((p) => [p.lat, p.lng] as [number, number]);
    // 平行於主路線約 22 m 外加一條一般市區道路供計程車行駛
    const parallelStreet = scene.route!.map(
      (p) => [p.lat, p.lng + 22 / adapted.metersPerDegLng] as [number, number],
    );
    const world = buildMapWorldIndex(
      {
        roads: [
          { kind: 'cycleway', points: routePts },
          { kind: 'residential', points: parallelStreet },
        ],
        areas: [],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    const verge = vergePlan(world, adapted, roadside, cameras);
    const propsMap = planLowpolyStreetProps(world, adapted, roadside, cameras, verge);
    const all = [...propsMap.values()].flat();

    expect(all.length).toBeGreaterThan(0);
    // 確定性：重算結果完全一致
    expect(planLowpolyStreetProps(world, adapted, roadside, cameras, verge)).toEqual(propsMap);

    const sidewalk = all.filter((p) => p.kind === 'planter' || p.kind === 'bench' || p.kind === 'bike_rack');
    expect(sidewalk.length).toBeGreaterThan(0);

    for (const item of sidewalk) {
      expect(roadside.heights.distToRouteSq(item.x, item.z)).toBeGreaterThanOrEqual(6.8 ** 2);
      expect(verge.inShot(item.x, item.z)).toBe(false);
    }
  });

  it('places zero props when there is no OSM map data or when covered by water', () => {
    const scene = buildReadmeShowcaseSceneFixture();
    const adapted = adaptMap3dScene(scene, null, false);
    const cameras = computePaintedCameraTrack(adapted, buildPaintedTimeline(scene, 30, adapted));
    const roadside = buildRoadsidePlan(adapted, false);
    const emptyWorld = buildMapWorldIndex(
      { roads: [], areas: [], buildings: [], attributions: [], truncated: false },
      adapted,
    );
    expect(planLowpolyStreetProps(emptyWorld, adapted, roadside, cameras, null).size).toBe(0);

    const routePts = scene.route!.map((p) => [p.lat, p.lng] as [number, number]);
    const flooded = buildMapWorldIndex(
      {
        roads: [{ kind: 'residential', points: routePts }],
        areas: [{ kind: 'water', ring: [[-0.02, -0.02], [0.05, -0.02], [0.05, 0.05], [-0.02, 0.05]] }],
        buildings: [],
        attributions: [],
        truncated: false,
      },
      adapted,
    );
    expect(planLowpolyStreetProps(flooded, adapted, roadside, cameras, null).size).toBe(0);
  });
});
