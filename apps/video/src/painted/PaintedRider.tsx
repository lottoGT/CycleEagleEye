/**
 * 手繪動畫風騎士與公路車（recap-painted）：
 * - 共用 T-25-09 的 2-Bone IK 踩踏與圓潤手繪車身（無粗黑描邊）；
 * - 支援 `pose.opacity` 柔和淡入／淡出（片頭起點出現、截斷車友於 trackEndsAt 前柔和淡出）。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { computePedalPose, DEFAULT_BIKE_RIG, type Vec2 } from '../toon/pedalIk.js';
import { getPainterlyGradientMap } from '../toon/toonMaterial.js';
import { paintedRiderDistanceScale } from './constants.js';
import type { PaintedRiderState } from './sceneAdapter.js';

const RIDER_VISUAL_SCALE = 2.35;

interface TubeProps {
  from: [number, number, number];
  to: [number, number, number];
  radius: number;
  material: THREE.Material;
}

function SmoothTube({ from, to, radius, material }: TubeProps) {
  const { mid, quat, len } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = new THREE.Vector3().subVectors(b, a);
    const length = Math.max(1e-4, dir.length());
    const midpoint = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return { mid: [midpoint.x, midpoint.y, midpoint.z] as [number, number, number], quat: q, len: length };
  }, [from[0], from[1], from[2], to[0], to[1], to[2]]);

  return (
    <group position={mid} quaternion={quat}>
      <mesh material={material}>
        <cylinderGeometry args={[radius, radius, len, 10]} />
      </mesh>
    </group>
  );
}

function RoadWheel({
  zPos,
  wheelAngle,
  tireMat,
  rimMat,
}: {
  zPos: number;
  wheelAngle: number;
  tireMat: THREE.Material;
  rimMat: THREE.Material;
}) {
  const r = DEFAULT_BIKE_RIG.wheelRadius;
  return (
    <group position={[0, r, zPos]} rotation={[0, Math.PI / 2, 0]}>
      <mesh material={tireMat}>
        <torusGeometry args={[r - 0.024, 0.032, 10, 22]} />
      </mesh>
      <mesh material={rimMat}>
        <torusGeometry args={[r - 0.058, 0.015, 8, 20]} />
      </mesh>
      <group rotation={[0, 0, wheelAngle]}>
        {[0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4].map((ang, i) => (
          <mesh key={i} rotation={[0, 0, ang]} material={rimMat}>
            <boxGeometry args={[r * 1.74, 0.012, 0.01]} />
          </mesh>
        ))}
        <mesh rotation={[Math.PI / 2, 0, 0]} material={tireMat}>
          <cylinderGeometry args={[0.038, 0.038, 0.085, 8]} />
        </mesh>
      </group>
    </group>
  );
}

function RiderLeg({
  sideX,
  hip,
  knee,
  pedal,
  shoeAngle,
  shortsMat,
  skinMat,
  shoeMat,
  crankMat,
}: {
  sideX: number;
  hip: Vec2;
  knee: Vec2;
  pedal: Vec2;
  shoeAngle: number;
  shortsMat: THREE.Material;
  skinMat: THREE.Material;
  shoeMat: THREE.Material;
  crankMat: THREE.Material;
}) {
  const hip3: [number, number, number] = [sideX, hip.y, hip.x];
  const knee3: [number, number, number] = [sideX * 1.04, knee.y, knee.x];
  const pedal3: [number, number, number] = [sideX * 0.92, pedal.y, pedal.x];
  const bb3: [number, number, number] = [sideX * 0.72, DEFAULT_BIKE_RIG.bb.y, DEFAULT_BIKE_RIG.bb.x];

  return (
    <group>
      <SmoothTube from={bb3} to={pedal3} radius={0.017} material={crankMat} />
      <SmoothTube from={hip3} to={knee3} radius={0.068} material={shortsMat} />
      <mesh position={knee3} material={skinMat}>
        <sphereGeometry args={[0.064, 10, 10]} />
      </mesh>
      <SmoothTube from={knee3} to={pedal3} radius={0.05} material={skinMat} />
      <group position={[pedal3[0], pedal3[1] + 0.015, pedal3[2] + 0.05]} rotation={[-shoeAngle, 0, 0]}>
        <mesh material={shoeMat} scale={[1.0, 0.78, 2.2]}>
          <sphereGeometry args={[0.052, 10, 8]} />
        </mesh>
      </group>
    </group>
  );
}

interface PaintedRiderProps {
  pose: PaintedRiderState;
  frame: number;
  fps?: number;
  /** 鏡頭位置：車手模型依離鏡頭的距離放大（空拍鏡頭離得遠） */
  cameraPosition?: readonly [number, number, number];
}

export function PaintedRider({ pose, frame, fps = 30, cameraPosition }: PaintedRiderProps) {
  const pedalPose = useMemo(
    () => computePedalPose(frame, fps, pose.cadenceRpm, pose.phaseOffsetRad),
    [frame, fps, pose.cadenceRpm, pose.phaseOffsetRad],
  );

  const mats = useMemo(() => {
    const gradientMap = getPainterlyGradientMap();
    const make = (color: string) => new THREE.MeshToonMaterial({ color, gradientMap });
    return {
      jersey: make(pose.color),
      stripe: make('#f6f5ee'),
      shorts: make('#273447'),
      skin: make('#f0be96'),
      helmet: make('#f7f6f0'),
      frame: make('#465466'),
      accentFrame: make(pose.color),
      tire: make('#2a333c'),
      rim: make('#d5dde6'),
      shoe: make('#f4f4ef'),
      shadow: new THREE.MeshBasicMaterial({
        color: '#203846',
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    };
  }, [pose.color]);

  // 柔和淡入／淡出透明度更新（截斷前或片頭進場）
  const isFading = pose.opacity < 0.99;
  for (const [key, mat] of Object.entries(mats)) {
    if (key === 'shadow') {
      mat.opacity = 0.24 * pose.opacity;
    } else {
      mat.transparent = isFading;
      mat.opacity = pose.opacity;
      mat.depthWrite = !isFading;
    }
  }

  useEffect(
    () => () => {
      Object.values(mats).forEach((m) => m.dispose());
    },
    [mats],
  );

  if (!pose.active || pose.opacity <= 0.01) return null;
  const distScale = cameraPosition
    ? paintedRiderDistanceScale(Math.hypot(cameraPosition[0] - pose.worldX, cameraPosition[1] - pose.worldY, cameraPosition[2] - pose.worldZ))
    : 1;

  const rig = DEFAULT_BIKE_RIG;
  const hip: Vec2 = { x: rig.hip.x, y: rig.hip.y + pedalPose.torsoBobY };
  const shoulderZ = 0.24;
  const shoulderY = 1.38 + pedalPose.torsoBobY;
  const barZ = 0.56;
  const barY = 0.98;

  const rearAxle: [number, number, number] = [0, rig.wheelRadius, -0.54];
  const frontAxle: [number, number, number] = [0, rig.wheelRadius, 0.62];
  const bbNode: [number, number, number] = [0, rig.bb.y, rig.bb.x];
  const seatCluster: [number, number, number] = [0, 0.86, -0.22];
  const headTop: [number, number, number] = [0, 0.94, 0.44];
  const headBot: [number, number, number] = [0, 0.78, 0.47];
  const saddlePos: [number, number, number] = [0, 0.99, -0.24];

  return (
    <group position={[pose.worldX, pose.worldY, pose.worldZ]} rotation={[0, pose.sample.yaw, 0]}>
      <group rotation={[-pose.sample.pitch, 0, 0]} scale={RIDER_VISUAL_SCALE * distScale}>
        <mesh
          position={[0, 0.02, 0.04]}
          rotation={[-Math.PI / 2, 0, 0]}
          scale={[0.55, 1.05, 1]}
          material={mats.shadow}
        >
          <circleGeometry args={[0.92, 18]} />
        </mesh>

        <RoadWheel zPos={rearAxle[2]} wheelAngle={pedalPose.wheelAngle} tireMat={mats.tire} rimMat={mats.rim} />
        <RoadWheel zPos={frontAxle[2]} wheelAngle={pedalPose.wheelAngle} tireMat={mats.tire} rimMat={mats.rim} />

        <SmoothTube from={bbNode} to={seatCluster} radius={0.025} material={mats.accentFrame} />
        <SmoothTube from={bbNode} to={headBot} radius={0.029} material={mats.accentFrame} />
        <SmoothTube from={seatCluster} to={headTop} radius={0.023} material={mats.accentFrame} />
        <SmoothTube from={headBot} to={headTop} radius={0.027} material={mats.frame} />
        <SmoothTube from={headBot} to={frontAxle} radius={0.021} material={mats.frame} />
        <SmoothTube from={seatCluster} to={[-0.05, rearAxle[1], rearAxle[2]]} radius={0.016} material={mats.frame} />
        <SmoothTube from={seatCluster} to={[0.05, rearAxle[1], rearAxle[2]]} radius={0.016} material={mats.frame} />
        <SmoothTube from={bbNode} to={[-0.05, rearAxle[1], rearAxle[2]]} radius={0.017} material={mats.frame} />
        <SmoothTube from={bbNode} to={[0.05, rearAxle[1], rearAxle[2]]} radius={0.017} material={mats.frame} />

        <SmoothTube from={seatCluster} to={saddlePos} radius={0.019} material={mats.frame} />
        <mesh position={saddlePos} material={mats.shorts} scale={[0.9, 0.35, 1.75]}>
          <sphereGeometry args={[0.08, 10, 8]} />
        </mesh>

        <SmoothTube from={headTop} to={[0, barY, barZ]} radius={0.021} material={mats.frame} />
        <SmoothTube from={[-0.22, barY, barZ]} to={[0.22, barY, barZ]} radius={0.019} material={mats.stripe} />
        <SmoothTube from={[-0.22, barY, barZ]} to={[-0.22, barY - 0.12, barZ + 0.07]} radius={0.018} material={mats.stripe} />
        <SmoothTube from={[0.22, barY, barZ]} to={[0.22, barY - 0.12, barZ + 0.07]} radius={0.018} material={mats.stripe} />

        <RiderLeg
          sideX={-0.13}
          hip={hip}
          knee={pedalPose.rightLeg.knee}
          pedal={pedalPose.rightLeg.pedal}
          shoeAngle={pedalPose.rightLeg.shoeAngle}
          shortsMat={mats.shorts}
          skinMat={mats.skin}
          shoeMat={mats.shoe}
          crankMat={mats.rim}
        />
        <RiderLeg
          sideX={0.13}
          hip={hip}
          knee={pedalPose.leftLeg.knee}
          pedal={pedalPose.leftLeg.pedal}
          shoeAngle={pedalPose.leftLeg.shoeAngle}
          shortsMat={mats.shorts}
          skinMat={mats.skin}
          shoeMat={mats.shoe}
          crankMat={mats.rim}
        />

        <mesh position={[0, hip.y + 0.02, hip.x]} material={mats.shorts} scale={[1.15, 0.68, 0.92]}>
          <sphereGeometry args={[0.145, 12, 10]} />
        </mesh>

        <group position={[0, (hip.y + shoulderY) / 2 + 0.04, (hip.x + shoulderZ) / 2]} rotation={[0.78, 0, 0]}>
          <mesh material={mats.jersey} scale={[1.18, 1.0, 0.84]}>
            <capsuleGeometry args={[0.155, 0.34, 8, 14]} />
          </mesh>
          <mesh position={[0, 0.06, 0]} material={mats.stripe} scale={[1.22, 0.32, 0.88]}>
            <cylinderGeometry args={[0.155, 0.155, 0.3, 14]} />
          </mesh>
          <mesh position={[-0.19, 0.2, 0]} material={mats.jersey}>
            <sphereGeometry args={[0.078, 10, 10]} />
          </mesh>
          <mesh position={[0.19, 0.2, 0]} material={mats.jersey}>
            <sphereGeometry args={[0.078, 10, 10]} />
          </mesh>
        </group>

        {([-1, 1] as const).map((side) => {
          const shoulder: [number, number, number] = [side * 0.2, shoulderY, shoulderZ];
          const elbow: [number, number, number] = [side * 0.22, barY + 0.16, barZ - 0.14];
          const hand: [number, number, number] = [side * 0.22, barY + 0.01, barZ];
          return (
            <group key={side}>
              <SmoothTube from={shoulder} to={elbow} radius={0.052} material={mats.jersey} />
              <SmoothTube from={elbow} to={hand} radius={0.041} material={mats.skin} />
              <mesh position={hand} material={mats.shorts}>
                <sphereGeometry args={[0.046, 10, 10]} />
              </mesh>
            </group>
          );
        })}

        <group position={[0, shoulderY + 0.22, shoulderZ + 0.14]}>
          <mesh material={mats.skin}>
            <sphereGeometry args={[0.132, 12, 12]} />
          </mesh>
          <group position={[0, 0.052, -0.01]} scale={[1.04, 0.8, 1.28]}>
            <mesh material={mats.helmet}>
              <sphereGeometry args={[0.152, 14, 12]} />
            </mesh>
            <mesh position={[0, 0.035, 0]} material={mats.jersey} scale={[0.42, 0.85, 1.03]}>
              <sphereGeometry args={[0.152, 12, 10]} />
            </mesh>
          </group>
        </group>
      </group>
    </group>
  );
}
