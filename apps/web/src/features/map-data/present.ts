/**
 * 沿線資料的呈現規則（純函式，有測試）：圖層、補給點圖示、天氣解讀、來源狀態的文字。
 */
import {
  describeWind,
  smoothedHeadingAt,
  windComponents,
  windFeel,
  type LatLng,
  type MapDataSourceStatus,
  type Poi,
  type RoutePoint,
  type WeatherSample,
  type WindComponents,
  type WindFeel,
} from '@cgel/shared';

// ───────────────────────── 圖層 ─────────────────────────

export const LAYER_KEYS = ['trails', 'roads', 'traffic', 'roadAlerts', 'convenience', 'fuel', 'supply', 'favorite', 'cctv', 'weather'] as const;
export type LayerKey = (typeof LAYER_KEYS)[number];
export type Layers = Record<LayerKey, boolean>;

export const LAYER_LABEL: Record<LayerKey, string> = {
  trails: '車手軌跡',
  roads: '路名',
  traffic: '即時車流',
  roadAlerts: '道路管制',
  convenience: '超商',
  fuel: '加油站',
  supply: '其他補給',
  favorite: '熱門補給點',
  cctv: 'CCTV',
  weather: '天氣',
};

export const DEFAULT_LAYERS: Layers = {
  trails: true,
  roads: true,
  traffic: true,
  roadAlerts: true,
  convenience: true,
  fuel: true,
  supply: false,
  favorite: true,
  cctv: true,
  weather: true,
};

/** 觀戰室乾淨模式預設圖層：只開車手軌跡與道路管制，其餘預設關閉 */
export const SPECTATOR_DEFAULT_LAYERS: Layers = {
  trails: true,
  roads: false,
  traffic: false,
  roadAlerts: true,
  convenience: false,
  fuel: false,
  supply: false,
  favorite: false,
  cctv: false,
  weather: false,
};

/** 從 localStorage 讀；格式不對就用預設值 */
export function loadLayers(
  storageKey: string,
  storage: Pick<Storage, 'getItem'> | null = safeStorage(),
  defaults: Layers = DEFAULT_LAYERS,
): Layers {
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw) return { ...defaults };
    const v = JSON.parse(raw) as Partial<Record<string, unknown>>;
    const out = { ...defaults };
    for (const k of LAYER_KEYS) if (typeof v[k] === 'boolean') out[k] = v[k] as boolean;
    return out;
  } catch {
    return { ...defaults };
  }
}

export function saveLayers(storageKey: string, layers: Layers, storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try {
    storage?.setItem(storageKey, JSON.stringify(layers));
  } catch {
    // 無痕模式等情況存不了就算了
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function layerOfPoi(p: Pick<Poi, 'category'>): LayerKey {
  switch (p.category) {
    case 'convenience':
      return 'convenience';
    case 'fuel':
      return 'fuel';
    case 'favorite':
      return 'favorite';
    default:
      return 'supply';
  }
}

export const visiblePois = (pois: readonly Poi[], layers: Layers) => pois.filter((p) => layers[layerOfPoi(p)]);

/** 直接定位圖釘，避免同名分店混淆，也不傳送收藏名稱或備註。 */
export function googleMapsLink({ lat, lng }: LatLng) {
  const query = encodeURIComponent(`${lat},${lng}`);
  return {
    href: `https://www.google.com/maps/search/?api=1&query=${query}`,
    target: '_blank',
    rel: 'noopener noreferrer',
    className: 'ui-btn md-google-maps',
  };
}

export const GOOGLE_MAPS_LABEL = '在 Google 地圖打開 ↗';

// ───────────────────────── 補給點圖示 ─────────────────────────

export interface PoiStyle {
  /** 圖示上的一兩個字 */
  glyph: string;
  /** 膠囊徽章文字（品牌超商／加油站才有，其他分類為 null） */
  badge: string | null;
  bg: string;
  fg: string;
  /** 外框色（品牌第二色） */
  ring: string;
  /** 例如「7-ELEVEN」「加油站」 */
  label: string;
}

const BRAND_STYLE: Record<string, Omit<PoiStyle, 'label'>> = {
  '7-ELEVEN': { glyph: '7', badge: '7-11', bg: '#00843d', fg: '#ffffff', ring: '#f58220' },
  全家: { glyph: '全', badge: '全家', bg: '#0a8fd6', fg: '#ffffff', ring: '#5cb531' },
  萊爾富: { glyph: '萊', badge: '萊爾富', bg: '#e60012', fg: '#ffffff', ring: '#ffffff' },
  OK: { glyph: 'OK', badge: 'OK', bg: '#ffd200', fg: '#c8102e', ring: '#c8102e' },
  美廉社: { glyph: '美', badge: '美廉社', bg: '#f39800', fg: '#ffffff', ring: '#ffffff' },
  中油: { glyph: '油', badge: '中油', bg: '#1d4ed8', fg: '#ffffff', ring: '#93c5fd' },
  台塑: { glyph: '油', badge: '台塑', bg: '#b91c1c', fg: '#ffffff', ring: '#fecaca' },
  全國: { glyph: '油', badge: '全國', bg: '#047857', fg: '#ffffff', ring: '#a7f3d0' },
};

const CATEGORY_STYLE: Record<Poi['category'], PoiStyle> = {
  convenience: { glyph: '超', badge: null, bg: '#475569', fg: '#ffffff', ring: '#cbd5e1', label: '超商' },
  fuel: { glyph: '油', badge: null, bg: '#0369a1', fg: '#ffffff', ring: '#bae6fd', label: '加油站' },
  water: { glyph: '水', badge: null, bg: '#0891b2', fg: '#ffffff', ring: '#a5f3fc', label: '飲水' },
  toilet: { glyph: '廁', badge: null, bg: '#7c3aed', fg: '#ffffff', ring: '#ddd6fe', label: '廁所' },
  bike_shop: { glyph: '車', badge: null, bg: '#d97706', fg: '#ffffff', ring: '#fde68a', label: '單車店' },
  police: { glyph: '警', badge: null, bg: '#1d4ed8', fg: '#ffffff', ring: '#bfdbfe', label: '警察局' },
  train_station: { glyph: '站', badge: null, bg: '#15803d', fg: '#ffffff', ring: '#bbf7d0', label: '火車站' },
  favorite: { glyph: '熱', badge: null, bg: '#db2777', fg: '#ffffff', ring: '#fbcfe8', label: '熱門補給點' },
};

export function poiStyle(p: Pick<Poi, 'category' | 'brand'>): PoiStyle {
  const base = CATEGORY_STYLE[p.category];
  if (p.brand && BRAND_STYLE[p.brand] && (p.category === 'convenience' || p.category === 'fuel')) {
    return { ...BRAND_STYLE[p.brand]!, label: p.brand };
  }
  return base;
}

const BRAND_STRIP_PATTERNS: Record<string, RegExp> = {
  '7-ELEVEN': /(?:7-?eleven|7-?11|統一超商(?:股份有限公司)?|セブン-?イレブン)/gi,
  全家: /(?:全家便利商店|全家|family\s?mart)/gi,
  萊爾富: /(?:萊爾富便利商店|萊爾富|hi-?life)/gi,
  OK: /(?:ok\s?mart|ok便利商店|ok超商|來來超商|\bok\b)/gi,
  美廉社: /(?:美廉社|simple\s?mart)/gi,
  中油: /(?:台灣中油(?:股份有限公司)?(?:加油站)?|中油(?:加油站)?|cpc)/gi,
  台塑: /(?:台塑(?:石油|加油站)?|台亞(?:石油|加油站)?|福懋(?:加油站)?|formosa(?:\s+petrochemical)?)/gi,
  全國: /(?:全國(?:加油站)?|npc)/gi,
};

const ALL_BRAND_PATTERNS = Object.values(BRAND_STRIP_PATTERNS);
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 從補給點名稱去掉品牌字樣，只留門市／站名；沒有分店名回 null */
export function poiBranchName(p: Pick<Poi, 'name' | 'brand'>): string | null {
  let rest = p.name.trim();
  if (!rest) return null;

  const brand = p.brand?.trim() || null;
  if (brand) {
    const known = BRAND_STRIP_PATTERNS[brand];
    if (known) rest = rest.replace(known, ' ');
    rest = rest.replace(new RegExp(escapeRegExp(brand), 'gi'), ' ');
  } else {
    let matched = false;
    for (const re of ALL_BRAND_PATTERNS) {
      if (re.test(rest)) {
        matched = true;
        re.lastIndex = 0;
        rest = rest.replace(re, ' ');
      } else {
        re.lastIndex = 0;
      }
    }
    if (!matched) return null;
  }

  rest = rest.replace(/\s+/g, ' ').trim();
  if (!rest) return null;
  if (brand && rest.toLowerCase() === brand.toLowerCase()) return null;
  return rest;
}

// ───────────────────────── 天氣 ─────────────────────────

export type RainLevel = 'none' | 'possible' | 'rain' | 'unknown';

/** 雨：每小時 ≥ 0.5 mm 或機率 ≥ 60% 算「會下雨」；有一點雨或機率 ≥ 30% 算「可能下雨」 */
export function rainLevel(s: Pick<WeatherSample, 'precipMm' | 'precipProbabilityPct'>): RainLevel {
  const mm = s.precipMm;
  const pct = s.precipProbabilityPct;
  if (mm === null && pct === null) return 'unknown';
  if ((mm ?? 0) >= 0.5 || (pct ?? 0) >= 60) return 'rain';
  if ((mm ?? 0) > 0 || (pct ?? 0) >= 30) return 'possible';
  return 'none';
}

export const RAIN_LABEL: Record<RainLevel, string> = {
  none: '不會下雨',
  possible: '可能下雨',
  rain: '有雨',
  unknown: '沒有雨量資料',
};

/** 依降雨等級與每小時雨量決定實心雨滴數（0–3 滴） */
export function rainDropCount(precipMm: number | null, rain: RainLevel): 0 | 1 | 2 | 3 {
  if (rain !== 'rain') return 0;
  if (precipMm === null || !Number.isFinite(precipMm)) return 1;
  if (precipMm >= 5) return 3;
  if (precipMm >= 2) return 2;
  return 1;
}

export const UNKNOWN_WIND_COLOR = '#475569';
export const CALM_WIND_COLOR = '#94a3b8';

export type ColorStop = readonly [value: number, hex: string];

/** 逆風色標：1 m/s 淺紅 → 4 紅 → 8 洋紅 → 12+ 紫 */
export const HEADWIND_COLOR_STOPS: readonly ColorStop[] = [
  [1, '#fca5a5'],
  [4, '#ef4444'],
  [8, '#c026d3'],
  [12, '#7e22ce'],
];

/** 順風色標：1 m/s 淺綠 → 4 綠 → 8 青 → 12+ 藍 */
export const TAILWIND_COLOR_STOPS: readonly ColorStop[] = [
  [1, '#86efac'],
  [4, '#22c55e'],
  [8, '#06b6d4'],
  [12, '#2563eb'],
];

/** 側風色標：1 m/s 淺黃 → 6 琥珀 → 10+ 橘紅 */
export const CROSSWIND_COLOR_STOPS: readonly ColorStop[] = [
  [1, '#fde68a'],
  [6, '#f59e0b'],
  [10, '#ea580c'],
];

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function formatHexRgb(r: number, g: number, b: number): string {
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function interpolateStops(value: number, stops: readonly ColorStop[]): string {
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (!Number.isFinite(value) || value <= first[0]) return first[1];
  if (value >= last[0]) return last[1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [v0, c0] = stops[i]!;
    const [v1, c1] = stops[i + 1]!;
    if (value <= v1) {
      const t = v1 === v0 ? 0 : (value - v0) / (v1 - v0);
      const [r0, g0, b0] = parseHexRgb(c0);
      const [r1, g1, b1] = parseHexRgb(c1);
      return formatHexRgb(r0 + (r1 - r0) * t, g0 + (g1 - g0) * t, b0 + (b1 - b0) * t);
    }
  }
  return last[1];
}

/** 依順逆側風分量大小內插顏色；無風回灰色、沒有資料回未知色 */
export function windColor(wind: WindOnRoute | null): string {
  if (!wind) return UNKNOWN_WIND_COLOR;
  switch (wind.feel) {
    case 'calm':
      return CALM_WIND_COLOR;
    case 'headwind':
      return interpolateStops(Math.max(0, wind.components.headwindMps), HEADWIND_COLOR_STOPS);
    case 'tailwind':
      return interpolateStops(Math.max(0, -wind.components.headwindMps), TAILWIND_COLOR_STOPS);
    case 'crosswind':
      return interpolateStops(Math.abs(wind.components.crosswindMps), CROSSWIND_COLOR_STOPS);
  }
}

export const TEMP_THRESHOLDS = {
  /** < 12 °C 寒冷（雪花） */
  coldMax: 12,
  /** 12–20 °C（不含 20）偏冷（雪花） */
  coolMax: 20,
  /** 20–28 °C（含 20 與 28）舒適（無圖示） */
  mildMax: 28,
  /** 28–33 °C（不含 28，含 33）炎熱（火球）；> 33 °C 高溫（火球） */
  hotMax: 33,
} as const;

export const TEMP_SCALE_MIN_C = 0;
export const TEMP_SCALE_MAX_C = 40;

export type TempLevelKind = 'unknown' | 'cold' | 'cool' | 'mild' | 'hot' | 'heat';
export type TempIconKind = 'none' | 'snowflake' | 'fireball';

export interface TempLevelInfo {
  level: TempLevelKind;
  color: string;
  icon: TempIconKind;
  label: string;
  /** 溫度計水銀比例 0..1（對應 0–40 °C），無資料為 null */
  mercuryRatio: number | null;
}

export const TEMP_LEVEL_COLORS: Record<TempLevelKind, string> = {
  unknown: '#64748b',
  cold: '#3b82f6',
  cool: '#38bdf8',
  mild: '#4ade80',
  hot: '#fb923c',
  heat: '#ef4444',
};

/**
 * 氣溫分級：低於 20 °C 顯示雪花（< 12 寒冷、12–20 偏冷），超過 28 °C 顯示火球（28–33 炎熱、> 33 高溫）。
 * 界線：12 歸 cool、20 與 28 歸 mild、33 歸 hot。
 */
export function tempLevel(tempC: number | null): TempLevelInfo {
  if (tempC === null || !Number.isFinite(tempC)) {
    return {
      level: 'unknown',
      color: TEMP_LEVEL_COLORS.unknown,
      icon: 'none',
      label: '氣溫無資料',
      mercuryRatio: null,
    };
  }
  const mercuryRatio = Math.min(1, Math.max(0, (tempC - TEMP_SCALE_MIN_C) / (TEMP_SCALE_MAX_C - TEMP_SCALE_MIN_C)));
  if (tempC < TEMP_THRESHOLDS.coldMax) {
    return { level: 'cold', color: TEMP_LEVEL_COLORS.cold, icon: 'snowflake', label: '寒冷', mercuryRatio };
  }
  if (tempC < TEMP_THRESHOLDS.coolMax) {
    return { level: 'cool', color: TEMP_LEVEL_COLORS.cool, icon: 'snowflake', label: '偏冷', mercuryRatio };
  }
  if (tempC <= TEMP_THRESHOLDS.mildMax) {
    return { level: 'mild', color: TEMP_LEVEL_COLORS.mild, icon: 'none', label: '舒適', mercuryRatio };
  }
  if (tempC <= TEMP_THRESHOLDS.hotMax) {
    return { level: 'hot', color: TEMP_LEVEL_COLORS.hot, icon: 'fireball', label: '炎熱', mercuryRatio };
  }
  return { level: 'heat', color: TEMP_LEVEL_COLORS.heat, icon: 'fireball', label: '高溫', mercuryRatio };
}

function normalizeDeg(deg: number): number {
  const n = ((deg % 360) + 360) % 360;
  return n === 0 ? 0 : n;
}

/** 風吹往的羅盤方位（0 = 往北、90 = 往東、180 = 往南、270 = 往西） */
export function windBlowToDeg(windFromDeg: number | null): number | null {
  if (windFromDeg === null || !Number.isFinite(windFromDeg)) return null;
  return normalizeDeg(windFromDeg + 180);
}

/**
 * 相對於騎乘方向的風向箭頭角度（色帶座標系，0° = → 順風、90° = ↓ 左側吹來、180° = ← 逆風、270° = ↑ 右側吹來）。
 */
export function relativeWindArrowDeg(routeBearingDeg: number | null, windFromDeg: number | null): number | null {
  if (
    routeBearingDeg === null ||
    windFromDeg === null ||
    !Number.isFinite(routeBearingDeg) ||
    !Number.isFinite(windFromDeg)
  ) {
    return null;
  }
  return normalizeDeg(windFromDeg + 180 - routeBearingDeg);
}

export interface WindOnRoute {
  components: WindComponents;
  feel: WindFeel;
  /** 例如「逆風 3.2 m/s」 */
  text: string;
  /** 路線在這裡的方位 */
  routeBearingDeg: number;
}

/** 以這個樣本附近一公里的路線方向，算順逆風；沒有風資料回 null */
export function windOnRoute(points: readonly RoutePoint[], s: Pick<WeatherSample, 'routeDistM' | 'windFromDeg' | 'windSpeedMps'>): WindOnRoute | null {
  if (s.windSpeedMps === null) return null;
  if (s.windFromDeg === null) {
    if (s.windSpeedMps < 1) {
      const c = { headwindMps: 0, crosswindMps: 0 };
      return { components: c, feel: 'calm', text: '微風', routeBearingDeg: 0 };
    }
    return null;
  }
  const bearing = smoothedHeadingAt(points, s.routeDistM, 500, 500);
  const components = windComponents(bearing, s.windFromDeg, s.windSpeedMps);
  return { components, feel: windFeel(components), text: describeWind(components), routeBearingDeg: bearing };
}

/** 里程最接近 distM 的預報樣本 */
export function forecastAt(samples: readonly WeatherSample[], distM: number): WeatherSample | null {
  let best: WeatherSample | null = null;
  for (const s of samples) {
    if (s.kind !== 'forecast') continue;
    if (!best || Math.abs(s.routeDistM - distM) < Math.abs(best.routeDistM - distM)) best = s;
  }
  return best;
}

/** 前方 lookAheadM 內最近的測站觀測（往回容許 lookBehindM） */
export function observationNear(samples: readonly WeatherSample[], distM: number, lookAheadM = 5000, lookBehindM = 2000): WeatherSample | null {
  let best: WeatherSample | null = null;
  for (const s of samples) {
    if (s.kind !== 'observation' || s.windSpeedMps === null) continue;
    if (s.routeDistM < distM - lookBehindM || s.routeDistM > distM + lookAheadM) continue;
    if (!best || Math.abs(s.routeDistM - distM) < Math.abs(best.routeDistM - distM)) best = s;
  }
  return best;
}

// ───────────────────────── 時間與來源 ─────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');

/** 台北時間；同一天只顯示時分，其他顯示月/日 */
export function formatTime(ts: number, now = Date.now()): string {
  const tz = (t: number) => new Date(t + 8 * 3600_000);
  const d = tz(ts);
  const n = tz(now);
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  const sameDay = d.getUTCFullYear() === n.getUTCFullYear() && d.getUTCMonth() === n.getUTCMonth() && d.getUTCDate() === n.getUTCDate();
  return sameDay ? hm : `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${hm}`;
}

export const SOURCE_LABEL: Record<MapDataSourceStatus['source'], string> = {
  overpass: 'OpenStreetMap（Overpass）',
  'osm-local': 'OpenStreetMap（本機台灣資料）',
  favorites: '熱門補給點',
  freeway: '高速公路局 CCTV',
  thb: '公路局 CCTV',
  tdx: 'TDX 縣市 CCTV',
  'open-meteo': 'Open-Meteo 預報',
  cwa: '中央氣象署測站',
};

export interface SourceLine {
  source: MapDataSourceStatus['source'];
  tone: 'ok' | 'warn' | 'error' | 'off';
  text: string;
}

/** 每個來源一行：成功的寫資料時間，失敗的寫原因，沒設定金鑰的寫未啟用 */
export function sourceLines(sources: readonly MapDataSourceStatus[], now = Date.now()): SourceLine[] {
  return sources
    .filter((s) => s.source !== 'favorites')
    .map((s) => {
      const label = SOURCE_LABEL[s.source];
      const at = s.fetchedAt === null ? '' : `（資料時間 ${formatTime(s.fetchedAt, now)}）`;
      switch (s.state) {
        case 'ok':
          return { source: s.source, tone: 'ok', text: `${label}${at}` };
        case 'partial':
          return { source: s.source, tone: 'warn', text: `${label}：${s.error ?? '部分失敗'}${at}` };
        case 'error':
          return { source: s.source, tone: 'error', text: `${label}失敗：${s.error ?? '取不到資料'}` };
        case 'disabled':
          return { source: s.source, tone: 'off', text: `${label}：未設定金鑰，未啟用` };
      }
    });
}

/** 公尺 → 「12.3 km」 */
export const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
