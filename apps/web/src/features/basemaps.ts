/**
 * 2D 平面底圖定義（CyclOSM、OSM 標準、OpenTopoMap 地形）。
 * 供 2D 路線編輯器（Leaflet）與觀戰室 2D 圖層（Cesium）共用，確保圖磚網址與版權標示一致。
 */

export type BasemapId = 'cyclosm' | 'osm' | 'topo';

export const BASEMAP_IDS: readonly BasemapId[] = ['cyclosm', 'osm', 'topo'];

export interface BasemapDef {
  id: BasemapId;
  /** 精簡名稱（路線編輯器底圖按鈕） */
  label: string;
  /** 圖層選單顯示名稱 */
  menuLabel: string;
  url: string;
  subdomains?: readonly string[];
  maxZoom: number;
  /** Leaflet attribution HTML */
  attributionHtml: string;
  /** Cesium Credit HTML */
  creditHtml: string;
}

const OSM_ATTR = '地圖資料 &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> 貢獻者';
const OSM_CREDIT = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

export const BASEMAP_DEFS: Record<BasemapId, BasemapDef> = {
  cyclosm: {
    id: 'cyclosm',
    label: 'CyclOSM',
    menuLabel: 'CyclOSM',
    url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
    subdomains: ['a', 'b', 'c'],
    maxZoom: 20,
    attributionHtml: `<a href="https://www.cyclosm.org">CyclOSM</a> | ${OSM_ATTR}`,
    creditHtml: `<a href="https://www.cyclosm.org" target="_blank" rel="noopener">CyclOSM</a> | ${OSM_CREDIT}`,
  },
  osm: {
    id: 'osm',
    label: 'OSM',
    menuLabel: 'OSM 標準',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxZoom: 19,
    attributionHtml: OSM_ATTR,
    creditHtml: OSM_CREDIT,
  },
  topo: {
    id: 'topo',
    label: '地形',
    menuLabel: '地形（OpenTopoMap）',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    subdomains: ['a', 'b', 'c'],
    maxZoom: 17,
    attributionHtml: `${OSM_ATTR} | 樣式 &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)`,
    creditHtml: `${OSM_CREDIT} | <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA)`,
  },
};

export function isBasemapId(value: string): value is BasemapId {
  return value === 'cyclosm' || value === 'osm' || value === 'topo';
}
