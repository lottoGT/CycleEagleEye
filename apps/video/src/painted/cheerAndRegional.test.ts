import { describe, expect, it } from 'vitest';
import type { RecapScene } from '@cgel/shared';
import {
  CHEER_MIN_SIDE_OFFSET_M,
  CHEER_SLOGAN_POOL,
  buildCheerCrowdPlacements,
  cheerCrowdSizeForRiders,
  createCheerFlagPennantGeometry,
  createCheerFlagPoleGeometry,
  createSpectatorArmGeometry,
  createSpectatorBaseGeometry,
  createSpectatorShirtGeometry,
  detectCheerCrowdSpots,
  pickCheerSignTexts,
} from './cheerCrowds.js';
import {
  createAeratorBodyGeometry,
  createAeratorSplashGeometry,
  createAeratorWheelGeometry,
  createAquaculturePondGeometry,
  createCasuarinaGeometries,
  createSaltPileGeometry,
  createWindTurbineRotorGeometry,
  createWindTurbineTowerGeometry,
  extractCoastalFeaturePlacements,
  zoneAtLocalXZ,
  zoneAtRouteDist,
} from './coastalFeatures.js';
import { COASTAL_CHEER_SCENE_FIXTURE } from './fixtures/coastalCheerScene.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import {
  createBetelPalmGeometry,
  createTeaRowGeometry,
  generateMountainDecorPlacements,
} from './mountainFeatures.js';
import { adaptRecapScene } from './sceneAdapter.js';

describe('路人加油團（cheerCrowds）', () => {
  it('加油團只出現在起終點與實際停留超過 3 分鐘的位置，不在沒事發生的路段隨機放', () => {
    // 陽明山 fixture 全程持續騎行無 3 分鐘停留 → 只會有 start 與 finish
    const adaptedYms = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const ymsSpots = detectCheerCrowdSpots(adaptedYms);
    expect(ymsSpots.map((s) => s.kind)).toEqual(['start', 'finish']);

    // 沿海 fixture 在 1050 m 處有 4 分鐘停留 → start + stop(1050m) + finish
    const adaptedCoast = adaptRecapScene(COASTAL_CHEER_SCENE_FIXTURE);
    const coastSpots = detectCheerCrowdSpots(adaptedCoast);
    expect(coastSpots.map((s) => s.kind)).toEqual(['start', 'stop', 'finish']);
    expect(coastSpots[1]!.distM).toBeGreaterThan(1000);
    expect(coastSpots[1]!.distM).toBeLessThan(1100);
    expect(coastSpots[1]!.stoppedRiderIds.length).toBeGreaterThanOrEqual(1);
  });

  it('停留未滿 3 分鐘不產生中途加油團', () => {
    const base = adaptRecapScene(YANGMINGSHAN_SCENE_FIXTURE);
    const t0 = 1_700_000_000_000;
    const shortStopAdapted = {
      ...base,
      totalRouteDistM: 2000,
      riders: [
        {
          ...base.riders[0]!,
          points: [
            { t: t0, x: 0, z: 0, distM: 0, powerW: null, powerEstimated: false },
            { t: t0 + 60_000, x: 0, z: -800, distM: 800, powerW: null, powerEstimated: false },
            // 僅停 2 分鐘（120s < 180s）
            { t: t0 + 180_000, x: 2, z: -801, distM: 802, powerW: null, powerEstimated: false },
            { t: t0 + 300_000, x: 0, z: -2000, distM: 2000, powerW: null, powerEstimated: false },
          ],
        },
      ],
    };
    const spots = detectCheerCrowdSpots(shortStopAdapted);
    expect(spots.map((s) => s.kind)).toEqual(['start', 'finish']);
  });

  it('每處路人數介於 3–8 人且隨人數調整；全部站在路面之外不擋車手', () => {
    expect(cheerCrowdSizeForRiders(1, 'start')).toBeGreaterThanOrEqual(3);
    expect(cheerCrowdSizeForRiders(1, 'start')).toBeLessThanOrEqual(8);
    expect(cheerCrowdSizeForRiders(20, 'finish')).toBe(8);

    const adapted = adaptRecapScene(COASTAL_CHEER_SCENE_FIXTURE);
    const { spots, spectators } = buildCheerCrowdPlacements(adapted);
    expect(spots).toHaveLength(3);
    for (const sp of spots) {
      const group = spectators.filter((p) => p.spotId === sp.id);
      expect(group.length).toBeGreaterThanOrEqual(3);
      expect(group.length).toBeLessThanOrEqual(8);
    }
    for (const p of spectators) {
      expect(Math.abs(p.sideM)).toBeGreaterThanOrEqual(CHEER_MIN_SIDE_OFFSET_M);
    }
  });

  it('舉牌選字固定種子可重現；車手名字牌優先放在該車手經過／停留的位置', () => {
    const riders = [
      { riderId: 'r1', name: '阿明' },
      { riderId: 'r2', name: '小瑜' },
      { riderId: 'r3', name: '早退小吳' },
    ];
    const stopSpot = {
      id: 'cheer-stop-0',
      kind: 'stop' as const,
      stoppedRiderIds: ['r2'],
      passingRiderIds: ['r1', 'r2'], // r3 未經過這裡
    };

    const first = pickCheerSignTexts(stopSpot, riders, 3, 20261222);
    const second = pickCheerSignTexts(stopSpot, riders, 3, 20261222);
    expect(first).toEqual(second);
    expect(first).toHaveLength(3);
    // 在此停留的「小瑜」必先被選入
    expect(first[0]).toContain('小瑜');
    // 未經過這裡的「早退小吳」不可出現在此處
    expect(first.some((t) => t.includes('早退小吳'))).toBe(false);
    // 非車手名字的標語全部來自指定趣味池
    const nonRiderSigns = first.filter((t) => !t.includes('小瑜') && !t.includes('阿明'));
    expect(nonRiderSigns.length).toBeGreaterThanOrEqual(1);
    for (const s of nonRiderSigns) {
      expect(CHEER_SLOGAN_POOL).toContain(s);
    }
  });

  it('路人低多邊形幾何皆含有效頂點與法線', () => {
    const geos = [
      createSpectatorBaseGeometry(),
      createSpectatorShirtGeometry(),
      createSpectatorArmGeometry(),
      createCheerFlagPoleGeometry(),
      createCheerFlagPennantGeometry(),
    ];
    for (const g of geos) {
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(g.getAttribute('normal').count).toBe(g.getAttribute('position').count);
      g.dispose();
    }
  });
});

describe('沿海特色（coastalFeatures）與防風林', () => {
  it('沒有 OSM 資料（含舊場景 features: undefined）就不放風車、魚塭、鹽山，且不報錯', () => {
    const legacyScene: RecapScene = {
      ...YANGMINGSHAN_SCENE_FIXTURE,
      features: undefined,
      zones: undefined,
    };
    const adaptedLegacy = adaptRecapScene(legacyScene);
    const placed = extractCoastalFeaturePlacements(adaptedLegacy);
    expect(placed.windTurbines).toEqual([]);
    expect(placed.aquacultures).toEqual([]);
    expect(placed.saltPiles).toEqual([]);
  });

  it('沿海 fixture 正確抽取風車、魚塭（含打氣水車且不壓路面）與七股鹽山，固定種子可重現', () => {
    const adapted = adaptRecapScene(COASTAL_CHEER_SCENE_FIXTURE);
    const a = extractCoastalFeaturePlacements(adapted);
    const b = extractCoastalFeaturePlacements(adapted);
    expect(a).toEqual(b);

    expect(a.windTurbines).toHaveLength(5);
    expect(a.aquacultures).toHaveLength(5);
    expect(a.saltPiles).toHaveLength(1);
    expect(a.saltPiles[0]!.name).toBe('七股鹽山');
    for (const pond of a.aquacultures) {
      expect(pond.aerators.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('zones 為 coast 時正確判定防風林區域', () => {
    const zones = COASTAL_CHEER_SCENE_FIXTURE.zones!;
    expect(zoneAtRouteDist(zones, 800)).toBe('coast');
    expect(zoneAtRouteDist(zones, 3200)).toBe('mountain');
    expect(
      zoneAtLocalXZ(
        [
          { x: 0, z: -500, distM: 500 },
          { x: 0, z: -3000, distM: 3000 },
        ],
        zones,
        25,
        -500,
      ),
    ).toBe('coast');
  });

  it('沿海特色與木麻黃低多邊形幾何皆含頂點、法線與頂點色', () => {
    const cas = createCasuarinaGeometries();
    const geos = [
      createWindTurbineTowerGeometry(),
      createWindTurbineRotorGeometry(),
      createAquaculturePondGeometry(),
      createAeratorBodyGeometry(),
      createAeratorWheelGeometry(),
      createAeratorSplashGeometry(),
      createSaltPileGeometry(),
      cas.trunkGeo,
      cas.foliageGeo,
    ];
    for (const g of geos) {
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(g.getAttribute('normal').count).toBe(g.getAttribute('position').count);
      expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count);
      g.dispose();
    }
  });
});

describe('山區特色（mountainFeatures）', () => {
  it('純沿海無 mountain 區段時不生成茶園與檳榔樹；含 mountain 區段時可重現生成', () => {
    const adaptedCoast = adaptRecapScene(COASTAL_CHEER_SCENE_FIXTURE);
    const noMountain = generateMountainDecorPlacements({
      ...adaptedCoast,
      zones: [{ fromDistM: 0, toDistM: adaptedCoast.totalRouteDistM, zone: 'coast' }],
    });
    expect(noMountain.teaRows).toEqual([]);
    expect(noMountain.betelPalms).toEqual([]);

    const m1 = generateMountainDecorPlacements(adaptedCoast);
    const m2 = generateMountainDecorPlacements(adaptedCoast);
    expect(m1).toEqual(m2);
    expect(m1.teaRows.length).toBeGreaterThan(0);
    expect(m1.betelPalms.length).toBeGreaterThan(0);

    const tea = createTeaRowGeometry();
    const palm = createBetelPalmGeometry();
    for (const g of [tea.soilGeo, tea.bushGeo, palm]) {
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count);
      g.dispose();
    }
  });
});
