/**
 * 坡頂逐人特寫 3D 機位與拼接模組（純函式）：
 * - 有專屬地標（如武嶺牌樓）時：機位固定於對側開放面略前方，3/4 斜拍同時收入車手正面／側面與完整地標正面，
 *   車手靠右騎過畫面，視線低於屋簷高度不遮碑字、高於護欄不遮車輪；
 * - 無專屬地標時：機位架設於下坡開闊側略前方，避開上坡擋土牆與護欄，收入車手爬坡身影與遠山；
 * - 段落前後以既有雲霧轉場銜接，多人之間採乾淨短切（不每個人都閃白雲）。
 */
import { map3dRouteGainAtDist, type EvaluateMap3dRidersOptions } from '../map3d/riderStates.js';
import { latLngToLocal, type MapWorldIndex } from '../map3d/world.js';
import { sampleRouteAtDistance } from '../toon/routeMath.js';
import { projectToScreen } from '../shared/droneCamera.js';
import { getAsset } from './assets/registry.js';
import { PAINTED_CLOSEUP_SPEED, shotSpeed } from './closeups.js';
import {
  PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M,
  PAINTED_ROAD_HALF_WIDTH_M,
  PAINTED_ROUTE_TANGENT_WINDOW_M,
} from './constants.js';
import { classifyRoadSides } from './mountainRoad.js';
import type { PaintedCameraFrame, SummitSpotlightCameraInfo } from './paintedDirector.js';
import { sampleTrackingShot } from './riderMotion.js';
import type { AdaptedPaintedScene, PaintedRiderState } from './sceneAdapter.js';
import { computeRiderSummitWindowMs } from './summitSpotlight.js';
import type { PaintedTimeline, ScheduledSummitSpotlight, SummitSpotlightSlot } from './types.js';

function ease(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

function mix(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

interface LandmarkAnchor {
  x: number;
  y: number;
  z: number;
  sideSign: 1 | -1;
  heightM: number;
}

/** 以與 placeBuildings 完全一致的規則算出坡頂專屬地標的 3D 世界座標 */
function resolveLandmarkAnchor(
  adapted: AdaptedPaintedScene,
  sp: ScheduledSummitSpotlight,
  heightAt: (x: number, z: number) => number,
): LandmarkAnchor | null {
  if (!sp.landmarkAssetId || sp.landmarkLat === null || sp.landmarkLng === null) return null;
  const asset = getAsset(sp.landmarkAssetId);
  if (!asset) return null;
  const lp = sampleRouteAtDistance(adapted.route, sp.anchorDistM, PAINTED_ROUTE_TANGENT_WINDOW_M);
  let { x, z } = latLngToLocal(adapted, sp.landmarkLat, sp.landmarkLng);
  const sideSign: 1 | -1 = (sp.landmarkSideM ?? 1) < 0 ? -1 : 1;
  const clearance = PAINTED_ROAD_HALF_WIDTH_M + asset.footprintM.depth * 0.5 + 1;
  const dx = x - lp.x;
  const dz = z - lp.z;
  if (dx * dx + dz * dz < clearance * clearance) {
    const off = sideSign * Math.max(clearance, Math.abs(sp.landmarkSideM ?? clearance));
    x = lp.x + off * lp.rx;
    z = lp.z + off * lp.rz;
  }
  return {
    x,
    y: heightAt(x, z),
    z,
    sideSign,
    heightM: asset.heightM,
  };
}

/** 確保機位對沿線取樣點的視線高於地形與路肩護欄，避免下坡地形或牆角遮擋車手 */
function raiseCameraForClearance(
  camX: number,
  camY: number,
  camZ: number,
  targetPts: ReadonlyArray<readonly [number, number, number]>,
  heightAt: (x: number, z: number) => number,
  minGroundClearanceM = PAINTED_CAMERA_MIN_GROUND_CLEARANCE_M,
): number {
  let y = Math.max(camY, heightAt(camX, camZ) + minGroundClearanceM);
  for (const [sx, sy, sz] of targetPts) {
    for (const u of [0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) {
      const gx = mix(sx, camX, u);
      const gz = mix(sz, camZ, u);
      const ground = heightAt(gx, gz);
      const needed = sy + (ground + 1.4 - sy) / u;
      if (needed > y) y = needed;
    }
  }
  return y;
}

/** 為單一槽位計算車手逐格姿態與對應活動時間（完全使用真實軌跡與既有特寫倍率） */
function sampleSlotRiders(
  adapted: AdaptedPaintedScene,
  sp: ScheduledSummitSpotlight,
  slot: SummitSpotlightSlot,
  fps: number,
  opts: {
    riderOpts?: EvaluateMap3dRidersOptions;
    mapIndex?: MapWorldIndex | null;
    closeupSpeed?: number;
  },
): { rows: PaintedRiderState[][]; actMsList: number[] } {
  const spanFrames = Math.max(1, slot.durationFrames - 1);
  const durMs = (spanFrames / fps) * 1000;
  const reqSpeed = opts.closeupSpeed ?? PAINTED_CLOSEUP_SPEED;
  const rows: PaintedRiderState[][] = [];
  const actMsList: number[] = [];

  const memberIds = new Set(slot.riders.map((r) => r.riderId));

  if (slot.mode === 'solo' || slot.mode === 'natural_group') {
    const first = slot.riders[0]!;
    const last = slot.riders[slot.riders.length - 1]!;
    const track = adapted.riders.find((r) => r.riderId === first.riderId)!;
    const trail = opts.riderOpts?.localTrailsById?.get(first.riderId);

    // 單人或自然同批：共走同一條真實活動時間軸，速度嚴格受既有 shotSpeed（5× 且等效 <= 100 km/h）約束
    const rate = shotSpeed(
      trail?.segments ?? [track.points],
      Math.max(first.trackFirstMs, first.passMs - durMs * reqSpeed * 0.6),
      durMs,
      reqSpeed,
      trail ? Infinity : track.pauseGapThresholdMs,
    );

    let startMs: number;
    let effectiveRate: number;
    if (slot.mode === 'solo') {
      // 有地標（如武嶺）：9.5 m 路程搭配 postRatio=0.66（從牌樓前 3.2 m 騎到牌樓後 6.3 m），
      // 確保所有車道槽位（含靠中線 1.18 m）在第 0 格即全車完整入鏡，無開頭空景；
      // 無地標坡頂（如風櫃嘴）：7.0 m 路程讓車手全程介於兩側木柱之間並於畫面中央壓線，完全不碰左下字卡。
      const hasLandmark = Boolean(sp.landmarkAssetId);
      const maxSpanM = hasLandmark ? 9.5 : 7.0;
      const postRatioOverride = hasLandmark ? 0.66 : undefined;
      const desiredRate =
        first.speedMps > 0.3 && durMs > 0
          ? Math.min(rate, Math.max(0.5, maxSpanM / (first.speedMps * (durMs / 1000))))
          : rate;
      const win = computeRiderSummitWindowMs(
        first,
        durMs,
        desiredRate,
        adapted.totalRouteDistM,
        sp.anchorDistM,
        postRatioOverride,
      );
      startMs = win.startMs;
      effectiveRate = win.rate;
    } else {
      // 自然同批（間隔 <= 7 s）：讓第一位在鏡頭前段過線、最後一位在後段過線
      const spanMs = Math.max(1000, last.passMs - first.passMs);
      const padMs = Math.max(1500, (durMs * rate - spanMs) * 0.5);
      const nearEnd = last.trackEndDistM - sp.anchorDistM < 25 || adapted.totalRouteDistM - sp.anchorDistM < 25;
      const endMs = Math.min(last.trackLastMs, last.passMs + (nearEnd ? 400 : padMs));
      startMs = Math.max(first.trackFirstMs, Math.min(first.passMs - 1500, endMs - durMs * rate));
      effectiveRate = durMs > 0 ? Math.max(0.5, (endMs - startMs) / durMs) : rate;
    }

    let prevRow: PaintedRiderState[] | null = null;
    for (let i = 0; i < slot.durationFrames; i++) {
      const actMs = startMs + (i / fps) * 1000 * effectiveRate;
      const rawRow = sampleTrackingShot(adapted, actMs, opts.riderOpts, opts.mapIndex);
      // 每個坡頂槽位只顯示屬於該槽位的車手（單人只顯示本人、同組顯示全組），避免已完賽停在終點的隊友車輪露在邊角
      const rRow: PaintedRiderState[] = rawRow.map((r) =>
        memberIds.has(r.id) ? r : { ...r, active: false, opacity: 0 },
      );
      if (prevRow) {
        const f = slot.startFrame + i;
        for (let k = 0; k < rRow.length; k++) {
          const cur = rRow[k]!;
          const prev = prevRow[k]!;
          cur.phaseOffsetRad =
            prev.phaseOffsetRad + (((cur.cadenceRpm - prev.cadenceRpm) * f) / fps) * (Math.PI / 30);
        }
      }
      prevRow = rRow;
      rows.push(rRow);
      actMsList.push(actMs);
    }
    return { rows, actMsList };
  }

  // 小組同框（人數過多達 16 秒上限時）：每位小組成員各自依真實通過軌跡取樣，依序錯開約 0.36 s 同框入鏡
  const memberSpecs = slot.riders.map((passing, memberIdx) => {
    const track = adapted.riders.find((r) => r.riderId === passing.riderId)!;
    const trail = opts.riderOpts?.localTrailsById?.get(passing.riderId);
    const rate = shotSpeed(
      trail?.segments ?? [track.points],
      Math.max(passing.trackFirstMs, passing.passMs - durMs * reqSpeed * 0.6),
      durMs,
      reqSpeed,
      trail ? Infinity : track.pauseGapThresholdMs,
    );
    const win = computeRiderSummitWindowMs(
      passing,
      durMs,
      Math.min(rate, 12_000 / (passing.speedMps * durMs)),
      adapted.totalRouteDistM,
      sp.anchorDistM,
    );
    // 依通過順序讓後面的隊友在畫面中落後前一位約 0.36 秒（以整個小組能在鏡內通過為限，不重疊且維持順序）
    const staggerMs = memberIdx * Math.min(360, durMs * 0.32 / (slot.riders.length - 1)) * win.rate;
    return { passing, win, staggerMs };
  });

  let prevRow: PaintedRiderState[] | null = null;
  for (let i = 0; i < slot.durationFrames; i++) {
    const leadSpec = memberSpecs[0]!;
    const leadActMs = leadSpec.win.startMs + (i / fps) * 1000 * leadSpec.win.rate;
    const baseRow = sampleTrackingShot(adapted, leadActMs, opts.riderOpts, opts.mapIndex);

    // 非本小組成員先隱藏，避免無關車手干擾小組同框畫面
    const combined: PaintedRiderState[] = baseRow.map((r) =>
      memberIds.has(r.id) ? r : { ...r, active: false, opacity: 0 },
    );

    for (let m = 1; m < memberSpecs.length; m++) {
      const spec = memberSpecs[m]!;
      const mActMs = Math.max(
        spec.passing.trackFirstMs,
        Math.min(
          spec.passing.trackLastMs,
          spec.win.startMs + (i / fps) * 1000 * spec.win.rate - spec.staggerMs,
        ),
      );
      const mRow = sampleTrackingShot(adapted, mActMs, opts.riderOpts, opts.mapIndex);
      const idx = combined.findIndex((r) => r.id === spec.passing.riderId);
      if (idx >= 0 && mRow[idx]) {
        combined[idx] = mRow[idx]!;
      }
    }

    if (prevRow) {
      const f = slot.startFrame + i;
      for (let k = 0; k < combined.length; k++) {
        const cur = combined[k]!;
        const prev = prevRow[k]!;
        cur.phaseOffsetRad =
          prev.phaseOffsetRad + (((cur.cadenceRpm - prev.cadenceRpm) * f) / fps) * (Math.PI / 30);
      }
    }
    prevRow = combined;
    rows.push(combined);
    actMsList.push(leadActMs);
  }
  return { rows, actMsList };
}

/** 產出單一坡頂段落的逐格 3D 鏡頭與車手姿態 */
export function buildSummitSpotlightFrames(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  sp: ScheduledSummitSpotlight,
  baseAnchorFrame: PaintedCameraFrame,
  heightAt: (x: number, z: number) => number,
  opts: {
    riderOpts?: EvaluateMap3dRidersOptions;
    mapIndex?: MapWorldIndex | null;
    closeupSpeed?: number;
  },
): PaintedCameraFrame[] {
  const { fps } = timeline;
  const landmark = resolveLandmarkAnchor(adapted, sp, heightAt);
  const anchor = sampleRouteAtDistance(adapted.route, sp.anchorDistM, PAINTED_ROUTE_TANGENT_WINDOW_M);
  // At an out-and-back apex a symmetric chord can collapse or point down
  // the return lane. Frame the incoming road using its one-sided direction.
  const approach = sampleRouteAtDistance(adapted.route, sp.anchorDistM - 8, 3);
  const exit = sampleRouteAtDistance(adapted.route, sp.anchorDistM + 8, 3);
  const reversing = approach.rx * exit.rx + approach.rz * exit.rz < -0.85;
  const lp = reversing
    ? { ...anchor, tx: approach.tx, tz: approach.tz, rx: approach.rx, rz: approach.rz }
    : anchor;
  const nearRouteEnd = adapted.totalRouteDistM - sp.anchorDistM < 25;

  // 預先計算本坡頂的固定機位（有地標拍「車手＋完整地標正面」，無地標拍「車手＋山景」）
  let fixedCamPos: [number, number, number];
  let baseTarget: [number, number, number];
  let fov: number;

  if (landmark) {
    // 有專屬地標（如武嶺牌樓）：站地標對側開放面、略前方 3/4 角度，
    // 視線低於屋簷不遮碑文、高於護欄不遮車手，車手從第 0 格即全車完整入鏡滑過牌樓正面。
    const openSide: 1 | -1 = landmark.sideSign === 1 ? -1 : 1;
    const sideDist = 20.5;
    const forwardDist = 11.0;
    const camX = lp.x + lp.rx * (openSide * sideDist) + lp.tx * forwardDist;
    const camZ = lp.z + lp.rz * (openSide * sideDist) + lp.tz * forwardDist;
    const rawCamY = Math.max(heightAt(camX, camZ) + 5.6, landmark.y + 6.2, lp.y + 6.2);
    const checkPts: [number, number, number][] = [
      [lp.x + lp.rx * 2.1, lp.y + 1.0, lp.z + lp.rz * 2.1],
      [landmark.x, landmark.y + 2.2, landmark.z],
    ];
    const camY = raiseCameraForClearance(camX, rawCamY, camZ, checkPts, heightAt);
    fixedCamPos = [camX, camY, camZ];
    baseTarget = [
      landmark.x * 0.54 + lp.x * 0.46 + lp.tx * 0.6,
      landmark.y + Math.min(2.85, landmark.heightM * 0.56),
      landmark.z * 0.54 + lp.z * 0.46 + lp.tz * 0.6,
    ];
    fov = 52;
  } else {
    // 無專屬地標（如風櫃嘴、陽明山）：機位架設在上坡側、坡頂／終點線前方 3/4 斜拍，
    // 朝下坡開闊山谷方向望去，同時收入「終點／坡頂方格線與拱門＋車手正面壓線＋遠山稜線與藍天」；
    // 車手全程介於兩側木柱之間、壓線時落在畫面中央附近，遠離左下字卡且不被畫面邊緣裁切。
    const { uphillSide, downhillSide } = classifyRoadSides(adapted.route, sp.anchorDistM, heightAt);
    const forwardM = reversing ? 6 : nearRouteEnd ? 14.5 : 13.5;
    const sideOff = uphillSide * 16.5;
    const camX = lp.x + lp.tx * forwardM + lp.rx * sideOff;
    const camZ = lp.z + lp.tz * forwardM + lp.rz * sideOff;
    const rawCamY = Math.max(heightAt(camX, camZ) + 2.6, lp.y + 3.2);
    const checkPts: [number, number, number][] = [-7, -3.5, 0].map((delta) => {
      const p = sampleRouteAtDistance(
        adapted.route,
        Math.max(0, Math.min(adapted.totalRouteDistM, sp.anchorDistM + delta)),
        PAINTED_ROUTE_TANGENT_WINDOW_M,
      );
      return [p.x + p.rx * 2.1, p.y + 1.0, p.z + p.rz * 2.1];
    });
    const camY = raiseCameraForClearance(camX, rawCamY, camZ, checkPts, heightAt, 2.4);
    fixedCamPos = [camX, camY, camZ];
    const targetX = lp.x + lp.rx * (downhillSide * 2.6) - lp.tx * 1.6;
    const targetZ = lp.z + lp.rz * (downhillSide * 2.6) - lp.tz * 1.6;
    const horizDist = Math.hypot(targetX - camX, targetZ - camZ);
    // 相對鏡頭高度維持約 -10° 俯角，保留上方藍天白雲與遠山稜線，同時讓車手與終點線高出左下字卡充足距離
    const targetY = Math.max(lp.y + 3.0, camY - horizDist * 0.178);
    baseTarget = [targetX, targetY, targetZ];
    fov = 54;
  }

  const out: PaintedCameraFrame[] = [];

  for (const slot of sp.slots) {
    const { rows, actMsList } = sampleSlotRiders(adapted, sp, slot, fps, opts);
    const leadId = slot.riders[0]!.riderId;
    const members = rows.flat().filter((r) => r.active && r.opacity > 0);
    // Check the helmet and both wheels against the portrait frame, including
    // the lower-left passing card. Adjust once per shot, never zoom per frame.
    let aim = baseTarget;
    let camera = fixedCamPos;
    const fits = () => members.every((r) => {
      for (const along of [-2.3, 2.3]) {
        const x = r.worldX + along * Math.sin(r.sample.yaw);
        const z = r.worldZ + along * Math.cos(r.sample.yaw);
        for (const y of [r.worldY, r.worldY + 4.6]) {
          const pt = projectToScreen({position: camera, target: aim, fov}, [x,y,z], 1080, 1920);
          if (pt.depth <= 0 || pt.x < 45 || pt.x > 1035 || pt.y < 390 || pt.y > 1480) return false;
        }
      }
      return true;
    });
    if (!fits()) {
      const avg = (coord: 'worldX' | 'worldY' | 'worldZ') =>
        members.reduce((sum, r) => sum + r[coord], 0) / members.length;
      aim = [avg('worldX'), avg('worldY') + 3.2, avg('worldZ')];
      for (let j = 0; j < 16 && !fits(); j++) {
        const x = mix(aim[0], camera[0], 1.1), z = mix(aim[2], camera[2], 1.1);
        camera = [x, Math.max(camera[1], heightAt(x, z) + 3), z];
      }
    }

    for (let i = 0; i < slot.durationFrames; i++) {
      const f = slot.startFrame + i;
      const riders = rows[i]!;
      const sceneActivityMs = actMsList[i]!;
      const subject =
        riders.find((r) => r.id === leadId && r.active) ??
        riders.find((r) => r.active) ??
        riders[0]!;
      const routeSample = sampleRouteAtDistance(
        adapted.route,
        subject.distM,
        PAINTED_ROUTE_TANGENT_WINDOW_M,
      );

      // 微微跟隨車手平滑搖鏡（鎖定地標與天際線構圖穩定，同時保持車手居中偏下不碰左下字卡）
      const trackWeight = aim === baseTarget && slot.mode === 'solo' ? 0.14 : 0;
      const target: [number, number, number] = [
        mix(aim[0], subject.worldX, trackWeight),
        mix(aim[1], subject.worldY + (landmark ? 2.2 : 3.2), trackWeight),
        mix(aim[2], subject.worldZ, trackWeight),
      ];
      const position: [number, number, number] = [...camera];

      const dx = target[0] - position[0];
      const dy = target[1] - position[1];
      const dz = target[2] - position[2];
      const horiz = Math.max(1e-4, Math.hypot(dx, dz));
      const viewYaw = Math.atan2(dx, dz);
      const pitchDeg = (-Math.atan2(dy, horiz) * 180) / Math.PI;
      const heightM = Math.max(2, position[1] - heightAt(position[0], position[2]));

      const info: SummitSpotlightCameraInfo = {
        spotlightIndex: sp.index,
        slotIndex: slot.index,
        name: sp.name,
        eleM: sp.eleM,
        anchorDistM: sp.anchorDistM,
        hasLandmark: Boolean(landmark),
        riders: slot.riders,
        segmentStartFrame: sp.outputStartFrame,
        segmentEndFrame: sp.outputEndFrame,
        slotStartFrame: slot.startFrame,
        slotEndFrame: slot.endFrame,
      };

      out.push({
        ...baseAnchorFrame,
        frame: f,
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
        trackingRiders: riders,
        sceneRiders: riders,
        clock: {
          hudMs: (f / fps) * 1000,
          sceneActivityMs,
          cloud: 0,
          tracking: true,
        },
        pelotonDistM: subject.distM,
        pelotonGainM: adapted.hasElevation ? map3dRouteGainAtDist(adapted, subject.distM) : 0,
        pelotonEleM: routeSample.eleM,
        introRiderAlpha: 1,
        summitSpotlight: info,
      });
    }
  }

  return out;
}

/**
 * 將坡頂特寫段落拼接進基底鏡頭軌跡，並在每個坡頂段落的進場／出場邊界套用既有的雲霧轉場，
 * 段落內多位車手之間維持乾淨短切（不閃白畫面），段落結束後從原本基底格號精準接續。
 */
export function spliceSummitSpotlightsIntoCameraTrack(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  baseTrack: PaintedCameraFrame[],
  heightAt: (x: number, z: number) => number,
  opts: {
    riderOpts?: EvaluateMap3dRidersOptions;
    mapIndex?: MapWorldIndex | null;
    closeupSpeed?: number;
  },
): PaintedCameraFrame[] {
  const spotlights = timeline.summitSpotlights;
  if (!spotlights || spotlights.length === 0) return baseTrack;

  const { fps } = timeline;
  const out: PaintedCameraFrame[] = [];
  let baseCursor = 0;

  for (const sp of spotlights) {
    const insertAt = Math.max(baseCursor, Math.min(baseTrack.length, sp.baseInsertFrame));
    for (let b = baseCursor; b < insertAt; b++) {
      out.push({ ...baseTrack[b]! });
    }
    baseCursor = insertAt;

    const anchorBaseFrame = baseTrack[Math.min(baseTrack.length - 1, Math.max(0, insertAt - 1))]!;
    const summitFrames = buildSummitSpotlightFrames(
      adapted,
      timeline,
      sp,
      anchorBaseFrame,
      heightAt,
      opts,
    );
    out.push(...summitFrames);
  }

  for (let b = baseCursor; b < baseTrack.length; b++) {
    out.push({ ...baseTrack[b]! });
  }

  // 重新編號輸出格與 hudMs，並在每個坡頂段落的進入與離開邊界套用既有的 0.23 秒雲霧轉場
  const cloudWindow = fps * 0.23;
  const cutBoundaries: number[] = [];
  for (const sp of spotlights) {
    cutBoundaries.push(sp.outputStartFrame, sp.outputEndFrame);
  }

  return out.map((frameObj, f) => {
    let minBoundaryDist = Infinity;
    for (const cut of cutBoundaries) {
      const dist = f < cut ? cut - 1 - f : f - cut;
      if (dist < minBoundaryDist) minBoundaryDist = dist;
    }
    const boundaryCloud = 1 - ease(minBoundaryDist / cloudWindow);
    const cloud = Math.max(frameObj.clock.cloud, boundaryCloud);
    return {
      ...frameObj,
      frame: f,
      clock: {
        ...frameObj.clock,
        hudMs: (f / fps) * 1000,
        cloud,
      },
    };
  });
}
