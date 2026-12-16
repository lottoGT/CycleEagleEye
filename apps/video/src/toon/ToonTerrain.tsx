/**
 * 手繪動畫風地形與平滑道路（T-20261125-09）：
 * - 局部高解析陽明山地形（平滑削整路基、柔和手繪水彩草坡與暖石色階、無粗黑描邊）；
 * - 遠景 ±18 km 大範圍山巒網格（強烈空氣透視往淡藍淡出，營造層層遠山）；
 * - Catmull-Rom 曲線細分的圓滑山路（自然柔邊融入草地、無折角、無黑邊）。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { sampleRouteAtDistance } from './routeMath.js';
import type { ToonFixture, ToonRoutePoint, ToonTerrainGrid, ToonWeather } from './types.js';
import { getWeatherPalette } from './weatherMath.js';

export const ROAD_HALF_WIDTH_M = 4.2;
const ROAD_VERGE_WIDTH_M = 1.1;
const ROAD_ELEVATION_OFFSET_M = 0.44;

interface DensePoint {
  x: number;
  y: number;
  z: number;
}

/** 先以 Catmull-Rom 採樣產生密集平滑路線點（每 4 m 一點），供路基削整與草木避讓共用 */
export function buildDenseSmoothRoute(route: readonly ToonRoutePoint[], stepM = 4): DensePoint[] {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const pts: DensePoint[] = [];
  for (let i = 0; i < count; i++) {
    const d = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, d, 12);
    pts.push({ x: s.x, y: s.y, z: s.z });
  }
  return pts;
}

function nearestDenseRouteSample(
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

function buildLocalTerrainGeometry(grid: ToonTerrainGrid, route: readonly ToonRoutePoint[]): THREE.BufferGeometry {
  const { cols, rows, minX, maxX, minZ, maxZ, heights } = grid;
  const dense = buildDenseSmoothRoute(route, 6);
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

      // 道路廊道內平滑削整路基，確保平滑曲線路面不會被地形三角形刺穿
      const nearest = nearestDenseRouteSample(dense, x, z);
      if (nearest.distSq < 32 * 32) {
        const d = Math.sqrt(nearest.distSq);
        const t = Math.max(0, Math.min(1, (d - 10.5) / 21.5));
        const smooth = t * t * (3 - 2 * t);
        const shelfY = nearest.roadY - 0.25;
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
      indices.push(a, d, b);
      indices.push(b, d, e);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/** 建置遠景 ±18 km 低解析山巒網格，局部範圍內略微下沉避免與近景地形重疊閃爍 */
function buildDistantTerrainGeometry(
  distant: ToonTerrainGrid,
  localBounds: ToonTerrainGrid,
): THREE.BufferGeometry {
  const { cols, rows, minX, maxX, minZ, maxZ, heights } = distant;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);

  const innerMinX = localBounds.minX + 120;
  const innerMaxX = localBounds.maxX - 120;
  const innerMinZ = localBounds.minZ + 120;
  const innerMaxZ = localBounds.maxZ - 120;

  for (let r = 0; r < rows; r++) {
    const vz = r / (rows - 1);
    const z = minZ + vz * (maxZ - minZ);
    for (let c = 0; c < cols; c++) {
      const ux = c / (cols - 1);
      const x = minX + ux * (maxX - minX);
      const idx = r * cols + c;
      let y = heights[idx] ?? 0;

      // 在局部高解析地形內部平緩下壓，確保遠山無縫銜接且絕不 z-fighting
      if (x > innerMinX && x < innerMaxX && z > innerMinZ && z < innerMaxZ) {
        y -= 45;
      } else {
        // 邊界微調避免接縫浮起
        const dx = Math.max(0, innerMinX - x, x - innerMaxX);
        const dz = Math.max(0, innerMinZ - z, z - innerMaxZ);
        const edgeDist = Math.hypot(dx, dz);
        if (edgeDist < 420) {
          const t = edgeDist / 420;
          y -= (1 - t * t * (3 - 2 * t)) * 22;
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
      indices.push(a, d, b);
      indices.push(b, d, e);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/** 以 Catmull-Rom 曲線每 2.5 m 密集建置圓滑道路帶（徹底消除彎道折角） */
function buildRoadGeometry(route: readonly ToonRoutePoint[]): THREE.BufferGeometry {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const stepM = 2.5;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const fullHalfW = ROAD_HALF_WIDTH_M + ROAD_VERGE_WIDTH_M;

  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const dist = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, dist, 10);
    const y = s.y + ROAD_ELEVATION_OFFSET_M;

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
      indices.push(a, b, c);
      indices.push(b, d, c);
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

/** 手繪水彩／廣告顏料風格局部地形著色器（柔和筆觸草坡、暖灰山石、冷藍陰影、無黑描邊） */
const LOCAL_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;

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

    // 1. 多層次水彩筆觸草坡色塊（陽光嫩草綠、茂盛草綠、深林翠綠）
    float macroPatch = fbm(vWorldPos.xz * 0.008 + vec2(3.1, 8.7));
    float brushDab   = fbm(vWorldPos.xz * 0.055 + vec2(macroPatch * 2.4, -macroPatch * 1.9));
    float fineStroke = vnoise(vWorldPos.xz * 0.22 + vec2(brushDab * 1.8));

    vec3 meadowSun  = vec3(0.50, 0.77, 0.30); // 暖陽黃綠
    vec3 meadowMid  = vec3(0.30, 0.62, 0.27); // 飽滿草綠
    vec3 forestDeep = vec3(0.16, 0.43, 0.26); // 陰涼深林綠

    vec3 grassCol = mix(forestDeep, meadowMid, smoothstep(0.32, 0.60, macroPatch));
    grassCol = mix(grassCol, meadowSun, smoothstep(0.54, 0.80, macroPatch * 0.65 + brushDab * 0.45));
    // 細筆觸明暗微調，消除大面積平坦塑膠感
    grassCol *= (0.91 + fineStroke * 0.17);

    // 2. 較陡峭山壁柔和過渡到暖灰苔石（無硬黑描邊）
    float slopeGrass = smoothstep(0.76, 0.89, N.y);
    vec3 warmRock = mix(vec3(0.45, 0.49, 0.47), vec3(0.62, 0.63, 0.57), brushDab);
    vec3 baseCol = mix(warmRock, grassCol, slopeGrass);

    // 3. 柔和手繪明暗（陽光面偏暖、背光面偏清澈藍綠陰影）
    float ndl = dot(N, L);
    float lightSoft = smoothstep(-0.22, 0.75, ndl);
    float painterlyStep = mix(lightSoft, smoothstep(0.08, 0.55, ndl), 0.35);

    vec3 shadowCol = baseCol * vec3(0.56, 0.71, 0.85);
    vec3 litCol    = baseCol * vec3(1.13, 1.10, 0.96);
    vec3 color = mix(shadowCol, litCol, painterlyStep);

    // 天光微補光（讓朝天坡面更通透）
    color += vec3(0.04, 0.07, 0.10) * max(0.0, N.y) * 0.5;

    // 4. 天氣色偏
    color *= uTerrainTint;

    // 5. 空氣透視（隨距離自然淡入淡天藍霧）
    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00055);
    vec3 aerialCol = mix(uFogColor, uDistantFogColor, smoothstep(450.0, 1800.0, camDist));
    color = mix(color, aerialCol, clamp(fogT * 0.86, 0.0, 0.88));

    gl_FragColor = vec4(color, 1.0);
  }
`;

/** 遠景 ±18 km 山巒著色器（層次分明的空氣透視，越遠越淡、越偏藍） */
const DISTANT_TERRAIN_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uTerrainTint;
  uniform vec3 uFogColor;
  uniform vec3 uDistantFogColor;
  uniform vec4 uLocalBounds; // minX, maxX, minZ, maxZ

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
    // 在局部高解析地形內側丟棄，避免重疊
    if (
      vWorldPos.x > uLocalBounds.x + 80.0 &&
      vWorldPos.x < uLocalBounds.y - 80.0 &&
      vWorldPos.z > uLocalBounds.z + 80.0 &&
      vWorldPos.z < uLocalBounds.w - 80.0
    ) {
      discard;
    }

    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);

    float camDist = length(cameraPosition - vWorldPos);
    float patchN = vnoise(vWorldPos.xz * 0.0014 + vec2(2.3, 6.1));

    // 遠山底色：手繪動畫常見的青綠→淡藍綠漸變
    vec3 nearRidge = mix(vec3(0.24, 0.50, 0.38), vec3(0.38, 0.64, 0.44), patchN);
    vec3 farRidge  = mix(vec3(0.42, 0.64, 0.78), vec3(0.54, 0.74, 0.85), patchN);
    float distMix = smoothstep(850.0, 6500.0, camDist);
    vec3 baseCol = mix(nearRidge, farRidge, distMix);

    float ndl = dot(N, L);
    float light = smoothstep(-0.25, 0.72, ndl);
    vec3 shadowCol = baseCol * vec3(0.68, 0.78, 0.94);
    vec3 litCol    = baseCol * vec3(1.12, 1.10, 1.01);
    vec3 col = mix(shadowCol, litCol, light) * uTerrainTint;

    // 谷地薄嵐＋強烈距離空氣透視（往淡藍淡出）
    float valleyMist = (1.0 - smoothstep(-320.0, 160.0, vWorldPos.y)) * 0.34;
    float aerialT = 1.0 - exp(-max(0.0, camDist - 400.0) * 0.00024);
    float totalFog = clamp(aerialT * 0.92 + valleyMist * (1.0 - aerialT * 0.5), 0.18, 0.94);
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

/** 柔和自然山路著色器（暖灰柏油／自然土路感、兩緣柔化銜接草地、無黑描邊） */
const ROAD_FRAG = /* glsl */ `
  uniform float uRoadDarken;
  uniform vec3 uFogColor;
  uniform vec3 uTerrainTint;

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

    // 有機邊緣羽化（模擬路肩泥土與草皮自然侵蝕交界）
    float edgeNoise = (vnoise(vec2(distM * 0.35, u * 4.0)) - 0.5) * 0.08;
    float distFromCenter = abs(u - 0.5) * 2.0; // 0 = 路心, 1 = 最外緣
    float alpha = 1.0 - smoothstep(0.76 + edgeNoise, 0.98 + edgeNoise, distFromCenter);
    if (alpha < 0.02) discard;

    // 柔和暖灰山路底色＋細微手繪筆觸紋理
    float grain = vnoise(vWorldPos.xz * 0.55) * 0.65 + vnoise(vWorldPos.xz * 1.9) * 0.35;
    vec3 warmAsphalt = mix(vec3(0.56, 0.57, 0.54), vec3(0.67, 0.66, 0.61), grain);
    // 路肩過渡成柔和暖土米色
    vec3 dirtVerge   = mix(vec3(0.60, 0.56, 0.44), vec3(0.46, 0.56, 0.33), smoothstep(0.70, 0.92, distFromCenter));
    vec3 col = mix(warmAsphalt, dirtVerge, smoothstep(0.64, 0.86, distFromCenter));

    // 微微淡化的柔和乳白中心虛線（不刺眼、像手繪鄉間公路）
    float centerBand = 1.0 - smoothstep(0.018, 0.036, abs(u - 0.5));
    float dash = smoothstep(0.44, 0.50, fract(distM / 18.0)) * (1.0 - smoothstep(0.92, 0.98, fract(distM / 18.0)));
    col = mix(col, vec3(0.90, 0.89, 0.83), centerBand * dash * 0.55);

    // 柔和輪跡明暗變化
    float track = exp(-pow((abs(u - 0.5) - 0.18) * 10.0, 2.0));
    col *= (1.0 - track * 0.06);

    // 天氣明度與色偏（雨天濕暗）
    col *= uRoadDarken * uTerrainTint;

    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-max(0.0, camDist - 120.0) * 0.00055);
    col = mix(col, uFogColor, clamp(fogT * 0.82, 0.0, 0.85));

    gl_FragColor = vec4(col, alpha);
  }
`;

interface ToonTerrainProps {
  fixture: ToonFixture;
  weather: ToonWeather;
  sunDirection: [number, number, number];
}

export function ToonTerrain({ fixture, weather, sunDirection }: ToonTerrainProps) {
  const palette = getWeatherPalette(weather);

  const localGeom = useMemo(
    () => buildLocalTerrainGeometry(fixture.terrain, fixture.route),
    [fixture],
  );
  const distantGeom = useMemo(
    () =>
      fixture.distantTerrain
        ? buildDistantTerrainGeometry(fixture.distantTerrain, fixture.terrain)
        : null,
    [fixture],
  );
  const roadGeom = useMemo(() => buildRoadGeometry(fixture.route), [fixture]);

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
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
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
          uLocalBounds: {
            value: new THREE.Vector4(
              fixture.terrain.minX,
              fixture.terrain.maxX,
              fixture.terrain.minZ,
              fixture.terrain.maxZ,
            ),
          },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fixture.terrain],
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
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  localMat.uniforms.uSunDir!.value.set(...sunDirection).normalize();
  localMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  localMat.uniforms.uFogColor!.value.set(palette.fogColor);
  localMat.uniforms.uDistantFogColor!.value.set(palette.distantFogColor);

  distantMat.uniforms.uSunDir!.value.set(...sunDirection).normalize();
  distantMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);
  distantMat.uniforms.uFogColor!.value.set(palette.fogColor);
  distantMat.uniforms.uDistantFogColor!.value.set(palette.distantFogColor);

  roadMat.uniforms.uRoadDarken!.value = palette.roadDarken;
  roadMat.uniforms.uFogColor!.value.set(palette.fogColor);
  roadMat.uniforms.uTerrainTint!.value.set(...palette.terrainTint);

  useEffect(() => {
    return () => {
      localGeom.dispose();
      distantGeom?.dispose();
      roadGeom.dispose();
      localMat.dispose();
      distantMat.dispose();
      roadMat.dispose();
    };
  }, [localGeom, distantGeom, roadGeom, localMat, distantMat, roadMat]);

  return (
    <group>
      {distantGeom && <mesh geometry={distantGeom} material={distantMat} />}
      <mesh geometry={localGeom} material={localMat} />
      <mesh geometry={roadGeom} material={roadMat} renderOrder={1} />
    </group>
  );
}
