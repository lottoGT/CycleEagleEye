/**
 * 全素材低多邊形新畫風總覽圖元件（composition id: `painted-asset-sheet`）：
 * 每格展示 1 個升級後的素材（9 一般建築 + 4 經典地標 + 7 野生／路旁動物 + 4 海岸／山區特色 = 24 格），
 * 使用與正式場景相同的低多邊形打光與真實投射陰影，再由腳本拼成 `asset-sheet.png`。
 */
import { ThreeCanvas } from '@remotion/three';
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { AbsoluteFill, getInputProps, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { BUILDING_ASSETS } from './assets/buildings/index.js';
import { ANIMAL_ASSETS } from './assets/animals/index.js';
import {
  createAeratorBodyGeometry,
  createAeratorWheelGeometry,
  createAquaculturePondGeometry,
  createSaltPileGeometry,
  createWindTurbineRotorGeometry,
  createWindTurbineTowerGeometry,
} from './coastalFeatures.js';
import { createBetelPalmGeometry, createTeaRowGeometry } from './mountainFeatures.js';
import { getLowpolyWeatherLighting, LOWPOLY_SUN_DIRECTION } from './lowpolyLighting.js';
import { FONT_SANS } from './constants.js';

export const COMPOSITION_PAINTED_ASSET_SHEET = 'painted-asset-sheet';

interface SheetEntry {
  id: string;
  label: string;
  category: string;
  camDist: number;
  camY: number;
  targetY: number;
  scale?: number;
}

const EXTRA_ENTRIES: SheetEntry[] = [
  { id: 'coastal-wind-turbine', label: '海岸風力發電機', category: '海岸', camDist: 75, camY: 36, targetY: 28 },
  { id: 'coastal-aerator', label: '魚塭與打氣水車', category: '海岸', camDist: 16, camY: 9, targetY: 1.5 },
  { id: 'coastal-salt-pile', label: '七股鹽山', category: '海岸', camDist: 52, camY: 24, targetY: 9 },
  { id: 'mountain-tea-betel', label: '山坡茶園與檳榔樹', category: '山區', camDist: 20, camY: 11, targetY: 4 },
];

export const ASSET_SHEET_ENTRIES: SheetEntry[] = [
  ...BUILDING_ASSETS.map((a) => {
    const span = Math.max(a.footprintM.width, a.footprintM.depth, a.heightM);
    return {
      id: a.id,
      label: a.nameZh,
      category: a.kind === 'landmark' ? '地標' : '建築',
      camDist: Math.max(10, span * 1.65),
      camY: Math.max(5.5, a.heightM * 0.85 + 3.0),
      targetY: a.heightM * 0.44,
    };
  }),
  ...ANIMAL_ASSETS.map((a) => {
    const isFlock = a.id.endsWith('-flock');
    return {
      id: a.id,
      label: a.nameZh,
      category: '動物',
      camDist: isFlock ? 14 : a.id === 'stray-dog' ? 6.4 : 5.4,
      camY: isFlock ? 7.5 : 2.7,
      targetY: isFlock ? 3.2 : 0.85,
      scale: isFlock ? 1.0 : 1.55,
    };
  }),
  ...EXTRA_ENTRIES,
];

export const ASSET_SHEET_TOTAL_FRAMES = ASSET_SHEET_ENTRIES.length;

function TurntableCamera({ dist, y, targetY }: { dist: number; y: number; targetY: number }) {
  const { camera } = useThree();
  useLayoutEffect(() => {
    const angle = getInputProps().landmarkStudy ? (getInputProps().medium ? -0.52 : 0.16) : 0.743;
    camera.position.set(dist * Math.sin(angle), y, dist * Math.cos(angle));
    camera.lookAt(0, targetY, 0);
    camera.updateMatrixWorld();
  }, [camera, dist, y, targetY]);
  return null;
}

function ExtraFeatureModel({ id }: { id: string }) {
  const mat = useMemo(
    () => new THREE.MeshLambertMaterial({ vertexColors: true, color: '#ffffff', flatShading: true }),
    [],
  );
  const teaMat = useMemo(
    () => new THREE.MeshLambertMaterial({ color: '#5fa841', flatShading: true }),
    [],
  );
  const geos = useMemo(() => {
    if (id === 'coastal-wind-turbine') {
      return { tower: createWindTurbineTowerGeometry(), rotor: createWindTurbineRotorGeometry() };
    }
    if (id === 'coastal-aerator') {
      return {
        pond: createAquaculturePondGeometry(),
        body: createAeratorBodyGeometry(),
        wheel: createAeratorWheelGeometry(),
      };
    }
    if (id === 'coastal-salt-pile') {
      return { salt: createSaltPileGeometry() };
    }
    if (id === 'mountain-tea-betel') {
      const tea = createTeaRowGeometry();
      return { soil: tea.soilGeo, bush: tea.bushGeo, palm: createBetelPalmGeometry() };
    }
    return {};
  }, [id]);

  useEffect(
    () => () => {
      mat.dispose();
      teaMat.dispose();
      for (const g of Object.values(geos)) g?.dispose();
    },
    [mat, teaMat, geos],
  );

  if (id === 'coastal-wind-turbine' && geos.tower && geos.rotor) {
    return (
      <group scale={0.7}>
        <mesh geometry={geos.tower} material={mat} castShadow receiveShadow />
        <mesh geometry={geos.rotor} material={mat} position={[0, 60, 1.5]} rotation={[0, 0, 0.35]} castShadow />
      </group>
    );
  }
  if (id === 'coastal-aerator' && geos.pond && geos.body && geos.wheel) {
    return (
      <group>
        <mesh geometry={geos.pond} material={mat} scale={[12, 1, 9]} position={[0, 0.05, 0]} receiveShadow />
        <mesh geometry={geos.body} material={mat} scale={2.1} position={[0, 0.2, 0]} castShadow receiveShadow />
        <mesh geometry={geos.wheel} material={mat} scale={2.1} position={[0, 0.55, 0]} castShadow />
      </group>
    );
  }
  if (id === 'coastal-salt-pile' && geos.salt) {
    return <mesh geometry={geos.salt} material={mat} castShadow receiveShadow />;
  }
  if (id === 'mountain-tea-betel' && geos.soil && geos.bush && geos.palm) {
    return (
      <group>
        {[-3.2, 0, 3.2].map((x) => (
          <group key={x} position={[x, 0, 0]}>
            <mesh geometry={geos.soil} material={mat} receiveShadow />
            <mesh geometry={geos.bush} material={teaMat} castShadow receiveShadow />
          </group>
        ))}
        <mesh geometry={geos.palm} material={mat} position={[5.0, 0, -2.0]} scale={1.15} castShadow receiveShadow />
        <mesh geometry={geos.palm} material={mat} position={[-4.8, 0, -2.5]} scale={1.0} castShadow receiveShadow />
      </group>
    );
  }
  return null;
}

function ShadowEnablingWrapper({ children }: { children: React.ReactNode }) {
  return (
    <group
      ref={(g) => {
        if (!g) return;
        g.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            const m = Array.isArray(obj.material) ? obj.material[0] : obj.material;
            const solid = m ? m.depthWrite !== false && !m.transparent : true;
            obj.castShadow = solid;
            obj.receiveShadow = solid;
          }
        });
      }}
    >
      {children}
    </group>
  );
}

export function LowpolyAssetSheet() {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const idx = Math.max(0, Math.min(ASSET_SHEET_ENTRIES.length - 1, frame));
  const { landmarkStudy, medium, variant } = getInputProps();
  const base = ASSET_SHEET_ENTRIES[idx]!;
  const entry = landmarkStudy ? {
    ...base, camDist: (base.id === 'wuling-monument' ? 12.8 : base.id === 'betel-nut-stand' ? 10.4 : 10.5) * (medium ? 1.48 : 1),
    camY: medium ? 4.8 : 2.6, targetY: base.id === 'betel-nut-stand' ? 2.38 : 2.08,
  } : base;
  const lighting = getLowpolyWeatherLighting('sunny');
  const asset = useMemo(
    () => [...BUILDING_ASSETS, ...ANIMAL_ASSETS].find((a) => a.id === entry.id) ?? null,
    [entry.id],
  );
  const AssetComp = asset?.Component ?? null;
  const shadowExtent = Math.max(12, entry.camDist * 0.9);
  const sunPos: [number, number, number] = [
    LOWPOLY_SUN_DIRECTION[0] * 120,
    LOWPOLY_SUN_DIRECTION[1] * 120,
    LOWPOLY_SUN_DIRECTION[2] * 120,
  ];

  return (
    <AbsoluteFill style={{ background: `linear-gradient(180deg, ${lighting.skyMid} 0%, ${lighting.skyHorizon} 100%)` }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        shadows
        camera={{ fov: 42, near: 0.2, far: 1200 }}
        gl={{
          antialias: true,
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <TurntableCamera dist={entry.camDist} y={entry.camY} targetY={entry.targetY} />
        <hemisphereLight args={[lighting.hemiSkyColor, lighting.hemiGroundColor, lighting.hemiIntensity]} />
        <ambientLight color={lighting.ambientColor} intensity={lighting.ambientIntensity} />
        <directionalLight
          position={sunPos}
          color={lighting.sunColor}
          intensity={lighting.sunIntensity}
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-bias={-0.0005}
          shadow-normalBias={0.04}
          shadow-camera-left={-shadowExtent}
          shadow-camera-right={shadowExtent}
          shadow-camera-top={shadowExtent}
          shadow-camera-bottom={-shadowExtent}
          shadow-camera-near={10}
          shadow-camera-far={300}
        />
        {/* 乾淨暖米地台承接真實投射陰影 */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
          <circleGeometry args={[Math.max(10, entry.camDist * 0.72), 36]} />
          <meshLambertMaterial color={entry.category === '動物' ? '#8dc46c' : '#e4ded2'} />
        </mesh>
        <ShadowEnablingWrapper>
          <group scale={entry.scale ?? 1}>
            {AssetComp ? (
              <AssetComp
                frame={24}
                fps={fps}
                seed={typeof variant === 'number' ? variant : entry.id === 'red-bellied-squirrel' ? 1 : 17}
                reactFrame={entry.id === 'red-bellied-squirrel' ? undefined : 12}
              />
            ) : (
              <ExtraFeatureModel id={entry.id} />
            )}
          </group>
        </ShadowEnablingWrapper>
      </ThreeCanvas>
      <div
        style={{
          position: 'absolute',
          left: 14,
          right: 14,
          bottom: 14,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          borderRadius: 12,
          background: 'rgba(24, 38, 54, 0.78)',
          color: '#fffef8',
          fontFamily: FONT_SANS,
          fontSize: 22,
          fontWeight: 700,
        }}
      >
        <span>{entry.label}</span>
        <span style={{ fontSize: 16, opacity: 0.85, color: '#fde68a' }}>{entry.category}</span>
      </div>
    </AbsoluteFill>
  );
}
