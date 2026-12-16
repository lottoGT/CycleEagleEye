/**
 * 3D 地圖版紀念影片（template 'map3d'）的契約。2026-11-29 使用者決定：
 * - 取代 Cesium 錄影的「衛星空拍版」（template 'realistic'）。map3d 上線後 server 不再接受 realistic 的新工作
 *   （400 video_template_unavailable），已產生的 realistic 影片照常下載。
 * - 畫面參考使用者給的影片：向量 3D 地圖（建物依高度長出、綠地種樹、水面）、清楚的路線、發光軌跡、
 *   地名標籤、上方數據列、小地圖、下方海拔剖面。用 three.js 在 apps/video 渲染，不用衛星照片。
 * - 配色依太陽高度（RecapMapPalette）：每個影片時刻依對應的活動時間與路線位置算太陽高度，平滑過渡，
 *   白天騎就是白天配色，騎進傍晚會慢慢轉成夜景。
 * - 發光軌跡：
 *   - 公版（riderId null）：發光軌跡與鏡頭跟領騎人（RideEvent.leaderRiderId）；沒指定就跟主集團最前面那位。
 *   - 個人版（riderId 為車手）：發光軌跡與鏡頭跟這位車手自己，整段重新渲染（不像 cute 只插照片停格）。
 *   - 其他車手只畫光點，不畫軌跡。
 *   - 個人版只在有人按「產生」時才排隊，一次渲染一部（沿用現有影片佇列）。
 * - 隱私：所有軌跡與光點都是套用 privacy.ts 規則之後的資料（server 產生場景時已過濾）。
 *
 * 地圖圖層由 server 經 Overpass 代理取得並快取（與場景物件相同的快取與失敗規則：失敗不快取、不造假）。
 */
import { z } from 'zod';

/** 地圖圖層取路線兩側多寬（公尺）：短程的基準值，也是走廊的下限 */
export const RECAP_MAP_CORRIDOR_M = 400;
/**
 * 長途時影片每秒掃過的路很長，鏡頭要拉高，看到的地面也更寬，所以走廊依路線長度加寬
 * （2026-12-01 使用者：長途鏡頭太近、場景移動太快，要拉遠，周邊範圍也要跟著變廣）。
 * - 地面（區域、道路、水域、樹）：recapMapGroundCorridorM
 * - 建物：recapMapBuildingCorridorM（比地面窄：遠處的建物在高空看不出來，又最吃資料量與渲染）
 * 兩者都是 RECAP_MAP_CORRIDOR_M 起跳、每公里加寬、到上限為止。server 抓圖與裁切、video 的地面範圍都用同一組函式。
 * 數值是起始值，實作卡量測鏡頭實際看到的地面寬度後可提出調整（改這裡的常數）。
 */
export const RECAP_MAP_GROUND_CORRIDOR_PER_KM_M = 5;
export const RECAP_MAP_GROUND_CORRIDOR_MAX_M = 3_000;
export const RECAP_MAP_BUILDING_CORRIDOR_PER_KM_M = 2;
export const RECAP_MAP_BUILDING_CORRIDOR_MAX_M = 1_200;
const corridorFor = (routeDistM: number, perKm: number, max: number) =>
  Math.round(Math.min(max, RECAP_MAP_CORRIDOR_M + perKm * Math.max(0, routeDistM) / 1000));
/** 地面要素的走廊（公尺）：36.6 km → 583、89 km → 845、357 km → 2185、589 km → 3000 */
export function recapMapGroundCorridorM(routeDistM: number): number {
  return corridorFor(routeDistM, RECAP_MAP_GROUND_CORRIDOR_PER_KM_M, RECAP_MAP_GROUND_CORRIDOR_MAX_M);
}
/** 建物的走廊（公尺）：36.6 km → 473、89 km → 578、357 km → 1114、589 km → 1200 */
export function recapMapBuildingCorridorM(routeDistM: number): number {
  return corridorFor(routeDistM, RECAP_MAP_BUILDING_CORRIDOR_PER_KM_M, RECAP_MAP_BUILDING_CORRIDOR_MAX_M);
}
/** 建物上限（超過時保留離路線近的） */
export const RECAP_MAP_MAX_BUILDINGS = 20_000;
/** 沒有高度與樓層標籤時的建物高度（公尺） */
export const RECAP_MAP_DEFAULT_BUILDING_HEIGHT_M = 7;
/** 每層樓高（公尺），用 building:levels 推算高度 */
export const RECAP_MAP_LEVEL_HEIGHT_M = 3.2;

/** [lat, lng] */
const LatLngTuple = z.tuple([z.number(), z.number()]);
/** 封閉多邊形外環（首尾不重複） */
const Ring = z.array(LatLngTuple).min(3);

export const RecapMapBuilding = z.object({
  ring: Ring,
  heightM: z.number().positive(),
  /** tag：OSM height；levels：樓層推算；default：預設值（畫面上不可假裝是真實高度，例如不標數字） */
  heightSource: z.enum(['tag', 'levels', 'default']),
});
export type RecapMapBuilding = z.infer<typeof RecapMapBuilding>;

export const RecapMapAreaKind = z.enum(['forest', 'park', 'grass', 'farmland', 'water', 'residential', 'industrial']);
export type RecapMapAreaKind = z.infer<typeof RecapMapAreaKind>;
/**
 * holes：multipolygon 的 inner 環（例如水域裡的島），每個洞都完全落在 ring 內。
 * 沒有洞時省略（舊快取也沒有這個欄位）。繪製時洞要挖空，不可填色。
 */
export const RecapMapArea = z.object({ kind: RecapMapAreaKind, ring: Ring, holes: z.array(Ring).optional() });
export type RecapMapArea = z.infer<typeof RecapMapArea>;

export const RecapMapRoadKind = z.enum(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'cycleway', 'path']);
export type RecapMapRoadKind = z.infer<typeof RecapMapRoadKind>;
export const RecapMapRoad = z.object({ kind: RecapMapRoadKind, points: z.array(LatLngTuple).min(2) });
export type RecapMapRoad = z.infer<typeof RecapMapRoad>;

/**
 * 沿線有名字的地方，直接標在 3D 地圖上（例如嘉陽高中、清泉崗機場、潭雅神綠園道、鰲峰山）。
 * 名字只用 OSM 的 name 標籤原文，沒有 name 的不收，不自己編。
 * - school：amenity=school|college|university
 * - government：amenity=townhall|police|fire_station|courthouse、office=government
 * - park：leisure=park|nature_reserve、boundary=national_park
 * - airport：aeroway=aerodrome
 * - peak：natural=peak（點）
 * - greenway：有名字的 highway=cycleway 或 route=bicycle（路線本身沿著它騎時也要標）
 * - station：railway=station
 * - hospital：amenity=hospital
 * - temple：amenity=place_of_worship
 * - attraction：tourism=attraction|viewpoint|museum|theme_park（景點）
 * - beach：natural=beach、leisure=beach_resort（例如白沙灣海水浴場）
 * - bay：natural=bay|cape（海灣、岬角，例如小南灣、鵝鑾鼻）
 * - bridge：路線實際經過的有名字的橋（T-20261202，使用者要求）。名字只用 OSM 原文：man_made=bridge 區域的 name、
 *   或 bridge=yes 道路的 bridge:name，或 name 以「橋」結尾的 bridge=yes 道路；沒名字的橋不標，不自己編。
 *   只收離路線 RECAP_MAP_BRIDGE_CORRIDOR_M 以內且路線沿著橋走的（路線從橋下穿過不算）。
 * 景點三類（attraction、beach、bay）常離路線較遠，走廊用 RECAP_MAP_SCENIC_LABEL_CORRIDOR_M。
 */
export const RecapMapLabelKind = z.enum([
  'school',
  'government',
  'park',
  'airport',
  'peak',
  'greenway',
  'station',
  'hospital',
  'temple',
  'attraction',
  'beach',
  'bay',
  'bridge',
]);
export type RecapMapLabelKind = z.infer<typeof RecapMapLabelKind>;
/** 標籤只收離路線這麼近的（大區域以「區域內離路線最近的點」判斷） */
export const RECAP_MAP_LABEL_CORRIDOR_M = 500;
/** 景點類（attraction、beach、bay）的走廊：海灣、海灘常在路線外一兩公里 */
export const RECAP_MAP_SCENIC_LABEL_CORRIDOR_M = 2000;
export const RECAP_MAP_MAX_LABELS = 300;
/** 橋的走廊：路線要真的走在橋上，GPS 誤差留 30 m */
export const RECAP_MAP_BRIDGE_CORRIDOR_M = 30;
export const RecapMapLabel = z.object({
  name: z.string().min(1),
  kind: RecapMapLabelKind,
  /** 標籤放的位置：點用點本身；區域用區域內最靠近路線的代表點；綠園道用與路線最近的點 */
  lat: z.number(),
  lng: z.number(),
  /** 路線上最近點的里程（公尺）：影片依此決定何時顯示 */
  distM: z.number(),
  /** 離路線的距離（公尺），≥ 0 */
  offRouteM: z.number().nonnegative(),
  /** 區域面積（平方公尺），點為 null；排優先順序用 */
  areaM2: z.number().nonnegative().nullable(),
});
export type RecapMapLabel = z.infer<typeof RecapMapLabel>;

/**
 * 無路線活動（自由騎）各車手自己的公開軌跡點（已套用隱私遮罩）。
 * 依各車手自己的實際騎乘路徑累計 distM，供 3D 地圖版繪製各車手彗星粒子軌跡與已走過細線。
 */
export const RecapMapRiderTrailPoint = z.object({
  t: z.number(),
  lat: z.number(),
  lng: z.number(),
  /** 沿該車手自身軌跡的累計距離（公尺） */
  distM: z.number().nonnegative(),
});
export type RecapMapRiderTrailPoint = z.infer<typeof RecapMapRiderTrailPoint>;

export const RecapMapRiderTrailSegment = z.array(RecapMapRiderTrailPoint).min(2);
export type RecapMapRiderTrailSegment = z.infer<typeof RecapMapRiderTrailSegment>;

export const RecapMapRiderTrail = z.object({
  riderId: z.string(),
  /** 已依斷線／隱私缺口切段並抽稀的軌跡段；每段至少 2 點 */
  segments: z.array(RecapMapRiderTrailSegment),
});
export type RecapMapRiderTrail = z.infer<typeof RecapMapRiderTrail>;

/** GET API.eventRecapMap：權限與 eventRecapScene 相同。沒有路線的活動回 404 */
export const RecapMapLayer = z.object({
  buildings: z.array(RecapMapBuilding),
  areas: z.array(RecapMapArea),
  roads: z.array(RecapMapRoad),
  /** 舊快取沒有這個欄位；同一個名字只出現一次（取離路線最近的） */
  labels: z.array(RecapMapLabel).optional(),
  /** 這份圖層實際用的走廊（公尺）；舊快取沒有，視為 RECAP_MAP_CORRIDOR_M */
  corridorM: z.object({ ground: z.number().positive(), buildings: z.number().positive() }).optional(),
  /** 建物超過上限被裁掉時為 true */
  truncated: z.boolean(),
  /** 例如 '© OpenStreetMap contributors (ODbL)' */
  attributions: z.array(z.string()),
  /** 終點拉遠看全程用的大範圍底圖；舊快取沒有（影片退回只畫地形） */
  overview: z.lazy(() => RecapMapOverview).optional(),
  /**
   * 無路線活動（自由騎）各車手自己的公開軌跡（已套用隱私遮罩、斷點切段與抽稀）。
   * 有路線活動省略此欄位，維持原本單一計畫路線與發光軌跡行為。
   */
  riderTrails: z.array(RecapMapRiderTrail).optional(),
});
export type RecapMapLayer = z.infer<typeof RecapMapLayer>;

/**
 * 大範圍底圖（終點拉遠、整條路線入鏡時，走廊外不再是空白）。
 * 範圍：路線外擴 RECAP_MAP_OVERVIEW_CORRIDOR_M（與 terrain.far 相同，海陸由 terrain 的海拔 ≤ 0 判斷，不另抓海岸線）。
 * 只收大尺度要素，資料來自 OSM（經 Overpass，server 代理並快取）：
 * - roads：highway=motorway|trunk|primary（含 _link 併入同類），簡化容差約 RECAP_MAP_OVERVIEW_SIMPLIFY_M；
 * - water：natural=water、landuse=reservoir、waterway=riverbank 面，面積 ≥ RECAP_MAP_OVERVIEW_MIN_AREA_M2；
 * - urban：landuse=residential|commercial|retail|industrial 面，面積 ≥ RECAP_MAP_OVERVIEW_MIN_AREA_M2；
 * - places：place=city|town 的點（name 原文，沒有 name 不收）。
 * 超過上限時保留離路線近的、面積大的，truncated 為 true。
 */
export const RECAP_MAP_OVERVIEW_CORRIDOR_M = 18_000;
export const RECAP_MAP_OVERVIEW_MIN_AREA_M2 = 200_000;
export const RECAP_MAP_OVERVIEW_SIMPLIFY_M = 30;
export const RECAP_MAP_OVERVIEW_MAX_POINTS = 200_000;
export const RecapMapOverviewRoadKind = z.enum(['motorway', 'trunk', 'primary']);
export type RecapMapOverviewRoadKind = z.infer<typeof RecapMapOverviewRoadKind>;
export const RecapMapOverviewPlaceKind = z.enum(['city', 'town']);
export type RecapMapOverviewPlaceKind = z.infer<typeof RecapMapOverviewPlaceKind>;
const OverviewPolygon = z.object({ ring: Ring, holes: z.array(Ring).optional() });
export const RecapMapOverview = z.object({
  roads: z.array(z.object({ kind: RecapMapOverviewRoadKind, points: z.array(LatLngTuple).min(2) })),
  water: z.array(OverviewPolygon),
  urban: z.array(OverviewPolygon),
  places: z.array(z.object({ name: z.string().min(1), kind: RecapMapOverviewPlaceKind, lat: z.number(), lng: z.number() })),
  /** 超過 RECAP_MAP_OVERVIEW_MAX_POINTS（所有頂點總數）被裁掉時為 true */
  truncated: z.boolean(),
});
export type RecapMapOverview = z.infer<typeof RecapMapOverview>;

/** 太陽高度（度）→ 配色。介於兩者之間時平滑混合 */
export const RECAP_MAP_DAY_SUN_ALT_DEG = 6;
export const RECAP_MAP_NIGHT_SUN_ALT_DEG = -6;
export const RecapMapPalette = z.enum(['day', 'dusk', 'night']);
export type RecapMapPalette = z.infer<typeof RecapMapPalette>;
