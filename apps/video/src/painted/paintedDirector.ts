/**
 * 手繪版的鏡頭：用共用的空拍機鏡頭（`shared/droneCamera.ts`，與 3D 地圖版同一份規則），
 * 支援領騎人／個人跟拍、無路線自由騎真實軌跡與全隊入鏡，並加上手繪版畫面需要的欄位
 * （追蹤對象的累計里程與爬升給右下彗星軌跡、片頭車手淡入）。
 */
import { makeHeightAt } from '../map3d/geometry.js';
import {
  computeDroneCameraTrack,
  DRONE_PRESET_PAINTED,
  type DroneCameraFrame,
  type DronePreset,
} from '../shared/droneCamera.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import type { PaintedTimeline } from './types.js';

export interface PaintedCameraFrame
  extends Pick<
    DroneCameraFrame,
    'frame' | 'segment' | 'position' | 'target' | 'fov' | 'yaw' | 'heightM' | 'pitchDeg' | 'subjectId'
  > {
  /** 實際攝影機視線水平偏航角 atan2(target.x - pos.x, target.z - pos.z) */
  viewYaw: number;
  /** 追蹤對象的累計里程與累計爬升（供右下彗星軌跡與內部參考） */
  pelotonDistM: number;
  pelotonGainM: number;
  pelotonEleM: number;
  /** 片頭車手淡入透明度 [0, 1] */
  introRiderAlpha: number;
}

export interface PaintedCameraOptions {
  /** 個人版跟拍車手；公版為 null */
  riderId?: string | null;
  heightAt?: (x: number, z: number) => number;
  preset?: DronePreset;
  freeRide?: boolean;
  evaluateRiders?: (videoMs: number) => PaintedRiderState[];
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** 計算整個 3D 段落（intro + ride + ascend + finish）的逐格鏡頭軌跡（純函式） */
export function computePaintedCameraTrack(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  opts: PaintedCameraOptions = {},
): PaintedCameraFrame[] {
  const heightAt =
    opts.heightAt ??
    makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain });
  const drone = computeDroneCameraTrack(adapted, timeline, {
    riderId: opts.riderId ?? null,
    heightAt,
    preset: opts.preset ?? DRONE_PRESET_PAINTED,
    ...(opts.freeRide && opts.evaluateRiders
      ? { freeRide: true, evaluateRiders: opts.evaluateRiders }
      : {}),
  });
  const introSeg = timeline.segments.find((s) => s.kind === 'intro')!;
  const introDenom = Math.max(1, introSeg.endFrame);
  const lastRoute = adapted.route[adapted.route.length - 1]!;
  return drone.map((d) => {
    const dist = Math.max(0, Math.min(adapted.totalRouteDistM, d.subjectDistM));
    const finish = d.segment === 'finish';
    const s = finish ? null : sampleRouteAtDistance(adapted.route, dist, PAINTED_ROUTE_TANGENT_WINDOW_M);
    return {
      frame: d.frame,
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
      pelotonGainM: finish ? adapted.totalRouteGainM : adapted.hasElevation ? s!.totalGainM : 0,
      pelotonEleM: finish ? lastRoute.eleM : s!.eleM,
      introRiderAlpha: d.segment === 'intro' ? smoothstep01((d.frame / introDenom - 0.58) / 0.28) : 1,
    };
  });
}
