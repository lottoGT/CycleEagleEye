import type { StravaRouteSummary } from '@cgel/shared';

export type StravaSortOrder =
  | 'default'
  | 'distance-desc'
  | 'distance-asc'
  | 'elevation-desc'
  | 'elevation-asc';

export const STRAVA_SORT_OPTIONS: readonly { value: StravaSortOrder; label: string }[] = [
  { value: 'default', label: 'Strava 原順序' },
  { value: 'distance-desc', label: '長度：長 → 短' },
  { value: 'distance-asc', label: '長度：短 → 長' },
  { value: 'elevation-desc', label: '爬升：高 → 低' },
  { value: 'elevation-asc', label: '爬升：低 → 高' },
];

export interface StravaListPrefs {
  sort: StravaSortOrder;
  onlyUnimported: boolean;
}

export const STRAVA_LIST_PREFS_STORAGE_KEY = 'cgel.strava.listPrefs';

export const DEFAULT_STRAVA_LIST_PREFS: StravaListPrefs = {
  sort: 'default',
  onlyUnimported: false,
};

const VALID_SORT_ORDERS = new Set<string>(STRAVA_SORT_OPTIONS.map((o) => o.value));

const nameCollator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'variant' });

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isStravaSortOrder(value: unknown): value is StravaSortOrder {
  return typeof value === 'string' && VALID_SORT_ORDERS.has(value);
}

/** 從 localStorage 讀取排序與「只顯示未匯入」設定（不儲存搜尋文字）；異常時退回預設值 */
export function loadStravaListPrefs(storage: Pick<Storage, 'getItem'> | null = safeStorage()): StravaListPrefs {
  try {
    const raw = storage?.getItem(STRAVA_LIST_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STRAVA_LIST_PREFS };
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_STRAVA_LIST_PREFS };
    return {
      sort: isStravaSortOrder(parsed.sort) ? parsed.sort : DEFAULT_STRAVA_LIST_PREFS.sort,
      onlyUnimported:
        typeof parsed.onlyUnimported === 'boolean'
          ? parsed.onlyUnimported
          : DEFAULT_STRAVA_LIST_PREFS.onlyUnimported,
    };
  } catch {
    return { ...DEFAULT_STRAVA_LIST_PREFS };
  }
}

export function saveStravaListPrefs(
  prefs: StravaListPrefs,
  storage: Pick<Storage, 'setItem'> | null = safeStorage(),
): void {
  try {
    storage?.setItem(
      STRAVA_LIST_PREFS_STORAGE_KEY,
      JSON.stringify({ sort: prefs.sort, onlyUnimported: prefs.onlyUnimported }),
    );
  } catch {
    // Safari 私密瀏覽或停用儲存時忽略
  }
}

function compareRoutesByNameThenId(a: StravaRouteSummary, b: StravaRouteSummary): number {
  const byName = nameCollator.compare(a.name, b.name);
  if (byName !== 0) return byName;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareElevation(a: number | null, b: number | null, dir: 'asc' | 'desc'): number {
  const aValid = a !== null && Number.isFinite(a);
  const bValid = b !== null && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return dir === 'desc' ? b - a : a - b;
}

export interface FilterAndSortOptions {
  query: string;
  sort: StravaSortOrder;
  onlyUnimported: boolean;
}

/** 依搜尋關鍵字（多關鍵字空白分隔 AND、不分大小寫）、只顯示未匯入與排序條件過濾並排序 Strava 路線 */
export function filterAndSortStravaRoutes(
  routes: readonly StravaRouteSummary[],
  opts: FilterAndSortOptions,
): StravaRouteSummary[] {
  const tokens = opts.query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const filtered = routes.filter((route) => {
    if (opts.onlyUnimported && route.importedRouteId !== null) return false;
    if (tokens.length > 0) {
      const lowerName = route.name.toLowerCase();
      if (!tokens.every((token) => lowerName.includes(token))) return false;
    }
    return true;
  });

  if (opts.sort === 'default') return filtered;

  return filtered.sort((a, b) => {
    let diff = 0;
    switch (opts.sort) {
      case 'distance-desc':
        diff = b.distanceM - a.distanceM;
        break;
      case 'distance-asc':
        diff = a.distanceM - b.distanceM;
        break;
      case 'elevation-desc':
        diff = compareElevation(a.elevationGainM, b.elevationGainM, 'desc');
        break;
      case 'elevation-asc':
        diff = compareElevation(a.elevationGainM, b.elevationGainM, 'asc');
        break;
    }
    if (diff !== 0) return diff;
    return compareRoutesByNameThenId(a, b);
  });
}
