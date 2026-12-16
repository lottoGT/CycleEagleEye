import { describe, expect, it } from 'vitest';
import { haversineM } from './geo.js';
import {
  aheadRange,
  bboxOf,
  buildTimeline,
  densifyRoute,
  distanceAtTime,
  positionAtDistance,
  segmentIndexAt,
  simulatedSpeedKph,
  sliceByDistance,
  smoothedHeadingAt,
  timeAtDistance,
} from './routeGeometry.js';
import type { RoutePoint } from './schemas.js';

/** 沿經線往北每 0.001° 約 111 m */
const DEG_M = 111.195;

function northLine(n: number, stepDeg: number, ele: (i: number) => number | null = (i) => i * 10): RoutePoint[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: 24 + i * stepDeg,
    lng: 121,
    eleM: ele(i),
    distM: i * stepDeg * DEG_M * 1000,
    gradePct: 5,
  }));
}

/** 往北 500 m 再折返往南 500 m 的髮夾 */
function hairpin(): RoutePoint[] {
  const up = northLine(6, 0.0009);
  const top = up.at(-1)!;
  const back = Array.from({ length: 5 }, (_, k) => ({
    lat: top.lat - (k + 1) * 0.0009,
    lng: 121.0002,
    eleM: 50,
    distM: top.distM + (k + 1) * 100 + 21,
    gradePct: 0,
  }));
  return [...up, ...back];
}

describe('segmentIndexAt', () => {
  const pts = northLine(5, 0.001);
  it('找到所在路段並夾住兩端', () => {
    expect(segmentIndexAt(pts, -10)).toBe(0);
    expect(segmentIndexAt(pts, pts[2]!.distM + 1)).toBe(2);
    expect(segmentIndexAt(pts, pts[2]!.distM)).toBe(2);
    expect(segmentIndexAt(pts, 1e9)).toBe(3);
  });
});

describe('densifyRoute', () => {
  it('把 600 m 的間距加密到 10 m 以內，保留原點與總里程', () => {
    const pts = northLine(3, 0.0054); // 每段約 600 m
    const dense = densifyRoute(pts, 10);
    for (let i = 1; i < dense.length; i++) {
      expect(dense[i]!.distM - dense[i - 1]!.distM).toBeLessThanOrEqual(10 + 1e-9);
      expect(haversineM(dense[i - 1]!, dense[i]!)).toBeLessThan(10.5);
    }
    expect(dense[0]).toMatchObject({ lat: pts[0]!.lat, distM: 0 });
    expect(dense.at(-1)!.distM).toBeCloseTo(pts.at(-1)!.distM, 6);
    for (const p of pts) expect(dense.some((d) => d.lat === p.lat && d.distM === p.distM)).toBe(true);
  });

  it('海拔與坡度線性內插，方位為北', () => {
    const pts: RoutePoint[] = [
      { lat: 24, lng: 121, eleM: 100, distM: 0, gradePct: 2 },
      { lat: 24.0009, lng: 121, eleM: 200, distM: 100, gradePct: 6 },
    ];
    const dense = densifyRoute(pts, 25);
    expect(dense).toHaveLength(5);
    expect(dense[2]).toMatchObject({ distM: 50, eleM: 150, gradePct: 4 });
    expect(dense[2]!.headingDeg).toBeCloseTo(0, 3);
  });

  it('沒有海拔的端點內插結果是 null，不捏造', () => {
    const pts = northLine(2, 0.001, (i) => (i === 0 ? 100 : null));
    const dense = densifyRoute(pts, 20);
    expect(dense.slice(0, -1).every((p, i) => (i === 0 ? p.eleM === 100 : p.eleM === null))).toBe(true);
    expect(dense.at(-1)!.eleM).toBeNull();
  });

  it('空路線與單點', () => {
    expect(densifyRoute([])).toEqual([]);
    expect(densifyRoute(northLine(1, 0.001))).toHaveLength(1);
    expect(() => densifyRoute(northLine(2, 0.001), 0)).toThrow();
  });
});

describe('positionAtDistance', () => {
  const pts = northLine(3, 0.001);
  it('在路段中間內插位置、海拔與方位', () => {
    const half = pts[1]!.distM / 2;
    const p = positionAtDistance(pts, half);
    expect(p.lat).toBeCloseTo(24.0005, 9);
    expect(p.eleM).toBeCloseTo(5, 6);
    expect(p.headingDeg).toBeCloseTo(0, 3);
    expect(p.index).toBe(0);
  });

  it('超出範圍時夾在起終點', () => {
    expect(positionAtDistance(pts, -50).distM).toBe(0);
    expect(positionAtDistance(pts, 1e9).lat).toBe(pts.at(-1)!.lat);
  });

  it('沒有點時丟錯', () => {
    expect(() => positionAtDistance([], 0)).toThrow();
  });
});

describe('smoothedHeadingAt', () => {
  it('髮夾彎頂點的平滑方位介於上行與下行之間，而不是瞬間翻轉', () => {
    const pts = hairpin();
    const apex = pts[5]!.distM;
    const before = smoothedHeadingAt(pts, apex - 300);
    const after = smoothedHeadingAt(pts, apex + 300);
    expect(before).toBeCloseTo(0, 0);
    expect(Math.abs(after - 180)).toBeLessThan(2);
    const atApex = smoothedHeadingAt(pts, apex, 120, 60);
    // 往回看 60 m、往前看 120 m：方位應指向東側（下行段在東邊）並偏南
    expect(atApex).toBeGreaterThan(90);
    expect(atApex).toBeLessThan(180);
  });
});

describe('sliceByDistance / aheadRange', () => {
  const pts = northLine(5, 0.001); // 每段約 111 m
  it('兩端以內插點補齊，中間保留原點', () => {
    const s = sliceByDistance(pts, 50, 300);
    expect(s[0]!.distM).toBeCloseTo(50, 6);
    expect(s.at(-1)!.distM).toBeCloseTo(300, 6);
    expect(s.slice(1, -1).map((p) => p.distM)).toEqual([pts[1]!.distM, pts[2]!.distM]);
  });

  it('前方範圍超過終點時截在終點', () => {
    const s = aheadRange(pts, 400, 1000);
    expect(s.at(-1)!.distM).toBeCloseTo(pts.at(-1)!.distM, 6);
  });
});

describe('bboxOf', () => {
  it('算出範圍，空陣列為 null', () => {
    expect(bboxOf([])).toBeNull();
    expect(bboxOf([{ lat: 1, lng: 5 }, { lat: -2, lng: 7 }])).toEqual({ minLat: -2, minLng: 5, maxLat: 1, maxLng: 7 });
  });
});

describe('模擬速度與時間軸', () => {
  it('平路 25 km/h，爬坡慢、下坡快且有上下限', () => {
    expect(simulatedSpeedKph(0)).toBe(25);
    expect(simulatedSpeedKph(8)).toBeLessThan(15);
    expect(simulatedSpeedKph(30)).toBe(6);
    expect(simulatedSpeedKph(-6)).toBeGreaterThan(30);
    expect(simulatedSpeedKph(-30)).toBe(55);
  });

  it('時間與里程互為反函數', () => {
    const pts = northLine(10, 0.001).map((p, i) => ({ ...p, gradePct: i < 5 ? 8 : -8 }));
    const tl = buildTimeline(pts);
    expect(tl.totalS).toBeGreaterThan(0);
    for (const d of [0, 123, 555, 900]) expect(distanceAtTime(tl, timeAtDistance(tl, d))).toBeCloseTo(d, 6);
    // 爬坡段比下坡段花更久
    const mid = pts[5]!.distM;
    expect(timeAtDistance(tl, mid)).toBeGreaterThan(tl.totalS - timeAtDistance(tl, mid));
    expect(distanceAtTime(tl, 1e9)).toBe(pts.at(-1)!.distM);
  });
});
