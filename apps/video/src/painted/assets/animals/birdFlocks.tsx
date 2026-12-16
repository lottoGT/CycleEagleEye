/**
 * 飛鳥群 3D 元件（手繪動畫風、無粗黑描邊）：
 * 1. PigeonFlock（鴿子群）：藍灰羽色配頸部微綠紫光澤、雙道深灰翼帶，4–7 隻成群平順滑翔與拍翅飛過天空。
 * 2. MynaFlock（八哥群）：炭黑羽色配鮮明白色翼斑與亮黃嘴、額冠與黃腳，2–5 隻可停於電線受驚起飛或空中成群飛過。
 */
import type * as THREE from 'three';
import type { AssetRenderProps } from '../types.js';
import {
  CuteEye,
  RoadsideUtilityWire,
  usePainterlyMaterials,
} from './animalPrimitives.js';
import {
  MYNA_WIRE_HEIGHT_M,
  mynaFlockPose,
  pigeonFlockPose,
  type BirdMemberPose,
} from './behaviors.js';

// ───────────────────────── 1. 鴿子群（Pigeon Flock） ─────────────────────────

function SinglePigeon({
  bird,
  mats,
}: {
  bird: BirdMemberPose;
  mats: {
    body0: THREE.Material;
    body1: THREE.Material;
    body2: THREE.Material;
    neckGreen: THREE.Material;
    neckPurple: THREE.Material;
    wingLight: THREE.Material;
    wingBar: THREE.Material;
    beak: THREE.Material;
    cere: THREE.Material;
    foot: THREE.Material;
  };
}) {
  const bodyMat = bird.tintIndex === 0 ? mats.body0 : bird.tintIndex === 1 ? mats.body1 : mats.body2;
  const [px, py, pz] = bird.position;

  return (
    <group
      position={[px, py, pz]}
      rotation={[bird.pitch, bird.yaw, bird.bankRoll]}
      scale={1.45 * bird.scale}
    >
      {/* 圓潤飽滿鴿身 */}
      <mesh scale={[0.82, 0.78, 1.48]} material={bodyMat}>
        <sphereGeometry args={[0.17, 12, 10]} />
      </mesh>
      {/* 頸部藍綠與微紫光澤領環 */}
      <mesh position={[0, 0.055, 0.16]} scale={[0.78, 0.78, 0.85]} material={mats.neckGreen}>
        <sphereGeometry args={[0.115, 10, 8]} />
      </mesh>
      <mesh position={[0, 0.02, 0.19]} scale={[0.72, 0.62, 0.72]} material={mats.neckPurple}>
        <sphereGeometry args={[0.105, 8, 6]} />
      </mesh>

      {/* 小巧圓頭與嘴喙 */}
      <group position={[0, 0.11, 0.24]}>
        <mesh scale={[0.92, 0.92, 1.0]} material={bodyMat}>
          <sphereGeometry args={[0.095, 10, 8]} />
        </mesh>
        {/* 鼻蠟與短喙 */}
        <mesh position={[0, 0.008, 0.095]} scale={[0.9, 0.7, 0.7]} material={mats.cere}>
          <sphereGeometry args={[0.028, 8, 6]} />
        </mesh>
        <mesh position={[0, -0.006, 0.135]} rotation={[Math.PI / 2, 0, 0]} material={mats.beak}>
          <coneGeometry args={[0.026, 0.08, 8]} />
        </mesh>
        <CuteEye position={[-0.068, 0.022, 0.042]} radius={0.02} />
        <CuteEye position={[0.068, 0.022, 0.042]} radius={0.02} />
      </group>

      {/* 雙翅（附雙道深灰翼帶，繞肩部上下拍動） */}
      {([-1, 1] as const).map((side) => (
        <group
          key={`pigeon-wing-${side}`}
          position={[side * 0.11, 0.04, 0.04]}
          rotation={[0, 0, side * bird.wingAngle]}
        >
          {/* 內翅 */}
          <mesh position={[side * 0.17, 0, -0.01]} scale={[1.45, 0.18, 0.92]} material={mats.wingLight}>
            <sphereGeometry args={[0.14, 10, 8]} />
          </mesh>
          {/* 外翅尖 */}
          <mesh
            position={[side * 0.36, 0.01, -0.05]}
            rotation={[0, -side * 0.18, 0]}
            scale={[1.25, 0.14, 0.62]}
            material={mats.wingBar}
          >
            <sphereGeometry args={[0.125, 10, 8]} />
          </mesh>
          {/* 兩道鴿子招牌深灰翼帶 */}
          <mesh position={[side * 0.19, 0.024, -0.04]} scale={[1.15, 0.08, 0.16]} material={mats.wingBar}>
            <boxGeometry args={[0.18, 0.12, 0.18]} />
          </mesh>
          <mesh position={[side * 0.17, 0.024, -0.095]} scale={[1.05, 0.08, 0.14]} material={mats.wingBar}>
            <boxGeometry args={[0.16, 0.12, 0.16]} />
          </mesh>
        </group>
      ))}

      {/* 扇形尾羽與深灰尾端 */}
      <group position={[0, -0.01, -0.24]} rotation={[0.08, 0, 0]}>
        <mesh position={[0, 0, -0.08]} scale={[0.92, 0.16, 1.25]} material={bodyMat}>
          <sphereGeometry args={[0.11, 10, 8]} />
        </mesh>
        <mesh position={[0, 0.004, -0.17]} scale={[0.96, 0.14, 0.55]} material={mats.wingBar}>
          <sphereGeometry args={[0.105, 8, 6]} />
        </mesh>
      </group>

      {/* 飛行時收起的粉橘小腳 */}
      <mesh position={[-0.04, -0.11, -0.1]} material={mats.foot}>
        <sphereGeometry args={[0.022, 6, 6]} />
      </mesh>
      <mesh position={[0.04, -0.11, -0.1]} material={mats.foot}>
        <sphereGeometry args={[0.022, 6, 6]} />
      </mesh>
    </group>
  );
}

export function PigeonFlock({ frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = pigeonFlockPose(frame, reactFrame, fps, seed);
  const mats = usePainterlyMaterials({
    body0: '#a2b4c8',
    body1: '#92a5bc',
    body2: '#b6c5d6',
    neckGreen: '#5fa08c',
    neckPurple: '#9a89ab',
    wingLight: '#c1cedb',
    wingBar: '#4c596b',
    beak: '#46505e',
    cere: '#f2eee6',
    foot: '#de837b',
  });

  return (
    <group>
      {pose.birds.map((bird) => (
        <SinglePigeon key={bird.id} bird={bird} mats={mats} />
      ))}
    </group>
  );
}

// ───────────────────────── 2. 八哥群（Myna Flock） ─────────────────────────

function SingleMyna({
  bird,
  mats,
}: {
  bird: BirdMemberPose;
  mats: {
    black0: THREE.Material;
    black1: THREE.Material;
    chest: THREE.Material;
    whitePatch: THREE.Material;
    beakYellow: THREE.Material;
    legYellow: THREE.Material;
  };
}) {
  const bodyMat = bird.tintIndex === 0 ? mats.black0 : mats.black1;
  const [px, py, pz] = bird.position;
  const perchPitchOffset = bird.perched ? -0.32 : 0;

  return (
    <group
      position={[px, py, pz]}
      rotation={[bird.pitch + perchPitchOffset, bird.yaw, bird.bankRoll]}
      scale={1.42 * bird.scale}
    >
      {/* 炭黑色圓潤軀幹 */}
      <mesh position={[0, bird.perched ? 0.14 : 0, 0]} scale={[0.78, 0.78, 1.38]} material={bodyMat}>
        <sphereGeometry args={[0.16, 12, 10]} />
      </mesh>
      <mesh position={[0, (bird.perched ? 0.14 : 0) - 0.03, 0.06]} scale={[0.68, 0.65, 1.05]} material={mats.chest}>
        <sphereGeometry args={[0.135, 10, 8]} />
      </mesh>

      {/* 頭部：炭黑羽冠 ＋ 鮮明黃嘴 */}
      <group position={[0, (bird.perched ? 0.14 : 0) + 0.1, 0.21]}>
        <mesh scale={[0.92, 0.92, 1.0]} material={bodyMat}>
          <sphereGeometry args={[0.095, 10, 8]} />
        </mesh>
        {/* 八哥招牌額頂小羽冠 */}
        <mesh position={[0, 0.095, 0.04]} rotation={[0.45, 0, 0]} material={bodyMat}>
          <coneGeometry args={[0.034, 0.075, 7]} />
        </mesh>
        {/* 招牌鮮黃色尖喙 */}
        <mesh position={[0, -0.005, 0.135]} rotation={[Math.PI / 2, 0, 0]} material={mats.beakYellow}>
          <coneGeometry args={[0.032, 0.115, 8]} />
        </mesh>
        {/* 眼周小黃點與眼睛 */}
        <mesh position={[-0.068, 0.024, 0.044]} scale={[0.65, 0.75, 0.65]} material={mats.beakYellow}>
          <sphereGeometry args={[0.024, 8, 6]} />
        </mesh>
        <mesh position={[0.068, 0.024, 0.044]} scale={[0.65, 0.75, 0.65]} material={mats.beakYellow}>
          <sphereGeometry args={[0.024, 8, 6]} />
        </mesh>
        <CuteEye position={[-0.072, 0.025, 0.048]} radius={0.018} />
        <CuteEye position={[0.072, 0.025, 0.048]} radius={0.018} />
      </group>

      {/* 雙翅（炭黑底配超鮮明白色翼斑，展翅飛行時一眼可辨） */}
      {([-1, 1] as const).map((side) => {
        const wingPosY = (bird.perched ? 0.14 : 0) + 0.035;
        if (bird.perched) {
          return (
            <group key={`myna-wing-p-${side}`} position={[side * 0.11, wingPosY - 0.02, -0.02]}>
              <mesh scale={[0.35, 0.72, 1.32]} material={bodyMat}>
                <sphereGeometry args={[0.11, 10, 8]} />
              </mesh>
              {/* 收翅時仍可見白色翼斑邊緣 */}
              <mesh position={[side * 0.032, -0.015, -0.04]} scale={[0.22, 0.36, 0.68]} material={mats.whitePatch}>
                <sphereGeometry args={[0.085, 8, 6]} />
              </mesh>
            </group>
          );
        }

        return (
          <group
            key={`myna-wing-f-${side}`}
            position={[side * 0.1, wingPosY, 0.03]}
            rotation={[0, 0, side * bird.wingAngle]}
          >
            {/* 內側炭黑翅 */}
            <mesh position={[side * 0.16, 0, -0.01]} scale={[1.38, 0.18, 0.9]} material={bodyMat}>
              <sphereGeometry args={[0.135, 10, 8]} />
            </mesh>
            {/* 外側招牌大塊白色翼斑（上下兩面都清晰可見） */}
            <mesh position={[side * 0.27, 0.008, 0.01]} scale={[0.92, 0.22, 0.66]} material={mats.whitePatch}>
              <sphereGeometry args={[0.108, 10, 8]} />
            </mesh>
            {/* 炭黑翅尖 */}
            <mesh
              position={[side * 0.39, 0.006, -0.04]}
              rotation={[0, -side * 0.2, 0]}
              scale={[1.05, 0.14, 0.56]}
              material={bodyMat}
            >
              <sphereGeometry args={[0.115, 8, 6]} />
            </mesh>
          </group>
        );
      })}

      {/* 炭黑尾羽＋尾端白點 */}
      <group position={[0, (bird.perched ? 0.14 : 0) - 0.01, -0.22]} rotation={[bird.perched ? -0.28 : 0.06, 0, 0]}>
        <mesh position={[0, 0, -0.09]} scale={[0.78, 0.16, 1.32]} material={bodyMat}>
          <sphereGeometry args={[0.1, 10, 8]} />
        </mesh>
        <mesh position={[0, 0.003, -0.19]} scale={[0.72, 0.14, 0.38]} material={mats.whitePatch}>
          <sphereGeometry args={[0.085, 8, 6]} />
        </mesh>
      </group>

      {/* 鮮黃色雙腳（停電線時垂下抓緊電線，飛行時收起） */}
      {([-1, 1] as const).map((side) => (
        <mesh
          key={`myna-leg-${side}`}
          position={[
            side * 0.045,
            bird.perched ? 0.02 : -0.1,
            bird.perched ? 0.0 : -0.08,
          ]}
          rotation={[bird.perched ? 0.3 : 1.2, 0, 0]}
          material={mats.legYellow}
        >
          <cylinderGeometry args={[0.014, 0.016, bird.perched ? 0.11 : 0.06, 6]} />
        </mesh>
      ))}
    </group>
  );
}

export function MynaFlock({ frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = mynaFlockPose(frame, reactFrame, fps, seed);
  const mats = usePainterlyMaterials({
    black0: '#3a4250',
    black1: '#444c5c',
    chest: '#4c5566',
    whitePatch: '#faf9f3',
    beakYellow: '#f7c12d',
    legYellow: '#efb72c',
  });

  return (
    <group>
      {pose.mode === 'wire' && (
        <RoadsideUtilityWire x={-0.35} height={MYNA_WIRE_HEIGHT_M} halfSpanZ={2.6} />
      )}
      {pose.birds.map((bird) => (
        <SingleMyna key={bird.id} bird={bird} mats={mats} />
      ))}
    </group>
  );
}
