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
import { drawOverviewGround } from './paintedMapTexture.js';
import { getLowpolyWeatherLighting } from './lowpolyLighting.js';
import type { MapWorldIndex } from '../map3d/world.js';
import { buildLocalTerrainMeshData } from './terrainMesh.js';
import {
  buildOuterFloorTextureData,
  buildTerrainStyleTextureData,
  gridHasSea,
  PAINTED_SEA_LEVEL_M,
} from './terrainStyle.js';

export { buildPaintedDenseRoute } from './terrainMesh.js';

function buildLocalTerrainGeometry(
  grid: ToonTerrainGrid,
  route: readonly ToonRoutePoint[],
  streets: boolean,
  originEleM: number,
  hasSea: boolean,
): THREE.BufferGeometry {
  const mesh = buildLocalTerrainMeshData(grid, route, { streets });
  const vertCount = mesh.positions.length / 3;
  const rawAbsEle = new Float32Array(vertCount);
  const seaY = -originEleM;
  for (let i = 0; i < vertCount; i++) {
    const y = mesh.positions[i * 3 + 1]!;
    const absEle = y + originEleM;
    rawAbsEle[i] = absEle;
    if (hasSea && absEle < 0) {
      mesh.positions[i * 3 + 1] = seaY;
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
  geom.setAttribute('aRawAbsEle', new THREE.BufferAttribute(rawAbsEle, 1));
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
  originEleM: number,
  hasSea: boolean,
): THREE.BufferGeometry {
  const { cols, rows, minX, maxX, minZ, maxZ, heights } = outer;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const rawAbsEle = new Float32Array(vertCount);
  const seaY = -originEleM;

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
      const rawY = heights[idx] ?? 0;
      const absEle = rawY + originEleM;
      rawAbsEle[idx] = absEle;
      let y = hasSea && absEle < 0 ? seaY : rawY;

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
  geom.setAttribute('aRawAbsEle', new THREE.BufferAttribute(rawAbsEle, 1));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildRoadGeometry(
  route: readonly ToonRoutePoint[],
  mountainWeightAtDist?: (distM: number) => number,
): THREE.BufferGeometry {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const stepM = 2.5;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const fullHalfW = PAINTED_ROAD_HALF_WIDTH_M + PAINTED_ROAD_VERGE_WIDTH_M;

  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const mountainAttr = new Float32Array(count * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const dist = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, dist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const y = s.y + PAINTED_ROAD_ELEVATION_OFFSET_M;
    const mw = mountainWeightAtDist ? mountainWeightAtDist(dist) : 0;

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

    mountainAttr[vIdx] = mw;
    mountainAttr[vIdx + 1] = mw;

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
  geom.setAttribute('aMountain', new THREE.BufferAttribute(mountainAttr, 1));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const TERRAIN_VERT = /* glsl */ `
  attribute float aRawAbsEle;
  varying vec2 vGroundUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vRawAbsEle;

  void main() {
    vGroundUv = uv;
    vRawAbsEle = aRawAbsEle;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Keep the hand-painted light and brush variation under the overview wash.
// Shared by all three terrain grids, including the fallback without OSM.
const OVERVIEW_LAND = /* glsl */ `
  uniform float uOverview;
  uniform float uFogSuppress;
  uniform float uSeaEnabled;
  vec3 landWithHaze(vec3 pigment, vec3 haze, float fog) {
    float light = smoothstep(0.19, 0.85, dot(pigment, vec3(0.3, 0.6, 0.1)));
    vec3 wash = mix(vec3(0.69, 0.82, 0.56), vec3(0.90, 0.93, 0.74), light);
    float fogFade = 1.0 - 0.94 * max(uOverview, uFogSuppress);
    return mix(mix(pigment, wash, uOverview), haze, fog * fogFade);
  }
  vec3 seaWithHaze(float absEle, float waveN, vec3 terrainTint, vec3 haze, float fog) {
    float depth = max(0.0, -absEle);
    float deepT = smoothstep(0.0, 320.0, depth);
    // ShaderMaterial writes sRGB directly; keep ocean vibrant cerulean blue against coastal sky
    vec3 shallowCol = vec3(0.18, 0.58, 0.80);
    vec3 midSeaCol  = vec3(0.11, 0.43, 0.74);
    vec3 deepSeaCol = vec3(0.08, 0.34, 0.64);
    vec3 baseSea = mix(mix(shallowCol, midSeaCol, smoothstep(0.0, 75.0, depth)), deepSeaCol, deepT);
    baseSea += vec3(0.04, 0.06, 0.06) * (waveN - 0.5);
    // 僅在陸海交界（0.1..1.8 m 過渡帶）畫白浪邊，避免近岸平坦 0 m 海面整片變白
    float foam = smoothstep(0.08, 0.55, absEle) * (1.0 - smoothstep(0.65, 1.9, absEle));
    baseSea = mix(baseSea, vec3(0.84, 0.94, 0.98), foam * (0.45 + 0.35 * waveN));
    baseSea *= terrainTint;
    vec3 overviewSea = mix(vec3(0.32, 0.72, 0.90), vec3(0.18, 0.56, 0.84), deepT);
    float fogFade = 1.0 - 0.94 * max(uOverview, uFogSuppress);
    return mix(mix(baseSea, overviewSea, uOverview), haze, fog * 0.24 * fogFade);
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
  ${OVERVIEW_LAND}
  uniform vec4 uInnerBounds;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vRawAbsEle;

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
    vec3 landOut = landWithHaze(col, mistCol, totalFog);

    float seaMask = uSeaEnabled * (1.0 - smoothstep(${PAINTED_SEA_LEVEL_M.toFixed(1)}, ${(PAINTED_SEA_LEVEL_M + 2.4).toFixed(1)}, vRawAbsEle));
    if (seaMask > 0.001) {
      float waveN = vnoise(vWorldPos.xz * 0.018 + vec2(3.1, 7.2));
      vec3 seaOut = seaWithHaze(vRawAbsEle, waveN, uTerrainTint, mistCol, clamp(aerialT * 0.56, 0.02, 0.62));
      landOut = mix(landOut, seaOut, seaMask);
    }

    gl_FragColor = vec4(landOut, 1.0);
  }
`;

const DISTANT_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;
  ${OVERVIEW_LAND}
  uniform vec4 uInnerBounds;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vRawAbsEle;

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
    float distMix = smoothstep(850.0, 6500.0, camDist) * (1.0 - max(uOverview, uFogSuppress));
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
    vec3 landOut = landWithHaze(col, mistCol, totalFog);

    float seaMask = uSeaEnabled * (1.0 - smoothstep(${PAINTED_SEA_LEVEL_M.toFixed(1)}, ${(PAINTED_SEA_LEVEL_M + 2.8).toFixed(1)}, vRawAbsEle));
    if (seaMask > 0.001) {
      float waveN = vnoise(vWorldPos.xz * 0.008 + vec2(5.4, 2.9));
      vec3 seaOut = seaWithHaze(vRawAbsEle, waveN, uTerrainTint, mistCol, clamp(aerialT * 0.68, 0.04, 0.78));
      landOut = mix(landOut, seaOut, seaMask);
    }

    gl_FragColor = vec4(landOut, 1.0);
  }
`;

const OUTER_FLOOR_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/** 無限延伸底面：最外層地形範圍之外銜接同色陸地或海面並平滑淡出，杜絕任何路線收尾露出白色空洞 */
const OUTER_FLOOR_FRAG = /* glsl */ `
  uniform vec4 uOuterBounds;
  uniform sampler2D uOuterTex;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;
  uniform float uOverview;
  uniform float uFogSuppress;
  varying vec3 vWorldPos;

  void main() {
    if (
      vWorldPos.x > uOuterBounds.x + 80.0 &&
      vWorldPos.x < uOuterBounds.y - 80.0 &&
      vWorldPos.z > uOuterBounds.z + 80.0 &&
      vWorldPos.z < uOuterBounds.w - 80.0
    ) {
      discard;
    }
    vec2 span = max(vec2(1.0), vec2(uOuterBounds.y - uOuterBounds.x, uOuterBounds.w - uOuterBounds.z));
    vec2 uv = clamp((vWorldPos.xz - vec2(uOuterBounds.x, uOuterBounds.z)) / span, 0.0, 1.0);
    vec4 sampleVal = texture2D(uOuterTex, uv);
    float seaMask = sampleVal.r;
    float deepT = sampleVal.g;

    float camDist = length(cameraPosition - vWorldPos);
    float aerialT = 1.0 - exp(-max(0.0, camDist - 800.0) * 0.00018);
    vec3 mistCol = mix(uFogColor, uDistantFogColor, smoothstep(1500.0, 12000.0, camDist));
    float fogFade = 1.0 - 0.94 * max(uOverview, uFogSuppress);

    vec3 landClose = vec3(0.34, 0.60, 0.37) * uTerrainTint;
    vec3 landOverview = vec3(0.79, 0.87, 0.65);
    vec3 landCol = mix(mix(landClose, landOverview, uOverview), mistCol, clamp(aerialT * 0.86, 0.14, 0.90) * fogFade);

    vec3 seaClose = mix(vec3(0.11, 0.43, 0.74), vec3(0.08, 0.34, 0.64), deepT) * uTerrainTint;
    vec3 seaOverview = mix(vec3(0.32, 0.72, 0.90), vec3(0.18, 0.56, 0.84), deepT);
    vec3 seaCol = mix(mix(seaClose, seaOverview, uOverview), mistCol, clamp(aerialT * 0.24, 0.04, 0.28) * fogFade);

    gl_FragColor = vec4(mix(landCol, seaCol, seaMask), 1.0);
  }
`;

interface PaintedTerrainProps {
  mapIndex?: MapWorldIndex | null;
  overviewMix?: number;
  overviewPalette: number;
  fogSuppress?: number;
  adapted: AdaptedPaintedScene;
  weather: ToonWeather;
  sunDirection: [number, number, number];
  /** 沿路線查詢山路權重 0..1（>0 時路面改為黃色中線與水溝蓋板，平地維持淺色石磚與白線） */
  mountainWeightAtDist?: (distM: number) => number;
}

/**
 * 建立支援真實投射陰影的近景地面材質（MeshLambertMaterial + onBeforeCompile）：
 * - 有 OSM 地圖時：都市預設為乾淨的淺色石磚鋪面與微細磚格線（公園與草地交由地圖貼圖上綠）
 * - 無地圖降級時：保留柔和低多邊形草地
 */
function createLocalTerrainMaterial(
  overviewUniform: THREE.Uniform<number>,
  fogSuppressUniform: THREE.Uniform<number>,
  fogColor: THREE.Color,
  distantFogColor: THREE.Color,
  terrainTint: THREE.Vector3,
  hasMap: boolean,
  fallbackFlat: number,
  mountainScene: number,
  hasForestMap: number,
  originEleM: number,
  seaEnabled: number,
) {
  const mat = new THREE.MeshLambertMaterial({
    color: '#ffffff',
    polygonOffset: hasMap,
    polygonOffsetFactor: hasMap ? 2 : 0,
    polygonOffsetUnits: hasMap ? 2 : 0,
  });
  const uniforms = {
    uOverview: overviewUniform,
    uFogSuppress: fogSuppressUniform,
    uFogColor: { value: fogColor.clone() },
    uDistantFogColor: { value: distantFogColor.clone() },
    uTerrainTint: { value: terrainTint.clone() },
    uGround: { value: null as THREE.Texture | null },
    uGroundOpacity: { value: 0 },
    uStyleTex: { value: null as THREE.Texture | null },
    uHasStyleTex: { value: 0 },
    uHasMap: { value: hasMap ? 1.0 : 0.0 },
    uFallbackFlat: { value: fallbackFlat },
    uMountainScene: { value: mountainScene },
    uHasForestMap: { value: hasForestMap },
    uOriginEleM: { value: originEleM },
    uSeaEnabled: { value: seaEnabled },
  };
  mat.userData.customUniforms = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRawAbsEle; varying vec2 vTerrainUv; varying vec3 vTerrainWorldPos; varying vec3 vTerrainWorldNormal; varying float vRawAbsEle;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerrainUv = uv;
        vRawAbsEle = aRawAbsEle;
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uOverview;
        uniform float uFogSuppress;
        uniform vec3 uFogColor;
        uniform vec3 uDistantFogColor;
        uniform vec3 uTerrainTint;
        uniform sampler2D uGround;
        uniform float uGroundOpacity;
        uniform sampler2D uStyleTex;
        uniform float uHasStyleTex;
        uniform float uHasMap;
        uniform float uFallbackFlat;
        uniform float uMountainScene;
        uniform float uHasForestMap;
        uniform float uOriginEleM;
        uniform float uSeaEnabled;
        varying vec2 vTerrainUv;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        varying float vRawAbsEle;
        float tHash21(vec2 p){p=fract(p*vec2(127.1,311.7));p+=dot(p,p+34.53);return fract(p.x*p.y);}
        float tNoise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);vec2 u=f*f*(3.0-2.0*f);return mix(mix(tHash21(i),tHash21(i+vec2(1,0)),u.x),mix(tHash21(i+vec2(0,1)),tHash21(i+vec2(1,1)),u.x),u.y);}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 tN = normalize(vTerrainWorldNormal);
        float tPatch = tNoise(vTerrainWorldPos.xz * 0.012 + vec2(3.1, 8.7));
        float tFoliage = tNoise(vTerrainWorldPos.xz * 0.045 + vec2(9.2, 4.1));
        float tSlope = mix(smoothstep(0.76, 0.90, tN.y), 1.0, uFallbackFlat);
        // 無地圖降級或山坡：柔和低多邊形草地＋樹影綠斑＋暖灰岩石
        vec3 meadow = mix(vec3(0.35, 0.65, 0.32), vec3(0.50, 0.76, 0.38), tPatch);
        meadow = mix(meadow, vec3(0.22, 0.50, 0.25), smoothstep(0.56, 0.85, tFoliage) * 0.42);
        vec3 rock = vec3(0.62, 0.64, 0.61);
        vec3 ruralCol = mix(rock, meadow, tSlope);
        // 有林地 OSM 圖層的中低海拔山坡：將底層近景地形色調與林地貼圖（#44924a 線性色）融合，
        // 避免陡坡網格細微高差透出淺綠／灰白尖角碎片（保留 2400 m 以上高山箭竹草坡原色）。
        float absEle = vTerrainWorldPos.y + uOriginEleM;
        float forestBlend = uHasForestMap * smoothstep(0.35, 0.72, uMountainScene) * (1.0 - smoothstep(2100.0, 2500.0, absEle));
        vec3 forestFloor = mix(vec3(0.056, 0.275, 0.068), vec3(0.088, 0.345, 0.088), tPatch);
        ruralCol = mix(ruralCol, forestFloor, forestBlend);

        // 有 OSM 地圖的平地：乾淨淺色石磚人行道鋪面（含細微 3.0 m 磚格，減少整片刺眼鮮綠）
        vec2 tileCoord = vTerrainWorldPos.xz / 3.0;
        vec2 tileAa = max(fwidth(tileCoord), vec2(0.015));
        vec2 tileDist = min(fract(tileCoord), 1.0 - fract(tileCoord));
        float grout = 1.0 - smoothstep(vec2(0.025) - tileAa, vec2(0.025) + tileAa, tileDist).x
                          * smoothstep(vec2(0.025) - tileAa, vec2(0.025) + tileAa, tileDist).y;
        float groutFade = 1.0 - smoothstep(0.18, 0.55, max(tileAa.x, tileAa.y));
        float tileVar = (tHash21(floor(tileCoord)) - 0.5) * 0.035;
        vec3 pavingCol = vec3(0.87, 0.85, 0.81) + vec3(tileVar);
        pavingCol = mix(pavingCol, vec3(0.74, 0.72, 0.68), grout * groutFade * 0.65);

        // 平地鋪面僅套用於「原始未削整地形平坦且鄰近建物」的市區；坡地與遠離建物的空地維持綠意山坡
        vec4 tStyle = uHasStyleTex > 0.5 ? texture2D(uStyleTex, vTerrainUv) : vec4(1.0, 0.0, 1.0, 1.0);
        // 坡地未標記林地的山坡草地混入較深樹叢與自然草坡色調（線性 RGB），避免過於淺白平淡
        float hillMottle = smoothstep(0.25, 0.75, tFoliage);
        vec3 hillGrass = mix(vec3(0.14, 0.42, 0.16), vec3(0.26, 0.54, 0.21), tPatch);
        hillGrass = mix(hillGrass, vec3(0.09, 0.31, 0.12), hillMottle * 0.48);
        ruralCol = mix(ruralCol, hillGrass, smoothstep(0.18, 0.52, tStyle.g) * (1.0 - forestBlend) * 0.78);
        float urbanMask = uHasMap * tStyle.r * smoothstep(0.92, 0.985, tN.y) * (1.0 - smoothstep(0.55, 0.85, uMountainScene));
        vec3 groundCol = mix(ruralCol, pavingCol, urbanMask);

        // 海面與岸線：MeshLambertMaterial 為線性色彩空間（後續自動轉 sRGB），色值校正後呈現清澈太平洋藍
        float seaMask = uSeaEnabled * (1.0 - smoothstep(${PAINTED_SEA_LEVEL_M.toFixed(1)}, ${(PAINTED_SEA_LEVEL_M + 2.0).toFixed(1)}, vRawAbsEle));
        if (uSeaEnabled > 0.5) {
          float beachBand = smoothstep(0.3, 1.4, vRawAbsEle) * (1.0 - smoothstep(1.8, 4.6, vRawAbsEle)) * smoothstep(0.78, 0.94, tN.y);
          groundCol = mix(groundCol, vec3(0.64, 0.58, 0.40), beachBand * 0.55);
          if (seaMask > 0.001) {
            float depth = max(0.0, -vRawAbsEle);
            float waveN = tNoise(vTerrainWorldPos.xz * 0.035 + vec2(2.4, 6.1)) * 0.65
                        + tNoise(vTerrainWorldPos.xz * 0.11 + vec2(8.3, 1.7)) * 0.35;
            // MeshLambertMaterial 受直射與半球光倍增，保持深邃飽滿太平洋藍；僅在陸海交界畫細白浪
            vec3 shallowSea = vec3(0.035, 0.24, 0.48);
            vec3 midSea     = vec3(0.018, 0.15, 0.38);
            vec3 deepSea    = vec3(0.010, 0.10, 0.30);
            vec3 seaCol = mix(mix(shallowSea, midSea, smoothstep(0.0, 55.0, depth)), deepSea, smoothstep(40.0, 320.0, depth));
            seaCol += vec3(0.018, 0.032, 0.04) * (waveN - 0.5);
            float foam = smoothstep(0.08, 0.55, vRawAbsEle) * (1.0 - smoothstep(0.65, 1.85, vRawAbsEle));
            seaCol = mix(seaCol, vec3(0.55, 0.68, 0.76), foam * (0.45 + 0.35 * waveN));
            groundCol = mix(groundCol, seaCol, seaMask);
          }
        }
        diffuseColor.rgb = groundCol * uTerrainTint;`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        float tCamDist = length(cameraPosition - vTerrainWorldPos);
        float tFogT = 1.0 - exp(-max(0.0, tCamDist - 140.0) * 0.00048);
        vec3 tAerial = mix(uFogColor, uDistantFogColor, smoothstep(450.0, 1800.0, tCamDist));
        float tLight = smoothstep(0.19, 0.85, dot(gl_FragColor.rgb, vec3(0.3, 0.6, 0.1)));
        vec3 cityWash = mix(vec3(0.76, 0.82, 0.72), vec3(0.91, 0.91, 0.83), tLight);
        vec3 mtnWash  = mix(vec3(0.72, 0.85, 0.61), vec3(0.88, 0.93, 0.76), tLight);
        vec3 tWash = mix(cityWash, mtnWash, smoothstep(0.25, 0.7, uMountainScene));
        float tSeaMask = uSeaEnabled * (1.0 - smoothstep(${PAINTED_SEA_LEVEL_M.toFixed(1)}, ${(PAINTED_SEA_LEVEL_M + 2.0).toFixed(1)}, vRawAbsEle));
        // 線性空間對應 sRGB(0.32, 0.72, 0.90) -> (0.18, 0.56, 0.84)，深度曲線與 mid/far 一致
        vec3 tSeaWash = mix(vec3(0.08, 0.48, 0.79), vec3(0.03, 0.27, 0.68), smoothstep(0.0, 320.0, max(0.0, -vRawAbsEle)));
        tWash = mix(tWash, tSeaWash, tSeaMask);
        float effFog = clamp(tFogT * mix(0.82, 0.22, tSeaMask), 0.0, 0.84) * (1.0 - 0.94 * max(uOverview, uFogSuppress));
        gl_FragColor.rgb = mix(mix(gl_FragColor.rgb, tWash, uOverview), tAerial, effFog);
        if (uGroundOpacity > 0.0) {
          vec4 gTex = texture2D(uGround, vTerrainUv);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, gTex.rgb, gTex.a * uGroundOpacity * (1.0 - tSeaMask * 0.92));
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'lowpoly-local-terrain-v3';
  return mat;
}

/**
 * 支援真實投射陰影的主路線路面材質（MeshLambertMaterial + onBeforeCompile）：
 * 乾淨灰色柏油、淺灰石材路緣石、清楚白色邊線與虛線，車手與行道樹陰影清楚落在路面。
 */
function createRoadMaterial(
  overviewUniform: THREE.Uniform<number>,
  fogSuppressUniform: THREE.Uniform<number>,
  fogColor: THREE.Color,
  terrainTint: THREE.Vector3,
  roadDarken: number,
  totalLengthM: number,
) {
  const mat = new THREE.MeshLambertMaterial({
    color: '#ffffff',
    transparent: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const uniforms = {
    uOverview: overviewUniform,
    uFogSuppress: fogSuppressUniform,
    uRoadDarken: { value: roadDarken },
    uFogColor: { value: fogColor.clone() },
    uTerrainTint: { value: terrainTint.clone() },
    uTotalLengthM: { value: totalLengthM },
  };
  mat.userData.customUniforms = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aMountain; varying vec2 vRoadUv; varying vec3 vRoadWorldPos; varying float vMountain;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vRoadUv = uv;
        vMountain = aMountain;
        vRoadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uOverview;
        uniform float uFogSuppress;
        uniform float uRoadDarken;
        uniform vec3 uFogColor;
        uniform vec3 uTerrainTint;
        uniform float uTotalLengthM;
        varying vec2 vRoadUv;
        varying vec3 vRoadWorldPos;
        varying float vMountain;
        float rHash21(vec2 p){p=fract(p*vec2(127.1,311.7));p+=dot(p,p+34.53);return fract(p.x*p.y);}
        float rNoise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);vec2 u=f*f*(3.0-2.0*f);return mix(mix(rHash21(i),rHash21(i+vec2(1,0)),u.x),mix(rHash21(i+vec2(0,1)),rHash21(i+vec2(1,1)),u.x),u.y);}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float u = vRoadUv.x;
        float distM = vRoadUv.y;
        float distFromCenter = abs(u - 0.5) * 2.0;
        float alpha = 1.0 - smoothstep(0.94, 0.995, distFromCenter);
        if (alpha < 0.02) discard;

        // 乾淨低多邊形灰色柏油（微細顆粒，不泥濘）
        float grain = rNoise(vRoadWorldPos.xz * 0.9) * 0.5 + 0.5;
        vec3 asphalt = mix(vec3(0.43, 0.46, 0.50), vec3(0.49, 0.52, 0.55), grain);
        // 淺灰混凝土路緣／山路水溝蓋板帶（含每隔 2.4 m 的石板接縫）
        float curbSeam = 1.0 - smoothstep(0.02, 0.05, abs(fract(distM / 2.4) - 0.5));
        vec3 curbCol = mix(vec3(0.83, 0.81, 0.76), vec3(0.66, 0.64, 0.60), curbSeam * 0.58);
        // 山路每 12 m 嵌入深鐵灰水溝鐵柵蓋板（對齊 target-climb.png）
        float grateCycle = fract(distM / 12.0);
        float grateAlong = step(0.45, grateCycle) * (1.0 - step(0.55, grateCycle));
        float grateAcross = step(0.815, distFromCenter) * (1.0 - step(0.925, distFromCenter));
        float grateBars = step(0.45, fract(distM * 5.0));
        vec3 grateCol = mix(vec3(0.24, 0.27, 0.30), vec3(0.42, 0.45, 0.48), grateBars * 0.65);
        curbCol = mix(curbCol, grateCol, grateAlong * grateAcross * smoothstep(0.35, 0.7, vMountain));

        float curbMask = smoothstep(0.79, 0.825, distFromCenter);
        float gutter = 1.0 - smoothstep(0.0, 0.025, abs(distFromCenter - 0.80));
        vec3 col = mix(asphalt, curbCol, curbMask);
        col *= 1.0 - gutter * 0.24;

        // 乾淨白色外側邊線
        float edgeStripe = 1.0 - smoothstep(0.013, 0.026, abs(distFromCenter - 0.72));
        col = mix(col, vec3(0.95, 0.96, 0.97), edgeStripe * 0.88);

        // 中心虛線：市區白色、山路自動平滑過渡為台灣公路黃色虛線（target-climb.png）
        float centerBand = 1.0 - smoothstep(0.015, 0.030, abs(u - 0.5));
        float dash = smoothstep(0.38, 0.43, fract(distM / 11.5)) * (1.0 - smoothstep(0.86, 0.91, fract(distM / 11.5)));
        vec3 centerCol = mix(vec3(0.96, 0.97, 0.98), vec3(0.94, 0.74, 0.20), smoothstep(0.25, 0.75, vMountain));
        col = mix(col, centerCol, centerBand * dash * 0.92);

        // 終點方格線（僅在終點前 2.2 m）
        float distToFinish = abs(uTotalLengthM - distM);
        if (distToFinish < 2.2 && distFromCenter < 0.74) {
          float cx = floor(u * 14.0);
          float cy = floor(distToFinish * 1.2);
          float checker = mod(cx + cy, 2.0);
          vec3 finishCol = mix(vec3(0.22, 0.27, 0.33), vec3(0.98, 0.97, 0.94), checker);
          col = mix(col, finishCol, 0.82);
        }

        diffuseColor.rgb = col * uRoadDarken * uTerrainTint;
        diffuseColor.a = alpha;`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        float rCamDist = length(cameraPosition - vRoadWorldPos);
        float rFogT = 1.0 - exp(-max(0.0, rCamDist - 140.0) * 0.00050);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, clamp(rFogT * 0.82, 0.0, 0.85) * (1.0 - max(uOverview, uFogSuppress)));`,
      );
  };
  mat.customProgramCacheKey = () => 'lowpoly-road-ribbon-v2';
  return mat;
}

export function PaintedTerrain({
  adapted,
  weather,
  sunDirection,
  mapIndex,
  overviewMix = 0,
  overviewPalette,
  fogSuppress = overviewPalette,
  mountainWeightAtDist,
}: PaintedTerrainProps) {
  const palette = getWeatherPalette(weather);
  const lighting = getLowpolyWeatherLighting(weather);
  const hasMap = !!mapIndex?.roads.length;
  const hasForestMap = useMemo(
    () => (mapIndex?.areas.some((a) => a.kind === 'forest') ? 1.0 : 0.0),
    [mapIndex],
  );
  const mountainScene = useMemo(() => {
    if (!mountainWeightAtDist) return 0;
    let sum = 0;
    const samples = 10;
    for (let i = 0; i < samples; i++) {
      sum += mountainWeightAtDist((adapted.totalRouteDistM * (i + 0.5)) / samples);
    }
    return sum / samples;
  }, [adapted.totalRouteDistM, mountainWeightAtDist]);

  const nearHasSea = useMemo(
    () => gridHasSea(adapted.nearTerrain, adapted.originEleM, adapted.isFallbackTerrain),
    [adapted],
  );
  const midHasSea = useMemo(
    () => gridHasSea(adapted.midTerrain, adapted.originEleM, adapted.isFallbackTerrain),
    [adapted],
  );
  const farHasSea = useMemo(
    () => gridHasSea(adapted.farTerrain, adapted.originEleM, adapted.isFallbackTerrain),
    [adapted],
  );

  const localGeom = useMemo(
    () => buildLocalTerrainGeometry(adapted.nearTerrain, adapted.route, hasMap, adapted.originEleM, nearHasSea),
    [adapted, hasMap, nearHasSea],
  );

  const styleTex = useMemo(() => {
    const size = 128;
    const data = buildTerrainStyleTextureData(
      adapted.nearTerrain,
      mapIndex?.buildings ?? [],
      adapted.isFallbackTerrain,
      size,
    );
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.flipY = false;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }, [adapted, mapIndex]);
  useEffect(() => () => styleTex.dispose(), [styleTex]);

  const outerGrid = adapted.farTerrain ?? adapted.midTerrain ?? adapted.nearTerrain;
  const outerHasSea = adapted.farTerrain ? farHasSea : adapted.midTerrain ? midHasSea : nearHasSea;
  const outerTex = useMemo(() => {
    const size = 64;
    const data = buildOuterFloorTextureData(outerGrid, adapted.originEleM, outerHasSea, size);
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.flipY = false;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }, [outerGrid, adapted.originEleM, outerHasSea]);
  useEffect(() => () => outerTex.dispose(), [outerTex]);

  const outerFloorGeom = useMemo(() => {
    const span = Math.max(outerGrid.maxX - outerGrid.minX, outerGrid.maxZ - outerGrid.minZ);
    const size = Math.max(240_000, span * 6);
    const geom = new THREE.PlaneGeometry(size, size);
    geom.rotateX(-Math.PI / 2);
    const cx = (outerGrid.minX + outerGrid.maxX) * 0.5;
    const cz = (outerGrid.minZ + outerGrid.maxZ) * 0.5;
    const floorY = outerHasSea ? -adapted.originEleM - 6 : -35;
    geom.translate(cx, floorY, cz);
    return geom;
  }, [outerGrid, outerHasSea, adapted.originEleM]);

  const overview = useMemo(() => {
    if (!mapIndex?.tiles.size) return null;
    const grid = adapted.nearTerrain;
    const canvas = document.createElement('canvas');
    const width = grid.maxX - grid.minX, depth = grid.maxZ - grid.minZ;
    const scale = 1024 / Math.max(width, depth);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(depth * scale));
    drawOverviewGround(canvas.getContext('2d')!, mapIndex, grid);
    const tex = new THREE.CanvasTexture(canvas);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, [adapted, mapIndex]);
  useEffect(() => () => overview?.dispose(), [overview]);

  // 中景地形（optional：僅在 scene.terrain.mid 存在時建立，內挖 near 範圍）
  const midGeom = useMemo(
    () =>
      adapted.midTerrain
        ? buildRingTerrainGeometry(
            adapted.midTerrain,
            adapted.nearTerrain,
            {
              innerMarginM: 100,
              innerSinkM: 32,
              blendBandM: 220,
              edgeSinkM: 14,
            },
            adapted.originEleM,
            midHasSea,
          )
        : null,
    [adapted, midHasSea],
  );

  // 遠景地形（有 mid 時內挖 mid 範圍，無 mid 時退回原本內挖 near 範圍）
  const farInnerBounds = adapted.midTerrain ?? adapted.nearTerrain;
  const distantGeom = useMemo(
    () =>
      adapted.farTerrain
        ? buildRingTerrainGeometry(
            adapted.farTerrain,
            farInnerBounds,
            {
              innerMarginM: 120,
              innerSinkM: 45,
              blendBandM: 420,
              edgeSinkM: 22,
            },
            adapted.originEleM,
            farHasSea,
          )
        : null,
    [adapted, farInnerBounds, farHasSea],
  );

  const roadGeom = useMemo(
    () => buildRoadGeometry(adapted.route, mountainWeightAtDist),
    [adapted.route, mountainWeightAtDist],
  );

  const paletteMix = useMemo(() => new THREE.Uniform(0), []);
  paletteMix.value = overviewPalette;
  const fogSuppressUniform = useMemo(() => new THREE.Uniform(0), []);
  fogSuppressUniform.value = fogSuppress;
  const localMat = useMemo(
    () =>
      createLocalTerrainMaterial(
        paletteMix,
        fogSuppressUniform,
        new THREE.Color(lighting.fogColor),
        new THREE.Color(lighting.distantFogColor),
        new THREE.Vector3(...palette.terrainTint),
        hasMap,
        adapted.isFallbackTerrain ? 1.0 : 0.0,
        mountainScene,
        hasForestMap,
        adapted.originEleM,
        nearHasSea ? 1.0 : 0.0,
      ),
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
          uOverview: paletteMix,
          uFogSuppress: fogSuppressUniform,
          uSeaEnabled: { value: midHasSea ? 1.0 : 0.0 },
          uFogColor: { value: new THREE.Color(lighting.fogColor) },
          uDistantFogColor: { value: new THREE.Color(lighting.distantFogColor) },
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
          uOverview: paletteMix,
          uFogSuppress: fogSuppressUniform,
          uSeaEnabled: { value: farHasSea ? 1.0 : 0.0 },
          uFogColor: { value: new THREE.Color(lighting.fogColor) },
          uDistantFogColor: { value: new THREE.Color(lighting.distantFogColor) },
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

  const outerFloorMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: OUTER_FLOOR_VERT,
        fragmentShader: OUTER_FLOOR_FRAG,
        uniforms: {
          uOuterBounds: {
            value: new THREE.Vector4(outerGrid.minX, outerGrid.maxX, outerGrid.minZ, outerGrid.maxZ),
          },
          uOuterTex: { value: outerTex },
          uTerrainTint: { value: new THREE.Vector3(...palette.terrainTint) },
          uFogColor: { value: new THREE.Color(lighting.fogColor) },
          uDistantFogColor: { value: new THREE.Color(lighting.distantFogColor) },
          uOverview: paletteMix,
          uFogSuppress: fogSuppressUniform,
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [outerGrid, outerTex],
  );

  const roadMat = useMemo(
    () =>
      createRoadMaterial(
        paletteMix,
        fogSuppressUniform,
        new THREE.Color(lighting.fogColor),
        new THREE.Vector3(...palette.terrainTint),
        palette.roadDarken,
        adapted.totalRouteDistM,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const lu = localMat.userData.customUniforms as {
    uTerrainTint: { value: THREE.Vector3 };
    uFogColor: { value: THREE.Color };
    uDistantFogColor: { value: THREE.Color };
    uGround: { value: THREE.Texture | null };
    uGroundOpacity: { value: number };
    uStyleTex: { value: THREE.Texture | null };
    uHasStyleTex: { value: number };
    uHasMap: { value: number };
    uFallbackFlat: { value: number };
    uMountainScene: { value: number };
    uHasForestMap: { value: number };
    uOriginEleM: { value: number };
    uSeaEnabled: { value: number };
  };
  lu.uTerrainTint.value.set(...palette.terrainTint);
  lu.uFogColor.value.set(lighting.fogColor);
  lu.uDistantFogColor.value.set(lighting.distantFogColor);
  lu.uGround.value = overview;
  lu.uGroundOpacity.value = overview ? 0.85 * overviewMix : 0;
  lu.uStyleTex.value = styleTex;
  lu.uHasStyleTex.value = 1.0;
  lu.uHasMap.value = hasMap ? 1.0 : 0.0;
  lu.uFallbackFlat.value = adapted.isFallbackTerrain ? 1.0 : 0.0;
  lu.uMountainScene.value = mountainScene;
  lu.uHasForestMap.value = hasForestMap;
  lu.uOriginEleM.value = adapted.originEleM;
  lu.uSeaEnabled.value = nearHasSea ? 1.0 : 0.0;

  midMat.uniforms.uSeaEnabled!.value = midHasSea ? 1.0 : 0.0;
  distantMat.uniforms.uSeaEnabled!.value = farHasSea ? 1.0 : 0.0;
  for (const m of [midMat, distantMat]) {
    m.uniforms.uSunDir!.value.set(...sunDirection).normalize();
    m.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
    m.uniforms.uFogColor!.value.set(lighting.fogColor);
    m.uniforms.uDistantFogColor!.value.set(lighting.distantFogColor);
  }
  outerFloorMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  outerFloorMat.uniforms.uFogColor!.value.set(lighting.fogColor);
  outerFloorMat.uniforms.uDistantFogColor!.value.set(lighting.distantFogColor);

  const ru = roadMat.userData.customUniforms as {
    uRoadDarken: { value: number };
    uFogColor: { value: THREE.Color };
    uTerrainTint: { value: THREE.Vector3 };
    uTotalLengthM: { value: number };
  };
  ru.uRoadDarken.value = palette.roadDarken;
  ru.uFogColor.value.set(lighting.fogColor);
  ru.uTerrainTint.value.set(...palette.terrainTint);
  ru.uTotalLengthM.value = adapted.totalRouteDistM;

  useEffect(() => {
    return () => {
      localGeom.dispose();
      midGeom?.dispose();
      distantGeom?.dispose();
      outerFloorGeom.dispose();
      roadGeom.dispose();
      localMat.dispose();
      midMat.dispose();
      distantMat.dispose();
      outerFloorMat.dispose();
      roadMat.dispose();
    };
  }, [localGeom, midGeom, distantGeom, outerFloorGeom, roadGeom, localMat, midMat, distantMat, outerFloorMat, roadMat]);

  return (
    <group>
      <mesh geometry={outerFloorGeom} material={outerFloorMat} />
      {distantGeom && <mesh geometry={distantGeom} material={distantMat} />}
      {midGeom && <mesh geometry={midGeom} material={midMat} />}
      <mesh geometry={localGeom} material={localMat} receiveShadow />
      <mesh geometry={roadGeom} material={roadMat} receiveShadow renderOrder={2} />
    </group>
  );
}
