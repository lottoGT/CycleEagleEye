/**
 * 3D 地圖版的車手狀態：位置與朝向沿用 evaluateSceneRidersAtVideoMs（影片時間上的平滑），
 * 儀表板用的時速與功率改成「活動時間 [t − 3 s, t] 的平均」（T-30-03），不用平滑核裡的瞬時值；
 * 累計爬升改用 @cgel/shared 與 routeStats 同一套 10 m 遲滯算法，讓影片終點爬升與路線統計一致。
 */
import { cumulativeElevationGain, sampleCumulativeGainAtDist } from '@cgel/shared';
import { PAINTED_ROAD_ELEVATION_OFFSET_M, PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS } from '../painted/constants.js';
import { evaluateSceneRidersAtVideoMs, type AdaptedPaintedScene, type PaintedRiderState } from '../painted/sceneAdapter.js';
import type { PaintedTimeline } from '../painted/types.js';
import { sampleLocalTrailAtTime, type LocalRiderTrail } from './cometTrails.js';
import { trailingAveragePower, trailingAverageSpeedKmh } from './trailingAverage.js';

export interface Map3dRiderState extends PaintedRiderState {
  /** 活動時間前 3 秒的平均時速（km/h）；視窗內沒有資料為 null（顯示 —，不補 0）。`speedKmh` 只給車輪踩踏動畫用 */
  avgSpeedKmh: number | null;
}

const cumGainCache = new WeakMap<AdaptedPaintedScene['elevationProfile'], number[]>();
const trailGainCache = new WeakMap<LocalRiderTrail, { profile: Array<{ distM: number; eleM: number }>; cum: number[] }>();

const FREE_MOTION_TAPS = 13;
const FREE_MOTION_OFFSETS: readonly number[] = Array.from({ length: FREE_MOTION_TAPS }, (_, k) => (k / (FREE_MOTION_TAPS - 1)) * 2 - 1);
const FREE_MOTION_WEIGHTS: readonly number[] = FREE_MOTION_OFFSETS.map((u) => Math.exp(-0.5 * (u / 0.45) ** 2));

/** 路線在指定里程的累計爬升（公尺），與 routeStats 共用 10 m 遲滯門檻 */
export function map3dRouteGainAtDist(
  adapted: Pick<AdaptedPaintedScene, 'hasElevation' | 'elevationProfile'>,
  distM: number,
): number {
  if (!adapted.hasElevation || adapted.elevationProfile.length === 0) return 0;
  let cum = cumGainCache.get(adapted.elevationProfile);
  if (!cum) {
    cum = cumulativeElevationGain(adapted.elevationProfile);
    cumGainCache.set(adapted.elevationProfile, cum);
  }
  return sampleCumulativeGainAtDist(adapted.elevationProfile, cum, distM);
}

function localTrailGainAtDist(
  trail: LocalRiderTrail,
  heightAt: (x: number, z: number) => number,
  originEleM: number,
  distM: number,
): number {
  let cached = trailGainCache.get(trail);
  if (!cached) {
    const profile: Array<{ distM: number; eleM: number }> = [];
    for (const seg of trail.segments) {
      for (const p of seg) {
        profile.push({ distM: p.distM, eleM: heightAt(p.x, p.z) + originEleM });
      }
    }
    const cum = profile.length > 0 ? cumulativeElevationGain(profile) : [];
    cached = { profile, cum };
    trailGainCache.set(trail, cached);
  }
  if (cached.profile.length === 0) return 0;
  return sampleCumulativeGainAtDist(cached.profile, cached.cum, distM);
}

export interface EvaluateMap3dRidersOptions {
  /** 無路線活動各車手自己的局部軌跡；省略時維持原本沿路線投影的行為 */
  localTrailsById?: ReadonlyMap<string, LocalRiderTrail>;
  heightAt?: (x: number, z: number) => number;
}

export function evaluateMap3dRidersAtVideoMs(
  adapted: AdaptedPaintedScene,
  timeline: PaintedTimeline,
  videoMs: number,
  introAppearanceAlpha = 1,
  opts?: EvaluateMap3dRidersOptions,
): Map3dRiderState[] {
  const base = evaluateSceneRidersAtVideoMs(adapted, timeline, videoMs, introAppearanceAlpha);
  const actT = timeline.activityTimeAtVideoMs(videoMs);
  const localTrailsById = opts?.localTrailsById;
  const heightAt = opts?.heightAt;

  if (!localTrailsById || !heightAt) {
    return base.map((r, i) => {
      const track = adapted.riders[i]!;
      if (!r.active) return { ...r, totalGainM: 0, avgSpeedKmh: null, powerW: null, powerEstimated: false };
      const power = trailingAveragePower(track, actT);
      return {
        ...r,
        totalGainM: map3dRouteGainAtDist(adapted, r.distM),
        avgSpeedKmh: trailingAverageSpeedKmh(track, actT),
        powerW: power.powerW,
        powerEstimated: power.estimated,
      };
    });
  }

  // 無路線活動：每位車手依自己的真實遮罩軌跡定位（只在同一個連續段內做影片時間高斯平滑，絕不跨越缺口內插）
  const halfMs = PAINTED_VIDEO_MOTION_SMOOTH_HALF_MS;
  const tapActMs = FREE_MOTION_OFFSETS.map((u) => timeline.activityTimeAtVideoMs(Math.max(0, videoMs + u * halfMs)));

  return base.map((r, i) => {
    const track = adapted.riders[i]!;
    if (!r.active) return { ...r, totalGainM: 0, avgSpeedKmh: null, powerW: null, powerEstimated: false };
    const trail = localTrailsById.get(r.id);
    if (!trail) {
      const power = trailingAveragePower(track, actT);
      return {
        ...r,
        totalGainM: map3dRouteGainAtDist(adapted, r.distM),
        avgSpeedKmh: trailingAverageSpeedKmh(track, actT),
        powerW: power.powerW,
        powerEstimated: power.estimated,
      };
    }

    const center = sampleLocalTrailAtTime(trail, actT);
    if (!center) {
      return { ...r, active: false, opacity: 0, totalGainM: 0, avgSpeedKmh: null, powerW: null, powerEstimated: false };
    }

    let xSum = 0;
    let zSum = 0;
    let dSum = 0;
    let dirXSum = 0;
    let dirZSum = 0;
    let wTotal = 0;
    for (let k = 0; k < FREE_MOTION_TAPS; k++) {
      const s = sampleLocalTrailAtTime(trail, tapActMs[k]!);
      if (!s || s.segmentIndex !== center.segmentIndex) continue;
      const w = FREE_MOTION_WEIGHTS[k]!;
      xSum += s.x * w;
      zSum += s.z * w;
      dSum += s.distM * w;
      dirXSum += s.dirX * w;
      dirZSum += s.dirZ * w;
      wTotal += w;
    }

    const wx = wTotal > 1e-6 ? xSum / wTotal : center.x;
    const wz = wTotal > 1e-6 ? zSum / wTotal : center.z;
    const distM = wTotal > 1e-6 ? dSum / wTotal : center.distM;
    const dirLen = Math.hypot(dirXSum, dirZSum);
    const tx = dirLen > 1e-6 ? dirXSum / dirLen : center.dirX;
    const tz = dirLen > 1e-6 ? dirZSum / dirLen : center.dirZ;
    const groundY = heightAt(wx, wz);
    const eleM = adapted.hasElevation ? groundY + adapted.originEleM : r.eleM;
    const power = trailingAveragePower(track, actT);
    const totalGainM = adapted.hasElevation ? localTrailGainAtDist(trail, heightAt, adapted.originEleM, distM) : 0;

    return {
      ...r,
      distM,
      eleM,
      totalGainM,
      avgSpeedKmh: trailingAverageSpeedKmh(track, actT),
      powerW: power.powerW,
      powerEstimated: power.estimated,
      worldX: wx,
      worldY: groundY + PAINTED_ROAD_ELEVATION_OFFSET_M,
      worldZ: wz,
      sample: {
        ...r.sample,
        x: wx,
        y: groundY,
        z: wz,
        tx,
        ty: 0,
        tz,
        rx: -tz,
        rz: tx,
        yaw: Math.atan2(tx, tz),
        pitch: 0,
        eleM,
        totalDistM: distM,
        totalGainM,
      },
    };
  });
}
