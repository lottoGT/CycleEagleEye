import type { RoomSnapshot } from '@cgel/shared';
import { freshMetrics, interruptedSeconds, POSITION_MAX_AGE_MS, type LiveRiderState } from '../../../../../packages/shared/src/liveSnapshot.js';

export function offRouteText(state: LiveRiderState | null): string | null {
  return state?.routeDistM === null && state.lastRouteDistM != null
    ? `已離開路線（最後 ${(state.lastRouteDistM / 1000).toFixed(1)} km）` : null;
}

export function signalText(lastSeenAt: number, now: number): string | null {
  const seconds = interruptedSeconds(lastSeenAt, now);
  return seconds === null ? null : `訊號中斷 ${seconds}s`;
}

/** 即使整間房停止更新也繼續計時。以接收快照後經過的時間校正裝置時差。 */
export function ageSnapshot(snap: RoomSnapshot | null, receivedAt: number | null | undefined, now: number) {
  if (!snap || snap.status === 'ended') return snap;
  const serverTime = snap.serverTime + Math.max(0, now - (receivedAt ?? now));
  const staleRiders = snap.states.some(s => interruptedSeconds(s.lastSeenAt, serverTime) !== null);
  const expired = snap.supportVehicles?.some(v => v.ts === null || serverTime - v.ts > POSITION_MAX_AGE_MS);
  if (!staleRiders && !expired) return snap;
  return {
    ...snap, serverTime,
    states: staleRiders ? snap.states.map(s => freshMetrics(s, serverTime)) : snap.states,
    supportVehicles: expired
      ? snap.supportVehicles?.filter(v => v.ts !== null && serverTime - v.ts <= POSITION_MAX_AGE_MS)
      : snap.supportVehicles,
  };
}
