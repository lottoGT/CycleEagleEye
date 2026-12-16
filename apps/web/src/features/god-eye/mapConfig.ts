import { useEffect, useState } from 'react';
import { API, type PublicConfig } from '@cgel/shared';

/** GET API.config 回傳（PublicConfig）中，3D 檢視器需要的部分 */
export type MapConfig = Pick<PublicConfig, 'googleMapsApiKey' | 'cesiumIonToken'>;

/** google：Google Photorealistic 3D Tiles；ion：Cesium World Terrain + 影像；flat：橢球面 + OSM，沒有地形 */
export type MapMode = 'google' | 'ion' | 'flat';

export function pickMapMode(cfg: MapConfig): MapMode {
  if (cfg.googleMapsApiKey) return 'google';
  if (cfg.cesiumIonToken) return 'ion';
  return 'flat';
}

export function parseMapConfig(raw: unknown): MapConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    googleMapsApiKey: typeof o.googleMapsApiKey === 'string' ? o.googleMapsApiKey : '',
    cesiumIonToken: typeof o.cesiumIonToken === 'string' ? o.cesiumIonToken : '',
  };
}

export type Loadable<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; message: string };

export function useMapConfig(): Loadable<MapConfig> {
  const [result, setResult] = useState<Loadable<MapConfig>>({ state: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(API.config, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`伺服器回應 ${res.status}`);
        setResult({ state: 'ready', value: parseMapConfig(await res.json()) });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        setResult({ state: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => ctrl.abort();
  }, []);
  return result;
}
