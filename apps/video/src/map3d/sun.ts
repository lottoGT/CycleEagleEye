/**
 * 太陽位置與地圖配色（純函式）。
 * 配色規則（recapMap3d.ts）：太陽高度 ≥ RECAP_MAP_DAY_SUN_ALT_DEG 為白天、≤ RECAP_MAP_NIGHT_SUN_ALT_DEG 為夜景，
 * 中間為黃昏，介於其間時平滑混合；每個影片時刻依對應的活動時間與路線位置計算。
 */
import {
  RECAP_MAP_DAY_SUN_ALT_DEG,
  RECAP_MAP_NIGHT_SUN_ALT_DEG,
  type RecapMapPalette,
} from '@cgel/shared';
import { skyDirection, type MoonState } from './moon.js';

const RAD = Math.PI / 180;

/** NOAA 簡化公式：太陽高度角與方位角（度，方位從正北順時針），誤差約 0.01–0.1°，足夠做配色 */
export function sunPosition(latDeg: number, lngDeg: number, epochMs: number): { altDeg: number; azDeg: number } {
  const jd = epochMs / 86_400_000 + 2_440_587.5;
  const n = jd - 2_451_545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 4e-7 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (280.46061837 + 360.98564736629 * n) % 360;
  const hourAngle = (gmst + lngDeg) * RAD - ra;
  const lat = latDeg * RAD;
  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hourAngle);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const az = Math.atan2(-Math.sin(hourAngle), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(hourAngle));
  return { altDeg: alt / RAD, azDeg: (((az / RAD) % 360) + 360) % 360 };
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 離散分類：給測試與標示用；畫面用 paletteWeights 平滑混合 */
export function classifyPalette(sunAltDeg: number): RecapMapPalette {
  if (sunAltDeg >= RECAP_MAP_DAY_SUN_ALT_DEG) return 'day';
  if (sunAltDeg <= RECAP_MAP_NIGHT_SUN_ALT_DEG) return 'night';
  return 'dusk';
}

export interface PaletteWeights {
  day: number;
  dusk: number;
  night: number;
}

/** 三種配色的混合權重（總和為 1）：太陽高度越過門檻時平滑過渡，不會突然跳色 */
export function paletteWeights(sunAltDeg: number): PaletteWeights {
  const s = smoothstep(RECAP_MAP_NIGHT_SUN_ALT_DEG, RECAP_MAP_DAY_SUN_ALT_DEG, sunAltDeg);
  const day = s * s;
  const night = (1 - s) * (1 - s);
  return { day, night, dusk: 1 - day - night };
}

type Rgb = [number, number, number];

const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function blend3(w: PaletteWeights, day: Rgb, dusk: Rgb, night: Rgb): Rgb {
  return [
    day[0] * w.day + dusk[0] * w.dusk + night[0] * w.night,
    day[1] * w.day + dusk[1] * w.dusk + night[1] * w.night,
    day[2] * w.day + dusk[2] * w.dusk + night[2] * w.night,
  ];
}

/** 月亮的畫面參數（T-20261202-01 A）：真實的方位、高度與月相；地平線下 up = false，天空不畫 */
export interface MoonLook {
  altDeg: number;
  azDeg: number;
  /** 月相週期位置 0..1（0 新月、0.5 滿月） */
  phase: number;
  /** 被照亮的比例 0..1 */
  illumination: number;
  /** 在地平線上（高度 > 0）才畫 */
  up: boolean;
  /** 月亮的方向單位向量（世界座標：+X 東、+Y 上、-Z 北） */
  dir: [number, number, number];
  /** 月光強度 0..1：被照亮比例 × 高度（地平線上 0、18° 以上全額）；地平線下為 0。夜景權重由著色器再乘 */
  light: number;
}

export interface Map3dLook {
  weights: PaletteWeights;
  palette: RecapMapPalette;
  sunAltDeg: number;
  /** 指向光源的單位向量（世界座標：+X 東、+Y 上、-Z 北） */
  lightDir: [number, number, number];
  lightColor: Rgb;
  ambientColor: Rgb;
  fogColor: Rgb;
  /** 0 白天 … 1 夜景（著色器用：夜景窗光、發光軌跡增強） */
  night: number;
  dusk: number;
  /** 太陽的真實方向（含地平線下；月相的明暗面朝它）：世界座標單位向量 */
  sunDir: [number, number, number];
  /** 月亮；呼叫端沒算（沒給月亮狀態）為 null，天空就不畫月亮、地面沒有月光 */
  moon: MoonLook | null;
}

/** 月亮高度 → 月光強度的門檻：地平線上 0 度為 0，這個高度以上為 1 */
export const MOONLIGHT_FULL_ALT_DEG = 18;

export function moonLookOf(moon: MoonState): MoonLook {
  const up = moon.altDeg > 0;
  const lift = smoothstep(0, MOONLIGHT_FULL_ALT_DEG, moon.altDeg);
  return {
    altDeg: moon.altDeg,
    azDeg: moon.azDeg,
    phase: moon.phase,
    illumination: moon.illumination,
    up,
    dir: skyDirection(moon.altDeg, moon.azDeg),
    light: up ? moon.illumination * lift : 0,
  };
}

/** 由太陽高度與方位（與選填的月亮）算出該格的光線與霧色 */
export function evaluateLook(sunAltDeg: number, sunAzDeg: number, moonState?: MoonState): Map3dLook {
  const weights = paletteWeights(sunAltDeg);
  // 白天與黃昏用真實太陽方向（高度至少抬到 14°，避免長影與全黑面）；夜景用固定的月光方向
  const altUse = Math.max(14, sunAltDeg) * RAD;
  const az = sunAzDeg * RAD;
  const sunDir: Rgb = [Math.sin(az) * Math.cos(altUse), Math.sin(altUse), -Math.cos(az) * Math.cos(altUse)];
  // 夜景的光源：月亮在地平線上就用它的真實方向（高度至少抬到 20°，避免全黑面），否則沿用固定的月光方向
  const moon = moonState ? moonLookOf(moonState) : null;
  const fixedMoonDir: Rgb = [-0.35, 0.78, -0.52];
  const moonDir: Rgb = moon && moon.up ? mix3(fixedMoonDir, skyDirection(Math.max(20, moon.altDeg), moon.azDeg), moon.light) : fixedMoonDir;
  const lightDirRaw = mix3(sunDir, moonDir, weights.night);
  const len = Math.hypot(...lightDirRaw) || 1;
  const lightDir: Rgb = [lightDirRaw[0] / len, lightDirRaw[1] / len, lightDirRaw[2] / len];
  return {
    weights,
    palette: classifyPalette(sunAltDeg),
    sunAltDeg,
    lightDir,
    lightColor: blend3(weights, [1.0, 0.97, 0.9], [1.0, 0.62, 0.38], [0.45, 0.5, 0.85]),
    ambientColor: blend3(weights, [0.62, 0.68, 0.78], [0.5, 0.45, 0.55], [0.2, 0.22, 0.36]),
    fogColor: blend3(weights, [0.78, 0.86, 0.94], [0.93, 0.62, 0.5], [0.10, 0.12, 0.27]),
    night: weights.night + weights.dusk * 0.35,
    dusk: weights.dusk,
    sunDir: skyDirection(sunAltDeg, sunAzDeg),
    moon,
  };
}

/** 局部座標（+X 東、-Z 北）轉經緯度，用來取路線位置的太陽高度 */
export function localToLatLng(
  x: number,
  z: number,
  origin: { originLat: number; originLng: number; metersPerDegLat: number; metersPerDegLng: number },
): { lat: number; lng: number } {
  return { lat: origin.originLat - z / origin.metersPerDegLat, lng: origin.originLng + x / origin.metersPerDegLng };
}
