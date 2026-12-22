import { RecapScene } from '@cgel/shared';
import { describe, expect, it } from 'vitest';
import { buildCheerCrowdPlacements } from '../cheerCrowds.js';
import { extractCoastalFeaturePlacements } from '../coastalFeatures.js';
import { generateMountainDecorPlacements } from '../mountainFeatures.js';
import { indexObstacles, placePowerLines, streetObstacles } from '../powerLines.js';
import { buildRoadsidePlan } from '../roadsideAssets.js';
import { adaptRecapScene } from '../sceneAdapter.js';
import { buildReadmeShowcaseSceneFixture, README_SHOWCASE_FOCUS_DIST_M } from './readmeShowcaseScene.js';

describe('buildReadmeShowcaseSceneFixture', () => {
  const scene = buildReadmeShowcaseSceneFixture();

  it('passes RecapScene schema validation and uses purely synthetic demo data', () => {
    expect(() => RecapScene.parse(scene)).not.toThrow();
    expect(scene.event.title).toContain('示範');
    expect(scene.riders.map((r) => r.name)).toContain('示範車友');
    // 使用虛擬原點 (0, 0) 附近合成座標，避免暴露真實地點
    expect(scene.route).not.toBeNull();
    for (const pt of scene.route ?? []) {
      expect(Math.abs(pt.lat)).toBeLessThan(1);
      expect(Math.abs(pt.lng)).toBeLessThan(1);
    }
    const serialized = JSON.stringify(scene);
    expect(serialized).not.toMatch(/https?:\/\//i);
    expect(serialized).not.toMatch(/\.ts\.net/i);
  });

  it('places all required Taiwan street, cheer crowd, coastal, mountain, and animal elements in the showcase window', () => {
    const adapted = adaptRecapScene(scene);
    const roadside = buildRoadsidePlan(adapted);
    const cheer = buildCheerCrowdPlacements(adapted);
    const coastal = extractCoastalFeaturePlacements(adapted);
    const mountain = generateMountainDecorPlacements(adapted);
    const blocked = indexObstacles(streetObstacles(roadside.buildings, []));
    const powerSpans = placePowerLines(adapted, roadside.heights, blocked);

    // 路邊加油團舉牌：前景「轉個彎就到了」與中景「Allez!」
    const signTexts = cheer.spectators.map((s) => s.signText).filter(Boolean);
    expect(signTexts).toContain('轉個彎就到了');
    expect(signTexts).toContain('Allez!');

    // 透天厝鐵皮加蓋、單字招牌、機車、鐵窗、冷氣與霓虹檳榔攤
    expect(roadside.buildings.some((b) => b.id === 'betel-nut-stand')).toBe(true);
    expect(roadside.buildings.some((b) => b.id === 'townhouse-classic' && b.roof !== null)).toBe(true);
    expect(roadside.buildings.some((b) => b.shop.sign !== null)).toBe(true);
    expect(roadside.buildings.some((b) => b.shop.scooters.length >= 2)).toBe(true);
    expect(roadside.buildings.some((b) => b.facade.grilles.length > 0 && b.facade.units.length > 0)).toBe(true);

    // 電線桿經過取景視窗
    expect(
      powerSpans.some(
        (s) => s.b.distM >= README_SHOWCASE_FOCUS_DIST_M - 50 && s.a.distM <= README_SHOWCASE_FOCUS_DIST_M + 80,
      ),
    ).toBe(true);

    // 小動物（流浪狗位於取景視窗內）
    expect(
      roadside.animals.some(
        (a) => a.id === 'stray-dog' && Math.abs(a.distM - README_SHOWCASE_FOCUS_DIST_M) < 25,
      ),
    ).toBe(true);

    // 遠景風車、魚塭與山區茶園
    expect(coastal.windTurbines.length).toBeGreaterThanOrEqual(3);
    expect(coastal.aquacultures.length).toBeGreaterThanOrEqual(2);
    expect(mountain.teaRows.length).toBeGreaterThan(0);
  });
});
