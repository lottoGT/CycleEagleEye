/**
 * 寫實黃昏風車友群與發光前燈／尾燈（realistic3d）：
 * - 沿用 `computePedalPose` 與 `DEFAULT_BIKE_RIG` 的 2-Bone IK 踩踏姿態，材質全面改為
 *   PBR `MeshStandardMaterial`（消光碳纖車架、緞面車衣、橡膠胎與拉絲鋁圈）；
 * - 比例採寫實偏小（1.75x，配合高處／遠處／側面鏡頭，不露模型近看粗糙處）；
 * - 每位車友裝配高亮度 HDR 暖白前燈 + 柔和前照體積光錐，以及高亮度 HDR 緋紅尾燈，
 *   搭配 `UnrealBloomPass` 在黃昏與夜色山路上拉出迷人車燈光暈。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { PaintedRiderState } from '../painted/sceneAdapter.js';
import { computePedalPose, DEFAULT_BIKE_RIG, type Vec2 } from '../toon/pedalIk.js';
import type { TimeOfDayState } from './timeOfDay.js';

/** 保持車手在遠景與側拍下比例自然細緻，不過度放大露餡 */
const REALISTIC_RIDER_SCALE = 1.78;

const CONE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mv.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`;

const CONE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  void main() {
    float axial = pow(clamp(vUv.y, 0.0, 1.0), 1.8) * smoothstep(0.0, 0.16, vUv.y);
    vec3 V = normalize(-vViewPos);
    float fres = pow(abs(dot(normalize(vNormalView), V)), 1.4);
    float a = axial * fres * uOpacity;
    if (a < 0.002) discard;
    gl_FragColor = vec4(uColor * (1.2 + 1.0 * vUv.y), a);
  }
`;

interface TubeProps {
  from: [number, number, number];
  to: [number, number, number];
  radius: number;
  material: THREE.Material;
}

function BikeTube({ from, to, radius, material }: TubeProps) {
  const { mid, quat, len } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = new THREE.Vector3().subVectors(b, a);
    const length = Math.max(1e-4, dir.length());
    const midpoint = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return {
      mid: [midpoint.x, midpoint.y, midpoint.z] as [number, number, number],
      quat: q,
      len: length,
    };
  }, [from[0], from[1], from[2], to[0], to[1], to[2]]);

  return (
    <group position={mid} quaternion={quat}>
      <mesh material={material}>
        <cylinderGeometry args={[radius, radius, len, 8]} />
      </mesh>
    </group>
  );
}

function RealisticWheel({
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
        <torusGeometry args={[r - 0.022, 0.03, 8, 20]} />
      </mesh>
      <mesh material={rimMat}>
        <torusGeometry args={[r - 0.056, 0.014, 8, 18]} />
      </mesh>
      <group rotation={[0, 0, wheelAngle]}>
        {[0, Math.PI / 3, (2 * Math.PI) / 3].map((ang, i) => (
          <mesh key={i} rotation={[0, 0, ang]} material={rimMat}>
            <boxGeometry args={[r * 1.72, 0.01, 0.008]} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

function RealisticLeg({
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
      <BikeTube from={bb3} to={pedal3} radius={0.015} material={crankMat} />
      <BikeTube from={hip3} to={knee3} radius={0.064} material={shortsMat} />
      <mesh position={knee3} material={skinMat}>
        <sphereGeometry args={[0.058, 8, 8]} />
      </mesh>
      <BikeTube from={knee3} to={pedal3} radius={0.046} material={skinMat} />
      <group position={[pedal3[0], pedal3[1] + 0.015, pedal3[2] + 0.05]} rotation={[-shoeAngle, 0, 0]}>
        <mesh material={shoeMat} scale={[1.0, 0.76, 2.15]}>
          <sphereGeometry args={[0.048, 8, 8]} />
        </mesh>
      </group>
    </group>
  );
}

interface SingleRealisticRiderProps {
  pose: PaintedRiderState;
  frame: number;
  fps: number;
  tod: TimeOfDayState;
  beamGeom: THREE.BufferGeometry;
  beamMat: THREE.ShaderMaterial;
}

function SingleRealisticRider({
  pose,
  frame,
  fps,
  tod,
  beamGeom,
  beamMat,
}: SingleRealisticRiderProps) {
  const pedalPose = useMemo(
    () => computePedalPose(frame, fps, pose.cadenceRpm, pose.phaseOffsetRad),
    [frame, fps, pose.cadenceRpm, pose.phaseOffsetRad],
  );

  const mats = useMemo(() => {
    // 壓低一點點飽和度，讓車衣在黃昏物理光照下像真實布料而非霓虹塑膠
    const jerseyCol = new THREE.Color(pose.color).multiplyScalar(0.76);
    return {
      jersey: new THREE.MeshStandardMaterial({ color: jerseyCol, roughness: 0.74, metalness: 0.04 }),
      shorts: new THREE.MeshStandardMaterial({ color: '#1b2028', roughness: 0.82, metalness: 0.04 }),
      skin: new THREE.MeshStandardMaterial({ color: '#c89b78', roughness: 0.68, metalness: 0.02 }),
      helmet: new THREE.MeshStandardMaterial({ color: '#e6e5de', roughness: 0.32, metalness: 0.12 }),
      carbon: new THREE.MeshStandardMaterial({ color: '#222830', roughness: 0.36, metalness: 0.45 }),
      tire: new THREE.MeshStandardMaterial({ color: '#16191e', roughness: 0.9, metalness: 0.02 }),
      rim: new THREE.MeshStandardMaterial({ color: '#9ca6b0', roughness: 0.32, metalness: 0.78 }),
      shoe: new THREE.MeshStandardMaterial({ color: '#dcdcd4', roughness: 0.48, metalness: 0.08 }),
      // 前燈：高強度 HDR 暖白，配合 Bloom 產生明亮星芒光暈
      headlight: new THREE.MeshBasicMaterial({
        color: new THREE.Color(6.8, 6.1, 4.4),
        toneMapped: false,
      }),
      // 尾燈：高強度 HDR 緋紅，配合 Bloom 產生鮮明紅暈
      taillight: new THREE.MeshBasicMaterial({
        color: new THREE.Color(7.8, 0.35, 0.22),
        toneMapped: false,
      }),
      shadow: new THREE.MeshBasicMaterial({
        color: '#060a10',
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      }),
    };
  }, [pose.color]);

  // 隨黃昏入夜增強前燈／尾燈 HDR 亮度（前燈精巧聚光、紅尾燈醒目寶石光暈）
  mats.headlight.color.setRGB(
    4.6 * tod.headlightIntensity,
    4.1 * tod.headlightIntensity,
    2.9 * tod.headlightIntensity,
  );
  mats.taillight.color.setRGB(
    8.2 * tod.taillightIntensity,
    0.26 * tod.taillightIntensity,
    0.14 * tod.taillightIntensity,
  );

  useEffect(() => {
    return () => {
      Object.values(mats).forEach((m) => m.dispose());
    };
  }, [mats]);

  if (!pose.active) return null;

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
      <group rotation={[-pose.sample.pitch, 0, 0]} scale={REALISTIC_RIDER_SCALE}>
        {/* 貼地接觸陰影 */}
        <mesh
          position={[0, 0.02, 0.04]}
          rotation={[-Math.PI / 2, 0, 0]}
          scale={[0.52, 1.05, 1]}
          material={mats.shadow}
        >
          <circleGeometry args={[0.9, 14]} />
        </mesh>

        {/* 前後輪與碳纖車架 */}
        <RealisticWheel zPos={rearAxle[2]} wheelAngle={pedalPose.wheelAngle} tireMat={mats.tire} rimMat={mats.rim} />
        <RealisticWheel zPos={frontAxle[2]} wheelAngle={pedalPose.wheelAngle} tireMat={mats.tire} rimMat={mats.rim} />

        <BikeTube from={bbNode} to={seatCluster} radius={0.023} material={mats.carbon} />
        <BikeTube from={bbNode} to={headBot} radius={0.027} material={mats.carbon} />
        <BikeTube from={seatCluster} to={headTop} radius={0.021} material={mats.carbon} />
        <BikeTube from={headBot} to={headTop} radius={0.025} material={mats.carbon} />
        <BikeTube from={headBot} to={frontAxle} radius={0.019} material={mats.carbon} />
        <BikeTube from={seatCluster} to={[-0.05, rearAxle[1], rearAxle[2]]} radius={0.014} material={mats.carbon} />
        <BikeTube from={seatCluster} to={[0.05, rearAxle[1], rearAxle[2]]} radius={0.014} material={mats.carbon} />
        <BikeTube from={bbNode} to={[-0.05, rearAxle[1], rearAxle[2]]} radius={0.015} material={mats.carbon} />
        <BikeTube from={bbNode} to={[0.05, rearAxle[1], rearAxle[2]]} radius={0.015} material={mats.carbon} />

        <BikeTube from={seatCluster} to={saddlePos} radius={0.018} material={mats.carbon} />
        <mesh position={saddlePos} material={mats.shorts} scale={[0.88, 0.34, 1.72]}>
          <sphereGeometry args={[0.078, 8, 8]} />
        </mesh>

        {/* 彎把 */}
        <BikeTube from={headTop} to={[0, barY, barZ]} radius={0.02} material={mats.carbon} />
        <BikeTube from={[-0.21, barY, barZ]} to={[0.21, barY, barZ]} radius={0.018} material={mats.carbon} />
        <BikeTube from={[-0.21, barY, barZ]} to={[-0.21, barY - 0.12, barZ + 0.07]} radius={0.016} material={mats.carbon} />
        <BikeTube from={[0.21, barY, barZ]} to={[0.21, barY - 0.12, barZ + 0.07]} radius={0.016} material={mats.carbon} />

        {/* 發光前燈（車手把正前方）+ 柔和體積前照光束 */}
        <group position={[0, barY - 0.03, barZ + 0.08]}>
          <mesh material={mats.headlight}>
            <sphereGeometry args={[0.085, 10, 10]} />
          </mesh>
          <mesh
            geometry={beamGeom}
            material={beamMat}
            rotation={[0.14, 0, 0]}
            renderOrder={4}
          />
        </group>

        {/* 發光紅尾燈（座墊下方座管處，放大少許讓遠距側面與後側清楚可見紅光） */}
        <mesh position={[0, saddlePos[1] - 0.10, saddlePos[2] - 0.14]} material={mats.taillight}>
          <sphereGeometry args={[0.102, 10, 10]} />
        </mesh>

        {/* 雙腿 */}
        <RealisticLeg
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
        <RealisticLeg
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

        {/* 骨盆與上身 */}
        <mesh position={[0, hip.y + 0.02, hip.x]} material={mats.shorts} scale={[1.12, 0.66, 0.9]}>
          <sphereGeometry args={[0.14, 10, 8]} />
        </mesh>
        <group position={[0, (hip.y + shoulderY) / 2 + 0.04, (hip.x + shoulderZ) / 2]} rotation={[0.78, 0, 0]}>
          <mesh material={mats.jersey} scale={[1.15, 1.0, 0.82]}>
            <capsuleGeometry args={[0.15, 0.34, 6, 12]} />
          </mesh>
        </group>

        {/* 雙臂 */}
        {([-1, 1] as const).map((side) => {
          const shoulder: [number, number, number] = [side * 0.19, shoulderY, shoulderZ];
          const elbow: [number, number, number] = [side * 0.21, barY + 0.16, barZ - 0.14];
          const hand: [number, number, number] = [side * 0.21, barY + 0.01, barZ];
          return (
            <group key={side}>
              <BikeTube from={shoulder} to={elbow} radius={0.048} material={mats.jersey} />
              <BikeTube from={elbow} to={hand} radius={0.038} material={mats.skin} />
            </group>
          );
        })}

        {/* 頭部與安全帽 */}
        <group position={[0, shoulderY + 0.22, shoulderZ + 0.14]}>
          <mesh material={mats.skin}>
            <sphereGeometry args={[0.128, 10, 10]} />
          </mesh>
          <group position={[0, 0.05, -0.01]} scale={[1.04, 0.78, 1.26]}>
            <mesh material={mats.helmet}>
              <sphereGeometry args={[0.148, 12, 10]} />
            </mesh>
          </group>
        </group>
      </group>
    </group>
  );
}

interface RealisticRidersProps {
  riders: readonly PaintedRiderState[];
  frame: number;
  fps: number;
  tod: TimeOfDayState;
}

export function RealisticRiders({ riders, frame, fps, tod }: RealisticRidersProps) {
  // 共用前燈柔和體積光錐幾何與材質（克制透明度，避免遮蓋車手輪廓與炸白路面）
  const { beamGeom, beamMat } = useMemo(() => {
    const len = 6.4;
    const g = new THREE.ConeGeometry(0.95, len, 18, 1, true);
    g.translate(0, -len / 2, 0);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.ShaderMaterial({
      vertexShader: CONE_VERT,
      fragmentShader: CONE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color('#ffebc2') },
        uOpacity: { value: 0.10 },
      },
    });
    return { beamGeom: g, beamMat: m };
  }, []);

  beamMat.uniforms.uOpacity!.value = 0.065 + tod.headlightIntensity * 0.065;

  useEffect(() => {
    return () => {
      beamGeom.dispose();
      beamMat.dispose();
    };
  }, [beamGeom, beamMat]);

  return (
    <group>
      {riders.map((pose) => (
        <SingleRealisticRider
          key={pose.id}
          pose={pose}
          frame={frame}
          fps={fps}
          tod={tod}
          beamGeom={beamGeom}
          beamMat={beamMat}
        />
      ))}
    </group>
  );
}
