import { describe, expect, it, vi } from 'vitest';
import type { RecapMapLabel, RecapSceneFeature } from '@cgel/shared';
import { buildMapWorldIndex, type WorldBuilding, type WorldRoad } from '../map3d/world.js';
import { indexRoadCutout } from './roadCutout.js';
import {
  createChurchGeometry,
  createNeutralWorshipGeometry,
  createTempleGeometry,
  createTrafficSignalGeometries,
  indexTrafficSignals,
} from './streetFurniture.js';
import { indexStreetFrontage } from './streetFrontage.js';
import { layoutWorshipPlaceLabels } from './streetPlaceLabels.js';
import { indexStreetPlaces } from './streetPlaces.js';

const frame = { originLng: 0, originLat: 0, metersPerDegLat: 1, metersPerDegLng: 1 };
const footprint: WorldBuilding = {
  id: 0, ring: new Float32Array([510, 0, 525, 0, 525, 8, 510, 8]),
  minX: 510, maxX: 525, minZ: 0, maxZ: 8, cx: 517.5, cz: 4,
  heightM: 9.6, heightSource: 'levels',
};

it('只在鄰近並面向市街的外牆畫淺色帶，寬度不能超過可用空間', () => {
  const road: WorldRoad = {
    kind: 'residential', widthM: 6, pts: new Float32Array([0, 0, 100, 0]),
    minX: 0, maxX: 100, minZ: -3, maxZ: 3,
  };
  const street = indexStreetFrontage([road]);
  expect(street(32, 4, 0, -1)).toBeCloseTo(0.7);
  expect(street(32, 6, 0, -1)).toBe(1.6);
  expect(street(32, 6, 0, 1)).toBeNull();
  expect(street(32, 6, 1, 0)).toBeNull();
  expect(street(32, 20, 0, -1)).toBeNull();
  expect(indexStreetFrontage([{ ...road, kind: 'cycleway' }])(32, 4, 0, -1)).toBeNull();
});

it('穿屋的山路優先通行；緊鄰路面但未穿過的外框，以及市街外框可保留', () => {
  const path = Array.from({ length: 12 }, (_, i) => ({ x: 500 + i * 4, z: 4 }));
  const mountain = [{ fromDistM: 0, toDistM: 40, zone: 'mountain' as const }];
  expect(indexRoadCutout(path, mountain, 4).conflictsInMountain(footprint)).toBe(true);
  expect(indexRoadCutout(path.map(p => ({ ...p, z: -1 })), mountain, 4).conflictsInMountain(footprint)).toBe(false);
  expect(indexRoadCutout(path, [], 4).conflictsInMountain(footprint)).toBe(false);
});

it('路面遮罩跨 512 m 圖塊仍連續，每個相交線段只畫一次', () => {
  const moveTo = vi.fn();
  const lineTo = vi.fn();
  vi.stubGlobal('Path2D', class { moveTo = moveTo; lineTo = lineTo; });
  try {
    const cutout = indexRoadCutout([{ x: 508, z: 4 }, { x: 512, z: 4 }, { x: 516, z: 4 }], [], 4);
    expect(cutout.pathFor(footprint)).not.toBeNull();
    expect(moveTo.mock.calls).toEqual([[508, 4], [512, 4]]);
    expect(lineTo.mock.calls).toEqual([[512, 4], [516, 4]]);
    expect(cutout.pathFor({ minX: 900, maxX: 950, minZ: 200, maxZ: 240 })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('標示場景超商與宗教場所；跨圖塊找屋頂，同名的地圖標籤只補一次', () => {
  const world = buildMapWorldIndex({ buildings: [], roads: [], areas: [], attributions: [], truncated: false }, frame);
  world.buildings = [footprint];
  const feature: RecapSceneFeature = {
    kind: 'temple', name: '示範寺', lat: -4, lng: 511, sideM: 8, distM: 40, eleM: null, heightM: null, assetId: null,
  };
  const label: RecapMapLabel = { kind: 'temple', name: '示範寺', lat: -4, lng: 515, offRouteM: 12, distM: 40, areaM2: null };
  const features = [feature, { ...feature, kind: 'convenience_store' as const, lng: 535 }, { ...feature, kind: 'house' as const }];
  const places = indexStreetPlaces(world, features, [label, { ...label, name: '另一處', lng: 600 }], () => 10, new Set());
  expect(places.get('0,0')).toMatchObject([{ kind: 'temple', x: 511, y: 19.6 }]);
  expect(places.get('1,0')).toMatchObject([{ kind: 'convenience_store', y: 10 }, { name: '另一處', y: 10 }]);
  expect(indexStreetPlaces(world, [], [], () => 0, new Set()).size).toBe(0);
  // A POI on the carriageway must not instantiate a temple in either lane.
  expect(indexStreetPlaces(world, [feature], [label], () => 0, new Set(), undefined, () => 4 ** 2).size).toBe(0);
  expect(indexStreetPlaces(world, [], [label], () => 0, new Set(), undefined, () => 12 ** 2).size).toBe(1);
});

describe('紅綠燈與三種宗教場所造型／名牌避讓', () => {
  it('支援教堂與無名中性宗教場所，且不與同名地圖標籤重複', () => {
    const world = buildMapWorldIndex({ buildings: [], roads: [], areas: [], attributions: [], truncated: false }, frame);
    const features: RecapSceneFeature[] = [
      { kind: 'church', name: '雙連教會', lat: -10, lng: 20, sideM: 10, distM: 20, eleM: null, heightM: null, assetId: null },
      { kind: 'place_of_worship', name: null, lat: -30, lng: 40, sideM: 30, distM: 40, eleM: null, heightM: null, assetId: null },
    ];
    const dupLabel: RecapMapLabel = { kind: 'temple', name: '雙連教會', lat: -12, lng: 22, offRouteM: 12, distM: 20, areaM2: null };
    const places = indexStreetPlaces(world, features, [dupLabel], () => 5, new Set());
    expect(places.get('0,0')).toEqual([
      { kind: 'church', name: '雙連教會', x: 20, z: 10, y: 5 },
      { kind: 'place_of_worship', name: null, x: 40, z: 30, y: 5 },
    ]);
  });

  it('紅綠燈移至路緣外（≥ 5.2 m）避免擋車手，路燈暫不繪製，極近節點去重', () => {
    const world = buildMapWorldIndex({ buildings: [], roads: [], areas: [], attributions: [], truncated: false }, frame);
    const route = [
      { x: 0, y: 0, z: 0, segmentDistM: 0, lat: 0, lng: 0, eleM: 0, gradePct: 0 },
      { x: 0, y: 0, z: -100, segmentDistM: 100, lat: 100, lng: 0, eleM: 0, gradePct: 0 },
    ];
    const adapted = { route } as never;
    const signals = indexTrafficSignals(
      world,
      adapted,
      [
        { kind: 'traffic_signal', lat: 50, lng: 0, distM: 50, sideM: 0 },
        { kind: 'traffic_signal', lat: 51, lng: 0.5, distM: 51, sideM: 0.5 },
        { kind: 'street_lamp', lat: 70, lng: 6, distM: 70, sideM: 6 },
      ],
      () => 2,
    );
    const list = signals.get('0,-1') ?? [];
    expect(list).toHaveLength(1);
    expect(list[0]!.x).toBeCloseTo(5.2, 1);
    expect(list[0]!.y).toBe(2);
  });

  it('低多邊形幾何皆含頂點色與法線，紅綠燈含紅黃綠三色燈珠', () => {
    const { bodyGeo, lightGeo } = createTrafficSignalGeometries();
    const geos = [bodyGeo, lightGeo, createTempleGeometry(), createChurchGeometry(), createNeutralWorshipGeometry()];
    for (const g of geos) {
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(g.getAttribute('normal').count).toBe(g.getAttribute('position').count);
      expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count);
    }
    const c = lightGeo.getAttribute('color');
    let hasRed = false;
    let hasYellow = false;
    let hasGreen = false;
    for (let i = 0; i < c.count; i++) {
      const r = c.getX(i);
      const g = c.getY(i);
      const b = c.getZ(i);
      if (r > 0.7 && g < 0.2) hasRed = true;
      if (r > 0.7 && g > 0.5 && b < 0.1) hasYellow = true;
      if (g > 0.4 && r < 0.1) hasGreen = true;
    }
    expect(hasRed && hasYellow && hasGreen).toBe(true);
    for (const g of geos) g.dispose();
  });

  it('宗教場所名牌：無名不顯示名牌，有名者避開 HUD 與車手名牌', () => {
    const adapted = {
      originLat: 0,
      originLng: 0,
      metersPerDegLat: 1,
      metersPerDegLng: 1,
      nearTerrain: { minX: -500, maxX: 500, minZ: -500, maxZ: 500, cols: 2, rows: 2, heights: [0, 0, 0, 0] },
      features: [
        { kind: 'place_of_worship' as const, name: null, lat: 20, lng: -15, distM: 20, sideM: -15, heightM: 6, eleM: null, assetId: null },
        { kind: 'church' as const, name: '受阻教會', lat: 0, lng: 0, distM: 0, sideM: 0, heightM: 6, eleM: null, assetId: null },
        { kind: 'temple' as const, name: '清晰廟宇', lat: 30, lng: -12, distM: 30, sideM: -12, heightM: 6, eleM: null, assetId: null },
      ],
    };
    const camPose = { position: [0, 80, 60] as [number, number, number], target: [0, 0, -20] as [number, number, number], fov: 48 };
    // 先把畫面正中央附近設一個車手名牌框，擋住 (0, 0) 的「受阻教會」
    const labels = layoutWorshipPlaceLabels(adapted, camPose, {
      width: 1080,
      height: 1920,
      globalOpacity: 1,
      hasActivePlaceTitle: false,
      riderLabelBoxes: [{ x0: 360, y0: 950, x1: 720, y1: 1200 }],
      activeRiderPositions: [],
    });
    expect(labels.some((l) => l.name === '受阻教會')).toBe(false);
    expect(labels.every((l) => l.name.length > 0)).toBe(true);
    expect(labels.map((l) => l.name)).toContain('清晰廟宇');
  });
});
