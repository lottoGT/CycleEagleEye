/**
 * 台灣味車流 8 種違規情境一覽圖元件（composition id: `painted-violations-sheet`）：
 * 每格近距離呈現 1 種違規／台灣街頭車流情境（含車燈作用、貨物／載狗道具、漫畫字泡與情境標題），
 * 由腳本拼成 4×2 總覽圖 `violations-sheet.png`。
 */
import { ThreeCanvas } from '@remotion/three';
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { FONT_SANS } from './constants.js';
import { getLowpolyWeatherLighting, LOWPOLY_SUN_DIRECTION } from './lowpolyLighting.js';
import {
  createTrafficBundles,
  createTrafficPropGeos,
  VehicleNode,
} from './PaintedTraffic.js';
import {
  ALL_VIOLATION_SCENARIOS,
  evaluateShowcaseScenario,
  SCENARIO_META,
} from './trafficVignettes.js';

export const COMPOSITION_PAINTED_VIOLATIONS_SHEET = 'painted-violations-sheet';
export const VIOLATIONS_SHEET_TOTAL_FRAMES = ALL_VIOLATION_SCENARIOS.length;

function ShowcaseCamera({ pos, target }: { pos: [number, number, number]; target: [number, number, number] }) {
  const { camera } = useThree();
  useLayoutEffect(() => {
    camera.position.set(pos[0], pos[1], pos[2]);
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateMatrixWorld();
  }, [camera, pos, target]);
  return null;
}

function ViolationScene({ scenarioIdx }: { scenarioIdx: number }) {
  const scenario = ALL_VIOLATION_SCENARIOS[scenarioIdx]!;
  const bundles = useMemo(() => createTrafficBundles(), []);
  const propGeos = useMemo(() => createTrafficPropGeos(), []);
  const mats = useMemo(
    () => ({
      base: new THREE.MeshLambertMaterial({ vertexColors: true }),
      hazard: new THREE.MeshBasicMaterial({ color: '#ffb703' }),
      brake: new THREE.MeshBasicMaterial({ color: '#ff2b2b' }),
      redCurb: new THREE.MeshLambertMaterial({ color: '#d93829' }),
      stopLine: new THREE.MeshLambertMaterial({ color: '#f7f8fa' }),
    }),
    [],
  );

  useEffect(
    () => () => {
      for (const b of Object.values(bundles)) {
        b.bodyBase.dispose();
        b.bodyPaint.dispose();
        b.wheel.dispose();
      }
      propGeos.overloadedBoxes.dispose();
      propGeos.dogAndCargo.dispose();
      propGeos.dogLookingBack.dispose();
      Object.values(mats).forEach((m) => m.dispose());
    },
    [bundles, propGeos, mats],
  );

  // 針對每個情境挑最具戲劇張力的定格秒數
  const sampleSec =
    scenario === 'scooter_lane_split'
      ? 1.05
      : scenario === 'taxi_sudden_stop'
        ? 0.95
        : scenario === 'double_park_swerve'
          ? 1.25
          : scenario === 'bus_pullout'
            ? 0.85
            : 1.0;

  const { vehicles } = useMemo(() => evaluateShowcaseScenario(scenario, sampleSec), [scenario, sampleSec]);

  // 計算相機視角（計程車急停與併排繞過從後斜角看燈號；公車切出從機車側看閃避；載狗機車從前側 3/4 看狗與貨物）
  const camPos: [number, number, number] =
    scenario === 'scooter_cargo_dog'
      ? [3.4, 2.3, 4.2]
      : scenario === 'overloaded_truck'
        ? [5.0, 3.4, 4.4]
        : scenario === 'bus_pullout'
          ? [-8.2, 5.2, -9.2]
          : scenario === 'taxi_sudden_stop' || scenario === 'double_park_swerve'
            ? [8.0, 5.4, -9.8]
            : [8.4, 5.6, 8.6];
  const camTarget: [number, number, number] =
    scenario === 'scooter_cargo_dog'
      ? [0.0, 1.15, 0.8]
      : scenario === 'overloaded_truck'
        ? [0, 1.35, 0.2]
        : scenario === 'bus_pullout'
          ? [-0.5, 1.3, 1.0]
          : [0.2, 1.1, 0.6];

  const lighting = getLowpolyWeatherLighting('sunny');
  const sunPos: [number, number, number] = [
    LOWPOLY_SUN_DIRECTION[0] * 100,
    LOWPOLY_SUN_DIRECTION[1] * 100,
    LOWPOLY_SUN_DIRECTION[2] * 100,
  ];

  return (
    <>
      <ShowcaseCamera pos={camPos} target={camTarget} />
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
        shadow-camera-left={-18}
        shadow-camera-right={18}
        shadow-camera-top={18}
        shadow-camera-bottom={-18}
        shadow-camera-near={10}
        shadow-camera-far={240}
      />
      {/* 淺色人行道鋪面＋雙線柏油路＋白色虛線 */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.04, 0]} receiveShadow>
        <planeGeometry args={[50, 50]} />
        <meshLambertMaterial color="#ddd6c9" />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-0.2, 0.0, 0]} receiveShadow>
        <planeGeometry args={[8.4, 50]} />
        <meshLambertMaterial color="#6d757e" />
      </mesh>
      {[-12, -6, 0, 6, 12].map((z) => (
        <mesh key={z} rotation={[-Math.PI / 2, 0, 0]} position={[-0.2, 0.02, z]}>
          <planeGeometry args={[0.18, 2.8]} />
          <meshLambertMaterial color="#f5f6f8" />
        </mesh>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[3.8, 0.02, 0]}>
        <planeGeometry args={[0.16, 50]} />
        <meshLambertMaterial color="#f5f6f8" />
      </mesh>

      {vehicles.map((v) => (
        <VehicleNode
          key={v.id}
          vehicle={v}
          bundle={bundles[v.kind]}
          propGeos={propGeos}
          baseMat={mats.base}
          hazardMat={mats.hazard}
          brakeMat={mats.brake}
          redCurbMat={mats.redCurb}
          stopLineMat={mats.stopLine}
        />
      ))}
    </>
  );
}

export function LowpolyViolationsSheet() {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const idx = Math.max(0, Math.min(ALL_VIOLATION_SCENARIOS.length - 1, frame));
  const scenario = ALL_VIOLATION_SCENARIOS[idx]!;
  const meta = SCENARIO_META[scenario];
  const lighting = getLowpolyWeatherLighting('sunny');

  return (
    <AbsoluteFill style={{ background: `linear-gradient(180deg, ${lighting.skyMid} 0%, ${lighting.skyHorizon} 100%)` }}>
      <ThreeCanvas
        width={width}
        height={height}
        dpr={1}
        shadows
        camera={{ fov: 44, near: 0.2, far: 400 }}
        gl={{
          antialias: true,
          toneMapping: THREE.NoToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
        }}
      >
        <ViolationScene scenarioIdx={idx} />
      </ThreeCanvas>
      {/* 漫畫字泡展示 */}
      <div
        style={{
          position: 'absolute',
          right: 22,
          top: 22,
          background: '#fffdf2',
          border: '3px solid #263646',
          borderRadius: 16,
          padding: '6px 14px',
          fontFamily: FONT_SANS,
          fontSize: 22,
          fontWeight: 800,
          color: '#1e2c3a',
          boxShadow: '0 4px 10px rgba(24,38,54,0.2)',
        }}
      >
        {meta.bubble}
      </div>
      {/* 情境名稱條 */}
      <div
        style={{
          position: 'absolute',
          left: 14,
          right: 14,
          bottom: 14,
          padding: '8px 14px',
          borderRadius: 12,
          background: 'rgba(24, 38, 54, 0.82)',
          color: '#fffef8',
          fontFamily: FONT_SANS,
          fontSize: 20,
          fontWeight: 700,
        }}
      >
        {meta.titleZh}
      </div>
    </AbsoluteFill>
  );
}
