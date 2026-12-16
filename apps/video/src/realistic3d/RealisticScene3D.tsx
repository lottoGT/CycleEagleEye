/**
 * 寫實黃昏風 3D 主場景組合元件（realistic3d）：
 * 串接天光、天空星月、坡度混合 PBR 地形、Three.js Water 海岸、山谷薄霧、
 * 柏油山路與護欄、Instanced 樹木灌木高草、遠方岬角燈塔、帶燈車隊與 HDR Bloom + ACES 後製。
 */
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import type { LoadedRealisticAssets } from './assets.js';
import {
  computeRealisticCameraFrame,
  evaluateRealisticRidersAtFrame,
  type RealisticCameraFrame,
} from './cameraPath.js';
import { Lighthouse } from './Lighthouse.js';
import { RealisticFoliage } from './RealisticFoliage.js';
import { RealisticPostProcess } from './RealisticPostProcess.js';
import { RealisticRiders } from './RealisticRiders.js';
import { RealisticRoad } from './RealisticRoad.js';
import { RealisticSky } from './RealisticSky.js';
import { RealisticTerrain } from './RealisticTerrain.js';
import { evaluateTimeOfDay } from './timeOfDay.js';

function DeterministicCamera({ pose }: { pose: RealisticCameraFrame }) {
  const { camera } = useThree();

  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (camera instanceof THREE.PerspectiveCamera) {
    if (Math.abs(camera.fov - pose.fov) > 1e-4) {
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
  }
  camera.updateMatrixWorld();

  useEffect(() => {
    camera.near = 0.8;
    camera.far = 36000;
    camera.updateProjectionMatrix();
  }, [camera]);

  return null;
}

interface RealisticScene3DProps {
  adapted: AdaptedPaintedScene;
  assets: LoadedRealisticAssets;
  frame: number;
  totalFrames: number;
  fps: number;
}

export function RealisticScene3D({
  adapted,
  assets,
  frame,
  totalFrames,
  fps,
}: RealisticScene3DProps) {
  const timeSec = frame / Math.max(1, fps);
  const tod = useMemo(() => evaluateTimeOfDay(frame, totalFrames), [frame, totalFrames]);
  const cameraPose = useMemo(
    () => computeRealisticCameraFrame(adapted, frame, totalFrames),
    [adapted, frame, totalFrames],
  );
  const riders = useMemo(
    () => evaluateRealisticRidersAtFrame(adapted, frame, totalFrames),
    [adapted, frame, totalFrames],
  );

  const pelotonCenter = useMemo<[number, number, number]>(() => {
    if (riders.length === 0) return [0, 100, 0];
    return [
      riders.reduce((s, r) => s + r.worldX, 0) / riders.length,
      riders.reduce((s, r) => s + r.worldY, 0) / riders.length,
      riders.reduce((s, r) => s + r.worldZ, 0) / riders.length,
    ];
  }, [riders]);

  // 場景大氣霧（同步作用於標準 PBR 材質如樹木、灌木、護欄、燈塔與海面）
  const { scene } = useThree();
  useEffect(() => {
    const fog = new THREE.FogExp2(tod.fogColor, tod.fogDensity);
    scene.fog = fog;
    return () => {
      if (scene.fog === fog) scene.fog = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  if (scene.fog instanceof THREE.FogExp2) {
    scene.fog.color.set(tod.fogColor);
    scene.fog.density = tod.fogDensity;
  }

  return (
    <>
      <DeterministicCamera pose={cameraPose} />

      {/* 黃昏主太陽直射光 + 入夜月光冷補光 + 天穹環境光 */}
      <hemisphereLight args={[tod.hemiSkyColor, tod.hemiGroundColor, tod.hemiIntensity]} />
      <directionalLight
        position={[
          tod.sunDirection[0] * 2500,
          Math.max(120, tod.sunDirection[1] * 2500 + 180),
          tod.sunDirection[2] * 2500,
        ]}
        color={tod.sunLightColor}
        intensity={tod.sunLightIntensity}
      />
      <directionalLight
        position={[
          tod.moonDirection[0] * 2500,
          tod.moonDirection[1] * 2500,
          tod.moonDirection[2] * 2500,
        ]}
        color="#8eb0eb"
        intensity={tod.moonLightIntensity}
      />

      {/* 車隊周邊局部暖白點光，讓車手與鄰近護欄、灌木吃得到車燈微光 */}
      <pointLight
        position={[pelotonCenter[0], pelotonCenter[1] + 2.5, pelotonCenter[2]]}
        color="#ffe8bc"
        intensity={24 * tod.headlightIntensity}
        distance={38}
        decay={1.8}
      />

      <RealisticSky
        tod={tod}
        hdriTexture={assets.hdriTexture}
        cameraPosition={cameraPose.position}
        timeSec={timeSec}
      />

      <RealisticTerrain
        adapted={adapted}
        grassTex={assets.grassTex}
        rockTex={assets.rockTex}
        waterNormals={assets.waterNormals}
        tod={tod}
        pelotonPos={pelotonCenter}
        timeSec={timeSec}
      />

      <RealisticRoad
        route={adapted.route}
        asphaltTex={assets.asphaltTex}
        riders={riders}
        tod={tod}
      />

      <RealisticFoliage
        adapted={adapted}
        treeModel={assets.treeModel}
        pineModel={assets.pineModel}
        shrubModel={assets.shrubModel}
        grassModel={assets.grassModel}
      />

      <Lighthouse
        tod={tod}
        timeSec={timeSec}
        cameraPosition={cameraPose.position}
      />

      <RealisticRiders
        riders={riders}
        frame={frame}
        fps={fps}
        tod={tod}
      />

      <RealisticPostProcess tod={tod} />
    </>
  );
}
