/** 可上傳定位的時間窗：開始前 30 分鐘到結束時間。和 server 的 telemetryWindow 判斷一致。 */
import { TELEMETRY_OPENS_BEFORE_START_MS, type RideEvent } from '@cgel/shared';

export type RidePhase = 'waiting' | 'open' | 'ended';

export function opensAt(event: Pick<RideEvent, 'startsAt'>): number {
  return event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS;
}

export function ridePhase(event: Pick<RideEvent, 'startsAt' | 'endsAt'>, now: number): RidePhase {
  if (now >= event.endsAt) return 'ended';
  if (now < opensAt(event)) return 'waiting';
  return 'open';
}

/** 例如「2 天 3 小時」「1 小時 05 分」「4:09」 */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d} 天 ${h} 小時`;
  if (h > 0) return `${h} 小時 ${String(m).padStart(2, '0')} 分`;
  return `${m}:${String(s).padStart(2, '0')}`;
}
