import { z } from 'zod';
import { RiderState, RoomSnapshot, ServerMessage } from './schemas.js';

/** 可選的最後公開里程。離開路線時 routeDistM 仍是 null，不能用舊里程推算坡度或方向。 */
export const LiveRiderState = RiderState.extend({
  lastRouteDistM: z.number().nonnegative().optional(),
  /** 僅供即時顯示，已由 server 核准至 serverTime。沒有此欄位時不可自行推算。 */
  displayPosition: RiderState.pick({ lat: true, lng: true, routeDistM: true }).optional(),
});
export type LiveRiderState = z.infer<typeof LiveRiderState>;

export const LiveRoomSnapshot = RoomSnapshot.extend({
  states: z.array(LiveRiderState),
  /** 第一筆公開定位，未出發為 null。舊版快照未提供。 */
  firstPublicAt: z.number().nullable().optional(),
});
export type LiveRoomSnapshot = z.infer<typeof LiveRoomSnapshot>;

// 保留既有訊息與舊客戶端相容性，僅擴充即時快照的解析。
export const LiveServerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), snapshot: LiveRoomSnapshot }),
  ...ServerMessage.options.filter(option => option.shape.type.value !== 'snapshot'),
]);

/** 只在繪製標記前取出同一快照時間的座標。原快照繼續供軌跡、重播和里程使用。 */
export function liveMarkerState(state: LiveRiderState, ended: boolean): LiveRiderState {
  if (ended || !state.online || state.trackingPaused || !state.speedKph || !state.displayPosition) return state;
  return { ...state, ...state.displayPosition };
}

export function routeProgress(state: LiveRiderState): number | null {
  return state.routeDistM ?? state.lastRouteDistM ?? null;
}

/** 心跳只表示連線存活，不能延長定位或感測器資料的有效期限。 */
export const POSITION_MAX_AGE_MS = 45_000;

export function interruptedSeconds(lastSeenAt: number, now: number): number | null {
  const age = now - lastSeenAt;
  return age > POSITION_MAX_AGE_MS ? Math.floor(age / 1000) : null;
}

export function freshMetrics(state: LiveRiderState, now: number): LiveRiderState {
  if (interruptedSeconds(state.lastSeenAt, now) === null) return state;
  return {
    ...state, speedKph: null, powerW: null, powerEstimated: false, hrBpm: null,
    cadenceRpm: null, wPerKg: null, gapToLeaderS: state.gapToLeaderM === 0 ? 0 : null,
  };
}
