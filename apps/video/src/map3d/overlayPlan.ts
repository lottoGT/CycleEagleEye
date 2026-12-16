/**
 * 世界地名與路名牌的整段排程（RecapMap3d 與量測腳本 analyze-labels.ts 共用同一份，量到的就是影片裡的）。
 * 純函式：輸入已算好的鏡頭軌跡與每格車手狀態，輸出每一格顯示哪些地名與路名牌。
 */
import type { RecapMapLayer, RecapScene } from '@cgel/shared';
import type { AdaptedPaintedScene, PaintedRiderState } from '../painted/sceneAdapter.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import type { DroneCameraFrame } from '../shared/droneCamera.js';
import { boardRowCount } from './leaderboard.js';
import { overviewPlaceMinFrames, overviewStartFrame, planOverviewPlaces, type ChosenOverviewPlace, type OverviewPlaceCandidate } from './overviewPlaces.js';
import { latLngToLocal } from './world.js';
import { buildLabelCandidates, buildRoadSignCandidates, FINISH_BANNER_RECT, planWorldOverlays, type RoadSignCandidate, type WorldLabelCandidate, type WorldOverlayPlan } from './labels.js';
import type { PaintedTimeline } from '../painted/types.js';
import { bridgeCandidatesOf, planBridgePlates, type BridgePlatePlan } from './bridgePlates.js';
import { districtAtFrame, districtStripLayout } from './districts.js';

export interface OverlayPlanInput {
  scene: RecapScene;
  map: Pick<RecapMapLayer, 'labels' | 'overview'>;
  adapted: AdaptedPaintedScene;
  timeline: PaintedTimeline;
  frames: readonly DroneCameraFrame[];
  heightAt: (x: number, z: number) => number;
  ridersAt: (frame: number) => readonly PaintedRiderState[];
  subjectIdAt: (frame: number) => string | null;
  fps: number;
  width: number;
  height: number;
}

/** 終點拉遠看全程時底圖上的縣市鄉鎮名（名單固定，逐格只算位置與透明度） */
export interface OverviewPlacePlan {
  candidates: OverviewPlaceCandidate[];
  /** 選上的候選與名字相對地面點的位置 */
  chosen: ChosenOverviewPlace[];
  /** 名字顯示的畫格區間 [startFrame, endFrame)；沒有俯瞰為 -1 */
  startFrame: number;
  endFrame: number;
}

export interface OverlayPlanResult extends WorldOverlayPlan {
  overviewPlaces: OverviewPlacePlan;
  labelCandidates: WorldLabelCandidate[];
  roadSigns: RoadSignCandidate[];
  /** labels／roads 陣列的第 0 格對應的影片格（片頭結束那一格） */
  fromFrame: number;
  /** 過橋名牌（T-20261202-02 B）：橋不當世界地名，被跟拍對象過橋時畫面下方顯示 */
  bridgePlates: BridgePlatePlan;
  /** 地圖上的橋（server 收的）數量 */
  bridgesFound: number;
}

/** 同一條路約每 10 秒影片重複一次（以騎乘段的平均前進速度換算成里程），限制在 3–25 km */
export function roadSignRepeatEveryM(totalRouteDistM: number, rideSeconds: number): number {
  return Math.min(25_000, Math.max(3_000, (totalRouteDistM / Math.max(1, rideSeconds)) * 10));
}

export function buildOverlayPlan(input: OverlayPlanInput): OverlayPlanResult {
  const { scene, map, adapted, timeline, fps } = input;
  // 橋改由過橋名牌顯示（不和世界地名搶名額，也不會同一個名字出現兩次）
  const labelCandidates = buildLabelCandidates(scene, map.labels?.filter((l) => l.kind !== 'bridge'), adapted);
  const rideSeg = timeline.segments.find((s) => s.kind === 'ride');
  const rideS = rideSeg ? (rideSeg.endFrame - rideSeg.startFrame) / fps : 1;
  const roadSigns = buildRoadSignCandidates(scene.roads, (d) => sampleRouteAtDistance(adapted.route, d, 20), roadSignRepeatEveryM(adapted.totalRouteDistM, rideS));
  const introSeg = timeline.segments.find((s) => s.kind === 'intro');
  // 抵達終點後世界地名與路名牌都淡出（拉遠看全程），所以只排到終點段開始前：每個標籤都在淡出前完整演完
  const finishStart = timeline.segments.find((s) => s.kind === 'finish')?.startFrame ?? timeline.finishEndFrame;
  const fromFrame = introSeg ? introSeg.endFrame : 0;
  const plan = planWorldOverlays({
    extraObstacles: (f) => (f >= finishStart ? [FINISH_BANNER_RECT] : []),
    candidates: labelCandidates,
    roadSigns,
    cameras: input.frames,
    fromFrame,
    toFrame: finishStart,
    ridersAt: (f) => ({ riders: input.ridersAt(f), subjectId: input.subjectIdAt(f) }),
    boardRows: boardRowCount(scene.riders.length),
    districtHeightAt: (f) => {
      const d = districtAtFrame({
        areas: scene.areas,
        distAt: (k) => input.frames[Math.min(input.frames.length - 1, Math.max(0, k))]!.subjectDistM,
        frame: f,
      });
      return d ? districtStripLayout(d.text).heightPx : 0;
    },
    heightAt: input.heightAt,
    width: input.width,
    height: input.height,
    fps,
  });

  const bridges = bridgeCandidatesOf(map.labels);
  const bridgePlates = planBridgePlates({
    bridges,
    subjectDistAt: (f) => input.frames[Math.min(input.frames.length - 1, Math.max(0, f))]!.subjectDistM,
    fromFrame,
    toFrame: finishStart,
    fps,
    captions: timeline.placeTitles,
  });

  // 終點拉遠：底圖上的縣市鄉鎮名
  const ovCandidates: OverviewPlaceCandidate[] = (map.overview?.places ?? []).map((p) => {
    const loc = latLngToLocal(adapted, p.lat, p.lng);
    return { key: `ov:${p.name}`, name: p.name, kind: p.kind, x: loc.x, z: loc.z };
  });
  const ovStart = overviewStartFrame(input.frames, finishStart, timeline.finishEndFrame);
  let chosen: ChosenOverviewPlace[] = [];
  const ovEnd = timeline.finishEndFrame;
  if (ovStart >= 0 && ovCandidates.length > 0 && ovEnd - ovStart >= overviewPlaceMinFrames(fps)) {
    const total = adapted.totalRouteDistM;
    const track = Array.from({ length: 160 }, (_, i) => {
      const s = sampleRouteAtDistance(adapted.route, (total * i) / 159, 20);
      return { x: s.x, y: input.heightAt(s.x, s.z), z: s.z };
    });
    const at = (f: number) => input.frames[Math.min(input.frames.length - 1, f)]!;
    chosen = planOverviewPlaces({
      candidates: ovCandidates,
      cameras: [at(ovStart), at(Math.round((ovStart + ovEnd) / 2)), at(ovEnd - 1)],
      heightAt: input.heightAt,
      track,
      width: input.width,
      height: input.height,
      boardRows: boardRowCount(scene.riders.length),
    });
  }
  return { ...plan, labelCandidates, roadSigns, fromFrame, bridgePlates, bridgesFound: bridges.length, overviewPlaces: { candidates: ovCandidates, chosen, startFrame: chosen.length > 0 ? ovStart : -1, endFrame: ovEnd } };
}
