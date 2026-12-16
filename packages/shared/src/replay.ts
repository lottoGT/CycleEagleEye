/**
 * 重播軌跡的共用規則：伺服器記錄與觀戰室本機記錄都用同一個函式取樣。
 * 只取位置與里程，不含心率、功率。
 */
import { FREE_RIDE_ENTER_RATIO } from './api.js';
import type { RankingMode, ReplayFrame, RoomSnapshot } from './schemas.js';

/** 兩筆重播紀錄的最小間隔 */
export const REPLAY_SAMPLE_MS = 5000;
/**
 * @deprecated 2026-11-26 使用者決定約騎資料保存在本機、不自動刪除（見 rideLog.ts）。
 * 留著這個常數只為了相容，server 不可以再用它刪除重播、聊天、照片或成績。
 */
export const REPLAY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** 從快照取出一筆重播紀錄：只取在線車手，經緯度取到小數 6 位、里程取整數。沒有人在線回 null */
export function replayFrameFromSnapshot(snap: RoomSnapshot): ReplayFrame | null {
  const p: ReplayFrame['p'] = snap.states
    .filter((s) => s.online)
    .map((s) => [s.riderId, round(s.lat, 6), round(s.lng, 6), s.routeDistM === null ? null : Math.round(s.routeDistM)]);
  if (p.length === 0) return null;
  return { t: snap.serverTime, p };
}

/**
 * 依重播當下各車手不在路線上的比例決定排名模式（超過 FREE_RIDE_ENTER_RATIO 為 free）。
 * 該時刻沒有車手位置時沿用 fallback。
 */
export function replayRankingModeAt(
  positions: readonly { routeDistM: number | null }[],
  fallback: RankingMode = 'route',
): RankingMode {
  if (positions.length === 0) return fallback;
  const offCount = positions.filter((p) => p.routeDistM === null).length;
  return offCount / positions.length > FREE_RIDE_ENTER_RATIO ? 'free' : 'route';
}
