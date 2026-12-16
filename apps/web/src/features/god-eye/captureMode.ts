/**
 * 錄影模式（教學影片素材錄製用）：網址帶 `?capture=eox` 才啟用，預設關閉，一般使用者看不到差別。
 *
 * 啟用時 3D 檢視器：
 * - 不使用 Google Photorealistic 3D Tiles（授權不允許拿來做影片素材）。
 * - 影像一律換成 EOX Sentinel-2 cloudless 2016（CC BY 4.0），不用 OSM 官方圖磚
 *   （tile.openstreetmap.org 的使用政策不允許自動化大量抓取）。
 * - 有 ion token 時地形用 Cesium World Terrain，沒有就是橢球面（平面）。
 * - 2D 底圖（OSM 系列圖磚）也改成 3D + EOX。
 * - 隱藏左上角的模式標示與「無地形」提示，畫面只留 Cesium 的版權標示。
 * 純函式，不依賴 Cesium 或 DOM。
 */
import type { MapConfig } from './mapConfig.js';
import type { MapLayerChoice } from './mapLayer.js';

export type CaptureMode = 'eox';

export function parseCaptureMode(search: string | null | undefined): CaptureMode | null {
  if (!search) return null;
  const v = new URLSearchParams(search).get('capture');
  return v?.trim().toLowerCase() === 'eox' ? 'eox' : null;
}

/** 讀目前網址的錄影模式；非瀏覽器環境回 null */
export function readCaptureMode(): CaptureMode | null {
  if (typeof window === 'undefined') return null;
  return parseCaptureMode(window.location.search);
}

/** 錄影模式下實際使用的圖層：永遠是 3D，有 ion token 用地形，否則無地形；影像由檢視器換成 EOX */
export function captureLayerChoice(config: MapConfig): MapLayerChoice {
  return { kind: '3d', mode: config.cesiumIonToken ? 'ion' : 'flat' };
}
