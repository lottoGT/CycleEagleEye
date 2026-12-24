import type { RecapMapLabel } from '@cgel/shared';
/**
 * 低多邊形卡通街景 3D 主場景（涵蓋 intro 穿雲墜落、ride 主集團＋輪流特寫、ascend 升空全景、finish 終點慶祝）。
 * 所有動畫嚴格由 frame 決定，使用單一太陽＋texel-snapped 真實投射陰影與清爽低多邊形著色。
 */
import { useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { continueRender, delayRender, useRemotionEnvironment } from 'remotion';
import * as THREE from 'three';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { ToonWeather } from '../toon/types.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import {
  computeShadowRig,
  getLowpolyWeatherLighting,
  LOWPOLY_SUN_DIRECTION,
  SHADOW_MAP_SIZE,
} from './lowpolyLighting.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
import type { MapWorldIndex } from '../map3d/world.js';
import { evaluateMap3dRidersAtVideoMs, type EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { PaintedCheerCrowds } from './PaintedCheerCrowds.js';
import { PaintedCoastalFeatures } from './PaintedCoastalFeatures.js';
import { PaintedEnvironment } from './PaintedEnvironment.js';
import { buildRoadsidePlan, extractAnimalCameraHints } from './roadsideAssets.js';
import { paintedAtmosphere, paintedHighAltitudeAtmosphere } from './paintedMap.js';
import { PaintedMapLayer } from './PaintedMapLayer.js';
import { PaintedMountainFeatures } from './PaintedMountainFeatures.js';
import { PaintedMountainRoad } from './PaintedMountainRoad.js';
import { vergePlan } from './verge.js';
import { planLowpolyStreetProps } from './lowpolyProps.js';
import { buildSightlineIndex } from './visibilityCheck.js';
import { alignPaintedRiders } from './riderMotion.js';
import { PaintedRider } from './PaintedRider.js';
import { PaintedTerrain } from './PaintedTerrain.js';
import { PaintedTraffic } from './PaintedTraffic.js';
import { buildShotVignettes } from './trafficVignettes.js';
import type { AdaptedPaintedScene } from './sceneAdapter.js';
import type { PaintedTimeline } from './types.js';

export const PAINTED_SUN_DIRECTION: [number, number, number] = LOWPOLY_SUN_DIRECTION;

function SunShadowLight({
  mapSize,
  focus,
  camHeightM,
  weather,
}: {
  mapSize: number;
  focus: readonly [number, number, number];
  camHeightM: number;
  weather: ToonWeather;
}) {
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const targetObj = useMemo(() => new THREE.Object3D(), []);
  const { gl, scene } = useThree();
  const lighting = getLowpolyWeatherLighting(weather);
  const rig = computeShadowRig(focus, camHeightM, PAINTED_SUN_DIRECTION, mapSize);
  const castShadow = rig.enabled && lighting.shadowOpacity > 0.1;

  useEffect(() => {
    scene.add(targetObj);
    return () => {
      scene.remove(targetObj);
    };
  }, [scene, targetObj]);

  // 同步於繪製前更新 shadowMap、光源目標與正交範圍，確保 Remotion renderStill 第一格就有清晰真實陰影
  useLayoutEffect(() => {
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;

    targetObj.position.set(rig.targetPos[0], rig.targetPos[1], rig.targetPos[2]);
    targetObj.updateMatrixWorld();

    const light = lightRef.current;
    if (!light) return;
    light.position.set(rig.lightPos[0], rig.lightPos[1], rig.lightPos[2]);
    light.target = targetObj;
    light.castShadow = castShadow;
    light.shadow.bias = -0.00045;
    light.shadow.normalBias = 0.04;
    light.shadow.radius = 2.0;

    const cam = light.shadow.camera;
    cam.left = -rig.halfExtent;
    cam.right = rig.halfExtent;
    cam.top = rig.halfExtent;
    cam.bottom = -rig.halfExtent;
    cam.near = rig.near;
    cam.far = rig.far;
    cam.updateProjectionMatrix();
    light.updateMatrixWorld();
    light.shadow.needsUpdate = true;
    gl.shadowMap.needsUpdate = true;
  }, [
    gl,
    targetObj,
    castShadow,
    rig.lightPos[0],
    rig.lightPos[1],
    rig.lightPos[2],
    rig.targetPos[0],
    rig.targetPos[1],
    rig.targetPos[2],
    rig.halfExtent,
    rig.near,
    rig.far,
  ]);

  return (
    <directionalLight
      ref={lightRef}
      position={rig.lightPos}
      color={lighting.sunColor}
      intensity={lighting.sunIntensity}
      castShadow={castShadow}
      shadow-mapSize-width={mapSize}
      shadow-mapSize-height={mapSize}
      shadow-bias={-0.00045}
      shadow-normalBias={0.04}
      shadow-radius={2.0}
      shadow-camera-left={-rig.halfExtent}
      shadow-camera-right={rig.halfExtent}
      shadow-camera-top={rig.halfExtent}
      shadow-camera-bottom={-rig.halfExtent}
      shadow-camera-near={rig.near}
      shadow-camera-far={rig.far}
    />
  );
}

function DeterministicCamera({ pose }: { pose: PaintedCameraFrame }) {
  const { camera } = useThree();

  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (camera instanceof THREE.PerspectiveCamera) {
    const far = Math.max(45000, pose.heightM * 3.2);
    if (Math.abs(camera.fov - pose.fov) > 1e-4 || camera.far !== far) {
      camera.far = far;
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
  }
  camera.updateMatrixWorld();

  return null;
}

/**
 * 雙分頁（concurrency=2）下確保 ANGLE/Metal 完成本格 WebGL 繪製並完成一輪合成後才放行截圖，
 * 避免 macOS Chrome for Testing 在 GPU 指令佇列競態時吐出 756×356 拼貼壞格。
 */
function GpuFrameSync({ frame }: { frame: number }) {
  const { gl } = useThree();
  const { isRendering } = useRemotionEnvironment();
  const handleRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!isRendering) return;
    handleRef.current = delayRender(`Waiting for WebGL GPU sync frame ${frame}`);
    return () => {
      if (handleRef.current !== null) {
        continueRender(handleRef.current);
        handleRef.current = null;
      }
    };
  }, [frame, isRendering]);

  useEffect(() => {
    if (!isRendering) return;
    try {
      gl.getContext().finish();
    } catch {
      // Non-WebGL or disposed context in tests
    }
    const raf = requestAnimationFrame(() => {
      if (handleRef.current !== null) {
        continueRender(handleRef.current);
        handleRef.current = null;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [frame, gl, isRendering]);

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
      <mesh position={[-halfSpan, postHeight / 2, 0]} castShadow>
        <cylinderGeometry args={[0.22, 0.28, postHeight, 8]} />
        <meshLambertMaterial color="#8c5a3c" />
      </mesh>
      <mesh position={[halfSpan, postHeight / 2, 0]} castShadow>
        <cylinderGeometry args={[0.22, 0.28, postHeight, 8]} />
        <meshLambertMaterial color="#8c5a3c" />
      </mesh>
      {/* 橫幅彩旗繩 */}
      <mesh position={[0, postHeight - 0.4, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.07, 0.07, halfSpan * 2, 6]} />
        <meshLambertMaterial color="#f5e6c8" />
      </mesh>
      {flags.map((fl, i) => (
        <mesh key={i} position={[fl.x, fl.y, 0]} rotation={[0, 0, Math.PI]} castShadow>
          <coneGeometry args={[0.48, 1.15, 3]} />
          <meshLambertMaterial color={fl.color} />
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
  const lighting = getLowpolyWeatherLighting(weather);
  const animalHints = useMemo(() => extractAnimalCameraHints(adapted, cameraTrack, fps), [adapted, cameraTrack, fps]);
  const sightline = useMemo(
    () => buildSightlineIndex(adapted, timeline, cameraTrack, fps, riderEvalOpts),
    [adapted, timeline, cameraTrack, fps, riderEvalOpts],
  );
  const roadside = useMemo(
    () => buildRoadsidePlan(adapted, !!mapIndex?.roads.length, mapIndex, animalHints, sightline),
    [adapted, mapIndex, animalHints, sightline],
  );
  const mountainRoad = roadside.mountainRoad!;
  // 山路路段不放市區路燈與人行道行道樹（交由山路護欄、擋土牆與自然山林樹叢呈現）
  const verge = useMemo(
    () =>
      mapIndex?.roads.length && !mountainRoad.hasMountain
        ? vergePlan(mapIndex, adapted, roadside, cameraTrack, sightline)
        : null,
    [mapIndex, adapted, roadside, cameraTrack, mountainRoad.hasMountain, sightline],
  );
  const inShot = sightline.inShot;
  const streetProps = useMemo(
    () =>
      mapIndex?.roads.length
        ? planLowpolyStreetProps(mapIndex, adapted, roadside, cameraTrack, verge, mountainRoad.weightAtDist, sightline)
        : undefined,
    [mapIndex, adapted, roadside, cameraTrack, verge, mountainRoad.weightAtDist, sightline],
  );
  const vignettes = useMemo(
    () =>
      mapIndex?.roads.length && !mountainRoad.isAlpine
        ? buildShotVignettes(adapted, cameraTrack, fps, mountainRoad.hasMountain, mapIndex, roadside.heights.carvedAt)
        : [],
    [mapIndex, adapted, cameraTrack, fps, mountainRoad.hasMountain, mountainRoad.isAlpine, roadside.heights.carvedAt],
  );
  const clampedFrame = Math.max(0, Math.min(cameraTrack.length - 1, frame));
  const cameraPose = cameraTrack[clampedFrame]!;
  const introSeg = timeline.segments.find((s) => s.kind === 'intro')!;
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish')!;
  const introProgress = cameraPose.segment === 'intro' ? frame / Math.max(1, introSeg.durationFrames - 1) : 1;
  const closing = cameraPose.segment === 'ascend' || cameraPose.segment === 'finish';
  const { introCloudOpacity, overviewMix, overviewPalette } = paintedAtmosphere(
    introProgress, cameraPose.heightM, cameraPose.overview,
  );
  const { fogSuppress, landWashMix } = paintedHighAltitudeAtmosphere(
    cameraPose.heightM, closing, overviewPalette,
  );

  const videoMs = (clampedFrame / fps) * 1000;

  const riders = useMemo(
    () => cameraPose.sceneRiders ?? cameraPose.trackingRiders ?? alignPaintedRiders(adapted,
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
      <GpuFrameSync frame={clampedFrame} />

      <hemisphereLight args={[lighting.hemiSkyColor, lighting.hemiGroundColor, lighting.hemiIntensity]} />
      <ambientLight color={lighting.ambientColor} intensity={lighting.ambientIntensity} />
      <SunShadowLight
        mapSize={SHADOW_MAP_SIZE / 2}
        focus={subjectPosition ?? cameraPose.target}
        camHeightM={cameraPose.heightM}
        weather={weather}
      />

      <PaintedEnvironment
        adapted={adapted}
        frame={clampedFrame}
        fps={fps}
        weather={weather}
        sunDirection={PAINTED_SUN_DIRECTION}
        cameraPosition={cameraPose.position}
        cameraTarget={cameraPose.target}
        closing={closing}
        introCloudOpacity={introCloudOpacity}
        overview={cameraPose.overview}
        occupied={verge?.blocked ?? roadside.occupied}
        inShot={inShot}
        grassHeight={mapIndex?.roads.length ? roadside.heights.carvedAt : undefined}
        randomTrees={!mapIndex?.tiles.size}
      />
      <PaintedTerrain
        mapIndex={mapIndex}
        overviewMix={overviewMix}
        overviewPalette={landWashMix}
        fogSuppress={fogSuppress}
        adapted={adapted}
        weather={weather}
        sunDirection={PAINTED_SUN_DIRECTION}
        mountainWeightAtDist={mountainRoad.weightAtDist}
      />
      {(mapIndex || adapted.features.length > 0 || adapted.zones.length > 0) && (
        <PaintedMapLayer
          overviewMix={overviewMix}
          overviewPalette={landWashMix}
          fogSuppress={fogSuppress}
          verge={verge}
          inShot={inShot}
          sightline={sightline}
          clearForMountainSky={mountainRoad.hasMountain ? mountainRoad.clearForMountainSky : undefined}
          mountainWeightAtDist={mountainRoad.weightAtDist}
          streetProps={streetProps}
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
        summitSpotlight={cameraPose.summitSpotlight}
      />
      <PaintedCoastalFeatures
        adapted={adapted}
        frame={clampedFrame}
        fps={fps}
        weather={weather}
        sunDirection={PAINTED_SUN_DIRECTION}
      />
      {/* 茶園與檳榔樹：無地圖山路全段啟用；有真實 OSM 地圖時僅於 OSM 農田／茶園果園區塊啟用，絕不壓路或擋視線 */}
      <PaintedMountainFeatures
        mapIndex={mapIndex}
        sightline={sightline}
        inShot={inShot}
        adapted={adapted}
        weather={weather}
      />
      {mountainRoad.hasMountain && (
        <PaintedMountainRoad plan={mountainRoad} cameraTarget={cameraPose.target} overviewMix={overviewMix} />
      )}
      {finishLocalSec >= 0 && <FinishCelebration3D adapted={adapted} localTimeSec={finishLocalSec} />}

      {riders.map((pose) => (
        <PaintedRider
          key={pose.id}
          pose={pose}
          frame={clampedFrame}
          fps={fps}
          cameraPosition={cameraPose.position}
          route={adapted.route}
        />
      ))}
      <PaintedTraffic
        mapIndex={mapIndex}
        adapted={adapted}
        heightAt={roadside.heights.carvedAt}
        timeSec={clampedFrame / fps}
        frame={clampedFrame}
        fps={fps}
        vignettes={vignettes}
        riders={riders}
        cameraPosition={cameraPose.position}
        cameraTarget={cameraPose.target}
        subjectPosition={subjectPosition}
        overview={cameraPose.summitSpotlight ? 1 : cameraPose.overview}
      />
    </>
  );
}
