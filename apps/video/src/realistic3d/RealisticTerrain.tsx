/**
 * 寫實黃昏風地形、層層遠山、Three.js Water 海岸與山谷薄霧（realistic3d）：
 * - 近景地形：沿用陽明山真實 SRTM 網格並削整路基，以坡度（`N.y`）與高度平滑混合 Poly Haven
 *   `leafy_grass` 與 `cliff_side` PBR 貼圖（albedo + normal + roughness），無素材時無縫用程式化貼圖；
 * - 遠景山脈：陽明山 ±18 km 遠景地形，加入空氣透視、夕陽輪廓光與暮夜冷暖分層；
 * - 海洋：Three.js 內建 `Water`（`three/examples/jsm/objects/Water.js`），放置於 Y = -72 m 低谷灣區，
 *   以確定性 `time = frame / fps` 驅動海波與落日／月光海面反光；
 * - 山谷薄霧：於山谷低處分層擺放半透明流動薄霧層，營造層次感與空氣深度。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Water } from 'three/examples/jsm/objects/Water.js';
import type { AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid } from '../toon/types.js';
import type { PbrTextureSet } from './assets.js';
import { REALISTIC_ROUTE_TANGENT_WINDOW_M, REALISTIC_SEA_LEVEL_Y } from './constants.js';
import type { TimeOfDayState } from './timeOfDay.js';

interface DensePoint {
  x: number;
  y: number;
  z: number;
}

function buildDenseRoute(route: readonly ToonRoutePoint[], stepM = 6): DensePoint[] {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const pts: DensePoint[] = [];
  for (let i = 0; i < count; i++) {
    const d = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, d, REALISTIC_ROUTE_TANGENT_WINDOW_M);
    pts.push({ x: s.x, y: s.y, z: s.z });
  }
  return pts;
}

function nearestDenseSample(
  dense: readonly DensePoint[],
  x: number,
  z: number,
): { distSq: number; roadY: number } {
  let bestDistSq = Infinity;
  let bestY = 0;
  for (let i = 0; i < dense.length - 1; i++) {
    const a = dense[i]!;
    const b = dense[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lenSq));
    }
    const px = a.x + dx * t;
    const pz = a.z + dz * t;
    const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestY = a.y + (b.y - a.y) * t;
    }
  }
  return { distSq: bestDistSq, roadY: bestY };
}

function buildNearTerrainGeometry(
  grid: ToonTerrainGrid,
  route: readonly ToonRoutePoint[],
): THREE.BufferGeometry {
  const { cols, rows, minX, maxX, minZ, maxZ, heights } = grid;
  const dense = buildDenseRoute(route, 6);
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  for (let r = 0; r < rows; r++) {
    const vz = r / (rows - 1);
    const z = minZ + vz * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const ux = c / (cols - 1);
      const x = minX + ux * (maxX - minX);
      const idx = r * cols + c;
      let y = heights[idx] ?? 0;

      // 沿道路削整路基，避免地形穿刺路面或出現懸空落差
      const nearest = nearestDenseSample(dense, x, z);
      if (nearest.distSq < 30 * 30) {
        const d = Math.sqrt(nearest.distSq);
        const t = Math.max(0, Math.min(1, (d - 9.5) / 20.5));
        const smooth = t * t * (3 - 2 * t);
        const shelfY = nearest.roadY - 0.22;
        y = shelfY * (1 - smooth) + y * smooth;
      }

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = ux;
      uvs[idx * 2 + 1] = vz;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function sampleGridBilinear(grid: ToonTerrainGrid, x: number, z: number): number {
  const u = ((x - grid.minX) / Math.max(1e-6, grid.maxX - grid.minX)) * (grid.cols - 1);
  const v = ((z - grid.minZ) / Math.max(1e-6, grid.maxZ - grid.minZ)) * (grid.rows - 1);
  const c0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(u)));
  const r0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(v)));
  const fx = Math.max(0, Math.min(1, u - c0));
  const fz = Math.max(0, Math.min(1, v - r0));
  // Smoothstep 插值消除粗網格折稜
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const h00 = grid.heights[r0 * grid.cols + c0] ?? 0;
  const h10 = grid.heights[r0 * grid.cols + c0 + 1] ?? h00;
  const h01 = grid.heights[(r0 + 1) * grid.cols + c0] ?? h00;
  const h11 = grid.heights[(r0 + 1) * grid.cols + c0 + 1] ?? h00;
  return (h00 * (1 - sx) + h10 * sx) * (1 - sz) + (h01 * (1 - sx) + h11 * sx) * sz;
}

function ridgeDetailNoise(x: number, z: number): number {
  const n1 = Math.sin(x * 0.0019 + z * 0.0013) * Math.cos(z * 0.0021 - x * 0.0009);
  const n2 = Math.sin(x * 0.0047 - z * 0.0039 + 1.4) * 0.5;
  const n3 = Math.cos(x * 0.0091 + z * 0.0073 + 2.7) * 0.25;
  return (1 - Math.abs(n1)) * 28 + n2 * 14 + n3 * 7;
}

function buildFarTerrainGeometry(
  far: ToonTerrainGrid,
  near: ToonTerrainGrid,
): THREE.BufferGeometry {
  // 重採樣為 225×225 平滑高解析遠山網格（搭配山脊細節），消除原始粗格點的三角切面感
  const cols = 225;
  const rows = 225;
  const { minX, maxX, minZ, maxZ } = far;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);

  const innerMinX = near.minX + 110;
  const innerMaxX = near.maxX - 110;
  const innerMinZ = near.minZ + 110;
  const innerMaxZ = near.maxZ - 110;

  for (let r = 0; r < rows; r++) {
    const vz = r / (rows - 1);
    const z = minZ + vz * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const ux = c / (cols - 1);
      const x = minX + ux * (maxX - minX);
      const idx = r * cols + c;

      // 5 點核平滑採樣真實遠景高程，再加上細膩山稜起伏
      let y =
        sampleGridBilinear(far, x, z) * 0.44 +
        sampleGridBilinear(far, x + 220, z) * 0.14 +
        sampleGridBilinear(far, x - 220, z) * 0.14 +
        sampleGridBilinear(far, x, z + 220) * 0.14 +
        sampleGridBilinear(far, x, z - 220) * 0.14;

      // 在遠岸形成層層疊疊的柔和遠山稜線（海平面以上增添自然山脊細節）
      if (y > REALISTIC_SEA_LEVEL_Y - 35) {
        const above = Math.max(0, Math.min(1, (y - (REALISTIC_SEA_LEVEL_Y - 35)) / 90));
        y += ridgeDetailNoise(x, z) * above;
      }

      // 遠方海平線極遠處（r > 8500 m）在西側與西北側微微浮現層層遠山剪影
      const distFromOrigin = Math.hypot(x, z);
      if (distFromOrigin > 7800 && x < -2500) {
        const farBand = Math.max(0, Math.min(1, (distFromOrigin - 7800) / 3800));
        const azimuthBias = Math.max(0, Math.min(1, (-x / Math.max(1, distFromOrigin) - 0.35) * 1.8));
        const chain =
          Math.pow(0.5 + 0.5 * Math.sin(z * 0.00055 + x * 0.00025 + 1.1), 1.4) * 280 +
          Math.pow(0.5 + 0.5 * Math.cos(z * 0.0012 - x * 0.0004), 1.6) * 130;
        const distantPeakY = REALISTIC_SEA_LEVEL_Y - 20 + chain * farBand * azimuthBias;
        y = Math.max(y, distantPeakY);
      }

      if (x > innerMinX && x < innerMaxX && z > innerMinZ && z < innerMaxZ) {
        y -= 48;
      } else {
        const dx = Math.max(0, innerMinX - x, x - innerMaxX);
        const dz = Math.max(0, innerMinZ - z, z - innerMaxZ);
        const edgeDist = Math.hypot(dx, dz);
        if (edgeDist < 420) {
          const t = edgeDist / 420;
          y -= (1 - t * t * (3 - 2 * t)) * 24;
        }
      }

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const TERRAIN_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * 近景寫實 PBR 地形著色器：
 * 依坡度（N.y）與海拔平滑混合草地貼圖與崖壁岩石貼圖，含切空間法線擾動、粗糙度 GGX 高光、
 * 夕陽暖色主光、冷色月光輪廓光、車隊前燈微幅補光與山谷空氣透視霧。
 */
const NEAR_TERRAIN_FRAG = /* glsl */ `
  uniform sampler2D uGrassMap;
  uniform sampler2D uGrassNormal;
  uniform sampler2D uGrassRough;
  uniform sampler2D uRockMap;
  uniform sampler2D uRockNormal;
  uniform sampler2D uRockRough;

  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  uniform vec3 uMoonDir;
  uniform float uMoonIntensity;
  uniform vec3 uHemiSky;
  uniform vec3 uHemiGround;
  uniform float uHemiIntensity;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uValleyMistColor;
  uniform float uValleyMistOpacity;
  uniform float uSeaLevelY;
  uniform vec3 uPelotonPos;
  uniform float uHeadlightBoost;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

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

  vec3 toLinear(vec3 c) {
    return pow(max(c, vec3(0.0)), vec3(2.2));
  }

  void main() {
    vec3 geomN = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // 雙尺度世界座標平鋪（減少重複感）
    vec2 grassUv1 = vWorldPos.xz * 0.042;
    vec2 grassUv2 = vWorldPos.xz * 0.011 + vec2(0.37, 0.71);
    vec2 rockUv1  = vWorldPos.xz * 0.032 + vec2(vWorldPos.y * 0.018, 0.0);
    vec2 rockUv2  = vWorldPos.xz * 0.009 + vec2(0.19, 0.53);

    vec3 grassAlb = mix(
      toLinear(texture2D(uGrassMap, grassUv1).rgb),
      toLinear(texture2D(uGrassMap, grassUv2).rgb),
      0.38
    );
    vec3 rockAlb = mix(
      toLinear(texture2D(uRockMap, rockUv1).rgb),
      toLinear(texture2D(uRockMap, rockUv2).rgb),
      0.42
    );

    vec3 grassNts = texture2D(uGrassNormal, grassUv1).xyz * 2.0 - 1.0;
    vec3 rockNts  = texture2D(uRockNormal, rockUv1).xyz * 2.0 - 1.0;
    float grassR  = texture2D(uGrassRough, grassUv1).r;
    float rockR   = texture2D(uRockRough, rockUv1).r;

    // 依坡度與微雜訊混合翠綠山坡草地與岩石（校準色調避免黃昏夕陽下過紅偏土）
    float macroNoise = vnoise(vWorldPos.xz * 0.0075);
    float slopeGrass = smoothstep(0.66, 0.85, geomN.y + (macroNoise - 0.5) * 0.14);
    float coastRock = 1.0 - smoothstep(uSeaLevelY + 2.0, uSeaLevelY + 32.0, vWorldPos.y);
    float grassWeight = clamp(slopeGrass * (1.0 - coastRock * 0.92), 0.0, 1.0);

    vec3 lushGrass = mix(grassAlb * vec3(0.42, 0.95, 0.44), vec3(0.06, 0.14, 0.055), 0.28);
    vec3 coolRock  = rockAlb * vec3(0.62, 0.66, 0.68);
    vec3 albedo = mix(coolRock, lushGrass, grassWeight);
    // 遠近植被大尺度色調起伏
    albedo *= (0.76 + 0.38 * macroNoise);
    // 海水浸濕的海岸帶略暗且較光滑
    float wetBand = 1.0 - smoothstep(uSeaLevelY - 1.0, uSeaLevelY + 8.0, vWorldPos.y);
    albedo *= mix(1.0, 0.52, wetBand);

    float rough = mix(rockR, grassR, grassWeight);
    rough = clamp(mix(rough, 0.25, wetBand * 0.7), 0.22, 0.96);

    // 近似切空間法線擾動（世界 XZ 基底）
    vec3 nTs = normalize(mix(rockNts, grassNts, grassWeight));
    vec3 T = normalize(cross(vec3(0.0, 0.0, 1.0), geomN) + vec3(1e-4, 0.0, 0.0));
    vec3 B = normalize(cross(geomN, T));
    vec3 N = normalize(geomN + (T * nTs.x + B * nTs.y) * 0.42);

    // 1. 夕陽直射光 + 簡化 GGX 高光
    vec3 Lsun = normalize(vec3(uSunDir.x, max(0.04, uSunDir.y + 0.05), uSunDir.z));
    float ndlSun = max(0.0, dot(N, Lsun));
    vec3 Hsun = normalize(Lsun + V);
    float specPow = mix(48.0, 6.0, rough);
    float specSun = pow(max(0.0, dot(N, Hsun)), specPow) * (1.0 - rough) * 0.32 * ndlSun;
    vec3 lit = (albedo * ndlSun + vec3(specSun)) * uSunColor * uSunIntensity;

    // 2. 月光冷色微光（入夜後提供山脊立體感）
    vec3 Lmoon = normalize(uMoonDir);
    float ndlMoon = max(0.0, dot(N, Lmoon));
    lit += albedo * ndlMoon * vec3(0.42, 0.56, 0.88) * uMoonIntensity;

    // 3. 天穹／地表半球間接光
    float hemiT = N.y * 0.5 + 0.5;
    vec3 hemi = mix(uHemiGround, uHemiSky, hemiT) * uHemiIntensity;
    lit += albedo * hemi * 0.85;

    // 4. 車隊前燈對鄰近路肩草坡的柔和暖光反射
    vec3 toPeloton = vWorldPos - uPelotonPos;
    float pDist = length(toPeloton);
    float pAtten = exp(-pDist * 0.045) * 0.38 * uHeadlightBoost;
    lit += albedo * vec3(1.0, 0.90, 0.72) * pAtten;

    // 5. 距離空氣透視霧 + 低谷薄霧
    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-camDist * uFogDensity);
    float valleyH = 1.0 - smoothstep(uSeaLevelY + 10.0, uSeaLevelY + 145.0, vWorldPos.y);
    float valleyT = valleyH * smoothstep(220.0, 1400.0, camDist) * uValleyMistOpacity;

    lit = mix(lit, uValleyMistColor, clamp(valleyT, 0.0, 0.72));
    lit = mix(lit, uFogColor, clamp(fogT * 0.92, 0.0, 0.94));

    gl_FragColor = vec4(lit, 1.0);
  }
`;

/** 遠景層層山脈著色器（空氣透視 + 夕陽邊緣暖光 + 山谷薄霧） */
const FAR_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  uniform vec3 uMoonDir;
  uniform float uMoonIntensity;
  uniform vec3 uHemiSky;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uValleyMistColor;
  uniform float uValleyMistOpacity;
  uniform float uSeaLevelY;
  uniform vec4 uNearBounds;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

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
    if (
      vWorldPos.x > uNearBounds.x + 80.0 &&
      vWorldPos.x < uNearBounds.y - 80.0 &&
      vWorldPos.z > uNearBounds.z + 80.0 &&
      vWorldPos.z < uNearBounds.w - 80.0
    ) {
      discard;
    }

    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float camDist = length(cameraPosition - vWorldPos);
    float patchN = vnoise(vWorldPos.xz * 0.0016 + vec2(1.7, 5.2));

    // 深林山坡與高崖岩石混色
    vec3 forest = mix(vec3(0.055, 0.095, 0.068), vec3(0.095, 0.145, 0.085), patchN);
    vec3 cliff  = vec3(0.11, 0.105, 0.10);
    vec3 baseCol = mix(cliff, forest, smoothstep(0.68, 0.86, N.y));

    vec3 Lsun = normalize(vec3(uSunDir.x, max(0.03, uSunDir.y + 0.04), uSunDir.z));
    float ndlSun = max(0.0, dot(N, Lsun));
    float ndlMoon = max(0.0, dot(N, normalize(uMoonDir)));

    // 夕陽背光山脊輪廓暖色散射
    float rim = pow(1.0 - max(0.0, dot(N, V)), 2.5) * max(0.0, dot(V, -Lsun));

    vec3 col = baseCol * (
      uSunColor * ndlSun * uSunIntensity * 0.72 +
      vec3(0.35, 0.48, 0.78) * ndlMoon * uMoonIntensity * 0.65 +
      uHemiSky * 0.28
    );
    col += uSunColor * rim * uSunIntensity * 0.14;

    // 層層遠山空氣透視（距離越遠霧感越深，山谷低處加強薄霧層次）
    float valleyFactor = 1.0 - smoothstep(uSeaLevelY - 10.0, uSeaLevelY + 210.0, vWorldPos.y);
    float distLayer = 1.0 - exp(-max(0.0, camDist - 350.0) * (uFogDensity * 0.88));
    float valleyT = valleyFactor * smoothstep(500.0, 2600.0, camDist) * (uValleyMistOpacity * 1.15);

    col = mix(col, uValleyMistColor, clamp(valleyT, 0.0, 0.78));
    col = mix(col, uFogColor, clamp(distLayer, 0.08, 0.95));

    gl_FragColor = vec4(col, 1.0);
  }
`;

const MIST_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MIST_FRAG = /* glsl */ `
  uniform vec3 uMistColor;
  uniform float uOpacity;
  uniform float uTime;
  uniform float uSeed;

  varying vec2 vUv;
  varying vec3 vWorldPos;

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
    float a = 0.55;
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p *= 2.04;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 centered = vUv * 2.0 - 1.0;
    float radial = 1.0 - smoothstep(0.25, 0.98, length(centered));
    if (radial <= 0.001) discard;

    vec2 drift = vec2(uTime * 0.012 + uSeed, -uTime * 0.007 - uSeed * 0.6);
    float n = fbm(vUv * 4.5 + drift) * 0.7 + fbm(vUv * 10.0 - drift * 1.4) * 0.3;
    float cloud = smoothstep(0.32, 0.82, n);
    float alpha = radial * cloud * uOpacity;
    if (alpha < 0.005) discard;

    gl_FragColor = vec4(uMistColor, alpha);
  }
`;

interface RealisticTerrainProps {
  adapted: AdaptedPaintedScene;
  grassTex: PbrTextureSet;
  rockTex: PbrTextureSet;
  waterNormals: THREE.DataTexture;
  tod: TimeOfDayState;
  pelotonPos: [number, number, number];
  timeSec: number;
}

/** 固定於西側與北側山谷低處的多層薄霧帶 */
const VALLEY_MIST_LAYERS: ReadonlyArray<{
  pos: [number, number, number];
  size: [number, number];
  seed: number;
  opacityScale: number;
}> = [
  { pos: [-780, -30, 260], size: [1800, 1500], seed: 1.3, opacityScale: 0.68 },
  { pos: [-1420, -44, -220], size: [2600, 2200], seed: 3.7, opacityScale: 0.72 },
  { pos: [-2250, -32, -880], size: [3400, 2600], seed: 6.1, opacityScale: 0.64 },
  { pos: [-1100, 12, -1350], size: [2400, 1900], seed: 8.9, opacityScale: 0.55 },
  { pos: [-2900, -48, 1250], size: [3600, 2800], seed: 11.4, opacityScale: 0.52 },
];

export function RealisticTerrain({
  adapted,
  grassTex,
  rockTex,
  waterNormals,
  tod,
  pelotonPos,
  timeSec,
}: RealisticTerrainProps) {
  const nearGeom = useMemo(
    () => buildNearTerrainGeometry(adapted.nearTerrain, adapted.route),
    [adapted],
  );
  const farGeom = useMemo(
    () =>
      adapted.farTerrain
        ? buildFarTerrainGeometry(adapted.farTerrain, adapted.nearTerrain)
        : null,
    [adapted],
  );

  // 1. 近景坡度混合 PBR 材質
  const nearMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: TERRAIN_VERT,
        fragmentShader: NEAR_TERRAIN_FRAG,
        uniforms: {
          uGrassMap: { value: grassTex.map },
          uGrassNormal: { value: grassTex.normalMap },
          uGrassRough: { value: grassTex.roughnessMap },
          uRockMap: { value: rockTex.map },
          uRockNormal: { value: rockTex.normalMap },
          uRockRough: { value: rockTex.roughnessMap },
          uSunDir: { value: new THREE.Vector3(...tod.sunDirection) },
          uSunColor: { value: new THREE.Color(tod.sunLightColor) },
          uSunIntensity: { value: tod.sunLightIntensity },
          uMoonDir: { value: new THREE.Vector3(...tod.moonDirection) },
          uMoonIntensity: { value: tod.moonLightIntensity },
          uHemiSky: { value: new THREE.Color(tod.hemiSkyColor) },
          uHemiGround: { value: new THREE.Color(tod.hemiGroundColor) },
          uHemiIntensity: { value: tod.hemiIntensity },
          uFogColor: { value: new THREE.Color(tod.fogColor) },
          uFogDensity: { value: tod.fogDensity },
          uValleyMistColor: { value: new THREE.Color(tod.valleyMistColor) },
          uValleyMistOpacity: { value: tod.valleyMistOpacity },
          uSeaLevelY: { value: REALISTIC_SEA_LEVEL_Y },
          uPelotonPos: { value: new THREE.Vector3(...pelotonPos) },
          uHeadlightBoost: { value: tod.headlightIntensity },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  nearMat.uniforms.uGrassMap!.value = grassTex.map;
  nearMat.uniforms.uGrassNormal!.value = grassTex.normalMap;
  nearMat.uniforms.uGrassRough!.value = grassTex.roughnessMap;
  nearMat.uniforms.uRockMap!.value = rockTex.map;
  nearMat.uniforms.uRockNormal!.value = rockTex.normalMap;
  nearMat.uniforms.uRockRough!.value = rockTex.roughnessMap;
  nearMat.uniforms.uSunDir!.value.set(...tod.sunDirection).normalize();
  nearMat.uniforms.uSunColor!.value.set(tod.sunLightColor);
  nearMat.uniforms.uSunIntensity!.value = tod.sunLightIntensity;
  nearMat.uniforms.uMoonDir!.value.set(...tod.moonDirection).normalize();
  nearMat.uniforms.uMoonIntensity!.value = tod.moonLightIntensity;
  nearMat.uniforms.uHemiSky!.value.set(tod.hemiSkyColor);
  nearMat.uniforms.uHemiGround!.value.set(tod.hemiGroundColor);
  nearMat.uniforms.uHemiIntensity!.value = tod.hemiIntensity;
  nearMat.uniforms.uFogColor!.value.set(tod.fogColor);
  nearMat.uniforms.uFogDensity!.value = tod.fogDensity;
  nearMat.uniforms.uValleyMistColor!.value.set(tod.valleyMistColor);
  nearMat.uniforms.uValleyMistOpacity!.value = tod.valleyMistOpacity;
  nearMat.uniforms.uPelotonPos!.value.set(...pelotonPos);
  nearMat.uniforms.uHeadlightBoost!.value = tod.headlightIntensity;

  // 2. 遠景層層山脈材質
  const farMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: TERRAIN_VERT,
        fragmentShader: FAR_TERRAIN_FRAG,
        uniforms: {
          uSunDir: { value: new THREE.Vector3(...tod.sunDirection) },
          uSunColor: { value: new THREE.Color(tod.sunLightColor) },
          uSunIntensity: { value: tod.sunLightIntensity },
          uMoonDir: { value: new THREE.Vector3(...tod.moonDirection) },
          uMoonIntensity: { value: tod.moonLightIntensity },
          uHemiSky: { value: new THREE.Color(tod.hemiSkyColor) },
          uFogColor: { value: new THREE.Color(tod.fogColor) },
          uFogDensity: { value: tod.fogDensity },
          uValleyMistColor: { value: new THREE.Color(tod.valleyMistColor) },
          uValleyMistOpacity: { value: tod.valleyMistOpacity },
          uSeaLevelY: { value: REALISTIC_SEA_LEVEL_Y },
          uNearBounds: {
            value: new THREE.Vector4(
              adapted.nearTerrain.minX,
              adapted.nearTerrain.maxX,
              adapted.nearTerrain.minZ,
              adapted.nearTerrain.maxZ,
            ),
          },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adapted.nearTerrain],
  );

  farMat.uniforms.uSunDir!.value.set(...tod.sunDirection).normalize();
  farMat.uniforms.uSunColor!.value.set(tod.sunLightColor);
  farMat.uniforms.uSunIntensity!.value = tod.sunLightIntensity;
  farMat.uniforms.uMoonDir!.value.set(...tod.moonDirection).normalize();
  farMat.uniforms.uMoonIntensity!.value = tod.moonLightIntensity;
  farMat.uniforms.uHemiSky!.value.set(tod.hemiSkyColor);
  farMat.uniforms.uFogColor!.value.set(tod.fogColor);
  farMat.uniforms.uFogDensity!.value = tod.fogDensity;
  farMat.uniforms.uValleyMistColor!.value.set(tod.valleyMistColor);
  farMat.uniforms.uValleyMistOpacity!.value = tod.valleyMistOpacity;

  // 3. Three.js 內建 Water 海面（置於西／西南低谷與遠方海岸，純由 frame/fps 驅動）
  const waterMesh = useMemo(() => {
    const geom = new THREE.PlaneGeometry(34000, 34000);
    const w = new Water(geom, {
      textureWidth: 512,
      textureHeight: 512,
      waterNormals,
      sunDirection: new THREE.Vector3(...tod.sunDirection).normalize(),
      sunColor: new THREE.Color(tod.waterSunColor),
      waterColor: new THREE.Color(tod.waterColor),
      distortionScale: 1.55,
      fog: true,
    });
    w.rotation.x = -Math.PI / 2;
    w.position.set(0, REALISTIC_SEA_LEVEL_Y, 0);
    w.material.uniforms.size!.value = 2.2;
    return w;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waterNormals]);

  // 更新海面波紋時間、落日／月光海面反光方向與海色
  const waterLightDir = useMemo(() => new THREE.Vector3(), []);
  // 太陽沉入地平線後，海面反光從夕陽漸漸轉由月亮接棒
  const moonMix = Math.max(0, Math.min(1, (tod.progress - 0.35) / 0.55));
  waterLightDir
    .set(
      tod.sunDirection[0] * (1 - moonMix) + tod.moonDirection[0] * moonMix,
      Math.max(0.06, tod.sunDirection[1] * (1 - moonMix) + tod.moonDirection[1] * moonMix),
      tod.sunDirection[2] * (1 - moonMix) + tod.moonDirection[2] * moonMix,
    )
    .normalize();
  waterMesh.material.uniforms.time!.value = timeSec * 0.55;
  waterMesh.material.uniforms.sunDirection!.value.copy(waterLightDir);
  waterMesh.material.uniforms.sunColor!.value
    .set(tod.waterSunColor)
    .multiplyScalar(tod.waterSunIntensity);
  waterMesh.material.uniforms.waterColor!.value.set(tod.waterColor);

  // 4. 山谷分層薄霧材質
  const mistMats = useMemo(
    () =>
      VALLEY_MIST_LAYERS.map(
        (layer) =>
          new THREE.ShaderMaterial({
            vertexShader: MIST_VERT,
            fragmentShader: MIST_FRAG,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            uniforms: {
              uMistColor: { value: new THREE.Color(tod.valleyMistColor) },
              uOpacity: { value: tod.valleyMistOpacity * layer.opacityScale },
              uTime: { value: timeSec },
              uSeed: { value: layer.seed },
            },
          }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  mistMats.forEach((m, i) => {
    const layer = VALLEY_MIST_LAYERS[i]!;
    m.uniforms.uMistColor!.value.set(tod.valleyMistColor);
    m.uniforms.uOpacity!.value = tod.valleyMistOpacity * layer.opacityScale;
    m.uniforms.uTime!.value = timeSec;
  });

  useEffect(() => {
    return () => {
      nearGeom.dispose();
      farGeom?.dispose();
      nearMat.dispose();
      farMat.dispose();
      waterMesh.geometry.dispose();
      waterMesh.material.dispose();
      mistMats.forEach((m) => m.dispose());
    };
  }, [nearGeom, farGeom, nearMat, farMat, waterMesh, mistMats]);

  return (
    <group>
      {farGeom && <mesh geometry={farGeom} material={farMat} />}
      <mesh geometry={nearGeom} material={nearMat} />
      <primitive object={waterMesh} />
      {VALLEY_MIST_LAYERS.map((layer, idx) => (
        <mesh
          key={idx}
          position={layer.pos}
          rotation={[-Math.PI / 2, 0, idx * 0.45]}
          material={mistMats[idx]!}
          renderOrder={2}
        >
          <planeGeometry args={layer.size} />
        </mesh>
      ))}
    </group>
  );
}
