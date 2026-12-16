import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapConfig } from '../god-eye/mapConfig.js';
import { availableMapLayers } from '../god-eye/mapLayer.js';
import { MapControls, mapLayerToggleLabel } from './MapControls.js';

const NO_KEYS_CONFIG: MapConfig = { googleMapsApiKey: '', cesiumIonToken: '' };
const FULL_KEYS_CONFIG: MapConfig = { googleMapsApiKey: 'g-key', cesiumIonToken: 'ion-key' };

describe('mapLayerToggleLabel', () => {
  it('shows 3D 地圖 / 3D when currently in 2D and 2D 地圖 / 2D when currently in 3D', () => {
    expect(mapLayerToggleLabel({ kind: '2d', basemap: 'osm' })).toEqual({
      text: '3D 地圖',
      shortText: '3D',
      ariaLabel: '切換地圖圖層（目前 2D，可切換 3D 地圖）',
    });
    expect(mapLayerToggleLabel({ kind: '2d', basemap: 'cyclosm' }).text).toBe('3D 地圖');
    expect(mapLayerToggleLabel({ kind: '3d', mode: 'google' })).toEqual({
      text: '2D 地圖',
      shortText: '2D',
      ariaLabel: '切換地圖圖層（目前 3D，可切換 2D 地圖）',
    });
    expect(mapLayerToggleLabel({ kind: '3d', mode: 'ion' }).text).toBe('2D 地圖');
    expect(mapLayerToggleLabel({ kind: '3d', mode: 'flat' }).shortText).toBe('2D');
  });
});

describe('MapControls', () => {
  it('renders 3D 地圖 in 2D mode and switches to 2D 地圖 in 3D mode with aria-label', () => {
    const html2d = renderToStaticMarkup(
      <MapControls
        config={FULL_KEYS_CONFIG}
        choice={{ kind: '2d', basemap: 'osm' }}
        onSelectLayer={() => {}}
        showModeLabel
      />,
    );
    expect(html2d).toContain('sp-map-btn-labeled');
    expect(html2d).toContain('>3D 地圖</span>');
    expect(html2d).toContain('aria-label="切換地圖圖層（目前 2D，可切換 3D 地圖）"');

    const html3d = renderToStaticMarkup(
      <MapControls
        config={FULL_KEYS_CONFIG}
        choice={{ kind: '3d', mode: 'google' }}
        onSelectLayer={() => {}}
        showModeLabel
      />,
    );
    expect(html3d).toContain('>2D 地圖</span>');
    expect(html3d).toContain('aria-label="切換地圖圖層（目前 3D，可切換 2D 地圖）"');
  });

  it('uses short labels (3D / 2D) in compact/mobile mode while keeping full aria-label', () => {
    const html2d = renderToStaticMarkup(
      <MapControls
        config={FULL_KEYS_CONFIG}
        choice={{ kind: '2d', basemap: 'osm' }}
        onSelectLayer={() => {}}
        showModeLabel
        compactModeLabel
      />,
    );
    expect(html2d).toContain('>3D</span>');
    expect(html2d).not.toContain('>3D 地圖</span>');
    expect(html2d).toContain('aria-label="切換地圖圖層（目前 2D，可切換 3D 地圖）"');

    const html3d = renderToStaticMarkup(
      <MapControls
        config={FULL_KEYS_CONFIG}
        choice={{ kind: '3d', mode: 'flat' }}
        onSelectLayer={() => {}}
        showModeLabel
        compactModeLabel
      />,
    );
    expect(html3d).toContain('>2D</span>');
    expect(html3d).toContain('aria-label="切換地圖圖層（目前 3D，可切換 2D 地圖）"');
  });

  it('still displays the 3D toggle button when no 3D API keys are configured (flat 3D available)', () => {
    expect(availableMapLayers(NO_KEYS_CONFIG).some((opt) => opt.id === '3d:flat')).toBe(true);
    const html = renderToStaticMarkup(
      <MapControls
        config={NO_KEYS_CONFIG}
        choice={{ kind: '2d', basemap: 'osm' }}
        onSelectLayer={() => {}}
        showModeLabel
      />,
    );
    expect(html).toContain('>3D 地圖</span>');
  });

  it('keeps icon-only button when showModeLabel is omitted (rider page)', () => {
    const html = renderToStaticMarkup(
      <MapControls
        config={FULL_KEYS_CONFIG}
        choice={{ kind: '2d', basemap: 'cyclosm' }}
        onSelectLayer={() => {}}
      />,
    );
    expect(html).not.toContain('sp-map-btn-labeled');
    expect(html).not.toContain('sp-map-btn-label');
    expect(html).toContain('aria-label="切換地圖圖層"');
  });
});
