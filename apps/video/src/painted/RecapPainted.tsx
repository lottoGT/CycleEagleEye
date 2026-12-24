/**
 * 團騎紀念片公版主模板（composition id: `recap-painted`）。
 * 1080×1920、30 fps，資料只吃 @cgel/shared 的 `RecapScene` 契約。
 * 3D 場景僅在片頭墜落、騎乘段、接近終點升空與終點慶祝期間掛載（0..finishEndFrame），
 * 排行榜與片尾段直接切換為 2D 手繪分享卡片以大幅節省渲染時間。
 */
import { ThreeCanvas } from '@remotion/three';
import { useMemo } from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { ToonWeatherOverlay } from '../toon/ToonWeatherOverlay.js';
import { getWeatherPalette } from '../toon/weatherMath.js';
import { YANGMINGSHAN_SCENE_FIXTURE } from './fixtures/yangmingshanScene.js';
import {
  EnduranceBoardCard,
  KomBoardCard,
  MarkerBoardCard,
  PaintedOutroCard,
  PowerBoardCard,
} from './PaintedBoards.js';
import { paintedRoadScene } from './riderMotion.js';
import { computePaintedCameraTrack } from './paintedDirector.js';
import { computeSampleReelTrack } from './sampleReel.js';
import { PaintedOverlays } from './PaintedOverlays.js';
import { PaintedScene3D } from './PaintedScene3D.js';
import { buildLocalRiderTrails } from '../map3d/cometTrails.js';
import { makeHeightAt } from '../map3d/geometry.js';
import { adaptMap3dScene } from '../map3d/raceProgress.js';
import { evaluateMap3dRidersAtVideoMs } from '../map3d/riderStates.js';
import { buildMapWorldIndex } from '../map3d/world.js';
import { buildPaintedTimeline } from './timeline.js';
import type { EffectiveWeatherKind, RecapPaintedProps } from './types.js';

export const defaultRecapPaintedProps: RecapPaintedProps = {
  scene: YANGMINGSHAN_SCENE_FIXTURE,
};

export function RecapPainted(props: RecapPaintedProps) {
  const scene = props.scene ?? YANGMINGSHAN_SCENE_FIXTURE;
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();

  // weather 為 null 時預設晴天
  const weather: EffectiveWeatherKind = scene.weather?.kind ?? 'sunny';
  const palette = getWeatherPalette(weather);

  const riderId = props.riderId ?? null;
  const leaderRiderId = riderId ?? props.leaderRiderId ?? null;
  const mapLayer = props.map ?? null;
  const isFreeRide = Array.isArray(mapLayer?.riderTrails);
  const adapted = useMemo(
    () => paintedRoadScene(adaptMap3dScene(scene, leaderRiderId, isFreeRide)),
    [scene, leaderRiderId, isFreeRide],
  );
  const localTrailsById = useMemo(() => {
    if (!isFreeRide || !mapLayer?.riderTrails) return undefined;
    const trails = buildLocalRiderTrails(mapLayer.riderTrails, scene.riders, adapted);
    return new Map(trails.map((t) => [t.riderId, t]));
  }, [isFreeRide, mapLayer?.riderTrails, scene.riders, adapted]);
  const timeline = useMemo(
    () =>
      buildPaintedTimeline(scene, fps, adapted, {
        leaderRiderId,
        riderId,
        freeRide: isFreeRide,
        privacyEndpointM: props.privacyEndpointM,
        localTrailsById,
      }),
    [scene, fps, adapted, leaderRiderId, riderId, isFreeRide, props.privacyEndpointM, localTrailsById],
  );
  const heightAt = useMemo(
    () => makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain }),
    [adapted],
  );
  const riderEvalOpts = useMemo(
    () => (localTrailsById ? { localTrailsById, heightAt } : undefined),
    [localTrailsById, heightAt],
  );
  const mapIndex = useMemo(() => {
    if (!mapLayer) return null;
    const index = buildMapWorldIndex(mapLayer, adapted);
    mapLayer.roads.forEach((road, i) => {
      if ('oneway' in road) Object.assign(index.roads[i]!, { oneway: road.oneway });
    });
    return index;
  }, [mapLayer, adapted]);
  const cameraTrack = useMemo(() => {
    const base = computePaintedCameraTrack(adapted, timeline, {
      riderId,
      heightAt,
      mapIndex,
      closeupSpeed: props.closeupSpeed,
      ...(isFreeRide && riderEvalOpts
        ? {
            freeRide: true,
            riderOpts: riderEvalOpts,
            evaluateRiders: (videoMs: number) =>
              evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, 1, riderEvalOpts),
          }
        : {}),
    });
    if (!props.sampleReel) return base;
    const cfg = typeof props.sampleReel === 'object' ? props.sampleReel : {};
    return computeSampleReelTrack(adapted, timeline, base, heightAt, mapIndex, {
      ...cfg,
      closeupSpeed: cfg.closeupSpeed ?? props.closeupSpeed,
    }, riderEvalOpts).track;
  }, [adapted, timeline, riderId, heightAt, isFreeRide, riderEvalOpts, mapIndex, props.closeupSpeed, props.sampleReel]);

  const komSeg = timeline.segments.find((s) => s.kind === 'board-kom');
  const markerSegs = timeline.segments.filter((s) => s.kind === 'board-marker');
  const powerSeg = timeline.segments.find((s) => s.kind === 'board-power')!;
  const enduranceSeg = timeline.segments.find((s) => s.kind === 'board-endurance')!;
  const outroSeg = timeline.segments.find((s) => s.kind === 'outro')!;

  return (
    <AbsoluteFill style={{ background: palette.skyMid }}>
      {/* 3D 段落（片頭墜落 → 騎乘＋特寫 → 接近終點升空 → 終點慶祝） */}
      <Sequence from={0} durationInFrames={timeline.finishEndFrame}>
        <AbsoluteFill>
          <ThreeCanvas
            width={width}
            height={height}
            dpr={1}
            shadows
            camera={{ fov: 52, near: 0.6, far: 35000 }}
            gl={{
              antialias: true,
              powerPreference: 'high-performance',
              toneMapping: THREE.NoToneMapping,
              outputColorSpace: THREE.SRGBColorSpace,
            }}
          >
            <PaintedScene3D
              adapted={adapted}
              timeline={timeline}
              cameraTrack={cameraTrack}
              frame={frame}
              fps={fps}
              weather={weather}
              mapIndex={mapIndex}
              mapLabels={mapLayer?.labels}
              riderEvalOpts={riderEvalOpts}
            />
          </ThreeCanvas>

          <ToonWeatherOverlay
            weather={weather}
            frame={frame}
            fps={fps}
            width={width}
            height={height}
          />

          <PaintedOverlays
            scene={scene}
            adapted={adapted}
            timeline={timeline}
            cameraTrack={cameraTrack}
            frame={frame}
            fps={fps}
            width={width}
            height={height}
            mapIndex={mapIndex}
            syncHudToTracking={Boolean(props.sampleReel)}
            riderEvalOpts={riderEvalOpts}
          />
        </AbsoluteFill>
      </Sequence>

      {/* 排行榜：登山王（kom 為 null 時整段不出現） */}
      {komSeg && scene.boards.kom && (
        <Sequence from={komSeg.startFrame} durationInFrames={komSeg.durationFrames}>
          <KomBoardCard scene={scene} kom={scene.boards.kom} durationFrames={komSeg.durationFrames} />
        </Sequence>
      )}

      {/* 排行榜：主辦人指定的登山王／衝刺站點榜（沒有站點時不出現） */}
      {markerSegs.map((seg) => {
        const board = seg.markerIndex !== undefined ? scene.boards.markers?.[seg.markerIndex] : undefined;
        if (!board) return null;
        return (
          <Sequence key={`marker-${board.markerId}-${seg.startFrame}`} from={seg.startFrame} durationInFrames={seg.durationFrames}>
            <MarkerBoardCard scene={scene} board={board} durationFrames={seg.durationFrames} />
          </Sequence>
        );
      })}

      {/* 排行榜：功率榜（CP20 / CP10 / CP5 / CP1） */}
      <Sequence from={powerSeg.startFrame} durationInFrames={powerSeg.durationFrames}>
        <PowerBoardCard scene={scene} durationFrames={powerSeg.durationFrames} />
      </Sequence>

      {/* 排行榜：耐力榜 */}
      <Sequence from={enduranceSeg.startFrame} durationInFrames={enduranceSeg.durationFrames}>
        <EnduranceBoardCard scene={scene} durationFrames={enduranceSeg.durationFrames} />
      </Sequence>

      {/* 片尾：CycleEagleEye 與 attributions */}
      <Sequence from={outroSeg.startFrame} durationInFrames={outroSeg.durationFrames}>
        <PaintedOutroCard scene={scene} durationFrames={outroSeg.durationFrames} mapAttributions={mapLayer?.attributions ?? []} />
      </Sequence>
    </AbsoluteFill>
  );
}
