import { describe, expect, it } from 'vitest';
import { parseRecapImagery, recapAttributionText, resolveRecapLayer } from './recapLayer.js';

describe('recapLayer', () => {
  it('一般網頁模式有 Google 金鑰時可用 Google 3D', () => {
    const plan = resolveRecapLayer(
      { googleMapsApiKey: 'g-key', cesiumIonToken: 'ion-tok' },
      { renderMode: false },
    );
    expect(plan.useGoogle3D).toBe(true);
    expect(recapAttributionText(plan)).toContain('Google');
  });

  it('渲染模式（?render=1）即使有 Google 金鑰也絕不使用 Google 3D', () => {
    const planWithIon = resolveRecapLayer(
      { googleMapsApiKey: 'g-key', cesiumIonToken: 'ion-tok' },
      { renderMode: true },
    );
    expect(planWithIon.useGoogle3D).toBe(false);
    expect(planWithIon.useWorldTerrain).toBe(true);
    // 渲染模式預設影像是 EOX Sentinel-2 cloudless 2016（CC BY 4.0），即使有 ion token 也一樣
    expect(planWithIon.imagery).toBe('eox');
    expect(recapAttributionText(planWithIon)).toContain('Terrain © Cesium ion');
    expect(recapAttributionText(planWithIon)).toContain('Copernicus Sentinel data 2016');

    // OSM／CyclOSM／OpenTopoMap 的圖磚政策不允許大量抓取：渲染模式一律改用 eox
    for (const imageryParam of ['osm', 'cyclosm', 'topo']) {
      const plan = resolveRecapLayer({ googleMapsApiKey: 'g-key', cesiumIonToken: 'ion-tok' }, { renderMode: true, imageryParam });
      expect(plan.imagery).toBe('eox');
    }
    // 只有明確要求 ion 且有 token 時才用 ion 影像
    const ion = resolveRecapLayer({ googleMapsApiKey: '', cesiumIonToken: 'ion-tok' }, { renderMode: true, imageryParam: 'ion' });
    expect(ion.imagery).toBe('ion');
  });

  it('一般網頁模式仍可指定 osm', () => {
    const plan = resolveRecapLayer({ googleMapsApiKey: '', cesiumIonToken: '' }, { renderMode: false, imageryParam: 'osm' });
    expect(plan.imagery).toBe('osm');
    expect(recapAttributionText(plan)).toContain('OpenStreetMap');
  });

  it('渲染模式沒有金鑰時降級為無地形 + EOX 影像，?imagery=ion 也退回 eox', () => {
    const plan = resolveRecapLayer(
      { googleMapsApiKey: '', cesiumIonToken: '' },
      { renderMode: true, imageryParam: 'ion' },
    );
    expect(plan).toEqual({ useGoogle3D: false, useWorldTerrain: false, imagery: 'eox' });
    expect(recapAttributionText(plan)).toBe(
      'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)',
    );
  });

  it('解析 imagery 參數（不分大小寫，不認識的值回 null）', () => {
    expect(parseRecapImagery('OSM')).toBe('osm');
    expect(parseRecapImagery('EOX')).toBe('eox');
    expect(parseRecapImagery('cyclosm')).toBe('cyclosm');
    expect(parseRecapImagery('topo')).toBe('topo');
    expect(parseRecapImagery('google')).toBeNull();
    expect(parseRecapImagery('')).toBeNull();
  });
});
