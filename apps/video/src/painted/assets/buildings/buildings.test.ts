import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  LocalModelsProvider,
  LocalOverride,
  parseLocalModelsManifest,
  resolveLocalModelPath,
} from '../LocalOverride.js';
import type { AssetDefinition, AssetRenderProps } from '../types.js';
import { BUILDING_ASSETS } from './index.js';

const KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FORBIDDEN_BRAND_PATTERNS = [
  /7-?eleven/i,
  /7-?11/i,
  /family\s*mart/i,
  /hi-?life/i,
  /\bcpc\b/i,
  /中油/i,
  /全家/i,
  /萊爾富/i,
];

describe('BUILDING_ASSETS registry metadata & spec compliance', () => {
  it('contains all 9 general buildings and 4 landmarks (13 assets total)', () => {
    const buildings = BUILDING_ASSETS.filter((a) => a.kind === 'building');
    const landmarks = BUILDING_ASSETS.filter((a) => a.kind === 'landmark');

    expect(buildings).toHaveLength(9);
    expect(landmarks).toHaveLength(4);
    expect(BUILDING_ASSETS).toHaveLength(13);

    const ids = new Set(BUILDING_ASSETS.map((a) => a.id));
    expect(ids.has('convenience-store')).toBe(true);
    expect(ids.has('betel-nut-stand')).toBe(true);
    expect(ids.has('townhouse-classic')).toBe(true);
    expect(ids.has('townhouse-balcony')).toBe(true);
    expect(ids.has('townhouse-corner')).toBe(true);
    expect(ids.has('wayside-temple')).toBe(true);
    expect(ids.has('gas-station')).toBe(true);
    expect(ids.has('tin-roof-farmhouse')).toBe(true);
    expect(ids.has('apartment-building')).toBe(true);
    expect(ids.has('highest-convenience-store')).toBe(true);
    expect(ids.has('wuling-monument')).toBe(true);
    expect(ids.has('geographic-center-monument')).toBe(true);
    expect(ids.has('tropic-of-cancer-marker')).toBe(true);
  });

  it('enforces unique kebab-case IDs across all entries', () => {
    const seen = new Set<string>();
    for (const asset of BUILDING_ASSETS) {
      expect(asset.id).toMatch(KEBAB_CASE_RE);
      expect(seen.has(asset.id)).toBe(false);
      seen.add(asset.id);
    }
  });

  it('requires valid license, positive dimensions, and non-empty zones on every entry', () => {
    for (const asset of BUILDING_ASSETS) {
      expect(asset.nameZh.trim().length).toBeGreaterThan(0);
      expect(asset.footprintM.width).toBeGreaterThan(0);
      expect(asset.footprintM.depth).toBeGreaterThan(0);
      expect(asset.heightM).toBeGreaterThan(0);
      expect(asset.zones.length).toBeGreaterThan(0);

      expect(asset.license).toBeDefined();
      expect(['procedural', 'cc0', 'local-only']).toContain(asset.license.source);
      expect(asset.license.license.trim().length).toBeGreaterThan(0);
      if (asset.license.source === 'procedural') {
        expect(asset.license.url).toBeNull();
      }
      expect(typeof asset.Component).toBe('function');
    }
  });

  it('requires non-empty public reference URLs for every landmark', () => {
    const landmarks = BUILDING_ASSETS.filter((a) => a.kind === 'landmark');
    expect(landmarks.length).toBeGreaterThan(0);
    for (const lm of landmarks) {
      expect(lm.license.references.length).toBeGreaterThan(0);
      for (const ref of lm.license.references) {
        expect(ref).toMatch(/^https?:\/\//);
      }
    }
  });

  it('contains no trademarked brand names in ids or Chinese names', () => {
    for (const asset of BUILDING_ASSETS) {
      for (const pattern of FORBIDDEN_BRAND_PATTERNS) {
        expect(asset.id).not.toMatch(pattern);
        expect(asset.nameZh).not.toMatch(pattern);
      }
    }
  });
});

describe('LocalOverride (Plan C) fallback behavior', () => {
  it('returns null from resolveLocalModelPath when no local model exists', () => {
    expect(resolveLocalModelPath('wuling-monument')).toBeNull();
    expect(resolveLocalModelPath('wuling-monument', {})).toBeNull();
    expect(resolveLocalModelPath('wuling-monument', { 'other-id': 'local-models/other.glb' })).toBeNull();
    expect(resolveLocalModelPath('wuling-monument', { 'wuling-monument': '   ' })).toBeNull();
  });

  it('renders the procedural component when no local GLB model is configured', () => {
    let calledWithProps: AssetRenderProps | null = null;
    function FakeProcedural(props: AssetRenderProps) {
      calledWithProps = props;
      return createElement('div', { 'data-procedural': 'true' }, `seed-${props.seed}-frame-${props.frame}`);
    }

    const fakeAsset: AssetDefinition = {
      id: 'test-building',
      kind: 'building',
      nameZh: '測試建築',
      zones: ['urban'],
      footprintM: { width: 5, depth: 5 },
      heightM: 4,
      license: {
        source: 'procedural',
        url: null,
        license: 'MIT（本專案程式產生）',
        references: [],
      },
      Component: FakeProcedural,
    };

    const html = renderToStaticMarkup(
      createElement(
        LocalModelsProvider,
        {
          localModels: {},
          children: createElement(LocalOverride, {
            asset: fakeAsset,
            renderProps: { frame: 12, fps: 30, seed: 77 },
          }),
        },
      ),
    );

    expect(html).toContain('data-procedural="true"');
    expect(html).toContain('seed-77-frame-12');
    expect(calledWithProps).toEqual({ frame: 12, fps: 30, seed: 77 });
  });

  it('parses manifest entries only for existing safe .glb files and ignores missing or unsafe paths', () => {
    const map = parseLocalModelsManifest(
      {
        models: [
          {
            id: 'wuling-monument',
            file: 'wuling-monument.glb',
            sourceUrl: 'https://example.com/wuling',
            license: 'CC0 1.0',
          },
          {
            id: 'missing-model',
            file: 'does-not-exist.glb',
            sourceUrl: 'https://example.com/missing',
            license: 'CC0 1.0',
          },
          {
            id: 'unsafe-path',
            file: '../secret.glb',
            sourceUrl: 'https://example.com/unsafe',
            license: 'CC0 1.0',
          },
        ],
      },
      ['wuling-monument.glb', 'wayside-temple.glb', 'README.md'],
    );

    expect(map['wuling-monument']).toBe('local-models/wuling-monument.glb');
    expect(map['wayside-temple']).toBe('local-models/wayside-temple.glb');
    expect(map['missing-model']).toBeUndefined();
    expect(map['unsafe-path']).toBeUndefined();
  });
});
