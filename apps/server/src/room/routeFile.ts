/**
 * 活動路線檔下載（API.eventRouteFile）：輸出含沿線地點的 GPX／FIT，給車手匯入 Garmin Connect 或 Karoo。
 * 沿線地點只讀既有快取（與 API.eventPois 共用），絕不因下載路線檔多打 Overpass 或外部服務。
 */
import { Hono, type Context } from 'hono';
import {
  API,
  POI_CATEGORY_COURSE_POINT_TYPE,
  ROUTE_FILE_MAX_COURSE_POINTS,
  ROUTE_FILE_MIME,
  routeToFit,
  routeToGpx,
  type Poi,
  type PoiCategory,
  type RouteCoursePoint,
} from '@cgel/shared';
import { eventAccessError, resolveEventAccess } from '../auth/eventAccess.js';
import { apiError, pathParam } from '../errors.js';
import { attachment } from '../routes/index.js';
import type { Services } from '../services.js';

/** 超過上限時，同一分類兩點之間的預設最小里程間距（公尺） */
export const COURSE_POINT_MIN_GAP_M = 2000;

const CATEGORY_LABEL: Record<PoiCategory, string> = {
  convenience: '超商',
  fuel: '加油站',
  water: '飲水',
  toilet: '廁所',
  bike_shop: '單車店',
  police: '警察局',
  train_station: '火車站',
  favorite: '補給點',
};

/** 輪流挑選時的分類順序（補給必需優先） */
const NON_FAVORITE_CATEGORIES: readonly Exclude<PoiCategory, 'favorite'>[] = [
  'convenience',
  'water',
  'toilet',
  'fuel',
  'bike_shop',
  'train_station',
  'police',
];

/**
 * 格式化寫進路線檔的地點名稱：
 * - 沒有名字時退回分類名稱，不造假；
 * - 便利商店 7-ELEVEN 簡寫為 7-11，節省車錶顯示字元與 FIT 欄位位元組（例如「7-11 風櫃嘴門市」）。
 */
export function formatCoursePointName(poi: Pick<Poi, 'category' | 'name'>): string {
  const raw = poi.name.trim();
  if (!raw) return CATEGORY_LABEL[poi.category];
  if (poi.category === 'convenience') {
    return raw.replace(/^7-?eleven\b/i, '7-11');
  }
  return raw;
}

/**
 * 挑選要寫進路線檔的沿線地點：
 * - 未超過 maxCount 時全部保留；
 * - 超過 maxCount 時，主辦人的熱門補給點（favorite）優先；
 * - 其餘依分類輪流挑，同分類相鄰兩點至少隔 minGapM（預設 2 km）；不夠滿額再逐步放寬間距；
 * - 回傳結果一律依 routeDistM 由小到大排序。
 */
export function selectCoursePointPois(
  pois: readonly Poi[],
  maxCount = ROUTE_FILE_MAX_COURSE_POINTS,
  minGapM = COURSE_POINT_MIN_GAP_M,
): Poi[] {
  if (maxCount <= 0 || pois.length === 0) return [];
  if (pois.length <= maxCount) {
    return [...pois].sort((a, b) => a.routeDistM - b.routeDistM);
  }

  const byRouteOrder = (a: Poi, b: Poi) => a.routeDistM - b.routeDistM || a.offRouteM - b.offRouteM;
  const favorites = pois.filter((p) => p.category === 'favorite').sort(byRouteOrder);
  const selected: Poi[] = favorites.slice(0, maxCount);
  if (selected.length >= maxCount) {
    return selected.sort((a, b) => a.routeDistM - b.routeDistM);
  }

  const buckets = new Map<Exclude<PoiCategory, 'favorite'>, Poi[]>();
  const pickedByCat = new Map<Exclude<PoiCategory, 'favorite'>, Poi[]>();
  const pickedIds = new Set<string>(selected.map((p) => p.id));

  for (const cat of NON_FAVORITE_CATEGORIES) {
    const list = pois.filter((p) => p.category === cat).sort(byRouteOrder);
    if (list.length > 0) {
      buckets.set(cat, list);
      pickedByCat.set(cat, []);
    }
  }

  const gapSteps = [...new Set([Math.max(0, minGapM), Math.floor(minGapM / 2), Math.floor(minGapM / 4), 0])];

  for (const gapM of gapSteps) {
    if (selected.length >= maxCount) break;
    let progressed = true;
    while (progressed && selected.length < maxCount) {
      progressed = false;
      for (const cat of NON_FAVORITE_CATEGORIES) {
        if (selected.length >= maxCount) break;
        const candidates = buckets.get(cat);
        if (!candidates) continue;
        const picked = pickedByCat.get(cat)!;
        const next = candidates.find(
          (c) => !pickedIds.has(c.id) && (gapM <= 0 || picked.every((q) => Math.abs(c.routeDistM - q.routeDistM) >= gapM)),
        );
        if (next) {
          pickedIds.add(next.id);
          picked.push(next);
          selected.push(next);
          progressed = true;
        }
      }
    }
  }

  return selected.sort((a, b) => a.routeDistM - b.routeDistM);
}

/** 把挑選好的 Poi 轉成 routeFiles.ts 使用的 RouteCoursePoint */
export function poisToCoursePoints(pois: readonly Poi[]): RouteCoursePoint[] {
  return pois.map((poi) => ({
    lat: poi.lat,
    lng: poi.lng,
    distM: poi.routeDistM,
    name: formatCoursePointName(poi),
    type: POI_CATEGORY_COURSE_POINT_TYPE[poi.category],
    note: poi.note,
  }));
}

export function eventRouteFileRoutes(s: Services) {
  const app = new Hono();

  const handle = (c: Context, format: 'gpx' | 'fit') => {
    const eventId = pathParam(c, 'eventId');
    const event = s.events.get(eventId);
    if (!event) return apiError(c, 404, 'event_not_found', '找不到活動');
    const access = resolveEventAccess(c, s, eventId);
    if (!access.ok) return eventAccessError(c, access.code, '需要車手、觀戰或主辦人憑證');
    const route = event.routeId ? s.routes.getRoute(event.routeId) : null;
    if (!route) return apiError(c, 404, 'route_not_found', '這個活動沒有路線');
    if (route.points.length < 2) return apiError(c, 422, 'empty_route', '路線沒有足夠的點可以匯出');

    const cached = s.mapData.poisCached(route.points);
    const selected = selectCoursePointPois(cached.pois, ROUTE_FILE_MAX_COURSE_POINTS);
    const coursePoints = poisToCoursePoints(selected);

    c.header('Content-Type', ROUTE_FILE_MIME[format]);
    c.header('Content-Disposition', attachment(event.title, format));
    if (coursePoints.length === 0) {
      c.header('X-Cgel-Pois', 'none');
    }

    const exportable = { ...route, coursePoints };
    if (format === 'fit') {
      return c.body(routeToFit(exportable).slice().buffer);
    }
    return c.body(routeToGpx(exportable));
  };

  app.get(API.eventRouteFile(':eventId', 'gpx'), (c) => handle(c, 'gpx'));
  app.get(API.eventRouteFile(':eventId', 'fit'), (c) => handle(c, 'fit'));

  return app;
}
