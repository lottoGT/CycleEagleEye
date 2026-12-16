/**
 * Cesium 的 Workers、Assets、Widgets 由 vite.config.ts 的 cesiumAssets 外掛放在 /cesium/。
 * 這個模組必須在 `import 'cesium'` 之前被載入。
 */
export const CESIUM_BASE_URL = '/cesium/';
(globalThis as unknown as { CESIUM_BASE_URL: string }).CESIUM_BASE_URL = CESIUM_BASE_URL;
