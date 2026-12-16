/**
 * 路線道路管制與即時事件契約（T2/T3 共用）。不可依賴 Node 或 DOM。
 */
import { z } from 'zod';
import { MapDataSourceStatus } from './schemas.js';

/** fixed = 固定／常態管制；live = TDX 即時事件／消息 */
export const RoadAlertKind = z.enum(['fixed', 'live']);
export type RoadAlertKind = z.infer<typeof RoadAlertKind>;

/** 資料來源：fixed_table = 固定管制表；tdx = TDX 即時事件或最新消息 */
export const RoadAlertSource = z.enum(['fixed_table', 'tdx']);
export type RoadAlertSource = z.infer<typeof RoadAlertSource>;

/** 對自行車的影響程度 */
export const BicycleImpact = z.enum(['prohibited', 'restricted', 'caution', 'unaffected']);
export type BicycleImpact = z.infer<typeof BicycleImpact>;

/** Gemini Decision 1 對即時事件／新聞的機率判讀（僅作標註與排序，不刪除資料） */
export const RoadAlertAiAssessment = z.object({
  /** 事件確實在路線上的機率 */
  onRouteProb: z.number().min(0).max(1).nullable(),
  /** 影響單車通行的機率 */
  affectsCyclingProb: z.number().min(0).max(1).nullable(),
  /** 新聞與路線相關的機率（僅新聞才有） */
  relevantProb: z.number().min(0).max(1).nullable().optional(),
  model: z.literal('gemini-decision-1'),
});
export type RoadAlertAiAssessment = z.infer<typeof RoadAlertAiAssessment>;

/** 結構化適用時段 */
export const RoadAlertSchedule = z.object({
  kind: z.enum([
    'daily_window',
    'daytime_window',
    'weekend_window',
    'weekly_closed',
    'snow_season',
    'date_range',
    'all_day',
  ]),
  /** 每日管制起迄時間（24 小時制 HH:MM；跨日如 17:30–07:00） */
  dailyWindows: z
    .array(
      z.object({
        start: z.string(),
        end: z.string(),
      }),
    )
    .optional(),
  /** 每日固定放行班次時間（HH:MM） */
  releaseTimes: z.array(z.string()).optional(),
  /** 適用或封閉的星期（0 = 日 … 6 = 六） */
  weekdays: z.array(z.number().int().min(0).max(6)).optional(),
  /** 是否包含三日以上連假 */
  includesHolidays: z.boolean().optional(),
  /** 生效／結束日期或時間（YYYY-MM-DD 或 ISO 8601） */
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
  /** 人類可讀時段摘要 */
  summary: z.string(),
});
export type RoadAlertSchedule = z.infer<typeof RoadAlertSchedule>;

/** 單筆道路管制或即時事件 */
export const RoadAlert = z.object({
  id: z.string(),
  kind: RoadAlertKind,
  /** 道路名稱或編號，例如「台21線」「台8臨37線」 */
  road: z.string(),
  /** 里程區間說明，例如「110K–144K（草坪頭–塔塔加）」 */
  mileageRange: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  schedule: RoadAlertSchedule,
  /** 是否影響自行車 */
  affectsBicycle: z.boolean(),
  bicycleImpact: BicycleImpact,
  bicycleNote: z.string().nullable(),
  /** 官方來源網址 */
  officialUrl: z.string().nullable(),
  officialUrls: z.array(z.string()).optional(),
  source: RoadAlertSource,
  /** 最後人工確認日期（YYYY-MM-DD，僅固定表有值；TDX 為 null） */
  lastVerified: z.string().nullable(),
  /** 在路線上從起點算起的距離（km）；無法精準定位（如純文字消息）為 null */
  routeKm: z.number().nullable(),
  /** 若為區間管制，在路線上的結束距離（km）；單點或無法定位為 null */
  routeEndKm: z.number().nullable(),
  /** 多次經過同一事件時列出所有命中，既有 routeKm / routeEndKm 只指第一次。 */
  routePasses: z.array(z.object({
    routeKm: z.number(),
    routeEndKm: z.number().nullable(),
  })).optional(),
  /** exact = 走廊座標或明確路段命中；possible = 純文字路名或同公路區間提醒 */
  matchConfidence: z.enum(['exact', 'possible']),
  matchNote: z.string().nullable(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  eventCategory: z.string().nullable().optional(),
  /** AI 判讀機率（僅 TDX 即時事件與新聞；無金鑰、超限或失敗時不出現） */
  aiAssessment: RoadAlertAiAssessment.nullable().optional(),
});
export type RoadAlert = z.infer<typeof RoadAlert>;

/** 授權與資料來源顯名標示（政府資料開放授權條款第 1 版 + TDX 條款） */
export const RoadAlertsAttribution = z.object({
  text: z.string(),
  licenseName: z.string(),
  licenseUrl: z.string(),
  tdxTermsUrl: z.string(),
  advisory: z.string(),
  advisoryUrl: z.string(),
});
export type RoadAlertsAttribution = z.infer<typeof RoadAlertsAttribution>;

export const ROAD_ALERTS_ATTRIBUTION: RoadAlertsAttribution = {
  text: '交通資料來源：交通部運輸資料流通服務平臺（TDX）、交通部公路局、各縣市政府；依政府資料開放授權條款第 1 版（https://data.gov.tw/license）及 TDX 資料授權利用條款釋出。',
  licenseName: '政府資料開放授權條款－第 1 版',
  licenseUrl: 'https://data.gov.tw/license',
  tdxTermsUrl: 'https://tdx.transportdata.tw/term',
  advisory: '道路管制與施工可能臨時異動，出發前請以公路局智慧化省道即時資訊服務網（168.thb.gov.tw）最新公告為準。',
  advisoryUrl: 'https://168.thb.gov.tw/',
};

/** GET API.routeRoadAlerts / POST API.draftRoadAlerts 回應 */
export const RouteRoadAlertsResponse = z.object({
  alerts: z.array(RoadAlert),
  routeRoads: z.array(z.string()),
  routeCounties: z.array(z.string()),
  /** false 表示即時事件無法正常取得（失敗、未設金鑰或配額不足），不可當作沒有事件 */
  liveAvailable: z.boolean(),
  /** 即時事件無法取得時的誠實提示（含「即時事件暫時無法取得」） */
  liveWarning: z.string().nullable(),
  /** 縣市涵蓋缺口說明（例如經過南投／花蓮僅含省道事件） */
  coverageNotices: z.array(z.string()),
  sources: z.array(MapDataSourceStatus),
  attribution: RoadAlertsAttribution,
});
export type RouteRoadAlertsResponse = z.infer<typeof RouteRoadAlertsResponse>;
