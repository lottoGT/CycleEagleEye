/** 主辦人活動延長按鈕與結束前提醒的純邏輯 */
import { eventStatusAt, type HostRider, type RideEvent, type RoomSnapshot } from '@cgel/shared';

export const EXTEND_30_MIN_MS = 30 * 60_000;
export const EXTEND_60_MIN_MS = 60 * 60_000;
export const EXTEND_REMINDER_BEFORE_END_MS = 15 * 60_000;
export const RIDING_SPEED_KPH_MIN = 2;
export const EXTEND_REMINDER_TITLE = '還有車手在騎，要延長活動嗎？';

/** 活動進行中、距離結束 15 分鐘內、且還有未完成車手在線移動時，提醒主辦人延長 */
export function shouldRemindExtendEvent(input: {
  event: Pick<RideEvent, 'startsAt' | 'endsAt' | 'trashedAt' | 'status'>;
  snapshot: Pick<RoomSnapshot, 'states' | 'status'> | null;
  riders: readonly Pick<HostRider, 'id' | 'finishedAt'>[];
  now: number;
}): boolean {
  if (input.event.trashedAt != null) return false;
  if (input.event.status === 'ended' || input.snapshot?.status === 'ended') return false;
  if (eventStatusAt(input.event.startsAt, input.event.endsAt, input.now) !== 'live') return false;
  const remainingMs = input.event.endsAt - input.now;
  if (remainingMs <= 0 || remainingMs > EXTEND_REMINDER_BEFORE_END_MS) return false;
  if (!input.snapshot) return false;

  const finishedIds = new Set(input.riders.filter((r) => r.finishedAt != null).map((r) => r.id));
  return input.snapshot.states.some(
    (s) =>
      s.online &&
      !s.trackingPaused &&
      !finishedIds.has(s.riderId) &&
      s.speedKph !== null &&
      s.speedKph >= RIDING_SPEED_KPH_MIN,
  );
}
