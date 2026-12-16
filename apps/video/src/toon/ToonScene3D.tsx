/**
 * Three.js 手繪動畫風 3D 場景整合（T-20261125-09）：
 * - 平穩鏡頭導演（80–150 m 前方平均方向、轉角上限、集團取景、排除疑似搭車者）；
 * - 柔和天光與陽光照明；
 * - 3D 天空與太陽、巨大蓬鬆積雲、遠景 ±18 km 山巒與空氣透視、前景隨風長草、筆觸葉團樹木、圓滑道路；
 * - Kuwahara 油彩後製濾鏡（three/examples/jsm）。
 */
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { computeDirectorCameraTrack, type DirectorCameraFrame } from './cameraDirector.js';
import { PainterlyPostProcess } from './PainterlyPostProcess.js';
import { computeRiderPoses, FULL_PROTOTYPE_FRAMES } from './routeMath.js';
import { ToonEnvironment } from './ToonEnvironment.js';
import { ToonRider } from './ToonRider.js';
import { ToonTerrain } from './ToonTerrain.js';
import type { ToonFixture, ToonWeather } from './types.js';
import { getWeatherPalette } from './weatherMath.js';

/** 陽光方向：朝北略偏東上方，讓 3D 太陽自然浮現於晴天畫面上方並受前景山樹遮擋 */
export const SUN_DIRECTION: [number, number, number] = [0.22, 0.36, -0.90];

interface ToonScene3DProps {
  fixture: ToonFixture;
  frame: number;
  fps: number;
  weather: ToonWeather;
}

function DeterministicCamera({ pose }: { pose: DirectorCameraFrame }) {
  const { camera } = useThree();

  // 立即同步相機矩陣，避免 Remotion 擷取到前一格的相機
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
    camera.near = 0.6;
    camera.far = 35000;
    camera.updateProjectionMatrix();
  }, [camera]);

  return null;
}

export function ToonScene3D({ fixture, frame, fps, weather }: ToonScene3DProps) {
  const palette = getWeatherPalette(weather);

  const cameraTrack = useMemo(
    () => computeDirectorCameraTrack(FULL_PROTOTYPE_FRAMES, fixture.route, fixture.terrain, fps),
    [fixture, fps],
  );
  const clampedFrame = Math.max(0, Math.min(cameraTrack.length - 1, frame));
  const cameraPose = cameraTrack[clampedFrame]!;

  const riders = useMemo(
    () => computeRiderPoses(frame, fixture.route, FULL_PROTOTYPE_FRAMES, fps),
    [frame, fixture.route, fps],
  );

  return (
    <>
      <DeterministicCamera pose={cameraPose} />

      {/* 柔和手繪天光與暖陽光照明（加上微弱正面補光讓車手背影與車衣色彩鮮明不發黑） */}
      <hemisphereLight args={[palette.skyHorizon, '#467042', palette.ambientIntensity * 1.15]} />
      <ambientLight color={palette.ambientColor} intensity={palette.ambientIntensity * 0.58} />
      <directionalLight
        position={[SUN_DIRECTION[0] * 1200, SUN_DIRECTION[1] * 1200, SUN_DIRECTION[2] * 1200]}
        color={palette.sunLightColor}
        intensity={palette.sunLightIntensity}
      />
      <directionalLight
        position={[-400, 650, 750]}
        color="#e6f2ff"
        intensity={palette.sunLightIntensity * 0.35}
      />

      <ToonEnvironment
        fixture={fixture}
        frame={frame}
        fps={fps}
        weather={weather}
        sunDirection={SUN_DIRECTION}
        cameraPosition={cameraPose.position}
        cameraTarget={cameraPose.target}
      />
      <ToonTerrain fixture={fixture} weather={weather} sunDirection={SUN_DIRECTION} />

      {riders
        .filter((pose) => pose.onSegment)
        .map((pose) => (
          <ToonRider key={pose.id} pose={pose} frame={frame} fps={fps} />
        ))}

      <PainterlyPostProcess />
    </>
  );
}
