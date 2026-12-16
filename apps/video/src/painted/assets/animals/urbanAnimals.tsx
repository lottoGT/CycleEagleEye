/**
 * 市區小動物 3D 元件（手繪動畫風、無粗黑描邊）：
 * 1. StrayCat（野貓）：支援橘貓／賓士／三花毛色，閒置時趴臥或理毛；受驚時跳起弓背豎尾，朝路外逃跑至上限後躲藏消失。
 * 2. StrayDog（野狗）：支援小黃／小黑／小花毛色，閒置時搖尾張望；反應時嘴巴開合吠叫＋無文字手繪聲波弧線，
 *    依 seed 約三分之一會沿 +Z 追車 15–28 m 後停下走回原位。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { AssetRenderProps } from '../types.js';
import {
  CuteEye,
  GroundShadow,
  RoundedLimb,
  usePainterlyMaterials,
} from './animalPrimitives.js';
import {
  catPose,
  dogPose,
  type CatCoatVariant,
  type DogCoatVariant,
} from './behaviors.js';

// ───────────────────────── 1. 野貓（Stray Cat） ─────────────────────────

const CAT_PALETTES: Record<
  CatCoatVariant,
  { primary: string; secondary: string; belly: string; earInner: string; nose: string; eye: string }
> = {
  tabby: {
    primary: '#ea9c49',
    secondary: '#c87028',
    belly: '#faf3e4',
    earInner: '#ee9fa9',
    nose: '#e37e8c',
    eye: '#355430',
  },
  tuxedo: {
    primary: '#4e5566',
    secondary: '#3a404f',
    belly: '#f5f2ea',
    earInner: '#e79aa6',
    nose: '#df8594',
    eye: '#4d4126',
  },
  calico: {
    primary: '#f4eee2',
    secondary: '#de863a',
    belly: '#3e424c',
    earInner: '#eb9ba5',
    nose: '#df7e8c',
    eye: '#355436',
  },
};

export function StrayCat({ frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = catPose(frame, reactFrame, fps, seed);
  const colors = CAT_PALETTES[pose.coat];
  const mats = usePainterlyMaterials({
    primary: colors.primary,
    secondary: colors.secondary,
    belly: colors.belly,
    earInner: colors.earInner,
    nose: colors.nose,
    whisker: '#f7f4ec',
  });

  if (!pose.visible || pose.visibilityScale <= 0.02) {
    return null;
  }

  const [px, py, pz] = pose.position;
  const loafDrop = pose.loafAmount * 0.16;
  const sitUpright = pose.phase === 'idle-groom' ? 1 : 0;
  const baseBodyY = 0.37 - loafDrop + sitUpright * 0.05;
  const archLift = pose.backArch * 0.22;
  const tailPuff = 1 + pose.backArch * 0.34;
  const catScale = 1.24 * pose.visibilityScale;

  return (
    <group>
      <GroundShadow
        radiusX={0.38 * pose.visibilityScale}
        radiusZ={0.56 * pose.visibilityScale}
        heightAboveGround={py}
        position={[px, 0.015, pz]}
        opacityScale={pose.visibilityScale}
      />

      <group position={[px, py, pz]} rotation={[0, pose.yaw, 0]} scale={catScale}>
        <group position={[0, baseBodyY, 0]} rotation={[-sitUpright * 0.32, 0, 0]}>
          {/* 分段脊背：中背可大幅向上拱起，清楚表現受驚弓背 */}
          <mesh
            position={[0, archLift * 0.25, 0.16]}
            rotation={[pose.backArch * 0.38, 0, 0]}
            scale={[0.92, 0.94, 1.05]}
            material={mats.primary}
          >
            <sphereGeometry args={[0.19, 12, 10]} />
          </mesh>
          <mesh
            position={[0, archLift, -0.02]}
            scale={[0.88, 1.0 + pose.backArch * 0.25, 1.16]}
            material={mats.primary}
          >
            <sphereGeometry args={[0.205, 14, 12]} />
          </mesh>
          <mesh
            position={[0, archLift * 0.25, -0.22]}
            rotation={[-pose.backArch * 0.42, 0, 0]}
            scale={[0.95, 0.96, 1.08]}
            material={pose.coat === 'calico' ? mats.secondary : mats.primary}
          >
            <sphereGeometry args={[0.195, 12, 10]} />
          </mesh>

          {/* 胸口／背斑點綴 */}
          <mesh position={[0, -0.04, 0.22]} scale={[0.78, 0.85, 0.72]} material={mats.belly}>
            <sphereGeometry args={[0.145, 10, 8]} />
          </mesh>
          <mesh position={[0, 0.14 + archLift, -0.02]} scale={[0.62, 0.35, 0.92]} material={mats.secondary}>
            <sphereGeometry args={[0.16, 10, 8]} />
          </mesh>

          {/* 貓咪頭部 */}
          <group
            position={[0, 0.18 + sitUpright * 0.08 - pose.backArch * 0.05, 0.32]}
            rotation={[pose.headPitch + sitUpright * 0.26, pose.headYaw, 0]}
          >
            <mesh scale={[1.05, 0.95, 0.96]} material={mats.primary}>
              <sphereGeometry args={[0.18, 14, 12]} />
            </mesh>
            {/* 圓膨腮幫與口鼻 */}
            <mesh position={[-0.052, -0.045, 0.14]} scale={[0.85, 0.72, 0.7]} material={mats.belly}>
              <sphereGeometry args={[0.068, 8, 6]} />
            </mesh>
            <mesh position={[0.052, -0.045, 0.14]} scale={[0.85, 0.72, 0.7]} material={mats.belly}>
              <sphereGeometry args={[0.068, 8, 6]} />
            </mesh>
            {/* 粉紅小鼻 */}
            <mesh position={[0, -0.022, 0.185]} material={mats.nose}>
              <sphereGeometry args={[0.024, 8, 6]} />
            </mesh>
            {/* 大圓亮眼 */}
            <CuteEye position={[-0.072, 0.032, 0.15]} radius={0.038} irisColor={colors.eye} />
            <CuteEye position={[0.072, 0.032, 0.15]} radius={0.038} irisColor={colors.eye} />
            {/* 柔和白色鬍鬚（細淡色膠囊，無粗黑線） */}
            {([-1, 1] as const).map((side) => (
              <group key={`whisk-${side}`}>
                <mesh
                  position={[side * 0.14, -0.032, 0.13]}
                  rotation={[0, 0, Math.PI / 2 - side * 0.14]}
                  material={mats.whisker}
                >
                  <capsuleGeometry args={[0.006, 0.11, 4, 6]} />
                </mesh>
                <mesh
                  position={[side * 0.14, -0.054, 0.125]}
                  rotation={[0, 0, Math.PI / 2 + side * 0.1]}
                  material={mats.whisker}
                >
                  <capsuleGeometry args={[0.006, 0.1, 4, 6]} />
                </mesh>
              </group>
            ))}
            {/* 尖圓貓耳（受驚時向後壓平） */}
            {([-1, 1] as const).map((side) => (
              <group
                key={`ear-${side}`}
                position={[side * 0.115, 0.155, -0.01]}
                rotation={[-pose.earFlatten * 0.75, 0, -side * (0.28 + pose.earFlatten * 0.45)]}
              >
                <mesh material={pose.coat === 'calico' && side < 0 ? mats.secondary : mats.primary}>
                  <coneGeometry args={[0.068, 0.13, 8]} />
                </mesh>
                <mesh position={[0, -0.008, 0.022]} scale={[0.62, 0.7, 0.45]} material={mats.earInner}>
                  <coneGeometry args={[0.056, 0.1, 8]} />
                </mesh>
              </group>
            ))}
          </group>

          {/* 四肢（趴臥時收攏、理毛時右前爪抬至臉頰、逃跑時大步奔跑） */}
          {([-1, 1] as const).map((side) => {
            const isGroomPaw = side === -1 && pose.groomPaw > 0.05;
            const legLen = pose.loafAmount > 0.6 ? 0.12 : 0.29;
            const frontRotX = isGroomPaw
              ? -1.45 - pose.groomPaw * 0.65
              : pose.gaitAngle * side;
            return (
              <group key={`cat-legs-${side}`}>
                <group
                  position={[side * 0.11, -0.07, 0.19]}
                  rotation={[frontRotX, 0, isGroomPaw ? 0.35 : 0]}
                >
                  <RoundedLimb from={[0, 0, 0]} to={[0, -legLen, 0.03]} radius={0.044} material={mats.primary} />
                  <mesh position={[0, -legLen - 0.015, 0.045]} material={mats.belly}>
                    <sphereGeometry args={[0.046, 8, 6]} />
                  </mesh>
                </group>
                <group
                  position={[side * 0.12, -0.06, -0.22]}
                  rotation={[-pose.gaitAngle * side + pose.loafAmount * 0.9, 0, 0]}
                >
                  <RoundedLimb from={[0, 0, 0]} to={[0, -legLen, -0.02]} radius={0.05} material={mats.primary} />
                  <mesh position={[0, -legLen - 0.015, 0.01]} material={mats.belly}>
                    <sphereGeometry args={[0.048, 8, 6]} />
                  </mesh>
                </group>
              </group>
            );
          })}

          {/* 貓尾巴（受驚時炸毛高舉） */}
          <group
            position={[0, 0.07 + archLift * 0.25, -0.32]}
            rotation={[0.45 - pose.tailLift * 1.45, pose.tailWag, 0]}
            scale={[tailPuff, tailPuff, 1]}
          >
            <RoundedLimb from={[0, 0, 0]} to={[0, 0.12, -0.22]} radius={0.042} material={mats.primary} />
            <group position={[0, 0.12, -0.22]} rotation={[0.35, pose.tailWag * 0.7, 0]}>
              <RoundedLimb from={[0, 0, 0]} to={[0, 0.2, -0.18]} radius={0.038} material={mats.secondary} />
              <RoundedLimb from={[0, 0.2, -0.18]} to={[0, 0.34, -0.08]} radius={0.034} material={mats.secondary} />
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}

// ───────────────────────── 2. 野狗（Stray Dog） ─────────────────────────

const DOG_PALETTES: Record<
  DogCoatVariant,
  { primary: string; secondary: string; muzzle: string; nose: string; brow: string }
> = {
  yellow: {
    primary: '#da9f4e',
    secondary: '#b87a32',
    muzzle: '#f5e8cc',
    nose: '#342c28',
    brow: '#f0d7a8',
  },
  black: {
    primary: '#3e444f',
    secondary: '#2c313a',
    muzzle: '#c99252',
    nose: '#22262e',
    brow: '#d19b58',
  },
  spotted: {
    primary: '#f2e8d6',
    secondary: '#8c5d3a',
    muzzle: '#faf4e8',
    nose: '#352c28',
    brow: '#8c5d3a',
  },
};

/** 手繪風吠叫聲波弧線（純幾何圓弧，完全不放文字） */
function BarkSoundWaves({ progress }: { progress: number }) {
  const arcs = useMemo(() => {
    return [0, 1, 2].map((idx) => {
      const mat = new THREE.MeshBasicMaterial({
        color: idx === 0 ? '#fff6cf' : idx === 1 ? '#fde047' : '#fb923c',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      return mat;
    });
  }, []);

  useEffect(
    () => () => {
      arcs.forEach((m) => m.dispose());
    },
    [arcs],
  );

  if (progress <= 0.01) return null;

  return (
    <group position={[0, -0.02, 0.34]}>
      {arcs.map((mat, i) => {
        const localP = (progress + i * 0.3) % 1;
        const radius = 0.1 + localP * 0.25;
        const opacity = Math.sin(localP * Math.PI) * 0.94;
        mat.opacity = opacity;
        const zOff = localP * 0.24;
        const tube = Math.max(0.008, 0.018 - localP * 0.006);
        return (
          <group key={i} position={[0, 0.01 + localP * 0.03, zOff]}>
            {/* 三道向外擴散的手繪風聲波圓弧（垂直立體扇弧，從側面與斜前方看皆為柔和波紋） */}
            <mesh rotation={[0, Math.PI / 2, -Math.PI * 0.34]} material={mat}>
              <torusGeometry args={[radius, tube, 8, 18, Math.PI * 0.68]} />
            </mesh>
            <mesh rotation={[0, Math.PI / 2 + 0.52, -Math.PI * 0.3]} material={mat}>
              <torusGeometry args={[radius * 0.96, tube * 0.9, 8, 16, Math.PI * 0.6]} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

export function StrayDog({ frame, fps, seed, reactFrame }: AssetRenderProps) {
  const pose = dogPose(frame, reactFrame, fps, seed);
  const colors = DOG_PALETTES[pose.coat];
  const mats = usePainterlyMaterials({
    primary: colors.primary,
    secondary: colors.secondary,
    muzzle: colors.muzzle,
    nose: colors.nose,
    brow: colors.brow,
    tongue: '#eb7d84',
    mouthInner: '#7d3a40',
  });

  const [px, py, pz] = pose.position;
  const dogScale = 1.28;

  return (
    <group>
      <GroundShadow
        radiusX={0.44}
        radiusZ={0.72}
        heightAboveGround={pose.bodyBounceY}
        position={[px, 0.015, pz]}
      />

      <group position={[px, py + pose.bodyBounceY, pz]} rotation={[0, pose.yaw, 0]} scale={dogScale}>
        <group position={[0, 0.52, 0]}>
          {/* 結實圓潤身體 */}
          <mesh scale={[0.92, 0.94, 1.62]} material={mats.primary}>
            <sphereGeometry args={[0.24, 14, 12]} />
          </mesh>
          {/* 胸口淺毛與背斑 */}
          <mesh position={[0, -0.03, 0.26]} scale={[0.76, 0.8, 0.72]} material={mats.muzzle}>
            <sphereGeometry args={[0.175, 14, 12]} />
          </mesh>
          <mesh position={[0.04, 0.1, -0.05]} scale={[0.8, 0.5, 1.05]} material={mats.secondary}>
            <sphereGeometry args={[0.19, 10, 8]} />
          </mesh>

          {/* 粗短脖子 */}
          <RoundedLimb from={[0, 0.08, 0.26]} to={[0, 0.26, 0.36]} radius={0.125} material={mats.primary} />

          {/* 頭部（含可張合下顎與無文字手繪吠叫聲波） */}
          <group
            position={[0, 0.32, 0.42]}
            rotation={[pose.headPitch, pose.headYaw, 0]}
          >
            {/* 圓頭 */}
            <mesh scale={[1.0, 0.96, 1.04]} material={mats.primary}>
              <sphereGeometry args={[0.19, 14, 12]} />
            </mesh>
            {/* 眉點（小黑經典四目眉點、小黃柔和淡眉） */}
            <mesh position={[-0.068, 0.082, 0.14]} scale={[1.1, 0.7, 0.6]} material={mats.brow}>
              <sphereGeometry args={[0.028, 8, 6]} />
            </mesh>
            <mesh position={[0.068, 0.082, 0.14]} scale={[1.1, 0.7, 0.6]} material={mats.brow}>
              <sphereGeometry args={[0.028, 8, 6]} />
            </mesh>
            {/* 上吻部 */}
            <mesh position={[0, -0.012, 0.195]} scale={[0.82, 0.62, 1.15]} material={mats.muzzle}>
              <sphereGeometry args={[0.11, 12, 10]} />
            </mesh>
            {/* 圓潤鼻頭 */}
            <mesh position={[0, 0.012, 0.315]} scale={[1.15, 0.85, 0.85]} material={mats.nose}>
              <sphereGeometry args={[0.038, 10, 8]} />
            </mesh>
            {/* 口腔內側 */}
            {pose.jawAngle > 0.1 && (
              <mesh position={[0, -0.048, 0.175]} scale={[0.68, 0.45, 0.85]} material={mats.mouthInner}>
                <sphereGeometry args={[0.085, 8, 6]} />
              </mesh>
            )}
            {/* 可開合下顎 ＋ 小紅舌 */}
            <group position={[0, -0.062, 0.1]} rotation={[pose.jawAngle, 0, 0]}>
              <mesh position={[0, -0.022, 0.09]} scale={[0.72, 0.42, 1.05]} material={mats.muzzle}>
                <sphereGeometry args={[0.095, 10, 8]} />
              </mesh>
              <mesh
                position={[0, 0.005, 0.12]}
                rotation={[0.2, 0, 0]}
                scale={[0.58, 0.25, 0.95]}
                material={mats.tongue}
              >
                <sphereGeometry args={[0.068, 8, 6]} />
              </mesh>
            </group>

            {/* 炯炯有神雙眼 */}
            <CuteEye position={[-0.085, 0.045, 0.145]} radius={0.036} />
            <CuteEye position={[0.085, 0.045, 0.145]} radius={0.036} />

            {/* 台灣米克斯半垂耳（吠叫時微豎） */}
            {([-1, 1] as const).map((side) => (
              <group
                key={`dog-ear-${side}`}
                position={[side * 0.145, 0.125, -0.02]}
                rotation={[pose.isBarking ? -0.18 : 0.12, 0, -side * (pose.isBarking ? 0.32 : 0.62)]}
              >
                <mesh scale={[0.65, 1.25, 0.5]} material={mats.secondary}>
                  <sphereGeometry args={[0.082, 10, 8]} />
                </mesh>
                <mesh
                  position={[side * 0.035, 0.08, 0.035]}
                  rotation={[0.55, 0, -side * 0.55]}
                  scale={[0.6, 0.95, 0.45]}
                  material={mats.secondary}
                >
                  <sphereGeometry args={[0.065, 8, 6]} />
                </mesh>
              </group>
            ))}

            {/* 吠叫時在口吻前方發出無文字手繪風聲波弧線 */}
            <BarkSoundWaves progress={pose.barkWaveProgress} />
          </group>

          {/* 四肢（奔跑追車時大幅邁步） */}
          {([-1, 1] as const).map((side) => (
            <group key={`dog-legs-${side}`}>
              <group position={[side * 0.135, -0.08, 0.22]} rotation={[pose.gaitAngle * side, 0, 0]}>
                <RoundedLimb from={[0, 0, 0]} to={[0, -0.4, 0.02]} radius={0.056} material={mats.primary} />
                <mesh position={[0, -0.41, 0.045]} scale={[0.95, 0.65, 1.25]} material={mats.muzzle}>
                  <sphereGeometry args={[0.058, 8, 6]} />
                </mesh>
              </group>
              <group position={[side * 0.145, -0.06, -0.24]} rotation={[-pose.gaitAngle * side, 0, 0]}>
                <mesh position={[0, -0.05, 0]} scale={[0.85, 1.15, 1.1]} material={mats.primary}>
                  <sphereGeometry args={[0.105, 10, 8]} />
                </mesh>
                <RoundedLimb from={[0, -0.06, 0]} to={[0, -0.42, -0.02]} radius={0.056} material={mats.primary} />
                <mesh position={[0, -0.43, 0.015]} scale={[0.95, 0.65, 1.25]} material={mats.muzzle}>
                  <sphereGeometry args={[0.058, 8, 6]} />
                </mesh>
              </group>
            </group>
          ))}

          {/* 活潑捲尾（開心搖擺） */}
          <group
            position={[0, 0.08, -0.36]}
            rotation={[0.35 - pose.tailLift * 0.9, pose.tailWag, pose.tailWag * 0.45]}
          >
            <RoundedLimb from={[0, 0, 0]} to={[0, 0.18, -0.2]} radius={0.048} material={mats.primary} />
            <RoundedLimb from={[0, 0.18, -0.2]} to={[0, 0.36, -0.14]} radius={0.038} material={mats.secondary} />
          </group>
        </group>
      </group>
    </group>
  );
}
