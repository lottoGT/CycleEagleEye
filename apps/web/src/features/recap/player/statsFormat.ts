/**
 * 成績卡的數值格式化與團體版路線摘要計算（純函式）。
 * 規則：沒有資料一律顯示「—」，絕不造假；功率來源為 estimated 或 mixed 時標「估」。
 */
import { elevationGainLoss, type PowerSource, type RecapData } from '@cgel/shared';

export const POWER_WINDOW_ITEMS = [
  { key: '1200' as const, label: '20 分', short: 'CP20' },
  { key: '300' as const, label: '5 分', short: 'CP5' },
  { key: '180' as const, label: '3 分', short: 'CP3' },
  { key: '60' as const, label: '1 分', short: 'CP1' },
] as const;

export function formatRecapDate(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}.${m}.${day}`;
}

export function formatDistanceKm(distanceM: number | null): string {
  if (distanceM === null || !Number.isFinite(distanceM)) return '—';
  return (distanceM / 1000).toFixed(1);
}

export function formatElevationM(eleM: number | null): string {
  if (eleM === null || !Number.isFinite(eleM)) return '—';
  return Math.round(eleM).toLocaleString('en-US');
}

export function formatDurationHms(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const totalS = Math.round(ms / 1000);
  const h = Math.floor(totalS / 3600);
  const m = Math.floor((totalS % 3600) / 60);
  const s = totalS % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatPowerW(w: number | null): string {
  if (w === null || !Number.isFinite(w)) return '—';
  return String(Math.round(w));
}

export function isPowerEstimated(source: PowerSource): boolean {
  return source === 'estimated' || source === 'mixed';
}

export function groupRouteSummary(route: RecapData['route']): {
  distanceM: number | null;
  elevationGainM: number | null;
} {
  if (!route || route.length < 2) {
    return { distanceM: null, elevationGainM: null };
  }
  const distanceM = route[route.length - 1]!.distM;
  const hasEle = route.some((p) => p.eleM !== null);
  const elevationGainM = hasEle ? elevationGainLoss(route).ascentM : null;
  return { distanceM, elevationGainM };
}

/** 成績卡入場進度（0..1 -> opacity 與 translateY px） */
export function statsCardMotion(progress: number, reducedMotion: boolean): { opacity: number; translateY: number } {
  const p = Math.min(1, Math.max(0, progress));
  if (reducedMotion) return { opacity: 1, translateY: 0 };
  const enterEnd = 0.12;
  if (p >= enterEnd) return { opacity: 1, translateY: 0 };
  const u = 1 - p / enterEnd;
  const ease = 1 - u * u * u;
  return { opacity: ease, translateY: (1 - ease) * 28 };
}

/** 站點里程格式（小於 10 km 取兩位小數，其餘一位） */
export function formatMarkerDistKm(distM: number): string {
  const m = Math.max(0, distM);
  return m < 10_000
    ? `${(Math.round(m / 10) / 100).toFixed(2)} km`
    : `${(Math.round(m / 100) / 10).toFixed(1)} km`;
}

/** 站點榜與首位的秒差顯示 */
export function formatMarkerGap(deltaMs: number, kind: 'kom' | 'sprint'): string {
  const sec = Math.max(0, Math.round(deltaMs / 1000));
  if (sec === 0) return kind === 'kom' ? '首位登頂' : '首位衝線';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `+${m}:${String(s).padStart(2, '0')}` : `+${s}s`;
}
