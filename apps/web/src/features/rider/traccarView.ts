/** Traccar 引導頁回報狀態（純函式）：這位車手最近有沒有收到位置、開騎前測試狀態與提示 */
import { TRACKER_TEST_TURN_OFF_AFTER_MS, type RoomSnapshot, type TelemetrySource } from '@cgel/shared';
import { POSITION_MAX_AGE_MS } from '../../../../../packages/shared/src/liveSnapshot.js';
import type { RidePhase } from './rideWindow.js';

/** 超過這麼久沒有新位置，就不算「正在收到」 */
export const RECEIVING_WITHIN_MS = POSITION_MAX_AGE_MS;

/** 引導頁輪詢 riderTracker 的間隔（毫秒） */
export const TRACKER_POLL_MS = 5000;

/** 騎乘頁開騎前 30 分鐘起的頁面提示 */
export const TRACCAR_OPEN_REMINDER = '現在可以打開 Traccar 了';

export interface Receipt {
  state: 'none' | 'receiving' | 'stale';
  lastSeenAt: number | null;
  source: TelemetrySource | null;
}

export function receiptFor(snapshot: RoomSnapshot | null, riderId: string): Receipt {
  const st = snapshot?.states.find((s) => s.riderId === riderId);
  if (!snapshot || !st) return { state: 'none', lastSeenAt: null, source: null };
  const fresh = snapshot.serverTime - st.lastSeenAt <= RECEIVING_WITHIN_MS;
  return { state: fresh ? 'receiving' : 'stale', lastSeenAt: st.lastSeenAt, source: st.source };
}

/** 開騎前測試定位收到後 TRACKER_TEST_TURN_OFF_AFTER_MS（3 分鐘）且尚未開放定位時，提示先關掉 Traccar 省電 */
export function shouldRemindTurnOffTraccar(input: {
  phase: RidePhase;
  lastPingAt: number | null | undefined;
  now: number;
}): boolean {
  return (
    input.phase === 'waiting' &&
    input.lastPingAt != null &&
    input.now - input.lastPingAt >= TRACKER_TEST_TURN_OFF_AFTER_MS
  );
}

export type TraccarGuideStatus =
  | { kind: 'ended' }
  | { kind: 'receiving'; lastSeenAt: number; source: Receipt['source'] }
  | { kind: 'stale'; lastSeenAt: number }
  | { kind: 'ping_ok'; lastPingAt: number; turnOffReminder: boolean; openedWithoutLiveData: boolean }
  | { kind: 'waiting'; phase: 'waiting' | 'open' };

export function traccarGuideReceiptState(input: {
  phase: RidePhase;
  receipt: Receipt;
  lastPingAt: number | null | undefined;
  now: number;
}): TraccarGuideStatus {
  if (input.phase === 'ended') return { kind: 'ended' };
  if (input.phase === 'open') {
    if (input.receipt.state === 'receiving' && input.receipt.lastSeenAt != null) {
      return { kind: 'receiving', lastSeenAt: input.receipt.lastSeenAt, source: input.receipt.source };
    }
    if (input.receipt.state === 'stale' && input.receipt.lastSeenAt != null) {
      return { kind: 'stale', lastSeenAt: input.receipt.lastSeenAt };
    }
  }
  if (input.lastPingAt != null) {
    return {
      kind: 'ping_ok',
      lastPingAt: input.lastPingAt,
      turnOffReminder: shouldRemindTurnOffTraccar({
        phase: input.phase,
        lastPingAt: input.lastPingAt,
        now: input.now,
      }),
      openedWithoutLiveData: input.phase === 'open',
    };
  }
  return { kind: 'waiting', phase: input.phase };
}

/** 騎乘頁與引導頁共用：活動結束後提醒車手關掉 Traccar */
export const TRACCAR_STOP_REMINDER = '請到 Traccar Client 關掉「持續追蹤」';

export function sourceLabel(source: Receipt['source']): string {
  if (source === 'karoo') return 'Karoo 車錶';
  if (source === 'garmin') return 'Garmin 車錶';
  if (source === 'simulator') return '模擬器';
  return '手機定位';
}
