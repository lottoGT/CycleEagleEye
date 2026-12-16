/**
 * TDX 即時車流端點支援清單、縣市對照、OData $select 欄位與高架／快速道路過濾規則。
 */

/** 中文縣市名稱 → TDX City 代碼（涵蓋全臺 22 縣市，支援 臺/台） */
const COUNTY_TO_TDX_CITY: Record<string, string> = {
  基隆市: 'Keelung',
  臺北市: 'Taipei',
  台北市: 'Taipei',
  新北市: 'NewTaipei',
  桃園市: 'Taoyuan',
  新竹市: 'Hsinchu',
  新竹縣: 'HsinchuCounty',
  苗栗縣: 'MiaoliCounty',
  臺中市: 'Taichung',
  台中市: 'Taichung',
  彰化縣: 'ChanghuaCounty',
  南投縣: 'NantouCounty',
  雲林縣: 'YunlinCounty',
  嘉義市: 'Chiayi',
  嘉義縣: 'ChiayiCounty',
  臺南市: 'Tainan',
  台南市: 'Tainan',
  高雄市: 'Kaohsiung',
  屏東縣: 'PingtungCounty',
  宜蘭縣: 'YilanCounty',
  花蓮縣: 'HualienCounty',
  臺東縣: 'TaitungCounty',
  台東縣: 'TaitungCounty',
  金門縣: 'KinmenCounty',
  澎湖縣: 'PenghuCounty',
  連江縣: 'LienchiangCounty',
};

export function countyToTrafficTdxCity(county: string): string | null {
  const trimmed = county.trim();
  const norm = trimmed.replace(/台/g, '臺');
  return COUNTY_TO_TDX_CITY[norm] ?? COUNTY_TO_TDX_CITY[trimmed] ?? null;
}

/** 2026-12-07 實測支援 Section / SectionShape 的 11 縣市 */
export const TDX_TRAFFIC_SECTION_CITIES = new Set([
  'Keelung',
  'Taipei',
  'Taoyuan',
  'HsinchuCounty',
  'MiaoliCounty',
  'Taichung',
  'YunlinCounty',
  'Tainan',
  'Kaohsiung',
  'PingtungCounty',
  'YilanCounty',
]);

/** 2026-12-07 實測支援 Live 的 10 縣市（注意高雄、新竹縣缺 Live；彰化缺 SectionShape） */
export const TDX_TRAFFIC_LIVE_CITIES = new Set([
  'Keelung',
  'Taipei',
  'Taoyuan',
  'MiaoliCounty',
  'Taichung',
  'ChanghuaCounty',
  'YunlinCounty',
  'Tainan',
  'PingtungCounty',
  'YilanCounty',
]);

/** 2026-12-07 實測支援 VD / Live/VD 的 13 縣市 */
export const TDX_TRAFFIC_VD_CITIES = new Set([
  'Keelung',
  'Taipei',
  'Taoyuan',
  'HsinchuCounty',
  'Taichung',
  'NantouCounty',
  'YunlinCounty',
  'Tainan',
  'Kaohsiung',
  'PingtungCounty',
  'HualienCounty',
  'TaitungCounty',
  'KinmenCounty',
]);

export interface TrafficScopePlan {
  /** 要抓取 Section + SectionShape + Live 的範圍（永遠含 Highway） */
  sectionScopes: string[];
  /** 要抓取 VD + Live/VD 的範圍（永遠含 Highway） */
  vdScopes: string[];
}

/**
 * 依路線經過的縣市決定要向 TDX 查詢的範圍（永遠含省道 Highway，並只對有實際支援的縣市發請求）。
 * 新北市等完全不支援的縣市不會發出無效 City 請求。
 */
export function planTrafficScopes(counties: readonly string[]): TrafficScopePlan {
  const sectionScopes = ['Highway'];
  const vdScopes = ['Highway'];
  const seenCity = new Set<string>();

  for (const county of counties) {
    const city = countyToTrafficTdxCity(county);
    if (!city || seenCity.has(city)) continue;
    seenCity.add(city);
    if (TDX_TRAFFIC_SECTION_CITIES.has(city) && TDX_TRAFFIC_LIVE_CITIES.has(city)) {
      sectionScopes.push(city);
    }
    if (TDX_TRAFFIC_VD_CITIES.has(city)) {
      vdScopes.push(city);
    }
  }

  return { sectionScopes, vdScopes };
}

export function tdxScopePath(kind: 'Section' | 'SectionShape' | 'Live' | 'VD' | 'Live/VD', scope: string): string {
  return scope === 'Highway' ? `/v2/Road/Traffic/${kind}/Highway` : `/v2/Road/Traffic/${kind}/City/${scope}`;
}

export const TDX_SELECT_SECTION = ['SectionID', 'SectionName', 'RoadID', 'RoadName', 'RoadClass', 'RoadDirection'] as const;
export const TDX_SELECT_SECTION_SHAPE = ['SectionID', 'Geometry'] as const;
export const TDX_SELECT_LIVE = ['SectionID', 'TravelTime', 'TravelSpeed', 'CongestionLevel', 'DataCollectTime'] as const;
export const TDX_SELECT_VD = ['VDID', 'BiDirectional', 'PositionLon', 'PositionLat', 'RoadName', 'RoadClass', 'DetectionLinks'] as const;
export const TDX_SELECT_VD_LIVE = ['VDID', 'Status', 'DataCollectTime', 'LinkFlows'] as const;

/** 排除 RoadClass：0 國道、1 快速公路、2 市區快速道路與高架、7 匝道 */
export const EXCLUDED_ROAD_CLASSES = new Set([0, 1, 2, 7]);
/** 排除路名含「高架」「快速」「引道」的路段 */
export const EXCLUDED_ROAD_NAME_RE = /高架|快速|引道/;

export function isExcludedRoad(roadClass: number | string | null | undefined, ...names: (string | null | undefined)[]): boolean {
  if (roadClass !== undefined && roadClass !== null && roadClass !== '') {
    const n = Number(roadClass);
    if (Number.isFinite(n) && EXCLUDED_ROAD_CLASSES.has(n)) return true;
  }
  for (const name of names) {
    if (name && EXCLUDED_ROAD_NAME_RE.test(name)) return true;
  }
  return false;
}

export function extractTdxArray<T>(raw: unknown, keys: readonly string[]): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const k of keys) {
      if (Array.isArray(obj[k])) return obj[k] as T[];
    }
  }
  return [];
}
