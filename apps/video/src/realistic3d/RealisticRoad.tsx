/**
 * 寫實山路柏油路面、白色標線、金屬護欄與車燈地面投影（realistic3d）：
 * - 路面使用 Poly Haven `asphalt_02` PBR 貼圖（無素材時自動用程式化柏油貼圖），
 *   加上白色雙側邊線與中心虛線，並即時在 shader 內計算 5 位車友的前燈錐形光束與紅尾燈地面反光；
 * - 兩側程式產生鍍鋅鋼質 W 型護欄（立柱 + 連續波形橫樑 + 反光貓眼），全部採確定性幾何。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { PaintedRiderState } from '../painted/sceneAdapter.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonRoutePoint } from '../toon/types.js';
import type { PbrTextureSet } from './assets.js';
import {
  REALISTIC_ROAD_ELEVATION_OFFSET_M,
  REALISTIC_ROAD_HALF_WIDTH_M,
  REALISTIC_ROAD_VERGE_WIDTH_M,
  REALISTIC_ROUTE_TANGENT_WINDOW_M,
} from './constants.js';
import type { TimeOfDayState } from './timeOfDay.js';

const MAX_RIDER_LIGHTS = 5;

function buildRoadRibbonGeometry(route: readonly ToonRoutePoint[]): THREE.BufferGeometry {
  const totalLen = route[route.length - 1]!.segmentDistM;
  const stepM = 2.0;
  const count = Math.max(2, Math.floor(totalLen / stepM) + 1);
  const fullHalfW = REALISTIC_ROAD_HALF_WIDTH_M + REALISTIC_ROAD_VERGE_WIDTH_M;

  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const dist = Math.min(totalLen, i * stepM);
    const s = sampleRouteAtDistance(route, dist, REALISTIC_ROUTE_TANGENT_WINDOW_M);
    const y = s.y + REALISTIC_ROAD_ELEVATION_OFFSET_M;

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

/** 沿單側路肩建立連續護欄鋼條幾何 */
function buildGuardrailRibbon(
  route: readonly ToonRoutePoint[],
  sideSign: 1 | -1,
  startDistM: number,
  endDistM: number,
): THREE.BufferGeometry {
  const stepM = 3.5;
  const totalLen = route[route.length - 1]!.segmentDistM;
  const d0 = Math.max(0, startDistM);
  const d1 = Math.min(totalLen, endDistM);
  const count = Math.max(2, Math.floor((d1 - d0) / stepM) + 1);
  const offset = (REALISTIC_ROAD_HALF_WIDTH_M + 0.52) * sideSign;
  const railCenterH = 0.72;
  const halfRibbonH = 0.16;

  const positions = new Float32Array(count * 2 * 3);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const dist = Math.min(d1, d0 + i * stepM);
    const s = sampleRouteAtDistance(route, dist, REALISTIC_ROUTE_TANGENT_WINDOW_M);
    const baseY = s.y + REALISTIC_ROAD_ELEVATION_OFFSET_M + railCenterH;
    const x = s.x + s.rx * offset;
    const z = s.z + s.rz * offset;

    const vIdx = i * 2;
    positions[vIdx * 3] = x;
    positions[vIdx * 3 + 1] = baseY - halfRibbonH;
    positions[vIdx * 3 + 2] = z;

    positions[(vIdx + 1) * 3] = x;
    positions[(vIdx + 1) * 3 + 1] = baseY + halfRibbonH;
    positions[(vIdx + 1) * 3 + 2] = z;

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
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const ROAD_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ROAD_FRAG = /* glsl */ `
  uniform sampler2D uAsphaltMap;
  uniform sampler2D uAsphaltNormal;
  uniform sampler2D uAsphaltRough;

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

  uniform vec3 uRiderPos[${MAX_RIDER_LIGHTS}];
  uniform vec3 uRiderFwd[${MAX_RIDER_LIGHTS}];
  uniform float uHeadlightBoost;
  uniform float uTaillightBoost;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  vec3 toLinear(vec3 c) {
    return pow(max(c, vec3(0.0)), vec3(2.2));
  }

  void main() {
    float u = vUv.x;
    float distM = vUv.y;
    float distFromCenter = abs(u - 0.5) * 2.0;

    // 路肩羽化邊緣，自然貼合山坡草地
    float alpha = 1.0 - smoothstep(0.84, 0.99, distFromCenter);
    if (alpha < 0.02) discard;

    vec2 texUv = vec2(u * 2.4, distM * 0.22);
    vec3 aspAlb = toLinear(texture2D(uAsphaltMap, texUv).rgb) * 0.56;
    vec3 aspNts = texture2D(uAsphaltNormal, texUv).xyz * 2.0 - 1.0;
    float aspRough = clamp(texture2D(uAsphaltRough, texUv).r * 0.85, 0.28, 0.92);

    // 輪跡微暗、路面略帶傍晚露水微光感
    float wheelTrack = exp(-pow((abs(u - 0.5) - 0.19) * 11.0, 2.0));
    aspAlb *= (1.0 - wheelTrack * 0.12);
    aspRough = mix(aspRough, aspRough * 0.72, wheelTrack * 0.65);

    // 白色邊線（雙側實線）與中心白色虛線
    float edgeLineL = 1.0 - smoothstep(0.008, 0.017, abs(u - 0.12));
    float edgeLineR = 1.0 - smoothstep(0.008, 0.017, abs(u - 0.88));
    float centerBand = 1.0 - smoothstep(0.009, 0.018, abs(u - 0.5));
    float dashPhase = fract(distM / 12.0);
    float centerDash = smoothstep(0.06, 0.10, dashPhase) * (1.0 - smoothstep(0.46, 0.50, dashPhase));
    float paintMask = clamp(max(max(edgeLineL, edgeLineR) * 0.88, centerBand * centerDash * 0.85), 0.0, 0.92);
    // 讓路面顆粒稍微透出標線，並控制標線明度避免前燈照射時過曝成白條
    paintMask *= (0.74 + 0.24 * aspRough);

    vec3 paintCol = vec3(0.54, 0.53, 0.49);
    vec3 albedo = mix(aspAlb, paintCol, paintMask);
    float rough = mix(aspRough, 0.60, paintMask * 0.5);

    // 法線擾動
    vec3 geomN = normalize(vWorldNormal);
    vec3 T = normalize(cross(vec3(0.0, 0.0, 1.0), geomN) + vec3(1e-4, 0.0, 0.0));
    vec3 B = normalize(cross(geomN, T));
    vec3 N = normalize(geomN + (T * aspNts.x + B * aspNts.y) * 0.35);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // 夕陽 + 月光 + 天穹間接光 + 濕潤柏油微鏡面高光
    vec3 Lsun = normalize(vec3(uSunDir.x, max(0.04, uSunDir.y + 0.05), uSunDir.z));
    float ndlSun = max(0.0, dot(N, Lsun));
    vec3 Hsun = normalize(Lsun + V);
    float specSun = pow(max(0.0, dot(N, Hsun)), mix(54.0, 10.0, rough)) * (1.0 - rough) * 0.55;

    vec3 Lmoon = normalize(uMoonDir);
    float ndlMoon = max(0.0, dot(N, Lmoon));
    vec3 Hmoon = normalize(Lmoon + V);
    float specMoon = pow(max(0.0, dot(N, Hmoon)), 28.0) * (1.0 - rough) * 0.25;

    float fresnel = pow(1.0 - max(0.0, dot(N, V)), 4.0) * (1.0 - rough) * 0.22;

    vec3 lit = (albedo * ndlSun + vec3(specSun)) * uSunColor * uSunIntensity;
    lit += (albedo * ndlMoon + vec3(specMoon)) * vec3(0.45, 0.60, 0.92) * uMoonIntensity;
    lit += albedo * mix(uHemiGround, uHemiSky, N.y * 0.5 + 0.5) * uHemiIntensity;
    lit += uHemiSky * fresnel * 0.55;

    // 5 位車友前燈（暖白錐形光斑）與尾燈（深紅光暈）照亮柏油路面（克制上限防過曝）
    vec3 headLightSum = vec3(0.0);
    vec3 tailLightSum = vec3(0.0);
    for (int i = 0; i < ${MAX_RIDER_LIGHTS}; i++) {
      vec3 rel = vWorldPos - uRiderPos[i];
      float d = length(rel);
      if (d < 34.0) {
        vec3 dir = rel / max(d, 0.001);
        vec3 fwd = normalize(uRiderFwd[i]);
        float align = dot(dir, fwd);

        // 前燈：前方錐角內形成柔和暖白光束，照亮路面而不炸白
        float cone = smoothstep(0.74, 0.96, align);
        float headAtten = exp(-d * 0.115) * smoothstep(0.4, 2.6, d);
        headLightSum += vec3(1.0, 0.91, 0.72) * (cone * headAtten * 0.82 * uHeadlightBoost);

        // 尾燈：車尾後方溫潤緋紅反光
        float rearCone = smoothstep(0.30, 0.88, -align);
        float tailAtten = exp(-d * 0.24);
        tailLightSum += vec3(1.0, 0.14, 0.08) * ((rearCone * 0.85 + 0.22) * tailAtten * 0.85 * uTaillightBoost);
      }
    }

    // 柔和壓縮重疊車燈亮度，避免 5 台車疊加後整段路過曝成純白
    vec3 riderPool = headLightSum / (1.0 + headLightSum * 0.55) + tailLightSum / (1.0 + tailLightSum * 0.45);
    lit += (albedo * 1.15 + vec3(0.035)) * riderPool;

    // 空氣透視霧
    float camDist = length(cameraPosition - vWorldPos);
    float fogT = 1.0 - exp(-camDist * uFogDensity);
    lit = mix(lit, uFogColor, clamp(fogT * 0.90, 0.0, 0.94));

    gl_FragColor = vec4(lit, alpha);
  }
`;

interface RealisticRoadProps {
  route: readonly ToonRoutePoint[];
  asphaltTex: PbrTextureSet;
  riders: readonly PaintedRiderState[];
  tod: TimeOfDayState;
}

export function RealisticRoad({ route, asphaltTex, riders, tod }: RealisticRoadProps) {
  const roadGeom = useMemo(() => buildRoadRibbonGeometry(route), [route]);

  // 護欄僅覆蓋 10 秒鏡頭涵蓋之山腰路段（dist 620 -> 1540 m），兩側皆設金屬護欄與反光點
  const guardrailStartM = 620;
  const guardrailEndM = 1540;
  const rightRailGeom = useMemo(
    () => buildGuardrailRibbon(route, 1, guardrailStartM, guardrailEndM),
    [route],
  );
  const leftRailGeom = useMemo(
    () => buildGuardrailRibbon(route, -1, guardrailStartM, guardrailEndM),
    [route],
  );

  // 護欄立柱與反光貓眼 InstancedMesh
  const { postMesh, reflectorMesh } = useMemo(() => {
    const totalLen = route[route.length - 1]!.segmentDistM;
    const d0 = Math.max(0, guardrailStartM);
    const d1 = Math.min(totalLen, guardrailEndM);
    const stepM = 5.0;
    const countPerSide = Math.max(2, Math.floor((d1 - d0) / stepM) + 1);
    const totalPosts = countPerSide * 2;

    const postGeom = new THREE.BoxGeometry(0.14, 0.95, 0.14);
    const postMat = new THREE.MeshStandardMaterial({
      color: '#7a838c',
      metalness: 0.72,
      roughness: 0.42,
    });
    const posts = new THREE.InstancedMesh(postGeom, postMat, totalPosts);

    const reflGeom = new THREE.BoxGeometry(0.16, 0.11, 0.09);
    const reflMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 1.45, 0.45), // 微暖琥珀色反光片（微觸發 Bloom）
      toneMapped: false,
    });
    const reflectors = new THREE.InstancedMesh(reflGeom, reflMat, Math.ceil(totalPosts / 2));

    const dummy = new THREE.Object3D();
    let pIdx = 0;
    let rIdx = 0;
    const sides: ReadonlyArray<1 | -1> = [1, -1];

    for (const side of sides) {
      const offset = (REALISTIC_ROAD_HALF_WIDTH_M + 0.56) * side;
      for (let i = 0; i < countPerSide; i++) {
        const dist = Math.min(d1, d0 + i * stepM);
        const s = sampleRouteAtDistance(route, dist, REALISTIC_ROUTE_TANGENT_WINDOW_M);
        const baseY = s.y + REALISTIC_ROAD_ELEVATION_OFFSET_M;
        const x = s.x + s.rx * offset;
        const z = s.z + s.rz * offset;

        dummy.position.set(x, baseY + 0.42, z);
        dummy.rotation.set(0, s.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        posts.setMatrixAt(pIdx++, dummy.matrix);

        // 每隔一根立柱放一顆護欄反光貓眼（靠路面內側，增添黃昏公路節奏感）
        if (i % 2 === 0 && rIdx < reflectors.count) {
          const rx = s.x + s.rx * (offset - side * 0.12);
          const rz = s.z + s.rz * (offset - side * 0.12);
          dummy.position.set(rx, baseY + 0.75, rz);
          dummy.rotation.set(0, s.yaw, 0);
          dummy.updateMatrix();
          reflectors.setMatrixAt(rIdx++, dummy.matrix);
        }
      }
    }
    posts.instanceMatrix.needsUpdate = true;
    reflectors.count = rIdx;
    reflectors.instanceMatrix.needsUpdate = true;
    return { postMesh: posts, reflectorMesh: reflectors };
  }, [route]);

  const railMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#6e7680',
        metalness: 0.62,
        roughness: 0.52,
        side: THREE.DoubleSide,
      }),
    [],
  );

  // 反光片隨黃昏入夜點亮（保持克制暖琥珀微點，不連成白線）
  (reflectorMesh.material as THREE.MeshBasicMaterial).color.setRGB(
    0.75 + tod.headlightIntensity * 0.75,
    0.42 + tod.headlightIntensity * 0.42,
    0.12 + tod.headlightIntensity * 0.14,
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
          uAsphaltMap: { value: asphaltTex.map },
          uAsphaltNormal: { value: asphaltTex.normalMap },
          uAsphaltRough: { value: asphaltTex.roughnessMap },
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
          uRiderPos: {
            value: Array.from({ length: MAX_RIDER_LIGHTS }, () => new THREE.Vector3(0, -9999, 0)),
          },
          uRiderFwd: {
            value: Array.from({ length: MAX_RIDER_LIGHTS }, () => new THREE.Vector3(0, 0, 1)),
          },
          uHeadlightBoost: { value: tod.headlightIntensity },
          uTaillightBoost: { value: tod.taillightIntensity },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  roadMat.uniforms.uAsphaltMap!.value = asphaltTex.map;
  roadMat.uniforms.uAsphaltNormal!.value = asphaltTex.normalMap;
  roadMat.uniforms.uAsphaltRough!.value = asphaltTex.roughnessMap;
  roadMat.uniforms.uSunDir!.value.set(...tod.sunDirection).normalize();
  roadMat.uniforms.uSunColor!.value.set(tod.sunLightColor);
  roadMat.uniforms.uSunIntensity!.value = tod.sunLightIntensity;
  roadMat.uniforms.uMoonDir!.value.set(...tod.moonDirection).normalize();
  roadMat.uniforms.uMoonIntensity!.value = tod.moonLightIntensity;
  roadMat.uniforms.uHemiSky!.value.set(tod.hemiSkyColor);
  roadMat.uniforms.uHemiGround!.value.set(tod.hemiGroundColor);
  roadMat.uniforms.uHemiIntensity!.value = tod.hemiIntensity;
  roadMat.uniforms.uFogColor!.value.set(tod.fogColor);
  roadMat.uniforms.uFogDensity!.value = tod.fogDensity;
  roadMat.uniforms.uHeadlightBoost!.value = tod.headlightIntensity;
  roadMat.uniforms.uTaillightBoost!.value = tod.taillightIntensity;

  const posArr = roadMat.uniforms.uRiderPos!.value as THREE.Vector3[];
  const fwdArr = roadMat.uniforms.uRiderFwd!.value as THREE.Vector3[];
  for (let i = 0; i < MAX_RIDER_LIGHTS; i++) {
    const r = riders[i];
    if (r && r.active) {
      posArr[i]!.set(r.worldX, r.worldY, r.worldZ);
      fwdArr[i]!.set(r.sample.tx, r.sample.ty, r.sample.tz).normalize();
    } else {
      posArr[i]!.set(0, -9999, 0);
      fwdArr[i]!.set(0, 0, 1);
    }
  }

  useEffect(() => {
    return () => {
      roadGeom.dispose();
      rightRailGeom.dispose();
      leftRailGeom.dispose();
      roadMat.dispose();
      railMat.dispose();
      postMesh.geometry.dispose();
      (postMesh.material as THREE.Material).dispose();
      reflectorMesh.geometry.dispose();
      (reflectorMesh.material as THREE.Material).dispose();
    };
  }, [roadGeom, rightRailGeom, leftRailGeom, roadMat, railMat, postMesh, reflectorMesh]);

  return (
    <group>
      <mesh geometry={roadGeom} material={roadMat} renderOrder={1} />
      <mesh geometry={rightRailGeom} material={railMat} />
      <mesh geometry={leftRailGeom} material={railMat} />
      <primitive object={postMesh} />
      <primitive object={reflectorMesh} />
    </group>
  );
}
