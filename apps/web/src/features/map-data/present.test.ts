import { describe, expect, it } from 'vitest';
import type { MapDataSourceStatus, Poi } from '@cgel/shared';
import {
  CALM_WIND_COLOR,
  DEFAULT_LAYERS,
  SPECTATOR_DEFAULT_LAYERS,
  UNKNOWN_WIND_COLOR,
  googleMapsLink,
  loadLayers,
  poiBranchName,
  poiStyle,
  rainDropCount,
  rainLevel,
  relativeWindArrowDeg,
  saveLayers,
  sourceLines,
  tempLevel,
  visiblePois,
  windBlowToDeg,
  windColor,
  type WindOnRoute,
} from './present.js';

describe('layers storage & filtering', () => {
  it('falls back to defaults on invalid storage data and includes roads, traffic, and roadAlerts enabled by default', () => {
    expect(DEFAULT_LAYERS.roads).toBe(true);
    expect(DEFAULT_LAYERS.traffic).toBe(true);
    expect(DEFAULT_LAYERS.roadAlerts).toBe(true);
    expect(loadLayers('k', { getItem: () => null })).toEqual(DEFAULT_LAYERS);
    expect(loadLayers('k', { getItem: () => '{bad json' })).toEqual(DEFAULT_LAYERS);
    expect(loadLayers('k', { getItem: () => JSON.stringify({ convenience: false, roads: false, cctv: 'yes' }) })).toEqual({
      ...DEFAULT_LAYERS,
      convenience: false,
      roads: false,
    });
  });

  it('saves and loads layers', () => {
    let saved = '';
    saveLayers('k', { ...DEFAULT_LAYERS, supply: true }, { setItem: (_k, v) => (saved = v) });
    expect(loadLayers('k', { getItem: () => saved }).supply).toBe(true);
  });

  it('uses clean defaults for spectator without altering DEFAULT_LAYERS or saved spectator preferences', () => {
    expect(SPECTATOR_DEFAULT_LAYERS).toEqual({
      trails: true,
      roads: false,
      traffic: false,
      roadAlerts: true,
      convenience: false,
      fuel: false,
      supply: false,
      favorite: false,
      cctv: false,
      weather: false,
    });
    // 初次進入觀戰室：只開車手軌跡與道路管制
    expect(loadLayers('cgel.mapData.layers.spectator', { getItem: () => null }, SPECTATOR_DEFAULT_LAYERS)).toEqual(
      SPECTATOR_DEFAULT_LAYERS,
    );
    expect(loadLayers('cgel.mapData.layers.spectator', { getItem: () => '{bad' }, SPECTATOR_DEFAULT_LAYERS)).toEqual(
      SPECTATOR_DEFAULT_LAYERS,
    );
    // 已存過設定的觀眾不受影響
    const existing = JSON.stringify({
      ...DEFAULT_LAYERS,
      weather: true,
      cctv: true,
      roadAlerts: false,
    });
    expect(loadLayers('cgel.mapData.layers.spectator', { getItem: () => existing }, SPECTATOR_DEFAULT_LAYERS)).toEqual({
      ...DEFAULT_LAYERS,
      weather: true,
      cctv: true,
      roadAlerts: false,
    });
    // 車手頁與預覽頁使用的 DEFAULT_LAYERS 預設不變
    expect(loadLayers('cgel.mapData.layers.rider', { getItem: () => null })).toEqual(DEFAULT_LAYERS);
    expect(loadLayers('cgel.mapData.layers.3d', { getItem: () => null })).toEqual(DEFAULT_LAYERS);
  });

  it('filters POIs by layer toggles', () => {
    const base = { name: 'x', brand: null, lat: 24, lng: 121, routeDistM: 0, offRouteM: 0, origin: 'osm' as const, note: null };
    const pois: Poi[] = [
      { ...base, id: '1', category: 'convenience' },
      { ...base, id: '2', category: 'water' },
      { ...base, id: '3', category: 'favorite', origin: 'favorite' },
    ];
    expect(visiblePois(pois, DEFAULT_LAYERS).map((p) => p.id)).toEqual(['1', '3']);
    expect(visiblePois(pois, { ...DEFAULT_LAYERS, supply: true }).map((p) => p.id)).toEqual(['1', '2', '3']);
  });
});

describe('googleMapsLink', () => {
  it('以緯度、經度的順序保留精度並編碼逗號', () => {
    expect(googleMapsLink({ lat: -33.865143, lng: 151.2099 }).href).toBe(
      'https://www.google.com/maps/search/?api=1&query=-33.865143%2C151.2099',
    );
  });

  it('不將名稱、備註或其中的特殊字元帶進查詢', () => {
    const favorite = { lat: 0, lng: -1, name: '補給 & 茶 #1? + 100%', note: '&key=private' };
    const url = new URL(googleMapsLink(favorite).href);
    expect([...url.searchParams]).toEqual([['api', '1'], ['query', '0,-1']]);
    expect(url.hash).toBe('');
  });
});

describe('poiStyle', () => {
  it('uses distinct brand colors and badges for recognized convenience/fuel brands', () => {
    expect(poiStyle({ category: 'convenience', brand: '7-ELEVEN' })).toMatchObject({ glyph: '7', badge: '7-11', label: '7-ELEVEN' });
    expect(poiStyle({ category: 'convenience', brand: '全家' })).toMatchObject({ glyph: '全', badge: '全家', label: '全家' });
    expect(poiStyle({ category: 'convenience', brand: '萊爾富' })).toMatchObject({ badge: '萊爾富' });
    expect(poiStyle({ category: 'convenience', brand: 'OK' })).toMatchObject({ badge: 'OK' });
    expect(poiStyle({ category: 'convenience', brand: '美廉社' })).toMatchObject({ badge: '美廉社' });
    expect(poiStyle({ category: 'fuel', brand: '中油' })).toMatchObject({ glyph: '油', badge: '中油', label: '中油' });
    expect(poiStyle({ category: 'fuel', brand: '台塑' })).toMatchObject({ badge: '台塑' });
    expect(poiStyle({ category: 'fuel', brand: '全國' })).toMatchObject({ badge: '全國' });
    expect(poiStyle({ category: 'convenience', brand: '某某超商' })).toMatchObject({ glyph: '超', badge: null, label: '超商' });
    expect(poiStyle({ category: 'favorite', brand: null })).toMatchObject({ glyph: '熱', badge: null, label: '熱門補給點' });
  });
});

describe('poiBranchName', () => {
  it('strips brand aliases and casing, returning null when nothing remains', () => {
    expect(poiBranchName({ name: '7-ELEVEN 沙田門市', brand: '7-ELEVEN' })).toBe('沙田門市');
    expect(poiBranchName({ name: '7-11 沙田門市', brand: '7-ELEVEN' })).toBe('沙田門市');
    expect(poiBranchName({ name: '7-eleven 霧社門市', brand: '7-ELEVEN' })).toBe('霧社門市');
    expect(poiBranchName({ name: '統一超商 埔里門市', brand: '7-ELEVEN' })).toBe('埔里門市');
    expect(poiBranchName({ name: '全家便利商店 埔里中山店', brand: '全家' })).toBe('埔里中山店');
    expect(poiBranchName({ name: 'FamilyMart 沙鹿店', brand: '全家' })).toBe('沙鹿店');
    expect(poiBranchName({ name: 'Hi-Life 清水店', brand: '萊爾富' })).toBe('清水店');
    expect(poiBranchName({ name: 'OK超商 沙鹿店', brand: 'OK' })).toBe('沙鹿店');
    expect(poiBranchName({ name: '台灣中油 沙鹿站', brand: '中油' })).toBe('沙鹿站');
    expect(poiBranchName({ name: '7-ELEVEN', brand: '7-ELEVEN' })).toBeNull();
    expect(poiBranchName({ name: '7-11', brand: '7-ELEVEN' })).toBeNull();
    expect(poiBranchName({ name: '統一超商', brand: '7-ELEVEN' })).toBeNull();
    expect(poiBranchName({ name: '全家便利商店', brand: '全家' })).toBeNull();
    expect(poiBranchName({ name: 'OK超商', brand: 'OK' })).toBeNull();
    expect(poiBranchName({ name: '埔里單車', brand: null })).toBeNull();
  });
});

describe('rainLevel & rainDropCount', () => {
  it('classifies none, possible, rain and unknown', () => {
    expect(rainLevel({ precipMm: null, precipProbabilityPct: null })).toBe('unknown');
    expect(rainLevel({ precipMm: 0, precipProbabilityPct: 10 })).toBe('none');
    expect(rainLevel({ precipMm: 0.1, precipProbabilityPct: 10 })).toBe('possible');
    expect(rainLevel({ precipMm: 0, precipProbabilityPct: 30 })).toBe('possible');
    expect(rainLevel({ precipMm: 0.5, precipProbabilityPct: 10 })).toBe('rain');
    expect(rainLevel({ precipMm: 0, precipProbabilityPct: 60 })).toBe('rain');
  });

  it('computes 0..3 solid raindrops for rain severity', () => {
    expect(rainDropCount(0, 'none')).toBe(0);
    expect(rainDropCount(0.3, 'possible')).toBe(0);
    expect(rainDropCount(null, 'unknown')).toBe(0);
    expect(rainDropCount(null, 'rain')).toBe(1);
    expect(rainDropCount(0.5, 'rain')).toBe(1);
    expect(rainDropCount(1.9, 'rain')).toBe(1);
    expect(rainDropCount(2.0, 'rain')).toBe(2);
    expect(rainDropCount(4.9, 'rain')).toBe(2);
    expect(rainDropCount(5.0, 'rain')).toBe(3);
    expect(rainDropCount(20, 'rain')).toBe(3);
  });
});

describe('windColor', () => {
  const makeWind = (
    feel: WindOnRoute['feel'],
    headwindMps: number,
    crosswindMps = 0,
  ): WindOnRoute => ({
    components: { headwindMps, crosswindMps },
    feel,
    text: '',
    routeBearingDeg: 0,
  });

  it('returns unknown color for null and calm gray for calm', () => {
    expect(windColor(null)).toBe(UNKNOWN_WIND_COLOR);
    expect(windColor(makeWind('calm', 0.3, 0.2))).toBe(CALM_WIND_COLOR);
  });

  it('interpolates headwind stops from light red to purple and clamps bounds', () => {
    expect(windColor(makeWind('headwind', 0.5))).toBe('#fca5a5');
    expect(windColor(makeWind('headwind', 1))).toBe('#fca5a5');
    expect(windColor(makeWind('headwind', 4))).toBe('#ef4444');
    expect(windColor(makeWind('headwind', 8))).toBe('#c026d3');
    expect(windColor(makeWind('headwind', 12))).toBe('#7e22ce');
    expect(windColor(makeWind('headwind', 25))).toBe('#7e22ce');
    // midpoint between 4 (#ef4444) and 8 (#c026d3) => avg RGB (216, 53, 140) => #d8358c
    expect(windColor(makeWind('headwind', 6))).toBe('#d8358c');
  });

  it('interpolates tailwind stops from light green to blue and clamps bounds', () => {
    expect(windColor(makeWind('tailwind', -1))).toBe('#86efac');
    expect(windColor(makeWind('tailwind', -4))).toBe('#22c55e');
    expect(windColor(makeWind('tailwind', -8))).toBe('#06b6d4');
    expect(windColor(makeWind('tailwind', -12))).toBe('#2563eb');
    expect(windColor(makeWind('tailwind', -18))).toBe('#2563eb');
    // midpoint between 8 (#06b6d4) and 12 (#2563eb) => avg RGB (22, 141, 224) => #168de0
    expect(windColor(makeWind('tailwind', -10))).toBe('#168de0');
  });

  it('interpolates crosswind stops using absolute crosswind magnitude', () => {
    expect(windColor(makeWind('crosswind', 0, 1))).toBe('#fde68a');
    expect(windColor(makeWind('crosswind', 0, -6))).toBe('#f59e0b');
    expect(windColor(makeWind('crosswind', 0, 10))).toBe('#ea580c');
    expect(windColor(makeWind('crosswind', 0, -15))).toBe('#ea580c');
  });
});

describe('tempLevel', () => {
  it('handles null and non-finite inputs as unknown', () => {
    expect(tempLevel(null)).toEqual({
      level: 'unknown',
      color: '#64748b',
      icon: 'none',
      label: '氣溫無資料',
      mercuryRatio: null,
    });
    expect(tempLevel(Number.NaN).level).toBe('unknown');
  });

  it('shows snowflake below 20°C, none for 20..28°C, and fireball above 28°C', () => {
    expect(tempLevel(-5)).toMatchObject({ level: 'cold', icon: 'snowflake', label: '寒冷', mercuryRatio: 0 });
    expect(tempLevel(11.9)).toMatchObject({ level: 'cold', icon: 'snowflake', label: '寒冷' });
    expect(tempLevel(12)).toMatchObject({ level: 'cool', icon: 'snowflake', label: '偏冷' });
    expect(tempLevel(19.9)).toMatchObject({ level: 'cool', icon: 'snowflake', label: '偏冷' });
    expect(tempLevel(20)).toMatchObject({ level: 'mild', icon: 'none', label: '舒適', mercuryRatio: 0.5 });
    expect(tempLevel(28)).toMatchObject({ level: 'mild', icon: 'none', label: '舒適', mercuryRatio: 0.7 });
    expect(tempLevel(28.1)).toMatchObject({ level: 'hot', icon: 'fireball', label: '炎熱' });
    expect(tempLevel(33)).toMatchObject({ level: 'hot', icon: 'fireball', label: '炎熱' });
    expect(tempLevel(33.1)).toMatchObject({ level: 'heat', icon: 'fireball', label: '高溫' });
    expect(tempLevel(45)).toMatchObject({ level: 'heat', icon: 'fireball', label: '高溫', mercuryRatio: 1 });
  });
});

describe('windBlowToDeg & relativeWindArrowDeg', () => {
  it('converts meteorological windFromDeg to blowing-to compass degrees', () => {
    expect(windBlowToDeg(null)).toBeNull();
    expect(windBlowToDeg(0)).toBe(180);
    expect(windBlowToDeg(180)).toBe(0);
    expect(windBlowToDeg(90)).toBe(270);
    expect(windBlowToDeg(225)).toBe(45);
    expect(windBlowToDeg(360)).toBe(180);
  });

  it('computes relative arrow angle where 0°=→ tailwind, 180°=← headwind, 270°=↑ right crosswind, 90°=↓ left crosswind', () => {
    expect(relativeWindArrowDeg(null, 0)).toBeNull();
    expect(relativeWindArrowDeg(0, null)).toBeNull();
    // 往北騎（0°）
    expect(relativeWindArrowDeg(0, 180)).toBe(0); // 南風吹往北 = 順風 →
    expect(relativeWindArrowDeg(0, 0)).toBe(180); // 北風吹往南 = 逆風 ←
    expect(relativeWindArrowDeg(0, 90)).toBe(270); // 東風（右側吹來，吹往左）= ↑
    expect(relativeWindArrowDeg(0, 270)).toBe(90); // 西風（左側吹來，吹往右）= ↓
    expect(relativeWindArrowDeg(0, 45)).toBe(225); // 東北風 = ↖ 斜逆風
    // 往東騎（90°），北風（0°）從左側吹來往右側吹 = ↓ (90°)
    expect(relativeWindArrowDeg(90, 0)).toBe(90);
    // 往南騎（180°），北風（0°）是順風 = → (0°)
    expect(relativeWindArrowDeg(180, 0)).toBe(0);
  });
});

describe('sourceLines', () => {
  it('formats ok, partial, error, disabled and hides favorites', () => {
    const now = Date.UTC(2026, 10, 17, 4, 0); // 12:00 UTC+8
    const sources: MapDataSourceStatus[] = [
      { source: 'favorites', state: 'ok', fetchedAt: now, error: null },
      { source: 'open-meteo', state: 'ok', fetchedAt: now - 600_000, error: null },
      { source: 'overpass', state: 'partial', fetchedAt: now, error: '2 格逾時' },
      { source: 'cwa', state: 'error', fetchedAt: null, error: '金鑰無效' },
      { source: 'tdx', state: 'disabled', fetchedAt: null, error: null },
    ];
    const lines = sourceLines(sources, now);
    expect(lines.map((l) => [l.source, l.tone])).toEqual([
      ['open-meteo', 'ok'],
      ['overpass', 'warn'],
      ['cwa', 'error'],
      ['tdx', 'off'],
    ]);
    expect(lines[0]!.text).toContain('資料時間');
    expect(lines[2]!.text).toContain('中央氣象署測站失敗：金鑰無效');
    expect(lines[3]!.text).toContain('未設定金鑰');
  });
});
