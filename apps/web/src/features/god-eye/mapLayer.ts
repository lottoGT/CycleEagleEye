/**
 * 觀戰室地圖圖層（3D 實景 / 3D 地形 / 3D 無地形 / 2D 底圖）的選項清單、解析與 localStorage 儲存。
 * 純函式，不依賴 Cesium 或 DOM，方便測試。
 */
import { BASEMAP_DEFS, BASEMAP_IDS, isBasemapId, type BasemapId } from '../basemaps.js';
import { pickMapMode, type MapConfig, type MapMode } from './mapConfig.js';

export type MapLayerChoice =
  | { kind: '3d'; mode: MapMode }
  | { kind: '2d'; basemap: BasemapId };

export interface MapLayerOption {
  id: string;
  choice: MapLayerChoice;
  group: '3d' | '2d';
  label: string;
}

export const SPECTATOR_MAP_LAYER_KEY = 'cgel.spectator.mapLayer';
export const SPECTATOR_DEFAULT_MAP_LAYER: MapLayerChoice = { kind: '2d', basemap: 'osm' };

export function mapLayerId(choice: MapLayerChoice): string {
  return choice.kind === '3d' ? `3d:${choice.mode}` : `2d:${choice.basemap}`;
}

export function sameMapLayer(a: MapLayerChoice, b: MapLayerChoice): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === '3d' && b.kind === '3d' ? a.mode === b.mode : a.kind === '2d' && b.kind === '2d' && a.basemap === b.basemap;
}

export function mapLayerLabel(choice: MapLayerChoice): string {
  if (choice.kind === '2d') {
    const def = BASEMAP_DEFS[choice.basemap];
    return `2D・${def.label === 'OSM' ? 'OSM 標準' : def.label}`;
  }
  if (choice.mode === 'google') return '3D 實景';
  if (choice.mode === 'ion') return '3D 地形';
  return '3D（無地形）';
}

/**
 * 依伺服器提供的金鑰列出可選圖層。
 * - 有 Google 金鑰才顯示「3D 實景」；有 ion token 才顯示「3D 地形」。
 * - 兩者都沒設定時提供「3D（無地形）」，讓使用者切到 2D 後仍能切回 3D。
 * - 2D 底圖一律提供 CyclOSM、OSM 標準、地形（OpenTopoMap）。
 */
export function availableMapLayers(config: MapConfig): MapLayerOption[] {
  const options: MapLayerOption[] = [];
  if (config.googleMapsApiKey) {
    const choice: MapLayerChoice = { kind: '3d', mode: 'google' };
    options.push({ id: mapLayerId(choice), choice, group: '3d', label: '3D 實景' });
  }
  if (config.cesiumIonToken) {
    const choice: MapLayerChoice = { kind: '3d', mode: 'ion' };
    options.push({ id: mapLayerId(choice), choice, group: '3d', label: '3D 地形' });
  }
  if (!config.googleMapsApiKey && !config.cesiumIonToken) {
    const choice: MapLayerChoice = { kind: '3d', mode: 'flat' };
    options.push({ id: mapLayerId(choice), choice, group: '3d', label: '3D（無地形）' });
  }
  for (const basemap of BASEMAP_IDS) {
    const choice: MapLayerChoice = { kind: '2d', basemap };
    options.push({ id: mapLayerId(choice), choice, group: '2d', label: BASEMAP_DEFS[basemap].menuLabel });
  }
  return options;
}

export function isMapLayerAvailable(choice: MapLayerChoice, config: MapConfig): boolean {
  if (choice.kind === '2d') return isBasemapId(choice.basemap);
  if (choice.mode === 'google') return Boolean(config.googleMapsApiKey);
  if (choice.mode === 'ion') return Boolean(config.cesiumIonToken);
  return choice.mode === 'flat';
}

export function defaultMapLayer(config: MapConfig): MapLayerChoice {
  return { kind: '3d', mode: pickMapMode(config) };
}

/** 觀戰室實際使用的圖層：沒存過時預設 2D OSM（乾淨模式），已存過則尊重原設定 */
export function resolveSpectatorMapLayer(stored: MapLayerChoice | null, config: MapConfig): MapLayerChoice {
  return resolveMapLayer(stored, config, SPECTATOR_DEFAULT_MAP_LAYER);
}

/**
 * 解析實際要使用的圖層：沒存過或存的 3D 模式缺少對應金鑰時，回到 fallback（觀戰室預設為自動挑選 3D，車手頁可傳 2D CyclOSM）。
 */
export function resolveMapLayer(
  stored: MapLayerChoice | null,
  config: MapConfig,
  fallback: MapLayerChoice = defaultMapLayer(config),
): MapLayerChoice {
  if (!stored) return fallback;
  return isMapLayerAvailable(stored, config) ? stored : fallback;
}

export function serializeMapLayer(choice: MapLayerChoice): string {
  return mapLayerId(choice);
}

export function parseMapLayer(raw: string | null): MapLayerChoice | null {
  if (!raw) return null;
  if (raw === '3d:google') return { kind: '3d', mode: 'google' };
  if (raw === '3d:ion') return { kind: '3d', mode: 'ion' };
  if (raw === '3d:flat') return { kind: '3d', mode: 'flat' };
  if (raw.startsWith('2d:')) {
    const id = raw.slice(3);
    if (isBasemapId(id)) return { kind: '2d', basemap: id };
  }
  return null;
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadMapLayer(
  key = SPECTATOR_MAP_LAYER_KEY,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): MapLayerChoice | null {
  if (!storage) return null;
  try {
    return parseMapLayer(storage.getItem(key));
  } catch {
    return null;
  }
}

export function saveMapLayer(
  choice: MapLayerChoice,
  key = SPECTATOR_MAP_LAYER_KEY,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(key, serializeMapLayer(choice));
  } catch {
    // 私人瀏覽或配額不足時忽略
  }
}

/** 每次從 2D 切到 3D 時跳的耗電提示（車手頁與觀戰室共用），顯示 POWER_TIP_3D_MS 後自動消失 */
export const POWER_TIP_3D = '3D 比較耗電，長時間使用建議切回 2D';
export const POWER_TIP_3D_MS = 3000;

/** 是否從非 3D 切進 3D（3D 模式之間互換不算） */
export function entersThreeD(prev: MapLayerChoice, next: MapLayerChoice): boolean {
  return prev.kind !== '3d' && next.kind === '3d';
}
