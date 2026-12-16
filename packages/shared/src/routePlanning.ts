/**
 * route-planner 工作線新增的 API 型別。之後由協調者決定是否併入 schemas.ts。
 */
import { z } from 'zod';
import { RouteMarker, ROUTE_MARKERS_MAX, RoutePoint, RoutingProfile, Waypoint } from './schemas.js';

export const ROUTING_PROFILE_LABELS: Record<RoutingProfile, string> = {
  fastbike: '公路車',
  fastbike_fewsignals_low: '少停腳・少繞',
  fastbike_fewsignals: '少停腳・適中',
  fastbike_fewsignals_high: '少停腳・盡量少燈',
  trekking: '一般單車',
  moto: '機車',
  hiking: '步行',
};

/**
 * 規劃失敗的原因。engine_offline、engine_downloading → 503、timeout → 504、其他 → 422。
 * engine_downloading：Mac 安裝包第一次開啟、台灣路網還在下載（message 帶進度），下載完成後就能規劃。
 */
export const RoutingErrorCode = z.enum([
  'engine_offline',
  'engine_downloading',
  'timeout',
  'from_not_on_road',
  'to_not_on_road',
  'no_map_data',
  'no_route',
  'routing_failed',
]);
export type RoutingErrorCode = z.infer<typeof RoutingErrorCode>;

export const PlannedLeg = z.object({
  /** 圖釘 index → index + 1 */
  index: z.number().int(),
  /** 這一段在 points 裡的起訖索引（含） */
  startPoint: z.number().int(),
  endPoint: z.number().int(),
  distanceM: z.number(),
  /** true = 這次請求才向 BRouter 計算；false = 來自快取 */
  fresh: z.boolean(),
});
export type PlannedLeg = z.infer<typeof PlannedLeg>;

/** API.planRoute 成功的回應（不存檔） */
export const PlanRouteResponse = z.object({
  profile: RoutingProfile,
  waypoints: z.array(Waypoint),
  points: z.array(RoutePoint),
  legs: z.array(PlannedLeg),
  distanceM: z.number(),
  ascentM: z.number(),
  descentM: z.number(),
  minEleM: z.number().nullable(),
  maxEleM: z.number().nullable(),
});
export type PlanRouteResponse = z.infer<typeof PlanRouteResponse>;

export const CompareRoutesRequest = z.object({ waypoints: z.array(Waypoint).min(2) });
export const SignalIntersections = z.object({
  positions: z.array(Waypoint.pick({ lat: true, lng: true })),
  count: z.number().int(),
  perKm: z.number().nullable(),
  warning: z.boolean(),
});
export const SignalRouteCandidate = z.object({
  plan: PlanRouteResponse,
  detourPct: z.number().nullable(),
  /** null when the offline OSM database is unavailable. */
  signals: SignalIntersections.nullable(),
});
export type SignalRouteCandidate = z.infer<typeof SignalRouteCandidate>;
export const CompareRoutesResponse = z.object({ candidates: z.array(SignalRouteCandidate).max(4) });
export type CompareRoutesResponse = z.infer<typeof CompareRoutesResponse>;

export const LegFailure = z.object({
  index: z.number().int(),
  code: RoutingErrorCode,
  message: z.string(),
});
export type LegFailure = z.infer<typeof LegFailure>;

/** 規劃失敗時 ApiError.error.details 的內容 */
export const PlanRouteErrorDetails = z.object({
  failedLegs: z.array(LegFailure),
});
export type PlanRouteErrorDetails = z.infer<typeof PlanRouteErrorDetails>;

/** POST API.routes：以圖釘建立路線，伺服器自己重新規劃（不接受前端送來的軌跡點） */
export const SaveRouteRequest = z.object({
  name: z.string().trim().min(1).max(80),
  profile: RoutingProfile.default('fastbike'),
  waypoints: z.array(Waypoint).min(2),
});
export type SaveRouteRequest = z.infer<typeof SaveRouteRequest>;

/** PUT API.route(id)：改名；有圖釘的路線可以同時更新圖釘與模式。匯入的路線只能改名 */
export const UpdateRouteRequest = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  profile: RoutingProfile.optional(),
  waypoints: z.array(Waypoint).min(2).optional(),
  /** 整組取代紀念影片站點（任何路線都可以改，包含匯入的） */
  markers: z.array(RouteMarker).max(ROUTE_MARKERS_MAX).optional(),
});
export type UpdateRouteRequest = z.infer<typeof UpdateRouteRequest>;

export const PlaceResult = z.object({
  name: z.string(),
  /** 完整地址，可能很長 */
  address: z.string(),
  lat: z.number(),
  lng: z.number(),
  /** 例如 OSM 的 type：town、peak、convenience… */
  kind: z.string(),
});
export type PlaceResult = z.infer<typeof PlaceResult>;

export const RiderPlaceSearchRequest = z.object({ q: z.string().trim().min(1).max(120) });
export type RiderPlaceSearchRequest = z.infer<typeof RiderPlaceSearchRequest>;

/** GET API.searchPlaces?q=…&lat=…&lng=… */
export const PlaceSearchResponse = z.object({ results: z.array(PlaceResult) });
export type PlaceSearchResponse = z.infer<typeof PlaceSearchResponse>;

/** POST API.resolveMapLink：主辦人貼上的 Google 地圖分享連結（含 maps.app.goo.gl 短網址） */
export const ResolveMapLinkRequest = z.object({ url: z.string().trim().min(1).max(2000) });
export type ResolveMapLinkRequest = z.infer<typeof ResolveMapLinkRequest>;

export const ResolveMapLinkResponse = z.object({
  /** place：單一地點；directions：Google 規劃的路線（places 依起點、經過點、終點的順序） */
  kind: z.enum(['place', 'directions']),
  /** 有座標的點；kind 為 place 時只有一筆。PlaceResult.kind 一律是 'google_link' */
  places: z.array(PlaceResult).min(1),
  /** 連結裡有、但讀不到座標而略過的點的名稱（例如「我的位置」） */
  skipped: z.array(z.string()),
});
export type ResolveMapLinkResponse = z.infer<typeof ResolveMapLinkResponse>;
