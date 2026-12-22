import type { RecapMapLabel } from '@cgel/shared';
/**
 * 手繪風團騎紀念片 3D 主場景（涵蓋 intro 穿雲墜落、ride 主集團＋輪流特寫、ascend 升空全景、finish 終點慶祝）。
 * 所有動畫嚴格由 frame 決定，共用 T-25-09 的 Kuwahara 油彩後製濾鏡。
 */
import { useThree } from '@react-three/fiber';
import { useMemo } from 'react';
import * as THREE from 'three';
import { PainterlyPostProcess } from '../toon/PainterlyPostProcess.js';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonWeather } from '../toon/types.js';
import { getWeatherPalette } from '../toon/weatherMath.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
import type { MapWorldIndex } from '../map3d/world.js';
import { evaluateMap3dRidersAtVideoMs, type EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { PaintedCheerCrowds } from './PaintedCheerCrowds.js';
import { PaintedCoastalFeatures } from './PaintedCoastalFeatures.js';
import { PaintedEnvironment } from './PaintedEnvironment.js';
import { buildRoadsidePlan } from './roadsideAssets.js';
import { PaintedMapLayer } from './PaintedMapLayer.js';
import { PaintedMountainFeatures } from './PaintedMountainFeatures.js';
import { trackingCorridor } from './closeups.js';
import { alignPaintedRiders } from './riderMotion.js';
import { PaintedRider } from './PaintedRider.js';
import { PaintedTerrain } from './PaintedTerrain.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import type { PaintedTimeline } from './types.js';

export const PAINTED_SUN_DIRECTION: [number, number, number] = [0.22, 0.36, -0.9];

function DeterministicCamera({ pose }: { pose: PaintedCameraFrame }) {
  const { camera } = useThree();

  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (camera instanceof THREE.PerspectiveCamera) {
    const far = Math.max(35000, pose.heightM * 2);
    if (Math.abs(camera.fov - pose.fov) > 1e-4 || camera.far !== far) {
      camera.far = far;
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
  }
  camera.updateMatrixWorld();

  return null;
}

/** 終點木質手繪風小拱門與飄揚三角旗（放在路線終點，無黑邊） */
function FinishLineArch({ adapted }: { adapted: AdaptedPaintedScene }) {
  const finishSample = useMemo(
    () =>
      sampleRouteAtDistance(adapted.route, adapted.finishPoint.distM, PAINTED_ROUTE_TANGENT_WINDOW_M),
    [adapted.route, adapted.finishPoint.distM],
  );
  const halfSpan = PAINTED_ROAD_HALF_WIDTH_M + 0.8;
  const postHeight = 8.4;

  const flags = useMemo(() => {
    const colors = ['#f59e0b', '#ef4444', '#38bdf8', '#22c55e', '#f472b6', '#facc15', '#60a5fa'];
    const count = 9;
    return Array.from({ length: count }, (_, i) => {
      const u = (i + 0.5) / count;
      const x = -halfSpan + u * halfSpan * 2;
      const sag = Math.sin(u * Math.PI) * 0.9;
      return { x, y: postHeight - 0.8 - sag, color: colors[i % colors.length]! };
    });
  }, [halfSpan]);

  return (
    <group
      position={[adapted.finishPoint.x, adapted.finishPoint.y, adapted.finishPoint.z]}
      rotation={[0, finishSample.yaw, 0]}
    >
      {/* 左右暖木色旗桿 */}
      <mesh position={[-halfSpan, postHeight / 2, 0]}>
        <cylinderGeometry args={[0.22, 0.28, postHeight, 8]} />
        <meshToonMaterial color="#8c5a3c" />
      </mesh>
      <mesh position={[halfSpan, postHeight / 2, 0]}>
        <cylinderGeometry args={[0.22, 0.28, postHeight, 8]} />
        <meshToonMaterial color="#8c5a3c" />
      </mesh>
      {/* 橫幅彩旗繩 */}
      <mesh position={[0, postHeight - 0.4, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.07, 0.07, halfSpan * 2, 6]} />
        <meshToonMaterial color="#f5e6c8" />
      </mesh>
      {flags.map((fl, i) => (
        <mesh key={i} position={[fl.x, fl.y, 0]} rotation={[0, 0, Math.PI]}>
          <coneGeometry args={[0.48, 1.15, 3]} />
          <meshToonMaterial color={fl.color} />
        </mesh>
      ))}
    </group>
  );
}

/** 終點慶祝 3D 飄浮彩帶與金色星塵（純由 frame 決定，位於路線終點上方） */
function FinishCelebration3D({
  adapted,
  localTimeSec,
}: {
  adapted: AdaptedPaintedScene;
  localTimeSec: number;
}) {
  const particles = useMemo(() => {
    const rng = createRng(202611259);
    const palette = ['#fbbf24', '#fb7185', '#38bdf8', '#4ade80', '#fde047', '#c084fc'];
    return Array.from({ length: 48 }, (_, i) => {
      const angle = rng() * Math.PI * 2;
      const radius = 5 + rng() * 26;
      const startH = 6 + rng() * 24;
      const speedY = 3.5 + rng() * 6.5;
      const drift = (rng() - 0.5) * 4.5;
      const color = palette[i % palette.length]!;
      const scale = 0.65 + rng() * 0.9;
      const rotSpeed = (rng() - 0.5) * 6;
      return { angle, radius, startH, speedY, drift, color, scale, rotSpeed };
    });
  }, []);

  if (localTimeSec < 0) return null;
  const fin = adapted.finishPoint;

  return (
    <group position={[fin.x, fin.y, fin.z]}>
      {particles.map((pt, i) => {
        const y = pt.startH + localTimeSec * pt.speedY * 0.65 - localTimeSec * localTimeSec * 1.1 + 10;
        const x = Math.cos(pt.angle + localTimeSec * 0.35) * (pt.radius + localTimeSec * 2.2) + pt.drift * localTimeSec;
        const z = Math.sin(pt.angle + localTimeSec * 0.35) * (pt.radius + localTimeSec * 2.2);
        return (
          <mesh
            key={i}
            position={[x, Math.max(2, y), z]}
            rotation={[localTimeSec * pt.rotSpeed, localTimeSec * 2.2 + i, localTimeSec * 1.4]}
            scale={[pt.scale, pt.scale * 0.32, pt.scale * 0.14]}
          >
            <boxGeometry args={[1.4, 1.4, 1.4]} />
            <meshBasicMaterial color={pt.color} />
          </mesh>
        );
      })}
    </group>
  );
}

interface PaintedScene3DProps {
  adapted: AdaptedPaintedScene;
  timeline: PaintedTimeline;
  cameraTrack: readonly PaintedCameraFrame[];
  frame: number;
  fps: number;
  weather: ToonWeather;
  /** 真實地圖圖層索引；null 代表這支影片沒有地圖資料（只畫手繪地形與隨機種的樹） */
  mapIndex?: MapWorldIndex | null;
  mapLabels?: readonly RecapMapLabel[];
  riderEvalOpts?: EvaluateMap3dRidersOptions;
}

export function PaintedScene3D({
  adapted,
  timeline,
  cameraTrack,
  frame,
  fps,
  weather,
  mapIndex = null,
  mapLabels,
  riderEvalOpts,
}: PaintedScene3DProps) {
  const palette = getWeatherPalette(weather);
  const roadside = useMemo(() => buildRoadsidePlan(adapted), [adapted]);
  const inShot = useMemo(() => trackingCorridor(cameraTrack), [cameraTrack]);
  const clampedFrame = Math.max(0, Math.min(cameraTrack.length - 1, frame));
  const cameraPose = cameraTrack[clampedFrame]!;

  const introSeg = timeline.segments.find((s) => s.kind === 'intro')!;
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;

  // 片頭穿雲層在墜落後半段平滑淡出，進騎乘段後完全隱藏
  const introCloudOpacity = useMemo(() => {
    if (frame >= introSeg.endFrame) return 0;
    const p = frame / Math.max(1, introSeg.durationFrames - 1);
    if (p < 0.58) return 0.94;
    const t = Math.max(0, Math.min(1, (p - 0.58) / 0.36));
    return 0.94 * (1 - t * t * (3 - 2 * t));
  }, [frame, introSeg]);

  const videoMs = (clampedFrame / fps) * 1000;

  const riders = useMemo(
    () => cameraPose.trackingRiders ?? alignPaintedRiders(adapted,
      evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, cameraPose.introRiderAlpha, riderEvalOpts),
      riderEvalOpts?.localTrailsById),
    [adapted, timeline, videoMs, cameraPose, riderEvalOpts],
  );

  const finishLocalSec =
    clampedFrame >= finishSeg.startFrame ? (clampedFrame - finishSeg.startFrame) / fps : -1;

  const subjectRider =
    (cameraPose.subjectId ? riders.find((r) => r.id === cameraPose.subjectId) : null) ??
    riders.find((r) => r.active && r.opacity > 0.05) ??
    null;
  const subjectPosition: [number, number, number] | null =
    subjectRider && subjectRider.active && subjectRider.opacity > 0.05
      ? [subjectRider.worldX, subjectRider.worldY + 2.0, subjectRider.worldZ]
      : null;

  return (
    <>
      <DeterministicCamera pose={cameraPose} />

      <hemisphereLight args={[palette.skyHorizon, '#467042', palette.ambientIntensity * 1.15]} />
      <ambientLight color={palette.ambientColor} intensity={palette.ambientIntensity * 0.58} />
      <directionalLight
        position={[
          PAINTED_SUN_DIRECTION[0] * 1200,
          PAINTED_SUN_DIRECTION[1] * 1200,
          PAINTED_SUN_DIRECTION[2] * 1200,
        ]}
        color={palette.sunLightColor}
        intensity={palette.sunLightIntensity}
      />
      <directionalLight
        position={[-400, 650, 750]}
        color="#e6f2ff"
        intensity={palette.sunLightIntensity * 0.35}
      />

      <PaintedEnvironment
        adapted={adapted}
        frame={clampedFrame}
        fps={fps}
        weather={weather}
        sunDirection={PAINTED_SUN_DIRECTION}
        cameraPosition={cameraPose.position}
        cameraTarget={cameraPose.target}
        introCloudOpacity={introCloudOpacity}
        overview={cameraPose.overview}
        occupied={roadside.occupied}
        inShot={inShot}
        randomTrees={!mapIndex}
      />
      <PaintedTerrain adapted={adapted} weather={weather} sunDirection={PAINTED_SUN_DIRECTION} />
      {(mapIndex || adapted.features.length > 0 || adapted.zones.length > 0) && (
        <PaintedMapLayer
          roadside={roadside}
          timeline={timeline}
          fps={fps}
          index={mapIndex}
          labels={mapLabels}
          adapted={adapted}
          weather={weather}
          frame={clampedFrame}
          cameraTarget={cameraPose.target}
          cameraPosition={cameraPose.position}
          subjectPosition={subjectPosition}
        />
      )}
      <FinishLineArch adapted={adapted} />
      <PaintedCheerCrowds
        subjectPosition={subjectPosition}
        adapted={adapted}
        frame={clampedFrame}
        fps={fps}
        cameraPosition={cameraPose.position}
        weather={weather}
      />
      <PaintedCoastalFeatures
        adapted={adapted}
        frame={clampedFrame}
        fps={fps}
        weather={weather}
        sunDirection={PAINTED_SUN_DIRECTION}
      />
      <PaintedMountainFeatures inShot={inShot} adapted={adapted} weather={weather} />
      {finishLocalSec >= 0 && <FinishCelebration3D adapted={adapted} localTimeSec={finishLocalSec} />}

      {riders.map((pose) => (
        <PaintedRider key={pose.id} pose={pose} frame={clampedFrame} fps={fps} cameraPosition={cameraPose.position} />
      ))}

      <PainterlyPostProcess />
    </>
  );
}
