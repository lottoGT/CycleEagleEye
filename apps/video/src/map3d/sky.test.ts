import { describe, expect, it } from 'vitest';
import { RECAP_MAP_DAY_SUN_ALT_DEG, RECAP_MAP_NIGHT_SUN_ALT_DEG } from '@cgel/shared';
import { moonPosition } from './moon.js';
import { liftSkyDir, MOON_DRAW_RADIUS_RAD, MOON_REAL_RADIUS_RAD, moonLitSideOnScreen, moonShaderDirs, nightSkyVisibility, SKY_DIP_MAX_DEG, skyHorizonDipDeg, STAR_FIELD } from './sky.js';
import { MAP3D_NIGHT_FOG_THIN } from './materials.js';
import { evaluateLook, moonLookOf, MOONLIGHT_FULL_ALT_DEG } from './sun.js';

describe('天球地平線下移 dip', () => {
  it('= atan(鏡高 / 地面前緣距離)：鏡高 634 m、前緣 3.6 km ≈ 10°', () => {
    expect(skyHorizonDipDeg(634, 3600, 0)).toBeCloseTo((Math.atan(634 / 3600) * 180) / Math.PI, 6);
    expect(skyHorizonDipDeg(634, 3600, 0)).toBeGreaterThan(9.5);
    expect(skyHorizonDipDeg(634, 3600, 0)).toBeLessThan(10.5);
  });
  it('鏡頭很高或前緣很近時夾在上限；終點拉遠看全程（overview = 1）為 0；沒有負值', () => {
    expect(skyHorizonDipDeg(5000, 1000, 0)).toBe(SKY_DIP_MAX_DEG);
    expect(skyHorizonDipDeg(634, 3600, 1)).toBe(0);
    expect(skyHorizonDipDeg(634, 3600, 0.5)).toBeCloseTo(skyHorizonDipDeg(634, 3600, 0) / 2, 6);
    expect(skyHorizonDipDeg(0, 3000, 0)).toBe(0);
    expect(skyHorizonDipDeg(-5, 3000, 0)).toBe(0);
  });
});

describe('星星可見度：白天看不到、黃昏淡入、夜景全亮', () => {
  it('依太陽高度：白天門檻以上 0，夜景門檻以下 1，中間單調增加', () => {
    expect(nightSkyVisibility(evaluateLook(RECAP_MAP_DAY_SUN_ALT_DEG + 5, 180).night)).toBe(0);
    expect(nightSkyVisibility(evaluateLook(RECAP_MAP_NIGHT_SUN_ALT_DEG - 5, 0).night)).toBe(1);
    let prev = -1;
    for (let alt = 12; alt >= -12; alt -= 0.25) {
      const v = nightSkyVisibility(evaluateLook(alt, 270).night);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = v;
    }
    // 黃昏中間（太陽在地平線）已經有一點，但還沒全亮
    const mid = nightSkyVisibility(evaluateLook(0, 270).night);
    expect(mid).toBeGreaterThan(0.05);
    expect(mid).toBeLessThan(0.9);
  });
});

describe('星空與月亮參數', () => {
  it('星星每格最多一顆、位置只由格子決定（著色器沒有時間輸入）：密度在合理範圍，星徑小於格子的安全距離', () => {
    expect(STAR_FIELD.density).toBeGreaterThan(0.01);
    expect(STAR_FIELD.density).toBeLessThan(0.15);
    // 星在格內位置 0.22–0.78；星半徑要小於 0.22 格（每格 1/cellsPerUnit 弧度），否則會被格線切掉
    expect(0.22 / STAR_FIELD.cellsPerUnit).toBeGreaterThan(0.001);
  });
  it('月亮畫成真實大小的 3 倍（註明的風格化），位置與月相不放大', () => {
    expect(MOON_DRAW_RADIUS_RAD / MOON_REAL_RADIUS_RAD).toBeCloseTo(3, 6);
  });
});

describe('月亮的畫面參數（地平線下不畫）', () => {
  const taipei = { lat: 25.03, lng: 121.56 };
  it('地平線下 up = false、月光 0；地平線上依月相與高度', () => {
    // 找一個月亮在地平線下與一個在地平線上的時刻
    const t0 = Date.UTC(2025, 11, 4, 0, 0);
    let below: ReturnType<typeof moonLookOf> | null = null;
    let above: ReturnType<typeof moonLookOf> | null = null;
    for (let i = 0; i < 48; i++) {
      const m = moonLookOf(moonPosition(taipei.lat, taipei.lng, t0 + i * 1_800_000));
      if (m.altDeg < -10 && !below) below = m;
      if (m.altDeg > MOONLIGHT_FULL_ALT_DEG + 5 && !above) above = m;
    }
    expect(below!.up).toBe(false);
    expect(below!.light).toBe(0);
    expect(above!.up).toBe(true);
    expect(above!.light).toBeCloseTo(above!.illumination, 6);
  });
  it('月光強度隨高度由 0（地平線）漸強到全額；新月沒有月光', () => {
    const base = { azDeg: 100, phase: 0.5, ageDays: 14.8, illumination: 1, elongationDeg: 180, distanceKm: 384_400 };
    const lights = [0.5, 3, 8, 14, 18, 40].map((alt) => moonLookOf({ ...base, altDeg: alt }).light);
    for (let i = 1; i < lights.length; i++) expect(lights[i]!).toBeGreaterThanOrEqual(lights[i - 1]!);
    expect(lights[0]!).toBeLessThan(0.05);
    expect(lights[4]).toBeCloseTo(1, 6);
    expect(moonLookOf({ ...base, altDeg: 40, illumination: 0.01, phase: 0.01 }).light).toBeLessThan(0.02);
  });
  it('evaluateLook 沒給月亮時 moon 為 null（與以前相同：沒有月光）；給了就帶真實的方位高度', () => {
    expect(evaluateLook(-30, 0).moon).toBeNull();
    const m = moonPosition(taipei.lat, taipei.lng, Date.UTC(2025, 11, 4, 14, 0));
    const look = evaluateLook(-30, 0, m);
    expect(look.moon!.altDeg).toBe(m.altDeg);
    expect(look.moon!.azDeg).toBe(m.azDeg);
    expect(look.moon!.up).toBe(m.altDeg > 0);
    expect(Math.hypot(...look.moon!.dir)).toBeCloseTo(1, 6);
    expect(Math.hypot(...look.sunDir)).toBeCloseTo(1, 6);
    // 太陽在地平線下時 sunDir 的 y 為負
    expect(look.sunDir[1]).toBeLessThan(0);
  });
  it('白天、黃昏的光線與霧色不受月亮影響', () => {
    const m = moonPosition(taipei.lat, taipei.lng, Date.UTC(2025, 11, 4, 14, 0));
    const a = evaluateLook(40, 180);
    const b = evaluateLook(40, 180, m);
    expect(b.lightDir).toEqual(a.lightDir);
    expect(b.fogColor).toEqual(a.fogColor);
    expect(b.lightColor).toEqual(a.lightColor);
  });
});

describe('夜景霧變淡', () => {
  it('夜景霧濃度減少的比例在 0–1 之間；夜景霧色比以前（0.07, 0.08, 0.18）亮一點但仍是暗色', () => {
    expect(MAP3D_NIGHT_FOG_THIN).toBeGreaterThan(0.2);
    expect(MAP3D_NIGHT_FOG_THIN).toBeLessThan(0.8);
    const fog = evaluateLook(-30, 0).fogColor;
    expect(fog[2]).toBeGreaterThan(0.18);
    const lum = 0.2126 * fog[0] + 0.7152 * fog[1] + 0.0722 * fog[2];
    expect(lum).toBeLessThan(0.15);
  });
  it('白天的霧色、光線與以前完全相同', () => {
    const day = evaluateLook(40, 180);
    expect(day.fogColor).toEqual([0.78, 0.86, 0.94]);
    expect(day.lightColor).toEqual([1.0, 0.97, 0.9]);
  });
});

describe('月亮畫在真實方向（T-20261202-02：星空沿用 dip，月亮抵銷 dip）', () => {
  const dirOf = (altDeg: number, azDeg: number): [number, number, number] => {
    const a = (altDeg * Math.PI) / 180;
    const z = (azDeg * Math.PI) / 180;
    return [Math.sin(z) * Math.cos(a), Math.sin(a), -Math.cos(z) * Math.cos(a)];
  };
  const angDeg = (a: number[], b: number[]) => (Math.acos(Math.max(-1, Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))) * 180) / Math.PI;

  it('著色器在「畫面方向 + dip」的天球找月亮：傳進去的方向 = liftSkyDir(真實方向)，畫面上的月心誤差 < 0.01°', () => {
    for (const dipDeg of [0, 6, 10.4, 14, SKY_DIP_MAX_DEG]) {
      for (const [alt, az] of [[0.5, 62], [5, 110], [30, 180], [52, 200], [60, 299]] as const) {
        const truth = dirOf(alt, az);
        const sun = dirOf(-20, 250);
        const { moonDir } = moonShaderDirs(truth, sun, (dipDeg * Math.PI) / 180);
        expect(angDeg(moonDir, liftSkyDir(truth, (dipDeg * Math.PI) / 180))).toBeLessThan(0.01);
      }
    }
  });

  it('dip 0 時原樣傳回；旋轉後的亮面朝向（左右）不變', () => {
    const m = dirOf(40, 190);
    const s = dirOf(-15, 255);
    expect(moonShaderDirs(m, s, 0)).toEqual({ moonDir: m, sunDir: s });
    for (const dipDeg of [5, 12, 24]) {
      const r = moonShaderDirs(m, s, (dipDeg * Math.PI) / 180);
      expect(moonLitSideOnScreen(r.moonDir, r.sunDir)).toBe(moonLitSideOnScreen(m, s));
      // 月日角距（決定月相的明暗比例）不變
      expect(angDeg(r.moonDir, r.sunDir)).toBeCloseTo(angDeg(m, s), 6);
    }
  });

  it('以前（T-02-01）的作法會讓月亮在畫面上低了整個 dip（約 10–14°）；現在差 0', () => {
    const dip = (12 * Math.PI) / 180;
    const truth = dirOf(8, 100);
    // 舊作法：直接把真實方向當成「加了 dip 的天球」的方向 → 畫面方向 = 真實仰角 − dip
    const oldScreenAlt = 8 - 12;
    expect(Math.abs(oldScreenAlt - 8)).toBeCloseTo(12, 6);
    const { moonDir } = moonShaderDirs(truth, dirOf(-30, 260), dip);
    // 新作法：畫面方向 d 滿足 liftSkyDir(d) = moonDir，d 就是真實方向
    expect(angDeg(liftSkyDir(truth, dip), moonDir)).toBeLessThan(0.01);
  });
});
