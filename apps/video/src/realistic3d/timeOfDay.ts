/**
 * 黃昏 → 暮光 → 入夜（10 秒連續推移）的確定性天光與大氣參數計算（純函式）。
 * 所有數值嚴格由 frame / totalFrames 決定，確保 Remotion 平行渲染逐格零抖動。
 */

export interface TimeOfDayState {
  /** 正規化時間進度 [0, 1]（0 = 金色黃昏，0.5 = 紫紅暮光，1 = 星空初夜） */
  progress: number;
  /** 太陽仰角（度，從 +2.6° 緩降至 -7.6°） */
  sunElevationDeg: number;
  /** 太陽方位角（度，西偏南 WSW，面向海灣視野） */
  sunAzimuthDeg: number;
  /** 太陽單位方向向量（Three.js +X=東, +Y=上, -Z=北） */
  sunDirection: [number, number, number];
  /** 月亮單位方向向量（位於鏡頭前上方偏右夜空，清晰入鏡） */
  moonDirection: [number, number, number];
  /** 天空頂部／中層／地平線顏色（線性 RGB 0..1 概念的 sRGB hex） */
  skyZenithColor: string;
  skyMidColor: string;
  skyHorizonColor: string;
  skyGlowColor: string;
  /** 遠景大氣霧色與密度 */
  fogColor: string;
  fogDensity: number;
  /** 山谷薄霧顏色與不透明度 */
  valleyMistColor: string;
  valleyMistOpacity: number;
  /** Three.js Sky 混入比重（太陽落入地平線後平滑過渡到暮夜漸層穹頂） */
  physicalSkyMix: number;
  /** 星星可見度 [0, 1] */
  starVisibility: number;
  /** 月亮亮度與光暈可見度 [0, 1] */
  moonVisibility: number;
  /** 主太陽直射光顏色與強度 */
  sunLightColor: string;
  sunLightIntensity: number;
  /** 月光冷色補光強度 */
  moonLightIntensity: number;
  /** 環境光（HDRI / Hemisphere）強度 */
  envIntensity: number;
  hemiSkyColor: string;
  hemiGroundColor: string;
  hemiIntensity: number;
  /** 海水基色與太陽海面反光強度 */
  waterColor: string;
  waterSunColor: string;
  waterSunIntensity: number;
  /** 車燈與燈塔發光倍率（隨入夜越來越醒目） */
  headlightIntensity: number;
  taillightIntensity: number;
  lighthouseBeamOpacity: number;
  /** 後製曝光與 Bloom 強度 */
  exposure: number;
  bloomStrength: number;
  bloomThreshold: number;
  warmTintStrength: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const to2 = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function lerpHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const k = clamp(t, 0, 1);
  return rgbToHex(lerp(ar, br, k), lerp(ag, bg, k), lerp(ab, bb, k));
}

function lerpHex3(c0: string, c1: string, c2: string, t: number): string {
  const k = clamp(t, 0, 1);
  if (k < 0.5) return lerpHex(c0, c1, k * 2);
  return lerpHex(c1, c2, (k - 0.5) * 2);
}

/** 依仰角與方位角計算 Three.js 單位方向向量（azimuth: 0=+Z 南, -90=-X 西, 180=-Z 北） */
export function sphericalDir(elevationDeg: number, azimuthDeg: number): [number, number, number] {
  const el = (elevationDeg * Math.PI) / 180;
  const az = (azimuthDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return [cosEl * Math.sin(az), Math.sin(el), cosEl * Math.cos(az)];
}

/** 計算第 frame 格對應的完整黃昏→入夜大氣狀態 */
export function evaluateTimeOfDay(frame: number, totalFrames: number): TimeOfDayState {
  const progress = clamp(frame / Math.max(1, totalFrames - 1), 0, 1);

  // 太陽從海平面上 +3.2° 緩緩落入地平線下 -7.6°（方位偏西南 SW，正對鏡頭海灣落日視野）
  const sunElevationDeg = lerp(3.2, -7.6, smoothstep(0, 1, progress));
  const sunAzimuthDeg = lerp(-56, -64, progress);
  const sunDirection = sphericalDir(sunElevationDeg, sunAzimuthDeg);

  // 月亮位於鏡頭正前方偏右上方的海灣夜空（方位 -65°→-61°，仰角 10.5°→16.5°），中後段皆完整入鏡
  const moonElevationDeg = lerp(10.5, 16.5, progress);
  const moonAzimuthDeg = lerp(-65, -61, progress);
  const moonDirection = sphericalDir(moonElevationDeg, moonAzimuthDeg);

  // 色彩三段過渡：0 = 金橘暮霞黃昏 → 0.5 = 紫粉暮光 → 1 = 深邃藍夜（保留地平線微暖餘暉）
  const skyZenithColor = lerpHex3('#172c58', '#0d1636', '#040816', progress);
  const skyMidColor = lerpHex3('#5e4870', '#2b254f', '#0b142e', progress);
  const skyHorizonColor = lerpHex3('#ec8948', '#984858', '#1d2644', progress);
  const skyGlowColor = lerpHex3('#ffc470', '#da6a4d', '#483449', progress);

  const fogColor = lerpHex3('#a87462', '#463854', '#111b33', progress);
  const fogDensity = lerp(0.00021, 0.00028, progress);

  const valleyMistColor = lerpHex3('#e8b28d', '#7f698a', '#2e4468', progress);
  const valleyMistOpacity = lerp(0.30, 0.40, smoothstep(0.15, 0.85, progress));

  // 物理 Sky 在太陽 > -1.5° 時主導，之後平滑交棒給暮夜漸層穹頂
  const physicalSkyMix = 1 - smoothstep(0.28, 0.68, progress);

  // 星星在 progress 0.24 起漸現，入夜清晰閃爍
  const starVisibility = smoothstep(0.24, 0.80, progress);
  // 月亮黃昏時已有柔和淡影，暮光至入夜清晰明亮
  const moonVisibility = lerp(0.35, 1.0, smoothstep(0.15, 0.70, progress));

  // 陽光於地平線下平滑減弱，由柔和月光接手輪廓光
  const sunAboveFactor = 1 - smoothstep(0.12, 0.62, progress);
  const sunLightColor = lerpHex('#ffab66', '#e06444', smoothstep(0, 0.55, progress));
  const sunLightIntensity = lerp(0.16, 2.35, sunAboveFactor);
  const moonLightIntensity = lerp(0.14, 0.78, smoothstep(0.35, 0.92, progress));

  const envIntensity = lerp(0.42, 0.14, smoothstep(0.08, 0.9, progress));
  const hemiSkyColor = lerpHex3('#a69ec2', '#4f558a', '#223560', progress);
  const hemiGroundColor = lerpHex3('#1f3224', '#14201b', '#0a1218', progress);
  const hemiIntensity = lerp(0.82, 0.36, progress);

  const waterColor = lerpHex3('#123248', '#0a1e34', '#050e1c', progress);
  const waterSunColor = lerpHex3('#ffba74', '#cf6a56', '#7a9cd2', progress);
  const waterSunIntensity = lerp(0.92, 0.42, progress);

  // 車燈與燈塔：黃昏已點亮，入夜成為畫面視覺主角（不過曝）
  const headlightIntensity = lerp(0.75, 1.18, smoothstep(0.18, 0.82, progress));
  const taillightIntensity = lerp(0.90, 1.38, smoothstep(0.18, 0.82, progress));
  const lighthouseBeamOpacity = lerp(0.34, 0.82, smoothstep(0.12, 0.78, progress));

  // ACES 曝光與克制電影感 Bloom（只讓燈核、星月與燈塔發光，不把整條路炸白）
  const exposure = lerp(1.04, 0.96, progress);
  const bloomStrength = lerp(0.34, 0.50, smoothstep(0.2, 0.85, progress));
  const bloomThreshold = lerp(1.05, 0.92, smoothstep(0.2, 0.85, progress));
  const warmTintStrength = lerp(0.14, 0.06, progress);

  return {
    progress,
    sunElevationDeg,
    sunAzimuthDeg,
    sunDirection,
    moonDirection,
    skyZenithColor,
    skyMidColor,
    skyHorizonColor,
    skyGlowColor,
    fogColor,
    fogDensity,
    valleyMistColor,
    valleyMistOpacity,
    physicalSkyMix,
    starVisibility,
    moonVisibility,
    sunLightColor,
    sunLightIntensity,
    moonLightIntensity,
    envIntensity,
    hemiSkyColor,
    hemiGroundColor,
    hemiIntensity,
    waterColor,
    waterSunColor,
    waterSunIntensity,
    headlightIntensity,
    taillightIntensity,
    lighthouseBeamOpacity,
    exposure,
    bloomStrength,
    bloomThreshold,
    warmTintStrength,
  };
}
