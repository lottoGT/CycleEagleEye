/**
 * 3D／2D 檢視器裡車手歷史軌跡的呈現樣式（純函式，無 Cesium 相依）。
 * - 正常狀態：半透明車手色，寬度在縮放後仍清晰，且不搶過車手光點與名字
 * - 聚焦／關注狀態：加粗、近不透明並加細描邊，其他車手變淡
 */
import type { TrailPoint } from '@cgel/shared';

export type TrailEmphasis = 'normal' | 'focused' | 'dimmed';

export interface ViewerRiderTrail {
  riderId: string;
  color: string;
  segments: readonly (readonly TrailPoint[])[];
  emphasis: TrailEmphasis;
}

export interface TrailVisualStyle {
  width: number;
  alpha: number;
  zIndex: number;
  /** 非 null 時在軌跡下方畫一條半透明深色描邊以提升對比（僅 focused 使用） */
  casingWidth: number | null;
  casingAlpha: number;
  casingZIndex: number;
}

export function trailVisualStyle(emphasis: TrailEmphasis): TrailVisualStyle {
  switch (emphasis) {
    case 'focused':
      return {
        width: 6,
        alpha: 0.94,
        zIndex: 5,
        casingWidth: 9,
        casingAlpha: 0.48,
        casingZIndex: 4,
      };
    case 'dimmed':
      return {
        width: 3,
        alpha: 0.28,
        zIndex: 2,
        casingWidth: null,
        casingAlpha: 0,
        casingZIndex: 2,
      };
    case 'normal':
      return {
        width: 4.5,
        alpha: 0.72,
        zIndex: 3,
        casingWidth: null,
        casingAlpha: 0,
        casingZIndex: 2,
      };
  }
}

/** 輕量指紋，用來判斷折線頂點是否真的有變化，避免每秒無謂重建 Cesium 幾何 */
export function trailSegmentSignature(pts: readonly TrailPoint[]): string {
  const n = pts.length;
  if (n === 0) return '0';
  const first = pts[0]!;
  const mid = pts[n >> 1]!;
  const last = pts[n - 1]!;
  return `${n}:${first.lat.toFixed(6)},${first.lng.toFixed(6)}|${mid.lat.toFixed(6)},${mid.lng.toFixed(6)}|${last.lat.toFixed(6)},${last.lng.toFixed(6)}`;
}
