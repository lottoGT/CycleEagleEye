/**
 * 遠方岬角白色燈塔與旋轉掃動體積光束（realistic3d）：
 * - 程式產生經典海岸白色圓錐塔身、暗紅色瞭望陽台與圓頂、HDR 發光燈室核心（觸發 Bloom）；
 * - 雙向柔和體積光錐隨 `timeSec = frame / fps` 均勻旋轉掃過海面與暮夜薄霧；
 * - 搭配岬角礁岩基座（延伸至海面以下，不浮空）與遠方零星暖色海岸微光。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { REALISTIC_LIGHTHOUSE_POS, REALISTIC_SEA_LEVEL_Y } from './constants.js';
import type { TimeOfDayState } from './timeOfDay.js';

const BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BEAM_FRAG = /* glsl */ `
  uniform vec3 uBeamColor;
  uniform float uOpacity;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    // 沿圓錐軸向由燈室往遠方自然衰減（vUv.y: 1 = 頂端燈室, 0 = 遠端擴散口）
    float distFade = pow(clamp(vUv.y, 0.0, 1.0), 1.65) * smoothstep(0.0, 0.14, vUv.y);
    // 邊緣柔和（視線越掠射越透明，消除硬邊錐體感）
    vec3 V = normalize(-vViewPos);
    float edgeSoft = pow(abs(dot(normalize(vNormalView), V)), 1.55);

    float alpha = distFade * edgeSoft * uOpacity;
    if (alpha < 0.002) discard;

    // HDR 暖光色，靠近燈室處略觸發 Bloom
    vec3 col = uBeamColor * (1.15 + 1.1 * pow(vUv.y, 3.0));
    gl_FragColor = vec4(col, alpha);
  }
`;

const BEACON_HALO_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BEACON_HALO_FRAG = /* glsl */ `
  uniform float uIntensity;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float core = exp(-r * r * 18.0) * 3.8;
    float halo = exp(-r * r * 3.6) * 0.95;
    vec3 col = vec3(1.0, 0.90, 0.66) * (core + halo) * uIntensity;
    float alpha = clamp((core * 0.6 + halo) * uIntensity, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

interface LighthouseProps {
  tod: TimeOfDayState;
  timeSec: number;
  cameraPosition: [number, number, number];
}

/** 遠岸零星海岸聚落微光（增添海灣夜色尺度感） */
const DISTANT_HARBOR_LIGHTS: ReadonlyArray<[number, number, number]> = [
  [-1580, REALISTIC_SEA_LEVEL_Y + 9, 760],
  [-1540, REALISTIC_SEA_LEVEL_Y + 12, 810],
  [-1490, REALISTIC_SEA_LEVEL_Y + 8, 845],
  [-1760, REALISTIC_SEA_LEVEL_Y + 14, 520],
  [-1840, REALISTIC_SEA_LEVEL_Y + 11, 470],
  [-2180, REALISTIC_SEA_LEVEL_Y + 18, 920],
  [-2260, REALISTIC_SEA_LEVEL_Y + 15, 980],
  [-1340, REALISTIC_SEA_LEVEL_Y + 14, 1180],
  [-1280, REALISTIC_SEA_LEVEL_Y + 10, 1240],
];

export function Lighthouse({ tod, timeSec, cameraPosition }: LighthouseProps) {
  const [lx, ly, lz] = REALISTIC_LIGHTHOUSE_POS;
  // 確保岬角礁岩基座深入海面下，穩穩托住燈塔
  const capeBaseHeight = Math.max(24, ly - REALISTIC_SEA_LEVEL_Y + 28);
  const towerHeight = 44;
  const lanternY = towerHeight + 4.2;

  // 雙向旋轉掃動光束幾何（修長優雅的燈塔探照光束，不吞沒下方白色塔身）
  const beamGeom = useMemo(() => {
    const len = 760;
    const g = new THREE.ConeGeometry(58, len, 28, 1, true);
    // 預設 ConeGeometry 頂點在 +len/2、底面在 -len/2；將頂點移至原點並轉向 +Z
    g.translate(0, -len / 2, 0);
    g.rotateX(-Math.PI / 2);
    return g;
  }, []);

  const beamMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uBeamColor: { value: new THREE.Color('#ffe5a8') },
          uOpacity: { value: tod.lighthouseBeamOpacity * 0.26 },
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  beamMat.uniforms.uOpacity!.value = tod.lighthouseBeamOpacity * 0.28;

  // 燈塔亮核朝向鏡頭的光暈面板（讓 1.7 km 遠處燈塔永遠有一顆清晰暖亮星點）
  const haloMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: BEACON_HALO_VERT,
        fragmentShader: BEACON_HALO_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uIntensity: { value: 1.0 },
        },
      }),
    [],
  );

  // 燈束平穩旋轉（10 秒內掃過約 1.15 圈，確保在 8–10 秒尾段正好掃過鏡頭與海面！）
  const beamYaw = 0.55 + timeSec * 0.72;
  // 當光束略朝向鏡頭時，燈核閃亮略為增強，模擬真實燈塔明滅節奏
  const toCamX = cameraPosition[0] - lx;
  const toCamZ = cameraPosition[2] - lz;
  const toCamLen = Math.hypot(toCamX, toCamZ) || 1;
  const beamDirX = Math.sin(beamYaw);
  const beamDirZ = Math.cos(beamYaw);
  const camAlign = Math.abs((toCamX / toCamLen) * beamDirX + (toCamZ / toCamLen) * beamDirZ);
  const flashBoost = 0.55 + Math.pow(camAlign, 4) * 0.72;
  haloMat.uniforms.uIntensity!.value = tod.lighthouseBeamOpacity * flashBoost * 0.62;

  const haloQuat = useMemo(() => new THREE.Quaternion(), []);
  useMemo(() => {
    const m = new THREE.Matrix4().lookAt(
      new THREE.Vector3(cameraPosition[0], cameraPosition[1], cameraPosition[2]),
      new THREE.Vector3(lx, ly + lanternY, lz),
      new THREE.Vector3(0, 1, 0),
    );
    haloQuat.setFromRotationMatrix(m);
  }, [cameraPosition[0], cameraPosition[1], cameraPosition[2], lx, ly, lanternY, lz, haloQuat]);

  const mats = useMemo(
    () => ({
      capeRock: new THREE.MeshStandardMaterial({
        color: '#2b2d30',
        roughness: 0.94,
        metalness: 0.04,
      }),
      towerWhite: new THREE.MeshStandardMaterial({
        color: '#ebeae4',
        roughness: 0.72,
        metalness: 0.05,
      }),
      trimRed: new THREE.MeshStandardMaterial({
        color: '#8e2824',
        roughness: 0.58,
        metalness: 0.12,
      }),
      darkIron: new THREE.MeshStandardMaterial({
        color: '#1f262e',
        roughness: 0.45,
        metalness: 0.65,
      }),
      beaconCore: new THREE.MeshBasicMaterial({
        color: new THREE.Color(6.2, 5.2, 3.1),
        toneMapped: false,
      }),
      harborDot: new THREE.MeshBasicMaterial({
        color: new THREE.Color(3.6, 2.3, 1.0),
        toneMapped: false,
      }),
    }),
    [],
  );

  // 海岸微光隨黃昏轉夜漸漸點亮
  const harborGlow = Math.max(0.15, tod.progress * 1.1);
  mats.harborDot.color.setRGB(3.6 * harborGlow, 2.3 * harborGlow, 1.0 * harborGlow);

  useEffect(() => {
    return () => {
      beamGeom.dispose();
      beamMat.dispose();
      haloMat.dispose();
      Object.values(mats).forEach((m) => m.dispose());
    };
  }, [beamGeom, beamMat, haloMat, mats]);

  return (
    <group>
      <group position={[lx, ly, lz]}>
        {/* 岬角礁岩基座（延伸至海面下方，讓燈塔穩座於海岸突岬） */}
        <mesh position={[0, -capeBaseHeight * 0.48, 0]} scale={[1.35, 1.0, 0.95]} material={mats.capeRock}>
          <cylinderGeometry args={[48, 170, capeBaseHeight, 14]} />
        </mesh>
        <mesh position={[65, -capeBaseHeight * 0.58, -32]} scale={[1.2, 0.85, 1.1]} material={mats.capeRock}>
          <dodecahedronGeometry args={[62, 1]} />
        </mesh>

        {/* 燈塔基座平台 */}
        <mesh position={[0, 2.5, 0]} material={mats.darkIron}>
          <cylinderGeometry args={[9.2, 11.2, 5, 16]} />
        </mesh>

        {/* 經典白色圓錐燈塔主塔身 */}
        <mesh position={[0, towerHeight * 0.5 + 3, 0]} material={mats.towerWhite}>
          <cylinderGeometry args={[5.2, 8.6, towerHeight, 18]} />
        </mesh>

        {/* 紅色中段識別帶（在黃昏海景中增加輪廓辨識度） */}
        <mesh position={[0, towerHeight * 0.62, 0]} material={mats.trimRed}>
          <cylinderGeometry args={[6.35, 6.75, 5.5, 18]} />
        </mesh>

        {/* 瞭望陽台與欄杆 */}
        <mesh position={[0, towerHeight + 2.6, 0]} material={mats.trimRed}>
          <cylinderGeometry args={[7.4, 6.2, 2.2, 18]} />
        </mesh>

        {/* 玻璃燈室（高亮度暖白發光核，配合 Bloom 閃耀） */}
        <mesh position={[0, lanternY + 2.0, 0]} material={mats.beaconCore}>
          <cylinderGeometry args={[4.4, 4.4, 5.4, 16]} />
        </mesh>

        {/* 圓錐塔頂與避雷針 */}
        <mesh position={[0, lanternY + 6.8, 0]} material={mats.trimRed}>
          <coneGeometry args={[5.2, 5.2, 16]} />
        </mesh>
        <mesh position={[0, lanternY + 11.0, 0]} material={mats.darkIron}>
          <cylinderGeometry args={[0.25, 0.45, 4.5, 8]} />
        </mesh>

        {/* 雙向旋轉掃動光束 */}
        <group position={[0, lanternY + 2.0, 0]} rotation={[0, beamYaw, 0]}>
          <mesh geometry={beamGeom} material={beamMat} rotation={[0.04, 0, 0]} renderOrder={5} />
          <mesh
            geometry={beamGeom}
            material={beamMat}
            rotation={[0.04, Math.PI, 0]}
            renderOrder={5}
          />
        </group>

        {/* 遠距燈核光暈（精緻克制尺寸，清楚保留白色塔身與紅色塔頂輪廓） */}
        <mesh
          position={[0, lanternY + 2.0, 0]}
          quaternion={haloQuat}
          material={haloMat}
          renderOrder={6}
        >
          <planeGeometry args={[52, 52]} />
        </mesh>
      </group>

      {/* 遠方海岸零星暖色微光 */}
      {DISTANT_HARBOR_LIGHTS.map((p, idx) => (
        <mesh key={idx} position={p} material={mats.harborDot}>
          <sphereGeometry args={[1.6, 8, 8]} />
        </mesh>
      ))}
    </group>
  );
}
