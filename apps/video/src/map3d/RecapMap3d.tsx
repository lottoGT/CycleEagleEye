/**
 * 3D 地圖版紀念影片（composition id: `recap-map3d`）。
 * 1080×1920、30 fps。資料只吃 @cgel/shared 的 RecapScene 與 RecapMapLayer。
 * - 時間軸是 3D 地圖版自己的等速時間軸（uniformTimeline.ts）：騎乘段每一格，被跟拍對象在路線上前進同樣距離，靜止自然被跳過；
 *   3D 場景掛載 0..finishEndFrame，之後直接切到 2D 片尾卡（含版權）。儀表板時速與功率是活動時間前 3 秒的平均。
 * - 公版：鏡頭與發光軌跡跟領騎人（沒指定就跟主集團最前面）；個人版（riderId）：整段改跟這位車手。
 * - 疊層（T-30-02）：左上車手排行榜（逐格預先規劃名次與列位置）、右上小地圖與所在行政區（RecapScene.areas）。
 * - 配色依該影片時刻、追蹤對象位置的太陽高度平滑混合（白天 → 黃昏 → 夜景）。
 */
import type { RecapMapLayer, RecapScene } from '@cgel/shared';
import { ThreeCanvas } from '@remotion/three';
import { useMemo } from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame, usePixelDensity, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { YANGMINGSHAN_SCENE_FIXTURE } from '../painted/fixtures/yangmingshanScene.js';
import { adaptMap3dScene, boardRiderAt } from './raceProgress.js';
import { computeDroneCameraTrack, DRONE_PRESET_MAP3D, type DronePreset } from '../shared/droneCamera.js';
import { buildLocalRiderTrails, resolveRetainedTrailRiderId } from './cometTrails.js';
import { makeHeightAt } from './geometry.js';
import { districtAtFrame } from './districts.js';
import { boardRowCount, planLeaderboard } from './leaderboard.js';
import { buildStatCells, Map3dOverlays, Map3dOutroCard, planStatsScale } from './Map3dOverlays.js';
import { buildOverlayPlan } from './overlayPlan.js';
import { bridgePlateAt } from './bridgePlates.js';
import { Map3dWorld } from './Map3dWorld.js';
import { moonPosition } from './moon.js';
import { evaluateLook, localToLatLng, sunPosition } from './sun.js';
import { buildMapWorldIndex } from './world.js';
import { evaluateMap3dRidersAtVideoMs } from './riderStates.js';
import { buildMap3dTimeline } from './uniformTimeline.js';

export interface RecapMap3dProps {
  scene: RecapScene;
  map: RecapMapLayer;
  privacyEndpointM?: number;
  /** 公版：RideEvent.leaderRiderId；沒指定為 null */
  leaderRiderId?: string | null;
  /** 個人版：鏡頭與發光軌跡跟這位車手；公版為 null */
  riderId?: string | null;
  /**
   * 只給對照與量測用（T-20261201-03：同一格換不同俯角截圖）：覆蓋鏡頭俯角與車手的畫面位置。
   * 正式影片工作（server compose-worker）不傳，用 DRONE_PRESET_MAP3D。
   */
  cameraOverride?: Partial<Pick<DronePreset, 'pitchDeg' | 'pitchMinDeg' | 'pitchMaxDeg' | 'subjectNdcY'>>;
}

export const EMPTY_MAP_LAYER: RecapMapLayer = { buildings: [], areas: [], roads: [], truncated: false, attributions: [] };

export const defaultRecapMap3dProps: RecapMap3dProps = {
  scene: YANGMINGSHAN_SCENE_FIXTURE,
  map: EMPTY_MAP_LAYER,
  leaderRiderId: null,
  riderId: null,
};

/** composition 總格數（3D 段 + 片尾），給 Root 的 calculateMetadata 用 */
export function map3dTotalFrames(props: RecapMap3dProps, fps: number): number {
  const leader = props.riderId ?? props.leaderRiderId ?? null;
  const freeRide = Array.isArray(props.map?.riderTrails);
  const adapted = adaptMap3dScene(props.scene, leader, freeRide);
  const timeline = buildMap3dTimeline(props.scene, fps, adapted, { leaderRiderId: leader, riderId: props.riderId ?? null, freeRide, privacyEndpointM: props.privacyEndpointM });
  return timeline.totalFrames;
}

export function RecapMap3d(props: RecapMap3dProps) {
  const scene = props.scene ?? YANGMINGSHAN_SCENE_FIXTURE;
  const map = props.map ?? EMPTY_MAP_LAYER;
  const riderId = props.riderId ?? null;
  const leaderRiderId = riderId ?? props.leaderRiderId ?? null;
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  // 渲染時等於 renderMedia 的 scale（720p＝2/3），WebGL 備份點陣跟著縮小；預覽時是裝置像素比
  const pixelDensity = usePixelDensity();

  const isFreeRide = Array.isArray(map.riderTrails);
  const adapted = useMemo(() => adaptMap3dScene(scene, leaderRiderId, isFreeRide), [scene, leaderRiderId, isFreeRide]);
  const timeline = useMemo(
    () => buildMap3dTimeline(scene, fps, adapted, { leaderRiderId, riderId, freeRide: isFreeRide, privacyEndpointM: props.privacyEndpointM }),
    [scene, fps, adapted, leaderRiderId, riderId, isFreeRide, props.privacyEndpointM],
  );
  const heightAt = useMemo(
    () => makeHeightAt({ near: adapted.nearTerrain, mid: adapted.midTerrain, far: adapted.farTerrain }),
    [adapted],
  );
  const localTrails = useMemo(
    () => (isFreeRide && map.riderTrails ? buildLocalRiderTrails(map.riderTrails, scene.riders, adapted) : undefined),
    [isFreeRide, map.riderTrails, scene.riders, adapted],
  );
  const localTrailsById = useMemo(
    () => (localTrails ? new Map(localTrails.map((t) => [t.riderId, t])) : undefined),
    [localTrails],
  );
  // 決定哪一位車手騎過的軌跡保留在地圖與小地圖上：團體版＝領騎者（沒有則騎最遠者）；個人版＝主角
  const retainedTrailRiderId = useMemo(() => {
    const riderDists =
      isFreeRide && localTrails
        ? localTrails.map((t) => ({ id: t.riderId, maxDistM: t.totalDistM }))
        : adapted.riders.map((t) => {
            let maxDistM = 0;
            for (const p of t.points) if (p.distM > maxDistM) maxDistM = p.distM;
            return { id: t.riderId, maxDistM };
          });
    return resolveRetainedTrailRiderId({
      riderId,
      leaderRiderId: props.leaderRiderId ?? null,
      riders: riderDists,
    });
  }, [isFreeRide, localTrails, adapted.riders, riderId, props.leaderRiderId]);
  const riderEvalOpts = useMemo(
    () => (localTrailsById ? { localTrailsById, heightAt } : undefined),
    [localTrailsById, heightAt],
  );
  const cameraOverride = props.cameraOverride;
  const frames = useMemo(
    () =>
      computeDroneCameraTrack(adapted, timeline, {
        riderId,
        heightAt,
        preset: cameraOverride ? { ...DRONE_PRESET_MAP3D, ...cameraOverride } : DRONE_PRESET_MAP3D,
        ...(isFreeRide && riderEvalOpts
          ? {
              freeRide: true,
              evaluateRiders: (videoMs: number) => evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, 1, riderEvalOpts),
            }
          : {}),
      }),
    [adapted, timeline, riderId, heightAt, cameraOverride, isFreeRide, riderEvalOpts],
  );
  const index = useMemo(() => buildMapWorldIndex(map, adapted), [map, adapted]);
  const personalName = riderId ? scene.riders.find((r) => r.id === riderId)?.name ?? null : null;

  // 每一格的車手狀態（地名規劃與排行榜規劃共用，逐格只算一次）
  const ridersAtFrame = useMemo(() => {
    const cache = new Map<number, ReturnType<typeof evaluateMap3dRidersAtVideoMs>>();
    return (f: number) => {
      let rs = cache.get(f);
      if (!rs) {
        rs = evaluateMap3dRidersAtVideoMs(adapted, timeline, (f / fps) * 1000, 1, riderEvalOpts);
        cache.set(f, rs);
      }
      return rs;
    };
  }, [adapted, timeline, fps, riderEvalOpts]);
  const subjectIdAt = (f: number) => frames[Math.min(frames.length - 1, Math.max(0, f))]!.subjectId;

  // 排行榜：騎乘途中固定列數（最多 6 列）不換頁、主角固定可見；終點畫面拉遠時開始每頁 2 秒翻頁（最多 30 人）
  const boardMode = scene.riders.length >= 2;
  const finishSeg = timeline.segments.find((s) => s.kind === 'finish');
  const finishStartFrame = finishSeg?.startFrame ?? timeline.finishEndFrame;
  const { standings } = timeline;
  const boardPlan = useMemo(() => {
    if (!boardMode) return null;
    return planLeaderboard({
      fromFrame: 0,
      toFrame: timeline.finishEndFrame,
      fps,
      personalRiderId: riderId,
      finishStartFrame,
      ridersAt: (f) => {
        const nowMs = timeline.activityTimeAtVideoMs((f / fps) * 1000);
        const riders = ridersAtFrame(f).map(r => boardRiderAt(standings.get(r.id)!, nowMs, r.active, f >= finishStartFrame));
        return { riders, subjectId: subjectIdAt(f) };
      },
    });
  }, [boardMode, standings, timeline, fps, frames, ridersAtFrame, riderId, finishStartFrame]);

  // 數據列字級倍率：整支影片固定（取每一格放得下的最小倍率）
  const statsScale = useMemo(() => {
    const introEnd = timeline.segments.find((s) => s.kind === 'intro')?.endFrame ?? 0;
    return planStatsScale({
      fromFrame: introEnd,
      toFrame: timeline.finishEndFrame,
      width,
      cellsAt: (f) => {
        const sid = subjectIdAt(f);
        const subject = ridersAtFrame(f).find((r) => r.id === sid) ?? null;
        const actT = timeline.activityTimeAtVideoMs((f / fps) * 1000);
        const startRef = timeline.activityStartMs;
        const endRef = timeline.activityEndMs;
        const elapsedMs = Math.min(Math.max(0, actT - startRef), Math.max(0, endRef - startRef));
        return buildStatCells({ subject, hasElevation: adapted.hasElevation, elapsedMs });
      },
    });
  }, [adapted, timeline, fps, width, frames, ridersAtFrame]);

  // 地名與路名牌：整段預先排程哪一格顯示哪些（逐格獨立渲染，不能靠上一格的狀態）。每個標籤完整可讀 ≥ 2.5 秒（T-30-05）
  const overlayPlan = useMemo(
    () => buildOverlayPlan({ scene, map, adapted, timeline, frames, heightAt, ridersAt: ridersAtFrame, subjectIdAt, fps, width, height }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scene, map, adapted, timeline, frames, heightAt, ridersAtFrame, fps, width, height],
  );
  const { labelCandidates, roadSigns } = overlayPlan;

  const sceneFrame = Math.min(frame, timeline.finishEndFrame - 1);
  const cam = frames[Math.max(0, Math.min(frames.length - 1, sceneFrame))]!;
  const videoMs = (sceneFrame / fps) * 1000;
  const riders = useMemo(() => evaluateMap3dRidersAtVideoMs(adapted, timeline, videoMs, 1, riderEvalOpts), [adapted, timeline, videoMs, riderEvalOpts]);
  const board = boardPlan ? boardPlan[Math.min(boardPlan.length - 1, sceneFrame)] ?? null : null;
  // 所在行政區：依被跟拍對象的里程查 scene.areas（舊場景沒有 areas 就不顯示，不用 places 去猜）
  const district = districtAtFrame({ areas: scene.areas, distAt: (f) => frames[Math.min(frames.length - 1, Math.max(0, f))]!.subjectDistM, frame: sceneFrame });
  const actT = timeline.activityTimeAtVideoMs(videoMs);
  const look = useMemo(() => {
    const ll = localToLatLng(cam.base[0], cam.base[2], adapted);
    const sun = sunPosition(ll.lat, ll.lng, actT);
    return evaluateLook(sun.altDeg, sun.azDeg, moonPosition(ll.lat, ll.lng, actT));
  }, [cam.base, adapted, actT]);

  const subject = riders.find((r) => r.id === cam.subjectId) ?? null;
  const finishLocalSec = finishSeg && sceneFrame >= finishSeg.startFrame ? (sceneFrame - finishSeg.startFrame) / fps : -1;
  const outroFrames = timeline.totalFrames - timeline.finishEndFrame;

  return (
    <AbsoluteFill style={{ background: '#0b0d26' }}>
      <Sequence from={0} durationInFrames={timeline.finishEndFrame}>
        <AbsoluteFill>
          <ThreeCanvas
            width={width}
            height={height}
            dpr={pixelDensity}
            camera={{ fov: cam.fov, near: 1, far: 9000 }}
            gl={{
              antialias: true,
              powerPreference: 'high-performance',
              toneMapping: THREE.NoToneMapping,
              outputColorSpace: THREE.SRGBColorSpace,
            }}
          >
            <Map3dWorld
              index={index}
              adapted={adapted}
              heightAt={heightAt}
              cam={cam}
              look={look}
              frame={sceneFrame}
              fps={fps}
              riders={riders}
              headDistM={subject ? subject.distM : null}
              finishLocalSec={finishLocalSec}
              overview={map.overview}
              localTrails={localTrails}
              focusRiderId={riderId}
              retainedTrailRiderId={retainedTrailRiderId}
            />
          </ThreeCanvas>
          <Map3dOverlays
            scene={scene}
            adapted={adapted}
            timeline={timeline}
            cam={cam}
            riders={riders}
            heightAt={heightAt}
            frame={sceneFrame}
            width={width}
            height={height}
            personalName={personalName}
            labelCandidates={labelCandidates}
            plannedLabels={overlayPlan.labels[sceneFrame - overlayPlan.fromFrame] ?? []}
            roadSigns={roadSigns}
            plannedRoadSigns={overlayPlan.roads[sceneFrame - overlayPlan.fromFrame] ?? []}
            overviewPlaces={overlayPlan.overviewPlaces}
            bridgePlate={bridgePlateAt(overlayPlan.bridgePlates, sceneFrame, fps)}
            board={board}
            standings={standings}
            statsScale={statsScale}
            district={district}
            localTrails={localTrails}
            focusRiderId={riderId}
            retainedTrailRiderId={retainedTrailRiderId}
          />
        </AbsoluteFill>
      </Sequence>
      <Sequence from={timeline.finishEndFrame} durationInFrames={outroFrames}>
        <Map3dOutroCard scene={scene} mapAttributions={map.attributions} durationFrames={outroFrames} frame={Math.max(0, frame - timeline.finishEndFrame)} />
      </Sequence>
    </AbsoluteFill>
  );
}
