import { describe, expect, it } from 'vitest';
import type { AdaptedRiderTrackPoint } from '../painted/sceneAdapter.js';
import { trailingAveragePower, trailingAverageSpeedKmh } from './trailingAverage.js';

const pt = (t: number, distM: number, powerW: number | null = null, powerEstimated = false): AdaptedRiderTrackPoint => ({ t, x: 0, z: distM, distM, powerW, powerEstimated });
const track = (points: AdaptedRiderTrackPoint[], pauseGapThresholdMs = 180_000) => ({ points, pauseGapThresholdMs });

describe('trailingAverageSpeedKmh', () => {
  it('取樣間隔 1 秒：平均最近 3 秒的位移（10 m/s = 36 km/h）', () => {
    const pts = Array.from({ length: 21 }, (_, i) => pt(i * 1000, i * 10));
    expect(trailingAverageSpeedKmh(track(pts), 10_000)).toBeCloseTo(36, 5);
  });

  it('視窗是 [t − 3 s, t]，不看未來：t 之後才加速不影響', () => {
    // 0–10 s 5 m/s，之後 20 m/s
    const pts = [pt(0, 0), pt(10_000, 50), pt(11_000, 70), pt(12_000, 90), pt(13_000, 110)];
    expect(trailingAverageSpeedKmh(track(pts), 10_000)).toBeCloseTo(18, 5);
    // t = 12 s：視窗 [9, 12]：9–10 s 5 m/s（5 m）、10–12 s 20 m/s（40 m）→ 45 m / 3 s = 15 m/s = 54 km/h
    expect(trailingAverageSpeedKmh(track(pts), 12_000)).toBeCloseTo(54, 5);
  });

  it('取樣間隔大於 3 秒：視窗落在同一段內，就是那一段的速度（段內線性內插，不外插）', () => {
    const pts = [pt(0, 0), pt(13_000, 130), pt(26_000, 130)];
    expect(trailingAverageSpeedKmh(track(pts), 7_000)).toBeCloseTo(36, 5);
    expect(trailingAverageSpeedKmh(track(pts), 20_000)).toBeCloseTo(0, 5);
  });

  it('靜止：位移 0 就是 0 km/h（真實資料，不修）', () => {
    const pts = [pt(0, 100), pt(5_000, 100), pt(10_000, 100)];
    expect(trailingAverageSpeedKmh(track(pts), 8_000)).toBe(0);
  });

  it('超出軌跡範圍或覆蓋不到 1 秒：null，不補 0', () => {
    const pts = [pt(0, 0), pt(5_000, 50), pt(10_000, 100)];
    expect(trailingAverageSpeedKmh(track(pts), -2_000)).toBeNull();
    expect(trailingAverageSpeedKmh(track(pts), 500)).toBeNull(); // 只覆蓋 0.5 秒
    expect(trailingAverageSpeedKmh(track(pts), 14_000)).toBeNull(); // 最後一點之後 4 秒，視窗 [11,14] 全在資料外
    expect(trailingAverageSpeedKmh(track(pts), 12_500)).toBeNull(); // 視窗 [9.5, 12.5] 只覆蓋 0.5 秒
    expect(trailingAverageSpeedKmh(track([pt(0, 0)]), 1_000)).toBeNull();
  });

  it('里程倒退（GPS 雜訊）的區段算 0，不出現負時速', () => {
    const pts = [pt(0, 100), pt(1000, 95), pt(2000, 90), pt(3000, 100)];
    const v = trailingAverageSpeedKmh(track(pts), 3000)!;
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeCloseTo(((10 / 3) * 3.6) * (1 / 1), 5); // 只有最後一段 +10 m，平均 3 s → 3.33 m/s
  });

  it('中斷缺口（trackingPaused / 離線）不算入平均', () => {
    const pts = [pt(0, 0), pt(1000, 10), pt(60_000, 1000), pt(61_000, 1010)];
    // 缺口門檻 30 s：視窗 [59, 61]… t = 61 s 視窗 [58, 61]：缺口 (1,60) 不算，只有 60–61 s 一段 10 m → 覆蓋 1 s → 36 km/h
    expect(trailingAverageSpeedKmh(track(pts, 30_000), 61_000)).toBeCloseTo(36, 5);
    // t = 30 s 視窗完全落在缺口內：null
    expect(trailingAverageSpeedKmh(track(pts, 30_000), 30_000)).toBeNull();
  });
});

describe('trailingAveragePower', () => {
  it('1 秒取樣：最近 3 秒平均', () => {
    const pts = Array.from({ length: 11 }, (_, i) => pt(i * 1000, i * 8, 100 + i * 10, true));
    // t = 10 s：視窗 [7,10]，線性內插，平均值 = (170+200)/2 = 185
    const r = trailingAveragePower(track(pts), 10_000);
    expect(r.powerW).toBe(185);
    expect(r.estimated).toBe(true);
  });

  it('不是估算的功率不標估', () => {
    const pts = [pt(0, 0, 200), pt(5_000, 50, 200)];
    expect(trailingAveragePower(track(pts), 4_000)).toEqual({ powerW: 200, estimated: false });
  });

  it('取樣間隔大於 3 秒：用該段端點內插的平均', () => {
    const pts = [pt(0, 0, 100), pt(10_000, 100, 200)];
    // 視窗 [4, 7]：內插 140–170 → 平均 155
    expect(trailingAveragePower(track(pts), 7_000).powerW).toBe(155);
  });

  it('全部是 null：回 null，不補 0', () => {
    const pts = [pt(0, 0), pt(1000, 10), pt(2000, 20), pt(3000, 30)];
    expect(trailingAveragePower(track(pts), 3000)).toEqual({ powerW: null, estimated: false });
  });

  it('只有部分區段有功率：只平均有資料的部分', () => {
    const pts = [pt(0, 0, 100), pt(1000, 10, 100), pt(2000, 20, null), pt(3000, 30, null), pt(4000, 40, null)];
    // t = 3 s 視窗 [0,3]：0–1 s 兩端 100（1 s）；1–2 s 只有前端有值（100，在 2 秒內）→ 1 s；2–3 s 全 null 不算 → 100
    const r = trailingAveragePower(track(pts), 3000);
    expect(r.powerW).toBe(100);
  });

  it('有資料不到 1 秒或超出範圍：null', () => {
    const pts = [pt(0, 0, 100), pt(5_000, 50, 100)];
    expect(trailingAveragePower(track(pts), 500).powerW).toBeNull();
    expect(trailingAveragePower(track(pts), 9_000).powerW).toBeNull();
  });
});
