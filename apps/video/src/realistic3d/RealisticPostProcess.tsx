/**
 * 寫實黃昏風 HDR 後製管線（realistic3d）：
 * - 使用 Three.js 內建 `EffectComposer` + `HalfFloatType` HDR RenderTarget；
 * - 依序執行：`RenderPass` → `UnrealBloomPass`（讓車燈、燈塔、星月與海面反光產生電影感柔光暈）
 *   → 自訂 `ACESFilmic + Warm Dusk Grading + Vignette + sRGB` `ShaderPass`。
 */
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { TimeOfDayState } from './timeOfDay.js';

const ACES_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uExposure: { value: 1.02 },
    uWarmTint: { value: 0.14 },
    uVignette: { value: 0.34 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uExposure;
    uniform float uWarmTint;
    uniform float uVignette;

    varying vec2 vUv;

    // Krzysztof Narkowicz 近似 ACES Filmic 色調映射曲線
    vec3 acesFilm(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    // 精準 Linear → sRGB 轉換
    vec3 linearToSrgb(vec3 c) {
      vec3 lo = c * 12.92;
      vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), c));
    }

    void main() {
      vec4 raw = texture2D(tDiffuse, vUv);
      vec3 col = raw.rgb * uExposure;

      // 輕微電影感黃昏偏暖調色（亮部與中間調微暖琥珀、暗部保持深藍清透不混濁）
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 warmLift = vec3(1.0 + uWarmTint * 0.75, 1.0 + uWarmTint * 0.22, 1.0 - uWarmTint * 0.55);
      vec3 coolShadow = vec3(0.96, 0.98, 1.05);
      col *= mix(coolShadow, warmLift, smoothstep(0.04, 0.65, lum));

      // ACES Filmic Tone Mapping
      col = acesFilm(col);

      // 輕微自然暗角（四邊柔和壓暗，聚焦山路車隊與海灣天際線）
      vec2 p = vUv * 2.0 - 1.0;
      float r2 = dot(p * vec2(0.86, 1.0), p * vec2(0.86, 1.0));
      float vig = 1.0 - smoothstep(0.42, 1.55, r2) * uVignette;
      col *= vig;

      gl_FragColor = vec4(linearToSrgb(col), 1.0);
    }
  `,
};

interface RealisticPostProcessProps {
  tod: TimeOfDayState;
}

export function RealisticPostProcess({ tod }: RealisticPostProcessProps) {
  const { gl, scene, camera, size } = useThree();

  const pipeline = useMemo(() => {
    // 必須使用 HalfFloatType HDR RenderTarget，車燈／燈塔／星月 > 1.0 的高亮度才能正確進入 Bloom
    const rt = new THREE.WebGLRenderTarget(size.width, size.height, {
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    const composer = new EffectComposer(gl, rt);
    composer.setSize(size.width, size.height);

    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(size.width, size.height),
      0.56,
      0.52,
      0.86,
    );
    const gradePass = new ShaderPass(ACES_GRADE_SHADER);

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(gradePass);
    return { composer, rt, renderPass, bloomPass, gradePass };
  }, [gl, scene, camera, size.width, size.height]);

  // 隨時間進度同步更新 Bloom 與曝光／暖色調參數
  pipeline.bloomPass.strength = tod.bloomStrength;
  pipeline.bloomPass.threshold = tod.bloomThreshold;
  pipeline.gradePass.uniforms.uExposure!.value = tod.exposure;
  pipeline.gradePass.uniforms.uWarmTint!.value = tod.warmTintStrength;

  useEffect(() => {
    pipeline.composer.setSize(size.width, size.height);
    pipeline.bloomPass.setSize(size.width, size.height);
    return () => {
      pipeline.rt.dispose();
      pipeline.bloomPass.dispose();
      pipeline.composer.dispose();
    };
  }, [pipeline, size.width, size.height]);

  // priority = 1 接管 R3F 繪製，確保 Remotion 每一格皆走 HDR Bloom + ACES 後製管線
  useFrame(() => {
    pipeline.composer.render();
  }, 1);

  return null;
}
