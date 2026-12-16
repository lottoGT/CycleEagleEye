import { describe, expect, it } from 'vitest';
import type { MapConfig } from './mapConfig.js';
import {
  availableMapLayers,
  defaultMapLayer,
  entersThreeD,
  isMapLayerAvailable,
  loadMapLayer,
  mapLayerLabel,
  parseMapLayer,
  resolveMapLayer,
  resolveSpectatorMapLayer,
  sameMapLayer,
  saveMapLayer,
  serializeMapLayer,
  SPECTATOR_DEFAULT_MAP_LAYER,
  type MapLayerChoice,
} from './mapLayer.js';

const cfg = (google: boolean, ion: boolean): MapConfig => ({
  googleMapsApiKey: google ? 'g-key' : '',
  cesiumIonToken: ion ? 'ion-token' : '',
});

describe('availableMapLayers（可選圖層清單）', () => {
  it('Google 與 ion 都有時顯示 3D 實景、3D 地形與三種 2D 底圖（不含無地形）', () => {
    const list = availableMapLayers(cfg(true, true));
    expect(list.map((o) => o.id)).toEqual(['3d:google', '3d:ion', '2d:cyclosm', '2d:osm', '2d:topo']);
    expect(list.map((o) => o.label)).toEqual(['3D 實景', '3D 地形', 'CyclOSM', 'OSM 標準', '地形（OpenTopoMap）']);
  });

  it('只有 Google 金鑰時不顯示 3D 地形', () => {
    const list = availableMapLayers(cfg(true, false));
    expect(list.map((o) => o.id)).toEqual(['3d:google', '2d:cyclosm', '2d:osm', '2d:topo']);
  });

  it('只有 ion token 時不顯示 3D 實景', () => {
    const list = availableMapLayers(cfg(false, true));
    expect(list.map((o) => o.id)).toEqual(['3d:ion', '2d:cyclosm', '2d:osm', '2d:topo']);
  });

  it('都沒有金鑰時提供 3D（無地形）與三種 2D 底圖，讓使用者能切回 3D', () => {
    const list = availableMapLayers(cfg(false, false));
    expect(list.map((o) => o.id)).toEqual(['3d:flat', '2d:cyclosm', '2d:osm', '2d:topo']);
  });
});

describe('resolveMapLayer（選擇與自動挑選）', () => {
  it('沒存過時維持原本的自動挑選（google → ion → flat）', () => {
    expect(resolveMapLayer(null, cfg(true, true))).toEqual({ kind: '3d', mode: 'google' });
    expect(resolveMapLayer(null, cfg(false, true))).toEqual({ kind: '3d', mode: 'ion' });
    expect(resolveMapLayer(null, cfg(false, false))).toEqual({ kind: '3d', mode: 'flat' });
    expect(defaultMapLayer(cfg(false, true))).toEqual({ kind: '3d', mode: 'ion' });
  });

  it('存的 2D 底圖在任何金鑰設定下都保留', () => {
    const c2d: MapLayerChoice = { kind: '2d', basemap: 'cyclosm' };
    expect(resolveMapLayer(c2d, cfg(true, true))).toEqual(c2d);
    expect(resolveMapLayer(c2d, cfg(false, false))).toEqual(c2d);
  });

  it('存的 3D 模式缺少對應金鑰時退回自動挑選', () => {
    expect(resolveMapLayer({ kind: '3d', mode: 'google' }, cfg(false, true))).toEqual({ kind: '3d', mode: 'ion' });
    expect(resolveMapLayer({ kind: '3d', mode: 'google' }, cfg(false, false))).toEqual({ kind: '3d', mode: 'flat' });
    expect(resolveMapLayer({ kind: '3d', mode: 'ion' }, cfg(true, false))).toEqual({ kind: '3d', mode: 'google' });
    expect(isMapLayerAvailable({ kind: '3d', mode: 'google' }, cfg(false, false))).toBe(false);
    expect(isMapLayerAvailable({ kind: '3d', mode: 'flat' }, cfg(false, false))).toBe(true);
  });

  it('金鑰齊全時尊重使用者選擇的 3D 地形', () => {
    expect(resolveMapLayer({ kind: '3d', mode: 'ion' }, cfg(true, true))).toEqual({ kind: '3d', mode: 'ion' });
  });
});

describe('resolveSpectatorMapLayer（觀戰室乾淨模式預設）', () => {
  it('初次進入一律預設 2D OSM，不受 3D 金鑰影響；預覽頁 defaultMapLayer 維持 3D', () => {
    expect(SPECTATOR_DEFAULT_MAP_LAYER).toEqual({ kind: '2d', basemap: 'osm' });
    expect(resolveSpectatorMapLayer(null, cfg(true, true))).toEqual({ kind: '2d', basemap: 'osm' });
    expect(resolveSpectatorMapLayer(null, cfg(false, true))).toEqual({ kind: '2d', basemap: 'osm' });
    expect(resolveSpectatorMapLayer(null, cfg(false, false))).toEqual({ kind: '2d', basemap: 'osm' });
    expect(defaultMapLayer(cfg(true, true))).toEqual({ kind: '3d', mode: 'google' });
  });

  it('已存過地圖選擇的觀眾不受預設覆蓋', () => {
    expect(resolveSpectatorMapLayer({ kind: '3d', mode: 'google' }, cfg(true, true))).toEqual({ kind: '3d', mode: 'google' });
    expect(resolveSpectatorMapLayer({ kind: '3d', mode: 'ion' }, cfg(true, true))).toEqual({ kind: '3d', mode: 'ion' });
    expect(resolveSpectatorMapLayer({ kind: '3d', mode: 'flat' }, cfg(false, false))).toEqual({ kind: '3d', mode: 'flat' });
    expect(resolveSpectatorMapLayer({ kind: '2d', basemap: 'cyclosm' }, cfg(true, true))).toEqual({ kind: '2d', basemap: 'cyclosm' });
  });
});

describe('parseMapLayer / serializeMapLayer / storage', () => {
  it('所有合法選項可雙向序列化', () => {
    const cases: MapLayerChoice[] = [
      { kind: '3d', mode: 'google' },
      { kind: '3d', mode: 'ion' },
      { kind: '3d', mode: 'flat' },
      { kind: '2d', basemap: 'cyclosm' },
      { kind: '2d', basemap: 'osm' },
      { kind: '2d', basemap: 'topo' },
    ];
    for (const c of cases) {
      const parsed = parseMapLayer(serializeMapLayer(c));
      expect(parsed).toEqual(c);
      expect(sameMapLayer(parsed!, c)).toBe(true);
    }
  });

  it('無效或損壞的字串回傳 null', () => {
    expect(parseMapLayer(null)).toBeNull();
    expect(parseMapLayer('')).toBeNull();
    expect(parseMapLayer('2d:satellite')).toBeNull();
    expect(parseMapLayer('3d:unknown')).toBeNull();
    expect(parseMapLayer('garbage')).toBeNull();
  });

  it('透過 storage 讀寫並安全忽略 storage 例外', () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    expect(loadMapLayer('test.key', store)).toBeNull();
    saveMapLayer({ kind: '2d', basemap: 'topo' }, 'test.key', store);
    expect(loadMapLayer('test.key', store)).toEqual({ kind: '2d', basemap: 'topo' });

    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveMapLayer({ kind: '2d', basemap: 'osm' }, 'k', broken)).not.toThrow();
    expect(loadMapLayer('k', broken)).toBeNull();
  });

  it('mapLayerLabel 回傳人類可讀名稱', () => {
    expect(mapLayerLabel({ kind: '3d', mode: 'google' })).toBe('3D 實景');
    expect(mapLayerLabel({ kind: '3d', mode: 'ion' })).toBe('3D 地形');
    expect(mapLayerLabel({ kind: '3d', mode: 'flat' })).toBe('3D（無地形）');
    expect(mapLayerLabel({ kind: '2d', basemap: 'cyclosm' })).toBe('2D・CyclOSM');
    expect(mapLayerLabel({ kind: '2d', basemap: 'osm' })).toBe('2D・OSM 標準');
    expect(mapLayerLabel({ kind: '2d', basemap: 'topo' })).toBe('2D・地形');
  });
});

describe('entersThreeD（每次從 2D 切到 3D 都提示耗電）', () => {
  it('2D 切到 3D 為 true，每次都是', () => {
    expect(entersThreeD({ kind: '2d', basemap: 'cyclosm' }, { kind: '3d', mode: 'flat' })).toBe(true);
    expect(entersThreeD({ kind: '2d', basemap: 'osm' }, { kind: '3d', mode: 'google' })).toBe(true);
  });
  it('3D 之間互換、切回 2D、2D 換底圖都不提示', () => {
    expect(entersThreeD({ kind: '3d', mode: 'google' }, { kind: '3d', mode: 'ion' })).toBe(false);
    expect(entersThreeD({ kind: '3d', mode: 'flat' }, { kind: '2d', basemap: 'cyclosm' })).toBe(false);
    expect(entersThreeD({ kind: '2d', basemap: 'cyclosm' }, { kind: '2d', basemap: 'topo' })).toBe(false);
  });
});
