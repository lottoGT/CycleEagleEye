import {
  DEFAULT_MAX_RIDERS,
  MAX_RIDERS_LIMIT,
  PRIVACY_ENDPOINT_DEFAULT_M,
  RECAP_PHOTOS_PER_RIDER_LIMIT,
  RECAP_PHOTOS_PER_RIDER_MAX,
  type CreateEventRequest,
  type EventRegion,
  type RideEvent,
} from '@cgel/shared';
import { fromTaipeiInput, toTaipeiInput } from './time.js';

export const PRIVACY_ENDPOINT_MAX_M = 2000;

/** 表單狀態：日期時間是 datetime-local 字串（台灣時間） */
export interface EventFormValues {
  title: string;
  description: string;
  meetingPoint: string;
  startsAt: string;
  endsAt: string;
  rules: string[];
  routeId: string | null;
  region: EventRegion;
  /** 每位車友可上傳的照片上限（字串表單輸入，0..RECAP_PHOTOS_PER_RIDER_LIMIT） */
  recapPhotosPerRider: string;
  /** 車手人數上限（字串表單輸入，1..MAX_RIDERS_LIMIT） */
  maxRiders: string;
  /** 起終點隱藏距離（公尺，字串表單輸入，0..2000；0 = 關閉） */
  privacyEndpointM: string;
  /** 領騎人 id（編輯已存在活動時可選；null = 不指定） */
  leaderRiderId: string | null;
  /** 偏離領騎人追蹤模式：all = 全程追蹤（預設）、radius = 超過指定公里數暫停 */
  leaderTrackingMode: 'all' | 'radius';
  /** 偏離領騎人暫停追蹤的公里數（字串表單輸入，1..200） */
  leaderTrackingRadiusKm: string;
}

const HOUR = 60 * 60 * 1000;

/** 新活動預設：明天早上 7 點（台灣時間）出發，騎 5 小時 */
export function defaultFormValues(now = Date.now()): EventFormValues {
  const tomorrow = toTaipeiInput(now + 24 * HOUR).slice(0, 10);
  const start = fromTaipeiInput(`${tomorrow}T07:00`) as number;
  return {
    title: '',
    description: '',
    meetingPoint: '',
    startsAt: toTaipeiInput(start),
    endsAt: toTaipeiInput(start + 5 * HOUR),
    rules: [],
    routeId: null,
    region: 'TW',
    recapPhotosPerRider: String(RECAP_PHOTOS_PER_RIDER_MAX),
    maxRiders: String(DEFAULT_MAX_RIDERS),
    privacyEndpointM: String(PRIVACY_ENDPOINT_DEFAULT_M),
    leaderRiderId: null,
    leaderTrackingMode: 'all',
    leaderTrackingRadiusKm: '5',
  };
}

export function formValuesFromEvent(e: RideEvent): EventFormValues {
  return {
    title: e.title,
    description: e.description,
    meetingPoint: e.meetingPoint,
    startsAt: toTaipeiInput(e.startsAt),
    endsAt: toTaipeiInput(e.endsAt),
    rules: e.rules.slice(),
    routeId: e.routeId,
    region: e.region,
    recapPhotosPerRider: String(e.recapPhotosPerRider ?? RECAP_PHOTOS_PER_RIDER_MAX),
    maxRiders: String(e.maxRiders ?? DEFAULT_MAX_RIDERS),
    privacyEndpointM: String(e.privacyEndpointM ?? PRIVACY_ENDPOINT_DEFAULT_M),
    leaderRiderId: e.leaderRiderId ?? null,
    leaderTrackingMode: e.leaderTrackingRadiusKm != null ? 'radius' : 'all',
    leaderTrackingRadiusKm: e.leaderTrackingRadiusKm != null ? String(e.leaderTrackingRadiusKm) : '5',
  };
}

/** 改開始時間時，結束時間跟著平移，維持原本的長度 */
export function shiftStart(values: EventFormValues, nextStart: string): EventFormValues {
  const oldStart = fromTaipeiInput(values.startsAt);
  const oldEnd = fromTaipeiInput(values.endsAt);
  const newStart = fromTaipeiInput(nextStart);
  if (oldStart == null || oldEnd == null || newStart == null || oldEnd <= oldStart) {
    return { ...values, startsAt: nextStart };
  }
  return { ...values, startsAt: nextStart, endsAt: toTaipeiInput(newStart + (oldEnd - oldStart)) };
}

export type FormErrors = Partial<
  Record<
    | 'title'
    | 'meetingPoint'
    | 'startsAt'
    | 'endsAt'
    | 'recapPhotosPerRider'
    | 'maxRiders'
    | 'privacyEndpointM'
    | 'leaderTrackingRadiusKm',
    string
  >
>;

export function validateEventForm(
  v: EventFormValues,
): { ok: true; request: CreateEventRequest } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};
  const startsAt = fromTaipeiInput(v.startsAt);
  const endsAt = fromTaipeiInput(v.endsAt);
  if (!v.title.trim()) errors.title = '請輸入標題';
  const trimmedMeetingPoint = v.meetingPoint.trim();
  if (!trimmedMeetingPoint) {
    errors.meetingPoint = '請填集合點，例如捷運站出口或口頭約定的地點';
  } else if (trimmedMeetingPoint.length > 120) {
    errors.meetingPoint = '集合點最多 120 字';
  }
  if (startsAt == null) errors.startsAt = '請選擇開始時間';
  if (endsAt == null) errors.endsAt = '請選擇結束時間';
  else if (startsAt != null && endsAt <= startsAt) errors.endsAt = '結束時間必須晚於開始時間';

  const rawLimit = v.recapPhotosPerRider.trim();
  const parsedLimit = /^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN;
  if (!Number.isInteger(parsedLimit) || parsedLimit < 0 || parsedLimit > RECAP_PHOTOS_PER_RIDER_LIMIT) {
    errors.recapPhotosPerRider = `請輸入 0 到 ${RECAP_PHOTOS_PER_RIDER_LIMIT} 之間的整數`;
  }

  const rawMaxRiders = v.maxRiders.trim();
  const parsedMaxRiders = /^\d+$/.test(rawMaxRiders) ? Number(rawMaxRiders) : Number.NaN;
  if (!Number.isInteger(parsedMaxRiders) || parsedMaxRiders < 1 || parsedMaxRiders > MAX_RIDERS_LIMIT) {
    errors.maxRiders = `請輸入 1 到 ${MAX_RIDERS_LIMIT} 之間的整數`;
  }

  const rawPrivacy = v.privacyEndpointM.trim();
  const parsedPrivacy = /^\d+$/.test(rawPrivacy) ? Number(rawPrivacy) : Number.NaN;
  if (!Number.isInteger(parsedPrivacy) || parsedPrivacy < 0 || parsedPrivacy > PRIVACY_ENDPOINT_MAX_M) {
    errors.privacyEndpointM = `請輸入 0 到 ${PRIVACY_ENDPOINT_MAX_M} 之間的整數`;
  }

  let leaderTrackingRadiusKm: number | null = null;
  if (v.leaderTrackingMode === 'radius') {
    const rawRadius = v.leaderTrackingRadiusKm.trim();
    const parsedRadius = rawRadius ? Number(rawRadius) : Number.NaN;
    if (!Number.isFinite(parsedRadius) || parsedRadius < 1 || parsedRadius > 200) {
      errors.leaderTrackingRadiusKm = '請輸入 1 到 200 之間的公里數';
    } else {
      leaderTrackingRadiusKm = parsedRadius;
    }
  }

  if (Object.keys(errors).length > 0 || startsAt == null || endsAt == null) return { ok: false, errors };
  return {
    ok: true,
    request: {
      title: v.title.trim(),
      description: v.description.trim(),
      meetingPoint: trimmedMeetingPoint,
      startsAt,
      endsAt,
      rules: v.rules.map((r) => r.trim()).filter(Boolean),
      routeId: v.routeId,
      region: v.region,
      maxRiders: parsedMaxRiders,
      recapPhotosPerRider: parsedLimit,
      privacyEndpointM: parsedPrivacy,
      leaderRiderId: v.leaderRiderId,
      leaderTrackingRadiusKm,
    },
  };
}
