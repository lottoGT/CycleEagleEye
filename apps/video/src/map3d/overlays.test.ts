import { describe, expect, it } from 'vitest';
import type { PaintedRiderState } from '../painted/sceneAdapter.js';
import { buildStatCells, formatClock } from './Map3dOverlays.js';
import { COMPOSITION_RECAP_MAP3D } from './constants.js';
import { map3dTotalFrames, defaultRecapMap3dProps } from './RecapMap3d.js';
import { RECAP_VIDEO_FPS } from './constants.js';
import { buildSyntheticMapLayer } from './fixtures/syntheticMapLayer.js';
import { RecapMapLayer } from '@cgel/shared';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';

type TestRider = PaintedRiderState & { avgSpeedKmh: number | null };
const rider = (over: Partial<TestRider> = {}): TestRider =>
  ({ id: 'r1', name: 'A', color: '#fff', active: true, opacity: 1, distM: 12_345, totalGainM: 210, eleM: 480, speedKmh: 27.6, avgSpeedKmh: 27.6, powerW: 250, powerEstimated: false, ...over }) as TestRider;

describe('上方數據列', () => {
  it('完整資料：里程、時間、時速、海拔、爬升、功率；沒有心率欄位（契約沒有心率，不填假值）', () => {
    const cells = buildStatCells({ subject: rider(), hasElevation: true, elapsedMs: 3_725_000 });
    expect(cells.map((c) => c.key)).toEqual(['dist', 'time', 'speed', 'ele', 'gain', 'power']);
    expect(cells.some((c) => /心率|hr/i.test(c.label + c.key))).toBe(false);
    expect(cells.find((c) => c.key === 'dist')!.value).toBe('12.3');
    expect(cells.find((c) => c.key === 'time')!.value).toBe('1:02:05');
    expect(cells.find((c) => c.key === 'speed')!.value).toBe('28');
  });

  it('功率為 null（沒有或不分享）整欄不出現；估算的功率標「估」', () => {
    expect(buildStatCells({ subject: rider({ powerW: null }), hasElevation: true, elapsedMs: 0 }).some((c) => c.key === 'power')).toBe(false);
    const est = buildStatCells({ subject: rider({ powerEstimated: true }), hasElevation: true, elapsedMs: 0 }).find((c) => c.key === 'power')!;
    expect(est.label).toContain('估');
  });

  it('路線沒有海拔：不顯示海拔與爬升；沒有追蹤對象：數字用破折號，不填假值', () => {
    const noEle = buildStatCells({ subject: rider(), hasElevation: false, elapsedMs: 0 });
    expect(noEle.map((c) => c.key)).toEqual(['dist', 'time', 'speed', 'power']);
    const none = buildStatCells({ subject: null, hasElevation: true, elapsedMs: 5000 });
    expect(none.find((c) => c.key === 'dist')!.value).toBe('—');
    expect(none.some((c) => c.key === 'power')).toBe(false);
  });

  it('時速用 3 秒平均：avgSpeedKmh 為 null（視窗內沒有資料）顯示破折號，不補 0；真實的 0 就是 0', () => {
    const none = buildStatCells({ subject: rider({ avgSpeedKmh: null, speedKmh: 33 }), hasElevation: false, elapsedMs: 0 });
    expect(none.find((c) => c.key === 'speed')!.value).toBe('—');
    const zero = buildStatCells({ subject: rider({ avgSpeedKmh: 0, speedKmh: 33 }), hasElevation: false, elapsedMs: 0 });
    expect(zero.find((c) => c.key === 'speed')!.value).toBe('0');
  });

  it('時間格式', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(59_999)).toBe('00:59');
    expect(formatClock(3_600_000)).toBe('1:00:00');
  });
});

describe('composition 長度與合成地圖', () => {
  it('總格數 = 3D 段（到終點慶祝結束）+ 片尾；個人版與公版長度一致', () => {
    const base = map3dTotalFrames(defaultRecapMap3dProps, RECAP_VIDEO_FPS);
    const personal = map3dTotalFrames({ ...defaultRecapMap3dProps, riderId: YANGMINGSHAN_SCENE_FIXTURE.riders[0]!.id }, RECAP_VIDEO_FPS);
    expect(base).toBe(Math.round((30 + YANGMINGSHAN_SCENE_FIXTURE.route!.at(-1)!.distM / 1000) * RECAP_VIDEO_FPS));
    expect(personal).toBe(base);
    expect(COMPOSITION_RECAP_MAP3D).toBe('recap-map3d');
  });

  it('合成地圖符合 RecapMapLayer 契約，且固定種子每次相同', () => {
    const a = buildSyntheticMapLayer(YANGMINGSHAN_SCENE_FIXTURE);
    expect(RecapMapLayer.safeParse(a).success).toBe(true);
    expect(a.buildings.length).toBeGreaterThan(20);
    expect(JSON.stringify(buildSyntheticMapLayer(YANGMINGSHAN_SCENE_FIXTURE))).toBe(JSON.stringify(a));
  });
});
