/**
 * 手繪動畫風景 3D 環境（recap-painted）：
 * - SkyDome + 3D 天空太陽（可被前景山巒、樹冠、雲自然遮擋）；
 * - 巨型手繪積雲群 ＋ 片頭高空穿雲用的多層雲海（IntroCloudBank，隨墜落自然淡出）；
 * - 前景隨風擺動長草（Instanced + Vertex Shader，含草叢陰影與細碎野花筆觸）；
 * - 筆觸葉團樹木（樹幹＋變形葉簇球＋交叉筆觸葉片，無幾何圓錐、無黑描邊）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { createRng, fbm2D, hash2D } from '../toon/prng.js';
import { sampleTerrainHeight, sampleTerrainNormal } from '../toon/routeMath.js';
import { getPainterlyLeafTexture } from '../toon/toonMaterial.js';
import type { ToonWeather } from '../toon/types.js';
import { computeCloudPositions, computeSunState, getWeatherPalette } from '../toon/weatherMath.js';
import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';
import { getLowpolyWeatherLighting } from './lowpolyLighting.js';
import {
  CASUARINA_GREENS,
  createCasuarinaGeometries,
  zoneAtLocalXZ,
} from './coastalFeatures.js';
import { buildPaintedDenseRoute } from './PaintedTerrain.js';
import type { RoadsidePlan } from './roadsideAssets.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';

// ───────────────────────── 1. 天空穹頂＋3D 太陽 ─────────────────────────

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uMid;
  uniform vec3 uHorizon;
  uniform vec3 uSunDir;
  uniform float uSunVisible;
  uniform float uSunPulse;
  varying vec3 vDir;

  void main() {
    vec3 dir = normalize(vDir);
    float h = clamp(dir.y, 0.0, 1.0);

    vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.24, h));
    col = mix(col, uZenith, smoothstep(0.20, 0.78, h));

    float sunDot = max(0.0, dot(dir, normalize(uSunDir)));
    float wideGlow = pow(sunDot, 5.0) * 0.24 * uSunVisible;
    float midHalo  = pow(sunDot, 36.0) * 0.42 * uSunVisible * uSunPulse;
    float sunDisc  = smoothstep(0.9965, 0.9986, sunDot) * uSunVisible;

    col += vec3(1.0, 0.95, 0.78) * wideGlow;
    col += vec3(1.0, 0.97, 0.84) * midHalo;
    col = mix(col, vec3(1.0, 0.99, 0.92), sunDisc);

    gl_FragColor = vec4(col, 1.0);
  }
`;

function SkyDome({
  weather,
  frame,
  fps,
  sunDirection,
  cameraPosition,
}: {
  weather: ToonWeather;
  frame: number;
  fps: number;
  sunDirection: [number, number, number];
  cameraPosition: [number, number, number];
}) {
  const palette = getWeatherPalette(weather);
  const lighting = getLowpolyWeatherLighting(weather);
  const sunState = computeSunState(frame, fps);

  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uZenith: { value: new THREE.Color(lighting.skyZenith) },
          uMid: { value: new THREE.Color(lighting.skyMid) },
          uHorizon: { value: new THREE.Color(lighting.skyHorizon) },
          uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
          uSunVisible: { value: palette.sunVisible },
          uSunPulse: { value: sunState.pulseScale },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  mat.uniforms.uZenith!.value.set(lighting.skyZenith);
  mat.uniforms.uMid!.value.set(lighting.skyMid);
  mat.uniforms.uHorizon!.value.set(lighting.skyHorizon);
  mat.uniforms.uSunDir!.value.set(...sunDirection).normalize();
  mat.uniforms.uSunVisible!.value = palette.sunVisible;
  mat.uniforms.uSunPulse!.value = sunState.pulseScale;

  useEffect(() => () => mat.dispose(), [mat]);

  return (
    <mesh position={cameraPosition} material={mat} renderOrder={-20}>
      <sphereGeometry args={[24000, 32, 20]} />
    </mesh>
  );
}

// ───────────────────────── 2. 巨型蓬鬆積雲 ＋ 片頭穿雲層 ─────────────────────────

const CLOUD_VERT = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;
  varying float vHeightN;

  float hash31(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0,0,0));
    float n100 = hash31(i + vec3(1,0,0));
    float n010 = hash31(i + vec3(0,1,0));
    float n110 = hash31(i + vec3(1,1,0));
    float n001 = hash31(i + vec3(0,0,1));
    float n101 = hash31(i + vec3(1,0,1));
    float n011 = hash31(i + vec3(0,1,1));
    float n111 = hash31(i + vec3(1,1,1));
    return mix(
      mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
      mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
      f.z
    );
  }

  void main() {
    float billow = (noise3(position * 1.9 + vec3(1.7, 3.2, 0.9)) - 0.5) * 0.11
                 + (noise3(position * 4.2 + vec3(5.1, 1.3, 4.4)) - 0.5) * 0.04;
    vec3 displaced = position + normal * billow;
    vLocalPos = displaced;
    vHeightN = clamp(position.y * 0.5 + 0.5, 0.0, 1.0);
    vec4 wp = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CLOUD_FRAG = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uMidColor;
  uniform vec3 uShadowColor;
  uniform vec3 uSunDir;
  uniform vec3 uSkyHorizon;
  uniform float uOpacityScale;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;
  varying float vHeightN;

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
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float upLight = N.y * 0.58 + vHeightN * 0.42;
    float sideSun = (dot(N, normalize(vec3(L.x, 0.68, 0.45))) * 0.5 + 0.5) * 0.42;
    float wisp = (vnoise(vLocalPos.xy * 3.8 + vLocalPos.z * 2.2) - 0.5) * 0.28;
    float shade = clamp(upLight * 0.65 + sideSun + 0.16 + wisp, 0.0, 1.0);

    vec3 col = mix(uShadowColor, uMidColor, smoothstep(0.18, 0.48, shade));
    col = mix(col, uTopColor, smoothstep(0.42, 0.72, shade));

    float ndv = max(0.0, dot(N, V));
    float rim = pow(1.0 - ndv, 2.0);
    col = mix(col, uTopColor, rim * 0.25 * smoothstep(-0.05, 0.55, N.y));

    #ifdef INTRO_CLOUD
      float edgeNoise = (vnoise(vLocalPos.xy * 6.0 - vLocalPos.yz * 4.5) - 0.5) * 0.18;
      float alpha = smoothstep(0.06 + edgeNoise, 0.42 + edgeNoise, ndv) * uOpacityScale;
      // Fade the shell before the camera crosses it. Otherwise the front
      // faces disappear together and the view clears in a single frame.
      float haze = vnoise(vLocalPos.xz * 3.0 + vLocalPos.y * 1.6);
      alpha *= smoothstep(0.0, 0.85, ndv + edgeNoise);
      alpha *= smoothstep(12.0, 120.0, distance(cameraPosition, vWorldPos));
      alpha *= mix(0.62, 1.0, haze);
      col = mix(uMidColor, col, 0.70);
      if (alpha < 0.005) discard;
      gl_FragColor = vec4(col, alpha * 0.95);
    #else
      // 邊緣清楚的立體白雲（不糊化外圍，保持乾淨俐落的低多邊形卡通輪廓）
      float alpha = uOpacityScale;
      if (alpha < 0.02) discard;
      gl_FragColor = vec4(col, alpha);
    #endif
  }
`;

const CUMULUS_TOWER_PUFFS: readonly [number, number, number, number][] = [
  [0.0, 0.10, 0.0, 1.05],
  [-0.92, -0.15, 0.16, 0.82],
  [0.95, -0.10, -0.12, 0.86],
  [-1.52, -0.28, -0.06, 0.58],
  [1.50, -0.26, 0.10, 0.62],
  [-0.55, 0.65, 0.22, 0.78],
  [0.52, 0.54, -0.18, 0.74],
  [-0.12, 1.15, -0.08, 0.72],
  [0.42, 1.05, 0.20, 0.58],
  [-0.36, 1.48, 0.08, 0.50],
  [0.14, 1.56, -0.05, 0.46],
];

const CUMULUS_BAND_PUFFS: readonly [number, number, number, number][] = [
  [0.0, 0.0, 0.0, 0.95],
  [-0.92, -0.08, 0.08, 0.76],
  [0.92, -0.06, -0.08, 0.78],
  [-1.55, -0.16, 0.0, 0.55],
  [1.55, -0.14, 0.04, 0.58],
  [-0.35, 0.42, -0.08, 0.64],
  [0.40, 0.36, 0.10, 0.60],
];

/** 片頭高空穿雲墜落用的多層立體蓬鬆積雲（沿墜落視線分層排布，呈現穿過層層白雲感） */
const INTRO_CLOUD_OFFSETS: readonly {
  dx: number;
  dy: number;
  dz: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
}[] = [
  { dx: -145, dy: 495, dz: -90, sx: 115, sy: 56, sz: 95, rotY: 0.4 },
  { dx: 135, dy: 465, dz: -135, sx: 125, sy: 62, sz: 100, rotY: 1.5 },
  { dx: -20, dy: 415, dz: -180, sx: 108, sy: 52, sz: 92, rotY: 2.3 },
  { dx: -130, dy: 340, dz: -55, sx: 118, sy: 54, sz: 96, rotY: 0.9 },
  { dx: 125, dy: 305, dz: -95, sx: 112, sy: 50, sz: 92, rotY: 3.1 },
  { dx: -68, dy: 230, dz: -120, sx: 96, sy: 44, sz: 84, rotY: 1.8 },
  { dx: 82, dy: 185, dz: -145, sx: 102, sy: 46, sz: 88, rotY: 2.7 },
  { dx: 15, dy: 270, dz: -220, sx: 135, sy: 58, sz: 105, rotY: 0.2 },
];

function PainterlyClouds({
  frame,
  fps,
  weather,
  sunDirection,
  startPoint,
  introCloudOpacity,
  overview = 0,
}: {
  frame: number;
  fps: number;
  weather: ToonWeather;
  sunDirection: [number, number, number];
  startPoint: [number, number, number];
  introCloudOpacity: number;
  overview?: number;
}) {
  const palette = getWeatherPalette(weather);
  const lighting = getLowpolyWeatherLighting(weather);
  const clouds = useMemo(() => computeCloudPositions(frame, weather, fps), [frame, fps, weather]);
  // 低視角也能看見的天際立體白雲（環繞在 1200–2100 m、高度 340–600 m，輪廓俐落不貼屋頂或 HUD）
  const lowHorizonClouds = useMemo(() => {
    const rng = createRng(2026122403);
    const t = frame / fps;
    return Array.from({ length: 14 }, (_, i) => {
      const ang = (i / 14) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const dist = 1200 + rng() * 900;
      const sx = 52 + rng() * 44;
      const sy = 25 + rng() * 20;
      const sz = 42 + rng() * 36;
      const drift = t * (3.5 + rng() * 3.5) * palette.cloudSpeedMultiplier;
      return {
        id: `hz-${i}`,
        x: startPoint[0] + Math.cos(ang) * dist + drift,
        y: startPoint[1] + 340 + rng() * 260,
        z: startPoint[2] + Math.sin(ang) * dist,
        scaleX: sx,
        scaleY: sy,
        scaleZ: sz,
        rotY: rng() * Math.PI * 2,
        tower: i % 3 === 0,
      };
    });
  }, [frame, fps, palette.cloudSpeedMultiplier, startPoint[0], startPoint[1], startPoint[2]]);
  const puffGeom = useMemo(() => new THREE.SphereGeometry(1, 18, 14), []);

  const cloudMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: CLOUD_VERT,
        fragmentShader: CLOUD_FRAG,
        transparent: true,
        depthWrite: true,
        uniforms: {
          uTopColor: { value: new THREE.Color(lighting.cloudTop) },
          uMidColor: { value: new THREE.Color(lighting.cloudMid) },
          uShadowColor: { value: new THREE.Color(lighting.cloudShadow) },
          uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
          uSkyHorizon: { value: new THREE.Color(lighting.skyHorizon) },
          uOpacityScale: { value: 1.0 },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const introCloudMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: CLOUD_VERT,
        fragmentShader: CLOUD_FRAG,
        defines: { INTRO_CLOUD: 1 },
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTopColor: { value: new THREE.Color(lighting.cloudTop) },
          uMidColor: { value: new THREE.Color(lighting.cloudMid) },
          uShadowColor: { value: new THREE.Color(lighting.cloudShadow) },
          uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
          uSkyHorizon: { value: new THREE.Color(lighting.skyHorizon) },
          uOpacityScale: { value: introCloudOpacity },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  for (const m of [cloudMat, introCloudMat]) {
    m.uniforms.uTopColor!.value.set(lighting.cloudTop);
    m.uniforms.uMidColor!.value.set(lighting.cloudMid);
    m.uniforms.uShadowColor!.value.set(lighting.cloudShadow);
    m.uniforms.uSunDir!.value.set(...sunDirection).normalize();
    m.uniforms.uSkyHorizon!.value.set(lighting.skyHorizon);
  }
  const cloudOpacity = Math.max(0, 1 - overview * 1.6);
  cloudMat.uniforms.uOpacityScale!.value = cloudOpacity;
  introCloudMat.uniforms.uOpacityScale!.value = introCloudOpacity;

  useEffect(
    () => () => {
      puffGeom.dispose();
      cloudMat.dispose();
      introCloudMat.dispose();
    },
    [puffGeom, cloudMat, introCloudMat],
  );

  const driftX = (frame / fps) * 6 * palette.cloudSpeedMultiplier;

  return (
    <group>
      {cloudOpacity > 0.01 &&
        clouds.map((c) => {
          const puffs = c.layer === 0 ? CUMULUS_TOWER_PUFFS : CUMULUS_BAND_PUFFS;
          const rotY = ((c.seed % 360) * Math.PI) / 180;
          return (
            <group
              key={c.id}
              position={[c.x, c.y, c.z]}
              rotation={[0, rotY, 0]}
              scale={[c.scaleX, c.scaleY, c.scaleZ]}
            >
              {puffs.map(([px, py, pz, r], i) => (
                <mesh key={i} position={[px, py, pz]} geometry={puffGeom} material={cloudMat} scale={r} />
              ))}
            </group>
          );
        })}

      {cloudOpacity > 0.01 &&
        lowHorizonClouds.map((c) => {
          const puffs = c.tower ? CUMULUS_TOWER_PUFFS : CUMULUS_BAND_PUFFS;
          return (
            <group
              key={c.id}
              position={[c.x, c.y, c.z]}
              rotation={[0, c.rotY, 0]}
              scale={[c.scaleX, c.scaleY, c.scaleZ]}
            >
              {puffs.map(([px, py, pz, r], i) => (
                <mesh key={i} position={[px, py, pz]} geometry={puffGeom} material={cloudMat} scale={r} />
              ))}
            </group>
          );
        })}

      {/* Transparent map tiles and the road draw at 1. Composite clouds last,
          with depth testing still enabled for nearer opaque objects. */}
      {introCloudOpacity > 0.005 &&
        INTRO_CLOUD_OFFSETS.map((ic, idx) => (
          <group
            key={`intro-cloud-${idx}`}
            position={[startPoint[0] + ic.dx + driftX, startPoint[1] + ic.dy, startPoint[2] + ic.dz]}
            rotation={[0, ic.rotY, 0]}
            scale={[ic.sx, ic.sy, ic.sz]}
          >
            {CUMULUS_BAND_PUFFS.map(([px, py, pz, r], i) => (
              <mesh key={i} position={[px, py, pz]} renderOrder={2} geometry={puffGeom} material={introCloudMat} scale={r} />
            ))}
          </group>
        ))}
    </group>
  );
}

// ───────────────────────── 3. 前景隨風擺動長草（含深根陰影與微花點） ─────────────────────────

function createGrassClumpGeometry(): THREE.BufferGeometry {
  const bladeCount = 5;
  const segs = 3;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const bladeConfigs: ReadonlyArray<{ ox: number; oz: number; ang: number; h: number; w: number; lean: number }> = [
    { ox: 0.0, oz: 0.0, ang: 0.15, h: 1.85, w: 0.22, lean: 0.34 },
    { ox: 0.28, oz: 0.16, ang: 1.25, h: 1.55, w: 0.20, lean: 0.40 },
    { ox: -0.26, oz: 0.20, ang: 2.45, h: 1.78, w: 0.21, lean: 0.36 },
    { ox: 0.22, oz: -0.25, ang: 3.70, h: 1.42, w: 0.18, lean: 0.42 },
    { ox: -0.24, oz: -0.18, ang: 4.95, h: 2.02, w: 0.21, lean: 0.38 },
  ];

  let vOffset = 0;
  for (let b = 0; b < bladeCount; b++) {
    const cfg = bladeConfigs[b]!;
    const ca = Math.cos(cfg.ang);
    const sa = Math.sin(cfg.ang);
    const rx = -sa;
    const rz = ca;

    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const halfW = cfg.w * 0.5 * (1 - f * 0.92);
      const y = f * cfg.h;
      const curve = f * f * cfg.lean;
      const cx = cfg.ox + ca * curve;
      const cz = cfg.oz + sa * curve;

      if (s < segs) {
        positions.push(cx - rx * halfW, y, cz - rz * halfW);
        uvs.push(0, f);
        positions.push(cx + rx * halfW, y, cz + rz * halfW);
        uvs.push(1, f);
      } else {
        positions.push(cx, y, cz);
        uvs.push(0.5, 1);
      }
    }

    for (let s = 0; s < segs; s++) {
      const row0 = vOffset + s * 2;
      if (s < segs - 1) {
        const row1 = row0 + 2;
        indices.push(row0, row0 + 1, row1, row0 + 1, row1 + 1, row1);
      } else {
        const tip = vOffset + segs * 2;
        indices.push(row0, row0 + 1, tip);
      }
    }
    vOffset += segs * 2 + 1;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const GRASS_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uWindSpeed;
  uniform vec2 uFocusXZ;
  uniform float uMaxRadius;

  varying float vHeightFrac;
  varying float vBladeShade;
  varying vec3 vWorldPos;

  void main() {
    vHeightFrac = uv.y;
    vec4 instWorld = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float distToFocus = length(instWorld.xz - uFocusXZ);
    float radiusFade = 1.0 - smoothstep(uMaxRadius * 0.72, uMaxRadius, distToFocus);

    vBladeShade = fract(sin(dot(instWorld.xz, vec2(12.9898, 78.233))) * 43758.5453);

    vec3 localPos = position * radiusFade;
    vec4 wp = modelMatrix * instanceMatrix * vec4(localPos, 1.0);

    float phase1 = wp.x * 0.13 + wp.z * 0.10 - uTime * uWindSpeed * 2.3;
    float phase2 = wp.x * 0.29 - wp.z * 0.22 - uTime * uWindSpeed * 3.6 + vBladeShade * 6.28;
    float gust = sin(phase1) * 0.72 + sin(phase2) * 0.28;
    float bend = pow(vHeightFrac, 1.75) * uWindStrength;

    wp.x += (gust * 0.55 + 0.18 * uWindStrength) * bend;
    wp.z += (gust * 0.35) * bend;
    wp.y -= abs(gust) * 0.12 * bend;

    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const GRASS_FRAG = /* glsl */ `
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;

  varying float vHeightFrac;
  varying float vBladeShade;
  varying vec3 vWorldPos;

  void main() {
    // 深影草根 -> 飽滿中綠 -> 陽光嫩黃草尖（強化層次對比）
    vec3 rootCol = vec3(0.11, 0.33, 0.18);
    vec3 midCol  = vec3(0.30, 0.65, 0.24);
    vec3 tipCol  = vec3(0.66, 0.87, 0.31);

    vec3 col = mix(rootCol, midCol, smoothstep(0.0, 0.55, vHeightFrac));
    col = mix(col, tipCol, smoothstep(0.45, 1.0, vHeightFrac));

    // 零星手繪小白花／嫩黃野花點綴（僅極少數草尖）
    float flowerMask = step(0.965, vBladeShade) * smoothstep(0.82, 0.96, vHeightFrac);
    col = mix(col, vec3(0.99, 0.95, 0.72), flowerMask * 0.85);

    col *= mix(vec3(0.82, 0.91, 0.92), vec3(1.13, 1.06, 0.88), vBladeShade);
    col *= uTerrainTint;

    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 100.0) * 0.00055);
    col = mix(col, uFogColor, clamp(fogT * 0.78, 0.0, 0.8));

    gl_FragColor = vec4(col, 1.0);
  }
`;

const MAX_GRASS_INSTANCES = 8600;
const GRASS_CELL_SIZE_M = 2.8;
const GRASS_RADIUS_M = 74;

function minDistToDenseSq(dense: ReadonlyArray<{ x: number; z: number }>, x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i]!;
    const dSq = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z);
    if (dSq < best) best = dSq;
  }
  return best;
}

function InstancedSwayingGrass({
  grassHeight,
  inShot,
  occupied,
  adapted,
  frame,
  fps,
  weather,
  cameraPosition,
  cameraTarget,
}: {
  grassHeight?: RoadsidePlan['heights']['carvedAt'];
  inShot: PaintedEnvironmentProps['inShot'];
  occupied: RoadsidePlan['occupied'];
  adapted: AdaptedPaintedScene;
  frame: number;
  fps: number;
  weather: ToonWeather;
  cameraPosition: [number, number, number];
  cameraTarget: [number, number, number];
}) {
  const palette = getWeatherPalette(weather);
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const denseRoute = useMemo(() => buildPaintedDenseRoute(adapted.route, 5), [adapted.route]);
  const grassGeom = useMemo(() => createGrassClumpGeometry(), []);

  const camGroundY = sampleTerrainHeight(adapted.nearTerrain, cameraPosition[0], cameraPosition[2]);
  const camHeightAboveGround = cameraPosition[1] - camGroundY;
  const skipGrass = camHeightAboveGround > 105;

  const focusXZ = useMemo<[number, number]>(() => {
    const dx = cameraTarget[0] - cameraPosition[0];
    const dz = cameraTarget[2] - cameraPosition[2];
    const len = Math.hypot(dx, dz) || 1;
    return [cameraPosition[0] + (dx / len) * 24, cameraPosition[2] + (dz / len) * 24];
  }, [cameraPosition, cameraTarget]);

  const grassMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: GRASS_VERT,
        fragmentShader: GRASS_FRAG,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: frame / fps },
          uWindStrength: { value: palette.windStrength },
          uWindSpeed: { value: palette.windSpeed },
          uFocusXZ: { value: new THREE.Vector2(focusXZ[0], focusXZ[1]) },
          uMaxRadius: { value: GRASS_RADIUS_M },
          uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
          uFogColor: { value: new THREE.Color(palette.fogColor) },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  grassMat.uniforms.uTime!.value = frame / fps;
  grassMat.uniforms.uWindStrength!.value = palette.windStrength;
  grassMat.uniforms.uWindSpeed!.value = palette.windSpeed;
  grassMat.uniforms.uFocusXZ!.value.set(focusXZ[0], focusXZ[1]);
  grassMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  grassMat.uniforms.uFogColor!.value.set(palette.fogColor);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    if (skipGrass) {
      mesh.count = 0;
      return;
    }

    const dummy = new THREE.Object3D();
    const terrain = adapted.nearTerrain;
    const [fx, fz] = focusXZ;
    const minCellX = Math.floor((fx - GRASS_RADIUS_M) / GRASS_CELL_SIZE_M);
    const maxCellX = Math.ceil((fx + GRASS_RADIUS_M) / GRASS_CELL_SIZE_M);
    const minCellZ = Math.floor((fz - GRASS_RADIUS_M) / GRASS_CELL_SIZE_M);
    const maxCellZ = Math.ceil((fz + GRASS_RADIUS_M) / GRASS_CELL_SIZE_M);

    const rSqMax = GRASS_RADIUS_M * GRASS_RADIUS_M;
    const roadClearSq = (PAINTED_ROAD_HALF_WIDTH_M + 1.1) ** 2;
    const vergeBoostSq = 15 * 15;
    let count = 0;

    for (let cx = minCellX; cx <= maxCellX && count < MAX_GRASS_INSTANCES; cx++) {
      for (let cz = minCellZ; cz <= maxCellZ && count < MAX_GRASS_INSTANCES; cz++) {
        const cellCenterX = (cx + 0.5) * GRASS_CELL_SIZE_M;
        const cellCenterZ = (cz + 0.5) * GRASS_CELL_SIZE_M;
        const dFocusSq = (cellCenterX - fx) ** 2 + (cellCenterZ - fz) ** 2;
        if (dFocusSq > rSqMax) continue;

        if (
          cellCenterX < terrain.minX + 10 ||
          cellCenterX > terrain.maxX - 10 ||
          cellCenterZ < terrain.minZ + 10 ||
          cellCenterZ > terrain.maxZ - 10
        ) {
          continue;
        }

        const roadDistSq = minDistToDenseSq(denseRoute, cellCenterX, cellCenterZ);
        if (roadDistSq < roadClearSq) continue;

        const [, ny] = sampleTerrainNormal(terrain, cellCenterX, cellCenterZ, 5);
        if (ny < 0.77) continue;

        const clumpsInCell = roadDistSq < vergeBoostSq ? 7 : 4;
        for (let k = 0; k < clumpsInCell && count < MAX_GRASS_INSTANCES; k++) {
          const jx = hash2D(cx * 7 + k, cz * 13 + 1, 3101);
          const jz = hash2D(cx * 11 + 3, cz * 5 + k, 7213);
          const x = (cx + jx) * GRASS_CELL_SIZE_M;
          const z = (cz + jz) * GRASS_CELL_SIZE_M;
          if (occupied(x, z)) continue;
          const clumpRoadDistSq = minDistToDenseSq(denseRoute, x, z);
          if (clumpRoadDistSq < roadClearSq) continue;
          const clumpRoadDist = Math.sqrt(clumpRoadDistSq);
          // 貼近路肩首排草叢柔和壓低，往外平順過渡至高草海，避免路邊形成 3m 草牆遮住車手
          const vergeFrac = Math.max(
            0,
            Math.min(1, (clumpRoadDist - (PAINTED_ROAD_HALF_WIDTH_M + 1.1)) / 8.0),
          );
          const vergeHeightScale = 0.36 + 0.64 * (vergeFrac * vergeFrac * (3 - 2 * vergeFrac));

          const y = (grassHeight?.(x, z) ?? sampleTerrainHeight(terrain, x, z)) - 0.12;
          const sRand = hash2D(cx * 3 + k, cz * 17 + k, 9011);
          const scaleXZ = 0.85 + sRand * 0.75;
          const scaleY = (0.85 + hash2D(cx + k, cz - k, 4123) * 0.85) * vergeHeightScale * (inShot(x, z) ? 0.34 : 1);
          const rotY = hash2D(cx - k, cz + k * 2, 1187) * Math.PI * 2;

          dummy.position.set(x, y, z);
          dummy.rotation.set(0, rotY, 0);
          dummy.scale.set(scaleXZ, scaleY, scaleXZ);
          dummy.updateMatrix();
          mesh.setMatrixAt(count, dummy.matrix);
          count++;
        }
      }
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  }, [adapted.nearTerrain, denseRoute, focusXZ, skipGrass, occupied, inShot, grassHeight]);

  useEffect(
    () => () => {
      grassGeom.dispose();
      grassMat.dispose();
    },
    [grassGeom, grassMat],
  );

  return (
    <instancedMesh
      ref={meshRef}
      args={[grassGeom, grassMat, MAX_GRASS_INSTANCES]}
      frustumCulled={false}
    />
  );
}

// ───────────────────────── 4. 手繪筆觸葉團樹木 ─────────────────────────

interface TreePlacement {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  colorHex: string;
  isCasuarina: boolean;
}

const PAINTERLY_TREE_GREENS = ['#498d3c', '#3c7a3a', '#5da142', '#2f6a39', '#67a645'] as const;

function generateTreePlacements(adapted: AdaptedPaintedScene, targetCount = 620): TreePlacement[] {
  const rng = createRng(20261125);
  const terrain = adapted.nearTerrain;
  const dense = buildPaintedDenseRoute(adapted.route, 8);
  const hasCoastZone = adapted.zones.some((z) => z.zone === 'coast');
  const denseWithDist = hasCoastZone
    ? dense.map((p, idx) => ({ x: p.x, z: p.z, distM: Math.min(adapted.totalRouteDistM, idx * 8) }))
    : [];
  // 避開魚塭與鹽山範圍，不讓隨機樹長在魚塭水面或鹽山裡
  const clearZones = adapted.features
    .filter((f) => f.kind === 'aquaculture' || f.kind === 'salt_pile')
    .map((f) => ({
      x: (f.lng - adapted.originLng) * adapted.metersPerDegLng,
      z: -(f.lat - adapted.originLat) * adapted.metersPerDegLat,
      rSq: f.kind === 'salt_pile' ? 50 * 50 : 36 * 36,
    }));
  const out: TreePlacement[] = [];
  const margin = Math.min(110, (terrain.maxX - terrain.minX) * 0.1);
  let attempts = 0;

  while (out.length < targetCount && attempts < targetCount * 16) {
    attempts++;
    const x = terrain.minX + margin + rng() * Math.max(10, terrain.maxX - terrain.minX - margin * 2);
    const z = terrain.minZ + margin + rng() * Math.max(10, terrain.maxZ - terrain.minZ - margin * 2);

    const density = fbm2D(x * 0.0075, z * 0.0075, 3, 505);
    if (density < 0.42) continue;

    if (minDistToDenseSq(dense, x, z) < 14.0 * 14.0) continue;
    if (clearZones.some((cz) => (x - cz.x) * (x - cz.x) + (z - cz.z) * (z - cz.z) < cz.rSq)) continue;

    const [, ny] = sampleTerrainNormal(terrain, x, z);
    if (ny < 0.78) continue;

    const y = sampleTerrainHeight(terrain, x, z);
    const scale = 0.9 + rng() * 1.15;
    const rotY = rng() * Math.PI * 2;
    const isCasuarina =
      hasCoastZone && zoneAtLocalXZ(denseWithDist, adapted.zones, x, z, 420) === 'coast';
    const colorHex = isCasuarina
      ? CASUARINA_GREENS[Math.floor(rng() * CASUARINA_GREENS.length)]!
      : PAINTERLY_TREE_GREENS[Math.floor(rng() * PAINTERLY_TREE_GREENS.length)]!;
    out.push({ x, y, z, scale, rotY, colorHex, isCasuarina });
  }
  return out;
}

const CANOPY_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uWindSpeed;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vColor;
  varying vec3 vLocalPos;

  float hash31(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  void main() {
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(0.35, 0.65, 0.32);
    #endif

    float bump = (hash31(floor(position * 4.5) + 0.5) - 0.5) * 0.24;
    vec3 deformed = position + normal * bump;
    vLocalPos = deformed;

    vec4 wp = modelMatrix * instanceMatrix * vec4(deformed, 1.0);
    float sway = sin(wp.x * 0.08 + wp.z * 0.07 - uTime * uWindSpeed * 1.6) * 0.22 * uWindStrength;
    wp.x += sway * max(0.0, deformed.y + 0.5);
    wp.z += sway * 0.6 * max(0.0, deformed.y + 0.5);

    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CANOPY_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vColor;
  varying vec3 vLocalPos;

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
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);

    float dab = vnoise(vLocalPos.xy * 5.5 + vLocalPos.z * 4.2) * 0.65
              + vnoise(vLocalPos.xz * 11.0 + vec2(3.1, 7.4)) * 0.35;
    float light = clamp(dot(N, L) * 0.55 + N.y * 0.45 + (dab - 0.5) * 0.42, -0.3, 1.0);

    vec3 deepShadow = vColor * vec3(0.42, 0.60, 0.72);
    vec3 midLeaf    = vColor * vec3(0.95, 1.00, 0.92);
    vec3 sunlitLeaf = vColor * vec3(1.36, 1.32, 0.88);

    vec3 col = mix(deepShadow, midLeaf, smoothstep(-0.15, 0.36, light));
    col = mix(col, sunlitLeaf, smoothstep(0.32, 0.78, light));
    col *= uTerrainTint;

    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00055);
    col = mix(col, uFogColor, clamp(fogT * 0.84, 0.0, 0.86));

    gl_FragColor = vec4(col, 1.0);
  }
`;

function createCrossedLeafCardGeometry(): THREE.BufferGeometry {
  const planes = [
    { rotY: 0, rotX: 0.15 },
    { rotY: Math.PI / 3, rotX: -0.12 },
    { rotY: (2 * Math.PI) / 3, rotX: 0.1 },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const half = 2.9;

  const basePts = [
    [-half, -half, 0],
    [half, -half, 0],
    [half, half, 0],
    [-half, half, 0],
  ] as const;
  const baseUvs = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ] as const;

  const mat = new THREE.Matrix4();
  const vec = new THREE.Vector3();

  for (let p = 0; p < planes.length; p++) {
    const cfg = planes[p]!;
    mat.makeRotationFromEuler(new THREE.Euler(cfg.rotX, cfg.rotY, 0));
    const baseIdx = p * 4;
    for (let i = 0; i < 4; i++) {
      vec.set(basePts[i]![0], basePts[i]![1], basePts[i]![2]).applyMatrix4(mat);
      positions.push(vec.x, vec.y, vec.z);
      normals.push(vec.x * 0.2, 0.9, vec.z * 0.2);
      uvs.push(baseUvs[i]![0], baseUvs[i]![1]);
    }
    indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx, baseIdx + 2, baseIdx + 3);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

const CANOPY_LOBES: readonly [number, number, number, number, number, number][] = [
  [0.0, 6.2, 0.0, 3.1, 2.5, 3.0],
  [-1.9, 5.1, 0.9, 2.5, 2.0, 2.4],
  [2.0, 5.3, -0.7, 2.6, 2.1, 2.4],
  [-0.7, 4.9, -1.8, 2.3, 1.9, 2.3],
  [0.6, 7.6, 0.3, 2.2, 1.9, 2.1],
];

const TRUNK_VERT = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const TRUNK_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    float light = clamp(dot(N, L) * 0.45 + 0.55, 0.0, 1.0);
    vec3 shadowBark = vec3(0.28, 0.23, 0.22);
    vec3 litBark    = vec3(0.52, 0.39, 0.28);
    vec3 col = mix(shadowBark, litBark, smoothstep(0.15, 0.85, light)) * uTerrainTint;
    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00055);
    col = mix(col, uFogColor, clamp(fogT * 0.82, 0.0, 0.85));
    gl_FragColor = vec4(col, 1.0);
  }
`;

const LEAF_CARD_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uWindSpeed;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(0.35, 0.65, 0.32);
    #endif
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    float sway = sin(wp.x * 0.09 + wp.z * 0.08 - uTime * uWindSpeed * 1.8) * 0.28 * uWindStrength;
    wp.x += sway * uv.y;
    wp.z += sway * 0.6 * uv.y;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const LEAF_CARD_FRAG = /* glsl */ `
  uniform sampler2D uLeafMap;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vColor;

  void main() {
    vec4 tex = texture2D(uLeafMap, vUv);
    if (tex.a < 0.38) discard;

    float topGrad = smoothstep(0.08, 0.92, vUv.y);
    float lum = clamp(tex.g * 0.7 + topGrad * 0.45, 0.0, 1.15);
    vec3 deepLeaf = vColor * vec3(0.55, 0.72, 0.78);
    vec3 litLeaf  = vColor * vec3(1.38, 1.35, 0.92);
    vec3 col = mix(deepLeaf, litLeaf, smoothstep(0.25, 0.95, lum)) * uTerrainTint;

    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00055);
    col = mix(col, uFogColor, clamp(fogT * 0.84, 0.0, 0.86));
    gl_FragColor = vec4(col, 1.0);
  }
`;

function InstancedPainterlyTrees({
  occupied,
  inShot,
  adapted,
  frame,
  fps,
  weather,
  sunDirection,
}: {
  occupied: RoadsidePlan['occupied'];
  inShot: (x: number, z: number) => boolean;
  adapted: AdaptedPaintedScene;
  frame: number;
  fps: number;
  weather: ToonWeather;
  sunDirection: [number, number, number];
}) {
  const palette = getWeatherPalette(weather);
  const allPlacements = useMemo(
    () => generateTreePlacements(adapted, 620).filter(t => !occupied(t.x, t.z) && !inShot(t.x, t.z)),
    [adapted, occupied, inShot],
  );
  const placements = useMemo(() => allPlacements.filter((p) => !p.isCasuarina), [allPlacements]);
  const casuarinas = useMemo(() => allPlacements.filter((p) => p.isCasuarina), [allPlacements]);
  const treeCount = placements.length;
  const lobeCount = treeCount * CANOPY_LOBES.length;
  const casuarinaCount = casuarinas.length;

  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const canopyRef = useRef<THREE.InstancedMesh>(null);
  const leafCardRef = useRef<THREE.InstancedMesh>(null);
  const casuarinaTrunkRef = useRef<THREE.InstancedMesh>(null);
  const casuarinaFoliageRef = useRef<THREE.InstancedMesh>(null);

  const geoms = useMemo(() => {
    const cas = casuarinaCount > 0 ? createCasuarinaGeometries() : null;
    return {
      trunk: new THREE.CylinderGeometry(0.36, 0.68, 5.2, 7),
      canopy: new THREE.IcosahedronGeometry(1, 2),
      leafCard: createCrossedLeafCardGeometry(),
      casuarinaTrunk: cas?.trunkGeo ?? null,
      casuarinaFoliage: cas?.foliageGeo ?? null,
    };
  }, [casuarinaCount]);

  const leafTexture = useMemo(() => getPainterlyLeafTexture(), []);

  const mats = useMemo(() => {
    const trunk = new THREE.ShaderMaterial({
      vertexShader: TRUNK_VERT,
      fragmentShader: TRUNK_FRAG,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
        uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
        uFogColor: { value: new THREE.Color(palette.fogColor) },
      },
    });
    const canopy = new THREE.ShaderMaterial({
      vertexShader: CANOPY_VERT,
      fragmentShader: CANOPY_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uWindStrength: { value: palette.windStrength },
        uWindSpeed: { value: palette.windSpeed },
        uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
        uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
        uFogColor: { value: new THREE.Color(palette.fogColor) },
      },
    });
    const leafCard = new THREE.ShaderMaterial({
      vertexShader: LEAF_CARD_VERT,
      fragmentShader: LEAF_CARD_FRAG,
      side: THREE.DoubleSide,
      uniforms: {
        uLeafMap: { value: leafTexture },
        uTime: { value: 0 },
        uWindStrength: { value: palette.windStrength },
        uWindSpeed: { value: palette.windSpeed },
        uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
        uFogColor: { value: new THREE.Color(palette.fogColor) },
      },
    });
    return { trunk, canopy, leafCard };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leafTexture]);

  mats.trunk.uniforms.uSunDir!.value.set(...sunDirection).normalize();
  mats.trunk.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  mats.trunk.uniforms.uFogColor!.value.set(palette.fogColor);

  mats.canopy.uniforms.uTime!.value = frame / fps;
  mats.canopy.uniforms.uWindStrength!.value = palette.windStrength;
  mats.canopy.uniforms.uWindSpeed!.value = palette.windSpeed;
  mats.canopy.uniforms.uSunDir!.value.set(...sunDirection).normalize();
  mats.canopy.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  mats.canopy.uniforms.uFogColor!.value.set(palette.fogColor);

  mats.leafCard.uniforms.uTime!.value = frame / fps;
  mats.leafCard.uniforms.uWindStrength!.value = palette.windStrength;
  mats.leafCard.uniforms.uWindSpeed!.value = palette.windSpeed;
  mats.leafCard.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  mats.leafCard.uniforms.uFogColor!.value.set(palette.fogColor);

  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    let lobeIdx = 0;
    for (let i = 0; i < treeCount; i++) {
      const t = placements[i]!;
      const s = t.scale;
      const cosR = Math.cos(t.rotY);
      const sinR = Math.sin(t.rotY);

      dummy.position.set(t.x, t.y + 2.3 * s, t.z);
      dummy.rotation.set(0.04, t.rotY, -0.03);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      trunkRef.current?.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x, t.y + 6.1 * s, t.z);
      dummy.rotation.set(0, t.rotY * 1.3, 0);
      dummy.scale.set(s * 1.55, s * 1.32, s * 1.55);
      dummy.updateMatrix();
      leafCardRef.current?.setMatrixAt(i, dummy.matrix);
      color.set(t.colorHex);
      leafCardRef.current?.setColorAt(i, color);

      for (let l = 0; l < CANOPY_LOBES.length; l++) {
        const [lx, ly, lz, sx, sy, sz] = CANOPY_LOBES[l]!;
        const wx = t.x + (lx * cosR - lz * sinR) * s;
        const wz = t.z + (lx * sinR + lz * cosR) * s;
        const wy = t.y + ly * s;

        dummy.position.set(wx, wy, wz);
        dummy.rotation.set(l * 0.4, t.rotY + l * 0.9, l * 0.25);
        dummy.scale.set(sx * s, sy * s, sz * s);
        dummy.updateMatrix();
        canopyRef.current?.setMatrixAt(lobeIdx, dummy.matrix);

        color.set(t.colorHex);
        if (l === 4) color.offsetHSL(-0.02, 0.06, 0.08);
        else if (l === 1 || l === 3) color.offsetHSL(0.02, -0.02, -0.05);
        canopyRef.current?.setColorAt(lobeIdx, color);
        lobeIdx++;
      }
    }

    for (let i = 0; i < casuarinaCount; i++) {
      const t = casuarinas[i]!;
      const s = t.scale * 1.05;
      dummy.position.set(t.x, t.y - 0.15, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.scale.set(s, s * 1.12, s);
      dummy.updateMatrix();
      casuarinaTrunkRef.current?.setMatrixAt(i, dummy.matrix);
      casuarinaFoliageRef.current?.setMatrixAt(i, dummy.matrix);
      color.set(t.colorHex);
      casuarinaFoliageRef.current?.setColorAt(i, color);
    }

    for (const ref of [trunkRef, canopyRef, leafCardRef, casuarinaTrunkRef, casuarinaFoliageRef]) {
      if (ref.current) {
        ref.current.instanceMatrix.needsUpdate = true;
        if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true;
      }
    }
  }, [placements, treeCount, casuarinas, casuarinaCount, palette]);

  useEffect(
    () => () => {
      geoms.trunk.dispose();
      geoms.canopy.dispose();
      geoms.leafCard.dispose();
      geoms.casuarinaTrunk?.dispose();
      geoms.casuarinaFoliage?.dispose();
      mats.trunk.dispose();
      mats.canopy.dispose();
      mats.leafCard.dispose();
    },
    [geoms, mats],
  );

  if (treeCount === 0 && casuarinaCount === 0) return null;

  return (
    <group>
      {treeCount > 0 && (
        <>
          <instancedMesh ref={trunkRef} args={[geoms.trunk, mats.trunk, treeCount]} frustumCulled={false} />
          <instancedMesh ref={canopyRef} args={[geoms.canopy, mats.canopy, lobeCount]} frustumCulled={false} />
          <instancedMesh ref={leafCardRef} args={[geoms.leafCard, mats.leafCard, treeCount]} frustumCulled={false} />
        </>
      )}
      {casuarinaCount > 0 && geoms.casuarinaTrunk && geoms.casuarinaFoliage && (
        <>
          <instancedMesh
            ref={casuarinaTrunkRef}
            args={[geoms.casuarinaTrunk, mats.trunk, casuarinaCount]}
            frustumCulled={false}
          />
          <instancedMesh
            ref={casuarinaFoliageRef}
            args={[geoms.casuarinaFoliage, mats.canopy, casuarinaCount]}
            frustumCulled={false}
          />
        </>
      )}
    </group>
  );
}

// ───────────────────────── 整合元件 ─────────────────────────

interface PaintedEnvironmentProps {
  grassHeight?: RoadsidePlan['heights']['carvedAt'];
  occupied: RoadsidePlan['occupied'];
  inShot: (x: number, z: number) => boolean;
  adapted: AdaptedPaintedScene;
  frame: number;
  fps: number;
  weather: ToonWeather;
  sunDirection: [number, number, number];
  cameraPosition: [number, number, number];
  cameraTarget: [number, number, number];
  introCloudOpacity: number;
  overview?: number;
  closing?: boolean;
  /** 沒有真實地圖資料時才隨機種樹；有地圖時樹由地圖圖層依綠地種 */
  randomTrees?: boolean;
}

export function PaintedEnvironment({
  grassHeight,
  occupied,
  inShot,
  adapted,
  frame,
  fps,
  weather,
  sunDirection,
  cameraPosition,
  cameraTarget,
  introCloudOpacity,
  overview = 0,
  randomTrees = true,
  closing = false,
}: PaintedEnvironmentProps) {
  const startPt = adapted.route[0]!;
  const endPt = adapted.route[adapted.route.length - 1]!;
  // Any route climbing into the closing pull-out can intersect or look down through
  // low cumulus shells before overview zoom starts. Fade opaque clouds cleanly as it rises.
  const cloudFade = closing
    ? THREE.MathUtils.smoothstep(cameraPosition[1] - endPt.y, 80, 280)
    : 0;
  return (
    <group>
      <SkyDome
        weather={weather}
        frame={frame}
        fps={fps}
        sunDirection={sunDirection}
        cameraPosition={cameraPosition}
      />
      <PainterlyClouds
        frame={frame}
        fps={fps}
        weather={weather}
        sunDirection={sunDirection}
        startPoint={[startPt.x, startPt.y, startPt.z]}
        introCloudOpacity={introCloudOpacity}
        overview={Math.max(overview, cloudFade)}
      />
      {randomTrees && (
        <InstancedSwayingGrass
          grassHeight={grassHeight}
          inShot={inShot}
          occupied={occupied}
          adapted={adapted}
          frame={frame}
          fps={fps}
          weather={weather}
          cameraPosition={cameraPosition}
          cameraTarget={cameraTarget}
        />
      )}
      {randomTrees && (
        <InstancedPainterlyTrees
          occupied={occupied}
          inShot={inShot}
          adapted={adapted}
          frame={frame}
          fps={fps}
          weather={weather}
          sunDirection={sunDirection}
        />
      )}
    </group>
  );
}
