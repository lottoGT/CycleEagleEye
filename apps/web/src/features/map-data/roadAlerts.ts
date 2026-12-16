/**
 * 道路管制與即時事件的純邏輯（活動時間衝突比對、圖示與影響分類、里程切片、安全連結過濾）。
 * 不依賴 DOM，方便單元測試。
 */
import type {
  BicycleImpact,
  LatLng,
  RoadAlert,
  RoadAlertAiAssessment,
  RoadAlertSchedule,
  RoutePoint,
} from '@cgel/shared';

export const AI_TOOLTIP = 'Gemini Decision 1 估計的機率，非官方資訊';

export function formatAiPrimaryLabel(ai: RoadAlertAiAssessment): string | null {
  if (ai.affectsCyclingProb != null) {
    return `AI 判讀：影響單車 ${Math.round(ai.affectsCyclingProb * 100)}%`;
  }
  if (ai.relevantProb != null) {
    return `AI 判讀：路線相關 ${Math.round(ai.relevantProb * 100)}%`;
  }
  if (ai.onRouteProb != null) {
    return `AI 判讀：在路線上 ${Math.round(ai.onRouteProb * 100)}%`;
  }
  return null;
}

export function formatAiDetailText(ai: RoadAlertAiAssessment): string | null {
  const parts: string[] = [];
  if (ai.onRouteProb != null) parts.push(`路線相符 ${Math.round(ai.onRouteProb * 100)}%`);
  if (ai.relevantProb != null) parts.push(`新聞相關 ${Math.round(ai.relevantProb * 100)}%`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CHECK_DAYS = 400;

function parseHHMM(raw: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 24 || min < 0 || min >= 60) return null;
  if (h === 24 && min > 0) return null;
  return h * 60 + min;
}

function parseTaipeiDateOrIso(raw: string | null | undefined, bound: 'start' | 'end'): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const [, yStr, mStr, dStr] = dateOnly;
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    const utcDay = Date.UTC(y, m - 1, d + (bound === 'end' ? 1 : 0));
    return utcDay - TAIPEI_OFFSET_MS;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s)) {
    const ts = Date.parse(`${s.replace(' ', 'T')}+08:00`);
    return Number.isFinite(ts) ? ts : null;
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : null;
}

function taipeiDayIndex(ms: number): number {
  return Math.floor((ms + TAIPEI_OFFSET_MS) / DAY_MS);
}

function taipeiDayStartMs(dayIndex: number): number {
  return dayIndex * DAY_MS - TAIPEI_OFFSET_MS;
}

function taipeiWeekday(dayIndex: number): number {
  const d = new Date(taipeiDayStartMs(dayIndex) + TAIPEI_OFFSET_MS);
  return d.getUTCDay();
}

function isTaiwanSnowSeason(dayIndex: number): boolean {
  const d = new Date(taipeiDayStartMs(dayIndex) + TAIPEI_OFFSET_MS);
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return month === 11 || month === 12 || month === 1 || month === 2 || (month === 3 && day === 1);
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return Math.max(aStart, bStart) < Math.min(aEnd, bEnd);
}

/**
 * 比對活動時間 `[startsAtMs, endsAtMs]`（epoch 毫秒，台灣時間判斷）是否落在道路管制時段內。
 * 支援每日時段（含跨夜如 17:30–07:00）、週間特定日、雪季、日期起迄與全天管制。
 */
export function isEventInAlertSchedule(
  schedule: RoadAlertSchedule,
  startsAtMs: number | null | undefined,
  endsAtMs: number | null | undefined,
): boolean {
  if (
    startsAtMs == null ||
    endsAtMs == null ||
    !Number.isFinite(startsAtMs) ||
    !Number.isFinite(endsAtMs) ||
    endsAtMs <= startsAtMs
  ) {
    return false;
  }

  const rangeStart = parseTaipeiDateOrIso(schedule.startAt, 'start') ?? -Infinity;
  const rangeEnd = parseTaipeiDateOrIso(schedule.endAt, 'end') ?? Infinity;
  const effStart = Math.max(startsAtMs, rangeStart);
  const effEnd = Math.min(endsAtMs, rangeEnd);
  if (effStart >= effEnd) return false;

  const hasWeekdays = Array.isArray(schedule.weekdays) && schedule.weekdays.length > 0;
  const hasDailyWindows = Array.isArray(schedule.dailyWindows) && schedule.dailyWindows.length > 0;

  if ((schedule.kind === 'date_range' || schedule.kind === 'all_day') && !hasWeekdays && !hasDailyWindows) {
    return true;
  }

  const firstDay = taipeiDayIndex(effStart) - 1;
  const lastDay = Math.min(taipeiDayIndex(effEnd), firstDay + MAX_CHECK_DAYS);

  for (let day = firstDay; day <= lastDay; day++) {
    if (hasWeekdays && !schedule.weekdays!.includes(taipeiWeekday(day))) continue;
    if (schedule.kind === 'snow_season' && !isTaiwanSnowSeason(day)) continue;

    const dayStart = taipeiDayStartMs(day);
    if (hasDailyWindows) {
      for (const win of schedule.dailyWindows!) {
        const sMin = parseHHMM(win.start);
        const eMin = parseHHMM(win.end);
        if (sMin === null || eMin === null) continue;
        const winStart = dayStart + sMin * 60_000;
        const winEnd =
          eMin > sMin ? dayStart + eMin * 60_000 : dayStart + (eMin + 24 * 60) * 60_000;
        if (intervalsOverlap(winStart, winEnd, effStart, effEnd)) return true;
      }
    } else {
      if (intervalsOverlap(dayStart, dayStart + DAY_MS, effStart, effEnd)) return true;
    }
  }

  return false;
}

export type AlertTypeKind = 'fixed' | 'news' | 'live';

/** 區分固定管制、即時事件與可能相關的新聞 */
export function alertTypeKind(alert: Pick<RoadAlert, 'kind' | 'id'>): AlertTypeKind {
  if (alert.kind === 'fixed') return 'fixed';
  if (alert.id.startsWith('tdx-news-')) return 'news';
  return 'live';
}

export function alertTypeLabel(
  alert: Pick<RoadAlert, 'kind' | 'id' | 'eventCategory'>,
): string {
  const kind = alertTypeKind(alert);
  if (kind === 'fixed') return '固定管制';
  if (kind === 'news') return '可能相關新聞';
  return alert.eventCategory?.trim() || '即時事件';
}

export const BICYCLE_IMPACT_META: Record<
  BicycleImpact,
  { label: string; tone: 'danger' | 'warn' | 'caution' | 'ok' }
> = {
  prohibited: { label: '禁止單車', tone: 'danger' },
  restricted: { label: '單車受限', tone: 'warn' },
  caution: { label: '注意安全', tone: 'caution' },
  unaffected: { label: '單車不受限', tone: 'ok' },
};

/** 同路段的多份施工公告可能工項、日期不同，只在清單併列，保留個別時段及定位。 */
export function groupRoadAlerts(alerts: RoadAlert[]): RoadAlert[][] {
  const groups = new Map<string, RoadAlert[]>();
  for (const a of alerts) {
    const key = alertTypeKind(a) === 'live' && a.mileageRange && a.road !== '未標明道路'
      ? JSON.stringify([a.road, a.mileageRange, a.title, a.eventCategory, a.matchConfidence, a.bicycleImpact])
      : a.id;
    const group = groups.get(key);
    if (group) group.push(a);
    else groups.set(key, [a]);
  }
  return [...groups.values()];
}

type AlertLocation = Pick<RoadAlert, 'routeKm' | 'routeEndKm' | 'routePasses'>;

export function formatAlertRouteKm(alert: AlertLocation, group: AlertLocation[] = [alert]): string {
  if (alert.routeKm === null) return '未精準定位（依路名比對）';
  const passes = group.flatMap((a): AlertLocation[] => a.routePasses?.length ? a.routePasses : [a])
    .sort((a, b) => (a.routeKm ?? Infinity) - (b.routeKm ?? Infinity));
  const labels = passes.map(({ routeKm, routeEndKm }) =>
    routeKm !== null && routeEndKm !== null && routeEndKm > routeKm ? `${routeKm}–${routeEndKm}` : String(routeKm),
  );
  return `路線第 ${[...new Set(labels)].join('、')} 公里`;
}

/** 過濾並去重官方來源網址，只接受 http(s) */
export function safeOfficialUrls(alert: Pick<RoadAlert, 'officialUrl' | 'officialUrls'>): string[] {
  const rawList = [
    ...(alert.officialUrls ?? []),
    ...(alert.officialUrl ? [alert.officialUrl] : []),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawList) {
    const u = raw.trim();
    if (!u || seen.has(u)) continue;
    if (!/^https?:\/\//i.test(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

/** 依路線里程區間 `[startDistM, endDistM]` 切出對應折線座標，用於 2D 地圖標示管制路段 */
export function sliceRouteByDistM(
  points: readonly RoutePoint[],
  startDistM: number,
  endDistM: number,
): LatLng[] {
  if (points.length < 2 || !Number.isFinite(startDistM) || !Number.isFinite(endDistM) || endDistM <= startDistM) {
    return [];
  }
  const out: LatLng[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (b.distM < startDistM || a.distM > endDistM) continue;
    const span = b.distM - a.distM;
    const interp = (targetM: number): LatLng => {
      if (span <= 0) return { lat: a.lat, lng: a.lng };
      const t = Math.max(0, Math.min(1, (targetM - a.distM) / span));
      return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    };
    const pStart = a.distM < startDistM ? interp(startDistM) : { lat: a.lat, lng: a.lng };
    const pEnd = b.distM > endDistM ? interp(endDistM) : { lat: b.lat, lng: b.lng };
    if (out.length === 0) out.push(pStart);
    else {
      const prev = out[out.length - 1]!;
      if (prev.lat !== pStart.lat || prev.lng !== pStart.lng) out.push(pStart);
    }
    const last = out[out.length - 1]!;
    if (last.lat !== pEnd.lat || last.lng !== pEnd.lng) out.push(pEnd);
  }
  return out.length >= 2 ? out : [];
}
