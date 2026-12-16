/**
 * 四種天氣（sunny / cloudy / rain / windy）的手繪動畫風景色盤與確定性粒子／積雲／太陽計算（全為 frame 純函式）。
 */
import { createRng } from './prng.js';
import type { ToonWeather } from './types.js';

export interface WeatherPalette {
  label: string;
  skyZenith: string;
  skyMid: string;
  skyHorizon: string;
  fogColor: string;
  distantFogColor: string;
  sunLightColor: string;
  sunLightIntensity: number;
  ambientColor: string;
  ambientIntensity: number;
  /** 3D 天空太陽可見度（0 = 雲層遮蔽，1 = 晴朗可見） */
  sunVisible: number;
  /** 乘在地形與草木上的色調係數 */
  terrainTint: [number, number, number];
  /** 道路明度係數（雨天濕滑變深） */
  roadDarken: number;
  /** 積雲亮面（陽光暖白／陰天灰白） */
  cloudColor: string;
  /** 積雲中調 */
  cloudMidColor: string;
  /** 積雲暗面（晴天柔藍灰／陰雨深藍灰） */
  cloudShadowColor: string;
  cloudCount: number;
  cloudSpeedMultiplier: number;
  cloudScaleMultiplier: number;
  /** 草葉擺動振幅倍率（大風天氣大幅增強草浪） */
  windStrength: number;
  /** 草浪波速倍率 */
  windSpeed: number;
}

export const WEATHER_PALETTES: Record<ToonWeather, WeatherPalette> = {
  sunny: {
    label: '晴天',
    skyZenith: '#1e72cf',
    skyMid: '#4ba3ec',
    skyHorizon: '#c2e4f8',
    fogColor: '#9fd0ef',
    distantFogColor: '#b7dff6',
    sunLightColor: '#fff5d6',
    sunLightIntensity: 1.6,
    ambientColor: '#8cbbe8',
    ambientIntensity: 0.78,
    sunVisible: 1.0,
    terrainTint: [1.03, 1.04, 0.96],
    roadDarken: 1.0,
    cloudColor: '#fffdf7',
    cloudMidColor: '#dce9f6',
    cloudShadowColor: '#8ba6ce',
    cloudCount: 22,
    cloudSpeedMultiplier: 1.0,
    cloudScaleMultiplier: 1.0,
    windStrength: 0.55,
    windSpeed: 1.15,
  },
  cloudy: {
    label: '陰天',
    skyZenith: '#6d7f90',
    skyMid: '#98a7b4',
    skyHorizon: '#c5cfd8',
    fogColor: '#aebbc7',
    distantFogColor: '#bec9d3',
    sunLightColor: '#d7e1ea',
    sunLightIntensity: 0.9,
    ambientColor: '#94a6b8',
    ambientIntensity: 0.78,
    sunVisible: 0.0,
    terrainTint: [0.76, 0.80, 0.85],
    roadDarken: 0.84,
    cloudColor: '#b5c1cc',
    cloudMidColor: '#7b8b9b',
    cloudShadowColor: '#485768',
    cloudCount: 24,
    cloudSpeedMultiplier: 1.35,
    cloudScaleMultiplier: 1.15,
    windStrength: 0.65,
    windSpeed: 1.3,
  },
  rain: {
    label: '下雨',
    skyZenith: '#4f6273',
    skyMid: '#748798',
    skyHorizon: '#9eaeb9',
    fogColor: '#8899a8',
    distantFogColor: '#98a8b5',
    sunLightColor: '#b9cad8',
    sunLightIntensity: 0.74,
    ambientColor: '#7a90a3',
    ambientIntensity: 0.72,
    sunVisible: 0.0,
    terrainTint: [0.62, 0.69, 0.77],
    roadDarken: 0.56,
    cloudColor: '#97a7b5',
    cloudMidColor: '#617282',
    cloudShadowColor: '#364554',
    cloudCount: 26,
    cloudSpeedMultiplier: 1.6,
    cloudScaleMultiplier: 1.2,
    windStrength: 0.9,
    windSpeed: 1.75,
  },
  windy: {
    label: '大風',
    skyZenith: '#2177cf',
    skyMid: '#56aaec',
    skyHorizon: '#c5e6f8',
    fogColor: '#a2d2ef',
    distantFogColor: '#bae0f6',
    sunLightColor: '#fff4d4',
    sunLightIntensity: 1.48,
    ambientColor: '#90bee8',
    ambientIntensity: 0.76,
    sunVisible: 0.82,
    terrainTint: [0.98, 1.02, 0.98],
    roadDarken: 0.96,
    cloudColor: '#fbfdff',
    cloudMidColor: '#d5e5f4',
    cloudShadowColor: '#849fc6',
    cloudCount: 26,
    cloudSpeedMultiplier: 4.4,
    cloudScaleMultiplier: 1.12,
    windStrength: 1.65,
    windSpeed: 2.7,
  },
};

export function getWeatherPalette(weather: ToonWeather): WeatherPalette {
  return WEATHER_PALETTES[weather];
}

export interface SunState {
  rotationDeg: number;
  pulseScale: number;
  glowOpacity: number;
}

/** 晴天 3D 太陽的柔和光暈脈動（純函式） */
export function computeSunState(frame: number, fps = 30): SunState {
  const t = frame / fps;
  return {
    rotationDeg: (t * 8) % 360,
    pulseScale: 1 + Math.sin(t * 2.0) * 0.04,
    glowOpacity: 0.48 + Math.sin(t * 2.0 + 0.6) * 0.08,
  };
}

export interface CloudInstance {
  id: number;
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  seed: number;
  /** 0 = 高空巨型積雲塔，1 = 遠山腰蓬鬆雲帶 */
  layer: 0 | 1;
}

/**
 * 計算巨大蓬鬆積雲的 3D 位置（純函式，大風模式雲移動速度顯著加快）。
 * 雲群分布在遠景山巒後方與高空（半徑 ~1200–3600 m），在直式 9:16 畫面中佔據可觀天空比例。
 */
export function computeCloudPositions(
  frame: number,
  weather: ToonWeather,
  fps = 30,
  seed = 20261125,
): CloudInstance[] {
  const palette = getWeatherPalette(weather);
  const rng = createRng(seed);
  const t = frame / fps;
  const spanX = 4800;
  const minX = -2400;
  const out: CloudInstance[] = [];

  for (let i = 0; i < palette.cloudCount; i++) {
    const isTower = i < Math.ceil(palette.cloudCount * 0.65);
    const layer: 0 | 1 = isTower ? 0 : 1;

    // 環繞全景分布（強化北／東北／西北爬坡視角前方的巨大積雲塔，佔據直式天空可觀比例）
    const angle = (i / palette.cloudCount) * Math.PI * 2 + (rng() - 0.5) * 0.28;
    const radialDist = isTower ? 2600 + rng() * 2100 : 1900 + rng() * 1600;
    const baseX = Math.cos(angle) * radialDist;
    const baseZ = Math.sin(angle) * radialDist;

    const overcastDrop = weather === 'cloudy' || weather === 'rain' ? -70 : 0;
    const baseY = (isTower ? 860 + rng() * 520 : 560 + rng() * 260) + overcastDrop;

    const baseSpeed = 18 + rng() * 18;
    const rawScale = (isTower ? 270 + rng() * 185 : 195 + rng() * 125) * palette.cloudScaleMultiplier;
    const stretchX = 1.0 + rng() * 0.32;
    const stretchY = isTower ? 0.95 + rng() * 0.34 : 0.56 + rng() * 0.22;
    const itemSeed = Math.floor(rng() * 10000);

    const moved = baseX + t * baseSpeed * palette.cloudSpeedMultiplier;
    const wrappedX = ((((moved - minX) % spanX) + spanX) % spanX) + minX;

    out.push({
      id: i,
      x: wrappedX,
      y: baseY,
      z: baseZ,
      scaleX: rawScale * stretchX,
      scaleY: rawScale * stretchY,
      scaleZ: rawScale * (0.85 + rng() * 0.35),
      seed: itemSeed,
      layer,
    });
  }
  return out;
}

export interface RainDrop {
  id: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity: number;
  strokeWidth: number;
}

/** 計算下雨模式的柔和斜向雨絲線段（純函式） */
export function computeRainDrops(
  frame: number,
  count: number,
  width: number,
  height: number,
  fps = 30,
  seed = 9001,
): RainDrop[] {
  const rng = createRng(seed);
  const t = frame / fps;
  const out: RainDrop[] = [];
  const pad = 160;
  const wrapW = width + pad * 2;
  const wrapH = height + pad * 2;

  for (let i = 0; i < count; i++) {
    const x0 = rng() * wrapW;
    const y0 = rng() * wrapH;
    const speedY = 1550 + rng() * 900;
    const slant = -0.22 - rng() * 0.08;
    const speedX = speedY * slant;
    const len = 56 + rng() * 72;
    const opacity = 0.22 + rng() * 0.36;
    const strokeWidth = 1.4 + rng() * 1.8;

    const curX = ((((x0 + t * speedX) % wrapW) + wrapW) % wrapW) - pad;
    const curY = ((((y0 + t * speedY) % wrapH) + wrapH) % wrapH) - pad;
    const dx = len * slant;
    const dy = len;

    out.push({
      id: i,
      x1: curX,
      y1: curY,
      x2: curX + dx,
      y2: curY + dy,
      opacity,
      strokeWidth,
    });
  }
  return out;
}

export interface WindLeaf {
  id: number;
  x: number;
  y: number;
  rotationDeg: number;
  scale: number;
  flipY: number;
  color: string;
  shadeColor: string;
  opacity: number;
}

const PAINTERLY_LEAF_PAIRS: readonly [string, string][] = [
  ['#7cb842', '#4c8030'],
  ['#9bd154', '#639938'],
  ['#e8b84b', '#c48628'],
  ['#df8444', '#b05626'],
  ['#5fa044', '#396e33'],
  ['#d9c55b', '#a88f30'],
];

/** 計算大風模式的手繪風飄飛落葉位置與旋轉（無粗黑描邊，純函式） */
export function computeWindLeaves(
  frame: number,
  count: number,
  width: number,
  height: number,
  fps = 30,
  seed = 7777,
): WindLeaf[] {
  const rng = createRng(seed);
  const t = frame / fps;
  const out: WindLeaf[] = [];
  const padX = 180;
  const wrapW = width + padX * 2;

  for (let i = 0; i < count; i++) {
    const startX = rng() * wrapW;
    const baseY = 120 + rng() * (height - 260);
    const speedX = 520 + rng() * 540;
    const driftY = 62 + rng() * 92;
    const waveAmp = 42 + rng() * 76;
    const waveFreq = 1.7 + rng() * 2.2;
    const wavePhase = rng() * Math.PI * 2;
    const rotBase = rng() * 360;
    const rotSpeed = (rng() > 0.5 ? 1 : -1) * (160 + rng() * 240);
    const tumbleFreq = 2.4 + rng() * 3.0;
    const scale = 0.65 + rng() * 0.9;
    const pair = PAINTERLY_LEAF_PAIRS[Math.floor(rng() * PAINTERLY_LEAF_PAIRS.length)]!;
    const opacity = 0.72 + rng() * 0.24;

    const rawX = startX - t * speedX;
    const x = (((rawX % wrapW) + wrapW) % wrapW) - padX;
    const rawY = baseY + t * driftY + Math.sin(t * waveFreq + wavePhase) * waveAmp;
    const y = (((rawY % (height + 240)) + (height + 240)) % (height + 240)) - 120;
    const rotationDeg = (rotBase + t * rotSpeed) % 360;
    const flipY = Math.cos(t * tumbleFreq + wavePhase);

    out.push({
      id: i,
      x,
      y,
      rotationDeg,
      scale,
      flipY,
      color: pair[0],
      shadeColor: pair[1],
      opacity,
    });
  }
  return out;
}
