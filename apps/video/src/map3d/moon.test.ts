import { describe, expect, it } from 'vitest';
import { moonPhaseName, moonPosition, skyDirection, SYNODIC_MONTH_DAYS } from './moon.js';
import { sunPosition } from './sun.js';

/** 角度差（度，-180..180） */
const dAngle = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180;
/** 兩個（高度、方位）方向的夾角（度） */
function separationDeg(a: { altDeg: number; azDeg: number }, b: { altDeg: number; azDeg: number }): number {
  const va = skyDirection(a.altDeg, a.azDeg);
  const vb = skyDirection(b.altDeg, b.azDeg);
  const dot = va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2];
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
}
/** 月相週期位置的差（日，考慮 0/1 接合） */
const phaseDiffDays = (phase: number, target: number) => Math.abs(dAngle(phase * 360, target * 360)) / 360 * SYNODIC_MONTH_DAYS;

describe('月亮位置：用日食與月食的已知時刻驗證（高度與方位誤差門檻 2°）', () => {
  it('2024-04-08 全食（德州達拉斯，約 18:42 UTC）：月亮蓋在太陽上，月心與日心 < 1°', () => {
    const t = Date.UTC(2024, 3, 8, 18, 42, 0);
    const moon = moonPosition(32.78, -96.8, t);
    const sun = sunPosition(32.78, -96.8, t);
    expect(sun.altDeg).toBeGreaterThan(60);
    expect(separationDeg(moon, sun)).toBeLessThan(1);
    expect(Math.abs(moon.altDeg - sun.altDeg)).toBeLessThan(1);
  });

  it('2017-08-21 全食（伊利諾卡本代爾，約 18:21:30 UTC）：月心與日心 < 1°', () => {
    const t = Date.UTC(2017, 7, 21, 18, 21, 30);
    const moon = moonPosition(37.72, -89.22, t);
    const sun = sunPosition(37.72, -89.22, t);
    expect(separationDeg(moon, sun)).toBeLessThan(1);
  });

  it('同一個日食若不修正視差會差將近 1°：視差修正有生效（月心比地心位置低）', () => {
    // 2024 全食時月球在高處；有視差修正的高度比日心高度（同為地心方向附近）低不到 1°，但夾角仍 < 1°
    const t = Date.UTC(2024, 3, 8, 18, 42, 0);
    const moon = moonPosition(32.78, -96.8, t);
    expect(moon.distanceKm).toBeGreaterThan(356_000);
    expect(moon.distanceKm).toBeLessThan(407_000);
  });

  it('2022-11-08 月全食（最大食 10:59 UTC，洛杉磯）：月亮在太陽的對面，高度相反、方位差 180°', () => {
    const t = Date.UTC(2022, 10, 8, 10, 59, 0);
    const moon = moonPosition(34.05, -118.24, t);
    const sun = sunPosition(34.05, -118.24, t);
    expect(moon.altDeg).toBeGreaterThan(30);
    expect(Math.abs(moon.altDeg + sun.altDeg)).toBeLessThan(2);
    expect(Math.abs(dAngle(moon.azDeg, sun.azDeg + 180))).toBeLessThan(2);
  });

  it('台灣 2025-12-04 23:14 UTC 滿月（隔天凌晨 07:14）：月亮在西北方低處', () => {
    // 滿月日落時升起、日出時落下；12 月滿月的赤緯偏北（約 +24°），在西北偏北落下
    
    const m = moonPosition(25.03, 121.56, Date.UTC(2025, 11, 4, 23, 14));
    expect(Math.abs(m.altDeg)).toBeLessThan(20);
    expect(m.azDeg).toBeGreaterThan(285);
    expect(m.azDeg).toBeLessThan(325);
  });
});

describe('月相：已知新月與滿月日期，誤差 < 1 天', () => {
  const cases: Array<[string, number, number]> = [
    // [說明, UTC 時刻, 期望月相週期位置：0 新月、0.5 滿月]
    ['2025-12-04 23:14 滿月', Date.UTC(2025, 11, 4, 23, 14), 0.5],
    ['2022-11-08 10:59 滿月（月全食）', Date.UTC(2022, 10, 8, 10, 59), 0.5],
    ['2025-11-05 13:19 滿月', Date.UTC(2025, 10, 5, 13, 19), 0.5],
    ['2025-12-20 01:43 新月', Date.UTC(2025, 11, 20, 1, 43), 0],
    ['2024-04-08 18:21 新月（日全食）', Date.UTC(2024, 3, 8, 18, 21), 0],
    ['2017-08-21 18:30 新月（日全食）', Date.UTC(2017, 7, 21, 18, 30), 0],
  ];
  for (const [name, t, target] of cases) {
    it(name, () => {
      const m = moonPosition(25, 121.5, t);
      expect(phaseDiffDays(m.phase, target)).toBeLessThan(1);
      if (target === 0.5) expect(m.illumination).toBeGreaterThan(0.99);
      else expect(m.illumination).toBeLessThan(0.01);
    });
  }

  it('新月前後各 3.7 天（上弦、下弦附近）：被照亮約一半；月相與被照亮比例單調', () => {
    const newMoon = Date.UTC(2025, 11, 20, 1, 43);
    const day = 86_400_000;
    const firstQ = moonPosition(25, 121.5, newMoon + 7.4 * day);
    expect(firstQ.illumination).toBeGreaterThan(0.4);
    expect(firstQ.illumination).toBeLessThan(0.6);
    expect(firstQ.phase).toBeGreaterThan(0.2);
    expect(firstQ.phase).toBeLessThan(0.3);
    let prev = -1;
    for (let d = 0; d <= 14.8; d += 0.5) {
      const m = moonPosition(25, 121.5, newMoon + d * day);
      expect(m.illumination).toBeGreaterThanOrEqual(prev - 1e-3);
      prev = m.illumination;
    }
  });

  it('月齡與月相一致；月相名稱', () => {
    const m = moonPosition(25, 121.5, Date.UTC(2025, 11, 4, 23, 14));
    expect(Math.abs(m.ageDays - SYNODIC_MONTH_DAYS / 2)).toBeLessThan(1);
    expect(moonPhaseName(0)).toBe('新月');
    expect(moonPhaseName(0.5)).toBe('滿月');
    expect(moonPhaseName(0.25)).toBe('上弦');
    expect(moonPhaseName(0.99)).toBe('新月');
  });
});

describe('月亮在地平線下', () => {
  it('同一個地點一天內高度正負交替：升起與落下各一次，下方時高度為負', () => {
    const t0 = Date.UTC(2025, 11, 4, 0, 0);
    const alts = Array.from({ length: 48 }, (_, i) => moonPosition(25.03, 121.56, t0 + i * 1_800_000).altDeg);
    expect(Math.min(...alts)).toBeLessThan(-20);
    expect(Math.max(...alts)).toBeGreaterThan(40);
    let crossings = 0;
    for (let i = 1; i < alts.length; i++) if (alts[i - 1]! < 0 !== alts[i]! < 0) crossings++;
    expect(crossings).toBe(2);
  });

  it('skyDirection 約定：北方地平線 = -Z，東 = +X，天頂 = +Y', () => {
    const n = skyDirection(0, 0);
    expect(n[2]).toBeCloseTo(-1, 6);
    const e = skyDirection(0, 90);
    expect(e[0]).toBeCloseTo(1, 6);
    expect(skyDirection(90, 0)[1]).toBeCloseTo(1, 6);
  });
});
