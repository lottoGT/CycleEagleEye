/**
 * 領騎人偏離暫停追蹤的純計算（契約見 packages/shared/src/schemas.ts 的 RiderState.trackingPaused）。
 *
 * 規則：
 * - 活動未設 leaderRiderId 或未設 leaderTrackingRadiusKm 時，所有人都不暫停（false）。
 * - 領騎人自己永遠不暫停（false）。
 * - 領騎人還沒有位置時不暫停（false）。
 * - 距離：兩人都投影到路線上時用路線里程差 |routeDistM_a - routeDistM_b|；否則用直線距離（haversineM）。
 * - 遲滯：未暫停時距離 > radiusKm * 1000 變為暫停；已暫停時距離 <= radiusKm * 1000 * 0.8 恢復追蹤。
 */
import { haversineM } from '@cgel/shared';

/** 恢復追蹤的遲滯比例：回到半徑的 80% 以內才解除暫停 */
export const LEADER_TRACKING_RESUME_RATIO = 0.8;

export interface TrackingPosition {
  lat: number;
  lng: number;
  routeDistM: number | null;
}

export interface EvaluateTrackingPausedInput {
  riderId: string;
  leaderRiderId: string | null | undefined;
  radiusKm: number | null | undefined;
  riderPos: TrackingPosition;
  leaderPos: TrackingPosition | null;
  currentlyPaused: boolean;
}

/** 計算車手與領騎人的距離（公尺）：兩人都在路線上用路線里程差，否則用直線距離 */
export function distanceToLeaderM(riderPos: TrackingPosition, leaderPos: TrackingPosition): number {
  if (riderPos.routeDistM !== null && leaderPos.routeDistM !== null) {
    return Math.abs(riderPos.routeDistM - leaderPos.routeDistM);
  }
  return haversineM(riderPos, leaderPos);
}

/** 依領騎人與半徑規則（含 80% 遲滯）決定這位車手目前是否應暫停追蹤 */
export function evaluateTrackingPaused(input: EvaluateTrackingPausedInput): boolean {
  const { riderId, leaderRiderId, radiusKm, riderPos, leaderPos, currentlyPaused } = input;
  if (!leaderRiderId || radiusKm == null || !Number.isFinite(radiusKm) || radiusKm <= 0) return false;
  if (riderId === leaderRiderId) return false;
  if (!leaderPos) return false;

  const radiusM = radiusKm * 1000;
  const distM = distanceToLeaderM(riderPos, leaderPos);
  if (currentlyPaused) {
    return distM > radiusM * LEADER_TRACKING_RESUME_RATIO;
  }
  return distM > radiusM;
}
