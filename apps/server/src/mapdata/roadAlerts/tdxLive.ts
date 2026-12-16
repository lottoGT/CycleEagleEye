/**
 * TDX 即時道路事件（LiveEvent/Highway、LiveEvent/City）與最新消息（News/Highway）的
 * 解析、EventID 去重、跨區錯放過濾、WKT 幾何與里程解析，以及路線比對。
 */
import {
  ROAD_ALERTS_CORRIDOR_M,
  RouteCorridor,
  haversineM,
  type BicycleImpact,
  type LatLng,
  type RoadAlert,
} from '@cgel/shared';
import { normalizeRef } from '../roadMatch.js';

/** TDX LiveEvent/City 實測支援的 14 縣市 */
export const TDX_LIVE_EVENT_CITIES = new Set([
  'Taipei',
  'NewTaipei',
  'Taoyuan',
  'Taichung',
  'Tainan',
  'Kaohsiung',
  'Keelung',
  'MiaoliCounty',
  'YunlinCounty',
  'ChiayiCounty',
  'Chiayi',
  'PingtungCounty',
  'YilanCounty',
  'KinmenCounty',
]);

/** 中文縣市名稱 → TDX City 代碼（支援 臺/台） */
const COUNTY_TO_TDX_CITY: Record<string, string> = {
  臺北市: 'Taipei',
  台北市: 'Taipei',
  新北市: 'NewTaipei',
  桃園市: 'Taoyuan',
  臺中市: 'Taichung',
  台中市: 'Taichung',
  臺南市: 'Tainan',
  台南市: 'Tainan',
  高雄市: 'Kaohsiung',
  基隆市: 'Keelung',
  苗栗縣: 'MiaoliCounty',
  雲林縣: 'YunlinCounty',
  嘉義縣: 'ChiayiCounty',
  嘉義市: 'Chiayi',
  屏東縣: 'PingtungCounty',
  宜蘭縣: 'YilanCounty',
  金門縣: 'KinmenCounty',
};

interface CountyBox {
  name: string;
  tdxCity: string | null;
  south: number;
  west: number;
  north: number;
  east: number;
}

const TAIWAN_COUNTY_BOXES: readonly CountyBox[] = [
  { name: '臺北市', tdxCity: 'Taipei', south: 24.96, west: 121.45, north: 25.21, east: 121.67 },
  { name: '新北市', tdxCity: 'NewTaipei', south: 24.67, west: 121.28, north: 25.30, east: 122.01 },
  { name: '基隆市', tdxCity: 'Keelung', south: 25.06, west: 121.66, north: 25.17, east: 121.81 },
  { name: '桃園市', tdxCity: 'Taoyuan', south: 24.58, west: 120.98, north: 25.12, east: 121.48 },
  { name: '新竹市', tdxCity: null, south: 24.75, west: 120.89, north: 24.86, east: 121.03 },
  { name: '新竹縣', tdxCity: null, south: 24.42, west: 120.95, north: 24.95, east: 121.40 },
  { name: '苗栗縣', tdxCity: 'MiaoliCounty', south: 24.28, west: 120.62, north: 24.75, east: 121.26 },
  { name: '臺中市', tdxCity: 'Taichung', south: 24.00, west: 120.46, north: 24.45, east: 121.45 },
  { name: '彰化縣', tdxCity: null, south: 23.78, west: 120.26, north: 24.20, east: 120.68 },
  { name: '南投縣', tdxCity: null, south: 23.43, west: 120.61, north: 24.24, east: 121.35 },
  { name: '雲林縣', tdxCity: 'YunlinCounty', south: 23.51, west: 120.12, north: 23.85, east: 120.73 },
  { name: '嘉義市', tdxCity: 'Chiayi', south: 23.45, west: 120.41, north: 23.52, east: 120.51 },
  { name: '嘉義縣', tdxCity: 'ChiayiCounty', south: 23.21, west: 120.11, north: 23.64, east: 120.95 },
  { name: '臺南市', tdxCity: 'Tainan', south: 22.88, west: 120.02, north: 23.42, east: 120.66 },
  { name: '高雄市', tdxCity: 'Kaohsiung', south: 22.47, west: 120.17, north: 23.47, east: 121.05 },
  { name: '屏東縣', tdxCity: 'PingtungCounty', south: 21.89, west: 120.34, north: 22.89, east: 120.91 },
  { name: '宜蘭縣', tdxCity: 'YilanCounty', south: 24.30, west: 121.32, north: 24.99, east: 121.99 },
  { name: '花蓮縣', tdxCity: null, south: 23.09, west: 121.02, north: 24.37, east: 121.78 },
  { name: '臺東縣', tdxCity: null, south: 22.19, west: 120.72, north: 23.45, east: 121.55 },
  { name: '金門縣', tdxCity: 'KinmenCounty', south: 24.37, west: 118.21, north: 24.53, east: 118.48 },
  { name: '澎湖縣', tdxCity: null, south: 23.18, west: 119.31, north: 23.82, east: 119.73 },
  { name: '連江縣', tdxCity: null, south: 25.94, west: 119.90, north: 26.40, east: 120.52 },
];

export function countyToTdxCity(county: string): string | null {
  const norm = county.trim().replace(/台/g, '臺');
  return COUNTY_TO_TDX_CITY[norm] ?? COUNTY_TO_TDX_CITY[county.trim()] ?? null;
}

/** 無 OSM 行政區資料時，以簡易縣市外框推測路線可能經過的縣市 */
export function inferCountiesFromPoints(points: readonly LatLng[]): string[] {
  const found = new Set<string>();
  for (const p of points) {
    for (const box of TAIWAN_COUNTY_BOXES) {
      if (p.lat >= box.south && p.lat <= box.north && p.lng >= box.west && p.lng <= box.east) {
        found.add(box.name);
      }
    }
  }
  return [...found];
}

// ───────────────────────── TDX 原始資料型別 ─────────────────────────

export interface TdxLiveEventRow {
  EventID?: string;
  EventTitle?: string;
  Description?: string;
  EventType?: number | string;
  EventSubType?: number | string;
  EffectiveTime?: string;
  ExpireTime?: string;
  Positions?: string;
  Geometry?: string;
  LocationType?: number | string;
  Location?: {
    FreeExpressHighway?: {
      Road?: string;
      Direction?: string;
      StartKM?: string;
      EndKM?: string;
    };
    Other?: string;
  };
  Impact?: string;
  Source?: string;
  PublishTime?: string;
  LastUpdateTime?: string;
}

export interface TdxNewsRow {
  NewsID?: string;
  Title?: string;
  NewsCategory?: number | string;
  Description?: string;
  PublishTime?: string;
  StartTime?: string;
  EndTime?: string;
  NewsURL?: string;
}

const EVENT_TYPE_LABEL: Record<number, string> = {
  1: '事故',
  2: '施工',
  3: '壅塞',
  4: '特殊管制',
  5: '天氣',
  6: '災害',
  7: '活動',
  8: '異常告警',
};

const NEWS_CATEGORY_LABEL: Record<number, string> = {
  1: '交通管制',
  2: '事故',
  3: '壅塞',
  4: '施工',
  99: '最新消息',
};

// ───────────────────────── WKT 與幾何解析 ─────────────────────────

/** 解析 WKT 內的座標（lng lat [z]），回傳多條折線 */
export function parseWktPolylines(wkt: string | undefined | null): LatLng[][] {
  if (!wkt || typeof wkt !== 'string') return [];
  const trimmed = wkt.trim();
  if (!trimmed) return [];

  // 抽出最內層括號內的座標序列，例如 (121.5 25.0, 121.6 25.1)
  const lines: LatLng[][] = [];
  const innerGroupRe = /\(([^()]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = innerGroupRe.exec(trimmed)) !== null) {
    const pts: LatLng[] = [];
    for (const part of m[1]!.split(',')) {
      const nums = part
        .trim()
        .split(/\s+/)
        .map(Number)
        .filter((n) => Number.isFinite(n));
      if (nums.length >= 2) {
        const lng = nums[0]!;
        const lat = nums[1]!;
        if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          pts.push({ lat, lng });
        }
      }
    }
    if (pts.length > 0) lines.push(pts);
  }
  return lines;
}

function sampleSegment(a: LatLng, b: LatLng, stepM = 100): LatLng[] {
  const dist = haversineM(a, b);
  const steps = Math.floor(dist / stepM);
  const out = [a];
  for (let i = 1; i <= steps; i++) {
    const t = i / (steps + 1);
    out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });
  }
  out.push(b);
  return out;
}

type RoutePass = NonNullable<RoadAlert['routePasses']>[number];

function locatePolylinesOnRoute(
  corridor: RouteCorridor,
  polylines: readonly LatLng[][],
  maxOffsetM: number,
) {
  const hits = [];
  for (const line of polylines) {
    const pts =
      line.length <= 1
        ? line
        : line.flatMap((p, idx) => (idx < line.length - 1 ? sampleSegment(p, line[idx + 1]!) : []));
    for (const pt of pts) {
      for (const hit of corridor.locatePasses(pt, maxOffsetM)) hits.push({ ...hit, pt });
    }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.routeDistM - b.routeDistM);

  // 折線每 100 m 取樣，將相鄰投影連成區間。獨立點位不可跨過折返段畫成管制區間。
  const gapM = polylines.some((line) => line.length > 1) ? 200 : 0;
  const passes: RoutePass[] = [];
  let best = hits[0]!;
  let start = 0;
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]!;
    if (start === 0 && hit.offRouteM < best.offRouteM) best = hit;
    const next = hits[i + 1];
    if (next && next.routeDistM - hit.routeDistM <= gapM) continue;
    const from = hits[start]!.routeDistM;
    passes.push({
      routeKm: round1(from / 1000),
      routeEndKm: hit.routeDistM > from + 50 ? round1(hit.routeDistM / 1000) : null,
    });
    start = i + 1;
  }
  return { passes, repPoint: best.pt, offRouteM: best.offRouteM };
}

// ───────────────────────── 錯放事件偵測 ─────────────────────────

interface RegionRule {
  id: string;
  patterns: readonly [region: RegExp, ...landmarks: RegExp[]];
  south: number;
  west: number;
  north: number;
  east: number;
}

const REGION_PAD_DEG = 0.25; // 約 28 km 緩衝，避免交界城鎮誤濾

const REGION_RULES: readonly RegionRule[] = [
  { id: '花蓮', patterns: [/花蓮[縣市]?|花蓮(?![路街巷弄段橋])/, /新城路段|馬太鞍|太魯閣|壽豐|玉里|瑞穗|鳳林|秀林/], south: 23.09, west: 121.02, north: 24.37, east: 121.78 },
  { id: '臺東', patterns: [/[臺台]東[縣市]?|[臺台]東(?![路街巷弄段橋])/, /關山鎮?|池上鄉?|太麻里|知本|成功鎮?|大武/], south: 22.19, west: 120.72, north: 23.45, east: 121.55 },
  { id: '南投', patterns: [/南投[縣市]?|南投(?![路街巷弄段橋])/, /合歡山|武嶺|清境|霧社|塔塔加|草坪頭|水里|信義鄉|埔里/], south: 23.43, west: 120.61, north: 24.24, east: 121.35 },
  { id: '高雄', patterns: [/高雄[市縣]?|高雄(?![路街巷弄段橋])/], south: 22.47, west: 120.17, north: 23.47, east: 121.05 },
  { id: '屏東', patterns: [/屏東[縣市]?|屏東(?![路街巷弄段橋])/, /墾丁|恆春|楓港|南迴/], south: 21.89, west: 120.34, north: 22.89, east: 120.91 },
  { id: '臺南', patterns: [/[臺台]南[市縣]?|[臺台]南(?![路街巷弄段橋])/], south: 22.88, west: 120.02, north: 23.42, east: 120.66 },
  { id: '嘉義', patterns: [/嘉義[市縣]?|嘉義(?![路街巷弄段橋])/, /阿里山/], south: 23.21, west: 120.11, north: 23.64, east: 120.95 },
  { id: '雲林', patterns: [/雲林[縣]?|雲林(?![路街巷弄段橋])/], south: 23.51, west: 120.12, north: 23.85, east: 120.73 },
  { id: '彰化', patterns: [/彰化[縣市]?|彰化(?![路街巷弄段橋])/], south: 23.78, west: 120.26, north: 24.20, east: 120.68 },
  { id: '臺中', patterns: [/[臺台]中[市縣]?|[臺台]中(?![路街巷弄段橋])/, /梨山|谷關|德基/], south: 24.00, west: 120.46, north: 24.45, east: 121.45 },
  { id: '苗栗', patterns: [/苗栗[縣市]?|苗栗(?![路街巷弄段橋])/], south: 24.28, west: 120.62, north: 24.75, east: 121.26 },
  { id: '新竹', patterns: [/新竹[市縣]?|新竹(?![路街巷弄段橋])/], south: 24.42, west: 120.89, north: 24.95, east: 121.40 },
  { id: '桃園', patterns: [/桃園[市縣]?|桃園(?![路街巷弄段橋])/], south: 24.58, west: 120.98, north: 25.12, east: 121.48 },
  { id: '宜蘭', patterns: [/宜蘭[縣市]?|宜蘭(?![路街巷弄段橋])/], south: 24.30, west: 121.32, north: 24.99, east: 121.99 },
  { id: '基隆', patterns: [/基隆[市]?|基隆(?![路街巷弄段橋])/], south: 25.06, west: 121.66, north: 25.17, east: 121.81 },
  { id: '雙北', patterns: [/[臺台]北[市]?|新北市|[臺台]北(?![路街巷弄段橋])/], south: 24.67, west: 121.28, north: 25.30, east: 122.01 },
  { id: '金門', patterns: [/金門[縣]?|金門(?![路街巷弄段橋])/], south: 24.37, west: 118.21, north: 24.53, east: 118.48 },
  { id: '澎湖', patterns: [/澎湖[縣]?|澎湖(?![路街巷弄段橋])/], south: 23.18, west: 119.31, north: 23.82, east: 119.73 },
  { id: '連江', patterns: [/連江[縣]?|馬祖(?![路街巷弄段橋])/], south: 25.94, west: 119.90, north: 26.40, east: 120.52 },
];

/**
 * 檢查事件文字敘述的縣市／地標與座標是否明顯矛盾（例如文字寫花蓮、座標卻落在台北市中心）。
 */
export function isMisplacedEvent(ev: TdxLiveEventRow, pt: LatLng): boolean {
  const text = [ev.Location?.Other, ev.EventTitle, ev.Description]
    .filter(Boolean)
    .join(' ');
  if (!text) return false;
  const mentioned = REGION_RULES.filter((r) => r.patterns.some((re) => re.test(text)));
  if (mentioned.length === 0) return false;
  return !mentioned.some(
    (r) =>
      pt.lat >= r.south - REGION_PAD_DEG &&
      pt.lat <= r.north + REGION_PAD_DEG &&
      pt.lng >= r.west - REGION_PAD_DEG &&
      pt.lng <= r.east + REGION_PAD_DEG,
  );
}

// ───────────────────────── 公路編號與里程解析 ─────────────────────────

const CN_DIGIT: Record<string, string> = {
  零: '0',
  〇: '0',
  一: '1',
  二: '2',
  三: '3',
  四: '4',
  五: '5',
  六: '6',
  七: '7',
  八: '8',
  九: '9',
};

/** 把中文公路數字轉成阿拉伯數字，例如「臺九線」→「台9線」、「台十四甲」→「台14甲」 */
export function normalizeChineseHighwayText(raw: string): string {
  return raw
    .replace(/臺/g, '台')
    .replace(/[十廿]([一二三四五六七八九])?/g, (m, d?: string) => {
      const tens = m.startsWith('廿') ? '2' : '1';
      return `${tens}${d ? CN_DIGIT[d] ?? d : '0'}`;
    })
    .replace(/[零〇一二三四五六七八九]/g, (c) => CN_DIGIT[c] ?? c);
}

/** 從文字或 Road 欄位抽出正規化後的省道／臨時支線／縣市道名稱 */
export function extractHighwayRefs(text: string): string[] {
  // 「台61 147K」的路號與里程之間要留分隔，不能連成「台61147K」。
  const norm = normalizeChineseHighwayText(text).replace(/\s+(?=\d{1,3}(?:\.\d+)?\s*[kK])/g, '|').replace(/\s+/g, '');
  const found = new Set<string>();

  // 臨時支線優先：台8臨37線、台8線臨37線、台20臨105線
  for (const m of norm.matchAll(/台(\d{1,3})線?臨(\d{1,3})線?/g)) {
    found.add(`台${m[1]}臨${m[2]}線`);
  }
  // 去除「臨XX」後再抓主線省道，避免「台8臨37線」又重複抓出「台8線」
  const withoutBranch = norm.replace(/台\d{1,3}線?臨\d{1,3}線?/g, '');
  for (const m of withoutBranch.matchAll(/台(\d{1,3})([甲乙丙丁])?線?/g)) {
    found.add(`台${m[1]}${m[2] ?? ''}線`);
  }
  // 縣市道：縣道139、市道106
  for (const m of norm.matchAll(/(縣|市)道(\d{1,3})([甲乙丙丁])?/g)) {
    const r = normalizeRef(`${m[1]}道${m[2]}${m[3] ?? ''}`);
    if (r) found.add(r);
  }
  return [...found];
}

function parseSingleMileageKm(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim().replace(/,/g, '');
  // 114K+600 或 114k+600
  let m = /^(\d{1,3}(?:\.\d+)?)\s*[kK]\s*\+\s*(\d{1,3})$/.exec(s);
  if (m) return Number(m[1]) + Number(m[2]) / 1000;
  // 114.6K 或 114K
  m = /^(\d{1,3}(?:\.\d+)?)\s*[kK]$/.exec(s);
  if (m) return Number(m[1]);
  return null;
}

export interface ParsedMileage {
  startKm: number;
  endKm: number;
  text: string;
}

/** 從結構化 StartKM/EndKM 與自由文字解析里程起迄 */
export function parseMileageRange(ev: TdxLiveEventRow): ParsedMileage | null {
  const fwy = ev.Location?.FreeExpressHighway;
  const structStart = parseSingleMileageKm(fwy?.StartKM);
  const structEnd = parseSingleMileageKm(fwy?.EndKM);

  const combinedText = [ev.EventTitle, ev.Description].filter(Boolean).join(' ');
  const rangeRe = /(\d{1,3}(?:\.\d+)?\s*[kK](?:\s*\+\s*\d{1,3})?)\s*(?:[~～\-－–—至到])\s*(\d{1,3}(?:\.\d+)?\s*[kK](?:\s*\+\s*\d{1,3})?)/g;
  let best: ParsedMileage | null = null;

  for (const m of combinedText.matchAll(rangeRe)) {
    const a = parseSingleMileageKm(m[1]);
    const b = parseSingleMileageKm(m[2]);
    if (a === null || b === null) continue;
    const startKm = Math.min(a, b);
    const endKm = Math.max(a, b);
    if (!best || endKm - startKm > best.endKm - best.startKm) {
      best = { startKm, endKm, text: `${m[1]!.replace(/\s+/g, '')}~${m[2]!.replace(/\s+/g, '')}` };
    }
  }

  if (best && best.endKm > best.startKm) return best;

  if (structStart !== null && structEnd !== null && structEnd !== structStart) {
    const startKm = Math.min(structStart, structEnd);
    const endKm = Math.max(structStart, structEnd);
    return { startKm, endKm, text: `${fwy!.StartKM}~${fwy!.EndKM}` };
  }

  if (best) return best;
  if (structStart !== null) {
    return { startKm: structStart, endKm: structStart, text: fwy!.StartKM! };
  }
  const singleMatch = /\b(\d{1,3}(?:\.\d+)?\s*[kK](?:\s*\+\s*\d{1,3})?)/.exec(combinedText);
  if (singleMatch) {
    const km = parseSingleMileageKm(singleMatch[1]);
    if (km !== null) return { startKm: km, endKm: km, text: singleMatch[1]!.replace(/\s+/g, '') };
  }
  return null;
}

// ───────────────────────── 去重、影響分類與比對 ─────────────────────────

/** 依 EventID 保留最新版；同一版有不同點位時保留各自的幾何，避免折返命中遺失 */
export function deduplicateLiveEvents(rows: readonly TdxLiveEventRow[]): TdxLiveEventRow[] {
  const byId = new Map<string, TdxLiveEventRow>();
  const noId: TdxLiveEventRow[] = [];
  for (const row of rows) {
    const id = row.EventID?.trim();
    if (!id) {
      noId.push(row);
      continue;
    }
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, row);
      continue;
    }
    const prevTs = prev.LastUpdateTime ? Date.parse(prev.LastUpdateTime) : 0;
    const curTs = row.LastUpdateTime ? Date.parse(row.LastUpdateTime) : 0;
    if (Number.isFinite(curTs) && curTs > prevTs) {
      byId.set(id, row);
    } else if (curTs === prevTs) {
      const geometries = new Set([prev.Geometry, row.Geometry, row.Positions]);
      geometries.delete(prev.Positions);
      const lines = [...geometries].filter(Boolean);
      if (lines.length) {
        byId.set(id, { ...prev, Geometry: lines.length === 1 ? lines[0] : `GEOMETRYCOLLECTION(${lines.join(',')})` });
      }
    }
  }
  return [...byId.values(), ...noId];
}

function classifyLiveBicycleImpact(text: string, eventType?: number): {
  affectsBicycle: boolean;
  bicycleImpact: BicycleImpact;
  bicycleNote: string | null;
} {
  if (/機慢車.{0,8}不受|自行車.{0,8}不受/.test(text)) {
    return { affectsBicycle: false, bicycleImpact: 'unaffected', bicycleNote: '依公告文字，自行車不受本項限制' };
  }
  if (/全線封閉|雙向封閉|預警性?封閉|禁止通行|交通中斷|道路阻斷|禁行自行車|禁止自行車|禁行機慢車/.test(text)) {
    return { affectsBicycle: true, bicycleImpact: 'prohibited', bicycleNote: '路段封閉或禁止通行，自行車請勿進入' };
  }
  if (/管制放行|整點放行|分段放行|單線雙向|高乘載|輪放/.test(text) || eventType === 4) {
    return { affectsBicycle: true, bicycleImpact: 'restricted', bicycleNote: '路段實施管制放行，需依現場交管通行' };
  }
  return { affectsBicycle: true, bicycleImpact: 'caution', bicycleNote: '沿線有即時交通事件或施工，行經請注意安全' };
}

function isExpired(endStr: string | undefined, nowMs: number): boolean {
  if (!endStr) return false;
  const ts = Date.parse(endStr);
  return Number.isFinite(ts) && ts < nowMs;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

// 路線累積距離無法換算成公路里程樁，限制同公路長區間的單點可偏離路線多遠。
const LONG_RANGE_MAX_OFFSET_M = 15_000;
const LONG_RANGE_MIN_KM = 0.5;
const MILEAGE_MARGIN_KM = 3;

type MileageBounds = Pick<ParsedMileage, 'startKm' | 'endKm'>;
type RoadMileage = Map<string, MileageBounds>;

// 只採用走廊命中的公路里程。所有事件都定位後才篩選，避免順序影響結果或區間逐步外擴。
function inferRoadMileage(matches: LiveMatch[]): RoadMileage {
  const ranges: RoadMileage = new Map();
  for (const { alert, road, mileage } of matches) {
    if (alert.routeKm === null || !mileage || road === '未標明道路') continue;
    const prev = ranges.get(road);
    ranges.set(road, {
      startKm: Math.min(prev?.startKm ?? Infinity, mileage.startKm),
      endKm: Math.max(prev?.endKm ?? -Infinity, mileage.endKm),
    });
  }
  return ranges;
}

function overlapsRoute(mileage: MileageBounds, bounds: MileageBounds | undefined): boolean {
  return !bounds || (mileage.endKm >= bounds.startKm - MILEAGE_MARGIN_KM &&
    mileage.startKm <= bounds.endKm + MILEAGE_MARGIN_KM);
}

interface LiveMatch {
  alert: RoadAlert;
  road: string;
  mileage: ParsedMileage | null;
}

function mergeLiveMatches(matches: LiveMatch[]): RoadAlert[] {
  // 精確命中優先，第一筆的座標和里程仍供地圖定位。
  matches.sort((a, b) => (a.alert.routeKm ?? Infinity) - (b.alert.routeKm ?? Infinity));
  const seen = new Map<string, RoadAlert>();
  const result: RoadAlert[] = [];
  for (const { alert, road, mileage } of matches) {
    // 沒有公路里程時只做 EventID 去重，避免把不同路口的「施工」合併。
    if (!mileage || road === '未標明道路') {
      result.push(alert);
      continue;
    }
    const key = JSON.stringify([road, mileage.startKm, mileage.endKm, alert.description.replace(/\s+/g, '')]);
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, alert);
      result.push(alert);
      continue;
    }
    if (prev.routeKm === null || alert.routeKm === null) continue;
    const passes = [
      ...(prev.routePasses ?? [{ routeKm: prev.routeKm, routeEndKm: prev.routeEndKm }]),
      ...(alert.routePasses ?? [{ routeKm: alert.routeKm, routeEndKm: alert.routeEndKm }]),
    ].sort((a, b) => a.routeKm - b.routeKm);
    const unique = passes.filter((p, i) => !i || p.routeKm !== passes[i - 1]!.routeKm);
    if (unique.length > 1) prev.routePasses = unique;
  }
  return result;
}

interface LiveEventOptions {
  events: readonly TdxLiveEventRow[];
  corridor: RouteCorridor;
  routeRoads: readonly string[];
  now: number;
}

export function matchLiveEventsToRoute(opts: LiveEventOptions): RoadAlert[] {
  return matchLiveEventsWithMileage(opts).alerts;
}

export function matchLiveEventsWithMileage(opts: LiveEventOptions) {
  const routeRoads = new Set(opts.routeRoads.map((r) => normalizeRef(r) ?? r));
  const deduped = deduplicateLiveEvents(opts.events);
  const matches: LiveMatch[] = [];

  for (const ev of deduped) {
    if (isExpired(ev.ExpireTime, opts.now)) continue;
    const title = ev.EventTitle?.trim() || '';
    const desc = ev.Description?.trim() || title;
    if (!title && !desc) continue;

    const posLines = parseWktPolylines(ev.Positions);
    const geomLines = parseWktPolylines(ev.Geometry);
    const allLines = [...geomLines, ...posLines];
    const firstPt = posLines[0]?.[0] ?? geomLines[0]?.[0] ?? null;

    if (firstPt && isMisplacedEvent(ev, firstPt)) continue;

    // 結構化路名優先，避免將改道指示提到的其他公路當成事件所在道路。
    const roadDisplay = ev.Location?.FreeExpressHighway?.Road?.trim() ||
      extractHighwayRefs(`${title} ${desc}`)[0] || ev.Location?.Other?.trim() || '未標明道路';
    const road = normalizeRef(roadDisplay) ?? extractHighwayRefs(roadDisplay)[0] ?? roadDisplay;
    const mileage = parseMileageRange(ev);

    const geomHit = allLines.length > 0 ? locatePolylinesOnRoute(opts.corridor, allLines, ROAD_ALERTS_CORRIDOR_M) : null;

    // 幾何未命中 200 m 走廊時，只有附近且能定位的同公路長區間可列為「可能相關」。
    const isLongRangeOnRouteRoad =
      !geomHit &&
      firstPt !== null &&
      mileage !== null &&
      mileage.endKm - mileage.startKm >= LONG_RANGE_MIN_KM &&
      routeRoads.has(road) &&
      opts.corridor.locate(firstPt, LONG_RANGE_MAX_OFFSET_M) !== null;

    if (!geomHit && !isLongRangeOnRouteRoad) continue;

    const eventTypeNum = Number(ev.EventType);
    const category = EVENT_TYPE_LABEL[eventTypeNum] ?? '道路事件';
    const impact = classifyLiveBicycleImpact(`${title} ${desc} ${ev.Impact ?? ''}`, eventTypeNum);

    const startAt = ev.EffectiveTime?.trim() || ev.PublishTime?.trim() || null;
    const endAt = ev.ExpireTime?.trim() || null;
    const scheduleSummary =
      startAt && endAt
        ? `${startAt} ～ ${endAt}`
        : startAt
          ? `${startAt} 起（詳見說明）`
          : '即時發布（詳見說明）';

    const alert: RoadAlert = {
      id: `tdx-event-${ev.EventID?.trim() || `${roadDisplay}-${matches.length}`}`,
      kind: 'live',
      road: roadDisplay,
      mileageRange: mileage?.text ?? null,
      title: title || `${roadDisplay} ${category}`,
      description: desc || title,
      schedule: {
        kind: 'date_range',
        startAt,
        endAt,
        summary: scheduleSummary,
      },
      affectsBicycle: impact.affectsBicycle,
      bicycleImpact: impact.bicycleImpact,
      bicycleNote: impact.bicycleNote,
      officialUrl: 'https://168.thb.gov.tw/',
      source: 'tdx',
      lastVerified: null,
      routeKm: geomHit?.passes[0]?.routeKm ?? null,
      routeEndKm: geomHit?.passes[0]?.routeEndKm ?? null,
      ...(geomHit && geomHit.passes.length > 1 ? { routePasses: geomHit.passes } : {}),
      matchConfidence: geomHit ? 'exact' : 'possible',
      matchNote: geomHit
        ? `距離路線 ${Math.round(geomHit.offRouteM)} m`
        : '同公路區間事件（TDX 僅提供單點座標），請確認實際經過里程',
      lat: geomHit?.repPoint.lat ?? firstPt?.lat ?? null,
      lng: geomHit?.repPoint.lng ?? firstPt?.lng ?? null,
      eventCategory: category,
    };
    matches.push({ alert, road, mileage });
  }

  const ranges = inferRoadMileage(matches);
  const nearby = matches.filter(({ alert, mileage, road }) =>
    alert.routeKm !== null || (mileage && overlapsRoute(mileage, ranges.get(road))),
  );
  return { alerts: mergeLiveMatches(nearby), ranges };
}

/** 有縣市全名時以它為準，否則僅接受可辨識的當地地標（如合歡山）。 */
function matchNewsCounty(text: string, counties: readonly string[]): string | undefined {
  const normalized = text.replace(/台/g, '臺');
  const named = TAIWAN_COUNTY_BOXES.filter((box) => normalized.includes(box.name));
  if (named.length) return counties.find((county) => named.some((box) => box.name === county));

  return counties.find((county) => {
    const rule = REGION_RULES.find((r) => r.id === county.replace(/[縣市]$/, ''));
    return rule?.patterns.slice(1).some((pattern) => pattern.test(normalized));
  });
}

/** TDX News 無座標，必須同時匹配路線的道路與地名，仍只標為 possible。 */
export function matchNewsToRoute(opts: {
  news: readonly TdxNewsRow[];
  ranges?: RoadMileage;
  routeRoads: readonly string[];
  /** 未提供行政區的呼叫端（如離線評估）無法定位新聞，回傳空清單。 */
  routeCounties?: readonly string[];
  now: number;
}): RoadAlert[] {
  if (opts.routeRoads.length === 0 || !opts.routeCounties?.length) return [];
  const counties = opts.routeCounties.map((county) => county.replace(/台/g, '臺'));
  const alerts: RoadAlert[] = [];
  const seenIds = new Set<string>();
  const streetRoads = opts.routeRoads.filter((r) => r.length >= 3);

  for (const item of opts.news) {
    if (isExpired(item.EndTime, opts.now)) continue;
    const id = item.NewsID?.trim();
    if (id) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    const title = item.Title?.trim() || '';
    const desc = item.Description?.trim() || title;
    if (!title && !desc) continue;

    const text = `${title} ${desc}`;
    const textRefs = extractHighwayRefs(text);
    const matchedRef = textRefs.find((ref) => opts.routeRoads.includes(ref));
    const matchedStreet = matchedRef ? null : streetRoads.find((r) => normalizeChineseHighwayText(text).includes(r));
    const matchedRoad = matchedRef ?? matchedStreet;
    if (!matchedRoad) continue;
    const county = matchNewsCounty(text, counties);
    if (!county) continue;

    const mileage = parseMileageRange({ EventTitle: title, Description: desc });
    if (mileage && mileage.endKm - mileage.startKm >= LONG_RANGE_MIN_KM &&
        !overlapsRoute(mileage, opts.ranges?.get(matchedRoad))) continue;
    const catNum = Number(item.NewsCategory);
    const category = NEWS_CATEGORY_LABEL[catNum] ?? '最新消息';
    const impact = classifyLiveBicycleImpact(text);
    const startAt = item.StartTime?.trim() || item.PublishTime?.trim() || null;
    const endAt = item.EndTime?.trim() || null;

    alerts.push({
      id: `tdx-news-${id || alerts.length}`,
      kind: 'live',
      road: matchedRoad,
      mileageRange: mileage?.text ?? null,
      title: title || `${matchedRoad} ${category}`,
      description: desc,
      schedule: {
        kind: 'date_range',
        startAt,
        endAt,
        summary: startAt && endAt ? `${startAt} ～ ${endAt}` : '最新消息公告（詳見說明）',
      },
      affectsBicycle: impact.affectsBicycle,
      bicycleImpact: impact.bicycleImpact,
      bicycleNote: impact.bicycleNote,
      officialUrl: item.NewsURL?.trim() || 'https://168.thb.gov.tw/',
      source: 'tdx',
      lastVerified: null,
      routeKm: null,
      routeEndKm: null,
      matchConfidence: 'possible',
      matchNote: `TDX 最新消息無座標，依「${county}」及道路「${matchedRoad}」比對為可能相關`,
      lat: null,
      lng: null,
      eventCategory: category,
    });
  }

  return alerts;
}
