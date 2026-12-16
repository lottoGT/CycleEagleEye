import { describe, expect, it } from 'vitest';
import { RECAP_MAP_DAY_SUN_ALT_DEG, RECAP_MAP_NIGHT_SUN_ALT_DEG } from '@cgel/shared';
import { classifyPalette, evaluateLook, localToLatLng, paletteWeights, sunPosition } from './sun.js';

const TAIPEI = { lat: 25.03, lng: 121.56 };
/** 台灣時間 hh:mm → UTC epoch（日期 2026-11-27） */
const tw = (h: number, m = 0) => Date.UTC(2026, 10, 27, h - 8, m);

describe('太陽位置', () => {
  it('台北 11/27 正午太陽高度約 44°，方位偏南；夜晚為負', () => {
    const noon = sunPosition(TAIPEI.lat, TAIPEI.lng, tw(11, 50));
    expect(noon.altDeg).toBeGreaterThan(41);
    expect(noon.altDeg).toBeLessThan(47);
    expect(noon.azDeg).toBeGreaterThan(150);
    expect(noon.azDeg).toBeLessThan(210);
    expect(sunPosition(TAIPEI.lat, TAIPEI.lng, tw(23)).altDeg).toBeLessThan(-30);
  });

  it('日落時段高度由正轉負：17:00 還在地平線附近、18:30 已進夜景範圍', () => {
    const a = sunPosition(TAIPEI.lat, TAIPEI.lng, tw(17, 0)).altDeg;
    const b = sunPosition(TAIPEI.lat, TAIPEI.lng, tw(18, 30)).altDeg;
    expect(a).toBeGreaterThan(-3);
    expect(a).toBeLessThan(6);
    expect(b).toBeLessThan(RECAP_MAP_NIGHT_SUN_ALT_DEG);
  });

  it('同一時刻東邊的路線位置，太陽比西邊高（路線位置影響配色）', () => {
    const t = tw(17, 10);
    const east = sunPosition(24.0, 122.0, t).altDeg;
    const west = sunPosition(24.0, 120.0, t).altDeg;
    expect(west).toBeGreaterThan(east);
  });
});

describe('配色門檻與混合', () => {
  it('依契約門檻分類', () => {
    expect(classifyPalette(RECAP_MAP_DAY_SUN_ALT_DEG)).toBe('day');
    expect(classifyPalette(40)).toBe('day');
    expect(classifyPalette(RECAP_MAP_NIGHT_SUN_ALT_DEG)).toBe('night');
    expect(classifyPalette(-20)).toBe('night');
    expect(classifyPalette(0)).toBe('dusk');
  });

  it('權重總和為 1；門檻外是純白天或純夜景；兩者之間單調平滑混合', () => {
    for (const alt of [-30, -6, -3, 0, 3, 6, 40]) {
      const w = paletteWeights(alt);
      expect(w.day + w.dusk + w.night).toBeCloseTo(1, 10);
      expect(w.day).toBeGreaterThanOrEqual(0);
      expect(w.night).toBeGreaterThanOrEqual(0);
      expect(w.dusk).toBeGreaterThanOrEqual(0);
    }
    expect(paletteWeights(RECAP_MAP_DAY_SUN_ALT_DEG)).toMatchObject({ day: 1, dusk: 0, night: 0 });
    expect(paletteWeights(RECAP_MAP_NIGHT_SUN_ALT_DEG)).toMatchObject({ day: 0, dusk: 0, night: 1 });
    let prevNight = -1;
    let prevDay = 2;
    for (let alt = 10; alt >= -10; alt -= 0.5) {
      const w = paletteWeights(alt);
      expect(w.night).toBeGreaterThanOrEqual(prevNight - 1e-12);
      expect(w.day).toBeLessThanOrEqual(prevDay + 1e-12);
      prevNight = w.night;
      prevDay = w.day;
    }
    // 黃昏在 0° 附近最強
    expect(paletteWeights(0).dusk).toBeGreaterThan(paletteWeights(4).dusk);
    expect(paletteWeights(0).dusk).toBeGreaterThan(paletteWeights(-4).dusk);
  });

  it('白天配色亮、夜景暗；中間的霧色在兩者之間，沒有跳變', () => {
    const day = evaluateLook(40, 180);
    const night = evaluateLook(-30, 0);
    const lum = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    expect(lum(day.fogColor)).toBeGreaterThan(0.7);
    expect(lum(night.fogColor)).toBeLessThan(0.15);
    expect(day.night).toBeCloseTo(0, 5);
    expect(night.night).toBeCloseTo(1, 5);
    let prev = lum(day.fogColor);
    for (let alt = 6; alt >= -6; alt -= 0.25) {
      const l = lum(evaluateLook(alt, 270).fogColor);
      expect(Math.abs(l - prev)).toBeLessThan(0.08);
      prev = l;
    }
    expect(Math.hypot(...day.lightDir)).toBeCloseTo(1, 6);
    expect(night.lightDir[1]).toBeGreaterThan(0.5);
  });

  it('localToLatLng 與地圖座標約定一致（+X 東、-Z 北）', () => {
    const origin = { originLat: 25, originLng: 121, metersPerDegLat: 111_320, metersPerDegLng: 100_000 };
    expect(localToLatLng(0, 0, origin)).toEqual({ lat: 25, lng: 121 });
    const p = localToLatLng(1000, -2000, origin);
    expect(p.lat).toBeCloseTo(25 + 2000 / 111_320, 8);
    expect(p.lng).toBeCloseTo(121.01, 8);
  });
});
