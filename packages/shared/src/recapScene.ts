/**
 * 團騎紀念片（手繪風，template 'cute'）的場景資料契約。
 * server 彙整成 RecapScene（API.eventRecapScene），apps/video 的模板只靠它渲染，不再另外連外部服務。
 * 設計說明：Obsidian「紀念影片工作線」2026-11-25 的使用者決定。
 */
import { z } from 'zod';
import { RouteArea, RouteRoadSegment } from './schemas.js';

// ───────────────────────── 常數 ─────────────────────────

/** 搭車判定：落後主集團超過這個距離，而且速度不合理，才算 */
export const RECAP_VEHICLE_BEHIND_M = 2000;
/** 搭車判定：坡度 ≥ 這個值（3%）的路段，速度超過 RECAP_VEHICLE_CLIMB_KPH 算不合理 */
export const RECAP_VEHICLE_CLIMB_GRADE_PCT = 3;
export const RECAP_VEHICLE_CLIMB_KPH = 35;
/** 搭車判定：任何路段持續 RECAP_VEHICLE_SUSTAIN_MS 超過這個速度算不合理 */
export const RECAP_VEHICLE_ANY_KPH = 60;
export const RECAP_VEHICLE_SUSTAIN_MS = 60_000;
/** 截斷：往前找異常前最後一段「長時間靜止」（推定等車），從靜止開始處截斷 */
export const RECAP_STILL_MAX_KPH = 2;
export const RECAP_STILL_MIN_MS = 3 * 60_000;

/** 登山王：路線最高點比起點高不到這個值，視為太平，不出登山王榜 */
export const RECAP_KOM_MIN_RISE_M = 100;
/** 團體功率榜的視窗（秒）：CP1、CP5、CP10、CP20 */
export const RECAP_GROUP_POWER_WINDOWS_S = [60, 300, 600, 1200] as const;
/** 各榜最多列幾名 */
export const RECAP_BOARD_MAX_ENTRIES = 5;

/** 地名大字：每個顯示多久、兩個之間至少隔多久（影片時間） */
export const RECAP_PLACE_TITLE_MS = 2500;
export const RECAP_PLACE_TITLE_MIN_GAP_MS = 6000;

/** 個人版影片最多放幾張自己的照片（公版不放照片） */
export const RECAP_PERSONAL_PHOTOS_MAX = 8;

/** 地形格點：近景（路線周邊）與遠景（遠山）的範圍與解析度上限 */
export const RECAP_TERRAIN_NEAR_MARGIN_M = 1500;
export const RECAP_TERRAIN_FAR_MARGIN_M = 18_000;
export const RECAP_TERRAIN_MAX_CELLS = 256 * 256;

// ───────────────────────── 搭車截斷 ─────────────────────────

/**
 * 每位車手的追蹤在哪裡結束。trackEndsAt 為 null 表示完整保留。
 * 不對外標示原因：影片、成績、網頁都不可以出現「搭車」字樣，只是不畫截斷後的軌跡。
 */
export const RiderTrackCut = z.object({
  riderId: z.string(),
  trackEndsAt: z.number().nullable(),
});
export type RiderTrackCut = z.infer<typeof RiderTrackCut>;

// ───────────────────────── 地名大字 ─────────────────────────

/**
 * landmark：整理過的地名（例如武嶺、人止關、鯉魚潭、風櫃嘴），優先；
 * township：鄉鎮市區名，去掉「區、鄉、鎮、市」字尾（例如沙鹿、萬華、獅潭）。
 */
export const RecapPlaceKind = z.enum(['landmark', 'township']);
export type RecapPlaceKind = z.infer<typeof RecapPlaceKind>;

export const RecapPlaceTitle = z.object({
  name: z.string(),
  kind: RecapPlaceKind,
  /** 路線里程（公尺）：主集團經過這裡時浮出大字 */
  distM: z.number(),
  lat: z.number(),
  lng: z.number(),
  /** 越大越優先；影片時間不夠時先保留高優先的 */
  priority: z.number().int(),
});
export type RecapPlaceTitle = z.infer<typeof RecapPlaceTitle>;

// ───────────────────────── 團體成績 ─────────────────────────

export const RecapKomBoard = z.object({
  summit: z.object({ lat: z.number(), lng: z.number(), eleM: z.number(), distM: z.number() }),
  /** 依抵達最高點的先後；截斷後才到的人不列入 */
  entries: z.array(z.object({ riderId: z.string(), reachedAt: z.number() })),
});
export type RecapKomBoard = z.infer<typeof RecapKomBoard>;

export const RecapPowerBoard = z.object({
  windowS: z.number().int(),
  /** shareMetrics 為 false 的車手不列入；watts 由高到低 */
  entries: z.array(z.object({ riderId: z.string(), watts: z.number(), estimated: z.boolean() })),
});
export type RecapPowerBoard = z.infer<typeof RecapPowerBoard>;

/** 耐力榜：每人維持在自己 CP20 以上的最長連續時間；沒有 CP20 的人不列入 */
export const RecapEnduranceBoard = z.object({
  entries: z.array(z.object({ riderId: z.string(), durationMs: z.number(), estimated: z.boolean() })),
});
export type RecapEnduranceBoard = z.infer<typeof RecapEnduranceBoard>;

/**
 * 主辦人在路線上插的登山王／衝刺王站點（RouteMarker）各一個榜，依路線里程排序。
 * 排名依第一次通過站點的先後（截斷後才到的、在隱私範圍內的點不算）。不在路線上的站點不出榜。
 */
export const RecapMarkerBoard = z.object({
  markerId: z.string(),
  kind: z.enum(['kom', 'sprint']),
  name: z.string(),
  distM: z.number(),
  lat: z.number(),
  lng: z.number(),
  entries: z.array(z.object({ riderId: z.string(), reachedAt: z.number() })),
});
export type RecapMarkerBoard = z.infer<typeof RecapMarkerBoard>;

export const RecapGroupBoards = z.object({
  /** 路線太平（RECAP_KOM_MIN_RISE_M）或沒有海拔時為 null；路線有 kom 站點時為 null，改看 markers */
  kom: RecapKomBoard.nullable(),
  /** 站點榜；路線沒有站點或舊資料為 [] 或不帶 */
  markers: z.array(RecapMarkerBoard).optional(),
  power: z.array(RecapPowerBoard),
  endurance: RecapEnduranceBoard,
});
export type RecapGroupBoards = z.infer<typeof RecapGroupBoards>;

// ───────────────────────── 天氣 ─────────────────────────

export const RecapWeatherKind = z.enum(['sunny', 'cloudy', 'rain', 'windy']);
export type RecapWeatherKind = z.infer<typeof RecapWeatherKind>;

/** 活動進行中由 server 存下的沿線天氣快照，轉成影片用的四種天氣；沒有快照為 null（影片預設晴天，並在片尾不寫天氣來源） */
export const RecapWeatherSnapshot = z.object({
  kind: RecapWeatherKind,
  capturedAt: z.number(),
  /** 資料來源的版權文字，例如「中央氣象署」 */
  attribution: z.string(),
});
export type RecapWeatherSnapshot = z.infer<typeof RecapWeatherSnapshot>;

// ───────────────────────── 地形 ─────────────────────────

/** 等距經緯度格點，heights 由西北角開始、逐列往南，長度 cols × rows，單位公尺 */
export const RecapTerrainGrid = z.object({
  west: z.number(),
  south: z.number(),
  east: z.number(),
  north: z.number(),
  cols: z.number().int(),
  rows: z.number().int(),
  heights: z.array(z.number()),
});
export type RecapTerrainGrid = z.infer<typeof RecapTerrainGrid>;

// ───────────────────────── 周邊物件與地區 ─────────────────────────

/** 沿線物件離路線最遠多少公尺才收（建築、商店） */
export const RECAP_FEATURE_MAX_FROM_ROUTE_M = 250;
/** 沿海大型風力發電機離路線最遠多少公尺才收（遠處海岸即可清楚看見） */
export const RECAP_WIND_TURBINE_MAX_FROM_ROUTE_M = 1500;
/** 魚塭（landuse=aquaculture）中心點離路線最遠多少公尺才收 */
export const RECAP_AQUACULTURE_MAX_FROM_ROUTE_M = 400;
/** 鹽山（七股鹽山）這類沿海平地地標離路線最遠多少公尺才收（距台17線約 1.5–2 km） */
export const RECAP_SALT_PILE_MAX_FROM_ROUTE_M = 2500;
/** 紅綠燈／路燈只收路線兩側這個距離內（公尺），避免非路線巷弄資料爆增 */
export const RECAP_STREET_FURNITURE_MAX_FROM_ROUTE_M = 60;
/** 紅綠燈／路燈單場景上限 */
export const RECAP_STREET_FURNITURE_MAX_COUNT = 2000;
/** 山峰、燈塔這類遠景地標離路線最遠多少公尺才收 */
export const RECAP_FAR_FEATURE_MAX_FROM_ROUTE_M = 15000;
/** 一個場景最多幾個物件（影片效能） */
export const RECAP_FEATURE_MAX_COUNT = 400;
/** 中景地形外擴（看得清楚遠處山頭的形狀，例如昆陽看合歡山） */
export const RECAP_TERRAIN_MID_MARGIN_M = 6000;

export const RecapFeatureKind = z.enum([
  'convenience_store',
  'betel_nut_stand',
  'temple',
  'church',
  'place_of_worship',
  'gas_station',
  'school',
  'train_station',
  'house',
  'apartment',
  'shed',
  'lighthouse',
  'tower',
  'landmark',
  'peak',
  'viewpoint',
  'traffic_signal',
  'street_lamp',
  'wind_turbine',
  'aquaculture',
  'salt_pile',
]);
export type RecapFeatureKind = z.infer<typeof RecapFeatureKind>;

export const RecapStreetFurnitureKind = z.enum(['traffic_signal', 'street_lamp']);
export type RecapStreetFurnitureKind = z.infer<typeof RecapStreetFurnitureKind>;

export const RecapStreetFurniture = z.object({
  kind: RecapStreetFurnitureKind,
  lat: z.number(),
  lng: z.number(),
  /** 路線上最近點的里程（公尺） */
  distM: z.number(),
  /** 離路線的橫向距離（公尺），正值在前進方向右側 */
  sideM: z.number(),
});
export type RecapStreetFurniture = z.infer<typeof RecapStreetFurniture>;

export const RecapSceneFeature = z.object({
  kind: RecapFeatureKind,
  lat: z.number(),
  lng: z.number(),
  /** 路線上最近點的里程 */
  distM: z.number(),
  /** 離路線的橫向距離，正值在前進方向右側 */
  sideM: z.number(),
  name: z.string().nullable(),
  heightM: z.number().nullable(),
  eleM: z.number().nullable(),
  /** 有專屬模型的地標（例如 'highest-convenience-store'），對應 apps/video 素材庫的 id；沒有就是 null */
  assetId: z.string().nullable(),
});
export type RecapSceneFeature = z.infer<typeof RecapSceneFeature>;

/** 路線穿過的隧道（OSM tunnel=yes 的道路），影片做隧道穿梭；長度很短的可以忽略 */
export const RECAP_TUNNEL_MIN_LENGTH_M = 60;
export const RecapTunnelSpan = z.object({ fromDistM: z.number(), toDistM: z.number(), name: z.string().nullable() });
export type RecapTunnelSpan = z.infer<typeof RecapTunnelSpan>;

/** 地區分類：決定放哪些建築與小動物 */
export const RecapZoneKind = z.enum(['mountain', 'urban', 'plain', 'coast']);
export type RecapZoneKind = z.infer<typeof RecapZoneKind>;

export const RecapZoneSpan = z.object({ fromDistM: z.number(), toDistM: z.number(), zone: RecapZoneKind });
export type RecapZoneSpan = z.infer<typeof RecapZoneSpan>;

// ───────────────────────── 場景 ─────────────────────────

export const RecapSceneTrackPoint = z.object({
  t: z.number(),
  lat: z.number(),
  lng: z.number(),
  /** 投影到路線的里程；沒有路線或偏離時為 null */
  distM: z.number().nullable(),
  /**
   * 這一點的功率（瓦）。shareMetrics 為 false 或沒有資料時省略或 null，不造假。
   * 影片在車手頭上顯示「⚡ 功率」；估算的標「估」。
   */
  powerW: z.number().nullable().optional(),
  powerEstimated: z.boolean().optional(),
});
export type RecapSceneTrackPoint = z.infer<typeof RecapSceneTrackPoint>;

export const RecapScene = z.object({
  version: z.literal(1),
  event: z.object({ id: z.string(), title: z.string(), startsAt: z.number(), endsAt: z.number() }),
  /** 完整路線（含海拔與里程）；沒有路線的活動為 null */
  route: z.array(z.object({ lat: z.number(), lng: z.number(), eleM: z.number().nullable(), distM: z.number() })).nullable(),
  riders: z.array(z.object({ id: z.string(), name: z.string(), color: z.string() })),
  /** 每位車手已截斷後的軌跡（RiderTrackCut 之後的點已移除），依 t 排序 */
  tracks: z.array(z.object({ riderId: z.string(), points: z.array(RecapSceneTrackPoint) })),
  cuts: z.array(RiderTrackCut),
  places: z.array(RecapPlaceTitle),
  boards: RecapGroupBoards,
  weather: RecapWeatherSnapshot.nullable(),
  /** mid：路線外擴 RECAP_TERRAIN_MID_MARGIN_M、解析度較高，舊場景沒有 */
  terrain: z.object({ near: RecapTerrainGrid, mid: RecapTerrainGrid.optional(), far: RecapTerrainGrid }).nullable(),
  /** 沿線建築、商店、地標、山峰；舊場景沒有 */
  features: z.array(RecapSceneFeature).optional(),
  /** 路線 60 m 內路口／路旁的紅綠燈與路燈；舊場景沒有 */
  streetFurniture: z.array(RecapStreetFurniture).optional(),
  /** 依里程的地區分類，涵蓋整條路線；舊場景沒有 */
  zones: z.array(RecapZoneSpan).optional(),
  /** 路線穿過的隧道，依里程排序、不重疊；舊場景沒有 */
  tunnels: z.array(RecapTunnelSpan).optional(),
  /**
   * 沿線行政區區段（API.routeRoadLabels 的 areas 原樣帶入：鄉鎮市區全名與縣市），依 startDistM 排序；
   * 同一區可能出現多段（繞回來）。影片依車手目前里程顯示所在行政區。查不到的路段沒有區段，不猜。舊場景沒有
   */
  areas: z.array(RouteArea).optional(),
  /**
   * 沿線道路區段（API.routeRoadLabels 的 roads 原樣帶入：路名與正規化的道路編號，例如「台26線」「屏153」），依 startDistM 排序。
   * OSM 沒有對應道路的路段沒有區段，不猜名字。影片在路線上標目前與前方的道路名。舊場景沒有
   */
  roads: z.array(RouteRoadSegment).optional(),
  /** 片尾要列的所有版權文字（地形、地圖資料、天氣） */
  attributions: z.array(z.string()),
});
export type RecapScene = z.infer<typeof RecapScene>;
