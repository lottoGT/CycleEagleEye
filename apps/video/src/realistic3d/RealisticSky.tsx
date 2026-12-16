/**
 * 寫實黃昏→入夜天空、HDRI 環境反射、漸現星空與發光月亮（realistic3d）：
 * - 結合 Three.js 內建 `Sky`（物理大氣散射）與暮夜漸層穹頂，讓太陽落入地平線後平滑過渡為深藍夜空與暖色餘暉；
 * - 當 Poly Haven 2k 黃昏 HDRI（`belfast_sunset_puresky`）存在時，透過 PMREMGenerator 提供真實環境光反射，
 *   並隨時間進度平滑調暗環境光強度；無 HDRI 時自動改以天穹半球光補光；
 * - 1400 顆確定性閃爍星星與高亮度月亮（搭配 Bloom 產生柔和月暈），完全由 frame 決定。
 */
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { createRng } from '../toon/prng.js';
import type { TimeOfDayState } from './timeOfDay.js';

const TWILIGHT_DOME_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TWILIGHT_DOME_FRAG = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGlowColor;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform float uMoonVisibility;
  uniform float uTwilightOpacity;
  uniform float uProgress;

  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p *= 2.03;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    float elev = clamp(d.y, -0.25, 1.0);
    float hUp = clamp(d.y, 0.0, 1.0);

    // 三段垂直天色漸層（地平線暖霞 → 中層暮紫 → 天頂深藍）
    vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.24, hUp));
    col = mix(col, uZenithColor, smoothstep(0.20, 0.72, hUp));

    // 地平線太陽方位餘暉（柔和金橘暮霞帶，避免過曝炸白整個上半畫面）
    vec3 sunHoriz = normalize(vec3(uSunDir.x, max(0.015, uSunDir.y + 0.04), uSunDir.z));
    float sunAlign = max(0.0, dot(d, sunHoriz));
    float horizonBand = exp(-abs(d.y - 0.015) * 11.0);
    float sunsetSpread = pow(sunAlign, 3.6) * horizonBand;
    float sunsetCore = pow(max(0.0, dot(d, normalize(uSunDir))), 140.0) * (1.0 - smoothstep(0.15, 0.58, uProgress));
    col += uGlowColor * (sunsetSpread * mix(0.68, 0.24, uProgress) + sunsetCore * 0.85);

    // 高空薄暮雲絲（低對比柔和捲雲，捕捉夕陽與月光）
    if (d.y > 0.02) {
      vec2 cloudUv = d.xz / (d.y + 0.22) * 1.45 + vec2(uProgress * 0.08, -uProgress * 0.04);
      float c = fbm(cloudUv * 1.8) * 0.65 + fbm(cloudUv * 4.2 + vec2(4.2, 1.7)) * 0.35;
      float cloudMask = smoothstep(0.50, 0.80, c) * smoothstep(0.02, 0.16, d.y) * (1.0 - smoothstep(0.45, 0.88, d.y));
      vec3 cloudLit = mix(uGlowColor * 0.92, vec3(0.20, 0.28, 0.46), smoothstep(0.32, 0.82, uProgress));
      vec3 cloudShadow = mix(uMidColor * 0.72, uZenithColor * 0.85, uProgress);
      vec3 cloudCol = mix(cloudShadow, cloudLit, pow(sunAlign, 1.6) * 0.75 + 0.25);
      col = mix(col, cloudCol, cloudMask * 0.45);
    }

    // 月亮周邊細緻收斂微暈（不遮蓋深藍夜空與周邊星星）
    float moonDot = max(0.0, dot(d, normalize(uMoonDir)));
    float moonHalo = pow(moonDot, 85.0) * 0.16 + pow(moonDot, 420.0) * 0.35;
    col += vec3(0.76, 0.85, 1.0) * moonHalo * uMoonVisibility;

    // 地平線以下融入霧色，避免海平線出現色塊接縫
    if (elev < 0.0) {
      col = mix(col, uHorizonColor * 0.52, smoothstep(0.0, -0.18, elev));
    }

    gl_FragColor = vec4(col, uTwilightOpacity);
  }
`;

const STAR_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;

  uniform float uTime;
  uniform float uStarVisibility;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;

    // 細微確定性閃爍 + 接近地平線自然消光
    float twinkle = 0.72 + 0.28 * sin(uTime * 2.4 + aPhase * 6.28318);
    float elevFade = smoothstep(0.05, 0.26, normalize(position).y);
    vAlpha = uStarVisibility * twinkle * elevFade;
    vColor = aColor;

    gl_PointSize = aSize * (0.85 + 0.25 * twinkle);
  }
`;

const STAR_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 p = gl_PointCoord - vec2(0.5);
    float r = length(p);
    if (r > 0.5) discard;
    // 中心亮核（HDR > 1.2，會帶出一點細緻星芒 Bloom）
    float core = exp(-r * r * 26.0);
    float glow = exp(-r * r * 6.5) * 0.45;
    float intensity = (core * 2.1 + glow) * vAlpha;
    gl_FragColor = vec4(vColor * intensity, clamp(vAlpha * (core + glow), 0.0, 1.0));
  }
`;

const MOON_FRAG = /* glsl */ `
  uniform float uVisibility;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    // 清晰盈凸月盤（月海細節 + 柔和月緣微暈，不糊成大白霧）
    float discMask = 1.0 - smoothstep(0.30, 0.34, r);
    float mare = vnoise(p * 6.5 + vec2(1.4, 2.8)) * 0.65 + vnoise(p * 13.0) * 0.35;
    float phaseShade = smoothstep(-0.22, 0.12, p.x * 0.88 + p.y * 0.32);
    vec3 moonSurface = mix(vec3(0.72, 0.76, 0.84), vec3(1.06, 1.02, 0.90), mare) * (0.14 + 0.86 * phaseShade);

    vec3 discCol = moonSurface * 1.55 * discMask;
    float halo = exp(-r * r * 11.0) * 0.38 + exp(-r * r * 3.8) * 0.10;
    vec3 haloCol = vec3(0.78, 0.87, 1.0) * halo;

    vec3 finalCol = (discCol + haloCol) * uVisibility;
    float alpha = clamp((discMask + halo * 0.8) * uVisibility, 0.0, 1.0);
    gl_FragColor = vec4(finalCol, alpha);
  }
`;

const BILLBOARD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

interface RealisticSkyProps {
  tod: TimeOfDayState;
  hdriTexture: THREE.DataTexture | null;
  cameraPosition: [number, number, number];
  timeSec: number;
}

export function RealisticSky({ tod, hdriTexture, cameraPosition, timeSec }: RealisticSkyProps) {
  const { gl, scene } = useThree();

  // 1. 若有 Poly Haven 2k HDRI，經 PMREMGenerator 產生真實環境光反射貼圖
  useEffect(() => {
    if (!hdriTexture) {
      scene.environment = null;
      return;
    }
    const pmrem = new THREE.PMREMGenerator(gl);
    pmrem.compileEquirectangularShader();
    const envRT = pmrem.fromEquirectangular(hdriTexture);
    scene.environment = envRT.texture;
    return () => {
      if (scene.environment === envRT.texture) {
        scene.environment = null;
      }
      envRT.dispose();
      pmrem.dispose();
    };
  }, [gl, scene, hdriTexture]);

  // 隨黃昏到入夜平滑調整環境光強度
  scene.environmentIntensity = tod.envIntensity;

  // 2. Three.js 內建物理 Sky（收斂 Mie 散射避免低太陽仰角時整個天空過曝炸白）
  const physicalSky = useMemo(() => {
    const s = new Sky();
    s.scale.setScalar(26000);
    const mat = s.material;
    mat.depthWrite = false;
    mat.uniforms.turbidity!.value = 6.5;
    mat.uniforms.rayleigh!.value = 2.2;
    mat.uniforms.mieCoefficient!.value = 0.0028;
    mat.uniforms.mieDirectionalG!.value = 0.92;
    return s;
  }, []);

  // 更新物理 Sky 的太陽方向（仰角維持在微微正值，並由上層暮夜穹頂平滑蓋入夜空）
  const skySunVec = useMemo(() => new THREE.Vector3(), []);
  skySunVec.set(
    tod.sunDirection[0],
    Math.max(-0.015, tod.sunDirection[1]),
    tod.sunDirection[2],
  ).normalize();
  physicalSky.material.uniforms.sunPosition!.value.copy(skySunVec);

  // 3. 暮光→入夜漸層天穹（覆蓋於 Sky 內側，隨 progress 從半透明平滑升至不透明）
  const twilightMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: TWILIGHT_DOME_VERT,
        fragmentShader: TWILIGHT_DOME_FRAG,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uZenithColor: { value: new THREE.Color(tod.skyZenithColor) },
          uMidColor: { value: new THREE.Color(tod.skyMidColor) },
          uHorizonColor: { value: new THREE.Color(tod.skyHorizonColor) },
          uGlowColor: { value: new THREE.Color(tod.skyGlowColor) },
          uSunDir: { value: new THREE.Vector3(...tod.sunDirection) },
          uMoonDir: { value: new THREE.Vector3(...tod.moonDirection) },
          uMoonVisibility: { value: tod.moonVisibility },
          uTwilightOpacity: { value: 0.65 },
          uProgress: { value: tod.progress },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  twilightMat.uniforms.uZenithColor!.value.set(tod.skyZenithColor);
  twilightMat.uniforms.uMidColor!.value.set(tod.skyMidColor);
  twilightMat.uniforms.uHorizonColor!.value.set(tod.skyHorizonColor);
  twilightMat.uniforms.uGlowColor!.value.set(tod.skyGlowColor);
  twilightMat.uniforms.uSunDir!.value.set(...tod.sunDirection).normalize();
  twilightMat.uniforms.uMoonDir!.value.set(...tod.moonDirection).normalize();
  twilightMat.uniforms.uMoonVisibility!.value = tod.moonVisibility;
  // 黃昏時保留約 14% 物理 Sky 散射光澤（避免 HDR 炸白），入夜 100% 切換成深邃夜空穹頂
  twilightMat.uniforms.uTwilightOpacity!.value = 0.86 + (1 - tod.physicalSkyMix) * 0.14;
  twilightMat.uniforms.uProgress!.value = tod.progress;

  // 4. 2200 顆確定性星空點雲（提升亮星與星點可讀性，入夜清楚可見滿天星光）
  const starObj = useMemo(() => {
    const count = 2200;
    const rng = createRng(2026112605);
    const radius = 21000;
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    const colors = new Float32Array(count * 3);

    const spectral = [
      [0.82, 0.92, 1.0],
      [1.0, 0.98, 0.92],
      [1.0, 0.88, 0.72],
      [0.72, 0.86, 1.0],
    ];

    for (let i = 0; i < count; i++) {
      // 上半球均勻分布（避開地平線以下，特別照顧低中仰角 5°..45° 讓鏡頭內星光密集）
      const u = rng();
      const v = rng();
      const theta = u * Math.PI * 2;
      const y = 0.05 + Math.pow(v, 1.15) * 0.92;
      const rHoriz = Math.sqrt(Math.max(0, 1 - y * y));
      positions[i * 3] = Math.cos(theta) * rHoriz * radius;
      positions[i * 3 + 1] = y * radius;
      positions[i * 3 + 2] = Math.sin(theta) * rHoriz * radius;

      // 較多清晰可見的中亮星 + 細密微星
      const isBright = rng() > 0.82;
      sizes[i] = isBright ? 5.2 + rng() * 4.4 : 2.3 + rng() * 2.5;
      phases[i] = rng();

      const c = spectral[Math.floor(rng() * spectral.length)]!;
      const lum = isBright ? 1.85 : 1.05 + rng() * 0.45;
      colors[i * 3] = c[0]! * lum;
      colors[i * 3 + 1] = c[1]! * lum;
      colors[i * 3 + 2] = c[2]! * lum;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uStarVisibility: { value: 0 },
      },
    });

    return { geom, mat };
  }, []);

  starObj.mat.uniforms.uTime!.value = timeSec;
  starObj.mat.uniforms.uStarVisibility!.value = tod.starVisibility;

  // 5. 月亮（雙面渲染並正確面向原點攝影機，確保清楚看見月亮盤面與月海紋理）
  const moonMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: BILLBOARD_VERT,
        fragmentShader: MOON_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        uniforms: {
          uVisibility: { value: tod.moonVisibility },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  moonMat.uniforms.uVisibility!.value = tod.moonVisibility;

  const moonDist = 17500;
  const moonPos: [number, number, number] = [
    tod.moonDirection[0] * moonDist,
    tod.moonDirection[1] * moonDist,
    tod.moonDirection[2] * moonDist,
  ];
  const moonQuat = useMemo(() => new THREE.Quaternion(), []);
  useMemo(() => {
    const m = new THREE.Matrix4().lookAt(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(...moonPos),
      new THREE.Vector3(0, 1, 0),
    );
    moonQuat.setFromRotationMatrix(m);
  }, [moonPos[0], moonPos[1], moonPos[2], moonQuat]);

  useEffect(() => {
    return () => {
      physicalSky.geometry.dispose();
      physicalSky.material.dispose();
      twilightMat.dispose();
      starObj.geom.dispose();
      starObj.mat.dispose();
      moonMat.dispose();
    };
  }, [physicalSky, twilightMat, starObj, moonMat]);

  return (
    <group position={cameraPosition}>
      <primitive object={physicalSky} />
      <mesh material={twilightMat} renderOrder={-3}>
        <sphereGeometry args={[23000, 32, 24]} />
      </mesh>
      <points geometry={starObj.geom} material={starObj.mat} renderOrder={-2} />
      <mesh position={moonPos} quaternion={moonQuat} material={moonMat} renderOrder={-1}>
        <planeGeometry args={[1550, 1550]} />
      </mesh>
    </group>
  );
}
