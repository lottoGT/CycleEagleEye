import { describe, expect, it } from 'vitest';
import type { RecapMapLabel } from '@cgel/shared';
import {
  BRIDGE_PLATE_EXTRA_LEAD_S,
  BRIDGE_PLATE_FONT_PX,
  BRIDGE_PLATE_LEAD_S,
  BRIDGE_PLATE_MIN_READABLE_S,
  BRIDGE_PLATE_READABLE_S,
  bridgeCandidatesOf,
  isMajorBridgeName,
  bridgePlateAt,
  bridgePlateRect,
  bridgePlateStats,
  planBridgePlates,
  truncateBridgePlateName,
} from './bridgePlates.js';
import { hudRects, worldLabelZone } from './labels.js';
import { rectsOverlap } from '../shared/hudLayout.js';

const FPS = 30;
/** 被跟拍對象等速前進：每格 speed 公尺（影片裡的速度） */
const linear = (speed: number) => (f: number) => f * speed;
const readableAt = (plan: ReturnType<typeof planBridgePlates>, f: number) => (bridgePlateAt(plan, f, FPS)?.alpha ?? 0) >= 0.999;

describe('過橋名牌：從地圖標籤取橋', () => {
  it('只取 kind = bridge，名字原樣，依里程排序', () => {
    const labels: RecapMapLabel[] = [
      { name: '大安溪橋', kind: 'bridge', lat: 0, lng: 0, distM: 5200, offRouteM: 3, areaM2: null },
      { name: '某國小', kind: 'school', lat: 0, lng: 0, distM: 100, offRouteM: 40, areaM2: 2000 },
      { name: '大甲溪橋', kind: 'bridge', lat: 0, lng: 0, distM: 1200, offRouteM: 2, areaM2: null },
    ];
    expect(bridgeCandidatesOf(labels)).toEqual([
      { name: '大甲溪橋', distM: 1200 },
      { name: '大安溪橋', distM: 5200 },
    ]);
    expect(bridgeCandidatesOf(undefined)).toEqual([]);
  });
});

describe('過橋名牌：正在過橋時一定顯示，完整可讀 ≥ 2.5 秒', () => {
  it('影片過橋只有一瞬間（長途 1000 m/s）也延長到 2.5 秒；過橋那一格完整可讀；過橋前 0.5 秒就可讀', () => {
    const plan = planBridgePlates({ bridges: [{ name: '大甲溪橋', distM: 300_000 }], subjectDistAt: linear(1000 / FPS), fromFrame: 0, toFrame: 30 * 600, fps: FPS });
    expect(plan.windows).toHaveLength(1);
    const w = plan.windows[0]!;
    expect(w.crossFrame).toBe(9000);
    expect(w.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_READABLE_S);
    expect(readableAt(plan, w.crossFrame)).toBe(true);
    expect(readableAt(plan, w.crossFrame - Math.round(BRIDGE_PLATE_LEAD_S * FPS))).toBe(true);
    expect(bridgePlateAt(plan, w.start - 1, FPS)).toBeNull();
    expect(bridgePlateAt(plan, w.end + 1, FPS)).toBeNull();
    // 淡入淡出
    expect(bridgePlateAt(plan, w.start, FPS)!.alpha).toBeLessThan(0.2);
    expect(bridgePlateAt(plan, w.end, FPS)!.alpha).toBeLessThan(0.2);
  });

  it('騎乘段一開始或快結束時過橋：區間夾在騎乘段內，仍然完整可讀 2.5 秒', () => {
    const early = planBridgePlates({ bridges: [{ name: '頭橋', distM: 10 }], subjectDistAt: linear(100), fromFrame: 90, toFrame: 3000, fps: FPS });
    expect(early.windows[0]!.start).toBe(90);
    expect(early.windows[0]!.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_READABLE_S);
    const late = planBridgePlates({ bridges: [{ name: '尾橋', distM: 2995 * 100 }], subjectDistAt: linear(100), fromFrame: 90, toFrame: 3000, fps: FPS });
    expect(late.windows[0]!.end).toBe(2999);
    expect(late.windows[0]!.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_READABLE_S);
    // 騎乘段最後 0.4 秒內才過橋時，過橋那一格在淡出中（之後就是抵達終點、標籤全部淡出），仍看得到
    expect(bridgePlateAt(late, late.windows[0]!.crossFrame, FPS)!.alpha).toBeGreaterThan(0.3);
  });

  it('被跟拍對象沒到的橋不顯示（算 notReached）', () => {
    const plan = planBridgePlates({ bridges: [{ name: 'A橋', distM: 1000 }, { name: 'B橋', distM: 999_999 }], subjectDistAt: linear(10), fromFrame: 0, toFrame: 1000, fps: FPS });
    expect(plan.windows.map((w) => w.name)).toEqual(['A橋']);
    expect(plan.notReached).toBe(1);
  });

  it('里程往回跳（換跟拍對象）時只取第一次到達', () => {
    const dist = (f: number) => (f < 300 ? f * 10 : (f - 200) * 10);
    const plan = planBridgePlates({ bridges: [{ name: 'A橋', distM: 2000 }], subjectDistAt: dist, fromFrame: 0, toFrame: 900, fps: FPS });
    expect(plan.windows.map((w) => w.crossFrame)).toEqual([200]);
  });
});

describe('過橋名牌：兩座橋太近時前一座提早讓位', () => {
  it('間隔 2 秒：後一座照原時間，前一座提早出現並在後一座出現前淡出；同一格只有一塊', () => {
    // 100 m/格 → 2 秒 = 6000 m
    const plan = planBridgePlates({ bridges: [{ name: '前橋', distM: 100_000 }, { name: '後橋', distM: 106_000 }], subjectDistAt: linear(100), fromFrame: 0, toFrame: 5000, fps: FPS });
    expect(plan.windows.map((w) => w.name)).toEqual(['前橋', '後橋']);
    const [a, b] = plan.windows as [NonNullable<(typeof plan.windows)[0]>, NonNullable<(typeof plan.windows)[0]>];
    expect(a.yielded).toBe(true);
    expect(b.yielded).toBe(false);
    expect(a.end).toBeLessThan(b.start);
    // 後一座：照原本的時間（過橋前 0.5 秒 + 淡入）
    expect(b.start).toBe(b.crossFrame - Math.round(BRIDGE_PLATE_LEAD_S * FPS) - Math.round(0.4 * FPS));
    // 前一座：提早出現，但不超過額外 1.5 秒；兩座過橋那一格都看得到
    expect(a.crossFrame - a.start).toBeLessThanOrEqual(Math.round((BRIDGE_PLATE_LEAD_S + BRIDGE_PLATE_EXTRA_LEAD_S + 0.4) * FPS));
    expect(readableAt(plan, a.crossFrame)).toBe(true);
    expect(readableAt(plan, b.crossFrame)).toBe(true);
    expect(a.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_MIN_READABLE_S);
  });

  it('1 秒內連過三座：最後一座完整 2.5 秒，前面的讓到不到 1 秒就不顯示（寧可少，不閃）', () => {
    const plan = planBridgePlates({
      bridges: [
        { name: '一號橋', distM: 100_000 },
        { name: '二號橋', distM: 100_800 },
        { name: '三號橋', distM: 101_600 },
      ],
      subjectDistAt: linear(100),
      fromFrame: 0,
      toFrame: 5000,
      fps: FPS,
    });
    const last = plan.windows[plan.windows.length - 1]!;
    expect(last.name).toBe('三號橋');
    expect(last.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_READABLE_S);
    for (const w of plan.windows) expect(w.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_MIN_READABLE_S);
    expect(plan.windows.length + plan.dropped.length).toBe(3);
    // 任何一格最多一塊名牌
    for (let f = 0; f < 5000; f++) expect(plan.windows.filter((w) => f >= w.start && f <= w.end).length).toBeLessThanOrEqual(1);
    const stats = bridgePlateStats(plan, 3, FPS);
    expect(stats.shown + stats.dropped).toBe(3);
  });

  it('一長串間隔 1.2–1.8 秒的橋：每一塊顯示的名牌在過橋那一格都完整可讀（不在淡出中），不夠就不顯示', () => {
    const gapsS = [1.2, 1.8, 1.3, 1.5, 1.2, 1.7, 1.4, 1.2, 1.6];
    let d = 50_000;
    const bridges = gapsS.map((g, i) => ({ name: `${i + 1}號橋`, distM: (d += g * FPS * 100) }));
    const plan = planBridgePlates({ bridges, subjectDistAt: linear(100), fromFrame: 0, toFrame: 9000, fps: FPS });
    expect(plan.windows.length).toBeGreaterThan(3);
    expect(plan.windows.length + plan.dropped.length).toBe(bridges.length);
    expect(bridgePlateStats(plan, bridges.length, FPS).crossReadable).toBe(true);
    for (const w of plan.windows) expect(w.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_MIN_READABLE_S);
    for (let f = 0; f < 9000; f++) expect(plan.windows.filter((w) => f >= w.start && f <= w.end).length).toBeLessThanOrEqual(1);
  });

  it('慢速（短途）時間隔夠遠的橋各自完整 2.5 秒，不讓位', () => {
    const plan = planBridgePlates({ bridges: [{ name: 'A橋', distM: 2000 }, { name: 'B橋', distM: 4000 }], subjectDistAt: linear(5), fromFrame: 0, toFrame: 3000, fps: FPS });
    expect(plan.windows.every((w) => !w.yielded && w.readableFrames / FPS >= BRIDGE_PLATE_READABLE_S)).toBe(true);
    expect(bridgePlateStats(plan, 2, FPS)).toMatchObject({ found: 2, shown: 2, dropped: 0, crossReadable: true });
  });
});

describe('過橋名牌的位置', () => {
  it('平時在海拔剖面上方置中，不壓 HUD、也不進世界地名的範圍；過長橋名截斷不超寬', () => {
    expect(BRIDGE_PLATE_FONT_PX).toBeGreaterThanOrEqual(60);
    const r = bridgePlateRect('大甲溪橋', 1080, 1920, false);
    expect((r.x0 + r.x1) / 2).toBeCloseTo(540, 0);
    for (const h of hudRects(1080, 1920)) expect(rectsOverlap(r, h)).toBe(false);
    expect(r.y0).toBeGreaterThanOrEqual(worldLabelZone(1080, 1920).y1);
    const longName = '台灣省道跨越大甲溪與高美濕地連接高架景觀專用大鐵橋';
    expect(truncateBridgePlateName(longName, 1080)).toMatch(/…$/);
    const longRect = bridgePlateRect(longName, 1080, 1920, false);
    expect(longRect.x0).toBeGreaterThanOrEqual(24);
    expect(longRect.x1).toBeLessThanOrEqual(1080 - 24);
  });
  it('有地名大字時整段移到大字上方', () => {
    const plan = planBridgePlates({ bridges: [{ name: 'A橋', distM: 3000 }], subjectDistAt: linear(10), fromFrame: 0, toFrame: 2000, fps: FPS, captions: [{ startFrame: 280, endFrame: 400 }] });
    expect(plan.windows[0]!.lifted).toBe(true);
    const lifted = bridgePlateRect('A橋', 1080, 1920, true);
    expect(lifted.y1).toBeLessThan(1920 - 330 - 140);
    const far = planBridgePlates({ bridges: [{ name: 'A橋', distM: 3000 }], subjectDistAt: linear(10), fromFrame: 0, toFrame: 2000, fps: FPS, captions: [{ startFrame: 900, endFrame: 1000 }] });
    expect(far.windows[0]!.lifted).toBe(false);
  });
});

describe('過橋名牌：太擠時主要河川橋優先', () => {
  it('名字以大橋／溪橋／河橋結尾的是主要河川橋（只看 OSM 原文字尾）', () => {
    expect(['大甲溪橋', '中彰大橋', '淡水河橋'].every(isMajorBridgeName)).toBe(true);
    expect(['三八三號橋', '永吉陸橋', '溪橋頭'].some(isMajorBridgeName)).toBe(false);
  });
  it('烏溪橋前後各有一座小橋、都在 1 秒內：烏溪橋完整 2.5 秒，小橋只能塞空檔（塞不下就不顯示）', () => {
    const plan = planBridgePlates({
      bridges: [
        { name: '一號橋', distM: 100_000 },
        { name: '烏溪橋', distM: 100_900 },
        { name: '二號橋', distM: 101_800 },
      ],
      subjectDistAt: linear(100),
      fromFrame: 0,
      toFrame: 5000,
      fps: FPS,
    });
    const main = plan.windows.find((w) => w.name === '烏溪橋')!;
    expect(main.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_READABLE_S);
    expect(readableAt(plan, main.crossFrame)).toBe(true);
    for (let f = 0; f < 5000; f++) expect(plan.windows.filter((w) => f >= w.start && f <= w.end).length).toBeLessThanOrEqual(1);
    for (const w of plan.windows) expect(w.readableFrames / FPS).toBeGreaterThanOrEqual(BRIDGE_PLATE_MIN_READABLE_S);
    expect(plan.windows.length + plan.dropped.length).toBe(3);
  });
});
