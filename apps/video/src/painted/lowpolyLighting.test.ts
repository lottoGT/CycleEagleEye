import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  computeShadowRig,
  getLowpolyWeatherLighting,
  LOWPOLY_SUN_DIRECTION,
  SHADOW_MAP_SIZE,
  SHADOW_MAX_CAM_HEIGHT_M,
} from './lowpolyLighting.js';

describe('lowpolyLighting', () => {
  it('snaps shadow target to texel grid increments in light space so shadows never swim', () => {
    const rigA = computeShadowRig([10.01, 2.0, -30.02], 12, LOWPOLY_SUN_DIRECTION, SHADOW_MAP_SIZE);
    const rigB = computeShadowRig([10.02, 2.0, -30.01], 12, LOWPOLY_SUN_DIRECTION, SHADOW_MAP_SIZE);
    expect(rigA.enabled).toBe(true);
    expect(rigA.halfExtent).toBe(rigB.halfExtent);

    // 同一 texel 內微幅移動時，對齊後的投影座標完全相同
    const dir = new THREE.Vector3(...LOWPOLY_SUN_DIRECTION).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right).normalize();
    const tA = new THREE.Vector3(...rigA.targetPos);
    const tB = new THREE.Vector3(...rigB.targetPos);
    const texelSize = (rigA.halfExtent * 2) / SHADOW_MAP_SIZE;
    expect(Math.abs(tA.dot(right) - tB.dot(right))).toBeLessThan(1e-6);
    expect(Math.abs(tA.dot(up) - tB.dot(up))).toBeLessThan(1e-6);
    expect(Math.abs(Math.round(tA.dot(right) / texelSize) * texelSize - tA.dot(right))).toBeLessThan(1e-5);
  });

  it('disables shadow casting above SHADOW_MAX_CAM_HEIGHT_M for high overview performance', () => {
    expect(computeShadowRig([0, 0, 0], 18).enabled).toBe(true);
    expect(computeShadowRig([0, 0, 0], SHADOW_MAX_CAM_HEIGHT_M + 10).enabled).toBe(false);
  });

  it('provides distinct lighting presets for all four weather kinds', () => {
    const sunny = getLowpolyWeatherLighting('sunny');
    const rain = getLowpolyWeatherLighting('rain');
    expect(sunny.sunIntensity).toBeGreaterThan(rain.sunIntensity);
    expect(sunny.shadowOpacity).toBeGreaterThan(rain.shadowOpacity);
    expect(getLowpolyWeatherLighting('cloudy').sunIntensity).toBeGreaterThan(0);
    expect(getLowpolyWeatherLighting('windy').sunIntensity).toBeGreaterThan(1);
  });
});
