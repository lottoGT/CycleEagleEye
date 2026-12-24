/**
 * 低多邊形卡通街景的光照色盤與 texel-snapped 太陽投射陰影計算（純函式，零陰影閃爍）。
 * 暖白主光 + 藍灰天空補光，讓受光面明亮溫暖、背光面與投射陰影呈現清爽藍灰而非死黑。
 */
import * as THREE from 'three';
import type { ToonWeather } from '../toon/types.js';

/** 單一午後西南高斜陽方向（約 41° 仰角，照亮臨街立面並在人行道與路面投下清晰斜向陰影） */
export const LOWPOLY_SUN_DIRECTION: [number, number, number] = [-0.56, 0.65, 0.51];

export const SHADOW_MAP_SIZE = 2048;
export const SHADOW_MAX_CAM_HEIGHT_M = 240;

export interface ShadowRig {
  enabled: boolean;
  lightPos: [number, number, number];
  targetPos: [number, number, number];
  halfExtent: number;
  near: number;
  far: number;
}

/**
 * 依鏡頭焦點與高度計算正交陰影相機，並將焦點對齊至光空間 texel 格點，
 * 避免相機平移時陰影邊緣產生泳動（shadow swimming / shimmer）。
 */
export function computeShadowRig(
  focus: readonly [number, number, number],
  camHeightM: number,
  sunDir: readonly [number, number, number] = LOWPOLY_SUN_DIRECTION,
  mapSize = SHADOW_MAP_SIZE,
): ShadowRig {
  const dir = new THREE.Vector3(sunDir[0], sunDir[1], sunDir[2]).normalize();
  const enabled = camHeightM <= SHADOW_MAX_CAM_HEIGHT_M;
  const halfExtent = Math.max(65, Math.min(155, Math.max(0, camHeightM) * 1.65 + 58));

  // 建立穩定的光空間正交基底（right, up）
  const worldUp = Math.abs(dir.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(worldUp, dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();

  // 將焦點投影到光空間並對齊 texel 步距
  const texelSize = (halfExtent * 2) / Math.max(1, mapSize);
  const f = new THREE.Vector3(focus[0], focus[1], focus[2]);
  const rx = Math.round(f.dot(right) / texelSize) * texelSize;
  const ry = Math.round(f.dot(up) / texelSize) * texelSize;
  const rz = f.dot(dir);

  const snapped = new THREE.Vector3()
    .addScaledVector(right, rx)
    .addScaledVector(up, ry)
    .addScaledVector(dir, rz);

  const dist = 240;
  const lightPos: [number, number, number] = [
    snapped.x + dir.x * dist,
    snapped.y + dir.y * dist,
    snapped.z + dir.z * dist,
  ];

  return {
    enabled,
    lightPos,
    targetPos: [snapped.x, snapped.y, snapped.z],
    halfExtent,
    near: 20,
    far: dist + 260,
  };
}

export interface LowpolyWeatherLighting {
  skyZenith: string;
  skyMid: string;
  skyHorizon: string;
  fogColor: string;
  distantFogColor: string;
  sunColor: string;
  sunIntensity: number;
  hemiSkyColor: string;
  hemiGroundColor: string;
  hemiIntensity: number;
  ambientColor: string;
  ambientIntensity: number;
  cloudTop: string;
  cloudMid: string;
  cloudShadow: string;
  shadowOpacity: number;
}

const LIGHTING_BY_WEATHER: Record<ToonWeather, LowpolyWeatherLighting> = {
  sunny: {
    // 較明亮通透的淺藍天空，接近 target-style.png 與 target-climb.png
    skyZenith: '#3b88de',
    skyMid: '#72b5f2',
    skyHorizon: '#cce6fc',
    fogColor: '#b8dcf7',
    distantFogColor: '#cae5fa',
    sunColor: '#fff4d6',
    sunIntensity: 1.95,
    // 暖米色地面反射補光＋微暖天光，讓背光建築維持乾淨米色而不偏死灰藍
    hemiSkyColor: '#c2def7',
    hemiGroundColor: '#b3a38c',
    hemiIntensity: 1.05,
    ambientColor: '#f2e6d0',
    ambientIntensity: 0.34,
    cloudTop: '#ffffff',
    cloudMid: '#f2f7fc',
    cloudShadow: '#c7dcf0',
    shadowOpacity: 1,
  },
  windy: {
    skyZenith: '#428ee0',
    skyMid: '#7ab9f2',
    skyHorizon: '#d0e9fc',
    fogColor: '#bcdff7',
    distantFogColor: '#cee7fa',
    sunColor: '#fff3d4',
    sunIntensity: 1.85,
    hemiSkyColor: '#c4dff7',
    hemiGroundColor: '#b0a08a',
    hemiIntensity: 1.02,
    ambientColor: '#f0e4ce',
    ambientIntensity: 0.32,
    cloudTop: '#ffffff',
    cloudMid: '#eef5fc',
    cloudShadow: '#c2d8ee',
    shadowOpacity: 0.9,
  },
  cloudy: {
    skyZenith: '#647b92',
    skyMid: '#91a5b8',
    skyHorizon: '#c4d2de',
    fogColor: '#aabbc9',
    distantFogColor: '#bccbd7',
    sunColor: '#e4edf5',
    sunIntensity: 0.95,
    hemiSkyColor: '#a6bacd',
    hemiGroundColor: '#707b87',
    hemiIntensity: 1.05,
    ambientColor: '#a8b8c8',
    ambientIntensity: 0.35,
    cloudTop: '#d6e0e8',
    cloudMid: '#b5c3cf',
    cloudShadow: '#8496a8',
    shadowOpacity: 0.45,
  },
  rain: {
    skyZenith: '#4b5f73',
    skyMid: '#6e8396',
    skyHorizon: '#9cb0bf',
    fogColor: '#8699a8',
    distantFogColor: '#97a9b7',
    sunColor: '#cad8e4',
    sunIntensity: 0.72,
    hemiSkyColor: '#8fa4b8',
    hemiGroundColor: '#5c6875',
    hemiIntensity: 0.92,
    ambientColor: '#8ca0b4',
    ambientIntensity: 0.38,
    cloudTop: '#b4c2ce',
    cloudMid: '#8a9cab',
    cloudShadow: '#5e7082',
    shadowOpacity: 0.3,
  },
};

export function getLowpolyWeatherLighting(weather: ToonWeather): LowpolyWeatherLighting {
  return LIGHTING_BY_WEATHER[weather];
}
