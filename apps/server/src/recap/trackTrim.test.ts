import { describe, expect, it } from 'vitest';
import {
  findMovementStartIndex,
  findTrueRouteEntryIndex,
  trimRiderTrackForScene,
  type TrimmableTrackPoint,
} from './trackTrim.js';

const T0 = 1_795_744_800_000;
const M_LAT = 111_320;

function pt(sec: number, northM: number, eastM: number, distM: number | null): TrimmableTrackPoint {
  const lat = 24.2 + northM / M_LAT;
  const lng = 120.6 + eastM / (M_LAT * Math.cos((24.2 * Math.PI) / 180));
  return { t: T0 + sec * 1000, lat, lng, distM };
}

describe('trackTrim: pre-departure movement detection & loop-tail false snap removal', () => {
  it('rejects pure indoor GPS random jitter that never achieves sustained net displacement', () => {
    const jitter: TrimmableTrackPoint[] = [];
    for (let i = 0; i < 120; i++) {
      const n = Math.sin(i * 1.7) * 11 + Math.cos(i * 0.9) * 6;
      const e = Math.cos(i * 1.3) * 10 - Math.sin(i * 2.1) * 5;
      jitter.push(pt(i * 5, n, e, null));
    }
    expect(findMovementStartIndex(jitter)).toBe(-1);
    expect(trimRiderTrackForScene(jitter, 36_000)).toEqual([]);
  });

  it('trims 30 minutes of stationary/jitter samples and starts right when continuous riding begins', () => {
    const pts: TrimmableTrackPoint[] = [];
    // 前 30 分鐘（360 筆 × 5s）在起點附近 ±8 m 飄移
    for (let i = 0; i < 360; i++) {
      pts.push(pt(i * 5, (i % 3) * 4 - 4, ((i + 1) % 3) * 4 - 4, 0));
    }
    // 第 1800 秒起以 21.6 km/h（6 m/s）往北穩定騎乘 600 m
    for (let k = 1; k <= 20; k++) {
      const d = k * 30;
      pts.push(pt(1800 + k * 5, d, 0, d));
    }

    const trimmed = trimRiderTrackForScene(pts, 10_000);
    expect(trimmed.length).toBeGreaterThanOrEqual(20);
    expect(trimmed[0]!.t).toBeGreaterThanOrEqual(T0 + 1795 * 1000);
    expect(trimmed[0]!.t).toBeLessThanOrEqual(T0 + 1805 * 1000);
  });

  it('removes loop-route finish-end false projection before entering the start of the loop', () => {
    const routeLen = 36_600;
    const pts: TrimmableTrackPoint[] = [
      // 在住家附近與前往集合點途中，被誤投影到環狀路線尾端 36.5 km，接著一段離線 null
      pt(0, -120, 40, 36_580),
      pt(10, -90, 30, 36_420),
      pt(20, -50, 20, null),
      pt(30, -20, 10, null),
      // 抵達起點順向進入路線 10m -> 310m
      pt(40, 10, 0, 10),
      pt(45, 45, 0, 45),
      pt(50, 80, 0, 80),
      pt(55, 120, 0, 120),
      pt(60, 165, 0, 165),
    ];

    expect(findTrueRouteEntryIndex(pts, routeLen)).toBe(4);
    const trimmed = trimRiderTrackForScene(pts, routeLen);
    expect(trimmed[0]!.t).toBe(T0 + 40_000);
    expect(trimmed[0]!.distM).toBe(10);
    expect(trimmed.every((p) => p.distM !== null && p.distM < 1000)).toBe(true);
  });

  it('preserves riders who join mid-route and ride forward normally', () => {
    const pts: TrimmableTrackPoint[] = Array.from({ length: 10 }, (_, i) =>
      pt(i * 5, 12_000 + i * 35, 0, 12_000 + i * 35),
    );
    const trimmed = trimRiderTrackForScene(pts, 36_600);
    expect(trimmed).toHaveLength(10);
    expect(trimmed[0]!.distM).toBe(12_000);
  });
});
