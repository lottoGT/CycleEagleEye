/** 共用鏡頭提供進度與備援，手繪分鏡獨立處理特寫、集團與正北全景。 */
import { map3dRouteGainAtDist, type EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import type { MapWorldIndex } from '../map3d/world.js';
import { alignPaintedRiders } from './riderMotion.js';
import { paintedFlight } from './closeups.js';
import { makeHeightAt } from '../map3d/geometry.js';
import {
  computeDroneCameraTrack,
  DRONE_PRESET_PAINTED,
  type DroneCameraFrame,
  type DronePreset,
} from '../shared/droneCamera.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import { evaluateSceneRidersAtVideoMs, type AdaptedPaintedScene, type PaintedRiderState } from './sceneAdapter.js';
import { spliceSummitSpotlightsIntoCameraTrack } from './summitCamera.js';
import type { PaintedTimeline, SummitRiderPassing } from './types.js';

export interface SummitSpotlightCameraInfo {
  spotlightIndex: number;
  slotIndex: number;
  name: string | null;
  eleM: number | null;
  anchorDistM: number;
  hasLandmark: boolean;
  riders: readonly SummitRiderPassing[];
  segmentStartFrame: number;
  segmentEndFrame: number;
  slotStartFrame: number;
  slotEndFrame: number;
}

export interface PaintedCameraFrame
  extends Pick<
    DroneCameraFrame,
    'frame' | 'segment' | 'position' | 'target' | 'fov' | 'yaw' | 'heightM' | 'pitchDeg' | 'subjectId'
  > {
  /** 實際攝影機視線水平偏航角 atan2(target.x - pos.x, target.z - pos.z) */
  viewYaw: number;
  closeup?: boolean;
  clock: { hudMs: number; sceneActivityMs: number; cloud: number; tracking: boolean };
  /** 追焦時相機、車手與頭頂標籤共用同一組位置。 */
  trackingRiders?: PaintedRiderState[];
  /** 最終世界位置，含非追焦段與片頭淡入。 */
  sceneRiders?: PaintedRiderState[];
  overview?: number;
  /** 追蹤對象的累計里程與累計爬升（供右下彗星軌跡與內部參考） */
  pelotonDistM: number;
  pelotonGainM: number;
  pelotonEleM: number;
  /** 片頭車手淡入透明度 [0, 1] */
  introRiderAlpha: number;
  /** 若此格屬於坡頂逐人特寫段落，附帶地標／地名／海拔／車手與真實通過時間資訊 */
  summitSpotlight?: SummitSpotlightCameraInfo;
}

export interface PaintedCameraOptions {
  /** 個人版跟拍車手；公版為 null */
  riderId?: string | null;
  heightAt?: (x: number, z: number) => number;
  preset?: DronePreset;
  closeupSpeed?: number;
  mapIndex?: MapWorldIndex | null;
  freeRide?: boolean;
  riderOpts?: EvaluateMap3dRidersOptions;
  evaluateRiders?: (videoMs: number) => PaintedRiderState[];
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** 計算整個 3D 段落（intro + ride + summit spotlights + ascend + finish）的逐格鏡頭軌跡（純函式） */
export function computePaintedCameraTrack(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  opts: PaintedCameraOptions = {},
): PaintedCameraFrame[] {
  const heightAt =
    opts.heightAt ??
    makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const baseTl = timeline.baseTimeline ?? timeline;
  const evaluateBase =
    opts.evaluateRiders && !timeline.summitSpotlights?.length
      ? opts.evaluateRiders
      : (ms: number) => evaluateSceneRidersAtVideoMs(adapted, baseTl, ms);
  const states = Array.from({ length: baseTl.finishEndFrame }, (_, f) =>
    alignPaintedRiders(adapted, evaluateBase((f / baseTl.fps) * 1000), opts.riderOpts?.localTrailsById, opts.mapIndex));
  const drone = computeDroneCameraTrack(adapted, baseTl, {
    riderId: opts.riderId ?? null,
    heightAt,
    preset: opts.preset ?? DRONE_PRESET_PAINTED,
    freeRide: opts.freeRide,
    evaluateRiders: ms => states[Math.round(ms * baseTl.fps / 1000)]!,
  });
  const introSeg = baseTl.segments.find((s) => s.kind === 'intro')!;
  const introDenom = Math.max(1, introSeg.endFrame);
  const lastRoute = adapted.route[adapted.route.length - 1]!;
  const flight = paintedFlight(
    adapted,
    baseTl,
    drone,
    states,
    heightAt,
    opts.riderId ?? null,
    opts.riderOpts,
    opts.closeupSpeed,
    opts.mapIndex,
    timeline.summitSpotlights,
  );
  const baseFrames: PaintedCameraFrame[] = flight.map((d) => {
    const dist = Math.max(0, Math.min(adapted.totalRouteDistM, d.subjectDistM));
    const introRiderAlpha = d.segment === 'intro' ? smoothstep01((d.frame / introDenom - 0.58) / 0.28) : 1;
    const sceneRiders = d.trackingRiders ?? states[d.frame]!.map(r => ({ ...r, opacity: r.opacity * introRiderAlpha }));
    const finish = d.segment === 'finish';
    const s = finish ? null : sampleRouteAtDistance(adapted.route, dist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    return {
      frame: d.frame,
      closeup: d.closeup,
      clock: d.clock,
      trackingRiders: d.trackingRiders,
      overview: d.overview ?? 0,
      segment: d.segment,
      position: d.position,
      target: d.target,
      fov: d.fov,
      yaw: d.yaw,
      heightM: d.heightM,
      pitchDeg: d.pitchDeg,
      subjectId: d.subjectId,
      viewYaw: Math.atan2(d.target[0] - d.position[0], d.target[2] - d.position[2]),
      pelotonDistM: finish ? adapted.totalRouteDistM : dist,
      pelotonGainM: finish
        ? map3dRouteGainAtDist(adapted, adapted.totalRouteDistM)
        : adapted.hasElevation
          ? map3dRouteGainAtDist(adapted, dist)
          : 0,
      pelotonEleM: finish ? lastRoute.eleM : s!.eleM,
      introRiderAlpha, sceneRiders,
    };
  });

  if (!timeline.summitSpotlights?.length) return baseFrames;

  const spliced = spliceSummitSpotlightsIntoCameraTrack(adapted, timeline, baseFrames, heightAt, {
    riderOpts: opts.riderOpts,
    mapIndex: opts.mapIndex,
    closeupSpeed: opts.closeupSpeed,
  });

  // 若呼叫端（例如測試）提供 evaluateRiders，以輸出格數通知一次維持介面一致
  if (opts.evaluateRiders) {
    for (let f = 0; f < spliced.length; f++) {
      opts.evaluateRiders((f / timeline.fps) * 1000);
    }
  }
  return spliced;
}
