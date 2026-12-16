import type { RouteSource } from '@cgel/shared';

export function formatKm(m: number): string {
  const km = m / 1000;
  return `${km < 10 ? km.toFixed(2) : km.toFixed(1)} km`;
}

export const formatM = (m: number | null) => (m == null ? '—' : `${Math.round(m).toLocaleString('zh-TW')} m`);

const dateFmt = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
export const formatDateTime = (ms: number) => dateFmt.format(ms);

export const SOURCE_LABELS: Record<RouteSource, string> = {
  planned: '規劃',
  gpx: 'GPX',
  tcx: 'TCX',
  fit: 'FIT',
  strava: 'Strava',
};
