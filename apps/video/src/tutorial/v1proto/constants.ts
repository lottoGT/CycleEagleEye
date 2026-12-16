/** V1 雛形預覽的常數（瀏覽器與 Node 腳本共用） */
export const COMPOSITION_V1_PROTO = 'v1-proto';
/** 觀戰室錄影逐格 JPG（相對於 `public/local-assets/tutorial/`，檔名 f001.jpg 起） */
export const SPECTATOR_FRAMES_DIR = 'v1proto/spectator-frames';
/** 4.6 秒 × 30 fps（第 139 格起舊預覽疊了紅框標註，不能用） */
export const SPECTATOR_FRAME_COUNT = 138;
export const SPECTATOR_FPS = 30;
/** 裁切後錄影的寬高比（1424×800） */
export const SPECTATOR_ASPECT = 1424 / 800;
/** 錄影的底圖、地形、CCTV 來源（沿用 `scripts/v1.ts` 的標示） */
export const SPECTATOR_COPYRIGHT =
  '© EOX Sentinel-2 cloudless (CC BY 4.0) · 含修改的 Copernicus Sentinel 2016 資料 · 地形 © Cesium ion · CCTV：交通部公路局';
