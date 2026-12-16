/**
 * 團騎紀念片的地名庫：路線經過觸發半徑內才會浮出大字（見 shared/recapSceneCalc.ts 的 buildPlaces）。
 *
 * 座標全部來自 OpenStreetMap（Overpass／Nominatim，2026-11-25 逐筆查證，source 欄是 OSM 物件編號）。
 * 同名的多筆是「同一個名字的不同地點」（例如全台有好幾個鯉魚潭），路線只會經過其中一個；
 * 同一條路線同時經過兩筆同名時，只留里程較前的一筆。
 * 線狀地名（藍色公路）用代表點加較大的半徑。
 * 資料授權：© OpenStreetMap contributors（ODbL），片尾標示見 RECAP_OSM_ATTRIBUTION。
 */
import type { LandmarkDef } from '@cgel/shared';

export const RECAP_OSM_ATTRIBUTION = '地名、周邊物件與行政區：© OpenStreetMap contributors（ODbL）';

/** 一般地名與武嶺路線地名的優先序；武嶺是終點，最高 */
const P_LOCAL = 80;
const P_WULING_ROUTE = 100;
const P_WULING = 120;

/** 藍色公路（台中大肚山華南路）：不再用單一代表點，改用 Overpass 查華南路幾何並判定沿路 ≥ 500 m */
export const BLUE_HIGHWAY_NAME = '藍色公路';
export const BLUE_HIGHWAY_PRIORITY = P_LOCAL;
export const HUANAN_ROAD_NAME = '華南路';
/** 台中大肚、龍井一帶外框，用來限制華南路查詢與避免無關路線發出請求 */
export const HUANAN_ROAD_BBOX = { south: 24.11, west: 120.5, north: 24.22, east: 120.62 } as const;

export interface LandmarkSource extends LandmarkDef {
  /** OSM 物件（n = node、w = way、r = relation）與用來定位的 tag */
  source: string;
}

export const LANDMARKS: readonly LandmarkSource[] = [
  // ── 大甲、獅潭一帶 ──
  { name: '大甲', lat: 24.34664, lng: 120.62396, radiusM: 1500, priority: P_LOCAL, source: 'n13341829087 place=hamlet（Nominatim 的大甲車站 24.34425,120.62729 同區）' },
  { name: '鯉魚潭', lat: 24.35279, lng: 120.74686, radiusM: 1000, priority: P_LOCAL, source: 'n2797948922 place=hamlet（苗栗三義鯉魚潭村）' },
  { name: '鯉魚潭', lat: 24.34387, lng: 120.78303, radiusM: 1000, priority: P_LOCAL, source: 'n11436678681 tourism=viewpoint（鯉魚潭水庫大壩）' },
  { name: '鯉魚潭', lat: 23.96113, lng: 120.99714, radiusM: 800, priority: P_LOCAL, source: 'w172137419 natural=water（南投埔里）' },
  { name: '鯉魚潭', lat: 23.92976, lng: 121.51053, radiusM: 1000, priority: P_LOCAL, source: 'w19792475 natural=water（花蓮壽豐）' },
  { name: '獅潭', lat: 24.53978, lng: 120.9205, radiusM: 1200, priority: P_LOCAL, source: 'n60655879 place=town（獅潭鄉）' },
  { name: '赤崁頂', lat: 24.08596, lng: 120.8182, radiusM: 800, priority: P_LOCAL, source: 'n9406638915 tourism=viewpoint（台中太平）' },
  { name: '仙山', lat: 24.5447, lng: 120.9472, radiusM: 800, priority: P_LOCAL, source: 'n4157593067 place=hamlet（獅潭鄉；山頂 n2659173937 24.54256,120.95297）' },
  { name: '風櫃嘴', lat: 25.13202, lng: 121.59785, radiusM: 800, priority: P_LOCAL, source: 'n4531487533 place=locality（台北士林，陽明山）' },
  { name: '望高寮', lat: 24.14377, lng: 120.58195, radiusM: 800, priority: P_LOCAL, source: 'w342742388 leisure=park（大肚，望高寮夜景公園）' },
  { name: '望高寮', lat: 24.139, lng: 120.75259, radiusM: 600, priority: P_LOCAL, source: 'n13438965377 historic=memorial（三汀山望高寮）' },
  // ── 武嶺路線（埔里 → 武嶺） ──
  { name: '地理中心碑', lat: 23.9741, lng: 120.97991, radiusM: 800, priority: P_WULING_ROUTE, source: 'n769654072 historic=memorial（台灣地理中心碑）' },
  { name: '人止關', lat: 24.008, lng: 121.10958, radiusM: 600, priority: P_WULING_ROUTE, source: 'n4599103104 tourism=attraction' },
  { name: '霧社', lat: 24.02152, lng: 121.13199, radiusM: 1000, priority: P_WULING_ROUTE, source: 'n412681343 place=village' },
  { name: '清境', lat: 24.05852, lng: 121.16269, radiusM: 1500, priority: P_WULING_ROUTE, source: 'n1660565290 place=village（清境農場）' },
  { name: '最高小七', lat: 24.06672, lng: 121.16784, radiusM: 500, priority: P_WULING_ROUTE, source: 'w372425171 brand=7-Eleven ele=2050（另 n12558834354「清境最高便利商店」ele=2052，相距 40 m）' },
  { name: '翠峰', lat: 24.10473, lng: 121.19567, radiusM: 800, priority: P_WULING_ROUTE, source: 'n3125053549 place=hamlet（南投仁愛）' },
  { name: '鳶峰', lat: 24.1177, lng: 121.23679, radiusM: 800, priority: P_WULING_ROUTE, source: 'n3125052764 place=hamlet' },
  { name: '昆陽', lat: 24.12224, lng: 121.27203, radiusM: 800, priority: P_WULING_ROUTE, source: 'n3125053550 place=hamlet' },
  { name: '武嶺', lat: 24.13711, lng: 121.27614, radiusM: 600, priority: P_WULING, source: 'n4178258752 natural=saddle ele=3275' },
];
