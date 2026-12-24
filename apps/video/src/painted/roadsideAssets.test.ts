import { buildSyntheticLongRouteSceneFixture } from './fixtures/syntheticLongRouteScene.js';
import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';
import {
  catPose, civetPose, dogPose, macaquePose, mynaFlockPose, pigeonFlockPose, squirrelPose,
} from './assets/animals/behaviors.js';
import type { RecapSceneFeature, RecapZoneKind } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { adaptRecapScene } from './sceneAdapter.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import { animalDimensions, animalModelScale, animalOrigin, buildRoadsidePlan, indexBuildingConflicts, placeAnimals, placeBuildings } from './roadsideAssets.js';
import { makeCarvedHeightAt } from './terrainMesh.js';

const scene = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
const heights = makeCarvedHeightAt(() => 0, scene.route);
const store = scene.features.find(f => f.kind === 'convenience_store')!;
const place = (features: RecapSceneFeature[]) => placeBuildings({ ...scene, features }, heights);

describe('沿線建築', () => {
  it('以座標為種子，左右側的正面都朝向路線', () => {
    const features = [store, { ...store, kind: 'house' as const, sideM: 14, heightM: 12 }];
    const plan = place(features);
    expect(plan).toEqual(place(features));
    expect(plan.map(b => b.id)).toEqual(['convenience-store', 'apartment-building']);
    for (const { building: a, yaw } of plan) {
      const other = plan.find(b => b.building !== a)!.building;
      expect((other.cx - a.cx) * Math.sin(yaw) + (other.cz - a.cz) * Math.cos(yaw)).toBeGreaterThan(27);
    }
  });

  it('同一批低樓層住宅，市區三種透天皆有，平地與山區以農舍為主', () => {
    const ids = (zone: RecapZoneKind) => Array.from({ length: 80 }, (_, i) => {
      const house = { ...store, kind: 'house' as const, lat: store.lat + i / 1e6 };
      const zones = [{ fromDistM: 0, toDistM: scene.totalRouteDistM, zone }];
      return placeBuildings({ ...scene, features: [house], zones }, heights)[0]!.id;
    });
    expect(new Set(ids('urban'))).toEqual(new Set(['townhouse-classic', 'townhouse-corner', 'townhouse-balcony']));
    for (const zone of ['mountain', 'plain'] as const) {
      expect(ids(zone).filter(id => id === 'tin-roof-farmhouse').length).toBeGreaterThan(40);
    }
  });

  it('檳榔攤與加油站只出現在對應 feature，優先於同址住宅', () => {
    expect(place([])).toEqual([]);
    expect(place([{ ...store, kind: 'church', assetId: 'gas-station' }])).toEqual([]);
    for (const kind of ['gas_station', 'betel_nut_stand'] as const) {
      const plan = place([{ ...store, kind: 'house' }, { ...store, kind }]);
      expect(plan.map(b => b.id)).toEqual([kind.replaceAll('_', '-')]);
    }
    expect(place([{ ...store, kind: 'landmark', assetId: 'wuling-monument' }])[0]?.id).toBe('wuling-monument');
  });

  it('只排除相交的 OSM 外框，包含跨圖塊與交叉但頂點互不包含的矩形', () => {
    const asset = place([store])[0]!;
    const rect = (id: number, minX: number, maxX: number, minZ: number, maxZ: number) => ({
      ...asset.building, id, minX, maxX, minZ, maxZ,
      ring: new Float32Array([minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ]),
    });
    asset.building = rect(1, 509, 515, 2, 4);
    expect(indexBuildingConflicts([asset], [
      rect(2, 513, 514, 1, 6), rect(3, 506, 519, 1, 6), rect(4, 516, 519, 1, 6),
    ])).toEqual(new Set([2, 3]));
  });
});

describe('路旁小動物', () => {
  const long = adaptRecapScene(buildSyntheticLongRouteSceneFixture(60));
  const terrain = makeCarvedHeightAt(() => 0, long.route);
  const animals = placeAnimals(long, terrain, []);

  it('限制場景倍率，肩高、坐高與小型動物高度不含樹或護欄', () => {
    for (const a of animals) {
      expect(a.scale).toBeGreaterThanOrEqual(1);
      expect(a.scale).toBeLessThanOrEqual(1.6);
    }
    // 素材局部公尺包圍盒上界（包含素材內部縮放與姿勢變化）。
    for (const [id, height, limit] of [
      ['stray-dog', 1.04, 0.9], ['formosan-macaque', 1.19, 0.9],
      ['red-bellied-squirrel', 1.44, 0.6], ['stray-cat', 1.24, 0.6],
    ] as const) {
      expect(height * animalModelScale({id, scale: 1.6})).toBeLessThanOrEqual(limit);
      if (id !== 'stray-dog') expect(animalDimensions[id].baseHeight * 1.6).toBeLessThanOrEqual(limit);
    }
  });

  it('固定種子及數量上限，依地區選擇，無地區不放', () => {
    expect(animals).toEqual(placeAnimals(long, terrain, []));
    expect(animals.length).toBeLessThanOrEqual(long.totalRouteDistM / 500);
    expect(new Set(animals.map(a => a.id)).size).toBe(7);
    expect(placeAnimals({ ...long, zones: [] }, terrain, [])).toEqual([]);
    expect(placeAnimals({ ...long, totalRouteDistM: 499 }, terrain, [])).toEqual([]);
    for (const a of animals) {
      const zone = long.zones.find(s => s.fromDistM <= a.distM && s.toDistM > a.distM)!.zone;
      expect(zone).not.toBe('coast');
      if (!a.id.endsWith('flock')) expect(a.id.startsWith('stray-')).toBe(zone !== 'mountain');
    }
  });

  it('追車、逃跑、盤旋仍遠離車道，兩側都不安全時略過', () => {
    expect(placeAnimals(long, { ...terrain, distToRouteSq: () => 1 }, [])).toEqual([]);
    let closest = Infinity;
    for (const a of animals) {
      const check = ([x, , z]: readonly [number, number, number], frame = 0) => {
        const origin = animalOrigin(a, frame, 15, 30, terrain.carvedAt);
        const px = origin.x + (Math.cos(a.yaw) * x + Math.sin(a.yaw) * z) * a.scale;
        const pz = origin.z + (Math.cos(a.yaw) * z - Math.sin(a.yaw) * x) * a.scale;
        closest = Math.min(closest, Math.sqrt(terrain.distToRouteSq(px, pz)));
      };
      check([0, 0, 0]);
      for (let frame = 0; frame < 300; frame += 5) {
        if (a.id === 'red-bellied-squirrel') check(squirrelPose(frame, 15, 30, a.seed).position);
        if (a.id === 'formosan-macaque') check(macaquePose(frame, 15, 30, a.seed).position);
        if (a.id === 'masked-palm-civet') check(civetPose(frame, 15, 30, a.seed).position);
        if (a.id === 'stray-cat') check(catPose(frame, 15, 30, a.seed).position, frame);
        if (a.id === 'stray-dog') check(dogPose(frame, 15, 30, a.seed).position, frame);
        if (a.id === 'pigeon-flock' || a.id === 'myna-flock') {
          const flock = a.id === 'pigeon-flock' ? pigeonFlockPose : mynaFlockPose;
          for (const bird of flock(frame, 15, 30, a.seed).birds) check(bird.position);
        }
      }
    }
    expect(closest).toBeGreaterThan(PAINTED_ROAD_HALF_WIDTH_M + 0.5);
  });
});

it('為建築和動物留出植被淨空，追車位移不隨模型放大', () => {
  const plan = buildRoadsidePlan(scene);
  const b = plan.buildings[0]!.building;
  expect(plan.occupied(b.cx, b.cz)).toBe(true);
  const a = plan.animals[0]!;
  expect(plan.occupied(a.x, a.z)).toBe(true);
  const dog = { ...a, id: 'stray-dog' as const, seed: 3, yaw: 0, scale: 2.35 };
  const origin = animalOrigin(dog, 110, 0, 30, (_, z) => z);
  const pose = dogPose(110, 0, 30, dog.seed);
  expect(origin.z + pose.position[2] * dog.scale).toBeCloseTo(dog.z + pose.chaseMaxM);
  expect(origin.y).toBeCloseTo(dog.z + pose.chaseMaxM);
});
