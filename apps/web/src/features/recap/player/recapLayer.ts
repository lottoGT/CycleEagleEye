/**
 * 回顧播放器的底圖與影像圖層解析，以及版權標示文字（純函式）。
 *
 * 規則（見 packages/shared/src/recap.ts）：
 * - 一般網頁模式（renderMode = false）：照既有規則，有 Google 金鑰時可用 Google 3D Tiles，
 *   否則 Cesium ion，再否則無地形 + OSM。若網址明確指定 ?imagery= 則套用指定影像。
 * - 錄影渲染模式（renderMode = true，?render=1）：嚴禁使用 Google Photorealistic 3D Tiles；
 *   地形使用 Cesium World Terrain（有 ion token 時）或橢球面。影像預設 EOX Sentinel-2 cloudless 2016（CC BY 4.0）；
 *   只有明確 ?imagery=ion 且有 token 時才用 ion。osm／cyclosm／topo 的圖磚政策不允許大量抓取，
 *   渲染模式一律改用 eox。
 */
import { BASEMAP_DEFS, type BasemapId } from '../../basemaps.js';
import { pickMapMode, type MapConfig } from '../../god-eye/mapConfig.js';

/**
 * eox = EOX Sentinel-2 cloudless 2016（CC BY 4.0，可商用與錄影，只需標示來源）。
 * 2018 年之後的版本是 CC BY-NC-SA，不用。來源：https://cloudless.eox.at/documentation/license
 */
export type RecapImageryId = 'ion' | 'eox' | BasemapId;

/** EOX WMTS（GoogleMapsCompatible）的 2016 圖層；圖層清單見 https://tiles.maps.eox.at/wmts/1.0.0/WMTSCapabilities.xml */
export const EOX_S2_2016_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg';
export const EOX_S2_2016_MAX_LEVEL = 13;
export const EOX_ATTRIBUTION =
  'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)';

export interface RecapLayerPlan {
  /** 是否使用 Google Photorealistic 3D Tiles（渲染模式永遠為 false） */
  useGoogle3D: boolean;
  /** 是否使用 Cesium World Terrain */
  useWorldTerrain: boolean;
  /** 非 Google 3D 模式下的影像圖層 */
  imagery: RecapImageryId;
}

export function parseRecapImagery(raw: string | null | undefined): RecapImageryId | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'ion' || v === 'eox' || v === 'osm' || v === 'cyclosm' || v === 'topo') return v;
  return null;
}

export function resolveRecapLayer(
  config: MapConfig,
  opts: { renderMode: boolean; imageryParam?: string | null },
): RecapLayerPlan {
  const requested = parseRecapImagery(opts.imageryParam);
  const hasIon = Boolean(config.cesiumIonToken);

  if (opts.renderMode) {
    // 渲染模式絕不使用 Google Photorealistic 3D Tiles
    const imagery: RecapImageryId = requested === 'ion' && hasIon ? 'ion' : 'eox';
    return {
      useGoogle3D: false,
      useWorldTerrain: hasIon,
      imagery,
    };
  }

  // 一般網頁模式：若使用者未強制指定 imagery，照既有的 Google -> ion -> flat 優先序
  if (!requested) {
    const mode = pickMapMode(config);
    if (mode === 'google') {
      return { useGoogle3D: true, useWorldTerrain: false, imagery: 'osm' };
    }
    if (mode === 'ion') {
      return { useGoogle3D: false, useWorldTerrain: true, imagery: 'ion' };
    }
    return { useGoogle3D: false, useWorldTerrain: false, imagery: 'osm' };
  }

  return {
    useGoogle3D: false,
    useWorldTerrain: hasIon,
    imagery: requested === 'ion' && !hasIon ? 'osm' : requested,
  };
}

/** 固定顯示於畫面角落（含錄影畫面燒入）的版權文字 */
export function recapAttributionText(active: RecapLayerPlan): string {
  if (active.useGoogle3D) {
    return 'Map data © Google';
  }
  const parts: string[] = [];
  if (active.useWorldTerrain) {
    parts.push('Terrain © Cesium ion');
  }
  if (active.imagery === 'ion') {
    parts.push('Imagery © Cesium ion / Bing Maps');
  } else if (active.imagery === 'eox') {
    parts.push(EOX_ATTRIBUTION);
  } else if (active.imagery === 'cyclosm') {
    parts.push('CyclOSM · © OpenStreetMap contributors');
  } else if (active.imagery === 'topo') {
    parts.push('OpenTopoMap (CC-BY-SA) · © OpenStreetMap contributors');
  } else {
    parts.push('© OpenStreetMap contributors');
  }
  return parts.join(' · ');
}

export function basemapDefFor(imagery: BasemapId) {
  return BASEMAP_DEFS[imagery];
}
