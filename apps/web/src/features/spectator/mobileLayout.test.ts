import { afterEach, expect, it, vi } from 'vitest';
import { loadMapLayer, saveMapLayer } from '../god-eye/mapLayer.js';
import { loadSidebarCollapsed } from '../map-data/intelDashboard.js';
import { loadPortraitSplitState } from './layout.js';
import {
  isMobileQuarterCompact,
  loadMobileSplit,
  MAP_HINT_KEY,
  MOBILE_SPLIT_KEY,
  readPreference,
  showMapHint,
  spectatorMapLayer,
  writePreference,
} from './mobileLayout.js';

afterEach(() => vi.unstubAllGlobals());

it('starts first-time spectators in 2D with collapsed mobile intel, while keeping saved preferences intact', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  vi.stubGlobal('window', { localStorage: storage });
  vi.stubGlobal('localStorage', storage);
  const config = { googleMapsApiKey: 'test', cesiumIonToken: '' };
  const hint = () => showMapHint(true, loadMapLayer(), readPreference(MAP_HINT_KEY) === 'true');

  // 初次進入：手機版情報欄預設收起（map-full）；桌面版情報欄與預覽頁直式分割照舊
  expect(loadMobileSplit()).toBe('map-full');
  expect(loadSidebarCollapsed(storage)).toBe(false);
  expect(loadPortraitSplitState(storage)).toBe('half');

  // 初次進入：桌機與手機皆預設 2D OSM
  expect(spectatorMapLayer(true, loadMapLayer(), config)).toEqual({ kind: '2d', basemap: 'osm' });
  expect(spectatorMapLayer(false, null, config)).toEqual({ kind: '2d', basemap: 'osm' });

  // 既有的手機分割偏好（quarter / half）不被預設覆蓋
  writePreference(MOBILE_SPLIT_KEY, 'quarter');
  expect(loadMobileSplit()).toBe('quarter');
  writePreference(MOBILE_SPLIT_KEY, 'half');
  expect(loadMobileSplit()).toBe('half');

  // 提示與已儲存 3D 圖層偏好
  expect(hint()).toBe(true);
  writePreference(MAP_HINT_KEY, 'true');
  expect(hint()).toBe(false);
  saveMapLayer({ kind: '3d', mode: 'google' });
  expect(spectatorMapLayer(true, loadMapLayer(), config)).toEqual({ kind: '3d', mode: 'google' });
  expect(spectatorMapLayer(false, loadMapLayer(), config)).toEqual({ kind: '3d', mode: 'google' });
});

it('only enables quarter compact mode for portrait stacked quarter layout', () => {
  expect(isMobileQuarterCompact('stacked', 'quarter', 'portrait')).toBe(true);
  expect(isMobileQuarterCompact('stacked', 'half', 'portrait')).toBe(false);
  expect(isMobileQuarterCompact('stacked', 'map-full', 'portrait')).toBe(false);
  expect(isMobileQuarterCompact('stacked', 'cctv-full', 'portrait')).toBe(false);
  expect(isMobileQuarterCompact('stacked', 'quarter', 'landscape')).toBe(false);
  expect(isMobileQuarterCompact('desktop', 'quarter', 'landscape')).toBe(false);
});
