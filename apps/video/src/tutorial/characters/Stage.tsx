/**
 * 角色場景共用：暖色柔光（半球光＋一盞投影的主光）、地板、鏡頭控制。
 */
import { useThree } from '@react-three/fiber';
import { useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { WARM_BG } from './palette.js';
import { flatMat, type V3 } from './parts.js';

/** 每格直接設定鏡頭位置、目標與視角 */
export function FrameCamera({ position, target, fov }: { position: V3; target: V3; fov: number }) {
  const { camera } = useThree();
  camera.position.set(position[0], position[1], position[2]);
  camera.lookAt(target[0], target[1], target[2]);
  if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.fov - fov) > 1e-4) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  return null;
}

/** 暖色柔光；主光跟著 `focus` 走，陰影範圍才夠細 */
export function WarmLights({ focus = [0, 0, 0], shadowSpan = 4, intensity = 1 }: { focus?: V3; shadowSpan?: number; intensity?: number }) {
  const light = useRef<THREE.DirectionalLight>(null);
  useLayoutEffect(() => {
    const l = light.current;
    if (!l) return;
    l.target.position.set(focus[0], focus[1], focus[2]);
    l.target.updateMatrixWorld();
    const cam = l.shadow.camera;
    cam.left = -shadowSpan;
    cam.right = shadowSpan;
    cam.top = shadowSpan;
    cam.bottom = -shadowSpan;
    cam.near = 0.5;
    cam.far = 40;
    cam.updateProjectionMatrix();
  });
  return (
    <>
      <hemisphereLight args={['#fff4e2', '#e9b98c', 1.25 * intensity]} />
      <ambientLight color="#ffe8d0" intensity={0.25 * intensity} />
      <directionalLight
        ref={light}
        position={[focus[0] + 3.5, focus[1] + 7, focus[2] + 5]}
        color="#fff1dc"
        intensity={1.9 * intensity}
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-radius={6}
      />
      {/* 背光勾邊，讓角色和暖色背景分得開 */}
      <directionalLight position={[focus[0] - 4, focus[1] + 4, focus[2] - 6]} color="#ffd9b0" intensity={0.55 * intensity} />
    </>
  );
}

/** 地板：大圓盤，只接收陰影 */
export function Floor({ color = WARM_BG.floor, radius = 30, y = 0 }: { color?: string; radius?: number; y?: number }) {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, y, 0]} receiveShadow material={flatMat(color, { roughness: 0.95 })}>
      <circleGeometry args={[radius, 48]} />
    </mesh>
  );
}

export const GL_OPTIONS = {
  antialias: true,
  powerPreference: 'high-performance' as const,
  toneMapping: THREE.NoToneMapping,
  outputColorSpace: THREE.SRGBColorSpace,
};
