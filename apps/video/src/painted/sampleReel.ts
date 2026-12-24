/**
 * 低多邊形街景 12 秒樣片（360 格 @ 30fps）三鏡頭分鏡軌道：
 * - Shot 1（0–5 秒，150 格）：車後低角度（仿 target-style.png / camera-motion.png 低位跟車，帶出街道、行道樹、建築與藍天白雲）
 * - Shot 2（5–9 秒，120 格）：側面平移（仿 camera-motion.png 老街橫移，車手側影配米色騎樓建築、招牌與街道物件）
 * - Shot 3（9–12 秒，90 格）：斜上方看街區（高空斜角俯瞰街區、屋頂女兒牆水塔、建築與路樹投射陰影與完整集團）
 * 維持特寫倍率 5×（受 100 km/h 等效上限約束）、正常 HUD 與時間軸。
 */
import type { EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { latLngToLocal, type MapWorldIndex } from '../map3d/world.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { getAsset } from './assets/registry.js';
import { classifyRoadSides } from './mountainRoad.js';
import { PAINTED_CLOSEUP_SPEED, shotSpeed } from './closeups.js';
import { PAINTED_ROAD_HALF_WIDTH_M, PAINTED_ROUTE_TANGENT_WINDOW_M } from './constants.js';
import type { PaintedCameraFrame } from './paintedDirector.js';
import { sampleTrackingShot } from './riderMotion.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import type { PaintedTimeline } from './types.js';

export const SAMPLE_SHOT1_FRAMES = 150; // 5.0 s 車後低角度
export const SAMPLE_SHOT2_FRAMES = 120; // 4.0 s 側面平移
export const SAMPLE_SHOT3_FRAMES = 90;  // 3.0 s 斜上方看街區
export const SAMPLE_TOTAL_FRAMES = SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES + SAMPLE_SHOT3_FRAMES; // 360 格 = 12.0 s

export interface SampleReelConfig {
  /** 指定樣片起始里程（公尺）；未指定時自動挑選鄰近建物最密集的路段 */
  startDistM?: number;
  /** 特寫速度倍率（預設 5×） */
  closeupSpeed?: number;
}

/** 掃描路線並找出鄰近 OSM 建物最密集且臨街距離最近的起點里程，並決定哪一側是市區建築側 */
export function pickUrbanSampleSegment(
  adapted: AdaptedPaintedScene,
  mapIndex: MapWorldIndex | null,
  overrideStartDistM?: number,
  heightAt?: (x: number, z: number) => number,
): { startDistM: number; buildingSide: 1 | -1 } {
  const maxStart = Math.max(80, adapted.totalRouteDistM - 380);
  const maxOverrideStart = Math.max(80, adapted.totalRouteDistM - 80);
  const defaultDist = Math.min(maxStart, Math.max(80, adapted.totalRouteDistM * 0.28));

  const fallbackSide = (distM: number): 1 | -1 => {
    // 若附近有專屬地標（例如武嶺碑），鏡頭優先從對側朝向地標拍攝
    const lm = adapted.features.find((f) => f.assetId && Math.abs(f.distM - distM) < 160);
    if (lm) return lm.sideM >= 0 ? 1 : -1;
    if (heightAt) {
      // 山路無建物時：以地勢較高的山壁側作為「前景背景側」，鏡頭自動擺在下坡山谷側往山壁與彎道拍
      return classifyRoadSides(adapted.route, distM, heightAt).uphillSide;
    }
    return 1;
  };

  if (!mapIndex?.buildings.length) {
    const d = overrideStartDistM !== undefined ? Math.min(maxOverrideStart, Math.max(20, overrideStartDistM)) : defaultDist;
    return { startDistM: d, buildingSide: fallbackSide(d + 90) };
  }

  const scoreAt = (distM: number) => {
    const s = sampleRouteAtDistance(adapted.route, distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    let score = 0;
    let rightWeight = 0;
    let leftWeight = 0;
    for (const b of mapIndex.buildings) {
      const dx = b.cx - s.x;
      const dz = b.cz - s.z;
      const d = Math.hypot(dx, dz);
      if (d > 110) continue;
      const w = (1 + Math.min(2.5, b.heightM / 15)) / (1 + d / 35);
      score += w;
      const side = dx * s.rx + dz * s.rz;
      if (side >= 0) rightWeight += w;
      else leftWeight += w;
    }
    const buildingSide: 1 | -1 = score > 0.5 ? (rightWeight >= leftWeight ? 1 : -1) : fallbackSide(distM);
    return { score, buildingSide };
  };

  if (overrideStartDistM !== undefined) {
    const d = Math.min(maxOverrideStart, Math.max(20, overrideStartDistM));
    const lm = adapted.features.find((f) => f.assetId && Math.abs(f.distM - (d + 90)) < 160);
    return { startDistM: d, buildingSide: lm ? (lm.sideM >= 0 ? 1 : -1) : scoreAt(d + 140).buildingSide };
  }

  let bestDist = defaultDist;
  let bestScore = -1;
  let bestSide: 1 | -1 = 1;
  for (let d = 120; d <= maxStart; d += 120) {
    // 評估接下來 280 m 三段合計的建物豐富度
    const a = scoreAt(d + 40);
    const b = scoreAt(d + 150);
    const c = scoreAt(d + 250);
    const total = a.score + b.score * 1.2 + c.score;
    if (total > bestScore) {
      bestScore = total;
      bestDist = d;
      bestSide = b.buildingSide;
    }
  }
  return { startDistM: bestDist, buildingSide: bestSide };
}

/** 反查車手軌跡上最接近指定里程 distM 的活動真實時刻（epoch ms） */
function activityMsAtDist(adapted: AdaptedPaintedScene, riderId: string, targetDistM: number): number {
  const track = adapted.riders.find((r) => r.riderId === riderId) ?? adapted.riders[0];
  if (!track || track.points.length === 0) return adapted.activityStartMs;
  for (let i = 1; i < track.points.length; i++) {
    const a = track.points[i - 1]!;
    const b = track.points[i]!;
    if (b.distM >= targetDistM) {
      const span = Math.max(1e-6, b.distM - a.distM);
      const u = Math.max(0, Math.min(1, (targetDistM - a.distM) / span));
      return a.t + (b.t - a.t) * u;
    }
  }
  return track.points[track.points.length - 1]!.t;
}

export const SAMPLE_HUD_SETTLE_FRAMES = 24;

/**
 * 產生包含 12 秒三鏡頭樣片的完整鏡頭陣列（樣片區段落在 ride.startFrame + 24 .. + 383），
 * 讓 HUD 在第 0 格即完全不透明，並無縫沿用既有 RecapPainted 管線。
 */
export function computeSampleReelTrack(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  baseTrack: PaintedCameraFrame[],
  heightAt: (x: number, z: number) => number,
  mapIndex: MapWorldIndex | null,
  config: SampleReelConfig = {},
  riderOpts?: EvaluateMap3dRidersOptions,
): { track: PaintedCameraFrame[]; startFrame: number; endFrame: number; startDistM: number } {
  const { fps } = timeline;
  const ride = timeline.segments.find((s) => s.kind === 'ride')!;
  const maxStartFrame = Math.max(ride.startFrame, baseTrack.length - SAMPLE_TOTAL_FRAMES);
  const startFrame = Math.min(maxStartFrame, ride.startFrame + SAMPLE_HUD_SETTLE_FRAMES);
  const endFrame = Math.min(baseTrack.length - 1, startFrame + SAMPLE_TOTAL_FRAMES - 1);
  const subjectTrack = adapted.riders[0]!;
  const { startDistM, buildingSide } = pickUrbanSampleSegment(adapted, mapIndex, config.startDistM, heightAt);

  const startActivityMs = activityMsAtDist(adapted, subjectTrack.riderId, startDistM);
  const trail = riderOpts?.localTrailsById?.get(subjectTrack.riderId);
  const rate = shotSpeed(
    trail?.segments ?? [subjectTrack.points],
    startActivityMs,
    (SAMPLE_TOTAL_FRAMES / fps) * 1000,
    config.closeupSpeed ?? PAINTED_CLOSEUP_SPEED,
    trail ? Infinity : subjectTrack.pauseGapThresholdMs,
  );

  // 若本樣片區段包含真實專屬地標（如武嶺碑），計算其世界座標並啟用地標廣角構圖，確保整座地標完整入鏡 >= 2 秒
  const landmarkFeat = adapted.features.find(
    (f) =>
      f.assetId &&
      getAsset(f.assetId)?.kind === 'landmark' &&
      f.distM >= startDistM - 25 &&
      f.distM <= startDistM + 260,
  );
  const landmarkWorld = landmarkFeat
    ? (() => {
        const asset = getAsset(landmarkFeat.assetId!)!;
        const lp = sampleRouteAtDistance(adapted.route, landmarkFeat.distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
        let { x, z } = latLngToLocal(adapted, landmarkFeat.lat, landmarkFeat.lng);
        const clearance = PAINTED_ROAD_HALF_WIDTH_M + asset.footprintM.depth * 0.5 + 1;
        const dx = x - lp.x;
        const dz = z - lp.z;
        if (dx * dx + dz * dz < clearance * clearance) {
          const sign = landmarkFeat.sideM < 0 ? -1 : 1;
          const off = sign * Math.max(clearance, Math.abs(landmarkFeat.sideM));
          x = lp.x + off * lp.rx;
          z = lp.z + off * lp.rz;
        }
        return {
          x,
          y: heightAt(x, z),
          z,
          distM: landmarkFeat.distM,
          sideSign: (landmarkFeat.sideM >= 0 ? 1 : -1) as 1 | -1,
          routeSample: lp,
          heightM: asset.heightM,
        };
      })()
    : null;

  // 開放側（相對於建物密集側或地標側）：鏡頭擺在開放側往市區建築／地標拍，不會被遮擋
  const openSide = landmarkWorld ? -landmarkWorld.sideSign : -buildingSide;
  const out = baseTrack.slice();
  let prevRiders: PaintedRiderState[] | null = null;

  for (let local = 0; local < SAMPLE_TOTAL_FRAMES; local++) {
    const f = startFrame + local;
    if (f >= out.length) break;

    const hudMs = (f / fps) * 1000;
    const sceneActivityMs = startActivityMs + (local / fps) * 1000 * rate;
    const riders = sampleTrackingShot(adapted, sceneActivityMs, riderOpts, mapIndex);

    // 維持踩踏曲柄相位連續，無跳格
    if (prevRiders) {
      for (let i = 0; i < riders.length; i++) {
        const cur = riders[i]!;
        const prev = prevRiders[i]!;
        cur.phaseOffsetRad = prev.phaseOffsetRad + ((cur.cadenceRpm - prev.cadenceRpm) * f) / fps * (Math.PI / 30);
      }
    }
    prevRiders = riders;

    const subject = riders.find((r) => r.id === subjectTrack.riderId && r.active) ?? riders.find((r) => r.active) ?? riders[0]!;
    const routeSample = sampleRouteAtDistance(adapted.route, subject.distM, PAINTED_ROUTE_TANGENT_WINDOW_M);
    const fx = routeSample.tx;
    const fz = routeSample.tz;
    const rx = routeSample.rx;
    const rz = routeSample.rz;

    let position: [number, number, number];
    let target: [number, number, number];
    let fov = 54;

    if (landmarkWorld) {
      // 專屬地標廣角構圖（例如武嶺碑）：拉遠取景讓整座地標＋木棧觀景台＋車手完整入鏡超過 3 秒
      const lm = landmarkWorld;
      const lmFx = lm.routeSample.tx;
      const lmFz = lm.routeSample.tz;
      const lmRx = lm.routeSample.rx;
      const lmRz = lm.routeSample.rz;
      if (local < SAMPLE_SHOT1_FRAMES) {
        // Shot 1（0–5 秒）：高山進場廣角，拉開對側橫移視角讓車手落在左下前景、武嶺牌樓在上方完整無遮擋入鏡
        const u = local / Math.max(1, SAMPLE_SHOT1_FRAMES - 1);
        const back = 18.5 - u * 5.5;
        const side = openSide * (21.5 + u * 3.5);
        const camX = subject.worldX - fx * back + rx * side;
        const camZ = subject.worldZ - fz * back + rz * side;
        const camGround = heightAt(camX, camZ);
        const camY = Math.max(camGround + 5.5, subject.worldY + 7.2);
        position = [camX, camY, camZ];
        const lmWeight = 0.30 + u * 0.18;
        target = [
          subject.worldX * (1 - lmWeight) + lm.x * lmWeight,
          Math.max(subject.worldY + 2.6, lm.y + lm.heightM * 0.52),
          subject.worldZ * (1 - lmWeight) + lm.z * lmWeight,
        ];
        fov = 55;
      } else if (local < SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES) {
        // Shot 2（5–9 秒，4.0 秒）：武嶺地標完整正面廣角橫移，抬高鏡位越過前景路緣，讓整座碑體＋木棧觀景台＋車手完整居於畫面中央
        const u = (local - SAMPLE_SHOT1_FRAMES) / Math.max(1, SAMPLE_SHOT2_FRAMES - 1);
        const sideDist = 29;
        const sweepAlong = -6 + u * 12;
        const camX = lm.x + lmRx * (openSide * sideDist) + lmFx * sweepAlong;
        const camZ = lm.z + lmRz * (openSide * sideDist) + lmFz * sweepAlong;
        const camGround = heightAt(camX, camZ);
        const camY = Math.max(camGround + 13, lm.y + 18.5);
        position = [camX, camY, camZ];
        target = [
          lm.x * 0.43 + subject.worldX * 0.57,
          lm.y + lm.heightM * 0.65,
          lm.z * 0.43 + subject.worldZ * 0.57,
        ];
        fov = 54;
      } else {
        // Shot 3（9–12 秒）：高空斜角俯瞰武嶺稜線、箭竹草坡與車手群
        const u = (local - SAMPLE_SHOT1_FRAMES - SAMPLE_SHOT2_FRAMES) / Math.max(1, SAMPLE_SHOT3_FRAMES - 1);
        const back = 36 + u * 6;
        const side = openSide * (28 + u * 5);
        const camX = lm.x - lmFx * back + lmRx * side;
        const camZ = lm.z - lmFz * back + lmRz * side;
        const camGround = heightAt(camX, camZ);
        const camY = Math.max(camGround + 16, lm.y + 21.0 + u * 3.0);
        position = [camX, camY, camZ];
        target = [(lm.x + subject.worldX) / 2, lm.y + 2.2, (lm.z + subject.worldZ) / 2];
        fov = 52;
      }
    } else if (local < SAMPLE_SHOT1_FRAMES) {
      // Shot 1：車後低角度（5 秒）— 保留整台單車與地面投射陰影，略偏開放側望向樹林、花台長椅、米色建築與藍天白雲
      const u = local / Math.max(1, SAMPLE_SHOT1_FRAMES - 1);
      const back = 21.0 - u * 1.8;
      const side = openSide * (3.6 + u * 0.6);
      const camX = subject.worldX - fx * back + rx * side;
      const camZ = subject.worldZ - fz * back + rz * side;
      const camGround = heightAt(camX, camZ);
      const camY = Math.max(camGround + 2.8, subject.worldY + 4.8);
      position = [camX, camY, camZ];
      target = [
        subject.worldX + fx * 15 + rx * (buildingSide * 2.8),
        subject.worldY + 4.2,
        subject.worldZ + fz * 15 + rz * (buildingSide * 2.8),
      ];
      fov = 56;
    } else if (local < SAMPLE_SHOT1_FRAMES + SAMPLE_SHOT2_FRAMES) {
      // Shot 2：側面平移（4 秒）— 鏡頭貼近且視角壓低，讓街景建築、行道樹、招牌與車手佔滿畫面（上方不留大片空白天空）
      const u = (local - SAMPLE_SHOT1_FRAMES) / Math.max(1, SAMPLE_SHOT2_FRAMES - 1);
      const side = openSide * 12.8;
      const lead = -1.6 + u * 3.8;
      const camX = subject.worldX + rx * side + fx * lead;
      const camZ = subject.worldZ + rz * side + fz * lead;
      const camGround = heightAt(camX, camZ);
      const camY = Math.max(camGround + 2.0, subject.worldY + 2.65);
      position = [camX, camY, camZ];
      target = [
        subject.worldX + fx * 0.8 + rx * (buildingSide * 5.8),
        subject.worldY + 2.9,
        subject.worldZ + fz * 0.8 + rz * (buildingSide * 5.8),
      ];
      fov = 45;
    } else {
      // Shot 3：斜上方看街區（3 秒）— 高空斜角 3/4 俯視街區、屋頂水塔、投射陰影、路樹與完整集團
      const u = (local - SAMPLE_SHOT1_FRAMES - SAMPLE_SHOT2_FRAMES) / Math.max(1, SAMPLE_SHOT3_FRAMES - 1);
      const back = 34 + u * 4;
      const side = openSide * (24 + u * 3);
      const camX = subject.worldX - fx * back + rx * side;
      const camZ = subject.worldZ - fz * back + rz * side;
      const camGround = heightAt(camX, camZ);
      const camY = Math.max(camGround + 16, subject.worldY + 22.5 + u * 2.0);
      position = [camX, camY, camZ];
      target = [
        subject.worldX + fx * 10 + rx * (buildingSide * 9.5),
        subject.worldY + 2.4,
        subject.worldZ + fz * 10 + rz * (buildingSide * 9.5),
      ];
      fov = 50;
    }

    const dx = target[0] - position[0];
    const dy = target[1] - position[1];
    const dz = target[2] - position[2];
    const horiz = Math.max(1e-4, Math.hypot(dx, dz));
    const viewYaw = Math.atan2(dx, dz);
    const pitchDeg = (-Math.atan2(dy, horiz) * 180) / Math.PI;
    const heightM = Math.max(2, position[1] - heightAt(position[0], position[2]));

    out[f] = {
      ...baseTrack[f]!,
      frame: f,
      segment: 'ride',
      position,
      target,
      fov,
      yaw: viewYaw,
      viewYaw,
      heightM,
      pitchDeg,
      subjectId: subject.id,
      closeup: true,
      overview: 0,
      trackingRiders: riders, sceneRiders: riders,
      clock: {
        hudMs,
        sceneActivityMs,
        cloud: 0,
        tracking: true,
      },
      pelotonDistM: subject.distM,
      pelotonGainM: adapted.hasElevation ? routeSample.totalGainM : 0,
      pelotonEleM: routeSample.eleM,
      introRiderAlpha: 1,
    };
  }

  return { track: out, startFrame, endFrame, startDistM };
}
