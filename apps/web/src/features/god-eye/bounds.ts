/**
 * 鏡頭的地理範圍限制（國家邊界）。純函式，不依賴 Cesium，方便測試。
 */

export interface GeoBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** 有設定國家範圍時的最大鏡頭高度（400 km，避免拉遠看到整顆地球） */
export const MAX_REGION_ZOOM_DISTANCE_M = 400_000;

/** 沒有路線或追蹤目標時，落在範圍內的預設鏡頭高度 */
export const INITIAL_REGION_HEIGHT_M = 350_000;

export function isWithinBounds(lat: number, lng: number, bounds: GeoBounds): boolean {
  return lat >= bounds.south && lat <= bounds.north && lng >= bounds.west && lng <= bounds.east;
}

/** 把經緯度夾回範圍內；原本就在範圍內時 clamped 為 false */
export function clampToBounds(
  lat: number,
  lng: number,
  bounds: GeoBounds,
): { lat: number; lng: number; clamped: boolean } {
  const nextLat = Math.min(bounds.north, Math.max(bounds.south, lat));
  const nextLng = Math.min(bounds.east, Math.max(bounds.west, lng));
  return { lat: nextLat, lng: nextLng, clamped: nextLat !== lat || nextLng !== lng };
}

export function boundsCenter(bounds: GeoBounds): { lat: number; lng: number } {
  return {
    lat: (bounds.south + bounds.north) / 2,
    lng: (bounds.west + bounds.east) / 2,
  };
}

/** 初始畫面（或沒有路線時）的預設鏡頭位置，保證落在範圍與最大高度內 */
export function initialBoundsView(bounds: GeoBounds): { lat: number; lng: number; heightM: number } {
  const center = boundsCenter(bounds);
  return { ...center, heightM: Math.min(INITIAL_REGION_HEIGHT_M, MAX_REGION_ZOOM_DISTANCE_M) };
}
