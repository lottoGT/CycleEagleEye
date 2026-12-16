import { showMobileRanking } from './MobileRanking.js';
import { describe, expect, it } from 'vitest';
import {
  CCTV_STATE_STORAGE_KEY,
  clampPortraitRatio,
  cyclePortraitSplit,
  loadLandscapeCctvState,
  loadPortraitRatio,
  loadPortraitSplitState,
  parseLandscapeCctvState,
  parsePortraitRatio,
  parsePortraitSplitState,
  PORTRAIT_RATIO_KEY_STEP,
  PORTRAIT_RATIO_MAX,
  PORTRAIT_RATIO_MIN,
  PORTRAIT_RATIO_STORAGE_KEY,
  PORTRAIT_SPLIT_STORAGE_KEY,
  portraitSplitToRatio,
  resolveBroadcastLayout,
  saveLandscapeCctvState,
  savePortraitRatio,
  savePortraitSplitState,
  shouldShowHomeScreenHint,
  shouldSnapPortraitSplit,
  snapPortraitSplit,
  stepPortraitRatio,
} from './layout.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('resolveBroadcastLayout', () => {
  it('uses portrait only on phones held vertically', () => {
    expect(resolveBroadcastLayout({ width: 390, height: 844 })).toEqual({
      layout: 'portrait',
      compactLandscape: false,
    });
    expect(resolveBroadcastLayout({ width: 430, height: 932 })).toEqual({
      layout: 'portrait',
      compactLandscape: false,
    });
  });

  it('uses compact landscape on phones held horizontally (including Safari URL bar ~330px)', () => {
    expect(resolveBroadcastLayout({ width: 844, height: 390 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
    });
    expect(resolveBroadcastLayout({ width: 844, height: 330 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
    });
    expect(resolveBroadcastLayout({ width: 667, height: 375 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
    });
  });

  it('always uses non-compact landscape on tablets and desktops regardless of aspect ratio', () => {
    expect(resolveBroadcastLayout({ width: 768, height: 1024 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
    });
    expect(resolveBroadcastLayout({ width: 1024, height: 768 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
    });
    expect(resolveBroadcastLayout({ width: 1440, height: 900 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
    });
  });
});

describe('CCTV & portrait split persistence and state transitions', () => {
  it('parses and persists landscape CCTV state with fallback to mini', () => {
    expect(parseLandscapeCctvState(null)).toBe('mini');
    expect(parseLandscapeCctvState('invalid')).toBe('mini');
    expect(parseLandscapeCctvState('collapsed')).toBe('collapsed');
    expect(parseLandscapeCctvState('fullscreen')).toBe('fullscreen');

    const store = memoryStorage();
    expect(loadLandscapeCctvState(store)).toBe('mini');
    saveLandscapeCctvState('collapsed', store);
    expect(store.getItem(CCTV_STATE_STORAGE_KEY)).toBe('collapsed');
    expect(loadLandscapeCctvState(store)).toBe('collapsed');
  });

  it('parses, persists, cycles, and snaps portrait split positions', () => {
    expect(parsePortraitSplitState(undefined)).toBe('half');
    expect(parsePortraitSplitState('bogus')).toBe('half');

    const store = memoryStorage();
    savePortraitSplitState('cctv-full', store);
    expect(store.getItem(PORTRAIT_SPLIT_STORAGE_KEY)).toBe('cctv-full');
    expect(loadPortraitSplitState(store)).toBe('cctv-full');

    const first = cyclePortraitSplit('half');
    const second = cyclePortraitSplit(first);
    const third = cyclePortraitSplit(second);
    expect(new Set([first, second, third])).toEqual(new Set(['half', 'map-full', 'cctv-full']));
    expect(third).toBe('half');

    expect(snapPortraitSplit(0.18)).toBe('cctv-full');
    expect(snapPortraitSplit(0.5)).toBe('half');
    expect(snapPortraitSplit(0.85)).toBe('map-full');
  });

  it('shows home screen hint only in non-standalone compact landscape when not dismissed', () => {
    expect(shouldShowHomeScreenHint({ compactLandscape: true, standalone: false, dismissed: false })).toBe(true);
    expect(shouldShowHomeScreenHint({ compactLandscape: false, standalone: false, dismissed: false })).toBe(false);
    expect(shouldShowHomeScreenHint({ compactLandscape: true, standalone: true, dismissed: false })).toBe(false);
    expect(shouldShowHomeScreenHint({ compactLandscape: true, standalone: false, dismissed: true })).toBe(false);
  });
});

it('cycles mobile spectator stops and snaps at their midpoints', () => {
  expect(cyclePortraitSplit('quarter', true)).toBe('half');
  expect(cyclePortraitSplit('half', true)).toBe('map-full');
  expect(cyclePortraitSplit('map-full', true)).toBe('quarter');
  expect([0.1, 0.62, 0.625, 0.87, 0.875, 1].map(ratio => snapPortraitSplit(ratio, true)))
    .toEqual(['half', 'half', 'quarter', 'quarter', 'map-full', 'map-full']);
});

it('shows mobile standings only on the quarter and full map stops', () => {
  expect(showMobileRanking(true, 'quarter')).toBe(true);
  expect(showMobileRanking(true, 'map-full')).toBe(true);
  expect(showMobileRanking(true, 'half')).toBe(false);
  expect(showMobileRanking(false, 'map-full')).toBe(false);
});

describe('portrait free-resize ratio, pointer snap policy, and keyboard stepping', () => {
  it('clamps ratio within 15%–85% and falls back to 0.5 on non-finite values', () => {
    expect(clampPortraitRatio(0.02)).toBe(PORTRAIT_RATIO_MIN);
    expect(clampPortraitRatio(0.98)).toBe(PORTRAIT_RATIO_MAX);
    expect(clampPortraitRatio(0.623456)).toBe(0.6235);
    expect(clampPortraitRatio(Number.NaN)).toBe(0.5);
    expect(clampPortraitRatio(Number.POSITIVE_INFINITY)).toBe(0.5);
  });

  it('parses, saves, loads, and clears portrait ratio in localStorage', () => {
    expect(parsePortraitRatio(null)).toBeNull();
    expect(parsePortraitRatio('')).toBeNull();
    expect(parsePortraitRatio('abc')).toBeNull();
    expect(parsePortraitRatio('0.63')).toBe(0.63);
    expect(parsePortraitRatio('0.05')).toBe(PORTRAIT_RATIO_MIN);
    expect(parsePortraitRatio('0.95')).toBe(PORTRAIT_RATIO_MAX);

    const store = memoryStorage();
    expect(loadPortraitRatio(store)).toBeNull();

    savePortraitRatio(0.62, store);
    expect(store.getItem(PORTRAIT_RATIO_STORAGE_KEY)).toBe('0.62');
    expect(loadPortraitRatio(store)).toBe(0.62);

    // Clamps when saving out-of-range values
    savePortraitRatio(0.99, store);
    expect(loadPortraitRatio(store)).toBe(PORTRAIT_RATIO_MAX);

    // Clears stored ratio when switching back to a preset stop
    savePortraitRatio(null, store);
    expect(store.getItem(PORTRAIT_RATIO_STORAGE_KEY)).toBeNull();
    expect(loadPortraitRatio(store)).toBeNull();

    // Fallback clearing when storage lacks removeItem
    const minimalStore = {
      data: '0.4',
      getItem: () => minimalStore.data,
      setItem: (_k: string, v: string) => {
        minimalStore.data = v;
      },
    };
    savePortraitRatio(null, minimalStore);
    expect(loadPortraitRatio(minimalStore)).toBeNull();
  });

  it('disables snapping for pointer: fine (mouse/trackpad/pen) and keeps snapping for pointer: coarse (touch)', () => {
    // Desktop mouse / trackpad
    expect(shouldSnapPortraitSplit({ pointerType: 'mouse', finePointer: true, coarsePointer: false })).toBe(false);
    expect(shouldSnapPortraitSplit({ pointerType: 'pen', finePointer: true, coarsePointer: false })).toBe(false);
    expect(shouldSnapPortraitSplit({ finePointer: true, coarsePointer: false })).toBe(false);

    // Phone / coarse touch
    expect(shouldSnapPortraitSplit({ pointerType: 'touch', finePointer: false, coarsePointer: true })).toBe(true);
    expect(shouldSnapPortraitSplit({ finePointer: false, coarsePointer: true })).toBe(true);

    // Hybrid laptop with touchscreen + trackpad: finger snaps, mouse does not
    expect(shouldSnapPortraitSplit({ pointerType: 'touch', finePointer: true, coarsePointer: false })).toBe(true);
    expect(shouldSnapPortraitSplit({ pointerType: 'mouse', finePointer: true, coarsePointer: true })).toBe(false);
  });

  it('adjusts portrait ratio by 5% per keyboard ArrowUp / ArrowDown step and clamps bounds', () => {
    expect(PORTRAIT_RATIO_KEY_STEP).toBe(0.05);
    expect(portraitSplitToRatio('half')).toBe(0.5);
    expect(portraitSplitToRatio('quarter', false)).toBe(0.75);
    expect(portraitSplitToRatio('quarter', true)).toBe(0.7);
    expect(portraitSplitToRatio('map-full')).toBe(PORTRAIT_RATIO_MAX);
    expect(portraitSplitToRatio('cctv-full')).toBe(PORTRAIT_RATIO_MIN);

    // ArrowUp shrinks map (grows intel pane); ArrowDown grows map
    expect(stepPortraitRatio(null, 'half', 'up')).toBe(0.45);
    expect(stepPortraitRatio(null, 'half', 'down')).toBe(0.55);
    expect(stepPortraitRatio(0.62, 'half', 'up')).toBe(0.57);
    expect(stepPortraitRatio(0.62, 'half', 'down')).toBe(0.67);

    // Clamps cleanly at 15% and 85%
    expect(stepPortraitRatio(0.17, 'half', 'up')).toBe(PORTRAIT_RATIO_MIN);
    expect(stepPortraitRatio(0.83, 'half', 'down')).toBe(PORTRAIT_RATIO_MAX);
  });
});
