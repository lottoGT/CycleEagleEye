import { RECAP_VIDEO_FPS, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '@cgel/shared';
import { Composition } from 'remotion';
import {
  ASSET_GALLERY_TOTAL_FRAMES,
  AssetGalleryBuildings,
  COMPOSITION_ASSET_GALLERY_BUILDINGS,
  defaultAssetGalleryBuildingsProps,
} from './painted/assets/buildings/AssetGalleryBuildings.js';
import {
  COMPOSITION_RECAP_PAINTED,
  COMPOSITION_RECAP_PERSONAL,
} from './painted/constants.js';
import {
  ANIMAL_GALLERY_TOTAL_FRAMES,
  AnimalGalleryPreview,
  COMPOSITION_ASSET_GALLERY_ANIMALS,
} from './painted/assets/animals/AnimalGalleryPreview.js';
import {
  ASSET_SHEET_TOTAL_FRAMES,
  COMPOSITION_PAINTED_ASSET_SHEET,
  LowpolyAssetSheet,
} from './painted/LowpolyAssetSheet.js';
import {
  COMPOSITION_PAINTED_VIOLATIONS_SHEET,
  LowpolyViolationsSheet,
  VIOLATIONS_SHEET_TOTAL_FRAMES,
} from './painted/LowpolyViolationsSheet.js';
import { defaultRecapPaintedProps, RecapPainted } from './painted/RecapPainted.js';
import { defaultRecapPersonalProps, RecapPersonal } from './painted/RecapPersonal.js';
import { buildPaintedTimeline, buildPersonalPhotoPlan } from './painted/timeline.js';
import type { RecapPaintedProps, RecapPersonalProps } from './painted/types.js';
import { buildLocalRiderTrails } from './map3d/cometTrails.js';
import { adaptMap3dScene } from './map3d/raceProgress.js';
import { COMPOSITION_RECAP_MAP3D } from './map3d/constants.js';
import { defaultRecapMap3dProps, map3dTotalFrames, RecapMap3d, type RecapMap3dProps } from './map3d/RecapMap3d.js';
import { FULL_PROTOTYPE_FRAMES } from './toon/routeMath.js';
import { ToonPrototype, defaultToonProps } from './toon/ToonPrototype.js';
import type { ToonPrototypeProps } from './toon/types.js';
import { Realistic3DComposition } from './realistic3d/Realistic3DPrototype.js';
import { StickmanGallery } from './tutorial/StickmanGallery.js';
import { CharacterLineup, COMPOSITION_V1_CHARACTERS, LINEUP_FRAMES } from './tutorial/characters/CharacterLineup.js';
import { COMPOSITION_V1_PROTO } from './tutorial/v1proto/constants.js';
import { calculateV1PrototypeMetadata, defaultV1PrototypeProps, V1Prototype } from './tutorial/v1proto/V1Prototype.js';
import { TUTORIAL_SCRIPTS, tutorialCompositionId } from './tutorial/scripts/index.js';
import { calculateTutorialMetadata, defaultTutorialProps, TutorialVideo } from './tutorial/TutorialVideo.js';
import { TUTORIAL_FPS, TUTORIAL_HEIGHT, TUTORIAL_WIDTH } from './tutorial/timing.js';
import {
  calculateV2Metadata,
  COMPOSITION_V2_ARCH,
  COMPOSITION_V2_INSTALL,
  defaultV2Props,
  V2ArchitectureStill,
  V2Movie,
} from './tutorial/v2/V2Video.js';

/** 影片模板的 composition id（apps/server 的渲染子行程用這個名稱選取） */
export const COMPOSITION_TOON_PROTOTYPE = 'toon-prototype';
export { COMPOSITION_RECAP_MAP3D, COMPOSITION_RECAP_PAINTED, COMPOSITION_RECAP_PERSONAL };

const defaultPaintedFrames = buildPaintedTimeline(defaultRecapPaintedProps.scene).totalFrames;
const defaultPersonalFrames = buildPersonalPhotoPlan(
  defaultRecapPersonalProps.timeline,
  defaultRecapPersonalProps.photos,
).outputTotalFrames;

export function RemotionRoot() {
  return (
    <>
      <Composition
        id={COMPOSITION_TOON_PROTOTYPE}
        component={ToonPrototype as never}
        durationInFrames={FULL_PROTOTYPE_FRAMES}
        fps={RECAP_VIDEO_FPS}
        width={RECAP_VIDEO_WIDTH}
        height={RECAP_VIDEO_HEIGHT}
        defaultProps={defaultToonProps as unknown as Record<string, unknown>}
        calculateMetadata={({ props }) => {
          const p = props as unknown as ToonPrototypeProps;
          return { durationInFrames: Math.max(1, p.durationInFrames ?? FULL_PROTOTYPE_FRAMES) };
        }}
      />
      <Composition
        id={COMPOSITION_RECAP_PAINTED}
        component={RecapPainted as never}
        durationInFrames={defaultPaintedFrames}
        fps={RECAP_VIDEO_FPS}
        width={RECAP_VIDEO_WIDTH}
        height={RECAP_VIDEO_HEIGHT}
        defaultProps={defaultRecapPaintedProps as unknown as Record<string, unknown>}
        calculateMetadata={({ props }) => {
          const p = props as unknown as RecapPaintedProps;
          const scene = p.scene ?? defaultRecapPaintedProps.scene;
          const freeRide = Array.isArray(p.map?.riderTrails);
          const leader = p.riderId ?? p.leaderRiderId ?? null;
          const adapted = freeRide ? adaptMap3dScene(scene, leader, true) : undefined;
          const localTrailsById =
            freeRide && p.map?.riderTrails && adapted
              ? new Map(buildLocalRiderTrails(p.map.riderTrails, scene.riders, adapted).map((t) => [t.riderId, t]))
              : undefined;
          const tl = buildPaintedTimeline(scene, RECAP_VIDEO_FPS, adapted, {
            leaderRiderId: p.leaderRiderId ?? null,
            riderId: p.riderId ?? null,
            freeRide,
            privacyEndpointM: p.privacyEndpointM,
            localTrailsById,
          });
          return { durationInFrames: Math.max(1, tl.totalFrames) };
        }}
      />
      <Composition
        id={COMPOSITION_RECAP_PERSONAL}
        component={RecapPersonal as never}
        durationInFrames={defaultPersonalFrames}
        fps={RECAP_VIDEO_FPS}
        width={RECAP_VIDEO_WIDTH}
        height={RECAP_VIDEO_HEIGHT}
        defaultProps={defaultRecapPersonalProps as unknown as Record<string, unknown>}
        calculateMetadata={({ props }) => {
          const p = props as unknown as RecapPersonalProps;
          const timeline = p.timeline ?? defaultRecapPersonalProps.timeline;
          const photos = p.photos ?? defaultRecapPersonalProps.photos;
          const plan = buildPersonalPhotoPlan(timeline, photos);
          return { durationInFrames: Math.max(1, plan.outputTotalFrames) };
        }}
      />
      <Composition
        id={COMPOSITION_RECAP_MAP3D}
        component={RecapMap3d as never}
        durationInFrames={map3dTotalFrames(defaultRecapMap3dProps, RECAP_VIDEO_FPS)}
        fps={RECAP_VIDEO_FPS}
        width={RECAP_VIDEO_WIDTH}
        height={RECAP_VIDEO_HEIGHT}
        defaultProps={defaultRecapMap3dProps as unknown as Record<string, unknown>}
        calculateMetadata={({ props }) => {
          const p = { ...defaultRecapMap3dProps, ...(props as unknown as Partial<RecapMap3dProps>) };
          return { durationInFrames: Math.max(1, map3dTotalFrames(p, RECAP_VIDEO_FPS)) };
        }}
      />
      <Realistic3DComposition />
      <Composition
        id={COMPOSITION_ASSET_GALLERY_BUILDINGS}
        component={AssetGalleryBuildings as never}
        durationInFrames={ASSET_GALLERY_TOTAL_FRAMES}
        fps={RECAP_VIDEO_FPS}
        width={RECAP_VIDEO_WIDTH}
        height={RECAP_VIDEO_HEIGHT}
        defaultProps={defaultAssetGalleryBuildingsProps as unknown as Record<string, unknown>}
      />
      <Composition
        id={COMPOSITION_ASSET_GALLERY_ANIMALS}
        component={AnimalGalleryPreview}
        durationInFrames={ANIMAL_GALLERY_TOTAL_FRAMES}
        fps={RECAP_VIDEO_FPS}
        width={RECAP_VIDEO_WIDTH}
        height={RECAP_VIDEO_HEIGHT}
      />
      <Composition
        id={COMPOSITION_PAINTED_ASSET_SHEET}
        component={LowpolyAssetSheet}
        durationInFrames={ASSET_SHEET_TOTAL_FRAMES}
        fps={RECAP_VIDEO_FPS}
        width={480}
        height={480}
      />
      <Composition
        id={COMPOSITION_PAINTED_VIOLATIONS_SHEET}
        component={LowpolyViolationsSheet}
        durationInFrames={VIOLATIONS_SHEET_TOTAL_FRAMES}
        fps={RECAP_VIDEO_FPS}
        width={640}
        height={480}
      />
      {Object.keys(TUTORIAL_SCRIPTS).map((videoId) => (
        <Composition
          key={videoId}
          id={tutorialCompositionId(videoId)}
          component={TutorialVideo}
          durationInFrames={TUTORIAL_FPS * 90}
          fps={TUTORIAL_FPS}
          width={TUTORIAL_WIDTH}
          height={TUTORIAL_HEIGHT}
          defaultProps={defaultTutorialProps(videoId)}
          calculateMetadata={calculateTutorialMetadata}
        />
      ))}
      <Composition
        id="tutorial-stickman"
        component={StickmanGallery as never}
        durationInFrames={TUTORIAL_FPS * 6}
        fps={TUTORIAL_FPS}
        width={TUTORIAL_WIDTH}
        height={TUTORIAL_HEIGHT}
        defaultProps={{ pose: 'all' }}
      />
      <Composition
        id={COMPOSITION_V1_CHARACTERS}
        component={CharacterLineup}
        durationInFrames={LINEUP_FRAMES}
        fps={TUTORIAL_FPS}
        width={TUTORIAL_WIDTH}
        height={TUTORIAL_HEIGHT}
      />
      <Composition
        id={COMPOSITION_V1_PROTO}
        component={V1Prototype}
        durationInFrames={TUTORIAL_FPS * 22}
        fps={TUTORIAL_FPS}
        width={TUTORIAL_WIDTH}
        height={TUTORIAL_HEIGHT}
        defaultProps={defaultV1PrototypeProps}
        calculateMetadata={calculateV1PrototypeMetadata}
      />
      <Composition
        id={COMPOSITION_V2_INSTALL}
        component={V2Movie}
        durationInFrames={TUTORIAL_FPS * 174}
        fps={TUTORIAL_FPS}
        width={TUTORIAL_WIDTH}
        height={TUTORIAL_HEIGHT}
        defaultProps={defaultV2Props}
        calculateMetadata={calculateV2Metadata}
      />
      <Composition
        id={COMPOSITION_V2_ARCH}
        component={V2ArchitectureStill}
        durationInFrames={1}
        fps={TUTORIAL_FPS}
        width={TUTORIAL_WIDTH}
        height={TUTORIAL_HEIGHT}
      />
    </>
  );
}
