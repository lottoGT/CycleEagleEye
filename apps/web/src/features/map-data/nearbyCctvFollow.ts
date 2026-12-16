/**
 * 被關注車手附近 CCTV 的重查節流邏輯（純函式，無 DOM／React 相依）。
 *
 * 規則：
 * - 第一次關注某位車手時立刻查。
 * - 車手離上次查詢點超過 500 m 才再查；同一位車手兩次查詢至少間隔 30 秒。
 * - 換關注對象時立刻查；取消關注時收起面板並重置紀錄。
 * - 沒有位置（車手還沒回報）時不查。
 */
import { haversineM, type LatLng } from '@cgel/shared';

/** 同一位車手離上次查詢點超過這個距離（公尺）才重新查詢 */
export const NEARBY_CCTV_MIN_MOVE_M = 500;

/** 同一位車手兩次查詢的最短間隔（毫秒） */
export const NEARBY_CCTV_MIN_INTERVAL_MS = 30_000;

export interface FollowedRiderTarget {
  riderId: string;
  name: string;
  pos: LatLng | null;
}

export interface NearbyCctvQueryRecord {
  riderId: string;
  pos: LatLng;
  queriedAt: number;
}

export interface NearbyCctvFollowState {
  lastQuery: NearbyCctvQueryRecord | null;
}

export interface NearbyCctvFollowOptions {
  minMoveM?: number;
  minIntervalMs?: number;
}

export type NearbyCctvDecision =
  | { action: 'close' }
  | {
      action: 'idle';
      reason: 'no_position' | 'within_distance' | 'cooldown';
      /** 若因 30 秒冷卻暫緩查詢，回傳還需要等多久（ms），否則為 null */
      retryAfterMs: number | null;
    }
  | {
      action: 'fetch';
      reason: 'initial' | 'switched' | 'moved';
      riderId: string;
      pos: LatLng;
    };

export function initialNearbyCctvFollow(): NearbyCctvFollowState {
  return { lastQuery: null };
}

/** 依目前的追蹤狀態與目標位置，決定要收起、暫緩、或立刻查詢附近攝影機 */
export function stepNearbyCctvFollow(
  state: NearbyCctvFollowState,
  target: FollowedRiderTarget | null,
  now: number,
  options?: NearbyCctvFollowOptions,
): { state: NearbyCctvFollowState; decision: NearbyCctvDecision } {
  if (!target) {
    return {
      state: { lastQuery: null },
      decision: { action: 'close' },
    };
  }

  const last = state.lastQuery;

  if (!target.pos) {
    // 換人但新目標還沒回報位置：清掉上一位車手的查詢紀錄，待新目標有位置時立刻查
    const nextLast = last && last.riderId !== target.riderId ? null : last;
    return {
      state: { lastQuery: nextLast },
      decision: { action: 'idle', reason: 'no_position', retryAfterMs: null },
    };
  }

  const pos: LatLng = { lat: target.pos.lat, lng: target.pos.lng };

  if (!last) {
    return {
      state: { lastQuery: { riderId: target.riderId, pos, queriedAt: now } },
      decision: { action: 'fetch', reason: 'initial', riderId: target.riderId, pos },
    };
  }

  if (last.riderId !== target.riderId) {
    return {
      state: { lastQuery: { riderId: target.riderId, pos, queriedAt: now } },
      decision: { action: 'fetch', reason: 'switched', riderId: target.riderId, pos },
    };
  }

  const minMoveM = options?.minMoveM ?? NEARBY_CCTV_MIN_MOVE_M;
  const minIntervalMs = options?.minIntervalMs ?? NEARBY_CCTV_MIN_INTERVAL_MS;

  const movedM = haversineM(last.pos, pos);
  if (movedM <= minMoveM) {
    return {
      state,
      decision: { action: 'idle', reason: 'within_distance', retryAfterMs: null },
    };
  }

  const elapsedMs = now - last.queriedAt;
  if (elapsedMs < minIntervalMs) {
    return {
      state,
      decision: { action: 'idle', reason: 'cooldown', retryAfterMs: Math.max(0, minIntervalMs - elapsedMs) },
    };
  }

  return {
    state: { lastQuery: { riderId: target.riderId, pos, queriedAt: now } },
    decision: { action: 'fetch', reason: 'moved', riderId: target.riderId, pos },
  };
}

/** 攝影機與車手的直線距離格式化：小於 1 km 用公尺，否則用公里（一位小數） */
export function formatNearbyDistance(distanceM: number): string {
  if (distanceM < 1000) return `${Math.round(distanceM)} m`;
  return `${(distanceM / 1000).toFixed(1)} km`;
}
