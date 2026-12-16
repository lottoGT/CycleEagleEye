import type { RideLogEntry } from '@cgel/shared';

/** 總覽地圖路線色盤（12 色高對比，深色與淺色底圖都清晰） */
export const RIDE_LOG_COLORS = [
  '#ef4444',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#a855f7',
  '#ec4899',
  '#06b6d4',
  '#f97316',
  '#84cc16',
  '#6366f1',
  '#14b8a6',
  '#e11d48',
] as const;

export function rideLogColor(index: number): string {
  return RIDE_LOG_COLORS[((index % RIDE_LOG_COLORS.length) + RIDE_LOG_COLORS.length) % RIDE_LOG_COLORS.length]!;
}

export interface RideLogTotals {
  count: number;
  distanceM: number;
  gainM: number;
}

export function summarizeRideLog(entries: readonly RideLogEntry[]): RideLogTotals {
  let distanceM = 0;
  let gainM = 0;
  for (const e of entries) {
    if (e.distanceM !== null) distanceM += e.distanceM;
    if (e.gainM !== null) gainM += e.gainM;
  }
  return { count: entries.length, distanceM, gainM };
}
