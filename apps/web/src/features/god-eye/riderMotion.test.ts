import { describe, expect, it } from 'vitest';
import { RiderMotion, type ViewerRider } from './riderMotion.js';

const rider = (lat: number, headingDeg: number | null = 0): ViewerRider => ({
  id: 'r1',
  color: '#f00',
  lat,
  lng: 121,
  eleM: 100,
  headingDeg,
});

describe('RiderMotion', () => {
  it('第一次出現直接就位', () => {
    const m = new RiderMotion();
    m.update([rider(24)], 0);
    expect(m.sample('r1', 0)?.lat).toBe(24);
  });

  it('兩次更新之間平滑內插，不瞬移', () => {
    const m = new RiderMotion();
    m.update([rider(24)], 0);
    m.update([rider(24.001)], 1000); // 第一個間隔 1 秒
    expect(m.sample('r1', 1000)!.lat).toBeCloseTo(24, 9);
    expect(m.sample('r1', 1500)!.lat).toBeCloseTo(24.0005, 9);
    expect(m.sample('r1', 2000)!.lat).toBeCloseTo(24.001, 9);
    expect(m.sample('r1', 9000)!.lat).toBeCloseTo(24.001, 9);
  });

  it('中途收到新位置時從畫面上的位置接續，不會倒退', () => {
    const m = new RiderMotion();
    m.update([rider(24)], 0);
    m.update([rider(24.001)], 1000);
    const mid = m.sample('r1', 1500)!.lat;
    m.update([rider(24.002)], 1500);
    expect(m.sample('r1', 1500)!.lat).toBeCloseTo(mid, 9);
    expect(m.sample('r1', 1600)!.lat).toBeGreaterThan(mid);
  });

  it('方位走最短轉角', () => {
    const m = new RiderMotion();
    m.update([rider(24, 350)], 0);
    m.update([rider(24.0001, 10)], 1000);
    expect(m.sample('r1', 1500)!.headingDeg).toBeCloseTo(0, 6);
  });

  it('距離過大視為跳轉，直接就位', () => {
    const m = new RiderMotion();
    m.update([rider(24)], 0);
    m.update([rider(24.5)], 1000);
    expect(m.sample('r1', 1000)!.lat).toBe(24.5);
  });

  it('從清單消失的車手被移除', () => {
    const m = new RiderMotion();
    m.update([rider(24)], 0);
    m.update([], 100);
    expect(m.sample('r1', 100)).toBeNull();
    expect(m.ids()).toEqual([]);
  });
});
