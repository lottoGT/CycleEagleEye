/**
 * 回顧照片純邏輯：定位方式標示、白話錯誤訊息、路線吸附、權限判斷與排序。
 */
import {
  pointAtDistance,
  projectOntoRoute,
  type LatLng,
  type RecapPhoto,
  type RecapPhotoPlacement,
  type RouteVertex,
} from '@cgel/shared';
import { ApiRequestError } from '../../route-planner/api.js';
import { InvalidPhotoFileError } from './image.js';

export const PLACEMENT_LABELS: Record<RecapPhotoPlacement, string> = {
  gps: '照片座標',
  time: '依拍攝時間',
  manual: '手動',
};

/** 吸附時容許的最大距離（涵蓋全國路線範圍，確保有路線時都能吸附到最近點） */
const SNAP_ANY_DISTANCE_M = 1_000_000;
/** 不吸附時若離路線在這距離內仍回報路線里程（對齊伺服器 PHOTO_MAX_ROUTE_OFFSET_M） */
const ROUTE_DIST_MAX_OFFSET_M = 2000;

export interface SnappedLocation {
  lat: number;
  lng: number;
  snapped: boolean;
  routeDistM: number | null;
  offsetM: number | null;
}

export type PhotoViewer = { kind: 'host' } | { kind: 'rider'; riderId: string };

export function placementLabel(placement: RecapPhotoPlacement): string {
  return PLACEMENT_LABELS[placement];
}

export function canManageRecapPhoto(photo: RecapPhoto, viewer: PhotoViewer): boolean {
  if (viewer.kind === 'host') return true;
  return photo.uploader.kind === 'rider' && photo.uploader.riderId === viewer.riderId;
}

export function isPhotoNeedsLocationError(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 422 && err.code === 'photo_needs_location';
}

/** 把伺服器／前端錯誤轉成白話中文提示 */
export function recapPhotoErrorMessage(err: unknown): string {
  if (err instanceof InvalidPhotoFileError) {
    return '這不是照片（請選擇 JPEG 或常見圖片檔）。';
  }
  if (err instanceof ApiRequestError) {
    if (err.code === 'ride_not_started') return '活動還沒開始，開始後才能上傳照片。';
    if (err.code === 'recap_closed') return '活動結束已超過 30 天，不能再上傳照片。';
    if (err.code === 'photo_limit_reached') {
      return err.message ? `張數已滿：${err.message}` : '照片張數已滿，不能再上傳。';
    }
    if (err.status === 413 || err.code === 'payload_too_large') {
      return '檔案太大，超過 3 MB 上限。';
    }
    if (err.code === 'invalid_image') return '這不是照片（僅支援 JPEG 圖片）。';
    if (err.code === 'photo_needs_location') return '照片沒有座標或符合的軌跡，請在地圖上點位置。';
    if (err.status === 401) return '登入憑證已失效，請重新整理或重新進入頁面。';
    if (err.status === 403) return '沒有權限操作這張照片。';
    if (err.status === 404) return '找不到這張照片或活動。';
    if (err.code === 'network') return '連不上伺服器，請確認網路後再試。';
    return err.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return '上傳失敗，請稍後再試。';
}

/**
 * 點地圖時若有路線且啟用吸附，將點擊位置吸附到路線最近點。
 * 回傳吸附後的經緯度與路線里程（公尺）。
 */
export function snapPointToRoute(
  points: readonly RouteVertex[] | null | undefined,
  clicked: LatLng,
  snapEnabled = true,
): SnappedLocation {
  if (!points || points.length < 2) {
    return { lat: clicked.lat, lng: clicked.lng, snapped: false, routeDistM: null, offsetM: null };
  }

  if (snapEnabled) {
    const proj = projectOntoRoute(points, clicked, { ts: 0, maxOffsetM: SNAP_ANY_DISTANCE_M });
    if (proj) {
      const pt = pointAtDistance(points, proj.routeDistM);
      if (pt) {
        return {
          lat: pt.lat,
          lng: pt.lng,
          snapped: true,
          routeDistM: Math.round(proj.routeDistM * 10) / 10,
          offsetM: Math.round(proj.offsetM),
        };
      }
    }
  }

  const nearby = projectOntoRoute(points, clicked, { ts: 0, maxOffsetM: ROUTE_DIST_MAX_OFFSET_M });
  return {
    lat: clicked.lat,
    lng: clicked.lng,
    snapped: false,
    routeDistM: nearby ? Math.round(nearby.routeDistM * 10) / 10 : null,
    offsetM: nearby ? Math.round(nearby.offsetM) : null,
  };
}

/** 與伺服器 listPhotos 相同的排序：依 routeDistM（沒有就依 takenAt / createdAt） */
export function sortRecapPhotos(photos: readonly RecapPhoto[]): RecapPhoto[] {
  return [...photos].sort(
    (a, b) =>
      (a.routeDistM ?? Number.POSITIVE_INFINITY) - (b.routeDistM ?? Number.POSITIVE_INFINITY) ||
      (a.takenAt ?? a.createdAt) - (b.takenAt ?? b.createdAt),
  );
}

export function upsertRecapPhoto(photos: readonly RecapPhoto[], next: RecapPhoto): RecapPhoto[] {
  const without = photos.filter((p) => p.id !== next.id);
  return sortRecapPhotos([...without, next]);
}

export function formatPhotoTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
