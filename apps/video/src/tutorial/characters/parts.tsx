/**
 * Q 版角色的共用零件：材質、膠囊肢段、頭（眼睛、腮紅、微笑）、軀幹、手臂、坐姿腿。
 * 局部座標：角色面向 +z、+y 上、角色的左手在 +x；原點在髖部中央。
 * 角色的「左」「右」以角色自己為準。
 */
import type { ThreeElements } from '@react-three/fiber';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import { useCharacterDetail } from './detail.js';
import { BLUSH, EYE, MOUTH, SKIN } from './palette.js';

export type V3 = [number, number, number];

const matCache = new Map<string, THREE.MeshStandardMaterial>();

type MaterialOptions = Pick<THREE.MeshStandardMaterialParameters, 'roughness' | 'metalness' | 'emissiveIntensity'> & { emissive?: string };

/** 人物與圓形道具使用幾何內建的平滑頂點法線。 */
export function smoothMat(color: string, opts: MaterialOptions = {}) {
  return cachedMaterial(color, opts, false);
}

/** 場景裡的山、樹與地面沿用原本的平面著色。 */
export function flatMat(color: string, opts: MaterialOptions = {}) {
  return cachedMaterial(color, opts, true);
}

function cachedMaterial(color: string, opts: MaterialOptions, flatShading: boolean): THREE.MeshStandardMaterial {
  const key = `${flatShading}|${color}|${opts.roughness ?? 0.78}|${opts.metalness ?? 0}|${opts.emissive ?? ''}|${opts.emissiveIntensity ?? 0}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      roughness: opts.roughness ?? 0.78,
      metalness: opts.metalness ?? 0,
      flatShading,
      emissive: opts.emissive ? new THREE.Color(opts.emissive) : new THREE.Color('#000000'),
      emissiveIntensity: opts.emissiveIntensity ?? 0,
    });
    matCache.set(key, m);
  }
  return m;
}

/** 讓群組裡所有網格都投射與接收陰影 */
export function ShadowGroup({ children, ...rest }: { children: ReactNode } & Omit<ThreeElements['group'], 'ref'>) {
  const ref = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    ref.current?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
  });
  return (
    <group ref={ref} {...rest}>
      {children}
    </group>
  );
}

/** 兩點之間的膠囊（手腳、車架管件） */
export function Seg({ from, to, r, color }: { from: V3; to: V3; r: number; color: string }) {
  const detail = useCharacterDetail();
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(1e-4, dir.length());
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return (
    <mesh position={mid} quaternion={q} material={smoothMat(color)}>
      <capsuleGeometry args={[r, len, ...detail.capsule]} />
    </mesh>
  );
}

export function Ball({ pos, r, color, scale }: { pos: V3; r: number; color: string; scale?: V3 }) {
  const detail = useCharacterDetail();
  return (
    <mesh position={pos} scale={scale} material={smoothMat(color)}>
      <sphereGeometry args={[r, ...detail.sphere]} />
    </mesh>
  );
}

export function Box({ pos, size, color, rot, roughness }: { pos: V3; size: V3; color: string; rot?: V3; roughness?: number }) {
  return (
    <mesh position={pos} rotation={rot} material={smoothMat(color, { roughness })}>
      <boxGeometry args={size} />
    </mesh>
  );
}

// ───────────── 頭 ─────────────

export const HEAD_R = 0.28;
/** 頭的轉軸（脖子頂端）在軀幹座標的高度、頭中心在轉軸上方多少 */
export const NECK_Y = 0.56;
export const HEAD_UP = 0.27;

export interface HeadProps {
  /** 正值＝低頭 */
  pitch?: number;
  /** 正值＝往角色左邊（+x）轉 */
  yaw?: number;
  /** 側傾 */
  roll?: number;
  /** 眼睛左右偏移 -1..1（正值往角色左邊） */
  eyeShift?: number;
  /** 眼睛上下偏移 -1..1（負值往下看） */
  eyeDown?: number;
  /** 髮型、帽子、眼鏡等（頭中心座標） */
  children?: ReactNode;
  smile?: boolean;
}

/** 圓頭：大眼睛、小腮紅、一個小微笑；頭中心在 (0, NECK_Y + HEAD_UP, 0) */
export function Head({ pitch = 0, yaw = 0, roll = 0, eyeShift = 0, eyeDown = 0, children, smile = true }: HeadProps) {
  const detail = useCharacterDetail();
  const ex = eyeShift * 0.022;
  const ey = eyeDown * 0.018;
  return (
    <group position={[0, NECK_Y, 0]} rotation={[pitch, yaw, roll]}>
      <Seg from={[0, -0.04, 0]} to={[0, 0.06, 0]} r={0.065} color={SKIN} />
      <group position={[0, HEAD_UP, 0]}>
        <mesh material={smoothMat(SKIN)}>
          <sphereGeometry args={[HEAD_R, ...detail.sphere]} />
        </mesh>
        {/* 眼睛（黑色橢圓＋白色反光） */}
        {[-1, 1].map((s) => (
          <group key={s} position={[s * 0.095 + ex, -0.005 + ey, 0.252]}>
            <mesh material={smoothMat(EYE, { roughness: 0.35 })} scale={[1, 1.25, 0.6]}>
              <sphereGeometry args={[0.036, ...detail.eye]} />
            </mesh>
            <mesh position={[0.012, 0.018, 0.018]} material={smoothMat('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.6 })}>
              <sphereGeometry args={[0.011, ...detail.eye]} />
            </mesh>
          </group>
        ))}
        {/* 腮紅 */}
        {[-1, 1].map((s) => (
          <mesh key={`b${s}`} position={[s * 0.165, -0.075, 0.215]} rotation={[0, s * 0.62, 0]} scale={[1, 0.6, 0.25]} material={smoothMat(BLUSH, { roughness: 0.9 })}>
            <sphereGeometry args={[0.04, ...detail.eye]} />
          </mesh>
        ))}
        {/* 微笑 */}
        {smile ? (
          <mesh position={[0, -0.085, 0.262]} rotation={[0.25, 0, Math.PI]} material={smoothMat(MOUTH)}>
            <torusGeometry args={[0.032, 0.009, ...detail.torus, Math.PI]} />
          </mesh>
        ) : null}
        {children}
      </group>
    </group>
  );
}

/** 蓋在頭上的髮片（球面的一部分）；tilt 正值＝往後蓋多一點 */
export function HairCap({ color, coverage = 1.2, tilt = 0.45, scale = 1.04 }: { color: string; coverage?: number; tilt?: number; scale?: number }) {
  const detail = useCharacterDetail();
  return (
    <mesh rotation={[-tilt, 0, 0]} material={smoothMat(color, { roughness: 0.9 })}>
      <sphereGeometry args={[HEAD_R * scale, ...detail.sphere, 0, Math.PI * 2, 0, coverage]} />
    </mesh>
  );
}

// ───────────── 軀幹與四肢 ─────────────

export const SHOULDER_Y = 0.44;
export const SHOULDER_X = 0.19;
export const UPPER_ARM = 0.19;
export const FOREARM = 0.18;
export const THIGH = 0.26;
export const SHIN = 0.26;

/** 圓圓的身體（膠囊），衣服顏色＋可選的領口色 */
export function Torso({ color, collar }: { color: string; collar?: string }) {
  const detail = useCharacterDetail();
  return (
    <group>
      <mesh position={[0, 0.27, 0]} material={smoothMat(color)}>
        <capsuleGeometry args={[0.175, 0.2, ...detail.capsule]} />
      </mesh>
      {collar ? (
        <mesh position={[0, 0.5, 0.02]} rotation={[Math.PI / 2 - 0.15, 0, 0]} material={smoothMat(collar)}>
          <torusGeometry args={[0.07, 0.022, ...detail.torus]} />
        </mesh>
      ) : null}
    </group>
  );
}

export interface ArmPose {
  /** 往前抬（弧度；0 = 自然下垂，π/2 = 往前平舉） */
  pitch: number;
  /** 往外張（弧度；負值往身體內側收） */
  spread: number;
  /** 手肘彎曲（弧度，往前彎） */
  bend: number;
  /** 前臂扭轉（手腕方向） */
  twist?: number;
}

/** 手臂：上臂＋前臂＋圓手，`hand` 放在手掌位置（手的座標：-y 是指尖方向） */
export function Arm({ side, pose, sleeve, sleeveToElbow = true, hand }: { side: 1 | -1; pose: ArmPose; sleeve: string; sleeveToElbow?: boolean; hand?: ReactNode }) {
  return (
    <group position={[side * SHOULDER_X, SHOULDER_Y, 0]} rotation={[-pose.pitch, 0, side * pose.spread]}>
      <Seg from={[0, 0, 0]} to={[0, -UPPER_ARM, 0]} r={0.058} color={sleeve} />
      <group position={[0, -UPPER_ARM, 0]} rotation={[-pose.bend, pose.twist ?? 0, 0]}>
        <Seg from={[0, 0, 0]} to={[0, -FOREARM, 0]} r={0.05} color={sleeveToElbow ? SKIN : sleeve} />
        <group position={[0, -FOREARM - 0.03, 0]}>
          <Ball pos={[0, 0, 0]} r={0.058} color={SKIN} />
          {hand}
        </group>
      </group>
    </group>
  );
}

/** 坐姿雙腿：大腿往前、小腿往下、圓頭鞋 */
export function SeatedLegs({ pants, shoes, kneeSpread = 0.1, shinColor }: { pants: string; shoes: string; kneeSpread?: number; shinColor?: string }) {
  return (
    <group>
      {[-1, 1].map((s) => {
        const x = s * kneeSpread;
        return (
          <group key={s}>
            <Seg from={[s * 0.085, 0, 0]} to={[x, -0.01, THIGH]} r={0.075} color={pants} />
            <Seg from={[x, -0.01, THIGH]} to={[x, -SHIN, THIGH + 0.02]} r={0.065} color={shinColor ?? pants} />
            <Ball pos={[x, -SHIN - 0.04, THIGH + 0.07]} r={0.07} color={shoes} scale={[1, 0.65, 1.45]} />
          </group>
        );
      })}
    </group>
  );
}
