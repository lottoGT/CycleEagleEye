import { describe, expect, it } from 'vitest';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { makeHeightAt } from '../map3d/geometry.js';
import { buildMapWorldIndex } from '../map3d/world.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import { buildReadmeShowcaseSceneFixture } from './fixtures/readmeShowcaseScene.js';
import { buildMountainRoadPlan, classifyRoadSides } from './mountainRoad.js';

describe('mountainRoad', () => {
  it('places retaining wall strictly on the higher uphill side and guardrail on the lower downhill side', () => {
    // 一條向北（-Z）延伸的直路：右側為 +X，左側為 -X
    const straightNorth = [
      { x: 0, y: 100, z: 0, segmentDistM: 0, totalDistM: 0, totalGainM: 0, lat: 0, lng: 0, eleM: 100, gradePct: 6 },
      { x: 0, y: 106, z: -100, segmentDistM: 100, totalDistM: 100, totalGainM: 6, lat: 0.001, lng: 0, eleM: 106, gradePct: 6 },
    ];

    // 情境 1：右側（+X）是高坡、左側（-X）是山谷
    const rightUphill = classifyRoadSides(straightNorth, 50, (x) => 103 + x * 0.4);
    expect(rightUphill.uphillSide).toBe(1);
    expect(rightUphill.downhillSide).toBe(-1);
    expect(rightUphill.crossDropM).toBeGreaterThan(5);

    // 情境 2：翻轉地形，左側（-X）是高坡、右側（+X）是山谷 → 擋土牆與護欄必須精準翻轉
    const leftUphill = classifyRoadSides(straightNorth, 50, (x) => 103 - x * 0.4);
    expect(leftUphill.uphillSide).toBe(-1);
    expect(leftUphill.downhillSide).toBe(1);
    expect(leftUphill.crossDropM).toBeGreaterThan(5);
  });

  it('auto-detects mountain roads by grade/zones/building density without hardcoded names', () => {
    const yms = adaptMap3dScene(YANGMINGSHAN_SCENE_FIXTURE, null, false);
    const ymsHeight = makeHeightAt({ near: yms.nearTerrain, mid: yms.midTerrain, far: yms.farTerrain });
    const ymsPlan = buildMountainRoadPlan(yms, null, ymsHeight);
    expect(ymsPlan.hasMountain).toBe(true);
    expect(ymsPlan.weightAtDist(yms.totalRouteDistM * 0.5)).toBeGreaterThan(0.6);
    expect(ymsPlan.decor.length).toBeGreaterThan(20);
    // 涵蓋圓團灌木、芒草、小花、山坡圓樹與牆頂垂掛植物
    const kinds = new Set(ymsPlan.decor.map((d) => d.kind));
    expect(kinds.has('bush_mound')).toBe(true);
    expect(kinds.has('miscanthus')).toBe(true);
    expect(kinds.has('hill_tree')).toBe(true);
    expect(kinds.has('wall_vine')).toBe(true);

    // 都市平地加密集建物：自動判定為市區（mountainWeight 接近 0）
    const cityScene = buildReadmeShowcaseSceneFixture();
    const city = adaptMap3dScene(cityScene, null, false);
    const cityHeight = makeHeightAt({ near: city.nearTerrain, mid: city.midTerrain, far: city.farTerrain });
    const buildings = cityScene.route!.flatMap((p) =>
      [1, -1].map((s) => ({
        ring: [
          [p.lat, p.lng + s * 0.0002],
          [p.lat, p.lng + s * 0.0003],
          [p.lat + 0.0001, p.lng + s * 0.0003],
          [p.lat + 0.0001, p.lng + s * 0.0002],
        ] as [number, number][],
        heightM: 12,
        heightSource: 'levels' as const,
      })),
    );
    const cityWorld = buildMapWorldIndex({ roads: [], areas: [], buildings, attributions: [], truncated: false }, city);
    const cityPlan = buildMountainRoadPlan(city, cityWorld, cityHeight);
    expect(cityPlan.weightAtDist(city.totalRouteDistM * 0.5)).toBeLessThan(0.35);
  });
});
