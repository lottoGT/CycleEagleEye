/**
 * 手繪動畫風地形、圓滑山路（recap-painted 第二版）：
 * - 支援 `near` / `mid`（optional 中景，讓遠方山頭形狀清晰如昆陽看合歡山、陽明山看七星山與大屯山）
 *   與 `far` 三層真實地形；舊場景無 `mid` 時自動退回 `near + far`；`terrain === null` 降級微起伏草地；
 * - 道路幾何與車手定位共用 `PAINTED_ROUTE_TANGENT_WINDOW_M` 與 Catmull-Rom 採樣，
 *   確保車手與車輪永遠穩定落在路面柏油內、絕不騎進草地。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonRoutePoint, ToonTerrainGrid, ToonWeather } from '../toon/types.js';
import { getWeatherPalette } from '../toon/weatherMath.js';
import {
  PAINTED_ROAD_ELEVATION_OFFSET_M,
  PAINTED_ROAD_HALF_WIDTH_M,
  PAINTED_ROAD_VERGE_WIDTH_M,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
} from './constants.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import { buildLocalTerrainMeshData } from './terrainMesh.js';

export { buildPaintedDenseRoute } from './terrainMesh.js';

function buildLocalTerrainGeometry(
  grid: ToonTerrainGrid,
  route: readonly ToonRoutePoint[],
): THREE.BufferGeometry {
  const mesh = buildLocalTerrainMeshData(grid, route);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geom.computeVertexNormals();
  return geom;
}

/**
 * 建置環形外層地形（供 `mid` 銜接 `near`，以及 `far` 銜接 `mid` 或 `near` 共用），
 * 內圈適度下沉並在 fragment shader 中挖空，避免跨層 z-fighting。
 */
function buildRingTerrainGeometry(
  outer: ToonTerrainGrid,
  innerBounds: ToonTerrainGrid,
  opts: { innerMarginM: number; innerSinkM: number; blendBandM: number; edgeSinkM: number },
): THREE.BufferGeometry {
  const { cols, rows, minX, maxX, minZ, maxZ, heights } = outer;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);

  const innerMinX = innerBounds.minX + opts.innerMarginM;
  const innerMaxX = innerBounds.maxX - opts.innerMarginM;
  const innerMinZ = innerBounds.minZ + opts.innerMarginM;
  const innerMaxZ = innerBounds.maxZ - opts.innerMarginM;

  for (let r = 0; r < rows; r++) {
    const vz = r / (rows - 1);
    const z = minZ + vz * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const ux = c / (cols - 1);
      const x = minX + ux * (maxX - minX);
      const idx = r * cols + c;
      let y = heights[idx] ?? 0;

      if (x > innerMinX && x < innerMaxX && z > innerMinZ && z < innerMaxZ) {
        y -= opts.innerSinkM;
      } else {
        const dx = Math.max(0, innerMinX - x, x - innerMaxX);
        const dz = Math.max(0, innerMinZ - z, z - innerMaxZ);
        const edgeDist = Math.hypot(dx, dz);
        if (edgeDist < opts.blendBandM) {
          const t = edgeDist / opts.blendBandM;
          y -= (1 - t * t * (3 - 2 * t)) * opts.edgeSinkM;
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

function buildRoadGeometry(route: readonly ToonRoutePoint[]): THREE.BufferGeometry {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const stepM = 2.5;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const fullHalfW = PAINTED_ROAD_HALF_WIDTH_M + PAINTED_ROAD_VERGE_WIDTH_M;

  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const dist = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, dist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const y = s.y + PAINTED_ROAD_ELEVATION_OFFSET_M;

    const lx = s.x - s.rx * fullHalfW;
    const lz = s.z - s.rz * fullHalfW;
    const rx = s.x + s.rx * fullHalfW;
    const rz = s.z + s.rz * fullHalfW;

    const vIdx = i * 2;
    positions[vIdx * 3] = lx;
    positions[vIdx * 3 + 1] = y;
    positions[vIdx * 3 + 2] = lz;

    positions[(vIdx + 1) * 3] = rx;
    positions[(vIdx + 1) * 3 + 1] = y;
    positions[(vIdx + 1) * 3 + 2] = rz;

    uvs[vIdx * 2] = 0;
    uvs[vIdx * 2 + 1] = dist;
    uvs[(vIdx + 1) * 2] = 1;
    uvs[(vIdx + 1) * 2 + 1] = dist;

    if (i < count - 1) {
      const a = vIdx;
      const b = vIdx + 1;
      const c = vIdx + 2;
      const d = vIdx + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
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

const LOCAL_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;
  uniform float uFallbackFlat;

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
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.54;
    v += a * vnoise(p); p *= 2.03; a *= 0.5;
    v += a * vnoise(p); p *= 2.01; a *= 0.5;
    v += a * vnoise(p); p *= 2.05; a *= 0.5;
    v += a * vnoise(p);
    return v;
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);

    float macroPatch = fbm(vWorldPos.xz * 0.008 + vec2(3.1, 8.7));
    float brushDab   = fbm(vWorldPos.xz * 0.055 + vec2(macroPatch * 2.4, -macroPatch * 1.9));
    float fineStroke = vnoise(vWorldPos.xz * 0.22 + vec2(brushDab * 1.8));

    vec3 meadowSun  = vec3(0.50, 0.77, 0.30);
    vec3 meadowMid  = vec3(0.30, 0.62, 0.27);
    vec3 forestDeep = vec3(0.16, 0.43, 0.26);

    vec3 grassCol = mix(forestDeep, meadowMid, smoothstep(0.32, 0.60, macroPatch));
    grassCol = mix(grassCol, meadowSun, smoothstep(0.54, 0.80, macroPatch * 0.65 + brushDab * 0.45));
    grassCol *= (0.91 + fineStroke * 0.17);

    float slopeGrass = mix(smoothstep(0.76, 0.89, N.y), 1.0, uFallbackFlat);
    vec3 warmRock = mix(vec3(0.45, 0.49, 0.47), vec3(0.62, 0.63, 0.57), brushDab);
    vec3 baseCol = mix(warmRock, grassCol, slopeGrass);

    float ndl = dot(N, L);
    float lightSoft = smoothstep(-0.22, 0.75, ndl);
    float painterlyStep = mix(lightSoft, smoothstep(0.08, 0.55, ndl), 0.35);

    vec3 shadowCol = baseCol * vec3(0.56, 0.71, 0.85);
    vec3 litCol    = baseCol * vec3(1.13, 1.10, 0.96);
    vec3 color = mix(shadowCol, litCol, painterlyStep);

    color += vec3(0.04, 0.07, 0.10) * max(0.0, N.y) * 0.5;
    color *= uTerrainTint;

    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00052);
    vec3 aerialCol = mix(uFogColor, uDistantFogColor, smoothstep(450.0, 1800.0, camDist));
    color = mix(color, aerialCol, clamp(fogT * 0.82, 0.0, 0.84));

    gl_FragColor = vec4(color, 1.0);
  }
`;

/**
 * 中景地形（`terrain.mid`）專屬手繪著色器：
 * 保留比遠景更銳利的山頭稜線、向陽／背陰面色階對比與較輕的空氣透視，
 * 讓 1.5–6 km 處的連綿山頭形狀清晰可辨（如陽明山望七星山、昆陽望合歡山）。
 */
const MID_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;
  uniform vec4 uInnerBounds;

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
      vWorldPos.x > uInnerBounds.x + 70.0 &&
      vWorldPos.x < uInnerBounds.y - 70.0 &&
      vWorldPos.z > uInnerBounds.z + 70.0 &&
      vWorldPos.z < uInnerBounds.w - 70.0
    ) {
      discard;
    }

    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);

    float camDist = length(cameraPosition - vWorldPos);
    float patchN = vnoise(vWorldPos.xz * 0.0032 + vec2(1.9, 5.4));
    float detailN = vnoise(vWorldPos.xz * 0.014 + vec2(4.2, 2.7));

    // 中景山坡：深翠林相到藍綠山脊，隨高度略帶高山箭竹暖綠感
    vec3 deepSlope  = mix(vec3(0.16, 0.42, 0.30), vec3(0.24, 0.52, 0.34), patchN);
    vec3 ridgeCrown = mix(vec3(0.32, 0.60, 0.36), vec3(0.45, 0.68, 0.42), detailN);
    float highMix = smoothstep(80.0, 520.0, vWorldPos.y);
    vec3 baseCol = mix(deepSlope, ridgeCrown, highMix * 0.72 + (1.0 - smoothstep(0.62, 0.88, N.y)) * 0.25);

    // 清晰的手繪明暗分面，突出連綿山頭立體輪廓
    float ndl = dot(N, L);
    float lightSoft = smoothstep(-0.24, 0.68, ndl);
    float crispBand = mix(lightSoft, smoothstep(0.02, 0.42, ndl), 0.42);
    vec3 shadowCol = baseCol * vec3(0.55, 0.70, 0.90);
    vec3 litCol    = baseCol * vec3(1.16, 1.13, 0.98);
    vec3 col = mix(shadowCol, litCol, crispBand) * uTerrainTint;

    // 輕盈山谷薄霧與空氣透視（刻意比 far 層清透，讓山峰剪影一目了然）
    float valleyMist = (1.0 - smoothstep(-160.0, 220.0, vWorldPos.y)) * 0.24;
    float aerialT = 1.0 - exp(-max(0.0, camDist - 650.0) * 0.00018);
    float totalFog = clamp(aerialT * 0.68 + valleyMist * (1.0 - aerialT * 0.4), 0.06, 0.72);
    vec3 mistCol = mix(uFogColor, uDistantFogColor, smoothstep(1000.0, 7500.0, camDist));
    col = mix(col, mistCol, totalFog);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const DISTANT_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;
  uniform vec4 uInnerBounds;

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
      vWorldPos.x > uInnerBounds.x + 90.0 &&
      vWorldPos.x < uInnerBounds.y - 90.0 &&
      vWorldPos.z > uInnerBounds.z + 90.0 &&
      vWorldPos.z < uInnerBounds.w - 90.0
    ) {
      discard;
    }

    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);

    float camDist = length(cameraPosition - vWorldPos);
    float patchN = vnoise(vWorldPos.xz * 0.0014 + vec2(2.3, 6.1));

    vec3 nearRidge = mix(vec3(0.24, 0.50, 0.38), vec3(0.38, 0.64, 0.44), patchN);
    vec3 farRidge  = mix(vec3(0.42, 0.64, 0.78), vec3(0.54, 0.74, 0.85), patchN);
    float distMix = smoothstep(850.0, 6500.0, camDist);
    vec3 baseCol = mix(nearRidge, farRidge, distMix);

    float ndl = dot(N, L);
    float light = smoothstep(-0.25, 0.72, ndl);
    vec3 shadowCol = baseCol * vec3(0.68, 0.78, 0.94);
    vec3 litCol    = baseCol * vec3(1.12, 1.10, 1.01);
    vec3 col = mix(shadowCol, litCol, light) * uTerrainTint;

    float valleyMist = (1.0 - smoothstep(-320.0, 160.0, vWorldPos.y)) * 0.32;
    float aerialT = 1.0 - exp(-max(0.0, camDist - 500.0) * 0.00022);
    float totalFog = clamp(aerialT * 0.90 + valleyMist * (1.0 - aerialT * 0.5), 0.16, 0.92);
    vec3 mistCol = mix(uFogColor, uDistantFogColor, smoothstep(1200.0, 11000.0, camDist));
    col = mix(col, mistCol, totalFog);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const ROAD_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ROAD_FRAG = /* glsl */ `
  uniform float uRoadDarken;
  uniform vec3 uFogColor;
  uniform vec3 uTerrainTint;
  uniform float uTotalLengthM;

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

  void main() {
    float u = vUv.x;
    float distM = vUv.y;

    float edgeNoise = (vnoise(vec2(distM * 0.35, u * 4.0)) - 0.5) * 0.07;
    float distFromCenter = abs(u - 0.5) * 2.0;
    float alpha = 1.0 - smoothstep(0.78 + edgeNoise, 0.98 + edgeNoise, distFromCenter);
    if (alpha < 0.02) discard;

    float grain = vnoise(vWorldPos.xz * 0.55) * 0.65 + vnoise(vWorldPos.xz * 1.9) * 0.35;
    vec3 warmAsphalt = mix(vec3(0.56, 0.57, 0.54), vec3(0.67, 0.66, 0.61), grain);
    vec3 dirtVerge   = mix(vec3(0.60, 0.56, 0.44), vec3(0.46, 0.56, 0.33), smoothstep(0.72, 0.93, distFromCenter));
    vec3 col = mix(warmAsphalt, dirtVerge, smoothstep(0.68, 0.88, distFromCenter));

    // 柔和乳白中心虛線
    float centerBand = 1.0 - smoothstep(0.017, 0.034, abs(u - 0.5));
    float dash = smoothstep(0.44, 0.50, fract(distM / 18.0)) * (1.0 - smoothstep(0.92, 0.98, fract(distM / 18.0)));
    col = mix(col, vec3(0.91, 0.90, 0.84), centerBand * dash * 0.52);

    // 終點柔和方格線（僅在終點前 2.2 m）
    float distToFinish = abs(uTotalLengthM - distM);
    if (distToFinish < 2.2 && distFromCenter < 0.72) {
      float cx = floor(u * 14.0);
      float cy = floor(distToFinish * 1.2);
      float checker = mod(cx + cy, 2.0);
      vec3 finishCol = mix(vec3(0.24, 0.30, 0.36), vec3(0.98, 0.96, 0.90), checker);
      col = mix(col, finishCol, 0.75);
    }

    float track = exp(-pow((abs(u - 0.5) - 0.18) * 10.0, 2.0));
    col *= (1.0 - track * 0.06);
    col *= uRoadDarken * uTerrainTint;

    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00055);
    col = mix(col, uFogColor, clamp(fogT * 0.82, 0.0, 0.85));

    gl_FragColor = vec4(col, alpha);
  }
`;

interface PaintedTerrainProps {
  adapted: AdaptedPaintedScene;
  weather: ToonWeather;
  sunDirection: [number, number, number];
}

export function PaintedTerrain({ adapted, weather, sunDirection }: PaintedTerrainProps) {
  const palette = getWeatherPalette(weather);

  const localGeom = useMemo(
    () => buildLocalTerrainGeometry(adapted.nearTerrain, adapted.route),
    [adapted],
  );

  // 中景地形（optional：僅在 scene.terrain.mid 存在時建立，內挖 near 範圍）
  const midGeom = useMemo(
    () =>
      adapted.midTerrain
        ? buildRingTerrainGeometry(adapted.midTerrain, adapted.nearTerrain, {
            innerMarginM: 100,
            innerSinkM: 32,
            blendBandM: 220,
            edgeSinkM: 14,
          })
        : null,
    [adapted],
  );

  // 遠景地形（有 mid 時內挖 mid 範圍，無 mid 時退回原本內挖 near 範圍）
  const farInnerBounds = adapted.midTerrain ?? adapted.nearTerrain;
  const distantGeom = useMemo(
    () =>
      adapted.farTerrain
        ? buildRingTerrainGeometry(adapted.farTerrain, farInnerBounds, {
            innerMarginM: 120,
            innerSinkM: 45,
            blendBandM: 420,
            edgeSinkM: 22,
          })
        : null,
    [adapted, farInnerBounds],
  );

  const roadGeom = useMemo(() => buildRoadGeometry(adapted.route), [adapted.route]);

  const localMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: TERRAIN_VERT,
        fragmentShader: LOCAL_TERRAIN_FRAG,
        uniforms: {
          uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
          uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
          uFogColor: { value: new THREE.Color(palette.fogColor) },
          uDistantFogColor: { value: new THREE.Color(palette.distantFogColor) },
          uFallbackFlat: { value: adapted.isFallbackTerrain ? 1.0 : 0.0 },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const midMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: TERRAIN_VERT,
        fragmentShader: MID_TERRAIN_FRAG,
        uniforms: {
          uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
          uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
          uFogColor: { value: new THREE.Color(palette.fogColor) },
          uDistantFogColor: { value: new THREE.Color(palette.distantFogColor) },
          uInnerBounds: {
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

  const distantMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: TERRAIN_VERT,
        fragmentShader: DISTANT_TERRAIN_FRAG,
        uniforms: {
          uSunDir: { value: new THREE.Vector3(...sunDirection).normalize() },
          uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
          uFogColor: { value: new THREE.Color(palette.fogColor) },
          uDistantFogColor: { value: new THREE.Color(palette.distantFogColor) },
          uInnerBounds: {
            value: new THREE.Vector4(
              farInnerBounds.minX,
              farInnerBounds.maxX,
              farInnerBounds.minZ,
              farInnerBounds.maxZ,
            ),
          },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [farInnerBounds],
  );

  const roadMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: ROAD_VERT,
        fragmentShader: ROAD_FRAG,
        transparent: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        uniforms: {
          uRoadDarken: { value: palette.roadDarken },
          uFogColor: { value: new THREE.Color(palette.fogColor) },
          uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
          uTotalLengthM: { value: adapted.totalRouteDistM },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  localMat.uniforms.uSunDir!.value.set(...sunDirection).normalize();
  localMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  localMat.uniforms.uFogColor!.value.set(palette.fogColor);
  localMat.uniforms.uDistantFogColor!.value.set(palette.distantFogColor);
  localMat.uniforms.uFallbackFlat!.value = adapted.isFallbackTerrain ? 1.0 : 0.0;

  for (const m of [midMat, distantMat]) {
    m.uniforms.uSunDir!.value.set(...sunDirection).normalize();
    m.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
    m.uniforms.uFogColor!.value.set(palette.fogColor);
    m.uniforms.uDistantFogColor!.value.set(palette.distantFogColor);
  }

  roadMat.uniforms.uRoadDarken!.value = palette.roadDarken;
  roadMat.uniforms.uFogColor!.value.set(palette.fogColor);
  roadMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  roadMat.uniforms.uTotalLengthM!.value = adapted.totalRouteDistM;

  useEffect(() => {
    return () => {
      localGeom.dispose();
      midGeom?.dispose();
      distantGeom?.dispose();
      roadGeom.dispose();
      localMat.dispose();
      midMat.dispose();
      distantMat.dispose();
      roadMat.dispose();
    };
  }, [localGeom, midGeom, distantGeom, roadGeom, localMat, midMat, distantMat, roadMat]);

  return (
    <group>
      {distantGeom && <mesh geometry={distantGeom} material={distantMat} />}
      {midGeom && <mesh geometry={midGeom} material={midMat} />}
      <mesh geometry={localGeom} material={localMat} />
      <mesh geometry={roadGeom} material={roadMat} renderOrder={1} />
    </group>
  );
}
